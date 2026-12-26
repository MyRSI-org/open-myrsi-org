import React, { useLayoutEffect, useRef, useState } from 'react';
import { ActionButton, Pager, usePagedRows } from '../../../shared/ui';
import MonoLabel from '../../../shared/ui/surface/MonoLabel';
import Timeline from '../../../shared/ui/surface/Timeline';
import { cx } from '../../../shared/ui/surface/cx';
import { SkeletonRows } from '../../../shared/ui/surface/Skeleton';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import type { ChipMember } from '../../../shared/MemberPick';
import { ReadFailed } from '../ReadFailed';
import { invitesToInterview, shortDate, type CaseEntryView, type CaseFileView as CaseFileData, type Decision } from './caseFileModel';
import { dueLine } from './caseProcedure';
import { Composer, LogEntry, type ComposerDraft } from './CaseLog';
import {
    LATEST_NOTES, doneSummary, fileApplication, notesWords, stageAhead, stageStates, stageTag,
    type StageLike, type StageState,
} from './applicationStages';

/**
 * An application's file as a stage checklist. Every stage of the org's pipeline is drawn, always: a done one folds to one row
 * (its name, how it ended, and its notes behind "N notes"), and opens again on its name or its fold to show what it held,
 * read only (the background at screening, the interview's result), then its notes; the stage it is on is open (Now, since and
 * due, what the stage holds, what you can do, its notes with the composer); the ones ahead are dim rows saying what happens
 * there, the last tagged Last. A decided application draws the stages it passed, the ones it never reached, and its outcome
 * on the last. Every act is a card with an icon, a label and one line; the forward act is the filled one, and Decline sits
 * under "Other ways it ends". Presentational: the file's view owns the reads and the writers.
 */

export interface ApplicationStepsProps {
    file: CaseFileData;
    /** The org's pipeline; empty while not read (then the file is one step, "Application"). */
    stages: readonly StageLike[];
    /** The card's stage (its index), or -1 when not known. */
    at: number;
    decided: boolean;
    held: boolean;
    /** A member's own move: the screening stages it passes by. */
    internal: boolean;
    /** Every entry as read (newest first), a posted one painted and an edit applied. */
    entries: readonly CaseEntryView[];
    complete: boolean;
    now: number;
    selfId: number | null;
    decisions: readonly Decision[];
    onDecision: (d: Decision) => void;
    acting: boolean;
    sending: ReadonlySet<string>;
    edit: (e: CaseEntryView, message: string) => Promise<string | null>;
    onOpenLink?: (link: { source: string; id: string }) => void;
    members: readonly ChipMember[];
    post: React.ComponentProps<typeof Composer>['post'];
    pipelinePending?: boolean;
    pipelineFailed?: boolean;
    cardMissing?: boolean;
    onRetryPipeline?: () => void;
    interviewsLine?: string | null;
    olderControl?: React.ReactNode;
    /** What the stage now holds, by its type (the background at screening, the interviews at a conversation, the Decide box). */
    stageContent?: (stage: StageLike, index: number, last: boolean) => React.ReactNode;
    /** What a done stage held, read only, drawn while its fold is open (the background, the interview's result); null, none. */
    pastContent?: (stage: StageLike, index: number) => React.ReactNode;
    /** A done stage's line where the file knows better than the log (a conversation's interview result), else null. */
    summaryOf?: (stage: StageLike, index: number) => string | null;
    /** The acts the stage content stands in for (the Decide box holds Accept and Decline): drawn as no card. */
    hiddenActs?: ReadonlySet<string>;
    /** The decided outcome, on the last stage. */
    outcome?: React.ReactNode;
    /** The decline form, under "Other ways it ends" while it is open. */
    declineForm?: React.ReactNode;
    endsExtra?: React.ReactNode;
}

const ONE_STEP: readonly StageLike[] = [{ id: 'file', name: 'Application', stageType: 'review' }];

/** Each act's icon (Font Awesome), by what it does. */
function iconOf(d: Decision): string {
    switch (d.key) {
        case 'application_next': return invitesToInterview(d) ? 'fa-calendar-plus' : d.label === 'Ready to decide' ? 'fa-scale-balanced' : 'fa-arrow-right';
        case 'application_resume': return 'fa-play';
        case 'application_decline': return 'fa-xmark';
        case 'application_schedule': return 'fa-calendar-plus';
        case 'application_accept': return 'fa-user-check';
        default: return 'fa-circle-dot';
    }
}

