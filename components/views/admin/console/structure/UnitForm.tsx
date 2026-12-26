import React, { useMemo, useState } from 'react';
import type { RadioChannel, StructureUnitRow, User } from '../../../../../types';
import { ActionButton, Field, ImageField, Modal, Select, Switch, TextArea, TextInput } from '../../../../shared/ui';
import { useDiscardQuestion } from '../../../../shared/useDiscardQuestion';
import { EM_SPACE, refusalWords, unitTreeRows } from './structureModel';
import { UNIT_DESCRIPTION_MAX, UNIT_MOTTO_MAX, UNIT_NAME_MAX, unitPatch, type UnitFormValues } from './unitFormModel';

/**
 * A unit's own fields, on kit parts (2b's "Edit details" and "New unit"). Its place in the tree is not here: the pane's
 * Move up / Move down / Move under and the drag own that, and the order is never typed. A save sends only what changed
 * since the form OPENED (unitFormModel.ts) — so a field another admin changed meanwhile, which this form never touched,
 * is not sent back over theirs; a new unit lands last under the parent chosen.
 */
export interface UnitFormProps {
    mode: 'create' | 'edit';
    /** The unit as the form opens on it. Read once: the patch is worked out against these values, never a newer read. */
    initial: UnitFormValues;
    units: readonly StructureUnitRow[];
    /** The parent a new unit goes under (create only); null = the top. */
    initialParentId?: number | null;
    members: readonly User[];
    radioChannels: readonly RadioChannel[];
    onClose: () => void;
    /**
     * Resolves when saved; throws to keep the form open with the refusal in words. `patch` is what changed since the form
     * opened (an edit sends only that); a new unit sends `values` whole.
     */
    onSave: (values: UnitFormValues, parentId: number | null, patch: Record<string, unknown>) => Promise<void>;
}

export default function UnitForm({ mode, initial, units, initialParentId = null, members, radioChannels, onClose, onSave }: UnitFormProps) {
    // What the form opened on: the base of the patch (a later read of the unit is another admin's, not this form's).
    const discardQuestion = useDiscardQuestion();
    const [opened] = useState<UnitFormValues>(initial);
    const [v, setV] = useState<UnitFormValues>(initial);
    const [parentId, setParentId] = useState<number | null>(initialParentId);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const set = <K extends keyof UnitFormValues>(key: K, value: UnitFormValues[K]) => setV((prev) => ({ ...prev, [key]: value }));
    const tree = useMemo(() => unitTreeRows(units), [units]);
    const people = useMemo(() => [...members].sort((a, b) => a.name.localeCompare(b.name)), [members]);
    const patch = unitPatch(opened, v);
    const dirty = mode === 'create' ? v.name.trim() !== '' : Object.keys(patch).length > 0;
    const nameMissing = v.name.trim() === '';
    // Esc, the backdrop and the X ask before dropping any field changed since the form opened (the parent included).
    const held = JSON.stringify(v) !== JSON.stringify(opened) || parentId !== initialParentId;

    const submit = async () => {
        if (nameMissing) { setError('A unit needs a name.'); return; }
        if (!dirty) { onClose(); return; }
        setSaving(true);
        setError(null);
        try {
            await onSave(v, parentId, patch);
            onClose();
        } catch (err) {
            setError(refusalWords(err, 'The unit was not saved. Try again.'));
        } finally {
            setSaving(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title={mode === 'create' ? 'New unit' : `Edit ${initial.name}`}
            dirty={held}
            confirmDiscard={discardQuestion}
            consequence={mode === 'create'
                ? 'It goes last under the unit you choose; move it from the unit itself.'
                : 'Move it from the unit itself.'}
            size="standard"
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={saving}>{mode === 'create' ? 'Create unit' : 'Save unit'}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-5" data-testid="unit-form">
                {error && <p role="alert" className="rounded-lg border border-risk/30 bg-risk/7 px-3 py-2 text-[12.5px] text-risk">{error}</p>}
                <Field label="Name" required>
                    <TextInput value={v.name} onChange={(e) => set('name', e.target.value)} autoComplete="off" maxLength={UNIT_NAME_MAX} />
                </Field>
                {mode === 'create' && (
                    <Field label="Under">
                        <Select value={parentId === null ? '' : String(parentId)} onChange={(e) => setParentId(e.target.value ? Number(e.target.value) : null)}>
                            <option value="">The top level</option>
                            {tree.map((r) => <option key={r.unit.id} value={r.unit.id}>{`${EM_SPACE.repeat(r.depth)}${r.unit.name}`}</option>)}
                        </Select>
                    </Field>
                )}
                <Field label="Description" hint="One or two lines: what the unit is for.">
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
                    hint="Only its members, its lead and anyone who can see every unit read its posts. Who is in it stays listed."
                    checked={v.isRestricted}
                    onChange={(next) => set('isRestricted', next)}
                />
                <Switch
                    label="Its own radio net"
                    hint={v.hasRadioChannel ? 'Its members get a unit net on the radio.' : 'No unit net: the unit is structure only.'}
                    checked={v.hasRadioChannel}
                    onChange={(next) => set('hasRadioChannel', next)}
                />
                {v.hasRadioChannel && radioChannels.length > 0 && (
                    <Field label="Linked channel" hint="The net the unit's radio opens. Empty: the unit gets its own.">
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
