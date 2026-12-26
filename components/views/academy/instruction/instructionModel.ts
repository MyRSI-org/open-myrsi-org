import type {
    AcademyBlock, AcademyInstruction, AcademyOwedAsk, AcademyOwedConfirm, AcademyOwedDraft, AcademyOwedVerdicts,
} from '../../../../lib/academyReads';
import { band, isPerson } from '../learning/learningModel';

/**
 * Instruction, the pure half: `academy_instruction` landed band by band, its four kinds of owed work made one queue,
 * oldest first, and the words each line says of what it is holding up. No React.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const arrayOf = <T>(each: (v: unknown) => boolean) => (v: unknown): v is T[] => Array.isArray(v) && v.every(each);

const isAsk = (v: unknown): boolean => isObj(v) && isStr(v.requestId) && isStr(v.at) && isPerson(v.learner) && isStr(v.courseId) && isStr(v.courseTitle)
    && isStr(v.sessionId) && isStr(v.runTitle) && (v.seatsLeft === null || isCount(v.seatsLeft))
    && isStrOrNull(v.message ?? null) && (v.meets === undefined || (isObj(v.meets) && isCount(v.meets.met) && isCount(v.meets.of)));
const isVerdicts = (v: unknown): boolean => isObj(v) && isStr(v.sessionId) && isStr(v.runTitle) && isStr(v.courseId) && isStr(v.courseTitle)
    && isStrOrNull(v.endedAt ?? null) && Array.isArray(v.blocked) && v.blocked.every(isPerson);
const isConfirm = (v: unknown): boolean => isObj(v) && isStr(v.sessionId) && isStr(v.runTitle) && isStr(v.courseId) && isStr(v.courseTitle)
    && isStr(v.startsAt) && isCount(v.silent) && isCount(v.of) && isStrOrNull(v.nudgedAt ?? null);
const isDraft = (v: unknown): boolean => isObj(v) && isStr(v.courseId) && isStr(v.title) && isStr(v.returnedAt);

/** `academy_instruction`'s answer, each band landed on its own; null when the answer is not the read at all. */
export function landInstruction(raw: unknown): AcademyInstruction | null {
    const r = isObj(raw) ? raw.academyInstruction : null;
    if (!isObj(r)) return null;
    return {
        asks: band(r.asks, arrayOf<AcademyOwedAsk>(isAsk)),
        verdicts: band(r.verdicts, arrayOf<AcademyOwedVerdicts>(isVerdicts)),
        confirmations: band(r.confirmations, arrayOf<AcademyOwedConfirm>(isConfirm)),
        returned: band(r.returned, arrayOf<AcademyOwedDraft>(isDraft)),
    };
}

export type OwedLine =
    | { kind: 'ask'; key: string; since: number; ask: AcademyOwedAsk }
    | { kind: 'verdicts'; key: string; since: number; owed: AcademyOwedVerdicts }
    | { kind: 'confirm'; key: string; since: number; owed: AcademyOwedConfirm }
    | { kind: 'returned'; key: string; since: number; draft: AcademyOwedDraft };

export const BAND_WORDS: Readonly<Record<keyof AcademyInstruction, string>> = Object.freeze({
    asks: 'the asks to join', verdicts: 'the verdicts still to give', confirmations: 'the runs about to start', returned: 'the drafts sent back',
});

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const at = (iso: string | null): number => {
    const t = iso === null ? Number.NaN : Date.parse(iso);
    return Number.isFinite(t) ? t : Number.NEGATIVE_INFINITY;
};
const ORDER: Readonly<Record<OwedLine['kind'], number>> = { ask: 0, verdicts: 1, confirm: 2, returned: 3 };

/**
 * The four bands as one queue, oldest first: each line from when it came to be owed (an ask when it was asked, a run's
 * verdicts when it ended, a draft when it came back, a run's silent when its last day began, 24 hours before it starts,
 * the reader's own window). A line with no time is the oldest; a tie keeps the bands' order.
 */
