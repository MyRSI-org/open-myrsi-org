import { describe, it, expect, vi, beforeEach } from 'vitest';
import { COMM, ID, OP, dataOf, driver, resetWorld, world } from './fixtures/opAwardsWorld';

// =============================================================================
// The month's Flew cell (1j "FLEW · 3 COMMENDS"): `ops_my_commends`
// =============================================================================
// Through the REAL read router: the viewer's own awards per operation, from their own read. Never a colleague's, whatever is asked;
// never on an operation they do not open; a Client refused by the role id; a failed read a failure, so the cell never draws 0.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/opAwardsWorld')).supabaseServerMock());
vi.mock('../lib/context', async () => { const w = await import('./fixtures/opAwardsWorld'); return { resolveContext: async () => w.world.ctx }; });
vi.mock('../lib/audit', async () => { const w = await import('./fixtures/opAwardsWorld'); return { securityAudit: (r: Record<string, unknown>) => { w.world.audits.push(r); }, auditLog: vi.fn() }; });
vi.mock('../lib/auth', async (io) => { const w = await import('./fixtures/opAwardsWorld'); return { ...(await io<typeof import('../lib/auth')>()), verifyToken: () => ({ userId: w.world.user?.id }), tokenIssuedAt: () => new Date(Date.now()) }; });
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined, sendPushToPermission: async () => undefined }));
vi.mock('../lib/db/notifications', async (io) => (await import('./fixtures/opAwardsWorld')).notificationsMock(await io<object>()));
vi.mock('../lib/db/users', async (io) => (await import('./fixtures/opAwardsWorld')).usersMock(await io<object>()));
vi.mock('../lib/db/common', async (io) => (await import('./fixtures/opAwardsWorld')).commonMock(await io<object>()));
vi.mock('../lib/db', async (io) => (await import('./fixtures/opAwardsWorld')).dbMock(await io<object>()));

const services = (await import('../api/services')).default;
const query = (await import('../api/query')).default;
const { perUserActionLimiter } = await import('../api/services');
const { cache } = await import('../lib/cache');
const { as, read } = driver(services as never, query as never);

let nextAward = 5000;
const award = (userId: number, operationUuid: string | null) => {
    world.fake.tables.user_commendations.push({ id: nextAward++, user_id: userId, commendation_id: 1, operation_uuid: operationUuid, awarded_at: '2026-11-01T00:00:00.000Z', reputation_value: 5 });
};
const rowsOf = (res: { body: unknown }) => (res.body as { rows: Array<{ operationId: string; commends: number }> }).rows;

beforeEach(() => {
    resetWorld();
    cache.clear();
    perUserActionLimiter._reset();
});

describe('ops_my_commends', () => {
    it("counts the viewer's own awards per operation, and no colleague's", async () => {
        award(ID.flew1, OP.done);
        award(ID.flew1, OP.done);
        award(ID.flew1, OP.done);
        award(ID.flew1, OP.other);
        award(ID.flew2, OP.done);
        const res = await read(ID.flew1, { subset: 'ops_my_commends' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(rowsOf(res).sort((a, b) => a.operationId.localeCompare(b.operationId))).toEqual([{ operationId: OP.done, commends: 3 }, { operationId: OP.other, commends: 1 }]);
        expect(rowsOf(await read(ID.flew2, { subset: 'ops_my_commends' }))).toEqual([{ operationId: OP.done, commends: 1 }]);
    });

    it('asking for someone else changes nothing: the session is the only key', async () => {
        award(ID.flew1, OP.done);
        for (const key of ['userId', 'memberId', 'id', 'targetUserId']) {
            const res = await read(ID.flew2, { subset: 'ops_my_commends', [key]: String(ID.flew1) });
            expect(res.statusCode).toBe(200);
            expect(rowsOf(res), key).toEqual([]);
        }
    });

    it('none on record is an empty list, and an award from no operation is not counted', async () => {
        award(ID.flew1, null);
        expect(rowsOf(await read(ID.flew1, { subset: 'ops_my_commends' }))).toEqual([]);
    });

    it('an operation the viewer does not open in full is absent, even though the award is theirs', async () => {
        award(ID.flew1, OP.classified);
        award(ID.flew1, OP.done);
        expect(rowsOf(await read(ID.flew1, { subset: 'ops_my_commends' }))).toEqual([{ operationId: OP.done, commends: 1 }]);
    });

    it('a count past one page is whole: the read pages, the ceiling never cuts it', async () => {
        for (let i = 0; i < 620; i++) award(ID.flew1, OP.done);
        expect(rowsOf(await read(ID.flew1, { subset: 'ops_my_commends' }))).toEqual([{ operationId: OP.done, commends: 620 }]);
    });

    it('a failed read is a failure, never an empty list', async () => {
        award(ID.flew1, OP.done);
        world.fake.faults['user_commendations:select'] = { code: '57014', message: 'canceling statement' };
        const res = await read(ID.flew1, { subset: 'ops_my_commends' });
        expect(res.statusCode).toBeGreaterThanOrEqual(500);
        expect(res.body).not.toHaveProperty('rows');
    });

    it("the viewer's verdict failing is a failure too, never a count on an operation they may not open", async () => {
        award(ID.flew1, OP.done);
        world.fake.faults['operations:select'] = { code: '57014', message: 'canceling statement' };
        expect((await read(ID.flew1, { subset: 'ops_my_commends' })).statusCode).toBeGreaterThanOrEqual(500);
    });

    it('a Client is refused by the role id, whatever the role holds', async () => {
        award(ID.client, OP.done);
        expect((await read(ID.client, { subset: 'ops_my_commends' })).statusCode).toBe(403);
    });

    it('with no operations:view it is refused', async () => {
        expect((await read(ID.awardNoView, { subset: 'ops_my_commends' })).statusCode).toBe(403);
    });

    it('an award issued through the real writer lands in the count', async () => {
        const issued = await as(ID.awarder, 'operation:issue_awards', { operationId: OP.done, commendationId: COMM.catalogue, memberIds: [ID.flew1], citation: 'Held the screen.' });
        expect(issued.statusCode, JSON.stringify(issued.body)).toBe(200);
        expect(dataOf(issued)).toMatchObject({ awarded: 1 });
        expect(rowsOf(await read(ID.flew1, { subset: 'ops_my_commends' }))).toEqual([{ operationId: OP.done, commends: 1 }]);
    });
});
