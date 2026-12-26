/**
 * Intelligence: who reads what, in ONE place the server's readers and writers share.
 *
 * No clearance bypass for acceptors, and `admin:access` leaves the bypass too; only `intel:manage` keeps it. `admin:access` is
 * a seeded Dispatcher default, so a bypass on it read every classified record for every Dispatcher. Both mirrors call this
 * function: lib/db/intel.ts canBypassClearance (the record, bulletin and summary reads) and lib/db/structure.ts readsEveryLevel
 * (the Classification page's per-level report counts). The rule is an exact grant, never the implication ladder: nothing
 * implies intel:manage (lib/permissionImplications.ts).
 *
 * Pure: no database, no React. tests/intelBypassNarrowed.test.ts holds both mirrors to it by behaviour.
 */

/** The one permission that reads every level and caveat in Intelligence. */
export const INTEL_CLEARANCE_BYPASS = 'intel:manage';

/** True only for a holder of intel:manage: `admin:access`, `intel:verify` and every other grant read at their clearance. */
export function bypassesIntelClearance(permissions: readonly string[] | null | undefined): boolean {
    return Array.isArray(permissions) && permissions.includes(INTEL_CLEARANCE_BYPASS);
}

/** The request board's readers: CLEAR and TRUSTED, the commercial lines and decision records are theirs alone. */
export const INTEL_BOARD_PERMS: readonly string[] = ['request:dispatch', 'request:triage'];

export function readsIntelBoard(permissions: readonly string[] | null | undefined): boolean {
    return Array.isArray(permissions) && INTEL_BOARD_PERMS.some((p) => permissions.includes(p));
}

/** What a reader holds, as the dispatcher hands it (payload.user: the gate's resolved member). */
export interface IntelReader {
    readonly id?: number;
    readonly permissions?: readonly string[] | null;
    readonly clearanceLevel?: { readonly level?: number | null } | null;
    readonly limitingMarkers?: ReadonlyArray<{ readonly id: number }> | null;
}

/** The reader's clearance level (0 without one). */
export const readerLevel = (r: IntelReader | null | undefined): number =>
    Math.max(0, Math.floor(Number(r?.clearanceLevel?.level) || 0));

/**
 * Does this reader clear an item at `level` under `markers`? intel:manage reads everything; the item's own filer or issuer
 * reads it (`ownerId`); anyone else needs the level and every marker. Fail closed: no reader clears nothing.
 */
export function readerClears(
    r: IntelReader | null | undefined,
    item: { readonly level: number | null | undefined; readonly markers: readonly number[]; readonly ownerId?: number | null },
): boolean {
    if (!r) return false;
    if (bypassesIntelClearance(r.permissions)) return true;
    if (typeof r.id === 'number' && item.ownerId != null && item.ownerId === r.id) return true;
    const level = Math.max(0, Math.floor(Number(item.level) || 0));
    if (level > readerLevel(r)) return false;
    const held = new Set((r.limitingMarkers ?? []).map((m) => m.id));
    return item.markers.every((m) => held.has(m));
}
