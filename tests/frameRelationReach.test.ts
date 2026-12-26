// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A picture's reach by RELATION (lib/db/support/frameRelation.ts, frames.ts triagerFrameRule)
// =============================================================================
// An operation's page and a unit's page are a page of ONE record whose relational content follows the reader's relation to it.
// The filing records the reporter's relation (server-derived; a triager is shown the picture only when, for that same record
// NOW, they hold the same relation or a permission showing everything it showed. The REAL filing, detail, lanes and escalation
// over the support fake. Fail closed: a report filed before (no relation), a record gone, another org's operation, a link in
// the order, a forged id, a failed read.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/supportDb')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/supportDb')).commonOverrides(),
}));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/supportDb')).noticeMocks());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/supportDb')).holderMocks());

// Here the detail's read of those orgs is stood in for (none named) and no org is withheld from anyone.
vi.mock('../lib/db/support/frameOrgs', () => ({ operationOrgsNamed: async () => new Set<string>() }));
vi.mock('../lib/db/alliances/reads/partners', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/alliances/reads/partners')>()),
    orgsWithheldFrom: async () => new Set<string>(),
}));

const { resetSupportWorld, seedUser, seedObject, world, reports, ORG, OTHER_ORG } = await import('./fixtures/supportDb');
const { readSupportReport } = await import('../lib/db/support/detail');
const { readTriageLanes } = await import('../lib/db/support/queue');
const { fileSupportReport } = await import('../lib/db/support/file');
const { supportActions } = await import('../api/actions/support');
const { FRAME_WORDS } = await import('../lib/support/frames');
const { frameRecordFor } = await import('../lib/support/screenReach');

type Viewer = { id: number; roleId: number; permissions: string[] };

const OP = 'c0000000-0000-4000-8000-000000000001';
const OP_AWAY = 'c0000000-0000-4000-8000-000000000002';
const OP_SECRET = 'c0000000-0000-4000-8000-000000000003';
const UNIT = 5;
const UNIT_AWAY = 6;

// ── An operation's page: owner (staff), seated (roster), deputy (a live RUN grant), and a member with none ──
const OP_PERMS = ['operations:view', 'operations:create', 'user:manage:self'];
const OWNER: Viewer = { id: 11, roleId: 2, permissions: OP_PERMS };
const SEATED: Viewer = { id: 12, roleId: 2, permissions: OP_PERMS };
const DEPUTY: Viewer = { id: 13, roleId: 2, permissions: OP_PERMS };
const BYSTANDER: Viewer = { id: 14, roleId: 2, permissions: OP_PERMS };
const T_EQUAL: Viewer = { id: 40, roleId: 2, permissions: ['support:triage', ...OP_PERMS] };
const T_MANAGER: Viewer = { id: 41, roleId: 2, permissions: ['support:triage', ...OP_PERMS, 'operations:manage'] };
const T_SEATED: Viewer = { id: 42, roleId: 2, permissions: ['support:triage', ...OP_PERMS] };
const T_DEPUTY: Viewer = { id: 43, roleId: 2, permissions: ['support:triage', ...OP_PERMS] };

// ── A restricted unit's page: a member, the lead (what it owes), an outsider ──
const UNIT_PERMS = ['user:view:roster', 'user:toggle_duty', 'user:manage:self'];
const MEMBER: Viewer = { id: 21, roleId: 2, permissions: UNIT_PERMS };
const LEAD: Viewer = { id: 22, roleId: 2, permissions: UNIT_PERMS };
const OUTSIDER: Viewer = { id: 23, roleId: 2, permissions: UNIT_PERMS };
/** A member whose unit's operations reach them by a relation (they own one). */
const OP_MEMBER: Viewer = { id: 24, roleId: 2, permissions: [...UNIT_PERMS, 'operations:view'] };
const U_EQUAL: Viewer = { id: 50, roleId: 2, permissions: ['support:triage', ...UNIT_PERMS] };
const U_IN_UNIT: Viewer = { id: 51, roleId: 2, permissions: ['support:triage', ...UNIT_PERMS] };
/** units:view_all by role (resolveUnitAccess reads the role's grants): the unit whole, never what it owes. */
const U_OVERSEER: Viewer = { id: 52, roleId: 2, permissions: ['support:triage', ...UNIT_PERMS, 'units:view_all'] };
const U_CONFIG: Viewer = { id: 53, roleId: 2, permissions: ['support:triage', ...UNIT_PERMS, 'units:view_all', 'admin:config:units'] };
const U_OPS_IN_UNIT: Viewer = { id: 54, roleId: 2, permissions: ['support:triage', ...UNIT_PERMS, 'operations:view'] };
const U_OPS_MANAGER: Viewer = { id: 55, roleId: 2, permissions: ['support:triage', ...UNIT_PERMS, 'operations:view', 'operations:manage'] };

