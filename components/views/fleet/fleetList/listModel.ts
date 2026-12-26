import type { FleetBerthView, FleetFunnel, FleetHull } from '../../../../types';
import { CAPABILITY_GROUPS, CAPABILITY_WORDS, type CapabilityGroup } from '../../../../lib/fleet/capability';
import { HULL_SIZES, SIZE_WORDS, type HullSize } from '../../../../lib/fleet/sizes';
import { resolveStatus } from '../../../../lib/statusVocabulary';
import { conditionWord, hullTitle } from '../fleetModel';
import { berthLabel } from '../fleetReads';

/**
 * The officer's register as rules, without a screen; which hulls the list carries, what each row's state is, how a
 * reading groups them, and the counts each group states. Pure, so every rule is tested alone.
 *
 * A row's state is the funnel's own rule: CLEAR NOW is shared, flyable, not lent and not booked right now (the read's
 * `bookedNowIds`), so a group's "3 clear now" and FLYABLE NOW can never disagree. With the bookings unread nothing is
 * called clear: the chip says the condition the read did carry.
 *
 * A private hull is never a row. It is counted per capability (and per group, in the command reading) as a withheld
 * line; By berth and By owner carry only the total, because a count there would place it or name its owner.
 */

export type Reading = 'capability' | 'berth' | 'owner' | 'group';

export const READINGS: ReadonlyArray<{ key: Reading; label: string }> = [
    { key: 'capability', label: 'By capability' },
    { key: 'berth', label: 'By berth' },
    { key: 'owner', label: 'By owner' },
    { key: 'group', label: 'By group' },
];

export const isReading = (v: unknown): v is Reading => READINGS.some((r) => r.key === v);

/** One colour (the accent), one glyph per capability: the glyph is a word's picture, never a hue. */
export const CAPABILITY_ICON: Readonly<Record<CapabilityGroup, string>> = {
    medical: 'fa-kit-medical',
    search_recovery: 'fa-magnifying-glass-location',
    transport_salvage: 'fa-truck-ramp-box',
    escort: 'fa-shield-halved',
    industrial: 'fa-industry',
    other: 'fa-shapes',
};

/**
 * The hulls the org's list carries: live ones, and never a private hull even when it is the viewer's own (it is
 * counted with the other private hulls; its owner keeps it in My hangar).
 */
export function listedHulls(rows: readonly FleetHull[]): FleetHull[] {
    return rows.filter((h) => !h.archived && (h.orgOwned || h.claimLevel !== 'private'));
}

/** A hull's status hue: the chip's own (lib/statusVocabulary.ts), so the chip, the tile and the place line agree. */
export type HullTone = 'ok' | 'warn' | 'risk' | 'info' | 'neutral';

export function hullTone(chip: string): HullTone {
    const t = resolveStatus(chip).tone;
    // Accent is the org's colour, never a status; alert is the loudest risk.
    return t === 'alert' ? 'risk' : t === 'accent' ? 'neutral' : t;
}

export type PlaceTone = 'ink' | 'faint' | HullTone;

export interface RowState {
    /** The status chip's word (registered in lib/statusVocabulary.ts). */
    chip: string;
    /**
     * What sits in the place column: the berth, or the fact that outranks it (in the chip's hue). `live`: happening
     * now (a booking held right now), drawn with the kit's live dot. Empty text: nothing to add (By berth's own berth).
     */
    place: { text: string; tone: PlaceTone; loading?: boolean; live?: boolean };
    /** Clear now (shared, flyable, not lent, not booked now); null when the bookings could not be read. */
    clear: boolean | null;
    /** Worst first: destroyed, in repair, needs work, lent, booked, then clear. */
    rank: number;
}

export type BerthLabels = Map<number, string> | null | 'loading';

