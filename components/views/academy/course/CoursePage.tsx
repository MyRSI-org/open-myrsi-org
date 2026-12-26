import React, { useEffect, useMemo, useState } from 'react';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useNow } from '../../../../hooks/useNow';
import { ActionButton, Field, TextInput } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { DELIVERY_WORDS, durationWords } from '../../../../lib/academy';
import { academyCourseLink, academyEnrolmentLink, academyPageLink } from '../../../../lib/academyLinks';
import type { AcademyCourseRecord, AcademyCourseYou, AcademyIntake } from '../../../../lib/academyReads';
import { AcademyCard, AcademyUnavailable, PersonChip } from '../learning/learningParts';
import { accessWords, lessonMinutesShort, meetsWords } from '../learning/learningModel';
import { RecordFrame, RecordState } from '../record/recordParts';
import { placeClick, useRecordAct } from '../record/useRecordAct';
import { useAcademyRecord } from '../record/useAcademyRecord';
import {
    ASK_MESSAGE_MAX, courseRequirementLines, intakeOffer, isOnIt, moduleWords, remindShown, seatsWords, startOffer,
    type CourseRequirementLine, type RequirementNames,
} from './coursePageModel';
import { phaseOfStage } from '../courses/coursesModel';
import { landWorkspace, workspaceStage } from '../workspace/workspaceModel';
import { holdDrawnRelation } from '../../../../lib/support/drawnRelation';
import { READER_DRAWN_TIE } from '../../../../lib/support/screenReach';

/**
 * The course page a member reads: the three answers first (how long it takes, untimed lessons said in words; what it awards
 * and what that is worth; whether you qualify), each requirement met or short with what would close it; then the way in:
 * the next intakes with "Take a seat" (anyone may) or "Ask to join" (we pick who goes on it), never taken away by a
 * requirement, a self-paced course's start, and "Remind me" when nothing is open; the outline; what you are judged on; who
 * teaches it. It reads `academy_course` and nothing else; each band fails to Unavailable on its own, and a control the
 * viewer may not use is not drawn.
 */
export default function CoursePage({ id }: { id: string }) {
    const { openAcademy, replaceAcademy } = useNavActions();
    const { read, reload, againFailed } = useAcademyRecord('academy_course', id, landWorkspace);
    // Its staff open a course that is not in the catalogue (a draft, one in review, an archived one) as its workspace, on
    // the phase it is in, corrected in place; a published one stays its page, with the way to the workspace.
    const record = read.status === 'ready' ? read.record : null;
    const staffPhase = record && record.staffSide ? phaseOfStage(workspaceStage(record, record.staffSide)) : null;
    const toWorkspace = record !== null && staffPhase !== null && record.status !== 'published' ? staffPhase : null;
    useEffect(() => {
        if (toWorkspace !== null) replaceAcademy(null, { record: { kind: 'course', id, phase: toWorkspace } });
    }, [toWorkspace, id, replaceAcademy]);
    // The course is drawn while its body is on screen (a published course's page, never the workspace it hands staff to); a
    // report's picture records it only then.
    const drawn = record !== null && toWorkspace === null;
    useEffect(() => (drawn ? holdDrawnRelation('course', id, { tie: READER_DRAWN_TIE, reads: [] }) : undefined), [id, drawn]);
    const title = record ? record.title : 'Course';
    const crumbs = [{ label: 'Catalogue', onClick: () => openAcademy('catalogue') }, { label: title }];
    return (
        <RecordFrame crumbs={crumbs} data-testid="academy-course" busy={read.status === 'loading'} againFailed={read.status === 'ready' && againFailed}>
            {read.status === 'ready'
                ? toWorkspace === null && (
                    <CourseBody
                        course={read.record}
                        reload={reload}
                        onWorkspace={staffPhase !== null ? () => openAcademy(null, { record: { kind: 'course', id, phase: staffPhase } }) : undefined}
                    />
                )
                : <RecordState state={read.status} what="this course" onRetry={reload} />}
        </RecordFrame>
    );
}

