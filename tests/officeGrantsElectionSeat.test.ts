import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeOfficeGrantsDb, rowsWhere, type OfficeGrantsDb, type Row } from './fixtures/officeGrantsDb';

// =============================================================================
// The delegation rule holds at the election door too
// =============================================================================
// The hand seating refuses an appointer whose ROLE lacks a released permission the seat would give
// (SEAT_GIVES_UNHELD, tests/officeGrantsDelegation.test.ts). The review found the same seat reachable another way: a
// narrower gov:admin switched the office to Elected (the delegation check ran only when the office's NAMES changed), an
// election was called and run, and the certify (which never asked the rule) seated the alt, who then held the
// permission through the office. Now the rule is asked when an office is switched to Elected (`elect`) and at the certify
// (`certify`: the certifier's role, or the system Admin role by id). Every case runs the REAL writers and the REAL
// resolver over the row store; only gov_certify_election's seat insert is modelled (009 checks membership, ban,
// candidate-certifier and capacity, never what the office gives).

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/officeGrantsDb').OfficeGrantsDb }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Row) => h.db.client.rpc(fn, a) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: async () => undefined,
        getSystemRoles: async () => ({ client: { id: R.client, name: 'Client' }, member: { id: R.member, name: 'Member' }, admin: { id: R.admin, name: 'Admin' } }),
        isClientCaller: async (_o: string, u: { roleId?: number } | null) => u?.roleId === R.client,
    };
});
vi.mock('../lib/db/notifications', () => ({ notify: async () => ({ recipientIds: [], notificationIds: [] }), resolveNotifications: async () => 0 }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: { warn: () => undefined, info: () => undefined } }));

const R = { client: 1, member: 2, admin: 4, govAdmin: 5, treasurer: 6 } as const;
const ORG = 'org-1';
const ELECTION = 70;
const iso = (ms: number) => new Date(ms).toISOString();
const CAT = ['finance:approve', 'gov:admin', 'gov:manage', 'gov:view', 'gov:electoral_officer', 'gov:participate'];
const pid = (n: string) => CAT.indexOf(n) + 1;
const grants = (role: number, names: string[]) => names.map((n) => ({ role_id: role, permission_id: pid(n) }));

const { updateGovernmentPosition } = await import('../lib/db/government/structure');
const { appointPositionHolder, ELECT_GIVES_UNHELD_WORDS, CERTIFY_GIVES_UNHELD_WORDS } = await import('../lib/db/government/internal');
const { createElection, certifyElection } = await import('../lib/db/government/elections');
const { resolveActingUser } = await import('../lib/db/officeGrants');

const GOV_PERMS = ['gov:admin', 'gov:manage', 'gov:view', 'gov:electoral_officer', 'gov:participate'];
// A narrower government administrator (no finance:approve), the alt they would seat, a treasurer-role officer and the Admin.
const GOV_ADMIN = { id: 44, roleId: R.govAdmin, permissions: GOV_PERMS };
const TREASURER = { id: 47, roleId: R.treasurer, permissions: [...GOV_PERMS, 'finance:approve'] };
const SYS_ADMIN = { id: 48, roleId: R.admin, permissions: [...CAT] };

const treasurerOffice = (over: Row = {}): Row => ({
    id: 10, organization_id: ORG, name: 'Treasurer', branch_id: 1, fill_method: 'Appointed', max_holders: 1, term_length_days: null,
    archived_at: null, permissions_granted: ['finance:approve'], can_vote_legislation: false, can_propose_legislation: false,
    can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, can_judge: false, ...over,
});

