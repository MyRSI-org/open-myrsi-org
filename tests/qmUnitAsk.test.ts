// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    ASK, CLIENT_ROLE, ID, KIT, OPS, ORG, SEED_OPEN, UNIT, askRow, asks, dataOf, driver, issuances, lines, owedRows, resetWorld, resolvesOf, world,
} from './fixtures/qmUnitAskWorld';
import { historyLine } from '../components/views/quartermaster/qmModel';

// =============================================================================
// The ask, Issue all, the owed row and every path that resolves it
// =============================================================================
// Through the REAL dispatcher and read router (tests/fixtures/qmUnitAskWorld.ts). The function's own refusals are its SQL, proved on
// PGlite (a separate proof: 044-proof, each guard mutated); here the model of it answers in those words and the server must carry
// them, in words, with nothing written and the owed row still open. Who is in the unit is read at the press.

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
const { perUserActionLimiter } = await import('../api/services');
const { cache } = await import('../lib/cache');
const { HELD_FOR_BUYER } = await import('../lib/marketplace');
const { logisticsMemberGone } = await import('../lib/db/logisticsGone');
const { deleteUnitChecked, STRUCTURE_UNREADABLE } = await import('../lib/db/structure');
const { as, read } = driver(services as never, query as never);

beforeEach(() => {
    resetWorld();
    cache.clear();
    perUserActionLimiter._reset();
});

const ASK_INPUT = (over: Record<string, unknown> = {}) => ({
    unitId: UNIT.rescue, reason: 'For the rescue', lines: [{ inventoryId: KIT.medkit, quantityEach: 4 }, { inventoryId: KIT.comms, quantityEach: 1 }], ...over,
});
const myAsks = () => asks().filter((a) => a.id !== ASK.theirs);
const PAST = '2026-01-01T00:00:00.000Z';
const FUTURE = () => new Date(Date.now() + 86_400_000).toISOString();
const ban = (userId: number, over: Record<string, unknown> = {}) => world.fake.tables.organization_bans.push({ id: `ban-${userId}`, organization_id: ORG, user_id: userId, expires_at: null, lifted_at: null, ...over });
const suspend = (userId: number, over: Record<string, unknown> = {}) => world.fake.tables.member_suspensions.push({ id: `sus-${userId}`, organization_id: ORG, user_id: userId, privilege: 'kit', starts_at: PAST, ends_at: FUTURE(), lifted_at: null, ...over });
const nothingAsked = () => { expect(myAsks()).toEqual([]); expect(owedRows()).toEqual([]); };
/** Stopped at the map, or by the Client ROLE ID: 403. */
const denied = (res: { statusCode: number }) => expect(res.statusCode).toBe(403);
/** A guard's SecurityDenial: the dispatcher's historic answer (lib/errors.ts) and exactly one canonical audit record. */
const guarded = (res: { statusCode: number }, event: string) => {
    expect(res.statusCode).toBe(500);
    expect(world.audits.filter((a) => a.event === event)).toHaveLength(1);
    world.audits = [];
};
/** Another org's ask reads exactly as one already decided (no oracle), and only it is audited as cross-org. */
const foreignAsk = (res: { statusCode: number; body?: unknown }) => {
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ code: 'ASK_CLOSED' });
    expect(world.audits.filter((a) => a.event === 'authz.cross_org.denied')).toHaveLength(1);
    world.audits = [];
};

describe('the overview: what waits on a quartermaster', () => {
    const waiting = async () => {
        const res = await as(ID.qm, 'qm:get_overview', {});
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        return (dataOf(res) as { pendingRequests: number }).pendingRequests;
    };
    it("each open ask of this org is one more waiting, another org's never; a closed one stops counting", async () => {
        expect(await waiting()).toBe(2);
        SEED_OPEN();
        expect(await waiting()).toBe(3);
        expect((await as(ID.qm, 'qm:decline_unit_ask', { askId: ASK.open, reason: 'Not this week' })).statusCode).toBe(200);
        expect(await waiting()).toBe(2);
    });
    it('a count that fails fails the read, never a figure short by what it could not count', async () => {
        world.fake.faults['qm_unit_asks:select'] = { code: 'XX000', message: 'boom' };
        expect((await as(ID.qm, 'qm:get_overview', {})).statusCode).toBe(500);
    });
});

