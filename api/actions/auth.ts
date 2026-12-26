
import * as db from '../../lib/db.js';
import * as discord from '../../lib/discord.js';
import * as radio from '../../lib/radio.js';
import { signToken, signAdminSetupToken, verifyAdminSetupToken, issueRsiVerification, verifyRsiCodeToken, takeRsiCodeToken, spendRsiCodeToken, giveBackRsiCodeToken, rsiCodeTokenIssuedAtMs } from '../../lib/auth.js';
import { verifyRsiHandle, checkRsiHandle, isValidRsiHandle, type RsiCheck } from '../../lib/rsi.js';
import { checkRsiProbeGate, ipLimiterKey } from '../../lib/authRateLimit.js';
import { createGuessBound, minutesOf } from '../../lib/guessBound.js';
import { callerAddress } from '../callerAddress.js';
import { log as baseLog } from '../../lib/log.js';
import { securityAudit } from '../../lib/audit.js';
import { adminRoleToClaim } from '../../lib/orgSetup.js';
import { assertNoAdminYet } from '../../lib/firstBoot.js';
import { assertLicenceAgreed, nameWhoAgreed } from '../../lib/setup/licence.js';
import { SecurityDenial, RenderableDenial, noOrgSignInDenial } from '../../lib/errors.js';
import { projectSelfForReader } from '../../lib/db/staffNoteLinks.js';
import { isVoiceListen } from '../../lib/commsVoice.js';
import { BadRequest } from './badRequest.js';
import { DISCORD_SIGN_IN_CREDENTIALS_WORDS, discordSignInRedirectWords } from '../../lib/discordSignInWords.js';
import { publicAddress } from '../../lib/installation.js';
import type { User, VoiceListen } from '../../types.js';

const log = baseLog.child({ module: 'actions.auth' });

/**
 * The org this sign-in belongs to. Every step of it (the callback, the RSI probe, the claim, the account) reads and writes ONE
 * org's members, and the org's ban and suspension are asked of that org: with no org there is nobody to find and no ban to
 * ask, so the request is refused before it reaches Discord, RSI or a read. The dispatcher refuses it first
 * (PUBLIC_ANY_HOST_ACTIONS, api/services.ts); this holds whatever the door.
 */
function requireSignInOrg(organizationId: unknown): string {
    if (typeof organizationId === 'string' && organizationId) return organizationId;
    throw noOrgSignInDenial();
}

/**
 * The active org ban on this Discord identity, or null.
 *
 * A ban-read fault refuses the login as a retryable error rather than a ban:
 * fail closed, but never tell an innocent user they are banned because a query
 * blipped.
 */
async function loadOrgBanForLogin(
    organizationId: string,
    discordId: string,
    userId?: number | null,
): Promise<Awaited<ReturnType<typeof db.findActiveBan>>> {
    try {
        return await db.findActiveBan(organizationId, userId ? { discordId, userId } : { discordId });
    } catch {
        throw new Error('Unable to verify account status. Please try again.');
    }
}

/**
 * The terminal refusal for a banned identity — no session, no appeal.
 *
 * The denial is RENDERABLE: a banned person is shown the reason and, for a
 * temporary ban, when it lifts. Nobody can probe someone else's ban without
 * completing OAuth as them, and the auth:* per-IP limiter (10/min) bounds the
 * attempt rate either way. It names who decided, as the wall in an appeal session
 * does: without it the wall said "Decided by: Not recorded" of a ban that records
 * it. A name that cannot be read is left out (logged); the refusal itself never
 * waits on it.
 */
async function orgBannedDenial(
    organizationId: string,
    ban: NonNullable<Awaited<ReturnType<typeof db.findActiveBan>>>,
): Promise<RenderableDenial> {
    let decidedBy: string | null = null;
    try {
        decidedBy = await db.bannedByName(organizationId, ban.id);
    } catch (err) {
        log.warn('the ban refusal could not name who decided', { organizationId, banId: ban.id, err });
    }
    return new RenderableDenial('You are banned from this organization.', {
        auditEvent: 'authz.org_ban.login_denied',
        clientCode: 'ORG_BANNED',
        // Data-minimisation: the org and the ban id only. The Discord id is the
        // thing this check keys on and must NEVER reach an audit field.
        fields: { organizationId, banId: ban.id },
        data: {
            ban: {
                banId: ban.id,
                reason: ban.reason,
                expiresAt: ban.expiresAt,
                bannedAt: ban.bannedAt,
                decidedBy,
            },
        },
    });
}

/**
 * Refuse an ACCOUNT CREATION into an org that has banned this Discord identity.
 *
 * Kept as a hard refusal (unlike the login path below, which hands back an appeal
 * session): finalize_setup is where the `users` row is written, and there is no
 * member to appeal as — creating one so a banned stranger can file an appeal
 * would let the ban gate be used to seed rows in the org it is protecting.
 */
async function assertNotOrgBanned(organizationId: string, discordId: string): Promise<void> {
    await assertNotPlatformBanned(discordId);
    const ban = await loadOrgBanForLogin(organizationId, discordId);
    if (!ban) return;
    throw await orgBannedDenial(organizationId, ban);
}

/**
 * A Discord account the platform bans signs in nowhere, claims no org and joins none. A ban that could not be read refuses
 * as a fault to try again, as the org's does (loadOrgBanForLogin): never a pass, and never said to be a ban.
 */
async function assertNotPlatformBanned(discordId: string | undefined): Promise<void> {
    if (!discordId) return;
    let banned: boolean;
    try {
        banned = await db.isDiscordIdBanned(discordId);
    } catch (e) {
        throw new Error('Unable to verify account status. Please try again.', { cause: e });
    }
    if (!banned) return;
    throw new SecurityDenial('This Discord account is not permitted to sign in here.', {
        auditEvent: 'authz.platform_ban.discord_denied',
        fields: {},
    });
}

/**
 * A SUSPENDED org takes no member: no new account (finalize_setup writes the row) and no
 * returning one (the callback's reactivation). Both are public and suspend-exempt, so the
 * dispatcher's suspension gate never sees them, and before this a suspended org's roster
 * kept growing behind the notice. A live member still signs in and lands on the notice.
 * The status is the dispatcher's own read (getOrgEnforcement); a failed read refuses,
 * never "not suspended".
 */
async function assertOrgTakesMembers(organizationId: string, action: string): Promise<void> {
    let suspended: boolean;
    try {
        suspended = (await db.getOrgEnforcement(organizationId)).suspended;
    } catch (e) {
        log.warn('org status read failed before a member write', { organizationId, action });
        throw new Error("Unable to verify this organisation's status. Please try again.", { cause: e });
    }
    if (!suspended) return;
    throw new SecurityDenial('This organisation is closed and is not taking members.', {
        auditEvent: 'authz.org_suspended.denied',
        fields: { organizationId },
    });
}

