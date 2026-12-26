import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CLIENT_ROLE, ID, OP, ORG, dataOf, driver, nomination, nominations, participant, resetWorld, world } from './fixtures/opAwardsWorld';

// =============================================================================
// A nomination from the wall
// =============================================================================
// Only op staff and a live RUN deputy nominate, a commander without the award permission included. A member of this roster
// and of the host org, while the operation has not concluded. One line of why. Nobody is told (a nomination is not an award).
// Through the REAL dispatcher and write guard (tests/fixtures/opAwardsWorld.ts).

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/opAwardsWorld')).supabaseServerMock());
vi.mock('../lib/context', async () => { const w = await import('./fixtures/opAwardsWorld'); return { resolveContext: async () => w.world.ctx }; });
vi.mock('../lib/audit', async () => { const w = await import('./fixtures/opAwardsWorld'); return { securityAudit: (r: Record<string, unknown>) => { w.world.audits.push(r); }, auditLog: vi.fn() }; });
vi.mock('../lib/auth', async (io) => { const w = await import('./fixtures/opAwardsWorld'); return { ...(await io<typeof import('../lib/auth')>()), verifyToken: () => ({ userId: w.world.user?.id }), tokenIssuedAt: () => new Date(Date.now()) }; });
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined, sendPushToPermission: async () => undefined, sendPushToRoles: async () => undefined }));
vi.mock('../lib/db/notifications', async (io) => (await import('./fixtures/opAwardsWorld')).notificationsMock(await io<object>()));
vi.mock('../lib/db/users', async (io) => (await import('./fixtures/opAwardsWorld')).usersMock(await io<object>()));
vi.mock('../lib/db/common', async (io) => (await import('./fixtures/opAwardsWorld')).commonMock(await io<object>()));
vi.mock('../lib/db', async (io) => (await import('./fixtures/opAwardsWorld')).dbMock(await io<object>()));

const services = (await import('../api/services')).default;
const query = (await import('../api/query')).default;
const { perUserActionLimiter } = await import('../api/services');
const { cache } = await import('../lib/cache');
const { guestKeyOf, NOT_NAMED_HERE_WORDS } = await import('../lib/db/opGuests');
const { AWARD_WORDS, NOMINATION_WHY_MAX } = await import('../lib/awards');
const { OPERATION_PHASE_WORDS } = await import('../lib/operations/phase');
const { as } = driver(services as never, query as never);

beforeEach(() => {
    resetWorld();
    cache.clear();
    perUserActionLimiter._reset();
});

const NOMINATE = (over: Record<string, unknown> = {}) => ({ operationId: OP.live, targetUserId: ID.flew1, why: 'Held the screen.', ...over });

describe('staff and a deputy only', () => {
    it('the commander nominates, with no award permission; the row is the dispatcher\'s actor, in the host org, open', async () => {
        const res = await as(ID.cmdr, 'operation:nominate_award', NOMINATE({ userId: ID.flew2, nominatedBy: ID.flew2, state: 'issued' }));
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(dataOf(res)).toMatchObject({ nominated: true, already: false });
        expect(nominations()).toEqual([expect.objectContaining({
            organization_id: ORG, operation_id: OP.live, member_id: ID.flew1, nominated_by: ID.cmdr, why: 'Held the screen.',
        })]);
        expect(nominations()[0].state ?? 'open').toBe('open');
    });

    it('a live RUN deputy nominates; once the grant is gone they do not', async () => {
        expect((await as(ID.deputy, 'operation:nominate_award', NOMINATE())).statusCode).toBe(200);
        world.fake.tables.operation_grants = [];
        const res = await as(ID.deputy, 'operation:nominate_award', NOMINATE({ targetUserId: ID.flew2 }));
        expect(res.statusCode).not.toBe(200);
        expect(res.body?.message).toBe(OPERATION_PHASE_WORDS.staffOnly);
        expect(nominations()).toHaveLength(1);
    });

    it('a member, and a holder of the award permission who is not staff, cannot', async () => {
        for (const who of [ID.member, ID.flew1, ID.awarder]) {
            const res = await as(who, 'operation:nominate_award', NOMINATE());
            expect(res.statusCode, String(who)).not.toBe(200);
            expect(res.body?.message, String(who)).toBe(OPERATION_PHASE_WORDS.staffOnly);
        }
        expect(nominations()).toEqual([]);
    });

    it("an accepted ally's officer cannot (host only), and a Client cannot, by the role id", async () => {
        world.fake.tables.operation_allied_orgs.push({ id: 2, operation_id: OP.live, organization_id: 'bbbbbbbb-0000-4000-8000-000000000002', accepted: true });
        const ally = await as(ID.allyOfficer, 'operation:nominate_award', NOMINATE());
        expect(ally.statusCode).not.toBe(200);
        expect(ally.body?.message).toBe(OPERATION_PHASE_WORDS.hostOnly);
        expect((await as(ID.client, 'operation:nominate_award', NOMINATE())).statusCode).toBe(403);
        expect(nominations()).toEqual([]);
    });
});