describe('who may ask', () => {
    it("the unit's leader asks: the row from its allowlist, its lines, and the owed row to the quartermasters less the asker, in generic words", async () => {
        // The operation named is one the leader reads (operations:view, and published: no longer a draft).
        world.users[ID.lead].permissions = [...(world.users[ID.lead].permissions as string[]), 'operations:view'];
        world.fake.tables.operations.find((o) => o.id === OPS.open)!.status = 'Scheduled';
        const res = await as(ID.lead, 'qm:ask_unit_kit', ASK_INPUT({
            operationId: OPS.open, dueBackAt: '2030-01-01T00:00:00.000Z', status: 'issued', organizationId: 'x', decided_by: 99, unit_id: UNIT.recon, requested_by_user_id: ID.m1,
        }));
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const [row] = myAsks();
        expect(row).toMatchObject({
            organization_id: ORG, unit_id: UNIT.rescue, requested_by_user_id: ID.lead, reason: 'For the rescue', operation_uuid: OPS.open, due_back_at: '2030-01-01T00:00:00.000Z',
        });
        expect(row.status ?? 'requested').toBe('requested');
        expect(row.decided_by ?? null).toBeNull();
        expect(lines().map((l) => [l.ask_id, l.inventory_id, l.quantity_each])).toEqual([[row.id, KIT.medkit, 4], [row.id, KIT.comms, 1]]);
        const [owed] = owedRows();
        expect(owed).toMatchObject({ organizationId: ORG, to: { permission: 'qm:manage' }, kind: 'action', category: 'work', source: 'qm_unit_ask', sourceId: row.id, excludeUserIds: [ID.lead], link: 'quartermaster-requests' });
        const words = `${String(owed.title)} ${String(owed.body)}`;
        for (const secret of ['rescue', 'Rescue', 'Medkit', 'Vale', '4']) expect(words).not.toContain(secret);
    });

    it("an operation the asker may not read is refused in a foreign one's words, nothing written", async () => {
        const answer = async (who: number, action: string, payload: Record<string, unknown>) => {
            const res = await as(who, action, payload);
            return { status: res.statusCode, words: (res.body as { message?: string }).message };
        };
        const issue = (operationId: string) => ({ inventoryId: KIT.medkit, quantity: 1, operationId });
        world.fake.tables.operation_participants = [];
        const foreign = await answer(ID.lead, 'qm:ask_unit_kit', ASK_INPUT({ operationId: OPS.theirs }));
        expect(foreign.status).toBe(500);
        // Without operations:view, a draft off their roster, and one over their clearance: each reads as another org's.
        expect(await answer(ID.lead, 'qm:ask_unit_kit', ASK_INPUT({ operationId: OPS.open }))).toEqual(foreign);
        world.users[ID.lead].permissions = [...(world.users[ID.lead].permissions as string[]), 'operations:view'];
        expect(await answer(ID.lead, 'qm:ask_unit_kit', ASK_INPUT({ operationId: OPS.open }))).toEqual(foreign);
        world.fake.tables.operation_participants = [{ operation_id: OPS.classified, user_id: ID.lead, rsvp_status: 'Accepted' }];
        expect(await answer(ID.lead, 'qm:ask_unit_kit', ASK_INPUT({ operationId: OPS.classified }))).toEqual(foreign);
        nothingAsked();
        // The member's own ask for kit names the same refusal for a hidden draft, and files nothing.
        const before = issuances().length;
        world.users[ID.m1].permissions = [...(world.users[ID.m1].permissions as string[]), 'operations:view'];
        expect(await answer(ID.m1, 'qm:request_issuance', issue(OPS.theirs))).toEqual(foreign);
        expect(await answer(ID.m1, 'qm:request_issuance', issue(OPS.open))).toEqual(foreign);
        expect(issuances()).toHaveLength(before);
        // Published (no longer a draft), the same ask goes through.
        world.fake.tables.operations.find((o) => o.id === OPS.open)!.status = 'Scheduled';
        expect((await answer(ID.m1, 'qm:request_issuance', issue(OPS.open))).status).toBe(200);
        expect(issuances()).toHaveLength(before + 1);
    });

    it('a member with qm:request who does not lead that unit is refused, nothing written, one audit record', async () => {
        guarded(await as(ID.other, 'qm:ask_unit_kit', ASK_INPUT()), 'authz.denied');
        nothingAsked();
        // Leading another unit is not leading this one.
        guarded(await as(ID.reconLead, 'qm:ask_unit_kit', ASK_INPUT()), 'authz.denied');
        nothingAsked();
    });

    it('a leader without qm:request is stopped at the map', async () => {
        world.users[ID.lead].permissions = ['qm:view'];
        denied(await as(ID.lead, 'qm:ask_unit_kit', ASK_INPUT()));
        nothingAsked();
    });

    it('qm:manage asks for any unit of the org', async () => {
        const res = await as(ID.qm, 'qm:ask_unit_kit', ASK_INPUT({ unitId: UNIT.recon }));
        expect(res.statusCode).toBe(200);
        expect(myAsks()[0]).toMatchObject({ unit_id: UNIT.recon, requested_by_user_id: ID.qm });
    });

    it('a Client is refused by the role id, whatever the role holds', async () => {
        world.fake.tables.units[0].leader_id = ID.client;
        denied(await as(ID.client, 'qm:ask_unit_kit', ASK_INPUT()));
        nothingAsked();
    });

    it("another org's unit, line or operation is denied with the cross-org audit, nothing written", async () => {
        for (const input of [
            ASK_INPUT({ unitId: UNIT.theirs }),
            ASK_INPUT({ lines: [{ inventoryId: KIT.medkit, quantityEach: 1 }, { inventoryId: KIT.theirs, quantityEach: 1 }] }),
            ASK_INPUT({ operationId: OPS.theirs }),
        ]) {
            guarded(await as(ID.lead, 'qm:ask_unit_kit', input), 'authz.cross_org.denied');
            nothingAsked();
        }
    });

    it('the writer refuses in words: no lines, 21 lines, an item twice, a share past 1,000, no reason, a reason past 140, an archived line, a due date it cannot read', async () => {
        const many = Array.from({ length: 21 }, (_, i) => ({ inventoryId: 1000 + i, quantityEach: 1 }));
        for (const [input, words] of [
            [ASK_INPUT({ lines: [] }), 'Add at least one item.'],
            [ASK_INPUT({ lines: many }), 'A request can hold 20 items at most.'],
            [ASK_INPUT({ lines: [{ inventoryId: KIT.medkit, quantityEach: 1 }, { inventoryId: KIT.medkit, quantityEach: 2 }] }), 'Each item can be added once.'],
            [ASK_INPUT({ lines: [{ inventoryId: KIT.medkit, quantityEach: 1001 }] }), 'Each member gets 1 to 1,000 of an item.'],
            [ASK_INPUT({ reason: '  ' }), 'Enter a purpose.'],
            [ASK_INPUT({ reason: 'x'.repeat(141) }), 'The reason can be 140 characters at most.'],
            [ASK_INPUT({ lines: [{ inventoryId: KIT.archived, quantityEach: 1 }] }), 'An item on the request is archived. Remove it first.'],
            [ASK_INPUT({ dueBackAt: 'soon' }), 'Invalid due date.'],
            [ASK_INPUT({ dueBackAt: new Date(Date.now() - 864e5).toISOString() }), 'The due date must be in the future.'],
        ] as const) {
            const res = await as(ID.lead, 'qm:ask_unit_kit', input);
            expect(res.statusCode, words).toBe(400);
            expect((res.body as { message: string }).message).toBe(words);
            nothingAsked();
        }
    });

    it('a line insert that fails takes its ask back, and nobody is owed anything', async () => {
        world.fake.faults['qm_unit_ask_lines:insert'] = { code: '23503', message: 'boom' };
        const res = await as(ID.lead, 'qm:ask_unit_kit', ASK_INPUT());
        expect(res.statusCode).toBe(500);
        nothingAsked();
    });
});

