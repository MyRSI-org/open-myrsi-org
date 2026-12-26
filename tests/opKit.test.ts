import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ID, KIT, OPS, ORG, OTHER_ORG, driver, resetWorld, world } from './fixtures/qmUnitAskWorld';
import type { OpKit } from '../types';

// =============================================================================
// `op_kit`: the host's roster against the issuances naming the operation, on issue or not
// =============================================================================
// Through the REAL read router over the row store: qm:manage, Quartermaster on, the Client role refused; the operation through
// projectOperationForViewer (a withheld one the ONE 404); at most 200 a page; whether a member is on issue is ALL that leaves. No write, no notice.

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
const { SUBSET_REQUIRED_PERMISSION, SUBSET_REQUIRED_FEATURE, SUBSET_DENIED_TO_CLIENTS } = await import('../api/query');
const { cache } = await import('../lib/cache');
const { as, read } = driver(services as never, query as never);

const onRoster = (operation_id: string, user_id: number, rsvp_status: string | null = 'Accepted') => ({ operation_id, user_id, rsvp_status });
const issued = (user: number, status = 'active', op: string | null = OPS.open, org = ORG, over: Record<string, unknown> = {}) => ({
    id: world.fake.nextId(), organization_id: org, inventory_id: 501, issued_to_user_id: user, quantity: 1, status, operation_uuid: op,
    notes: 'SECRET NOTE', due_back_at: null, created_at: '2026-11-05T00:00:00.000Z', updated_at: '2026-11-05T00:00:00.000Z', ...over,
});
const kit = async (who: number, q: Record<string, string> = {}, op = OPS.open) => {
    const res = await read(who, { subset: 'op_kit', op, ...q });
    return { status: res.statusCode, body: res.body as unknown as OpKit & { message?: string } };
};

beforeEach(() => {
    resetWorld();
    cache.clear();
    perUserActionLimiter._reset();
    const t = world.fake.tables;
    t.operation_participants = [
        onRoster(OPS.open, ID.m1), onRoster(OPS.open, ID.m2), onRoster(OPS.open, ID.m3), onRoster(OPS.open, ID.other),
        onRoster(OPS.open, ID.lead, 'Declined'), onRoster(OPS.open, ID.departed), onRoster(OPS.open, ID.deleted), onRoster(OPS.open, ID.clientInUnit), onRoster(OPS.open, ID.stranger),
        onRoster(OPS.classified, ID.m1),
    ];
    t.quartermaster_issuances = [
        issued(ID.m1), issued(ID.m1), issued(ID.m3, 'requested'), issued(ID.m2, 'returned'), issued(ID.other, 'declined'), issued(ID.other, 'written_off'), issued(ID.other, 'active', null),
        issued(ID.m2, 'active', OPS.classified), issued(ID.m2, 'active', OPS.open, OTHER_ORG),
    ];
});

describe('who reads it', () => {
    it('the map, the feature and the Client list each say so', () => {
        expect(SUBSET_REQUIRED_PERMISSION.op_kit).toBe('qm:manage');
        expect(SUBSET_REQUIRED_FEATURE.op_kit).toBe('quartermaster');
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('op_kit');
    });
    it('a member without qm:manage gets nothing: not a figure, not a name, with operations:view or not', async () => {
        for (const who of [ID.m1, ID.viewOnly]) {
            world.users[who].permissions = [...(world.users[who].permissions as string[]), 'operations:view', 'operations:manage'];
            const { status, body } = await kit(who);
            expect(status).toBe(403);
            expect(JSON.stringify(body)).not.toMatch(/Pilot|total|unequipped/);
        }
        expect(world.fake.calls.filter((c) => c.table === 'operation_participants')).toHaveLength(0);
    });
    it('a Client holding every permission is refused by the role id', async () => {
        world.users[ID.client].permissions = ['qm:view', 'qm:manage', 'operations:view', 'operations:manage'];
        const { status } = await kit(ID.client);
        expect(status).toBe(403);
        expect(world.fake.calls.filter((c) => c.table === 'operation_participants')).toHaveLength(0);
    });
    it('Quartermaster off: refused before the operation is read', async () => {
        world.off = ['quartermaster'];
        expect((await kit(ID.qm)).status).toBe(403);
        expect(world.fake.calls.filter((c) => c.table === 'operations')).toHaveLength(0);
    });
    it('a quartermaster who cannot open operations gets the ONE 404, the roster unread', async () => {
        world.users[ID.qm].permissions = ['qm:view', 'qm:manage'];
        expect((await kit(ID.qm)).status).toBe(404);
        expect(world.fake.calls.filter((c) => c.table === 'operation_participants')).toHaveLength(0);
    });
    it('Operations off: the ONE 404', async () => {
        world.off = ['operations'];
        expect((await kit(ID.qm)).status).toBe(404);
    });
});

