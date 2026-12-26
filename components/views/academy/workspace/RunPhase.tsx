import React, { useState } from 'react';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { ActionButton, StatusChip } from '../../../shared/ui';
import type { AcademyRunRow } from '../../../../lib/academyReads';
import { AcademyCard } from '../learning/learningParts';
import { useWorkspaceAct } from './useWorkspaceAct';
import PeopleInFlight from '../runs/PeopleInFlight';
import NewRunDialog from './NewRunDialog';
import { mayRunAgain, runStateWord, seatsTakenWords, splitRuns, type CourseStaff, type WorkspaceRecord } from './workspaceModel';

/**
 * Run: a dated course's runs still to finish, the newest first, each opening its run, with Run it again
 * (`academy:clone_session`: the title, place, seats and instructors, no date and no roster) for whoever holds the run or a
 * Learning Manager, and New run (`academy:create_session`) for the course's staff while it is published. The page of runs
 * is the reader's first 50; a page that reached it says so and points at Runs. A self-paced course has no runs: its one
 * hidden run is People in flight (runs/PeopleInFlight.tsx).
 */
export default function RunPhase({ record, staff, canManage, reload }: { record: WorkspaceRecord; staff: CourseStaff; canManage: boolean; reload: () => void }) {
    if (record.delivery === 'self_paced') return <PeopleInFlight staff={staff} canManage={canManage} reload={reload} />;
    return <DatedRuns record={record} staff={staff} canManage={canManage} reload={reload} />;
}

function DatedRuns({ record, staff, canManage, reload }: { record: WorkspaceRecord; staff: CourseStaff; canManage: boolean; reload: () => void }) {
    const { openAcademy } = useNavActions();
    const fmt = useFormatDate();
    const acts = useWorkspaceAct(record, reload);
    const [creating, setCreating] = useState(false);
    const { live } = splitRuns(staff.runs.rows);
    const published = record.status === 'published';
    const openRun = (r: AcademyRunRow) => openAcademy(null, { record: { kind: 'run', id: r.id } });
    return (
        <div className="flex flex-col gap-3" data-testid="run-phase">
        {published && (
            <div className="flex justify-end">
                <ActionButton variant="primary" size="sm" className="max-md:min-h-11" data-testid="new-run" onClick={() => setCreating(true)}>New run</ActionButton>
            </div>
        )}
        <AcademyCard title="Runs" icon="fa-users-rectangle" data-testid="runs-card">
            {live.length === 0
                ? <p className="px-4 py-3.5 text-[12.5px] text-mute" data-testid="runs-none">No run is scheduled.</p>
                : (
                    <ul className="divide-y divide-line-2 sf-stagger">
                        {live.map((r) => (
                            <li key={r.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4" data-testid="run-row">
                                <button type="button" onClick={() => openRun(r)} className="group flex min-w-0 flex-1 flex-col gap-1 text-left focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent-line">
                                    <span className="truncate text-[13.5px] font-semibold text-ink group-hover:text-accent">{r.title}</span>
                                    <span className="flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-mute">
                                        <span className="font-mono tabular-nums">{r.startsAt ? fmt(r.startsAt) : 'No date yet'}</span>
                                        {r.location && <span>{r.location}</span>}
                                        <span>{seatsTakenWords(r)}</span>
                                    </span>
                                </button>
                                <span className="flex flex-wrap items-center gap-2">
                                    <StatusChip word={runStateWord(r.status)} size="sm" />
                                    {mayRunAgain(r, record.status, { canManage }) && (
                                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={acts.busy(`again-${r.id}`)} data-testid="run-again"
                                            onClick={() => { if (!acts.busy(`again-${r.id}`)) void acts.run(`again-${r.id}`, true, 'academy:clone_session', { sessionId: r.id }); }}>
                                            Run it again
                                        </ActionButton>
                                    )}
                                </span>
                                {acts.refusals.get(`again-${r.id}`) && (
                                    <p role="alert" className="text-[12px] text-risk wrap-break-word sm:max-w-[16rem]" data-testid="run-again-refusal">{acts.refusals.get(`again-${r.id}`)}</p>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
            {staff.runs.meta.saturated && (
                <p className="border-t border-line-2 px-4 py-3 text-[12px] text-mute" data-testid="runs-cut">
                    {`The newest ${staff.runs.meta.cap.toLocaleString('en-GB')} runs. `}
                    <ActionButton variant="link" size="sm" onClick={() => openAcademy('runs')}>Every run is on Runs</ActionButton>
                </p>
            )}
        </AcademyCard>
        {published && <NewRunDialog open={creating} courseId={record.id} onClose={() => setCreating(false)} onCreated={reload} />}
        </div>
    );
}