/** A card's icon, by the act it runs: an application's by default; another kind's file passes its own. */
export type ActIcon = (d: Decision) => string;

/**
 * One act as a card: its icon, a short label and one plain line said before the click. The forward act is filled. The
 * application's file and the vetting checklist (`CaseSteps`) draw the same card.
 */
export function ActCard({ d, onRun, small = false, icon = iconOf }: { d: Decision; onRun: (d: Decision) => void; small?: boolean; icon?: ActIcon }) {
    const primary = d.tone === 'primary';
    const risk = d.tone === 'risk';
    return (
        <button
            type="button" onClick={() => onRun(d)} data-decision={d.key} data-tone={d.tone} aria-describedby={`case-decision-${d.key}`}
            className={cx('flex min-h-11 min-w-0 items-start gap-3 rounded-xl border text-left transition-colors', small ? 'px-3 py-2' : 'px-3.5 py-3',
                primary ? 'border-accent bg-accent-soft hover:brightness-110' : risk ? 'border-risk/40 bg-transparent hover:bg-risk/5' : 'border-line-strong bg-panel-2 hover:border-accent-line')}
        >
            <i className={cx('fa-solid mt-0.5', small ? 'text-[12px]' : 'text-[15px]', icon(d), primary ? 'text-accent' : risk ? 'text-risk' : 'text-ink-2')} aria-hidden="true" />
            <span className="flex min-w-0 flex-col gap-0.5">
                <span className={cx('font-semibold', small ? 'text-[12.5px]' : 'text-[13.5px]', risk ? 'text-risk' : 'text-ink')}>{d.label}</span>
                <span id={`case-decision-${d.key}`} className="text-[12px] leading-[1.45] text-mute" data-consequence="">{d.consequence}</span>
            </span>
        </button>
    );
}

/** A stage's notes, newest first, a page of the latest few at a time on the kit Pager (never an inner scroll box). */
function StageNotes({ i, notes, label, p }: { i: number; notes: readonly CaseEntryView[]; label: string; p: ApplicationStepsProps }) {
    const newest = React.useMemo(() => [...notes].reverse(), [notes]);
    const paged = usePagedRows(newest, LATEST_NOTES);
    if (newest.length === 0) return null;
    return (
        <div className="flex flex-col gap-1" data-testid={`case-step-log-${i}`}>
            <Timeline label={label}>
                {paged.rows.map((e) => (
                    <LogEntry key={e.id} e={e} file={p.file} now={p.now} selfId={p.selfId} sending={p.sending.has(e.id)} edit={p.edit} onOpenLink={p.onOpenLink} internalMark={false} />
                ))}
            </Timeline>
            {paged.pages > 1 && (
                <div data-testid={`case-step-pages-${i}`}>
                    <Pager page={paged.page} pages={paged.pages} total={paged.total} noun="notes" nounOne="note" order="newest first" words="time" onPage={paged.setPage} label={`Notes at ${label}`} className="mt-1" />
                </div>
            )}
        </div>
    );
}

