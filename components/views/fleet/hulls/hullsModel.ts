import type { FleetBerthView, FleetHull, FleetReadinessRow } from '../../../../types';
import { CAPABILITY_GROUPS, CAPABILITY_WORDS, type CapabilityGroup } from '../../../../lib/fleet/capability';
import { HULL_SIZES, SIZE_WORDS, type HullSize } from '../../../../lib/fleet/sizes';
import { FLEET_MAKER_RE, FLEET_STATE_KEYS, type FleetGroupBy, type FleetListQuery, type FleetStateKey } from '../../../../lib/addressable';
import { hullTitle } from '../fleetModel';
import { berthLabel } from '../fleetReads';
import { CAPABILITY_ICON, listedHulls, rowState, type BerthLabels, type RowState } from '../fleetList/listModel';
import { failuresOf, rowState as readinessWord } from '../readiness/readinessModel';

/**
 * Hulls, the one list (All hulls, Readiness and Maintenance folded together), as rules without a screen. Pure, so
 * each rule is tested alone.
 *
 *   The rows      every hull the viewer's list carries (never a private hull, not even its owner's), each with the
 *                 states it is in. "Now" judges them by the register (clear = shared, flyable, not lent, not booked
 *                 right now: FLYABLE NOW's rule); a window (the next three hours, an operation, a picked time)
 *                 judges them by the readiness read (the three tests), so a row's word and the Overview's dial
 *                 agree. The filters search, capability, berth, maker, size, and the state quick row (one state, or
 *                 several: any of them). Each facet counts what it would leave with the other filters on, so a
 *                 count on a pill is the rows it shows across every page. The order worst first for fleet staff
 *                 (clear first once a window is picked: what can go leads), the oldest mark first when only repair
 *                 states are asked for, A to Z for everyone else; then grouped (capability by default, berth,
 *                 owner, command group, or nothing). The pages with a handful of groups each page carries a few
 *                 rows of every group (page 1 shows each group's head and its worst rows); with many, the list is
 *                 cut group after group. A group that runs on heads its next page again ("continued") and says how
 *                 many more follow. Private a private hull is never a row. Under Capability or Command group it is
 *                 a withheld line in its group (while no filter is on: a count cannot be filtered); never per berth
 *                 or owner, which would place it or name its owner. The list's foot carries the total.
 */

/** The quick row's states, in order: the six that are always offered. Others show while they are the one set. */
export const QUICK_STATES: readonly FleetStateKey[] = ['clear', 'needs_work', 'in_repair', 'booked', 'lent'];

export const STATE_WORDS: Readonly<Record<FleetStateKey, string>> = Object.freeze({
    clear: 'Clear', needs_work: 'Needs work', in_repair: 'In repair', destroyed: 'Destroyed', cover_lapsed: 'Cover lapsed',
    booked: 'Booked', lent: 'Lent', in_storage: 'In storage', crew_short: 'Crew short',
});

/** "Needs work or in repair" for a set of states. */
export function stateValueWords(value: string): string {
    const parts = value.split(',').filter((p): p is FleetStateKey => (FLEET_STATE_KEYS as readonly string[]).includes(p));
    return parts.map((p, i) => (i === 0 ? STATE_WORDS[p] : STATE_WORDS[p].toLowerCase())).join(' or ');
}

export interface HullItem {
    hull: FleetHull;
    /** Every state the hull is in (the quick row's keys). */
    states: ReadonlySet<FleetStateKey>;
    /** The state chip's word (lib/statusVocabulary.ts). */
    chip: string;
    /** Clear for the window; null when the bookings could not be read (Now only). */
    clear: boolean | null;
    /** Worst first: destroyed, in repair, needs work, cover lapsed, lent, booked, in storage, then clear. */
    rank: number;
    place: RowState['place'];
    /** The readiness row (a window): what is missing, who answers, the clash. Null on Now. */
    readiness: FleetReadinessRow | null;
}

const lapsed = (h: FleetHull, todayIso: string): boolean => !h.coverLti && !!h.coverUntil && h.coverUntil.slice(0, 10) < todayIso;

const RANK: Readonly<Record<FleetStateKey, number>> = Object.freeze({ destroyed: 0, in_repair: 1, needs_work: 2, cover_lapsed: 3, lent: 4, booked: 5, in_storage: 6, crew_short: 7, clear: 8 });

/** One rank for Now and a window alike: the worst state the hull is in (cover lapsed third on both). */
const rankOf = (states: ReadonlySet<FleetStateKey>): number => Math.min(RANK.clear, ...[...states].map((s) => RANK[s]));

