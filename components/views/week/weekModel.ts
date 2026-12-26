import { weekGrid } from '../../../lib/dutyWatch';
import { parseAddress } from '../../../lib/addressable';
import { decodeWeek } from '../../../lib/memberProfile';
import type { ViewGateContext } from '../../../lib/viewGates';
import {
    WEEK_KINDS, WEEK_OWED_VERB_ELSE,
    type WeekGroup, type WeekKind, type WeekOwed, type WeekRow, type WeekScope, type WeekState,
} from '../../../lib/week/kinds';
import type { WeekDayState } from '../../../types';
import { recordLinkOpens, type PeopleFacts } from '../search/recordOpens';

// =============================================================================
// The days are the member's zone's, Monday to Sunday on its wall clock (lib/dutyWatch.ts weekGrid, the Cover's own, so a day the
// clocks change is 23 or 25 hours). Tight is derived here and told to no one (Mine only); the owed tag is matched here by the
// record a link names; a cell is filled, empty or Not known, and empty only when every kind the viewer reads answered whole.
// =============================================================================

/** Two of the viewer's own rows under this far apart (or overlapping) are Tight. */
export const WEEK_TIGHT_MS = 30 * 60_000;
/**
 * The kinds that take the member's time, the only ones Tight compares: an operation, an event, a watch, an Academy run, an
 * interview. A shift is the duty state they are in (a watch inside it is no clash); a booking, a loan, an edge, an era, an
 * onboarding review and a contract act are dates, not appointments.
 */
export const WEEK_TIGHT_KINDS: readonly WeekKind[] = Object.freeze(['operation', 'event', 'watch', 'run', 'interview']);
/** A row with one of these status words is not happening, so it is never Tight. */
const NOT_HAPPENING: readonly string[] = Object.freeze(['Cancelled', 'Void']);

/** One day of the week shown, in the member's zone: its calendar day and its instants [startsMs, endsMs). */
export interface WeekDayInfo {
    /** 'YYYY-MM-DD' on the zone's calendar. */
    day: string;
    /** 0 Monday to 6 Sunday. */
    index: number;
    startsMs: number;
    endsMs: number;
}

/** The seven days of the week an answer names (its `from` is Monday 00:00 on its zone's clock), or null when Intl cannot read it. */
export function weekDaysOf(from: string, zone: string): WeekDayInfo[] | null {
    const at = Date.parse(from);
    if (!Number.isFinite(at)) return null;
    const grid = weekGrid(at, zone, 0);
    if (!grid || grid.startsAt !== at) return null;
    return grid.days.map((d, index) => ({ day: d.day, index, startsMs: d.startsAt, endsMs: d.endsAt }));
}

/** A row's instants: a span's start and end, a point row's instant twice. Null for a row whose times cannot be read. */
export function rowSpanOf(row: Pick<WeekRow, 'at' | 'endsAt'>): { startMs: number; endMs: number } | null {
    const startMs = Date.parse(row.at);
    if (!Number.isFinite(startMs)) return null;
    if (row.endsAt === null) return { startMs, endMs: startMs };
    const endMs = Date.parse(row.endsAt);
    return Number.isFinite(endMs) && endMs >= startMs ? { startMs, endMs } : { startMs, endMs: startMs };
}

/** A row touches a day when a span overlaps it or a point row's instant is inside it (the server's own rule for the week). */
export function rowTouchesDay(row: Pick<WeekRow, 'at' | 'endsAt'>, day: Pick<WeekDayInfo, 'startsMs' | 'endsMs'>): boolean {
    const span = rowSpanOf(row);
    if (!span) return false;
    if (span.endMs === span.startMs) return span.startMs >= day.startsMs && span.startMs < day.endsMs;
    return span.startMs < day.endsMs && span.endMs > day.startsMs;
}