export default function ApplicationSteps(p: ApplicationStepsProps) {
    const { file: f } = p;
    const usable = p.stages.length > 0 && (p.decided || p.at >= 0);
    const stages = usable ? p.stages : ONE_STEP;
    const last = stages.length - 1;
    const at = usable ? p.at : 0;
    const filed = usable ? fileApplication(p.entries, stages, at, p.complete) : { byStage: new Map([[0, [...p.entries].reverse()]]), left: new Map<number, { to: number; at: string }>(), entered: new Map<number, string>(), ended: 0 };
    // Where a decided application closed: its card's stage, else where its log ends; an accept is at the last stage.
    const endedAt = !p.decided ? at : f.outcome === 'accepted' ? last : at >= 0 ? at : filed.ended;
    const skipped = new Set<number>();
    if (usable && p.internal) {
        stages.forEach((s, i) => { if (s.stageType === 'screening' && i !== at && (filed.byStage.get(i) ?? []).length === 0) skipped.add(i); });
    }
    const states: StageState[] = usable
        ? stageStates({ count: stages.length, at, decided: p.decided, endedAt, skipped })
        : [p.decided ? 'outcome' : 'now'];
    const [openFolds, setOpenFolds] = useState<ReadonlySet<number>>(() => new Set());
    const [nowFolded, setNowFolded] = useState(false);
    // The unsent note outlives the stage it was begun at: a move, or the pipeline landing, re-seats the composer.
    const [draft, setDraft] = useState<ComposerDraft>({ kind: 'note', internal: true, message: '', by: '', linkText: '' });
    const flip = (set: React.Dispatch<React.SetStateAction<ReadonlySet<number>>>, i: number) => set((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; });
    const hidden = p.hiddenActs ?? new Set<string>();
    const shownActs = p.decisions.filter((d) => !hidden.has(d.key));
    const onStage = shownActs.filter((d) => d.key !== 'application_decline');
    const ends = shownActs.filter((d) => d.key === 'application_decline');
    const go = (i: number) => {
        if (states[i] === 'done') setOpenFolds((s) => new Set(s).add(i));
        if (states[i] === 'now') setNowFolded(false);
        document.getElementById(`case-step-${i}`)?.scrollIntoView?.({ block: 'start' });
    };
    const held = f.outcome === 'on_hold' ? p.entries.find((e) => e.action === 'on_hold')?.createdAt ?? null : null;
    const since = held ?? f.stageEnteredAt ?? filed.entered.get(at) ?? (at === 0 && p.complete ? f.createdAt : null);
    const due = !p.decided && !p.held ? dueLine(f.stageDueAt, p.now, 'Due') : null;

    return (
        <section aria-labelledby="case-procedure-title" className="flex min-w-0 flex-col gap-3" data-testid="case-procedure">
            <MonoLabel as="h2" id="case-procedure-title" size="md" tone="mute" weight="semibold" tracking="narrow">The pipeline</MonoLabel>
            {p.pipelineFailed && <ReadFailed what="the pipeline" onRetry={p.onRetryPipeline} />}
            {p.cardMissing && <ReadFailed what="the application's stage" words="Couldn't place this application on the pipeline, so its stage isn't shown." onRetry={p.onRetryPipeline} />}
            {p.pipelinePending && (
                <div role="status" aria-label="Reading the pipeline" aria-busy="true" data-testid="case-pipeline-reading" className="py-2">
                    <SkeletonRows rows={4} bar="h-16" delay={SKELETON_DELAY_MS} />
                </div>
            )}
            {!p.pipelinePending && (
                <nav aria-label="Steps" className="flex gap-1.5 overflow-x-auto pb-1 md:hidden" data-testid="case-step-strip">
                    {stages.map((s, i) => (
                        <button
                            key={s.id} type="button" onClick={() => go(i)} aria-current={states[i] === 'now' ? 'step' : undefined}
                            className={cx('flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-[12.5px]', states[i] === 'now' ? 'border-accent-line bg-accent-soft font-semibold text-ink' : 'border-line bg-panel-2 text-mute')}
                        >
                            <span className="font-mono text-[11px]">{i + 1}</span>{s.name}
                        </button>
                    ))}
                </nav>
            )}
            {!p.pipelinePending && (
                <ol className="flex flex-col" aria-label="The pipeline">
                    {stages.map((s, i) => {
                        const st = states[i];
                        const isNow = st === 'now';
                        const notes = filed.byStage.get(i) ?? [];
                        const passed = st === 'done' || st === 'skipped';
                        const ahead = st === 'next' || st === 'later' || st === 'last' || st === 'not_reached';
                        const foldOpen = openFolds.has(i);
                        const open = isNow ? !nowFolded : st === 'outcome' ? true : foldOpen;
                        const closedHere = p.decided && st === 'done' && i === endedAt && i !== last ? { outcome: f.outcome, at: f.decidedAt } : null;
                        const summary = st === 'done'
                            ? (closedHere ? doneSummary({ stages, index: i, left: null, closedHere }) : (p.summaryOf?.(s, i) ?? doneSummary({ stages, index: i, left: filed.left.get(i) ?? null, closedHere: null })))
                            : st === 'skipped' ? 'Not needed for a member moving' : null;
                        const content = isNow ? p.stageContent?.(s, i, i === last && usable) : null;
                        const past = st === 'done' ? (p.pastContent?.(s, i) ?? null) : null;
                        // A passed stage opens when it has something to show: what it held, or its notes.
                        const opens = passed && (past !== null || notes.length > 0);
                        const acts = isNow ? onStage : [];
                        return (
                            <li key={s.id} id={`case-step-${i}`} data-step={s.id} data-step-state={st} aria-current={isNow ? 'step' : undefined} className="flex gap-3">
                                <div className="flex w-7 shrink-0 flex-col items-center" aria-hidden="true">
                                    <span className={cx('flex size-7 items-center justify-center rounded-full border font-mono text-[11.5px] font-semibold',
                                        isNow ? 'border-accent bg-accent text-on-accent' : st === 'done' || st === 'outcome' ? 'border-ok/50 bg-ok/10 text-ok' : 'border-line-strong text-dim')}>
                                        {st === 'done' ? <i className="fa-solid fa-check text-[10px]" /> : i + 1}
                                    </span>
                                    {i < last && <span className="my-1 w-px flex-1 bg-line-strong" />}
                                </div>
                                <article
                                    aria-labelledby={`case-step-title-${i}`} data-capture="classified"
                                    className={cx('mb-3 flex min-w-0 flex-1 flex-col gap-3 rounded-xl border', isNow ? 'border-accent-line bg-panel-2 p-4' : st === 'outcome' ? 'border-ok/40 bg-panel-2 p-4' : ahead ? 'border-dashed border-line px-4 py-3 opacity-80' : 'border-line bg-well px-4 py-3')}
                                >
                                    <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                        <h3 id={`case-step-title-${i}`} className={cx('text-[15px] font-semibold', ahead ? 'text-ink-2' : 'text-ink')}>
                                            {isNow ? (
                                                <button type="button" className="text-left" aria-expanded={open} aria-controls={`case-step-body-${i}`} onClick={() => setNowFolded((v) => !v)} data-testid={`case-step-toggle-${i}`}>{s.name}</button>
                                            ) : opens ? (
                                                <button type="button" className="text-left hover:underline focus-visible:underline" aria-expanded={foldOpen} aria-controls={`case-step-body-${i}`} onClick={() => flip(setOpenFolds, i)} data-testid={`case-step-toggle-${i}`}>{s.name}</button>
                                            ) : s.name}
                                        </h3>
                                        <MonoLabel size="md" weight="semibold" tracking="narrow" tone={isNow ? 'accent' : st === 'outcome' ? 'ok' : st === 'done' ? 'ok' : 'mute'}
                                            className={cx('rounded-md border px-1.5 py-0.5', isNow ? 'border-accent-line' : st === 'outcome' || st === 'done' ? 'border-ok/40' : 'border-line')} data-testid={`case-step-tag-${i}`}>
                                            {usable || !isNow ? stageTag(st, p.held, f.outcome) : (p.held ? 'Held here' : 'Now')}
                                        </MonoLabel>
                                        {isNow && since && <span className="text-[12px] text-mute" data-testid="case-step-since">{`${held ? 'Held since' : 'Since'} ${shortDate(since)}`}</span>}
                                        {isNow && due && <span className="text-[12px] text-mute" data-testid="case-step-due">{due}</span>}
                                        {summary && <span className="text-[12.5px] text-ink-2" data-testid={`case-step-summary-${i}`}>{summary}</span>}
                                        {opens && (
                                            <ActionButton variant="link" size="sm" className="ml-auto max-md:min-h-11" aria-expanded={foldOpen} aria-controls={`case-step-body-${i}`} onClick={() => flip(setOpenFolds, i)} data-testid={`case-step-fold-${i}`}>
                                                {notes.length > 0 ? notesWords(notes.length, p.complete) : 'Details'}
                                                <i aria-hidden="true" className={cx('fa-solid fa-chevron-down ml-1.5 text-[9px] transition-transform duration-150', foldOpen && 'rotate-180')} />
                                            </ActionButton>
                                        )}
                                        {passed && notes.length === 0 && !p.complete && <span className={cx('text-[12px] text-mute', !opens && 'ml-auto')}>{notesWords(0, false)}</span>}
                                    </header>
                                    {ahead && <p className="text-[12.5px] text-mute" data-testid={`case-step-ahead-${i}`}>{st === 'not_reached' ? 'It closed before this stage.' : stageAhead(s, i === last)}</p>}

                                    {open && (
                                        <div id={`case-step-body-${i}`} className="flex min-w-0 flex-col gap-3">
                                            {st === 'outcome' && p.outcome}
                                            {isNow && p.held && f.outcomeReason && <p className="text-[12.5px] text-mute" data-testid="case-hold-reason">{`On hold: ${f.outcomeReason}`}</p>}
                                            {isNow && p.interviewsLine && <p className="text-[12.5px] text-mute" data-testid="case-interviews-line">{p.interviewsLine}</p>}
                                            {content}
                                            {acts.length > 0 && (
                                                <div className="flex flex-col gap-2" role="group" aria-labelledby={`case-step-acts-title-${i}`}>
                                                    <MonoLabel as="h4" id={`case-step-acts-title-${i}`} size="sm" tone="dim" weight="semibold">What you can do</MonoLabel>
                                                    <div className="grid gap-2 sm:grid-cols-2" data-testid={`case-step-acts-${i}`}>
                                                        {acts.map((d) => <ActCard key={d.key} d={d} onRun={p.onDecision} />)}
                                                    </div>
                                                </div>
                                            )}
                                            {(isNow || st === 'outcome') && (notes.length > 0 || (isNow && p.acting)) && (
                                                <div className="flex flex-col gap-2">
                                                    <MonoLabel as="h4" size="sm" tone="dim" weight="semibold">{`Notes at this step · ${notesWords(notes.length, p.complete).replace(/ notes?$/, '')}`}</MonoLabel>
                                                    {isNow && p.acting && (
                                                        <div className="flex flex-col gap-1">
                                                            <span className="text-[12px] text-mute">Staff only, never shown to the applicant.</span>
                                                            <Composer members={p.members} post={p.post} internalOnly draft={draft} onDraft={setDraft} />
                                                        </div>
                                                    )}
                                                    <StageNotes i={i} notes={notes} label={isNow ? 'Case log' : `On the log at ${s.name}`} p={p} />
                                                    {isNow && notes.length === 0 && <p className="text-[12.5px] text-mute">{p.complete ? 'Nothing on the log at this step yet.' : 'Nothing at this step on the page read so far.'}</p>}
                                                </div>
                                            )}
                                            {isNow && p.olderControl}
                                            {past !== null && <div className="flex min-w-0 flex-col gap-3" data-testid={`case-step-past-${i}`}>{past}</div>}
                                            {passed && <StageNotes i={i} notes={notes} label={`On the log at ${s.name}`} p={p} />}
                                        </div>
                                    )}
                                </article>
                            </li>
                        );
                    })}
                </ol>
            )}
            <Ends acts={ends} onRun={p.onDecision} form={p.declineForm} extra={p.endsExtra} />
        </section>
    );
}

