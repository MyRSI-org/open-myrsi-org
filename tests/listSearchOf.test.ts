import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

// What a list's search box asks for (lib/pgrest.ts listSearchOf), alone and through each game catalogue's list and count.

const h = vi.hoisted(() => ({ db: null as unknown as FakePostgrest }));
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.db = makeFakePostgrest();
    return {
        supabase: h.db.supabase,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const { LIST_SEARCH_MAX, listSearchOf } = await import('../lib/pgrest');
const locations = await import('../lib/db/locations');
const qm = await import('../lib/db/quartermaster');
const wh = await import('../lib/db/warehouse');

describe('listSearchOf', () => {
    it.each([undefined, null, '', '   ', '\u0000'])('nothing typed (%j) is every row', (raw) => {
        expect(listSearchOf(raw, ['name'])).toEqual({ rows: 'all' });
    });

    it.each(['!!!', '@', '_', '%', '*', '. ,', '\\', '"', '-'])('text with no letter or figure (%j) is no row', (raw) => {
        expect(listSearchOf(raw, ['name'])).toEqual({ rows: 'none' });
    });

    it('a word is looked for in every column named', () => {
        expect(listSearchOf(' drake ', ['name', 'code'])).toEqual({ rows: 'matching', or: 'name.imatch."drake",code.imatch."drake"' });
    });

    it('every character typed is kept as itself, and none can close the term', () => {
        expect(listSearchOf('a_b@c.org', ['email'])).toEqual({ rows: 'matching', or: 'email.imatch."a\\\\_b\\\\@c\\\\.org"' });
        expect(listSearchOf('a",b.eq.1', ['email'])).toEqual({ rows: 'matching', or: 'email.imatch."a\\\\\\"\\\\,b\\\\.eq\\\\.1"' });
        expect(listSearchOf('Звезда', ['name'])).toEqual({ rows: 'matching', or: 'name.imatch."Звезда"' });
    });

    it('a long one is cut, never through a character', () => {
        const term = listSearchOf('\u{20BB7}'.repeat(300), ['name']);
        expect(term).toEqual({ rows: 'matching', or: `name.imatch."${'\u{20BB7}'.repeat(LIST_SEARCH_MAX)}"` });
    });
});

const place = (id: number, name: string) => ({ id, kind: 'city', name, path: `Stanton > ${name}`, nickname: null, is_internal: false, is_hidden: false, is_decommissioned: false, star_system_id: 1 });
const item = (id: number, name: string) => ({ id, source: 'platform', name, slug: name, subcategory: null, company_name: null, is_vehicle_item: false, attributes: {} });
const commodity = (id: number, name: string) => ({ id, name, slug: name, kind: null, code: null });

type Named = Array<{ name: string }>;
const LISTS: Array<{ of: string; table: string; row: (id: number, name: string) => Record<string, unknown>; list: (search?: string) => Promise<Named>; count: ((search?: string) => Promise<number>) | null }> = [
    { of: 'the locations', table: 'platform_locations', row: place, list: (search) => locations.getPlatformLocations({ search }), count: null },
    { of: 'the items', table: 'quartermaster_catalog', row: item, list: (search) => qm.getPlatformItemCatalog({ search }), count: (search) => qm.getPlatformItemCatalogCount({ search }) },
    { of: 'the commodities', table: 'warehouse_platform_commodities', row: commodity, list: (search) => wh.getPlatformCommodityCatalog({ search }), count: (search) => wh.getPlatformCommodityCatalogCount({ search }) },
];

describe.each(LISTS)('the search of $of', ({ table, row, list, count }) => {
    beforeEach(() => {
        h.db.reset();
        h.db.logic = true;
        h.db.tables = { [table]: [row(1, 'Area18'), row(2, 'New_Babbage'), row(3, 'Лорвиль')] };
    });
    const names = async (search?: string) => (await list(search)).map((r) => r.name).sort();

    it.each(['!!!', '_'])('%s answers none, with no read', async (search) => {
        expect(await names(search)).toEqual([]);
        if (count) expect(await count(search)).toBe(0);
        expect(h.db.calls).toEqual([]);
    });

    it.each([['area', ['Area18']], ['w_b', ['New_Babbage']], ['ЛОРВ', ['Лорвиль']]])('%s finds what holds it', async (search, found) => {
        expect(await names(search)).toEqual(found);
        if (count) expect(await count(search)).toBe(found.length);
    });

    it('an empty box lists all of them', async () => {
        expect(await names('')).toHaveLength(3);
        if (count) expect(await count()).toBe(3);
    });
});

describe("a member's search of the locations", () => {
    beforeEach(() => { h.db.reset(); h.db.logic = true; h.db.tables = { platform_locations: [place(1, 'Area18'), place(2, 'Лорвиль')] }; });
    it('answers none for an empty box and for no letter or figure, and finds another alphabet', async () => {
        for (const query of ['', '_', '!!!']) expect(await locations.searchPlatformLocations({ query })).toEqual([]);
        expect((await locations.searchPlatformLocations({ query: 'лорв' })).map((l) => l.id)).toEqual([2]);
    });
});
