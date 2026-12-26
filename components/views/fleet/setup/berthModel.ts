import type { FleetBerthView } from '../../../../types';
import { pathStops } from '../../../shared/ui/surface/logisticsMeasure';
import { HULL_SIZES, SIZE_WORDS, type HullSize } from '../../../../lib/fleet/sizes';

/**
 * Setup › Berths as rules; berths gathered into their catalogue sites, what each holds against its capacity, and the
 * words a berth's size limit reads in. Pure.
 *
 * Occupancy is the server's. Over capacity is a fact the screen states in warn, never a refusal.
 */
export interface Site {
    key: string;
    /** The catalogue site's name, or null for the berths that name no site. */
    name: string | null;
    /** The path above the site ("Stanton · ArcCorp"), when the catalogue has one. */
    above: string | null;
    berths: FleetBerthView[];
    used: number;
    capacity: number;
}

export function sitesOf(berths: readonly FleetBerthView[]): Site[] {
    const sites = new Map<string, Site>();
    for (const b of [...berths].sort((x, y) => x.sortOrder - y.sortOrder || x.id - y.id)) {
        const key = b.platformLocationId === null ? 'none' : `s-${b.platformLocationId}`;
        const stops = pathStops(b.site?.path);
        const site = sites.get(key) ?? {
            key,
            name: b.platformLocationId === null ? null : b.site?.name ?? 'A site',
            above: stops.length > 1 ? stops.slice(0, -1).join(' · ') : null,
            berths: [], used: 0, capacity: 0,
        };
        site.berths.push(b);
        site.used += b.occupants;
        site.capacity += b.capacity;
        sites.set(key, site);
    }
    // Named sites first, the ones with most berths first, storage after; the berths that name no site last.
    const storage = (s: Site) => s.berths.every((b) => b.storageOnly);
    return [...sites.values()].sort((a, b) => Number(a.name === null) - Number(b.name === null) || Number(storage(a)) - Number(storage(b))
        || b.berths.length - a.berths.length || b.capacity - a.capacity || (a.name ?? '').localeCompare(b.name ?? ''));
}

/** "takes up to capital", "medium and below", "small only" (the smallest takes only itself). */
export function sizeLimitWords(max: HullSize): string {
    const i = HULL_SIZES.indexOf(max);
    if (i <= 0) return `${SIZE_WORDS[max].toLowerCase()} only`;
    if (max === 'capital') return 'takes up to capital';
    return `${SIZE_WORDS[max].toLowerCase()} and below`;
}

export const overBy = (b: Pick<FleetBerthView, 'occupants' | 'capacity'>): number => Math.max(0, b.occupants - b.capacity);

/** The size a berth holds that is larger than it takes; null when it holds none. */
export function oversize(b: Pick<FleetBerthView, 'largestHeld'>, maxSize: HullSize): HullSize | null {
    const held = b.largestHeld ?? null;
    return held !== null && HULL_SIZES.indexOf(held) > HULL_SIZES.indexOf(maxSize) ? held : null;
}

/** The page's figures: sites (named ones), berths, hulls in a berth, places in all, the berths over capacity and over size. */
export function berthTotals(berths: readonly FleetBerthView[]): { sites: number; berths: number; placed: number; capacity: number; over: number; oversize: number } {
    return {
        sites: new Set(berths.filter((b) => b.platformLocationId !== null).map((b) => b.platformLocationId)).size,
        berths: berths.length,
        placed: berths.reduce((s, b) => s + b.occupants, 0),
        capacity: berths.reduce((s, b) => s + b.capacity, 0),
        over: berths.filter((b) => overBy(b) > 0).length,
        oversize: berths.filter((b) => oversize(b, b.maxSize) !== null).length,
    };
}
