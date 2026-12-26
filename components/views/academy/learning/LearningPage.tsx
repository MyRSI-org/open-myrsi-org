import React, { useRef, useState } from 'react';
import { academyErrWords } from '../academyRefusal';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useNow } from '../../../../hooks/useNow';
import { ActionButton, TwoTrackBar } from '../../../shared/ui';
import InlineAsk from '../../../shared/ui/surface/InlineAsk';
import { cx } from '../../../shared/ui/surface/cx';
import { RSVP_WORDS, type AcademyRsvp } from '../../../../lib/academy';
import type { AcademyAskLine, AcademyDateRun, AcademyLearning, AcademyResume, AcademyWatchLine } from '../../../../lib/academyReads';
import { AcademyCard, AcademySkeleton, AcademyUnavailable, PersonChip } from './learningParts';
import { answerWords, askStateWords, askedWords, heldWords, lessonLengthWords } from './learningModel';
import { useAcademyLearning } from './useAcademyLearning';

/**
 * Learning: one screen that answers "what am I meant to be doing?". The lesson you stopped at, by name, with its length,
 * the instructor and the two tracks; then the dates that want an answer (each dated run you are on, "I'll be there" or
 * "Can't make it", and the intakes you asked to hear about); your asks with the instructor's words; what you hold
 * ("Review due Oct", "Needs review"); what you finished, the withdrawn kept out of the way. Self-paced courses never
 * appear on the calendar. It reads `academy_learning` and nothing else; each band fails to Unavailable on its own, and a
 * band says "none" only on a read that succeeded. A control the member may not use is not drawn: answers close once a run
 * has started.
 */
const DAY_MS = 86_400_000;

/** The refusal's own words, never its support reference. */
const errWords = academyErrWords;

export default function LearningPage() {
    const { read, reload, againFailed } = useAcademyLearning();
    if (read.status === 'loading') {
        return (
            <div className="flex flex-col gap-4" data-testid="academy-learning" aria-busy="true">
                <AcademyCard title="Pick up where you stopped" icon="fa-play"><AcademySkeleton rows={3} label="Loading where you stopped" /></AcademyCard>
                <AcademyCard title="On your calendar" icon="fa-calendar-day"><AcademySkeleton rows={2} label="Loading your dates" /></AcademyCard>
            </div>
        );
    }
    if (read.status === 'error') {
        return (
            <div className="rounded-[11px] border border-line bg-panel" data-testid="academy-learning">
                <AcademyUnavailable what="your learning" onRetry={reload} data-testid="learning-unavailable" />
            </div>
        );
    }
    return (
        <>
            {againFailed && <p role="status" className="mb-3 text-[12.5px] text-warn" data-testid="learning-again-failed">{"Couldn't read your learning again. What you see may be out of date."}</p>}
            <LearningBody learning={read.learning} reload={reload} />
        </>
    );
}

function LearningBody({ learning, reload }: { learning: AcademyLearning; reload: () => void }) {
    const { openAcademy, openMe } = useNavActions();
    return (
        <div className="flex flex-col gap-4" data-testid="academy-learning">
            <ResumeBand
                band={learning.resume}
                reload={reload}
                onResume={(id) => openAcademy(null, { record: { kind: 'enrolment', id } })}
                onOutline={(id) => openAcademy(null, { record: { kind: 'course', id } })}
                onBrowse={() => openAcademy('catalogue')}
            />
            <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
                <CalendarBand band={learning.dates} reload={reload} onOpenCourse={(id) => openAcademy(null, { record: { kind: 'course', id } })} onOpenEnrolment={(id) => openAcademy(null, { record: { kind: 'enrolment', id } })} />
                <div className="flex min-w-0 flex-col gap-4 lg:w-[340px] lg:flex-none">
                    <AsksBand band={learning.asks} reload={reload} />
                    <HeldBand band={learning.held} reload={reload} onRecord={() => openMe('learning')} />
                </div>
            </div>
            <FinishedRule band={learning.counts} reload={reload} />
        </div>
    );
}

// ── Pick up where you stopped ─────────────────────────────────────────────────────────────────────────────────────

