import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeOfficeGrantsDb, rowsWhere, type OfficeGrantsDb, type Row } from './fixtures/officeGrantsDb';
import type { GovTick } from '../lib/sweeps';

// =============================================================================
// Every change that can change a member's office grants tells exactly those members (user_update, id-only)
// =============================================================================
// A member's client keeps its permissions until it re-reads its own record, which it does on a `user_update` naming
// it. So each site that starts or ends a seat in an office that names a grantable permission, edits an office's named
// permissions or powers, abolishes an office or branch, or writes the org's policy, emits user_update for the members
// it touched and nobody else. The real writers run over a row store; the broadcasts are read off the transport.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/officeGrantsDb').OfficeGrantsDb,
    events: [] as Array<{ org: unknown; event: string; payload: Record<string, unknown> }>,
    audits: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Row) => h.db.client.rpc(fn, a) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: async (org: unknown, event: string, payload: Record<string, unknown> = {}) => { h.events.push({ org, event, payload }); },
        getSystemRoles: async () => ({ client: { id: 1, name: 'Client' }, member: { id: 2, name: 'Member' }, admin: { id: 3, name: 'Admin' } }),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: async () => ({ recipientIds: [], notificationIds: [] }),
    resolveNotifications: async () => 0,
}));
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: { warn: () => undefined, info: () => undefined } }));

const { appointPositionHolder, vacateAllPositions } = await import('../lib/db/government/internal');
const { removePositionHolder, updateGovernmentPosition } = await import('../lib/db/government/structure');
const { resignOffice, deleteGovernmentPosition, deleteGovernmentBranch } = await import('../lib/db/government/abolish');
const { tickTerms } = await import('../lib/db/government/govClock');
const { restructureGovernment } = await import('../lib/db/government/restructure');
const { updateOfficeGrantPolicy } = await import('../lib/db/officeGrantPolicy');
const { fanOutSeatChanges, fanOutUserUpdates, USER_UPDATE_CHUNK } = await import('../lib/db/government/internal');
const { tellOfficeGrantsOnGovernmentFlip } = await import('../lib/db/officeGrants');
const { formatRestructureBase } = await import('../lib/governmentTemplates');

const ORG = 'org-1';
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const ADMIN = { id: 7, roleId: 3, permissions: ['gov:admin', 'gov:manage', 'gov:view'] };

const GRANTING = 10;   // names intel:view
const TITLE = 20;      // names nothing: a title
const NEVER = 30;      // names only gov:manage, which no office can grant

const office = (id: number, granted: string[], over: Row = {}): Row => ({
    id, organization_id: ORG, name: `O${id}`, branch_id: 1, fill_method: 'Appointed', max_holders: 50, term_length_days: null,
    archived_at: null, permissions_granted: granted,
    can_vote_legislation: false, can_propose_legislation: false, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, ...over,
});
const seat = (id: number, userId: number, positionId: number, over: Row = {}): Row => ({
    id, organization_id: ORG, position_id: positionId, user_id: userId, started_at: iso(Date.now() - 30 * DAY),
    term_ends_at: null, term_warned_at: null, ended_at: null, end_reason: null, election_id: null, appointed_by_id: null, ...over,
});
const member = (id: number, over: Row = {}): Row => ({ id, organization_id: ORG, role_id: 2, deleted_at: null, ...over });

function seed(over: Record<string, Row[]> = {}): OfficeGrantsDb {
    h.db = makeOfficeGrantsDb({
        permissions: ['intel:view', 'fleet:manage', 'gov:manage', 'gov:view'].map((name, i) => ({ id: i + 1, name, description: name })),
        users: [member(41), member(42), member(43), member(44), member(45), member(46)],
        government_branches: [{ id: 1, organization_id: ORG, name: 'Executive', branch_type: 'Executive', archived_at: null }],
        government_positions: [office(GRANTING, ['intel:view']), office(TITLE, []), office(NEVER, ['gov:manage'])],
        government_position_holders: [seat(100, 42, GRANTING), seat(101, 43, GRANTING), seat(102, 44, TITLE), seat(103, 45, NEVER)],
        government_legislation: [], government_motions: [], government_elections: [], government_election_candidates: [],
        government_orders: [], government_configs: [{ id: 1, organization_id: ORG, tabs: null }], organization_bans: [],
        office_grant_policy: [{ organization_id: ORG, grants_enabled: true, released: ['intel:view'], updated_by_id: null, updated_at: '2026-10-01T00:00:00.000+00:00' }],
        ...over,
    });
    return h.db;
}

