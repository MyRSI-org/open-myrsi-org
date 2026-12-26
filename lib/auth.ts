
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { log as baseLog } from './log.js';
import { instantMicros } from './instant.js';

export { instantMicros };

const log = baseLog.child({ module: 'lib.auth' });

// JWT signing secret — MUST be set via environment variable.
// A dedicated JWT_SECRET is required; do NOT reuse the Supabase service role key
// (privilege separation: a token-signing leak must not equal a DB superuser leak).
const SECRET = process.env.JWT_SECRET;

if (!SECRET) {
    if (process.env.NODE_ENV === 'production') {
        throw new Error('CRITICAL: JWT_SECRET is not configured. Set JWT_SECRET to a dedicated random value (e.g. `node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"`).');
    }
    // In dev, warn loudly but allow startup with a per-process random secret
    // (tokens will not survive server restarts — intentional for dev safety)
    log.error('jwt_secret not set, using ephemeral random secret (tokens invalidate on restart)', { env: 'dev' });
}

const SIGNING_KEY = SECRET || randomBytes(32).toString('hex');

const TOKEN_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
/**
 * How far ahead of our clock a signed expiry may sit beyond the lifetime: a token whose `exp` is later than now + 7 days + this
 * was never issued by signToken. Its issue time (tokenIssuedAt: exp minus the lifetime) would read in the future, after every
 * revocation and force logout, so it would outlive them; it is refused at every door verifyToken guards.
 */
export const TOKEN_CLOCK_SKEW_MS = 5 * 60 * 1000;

export interface AuthToken {
    userId: number;
    /**
     * The member row's own creation time, as read when the token was signed. The number is a sequence value, and a database
     * restore hands it to the next member to join; the number and this time together name one row. Every door reads the
     * member by both (lib/live/admit.ts sessionMember), so the token opens nobody but the member it was signed for. signToken
     * cannot omit it. A token without it was signed before tokens carried it (v15's, the owner's release-day sessions among
     * them, until release day's rotation of JWT_SECRET): it is bound by when it was issued instead (tokenMemberBinding), and
     * one that carries anything but a time is refused.
     */
    memberCreatedAt?: string;
    exp: number;
}
// NOTE: roleId was previously carried in the token but never read — every
// authorization path re-fetches role + permissions from the DB on each request
// (so the token's copy could only ever be stale or, absent validation, spoofed).
// Dropped from the payload; existing tokens that still contain it verify fine and
// the field is simply ignored.

/** Derive when the token was issued (exp minus lifetime) */
export function tokenIssuedAt(token: AuthToken): Date {
    return new Date(token.exp - TOKEN_LIFETIME_MS);
}

/**
 * The member row a verified token names beside its number, as the session read asks for it (lib/db/users.ts SessionBinding):
 * the row's own creation time when the token carries one; for a token signed before tokens did, a row created no later than the
 * token was issued. Either way a number a restore handed on opens nobody: the newcomer's row was made after the restore, so
 * after every token signed before it, and no code signs a token without the time any more.
 */
export function tokenMemberBinding(token: AuthToken): { memberCreatedAt: string } | { bornBy: string | null } {
    if (token.memberCreatedAt !== undefined) return { memberCreatedAt: token.memberCreatedAt };
    const issued = tokenIssuedAt(token).getTime();
    return { bornBy: Number.isFinite(issued) ? new Date(issued).toISOString() : null };
}

export interface SessionRevocationVerdict {
    revoked: boolean;
    reason?: 'user_revoked' | 'force_logout';
}

/**
 * Decide whether a still-cryptographically-valid session has been revoked by a
 * watermark stamped AFTER it was issued. Two independent watermarks:
 *  - per-user `tokensValidFrom` — set by admin:revoke_user_sessions and stamped on
 *    soft-delete/removal in deleteUser().
 *  - platform-wide `forceLogoutTimestamp` — the platform:force_logout_all kill switch.
 * A session is revoked when it was issued STRICTLY BEFORE either watermark.
 *
 * `issuedAt` is our token's issue time (tokenIssuedAt). FAILS OPEN when `issuedAt` is
 * null: the caller's own signature validation is the gate, and a parse miss must never
 * lock out a valid session. Times are compared as instants (instantMicros), whatever their
 * spelling or zone; a watermark that is set but is not a time revokes (fail closed).
 *
 * Pure + sync so it is unit-testable and shared by EVERY authenticated entry point
 *, so that no path in can forget it.
 */