const op = (over: Record<string, unknown> = {}) => ({
    id: OP, organization_id: ORG, owner_id: OWNER.id, status: 'Scheduled', is_special: false, clearance_level: 0, is_joint: false,
    unit_id: null, description: 'Fuel run to the belt', situation: null, roe: null, aar_summary: null, ...over,
});

const envelopeOn = (view: string) => ({ screen: { view, record: null }, build: { version: '16.0.0', deploy: 'd4a91f2' }, clicks: [], console: [], struck: [] });
let n = 0;
/** One picture `reporter` files on `view`, naming `record` as the one record on screen; the report's id. */
async function file(reporter: Viewer, view: string, record: unknown, drawn?: unknown): Promise<string> {
    n += 1;
    const key = seedObject(`org/${ORG}/support/${reporter.id}-f${String(n).padStart(7, '0')}-0000-4000-8000-000000000000.webp`);
    const r = await fileSupportReport(ORG, reporter, 'bug', {
        words: `It broke, case ${n}`, envelope: envelopeOn(view), frameKey: key, frameRecord: record, ...(drawn !== undefined ? { frameDrawn: drawn } : {}),
    });
    expect(r.frameWords).toBeUndefined();
    return r.reportId;
}
const row = (id: string) => reports().find((r) => r.id === id) as Record<string, unknown>;
const relationOn = (id: string) => (row(id).frame_reach as { relation?: unknown } | null)?.relation ?? null;

/** The three places the one rule decides, each answering whether one picture is shown. */
const SURFACES: ReadonlyArray<readonly [string, (viewer: Viewer, id: string) => Promise<boolean>]> = [
    ['support_report (the picture)', async (viewer, id) => {
        const frame = (await readSupportReport(ORG, viewer, id))?.frame;
        if (frame?.state === 'shown') return true;
        expect(frame).toEqual({ state: 'withheld', words: FRAME_WORDS.reach });
        return false;
    }],
    ["the lanes' hasFrame", async (viewer, id) => {
        const lane = row(id).lane as 'app' | 'ours';
        const r = (await readTriageLanes(ORG, { lane, after: null }, viewer)).supportTriage[lane]?.rows.find((x) => x.id === id);
        expect(r).toBeDefined();
        return r?.hasFrame === true;
    }],
];
const detail = SURFACES[0][1];

beforeEach(() => {
    resetSupportWorld();
    n = 0;
    world.features = { operations: { enabled: true } };
    for (const u of [OWNER, SEATED, DEPUTY, BYSTANDER, T_EQUAL, T_MANAGER, T_SEATED, T_DEPUTY, OUTSIDER, U_EQUAL, U_CONFIG, U_OPS_MANAGER]) seedUser({ id: u.id, roleId: u.roleId });
    for (const u of [MEMBER, LEAD, OP_MEMBER, U_IN_UNIT, U_OVERSEER, U_OPS_IN_UNIT]) seedUser({ id: u.id, roleId: u.roleId });
    const users = world.tables.users as Array<Record<string, unknown>>;
    for (const id of [MEMBER.id, OP_MEMBER.id, U_IN_UNIT.id, U_OPS_IN_UNIT.id]) Object.assign(users.find((u) => u.id === id) as object, { unit_id: UNIT });
    const viewAll = { name: 'Officer', role_permissions: [{ permission: { name: 'units:view_all' } }] };
    for (const id of [U_OVERSEER.id, U_CONFIG.id]) Object.assign(users.find((u) => u.id === id) as object, { role: viewAll });
    world.tables.operations = [
        op(),
        op({ id: OP_AWAY, organization_id: OTHER_ORG, owner_id: 999, is_joint: true }),
        op({ id: OP_SECRET, owner_id: 999, clearance_level: 3 }),
    ];
    world.tables.operation_limiting_markers = [];
    world.tables.operation_award_nominations = [];
    world.tables.operation_allied_orgs = [];
    world.tables.wiki_page_links = [];
    world.tables.operation_participants = [{ operation_id: OP, user_id: SEATED.id }, { operation_id: OP, user_id: T_SEATED.id }];
    world.tables.operation_grants = [
        { organization_id: ORG, operation_id: OP, user_id: DEPUTY.id, scope: 'run' },
        { organization_id: ORG, operation_id: OP, user_id: T_DEPUTY.id, scope: 'run' },
    ];
    world.tables.units = [
        { id: UNIT, organization_id: ORG, is_restricted: true, leader_id: LEAD.id },
        { id: UNIT_AWAY, organization_id: OTHER_ORG, is_restricted: false, leader_id: null },
    ];
});

