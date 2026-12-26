/**
 * The Structure pages' pure rules. No React, no context: the tree and ladder orders, the moves the keyboard and the
 * drag both make (one order, one call), the "what reads this" panel's grouping (generated from the server's
 * readers, never authored here), the blocked delete's words (the count and the way out, before the click), the
 * position bar's consequence words, and a refusal's words as the server gave them.
 */
import type { PositionRequirementsPreview, StructurePositionRow, StructureRankRow, StructureReads, StructureUnitRow } from '../../../../../types';
import type { PositionRequirement } from '../../../../../lib/structure/requirements';

// ── Words ──────────────────────────────────────────────────────────────────────────────────────────────

/** An indent inside a native <option> (which keeps no padding): depth is drawn with em spaces. */
export const EM_SPACE = String.fromCharCode(0x2003);

/** Grouped digits: "1,847". */
export const grouped = (n: number): string => n.toLocaleString('en-GB');

/** "1 member" / "3 members". */
export const plural = (n: number, one: string, many: string): string => `${grouped(n)} ${n === 1 ? one : many}`;

/** "a, b and c". */
export function andList(items: readonly string[]): string {
    if (items.length <= 1) return items[0] ?? '';
    return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** "1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "102nd". */
export function ordinal(n: number): string {
    const tens = n % 100;
    if (tens >= 11 && tens <= 13) return `${grouped(n)}th`;
    const suffix = n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th';
    return `${grouped(n)}${suffix}`;
}

/** The ladder's mono seniority number: "01", "12", "105". */
export const seniorityLabel = (place: number): string => String(place).padStart(2, '0');

const capitalise = (s: string): string => (s ? `${s.charAt(0).toUpperCase()}${s.slice(1)}` : s);

// ── A refusal, as the server worded it ─────────────────────────────────────────────────────────────────

/** The machine code a refusal carries (409 STALE_LIST, UNIT_IN_USE …), when it carries one. */
export function codeOf(err: unknown): string | undefined {
    const code = (err as { code?: unknown } | null)?.code;
    return typeof code === 'string' ? code : undefined;
}

/**
 * The words to put on the page for a write that was refused or failed: the server's own message (it is written for the
 * person reading — the counts and the way out), without the "(ref: …)" tail the client adds for support, or the
 * fallback when there is none.
 */
export function refusalWords(err: unknown, fallback: string): string {
    const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
    const words = message.replace(/\s*\(ref: [^)]*\)\s*$/, '').trim();
    return words || fallback;
}

// ── Units: the tree ────────────────────────────────────────────────────────────────────────────

/** Sibling order: the stored order, then the name, then the id (every legacy unit sat at 0). */
export const compareUnits = (a: StructureUnitRow, b: StructureUnitRow): number =>
    (a.sortOrder - b.sortOrder) || a.name.localeCompare(b.name) || (a.id - b.id);

/** Each unit's children, in order. A unit whose parent is not in the list is a root (nothing goes missing). */
export function childrenOf(units: readonly StructureUnitRow[]): Map<number | null, StructureUnitRow[]> {
    const ids = new Set(units.map((u) => u.id));
    const out = new Map<number | null, StructureUnitRow[]>();
    for (const u of units) {
        const parent = u.parentUnitId !== null && ids.has(u.parentUnitId) && u.parentUnitId !== u.id ? u.parentUnitId : null;
        const list = out.get(parent);
        if (list) list.push(u); else out.set(parent, [u]);
    }
    for (const list of out.values()) list.sort(compareUnits);
    return out;
}

/** Where a unit sits: its parent as the tree reads it (null = the top), consistent with `childrenOf`. */
export function treeParentOf(units: readonly StructureUnitRow[], unit: StructureUnitRow): number | null {
    return unit.parentUnitId !== null && unit.parentUnitId !== unit.id && units.some((u) => u.id === unit.parentUnitId) ? unit.parentUnitId : null;
}

export interface UnitTreeRow {
    unit: StructureUnitRow;
    depth: number;
    hasChildren: boolean;
}

/**
 * The tree as rows, depth first. `collapsed` hides a unit's children; `query` (case-insensitive) keeps the units whose
 * name holds it and the units above them, with every branch open. A unit reached twice (a loop the data should never
 * hold) is drawn once, so the tree always ends.
 */
