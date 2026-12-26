// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// v16 Events, the week after: a TAKEN patch day's page carries two counts for every reader of the page, through the real
// readEventDetail over the events fake.
//   - zeroed: exactly the era's own `era_wipe` rows in the two ledgers (never another era's, another reason's or another org's);
//   - backAtLevel: the levels at live places (a commodity's on a live catalogue line too) less 019 logistics_short's exact total;
//   - only the two keys, for a plain operations:view member as for a manager; no section on an event, on a names page, once a
//     newer era has begun, or with neither store on; a store switched off is not counted;
//   - A count that could not be taken is null, never 0, and the page still stands.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/eventsDb')).supabaseServerMock());
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/eventsWorld')).notificationsMock());
vi.mock('../lib/db/notificationRooms', async () => (await import('./fixtures/eventsWorld')).roomsMock());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/eventsWorld')).holdersMock());
vi.mock('../lib/db/alliances/terms', async () => (await import('./fixtures/eventsWorld')).termsMock());
vi.mock('../lib/db/alliances/reads/partners', async () => (await import('./fixtures/eventsWorld')).partnersMock());

const { ORG, M, db, eventRow, resetWorld, viewer, manager, future } = await import('./fixtures/eventsWorld');
const { readEventDetail } = await import('../lib/db/events');
const { invalidateFeatureCache } = await import('../lib/db/common');

const ELSEWHERE = '99999999-9999-4999-8999-999999999999';
const ERA = 7;
const PATCH = eventRow({ kind: 'patch_day', title: 'Alpha 4.2 patch day', place_label: null, patch_label: 'Alpha 4.2', offer_state: 'taken', era_id: ERA, starts_at: future(-48), posted_by: null });
const on = { logistics: { enabled: true }, quartermaster: { enabled: true }, warehouse: { enabled: true } };

let n = 0;
const move = (table: 'quartermaster_inventory_movements' | 'warehouse_movements', over: Record<string, unknown> = {}) =>
    ({ id: `m${++n}`, organization_id: ORG, era_id: ERA, reason: 'era_wipe', delta: -5, [table === 'warehouse_movements' ? 'stock_id' : 'inventory_id']: n, ...over });
const shortTotal: Record<string, number> = {};

beforeEach(() => {
    resetWorld({
        org_events: [{ ...PATCH }],
        org_eras: [
            { id: 3, organization_id: ORG, number: 2, reversed_at: null },
            { id: ERA, organization_id: ORG, number: 3, reversed_at: null },
            // A later era undone does not end the week after.
            { id: 9, organization_id: ORG, number: 4, reversed_at: future(-1) },
            { id: 50, organization_id: ELSEWHERE, number: 9, reversed_at: null },
        ],
        quartermaster_inventory_movements: [
            move('quartermaster_inventory_movements'), move('quartermaster_inventory_movements'), move('quartermaster_inventory_movements'),
            move('quartermaster_inventory_movements', { era_id: 3 }),
            move('quartermaster_inventory_movements', { reason: 'era_restore' }),
            move('quartermaster_inventory_movements', { organization_id: ELSEWHERE }),
            move('quartermaster_inventory_movements', { reason: 'issue', era_id: null }),
        ],
        warehouse_movements: [move('warehouse_movements'), move('warehouse_movements', { era_id: 3 })],
        quartermaster_locations: [
            { id: 1, organization_id: ORG, archived_at: null },
            { id: 2, organization_id: ORG, archived_at: future(-100) },
        ],
        warehouse_catalog: [
            { id: 1, organization_id: ORG, archived_at: null },
            { id: 2, organization_id: ORG, archived_at: future(-100) },
        ],
        quartermaster_levels: [
            { id: 1, organization_id: ORG, location_id: 1, min_level: 4 },
            { id: 2, organization_id: ORG, location_id: 1, min_level: 2 },
            { id: 3, organization_id: ORG, location_id: 1, min_level: 9 },
            // At an archived place: logistics_short never counts it, so neither does the week after.
            { id: 4, organization_id: ORG, location_id: 2, min_level: 1 },
            { id: 5, organization_id: ELSEWHERE, location_id: 1, min_level: 1 },
        ],
        warehouse_stock: [
            { id: 1, organization_id: ORG, location_id: 1, catalog_id: 1, min_level: 10 },
            { id: 2, organization_id: ORG, location_id: 1, catalog_id: 1, min_level: 20 },
            { id: 3, organization_id: ORG, location_id: 1, catalog_id: 1, min_level: null },
            { id: 4, organization_id: ORG, location_id: 1, catalog_id: 2, min_level: 5 },
            { id: 5, organization_id: ORG, location_id: 2, catalog_id: 1, min_level: 5 },
        ],
    });
    db.tables.organizations[0].features = { ...on };
    invalidateFeatureCache(ORG);
    shortTotal.kit = 1;
    shortTotal.commodity = 1;
    db.rpcs.logistics_short = (args) => {
        if (args.p_org !== ORG) return { data: [], error: null };
        const total = shortTotal[String(args.p_kind)];
        return { data: total > 0 ? [{ ref_id: 1, place_id: 1, place_name: 'x', catalog_id: null, item_name: 'x', unit: null, held: 0, min_level: 1, total }] : [], error: null };
    };
});

const detail = (v = viewer(M.none), after?: number) => readEventDetail(ORG, v, PATCH.id, after);

