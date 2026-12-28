// How the changelog page reads its releases. Pure: it imports only from lib/changelog, so the screen only draws what these rules
// decide.
//
//   - A release has a treatment: `compact` before v16 (one-line rows), `whole` for a patch, `headline` for an x.y.0 (16.0.0,
//     a future minor); a version that cannot be read, by its lines. It shapes the timeline and the folds; a LINE reads the
//     same in every release: in Short a lead that opens its body in place, In full or while searching drawn whole.
//   - In Short, a kind with more than KIND_FOLDS_PAST lines shows its first KIND_FIRST_LINES in the order written; the rest stay in
//     the same list, folded. In full, or while a search term is set, nothing folds.
//   - The search: every word, case and accents aside, in the lead, the body, the module's name or the permission's words. A word
//     of one character filters but is not marked (one letter would mark most of the page).
//   - The timeline: its rows (two-line and one-line nodes, the last-read marker, the branch, the era row and the patch fold).

import { compareVersions } from './compareVersions.js';
import { CHANGE_TYPES, PREVIOUS_FROM, type ChangeType, type Release, type ReleaseLine } from './releases.js';

/** A kind with more lines than this folds in Short. */
export const KIND_FOLDS_PAST = 8;
/** ... and shows this many, in the order written. */
export const KIND_FIRST_LINES = 6;
/** The longest search term the page takes. */
export const SEARCH_MAX = 80;
/** The shortest searched word the page marks (a shorter one still filters). */
export const MARK_MIN = 2;

export type Treatment = 'compact' | 'whole' | 'headline';
export type ReadMode = 'short' | 'full';

/** One sentence: a version that cannot be read is whole when every body is one (any other is treated by its number). */
export function oneSentence(body: string): boolean {
    return body.trim().split(/(?<=[.!?])\s+/).length === 1;
}

/** Drawn under Previous releases: every release from PREVIOUS_FROM down (a version that cannot be read is not). */
export function isPrevious(version: string): boolean {
    const c = compareVersions(version, PREVIOUS_FROM);
    return c !== null && c <= 0;
}

/**
 * A release's treatment: compact before v16 (one-line rows, never folded); whole or headline picks the timeline's branching
 * release and the folds. It no longer decides how a v16 line reads: in Short every one is a headline. A patch (x.y.z, z above
 * 0) is whole and an x.y.0 a headline, by its number: since the members' rewrite a body runs to three
 * sentences, so its sentences no longer tell a patch. A version that cannot be read is treated by its lines.
 */
export function releaseTreatment(r: { readonly version: string; readonly lines: readonly Pick<ReleaseLine, 'body'>[] }): Treatment {
    if (isPrevious(r.version)) return 'compact';
    const patch = /^\d+\.\d+\.(\d+)$/.exec(r.version);
    if (patch) return Number(patch[1]) > 0 ? 'whole' : 'headline';
    return r.lines.every((l) => oneSentence(l.body)) ? 'whole' : 'headline';
}

/** How many of a kind's kept lines are drawn, and how many are folded under "N more in Changed". */
export function kindFold(kept: number, o: { readonly mode: ReadMode; readonly searching: boolean; readonly treatment: Treatment }): { first: number; folded: number } {
    if (o.mode === 'full' || o.searching || o.treatment === 'compact' || kept <= KIND_FOLDS_PAST) return { first: kept, folded: 0 };
    return { first: KIND_FIRST_LINES, folded: kept - KIND_FIRST_LINES };
}

/** A line's identity on the page: its key, or (a v15 line has none) its release and place. */
export const lineIdOf = (releaseId: string, line: Pick<ReleaseLine, 'key'>, index: number): string => line.key ?? `${releaseId}#${index}`;

/** The id of What changed for you's place in its release (the timeline's For you row goes there). */
export const forYouIdOf = (releaseId: string): string => `${releaseId}-for-you`;

/** A kind's identity on the page (its fold's state, its list's id). */
export const kindIdOf = (releaseId: string, type: ChangeType): string => `${releaseId}-${type}`;

