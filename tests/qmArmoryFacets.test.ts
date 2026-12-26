import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Quartermaster armoury facets + item-info projection
// =============================================================================
// Two invariants under test:
//  1. READ-PARITY — listInventory and listInventoryCount must apply IDENTICAL
//     filters for the same opts, or the paginator total desyncs from the page
//     (the class of bug commit 0455bac fixed). We record the filter chain each
//     issues against quartermaster_inventory and assert they match.
//  2. getArmoryFacets — org-scoped + archive-excluded distinct facet
//     values, with numeric size ordering, and custom (catalog-less) rows
//     excluded whenever a facet is active (inner-join semantics).
//
// Behaviour-true Supabase stub with dotted-path support so an embedded-column
// filter (.eq('catalog.subcategory', …)) resolves against a nested `catalog`
// object exactly as the real INNER-join filter would.

const h = vi.hoisted(() => {
    const state = { rows: {} as Record<string, Array<Record<string, unknown>>> };
    const calls: Array<{ table: string; preds: string[]; select: string; count: boolean }> = [];

    const getPath = (row: Record<string, unknown>, col: string): unknown => {
        if (!col.includes('.')) return row[col];
        return col.split('.').reduce<unknown>(
            (acc, k) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[k] : undefined),
            row,
        );
    };

    type Pred = { op: 'eq' | 'is' | 'in' | 'ilike' | 'or' | 'contains'; col: string; val: unknown };
    const matchPred = (row: Record<string, unknown>, p: Pred): boolean => {
        if (p.op === 'or' || p.op === 'contains') return true; // not row-simulated; recorded for parity assertions
        const v = getPath(row, p.col);
        if (p.op === 'eq') return String(v) === String(p.val);
        if (p.op === 'in') return (p.val as unknown[]).map(String).includes(String(v));
        if (p.op === 'is') return p.val === null ? (v === null || v === undefined) : v === p.val;
        // ilike — %term% substring, case-insensitive (matches PostgREST semantics enough)
        const pat = String(p.val).replace(/%/g, '').toLowerCase();
        return typeof v === 'string' && v.toLowerCase().includes(pat);
    };

    function makeBuilder(table: string) {
        const preds: Pred[] = [];
        let selectStr = '';
        let countMode = false;
        let headMode = false;
        // The facet scan is keyset-paged newest id first, so the stub keeps the order it is asked for.
        let byId: 'asc' | 'desc' | null = null;
        const settle = () => {
            const rows = (state.rows[table] || []).filter((r) => preds.every((p) => matchPred(r, p)));
            return byId === null ? rows : [...rows].sort((a, b) => (byId === 'asc' ? 1 : -1) * (Number(a.id) - Number(b.id)));
        };
        const record = () => calls.push({
            table,
            preds: preds.map((p) => `${p.op}:${p.col}=${String(p.val)}`),
            select: selectStr,
            count: countMode,
        });
        const builder: any = {
            select: (cols?: unknown, opts?: { head?: boolean; count?: string }) => {
                selectStr = String(cols ?? '');
                if (opts && (opts.head || opts.count)) countMode = true;
                // PostgREST: `{ count: 'exact' }` without `head` answers the rows AND the count.
                if (opts?.head) headMode = true;
                return builder;
            },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return builder; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return builder; },
            ilike: (col: string, val: unknown) => { preds.push({ op: 'ilike', col, val }); return builder; },
            not: () => builder,
            or: (val: unknown) => { preds.push({ op: 'or', col: '', val }); return builder; },
            contains: (col: string, val: unknown) => { preds.push({ op: 'contains', col, val: JSON.stringify(val) }); return builder; },
            order: (col: string, opts?: { ascending?: boolean }) => { if (col === 'id') byId = opts?.ascending === false ? 'desc' : 'asc'; return builder; },
            limit: () => builder,
            range: () => builder,
            single: async () => { record(); return { data: settle()[0] ?? null, error: null }; },
            maybeSingle: async () => { record(); return { data: settle()[0] ?? null, error: null }; },
            then: (resolve: (v: unknown) => unknown) => {
                record();
                const data = settle();
                if (countMode && !headMode) return resolve({ data, count: data.length, error: null });
                return resolve(countMode ? { data: null, count: data.length, error: null } : { data, error: null });
            },
        };
        return builder;
    }

    const supabaseStub = {
        from: (t: string) => makeBuilder(t),
        channel: () => ({ httpSend: async () => ({}) }),
        removeChannel: () => undefined,
    };
    return { state, calls, supabaseStub };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
}));

import { listInventory, listInventoryCount, getArmoryFacets } from '../lib/db/quartermaster';

const ORG = '123e4567-e89b-42d3-a456-426614174000';
const FOREIGN = '99999999-e89b-42d3-a456-426614174000';

// Predicate chain the given function issues against quartermaster_inventory,
// with the org-scope prefix stripped so the comparison is about the FILTERS.
const invCallPreds = (): string[] => {
    const c = h.calls.filter((x) => x.table === 'quartermaster_inventory');
    expect(c).toHaveLength(1);
    return c[0].preds;
};

