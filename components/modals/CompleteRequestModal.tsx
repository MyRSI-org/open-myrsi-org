import React, { useCallback, useState } from 'react';
import { HydratedServiceRequest, ServiceRequestStatus } from '../../types';
import { useAuth } from '../../contexts/AuthContext';
import { useRequests } from '../../contexts/RequestsContext';
import { Modal, ActionButton, Field, Select, TextInput, TextArea, Segmented, refusalWords } from '../shared/ui';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';
import { COMPLETED_STATUSES, STAND_DOWN_REASON_MAX } from '../../lib/requestStates';
import { hasReputation } from '../../lib/reputation';
import FileReportModal from '../views/intel/file/FileReportModal';
import { useViewGateContext } from '../../hooks/useJumpTo';
import { intelOpen } from '../../lib/moduleNav';

interface CompleteRequestModalProps {
    isOpen: boolean;
    onClose: () => void;
    request: HydratedServiceRequest;
}

const EYEBROW = 'Service request';

/**
 * The outcomes the rail's "Complete" offers: the three completions from the shared module,
 * plus one stand-down — the job was taken and then called off. Cancelled and Refused are
 * not outcomes of a job a crew was on; they belong to Update / Triage. The list is spelled
 * out, not derived, so the order on screen is the order a responder thinks in: it went
 * well, it did not, the game broke, we turned around.
 */
const OUTCOME_OPTIONS: ReadonlyArray<{ value: ServiceRequestStatus; label: string }> = [
    { value: ServiceRequestStatus.Success, label: 'Completed' },
    { value: ServiceRequestStatus.Failed, label: 'Failed' },
    { value: ServiceRequestStatus.GameError, label: 'Failed · game error' },
    { value: ServiceRequestStatus.Aborted, label: 'Stand down (aborted)' },
];

const CONDUCT_OPTIONS = [
    { value: '1', label: 'Positive' },
    { value: '0', label: 'Neutral' },
    { value: '-1', label: 'Negative' },
] as const;

/**
 * The debrief. Every outcome — the three completions AND the one stand-down — goes through
 * `completeRequest` (`request:complete`, the responders' own permission; a Member lead holds
 * it, and never `request:update`). An abort is not a completion with a bad outcome — it is
 * the crew turning around, and the client reads why — so it carries a REQUIRED reason and no
 * payout line; the server refuses an Aborted outcome without one. Routing it through
 * `updateRequestStatus` instead would 403 the crew that most needs to turn around. The
 * intel-report chain is kept: the debrief closes first, then Intelligence's own File a report
 * opens on the client's handle (`intel:file_report`, never a dialog from a dialog), offered
 * only where Intelligence's header offers File report (the module open to them and
 * intel:create), hidden otherwise.
 */