describe('Issue all', () => {
    const press = (over: Record<string, unknown> = {}) => as(ID.qm, 'qm:issue_unit_ask', { askId: ASK.open, ...over });
    const rpc = () => world.fake.rpcs.filter((r) => r.fn === 'qm_issue_unit_ask');
    const STILL_OPEN = () => {
        expect(asks().find((a) => a.id === ASK.open)!.status).toBe('requested');
        expect(issuances()).toEqual([]);
        expect(resolvesOf(ASK.open)).toEqual([]);
    };

    it("one press: the server's own idea of the unit goes to the function, each member's lines land, the owed row resolves named to the presser, each member is told generically", async () => {
        SEED_OPEN();
        const res = await press({ members: [ID.other], organizationId: 'x', userId: ID.m1 });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(dataOf(res)).toMatchObject({ issued: 3, skipped: 0 });
        expect(rpc()).toHaveLength(1);
        expect(rpc()[0].args).toMatchObject({ p_org: ORG, p_ask: ASK.open, p_actor: ID.qm, p_members: [ID.m1, ID.m2, ID.m3] });
        expect(issuances().map((i) => [i.issued_to_user_id, i.inventory_id, i.quantity, i.unit_ask_id])).toEqual([
            [ID.m1, KIT.medkit, 2, ASK.open], [ID.m1, KIT.comms, 1, ASK.open], [ID.m2, KIT.medkit, 2, ASK.open], [ID.m2, KIT.comms, 1, ASK.open], [ID.m3, KIT.medkit, 2, ASK.open], [ID.m3, KIT.comms, 1, ASK.open],
        ]);
        expect(asks().find((a) => a.id === ASK.open)).toMatchObject({ status: 'issued', decided_by: ID.qm });
        expect(resolvesOf(ASK.open)).toEqual([expect.objectContaining({ resolvedBy: { by: 'user', userId: ID.qm }, scope: 'group' })]);
        const told = world.notifies.find((n) => n.type === 'qm_issuance')!;
        expect(told).toMatchObject({ to: { users: [ID.m1, ID.m2, ID.m3] }, kind: 'fyi', link: 'quartermaster-record', push: false });
        expect(`${String(told.title)} ${String(told.body)}`).not.toContain('Medkit');
    });

    it('a leader cannot press: Issue all is qm:manage alone', async () => {
        SEED_OPEN();
        denied(await as(ID.lead, 'qm:issue_unit_ask', { askId: ASK.open }));
        STILL_OPEN();
        expect(rpc()).toEqual([]);
    });

    it('a member moved out before the press gets nothing; one moved in does', async () => {
        SEED_OPEN();
        world.fake.tables.users.find((u) => u.id === ID.m2)!.unit_id = UNIT.recon;
        world.fake.tables.users.find((u) => u.id === ID.other)!.unit_id = UNIT.rescue;
        expect((await press()).statusCode).toBe(200);
        expect(rpc()[0].args.p_members).toEqual([ID.m1, ID.m3, ID.other]);
        expect(issuances().map((i) => i.issued_to_user_id)).not.toContain(ID.m2);
        expect(issuances().map((i) => i.issued_to_user_id)).toContain(ID.other);
    });

    it('departed, deleted and Client members of the unit are never issued', async () => {
        SEED_OPEN();
        expect((await press()).statusCode).toBe(200);
        const to = issuances().map((i) => i.issued_to_user_id);
        for (const gone of [ID.departed, ID.deleted, ID.clientInUnit]) expect(to).not.toContain(gone);
    });

    it('a member under an active ban is never issued, for good or until a date; a ban lifted, lapsed or of another org is no ban', async () => {
        SEED_OPEN();
        ban(ID.m3);
        ban(ID.m2, { expires_at: FUTURE() });
        expect((await press()).statusCode).toBe(200);
        expect(rpc()[0].args.p_members).toEqual([ID.m1]);
        expect([...new Set(issuances().map((i) => i.issued_to_user_id))]).toEqual([ID.m1]);

        resetWorld();
        SEED_OPEN();
        ban(ID.m1, { lifted_at: PAST });
        ban(ID.m2, { expires_at: PAST });
        ban(ID.m3, { organization_id: 'bbbbbbbb-0000-4000-8000-000000000002' });
        expect((await press()).statusCode).toBe(200);
        expect(rpc()[0].args.p_members).toEqual([ID.m1, ID.m2, ID.m3]);
    });

    it('everyone banned: nobody to issue to, in words', async () => {
        SEED_OPEN();
        for (const id of [ID.m1, ID.m2, ID.m3]) ban(id);
        const res = await press();
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'NOBODY_TO_ISSUE' });
        expect(rpc()).toEqual([]);
        STILL_OPEN();
    });

    it('a ban read that fails refuses the press in words: nothing goes on a guess', async () => {
        SEED_OPEN();
        world.fake.faults['organization_bans:select'] = { code: 'XX000', message: 'boom' };
        const res = await press();
        expect(res.statusCode).toBe(500);
        expect((res.body as { message: string }).message).toBe("Couldn't check the unit for bans. Try again.");
        expect(rpc()).toEqual([]);
        STILL_OPEN();
    });

    it('a member moved out between the read and the function: 409 in words, nothing written, the owed row still open', async () => {
        SEED_OPEN();
        world.fake.faults['rpc:qm_issue_unit_ask'] = { code: 'P0001', message: 'unit_ask_member_moved' };
        const res = await press();
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'UNIT_CHANGED' });
        STILL_OPEN();
    });

    it('one short line writes nothing: 409 naming the line, the owed row still open', async () => {
        SEED_OPEN({}, [[KIT.medkit, 1], [KIT.scarce, 1]]);
        const res = await press();
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'UNIT_ASK_SHORT' });
        expect((res.body as { message: string }).message).toBe(`There isn't enough Line ${KIT.scarce} for everyone. Nothing was issued.`);
        STILL_OPEN();
        expect(world.fake.tables.v_qm_inventory_with_qty.find((v) => v.id === KIT.medkit)!.quantity_on_hand).toBe(40);
    });

    it("HELD_FOR_BUYER's words reach the quartermaster as they are", async () => {
        SEED_OPEN({}, [[KIT.medkit, 1], [KIT.held, 1]]);
        const res = await press();
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'HELD_FOR_BUYER', message: HELD_FOR_BUYER });
        STILL_OPEN();
    });

    it('a second press refused in words, nothing more written, the owed row not resolved twice', async () => {
        SEED_OPEN();
        expect((await press()).statusCode).toBe(200);
        const written = issuances().length;
        const res = await press();
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'ASK_CLOSED' });
        expect(issuances()).toHaveLength(written);
        expect(rpc()).toHaveLength(1);
        expect(resolvesOf(ASK.open)).toHaveLength(1);
    });

    it('the second press that loses the race inside the function reads the same words', async () => {
        SEED_OPEN();
        world.fake.faults['rpc:qm_issue_unit_ask'] = { code: 'P0001', message: 'unit_ask_not_open' };
        const res = await press();
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'ASK_CLOSED' });
    });

    it('suspended members are named with their end dates and nothing goes; the press repeats with excludeSuspended; a non-boolean does not count', async () => {
        SEED_OPEN();
        const until = new Date(Date.now() + 86_400_000 * 5).toISOString();
        world.fake.tables.member_suspensions.push({ id: 's1', organization_id: ORG, user_id: ID.m2, privilege: 'kit', starts_at: '2026-01-01T00:00:00.000Z', ends_at: until, lifted_at: null });
        // A lifted one, an ended one and another privilege name nobody.
        world.fake.tables.member_suspensions.push(
            { id: 's2', organization_id: ORG, user_id: ID.m1, privilege: 'kit', starts_at: '2026-01-01T00:00:00.000Z', ends_at: until, lifted_at: '2026-02-01T00:00:00.000Z' },
            { id: 's3', organization_id: ORG, user_id: ID.m1, privilege: 'kit', starts_at: '2026-01-01T00:00:00.000Z', ends_at: '2026-02-01T00:00:00.000Z', lifted_at: null },
            { id: 's4', organization_id: ORG, user_id: ID.m3, privilege: 'marketplace', starts_at: '2026-01-01T00:00:00.000Z', ends_at: until, lifted_at: null },
        );
        for (const over of [{}, { excludeSuspended: 'true' }, { excludeSuspended: 1 }]) {
            const res = await press(over);
            expect(res.statusCode).toBe(409);
            expect(res.body).toMatchObject({ code: 'MEMBERS_SUSPENDED', suspended: [{ memberId: ID.m2, name: 'Pilot Two', endsAt: until }] });
            STILL_OPEN();
        }
        expect(rpc()).toEqual([]);
        const res = await press({ excludeSuspended: true });
        expect(res.statusCode).toBe(200);
        expect(dataOf(res)).toMatchObject({ issued: 2, skipped: 1 });
        expect(rpc()[0].args.p_members).toEqual([ID.m1, ID.m3]);
        expect(issuances().map((i) => i.issued_to_user_id)).not.toContain(ID.m2);
    });

    it('a suspension read that fails refuses the press: nothing goes on a guess', async () => {
        SEED_OPEN();
        world.fake.faults['member_suspensions:select'] = { code: 'XX000', message: 'boom' };
        const res = await press({ excludeSuspended: true });
        expect(res.statusCode).toBe(500);
        expect((res.body as { message: string }).message).toBe("Couldn't check for a suspension. Try again.");
        STILL_OPEN();
    });

    it('a suspension read cut at its ceiling refuses the press too: it cannot say who is not suspended', async () => {
        SEED_OPEN();
        const until = new Date(Date.now() + 86_400_000).toISOString();
        for (let i = 0; i < 1000; i++) world.fake.tables.member_suspensions.push({ id: `b${i}`, organization_id: ORG, user_id: ID.m1, privilege: 'kit', starts_at: '2026-01-01T00:00:00.000Z', ends_at: until, lifted_at: null });
        const res = await press({ excludeSuspended: true });
        expect(res.statusCode).toBe(500);
        STILL_OPEN();
    });

    it('everyone suspended, or nobody in the unit: refused in words', async () => {
        SEED_OPEN({ unit_id: UNIT.empty });
        const empty = await press();
        expect(empty.statusCode).toBe(409);
        expect(empty.body).toMatchObject({ code: 'NOBODY_TO_ISSUE' });
        expect(rpc()).toEqual([]);
    });

    it('a unit past the bound is refused in words, never issued to a shorter list', async () => {
        SEED_OPEN();
        for (let i = 0; i < 201; i++) world.fake.tables.users.push({ id: 5000 + i, organization_id: ORG, role_id: 5, unit_id: UNIT.rescue, deleted_at: null, departed_at: null, name: `P${i}` });
        const res = await press();
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'UNIT_TOO_LARGE' });
        expect(rpc()).toEqual([]);
    });

    it("another org's ask, and an id that is no id, are denied; the function is never called", async () => {
        foreignAsk(await press({ askId: ASK.theirs }));
        for (const askId of ['nope', 7, null]) expect((await press({ askId })).statusCode).toBe(400);
        expect(world.audits).toEqual([]);
        expect(rpc()).toEqual([]);
    });
});

