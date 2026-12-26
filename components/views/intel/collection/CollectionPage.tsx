import React, { useCallback, useId, useRef, useState } from 'react';
import { useNotification } from '../../../../contexts/NotificationContext';
import { formatRelativeTime, fromLocalDatetimeValue } from '../../../../lib/time';
import type { IntelEyesRow, IntelTaskRow } from '../../../../lib/intelReads';
import { INTEL_EYES_NOTE_MAX } from '../../../../lib/intelVocab';
import { ActionButton, Field, Modal, MonoLabel, Panel, Segmented, TextInput } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import Pager from '../../../shared/ui/surface/Pager';
import SubjectChip from '../../../shared/ui/surface/SubjectChip';
import { useCursorPages } from '../../../shared/ui/surface/useCursorPages';
import { timeLeftWords } from '../../../shared/ui/surface/intelMeasure';
import WindowRail from '../../../shared/ui/surface/WindowRail';
import { cx } from '../../../shared/ui/surface/cx';
import { BlockSkeleton, Unavailable } from '../../government/shell/states';
import { collectionHeading, eyesBySubject, levelName, taskAnswersLine, type LevelDef } from '../flowsModel';
import { intelAct, readIntel, useIntelReader, useIntelRefresh, wordsOf } from '../intelClient';
import SubjectPicker from '../file/SubjectPicker';
import type { FileTaskContext } from '../file/FileReportModal';
import { NO_SUBJECT, filePlaceOf, placePayload, subjectPayload, typedPickOf, type SubjectPick } from '../file/subjectPick';
import { SightingCard } from './LogSightingModal';
import type { EyesContext } from './PostTaskModal';

interface TasksRead { intelTasks?: IntelTaskRow[]; intelTasksNext?: string | null; intelTasksCount?: number | null }
interface EyesRead { intelEyes?: IntelEyesRow[]; intelEyesNext?: string | null }

/**
 * Collection (Intelligence 1l): the questions the org wants answered, in two columns at lg (the board's, quieter). The main
 * column: task cards (a priority task with its window as the kit rail, a standing question with none), who is on each as
 * MemberChips, "I'll take a look", the one-tap answers or "File against this task"; then, for an officer (intel:verify),
 * the asks for eyes waiting on subjects they can read, under their subjects, each answered with a task or dismissed. Beside
 * them, for a member who may log one (intel:create, the header's Log sighting gate), the sighting card docked on the page.
 * Below lg one column: the tasks, the asks, the card. A member who cannot post asks for eyes instead.
 */
