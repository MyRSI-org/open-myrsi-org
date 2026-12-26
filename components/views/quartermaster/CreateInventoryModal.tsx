import React, { useMemo, useState } from 'react';
import { useData } from '../../../contexts/DataContext';
import CatalogSearchCombobox, { ComboboxItem } from '../../ui/CatalogSearchCombobox';
import type { QmLocation, QmCondition } from '../../../types';
import { useNotification } from '../../../contexts/NotificationContext';
import { activePlaces, type PlacesStatus } from '../../../contexts/QuartermasterContext';
import { ActionButton, Field, Modal, Select, TextArea, TextInput, refusalWords } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';

// The item's two sources, a pressed pair (the words are the screen's own).
const TOGGLE = 'min-h-10 rounded-lg border px-3 py-2 text-[12px] font-semibold transition-[color,background-color,border-color] duration-150';
const TOGGLE_ON = 'border-accent-line bg-accent-soft text-ink';
const TOGGLE_OFF = 'border-line bg-well text-mute hover:text-ink';

interface Props {
    /** True if the org has at least one custom catalog item — used only to
     *  decide the initial mode (catalog vs custom name). The picker itself
     *  searches server-side regardless. */
    hasOrgCatalogItems?: boolean;
    locations: QmLocation[];
    /** The org's place list. 'error' is a failed load, which is not the same as having no places. */
    placesStatus?: PlacesStatus;
    /** Reload the places after a failed load. */
    onRetryPlaces?: () => Promise<void> | void;
    onClose: () => void;
    onSubmitted: () => void;
}

