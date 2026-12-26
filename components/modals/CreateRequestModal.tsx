import React, { useState, useCallback, useMemo } from 'react';
import { refusalWords } from '../shared/ui/surface/refusalWords';
import { ServiceType, UrgencyLevel, ThreatLevel } from '../../types';
import type { DutyMode } from '../../types';
import { useAuth } from '../../contexts/AuthContext';
import { useRequests } from '../../contexts/RequestsContext';
import { useData } from '../../contexts/DataContext';
import { useMembers } from '../../contexts/MembersContext';
import { useConfig } from '../../contexts/ConfigContext';
import { useNavActions } from '../../contexts/useNavActions';
import { useNotification } from '../../contexts/NotificationContext';
import { readFiledRequest, FILED_UNREAD_TITLE, FILED_UNREAD_WORDS } from './readFiledRequest';
import { useIsClient } from '../../hooks/useIsClient';

import LocationInput from '../ui/LocationInput';
import { Banner, Modal, ActionButton, Field, Select, TextInput, TextArea } from '../shared/ui';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';
import { ACTIVE_REQUEST_STATUSES } from '../../lib/requestStates';
import { REQUEST_PARTY_HANDLES_MAX, REQUEST_PARTY_INFO_MAX, partyHandleOf } from '../../lib/requestParty';
import { normaliseHandleInput } from '../../lib/rsiHandle';
import { REQUEST_LOCK_FLOOR, REQUEST_LOCK_WORDS } from '../../lib/reputation';
import { clientInviteOf } from '../../lib/brandIdentity';

interface CreateRequestModalProps {
    isOpen: boolean;
    onClose: () => void;
}

const EYEBROW = 'Service request';

/**
 * The one reading, said in words above an OPEN form. Nobody on duty is a warning, never a
 * refusal: the request still goes and waits as Submitted. Mode off says the org does not run
 * shifts; mode availability with nobody up says so and that a crew may come on. Both request
 * forms render this so the two copies cannot drift; a viewer with somebody on duty sees
 * nothing. A reading that could not be taken says that, never that nobody is on duty.
 */
export const RequestDutyWarning: React.FC<{ mode: DutyMode | undefined; onDutyCount: number; unread?: boolean; orgName: string }> = ({ mode, onDutyCount, unread = false, orgName }) => {
    if (unread) {
        return (
            <Banner tone="info" title={`Couldn't read who is on duty at ${orgName}.`} data-testid="duty-warning">
                You can still send this. It will wait until a crew picks it up, and it is possible nobody will be able to respond.
            </Banner>
        );
    }
    if (mode === 'off') {
        return (
            <Banner tone="info" title="This org does not run shifts." data-testid="duty-warning">
                You can still send this. It will wait for a member to see it, and it is possible nobody will be able to respond.
            </Banner>
        );
    }
    if (onDutyCount === 0) {
        return (
            <Banner tone="warn" title={`No units are on duty at ${orgName} right now.`} data-testid="duty-warning">
                You can still send this. It will wait until a crew comes on shift, and it is possible nobody will be able to respond. If it is urgent, try another org.
            </Banner>
        );
    }
    return null;
};

/**
 * The client-home door (the server stamps the door). Every field stays, the duty warning
 * stays, the two edge frames stay.
 */