export function unitTreeRows(units: readonly StructureUnitRow[], opts: { collapsed?: ReadonlySet<number>; query?: string } = {}): UnitTreeRow[] {
    const kids = childrenOf(units);
    const q = (opts.query ?? '').trim().toLowerCase();
    const keep = new Set<number>();
    if (q) {
        const parentOf = new Map(units.map((u) => [u.id, treeParentOf(units, u)]));
        for (const u of units) {
            if (!u.name.toLowerCase().includes(q)) continue;
            let at: number | null = u.id;
            const seen = new Set<number>();
            while (at !== null && !seen.has(at)) {
                seen.add(at);
                keep.add(at);
                at = parentOf.get(at) ?? null;
            }
        }
    }
    const rows: UnitTreeRow[] = [];
    const visited = new Set<number>();
    const walk = (parent: number | null, depth: number) => {
        for (const u of kids.get(parent) ?? []) {
            if (visited.has(u.id)) continue;
            visited.add(u.id);
            if (q && !keep.has(u.id)) continue;
            const hasChildren = (kids.get(u.id) ?? []).length > 0;
            rows.push({ unit: u, depth, hasChildren });
            if (q || !opts.collapsed?.has(u.id)) walk(u.id, depth + 1);
        }
    };
    walk(null, 0);
    return rows;
}

/** A unit's siblings in order (itself included) and the parent they share: the set one reorder sends. */
export function siblingSet(units: readonly StructureUnitRow[], unitId: number): { parentId: number | null; ids: number[] } {
    const unit = units.find((u) => u.id === unitId);
    if (!unit) return { parentId: null, ids: [] };
    const parentId = treeParentOf(units, unit);
    return { parentId, ids: (childrenOf(units).get(parentId) ?? []).map((u) => u.id) };
}

/** The unit's descendants (never itself): where it may not be moved under. */
export function descendantsOf(units: readonly StructureUnitRow[], unitId: number): Set<number> {
    const kids = childrenOf(units);
    const out = new Set<number>();
    const stack = [...(kids.get(unitId) ?? [])];
    while (stack.length > 0) {
        const u = stack.pop() as StructureUnitRow;
        if (out.has(u.id) || u.id === unitId) continue;
        out.add(u.id);
        stack.push(...(kids.get(u.id) ?? []));
    }
    return out;
}

/** The units a unit may be moved under: every unit but itself and the ones below it, in tree order with their depth. */
export function moveUnderOptions(units: readonly StructureUnitRow[], unitId: number): UnitTreeRow[] {
    const below = descendantsOf(units, unitId);
    return unitTreeRows(units).filter((r) => r.unit.id !== unitId && !below.has(r.unit.id));
}

/** The order for a new last child of `parentId`: ten past the last sibling. */
export function nextSortOrder(units: readonly StructureUnitRow[], parentId: number | null, except?: number): number {
    const siblings = (childrenOf(units).get(parentId) ?? []).filter((u) => u.id !== except);
    return siblings.reduce((max, u) => Math.max(max, u.sortOrder), 0) + 10;
}

// ── One order, one move (the drag and the keyboard make the same move) ─────────────────────────────

/** `list` with `item` moved to `toIndex`; null when it is not there or would not move. */
export function moveTo<T>(list: readonly T[], item: T, toIndex: number): T[] | null {
    const from = list.indexOf(item);
    if (from < 0 || toIndex < 0 || toIndex >= list.length || toIndex === from) return null;
    const next = [...list];
    next.splice(from, 1);
    next.splice(toIndex, 0, item);
    return next;
}

/** One step up (-1) or down (+1). */
export const moveBy = <T,>(list: readonly T[], item: T, step: -1 | 1): T[] | null => moveTo(list, item, list.indexOf(item) + step);

/** A drop on `target`'s upper or lower half: `item` lands just before or after it. */
export function dropAt<T>(list: readonly T[], item: T, target: T, after: boolean): T[] | null {
    if (item === target || !list.includes(item) || !list.includes(target)) return null;
    const without = list.filter((x) => x !== item);
    const at = without.indexOf(target) + (after ? 1 : 0);
    const next = [...without.slice(0, at), item, ...without.slice(at)];
    return next.every((x, i) => x === list[i]) ? null : next;
}

// ── Ranks: the ladder ──────────────────────────────────────────────────────────────────────────

/** Most senior first: the stored order, then the id — the order lib/structure/requirements.ts `ladderOf` reads. */
export const ladderOrder = (ranks: readonly StructureRankRow[]): StructureRankRow[] =>
    [...ranks].sort((a, b) => (a.sortOrder - b.sortOrder) || (a.id - b.id));

// ── What reads one object (the server's readers, grouped for the eye, never written down here) ────

