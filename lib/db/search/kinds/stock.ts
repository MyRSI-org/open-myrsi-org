// The org's stores, read through two mirrors; the Warehouse's commodities, gated as its Stock list (warehouse_stock;
// warehouse:view, the Warehouse switch under Logistics), and the armoury's kit, gated as Quartermaster's mount read
// (quartermaster; qm:view, the Quartermaster switch). A viewer reads the stores they hold; a store switched off is left out
// with no word; a store that fails leaves the other's rows standing, the group `failed` (run.ts). One row an item: its total,
// its depots and the one below its floor ("Medigel, 214 units across 3 depots"), matched on the commodity's or the item's
// name (catalogue or typed), never a note. It opens the store's page on that item.

import { readWarehouseStockItems, searchWarehouseStockItems, WAREHOUSE_SEARCH_COLUMNS } from '../../warehouse.js';
import { KIT_SEARCH_COLUMNS, readKitStockItems, searchKitStockItems } from '../../quartermaster.js';
import { hitOf } from '../text.js';
import { searchDepotEntry, searchDepotWords, type SearchDepot, type SearchHit, type SearchRecord } from '../../../search/kinds.js';
import type { SearchPart, SearchPartsAdapter, SearchReadArgs } from '../registry.js';
import type { StockItem } from '../../../logistics/stockItems.js';

/** A figure with its thousands grouped ("1,200"), the same on every server. */
const grouped = (n: number): string => {
    const t = Math.trunc(n);
    return `${t < 0 ? '-' : ''}${String(Math.abs(t)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
};

const unitWord = (item: StockItem, total: number): string => item.unit ?? (Math.abs(total) === 1 ? 'unit' : 'units');

/** An item's address: the store's page on that item (lib/addressable.ts `item=`). */
export const stockLinkOf = (item: Pick<StockItem, 'id' | 'store'>): string => {
    const ref = item.id.replace(/^(wh|kit)-/, '');
    return `?view=${item.store === 'warehouse' ? 'warehouse' : 'quartermaster'}&item=${ref}`;
};

/** An item as the search draws it and the recents re-check names it. */
function stockRecordOf(item: StockItem): SearchRecord & { places: string[]; below: boolean } {
    const total = item.depots.reduce((n, d) => n + d.quantity, 0);
    const depots: SearchDepot[] = item.depots.map((d) => ({ place: d.place, figure: grouped(d.quantity), below: d.below }));
    const across = item.depots.length === 1 ? 'in 1 depot' : `across ${item.depots.length} depots`;
    return {
        kind: 'stock', id: item.id,
        title: `${item.name}, ${grouped(total)} ${unitWord(item, total)} ${across}`,
        sub: depots.map(searchDepotWords).join(' · '),
        link: stockLinkOf(item),
        status: item.store,
        places: depots.map(searchDepotEntry),
        below: depots.some((d) => d.below),
    };
}

/** Items into hits: ranked on the item's name; every match was read, so the cut and `truncated` are run.ts's. */
function hitsOf(words: readonly string[], items: readonly StockItem[]): SearchHit[] {
    const out: SearchHit[] = [];
    for (const item of items) {
        const { places, below, ...r } = stockRecordOf(item);
        const hit = hitOf(words, { exact: [], names: [item.name], body: [] }, { ...r, at: item.at, mine: false, places, ...(below ? { marks: ['below'] } : {}) });
        if (hit) out.push(hit);
    }
    return out;
}

const noNarrowing = ({ since, before, involves }: SearchReadArgs): void => {
    if (since !== null || before !== null || involves !== null) throw new Error('stock: no date or member narrows a stock item');
};

const idsOf = (ids: readonly string[], re: RegExp): number[] => ids.map((id) => re.exec(id)?.[1]).filter((v): v is string => v !== undefined).map(Number);

const warehousePart: SearchPart = {
    key: 'warehouse',
    mirrors: { subset: 'warehouse_stock' },
    statements: 1,
    async read(args) {
        noNarrowing(args);
        return { rows: hitsOf(args.words, await searchWarehouseStockItems(args.organizationId, args.words)), more: false, state: 'server' };
    },
    recheck: {
        statements: 1,
        async read({ organizationId, ids }) {
            const items = await readWarehouseStockItems(organizationId, idsOf(ids, /^wh-([1-9][0-9]{0,9})$/));
            return items.map((i) => { const { places: _p, below: _b, ...r } = stockRecordOf(i); return r; }).filter((r) => ids.includes(r.id));
        },
    },
};

const kitPart: SearchPart = {
    key: 'quartermaster',
    mirrors: { subset: 'quartermaster' },
    // Its reads go one statement at a time (the lines, their counts, the levels).
    statements: 1,
    async read(args) {
        noNarrowing(args);
        return { rows: hitsOf(args.words, await searchKitStockItems(args.organizationId, args.words)), more: false, state: 'server' };
    },
    recheck: {
        statements: 1,
        async read({ organizationId, ids }) {
            const items = await readKitStockItems(organizationId, idsOf(ids, /^kit-([1-9][0-9]{0,9})$/), idsOf(ids, /^kit-line-([1-9][0-9]{0,9})$/));
            return items.map((i) => { const { places: _p, below: _b, ...r } = stockRecordOf(i); return r; }).filter((r) => ids.includes(r.id));
        },
    },
};

export const stockAdapter: SearchPartsAdapter = {
    kind: 'stock',
    parts: [warehousePart, kitPart],
    dated: false,
    involves: false,
    // A getter: the modules' lists are read when asked, never at load (a test that mocks a module loads this file too).
    get matches() { return [...WAREHOUSE_SEARCH_COLUMNS, ...KIT_SEARCH_COLUMNS]; },
};
