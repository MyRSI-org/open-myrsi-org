import React, { useMemo, useState } from 'react';
import { ActionButton, ChoiceCard, Field, Modal, TextArea, TextInput } from '../../shared/ui';
import Segmented from '../../shared/ui/surface/Segmented';
import { refusalWords } from '../../shared/ui/surface/refusalWords';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';
import { useData } from '../../../contexts/DataContext';
import type { QmInventoryItem, QmMovementReason } from '../../../types';
import { useNotification } from '../../../contexts/NotificationContext';

type AdjustReasonKey = 'restock' | 'adjust' | 'loss' | 'destruction';

interface ReasonOption {
    key: AdjustReasonKey;
    label: string;
    description: string;
    serverReason: Extract<QmMovementReason, 'adjust' | 'loss' | 'destruction'>;
    deltaSign: 'positive' | 'negative' | 'either';
    destructive: boolean;
    notesRequired: boolean;
}

const REASON_OPTIONS: ReasonOption[] = [
    {
        key: 'restock',
        label: 'Restock',
        description: 'New stock arrived. Adds to the on-hand total.',
        serverReason: 'adjust',
        deltaSign: 'positive',
        destructive: false,
        notesRequired: false,
    },
    {
        key: 'adjust',
        label: 'Adjust (correction)',
        description: 'Fix an inventory miscount. Can go up or down.',
        serverReason: 'adjust',
        deltaSign: 'either',
        destructive: false,
        notesRequired: false,
    },
    {
        key: 'loss',
        label: 'Loss / shrinkage',
        description: 'Stock has gone missing. Reduces the on-hand total.',
        serverReason: 'loss',
        deltaSign: 'negative',
        destructive: true,
        notesRequired: true,
    },
    {
        key: 'destruction',
        label: 'Destruction',
        description: 'Stock destroyed (combat, accident, expiry). Reduces the on-hand total.',
        serverReason: 'destruction',
        deltaSign: 'negative',
        destructive: true,
        notesRequired: true,
    },
];

interface Props {
    isOpen: boolean;
    inventory: QmInventoryItem | null;
    onClose: () => void;
    onSubmitted: () => void;
}

