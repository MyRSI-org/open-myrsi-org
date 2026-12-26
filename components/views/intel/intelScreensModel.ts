/**
 * The rules of the Intelligence screens (the Index 1a, the watch board 1b, the subject file 12a and the peek 1d).
 * Pure: no React, no fetch. Nothing is widened, recomputed or guessed, and a read that could not tell stays "could not
 * tell" (never a confident 0, never Unknown for Not checked).
 */
import type {
    IntelAssociate, IntelBulletinRow, IntelIndexFigures, IntelIndexRow, IntelNamedOrg, IntelPeek, IntelRecordRow, IntelSourceRow, IntelSubjectFile, IntelTaskRow, IntelWatchBoard,
    IntelPlaceCounts, IntelPlaceRow, IntelWithheldRow,
} from '../../../lib/intelReads';
import { intelPlaceKindOf } from '../../../lib/intelReads';
import type { AssessmentLine, IntelAssessment } from '../../../lib/intelAssessment';
import type { IntelAdvisorySeverity, IntelRecordKind, IntelRecordOrigin, IntelReviewState, IntelSourceTier, IntelWord } from '../../../lib/intelVocab';
import { CAUTION_AT, HOSTILE_AT, WATCH_AT } from '../../../lib/intelStanding';
import { classificationString } from '../../../lib/classificationString';
import type { ListMeta } from '../../../types';
import type { SubjectPeek } from '../../shared/ui/surface/SubjectChip';

// ── Words ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const WORD_LABEL: Readonly<Record<IntelWord, string>> = Object.freeze({
    hostile: 'Hostile', caution: 'Caution', watch: 'Watch', unknown: 'Unknown', clear: 'Clear', trusted: 'Trusted',
});

export const KIND_WORD = Object.freeze({ person: 'Individual', org: 'Organisation' } as const);

export const SEVERITY_WORD: Readonly<Record<IntelAdvisorySeverity, string>> = Object.freeze({
    extreme: 'Extreme', high: 'High', caution: 'Caution', notice: 'Notice',
});
/** An advisory's hue: the two strongest are risk, Caution warns, a Notice informs. */
export const SEVERITY_TONE: Readonly<Record<IntelAdvisorySeverity, 'risk' | 'warn' | 'info'>> = Object.freeze({
    extreme: 'risk', high: 'risk', caution: 'warn', notice: 'info',
});
const SEVERITY_RANK: Readonly<Record<IntelAdvisorySeverity, number>> = { extreme: 0, high: 1, caution: 2, notice: 3 };

export const REVIEW_WORD: Readonly<Record<IntelReviewState, string>> = Object.freeze({
    unverified: 'Unverified', accepted: 'Accepted', rejected: 'Rejected', withdrawn: 'Withdrawn',
});
export const REVIEW_TONE: Readonly<Record<IntelReviewState, 'warn' | 'ok' | 'mute'>> = Object.freeze({
    unverified: 'warn', accepted: 'ok', rejected: 'mute', withdrawn: 'mute',
});

/** A record's kind as the chronology names it, and its glyph (a partner's report is a foreign report). */
export function recordKindOf(kind: IntelRecordKind, origin: IntelRecordOrigin): { word: string; icon: string } {
    if (origin === 'ext' && kind === 'report') return { word: 'Foreign report', icon: 'fa-satellite-dish' };
    switch (kind) {
        case 'encounter': return { word: 'Sighting', icon: 'fa-eye' };
        case 'decision': return { word: 'Request decision', icon: 'fa-ban' };
        case 'bulletin': return { word: 'Bulletin', icon: 'fa-tower-broadcast' };
        default: return { word: 'Report', icon: 'fa-file-shield' };
    }
}

/** A withheld row's kind, in words (an advisory is withheld as itself). */
export function withheldKindWord(kind: IntelWithheldRow['kind']): string {
    return kind === 'advisory' ? 'Advisory' : recordKindOf(kind, 'local').word;
}

export const WITHHELD_REASON_WORD: Readonly<Record<IntelWithheldRow['reason'], string>> = Object.freeze({
    clearance: 'Above your clearance',
    caveat: 'Under a caveat you do not hold',
});
/** The generic grantor (never a name or a holder count). */
export const WITHHELD_GRANTOR = 'Granted by your intelligence officer';

// ── Classification ────────────────────────────────────────────────────────────────────────────────────────────────

export interface LevelName { level: number; name: string }

/** "CONFIDENTIAL (NOFORN/SEC)": a level by the org's own name for it, with the caveats the row carries. */
export function markingOf(level: number, markers: ReadonlyArray<{ code: string | null; name: string }>, levels: readonly LevelName[]): string {
    const name = levels.find((l) => l.level === level)?.name ?? `Level ${level}`;
    return classificationString(name, markers.map((m) => (m.code && m.code.trim() !== '' ? m.code : m.name))) || `LEVEL ${level}`;
}

