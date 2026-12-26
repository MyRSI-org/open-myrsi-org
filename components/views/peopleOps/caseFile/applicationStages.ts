import type { PeopleInterviewRow } from '../../../../lib/peopleOpsReads';
import type { InterviewSheetView } from '../peopleOpsClient';
import { OUTCOME_WORDS, shortDate, type CaseEntryView } from './caseFileModel';

/**
 * An application's file as a stage checklist: every stage of the org's pipeline drawn, each in one state; the log filed under
 * the stage it was written at (by the moves the log records); a done stage said in one line of how it ended; the forward act
 * and the stage's verb named by the stage's type. Pure: the screen and its tests share it.
 */

/** A pipeline stage as this file needs it (peopleOpsClient's PipelineStageView). */
export interface StageLike { id: string; name: string; stageType: string }

/**
 * A stage's state on the file. `skipped`: a screening stage a member's own move passes by (nextStageOf); `not_reached`: a
 * stage after the one a decided application closed at; `outcome`: the last stage of a decided one.
 */
export type StageState = 'done' | 'now' | 'next' | 'later' | 'last' | 'skipped' | 'not_reached' | 'outcome';

/** The log actions that move an application between stages (lib/db/hrRecruitment.ts RECRUITMENT_LINE). */
const MOVE_ACTIONS = new Set(['stage', 'stage_past_shortfall']);

/** The stage a "Moved to <name> by …" line names: the longest stage name it opens with, or -1 (a stage renamed since). */
export function stageOfMove(message: string, stages: readonly StageLike[]): number {
    let best = -1;
    let bestLen = -1;
    stages.forEach((s, i) => {
        const head = `Moved to ${s.name}`;
        if ((message.startsWith(`${head} by `) || message.startsWith(`${head}, `)) && s.name.length > bestLen) {
            best = i;
            bestLen = s.name.length;
        }
    });
    return best;
}

export interface FiledApplication {
    /** The entries written at each stage, oldest first. */
    byStage: Map<number, CaseEntryView[]>;
    /** How each stage was last left: the stage it went to and when. */
    left: Map<number, { to: number; at: string }>;
    /** When the log says each stage was last entered. */
    entered: Map<number, string>;
    /** The stage the walk ends on: where the log says the application is (or was, when it was decided). */
    ended: number;
}

/**
 * The log (newest first, as read) filed under the stage each entry was written at. Walked oldest first: an entry is the stage
 * the walk is on, and a move (its line names the stage) moves the walk. A log all loaded starts on the first stage; a log
 * with older pages unread starts where its oldest loaded move came from, as near as the log can say (the stage before the
 * one it moved to). When the walk does not end on the stage the card is on (`at`; a stage renamed since, say), the moves
 * cannot be trusted, and every entry is filed under that stage.
 */
export function fileApplication(entries: readonly CaseEntryView[], stages: readonly StageLike[], at: number, complete: boolean): FiledApplication {
    const oldestFirst = [...entries].reverse();
    const moves = oldestFirst.map((e) => (MOVE_ACTIONS.has(e.action ?? '') ? stageOfMove(e.message, stages) : null));
    const firstMove = moves.find((m): m is number => m !== null && m >= 0);
    const anyMove = moves.some((m) => m !== null);
    let walk = complete ? 0 : firstMove !== undefined ? Math.max(0, firstMove - 1) : Math.max(0, at);
    const byStage = new Map<number, CaseEntryView[]>();
    const left = new Map<number, { to: number; at: string }>();
    const entered = new Map<number, string>();
    let trusted = !moves.some((m) => m === -1);
    oldestFirst.forEach((e, i) => {
        const to = moves[i];
        if (to !== null && to >= 0) {
            if (to !== walk) left.set(walk, { to, at: e.createdAt });
            walk = to;
            entered.set(to, e.createdAt);
        }
        byStage.set(walk, [...(byStage.get(walk) ?? []), e]);
    });
    if (at >= 0 && anyMove && walk !== at) trusted = false;
    if (!trusted && at >= 0) return { byStage: new Map([[at, oldestFirst]]), left: new Map(), entered: new Map(), ended: at };
    return { byStage, left, entered, ended: walk };
}

