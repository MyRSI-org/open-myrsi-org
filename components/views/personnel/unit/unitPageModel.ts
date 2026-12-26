/**
 * The unit page's pure rules. The page draws what the server's `unit_page` read sent this viewer (lib/db/unitPage.ts);
 * these only order it and put it in words, so the rules are tested without a screen.
 */
import type { DutyShiftWire, FleetHull, MemberChipData, OrganizationalUnit, UnitPage } from '../../../../types';
import type { UnitTab } from '../../../../lib/addressable';
import type { RequirementGap } from '../../../../lib/structure/requirements';
import { wireShiftState } from '../../../../lib/duty';
import { awayUntilWords } from '../../../../lib/memberChip';
import { CAPABILITY_GROUPS, type CapabilityGroup } from '../../../../lib/fleet/capability';
import { HULL_SIZES, type HullSize } from '../../../../lib/fleet/sizes';

/** The answer is this unit's page: anything else (an envelope, another unit) is not landed. */
export function isUnitPageFor(body: unknown, unitId: number): body is UnitPage {
    if (!body || typeof body !== 'object') return false;
    const b = body as { unit?: { id?: unknown }; access?: unknown };
    return !!b.unit && b.unit.id === unitId && typeof b.access === 'string';
}

/** Where a member stands right now, as the row says it: the shift first (the truth about now), then a declared away. */
export type MemberStanding = 'available' | 'tasked' | 'lapsed' | 'away' | 'off';

export function standingOf(member: Pick<MemberChipData, 'awayUntil'>, shift: DutyShiftWire | null, now: number): MemberStanding {
    if (shift) return wireShiftState(shift, now);
    return awayUntilWords(member.awayUntil, now) !== null ? 'away' : 'off';
}

const ORDER: Readonly<Record<MemberStanding, number>> = { available: 0, tasked: 1, lapsed: 2, off: 3, away: 4 };

/**
 * Who is in it, in the order a commander reads it (pass [#1g]: available first): available, tasked, lapsed, then off duty,
 * then away; the lead first within a standing, then by name. Without a readable board everyone is "off" and the list is
 * the lead, then names.
 */
export function orderMembers(
    members: readonly MemberChipData[],
    shiftOf: (id: number) => DutyShiftWire | null,
    leadId: number | null,
    now: number,
): Array<{ member: MemberChipData; standing: MemberStanding; shift: DutyShiftWire | null }> {
    return members
        .map((member) => {
            const shift = shiftOf(member.id);
            return { member, shift, standing: standingOf(member, shift, now) };
        })
        .sort((a, b) => ORDER[a.standing] - ORDER[b.standing]
            || Number(b.member.id === leadId) - Number(a.member.id === leadId)
            || a.member.name.localeCompare(b.member.name));
}

/** "Available now": shifts the clock still holds as available (never the roster's isDuty flag). */
export function availableNow(shifts: readonly DutyShiftWire[], now: number): number {
    return shifts.reduce((n, s) => (wireShiftState(s, now) === 'available' ? n + 1 : n), 0);
}

/** One gap of a seat's bar, in words. Ids stay ids: the words name the kind. */
export function gapWords(g: RequirementGap): string {
    switch (g.kind) {
        case 'unit': return 'Sits in another unit';
        case 'rank': return 'Rank below the bar';
        // Held but past its refresh interval: the gap says so rather than "short".
        case 'certification': return g.stale === true ? 'A certification (needs review)' : 'A certification';
        case 'specialisation': return 'A specialisation';
        case 'tenure_days': return `${g.days} days served`;
        default: return 'A requirement';
    }
}

/** "3 members" / "1 member". */
export const membersWord = (n: number): string => `${n.toLocaleString('en-GB')} ${n === 1 ? 'member' : 'members'}`;

// ── A large unit's page, on what the read already sent ─────────────────────────────

/** One model the unit's members fly, with its hulls (each still reachable from the row: its name and its owner). */
export interface HullGroup {
    /** The catalogue model's id, or `none` for hulls whose model is not in the catalogue. */
    key: string;
    /** The model's name ("Vulture"), or the words for a hull with no catalogue model. */
    model: string;
    /** The hulls of this model, in the order the read sent them. */
    hulls: FleetHull[];
}

