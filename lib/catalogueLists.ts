// The game's own lists that every form picks from: ships, commodities, items and places. They are not in schema.sql: they come from the
// Star Citizen Wiki and from UEX, as in 15.x, where an admin fetched each. Here one press fetches them, on the server and one after the
// other, so no page has to stay open; and a list that is still empty when the site opens is fetched once by itself.
import { supabase } from './supabaseServer.js';
import { holdCronLease, withCronClaim } from './cronLock.js';
import { log as baseLog } from './log.js';
import { syncShipCatalog } from './db/fleet.js';
import { syncPlatformLocations } from './db/locations.js';
import { syncPlatformItemAttributes, syncPlatformItemCatalog } from './db/quartermaster.js';
import { syncPlatformCommodityCatalog } from './db/warehouse.js';
import { uexKey } from './uexKey.js';

const log = baseLog.child({ module: 'catalogueLists' });

export const CATALOGUE_LISTS = ['ships', 'commodities', 'items', 'places'] as const;
export type CatalogueListId = (typeof CATALOGUE_LISTS)[number];
export interface CatalogueListState {
    id: CatalogueListId;
    /** How many the database holds; null when that could not be read. */
    count: number | null;
    /** What the last fetch since this server started came to. */
    last: { at: string; ok: boolean; words: string } | null;
}
export interface CatalogueListsState {
    running: CatalogueListId | null;
    /** UEX gives commodities, items and places only to a server with its own key. */
    uexKey: boolean;
    lists: CatalogueListState[];
}

const uexKeyIsHere = async (): Promise<boolean> => (await uexKey()) !== null;
export const NEEDS_UEX_KEY = "This list comes from UEX. Someone with the Admin role adds the free UEX key below.";

let running: CatalogueListId | null = null;
let busy = false;
const last = new Map<CatalogueListId, CatalogueListState['last']>();

async function countOf(id: CatalogueListId): Promise<number | null> {
    const how = { count: 'exact', head: true } as const;
    const { count, error } = id === 'ships' ? await supabase.from('platform_ships').select('id', how)
        : id === 'commodities' ? await supabase.from('warehouse_platform_commodities').select('id', how)
            : id === 'items' ? await supabase.from('quartermaster_catalog').select('id', how).eq('source', 'platform')
                : await supabase.from('platform_locations').select('id', how);
    if (error) { log.warn('a list could not be counted', { list: id, code: error.code }); return null; }
    return count;
}

export async function catalogueLists(): Promise<CatalogueListsState> {
    const lists = await Promise.all(CATALOGUE_LISTS.map(async (id) => ({ id, count: await countOf(id), last: last.get(id) ?? null })));
    return { running, uexKey: await uexKeyIsHere(), lists };
}

interface Fetched { got: number; missed: number }
interface Part { done: boolean; nextCursorCategoryId: number | null; fetchErrors: unknown[]; itemErrors: number }
/** The item lists come a few categories at a time; the place to go on from must move on, or a wrong answer would never end. */
async function everyCategory<P extends Part>(part: (o: { cursorCategoryId: number | null }) => Promise<P>, countOfPart: (p: P) => Fetched): Promise<Fetched> {
    const sum: Fetched = { got: 0, missed: 0 };
    for (let cursor: number | null = null; ;) {
        const p: P = await part({ cursorCategoryId: cursor });
        const { got, missed } = countOfPart(p);
        sum.got += got;
        sum.missed += missed + p.fetchErrors.length + p.itemErrors;
        const next = p.nextCursorCategoryId;
        if (p.done || next === null || (cursor !== null && next <= cursor)) return sum;
        cursor = next;
    }
}
const FETCH: Readonly<Record<CatalogueListId, () => Promise<Fetched>>> = {
    ships: async () => { const r = await syncShipCatalog(); return { got: r.synced, missed: r.errors }; },
    commodities: async () => { const r = await syncPlatformCommodityCatalog(); return { got: r.commoditiesSynced, missed: r.commodityErrors }; },
    items: async () => {
        const items = await everyCategory(syncPlatformItemCatalog, (p) => ({ got: p.itemsSynced, missed: p.itemsUnattempted + p.categoryErrors }));
        // What each item can do. It is matched to the items, so it comes after them.
        const details = items.got === 0 ? { missed: 0 } : await everyCategory(syncPlatformItemAttributes, () => ({ got: 0, missed: 0 }));
        return { got: items.got, missed: items.missed + details.missed };
    },
    places: async () => { const r = await syncPlatformLocations(); return { got: Object.values(r.perKind).reduce((n, k) => n + k.inserted, 0), missed: r.totalErrors }; },
};

/** What went wrong, in our words: a status is all another service's answer may add. */
function failureWords(id: CatalogueListId, e: unknown): string {
    const from = id === 'ships' ? 'The Star Citizen Wiki' : 'UEX';
    const status = /\b(?:returned|error:) (\d{3})\b/.exec(e instanceof Error ? e.message : '')?.[1];
    if (id !== 'ships' && status === '401') return 'UEX does not accept the saved key.';
    return `${from} did not give the list${status ? ` (it answered ${status})` : ''}. What was there is unchanged. Try again later.`;
}

async function fetchOne(id: CatalogueListId): Promise<void> {
    const say = (ok: boolean, words: string) => last.set(id, { at: new Date().toISOString(), ok, words });
    if (id !== 'ships' && !(await uexKeyIsHere())) { say(false, NEEDS_UEX_KEY); return; }
    try {
        const { got, missed } = await FETCH[id]();
        if (got === 0) say(false, 'It came back empty. What was there is unchanged. Try again later.');
        else say(missed === 0, missed === 0 ? `${got} fetched.` : `${got} fetched. Some did not come through. Fetch them again.`);
        log.info('a list was fetched', { list: id, got, missed });
    } catch (e) {
        say(false, failureWords(id, e));
        log.warn('a list was not fetched', { list: id, words: failureWords(id, e), code: (e as { code?: string }).code ?? null });
    }
}

const LEASE = 'catalogue_lists';
const HOLD_SECONDS = 900;

/** Fetches them in turn; answers false when it is going already, here or on another server. `then`: what waited for a list of places. */
export async function fetchLists(ids: readonly CatalogueListId[], then?: () => Promise<unknown>): Promise<boolean> {
    if (busy) return false;
    busy = true;
    running = ids[0] ?? null;
    try {
        return await withCronClaim(LEASE, HOLD_SECONDS, async () => {
            for (const id of ids) {
                running = id;
                await holdCronLease(LEASE, HOLD_SECONDS);
                await fetchOne(id);
            }
        }) === 'ran';
    } finally {
        busy = false;
        running = null;
        if (then && ids.includes('places') && last.get('places')?.ok) await then().catch((e: unknown) => { log.warn('what waited for the places was not done', { err: e }); });
    }
}

/** From the console: starts unless it is going, and answers at once. */
export async function startFetchingLists(then: () => Promise<unknown>): Promise<CatalogueListsState> {
    if (!busy) void fetchLists(CATALOGUE_LISTS, then).catch((e: unknown) => { log.error('fetching the lists stopped', { err: e }); });
    return catalogueLists();
}

/** Once the site is open: a new install has none of the lists, and nobody would think to look for a button. */
export async function fetchEmptyLists(then: () => Promise<unknown>): Promise<void> {
    const { lists } = await catalogueLists();
    const empty = lists.filter((l) => l.count === 0 && (l.id === 'ships' || uexKeyIsHere())).map((l) => l.id);
    if (empty.length > 0) await fetchLists(empty, then);
}

/** For tests. */
export function _resetLists(): void { busy = false; running = null; last.clear(); }
