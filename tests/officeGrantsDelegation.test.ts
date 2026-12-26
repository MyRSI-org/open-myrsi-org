import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeOfficeGrantsDb, rowsWhere, type OfficeGrantsDb, type Row } from './fixtures/officeGrantsDb';

// =============================================================================
// The delegation rule at every door an office grant comes through
// =============================================================================
// The roles editor's not_held half (lib/db/users.ts checkRoleEscalation) already held at the released list
// (lib/db/officeGrantPolicy.ts). The verify round found two more doors a gov:admin holder on a narrower custom role could
// use to hold a permission their role lacks once the system Admin released it: naming it on an office
// (gov:create_position / gov:update_position) and seating themselves, or anyone, in an office that gives it
// (gov:appoint_holder). lib/db/officeDelegation.ts now holds the one rule at all three: a name must be one the actor's
// ROLE holds exactly (read from the database, org-scoped; never what an office gave them), unless they hold the org's
// system Admin role by id. Taking away (removing a name, unseating) stays open. Every case runs the REAL writers and the
// REAL resolver over the row store.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/officeGrantsDb').OfficeGrantsDb,
    events: [] as Array<{ event: string; payload: Record<string, unknown> }>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Row) => h.db.client.rpc(fn, a) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: async (_o: unknown, event: string, payload: Record<string, unknown> = {}) => { h.events.push({ event, payload }); },
        getSystemRoles: async () => ({ client: { id: R.client, name: 'Client' }, member: { id: R.member, name: 'Member' }, admin: { id: R.admin, name: 'Admin' } }),
        isClientCaller: async (_o: string, u: { roleId?: number } | null) => u?.roleId === R.client,
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: async () => ({ recipientIds: [], notificationIds: [] }),
    resolveNotifications: async () => 0,
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: { warn: () => undefined, info: () => undefined } }));

const R = { client: 1, member: 2, admin: 4, govAdmin: 5, treasurer: 6, foreign: 9 } as const;
const ORG = 'org-1';
const OTHER = 'org-2';
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const STAMP = '2026-10-01T00:00:00.123+00:00';

const { createGovernmentPosition, updateGovernmentPosition, removePositionHolder } = await import('../lib/db/government/structure');
const { appointPositionHolder, SEAT_GIVES_UNHELD_WORDS } = await import('../lib/db/government/internal');
const { resolveActingUser } = await import('../lib/db/officeGrants');
const { updateOfficeGrantPolicy } = await import('../lib/db/officeGrantPolicy');

const CAT = ['intel:view', 'fleet:manage', 'finance:approve', 'admin:config:roles', 'gov:admin', 'gov:manage', 'gov:view'];
const pid = (n: string) => CAT.indexOf(n) + 1;
const grants = (role: number, names: string[]) => names.map((n) => ({ role_id: role, permission_id: pid(n) }));

const office = (id: number, granted: string[], over: Row = {}): Row => ({
    id, organization_id: ORG, name: `O${id}`, branch_id: 1, fill_method: 'Appointed', max_holders: 50, term_length_days: null,
    archived_at: null, permissions_granted: granted,
    can_vote_legislation: false, can_propose_legislation: false, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, ...over,
});
const seat = (id: number, userId: number, positionId: number, over: Row = {}): Row => ({
    id, organization_id: ORG, position_id: positionId, user_id: userId, started_at: iso(Date.now() - 30 * DAY),
    term_ends_at: null, term_warned_at: null, ended_at: null, end_reason: null, election_id: null, appointed_by_id: null, ...over,
});
const member = (id: number, roleId: number | null): Row => ({ id, organization_id: ORG, role_id: roleId, name: `m${id}`, display_name: null, deleted_at: null, discord_id: `d${id}` });
const RELEASED = (released: string[], over: Row = {}): Row => ({ organization_id: ORG, grants_enabled: true, released, updated_by_id: null, updated_at: STAMP, ...over });

