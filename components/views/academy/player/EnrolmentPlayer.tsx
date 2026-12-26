import React, { useMemo, useRef, useState } from 'react';
import { academyErrWords } from '../academyRefusal';
import { prefersReducedMotion } from '../../../../lib/motion';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ActionButton, Field, TextArea, TwoTrackBar } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { usePendingAct } from '../../../shared/ui/surface/usePendingAct';
import { usePressedAgain } from '../../../shared/ui/surface/usePressedAgain';
import { LESSON_NOTE_MAX } from '../../../../lib/academy';
import { academyCourseLink } from '../../../../lib/academyLinks';
import type { AcademyEnrolmentRecord } from '../../../../lib/academyReads';
import { LessonBodyReader } from '../LessonRichText';
import { AcademyCard, AcademyUnavailable, PersonChip } from '../learning/learningParts';
import { lessonLengthWords, lessonMinutesShort } from '../learning/learningModel';
import { RecordFrame, RecordState } from '../record/recordParts';
import { placeClick, useRecordAct } from '../record/useRecordAct';
import { useAcademyRecord } from '../record/useAcademyRecord';
import WithdrawDialog from './WithdrawDialog';
import {
    embedUrlOf, endingLadder, isLive, isOwnEnrolment, landEnrolment, nextLessonId, resumeLessonId, tracksOf, WITHDRAW_WORDS,
    type LadderStep,
} from './playerModel';

/**
 * The player: the three panes kept. The header carries TwoTrackBar. Left: the modules and their lessons, then the
 * competencies with their verdict and the instructor's note. Centre: the lesson, "Mark complete and continue", and My
 * notes. How this ends, the three steps named; and what you were told about it, only on your own enrolment. It reads
 * `academy_enrolment` and nothing else; the member's inbox relay reads it again. The learner's controls are drawn only on
 * their own live enrolment; anyone else the reader admits reads it.
 */
export default function EnrolmentPlayer({ id }: { id: string }) {
    const { openAcademy } = useNavActions();
    const { read, reload, againFailed } = useAcademyRecord('academy_enrolment', id, landEnrolment);
    const title = read.status === 'ready' ? read.record.course.title : 'Enrolment';
    const crumbs = [{ label: 'Learning', onClick: () => openAcademy('learning') }, { label: title }];
    return (
        <RecordFrame crumbs={crumbs} data-testid="academy-enrolment" busy={read.status === 'loading'} againFailed={read.status === 'ready' && againFailed}>
            {read.status === 'ready'
                ? <Player key={read.record.id} e={read.record} reload={reload} />
                : <RecordState state={read.status} what="this enrolment" onRetry={reload} />}
        </RecordFrame>
    );
}

const STATUS_WORDS: Record<string, string> = { enrolled: 'Enrolled', in_progress: 'In progress', completed: 'Completed', withdrawn: 'Withdrawn' };

/**
 * Scrolls a pane's top into view unless it already sits in the upper half of what scrolls it (the record's own scroller,
 * else the window). Beside the outline at lg it rarely moves; below lg, or far down a long lesson, it comes up.
 */
function revealPane(el: HTMLElement): void {
    if (typeof el.scrollIntoView !== 'function') return; // jsdom has none
    let view = { top: 0, height: window.innerHeight };
    for (let p = el.parentElement; p; p = p.parentElement) {
        const y = getComputedStyle(p).overflowY;
        if (y === 'auto' || y === 'scroll') {
            const r = p.getBoundingClientRect();
            view = { top: r.top, height: r.height };
            break;
        }
    }
    const top = el.getBoundingClientRect().top;
    if (top >= view.top && top <= view.top + view.height / 2) return;
    el.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
}

