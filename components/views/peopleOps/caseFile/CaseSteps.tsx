import React, { useLayoutEffect, useRef, useState } from 'react';
import { ActionButton } from '../../../shared/ui';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import Timeline from '../../../shared/ui/surface/Timeline';
import MonoLabel from '../../../shared/ui/surface/MonoLabel';
import { cx } from '../../../shared/ui/surface/cx';
import type { ChipMember } from '../../../shared/MemberPick';
import { ReadFailed } from '../ReadFailed';
import {
    OUTCOME_WORDS, dueWords, shortDate, type CaseEntryView, type CaseFileView as CaseFileData, type Decision, type DecisionKey, type ResponseView,
} from './caseFileModel';
import { checklistActs, foldWords, sinceOf, stepAhead, stepOfDecision, type NowView, type Procedure } from './caseProcedure';
import { Composer, LogEntry, type ComposerDraft } from './CaseLog';
import { ActCard, Ends } from './ApplicationSteps';
import { SkeletonRows } from '../../../shared/ui/surface/Skeleton';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';

/**
 * The case file's procedure: the header's Now box, the steps down the page with a spine, each step saying its state, the acts
 * that move it, and (the open one) what waits, the log entries written at that stage (oldest first) and the composer; done
 * steps fold to a count. "Other ways it ends" holds the acts that leave the road. Presentational: the file's view owns the
 * reads, the dialogs and the writers; every act drawn is one `decisionsFor` offered this viewer.
 */

const DAY_MS = 86_400_000;

/** The Now box: whose move it is, always (for a reader who may not act too), then what is due. */
export function NowBox({ now, flavour }: { now: NowView; flavour?: string }) {
    return (
        <div className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-accent-line bg-accent-soft px-4 py-3 lg:min-w-[260px]" data-testid="case-now">
            <MonoLabel as="span" size="md" tone="mute" weight="semibold" tracking="narrow">{now.step}</MonoLabel>
            <span className="text-[15px] font-semibold text-ink" data-testid="case-now-move">
                {now.prefix}
                {now.userId !== null && <MemberChip userId={now.userId} density="inline" shift={null} />}
                {now.name !== null && now.name}
                {now.suffix}
            </span>
            {flavour && <span className="text-[12.5px] text-mute">{flavour}</span>}
            {now.due && <span className={cx('text-[12.5px]', now.overdue ? 'font-semibold text-risk' : 'text-ink-2')} data-testid="case-now-due">{now.due}</span>}
        </div>
    );
}

/** One act, drawn on the step it moves: its label and the consequence it says before the click. */
export function ActButton({ d, onRun, busy }: { d: Decision; onRun: (d: Decision) => void; busy?: boolean }) {
    return (
        <button
            type="button" onClick={() => onRun(d)} data-decision={d.key} aria-describedby={`case-decision-${d.key}`} disabled={busy}
            className={cx('flex min-h-11 min-w-0 flex-col gap-0.5 rounded-xl border px-3 py-2.5 text-left transition-colors',
                d.tone === 'primary' ? 'border-ok/40 bg-ok/5 hover:bg-ok/10' : d.tone === 'risk' ? 'border-risk/40 bg-risk/5 hover:bg-risk/10' : 'border-line bg-panel hover:bg-ghost')}
        >
            <span className={cx('text-[13px] font-semibold', d.tone === 'primary' ? 'text-ok' : d.tone === 'risk' ? 'text-risk' : 'text-ink')}>{d.label}</span>
            <span id={`case-decision-${d.key}`} className="text-[12px] leading-[1.45] text-mute" data-consequence="">{d.consequence}</span>
        </button>
    );
}

