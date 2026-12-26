import { ACADEMY_WORDS } from '../../../../lib/academy';
import type { AcademyRosterLine, AcademyRunRecord } from '../../../../lib/academyReads';
import type { AcademyOutcomeVerdict } from '../../../../types';

/**
 * The verdict grid, the pure half. Who a column judges, what a row says of its readiness, and the learners Recommend
 * sends. Readiness itself is the server's rule (`lib/academy.ts` readyToRecommend, sent on each roster line); the browser
 * never decides who is ready, it only reads the flag. No React.
 */

const ACTIVE: readonly string[] = ['enrolled', 'in_progress'];
/** On a dated run a verdict is given only to a learner marked present or late. */
const THERE: readonly string[] = ['present', 'late'];

type RunFacts = Pick<AcademyRunRecord, 'isImplicit' | 'status'>;

/** A learner still on the run, not yet recommended or completed: their verdicts can still change (the server's `standing`). */
export const verdictsOpen = (line: Pick<AcademyRosterLine, 'status' | 'recommendedAt'>): boolean =>
    ACTIVE.includes(line.status) && line.recommendedAt === null;

/**
 * Whether a learner's cells are controls: their verdicts can still change, the run is not cancelled, and on a dated run
 * they were marked present or late. One rule for a cell and for its column, so the column acts on exactly the cells drawn
 * as controls; anyone else's row reads back, hatched where nobody has judged it.
 */
export function judgeable(line: Pick<AcademyRosterLine, 'status' | 'recommendedAt' | 'attendance'>, run: RunFacts): boolean {
    if (!verdictsOpen(line) || run.status === 'cancelled') return false;
    return run.isImplicit || (line.attendance !== null && THERE.includes(line.attendance));
}

/** A learner's verdict on one competency, as read. */
export const verdictOn = (line: Pick<AcademyRosterLine, 'verdicts'>, outcomeId: number): AcademyOutcomeVerdict | null =>
    line.verdicts.find((v) => v.outcomeId === outcomeId)?.verdict ?? null;

export interface ColumnPlan {
    /** All competent sends these: the column's controls not already competent. */
    competent: string[];
    /** Clear sends these: the column's controls holding a verdict. */
    clear: string[];
    /** Left as they were: still open, but not marked present or late on a dated run. */
    left: number;
    /** The viewer's own line, held from them, that All competent or Clear would otherwise have taken. */
    own: { competent: boolean; clear: boolean };
}

/**
 * What one column's All competent and Clear would send, from the verdicts shown (a tap still saving counts as shown).
 * `held`: the viewer's own line when they are not a Learning Manager (lib/academy.ts `isHeldOwn`), sent by neither.
 */
export function columnPlan(
    rows: readonly AcademyRosterLine[], run: RunFacts, outcomeId: number,
    shown: (line: AcademyRosterLine, outcomeId: number) => AcademyOutcomeVerdict | null,
    held: (line: AcademyRosterLine) => boolean,
): ColumnPlan {
    const plan: ColumnPlan = { competent: [], clear: [], left: 0, own: { competent: false, clear: false } };
    for (const line of rows) {
        const own = held(line);
        if (!judgeable(line, run)) {
            if (!own && verdictsOpen(line) && run.status !== 'cancelled') plan.left += 1;
            continue;
        }
        const v = shown(line, outcomeId);
        if (own) {
            plan.own = { competent: v !== 'competent', clear: v !== null };
            continue;
        }
        if (v !== 'competent') plan.competent.push(line.enrollmentId);
        if (v !== null) plan.clear.push(line.enrollmentId);
    }
    return plan;
}

/** Recommend N for certification: the learners the server says are ready (its `readyToRecommend`), never a count of ours. */
export const readyIds = (rows: readonly AcademyRosterLine[]): string[] => rows.filter((r) => r.readyToRecommend).map((r) => r.enrollmentId);

/** What a bulk act says of the viewer's own line, left out here or by the server (its `own` count); '' when it was not. */
export const ownLeftWords = (here: boolean, answer: unknown): string => {
    const own = (answer as { own?: unknown } | null)?.own;
    return here || (typeof own === 'number' && own > 0) ? ' · yours left for someone else' : '';
};

export interface Readiness { words: string; tone: 'ok' | 'warn' | 'mute'; done: number; of: number }

/**
 * A row's ready to recommend: the Dial's figure (the required competencies judged competent, of all required) and its
 * words. Ready is the server's flag alone; the figure only draws how far along the learner is. The viewer's own line, held
 * from them (`own`), is never flagged: with nothing outstanding it says who recommends them.
 */
export function readiness(line: AcademyRosterLine, run: RunFacts, required: readonly number[], own: boolean): Readiness {
    const done = required.filter((id) => verdictOn(line, id) === 'competent').length;
    const of = required.length;
    const at = (words: string, tone: Readiness['tone']): Readiness => ({ words, tone, done, of });
    if (line.status === 'completed') return at('Completed', 'ok');
    if (line.recommendedAt !== null) return at('Recommended', 'ok');
    if (line.readyToRecommend) return at('Ready', 'ok');
    if (!ACTIVE.includes(line.status)) return at('Not on the run', 'mute');
    if (!run.isImplicit && line.attendance === 'absent') return at('Absent from this run', 'mute');
    const missing = of - done;
    if (missing === 1) return at('One required competency outstanding', 'warn');
    if (missing > 1) return at(`${missing.toLocaleString('en-GB')} required competencies outstanding`, 'warn');
    return at(own ? ACADEMY_WORDS.SELF_RECOMMEND.words : 'Not ready', 'mute');
}

/** "5 of 14 are ready to recommend.", the page's own lines when the roster runs to more than one. */
export function readyWords(ready: number, of: number, paged: boolean): string {
    const n = ready.toLocaleString('en-GB');
    const m = of.toLocaleString('en-GB');
    const verb = ready === 1 ? 'is' : 'are';
    return paged ? `${n} of ${m} on this page ${verb} ready to recommend.` : `${n} of ${m} ${verb} ready to recommend.`;
}
