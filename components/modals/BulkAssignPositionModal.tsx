import React, { useState } from 'react';
import { useHR } from '../../contexts/HRContext';
import apiService from '../../services/apiService';
import BulkActionShell from '../shared/BulkActionShell';
import { Field, Select } from '../shared/ui';
import BulkProgressDisplay from '../shared/BulkProgressDisplay';
import { useBulkProgress } from '../../hooks/useBulkProgress';
import { useBulkActionFlow } from '../../hooks/useBulkActionFlow';
import { User } from '../../types';

interface Props {
    selectedUsers: User[];
    onClose: () => void;
}

/** Each selected member takes up the chosen position (their other positions stay). */
const BulkAssignPositionModal: React.FC<Props> = ({ selectedUsers, onClose }) => {
    const { hrPositions } = useHR();
    const [positionId, setPositionId] = useState<number | null>(null);
    const bulk = useBulkProgress<number>();

    const targetIds = selectedUsers.map((u) => u.id);

    useBulkActionFlow({
        state: bulk.state,
        aggregate: bulk.aggregate,
        total: bulk.total,
        onClose,
        successVerb: 'Assigned',
    });

    const onConfirm = () => {
        if (positionId == null) return;
        bulk.run(targetIds, async (chunk) => {
            const res = await apiService.rpc('admin:bulk_assign_position', { targetUserIds: chunk, positionId });
            return res?.data ?? res;
        });
    };

    const isRunning = bulk.state === 'running';
    const isFinished = bulk.state === 'done' || bulk.state === 'cancelled' || bulk.state === 'error';

    return (
        <BulkActionShell
            title="Assign a position"
            subtitle="Each selected member takes up this position. Their other positions stay."
            selectedUsers={selectedUsers}
            onClose={onClose}
            onConfirm={onConfirm}
            confirmLabel="Assign"
            confirmDisabled={positionId == null}
            busy={isRunning}
            hideFooter={isRunning || isFinished}
        >
            {!isRunning && !isFinished && (
                <Field label="Position">
                    <Select
                        value={positionId ?? ''}
                        onChange={(e) => setPositionId(e.target.value ? Number(e.target.value) : null)}
                    >
                        <option value="">Select a position</option>
                        {(hrPositions || []).map((p) => (
                            <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                    </Select>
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

export default BulkAssignPositionModal;