// ── The verdict's working (VerdictWorking) ────────────────────────────────────────────────────────────────────────

export const THRESHOLD: Readonly<Partial<Record<IntelWord, number>>> = Object.freeze({ hostile: HOSTILE_AT, caution: CAUTION_AT, watch: WATCH_AT });

const plural = (n: number, one: string, many: string): string => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

/** "+3", "+0", "−1": a line's value as the working writes it (a true minus, never a hyphen or a dash). */
export function signed(n: number): string {
    return n < 0 ? `−${Math.abs(n)}` : `+${n}`;
}

export interface LineWords {
    /** What the line says. */
    text: string;
    /** The line's kind, quiet, at its right. */
    tag: string;
    /** How the value is drawn: a threat adds (risk), a source adds (warn), time takes away (info), the good half (ok). */
    tone: 'risk' | 'warn' | 'info' | 'ok' | 'mute';
}

/**
 * One line of the working, in words, from the facts its kind carries (lib/intelAssessment.ts AssessmentLine). Never a
 * record id or a name: a line names counts, a severity and dates, nothing more.
 */
export function lineWords(line: AssessmentLine, when: (iso: string) => string): LineWords {
    switch (line.kind) {
        case 'corroboration':
            return { text: `${plural(line.reports, 'report', 'reports')} from ${plural(line.members, 'member', 'independent members')}, accepted by an officer`, tag: 'Corroboration', tone: 'risk' };
        case 'pattern':
            return { text: `Pattern: ${plural(line.incidents, 'sighting', 'sightings')} at one place inside ${plural(line.days, 'day', 'days')}`, tag: 'Pattern', tone: 'risk' };
        case 'advisory':
            return { text: `Open advisory at ${SEVERITY_WORD[line.severity]}${line.foreign ? ', from a partner' : ''}`, tag: 'Advisory', tone: 'risk' };
        case 'foreign': {
            const parts = [
                line.sources.trusted > 0 ? `${line.sources.trusted} trusted` : null,
                line.sources.accepted > 0 ? `${line.sources.accepted} accepted` : null,
                line.sources.review > 0 ? `${line.sources.review} on review, not counted` : null,
            ].filter((p): p is string => p !== null);
            return { text: `${plural(line.reports, 'report', 'reports')} from partner sources${parts.length > 0 ? ` (${parts.join(', ')})` : ''}`, tag: 'Foreign', tone: 'warn' };
        }
        case 'carried':
            return { text: `Carried from v15 at ${line.from.charAt(0).toUpperCase()}${line.from.slice(1)}, decaying since ${when(line.since)}`, tag: 'Carried', tone: 'warn' };
        case 'recency': {
            const tail = line.held ? 'held by an open advisory' : line.nextAt ? `next step ${when(line.nextAt)}` : 'no further step';
            return { text: `Nothing new since ${when(line.since)}; ${tail}`, tag: 'Recency', tone: 'info' };
        }
        case 'ledger':
            return { text: `${plural(line.jobs, 'job', 'jobs')} completed for us`, tag: 'Ledger', tone: 'ok' };
        case 'override':
            return { text: `Set by an officer at ${WORD_LABEL[line.word]}`, tag: 'Override', tone: 'mute' };
        default:
            return { text: 'A line this screen does not know', tag: 'Other', tone: 'mute' };
    }
}

/** The working's total: "Hostile: the threshold is 6", or the word alone where the word has no threshold. */
export function totalWords(word: IntelWord): string {
    const t = THRESHOLD[word];
    return t !== undefined ? `${WORD_LABEL[word]}: the threshold is ${t}` : WORD_LABEL[word];
}

/** The Dial's scale for a score: the ring at the score, the needle at the word's threshold, room past both. */
export function dialScale(score: number, word: IntelWord): { max: number; needle: number | undefined } {
    const needle = THRESHOLD[word];
    return { max: Math.max(HOSTILE_AT + 2, score + 1, (needle ?? 0) + 1), needle };
}

/** The decay rail's segments from the word's path as this reader sees it (null: withheld; one word: no rail). */
export function decaySegments(path: ReadonlyArray<{ word: IntelWord; at: string }> | null): { startsAt: string; segments: Array<{ key: string; label: string; endsAt: string }>; last: IntelWord } | null {
    if (!path || path.length < 2) return null;
    return {
        startsAt: path[0].at,
        segments: path.slice(0, -1).map((p, i) => ({ key: p.word, label: WORD_LABEL[p.word], endsAt: path[i + 1].at })),
        last: path[path.length - 1].word,
    };
}

/** Is the assessment checked (a word on file), and the word. */
export const checkedWord = (a: IntelAssessment | null | undefined): IntelWord | null => (a && a.state === 'checked' ? a.word : null);

