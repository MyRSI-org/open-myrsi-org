/**
 * The Intelligence directions (1 Dec): the subject file's hero and its one timeline. Pure: no React, no fetch. Everything
 * here is drawn from what the file already reads for THIS reader (`intel_subject`: the assessment, the word's changes they
 * clear, its path ahead; `intel_subject_records`: a page of records). Nothing is widened, recomputed or guessed: a stretch of
 * the word's history the reader cannot see is left blank, never filled in, and an unread assessment says so in words, never
 * as a 0.
 */
import type { IntelAssessment } from '../../../lib/intelAssessment';
import type { IntelRecordRow, IntelSubjectFile } from '../../../lib/intelReads';
import type { IntelWord } from '../../../lib/intelVocab';
import { recordAt, THRESHOLD, WORD_LABEL, type ChronologyEntry } from './intelScreensModel';

export type WordChange = IntelSubjectFile['changes'][number];

/** The six words, worst first: a move toward Hostile is up. */
export const WORD_ORDER: readonly IntelWord[] = ['hostile', 'caution', 'watch', 'unknown', 'clear', 'trusted'];
const rank = (w: IntelWord): number => WORD_ORDER.indexOf(w);

/** Why the word moved, in words (the change log's cause; one the screen does not know reads as a recompute). */
const CAUSE_WORD: Readonly<Record<string, string>> = Object.freeze({
    accept: 'On an acceptance',
    decay: 'Stepped down with time',
    override: 'Set by an officer',
    clear: 'An officer cleared the override',
    advisory: 'On an advisory',
    record: 'On a record',
    feed: 'On a partner report',
    commercial: 'On a request decision',
    purge: 'After a record was removed',
    tier: "On a source's tier",
    recompute: 'On a recompute',
});
export const causeWords = (cause: string): string => CAUSE_WORD[cause] ?? 'On a recompute';

export type MoveWay = 'up' | 'down' | 'set';
/** Up toward Hostile, down away from it, or set (the first word the subject was given). */
export function moveWay(c: Pick<WordChange, 'from' | 'to'>): MoveWay {
    if (c.from === null) return 'set';
    return rank(c.to) < rank(c.from) ? 'up' : 'down';
}

/** "Moved from Caution to Hostile", or "Assessed at Watch" for the first word. */
export function moveWords(c: Pick<WordChange, 'from' | 'to'>): string {
    return c.from === null ? `Assessed at ${WORD_LABEL[c.to]}` : `Moved from ${WORD_LABEL[c.from]} to ${WORD_LABEL[c.to]}`;
}

/**
 * The hero's line under the word: "Up from Caution on 12 Nov", from the newest change the reader may see, and only when that
 * change ended on the word shown. A later move the reader does not clear (or an override whose change is above them) leaves
 * the newest visible change behind the word, and a line from it would contradict the word: then there is no line.
 */
export function lastMoveLine(changes: readonly WordChange[], word: IntelWord, when: (iso: string) => string): { text: string; way: MoveWay } | null {
    const newest = [...changes].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))[0];
    if (!newest || newest.to !== word) return null;
    const way = moveWay(newest);
    if (way === 'set') return { text: `Assessed on ${when(newest.at)}`, way };
    return { text: `${way === 'up' ? 'Up' : 'Down'} from ${WORD_LABEL[newest.from as IntelWord]} on ${when(newest.at)}`, way };
}

/**
 * The hero's words under the threat word. A checked word with its score and the word's threshold; the score withheld said as
 * withheld; an officer's override said as set; and no assessment on file said as such. Never a number that was not sent.
 */
export function heroDetail(a: IntelAssessment): string {
    if (a.state !== 'checked') return 'No assessment on file yet';
    if (a.override) return 'Set by an officer';
    if (a.score === null) return 'Computed · the score is above your clearance';
    const t = THRESHOLD[a.word];
    return t !== undefined ? `Computed · score ${a.score}, the threshold is ${t}` : `Computed · score ${a.score}`;
}