export type ReaderEffect = StructureReads['readers'][number]['effect'];
export type ReaderRow = StructureReads['readers'][number];

const EFFECT_ORDER: Readonly<Record<ReaderEffect, number>> = { blocks: 0, cascade: 1, unlink: 2 };

/**
 * The readers to draw as tiles (something points at the object now, or the count could not be read — never hidden as
 * if nothing did) and the quiet rest (nothing points at it today), blocks first, then what a delete takes, then what
 * it unlinks. `things` is how many readers point at it today.
 */
export function readerGroups(reads: StructureReads): { shown: ReaderRow[]; quiet: ReaderRow[]; things: number } {
    const ordered = reads.readers
        .map((r, i) => ({ r, i }))
        .sort((a, b) => (EFFECT_ORDER[a.r.effect] - EFFECT_ORDER[b.r.effect]) || (a.i - b.i))
        .map((x) => x.r);
    return {
        shown: ordered.filter((r) => r.count !== 0),
        quiet: ordered.filter((r) => r.count === 0),
        things: ordered.filter((r) => r.count !== null && r.count > 0).length,
    };
}

/** A reader's tile title: its words, capitalised ("Member postings"). */
export const readerTitle = (r: ReaderRow): string => capitalise(r.words);

/** What a delete does to a reader, for a `noun` (unit, rank, position). */
export function readerEffectWords(effect: ReaderEffect, noun: string): string {
    if (effect === 'blocks') return 'Blocks a delete while any remain';
    if (effect === 'cascade') return `Deleted with the ${noun}`;
    return `Kept, unlinked if the ${noun} goes`;
}

const readerKey = (r: Pick<ReaderRow, 'table' | 'column'>): string => `${r.table}.${r.column}`;

/** The readers that hold a delete right now, worded for a sentence (generic words for one this file does not know). */
export function blockingPhrases(reads: StructureReads, name: string): string[] {
    const out: string[] = [];
    for (const r of reads.readers) {
        if (r.effect !== 'blocks' || r.count === null || r.count <= 0) continue;
        const n = r.count;
        switch (readerKey(r)) {
            case 'users.unit_id': out.push(`${plural(n, 'member is', 'members are')} posted here`); break;
            case 'units.parent_unit_id': out.push(`${plural(n, 'unit sits', 'units sit')} under it`); break;
            case 'users.rank_id': out.push(`${plural(n, 'member holds', 'members hold')} ${name}`); break;
            case 'personnel_positions.min_rank_id': out.push(`${plural(n, 'position names', 'positions name')} it as the minimum`); break;
            case 'rank_mappings.rank_id': out.push(`${plural(n, 'Discord role maps', 'Discord roles map')} to it`); break;
            case 'government_order_scopes.unit_id': out.push(`${plural(n, 'order in force or in draft names', 'orders in force or in draft name')} it`); break;
            default: out.push(`${grouped(n)} ${r.words} point at it`);
        }
    }
    return out;
}

/** What a blocked unit delete asks for first, one way per kind of blocker, as a sentence ("Move the people first."). */
export function unitDeleteWayOut(reads: StructureReads): string {
    const holds = (table: string, column: string) => reads.readers.some((r) => r.table === table && r.column === column && (r.count ?? 0) > 0);
    const ways: string[] = [];
    if (holds('users', 'unit_id')) ways.push('move the people');
    else if (holds('units', 'parent_unit_id')) ways.push('move them');
    if (holds('government_order_scopes', 'unit_id')) ways.push('revoke or edit the orders that name it');
    return `${capitalise(andList(ways.length > 0 ? ways : ['move them']))} first.`;
}

/** True when a reader whose count could not be read might be holding the delete: the page then cannot say it is free. */
export const blockUnknown = (reads: StructureReads): boolean => reads.readers.some((r) => r.effect === 'blocks' && r.count === null);

/**
 * What a delete takes and what survives, from the readers with something pointing at it ("12 operations and 31
 * operation tasks are kept but unlinked, and the 34 unit posts are deleted.").
 */
export function deleteCascadeSentence(reads: StructureReads): string {
    const counted = (effect: ReaderEffect) => reads.readers
        .filter((r) => r.effect === effect && r.count !== null && r.count > 0)
        .map((r) => `${grouped(r.count as number)} ${r.words}`);
    const kept = counted('unlink');
    const gone = counted('cascade');
    const parts: string[] = [];
    if (kept.length > 0) parts.push(`${andList(kept)} ${kept.length === 1 && /^1 /.test(kept[0]) ? 'is' : 'are'} kept but unlinked`);
    if (gone.length > 0) parts.push(`${andList(gone)} ${gone.length === 1 && /^1 /.test(gone[0]) ? 'is' : 'are'} deleted`);
    if (parts.length === 0) return 'Nothing else points at it.';
    return `${capitalise(parts.join(', and '))}.`;
}

