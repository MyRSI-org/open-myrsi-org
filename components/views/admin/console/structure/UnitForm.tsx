import React, { useMemo, useRef, useState, type ReactNode } from 'react';
import type { RadioChannel, StructureUnitRow, User } from '../../../../../types';
import { ActionButton, Field, ImageField, Modal, Select, Switch, TextArea, TextInput } from '../../../../shared/ui';
import { useDiscardQuestion } from '../../../../shared/useDiscardQuestion';
import AddAnother from './AddAnother';
import { EM_SPACE, unitTreeRows } from './structureModel';
import { UNIT_DESCRIPTION_MAX, UNIT_MOTTO_MAX, UNIT_NAME_MAX, unitPatch, type UnitFormValues } from './unitFormModel';

/**
 * A unit's own fields, on kit parts (2b's "Edit details" and "New unit"). Its place in the tree is not here: the pane's
 * Move up / Move down / Move under and the drag own that, and the order is never typed. A save sends only what changed
 * since the form OPENED (unitFormModel.ts), and the words it opened on from a save refused since — so a field another admin
 * changed meanwhile, which this form never touched, is not sent back over theirs; a new unit lands last under the parent
 * chosen. The save goes out behind the page and the form closes at once; "Create and add another" keeps it open, under the
 * same parent. A refused save opens again from the page's own words with what was typed (`draft`).
 */
export interface UnitFormProps {
    mode: 'create' | 'edit';
    /** The unit as the form opens on it. Read once: the patch is worked out against these values, never a newer read. */
    initial: UnitFormValues;
    /** The unit as the server has it now. */
    saved?: UnitFormValues;
    /** What the refused edits of the unit had typed: a field that still holds it as the form opened goes again. */
    refused?: Partial<UnitFormValues>;
    units: readonly StructureUnitRow[];
    /** The parent a new unit goes under (create only); null = the top. */
    initialParentId?: number | null;
    members: readonly User[];
    radioChannels: readonly RadioChannel[];
    onClose: () => void;
    /** What a refused save had typed, over the unit as it stands. */
    draft?: UnitFormValues | null;
    /** The id a parent made a moment ago has now (structureSaves.ts). */
    realId?: (id: number) => number;
    /** How the saves are going, said in here while the form stays open over the page. */
    report?: ReactNode;
    /** `patch` is what changed since the form opened (an edit sends only that); a new unit sends `values` whole. False: the unit has gone, so nothing was sent. */
    onSave: (values: UnitFormValues, parentId: number | null, patch: Record<string, unknown>, another: boolean) => boolean;
}

