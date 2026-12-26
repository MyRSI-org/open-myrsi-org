import React, { useState, useCallback, useMemo } from 'react';
import { ServiceType, UrgencyLevel, ThreatLevel } from '../../types';
import { useRequests } from '../../contexts/RequestsContext';
import { useNotification } from '../../contexts/NotificationContext';
import { readFiledRequest, FILED_UNREAD_TITLE, FILED_UNREAD_WORDS } from './readFiledRequest';
import { useConfig } from '../../contexts/ConfigContext';
import LocationInput from '../ui/LocationInput';
import { useNavActions } from '../../contexts/useNavActions';
import { ActionButton, Field, Modal, Select, TextArea, TextInput, refusalWords } from '../shared/ui';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';
import { REQUEST_PARTY_HANDLES_MAX, REQUEST_PARTY_INFO_MAX, partyHandleOf } from '../../lib/requestParty';
import { normaliseHandleInput } from '../../lib/rsiHandle';

interface CreateAdHocRequestModalProps {
    isOpen: boolean;
    onClose: () => void;
}

const CreateAdHocRequestModal: React.FC<CreateAdHocRequestModalProps> = ({ isOpen, onClose }) => {
    const { createAdHocRequest } = useRequests();
    const { serviceTypes } = useConfig();
    const { viewRequestDetails, setActiveView } = useNavActions();
    const { addToast } = useNotification();

    const activeServiceTypes = useMemo(() => serviceTypes.filter(t => t.isActive), [serviceTypes]);
    const [serviceType, setServiceType] = useState<ServiceType>(activeServiceTypes.length > 0 ? activeServiceTypes[0].name : 'Security');

    const [location, setLocation] = useState('');
    const [description, setDescription] = useState('');
    const [threatLevel, setThreatLevel] = useState<ThreatLevel>(ThreatLevel.None);
    const [urgency, setUrgency] = useState<UrgencyLevel>(UrgencyLevel.Medium);
    const [rsiHandle, setRsiHandle] = useState('');
    const [partyInfo, setPartyInfo] = useState('');
    const [partyHandles, setPartyHandles] = useState<string[]>([]);
    const [currentHandle, setCurrentHandle] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const confirmDiscard = useDiscardQuestion();
    const [handleError, setHandleError] = useState<string | null>(null);

    const handleAddHandle = (e: React.SyntheticEvent) => {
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
        if (rsiHandle.includes(',') || rsiHandle.trim().split(/\s+/).length > 1) {
            setHandleError('One handle only. Add the others under Additional party members.');
            return;
        }

        if (description.trim() && location.trim() && rsiHandle.trim()) {
            setIsLoading(true);
            setRefusal(null);
            try {
                const newId = await createAdHocRequest({
                    serviceType,
                    location,
                    description,
                    urgency,
                    threatLevel,
                    partyInfo: partyInfo.trim() || undefined,
                    unregisteredClientRsiHandle: rsiHandle.trim(),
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
                console.error("Failed to create ad-hoc request:", err);
                setRefusal(refusalWords(err, 'Could not log the request. Try again.'));
            } finally {
                setIsLoading(false);
            }
        }
    }, [createAdHocRequest, serviceType, location, description, urgency, threatLevel, rsiHandle, partyInfo, partyHandles, onClose, viewRequestDetails, setActiveView, addToast]);

    // Esc, the backdrop and the X ask before dropping what was typed.
    const dirty = rsiHandle !== '' || location !== '' || description !== '' || partyInfo !== '' || partyHandles.length > 0 || currentHandle !== '';

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            busy={isLoading}
            dirty={dirty}
            confirmDiscard={confirmDiscard}
            refusal={refusal}
            eyebrow="Manual entry"
            title="Log an ad hoc request"
            onSubmit={() => { void handleSubmit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={isLoading}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={isLoading} disabled={isLoading}>Log request</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <Field label="Primary client handle" hint="One handle only." error={handleError ?? undefined} required>
                        <TextInput
                            type="text"
                            value={rsiHandle}
                            onChange={(e) => { setRsiHandle(e.target.value); setHandleError(null); }}
                            placeholder="e.g. SquadLeader_1"
                            autoComplete="off"
                            disabled={isLoading}
                        />
                    </Field>
                    <Field label="Service type">
                        <Select value={serviceType} onChange={(e) => setServiceType(e.target.value)} disabled={isLoading}>
                            {activeServiceTypes.map(t => (
                                <option key={t.id} value={t.name}>{t.name}</option>
                            ))}
                        </Select>
                    </Field>
                </div>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <Field label="Urgency">
                        <Select value={urgency} onChange={(e) => setUrgency(e.target.value as UrgencyLevel)} disabled={isLoading}>
                            {Object.values(UrgencyLevel).map(level => (
                                <option key={level} value={level}>{level}</option>
                            ))}
                        </Select>
                    </Field>
                    <Field label="Threat level">
                        <Select value={threatLevel} onChange={(e) => setThreatLevel(e.target.value as ThreatLevel)} disabled={isLoading}>
                            {Object.values(ThreatLevel).map(level => (
                                <option key={level} value={level}>{level}</option>
                            ))}
                        </Select>
                    </Field>
                </div>
                <Field label="Location" required>
                    <LocationInput value={location} onChange={setLocation} disabled={isLoading} />
                </Field>

                {/* Party members */}
                <section className="flex flex-col gap-3 rounded-lg border border-line bg-well/40 p-4" aria-labelledby="adhoc-party">
                    <h3 id="adhoc-party" className="font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-accent">Additional party members</h3>
                    <div className="flex gap-2">
                        <TextInput
                            type="text"
                            value={currentHandle}
                            onChange={(e) => setCurrentHandle(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') handleAddHandle(e); }}
                            placeholder="RSI handle (e.g. Wingman_Bob)"
                            aria-label="Party member's RSI handle"
                            autoComplete="off"
                            disabled={isLoading}
                        />
                        <ActionButton variant="ghost" onClick={handleAddHandle} disabled={!partyHandleOf(normaliseHandleInput(currentHandle)) || partyHandles.length >= REQUEST_PARTY_HANDLES_MAX || isLoading} aria-label="Add party member" icon={<i className="fa-solid fa-plus" aria-hidden="true" />} />
                    </div>

                    <ul className="flex flex-wrap gap-2" aria-label="Party members">
                        {partyHandles.map(handle => (
                            <li key={handle} className="flex items-center rounded-md border border-line bg-well px-2 py-1 text-[12px] text-ink-2">
                                {handle}
                                <button
                                    type="button"
                                    onClick={() => handleRemoveHandle(handle)}
                                    aria-label={`Remove ${handle}`}
                                    className="ml-2 text-dim hover:text-risk"
                                >
                                    <i className="fa-solid fa-xmark" aria-hidden="true" />
                                </button>
                            </li>
                        ))}
                        {partyHandles.length === 0 && <li className="text-[12px] text-mute">No additional members added.</li>}
                    </ul>

                    <TextInput
                        type="text"
                        value={partyInfo}
                        maxLength={REQUEST_PARTY_INFO_MAX}
                        onChange={(e) => setPartyInfo(e.target.value)}
                        placeholder="Party status or context (e.g. all injured)"
                        aria-label="Party status or context"
                        autoComplete="off"
                        disabled={isLoading}
                    />
                </section>

                <Field label="Description" required>
                    <TextArea
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        rows={3}
                        placeholder="Situation report"
                        className="resize-none"
                        disabled={isLoading}
                    />
                </Field>
            </div>
        </Modal>
    );
};

export default CreateAdHocRequestModal;
