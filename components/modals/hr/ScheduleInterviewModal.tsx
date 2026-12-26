import React, { useState, useMemo, useEffect } from 'react';
import { useData } from '../../../contexts/DataContext';
import { useHR } from '../../../contexts/HRContext';
import { useAuth } from '../../../contexts/AuthContext';
import { useMembers } from '../../../contexts/MembersContext';

import { HydratedHRApplication } from '../../../types';
import type { InterviewEdit } from '../../../lib/peopleOpsReads';
import { useNotification } from '../../../contexts/NotificationContext';
import { ActionButton, Field, MemberChip, Modal, Segmented, Select, TextInput } from '../../shared/ui';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';

interface ScheduleInterviewModalProps {
    isOpen: boolean;
    onClose: () => void;
    applicant: HydratedHRApplication | null;
    /** Reschedule: the sheet's protocol, lead, panel and slot, read before the dialog opens. */
    editingInterview?: InterviewEdit;
}

const MODES = [
    { value: 'existing', label: 'Existing file' },
    { value: 'adhoc', label: 'Ad hoc entry' },
] as const;

/** The server's own words when it refused, else ours. */
const refusalOf = (err: unknown, fallback: string): string =>
    (err instanceof Error && err.message && !/^Failed to fetch|^RPC action/.test(err.message) ? err.message : fallback);

const idText = (id: number | null | undefined): string => (typeof id === 'number' ? String(id) : '');
/** The saved panel without the lead (the lead is chosen on its own). */
const panelOf = (edit: InterviewEdit | undefined): number[] => (edit ? edit.panelIds.filter((id) => id !== edit.interviewerId) : []);