describe("the ask's reason stays on the ask", () => {
    const WORDS = 'Kit for Operation NIGHTFALL, Pyro, Thursday';
    type Part = { data: Array<Record<string, unknown>> };
    const mine = async (id: number) => (await read(id, { subset: 'qm_mine' })).body as unknown as { issuances: Part; unitAsks: Part };

    it("the quartermaster and the asker read it; no member's line or history line does", async () => {
        SEED_OPEN({ reason: WORDS, operation_uuid: OPS.classified }, [[KIT.medkit, 1]]);
        const block = (await read(ID.qm, { subset: 'qm_unit_asks' })).body as unknown as { rows: Array<Record<string, unknown>> };
        expect(block.rows[0].reason).toBe(WORDS);
        expect((await as(ID.qm, 'qm:issue_unit_ask', { askId: ASK.open })).statusCode).toBe(200);
        expect((await mine(ID.lead)).unitAsks.data[0].reason).toBe(WORDS);
        for (const member of [ID.m1, ID.m2, ID.m3]) {
            const body = await mine(member);
            expect(body.issuances.data).toHaveLength(1);
            expect(body.issuances.data[0].notes).toBeNull();
            expect(JSON.stringify(body)).not.toContain('NIGHTFALL');
            expect(historyLine({ ...body.issuances.data[0], status: 'returned' } as never).note).toBeNull();
        }
    });
});