beforeEach(() => {
    h.events = [];
    h.audits = [];
    seed();
});

/** The members told: each id-ful user_update's id (a chunk's ids each), 'self' for the id-less re-read-yourself, 'bulk' otherwise. */
const told = (): Array<number | 'bulk' | 'self'> => h.events
    .filter((e) => e.event === 'user_update')
    .flatMap((e): Array<number | 'bulk' | 'self'> => (typeof e.payload.userId === 'number' ? [e.payload.userId]
        : Array.isArray(e.payload.userIds) && e.payload.bulk === undefined ? (e.payload.userIds as number[])
            : e.payload.self === true ? ['self'] : ['bulk']));
const sorted = (xs: Array<number | 'bulk' | 'self'>) => [...xs].sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }));

describe('a seat starts', () => {
    it('appoint into an office that names a grantable permission tells the appointee, and only them', async () => {
        await appointPositionHolder({ positionId: GRANTING, userId: 46 }, ORG, ADMIN);
        expect(told()).toEqual([46]);
        // Every user_update is on this org and id-only.
        for (const e of h.events.filter((x) => x.event === 'user_update')) {
            expect(e.org).toBe(ORG);
            expect(Object.keys(e.payload)).toEqual(['userIds']);
        }
    });

    it('appoint into a title, or an office naming only a never-grantable permission, tells nobody', async () => {
        await appointPositionHolder({ positionId: TITLE, userId: 46 }, ORG, ADMIN);
        await appointPositionHolder({ positionId: NEVER, userId: 41 }, ORG, ADMIN);
        expect(told()).toEqual([]);
    });
});

describe('a seat ends', () => {
    it('remove: the unseated member of a granting office, only them', async () => {
        await removePositionHolder(100, 'removed', ORG, ADMIN);
        expect(told()).toEqual([42]);
        h.events = [];
        await removePositionHolder(102, 'removed', ORG, ADMIN);
        expect(told()).toEqual([]);
    });

    it('resign: the member who resigned from a granting office, only them', async () => {
        await resignOffice(ORG, { id: 43, permissions: ['gov:view'] }, GRANTING);
        expect(told()).toEqual([43]);
        h.events = [];
        await resignOffice(ORG, { id: 44, permissions: ['gov:view'] }, TITLE);
        expect(told()).toEqual([]);
    });

    it('the ban vacate and leaving the org (vacateAllPositions): the member, once, for all their seats', async () => {
        h.db.tables.government_position_holders.push(seat(104, 42, TITLE), seat(105, 42, GRANTING, { term_ends_at: iso(Date.now() - DAY) }));
        await vacateAllPositions(42, ORG, 'removed');
        expect(told()).toEqual([42]);
        h.events = [];
        await vacateAllPositions(44, ORG, 'org_left');
        expect(told()).toEqual([]);
    });

    it('the terms sweep: a lapse and a departed holder\'s seat in a granting office, each member once; a title tells nobody', async () => {
        const now = Date.now();
        h.db.tables.government_position_holders = [
            seat(100, 42, GRANTING, { term_ends_at: iso(now - DAY) }),      // lapsed
            seat(101, 43, GRANTING),                                         // departed (below)
            seat(102, 44, TITLE, { term_ends_at: iso(now - DAY) }),         // lapsed, a title
            seat(103, 45, GRANTING),                                         // stays
        ];
        Object.assign(rowsWhere(h.db, 'users', { id: 43 })[0], { deleted_at: iso(now - DAY / 2) });
        const tick: GovTick = {
            organizationId: ORG, job: 'government_terms', nowIso: iso(now), watchingSince: iso(now - DAY), firstWatchedAt: iso(now - 60 * DAY),
            deadlineMs: now + 60_000, log: () => undefined,
        } as GovTick;
        await tickTerms(tick);
        expect(sorted(told())).toEqual([42, 43]);
        expect(rowsWhere(h.db, 'government_position_holders', { id: 103 })[0].ended_at).toBeNull();
    });

    it('a restructure: every member whose seat it ends in a granting office, and nobody else', async () => {
        const base = formatRestructureBase({ offices: [GRANTING, TITLE, NEVER], seats: [100, 101, 102, 103] });
        h.db.rpc = async (fn: string, args: Row) => {
            if (fn !== 'gov_restructure') return { data: null, error: { code: '42883', message: 'no such function' } };
            const offices = ((args.p_base as { offices: number[] }).offices);
            const now = iso(Date.now());
            let ended = 0;
            for (const s of h.db.tables.government_position_holders) {
                if (offices.includes(s.position_id as number) && s.ended_at == null) { Object.assign(s, { ended_at: now, end_reason: 'restructured' }); ended++; }
            }
            for (const o of h.db.tables.government_positions) if (offices.includes(o.id as number)) o.archived_at = now;
            return { data: { cancelledElections: [], endedSeats: ended, lapsedSeats: 0, archivedOffices: offices.length, branches: [], offices: [] }, error: null };
        };
        await restructureGovernment(ORG, ADMIN, { templateId: 'council_elected', baseVersion: base });
        expect(sorted(told())).toEqual([42, 43]);
    });
});