/**
 * A banned member signing in gets an APPEAL SESSION, not a slammed door.
 *
 * THE BUG THIS FIXES: the appeal button only ever appeared for someone who was
 * logged in at the moment the ban landed. Banned while offline, they came back,
 * completed Discord OAuth, and the callback refused before signing a token — so
 * the blocking screen rendered with `canAppeal: false` and no session to appeal
 * with. The one group the appeal flow exists for could not reach it, and a page
 * refresh dropped them to the login form because no cookie was ever set.
 *
 * WHY HANDING A BANNED MEMBER A TOKEN IS SAFE. The token is not the boundary and
 * never was — the ban row is. Every authenticated surface re-reads it, uncached,
 * on every request: the dispatcher's ORG BAN GATE (which sits above the feature,
 * BOLA and permission gates, so `user:*` and `org:claim` are covered), the
 * subset reads in api/query.ts, and the standalone upload path in
 * api/tenantAuth.ts. All that survives is BAN_EXEMPT_ACTIONS — `user:logout` and
 * the two self-scoped ban-notice actions — and `initial-state`, which withholds
 * the org bundle and returns this person's own notice. That is exactly the state
 * a member banned mid-session is already in; this makes the offline case match it
 * instead of being a strictly worse, dead-ended version of the same screen.
 *
 * The member it is issued to is the RESOLVED identity: the login resolves the
 * returning account first, a deleted one reactivated as a Client with nothing
 * restored, and only then gates. So a member who deleted their account while banned
 * meets the wall with their appeal intact or spent, instead of a wall with nothing
 * behind it. Reactivating is not access: the dispatcher's ban gate still refuses
 * everything but the wall's routes.
 *
 * What it deliberately does NOT do:
 *   • Issue a session with no account behind it. An identity with no row at all (a
 *     banned stranger) has no member to appeal as, so that is the terminal refusal.
 *   • Return a `user` object. The screen needs the notice and nothing else, and a
 *     locked-out session has no business holding a profile payload.
 */
async function issueBanAppealSession(
    organizationId: string,
    discordId: string,
    ban: NonNullable<Awaited<ReturnType<typeof db.findActiveBan>>>,
    user: { id: number; createdAt: string } | null,
) {
    if (!user) throw await orgBannedDenial(organizationId, ban);

    // The FULL notice, not the enforcement row: the blocking screen branches on
    // appealStatus/canAppeal, so a partial object silently kills the appeal half
    // of the UI — the same trap api/query.ts's boot path documents. A null here
    // means the ban was lifted between the two reads; refuse fail-closed rather
    // than promote the race into a login, and their next attempt gets straight in.
    const notice = await db.getBanNotice(organizationId, user.id, discordId);
    if (!notice) throw await orgBannedDenial(organizationId, ban);

    securityAudit({
        event: 'authz.org_ban.login_denied',
        outcome: 'denied',
        organizationId,
        actorUserId: user.id,
        banId: ban.id,
        // Distinguishes "refused outright" from "refused, appeal session issued"
        // in the trail. Still ids only — the Discord id never reaches an audit field.
        appealSession: true,
    });

    return { isNewUser: false, banned: true, banNotice: notice, token: signToken({ userId: user.id, memberCreatedAt: user.createdAt }) };
}

// --- Payload shapes (request bodies; actor-id fields injected server-side) ---

// NOTE: the clients still send a `participantName`, and it is deliberately absent from
// both shapes below — it was stamped verbatim into the LiveKit token's `name` claim,
// which is the identity every other participant sees. Declaring it here again would be
// the first step back to trusting it; the minters resolve the name server-side instead.
interface RadioAuthPayload {
    roomName: string;
    userId: number;
    organizationId: string;
    /** `talk` (the default) or `monitor` — the listening mark the server writes into the token. */
    listen?: unknown;
}

interface RadioOpAuthPayload {
    userId: number;
    operationId: string;
    organizationId: string;
    listen?: unknown;
}

interface RadioOrgPayload {
    organizationId?: string;
    /** Dispatcher-forced to the authenticated caller. */
    userId?: number;
}

/** The token's listening mark: absent is `talk`; anything but `talk` / `monitor` is a malformed request. */
function listenMarkOf(listen: unknown): VoiceListen | undefined {
    if (listen === undefined || listen === null) return undefined;
    if (isVoiceListen(listen)) return listen;
    throw new BadRequest(radio.LISTEN_REFUSED_WORDS);
}

/** radio:status reads rooms for THIS viewer (an operation's room only when they can see the
 *  operation), so it takes the dispatcher-injected user (api/services.ts payload injection). */
interface RadioStatusPayload {
    organizationId?: string;
    user?: User;
}

interface DiscordCallbackPayload {
    code?: string;
    state?: string;
    redirectUri?: string;
    organizationId?: string;
}

interface FinalizeSetupPayload {
    discordId: string;
    // `name` and `avatarUrl` are no longer read: the account takes both from the signed rsiCodeToken.
    rsiHandle: string;
    isAdmin: boolean;
    organizationId: string;
    verificationCode?: string;
    // Server-issued RSI verification token: the signed proof carrying the nonce the
    // user was told to place in their RSI bio. The client-supplied verificationCode is
    // no longer trusted for verification.
    rsiCodeToken?: string;
    // Server-signed proof of a successful admin claim-code validation (issued by
    // auth:claim_org). The ONLY thing that grants Admin; `isAdmin` is ignored.
    adminSetupToken?: string;
    /** Heard from the first admin alone, on the setup code's proof. */
    verifyLater?: boolean;
}

interface OrgClaimPayload {
    code: string;
    userId: number;
}

/**
 * The pre-session probe + claim payloads. PUBLIC actions get no actor forcing, so
 * every field is client-supplied and typed `unknown` until it is checked. Only
 * `organizationId` is trusted: the dispatcher overwrites it from the subdomain.
 */
interface CheckRsiPayload {
    rsiHandle?: unknown;
    discordId?: unknown;
    rsiCodeToken?: unknown;
    organizationId?: string;
}

interface ClaimOrgPayload {
    code?: unknown;
    discordId?: unknown;
    rsiCodeToken?: unknown;
    organizationId?: string;
}

/** What auth:check_rsi answers — the four states + the gate's "not yet". */
export type RsiProbeResult =
    | { status: 'throttled'; retryAfterMs: number }
    | (RsiCheck & { checkedAt: string });

/**
 * The claim outcomes. `attemptsLeft` rides ONLY an `invalid` outcome and is THIS
 * CLAIMANT's budget remaining AFTER this miss: 0 means the claimant's next submission
 * is refused for an hour (`throttled`), right or wrong. Misses count per claimant,
 * never per code: a stranger's misses never lock, delete or replace the founder's
 * code, and no claim makes a new code.
 */
export type ClaimOutcome =
    /** `spent` is the row the code was in: what org:claim puts back when the promotion it paid for did not happen. */
    | { ok: true; spent: unknown }
    | { ok: false; reason: 'invalid'; attemptsLeft: number }
    | { ok: false; reason: 'expired' | 'used' | 'none' }
    /** `words`: a network made to wait (the per-address bound) is told its own wait, not the claimant's hour. */
    | { ok: false; reason: 'throttled'; words?: string };

