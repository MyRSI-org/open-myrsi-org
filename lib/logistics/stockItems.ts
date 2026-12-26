// =============================================================================
// A stock item as the search reads it. One item of one store (a Warehouse commodity, or an armoury item by its catalogue
// row or the name a quartermaster typed), its depots (what is held at each place) and the floor at each: below it when the
// place is live, holds a level, and what is held there is under it (019 logistics_short's rule). Pure: the two stores' read
// legs group their lines through `stockItemsOf`.
// =============================================================================

/** One place an item is held at. `placeId` null: an armoury line with no place. */
export interface StockDepot {
    placeId: number | null;
    place: string;
    quantity: number;
    /** The level at this place, or null (no level: never short). */
    floor: number | null;
    below: boolean;
}

export interface StockItem {
    /** `wh-<warehouse_catalog.id>`, `kit-<quartermaster_catalog.id>`, or `kit-line-<the lowest live line id>` for a typed name. */
    id: string;
    store: 'warehouse' | 'quartermaster';
    name: string;
    /** The commodity's unit (SCU); null for kit (counted in units). */
    unit: string | null;
    /** Biggest first, then by place name. */
    depots: StockDepot[];
    /** The newest change to any of its lines. */
    at: string | null;
}

/** One line as a leg read it: the item it belongs to, its place and what it holds. */
export interface StockLine {
    item: string;
    store: 'warehouse' | 'quartermaster';
    name: string;
    unit: string | null;
    placeId: number | null;
    place: string | null;
    placeLive: boolean;
    quantity: number;
    /** The level at this place for this item, read by the leg (null: none). */
    floor: number | null;
    at: string | null;
}

/** The most lines one stock search reads in a store. */
export const STOCK_SEARCH_READ_MAX = 1000;

/** A leg's rows, or a throw carrying the PostgREST code alone (never the message); a read that filled the cap fails rather than count short. */
export function stockSearchRows<T>(res: { data: unknown; error: unknown }, what: string): T[] {
    if (res.error || !Array.isArray(res.data)) {
        const e = new Error(`could not read ${what}`) as Error & { code?: string };
        const code = (res.error as { code?: unknown } | null)?.code;
        if (typeof code === 'string' && /^[0-9A-Z]{2,8}$/.test(code)) e.code = code;
        throw e;
    }
    if (res.data.length >= STOCK_SEARCH_READ_MAX) throw new Error(`could not read ${what}: over the search's read`);
    return res.data as T[];
}

/** The place word for a line with no place (an armoury line need not have one). */
export const NO_PLACE = 'No place';

/** Lines into items: one item each, its lines summed per place (every condition counted), the floor at each live place. */
export function stockItemsOf(lines: readonly StockLine[]): StockItem[] {
    const items = new Map<string, StockItem & { byPlace: Map<string, StockDepot & { live: boolean }> }>();
    for (const l of lines) {
        let it = items.get(l.item);
        if (!it) {
            it = { id: l.item, store: l.store, name: l.name, unit: l.unit, depots: [], at: null, byPlace: new Map() };
            items.set(l.item, it);
        }
        const key = l.placeId === null ? 'none' : String(l.placeId);
        let d = it.byPlace.get(key);
        if (!d) {
            d = { placeId: l.placeId, place: l.place ?? NO_PLACE, quantity: 0, floor: l.placeId === null ? null : l.floor, below: false, live: l.placeLive };
            it.byPlace.set(key, d);
        }
        d.quantity += Number.isFinite(l.quantity) ? l.quantity : 0;
        if (l.at && (it.at === null || l.at > it.at)) it.at = l.at;
    }
    return [...items.values()].map(({ byPlace, ...it }) => ({
        ...it,
        depots: [...byPlace.values()]
            .map(({ live, ...d }) => ({ ...d, below: live && d.floor !== null && d.quantity < d.floor }))
            .sort((a, b) => b.quantity - a.quantity || a.place.localeCompare(b.place)),
    }));
}