describe('an office changes', () => {
    it("editing an office's named permissions tells its live holders, and nobody else", async () => {
        h.db.tables.government_position_holders.push(seat(106, 41, GRANTING, { ended_at: iso(Date.now() - DAY) }));
        await updateGovernmentPosition(GRANTING, { permissionsGranted: ['intel:view', 'fleet:manage'] }, ORG, ADMIN);
        expect(sorted(told())).toEqual([42, 43]);
        h.events = [];
        await updateGovernmentPosition(TITLE, { permissionsGranted: ['intel:view'] }, ORG, ADMIN);
        expect(told()).toEqual([44]);
    });

    it("editing an office's powers, its name, or saving the names it already carries tells nobody (no permission moves)", async () => {
        // Powers (can_*) are read by the seat checks on the server, never carried in a member's permissions.
        await updateGovernmentPosition(GRANTING, { canIssueOrders: true, canVoteLegislation: true, canProposeLegislation: true, canVetoLegislation: true, canCallElections: true }, ORG, ADMIN);
        await updateGovernmentPosition(GRANTING, { name: 'Renamed' }, ORG, ADMIN);
        await updateGovernmentPosition(GRANTING, { name: 'Renamed again', permissionsGranted: ['intel:view'] }, ORG, ADMIN);
        expect(told()).toEqual([]);
        // The names moving does tell (the control): the same office, the same holders.
        await updateGovernmentPosition(GRANTING, { permissionsGranted: ['fleet:manage', 'intel:view'] }, ORG, ADMIN);
        expect(sorted(told())).toEqual([42, 43]);
    });

    it('abolishing an office or a branch tells nobody: each is refused while a seat or an office in it is live', async () => {
        h.db.tables.government_positions.push(office(40, ['intel:view']));
        await deleteGovernmentPosition(40, ORG, ADMIN);
        expect(told()).toEqual([]);
        await expect(deleteGovernmentPosition(GRANTING, ORG, ADMIN)).rejects.toMatchObject({ clientCode: 'OFFICE_IN_USE' });
        expect(told()).toEqual([]);
        h.db.tables.government_branches.push({ id: 2, organization_id: ORG, name: 'Empty', branch_type: 'Custom', archived_at: null });
        await deleteGovernmentBranch(2, ORG);
        expect(told()).toEqual([]);
    });
});

