import type { FleetBookingView, FleetHull } from '../../../../types';
import type { WeekBlockState } from '../../../shared/ui';
import { CAPABILITY_GROUPS, CAPABILITY_WORDS, type CapabilityGroup } from '../../../../lib/fleet/capability';
import { VISIBILITY_NAMES } from '../../../../lib/fleet/claim';
import type { FleetListQuery } from '../../../../lib/addressable';
import { conditionWord, hullTitle, isOpenRequest, isoDay, opName } from '../fleetModel';

/**
 * The bookings calendar's arithmetic and words. Pure.
 *
 * The grid shows the reader's own week (Monday to Sunday, local midnights); the server's calendar reads seven UTC days
 * from a date. When the reader's week does not start on a UTC midnight, the week straddles two of those reads, so both
 * are made and merged (no booking at either end of the week is ever missing from the grid).
 */
const DAY_MS = 86_400_000;

/** How far the week can step either way: both reads of the last week (its second starts 7 days on) stay inside the calendar read's year. */
export const WEEK_LIMIT = 51;

/** Local midnight of the Monday of the week `offset` weeks from the one holding `nowMs`. */
export function weekStartOf(nowMs: number, offset = 0): Date {
    const d = new Date(nowMs);
    d.setHours(0, 0, 0, 0);
    const back = (d.getDay() + 6) % 7; // Monday = 0
    d.setDate(d.getDate() - back + offset * 7);
    return d;
}

/** The `from` dates (UTC, YYYY-MM-DD) of the calendar reads that together cover the local week. */
export function calendarFroms(weekStart: Date): string[] {
    const startMs = weekStart.getTime();
    const first = isoDay(startMs);
    if (Date.parse(`${first}T00:00:00Z`) === startMs) return [first];
    return [first, isoDay(Date.parse(`${first}T00:00:00Z`) + 7 * DAY_MS)];
}

/** Which day (0–6) of the shown week today is, or null when today is another week. */
export function todayIndexOf(weekStart: Date, nowMs: number): number | null {
    // Calendar days, not 24-hour steps: a daylight-saving change makes one day 23 or 25 hours.
    for (let k = 0; k < 7; k++) {
        const s = new Date(weekStart); s.setDate(s.getDate() + k);
        const e = new Date(weekStart); e.setDate(e.getDate() + k + 1);
        if (nowMs >= s.getTime() && nowMs < e.getTime()) return k;
    }
    return null;
}

/** Two reads' bookings as one list, each booking once. */
export function mergeBookings(...lists: ReadonlyArray<readonly FleetBookingView[]>): FleetBookingView[] {
    const seen = new Map<string, FleetBookingView>();
    for (const list of lists) for (const b of list) if (!seen.has(b.id)) seen.set(b.id, b);
    return [...seen.values()];
}

export interface BlockModel {
    key: string;
    row: string;
    startsAt: string;
    endsAt: string;
    /** What the block says: the operation's name (the time and the state ride in `words`, the border and the dialog). */
    label: string;
    /** What a screen reader hears for it: "RUSTED CROWN, 20:00". */
    words: string;
    state: WeekBlockState;
    /** The booking it draws (null for a loan: its hold is the loan's, never a booking opened here). */
    booking: FleetBookingView | null;
    live: boolean;
}

/**
 * A booking drawn across the whole days it touches (1h fills the day: a three-hour op is one readable block, never a
 * sliver), from the local midnight of its start to the local midnight after its end. The block's words carry the time.
 */
export function dayCover(startsAt: string, endsAt: string): { startsAt: string; endsAt: string } {
    const s = new Date(startsAt); s.setHours(0, 0, 0, 0);
    const e = new Date(Date.parse(endsAt) - 1); e.setHours(0, 0, 0, 0); e.setDate(e.getDate() + 1);
    return { startsAt: s.toISOString(), endsAt: e.toISOString() };
}

