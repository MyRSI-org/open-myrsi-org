import React, { useMemo, useState } from 'react';
import { ActionButton, Field, Modal, Select, TextInput, refusalWords } from '../../../shared/ui';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { activePlaces, type PlacesStatus } from '../../../../contexts/QuartermasterContext';
import type { QmCondition, QmInventoryItem, QmLocation } from '../../../../types';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

const CONDITIONS: ReadonlyArray<readonly [QmCondition, string]> = [['pristine', 'Pristine'], ['used', 'Used'], ['damaged', 'Damaged'], ['broken', 'Broken']];

/** What the form says before it sends: a whole number from 1 to the line's on hand less one, and somewhere else to go. */
function movePartProblem(raw: string, onHand: number, samePlace: boolean, sameCondition: boolean): { quantity: string | null; where: string | null } {
    const n = Number(raw.trim());
    const most = onHand - 1;
    let quantity: string | null = null;
    if (raw.trim() === '' || !Number.isSafeInteger(n) || n < 1) quantity = 'Move a whole number, at least 1.';
    else if (n > most) quantity = most < 1 ? 'One stays on the line, so none can be moved.' : `Up to ${most} can be moved. To move all ${onHand}, use Edit line.`;
    return { quantity, where: samePlace && sameCondition ? 'Choose another place or condition.' : null };
}

/**
 * Part of one armoury line moved (`qm:transfer_inventory`, qm:manage); how many (1 to its on hand less one; all of it is Edit
 * line's move), the place they go to and their condition there. The server folds them into the live line of the item there or
 * makes one, both halves in one transaction; its refusals are said in the dialog. The place is offered only while the org's
 * places are read (hidden, never greyed): without them, part of a line can still be regraded where it is.
 */
export default function MovePartDialog({ line, name, places, placesStatus, onClose, onDone }: {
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
    const own = line.locationId ?? null;
    const [quantity, setQuantity] = useState('');
    const [placeId, setPlaceId] = useState<number | null>(own);
    const [condition, setCondition] = useState<QmCondition>(line.condition);
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);

    // Units go to a live place; the line's own place stays a choice (a regrade where it is) even once archived.
    const choices = useMemo(() => {
        const live = activePlaces(places).map((p) => ({ id: p.id, name: p.name }));
        if (own === null || live.some((p) => p.id === own)) return live;
        const at = places.find((p) => p.id === own) ?? line.location;
        return at ? [{ id: own, name: at.name }, ...live] : live;
    }, [places, own, line.location]);
    const showPlace = placesStatus === 'ready';
    const to = showPlace ? placeId : own;

    const problem = movePartProblem(quantity, line.quantityOnHand, to === own, condition === line.condition);
    const dirty = quantity.trim() !== '' || to !== own || condition !== line.condition;

    const save = async () => {
        setTried(true);
        if (problem.quantity || problem.where || busy) return;
        setBusy(true);
        setRefusal(null);
        try {
            const n = Number(quantity.trim());
            await rpcAction('qm:transfer_inventory', {
                inventoryId: line.id,
                quantity: n,
                toPlaceId: to,
                ...(condition !== line.condition ? { condition } : {}),
            });
            const said = to === own
                ? `${n}× ${name}, now ${(CONDITIONS.find(([k]) => k === condition)?.[1] ?? condition).toLowerCase()}`
                : `${n}× ${name} to ${to === null ? 'unassigned' : choices.find((p) => p.id === to)?.name ?? 'the place'}`;
            addToast('Moved', null, '', { variant: 'success', description: said });
            onDone();
            onClose();
        } catch (err) {
            setRefusal(refusalWords(err, 'Could not move the stock. Try again.'));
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
            title="Move part"
            onSubmit={(e) => { e.preventDefault(); void save(); }}
            data-testid="move-part-dialog"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={busy}>Move</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <p className="text-[13.5px] text-ink-2">
                    <span className="font-semibold text-ink">{name}</span>
                    {` · ${line.quantityOnHand} on hand`}
                    {line.location ? ` at ${line.location.name}` : ''}
                </p>
                <Field label="How many" required hint={line.quantityOnHand > 1 ? `Up to ${line.quantityOnHand - 1}` : undefined} error={tried && problem.quantity ? problem.quantity : undefined}>
                    <TextInput value={quantity} onChange={(e) => setQuantity(e.target.value)} inputMode="numeric" autoFocus />
                </Field>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {showPlace && (
                        <Field label="To" error={tried && problem.where ? problem.where : undefined}>
                            <Select value={placeId ?? ''} onChange={(e) => setPlaceId(e.target.value ? Number(e.target.value) : null)}>
                                <option value="">unassigned</option>
                                {choices.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                            </Select>
                        </Field>
                    )}
                    <Field label="Condition" error={!showPlace && tried && problem.where ? problem.where : undefined}>
                        <Select value={condition} onChange={(e) => setCondition(e.target.value as QmCondition)}>
                            {CONDITIONS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                        </Select>
                    </Field>
                </div>
            </div>
        </Modal>
    );
}
