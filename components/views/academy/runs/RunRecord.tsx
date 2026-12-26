import React, { useEffect, useRef, useState } from 'react';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { ActionButton, FigureCard, Modal, StatusChip, StepRail, TabStrip } from '../../../shared/ui';
import InlineAsk from '../../../shared/ui/surface/InlineAsk';
import { cx } from '../../../shared/ui/surface/cx';
import { ACADEMY_WORDS, isHeldOwn } from '../../../../lib/academy';
import type { AcademyPerson, AcademyRosterLine, AcademyRunRecord } from '../../../../lib/academyReads';
import type { AcademyRunTab } from '../../../../lib/addressable';
import { academyCourseLink } from '../../../../lib/academyLinks';
import { AcademyCard, PersonChip } from '../learning/learningParts';
import { RecordFrame, RecordState } from '../record/recordParts';
import { placeClick, useRecordAct } from '../record/useRecordAct';
import { useAcademyRecord } from '../record/useAcademyRecord';
import { MemberAddList, MemberTickList } from '../workspace/MemberPicks';
import { teachableSet } from '../workspace/buildModel';
import { useMemberTicks } from '../workspace/useMemberTicks';
import { useWorkspaceAct } from '../workspace/useWorkspaceAct';
import { runStateWord } from '../workspace/workspaceModel';
import AttendanceMarks from './AttendanceMarks';
import EditRunDialog from './EditRunDialog';
import VerdictGrid from './VerdictGrid';
import { ownLeftWords } from './gridModel';
import { EnrolmentSwitch, RosterPager } from './runParts';
import { useAttendanceMarks } from './useAttendanceMarks';
import { useRosterPages, type RosterPages } from './useRosterPages';
import {
    ASSIGN_MAX, CANCELLED_WORDS, FINISH_WORDS, PHASE_STEPS, addedWords, answerWords, attendanceWords, everyonePresent, landRun, lessonsWords, marksOpen, mayNudge,
    mayRunSession, runMoves, runPhase, seatsFigure, takesPeople,
} from './runModel';

/**
 * The run: a staff record, so the kit PageBar with crumbs only (Runs › the run), no ModuleHeader. It reads `academy_run` and nothing else (the reader decides: the run's or its course's
 * instructors, a Learning Manager; the ONE 404 for anyone else). Over it the phase strip (Scheduled · Running · Finished) and its moves: Start, then Finish, the one-way door, wearing the
 * warn tape with its sentence under way and in its dialog; Edit run (its name, times, place and seats, `EditRunDialog`); Cancel run. The four FigureCards are this run's own counts
 * (seats, confirmed with the silent, present with the late and excused, verdicts of total). Roster · Grid are its tabs (`&tab=grid`). The roster: each learner's answer, their attendance
 * saved on each tap (Present · Late · Absent · Excused), their lessons; Mark everyone present, Add members (off the Client role by its ROLE ID), Message the roster (the nudge to the
 * silent), Withdraw selected; and the "Accepting new people" Switch; its own instructors. No count from any other run. Every control is for whoever passes the run's gate (runModel
 * `mayRunSession`), hidden otherwise; an instructor's own attendance reads back, someone else's to mark (lib/academy.ts `isHeldOwn`; a Learning Manager is not held). The Grid tab is the
 * verdict grid (`VerdictGrid`, Academy 1g).
 *
 * A self-paced course's hidden run is never drawn as a run: its address is corrected in place to the course's Run phase,
 * People in flight.
 */
/** The roster's columns from md up, the head's and every row's the same fixed tracks (the attendance row's four words fit 248 px), so each head sits over its column. */
const ROSTER_COLS = 'md:grid-cols-[20px_minmax(0,2fr)_110px_248px_90px]';

