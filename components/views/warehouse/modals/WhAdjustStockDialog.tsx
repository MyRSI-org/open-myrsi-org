import React, { useMemo, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import type { WarehouseStock, WarehouseMovementReason } from '../../../../types';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ActionButton, Field, Modal, MonoLabel, Segmented, TextArea, TextInput, refusalWords } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

const MODES = [
    { value: 'delta', label: 'Change by' },
    { value: 'set', label: 'Set new total' },
] as const;

type AdjustReasonKey = 'restock' | 'adjust' | 'loss' | 'destruction';

interface ReasonOption {
    key: AdjustReasonKey;
    label: string;
    description: string;
    serverReason: WarehouseMovementReason;
    deltaSign: 'positive' | 'negative' | 'either';
    destructive: boolean;
    notesRequired: boolean;
}

const REASON_OPTIONS: ReasonOption[] = [
    { key: 'restock',     label: 'Restock',           description: 'New stock arrived (mining haul, refinery output, purchase).', serverReason: 'restock',     deltaSign: 'positive', destructive: false, notesRequired: false },
    { key: 'adjust',      label: 'Correction',        description: 'Fix a count error. Can go up or down.',                       serverReason: 'adjust',      deltaSign: 'either',   destructive: false, notesRequired: false },
    { key: 'loss',        label: 'Loss',              description: 'Stock missing without explanation.',                          serverReason: 'loss',        deltaSign: 'negative', destructive: true,  notesRequired: true  },
    { key: 'destruction', label: 'Destruction',       description: 'Stock destroyed (combat, accident, expiry).',                 serverReason: 'destruction', deltaSign: 'negative', destructive: true,  notesRequired: true  },
];

interface Props {
    isOpen: boolean;
    stock: WarehouseStock | null;
    onClose: () => void;
    onSubmitted: () => void;
}