describe('the two counts', () => {
    it("zeroed is exactly this era's era_wipe rows in both ledgers; back at level is the live levels less the short total", async () => {
        const d = await detail();
        // Kit: 3 of this era's wipes; commodities: 1. Kit levels at live places: 3, 1 short. Commodity levels on a live place and line: 2, 1 short.
        expect(d?.weekAfter).toEqual({ zeroed: 4, backAtLevel: 3 });
    });

    it('every reader of the page gets the same two keys and nothing more, a plain member as a manager', async () => {
        const plain = await detail(viewer(M.none));
        const boss = await detail(manager());
        expect(Object.keys(plain?.weekAfter ?? {}).sort()).toEqual(['backAtLevel', 'zeroed']);
        expect(boss?.weekAfter).toEqual(plain?.weekAfter);
    });

    it('nothing short: every live level is back', async () => {
        shortTotal.kit = 0;
        shortTotal.commodity = 0;
        expect((await detail())?.weekAfter).toEqual({ zeroed: 4, backAtLevel: 5 });
    });

    it('the rpc is asked for one row of each store, this org', async () => {
        await detail();
        const asked = db.calls.filter((c) => c.table === 'rpc:logistics_short').map((c) => c.filters.join('&')).sort();
        expect(asked).toEqual([`p_org=${ORG}&p_kind=commodity&p_limit=1`, `p_org=${ORG}&p_kind=kit&p_limit=1`]);
    });
});

describe('when there is no week after', () => {
    it('an ordinary event carries no week after', async () => {
        const ev = eventRow({ title: 'Pub night' });
        db.tables.org_events.push(ev);
        const d = await readEventDetail(ORG, viewer(M.none), ev.id);
        expect(d).not.toBeNull();
        expect(d && 'weekAfter' in d).toBe(false);
    });

    it('a names page (goingAfter) carries none and reads none', async () => {
        const d = await detail(viewer(M.none), 100);
        expect(d && 'weekAfter' in d).toBe(false);
        expect(db.calls.some((c) => c.table === 'org_eras' || c.table === 'rpc:logistics_short')).toBe(false);
    });

    it('a newer era since: that patch has the week after, this one none', async () => {
        db.tables.org_eras.push({ id: 11, organization_id: ORG, number: 5, reversed_at: null });
        const d = await detail();
        expect(d && 'weekAfter' in d).toBe(false);
    });

    it('neither store on: no section', async () => {
        db.tables.organizations[0].features = { logistics: { enabled: true }, quartermaster: { enabled: false }, warehouse: { enabled: false } };
        invalidateFeatureCache(ORG);
        const d = await detail();
        expect(d && 'weekAfter' in d).toBe(false);
    });
});

describe('a store switched off is not read', () => {
    it('Warehouse off: only the kit is counted, and the commodity ledger, levels and short list are never asked', async () => {
        db.tables.organizations[0].features = { ...on, warehouse: { enabled: false } };
        invalidateFeatureCache(ORG);
        expect((await detail())?.weekAfter).toEqual({ zeroed: 3, backAtLevel: 2 });
        expect(db.calls.some((c) => c.table === 'warehouse_movements' || c.table === 'warehouse_stock')).toBe(false);
        expect(db.calls.filter((c) => c.table === 'rpc:logistics_short').map((c) => c.filters.find((f) => f.startsWith('p_kind')))).toEqual(['p_kind=kit']);
    });

    it('Quartermaster off: only the commodities', async () => {
        db.tables.organizations[0].features = { ...on, quartermaster: { enabled: false } };
        invalidateFeatureCache(ORG);
        expect((await detail())?.weekAfter).toEqual({ zeroed: 1, backAtLevel: 1 });
    });
});

describe('A count it could not take is null, never 0, and the page stands', () => {
    it('a failed ledger count: zeroed null, back at level still counted', async () => {
        db.faults.add('warehouse_movements:count');
        const d = await detail();
        expect(d?.weekAfter).toEqual({ zeroed: null, backAtLevel: 3 });
        expect(d?.event.id).toBe(PATCH.id);
    });

    it('a failed short list, or a failed level count: back at level null', async () => {
        db.rpcs.logistics_short = () => ({ data: null, error: { code: 'XX000', message: 'down' } });
        expect((await detail())?.weekAfter).toEqual({ zeroed: 4, backAtLevel: null });
        resetCalls();
        db.rpcs.logistics_short = () => ({ data: [], error: null });
        db.faults.add('quartermaster_levels:count');
        expect((await detail())?.weekAfter).toEqual({ zeroed: 4, backAtLevel: null });
    });

    it('more short than levelled (the reads a moment apart) is null, never a negative', async () => {
        shortTotal.kit = 9;
        expect((await detail())?.weekAfter).toEqual({ zeroed: 4, backAtLevel: null });
    });

    it('a newer era since decides first: an unread switch on an older patch day draws no section, never two Unavailable', async () => {
        db.tables.org_eras.push({ id: 11, organization_id: ORG, number: 5, reversed_at: null });
        db.faults.add('organizations:select');
        invalidateFeatureCache(ORG);
        const d = await detail();
        expect(d && 'weekAfter' in d).toBe(false);
    });

    it('both stores read off decide first: unread eras draw no section', async () => {
        db.tables.organizations[0].features = { logistics: { enabled: true }, quartermaster: { enabled: false }, warehouse: { enabled: false } };
        invalidateFeatureCache(ORG);
        db.faults.add('org_eras:select');
        const d = await detail();
        expect(d && 'weekAfter' in d).toBe(false);
    });

    it('the eras or the switches could not be read: both null', async () => {
        db.faults.add('org_eras:select');
        expect((await detail())?.weekAfter).toEqual({ zeroed: null, backAtLevel: null });
        db.faults.clear();
        db.faults.add('organizations:select');
        invalidateFeatureCache(ORG);
        expect((await detail())?.weekAfter).toEqual({ zeroed: null, backAtLevel: null });
    });
});

function resetCalls(): void {
    db.calls = [];
}
