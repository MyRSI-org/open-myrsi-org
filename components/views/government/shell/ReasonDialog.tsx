import React, { useState } from 'react';
import { ActionButton, Field, Modal, TextArea } from '../../../shared/ui';
import { GOV_REASON_MAX } from '../../../../lib/governmentClock';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

/**
 * A Government act that carries a written reason: a veto, a repeal and a revoke, each required (the server refuses an
 * empty one too, and refuses, never cuts, past GOV_REASON_MAX). The reason is checked here before it is sent; a refusal
 * the server gives is said in the dialog in its own words, and the dialog stays open. The field carries no maxlength: a
 * browser would stop typing and cut a paste there, so a long reason is refused in words, never cut.
 */
export interface ReasonDialogProps {
    title: string;
    consequence: string;
    act: string;
    keep?: string;
    required: boolean;
    label?: string;
    /** Above the reason: what else the act takes (the repeal's repealing act). */
    children?: React.ReactNode;
    /** What `children` hold has been picked or typed: Esc, the backdrop and the X ask before dropping it, as for the reason. */
    held?: boolean;
    tone?: 'danger' | 'default';
    onClose: () => void;
    /** Sends the trimmed reason (empty when optional and none given). Throws with the server's words on a refusal. */
    onSubmit: (reason: string) => Promise<void>;
    testId?: string;
}

export default function ReasonDialog({ title, consequence, act, keep = 'Cancel', required, label = 'Reason', children, held = false, tone = 'danger', onClose, onSubmit, testId }: ReasonDialogProps) {
    const discardQuestion = useDiscardQuestion();
    const [reason, setReason] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const submit = async () => {
        const trimmed = reason.trim();
        if (required && !trimmed) {
            setError('Enter a reason.');
            return;
        }
        if (trimmed.length > GOV_REASON_MAX) {
            setError(`The reason can be ${GOV_REASON_MAX} characters at most.`);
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
            onClose={() => { if (!busy) onClose(); }}
            tone={tone === 'danger' ? 'danger' : undefined}
            title={title}
            consequence={consequence}
            dirty={reason !== '' || held}
            confirmDiscard={discardQuestion}
            onSubmit={() => { void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy}>{keep}</ActionButton>
                    <ActionButton variant={tone === 'danger' ? 'danger' : 'primary'} type="submit" loading={busy} data-testid={testId ? `${testId}-submit` : undefined}>{act}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4" data-testid={testId}>
                {children}
                <Field label={required ? label : `${label} (optional)`} required={required} error={error} hint={`${reason.length} / ${GOV_REASON_MAX}`}>
                    <TextArea
                        value={reason}
                        onChange={(e) => { setReason(e.target.value); if (error) setError(null); }}
                        disabled={busy}
                    />
                </Field>
            </div>
        </Modal>
    );
}