// The org's system Admin released finance:approve for its Treasurer (office 10). Member 44 is a government administrator on
// a custom role {gov:admin, gov:manage, gov:view}: by default only Admin holds gov:admin, so this is a role an Admin made.
function seed(over: Record<string, Row[]> = {}): OfficeGrantsDb {
    h.db = makeOfficeGrantsDb({
        permissions: CAT.map((name, i) => ({ id: i + 1, name, description: name === 'finance:approve' ? 'Approve finance entries' : name })),
        roles: ([R.client, R.member, R.admin, R.govAdmin, R.treasurer].map((id) => ({ id, organization_id: ORG })) as Row[])
            .concat([{ id: R.foreign, organization_id: OTHER }]),
        role_permissions: [
            ...grants(R.member, ['gov:view']),
            ...grants(R.admin, CAT),
            ...grants(R.govAdmin, ['gov:admin', 'gov:manage', 'gov:view']),
            ...grants(R.treasurer, ['gov:admin', 'gov:manage', 'gov:view', 'finance:approve']),
            ...grants(R.foreign, ['finance:approve', 'gov:admin']),
        ],
        users: [member(41, R.member), member(44, R.govAdmin), member(46, R.member), member(47, R.treasurer), member(48, R.admin)],
        government_branches: [{ id: 1, organization_id: ORG, name: 'Executive', branch_type: 'Executive', archived_at: null }],
        government_positions: [office(10, ['finance:approve']), office(11, ['gov:view'])],
        government_position_holders: [seat(100, 46, 10)],
        organization_bans: [],
        office_grant_policy: [RELEASED(['finance:approve'])],
        ...over,
    });
    return h.db;
}

const GOV_ADMIN = { id: 44, roleId: R.govAdmin, permissions: ['gov:admin', 'gov:manage', 'gov:view'] };
const TREASURER = { id: 47, roleId: R.treasurer, permissions: ['gov:admin', 'gov:manage', 'gov:view', 'finance:approve'] };
const SYS_ADMIN = { id: 48, roleId: R.admin, permissions: [...CAT] };
const refused = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as { httpStatus?: number; clientCode?: string; message: string });
const namesOf = (officeId: number) => (rowsWhere(h.db, 'government_positions', { id: officeId })[0] as Row).permissions_granted;
const liveSeatsOf = (officeId: number) => rowsWhere(h.db, 'government_position_holders', { position_id: officeId }).filter((s) => s.ended_at == null);
const resolved = async (u: Row) => (await resolveActingUser({ ...u, organizationId: ORG, role: 'Member' } as never)) as unknown as { permissions: string[] };

beforeEach(() => {
    h.events = [];
    seed();
});

