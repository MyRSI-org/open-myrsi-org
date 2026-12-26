import React, { useCallback, useState } from 'react';
import { ActionButton, Chip, Modal, MonoLabel } from '../../shared/ui';
import { useSession } from '../../../contexts/SessionContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { useNow } from '../../../hooks/useNow';
import { useRsiWatch } from '../../../hooks/useRsiWatch';
import { doorThemeOf } from '../../../lib/orgTheme';
import { DASHBOARD_LIGHT_LIVE } from '../../../lib/themeGround';
import { clearHandleChangeDismissal, dismissHandleChange } from '../../../lib/handleChangeDismiss';
import type { RsiCheckResult } from '../../../services/apiService';
import WizardShell from './WizardShell';
import { BioLink, CardLede, CodeBox, StepCard, WatchStrip } from './VerifyBits';
import {
    CANCEL_CHANGE, CANCEL_MODAL_CONFIRM, CANCEL_MODAL_KEEP, CANCEL_MODAL_TITLE, cancelModalConsequence, CHANGE_FOUND_META,
    CHANGE_PENDING_CHIP, CHANGE_TITLE, changeFoundTitle, changeLede, CURRENT_LABEL, handleChangeSteps, hasNoHandle, keepWorkingAs,
    NEW_LABEL, nextCheckWord, NOT_FOUND_BODY_CHANGE, PROVE_CHIP, proveLede, RAIL_LABEL_HANDLE_CHANGE, UNREACHABLE_BODY_CHANGE, VERIFY_TITLE, watchingHandle,
} from './onboardingCopy';

// =============================================================================
// HandleChangeJourney — "Confirm the new handle".
// =============================================================================
// Same card, same code, same polling — the rail collapses to the two handles because there is
// only one thing to do. The old handle stays LIVE until the new one verifies (the server never
// touched `rsi_handle`), so this is a page the member may leave: "Keep working as @old for now"
// sets the tab's dismissal flag and DashboardApp shows the dashboard again. The probe is
// `user:check_rsi_update` (read-only); `found` commits through `user:verify_rsi_update` and the
// refresh clears `rsiHandlePending`, which unmounts this page. CANCEL CHANGE asks first (a kit
// Modal, warn) and then `user:cancel_rsi_update`. A member with NO handle reads the no-handle
// words, a NO HANDLE rail step, and a band with only the new handle: nothing is struck.

