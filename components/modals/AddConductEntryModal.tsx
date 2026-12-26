import React, { useState, useCallback } from 'react';
import { User, ConductRecordType } from '../../types';
import { useMembers } from '../../contexts/MembersContext';
import { ActionButton, Field, Modal, Select, TextArea, refusalWords } from '../shared/ui';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';

interface AddConductEntryModalProps {
    isOpen: boolean;
    onClose: () => void;
    user: User;
}

const AddConductEntryModal: React.FC<AddConductEntryModalProps> = ({ isOpen, onClose, user }) => {
    const { addConductEntry } = useMembers();
    const [type, setType] = useState<ConductRecordType>(ConductRecordType.Observation);
    const [reason, setReason] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const confirmDiscard = useDiscardQuestion();

    const handleSubmit = useCallback(async () => {
        if (reason.trim()) {
            setIsLoading(true);
            setRefusal(null);
            try {
                await addConductEntry(user.id, type, reason.trim());
                onClose();
            } catch (err) {
                console.error("Failed to add conduct entry:", err);
                setRefusal(refusalWords(err, 'Could not add the entry. Try again.'));
            } finally {
                setIsLoading(false);
            }
        }
    }, [user.id, type, reason, addConductEntry, onClose]);

    // Esc, the backdrop and the X ask before dropping what was typed.
    const dirty = reason.trim() !== '';

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            busy={isLoading}
            dirty={dirty}
            confirmDiscard={confirmDiscard}
            refusal={refusal}
            eyebrow={user.name}
            title="Add conduct entry"
            consequence="Goes on their personnel file."
            onSubmit={() => { void handleSubmit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={isLoading}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={isLoading} disabled={isLoading}>Add entry</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <Field label="Conduct type">
                    <Select value={type} onChange={(e) => setType(e.target.value as ConductRecordType)} disabled={isLoading}>
                        {Object.values(ConductRecordType).map(t => <option key={t} value={t}>{t}</option>)}
                    </Select>
                </Field>
                <Field label="Reason or observation" required>
                    <TextArea
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        rows={4}
                        placeholder="What was seen, or why this entry is made"
                        className="resize-none"
                        disabled={isLoading}
                    />
                </Field>
            </div>
        </Modal>
    );
};

export default AddConductEntryModal;