describe('every path that resolves the owed row', () => {
    const resolvedOnce = (by: unknown) => expect(resolvesOf(ASK.open)).toEqual([expect.objectContaining({ organizationId: ORG, source: 'qm_unit_ask', sourceId: ASK.open, scope: 'group', resolvedBy: by })]);
    const statusOf = () => asks().find((a) => a.id === ASK.open)!;

    it('decline: resolved named to the decider, the lead told generically, the reason only behind the link', async () => {
        SEED_OPEN();
        const res = await as(ID.qm, 'qm:decline_unit_ask', { askId: ASK.open, reason: 'Stock is for the wing drill' });
        expect(res.statusCode).toBe(200);
        expect(dataOf(res)).toEqual({ applied: true });
        expect(statusOf()).toMatchObject({ status: 'declined', decided_by: ID.qm, decline_reason: 'Stock is for the wing drill' });
        resolvedOnce({ by: 'user', userId: ID.qm });
        const told = world.notifies.find((n) => n.type === 'qm_unit_ask_declined')!;
        expect(told).toMatchObject({ to: { users: [ID.lead] }, kind: 'fyi', link: 'quartermaster-record', push: false });
        expect(JSON.stringify(told)).not.toContain('wing drill');
        const mine = await read(ID.lead, { subset: 'qm_mine' });
        const unitAsks = (mine.body as { unitAsks: { state: string; data: Array<Record<string, unknown>> } }).unitAsks;
        expect(unitAsks.state).toBe('ok');
        expect(unitAsks.data[0]).toMatchObject({ id: ASK.open, status: 'declined', declineReason: 'Stock is for the wing drill' });
    });

    it('decline: a reason is required, a second decline moves nothing and resolves nothing, a leader cannot, a foreign ask is denied', async () => {
        SEED_OPEN();
        const none = await as(ID.qm, 'qm:decline_unit_ask', { askId: ASK.open, reason: '  ' });
        expect(none.statusCode).toBe(400);
        expect(statusOf().status).toBe('requested');
        denied(await as(ID.lead, 'qm:decline_unit_ask', { askId: ASK.open, reason: 'No.' }));
        foreignAsk(await as(ID.qm, 'qm:decline_unit_ask', { askId: ASK.theirs, reason: 'No.' }));
        expect((await as(ID.qm, 'qm:decline_unit_ask', { askId: ASK.open, reason: 'No.' })).statusCode).toBe(200);
        expect(dataOf(await as(ID.qm, 'qm:decline_unit_ask', { askId: ASK.open, reason: 'Again.' }))).toEqual({ applied: false });
        expect(resolvesOf(ASK.open)).toHaveLength(1);
        expect(statusOf().decline_reason).toBe('No.');
    });

    it("withdraw: the unit's leader, resolved named to them, nobody told", async () => {
        SEED_OPEN();
        const res = await as(ID.lead, 'qm:withdraw_unit_ask', { askId: ASK.open });
        expect(res.statusCode).toBe(200);
        expect(dataOf(res)).toEqual({ applied: true });
        expect(statusOf()).toMatchObject({ status: 'withdrawn', decided_by: ID.lead });
        resolvedOnce({ by: 'user', userId: ID.lead });
        expect(world.notifies).toEqual([]);
    });

    it("withdraw: a quartermaster may, and the asker hears it; a member who neither leads the unit nor manages may not; another org's ask is denied", async () => {
        SEED_OPEN();
        guarded(await as(ID.other, 'qm:withdraw_unit_ask', { askId: ASK.open }), 'authz.denied');
        guarded(await as(ID.reconLead, 'qm:withdraw_unit_ask', { askId: ASK.open }), 'authz.denied');
        foreignAsk(await as(ID.lead, 'qm:withdraw_unit_ask', { askId: ASK.theirs }));
        // One its unit's delete just took answers the same, and is no security event.
        const gone = 'a5c00000-0000-4000-8000-00000000dead';
        for (const [who, action, payload] of [[ID.qm, 'qm:issue_unit_ask', { askId: gone }], [ID.qm, 'qm:decline_unit_ask', { askId: gone, reason: 'No.' }], [ID.lead, 'qm:withdraw_unit_ask', { askId: gone }]] as const) {
            const res = await as(who, action, payload);
            expect(res.statusCode, action).toBe(409);
            expect(res.body, action).toMatchObject({ code: 'ASK_CLOSED' });
        }
        expect(world.audits.filter((a) => a.event === 'authz.cross_org.denied')).toEqual([]);
        expect(statusOf().status).toBe('requested');
        expect(resolvesOf(ASK.open)).toEqual([]);
        expect((await as(ID.qm, 'qm:withdraw_unit_ask', { askId: ASK.open })).statusCode).toBe(200);
        resolvedOnce({ by: 'user', userId: ID.qm });
        expect(world.notifies.find((n) => n.type === 'qm_unit_ask_closed')).toMatchObject({ to: { users: [ID.lead] } });
        expect(dataOf(await as(ID.lead, 'qm:withdraw_unit_ask', { askId: ASK.open }))).toEqual({ applied: false });
        expect(resolvesOf(ASK.open)).toHaveLength(1);
    });

    it('an era: every open ask of this org closes as wiped, each row resolved system:era, the asker told; a closed ask and another org are untouched', async () => {
        SEED_OPEN();
        const closed = SEED_OPEN({ id: 'a5c00000-0000-4000-8000-000000000002', status: 'issued', decided_at: '2026-11-01T00:00:00.000Z' });
        const figures = { era: 2, kit_lines: 0, kit_units: 0, stock_lines: 0, stock_units: 0, scu: 0, issuances: 0, withdrawals: 0, listings: 0 };
        const res = await as(ID.keeper, 'logistics:start_era', { name: 'Wipe', phrase: 'START ERA 2', expected: figures });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(dataOf(res)).toMatchObject({ unitAsksWiped: 1 });
        expect(statusOf()).toMatchObject({ status: 'wiped', decided_by: ID.keeper });
        expect(statusOf().decided_at).not.toBeNull();
        resolvedOnce({ by: 'system', reason: 'era' });
        expect(closed.status).toBe('issued');
        expect(world.fake.tables.qm_unit_asks.find((a) => a.id === ASK.theirs)!.status).toBe('requested');
        expect(world.notifies.find((n) => n.type === 'qm_unit_ask_closed')).toMatchObject({ to: { users: [ID.lead] }, push: false });
    });

    it('an era whose close failed still started: the ask stands for a quartermaster to decline', async () => {
        SEED_OPEN();
        world.fake.faults['qm_unit_asks:update'] = { code: 'XX000', message: 'boom' };
        const figures = { era: 2, kit_lines: 0, kit_units: 0, stock_lines: 0, stock_units: 0, scu: 0, issuances: 0, withdrawals: 0, listings: 0 };
        const res = await as(ID.keeper, 'logistics:start_era', { name: 'Wipe', phrase: 'START ERA 2', expected: figures });
        expect(res.statusCode).toBe(200);
        expect(dataOf(res)).toMatchObject({ unitAsksWiped: 0, number: 2 });
        expect(statusOf().status).toBe('requested');
    });

    it("the unit deleted: its open asks' rows resolve BEFORE the row goes, system:unit_deleted; another unit's ask stands", async () => {
        SEED_OPEN({ unit_id: UNIT.empty, unit: { id: UNIT.empty, name: 'Empty' } });
        const other = SEED_OPEN({ id: 'a5c00000-0000-4000-8000-000000000003', unit_id: UNIT.recon });
        const realFrom = world.fake.client.from;
        world.fake.client.from = (t: string) => {
            const q = realFrom(t) as { delete: () => unknown };
            if (t === 'units') {
                const del = q.delete.bind(q);
                q.delete = () => { world.order.push('unit-delete'); return del(); };
            }
            return q;
        };
        await deleteUnitChecked(ORG, UNIT.empty);
        resolvedOnce({ by: 'system', reason: 'unit_deleted' });
        expect(world.order).toEqual([`resolve:${ASK.open}`, 'unit-delete']);
        expect(statusOf().status).toBe('withdrawn');
        expect(other.status).toBe('requested');
        expect(world.fake.tables.units.find((u) => u.id === UNIT.empty)).toBeUndefined();
    });

    it('the unit deleted: a resolve that fails stops the delete, in words, the unit standing and the ask open; the second press resolves it before the row goes', async () => {
        SEED_OPEN({ unit_id: UNIT.empty });
        world.resolveFails = true;
        await expect(deleteUnitChecked(ORG, UNIT.empty)).rejects.toThrow(STRUCTURE_UNREADABLE);
        expect(world.fake.tables.units.find((u) => u.id === UNIT.empty)).toBeDefined();
        expect(statusOf().status).toBe('requested');
        expect(resolvesOf(ASK.open)).toEqual([]);

        world.resolveFails = false;
        await deleteUnitChecked(ORG, UNIT.empty);
        expect(world.fake.tables.units.find((u) => u.id === UNIT.empty)).toBeUndefined();
        resolvedOnce({ by: 'system', reason: 'unit_deleted' });
        expect(statusOf().status).toBe('withdrawn');
    });

    it('the unit deleted: a move that fails after the resolve stops the delete too, and the second press finds the ask', async () => {
        SEED_OPEN({ unit_id: UNIT.empty });
        world.fake.faults['qm_unit_asks:update'] = { code: 'XX000', message: 'boom' };
        await expect(deleteUnitChecked(ORG, UNIT.empty)).rejects.toThrow(STRUCTURE_UNREADABLE);
        expect(statusOf().status).toBe('requested');
        delete world.fake.faults['qm_unit_asks:update'];
        await deleteUnitChecked(ORG, UNIT.empty);
        expect(statusOf().status).toBe('withdrawn');
        expect(world.fake.tables.units.find((u) => u.id === UNIT.empty)).toBeUndefined();
    });

    it("the asker gone: their open asks close, each row resolved system:member_gone; another member's ask and a decided one stand", async () => {
        SEED_OPEN();
        const another = SEED_OPEN({ id: 'a5c00000-0000-4000-8000-000000000004', requested_by_user_id: ID.qm });
        const done = SEED_OPEN({ id: 'a5c00000-0000-4000-8000-000000000005', status: 'issued', decided_at: '2026-11-01T00:00:00.000Z' });
        expect(await logisticsMemberGone(ORG, ID.lead)).toEqual({ unitAsksClosed: 1, supplyOffersClosed: 0 });
        expect(statusOf()).toMatchObject({ status: 'withdrawn', decided_by: null });
        resolvedOnce({ by: 'system', reason: 'member_gone' });
        expect(another.status).toBe('requested');
        expect(done.status).toBe('issued');
        expect(resolvesOf(another.id as string)).toEqual([]);
    });

    it('a resolve that fails on a path whose close stands is logged, never undoes it', async () => {
        SEED_OPEN();
        world.resolveFails = true;
        expect((await as(ID.qm, 'qm:decline_unit_ask', { askId: ASK.open, reason: 'No.' })).statusCode).toBe(200);
        expect(statusOf().status).toBe('declined');
    });
});