/**
 * `inBerth`: the rows sit under their own berth's head (Group by Berth), so the place column does not repeat it; it says
 * only what is happening to the hull (lent out, booked now), or that it is stored. `now` false: the register is the answer
 * the page came back to (rowState).
 */
export interface ItemOpts { inBerth?: boolean; now?: boolean }

/** Now: the register's rows, judged by the register's rule (clear now = FLYABLE NOW's). */
export function itemsNow(rows: readonly FleetHull[], booked: ReadonlySet<number> | null, berths: BerthLabels, todayIso: string, opts: ItemOpts = {}): HullItem[] {
    return listedHulls(rows).map((hull) => {
        const st = rowState(hull, booked, berths, opts);
        const states = new Set<FleetStateKey>();
        if (st.clear) states.add('clear');
        if (hull.condition !== 'flyable') states.add(hull.condition);
        if (lapsed(hull, todayIso)) states.add('cover_lapsed');
        if (booked?.has(hull.id)) states.add('booked');
        if (hull.lentOut) states.add('lent');
        if (hull.inStorage) states.add('in_storage');
        return { hull, states, chip: st.chip, clear: st.clear, rank: rankOf(states), place: st.place, readiness: null };
    });
}

/** A window: the readiness read's rows (shared hulls only), judged by its three tests. */
export function itemsInWindow(rows: readonly FleetReadinessRow[], berths: BerthLabels, opts: ItemOpts = {}): HullItem[] {
    return rows.filter((r) => !r.hull.archived && (r.hull.orgOwned || r.hull.claimLevel !== 'private')).map((r) => {
        const failures = failuresOf(r);
        const states = new Set<FleetStateKey>(failures);
        if (r.clear) states.add('clear');
        const place: RowState['place'] = opts.inBerth ? { text: r.hull.berthId === null && r.hull.inStorage ? 'Stored' : '', tone: 'faint' } : berthPlace(r.hull, berths);
        return { hull: r.hull, states, chip: readinessWord(r), clear: r.clear, rank: rankOf(states), place, readiness: r };
    });
}

/** The berth a hull is at, as the place column says it (no event outranks it in a window: the sentence says that). */
export function berthPlace(h: FleetHull, berths: BerthLabels): RowState['place'] {
    if (h.berthId === null) return { text: h.inStorage ? 'Somewhere else · stored' : 'Somewhere else', tone: 'faint' };
    if (berths === 'loading') return { text: '', tone: 'faint', loading: true };
    if (berths === null) return { text: 'Berth not loaded', tone: 'faint' };
    return { text: berths.get(h.berthId) ?? 'A berth', tone: 'ink' };
}

// ── filters ──────────────────────────────────────────────────────────────────────────────────────────────

export type FilterKey = 'q' | 'state' | 'cap' | 'berth' | 'maker' | 'size' | 'group';

/** The command groups each hull is placed in (a hull in none is absent). */
export type Membership = ReadonlyMap<number, ReadonlySet<number>>;

export function commandMembership(command: readonly CommandGroupRef[]): Map<number, Set<number>> {
    const m = new Map<number, Set<number>>();
    for (const g of command) for (const id of g.hullIds) m.set(id, (m.get(id) ?? new Set<number>()).add(g.id));
    return m;
}

const has = (h: FleetHull, term: string) => [h.name, h.ship?.name, h.ship?.manufacturer, h.orgOwned ? 'org' : h.owner?.name].some((v) => (v ?? '').toLowerCase().includes(term));

/**
 * Whether an item passes every filter in `q` except `skip` (a facet's own count leaves itself out). A command group
 * filter with the groups unread (`membership` null) passes nothing: the page says it could not read them.
 */
export function passes(item: HullItem, q: FleetListQuery, skip?: FilterKey, membership?: Membership | null): boolean {
    const h = item.hull;
    if (skip !== 'group' && q.group) {
        if (!membership) return false;
        const its = membership.get(h.id);
        if (q.group === 'none' ? (its?.size ?? 0) > 0 : !its?.has(Number(q.group))) return false;
    }
    if (skip !== 'q' && q.q && q.q.trim() && !has(h, q.q.trim().toLowerCase())) return false;
    if (skip !== 'cap' && q.cap && h.capability !== q.cap) return false;
    if (skip !== 'berth' && q.berth && (q.berth === 'none' ? h.berthId !== null : String(h.berthId) !== q.berth)) return false;
    if (skip !== 'maker' && q.maker && h.ship?.manufacturer !== q.maker) return false;
    if (skip !== 'size' && q.size && h.size !== q.size) return false;
    if (skip !== 'state' && q.state) {
        const want = q.state.split(',') as FleetStateKey[];
        if (!want.some((s) => item.states.has(s))) return false;
    }
    return true;
}

