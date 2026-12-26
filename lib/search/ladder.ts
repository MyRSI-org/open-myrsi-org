// =============================================================================
// The ranking ladder. IMPORT-FREE: the search page, Jump to and the Wiki's `[[` picker share it, so they never disagree
// about what a good match is.
// =============================================================================
// Five rungs of match strength, strongest first; age reorders only inside a rung, so recency never lifts a text match above
// a name match. One nudge: the viewer's own record, changed in the last 30 days, moves ahead inside its rung and never out
// of it. Nothing learned, nothing per org. Every row says why it is where it is.

/** The rung a row sits on, or null when a term is not in anything the row shows (it is not a match for this viewer). */
export type LadderRung = 1 | 2 | 3 | 4 | 5;

/** What a row SHOWS, as the ladder reads it. Only what reaches this viewer in the row is ever passed. */
export interface LadderFields {
    /** Ids and handles: rung 1 when the whole query is one of them. */
    exact: readonly string[];
    /** The title and the other names the row shows (a handle, a member's name). */
    names: readonly string[];
    /** Body, label or tag text the row shows (a description, a summary, a snippet). */
    body: readonly string[];
    /** Attachment file names the row shows. */
    files?: readonly string[];
}

export const LADDER_WHY: Readonly<Record<LadderRung, string>> = Object.freeze({
    1: 'Exact match',
    2: 'Starts the name',
    3: 'In the name',
    4: 'In the text',
    5: "In an attachment's name",
});
export const LADDER_MINE_WHY = 'yours, changed in the last 30 days';

/** The personal nudge's window. */
export const LADDER_MINE_DAYS = 30;

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();
const isWordChar = (ch: string): boolean => /[\p{L}\p{N}]/u.test(ch);

/** Does `term` start `hay` or start a word inside it (after anything that is not a letter or a digit)? */
function startsAWord(hay: string, term: string): boolean {
    for (let at = hay.indexOf(term); at >= 0; at = hay.indexOf(term, at + 1)) {
        if (at === 0 || !isWordChar(hay[at - 1])) return true;
    }
    return false;
}

/** One term's best place in what the row shows. */
function termRung(term: string, names: readonly string[], body: readonly string[], files: readonly string[]): LadderRung | null {
    if (names.some((n) => startsAWord(n, term))) return 2;
    if (names.some((n) => n.includes(term))) return 3;
    if (body.some((b) => b.includes(term))) return 4;
    if (files.some((f) => f.includes(term))) return 5;
    return null;
}

/**
 * The rung for these words (lower case, as the query parsed them) against what the row shows: 1 when the whole query is an
 * exact id or handle; else the weakest of every term's best place (each term must be somewhere); null when one is nowhere.
 */
export function ladderRung(words: readonly string[], fields: LadderFields): LadderRung | null {
    if (words.length === 0) return null;
    const whole = norm(words.join(' '));
    if (fields.exact.some((e) => norm(e) === whole && whole !== '')) return 1;
    const names = fields.names.map(norm).filter((s) => s !== '');
    const body = fields.body.map(norm).filter((s) => s !== '');
    const files = (fields.files ?? []).map(norm).filter((s) => s !== '');
    let worst: LadderRung = 2;
    for (const w of words) {
        const r = termRung(norm(w), names, body, files);
        if (r === null) return null;
        if (r > worst) worst = r;
    }
    return worst;
}

/** The words a row's "why here" says. */
export const ladderWhy = (rung: LadderRung, mine: boolean): string => (mine ? `${LADDER_WHY[rung]}; ${LADDER_MINE_WHY}` : LADDER_WHY[rung]);

/** Is this the viewer's own record changed in the window? An unreadable date is never recent. */
export function isRecentlyMine(owned: boolean, changedAt: string | null | undefined, nowMs: number): boolean {
    if (!owned || typeof changedAt !== 'string') return false;
    const at = Date.parse(changedAt);
    return Number.isFinite(at) && at <= nowMs + 60_000 && nowMs - at <= LADDER_MINE_DAYS * 86_400_000;
}

interface Rankable {
    rung: LadderRung;
    mine: boolean;
    at: string | null;
    id: string;
    /** The reader's own order (a text rank, the newest first), for rows age cannot tell apart. */
    seq?: number;
}

const instant = (at: string | null): number => {
    const t = at === null ? NaN : Date.parse(at);
    return Number.isFinite(t) ? t : -Infinity;
};

/**
 * Order rows: rung first; inside a rung the viewer's own first, then the newest; then the reader's own order; the id last
 * so the order is total.
 */
export function compareLadder(a: Rankable, b: Rankable): number {
    if (a.rung !== b.rung) return a.rung - b.rung;
    if (a.mine !== b.mine) return a.mine ? -1 : 1;
    const ta = instant(a.at);
    const tb = instant(b.at);
    if (ta !== tb) return tb - ta;
    const sa = a.seq ?? Infinity;
    const sb = b.seq ?? Infinity;
    if (sa !== sb) return sa < sb ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function rankByLadder<T extends Rankable>(rows: readonly T[]): T[] {
    return [...rows].sort(compareLadder);
}