describe('the browser names the one record, and only on a relation screen', () => {
    it('the open operation on its page, the open unit on its page, nothing anywhere else', () => {
        const held = { operationId: OP, unitId: UNIT };
        expect(frameRecordFor('operation-detail', held)).toBe(OP);
        expect(frameRecordFor('unit-detail', held)).toBe('5');
        for (const screen of ['operations', 'org-chart', 'radio-control', 'a-new-view', null]) expect(frameRecordFor(screen, held), String(screen)).toBeNull();
        expect(frameRecordFor('operation-detail', { unitId: UNIT })).toBeNull();
        expect(frameRecordFor('unit-detail', { operationId: OP, unitId: null })).toBeNull();
    });
    it("a PIN operation's stub names nothing: its address draws the Operations board under the code dialog", () => {
        expect(frameRecordFor('operation-detail', { operationId: OP, operationStub: true, unitId: null })).toBeNull();
        expect(frameRecordFor('operation-detail', { operationId: OP, operationStub: false, unitId: null })).toBe(OP);
    });
});

describe('the filing records the relation, server-derived, for the one record named', () => {
    it("an operation's owner, seated member, deputy and a member with none", async () => {
        expect(relationOn(await file(OWNER, 'operation-detail', OP))).toEqual({ kind: 'operation', id: OP, host: ORG, joint: false, tie: 'staff', links: false, awards: false, orgs: [], partner: false });
        expect(relationOn(await file(SEATED, 'operation-detail', OP))).toMatchObject({ tie: 'roster' });
        expect(relationOn(await file(DEPUTY, 'operation-detail', OP))).toMatchObject({ tie: 'deputy' });
        expect(relationOn(await file(BYSTANDER, 'operation-detail', OP))).toMatchObject({ tie: 'none' });
    });
    it("a unit's member, lead and outsider; what it owes for the lead", async () => {
        expect(relationOn(await file(MEMBER, 'unit-detail', String(UNIT)))).toEqual({ kind: 'unit', id: UNIT, restricted: true, tie: 'member', owes: false, operations: false });
        expect(relationOn(await file(LEAD, 'unit-detail', String(UNIT)))).toMatchObject({ tie: 'lead', owes: true });
        expect(relationOn(await file(OUTSIDER, 'unit-detail', String(UNIT)))).toMatchObject({ tie: 'outsider', owes: false });
    });
    it("a unit page drawn while the unit was restricted keeps the restriction when the unit opens before Send", async () => {
        (world.tables.units.find((u) => u.id === UNIT) as { is_restricted: boolean }).is_restricted = false;
        expect(relationOn(await file(MEMBER, 'unit-detail', String(UNIT), { tie: 'member' }))).toMatchObject({ restricted: false });
        const id = await file(MEMBER, 'unit-detail', String(UNIT), { tie: 'member', restricted: true });
        expect(relationOn(id)).toMatchObject({ restricted: true, tie: 'member' });
        // A triager who reads the unit now only because it is open is not inside the restriction the page was drawn in.
        expect(await detail(U_EQUAL, id)).toBe(false);
    });
    it('a forged or foreign id is ignored: another org\'s operation or unit, one the reporter could not read, a bad id, a screen that is not a relation', async () => {
        expect(relationOn(await file(OWNER, 'operation-detail', OP_AWAY))).toBeNull();
        expect(relationOn(await file(OWNER, 'operation-detail', OP_SECRET))).toBeNull();
        expect(relationOn(await file(OWNER, 'operation-detail', 'not-an-id'))).toBeNull();
        expect(relationOn(await file(MEMBER, 'unit-detail', String(UNIT_AWAY)))).toBeNull();
        expect(relationOn(await file(MEMBER, 'unit-detail', '5; drop'))).toBeNull();
        resetSupportWorld();
        seedUser({ id: OWNER.id, roleId: 2 });
        Object.assign(world.tables, { operations: [op()], operation_limiting_markers: [], operation_participants: [], operation_grants: [] });
        expect(relationOn(await file({ ...OWNER, permissions: [...OP_PERMS, 'comms:manage'] }, 'radio-control', OP))).toBeNull();
    });
    it('a relation in the payload is never taken: only the id goes in', async () => {
        n += 1;
        const key = seedObject(`org/${ORG}/support/${BYSTANDER.id}-f${String(n).padStart(7, '0')}-0000-4000-8000-000000000000.webp`);
        const forged = { kind: 'operation', id: OP, host: ORG, joint: false, tie: 'staff', links: false, awards: false, orgs: [], partner: false };
        await supportActions['support:file_report']({
            organizationId: ORG, user: BYSTANDER, words: 'It broke', envelope: envelopeOn('operation-detail'), frameKey: key, frameRecord: OP,
            relation: forged, frameReach: { permissions: [], clearance: 0, markers: [], relation: forged },
        } as Parameters<(typeof supportActions)['support:file_report']>[0]);
        expect(relationOn(reports()[0].id as string)).toMatchObject({ tie: 'none' });
    });
    it('a failed read records nothing; the picture still goes, its reporter\'s alone', async () => {
        world.faults['operation_participants:select'] = { code: 'XX000', message: 'down' };
        const id = await file(SEATED, 'operation-detail', OP);
        expect(row(id).frame_path).not.toBeNull();
        expect(relationOn(id)).toBeNull();
        expect(await detail(T_SEATED, id)).toBe(false);
    });
});

