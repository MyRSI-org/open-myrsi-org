import React, { useState } from 'react';
import { ActionButton, Field, Modal, TextArea } from '../../shared/ui';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';
import { GOV_REASON_MAX } from '../../../lib/governmentClock';

export type ReasonMode = 'cancel' | 'void';

const COPY: Readonly<Record<ReasonMode, { title: string; consequence: string; act: string }>> = {
    cancel: { title: 'Cancel election', consequence: 'Members see the reason.', act: 'Cancel election' },
    void: { title: 'Void result', consequence: 'No one is seated. Members see the reason.', act: 'Void result' },
};

interface ElectionReasonModalProps {
    mode: ReasonMode;
    onClose: () => void;
    /** Sends the trimmed reason. Throws with the server's words on a refusal (a stale status, a candidate voiding). */
    onSubmit: (reason: string) => Promise<void>;
}

/**
 * Cancel (Draft, Candidacy, Voting) and Void (Counted) both need a written reason. There is
 * no path that sends an empty one: the field is required, and a whitespace reason is refused
 * here before the server refuses it again.
 */
const ElectionReasonModal: React.FC<ElectionReasonModalProps> = ({ mode, onClose, onSubmit }) => {
    const copy = COPY[mode];
    const discardQuestion = useDiscardQuestion();
    const [reason, setReason] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const submit = async () => {
        const trimmed = reason.trim();
        if (!trimmed) {
            setError('Enter a reason.');
            return;
        }
        setBusy(true);
        try {
            await onSubmit(trimmed);
            onClose();
        } catch (e) {
            setError(e instanceof Error && e.message ? e.message : 'Not saved. Try again.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            tone="danger"
            title={copy.title}
            consequence={copy.consequence}
            dirty={reason !== ''}
            confirmDiscard={discardQuestion}
            onSubmit={() => { void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy}>Back</ActionButton>
                    <ActionButton variant="danger" type="submit" loading={busy}>{copy.act}</ActionButton>
                </>
            )}
        >
            <Field label="Reason" required error={error} hint={`${reason.length} / ${GOV_REASON_MAX}`}>
                <TextArea
                    value={reason}
                    maxLength={GOV_REASON_MAX}
                    onChange={(e) => { setReason(e.target.value); if (error) setError(null); }}
                    disabled={busy}
                />
            </Field>
        </Modal>
    );
};

export default ElectionReasonModal;
