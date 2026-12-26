import React, { useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import OverCapGraceBanner from './OverCapGraceBanner';
import ClientServicesUnavailableOverlay from './ClientServicesUnavailableOverlay';
import BulkDemoteModal from './BulkDemoteModal';
import { useNavActions } from '../../contexts/useNavActions';
import { resolvesOrgCap } from './orgCap';
import { isClientTier } from '../../lib/clientTier';
import ActionButton from '../shared/ui/surface/ActionButton';
import Modal from '../shared/ui/surface/Modal';

/** A wall's close request: nothing the member does lifts it, so it is heard and nothing happens. */
const stayPut = (): void => undefined;

/**
 * Routes the over-cap response into one of three states:
 *
 *   1. In grace period (over cap, server says NOT locked): admins see a
 *      non-blocking sticky banner with bulk-demote and upgrade CTAs. Members
 *      and Clients see nothing — dashboard remains fully usable.
 *   2. Post-grace, a Client (the system Client ROLE ID): sees a "services unavailable" overlay
 *      that doesn't mention members or admins, since end-users shouldn't
 *      be exposed to their org's billing state.
 *   3. Post-grace, Member/Dispatcher: sees the original lockout copy
 *      ("contact your administrator").
 *   3a. Post-grace, Admin: sees the original admin copy with manage/upgrade
 *      CTAs, identical to pre-feature behavior.
 *
 * If the org isn't over cap or has no member limit, this renders nothing.
 * Whether it draws anything for this viewer is also asked before its code is
 * (orgCap.ts drawsOrgCap, OrgCapEnforcement.tsx); tests/orgCapCode.test.tsx holds the two together.
 *
 * The post-grace boundary is `orgMeta.isLocked`, SERVER-derived from the same
 * read the dispatcher refuses writes on with 403 ORG_LOCKED. Now the screen and
 * the gate are one verdict. gracePeriodEndsAt still feeds the in-grace banner's
 * countdown.
 */
const OrgCapEnforcementOverlay: React.FC = () => {
    const { currentUser } = useAuth();
    const { orgMeta } = useData();
    const { setActiveView } = useNavActions();
    const [bulkDemoteOpen, setBulkDemoteOpen] = useState(false);

    if (!orgMeta) return null;
    // ── State 2 first: a Client (the system Client ROLE ID) is sent no plan facts, so the server's lock alone decides ──
    if (isClientTier(currentUser, orgMeta)) return orgMeta.isLocked ? <ClientServicesUnavailableOverlay /> : null;
    if (orgMeta.memberLimit == null) return null;
    if (orgMeta.memberCount <= orgMeta.memberLimit) return null;

    const isAdmin = resolvesOrgCap(currentUser);
    const graceEnd = orgMeta.gracePeriodEndsAt;

    // ── State 1: Grace period active (over cap, but the server has not locked) ──
    if (!orgMeta.isLocked) {
        // Over cap and unlocked means a grace window is open server-side; without
        // its deadline there is no countdown to show, so show nothing.
        if (!isAdmin || !graceEnd) return null;
        return (
            <>
                <OverCapGraceBanner
                    memberCount={orgMeta.memberCount}
                    memberLimit={orgMeta.memberLimit}
                    pricingTier={orgMeta.pricingTier ?? ''}
                    gracePeriodEndsAt={graceEnd}
                    onOpenBulkDemote={() => setBulkDemoteOpen(true)}
                />
                {bulkDemoteOpen && (
                    <BulkDemoteModal
                        key="grace"
                        memberCount={orgMeta.memberCount}
                        memberLimit={orgMeta.memberLimit}
                        onClose={() => setBulkDemoteOpen(false)}
                    />
                )}
            </>
        );
    }

    // ── State 3: Post-grace, hard lockout (Member/Dispatcher/Admin) ──
    // A wall on the kit Modal: no X, Esc and the backdrop keep it, focus stays in it and the dashboard beneath is inert.
    // Bulk demote opens over it (a later dialog sits above in the top layer), and closes back to it. One left open from the
    // banner when the lock lands is keyed apart, so it mounts again after the wall and stays above it.
    const over = orgMeta.memberCount - orgMeta.memberLimit;
    return (
        <>
            <Modal
                open
                wall
                onClose={stayPut}
                tone="danger"
                size="standard"
                title="Organisation over member limit"
                consequence="Capacity exceeded"
                data-testid="org-cap-lock"
                footer={isAdmin ? (
                    <>
                        <ActionButton
                            variant="ghost"
                            className="max-md:min-h-11"
                            icon={<i aria-hidden="true" className="fa-solid fa-arrow-up-right-from-square" />}
                            onClick={() => window.open(`${window.location.protocol}//manage.${window.location.host.split('.').slice(1).join('.')}`, '_blank')}
                        >
                            Upgrade plan
                        </ActionButton>
                        <ActionButton
                            variant="primary"
                            className="max-md:min-h-11"
                            icon={<i aria-hidden="true" className="fa-solid fa-users-gear" />}
                            onClick={() => setBulkDemoteOpen(true)}
                        >
                            Bulk demote
                        </ActionButton>
                    </>
                ) : undefined}
            >
                <div className="space-y-4">
                    <div className="bg-panel-2 border border-line-2 rounded-lg p-4 flex items-center justify-between">
                        <div>
                            <div className="text-mute text-xs font-medium mb-1">Members</div>
                            <div className="text-ink font-semibold text-xl tabular-nums">
                                <span className="text-risk">{orgMeta.memberCount}</span>
                                <span className="text-dim mx-1">/</span>
                                <span>{orgMeta.memberLimit}</span>
                            </div>
                        </div>
                        <div className="text-right">
                            <div className="text-mute text-xs font-medium mb-1">Plan</div>
                            <div className="text-ink font-semibold capitalize">{orgMeta.pricingTier ?? ''}</div>
                        </div>
                    </div>

                    {isAdmin ? (
                        <>
                            <p className="text-ink-2 text-sm leading-relaxed">
                                Your organisation has <strong className="text-risk">{over} more members</strong> than
                                your <strong className="text-ink capitalize">{orgMeta.pricingTier ?? ''}</strong> plan allows.
                                To restore dashboard access for all members, demote excess members to the <strong className="text-ink">Client</strong> role.
                            </p>
                            <div className="text-center">
                                <ActionButton variant="link" size="sm" onClick={() => setActiveView('admin')}>Open the Admin console</ActionButton>
                            </div>
                        </>
                    ) : (
                        <>
                            <p className="text-ink-2 text-sm leading-relaxed">
                                Your organisation has exceeded its plan member limit. Dashboard access is temporarily restricted
                                until your administrator reduces the member count or upgrades the plan.
                            </p>
                            <div className="bg-panel-2 border border-line-2 rounded-lg p-4 text-center">
                                <i aria-hidden="true" className="fa-solid fa-headset text-accent text-2xl mb-2"></i>
                                <p className="text-mute text-sm">Please contact your organisation administrator for assistance.</p>
                            </div>
                        </>
                    )}
                </div>
            </Modal>
            {isAdmin && bulkDemoteOpen && (
                <BulkDemoteModal
                    key="lock"
                    memberCount={orgMeta.memberCount}
                    memberLimit={orgMeta.memberLimit}
                    onClose={() => setBulkDemoteOpen(false)}
                />
            )}
        </>
    );
};

export default OrgCapEnforcementOverlay;
