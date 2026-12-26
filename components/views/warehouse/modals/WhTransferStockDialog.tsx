import React, { useEffect, useMemo, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import type { WarehouseStock } from '../../../../types';
import { useNotification } from '../../../../contexts/NotificationContext';
import { stockAtLivePlaces } from '../../places/placeHelpers';
import { ActionButton, Field, Modal, Select, SkeletonRows, TextArea, TextInput, refusalWords } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

interface Props {
    isOpen: boolean;
    fromStock: WarehouseStock | null;
    /**
     * Ids of the org's active places. A destination at an archived place is never
     * offered (the server refuses it too). null = not known yet, so nothing is hidden.
     */
    activePlaceIds?: ReadonlySet<number> | null;
    onClose: () => void;
    onSubmitted: () => void;
}

export default function WhTransferStockDialog({ isOpen, fromStock, activePlaceIds = null, onClose, onSubmitted }: Props) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();

    const [toStockId, setToStockId] = useState<number | ''>('');
    const [quantity, setQuantity] = useState('');
    const [notes, setNotes] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const confirmDiscard = useDiscardQuestion();
    const [fetchedCandidates, setFetchedCandidates] = useState<WarehouseStock[]>([]);
    const candidates = useMemo(
        () => stockAtLivePlaces(fetchedCandidates, activePlaceIds),
        [fetchedCandidates, activePlaceIds],
    );
    // Track which fetch has settled rather than flipping a loading flag
    // synchronously inside the effect. `loadingCandidates` is derived below.
    const [settledFetchKey, setSettledFetchKey] = useState<string | null>(null);
    // A failed read is not "no other place holds this commodity". `attempt` re-runs the read.
    const [candidatesFailed, setCandidatesFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);

    // Reset the form whenever the dialog opens or targets a different stock.
    // Done as a during-render previous-value sync (mirrors the original
    // open-time reset effect) since this component stays mounted.
    const [prevResetKey, setPrevResetKey] = useState(`${isOpen}:${fromStock?.id}`);
    const resetKey = `${isOpen}:${fromStock?.id}`;
    if (resetKey !== prevResetKey) {
        setPrevResetKey(resetKey);
        // Force the loading indicator on until the new fetch settles, matching
        // the old effect that flipped loading true on every (re)open.
        setSettledFetchKey(null);
        setCandidatesFailed(false);
        if (isOpen) {
            setToStockId('');
            setQuantity('');
            setNotes('');
            setSubmitting(false);
            setRefusal(null);
        }
    }

    // A fetch is needed whenever the dialog is open against a stock. The key
    // changes when the target stock changes (or on a retry), which both
    // re-triggers the effect and (via the settled-key comparison) drives the
    // loading indicator.
    const fetchKey = isOpen && fromStock ? `${fromStock.id}:${attempt}` : null;
    const loadingCandidates = fetchKey !== null && settledFetchKey !== fetchKey;

    // Load other stocks of the same commodity when the dialog opens. Avoids
    // having to keep the full warehouseStock array in DataContext just for
    // this dropdown. The catalog filter limits the read to a handful of rows.
    useEffect(() => {
        if (!isOpen || !fromStock) return;
        let cancelled = false;
        const key = `${fromStock.id}:${attempt}`;
        rpcAction('warehouse:list_stock', { catalogId: fromStock.catalogId, limit: 200 })
            .then((rows: WarehouseStock[] | undefined) => {
                if (cancelled) return;
                setFetchedCandidates((rows || []).filter((s) => s.id !== fromStock.id));
                setCandidatesFailed(false);
            })
            .catch((err: any) => {
                if (cancelled) return;
                console.warn('[WhTransferStockDialog] Failed to load candidates:', err?.message);
                setFetchedCandidates([]);
                setCandidatesFailed(true);
            })
            .finally(() => {
                if (!cancelled) setSettledFetchKey(key);
            });
        return () => { cancelled = true; };
    }, [isOpen, fromStock, rpcAction, attempt]);

    if (!isOpen || !fromStock) return null;

    const itemName = fromStock.catalog?.name || 'Commodity';
    const quality = fromStock.catalog?.qualityLabel ? ` · ${fromStock.catalog.qualityLabel}` : '';
    const unit = fromStock.catalog?.unit || 'units';
    const qtyNum = parseInt(quantity, 10);
    const validQty = Number.isFinite(qtyNum) && qtyNum > 0 && qtyNum <= fromStock.quantityOnHand;

    let validationError: string | null = null;
    if (!toStockId) validationError = 'Pick a destination.';
    else if (!Number.isFinite(qtyNum) || qtyNum <= 0) validationError = 'Quantity must be a positive number.';
    else if (qtyNum > fromStock.quantityOnHand) validationError = `Cannot transfer more than ${fromStock.quantityOnHand} on hand.`;

    const handleSubmit = async () => {
        if (validationError || !validQty) return;
        setSubmitting(true);
        setRefusal(null);
        try {
            await rpcAction('warehouse:transfer_stock', {
                fromStockId: fromStock.id,
                toStockId,
                quantity: qtyNum,
                notes: notes.trim() || undefined,
            });
            addToast('Stock transferred',
                <i className="fa-solid fa-check" />,
                'bg-ok/10 text-ok border-ok/50',
                { description: `Moved ${qtyNum} ${unit} of ${itemName}${quality}.` });
            onSubmitted();
            onClose();
        } catch (err: any) {
            setRefusal(refusalWords(err, 'Could not transfer the stock. Try again.'));
        } finally {
            setSubmitting(false);
        }
    };

    // Esc, the backdrop and the X ask before dropping what was typed.
    const dirty = notes.trim() !== '' || quantity !== '';

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            busy={submitting}
            dirty={dirty}
            confirmDiscard={confirmDiscard}
            refusal={refusal}
            eyebrow={`${itemName}${quality}`}
            title="Transfer stock"
            consequence={`From ${fromStock.location?.name || 'no place'}, ${fromStock.quantityOnHand} ${unit} on hand.`}
            footer={(
                <>
                    {!loadingCandidates && !candidatesFailed && candidates.length > 0 && validationError && (
                        <p className="mr-auto self-center text-[12px] text-mute">{validationError}</p>
                    )}
                    <ActionButton variant="ghost" onClick={onClose} disabled={submitting}>Cancel</ActionButton>
                    <ActionButton
                        onClick={() => { void handleSubmit(); }}
                        loading={submitting}
                        disabled={submitting || loadingCandidates || !!validationError || candidates.length === 0}
                    >
                        Transfer
                    </ActionButton>
                </>
            )}
        >
            {loadingCandidates ? (
                <SkeletonRows rows={3} bar="h-14 rounded-[8px]" label="Loading destinations" delay={SKELETON_DELAY_MS} />
            ) : candidatesFailed ? (
                <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-risk/30 bg-risk/5 px-3 py-2 text-[12.5px] text-ink">
                    <span><i className="fa-solid fa-triangle-exclamation mr-2 text-risk" aria-hidden="true" />Destinations didn't load.</span>
                    <ActionButton size="sm" variant="ghost" onClick={() => setAttempt((n) => n + 1)}>Try again</ActionButton>
                </div>
            ) : candidates.length === 0 ? (
                <p className="rounded-lg border border-warn/30 bg-warn/5 px-3 py-2 text-[12.5px] text-ink">
                    <i className="fa-solid fa-triangle-exclamation mr-2 text-warn" aria-hidden="true" />
                    No other place holds this commodity yet. Add a stock line at another place first.
                </p>
            ) : (
                <div className="flex flex-col gap-4">
                    <Field label="Destination">
                        <Select value={toStockId} onChange={(e) => setToStockId(e.target.value ? Number(e.target.value) : '')}>
                            <option value="">Select a place…</option>
                            {candidates.map((c) => (
                                <option key={c.id} value={c.id}>{c.location?.name || `Stock #${c.id}`} (currently {c.quantityOnHand})</option>
                            ))}
                        </Select>
                    </Field>
                    <Field label="Quantity" hint={`Max ${fromStock.quantityOnHand} ${unit}`}>
                        <TextInput
                            type="number"
                            min={1}
                            max={fromStock.quantityOnHand}
                            value={quantity}
                            onChange={(e) => setQuantity(e.target.value)}
                            className="font-mono"
                        />
                    </Field>
                    <Field label="Notes">
                        <TextArea
                            rows={2}
                            value={notes}
                            onChange={(e) => setNotes(e.target.value)}
                            placeholder="Hauler, contract, why it moved"
                            className="resize-none"
                        />
                    </Field>
                </div>
            )}
        </Modal>
    );
}