/** What each booking draws as, in words that say it without colour. `clock` gives its start as "20:00". A request past its answer-by is off the grid. */
export function bookingBlock(b: FleetBookingView, nowMs: number, clock: (iso: string) => string = () => ''): BlockModel | null {
    if (b.userShipId === null) return null;
    if (b.state !== 'held' && !isOpenRequest(b, nowMs)) return null; // declined, lapsed, cancelled, released: off the grid
    // A loan's hold reads "On loan", never its borrower; it opens nothing here (the loan is tended on the hull's record
    // and Maintenance › Loans, and its hold is never cancelled by id).
    if (b.holderKind === 'loan') {
        return { key: b.id, row: String(b.userShipId), ...dayCover(b.startsAt, b.endsAt), label: 'On loan', words: 'On loan', state: 'loan', booking: null, live: false };
    }
    const reserved = b.holderKind === 'owner_reserved';
    const live = b.state === 'held' && !reserved && Date.parse(b.startsAt) <= nowMs && Date.parse(b.endsAt) > nowMs;
    return {
        key: b.id,
        row: String(b.userShipId),
        ...dayCover(b.startsAt, b.endsAt),
        label: reserved ? 'Owner reserved' : opName(b),
        words: [reserved ? 'Owner reserved' : opName(b), clock(b.startsAt)].filter(Boolean).join(', '),
        state: reserved ? 'reserved' : b.state === 'requested' ? 'requested' : 'held',
        booking: b,
        live,
    };
}

/**
 * The grid's blocks: every open booking and request that touches the shown week, and the loans. A loan's hold draws
 * "On loan" across its days; a lent hull still out after its hold ended draws "Overdue" to the week's end, and one out
 * on a carried loan with no hold in the week "On loan" across it. The calendar is read in two
 * seven-day pieces when the reader's week straddles UTC midnights, so the reads can hold next week's bookings too: those
 * are never this week's blocks (nor its states, its counts or its order).
 */
export function weekBlocks(hulls: readonly FleetHull[], bookings: readonly FleetBookingView[], weekStart: Date, nowMs: number, clock?: (iso: string) => string): BlockModel[] {
    const byId = new Map(hulls.map((h) => [h.id, h] as const));
    const end = new Date(weekStart); end.setDate(end.getDate() + 7);
    const startMs = weekStart.getTime();
    const endMs = end.getTime();
    const out: BlockModel[] = [];
    const loanRows = new Set<number>();
    for (const b of bookings) {
        const m = bookingBlock(b, nowMs, clock);
        const hull = byId.get(b.userShipId as number);
        if (!m || !hull) continue;
        // Overdue: the hold ended and the hull is still out, so from the hold's end to the week's end it is drawn overdue
        // (its own block beside the hold's days, which stay "On loan"), never like a current loan. A past week after the due
        // date is drawn overdue too: the hull was out and late across it.
        if (m.state === 'loan' && hull.lentOut && Date.parse(b.endsAt) <= nowMs && Date.parse(m.endsAt) < endMs) {
            const from = new Date(Math.max(Date.parse(m.endsAt), startMs)).toISOString();
            out.push({ ...m, key: `${m.key}-overdue`, startsAt: from, endsAt: end.toISOString(), label: 'Overdue', words: 'On loan and overdue' });
            loanRows.add(hull.id);
        }
        if (Date.parse(m.endsAt) <= startMs || Date.parse(m.startsAt) >= endMs) continue;
        if (m.state === 'loan') loanRows.add(hull.id);
        out.push(m);
    }
    for (const h of hulls) {
        if (!h.lentOut || loanRows.has(h.id)) continue;
        out.push({ key: `lent-${h.id}`, row: String(h.id), startsAt: weekStart.toISOString(), endsAt: end.toISOString(), label: 'On loan', words: 'On loan', state: 'loan', booking: null, live: false });
    }
    return out;
}

/** "Carrack · pledged" · "Apollo · org-owned". */
export function rowSub(h: FleetHull): string {
    const model = h.ship?.name ?? 'Model not in the catalogue';
    if (h.orgOwned) return `${model} · org-owned`;
    const rung = VISIBILITY_NAMES[h.claimLevel].toLowerCase();
    return `${model} · ${rung}`;
}