const DIACRITICS = /[̀-ͯ]/g;
/** Case and accents folded (NFKD), as the search compares. */
export const foldText = (s: string): string => s.normalize('NFKD').replace(DIACRITICS, '').toLowerCase();

/** The term's words, folded; none for an empty term. */
export function searchWords(term: string): string[] {
    return foldText(term.slice(0, SEARCH_MAX)).split(/\s+/).filter((w) => w !== '');
}

/** Every word appears in the lead, the body, the module's name or the permission's words. No words: every line. */
export function lineMatches(line: Pick<ReleaseLine, 'lead' | 'body'>, words: readonly string[], moduleName: string | null, permissionWords: string | null): boolean {
    if (words.length === 0) return true;
    const hay = foldText([line.lead, line.body, moduleName ?? '', permissionWords ?? ''].join(' '));
    return words.every((w) => hay.includes(w));
}

/** A run of a text: its words, whether a searched word, and where it starts (its key on screen). */
export interface TextRun { readonly text: string; readonly hit: boolean; readonly start: number }

/** A text cut into runs, the searched words of MARK_MIN characters or more marked (case and accents aside). None: one run. */
export function markRuns(text: string, words: readonly string[]): TextRun[] {
    const marked = words.filter((w) => w.length >= MARK_MIN);
    if (marked.length === 0 || text === '') return [{ text, hit: false, start: 0 }];
    // Fold char by char, keeping where each folded char came from, so a match maps back onto the words as written.
    let folded = '';
    const from: number[] = [];
    for (let i = 0; i < text.length; i++) {
        const f = foldText(text[i]);
        for (let j = 0; j < f.length; j++) { folded += f[j]; from.push(i); }
    }
    const hit = new Array<boolean>(text.length).fill(false);
    for (const w of marked) {
        let at = folded.indexOf(w);
        while (at !== -1) {
            for (let k = at; k < at + w.length; k++) hit[from[k]] = true;
            at = folded.indexOf(w, at + 1);
        }
    }
    const runs: TextRun[] = [];
    let start = 0;
    for (let i = 1; i <= text.length; i++) {
        if (i === text.length || hit[i] !== hit[start]) {
            runs.push({ text: text.slice(start, i), hit: hit[start], start });
            start = i;
        }
    }
    return runs;
}

/**
 * The release holding What changed for you: the briefing's line's `.0`, else the newest of that line (16.0 gives 16.0.10), else the Current release; null for an
 * empty list.
 */
export function whatChangedHome(releases: readonly Pick<Release, 'version'>[], briefingLine: string): string | null {
    const want = `${briefingLine}.0`;
    return (releases.find((r) => r.version === want) ?? releases.find((r) => r.version.startsWith(`${briefingLine}.`)) ?? releases[0])?.version ?? null;
}

/** The release whose node carries the branch: the newest headline release (16.1.0, not its patches), or null. */
export function branchRelease(releases: readonly Release[]): string | null {
    return releases.find((r) => releaseTreatment(r) === 'headline')?.version ?? null;
}

/** A release as the timeline counts it. */
export interface RailRelease {
    readonly id: string;
    readonly version: string;
    readonly title: string;
    readonly date: string | null;
    readonly yanked: boolean;
    readonly total: number;
    readonly kept: number;
}

export interface RailKind { readonly type: ChangeType; readonly kept: number }

export interface RailBranch {
    /** The For you row: its count, `failed` after a read that failed (no count), or null when the block is not drawn here. */
    readonly forYou: number | 'failed' | null;
    readonly kinds: readonly RailKind[];
}

export interface RailNode {
    readonly kind: 'node';
    readonly id: string;
    readonly version: string;
    readonly title: string;
    readonly date: string | null;
    /** two: the newest three and every v16 x.y.0; one: the rest. */
    readonly form: 'two' | 'one';
    readonly current: boolean;
    readonly yanked: boolean;
    readonly isNew: boolean;
    readonly total: number;
    readonly kept: number;
    readonly branch: RailBranch | null;
}

export type RailRow =
    | RailNode
    | { readonly kind: 'marker'; readonly version: string }
    | { readonly kind: 'era' }
    | { readonly kind: 'fold'; readonly id: string; readonly nodes: readonly RailNode[] };

