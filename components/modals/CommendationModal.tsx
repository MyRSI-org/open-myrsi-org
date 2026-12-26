import React, { useState, useCallback } from 'react';
import { Commendation } from '../../types';
import { useMembers } from '../../contexts/MembersContext';
import AwardIconInput from '../common/AwardIconInput';
import { ReputationStepper, RibbonSwatches } from '../common/AwardRibbon';
import { AWARD_WORDS, reputationValueFromText, type AwardRibbon } from '../../lib/awards';
import { ActionButton, Field, Modal, TextArea, TextInput, refusalWords } from '../shared/ui';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';

/** The kit Field's label look, for the two worth controls that are groups of buttons rather than one labelable control. */
const WORTH_LABEL = 'mb-1.5 block font-mono font-medium text-[10.5px] tracking-[0.14em] uppercase text-faint';

interface CommendationModalProps {
    isOpen: boolean;
    onClose: () => void;
    commendation?: Commendation;
    /**
     * What this one is worth and its ribbon, from `admin:list_commendation_values`. Undefined for a new one. Null when that read
     * failed: the two fields are left out, Unavailable, and a save does not touch them.
     */
    worth?: { reputationValue: number; ribbon: AwardRibbon } | null;
}

const CommendationModal: React.FC<CommendationModalProps> = ({ isOpen, onClose, commendation, worth }) => {
    const { addCommendation, updateCommendation } = useMembers();
    const [name, setName] = useState(() => commendation?.name ?? '');
    const [description, setDescription] = useState(() => commendation?.description || '');
    const [icon, setIcon] = useState(() => commendation?.icon || '');
    const [imageUrl, setImageUrl] = useState(() => commendation?.imageUrl || '');
    const [iconMode, setIconMode] = useState<'fa' | 'url'>(() => (commendation?.imageUrl ? 'url' : 'fa'));
    const [ribbon, setRibbon] = useState<AwardRibbon>(() => worth?.ribbon ?? 'accent');
    const [valueText, setValueText] = useState(() => String(worth?.reputationValue ?? 0));
    const [valueError, setValueError] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const confirmDiscard = useDiscardQuestion();
    const isEditing = !!commendation;

    // Re-initialise the form when the edited entity changes while the dialog stays
    // mounted (the caller can swap `commendation` without a remount); the
    // initializers above only cover the mount.
    const [prevCommendId, setPrevCommendId] = useState(commendation?.id);
    if (commendation?.id !== prevCommendId) {
        setPrevCommendId(commendation?.id);
        setName(commendation?.name ?? '');
        setDescription(commendation?.description || '');
        setIcon(commendation?.icon || '');
        setImageUrl(commendation?.imageUrl || '');
        setIconMode(commendation?.imageUrl ? 'url' : 'fa');
        setRibbon(worth?.ribbon ?? 'accent');
        setValueText(String(worth?.reputationValue ?? 0));
        setValueError(null);
        setIsLoading(false);
        setRefusal(null);
    }

    // The read can land after the editor opened (or fail again later): what it says replaces the fields, so a save never writes a
    // default over the commendation's own value.
    const worthKey = worth === undefined ? 'new' : worth === null ? 'unread' : `${worth.reputationValue}|${worth.ribbon}`;
    const [prevWorthKey, setPrevWorthKey] = useState(worthKey);
    if (worthKey !== prevWorthKey) {
        setPrevWorthKey(worthKey);
        setRibbon(worth?.ribbon ?? 'accent');
        setValueText(String(worth?.reputationValue ?? 0));
        setValueError(null);
    }

    const handleSubmit = useCallback(async () => {
        if (!name.trim()) return;
        const reputationValue = reputationValueFromText(valueText);
        if (worth !== null && reputationValue === null) {
            setValueError(AWARD_WORDS.value);
            return;
        }
        setValueError(null);

        setIsLoading(true);
        setRefusal(null);
        const commendData = {
            name: name.trim(),
            description: description.trim() || null,
            icon: iconMode === 'fa' ? (icon.trim() || null) : null,
            imageUrl: iconMode === 'url' ? (imageUrl.trim() || null) : null,
            ...(worth !== null ? { reputationValue, ribbon } : {}),
        };

        try {
            if (isEditing && commendation) {
                await updateCommendation({ ...commendation, ...commendData });
            } else {
                await addCommendation(commendData);
            }
            onClose();
        } catch (err) {
            console.error("Failed to save commendation:", err);
            setRefusal(refusalWords(err, 'Could not save the commendation. Try again.'));
            setIsLoading(false);
        }
    }, [name, description, icon, imageUrl, iconMode, worth, valueText, ribbon, isEditing, commendation, addCommendation, updateCommendation, onClose]);

    // Esc, the backdrop and the X ask before dropping what was typed.
    const dirty = name !== (commendation?.name ?? '') || description !== (commendation?.description || '') || icon !== (commendation?.icon || '')
        || imageUrl !== (commendation?.imageUrl || '') || ribbon !== (worth?.ribbon ?? 'accent') || valueText !== String(worth?.reputationValue ?? 0);

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            busy={isLoading}
            dirty={dirty}
            confirmDiscard={confirmDiscard}
            refusal={refusal}
            eyebrow="Awards and ribbons"
            title={isEditing ? 'Edit commendation' : 'Create commendation'}
            onSubmit={() => { void handleSubmit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={isLoading}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={isLoading} disabled={isLoading}>{isEditing ? 'Save changes' : 'Create commendation'}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <Field label="Commendation name" required>
                    <TextInput
                        type="text"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="e.g. Medal of Valour"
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
                        fallbackIcon="fa-solid fa-medal"
                        accentClass="text-warn"
                        disabled={isLoading}
                        iconPlaceholder="e.g. fa-solid fa-medal"
                        feature="commendation"
                    />
                </Field>
                <div className="flex flex-wrap gap-x-6 gap-y-4" data-testid="commendation-worth">
                    <div>
                        <span className={WORTH_LABEL}>Ribbon</span>
                        {worth === null ? <p className="text-[13px] text-dim">Unavailable</p> : <RibbonSwatches value={ribbon} onChange={setRibbon} disabled={isLoading} />}
                    </div>
                    <div className="w-[140px]">
                        <span className={WORTH_LABEL}>Member reputation</span>
                        {worth === null ? <p className="text-[13px] text-dim">Unavailable</p> : <ReputationStepper value={valueText} onChange={setValueText} disabled={isLoading} />}
                    </div>
                    {valueError && <p role="alert" className="basis-full text-[12.5px] text-risk">{valueError}</p>}
                </div>
                <Field label="Description" hint="Optional">
                    <TextArea
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        rows={3}
                        placeholder="e.g. Awarded for exceptional bravery in the face of overwhelming odds."
                        className="resize-none"
                        disabled={isLoading}
                    />
                </Field>
            </div>
        </Modal>
    );
};

export default CommendationModal;
