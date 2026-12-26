import React, { useMemo, useState } from 'react';
import { ActionButton, Field, Modal, Select, TextArea, TextInput, refusalWords } from '../../../shared/ui';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { activePlaces, type PlacesStatus } from '../../../../contexts/QuartermasterContext';
import type { QmCondition, QmInventoryItem, QmLocation } from '../../../../types';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { KIT_ITEM_NAME_MAX } from '../KitItemEditor';

const CONDITIONS: ReadonlyArray<readonly [QmCondition, string]> = [['pristine', 'Pristine'], ['used', 'Used'], ['damaged', 'Damaged'], ['broken', 'Broken']];
const NOTES_MAX = 400;

/**
 * One armoury line edited (`qm:update_inventory`, qm:manage); its place, its condition, its notes, and a custom line's name
 * (a catalogue line takes the item's name). Only what changed is sent. A move, regrade or rename onto another live line of
 * the same item, place and condition is refused by the server in words (no second card), said here. The place is offered
 * only while the org's places are read (hidden, never greyed); a line at an archived place keeps it.
 */
export default function EditLineDialog({ line, name, places, placesStatus, onClose, onDone }: {
    line: QmInventoryItem;
    name: string;
    places: readonly QmLocation[];
    /** The places read: the Place field is drawn only once they are ('ready'). */
    placesStatus: PlacesStatus;
    onClose: () => void;
    onDone: () => void;
}) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const confirmDiscard = useDiscardQuestion();
    const custom = line.catalogId === null;
    const [lineName, setLineName] = useState(line.customName ?? '');
    const [placeId, setPlaceId] = useState<number | null>(line.locationId ?? null);
    const [condition, setCondition] = useState<QmCondition>(line.condition);
    const [notes, setNotes] = useState(line.notes ?? '');
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);

    // A move goes to a live place; the line's own place stays a choice even once archived (re-sending it is no move).
    const choices = useMemo(() => {
        const live = activePlaces(places).map((p) => ({ id: p.id, name: p.name }));
        if (line.locationId === null || live.some((p) => p.id === line.locationId)) return live;
        const own = places.find((p) => p.id === line.locationId) ?? line.location;
        return own ? [{ id: line.locationId, name: own.name }, ...live] : live;
    }, [places, line.locationId, line.location]);
    const showPlace = placesStatus === 'ready';

    const nameProblem = custom && !lineName.trim() ? 'Name the line.' : null;
    const patch: Record<string, unknown> = {};
    if (custom && lineName.trim() !== (line.customName ?? '')) patch.customName = lineName.trim();
    if (showPlace && placeId !== (line.locationId ?? null)) patch.locationId = placeId;
    if (condition !== line.condition) patch.condition = condition;
    if (notes.trim() !== (line.notes ?? '').trim()) patch.notes = notes.trim() || null;
    const dirty = Object.keys(patch).length > 0;

    const save = async () => {
        setTried(true);
        if (nameProblem || busy) return;
        if (!dirty) { onClose(); return; }
        setBusy(true);
        setRefusal(null);
        try {
            await rpcAction('qm:update_inventory', { inventoryId: line.id, ...patch });
            addToast('Line saved', null, '', { variant: 'success', description: custom ? lineName.trim() : name });
            onDone();
            onClose();
        } catch (err) {
            setRefusal(refusalWords(err, 'Could not save the line. Try again.'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            busy={busy}
            dirty={dirty}
            confirmDiscard={confirmDiscard}
            refusal={refusal}
            eyebrow="Quartermaster"
            title="Edit line"
            onSubmit={(e) => { e.preventDefault(); void save(); }}
            data-testid="edit-line-dialog"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={busy}>Save</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                {custom ? (
                    <Field label="Name" required error={tried && nameProblem ? nameProblem : undefined}>
                        <TextInput value={lineName} onChange={(e) => setLineName(e.target.value)} maxLength={KIT_ITEM_NAME_MAX} autoFocus />
                    </Field>
                ) : (
                    <p className="text-[13.5px] font-semibold text-ink">{name}</p>
                )}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {showPlace && (
                        <Field label="Place">
                            <Select value={placeId ?? ''} onChange={(e) => setPlaceId(e.target.value ? Number(e.target.value) : null)}>
                                <option value="">unassigned</option>
                                {choices.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                            </Select>
                        </Field>
                    )}
                    <Field label="Condition">
                        <Select value={condition} onChange={(e) => setCondition(e.target.value as QmCondition)}>
                            {CONDITIONS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                        </Select>
                    </Field>
                </div>
                <Field label="Notes">
                    <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={NOTES_MAX} className="resize-none" />
                </Field>
            </div>
        </Modal>
    );
}
