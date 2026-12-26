import React, { useState } from 'react';
import { useData } from '../../../contexts/DataContext';
import type { QmIssuance } from '../../../types';
import { useNotification } from '../../../contexts/NotificationContext';
import { ActionButton, Field, Modal, Segmented, TextArea, refusalWords } from '../../shared/ui';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';

interface Props {
    issuance: QmIssuance;
    onClose: () => void;
    onSubmitted: () => void;
}

type WriteOffOutcome = 'lost' | 'destroyed_in_action';

const OUTCOMES = [
    { value: 'lost', label: 'Lost' },
    { value: 'destroyed_in_action', label: 'Destroyed in action' },
] as const;

export default function WriteOffIssuanceModal({ issuance, onClose, onSubmitted }: Props) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [outcome, setOutcome] = useState<WriteOffOutcome>('lost');
    const [notes, setNotes] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const confirmDiscard = useDiscardQuestion();

    const itemName = issuance.inventory?.catalog?.name || issuance.inventory?.customName || 'Item';

    const submit = async () => {
        if (submitting) return;
        setSubmitting(true);
        setRefusal(null);
        try {
            await rpcAction('qm:write_off_issuance', {
                issuanceId: issuance.id,
                outcome,
                notes: notes.trim() || undefined,
            });
            addToast('Issuance written off', <i className="fa-solid fa-check" />, 'bg-ok/10 text-ok border-ok/50');
            onSubmitted();
        } catch (err: any) {
            setRefusal(refusalWords(err, 'Could not write it off. Try again.'));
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
            tone="danger"
            eyebrow={`${issuance.quantity}× ${itemName}`}
            title="Write off issuance"
            consequence="The stock never comes back: no return is recorded and the quantity on hand stays down by the issued amount."
            onSubmit={() => { void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={submitting}>Cancel</ActionButton>
                    <ActionButton type="submit" variant="danger" loading={submitting} disabled={submitting}>Write off</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <Field label="Outcome" control={false}>
                    <Segmented label="Outcome" options={OUTCOMES} value={outcome} onChange={(v) => setOutcome(v as WriteOffOutcome)} />
                </Field>
                <Field label="Notes">
                    <TextArea
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        rows={3}
                        maxLength={400}
                        placeholder="Circumstances, the operation"
                        className="resize-none"
                    />
                </Field>
            </div>
        </Modal>
    );
}