function seed(over: Record<string, Row[]> = {}): OfficeGrantsDb {
    h.db = makeOfficeGrantsDb({
        permissions: CAT.map((name, i) => ({ id: i + 1, name, description: name })),
        roles: [R.client, R.member, R.admin, R.govAdmin, R.treasurer].map((id) => ({ id, organization_id: ORG })),
        role_permissions: [
            ...grants(R.member, ['gov:view', 'gov:participate']),
            ...grants(R.admin, CAT),
            ...grants(R.govAdmin, GOV_PERMS),
            ...grants(R.treasurer, [...GOV_PERMS, 'finance:approve']),
        ],
        users: [[41, R.member], [44, R.govAdmin], [47, R.treasurer], [48, R.admin]].map(([id, role]) => ({
            id, organization_id: ORG, role_id: role, name: `m${id}`, display_name: null, deleted_at: null,
        })),
        government_branches: [{ id: 1, organization_id: ORG, name: 'Exec', branch_type: 'Executive', archived_at: null }],
        // The system Admin named finance:approve on the Treasurer and released it.
        government_positions: [treasurerOffice()],
        government_position_holders: [],
        government_elections: [],
        government_election_candidates: [],
        government_election_count_seen: [],
        organization_bans: [],
        office_grant_policy: [{ organization_id: ORG, grants_enabled: true, released: ['finance:approve'], updated_by_id: null, updated_at: '2026-10-01T00:00:00Z' }],
        ...over,
    });
    // gov_certify_election's seat insert (009 checks membership and ban, never what the office gives).
    h.db.rpc = async (fn: string, a: Row) => {
        if (fn !== 'gov_certify_election') return { data: null, error: { code: '42883', message: 'no such function' } };
        const e = h.db.tables.government_elections.find((r) => r.id === a.p_election) as Row;
        Object.assign(e, { status: 'Concluded', certified_by_id: a.p_actor, certified_at: iso(Date.now()) });
        for (const w of a.p_winner_user_ids as number[]) {
            h.db.tables.government_position_holders.push({ id: 900 + w, organization_id: ORG, position_id: e.position_id, user_id: w,
                started_at: iso(Date.now()), term_ends_at: null, ended_at: null, end_reason: null, election_id: e.id, appointed_by_id: null, term_warned_at: null });
        }
        return { data: true, error: null };
    };
    return h.db;
}

/** A counted result for the Treasurer that names member 41 the winner (the count is the clock's; not under test here). */
function countedFor41(): void {
    h.db.tables.government_elections.push({ id: ELECTION, organization_id: ORG, position_id: 10, status: 'Counted', is_by_election: false,
        certified_at: null, polls_closed_at: iso(Date.now() - 60_000), concluded_at: null });
    h.db.tables.government_election_candidates.push({ id: 1, organization_id: ORG, election_id: ELECTION, user_id: 41, is_winner: true, withdrawn_at: null });
}

const refused = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as { httpStatus?: number; clientCode?: string; message: string });
const fillOf = () => (rowsWhere(h.db, 'government_positions', { id: 10 })[0] as Row).fill_method;
const seated = () => rowsWhere(h.db, 'government_position_holders', { position_id: 10 }).filter((s) => s.ended_at == null).map((s) => s.user_id);
const actsFor41 = async () => ((await resolveActingUser({ id: 41, roleId: R.member, permissions: ['gov:view', 'gov:participate'], organizationId: ORG, role: 'Member' } as never)) as unknown as { permissions: string[] }).permissions;

beforeEach(() => { seed(); });

describe('switching an office to Elected is a seating decision', () => {
    it('the control: the narrower gov:admin may not seat anyone in the Treasurer by hand', async () => {
        const e = await refused(appointPositionHolder({ positionId: 10, userId: 41 } as never, ORG, GOV_ADMIN));
        expect(e?.clientCode).toBe('SEAT_GIVES_UNHELD');
    });

    it('nor switch it to Elected: refused in words (403), nothing written, and no election can then be called for it', async () => {
        const e = await refused(updateGovernmentPosition(10, { fillMethod: 'Elected' } as never, ORG, GOV_ADMIN));
        expect({ status: e?.httpStatus, code: e?.clientCode, words: e?.message }).toEqual({ status: 403, code: 'SEAT_GIVES_UNHELD', words: ELECT_GIVES_UNHELD_WORDS });
        expect(fillOf()).toBe('Appointed');
        expect(h.db.writes('government_positions')).toEqual([]);
        const call = await refused(createElection({ positionId: 10, title: 'snap' } as never, ORG, GOV_ADMIN));
        expect(call?.clientCode).toBe('NOT_ELECTABLE');
        expect(h.db.tables.government_elections).toEqual([]);
    });

    it('nor in the same save as other fields, or with a name list that keeps the released one', async () => {
        for (const updates of [{ fillMethod: 'Elected', name: 'Purse' }, { fillMethod: 'Elected', permissionsGranted: ['finance:approve'] }]) {
            const e = await refused(updateGovernmentPosition(10, updates as never, ORG, GOV_ADMIN));
            expect(e?.httpStatus).toBe(403);
        }
        expect(fillOf()).toBe('Appointed');
        expect(h.db.writes('government_positions')).toEqual([]);
    });

    it('the system Admin role (by id) and a role that holds the name switch it; so does anyone once it gives nothing released', async () => {
        await updateGovernmentPosition(10, { fillMethod: 'Elected' } as never, ORG, SYS_ADMIN);
        expect(fillOf()).toBe('Elected');
        seed();
        await updateGovernmentPosition(10, { fillMethod: 'Elected' } as never, ORG, TREASURER);
        expect(fillOf()).toBe('Elected');
        // Taking the name off in the same save: the office then gives nothing, so nothing is handed out.
        seed();
        await updateGovernmentPosition(10, { fillMethod: 'Elected', permissionsGranted: [] } as never, ORG, GOV_ADMIN);
        expect(fillOf()).toBe('Elected');
        // A name the org has not released gives nothing through a seat either.
        seed({ office_grant_policy: [{ organization_id: ORG, grants_enabled: true, released: [], updated_by_id: null, updated_at: '2026-10-01T00:00:00Z' }] });
        await updateGovernmentPosition(10, { fillMethod: 'Elected' } as never, ORG, GOV_ADMIN);
        expect(fillOf()).toBe('Elected');
    });

    it('an office already Elected is not re-judged by a save that re-sends its fill method', async () => {
        seed({ government_positions: [treasurerOffice({ fill_method: 'Elected' })] });
        await updateGovernmentPosition(10, { fillMethod: 'Elected', name: 'Treasurer of the Realm' } as never, ORG, GOV_ADMIN);
        expect((rowsWhere(h.db, 'government_positions', { id: 10 })[0] as Row).name).toBe('Treasurer of the Realm');
    });

    it('no actor refuses (fail closed), and so does a role that cannot be read', async () => {
        expect((await refused(updateGovernmentPosition(10, { fillMethod: 'Elected' } as never, ORG, undefined)))?.httpStatus).toBe(403);
        h.db.fail = (c) => (c.table === 'role_permissions' ? { code: 'XX000', message: 'down' } : null);
        expect((await refused(updateGovernmentPosition(10, { fillMethod: 'Elected' } as never, ORG, GOV_ADMIN)))?.message).toBe('Could not check your role.');
        expect(fillOf()).toBe('Appointed');
    });

    it('the switch lands only while the office is still not Elected as read (a change in between is the 409, never a silent pass)', async () => {
        // The office is read as Appointed; another save moves it before this one writes.
        h.db.fail = (c) => {
            if (c.table === 'government_positions' && c.verb === 'update') (rowsWhere(h.db, 'government_positions', { id: 10 })[0] as Row).fill_method = 'Merit';
            return null;
        };
        const e = await refused(updateGovernmentPosition(10, { fillMethod: 'Elected' } as never, ORG, SYS_ADMIN));
        expect({ status: e?.httpStatus, code: e?.clientCode }).toEqual({ status: 409, code: 'STALE_PREVIEW' });
        expect(fillOf()).toBe('Merit');
    });
});

