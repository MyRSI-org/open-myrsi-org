import React, { useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { ActionButton } from '../../../shared/ui';
import { isHeldOwn } from '../../../../lib/academy';
import type { AcademyRunRecord } from '../../../../lib/academyReads';
import { AcademyCard, AcademySkeleton, AcademyUnavailable, PersonChip } from '../learning/learningParts';
import { useAcademyRecord } from '../record/useAcademyRecord';
import type { CourseStaff } from '../workspace/workspaceModel';
import VerdictGrid from './VerdictGrid';
import { EnrolmentSwitch, RosterPager } from './runParts';
import { useRosterPages } from './useRosterPages';
import { landRun, lessonsWords, mayRunSession, stallWords } from './runModel';

/**
 * People in flight: a self-paced course's one hidden run is never drawn as a run; its roster is this list of learners on the
 * course's Run phase, read through `academy_run` (the reader orders the page by stall: the longest since a tick first), each
 * with their lessons ticked and how long since the last. The "Accepting new people" Switch for whoever passes the run's gate
 * (`mayRunSession`: a Learning Manager or a holder, as the reader says), hidden otherwise. Assess them opens the verdict grid
 * in place (no attendance: a self-paced run has no night); it is not offered when the only learner on it is the viewer, whom
 * someone else assesses (a Learning Manager excepted).
 *
 * The hidden run is the course record's (the v15 staff bundle it was found in is retired). A course with none while someone
 * is in flight says Unavailable in words with Try again (the course read again), never an empty list; with nobody in flight
 * it says so.
 */
export default function PeopleInFlight({ staff, canManage, reload }: { staff: CourseStaff; canManage: boolean; reload: () => void }) {
    const counts = staff.record;
    const nobody = counts.state === 'ok' && counts.data.inFlight === 0;
    if (staff.hiddenRun) return <InFlight sessionId={staff.hiddenRun} canManage={canManage} />;
    return (
        <AcademyCard title="People in flight" icon="fa-person-walking" data-testid="people-in-flight">
            {nobody
                ? <p className="px-4 py-3.5 text-[12.5px] text-mute" data-testid="in-flight-none">Nobody is on it.</p>
                : <AcademyUnavailable what="the people in flight" onRetry={reload} data-testid="in-flight-unavailable" />}
        </AcademyCard>
    );
}

function InFlight({ sessionId, canManage }: { sessionId: string; canManage: boolean }) {
    const { currentUser, hasPermission } = useAuth();
    const pages = useRosterPages();
    const { read, reload } = useAcademyRecord('academy_run', sessionId, landRun, pages.after, pages.settle);
    const [assessing, setAssessing] = useState(false);
    const run: AcademyRunRecord | null = read.status === 'ready' ? read.record : null;
    const mayRun = run !== null && mayRunSession({ canInstruct: hasPermission('academy:instruct'), canManage }, run.held);
    const others = run !== null && (run.counts.taken > run.roster.rows.length || run.roster.rows.some((l) => !isHeldOwn(l.learner.id, currentUser?.id, canManage)));
    const [now] = useState(() => Date.now());
    return (
        <div className="flex flex-col gap-3">
            <AcademyCard title="People in flight" icon="fa-person-walking" aside={run ? run.counts.taken.toLocaleString('en-GB') : undefined} data-testid="people-in-flight">
                {run && mayRun && <EnrolmentSwitch run={run} reload={reload} className="border-b border-line-2" />}
                {read.status === 'loading' && <AcademySkeleton rows={3} label="Loading the people in flight" />}
                {(read.status === 'error' || read.status === 'gone') && <AcademyUnavailable what="the people in flight" onRetry={reload} data-testid="in-flight-unavailable" />}
                {run && (run.roster.rows.length === 0 && pages.page === 1
                    ? <p className="px-4 py-3.5 text-[12.5px] text-mute" data-testid="in-flight-none">Nobody is on it.</p>
                    : (
                        <ul className="divide-y divide-line-2 sf-stagger" data-testid="in-flight-list">
                            {run.roster.rows.map((l) => (
                                <li key={l.enrollmentId} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5" data-testid="in-flight-row">
                                    <PersonChip person={l.learner} className="min-w-0 flex-1" />
                                    <span className="font-mono text-[11.5px] tabular-nums text-ink-2">{lessonsWords(l.lessonsDone, l.lessonsTotal)}</span>
                                    <span className="text-[12px] text-mute" data-testid="in-flight-stall">{l.status === 'completed' ? 'Completed' : stallWords(l.lastActivityAt, now)}</span>
                                </li>
                            ))}
                        </ul>
                    ))}
                {run && <RosterPager run={run} pages={pages} label="People in flight pages" />}
                {run && mayRun && others && (
                    <div className="border-t border-line-2 px-4 py-2.5">
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" aria-expanded={assessing} data-testid="in-flight-assess" onClick={() => setAssessing((a) => !a)}>
                            {assessing ? 'Close the assessment' : 'Assess them'}
                        </ActionButton>
                    </div>
                )}
            </AcademyCard>
            {run && mayRun && others && assessing && (
                <AcademyCard title="Assess them" icon="fa-clipboard-check" data-testid="in-flight-assessment">
                    <VerdictGrid run={run} mayRun={mayRun} reload={reload} paged={pages.page > 1 || run.roster.next !== null} />
                </AcademyCard>
            )}
        </div>
    );
}