describe.each(SURFACES)('%s', (_name, shown) => {
    it("the owner's operation picture: withheld from an equal triager, shown to operations:manage (staff on its own org's operation)", async () => {
        expect(await shown(T_EQUAL, await file(OWNER, 'operation-detail', OP))).toBe(false);
        expect(await shown(T_MANAGER, await file(OWNER, 'operation-detail', OP))).toBe(true);
    });
    it('a seated reporter\'s: shown to a member seated now, withheld from one with no relation', async () => {
        expect(await shown(T_SEATED, await file(SEATED, 'operation-detail', OP))).toBe(true);
        expect(await shown(T_EQUAL, await file(SEATED, 'operation-detail', OP))).toBe(false);
    });
    it("a unit member's: shown to a member of it now, withheld from an outsider", async () => {
        expect(await shown(U_IN_UNIT, await file(MEMBER, 'unit-detail', UNIT))).toBe(true);
        expect(await shown(U_EQUAL, await file(MEMBER, 'unit-detail', UNIT))).toBe(false);
    });
});

describe('an operation (the detail decides)', () => {
    it('a roster picture is shown to a live deputy and to operations:manage', async () => {
        expect(await detail(T_DEPUTY, await file(SEATED, 'operation-detail', OP))).toBe(true);
        expect(await detail(T_MANAGER, await file(SEATED, 'operation-detail', OP))).toBe(true);
    });
    it("a deputy's picture needs operations:manage: a member seated or a deputy now is not enough", async () => {
        expect(await detail(T_SEATED, await file(DEPUTY, 'operation-detail', OP))).toBe(false);
        expect(await detail(T_DEPUTY, await file(DEPUTY, 'operation-detail', OP))).toBe(false);
        expect(await detail(T_MANAGER, await file(DEPUTY, 'operation-detail', OP))).toBe(true);
    });
    it('a member with no relation: the reach rule alone, as a uniform screen', async () => {
        expect(await detail(T_EQUAL, await file(BYSTANDER, 'operation-detail', OP))).toBe(true);
    });
    it('a joint operation another org hosts that this org is no accepted ally on: nothing is recorded, and a recorded one is refused, operations:manage or not', async () => {
        expect(await detail(T_MANAGER, await file(OWNER, 'operation-detail', OP_AWAY))).toBe(false);
        const id = await file(OWNER, 'operation-detail', OP);
        (row(id).frame_reach as Record<string, unknown>).relation = { kind: 'operation', id: OP_AWAY, host: OTHER_ORG, joint: true, tie: 'none', links: false, awards: false };
        world.tables.operations.push(op({ id: OP_AWAY, organization_id: ORG }));
        expect(await detail(T_MANAGER, id)).toBe(false);
    });
    it('a recorded relation of another kind than the screen\'s is no relation: withheld', async () => {
        const id = await file(BYSTANDER, 'operation-detail', OP);
        (row(id).frame_reach as Record<string, unknown>).relation = { kind: 'unit', id: UNIT, restricted: false, tie: 'outsider', owes: false, operations: false };
        expect(await detail(T_MANAGER, id)).toBe(false);
    });
    it('a link token with no link row draws no target (withheld to every reader): no target to ask, judged as without links', async () => {
        world.tables.operations[0] = op({ situation: 'Meet at [[page:e0000000-0000-4000-8000-000000000001|Bay 3]]' });
        const id = await file(BYSTANDER, 'operation-detail', OP);
        expect(relationOn(id)).toMatchObject({ links: true, reads: [] });
        expect(await detail(T_MANAGER, id)).toBe(true);
    });
    it('a report filed before the relation was recorded stays the reporter\'s, whatever the triager holds', async () => {
        const id = await file(OWNER, 'operation-detail', OP);
        delete (row(id).frame_reach as Record<string, unknown>).relation;
        expect(await detail(T_MANAGER, id)).toBe(false);
        expect(await detail(T_SEATED, id)).toBe(false);
    });
    it('an operation gone since is withheld', async () => {
        const id = await file(SEATED, 'operation-detail', OP);
        world.tables.operations = world.tables.operations.filter((o) => o.id !== OP);
        expect(await detail(T_MANAGER, id)).toBe(false);
    });
    it('a read that fails now is "couldn\'t load", never "only the reporter", and nothing is signed', async () => {
        const id = await file(SEATED, 'operation-detail', OP);
        world.faults['operations:select'] = { code: 'XX000', message: 'down' };
        expect((await readSupportReport(ORG, T_SEATED, id))?.frame).toEqual({ state: 'unavailable', words: FRAME_WORDS.unavailable });
        expect(world.signed).toEqual([]);
    });
});

