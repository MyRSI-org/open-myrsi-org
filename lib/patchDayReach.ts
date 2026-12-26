// v16 patch day's reach (only orgs with a store on, and only era holders who can open Logistics). Shared by the offer and
// the read on the server (lib/db/patchDay.ts, api/query.ts `patch_offer`) and by the card
// (components/views/events/PatchDayCard.tsx). Imports nothing but the module registry.
import { moduleOn } from './modules.js';

/** The stores "the week after" counts: Quartermaster (kit) and Warehouse (commodities), each on only with Logistics. */
export const PATCH_DAY_STORES = ['quartermaster', 'warehouse'] as const;
export type PatchDayStore = typeof PATCH_DAY_STORES[number];

/** Each store's read: what opens its half of the rebuild list (Logistics › Below level, 019 logistics_short's two gates). */
export const PATCH_DAY_STORE_READS: Readonly<Record<PatchDayStore, string>> = Object.freeze({
    quartermaster: 'qm:view',
    warehouse: 'warehouse:view',
});

type Features = Parameters<typeof moduleOn>[0];

/** The counting stores switched on (moduleOn: a store is on only with its Logistics parent). */
export function patchDayStoresOn(features: Features): PatchDayStore[] {
    return PATCH_DAY_STORES.filter((key) => moduleOn(features, key));
}

/** Does patch day reach this org? A counting store on: an org with neither has nothing for the week after to count. */
export function patchDayReaches(features: Features): boolean {
    return patchDayStoresOn(features).length > 0;
}

/**
 * Can this era holder open Logistics for patch day? The read of a store that is on, so the rebuild list opens for them
 * (Below level). `holds` is the caller's permission check (permissionSatisfied on the server, hasPermission on the card);
 * the era permission itself is the caller's own gate.
 */
export function patchDayHolderOpens(storesOn: readonly PatchDayStore[], holds: (permission: string) => boolean): boolean {
    return storesOn.some((store) => holds(PATCH_DAY_STORE_READS[store]));
}
