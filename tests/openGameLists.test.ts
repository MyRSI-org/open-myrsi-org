// The lists of the game are fetched on the server: by itself where a new install has none, or by an admin's press.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const w = vi.hoisted(() => ({ counts: {} as Record<string, number | null>, notes: [] as Array<{ key: string; value: unknown }>, wrote: [] as unknown[], lease: true, asked: [] as string[], ships: async () => ({ synced: 3, errors: 0 }) as unknown, items: [] as unknown[] }));
vi.mock('../lib/supabaseServer', () => ({
    supabase: {
        from: (t: string) => {
            const answer = t === 'settings' ? { data: w.notes, error: null } : { count: w.counts[t] ?? null, error: w.counts[t] === null ? { code: 'XX000' } : null };
            const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve(answer).then(ok) };
            for (const k of ['select', 'eq', 'in', 'limit']) q[k] = () => q;
            q.upsert = async (row: unknown) => { w.wrote.push(row); return { error: null }; };
            return q;
        },
    },
    handleSupabaseError: () => undefined,
}));
vi.mock('../lib/uexKey.js', () => ({ uexKey: async () => process.env.UEX_API_KEY || null }));
vi.mock('../lib/cronLock.js', () => ({ holdCronLease: async () => true, withCronClaim: async (_n: string, _s: number, fn: () => Promise<void>) => { if (!w.lease) return 'held'; await fn(); return 'ran'; } }));
vi.mock('../lib/db/fleet.js', () => ({ syncShipCatalog: async () => { w.asked.push('ships'); return w.ships(); } }));
vi.mock('../lib/db/warehouse.js', () => ({ syncPlatformCommodityCatalog: async () => { w.asked.push('commodities'); return { commoditiesSynced: 2, commodityErrors: 1 }; } }));
vi.mock('../lib/db/locations.js', () => ({ syncPlatformLocations: async () => { w.asked.push('places'); return { perKind: { star_system: { inserted: 1 }, planet: { inserted: 4 } }, totalErrors: 0 }; } }));
vi.mock('../lib/db/quartermaster.js', () => ({
    syncPlatformItemCatalog: async (o: { cursorCategoryId: number | null }) => { w.asked.push(`items from ${o.cursorCategoryId}`); return w.items.shift(); },
    syncPlatformItemAttributes: async (o: { cursorCategoryId: number | null }) => { w.asked.push(`details from ${o.cursorCategoryId}`); return { done: true, nextCursorCategoryId: null, fetchErrors: [], itemErrors: 0 }; },
}));
const { catalogueLists, fetchEmptyLists, fetchLists, startFetchingLists, _resetLists, CATALOGUE_LISTS, NEEDS_UEX_KEY } = await import('../lib/catalogueLists');
const { readUpgradeNotes, putUpgradeNotesAway } = await import('../lib/upgradeNotes');

const part = (next: number | null, more: object = {}) => ({ done: next === null, nextCursorCategoryId: next, itemsSynced: 5, itemsUnattempted: 0, categoryErrors: 0, itemErrors: 0, fetchErrors: [], ...more });
const words = async () => Object.fromEntries((await catalogueLists()).lists.map((l) => [l.id, l.last]));
beforeEach(() => {
    _resetLists();
    Object.assign(w, { counts: { platform_ships: 0, warehouse_platform_commodities: 0, quartermaster_catalog: 0, platform_locations: 0 }, notes: [], wrote: [], lease: true, asked: [], ships: async () => ({ synced: 3, errors: 0 }), items: [part(8), part(null)] });
    vi.stubEnv('UEX_API_KEY', 'a-stand-in');
    return () => vi.unstubAllEnvs();
});

describe('fetching the lists', () => {
    it('a new install gets all four, every category of the items, and what waited for the places is done', async () => {
        const then = vi.fn(async () => undefined);
        await fetchEmptyLists(then);
        expect(w.asked).toEqual(['ships', 'commodities', 'items from null', 'items from 8', 'details from null', 'places']);
        expect(await words()).toMatchObject({ ships: { ok: true, words: '3 fetched.' }, commodities: { ok: false, words: expect.stringContaining('2 fetched. Some did not') }, items: { ok: true, words: '10 fetched.' }, places: { ok: true, words: '5 fetched.' } });
        expect(then).toHaveBeenCalledTimes(1);
    });
    it('a list that is there is left alone, and one that could not be counted is not taken for empty', async () => {
        w.counts = { platform_ships: 200, warehouse_platform_commodities: null, quartermaster_catalog: 900, platform_locations: 0 };
        await fetchEmptyLists(async () => undefined);
        expect(w.asked).toEqual(['places']);
    });
    it('without a key from UEX the ships still come, and a press says what the rest need', async () => {
        vi.stubEnv('UEX_API_KEY', '');
        await fetchEmptyLists(async () => undefined); expect(w.asked).toEqual(['ships']);
        await fetchLists(CATALOGUE_LISTS); expect(w.asked).toEqual(['ships', 'ships']);
        expect((await catalogueLists()).uexKey).toBe(false); expect((await words()).items).toMatchObject({ ok: false, words: NEEDS_UEX_KEY });
    });
    it("a failure is told in our words, never the other service's, and the next list is still fetched", async () => {
        w.ships = async () => { throw new Error('Star Citizen Wiki API error: 503 <html>private words of theirs'); };
        await fetchLists(['ships', 'places']);
        const said = (await words()).ships!; expect(said).toMatchObject({ ok: false }); expect(said.words).toContain('503'); expect(said.words).not.toContain('private');
        expect(w.asked).toEqual(['ships', 'places']);
    });
    it('an answer that names the same category again ends the fetch', async () => { w.items = [part(8), part(8), part(8)]; await fetchLists(['items']); expect(w.asked.filter((a) => a.startsWith('items'))).toHaveLength(2); });
    it('two presses are one fetch, and another server that is at it is left to it', async () => {
        let free = () => undefined as void; w.ships = () => new Promise((r) => { free = () => { r({ synced: 1, errors: 0 }); }; });
        expect((await startFetchingLists(async () => undefined)).running).toBe('ships');
        expect((await startFetchingLists(async () => undefined)).running).toBe('ships');
        expect(w.asked).toEqual(['ships']); free();
        await vi.waitFor(async () => { expect((await catalogueLists()).running).toBeNull(); });
        w.asked = []; w.lease = false; expect(await fetchLists(['ships'])).toBe(false); expect(w.asked).toEqual([]);
    });
});

describe('the notes of the upgrade', () => {
    it('are shown until somebody puts them away, and are kept then too', async () => {
        w.notes = [{ key: 'upgrade_notes', value: ['One thing to do.', 7] }];
        expect(await readUpgradeNotes()).toEqual({ notes: ['One thing to do.'] });
        await putUpgradeNotesAway(9);
        expect(w.wrote).toEqual([expect.objectContaining({ key: 'upgrade_notes_seen', value: { at: expect.any(String), userId: 9 } })]);
        w.notes.push({ key: 'upgrade_notes_seen', value: {} }); expect(await readUpgradeNotes()).toEqual({ notes: [] });
        w.notes = []; expect(await readUpgradeNotes()).toEqual({ notes: [] });
    });
});
