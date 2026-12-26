import React, { useRef, useState } from 'react';
import { useOperations } from '../../contexts/OperationsContext';
import { ActionButton, Field, MemberChip, Modal, Select } from '../shared/ui';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';
import { opRefusalOf } from '../../lib/operations/refusal';

interface ManageParticipantModalProps {
    isOpen: boolean;
    onClose: () => void;
    operationId: string;
    participant: {
        userId: number;
        user?: { id?: number; name: string; avatarUrl?: string } | null;
        attendanceStatus?: string;
    };
}

/** The marks an officer may set. */
const MARKS = ['Registered', 'Attended', 'Late', 'No Show', 'Excused'] as const;

/** An officer's attendance mark on one member of the roster. Every mark can be overridden here. */
const ManageParticipantModal: React.FC<ManageParticipantModalProps> = ({ isOpen, onClose, operationId, participant }) => {
    const { updateOperationParticipant } = useOperations();
    const discardQuestion = useDiscardQuestion();
    const [status, setStatus] = useState(participant.attendanceStatus || 'Registered');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const selectRef = useRef<HTMLSelectElement>(null);
    const name = participant.user?.name ?? 'A member';

    const save = async () => {
        setBusy(true);
        setError(null);
        try {
            await updateOperationParticipant(operationId, participant.userId, { attendanceStatus: status });
            onClose();
        } catch (e) {
            setError(opRefusalOf(e).message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            size="confirm"
            title="Attendance"
            dirty={status !== (participant.attendanceStatus || 'Registered')}
            confirmDiscard={discardQuestion}
            consequence="The mark goes on their record for this operation."
            onSubmit={() => { void save(); }}
            initialFocusRef={selectRef}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={busy}>Save the mark</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <MemberChip userId={participant.userId} person={{ id: participant.userId, name, avatarUrl: participant.user?.avatarUrl }} density="row" link="none" meta={null} />
                <Field label="Mark" error={error}>
                    <Select ref={selectRef} value={status} onChange={(e) => { setStatus(e.target.value); setError(null); }}>
                        {MARKS.map((m) => <option key={m} value={m}>{m}</option>)}
                    </Select>
                </Field>
            </div>
        </Modal>
    );
};

export default ManageParticipantModal;
