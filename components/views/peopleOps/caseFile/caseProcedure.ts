import { CASE_LADDERS, COURT_LADDER_STAGE, type CaseKind } from '../../../../lib/peopleOps';
import { caseStageWords } from '../peopleOpsWords';
import { isUndecided, isWithCourt, shortDate, type CaseEntryView, type CaseFileView, type Decision, type ResponseView } from './caseFileModel';

/**
 * The case file's procedure, pure: each kind's steps, the step the case is at, each log entry filed under the step it was
 * written in, and the Now box's one line of whose move it is. Everything here is read off the `people_case` answer (the file,
 * its log, the org's pipeline where an application's page read it): no new read, no stage-entered date (the log or the day it
 * opened says "since"). A count is a count only of a fully loaded log.
 */

export interface StepDef { key: string; label: string }
/** `filedAt`: the step the log's newest entry was written in (a case closed at an earlier rung ended there, not at the last). */
export interface Procedure { steps: StepDef[]; current: number; decided: boolean; court: boolean; filedAt: number }

/** What an application's page read of the org's pipeline holds: the stages and the card's stage (null: not read or not found). */
export interface PipelineRead { stages: ReadonlyArray<{ id: string; name: string }>; stageId: string | null }

/**
 * Whether each of a transfer's two leads has answered, off the log (an answer writes `transfer_losing` / `transfer_gaining`),
 * and whether either declined (a decline's line is a `decision`, an approval's a `stage`): a stage declined on a case still
 * open is never posted over (lib/db/transfers.ts declinedStageOf).
 */
export interface LeadAnswers { losing: boolean; gaining: boolean; declined: boolean }
export const leadAnswersOf = (entries: readonly CaseEntryView[]): LeadAnswers => {
    const lines = entries.filter((e) => e.action === 'transfer_losing' || e.action === 'transfer_gaining');
    return {
        losing: lines.some((e) => e.action === 'transfer_losing'),
        gaining: lines.some((e) => e.action === 'transfer_gaining'),
        declined: lines.some((e) => e.kind === 'decision'),
    };
};

const TRANSFER_STEPS: readonly StepDef[] = Object.freeze([
    { key: 'requested', label: 'Requested' }, { key: 'losing_unit', label: 'Losing unit' },
    { key: 'gaining_unit', label: 'Gaining unit' }, { key: 'post', label: 'Posted' },
]);

export function procedureOf(
    f: Pick<CaseFileView, 'kind' | 'ladderStage' | 'courtFromStage' | 'outcome'>,
    ctx: { leads?: LeadAnswers; pipeline?: PipelineRead | null },
): Procedure {
    const decided = !isUndecided(f.outcome);
    const court = isWithCourt(f);
    const lastOf = (n: number) => Math.max(0, n - 1);
    if (f.kind === 'transfer') {
        const steps = [...TRANSFER_STEPS];
        const rung = Math.min(Math.max(steps.findIndex((s) => s.key === f.ladderStage), 0), 2);
        if (decided) return { steps, current: lastOf(steps.length), decided, court, filedAt: ctx.leads?.gaining ? 3 : rung };
        if (ctx.leads?.gaining) return { steps, current: 3, decided, court, filedAt: 3 };
        return { steps, current: rung, decided, court, filedAt: rung };
    }
    if (f.kind === 'application') {
        const stages = ctx.pipeline?.stages ?? [];
        const steps = stages.map((s) => ({ key: s.id, label: s.name }));
        const at = steps.findIndex((s) => s.key === ctx.pipeline?.stageId);
        // The card's stage not read, or not found among the org's: one step only, never a confident "step 1".
        if (stages.length === 0 || (at < 0 && !decided)) return { steps: [{ key: 'file', label: 'Application' }], current: 0, decided, court, filedAt: 0 };
        const cur = decided ? lastOf(steps.length) : at;
        return { steps, current: cur, decided, court, filedAt: cur };
    }
    const rungs = CASE_LADDERS[f.kind as Exclude<CaseKind, 'application'>].filter((r) => r !== COURT_LADDER_STAGE);
    const steps = rungs.map((r) => ({ key: r, label: caseStageWords({ kind: f.kind, ladderStage: r, outcome: null }) }));
    const from = court ? f.courtFromStage : f.ladderStage;
    const at = steps.findIndex((s) => s.key === from);
    if (decided) return { steps, current: lastOf(steps.length), decided, court, filedAt: at < 0 ? lastOf(steps.length) : at };
    const cur = at < 0 ? (court ? lastOf(steps.length) : 0) : at;
    return { steps, current: cur, decided, court, filedAt: cur };
}