describe('the office writer: a name the save ADDS must be one the actor\'s role holds', () => {
    it('the verify round\'s repro is closed: the narrower gov:admin cannot name the released permission on a new office', async () => {
        const e = await refused(createGovernmentPosition({ name: 'Shadow purse', branchId: 1, maxHolders: 1, permissionsGranted: ['finance:approve'] } as never, ORG, GOV_ADMIN));
        expect({ status: e?.httpStatus, code: e?.clientCode }).toEqual({ status: 403, code: 'OFFICE_GRANT_REFUSED' });
        expect(e?.message).toBe("You can't give an office a permission your role doesn't have: Approve finance entries.");
        expect(h.db.writes('government_positions')).toEqual([]);
        expect(rowsWhere(h.db, 'government_positions', { name: 'Shadow purse' })).toEqual([]);
    });

    it('nor add it to an office they sit in: refused, the office unchanged, and they still do not hold it', async () => {
        h.db.tables.government_position_holders.push(seat(200, 44, 11));
        const e = await refused(updateGovernmentPosition(11, { permissionsGranted: ['gov:view', 'finance:approve'] } as never, ORG, GOV_ADMIN));
        expect(e?.httpStatus).toBe(403);
        expect(namesOf(11)).toEqual(['gov:view']);
        expect(h.db.writes('government_positions')).toEqual([]);
        expect((await resolved({ id: 44, roleId: R.govAdmin, permissions: GOV_ADMIN.permissions })).permissions).not.toContain('finance:approve');
    });

    it('what an office gave the actor is not theirs to pass on: the role is read, never user.permissions', async () => {
        // Seated by the Admin in the Treasurer's office, 44 holds finance:approve through it, and still cannot name it.
        h.db.tables.government_position_holders.push(seat(201, 44, 10));
        const acting = await resolved({ id: 44, roleId: R.govAdmin, permissions: GOV_ADMIN.permissions });
        expect(acting.permissions).toContain('finance:approve');
        const e = await refused(createGovernmentPosition({ name: 'Purse two', branchId: 1, permissionsGranted: ['finance:approve'] } as never, ORG, { ...acting, id: 44, roleId: R.govAdmin } as never));
        expect(e?.httpStatus).toBe(403);
        expect(h.db.writes('government_positions')).toEqual([]);
    });

    it('a role from another org that holds the name does not count, and no actor refuses (fail closed)', async () => {
        for (const actor of [{ id: 44, roleId: R.foreign }, undefined]) {
            const e = await refused(createGovernmentPosition({ name: 'X', branchId: 1, permissionsGranted: ['finance:approve'] } as never, ORG, actor));
            expect(e?.httpStatus).toBe(403);
        }
        expect(h.db.writes('government_positions')).toEqual([]);
    });

    it('a role that cannot be read refuses, nothing written', async () => {
        h.db.fail = (c) => (c.table === 'role_permissions' ? { code: 'XX000', message: 'down' } : null);
        const e = await refused(createGovernmentPosition({ name: 'X', branchId: 1, permissionsGranted: ['finance:approve'] } as never, ORG, GOV_ADMIN));
        expect(e?.message).toBe('Could not check your role.');
        expect(h.db.writes('government_positions')).toEqual([]);
    });

    it('a name the role holds is open to the same actor; the system Admin role (by id) names anything; one whose role holds it too', async () => {
        await createGovernmentPosition({ name: 'Archivist', branchId: 1, permissionsGranted: ['gov:view'] } as never, ORG, GOV_ADMIN);
        expect(rowsWhere(h.db, 'government_positions', { name: 'Archivist' })[0].permissions_granted).toEqual(['gov:view']);
        await createGovernmentPosition({ name: 'Purse', branchId: 1, permissionsGranted: ['finance:approve'] } as never, ORG, SYS_ADMIN);
        await updateGovernmentPosition(11, { permissionsGranted: ['gov:view', 'finance:approve'] } as never, ORG, TREASURER);
        expect(namesOf(11)).toEqual(['gov:view', 'finance:approve']);
    });

    it('a name the office already carried may stay, and taking names away is always open', async () => {
        // Office 10 names finance:approve (the Admin's doing). 44 edits it: the name stays, gov:view is added (held).
        await updateGovernmentPosition(10, { name: 'Treasurer', permissionsGranted: ['finance:approve', 'gov:view'] } as never, ORG, GOV_ADMIN);
        expect(namesOf(10)).toEqual(['finance:approve', 'gov:view']);
        await updateGovernmentPosition(10, { permissionsGranted: [] } as never, ORG, GOV_ADMIN);
        expect(namesOf(10)).toEqual([]);
        // ...and once it is gone, putting it back is an ADD: refused.
        const e = await refused(updateGovernmentPosition(10, { permissionsGranted: ['finance:approve'] } as never, ORG, GOV_ADMIN));
        expect(e?.httpStatus).toBe(403);
        expect(namesOf(10)).toEqual([]);
    });

    it('a kept name taken off between the read and the write is never put back by the save: 409, the newer names kept', async () => {
        let raced = false;
        h.db.fail = (c) => {
            if (!raced && c.table === 'government_positions' && c.verb === 'update') {
                raced = true;
                // The Admin takes finance:approve off the office in between.
                Object.assign(h.db.tables.government_positions.find((p) => p.id === 10) as Row, { permissions_granted: [] });
            }
            return null;
        };
        const e = await refused(updateGovernmentPosition(10, { permissionsGranted: ['finance:approve'] } as never, ORG, GOV_ADMIN));
        expect({ status: e?.httpStatus, code: e?.clientCode }).toEqual({ status: 409, code: 'STALE_PREVIEW' });
        expect(e?.message).toBe('The office changed while you saved it. Reload and try again.');
        expect(namesOf(10)).toEqual([]);
        // Nothing moved for anybody: no holder was told.
        expect(h.events.filter((ev) => ev.event === 'user_update')).toEqual([]);
    });
});