function ResumeBand({ band, reload, onResume, onOutline, onBrowse }: {
    band: AcademyLearning['resume'];
    reload: () => void;
    onResume: (enrollmentId: string) => void;
    onOutline: (courseId: string) => void;
    onBrowse: () => void;
}) {
    if (band.state === 'unavailable') {
        return <AcademyCard title="Pick up where you stopped" icon="fa-play"><AcademyUnavailable what="where you stopped" onRetry={reload} data-testid="resume-unavailable" /></AcademyCard>;
    }
    const r = band.data;
    if (r === null) {
        return (
            <AcademyCard title="Pick up where you stopped" icon="fa-play" data-testid="resume-none">
                <div className="flex flex-wrap items-center gap-3 px-4 py-4">
                    <p className="min-w-0 flex-1 text-[13.5px] text-ink-2">{"You're not on a course."}</p>
                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-book-open-reader" aria-hidden="true" />} onClick={onBrowse}>Browse the catalogue</ActionButton>
                </div>
            </AcademyCard>
        );
    }
    return <ResumeCard r={r} onResume={() => onResume(r.enrollmentId)} onOutline={() => onOutline(r.courseId)} />;
}

function ResumeCard({ r, onResume, onOutline }: { r: AcademyResume; onResume: () => void; onOutline: () => void }) {
    return (
        <section
            aria-labelledby="academy-resume-head"
            data-testid="resume-card"
            className="flex flex-col gap-4 rounded-[12px] border border-accent-line bg-linear-to-r from-accent-soft via-panel to-panel px-4 py-4 md:flex-row md:items-center md:gap-5 md:px-5"
        >
            <div className="flex min-w-0 flex-1 flex-col gap-2.5">
                <p id="academy-resume-head" className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-accent">Pick up where you stopped</p>
                <h2 className="text-[19px] font-bold leading-tight text-ink wrap-break-word">
                    {r.courseTitle}
                    {r.lesson && <span className="font-normal text-ink-2" data-testid="resume-lesson">{` · ${r.lesson.title}`}</span>}
                </h2>
                <p className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] text-mute">
                    {r.lesson
                        ? <span><i className="fa-solid fa-clock mr-1.5 text-[10px] text-faint" aria-hidden="true" />{lessonLengthWords(r.lesson.minutes)}</span>
                        : <span data-testid="resume-all-ticked"><i className="fa-solid fa-check mr-1.5 text-[10px] text-ok" aria-hidden="true" />Every lesson is ticked</span>}
                    {r.instructors.people.length > 0 && (
                        <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1" data-testid="resume-instructors">
                            <i className="fa-solid fa-chalkboard-user text-[10px] text-faint" aria-hidden="true" />
                            {r.instructors.people.map((p) => <PersonChip key={p.id} person={p} className="min-w-0" />)}
                            {r.instructors.more && <span>and others</span>}
                            <span>instructing</span>
                        </span>
                    )}
                </p>
                <TwoTrackBar read={{ done: r.lessonsDone, total: r.lessonsTotal }} judged={r.judged} className="mt-1 max-w-[560px]" />
                {r.judged.total > 0 && <p className="text-[11.5px] text-faint">Your instructor assesses the competencies.</p>}
            </div>
            <div className="flex flex-wrap gap-2 md:w-[180px] md:flex-none md:flex-col">
                <ActionButton variant="primary" size="md" className="max-md:min-h-11 max-md:flex-1" onClick={onResume}>{r.lesson ? 'Resume lesson' : 'Open your enrolment'}</ActionButton>
                <ActionButton variant="ghost" size="md" className="max-md:min-h-11 max-md:flex-1" onClick={onOutline}>Course outline</ActionButton>
            </div>
        </section>
    );
}

// ── On your calendar ──────────────────────────────────────────────────────────────────────────────────────────────

function useAct(reload: () => void) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [busy, setBusy] = useState<string | null>(null);
    const run = async (key: string, action: string, payload: Record<string, unknown>, done: string) => {
        if (busy !== null) return;
        setBusy(key);
        try {
            await rpcAction(action, payload);
            addToast(done, null, '', { variant: 'success' });
            reload();
        } catch (err) {
            addToast(errWords(err) ?? "That didn't go through. Try again.", null, '', { variant: 'error' });
        } finally {
            setBusy(null);
        }
    };
    return { busy, run };
}

