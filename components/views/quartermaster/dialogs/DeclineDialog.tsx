import React, { useState } from 'react';
import { ActionButton, Banner, Modal } from '../../../shared/ui';
import Field, { TextArea } from '../../../shared/ui/surface/Field';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import type { QmIssuance } from '../../../../types';
import { issuanceItem, quantityItem } from '../../logistics/logisticsModel';
import { DECLINE_REASON_MAX, declineProblem } from '../qmModel';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

/**
 * Decline a kit request (`qm:decline_issuance`, qm:manage): the reason is required and the member reads it, on their
 * record and in the notice that tells them. ASK WHY opens this with a reason filled in, which the quartermaster can
 * change. `applied:false` means someone decided first: said so, never as a success.
 */
export default function DeclineDialog({ issuance, preset = '', onClose, onDone }: {
    issuance: QmIssuance;
    preset?: string;
    onClose: () => void;
    onDone: () => void;
}) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [reason, setReason] = useState(preset);
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const problem = declineProblem(reason);
    const who = issuance.issuedTo?.name ?? 'The member';
    const what = quantityItem(issuance.quantity, issuanceItem(issuance));

    const submit = async () => {
        setBusy(true);
        setError(null);
        try {
            const res = await rpcAction('qm:decline_issuance', { issuanceId: issuance.id, reason: reason.trim() }) as { applied?: boolean } | null;
            if (res && res.applied === false) addToast('Already decided', null, '', { variant: 'info', description: `${who} · ${what}` });
            else addToast('Request declined', null, '', { variant: 'success', description: `${who} · ${what}` });
            onDone();
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'The request was not declined.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            size="confirm"
            title="Decline this request"
            eyebrow={`${who} · ${what}`}
            consequence={`${who} reads the reason.`}
            dirty={reason.trim() !== preset.trim()}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => {
                e.preventDefault();
                setTried(true);
                if (!problem) void submit();
            }}
            data-testid="decline-dialog"
            footer={(
                <div className="flex w-full flex-wrap items-center justify-end gap-2">
                    <ActionButton variant="ghost" size="sm" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="danger" size="sm" type="submit" loading={busy}>Decline</ActionButton>
                </div>
            )}
        >
            <div className="flex flex-col gap-4">
                {error && <Banner tone="risk" variant="boxed" title="Not declined" role="alert">{error}</Banner>}
                <Field label="Reason" required error={tried && problem ? problem : undefined} hint={`${reason.trim().length} of ${DECLINE_REASON_MAX}`}>
                    <TextArea rows={3} maxLength={DECLINE_REASON_MAX + 50} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="decline-reason" autoFocus />
                </Field>
            </div>
        </Modal>
    );
}