export function evaluateSessionRevocation(
    issuedAt: Date | null,
    watermarks: { tokensValidFrom?: string | null; forceLogoutTimestamp?: string | null },
): SessionRevocationVerdict {
    if (!issuedAt || !Number.isFinite(issuedAt.getTime())) return { revoked: false };
    const issued = issuedAt.getTime() * 1000;
    const before = (watermark: string | null | undefined): boolean => {
        if (!watermark) return false;
        const at = instantMicros(watermark);
        return at === null || issued < at;
    };
    if (before(watermarks.tokensValidFrom)) return { revoked: true, reason: 'user_revoked' };
    if (before(watermarks.forceLogoutTimestamp)) return { revoked: true, reason: 'force_logout' };
    return { revoked: false };
}

/** A session token for this member: the number and the row's own creation time (AuthToken.memberCreatedAt), both required. */
export function signToken(payload: { userId: number; memberCreatedAt: string }): string {
    if (instantMicros(payload.memberCreatedAt) === null) throw new Error('signToken: the member row carries no creation time');
    const expiry = Date.now() + TOKEN_LIFETIME_MS;
    const data = JSON.stringify({ userId: payload.userId, memberCreatedAt: payload.memberCreatedAt, exp: expiry });
    const encodedData = Buffer.from(data).toString('base64');
    const signature = createHmac('sha256', SIGNING_KEY).update(encodedData).digest('hex');
    return `${encodedData}.${signature}`;
}

/**
 * Cheap structural check that a string is one of OUR session tokens — the
 * `<base64 payload>.<hex hmac>` pair signToken() emits above, exactly two non-empty
 * segments. It lives here, beside the producer, so the two cannot drift.
 *
 * NOT an authenticity check — verifyToken is. This answers only "is this the right
 * KIND of credential", and exists for the one place that persists a token it did not
 * itself verify: the dispatcher's session-cookie writer. A LiveKit room JWT is three
 * segments, so this rejects it independently of the action allowlist.
 */
export function isSessionTokenShape(token: string): boolean {
    const parts = token.split('.');
    return parts.length === 2 && parts[0].length > 0 && parts[1].length > 0;
}

