import React, { useCallback, useState } from 'react';
import { Chip } from '../../shared/ui';
import { useSession } from '../../../contexts/SessionContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { doorThemeOf, PLATFORM_DOOR_THEME, type DoorTheme } from '../../../lib/orgTheme';
import { DASHBOARD_LIGHT_LIVE } from '../../../lib/themeGround';
import type { ClaimOrgResult, RsiCheckResult } from '../../../services/apiService';
import WizardShell, { type WizardShellRail } from './WizardShell';
import ClaimStep, { type ClaimStepOutcome } from './ClaimStep';
import HandleStep from './HandleStep';
import VerifyStep from './VerifyStep';
import { clearHandleChangeDismissal, dismissHandleChange } from '../../../lib/handleChangeDismiss';
import { MEMBER_STEPS, SETUP_STEPS } from './setup/setupTypes';
import {
    CLAIMED_CHIP, type OnboardingJourney, RAIL_LABEL_MEMBER, RAIL_LABEL_SETUP, stuckLine,
} from './onboardingCopy';

// =============================================================================
// OnboardingWizard — the pre-session steps of both journeys.
// =============================================================================
// One shell, one rail. A NEW MEMBER: DISCORD (done on arrival) → RSI HANDLE → VERIFY → YOU'RE IN.
// CLAIM → VERIFY (the handle card, then the watching card, both under the VERIFY dot) → and the
// signed-in half. This component ends when `pendingUser` clears (finalize) or `needsSetup` flips
// (a signed-in member's org:claim).
//
// DashboardApp mounts it as:
//   pendingUser                 → <OnboardingWizard journey={needsSetup ? 'founding' : 'member'} />
//   needsSetup && !pendingUser  → <OnboardingWizard journey="founding" />   (the claim step
//                                 renders the Discord button with no identity, the code with one)
//
// The inner journey is keyed on `journey`, so a flip mid-flight remounts it: no typed code,
// handle or strip state bleeds from one journey into the other (the route-swap lesson).

export interface OnboardingWizardProps {
    journey: OnboardingJourney;
}

type Screen = 'claim' | 'handle' | 'verify';

const isForbidden = (e: unknown): boolean =>
    typeof e === 'object' && e !== null && (e as { status?: unknown }).status === 403;

/** The code's own outcomes: only these are followed by who reissues a code. */
// A claimant made to wait (`throttled`) is not one: their misses are theirs, and the code still works for the founder.
const CODE_OUTCOMES: ReadonlySet<string> = new Set(['expired', 'used']);

/** What the dispatcher answers for a throw it will not put in words. */
const OPAQUE_SERVER_WORDS = 'An internal server error occurred.';

/** A throw that is the session's, not the code's: the dispatcher's 401 (a lapsed or force-ended session). */
const isSessionLapsed = (e: unknown): boolean =>
    typeof e === 'object' && e !== null && (e as { status?: unknown }).status === 401;

/** The statuses whose words are a verdict: a 4xx but the session's, a timeout and a throttle; and the dispatcher's own 500,
 *  which is how it answers a handler's thrown words (org:claim's refusals among them). A 502 to 504 (the close's 503 too) is not. */
const isVerdictStatus = (status: unknown): boolean =>
    typeof status === 'number' && (status === 500 || (status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429));

/**
 * The words of a throw that is our server's refusal (apiService.rpc keeps the JSON body it answered with), or null: the
 * network, a throttle, a maintenance close, a lapsed session, a proxy's page and an opaque server error are not refusals and
 * go to the card's neutral failure (a lapsed session to its own outcome, before this is asked).
 */
const refusalWordsOf = (e: unknown): string | null => {
    if (typeof e !== 'object' || e === null || !isVerdictStatus((e as { status?: unknown }).status)) return null;
    const body = (e as { body?: unknown }).body;
    const words = body && typeof body === 'object' ? (body as { message?: unknown }).message : undefined;
    return typeof words === 'string' && words.trim() !== '' && words !== OPAQUE_SERVER_WORDS ? words : null;
};