/**
 * `inBerth`: the row sits under its own berth's head (By berth), so the place column does not repeat it: it says only
 * what is happening to the hull (lent out, booked now), or that it is stored. `now` false: the bookings are as they were
 * when last read, so nothing is said to be happening now (the chip keeps the state, the place column its berth).
 */
export function rowState(h: FleetHull, booked: ReadonlySet<number> | null, berths: BerthLabels, opts: { inBerth?: boolean; now?: boolean } = {}): RowState {
    const sound = h.condition === 'flyable';
    const bookedNow = booked ? booked.has(h.id) : false;
    const clear = booked === null ? null : sound && !h.lentOut && !bookedNow;
    const chip = !sound ? conditionWord(h.condition) : h.lentOut ? 'Lent' : bookedNow ? 'Booked' : clear ? 'Clear' : 'Flyable';
    const rank = h.condition === 'destroyed' ? 0 : h.condition === 'in_repair' ? 1 : h.condition === 'needs_work' ? 2 : h.lentOut ? 3 : bookedNow ? 4 : 5;
    let place: RowState['place'];
    if (h.lentOut) place = { text: 'Lent out', tone: hullTone('Lent') };
    else if (bookedNow && opts.now !== false) place = { text: 'Booked now', tone: hullTone('Booked'), live: true };
    else if (opts.inBerth) place = { text: h.berthId === null && h.inStorage ? 'Stored' : '', tone: 'faint' };
    else if (h.berthId === null) place = { text: h.inStorage ? 'Somewhere else · stored' : 'Somewhere else', tone: 'faint' };
    else if (berths === 'loading') place = { text: '', tone: 'faint', loading: true };
    else if (berths === null) place = { text: 'Berth not loaded', tone: 'faint' };
    else place = { text: berths.get(h.berthId) ?? 'A berth', tone: 'ink' };
    return { chip, place, clear, rank };
}

/** "Drake Cutlass Red": the maker and the model, the one way every reading and dialog says a hull's model. */
export const modelWords = (h: FleetHull): string | null => (h.ship ? `${h.ship.manufacturer} ${h.ship.name}`.trim() : null);

/**
 * "MERCY · Drake Cutlass Red · M. Sovik": the name, then the model, then who owns it (the org, for an org-owned hull).
 * Every reading and the command reading use this one formatter.
 */
export function rowTitle(h: FleetHull): { name: string; model: string | null; owner: string } {
    // An unnamed hull goes by its model here: the owner follows it once, never twice.
    return { name: h.name || modelWords(h) || 'Unnamed hull', model: h.name ? modelWords(h) : null, owner: h.orgOwned ? 'org-owned' : ownerShort(h) };
}

/** "M. Sovik": the owner as every reading names them. */
export const ownerShort = (h: FleetHull): string => {
    const parts = (h.owner?.name ?? '').trim().split(/\s+/).filter(Boolean);
    if (parts.length < 2) return parts[0] ?? 'A member';
    return `${parts[0][0].toUpperCase()}. ${parts.slice(1).join(' ')}`;
};

const RUNG_WORD: Readonly<Record<FleetHull['claimLevel'], string>> = { private: 'Private', visible: 'Visible', pledged: 'Pledge', loanable: 'Loan out' };

/** "crew 2–3 · Loan out" (an org-owned hull skips the ladder: its crew alone, the title says whose it is). */
export function rowSub(h: FleetHull): string {
    const lo = h.ship?.crewMin ?? null;
    const hi = h.ship?.crewMax ?? null;
    const crew = lo && hi && lo !== hi ? `crew ${lo}–${hi}` : lo || hi ? `crew ${lo ?? hi}` : null;
    return [crew, h.orgOwned ? null : RUNG_WORD[h.claimLevel]].filter(Boolean).join(' · ');
}

// ── filters ──────────────────────────────────────────────────────────────────────────────────────────────

export interface ListFilters { term: string; maker: string; size: string }
export const NO_FILTERS: ListFilters = { term: '', maker: '', size: '' };
export const filtering = (f: ListFilters): boolean => !!(f.term.trim() || f.maker || f.size);

