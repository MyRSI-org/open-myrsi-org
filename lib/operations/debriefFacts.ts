/**
 * The debrief's facts and the "what happened" paragraph written from them (Gemini only behind the
 * org's key). Pure. Durations only, never a clock time: the paragraph is stored, and a clock time
 * in it would be in somebody's zone and wrong for everyone else. The facts come from the seat log
 * (lib/operations/seatTime.ts), never from a guess: the caller passes null when the log could not
 * be read, and the debrief then says nothing rather than zeros.
 */
import { openMs, type ClosedSpan, type MemberSeatTime } from './seatTime.js';

export interface DebriefFactsInput {
    /** active_start_time and active_end_time. */
    goLiveAt: string | null;
    closedAt: string | null;
    /**
     * The spans a reopened operation stood closed (closedSpansOf(operations.closed_spans)), left out of the run time as the
     * seat time and 025's payouts leave them out. Required: a caller cannot forget them.
     */
    closed: readonly ClosedSpan[];
    /** Everyone on the roster at close (operation_participants). */
    rosterUserIds: readonly number[];
    seatTime: ReadonlyMap<number, MemberSeatTime>;
    phases: { done: number; total: number };
}

export interface DebriefFacts {
    /** Whole minutes from go-live to close less the closed spans; null when either end is unknown. */
    ranMinutes: number | null;
    tookASeat: number;
    neverSeated: number;
    late: number;
    phasesDone: number;
    phasesTotal: number;
    paragraph: string;
}

/** "1h 58m", "42m", "3h". */
export function durationWords(minutes: number): string {
    const m = Math.max(0, Math.floor(minutes));
    const h = Math.floor(m / 60);
    const r = m % 60;
    if (h === 0) return `${r}m`;
    return r === 0 ? `${h}h` : `${h}h ${r}m`;
}

const people = (n: number): string => (n === 1 ? '1 member' : `${n} members`);

export function debriefFacts(input: DebriefFactsInput): DebriefFacts {
    const start = input.goLiveAt ? Date.parse(input.goLiveAt) : NaN;
    const end = input.closedAt ? Date.parse(input.closedAt) : NaN;
    const ranMinutes = Number.isFinite(start) && Number.isFinite(end) && end >= start ? Math.floor(openMs(start, end, input.closed) / 60000) : null;
    const seated = new Set<number>();
    let late = 0;
    for (const [userId, t] of input.seatTime) {
        if (t.minutes > 0 || t.firstSeatMs !== null) seated.add(userId);
        if (t.late) late++;
    }
    const roster = new Set(input.rosterUserIds);
    const neverSeated = [...roster].filter((id) => !seated.has(id)).length;
    const facts = {
        ranMinutes,
        tookASeat: seated.size,
        neverSeated,
        late,
        phasesDone: Math.max(0, input.phases.done),
        phasesTotal: Math.max(0, input.phases.total),
    };
    return { ...facts, paragraph: whatHappened(facts) };
}

const ranSentence = (f: Pick<DebriefFacts, 'ranMinutes'>): string =>
    (f.ranMinutes === null ? 'The operation ran; how long was not recorded.' : `The operation ran for ${durationWords(f.ranMinutes)}.`);
const phasesSentence = (f: Pick<DebriefFacts, 'phasesDone' | 'phasesTotal'>): string | null =>
    (f.phasesTotal > 0 ? `${f.phasesDone} of ${f.phasesTotal} phases were completed.` : null);

/** The pre-write: plain sentences from the facts, in the order the debrief shows them. */
export function whatHappened(f: Omit<DebriefFacts, 'paragraph'>): string {
    const lines: string[] = [];
    lines.push(ranSentence(f));
    if (f.tookASeat === 0) lines.push('Nobody took a seat.');
    else lines.push(`${people(f.tookASeat)} took a seat${f.late > 0 ? `, ${f.late} of them more than ten minutes after it went live` : ''}.`);
    if (f.neverSeated > 0) lines.push(`${people(f.neverSeated)} on the roster never took a seat.`);
    const phases = phasesSentence(f);
    if (phases) lines.push(phases);
    return lines.join(' ');
}

/**
 * The pre-write when the seat log cannot vouch for the seats (an operation live across the upgrade, or
 * closed before it): the run time and the phases only — whatHappened's own sentences, never a seat
 * sentence the log could not stand behind. The client's paragraphWithoutSeats says the same.
 */
export function whatHappenedWithoutSeats(f: Pick<DebriefFacts, 'ranMinutes' | 'phasesDone' | 'phasesTotal'>): string {
    const phases = phasesSentence(f);
    return phases ? `${ranSentence(f)} ${phases}` : ranSentence(f);
}

/** The line the debrief shows (and the AI draft is told) when the seat log cannot vouch for the seats. */
export const SEATS_NOT_LOGGED = "Seats weren't logged before v16.";