describe('certifying a result is the seating', () => {
    it('the review\'s path is closed: an officer whose role lacks the released name cannot certify the Treasurer\'s result', async () => {
        seed({ government_positions: [treasurerOffice({ fill_method: 'Elected' })] });
        countedFor41();
        const e = await refused(certifyElection(ELECTION, 44, ORG, GOV_ADMIN));
        expect({ status: e?.httpStatus, code: e?.clientCode, words: e?.message }).toEqual({ status: 403, code: 'SEAT_GIVES_UNHELD', words: CERTIFY_GIVES_UNHELD_WORDS });
        expect(seated()).toEqual([]);
        expect((h.db.tables.government_elections[0] as Row).status).toBe('Counted');
        expect(await actsFor41()).not.toContain('finance:approve');
    });

    it('the certifier\'s role is read from the member row when the caller is not handed over (never a pass by omission)', async () => {
        seed({ government_positions: [treasurerOffice({ fill_method: 'Elected' })] });
        countedFor41();
        expect((await refused(certifyElection(ELECTION, 44, ORG)))?.clientCode).toBe('SEAT_GIVES_UNHELD');
        // A handed-over actor that is not the certifier is not believed either.
        expect((await refused(certifyElection(ELECTION, 44, ORG, { ...SYS_ADMIN })))?.clientCode).toBe('SEAT_GIVES_UNHELD');
        expect(seated()).toEqual([]);
    });

    it('the system Admin role certifies it, and the winner then holds the grant through the seat', async () => {
        seed({ government_positions: [treasurerOffice({ fill_method: 'Elected' })] });
        countedFor41();
        await certifyElection(ELECTION, 48, ORG, SYS_ADMIN);
        expect(seated()).toEqual([41]);
        expect(await actsFor41()).toContain('finance:approve');
    });

    it('an officer whose role holds the name certifies it', async () => {
        seed({ government_positions: [treasurerOffice({ fill_method: 'Elected' })] });
        countedFor41();
        await certifyElection(ELECTION, 47, ORG, TREASURER);
        expect(seated()).toEqual([41]);
    });

    it('an office that gives nothing released certifies as before, whoever the officer', async () => {
        seed({ government_positions: [treasurerOffice({ fill_method: 'Elected', permissions_granted: [] })] });
        countedFor41();
        await certifyElection(ELECTION, 44, ORG, GOV_ADMIN);
        expect(seated()).toEqual([41]);
    });
});
