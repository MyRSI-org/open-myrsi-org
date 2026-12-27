import React, { useState } from 'react';
import { ActionButton, Field, Modal, Money, TextArea } from '../../../shared/ui';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import type { LedgerEntry } from '../../../../types';
import { LEDGER_NOTE_MAX } from '../../../../lib/ledger';
import { ledgerEntryTitle, type LedgerSourceContext } from '../../../../lib/ledgerSourceLine';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

/**
 * 1e — Reverse (finance:manage, `ledgerEntryReversible`): a correction row is written beside the entry with the reason,
 * and the original is kept, marked reversed (nothing is deleted). The reason is refused past its bound, never cut: the
 * line under the field says so.
 */
export default function ReverseDialog({ entry, ctx, onClose, onDone }: {
    entry: LedgerEntry;
    ctx: LedgerSourceContext;
    onClose: () => void;
    onDone: () => void;
}) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const trimmed = reason.trim();
    const tooLong = trimmed.length > LEDGER_NOTE_MAX;

    const submit = async () => {
        if (busy) return;
        if (!trimmed) { setError('Reason required.'); return; }
        if (tooLong) return;
        setBusy(true);
        setError(null);
        try {
            await rpcAction('finance:reverse_entry', { entryId: entry.id, reason: trimmed });
            addToast('Reversed', null, '', { variant: 'success', description: 'Correction added to the ledger.' });
            onDone();
        } catch (err) {
            setError(err instanceof Error && err.message ? err.message : 'Not reversed. Try again.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            size="standard"
            tone="warn"
            eyebrow="Reverse"
            title={ledgerEntryTitle(entry, ctx)}
            consequence={<>A correction of <Money amount={-entry.amount} size="inline" sign="signed" unit /> is written beside it.</>}
            dirty={trimmed.length > 0}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" size="sm" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="danger" size="sm" type="submit" loading={busy}>Reverse entry</ActionButton>
                </>
            )}
        >
            <Field
                label="Why"
                required
                hint={`${trimmed.length} / ${LEDGER_NOTE_MAX}`}
                error={tooLong ? `${LEDGER_NOTE_MAX} characters max.` : error ?? undefined}
            >
                <TextArea rows={3} value={reason} onChange={(e) => { setReason(e.target.value); setError(null); }} placeholder="Counted twice after a retry" />
            </Field>
        </Modal>
    );
}