export function applyFilters(hulls: readonly FleetHull[], f: ListFilters): FleetHull[] {
    const term = f.term.trim().toLowerCase();
    return hulls.filter((h) => {
        if (f.maker && h.ship?.manufacturer !== f.maker) return false;
        if (f.size && h.size !== f.size) return false;
        if (!term) return true;
        return [h.name, h.ship?.name, h.ship?.manufacturer, h.orgOwned ? 'org' : h.owner?.name].some((v) => (v ?? '').toLowerCase().includes(term));
    });
}

/** The filters' choices with how many listed hulls each holds, most first (sizes on their ladder). */
export function filterChoices(hulls: readonly FleetHull[]): { makers: Array<[string, number]>; sizes: Array<[HullSize, number]> } {
    const makers = new Map<string, number>();
    const sizes = new Map<HullSize, number>();
    for (const h of hulls) {
        if (h.ship?.manufacturer) makers.set(h.ship.manufacturer, (makers.get(h.ship.manufacturer) ?? 0) + 1);
        if (h.size) sizes.set(h.size, (sizes.get(h.size) ?? 0) + 1);
    }
    return {
        makers: [...makers.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
        sizes: HULL_SIZES.filter((s) => sizes.has(s)).map((s) => [s, sizes.get(s) as number]),
    };
}

export const sizeWord = (s: HullSize): string => SIZE_WORDS[s];

// ── readings ─────────────────────────────────────────────────────────────────────────────────────────────

export interface ListGroup {
    key: string;
    label: string;
    icon: string;
    /** Rows, worst first, then by name. */
    rows: Array<{ hull: FleetHull; state: RowState }>;
    /** Private hulls counted here (capability only; 0 elsewhere, where a count would place or name one). */
    withheld: number;
    /** Every hull the group counts: its rows and its private ones. */
    total: number;
    /** Rows clear now; null when the bookings could not be read. */
    clear: number | null;
}

export interface GroupContext {
    booked: ReadonlySet<number> | null;
    berthLabels: BerthLabels;
    berths: readonly FleetBerthView[] | null;
    /** Private hulls per capability; null when that read failed (no withheld line is drawn then). */
    privateByCapability: Partial<Record<CapabilityGroup, number>> | null;
    /** True while a filter narrows the list: per-group private counts are left out (they cannot be filtered). */
    filtered: boolean;
}

const byRank = (a: { hull: FleetHull; state: RowState }, b: { hull: FleetHull; state: RowState }) =>
    a.state.rank - b.state.rank || hullTitle(a.hull).localeCompare(hullTitle(b.hull)) || a.hull.id - b.hull.id;

function finish(key: string, label: string, icon: string, hulls: FleetHull[], withheld: number, ctx: GroupContext, inBerth = false): ListGroup {
    const rows = hulls.map((hull) => ({ hull, state: rowState(hull, ctx.booked, ctx.berthLabels, { inBerth }) })).sort(byRank);
    return {
        key, label, icon, rows, withheld,
        total: rows.length + withheld,
        clear: ctx.booked === null ? null : rows.filter((r) => r.state.clear).length,
    };
}

export function groupBy(reading: Exclude<Reading, 'group'>, hulls: readonly FleetHull[], ctx: GroupContext): ListGroup[] {
    if (reading === 'capability') {
        return CAPABILITY_GROUPS.map((c) => {
            const withheld = ctx.filtered || !ctx.privateByCapability ? 0 : ctx.privateByCapability[c] ?? 0;
            return finish(c, CAPABILITY_WORDS[c], CAPABILITY_ICON[c], hulls.filter((h) => h.capability === c), withheld, ctx);
        }).filter((g) => g.total > 0);
    }
    if (reading === 'berth') {
        const out: ListGroup[] = [];
        const known = new Set<number>();
        for (const b of ctx.berths ?? []) {
            known.add(b.id);
            const rows = hulls.filter((h) => h.berthId === b.id);
            if (rows.length > 0) out.push(finish(`b-${b.id}`, berthLabel(b), b.storageOnly ? 'fa-box-archive' : 'fa-warehouse', rows, 0, ctx, true));
        }
        // A berth the berths read did not carry (it failed, or the berth is newer than it): one group, never a guess.
        const unknown = hulls.filter((h) => h.berthId !== null && !known.has(h.berthId));
        if (unknown.length > 0) out.push(finish('b-unknown', ctx.berths ? 'Another berth' : 'Berth not loaded', 'fa-warehouse', unknown, 0, ctx, true));
        const nowhere = hulls.filter((h) => h.berthId === null);
        if (nowhere.length > 0) out.push(finish('b-none', 'Somewhere else', 'fa-location-dot', nowhere, 0, ctx, true));
        return out;
    }
    const owners = new Map<string, { label: string; hulls: FleetHull[] }>();
    for (const h of hulls) {
        const key = h.orgOwned ? 'org' : `u-${h.ownerId ?? 0}`;
        const label = h.orgOwned ? 'Owned by the org' : h.owner?.name ?? 'A member';
        const slot = owners.get(key) ?? { label, hulls: [] };
        slot.hulls.push(h);
        owners.set(key, slot);
    }
    return [...owners.entries()]
        .sort(([ak, a], [bk, b]) => Number(bk === 'org') - Number(ak === 'org') || a.label.localeCompare(b.label))
        .map(([key, g]) => finish(key, g.label, key === 'org' ? 'fa-building-flag' : 'fa-user', g.hulls, 0, ctx));
}

/** Which groups start open: the first always, then each while the rows drawn stay within `budget`. */
export function defaultOpen(groups: readonly ListGroup[], budget = 24): Set<string> {
    const open = new Set<string>();
    let drawn = 0;
    for (const g of groups) {
        if (open.size > 0 && drawn + g.rows.length > budget) break;
        open.add(g.key);
        drawn += g.rows.length;
    }
    return open;
}

/**
 * The hue of a group head's "N clear now", the same rule in every reading and in By group: every shown hull clear is
 * ok, none is risk, some is warn. Unread bookings, or nothing shown to judge, is faint (never a guess).
 */
export function clearTone(clear: number | null, shown: number): 'faint' | 'ok' | 'warn' | 'risk' {
    if (clear === null || shown === 0) return 'faint';
    if (clear >= shown) return 'ok';
    return clear === 0 ? 'risk' : 'warn';
}

// ── the funnel ───────────────────────────────────────────────────────────────────────────────────────────

/** The funnel's lines: each cell narrows the one before, and On paper states what it leaves out. */
export function funnelWords(f: FleetFunnel): { onPaper: string; shared: string; flyable: string } {
    const left = [
        f.exclusions.archived > 0 ? `${f.exclusions.archived.toLocaleString('en-GB')} retired` : null,
        f.exclusions.departedOrClient > 0 ? `${f.exclusions.departedOrClient.toLocaleString('en-GB')} departed` : null,
    ].filter(Boolean);
    const flyable = [
        f.needWork > 0 ? `${f.needWork.toLocaleString('en-GB')} need work` : null,
        f.bookedNow > 0 ? `${f.bookedNow.toLocaleString('en-GB')} booked` : null,
        f.lent > 0 ? `${f.lent.toLocaleString('en-GB')} lent` : null,
    ].filter(Boolean);
    return {
        onPaper: left.length > 0 ? left.join(' · ') : f.onPaper === 1 ? 'hull registered' : 'hulls registered',
        shared: `${f.keptPrivate.toLocaleString('en-GB')} kept private`,
        flyable: flyable.length > 0 ? flyable.join(' · ') : f.shared === 0 ? 'nothing shared yet' : 'every shared hull',
    };
}