const KIND_ORDER = new Map<WeekKind, number>(WEEK_KINDS.map((k, i) => [k, i]));
/** The page's order for rows: by start, then the kinds' order, then id (stable across reads). */
export function compareRows(a: WeekRow, b: WeekRow): number {
    const sa = rowSpanOf(a)?.startMs ?? Number.POSITIVE_INFINITY;
    const sb = rowSpanOf(b)?.startMs ?? Number.POSITIVE_INFINITY;
    if (sa !== sb) return sa - sb;
    const ka = KIND_ORDER.get(a.kind) ?? 99;
    const kb = KIND_ORDER.get(b.kind) ?? 99;
    if (ka !== kb) return ka - kb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The day's rows by time. `continued`: a span that began before the day (drawn "until Thu 20:00"). */
export function rowsOfDay(rows: readonly WeekRow[], day: WeekDayInfo): Array<{ row: WeekRow; continued: boolean }> {
    return rows
        .filter((r) => rowTouchesDay(r, day))
        .sort(compareRows)
        .map((row) => ({ row, continued: (rowSpanOf(row)?.startMs ?? day.startsMs) < day.startsMs }));
}

/** The index of the day holding `nowMs`, or -1 when this is not the week now is in. */
export const todayIndexOf = (days: readonly WeekDayInfo[], nowMs: number): number =>
    days.findIndex((d) => nowMs >= d.startsMs && nowMs < d.endsMs);

/** The day the page opens on: the address's day when it is in the week shown; else today in this week; else Monday. */
export function chosenDayIndexOf(days: readonly WeekDayInfo[], addressDay: string | null, nowMs: number): number {
    if (addressDay !== null) {
        const i = days.findIndex((d) => d.day === addressDay);
        if (i >= 0) return i;
    }
    const today = todayIndexOf(days, nowMs);
    return today >= 0 ? today : 0;
}

/** The key Tight and the owed match name a row by. */
export const rowKeyOf = (row: Pick<WeekRow, 'kind' | 'id'>): string => `${row.kind}:${row.id}`;

/**
 * Tight: two of the viewer's own rows (`mine`) of the kinds that take their time overlap or sit under 30 minutes apart.
 * Mine only: in My unit and The org nothing is Tight, and it is told to no one (derived here, never sent).
 */
export function tightKeysOf(rows: readonly WeekRow[], scope: WeekScope): Set<string> {
    const out = new Set<string>();
    if (scope !== 'mine') return out;
    const own = rows
        .filter((r) => r.mine && WEEK_TIGHT_KINDS.includes(r.kind) && !(r.status !== undefined && NOT_HAPPENING.includes(r.status)))
        .map((row) => ({ row, span: rowSpanOf(row) }))
        .filter((x): x is { row: WeekRow; span: { startMs: number; endMs: number } } => x.span !== null)
        .sort((a, b) => a.span.startMs - b.span.startMs || compareRows(a.row, b.row));
    for (let i = 0; i < own.length; i++) {
        for (let j = i + 1; j < own.length; j++) {
            const a = own[i];
            const b = own[j];
            // Sorted by start: once b starts 30 minutes or more after a ends, no later row is near a either.
            if (b.span.startMs - a.span.endMs >= WEEK_TIGHT_MS) break;
            out.add(rowKeyOf(a.row));
            out.add(rowKeyOf(b.row));
        }
    }
    return out;
}

/**
 * The record a link names, as the owed match keys it: an addressable record (`operation:<id>`, `hull:<id>`, `member:<id>`) or
 * a Government record (`government:bill:<id>`); null for a page with no record (the cover, the era page, the roster).
 */
export function weekRecordKeyOf(link: string): string | null {
    if (!link.startsWith('?')) return null;
    const address = parseAddress(link);
    if (address.entity) return `${address.entity.kind}:${address.entity.id}`;
    if (address.view === 'government' && address.govRecord) return `government:${address.govRecord.kind}:${address.govRecord.id}`;
    return null;
}

/**
 * The owed verbs by record: the server's `owed` rows keyed by the record their link names. A record owed twice keeps the
 * specific verb (Answer, Vote) over "Needs you". Null (unread or past its cap) is an empty map: no row is tagged, and
 * nothing says "nothing owed".
 */
export function owedVerbsOf(owed: readonly WeekOwed[] | null | undefined): Map<string, string> {
    const out = new Map<string, string>();
    for (const o of owed ?? []) {
        const key = weekRecordKeyOf(o.link);
        if (key === null) continue;
        const held = out.get(key);
        if (held === undefined || (held === WEEK_OWED_VERB_ELSE && o.verb !== WEEK_OWED_VERB_ELSE)) out.set(key, o.verb);
    }
    return out;
}

/** The owed verb a row carries, or null: matched by the record its link names, never by its words. */
export function owedVerbOf(row: Pick<WeekRow, 'link'>, verbs: ReadonlyMap<string, string>): string | null {
    const key = weekRecordKeyOf(row.link);
    return key === null ? null : verbs.get(key) ?? null;
}

/** The row's tag: the owed verb in the accent, else Tight, else the module's own status word; or none. */
export type WeekTag = { kind: 'owed'; word: string } | { kind: 'tight'; word: 'Tight' } | { kind: 'status'; word: string };
export function rowTagOf(row: WeekRow, verbs: ReadonlyMap<string, string>, tight: ReadonlySet<string>): WeekTag | null {
    const verb = owedVerbOf(row, verbs);
    if (verb !== null) return { kind: 'owed', word: verb };
    if (tight.has(rowKeyOf(row))) return { kind: 'tight', word: 'Tight' };
    return row.status !== undefined && row.status !== '' ? { kind: 'status', word: row.status } : null;
}

/** Where each kind the viewer reads stands: its answered state, or `pending` while its call is out. */
export type WeekKindStanding = WeekState | 'pending';

/**
 * A day cell of the strip (COMMITMENTS): `filled` in the hue of its first row's module when the day holds a row; `empty` only
 * when it holds none and every kind answered `server`; `unknown` ("Not known", hatched) when it holds none and any kind is
 * `partial` or `failed`; `pending` while a kind's call is still out and none failed.
 */
export type WeekCellState = 'filled' | 'empty' | 'unknown' | 'pending';
export interface WeekCell {
    day: string;
    index: number;
    state: WeekCellState;
    /** The kind of the day's first row (its module's hue), when filled. */
    kind: WeekKind | null;
}

/**
 * The weakest standing across the kinds: failed over pending over partial over server. A kind still out outranks a partial
 * one, so no floor count and no hatched cell is drawn while any call is out (absent while a kind is out).
 */
export function weekReadStandingOf(standings: Iterable<WeekKindStanding>): 'whole' | 'pending' | 'partial' | 'failed' {
    let pending = false;
    let partial = false;
    for (const s of standings) {
        if (s === 'failed') return 'failed';
        if (s === 'partial') partial = true;
        if (s === 'pending') pending = true;
    }
    return pending ? 'pending' : partial ? 'partial' : 'whole';
}

/** The strip's seven cells, from the rows drawn and the kinds' standings alone (weekNoOracle: the same rows, the same cells). */
export function cellsOf(days: readonly WeekDayInfo[], rows: readonly WeekRow[], standings: Iterable<WeekKindStanding>): WeekCell[] {
    const standing = weekReadStandingOf(standings);
    return days.map((d) => {
        const first = rowsOfDay(rows, d)[0];
        if (first) return { day: d.day, index: d.index, state: 'filled', kind: first.row.kind };
        const state: WeekCellState = standing === 'failed' || standing === 'partial' ? 'unknown' : standing === 'pending' ? 'pending' : 'empty';
        return { day: d.day, index: d.index, state, kind: null };
    });
}

/**
 * The chosen day's count, honest about the read: null while any kind failed or is still out (the heading alone); a floor
 * while any kind is partial ("At least 12 things").
 */
export function dayCountOf(dayRows: number, standings: Iterable<WeekKindStanding>): { n: number; floor: boolean } | null {
    const standing = weekReadStandingOf(standings);
    if (standing === 'failed' || standing === 'pending') return null;
    return { n: dayRows, floor: standing === 'partial' };
}

/** The count in words: "4 things touch you" (Mine), "4 things for Vanguard" (My unit), "12 things" (The org); "At least" as a floor. */
export function dayCountWords(count: { n: number; floor: boolean }, scope: WeekScope, unitName: string | null): string {
    const things = count.n === 1 ? '1 thing' : `${count.n} things`;
    const lead = count.floor ? `At least ${things}` : things.charAt(0).toUpperCase() + things.slice(1);
    // The verb agrees with the number drawn, floor or not ("At least 1 thing touches you").
    if (scope === 'mine') return `${lead} ${count.n === 1 ? 'touches' : 'touch'} you`;
    if (scope === 'unit' && unitName) return `${lead} for ${unitName}`;
    return lead;
}

/**
 * The YOU SAID FREE track (Mine only): the member's declared week, Monday first (1 usually, 2 sometimes), or null when it was
 * not read, not asked or nothing is declared (the track is then absent, never seven empty bars).
 */
export function freeTrackOf(freeDays: number | null | undefined): WeekDayState[] | null {
    if (typeof freeDays !== 'number' || freeDays === 0) return null;
    const days = decodeWeek(freeDays);
    return days.some((d) => d !== 0) ? days : null;
}

/**
 * The scopes this viewer is offered: Mine and The org for every member; My unit only with a unit and the roster
 * (`user:view:roster`, the unit feed's own gate). The server refuses My unit to anyone else in words.
 */
export function weekScopesOffered(unitId: number | null | undefined, holdsRoster: boolean): WeekScope[] {
    const hasUnit = typeof unitId === 'number' && Number.isSafeInteger(unitId) && unitId > 0;
    return hasUnit && holdsRoster ? ['mine', 'unit', 'org'] : ['mine', 'org'];
}

/**
 * The standings the drawn rows answer to: with the Kinds facet on one kind, that kind's alone; else every kind the viewer
 * reads, and a failed call whose kinds could not be named counts as failed (the read is not whole, so no count, no "Nothing
 * on").
 */
export function drawnStandingsOf(
    standings: ReadonlyMap<WeekKind, WeekKindStanding>, unnamedFailure: boolean, facet: WeekKind | null,
): WeekKindStanding[] {
    if (facet !== null && standings.has(facet)) return [standings.get(facet) as WeekKindStanding];
    const out = [...standings.values()];
    if (unnamedFailure) out.push('failed');
    return out;
}

/** The groups' rows, filtered to the kinds the facet keeps (null keeps every kind). */
export function rowsOfGroups(groups: readonly WeekGroup[], kinds: ReadonlySet<WeekKind> | null): WeekRow[] {
    return groups.filter((g) => kinds === null || kinds.has(g.kind)).flatMap((g) => g.rows);
}

/**
 * A row is one link only where it opens: Search's rule, imported (a view shut to this viewer, or a person off the
 * directory, is text, never a link to a refusal).
 */
export const weekRowOpens = (row: Pick<WeekRow, 'link'>, gate: ViewGateContext, people: PeopleFacts): boolean =>
    recordLinkOpens(row.link, gate, people);