function Player({ e: served, reload }: { e: AcademyEnrolmentRecord; reload: () => void }) {
    const { currentUser } = useAuth();
    const { rpcAction } = useData();
    const { openAcademy } = useNavActions();
    const { addToast } = useNotification();
    // A tick stands from the press, the next lesson open at once, until a read that began after the answer lands; a refusal
    // takes it back. The member's own ticks alone: what is judged, awarded and told is the record's.
    const ticks = usePendingAct<boolean>({ slice: served, send: rpcAction });
    const { pending: painted } = ticks;
    const e = useMemo<AcademyEnrolmentRecord>(() => (painted.size === 0 ? served : {
        ...served,
        lessons: served.lessons.map((l) => {
            const on = painted.get(String(l.id));
            return on === undefined || on === (l.tickedAt !== null) ? l : { ...l, tickedAt: on ? '' : null };
        }),
    }), [served, painted]);
    // The next lesson's own button stands where the press was: a double click ticks one lesson.
    const pressedAgain = usePressedAgain();
    const tick = async (lessonId: number, completed: boolean, next: number | null) => {
        if (pressedAgain('tick')) return;
        if (next !== null) pick(next);
        const res = await ticks.act({
            key: String(lessonId), paint: completed, action: 'academy:mark_lesson', payload: { enrollmentId: served.id, lessonId, completed }, reconcile: reload,
        });
        if (res.ok) return;
        // Refused: a learner still on the lesson the press moved them to is put back on the one they ticked.
        if (next !== null && activeIdRef.current === next) pick(lessonId);
        addToast(academyErrWords(new Error(res.words)) ?? res.words, null, '', { variant: 'error' });
    };
    const own = isOwnEnrolment(e, currentUser?.id as number | undefined);
    const live = isLive(e);
    const tracks = tracksOf(e);
    const [activeId, setActiveId] = useState<number | null>(() => resumeLessonId(e));
    // The lesson on screen as the last pick left it (a refused tick reads it after its await).
    const activeIdRef = useRef(activeId);
    // Each lesson's note as typed and not yet saved: moving to another lesson and back opens it again.
    const [drafts] = useState(() => new Map<number, string>());
    const paneRef = useRef<HTMLDivElement>(null);
    // A lesson picked in the list, or the next one after a tick, is shown with its top in view: the pane's top does not
    // move when its lesson changes, so it is brought up now if it sits off screen.
    const pick = (lessonId: number) => {
        activeIdRef.current = lessonId;
        setActiveId(lessonId);
        if (paneRef.current) revealPane(paneRef.current);
    };
    const active = e.lessons.find((l) => l.id === activeId) ?? e.lessons[0] ?? null;
    const runWords = e.run.isImplicit ? 'Self-paced' : e.run.title;
    return (
        <div className="flex flex-col gap-4" data-testid="course-player" data-own={own ? 'yes' : 'no'}>
            <section className="flex flex-col gap-3 rounded-[12px] border border-line bg-panel px-4 py-3.5 md:flex-row md:items-center md:gap-6 md:px-5" aria-label="Where you are">
                <div className="flex min-w-0 flex-col gap-1 md:w-[280px] md:flex-none">
                    <a
                        href={academyCourseLink(e.course.id)}
                        onClick={placeClick(() => openAcademy(null, { record: { kind: 'course', id: e.course.id } }))}
                        className="text-[15px] font-bold leading-tight text-ink hover:text-accent wrap-break-word"
                    >
                        {e.course.title}
                    </a>
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[10.5px] uppercase tracking-[0.08em] text-mute">
                        <span>{runWords}</span>
                        <span aria-hidden="true">·</span>
                        <span data-testid="enrolment-status">{STATUS_WORDS[e.status] ?? e.status}</span>
                        {!own && <><span aria-hidden="true">·</span><PersonChip person={e.learner} /></>}
                    </p>
                </div>
                <TwoTrackBar read={tracks.read} judged={tracks.judged} className="min-w-0 flex-1" />
            </section>

            {/* The lesson comes first in the page's order (1e, 13a): below lg it leads the one column, so Resume opens on the
                lesson, not the outline; from lg each column is placed, the outline left, the lesson beside it. */}
            <div className="grid min-w-0 gap-4 lg:grid-cols-[260px_minmax(0,1fr)] lg:items-start xl:grid-cols-[260px_minmax(0,1fr)_300px]">
                <div ref={paneRef} className="flex min-w-0 scroll-mt-4 flex-col gap-4 lg:col-start-2 lg:row-start-1" data-testid="player-lesson-column">
                    {active
                        ? <LessonPane key={active.id} e={e} lessonId={active.id} canTick={own && live} onTick={(lessonId, completed, next) => { void tick(lessonId, completed, next); }} onNext={pick} />
                        : <AcademyCard title="Lessons" icon="fa-book-open"><p className="px-4 py-4 text-[13px] text-ink-2">No lessons.</p></AcademyCard>}
                    {active && own && e.status !== 'withdrawn' && <MyNotes key={`notes-${active.id}`} e={e} lessonId={active.id} reload={reload} drafts={drafts} />}
                    {active && own && e.status === 'withdrawn' && <MyNoteKept e={e} lessonId={active.id} />}
                </div>
                <div className="flex min-w-0 flex-col gap-4 lg:col-start-1 lg:row-span-2 lg:row-start-1 xl:row-span-1">
                    <LessonsCard e={e} activeId={active?.id ?? null} onPick={pick} />
                    <CompetenciesCard e={e} />
                </div>
                <div className="flex min-w-0 flex-col gap-4 lg:col-start-2 xl:col-start-3 xl:row-start-1">
                    <EndingCard e={e} />
                    {own && live && <LeaveCard e={e} reload={reload} />}
                    {own && <ToldCard e={e} />}
                </div>
            </div>
        </div>
    );
}