describe('a withheld operation is absent', () => {
    const qmAdmin = () => { world.users[ID.qmAdmin].permissions = ['qm:view', 'qm:manage', 'operations:view']; return ID.qmAdmin; };
    it('over the reader\'s clearance: the ONE 404, the roster unread', async () => {
        const { status, body } = await kit(qmAdmin(), {}, OPS.classified);
        expect(status).toBe(404);
        expect(JSON.stringify(body)).not.toMatch(/Pilot|unequipped/);
        expect(world.fake.calls.filter((c) => c.table === 'operation_participants')).toHaveLength(0);
    });
    it('a draft a reader neither commands nor is on the roster of', async () => {
        const who = qmAdmin();
        expect((await kit(who)).status).toBe(404);
        world.fake.tables.operations.find((o) => o.id === OPS.open)!.status = 'Scheduled';
        expect((await kit(who)).status).toBe(200);
    });
    it('a PIN operation is a stub to anyone off its roster, which admits nothing', async () => {
        const op = world.fake.tables.operations.find((o) => o.id === OPS.open)!;
        Object.assign(op, { status: 'Scheduled', is_special: true });
        expect((await kit(qmAdmin())).status).toBe(404);
    });
    it('the operation of another org, an ally\'s included, reads the same as one that does not exist', async () => {
        const theirs = await kit(ID.qm, {}, OPS.theirs);
        const none = await kit(ID.qm, {}, '10000000-0000-4000-8000-0000000000ff');
        expect(theirs.status).toBe(404);
        expect(none.status).toBe(404);
        expect(theirs.body).toEqual(none.body);
    });
    it('an id that is no id is a 400 before any read', async () => {
        const before = world.fake.calls.length;
        expect((await kit(ID.qm, {}, 'not-a-uuid')).status).toBe(400);
        expect(world.fake.calls.length).toBe(before);
    });
});

describe('the roster against the issuances', () => {
    it('figures and rows: only a live `active` issuance naming this operation is on issue', async () => {
        const { status, body } = await kit(ID.qm);
        expect(status).toBe(200);
        expect(body.total).toBe(4);
        expect(body.unequipped).toBe(3);
        expect(body.rows.map((r) => [r.id, r.onIssue])).toEqual([[ID.other, false], [ID.m3, false], [ID.m2, false], [ID.m1, true]]);
        expect(body.next).toBeNull();
    });
    it('the host\'s roster only: no Declined, departed, deleted, Client or guest row', async () => {
        const ids = (await kit(ID.qm)).body.rows.map((r) => r.id);
        for (const out of [ID.lead, ID.departed, ID.deleted, ID.clientInUnit, ID.stranger]) expect(ids).not.toContain(out);
    });
    it('a member\'s kit stays private: an on-issue flag, no item, count, note or issuance', async () => {
        const { body } = await kit(ID.qm);
        expect(Object.keys(body.rows[0]).sort()).toEqual(['avatarUrl', 'id', 'name', 'onIssue']);
        expect(JSON.stringify(body)).not.toMatch(/SECRET NOTE|inventory|quantity|issued/i);
        const written = world.fake.calls.filter((c) => c.verb !== 'select');
        expect(written).toHaveLength(0);
        expect(world.notifies).toHaveLength(0);
        expect(world.broadcasts).toHaveLength(0);
    });
    it('another org\'s issuance naming the same id never counts', async () => {
        const row = (await kit(ID.qm)).body.rows.find((r) => r.id === ID.m2)!;
        expect(row.onIssue).toBe(false);
    });
    it('nobody on the roster is an answer: 0 of 0', async () => {
        world.fake.tables.operation_participants = [];
        expect((await kit(ID.qm)).body).toEqual({ total: 0, unequipped: 0, rows: [], from: 0, next: null });
    });
});

