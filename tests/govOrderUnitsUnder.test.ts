import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, type Row } from './fixtures/govClockDb';

// =============================================================================
// "And the units under it" on the order form
// =============================================================================
// The order writer takes `includeSubUnits: true` beside the named units. The server walks the unit tree itself (every unit
// read in this org, a loop walked once, the whole scope capped at 50 and refused past it in words), names each sub-unit
// on the order by its snapshot label, and the order applies to them (the writer's result carries them to the notice).
// The caller never supplies the list: any field of its own is ignored, and another org's unit never reaches the order.

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/govClockDb').GovDb }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Row) => h.db.client.rpc(fn, a) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: async () => undefined,
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: async () => 0,
}));

const orders = await import('../lib/db/government/orders');
const { RenderableDenial } = await import('../lib/errors');

const ORG = 'org-1';
const OTHER = 'org-2';
const MINISTER = 103;
const MINISTRY = 2;
const base = { issuerPositionId: MINISTRY, title: 'Curfew', body: 'Lights out at 2200.' };

// 50 Wing → 51 Squadron → 52 Flight; 53 under 50 too; 54 a loop back to 50 under 52; 70 elsewhere; 60 another org's,
// wrongly pointing at 50 (data that should not exist: never read through).
const UNITS: Row[] = [
    { id: 50, organization_id: ORG, name: 'Wing', parent_unit_id: null },
    { id: 51, organization_id: ORG, name: '  Squadron  ', parent_unit_id: 50 },
    { id: 52, organization_id: ORG, name: 'Flight', parent_unit_id: 51 },
    { id: 53, organization_id: ORG, name: 'Medical', parent_unit_id: 50 },
    { id: 70, organization_id: ORG, name: 'Logistics', parent_unit_id: null },
    { id: 60, organization_id: OTHER, name: 'Their Wing', parent_unit_id: 50 },
];

beforeEach(() => {
    h.db = makeGovDb({
        government_positions: [{ id: MINISTRY, organization_id: ORG, name: 'Ministry', archived_at: null, can_issue_orders: true }],
        government_position_holders: [{ id: 1, organization_id: ORG, position_id: MINISTRY, user_id: MINISTER, ended_at: null, term_ends_at: null }],
        units: UNITS.map((u) => ({ ...u })),
        government_legislation: [],
        government_orders: [],
        government_order_scopes: [],
    });
});

const refusal = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as Error);
const scopeOf = (orderId: string) => (h.db.tables.government_order_scopes ?? [])
    .filter((r) => String(r.order_id) === orderId).map((r) => [r.unit_id, r.unit_label]).sort((a, b) => Number(a[0]) - Number(b[0]));