describe('Every read and every write of the two tables names the org', () => {
    it('across every path, whatever the row', async () => {
        SEED_OPEN({}, [[KIT.medkit, 1]]);
        await as(ID.lead, 'qm:ask_unit_kit', ASK_INPUT());
        await as(ID.qm, 'qm:issue_unit_ask', { askId: ASK.open });
        SEED_OPEN({ id: 'a5c00000-0000-4000-8000-000000000011', requested_by_user_id: ID.m1 }, [[KIT.medkit, 1]]);
        SEED_OPEN({ id: 'a5c00000-0000-4000-8000-000000000012' }, [[KIT.medkit, 1]]);
        SEED_OPEN({ id: 'a5c00000-0000-4000-8000-000000000013', unit_id: UNIT.empty }, [[KIT.medkit, 1]]);
        SEED_OPEN({ id: 'a5c00000-0000-4000-8000-000000000014' }, [[KIT.medkit, 1]]);
        await as(ID.qm, 'qm:decline_unit_ask', { askId: 'a5c00000-0000-4000-8000-000000000012', reason: 'No.' });
        await as(ID.lead, 'qm:withdraw_unit_ask', { askId: 'a5c00000-0000-4000-8000-000000000014' });
        await logisticsMemberGone(ORG, ID.m1);
        await deleteUnitChecked(ORG, UNIT.empty);
        const figures = { era: 2, kit_lines: 0, kit_units: 0, stock_lines: 0, stock_units: 0, scu: 0, issuances: 0, withdrawals: 0, listings: 0 };
        await as(ID.keeper, 'logistics:start_era', { name: 'Wipe', phrase: 'START ERA 2', expected: figures });
        await read(ID.qm, { subset: 'qm_unit_asks' });
        await read(ID.lead, { subset: 'qm_mine' });
        const calls = world.fake.calls.filter((c) => (c.table === 'qm_unit_asks' || c.table === 'qm_unit_ask_lines') && c.verb !== 'insert');
        expect(new Set(calls.map((c) => c.verb))).toEqual(new Set(['select', 'update']));
        expect(calls.length).toBeGreaterThan(10);
        const unscoped = calls.filter((c) => !c.filters.some((f) => f.op === 'eq' && f.col === 'organization_id' && f.val === ORG));
        expect(unscoped.map((c) => [c.table, c.verb, c.filters.map((f) => f.col)])).toEqual([]);
    });
});