// ── The one timeline: records, what is withheld, and the word's moves ────────────────────────────────────────────

export type TimelineEntry =
    | ChronologyEntry
    | { kind: 'move'; at: string; change: WordChange; key: string }
    /** The oldest move sent is not the first assessment: the move before it is not shown, and the timeline says so. */
    | { kind: 'moves-cut'; at: string; key: string };

/**
 * A page's lower bound, exactly as `chronology` takes it: the date of the page's LAST record in the server's order. The server
 * pages by filing, so a record filed late about an older day can sit anywhere in a page by date; its last row, not its oldest by
 * date, is where the next page's cursor starts. Null for a page with no record (no lower bound).
 */
export const pageLower = (rows: readonly IntelRecordRow[]): string | null => (rows.length > 0 ? recordAt(rows[rows.length - 1]) : null);

/**
 * The record's timeline with the word's moves set in it: a move the reader may see joins the page whose span its date falls
 * in, by the same rule and the same bounds as a withheld row (`chronology`): below the page's upper bound, and no older than
 * its lower bound (`pageLower`) until the last page, so a move between two pages is drawn on exactly one, and on the same
 * page as a withheld row of its date. Newest first; a move and the record that caused it at the same instant put the move
 * first (it is the consequence).
 *
 * The file sends at most INTEL_CHANGES_SHOWN moves, newest first, read from a window that changes the reader does not clear can
 * fill, and no word of how many more there are. So the list is whole only when its oldest move is the first assessment (from no
 * word: the read reached it, and sent every later change the reader clears). Any other oldest move started from a word whose
 * own move is not shown (above the reader, or cut): the page that holds that instant says, just below it, that earlier moves
 * are not shown, and a page wholly older says so at its top, so a stretch with no move row never reads as the word holding
 * still. The words are true whether or not the list was cut. A page wholly newer says nothing. When no move was sent but the
 * log holds moves the reader was not, the newest page says so at its top.
 */
export function withMoves(entries: readonly ChronologyEntry[], changes: readonly WordChange[], opts: { upper: string | null; lower: string | null; last: boolean; cut?: boolean }): TimelineEntry[] {
    const inSpan = (at: string): boolean => (opts.upper === null || at < opts.upper) && (opts.last || opts.lower === null || at >= opts.lower);
    const moves: TimelineEntry[] = changes
        .filter((c) => inSpan(c.at))
        .map((c, i) => ({ kind: 'move' as const, at: c.at, change: c, key: `move-${i}-${c.at}` }));
    const order = (e: TimelineEntry): number => (e.kind === 'move' ? 0 : 1);
    const sorted = [...entries, ...moves].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : order(a) - order(b)));
    if (changes.length === 0) {
        return opts.cut === true && opts.upper === null ? [{ kind: 'moves-cut', at: sorted[0]?.at ?? '', key: 'moves-cut' }, ...sorted] : sorted;
    }
    // The oldest move sent (the later of two at one instant: the server sends newest first).
    const first = changes.reduce((m, c) => (c.at <= m.at ? c : m), changes[0]);
    if (first.from === null) return sorted;
    const edge = first.at;
    const cut: TimelineEntry = { kind: 'moves-cut', at: edge, key: 'moves-cut' };
    if (opts.upper !== null && edge >= opts.upper) return [cut, ...sorted];
    if (!inSpan(edge)) return sorted;
    const below = sorted.findIndex((e) => e.at < edge);
    return below < 0 ? [...sorted, cut] : [...sorted.slice(0, below), cut, ...sorted.slice(below)];
}

// ── The word over time (a step chart) ─────────────────────────────────────────────────────────────────────────────

export const STEP_WINDOW_MS = 30 * 86_400_000;

export interface StepSegment { from: number; to: number; word: IntelWord; ahead: boolean }
export interface StepMove { at: number; from: IntelWord | null; to: IntelWord }
export interface StepChart {
    start: number;
    now: number;
    end: number;
    /** The rows drawn, worst first: every word between the worst and the mildest the chart touches. */
    rows: IntelWord[];
    segments: StepSegment[];
    moves: StepMove[];
}