export default function RunRecord({ id, tab }: { id: string; tab?: AcademyRunTab }) {
    const { openAcademy, replaceAcademy } = useNavActions();
    const pages = useRosterPages();
    const { read, reload, againFailed } = useAcademyRecord('academy_run', id, landRun, pages.after, pages.settle);
    const implicitOf = read.status === 'ready' && read.record.isImplicit ? read.record.courseId : null;
    useEffect(() => {
        if (implicitOf !== null) replaceAcademy(null, { record: { kind: 'course', id: implicitOf, phase: 'run' } });
    }, [implicitOf, replaceAcademy]);
    const title = read.status === 'ready' ? read.record.title : 'Run';
    const run = read.status === 'ready' && !read.record.isImplicit ? read.record : null;
    return (
        <RecordFrame
            crumbs={[{ label: 'Runs', onClick: () => openAcademy('runs') }, { label: title }]}
            meta={run ? <StatusChip word={runStateWord(run.status)} size="sm" data-testid="run-state" /> : undefined}
            data-testid="academy-run"
            busy={read.status === 'loading'}
            againFailed={read.status === 'ready' && againFailed}
        >
            {run
                ? <RunBody run={run} tab={tab ?? 'roster'} pages={pages} reload={reload} />
                : read.status === 'ready' ? null : <RecordState state={read.status} what="this run" onRetry={reload} />}
        </RecordFrame>
    );
}