/** The row's word: a hull that needs work is still bookable, and says so; one in storage or on loan too. */
export function rowTag(h: FleetHull): string | null {
    const words = [h.condition !== 'flyable' ? conditionWord(h.condition) : null, h.lentOut ? 'On loan' : null, h.inStorage ? 'In storage' : null].filter(Boolean);
    return words.length ? words.join(' · ') : null;
}

/** The rows in the order a planner reads them: hulls with something this week first (soonest), then the rest by name. */
export function rowOrder(hulls: readonly FleetHull[], blocks: readonly BlockModel[]): FleetHull[] {
    const first = new Map<number, number>();
    for (const b of blocks) {
        const id = Number(b.row);
        const t = Date.parse(b.startsAt);
        if (!first.has(id) || t < (first.get(id) as number)) first.set(id, t);
    }
    return [...hulls].sort((a, b) => {
        const fa = first.get(a.id);
        const fb = first.get(b.id);
        if (fa !== undefined && fb !== undefined && fa !== fb) return fa - fb;
        if ((fa === undefined) !== (fb === undefined)) return fa === undefined ? 1 : -1;
        return hullTitle(a).localeCompare(hullTitle(b)) || a.id - b.id;
    });
}

export function waitingRequests(bookings: readonly FleetBookingView[], nowMs: number): FleetBookingView[] {
    return bookings
        .filter((b) => isOpenRequest(b, nowMs))
        .sort((a, b) => Number(b.mineToAnswer) - Number(a.mineToAnswer)
            || Date.parse(a.requestedUntil ?? a.startsAt) - Date.parse(b.requestedUntil ?? b.startsAt));
}

/** Who may end a booking from this page (mirrors fleetBookings.mayEndBooking; the dispatcher also wants fleet:manage_own). */
export function mayEnd(b: FleetBookingView, meId: number | null, has: (perm: string) => boolean): boolean {
    if (!has('fleet:manage_own')) return false;
    if (has('fleet:manage')) return true;
    return meId !== null && b.createdBy === meId;
}

// ── The filter bar over the week ───────────────────────────────────────────────────────

/**
 * The state row over the grid, in the Hulls list's order (every hull first, as Hulls' "Any"). The page opens on the
 * hulls with something in the shown week (a booking, a request, an owner's reservation or a loan); "All hulls" draws
 * the rest too, so a free day can be booked on any of them. The row rides the address as `has=` (the default unwritten).
 */
export const BOOKING_STATE_KEYS = ['all', 'week', 'requested', 'held', 'reserved', 'out'] as const;
export type BookingStateKey = typeof BOOKING_STATE_KEYS[number];
export const BOOKING_STATE_WORDS: Readonly<Record<BookingStateKey, string>> = Object.freeze({
    all: 'All hulls', week: 'This week', requested: 'Requested', held: 'Booked', reserved: 'Owner reserved', out: 'On loan',
});
export const DEFAULT_BOOKING_STATE: BookingStateKey = 'week';

export interface BookingFilters {
    q: string;
    cap: CapabilityGroup | null;
    /** A berth id, or 'none' for Unassigned. */
    berth: string | null;
    state: BookingStateKey;
}
export const NO_BOOKING_FILTERS: BookingFilters = Object.freeze({ q: '', cap: null, berth: null, state: DEFAULT_BOOKING_STATE });

/** The filters from the address (Bookings' keys only; anything else was dropped by the parser). */
export function bookingFiltersOf(q: FleetListQuery | undefined): BookingFilters {
    if (!q) return NO_BOOKING_FILTERS;
    return { q: q.q ?? '', cap: q.cap ?? null, berth: q.berth ?? null, state: q.has ?? DEFAULT_BOOKING_STATE };
}

