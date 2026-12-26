import React, { useEffect, useState } from 'react';
import { useData } from '../../contexts/DataContext';
import apiService from '../../services/apiService';
import BulkActionShell from '../shared/BulkActionShell';
import BulkProgressDisplay from '../shared/BulkProgressDisplay';
import { SkeletonRows } from '../shared/ui';
import { SKELETON_DELAY_MS } from '../shared/ui/surface/useShownAfter';
import { useBulkProgress } from '../../hooks/useBulkProgress';
import { User } from '../../types';
import { useNotification } from '../../contexts/NotificationContext';

interface Props {
    selectedUsers: User[];
    onClose: () => void;
}

interface LiveStats {
    memberCount: number;
    memberLimit: number | null;
    pricingTier: string;
    headroom: number | null;
}

/**
 * Promotes the pre-selected users to the org's Member role, respecting
 * the tier member cap. Calls org:get_live_member_stats on open to show
 * an accurate preview (cached member_count column may be stale). The
 * server-side bulk action also re-counts so two admins racing the modal
 * can't both believe they have full headroom.
 */
const BulkPromoteToMemberModal: React.FC<Props> = ({ selectedUsers, onClose }) => {
    const { refreshMainState } = useData();
    const { addToast } = useNotification();
    const bulk = useBulkProgress<number>();

    const [stats, setStats] = useState<LiveStats | null>(null);
    const [statsError, setStatsError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await apiService.rpc('org:get_live_member_stats', {});
                if (cancelled) return;
                setStats(res?.data ?? res);
            } catch (e: any) {
                if (cancelled) return;
                setStatsError(e?.message || 'Failed to load member stats');
            }
        })();
        return () => { cancelled = true; };
    }, []);

    const targetIds = selectedUsers.map((u) => u.id);
    const headroom = stats?.headroom ?? null;
    const willPromote = headroom == null ? targetIds.length : Math.min(targetIds.length, headroom);
    const willSkip = Math.max(0, targetIds.length - willPromote);

    const onConfirm = () => {
        bulk.run(targetIds, async (chunk) => {
            const res = await apiService.rpc('admin:bulk_promote_users', { targetUserIds: chunk });
            return res?.data ?? res;
        });
    };

    useEffect(() => {
        if (bulk.state === 'done' || bulk.state === 'cancelled') {
            const total = targetIds.length;
            const wasCancelled = bulk.state === 'cancelled';
            const cap = bulk.aggregate.capExceeded ?? 0;
            const parts: string[] = [`Promoted ${bulk.aggregate.updated}`];
            if (bulk.aggregate.skipped > 0) parts.push(`${bulk.aggregate.skipped} skipped`);
            if (cap > 0) parts.push(`${cap} over your member capacity`);
            const msg = wasCancelled
                ? `Cancelled: updated ${bulk.aggregate.updated} of ${total}`
                : parts.join(', ');
            addToast(
                msg,
                <i className="fa-solid fa-circle-check" />,
                'bg-ok/10 text-ok border-ok/50',
            );
            refreshMainState();
            const id = window.setTimeout(onClose, 1500);
            return () => window.clearTimeout(id);
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional auto-close on bulk completion: keyed on bulk.state transitions only; aggregate fields and onClose/refreshMainState are read for the one-shot toast/close, not as triggers.
    }, [bulk.state]);

    const isRunning = bulk.state === 'running';
    const isFinished = bulk.state === 'done' || bulk.state === 'cancelled' || bulk.state === 'error';

    return (
        <BulkActionShell
            title="Promote to Member"
            subtitle="They move to the Member permission set and get a service record. Their requests stay attached."
            selectedUsers={selectedUsers}
            onClose={onClose}
            onConfirm={onConfirm}
            confirmLabel={`Promote ${willPromote}`}
            confirmDisabled={!stats || willPromote === 0}
            busy={isRunning}
            footerNote={
                // While the stats are out the body's skeleton says the wait, and a failed read its alert: no words here.
                stats != null && willSkip > 0
                    ? `${willSkip} ${willSkip === 1 ? 'stays a client' : 'stay clients'}: promoting them would take you past your ${stats.memberLimit ?? '∞'} members.`
                    : ''
            }
            hideFooter={isRunning || isFinished}
        >
            {statsError && (
                <div role="alert" className="rounded-lg border border-risk/30 bg-risk/5 px-3 py-2 text-[12.5px] text-ink">
                    {statsError}
                </div>
            )}
            {!stats && !statsError && (
                <SkeletonRows rows={1} bar="h-14 rounded-lg" label="Loading current member stats" delay={SKELETON_DELAY_MS} />
            )}
            {stats && !isRunning && !isFinished && (
                <div className="grid grid-cols-3 gap-2">
                    <div className="rounded-lg border border-line bg-well px-3 py-2">
                        <div className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-mute">Current</div>
                        <div className="font-mono text-[17px] font-semibold tabular-nums text-ink">{stats.memberCount}</div>
                    </div>
                    <div className="rounded-lg border border-line bg-well px-3 py-2">
                        <div className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-mute">Cap</div>
                        <div className="font-mono text-[17px] font-semibold tabular-nums text-ink">{stats.memberLimit ?? '∞'}</div>
                    </div>
                    <div className="rounded-lg border border-line bg-well px-3 py-2">
                        <div className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-mute">Headroom</div>
                        <div className="font-mono text-[17px] font-semibold tabular-nums text-ink">
                            {headroom ?? '∞'}
                        </div>
                    </div>
                </div>
            )}
            {(isRunning || isFinished) && (
                <BulkProgressDisplay
                    state={bulk.state}
                    processed={bulk.processed}
                    total={bulk.total}
                    aggregate={bulk.aggregate}
                    onCancel={bulk.cancel}
                    showCapExceeded
                    error={bulk.error}
                />
            )}
        </BulkActionShell>
    );
};

export default BulkPromoteToMemberModal;
