import React, { useState } from 'react';
import apiService from '../../services/apiService';
import BulkActionShell from '../shared/BulkActionShell';
import { Field, Segmented } from '../shared/ui';
import BulkProgressDisplay from '../shared/BulkProgressDisplay';
import { useBulkProgress } from '../../hooks/useBulkProgress';
import { useBulkActionFlow } from '../../hooks/useBulkActionFlow';
import { User } from '../../types';

const FLAG_OPTIONS = [
    { value: 'on', label: 'Enable' },
    { value: 'off', label: 'Disable' },
] as const;

interface Props {
    /** VIP is a hand-set flag beside the reputation band. */
    flag: 'is_affiliate' | 'is_vip';
    selectedUsers: User[];
    onClose: () => void;
}

const FLAG_LABEL: Record<Props['flag'], string> = {
    is_affiliate: 'Affiliate',
    is_vip: 'VIP',
};

const FLAG_ACTION: Record<Props['flag'], string> = {
    is_affiliate: 'admin:bulk_set_affiliate',
    is_vip: 'admin:bulk_set_vip',
};

/**
 * Sets the is_affiliate / is_vip boolean to an explicit value across the
 * selection. Bulk action takes a value (not a toggle) since toggling
 * mixed-state selections produces inconsistent outcomes that admins
 * almost never want.
 *
 * Server enforces a Client-tier guard per row — non-Clients in the
 * selection are silently counted as skipped.
 */
const BulkSetClientFlagModal: React.FC<Props> = ({ flag, selectedUsers, onClose }) => {
    const [value, setValue] = useState<boolean>(true);
    const bulk = useBulkProgress<number>();

    const targetIds = selectedUsers.map((u) => u.id);
    const label = FLAG_LABEL[flag];

    useBulkActionFlow({
        state: bulk.state,
        aggregate: bulk.aggregate,
        total: bulk.total,
        onClose,
        successVerb: 'Updated',
    });

    const onConfirm = () => {
        bulk.run(targetIds, async (chunk) => {
            const res = await apiService.rpc(FLAG_ACTION[flag], { targetUserIds: chunk, value });
            return res?.data ?? res;
        });
    };

    const isRunning = bulk.state === 'running';
    const isFinished = bulk.state === 'done' || bulk.state === 'cancelled' || bulk.state === 'error';

    return (
        <BulkActionShell
            title={`Set the ${label} flag`}
            subtitle={`Apply to ${selectedUsers.length} ${selectedUsers.length === 1 ? 'client' : 'clients'} (non-Client users will be skipped).`}
            selectedUsers={selectedUsers}
            onClose={onClose}
            onConfirm={onConfirm}
            confirmLabel={value ? `Enable ${label}` : `Disable ${label}`}
            busy={isRunning}
            hideFooter={isRunning || isFinished}
        >
            {!isRunning && !isFinished && (
                <Field label={`Set ${label} to`} control={false}>
                    <Segmented
                        label={`Set ${label} to`}
                        options={FLAG_OPTIONS}
                        value={value ? 'on' : 'off'}
                        onChange={(v) => setValue(v === 'on')}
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

export default BulkSetClientFlagModal;
