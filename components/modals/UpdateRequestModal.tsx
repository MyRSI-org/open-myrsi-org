import React, { useCallback, useState } from 'react';
import { ServiceRequestStatus, HydratedServiceRequest } from '../../types';
import { useAuth } from '../../contexts/AuthContext';
import { useRequests } from '../../contexts/RequestsContext';
import { Modal, ActionButton, Field, Select, TextInput, TextArea, Segmented, StatusChip, refusalWords } from '../shared/ui';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';
import {
    allowedTransitions, canTransition, needsReason, requestWord,
    COMPLETED_STATUSES, STAND_DOWN_REASON_MAX,
} from '../../lib/requestStates';
import { hasReputation } from '../../lib/reputation';

interface UpdateRequestModalProps {
    isOpen: boolean;
    onClose: () => void;
    request: HydratedServiceRequest;
}

const EYEBROW = 'Service request';

/**
 * The option text for a stored status. `requestWord` folds the three stand-downs into one
 * word and Failed/GameError into another, which is right on a row and wrong in a menu —
 * a dispatcher choosing between Cancelled and Refused needs to see both. The VALUE stays
 * the enum; only the label is spelled out.
 */
const moveLabel = (s: ServiceRequestStatus): string => {
    switch (s) {
        case ServiceRequestStatus.Triaged: return 'Triaged';
        case ServiceRequestStatus.Accepted: return 'Accepted';
        case ServiceRequestStatus.InProgress: return 'En route';
        case ServiceRequestStatus.Success: return 'Completed';
        case ServiceRequestStatus.Failed: return 'Failed';
        case ServiceRequestStatus.GameError: return 'Failed · game error';
        case ServiceRequestStatus.Cancelled: return 'Stood down · cancelled';
        case ServiceRequestStatus.Refused: return 'Stood down · refused';
        case ServiceRequestStatus.Aborted: return 'Stood down · aborted';
        default: return s;
    }
};

const CONDUCT_OPTIONS = [
    { value: '1', label: 'Positive' },
    { value: '0', label: 'Neutral' },
    { value: '-1', label: 'Negative' },
] as const;

/**
 * The manual status move. The menu is `allowedTransitions(current)` and nothing else —
 * the same table the server refuses against, so the modal can never offer a move the
 * server would throw on. A stand-down reveals a REQUIRED reason (the client reads it;
 * "never stand down without a reason, or silently"); a completion reveals the outcome
 * fields and goes through `completeRequest`, which is the only path that carries the
 * conduct nudge to the server — the pre-v16 modal collected it and
 * `request:update_status` dropped it on the floor.
 */
