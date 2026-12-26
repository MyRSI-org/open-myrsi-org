import React, { useState } from 'react';
import { useMembers } from '../../contexts/MembersContext';
import { useAuth } from '../../contexts/AuthContext';
import apiService from '../../services/apiService';
import BulkActionShell from '../shared/BulkActionShell';
import { Field, Select } from '../shared/ui';
import BulkProgressDisplay from '../shared/BulkProgressDisplay';
import { useBulkProgress } from '../../hooks/useBulkProgress';
import { useBulkActionFlow } from '../../hooks/useBulkActionFlow';
import { User } from '../../types';
import { citationProblem } from '../../lib/commendations';
import CitationField from './CitationField';

interface Props {
    selectedUsers: User[];
    onClose: () => void;
}

/**
 * Grants the chosen commendation to all selected users, with ONE citation shared across the batch
 * (after-action recognition where everyone gets credit for the same op). The citation is
 * required: the server refuses a blank one in words, so the form never offers it.
 */
const BulkGrantCommendationModal: React.FC<Props> = ({ selectedUsers, onClose }) => {
    const { commendations } = useMembers();
    const { currentUser } = useAuth();
    const [commendationId, setCommendationId] = useState<number | null>(null);
    const [reason, setReason] = useState('');
    const bulk = useBulkProgress<number>();

    // Never the presser: the server refuses a commendation to yourself, and with it the whole call. They are left out, and told.
    const targets = selectedUsers.filter((u) => u.id !== currentUser?.id);
    const targetIds = targets.map((u) => u.id);
    const presserLeftOut = targets.length < selectedUsers.length;

    useBulkActionFlow({
        state: bulk.state,
        aggregate: bulk.aggregate,
        total: bulk.total,
        onClose,
        successVerb: 'Granted',
    });

    const citationRefused = citationProblem(reason) !== null;

    const onConfirm = () => {
        if (commendationId == null || citationRefused) return;
        bulk.run(targetIds, async (chunk) => {
            const res = await apiService.rpc('admin:bulk_grant_commendation', {
                targetUserIds: chunk,
                commendationId,
                reason: reason.trim(),
            });
            return res?.data ?? res;
        });
    };

    const isRunning = bulk.state === 'running';
    const isFinished = bulk.state === 'done' || bulk.state === 'cancelled' || bulk.state === 'error';

    return (
        <BulkActionShell
            title="Grant a commendation"
            subtitle="The chosen commendation will be awarded to every selected member."
            selectedUsers={targets}
            onClose={onClose}
            onConfirm={onConfirm}
            confirmLabel="Grant"
            confirmDisabled={commendationId == null || citationRefused || targets.length === 0}
            busy={isRunning}
            hideFooter={isRunning || isFinished}
        >
            {!isRunning && !isFinished && (
                <div className="flex flex-col gap-4">
                    {presserLeftOut && <p className="text-[12.5px] text-ink-2" data-testid="bulk-grant-self-left-out">You are left out of this grant: nobody awards themselves.</p>}
                    <Field label="Commendation">
                        <Select
                            value={commendationId ?? ''}
                            onChange={(e) => setCommendationId(e.target.value ? Number(e.target.value) : null)}
                        >
                            <option value="">Select a commendation</option>
                            {(commendations || []).filter((c) => c.catalogued !== false).map((c) => (
                                <option key={c.id} value={c.id}>{c.name}</option>
                            ))}
                        </Select>
                    </Field>
                    <CitationField value={reason} onChange={setReason} />
                </div>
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

export default BulkGrantCommendationModal;
