import React, { useState, useCallback } from 'react';
import { OrganizationalUnit } from '../../types';
import { useData } from '../../contexts/DataContext';
import { useMembers } from '../../contexts/MembersContext';
import { useAuth } from '../../contexts/AuthContext';
import { useNotification } from '../../contexts/NotificationContext';
import { ActionButton, Field, ImageField, Modal, Select, TextArea, TextInput, refusalWords } from '../shared/ui';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';

interface UnitModalProps {
    isOpen: boolean;
    onClose: () => void;
    unit?: OrganizationalUnit;
}

const UnitModal: React.FC<UnitModalProps> = ({ isOpen, onClose, unit }) => {
    const { radioChannels = [] } = useData();
    const { units, addUnit, updateUnit, members } = useMembers();
    const { hasPermission } = useAuth();
    const { addToast } = useNotification();
    const [name, setName] = useState(() => unit?.name ?? '');
    const [parentUnitId, setParentUnitId] = useState<string>(() => unit?.parentUnitId !== undefined && unit?.parentUnitId !== null ? unit.parentUnitId.toString() : '');
    const [leaderId, setLeaderId] = useState<string>(() => unit?.leaderId !== undefined && unit?.leaderId !== null ? unit.leaderId.toString() : '');
    const [logoUrl, setLogoUrl] = useState(() => unit?.logoUrl || '');
    const [motto, setMotto] = useState(() => unit?.motto || '');
    const [description, setDescription] = useState(() => unit?.description || '');
    const [sortOrder, setSortOrder] = useState<number>(() => unit?.sortOrder || 0);
    const [hasRadioChannel, setHasRadioChannel] = useState(() => unit ? unit.hasRadioChannel !== false : true);
    const [linkedChannelId, setLinkedChannelId] = useState<string>(() => unit?.linkedChannelId || '');
    const [isRestricted, setIsRestricted] = useState(() => !!unit?.isRestricted);
    const [isLoading, setIsLoading] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const confirmDiscard = useDiscardQuestion();

    // Re-sync the form when the edited unit changes while the dialog stays mounted;
    // the lazy initializers above only run on mount, so without this the form would
    // keep the previous unit's values. Tracked by id (not object identity) so a same-unit realtime update doesn't
    // clobber unsaved edits.
    const [prevUnitId, setPrevUnitId] = useState(unit?.id);
    if (unit?.id !== prevUnitId) {
        setPrevUnitId(unit?.id);
        setName(unit?.name ?? '');
        setParentUnitId(unit?.parentUnitId !== undefined && unit?.parentUnitId !== null ? unit.parentUnitId.toString() : '');
        setLeaderId(unit?.leaderId !== undefined && unit?.leaderId !== null ? unit.leaderId.toString() : '');
        setLogoUrl(unit?.logoUrl || '');
        setMotto(unit?.motto || '');
        setDescription(unit?.description || '');
        setSortOrder(unit?.sortOrder || 0);
        setHasRadioChannel(unit ? unit.hasRadioChannel !== false : true);
        setLinkedChannelId(unit?.linkedChannelId || '');
        setIsRestricted(!!unit?.isRestricted);
        setIsLoading(false);
    }

    const isEditing = !!unit;

    // Structure (parent, lead, radio, access, order) is admin:config:units territory. A unit's own people edit its
    // four cosmetic fields in place on its page, so without the permission these inputs are not drawn at all (hide,
    // don't disable).
    const canManageStructure = hasPermission('admin:config:units');

    const handleSubmit = useCallback(async () => {
        if (!name.trim()) return;

        setIsLoading(true);
        setRefusal(null);
        // Use null instead of undefined for DB updates to properly clear fields
        const unitData = {
            name: name.trim(),
            parentUnitId: parentUnitId ? parseInt(parentUnitId, 10) : null,
            leaderId: leaderId ? parseInt(leaderId, 10) : null,
            logoUrl: logoUrl.trim() || null,
            motto: motto.trim() || null,
            description: description.trim() || null,
            sortOrder: sortOrder || 0,
            hasRadioChannel,
            linkedChannelId: hasRadioChannel && linkedChannelId ? linkedChannelId : null,
            isRestricted,
        };

        try {
            if (isEditing && unit) {
                // IMPORTANT: Do NOT spread ...unit here. The unit object from the tree view contains
                // a recursive 'children' array which can be massive. Passing it to the RPC causes
                // payload bloat and circular reference errors. Only pass the ID and the new data.
                await updateUnit({ id: unit.id, ...unitData });
                addToast('Unit saved', null, '', { variant: 'success' });
            } else {
                await addUnit(unitData);
                addToast('Unit created', null, '', { variant: 'success' });
            }
            onClose();
        } catch (err) {
            console.error("Failed to save unit:", err);
            setRefusal(refusalWords(err, 'Could not save the unit. Try again.'));
            setIsLoading(false);
        }
    }, [name, parentUnitId, leaderId, logoUrl, motto, description, sortOrder, hasRadioChannel, linkedChannelId, isRestricted, isEditing, unit, addUnit, updateUnit, onClose, addToast]);

    const availableParents = [...units].sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || a.name.localeCompare(b.name)).filter(u => u.id !== unit?.id);

    const SECTION = 'border-t border-line-2 pt-4';
    const SECTION_HEAD = 'mb-3 font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-accent';

    // Esc, the backdrop and the X ask before dropping what was typed.
    const dirty = name !== (unit?.name ?? '') || motto !== (unit?.motto || '') || description !== (unit?.description || '') || logoUrl !== (unit?.logoUrl || '')
        || sortOrder !== (unit?.sortOrder || 0);

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            busy={isLoading}
            dirty={dirty}
            confirmDiscard={confirmDiscard}
            refusal={refusal}
            eyebrow="Organisation structure"
            title={isEditing ? 'Edit unit' : 'Create unit'}
            onSubmit={() => { void handleSubmit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={isLoading}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={isLoading} disabled={isLoading}>{isEditing ? 'Save changes' : 'Create unit'}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <Field label="Unit name" required>
                        <TextInput type="text" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" disabled={isLoading} />
                    </Field>
                    {canManageStructure && (
                        <Field label="Parent unit">
                            <Select value={parentUnitId} onChange={(e) => setParentUnitId(e.target.value)} disabled={isLoading}>
                                <option value="">Top level</option>
                                {availableParents.map(parent => <option key={parent.id} value={parent.id}>{parent.name}</option>)}
                            </Select>
                        </Field>
                    )}
                </div>

                {canManageStructure && (
                    <Field label="Unit leader">
                        <Select value={leaderId} onChange={(e) => setLeaderId(e.target.value)} disabled={isLoading}>
                            <option value="">No assigned leader</option>
                            {members.map(m => <option key={m.id} value={m.id}>{m.name} ({m.rank?.name || 'Unranked'})</option>)}
                        </Select>
                    </Field>
                )}

                <section className={SECTION} aria-labelledby="unit-branding">
                    <h3 id="unit-branding" className={SECTION_HEAD}>Branding and identity</h3>
                    <div className="flex flex-col gap-4">
                        <ImageField label="Logo" feature="unit" preview="square" value={logoUrl} onChange={(v) => setLogoUrl(v ?? '')} disabled={isLoading} />
                        <Field label="Motto">
                            <TextInput type="text" value={motto} onChange={(e) => setMotto(e.target.value)} placeholder="e.g. Semper Fidelis" autoComplete="off" disabled={isLoading} />
                        </Field>
                        <Field label="Mission statement or description">
                            <TextArea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} className="resize-none" disabled={isLoading} />
                        </Field>
                    </div>
                </section>

                {canManageStructure && (<>
                    <section className={SECTION} aria-labelledby="unit-radio">
                        <h3 id="unit-radio" className={SECTION_HEAD}>Radio</h3>
                        <label className="flex cursor-pointer items-start gap-3">
                            <input
                                type="checkbox"
                                checked={hasRadioChannel}
                                onChange={(e) => {
                                    setHasRadioChannel(e.target.checked);
                                    if (!e.target.checked) setLinkedChannelId('');
                                }}
                                className="mt-0.5 size-4 accent-accent"
                                disabled={isLoading}
                            />
                            <span>
                                <span className="block text-[13px] text-ink-2">Create a radio frequency for this unit</span>
                                <span className="mt-1 block text-[12px] text-mute">
                                    {hasRadioChannel
                                        ? 'A tactical radio channel will be available for this unit.'
                                        : 'This unit will be structural only. No radio frequency will be generated.'}
                                </span>
                            </span>
                        </label>
                        {hasRadioChannel && radioChannels.length > 0 && (
                            <Field label="Link an existing channel" hint="Optional. Links an existing channel instead of making a new one." className="mt-4">
                                <Select value={linkedChannelId} onChange={(e) => setLinkedChannelId(e.target.value)} disabled={isLoading}>
                                    <option value="">Make a new frequency</option>
                                    {radioChannels.map(ch => <option key={ch.id} value={ch.id}>{ch.name} ({ch.id})</option>)}
                                </Select>
                            </Field>
                        )}
                    </section>

                    <section className={SECTION} aria-labelledby="unit-visibility">
                        <h3 id="unit-visibility" className={SECTION_HEAD}>Visibility</h3>
                        <label className="flex cursor-pointer items-start gap-3">
                            <input
                                type="checkbox"
                                checked={isRestricted}
                                onChange={(e) => setIsRestricted(e.target.checked)}
                                className="mt-0.5 size-4 accent-accent"
                                disabled={isLoading}
                            />
                            <span>
                                <span className="block text-[13px] text-ink-2">
                                    <i className="fa-solid fa-lock mr-1.5 text-[11px] text-warn" aria-hidden="true" />
                                    Restrict this unit to members only
                                </span>
                                <span className="mt-1 block text-[12px] leading-relaxed text-mute">
                                    Only its members, its lead and anyone who can see every unit can read its posts. Who is in it stays listed.
                                </span>
                            </span>
                        </label>
                    </section>

                    <Field label="Precedence" hint="Lower numbers sort first.">
                        <TextInput
                            type="number"
                            value={sortOrder}
                            onChange={(e) => setSortOrder(parseInt(e.target.value) || 0)}
                            className="font-mono tabular-nums"
                            disabled={isLoading}
                            placeholder="0"
                        />
                    </Field>
                </>)}
            </div>
        </Modal>
    );
};

export default UnitModal;
