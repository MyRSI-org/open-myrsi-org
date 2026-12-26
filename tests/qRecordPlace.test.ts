import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ID, KIT, ORG, driver, resetWorld, world } from './fixtures/qmUnitAskWorld';

// =============================================================================
// The place on a held line: the Q-Record's rows alone
// =============================================================================
// A member learns the place of kit they already hold, and a quartermaster reads it on any member's record. The queue, the overdue
// list and qm_mine share ISSUANCE_SELECT and carry nothing of it, and a read that failed leaves the key off, never "no place".

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/qmUnitAskWorld')).supabaseServerMock());
vi.mock('../lib/context', async () => { const w = await import('./fixtures/qmUnitAskWorld'); return { resolveContext: async () => w.world.ctx }; });
vi.mock('../lib/audit', async () => { const w = await import('./fixtures/qmUnitAskWorld'); return { securityAudit: (r: Record<string, unknown>) => { w.world.audits.push(r); }, auditLog: vi.fn() }; });
vi.mock('../lib/auth', async (io) => { const w = await import('./fixtures/qmUnitAskWorld'); return { ...(await io<typeof import('../lib/auth')>()), verifyToken: () => ({ userId: w.world.user?.id }), tokenIssuedAt: () => new Date(Date.now()) }; });
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined, sendPushToPermission: async () => undefined, sendPushToRoles: async () => undefined }));
vi.mock('../lib/db/notifications', async (io) => (await import('./fixtures/qmUnitAskWorld')).notificationsMock(await io<object>()));
vi.mock('../lib/db/users', async (io) => (await import('./fixtures/qmUnitAskWorld')).usersMock(await io<object>()));
vi.mock('../lib/db/common', async (io) => (await import('./fixtures/qmUnitAskWorld')).commonMock(await io<object>()));
vi.mock('../lib/db', async (io) => (await import('./fixtures/qmUnitAskWorld')).dbMock(await io<object>()));

const services = (await import('../api/services')).default;
const query = (await import('../api/query')).default;
const { cache } = await import('../lib/cache');
const { read } = driver(services as never, query as never);

const ISSUE = (id: number, over: Record<string, unknown>) => ({
    id, organization_id: ORG, inventory_id: KIT.medkit, issued_to_user_id: ID.m1, quantity: 1, status: 'active', requested_at: null, issued_at: '2026-11-01T00:00:00.000Z', due_back_at: null,
    returned_at: null, returned_quantity: null, outcome: null, requested_by_user_id: null, issued_by_user_id: ID.qm, closed_by_user_id: null, notes: null, operation_uuid: null, decline_reason: null,
    declined_at: null, wiped_era_id: null, last_chased_at: null, chase_count: 0, created_at: `2026-11-0${(id % 9) + 1}T00:00:00.000Z`, updated_at: '2026-11-01T00:00:00.000Z',
    inventory: { id: KIT.medkit, custom_name: null, catalog: { name: 'Medkit', category: 'consumable' } },
    ...over,
});

beforeEach(() => {
    resetWorld();
    cache.clear();
    world.fake.tables.quartermaster_issuances.push(
        ISSUE(1, {}),
        ISSUE(2, { inventory_id: KIT.noPlace, inventory: { id: KIT.noPlace, custom_name: 'Loose', catalog: null } }),
        ISSUE(3, { inventory_id: KIT.comms, status: 'returned', inventory: { id: KIT.comms, custom_name: 'Comms', catalog: null } }),
        ISSUE(4, { status: 'requested', issued_to_user_id: ID.m2 }),
        ISSUE(5, { due_back_at: '2026-01-01T00:00:00.000Z' }),
    );
});

type Rec = { holding: { state: string; data: Array<Record<string, unknown>> }; history: { state: string; data: { rows: Array<Record<string, unknown>> } } };
const record = async (viewer: number, member: number) => {
    const res = await read(viewer, { subset: 'qm_record', member: String(member) });
    return { res, body: res.body as unknown as Rec };
};
const heldRow = (r: Rec, id: number) => r.holding.data.find((x) => x.id === id)!;

describe('the Q-Record carries the place', () => {
    it('the member themselves sees it, on what they hold and on their history: the name and the catalogue path; a line with no place says null', async () => {
        const { res, body } = await record(ID.m1, ID.m1);
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(heldRow(body, 1).place).toEqual({ name: 'Armoury', path: 'Stanton > ArcCorp > Area18' });
        expect(heldRow(body, 2).place).toBeNull();
        expect(body.history.data.rows.find((x) => x.id === 3)!.place).toEqual({ name: 'Bay 3', path: null });
    });

    it("a quartermaster sees it on any member's record", async () => {
        const { res, body } = await record(ID.qm, ID.m1);
        expect(res.statusCode).toBe(200);
        expect(heldRow(body, 1).place).toEqual({ name: 'Armoury', path: 'Stanton > ArcCorp > Area18' });
    });

    it("another member's record is the one 404: no place, no anything", async () => {
        const { res } = await record(ID.m2, ID.m1);
        expect(res.statusCode).toBe(404);
        expect(JSON.stringify(res.body)).not.toContain('Armoury');
    });

    it('a place read that fails leaves the key off (could not tell), the rows and the record standing; a line with no place stays distinguishable', async () => {
        world.fake.faults['quartermaster_inventory:select'] = { code: 'XX000', message: 'boom' };
        const { res, body } = await record(ID.m1, ID.m1);
        expect(res.statusCode).toBe(200);
        expect(body.holding.state).toBe('ok');
        expect(heldRow(body, 1)).not.toHaveProperty('place');
        expect(heldRow(body, 2)).not.toHaveProperty('place');
    });

    it('the read is scoped to the org: a row that names another org\'s line never gets its place', async () => {
        world.fake.tables.quartermaster_issuances.push(ISSUE(6, { inventory_id: KIT.theirs }));
        const { body } = await record(ID.m1, ID.m1);
        expect(heldRow(body, 6)).not.toHaveProperty('place');
    });
});

describe('nothing else carries it', () => {
    const carriesPlace = (v: unknown) => JSON.stringify(v).includes('"place"') || JSON.stringify(v).includes('Armoury') || JSON.stringify(v).includes('Area18');

    it('the queue', async () => {
        const res = await read(ID.qm, { subset: 'qm_queue' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect((res.body as { rows: unknown[] }).rows).toHaveLength(1);
        expect(carriesPlace(res.body)).toBe(false);
    });

    it('the overdue list', async () => {
        const res = await read(ID.qm, { subset: 'qm_overdue' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect((res.body as { rows: unknown[] }).rows.length).toBeGreaterThan(0);
        expect(carriesPlace(res.body)).toBe(false);
    });

    it("a member's own list", async () => {
        const res = await read(ID.m1, { subset: 'qm_mine' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect((res.body as { issuances: { data: unknown[] } }).issuances.data.length).toBeGreaterThan(0);
        expect(carriesPlace(res.body)).toBe(false);
    });
});
