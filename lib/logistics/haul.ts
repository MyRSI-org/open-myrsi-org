// What a withdrawal takes to move and what the org could fly to move it. Pure and import-free: both programs may read it.
//
// A line kept in SCU hauls its own quantity, with no conversion (21i: "dividing the SCU by the catalogue's capacity"). Any other unit has no
// figure that turns it into SCU, so the load is null and the row says so, never 0. The catalogue's `weight_scu` is never read: UEX's figure
// is no conversion (Agricium 1.2, Savrilium 5000, 0 on 166 of 205 rows), and multiplying by it drew 2,400 SCU under a 2,000 SCU withdrawal.
// The class is the largest cargo capacity among the org's non-private hulls, whatever the viewer may see: a private hull is nobody's
// business, so it never sets the class and is never counted, for a fleet officer or its own owner alike. Counts only: nothing here carries a
// hull's name or its owner.

export interface HaulHull {
    /** The hull's model. Null: the register row lost its model, so it is no class. */
    shipId: number | null;
    className: string | null;
    /** The model's cargo capacity in SCU. Null or 0: this model carries no cargo. */
    cargoCapacity: number | null;
    isPrivate: boolean;
    flyable: boolean;
}

export interface HaulClass {
    name: string;
    /** SCU a hull of this class carries. */
    capacity: number;
    /** Hulls of this class in `flyable` condition. */
    flyable: number;
}

/** Whether a line's unit is SCU: the one test, for the server's load and the Warehouse's own figures. */
export const isScu = (unit: string | null | undefined): boolean => (unit ?? '').trim().toUpperCase() === 'SCU';

/** Six places: 2.1 / 0.7 is 3.0000000000000004 in floats, and must not read as a fourth run. */
const clean = (n: number): number => Math.round(n * 1e6) / 1e6;

/** The load: a line in SCU hauls its quantity. Null for any other unit or a nonsense quantity: a load of 0 would be a confident lie. */
export function haulScu(quantity: unknown, unit: string | null | undefined): number | null {
    if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity <= 0) return null;
    return isScu(unit) ? quantity : null;
}

/** Whole runs of a hull of `capacity` to move `scu`, rounded up. Null when either side is unknown. */
export function haulRuns(scu: number | null, capacity: number | null): number | null {
    if (scu === null || capacity === null || !Number.isFinite(capacity) || capacity <= 0) return null;
    // A load above nothing is at least one run, however small beside the hull (the rounding never takes it to 0).
    const runs = Math.ceil(clean(scu / capacity));
    return scu > 0 ? Math.max(1, runs) : runs;
}

/**
 * The largest cargo class among the non-private hulls, or null when no such hull carries cargo. Two models of one capacity: the one
 * with more flyable hulls, then the lower model id, so the answer never moves between two reads of one register.
 */
export function haulClassOf(hulls: readonly HaulHull[]): HaulClass | null {
    const byModel = new Map<number, HaulClass & { shipId: number }>();
    for (const h of hulls) {
        if (h.isPrivate || h.shipId === null) continue;
        const capacity = h.cargoCapacity;
        if (typeof capacity !== 'number' || !Number.isFinite(capacity) || capacity <= 0) continue;
        const model = byModel.get(h.shipId) ?? { shipId: h.shipId, name: h.className ?? 'Unnamed class', capacity, flyable: 0 };
        if (h.flyable) model.flyable += 1;
        byModel.set(h.shipId, model);
    }
    let best: (HaulClass & { shipId: number }) | null = null;
    for (const m of byModel.values()) {
        if (!best
            || m.capacity > best.capacity
            || (m.capacity === best.capacity && (m.flyable > best.flyable || (m.flyable === best.flyable && m.shipId < best.shipId)))) best = m;
    }
    return best ? { name: best.name, capacity: best.capacity, flyable: best.flyable } : null;
}