export default function CreateInventoryModal({
    hasOrgCatalogItems = true, locations, placesStatus = 'ready', onRetryPlaces, onClose, onSubmitted,
}: Props) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();

    // Stock can only be put at an active place (the server refuses an archived one).
    const liveLocations = useMemo(() => activePlaces(locations), [locations]);
    const [mode, setMode] = useState<'catalog' | 'custom'>(hasOrgCatalogItems ? 'catalog' : 'custom');
    const [selectedItem, setSelectedItem] = useState<ComboboxItem | null>(null);
    const [customName, setCustomName] = useState('');
    // undefined until the member picks: the first active place, which may only land after a retry.
    const [locationChoice, setLocationChoice] = useState<number | null | undefined>(undefined);
    const locationId = locationChoice === undefined ? (liveLocations[0]?.id ?? null) : locationChoice;
    const placesFailed = placesStatus === 'error';
    const placesLoading = placesStatus === 'idle';
    const [retrying, setRetrying] = useState(false);
    const [condition, setCondition] = useState<QmCondition>('pristine');
    const [quantity, setQuantity] = useState('1');
    const [notes, setNotes] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const confirmDiscard = useDiscardQuestion();

    const qty = Math.trunc(Number(quantity));
    const valid =
        (mode === 'catalog' ? selectedItem !== null : customName.trim().length > 0)
        && Number.isFinite(qty) && qty >= 0
        // A failed or pending place list would quietly file the stock as unassigned.
        && !placesFailed && !placesLoading;

    const retryPlaces = async () => {
        if (!onRetryPlaces || retrying) return;
        setRetrying(true);
        try {
            await onRetryPlaces();
        } finally {
            setRetrying(false);
        }
    };

    const submit = async () => {
        if (!valid || submitting) return;
        setSubmitting(true);
        setRefusal(null);
        try {
            const res = await rpcAction('qm:create_inventory', {
                catalogId: mode === 'catalog' ? selectedItem?.id ?? null : null,
                customName: mode === 'custom' ? customName.trim() : null,
                locationId,
                condition,
                initialQuantity: qty,
                notes: notes.trim() || undefined,
            });
            // Server consolidates into an identical existing entry rather than
            // creating a duplicate row; tell the user when that happened.
            const itemName = mode === 'catalog' ? (selectedItem?.name || 'Item') : (customName.trim() || 'Item');
            if (res?.consolidated) {
                addToast(
                    'Merged into existing stock',
                    <i className="fa-solid fa-code-merge" />,
                    'bg-ok/10 text-ok border-ok/50',
                    { description: `${itemName} is already stocked here. Now ${res.quantityOnHand} on hand.` },
                );
            } else {
                addToast('Stock added', <i className="fa-solid fa-check" />, 'bg-ok/10 text-ok border-ok/50');
            }
            onSubmitted();
        } catch (err: any) {
            setRefusal(refusalWords(err, 'Could not add the stock. Try again.'));
        } finally {
            setSubmitting(false);
        }
    };

    // Esc, the backdrop and the X ask before dropping what was typed.
    const dirty = customName.trim() !== '' || notes.trim() !== '' || selectedItem !== null;

    return (
        <Modal
            open
            onClose={onClose}
            busy={submitting}
            dirty={dirty}
            confirmDiscard={confirmDiscard}
            refusal={refusal}
            eyebrow="Quartermaster"
            title="Add stock"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={submitting}>Cancel</ActionButton>
                    <ActionButton onClick={() => { void submit(); }} loading={submitting} disabled={!valid || submitting}>Add stock</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <div className="grid grid-cols-2 gap-2" role="group" aria-label="Item">
                    {([['catalog', 'From catalogue'], ['custom', 'Custom name']] as const).map(([m, words]) => (
                        <button
                            key={m}
                            type="button"
                            onClick={() => setMode(m)}
                            aria-pressed={mode === m}
                            className={cx(TOGGLE, mode === m ? TOGGLE_ON : TOGGLE_OFF)}
                        >
                            {words}
                        </button>
                    ))}
                </div>

                {mode === 'catalog' ? (
                    <Field label="Catalogue item" control={false}>
                        <CatalogSearchCombobox
                            rpcName="qm:search_catalog"
                            value={selectedItem}
                            onChange={setSelectedItem}
                            initialScope="both"
                            placeholder="Search the org's and the game's catalogue"
                            helpText="Your org's items first, then the game's."
                        />
                    </Field>
                ) : (
                    <Field label="Custom name">
                        <TextInput
                            value={customName}
                            onChange={(e) => setCustomName(e.target.value)}
                            maxLength={100}
                            placeholder="Salvaged helmet, Greycat Mk II"
                        />
                    </Field>
                )}

                <div className="grid grid-cols-2 gap-3">
                    <Field label="Quantity">
                        <TextInput
                            type="number"
                            inputMode="numeric"
                            min={0}
                            value={quantity}
                            onChange={(e) => setQuantity(e.target.value)}
                            className="font-mono"
                        />
                    </Field>
                    <Field label="Condition">
                        <Select value={condition} onChange={(e) => setCondition(e.target.value as QmCondition)}>
                            <option value="pristine">Pristine</option>
                            <option value="used">Used</option>
                            <option value="damaged">Damaged</option>
                            <option value="broken">Broken</option>
                        </Select>
                    </Field>
                </div>

                {placesFailed ? (
                    <Field label="Place" control={false}>
                        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-risk/30 bg-risk/5 px-3 py-2">
                            <p className="text-[13px] text-ink">Places didn't load.</p>
                            {onRetryPlaces && (
                                <ActionButton size="sm" variant="ghost" onClick={() => { void retryPlaces(); }} loading={retrying} disabled={retrying}>
                                    Try again
                                </ActionButton>
                            )}
                        </div>
                    </Field>
                ) : (
                    <Field label="Place">
                        <Select
                            value={placesLoading ? '' : (locationId ?? '')}
                            onChange={(e) => setLocationChoice(e.target.value ? Number(e.target.value) : null)}
                            disabled={placesLoading}
                        >
                            {placesLoading
                                ? <option value="">Loading…</option>
                                : <>
                                    <option value="">unassigned</option>
                                    {liveLocations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                                </>}
                        </Select>
                    </Field>
                )}

                <Field label="Notes">
                    <TextArea
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        rows={2}
                        maxLength={400}
                        className="resize-none"
                    />
                </Field>
            </div>
        </Modal>
    );
}