// ── Positions: the bar and what changing it advises ──────────────────────────────

export interface PositionBarDraft {
    unitId: number | null;
    minRankId: number | null;
    requirements: PositionRequirement[];
}

/** A requirement's identity and value: two service times with different days differ. */
export const requirementValueKey = (r: PositionRequirement): string =>
    r.kind === 'certification' ? `certification:${r.certificationId}` : r.kind === 'specialisation' ? `specialisation:${r.specialisationId}` : `tenure_days:${r.days}`;

export function sameRequirements(a: readonly PositionRequirement[], b: readonly PositionRequirement[]): boolean {
    const x = new Set(a.map(requirementValueKey));
    const y = new Set(b.map(requirementValueKey));
    return x.size === y.size && [...x].every((k) => y.has(k));
}

export const barOf = (p: Pick<StructurePositionRow, 'unitId' | 'minRankId' | 'requirements'>): PositionBarDraft =>
    ({ unitId: p.unitId, minRankId: p.minRankId, requirements: [...p.requirements] });

export const barChanged = (a: PositionBarDraft, b: PositionBarDraft): boolean =>
    a.unitId !== b.unitId || a.minRankId !== b.minRankId || !sameRequirements(a.requirements, b.requirements);

export type BarChangeKind = 'raise_rank' | 'lower_rank' | 'add' | 'remove' | 'unit' | 'mixed';

/** What kind of change a new bar is (the consequence card's eyebrow). `place` is a rank's place on the ladder (lower = more senior). */
export function barChangeKind(before: PositionBarDraft, after: PositionBarDraft, place: (rankId: number) => number | undefined): BarChangeKind {
    const rankMoved = before.minRankId !== after.minRankId;
    const unitMoved = before.unitId !== after.unitId;
    const beforeKeys = new Set(before.requirements.map(requirementValueKey));
    const afterKeys = new Set(after.requirements.map(requirementValueKey));
    const added = [...afterKeys].some((k) => !beforeKeys.has(k));
    const removed = [...beforeKeys].some((k) => !afterKeys.has(k));
    const kinds = [rankMoved, unitMoved, added || removed].filter(Boolean).length;
    if (kinds !== 1) return 'mixed';
    if (rankMoved) {
        if (after.minRankId === null) return 'lower_rank';
        if (before.minRankId === null) return 'raise_rank';
        const was = place(before.minRankId);
        const now = place(after.minRankId);
        if (was === undefined || now === undefined) return 'mixed';
        return now < was ? 'raise_rank' : 'lower_rank';
    }
    if (unitMoved) return 'unit';
    if (added && removed) return 'mixed';
    return added ? 'add' : 'remove';
}

export const BAR_CHANGE_TITLE: Readonly<Record<BarChangeKind, string>> = Object.freeze({
    raise_rank: 'Raising the minimum rank',
    lower_rank: 'Lowering the minimum rank',
    add: 'Adding a requirement',
    remove: 'Removing a requirement',
    unit: 'Changing the unit',
    mixed: 'Changing what it asks for',
});

/**
 * Who a new bar leaves below it; and that they keep the position. `rankChange` names the two ranks when the minimum
 * rank is all that moved ("Lieutenant → Captain leaves 4 of 6 holders below the bar.").
 */
export function belowSentence(preview: PositionRequirementsPreview, rankChange: { from: string; to: string } | null): string {
    const { holders } = preview;
    const below = preview.belowAfter.count;
    if (holders === 0) return 'Nobody holds it now.';
    if (below === 0) return holders === 1 ? 'Its holder still meets the bar.' : `All ${grouped(holders)} holders still meet the bar.`;
    const subject = rankChange ? `${rankChange.from} → ${rankChange.to}` : 'The new bar';
    return `${subject} leaves ${grouped(below)} of ${plural(holders, 'holder', 'holders')} below the bar. They keep the position.`;
}

/**
 * How many members the bar would advise as meeting it, against today. With the HR module off nothing lists the
 * position, so the sentence says only what the bar advises.
 */
