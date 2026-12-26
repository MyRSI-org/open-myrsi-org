/**
 * Hull sizes and the berth fit. Pure.
 *
 * The catalogue's size word (MyRSI's platform_ships.size, synced from the ship matrix) on one ladder, smallest
 * first. A berth takes up to its size limit; a hull over it, or a berth over its capacity, is a WARNING in the
 * answer — never a refusal. A catalogue size the ladder does not know is 'unknown', never a guess.
 */

export const HULL_SIZES = ['vehicle', 'snub', 'small', 'medium', 'large', 'capital'] as const;
export type HullSize = typeof HULL_SIZES[number];

export const SIZE_WORDS: Readonly<Record<HullSize, string>> = Object.freeze({
    vehicle: 'Vehicle', snub: 'Snub', small: 'Small', medium: 'Medium', large: 'Large', capital: 'Capital',
});

export const isHullSize = (v: unknown): v is HullSize => typeof v === 'string' && (HULL_SIZES as readonly string[]).includes(v);

/** The catalogue's word on the ladder ('Large' → 'large'; 'sub_capital' and the like → 'capital'); null when unknown. */
export function sizeOf(catalogueSize: string | null | undefined): HullSize | null {
    if (typeof catalogueSize !== 'string') return null;
    const s = catalogueSize.trim().toLowerCase().replace(/[\s_-]+/g, '');
    if (isHullSize(s)) return s;
    if (s === 'subcapital' || s === 'capitalship') return 'capital';
    if (s === 'snubfighter') return 'snub';
    if (s === 'groundvehicle') return 'vehicle';
    return null;
}

export type Fit = 'ok' | 'over' | 'unknown';

/** Does a hull of `hull` size fit a berth that takes up to `berthMax`? */
export function fits(berthMax: HullSize, hull: HullSize | null): Fit {
    if (hull === null) return 'unknown';
    return HULL_SIZES.indexOf(hull) <= HULL_SIZES.indexOf(berthMax) ? 'ok' : 'over';
}

/** The berth's limits (020's CHECKs). */
export const BERTH_NAME_MAX = 60;
export const BERTH_CAPACITY_MIN = 1;
export const BERTH_CAPACITY_MAX = 500;
/** Berths per org (an org with more than this has a register, not a hangar). */
export const BERTHS_PER_ORG_MAX = 200;

/** A berth name off the wire: trimmed, 1–60 characters, no control character. Null when it is not one. */
export function berthNameOf(v: unknown): string | null {
    if (typeof v !== 'string') return null;
    const s = v.trim();
    // eslint-disable-next-line no-control-regex
    if (s.length < 1 || Array.from(s).length > BERTH_NAME_MAX || /[\u0000-\u001f\u007f]/.test(s)) return null;
    return s;
}

/** What a berth's occupancy says once a hull more arrives (or as it stands). */
export interface BerthWarning { kind: 'over_size' | 'over_capacity' | 'size_unknown'; berthName: string }

export function berthWarnings(berth: { name: string; maxSize: HullSize; capacity: number }, occupantsAfter: number, hull: HullSize | null): BerthWarning[] {
    const out: BerthWarning[] = [];
    const fit = fits(berth.maxSize, hull);
    if (fit === 'over') out.push({ kind: 'over_size', berthName: berth.name });
    if (fit === 'unknown') out.push({ kind: 'size_unknown', berthName: berth.name });
    if (occupantsAfter > berth.capacity) out.push({ kind: 'over_capacity', berthName: berth.name });
    return out;
}
