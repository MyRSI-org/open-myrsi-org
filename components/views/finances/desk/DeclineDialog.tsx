import React, { useState } from 'react';
import { ActionButton, Modal } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import Field, { TextArea } from '../../../shared/ui/surface/Field';
import { formatAuec } from '../../../../lib/money';
import { LEDGER_NOTE_MAX } from '../../../../lib/ledger';

/**
 * The reason a desk verdict carries; Not there on a deposit, Decline on a withdrawal or a payout, Write off on money
 * awaiting payment. The caller keys it by the entry, so a dialog moved to another row starts empty. The reason is
 * refused past its bound on the server, so the field stops there too.
 */
export default function DeclineDialog({ title, subtitle, amount, placeholder, action, required = false, onClose, onSubmit }: {
    title: string;
    /** "Payout · Ander Kraus" */
    subtitle: string;
    amount: number;
    placeholder: string;
    /** The button's word (Not there, Decline, Write off). */
    action: string;
    /** A write-off needs a reason; a decline may go without one. */
    required?: boolean;
    onClose: () => void;
    onSubmit: (reason: string) => Promise<boolean>;
}) {
    const discardQuestion = useDiscardQuestion();
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const missing = required && !reason.trim();
    const submit = async () => {
        if (busy || missing) return;
        setBusy(true);
        try {
            if (await onSubmit(reason.trim())) onClose();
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
            title={title}
            consequence={`${subtitle} · ${formatAuec(amount) ?? ''} aUEC`}
            dirty={reason !== ''}
            confirmDiscard={discardQuestion}
            onSubmit={() => { void submit(); }}
            data-testid="desk-decline"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy}>Cancel</ActionButton>
                    <ActionButton type="submit" variant="danger" loading={busy} disabled={missing}>{action}</ActionButton>
                </>
            )}
        >
            <Field label="Reason">
                <TextArea
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    rows={3}
                    maxLength={LEDGER_NOTE_MAX}
                    placeholder={placeholder}
                />
            </Field>
        </Modal>
    );
}
