import React, { useState, useMemo } from 'react';
import { useNow } from '../shared/ui/surface/useNow';
import { DutyShiftState, DutyShiftWire, HydratedServiceRequest, UrgencyLevel, User } from '../../types';
import { useRequests } from '../../contexts/RequestsContext';
import { useMembers } from '../../contexts/MembersContext';
import { wireShiftState } from '../../lib/duty';
import { Modal, ActionButton, Field, Select, TextArea, LEASE_TICK_MS, refusalWords } from '../shared/ui';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';

interface TriageRequestModalProps {
    isOpen: boolean;
    onClose: () => void;
    request: HydratedServiceRequest;
}

const EYEBROW = 'Service request';

// Available before tasked: the immediate-assignment list is "who can take this now",
// and a member already on a job is offered second, never first.
const STATE_ORDER: Record<DutyShiftState, number> = { available: 0, tasked: 1, lapsed: 2 };

/**
 * Triage: set the urgency, and either put it on the board or hand it straight to a live
 * crew. Refuse is a stand-down and needs the reason — the notes line doubles as it, as
 * before. The primary follows the assignment select: no lead chosen ⇒ "Triage to board"; a
 * lead chosen ⇒ "Assign lead". Enter in a field submits whichever is showing.
 */
const TriageRequestModal: React.FC<TriageRequestModalProps> = ({ isOpen, onClose, request }) => {
    const discardQuestion = useDiscardQuestion();
    const { triageRequest, adminAcceptAndAssignRequest, refuseRequest } = useRequests();
    const { members, shiftFor } = useMembers();
    const [refusal, setRefusal] = useState<string | null>(null);
    const [notes, setNotes] = useState('');
    const [leadResponderId, setLeadResponderId] = useState('');
    const [urgency, setUrgency] = useState<UrgencyLevel>(request.urgency);
    const [loadingAction, setLoadingAction] = useState<string | null>(null);
    // The clock the list is read at (react-hooks/purity: never Date.now() in render). The
    // kit's own lease tick, so this list and the header's Lease never disagree by more than
    // 30 s — a shift that ran out while the modal sat open leaves the list on the next tick.
    const now = useNow(LEASE_TICK_MS);

    // Only a LIVE shift is assignable here. A lapsed row is on the board so Dispatch
    // can see the clock ended it, but that member is not on duty (it never assumes
    // one). The word is read at THIS clock. The shift carries the capability the
    // member declared, which is what a dispatcher is actually choosing between.
    const onDutyMembers = useMemo(() => {
        const live: Array<{ member: User; shift: DutyShiftWire; state: DutyShiftState }> = [];
        for (const member of members) {
            const shift = shiftFor(member.id);
            if (!shift) continue;
            const state = wireShiftState(shift, now);
            if (state !== 'lapsed') live.push({ member, shift, state });
        }
        return live.sort((a, b) => (STATE_ORDER[a.state] - STATE_ORDER[b.state]) || a.member.name.localeCompare(b.member.name));
    }, [members, shiftFor, now]);

    const busy = loadingAction !== null;
    const dirty = notes !== '' || leadResponderId !== '' || urgency !== request.urgency;

    const handleTriage = async () => {
        setLoadingAction('triage');
        setRefusal(null);
        try {
            await triageRequest(request.id, notes, urgency);
            onClose();
        } catch (err) {
            setRefusal(refusalWords(err, 'Triage did not go through. Try again.'));
        } finally {
            setLoadingAction(null);
        }
    };

    const handleAcceptAndAssign = async () => {
        if (!leadResponderId) return;
        setLoadingAction('accept');
        setRefusal(null);
        try {
            await adminAcceptAndAssignRequest(request.id, parseInt(leadResponderId), notes, urgency);
            onClose();
        } catch (err) {
            setRefusal(refusalWords(err, 'The lead was not assigned. Try again.'));
        } finally {
            setLoadingAction(null);
        }
    };

    const handleRefuse = async () => {
        if (!notes.trim()) return;
        setLoadingAction('refuse');
        setRefusal(null);
        try {
            await refuseRequest(request.id, notes);
            onClose();
        } catch (err) {
            setRefusal(refusalWords(err, 'The request was not refused. Try again.'));
        } finally {
            setLoadingAction(null);
        }
    };

    const handleSubmit = () => {
        if (busy) return;
        void (leadResponderId ? handleAcceptAndAssign() : handleTriage());
    };

    const shortId = request.id.split('-')[1] ?? request.id;

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            eyebrow={EYEBROW}
            title="Triage"
            consequence={`REF-${shortId} · ${request.serviceType}. Sets the urgency and who picks it up.`}
            dirty={dirty}
            confirmDiscard={discardQuestion}
            onSubmit={handleSubmit}
            busy={busy}
            refusal={refusal}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy}>Cancel</ActionButton>
                    <ActionButton variant="danger" onClick={() => { void handleRefuse(); }} loading={loadingAction === 'refuse'} disabled={!notes.trim() || (busy && loadingAction !== 'refuse')}>Refuse</ActionButton>
                    {!leadResponderId ? (
                        <ActionButton type="submit" loading={loadingAction === 'triage'} disabled={busy && loadingAction !== 'triage'}>Triage to board</ActionButton>
                    ) : (
                        <ActionButton type="submit" loading={loadingAction === 'accept'} disabled={busy && loadingAction !== 'accept'}>Assign lead</ActionButton>
                    )}
                </>
            )}
        >
            <div className="space-y-5">
                <Field label="Urgency">
                    <Select value={urgency} onChange={(e) => setUrgency(e.target.value as UrgencyLevel)} disabled={busy}>
                        {Object.values(UrgencyLevel).map(level => <option key={level} value={level}>{level}</option>)}
                    </Select>
                </Field>
                <Field label="Immediate assignment" hint="Only members on a live shift are offered; leave it for general pickup.">
                    <Select value={leadResponderId} onChange={(e) => setLeadResponderId(e.target.value)} disabled={busy}>
                        <option value="">- Triage for General Pickup -</option>
                        {onDutyMembers.map(({ member, shift }) => (
                            <option key={member.id} value={member.id}>{member.name} · {shift.capability ?? 'On duty'}</option>
                        ))}
                    </Select>
                </Field>
                <Field label="Dispatcher notes / refusal reason" hint="Required for a refusal. The client reads why. Optional otherwise.">
                    <TextArea
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder="Required for refusal. Optional for acceptance."
                        disabled={busy}
                    />
                </Field>
            </div>
        </Modal>
    );
};

export default TriageRequestModal;