function CourseBody({ course, reload, onWorkspace }: { course: AcademyCourseRecord; reload: () => void; onWorkspace?: () => void }) {
    const { certifications = [], specializationTags = [] } = useData();
    const now = useNow(60_000).getTime();
    // The record's own names first, then the org's lists where this viewer holds them.
    const sent = course.requirements.names;
    const names: RequirementNames = useMemo(() => ({
        certifications: new Map([...certifications.map((c) => [c.id, c.name] as const), ...(sent?.certifications ?? []).map((c) => [c.id, c.name] as const)]),
        specialisations: new Map([...specializationTags.map((s) => [s.id, s.name] as const), ...(sent?.specialisations ?? []).map((s) => [s.id, s.name] as const)]),
    }), [certifications, specializationTags, sent]);
    const lines = courseRequirementLines(course, names, now);
    const meets = course.requirements.meets;
    const award = course.award;
    return (
        <div className="flex flex-col gap-4" data-testid="course-page">
            <header className="flex flex-col gap-2">
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="rounded-md border border-accent-line bg-accent-soft px-2 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-accent">{DELIVERY_WORDS[course.delivery]}</span>
                    <span className="text-[12.5px] text-ink-2" data-testid="course-access">{accessWords(course.access)}</span>
                    {onWorkspace && (
                        <a href={academyCourseLink(course.id, 'run')} onClick={placeClick(onWorkspace)} className="ml-auto text-[12.5px] font-semibold text-accent hover:underline" data-testid="course-open-workspace">
                            Open the workspace
                        </a>
                    )}
                </p>
                {/* The title in full under its pill (1d, 13e): the crumb above truncates, so a long title is read here. */}
                <p className="text-[21px] font-bold leading-tight text-ink wrap-break-word md:text-[24px]" data-testid="course-title">{course.title}</p>
                {course.description && <p className="max-w-[760px] text-[13.5px] leading-relaxed text-ink-2 wrap-break-word">{course.description}</p>}
            </header>

            <dl className="grid gap-px overflow-hidden rounded-[11px] border border-line bg-line-2 sm:grid-cols-3" data-testid="course-answers">
                <Answer label="Time to get through" testId="answer-time">{durationWords(course.duration)}</Answer>
                <Answer label="It awards" testId="answer-award">
                    {award.state === 'unavailable' ? <span className="text-mute">Unavailable</span> : award.data ? award.data.certificate.name : 'No certificate'}
                </Answer>
                <Answer label="Whether you qualify" testId="answer-qualify">{meets ? meetsWords(meets) : 'No requirements'}</Answer>
            </dl>

            <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
                <div className="flex min-w-0 flex-col gap-4 lg:flex-1">
                    {meets && <RequirementsCard lines={lines} met={meets.met} of={meets.of} />}
                    <WayInCard course={course} reload={reload} />
                    {course.delivery !== 'assessment' && <OutlineCard course={course} />}
                </div>
                <div className="flex min-w-0 flex-col gap-4 lg:w-[340px] lg:flex-none">
                    <AwardCard course={course} reload={reload} />
                    <JudgedCard course={course} />
                    <TaughtByCard course={course} reload={reload} />
                </div>
            </div>
        </div>
    );
}

function Answer({ label, testId, children }: { label: string; testId: string; children: React.ReactNode }) {
    return (
        <div className="flex min-w-0 flex-col gap-1.5 bg-panel px-4 py-3.5" data-testid={testId}>
            <dt className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-faint">{label}</dt>
            <dd className="text-[15px] font-semibold leading-snug text-ink wrap-break-word">{children}</dd>
        </div>
    );
}

// ── Requirements (advice only) ───────────────────────────────────────────────────────────────────────────────────