/**
 * Each entry under the step it was written in, oldest first inside each. The read is newest first, so the walk starts at the
 * step the case is at and goes back through the moves the log itself records: a stage move (the server's own line says
 * "Moved on" or "Moved back"), a transfer lead's answer, the opening. A decided case is filed from the rung it ended at. An application's
 * log is filed under its one open stage: its stage moves name no stage the page may read.
 */
export function fileEntries(entries: readonly CaseEntryView[], proc: Procedure, kind: CaseKind): Map<number, CaseEntryView[]> {
    const out = new Map<number, CaseEntryView[]>();
    const last = proc.steps.length - 1;
    let at = proc.filedAt;
    const put = (i: number, e: CaseEntryView) => { out.set(i, [e, ...(out.get(i) ?? [])]); };
    for (const e of entries) {
        if (kind === 'application') { put(proc.filedAt, e); continue; }
        if (kind === 'transfer') {
            if (e.action === 'transfer_gaining') { put(2, e); at = Math.min(at, 1); continue; }
            if (e.action === 'transfer_losing') { put(1, e); at = 0; continue; }
            if (e.action === 'opened') { put(0, e); continue; }
            put(Math.min(at, last), e);
            continue;
        }
        if (e.action === 'stage_moved') {
            put(at, e);
            at = e.message.startsWith('Moved back') ? Math.min(at + 1, last) : Math.max(at - 1, 0);
            continue;
        }
        put(at, e);
    }
    return out;
}

/** "2 entries", "1 entry"; "2+" when the log is not all loaded and more may be older; "Older entries" for none loaded yet. */
export function foldWords(n: number, complete: boolean): string {
    if (!complete) return n === 0 ? 'Older entries' : `${n}+ entries`;
    return n === 1 ? '1 entry' : `${n} entries`;
}

/** When the step began, from the log or the day the case opened; null when the log is not all loaded and cannot say. */
export function sinceOf(
    f: Pick<CaseFileView, 'kind' | 'createdAt'>, proc: Procedure, filed: ReadonlyMap<number, readonly CaseEntryView[]>,
    entries: readonly CaseEntryView[], complete: boolean, step: number,
): string | null {
    if (f.kind === 'transfer') {
        if (step <= 1) return f.createdAt;
        const answer = entries.find((e) => e.action === (step === 2 ? 'transfer_losing' : 'transfer_gaining'));
        if (answer) return answer.createdAt;
        return step === 2 && complete ? f.createdAt : null;
    }
    if (f.kind === 'application') {
        const held = entries.find((e) => e.action === 'on_hold');
        if (held) return held.createdAt;
        return complete ? f.createdAt : null;
    }
    const moved = (filed.get(step) ?? []).filter((e) => e.action === 'stage_moved');
    // A step's entries are oldest first: the move into it is the first one the log filed there.
    if (moved.length > 0) return moved[0].createdAt;
    return step === 0 || proc.steps.length === 1 ? f.createdAt : complete ? f.createdAt : null;
}

const DAY_MS = 86_400_000;
/** "Due 09 Dec · 2 days left" or "Due 09 Dec · 4 days overdue"; null with no date. */
export function dueLine(dueIso: string | null, now: number, what = 'Due'): string | null {
    const due = dueIso ? Date.parse(dueIso) : NaN;
    if (!Number.isFinite(due)) return null;
    const date = shortDate(dueIso as string);
    if (now > due) {
        const days = Math.max(1, Math.floor((now - due) / DAY_MS));
        return `${what} ${date} · ${days === 1 ? '1 day' : `${days} days`} overdue`;
    }
    const days = Math.ceil((due - now) / DAY_MS);
    return `${what} ${date} · ${days <= 0 ? 'today' : days === 1 ? '1 day left' : `${days} days left`}`;
}