describe('the create writer: and the units under it', () => {
    it('names every unit under the named one, by its label, resolved on the server; the order applies to them', async () => {
        const res = await orders.createGovernmentOrder({ ...base, status: 'active', unitIds: [50], includeSubUnits: true }, MINISTER, ORG);
        expect(res).toMatchObject({ published: true, appliesToAll: false, unitIds: [50, 51, 52, 53] });
        expect(scopeOf(res.id)).toEqual([[50, 'Wing'], [51, 'Squadron'], [52, 'Flight'], [53, 'Medical']]);
    });

    it('without it, the order applies to the named unit alone (it never widens by itself)', async () => {
        const res = await orders.createGovernmentOrder({ ...base, status: 'active', unitIds: [50] }, MINISTER, ORG);
        expect(res.unitIds).toEqual([50]);
        expect(scopeOf(res.id)).toEqual([[50, 'Wing']]);
    });

    it('a caller\'s own list is ignored: another org\'s unit never reaches the order, however it is sent', async () => {
        const payload = { ...base, status: 'active' as const, unitIds: [50], includeSubUnits: true, subUnitIds: [60, 70], unitsUnder: [60] };
        const res = await orders.createGovernmentOrder(payload as never, MINISTER, ORG);
        expect(res.unitIds).toEqual([50, 51, 52, 53]);
        expect(scopeOf(res.id).map(([id]) => id)).not.toContain(60);
        expect(scopeOf(res.id).map(([id]) => id)).not.toContain(70);
    });

    it('a loop in the tree is walked once', async () => {
        h.db.tables.units.push({ id: 54, organization_id: ORG, name: 'Loop', parent_unit_id: 52 });
        // 50's parent is now 54, under 52: 50 → 51 → 52 → 54 → 50.
        (h.db.tables.units.find((u) => u.id === 50) as Row).parent_unit_id = 54;
        const res = await orders.createGovernmentOrder({ ...base, unitIds: [51], includeSubUnits: true }, MINISTER, ORG);
        expect(res.unitIds).toEqual([50, 51, 52, 53, 54]);
    });

    it('past 50 units with those under them it is refused in words, nothing written', async () => {
        for (let i = 0; i < 50; i++) h.db.tables.units.push({ id: 1000 + i, organization_id: ORG, name: `Det ${i}`, parent_unit_id: 70 });
        const e = await refusal(orders.createGovernmentOrder({ ...base, status: 'active', unitIds: [70], includeSubUnits: true }, MINISTER, ORG));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'SCOPE_TOO_MANY', httpStatus: 400, message: 'With the units under them, that is more than 50 units. Name fewer.' });
        expect(h.db.writes()).toEqual([]);
    });

    it('with everyone, or as anything but a boolean, it is refused before any write', async () => {
        const all = await refusal(orders.createGovernmentOrder({ ...base, appliesToAll: true, includeSubUnits: true }, MINISTER, ORG));
        expect(all).toMatchObject({ clientCode: 'SCOPE_BOTH', httpStatus: 400, message: 'An order to everyone already reaches every unit.' });
        const odd = await refusal(orders.createGovernmentOrder({ ...base, unitIds: [50], includeSubUnits: 'yes' as never }, MINISTER, ORG));
        expect(odd).toMatchObject({ clientCode: 'SCOPE_REQUIRED', httpStatus: 400 });
        expect(h.db.writes()).toEqual([]);
    });

    it('every read of the walk is this org\'s', async () => {
        await orders.createGovernmentOrder({ ...base, unitIds: [50], includeSubUnits: true }, MINISTER, ORG);
        const walks = h.db.calls.filter((c) => c.table === 'units' && c.preds.some((p) => p.col === 'parent_unit_id'));
        expect(walks.length).toBeGreaterThan(0);
        for (const c of walks) expect(c.preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
    });
});

describe('the publish: the tree as it stands at issue', () => {
    it('a draft published with it names the units under its stored units now, a unit added since the draft included', async () => {
        const draft = await orders.createGovernmentOrder({ ...base, unitIds: [51] }, MINISTER, ORG);
        expect(scopeOf(draft.id)).toEqual([[51, 'Squadron']]);
        h.db.tables.units.push({ id: 55, organization_id: ORG, name: 'New Flight', parent_unit_id: 51 });
        const res = await orders.updateGovernmentOrder(draft.id, { status: 'active', includeSubUnits: true }, MINISTER, ORG);
        expect(res).toMatchObject({ published: true, unitIds: [51, 52, 55] });
        expect(scopeOf(draft.id)).toEqual([[51, 'Squadron'], [52, 'Flight'], [55, 'New Flight']]);
    });

    it('an edit naming new units with it writes them and those under them', async () => {
        const draft = await orders.createGovernmentOrder({ ...base, unitIds: [70] }, MINISTER, ORG);
        const res = await orders.updateGovernmentOrder(draft.id, { unitIds: [51], includeSubUnits: true }, MINISTER, ORG);
        expect(res.unitIds).toEqual([51, 52]);
        expect(scopeOf(draft.id)).toEqual([[51, 'Squadron'], [52, 'Flight']]);
    });

    it('a draft to everyone published with it is refused, and stays a draft', async () => {
        const draft = await orders.createGovernmentOrder({ ...base, appliesToAll: true }, MINISTER, ORG);
        const e = await refusal(orders.updateGovernmentOrder(draft.id, { status: 'active', includeSubUnits: true }, MINISTER, ORG));
        expect(e).toMatchObject({ clientCode: 'SCOPE_BOTH', httpStatus: 400 });
        expect(h.db.tables.government_orders.find((r) => String(r.id) === draft.id)?.status).toBe('draft');
    });
});