function Journey({ journey }: OnboardingWizardProps) {
    const {
        pendingUser, currentUser, login, logout, claimOrg, claimAdminAccount, checkRsi, setPendingHandle, handleNewUserSetup,
    } = useSession();
    const { brandingConfig, discordConfig, themeConfig } = useConfig();

    const founding = journey === 'founding';
    // The identity this journey is showing. `pendingUser` is the live one; the finalize clears
    // it and the authed bundle replaces the whole wizard — but between those two renders, or
    // when that refresh fails, the VERIFY card must not go blank under an UNCLAIMED plate (a
    // person whose handle was just found is not an unclaimed org). So the last identity seen
    // is held for as long as this journey lives (a flip of `journey` remounts it clean). The
    // wire decisions below (claim, check, finalize) still read the LIVE `pendingUser`.
    const [heldIdentity, setHeldIdentity] = useState(pendingUser);
    if (pendingUser !== null && pendingUser !== heldIdentity) setHeldIdentity(pendingUser);
    const shownIdentity = pendingUser ?? heldIdentity;

    const claimed = founding ? shownIdentity?.claimed === true : true;
    const [screen, setScreen] = useState<Screen>(() => {
        if (founding && !claimed) return 'claim';
        return pendingUser?.rsiHandle ? 'verify' : 'handle';
    });
    const [expired, setExpired] = useState(false);
    // The tenant host the claim lede names; read once (render stays pure).
    const [host] = useState(() => (typeof window !== 'undefined' ? window.location.host : ''));

    const orgName = brandingConfig?.name || '';
    // The founding journey is the setup: the org's own ground on its root. A member's arrival declares none: it is on the ground
    // the body wears, the org's before a session (lib/ground.ts), with the org's colour fitted for it there (TenantSurface). Held
    // (lib/themeGround.ts DASHBOARD_LIGHT_LIVE false) the body is dark for every member, so the arrival declares the org's ground
    // on its own root, as it did before the dashboard had a light ground.
    const theme: DoorTheme | null = founding
        ? (claimed ? doorThemeOf(themeConfig) : PLATFORM_DOOR_THEME)
        : (DASHBOARD_LIGHT_LIVE ? null : doorThemeOf(themeConfig));
    const identity = shownIdentity
        ? { name: shownIdentity.name, avatarUrl: shownIdentity.avatarUrl }
        : currentUser
            ? { name: currentUser.name, avatarUrl: currentUser.avatarUrl }
            : null;

    const handle = shownIdentity?.rsiHandle ?? '';

    const claim = useCallback(async (code: string): Promise<ClaimStepOutcome> => {
        if (pendingUser) {
            let res: ClaimOrgResult;
            try {
                res = await claimOrg(code);
            } catch (e) {
                // The rsiCodeToken behind the claim was refused — the SESSION died, not the code
                // (token first: the code was never read). The card offers a fresh sign-in; any
                // other throw (a throttle, the network) is the card's neutral "didn't go through".
                if (isForbidden(e)) {
                    setExpired(true);
                    return { claimed: false, reason: 'session_expired' };
                }
                throw e;
            }
            if (res.claimed) return { claimed: true };
            if (res.reason === 'invalid') return { claimed: false, reason: 'invalid', attemptsLeft: res.attemptsLeft, message: res.message };
            return { claimed: false, reason: 'other', message: res.message, ownerFixes: CODE_OUTCOMES.has(res.reason) };
        }
        // A signed-in member on an org with no admin (its admin left, or a reload landed after
        // finalize but before the claim): org:claim promotes them; its refusals are throws.
        try {
            await claimAdminAccount(code);
            return { claimed: true };
        } catch (e) {
            // A lapsed session is the session's outcome, as the pending path's 403 is: a fresh sign-in, not a verdict on the code.
            if (isSessionLapsed(e)) {
                setExpired(true);
                return { claimed: false, reason: 'session_expired' };
            }
            // Only our server's refusal in words is a verdict; anything else is the card's neutral failure, as above.
            const message = refusalWordsOf(e);
            if (message === null) throw e;
            // org:claim's refusals carry no reason, so the owner sentence is not added: its words say who to ask.
            return /invalid/i.test(message)
                ? { claimed: false, reason: 'invalid', attemptsLeft: null, message }
                : { claimed: false, reason: 'other', message, ownerFixes: false };
        }
    }, [pendingUser, claimOrg, claimAdminAccount]);

    const onClaimed = useCallback(() => {
        // The signed-in path refreshes the boot payload inside claimAdminAccount, and DashboardApp
        // routes to the SetupWizard from there; only the pre-session path continues in this shell.
        if (!pendingUser) return;
        setScreen(pendingUser.rsiHandle ? 'verify' : 'handle');
    }, [pendingUser]);

    const onHandle = useCallback((next: string) => {
        setPendingHandle(next);
        setExpired(false);
        setScreen('verify');
    }, [setPendingHandle]);

    const check = useCallback(async (): Promise<RsiCheckResult> => {
        try {
            return await checkRsi(handle);
        } catch (e) {
            // The token behind the probe was refused — not a state of RSI, a state of the session.
            if (isForbidden(e)) setExpired(true);
            throw e;
        }
    }, [checkRsi, handle]);

    const onFound = useCallback(() => handleNewUserSetup(handle), [handleNewUserSetup, handle]);

    // The page that proves the handle waits for the next visit, not the next second.
    const onLater = useCallback(async () => {
        dismissHandleChange();
        try { await handleNewUserSetup(handle, true); } catch (e) { clearHandleChangeDismissal(); throw e; }
    }, [handleNewUserSetup, handle]);

    const rail: WizardShellRail = founding
        ? { steps: SETUP_STEPS, current: screen === 'claim' ? 'claim' : 'verify', label: RAIL_LABEL_SETUP, rings: true, card: screen }
        : { steps: MEMBER_STEPS, current: screen === 'handle' ? 'handle' : 'verify', label: RAIL_LABEL_MEMBER };
    const stepCount = rail.steps.length;
    const stepIndex = founding ? (screen === 'claim' ? 0 : 1) : (screen === 'handle' ? 1 : 2);

    const stuck = orgName && !founding ? stuckLine(orgName) : null;

    return (
        <WizardShell
            org={claimed && orgName ? { name: orgName, iconUrl: brandingConfig?.iconUrl } : null}
            chip={founding && claimed ? <Chip tone="ok" size="sm" data-testid="wizard-claimed-chip">{CLAIMED_CHIP}</Chip> : undefined}
            identity={identity}
            onSignOut={identity ? logout : undefined}
            rail={rail}
            theme={theme}
            // 12px, not the canvas's 11.5: the law's prose floor (a sentence, not a mono microlabel).
            foot={screen === 'verify' && stuck ? <span className="text-[12px] text-dim" data-testid="wizard-stuck">{stuck}</span> : undefined}
        >
            {screen === 'claim' && (
                <ClaimStep
                    host={host}
                    stepIndex={stepIndex}
                    stepCount={stepCount}
                    hasIdentity={identity !== null}
                    discordConfigured={!!discordConfig?.clientId}
                    onSignIn={login}
                    claim={claim}
                    onClaimed={onClaimed}
                    expired={expired}
                    onSignInAgain={login}
                />
            )}
            {screen === 'handle' && (
                <HandleStep
                    orgName={orgName}
                    initialHandle={handle}
                    stepIndex={stepIndex}
                    stepCount={stepCount}
                    onContinue={onHandle}
                />
            )}
            {screen === 'verify' && shownIdentity && (
                <VerifyStep
                    handle={handle}
                    code={shownIdentity.rsiVerificationCode}
                    stepIndex={stepIndex}
                    stepCount={stepCount}
                    check={check}
                    onFound={onFound}
                    onEditHandle={() => setScreen('handle')}
                    expired={expired}
                    onSignInAgain={login}
                    onLater={founding && shownIdentity.adminSetupToken ? onLater : undefined}
                />
            )}
        </WizardShell>
    );
}

export default function OnboardingWizard({ journey }: OnboardingWizardProps) {
    return <Journey key={journey} journey={journey} />;
}