/**
 * Each stage's state. Undecided: the ones before the card's stage done (a screening stage a member's move passes by,
 * skipped), the card's stage now, the one after next, the last tagged last, the rest later. Decided: the stages before the one
 * it closed at done, the ones after it not reached, and the last the outcome.
 */
export function stageStates(o: { count: number; at: number; decided: boolean; endedAt: number; skipped: ReadonlySet<number> }): StageState[] {
    const last = o.count - 1;
    return Array.from({ length: o.count }, (_, i): StageState => {
        if (o.decided) {
            if (i === last) return 'outcome';
            if (o.skipped.has(i)) return 'skipped';
            return i <= o.endedAt ? 'done' : 'not_reached';
        }
        if (i === o.at) return 'now';
        if (i < o.at) return o.skipped.has(i) ? 'skipped' : 'done';
        if (o.skipped.has(i)) return 'skipped';
        if (i === last) return 'last';
        return i === o.at + 1 || (i === o.at + 2 && o.skipped.has(o.at + 1)) ? 'next' : 'later';
    });
}

/** The tag a stage wears. */
export function stageTag(state: StageState, held: boolean, outcome: string | null): string {
    switch (state) {
        case 'now': return held ? 'Held here' : 'Now';
        case 'done': return 'Done';
        case 'next': return 'Next';
        case 'last': return 'Last';
        case 'skipped': return 'Not needed';
        case 'not_reached': return 'Not reached';
        case 'outcome': return OUTCOME_WORDS[outcome ?? ''] ?? 'Decided';
        default: return 'Later';
    }
}

/** What happens at a stage, by its type: one line under a stage not reached yet. */
export function stageAhead(s: StageLike, last: boolean): string {
    if (last || s.stageType === 'decision') return 'Read what came before, then accept or decline.';
    switch (s.stageType) {
        case 'screening': return 'Check their record and history with you.';
        case 'conversation': return 'Book the interview, hold it, then send it on.';
        case 'trial': return 'They fly with you for a while, then it moves on.';
        default: return 'Read what they wrote and decide whether to take it further.';
    }
}

/** The stage's verb on the Now line ("Your move: screen them"). */
export function stageVerb(s: StageLike | null, last: boolean): string | null {
    if (!s) return null;
    if (last || s.stageType === 'decision') return 'decide';
    switch (s.stageType) {
        case 'screening': return 'screen them';
        case 'conversation': return 'hold the interview';
        case 'trial': return 'see how they fly';
        default: return 'read what they wrote';
    }
}

/**
 * A done stage in one line: how it ended. Left for a conversation: invited to interview; for the last stage: sent to a
 * decision; for any other: that stage started. A decided application's stage it closed at says the outcome.
 */
export function doneSummary(o: {
    stages: readonly StageLike[]; index: number; left: { to: number; at: string } | null;
    closedHere: { outcome: string | null; at: string | null } | null;
}): string {
    if (o.closedHere) {
        const words = OUTCOME_WORDS[o.closedHere.outcome ?? ''] ?? 'Decided';
        return o.closedHere.at ? `${words} here ${shortDate(o.closedHere.at)}` : `${words} here`;
    }
    if (!o.left) return 'Done';
    const to = o.stages[o.left.to];
    const date = shortDate(o.left.at);
    if (!to) return `Moved on ${date}`;
    if (o.left.to < o.index) return `Sent back to ${to.name} ${date}`;
    if (o.left.to === o.stages.length - 1) return `Sent to a decision ${date}`;
    if (to.stageType === 'conversation') return `Invited to interview ${date}`;
    return `${to.name} started ${date}`;
}

/** The notes count on a fold: a count only of a log all loaded. */
export function notesWords(n: number, complete: boolean): string {
    if (n === 0) return complete ? 'No notes' : 'Older notes';
    const words = n === 1 ? '1 note' : `${n.toLocaleString('en-GB')} notes`;
    return complete ? words : `${n.toLocaleString('en-GB')}+ ${n === 1 ? 'note' : 'notes'}`;
}

/** How many of a stage's entries are shown before "Show all" (the latest few, never an inner scroll box). */
export const LATEST_NOTES = 5;

