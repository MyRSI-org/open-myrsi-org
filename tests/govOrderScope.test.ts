import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, type Row } from './fixtures/govClockDb';

// =============================================================================
// An order applies to everyone or to named units, chosen EXPLICITLY; it never widens
// =============================================================================
// The create writer takes `appliesToAll: true` or a set of unit ids, stored explicitly (government_orders.applies_to_all,
// government_order_scopes); naming neither is refused, never read as everyone. Every unit is asserted this org's
// (assertStructureUnitInOrg) and the related bill too, BEFORE anything is written. An edit that names no scope leaves the
// draft's scope as it is; a scoped draft is never put in force naming nothing; a failure on the way leaves no order.

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/govClockDb').GovDb, broadcasts: [] as Array<{ event: string; payload: unknown }> }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Row) => h.db.client.rpc(fn, a) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: async (_org: string, event: string, payload: unknown) => { h.broadcasts.push({ event, payload }); },
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: async () => 0,
}));

const orders = await import('../lib/db/government/orders');
const { RenderableDenial, SecurityDenial } = await import('../lib/errors');

const ORG = 'org-1';
const OTHER = 'org-2';
const MINISTER = 103;
const MINISTRY = 2;
const base = { issuerPositionId: MINISTRY, title: 'Curfew', body: 'Lights out at 2200.' };

beforeEach(() => {
    h.broadcasts = [];
    h.db = makeGovDb({
        government_positions: [{ id: MINISTRY, organization_id: ORG, name: 'Ministry', archived_at: null, can_issue_orders: true }],
        government_position_holders: [{ id: 1, organization_id: ORG, position_id: MINISTRY, user_id: MINISTER, ended_at: null, term_ends_at: null }],
        units: [
            { id: 50, organization_id: ORG, name: '  Medical Det.  ' },
            { id: 51, organization_id: ORG, name: 'x'.repeat(120) },
            { id: 60, organization_id: OTHER, name: 'Their Wing' },
        ],
        government_legislation: [{ id: 8, organization_id: ORG }, { id: 9, organization_id: OTHER }],
        government_orders: [],
        government_order_scopes: [],
    });
});

const refusal = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as Error);
const orderRows = () => h.db.tables.government_orders;
const scopeRows = () => h.db.tables.government_order_scopes ?? [];
// The fake numbers its rows; a real order id is a uuid. The writer hands the id back as text either way.
const orderById = (id: string) => orderRows().find((r) => String(r.id) === id) as Row;

describe('the create writer: the scope is an explicit choice', () => {
    it('naming neither everyone nor units is refused (400), never read as everyone; nothing is written', async () => {
        const e = await refusal(orders.createGovernmentOrder({ ...base, status: 'active' }, MINISTER, ORG));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'SCOPE_REQUIRED', httpStatus: 400, message: 'Select who the order applies to: everyone or selected units.' });
        expect(h.db.writes()).toEqual([]);
    });

    it('everyone: applies_to_all true, no unit rows', async () => {
        const res = await orders.createGovernmentOrder({ ...base, status: 'active', appliesToAll: true }, MINISTER, ORG);
        expect(res).toMatchObject({ status: 'active', published: true, appliesToAll: true, unitIds: [] });
        expect(orderRows()[0]).toMatchObject({ applies_to_all: true, status: 'active' });
        expect(scopeRows()).toEqual([]);
    });

    it('named units: applies_to_all FALSE and one row per unit, its name snapshotted (trimmed, at most 80)', async () => {
        const res = await orders.createGovernmentOrder({ ...base, status: 'active', unitIds: [51, 50, 50] }, MINISTER, ORG);
        expect(res).toMatchObject({ published: true, appliesToAll: false, unitIds: [50, 51] });
        expect(orderRows()[0]).toMatchObject({ applies_to_all: false, status: 'active' });
        expect(scopeRows().map((r) => [r.unit_id, r.unit_label, r.organization_id, r.order_id])).toEqual([
            [50, 'Medical Det.', ORG, res.id],
            [51, 'x'.repeat(80), ORG, res.id],
        ]);
        // The units were written before the order went into force (it is never in force naming nothing).
        const writes = h.db.writes().map((c) => `${c.table}:${c.verb}`);
        expect(writes.indexOf('government_order_scopes:insert')).toBeLessThan(writes.lastIndexOf('government_orders:update'));
    });

    it('another org\'s unit is a cross-org denial before anything is written', async () => {
        const e = await refusal(orders.createGovernmentOrder({ ...base, unitIds: [50, 60] }, MINISTER, ORG));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect((e as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.cross_org.denied');
        expect(h.db.writes()).toEqual([]);
    });

    it('everyone AND units, units without everyone false, no units, or too many: refused in words', async () => {
        for (const [scope, code] of [
            [{ appliesToAll: true, unitIds: [50] }, 'SCOPE_BOTH'],
            [{ appliesToAll: false }, 'SCOPE_REQUIRED'],
            [{ unitIds: [] }, 'SCOPE_REQUIRED'],
            [{ unitIds: ['50'] }, 'SCOPE_REQUIRED'],
            [{ appliesToAll: 'yes' }, 'SCOPE_REQUIRED'],
            [{ unitIds: Array.from({ length: 51 }, (_, i) => i + 1) }, 'SCOPE_TOO_MANY'],
        ] as const) {
            const e = await refusal(orders.createGovernmentOrder({ ...base, ...(scope as object) }, MINISTER, ORG));
            expect(e, JSON.stringify(scope)).toMatchObject({ clientCode: code, httpStatus: 400 });
        }
        expect(h.db.writes()).toEqual([]);
    });

    it('the related bill is this org\'s, or a cross-org denial before any write', async () => {
        const e = await refusal(orders.createGovernmentOrder({ ...base, appliesToAll: true, relatedBillId: 9 }, MINISTER, ORG));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(h.db.writes()).toEqual([]);
        await orders.createGovernmentOrder({ ...base, appliesToAll: true, relatedBillId: 8 }, MINISTER, ORG);
        expect(orderRows()[0].related_bill_id).toBe(8);
    });

    it('a unit write that fails on the way leaves no order at all', async () => {
        h.db.fail = (call) => (call.table === 'government_order_scopes' && call.verb === 'insert' ? { code: 'XX000', message: 'boom' } : null);
        await expect(orders.createGovernmentOrder({ ...base, status: 'active', unitIds: [50] }, MINISTER, ORG)).rejects.toThrow();
        expect(orderRows()).toEqual([]);
    });
});