function RequirementsCard({ lines, met, of }: { lines: CourseRequirementLine[]; met: number; of: number }) {
    const { openAcademy } = useNavActions();
    const fmt = useFormatDate();
    return (
        <AcademyCard title="Requirements" icon="fa-clipboard-list" aside={`You meet ${met.toLocaleString('en-GB')} of ${of.toLocaleString('en-GB')}`} data-testid="course-requirements">
            <ul className="flex flex-col">
                {lines.map((l) => (
                    <li key={l.key} data-testid="requirement-line" data-state={l.state} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line-2 px-4 py-2.5 last:border-b-0">
                        <i className={cx('fa-solid text-[12px]', l.state === 'met' ? 'fa-circle-check text-ok' : 'fa-circle-xmark text-warn')} aria-hidden="true" />
                        <span className="min-w-0 flex-1 text-[13px] text-ink wrap-break-word">
                            {l.label}
                            <span className="sr-only">{l.state === 'met' ? ' (met)' : ' (short)'}</span>
                        </span>
                        {l.remedy?.kind === 'words' && <span className="text-[12px] text-mute" data-testid="requirement-remedy">{l.remedy.words}</span>}
                        {l.remedy?.kind === 'course' && (() => {
                            const r = l.remedy;
                            return (
                                <span className="flex flex-wrap items-center gap-x-1.5 text-[12px] text-mute" data-testid="requirement-remedy">
                                    <a
                                        href={academyCourseLink(r.courseId)}
                                        onClick={placeClick(() => openAcademy(null, { record: { kind: 'course', id: r.courseId } }))}
                                        className="font-semibold text-accent hover:underline"
                                    >
                                        {`Take ${r.courseTitle}`}
                                    </a>
                                    <span>{r.nextIntake?.startsAt ? `next intake ${fmt.date(r.nextIntake.startsAt)}` : r.nextIntake ? 'an intake is open' : 'no intake open yet'}</span>
                                </span>
                            );
                        })()}
                    </li>
                ))}
            </ul>
        </AcademyCard>
    );
}

// ── The way in: intakes, a self-paced start, Remind me ───────────────────────────────────────────────────────────

function WayInCard({ course, reload }: { course: AcademyCourseRecord; reload: () => void }) {
    const selfPaced = course.delivery === 'self_paced';
    const title = selfPaced ? 'Start it' : 'Next intakes';
    const you = course.you;
    if (you.state === 'unavailable') {
        return <AcademyCard title={title} icon="fa-door-open" data-testid="course-way-in"><AcademyUnavailable what="your place on it" onRetry={reload} data-testid="way-in-unavailable" /></AcademyCard>;
    }
    const more = course.intakesOpen - course.intakes.length;
    return (
        <AcademyCard title={title} icon="fa-door-open" data-testid="course-way-in" aside={!selfPaced && course.intakesOpen > 0 ? `${course.intakesOpen.toLocaleString('en-GB')} open` : null}>
            <YouOnIt course={course} you={you.data} />
            {selfPaced
                ? <SelfPacedStart course={course} you={you.data} reload={reload} />
                : (
                    <ul className="flex flex-col">
                        {course.intakes.map((i) => <IntakeRow key={i.sessionId} course={course} you={you.data} intake={i} reload={reload} />)}
                    </ul>
                )}
            {!selfPaced && more > 0 && <p className="border-t border-line-2 px-4 py-2.5 text-[12px] text-mute">{`And ${more.toLocaleString('en-GB')} more open.`}</p>}
            {!selfPaced && course.intakesOpen === 0 && course.status === 'published' && <p className="px-4 pt-3.5 text-[13px] text-ink-2" data-testid="no-intake">No intake is open.</p>}
            {remindShown(course, you.data) && <RemindMe course={course} watching={you.data.watching} reload={reload} />}
        </AcademyCard>
    );
}

/** Where the viewer already stands: on it (open it), or finished it. */
function YouOnIt({ course, you }: { course: AcademyCourseRecord; you: AcademyCourseYou }) {
    const { openAcademy } = useNavActions();
    const e = you.enrolment;
    if (!e) return null;
    const on = isOnIt(you);
    const runTitle = course.intakes.find((i) => i.sessionId === e.sessionId)?.title;
    return (
        <div className="flex flex-wrap items-center gap-3 border-b border-line-2 bg-accent-soft/40 px-4 py-3" data-testid="you-on-it">
            <i className={cx('fa-solid text-[12px]', on ? 'fa-user-check text-accent' : 'fa-flag-checkered text-ok')} aria-hidden="true" />
            <span className="min-w-0 flex-1 text-[13px] text-ink">
                {on ? (runTitle ? `You're on ${runTitle}.` : "You're on this course.") : 'You finished this course.'}
            </span>
            <ActionButton
                variant={on ? 'primary' : 'ghost'}
                size="sm"
                className="max-md:min-h-11"
                href={academyEnrolmentLink(e.id)}
                onClick={placeClick(() => openAcademy(null, { record: { kind: 'enrolment', id: e.id } }))}
            >
                {on ? 'Open your enrolment' : 'Open it'}
            </ActionButton>
        </div>
    );
}

