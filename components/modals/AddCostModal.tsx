import React, { useState } from 'react';
import { HydratedOperation, OperationCostCategory } from '../../types';
import { useOperations } from '../../contexts/OperationsContext';
import Modal from '../shared/ui/surface/Modal';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';
import ActionButton from '../shared/ui/surface/ActionButton';
import Field, { Select, TextInput } from '../shared/ui/surface/Field';
import { COST_WORDS, DEBRIEF_COPY, auecOf } from '../views/operations/debrief/debriefModel';
import { announceDetailChanged, refusalWords } from '../views/operations/debrief/debriefClient';

interface AddCostModalProps {
    isOpen: boolean;
    onClose: () => void;
    operation: HydratedOperation;
}

/** The six words, in the ledger card's order (debriefModel COST_WORDS). */
const CATEGORIES = Object.keys(COST_WORDS) as OperationCostCategory[];
const DESCRIPTION_MAX = 200;

/**
 * Record cost. A whole number of aUEC above zero, one of the six cost words and, optionally, what it
 * was. The host's staff, until the debrief locks and never once settled.
 */
const AddCostModal: React.FC<AddCostModalProps> = ({ isOpen, onClose, operation }) => {
    const { addOperationCost } = useOperations();
    const discardQuestion = useDiscardQuestion();
    const [amount, setAmount] = useState('');
    const [category, setCategory] = useState<OperationCostCategory>('fuel');
    const [description, setDescription] = useState('');
    const [amountError, setAmountError] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    const submit = async () => {
        if (saving) return;
        const n = auecOf(amount);
        setAmountError(n === null ? DEBRIEF_COPY.amountWords : null);
        if (n === null) return;
        setSaving(true);
        setError(null);
        try {
            await addOperationCost(operation.id, n, category, description.trim() || undefined);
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
            title="Record cost"
            dirty={amount !== '' || category !== 'fuel' || description !== ''}
            confirmDiscard={discardQuestion}
            consequence="Comes off what this operation splits."
            onSubmit={() => { void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={saving}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={saving} icon={<i className="fa-solid fa-minus" />}>Record cost</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <Field label="Amount" hint="aUEC, a whole number" error={amountError ?? undefined} required>
                    <TextInput type="text" inputMode="numeric" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} className="font-mono tabular-nums" />
                </Field>
                <Field label="What kind of cost" required>
                    <Select value={category} onChange={(e) => setCategory(e.target.value as OperationCostCategory)}>
                        {CATEGORIES.map((c) => <option key={c} value={c}>{COST_WORDS[c].word}</option>)}
                    </Select>
                </Field>
                <Field label="What it was" hint="Optional. Shown on the ledger line">
                    <TextInput type="text" autoComplete="off" maxLength={DESCRIPTION_MAX} value={description} onChange={(e) => setDescription(e.target.value)} />
                </Field>
                {error && <p role="alert" className="flex items-start gap-1.5 text-[12.5px] text-risk"><i className="fa-solid fa-circle-exclamation mt-[3px] text-[11px]" aria-hidden="true" />{error}</p>}
            </div>
        </Modal>
    );
};

export default AddCostModal;