/** The verdict a completed interview's log line carries ("Interview complete: recommended. <sentence>"), or null. */
export function interviewLineOf(e: CaseEntryView): { recommended: boolean; sentence: string } | null {
    if (e.action !== 'interview_completed') return null;
    const m = /^Interview complete: (recommended|not recommended)\.\s*([\s\S]*)$/.exec(e.message);
    if (!m) return null;
    return { recommended: m[1] === 'recommended', sentence: m[2].trim() };
}

/**
 * The stage the case's latest complete interview was held at, as far as the case can say; null when it cannot. `completedAt`
 * is when it completed (the interview's own time; without it, its completion line's on the log). Held at the card's stage
 * (`at`) when it completed after the card entered that stage (`stageEnteredAt`); else at the stage the log's moves had the case
 * on then, walked oldest first from the first stage (a log all loaded) or from the first loaded move before it, and only while
 * the moves can be trusted: every move names a stage, and the walk ends where the card is. Pure.
 */
export function interviewHeldAt(o: {
    entries: readonly CaseEntryView[];
    stages: readonly StageLike[];
    at: number;
    complete: boolean;
    completedAt: string | null;
    stageEnteredAt: string | null;
}): number | null {
    const line = o.completedAt === null ? o.entries.find((e) => interviewLineOf(e) !== null) : undefined;
    const when = Date.parse(o.completedAt ?? line?.createdAt ?? '');
    if (Number.isNaN(when)) return null;
    const entered = Date.parse(o.stageEnteredAt ?? '');
    if (o.at >= 0 && !Number.isNaN(entered) && when >= entered) return o.at;
    let walk: number | null = o.complete ? 0 : null;
    let then: number | null = walk;
    for (const e of [...o.entries].reverse()) {
        if (!MOVE_ACTIONS.has(e.action ?? '')) continue;
        const to = stageOfMove(e.message, o.stages);
        if (to < 0) return null;
        walk = to;
        if (Date.parse(e.createdAt) <= when) then = to;
    }
    if (o.at >= 0 && walk !== null && walk !== o.at) return null;
    return then;
}

// ── The interview's result ──────────────────────────────────────────────────────

export interface InterviewResultView {
    recommended: boolean;
    sentence: string;
    /** The mean of every score given, to one decimal; null with none scored. */
    mean: number | null;
    /** Each scorer's own mean, to one decimal, in the order they first scored. */
    byScorer: Array<{ userId: number; mean: number }>;
    completedAt: string | null;
}

const oneDecimal = (n: number) => Math.round(n * 10) / 10;

/** The result as the sheet holds it: the verdict, and the means of the scores given. Null before its verdict. */
export function resultOfSheet(sheet: InterviewSheetView): InterviewResultView | null {
    if (!sheet.verdict) return null;
    const scored = sheet.answers.filter((a) => typeof a.score === 'number');
    const mean = scored.length > 0 ? oneDecimal(scored.reduce((t, a) => t + (a.score as number), 0) / scored.length) : null;
    const per = new Map<number, number[]>();
    for (const a of scored) if (a.scorerId !== null) per.set(a.scorerId, [...(per.get(a.scorerId) ?? []), a.score as number]);
    return {
        recommended: sheet.verdict.recommended === true, sentence: sheet.verdict.sentence ?? '', mean,
        byScorer: [...per].map(([userId, s]) => ({ userId, mean: oneDecimal(s.reduce((t, x) => t + x, 0) / s.length) })),
        completedAt: sheet.completedAt,
    };
}

/** The latest complete interview of the case (by when it was completed), or null. */
export const latestComplete = (rows: readonly PeopleInterviewRow[] | null): PeopleInterviewRow | null =>
    (rows ?? []).filter((r) => r.completedAt !== null).sort((a, b) => Date.parse(b.completedAt as string) - Date.parse(a.completedAt as string))[0] ?? null;

/** "Recommended · 4.1 of 5", the verdict and its mean. */
export const verdictWords = (r: Pick<InterviewResultView, 'recommended' | 'mean'>): string =>
    `${r.recommended ? 'Recommended' : 'Not recommended'}${r.mean !== null ? ` · ${r.mean.toFixed(1)} of 5` : ''}`;