describe('the reads', () => {
    const queue = () => read(ID.qm, { subset: 'qm_unit_asks' });
    const rowsOf = (res: { body: unknown }) => (res.body as { rows: Array<Record<string, unknown>> }).rows;

    it('qm_unit_asks is qm:manage alone: a leader and a member are refused, a Client by the role id, the module off is refused', async () => {
        SEED_OPEN();
        for (const who of [ID.lead, ID.m1, ID.viewOnly, ID.client]) expect((await read(who, { subset: 'qm_unit_asks' })).statusCode, String(who)).toBe(403);
        expect(CLIENT_ROLE).toBe(99);
        world.qmOn = false;
        expect((await queue()).statusCode).toBe(403);
    });

    it('each open ask: its unit, the live members now, each line against the shelf (free is on hand less held), enough or the short line; another org and a decided ask are absent', async () => {
        SEED_OPEN({}, [[KIT.medkit, 2], [KIT.held, 1]]);
        SEED_OPEN({ id: 'a5c00000-0000-4000-8000-000000000006', status: 'issued', decided_at: '2026-11-01T00:00:00.000Z' });
        const res = await queue();
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const rows = rowsOf(res);
        expect(rows.map((r) => r.id)).toEqual([ASK.open]);
        expect(rows[0]).toMatchObject({
            unitId: UNIT.rescue, unitName: 'Rescue 3', reason: 'For the rescue', members: 3, enough: false, requestedBy: expect.objectContaining({ id: ID.lead }),
            lines: [
                { inventoryId: KIT.medkit, name: 'Medkit', quantityEach: 2, free: 40, needed: 6, enough: true },
                { inventoryId: KIT.held, name: `Line ${KIT.held}`, quantityEach: 1, free: 2, needed: 3, enough: false },
            ],
        });
        // The asker comes through the embed: the select never holds requested_by_user_id, so a field mapped from it read null.
        expect(rows[0]).not.toHaveProperty('requestedByUserId');
        expect((res.body as { meta: Record<string, unknown> }).meta).toMatchObject({ cap: 50, returned: 1, saturated: false });
    });

    it('an archived line is free 0; every line enough reads enough', async () => {
        SEED_OPEN({}, [[KIT.archived, 1]]);
        expect(rowsOf(await queue())[0]).toMatchObject({ enough: false, lines: [{ free: 0 }] });
        world.fake.tables.qm_unit_ask_lines = world.fake.tables.qm_unit_ask_lines.filter((l) => l.inventory_id !== KIT.archived);
        world.fake.tables.qm_unit_ask_lines.push({ id: 'x', organization_id: ORG, ask_id: ASK.open, inventory_id: KIT.comms, quantity_each: 1, inventory: { id: KIT.comms, custom_name: 'Comms', catalog: null } });
        expect(rowsOf(await queue())[0]).toMatchObject({ enough: true });
    });

    it('a shelf read that fails is null and says nothing about enough, never 0; a list read that fails is not an empty list', async () => {
        SEED_OPEN();
        world.fake.faults['v_qm_inventory_with_qty:select'] = { code: 'XX000', message: 'boom' };
        const row = rowsOf(await queue())[0];
        expect(row).toMatchObject({ members: 3, enough: null, lines: [{ free: null, needed: 6, enough: null }, { free: null, needed: 3, enough: null }] });
        delete world.fake.faults['v_qm_inventory_with_qty:select'];
        world.fake.faults['qm_unit_asks:select'] = { code: 'XX000', message: 'boom' };
        expect((await queue()).statusCode).toBe(500);
    });

    it('a unit read that fails, or past the bound, is members null and enough null', async () => {
        SEED_OPEN();
        for (let i = 0; i < 201; i++) world.fake.tables.users.push({ id: 5000 + i, organization_id: ORG, role_id: 5, unit_id: UNIT.rescue, deleted_at: null, departed_at: null, name: `P${i}` });
        expect(rowsOf(await queue())[0]).toMatchObject({ members: null, enough: null, lines: [{ needed: null, enough: null }, { needed: null, enough: null }] });
    });

    it('a banned member is not in the unit for the block; a ban read that fails is members null, never a count', async () => {
        SEED_OPEN({}, [[KIT.medkit, 1]]);
        ban(ID.m3);
        expect(rowsOf(await queue())[0]).toMatchObject({ members: 2, issuable: 2, lines: [{ needed: 2 }] });
        world.fake.faults['organization_bans:select'] = { code: 'XX000', message: 'boom' };
        expect(rowsOf(await queue())[0]).toMatchObject({ members: null, issuable: null, enough: null, lines: [{ needed: null, enough: null }] });
    });

    it('the figures are over who the press would issue to: the suspended count as members, not in what is needed, and the same ask goes when pressed', async () => {
        SEED_OPEN({}, [[KIT.scarce, 1]]); // Two on the shelf, three live members, one suspended.
        suspend(ID.m3);
        expect(rowsOf(await queue())[0]).toMatchObject({ members: 3, issuable: 2, enough: true, lines: [{ free: 2, needed: 2, enough: true }] });
        const res = await as(ID.qm, 'qm:issue_unit_ask', { askId: ASK.open, excludeSuspended: true });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(dataOf(res)).toMatchObject({ issued: 2, skipped: 1 });
    });

    it('short over the rest is still short; nobody left to issue to is issuable 0', async () => {
        SEED_OPEN({}, [[KIT.scarce, 2]]);
        suspend(ID.m3);
        expect(rowsOf(await queue())[0]).toMatchObject({ members: 3, issuable: 2, enough: false, lines: [{ free: 2, needed: 4, enough: false }] });
        suspend(ID.m2);
        suspend(ID.m1);
        expect(rowsOf(await queue())[0]).toMatchObject({ members: 3, issuable: 0 });
    });

    it('a suspension lifted, ended, not yet begun, of another privilege or another org takes nobody off the figures', async () => {
        SEED_OPEN({}, [[KIT.medkit, 1]]);
        suspend(ID.m1, { lifted_at: PAST });
        suspend(ID.m2, { ends_at: PAST });
        suspend(ID.m3, { starts_at: FUTURE() });
        suspend(ID.m1, { id: 'other-privilege', privilege: 'voice' });
        suspend(ID.m2, { id: 'other-org', organization_id: 'bbbbbbbb-0000-4000-8000-000000000002' });
        expect(rowsOf(await queue())[0]).toMatchObject({ members: 3, issuable: 3, lines: [{ needed: 3 }] });
    });

    it('a suspension read that fails says nothing about what is needed; the members stand and the list is not lost', async () => {
        SEED_OPEN({}, [[KIT.medkit, 1]]);
        world.fake.faults['member_suspensions:select'] = { code: 'XX000', message: 'boom' };
        const res = await queue();
        expect(res.statusCode).toBe(200);
        expect(rowsOf(res)[0]).toMatchObject({ members: 3, issuable: null, enough: null, lines: [{ free: 40, needed: null, enough: null }] });
    });

    it('an op the viewer may not see is withheld from the row, on the queue and on qm_mine', async () => {
        SEED_OPEN({ operation_uuid: OPS.classified });
        const row = rowsOf(await queue())[0];
        expect(row.operationId).toBeNull();
        expect(row.operationWithheld).toBe(true);
        expect(JSON.stringify(row)).not.toContain(OPS.classified);
        const mine = await read(ID.lead, { subset: 'qm_mine' });
        expect(JSON.stringify(mine.body)).not.toContain(OPS.classified);
        expect((mine.body as { unitAsks: { data: Array<Record<string, unknown>> } }).unitAsks.data[0].operationWithheld).toBe(true);
    });

    it("qm_mine carries every one of the asker's own asks still open (and the last ten decided), newest first, and only theirs; a failed read is unavailable, never an empty list", async () => {
        for (let i = 0; i < 12; i++) SEED_OPEN({ id: `a5c00000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`, created_at: `2026-11-${String(i + 1).padStart(2, '0')}T00:00:00.000Z` }, [[KIT.medkit, 1]]);
        SEED_OPEN({ id: 'a5c00000-0000-4000-8000-000000000999', requested_by_user_id: ID.qm, created_at: '2026-11-30T00:00:00.000Z' });
        const mine = await read(ID.lead, { subset: 'qm_mine' });
        const data = (mine.body as { unitAsks: { state: string; data: Array<{ id: string; lines: unknown[]; createdAt: string }> } }).unitAsks;
        expect(data.state).toBe('ok');
        expect(data.data).toHaveLength(12);
        expect(data.data[0].createdAt).toBe('2026-11-12T00:00:00.000Z');
        expect(data.data.map((a) => a.id)).not.toContain('a5c00000-0000-4000-8000-000000000999');
        expect(data.data[0].lines).toEqual([{ inventoryId: KIT.medkit, name: 'Medkit', quantityEach: 1 }]);
        expect(JSON.stringify(data)).not.toContain('"free"');
        world.fake.faults['qm_unit_asks:select'] = { code: 'XX000', message: 'boom' };
        const failed = await read(ID.lead, { subset: 'qm_mine' });
        expect(failed.statusCode).toBe(200);
        expect((failed.body as { unitAsks: unknown }).unitAsks).toEqual({ state: 'unavailable' });
    });
});