export default function WhAdjustStockDialog({ isOpen, stock, onClose, onSubmitted }: Props) {
    const { rpcAction } = useData();
    const { addToast, confirm } = useNotification();

    const [mode, setMode] = useState<'delta' | 'set'>('delta');
    const [reasonKey, setReasonKey] = useState<AdjustReasonKey>('restock');
    const [deltaInput, setDeltaInput] = useState('');
    const [setTotalInput, setSetTotalInput] = useState('');
    const [notes, setNotes] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const confirmDiscard = useDiscardQuestion();

    const reason = useMemo(() => REASON_OPTIONS.find((r) => r.key === reasonKey)!, [reasonKey]);

    // Reset the form whenever the dialog opens or the targeted stock changes.
    // Done as a during-render previous-value sync (behavior-equivalent to the
    // former isOpen/stock.id reset effect, without the extra commit).
    const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
    const [prevStockId, setPrevStockId] = useState(stock?.id);
    if (isOpen !== prevIsOpen || stock?.id !== prevStockId) {
        setPrevIsOpen(isOpen);
        setPrevStockId(stock?.id);
        if (isOpen) {
            setMode('delta');
            setReasonKey('restock');
            setDeltaInput('');
            setSetTotalInput(String(stock?.quantityOnHand ?? 0));
            setNotes('');
            setSubmitting(false);
            setRefusal(null);
        }
    }

    if (!isOpen || !stock) return null;

    const currentQty = stock.quantityOnHand;
    const itemName = stock.catalog?.name || 'Commodity';
    const quality = stock.catalog?.qualityLabel ? ` · ${stock.catalog.qualityLabel}` : '';
    const unit = stock.catalog?.unit || 'units';
    const locationName = stock.location?.name || 'No place';

    const computedDelta: number | null = (() => {
        if (mode === 'delta') {
            const n = parseInt(deltaInput, 10);
            return Number.isFinite(n) ? n : null;
        }
        const n = parseInt(setTotalInput, 10);
        if (!Number.isFinite(n)) return null;
        return n - currentQty;
    })();

    const projectedTotal = computedDelta == null ? null : currentQty + computedDelta;

    let validationError: string | null = null;
    if (computedDelta == null) validationError = 'Enter a number.';
    else if (computedDelta === 0) validationError = 'Delta must be non-zero.';
    else if (reason.deltaSign === 'positive' && computedDelta < 0) validationError = 'Restock delta must be positive.';
    else if (reason.deltaSign === 'negative' && computedDelta > 0) validationError = `${reason.label} delta must be negative.`;
    else if (projectedTotal != null && projectedTotal < 0) validationError = `Would take stock below zero (current ${currentQty}).`;
    else if (reason.notesRequired && !notes.trim()) validationError = `Notes are required for ${reason.label.toLowerCase()}.`;

    const handleSubmit = async () => {
        if (validationError || computedDelta == null) return;
        if (reason.destructive) {
            const confirmed = await confirm({
                title: `Confirm ${reason.label}`,
                message: `Record ${Math.abs(computedDelta)} ${unit} of ${itemName}${quality} as ${reason.label.toLowerCase()}? This is logged to the movement ledger.`,
                confirmText: reason.label,
                variant: 'danger',
            });
            if (!confirmed) return;
        }
        setSubmitting(true);
        setRefusal(null);
        try {
            await rpcAction('warehouse:adjust_stock', {
                stockId: stock.id,
                delta: computedDelta,
                reason: reason.serverReason,
                notes: notes.trim() || undefined,
            });
            addToast('Stock adjusted',
                <i className="fa-solid fa-check" />,
                'bg-ok/10 text-ok border-ok/50',
                { description: `${itemName}${quality}: ${currentQty} → ${projectedTotal}` });
            onSubmitted();
            onClose();
        } catch (err: any) {
            setRefusal(refusalWords(err, 'Could not adjust the stock. Try again.'));
        } finally {
            setSubmitting(false);
        }
    };

    // Esc, the backdrop and the X ask before dropping what was typed.
    const dirty = notes.trim() !== '' || deltaInput !== '';

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            busy={submitting}
            dirty={dirty}
            confirmDiscard={confirmDiscard}
            refusal={refusal}
            tone={reason.destructive ? 'danger' : 'info'}
            eyebrow={`${itemName}${quality}`}
            title="Adjust stock"
            consequence={locationName}
            footer={(
                <>
                    {validationError && <p className="mr-auto self-center text-[12px] text-mute">{validationError}</p>}
                    <ActionButton variant="ghost" onClick={onClose} disabled={submitting}>Cancel</ActionButton>
                    <ActionButton
                        variant={reason.destructive ? 'danger' : 'primary'}
                        onClick={() => { void handleSubmit(); }}
                        loading={submitting}
                        disabled={submitting || !!validationError}
                    >
                        Apply
                    </ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <div className="flex items-center justify-between rounded-lg border border-line bg-well px-4 py-3">
                    <MonoLabel size="xs" tone="mute">Current on hand</MonoLabel>
                    <span className="font-mono text-2xl font-semibold text-ink">{currentQty} <span className="text-[12px] font-normal text-mute">{unit}</span></span>
                </div>

                <Segmented label="How to adjust" options={MODES} value={mode} onChange={(v) => setMode(v as 'delta' | 'set')} className="w-full" />

                {mode === 'delta' ? (
                    <Field label="Change by" hint="A minus takes stock away.">
                        <TextInput type="number" value={deltaInput} onChange={(e) => setDeltaInput(e.target.value)} placeholder="1000 or -200" className="font-mono" />
                    </Field>
                ) : (
                    <Field label="New total">
                        <TextInput type="number" min={0} value={setTotalInput} onChange={(e) => setSetTotalInput(e.target.value)} className="font-mono" />
                    </Field>
                )}

                <fieldset className="flex flex-col gap-1.5">
                    <MonoLabel as="legend" size="xs" tone="accent" className="mb-1.5">Reason</MonoLabel>
                    {REASON_OPTIONS.map((opt) => {
                        const on = reasonKey === opt.key;
                        return (
                            <label
                                key={opt.key}
                                className={cx(
                                    'flex cursor-pointer items-start gap-3 rounded-lg border p-2.5 transition-colors',
                                    on ? (opt.destructive ? 'border-risk/40 bg-risk/5' : 'border-accent-line bg-accent-soft') : 'border-line bg-well hover:border-line-strong',
                                )}
                            >
                                <input
                                    type="radio"
                                    name="wh-adjust-reason"
                                    value={opt.key}
                                    checked={on}
                                    onChange={() => setReasonKey(opt.key)}
                                    className={cx('mt-0.5', opt.destructive ? 'accent-risk' : 'accent-accent')}
                                />
                                <span className="flex-1">
                                    <span className={cx('block text-[12.5px] font-semibold', opt.destructive ? 'text-risk' : 'text-ink')}>{opt.label}</span>
                                    <span className="block text-[12px] text-mute">{opt.description}</span>
                                </span>
                            </label>
                        );
                    })}
                </fieldset>

                <Field label="Notes" required={reason.notesRequired}>
                    <TextArea
                        rows={2}
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder={reason.notesRequired ? 'What happened' : 'Context for the movement ledger'}
                        className="resize-none"
                    />
                </Field>

                {projectedTotal != null && validationError == null && (
                    <p className="rounded-lg border border-ok/25 bg-ok/5 px-3 py-2 font-mono text-[12.5px] text-ink">
                        <strong>{currentQty}</strong> → <strong>{projectedTotal}</strong>
                        <span className="ml-2 text-ok">({computedDelta != null && computedDelta > 0 ? `+${computedDelta}` : computedDelta})</span>
                    </p>
                )}
            </div>
        </Modal>
    );
}