describe('a unit (the detail decides)', () => {
    it("a member's picture is shown to a units:view_all holder", async () => {
        expect(await detail(U_OVERSEER, await file(MEMBER, 'unit-detail', UNIT))).toBe(true);
    });
    it("the lead's (what the unit owes) needs admin:config:units, the lead or unit:manage:own: units:view_all or membership alone is not enough", async () => {
        expect(await detail(U_OVERSEER, await file(LEAD, 'unit-detail', UNIT))).toBe(false);
        expect(await detail(U_IN_UNIT, await file(LEAD, 'unit-detail', UNIT))).toBe(false);
        expect(await detail(U_CONFIG, await file(LEAD, 'unit-detail', UNIT))).toBe(true);
    });
    it("an outsider's (the head, the lead, the count) is shown to any triager the reach rule admits", async () => {
        expect(await detail(U_EQUAL, await file(OUTSIDER, 'unit-detail', UNIT))).toBe(true);
    });
    it('operations that reached the reporter by a relation (an owned one) need operations:manage', async () => {
        world.tables.operations.push(op({ id: 'c0000000-0000-4000-8000-000000000009', owner_id: OP_MEMBER.id, unit_id: UNIT, status: 'Concluded' }));
        Object.assign(world.tables.users.find((u) => u.id === U_OPS_MANAGER.id) as object, { unit_id: UNIT });
        const id = await file(OP_MEMBER, 'unit-detail', UNIT);
        expect(relationOn(id)).toMatchObject({ tie: 'member', operations: true });
        expect(await detail(U_OPS_IN_UNIT, id)).toBe(false);
        expect(await detail(U_OPS_MANAGER, id)).toBe(true);
    });
    it('Coming up: a seat on one of the unit\'s operations not yet concluded is a relation too', async () => {
        world.tables.operations.push(op({ id: 'c0000000-0000-4000-8000-00000000000a', owner_id: 999, unit_id: UNIT, status: 'Planning' }));
        world.tables.operation_participants.push({ operation_id: 'c0000000-0000-4000-8000-00000000000a', user_id: OP_MEMBER.id });
        expect(relationOn(await file(OP_MEMBER, 'unit-detail', UNIT))).toMatchObject({ operations: true });
    });
    it('a report filed before stays the reporter\'s; a unit gone from the org is withheld; a failed read is unavailable', async () => {
        const before = await file(MEMBER, 'unit-detail', UNIT);
        delete (row(before).frame_reach as Record<string, unknown>).relation;
        expect(await detail(U_IN_UNIT, before)).toBe(false);
        const gone = await file(MEMBER, 'unit-detail', UNIT);
        const failing = await file(MEMBER, 'unit-detail', UNIT);
        world.faults['units:select'] = { code: 'XX000', message: 'down' };
        expect((await readSupportReport(ORG, U_IN_UNIT, failing))?.frame).toEqual({ state: 'unavailable', words: FRAME_WORDS.unavailable });
        world.tables.units = world.tables.units.filter((u) => u.id !== UNIT);
        expect(await detail(U_IN_UNIT, gone)).toBe(false);
    });
});

// ── Review fixes: what the relation records must be about the page the picture drew, when it drew it ──
const PIN = 'c0000000-0000-4000-8000-0000000000b1';
const AWARDER: Viewer = { id: 15, roleId: 2, permissions: [...OP_PERMS, 'admin:award:commendation'] };
const T_NOMINEE: Viewer = { id: 44, roleId: 2, permissions: ['support:triage', ...OP_PERMS, 'admin:award:commendation'] };
const T_AWARDER: Viewer = { id: 45, roleId: 2, permissions: ['support:triage', ...OP_PERMS, 'admin:award:commendation'] };
const nomination = (state: 'open' | 'dropped') => ({
    id: 'd0000000-0000-4000-8000-000000000001', organization_id: ORG, operation_id: OP, member_id: T_NOMINEE.id,
    nominated_by: OWNER.id, why: 'Held the line at the gate', state, created_at: '2026-11-10T10:00:00Z',
});

describe("a PIN operation's stub: its address draws the Operations board (reporter-only), so nothing is recorded", () => {
    beforeEach(() => {
        world.tables.operations.push(op({ id: PIN, owner_id: 999, is_special: true }));
    });
    it('off its roster: no relation, withheld from an equal triager', async () => {
        const id = await file(BYSTANDER, 'operation-detail', PIN);
        expect(relationOn(id)).toBeNull();
        expect(await detail(T_EQUAL, id)).toBe(false);
    });
    it('on its roster the operation reads whole: recorded as the roster', async () => {
        world.tables.operation_participants.push({ operation_id: PIN, user_id: SEATED.id });
        expect(relationOn(await file(SEATED, 'operation-detail', PIN))).toMatchObject({ tie: 'roster' });
    });
});

describe('a deputy whose operation concluded between the picture and Send stays a deputy', () => {
    it('any RUN grant counts at filing, live or not: withheld from an equal triager, shown to operations:manage', async () => {
        world.tables.operations[0] = op({ status: 'Concluded' });
        const id = await file(DEPUTY, 'operation-detail', OP);
        expect(relationOn(id)).toMatchObject({ tie: 'deputy' });
        expect(await detail(T_EQUAL, id)).toBe(false);
        expect(await detail(T_MANAGER, id)).toBe(true);
    });
});

