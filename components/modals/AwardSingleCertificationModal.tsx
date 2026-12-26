import React, { useState, useMemo } from 'react';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';
import { User } from '../../types';
import { useMembers } from '../../contexts/MembersContext';
import { ActionButton, Field, Modal, Select, refusalWords } from '../shared/ui';

interface AwardSingleCertificationModalProps {
    isOpen: boolean;
    onClose: () => void;
    user: User;
}

const AwardSingleCertificationModal: React.FC<AwardSingleCertificationModalProps> = ({ isOpen, onClose, user }) => {
    const { certifications, awardCertification } = useMembers();
    const [selectedCertId, setSelectedCertId] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const discardQuestion = useDiscardQuestion();

    const availableCerts = useMemo(() => {
        const awardedIds = new Set(user.certifications?.map(c => c.id));
        return certifications.filter(cert => !awardedIds.has(cert.id));
    }, [certifications, user.certifications]);

    const handleSave = async () => {
        if (!selectedCertId) return;
        setIsLoading(true);
        setRefusal(null);
        try {
            await awardCertification(user.id, parseInt(selectedCertId));
            onClose();
        } catch (err) {
            console.error("Failed to award certification:", err);
            setRefusal(refusalWords(err, 'Could not award the certification. Try again.'));
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            busy={isLoading}
            dirty={selectedCertId !== ''}
            confirmDiscard={discardQuestion}
            refusal={refusal}
            eyebrow={user.name}
            title="Award certification"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={isLoading}>Cancel</ActionButton>
                    <ActionButton onClick={() => { void handleSave(); }} loading={isLoading} disabled={isLoading || !selectedCertId}>Award</ActionButton>
                </>
            )}
        >
            <Field label="Select certification" hint={availableCerts.length === 0 ? 'This member has already been awarded all available certifications.' : undefined}>
                <Select value={selectedCertId} onChange={(e) => setSelectedCertId(e.target.value)} disabled={isLoading}>
                    <option value="">Choose a certification</option>
                    {availableCerts.map(cert => (
                        <option key={cert.id} value={cert.id}>{cert.name}</option>
                    ))}
                </Select>
            </Field>
        </Modal>
    );
};

export default AwardSingleCertificationModal;