function CalendarBand({ band, reload, onOpenCourse, onOpenEnrolment }: {
    band: AcademyLearning['dates'];
    reload: () => void;
    onOpenCourse: (courseId: string) => void;
    onOpenEnrolment: (enrollmentId: string) => void;
}) {
    const fmt = useFormatDate();
    const now = useNow(60_000).getTime();
    const { busy, run } = useAct(reload);
    if (band.state === 'unavailable') {
        return (
            <AcademyCard title="On your calendar" icon="fa-calendar-day" className="lg:flex-1" data-testid="calendar-band">
                <AcademyUnavailable what="your dates" onRetry={reload} data-testid="calendar-unavailable" />
            </AcademyCard>
        );
    }
    const { runs, watches } = band.data;
    const today = fmt.date(new Date(now).toISOString());
    const tomorrow = fmt.date(new Date(now + DAY_MS).toISOString());
    const dayOf = (iso: string | null) => {
        if (!iso) return 'No date';
        const d = fmt.date(iso);
        return d === today ? 'Today' : d === tomorrow ? 'Tomorrow' : d;
    };
    const answer = (r: AcademyDateRun, a: AcademyRsvp) => run(`${r.sessionId}:${a}`, 'academy:confirm_attendance', { sessionId: r.sessionId, answer: a }, a === 'yes' ? "You'll be there." : "They know you can't make it.");
    const stopWatch = (w: AcademyWatchLine) => run(`w:${w.courseId}:${w.sessionId ?? ''}`, 'academy:unwatch', { courseId: w.courseId, sessionId: w.sessionId }, "You won't be reminded.");
    return (
        <AcademyCard title="On your calendar" icon="fa-calendar-day" className="lg:flex-1" data-testid="calendar-band">
            {runs.length === 0 && watches.length === 0 && <p className="px-4 py-4 text-[12.5px] text-mute" data-testid="calendar-empty">Nothing on your calendar.</p>}
            <ul className="flex flex-col">
                {runs.map((r) => {
                    const open = r.status === 'scheduled';
                    const quiet = open && r.answer === null;
                    return (
                        <li key={r.enrollmentId} data-testid="calendar-run" className={cx('flex flex-wrap items-center gap-x-3.5 gap-y-2.5 border-b border-line-2 px-4 py-3 last:border-b-0', quiet && 'bg-warn/5')}>
                            <span className="flex w-[64px] flex-none flex-col items-center gap-1 text-center">
                                <span className={cx('font-mono text-[13px] font-bold tabular-nums', quiet ? 'text-warn' : 'text-ink')}>{r.startsAt ? fmt.time(r.startsAt) : 'Any time'}</span>
                                <span className="font-mono text-[9.5px] uppercase tracking-[0.06em] text-faint">{dayOf(r.startsAt)}</span>
                            </span>
                            <span className="flex min-w-0 flex-1 basis-[200px] flex-col gap-1">
                                <button type="button" onClick={() => onOpenEnrolment(r.enrollmentId)} className="min-w-0 text-left text-[13px] font-semibold leading-snug text-ink hover:text-accent wrap-break-word">
                                    {`${r.courseTitle} · ${r.runTitle}`}
                                </button>
                                <span className="text-[11.5px] text-mute">
                                    {[r.location, open ? answerWords(r.answer) : 'Running now'].filter(Boolean).join(' · ')}
                                </span>
                            </span>
                            {open && (
                                <span className="ml-auto flex flex-none flex-wrap gap-2" role="group" aria-label={`Your answer for ${r.runTitle}`}>
                                    {(['yes', 'no'] as const).map((a) => (
                                        <ActionButton
                                            key={a}
                                            variant={a === 'yes' ? (r.answer === 'no' ? 'ok' : 'affirm') : 'ghost'}
                                            size="sm"
                                            aria-pressed={r.answer === a}
                                            loading={busy === `${r.sessionId}:${a}`}
                                            className={cx('max-md:min-h-11', a === 'no' && r.answer === 'no' && 'border-line-strong text-ink')}
                                            icon={r.answer === a ? <i className="fa-solid fa-check" aria-hidden="true" /> : undefined}
                                            onClick={() => { if (r.answer !== a) void answer(r, a); }}
                                        >
                                            {RSVP_WORDS[a]}
                                        </ActionButton>
                                    ))}
                                </span>
                            )}
                        </li>
                    );
                })}
                {watches.map((w) => (
                    <li key={`${w.courseId}:${w.sessionId ?? ''}`} data-testid="calendar-watch" className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5 border-b border-line-2 px-4 py-3 last:border-b-0">
                        <span className="flex w-[64px] flex-none justify-center"><i className="fa-solid fa-bell text-[13px] text-faint" aria-hidden="true" /></span>
                        <span className="flex min-w-0 flex-1 basis-[200px] flex-col gap-1">
                            <button type="button" onClick={() => onOpenCourse(w.courseId)} className="min-w-0 text-left text-[13px] font-semibold leading-snug text-ink hover:text-accent wrap-break-word">
                                {w.runTitle ? `${w.courseTitle} · ${w.runTitle}` : w.courseTitle}
                            </button>
                            <span className="text-[11.5px] text-mute">{w.runTitle ? 'Reminder set for when it opens' : 'Reminder set for its next intake'}</span>
                        </span>
                        <ActionButton variant="ghost" size="sm" className="ml-auto max-md:min-h-11 flex-none" loading={busy === `w:${w.courseId}:${w.sessionId ?? ''}`} onClick={() => void stopWatch(w)}>
                            {"Don't remind me"}
                        </ActionButton>
                    </li>
                ))}
            </ul>
        </AcademyCard>
    );
}

