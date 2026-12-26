import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ID, OP, STRANGER_ORG, driver, resetWorld, world } from './fixtures/opAwardsWorld';

// =============================================================================
// The centre's Past through the REAL read router (api/query.ts): `operations_past` is gated exactly as `operations` (the
// permission, the Client ROLE ID, the Operations switch), its page size and cursor are judged before the reader runs, and a
// cursor that is not one is the one 400 in words. The read itself is tests/opsPast.test.ts.
// =============================================================================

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
const { cache } = await import('../lib/cache');
const { encodePastCursor, OPS_PAST_CURSOR_WORDS } = await import('../lib/db/opsPast');
const { read } = driver(services as never, query as never);

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const past = (userId: number, q: Record<string, string> = {}) => read(userId, { subset: 'operations_past', ...q });
const idsOf = (res: { body: unknown }) => ((res.body as { rows: Array<{ id: string }> }).rows ?? []).map((r) => r.id);

beforeEach(() => {
    resetWorld();
    cache.clear();
});

describe('operations_past: the gates of operations', () => {
    it('a Client is refused by the role id, whatever the role holds, and nothing is read', async () => {
        const res = await past(ID.client);
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({ message: 'This area is not available to clients.' });
        expect(world.fake.calls.filter((c) => c.table === 'operations')).toEqual([]);
    });

    it('without operations:view it is refused', async () => {
        expect((await past(ID.awardNoView)).statusCode).toBe(403);
        expect(world.fake.calls.filter((c) => c.table === 'operations')).toEqual([]);
    });

    it('with Operations switched off it is refused as the list is', async () => {
        world.opsOn = false;
        const list = await read(ID.member, { subset: 'operations' });
        const res = await past(ID.member);
        expect(res.statusCode).toBe(list.statusCode);
        expect(res.statusCode).toBeGreaterThanOrEqual(400);
        expect(res.body).toEqual(list.body);
    });

    it("a member reads their past: exactly the list's Concluded operations they read in full, nothing they may not", async () => {
        const res = await past(ID.member);
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const ids = idsOf(res);
        const list = (await read(ID.member, { subset: 'operations' })).body as { operations: Array<{ id: string; status: string; withheld?: string }> };
        const listed = list.operations.filter((o) => o.status === 'Concluded' && o.withheld === undefined).map((o) => o.id);
        expect([...ids].sort()).toEqual([...listed].sort());
        expect(ids.length).toBeGreaterThan(0);
        for (const hidden of [OP.live, OP.draft, OP.classified, OP.pin]) expect(ids).not.toContain(hidden);
        expect(res.body).toMatchObject({ next: null, unsure: false });
    });
});

describe('the page size and the cursor are judged before the reader runs', () => {
    it('a page size that is not a number is 400', async () => {
        for (const limit of ['ten', '-3', '1.5']) {
            const res = await past(ID.member, { limit });
            expect(res.statusCode, limit).toBe(400);
            expect(res.body).toEqual({ message: 'Invalid limit' });
        }
    });

    it('a cursor that is not one, or another org\'s, is the one 400 in words', async () => {
        for (const after of ['nonsense', encodePastCursor(STRANGER_ORG, OP.done), encodePastCursor(ORG, OP.classified), encodePastCursor(ORG, OP.live)]) {
            const res = await past(ID.member, { after });
            expect(res.statusCode, after).toBe(400);
            expect(res.body).toEqual({ message: OPS_PAST_CURSOR_WORDS, code: 'OPS_PAST_CURSOR' });
        }
    });
});