const CompleteRequestModal: React.FC<CompleteRequestModalProps> = ({ isOpen, onClose, request }) => {
    const discardQuestion = useDiscardQuestion();
    const { currentUser, hasPermission } = useAuth();
    const gate = useViewGateContext();
    const { completeRequest } = useRequests();
    const [refusal, setRefusal] = useState<string | null>(null);
    const [notes, setNotes] = useState('');
    const [reason, setReason] = useState('');
    const [uecEarned, setUecEarned] = useState('');
    const [medigelConsumed, setMedigelConsumed] = useState('');
    const [repChange, setRepChange] = useState<number>(0);
    const [outcome, setOutcome] = useState<ServiceRequestStatus>(ServiceRequestStatus.Success);
    const [fileIntelReport, setFileIntelReport] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const [showIntelModal, setShowIntelModal] = useState(false);

    const isCompletion = COMPLETED_STATUSES.includes(outcome);
    // "Client conduct" only on a Client's request: the server sends a client's score only for a
    // filer on the Client role, and ignores the nudge for anyone else or an ad-hoc client.
    const showConduct = isCompletion && hasReputation(request.client?.reputation);
    const isStandDown = outcome === ServiceRequestStatus.Aborted;
    const trimmedReason = reason.trim();
    const reasonOk = trimmedReason.length > 0 && trimmedReason.length <= STAND_DOWN_REASON_MAX;
    const canSubmit = !!currentUser && (!isStandDown || reasonOk) && !isLoading;
    const showIntelOption = intelOpen(gate) && hasPermission('intel:create')
        && (outcome === ServiceRequestStatus.Failed || outcome === ServiceRequestStatus.Aborted || repChange < 0);
    // The tick counts only while its box is shown. Ticked under Failed, then Completed chosen: the box goes, and so does the
    // report it asked for.
    const fileIntel = fileIntelReport && showIntelOption;
    const dirty = notes !== '' || reason !== '' || uecEarned !== '' || medigelConsumed !== '' || repChange !== 0
        || outcome !== ServiceRequestStatus.Success || fileIntel;

    const handleSubmit = useCallback(async () => {
        // Re-checked here, not only on the button: Enter in a field submits the form.
        if (!canSubmit || !currentUser) return;
        setIsLoading(true);
        setRefusal(null);
        try {
            const note = notes.trim() || undefined;
            if (isStandDown) {
                await completeRequest(request.id, { outcome, reason: trimmedReason, notes: note }, currentUser.id);
            } else {
                await completeRequest(request.id, {
                    notes: note,
                    uecEarned: parseInt(uecEarned, 10) || 0,
                    medigelConsumed: Number(medigelConsumed) || 0,
                    clientReputationChange: showConduct ? repChange : 0,
                    outcome,
                }, currentUser.id);
            }

            if (fileIntel) {
                setShowIntelModal(true);
            } else {
                onClose();
            }
        } catch (err) {
            setRefusal(refusalWords(err, 'The request was not closed. Try again.'));
            setIsLoading(false);
        }
    }, [canSubmit, currentUser, notes, isStandDown, request.id, outcome, trimmedReason, completeRequest, uecEarned, medigelConsumed, repChange, showConduct, fileIntel, onClose]);

    const handleIntelClose = () => {
        setShowIntelModal(false);
        onClose();
    };

    const shortId = request.id.split('-')[1] ?? request.id;

    return (
        <>
            <Modal
                open={isOpen && !showIntelModal}
                onClose={onClose}
                eyebrow={EYEBROW}
                title="Complete the request"
                consequence={`REF-${shortId} · ${request.serviceType}. Closes it for good and tells the client.`}
                tone={isStandDown ? 'warn' : 'info'}
                dirty={dirty}
                confirmDiscard={discardQuestion}
                onSubmit={() => { void handleSubmit(); }}
                busy={isLoading}
                refusal={refusal}
                footer={(
                    <>
                        <ActionButton variant="ghost" onClick={onClose} disabled={isLoading}>Cancel</ActionButton>
                        <ActionButton type="submit" loading={isLoading} disabled={!canSubmit}>{isStandDown ? 'Stand down' : 'Complete'}</ActionButton>
                    </>
                )}
            >
                <div className="space-y-5">
                    <Field label="Outcome" required>
                        <Select
                            value={outcome}
                            onChange={(e) => setOutcome(e.target.value as ServiceRequestStatus)}
                            disabled={isLoading}
                        >
                            {OUTCOME_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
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
                                placeholder="Why the crew turned around"
                                disabled={isLoading}
                            />
                        </Field>
                    )}

                    {isCompletion && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                            <Field label="UEC earned">
                                <TextInput
                                    type="number"
                                    inputMode="numeric"
                                    autoComplete="off"
                                    step="1"
                                    min="0"
                                    value={uecEarned}
                                    onChange={(e) => setUecEarned(e.target.value.replace(/[^0-9]/g, ''))}
                                    onKeyDown={(e) => { if (e.key === '.' || e.key === 'e' || e.key === 'E' || e.key === '+' || e.key === '-') e.preventDefault(); }}
                                    placeholder="0"
                                    className="font-mono"
                                    disabled={isLoading}
                                />
                            </Field>
                            <Field label="Medigel (L)">
                                <TextInput
                                    type="number"
                                    inputMode="decimal"
                                    autoComplete="off"
                                    step="0.1"
                                    min="0"
                                    value={medigelConsumed}
                                    onChange={(e) => setMedigelConsumed(e.target.value)}
                                    placeholder="0.0"
                                    className="font-mono"
                                    disabled={isLoading}
                                />
                            </Field>
                        </div>
                    )}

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

                    <Field label="After-action report" hint="Goes on the mission log with the close.">
                        <TextArea
                            value={notes}
                            onChange={(e) => setNotes(e.target.value)}
                            placeholder="The outcome, key events, and any issues…"
                            disabled={isLoading}
                        />
                    </Field>

                    {showIntelOption && (
                        // A checkbox, not a kit Switch: it takes effect with the submit, not the moment it flips.
                        <label className="flex items-start gap-3 pt-4 border-t border-line-2 cursor-pointer">
                            <input
                                type="checkbox"
                                checked={fileIntelReport}
                                onChange={(e) => setFileIntelReport(e.target.checked)}
                                className="mt-0.5 size-4 rounded-sm bg-well border-line accent-risk"
                                disabled={isLoading}
                            />
                            <span className="min-w-0">
                                <span className="block text-[13px] font-semibold text-risk-soft">File an intelligence report</span>
                                <span className="block mt-0.5 text-[12px] text-mute">Flag this client or incident in Intelligence. The report form opens once this closes.</span>
                            </span>
                        </label>
                    )}
                </div>
            </Modal>

            {/* The report form is a second decision, so it opens only after this dialog has closed. */}
            {showIntelModal && (
                <FileReportModal
                    open
                    onClose={handleIntelClose}
                    handle={request.client?.rsiHandle || request.unregisteredClientRsiHandle || ''}
                />
            )}
        </>
    );
};

export default CompleteRequestModal;