export function meetingSentence(preview: PositionRequirementsPreview, hrOn: boolean): string {
    const { before, after } = preview.meeting;
    const lead = hrOn ? `People Ops would rank ${plural(after, 'member', 'members')} as meeting it` : `${plural(after, 'member', 'members')} would meet it`;
    if (after < before) return hrOn ? `${lead}, ${grouped(before - after)} below.` : `${lead}, ${grouped(before - after)} fewer than today.`;
    if (after > before) return `${lead}, ${grouped(after - before)} more than today.`;
    return `${lead}, as today.`;
}

/** The filter's counts (2d: All · Listed in HR · Unfilled). `listed` only when the server sends the listings. */
export function positionCounts(rows: readonly StructurePositionRow[], listingsShown: boolean): { all: number; listed: number | null; unfilled: number } {
    return {
        all: rows.length,
        listed: listingsShown ? rows.filter((r) => r.listedInHr === true).length : null,
        unfilled: rows.filter((r) => r.holders === 0).length,
    };
}

/**
 * 7a: a position's vacancies are WANT less its holders, arithmetic on the org's own number. No WANT reads "No
 * cap", never zero; none left reads "Full"; past it reads "Over by one" and is never an error.
 */
export type VacancyTone = 'accent' | 'info' | 'mute' | 'warn';
export function vacancyWords(want: number | null, holders: number): { words: string; tone: VacancyTone } {
    if (want === null) return { words: 'No cap', tone: 'info' };
    const gap = want - holders;
    if (gap > 0) return { words: `${grouped(gap)} open`, tone: 'accent' };
    if (gap === 0) return { words: 'Full', tone: 'mute' };
    return { words: `Over by ${gap === -1 ? 'one' : grouped(-gap)}`, tone: 'warn' };
}

/** The editor's line under its headline (7a). */
export function vacancySentence(want: number | null, holders: number): string {
    if (want === null) return 'No cap set: the org takes as many as it can get, and its listing says so rather than a count.';
    const gap = want - holders;
    if (gap > 0) return `${plural(gap, 'vacancy', 'vacancies')}: the number the org typed, less who holds it.`;
    if (gap === 0) return 'Full. It still shows here: a full position is worth seeing.';
    return `Over by ${gap === -1 ? 'one' : grouped(-gap)}. Nobody is removed and nothing is flagged.`;
}

/** Where a position's vacancies are advertised, in the words the rows and the editor use. */
export const ADVERTISE_WORDS: Readonly<Record<StructurePositionRow['advertise'], string>> = Object.freeze({
    none: 'Not advertised', internal: 'Internally', external: 'Externally', both: 'Both',
});

/** 7a's "where it shows" list for an advertise choice. */
export function advertisedWhere(advertise: StructurePositionRow['advertise']): Array<{ key: string; label: string; on: boolean }> {
    return [
        { key: 'public', label: 'The public Openings page', on: advertise === 'external' || advertise === 'both' },
        { key: 'members', label: 'Openings for members', on: advertise === 'internal' || advertise === 'both' },
        { key: 'table', label: 'This table', on: true },
    ];
}

export type PositionFilter = 'all' | 'listed' | 'unfilled';

export function filterPositions(rows: readonly StructurePositionRow[], filter: PositionFilter): StructurePositionRow[] {
    if (filter === 'listed') return rows.filter((r) => r.listedInHr === true);
    if (filter === 'unfilled') return rows.filter((r) => r.holders === 0);
    return [...rows];
}

/** A requirement in words: the certification's or specialisation's name, or the time in the org. */
export function requirementLabel(r: PositionRequirement, names: { certifications: ReadonlyMap<number, string>; specialisations: ReadonlyMap<number, string> }): string {
    if (r.kind === 'certification') return names.certifications.get(r.certificationId) ?? 'A certification';
    if (r.kind === 'specialisation') return names.specialisations.get(r.specialisationId) ?? 'A specialisation';
    return `${grouped(r.days)} ${r.days === 1 ? 'day' : 'days'} in the org`;
}

/** admin:preview_position_requirements' answer, in its own shape — anything else is "couldn't work it out", never a guess. */
export function landPreview(raw: unknown): PositionRequirementsPreview | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
    const below = r.belowAfter as Record<string, unknown> | undefined;
    const meeting = r.meeting as Record<string, unknown> | undefined;
    if (!count(r.positionId) || !count(r.holders) || !below || !meeting) return null;
    if (!count(below.count) || !count(below.more) || !Array.isArray(below.named)) return null;
    if (!below.named.every((n) => !!n && typeof n === 'object' && count((n as { id?: unknown }).id) && typeof (n as { name?: unknown }).name === 'string')) return null;
    if (!count(meeting.before) || !count(meeting.after)) return null;
    return raw as PositionRequirementsPreview;
}
