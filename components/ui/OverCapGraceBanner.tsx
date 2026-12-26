import React, { useState } from 'react';
import { ActionButton } from '../shared/ui';

interface Props {
    memberCount: number;
    memberLimit: number;
    pricingTier: string;
    gracePeriodEndsAt: string;
    onOpenBulkDemote: () => void;
}

/**
 * Warning strip shown to admins during the 14-day grace period after
 * an org reverts to a tier whose member cap is below its current member
 * count. Non-blocking — the dashboard remains fully usable. Members and
 * Clients see nothing during grace; only when the grace window expires
 * does the existing OrgCapEnforcementOverlay's hard lockout kick in.
 *
 * Two actions: Bulk Demote (opens BulkDemoteModal in-place) and Upgrade
 * Plan (opens the server settings in a new tab where the org owner can
 * change their subscription).
 */
const OverCapGraceBanner: React.FC<Props> = ({
    memberCount,
    memberLimit,
    pricingTier,
    gracePeriodEndsAt,
    onOpenBulkDemote,
}) => {
    const overBy = Math.max(0, memberCount - memberLimit);
    // Snapshot "now" once at mount (a non-ticking banner): keeps render pure
    // while preserving the displayed days-left, which is recomputed only when
    // the grace-period prop changes.
    const [nowMs] = useState(() => Date.now());
    const endsAt = new Date(gracePeriodEndsAt);
    const daysLeft = Math.max(0, Math.ceil((endsAt.getTime() - nowMs) / 86_400_000));

    const portalHost = window.location.host.split('.').slice(1).join('.');
    const portalUrl = `${window.location.protocol}//manage.${portalHost}`;

    // A strip in the shell's full-width top stack, under the EAM bands and MyRSI's notices: in the stack's flow, so
    // it pushes the page down and never covers them.
    return (
        <div data-testid="over-cap-grace" className="border-b border-warn/30 bg-warn/10">
            <div className="max-w-7xl mx-auto px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-3">
                <div className="flex items-start sm:items-center gap-3 flex-1 min-w-0">
                    <div className="w-9 h-9 rounded-full bg-warn/15 flex items-center justify-center shrink-0">
                        <i className="fa-solid fa-triangle-exclamation text-warn text-sm"></i>
                    </div>
                    <div className="min-w-0">
                        <div className="text-[13.5px] font-semibold text-ink">
                            Over member cap on the <span className="capitalize">{pricingTier}</span> plan
                        </div>
                        <div className="mt-0.5 text-[12.5px] text-ink-2">
                            <strong className="text-warn">{memberCount}</strong> members /
                            <span className="mx-1">{memberLimit}</span>
                            ({overBy} over).
                            Resolve within <strong className="text-warn">{daysLeft} day{daysLeft === 1 ? '' : 's'}</strong> or your
                            dashboard will be locked for non-admin users.
                        </div>
                    </div>
                </div>
                <div className="flex gap-2 shrink-0">
                    <ActionButton size="sm" icon={<i className="fa-solid fa-users-gear" />} onClick={onOpenBulkDemote}>Bulk demote</ActionButton>
                    <ActionButton variant="ghost" size="sm" href={portalUrl} target="_blank" icon={<i className="fa-solid fa-arrow-up-right-from-square" />}>Upgrade plan</ActionButton>
                </div>
            </div>
        </div>
    );
};

export default OverCapGraceBanner;