describe("the debrief's Awards panel: a nominee is never shown their own nomination", () => {
    beforeEach(() => {
        for (const u of [AWARDER, T_NOMINEE, T_AWARDER]) seedUser({ id: u.id, roleId: u.roleId });
        world.tables.operations[0] = op({ status: 'Concluded' });
        world.tables.operation_award_nominations = [nomination('open')];
    });
    it("an award holder's picture of a concluded operation: withheld from a nominee, shown to another award holder", async () => {
        const id = await file(AWARDER, 'operation-detail', OP);
        expect(relationOn(id)).toMatchObject({ tie: 'none', awards: true });
        expect(await detail(T_NOMINEE, id)).toBe(false);
        expect(await detail(T_AWARDER, id)).toBe(true);
    });
    it('a nomination closed since still withholds it', async () => {
        const id = await file(AWARDER, 'operation-detail', OP);
        world.tables.operation_award_nominations = [nomination('dropped')];
        expect(await detail(T_NOMINEE, id)).toBe(false);
    });
    it('no panel without the permission or before the close; a failed nominations read is unavailable', async () => {
        expect(relationOn(await file(BYSTANDER, 'operation-detail', OP))).toMatchObject({ awards: false });
        world.tables.operations[0] = op({ status: 'Active' });
        expect(relationOn(await file(AWARDER, 'operation-detail', OP))).toMatchObject({ awards: false });
        world.tables.operations[0] = op({ status: 'Concluded' });
        const id = await file(AWARDER, 'operation-detail', OP);
        world.faults['operation_award_nominations:select'] = { code: 'XX000', message: 'down' };
        expect((await readSupportReport(ORG, T_AWARDER, id))?.frame).toEqual({ state: 'unavailable', words: FRAME_WORDS.unavailable });
    });
});

// The Live wall (CommanderWall) draws NominateControl's "<name> is nominated" to the host's staff and deputies while the
// operation runs, beside the member's own seat; no `awards` is recorded before the close.
describe("the Live wall's Nominated mark: a nominee is never shown a staff or deputy picture of the operation", () => {
    const T_NOMINEE_MGR: Viewer = { id: 46, roleId: 2, permissions: ['support:triage', ...OP_PERMS, 'operations:manage'] };
    const nominated = (by: number) => ({ ...nomination('open'), member_id: T_NOMINEE_MGR.id, nominated_by: by });
    beforeEach(() => {
        seedUser({ id: T_NOMINEE_MGR.id, roleId: T_NOMINEE_MGR.roleId });
        world.tables.operations[0] = op({ status: 'Active' });
        world.tables.operation_participants.push({ operation_id: OP, user_id: T_NOMINEE_MGR.id });
        world.tables.operation_award_nominations = [nominated(OWNER.id)];
    });
    it.each(SURFACES)("the commander's wall: withheld from the nominee, shown to a manager not nominated (%s)", async (_name, shown) => {
        const id = await file(OWNER, 'operation-detail', OP, { tie: 'staff' });
        expect(relationOn(id)).toMatchObject({ tie: 'staff', awards: false });
        expect(await shown(T_NOMINEE_MGR, id)).toBe(false);
        expect(await shown(T_MANAGER, await file(OWNER, 'operation-detail', OP, { tie: 'staff' }))).toBe(true);
    });
    it("a deputy's wall: withheld from the nominee, shown to a manager not nominated", async () => {
        world.tables.operation_award_nominations = [nominated(DEPUTY.id)];
        const id = await file(DEPUTY, 'operation-detail', OP, { tie: 'deputy' });
        expect(relationOn(id)).toMatchObject({ tie: 'deputy', awards: false });
        expect(await detail(T_NOMINEE_MGR, id)).toBe(false);
        expect(await detail(T_MANAGER, id)).toBe(true);
    });
    it('a nomination dropped since, or the operation concluded since, still withholds it; a failed nominations read is unavailable', async () => {
        const id = await file(OWNER, 'operation-detail', OP);
        expect(relationOn(id)).toMatchObject({ tie: 'staff', awards: false });
        world.tables.operation_award_nominations = [{ ...nominated(OWNER.id), state: 'dropped' }];
        world.tables.operations[0] = op({ status: 'Concluded' });
        expect(await detail(T_NOMINEE_MGR, id)).toBe(false);
        world.faults['operation_award_nominations:select'] = { code: 'XX000', message: 'down' };
        expect((await readSupportReport(ORG, T_MANAGER, id))?.frame).toEqual({ state: 'unavailable', words: FRAME_WORDS.unavailable });
    });
    it("a roster member's picture draws no wall: the reach rule and the roster's own rule, the nomination unasked", async () => {
        const id = await file(SEATED, 'operation-detail', OP);
        expect(relationOn(id)).toMatchObject({ tie: 'roster', awards: false });
        expect(await detail(T_NOMINEE_MGR, id)).toBe(true);
    });
});