// ── Your asks ─────────────────────────────────────────────────────────────────────────────────────────────────────

const ASK_GLYPH: Record<string, { icon: string; tone: string }> = {
    pending: { icon: 'fa-hourglass-half', tone: 'text-warn' },
    approved: { icon: 'fa-circle-check', tone: 'text-ok' },
    denied: { icon: 'fa-circle-xmark', tone: 'text-faint' },
};

function AsksBand({ band, reload }: { band: AcademyLearning['asks']; reload: () => void }) {
    const now = useNow(60_000).getTime();
    if (band.state === 'unavailable') {
        return <AcademyCard title="Your asks" icon="fa-hand"><AcademyUnavailable what="your asks" onRetry={reload} data-testid="asks-unavailable" /></AcademyCard>;
    }
    const { rows, meta } = band.data;
    return (
        <AcademyCard title="Your asks" icon="fa-hand" data-testid="asks-band" aside={meta.saturated ? `Newest ${meta.cap.toLocaleString('en-GB')}` : null}>
            {rows.length === 0 && <p className="px-4 py-4 text-[12.5px] text-mute">{"You haven't asked to join anything."}</p>}
            <ul className="flex flex-col">
                {rows.map((a) => <AskRow key={a.id} a={a} now={now} reload={reload} />)}
            </ul>
        </AcademyCard>
    );
}

/**
 * One ask. A pending one has Withdraw ask: asked once in place, then academy:withdraw_enrollment_request on its own id (the
 * server takes back only the asker's own pending ask, and settles the instructors' owed decision), the band read again; a
 * refusal is said in the row in the server's words, never a toast. Once it went, the row says Withdrawn at once and holds the
 * focus, whether or not the read after it lands.
 */
