import React, { useCallback, useEffect, useState } from 'react';
import { useSession } from '../../../../contexts/SessionContext';
import { useConfig } from '../../../../contexts/ConfigContext';
import { useData } from '../../../../contexts/DataContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import { holdSetupWizard, releaseSetupWizard } from '../../../../hooks/useSetupWizardHold';
import { canOpenConsolePage } from '../../../../lib/navManifest';
import type { ConsolePageId } from '../../../../lib/adminConsole/pages';
import { doorThemeOf, type DoorTheme } from '../../../../lib/orgTheme';
import { ActionButton, Banner, Chip } from '../../../shared/ui';
import WizardShell, { type WizardShellRail } from '../WizardShell';
import { CLAIMED_CHIP, RAIL_LABEL_SETUP } from '../onboardingCopy';
import IdentityStep from './IdentityStep';
import AlertsStep from './AlertsStep';
import FeaturesStep from './FeaturesStep';
import DoneStep from './DoneStep';
import { SETUP_STEPS } from './setupTypes';
import { type AuthedSetupStep, initialAuthedStep, SETUP_WIZARD_COPY } from './setupWizardCopy';

// =============================================================================
// SetupWizard — the signed-in half of first-time setup.
// =============================================================================
// DashboardApp mounts this once the founder's session exists and `setupState` says setup was
// started and not finished (`startedAt && !completedAt`), behind `admin:config:branding`. The
// same WizardShell as the pre-session steps; the same six-step rail with CLAIM and VERIFY drawn
// done; IDENTITY → ALERTS → FEATURES → DONE in the card slot. Each step is one card, one save
// (the step's own primary writes, then `onContinue`; BACK never writes) — this file only routes.
//
// THE HOLD: FINISH SETUP writes `completedAt` and refreshes `main` before it continues, which
// would unmount the wizard one render before DONE. The wizard raises `holdSetupWizard()` on
// mount and lowers it when the person LEAVES — GO TO THE DASHBOARD, a DONE row's link, FINISH
// LATER, or any unmount. DashboardApp's gate reads `setupPending || held` (hooks/useSetupWizardHold).
//
// FINISH LATER (the quiet header link): `admin:complete_setup { skipped: true }` so a returning
// admin is never trapped in the wizard — everything it would have asked is in Admin. A refusal
// keeps them here with the message; nothing else changes.

const messageOf = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'The server did not respond.');

export default function SetupWizard() {
    const { currentUser, logout } = useSession();
    const { brandingConfig, themeConfig, setupState, publicPageConfig } = useConfig();
    const { rpcAction, refreshMainState } = useData();
    const { setActiveView, openConsole } = useNavActions();
    const gateCtx = useViewGateContext();

    // A wizard mounted onto a completed setup (held through FINISH, or a hold that outlived a
    // sibling admin's completion) opens on DONE; otherwise on the first signed-in step.
    const [step, setStep] = useState<AuthedSetupStep>(() => initialAuthedStep(!!setupState?.completedAt));
    const [skipping, setSkipping] = useState(false);
    const [skipError, setSkipError] = useState<string | null>(null);

    // The hold (see the header): raised while mounted, lowered on unmount whatever the reason.
    useEffect(() => {
        holdSetupWizard();
        return () => releaseSetupWizard();
    }, []);

    const leaveFor = useCallback((view: 'admin' | 'dashboard') => {
        setActiveView(view);
        releaseSetupWizard();
    }, [setActiveView]);
    // A DONE row opens its own console page (every page has an address now).
    const openPage = useCallback((page: ConsolePageId) => {
        openConsole(page);
        releaseSetupWizard();
    }, [openConsole]);

    const finishLater = async () => {
        if (skipping) return;
        setSkipping(true);
        setSkipError(null);
        try {
            await rpcAction('admin:complete_setup', { skipped: true });
        } catch (e) {
            setSkipError(messageOf(e));
            setSkipping(false);
            return;
        }
        // Refresh after CRUD; a failed refetch never undoes the landed write (settings_update refetches).
        try { await refreshMainState(); } catch { /* best-effort */ }
        leaveFor('dashboard');
    };

    const theme: DoorTheme | null = doorThemeOf(themeConfig);

    const orgName = brandingConfig?.name || '';
    const rail: WizardShellRail = { steps: SETUP_STEPS, current: step, label: RAIL_LABEL_SETUP, rings: true };
    const stepCount = SETUP_STEPS.length;
    const indexOf = (key: AuthedSetupStep) => SETUP_STEPS.findIndex(s => s.key === key);

    return (
        <WizardShell
            org={{ name: orgName, iconUrl: brandingConfig?.iconUrl }}
            chip={<Chip tone="ok" size="sm" data-testid="setup-claimed-chip">{CLAIMED_CHIP}</Chip>}
            identity={currentUser ? { name: currentUser.name, avatarUrl: currentUser.avatarUrl } : null}
            onSignOut={logout}
            headerLink={step !== 'done' ? (
                <ActionButton
                    variant="link"
                    onClick={() => { void finishLater(); }}
                    loading={skipping}
                    className="flex-none"
                    data-testid="setup-finish-later"
                >
                    {SETUP_WIZARD_COPY.finishLater}
                </ActionButton>
            ) : undefined}
            rail={rail}
            width={step === 'identity' ? 'wide' : 'card'}
            theme={theme}
        >
            {skipError && (
                <Banner tone="risk" className="mb-[18px]" data-testid="setup-finish-later-failed" title={SETUP_WIZARD_COPY.finishLaterFailed}>
                    {skipError} {SETUP_WIZARD_COPY.finishLaterFailedBody}
                </Banner>
            )}
            {step === 'identity' && (
                <IdentityStep
                    onContinue={() => setStep('alerts')}
                    stepIndex={indexOf('identity')}
                    stepCount={stepCount}
                />
            )}
            {step === 'alerts' && (
                <AlertsStep
                    onBack={() => setStep('identity')}
                    onContinue={() => setStep('features')}
                    stepIndex={indexOf('alerts')}
                    stepCount={stepCount}
                />
            )}
            {step === 'features' && (
                <FeaturesStep
                    onBack={() => setStep('alerts')}
                    onContinue={() => setStep('done')}
                    stepIndex={indexOf('features')}
                    stepCount={stepCount}
                />
            )}
            {step === 'done' && (
                <DoneStep
                    onContinue={() => leaveFor('dashboard')}
                    stepIndex={indexOf('done')}
                    stepCount={stepCount}
                    fresh={setupState?.fresh === true}
                    pageOn={publicPageConfig?.enabled === true}
                    canOpen={(page: ConsolePageId, permission?: string) => canOpenConsolePage(page, gateCtx) && (permission === undefined || gateCtx.hasPermission(permission))}
                    onOpen={openPage}
                />
            )}
        </WizardShell>
    );
}