describe('the page as drawn (frameDrawn) narrows the recorded relation, never widens it', () => {
    it('a member moved out of a restricted unit with its page open files as drawn: withheld from an outsider', async () => {
        Object.assign((world.tables.users as Array<Record<string, unknown>>).find((u) => u.id === MEMBER.id) as object, { unit_id: null });
        expect(relationOn(await file(MEMBER, 'unit-detail', String(UNIT)))).toMatchObject({ tie: 'outsider' });
        const id = await file(MEMBER, 'unit-detail', String(UNIT), { tie: 'member' });
        expect(relationOn(id)).toMatchObject({ tie: 'member', owes: false });
        expect(await detail(U_EQUAL, id)).toBe(false);
        expect(await detail(U_IN_UNIT, id)).toBe(true);
    });
    it('a page that drew what the unit owes records it', async () => {
        const id = await file(MEMBER, 'unit-detail', String(UNIT), { tie: 'member', owes: true });
        expect(relationOn(id)).toMatchObject({ tie: 'member', owes: true });
        expect(await detail(U_IN_UNIT, id)).toBe(false);
        expect(await detail(U_CONFIG, id)).toBe(true);
    });
    it('an owner who handed the operation over, or a deputy revoked, with the page open files as drawn', async () => {
        world.tables.operations[0] = op({ owner_id: 999 });
        world.tables.operation_grants = [];
        const handed = await file(OWNER, 'operation-detail', OP, { tie: 'staff' });
        expect(relationOn(handed)).toMatchObject({ tie: 'staff' });
        expect(await detail(T_EQUAL, handed)).toBe(false);
        const revoked = await file(DEPUTY, 'operation-detail', OP, { tie: 'deputy' });
        expect(relationOn(revoked)).toMatchObject({ tie: 'deputy' });
        expect(await detail(T_EQUAL, revoked)).toBe(false);
        expect(relationOn(await file(BYSTANDER, 'operation-detail', OP, { tie: 'none', awards: true }))).toMatchObject({ tie: 'none', awards: true });
    });
    it("a link the page drew, edited out of the order before Send, still keeps the picture the reporter's", async () => {
        const id = await file(BYSTANDER, 'operation-detail', OP, { tie: 'none', links: true });
        expect(relationOn(id)).toMatchObject({ tie: 'none', links: true });
        expect(await detail(T_MANAGER, id)).toBe(false);
        expect(relationOn(await file(BYSTANDER, 'operation-detail', OP, { tie: 'none', links: 'yes' }))).toMatchObject({ links: false });
    });
    it('a weaker or malformed drawn value leaves the server read as it is', async () => {
        expect(relationOn(await file(LEAD, 'unit-detail', String(UNIT), { tie: 'outsider', owes: false }))).toMatchObject({ tie: 'lead', owes: true });
        expect(relationOn(await file(SEATED, 'operation-detail', OP, { tie: 'none' }))).toMatchObject({ tie: 'roster' });
        expect(relationOn(await file(OWNER, 'operation-detail', OP, { tie: 'admin' }))).toMatchObject({ tie: 'staff' });
        expect(relationOn(await file(BYSTANDER, 'operation-detail', OP, 'staff'))).toMatchObject({ tie: 'none', awards: false });
        expect(relationOn(await file(BYSTANDER, 'operation-detail', OP_SECRET, { tie: 'staff' }))).toBeNull();
    });
    it('a recorded operation relation without the awards key does not fit its shape: withheld', async () => {
        const id = await file(BYSTANDER, 'operation-detail', OP);
        delete ((row(id).frame_reach as Record<string, unknown>).relation as Record<string, unknown>).awards;
        expect(await detail(T_EQUAL, id)).toBe(false);
    });
    it('through the action: the drawn value reaches the claim', async () => {
        n += 1;
        const key = seedObject(`org/${ORG}/support/${BYSTANDER.id}-f${String(n).padStart(7, '0')}-0000-4000-8000-000000000000.webp`);
        await supportActions['support:file_report']({
            organizationId: ORG, user: BYSTANDER, words: 'It broke', envelope: envelopeOn('operation-detail'), frameKey: key, frameRecord: OP,
            frameDrawn: { tie: 'roster' },
        } as Parameters<(typeof supportActions)['support:file_report']>[0]);
        expect(relationOn(reports()[0].id as string)).toMatchObject({ tie: 'roster' });
    });
});

