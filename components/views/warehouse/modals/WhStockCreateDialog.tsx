import React, { useMemo, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useWarehouse } from '../../../../contexts/WarehouseContext';
import CatalogSearchCombobox, { ComboboxItem } from '../../../ui/CatalogSearchCombobox';
import { useNotification } from '../../../../contexts/NotificationContext';
import { activePlaces } from '../../../../contexts/QuartermasterContext';
import type { QmLocation } from '../../../../types';
import { ActionButton, Field, Modal, Select, TextArea, TextInput, refusalWords } from '../../../shared/ui';
import { STOCK_NOTES_MAX } from '../../../../lib/logistics/rules';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

interface Props {
    isOpen: boolean;
    /** The org's places. Archived ones are never offered. */
    locations: QmLocation[];
    /** The viewer may read the org's places; without it none held says nothing about the org. */
    canViewPlaces?: boolean;
    /** True until the place list has loaded. */
    locationsLoading?: boolean;
    /** True when the place list failed to load, so an empty list says nothing about the org. */
    locationsFailed?: boolean;
    /** Reloads the place list after a failed load. */
    onRetryLocations?: () => Promise<void> | void;
    onClose: () => void;
    onSubmitted: () => void;
}

export default function WhStockCreateDialog({ isOpen, locations: allLocations, canViewPlaces = true, locationsLoading = false, locationsFailed = false, onRetryLocations, onClose, onSubmitted }: Props) {
    const { rpcAction } = useData();
    const { warehouseCatalog } = useWarehouse();
    const { addToast } = useNotification();

    // Stock can only be placed at an active place; the server refuses an archived one.
    const locations = useMemo(() => activePlaces(allLocations), [allLocations]);

    const [retryingLocations, setRetryingLocations] = useState(false);
    const retryLocations = async () => {
        if (!onRetryLocations) return;
        setRetryingLocations(true);
        try {
            await onRetryLocations();
        } finally {
            setRetryingLocations(false);
        }
    };

    const [selectedCommodity, setSelectedCommodity] = useState<ComboboxItem | null>(null);

    // Surface the org's existing custom catalog as defaults so admins don't
    // have to type to discover what's already there. Archived rows are
    // excluded; they shouldn't seed new stock placements.
    const customCatalogDefaults = useMemo<ComboboxItem[]>(() => (
        (warehouseCatalog || [])
            .filter((c) => !c.archivedAt)
            .map((c) => ({
                id: c.id,
                name: c.qualityLabel ? `${c.name} · ${c.qualityLabel}` : c.name,
                source: 'custom',
                category: c.category,
            }))
    ), [warehouseCatalog]);
    const [locationId, setLocationId] = useState<number | ''>('');
    const [initialQty, setInitialQty] = useState('');
    const [notes, setNotes] = useState('');
    const [qualityLabel, setQualityLabel] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    // The line this dialog tried to add to and what it held before, when the try got no answer: it may have landed.
    const [tried, setTried] = useState<{ id: number; before: number } | null>(null);
    const confirmDiscard = useDiscardQuestion();

    // Reset all form fields the moment the dialog transitions to open. Done as a
    // during-render previous-value sync (not an effect) so it's behavior-equivalent
    // without a cascading render.
    const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
    if (isOpen !== prevIsOpen) {
        setPrevIsOpen(isOpen);
        if (isOpen) {
            setSelectedCommodity(null);
            setLocationId('');
            setInitialQty('');
            setNotes('');
            setQualityLabel('');
            setSubmitting(false);
            setRefusal(null);
            setTried(null);
        }
    }

    // Lock the quality field when an existing custom commodity is picked.
    // its quality is a property of the catalog row itself and changing it
    // requires the dedicated Edit Commodity flow (warehouse:admin).
    const lockedCustom = selectedCommodity?.source === 'custom'
        ? (warehouseCatalog || []).find((c) => c.id === selectedCommodity.id) ?? null
        : null;
    const qualityLocked = !!lockedCustom;

    // Mirror the picked catalog row's quality so the displayed value matches.
    // Done as a during-render previous-value sync (not an effect) keyed on the
    // locked row's quality; while locked the input is disabled, so this is the
    // only writer and stays behavior-equivalent to the prior effect.
    const lockedQuality = lockedCustom ? (lockedCustom.qualityLabel || '') : null;
    const [prevLockedQuality, setPrevLockedQuality] = useState(lockedQuality);
    if (lockedQuality !== prevLockedQuality) {
        setPrevLockedQuality(lockedQuality);
        if (lockedQuality !== null) {
            setQualityLabel(lockedQuality);
        }
    }

    const qualitySuggestions = useMemo(() => {
        const name = selectedCommodity?.name?.split(' · ')[0]?.trim();
        if (!name) return [] as string[];
        return Array.from(new Set(
            (warehouseCatalog || [])
                .filter((c) => c.name === name && c.qualityLabel)
                .map((c) => c.qualityLabel as string)
        ));
    }, [warehouseCatalog, selectedCommodity]);

    if (!isOpen) return null;

    const qtyNum = initialQty.trim() ? parseInt(initialQty, 10) : 0;
    let validationError: string | null = null;
    if (!selectedCommodity) validationError = 'Pick a commodity.';
    else if (!locationId) validationError = 'Pick a place.';
    else if (initialQty.trim() && (!Number.isFinite(qtyNum) || qtyNum < 0)) validationError = 'Initial quantity must be zero or positive.';

    const handleSubmit = async () => {
        if (validationError || !selectedCommodity) return;
        setSubmitting(true);
        setRefusal(null);
        try {
            const stock = await rpcAction('warehouse:create_stock', {
                catalogId: selectedCommodity.id,
                source: selectedCommodity.source === 'platform' ? 'platform' : 'custom',
                locationId,
                notes: notes.trim() || undefined,
                // Only meaningful when source='platform'; server ignores it otherwise.
                qualityLabel: selectedCommodity.source === 'platform' ? (qualityLabel.trim() || null) : null,
            });
            // The place already kept this commodity: that line's own note stands.
            const noteLost = Boolean(stock?.consolidated) && notes.trim() !== '' && notes.trim() !== (stock.notes ?? '').trim();
            if (qtyNum > 0 && tried && tried.id === stock?.id && tried.before !== stock.quantityOnHand) {
                // Moved since the try that got no answer: never added a second time.
                addToast(`That line now holds ${Number(stock.quantityOnHand).toLocaleString('en-GB')}`, null, '', {
                    variant: 'warning', description: `Your first try may have gone through, so nothing more was added. Check the line.${noteLost ? ' Your note was not saved.' : ''}`,
                });
                onSubmitted();
                onClose();
                return;
            }
            if (qtyNum > 0 && stock?.id) {
                setTried({ id: stock.id, before: stock.quantityOnHand });
                await rpcAction('warehouse:adjust_stock', stock.consolidated
                    ? { stockId: stock.id, delta: qtyNum, reason: 'restock' }
                    : { stockId: stock.id, delta: qtyNum, reason: 'initial', notes: 'Initial stock seed' });
            }
            if (stock?.consolidated) {
                addToast(qtyNum > 0 ? 'Added to the line already there' : 'That line is already there', null, '', {
                    variant: qtyNum > 0 && !noteLost ? 'success' : 'warning',
                    description: [
                        qtyNum > 0 ? null : 'This place already keeps that commodity. Nothing was added.',
                        noteLost ? 'Your note was not saved.' : null,
                    ].filter(Boolean).join(' ') || undefined,
                });
            } else {
                addToast('Stock created',
                    <i className="fa-solid fa-check" />,
                    'bg-ok/10 text-ok border-ok/50');
            }
            onSubmitted();
            onClose();
        } catch (err: any) {
            setRefusal(refusalWords(err, 'Could not create the stock. Try again.'));
        } finally {
            setSubmitting(false);
        }
    };

    // Esc, the backdrop and the X ask before dropping what was typed.
    const dirty = notes.trim() !== '' || initialQty !== '' || selectedCommodity !== null;

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            busy={submitting}
            dirty={dirty}
            confirmDiscard={confirmDiscard}
            refusal={refusal}
            eyebrow="New stock row"
            title="Add stock at a place"
            footer={(
                <>
                    {validationError && (
                        <p className="mr-auto self-center text-[12px] text-mute">{validationError}</p>
                    )}
                    <ActionButton variant="ghost" onClick={onClose} disabled={submitting}>Cancel</ActionButton>
                    <ActionButton onClick={() => { void handleSubmit(); }} loading={submitting} disabled={submitting || !!validationError}>
                        Create
                    </ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <Field label="Commodity" control={false}>
                    <CatalogSearchCombobox
                        rpcName="warehouse:search_catalog"
                        value={selectedCommodity}
                        onChange={setSelectedCommodity}
                        initialScope="both"
                        showScopeToggle
                        placeholder="Search the org's and the game's commodities"
                        helpText="Your org's commodities show first; type to search the game's too. A commodity of the game you pick joins your catalogue."
                        defaultItems={customCatalogDefaults}
                        defaultItemsLabel="Your org commodities"
                        openOnFocus={false}
                    />
                </Field>

                <Field
                    label="Quality label"
                    hint={qualityLocked
                        ? 'Set by this commodity in the catalogue. Change it with Edit commodity on the stock card.'
                        : selectedCommodity
                            ? 'Free text. Use the banding your org uses.'
                            : 'Pick a commodity first to set its quality.'}
                >
                    <TextInput
                        list="wh-stock-quality-suggestions"
                        value={qualityLabel}
                        onChange={(e) => setQualityLabel(e.target.value)}
                        disabled={qualityLocked || !selectedCommodity}
                        placeholder="500-600"
                    />
                </Field>
                {qualitySuggestions.length > 0 && (
                    <datalist id="wh-stock-quality-suggestions">
                        {qualitySuggestions.map((q) => <option key={q} value={q} />)}
                    </datalist>
                )}

                <Field label="Place">
                    <Select
                        value={locationId}
                        onChange={(e) => setLocationId(e.target.value ? Number(e.target.value) : '')}
                        disabled={locationsLoading || retryingLocations}
                    >
                        <option value="">{locationsLoading || retryingLocations ? 'Loading…' : 'Select…'}</option>
                        {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                    </Select>
                </Field>
                {locationsFailed ? (
                    <div role="alert" className="-mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-risk">
                        <span>Places didn't load.</span>
                        {onRetryLocations && (
                            <ActionButton size="sm" variant="link" onClick={() => { void retryLocations(); }} disabled={retryingLocations}>
                                {retryingLocations ? 'Loading…' : 'Try again'}
                            </ActionButton>
                        )}
                    </div>
                ) : canViewPlaces && !locationsLoading && locations.length === 0 && (
                    <p className="-mt-2 text-[12px] text-warn">No places yet. Add one in Logistics › Places.</p>
                )}

                <Field label="Initial quantity" hint="Recorded as an initial movement.">
                    <TextInput
                        type="number"
                        min={0}
                        value={initialQty}
                        onChange={(e) => setInitialQty(e.target.value)}
                        placeholder="0"
                        className="font-mono"
                    />
                </Field>

                <Field label="Notes">
                    <TextArea rows={2} maxLength={STOCK_NOTES_MAX} value={notes} onChange={(e) => setNotes(e.target.value)} className="resize-none" />
                </Field>
            </div>
        </Modal>
    );
}