describe('the edit writer never widens a scope by accident', () => {
    const draft = async (unitIds: number[]) => (await orders.createGovernmentOrder({ ...base, unitIds }, MINISTER, ORG)).id;

    it('an edit that names no scope leaves the draft\'s units as they are', async () => {
        const id = await draft([50]);
        const res = await orders.updateGovernmentOrder(id, { title: 'Curfew, revised' }, MINISTER, ORG);
        expect(res).toMatchObject({ published: false, appliesToAll: false, unitIds: [50] });
        expect(orderById(id)).toMatchObject({ applies_to_all: false, title: 'Curfew, revised' });
        expect(scopeRows().map((r) => r.unit_id)).toEqual([50]);
    });

    it('a new set of units replaces the old; everyone clears them', async () => {
        const id = await draft([50]);
        await orders.updateGovernmentOrder(id, { unitIds: [51] }, MINISTER, ORG);
        expect(scopeRows().map((r) => r.unit_id)).toEqual([51]);
        await orders.updateGovernmentOrder(id, { appliesToAll: true }, MINISTER, ORG);
        expect(scopeRows()).toEqual([]);
        expect(orderById(id).applies_to_all).toBe(true);
    });

    it('a scoped draft whose units are all gone is not put in force (409 in words)', async () => {
        const id = await draft([50]);
        // The unit's row was unlinked (a dead unit), so the draft names nothing.
        for (const r of scopeRows()) r.unit_id = null;
        const e = await refusal(orders.updateGovernmentOrder(id, { status: 'active' }, MINISTER, ORG));
        expect(e).toMatchObject({ clientCode: 'SCOPE_REQUIRED', httpStatus: 409, message: 'Select the units this order applies to before issuing it.' });
        expect(orderById(id).status).toBe('draft');
    });

    it('publishing a scoped draft hands its units back for the notice', async () => {
        const id = await draft([50, 51]);
        expect(await orders.updateGovernmentOrder(id, { status: 'active' }, MINISTER, ORG)).toMatchObject({ published: true, appliesToAll: false, unitIds: [50, 51] });
    });

    it('a foreign unit on an edit is refused before the draft is touched', async () => {
        const id = await draft([50]);
        const before = JSON.stringify(orderRows());
        const e = await refusal(orders.updateGovernmentOrder(id, { unitIds: [60] }, MINISTER, ORG));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(JSON.stringify(orderRows())).toBe(before);
        expect(scopeRows().map((r) => r.unit_id)).toEqual([50]);
    });
});

// A draft is its author's alone (another member's draft is the one 404), so its id never rides the staff channel: a
// draft's create, edit and delete say only that orders changed; a publish names the order.
describe('a draft\'s id never rides the channel', () => {
    it('create, edit and delete of a draft emit no id; publishing names the order', async () => {
        const { id } = await orders.createGovernmentOrder({ ...base, unitIds: [50] }, MINISTER, ORG);
        await orders.updateGovernmentOrder(id, { title: 'Curfew, revised' }, MINISTER, ORG);
        const other = (await orders.createGovernmentOrder({ ...base, appliesToAll: true }, MINISTER, ORG)).id;
        await orders.deleteGovernmentOrder(other, MINISTER, ORG);
        expect(h.broadcasts).toEqual([
            { event: 'government_update', payload: { kind: 'order' } },
            { event: 'government_update', payload: { kind: 'order' } },
            { event: 'government_update', payload: { kind: 'order' } },
            { event: 'government_update', payload: { kind: 'order' } },
        ]);
        h.broadcasts = [];
        await orders.updateGovernmentOrder(id, { status: 'active' }, MINISTER, ORG);
        const published = (await orders.createGovernmentOrder({ ...base, status: 'active', appliesToAll: true }, MINISTER, ORG)).id;
        expect(h.broadcasts).toEqual([
            { event: 'government_update', payload: { kind: 'order', id } },
            { event: 'government_update', payload: { kind: 'order', id: published } },
        ]);
    });
});