describe('on the roster, in the host org', () => {
    it('a member on the system Client role, by the role id: refused in words, not stored', async () => {
        world.fake.tables.operation_participants.push(participant(OP.live, ID.client));
        const res = await as(ID.cmdr, 'operation:nominate_award', NOMINATE({ targetUserId: ID.client }));
        expect(res.statusCode).toBe(409);
        expect(res.body?.message).toBe(AWARD_WORDS.nominateNotOurs);
        expect(nominations()).toEqual([]);
    });

    it('a Client role that cannot be placed: fails closed, nobody is nominated', async () => {
        world.fake.tables.roles = world.fake.tables.roles.filter((r) => r.id !== CLIENT_ROLE);
        const res = await as(ID.cmdr, 'operation:nominate_award', NOMINATE());
        expect(res.statusCode).toBeGreaterThanOrEqual(400);
        expect(nominations()).toEqual([]);
    });

    it('off the roster: refused in words', async () => {
        const res = await as(ID.cmdr, 'operation:nominate_award', NOMINATE({ targetUserId: ID.offRoster }));
        expect(res.statusCode).toBe(409);
        expect(res.body?.message).toBe(AWARD_WORDS.nominateNotOurs);
        expect(nominations()).toEqual([]);
    });

    it("an ally's member: named by key, refused in words; by raw id, the cross-org sentence", async () => {
        world.fake.tables.operation_allied_orgs.push({ id: 2, operation_id: OP.live, organization_id: 'bbbbbbbb-0000-4000-8000-000000000002', accepted: true });
        const byKey = await as(ID.cmdr, 'operation:nominate_award', NOMINATE({ targetUserId: guestKeyOf(OP.live, ID.allyMember) }));
        expect(byKey.statusCode).toBe(409);
        expect(byKey.body?.message).toBe(AWARD_WORDS.nominateNotOurs);
        const byId = await as(ID.cmdr, 'operation:nominate_award', NOMINATE({ targetUserId: ID.allyMember }));
        expect(byId.statusCode).not.toBe(200);
        expect(byId.body?.message).toBe(NOT_NAMED_HERE_WORDS);
        expect(nominations()).toEqual([]);
    });

    it('a member who has left the org, though still on the roster row: refused', async () => {
        const res = await as(ID.cmdr, 'operation:nominate_award', NOMINATE({ targetUserId: ID.gone }));
        expect(res.statusCode).toBe(409);
        expect(nominations()).toEqual([]);
    });

    it('no member named at all: refused, not stored', async () => {
        const res = await as(ID.cmdr, 'operation:nominate_award', { operationId: OP.live, why: 'x' });
        expect(res.statusCode).toBe(409);
        expect(nominations()).toEqual([]);
    });
});

describe('live only', () => {
    it('once concluded it is the debrief\'s: refused in the guard\'s words', async () => {
        world.fake.tables.operation_participants.push(participant(OP.done, ID.flew1));
        const res = await as(ID.cmdr, 'operation:nominate_award', NOMINATE({ operationId: OP.done }));
        expect(res.statusCode).toBe(409);
        expect(res.body?.message).toBe(OPERATION_PHASE_WORDS.concluded);
        expect(nominations()).toEqual([]);
    });
});

describe('an operation they cannot reach', () => {
    it('another org\'s, or one that is not there: 404 in the same words, one audit record, nothing written', async () => {
        const foreign = '10000000-0000-4000-8000-00000000f00d';
        world.fake.tables.operations.push({ ...world.fake.tables.operations[0], id: foreign, organization_id: 'cccccccc-0000-4000-8000-000000000003', allied_orgs: [] });
        for (const operationId of [foreign, '10000000-0000-4000-8000-00000000ffff', 'not-a-uuid']) {
            world.audits = [];
            const res = await as(ID.cmdr, 'operation:nominate_award', NOMINATE({ operationId }));
            expect(res.statusCode, operationId).toBe(404);
            expect(res.body?.message, operationId).toBe('Operation not found or access denied.');
            expect(world.audits, operationId).toHaveLength(1);
        }
        expect(nominations()).toEqual([]);
    });

    it('an officer on their own roster may not nominate themselves: refused in words, one audit record, nothing written (a reading he can veto)', async () => {
        world.fake.tables.operation_participants.push(participant(OP.live, ID.cmdr));
        world.audits = [];
        const res = await as(ID.cmdr, 'operation:nominate_award', NOMINATE({ targetUserId: ID.cmdr }));
        expect(res.statusCode).toBe(403);
        expect(res.body?.message).toBe(AWARD_WORDS.selfNominate);
        expect((res.body as { code?: string }).code).toBe('AWARD_SELF');
        expect(world.audits).toHaveLength(1);
        expect(nominations()).toEqual([]);
    });

    it('the rest of the guard keeps its own answer: a member is told what they were told', async () => {
        const res = await as(ID.member, 'operation:nominate_award', NOMINATE());
        expect(res.statusCode).toBe(500);
        expect(res.body?.message).toBe(OPERATION_PHASE_WORDS.staffOnly);
    });
});