export interface ProcedureViewProps {
    file: CaseFileData;
    proc: Procedure;
    /** Every entry as read (newest first), with a posted one painted and an edit applied: the filing and the facts come off it. */
    entries: readonly CaseEntryView[];
    /** The entries under each step, oldest first inside (caseProcedure `fileEntries`). */
    filed: ReadonlyMap<number, readonly CaseEntryView[]>;
    /** The log is all loaded: a count is a count, and "since" can be said. */
    complete: boolean;
    /** The log's filter, applied to what each step lists. */
    keep: (e: CaseEntryView) => boolean;
    now: number;
    selfId: number | null;
    decisions: readonly Decision[];
    onDecision: (d: Decision) => void;
    /** The viewer may add to the log (a caseworker who writes the undecided case). */
    acting: boolean;
    held: boolean;
    response: ResponseView;
    /** Conduct: the Due acts for an acting caseworker on an undecided case the subject has a login for. */
    due?: { chase: () => void; proceed: () => void; extend: () => void; ask: () => void } | null;
    sending: ReadonlySet<string>;
    edit: (e: CaseEntryView, message: string) => Promise<string | null>;
    onOpenLink?: (link: { source: string; id: string }) => void;
    members: readonly ChipMember[];
    post: React.ComponentProps<typeof Composer>['post'];
    /** An application's log carries no Internal switch: nothing on it reaches the applicant. */
    internalOnly: boolean;
    /** The courts' notice, drawn above the steps (a vetting case's checks are `stepContent`, inside the step). */
    above?: React.ReactNode;
    /** The decided outcome, drawn in the last step. */
    outcome?: React.ReactNode;
    endsExtra?: React.ReactNode;
    /** An application: its interviews line, and whether the org's pipeline could be read (a failed read says so, with Try again). */
    interviewsLine?: string | null;
    /** An application's pipeline is being read: the steps wait for it (they would be redrawn under a typed note when it lands). */
    pipelinePending?: boolean;
    pipelineFailed?: boolean;
    /** The pipeline was read but this card's stage is not in it: said, with Try again, and no act that sends a stage is offered. */
    cardMissing?: boolean;
    onRetryPipeline?: () => void;
    /** The control the log's filter is drawn as, and the older-entries controls. */
    filterControl?: React.ReactNode;
    olderControl?: React.ReactNode;
    /** A transfer: the unit leads' words are not read here; the answer a lead gave is the log's. */
    kindWords: { pipelineTitle: string; pipelineNote?: string };
    /**
     * 'checklist' (direction C's language): a done step folds to one row, the step it is at is open with what it holds and
     * the acts that move it under "What you can do" (Grant only at Sign-off; Refuse beside Close under "Other ways it ends",
     * `checklistActs`), the steps ahead are dim rows saying what happens there. Default 'ladder' (direction B): each act on
     * the step it moves.
     */
    layout?: 'ladder' | 'checklist';
    /** The checklist's open step holds this (a vetting case's checks): the step it is at, or the outcome once decided. */
    stepContent?: React.ReactNode;
}

const timeLeftBar = (since: string | null, dueIso: string | null, now: number): { gone: number; total: number } | null => {
    const a = since ? Date.parse(since) : NaN;
    const b = dueIso ? Date.parse(dueIso) : NaN;
    if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return null;
    const total = Math.max(1, Math.round((b - a) / DAY_MS));
    return { total, gone: Math.min(total, Math.max(0, Math.round((now - a) / DAY_MS))) };
};

export default function ProcedureView(p: ProcedureViewProps) {
    return p.layout === 'checklist' ? <ChecklistView {...p} /> : <LadderView {...p} />;
}

type StepState = 'now' | 'done' | 'next' | 'later' | 'outcome';
const stateOfStep = (proc: Procedure, i: number): StepState => {
    if (proc.decided) return i === proc.steps.length - 1 ? 'outcome' : 'done';
    return i === proc.current ? 'now' : i < proc.current ? 'done' : i === proc.current + 1 ? 'next' : 'later';
};
const tagOfStep = (st: StepState, i: number, last: number, held: boolean, outcome: string | null): string =>
    st === 'now' ? (held ? 'Held here' : 'Now') : st === 'done' ? 'Done' : st === 'next' ? 'Next' : st === 'outcome' ? (OUTCOME_WORDS[outcome ?? ''] ?? 'Decided') : i === last ? 'Last' : 'Later';