export function owedQueue(i: AcademyInstruction): OwedLine[] {
    const out: OwedLine[] = [];
    if (i.asks.state === 'ok') for (const a of i.asks.data) out.push({ kind: 'ask', key: `ask-${a.requestId}`, since: at(a.at), ask: a });
    if (i.verdicts.state === 'ok') for (const v of i.verdicts.data) out.push({ kind: 'verdicts', key: `verdicts-${v.sessionId}`, since: at(v.endedAt), owed: v });
    if (i.confirmations.state === 'ok') for (const c of i.confirmations.data) out.push({ kind: 'confirm', key: `confirm-${c.sessionId}`, since: at(c.startsAt) - DAY, owed: c });
    if (i.returned.state === 'ok') for (const d of i.returned.data) out.push({ kind: 'returned', key: `returned-${d.courseId}`, since: at(d.returnedAt), draft: d });
    return out.sort((a, b) => (a.since - b.since) || (ORDER[a.kind] - ORDER[b.kind]) || a.key.localeCompare(b.key));
}

/** The bands that could not be read. */
export const unreadBands = (i: AcademyInstruction): Array<keyof AcademyInstruction> =>
    (Object.keys(BAND_WORDS) as Array<keyof AcademyInstruction>).filter((k) => (i[k] as AcademyBlock<unknown>).state !== 'ok');

/** The queue's head: how many wait, said only as far as it could be read. */
export function waitingWords(n: number, complete: boolean): string | null {
    if (n === 0) return complete ? 'Nothing is waiting on you.' : null;
    const many = `${n.toLocaleString('en-GB')} ${n === 1 ? 'thing is' : 'things are'} waiting on you`;
    return complete ? many : `At least ${many}`;
}

/** The tile: how long it has waited ("9d", "4h", "35m"), or for a run still to start, how long until it does. */
export function ageWords(ms: number): string {
    const m = Math.max(0, ms);
    if (m >= DAY) return `${Math.floor(m / DAY)}d`;
    if (m >= HOUR) return `${Math.floor(m / HOUR)}h`;
    return `${Math.max(1, Math.floor(m / 60000))}m`;
}

/** The tile's figure and word for one line. */
export function lineAge(line: OwedLine, now: number): { figure: string; word: string; days: number | null } {
    switch (line.kind) {
        case 'ask': return { figure: ageWords(now - line.since), word: 'Waiting', days: Math.floor(Math.max(0, now - line.since) / DAY) };
        case 'verdicts': return Number.isFinite(line.since)
            ? { figure: ageWords(now - line.since), word: 'Since end', days: Math.floor(Math.max(0, now - line.since) / DAY) }
            : { figure: 'No date', word: 'Ended', days: null };
        case 'confirm': return { figure: ageWords(at(line.owed.startsAt) - now), word: 'To start', days: null };
        case 'returned': return { figure: ageWords(now - line.since), word: 'Returned', days: Math.floor(Math.max(0, now - line.since) / DAY) };
    }
}

/** An ask's seats: "2 seats left", "Full" (no place to give), or that the run has no limit. */
export function seatsLeftWords(seatsLeft: number | null): string {
    if (seatsLeft === null) return 'No seat limit';
    if (seatsLeft === 0) return 'Full';
    return `${seatsLeft.toLocaleString('en-GB')} ${seatsLeft === 1 ? 'seat' : 'seats'} left`;
}

/** What each line is holding up, in words. */
export function blockWords(line: OwedLine): string {
    switch (line.kind) {
        case 'ask': return line.ask.seatsLeft === 0 ? 'Full: free a place before you give one.' : 'Their place waits on your answer.';
        case 'verdicts': {
            const n = line.owed.blocked.length;
            return `${n.toLocaleString('en-GB')} ${n === 1 ? 'member cannot' : 'members cannot'} be certified until you give their verdicts.`;
        }
        case 'confirm': {
            const n = line.owed.silent;
            return `${n.toLocaleString('en-GB')} ${n === 1 ? 'has' : 'have'} not answered.`;
        }
        case 'returned': return 'It stays a draft until you send it again.';
    }
}

/** A decline's reason: 1 to 500 characters (the server's rule, REASON_TOO_LONG's words). */
export const DECLINE_REASON_MAX = 500;