export default function UnitForm({ mode, initial, saved = initial, refused, units, initialParentId = null, members, radioChannels, draft = null, realId = (id) => id, report, onClose, onSave }: UnitFormProps) {
    // What the form opened on: the base of the patch (a later read of the unit is another admin's, not this form's).
    const discardQuestion = useDiscardQuestion();
    const [opened] = useState<UnitFormValues>(initial);
    const [v, setV] = useState<UnitFormValues>(draft ?? initial);
    const [parentChoice, setParentChoice] = useState<number | null>(initialParentId);
    const chosen = parentChoice === null ? null : realId(parentChoice);
    // A parent that has gone since is not a choice any more: the select shows the top, and so does the save.
    const parentId = chosen !== null && units.some((u) => u.id === chosen) ? chosen : null;
    const [another, setAnother] = useState(false);
    const nameRef = useRef<HTMLInputElement>(null);
    const [error, setError] = useState<string | null>(null);
    const set = <K extends keyof UnitFormValues>(key: K, value: UnitFormValues[K]) => setV((prev) => ({ ...prev, [key]: value }));
    const tree = useMemo(() => unitTreeRows(units), [units]);
    const people = useMemo(() => [...members].sort((a, b) => a.name.localeCompare(b.name)), [members]);
    // Words of a save that went through are never sent again: another admin may have changed them since.
    const again = Object.entries(refused ?? {}).filter(([k, was]) => v[k as keyof UnitFormValues] === was && opened[k as keyof UnitFormValues] === was).map(([k]) => k);
    const patch = unitPatch({ ...opened, ...Object.fromEntries(Object.entries(saved).filter(([k]) => again.includes(k))) }, v);
    const dirty = mode === 'create' ? v.name.trim() !== '' : Object.keys(patch).length > 0;
    const nameMissing = v.name.trim() === '';
    // Esc, the backdrop and the X ask before dropping any field changed since the form opened (the parent included).
    const held = JSON.stringify(v) !== JSON.stringify(opened) || (!another && parentChoice !== initialParentId);

    const submit = (more: boolean) => {
        if (nameMissing) { setError('Name required.'); return; }
        if (!dirty) { onClose(); return; }
        setError(null);
        if (!onSave(v, parentId, patch, more)) { setError('Not saved: unit not found.'); return; }
        if (!more) { onClose(); return; }
        setAnother(true);
        setV(opened);
        nameRef.current?.focus();
    };

    return (
        <Modal
            open
            onClose={onClose}
            title={mode === 'create' ? 'New unit' : `Edit ${opened.name}`}
            dirty={held}
            confirmDiscard={discardQuestion}
            consequence={mode === 'create'
                ? 'Added last under the parent unit.'
                : 'Move it from the unit\'s page.'}
            size="standard"
            onSubmit={(e) => { e.preventDefault(); submit(another); }}
            footer={mode === 'create' ? <AddAnother one="Create unit" repeating={another} onClose={onClose} onCreate={submit} /> : (
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton type="submit">Save unit</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-5" data-testid="unit-form">
                {another && report}
                {error && <p role="alert" className="rounded-lg border border-risk/30 bg-risk/7 px-3 py-2 text-[12.5px] text-risk">{error}</p>}
                <Field label="Name" required>
                    <TextInput ref={nameRef} value={v.name} onChange={(e) => set('name', e.target.value)} autoComplete="off" maxLength={UNIT_NAME_MAX} />
                </Field>
                {mode === 'create' && (
                    <Field label="Under">
                        <Select value={parentId === null ? '' : String(parentId)} onChange={(e) => setParentChoice(e.target.value ? Number(e.target.value) : null)}>
                            <option value="">Top level</option>
                            {tree.map((r) => <option key={r.unit.id} value={r.unit.id}>{`${EM_SPACE.repeat(r.depth)}${r.unit.name}`}</option>)}
                        </Select>
                    </Field>
                )}
                <Field label="Description">
                    <TextArea value={v.description} onChange={(e) => set('description', e.target.value)} maxLength={UNIT_DESCRIPTION_MAX} />
                </Field>
                <Field label="Unit lead">
                    <Select value={v.leaderId === null ? '' : String(v.leaderId)} onChange={(e) => set('leaderId', e.target.value ? Number(e.target.value) : null)}>
                        <option value="">Nobody</option>
                        {people.map((m) => <option key={m.id} value={m.id}>{m.rank ? `${m.name} · ${m.rank.name}` : m.name}</option>)}
                    </Select>
                </Field>
                <Switch
                    label="Members only"
                    hint="Posts are visible to its members, its lead and members who can see all units. The roster stays visible."
                    checked={v.isRestricted}
                    onChange={(next) => set('isRestricted', next)}
                />
                <Switch
                    label="Unit radio net"
                    checked={v.hasRadioChannel}
                    onChange={(next) => set('hasRadioChannel', next)}
                />
                {v.hasRadioChannel && radioChannels.length > 0 && (
                    <Field label="Linked channel" hint="Defaults to the unit's own net.">
                        <Select value={v.linkedChannelId} onChange={(e) => set('linkedChannelId', e.target.value)}>
                            <option value="">Its own net</option>
                            {radioChannels.map((ch) => <option key={ch.id} value={ch.id}>{ch.name}</option>)}
                        </Select>
                    </Field>
                )}
                <Field label="Motto">
                    <TextInput value={v.motto} onChange={(e) => set('motto', e.target.value)} autoComplete="off" maxLength={UNIT_MOTTO_MAX} />
                </Field>
                <ImageField label="Logo" feature="unit" preview="square" value={v.logoUrl} onChange={(next) => set('logoUrl', next)} />
            </div>
        </Modal>
    );
}