/** The filters as the address writes them: the defaults (no words, any, Busy this week) are never written. */
export function bookingQueryOf(f: BookingFilters): FleetListQuery {
    const out: FleetListQuery = {};
    if (f.q) out.q = f.q;
    if (f.cap) out.cap = f.cap;
    if (f.berth) out.berth = f.berth;
    const s = f.state;
    if (s !== 'week') out.has = s;
    return out;
}

/** What each hull has in the shown week, by the blocks the grid draws for it. */
export function weekStates(blocks: readonly BlockModel[]): Map<number, Set<WeekBlockState>> {
    const m = new Map<number, Set<WeekBlockState>>();
    for (const b of blocks) {
        const id = Number(b.row);
        m.set(id, (m.get(id) ?? new Set<WeekBlockState>()).add(b.state));
    }
    return m;
}

type Skip = 'q' | 'cap' | 'berth' | 'state';
const finds = (h: FleetHull, term: string) => [h.name, h.ship?.name, h.ship?.manufacturer, h.owner?.name].some((v) => (v ?? '').toLowerCase().includes(term));

/** Whether a hull passes every filter but `skip` (a facet's own counts leave itself out). */
export function bookingPasses(h: FleetHull, f: BookingFilters, states: ReadonlyMap<number, ReadonlySet<WeekBlockState>>, skip?: Skip): boolean {
    const term = f.q.trim().toLowerCase();
    if (skip !== 'q' && term && !finds(h, term)) return false;
    if (skip !== 'cap' && f.cap && h.capability !== f.cap) return false;
    if (skip !== 'berth' && f.berth && (f.berth === 'none' ? h.berthId !== null : String(h.berthId) !== f.berth)) return false;
    if (skip !== 'state' && !inState(states.get(h.id), f.state)) return false;
    return true;
}

function inState(s: ReadonlySet<WeekBlockState> | undefined, key: BookingStateKey): boolean {
    if (key === 'all') return true;
    if (key === 'week') return !!s && s.size > 0;
    // `has=out` (the address keeps its key) is a hull on loan this week: its loan's blocks.
    if (key === 'out') return !!s && (s.has('loan') || s.has('out'));
    return !!s && s.has(key);
}

/** The bar's counts: each state, capability and berth by the hulls it would leave with the other filters on. */
export function bookingCounts(hulls: readonly FleetHull[], f: BookingFilters, states: ReadonlyMap<number, ReadonlySet<WeekBlockState>>, berths: ReadonlyMap<number, string> | null): {
    state: Array<{ key: BookingStateKey; label: string; count: number }>;
    cap: Array<{ value: CapabilityGroup; label: string; count: number }>; capAny: number;
    /** Null while the berths are unread: the facet is not drawn. */
    berth: Array<{ value: string; label: string; count: number }> | null; berthAny: number;
} {
    const forState = hulls.filter((h) => bookingPasses(h, f, states, 'state'));
    const forCap = hulls.filter((h) => bookingPasses(h, f, states, 'cap'));
    const forBerth = hulls.filter((h) => bookingPasses(h, f, states, 'berth'));
    const capN = (c: CapabilityGroup) => forCap.filter((h) => h.capability === c).length;
    const berthN = (v: string) => forBerth.filter((h) => (v === 'none' ? h.berthId === null : String(h.berthId) === v)).length;
    return {
        state: BOOKING_STATE_KEYS.map((k) => ({ key: k, label: BOOKING_STATE_WORDS[k], count: forState.filter((h) => inState(states.get(h.id), k)).length })),
        cap: CAPABILITY_GROUPS.filter((c) => capN(c) > 0 || f.cap === c).map((c) => ({ value: c, label: CAPABILITY_WORDS[c], count: capN(c) })),
        capAny: forCap.length,
        berth: berths ? [
            ...[...berths.entries()].filter(([id]) => berthN(String(id)) > 0 || f.berth === String(id)).map(([id, label]) => ({ value: String(id), label, count: berthN(String(id)) })),
            ...(berthN('none') > 0 || f.berth === 'none' ? [{ value: 'none', label: 'Unassigned', count: berthN('none') }] : []),
        ] : null,
        berthAny: forBerth.length,
    };
}
