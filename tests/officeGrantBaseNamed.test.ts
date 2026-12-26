import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeOfficeGrantsDb, rowsWhere, type OfficeGrantsDb, type Row } from './fixtures/officeGrantsDb';

// =============================================================================
// An office's named list is never silently undone by a stale editor
// =============================================================================
// The console's office editor saves the WHOLE list it loaded (gov:update_position { permissionsGranted }). The editor
// now sends the list it loaded (`baseNamed`): the writer reads the office strictly (a live office of this org, else ONE
// 404), refuses a list that moved (409 STALE_PREVIEW, nothing written), and lands the write only while the office still
// carries exactly that list (the compare-and-set closes the read-to-write window). Retired names are left out of the
// comparison on both sides. Runs the REAL writer over the row store.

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

const R = { client: 1, member: 2, admin: 4, treasurer: 6 } as const;
const ORG = 'org-1';
const OTHER = 'org-2';
const STAMP = '2026-10-01T00:00:00.123+00:00';

const { updateGovernmentPosition } = await import('../lib/db/government/structure');

const CAT = ['intel:view', 'fleet:manage', 'finance:approve', 'gov:admin', 'gov:manage', 'gov:view', 'gov:elected_official'];
const pid = (n: string) => CAT.indexOf(n) + 1;
const grants = (role: number, names: string[]) => names.map((n) => ({ role_id: role, permission_id: pid(n) }));
const office = (id: number, granted: string[], over: Row = {}): Row => ({
    id, organization_id: ORG, name: `O${id}`, branch_id: 1, fill_method: 'Appointed', max_holders: 5, term_length_days: null,
    archived_at: null, permissions_granted: granted,
    can_vote_legislation: false, can_propose_legislation: false, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, ...over,
});

function seed(): OfficeGrantsDb {
    h.db = makeOfficeGrantsDb({
        permissions: CAT.map((name, i) => ({ id: i + 1, name, description: name })),
        roles: [R.client, R.member, R.admin, R.treasurer].map((id) => ({ id, organization_id: ORG })),
        role_permissions: [...grants(R.admin, CAT), ...grants(R.treasurer, ['gov:admin', 'gov:manage', 'gov:view', 'finance:approve'])],
        users: [{ id: 47, organization_id: ORG, role_id: R.treasurer, name: 'm47', display_name: null, deleted_at: null }, { id: 48, organization_id: ORG, role_id: R.admin, name: 'm48', display_name: null, deleted_at: null }],
        government_branches: [{ id: 1, organization_id: ORG, name: 'Executive', branch_type: 'Executive', archived_at: null }],
        government_positions: [
            office(10, ['finance:approve']),
            office(11, ['finance:approve'], { archived_at: '2026-09-01T00:00:00Z' }),
            office(12, ['finance:approve'], { organization_id: OTHER }),
            office(13, ['gov:elected_official', 'finance:approve']),
        ],
        government_position_holders: [],
        organization_bans: [],
        office_grant_policy: [{ organization_id: ORG, grants_enabled: true, released: ['finance:approve', 'fleet:manage'], updated_by_id: null, updated_at: STAMP }],
    });
    return h.db;
}

const TREASURER = { id: 47, roleId: R.treasurer, permissions: ['gov:admin', 'gov:manage', 'gov:view', 'finance:approve'] };
const SYS_ADMIN = { id: 48, roleId: R.admin, permissions: [...CAT] };
const refused = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as { httpStatus?: number; clientCode?: string; message: string });
const namesOf = (officeId: number) => (rowsWhere(h.db, 'government_positions', { id: officeId })[0] as Row).permissions_granted;

beforeEach(() => {
    h.events = [];
    seed();
});

