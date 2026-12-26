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
export const RAIL_LABEL_MEMBER = 'Your arrival';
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
export const HANDLE_TITLE = 'What’s your RSI handle?';
export const handleLede = (org: string): string =>
    `${org} records who’s who by RSI handle, so dispatch and intel always point at a real citizen. We’ll check you own it in the next step.`;
export const HANDLE_LABEL = 'RSI handle';
export const HANDLE_INFO = 'This is the handle on your RSI profile, not your Discord name, and not your Spectrum display name.';
export const HANDLE_INVALID = 'Handles are letters, numbers, underscores and hyphens. No spaces.';
export const HANDLE_CONTINUE = 'Continue';
export const HANDLE_FOOT = 'SEEN BY THIS ORG, AND BY PARTNERS IT SHARES WITH';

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
export const VERIFY_TITLE = 'Prove the handle is yours';
export const VERIFY_LEDE = 'Drop this code anywhere in your RSI bio and save. We’ll spot it on our own. Leave this tab open.';
export const STEP_COPY_TITLE = 'Copy your code';
export const COPY = 'COPY';
export const COPIED = 'COPIED';
export const STEP_PASTE_TITLE = 'Paste it into your RSI bio and save';
export const OPEN_BIO = 'Open my RSI bio settings';
export const NEW_TAB = 'NEW TAB';
export const OPEN_BIO_NOTE = 'Goes straight to Account ▸ Profile ▸ Bio. You can delete the code once you’re verified.';
export const CHECK_NOW = 'CHECK NOW';
export const stuckLine = (org: string): string => `Stuck? Ask an admin at ${org}`;

export const WATCHING_TITLE = 'Watching your RSI profile…';
export const FOUND_TITLE = 'Found it. The handle is yours. You can take the code back out.';
export const FOUND_META = 'NOTHING ELSE WAS READ FROM YOUR PROFILE · TAKING YOU IN…';
export const ABSENT_TITLE = 'Your profile loads, but the code isn’t in it yet';
export const absentRowFound = (handle: string): string => `PROFILE FOUND AT ${rsiCitizenWord(handle)}`;
export const ABSENT_ROW_MISSING = 'THE CODE IS NOT IN THE BIO YET';
export const ABSENT_BODY = 'RSI can take a minute to publish a bio edit. We’re still watching.';
export const notFoundTitle = (handle: string): string => `No RSI profile answers to @${handle}`;
export const notFoundRow = (handle: string): string => `${rsiCitizenWord(handle)} RETURNED NOTHING`;
export const NOT_FOUND_BODY = 'Check the spelling. EDIT the handle above.';
export const NOT_FOUND_BODY_CHANGE = 'Check the spelling. Cancel this change and start it again from your profile.';
export const UNREACHABLE_TITLE = 'RSI isn’t answering. That’s us waiting, not you failing.';
export const UNREACHABLE_ROW_STATUS = 'CANNOT READ YOUR PROFILE · STATUS UNKNOWN, NOT FAILED';
export const unreachableRowRetry = (lastReached: string): string => `LAST SUCCESSFUL CHECK ${lastReached} · RETRYING EVERY 30S`;
/**
 * The pre-session journeys' unreachable body. The identity, the code and the claim live in THIS
 * tab's sessionStorage for 60 minutes and a fresh sign-in mints a NEW code, so "close the page
 * and come back" is not a promise the member or founding VERIFY card can keep — it says what
 * holds instead.
 */
export const UNREACHABLE_BODY = 'Leave the code in your bio and keep this tab open. This keeps trying. If you sign in again you’ll get a fresh code for the same place.';
/** True for the handle change; the pending handle + code are on the member's row, server-side. */
export const UNREACHABLE_BODY_CHANGE = 'Leave the code in your bio. This keeps trying, and you can close the page and come back to it. Nothing you’ve entered is lost.';

/** The token expired mid-verify (a 403 from the probe): the honest way out is a fresh sign-in. */
export const EXPIRED_TITLE = 'Your verification session has expired';
/** A fresh sign-in mints a DIFFERENT code — the bio edit has to be redone with the new one. */
export const EXPIRED_BODY = 'Sign in with Discord again and you’ll get a fresh code. Swap it for the old one in your bio, same place.';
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
    return h === 1 ? 'AN HOUR AGO' : `${h} HOURS AGO`;
}