/**
 * The word over the last 30 days and its path ahead, from the changes the reader may see and the assessment's own path.
 * A stretch is drawn only where it is known: from the newest change at or before the window's start (the word it opened on),
 * between two changes whose words meet (the earlier's `to` is the later's `from`), and from the last change to now where it
 * lands on the word shown today. A gap (a move the reader does not clear) is left blank. Ahead, the path's steps after now,
 * dashed. Null when there is no move in the window and no step ahead: a flat line says nothing the word does not.
 */
export function stepChart(changes: readonly WordChange[], a: IntelAssessment, now: number, windowMs = STEP_WINDOW_MS): StepChart | null {
    if (a.state !== 'checked') return null;
    const start = now - windowMs;
    const asc = changes
        .map((c) => ({ ...c, t: Date.parse(c.at) }))
        .filter((c) => Number.isFinite(c.t) && c.t <= now)
        .sort((x, y) => x.t - y.t);
    const base = asc.filter((c) => c.t <= start).pop();
    const inside = asc.filter((c) => c.t > start);
    const segments: StepSegment[] = [];
    const moves: StepMove[] = inside.map((c) => ({ at: c.t, from: c.from, to: c.to }));
    let prev: { t: number; word: IntelWord } | null = base ? { t: start, word: base.to } : null;
    for (const c of inside) {
        if (prev && prev.word === c.from && c.t > prev.t) segments.push({ from: prev.t, to: c.t, word: prev.word, ahead: false });
        prev = { t: c.t, word: c.to };
    }
    if (prev && prev.word === a.word && now > prev.t) segments.push({ from: prev.t, to: now, word: prev.word, ahead: false });

    // Ahead: the path's steps after now, to the resting word's first days (at most a window ahead).
    const path = (a.path ?? []).map((p) => ({ word: p.word, t: Date.parse(p.at) })).filter((p) => Number.isFinite(p.t));
    const future = path.filter((p) => p.t > now);
    let end = now;
    if (future.length > 0) {
        end = Math.min(now + windowMs, future[future.length - 1].t + Math.max(2 * 86_400_000, (future[future.length - 1].t - now) * 0.15));
        for (let i = 0; i < path.length; i++) {
            const from = Math.max(path[i].t, now);
            const to = Math.min(i + 1 < path.length ? path[i + 1].t : end, end);
            if (to > from) segments.push({ from, to, word: path[i].word, ahead: true });
        }
    }
    if (moves.length === 0 && !segments.some((s) => s.ahead)) return null;

    const touched = new Set<IntelWord>([a.word]);
    for (const s of segments) touched.add(s.word);
    for (const m of moves) { touched.add(m.to); if (m.from) touched.add(m.from); }
    const ranks = [...touched].map(rank);
    const rows = WORD_ORDER.slice(Math.min(...ranks), Math.max(...ranks) + 1);
    return { start, now, end, rows: [...rows], segments, moves };
}

/** The chart's words for a screen reader: each move with its date, and the steps ahead. */
export function stepChartWords(c: StepChart, when: (iso: string) => string): string {
    const day = (t: number) => when(new Date(t).toISOString());
    const parts = c.moves.map((m) => `${m.from ? `${WORD_LABEL[m.from]} to ${WORD_LABEL[m.to]}` : `assessed at ${WORD_LABEL[m.to]}`} on ${day(m.at)}`);
    const ahead = c.segments.filter((s) => s.ahead && s.from > c.now).map((s) => `${WORD_LABEL[s.word]} from ${day(s.from)}`);
    const past = parts.length > 0 ? `Over the last 30 days: ${parts.join(', ')}.` : 'No move in the last 30 days.';
    return ahead.length > 0 ? `${past} Ahead: ${ahead.join(', ')}.` : past;
}