function RunBody({ run, tab, pages, reload }: { run: AcademyRunRecord; tab: AcademyRunTab; pages: RosterPages; reload: () => void }) {
    const { openAcademy } = useNavActions();
    const { hasPermission } = useAuth();
    const fmt = useFormatDate();
    const canManage = hasPermission('academy:manage');
    const mayRun = mayRunSession({ canInstruct: hasPermission('academy:instruct'), canManage }, run.held);
    const { busy, run: act } = useRecordAct(reload);
    const [asking, setAsking] = useState<'finish' | 'cancel' | 'edit' | null>(null);
    const phase = runPhase(run.status);
    const moves = mayRun ? runMoves(run.status) : [];
    const required = run.competencies.filter((c) => c.required).length;
    const c = run.counts;
    const go = (k: string) => openAcademy(null, { record: { kind: 'run', id: run.id, ...(k === 'grid' ? { tab: 'grid' as const } : {}) } });
    const courseHref = academyCourseLink(run.courseId, 'run');
    const openCourse = () => openAcademy(null, { record: { kind: 'course', id: run.courseId, phase: 'run' } });
    const move = (status: 'in_progress' | 'completed' | 'cancelled', done: string) =>
        void act(status, 'academy:set_session_status', { sessionId: run.id, status }, done).then((went) => { if (went) setAsking(null); });

    return (
        <div className="flex flex-col gap-4" data-testid="run-record" data-run-status={run.status}>
            <header className="flex flex-col gap-4 lg:flex-row lg:items-start">
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <p className="text-[21px] font-bold leading-tight text-ink wrap-break-word md:text-[24px]" data-testid="run-title">{run.title}</p>
                    <p className="flex flex-wrap gap-x-2 gap-y-1 text-[12.5px] text-ink-2" data-testid="run-facts">
                        <a href={courseHref} onClick={placeClick(openCourse)} className="font-semibold text-accent hover:underline">{run.courseTitle}</a>
                        <span aria-hidden="true" className="text-faint">·</span>
                        <span className="font-mono tabular-nums">{run.startsAt ? `${fmt(run.startsAt)}${run.endsAt ? ` to ${fmt.time(run.endsAt)}` : ''}` : 'No date yet'}</span>
                        <span aria-hidden="true" className="text-faint">·</span>
                        <span>{run.location ?? 'No place set'}</span>
                    </p>
                </div>
                {phase !== null && phase !== 'cancelled' && (
                    <StepRail
                        steps={PHASE_STEPS}
                        current={phase}
                        done={phase === 'finished' ? PHASE_STEPS.map((s) => s.key) : undefined}
                        label="Where the run is"
                        size="sm"
                        className="lg:w-[360px]"
                        data-testid="run-phases"
                    />
                )}
            </header>

            {phase === 'cancelled' && <p className="rounded-[11px] border border-line bg-panel px-4 py-3.5 text-[13px] text-ink-2" data-testid="run-cancelled">{CANCELLED_WORDS}</p>}

            {moves.length > 0 && (
                <div className={cx('overflow-hidden rounded-[11px] border bg-panel', run.status === 'in_progress' ? 'border-warn/40' : 'border-line')} data-testid="run-moves">
                    {run.status === 'in_progress' && <div aria-hidden="true" className="sf-tape sf-tape-warn h-1.5" data-testid="finish-tape" />}
                    <div className="flex flex-wrap items-center gap-3 px-4 py-3">
                        {run.status === 'in_progress'
                            ? <p className="min-w-0 flex-1 basis-full text-[12.5px] text-ink-2 sm:basis-0" data-testid="finish-words">{FINISH_WORDS}</p>
                            : <span className="flex-1" />}
                        {moves.includes('start') && (
                            <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={busy === 'in_progress'} data-testid="run-start" onClick={() => move('in_progress', 'Run started')}>Start the run</ActionButton>
                        )}
                        {moves.includes('finish') && (
                            <ActionButton variant="primary" size="sm" className="max-md:min-h-11" data-testid="run-finish" onClick={() => setAsking('finish')}>Finish the run</ActionButton>
                        )}
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" data-testid="run-edit" onClick={() => setAsking('edit')}>Edit run</ActionButton>
                        {moves.includes('cancel') && (
                            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" data-testid="run-cancel" onClick={() => setAsking('cancel')}>Cancel run</ActionButton>
                        )}
                    </div>
                </div>
            )}

            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="run-figures">
                <FigureCard label="Seats" figure={seatsFigure(run)} sub={run.capacity === null ? 'No seat limit' : `${Math.max(0, run.capacity - c.taken).toLocaleString('en-GB')} left`} />
                <FigureCard label="Confirmed" count={c.confirmed} sub={`${c.silent.toLocaleString('en-GB')} not answered${c.declined > 0 ? ` · ${c.declined.toLocaleString('en-GB')} can't make it` : ''}`} data-testid="figure-confirmed" />
                <FigureCard label="Present" count={c.present} sub={`${c.late.toLocaleString('en-GB')} late · ${c.excused.toLocaleString('en-GB')} excused`} data-testid="figure-present" />
                <FigureCard label="Verdicts" figure={`${c.verdictsRecorded.toLocaleString('en-GB')} / ${c.verdictsTotal.toLocaleString('en-GB')}`}
                    sub={required === 0 ? 'Nothing to judge' : `${required.toLocaleString('en-GB')} for each learner`} />
            </div>

            {mayRun && takesPeople(run.status) && (
                <div className="rounded-[11px] border border-line bg-panel"><EnrolmentSwitch run={run} reload={reload} /></div>
            )}

            {mayRun && <Instructors run={run} canManage={canManage} reload={reload} />}

            <TabStrip
                items={[{ key: 'roster', label: 'Roster' }, { key: 'grid', label: 'Grid' }]}
                value={tab}
                onChange={go}
                idPrefix="run-tab"
                aria-label="The run's tabs"
            />
            <div id="run-tab-panel" role="tabpanel" aria-labelledby={`run-tab-tab-${tab}`} key={tab} className="animate-rise">
                {tab === 'roster'
                    ? <Roster run={run} mayRun={mayRun} canManage={canManage} pages={pages} reload={reload} />
                    : (
                        <AcademyCard title="Verdicts" icon="fa-table-cells" aside={`${c.verdictsRecorded.toLocaleString('en-GB')} of ${c.verdictsTotal.toLocaleString('en-GB')} recorded`} data-testid="run-grid">
                            <VerdictGrid run={run} mayRun={mayRun} reload={reload} paged={pages.page > 1 || run.roster.next !== null} />
                            <RosterPager run={run} pages={pages} label="Grid pages" />
                        </AcademyCard>
                    )}
            </div>

            {asking === 'edit' && <EditRunDialog run={run} onClose={() => setAsking(null)} onSaved={reload} />}
            {asking === 'finish' && (
                <Modal open onClose={() => setAsking(null)} size="confirm" tone="warn" title={`Finish ${run.title}`}
                    onSubmit={(e) => { e.preventDefault(); move('completed', 'Run finished'); }}
                    footer={(
                        <>
                            <ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={() => setAsking(null)}>Not yet</ActionButton>
                            <ActionButton variant="primary" size="md" type="submit" className="max-md:min-h-11" loading={busy === 'completed'} data-testid="run-finish-confirm">Finish it</ActionButton>
                        </>
                    )}>
                    <div aria-hidden="true" className="sf-tape sf-tape-warn -mx-5 -mt-1 mb-3 h-1.5" data-testid="finish-dialog-tape" />
                    <p className="text-[13px] leading-relaxed text-ink-2">{FINISH_WORDS}</p>
                    {c.verdictsTotal > c.verdictsRecorded && (
                        <p className="mt-2 text-[13px] font-semibold text-ink" data-testid="finish-open-verdicts">
                            {`${(c.verdictsTotal - c.verdictsRecorded).toLocaleString('en-GB')} verdicts are still to give.`}
                        </p>
                    )}
                </Modal>
            )}
            {asking === 'cancel' && (
                <Modal open onClose={() => setAsking(null)} size="confirm" tone="danger" title={`Cancel ${run.title}`}
                    onSubmit={(e) => { e.preventDefault(); move('cancelled', 'Run cancelled'); }}
                    footer={(
                        <>
                            <ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={() => setAsking(null)}>Keep it</ActionButton>
                            <ActionButton variant="danger" size="md" type="submit" className="max-md:min-h-11" loading={busy === 'cancelled'} data-testid="run-cancel-confirm">Cancel the run</ActionButton>
                        </>
                    )}>
                    <p className="text-[13px] leading-relaxed text-ink-2">A cancelled run cannot be started again, and its asks to join close. Everyone on it is told.</p>
                </Modal>
            )}
        </div>
    );
}

// ── Its instructors ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The run's OWN instructors (its course's teachers hold it too, from Build's Who teaches it), for whoever may work the run;
 * each through MemberChip with Remove (academy:remove_session_instructor), and Add an instructor opening the members off the
 * Client role by its ROLE ID in place (academy:add_session_instructor). A pick or a Remove shows at once and holds until the
 * run is read again; a refusal puts the list back, its words under the line, never a toast. Remove on the viewer's own line is
 * asked in place first unless they are a Learning Manager: an instructor who holds the run only as its own loses it. As a row
 * goes, the focus takes the next row's Remove, else Add an instructor (or the open add list's search).
 */