const UpdateRequestModal: React.FC<UpdateRequestModalProps> = ({ isOpen, onClose, request }) => {
    const discardQuestion = useDiscardQuestion();
    const { currentUser } = useAuth();
    const { updateRequestStatus, completeRequest } = useRequests();
    const [refusal, setRefusal] = useState<string | null>(null);
    const [status, setStatus] = useState<ServiceRequestStatus | ''>('');
    const [notes, setNotes] = useState('');
    const [reason, setReason] = useState('');
    const [uecEarned, setUecEarned] = useState(request.uecEarned?.toString() || '');
    const [medigelConsumed, setMedigelConsumed] = useState(request.medigelConsumed?.toString() || '');
    const [repChange, setRepChange] = useState<number>(0);
    const [isLoading, setIsLoading] = useState(false);

    // Re-sync the form when the host hands this mounted modal a different request. The
    // dialog's backdrop stops the list being clicked now, but `selectedRequest` is one slot
    // shared with the detail view; tracked by id so a realtime update to the SAME row does
    // not clobber in-progress edits.
    const [prevRequestId, setPrevRequestId] = useState(request.id);
    if (request.id !== prevRequestId) {
        setPrevRequestId(request.id);
        setStatus('');
        setNotes('');
        setReason('');
        setUecEarned(request.uecEarned?.toString() || '');
        setMedigelConsumed(request.medigelConsumed?.toString() || '');
        setRepChange(0);
        setIsLoading(false);
    }

    const moves = allowedTransitions(request.status);
    const isCompletion = status !== '' && COMPLETED_STATUSES.includes(status);
    // "Client conduct" only on a Client's request: the server sends a client's score only for a
    // filer on the Client role, and ignores the nudge for anyone else or an ad-hoc client.
    const showConduct = isCompletion && hasReputation(request.client?.reputation);
    const isStandDown = status !== '' && needsReason(status);
    const trimmedReason = reason.trim();
    const reasonOk = trimmedReason.length > 0 && trimmedReason.length <= STAND_DOWN_REASON_MAX;
    const legal = status !== '' && canTransition(request.status, status);
    const canSubmit = legal && (!isStandDown || reasonOk) && (!isCompletion || !!currentUser) && !isLoading;
    const dirty = status !== '' || notes !== '' || reason !== '' || repChange !== 0
        || uecEarned !== (request.uecEarned?.toString() || '')
        || medigelConsumed !== (request.medigelConsumed?.toString() || '');

    const handleSubmit = useCallback(async () => {
        // The guard is re-run here, not only on the button: Enter in a field submits the form.
        if (status === '' || !canSubmit) return;
        if (isCompletion && !currentUser) return;
        const note = notes.trim() || undefined;
        setIsLoading(true);
        setRefusal(null);
        try {
            if (isCompletion && currentUser) {
                await completeRequest(request.id, {
                    outcome: status,
                    notes: note,
                    uecEarned: Number(uecEarned) || 0,
                    medigelConsumed: request.serviceType === 'Rescue' ? (Number(medigelConsumed) || 0) : undefined,
                    clientReputationChange: showConduct ? repChange : 0,
                }, currentUser.id);
            } else if (isStandDown) {
                await updateRequestStatus(request.id, status, note, undefined, trimmedReason);
            } else {
                await updateRequestStatus(request.id, status, note);
            }
            onClose();
        } catch (err) {
            setRefusal(refusalWords(err, 'Status was not changed. Try again.'));
            setIsLoading(false);
        }
    }, [canSubmit, status, notes, isCompletion, isStandDown, currentUser, completeRequest, updateRequestStatus, request.id, request.serviceType, uecEarned, medigelConsumed, repChange, showConduct, trimmedReason, onClose]);

    const shortId = request.id.split('-')[1] ?? request.id;
    const primaryLabel = isCompletion ? 'Complete' : isStandDown ? 'Stand down' : 'Update status';

    // A closed request has no moves. Nothing to submit, so no submit — the body says why.
    if (moves.length === 0) {
        return (
            <Modal
                open={isOpen}
                onClose={onClose}
                eyebrow={EYEBROW}
                title="Update status"
                consequence={`REF-${shortId} · ${request.serviceType}`}
                footer={<ActionButton variant="ghost" onClick={onClose}>Close</ActionButton>}
            >
                <div className="flex items-center gap-2">
                    <StatusChip word={requestWord(request)} size="sm" />
                    <span className="text-mute">This request is closed. Nothing moves from here.</span>
                </div>
            </Modal>
        );
    }

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            eyebrow={EYEBROW}
            title="Update status"
            consequence={`REF-${shortId} · ${request.serviceType}`}
            tone={isStandDown ? 'warn' : 'info'}
            dirty={dirty}
            confirmDiscard={discardQuestion}
            onSubmit={() => { void handleSubmit(); }}
            busy={isLoading}
            refusal={refusal}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={isLoading}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={isLoading} disabled={!canSubmit}>{primaryLabel}</ActionButton>
                </>
            )}
        >
            <div className="space-y-5">
                <div className="flex items-center gap-2">
                    <span className="text-mute">Now</span>
                    <StatusChip word={requestWord(request)} size="sm" />
                </div>

                <Field label="Move to" required>
                    <Select
                        value={status}
                        onChange={(e) => setStatus(e.target.value as ServiceRequestStatus | '')}
                        disabled={isLoading}
                    >
                        <option value="">Choose the next stop</option>
                        {moves.map(s => <option key={s} value={s}>{moveLabel(s)}</option>)}
                    </Select>
                </Field>

                {isStandDown && (
                    <Field
                        label="Reason"
                        required
                        hint={`The client reads this. ${Math.max(0, STAND_DOWN_REASON_MAX - reason.length)} characters left.`}
                        error={reason.length > 0 && !reasonOk ? 'A reason is one to five hundred characters.' : undefined}
                    >
                        <TextArea
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            maxLength={STAND_DOWN_REASON_MAX}
                            placeholder="Why the crew is not coming"
                            disabled={isLoading}
                        />
                    </Field>
                )}

                {isCompletion && (
                    <div className="space-y-5 pt-5 border-t border-line-2">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                            <Field label="UEC earned">
                                <TextInput
                                    type="number"
                                    inputMode="numeric"
                                    autoComplete="off"
                                    min="0"
                                    step="1"
                                    value={uecEarned}
                                    onChange={(e) => setUecEarned(e.target.value)}
                                    placeholder="0"
                                    className="font-mono"
                                    disabled={isLoading}
                                />
                            </Field>
                            {request.serviceType === 'Rescue' && (
                                <Field label="Medigel (L)">
                                    <TextInput
                                        type="number"
                                        inputMode="decimal"
                                        autoComplete="off"
                                        min="0"
                                        step="0.1"
                                        value={medigelConsumed}
                                        onChange={(e) => setMedigelConsumed(e.target.value)}
                                        placeholder="0.0"
                                        className="font-mono"
                                        disabled={isLoading}
                                    />
                                </Field>
                            )}
                        </div>
                        {showConduct && (
                            <Field label="Client conduct" control={false} hint="Nudges the client's reputation with this org.">
                                <Segmented
                                    label="Client conduct"
                                    options={CONDUCT_OPTIONS}
                                    value={String(repChange)}
                                    onChange={(v) => setRepChange(Number(v))}
                                />
                            </Field>
                        )}
                    </div>
                )}

                <Field label={isCompletion ? 'After-action notes' : 'Log entry notes'} hint="Goes on the mission log with this move.">
                    <TextArea
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder={isCompletion ? 'Detail the outcome of the mission…' : 'Anything relevant to this move…'}
                        disabled={isLoading}
                    />
                </Field>
            </div>
        </Modal>
    );
};

export default UpdateRequestModal;
