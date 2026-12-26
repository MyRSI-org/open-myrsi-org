import React, { useEffect } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { StatusChip, TabStrip } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { DELIVERY_WORDS, durationWords } from '../../../../lib/academy';
import type { AcademyCoursePhase } from '../../../../lib/addressable';
import { PersonChip } from '../learning/learningParts';
import { accessWords } from '../learning/learningModel';
import { RecordFrame, RecordState } from '../record/recordParts';
import { useAcademyRecord } from '../record/useAcademyRecord';
import { STAGE_WORDS } from '../courses/coursesModel';
import BuildPhase from './BuildPhase';
import CourseDetailsFields from './CourseDetailsFields';
import CourseStateBox from './CourseStateBox';
import RecordPhase from './RecordPhase';
import RunPhase from './RunPhase';
import { UnsavedWorkProvider, useUnsavedWork, useUnsavedWorkRoot } from './unsavedWork';
import { buildEditable, checksPassing, landWorkspace, openPhase, runLocked, workspaceStage, type CourseStaff, type WorkspaceRecord } from './workspaceModel';

/**
 * The course workspace: a staff record, so the kit PageBar with crumbs only (Courses › the course) and its stage chip, no
 * ModuleHeader. Eight v15 sub-tabs are three phases, Build · Run · Record: the address names the phase (`&phase=`), and a
 * course opened from Courses opens on the phase its stage is in (a draft or one in review on Build, a published or running
 * one on Run, an archived one on Record). Run is "locked until published", said on its tab and in its body, never greyed.
 * Over the phases: the course's facts, who teaches it, and where it stands (CourseStateBox: Submit for review on a draft that
 * passes its checks; while in review, "Editing is frozen until a Learning Manager decides" and the decision bar for a decider
 * alone). The header is the course's read: its cover, name and line on what it is (edited there in place on Build while it is
 * editable), its facts and who teaches it; Build's setup edits the facts, never says them twice.
 *
 * Leaving with work written and not saved asks the discard question first (`unsavedWork`): the crumb while anything is,
 * a phase tab, Submit for review or Archive it while a lesson body on Build is.
 *
 * It reads `academy_course` and nothing else (useAcademyRecord). The staff side is the reader's to send: a viewer it does
 * not send it to is not this course's staff, so the address is corrected in place to the course's own page.
 */
export default function CourseWorkspace({ id, phase }: { id: string; phase?: AcademyCoursePhase }) {
    const { openAcademy, replaceAcademy } = useNavActions();
    const { read, reload, againFailed } = useAcademyRecord('academy_course', id, landWorkspace);
    const unsaved = useUnsavedWorkRoot();
    const notStaff = read.status === 'ready' && read.record.staffSide === null;
    useEffect(() => {
        if (notStaff) replaceAcademy(null, { record: { kind: 'course', id } });
    }, [notStaff, id, replaceAcademy]);

    const title = read.status === 'ready' ? read.record.title : 'Course';
    const staff = read.status === 'ready' ? read.record.staffSide : null;
    const stage = read.status === 'ready' && staff ? workspaceStage(read.record, staff) : null;
    const crumbs = [{ label: 'Courses', onClick: () => unsaved.leave('page', () => openAcademy('courses')) }, { label: title }];
    return (
        <UnsavedWorkProvider value={unsaved}>
            <RecordFrame
                crumbs={crumbs}
                meta={stage ? <StatusChip word={STAGE_WORDS[stage]} size="sm" data-testid="workspace-stage" /> : undefined}
                data-testid="academy-workspace"
                busy={read.status === 'loading'}
                againFailed={read.status === 'ready' && againFailed}
            >
                {read.status === 'ready' && staff && stage
                    ? <WorkspaceBody record={read.record} staff={staff} phase={openPhase(phase, stage)} reload={reload} />
                    : read.status === 'ready'
                        ? null
                        : <RecordState state={read.status} what="this course" onRetry={reload} />}
            </RecordFrame>
        </UnsavedWorkProvider>
    );
}