/** Any filter on (the window and the grouping are views, not filters). A unit is one (the read narrows to it). */
export const filtering = (q: FleetListQuery): boolean => !!((q.q && q.q.trim()) || q.state || q.cap || q.berth || q.maker || q.size || q.group || q.unit);

/** The filters cleared, the window and the grouping kept. */
export const clearFilters = (q: FleetListQuery): FleetListQuery => {
    const { by, ready, op, at, hours } = q;
    return Object.fromEntries(Object.entries({ by, ready, op, at, hours }).filter(([, v]) => v !== undefined)) as FleetListQuery;
};

export interface Counted<V> { value: V; label: string; count: number }

const keepCount = (n: number, set: boolean) => n > 0 || set;

/** How many rows each value of a facet would leave, the other filters on; a value with none is left out unless set. */
export function facetCounts(items: readonly HullItem[], q: FleetListQuery, berths: readonly FleetBerthView[] | null, command: readonly CommandGroupRef[] | null = null, membership: Membership | null = null): {
    cap: Counted<CapabilityGroup>[]; berth: Counted<string>[]; maker: Counted<string>[]; size: Counted<HullSize>[]; capAny: number; berthAny: number; makerAny: number; sizeAny: number;
    /** Null while the command groups are unread: the facet is not drawn. */
    group: Counted<string>[] | null; groupAny: number;
} {
    const tally = (skip: FilterKey, key: (h: FleetHull) => string | null) => {
        const m = new Map<string, number>();
        let any = 0;
        for (const it of items) {
            if (!passes(it, q, skip, membership)) continue;
            any += 1;
            const k = key(it.hull);
            if (k !== null) m.set(k, (m.get(k) ?? 0) + 1);
        }
        return { m, any };
    };
    const cap = tally('cap', (h) => h.capability);
    const berth = tally('berth', (h) => (h.berthId === null ? 'none' : String(h.berthId)));
    const maker = tally('maker', (h) => h.ship?.manufacturer ?? null);
    const size = tally('size', (h) => h.size);
    // A hull placed in two groups counts in each (as the list grouped by them shows it in each).
    const group = { m: new Map<string, number>(), any: 0 };
    if (command && membership) {
        for (const it of items) {
            if (!passes(it, q, 'group', membership)) continue;
            group.any += 1;
            const its = membership.get(it.hull.id);
            if (!its || its.size === 0) group.m.set('none', (group.m.get('none') ?? 0) + 1);
            else for (const g of its) group.m.set(String(g), (group.m.get(String(g)) ?? 0) + 1);
        }
    }
    const groupRows: Counted<string>[] | null = command && membership
        ? [
            ...command.filter((g) => keepCount(group.m.get(String(g.id)) ?? 0, q.group === String(g.id))).map((g) => ({ value: String(g.id), label: g.label, count: group.m.get(String(g.id)) ?? 0 })),
            ...(keepCount(group.m.get('none') ?? 0, q.group === 'none') ? [{ value: 'none', label: 'Not in a group', count: group.m.get('none') ?? 0 }] : []),
        ]
        : null;
    const keep = <V extends string>(v: V, n: number, set: string | undefined) => n > 0 || set === v;
    const berthRows: Counted<string>[] = (berths ?? []).filter((b) => keep(String(b.id), berth.m.get(String(b.id)) ?? 0, q.berth))
        .map((b) => ({ value: String(b.id), label: berthLabel(b), count: berth.m.get(String(b.id)) ?? 0 }));
    // A berth the berths read does not carry (or none read): its hulls are still counted, never guessed a name.
    if (keep('none', berth.m.get('none') ?? 0, q.berth)) berthRows.push({ value: 'none', label: 'Somewhere else', count: berth.m.get('none') ?? 0 });
    return {
        cap: CAPABILITY_GROUPS.filter((c) => keep(c, cap.m.get(c) ?? 0, q.cap)).map((c) => ({ value: c, label: CAPABILITY_WORDS[c], count: cap.m.get(c) ?? 0 })),
        berth: berthRows,
        maker: [...maker.m.entries()].filter(([v]) => FLEET_MAKER_RE.test(v)).sort((a, b) => a[0].localeCompare(b[0])).map(([v, n]) => ({ value: v, label: v, count: n })),
        size: HULL_SIZES.filter((s) => keep(s, size.m.get(s) ?? 0, q.size)).map((s) => ({ value: s, label: SIZE_WORDS[s], count: size.m.get(s) ?? 0 })),
        capAny: cap.any, berthAny: berth.any, makerAny: maker.any, sizeAny: size.any,
        group: groupRows, groupAny: group.any,
    };
}