describe('the policy changes: one id-less re-read, only when a live seat\'s grants move', () => {
    const BASE = 'ogp1:2026-10-01T00:00:00.000+00:00';

    it('turning grants off under live seats sends ONE user_update with no id: every client re-reads itself', async () => {
        await updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: false, released: [], baseVersion: BASE, actor: ADMIN });
        expect(told()).toEqual(['self']);
        const sent = h.events.filter((e) => e.event === 'user_update');
        expect(sent).toEqual([{ org: ORG, event: 'user_update', payload: { self: true } }]);
        // No member id rides the base channel: nothing says who sits in a granting office.
        expect(JSON.stringify(sent)).not.toMatch(/4[23]/);
    });

    it('however many holders: still one id-less event', async () => {
        for (let i = 0; i < 30; i++) h.db.tables.government_position_holders.push(seat(500 + i, 1000 + i, GRANTING));
        await updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: false, released: [], baseVersion: BASE, actor: ADMIN });
        expect(told()).toEqual(['self']);
    });

    it('a save that moves no live seat\'s grants tells nobody', async () => {
        // fleet:manage released: no office names it, so nobody's grants move.
        const out = await updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view', 'fleet:manage'], baseVersion: BASE, actor: ADMIN });
        expect(told()).toEqual([]);
        // The same list saved again: nothing moves.
        await updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view', 'fleet:manage'], baseVersion: out.baseVersion, actor: ADMIN });
        expect(told()).toEqual([]);
        // An office whose grants move but whose seats are all ended tells nobody either.
        seed({ government_position_holders: [seat(100, 42, GRANTING, { ended_at: iso(Date.now() - DAY) })] });
        await updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: false, released: [], baseVersion: BASE, actor: ADMIN });
        expect(told()).toEqual([]);
    });

    it('a holder read that fails tells everyone to re-read themselves (a stale screen is the worse failure)', async () => {
        h.db.fail = (c) => (c.table === 'government_position_holders' && c.verb === 'select' ? { code: '57014', message: 'timeout' } : null);
        await updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: false, released: [], baseVersion: BASE, actor: ADMIN });
        expect(told()).toEqual(['self']);
    });
});

describe("Government's switch moving starts or stops every granting office's grants", () => {
    it('with grants on: one id-less re-read, either way the switch moves', async () => {
        await tellOfficeGrantsOnGovernmentFlip(ORG, false);
        expect(told()).toEqual(['self']);
        h.events = [];
        await tellOfficeGrantsOnGovernmentFlip(ORG, true);
        expect(told()).toEqual(['self']);
    });

    it('with grants off, or nothing released, nobody is told', async () => {
        seed({ office_grant_policy: [{ organization_id: ORG, grants_enabled: false, released: ['intel:view'], updated_at: '2026-10-01T00:00:00.000+00:00' }] });
        await tellOfficeGrantsOnGovernmentFlip(ORG, false);
        seed({ office_grant_policy: [] });
        await tellOfficeGrantsOnGovernmentFlip(ORG, true);
        expect(told()).toEqual([]);
    });

    it('a policy that cannot be read tells everyone', async () => {
        h.db.fail = (c) => (c.table === 'office_grant_policy' ? { code: '57014', message: 'timeout' } : null);
        await tellOfficeGrantsOnGovernmentFlip(ORG, false);
        expect(told()).toEqual(['self']);
    });
});

describe('a seat change names its members in chunks of 100, never a bulk event', () => {
    it('130 members: two events naming 100 and 30, no bulk, no roster refetch for anyone else', () => {
        const ids = Array.from({ length: 130 }, (_, i) => 2000 + i);
        fanOutUserUpdates(ORG, ids);
        const sent = h.events.filter((e) => e.event === 'user_update').map((e) => e.payload);
        expect(USER_UPDATE_CHUNK).toBe(100);
        expect(sent).toEqual([{ userIds: ids.slice(0, 100) }, { userIds: ids.slice(100) }]);
    });

    it('a real writer (a seat change of 30 members in a granting office) sends the ids in one event, never bulk', async () => {
        const changes = Array.from({ length: 30 }, (_, i) => ({ userId: 3000 + i, positionId: GRANTING }));
        await fanOutSeatChanges(ORG, changes);
        expect(h.events.filter((e) => e.event === 'user_update').map((e) => e.payload)).toEqual([{ userIds: changes.map((c) => c.userId) }]);
    });
});

describe("a seat judges its office's names AFTER the seat is written", () => {
    it('appoint: an edit that gives a title a grantable name between the read and the seat still tells the appointee', async () => {
        // The title is read (names nothing) before the seat; the edit lands as the seat is written.
        h.db.fail = (c) => {
            if (c.table === 'government_position_holders' && c.verb === 'insert') {
                rowsWhere(h.db, 'government_positions', { id: TITLE })[0].permissions_granted = ['intel:view'];
            }
            return null;
        };
        await appointPositionHolder({ positionId: TITLE, userId: 46 }, ORG, ADMIN);
        expect(told()).toEqual([46]);
    });

});
