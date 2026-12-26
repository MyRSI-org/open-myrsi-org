import React from 'react';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { ActionButton, FigureCard, StatusChip } from '../../../shared/ui';
import { AcademyCard, AcademyUnavailable } from '../learning/learningParts';
import ReviewHistory from './ReviewHistory';
import { runStateWord, seatsTakenWords, splitRuns, type CourseStaff, type WorkspaceRecord } from './workspaceModel';

/**
 * Record: the course's people over every run of it, the hidden one included, as four exact counts (in flight, completed,
 * completed and not awarded where it awards a certificate, withdrawn), Unavailable in words when they could not be read;
 * then its past runs, finished or cancelled, newest first, each opening its run; then every review decision on this
 * curriculum. Read-only: nothing here changes a record.
 */
export default function RecordPhase({ record, staff }: { record: WorkspaceRecord; staff: CourseStaff }) {
    const { openAcademy } = useNavActions();
    const fmt = useFormatDate();
    const counts = staff.record;
    const awards = record.award.state === 'ok' && record.award.data !== null;
    const { past } = splitRuns(staff.runs.rows);
    return (
        <div className="flex flex-col gap-4" data-testid="record-phase">
            {counts.state === 'ok' ? (
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="record-counts">
                    <FigureCard label="In flight" count={counts.data.inFlight} />
                    <FigureCard label="Completed" count={counts.data.completed} tone={counts.data.completed > 0 ? 'ok' : 'neutral'} />
                    {awards && <FigureCard label="Not awarded" count={counts.data.notAwarded} tone={counts.data.notAwarded > 0 ? 'warn' : 'neutral'} />}
                    <FigureCard label="Withdrawn" count={counts.data.withdrawn} />
                </div>
            ) : (
                <div className="rounded-[11px] border border-line bg-panel"><AcademyUnavailable what="who passed" data-testid="record-counts-unavailable" /></div>
            )}
            {record.delivery !== 'self_paced' && (
                <AcademyCard title="Past runs" icon="fa-folder-open" data-testid="past-runs">
                    {past.length === 0
                        ? <p className="px-4 py-3.5 text-[12.5px] text-mute" data-testid="past-runs-none">No run has finished.</p>
                        : (
                            <ul className="divide-y divide-line-2">
                                {past.map((r) => (
                                    <li key={r.id} data-testid="past-run">
                                        <button type="button" onClick={() => openAcademy(null, { record: { kind: 'run', id: r.id } })}
                                            className="group flex w-full min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-3 text-left focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent-line">
                                            <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold text-ink group-hover:text-accent">{r.title}</span>
                                            <span className="font-mono text-[12px] tabular-nums text-mute">{r.startsAt ? fmt.date(r.startsAt) : 'No date'}</span>
                                            <span className="text-[12px] text-mute">{seatsTakenWords(r)}</span>
                                            <StatusChip word={runStateWord(r.status)} size="sm" />
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    {staff.runs.meta.saturated && (
                        <p className="border-t border-line-2 px-4 py-3 text-[12px] text-mute">
                            {`The newest ${staff.runs.meta.cap.toLocaleString('en-GB')} runs. `}
                            <ActionButton variant="link" size="sm" onClick={() => openAcademy('runs')}>Every run is on Runs</ActionButton>
                        </p>
                    )}
                </AcademyCard>
            )}
            <ReviewHistory courseId={record.id} first={staff.build.reviews} />
        </div>
    );
}