/**
 * The quick row: Any, then the six states always offered, then the state the address set when it is another one
 * (Destroyed, Cover lapsed, In storage, or several at once), so what is set is always on screen. Counts are the rows
 * each leaves with the other filters on. While who is booked right now could not be read (a row's `clear` is null),
 * Clear and Booked carry no count (never a 0 for "could not tell").
 */
export function quickOptions(items: readonly HullItem[], q: FleetListQuery, membership: Membership | null = null): Array<{ key: string; label: string; count: number | null }> {
    const base = items.filter((it) => passes(it, q, 'state', membership));
    const unknown = items.some((it) => it.clear === null);
    const n = (want: readonly FleetStateKey[]) => (unknown && want.some((s) => s === 'clear' || s === 'booked') ? null : base.filter((it) => want.some((s) => it.states.has(s))).length);
    const out: Array<{ key: string; label: string; count: number | null }> = [{ key: 'any', label: 'Any', count: base.length }, ...QUICK_STATES.map((s) => ({ key: s, label: STATE_WORDS[s], count: n([s]) }))];
    if (q.state && !out.some((o) => o.key === q.state)) out.push({ key: q.state, label: stateValueWords(q.state), count: n(q.state.split(',') as FleetStateKey[]) });
    return out;
}

/** The state filter asks who is clear or booked right now, which is not known while the bookings are unread. */
export const asksBookings = (q: FleetListQuery): boolean => !!q.state && q.state.split(',').some((s) => s === 'clear' || s === 'booked');

/** The repair states: a list filtered to only these reads like the old Maintenance (oldest mark first, its age, Mark flyable). */
const REPAIR_STATES: readonly string[] = ['needs_work', 'in_repair', 'destroyed'];
export const repairOnly = (q: FleetListQuery): boolean => !!q.state && q.state.split(',').every((s) => REPAIR_STATES.includes(s));

// ── order, groups and pages ──────────────────────────────────────────────────────────────────────────────

/**
 * The order: `worst` (fleet staff, Now) worst first; `clear` (fleet staff, a window) the clear hulls first, the ones
 * that can go, then the rest worst first; `az` (everyone else) A to Z.
 */
export type HullOrder = 'worst' | 'clear' | 'az';

export function sortItems(items: readonly HullItem[], order: HullOrder | boolean): HullItem[] {
    const o: HullOrder = order === true ? 'worst' : order === false ? 'az' : order;
    const key = (it: HullItem) => (o === 'az' ? 0 : o === 'clear' && it.clear ? -1 : it.rank);
    return [...items].sort((a, b) => key(a) - key(b) || hullTitle(a.hull).localeCompare(hullTitle(b.hull)) || a.hull.id - b.hull.id);
}

/** Repair order: the one marked longest ago first (the old Maintenance's), a hull with no date last. */
export function sortByMark(items: readonly HullItem[], marks: ReadonlyMap<number, { at: string }>): HullItem[] {
    const at = (it: HullItem) => { const m = marks.get(it.hull.id); return m ? Date.parse(m.at) : Number.POSITIVE_INFINITY; };
    return [...items].sort((a, b) => at(a) - at(b) || a.rank - b.rank || hullTitle(a.hull).localeCompare(hullTitle(b.hull)) || a.hull.id - b.hull.id);
}

export interface HullGroup {
    key: string;
    label: string;
    icon: string;
    items: HullItem[];
    /** Private hulls counted in this group (Capability and Command group only, and only while no filter is on). */
    withheld: number;
}

/** A command group as the list groups by it: its name under its parents, its kind's icon, its visible hulls. */
export interface CommandGroupRef {
    id: number;
    label: string;
    icon: string;
    hullIds: readonly number[];
    withheld: number;
}

const TYPE_ICON: Readonly<Record<string, string>> = {
    Division: 'fa-shield-halved', Squadron: 'fa-jet-fighter', Wing: 'fa-feather-pointed', Taskforce: 'fa-crosshairs', Flight: 'fa-plane',
};