function LadderView(p: ProcedureViewProps) {
    const { file: f, proc, filed, complete, keep } = p;
    const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
    // The unsent entry outlives the open step: a stage move, a lead's answer or the pipeline landing re-seats the composer.
    const [draft, setDraft] = useState<ComposerDraft>({ kind: 'note', internal: true, message: '', by: '', linkText: '' });
    const toggle = (i: number) => setOpen((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; });
    const last = proc.steps.length - 1;
    const onStep = (i: number) => p.decisions.filter((d) => stepOfDecision(d.key, proc, f.kind) === i);
    const ends = p.decisions.filter((d) => stepOfDecision(d.key, proc, f.kind) === null);
    const stateOf = (i: number) => stateOfStep(proc, i);
    const tag = (st: StepState, i: number) => tagOfStep(st, i, last, p.held, f.outcome);
    const go = (i: number) => {
        if (stateOf(i) === 'done') setOpen((s) => new Set(s).add(i));
        document.getElementById(`case-step-${i}`)?.scrollIntoView?.({ block: 'start' });
    };

    return (
        <section aria-labelledby="case-procedure-title" className="flex min-w-0 flex-col gap-3" data-testid="case-procedure">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <MonoLabel as="h2" id="case-procedure-title" size="md" tone="mute" weight="semibold" tracking="narrow">{p.kindWords.pipelineTitle}</MonoLabel>
                {p.kindWords.pipelineNote && <span className="text-[12px] text-mute">{p.kindWords.pipelineNote}</span>}
                {p.filterControl}
            </div>
            {p.above}
            {p.pipelineFailed && <ReadFailed what="the pipeline" onRetry={p.onRetryPipeline} />}
            {p.cardMissing && <ReadFailed what="the application's stage" words="Couldn't place this application on the pipeline, so its stage isn't shown." onRetry={p.onRetryPipeline} />}
            {p.pipelinePending && (
                <div role="status" aria-label="Reading the pipeline" aria-busy="true" data-testid="case-pipeline-reading" className="py-2">
                    <SkeletonRows rows={4} bar="h-16" delay={SKELETON_DELAY_MS} />
                </div>
            )}
            {/* A phone reads the step strip first, then the open step. */}
            {!p.pipelinePending && <nav aria-label="Steps" className="flex gap-1.5 overflow-x-auto pb-1 md:hidden" data-testid="case-step-strip">
                {proc.steps.map((s, i) => {
                    const st = stateOf(i);
                    return (
                        <button
                            key={s.key} type="button" onClick={() => go(i)} aria-current={st === 'now' ? 'step' : undefined}
                            className={cx('flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-[12.5px]', st === 'now' ? 'border-accent-line bg-accent-soft font-semibold text-ink' : 'border-line bg-panel text-mute')}
                        >
                            <span className="font-mono text-[11px]">{i + 1}</span>{s.label}
                        </button>
                    );
                })}
            </nav>}
            {!p.pipelinePending && <ol className="flex flex-col" aria-label={p.kindWords.pipelineTitle}>
                {proc.steps.map((s, i) => {
                    const st = stateOf(i);
                    const own = (filed.get(i) ?? []).filter(keep);
                    const acts = onStep(i);
                    const isNow = st === 'now';
                    const expanded = isNow || st === 'outcome' || open.has(i);
                    const since = isNow ? sinceOf(f, proc, filed, p.entries, complete, i) : null;
                    const bar = isNow && p.response === 'asked' ? timeLeftBar(since, f.stageDueAt, p.now) : null;
                    const dueNote = isNow && f.kind === 'conduct' && p.response === 'asked' ? dueWords(f.stageDueAt, p.now) : null;
                    return (
                        <li key={s.key} id={`case-step-${i}`} data-step={s.key} data-step-state={st} aria-current={isNow ? 'step' : undefined} className="flex gap-3">
                            <div className="flex w-7 shrink-0 flex-col items-center" aria-hidden="true">
                                <span className={cx('flex size-7 items-center justify-center rounded-full border font-mono text-[11.5px] font-semibold',
                                    isNow ? 'border-accent bg-accent text-on-accent' : st === 'done' || st === 'outcome' ? 'border-ok/50 bg-ok/10 text-ok' : 'border-line-strong text-dim')}>
                                    {st === 'done' ? <i className="fa-solid fa-check text-[10px]" /> : i + 1}
                                </span>
                                {i < last && <span className="my-1 w-px flex-1 bg-line-strong" />}
                            </div>
                            <article aria-labelledby={`case-step-title-${i}`} className={cx('mb-3 flex min-w-0 flex-1 flex-col gap-3 rounded-xl border p-4', isNow ? 'border-accent-line bg-panel' : 'border-line bg-panel/60')} data-capture="classified">
                                <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                    <h3 id={`case-step-title-${i}`} className="text-[15px] font-semibold text-ink">
                                        {/* A step that folds opens on its name too, as on its count. */}
                                        {!isNow && st !== 'outcome' && (st === 'done' || own.length > 0) ? (
                                            <button type="button" className="text-left hover:underline focus-visible:underline" aria-expanded={expanded} onClick={() => toggle(i)} data-testid={`case-step-toggle-${i}`}>{s.label}</button>
                                        ) : s.label}
                                    </h3>
                                    <MonoLabel size="md" weight="semibold" tracking="narrow" tone={isNow ? 'accent' : st === 'outcome' ? 'ok' : 'mute'} className={cx('rounded-md border px-1.5 py-0.5', isNow ? 'border-accent-line' : st === 'outcome' ? 'border-ok/40' : 'border-line')} data-testid={`case-step-tag-${i}`}>{f.kind === 'transfer' && i === 1 && st === 'done' && !p.entries.some((x) => x.action === 'transfer_losing') ? 'Passed' : tag(st, i)}</MonoLabel>
                                    {isNow && since && <span className="text-[12px] text-mute" data-testid="case-step-since">{`Since ${shortDate(since)}`}</span>}
                                    {isNow && f.stageDueAt && f.kind !== 'application' && <span className="text-[12px] text-mute">{`Stage due ${shortDate(f.stageDueAt)}`}</span>}
                                    {/* A done step folds; so does any other step holding entries (a move back files them under a later step). */}
                                    {!expanded && (st === 'done' || own.length > 0) && (
                                        <ActionButton variant="link" size="sm" className="ml-auto max-md:min-h-11" aria-expanded={false} onClick={() => toggle(i)} data-testid={`case-step-fold-${i}`}>
                                            {foldWords(own.length, complete)}
                                        </ActionButton>
                                    )}
                                    {expanded && !isNow && st !== 'outcome' && (st === 'done' || own.length > 0) && (
                                        <ActionButton variant="link" size="sm" className="ml-auto max-md:min-h-11" aria-expanded onClick={() => toggle(i)} data-testid={`case-step-fold-${i}`}>
                                            {foldWords(own.length, complete)}
                                        </ActionButton>
                                    )}
                                </header>

                                {st === 'outcome' && p.outcome}

                                {isNow && (
                                    <>
                                        {dueNote && (
                                            <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-well p-3" data-testid="case-waiting">
                                                <MonoLabel as="span" size="md" tone="mute" weight="semibold" tracking="narrow">Waiting on</MonoLabel>
                                                <span className="flex flex-wrap items-center gap-2 text-[13px] text-ink">
                                                    {f.subjectUserId !== null ? <MemberChip userId={f.subjectUserId} density="inline" shift={null} /> : (f.subjectName || 'The member')}
                                                    <span>{"'s response"}</span>
                                                </span>
                                                <span className={cx('text-[12.5px]', dueNote.overdue ? 'font-semibold text-risk' : 'text-mute')} data-testid="case-due-line">{dueNote.text}</span>
                                                {bar && (
                                                    <span role="img" aria-label={`${bar.gone} of ${bar.total} days gone`} className="flex flex-col gap-1">
                                                        <span className="block h-1.5 overflow-hidden rounded-full bg-line"><span className={cx('block h-full rounded-full', dueNote.overdue ? 'bg-risk' : 'bg-accent')} style={{ width: `${Math.round((bar.gone / bar.total) * 100)}%` }} /></span>
                                                    </span>
                                                )}
                                            </div>
                                        )}
                                        {p.held && f.outcomeReason && <p className="text-[12.5px] text-mute" data-testid="case-hold-reason">{`On hold: ${f.outcomeReason}`}</p>}
                                        {p.interviewsLine && <p className="text-[12.5px] text-mute" data-testid="case-interviews-line">{p.interviewsLine}</p>}
                                    </>
                                )}

                                {st !== 'outcome' && acts.length > 0 && (
                                    <div className="grid gap-2 sm:grid-cols-2" data-testid={`case-step-acts-${i}`}>
                                        {acts.map((d) => <ActButton key={d.key} d={d} onRun={p.onDecision} />)}
                                    </div>
                                )}

                                {isNow && p.due && f.kind === 'conduct' && <DueActs response={p.response} due={p.due} last={p.entries.find((e) => e.action === 'chase') ?? null} />}

                                {expanded && own.length > 0 && (
                                    <div data-testid={`case-step-log-${i}`}>
                                        <Timeline label={isNow ? 'Case log' : `On the log at ${s.label}`}>
                                            {own.map((e) => (
                                                <LogEntry key={e.id} e={e} file={f} now={p.now} selfId={p.selfId} sending={p.sending.has(e.id)} edit={p.edit} onOpenLink={p.onOpenLink} internalMark={!p.internalOnly} />
                                            ))}
                                        </Timeline>
                                    </div>
                                )}
                                {isNow && own.length === 0 && <p className="text-[12.5px] text-mute">{complete ? 'Nothing on the log at this step yet.' : 'Nothing at this step on the page read so far.'}</p>}
                                {isNow && i === proc.current && p.olderControl}
                                {isNow && p.acting && (
                                    <div className="flex flex-col gap-1">
                                        {p.internalOnly && <span className="text-[12px] text-mute">Staff only, never shown to the applicant.</span>}
                                        <Composer members={p.members} post={p.post} internalOnly={p.internalOnly} draft={draft} onDraft={setDraft} />
                                    </div>
                                )}
                            </article>
                        </li>
                    );
                })}
            </ol>}
            <EndsSection acts={ends} onRun={p.onDecision} extra={p.endsExtra} />
        </section>
    );
}

