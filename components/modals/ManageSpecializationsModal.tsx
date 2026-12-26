import React, { useState } from 'react';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';
import { useAuth } from '../../contexts/AuthContext';
import { useMembers } from '../../contexts/MembersContext';
import AwardIcon from '../common/AwardIcon';
import { ActionButton, Modal, refusalWords } from '../shared/ui';
import { cx } from '../shared/ui/surface/cx';

interface ManageSpecializationsModalProps {
    isOpen: boolean;
    onClose: () => void;
}

const MAX_PICKED = 4;

const ManageSpecializationsModal: React.FC<ManageSpecializationsModalProps> = ({ isOpen, onClose }) => {
    const { currentUser, updateUserSpecializations } = useAuth();
    const { specializationTags } = useMembers();
    const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set(currentUser?.specializations?.map(s => s.id) ?? []));
    const [isLoading, setIsLoading] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const discardQuestion = useDiscardQuestion();
    const openedIds = currentUser?.specializations?.map((s) => s.id) ?? [];
    const dirty = selectedIds.size !== openedIds.length || openedIds.some((id) => !selectedIds.has(id));

    const handleToggle = (tagId: number) => {
        setSelectedIds(prev => {
            const newSet = new Set(prev);
            if (newSet.has(tagId)) {
                newSet.delete(tagId);
            } else {
                if (newSet.size < MAX_PICKED) {
                    newSet.add(tagId);
                }
            }
            return newSet;
        });
    };

    const handleSave = async () => {
        setIsLoading(true);
        setRefusal(null);
        try {
            await updateUserSpecializations(Array.from(selectedIds));
            onClose();
        } catch (err) {
            console.error("Failed to update specializations:", err);
            setRefusal(refusalWords(err, 'Could not save your specialisations. Try again.'));
        } finally {
            setIsLoading(false);
        }
    };

    const limitReached = selectedIds.size >= MAX_PICKED;

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            busy={isLoading}
            dirty={dirty}
            confirmDiscard={discardQuestion}
            refusal={refusal}
            title="My specialisations"
            consequence="Pick up to four that best show your main skills."
            footer={(
                <>
                    <p className={cx('mr-auto self-center font-mono text-[11px] uppercase tracking-[0.12em]', limitReached ? 'text-warn' : 'text-mute')} aria-live="polite">
                        {selectedIds.size} / {MAX_PICKED} selected
                    </p>
                    <ActionButton variant="ghost" onClick={onClose} disabled={isLoading}>Cancel</ActionButton>
                    <ActionButton onClick={() => { void handleSave(); }} loading={isLoading} disabled={isLoading}>Save</ActionButton>
                </>
            )}
        >
            {specializationTags.length > 0 ? (
                <ul className="flex flex-col gap-2" aria-label="Specialisations">
                    {specializationTags.map(tag => {
                        const isChecked = selectedIds.has(tag.id);
                        const isDisabled = limitReached && !isChecked;
                        return (
                            <li key={tag.id}>
                                <label className={cx(
                                    'flex items-start gap-3 rounded-lg border p-3 transition-colors duration-150',
                                    isChecked ? 'border-accent-line bg-accent-soft' : 'border-line bg-well/40',
                                    isDisabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:border-line-strong',
                                )}>
                                    <input
                                        type="checkbox"
                                        checked={isChecked}
                                        onChange={() => handleToggle(tag.id)}
                                        disabled={isDisabled}
                                        className="mt-0.5 size-4 accent-accent"
                                    />
                                    <span className="min-w-0">
                                        <span className="flex items-center gap-2">
                                            {(tag.icon || tag.imageUrl) && (
                                                <AwardIcon imageUrl={tag.imageUrl} icon={tag.icon} fallbackIcon="fa-solid fa-tag" className="text-accent text-xs w-3 h-3 inline-block" alt={tag.name} />
                                            )}
                                            <span className={cx('text-[13px] font-semibold', isChecked ? 'text-ink' : 'text-ink-2')}>{tag.name}</span>
                                        </span>
                                        {tag.description && <span className="mt-0.5 block text-[12px] text-mute">{tag.description}</span>}
                                    </span>
                                </label>
                            </li>
                        );
                    })}
                </ul>
            ) : (
                <p className="py-4 text-center text-[12.5px] text-mute">No specialisations are set up yet.</p>
            )}
        </Modal>
    );
};

export default ManageSpecializationsModal;