// ── Left: the lessons, then the competencies ─────────────────────────────────────────────────────────────────────

function LessonsCard({ e, activeId, onPick }: { e: AcademyEnrolmentRecord; activeId: number | null; onPick: (id: number) => void }) {
    const modules = useMemo(() => {
        const out: Array<{ id: number; title: string; lessons: AcademyEnrolmentRecord['lessons'] }> = [];
        for (const l of e.lessons) {
            const m = out.find((x) => x.id === l.moduleId);
            if (m) m.lessons.push(l); else out.push({ id: l.moduleId, title: l.moduleTitle, lessons: [l] });
        }
        return out;
    }, [e.lessons]);
    if (modules.length === 0) return null;
    return (
        <AcademyCard title="Lessons" icon="fa-book-open" aside={`${modules.length.toLocaleString('en-GB')} ${modules.length === 1 ? 'module' : 'modules'}`} data-testid="player-lessons">
            <nav aria-label="Lessons" className="flex flex-col py-1.5">
                {modules.map((m, i) => (
                    <div key={m.id} className="flex flex-col">
                        <p className="px-4 pb-1 pt-2.5 font-mono text-[9.5px] font-semibold uppercase tracking-[0.14em] text-faint">{`Module ${i + 1} · ${m.title}`}</p>
                        {m.lessons.map((l) => {
                            const on = l.id === activeId;
                            const ticked = l.tickedAt !== null;
                            const length = lessonMinutesShort(l.minutes, l.requiredMinutes);
                            return (
                                <button
                                    key={l.id}
                                    type="button"
                                    aria-current={on ? 'true' : undefined}
                                    data-testid="player-lesson"
                                    data-ticked={ticked ? 'yes' : 'no'}
                                    onClick={() => onPick(l.id)}
                                    className={cx('flex min-h-11 items-center gap-2.5 px-4 py-1.5 text-left lg:min-h-0', on ? 'bg-accent-soft' : 'hover:bg-well/50')}
                                >
                                    <i className={cx('fa-solid w-3 text-[11px]', ticked ? 'fa-circle-check text-ok' : on ? 'fa-circle-dot text-accent' : 'fa-circle text-line-strong')} aria-hidden="true" />
                                    <span className={cx('min-w-0 flex-1 text-[12.5px] leading-snug wrap-break-word', on ? 'font-semibold text-ink' : 'text-ink-2')}>
                                        {l.title}
                                        {ticked && <span className="sr-only"> (ticked)</span>}
                                    </span>
                                    {length !== null && <span className="font-mono text-[10px] tabular-nums text-faint">{length}</span>}
                                </button>
                            );
                        })}
                    </div>
                ))}
            </nav>
        </AcademyCard>
    );
}

const VERDICT_WORDS = { competent: 'Competent', not_yet_competent: 'Not yet' } as const;

