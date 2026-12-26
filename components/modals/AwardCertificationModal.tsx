import React, { useState, useMemo } from 'react';
import { Certification } from '../../types';
import { useMembers } from '../../contexts/MembersContext';
import { toChipData } from '../../lib/memberChip';
import { ActionButton, MemberChip, Modal, refusalWords } from '../shared/ui';
import { cx } from '../shared/ui/surface/cx';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';

interface AwardCertificationModalProps {
    isOpen: boolean;
    onClose: () => void;
    certification: Certification;
}

const AwardCertificationModal: React.FC<AwardCertificationModalProps> = ({ isOpen, onClose, certification }) => {
    const { members, awardCertification } = useMembers();
    const [selectedUserIds, setSelectedUserIds] = useState<Set<number>>(() => new Set());
    const [isLoading, setIsLoading] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const confirmDiscard = useDiscardQuestion();

    const membersWithoutCert = useMemo(() => {
        return members.filter(member => !member.certifications?.some(c => c.id === certification.id));
    }, [members, certification.id]);


    const handleToggleUser = (userId: number) => {
        setSelectedUserIds(prev => {
            const newSet = new Set(prev);
            if (newSet.has(userId)) {
                newSet.delete(userId);
            } else {
                newSet.add(userId);
            }
            return newSet;
        });
    };

    const handleSave = async () => {
        if (selectedUserIds.size === 0) return;
        setIsLoading(true);
        setRefusal(null);
        try {
            const awardPromises = Array.from(selectedUserIds).map(userId =>
                awardCertification(userId, certification.id)
            );
            await Promise.all(awardPromises);
            onClose();
        } catch (err) {
            console.error("Failed to bulk award certifications:", err);
            setRefusal(refusalWords(err, 'Could not award the certification. Try again.'));
        } finally {
            setIsLoading(false);
        }
    };

    // Esc, the backdrop and the X ask before dropping what was typed.
    const dirty = selectedUserIds.size > 0;

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            busy={isLoading}
            dirty={dirty}
            confirmDiscard={confirmDiscard}
            refusal={refusal}
            eyebrow="Certification"
            title={`Award ${certification.name}`}
            consequence="Members who already hold it are not listed."
            footer={(
                <>
                    <p className="mr-auto self-center font-mono text-[11px] uppercase tracking-[0.12em] text-mute" aria-live="polite">
                        {selectedUserIds.size} selected
                    </p>
                    <ActionButton variant="ghost" onClick={onClose} disabled={isLoading}>Cancel</ActionButton>
                    <ActionButton onClick={() => { void handleSave(); }} loading={isLoading} disabled={isLoading || selectedUserIds.size === 0}>Award selected</ActionButton>
                </>
            )}
        >
            {membersWithoutCert.length === 0 ? (
                <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-line py-8 text-center">
                    <i className="fa-solid fa-check-double text-2xl text-dim" aria-hidden="true" />
                    <p className="text-[12.5px] text-mute">Every member already holds this certification.</p>
                </div>
            ) : (
                <ul className="flex flex-col overflow-hidden rounded-lg border border-line" aria-label="Members">
                    {membersWithoutCert.map(member => {
                        const isChecked = selectedUserIds.has(member.id);
                        return (
                            <li key={member.id} className="border-b border-line-2 last:border-b-0">
                                <label className={cx('flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2', isChecked ? 'bg-accent-soft' : 'hover:bg-ghost')}>
                                    <input
                                        type="checkbox"
                                        checked={isChecked}
                                        onChange={() => handleToggleUser(member.id)}
                                        className="size-4 accent-accent"
                                        aria-label={`Award to ${member.name}`}
                                    />
                                    <MemberChip userId={member.id} person={toChipData(member)} density="row" link="none" className="min-w-0" />
                                </label>
                            </li>
                        );
                    })}
                </ul>
            )}
        </Modal>
    );
};

export default AwardCertificationModal;