export default function CollectionPage({ onFile, onPostTask }: { onFile: (task: FileTaskContext) => void; onPostTask: (eyes?: EyesContext) => void }) {
    const { ladder, can, reader } = useIntelReader();
    const [state, setState] = useState<'open' | 'closed'>('open');
    const [size, setSize] = useState(25);
    const [asking, setAsking] = useState(false);
    const [count, setCount] = useState<number | null>(null);
    const headRef = useRef<HTMLHeadingElement>(null);
    const baseId = useId();
    const officer = can('intel:verify');
    const logs = can('intel:create');
    const [now] = useState(() => Date.now());

    const load = useCallback(async (cursor: string | null) => {
        const d = await readIntel<TasksRead>(`intel_tasks&state=${state}&limit=${size}${cursor ? `&before=${encodeURIComponent(cursor)}` : ''}`);
        if (!Array.isArray(d.intelTasks)) throw new Error('intel_tasks unreadable');
        if (cursor === null) setCount(typeof d.intelTasksCount === 'number' ? d.intelTasksCount : null);
        return { rows: d.intelTasks, next: d.intelTasksNext ?? null };
    }, [state, size]);
    const pages = useCursorPages<IntelTaskRow, string>(load, `${state}|${size}`);
    const { refresh } = pages;
    useIntelRefresh(refresh, 'intel');
    // Each card's answer to a take or leave, held here and not in the card: a page change remounts every card, and a held
    // page comes back with the rows as read, so the answer must outlive the card. It applies only to the row it answered
    // (a re-read row is a new object, and the server's word stands).
    const [takes, setTakes] = useState<ReadonlyMap<string, TakeHeld>>(() => new Map());
    const onTook = useCallback((id: string, held: TakeHeld) => setTakes((m) => new Map(m).set(id, held)), []);

    return (
        <div className={cx('grid gap-6', logs && 'lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start')} data-testid="intel-collection">
            <div className="flex min-w-0 flex-col gap-5" data-testid="intel-collection-main">
                <div className="flex flex-wrap items-center gap-3">
                    <h2 id={`${baseId}-head`} ref={headRef} tabIndex={-1} className="font-mono text-[11px] font-bold uppercase tracking-[0.16em] text-accent" data-testid="intel-collection-head">{collectionHeading(state, count)}</h2>
                    <Segmented label="Tasks" size="sm" options={[{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed' }]} value={state} onChange={(v) => setState(v as 'open' | 'closed')} />
                    <span className="ml-auto flex gap-2">
                        {!officer && can('intel:view') && <ActionButton size="sm" variant="ghost" onClick={() => setAsking(true)} icon={<i className="fa-solid fa-eye text-[10px]" aria-hidden="true" />}>Ask for eyes</ActionButton>}
                        {officer && <ActionButton size="sm" variant="primary" onClick={() => onPostTask()} icon={<i className="fa-solid fa-binoculars text-[10px]" aria-hidden="true" />}>Post a task</ActionButton>}
                    </span>
                </div>

                {pages.status === 'error' && pages.rows.length === 0 && (
                    <Panel padding="sm" data-testid="intel-collection-unavailable"><Unavailable what="the tasks" onRetry={pages.retry} /></Panel>
                )}
                {pages.status === 'loading' && pages.rows.length === 0 && <BlockSkeleton rows={6} label="Loading the tasks" className="rounded-xl border border-line bg-panel p-5" />}
                {pages.status === 'ready' && pages.rows.length === 0 && pages.page === 1 && (
                    <Panel padding="sm" className="animate-rise" data-testid="intel-collection-empty">
                        <div className="flex flex-wrap items-center gap-3">
                            <i className="fa-solid fa-binoculars text-[15px] text-faint" aria-hidden="true" />
                            <span className="flex-1 text-[13.5px] text-mute">{state === 'open' ? 'No open task you can read.' : 'No task has closed yet.'}</span>
                            {state === 'open' && officer && <ActionButton size="sm" variant="ghost" onClick={() => onPostTask()}>Post a task</ActionButton>}
                        </div>
                    </Panel>
                )}
                {(pages.rows.length > 0 || pages.page > 1) && (
                    <section aria-labelledby={`${baseId}-head`} className="flex flex-col gap-3">
                        <ul key={pages.page} className="sf-stagger flex flex-col gap-3" aria-label="Tasks" data-testid="intel-collection-tasks">
                            {pages.rows.map((t) => <li key={t.id}><TaskCard t={t} answer={takes.get(t.id) ?? null} onTook={onTook} now={now} ladder={ladder} can={can} me={reader.id} onFile={onFile} onChanged={refresh} /></li>)}
                        </ul>
                        {pages.status === 'error' && pages.rows.length > 0 && <Unavailable what="the next page" onRetry={pages.retry} />}
                        {pages.status !== 'error' && <Pager
                            page={pages.page}
                            pages={null}
                            hasNext={pages.hasOlder}
                            busy={pages.status === 'loading'}
                            noun="tasks"
                            nounOne="task"
                            order="newest first"
                            words="time"
                            onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                            size={size}
                            onSize={setSize}
                            focusRef={headRef}
                            label="Task pages"
                        />}
                    </section>
                )}

                {officer && state === 'open' && <EyesRequested onAnswer={(e) => onPostTask({ id: e.id, subject: e.subject, note: e.note })} />}
            </div>
            {logs && (
                <aside aria-label="Log a sighting" className="min-w-0 lg:sticky lg:top-4" data-testid="intel-collection-side">
                    <SightingCard />
                </aside>
            )}
            <AskEyesModal open={asking} onClose={() => setAsking(false)} />
        </div>
    );
}

/** Who is on a task once the reader took it or left it: the card's own answer to its act, over the row as read. */
type TakePatch = Pick<IntelTaskRow, 'takenByMe' | 'takers' | 'takenBy'>;
/** A take or leave's answer and the row as read when it was given. */
interface TakeHeld { of: IntelTaskRow; take: TakePatch }
function takePatchOf(t: IntelTaskRow, me: number | null, took: boolean): TakePatch {
    if (took) return { takenByMe: true, takers: t.takenByMe ? t.takers : t.takers + 1, takenBy: t.takenBy };
    return { takenByMe: false, takers: t.takenByMe ? Math.max(0, t.takers - 1) : t.takers, takenBy: t.takenBy.filter((p) => p.id !== me) };
}

function TaskCard({ t: read, answer, onTook, now, ladder, can, me, onFile, onChanged }: { t: IntelTaskRow; answer: TakeHeld | null; onTook: (id: string, held: TakeHeld) => void; now: number; ladder: readonly LevelDef[]; can: (p: string) => boolean; me: number | null; onFile: (task: FileTaskContext) => void; onChanged: () => void }) {
    const { addToast } = useNotification();
    const [busy, setBusy] = useState(false);
    // Take and leave answer on the card: past page 1 the list is not read again (the kit's rule), so the card says what the
    // act did until the next read of its row lands (a new row drops the answer: the server's word stands).
    const t: IntelTaskRow = answer !== null && answer.of === read ? { ...read, ...answer.take } : read;
    const [reopening, setReopening] = useState(false);
    const [ends, setEnds] = useState('');
    const open = t.closedAt === null;
    const priority = t.priority === 'priority';
    const left = t.windowEndsAt ? timeLeftWords(t.windowEndsAt, now) : null;
    // An open priority task's window is drawn as the kit rail (1l); a standing question has none.
    const rail = open && priority && t.windowEndsAt !== null ? t.windowEndsAt : null;

    const run = async (action: string, payload: Record<string, unknown>, done: string, took?: boolean) => {
        setBusy(true);
        try {
            await intelAct(action, payload);
            addToast(done, null, '', { variant: 'success' });
            setReopening(false);
            if (took !== undefined) onTook(read.id, { of: read, take: takePatchOf(t, me, took) });
            onChanged();
        } catch (err) {
            addToast(wordsOf(err, "That didn't go through. Try again."), null, '', { variant: 'error' });
        } finally {
            setBusy(false);
        }
    };
    // 1l: a priority task on a subject is answered with one tap (or a full report); a standing question (or one with no
    // subject) is filed against.
    const quickAnswers = open && can('intel:create') && priority && t.subject !== null;
    const answered = taskAnswersLine(t.answers);
    // Reopen (intel:reopen_task, intel:verify on the map): its poster, or intel:manage (the handler's line), so hidden otherwise.
    // A priority task whose window has passed needs a new end first.
    const mayReopen = !open && can('intel:verify') && ((me !== null && t.postedBy?.id === me) || can('intel:manage'));
    const reopen = () => {
        if (priority && t.windowEndsAt !== null && Date.parse(t.windowEndsAt) <= Date.now()) { setReopening(true); return; }
        void run('intel:reopen_task', { taskId: t.id }, 'Task reopened');
    };
    const endsAt = fromLocalDatetimeValue(ends);
    // A task hands its subject and place to the report, which starts at the task's own level: a classified one publishes neither.
    const against: FileTaskContext = { id: t.id, question: t.question, level: t.level, subject: t.subject, place: t.place };
    const quick = (words: string) => {
        if (!t.subject) return;
        void run('intel:file_report', { ...subjectPayload(typedPickOf(t.subject)), what: words, ...placePayload(filePlaceOf(t.place)), sureness: 'first_hand', suggestedLevel: t.level, taskId: t.id }, 'Filed against the task');
    };
    const onIt = t.takenBy.length > 0 || t.takers > 0;

    return (
        <Panel as="article" padding="sm" data-testid="intel-task" data-task={t.id}>
            <div className="flex flex-wrap items-center gap-2">
                <MonoLabel size="xs" tone={priority && open ? 'warn' : 'mute'} weight="bold">{priority ? 'Priority task' : 'Standing question'}</MonoLabel>
                {t.postedBy && (
                    <span className="flex items-center gap-1.5 text-[12px] text-faint">
                        Posted by
                        <MemberChip person={{ id: t.postedBy.id, name: t.postedBy.name, avatarUrl: t.postedBy.avatarUrl }} density="inline" />
                    </span>
                )}
                <MonoLabel size="xs" tone="faint">{formatRelativeTime(t.postedAt)}</MonoLabel>
                {!open && <MonoLabel size="xs" tone="mute">{t.closedReason === 'answered' ? 'Answered' : t.closedReason === 'expired' ? 'Ran out' : 'Withdrawn'}</MonoLabel>}
                <span className="ml-auto flex items-center gap-2">
                    {t.level > 0 && <MonoLabel size="xs" tone="mute" className="rounded border border-line px-1.5 py-0.5">{levelName(t.level, ladder)}</MonoLabel>}
                    {open && can('intel:verify') && <ActionButton size="sm" variant="link" disabled={busy} onClick={() => { void run('intel:close_task', { taskId: t.id }, 'Task closed'); }}>Close</ActionButton>}
                    {mayReopen && !reopening && <ActionButton size="sm" variant="link" disabled={busy} onClick={reopen} data-testid="intel-task-reopen">Reopen</ActionButton>}
                </span>
            </div>
            {mayReopen && reopening && (
                <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (endsAt) void run('intel:reopen_task', { taskId: t.id, windowEndsAt: endsAt }, 'Task reopened'); }} data-testid="intel-task-reopen-form">
                    <Field label="Its window has passed. It ends">
                        <TextInput type="datetime-local" value={ends} onChange={(e) => setEnds(e.target.value)} />
                    </Field>
                    <ActionButton type="submit" size="sm" variant="primary" loading={busy} disabled={endsAt === null}>Reopen</ActionButton>
                    <ActionButton size="sm" variant="ghost" onClick={() => { setReopening(false); setEnds(''); }}>Cancel</ActionButton>
                </form>
            )}
            <h3 className="mt-2.5 text-[15px] font-semibold leading-[1.4] text-ink">{t.question}</h3>
            {t.detail && <p className="mt-1.5 text-[13px] leading-[1.55] text-mute">{t.detail}</p>}
            {(t.subject || t.place) && (
                <div className="mt-2.5 flex flex-wrap items-center gap-3">
                    {t.subject && <SubjectChip subject={{ id: t.subject.id, handle: t.subject.handle, kind: t.subject.kind }} density="inline" />}
                    {t.place && <MonoLabel size="xs" tone="mute"><i className="fa-solid fa-location-dot mr-1" aria-hidden="true" />{t.place.path ?? t.place.name ?? t.place.text}</MonoLabel>}
                </div>
            )}
            {rail && (
                <WindowRail
                    className="mt-3.5"
                    startsAt={t.windowStartsAt}
                    segments={[{ key: 'window', label: 'Open', endsAt: rail, tone: 'warn' }]}
                    now={now}
                    caption="Window"
                    remaining={left ? `Closes in ${left}` : undefined}
                    label={left ? `The task's window closes in ${left}.` : "The task's window has passed."}
                    data-testid="intel-task-window"
                />
            )}
            {(onIt || answered) && (
                <dl className="mt-3.5 flex flex-wrap gap-x-8 gap-y-2.5">
                    {onIt && (
                        <div className="flex min-w-0 flex-col gap-1.5">
                            <MonoLabel as="dt" size="xs" tone="faint">On it</MonoLabel>
                            <dd className="flex flex-wrap items-center gap-1.5" data-testid="intel-task-takers">
                                {t.takenBy.map((p) => <MemberChip key={p.id} person={{ id: p.id, name: p.name, avatarUrl: p.avatarUrl }} density="inline" />)}
                                {t.takers > t.takenBy.length && <MonoLabel size="xs" tone="faint">{`+${(t.takers - t.takenBy.length).toLocaleString('en-GB')}`}</MonoLabel>}
                            </dd>
                        </div>
                    )}
                    {answered && (
                        <div className="flex min-w-0 flex-col gap-1.5">
                            <MonoLabel as="dt" size="xs" tone="faint">Filed against it</MonoLabel>
                            <dd className="text-[12.5px] text-ink-2" data-testid="intel-task-answers">{answered}</dd>
                        </div>
                    )}
                </dl>
            )}
            {open && can('intel:create') && (
                <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-line-2 pt-3.5">
                    {!t.takenByMe && (
                        <ActionButton size="sm" variant="primary" disabled={busy} onClick={() => { void run('intel:take_task', { taskId: t.id }, "You're on it", true); }} icon={<i className="fa-solid fa-hand text-[10px]" aria-hidden="true" />}>{"I'll take a look"}</ActionButton>
                    )}
                    {t.takenByMe && <MonoLabel size="xs" tone="ok"><i className="fa-solid fa-check mr-1" aria-hidden="true" />{"You're on it"}</MonoLabel>}
                    {/* The taker's own name comes off an open task (intel:leave_task, intel:create). */}
                    {t.takenByMe && (
                        <ActionButton size="sm" variant="link" disabled={busy} onClick={() => { void run('intel:leave_task', { taskId: t.id }, 'Your name is off the task', false); }} data-testid="intel-task-leave">Not me after all</ActionButton>
                    )}
                    {quickAnswers && (
                        <>
                            <span aria-hidden="true" className="mx-1 h-4 w-px bg-line" />
                            <ActionButton size="sm" variant="ghost" disabled={busy} onClick={() => quick("They're still there.")} icon={<i className="fa-solid fa-eye text-[10px]" aria-hidden="true" />}>{"They're still there"}</ActionButton>
                            <ActionButton size="sm" variant="ghost" disabled={busy} onClick={() => quick('Lane was clear.')} icon={<i className="fa-solid fa-check text-[10px]" aria-hidden="true" />}>Lane was clear</ActionButton>
                            <ActionButton size="sm" variant="link" className="ml-auto" disabled={busy} onClick={() => onFile(against)} data-testid="intel-task-full-report">File a full report</ActionButton>
                        </>
                    )}
                    {!quickAnswers && (
                        <ActionButton size="sm" variant="ghost" disabled={busy} onClick={() => onFile(against)} icon={<i className="fa-solid fa-file-shield text-[10px]" aria-hidden="true" />}>File against this task</ActionButton>
                    )}
                </div>
            )}
        </Panel>
    );
}

/**
 * A verifier's open asks for eyes (`intel_eyes`, on subjects they can read), newest first, under their subjects (the page
 * shown, `eyesBySubject`), every one reachable a page at a time. Each ask names who asked (MemberChip). Drawn only while
 * some wait.
 */
function EyesRequested({ onAnswer }: { onAnswer: (e: IntelEyesRow) => void }) {
    const { addToast } = useNotification();
    const baseId = useId();
    const headRef = useRef<HTMLHeadingElement>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const load = useCallback(async (cursor: string | null) => {
        const d = await readIntel<EyesRead>(`intel_eyes${cursor ? `&before=${encodeURIComponent(cursor)}` : ''}`);
        if (!Array.isArray(d.intelEyes)) throw new Error('intel_eyes unreadable');
        return { rows: d.intelEyes, next: d.intelEyesNext ?? null };
    }, []);
    const pages = useCursorPages<IntelEyesRow, string>(load, 'eyes');
    const { refresh, reload } = pages;
    useIntelRefresh(refresh, 'intel');
    const dismiss = async (e: IntelEyesRow) => {
        setBusy(e.id);
        try {
            await intelAct('intel:dismiss_eyes', { eyesId: e.id });
            addToast('Dismissed', null, '', { variant: 'success' });
            reload();
        } catch (err) {
            addToast(wordsOf(err, "That didn't go through. Try again."), null, '', { variant: 'error' });
        } finally {
            setBusy(null);
        }
    };
    // Nothing waits (or the first read is still out): no section. A failed read says so, never a confident empty.
    if (pages.page === 1 && pages.rows.length === 0 && pages.status !== 'error' && !pages.hasOlder) return null;
    const groups = eyesBySubject(pages.rows);
    return (
        <section aria-labelledby={`${baseId}-eyes`} className="flex flex-col gap-2" data-testid="intel-eyes">
            <Panel padding="sm">
                <div className="flex items-baseline gap-3">
                    <h3 id={`${baseId}-eyes`} ref={headRef} tabIndex={-1} className="font-mono text-[10.5px] font-bold uppercase tracking-[0.16em] text-accent">Asks for eyes</h3>
                    <MonoLabel size="xs" tone="faint" className="ml-auto">Newest first</MonoLabel>
                </div>
                {pages.status === 'error' && <Unavailable what={pages.rows.length > 0 ? 'the next page' : 'the asks for eyes'} onRetry={pages.retry} />}
                <ul key={pages.page} className="sf-stagger mt-3 flex flex-col divide-y divide-line-2">
                    {groups.map((g) => (
                        <li key={g.subject.id} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0" data-testid="intel-eyes-group">
                            <SubjectChip subject={{ id: g.subject.id, handle: g.subject.handle, kind: g.subject.kind }} density="inline" />
                            <ul aria-label={`Asks on ${g.subject.handle}`} className="flex flex-col gap-2.5 sm:pl-3">
                                {g.asks.map((e) => (
                                    <li key={e.id} className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:gap-3" data-testid="intel-eyes-row">
                                        <span className="flex shrink-0 items-center gap-2 sm:w-[168px]">
                                            {e.askedBy && <MemberChip person={{ id: e.askedBy.id, name: e.askedBy.name, avatarUrl: e.askedBy.avatarUrl }} density="inline" />}
                                            <MonoLabel size="xs" tone="faint">{formatRelativeTime(e.askedAt)}</MonoLabel>
                                        </span>
                                        <span className="min-w-0 text-[13px] leading-[1.5] text-ink-2 sm:flex-1">{e.note}</span>
                                        <span className="flex shrink-0 items-center gap-2">
                                            <ActionButton size="sm" variant="ghost" disabled={busy !== null} onClick={() => onAnswer(e)}>Answer</ActionButton>
                                            <ActionButton size="sm" variant="link" loading={busy === e.id} disabled={busy !== null} onClick={() => { void dismiss(e); }}>Dismiss</ActionButton>
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </li>
                    ))}
                </ul>
            </Panel>
            {(pages.hasOlder || pages.page > 1) && pages.status !== 'error' && (
                <Pager
                    page={pages.page}
                    pages={null}
                    hasNext={pages.hasOlder}
                    busy={pages.status === 'loading'}
                    noun="asks"
                    nounOne="ask"
                    order="newest first"
                    words="time"
                    onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                    focusRef={headRef}
                    label="Asks for eyes pages"
                />
            )}
        </section>
    );
}

/** Ask for eyes (intel:view): a subject this member can read, and what they need eyes on. The officers are told. */
export function AskEyesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
    const { addToast } = useNotification();
    const discardQuestion = useDiscardQuestion();
    const [about, setAbout] = useState<SubjectPick>(NO_SUBJECT);
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const ready = about.picked !== null && note.trim() !== '';
    const close = () => { setAbout(NO_SUBJECT); setNote(''); setProblem(null); setBusy(false); onClose(); };
    const submit = async () => {
        if (!ready || !about.picked) return;
        setBusy(true);
        try {
            await intelAct('intel:ask_for_eyes', { subjectId: about.picked.id, note: note.trim() });
            addToast('Asked for eyes', <i className="fa-solid fa-eye" />, '', { variant: 'success', description: 'The officers who review intel are told.' });
            close();
        } catch (err) {
            setProblem(wordsOf(err, "That wasn't sent. Try again."));
            setBusy(false);
        }
    };
    return (
        <Modal
            open={open}
            onClose={close}
            title="Ask for eyes"
            dirty={about.picked !== null || about.handle !== '' || note !== ''}
            confirmDiscard={discardQuestion}
            consequence="Ask the officers to have someone look at a subject."
            size="confirm"
            onSubmit={() => { void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={close}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={busy} disabled={!ready}>Ask</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <SubjectPicker value={about} onChange={setAbout} readsIndex typed={false} label="Who" showFileLine={false} testId="intel-eyes-subject" />
                <Field label="What you need eyes on">
                    <TextInput value={note} onChange={(e) => setNote(e.target.value)} maxLength={INTEL_EYES_NOTE_MAX} />
                </Field>
                {problem && <p role="alert" className="text-[12.5px] text-risk">{problem}</p>}
            </div>
        </Modal>
    );
}
