import React, { useRef, useState } from 'react';
import type { HydratedOperation } from '../../../../types';
import { ActionButton, Field, Modal, Reach, TextArea } from '../../../shared/ui';
import { useData } from '../../../../contexts/DataContext';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import { announceDetailChanged } from '../debrief/debriefClient';
import { alertAudience } from './runModel';
import { OPERATION_TEXT_LIMITS } from '../../../../lib/operations/phase';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

/** The server's bound on an alert (lib/operations/phase.ts). */
const LIMIT = OPERATION_TEXT_LIMITS.alert;

/**
 * "Broadcast to the op": one message to everyone on the roster, in the app and by push, logged as a
 * Broadcast line. Its reach is stated before it is sent: the count is the confirmation.
 */
export default function BroadcastDialog({ operation, onClose }: { operation: HydratedOperation; onClose: () => void }) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const fieldRef = useRef<HTMLTextAreaElement>(null);
    const total = alertAudience(operation);
    const send = async () => {
        const message = text.trim();
        if (!message) { setError('Enter a message.'); fieldRef.current?.focus(); return; }
        setBusy(true);
        setError(null);
        try {
            await rpcAction('operation:broadcast_alert', { operationId: operation.id, message });
            announceDetailChanged(operation.id);
            onClose();
        } catch (e) {
            setError(opRefusalOf(e).message);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            onClose={onClose}
            eyebrow={operation.name}
            title="Broadcast"
            consequence="Sent to the full roster in the app and by push."
            initialFocusRef={fieldRef}
            dirty={text.trim().length > 0}
            confirmDiscard={discardQuestion}
            footer={<ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>}
        >
            <div className="flex flex-col gap-4">
                <Field label="Message" error={error} hint={`${text.length} of ${LIMIT}`}>
                    <TextArea ref={fieldRef} value={text} onChange={(e) => { setText(e.target.value); setError(null); }} maxLength={LIMIT} rows={3} />
                </Field>
                <Reach
                    total={total}
                    audience="Roster, excluding declined"
                    channels={[{ key: 'app', label: 'In-app', count: total }]}
                    unreachable={{ count: 0 }}
                    note="On a restricted operation, push notifications hide the text."
                    send={{ label: `Send to ${total}`, onSend: () => { void send(); }, disabled: text.trim().length === 0 }}
                    busy={busy}
                />
            </div>
        </Modal>
    );
}
