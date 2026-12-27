// Pure helpers for the org's places. One module so the panel, the pickers and the
// views agree on what "in use", "active" and "first run" mean.

import type { OrgPlace, PlaceUsage, QmLocationType } from '../../../types';
import type { PlacesStatus } from '../../../contexts/QuartermasterContext';

export const PLACE_TYPE_LABEL: Record<QmLocationType, string> = {
    hangar: 'Hangar',
    ship: 'Ship',
    station: 'Station',
    custom: 'Custom',
};

/** The module a places surface sits in. Decides which counts lead and which way out a row offers. */
export type PlaceModule = 'quartermaster' | 'warehouse';

/** The module names as the Modules screen shows them. */
export const PLACE_MODULE_LABEL: Record<PlaceModule, string> = {
    quartermaster: 'Quartermaster',
    warehouse: 'Warehouse',
};

export const otherPlaceModule = (module: PlaceModule): PlaceModule => (module === 'warehouse' ? 'quartermaster' : 'warehouse');

/** The old store screens' accents. Kept as a type for the callers that still pass one; v16 places wear the org accent. */
export type PlaceAccent = 'orange' | 'cyan';

/** A place's hull as the place says it: its own name and its model, never its owner. */
export function placeHullWords(hull: { name: string | null; model: string | null }): string {
    if (hull.name && hull.model) return `${hull.name} · ${hull.model}`;
    return hull.name ?? hull.model ?? 'A hull';
}

export const NAME_MAX = 80;
export const DESCRIPTION_MAX = 400;

/** The toast skins a places write ends with: the status tokens, never a palette colour. */
export const TOAST_SUCCESS = 'bg-ok/10 text-ok border-ok/45';
export const TOAST_FAILURE = 'bg-risk/10 text-risk border-risk/45';

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const positive = (n: number | undefined): n is number => typeof n === 'number' && n > 0;

/**
 * One module's share of what holds a place, as short phrases ("3 stock lines", "1 open request").
 * A place is shared, so the panel lists its own module's share and then the other module's, named:
 * anything at all blocks an archive, and the missing Archive button has to be explained either way.
 */
export function moduleUsageParts(usage: PlaceUsage | undefined, module: PlaceModule): string[] {
    if (!usage) return [];
    const parts = module === 'warehouse'
        ? [
            positive(usage.stockRows) ? count(usage.stockRows, 'stock line', 'stock lines') : null,
            positive(usage.openRequests) ? count(usage.openRequests, 'open request', 'open requests') : null,
            positive(usage.openStockAsks) ? count(usage.openStockAsks, 'supply request', 'supply requests') : null,
        ]
        : [
            positive(usage.qmItems) ? count(usage.qmItems, 'armoury item', 'armoury items') : null,
            positive(usage.openIssuances) ? count(usage.openIssuances, 'open issuance', 'open issuances') : null,
            positive(usage.openKitAsks) ? count(usage.openKitAsks, 'supply request', 'supply requests') : null,
        ];
    return parts.filter((s): s is string => s !== null);
}

/**
 * Whether the org has switched a store module off. An org not loaded yet is NOT "off":
 * the panel never claims a switch it has not read. A module missing from the list is off,
 * as everywhere else in the app.
 */
export function isStoreModuleOff(features: Record<string, unknown> | null | undefined, module: PlaceModule): boolean {
    if (!features) return false;
    const entry = features[module];
    return !(typeof entry === 'object' && entry !== null && (entry as { enabled?: unknown }).enabled === true);
}

/**
 * Quartermaster's first-run screen: only for an org that has never had a place and
 * holds no stock. Keyed on active + ARCHIVED places, so an org whose places are all
 * archived keeps its tabs. An unknown place list (not loaded, or failed) is never
 * first run.
 */
export function isQmFirstRun(args: {
    placesStatus: PlacesStatus;
    activeCount: number;
    archivedCount: number;
    totalItems: number;
}): boolean {
    if (args.placesStatus !== 'ready') return false;
    return args.activeCount + args.archivedCount === 0 && args.totalItems === 0;
}

/**
 * Stock rows a picker may offer: only rows at an active place. `activePlaceIds` null
 * means the place list is not known yet, so nothing is hidden (the server refuses an
 * archived place anyway). `keepId` keeps the row already chosen, so an edit form never
 * silently changes its value.
 */
export function stockAtLivePlaces<T extends { id: number; locationId: number }>(
    rows: readonly T[],
    activePlaceIds: ReadonlySet<number> | null,
    keepId?: number | null,
): T[] {
    if (!activePlaceIds) return [...rows];
    return rows.filter(r => activePlaceIds.has(r.locationId) || (keepId != null && r.id === keepId));
}

/** Ids of every place below `rootId` (its children, their children…). A place cannot sit inside one of these. */
export function placeDescendants(places: readonly Pick<OrgPlace, 'id' | 'parentId'>[], rootId: number): Set<number> {
    const children = new Map<number, number[]>();
    for (const p of places) {
        if (p.parentId == null) continue;
        const list = children.get(p.parentId) ?? [];
        list.push(p.id);
        children.set(p.parentId, list);
    }
    const out = new Set<number>();
    const stack = [...(children.get(rootId) ?? [])];
    while (stack.length > 0) {
        const id = stack.pop();
        if (id === undefined || out.has(id) || id === rootId) continue;
        out.add(id);
        stack.push(...(children.get(id) ?? []));
    }
    return out;
}

/** The message an RPC failure carries (the server's refusal copy), if any. */
export function errorMessage(err: unknown): string | undefined {
    return err instanceof Error && err.message ? err.message : undefined;
}