const ScheduleInterviewModal: React.FC<ScheduleInterviewModalProps> = ({ isOpen, onClose, applicant, editingInterview }) => {
    const { rpcAction, refreshHR } = useData();
    const { hrTemplates, hrApplicants } = useHR();
    const { currentUser } = useAuth();
    const { addToast } = useNotification();

    const isEditMode = !!editingInterview;

    const toDatetimeLocal = (isoStr: string) => {
        const d = new Date(isoStr);
        if (isNaN(d.getTime())) return '';
        const pad = (n: number) => n.toString().padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };

    const discardQuestion = useDiscardQuestion();
    const [mode, setMode] = useState<'existing' | 'adhoc'>('existing');
    const [templateId, setTemplateId] = useState(() => idText(editingInterview?.templateId));
    const [interviewerId, setInterviewerId] = useState(() => idText(editingInterview?.interviewerId));
    const [scheduledAt, setScheduledAt] = useState(() => editingInterview?.scheduledAt ? toDatetimeLocal(editingInterview.scheduledAt) : '');
    const [selectedApplicantId, setSelectedApplicantId] = useState(() => editingInterview ? '' : (applicant ? applicant.id : ''));
    const [adHocHandle, setAdHocHandle] = useState('');
    const [adHocName, setAdHocName] = useState('');
    const [adHocContext, setAdHocContext] = useState('');
    const [panelMemberIds, setPanelMemberIds] = useState<number[]>(() => panelOf(editingInterview));
    const [isLoading, setIsLoading] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);

    // Re-sync the form when the edited entity (or pre-selected applicant) changes while the dialog stays mounted (the
    // registry can swap the props without a remount).
    const entityKey = `${editingInterview?.id ?? ''}|${applicant?.id ?? ''}`;
    const [prevEntityKey, setPrevEntityKey] = useState(entityKey);
    if (entityKey !== prevEntityKey) {
        setPrevEntityKey(entityKey);
        setMode('existing');
        setTemplateId(idText(editingInterview?.templateId));
        setInterviewerId(idText(editingInterview?.interviewerId));
        setScheduledAt(editingInterview?.scheduledAt ? toDatetimeLocal(editingInterview.scheduledAt) : '');
        setSelectedApplicantId(editingInterview ? '' : (applicant ? applicant.id : ''));
        setAdHocHandle('');
        setAdHocName('');
        setAdHocContext('');
        setPanelMemberIds(panelOf(editingInterview));
        setIsLoading(false);
        setRefusal(null);
    }

    // If lead interviewer changes, remove them from panel if present
    const [prevInterviewerId, setPrevInterviewerId] = useState(interviewerId);
    if (interviewerId !== prevInterviewerId) {
        setPrevInterviewerId(interviewerId);
        if (interviewerId) {
            const leadId = parseInt(interviewerId);
            setPanelMemberIds(prev => prev.filter(id => id !== leadId));
        }
    }

    // Server-resolved. The server now answers the eligibility question and returns { id,
    // name } only.
    const [availableInterviewers, setAvailableInterviewers] = useState<Array<{ id: number; name: string; avatarUrl: string }>>([]);
    useEffect(() => {
        if (!isOpen) return;
        let cancelled = false;
        void rpcAction('hr:get_eligible_officers', { scope: 'interviewer' })
            .then((rows: any) => { if (!cancelled) setAvailableInterviewers(Array.isArray(rows) ? rows : []); })
            .catch(() => { if (!cancelled) setAvailableInterviewers([]); });
        return () => { cancelled = true; };
    }, [isOpen, rpcAction]);

    // Everyone this form may need to NAME, which is a wider set than everyone it may
    // OFFER: the eligible list is live, but an interview saved earlier can reference
    // someone who has since lost hr:recruiter/hr:admin. Resolving names purely from
    // the live list would hide their chip (while their id stays in panelMemberIds and
    // is re-submitted on save), and the chip's remove control is the only way to remove
    // them, so hiding it makes them unremovable. The sheet carries ids only, so the
    // roster names the saved lead and panel; the live list wins on conflict.
    const { members } = useMembers();
    const knownPeople = useMemo(() => {
        const byId = new Map<number, { id: number; name: string; avatarUrl: string }>();
        const remember = (u?: { id: number; name: string; avatarUrl?: string | null } | null) => {
            if (u && typeof u.id === 'number') byId.set(u.id, { id: u.id, name: u.name, avatarUrl: u.avatarUrl ?? '' });
        };
        const saved = new Set([...(editingInterview?.panelIds ?? []), ...(editingInterview?.interviewerId ? [editingInterview.interviewerId] : [])]);
        if (saved.size > 0) members.filter((m) => saved.has(m.id)).forEach(remember);
        availableInterviewers.forEach(remember);
        return byId;
    }, [availableInterviewers, editingInterview, members]);

    // Lead options always include the CURRENT selection, even if it is not (or not
    // yet) in the eligible list. Without this the select renders blank for the round
    // trip before the RPC lands, and because it is `required` with selectedIndex -1,
    // a submit in that window is blocked by native validation despite interviewerId
    // holding a perfectly valid id.
    const leadOptions = useMemo(() => {
        const opts = [...availableInterviewers];
        const currentId = interviewerId ? parseInt(interviewerId) : NaN;
        if (Number.isFinite(currentId) && !opts.some(o => o.id === currentId)) {
            const known = knownPeople.get(currentId);
            opts.unshift({ id: currentId, name: known?.name ?? 'Currently assigned', avatarUrl: known?.avatarUrl ?? '' });
        }
        return opts;
    }, [availableInterviewers, interviewerId, knownPeople]);

    // Panel member options: eligible interviewers excluding the selected lead
    const availablePanelMembers = useMemo(() => {
        const leadId = interviewerId ? parseInt(interviewerId) : -1;
        return availableInterviewers.filter(m => m.id !== leadId);
    }, [availableInterviewers, interviewerId]);
    const addablePanelMembers = availablePanelMembers.filter(m => !panelMemberIds.includes(m.id));

    const addPanelMember = (id: number) => {
        if (!panelMemberIds.includes(id)) {
            setPanelMemberIds(prev => [...prev, id]);
        }
    };

    const removePanelMember = (id: number) => {
        setPanelMemberIds(prev => prev.filter(mid => mid !== id));
    };

    const handleSubmit = async () => {
        if (isLoading) return;
        setIsLoading(true);
        setRefusal(null);

        try {
            if (isEditMode) {
                if (!templateId || !interviewerId || !scheduledAt) {
                    setRefusal('Choose the protocol, the lead and the time.');
                    return;
                }

                await rpcAction('hr:update_interview', {
                    interviewId: editingInterview!.id,
                    updates: {
                        templateId: parseInt(templateId),
                        interviewerId: parseInt(interviewerId),
                        scheduledAt: new Date(scheduledAt).toISOString(),
                        panelMemberIds
                    }
                });
                await refreshHR();
                // A toast is for after the close: the dialog's backdrop holds the stack while it is open.
                onClose();
                addToast('Interview updated', <i className="fa-solid fa-check"></i>, 'bg-ok/10 text-ok border-ok/50', { description: 'Interview details saved.' });
                return;
            }

            // Create mode
            let targetAppId = applicant ? applicant.id : selectedApplicantId;

            if (!applicant && mode === 'adhoc') {
                if (!adHocHandle.trim()) {
                    setRefusal('An ad hoc interview needs the RSI handle.');
                    return;
                }

                const newApp = await rpcAction('hr:create_application', {
                    name: adHocName.trim() || adHocHandle.trim(),
                    rsiHandle: adHocHandle.trim(),
                    referral: adHocContext.trim() || 'Ad-hoc Interview',
                    notes: 'Automatically created for ad-hoc interview scheduling.',
                    userId: currentUser?.id
                });

                targetAppId = newApp.id;
            }

            if (!templateId || !interviewerId || !scheduledAt || !targetAppId) {
                setRefusal('Choose the subject, the protocol, the lead and the time.');
                return;
            }

            await rpcAction('hr:create_interview', {
                applicationId: targetAppId,
                templateId: parseInt(templateId),
                interviewerId: parseInt(interviewerId),
                scheduledAt: new Date(scheduledAt).toISOString(),
                panelMemberIds
            });
            await refreshHR();
            onClose();
        } catch (err) {
            console.error('Failed to schedule interview:', err);
            setRefusal(refusalOf(err, "Couldn't save the interview. Try again."));
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            eyebrow={isEditMode ? 'Reschedule or reassign' : 'Protocol assignment'}
            title={isEditMode ? 'Edit interview' : 'Schedule interview'}
            dirty={mode !== 'existing' || templateId !== idText(editingInterview?.templateId) || interviewerId !== idText(editingInterview?.interviewerId)
                || scheduledAt !== (editingInterview?.scheduledAt ? toDatetimeLocal(editingInterview.scheduledAt) : '')
                || selectedApplicantId !== (editingInterview ? '' : (applicant ? applicant.id : '')) || adHocHandle !== '' || adHocName !== '' || adHocContext !== ''
                || panelMemberIds.join() !== panelOf(editingInterview).join()}
            confirmDiscard={discardQuestion}
            data-capture-view="classified"
            refusal={refusal}
            onSubmit={() => { void handleSubmit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={isLoading}>Cancel</ActionButton>
                    <ActionButton type="submit" variant="primary" loading={isLoading} disabled={isLoading}>
                        {isEditMode ? 'Save changes' : 'Confirm schedule'}
                    </ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-5">
                {/* Edit mode: the subject, read only */}
                {isEditMode && editingInterview && (
                    <div className="bg-well rounded-lg p-3 border border-line">
                        <p className="font-mono text-[10.5px] tracking-[0.14em] uppercase text-accent mb-1">Subject</p>
                        <p className="text-ink font-semibold text-sm">{editingInterview.candidateName || 'Unnamed candidate'}</p>
                    </div>
                )}

                {/* With no pre-selected applicant and not editing, an existing file or an ad hoc entry */}
                {!applicant && !isEditMode && (
                    <Segmented label="Subject from" options={MODES} value={mode} onChange={(v) => setMode(v === 'adhoc' ? 'adhoc' : 'existing')} className="self-start" />
                )}

                {!applicant && !isEditMode && mode === 'existing' && (
                    <Field label="Subject or candidate" required>
                        <Select value={selectedApplicantId} onChange={(e) => setSelectedApplicantId(e.target.value)} disabled={isLoading}>
                            <option value="">Select a subject</option>
                            {hrApplicants.filter(a => a.status !== 'Hired' && a.status !== 'Rejected').map(a => (
                                <option key={a.id} value={a.id}>{a.applicantName} ({a.rsiHandle})</option>
                            ))}
                        </Select>
                    </Field>
                )}

                {!applicant && !isEditMode && mode === 'adhoc' && (
                    <div className="flex flex-col gap-4 bg-accent-soft/50 p-4 rounded-lg border border-accent-line">
                        <Field label="RSI handle" required>
                            <TextInput value={adHocHandle} onChange={(e) => setAdHocHandle(e.target.value)} placeholder="StarCitizen123" disabled={isLoading} />
                        </Field>
                        <Field label="Subject name">
                            <TextInput value={adHocName} onChange={(e) => setAdHocName(e.target.value)} placeholder="Discord name or alias" disabled={isLoading} />
                        </Field>
                        <Field label="Context or file type" hint="A case file is made for this interview.">
                            <TextInput value={adHocContext} onChange={(e) => setAdHocContext(e.target.value)} maxLength={200} placeholder="Recruitment, investigation" disabled={isLoading} />
                        </Field>
                    </div>
                )}

                <Field label="Protocol" required>
                    <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)} disabled={isLoading}>
                        <option value="">Select a protocol</option>
                        {hrTemplates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </Select>
                </Field>

                <Field label="Lead interviewer" required>
                    <Select value={interviewerId} onChange={(e) => setInterviewerId(e.target.value)} disabled={isLoading}>
                        <option value="">Select the lead</option>
                        {leadOptions.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                    </Select>
                </Field>

                <div className="flex flex-col gap-2">
                    {/* Resolved from knownPeople, not the live eligible list: a saved panel member who has since lost the
                        permission must still render, or they cannot be removed. Never silently invisible-but-submitted. */}
                    {/* Headed in its own right: with nobody left to add, the select (the only other label) is gone. */}
                    {panelMemberIds.length > 0 && (
                        <Field label="Panel" control={false}>
                            <ul className="flex flex-wrap gap-2" aria-label="Panel">
                                {panelMemberIds.map(id => {
                                    const member = knownPeople.get(id) ?? { id, name: 'Unavailable', avatarUrl: '' };
                                    return (
                                        <li key={id} className="inline-flex items-center gap-1.5 bg-accent-soft border border-accent-line pl-1 pr-2 py-0.5 rounded-full">
                                            <MemberChip userId={id} person={{ id, name: member.name, avatarUrl: member.avatarUrl || null }} density="inline" link="none" shift={null} />
                                            <button
                                                type="button"
                                                onClick={() => removePanelMember(id)}
                                                className="text-accent hover:text-ink transition-colors"
                                                disabled={isLoading}
                                                aria-label={`Remove ${member.name} from the panel`}
                                            >
                                                <i className="fa-solid fa-xmark text-[10px]" aria-hidden="true"></i>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        </Field>
                    )}
                    {addablePanelMembers.length > 0 && (
                        <Field label="Add to the panel" hint="Panel members can view and take part in this interview.">
                            <Select
                                value=""
                                onChange={(e) => {
                                    const id = parseInt(e.target.value);
                                    if (id) addPanelMember(id);
                                }}
                                disabled={isLoading}
                            >
                                <option value="">Add a panel member</option>
                                {addablePanelMembers.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                            </Select>
                        </Field>
                    )}
                </div>

                <Field label="Date and time" required>
                    <TextInput type="datetime-local" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} disabled={isLoading} />
                </Field>

            </div>
        </Modal>
    );
};

export default ScheduleInterviewModal;