describe("the asker's own list counts every ask still with the quartermasters", () => {
    type Mine = { unitAsks: { state: string; data?: Array<{ id: string; status: string }> } };
    const decided = (i: number) => askRow({ id: `dec-${String(i).padStart(2, '0')}`, status: 'issued', created_at: `2026-11-${String(10 + i).padStart(2, '0')}T10:00:00.000Z` });

    it('an old open ask behind ten newer decided ones is still listed, so the door counts it', async () => {
        SEED_OPEN({ created_at: '2026-10-01T10:00:00.000Z' }, [[KIT.medkit, 1]]);
        for (let i = 0; i < 10; i++) world.fake.tables.qm_unit_asks.push(decided(i));
        const mine = (await read(ID.lead, { subset: 'qm_mine' })).body as unknown as Mine;
        expect(mine.unitAsks.state).toBe('ok');
        const listed = mine.unitAsks.data ?? [];
        expect(listed).toHaveLength(11);
        expect(listed.filter((a) => a.status === 'requested').map((a) => a.id)).toEqual([ASK.open]);
        expect(listed[0].id).toBe('dec-09');
    });

    it('the reads ask for only the columns the rows are built from', async () => {
        SEED_OPEN();
        world.fake.calls.length = 0;
        await read(ID.lead, { subset: 'qm_mine' });
        await read(ID.qm, { subset: 'qm_unit_asks' });
        const asked = world.fake.calls.filter((c) => c.table === 'qm_unit_asks' && c.verb === 'select').map((c) => String(c.columns));
        expect(asked.length).toBeGreaterThanOrEqual(3);
        for (const cols of asked) for (const unread of ['organization_id', 'requested_by_user_id', 'decided_by,', 'updated_at']) expect(cols.split('(')[0], cols).not.toContain(unread);
    });

    it('more open asks than one read holds is an unread list, never a short count', async () => {
        for (let i = 0; i < 51; i++) world.fake.tables.qm_unit_asks.push(askRow({ id: `open-${i}`, created_at: `2026-10-${String(1 + (i % 28)).padStart(2, '0')}T10:00:00.000Z` }));
        const mine = (await read(ID.lead, { subset: 'qm_mine' })).body as unknown as Mine;
        expect(mine.unitAsks.state).not.toBe('ok');
    });
});
