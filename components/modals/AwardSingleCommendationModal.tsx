import React, { useState } from 'react';
import { User } from '../../types';
import { useMembers } from '../../contexts/MembersContext';
import { citationProblem } from '../../lib/commendations';
import { ActionButton, Field, Modal, Select, refusalWords } from '../shared/ui';
import CitationField from './CitationField';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';

interface AwardSingleCommendationModalProps {
    isOpen: boolean;
    onClose: () => void;
    user: User;
}

const AwardSingleCommendationModal: React.FC<AwardSingleCommendationModalProps> = ({ isOpen, onClose, user }) => {
    const { commendations, awardCommendation } = useMembers();
    const [selectedCommendId, setSelectedCommendId] = useState('');
    const [reason, setReason] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const confirmDiscard = useDiscardQuestion();

    const citationRefused = citationProblem(reason) !== null;

    const handleSave = async () => {
        if (!selectedCommendId || citationRefused) return;
        setIsLoading(true);
        setRefusal(null);
        try {
            await awardCommendation(user.id, parseInt(selectedCommendId), reason.trim());
            onClose();
        } catch (err) {
            console.error("Failed to award commendation:", err);
            setRefusal(refusalWords(err, 'Could not award the commendation. Try again.'));
        } finally {
            setIsLoading(false);
        }
    };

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
            title="Award commendation"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={isLoading}>Cancel</ActionButton>
                    <ActionButton onClick={() => { void handleSave(); }} loading={isLoading} disabled={isLoading || !selectedCommendId || citationRefused}>Award</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <Field label="Select commendation">
                    <Select value={selectedCommendId} onChange={(e) => setSelectedCommendId(e.target.value)} disabled={isLoading}>
                        <option value="">Choose a commendation</option>
                        {commendations.filter((c) => c.catalogued !== false).map(c => (
                            <option key={c.id} value={c.id}>{c.name}</option>
                        ))}
                    </Select>
                </Field>
                <CitationField value={reason} onChange={setReason} disabled={isLoading} />
            </div>
        </Modal>
    );
};

export default AwardSingleCommendationModal;