/** The command groups in the chain's own order (each parent before its children, siblings by their order), named under their parents. */
export function commandRefs(rows: ReadonlyArray<{ id: number; name: string; type: string; parentId: number | null; sortOrder: number; hulls: ReadonlyArray<{ hull: { id: number } }>; withheld: number }>): CommandGroupRef[] {
    const ids = new Set(rows.map((g) => g.id));
    const kids = new Map<number | null, typeof rows[number][]>();
    for (const g of rows) {
        const pid = g.parentId !== null && ids.has(g.parentId) ? g.parentId : null;
        kids.set(pid, [...(kids.get(pid) ?? []), g]);
    }
    for (const list of kids.values()) list.sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
    const out: CommandGroupRef[] = [];
    const seen = new Set<number>();
    const walk = (pid: number | null, path: string[]) => {
        for (const g of kids.get(pid) ?? []) {
            if (seen.has(g.id)) continue;
            seen.add(g.id);
            out.push({ id: g.id, label: [...path, g.name].join(' › '), icon: TYPE_ICON[g.type] ?? 'fa-sitemap', hullIds: g.hulls.map((x) => x.hull.id), withheld: g.withheld });
            walk(g.id, [...path, g.name]);
        }
    };
    walk(null, []);
    return out;
}

/**
 * The groups, each with its rows in the list's order. `none` is one group with no head. A private hull counts only per
 * capability or command group (the server's own count of placements), and only while no filter is on (never per berth
 * or owner). Command group: a hull placed in two groups is a row in each; one in none is "Not in a group", counted
 * from the same rows, so its head and its rows agree.
 */
export function groupItems(items: readonly HullItem[], by: FleetGroupBy, ctx: {
    berths: readonly FleetBerthView[] | null;
    privateByCapability: Partial<Record<CapabilityGroup, number>> | null;
    filtered: boolean;
    command?: readonly CommandGroupRef[] | null;
}): HullGroup[] {
    if (by === 'none') return [{ key: 'all', label: 'Hulls', icon: 'fa-list', items: [...items], withheld: 0 }];
    if (by === 'command') {
        const placed = new Set<number>();
        const out: HullGroup[] = [];
        for (const g of ctx.command ?? []) {
            const want = new Set(g.hullIds);
            const its = items.filter((it) => want.has(it.hull.id));
            for (const id of g.hullIds) placed.add(id);
            const withheld = ctx.filtered ? 0 : g.withheld;
            if (its.length + withheld > 0) out.push({ key: `g-${g.id}`, label: g.label, icon: g.icon, items: its, withheld });
        }
        const loose = items.filter((it) => !placed.has(it.hull.id));
        if (loose.length > 0) out.push({ key: 'g-none', label: 'Not in a group', icon: 'fa-folder-open', items: loose, withheld: 0 });
        return out;
    }
    if (by === 'capability') {
        return CAPABILITY_GROUPS.map((c) => ({
            key: c, label: CAPABILITY_WORDS[c], icon: CAPABILITY_ICON[c], items: items.filter((it) => it.hull.capability === c),
            withheld: ctx.filtered || !ctx.privateByCapability ? 0 : ctx.privateByCapability[c] ?? 0,
        })).filter((g) => g.items.length + g.withheld > 0);
    }
    if (by === 'berth') {
        const out: HullGroup[] = [];
        const known = new Set<number>();
        for (const b of ctx.berths ?? []) {
            known.add(b.id);
            const its = items.filter((it) => it.hull.berthId === b.id);
            if (its.length > 0) out.push({ key: `b-${b.id}`, label: berthLabel(b), icon: b.storageOnly ? 'fa-box-archive' : 'fa-warehouse', items: its, withheld: 0 });
        }
        const unknown = items.filter((it) => it.hull.berthId !== null && !known.has(it.hull.berthId));
        if (unknown.length > 0) out.push({ key: 'b-unknown', label: ctx.berths ? 'Another berth' : 'Berth not loaded', icon: 'fa-warehouse', items: unknown, withheld: 0 });
        const nowhere = items.filter((it) => it.hull.berthId === null);
        if (nowhere.length > 0) out.push({ key: 'b-none', label: 'Somewhere else', icon: 'fa-location-dot', items: nowhere, withheld: 0 });
        return out;
    }
    const owners = new Map<string, HullGroup>();
    for (const it of items) {
        const key = it.hull.orgOwned ? 'org' : `u-${it.hull.ownerId ?? 0}`;
        const g = owners.get(key) ?? { key, label: it.hull.orgOwned ? 'Owned by the org' : it.hull.owner?.name ?? 'A member', icon: it.hull.orgOwned ? 'fa-building-flag' : 'fa-user', items: [], withheld: 0 };
        g.items.push(it);
        owners.set(key, g);
    }
    return [...owners.values()].sort((a, b) => Number(b.key === 'org') - Number(a.key === 'org') || a.label.localeCompare(b.label));
}

