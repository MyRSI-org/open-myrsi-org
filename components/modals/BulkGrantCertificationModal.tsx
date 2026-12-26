import React, { useState } from 'react';
import { useMembers } from '../../contexts/MembersContext';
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

/**
 * Grants the chosen certification to all selected users. Allows
 * duplicate grants — schema doesn't enforce uniqueness, matching the
 * single-user flow.
 */
const BulkGrantCertificationModal: React.FC<Props> = ({ selectedUsers, onClose }) => {
    const { certifications } = useMembers();
    const [certificationId, setCertificationId] = useState<number | null>(null);
    const bulk = useBulkProgress<number>();

    const targetIds = selectedUsers.map((u) => u.id);

    useBulkActionFlow({
        state: bulk.state,
        aggregate: bulk.aggregate,
        total: bulk.total,
        onClose,
        successVerb: 'Granted',
    });

    const onConfirm = () => {
        if (certificationId == null) return;
        bulk.run(targetIds, async (chunk) => {
            const res = await apiService.rpc('admin:bulk_grant_certification', {
                targetUserIds: chunk,
                certificationId,
            });
            return res?.data ?? res;
        });
    };

    const isRunning = bulk.state === 'running';
    const isFinished = bulk.state === 'done' || bulk.state === 'cancelled' || bulk.state === 'error';

    return (
        <BulkActionShell
            title="Grant a certification"
            subtitle="The chosen certification will be added to every selected member."
            selectedUsers={selectedUsers}
            onClose={onClose}
            onConfirm={onConfirm}
            confirmLabel="Grant"
            confirmDisabled={certificationId == null}
            busy={isRunning}
            hideFooter={isRunning || isFinished}
        >
            {!isRunning && !isFinished && (
                <Field label="Certification" hint="Granting it to a member who already holds it adds it again.">
                    <Select
                        value={certificationId ?? ''}
                        onChange={(e) => setCertificationId(e.target.value ? Number(e.target.value) : null)}
                    >
                        <option value="">Select a certification</option>
                        {(certifications || []).map((c) => (
                            <option key={c.id} value={c.id}>{c.name}</option>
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

export default BulkGrantCertificationModal;
