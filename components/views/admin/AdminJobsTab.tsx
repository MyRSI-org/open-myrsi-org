
import React, { useState } from 'react';
import { useData } from '../../../contexts/DataContext';
import { useHR } from '../../../contexts/HRContext';
import { JobPostingStatus } from '../../../types';
import { ActionButton, Chip, EmptyNote, Select } from '../../shared/ui';
import { postingTone } from '../hr/hrTones';
import { wordsOf } from '../peopleOps/peopleOpsClient';
import NotYetRead from '../hr/NotYetRead';
import { useNotification } from '../../../contexts/NotificationContext';
import { useModalActions } from '../../../contexts/useModalActions';

/** The card's rail says what its chip says. */
const RAIL: Record<JobPostingStatus, string> = {
    [JobPostingStatus.Open]: 'bg-ok',
    [JobPostingStatus.Closed]: 'bg-risk',
    [JobPostingStatus.Filled]: 'bg-info',
    [JobPostingStatus.Draft]: 'bg-line-strong',
};

const AdminJobsTab: React.FC = () => {
    const { rpcAction } = useData();
    const { hrJobs, hrRead, setHrJobs } = useHR();
    const { confirm, addToast } = useNotification();
    const { openCreateJobModal } = useModalActions();
    const [isSaving, setIsSaving] = useState(false);

    const handleDelete = async (id: string) => {
        const confirmed = await confirm({
            title: 'Delete Job Posting',
            message: 'Are you sure you want to delete this job posting?',
            confirmText: 'Delete',
            variant: 'danger',
        });
        if (!confirmed) return;
        setIsSaving(true);
        try {
            await rpcAction('hr:delete_job', { id });
            setHrJobs(prev => prev.filter(j => j.id !== id));
        } catch (err) {
            // A vacancy an application names is refused in words ("Close it instead"): they are said, never swallowed.
            addToast(wordsOf(err, "That vacancy wasn't deleted. Try again."), null, '', { variant: 'error' });
        } finally {
            setIsSaving(false);
        }
    };

    const handleStatusUpdate = async (id: string, status: JobPostingStatus) => {
        setIsSaving(true);
        try {
            await rpcAction('hr:update_job_status', { id, status });
            setHrJobs(prev => prev.map(j => j.id === id ? { ...j, status } : j));
        } catch (err) {
            addToast(wordsOf(err, "That vacancy's status wasn't changed. Try again."), null, '', { variant: 'error' });
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                <div>
                    <h2 className="m-0 text-[15px] font-semibold text-ink">Manage vacancies</h2>
                </div>
                <ActionButton size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-plus" />} onClick={() => openCreateJobModal()}>Create vacancy</ActionButton>
            </div>

            {hrJobs.length > 0 ? (
                <div className="grid grid-cols-1 gap-3">
                    {hrJobs.map(job => (
                        <div key={job.id} className="group relative flex flex-col justify-between gap-4 overflow-hidden rounded-[13px] border border-line bg-panel p-5 pl-6 transition-colors hover:border-line-strong md:flex-row">
                            <div className={`absolute inset-y-0 left-0 w-1 ${RAIL[job.status as JobPostingStatus] ?? 'bg-line-strong'}`} aria-hidden="true"></div>
                            <div className="flex-1 min-w-0">
                                <div className="flex min-w-0 items-center gap-2 mb-2 flex-wrap">
                                    {/* A long department (a unit's name) ends in an ellipsis on a phone, its whole name on hover. */}
                                    <Chip className="max-w-full min-w-0" title={job.department} data-job-department=""><span className="block truncate">{job.department}</span></Chip>
                                    <Chip tone={postingTone(job.status as JobPostingStatus)}>{job.status}</Chip>
                                </div>
                                <h3 className="m-0 truncate text-[15px] font-semibold text-ink">{job.title}</h3>
                                <p className="m-0 mt-2 line-clamp-2 text-[13px] leading-relaxed text-mute">{job.description}</p>
                            </div>

                            <div className="flex items-center gap-2 self-start md:self-center w-full md:w-auto shrink-0">
                                <Select
                                    value={job.status}
                                    onChange={(e) => handleStatusUpdate(job.id, e.target.value as JobPostingStatus)}
                                    aria-label={`Status of ${job.title}`}
                                    className="flex-1 md:w-auto md:flex-none"
                                    disabled={isSaving}
                                >
                                    {Object.values(JobPostingStatus).map(s => <option key={s} value={s}>{s}</option>)}
                                </Select>
                                <ActionButton variant="ghost" size="sm" aria-label={`Edit ${job.title}`} title="Edit" disabled={isSaving} icon={<i className="fa-solid fa-pencil" />} onClick={() => openCreateJobModal(job)} />
                                <ActionButton variant="danger" size="sm" aria-label={`Delete ${job.title}`} title="Delete" disabled={isSaving} icon={<i className="fa-solid fa-trash-can" />} onClick={() => handleDelete(job.id)} />
                            </div>
                        </div>
                    ))}
                </div>
            ) : !hrRead.answered ? (
                <div className="rounded-[13px] border border-line bg-panel">
                    <NotYetRead what="The vacancies" testId="vacancies-unread" />
                </div>
            ) : (
                <div className="rounded-[13px] border border-line bg-panel">
                    <EmptyNote
                        icon="fa-pen-to-square"
                        words="No vacancies yet"
                        detail="Create a job posting to begin the recruitment cycle."
                    />
                </div>
            )}
        </div>
    );
};

export default AdminJobsTab;