// ── The checklist ──────────────────────────────────────

/** Each act's icon (Font Awesome), by what it does. */
const ACT_ICON: Readonly<Partial<Record<DecisionKey, string>>> = Object.freeze({
    stage_next: 'fa-arrow-right', stage_back: 'fa-rotate-left', vetting_grant: 'fa-lock-open', vetting_refuse: 'fa-lock',
    close: 'fa-circle-xmark', refer_command: 'fa-arrow-up', finding: 'fa-gavel', appeal_uphold: 'fa-check', appeal_decline: 'fa-xmark',
    appeal_refer: 'fa-share', transfer_approve: 'fa-check', transfer_decline: 'fa-xmark', transfer_post: 'fa-right-left',
    transfer_lead_endorse: 'fa-check', transfer_lead_decline: 'fa-xmark',
});
/** The checklist's acts are drawn as the application file's cards (`ActCard`), with these icons. */
const stepIcon = (d: Decision): string => ACT_ICON[d.key] ?? 'fa-circle-dot';

function ChecklistView(p: ProcedureViewProps) {
    const { file: f, proc, filed, complete, keep } = p;
    const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
    // The unsent entry outlives the open step: a stage move re-seats the composer.
    const [draft, setDraft] = useState<ComposerDraft>({ kind: 'note', internal: true, message: '', by: '', linkText: '' });
    const toggle = (i: number) => setOpen((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; });
    const last = proc.steps.length - 1;
    const acts = checklistActs(p.decisions, proc, f.kind);
    const go = (i: number) => {
        if (stateOfStep(proc, i) === 'done') setOpen((s) => new Set(s).add(i));
        document.getElementById(`case-step-${i}`)?.scrollIntoView?.({ block: 'start' });
    };

    return (
        <section aria-labelledby="case-procedure-title" className="flex min-w-0 flex-col gap-3" data-testid="case-procedure" data-layout="checklist">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <MonoLabel as="h2" id="case-procedure-title" size="md" tone="mute" weight="semibold" tracking="narrow">{p.kindWords.pipelineTitle}</MonoLabel>
                {p.kindWords.pipelineNote && <span className="text-[12px] text-mute">{p.kindWords.pipelineNote}</span>}
                {p.filterControl}
            </div>
            {p.above}
            {/* A phone reads the step strip first, then the open step. */}
            <nav aria-label="Steps" className="flex gap-1.5 overflow-x-auto pb-1 md:hidden" data-testid="case-step-strip">
                {proc.steps.map((s, i) => {
                    const st = stateOfStep(proc, i);
                    return (
                        <button
                            key={s.key} type="button" onClick={() => go(i)} aria-current={st === 'now' ? 'step' : undefined}
                            className={cx('flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-[12.5px]', st === 'now' ? 'border-accent-line bg-accent-soft font-semibold text-ink' : 'border-line bg-panel-2 text-mute')}
                        >
                            <span className="font-mono text-[11px]">{i + 1}</span>{s.label}
                        </button>
                    );
                })}
            </nav>
            <ol className="flex flex-col" aria-label={p.kindWords.pipelineTitle}>
                {proc.steps.map((s, i) => {
                    const st = stateOfStep(proc, i);
                    const own = (filed.get(i) ?? []).filter(keep);
                    const isNow = st === 'now';
                    const isOutcome = st === 'outcome';
                    const ahead = st === 'next' || st === 'later';
                    // A done step folds to one row; so does a step ahead holding entries (a move back files them there).
                    const opens = (st === 'done' || ahead) && own.length > 0;
                    const expanded = isNow || isOutcome || (opens && open.has(i));
                    const since = isNow ? sinceOf(f, proc, filed, p.entries, complete, i) : null;
                    const bar = isNow && p.response === 'asked' ? timeLeftBar(since, f.stageDueAt, p.now) : null;
                    const dueNote = isNow && f.kind === 'conduct' && p.response === 'asked' ? dueWords(f.stageDueAt, p.now) : null;
                    const aheadLine = ahead ? stepAhead(f.kind, s.key) : null;
                    const summary = st === 'done' && i === 0 ? `Opened ${shortDate(f.createdAt)}` : null;
                    return (
                        <li key={s.key} id={`case-step-${i}`} data-step={s.key} data-step-state={st} aria-current={isNow ? 'step' : undefined} className="flex gap-3">
                            <div className="flex w-7 shrink-0 flex-col items-center" aria-hidden="true">
                                <span className={cx('flex size-7 items-center justify-center rounded-full border font-mono text-[11.5px] font-semibold',
                                    isNow ? 'border-accent bg-accent text-on-accent' : st === 'done' || isOutcome ? 'border-ok/50 bg-ok/10 text-ok' : 'border-line-strong text-dim')}>
                                    {st === 'done' ? <i className="fa-solid fa-check text-[10px]" /> : i + 1}
                                </span>
                                {i < last && <span className="my-1 w-px flex-1 bg-line-strong" />}
                            </div>
                            <article
                                aria-labelledby={`case-step-title-${i}`} data-capture="classified"
                                className={cx('mb-3 flex min-w-0 flex-1 flex-col gap-3 rounded-xl border', isNow ? 'border-accent-line bg-panel-2 p-4' : isOutcome ? 'border-ok/40 bg-panel-2 p-4' : ahead ? 'border-dashed border-line px-4 py-3 opacity-80' : 'border-line bg-well px-4 py-3')}
                            >
                                <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                    <h3 id={`case-step-title-${i}`} className={cx('text-[15px] font-semibold', ahead ? 'text-ink-2' : 'text-ink')}>
                                        {/* A step that folds opens on its name too, as on its count. */}
                                        {opens ? (
                                            <button type="button" className="text-left hover:underline focus-visible:underline max-md:min-h-11" aria-expanded={expanded} aria-controls={`case-step-body-${i}`} onClick={() => toggle(i)} data-testid={`case-step-toggle-${i}`}>{s.label}</button>
                                        ) : s.label}
                                    </h3>
                                    <MonoLabel size="md" weight="semibold" tracking="narrow" tone={isNow ? 'accent' : isOutcome || st === 'done' ? 'ok' : 'mute'}
                                        className={cx('rounded-md border px-1.5 py-0.5', isNow ? 'border-accent-line' : isOutcome || st === 'done' ? 'border-ok/40' : 'border-line')} data-testid={`case-step-tag-${i}`}>
                                        {ahead && i === last ? 'Last' : tagOfStep(st, i, last, p.held, f.outcome)}
                                    </MonoLabel>
                                    {isNow && since && <span className="text-[12px] text-mute" data-testid="case-step-since">{`Since ${shortDate(since)}`}</span>}
                                    {isNow && f.stageDueAt && <span className="text-[12px] text-mute">{`Stage due ${shortDate(f.stageDueAt)}`}</span>}
                                    {summary && <span className="text-[12.5px] text-ink-2" data-testid={`case-step-summary-${i}`}>{summary}</span>}
                                    {opens && (
                                        <ActionButton variant="link" size="sm" className="ml-auto max-md:min-h-11" aria-expanded={expanded} aria-controls={`case-step-body-${i}`} onClick={() => toggle(i)} data-testid={`case-step-fold-${i}`}>
                                            {foldWords(own.length, complete)}
                                            <i aria-hidden="true" className={cx('fa-solid fa-chevron-down ml-1.5 text-[9px] transition-transform duration-150', expanded && 'rotate-180')} />
                                        </ActionButton>
                                    )}
                                    {st === 'done' && own.length === 0 && !complete && <span className="ml-auto text-[12px] text-mute">{foldWords(0, false)}</span>}
                                </header>
                                {aheadLine && !expanded && <p className="text-[12.5px] text-mute" data-testid={`case-step-ahead-${i}`}>{aheadLine}</p>}

                                {expanded && (
                                    <div id={`case-step-body-${i}`} className="flex min-w-0 flex-col gap-3">
                                        {isOutcome && p.outcome}
                                        {isNow && dueNote && (
                                            <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-well p-3" data-testid="case-waiting">
                                                <MonoLabel as="span" size="md" tone="mute" weight="semibold" tracking="narrow">Waiting on</MonoLabel>
                                                <span className="flex flex-wrap items-center gap-2 text-[13px] text-ink">
                                                    {f.subjectUserId !== null ? <MemberChip userId={f.subjectUserId} density="inline" shift={null} /> : (f.subjectName || 'The member')}
                                                    <span>{"'s response"}</span>
                                                </span>
                                                <span className={cx('text-[12.5px]', dueNote.overdue ? 'font-semibold text-risk' : 'text-mute')} data-testid="case-due-line">{dueNote.text}</span>
                                                {bar && (
                                                    <span role="img" aria-label={`${bar.gone} of ${bar.total} days gone`} className="flex flex-col gap-1">
                                                        <span className="block h-1.5 overflow-hidden rounded-full bg-line"><span className={cx('block h-full rounded-full', dueNote.overdue ? 'bg-risk' : 'bg-accent')} style={{ width: `${Math.round((bar.gone / bar.total) * 100)}%` }} /></span>
                                                    </span>
                                                )}
                                            </div>
                                        )}
                                        {isNow && p.held && f.outcomeReason && <p className="text-[12.5px] text-mute" data-testid="case-hold-reason">{`On hold: ${f.outcomeReason}`}</p>}
                                        {(isNow || isOutcome) && p.stepContent}
                                        {isNow && p.due && f.kind === 'conduct' && <DueActs response={p.response} due={p.due} last={p.entries.find((e) => e.action === 'chase') ?? null} />}
                                        {own.length > 0 && (
                                            <div data-testid={`case-step-log-${i}`}>
                                                <Timeline label={isNow ? 'Case log' : `On the log at ${s.label}`}>
                                                    {own.map((e) => (
                                                        <LogEntry key={e.id} e={e} file={f} now={p.now} selfId={p.selfId} sending={p.sending.has(e.id)} edit={p.edit} onOpenLink={p.onOpenLink} internalMark={!p.internalOnly} />
                                                    ))}
                                                </Timeline>
                                            </div>
                                        )}
                                        {isNow && own.length === 0 && <p className="text-[12.5px] text-mute">{complete ? 'Nothing on the log at this step yet.' : 'Nothing at this step on the page read so far.'}</p>}
                                        {isNow && p.olderControl}
                                        {isNow && p.acting && <Composer members={p.members} post={p.post} internalOnly={p.internalOnly} draft={draft} onDraft={setDraft} />}
                                        {isNow && acts.now.length > 0 && (
                                            <div className="flex flex-col gap-2" role="group" aria-labelledby={`case-step-acts-title-${i}`}>
                                                <MonoLabel as="h4" id={`case-step-acts-title-${i}`} size="sm" tone="dim" weight="semibold">What you can do</MonoLabel>
                                                <div className="grid gap-2 sm:grid-cols-2" data-testid={`case-step-acts-${i}`}>
                                                    {acts.now.map((d) => <ActCard key={d.key} d={d} onRun={p.onDecision} icon={stepIcon} />)}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </article>
                        </li>
                    );
                })}
            </ol>
            {/* "Other ways it ends" as the application file draws it (an act, or the court's slot; drawn only when filled). */}
            <Ends acts={acts.ends} onRun={p.onDecision} extra={p.endsExtra} icon={stepIcon} />
        </section>
    );
}

/** While you wait (conduct): ask for the response, or chase, extend, proceed without; each a button a caseworker who writes sees. */
function DueActs({ response, due, last }: { response: ResponseView; due: NonNullable<ProcedureViewProps['due']>; last: CaseEntryView | null }) {
    if (response === 'none') {
        return (
            <div className="flex flex-col gap-2 rounded-lg border border-line bg-well p-3" data-testid="case-due">
                <p className="text-[12.5px] text-mute">Their response has not been asked for.</p>
                <div><ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={due.ask} data-testid="case-ask">Ask for their response</ActionButton></div>
            </div>
        );
    }
    if (response !== 'asked') return null;
    return (
        <div className="flex flex-col gap-2 rounded-lg border border-line bg-well p-3" data-testid="case-due">
            <MonoLabel as="span" size="md" tone="mute" weight="semibold" tracking="narrow">While you wait</MonoLabel>
            {last && (
                <p className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-mute" data-testid="case-last-chased">
                    {`Last chased ${shortDate(last.createdAt)}`}
                    {last.authorId !== null && <><span>by</span><MemberChip userId={last.authorId} density="inline" shift={null} /></>}
                </p>
            )}
            <div className="flex flex-wrap gap-2">
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={due.chase} data-testid="case-chase">Chase</ActionButton>
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={due.extend} data-testid="case-extend">Extend</ActionButton>
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={due.proceed} data-testid="case-proceed">Proceed without</ActionButton>
            </div>
        </div>
    );
}

/** "Other ways it ends": drawn only when something is in it (an act, or the court's slot, which may draw nothing). */
function EndsSection({ acts, onRun, extra }: { acts: readonly Decision[]; onRun: (d: Decision) => void; extra?: React.ReactNode }) {
    const slotRef = useRef<HTMLDivElement>(null);
    const [filled, setFilled] = useState(false);
    useLayoutEffect(() => {
        const has = (slotRef.current?.childElementCount ?? 0) > 0;
        if (has !== filled) setFilled(has);
    }, [extra, filled]);
    const shown = acts.length > 0 || filled;
    return (
        <div className={shown ? 'flex flex-col gap-2' : 'hidden'} data-testid={shown ? 'case-ends' : undefined} role={shown ? 'group' : undefined} aria-labelledby={shown ? 'case-ends-title' : undefined}>
            {shown && <MonoLabel as="h3" id="case-ends-title" size="md" tone="mute" weight="semibold" tracking="narrow">Other ways it ends</MonoLabel>}
            <div className="grid gap-2 sm:grid-cols-2">
                {acts.map((d) => <ActButton key={d.key} d={d} onRun={onRun} />)}
                <div ref={slotRef} className="contents">{extra}</div>
            </div>
        </div>
    );
}