function WorkspaceBody({ record, staff, phase, reload }: { record: WorkspaceRecord; staff: CourseStaff; phase: AcademyCoursePhase; reload: () => void }) {
    const { openAcademy } = useNavActions();
    const { leave } = useUnsavedWork();
    const { hasPermission } = useAuth();
    const canManage = hasPermission('academy:manage');
    const checks = checksPassing(staff.build.checks);
    const locked = runLocked(record.status);
    const award = record.award;
    const instructors = staff.build.settings.instructors;
    const go = (p: string) => {
        if (p === phase || (p !== 'build' && p !== 'run' && p !== 'record')) return;
        // The panel is drawn again for the phase: a lesson body written and not saved goes only on Discard.
        leave('phase', () => openAcademy(null, { record: { kind: 'course', id: record.id, phase: p } }));
    };
    // The checks are counted in full once, on Build's checks card; the tab keeps a short "3 of 5" at md and up (1h's phase
    // card). Below sm the three phases keep one line: Run keeps "locked" alone.
    const quiet = (words: React.ReactNode, className?: string) => <span className={cx('ml-2 text-[11.5px] font-normal text-mute', className)}>{words}</span>;

    return (
        <div className="flex flex-col gap-4" data-testid="course-workspace" data-phase={phase}>
            <header className="flex flex-col gap-4 lg:flex-row lg:items-start">
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <CourseDetailsFields record={record} editable={phase === 'build' && buildEditable(record.status)} reload={reload} />
                    <p className="flex flex-wrap gap-x-2 gap-y-1 text-[12.5px] text-ink-2" data-testid="workspace-facts">
                        <span>{DELIVERY_WORDS[record.delivery]}</span>
                        <span aria-hidden="true" className="text-faint">·</span>
                        <span>{accessWords(record.access)}</span>
                        <span aria-hidden="true" className="text-faint">·</span>
                        <span>{award.state === 'unavailable' ? 'What it awards is unavailable' : award.data ? `Awards ${award.data.certificate.name}` : 'No certificate'}</span>
                        <span aria-hidden="true" className="text-faint">·</span>
                        <span>{durationWords(record.duration)}</span>
                    </p>
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[12.5px] text-mute" data-testid="workspace-teachers">
                        <span>Taught by</span>
                        {instructors.length === 0
                            ? <span className="text-ink-2">nobody yet</span>
                            : instructors.map((p) => <PersonChip key={p.id} person={p} />)}
                    </p>
                </div>
                <CourseStateBox record={record} staff={staff} canManage={canManage} reload={reload} />
            </header>

            <TabStrip
                items={[
                    { key: 'build', label: <span>Build{quiet(`${checks.pass} of ${checks.of}`, 'max-md:hidden')}</span> },
                    { key: 'run', label: <span>Run{locked ? quiet(<>locked<span className="max-sm:hidden"> until published</span></>) : null}</span> },
                    { key: 'record', label: 'Record' },
                ]}
                value={phase}
                onChange={go}
                idPrefix="course-phase"
                aria-label="Course phases"
            />
            <div id="course-phase-panel" role="tabpanel" aria-labelledby={`course-phase-tab-${phase}`} key={phase} className="animate-rise">
                {phase === 'build' && <BuildPhase record={record} staff={staff} editable={buildEditable(record.status)} canManage={canManage} reload={reload} />}
                {phase === 'run' && (locked
                    ? <p className="rounded-[11px] border border-line bg-panel px-4 py-5 text-[13.5px] text-ink-2" data-testid="run-locked">Locked until this course is published.</p>
                    : <RunPhase record={record} staff={staff} canManage={canManage} reload={reload} />)}
                {phase === 'record' && <RecordPhase record={record} staff={staff} />}
            </div>
        </div>
    );
}
