import React, { useState } from 'react';
import { useMembers } from '../../contexts/MembersContext';
import apiService from '../../services/apiService';
import BulkActionShell from '../shared/BulkActionShell';
import { Field, Select, TextArea } from '../shared/ui';
import BulkProgressDisplay from '../shared/BulkProgressDisplay';
import { useBulkProgress } from '../../hooks/useBulkProgress';
import { useBulkActionFlow } from '../../hooks/useBulkActionFlow';
import { User } from '../../types';
import { RANK_REASON_MAX, rankReasonOf } from '../../lib/memberProfile';

interface Props {
    selectedUsers: User[];
    onClose: () => void;
}

/**
 * Assigns the chosen rank to all selected users. 066: once a rank is chosen it asks why, required while any selected
 * member holds another rank, judged by the server's own rankReasonOf before anything is sent.
 */
const BulkAssignRankModal: React.FC<Props> = ({ selectedUsers, onClose }) => {
    const { ranks } = useMembers();
    const [rankId, setRankId] = useState<number | null>(null);
    const [rankReason, setRankReason] = useState('');
    const bulk = useBulkProgress<number>();

    const targetIds = selectedUsers.map((u) => u.id);

    useBulkActionFlow({
        state: bulk.state,
        aggregate: bulk.aggregate,
        total: bulk.total,
        onClose,
        successVerb: 'Assigned',
    });

    const reasonRequired = rankId != null && selectedUsers.some((u) => u.rank?.id != null && u.rank.id !== rankId);
    const reason = rankReasonOf(rankReason);
    const reasonReady = reason.ok || (!reasonRequired && rankReason.trim() === '');

    const onConfirm = () => {
        if (rankId == null || !reasonReady) return;
        const sent = reason.ok ? { rankReason: reason.reason } : {};
        bulk.run(targetIds, async (chunk) => {
            const res = await apiService.rpc('admin:bulk_assign_rank', { targetUserIds: chunk, rankId, ...sent });
            return res?.data ?? res;
        });
    };

    const isRunning = bulk.state === 'running';
    const isFinished = bulk.state === 'done' || bulk.state === 'cancelled' || bulk.state === 'error';

    // Sorted lowest-to-highest by sortOrder so most common assignments are at top.
    const sortedRanks = [...(ranks || [])].sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999));

    return (
        <BulkActionShell
            title="Assign a rank"
            subtitle="All selected members will be set to the chosen rank."
            selectedUsers={selectedUsers}
            onClose={onClose}
            onConfirm={onConfirm}
            confirmLabel="Assign"
            confirmDisabled={rankId == null || !reasonReady}
            busy={isRunning}
            hideFooter={isRunning || isFinished}
        >
            {!isRunning && !isFinished && (
                <Field label="Rank">
                    <Select
                        value={rankId ?? ''}
                        onChange={(e) => setRankId(e.target.value ? Number(e.target.value) : null)}
                    >
                        <option value="">Select a rank</option>
                        {sortedRanks.map((r) => (
                            <option key={r.id} value={r.id}>{r.name}</option>
                        ))}
                    </Select>
                </Field>
            )}
            {!isRunning && !isFinished && rankId != null && (
                <Field
                    label="Reason for the rank change"
                    required={reasonRequired}
                    aside={(
                        <span className="font-mono tabular-nums" data-testid="bulk-rank-reason-count">
                            {`${rankReason.length} / ${RANK_REASON_MAX}`}
                        </span>
                    )}
                >
                    <TextArea
                        rows={2}
                        maxLength={RANK_REASON_MAX}
                        value={rankReason}
                        onChange={(e) => setRankReason(e.target.value)}
                        className="min-h-[64px]"
                    />
                </Field>
            )}
            {(isRunning || isFinished) && (
                <BulkProgressDisplay
                    state={bulk.state}
                    processed={bulk.processed}
                    total={bulk.total}
                    aggregate={bulk.aggregate}
                    onCancel={bulk.cancel}
                    error={bulk.error}
                />
            )}
        </BulkActionShell>
    );
};

export default BulkAssignRankModal;