const CreateRequestModal: React.FC<CreateRequestModalProps> = ({ isOpen, onClose }) => {
    const discardQuestion = useDiscardQuestion();
    const { currentUser } = useAuth();
    const { createRequest } = useRequests();
    const { refreshRequests, hydratedServiceRequests } = useData();
    const { onDutyCount, dutyMode, dutyUnknown } = useMembers();
    const { brandingConfig, heroCardConfig, publicPageConfig, serviceTypes } = useConfig();
    // The invite clients see: Clients' different invite, else the one on Branding › Identity.
    const clientInvite = clientInviteOf(heroCardConfig, publicPageConfig);
    const { viewRequestDetails, setActiveView } = useNavActions();
    const { addToast } = useNotification();

    // Only refresh the active-request gate on open. The duty reading (dutyMode /
    // onDutyCount) and service-type/config state this modal reads are already kept
    // fresh over the baseline realtime channel (duty_update / settings_update), so the
    // previous force-refetch of the whole heavy 'main' subset on every open was pure waste.
    React.useEffect(() => {
        if (isOpen) {
            refreshRequests();
        }
    }, [isOpen, refreshRequests]);

    // Default to the first available active service type or fall back to empty string (which will require selection)
    const activeServiceTypes = useMemo(() => serviceTypes.filter(t => t.isActive), [serviceTypes]);
    const [serviceType, setServiceType] = useState<ServiceType>(activeServiceTypes.length > 0 ? activeServiceTypes[0].name : 'Security');

    const [location, setLocation] = useState('');
    const [description, setDescription] = useState('');
    const [threatLevel, setThreatLevel] = useState<ThreatLevel>(ThreatLevel.None);
    const [urgency, setUrgency] = useState<UrgencyLevel>(UrgencyLevel.Medium);
    const [partyInfo, setPartyInfo] = useState('');
    const [partyHandles, setPartyHandles] = useState<string[]>([]);
    const [currentHandle, setCurrentHandle] = useState('');
    const [tosAgreed, setTosAgreed] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const [submissionError, setSubmissionError] = useState<string | null>(null);

    // Server-backed reading, not `members.some(...)`. A Client is no longer sent the roster
    // (api/query.ts projects it to their own row), so deriving this from `members` would always read
    // nobody for the very users the warning is FOR. The v15 block ("Service Unavailable") stood here
    // for Clients; the same audience, a different answer. The Client ROLE ID (useIsClient), never
    // the derived tier: a permission-light member role reads as 'Client' by tier and would be shown
    // the client's warnings and the reputation floor.
    const isClient = useIsClient();
    const dutyUnread = dutyUnknown && dutyMode !== 'off';
    const showDutyWarning = isClient && (dutyMode === 'off' || dutyUnread || onDutyCount === 0);

    // One active request per client (server-enforced too). The active set is the shared
    // module's, so a QUEUED row (Submitted + reason) counts — a client cannot stack
    // requests while nobody is on duty.
    const clientHasActiveRequest = useMemo(() => {
        if (!currentUser || currentUser.role !== 'Client') return false;
        return hydratedServiceRequests.some(r => r.clientId === currentUser.id && ACTIVE_REQUEST_STATUSES.includes(r.status));
    }, [currentUser, hydratedServiceRequests]);

    const handleAddHandle = (e: React.MouseEvent | React.KeyboardEvent) => {
        e.preventDefault();
        // The server's rule (lib/requestParty.ts): an RSI-handle-shaped name, once whatever its case, the party bounded.
        const handle = partyHandleOf(normaliseHandleInput(currentHandle));
        if (!handle || partyHandles.length >= REQUEST_PARTY_HANDLES_MAX) return;
        if (!partyHandles.some((h) => h.toLowerCase() === handle.toLowerCase())) setPartyHandles([...partyHandles, handle]);
        setCurrentHandle('');
    };

    const handleRemoveHandle = (handle: string) => {
        setPartyHandles(partyHandles.filter(h => h !== handle));
    };

    const handleSubmit = useCallback(async () => {
        if (!currentUser) return;
        if (isClient && !tosAgreed) return;

        if (description.trim() && location.trim()) {
            setIsLoading(true);
            try {
                const newId = await createRequest({
                    serviceType, location, description, urgency,
                    threatLevel, partyInfo: partyInfo.trim() || undefined,
                    secondaryClientHandles: partyHandles
                });
                // The detail opens on the row the server holds, read back by id; never one made up here.
                const filed = await readFiledRequest(newId);
                onClose();
                if (filed) viewRequestDetails(filed);
                else {
                    setActiveView('requests');
                    addToast(FILED_UNREAD_TITLE, null, '', { variant: 'success', description: FILED_UNREAD_WORDS });
                }
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err ?? '');
                if (msg.toLowerCase().includes('already have an active') || msg.toLowerCase().includes('action blocked')) {
                    setSubmissionError('You already have an active service request. Please use "Log Ad-Hoc" for additional requests, or wait for your current request to complete.');
                } else {
                    setSubmissionError(refusalWords(err, 'The request could not be sent. Try again.'));
                }
            } finally {
                setIsLoading(false);
            }
        }
    }, [createRequest, serviceType, location, description, urgency, threatLevel, partyInfo, partyHandles, onClose, viewRequestDetails, setActiveView, addToast, currentUser, isClient, tosAgreed]);

    const dirty = location !== '' || description !== '' || partyInfo !== '' || partyHandles.length > 0 || currentHandle !== '';

    // The reputation floor (server-enforced in createServiceRequest; mirrored here so the form is
    // not offered). The word is "reputation", never "standing". Clients only: a member's own request
    // is never floored on reputation, here or on the server. One floor and one sentence with the
    // server's refusal (lib/reputation.ts).
    if (isClient && currentUser && currentUser.reputation !== undefined && currentUser.reputation <= REQUEST_LOCK_FLOOR) {
        return (
            <Modal
                open={isOpen}
                onClose={onClose}
                eyebrow={EYEBROW}
                title="Access restricted"
                tone="danger"
                size="confirm"
                footer={(
                    <>
                        <ActionButton variant="ghost" onClick={onClose}>Close</ActionButton>
                        {clientInvite && (
                            <ActionButton href={clientInvite} target="_blank" icon={<i className="fa-brands fa-discord" />}>Open Discord</ActionButton>
                        )}
                    </>
                )}
            >
                <p className="text-ink-2">
                    {REQUEST_LOCK_WORDS}{' '}
                    Contact <span className="text-ink font-semibold">{brandingConfig.name || 'the org'}</span> command via Discord to have it reviewed.
                </p>
            </Modal>
        );
    }

    // One active request at a time.
    if (isClient && clientHasActiveRequest) {
        return (
            <Modal
                open={isOpen}
                onClose={onClose}
                eyebrow={EYEBROW}
                title="You already have an active request"
                size="confirm"
                footer={<ActionButton onClick={onClose}>Acknowledge</ActionButton>}
            >
                <p className="text-ink-2">
                    Wait for your current request to close before raising a new one.
                </p>
            </Modal>
        );
    }

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            eyebrow={EYEBROW}
            title="Create a service request"
            consequence="The crew reads what you write here, verbatim."
            size="wide"
            dirty={dirty}
            confirmDiscard={discardQuestion}
            onSubmit={() => { void handleSubmit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={isLoading}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={isLoading} disabled={isClient && !tosAgreed}>
                        {showDutyWarning && !dutyUnread ? 'Send anyway' : 'Submit request'}
                    </ActionButton>
                </>
            )}
        >
            <div className="space-y-5">
                {showDutyWarning && (
                    <RequestDutyWarning mode={dutyMode} onDutyCount={onDutyCount} unread={dutyUnread} orgName={brandingConfig.name || 'this org'} />
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                    <Field label="Service type">
                        <Select value={serviceType} onChange={(e) => setServiceType(e.target.value)} disabled={isLoading}>
                            {activeServiceTypes.map(t => (
                                <option key={t.id} value={t.name}>{t.name}</option>
                            ))}
                        </Select>
                    </Field>
                    {!isClient && (
                        <Field label="Urgency">
                            <Select value={urgency} onChange={(e) => setUrgency(e.target.value as UrgencyLevel)} disabled={isLoading}>
                                {Object.values(UrgencyLevel).map(level => <option key={level} value={level}>{level}</option>)}
                            </Select>
                        </Field>
                    )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                    <Field label="Location">
                        <LocationInput value={location} onChange={setLocation} disabled={isLoading} />
                    </Field>
                    <Field label="Threat level">
                        <Select value={threatLevel} onChange={(e) => setThreatLevel(e.target.value as ThreatLevel)} disabled={isLoading}>
                            {Object.values(ThreatLevel).map(level => <option key={level} value={level}>{level}</option>)}
                        </Select>
                    </Field>
                </div>

                {/* Party */}
                <div className="bg-well border border-line rounded-[10px] p-4 space-y-3">
                    <Field label="Additional party members">
                        <div className="flex gap-2">
                            <TextInput
                                type="text"
                                autoComplete="off"
                                value={currentHandle}
                                onChange={(e) => setCurrentHandle(e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Enter') handleAddHandle(e); }}
                                placeholder="RSI Handle (e.g. Maverick)"
                                disabled={isLoading}
                            />
                            <ActionButton variant="ghost" onClick={handleAddHandle} disabled={!partyHandleOf(normaliseHandleInput(currentHandle)) || partyHandles.length >= REQUEST_PARTY_HANDLES_MAX || isLoading} aria-label="Add party member" icon={<i className="fa-solid fa-plus" />} />
                        </div>
                    </Field>

                    {partyHandles.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                            {partyHandles.map(handle => (
                                // Not a Chip: the kit chip uppercases, and a handle is spelled the way the client typed it.
                                <span key={handle} className="inline-flex items-center gap-1.5 bg-panel text-ink-2 border border-line rounded-md px-2 py-1 text-[12px] font-mono">
                                    {handle}
                                    <button type="button" onClick={() => handleRemoveHandle(handle)} aria-label={`Remove ${handle}`} className="text-mute hover:text-risk">
                                        <i className="fa-solid fa-xmark" aria-hidden="true" />
                                    </button>
                                </span>
                            ))}
                        </div>
                    )}
                    <Field label="Party status">
                        <TextInput
                            type="text"
                            autoComplete="off"
                            value={partyInfo}
                            maxLength={REQUEST_PARTY_INFO_MAX}
                            onChange={(e) => setPartyInfo(e.target.value)}
                            placeholder="Party Status / Context (e.g. All injured, 1 ship)"
                            disabled={isLoading}
                        />
                    </Field>
                </div>

                <Field label="Description" required>
                    <TextArea
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        placeholder="Provide detailed briefing..."
                        disabled={isLoading}
                    />
                </Field>

                {isClient && (
                    <label className="flex items-center gap-3 text-ink-2 cursor-pointer">
                        <input
                            type="checkbox"
                            checked={tosAgreed}
                            onChange={(e) => setTosAgreed(e.target.checked)}
                            className="size-4 rounded-sm bg-well border-line accent-accent"
                            disabled={isLoading}
                        />
                        <span className="text-[12.5px]">I agree to the Terms of Service.</span>
                    </label>
                )}

                {submissionError && (
                    <Banner tone="risk" title={submissionError} action={<ActionButton variant="link" onClick={() => setSubmissionError(null)}>Dismiss</ActionButton>} />
                )}
            </div>
        </Modal>
    );
};

export default CreateRequestModal;