function AskRow({ a, now, reload }: { a: AcademyAskLine; now: number; reload: () => void }) {
    const { rpcAction } = useData();
    const [asking, setAsking] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [withdrawn, setWithdrawn] = useState(false);
    const rowRef = useRef<HTMLLIElement>(null);
    const status = withdrawn ? 'withdrawn' : a.status;
    const glyph = ASK_GLYPH[status] ?? { icon: 'fa-circle-minus', tone: 'text-faint' };
    const title = [a.courseTitle, a.runTitle].filter(Boolean).join(' · ') || 'A course no longer listed';
    const withdraw = async () => {
        if (busy) return;
        setBusy(true);
        setRefusal(null);
        try {
            await rpcAction('academy:withdraw_enrollment_request', { requestId: a.id });
            setWithdrawn(true);
            setAsking(false);
            rowRef.current?.focus();
            reload();
        } catch (err) {
            setRefusal(errWords(err) ?? "That didn't go through. Try again.");
        } finally {
            setBusy(false);
        }
    };
    return (
        <li ref={rowRef} tabIndex={-1} data-testid="ask-row" data-ask-state={status} className="flex flex-wrap items-start gap-2.5 border-b border-line-2 px-4 py-3 last:border-b-0">
            <i className={`fa-solid ${glyph.icon} mt-0.5 text-[11px] ${glyph.tone}`} aria-hidden="true" />
            <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className={cx('text-[12.5px] font-semibold leading-snug wrap-break-word', status === 'pending' ? 'text-ink' : 'text-ink-2')}>{title}</span>
                <span className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-mute">
                    {status === 'pending' ? askedWords(a.askedAt, now) : askStateWords(status)}
                </span>
                {a.reason && (
                    <q data-capture="classified" data-testid="ask-reason" className="text-[12px] italic leading-relaxed text-ink-2 wrap-break-word">{a.reason}</q>
                )}
            </span>
            {status === 'pending' && !asking && (
                <ActionButton variant="ghost" size="sm" className="flex-none max-md:min-h-11" data-testid="ask-withdraw" onClick={() => { setRefusal(null); setAsking(true); }}>
                    Withdraw ask
                </ActionButton>
            )}
            {status === 'pending' && asking && (
                <InlineAsk
                    question="Withdraw this ask?"
                    consequence="Its instructors will no longer decide on it. You can ask again later."
                    confirmLabel="Withdraw it"
                    keepLabel="Keep it"
                    tone="warn"
                    className="basis-full"
                    busy={busy}
                    refusal={refusal}
                    onConfirm={() => { void withdraw(); }}
                    onKeep={() => { setAsking(false); setRefusal(null); }}
                />
            )}
        </li>
    );
}

// ── What you hold ─────────────────────────────────────────────────────────────────────────────────────────────────

function HeldBand({ band, reload, onRecord }: { band: AcademyLearning['held']; reload: () => void; onRecord: () => void }) {
    const fmt = useFormatDate();
    const now = useNow(60_000).getTime();
    if (band.state === 'unavailable') {
        return <AcademyCard title="What you hold" icon="fa-certificate"><AcademyUnavailable what="what you hold" onRetry={reload} data-testid="held-unavailable" /></AcademyCard>;
    }
    const held = band.data;
    return (
        <AcademyCard title="What you hold" icon="fa-certificate" aside={held.length.toLocaleString('en-GB')} data-testid="held-band">
            <div className="flex flex-col gap-2.5 px-4 py-3">
                {held.length === 0 && <p className="text-[12.5px] text-mute">No certificates yet.</p>}
                {held.map((h) => {
                    const w = heldWords(h, fmt.prefs.timezone ?? undefined, now);
                    return (
                        <p key={h.certificate.id} data-testid="held-row" className="flex items-center gap-2.5">
                            <i className={`fa-solid fa-award text-[11px] ${w.tone === 'warn' ? 'text-warn' : 'text-ok'}`} aria-hidden="true" />
                            <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-ink">{h.certificate.name}</span>
                            <span className={cx('font-mono text-[10.5px] uppercase tracking-[0.06em]', w.tone === 'warn' ? 'text-warn' : 'text-faint')}>{w.words}</span>
                        </p>
                    );
                })}
                <ActionButton variant="link" size="sm" className="self-start max-md:min-h-11" onClick={onRecord}>Your training record</ActionButton>
            </div>
        </AcademyCard>
    );
}

// ── Finished ──────────────────────────────────────────────────────────────────────────────────────────────────────

function FinishedRule({ band, reload }: { band: AcademyLearning['counts']; reload: () => void }) {
    if (band.state === 'unavailable') return <AcademyUnavailable what="what you finished" onRetry={reload} className="px-0" data-testid="counts-unavailable" />;
    const { finished, withdrawn } = band.data;
    return (
        <div className="flex items-center gap-3" data-testid="finished-rule">
            <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-mute">{`Finished · ${finished.toLocaleString('en-GB')}`}</span>
            <span className="h-px flex-1 bg-line-2" aria-hidden="true" />
            {withdrawn > 0 && <span className="text-[11.5px] text-faint">{`${withdrawn.toLocaleString('en-GB')} withdrawn`}</span>}
        </div>
    );
}
