import React, { useState, useCallback } from 'react';
import { JobPosting, JobPostingStatus } from '../../../types';
import { useData } from '../../../contexts/DataContext';
import { useMembers } from '../../../contexts/MembersContext';
import { useHR } from '../../../contexts/HRContext';
import { useAuth } from '../../../contexts/AuthContext';
import { ActionButton, Field, Modal, Select, TextArea, TextInput } from '../../shared/ui';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';

interface CreateJobModalProps {
    isOpen: boolean;
    onClose: () => void;
    job?: JobPosting;
}

const CreateJobModal: React.FC<CreateJobModalProps> = ({ isOpen, onClose, job }) => {
    const { rpcAction } = useData();
    const { units } = useMembers();
    const { hrPositions, setHrJobs } = useHR();
    const { currentUser } = useAuth();
    const discardQuestion = useDiscardQuestion();
    const [title, setTitle] = useState(() => job?.title ?? '');
    const [department, setDepartment] = useState(() => job?.department ?? '');
    const [description, setDescription] = useState(() => job?.description ?? '');
    const [reqInput, setReqInput] = useState('');
    const [requirements, setRequirements] = useState<string[]>(() => job?.requirements ?? []);
    const [positionId, setPositionId] = useState<string>(() => job?.positionId?.toString() || '');
    // The vacancy's own facts (028) the Openings card and the door read; each is sent as the form holds it.
    const [mode, setMode] = useState<'open' | 'nomination'>(() => job?.mode ?? 'open');
    const [seats, setSeats] = useState(() => (job?.seats ? String(job.seats) : ''));
    const [closesOn, setClosesOn] = useState(() => (job?.closesAt ? job.closesAt.slice(0, 10) : ''));
    const [commitment, setCommitment] = useState(() => job?.commitment ?? '');
    const [readerLabel, setReaderLabel] = useState(() => job?.readerLabel ?? '');
    const [isLoading, setIsLoading] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const isEditing = !!job;
    // A legacy vacancy that names no position keeps its text; every other one names a position.
    const positionOptional = isEditing && job?.positionId == null;

    // Re-initialise when the edited job changes while the dialog stays mounted (the registry can swap `job` without a
    // remount); the initialisers above only cover the mount.
    const [prevJobId, setPrevJobId] = useState(job?.id);
    if (job?.id !== prevJobId) {
        setPrevJobId(job?.id);
        setTitle(job?.title ?? '');
        setDepartment(job?.department ?? '');
        setDescription(job?.description ?? '');
        setReqInput('');
        setRequirements(job?.requirements ?? []);
        setPositionId(job?.positionId?.toString() || '');
        setMode(job?.mode ?? 'open');
        setSeats(job?.seats ? String(job.seats) : '');
        setClosesOn(job?.closesAt ? job.closesAt.slice(0, 10) : '');
        setCommitment(job?.commitment ?? '');
        setReaderLabel(job?.readerLabel ?? '');
        setIsLoading(false);
        setRefusal(null);
    }

    const addRequirement = () => {
        if (!reqInput.trim()) return;
        setRequirements([...requirements, reqInput.trim()]);
        setReqInput('');
    };

    // Enter in the requirement field adds it (the form's implicit submission is held back while it holds text).
    const handleAddReq = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' && reqInput.trim()) {
            e.preventDefault();
            addRequirement();
        }
    };

    const removeReq = (index: number) => {
        setRequirements(requirements.filter((_, i) => i !== index));
    };

    const handlePositionChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
        const id = e.target.value;
        setPositionId(id);
        if (id) {
            const pos = hrPositions.find(p => p.id === parseInt(id));
            if (pos) {
                setTitle(pos.name);
                setDepartment(pos.department || 'General Pool');
                if (pos.description && !description) setDescription(pos.description);
            }
        }
    };

    const handleSubmit = useCallback(async () => {
        if (!title.trim() || !department.trim() || isLoading) return;

        setIsLoading(true);
        setRefusal(null);
        const jobData = {
            title: title.trim(),
            department: department.trim(),
            description: description.trim(),
            requirements,
            status: job?.status || JobPostingStatus.Open,
            userId: currentUser?.id,
            positionId: positionId ? parseInt(positionId) : undefined,
            mode,
            seats: seats.trim() ? Number(seats) : null,
            // The end of the chosen day, UTC: "closes 30 Sep" takes applications through the 30th.
            closesAt: closesOn ? `${closesOn}T23:59:59.000Z` : null,
            commitment: commitment.trim() || null,
            readerLabel: readerLabel.trim() || null,
        };

        try {
            if (isEditing && job) {
                await rpcAction('hr:update_job', { ...jobData, id: job.id });
                setHrJobs(prev => prev.map(j => j.id === job.id ? { ...j, ...jobData } : j));
            } else {
                const newJob = await rpcAction('hr:create_job', jobData);
                setHrJobs(prev => [newJob, ...prev]);
            }
            onClose();
        } catch (err) {
            console.error('Failed to save job:', err);
            // The server's own words when it refused (a closing date in the past, seats out of range), else ours; said
            // inside the dialog, which stays open.
            setRefusal(err instanceof Error && err.message && !/^Failed to fetch|^RPC action/.test(err.message) ? err.message : "Couldn't save the vacancy. Try again.");
        } finally {
            setIsLoading(false);
        }
    }, [title, department, description, requirements, positionId, mode, seats, closesOn, commitment, readerLabel, isEditing, job, currentUser, rpcAction, onClose, setHrJobs, isLoading]);

    // Stable, content-derived keys for the requirement chips. Requirements are
    // free-text strings with no id, and the add path does not dedupe, so a key of
    // the bare value could collide; we suffix each value with its occurrence count
    // among preceding equal values to keep keys unique without using the array
    // index as React reconciliation identity.
    const requirementKeys = (() => {
        const seen = new Map<string, number>();
        return requirements.map(req => {
            const n = seen.get(req) ?? 0;
            seen.set(req, n + 1);
            return `${req}#${n}`;
        });
    })();

    const sortedUnits = [...units].sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || a.name.localeCompare(b.name));

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            eyebrow="Recruitment"
            title={isEditing ? 'Edit vacancy' : 'Post a vacancy'}
            dirty={title !== (job?.title ?? '') || department !== (job?.department ?? '') || description !== (job?.description ?? '') || reqInput !== ''
                || requirements.join('\n') !== (job?.requirements ?? []).join('\n') || positionId !== (job?.positionId?.toString() || '') || mode !== (job?.mode ?? 'open')
                || seats !== (job?.seats ? String(job.seats) : '') || closesOn !== (job?.closesAt ? job.closesAt.slice(0, 10) : '') || commitment !== (job?.commitment ?? '')
                || readerLabel !== (job?.readerLabel ?? '')}
            confirmDiscard={discardQuestion}
            refusal={refusal}
            onSubmit={() => { void handleSubmit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={isLoading}>Cancel</ActionButton>
                    <ActionButton type="submit" variant="primary" loading={isLoading} disabled={isLoading}>
                        {isEditing ? 'Save changes' : 'Post vacancy'}
                    </ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-5">
                {/* A new vacancy names a position and inherits its requirements; only a legacy one may have none. */}
                <Field label="Linked role" required={!positionOptional} hint="A role fills in the details and places the member when they are hired.">
                    <Select value={positionId} onChange={handlePositionChange} disabled={isLoading}>
                        <option value="">Select a role</option>
                        {hrPositions.map(p => <option key={p.id} value={p.id}>{p.name} ({p.department || 'General'})</option>)}
                    </Select>
                </Field>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                    <Field label="Job title" required>
                        <TextInput value={title} onChange={(e) => setTitle(e.target.value)} disabled={isLoading} />
                    </Field>
                    <Field label="Unit or department" required>
                        <Select value={department} onChange={(e) => setDepartment(e.target.value)} disabled={isLoading}>
                            <option value="">Select a unit</option>
                            {sortedUnits.map(u => <option key={u.id} value={u.name}>{u.name}</option>)}
                            <option value="General Pool">General Pool</option>
                            {positionId && !units.some(u => u.name === department) && department !== 'General Pool' && (
                                <option value={department}>{department}</option>
                            )}
                        </Select>
                    </Field>
                </div>

                <Field label="Description" required>
                    <TextArea value={description} onChange={(e) => setDescription(e.target.value)} rows={4} className="resize-none" disabled={isLoading} />
                </Field>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
                    <Field label="Taken by">
                        <Select value={mode} onChange={(e) => setMode(e.target.value === 'nomination' ? 'nomination' : 'open')} disabled={isLoading} data-testid="vacancy-mode">
                            <option value="open">Application</option>
                            <option value="nomination">Nomination only</option>
                        </Select>
                    </Field>
                    <Field label="Seats">
                        <TextInput type="number" min={1} max={999} value={seats} onChange={(e) => setSeats(e.target.value)} placeholder="The position's count" disabled={isLoading} data-testid="vacancy-seats" />
                    </Field>
                    <Field label="Closes">
                        <TextInput type="date" value={closesOn} onChange={(e) => setClosesOn(e.target.value)} disabled={isLoading} data-testid="vacancy-closes" />
                    </Field>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                    <Field label="Commitment">
                        <TextInput maxLength={120} value={commitment} onChange={(e) => setCommitment(e.target.value)} placeholder="Two nights a week" disabled={isLoading} data-testid="vacancy-commitment" />
                    </Field>
                    <Field label="Read by" hint="A position, never a name: it shows on the public page.">
                        <TextInput maxLength={60} value={readerLabel} onChange={(e) => setReaderLabel(e.target.value)} placeholder="the recruiting officer" disabled={isLoading} data-testid="vacancy-reader" />
                    </Field>
                </div>

                <div className="flex flex-col gap-3">
                    <div className="flex gap-2 items-end">
                        <Field label="Requirements" className="flex-1">
                            <TextInput value={reqInput} onChange={(e) => setReqInput(e.target.value)} onKeyDown={handleAddReq} placeholder="Type one and press Enter" disabled={isLoading} />
                        </Field>
                        <ActionButton variant="ghost" onClick={addRequirement} disabled={isLoading} icon={<i className="fa-solid fa-plus" aria-hidden="true"></i>}>Add</ActionButton>
                    </div>
                    {requirements.length > 0 && (
                        <ul className="flex flex-wrap gap-2" aria-label="Requirements">
                            {requirements.map((req, i) => (
                                <li key={requirementKeys[i]} className="bg-well text-dim text-xs font-semibold pl-3 pr-2 py-1 rounded-sm border border-line flex items-center gap-2">
                                    {req}
                                    <button type="button" onClick={() => removeReq(i)} className="text-faint hover:text-risk transition-colors" aria-label={`Remove ${req}`} disabled={isLoading}>
                                        <i className="fa-solid fa-xmark" aria-hidden="true"></i>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>

            </div>
        </Modal>
    );
};

export default CreateJobModal;