describe('the held page (lib/support/drawnRelation.ts)', () => {
    it('one value a record, a newer hold replacing it; a release forgets only its own', async () => {
        const { holdDrawnRelation, drawnRelationOf, operationTieOf } = await import('../lib/support/drawnRelation');
        const first = holdDrawnRelation('unit', 7, { tie: 'member', owes: false });
        expect(drawnRelationOf('unit', '7')).toEqual({ tie: 'member' });
        const second = holdDrawnRelation('unit', 7, { tie: 'lead', owes: true });
        first();
        expect(drawnRelationOf('unit', '7')).toEqual({ tie: 'lead', owes: true });
        expect(drawnRelationOf('operation', '7')).toBeNull();
        expect(drawnRelationOf(null, '7')).toBeNull();
        second();
        expect(drawnRelationOf('unit', '7')).toBeNull();
        // Two copies of one page: the newer closing leaves the older's hold, not nothing.
        const older = holdDrawnRelation('unit', 7, { tie: 'member', owes: true });
        const newer = holdDrawnRelation('unit', 7, { tie: 'open' });
        newer();
        expect(drawnRelationOf('unit', '7')).toEqual({ tie: 'member', owes: true });
        older();
        expect(drawnRelationOf('unit', '7')).toBeNull();
        expect([operationTieOf({ staff: true, deputy: true }), operationTieOf({ deputy: true, onRoster: true }), operationTieOf({ onRoster: true }), operationTieOf({}), operationTieOf(undefined)])
            .toEqual(['staff', 'deputy', 'roster', 'none', null]);
    });
    it('a link field open on screen leaves every value\'s links unjudged (no targets named) until the last one closes', async () => {
        const { holdDrawnRelation, holdOpenLinkField, drawnRelationOf } = await import('../lib/support/drawnRelation');
        const page = holdDrawnRelation('operation', OP, { tie: 'roster', links: true, reads: [`record:${OP}`] });
        const wiki = holdDrawnRelation('wiki', OP, { tie: 'reader', reads: [] });
        const box = holdOpenLinkField();
        const editor = holdOpenLinkField();
        expect(drawnRelationOf('operation', OP)).toEqual({ tie: 'roster', links: true });
        expect(drawnRelationOf('wiki', OP)).toEqual({ tie: 'reader', links: true });
        // An operation no page held: the weakest tie, with links; a wiki page or a hull no page held stays nothing.
        expect(drawnRelationOf('operation', OP_AWAY)).toEqual({ tie: 'none', links: true });
        expect(drawnRelationOf('wiki', OP_AWAY)).toBeNull();
        expect(drawnRelationOf('hull', '7')).toBeNull();
        box();
        box();
        expect(drawnRelationOf('operation', OP)).toEqual({ tie: 'roster', links: true });
        editor();
        expect(drawnRelationOf('operation', OP)).toEqual({ tie: 'roster', links: true, reads: [`record:${OP}`] });
        expect(drawnRelationOf('operation', OP_AWAY)).toBeNull();
        page();
        wiki();
    });
});

// ── What the record alone decides, and a restriction lifted after the filing ──
describe('the record decides before any read; a restriction lifted since does not open the picture', () => {
    it("a member's picture of a restricted unit opened since: withheld from a triager who reads it only because it is open now", async () => {
        const id = await file(MEMBER, 'unit-detail', String(UNIT));
        expect(relationOn(id)).toMatchObject({ restricted: true, tie: 'member' });
        world.tables.units[0] = { ...world.tables.units[0], is_restricted: false };
        expect(await detail(U_EQUAL, id)).toBe(false);
        expect(await detail(U_IN_UNIT, id)).toBe(true);
        expect(await detail(U_OVERSEER, id)).toBe(true);
    });
    it('an open unit\'s member picture is still shown to an open triager', async () => {
        world.tables.units[0] = { ...world.tables.units[0], is_restricted: false };
        const id = await file(MEMBER, 'unit-detail', String(UNIT));
        expect(relationOn(id)).toMatchObject({ restricted: false, tie: 'member' });
        expect(await detail(U_EQUAL, id)).toBe(true);
    });
    it('links drawn without their targets, or another host\'s operation that was not joint, is withheld in words even when the triager\'s clearance cannot be read now', async () => {
        const linked = await file(BYSTANDER, 'operation-detail', OP, { tie: 'none', links: true });
        expect(relationOn(linked)).toMatchObject({ links: true });
        expect(relationOn(linked)).not.toHaveProperty('reads');
        const away = await file(BYSTANDER, 'operation-detail', OP);
        (row(away).frame_reach as Record<string, unknown>).relation = { kind: 'operation', id: OP_AWAY, host: OTHER_ORG, joint: false, tie: 'none', links: false, awards: false };
        const plain = await file(SEATED, 'operation-detail', OP);
        world.faults['user_limiting_markers:select'] = { code: 'XX000', message: 'down' };
        expect((await readSupportReport(ORG, T_MANAGER, linked))?.frame).toEqual({ state: 'withheld', words: FRAME_WORDS.reach });
        expect((await readSupportReport(ORG, T_MANAGER, away))?.frame).toEqual({ state: 'withheld', words: FRAME_WORDS.reach });
        // The same failure over a picture the record does not decide is still "couldn't load".
        expect((await readSupportReport(ORG, T_SEATED, plain))?.frame).toEqual({ state: 'unavailable', words: FRAME_WORDS.unavailable });
    });
});
