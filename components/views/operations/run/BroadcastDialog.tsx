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
        if (!message) { setError('Write the message first.'); fieldRef.current?.focus(); return; }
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
            title="Broadcast to the op"
            consequence="Everyone on the roster gets it now, in the app and by push."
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
                    audience="Everyone on the roster who hasn’t declined"
                    channels={[{ key: 'app', label: 'In the app', count: total }]}
                    unreachable={{ count: 0 }}
                    note="On a restricted operation the push carries no words: they read it here."
                    send={{ label: `Send to ${total}`, onSend: () => { void send(); }, disabled: text.trim().length === 0 }}
                    busy={busy}
                />
            </div>
        </Modal>
    );
}