// ── The Index's filters and its query ─────────────────────────────────────────────────────────────────────────────

export type IndexWordKey = IntelWord | 'not_checked';

export interface IndexFilter {
    /** The search as typed; a leading "#" asks for a tag instead. */
    q: string;
    /** The words the list is narrowed to; null: every word. */
    words: readonly IndexWordKey[] | null;
    kind: 'person' | 'org' | null;
    advisory: boolean | null;
    decaying: boolean | null;
    source: 'own' | 'foreign' | null;
    /** A catalogue place's key: subjects with a record filed at exactly that place (not the places within it); null: anywhere. */
    place: number | null;
}

export const NO_INDEX_FILTER: IndexFilter = Object.freeze({ q: '', words: null, kind: null, advisory: null, decaying: null, source: null, place: null });

export const isIndexFiltered = (f: IndexFilter): boolean =>
    f.q.trim() !== '' || f.words !== null || f.kind !== null || f.advisory !== null || f.decaying !== null || f.source !== null || f.place !== null;

/** The search as the server takes it: plain text, or a tag ("#interdiction"); null when there is none. */
export function searchOf(q: string): { q: string } | { tag: string } | null {
    const t = q.trim();
    if (t === '') return null;
    if (t.startsWith('#')) {
        const tag = t.slice(1).trim();
        return tag === '' ? null : { tag };
    }
    return { q: t };
}

/** The words a reader may narrow to: CLEAR and TRUSTED only for the request board; Not checked for all. */
export function wordKeysFor(board: boolean): IndexWordKey[] {
    return board
        ? ['hostile', 'caution', 'watch', 'unknown', 'clear', 'trusted', 'not_checked']
        : ['hostile', 'caution', 'watch', 'unknown', 'not_checked'];
}

/** The `intel_index` subset with its filters (each value encoded; the server shape-checks every one). */
export function indexQuery(f: IndexFilter, size: number, after: string | null, board: boolean): string {
    const parts = [`intel_index&limit=${size}`];
    const s = searchOf(f.q);
    if (s && 'q' in s) parts.push(`q=${encodeURIComponent(s.q)}`);
    if (s && 'tag' in s) parts.push(`tag=${encodeURIComponent(s.tag)}`);
    const allowed = new Set(wordKeysFor(board));
    const words = f.words?.filter((w) => allowed.has(w)) ?? [];
    if (words.length > 0) parts.push(`word=${words.join(',')}`);
    if (f.kind) parts.push(`kind=${f.kind}`);
    if (f.advisory !== null) parts.push(`advisory=${f.advisory ? 'yes' : 'no'}`);
    if (f.decaying !== null) parts.push(`decaying=${f.decaying ? 'yes' : 'no'}`);
    if (f.source) parts.push(`source=${f.source}`);
    if (f.place !== null && Number.isSafeInteger(f.place) && f.place > 0) parts.push(`place=${f.place}`);
    if (after) parts.push(`after=${encodeURIComponent(after)}`);
    return parts.join('&');
}