/**
 * "Other ways it ends": its acts as smaller cards (Decline, Close), a form in place while open, the court's slot; drawn only
 * when something is in it. The vetting checklist (`CaseSteps`) draws the same section with its own icons.
 */
export function Ends({ acts, onRun, form, extra, icon }: { acts: readonly Decision[]; onRun: (d: Decision) => void; form?: React.ReactNode; extra?: React.ReactNode; icon?: ActIcon }) {
    const slotRef = useRef<HTMLDivElement>(null);
    const [filled, setFilled] = useState(false);
    useLayoutEffect(() => {
        const has = (slotRef.current?.childElementCount ?? 0) > 0;
        if (has !== filled) setFilled(has);
    }, [extra, filled]);
    const shown = acts.length > 0 || filled || !!form;
    return (
        <div className={shown ? 'flex flex-col gap-2' : 'hidden'} data-testid={shown ? 'case-ends' : undefined} role={shown ? 'group' : undefined} aria-labelledby={shown ? 'case-ends-title' : undefined}>
            {shown && <MonoLabel as="h3" id="case-ends-title" size="md" tone="mute" weight="semibold" tracking="narrow">Other ways it ends</MonoLabel>}
            <div className="grid gap-2 sm:grid-cols-3">
                {acts.map((d) => <ActCard key={d.key} d={d} onRun={onRun} icon={icon} small />)}
                <div ref={slotRef} className="contents">{extra}</div>
            </div>
            {form}
        </div>
    );
}