export function verifyToken(token: string | undefined): AuthToken | null {
    if (!token) return null;

    const parts = token.split('.');
    if (parts.length !== 2) return null;

    const [encodedData, signature] = parts;
    const expectedSignature = createHmac('sha256', SIGNING_KEY).update(encodedData).digest('hex');

    // Constant-time compare to prevent timing side-channel on the HMAC signature.
    // Decode both as hex Buffers; Buffer.from silently drops invalid hex chars,
    // so an unequal-length result indicates a malformed or mismatched signature.
    const sigBuf = Buffer.from(signature, 'hex');
    const expBuf = Buffer.from(expectedSignature, 'hex');
    if (sigBuf.length !== expBuf.length) return null;
    if (!timingSafeEqual(sigBuf, expBuf)) return null;

    try {
        const payload = JSON.parse(Buffer.from(encodedData, 'base64').toString());
        if (typeof payload !== 'object' || payload === null) return null;
        // Domain separation: a single-purpose token (e.g. admin_setup) is signed with
        // the same key but must NEVER be accepted as a session token. Session tokens
        // carry no `purpose` field, so reject anything that does.
        if (payload.purpose) return null;
        // Schema validation: the signature is verified above, but the SHAPE of the
        // JSON is still untrusted input — reject anything whose fields aren't the
        // expected types, and return a normalised object so no stray field can flow
        // downstream as part of the session.
        if (typeof payload.userId !== 'number' || typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return null;
        // The member it was signed for: the row's creation time, or none at all (a token signed before tokens carried it,
        // bound by its issue time: tokenMemberBinding). Anything else is refused.
        if (payload.memberCreatedAt !== undefined && instantMicros(payload.memberCreatedAt) === null) return null;
        const now = Date.now();
        if (now > payload.exp) return null;
        if (payload.exp > now + TOKEN_LIFETIME_MS + TOKEN_CLOCK_SKEW_MS) return null;
        return payload.memberCreatedAt === undefined
            ? { userId: payload.userId, exp: payload.exp }
            : { userId: payload.userId, memberCreatedAt: payload.memberCreatedAt, exp: payload.exp };
    } catch {
        return null;
    }
}

// --- ADMIN-SETUP TOKEN ----------------------------------------------------
// A short-lived, single-purpose token proving the bearer passed a server-side
// admin claim-code validation (auth:claim_org, the wizard's CLAIM step). It is
// the ONLY way to be created as Admin via auth:finalize_setup — the client-supplied
// `isAdmin` flag is never trusted. Bound to the org + the OAuth'd Discord identity
// so it cannot be replayed against a different tenant or a different account. It
// is NOT a session token (carries `purpose`, so verifyToken rejects it).
//
// Lifetime MATCHES the rsiCodeToken (60 min). The claim code is CONSUMED at the
// claim step, before any user row exists; a shorter admin token than the RSI one
// let an admin who took >30 min over their bio edit pass the RSI check and then fail
// at finalize with the code already gone. One clock for the whole founding journey.
export const SETUP_TOKEN_LIFETIME_MS = 60 * 60 * 1000; // 60 min — the rsiCodeToken's clock

export interface AdminSetupToken {
    purpose: 'admin_setup';
    organizationId: string;
    discordId: string;
    exp: number;
}

export function signAdminSetupToken(organizationId: string, discordId: string): string {
    const exp = Date.now() + SETUP_TOKEN_LIFETIME_MS;
    // Random jti so the token is NON-deterministic: two issues for the same (org,
    // discordId) within the 60-min window are distinct values rather than a
    // byte-for-byte replayable constant, and a future consumed-jti store can mark
    // it single-use. (True single-use today is provided by the admin claim code,
    // which validateClaimCode consumes at the claim step.) verifyAdminSetupToken
    // ignores the extra field, so older in-flight tokens still verify.
    const jti = randomBytes(16).toString('hex');
    const data = JSON.stringify({ purpose: 'admin_setup', organizationId, discordId, jti, exp });
    const encodedData = Buffer.from(data).toString('base64');
    const signature = createHmac('sha256', SIGNING_KEY).update(encodedData).digest('hex');
    return `${encodedData}.${signature}`;
}

export function verifyAdminSetupToken(token: string | undefined): AdminSetupToken | null {
    if (!token) return null;

    const parts = token.split('.');
    if (parts.length !== 2) return null;

    const [encodedData, signature] = parts;
    const expectedSignature = createHmac('sha256', SIGNING_KEY).update(encodedData).digest('hex');
    const sigBuf = Buffer.from(signature, 'hex');
    const expBuf = Buffer.from(expectedSignature, 'hex');
    if (sigBuf.length !== expBuf.length) return null;
    if (!timingSafeEqual(sigBuf, expBuf)) return null;

    try {
        const payload = JSON.parse(Buffer.from(encodedData, 'base64').toString());
        if (typeof payload !== 'object' || payload === null) return null;
        if (payload.purpose !== 'admin_setup') return null;
        // Schema validation (untrusted JSON shape) + normalised return.
        if (typeof payload.organizationId !== 'string' || typeof payload.discordId !== 'string' || typeof payload.exp !== 'number') return null;
        if (Date.now() > payload.exp) return null;
        return { purpose: 'admin_setup', organizationId: payload.organizationId, discordId: payload.discordId, exp: payload.exp };
    } catch {
        return null;
    }
}

// --- RSI VERIFICATION CODE TOKEN ------------------------------------------
// The RSI ownership-proof code MUST be server-issued. A client-chosen code +
// whole-page substring match let an attacker set the code to a string already on a
// victim's RSI page (e.g. common page chrome) and claim their handle. The server
// issues a crypto-random nonce (the code the user pastes into their bio) plus a
// signed token binding it to the OAuth'd Discord identity; finalize_setup checks the
// RSI page for the token's nonce, never a client-supplied value.
//
// It is good for ONE org (the one whose callback minted it), ONE Discord identity and ONE account. The one use is kept here
// in memory, this process being the only one: taken while an account is being written, spent once it is, given back when the
// write failed. A restart forgets it and nothing opens: createUser refuses an identity that was given a row in the org since
// the token was issued, a deleted one included.
const RSI_CODE_TOKEN_LIFETIME_MS = 60 * 60 * 1000; // 1h — time to edit the RSI bio

export interface RsiCodeToken {
    purpose: 'rsi_verify';
    organizationId: string;
    discordId: string;
    nonce: string;
    exp: number;
    /**
     * What Discord said at the callback: the name and avatar the new account is made with. Signed here so the finalize
     * never takes them from the page. Absent on a token issued before they were carried: the account is then made with the
     * RSI handle for a name and Discord's default avatar for the identity.
     */
    name?: string;
    avatarUrl?: string;
}

/** What Discord said about the identity at the callback, carried in the token to the finalize. */
export interface RsiSignInIdentity {
    name?: string | null;
    avatarUrl?: string | null;
}

/** A carried field as signed: a bounded string, or nothing. */
const carried = (value: unknown, max: number): string | undefined =>
    typeof value === 'string' && value !== '' && value.length <= max ? value : undefined;

export function signRsiCodeToken(discordId: string, organizationId: string, nonce: string, identity: RsiSignInIdentity = {}): string {
    if (!discordId || !organizationId) throw new Error('signRsiCodeToken: discordId and organizationId are required');
    const exp = Date.now() + RSI_CODE_TOKEN_LIFETIME_MS;
    const name = carried(identity.name, 200);
    const avatarUrl = carried(identity.avatarUrl, 2048);
    const data = JSON.stringify({ purpose: 'rsi_verify', organizationId, discordId, nonce, exp, ...(name ? { name } : {}), ...(avatarUrl ? { avatarUrl } : {}) });
    const encodedData = Buffer.from(data).toString('base64');
    const signature = createHmac('sha256', SIGNING_KEY).update(encodedData).digest('hex');
    return `${encodedData}.${signature}`;
}

/**
 * Issue a fresh crypto-random RSI code + its signed token, bound to the Discord identity and the org it signed in at, and
 * carrying what Discord said of its name and avatar (the finalize makes the account with those, never the page's copy).
 */
export function issueRsiVerification(discordId: string, organizationId: string, identity: RsiSignInIdentity = {}): { code: string; token: string } {
    const code = `RSI-${randomBytes(6).toString('hex').toUpperCase()}`;
    return { code, token: signRsiCodeToken(discordId, organizationId, code, identity) };
}

/** When the sign-in that minted the token happened. */
export function rsiCodeTokenIssuedAtMs(rsi: RsiCodeToken): number {
    return rsi.exp - RSI_CODE_TOKEN_LIFETIME_MS;
}

/** Token uses by nonce: `taken` while an account is being written with it, `spent` once one was. Dropped with its expiry. */
const rsiTokenUses = new Map<string, { state: 'taken' | 'spent'; exp: number }>();

/** Take the token for the one account it may make. False: it is already being used, or has been. */
export function takeRsiCodeToken(rsi: RsiCodeToken): boolean {
    const now = Date.now();
    for (const [nonce, use] of rsiTokenUses) if (use.exp < now) rsiTokenUses.delete(nonce);
    if (rsiTokenUses.has(rsi.nonce)) return false;
    rsiTokenUses.set(rsi.nonce, { state: 'taken', exp: rsi.exp });
    return true;
}

/** The account was made: the token is good for nothing more. */
export function spendRsiCodeToken(rsi: RsiCodeToken): void {
    rsiTokenUses.set(rsi.nonce, { state: 'spent', exp: rsi.exp });
}

/** The account was not made: the same token may be tried again. */
export function giveBackRsiCodeToken(rsi: RsiCodeToken): void {
    rsiTokenUses.delete(rsi.nonce);
}

/**
 * The token, when it is ours, live, unspent, and names exactly this Discord identity and this org. Both are required and
 * compared as strings: a request that names neither is a mismatch, never a skipped check.
 */
export function verifyRsiCodeToken(token: string | undefined, discordId: unknown, organizationId: unknown): RsiCodeToken | null {
    if (!token) return null;
    if (typeof discordId !== 'string' || !discordId || typeof organizationId !== 'string' || !organizationId) return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encodedData, signature] = parts;
    const expectedSignature = createHmac('sha256', SIGNING_KEY).update(encodedData).digest('hex');
    const sigBuf = Buffer.from(signature, 'hex');
    const expBuf = Buffer.from(expectedSignature, 'hex');
    if (sigBuf.length !== expBuf.length) return null;
    if (!timingSafeEqual(sigBuf, expBuf)) return null;
    try {
        const payload = JSON.parse(Buffer.from(encodedData, 'base64').toString());
        if (typeof payload !== 'object' || payload === null) return null;
        if (payload.purpose !== 'rsi_verify') return null;
        if (typeof payload.organizationId !== 'string' || typeof payload.discordId !== 'string' || typeof payload.nonce !== 'string' || typeof payload.exp !== 'number') return null;
        if (Date.now() > payload.exp) return null;
        // Bound to the OAuth'd identity finalize_setup is creating, and to the org it signed in at.
        if (payload.discordId !== discordId || payload.organizationId !== organizationId) return null;
        if (rsiTokenUses.get(payload.nonce)?.state === 'spent') return null;
        const name = carried(payload.name, 200);
        const avatarUrl = carried(payload.avatarUrl, 2048);
        return {
            purpose: 'rsi_verify', organizationId: payload.organizationId, discordId: payload.discordId, nonce: payload.nonce, exp: payload.exp,
            ...(name ? { name } : {}), ...(avatarUrl ? { avatarUrl } : {}),
        };
    } catch {
        return null;
    }
}