describe('the hand seating: a seat may not give what the appointer\'s role lacks', () => {
    it('the verify round\'s repro is closed: the narrower gov:admin cannot seat themselves in the Treasurer\'s office', async () => {
        const e = await refused(appointPositionHolder({ positionId: 10, userId: 44 } as never, ORG, GOV_ADMIN));
        expect({ status: e?.httpStatus, code: e?.clientCode }).toEqual({ status: 403, code: 'SEAT_GIVES_UNHELD' });
        expect(e?.message).toBe(SEAT_GIVES_UNHELD_WORDS);
        expect(liveSeatsOf(10).map((s) => s.user_id)).toEqual([46]);
        expect(h.db.writes('government_position_holders')).toEqual([]);
        expect((await resolved({ id: 44, roleId: R.govAdmin, permissions: GOV_ADMIN.permissions })).permissions).not.toContain('finance:approve');
    });

    it('nor anyone else (an alt is still a grant): the rule is on the appointer, not the appointee', async () => {
        const e = await refused(appointPositionHolder({ positionId: 10, userId: 41 } as never, ORG, GOV_ADMIN));
        expect(e?.httpStatus).toBe(403);
        expect(liveSeatsOf(10).map((s) => s.user_id)).toEqual([46]);
    });

    it('judged on the stored released list whatever the switch says: turned on later, the seat would keep it', async () => {
        seed({ office_grant_policy: [RELEASED(['finance:approve'], { grants_enabled: false })] });
        const e = await refused(appointPositionHolder({ positionId: 10, userId: 44 } as never, ORG, GOV_ADMIN));
        expect(e?.httpStatus).toBe(403);
        expect(liveSeatsOf(10).map((s) => s.user_id)).toEqual([46]);
    });

    it('a name nobody released gives nothing, so it does not refuse (the release is the Admin\'s act, previewed by name)', async () => {
        seed({ office_grant_policy: [RELEASED(['intel:view'])] });
        await appointPositionHolder({ positionId: 10, userId: 44 } as never, ORG, GOV_ADMIN);
        expect(liveSeatsOf(10).map((s) => s.user_id).sort()).toEqual([44, 46]);
        seed({ office_grant_policy: [] });
        await appointPositionHolder({ positionId: 10, userId: 41 } as never, ORG, GOV_ADMIN);
        expect(liveSeatsOf(10).map((s) => s.user_id).sort()).toEqual([41, 46]);
    });

    it('an appointer whose role holds the name seats; so does the system Admin role (by id); an office naming only held names asks nothing more', async () => {
        await appointPositionHolder({ positionId: 10, userId: 47 } as never, ORG, TREASURER);
        await appointPositionHolder({ positionId: 10, userId: 41 } as never, ORG, SYS_ADMIN);
        await appointPositionHolder({ positionId: 11, userId: 44 } as never, ORG, GOV_ADMIN);
        expect(liveSeatsOf(10).map((s) => s.user_id).sort()).toEqual([41, 46, 47]);
        expect(liveSeatsOf(11).map((s) => s.user_id)).toEqual([44]);
    });

    it('fails closed: no actor, or a released list that cannot be read, refuses with no seat', async () => {
        expect((await refused(appointPositionHolder({ positionId: 10, userId: 41 } as never, ORG, { id: 44, permissions: ['gov:admin'] })))?.httpStatus).toBe(403);
        h.db.fail = (c) => (c.table === 'office_grant_policy' ? { code: 'XX000', message: 'down' } : null);
        const e = await refused(appointPositionHolder({ positionId: 10, userId: 41 } as never, ORG, GOV_ADMIN));
        expect(e?.message).toBe('Could not read which permissions offices may give. Try again.');
        expect(liveSeatsOf(10).map((s) => s.user_id)).toEqual([46]);
        expect(h.db.writes('government_position_holders')).toEqual([]);
    });

    it('unseating stays open: the narrower gov:admin removes the Treasurer', async () => {
        await removePositionHolder(100, 'removed', ORG, GOV_ADMIN);
        expect(liveSeatsOf(10)).toEqual([]);
    });
});