export type ClaimRefusalReason = Extract<ClaimOutcome, { ok: false }>['reason'];

/**
 * The refusals, VERBATIM. `org:claim` throws these (tests/claimCodeAtomicity.test.ts
 * pins the words); `auth:claim_org` returns them as `message` beside the reason.
 */
export const CLAIM_REFUSAL_MESSAGES: Readonly<Record<ClaimRefusalReason, string>> = {
    invalid: 'Invalid Claim Code.',
    expired: 'This setup code has expired. Restart the server: it prints a new one in its console.',
    used: 'This setup code has already been used. If there is still no admin, restart the server: it prints a new one in its console.',
    throttled: 'Too many wrong codes from this account. Try again in an hour.',
    none: 'There is no setup code right now. Restart the server: it prints one in its console.',
};

/** Misses per claimant (a Discord identity on one org's code) before that claimant waits an hour. */
export const CLAIM_MAX_ATTEMPTS = 10;
/** The claimant's window and wait: ten misses inside an hour lock that claimant for an hour; the code stays. */
const CLAIM_GUESS_WINDOW_MS = 60 * 60 * 1000;
const claimGuesses = createGuessBound({ maxMisses: CLAIM_MAX_ATTEMPTS, windowMs: CLAIM_GUESS_WINDOW_MS, lockMs: CLAIM_GUESS_WINDOW_MS });
/**
 * Misses per network address on one org's code: five inside 15 minutes lock that address for 15 minutes, beside each claimant's own
 * count, so fresh Discord identities from one address add no tries. The key is the org and the address the dispatcher resolved
 * (api/callerAddress.ts) as every IP limiter keys it (ipLimiterKey: an IPv6 address by its /56, so a new last group is no new
 * count): a lock refuses that network alone, never a claimant elsewhere, and no address (none resolved) counts nothing here.
 */
