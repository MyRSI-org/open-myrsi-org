import React, { useState } from 'react';
import { useData } from '../../../contexts/DataContext';
import type { QmIssuance } from '../../../types';
import { useNotification } from '../../../contexts/NotificationContext';
import { ActionButton, Field, Modal, Segmented, TextArea, TextInput, refusalWords } from '../../shared/ui';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';

interface Props {
    issuance: QmIssuance;
    onClose: () => void;
    onSubmitted: () => void;
}

type ReturnOutcome = 'returned_on_time' | 'returned_late' | 'returned_damaged';

const OUTCOMES = [
    { value: 'returned_on_time', label: 'On time' },
    { value: 'returned_late', label: 'Late' },
    { value: 'returned_damaged', label: 'Damaged' },
] as const;

export default function ReturnIssuanceModal({ issuance, onClose, onSubmitted }: Props) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();

    const defaultOutcome: ReturnOutcome = issuance.isOverdue ? 'returned_late' : 'returned_on_time';
    const [outcome, setOutcome] = useState<ReturnOutcome>(defaultOutcome);
    const [returnedQty, setReturnedQty] = useState(String(issuance.quantity));
    const [notes, setNotes] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const confirmDiscard = useDiscardQuestion();

    const qty = Math.trunc(Number(returnedQty));
    const valid = Number.isFinite(qty) && qty >= 0 && qty <= issuance.quantity;
    const itemName = issuance.inventory?.catalog?.name || issuance.inventory?.customName || 'Item';

    const submit = async () => {
        if (!valid || submitting) return;
        setSubmitting(true);
        setRefusal(null);
        try {
            await rpcAction('qm:return_issuance', {
                issuanceId: issuance.id,
                returnedQuantity: qty,
                outcome,
                notes: notes.trim() || undefined,
            });
            addToast('Issuance closed', <i className="fa-solid fa-check" />, 'bg-ok/10 text-ok border-ok/50');
            onSubmitted();
        } catch (err: any) {
            setRefusal(refusalWords(err, 'Could not record the return. Try again.'));
        } finally {
            setSubmitting(false);
        }
    };

    // Esc, the backdrop and the X ask before dropping what was typed.
    const dirty = notes.trim() !== '';

    return (
        <Modal
            open
            onClose={onClose}
            busy={submitting}
            dirty={dirty}
            confirmDiscard={confirmDiscard}
            refusal={refusal}
            eyebrow={`${issuance.quantity}× ${itemName}`}
            title="Return issuance"
            onSubmit={() => { void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={submitting}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={submitting} disabled={!valid || submitting}>Close issuance</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <Field label="Outcome" control={false}>
                    <Segmented label="Outcome" options={OUTCOMES} value={outcome} onChange={(v) => setOutcome(v as ReturnOutcome)} />
                </Field>
                <Field
                    label="Returned quantity"
                    hint={valid && qty < issuance.quantity
                        ? `${issuance.quantity - qty} of ${issuance.quantity} not returned. Say why in the notes.`
                        : 'Full quantity returned.'}
                    error={valid ? undefined : `Between 0 and ${issuance.quantity}.`}
                >
                    <TextInput
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={issuance.quantity}
                        value={returnedQty}
                        onChange={(e) => setReturnedQty(e.target.value)}
                        className="font-mono"
                    />
                </Field>
                <Field label="Notes">
                    <TextArea
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        rows={3}
                        maxLength={400}
                        placeholder="Condition, timing, damage"
                        className="resize-none"
                    />
                </Field>
            </div>
        </Modal>
    );
}