function CompetenciesCard({ e }: { e: AcademyEnrolmentRecord }) {
    if (e.status === 'withdrawn') {
        return (
            <AcademyCard title="Competencies" icon="fa-clipboard-check" data-testid="player-competencies">
                <p className="px-4 py-3.5 text-[12.5px] text-mute">No verdicts while you are withdrawn.</p>
            </AcademyCard>
        );
    }
    return (
        <AcademyCard title="Competencies" icon="fa-clipboard-check" aside={e.competencies.length.toLocaleString('en-GB')} data-testid="player-competencies">
            <ul className="flex flex-col">
                {e.competencies.length === 0 && <li className="px-4 py-3 text-[12.5px] text-mute">Nothing is judged.</li>}
                {e.competencies.map((c) => (
                    <li key={c.outcomeId} data-testid="player-competency" data-verdict={c.verdict ?? 'none'} className="flex flex-col gap-1 border-b border-line-2 px-4 py-2.5 last:border-b-0">
                        <span className="flex items-start gap-2">
                            <i className={cx('fa-solid mt-0.5 text-[10px]', c.verdict === 'competent' ? 'fa-circle-check text-ok' : c.verdict === 'not_yet_competent' ? 'fa-circle-xmark text-warn' : 'fa-circle text-line-strong')} aria-hidden="true" />
                            <span className="min-w-0 flex-1 text-[12.5px] leading-snug text-ink wrap-break-word">{c.title}</span>
                        </span>
                        <span className="pl-[18px] font-mono text-[10px] uppercase tracking-[0.06em] text-mute">{c.verdict ? VERDICT_WORDS[c.verdict] : 'Not assessed'}</span>
                        {c.note && <q data-capture="classified" className="pl-[18px] text-[12px] italic leading-relaxed text-ink-2 wrap-break-word">{c.note}</q>}
                        {c.beforeNotes && <span className="pl-[18px] text-[11.5px] text-faint">Assessed before notes were kept.</span>}
                    </li>
                ))}
            </ul>
        </AcademyCard>
    );
}

// ── Centre: the lesson and My notes ──────────────────────────────────────────────────────────────────────────────

function LessonPane({ e, lessonId, canTick, onTick, onNext }: {
    e: AcademyEnrolmentRecord; lessonId: number; canTick: boolean;
    onTick: (lessonId: number, completed: boolean, next: number | null) => void;
    onNext: (id: number) => void;
}) {
    const at = e.lessons.findIndex((l) => l.id === lessonId);
    const lesson = e.lessons[at];
    const moduleNo = [...new Set(e.lessons.slice(0, at + 1).map((l) => l.moduleId))].length;
    const inModule = e.lessons.slice(0, at + 1).filter((l) => l.moduleId === lesson.moduleId).length;
    const embed = embedUrlOf(lesson.videoUrl);
    const ticked = lesson.tickedAt !== null;
    const next = nextLessonId(e, lessonId);
    return (
        <article className="min-w-0 overflow-hidden rounded-[11px] border border-line bg-panel" data-testid="player-lesson-pane" aria-labelledby="player-lesson-title">
            <div className="flex flex-col gap-2 px-4 pb-3 pt-4 md:px-5">
                <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-accent">
                    {`Module ${moduleNo} · Lesson ${inModule} · ${lessonLengthWords(lesson.minutes, lesson.requiredMinutes)}`}
                </p>
                <h2 id="player-lesson-title" className="text-[19px] font-bold leading-tight text-ink wrap-break-word">{lesson.title}</h2>
            </div>
            {embed && (
                <div className="mx-4 mb-3 aspect-video overflow-hidden rounded-lg border border-line bg-well md:mx-5">
                    <iframe src={embed} title={lesson.title} className="h-full w-full" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" />
                </div>
            )}
            {lesson.videoUrl && !embed && (
                <a href={lesson.videoUrl} target="_blank" rel="noopener noreferrer" className="mx-4 mb-3 inline-flex items-center gap-2 text-[13px] font-semibold text-accent hover:underline md:mx-5">
                    <i className="fa-solid fa-play text-[11px]" aria-hidden="true" />Watch the video
                </a>
            )}
            <div className="px-4 pb-4 md:px-5" data-capture="classified">
                <LessonBodyReader value={lesson.content} />
                {!lesson.content && !lesson.videoUrl && <p className="text-[13px] text-mute">This lesson has no text yet.</p>}
            </div>
            {canTick && (
                <div className="flex flex-wrap items-center gap-2 border-t border-line-2 px-4 py-3 md:px-5">
                    {ticked
                        ? (
                            <>
                                <span className="mr-auto inline-flex items-center gap-1.5 text-[12.5px] text-ok"><i className="fa-solid fa-circle-check text-[11px]" aria-hidden="true" />Ticked</span>
                                <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => onTick(lessonId, false, null)}>Untick</ActionButton>
                                {next !== null && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => onNext(next)}>Next lesson</ActionButton>}
                            </>
                        )
                        : (
                            <>
                                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => onTick(lessonId, true, null)}>Mark complete</ActionButton>
                                {next !== null && <ActionButton variant="primary" size="sm" className="max-md:min-h-11" onClick={() => onTick(lessonId, true, next)}>Mark complete and continue</ActionButton>}
                            </>
                        )}
                </div>
            )}
        </article>
    );
}

