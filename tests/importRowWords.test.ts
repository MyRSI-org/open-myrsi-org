import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The imports' per-row errors: a row the database refused is answered in fixed words
// =============================================================================
// Four actions (admin:bulk_import_specializations, _certifications, _commendations and warehouse:import_catalog) answer 200 with
// an errors list the screen draws as it comes, so no catch and no isOpaqueServerError stands between the database's own text and
// the browser. The page a proxy puts in front of the project comes back from supabase-js as a plain { message: <the whole page> }.

const ORG = '11111111-1111-4111-8111-111111111111';
const PAGE = { message: '<!DOCTYPE html><html><head><title>probe.supabase.co | 522: Connection timed out</title></head></html>' };
const CONSTRAINT = { message: 'duplicate key value violates unique constraint "certifications_org_name_key"', code: '23505', details: 'Key (organization_id, name) exists', hint: null };
const WORDS = 'This row could not be saved.';

type Verb = 'select' | 'insert' | 'update';
const h = vi.hoisted(() => ({
    rows: [] as Array<Record<string, unknown>>,
    errors: {} as Partial<Record<string, unknown>>,
    throws: {} as Partial<Record<string, unknown>>,
    stock: null as unknown,
    logged: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer', () => {
    const from = (table: string) => {
        let verb: Verb = 'select';
        const b: Record<string, unknown> = {};
        for (const m of ['eq', 'in', 'is', 'order', 'limit', 'select', 'single', 'maybeSingle']) b[m] = () => b;
        for (const m of ['insert', 'update'] as const) b[m] = () => { verb = m; return b; };
        b.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve().then(() => {
            if (table === 'warehouse_stock') {
                if (h.stock) throw h.stock;
                return { data: [], error: null, count: 0 };
            }
            if (h.throws[verb]) throw h.throws[verb];
            const error = h.errors[verb] ?? null;
            return { data: error ? null : verb === 'select' ? h.rows : { id: 9, name: 'Ore', quality_label: null }, error };
        }).then(ok, no);
        return b;
    };
    return {
        supabase: { from, rpc: async () => ({ data: null, error: null }) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/log', () => {
    const log: Record<string, unknown> = {
        debug: () => {}, info: () => {}, warn: () => {},
        error: (_msg: string, fields: Record<string, unknown>) => { h.logged.push(fields); },
        child: () => log,
    };
    return { log };
});

import { bulkUpsertAchievements } from '../lib/db/system';
import { bulkUpsertWarehouseCatalog } from '../lib/db/warehouse';

beforeEach(() => { h.rows = []; h.errors = {}; h.throws = {}; h.stock = null; h.logged = []; });

type Answer = { inserted: number; updated: number; errors: Array<{ index: number; name?: string; reason: string }> };
/** Every row refused: the fixed words alone, nothing counted as saved, the database's error in the log. */
const refused = (out: Answer, names: string[], error: unknown) => {
    expect(out.errors).toEqual(names.map((name, index) => ({ index, name, reason: WORDS })));
    expect([out.inserted, out.updated]).toEqual([0, 0]);
    expect(JSON.stringify(out)).not.toMatch(/supabase|DOCTYPE|constraint|_key/i);
    expect(h.logged.map((f) => f.err)).toContain(error);
};
const FAULTS: Array<[string, { message: string }]> = [['the page in front of the project', PAGE], ['a constraint', CONSTRAINT]];

describe.each(['specializations', 'certifications', 'commendations'] as const)('bulkUpsertAchievements, %s', (kind) => {
    const items = [{ name: 'Pilot I', description: 'new' }, { name: 'Pilot II', description: 'new' }];
    const names = ['Pilot I', 'Pilot II'];
    const run = () => bulkUpsertAchievements(kind, items, ORG, 0, 50);
    const stored = () => names.map((name, i) => ({ id: i + 1, name, description: 'old', icon: null, image_url: null }));

    it.each(FAULTS)('the lookup failed (%s)', async (_what, error) => {
        h.errors.select = error;
        refused(await run(), names, error);
        expect(h.logged).toHaveLength(1);
    });
    it.each(FAULTS)('an insert failed (%s)', async (_what, error) => {
        h.errors.insert = error;
        refused(await run(), names, error);
    });
    it.each(FAULTS)('an update failed (%s)', async (_what, error) => {
        h.rows = stored();
        h.errors.update = error;
        refused(await run(), names, error);
    });
    it('a write that threw (an engine error, a library value)', async () => {
        for (const thrown of [new TypeError('fetch failed for probe.supabase.co'), PAGE]) {
            h.throws = { insert: thrown };
            refused(await run(), names, thrown);
        }
    });
    it('rows that saved are counted, with no error', async () => {
        expect(await run()).toMatchObject({ inserted: 2, updated: 0, errors: [] });
        h.rows = stored();
        expect(await run()).toMatchObject({ inserted: 0, updated: 2, errors: [] });
    });
});

describe('bulkUpsertWarehouseCatalog', () => {
    const items = (archived = false) => [
        { name: 'Ore', category: 'ore', unit: 'SCU', archived },
        { name: 'Gold', category: 'ore', unit: 'SCU', archived },
    ];
    const names = ['Ore', 'Gold'];
    const run = (archived = false) => bulkUpsertWarehouseCatalog(ORG, items(archived));
    const stored = () => names.map((name, i) => ({ id: i + 1, name, category: 'ore', quality_label: null, unit: 'u', description: null, archived_at: null }));

    it.each(FAULTS)('an insert failed (%s)', async (_what, error) => {
        h.errors.insert = error;
        refused(await run(), names, error);
    });
    it.each(FAULTS)('an update failed (%s)', async (_what, error) => {
        h.rows = stored();
        h.errors.update = error;
        refused(await run(), names, error);
    });
    it('a write that threw (an engine error, a library value)', async () => {
        for (const thrown of [new TypeError('fetch failed for probe.supabase.co'), PAGE]) {
            h.throws = { insert: thrown };
            refused(await run(), names, thrown);
        }
    });
    it('a refusal in our own words keeps them (an archive whose asks could not be closed)', async () => {
        h.rows = stored();
        h.stock = new Error('This commodity has too many stock rows to archive.');
        const out = await run(true);
        expect(out.errors.map((e) => e.reason)).toEqual(Array(2).fill('This commodity has too many stock rows to archive.'));
    });
    it('rows that saved are counted, with no error', async () => {
        expect(await run()).toMatchObject({ inserted: 2, updated: 0, errors: [] });
        h.rows = stored();
        expect(await run()).toMatchObject({ inserted: 0, updated: 2, errors: [] });
    });
});