describe('paged', () => {
    const big = (n: number) => {
        const t = world.fake.tables;
        t.operation_participants = [];
        t.quartermaster_issuances = [];
        for (let i = 0; i < n; i++) {
            const id = 5_000 + i;
            t.users.push({ id, organization_id: ORG, role_id: 5, deleted_at: null, departed_at: null, name: `Member ${String(i).padStart(4, '0')}`, avatar_url: null });
            t.operation_participants.push(onRoster(OPS.open, id));
            if (i % 2 === 0) t.quartermaster_issuances.push(issued(id));
        }
    };
    it('at most 200 a page, the figures over everyone, the unequipped first, and every row exactly once', async () => {
        big(450);
        const first = (await kit(ID.qm)).body;
        expect(first.rows).toHaveLength(200);
        expect(first.total).toBe(450);
        expect(first.unequipped).toBe(225);
        expect(first.next).toBe(200);
        expect(first.rows.every((r) => !r.onIssue)).toBe(true);
        const second = (await kit(ID.qm, { from: '200' })).body;
        expect(second.rows).toHaveLength(200);
        expect(second.next).toBe(400);
        expect(second.rows.filter((r) => !r.onIssue)).toHaveLength(25);
        const third = (await kit(ID.qm, { from: '400' })).body;
        expect(third.rows).toHaveLength(50);
        expect(third.next).toBeNull();
        expect(new Set([...first.rows, ...second.rows, ...third.rows].map((r) => r.id)).size).toBe(450);
    });
    it('a malformed page is a 400', async () => {
        for (const from of ['-1', 'x', '1e3', '999999']) expect((await kit(ID.qm, { from })).status).toBe(400);
    });
    it('a roster past what one read may hold fails, never a part', async () => {
        big(2_001);
        expect((await kit(ID.qm)).status).toBe(500);
    });
});