function IntakeRow({ course, you, intake, reload }: { course: AcademyCourseRecord; you: AcademyCourseYou; intake: AcademyIntake; reload: () => void }) {
    const fmt = useFormatDate();
    const { busy, run } = useRecordAct(reload);
    const ask = useAsk(run, intake.sessionId);
    const offer = intakeOffer(course, you, intake);
    const seats = seatsWords(intake.seatsLeft);
    return (
        <li data-testid="intake-row" data-offer={offer} className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5 border-b border-line-2 px-4 py-3 last:border-b-0">
            <span className="flex w-[72px] flex-none flex-col items-center gap-1 text-center">
                <span className="font-mono text-[12px] font-bold uppercase tabular-nums text-ink">{intake.startsAt ? fmt.date(intake.startsAt) : 'No date'}</span>
                {intake.startsAt && <span className="font-mono text-[10px] tabular-nums text-faint">{fmt.time(intake.startsAt)}</span>}
            </span>
            <span className="flex min-w-0 flex-1 basis-[200px] flex-col gap-1">
                <span className="text-[13px] font-semibold leading-snug text-ink wrap-break-word">{intake.title}</span>
                <span className="text-[11.5px] text-mute">{[intake.location, seats].filter(Boolean).join(' · ') || 'Place not set'}</span>
            </span>
            <span className="ml-auto flex flex-none items-center gap-2">
                {offer === 'seat' && (
                    <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={busy === 'seat'}
                        onClick={() => void run('seat', 'academy:self_enroll', { sessionId: intake.sessionId }, 'You have a seat.')}>
                        Take a seat
                    </ActionButton>
                )}
                {offer === 'ask' && <AskButtons ask={ask} busy={busy === 'ask'} />}
                {offer === 'asked' && <AskedLink />}
                {offer === 'full' && <span className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-faint">Full</span>}
                {offer === 'mine' && <span className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-accent">{"You're on it"}</span>}
                {offer === 'finished' && <span className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-mute">You finished it</span>}
            </span>
            {offer === 'ask' && <AskNote ask={ask} />}
        </li>
    );
}

/**
 * An ask to join and what the member may say with it: one press on Ask to join sends it as it is; Add a note opens one
 * optional line first, which whoever decides reads. A note left blank is not sent.
 */
function useAsk(run: ReturnType<typeof useRecordAct>['run'], sessionId: string | undefined) {
    const [noting, setNoting] = useState(false);
    const [note, setNote] = useState('');
    const askNow = () => {
        const message = noting ? note.trim() : '';
        void run('ask', 'academy:request_enrollment', { sessionId, ...(message ? { message } : {}) }, 'You asked to join.');
    };
    return { noting, open: () => setNoting(true), note, setNote, askNow };
}
type Ask = ReturnType<typeof useAsk>;

function AskButtons({ ask, busy }: { ask: Ask; busy: boolean }) {
    return (
        <>
            {!ask.noting && <ActionButton variant="link" size="sm" className="max-md:min-h-11" data-testid="ask-add-note" onClick={ask.open}>Add a note</ActionButton>}
            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy} onClick={ask.askNow}>Ask to join</ActionButton>
        </>
    );
}

function AskNote({ ask }: { ask: Ask }) {
    if (!ask.noting) return null;
    return (
        <form className="basis-full" onSubmit={(e) => { e.preventDefault(); ask.askNow(); }}>
            <Field label="Anything they should know" hint="Whoever decides will read it.">
                <TextInput value={ask.note} maxLength={ASK_MESSAGE_MAX} autoFocus data-capture="classified" data-testid="ask-note" onChange={(e) => ask.setNote(e.target.value)} />
            </Field>
        </form>
    );
}

/** "You asked to join", the way to the ask: Learning, where Your asks has Withdraw ask. */
function AskedLink() {
    const { openAcademy } = useNavActions();
    return (
        <a href={academyPageLink('learning')} onClick={placeClick(() => openAcademy('learning'))} aria-label="You asked to join. See your asks" data-testid="asked-link"
            className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-warn underline-offset-2 hover:underline max-md:inline-flex max-md:min-h-11 max-md:items-center">
            You asked to join
        </a>
    );
}

function SelfPacedStart({ course, you, reload }: { course: AcademyCourseRecord; you: AcademyCourseYou; reload: () => void }) {
    const { busy, run } = useRecordAct(reload);
    const offer = startOffer(course, you);
    const sessionId = you.selfPaced?.sessionId;
    const ask = useAsk(run, sessionId);
    if (offer === 'none' || !sessionId) {
        if (you.enrolment !== null || course.status !== 'published') return null;
        return <p className="px-4 pt-3.5 text-[13px] text-ink-2" data-testid="no-intake">{"It isn't taking anyone just now."}</p>;
    }
    return (
        <div className="flex flex-wrap items-center gap-3 px-4 py-3.5" data-testid="self-paced-start" data-offer={offer}>
            <span className="min-w-0 flex-1 text-[13px] text-ink-2">At your own pace, any time.</span>
            {offer === 'start' && (
                <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={busy === 'start'}
                    onClick={() => void run('start', 'academy:self_enroll', { sessionId }, "You've started the course.")}>
                    Take a seat
                </ActionButton>
            )}
            {offer === 'ask' && <><AskButtons ask={ask} busy={busy === 'ask'} /><AskNote ask={ask} /></>}
            {offer === 'asked' && <AskedLink />}
        </div>
    );
}

function RemindMe({ course, watching, reload }: { course: AcademyCourseRecord; watching: boolean; reload: () => void }) {
    const { busy, run } = useRecordAct(reload);
    return (
        <div className="flex flex-wrap items-center gap-3 px-4 py-3.5" data-testid="remind-me" data-watching={watching ? 'yes' : 'no'}>
            <i className="fa-solid fa-bell text-[12px] text-faint" aria-hidden="true" />
            <span className="min-w-0 flex-1 text-[12.5px] text-mute">{watching ? "You'll hear when an intake opens." : 'Hear when an intake opens.'}</span>
            {watching
                ? (
                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === 'unwatch'}
                        onClick={() => void run('unwatch', 'academy:unwatch', { courseId: course.id, sessionId: null }, "You won't be reminded.")}>
                        {"Don't remind me"}
                    </ActionButton>
                )
                : (
                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === 'watch'}
                        onClick={() => void run('watch', 'academy:watch', { courseId: course.id, sessionId: null }, "You'll hear when an intake opens.")}>
                        Remind me
                    </ActionButton>
                )}
        </div>
    );
}

