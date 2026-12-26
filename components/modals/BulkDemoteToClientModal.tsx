import React from 'react';
import apiService from '../../services/apiService';
import BulkActionShell from '../shared/BulkActionShell';
import BulkProgressDisplay from '../shared/BulkProgressDisplay';
import { useBulkProgress } from '../../hooks/useBulkProgress';
import { useBulkActionFlow } from '../../hooks/useBulkActionFlow';
import { User } from '../../types';

interface Props {
    selectedUsers: User[];
    onClose: () => void;
}

/**
 * Toolbar-flavoured bulk demote: takes pre-selected users from the row
 * checkboxes and dispatches `admin:bulk_demote_to_client`. Distinct from
 * the in-modal selection flow used by `BulkDemoteModal` (which is
 * launched from the over-cap grace banner without prior selection state).
 */
const BulkDemoteToClientModal: React.FC<Props> = ({ selectedUsers, onClose }) => {
    const bulk = useBulkProgress<number>();

    const targetIds = selectedUsers.map((u) => u.id);

    useBulkActionFlow({
        state: bulk.state,
        aggregate: bulk.aggregate,
        total: bulk.total,
        onClose,
        successVerb: 'Demoted',
    });

    const onConfirm = () => {
        bulk.run(targetIds, async (chunk) => {
            const res = await apiService.rpc('admin:bulk_demote_to_client', { targetUserIds: chunk });
            return res?.data ?? res;
        });
    };

    const isRunning = bulk.state === 'running';
    const isFinished = bulk.state === 'done' || bulk.state === 'cancelled' || bulk.state === 'error';

    return (
        <BulkActionShell
            title="Demote to Client"
            subtitle="Their permission set becomes Client. Rank, unit and records stay."
            selectedUsers={selectedUsers}
            onClose={onClose}
            onConfirm={onConfirm}
            confirmLabel={`Demote ${selectedUsers.length}`}
            busy={isRunning}
            hideFooter={isRunning || isFinished}
        >
            {!isRunning && !isFinished && (
                <div className="rounded-lg border border-risk/30 bg-risk/5 px-3 py-2 text-[12.5px] text-ink">
                    <i className="fa-solid fa-triangle-exclamation mr-2 text-risk" aria-hidden="true" />
                    Check the names before you confirm. You can promote them back from People › Clients.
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

export default BulkDemoteToClientModal;