describe('one line of why', () => {
    it(`required, at most ${NOMINATION_WHY_MAX} characters, refused in words and never cut`, async () => {
        for (const why of ['', '   ', 'x'.repeat(NOMINATION_WHY_MAX + 1), 7, null]) {
            const res = await as(ID.cmdr, 'operation:nominate_award', NOMINATE({ why }));
            // A bad request in words, never a 500 and an error log.
            expect(res.statusCode, String(why)).toBe(400);
            expect(res.body?.message, String(why)).toBe(AWARD_WORDS.why);
            expect((res.body as { code?: string }).code, String(why)).toBe('AWARD_WHY');
        }
        expect(nominations()).toEqual([]);
        const ok = await as(ID.cmdr, 'operation:nominate_award', NOMINATE({ why: 'x'.repeat(NOMINATION_WHY_MAX) }));
        expect(ok.statusCode).toBe(200);
        expect((nominations()[0].why as string).length).toBe(NOMINATION_WHY_MAX);
    });

    it('a second press by the same officer is the one that stands (043\'s index); another officer\'s line lands beside it', async () => {
        await as(ID.cmdr, 'operation:nominate_award', NOMINATE());
        const again = await as(ID.cmdr, 'operation:nominate_award', NOMINATE({ why: 'Again.' }));
        expect(again.statusCode, JSON.stringify(again.body)).toBe(200);
        expect(dataOf(again)).toMatchObject({ already: true });
        expect(nominations()).toHaveLength(1);
        expect((await as(ID.deputy, 'operation:nominate_award', NOMINATE())).statusCode).toBe(200);
        expect(nominations()).toHaveLength(2);
    });
});

describe('nobody is told (a nomination is not an award)', () => {
    it('no notice for the nominee or anyone; one id-only signal for the act', async () => {
        await as(ID.cmdr, 'operation:nominate_award', NOMINATE({ why: 'A line nobody else reads.' }));
        expect(world.notifies).toEqual([]);
        const text = JSON.stringify(world.broadcasts);
        expect(text).not.toContain('A line nobody else reads');
        expect(world.broadcasts.filter((b) => b.event === 'operation_update').length).toBeGreaterThan(0);
    });
});

describe('the debrief drops one', () => {
    const N = '90000000-0000-4000-8000-0000000000e1';
    beforeEach(() => { world.fake.tables.operation_award_nominations.push(nomination({ id: N })); });

    it('a holder drops it: dropped, by them, once', async () => {
        const res = await as(ID.awarder, 'operation:drop_nomination', { operationId: OP.done, nominationId: N });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(dataOf(res)).toEqual({ dropped: true });
        expect(nominations()[0]).toMatchObject({ state: 'dropped', decided_by: ID.awarder });
        const again = await as(ID.awarder, 'operation:drop_nomination', { operationId: OP.done, nominationId: N });
        expect(dataOf(again)).toEqual({ dropped: false });
    });

    it("another operation's nomination named on this one: denied, and it stays open", async () => {
        const res = await as(ID.awarder, 'operation:drop_nomination', { operationId: OP.other, nominationId: N });
        expect(res.statusCode).not.toBe(200);
        expect(res.body?.message).toBe(AWARD_WORDS.nominationGone);
        expect(nominations()[0].state).toBe('open');
    });

    it('a drop is the debrief\'s: not while the operation runs', async () => {
        const res = await as(ID.awarder, 'operation:drop_nomination', { operationId: OP.live, nominationId: N });
        expect(res.statusCode).toBe(409);
    });
});

describe('gone from the roster or the org', () => {
    const N = '90000000-0000-4000-8000-0000000000f1';

    it('taken off the roster: their open nominations on this operation close, the others stand', async () => {
        world.fake.tables.operation_award_nominations.push(
            nomination({ id: N, operation_id: OP.live, member_id: ID.flew1 }),
            nomination({ id: `${N.slice(0, -2)}f2`, operation_id: OP.other, member_id: ID.flew1 }),
            nomination({ id: `${N.slice(0, -2)}f3`, operation_id: OP.live, member_id: ID.flew2 }),
        );
        const res = await as(ID.cmdr, 'operation:leave', { operationId: OP.live, targetUserId: ID.flew1 });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const byId = Object.fromEntries(nominations().map((n) => [n.id, n]));
        expect(byId[N]).toMatchObject({ state: 'dropped', decided_by: null });
        expect(byId[N].decided_at).toBeTruthy();
        expect(byId[`${N.slice(0, -2)}f2`].state).toBe('open');
        expect(byId[`${N.slice(0, -2)}f3`].state).toBe('open');
    });

    it('a member who left the org: their nomination reads as none, the read keeps the rest', async () => {
        world.fake.tables.operation_award_nominations.push(
            nomination({ id: N, member_id: ID.gone }),
            nomination({ id: `${N.slice(0, -2)}f2`, member_id: ID.flew1 }),
            nomination({ id: `${N.slice(0, -2)}f3`, member_id: null }),
        );
        const res = await as(ID.awarder, 'operation:get_awards', { operationId: OP.done });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(dataOf<{ nominations: Array<{ memberId: number }> }>(res).nominations.map((n) => n.memberId)).toEqual([ID.flew1]);
    });
});