export default function AdjustStockDialog({ isOpen, inventory, onClose, onSubmitted }: Props) {
    const { rpcAction } = useData();
    const { addToast, confirm } = useNotification();
    const discardQuestion = useDiscardQuestion();

    const [mode, setMode] = useState<'delta' | 'set'>('delta');
    const [reasonKey, setReasonKey] = useState<AdjustReasonKey>('restock');
    const [deltaInput, setDeltaInput] = useState('');
    const [setTotalInput, setSetTotalInput] = useState(() => String(inventory?.quantityOnHand ?? 0));
    const [notes, setNotes] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);

    const reason = useMemo(() => REASON_OPTIONS.find((r) => r.key === reasonKey)!, [reasonKey]);

    // Reset the form when the dialog opens or the targeted item changes while open.
    // Done as a during-render previous-value sync (instead of an effect) so the
    // set-state-in-effect rule does not fire. We intentionally key only on isOpen /
    // inventory.id — reading quantityOnHand here without tracking it mirrors the old
    // effect's deps, so a realtime stock update won't clobber the user's typed delta.
    const inventoryId = inventory?.id;
    const [prevResetKey, setPrevResetKey] = useState(`${isOpen}:${inventoryId}`);
    // The total the dialog opened with, for the discard question.
    const [openedTotal, setOpenedTotal] = useState(() => String(inventory?.quantityOnHand ?? 0));
    const resetKey = `${isOpen}:${inventoryId}`;
    if (resetKey !== prevResetKey) {
        setPrevResetKey(resetKey);
        if (isOpen) {
            const total = String(inventory?.quantityOnHand ?? 0);
            setMode('delta');
            setReasonKey('restock');
            setDeltaInput('');
            setSetTotalInput(total);
            setOpenedTotal(total);
            setNotes('');
            setSubmitting(false);
            setRefusal(null);
        }
    }

    if (!isOpen || !inventory) return null;

    const currentQty = inventory.quantityOnHand;
    const itemName = inventory.catalog?.name || inventory.customName || 'Item';
    const locationName = inventory.location?.name || '·';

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
    const typed = (mode === 'delta' ? deltaInput : setTotalInput).trim() !== '';

    let validationError: string | null = null;
    if (computedDelta == null) validationError = 'Enter a number.';
    else if (computedDelta === 0) validationError = 'Delta must be non-zero.';
    else if (reason.deltaSign === 'positive' && computedDelta < 0) validationError = 'Restock delta must be positive. Use "Adjust" or "Loss" to decrease.';
    else if (reason.deltaSign === 'negative' && computedDelta > 0) validationError = `${reason.label} delta must be negative.`;
    // Units added to a line already below zero pass (076): a restock may reach it by part.
    else if (projectedTotal != null && projectedTotal < 0 && (mode === 'set' || computedDelta < 0)) validationError = `Would take stock below zero (current ${currentQty}).`;
    else if (reason.notesRequired && !notes.trim()) validationError = `Notes are required for ${reason.label.toLowerCase()}.`;

    const dirty = deltaInput !== '' || setTotalInput !== openedTotal || notes !== '' || reasonKey !== 'restock' || mode !== 'delta';

    const handleSubmit = async () => {
        if (validationError || computedDelta == null) return;

        if (reason.destructive) {
            const confirmed = await confirm({
                title: `Confirm ${reason.label}`,
                message: `Record ${Math.abs(computedDelta)} ${itemName} as ${reason.label.toLowerCase()}? This is logged to the movement ledger and cannot be reverted directly. You'd need an opposite restock.`,
                confirmText: reason.label,
                variant: 'danger',
            });
            if (!confirmed) return;
        }

        setSubmitting(true);
        setRefusal(null);
        try {
            await rpcAction('qm:adjust_inventory', {
                inventoryId: inventory.id,
                delta: computedDelta,
                reason: reason.serverReason,
                notes: notes.trim() || undefined,
            });
            addToast('Stock adjusted', <i className="fa-solid fa-check" />, '', { variant: 'success', description: `${itemName}: ${currentQty} → ${projectedTotal}` });
            onSubmitted();
            onClose();
        } catch (err: unknown) {
            setRefusal(refusalWords(err, 'Could not adjust stock.'));
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            size="standard"
            eyebrow="Adjust stock"
            title={itemName}
            consequence={`at ${locationName}`}
            dirty={dirty}
            confirmDiscard={discardQuestion}
            busy={submitting}
            refusal={refusal}
            onSubmit={() => { void handleSubmit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" size="md" className="max-md:min-h-11" disabled={submitting} onClick={onClose}>Cancel</ActionButton>
                    <ActionButton type="submit" variant={reason.destructive ? 'danger' : 'primary'} size="md" className="max-md:min-h-11" loading={submitting} disabled={!!validationError}>Apply</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <div className="flex items-center justify-between rounded-lg border border-line bg-well px-4 py-3">
                    <span className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-faint">Current on hand</span>
                    <span className="font-mono text-[22px] font-semibold tabular-nums text-ink">{currentQty}</span>
                </div>

                <Segmented
                    label="How to adjust"
                    options={[{ value: 'delta', label: 'Change by' }, { value: 'set', label: 'Set new total' }]}
                    value={mode}
                    onChange={(v) => setMode(v === 'set' ? 'set' : 'delta')}
                />

                {mode === 'delta' ? (
                    <Field label="Change by" hint="Use a minus sign to decrease.">
                        <TextInput type="text" inputMode="numeric" autoComplete="off" value={deltaInput} onChange={(e) => setDeltaInput(e.target.value)} placeholder="5 or -3" className="font-mono" />
                    </Field>
                ) : (
                    <Field label="New total">
                        <TextInput type="text" inputMode="numeric" autoComplete="off" value={setTotalInput} onChange={(e) => setSetTotalInput(e.target.value)} className="font-mono" />
                    </Field>
                )}

                <ChoiceCard
                    name="qm-adjust-reason"
                    legend="Reason"
                    legendStyle="label"
                    columns={1}
                    options={REASON_OPTIONS.map((opt) => ({ value: opt.key, title: opt.label, sentence: opt.description }))}
                    value={reasonKey}
                    onChange={(k) => setReasonKey(k)}
                />

                <Field label="Notes" required={reason.notesRequired}>
                    <TextArea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={reason.notesRequired ? 'What happened?' : 'Context for the audit log'} />
                </Field>

                {projectedTotal != null && validationError == null && (
                    <p className="text-[12.5px] text-ok" data-testid="adjust-projection">
                        <span className="font-mono tabular-nums">{`${currentQty} → ${projectedTotal}`}</span>
                        <span className="ml-2 text-mute">{`(${computedDelta != null && computedDelta > 0 ? `+${computedDelta}` : computedDelta})`}</span>
                    </p>
                )}
                {validationError && typed && (
                    <p className="flex items-start gap-1.5 text-[12.5px] text-risk">
                        <i className="fa-solid fa-triangle-exclamation mt-[3px] text-[11px]" aria-hidden="true" />
                        <span>{validationError}</span>
                    </p>
                )}
            </div>
        </Modal>
    );
}