function MyNotes({ e, lessonId, reload, drafts }: { e: AcademyEnrolmentRecord; lessonId: number; reload: () => void; drafts: Map<number, string> }) {
    const fmt = useFormatDate();
    const saved = e.mine?.notes.find((n) => n.lessonId === lessonId) ?? null;
    const [body, setBody] = useState(() => drafts.get(lessonId) ?? saved?.body ?? '');
    const typeBody = (next: string) => { drafts.set(lessonId, next); setBody(next); };
    const settled = (ok: boolean) => { if (ok) drafts.delete(lessonId); return ok; };
    // A save that stood drops the draft only while it still holds what was sent: what was typed while it was out is kept.
    const save = () => {
        const sent = body;
        void run('save', 'academy:save_lesson_note', { lessonId, body: trimmed }, 'Note saved.').then((ok) => {
            if (ok && (drafts.get(lessonId) ?? sent) === sent) drafts.delete(lessonId);
            return ok;
        });
    };
    const { busy, run } = useRecordAct(reload);
    const trimmed = body.trim();
    const changed = trimmed !== (saved?.body ?? '');
    const tooLong = [...trimmed].length > LESSON_NOTE_MAX;
    return (
        <AcademyCard title="My notes" icon="fa-pen" aside={saved ? `Saved ${fmt(saved.updatedAt)}` : null} data-testid="my-notes">
            <div className="flex flex-col gap-2.5 px-4 py-3.5">
                <Field label="Your note on this lesson" error={tooLong ? 'A note is 1 to 4,000 characters.' : undefined}>
                    <TextArea value={body} onChange={(ev: React.ChangeEvent<HTMLTextAreaElement>) => typeBody(ev.target.value)} data-capture="classified" maxLength={LESSON_NOTE_MAX + 200} />
                </Field>
                <div className="flex flex-wrap items-center justify-end gap-2">
                    {saved && (
                        <ActionButton variant="link" size="sm" className="max-md:min-h-11" loading={busy === 'delete'}
                            onClick={() => void run('delete', 'academy:delete_lesson_note', { lessonId }, 'Note deleted.').then((ok) => { if (settled(ok)) setBody(''); })}>
                            Delete note
                        </ActionButton>
                    )}
                    {changed && trimmed !== '' && !tooLong && (
                        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={busy === 'save'}
                            onClick={save}>
                            Save note
                        </ActionButton>
                    )}
                </div>
            </div>
        </AcademyCard>
    );
}

/** Reading 9: a withdrawn learner's note on this lesson, read-only (no save or delete while withdrawn); nothing when none. */
function MyNoteKept({ e, lessonId }: { e: AcademyEnrolmentRecord; lessonId: number }) {
    const fmt = useFormatDate();
    const saved = e.mine?.notes.find((n) => n.lessonId === lessonId) ?? null;
    if (!saved) return null;
    return (
        <AcademyCard title="My notes" icon="fa-pen" aside={`Saved ${fmt(saved.updatedAt)}`} data-testid="my-notes-kept">
            <p className="whitespace-pre-wrap wrap-break-word px-4 py-3.5 text-[13px] leading-relaxed text-ink-2" data-capture="classified">{saved.body}</p>
        </AcademyCard>
    );
}

// ── Right: how this ends, if you leave, what you were told ───────────────────────────────────────────────────────

const STEP_TONE: Record<LadderStep['state'], { ring: string; ink: string }> = {
    done: { ring: 'border-ok/40 bg-ok/10 text-ok', ink: 'text-ok' },
    now: { ring: 'border-accent-line bg-accent-soft text-accent', ink: 'text-accent' },
    warn: { ring: 'border-warn/40 bg-warn/10 text-warn', ink: 'text-warn' },
    waiting: { ring: 'border-line bg-well text-faint', ink: 'text-mute' },
};