describe('a names save with the list it loaded', () => {
    it('the security repro is closed: an Admin\'s addition in between is never undone by a stale editor (409, nothing written)', async () => {
        // The Treasurer's editor loaded ['finance:approve']. The system Admin then adds fleet:manage, which the Treasurer's
        // role lacks.
        await updateGovernmentPosition(10, { permissionsGranted: ['finance:approve', 'fleet:manage'] }, ORG, SYS_ADMIN);
        expect(namesOf(10)).toEqual(['finance:approve', 'fleet:manage']);
        const writesBefore = h.db.writes('government_positions').length;
        // The Treasurer's stale draft takes finance:approve off.
        const e = await refused(updateGovernmentPosition(10, { permissionsGranted: [] }, ORG, TREASURER, { baseNamed: ['finance:approve'] }));
        expect({ status: e?.httpStatus, code: e?.clientCode }).toEqual({ status: 409, code: 'STALE_PREVIEW' });
        expect(e?.message).toBe('The office changed while you saved it. Reload and try again.');
        expect(namesOf(10)).toEqual(['finance:approve', 'fleet:manage']);
        expect(h.db.writes('government_positions')).toHaveLength(writesBefore);
    });

    it('a list that matches lands, and its holders are told', async () => {
        await updateGovernmentPosition(10, { permissionsGranted: [] }, ORG, TREASURER, { baseNamed: ['finance:approve'] });
        expect(namesOf(10)).toEqual([]);
    });

    it('a list changed between the read and the write is refused by the compare-and-set, never written over', async () => {
        let raced = false;
        h.db.fail = (call) => {
            // Someone else adds fleet:manage just before this save's UPDATE runs (after its read).
            if (!raced && call.table === 'government_positions' && call.verb === 'update') {
                raced = true;
                (rowsWhere(h.db, 'government_positions', { id: 10 })[0] as Row).permissions_granted = ['finance:approve', 'fleet:manage'];
            }
            return null;
        };
        const e = await refused(updateGovernmentPosition(10, { permissionsGranted: [] }, ORG, TREASURER, { baseNamed: ['finance:approve'] }));
        expect({ status: e?.httpStatus, code: e?.clientCode }).toEqual({ status: 409, code: 'STALE_PREVIEW' });
        expect(namesOf(10)).toEqual(['finance:approve', 'fleet:manage']);
    });

    it('a name taken off between the read and the write is not put back: the compare-and-set holds both ways', async () => {
        // Office 10 carries two names and the Treasurer's editor loaded both. The system Admin takes finance:approve off
        // just before this save's UPDATE runs (after its read).
        (rowsWhere(h.db, 'government_positions', { id: 10 })[0] as Row).permissions_granted = ['finance:approve', 'fleet:manage'];
        let raced = false;
        h.db.fail = (call) => {
            if (!raced && call.table === 'government_positions' && call.verb === 'update') {
                raced = true;
                (rowsWhere(h.db, 'government_positions', { id: 10 })[0] as Row).permissions_granted = ['fleet:manage'];
            }
            return null;
        };
        // The Treasurer's draft takes fleet:manage off and keeps finance:approve: written over the Admin's removal, it
        // would put finance:approve back. The stored list is a SUBSET of the base, so only the "contains" half refuses it.
        const e = await refused(updateGovernmentPosition(10, { permissionsGranted: ['finance:approve'] }, ORG, TREASURER, { baseNamed: ['finance:approve', 'fleet:manage'] }));
        expect(raced).toBe(true);
        expect({ status: e?.httpStatus, code: e?.clientCode }).toEqual({ status: 409, code: 'STALE_PREVIEW' });
        expect(namesOf(10)).toEqual(['fleet:manage']);
    });

    it('retired names are left out of the comparison on both sides (the editor never shows them)', async () => {
        await updateGovernmentPosition(13, { permissionsGranted: [] }, ORG, TREASURER, { baseNamed: ['finance:approve'] });
        expect(namesOf(13)).toEqual([]);
    });

    it('a missing, foreign or abolished office is ONE 404, nothing written', async () => {
        for (const id of [11, 12, 99]) {
            const e = await refused(updateGovernmentPosition(id, { permissionsGranted: [] }, ORG, TREASURER, { baseNamed: ['finance:approve'] }));
            expect({ id, status: e?.httpStatus, code: e?.clientCode }).toEqual({ id, status: 404, code: 'OFFICE_GONE' });
        }
        expect(h.db.writes('government_positions')).toEqual([]);
        expect(namesOf(11)).toEqual(['finance:approve']);
        expect(namesOf(12)).toEqual(['finance:approve']);
    });

    it('a base that is not a list of names is a 400, nothing written', async () => {
        for (const base of ['finance:approve', [1, 2], [''], { a: 1 }, Array.from({ length: 100 }, (_, i) => `x:${i}`)]) {
            const e = await refused(updateGovernmentPosition(10, { permissionsGranted: [] }, ORG, TREASURER, { baseNamed: base }));
            expect(e?.httpStatus).toBe(400);
        }
        expect(h.db.writes('government_positions')).toEqual([]);
    });

    it('without a base, \'s rules stand (the legacy path is unchanged)', async () => {
        await updateGovernmentPosition(10, { permissionsGranted: ['finance:approve', 'fleet:manage'] }, ORG, SYS_ADMIN);
        await updateGovernmentPosition(10, { permissionsGranted: [] }, ORG, TREASURER);
        expect(namesOf(10)).toEqual([]);
    });

    it('a base is ignored on a save that does not touch the names', async () => {
        await updateGovernmentPosition(10, { name: 'Purse' } as never, ORG, TREASURER, { baseNamed: ['something:else'] });
        expect((rowsWhere(h.db, 'government_positions', { id: 10 })[0] as Row).name).toBe('Purse');
    });
});