/** The Now box: the step, and whose move it is in words (a person where one is named). Present for every reader, whether or not they can act. */
export interface NowView {
    step: string;
    /** Words before the person, the person (a roster id, or a plain name), and words after. */
    prefix: string;
    userId: number | null;
    name: string | null;
    suffix: string;
    due: string | null;
    overdue: boolean;
}

export interface NowInput {
    file: CaseFileView;
    proc: Procedure;
    response: ResponseView;
    leads: LeadAnswers;
    held: boolean;
    selfId: number | null;
    now: number;
    courtRef: string | null;
    /** A word for the outcome, when it is decided. */
    outcomeWords: string;
}

export function nowOf(i: NowInput): NowView {
    const { file: f, proc } = i;
    const total = proc.steps.length;
    const stepWords = proc.decided ? 'Decided' : f.kind === 'application' && i.held ? 'Now · on hold' : proc.steps[0].key === 'file' ? 'Now' : `Now · step ${proc.current + 1} of ${total}`;
    const base: NowView = { step: stepWords, prefix: '', userId: null, name: null, suffix: '', due: null, overdue: false };
    if (proc.decided) return { ...base, prefix: i.outcomeWords, suffix: '' };
    if (proc.court) return { ...base, prefix: i.courtRef ? `With the court · case ${i.courtRef}` : 'With the court' };
    if (f.outcome === 'referred_command') return { ...base, prefix: 'With command. Waiting on their decision' };
    const owner = (): NowView => {
        if (f.ownerId === null) return { ...base, prefix: 'Nobody owns it yet' };
        if (f.ownerId === i.selfId) return { ...base, prefix: 'Your move' };
        return { ...base, userId: f.ownerId, suffix: "'s move" };
    };
    const dueOf = (iso: string | null, what: string) => {
        const text = dueLine(iso, i.now, what);
        return { due: text, overdue: iso !== null && Number.isFinite(Date.parse(iso)) && i.now > Date.parse(iso) };
    };
    switch (f.kind) {
        case 'conduct': {
            if (i.response === 'asked') {
                const who = f.subjectUserId !== null ? { userId: f.subjectUserId, name: null } : { userId: null, name: f.subjectName || 'the member' };
                return { ...base, prefix: 'Waiting on ', ...who, ...dueOf(f.stageDueAt, 'Response due') };
            }
            return { ...owner(), ...dueOf(f.stageDueAt, 'Stage due') };
        }
        case 'transfer': {
            // A lead's decline on the log of a case still open waits on no lead: People Ops' Decline finishes it.
            if (i.leads.gaining || i.leads.declined) return owner();
            const lead = proc.current === 2 ? "the gaining unit's lead" : "the losing unit's lead";
            if (proc.current === 0 || proc.current === 1 || proc.current === 2) return { ...base, prefix: `Waiting on ${lead}`, ...dueOf(f.stageDueAt, 'Answer due') };
            return owner();
        }
        case 'application':
            if (i.held && f.ownerId !== null) {
                return f.ownerId === i.selfId ? { ...base, prefix: 'Your move, to resume or decline' } : { ...base, userId: f.ownerId, suffix: "'s move, to resume or decline" };
            }
            return owner();
        default:
            return { ...owner(), ...dueOf(f.stageDueAt, 'Stage due') };
    }
}

// ── The checklist layout ───────────────────────────────────

/** What happens at a vetting step not reached yet: one line under its dim row. */
const VETTING_AHEAD: Readonly<Record<string, string>> = Object.freeze({
    requested: 'The ask is read and the case taken on.',
    references_out: 'Their references are asked for and read.',
    panel: 'The panel works through the checks.',
    sign_off: 'Grant the clearance or refuse it.',
});
/** The line under a step not reached yet, by the kind's rung; null where the kind says none. */
export function stepAhead(kind: CaseKind, key: string): string | null {
    return kind === 'vetting' ? VETTING_AHEAD[key] ?? null : null;
}

/** A vetting case's move on the Now line ("Your move: finish the checks"), by its rung; null for any other kind. */
const VETTING_VERB: Readonly<Record<string, string>> = Object.freeze({
    requested: 'take it on', references_out: 'read the references', panel: 'finish the checks', sign_off: 'grant or refuse',
});
export function stepVerb(kind: CaseKind, rung: string | null): string | null {
    return kind === 'vetting' && rung ? VETTING_VERB[rung] ?? null : null;
}