export interface TimelineInput {
    /** Newest first, as RELEASES. */
    readonly releases: readonly RailRelease[];
    /** The version the page's divider sits above (lastReadRelease), or null. */
    readonly dividerAbove: string | null;
    /** The version last read, or null. */
    readonly lastRead: string | null;
    /** The release that branches, and the kinds the filter keeps in it. */
    readonly branch: { readonly version: string; readonly kinds: readonly RailKind[] } | null;
    /** The release holding What changed for you, and its row's count; null while the block is not drawn. */
    readonly forYou: { readonly version: string; readonly count: number | 'failed' } | null;
}

const minorOf = (version: string): string => version.split('.').slice(0, 2).join('.');
const patchOf = (version: string): number => Number(version.split('.')[2] ?? '0');

/** The timeline's rows, top to bottom. */
export function timelineNodes(input: TimelineInput): RailRow[] {
    const { releases, dividerAbove, lastRead, branch, forYou } = input;
    const rows: RailRow[] = [];
    const newer = (v: string) => lastRead !== null && dividerAbove !== null && (compareVersions(v, lastRead) ?? 0) > 0;
    const nodeOf = (r: RailRelease, i: number): RailNode => {
        const kinds = branch !== null && branch.version === r.version ? branch.kinds.filter((k) => k.kept > 0) : [];
        const you = forYou !== null && forYou.version === r.version ? forYou.count : null;
        return {
            kind: 'node', id: r.id, version: r.version, title: r.title, date: r.date,
            form: i < 3 || (!isPrevious(r.version) && patchOf(r.version) === 0) ? 'two' : 'one',
            current: i === 0, yanked: r.yanked, isNew: newer(r.version), total: r.total, kept: r.kept,
            branch: kinds.length > 0 || you !== null ? { forYou: you, kinds } : null,
        };
    };
    // The patch fold: past three patches besides Current in a minor line, the oldest fold into one row; never the release the
    // marker sits above, nor anything newer, and never a single release (a fold of one saves nothing).
    const folded = new Set<string>();
    const lines = new Map<string, RailRelease[]>();
    releases.forEach((r, i) => {
        if (isPrevious(r.version) || i === 0 || patchOf(r.version) === 0) return;
        const at = lines.get(minorOf(r.version)) ?? [];
        at.push(r);
        lines.set(minorOf(r.version), at);
    });
    for (const patches of lines.values()) {
        if (patches.length <= 3) continue;
        const oldest = patches.slice(3).filter((r) => dividerAbove === null || (compareVersions(r.version, dividerAbove) ?? 1) < 0);
        if (oldest.length >= 2) oldest.forEach((r) => folded.add(r.version));
    }
    let era = false;
    let fold: RailNode[] | null = null;
    const closeFold = () => {
        if (fold !== null && fold.length > 0) rows.push({ kind: 'fold', id: `fold-${fold[0].version}`, nodes: fold });
        fold = null;
    };
    releases.forEach((r, i) => {
        // The era row first: a marker above the first release before v16 sits under "Previous releases", as the page's divider
        // sits inside the Previous releases panel.
        if (!era && isPrevious(r.version)) { closeFold(); era = true; rows.push({ kind: 'era' }); }
        if (r.version === dividerAbove) { closeFold(); rows.push({ kind: 'marker', version: lastRead ?? r.version }); }
        const node = nodeOf(r, i);
        if (folded.has(r.version)) { (fold ??= []).push(node); return; }
        closeFold();
        rows.push(node);
    });
    closeFold();
    return rows;
}

/** The kinds of a list of lines in Keep a Changelog's order, each with its lines in the order written. */
export function kindsOf<T extends Pick<ReleaseLine, 'type'>>(lines: readonly T[]): { type: ChangeType; lines: T[] }[] {
    return CHANGE_TYPES.map((type) => ({ type, lines: lines.filter((l) => l.type === type) })).filter((k) => k.lines.length > 0);
}

/** "12 changes" / "1 change". */
export const changesWords = (n: number): string => (n === 1 ? '1 change' : `${n.toLocaleString('en-GB')} changes`);