/** One page's piece of a group: its rows here, whether it began on an earlier page, and how many follow on later ones. */
export interface PageSegment {
    group: HullGroup;
    items: HullItem[];
    continued: boolean;
    more: number;
    /** The group ends on this page: its withheld line is drawn here. */
    ends: boolean;
}

/**
 * Whether the pages share their rows across the groups: with a handful of groups (each would get two rows or more on a
 * page) every page carries a few rows of each, so page 1 shows every group's head and its worst rows. With many groups
 * (owners, a long chain of command) the list is cut group after group, so one group's rows stay together.
 */
export const sharesPages = (groups: readonly HullGroup[], size: number): boolean => {
    const live = groups.filter((g) => g.items.length > 0).length;
    return live > 1 && live * 2 <= Math.max(1, Math.floor(size));
};

/**
 * The pages, as the screen draws them: each page a list of group pieces in the groups' order, each piece with its rows
 * in the group's own order. Shared pages deal the rows one per group in turn until the page is full; a group that runs
 * out leaves its room to the others. A group with no rows (only private hulls) sits on page 1 when the pages are
 * shared, else on the page where the group before it ends.
 */
export function pagePlan(groups: readonly HullGroup[], size: number): PageSegment[][] {
    const per = Math.max(1, Math.floor(size));
    const total = groups.reduce((n, g) => n + g.items.length, 0);
    const lastPage = Math.max(1, Math.ceil(total / per));
    const out: PageSegment[][] = Array.from({ length: lastPage }, () => []);
    const rowless = (g: HullGroup): PageSegment => ({ group: g, items: [], continued: false, more: 0, ends: true });
    const piece = (g: HullGroup, prior: number, n: number): PageSegment =>
        ({ group: g, items: g.items.slice(prior, prior + n), continued: prior > 0, more: g.items.length - prior - n, ends: prior + n === g.items.length });

    if (sharesPages(groups, per)) {
        const taken = new Map<HullGroup, number>();
        for (let p = 0; p < lastPage; p++) {
            const here = new Map<HullGroup, number>();
            let room = per;
            while (room > 0) {
                let moved = false;
                for (const g of groups) {
                    if (room === 0) break;
                    if ((taken.get(g) ?? 0) + (here.get(g) ?? 0) >= g.items.length) continue;
                    here.set(g, (here.get(g) ?? 0) + 1);
                    room -= 1;
                    moved = true;
                }
                if (!moved) break;
            }
            for (const g of groups) {
                if (g.items.length === 0) { if (p === 0) out[p].push(rowless(g)); continue; }
                const n = here.get(g) ?? 0;
                if (n === 0) continue;
                const prior = taken.get(g) ?? 0;
                out[p].push(piece(g, prior, n));
                taken.set(g, prior + n);
            }
        }
        return out;
    }

    let pos = 0;
    for (const g of groups) {
        if (g.items.length === 0) {
            // Only private hulls: on the page holding the slot it would sit at, the last page for a slot past the end.
            out[Math.min(lastPage - 1, Math.floor(pos / per))].push(rowless(g));
            continue;
        }
        let prior = 0;
        while (prior < g.items.length) {
            const p = Math.floor((pos + prior) / per);
            const n = Math.min(g.items.length - prior, (p + 1) * per - (pos + prior));
            out[p].push(piece(g, prior, n));
            prior += n;
        }
        pos += g.items.length;
    }
    return out;
}

/** A page of the list as the screen draws it (pagePlan's page, or nothing past the last). */
export function pageSegments(groups: readonly HullGroup[], page: number, size: number): PageSegment[] {
    return pagePlan(groups, size)[Math.max(1, page) - 1] ?? [];
}

/** The rows in the order the pages hold them, page after page: the Pager counts and cuts this. */
export const flatten = (groups: readonly HullGroup[], size: number): HullItem[] =>
    pagePlan(groups, size).flatMap((segs) => segs.flatMap((s) => s.items));