/**
 * The checklist layout's acts: every act that moves the case is drawn on the step it is at, under "What you can do", and the
 * rest under "Other ways it ends". One is filled, the forward one: the move on where there is one, else the act the kind
 * filled (a grant at Sign-off). The acts are `decisionsFor`'s, unchanged but for that tone and where they sit. A vetting
 * case: Grant only on Sign-off, the last step, and never before it; Refuse under "Other ways it ends" at every step, beside
 * Close. Each still only where `decisionsFor` offers it (hidden, never greyed, for a viewer who may not use it); the
 * server's gates are unchanged.
 */
export function checklistActs(decisions: readonly Decision[], proc: Procedure, kind: CaseKind): { now: Decision[]; ends: Decision[] } {
    const signOff = proc.current === proc.steps.length - 1;
    const offered = kind === 'vetting' && !signOff ? decisions.filter((d) => d.key !== 'vetting_grant') : decisions;
    const leaves = (d: Decision) => stepOfDecision(d.key, proc, kind) === null || (kind === 'vetting' && d.key === 'vetting_refuse');
    const placed = offered.filter((d) => !leaves(d));
    const ends = offered.filter(leaves);
    const forward = placed.some((d) => d.key === 'stage_next') ? 'stage_next' : placed.find((d) => d.tone === 'primary')?.key ?? null;
    const now = placed
        .map((d): Decision => (d.key === forward ? { ...d, tone: 'primary' } : d.tone === 'primary' ? { ...d, tone: 'default' } : d))
        // The forward act first; a move on is paired with the move back, and a decision (a grant) with its other side.
        .sort((a, b) => rank(a, forward) - rank(b, forward));
    return { now, ends };
}
const rank = (d: Decision, forward: string | null) => {
    if (d.key === forward) return 0;
    const back = d.key === 'stage_back';
    return forward === 'stage_next' ? (back ? 1 : 2) : (back ? 2 : 1);
};

/**
 * A stage move the server answered (hr:move_case_stage: the stage it is at and its due date), drawn at once until the case's
 * own read lands: the file at its new stage, and the move's line on the log as the server writes it (internal, attributed),
 * so the log files under the right steps. Never painted before the answer: a refused move changes nothing.
 */
export function settledStageMove(o: {
    to: string; back: boolean; dueAt: string | null; selfId: number | null; at: string; kind: CaseKind;
}): { patch: Pick<CaseFileView, 'ladderStage' | 'stageDueAt'>; entry: CaseEntryView } {
    const word = caseStageWords({ kind: o.kind, ladderStage: o.to, outcome: null });
    return {
        patch: { ladderStage: o.to, stageDueAt: o.dueAt },
        entry: {
            id: `settled:${o.to}:${o.at}`, kind: 'stage', internal: true, message: `${o.back ? 'Moved back' : 'Moved on'} to ${word}.`,
            authorId: o.selfId, statementBy: null, named: null, link: null, action: 'stage_moved', createdAt: o.at, editedAt: null,
        },
    };
}

/** The step a decision sits on (a later step already shows the acts that reach it). null: it belongs to "Other ways it ends". */
export function stepOfDecision(key: string, proc: Procedure, kind: CaseKind): number | null {
    const last = proc.steps.length - 1;
    switch (key) {
        case 'stage_next': return Math.min(proc.current + 1, last);
        case 'stage_back': return proc.current;
        case 'finding': case 'vetting_grant': case 'vetting_refuse': case 'appeal_uphold': case 'appeal_decline': case 'appeal_refer': return last;
        case 'transfer_approve': case 'transfer_decline': return kind === 'transfer' ? proc.current : null;
        // A live lead's own answer to their stage: on the step it answers.
        case 'transfer_lead_endorse': case 'transfer_lead_decline': return kind === 'transfer' ? proc.current : null;
        case 'transfer_post': return last;
        case 'application_resume': case 'application_decline': case 'application_next': case 'application_accept': case 'application_schedule': return proc.current;
        default: return null;
    }
}