// ── The outline ──────────────────────────────────────────────────────────────────────────────────────────────────

function OutlineCard({ course }: { course: AcademyCourseRecord }) {
    const [open, setOpen] = useState<number | null>(course.outline[0]?.id ?? null);
    const n = course.outline.length;
    return (
        <AcademyCard title="What you will work through" icon="fa-list-ol" aside={`${n.toLocaleString('en-GB')} ${n === 1 ? 'module' : 'modules'}`} data-testid="course-outline">
            {n === 0 && <p className="px-4 py-4 text-[12.5px] text-mute">No lessons yet.</p>}
            <ol className="flex flex-col">
                {course.outline.map((m, i) => {
                    const expanded = open === m.id;
                    return (
                        <li key={m.id} className="border-b border-line-2 last:border-b-0">
                            <button
                                type="button"
                                aria-expanded={expanded}
                                onClick={() => setOpen(expanded ? null : m.id)}
                                className="flex w-full min-h-11 items-center gap-3 px-4 py-2.5 text-left hover:bg-well/50"
                            >
                                <span className="w-5 flex-none font-mono text-[12px] font-bold tabular-nums text-accent">{i + 1}</span>
                                <span className="min-w-0 flex-1 text-[13px] font-semibold text-ink wrap-break-word">{m.title}</span>
                                <span className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-faint">{moduleWords(m.lessons)}</span>
                                <i className={cx('fa-solid text-[10px] text-faint', expanded ? 'fa-chevron-down' : 'fa-chevron-right')} aria-hidden="true" />
                            </button>
                            {expanded && (
                                <ul className="flex flex-col pb-2">
                                    {m.lessons.map((l) => (
                                        <li key={l.id} className="flex items-center gap-3 px-4 py-1.5 pl-12">
                                            <i className="fa-solid fa-book-open text-[10px] text-faint" aria-hidden="true" />
                                            <span className="min-w-0 flex-1 text-[12.5px] text-ink-2 wrap-break-word">{l.title}</span>
                                            <span className="font-mono text-[10.5px] tabular-nums text-faint">{lessonMinutesShort(l.minutes, l.requiredMinutes ?? null) ?? 'No time given'}</span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </li>
                    );
                })}
            </ol>
        </AcademyCard>
    );
}

// ── The aside: the award, what is judged, who teaches it ─────────────────────────────────────────────────────────

function AwardCard({ course, reload }: { course: AcademyCourseRecord; reload: () => void }) {
    const award = course.award;
    if (award.state === 'unavailable') {
        return <AcademyCard title="Finishing it awards" icon="fa-certificate"><AcademyUnavailable what="what it awards" onRetry={reload} data-testid="award-unavailable" /></AcademyCard>;
    }
    const a = award.data;
    return (
        <AcademyCard title="Finishing it awards" icon="fa-certificate" data-testid="course-award">
            <div className="flex flex-col gap-2 px-4 py-3.5">
                {a === null
                    ? <p className="text-[13px] text-ink-2">No certificate.</p>
                    : (
                        <>
                            <p className="text-[16px] font-bold text-ink wrap-break-word">{a.certificate.name}</p>
                            <p className="text-[12px] text-mute">{`${a.holders.toLocaleString('en-GB')} ${a.holders === 1 ? 'member holds' : 'members hold'} it`}</p>
                            {a.positions.length > 0 && (
                                <p className="text-[12px] text-mute wrap-break-word">{`Asked for by ${a.positions.map((p) => p.name).join(', ')}`}</p>
                            )}
                        </>
                    )}
            </div>
        </AcademyCard>
    );
}

function JudgedCard({ course }: { course: AcademyCourseRecord }) {
    const list = course.competencies;
    return (
        <AcademyCard title="What you are judged on" icon="fa-clipboard-check" aside={list.length.toLocaleString('en-GB')} data-testid="course-judged">
            <ul className="flex flex-col">
                {list.length === 0 && <li className="px-4 py-3 text-[12.5px] text-mute">Nothing is judged.</li>}
                {list.map((c) => (
                    <li key={c.id} className="flex items-start gap-2.5 border-b border-line-2 px-4 py-2.5 last:border-b-0">
                        <span className="min-w-0 flex-1 text-[12.5px] text-ink wrap-break-word">{c.title}</span>
                        <span className={cx('font-mono text-[9.5px] uppercase tracking-[0.1em]', c.required ? 'text-accent' : 'text-faint')}>{c.required ? 'Required' : 'Optional'}</span>
                    </li>
                ))}
            </ul>
            {list.length > 0 && <p className="border-t border-line-2 px-4 py-2.5 text-[12px] text-mute">Competent or not yet. There are no quizzes.</p>}
        </AcademyCard>
    );
}

function TaughtByCard({ course, reload }: { course: AcademyCourseRecord; reload: () => void }) {
    const t = course.taughtBy;
    if (t.state === 'unavailable') {
        return <AcademyCard title="Taught by" icon="fa-chalkboard-user"><AcademyUnavailable what="who teaches it" onRetry={reload} data-testid="taught-unavailable" /></AcademyCard>;
    }
    return (
        <AcademyCard title="Taught by" icon="fa-chalkboard-user" data-testid="course-taught-by">
            <ul className="flex flex-col">
                {t.data.length === 0 && <li className="px-4 py-3 text-[12.5px] text-mute">No instructor yet.</li>}
                {t.data.map((x) => (
                    <li key={x.person.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line-2 px-4 py-2.5 last:border-b-0">
                        <PersonChip person={x.person} className="min-w-0" />
                        <span className="ml-auto font-mono text-[10.5px] uppercase tracking-[0.06em] text-faint">
                            {`${x.runs.toLocaleString('en-GB')} ${x.runs === 1 ? 'run' : 'runs'} · ${x.certified.toLocaleString('en-GB')} certified`}
                        </span>
                    </li>
                ))}
            </ul>
        </AcademyCard>
    );
}