beforeEach(() => {
    h.state.rows = {};
    h.calls.length = 0;
});

describe('read-parity: listInventory and listInventoryCount apply identical filters', () => {
    // No inventory rows ⇒ listInventory returns [] after the first query (no
    // movement/issuance follow-ups), so each fn issues exactly one inventory call.
    const parity = async (opts: Parameters<typeof listInventory>[1]) => {
        h.calls.length = 0;
        await listInventory(ORG, opts);
        const listPreds = invCallPreds();
        h.calls.length = 0;
        await listInventoryCount(ORG, opts);
        const countPreds = invCallPreds();
        expect(countPreds).toEqual(listPreds);
        return listPreds;
    };

    it('single facet (type)', async () => {
        const preds = await parity({ subcategory: 'Power Plant' });
        expect(preds).toContain('eq:catalog.subcategory=Power Plant');
        expect(preds).toContain('eq:is_archived=false');
    });

    it('multiple facets + kind + size', async () => {
        const preds = await parity({ subcategory: 'Cooler', sizeLabel: '2', manufacturer: 'Aegis', itemKind: 'vehicle' });
        expect(preds).toContain('eq:catalog.subcategory=Cooler');
        expect(preds).toContain('eq:catalog.size_label=2');
        expect(preds).toContain('eq:catalog.company_name=Aegis');
        expect(preds).toContain('eq:catalog.is_vehicle_item=true');
    });

    it('facet + valid search resolves to a catalog-name ILIKE on both', async () => {
        const preds = await parity({ subcategory: 'Cooler', search: 'rifle' });
        expect(preds).toContain('ilike:catalog.name=%rifle%');
    });

    it('facet + garbage search matches nothing on both (id.eq.0)', async () => {
        const preds = await parity({ subcategory: 'Cooler', search: '%%%' });
        expect(preds).toContain('eq:id=0');
        expect(preds.some((p) => p.startsWith('ilike:'))).toBe(false);
    });

    it('includeArchived drops the is_archived filter on both', async () => {
        const preds = await parity({ subcategory: 'Cooler', includeArchived: true });
        expect(preds.some((p) => p.startsWith('eq:is_archived'))).toBe(false);
    });

    it('personal kind filters is_vehicle_item=false on both', async () => {
        const preds = await parity({ itemKind: 'personal' });
        expect(preds).toContain('eq:catalog.is_vehicle_item=false');
    });

    it('JSONB attribute facet applies a containment filter on both', async () => {
        const preds = await parity({ attributes: { Grade: 'A', Class: 'Military' } });
        expect(preds).toContain('contains:catalog.attributes={"Grade":"A","Class":"Military"}');
    });

    it('attribute facet + column facet combine on both', async () => {
        const preds = await parity({ subcategory: 'Power Plant', attributes: { Grade: 'B' } });
        expect(preds).toContain('eq:catalog.subcategory=Power Plant');
        expect(preds).toContain('contains:catalog.attributes={"Grade":"B"}');
    });
});

describe('facet filtering excludes custom (catalog-less) rows and keeps count==page', () => {
    const seedMixedStock = () => {
        const base = { location_id: null, custom_name: null, condition: 'pristine', is_archived: false, catalog_id: 1 };
        h.state.rows.quartermaster_inventory = [
            { ...base, id: 1, organization_id: ORG, catalog: { id: 11, slug: 'pp', name: 'Aegis PP', category: 'component', subcategory: 'Power Plant', thumbnail_url: null, size_label: '2', company_name: 'Aegis', is_vehicle_item: true, quality: 1 } },
            { ...base, id: 2, organization_id: ORG, catalog: { id: 12, slug: 'cool', name: 'MISC Cooler', category: 'component', subcategory: 'Cooler', thumbnail_url: null, size_label: '1', company_name: 'MISC', is_vehicle_item: true, quality: 1 } },
            // Free-text custom row: no catalog embed — must be excluded by any facet.
            { ...base, id: 3, organization_id: ORG, catalog_id: null, custom_name: 'Improvised kit', catalog: null },
        ];
        h.state.rows.quartermaster_inventory_movements = [];
        h.state.rows.quartermaster_issuances = [];
    };

    it('a type facet returns only the matching catalogued row', async () => {
        seedMixedStock();
        const items = await listInventory(ORG, { subcategory: 'Power Plant' });
        expect(items.map((i) => i.id)).toEqual([1]);
        const count = await listInventoryCount(ORG, { subcategory: 'Power Plant' });
        expect(count).toBe(items.length);
    });

    it('a facet excludes the custom (catalog-less) row entirely', async () => {
        seedMixedStock();
        // itemKind=personal ⇒ is_vehicle_item=false; both catalogued rows are
        // vehicle items and the custom row has no catalog ⇒ nothing matches.
        const items = await listInventory(ORG, { itemKind: 'personal' });
        expect(items).toHaveLength(0);
        const count = await listInventoryCount(ORG, { itemKind: 'personal' });
        expect(count).toBe(0);
    });
});

