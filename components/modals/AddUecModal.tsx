import React, { useState } from 'react';
import { HydratedOperation } from '../../types';
import { useOperations } from '../../contexts/OperationsContext';
import Modal from '../shared/ui/surface/Modal';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';
import ActionButton from '../shared/ui/surface/ActionButton';
import Field, { TextInput } from '../shared/ui/surface/Field';
import { DEBRIEF_COPY, auecOf } from '../views/operations/debrief/debriefModel';
import { announceDetailChanged, refusalWords } from '../views/operations/debrief/debriefClient';

interface AddUecModalProps {
    isOpen: boolean;
    onClose: () => void;
    operation: HydratedOperation;
}

/** The longest "where it came from" the ledger line carries. */
const REASON_MAX = 200;

/**
 * Record take. A whole number of aUEC above zero and where it came from; the host's staff, until
 * the debrief locks and never once settled. The operation's take is what settlement deposits, so
 * nothing here touches the treasury.
 */
const AddUecModal: React.FC<AddUecModalProps> = ({ isOpen, onClose, operation }) => {
    const { addOperationUec } = useOperations();
    const discardQuestion = useDiscardQuestion();
    const [amount, setAmount] = useState('');
    const [reason, setReason] = useState('');
    const [amountError, setAmountError] = useState<string | null>(null);
    const [reasonError, setReasonError] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    const submit = async () => {
        if (saving) return;
        const n = auecOf(amount);
        const words = reason.trim();
        setAmountError(n === null ? DEBRIEF_COPY.amountWords : null);
        setReasonError(words === '' ? 'Say where it came from.' : null);
        if (n === null || words === '') return;
        setSaving(true);
        setError(null);
        try {
            await addOperationUec(operation.id, n, words);
            announceDetailChanged(operation.id);
            onClose();
        } catch (e) {
            setError(refusalWords(e));
            setSaving(false);
        }
    };

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            size="confirm"
            eyebrow={operation.name}
            title="Record take"
            dirty={amount !== '' || reason !== ''}
            confirmDiscard={discardQuestion}
            consequence="Adds to what this operation splits."
            onSubmit={() => { void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={saving}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={saving} icon={<i className="fa-solid fa-plus" />}>Record take</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <Field label="Amount" hint="aUEC, a whole number" error={amountError ?? undefined} required>
                    <TextInput type="text" inputMode="numeric" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} className="font-mono tabular-nums" />
                </Field>
                <Field label="Where it came from" hint="Shown on the ledger line" error={reasonError ?? undefined} required>
                    <TextInput type="text" autoComplete="off" maxLength={REASON_MAX} value={reason} onChange={(e) => setReason(e.target.value)} />
                </Field>
                {error && <p role="alert" className="flex items-start gap-1.5 text-[12.5px] text-risk"><i className="fa-solid fa-circle-exclamation mt-[3px] text-[11px]" aria-hidden="true" />{error}</p>}
            </div>
        </Modal>
    );
};

export default AddUecModal;
