import React, { useMemo } from 'react';
import { useHR } from '../../../contexts/HRContext';
import NotYetRead from './NotYetRead';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { ApplicationStatus, formatReferralSource, type HydratedHRApplication, type HydratedHRInterview } from '../../../types';
import { Chip, RowTable, type Column } from '../../shared/ui';
import MemberChip from '../../shared/ui/surface/MemberChip';
import { toChipData } from '../../../lib/memberChip';
import { applicationTone } from './hrTones';
import HrSection from './HrSection';

const getDisplayName = formatReferralSource;

type MyInterview = HydratedHRInterview & { context: string };

/**
 * The member's own applications and interviews, each on the kit RowTable; the same rows, columns and words as before. A phone
 * draws each row as RowTable's two lines (the file over its status, the interview over its time); the opened date and the
 * officer ride under the file there, the interviewer under the interview.
 */
const MyApplicationsTab: React.FC = () => {
    const { hrApplicants, hrInterviews, hrRead } = useHR();
    const appsRead = hrRead.applicants;
    const interviewsRead = hrRead.applicants && hrRead.interviews;
    const { currentUser } = useAuth();
    const fmt = useFormatDate();

    const myApplications = useMemo(() => {
        if (!currentUser) return [];
        return hrApplicants
            .filter(app => app.linkedUserId === currentUser.id)
            .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }, [hrApplicants, currentUser]);

    const myInterviews = useMemo<MyInterview[]>(() => {
        const myAppIds = new Set(myApplications.map(a => a.id));
        return hrInterviews
            .filter(int => myAppIds.has(int.applicationId))
            .map(int => ({
                ...int,
                context: getDisplayName(myApplications.find(a => a.id === int.applicationId)?.referralSource)
            }))
            .sort((a, b) => new Date(a.scheduledAt || 0).getTime() - new Date(b.scheduledAt || 0).getTime());
    }, [myApplications, hrInterviews]);

    const officer = (app: HydratedHRApplication) => (app.assignedRecruiter
        ? <MemberChip userId={app.assignedRecruiter.id} person={toChipData(app.assignedRecruiter)} density="inline" />
        : <span className="text-dim">Not assigned yet</span>);

    const fileColumns: readonly Column<HydratedHRApplication>[] = [
        {
            key: 'file', header: 'File', width: 'minmax(0,2fr)', render: (app) => (
                <span className="flex min-w-0 flex-col">
                    <span className="truncate text-[13.5px] font-semibold text-ink">{getDisplayName(app.referralSource)}</span>
                    <span className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.14em] text-dim">REF: {app.id.substring(0, 8).toUpperCase()}</span>
                    {/* A phone draws the file over its status: the opened date and the officer ride here. */}
                    <span className="mt-1 flex min-w-0 items-center gap-2 text-[11.5px] text-mute sm:hidden" data-phone-line="">
                        <span className="shrink-0 font-mono text-[10px] text-dim">{fmt(app.createdAt)}</span>
                        <span className="min-w-0 truncate">{officer(app)}</span>
                    </span>
                </span>
            ),
        },
        { key: 'opened', header: 'Opened', width: '150px', inRegion: false, render: (app) => <span className="font-mono text-xs text-mute">{fmt(app.createdAt)}</span> },
        { key: 'officer', header: 'Case officer', width: 'minmax(0,1.4fr)', inRegion: false, render: officer },
        { key: 'status', header: 'Status', width: '130px', align: 'end', render: (app) => <Chip tone={applicationTone(app.status as ApplicationStatus)} className="shrink-0">{app.status}</Chip> },
    ];

    const interviewColumns: readonly Column<MyInterview>[] = [
        {
            key: 'application', header: 'Application', width: 'minmax(0,2fr)', phone: true, render: (int) => (
                <span className="flex min-w-0 flex-col">
                    <span className="truncate text-[13.5px] font-semibold text-ink">{int.context}</span>
                    <span className="mt-0.5 truncate text-[11.5px] text-mute">{int.template.name}</span>
                    {/* A phone draws the interview over its time: the interviewer rides here. */}
                    <span className="mt-1 min-w-0 sm:hidden" data-phone-line="">
                        <MemberChip userId={int.interviewer.id} person={toChipData(int.interviewer)} density="inline" className="min-w-0" />
                    </span>
                </span>
            ),
        },
        { key: 'when', header: 'When', width: '170px', phone: true, render: (int) => <span className="font-mono text-xs font-bold text-accent">{fmt(int.scheduledAt)}</span> },
        { key: 'interviewer', header: 'Interviewer', width: 'minmax(0,1.4fr)', inRegion: false, render: (int) => <MemberChip userId={int.interviewer.id} person={toChipData(int.interviewer)} density="inline" /> },
    ];

    return (
        <div className="space-y-6">
            <div>
                <h2 className="m-0 text-[15px] font-semibold text-ink">My applications</h2>
                <p className="m-0 mt-1 text-[12.5px] text-mute">An application can't be changed once it is sent. Anything to add goes to your case officer.</p>
            </div>

            <HrSection id="my-applications-files" icon="fa-folder-open" title="Active files">
                {myApplications.length === 0 && !appsRead ? (
                    <NotYetRead what="Your applications" testId="my-applications-unread" />
                ) : (
                    <RowTable<HydratedHRApplication>
                        caption="Active files"
                        columns={fileColumns}
                        rows={myApplications}
                        rowKey={(app) => app.id}
                        emptyState="No applications yet"
                    />
                )}
            </HrSection>

            <HrSection id="my-applications-interviews" icon="fa-calendar-check" title="My interviews">
                {myInterviews.length === 0 && !interviewsRead ? (
                    <NotYetRead what="Your interviews" testId="my-interviews-unread" />
                ) : (
                    <RowTable<MyInterview>
                        caption="My interviews"
                        columns={interviewColumns}
                        rows={myInterviews}
                        rowKey={(int) => int.id}
                        emptyState="No interviews scheduled"
                    />
                )}
            </HrSection>
        </div>
    );
};

export default MyApplicationsTab;