function Instructors({ run, canManage, reload }: { run: AcademyRunRecord; canManage: boolean; reload: () => void }) {
    const { currentUser } = useAuth();
    const acts = useWorkspaceAct<AcademyPerson[]>(run, reload);
    const shown = acts.shown('instructors', run.instructors);
    const [adding, setAdding] = useState(false);
    const [askingSelf, setAskingSelf] = useState(false);
    const removeButtonsRef = useRef(new Map<number, HTMLButtonElement>());
    // Keep me on: the focus goes back to the viewer's own Remove as it returns.
    const backToRef = useRef<number | null>(null);
    const addRef = useRef<HTMLButtonElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const refusal = acts.refusals.get('instructors');
    const isMe = (p: AcademyPerson) => typeof currentUser?.id === 'number' && p.id === currentUser.id;
    const add = (p: AcademyPerson) => { void acts.run('instructors', [...shown, p], 'academy:add_session_instructor', { sessionId: run.id, targetUserId: p.id }); };
    const remove = (p: AcademyPerson) => {
        // The row goes at once: the focus takes the next row's Remove, else Add an instructor, else the add list's search.
        const after = shown.slice(shown.findIndex((x) => x.id === p.id) + 1).map((x) => removeButtonsRef.current.get(x.id)).find(Boolean);
        (after ?? addRef.current ?? searchRef.current)?.focus();
        setAskingSelf(false);
        void acts.run('instructors', shown.filter((x) => x.id !== p.id), 'academy:remove_session_instructor', { sessionId: run.id, targetUserId: p.id });
    };
    return (
        <AcademyCard title="Instructors" icon="fa-chalkboard-user" aside={shown.length > 0 ? shown.length.toLocaleString('en-GB') : null} data-testid="run-instructors">
            {shown.length === 0
                ? <p className="px-4 pt-3 text-[12.5px] text-mute" data-testid="run-instructors-none">{"None of its own. Its course's teachers run it."}</p>
                : (
                    <ul className="flex flex-col divide-y divide-line-2" aria-label="Instructors">
                        {shown.map((p) => {
                            const asks = isMe(p) && !canManage;
                            return (
                                <li key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-2" data-testid="run-instructor">
                                    <PersonChip person={p} className="min-w-0 flex-1" />
                                    {!(asks && askingSelf) && (
                                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" aria-label={`Remove ${p.name}`}
                                            ref={(el: HTMLButtonElement | null) => {
                                                if (!el) { removeButtonsRef.current.delete(p.id); return; }
                                                removeButtonsRef.current.set(p.id, el);
                                                if (backToRef.current === p.id) { backToRef.current = null; el.focus(); }
                                            }}
                                            onClick={() => (asks ? setAskingSelf(true) : remove(p))}>
                                            Remove
                                        </ActionButton>
                                    )}
                                    {asks && askingSelf && (
                                        <InlineAsk
                                            question="Remove yourself?"
                                            consequence="Unless you teach its course, you can no longer open this run."
                                            confirmLabel="Remove me"
                                            keepLabel="Keep me on"
                                            className="basis-full"
                                            onConfirm={() => remove(p)}
                                            onKeep={() => { backToRef.current = p.id; setAskingSelf(false); }}
                                        />
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                )}
            {refusal && (
                <p role="alert" className="flex items-start gap-1.5 px-4 pt-2.5 text-[12.5px] text-risk" data-testid="run-instructors-refusal">
                    <i className="fa-solid fa-circle-exclamation mt-[3px] text-[11px]" aria-hidden="true" />
                    <span className="min-w-0 wrap-break-word">{refusal}</span>
                </p>
            )}
            <div className="px-4 py-3">
                {adding
                    ? (
                        <div className="flex flex-col gap-3" data-testid="instructor-picker">
                            <MemberAddList label="Add an instructor" exclude={new Set(shown.map((p) => p.id))} onAdd={add} prefix="instructor" searchRef={searchRef} canTeach={teachableSet(run.teachable)} />
                            <ActionButton variant="ghost" size="sm" className="self-start max-md:min-h-11" onClick={() => setAdding(false)}>Done</ActionButton>
                        </div>
                    )
                    : (
                        <ActionButton ref={addRef} variant="ghost" size="sm" className="max-md:min-h-11" data-testid="run-instructors-add" onClick={() => setAdding(true)}>
                            <i className="fa-solid fa-user-plus mr-1.5 text-[10px]" aria-hidden="true" />Add an instructor
                        </ActionButton>
                    )}
            </div>
        </AcademyCard>
    );
}

// ── The roster ─────────────────────────────────────────────────────────────────────────────────────────────────────

function Roster({ run, mayRun, canManage, pages, reload }: { run: AcademyRunRecord; mayRun: boolean; canManage: boolean; pages: RosterPages; reload: () => void }) {
    const { currentUser } = useAuth();
    const { busy, run: act } = useRecordAct(reload);
    const { pending, mark } = useAttendanceMarks(run, reload);
    const [picked, setPicked] = useState<Set<string>>(() => new Set());
    const [dialog, setDialog] = useState<'add' | 'withdraw' | null>(null);
    // The nudge's day is counted from when the page opened: a nudge read back after it stays inside the day.
    const [now] = useState(() => Date.now());
    const rows = run.roster.rows;
    // Another page drops the selection (it named lines no longer drawn), adjusted as the new rows render.
    const [seenPage, setSeenPage] = useState(pages.page);
    if (seenPage !== pages.page) {
        setSeenPage(pages.page);
        setPicked(new Set());
    }
    const marking = marksOpen(run);
    const held = (l: AcademyRosterLine) => isHeldOwn(l.learner.id, currentUser?.id, canManage);
    const unmarked = everyonePresent(rows.filter((l) => !held(l)), pending);
    const ownUnmarked = rows.some((l) => held(l) && l.attendance === null);

    const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

    return (
        <AcademyCard title="Roster" icon="fa-users" aside={run.counts.taken.toLocaleString('en-GB')} data-testid="run-roster">
            {mayRun && (
                <div className="flex flex-wrap items-center gap-2 border-b border-line-2 px-4 py-2.5" data-testid="roster-tools">
                    {takesPeople(run.status) && (
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" data-testid="roster-add" onClick={() => setDialog('add')}>
                            <i className="fa-solid fa-user-plus mr-1.5 text-[10px]" aria-hidden="true" />Add members
                        </ActionButton>
                    )}
                    {mayNudge(run, now) && (
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === 'nudge'} data-testid="roster-nudge"
                            onClick={() => void act('nudge', 'academy:nudge_unconfirmed', { sessionId: run.id }, 'Asked the ones who have not answered')}>
                            <i className="fa-solid fa-paper-plane mr-1.5 text-[10px]" aria-hidden="true" />Message the roster
                        </ActionButton>
                    )}
                    <span className="flex-1" />
                    {marking && unmarked.length > 0 && (
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === 'present'} data-testid="roster-all-present"
                            onClick={() => void act('present', 'academy:set_attendance', { sessionId: run.id, entries: unmarked }, (answer) => `${unmarked.length.toLocaleString('en-GB')} marked present${ownLeftWords(ownUnmarked, answer)}`)}>
                            Mark everyone present
                        </ActionButton>
                    )}
                    {picked.size > 0 && (
                        <ActionButton variant="danger" size="sm" className="max-md:min-h-11" data-testid="roster-withdraw" onClick={() => setDialog('withdraw')}>
                            {`Withdraw selected (${picked.size.toLocaleString('en-GB')})`}
                        </ActionButton>
                    )}
                </div>
            )}
            {rows.length === 0 && pages.page === 1
                ? <p className="px-4 py-3.5 text-[12.5px] text-mute" data-testid="roster-none">Nobody is on it yet.</p>
                : (
                    <>
                        <div aria-hidden="true" className={`hidden gap-x-4 border-b border-line-2 px-4 py-2 font-mono text-[10px] uppercase tracking-[0.12em] text-faint md:grid ${ROSTER_COLS}`}>
                            {/* A column head inside the card, under its accent header: quiet. */}
                            <span />
                            <span>Member</span>
                            <span>Answer</span>
                            <span>{marking ? 'On the night' : 'Attendance'}</span>
                            <span>Lessons</span>
                        </div>
                        <ul className="divide-y divide-line-2 sf-stagger" data-testid="roster-list">
                            {rows.map((l) => {
                                const shown = pending.get(l.enrollmentId) ?? l.attendance;
                                return (
                                    <li key={l.enrollmentId} className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 px-4 py-2.5 ${ROSTER_COLS} md:gap-x-4`} data-testid="roster-row">
                                        {mayRun
                                            ? <input type="checkbox" checked={picked.has(l.enrollmentId)} onChange={() => toggle(l.enrollmentId)} aria-label={`Select ${l.learner.name}`} className="h-4 w-4 accent-accent" />
                                            : <span aria-hidden="true" />}
                                        <PersonChip person={l.learner} className="min-w-0" />
                                        <span className={cx('text-[12.5px] max-md:col-span-2 max-md:col-start-2 max-md:row-start-2', l.answer === null ? 'text-mute' : 'text-ink-2')} data-testid="roster-answer">{answerWords(l.answer)}</span>
                                        <span className="max-md:col-span-3 max-md:col-start-1 max-md:row-start-3">
                                            {marking && mayRun && !held(l)
                                                ? <AttendanceMarks value={shown} label={`Attendance for ${l.learner.name}`} busy={pending.has(l.enrollmentId)} onChange={(m) => void mark(l, m)} />
                                                : <span className="text-[12.5px] text-ink-2" data-testid="roster-attendance">{marking ? attendanceWords(shown) : 'Not started'}</span>}
                                            {marking && mayRun && held(l) && <span className="block text-[12px] text-mute" data-testid="roster-own">{ACADEMY_WORDS.SELF_ATTENDANCE.words}</span>}
                                        </span>
                                        <span className="font-mono text-[11.5px] tabular-nums text-ink-2 max-md:col-start-3 max-md:row-start-1" data-testid="roster-lessons">{lessonsWords(l.lessonsDone, l.lessonsTotal)}</span>
                                    </li>
                                );
                            })}
                        </ul>
                    </>
                )}
            <RosterPager run={run} pages={pages} label="Roster pages" />

            {dialog === 'add' && (
                <AddMembersDialog onRoster={new Set(rows.map((r) => r.learner.id))} busy={busy}
                    onAdd={(ids) => act('add', 'academy:assign_students', { sessionId: run.id, studentIds: ids }, (answer) => addedWords(answer, ids.length))}
                    onClose={() => setDialog(null)} />
            )}
            {dialog === 'withdraw' && (
                <Modal open onClose={() => setDialog(null)} size="confirm" tone="danger" title={`Withdraw ${picked.size.toLocaleString('en-GB')} from the run`}
                    onSubmit={(e) => {
                        e.preventDefault();
                        void act('withdraw', 'academy:withdraw_enrollments_bulk', { sessionId: run.id, enrollmentIds: [...picked] }, `${picked.size.toLocaleString('en-GB')} withdrawn`)
                            .then((went) => { if (went) { setPicked(new Set()); setDialog(null); } });
                    }}
                    footer={(
                        <>
                            <ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={() => setDialog(null)}>Keep them</ActionButton>
                            <ActionButton variant="danger" size="md" type="submit" className="max-md:min-h-11" loading={busy === 'withdraw'} data-testid="roster-withdraw-confirm">Withdraw</ActionButton>
                        </>
                    )}>
                    <p className="text-[13px] leading-relaxed text-ink-2">They leave the run. If they rejoin, their ticks, their record and their verdicts stay.</p>
                </Modal>
            )}
        </AcademyCard>
    );
}

/**
 * Add members: tick members off the Client role by its ROLE ID (none without it: fail closed), not on this page of the roster, the ticks kept across searches; Add N sends them in ONE academy:assign_students (at most
 * ASSIGN_MAX, the server's cap), says the server's count back against the ticks sent ("N added", "N of M added", or "Already on the run" when it put nobody on; one withdrawn from the run is offered and put back),
 * reads the run once and drops the ticks it sent, the focus on the search; a tick made while it was out stays. A refusal keeps them all.
 */
function AddMembersDialog({ onRoster, busy, onAdd, onClose }: {
    onRoster: ReadonlySet<number>; busy: string | null; onAdd: (ids: number[]) => Promise<boolean>; onClose: () => void;
}) {
    const ticks = useMemberTicks(ASSIGN_MAX);
    const searchRef = useRef<HTMLInputElement>(null);
    const n = ticks.next.length;
    // A press, never Enter in the search (that only narrows it).
    const add = () => {
        const sent = ticks.next.map((p) => p.id);
        void onAdd(sent).then((went) => {
            if (!went) return;
            ticks.drop(sent);
            searchRef.current?.focus();
        });
    };
    return (
        <Modal open onClose={onClose} size="standard" title="Add members"
            footer={(
                <>
                    <ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={onClose}>Done</ActionButton>
                    {n > 0 && (
                        <ActionButton variant="primary" size="md" className="max-md:min-h-11" loading={busy === 'add'} data-testid="member-add-ticked" onClick={add}>
                            {`Add ${n.toLocaleString('en-GB')}`}
                        </ActionButton>
                    )}
                </>
            )}>
            <div data-testid="member-picker">
                <MemberTickList label="Find a member" exclude={onRoster} ticks={ticks} max={ASSIGN_MAX} prefix="member" searchRef={searchRef} />
            </div>
        </Modal>
    );
}