function EndingCard({ e }: { e: AcademyEnrolmentRecord }) {
    const fmt = useFormatDate();
    if (e.status === 'withdrawn') {
        return (
            <AcademyCard title="How this ends" icon="fa-flag-checkered" data-testid="ending-ladder">
                <p className="px-4 py-3.5 text-[12.5px] text-ink-2">{`You withdrew. ${WITHDRAW_WORDS}`}</p>
            </AcademyCard>
        );
    }
    const steps = endingLadder(e);
    return (
        <AcademyCard title="How this ends" icon="fa-flag-checkered" data-testid="ending-ladder">
            <ol className="flex flex-col gap-3.5 px-4 py-3.5">
                {steps.map((s, i) => {
                    const tone = STEP_TONE[s.state];
                    return (
                        <li key={s.key} data-testid="ending-step" data-step={s.key} data-state={s.state} className="flex gap-3">
                            <span className={cx('flex h-6 w-6 flex-none items-center justify-center rounded-full border font-mono text-[11px] font-bold', tone.ring)} aria-hidden="true">
                                {s.state === 'done' ? <i className="fa-solid fa-check text-[10px]" /> : i + 1}
                            </span>
                            <span className="flex min-w-0 flex-1 flex-col gap-1">
                                <span className="text-[12.5px] font-semibold leading-snug text-ink">{s.label}</span>
                                <span className={cx('text-[12px] leading-snug', tone.ink)}>{s.words}</span>
                                {s.act && (
                                    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11.5px] text-mute">
                                        {s.act.by && <PersonChip person={s.act.by} />}
                                        <span>{fmt.date(s.act.at)}</span>
                                    </span>
                                )}
                                {s.issuers?.state === 'unavailable' && <AcademyUnavailable what="who can issue it" className="px-0 py-1" />}
                                {s.issuers?.state === 'ok' && s.issuers.data.people.length > 0 && (
                                    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11.5px] text-mute" data-testid="ending-issuers">
                                        {s.issuers.data.people.map((p) => <PersonChip key={p.id} person={p} />)}
                                        {s.issuers.data.more && <span>and others</span>}
                                        <span>can issue it</span>
                                    </span>
                                )}
                            </span>
                        </li>
                    );
                })}
            </ol>
        </AcademyCard>
    );
}

function LeaveCard({ e, reload }: { e: AcademyEnrolmentRecord; reload: () => void }) {
    const [open, setOpen] = useState(false);
    const { busy, run } = useRecordAct(reload);
    return (
        <AcademyCard title="If you leave" icon="fa-door-open" data-testid="leave-card">
            <div className="flex flex-col gap-2.5 px-4 py-3.5">
                <p className="text-[12.5px] leading-relaxed text-ink-2">{WITHDRAW_WORDS}</p>
                <ActionButton variant="ghost" size="sm" className="self-start max-md:min-h-11" onClick={() => setOpen(true)}>Withdraw</ActionButton>
            </div>
            <WithdrawDialog
                open={open}
                courseTitle={e.course.title}
                busy={busy === 'withdraw'}
                onCancel={() => setOpen(false)}
                onConfirm={() => void run('withdraw', 'academy:withdraw_enrollment', { enrollmentId: e.id }, "You've withdrawn.").then((ok) => { if (ok) setOpen(false); })}
            />
        </AcademyCard>
    );
}

function ToldCard({ e }: { e: AcademyEnrolmentRecord }) {
    const fmt = useFormatDate();
    const mine = e.mine;
    if (!mine) return null;
    return (
        <AcademyCard title="What you were told" icon="fa-bell" aside={mine.toldMeta.saturated ? `Newest ${mine.toldMeta.cap.toLocaleString('en-GB')}` : mine.told.length.toLocaleString('en-GB')} data-testid="told-list">
            <ul className="flex flex-col">
                {mine.told.length === 0 && <li className="px-4 py-3 text-[12.5px] text-mute">Nothing yet.</li>}
                {mine.told.map((t) => (
                    <li key={t.id} data-testid="told-row" className="flex flex-col gap-0.5 border-b border-line-2 px-4 py-2.5 last:border-b-0">
                        <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-faint">{fmt(t.at)}</span>
                        <span className="text-[12.5px] leading-snug text-ink-2 wrap-break-word">{t.title}</span>
                    </li>
                ))}
            </ul>
        </AcademyCard>
    );
}