// The only way "Still unequipped" falls is an issue that names the operation, so the write is driven through to the real read.
describe('an issue naming the operation', () => {
    const bulk = (who: number, over: Record<string, unknown> = {}) => as(who, 'qm:issue_bulk', { issuedToUserId: ID.m2, lines: [{ inventoryId: KIT.medkit, quantity: 1 }, { inventoryId: KIT.comms, quantity: 2 }], ...over });
    const issuedNow = () => world.fake.tables.quartermaster_issuances;
    const m2 = (body: OpKit) => body.rows.find((r) => r.id === ID.m2)!;
    beforeEach(() => { world.fake.tables.quartermaster_issuances = []; });

    it('drops that member from Still unequipped, on every line of the kit, and nobody else', async () => {
        const before = (await kit(ID.qm)).body;
        expect(m2(before).onIssue).toBe(false);
        const res = await bulk(ID.qm, { operationId: OPS.open });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(issuedNow().map((i) => i.operation_uuid)).toEqual([OPS.open, OPS.open]);
        const after = (await kit(ID.qm)).body;
        expect(after.unequipped).toBe(before.unequipped - 1);
        expect(after.total).toBe(before.total);
        expect(m2(after).onIssue).toBe(true);
        expect(after.rows.filter((r) => r.onIssue).map((r) => r.id)).toEqual([ID.m2]);
    });
    it('the same through qm:issue_direct', async () => {
        const res = await as(ID.qm, 'qm:issue_direct', { issuedToUserId: ID.m2, inventoryId: KIT.medkit, quantity: 1, operationId: OPS.open });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(m2((await kit(ID.qm)).body).onIssue).toBe(true);
    });
    it('an issue naming none issues, and the member stays unequipped', async () => {
        expect((await bulk(ID.qm)).statusCode).toBe(200);
        expect(issuedNow().map((i) => i.operation_uuid)).toEqual([null, null]);
        expect(m2((await kit(ID.qm)).body).onIssue).toBe(false);
    });

    // Word for word the foreign refusal: the write cannot say a hidden operation exists. Nothing is issued, one audit record.
    const FOREIGN_WORDS = 'Operation does not belong to this organization.';
    const refused = (res: { statusCode: number; body: unknown }, event: string) => {
        expect(res.statusCode).toBe(500);
        expect((res.body as { message?: string }).message).toBe(FOREIGN_WORDS);
        expect(world.audits.filter((a) => a.event === event)).toHaveLength(1);
        expect(issuedNow()).toHaveLength(0);
        world.audits = [];
    };
    const qmAdmin = () => { world.users[ID.qmAdmin].permissions = ['qm:view', 'qm:manage', 'operations:view']; return ID.qmAdmin; };

    it('another org\'s operation, one that does not exist and an id that is no id are the cross-org refusal', async () => {
        for (const id of [OPS.theirs, '10000000-0000-4000-8000-00000000dead', 'not-a-uuid', 42]) refused(await bulk(ID.qm, { operationId: id }), 'authz.cross_org.denied');
    });
    it('an operation over the issuer\'s clearance reads the same, on both issue actions', async () => {
        refused(await bulk(qmAdmin(), { operationId: OPS.classified }), 'authz.denied');
        refused(await as(qmAdmin(), 'qm:issue_direct', { issuedToUserId: ID.m2, inventoryId: KIT.medkit, quantity: 1, operationId: OPS.classified }), 'authz.denied');
    });
    it('a draft the issuer cannot read reads the same, and goes through once it is theirs to read', async () => {
        refused(await bulk(qmAdmin(), { operationId: OPS.open }), 'authz.denied');
        world.fake.tables.operations.find((o) => o.id === OPS.open)!.status = 'Scheduled';
        expect((await bulk(qmAdmin(), { operationId: OPS.open })).statusCode).toBe(200);
    });
    it('a PIN operation the issuer is off the roster of reads the same', async () => {
        Object.assign(world.fake.tables.operations.find((o) => o.id === OPS.open)!, { status: 'Scheduled', is_special: true });
        refused(await bulk(qmAdmin(), { operationId: OPS.open }), 'authz.denied');
    });
    it('an issuer who cannot open operations, and Operations off, read the same; with no operation named they still issue', async () => {
        world.users[ID.qm].permissions = ['qm:view', 'qm:manage'];
        refused(await bulk(ID.qm, { operationId: OPS.open }), 'authz.denied');
        expect((await bulk(ID.qm)).statusCode).toBe(200);
        world.fake.tables.quartermaster_issuances = [];
        world.users[ID.qm].permissions = ['qm:view', 'qm:manage', 'operations:view'];
        world.off = ['operations'];
        refused(await bulk(ID.qm, { operationId: OPS.open }), 'authz.denied');
    });
    it('a read of the operation that fails issues nothing, and its error does not reach the client', async () => {
        world.fake.faults['operations:select'] = { code: '500', message: 'read failed' };
        const res = await bulk(ID.qm, { operationId: OPS.open });
        expect(res.statusCode).not.toBe(200);
        expect(JSON.stringify(res.body)).not.toContain('read failed');
        expect(issuedNow()).toHaveLength(0);
    });
    it('a member without qm:manage is stopped at the map, whatever they name', async () => {
        const res = await bulk(ID.m1, { operationId: OPS.open });
        expect(res.statusCode).toBe(403);
        expect(issuedNow()).toHaveLength(0);
    });
});

describe('A read that fails fails the call, never "everyone is equipped"', () => {
    it.each([
        ['the roster', 'operation_participants:select'],
        ['the issuances', 'quartermaster_issuances:select'],
        ['the members', 'users:select'],
    ])('%s', async (_what, fault) => {
        world.fake.faults[fault] = { code: '500', message: 'read failed' };
        const { status, body } = await kit(ID.qm);
        expect(status).toBe(500);
        expect(JSON.stringify(body)).not.toMatch(/unequipped|read failed/);
    });
    it('a Client role that cannot be placed fails closed', async () => {
        const common = await import('../lib/db/common');
        const spy = vi.spyOn(common, 'getSystemRoles').mockResolvedValue(null as never);
        const res = await kit(ID.qm);
        spy.mockRestore();
        expect(res.status).toBe(500);
    });
});
