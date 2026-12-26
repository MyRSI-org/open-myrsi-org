// Joining two entries of a list: whatever named the one that goes names the one that stays, and nothing is deleted before all of it is moved.
import { beforeEach, expect, it, vi } from 'vitest';
import { clientOf, makeWorld, type Row } from './fixtures/wikiWorld';

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World, breaks: '' }));
vi.mock('../lib/supabaseServer', () => ({
    supabase: { from: (table: string) => {
        const q = (clientOf(h.world) as unknown as { from: (t: string) => Record<string, unknown> }).from(table);
        const [name, verb] = h.breaks.split(' ');
        if (name === table && verb) q[verb] = () => { const no: Record<string, unknown> = { eq: () => no, neq: () => no, then: (f: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014' } }).then(f) }; return no; };
        return q;
    } },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

const { moveNames, pagesUsing } = await import('../lib/listJoins');
const { mergePlatformShips } = await import('../lib/db/fleet');
const { mergePlatformItems } = await import('../lib/db/quartermaster');
const { mergePlatformCommodities } = await import('../lib/db/warehouse');
const KEEP = 1, GONE = 2, OTHER = 3;
const table = (name: string) => h.world.tables[name] as Row[];
const mats = (column: string): Row[] => [
    { id: 1, blueprint_id: 10, [column]: KEEP, quantity: 5 }, { id: 2, blueprint_id: 10, [column]: GONE, quantity: 3 },
    { id: 3, blueprint_id: 11, [column]: GONE, quantity: 7 }, { id: 4, blueprint_id: 12, [column]: OTHER, quantity: 9 },
];
const pair = [{ id: KEEP, name: 'One', source: 'platform' }, { id: GONE, name: 'Two', source: 'platform' }, { id: OTHER, name: 'Three', source: 'platform' }];
beforeEach(() => {
    h.breaks = '';
    h.world = makeWorld({
        platform_ships: structuredClone(pair), quartermaster_catalog: structuredClone(pair), warehouse_platform_commodities: structuredClone(pair),
        user_ships: [], operation_participants: [], quartermaster_inventory: [], quartermaster_levels: [], warehouse_catalog: [],
        operation_ship_slots: [{ id: 1, ship_id: GONE }, { id: 2, ship_id: OTHER }],
        operation_templates: [
            { id: 1, payload: { title: 'Patrol', elements: [{ name: 'A', shipId: GONE }, { name: 'B', shipId: OTHER }] } },
            { id: 2, payload: { title: 'Haul', elements: [{ name: 'A', shipId: OTHER }] } }, { id: 3, payload: null },
        ],
        blueprints: [{ id: 10, qm_catalog_id: GONE }, { id: 11, qm_catalog_id: OTHER }], blueprint_requests: [{ id: 1, qm_catalog_id: GONE }],
        blueprint_materials: [],
        marketplace_listing_considerations: [{ id: 1, qm_catalog_id: GONE, commodity_id: null }, { id: 2, qm_catalog_id: null, commodity_id: GONE }],
        marketplace_contract_considerations: [{ id: 1, qm_catalog_id: GONE, commodity_id: null }, { id: 2, qm_catalog_id: null, commodity_id: GONE }],
        logistics_supply_asks: [{ id: 1, qm_catalog_id: GONE, status: 'closed' }],
    } as Record<string, Row[]>);
});

it('ships: the seats of an operation and the elements of a saved template name the one that stays', async () => {
    await mergePlatformShips(KEEP, GONE);
    expect(table('operation_ship_slots').map((r) => r.ship_id)).toEqual([KEEP, OTHER]);
    expect(table('operation_templates')[0].payload).toEqual({ title: 'Patrol', elements: [{ name: 'A', shipId: KEEP }, { name: 'B', shipId: OTHER }] });
    expect(table('operation_templates')[1].payload).toEqual({ title: 'Haul', elements: [{ name: 'A', shipId: OTHER }] });
    expect(table('platform_ships').map((r) => r.id)).toEqual([KEEP, OTHER]);
});
it('items: blueprints, trades and the requests that are over; a blueprint that names both has one line with their sum', async () => {
    h.world.tables.blueprint_materials = mats('qm_catalog_id');
    await mergePlatformItems(KEEP, GONE);
    expect(table('blueprint_materials')).toEqual([
        { id: 1, blueprint_id: 10, qm_catalog_id: KEEP, quantity: 8 }, { id: 3, blueprint_id: 11, qm_catalog_id: KEEP, quantity: 7 }, { id: 4, blueprint_id: 12, qm_catalog_id: OTHER, quantity: 9 },
    ]);
    for (const name of ['blueprint_requests', 'logistics_supply_asks']) expect(table(name).map((r) => r.qm_catalog_id), name).toEqual([KEEP]);
    expect(table('blueprints').map((r) => r.qm_catalog_id)).toEqual([KEEP, OTHER]);
    for (const name of ['marketplace_listing_considerations', 'marketplace_contract_considerations']) expect(table(name).map((r) => [r.qm_catalog_id, r.commodity_id]), name).toEqual([[KEEP, null], [null, GONE]]);
});
it('commodities: blueprints and trades', async () => {
    h.world.tables.blueprint_materials = mats('platform_commodity_id');
    await mergePlatformCommodities(KEEP, GONE);
    expect(table('blueprint_materials').map((r) => [r.blueprint_id, r.platform_commodity_id, r.quantity])).toEqual([[10, KEEP, 8], [11, KEEP, 7], [12, OTHER, 9]]);
    for (const name of ['marketplace_listing_considerations', 'marketplace_contract_considerations']) expect(table(name).map((r) => [r.qm_catalog_id, r.commodity_id]), name).toEqual([[GONE, null], [null, KEEP]]);
    expect(table('warehouse_platform_commodities').map((r) => r.id)).toEqual([KEEP, OTHER]);
});
it('one that stopped half way leaves both entries, and joining them again finishes it without adding twice', async () => {
    h.world.tables.blueprint_materials = mats('platform_commodity_id');
    for (const breaks of ['blueprint_materials delete', 'marketplace_listing_considerations update']) {
        h.breaks = breaks;
        await expect(mergePlatformCommodities(KEEP, GONE), breaks).rejects.toThrow('both entries are still there');
        expect(table('warehouse_platform_commodities')).toHaveLength(3);
    }
    h.breaks = '';
    await mergePlatformCommodities(KEEP, GONE);
    expect(table('blueprint_materials').map((r) => r.quantity)).toEqual([8, 7, 9]);
});
it('an amount never passes what a line may hold', async () => {
    h.world.tables.blueprint_materials = [{ id: 1, blueprint_id: 10, qm_catalog_id: KEEP, quantity: 900_000 }, { id: 2, blueprint_id: 10, qm_catalog_id: GONE, quantity: 900_000 }];
    await moveNames('items', KEEP, GONE);
    expect(table('blueprint_materials').map((r) => r.quantity)).toEqual([1_000_000]);
});
it('where an entry is in use: each page once, and none for one that is not', async () => {
    h.world.tables.operation_participants = [{ id: 'p', ship_id: GONE }];
    expect(await pagesUsing('ships', GONE)).toEqual(['Operations']);
    expect(await pagesUsing('ships', KEEP)).toEqual([]);
    expect(await pagesUsing('items', GONE)).toEqual(['Blueprints']);
});