describe('one rule at all three doors', () => {
    it('the system Admin escape is the role ID, not its rows: an Admin role missing a catalogue name still passes, a copy of it does not', async () => {
        // The Admin role lacks fleet:manage (a permission added to the catalogue before Repair synced it). A custom role with
        // exactly the same rows (R.treasurer, rewritten) is judged on its rows.
        const rows = CAT.filter((n) => n !== 'fleet:manage');
        seed({
            role_permissions: [...grants(R.admin, rows), ...grants(R.treasurer, rows)],
            office_grant_policy: [RELEASED(['fleet:manage'])],
            government_positions: [office(12, ['fleet:manage'])],
            government_position_holders: [],
        });
        const copy = { id: 47, roleId: R.treasurer, permissions: rows };
        expect((await refused(createGovernmentPosition({ name: 'Fleet desk', branchId: 1, permissionsGranted: ['fleet:manage'] } as never, ORG, copy)))?.httpStatus).toBe(403);
        expect((await refused(appointPositionHolder({ positionId: 12, userId: 41 } as never, ORG, copy)))?.httpStatus).toBe(403);
        await createGovernmentPosition({ name: 'Fleet desk', branchId: 1, permissionsGranted: ['fleet:manage'] } as never, ORG, SYS_ADMIN);
        await appointPositionHolder({ positionId: 12, userId: 41 } as never, ORG, SYS_ADMIN);
        expect(rowsWhere(h.db, 'government_positions', { name: 'Fleet desk' })).toHaveLength(1);
        expect(liveSeatsOf(12).map((s) => s.user_id)).toEqual([41]);
    });

    it('the same actor is refused alike at the release, the office and the seat; the system Admin passes all three', async () => {
        const release = await refused(updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['finance:approve', 'fleet:manage'], baseVersion: `ogp1:${STAMP}`, actor: GOV_ADMIN }));
        const name = await refused(createGovernmentPosition({ name: 'Fleet desk', branchId: 1, permissionsGranted: ['fleet:manage'] } as never, ORG, GOV_ADMIN));
        const sit = await refused(appointPositionHolder({ positionId: 10, userId: 44 } as never, ORG, GOV_ADMIN));
        expect([release?.httpStatus, name?.httpStatus, sit?.httpStatus]).toEqual([403, 403, 403]);
        await updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['finance:approve', 'fleet:manage'], baseVersion: `ogp1:${STAMP}`, actor: SYS_ADMIN });
        await createGovernmentPosition({ name: 'Fleet desk', branchId: 1, permissionsGranted: ['fleet:manage'] } as never, ORG, SYS_ADMIN);
        await appointPositionHolder({ positionId: 10, userId: 44 } as never, ORG, SYS_ADMIN);
        expect(liveSeatsOf(10).map((s) => s.user_id).sort()).toEqual([44, 46]);
    });
});
