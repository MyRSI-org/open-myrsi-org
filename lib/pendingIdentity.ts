// The pre-session identity, persisted for the tab.
//
// Between the Discord callback and `auth:finalize_setup` there is no session: the person
// exists only as `pendingUser` in React state, and the VERIFY step sends them to ANOTHER TAB
// to edit their RSI bio. A reload — or the browser reclaiming the tab — used to drop them back
// to the door for a fresh OAuth and a fresh code. This store keeps the identity in
// sessionStorage (this tab, this origin) so the wizard resumes at VERIFY with the same code.
//
// What it holds is what the server handed back on the new-user callback plus what the wizard
// added: the signed rsiCodeToken (1 h, bound to the discordId) and, once claimed, the signed
// adminSetupToken (60 min, bound to org + discordId). Both are HMAC-signed and identity-bound,
// so a copy replayed by a different Discord account is refused server-side; sessionStorage is
// same-origin readable, which is the same exposure the in-memory value already had to an XSS
// on the tenant page. `exp` mirrors the rsiCodeToken clock: past it the store answers null and
// clears itself, because the token would be refused anyway.
//
// Pure over a Storage-like argument so the contract is unit-testable; SessionContext passes
// window.sessionStorage. Every read/write is wrapped — a private window can throw.

export const PENDING_IDENTITY_KEY = 'myrsi_pending_identity';
/** Matches lib/auth.ts's rsiCodeToken lifetime (and the 60-min adminSetupToken). */
export const PENDING_IDENTITY_LIFETIME_MS = 60 * 60 * 1000;

export interface PendingIdentity {
    discordId: string;
    name: string;
    avatarUrl: string;
    /** The displayed code; the server verifies the nonce inside rsiCodeToken, never this. */
    rsiVerificationCode: string;
    rsiCodeToken: string;
    /** Server-sent (always false since the OAuth-state claim path was deleted); set true after an in-app claim. */
    isAdminSetup: boolean;
    /** Present once `auth:claim_org` succeeded — the founder's proof of admin eligibility for finalize. */
    adminSetupToken?: string;
    /** The handle the person typed on RSI HANDLE, so a reload resumes at VERIFY. */
    rsiHandle?: string;
    /** The founding journey's CLAIM is done. */
    claimed?: boolean;
    /** Epoch ms after which this identity is stale (the token would be refused). */
    exp: number;
}

export interface StorageLike {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const str = (v: unknown): v is string => typeof v === 'string';

/** Stamp `exp` on a server-shaped pending user. Idempotent: an existing future `exp` is kept. */
export function stampPendingIdentity(
    raw: Omit<PendingIdentity, 'exp'> & { exp?: number },
    now: number = Date.now(),
): PendingIdentity {
    const exp = typeof raw.exp === 'number' && raw.exp > now ? raw.exp : now + PENDING_IDENTITY_LIFETIME_MS;
    return { ...raw, exp };
}

/** Write the identity for this tab. Never throws. */
export function savePendingIdentity(storage: StorageLike | null | undefined, identity: PendingIdentity): void {
    if (!storage) return;
    try {
        storage.setItem(PENDING_IDENTITY_KEY, JSON.stringify(identity));
    } catch {
        // A private window or a full quota: the wizard still works for this page load.
    }
}

/** Forget the identity (finalize, logout, expiry). Never throws. */
export function clearPendingIdentity(storage: StorageLike | null | undefined): void {
    if (!storage) return;
    try {
        storage.removeItem(PENDING_IDENTITY_KEY);
    } catch {
        // Nothing to do — see savePendingIdentity.
    }
}

/**
 * Read the identity back. Null (and the slot cleared) when nothing is stored, the JSON is not
 * ours, a required field is missing, or `exp` has passed — an expired identity is not a
 * resume, it is a fresh sign-in.
 */
export function loadPendingIdentity(storage: StorageLike | null | undefined, now: number = Date.now()): PendingIdentity | null {
    if (!storage) return null;
    let raw: string | null;
    try {
        raw = storage.getItem(PENDING_IDENTITY_KEY);
    } catch {
        return null;
    }
    if (!raw) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        clearPendingIdentity(storage);
        return null;
    }
    if (!isRecord(parsed)
        || !str(parsed.discordId) || !str(parsed.name) || !str(parsed.avatarUrl)
        || !str(parsed.rsiVerificationCode) || !str(parsed.rsiCodeToken)
        || typeof parsed.exp !== 'number') {
        clearPendingIdentity(storage);
        return null;
    }
    if (parsed.exp <= now) {
        clearPendingIdentity(storage);
        return null;
    }
    // Allowlist rebuild — a stray key in storage never rides into React state.
    return {
        discordId: parsed.discordId,
        name: parsed.name,
        avatarUrl: parsed.avatarUrl,
        rsiVerificationCode: parsed.rsiVerificationCode,
        rsiCodeToken: parsed.rsiCodeToken,
        isAdminSetup: parsed.isAdminSetup === true,
        ...(str(parsed.adminSetupToken) ? { adminSetupToken: parsed.adminSetupToken } : {}),
        ...(str(parsed.rsiHandle) ? { rsiHandle: parsed.rsiHandle } : {}),
        ...(parsed.claimed === true ? { claimed: true } : {}),
        exp: parsed.exp,
    };
}