describe("category 'misc' still surfaces free-text custom (catalog-less) stock", () => {
    it('builds an OR with the catalog-less branch + misc catalog ids, identical on list and count', async () => {
        h.state.rows.quartermaster_catalog = [
            { id: 77, organization_id: null, category: 'misc', name: 'Ration Pack' },
            { id: 88, organization_id: ORG, category: 'weapon', name: 'Custom Rifle' }, // not misc ⇒ excluded
        ];
        h.calls.length = 0;
        await listInventory(ORG, { category: 'misc' });
        const listInv = h.calls.filter((c) => c.table === 'quartermaster_inventory');
        expect(listInv).toHaveLength(1);
        const listOr = listInv[0].preds.find((p) => p.startsWith('or:'));
        expect(listOr).toBeDefined();
        expect(listOr).toContain('catalog_id.is.null');   // catalog-less custom rows re-included
        expect(listOr).toContain('catalog_id.in.(77)');   // + the misc catalog row
        expect(listOr).not.toContain('88');               // not the weapon row

        h.calls.length = 0;
        await listInventoryCount(ORG, { category: 'misc' });
        const countInv = h.calls.filter((c) => c.table === 'quartermaster_inventory');
        expect(countInv).toHaveLength(1);
        expect(countInv[0].preds).toEqual(listInv[0].preds); // read-parity
    });

    it('misc + an attribute facet takes the INNER path (custom rows correctly excluded)', async () => {
        h.calls.length = 0;
        await listInventory(ORG, { category: 'misc', manufacturer: 'Aegis' });
        const inv = h.calls.filter((c) => c.table === 'quartermaster_inventory');
        expect(inv).toHaveLength(1);
        expect(inv[0].preds.some((p) => p.startsWith('or:'))).toBe(false); // no catalog-less OR branch
        expect(inv[0].preds).toContain('eq:catalog.category=misc');
        expect(inv[0].preds).toContain('eq:catalog.company_name=Aegis');
    });
});

describe('getArmoryFacets', () => {
    beforeEach(() => {
        h.state.rows.quartermaster_inventory = [
            { id: 1, organization_id: ORG, is_archived: false, catalog: { subcategory: 'Cooler', size_label: '2', company_name: 'MISC', is_vehicle_item: true } },
            { id: 2, organization_id: ORG, is_archived: false, catalog: { subcategory: 'Power Plant', size_label: '10', company_name: 'Aegis', is_vehicle_item: true } },
            { id: 3, organization_id: ORG, is_archived: false, catalog: { subcategory: 'Cooler', size_label: '1', company_name: 'Aegis', is_vehicle_item: false } },
            // Archived — must be excluded.
            { id: 4, organization_id: ORG, is_archived: true, catalog: { subcategory: 'Quantum Drive', size_label: '3', company_name: 'Juno', is_vehicle_item: true } },
            // Foreign org — must be excluded.
            { id: 5, organization_id: FOREIGN, is_archived: false, catalog: { subcategory: 'Shield', size_label: '4', company_name: 'Basilisk', is_vehicle_item: true } },
        ];
    });

    it('returns distinct, sorted facet values scoped to the org and non-archived stock', async () => {
        const f = await getArmoryFacets(ORG);
        expect(f.types).toEqual(['Cooler', 'Power Plant']);       // distinct + alpha, no Quantum Drive / Shield
        expect(f.manufacturers).toEqual(['Aegis', 'MISC']);        // no Juno / Basilisk
        expect(f.sizes).toEqual(['1', '2', '10']);                 // NUMERIC order, not lexical ('10' last)
        expect(f.hasVehicle).toBe(true);
        expect(f.hasPersonal).toBe(true);                          // row 3 is is_vehicle_item:false
    });

    it('includeArchived widens the scan to archived stock', async () => {
        const f = await getArmoryFacets(ORG, { includeArchived: true });
        expect(f.types).toContain('Quantum Drive');
    });

    it('collects distinct values for curated attribute keys, ignoring non-curated ones', async () => {
        h.state.rows.quartermaster_inventory = [
            { id: 1, organization_id: ORG, is_archived: false, catalog: { subcategory: 'Power Plant', size_label: '2', company_name: 'Aegis', is_vehicle_item: true, attributes: { Grade: 'A', Class: 'Military', Mass: '280' } } },
            { id: 2, organization_id: ORG, is_archived: false, catalog: { subcategory: 'Power Plant', size_label: '1', company_name: 'MISC', is_vehicle_item: true, attributes: { Grade: 'C', Class: 'Civilian' } } },
            { id: 3, organization_id: ORG, is_archived: false, catalog: { subcategory: 'Torso', size_label: null, company_name: 'RSI', is_vehicle_item: false, attributes: { 'Armor Class': 'Heavy' } } },
        ];
        const f = await getArmoryFacets(ORG);
        expect(f.attributes.Grade).toEqual(['A', 'C']);
        expect(f.attributes.Class).toEqual(['Civilian', 'Military']);
        expect(f.attributes['Armor Class']).toEqual(['Heavy']);
        expect(f.attributes.Mass).toBeUndefined();              // non-curated key excluded
        expect(f.attributes['Weapon Class']).toBeUndefined();   // no in-stock values ⇒ key omitted
    });
});
