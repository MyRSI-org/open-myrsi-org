/**
 * THE rule for "is Government on", given the stored `settings.governmentsConfig` value: its
 * `enabled` is exactly `true`. Anything else — no row, a missing key, `"true"`, `1` — is off.
 * Pure and import-free; the dispatcher's gate (isGovernmentEnabled, lib/db/common.ts) and the clock's
 * eligibility read (lib/db/sweeps/orgGate.ts, uncached) both decide with it, so the two can never
 * disagree about a strange value.
 */
export function governmentEnabledOf(value: unknown): boolean {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    return (value as { enabled?: unknown }).enabled === true;
}

/**
 * The switch as a read hands it to a member: exactly `{ enabled }`, by the rule above. A row stored before the writer's
 * allowlist (extra keys beside `enabled`) never rides the settings bundle or the Government structure read.
 */
export function governmentsConfigOf(value: unknown): { enabled: boolean } {
    return { enabled: governmentEnabledOf(value) };
}

/**
 * The government chamber: how each chamber is drawn, chosen per chamber in the console and kept in the same
 * `governmentsConfig` row beside the switch (no migration), as `chamberLayouts`: a branch id to one of four words.
 * Hemicycle when a chamber has none. The switch's own readers read `enabled` alone and never see it.
 */
export type ChamberLayout = 'benches' | 'hemicycle' | 'horseshoe' | 'round';
export const CHAMBER_LAYOUTS: readonly ChamberLayout[] = Object.freeze(['benches', 'hemicycle', 'horseshoe', 'round'] as const);
export const isChamberLayout = (v: unknown): v is ChamberLayout => typeof v === 'string' && (CHAMBER_LAYOUTS as readonly string[]).includes(v);
/** More chambers than any government holds: a map past it is refused on the write and cut on the read. */
export const CHAMBER_LAYOUTS_MAX = 50;
const BRANCH_KEY = /^[1-9][0-9]{0,9}$/;

/**
 * The layouts a stored or sent map holds, landed leniently for a READ: only a branch id (a positive whole number) to one of
 * the four words, at most CHAMBER_LAYOUTS_MAX; anything else is left out (that chamber reads as hemicycle).
 */
export function chamberLayoutsOf(raw: unknown): Record<string, ChamberLayout> {
    const out: Record<string, ChamberLayout> = {};
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out;
    let n = 0;
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (n >= CHAMBER_LAYOUTS_MAX) break;
        if (!BRANCH_KEY.test(k) || !isChamberLayout(v)) continue;
        out[k] = v;
        n += 1;
    }
    return out;
}

/** A sent map, judged strictly for a WRITE: null when anything in it is not a branch id to one of the four words. */
export function chamberLayoutsToStore(raw: unknown): Record<string, ChamberLayout> | null {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const entries = Object.entries(raw as Record<string, unknown>);
    if (entries.length > CHAMBER_LAYOUTS_MAX) return null;
    const out: Record<string, ChamberLayout> = {};
    for (const [k, v] of entries) {
        if (!BRANCH_KEY.test(k) || !isChamberLayout(v)) return null;
        out[k] = v;
    }
    return out;
}