export const CLAIM_ADDRESS_MAX_MISSES = 5;
const CLAIM_ADDRESS_WINDOW_MS = 15 * 60 * 1000;
const claimAddressGuesses = createGuessBound({ maxMisses: CLAIM_ADDRESS_MAX_MISSES, windowMs: CLAIM_ADDRESS_WINDOW_MS, lockMs: CLAIM_ADDRESS_WINDOW_MS });
/** A network made to wait, in its own words. */
export function claimAddressThrottledWords(retryAfterMs: number): string {
    const minutes = minutesOf(retryAfterMs);
    return `Too many wrong codes from this network. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}
/** The words a claim refusal is answered with. */
export function claimRefusalWords(outcome: Extract<ClaimOutcome, { ok: false }>): string {
    return outcome.reason === 'throttled' && outcome.words ? outcome.words : CLAIM_REFUSAL_MESSAGES[outcome.reason];
}
/** Test-only: forget every claimant's and every address's misses. */
export function _resetClaimGuesses(): void { claimGuesses._reset(); claimAddressGuesses._reset(); }
/**
 * The org-wide miss tally (`failed_attempts` on the code's row) counts every claimant's misses for the OWNER: their portal says
 * wrong codes are being tried once it reaches this, and every multiple of it is one security audit line. It locks nothing.
 */
export const CLAIM_MISSES_TOLD = 5;
// Claim codes are single-use AND time-bounded. The TTL has long been described in
// comments (and the dispatcher) but was never enforced — a code stayed valid
// indefinitely until used or attempt-exhausted. 72h is generous for the
// owner → admin setup handoff.
const CLAIM_CODE_TTL_MS = 72 * 60 * 60 * 1000;
// Retries for the org-wide tally's compare-and-swap. Under full contention each round lets exactly one caller land its
// increment, so R retries guarantee min(concurrent_failures, R) counted misses. The tally is what the owner is told; it
// locks nothing (the lock is per claimant, claimGuesses).
const CLAIM_ATTEMPT_CAS_RETRIES = CLAIM_MAX_ATTEMPTS;

/**
 * Record one failed attempt on the org-wide tally, counting exactly once per attempt, and answer the tally it wrote (null
 * when it wrote none). The tally is the OWNER's reading (their portal says wrong codes are being tried); it locks nothing.
 * The per-org lockout it once fed deleted the code on a stranger's tenth miss; the 2^32 keyspace is now held by the
 * per-claimant count (claimGuesses), the per-IP auth limiter and the sign-in each claimant needs.
 *
 * It was a read-modify-write on a JSON blob (concurrent misses wrote back one value). Fixed with a compare-and-swap on the value we read, retried so that each
 * caller's own increment eventually lands. The predicate has to address the JSON
 * field itself; the absent-field case (first failure on a freshly minted code)
 * needs the `is null` form, because `value->>failed_attempts = '0'` does not
 * match a key that is not there.
 *
 * Best effort by design: exhausting the retries loses one count rather than
 * refusing the request, and the caller is being told "Invalid Claim Code" either
 * way. It is the sustained bypass that mattered, not one dropped increment.
 */
async function bumpFailedAttempts(orgId: string): Promise<number | null> {
    // Re-reads rather than trusting the caller's count: the value the caller saw
    // is exactly the one a racing increment invalidates.
    for (let attempt = 0; attempt < CLAIM_ATTEMPT_CAS_RETRIES; attempt++) {
        const { data: row } = await db.supabase.from('settings')
            .select('value')
            .eq('organization_id', orgId)
            .eq('key', 'admin_setup_code')
            .maybeSingle();
        if (!row) return null; // consumed or cleared underneath us — nothing to count.
        const stored = (row.value ?? {}) as Record<string, unknown>;
        const current = typeof stored.failed_attempts === 'number' ? stored.failed_attempts : 0;

        let q = db.supabase.from('settings')
            .update({ value: { ...stored, failed_attempts: current + 1 } })
            .eq('organization_id', orgId)
            .eq('key', 'admin_setup_code');
        q = stored.failed_attempts === undefined
            ? q.is('value->failed_attempts', null)
            : q.eq('value->>failed_attempts', String(current));

        // And of the code it was read on: one replaced since (a transfer, a reissue) is read again, never written back.
        q = typeof stored.code === 'string' ? q.eq('value->>code', stored.code) : q.is('value->>code', null);

        const { data } = await q.select('key');
        if (data && data.length > 0) return current + 1;
    }
    log.warn('claim-code attempt counter CAS exhausted its retries', { organizationId: orgId });
    return null;
}

/** How long a claim waits before it asks a second time whether a promotion whose answer was lost has landed. */
const CLAIM_RECHECK_MS = 400;

/**
 * The write was answered: it matched nobody (no error), or the database refused it (a SQLSTATE of one of Postgres' classes, or a
 * PostgREST code). A connection lost during the statement says nothing of whether it landed (a COMMIT can land with it): SQLSTATE
 * class 08 and PGRST001 (PostgREST's database client error) are lost answers, as is anything with no database code (a dropped
 * socket such as EPIPE, a timeout on the way back). PGRST000, PGRST002 and PGRST003 are refused before any statement runs.
 */
function databaseRefused(err: unknown): boolean {
    if (!err) return true;
    const code = (err as { code?: unknown }).code;
    if (typeof code !== 'string' || code === 'PGRST001' || /^08[0-9A-Z]{3}$/.test(code)) return false;
    return /^(?:[0-5][0-9A-Z]|F0|HV|P0|XX)[0-9A-Z]{3}$/.test(code) || /^PGRST\d{3}$/.test(code);
}

/**
 * The promotion a claim paid for was not confirmed. Returns when it did happen after all (an answer lost on the way back);
 * otherwise throws in words. The code goes back exactly as it was (its age and its attempts included) only once a read says the
 * member is NOT an Admin and the database refused the write: with no such read it stays spent, because a live code beside a new
 * Admin would make a second one. An answer lost on the way (no database code) may be a write still in flight: it is asked once
 * more after a moment, and the code stays spent whatever that read says.
 */
async function claimPromotedNobody(x: { orgId: string; userId: unknown; adminRoleId: number; spent: unknown; err: unknown }): Promise<void> {
    const { orgId, userId, adminRoleId, spent, err } = x;
    const readRole = () => db.supabase.from('users').select('id, role_id').eq('id', userId).eq('organization_id', orgId).maybeSingle();
    const { data: now, error: readError } = await readRole();
    if (!readError && now && now.role_id === adminRoleId) return;
    if (readError) {
        log.error('org:claim: the promotion could not be confirmed; the code stays spent', { organizationId: orgId, userId, err, readErr: readError });
        throw new Error("Your claim couldn't be confirmed. Reload the page: if you are not an Admin, restart the server for a new code.");
    }
    if (!databaseRefused(err)) {
        await new Promise((resolve) => setTimeout(resolve, CLAIM_RECHECK_MS));
        const { data: later, error: laterError } = await readRole();
        if (!laterError && later && later.role_id === adminRoleId) return;
        log.error('org:claim: the promotion was not confirmed after a lost answer; the code stays spent', { organizationId: orgId, userId, err, readErr: laterError ?? null });
        throw new Error("Your claim couldn't be completed. Restart the server for a new code.");
    }
    const { error: backError } = await db.supabase.from('settings').insert({ organization_id: orgId, key: 'admin_setup_code', value: spent });
    log.error('org:claim: nobody was promoted', { organizationId: orgId, userId, err, codePutBack: !backError });
    throw new Error(backError
        ? "Your claim couldn't be completed. Restart the server for a new code."
        : "Your claim couldn't be completed. The code still works: try again.");
}

/**
 * Validate a claim code against the DB, enforcing TTL, the attempt budget and
 * single-use. Returns the OUTCOME rather than throwing it: the wizard's claim step
 * (auth:claim_org) renders each refusal in place — attempts left, who fixes it —
 * while org:claim keeps throwing the same words it always did. Only a DB fault is
 * still a throw, because that is not an outcome of the code.
 *
 * Comparison is exact on the stored code; callers normalise (trim + uppercase)
 * before calling, because the card tells the member the code is case-insensitive.
 */
async function validateClaimCode(orgId: string, submittedCode: string, claimant: string): Promise<ClaimOutcome> {
    // A claimant who is waiting is refused before the code is read: the right code too, so the wait cannot be tested for.
    if (claimGuesses.lockedFor(`${orgId}:${claimant}`) > 0) {
        securityAudit({ event: 'auth.claim_code.throttled', outcome: 'rate_limited', organizationId: orgId });
        return { ok: false, reason: 'throttled' };
    }
    // The address's own count (claimAddressGuesses): a waiting address is refused before the code is read, the right code too.
    const address = callerAddress();
    const addressKey = address === null ? null : `${orgId}:${ipLimiterKey(address)}`;
    const addressWait = addressKey === null ? 0 : claimAddressGuesses.lockedFor(addressKey);
    if (addressWait > 0) {
        securityAudit({ event: 'auth.claim_code.address_throttled', outcome: 'rate_limited', organizationId: orgId });
        return { ok: false, reason: 'throttled', words: claimAddressThrottledWords(addressWait) };
    }
    const { data: setting, error: queryError } = await db.supabase.from('settings')
        .select('value')
        .eq('organization_id', orgId)
        .eq('key', 'admin_setup_code')
        .maybeSingle();

    if (queryError) {
        log.error('claim code db query failed', { organizationId: orgId, err: queryError });
        throw new Error("Failed to verify claim code. Please try again.");
    }

    if (!setting) {
        // No claim makes a code. The owner's portal mints one when they open it and the org has no Admin.
        return { ok: false, reason: 'none' };
    }

    const stored = setting.value;
    const storedCode = typeof stored === 'string' ? stored : stored?.code;
    const attempts: number = typeof stored?.failed_attempts === 'number' ? stored.failed_attempts : 0;

    // TTL: reject (and clear) a stale code. Legacy string-only codes carry no
    // created_at and fall through to the single-use + attempt-limit guards.
    const createdAt = stored?.created_at ? Date.parse(String(stored.created_at)) : NaN;
    if (Number.isFinite(createdAt) && Date.now() - createdAt > CLAIM_CODE_TTL_MS) {
        securityAudit({ event: 'auth.claim_code.expired', outcome: 'denied', organizationId: orgId });
        await db.supabase.from('settings').delete()
            .eq('organization_id', orgId).eq('key', 'admin_setup_code');
        return { ok: false, reason: 'expired' };
    }

    // The address is read again here, with no await between this read and the two compares below: claims sent together all pass
    // the read above before any of them is counted, so this one is what holds the bound in a burst (five compares per address,
    // whatever the identities). A waiting address is refused before the compare, the right code too.
    const burstWait = addressKey === null ? 0 : claimAddressGuesses.lockedFor(addressKey);
    if (burstWait > 0) {
        securityAudit({ event: 'auth.claim_code.address_throttled', outcome: 'rate_limited', organizationId: orgId });
        return { ok: false, reason: 'throttled', words: claimAddressThrottledWords(burstWait) };
    }
    // The compare is the one counted helper's (lib/guessBound.ts): constant-time, a miss counted against THIS claimant only. The
    // org-wide tally beside it is the owner's to read; nothing here deletes or replaces the code.
    const verdict = claimGuesses.attempt(`${orgId}:${claimant}`, submittedCode, typeof storedCode === 'string' ? storedCode : null);
    const byAddress = addressKey === null ? null : claimAddressGuesses.attempt(addressKey, submittedCode, typeof storedCode === 'string' ? storedCode : null);
    // The address's verdict decides too: a waiting address is refused even when the claimant's own compare matched.
    if (verdict.ok && byAddress && !byAddress.ok && byAddress.locked) {
        securityAudit({ event: 'auth.claim_code.address_throttled', outcome: 'rate_limited', organizationId: orgId });
        return { ok: false, reason: 'throttled', words: claimAddressThrottledWords(byAddress.retryAfterMs) };
    }
    if (!verdict.ok) {
        const tally = await bumpFailedAttempts(orgId);
        securityAudit({ event: 'auth.claim_code.fail', outcome: 'denied', organizationId: orgId, attemptsSoFar: tally ?? attempts + 1 });
        if (tally !== null && tally % CLAIM_MISSES_TOLD === 0) {
            securityAudit({ event: 'auth.claim_code.repeated_misses', outcome: 'denied', organizationId: orgId, attempts: tally });
        }
        if (verdict.locked) {
            securityAudit({ event: 'auth.claim_code.claimant_locked', outcome: 'locked_out', organizationId: orgId });
            return { ok: false, reason: 'throttled' };
        }
        if (byAddress && !byAddress.ok && byAddress.locked) {
            securityAudit({ event: 'auth.claim_code.address_locked', outcome: 'locked_out', organizationId: orgId });
            return { ok: false, reason: 'throttled', words: claimAddressThrottledWords(byAddress.retryAfterMs) };
        }
        const addressLeft = byAddress && !byAddress.ok && !byAddress.locked ? byAddress.missesLeft : verdict.missesLeft;
        return { ok: false, reason: 'invalid', attemptsLeft: Math.min(verdict.missesLeft, addressLeft) };
    }

    // Valid — and the DELETE is what makes it single-use, so it has to be the
    // thing that decides the winner.
    //
    // Read-compare-delete is not single-use: two claimants submitting the correct
    // code at the same moment both read the row, both match, and both delete
    // (the second deleting nothing, silently, because a PostgREST DELETE matching
    // zero rows is not an error). Both then returned true, and both were promoted
    // to Admin off one code — the org-takeover shape this code exists to prevent.
    //
    // DELETE ... RETURNING is one statement: under READ COMMITTED the second
    // caller blocks on the row lock, re-reads, finds the row gone and comes back
    // with zero rows. Exactly one claimant is handed `true`.
    const { data: consumed, error: consumeError } = await db.supabase.from('settings').delete()
        .eq('organization_id', orgId).eq('key', 'admin_setup_code')
        .select('key, value');
    if (consumeError) {
        log.error('claim code consume failed', { organizationId: orgId, err: consumeError });
        throw new Error("Failed to verify claim code. Please try again.");
    }
    if (!consumed || consumed.length === 0) {
        securityAudit({ event: 'auth.claim_code.race', outcome: 'denied', organizationId: orgId });
        return { ok: false, reason: 'used' };
    }
    return { ok: true, spent: consumed[0].value };
}

/**
 * "Fresh" = the org has NO member rows at all (deleted ones included, none). An org
 * with any member — an import, a prior client — keeps whatever it has.
 */
async function orgHasNoMembers(orgId: string): Promise<boolean> {
    const { count, error } = await db.supabase.from('users')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .is('deleted_at', null);
    if (error) {
        log.warn('fresh-org probe failed; treating the org as not fresh', { organizationId: orgId, err: error });
        return false;
    }
    return count === 0;
}

const FRESH_ORG_FEATURE_SEED: Readonly<Record<string, { enabled: boolean }>> = {
    fleet: { enabled: false },
    intel: { enabled: false },
};

/**
 * Record that setup has begun (best-effort). The code is already CONSUMED by the
 * time this runs, so a failure here must never become a refusal the claimant sees —
 * they would have lost a single-use code to a settings-row blip. The wizard simply
 * would not route; every step is reachable in Admin anyway.
 *
 * A FRESH start, never a merge: a re-claim after an earlier admin completed setup
 * must re-open the wizard, so the old completedAt/completedBy/skipped are dropped
 * (startSetupState writes exactly { startedAt, fresh }).
 */
async function recordSetupStarted(orgId: string, fresh: boolean): Promise<void> {
    try {
        await db.startSetupState(orgId, fresh);
    } catch (e) {
        log.error('setup state write failed after a successful claim', { organizationId: orgId, err: e });
    }
    if (!fresh) return;
    // Onto the column's default with no read first, so a failed read never skips it; one failed write is tried once more.
    for (let go = 1; go <= 2; go += 1) {
        try {
            await db.seedFreshOrgFeatures({ ...FRESH_ORG_FEATURE_SEED }, orgId);
            return;
        } catch (e) {
            log.error('fresh-org feature seed failed after a successful claim', { organizationId: orgId, go, code: (e as { code?: unknown } | null)?.code ?? null });
        }
    }
}

/** The first admin is who agreed to the licence in the setup. The agreement itself is there already, so a miss here refuses nothing. */
async function signLicence(orgId: string, user: { id: number; name?: string | null }): Promise<void> {
    try { await nameWhoAgreed(orgId, user.id, user.name ?? ''); }
    catch (e) { log.warn('the first admin was not named on the licence agreement', { organizationId: orgId, userId: user.id, err: e }); }
}

let redirectDiffersSaid = false;

/**
 * The address Discord sends a sign-in back to: a web origin exactly, with no name or password in it. Discord itself refuses one
 * that is not registered on the app, so an address other than APP_URL's is let through and named once in the log: refusing it
 * here would lock everyone out of a server whose APP_URL is out of date.
 */
export async function isAllowedOAuthRedirect(uri: unknown, organizationId: string): Promise<boolean> {
    if (typeof uri !== 'string' || !uri || !organizationId) return false;
    let u: URL;
    try { u = new URL(uri); } catch { return false; }
    if (u.username || u.password || uri !== u.origin || (u.protocol !== 'https:' && u.protocol !== 'http:')) return false;
    const own = publicAddress();
    if (own !== null && !redirectDiffersSaid && new URL(own).origin !== u.origin) {
        redirectDiffersSaid = true;
        log.warn('a sign-in came back to an address other than APP_URL. Check APP_URL and the redirect address on the Discord app');
    }
    return true;
}

export const authActions = {
    // --- RADIO AUTH --- The participant display name is NOT taken from the request body — both
    // minters resolve it from the caller's own roster row. `userId`/`organizationId` are
    // dispatcher-forced (ACTOR_ID_FIELDS), so the whole token is server-derived. `listen` rides
    // the token as `myrsi.listen` (talk unless the dock asks to listen).
    'radio:auth': ({ roomName, userId, organizationId, listen }: RadioAuthPayload) =>
        radio.generateRadioToken(userId.toString(), roomName, organizationId, listenMarkOf(listen)),
    'radio:op_auth': ({ userId, operationId, organizationId, listen }: RadioOpAuthPayload) =>
        radio.generateOpRadioToken(userId.toString(), operationId, organizationId, listenMarkOf(listen)),
    'radio:status': ({ organizationId, user }: RadioStatusPayload) => {
        // The dispatcher injects the authed user on every authenticated call; a payload without one
        // did not come through it. Refused here, before any read (getRadioStatus refuses again).
        if (!user) {
            throw new SecurityDenial('You are not authorized to read radio status.', {
                auditEvent: 'authz.radio.denied', fields: { organizationId, reason: 'missing_user' },
            });
        }
        return radio.getRadioStatus(organizationId, user);
    },
    // "Drop everyone" (OPERATE › Comms): every LiveKit room of the org closes. One audit line, ids and the
    // count only — it disconnects people, so who did it and when is kept.
    'radio:reboot': async ({ organizationId, userId }: RadioOrgPayload) => {
        const out = await radio.rebootRadioNetwork(organizationId);
        securityAudit({ event: 'comms.drop_everyone', outcome: 'allowed', organizationId, actorUserId: userId, action: 'radio:reboot', rooms: out.count });
        return out;
    },

    // --- AUTH ACTIONS ---
    'auth:discord_callback': async ({ code, state, redirectUri, organizationId: requestOrg }: DiscordCallbackPayload) => {
        const organizationId = requireSignInOrg(requestOrg);
        if (!code) throw new Error('Missing authorization code from Discord.');
        if (!redirectUri) throw new Error('Missing redirect URI for token exchange.');
        // Don't proxy an arbitrary redirect_uri to Discord: constrain it to this org's own host.
        if (!(await isAllowedOAuthRedirect(redirectUri, organizationId))) {
            securityAudit({ event: 'authz.oauth.redirect_rejected', outcome: 'denied', organizationId, action: 'auth:discord_callback' });
            throw new Error('Invalid redirect URI.');
        }
        log.info('discord callback', { organizationId, redirectUri, hasState: !!state });

        // A Discord credential error is answered in plain words (lib/discordSignInWords.ts) that the sign-in door shows as they
        // are, so the screen says what to fix instead of a silent bounce. `invalid_client` almost always means the Client Secret
        // is wrong or rotated; `invalid_grant` usually means the redirect_uri doesn't match the registered one. Both are the org
        // admin's to fix.
        let tokenData;
        try {
            tokenData = await discord.exchangeCodeForToken(code, redirectUri, organizationId);
        } catch (err: unknown) {
            const raw = String((err instanceof Error ? err.message : err) || '');
            if (/invalid_client/i.test(raw)) {
                // Plain words (lib/discordSignInWords.ts): a `CODE: ` lead is held back as our identifier (isOpaqueServerError).
                throw new Error(DISCORD_SIGN_IN_CREDENTIALS_WORDS, { cause: err });
            }
            if (/invalid_grant|redirect_uri/i.test(raw)) {
                throw new Error(discordSignInRedirectWords(redirectUri), { cause: err });
            }
            // Unknown / unmapped Discord OAuth failure — the raw value here is now
            // only Discord's short enum code. Log it server-side and return a fixed
            // opaque message; never reflect raw provider text to a
            // possibly-unauthenticated client.
            log.warn('unmapped discord oauth failure', { organizationId });
            throw new Error('Discord sign-in failed. Please try again; if it persists, contact your org admin.', { cause: err });
        }
        const discordUser = await discord.getDiscordUser(tokenData.access_token);

        // Platform ban: a banned Discord id can't sign in or create an account.
        // Blocks LOGIN ONLY — orgs the id already owns are untouched. The
        // dispatcher's SecurityDenial catch emits one audit record (IP-enriched);
        // the Discord id is deliberately NOT in the audit fields (data-min).
        await assertNotPlatformBanned(discordUser.id);

        const avatarUrl = discord.buildGlobalAvatarUrl(discordUser);

        // The claim code is entered in-app at the wizard's CLAIM step, so the callback
        // never consumes a code and never issues an adminSetupToken. The `state` value is
        // still accepted for CSRF continuity but carries no meaning here.

        // THE ORDER: the returning identity resolves FIRST, then the org ban gates.
        //
        // 1. Resolve. Scoped to the org; includeDeleted=true so a returning member's soft-deleted record is
        //    found and reactivated, keeping the same user.id (every historical FK, the conduct record and any
        //    ban keyed on the account follow them) instead of a brand-new row beside a "Former member" one.
        //    The reactivation restores NOTHING the org granted (reactivateUser: the Client role, no rank, unit,
        //    clearance, positions or seat), so a return can never be a quiet privilege path.
        let user = await db.findUserByDiscordId(discordUser.id, organizationId, true);
        if (user && (user as User & { deletedAt?: string | null }).deletedAt) {
            // A returning member rejoins the roster: a suspended org takes no one back.
            await assertOrgTakesMembers(organizationId, 'auth:discord_callback');
            user = await db.reactivateUser(user.id, {
                name: discordUser.global_name || discordUser.username,
                avatar_url: avatarUrl,
            }, organizationId);
            if (!user) throw new Error("User restoration failed.");
        }

        // 2. Gate. The ORG ban is scoped to THIS tenant, unlike the platform ban above. It keys on the Discord
        //    id (and the resolved account), so a ban survives a deletion and a return. Reactivating is not
        //    access: a banned returner meets the wall with their appeal intact or spent (issueBanAppealSession),
        //    and the dispatcher's ban gate refuses everything but the wall's routes.
        const orgBan = await loadOrgBanForLogin(organizationId, discordUser.id, user?.id ?? null);
        if (orgBan) return await issueBanAppealSession(organizationId, discordUser.id, orgBan, user ? { id: user.id, createdAt: user.createdAt } : null);

        // 3. Sign in.
        if (user) {
            // Refresh cached avatar on every successful login. The user just told us
            // their current global avatar hash via /users/@me — catching a stale cache
            // here is free and avoids the heartbeat path having to do it later.
            if (user.avatarUrl !== avatarUrl) {
                db.refreshUserAvatar(user.id, avatarUrl).catch((err) => {
                    log.warn('post-login avatar refresh failed', { err });
                });
                user = { ...user, avatarUrl };
            }

            const token = signToken({ userId: user.id, memberCreatedAt: user.createdAt });
            // The member's OWN record, projected (lib/db/userFilters.ts projectSelf) — the raw
            // toUser() object carries the admins' notes about them and the session-revocation
            // watermark. Covers the reactivated row too. With their live office grants on top of
            // their role's, as every later request resolves them. Their notes as their own
            // projection (a reactivated row keeps its notes).
            return { user: await projectSelfForReader(await db.resolveActingUser(user)), token, isNewUser: false };
        }

        // New User — issue a SERVER-controlled RSI verification code. The client displays `rsiVerificationCode` for the user
        // to paste into their RSI bio and returns `rsiCodeToken` (opaque, signed, bound to the identity and this org) at
        // finalize, where the server checks the bio for the token's nonce — never a client-chosen value. What Discord said
        // of the name and avatar is signed into the token too: the finalize makes the account with the token's copy, so the
        // page's copy below is for the wizard to show, never written.
        const discordName = discordUser.global_name || discordUser.username;
        const rsi = issueRsiVerification(discordUser.id, organizationId, { name: discordName, avatarUrl });
        return {
            isNewUser: true,
            user: {
                discordId: discordUser.id,
                name: discordName,
                avatarUrl,
                // Always false from the callback now: Admin is granted only by the
                // adminSetupToken that auth:claim_org issues after the in-app code check.
                isAdminSetup: false,
                rsiVerificationCode: rsi.code,
                rsiCodeToken: rsi.token,
            }
        };
    },
    /**
     * The NON-COMMITTING pre-session probe behind the VERIFY step's status strip.
     * Reads the citizen page once and reports one of the four honest states; never
     * creates a row, never issues a cookie (it is deliberately absent from
     * SESSION_COOKIE_ACTIONS), never audits a miss.
     *
     * ORDER IS LOAD-BEARING. The token check comes FIRST and nothing about the
     * request is acted on before it passes — not the handle, not the identity. This
     * is a PUBLIC action, so `payload.discordId` is unverified until the signed,
     * identity-bound rsiCodeToken vouches for it; the org-ban check that finalize
     * runs is kept OUT of here entirely (the same oracle reasoning as auth.ts's
     * finalize ordering — a probe must reveal nothing about an arbitrary Discord id).
     *
     * The read is gated to one per 5 s per token NONCE (never per IP — a venue full of
     * new members shares one), and a gated call answers `throttled`, not 429.
     */
    'auth:check_rsi': async (payload: CheckRsiPayload): Promise<RsiProbeResult> => {
        const orgId = requireSignInOrg(payload.organizationId);
        const token = typeof payload.rsiCodeToken === 'string' ? payload.rsiCodeToken : undefined;
        const rsi = verifyRsiCodeToken(token, payload.discordId, orgId);
        if (!rsi) {
            throw new SecurityDenial('Your verification session expired. Please restart setup from the login screen.', {
                auditEvent: 'auth.rsi_verify.token_invalid',
                fields: { organizationId: orgId },
            });
        }
        if (!isValidRsiHandle(payload.rsiHandle)) {
            throw new Error('That is not a valid RSI handle. Handles are letters, numbers, underscores and hyphens.');
        }
        const gate = checkRsiProbeGate(`nonce:${rsi.nonce}`);
        if (!gate.ok) return { status: 'throttled', retryAfterMs: gate.retryAfterMs };
        const check = await checkRsiHandle(payload.rsiHandle, rsi.nonce);
        return { ...check, checkedAt: new Date().toISOString() };
    },
    /**
     * The wizard's CLAIM step: the founding admin enters the setup code from the
     * provisioning email BEFORE any user row exists. Success hands back the
     * adminSetupToken that lets auth:finalize_setup create them as Admin; a refusal
     * comes back as data (reason + attempts left + the message), never a throw, so the
     * card can say exactly what happened and who fixes it.
     *
     * Token FIRST (same public-action discipline as auth:check_rsi), then the org-ban
     * check — AFTER the token binds the identity, so it is not an oracle — because a
     * banned identity must not be able to burn the org's single-use code. Then the code.
     * Codes are compared uppercase: the card promises case-insensitivity.
     */
    'auth:claim_org': async (payload: ClaimOrgPayload) => {
        const orgId = requireSignInOrg(payload.organizationId);
        const token = typeof payload.rsiCodeToken === 'string' ? payload.rsiCodeToken : undefined;
        const rsi = verifyRsiCodeToken(token, payload.discordId, orgId);
        if (!rsi) {
            throw new SecurityDenial('Your verification session expired. Please restart setup from the login screen.', {
                auditEvent: 'auth.rsi_verify.token_invalid',
                fields: { organizationId: orgId },
            });
        }
        await assertNotOrgBanned(orgId, rsi.discordId);
        // A suspended org takes no member, so its single-use code is not used up here for a finalize_setup that refuses.
        await assertOrgTakesMembers(orgId, 'auth:claim_org');

        const code = typeof payload.code === 'string' ? payload.code.trim().toUpperCase() : '';
        if (!code) throw new Error("Enter the setup code from your server's console.");
        // The first admin and no other: a code left over does nothing once there is one.
        await assertNoAdminYet(orgId);
        // The role the code buys is read before the code is spent: none to give, or not known, spends nothing.
        await adminRoleToClaim(orgId);

        // The claimant is the token's Discord identity: their misses are theirs alone.
        const outcome = await validateClaimCode(orgId, code, `d:${rsi.discordId}`);
        if (!outcome.ok) {
            const { words: _words, ...refusal } = outcome as typeof outcome & { words?: string };
            return { claimed: false as const, ...refusal, message: claimRefusalWords(outcome) };
        }

        log.info('org claimed at the wizard claim step', { organizationId: orgId });
        const fresh = await orgHasNoMembers(orgId);
        await recordSetupStarted(orgId, fresh);
        return {
            claimed: true as const,
            fresh,
            // Bound to THIS org and the token's identity (not the client's copy of it) so
            // it cannot be replayed against another tenant or finalized as someone else.
            adminSetupToken: signAdminSetupToken(orgId, rsi.discordId),
        };
    },
    'auth:finalize_setup': async (payload: FinalizeSetupPayload) => {
        const orgId = requireSignInOrg(payload.organizationId);
        if (!payload.rsiHandle) throw new Error("RSI handle is required.");
        // Verify against the SERVER-issued nonce carried in the signed, identity-bound
        // rsiCodeToken — NOT a client-supplied verificationCode (which an attacker
        // could set to a string already present on the victim's RSI page).
        const rsi = verifyRsiCodeToken(payload.rsiCodeToken, payload.discordId, orgId);
        if (!rsi) {
            securityAudit({ event: 'auth.rsi_verify.token_invalid', outcome: 'denied', organizationId: orgId });
            throw new Error("Your verification session expired. Please restart setup from the login screen.");
        }
        // After the token (nothing on a public action is acted on before it passes), before the RSI read.
        await assertOrgTakesMembers(orgId, 'auth:finalize_setup');
        // The setup code already says whose server this is, so its holder alone may prove the handle afterwards.
        const proof = payload.verifyLater === true && payload.adminSetupToken ? verifyAdminSetupToken(payload.adminSetupToken) : null;
        const later = proof !== null && proof.organizationId === orgId && proof.discordId === rsi.discordId;
        if (!later && !await verifyRsiHandle(payload.rsiHandle, rsi.nonce)) {
            throw new Error("Verification failed. Ensure the code is saved in your RSI bio and try again.");
        }

        // ORG BAN — deliberately AFTER verifyRsiCodeToken, not before it.
        //
        // This is where the user ROW is created (the callback only reports
        // isNewUser), and the rsiCodeToken authorising it lives an hour, so a token
        // minted moments before a ban lands would otherwise still mint an account
        // inside the org that just banned the identity. But `payload.discordId` is
        // client-supplied and UNVERIFIED until that token check passes: running the
        // ban check first turned this public action into an oracle, where anyone
        // could POST an arbitrary Discord id and be told — in the renderable denial,
        // complete with the operator's free-text reason — whether that person is
        // banned from this org. The token binds the id to a server-signed artifact,
        // so by here the caller has proven the identity is theirs.
        await assertNotOrgBanned(orgId, rsi.discordId);

        // --- ADMIN ELEVATION GUARD (do NOT trust client-supplied isAdmin) ---
        // This is a PUBLIC (unauthenticated) action, so the dispatcher's actor-id
        // forcing does NOT run here. The ONLY way to be created as Admin is to present
        // a server-signed admin_setup token, which auth:claim_org — the wizard's CLAIM
        // step, and the ONE minter (the callback's admin_setup OAuth-state branch is
        // gone) — issues exclusively after a successful (single-use, rate-limited)
        // claim-code check.
        // payload.organizationId is the subdomain-resolved org (services.ts injects it
        // for every request), so the token's org must match it; the token is also bound
        // to the OAuth'd Discord identity to stop cross-account replay.
        let grantAdmin = false;
        if (payload.adminSetupToken) {
            const setup = verifyAdminSetupToken(payload.adminSetupToken);
            if (!setup) {
                throw new Error("Admin setup session expired or invalid. Sign in with Discord and enter the setup code again.");
            }
            if (setup.organizationId !== orgId) {
                securityAudit({ event: 'auth.admin_setup.org_mismatch', outcome: 'denied', organizationId: orgId });
                throw new Error("Admin setup token does not match this organization.");
            }
            if (setup.discordId !== rsi.discordId) {
                securityAudit({ event: 'auth.admin_setup.identity_mismatch', outcome: 'denied', organizationId: orgId });
                throw new Error("Admin setup token does not match this account.");
            }
            grantAdmin = true;
            await assertNoAdminYet(orgId);
            await assertLicenceAgreed(orgId);
        }

        // The handle is one live member's in the org. Checked free and the row written under the same hold per handle as a
        // profile verify (withRsiHandleHeld), so two sign-ups, or a sign-up and a verify, cannot both take it; a handle held,
        // or a hold that cannot be had, is refused in words before the token is taken or spent. One account a token: taken
        // before the write, so two at once make one, and given back if the write failed. The RSI read above spends nothing,
        // so a code not saved yet is simply tried again.
        const user = await db.withRsiHandleHeld(orgId, null, payload.rsiHandle, async () => {
            if (!takeRsiCodeToken(rsi)) {
                securityAudit({ event: 'auth.rsi_verify.token_invalid', outcome: 'denied', organizationId: orgId });
                throw new Error("Your verification session expired. Please restart setup from the login screen.");
            }
            try {
                // Built field by field, nothing spread from the payload: the identity, its name and its avatar are the token's,
                // the handle is the one RSI just proved, Admin is the setup token's. A token from before the name was carried
                // makes the account with the handle for a name (createUser) and Discord's default avatar for the identity.
                const made = await db.createUser({
                    organizationId: orgId,
                    discordId: rsi.discordId,
                    name: rsi.name ?? '',
                    avatarUrl: rsi.avatarUrl ?? discord.buildGlobalAvatarUrl({ id: rsi.discordId }),
                    rsiHandle: payload.rsiHandle,
                    isAdmin: grantAdmin,
                    signedInAtMs: rsiCodeTokenIssuedAtMs(rsi),
                    ...(later ? { proveWith: rsi.nonce } : {}),
                });
                if (!made) throw new Error("Failed to create user.");
                return made;
            } catch (e) {
                giveBackRsiCodeToken(rsi);
                throw e;
            }
        });
        spendRsiCodeToken(rsi);
        if (grantAdmin) {
            securityAudit({ event: 'auth.admin_setup.granted', outcome: 'allowed', organizationId: orgId, actorUserId: user.id });
            await signLicence(orgId, user);
        }
        const token = signToken({ userId: user.id, memberCreatedAt: user.createdAt });
        // Same projection as the login result: the new member's own record, never
        // the raw row.
        return { ...(await projectSelfForReader(user)), token };
    },
    'org:claim': async ({ code, userId }: OrgClaimPayload) => {
        // Promote a user to Admin via claim code
        const { data: user, error: userErr } = await db.supabase.from('users').select('organization_id, discord_id, name').eq('id', userId).single();
        if (userErr) {
            log.error('claim user lookup failed', { userId, err: userErr });
            throw new Error("Failed to verify user. Please try again.");
        }
        if (!user || !user.organization_id) throw new Error("User context invalid.");
        const orgId = user.organization_id;
        log.info('org:claim attempt', { userId, organizationId: orgId });

        await assertNoAdminYet(orgId);
        await assertLicenceAgreed(orgId);
        // The role to promote to is read before the code is spent.
        const adminRoleId = (await adminRoleToClaim(orgId)).id;

        // Validate code with TTL and rate limiting (also deletes on success). The authed path keeps its refusals as THROWN
        // messages — verbatim, they are pinned (tests/claimCodeAtomicity.test.ts), and a refusal is a 400 (BadRequest), never a
        // server fault; a database fault stays a 500 — while the wizard's public claim step returns the same outcome as data.
        // Normalised like that step: the code is minted uppercase and the member is told it is case-insensitive. The claimant
        // is the member's Discord identity, as at the wizard's step, so the two doors share one count.
        const claimant = typeof user.discord_id === 'string' && user.discord_id ? `d:${user.discord_id}` : `u:${userId}`;
        const outcome = await validateClaimCode(orgId, typeof code === 'string' ? code.trim().toUpperCase() : '', claimant);
        if (!outcome.ok) throw new BadRequest(claimRefusalWords(outcome));

        // Success! Promote User assertCanAssignRole exemption: the claim code itself
        // (validated above with TTL + rate-limiting) IS the privilege guard. The caller
        // is by definition not yet an admin — running assertCanAssignRole here would
        // reject the legitimate self-promotion flow. Bound by validateClaimCode. The
        // write is READ: a claim that promoted nobody does not spend the code.
        const { data: promoted, error: promoteError } = await db.supabase.from('users')
            .update({ role_id: adminRoleId }).eq('id', userId).eq('organization_id', orgId).is('deleted_at', null).select('id');
        if (promoteError || !promoted || promoted.length === 0) {
            await claimPromotedNobody({ orgId, userId, adminRoleId, spent: outcome.spent, err: promoteError });
        }

        // Refresh the cached org member_count (+ tier/grace). A Client→Admin promotion
        // changes who counts (clients are excluded), and this direct role UPDATE bypasses
        // the add/remove paths that normally recount — without this the god-view shows a
        // stale count (e.g. 0 for an org whose only member just claimed admin). Best-effort.
        await signLicence(orgId, { id: Number(userId), name: user.name });
        try { await db.updateOrgMemberCount(orgId); }
        catch (e) { log.error('org:claim member count refresh failed', { organizationId: orgId, err: e }); }

        // The authed claimant already has a member row, so the org is by definition not
        // fresh: setup starts, nothing is seeded. Best-effort, same reasoning as the
        // wizard's claim step — the code is consumed and the promotion has landed.
        await recordSetupStarted(orgId, false);

        return { success: true };
    }
    // NOTE: `org:create` used to live here as a PUBLIC_ACTION on /api/services.
    // The portal handler (`org:create`, reached via apiService.portalRpc) is the
    // sole entry point.
};
