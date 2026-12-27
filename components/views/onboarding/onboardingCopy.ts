// The onboarding wizard's words and small pure helpers. A `.ts` sibling so the step
// components stay pure component files (react-refresh) and so the copy is one place to read
// and to change.
//
// Register: what a handle IS, never "identity anchoring"; unreachable is waiting, not failing;
// nothing is read from the profile but the code, said on the screen.

import type { RailStep } from './setup/setupTypes';

export type OnboardingJourney = 'member' | 'founding';

// ---------------------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------------------
export const UNCLAIMED_ORG = 'UNCLAIMED ORG';
export const CLAIMED_CHIP = 'CLAIMED';
export const CHANGE_PENDING_CHIP = 'CHANGE PENDING';
export const SIGN_OUT = 'SIGN OUT';
export const RAIL_LABEL_MEMBER = 'Sign-up';
export const RAIL_LABEL_SETUP = 'Setup progress';
export const RAIL_LABEL_HANDLE_CHANGE = 'Handle change';

/** Two initials for the Discord identity disc when there is no avatar (`mira.vaunt` → `MV`). */
export function initialsOf(name: string): string {
    const parts = name.trim().split(/[\s._-]+/).filter(Boolean);
    if (parts.length === 0) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

// ---------------------------------------------------------------------------------------
// RSI HANDLE
// ---------------------------------------------------------------------------------------
export const HANDLE_TITLE = 'Enter your RSI handle';
export const handleLede = (org: string): string =>
    `${org} identifies members by RSI handle. You verify it in the next step.`;
export const HANDLE_LABEL = 'RSI handle';
export const HANDLE_INFO = 'The handle on your RSI profile, not your Discord or Spectrum name.';
export const HANDLE_INVALID = 'Letters, numbers, underscores and hyphens only.';
export const HANDLE_CONTINUE = 'Continue';
export const HANDLE_FOOT = 'VISIBLE TO THIS ORG AND PARTNERS IT SHARES WITH';

// ---------------------------------------------------------------------------------------
// VERIFY
// ---------------------------------------------------------------------------------------
export const RSI_PROFILE_SETTINGS_URL = 'https://robertsspaceindustries.com/account/profile';
export const rsiCitizenUrl = (handle: string): string =>
    `https://robertsspaceindustries.com/citizens/${encodeURIComponent(handle)}`;
/** The mono fact-row spelling of the profile address (canvas: `RSI.COM/CITIZENS/MIRAVAUNT`). */
export const rsiCitizenWord = (handle: string): string => `RSI.COM/CITIZENS/${handle.toUpperCase()}`;

export const LINKING_LABEL = 'LINKING';
export const EDIT_HANDLE = 'EDIT';
export const VERIFY_TITLE = 'Verify RSI handle';
export const VERIFY_LEDE = 'Add this code to your RSI bio and save. It is checked automatically. Keep this tab open.';
export const STEP_COPY_TITLE = 'Copy code';
export const COPY = 'COPY';
export const COPIED = 'COPIED';
export const STEP_PASTE_TITLE = 'Paste it into your RSI bio and save';
export const OPEN_BIO = 'Open RSI bio settings';
export const NEW_TAB = 'NEW TAB';
export const OPEN_BIO_NOTE = 'Account ▸ Profile ▸ Bio. You can remove the code once verified.';
export const CHECK_NOW = 'CHECK NOW';
export const stuckLine = (org: string): string => `Need help? Contact an admin at ${org}`;

export const WATCHING_TITLE = 'Checking RSI profile…';
export const FOUND_TITLE = 'Verified. You can remove the code from your bio.';
export const FOUND_META = 'ONLY THE CODE WAS READ · SIGNING IN…';
export const ABSENT_TITLE = 'Code not found in your bio';
export const absentRowFound = (handle: string): string => `PROFILE FOUND AT ${rsiCitizenWord(handle)}`;
export const ABSENT_ROW_MISSING = 'CODE NOT IN BIO';
export const ABSENT_BODY = 'RSI can take a minute to publish a bio edit. Still checking.';
export const notFoundTitle = (handle: string): string => `No RSI profile for @${handle}`;
export const notFoundRow = (handle: string): string => `${rsiCitizenWord(handle)} NOT FOUND`;
export const NOT_FOUND_BODY = 'Check the spelling. EDIT the handle above.';
export const NOT_FOUND_BODY_CHANGE = 'Check the spelling. Cancel this change and start it again from your profile.';
export const UNREACHABLE_TITLE = 'RSI is not responding';
export const UNREACHABLE_ROW_STATUS = 'PROFILE COULDN’T BE READ';
export const unreachableRowRetry = (lastReached: string): string => `LAST SUCCESSFUL CHECK ${lastReached} · RETRYING EVERY 30S`;
/**
 * The pre-session journeys' unreachable body. The identity, the code and the claim live in THIS
 * tab's sessionStorage for 60 minutes and a fresh sign-in mints a NEW code, so "close the page
 * and come back" is not a promise the member or founding VERIFY card can keep — it says what
 * holds instead.
 */
export const UNREACHABLE_BODY = 'Leave the code in your bio and keep this tab open. Retrying automatically. Signing in again gives you a new code.';
/** True for the handle change; the pending handle + code are on the member's row, server-side. */
export const UNREACHABLE_BODY_CHANGE = 'Leave the code in your bio. Retrying automatically. You can close this page and come back.';

/** The token expired mid-verify (a 403 from the probe): the honest way out is a fresh sign-in. */
export const EXPIRED_TITLE = 'Verification session expired';
/** A fresh sign-in mints a DIFFERENT code — the bio edit has to be redone with the new one. */
export const EXPIRED_BODY = 'Sign in with Discord again for a new code, then replace the old one in your bio.';
export const EXPIRED_ACTION = 'Sign in with Discord again';
export const VERIFY_LATER = 'Verify later';
export const VERIFY_LATER_FAILED = 'That did not work. Try again.';
/** The first admin's own handle, not proven yet. */
export const proveLede = (handle: string): string => `You keep working as @${handle}. Paste the code into the bio of that profile to prove it is yours.`;
export const PROVE_CHIP = 'HANDLE NOT PROVEN';

/** `LAST CHECKED 4S AGO · NEXT IN 2S · ATTEMPT 7` — the watching strip's honest line. */
export function watchMeta(input: { now: number; lastCheckedAt: number | null; nextAt: number | null; attempt: number; checking: boolean }): string {
    const parts: string[] = [];
    if (input.checking) parts.push('CHECKING NOW');
    else if (input.lastCheckedAt !== null) parts.push(`LAST CHECKED ${agoWord(input.now - input.lastCheckedAt)}`);
    else parts.push('FIRST LOOK');
    if (!input.checking && input.nextAt !== null) parts.push(`NEXT IN ${Math.max(0, Math.ceil((input.nextAt - input.now) / 1000))}S`);
    parts.push(`ATTEMPT ${Math.max(1, input.checking ? input.attempt + 1 : input.attempt)}`);
    return parts.join(' · ');
}

/** `NEXT CHECK IN 5S` — the handle change's compact line. */
export function nextCheckWord(input: { now: number; nextAt: number | null; checking: boolean }): string {
    if (input.checking) return 'CHECKING NOW';
    if (input.nextAt === null) return 'WAITING';
    return `NEXT CHECK IN ${Math.max(0, Math.ceil((input.nextAt - input.now) / 1000))}S`;
}

/** `4S AGO`, `3 MINUTES AGO`, `AN HOUR AGO` — or `NEVER` when RSI has not answered this session. */
export function agoWord(elapsedMs: number | null): string {
    if (elapsedMs === null) return 'NEVER';
    const s = Math.max(0, Math.floor(elapsedMs / 1000));
    if (s < 60) return `${s}S AGO`;
    const m = Math.floor(s / 60);
    if (m < 60) return m === 1 ? '1 MINUTE AGO' : `${m} MINUTES AGO`;
    const h = Math.floor(m / 60);
    return h === 1 ? '1 HOUR AGO' : `${h} HOURS AGO`;
}

// ---------------------------------------------------------------------------------------
// CLAIM — platform tokens; the unclaimed org has no colour yet
// ---------------------------------------------------------------------------------------
export const CLAIM_TITLE = 'Claim org';
export const claimLede = (host: string): string =>
    `${host} has no admin yet. Enter the setup code from your provisioning email.`;
export const CLAIM_CODE_LABEL = 'Setup code';
export const CLAIM_CODE_PLACEHOLDER = 'SETUP-XXXXXXXXXXXXXXXX';
export const CLAIM_CASE = 'CASE-INSENSITIVE';
export const CLAIM_MAX_ATTEMPTS = 10;
/**
 * The facts row's second half, honest to what the server has SAID (the card never counts on
 * its own): before any miss it is the RULE, after a server-counted miss it is the server's
 * count, and on the signed-in `org:claim` path (a throw, no count) it names the limit without a
 * number.
 */
export type ClaimAttempts = { kind: 'rule' } | { kind: 'left'; left: number } | { kind: 'limited' };
export const CLAIM_ATTEMPTS_RULE = `${CLAIM_MAX_ATTEMPTS} ATTEMPTS, THEN A 1 HOUR WAIT`;
export const CLAIM_ATTEMPTS_LIMITED = 'ATTEMPTS ARE LIMITED';
export const attemptsWord = (left: number): string =>
    left === 1 ? '1 ATTEMPT LEFT, THEN A 1 HOUR WAIT' : `${left} ATTEMPTS LEFT, THEN A 1 HOUR WAIT`;
export function claimAttemptsWord(attempts: ClaimAttempts): string {
    switch (attempts.kind) {
        case 'left': return attemptsWord(attempts.left);
        case 'limited': return CLAIM_ATTEMPTS_LIMITED;
        case 'rule':
        default: return CLAIM_ATTEMPTS_RULE;
    }
}
export const CLAIM_ORG = 'Claim org';
export const CLAIM_SIGN_IN_TITLE = 'Sign in to enter the code';
export const CLAIM_SIGN_IN_BODY = 'The Discord account that enters the code becomes the org’s first admin.';
export const CLAIM_SIGN_IN_BUTTON = 'Continue with Discord';
export const CLAIM_NO_DISCORD_TITLE = 'Discord sign-in not set up';
export const CLAIM_NO_DISCORD_BODY = 'Set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET in the server’s settings, then restart it.';
export const CLAIM_FOOT_TITLE = 'Signed in through this org’s Discord app';
export const CLAIM_FOOT_META = 'KEYS SET IN THE SERVER SETTINGS';
export const CLAIM_EMPTY = 'Enter the setup code from your server’s console.';
export const CLAIM_WHO_FIXES = 'Whoever runs this server can see its console.';
export const CLAIM_REFUSED_TITLE = 'Setup code not valid for this org';
/**
 * The claim did not reach a verdict (a throttle, the network): nothing is known about the CODE,
 * so the owner sentence is withheld — it is reserved for the code's own outcomes (expired, used).
 */
export const CLAIM_FAILED_TITLE = 'Claim failed';
export const CLAIM_FAILED_FALLBACK = 'Org not claimed. Try again.';
/**
 * The rsiCodeToken behind the claim was refused (a 403) — the SESSION died, not the code: it was
 * never read (token first). Nothing has been pasted anywhere yet on this card, so the body says
 * only what a fresh sign-in gives back.
 */
export const CLAIM_EXPIRED_BODY = 'Sign in with Discord again and re-enter the setup code. The code is unused.';

// ---------------------------------------------------------------------------------------
// HANDLE CHANGE
// ---------------------------------------------------------------------------------------
export const CURRENT_LABEL = 'CURRENT';
export const NEW_LABEL = 'NEW';
export const CANCEL_CHANGE = 'CANCEL CHANGE';
export const CHANGE_TITLE = 'Verify new handle';
/**
 * A member may have NO current handle: deleting an account empties it, and a member who comes
 * back adds it again through this same journey. Each line that names the old handle has a
 * no-handle variant, so nothing reads "@" alone.
 */
export const hasNoHandle = (handle: string | null | undefined): boolean => (handle ?? '').trim() === '';
/** The rail's first step for a member with no handle yet. */
export const NO_HANDLE_LABEL = 'NO HANDLE';
/** Where a handle-carrying form (an application, a clearance request, a transfer) puts its submit when there is no handle. */
export const ADD_HANDLE_FIRST = 'Add your RSI handle in Settings first.';
export const changeLede = (oldHandle: string): string => (hasNoHandle(oldHandle)
    ? 'Paste the code into the profile’s bio. The handle is added once verified.'
    : `Paste the code into the new profile’s bio. You stay @${oldHandle} until it is verified.`);
export const watchingHandle = (handle: string): string => `Watching @${handle}`;
export const keepWorkingAs = (oldHandle: string): string => (hasNoHandle(oldHandle)
    ? 'Continue without a handle →'
    : `Continue as @${oldHandle} →`);
export const CANCEL_MODAL_TITLE = 'Cancel handle change?';
export const cancelModalConsequence = (oldHandle: string): string => (hasNoHandle(oldHandle)
    ? 'You stay without a handle. You can remove the code from the bio.'
    : `You stay @${oldHandle}. You can remove the code from the bio.`);
export const CANCEL_MODAL_KEEP = 'Keep verifying';
export const CANCEL_MODAL_CONFIRM = 'Cancel change';
export const changeFoundTitle = (handle: string): string => `Verified. Your handle is now @${handle}.`;
export const CHANGE_FOUND_META = 'ONLY THE CODE WAS READ · UPDATING…';

/** The two-step rail for a handle change. */
export function handleChangeSteps(oldHandle: string, newHandle: string): readonly [RailStep, RailStep] {
    return [
        { key: 'old', label: hasNoHandle(oldHandle) ? NO_HANDLE_LABEL : oldHandle.toUpperCase() },
        { key: 'new', label: newHandle.toUpperCase() },
    ];
}