export interface IndexPage {
    rows: IntelIndexRow[];
    next: string | null;
    counts: Partial<Record<IndexWordKey, number>>;
    figures: IntelIndexFigures;
    above: number;
    meta: ListMeta | null;
    /** Under a place filter, the place's catalogue name (null: no longer in the catalogue, or not sent). */
    place: { key: number; name: string | null } | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isPlaceKey = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** An `intel_index` answer, or null when it is not one (a failed read, never an empty Index). */
export function landIndexPage(data: unknown): IndexPage | null {
    if (!isObj(data) || !Array.isArray(data.intelIndex) || !isObj(data.intelIndexFigures) || !isCount(data.intelIndexAbove)) return null;
    const counts: Partial<Record<IndexWordKey, number>> = {};
    if (isObj(data.intelIndexCounts)) {
        for (const [k, v] of Object.entries(data.intelIndexCounts)) if (isCount(v)) counts[k as IndexWordKey] = v;
    }
    return {
        rows: data.intelIndex as IntelIndexRow[],
        next: typeof data.intelIndexNext === 'string' ? data.intelIndexNext : null,
        counts,
        figures: data.intelIndexFigures as unknown as IntelIndexFigures,
        above: data.intelIndexAbove,
        meta: isObj(data.intelIndexMeta) ? data.intelIndexMeta as unknown as ListMeta : null,
        place: isObj(data.intelIndexPlace) && isPlaceKey(data.intelIndexPlace.key)
            ? { key: data.intelIndexPlace.key, name: typeof data.intelIndexPlace.name === 'string' && data.intelIndexPlace.name.trim() !== '' ? data.intelIndexPlace.name : null }
            : null,
    };
}

// ── By place: the catalogue tree with counts ──────────────────────────────────────────────

/** One place on the By place page, with the places under it that are listed too. */
export interface PlaceNode { row: IntelPlaceRow; children: PlaceNode[] }

const isPlaceCounts = (v: unknown): v is IntelPlaceCounts =>
    isObj(v) && isCount(v.records) && isCount(v.recent) && isCount(v.subjects);

/** An `intel_places` answer, or null when it is not one (a failed read: the page says the places could not be counted). */
export function landPlaces(data: unknown): IntelPlaceRow[] | null {
    if (!isObj(data) || !Array.isArray(data.intelPlaces)) return null;
    const out: IntelPlaceRow[] = [];
    for (const r of data.intelPlaces as unknown[]) {
        if (!isObj(r) || !isPlaceKey(r.key) || !isPlaceCounts(r.here) || !isPlaceCounts(r.within)) return null;
        out.push({
            key: r.key,
            name: typeof r.name === 'string' && r.name.trim() !== '' ? r.name : null,
            path: typeof r.path === 'string' && r.path.trim() !== '' ? r.path : null,
            kind: intelPlaceKindOf(r.kind),
            parentKey: isPlaceKey(r.parentKey) ? r.parentKey : null,
            here: r.here,
            within: r.within,
        });
    }
    return out;
}

/**
 * The listed places as a tree in the server's order (most records within first). A place whose parent is not listed,
 * or whose chain of parents loops, is a top of the tree, so no counted place is ever left undrawn.
 */
export function placeTree(rows: readonly IntelPlaceRow[]): PlaceNode[] {
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const parentOf = (r: IntelPlaceRow): number | null => {
        // A parent that is not listed, or a chain that comes back to this place, makes it a top.
        const seen = new Set<number>([r.key]);
        let at = r.parentKey;
        while (at !== null) {
            if (seen.has(at)) return null;
            seen.add(at);
            const up = byKey.get(at);
            if (!up) break;
            at = up.parentKey;
        }
        return r.parentKey !== null && byKey.has(r.parentKey) ? r.parentKey : null;
    };
    const nodes = new Map(rows.map((r) => [r.key, { row: r, children: [] as PlaceNode[] }]));
    const tops: PlaceNode[] = [];
    for (const r of rows) {
        const node = nodes.get(r.key) as PlaceNode;
        const parent = parentOf(r);
        if (parent === null) tops.push(node);
        else (nodes.get(parent) as PlaceNode).children.push(node);
    }
    return tops;
}

/** A place as a row names it: the catalogue's name, or words for one the catalogue no longer holds. */
export const placeName = (name: string | null): string => name ?? 'A place no longer in the catalogue';

/**
 * By place's kind rule (the owner, 1 Dec: never as deep as an outpost on a surface; the reading of 1 Dec: draw star
 * systems, planets, moons, stations and cities, the catalogue's bodies and landing zones, by the catalogue's own kind). A place of any other kind (an
 * orbit, an outpost, a point of interest, or one the catalogue no longer holds) is never a node: its records are already in
 * its nearest drawn ancestor's `within` (the server's own roll-up, never summed here), and it is listed under that place as
 * rolled in, so the records filed at it still open the Index. A drawn place under a rolled one (a station at a Lagrange
 * orbit) is drawn under that same ancestor. A top of the tree is always drawn, whatever its kind: it has no ancestor to
 * roll into, so its records would otherwise be on no line.
 */
export const PLACE_DRAWN_KINDS: ReadonlySet<string> = new Set(['star_system', 'planet', 'moon', 'space_station', 'city']);

/** A place By place draws, with the drawn places under it and the places of other kinds whose records it holds within. */
export interface DrawnPlace {
    row: IntelPlaceRow;
    depth: number;
    children: DrawnPlace[];
    /** Places of a kind never drawn with records filed at them, under this place and no nearer drawn one; most records first. */
    rolled: IntelPlaceRow[];
}

const nameOrder = (a: IntelPlaceRow, b: IntelPlaceRow): number => placeName(a.name).localeCompare(placeName(b.name), 'en-GB') || a.key - b.key;

/** The tree cut by kind: each place once, as a node or rolled into its nearest drawn ancestor. */
export function drawnPlaces(tree: readonly PlaceNode[]): DrawnPlace[] {
    const draw = (n: PlaceNode, depth: number): DrawnPlace => {
        const children: DrawnPlace[] = [];
        const rolled: IntelPlaceRow[] = [];
        const walk = (ns: readonly PlaceNode[]) => {
            for (const c of ns) {
                if (c.row.kind !== null && PLACE_DRAWN_KINDS.has(c.row.kind)) children.push(draw(c, depth + 1));
                else {
                    if (c.row.here.records > 0) rolled.push(c.row);
                    walk(c.children);
                }
            }
        };
        walk(n.children);
        // The server's order (most records within first) across a place drawn through a rolled one; a tie keeps the tree's order.
        children.sort((a, b) => b.row.within.records - a.row.within.records);
        rolled.sort((a, b) => b.here.records - a.here.records || nameOrder(a, b));
        return { row: n.row, depth, children, rolled };
    };
    return tree.map((n) => draw(n, 0));
}

/** Every drawn place, the tops first then each one's places in order. */
export function eachDrawn(tops: readonly DrawnPlace[]): DrawnPlace[] {
    return tops.flatMap((t) => [t, ...eachDrawn(t.children)]);
}

/**
 * The page's figures. A record is filed at one place, so the records are the sum of every listed place's own `here`
 * (never a sum of `within`, which counts a record once for each place above it). Subjects are not summed: one subject can
 * be named at several places.
 */
export function placeFigures(rows: readonly IntelPlaceRow[], tops: readonly DrawnPlace[]): { records: number; recent: number; places: number; tops: number } {
    let records = 0;
    let recent = 0;
    for (const r of rows) {
        records += r.here.records;
        recent += r.here.recent;
    }
    return { records, recent, places: eachDrawn(tops).length, tops: tops.length };
}

/** A node's ring by its records within, its AREA in proportion to the largest drawn (a square root), between 12 and 64 px. */
export function placeRingPx(records: number, max: number): number {
    const MIN = 12;
    const MAX = 64;
    if (max <= 0 || records <= 0) return MIN;
    return Math.round(MIN + (MAX - MIN) * Math.sqrt(Math.min(records, max) / max));
}

/** Rows under the filter's words (the quick row's counts are exact under every other filter); null when not counted. */
export function filteredTotal(counts: Partial<Record<IndexWordKey, number>>, words: readonly IndexWordKey[] | null, board: boolean): number | null {
    const keys = words ?? wordKeysFor(board);
    let n = 0;
    for (const k of keys) {
        const c = counts[k];
        if (c === undefined) {
            // A word the server leaves out of the counts (off the board, CLEAR and TRUSTED) is no row; any other is not counted.
            if (!board && (k === 'clear' || k === 'trusted')) continue;
            return null;
        }
        n += c;
    }
    return n;
}

/** The quick row's one value: a single word, All, or none pressed (a figure card narrowed to several words). */
export function quickValueOf(words: readonly IndexWordKey[] | null): string {
    if (words === null) return 'all';
    return words.length === 1 ? words[0] : '';
}

// ── A row's facts ─────────────────────────────────────────────────────────────────────────────────────────────────

export const STALE_WITHIN_MS = 7 * 86_400_000;

/** The word this reader sees steps down inside seven days (going stale, the Index's Decaying facet). */
export const goingStale = (nextStepAt: string | null, now: number): boolean => {
    const t = nextStepAt ? Date.parse(nextStepAt) : NaN;
    return Number.isFinite(t) && t > now && t - now <= STALE_WITHIN_MS;
};

/** The row's one flag (the Record column): an open advisory, else going stale, else none. */
export function rowFlag(row: Pick<IntelIndexRow, 'openAdvisory' | 'nextStepAt'>, now: number): { word: string; tone: 'risk' | 'info' } | null {
    if (row.openAdvisory) return { word: 'Advisory', tone: 'risk' };
    if (goingStale(row.nextStepAt, now)) return { word: 'Decaying', tone: 'info' };
    return null;
}

/**
 * A row's next step, from its own facts: when the word it shows next changes; withheld from a reader who does not clear
 * the row (the server sends no step then, so it is never drawn as none due); held, a word under watch with no step (an
 * own negative advisory holds its clock, or an officer's override stands: the row says neither, so no cause is named, and
 * a partner's advisory or a NOTICE holds nothing); or none due.
 */
export type NextStep = { kind: 'at'; at: string } | { kind: 'held' } | { kind: 'withheld' } | { kind: 'none' };
export function nextStepOf(row: Pick<IntelIndexRow, 'word' | 'clearsAll' | 'nextStepAt'>): NextStep {
    if (row.nextStepAt) return { kind: 'at', at: row.nextStepAt };
    if (row.word !== null && !row.clearsAll) return { kind: 'withheld' };
    if (row.word !== null && (UNDER_WATCH_WORDS as readonly string[]).includes(row.word)) return { kind: 'held' };
    return { kind: 'none' };
}

/** The page's rows grouped by their word, in the server's order (worst first): each run of one word is one group. */
export function indexGroups(rows: readonly IntelIndexRow[]): Array<{ key: IndexWordKey; rows: IntelIndexRow[] }> {
    const out: Array<{ key: IndexWordKey; rows: IntelIndexRow[] }> = [];
    for (const r of rows) {
        const key: IndexWordKey = r.word ?? 'not_checked';
        const last = out[out.length - 1];
        if (last && last.key === key) last.rows.push(r);
        else out.push({ key, rows: [r] });
    }
    return out;
}

/** The three words under watch, worst first: the band's bar. */
export const UNDER_WATCH_WORDS: readonly IndexWordKey[] = ['hostile', 'caution', 'watch'];

/**
 * The band's bar: each word under watch with the quick row's exact count (what pressing it lists). Null when any of the
 * three was not counted: the bar is never drawn from part of its counts.
 */
export function watchBar(counts: Partial<Record<IndexWordKey, number>>): Array<{ key: IndexWordKey; count: number }> | null {
    const out: Array<{ key: IndexWordKey; count: number }> = [];
    for (const key of UNDER_WATCH_WORDS) {
        const c = counts[key];
        if (c === undefined) return null;
        out.push({ key, count: c });
    }
    return out;
}

// ── The subject file ──────────────────────────────────────────────────────────────────────────────────────────────

export type SubjectTab = 'assessment' | 'record' | 'associates' | 'ai';
/**
 * The file's tabs drawn today: Associates came back with its read; Who told us still waits for one. The AI summary is a
 * tab of its own, drawn only where `aiSummaryTabShown` says; an address naming it for anyone else lands on the
 * assessment, replaced.
 */
export const SUBJECT_TABS_BUILT: readonly SubjectTab[] = ['assessment', 'record', 'associates', 'ai'];
export const subjectTabOf = (t: unknown): SubjectTab => (t === 'record' || t === 'associates' || t === 'ai' ? t : 'assessment');

/** An `intel_subject_associates` page, or null: the rows, the next keyset, every associate this reader may open, the withheld count. */
export function landAssociatesPage(data: unknown): { rows: IntelAssociate[]; next: string | null; total: number; withheld: number; named: IntelNamedOrg[]; namedMore: number } | null {
    if (!isObj(data) || !Array.isArray(data.intelAssociates)) return null;
    const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
    if (!count(data.intelAssociatesTotal) || !count(data.intelAssociatesWithheld)) return null;
    return {
        rows: data.intelAssociates as IntelAssociate[],
        next: typeof data.intelAssociatesNext === 'string' ? data.intelAssociatesNext : null,
        total: data.intelAssociatesTotal,
        withheld: data.intelAssociatesWithheld,
        named: Array.isArray(data.intelAssociatesNamed) ? data.intelAssociatesNamed as IntelNamedOrg[] : [],
        namedMore: count(data.intelAssociatesNamedMore) ? data.intelAssociatesNamedMore : 0,
    };
}

/** A record an officer may send back to review (intel:reopen_report's own rule): a report or encounter, accepted or rejected (never a withdrawal or a decision). */
export const reopenable = (r: Pick<IntelRecordRow, 'state' | 'kind'>): boolean =>
    (r.state === 'accepted' || r.state === 'rejected') && (r.kind === 'report' || r.kind === 'encounter');

/** A record an officer may move to another subject (intel:move_report's own rule): a report or encounter, waiting or accepted. */
export const movable = (r: Pick<IntelRecordRow, 'state' | 'kind'>): boolean =>
    (r.state === 'unverified' || r.state === 'accepted') && (r.kind === 'report' || r.kind === 'encounter');

/** The words an associate row carries beside its handle: how many of the reader's records link the two. */
export const associateMeta = (records: number): string => `Named together on ${records.toLocaleString('en-GB')} ${records === 1 ? 'record' : 'records'}`;

/**
 * The AI summary tab: to intel:manage (Generate's gate, `intel:generate_summary`) and to a reader the server handed a read
 * (it reaches only a reader who clears all it used). Anyone else has no tab at all: hidden, never greyed.
 */
export const aiSummaryTabShown = (canManage: boolean, read: IntelSubjectFile['aiRead']): boolean => canManage || read !== null;

/** The refusals that say the org's AI is not set up (off, no key, a key or model it cannot use): the words name who fixes it. */
export const AI_NOT_SET_UP_CODES: ReadonlySet<string> = new Set(['AI_OFF', 'AI_NO_KEY', 'AI_SETUP', 'AI_KEY', 'AI_MODEL']);

/** Generate's run on screen: nothing pressed, running, or refused (in the server's words, and whether the AI is not set up). */
export type AiRun = { state: 'idle' } | { state: 'running' } | { state: 'failed'; words: string; notSetUp: boolean };

/** A refused Generate as the tab draws it: the server's words, and not set up when its code says so. */
export function aiRunFailed(err: unknown, words: string): AiRun {
    const code = err !== null && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
    return { state: 'failed', words, notSetUp: typeof code === 'string' && AI_NOT_SET_UP_CODES.has(code) };
}

/** An `intel_subject` answer, or null. */
export function landSubjectFile(data: unknown): IntelSubjectFile | null {
    if (!isObj(data) || !isObj(data.intelSubject)) return null;
    const f = data.intelSubject;
    if (!isObj(f.subject) || !isObj(f.assessment) || !Array.isArray(f.withheld) || !Array.isArray(f.advisories)) return null;
    return f as unknown as IntelSubjectFile;
}

/** An `intel_subject_records` page, or null. */
export function landRecordsPage(data: unknown): { rows: IntelRecordRow[]; next: string | null } | null {
    if (!isObj(data) || !Array.isArray(data.intelSubjectRecords)) return null;
    return { rows: data.intelSubjectRecords as IntelRecordRow[], next: typeof data.intelSubjectRecordsNext === 'string' ? data.intelSubjectRecordsNext : null };
}

export function landPeek(data: unknown): IntelPeek | null {
    if (!isObj(data) || !isObj(data.intelPeek) || !isObj(data.intelPeek.subject) || !Array.isArray(data.intelPeek.latest)) return null;
    return data.intelPeek as unknown as IntelPeek;
}

export function landWatchBoard(data: unknown): IntelWatchBoard | null {
    if (!isObj(data) || !isObj(data.intelWatchBoard) || !Array.isArray(data.intelWatchBoard.watching)) return null;
    return data.intelWatchBoard as unknown as IntelWatchBoard;
}

export function landBulletins(data: unknown): IntelBulletinRow[] | null {
    if (!isObj(data) || !Array.isArray(data.intelBulletins)) return null;
    return data.intelBulletins as IntelBulletinRow[];
}

/** An `intel_queue` page (the reports waiting for an officer, oldest first), or null. */
export function landQueue(data: unknown): IntelRecordRow[] | null {
    if (!isObj(data) || !Array.isArray(data.intelQueue)) return null;
    return data.intelQueue as IntelRecordRow[];
}

/** An `intel_tasks` page (the open asks for eyes), with whether the read was cut at its page; or null. */
export function landTasks(data: unknown): { rows: IntelTaskRow[]; more: boolean } | null {
    if (!isObj(data) || !Array.isArray(data.intelTasks)) return null;
    return { rows: data.intelTasks as IntelTaskRow[], more: typeof data.intelTasksNext === 'string' };
}

/** An `intel_sources` answer (intel:manage's), or null. */
export function landSources(data: unknown): IntelSourceRow[] | null {
    if (!isObj(data) || !Array.isArray(data.intelSources)) return null;
    return data.intelSources as IntelSourceRow[];
}

/** A source's trust tier in words and hue (a blocked source feeds nothing, so the rail leaves it off). */
export const TIER_WORD: Readonly<Record<IntelSourceTier, { word: string; tone: 'ok' | 'warn' | 'mute' | 'risk' }>> = Object.freeze({
    trusted: { word: 'Trusted', tone: 'ok' }, accepted: { word: 'Accepted', tone: 'warn' }, review: { word: 'Review', tone: 'mute' }, blocked: { word: 'Blocked', tone: 'risk' },
});

/** The sources feeding the file: every partner not blocked, trusted first. */
export function feedingSources(rows: readonly IntelSourceRow[]): IntelSourceRow[] {
    const rank: Record<IntelSourceTier, number> = { trusted: 0, accepted: 1, review: 2, blocked: 3 };
    return rows.filter((r) => r.tier !== 'blocked').sort((a, b) => rank[a.tier] - rank[b.tier]);
}

/** A refused write in the server's own words (its JSON body), else `fallback` (a network failure is not a sentence). */
export function refusalOf(err: unknown, fallback: string): string {
    const body = (err as { body?: unknown } | null)?.body;
    const message = body && typeof body === 'object' ? (body as { message?: unknown }).message : undefined;
    return typeof message === 'string' && message.trim() !== '' ? message.trim() : fallback;
}

/** The strongest OPEN advisory on the file (what the reader is meant to do), or null. */
export function leadAdvisory<T extends { open: boolean; severity: IntelAdvisorySeverity; createdAt: string }>(rows: readonly T[]): T | null {
    let best: T | null = null;
    for (const a of rows) {
        if (!a.open) continue;
        if (!best || SEVERITY_RANK[a.severity] < SEVERITY_RANK[best.severity] || (a.severity === best.severity && a.createdAt > best.createdAt)) best = a;
    }
    return best;
}

/** The file's OPEN advisories, strongest first and the newest first within a severity: the first is `leadAdvisory`'s. */
export function inForceAdvisories<T extends { open: boolean; severity: IntelAdvisorySeverity; createdAt: string }>(rows: readonly T[]): T[] {
    return rows.filter((a) => a.open).sort((x, y) => SEVERITY_RANK[x.severity] - SEVERITY_RANK[y.severity] || (x.createdAt < y.createdAt ? 1 : x.createdAt > y.createdAt ? -1 : 0));
}

/** Hazard tape on the file: only at Hostile, or when a record is held back by a caveat the reader does not hold. */
export const fileTaped = (word: IntelWord | null, withheld: readonly IntelWithheldRow[]): boolean =>
    word === 'hostile' || withheld.some((w) => w.reason === 'caveat');

export type ChronologyEntry = { kind: 'record'; at: string; row: IntelRecordRow } | { kind: 'withheld'; at: string; row: IntelWithheldRow; key: string };

/** Where a record sits in the chronology: when it happened, else when it was filed. */
export const recordAt = (r: IntelRecordRow): string => r.occurredAt ?? r.createdAt;

/**
 * The reporting timeline, newest first: the page's records with the withheld rows that fall inside its span. Page 1 has no upper
 * bound; a later page is bounded above by the cursor it was read with (`upper`: the oldest record of the page before it,
 * exclusive), so a withheld row dated between two pages is drawn on exactly one of them. Every withheld row older than the page
 * joins once the last page is reached.
 */
export function chronology(records: readonly IntelRecordRow[], withheld: readonly IntelWithheldRow[], opts: { upper: string | null; last: boolean }): ChronologyEntry[] {
    const at = recordAt;
    const oldest = records.length > 0 ? at(records[records.length - 1]) : null;
    const held = withheld
        .map((w, i) => ({ w, i }))
        .filter(({ w }) => (opts.upper === null || w.at < opts.upper) && (opts.last || oldest === null || w.at >= oldest));
    const out: ChronologyEntry[] = [
        ...records.map((r) => ({ kind: 'record' as const, at: at(r), row: r })),
        ...held.map(({ w, i }) => ({ kind: 'withheld' as const, at: w.at, row: w, key: `withheld-${i}-${w.at}` })),
    ];
    return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/**
 * The words a record that no longer counts carries on the reporting timeline (rejected by an officer, or withdrawn): it is
 * drawn quieter there, so it is said, never shown by fading alone. Null for a record that counts or waits (drawn at full
 * strength, whatever its age).
 */
export function retractedLine(state: IntelReviewState): string | null {
    if (state === 'rejected') return 'Rejected: it moves nothing on this file';
    if (state === 'withdrawn') return 'Withdrawn: it moves nothing on this file';
    return null;
}

// ── Drawing ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** A row's left rail in its word's hue (Not checked a dashed rule, never a threat hue). */
export const STRIPE: Readonly<Record<string, string>> = {
    risk: 'bg-risk', caution: 'bg-caution', warn: 'bg-warn', dim: 'bg-dim', info: 'bg-info', ok: 'bg-ok', neutral: 'border border-dashed border-mute',
};

/** The Index's column grid (the header row and every row share it from md): assessment, subject, confidence, next step, last seen, records, flag. */
export const INDEX_GRID = 'md:grid md:grid-cols-[6.5rem_minmax(0,2fr)_7rem_minmax(0,1.2fr)_6rem_4rem_5.5rem_0.75rem] md:items-center md:gap-x-3';

/** A failed read's status (400: the server refused the filter; 404: the ONE gone answer). */
export const statusOf = (err: unknown): number | null => {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
};

/** The peek (1d) from the server's `intel_peek`: what to do, two facts, the two latest records, how many more. */
export function peekOf(p: IntelPeek, rel: (iso: string) => string): SubjectPeek {
    const latest = p.latest.slice(0, 2);
    const more = p.records - latest.length;
    return {
        advisory: p.advisory
            ? { instruction: p.advisory.instruction ?? 'An advisory stands on this subject.', signed: `Advisory · ${SEVERITY_WORD[p.advisory.severity]}`, tone: SEVERITY_TONE[p.advisory.severity] }
            : null,
        facts: [
            { label: 'Last seen', value: p.lastAt ? rel(p.lastAt) : 'Never' },
            { label: 'On file', value: plural(p.records, 'record', 'records') },
        ],
        recent: latest.map((r) => {
            const k = recordKindOf(r.kind, 'local');
            return { key: r.id, text: r.summary, icon: k.icon, meta: `${k.word} · ${rel(r.at)}` };
        }),
        more: more > 0 ? `${more.toLocaleString('en-GB')} more in the file` : null,
    };
}

// ── The landing (1b: the org may land Intelligence on the watch board) ───────────────────────────────────────────

export type IntelLanding = 'index' | 'watch';

/**
 * Where the org lands Intelligence: its features record's `intel.defaultView` (written from Admin › Modules'
 * Intelligence card, admin:config:features, through the features allowlist), the watch board, else the Index.
 */
export function landingOf(intelFeature: unknown): IntelLanding {
    return isObj(intelFeature) && intelFeature.defaultView === 'watch' ? 'watch' : 'index';
}
