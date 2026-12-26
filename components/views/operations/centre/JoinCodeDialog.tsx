import React, { useRef, useState } from 'react';
import type { HydratedOperation } from '../../../../types';
import { ActionButton, Field, Modal, TextInput } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import apiService from '../../../../services/apiService';
import { opRefusalOf } from '../../../../lib/operations/refusal';

export interface JoinCodeDialogProps {
    /** The PIN operation as the viewer has it: the stub (no name, no brief, no roster). */
    operation: HydratedOperation;
    open: boolean;
    onClose: () => void;
}

/**
 * "Classified — code required". The code puts the viewer on the roster (operation:join, no seat);
 * the operation is then read again as the viewer may now see it, and opened. A wrong code is the
 * server's own sentence, under the field.
 */
export default function JoinCodeDialog({ operation, open, onClose }: JoinCodeDialogProps) {
    const { joinOperation } = useOperations();
    const { viewOperationDetails } = useNavActions();
    const discardQuestion = useDiscardQuestion();
    const [code, setCode] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);

    const submit = async () => {
        const typed = code.trim();
        if (!typed) {
            setError('Enter the code.');
            inputRef.current?.focus();
            return;
        }
        setBusy(true);
        setError(null);
        try {
            await joinOperation(operation.id, typed);
        } catch (e) {
            setError(opRefusalOf(e).message);
            setBusy(false);
            inputRef.current?.focus();
            return;
        }
        // On the roster now: the record, as the viewer may read it.
        const row: unknown = await apiService.getOperation(operation.id).catch(() => null);
        setBusy(false);
        const opened = !!row && typeof row === 'object' && (row as { id?: unknown }).id === operation.id
            && (row as { withheld?: unknown }).withheld !== 'code';
        if (!opened) {
            setError("You're on the roster. The operation didn't load. Open it from the board.");
            return;
        }
        onClose();
        viewOperationDetails(row as HydratedOperation);
    };

    return (
        <Modal
            open={open}
            onClose={onClose}
            size="confirm"
            eyebrow="Classified"
            title="Code required"
            dirty={code !== ''}
            confirmDiscard={discardQuestion}
            consequence="Enter the code your commander gave you. It puts you on this operation's roster."
            onSubmit={() => { void submit(); }}
            initialFocusRef={inputRef}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={busy}>Open it</ActionButton>
                </>
            )}
        >
            <Field label="Code" error={error}>
                <TextInput
                    ref={inputRef}
                    data-capture="secret"
                    value={code}
                    onChange={(e) => { setCode(e.target.value); if (error) setError(null); }}
                    autoComplete="off"
                    inputMode="text"
                    spellCheck={false}
                    maxLength={64}
                    className="font-mono tracking-[0.2em]"
                />
            </Field>
        </Modal>
    );
}