export default function HandleChangeJourney() {
    const { currentUser, checkRsiUpdate, verifyRsiHandleUpdate, cancelRsiHandleUpdate, logout } = useSession();
    const { brandingConfig, themeConfig } = useConfig();
    const [cancelOpen, setCancelOpen] = useState(false);
    const [cancelling, setCancelling] = useState(false);
    const [cancelError, setCancelError] = useState<string | null>(null);
    const now = useNow(1_000).getTime();

    const oldHandle = currentUser?.rsiHandle ?? '';
    const newHandle = currentUser?.rsiHandlePending ?? '';
    const own = oldHandle === newHandle;
    const code = currentUser?.rsiVerificationCode ?? '';
    const userId = currentUser?.id;

    const check = useCallback(async (): Promise<RsiCheckResult> => {
        const res = await checkRsiUpdate();
        // No change pending any more (cancelled from another tab, or already promoted): the
        // refresh that follows clears this page; until then, keep the strip honest and quiet.
        if (res.status === 'none') return { status: 'throttled', retryAfterMs: 8_000 };
        return res;
    }, [checkRsiUpdate]);

    const onFound = useCallback(async () => {
        await verifyRsiHandleUpdate();
        clearHandleChangeDismissal();
    }, [verifyRsiHandleUpdate]);

    const watch = useRsiWatch({ check, onFound, enabled: Boolean(newHandle) });

    const confirmCancel = useCallback(async () => {
        if (userId === undefined) return;
        setCancelling(true);
        setCancelError(null);
        try {
            await cancelRsiHandleUpdate(userId);
            clearHandleChangeDismissal();
            setCancelOpen(false);
        } catch (e) {
            setCancelError(e instanceof Error && e.message ? e.message : 'Could not cancel the change. Please try again.');
        } finally {
            setCancelling(false);
        }
    }, [cancelRsiHandleUpdate, userId]);

    if (!currentUser || !newHandle) return null;

    return (
        <WizardShell
            org={{ name: brandingConfig?.name || '', iconUrl: brandingConfig?.iconUrl }}
            chip={<Chip tone="warn" size="sm" data-testid="change-pending-chip">{own ? PROVE_CHIP : CHANGE_PENDING_CHIP}</Chip>}
            identity={{ name: currentUser.name, avatarUrl: currentUser.avatarUrl }}
            onSignOut={logout}
            rail={{ steps: own ? handleChangeSteps('', newHandle).slice(1) : handleChangeSteps(oldHandle, newHandle), current: 'new', label: RAIL_LABEL_HANDLE_CHANGE, size: 'sm' }}
            // No ground of its own: a member's own page, on the ground the body wears (theirs, else the org's: lib/ground.ts),
            // with the org's colour fitted for it there (TenantSurface). Held (lib/themeGround.ts DASHBOARD_LIGHT_LIVE false) the
            // body is dark for every member, so the page declares the org's ground on its own root, as it did before.
            theme={DASHBOARD_LIGHT_LIVE ? null : doorThemeOf(themeConfig)}
            foot={(
                <ActionButton variant="link" onClick={dismissHandleChange} data-testid="keep-working-link">
                    {keepWorkingAs(oldHandle)}
                </ActionButton>
            )}
        >
            <StepCard aria-labelledby="handle-change-title" data-testid="handle-change">
                <div className="flex flex-wrap items-center gap-[14px] border-b border-line-2 bg-chrome px-[22px] py-[18px]" data-testid="handle-change-band">
                    {!own && !hasNoHandle(oldHandle) && (
                        <>
                            <div className="min-w-0">
                                <MonoLabel as="div" size="xs" tone="dim" weight="normal">{CURRENT_LABEL}</MonoLabel>
                                <div className="mt-2 font-mono text-[14px] font-medium leading-none text-dim line-through">@{oldHandle}</div>
                            </div>
                            <i className="fa-solid fa-arrow-right text-[12px] text-trace" aria-hidden="true" />
                        </>
                    )}
                    <div className="min-w-0">
                        <MonoLabel as="div" size="xs" tone="accent" weight="normal">{own ? CURRENT_LABEL : NEW_LABEL}</MonoLabel>
                        <div className="mt-2 font-mono text-[14px] font-medium leading-none text-ink">@{newHandle}</div>
                    </div>
                    <div className="flex-1" />
                    {!own && (
                        <ActionButton variant="link" onClick={() => setCancelOpen(true)} data-testid="cancel-change">
                            <MonoLabel size="sm" tone="mute" className="hover:text-ink">{CANCEL_CHANGE}</MonoLabel>
                        </ActionButton>
                    )}
                </div>

                <div className="px-[22px] pb-[22px] pt-[22px]">
                    <h1 id="handle-change-title" className="text-[20px] font-bold leading-[1.25] tracking-[-0.015em] text-ink text-pretty">{own ? VERIFY_TITLE : CHANGE_TITLE}</h1>
                    <CardLede>{own ? proveLede(oldHandle) : changeLede(oldHandle)}</CardLede>
                    <CodeBox code={code} className="mt-[17px]" />
                    <BioLink className="mt-[10px]" />
                </div>

                <WatchStrip
                    watch={watch}
                    handle={newHandle}
                    now={now}
                    watchingTitle={watchingHandle(newHandle)}
                    watchingMeta={nextCheckWord({ now, nextAt: watch.nextAt, checking: watch.checking })}
                    foundTitle={changeFoundTitle(newHandle)}
                    foundMeta={CHANGE_FOUND_META}
                    notFoundBody={NOT_FOUND_BODY_CHANGE}
                    // The pending handle and its code sit on the member's own row, behind the
                    // session cookie; no tab store, no fresh code on the way back.
                    unreachableBody={UNREACHABLE_BODY_CHANGE}
                />
            </StepCard>

            <Modal
                open={cancelOpen}
                onClose={() => { if (!cancelling) setCancelOpen(false); }}
                size="confirm"
                tone="warn"
                title={CANCEL_MODAL_TITLE}
                consequence={cancelModalConsequence(oldHandle)}
                footer={(
                    <>
                        <ActionButton variant="ghost" size="sm" onClick={() => setCancelOpen(false)} disabled={cancelling}>{CANCEL_MODAL_KEEP}</ActionButton>
                        <ActionButton variant="primary" size="sm" onClick={() => { void confirmCancel(); }} loading={cancelling} data-testid="cancel-change-confirm">{CANCEL_MODAL_CONFIRM}</ActionButton>
                    </>
                )}
                data-testid="cancel-change-modal"
            >
                {cancelError
                    ? <p role="alert" className="text-[12.5px] text-risk">{cancelError}</p>
                    : <p className="text-[12.5px] leading-[1.55] text-mute">The pending change is dropped and the page goes back to your dashboard. Start it again from your profile whenever you like.</p>}
            </Modal>
        </WizardShell>
    );
}