const NO_MODEL = 'Model not in the catalogue';

/**
 * The hulls as a summary: grouped by catalogue model, the largest group first, then by the model's name; hulls with no
 * catalogue model are one group, placed by its size like any other. Nothing is dropped: every hull is in exactly one group.
 */
export function hullGroups(hulls: readonly FleetHull[]): HullGroup[] {
    const byKey = new Map<string, HullGroup>();
    for (const hull of hulls) {
        const key = hull.ship ? `m${hull.ship.id}` : 'none';
        const group = byKey.get(key);
        if (group) group.hulls.push(hull);
        else byKey.set(key, { key, model: hull.ship?.name ?? NO_MODEL, hulls: [hull] });
    }
    return [...byKey.values()].sort((a, b) => b.hulls.length - a.hulls.length || a.model.localeCompare(b.model));
}

/** The members whose name or callsign holds the search (any case, spaces at either end ignored); an empty search keeps them all. */
export function membersMatching<T extends { member: Pick<MemberChipData, 'name' | 'callsign'> }>(rows: readonly T[], query: string): T[] {
    const q = query.trim().toLocaleLowerCase('en-GB');
    if (q === '') return [...rows];
    return rows.filter((r) => r.member.name.toLocaleLowerCase('en-GB').includes(q)
        || (r.member.callsign ?? '').toLocaleLowerCase('en-GB').includes(q));
}

/** Each value the rows hold, by name, with how many hold it (a row with none is in none). */
export function facetValues<T>(rows: readonly T[], valueOf: (row: T) => string | null | undefined): Array<{ value: string; label: string; count: number }> {
    const n = new Map<string, number>();
    for (const r of rows) {
        const v = valueOf(r);
        if (v) n.set(v, (n.get(v) ?? 0) + 1);
    }
    return [...n].sort(([a], [b]) => a.localeCompare(b)).map(([value, count]) => ({ value, label: value, count }));
}

/** A member's rank and seat as the table names them. */
export const rankOf = (r: { member: Pick<MemberChipData, 'rank'> }): string | null => r.member.rank?.name ?? null;
export const seatOf = (r: { member: Pick<MemberChipData, 'position'> }): string | null => r.member.position?.name ?? null;

/**
 * How many units sit directly under this one, from the org's units list this screen already holds. Null when that list
 * does not hold this unit (not read yet, or read without it): a count it could not tell is never drawn as 0.
 */
export function unitsUnder(units: readonly Pick<OrganizationalUnit, 'id' | 'parentUnitId'>[], unitId: number): number | null {
    if (!units.some((u) => u.id === unitId)) return null;
    return units.reduce((n, u) => (u.parentUnitId === unitId ? n + 1 : n), 0);
}

// ── The page in tabs, each bounded however large the unit ──────────────────

/** The tabs this viewer's page draws: Fleet only where the read sent the hulls (Fleet off or no fleet:view: no tab at all). */
export function unitTabsShown(page: Pick<UnitPage, 'hulls'>): UnitTab[] {
    return page.hulls ? ['overview', 'members', 'fleet', 'activity'] : ['overview', 'members', 'activity'];
}

/** The tab the page opens on: the one named, when this viewer's page draws it; else Overview. */
export function unitTabOpening(tab: UnitTab | null | undefined, shown: readonly UnitTab[]): UnitTab {
    return tab && shown.includes(tab) ? tab : 'overview';
}

/** On duty: the board holds a shift for them (available, tasked or lapsed). */
export const isOnDuty = (s: MemberStanding): boolean => s === 'available' || s === 'tasked' || s === 'lapsed';

/** The Members tab's standing filter: everyone, on duty, off duty, or away. */
export type StandingFilter = 'all' | 'on' | 'off' | 'away';

export function standingMatches(s: MemberStanding, f: StandingFilter): boolean {
    if (f === 'all') return true;
    if (f === 'on') return isOnDuty(s);
    return s === f;
}

