import React, { useState, useCallback } from 'react';
import { SpecializationTag } from '../../types';
import { useMembers } from '../../contexts/MembersContext';
import AwardIconInput from '../common/AwardIconInput';
import { ActionButton, Field, Modal, TextArea, TextInput, refusalWords } from '../shared/ui';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';

interface SpecializationModalProps {
    isOpen: boolean;
    onClose: () => void;
    tag?: SpecializationTag;
}

const SpecializationModal: React.FC<SpecializationModalProps> = ({ isOpen, onClose, tag }) => {
    const { addSpecializationTag, updateSpecializationTag } = useMembers();
    const [name, setName] = useState(() => tag?.name ?? '');
    const [description, setDescription] = useState(() => tag?.description || '');
    const [icon, setIcon] = useState(() => tag?.icon || '');
    const [imageUrl, setImageUrl] = useState(() => tag?.imageUrl || '');
    const [iconMode, setIconMode] = useState<'fa' | 'url'>(() => (tag?.imageUrl ? 'url' : 'fa'));
    const [isLoading, setIsLoading] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const confirmDiscard = useDiscardQuestion();
    const isEditing = !!tag;

    // Re-sync the form when the edited entity is switched while the dialog stays
    // mounted. The lazy initializers above only run on mount; track by id so a
    // same-tag realtime update doesn't clobber unsaved edits.
    const [prevTagId, setPrevTagId] = useState(tag?.id);
    if (tag?.id !== prevTagId) {
        setPrevTagId(tag?.id);
        setName(tag?.name ?? '');
        setDescription(tag?.description || '');
        setIcon(tag?.icon || '');
        setImageUrl(tag?.imageUrl || '');
        setIconMode(tag?.imageUrl ? 'url' : 'fa');
        setIsLoading(false);
    }

    const handleSubmit = useCallback(async () => {
        if (!name.trim()) return;

        setIsLoading(true);
        setRefusal(null);
        const tagData = {
            name: name.trim(),
            description: description.trim() || null,
            icon: iconMode === 'fa' ? (icon.trim() || null) : null,
            imageUrl: iconMode === 'url' ? (imageUrl.trim() || null) : null,
        };

        try {
            if (isEditing && tag) {
                await updateSpecializationTag({ ...tag, ...tagData });
            } else {
                await addSpecializationTag(tagData);
            }
            onClose();
        } catch (err) {
            console.error("Failed to save specialization tag:", err);
            setRefusal(refusalWords(err, 'Could not save the tag. Try again.'));
            setIsLoading(false);
        }
    }, [name, description, icon, imageUrl, iconMode, isEditing, tag, addSpecializationTag, updateSpecializationTag, onClose]);

    // Esc, the backdrop and the X ask before dropping what was typed.
    const dirty = name !== (tag?.name ?? '') || description !== (tag?.description || '') || icon !== (tag?.icon || '') || imageUrl !== (tag?.imageUrl || '');

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            busy={isLoading}
            dirty={dirty}
            confirmDiscard={confirmDiscard}
            refusal={refusal}
            eyebrow="Specialisation"
            title={isEditing ? 'Edit tag' : 'Create tag'}
            onSubmit={() => { void handleSubmit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={isLoading}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={isLoading} disabled={isLoading}>{isEditing ? 'Save changes' : 'Create tag'}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <Field label="Tag name" required>
                    <TextInput
                        type="text"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="e.g. Combat Pilot"
                        autoComplete="off"
                        disabled={isLoading}
                    />
                </Field>
                <Field label="Icon" hint="Optional" control={false}>
                    <AwardIconInput
                        icon={icon}
                        onIconChange={setIcon}
                        imageUrl={imageUrl}
                        onImageUrlChange={setImageUrl}
                        mode={iconMode}
                        onModeChange={setIconMode}
                        fallbackIcon="fa-solid fa-tag"
                        accentClass="text-accent"
                        disabled={isLoading}
                        iconPlaceholder="e.g. fa-solid fa-crosshairs"
                        feature="specialization"
                    />
                </Field>
                <Field label="Description" hint="Optional">
                    <TextArea
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        rows={3}
                        placeholder="e.g. Certified for advanced combat flight manoeuvres."
                        className="resize-none"
                        disabled={isLoading}
                    />
                </Field>
            </div>
        </Modal>
    );
};

export default SpecializationModal;