// ---------------------------------------------------------------------------------------
// CLAIM — platform tokens; the unclaimed org has no colour yet
// ---------------------------------------------------------------------------------------
export const CLAIM_TITLE = 'Claim this org';
export const claimLede = (host: string): string =>
    `Nobody administers ${host} yet. Enter the setup code from your server’s console and it’s yours.`;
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
export const CLAIM_ATTEMPTS_RULE = `${CLAIM_MAX_ATTEMPTS} ATTEMPTS, THEN AN HOUR’S WAIT`;
export const CLAIM_ATTEMPTS_LIMITED = 'ATTEMPTS ARE LIMITED';
export const attemptsWord = (left: number): string =>
    left === 1 ? '1 ATTEMPT LEFT BEFORE AN HOUR’S WAIT' : `${left} ATTEMPTS LEFT BEFORE AN HOUR’S WAIT`;
export function claimAttemptsWord(attempts: ClaimAttempts): string {
    switch (attempts.kind) {
        case 'left': return attemptsWord(attempts.left);
        case 'limited': return CLAIM_ATTEMPTS_LIMITED;
        case 'rule':
        default: return CLAIM_ATTEMPTS_RULE;
    }
}
export const CLAIM_ORG = 'Claim org';
export const CLAIM_SIGN_IN_TITLE = 'Sign in with Discord to enter the code';
export const CLAIM_SIGN_IN_BODY = 'The setup code is tied to the Discord account that enters it. That account becomes the org’s first admin.';
export const CLAIM_SIGN_IN_BUTTON = 'Continue with Discord';
export const CLAIM_NO_DISCORD_TITLE = 'This org’s Discord app isn’t set up yet';
export const CLAIM_NO_DISCORD_BODY = 'Set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET in the server’s settings and restart it. Until then nobody can sign in here.';
export const CLAIM_FOOT_TITLE = 'You signed in through this org’s own Discord app';
export const CLAIM_FOOT_META = 'KEYS SET IN THE SERVER SETTINGS';
export const CLAIM_EMPTY = 'Enter the setup code from your server’s console.';
export const CLAIM_WHO_FIXES = 'Whoever runs this server can see its console.';
export const CLAIM_REFUSED_TITLE = 'That code can’t claim this org';
/**
 * The claim did not reach a verdict (a throttle, the network): nothing is known about the CODE,
 * so the owner sentence is withheld — it is reserved for the code's own outcomes (expired, used).
 */
export const CLAIM_FAILED_TITLE = 'That didn’t go through';
export const CLAIM_FAILED_FALLBACK = 'The claim did not go through. Please try again.';
/**
 * The rsiCodeToken behind the claim was refused (a 403) — the SESSION died, not the code: it was
 * never read (token first). Nothing has been pasted anywhere yet on this card, so the body says
 * only what a fresh sign-in gives back.
 */
export const CLAIM_EXPIRED_BODY = 'Sign in with Discord again and enter the setup code once more. The claim never read it, so nothing about the code changed.';

// ---------------------------------------------------------------------------------------
// HANDLE CHANGE
// ---------------------------------------------------------------------------------------
export const CURRENT_LABEL = 'CURRENT';
export const NEW_LABEL = 'NEW';
export const CANCEL_CHANGE = 'CANCEL CHANGE';
export const CHANGE_TITLE = 'Confirm the new handle';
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
    ? 'You keep working without a handle until this clears. Paste the code into the profile’s bio and we’ll add it.'
    : `You keep working as @${oldHandle} until this clears. Paste the code into the new profile’s bio and we’ll switch you over.`);
export const watchingHandle = (handle: string): string => `Watching @${handle}`;
export const keepWorkingAs = (oldHandle: string): string => (hasNoHandle(oldHandle)
    ? 'Keep working without a handle for now →'
    : `Keep working as @${oldHandle} for now →`);
export const CANCEL_MODAL_TITLE = 'Cancel the handle change?';
export const cancelModalConsequence = (oldHandle: string): string => (hasNoHandle(oldHandle)
    ? 'You stay without a handle. The code can come out of the profile’s bio. Nothing was changed on the record.'
    : `You stay @${oldHandle}. The code can come out of the new profile’s bio. Nothing was changed on the record.`);
export const CANCEL_MODAL_KEEP = 'Keep verifying';
export const CANCEL_MODAL_CONFIRM = 'Cancel the change';
export const changeFoundTitle = (handle: string): string => `Found it. You’re @${handle} now.`;
export const CHANGE_FOUND_META = 'NOTHING ELSE WAS READ FROM YOUR PROFILE · SWITCHING YOU OVER…';

/** The two-step rail for a handle change. */
export function handleChangeSteps(oldHandle: string, newHandle: string): readonly [RailStep, RailStep] {
    return [
        { key: 'old', label: hasNoHandle(oldHandle) ? NO_HANDLE_LABEL : oldHandle.toUpperCase() },
        { key: 'new', label: newHandle.toUpperCase() },
    ];
}
