import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The item catalogue sync never hands the catalogue service's own words (or the network's) to the operator's result or to a
// log line. A category whose fetch fails is counted in `fetchErrors` with OUR words, plus the status our own fetch helper put
// in its words when it knows one; the log line carries the category id and the status or code alone. Both chunk functions
// (the items and the attributes). Mutation-proved: either catch back to `e.message` (red).
// =============================================================================

const MARKER = 'UPSTREAM-WORDS <html>bad gateway from the catalogue</html>';

const h = vi.hoisted(() => ({
    lines: [] as Array<{ level: string; msg: string; fields?: Record<string, unknown> }>,
    /** Every write answers a PostgREST error in the database's words; the category lookup read too. */
    writesFail: false,
    lookupFails: false,
}));
const DB_WORDS = 'duplicate key value violates unique constraint quartermaster_platform_categories_secret_key';

vi.mock('../lib/log', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const make = (): Record<string, unknown> => ({
        debug: (msg: string, fields?: Record<string, unknown>) => { h.lines.push({ level: 'debug', msg, fields }); },
        info: (msg: string, fields?: Record<string, unknown>) => { h.lines.push({ level: 'info', msg, fields }); },
        warn: (msg: string, fields?: Record<string, unknown>) => { h.lines.push({ level: 'warn', msg, fields }); },
        error: (msg: string, fields?: Record<string, unknown>) => { h.lines.push({ level: 'error', msg, fields }); },
        child: () => make(),
    });
    return { ...real, log: make() };
});

vi.mock('../lib/db/uex.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    fetchUexCategories: async () => [
        { id: 1, name: 'Armor', type: 'item' },
        { id: 2, name: 'Weapons', type: 'item' },
        { id: 3, name: 'Food', type: 'item' },
    ],
    fetchUexItemsForCategory: async (id: number) => {
        if (id === 1) throw new Error(MARKER);
        if (id === 2) throw new Error('UEX API /items?id_category=2 returned 503.');
        return [];
    },
    fetchUexItemAttributesForCategory: async (id: number) => {
        if (id === 1) throw Object.assign(new TypeError(`fetch failed: ${MARKER}`), { code: 'ECONNRESET' });
        if (id === 2) throw new Error('UEX API /items_attributes?id_category=2 returned 502.');
        return [];
    },
}));

vi.mock('../lib/supabaseServer.js', () => {
    const rows: Record<string, Array<Record<string, unknown>>> = {
        quartermaster_platform_categories: [{ id: 11, uex_category_id: 1 }, { id: 12, uex_category_id: 2 }, { id: 13, uex_category_id: 3 }],
    };
    const builder = (table: string) => {
        let verb = 'select';
        const failed = () => ({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint quartermaster_platform_categories_secret_key', details: 'Key (x)=(y) already exists.', hint: 'h' } });
        const b: Record<string, unknown> = {
            select: () => b, update: () => { verb = 'update'; return b; }, insert: () => { verb = 'insert'; return b; }, upsert: () => { verb = 'upsert'; return b; },
            eq: () => b, in: () => b, order: () => b, limit: () => b,
            single: async () => ({ data: null, error: null }),
            maybeSingle: async () => ({ data: null, error: null }),
            then: (res: (v: unknown) => unknown) => {
                if (verb !== 'select' && h.writesFail) return Promise.resolve(failed()).then(res);
                if (verb === 'select' && table === 'quartermaster_platform_categories' && h.lookupFails) return Promise.resolve(failed()).then(res);
                return Promise.resolve({ data: rows[table] ?? [], error: null, count: 0 }).then(res);
            },
        };
        return b;
    };
    return {
        supabase: { from: (t: string) => builder(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

import { syncPlatformItemCatalog, syncPlatformItemAttributes } from '../lib/db/quartermaster';

beforeEach(() => { h.lines = []; h.writesFail = false; h.lookupFails = false; });

describe('the item catalogue sync speaks in our words', () => {
    it('items: a failed category is counted with our words (and our status), never the service\'s; the log holds the id and status or code', async () => {
        const out = await syncPlatformItemCatalog({ cursorCategoryId: 0, chunkSize: 10 });
        expect(out.fetchErrors).toEqual([
            { categoryId: 1, categoryName: 'Armor', message: 'No response from the catalogue service for this category.' },
            { categoryId: 2, categoryName: 'Weapons', message: 'No response from the catalogue service for this category. Status 503.' },
        ]);
        expect(JSON.stringify(out)).not.toContain('UPSTREAM-WORDS');
        expect(JSON.stringify(h.lines)).not.toContain('UPSTREAM-WORDS');
        expect(h.lines.filter((l) => l.msg === 'item category fetch failed').map((l) => l.fields)).toEqual([
            { categoryId: 1, status: null, code: 'Error' },
            { categoryId: 2, status: 503, code: 'Error' },
        ]);
    });

    it('attributes: the same, a network code carried as a code', async () => {
        const out = await syncPlatformItemAttributes({ cursorCategoryId: 0, chunkSize: 10 });
        expect(out.fetchErrors).toEqual([
            { categoryId: 1, categoryName: 'Armor', message: 'No response from the catalogue service for this category.' },
            { categoryId: 2, categoryName: 'Weapons', message: 'No response from the catalogue service for this category. Status 502.' },
        ]);
        expect(JSON.stringify(out)).not.toContain('UPSTREAM-WORDS');
        expect(JSON.stringify(h.lines)).not.toContain('UPSTREAM-WORDS');
        expect(h.lines.filter((l) => l.msg === 'item attributes category fetch failed').map((l) => l.fields)).toEqual([
            { categoryId: 1, status: null, code: 'ECONNRESET' },
            { categoryId: 2, status: 502, code: 'Error' },
        ]);
    });
});

// The category writes and the lookup that fail log our label and the code, never the database's words.
describe("the catalogue's own writes speak in our words", () => {
    it('each category update that fails: our label, the category and the code', async () => {
        h.writesFail = true;
        await syncPlatformItemCatalog({ cursorCategoryId: null, chunkSize: 10 });
        expect(JSON.stringify(h.lines)).not.toContain(DB_WORDS);
        expect(h.lines.filter((l) => l.msg === 'platform category update failed').map((l) => l.fields)).toEqual([
            { uexCategoryId: 1, code: '23505' }, { uexCategoryId: 2, code: '23505' }, { uexCategoryId: 3, code: '23505' },
        ]);
    });

    it('the category lookup that fails: our label and the code, and the sync stops', async () => {
        h.lookupFails = true;
        await expect(syncPlatformItemCatalog({ cursorCategoryId: 0, chunkSize: 10 })).rejects.toThrow(/item sync aborted/);
        expect(JSON.stringify(h.lines)).not.toContain(DB_WORDS);
        expect(h.lines.filter((l) => l.msg === 'platform category FK lookup failed').map((l) => l.fields)).toEqual([{ code: '23505' }]);
    });
});