/** How many stand each way (one count a standing; every row in exactly one). */
export function standingCounts(rows: readonly { standing: MemberStanding }[]): Record<MemberStanding, number> {
    const out: Record<MemberStanding, number> = { available: 0, tasked: 0, lapsed: 0, off: 0, away: 0 };
    for (const r of rows) out[r.standing] += 1;
    return out;
}

/**
 * The Members table's sorts. Rank is not one: the read sends a rank's name, not its place on the ladder, and names in
 * alphabetical order would be a wrong order.
 */
export type MemberSortKey = 'member' | 'seat' | 'standing' | 'tenure';

/**
 * The rows in the chosen order; a row with no seat or no date sits last in either direction, and ties fall to the name.
 * Standing reads the commander's order (available, tasked, lapsed, off, away); "with the org" the earliest first.
 */
export function sortMemberRows<T extends { member: MemberChipData; standing: MemberStanding }>(
    rows: readonly T[], key: MemberSortKey, dir: 'asc' | 'desc',
): T[] {
    const flip = dir === 'desc' ? -1 : 1;
    const byName = (a: T, b: T) => a.member.name.localeCompare(b.member.name);
    const lastIfNone = (a: string | null | undefined, b: string | null | undefined): number | null => {
        if (!a && !b) return 0;
        if (!a) return 1;
        if (!b) return -1;
        return null;
    };
    const cmp = (a: T, b: T): number => {
        switch (key) {
            case 'member': return flip * byName(a, b);
            case 'standing': return flip * (ORDER[a.standing] - ORDER[b.standing]) || byName(a, b);
            case 'seat': {
                const sa = a.member.position?.name ?? null;
                const sb = b.member.position?.name ?? null;
                return lastIfNone(sa, sb) ?? (flip * (sa as string).localeCompare(sb as string) || byName(a, b));
            }
            case 'tenure': {
                const ta = a.member.tenureSince ?? null;
                const tb = b.member.tenureSince ?? null;
                const none = lastIfNone(ta, tb);
                if (none !== null) return none || byName(a, b);
                return flip * (Date.parse(ta as string) - Date.parse(tb as string)) || byName(a, b);
            }
            default: return byName(a, b);
        }
    };
    return [...rows].sort(cmp);
}

/** A model's hulls that are flyable now (the register's own condition word). */
export const flyableOf = (hulls: readonly Pick<FleetHull, 'condition'>[]): number => hulls.reduce((n, h) => (h.condition === 'flyable' ? n + 1 : n), 0);

/** The hulls by the register's role groups (capability), the most first, then in the groups' own order; none is dropped. */
export function hullsByRole(hulls: readonly Pick<FleetHull, 'capability'>[]): Array<{ key: CapabilityGroup; count: number }> {
    const n = new Map<CapabilityGroup, number>();
    for (const h of hulls) n.set(h.capability, (n.get(h.capability) ?? 0) + 1);
    return CAPABILITY_GROUPS.filter((g) => n.has(g)).map((key) => ({ key, count: n.get(key) as number }))
        .sort((a, b) => b.count - a.count || CAPABILITY_GROUPS.indexOf(a.key) - CAPABILITY_GROUPS.indexOf(b.key));
}

/** The hulls by size, in the ladder's order (vehicle to capital); a hull whose size the catalogue does not hold is in none. */
export function hullsBySize(hulls: readonly Pick<FleetHull, 'size'>[]): Array<{ key: HullSize; count: number }> {
    const n = new Map<HullSize, number>();
    for (const h of hulls) if (h.size) n.set(h.size, (n.get(h.size) ?? 0) + 1);
    return HULL_SIZES.filter((s) => n.has(s)).map((key) => ({ key, count: n.get(key) as number }));
}

/** The models flown in one role (every hull of a model shares its role); null keeps them all. */
export function groupsInRole(groups: readonly HullGroup[], role: CapabilityGroup | null): HullGroup[] {
    return role === null ? [...groups] : groups.filter((g) => g.hulls.some((h) => h.capability === role));
}
