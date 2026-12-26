import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeRowStore, systemRoleRows, type RowStore, type Row } from './fixtures/upliftRowStore';
import { NEVER_OFFICE_GRANTABLE, OFFICE_GRANT_MAX } from '../lib/officeGrants';

// =============================================================================
// Government positions: what an office may name, and who may hold one
// =============================================================================
// Offices grant nothing in v16.0 (office_grant_policy defaults OFF, no writer), but
// `government_positions.permissions_granted` used to be written straight from the
// client: gov:create_position / gov:update_position stored whatever arrived. The UI
// only ever sends ['gov:elected_official'] or [].
//
// The templates stop seeding gov:manage. Rows an org already made from the old seeds
// are left alone; the resolver's denylist makes that name inert.
//
// And an office goes only to a LIVE, non-Client member: assertGovUserInOrg now
// refuses a soft-deleted member and a member on the system Client role (by role
// id).
//
// The fake is the uplift row store: it PROJECTS selects to the named columns and
// honours eq / is / in, so a guard whose column falls out of its select goes blind
// here exactly as it would in production.

const h = vi.hoisted(() => ({
    store: null as unknown as import('./fixtures/upliftRowStore').RowStore,
    broadcasts: [] as Array<{ org: unknown; event: string }>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => (h.store.client as unknown as { from: (t: string) => unknown }).from(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
        safeFetch: async (q: PromiseLike<{ data: unknown; error: unknown }>, fallback: unknown) => {
            try { const { data, error } = await q; return error ? fallback : (data ?? fallback); } catch { return fallback; }
        },
        broadcastToOrg: (org: unknown, event: string) => { h.broadcasts.push({ org, event }); return Promise.resolve(); },
        // The real lookup, read from the store: the org's is_system roles in id order.
        getSystemRoles: async (org: string) => {
            const sys = (h.store.tables.roles ?? [])
                .filter(r => r.organization_id === org && r.is_system === true)
                .sort((a, b) => Number(a.id) - Number(b.id)) as Array<{ id: number; name: string }>;
            return sys.length >= 4 ? { client: sys[0], member: sys[1], dispatcher: sys[2], admin: sys[3] } : {};
        },
    };
});

const { createGovernmentPosition, updateGovernmentPosition } = await import('../lib/db/government/structure');
const { appointPositionHolder, unseatableWinners, GOVERNMENT_TEMPLATES } = await import('../lib/db/government/internal');
const { buildRestructurePlan } = await import('../lib/governmentTemplates');
import { SecurityDenial } from '../lib/errors';

const ORG = 'org-1';
const OTHER = 'org-2';
// A slice of the global permissions catalogue, as the migrations and the seeder write it.
const CATALOGUE = [
    'gov:view', 'gov:participate', 'gov:elected_official', 'gov:issue_orders', 'gov:manage', 'gov:admin',
    'gov:electoral_officer', 'fleet:view', 'fleet:manage', 'admin:access', 'hr:admin',
];
// Their catalogue labels, the words the roles editor shows beside each checkbox. The rest carry
// none.
const LABELS: Record<string, string> = {
    'gov:manage': 'Manage Governance',
    'gov:admin': 'Configure Government Structure',
    'gov:electoral_officer': 'Manage Elections',
    'admin:access': 'Access the Admin Dashboard',
    'hr:admin': 'Full HR Administration',
};
const [CLIENT_ROLE, MEMBER_ROLE] = [10, 11];

const seed = (): Record<string, Row[]> => ({
    permissions: CATALOGUE.map((name, i) => ({ id: i + 1, name, category: 'x', description: LABELS[name] ?? null })),
    roles: [...systemRoleRows(ORG, CLIENT_ROLE), ...systemRoleRows(OTHER, 20)],
    users: [
        { id: 42, organization_id: ORG, role_id: MEMBER_ROLE, deleted_at: null },
        { id: 43, organization_id: ORG, role_id: MEMBER_ROLE, deleted_at: '2026-09-01T00:00:00Z' },
        { id: 44, organization_id: ORG, role_id: CLIENT_ROLE, deleted_at: null },
        { id: 45, organization_id: OTHER, role_id: 21, deleted_at: null },
    ],
    government_positions: [
        { id: 3, organization_id: ORG, name: 'Clerk', max_holders: 5, fill_method: 'Appointed', can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, permissions_granted: [] },
        { id: 9, organization_id: ORG, name: 'President', max_holders: 1, fill_method: 'Elected', can_veto_legislation: true, can_call_elections: true, can_issue_orders: false, permissions_granted: ['gov:manage'] },
    ],
    government_position_holders: [],
});

beforeEach(() => {
    h.store = makeRowStore(seed());
    h.broadcasts = [];
});

const writesTo = (store: RowStore, table: string) => store.writes().filter(c => c.table === table);
const catalogueReads = (store: RowStore) => store.calls.filter(c => c.table === 'permissions');
const rejection = async (fn: () => Promise<unknown>): Promise<unknown> => {
    try { await fn(); } catch (e) { return e; }
    return null;
};
const position = (permissionsGranted: unknown) => ({ name: 'Senator', permissionsGranted } as unknown as Parameters<typeof createGovernmentPosition>[0]);
// The acting member, on the org's system Admin role (systemRoleRows: client, member, dispatcher, admin), so the delegation
// rule (tests/officeGrantsDelegation.test.ts) passes without a read and this file tests the names alone.
const SYS_ADMIN = { id: 1, roleId: CLIENT_ROLE + 3 };

describe('gov:create_position — permissions_granted is validated before the insert', () => {
    // gov:elected_official is retired (lib/retiredPermissions.ts). The legacy console still sends it on every save, so
    // it is STRIPPED, never refused: the save goes through and the office names nothing.
    it("strips the retired name the legacy console sends: ['gov:elected_official'] saves as []", async () => {
        await createGovernmentPosition(position(['gov:elected_official']), ORG);
        const insert = writesTo(h.store, 'government_positions');
        expect(insert).toHaveLength(1);
        expect(insert[0].rows?.[0].permissions_granted).toEqual([]);
        expect(catalogueReads(h.store)).toEqual([]);
    });

    it('saves an empty list, and a missing one as empty, without reading the catalogue', async () => {
        await createGovernmentPosition(position([]), ORG);
        await createGovernmentPosition({ name: 'Page' }, ORG);
        const inserts = writesTo(h.store, 'government_positions');
        expect(inserts.map(c => c.rows?.[0].permissions_granted)).toEqual([[], []]);
        expect(catalogueReads(h.store)).toEqual([]);
    });

    it('refuses gov:manage — the old template seed — by its label, and writes nothing', async () => {
        const err = await rejection(() => createGovernmentPosition(position(['gov:elected_official', 'gov:manage']), ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as SecurityDenial).message).toBe("A position can't grant Manage Governance.");
        expect((err as SecurityDenial).auditEvent).toBe('authz.office_grant.denied');
        expect(writesTo(h.store, 'government_positions')).toEqual([]);
    });

    it('refuses every never-office-grantable permission, naming its label where the catalogue has one', async () => {
        let labelled = 0;
        for (const p of NEVER_OFFICE_GRANTABLE) {
            const err = await rejection(() => createGovernmentPosition(position([p]), ORG));
            expect(err, p).toBeInstanceOf(SecurityDenial);
            if (LABELS[p]) labelled++;
            expect((err as Error).message, p).toBe(`A position can't grant ${LABELS[p] ?? p}.`);
        }
        // vacuity: both branches ran — labelled names, and names the catalogue does not label
        expect(labelled).toBe(Object.keys(LABELS).length);
        expect(NEVER_OFFICE_GRANTABLE.length).toBeGreaterThan(labelled);
        expect(writesTo(h.store, 'government_positions')).toEqual([]);
    });

    it('names several refused permissions once each, in the order sent', async () => {
        const err = await rejection(() => createGovernmentPosition(position(['hr:admin', 'gov:admin', 'hr:admin']), ORG));
        expect((err as Error).message).toBe("A position can't grant Full HR Administration or Configure Government Structure.");
        const three = await rejection(() => createGovernmentPosition(position(['gov:admin', 'admin:config:api', 'gov:manage']), ORG));
        expect((three as Error).message).toBe("A position can't grant Configure Government Structure, admin:config:api or Manage Governance.");
    });

    it('a blank label falls back to the name', async () => {
        const row = h.store.tables.permissions.find(r => r.name === 'gov:manage');
        if (row) row.description = '   ';
        const err = await rejection(() => createGovernmentPosition(position(['gov:manage']), ORG));
        expect((err as Error).message).toBe("A position can't grant gov:manage.");
    });

    it('the label read is minimal and bounded, and only the refused names are read', async () => {
        await rejection(() => createGovernmentPosition(position(['gov:elected_official', 'gov:admin']), ORG));
        const reads = catalogueReads(h.store);
        expect(reads).toHaveLength(1);
        expect(reads[0].columns).toBe('name, description');
        expect(reads[0].limit).toBe(OFFICE_GRANT_MAX);
        expect(reads[0].preds).toEqual([{ op: 'in', col: 'name', val: ['gov:admin'] }]);
    });

    it('still refuses, naming the permissions, when the labels cannot be read — and writes nothing', async () => {
        h.store.fail = c => (c.table === 'permissions' ? { code: 'XX000', message: 'down' } : null);
        const err = await rejection(() => createGovernmentPosition(position(['gov:admin', 'hr:admin']), ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).toBe("A position can't grant gov:admin or hr:admin.");
        expect((err as SecurityDenial).auditEvent).toBe('authz.office_grant.denied');
        expect(writesTo(h.store, 'government_positions')).toEqual([]);
    });

    it('refuses a permission that does not exist, naming it, and writes nothing', async () => {
        const err = await rejection(() => createGovernmentPosition(position(['gov:elected_official', 'gov:rule_forever']), ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).toBe('Unknown permission: gov:rule_forever.');
        expect(writesTo(h.store, 'government_positions')).toEqual([]);
    });

    it('names several unknown permissions', async () => {
        const err = await rejection(() => createGovernmentPosition(position(['made:up', 'also:made_up']), ORG));
        expect((err as Error).message).toBe('Unknown permissions: made:up, also:made_up.');
    });

    it('refuses a malformed name, a non-list and an over-long list', async () => {
        const tooMany = Array.from({ length: OFFICE_GRANT_MAX + 1 }, () => 'fleet:view');
        for (const bad of [['Gov:Elected_Official'], ['gov'], 'gov:elected_official', { 0: 'gov:view' }, tooMany]) {
            const err = await rejection(() => createGovernmentPosition(position(bad), ORG));
            expect(err, JSON.stringify(bad).slice(0, 60)).toBeInstanceOf(SecurityDenial);
            expect((err as Error).message).toBe('Those are not valid permissions.');
        }
        expect(writesTo(h.store, 'government_positions')).toEqual([]);
    });

    it('fails CLOSED when the catalogue cannot be read — as a failed check, not a false "unknown permission"', async () => {
        // Without the error check an outage reads as "no such permission": the member is
        // told a real permission does not exist and a false security denial is audited.
        h.store.fail = c => (c.table === 'permissions' ? { code: 'XX000', message: 'down' } : null);
        const err = await rejection(() => createGovernmentPosition(position(['fleet:view']), ORG));
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).toBe('Could not check the permissions.');
        expect(writesTo(h.store, 'government_positions')).toEqual([]);
    });

    it('reads the catalogue once, by name only, bounded', async () => {
        await createGovernmentPosition(position(['gov:view', 'fleet:view']), ORG, SYS_ADMIN);
        const reads = catalogueReads(h.store);
        expect(reads).toHaveLength(1);
        expect(reads[0].columns).toBe('name');
        expect(reads[0].limit).toBe(OFFICE_GRANT_MAX);
        expect(reads[0].preds).toEqual([{ op: 'in', col: 'name', val: ['gov:view', 'fleet:view'] }]);
    });

    it('stores the list deduplicated, in order', async () => {
        await createGovernmentPosition(position(['fleet:view', 'gov:view', 'gov:elected_official', 'fleet:view']), ORG, SYS_ADMIN);
        expect(writesTo(h.store, 'government_positions')[0].rows?.[0].permissions_granted).toEqual(['fleet:view', 'gov:view']);
    });

    it('throws on a missing org before touching the database', async () => {
        await expect(createGovernmentPosition(position([]), '')).rejects.toThrow(/organizationId is required/);
        expect(h.store.calls).toEqual([]);
    });
});

describe('gov:update_position — the same rule on the edit path', () => {
    it("saves the legacy console's list with the retired name stripped", async () => {
        await updateGovernmentPosition(3, { permissionsGranted: ['gov:elected_official'] }, ORG);
        const upd = writesTo(h.store, 'government_positions');
        expect(upd).toHaveLength(1);
        expect(h.store.tables.government_positions.find(r => r.id === 3)?.permissions_granted).toEqual([]);
    });

    it('refuses a denylisted name and leaves the row as it was', async () => {
        const err = await rejection(() => updateGovernmentPosition(3, { name: 'Renamed', permissionsGranted: ['gov:admin'] }, ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(writesTo(h.store, 'government_positions')).toEqual([]);
        expect(h.store.tables.government_positions.find(r => r.id === 3)).toMatchObject({ name: 'Clerk', permissions_granted: [] });
    });

    it('refuses an unknown name', async () => {
        const err = await rejection(() => updateGovernmentPosition(3, { permissionsGranted: ['gov:nope'] }, ORG));
        expect((err as Error).message).toBe('Unknown permission: gov:nope.');
        expect(writesTo(h.store, 'government_positions')).toEqual([]);
    });

    it('refuses null (the column is NOT NULL; it used to reach the database)', async () => {
        const err = await rejection(() => updateGovernmentPosition(3, { permissionsGranted: null as unknown as string[] }, ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(writesTo(h.store, 'government_positions')).toEqual([]);
    });

    it('an edit that does not touch the list does not read the catalogue, and leaves an old seed alone', async () => {
        await updateGovernmentPosition(9, { name: 'Head of State' }, ORG);
        expect(catalogueReads(h.store)).toEqual([]);
        expect(h.store.tables.government_positions.find(r => r.id === 9)).toMatchObject({ name: 'Head of State', permissions_granted: ['gov:manage'] });
    });

    it('throws on a missing org before touching the database', async () => {
        await expect(updateGovernmentPosition(3, { permissionsGranted: [] }, '')).rejects.toThrow(/organizationId is required/);
        expect(h.store.calls).toEqual([]);
    });
});

// The founding list (lib/governmentTemplates.ts). A template office names NO permission at all (the field is gone);
// gov_restructure (022) writes permissions_granted = '{}' for every office it inserts.
describe('the templates name no permission', () => {
    const seats = GOVERNMENT_TEMPLATES.flatMap(t => t.branches.flatMap(b => b.offices.map(p => ({ template: t.id, ...p }))));

    it('no template office carries a permission list', () => {
        for (const s of seats) expect(Object.keys(s), `${s.template} / ${s.name}`).not.toContain('permissionsGranted');
    });

    it('every legislative seat carries its power as a flag — the Prime Minister included', () => {
        const legislative = seats.filter(x => x.canProposeLegislation || x.canVoteLegislation);
        expect(legislative.length, 'vacuity: the templates have legislative seats').toBeGreaterThan(5);
        const pm = seats.find(s => s.name === 'Prime Minister');
        expect(pm?.canCallElections).toBe(true);
    });

    it('no plan the server builds names a permission', () => {
        for (const t of GOVERNMENT_TEMPLATES) {
            for (const founding of [true, false]) {
                const plan = buildRestructurePlan(t, { founding });
                expect(JSON.stringify(plan), t.id).not.toMatch(/permissions_granted|gov:/);
                // Each office the plan inserts carries no permission field at all (022 writes '{}' for it).
                for (const b of plan.branches) for (const p of b.positions) {
                    expect(Object.keys(p).filter((k) => /permission/i.test(k)), `${t.id} / ${p.name}`).toEqual([]);
                }
            }
        }
    });
});

describe('who may hold an office — a live member who is not a Client', () => {
    it('seats a live Member (the normal case)', async () => {
        await appointPositionHolder({ positionId: 3, userId: 42, appointedById: 1 }, ORG, { id: 1, permissions: ['gov:manage'] });
        expect(writesTo(h.store, 'government_position_holders')).toHaveLength(1);
    });

    it('refuses a soft-deleted member and writes nothing', async () => {
        const err = await rejection(() => appointPositionHolder({ positionId: 3, userId: 43, appointedById: 1 }, ORG, { id: 1, permissions: ['gov:manage'] }));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as SecurityDenial).auditEvent).toBe('authz.cross_org.denied');
        expect((err as SecurityDenial).auditFields).toMatchObject({ targetUserId: 43, reason: 'deleted' });
        expect(writesTo(h.store, 'government_position_holders')).toEqual([]);
    });

    it('refuses a member on the system Client role and writes nothing', async () => {
        const err = await rejection(() => appointPositionHolder({ positionId: 3, userId: 44, appointedById: 1 }, ORG, { id: 1, permissions: ['gov:manage'] }));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).toBe('A client cannot hold a position.');
        expect((err as SecurityDenial).auditFields).toMatchObject({ targetUserId: 44, reason: 'client_role' });
        expect(writesTo(h.store, 'government_position_holders')).toEqual([]);
    });

    it('decides Client by the system role ID, not the role name', async () => {
        // A custom role renamed "Client" is not the Client role; the system Client role
        // renamed is still it.
        h.store.tables.roles.push({ id: 30, organization_id: ORG, name: 'Client', is_system: false });
        h.store.tables.users.push({ id: 46, organization_id: ORG, role_id: 30, deleted_at: null });
        const client = h.store.tables.roles.find(r => r.id === CLIENT_ROLE);
        if (client) client.name = 'Customer';
        await appointPositionHolder({ positionId: 3, userId: 46, appointedById: 1 }, ORG, { id: 1, permissions: ['gov:manage'] });
        expect(writesTo(h.store, 'government_position_holders')).toHaveLength(1);
        const err = await rejection(() => appointPositionHolder({ positionId: 3, userId: 44, appointedById: 1 }, ORG, { id: 1, permissions: ['gov:manage'] }));
        expect(err).toBeInstanceOf(SecurityDenial);
    });

    it('refuses a deleted, Client or foreign election winner too', async () => {
        // Certification seats winners through gov_certify_election and refuses while any
        // winner is in this list (lib/db/government/elections.ts certifyElection).
        expect(await unseatableWinners(ORG, [42, 43, 44, 45])).toEqual([43, 44, 45]);
        expect(await unseatableWinners(ORG, [42])).toEqual([]);
        expect(writesTo(h.store, 'government_position_holders')).toEqual([]);
    });

    // A member under an active PERMANENT ban cannot be seated by hand or by a count. The terms job
    // would close the seat within the hour anyway, after the appointment (or, for a count, after
    // the incumbent had been ended to make room). A temporary ban is a lockout, not a removal, and
    // a lifted ban is over: neither stops a seat.
    const ban = (over: Row): Row => ({ id: 1, organization_id: ORG, user_id: 42, banned_at: '2026-09-01T00:00:00Z', lifted_at: null, expires_at: null, ...over });

    it('refuses a permanently banned member, in words that do not name the ban, and writes nothing', async () => {
        h.store.tables.organization_bans = [ban({})];
        const err = await rejection(() => appointPositionHolder({ positionId: 3, userId: 42, appointedById: 1 }, ORG, { id: 1, permissions: ['gov:manage'] }));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).toBe('Appointee does not belong to this organization.');
        expect((err as SecurityDenial).auditEvent).toBe('authz.cross_org.denied');
        expect((err as SecurityDenial).auditFields).toMatchObject({ targetUserId: 42, reason: 'banned' });
        expect(writesTo(h.store, 'government_position_holders')).toEqual([]);
        expect(await unseatableWinners(ORG, [42])).toEqual([42]);
    });

    it('seats a member whose ban is temporary, lifted, or in another org', async () => {
        for (const over of [{ expires_at: '2099-01-01T00:00:00Z' }, { lifted_at: '2026-09-02T00:00:00Z' }, { organization_id: OTHER }]) {
            h.store = makeRowStore({ ...seed(), organization_bans: [ban(over)] });
            await appointPositionHolder({ positionId: 3, userId: 42, appointedById: 1 }, ORG, { id: 1, permissions: ['gov:manage'] });
            expect(writesTo(h.store, 'government_position_holders'), JSON.stringify(over)).toHaveLength(1);
            expect(await unseatableWinners(ORG, [42]), JSON.stringify(over)).toEqual([]);
        }
    });

    it('fails closed when the bans cannot be read', async () => {
        h.store.fail = (c) => (c.table === 'organization_bans' ? { code: 'XX000', message: 'down' } : null);
        await expect(appointPositionHolder({ positionId: 3, userId: 42, appointedById: 1 }, ORG, { id: 1, permissions: ['gov:manage'] })).rejects.toThrow();
        await expect(unseatableWinners(ORG, [42])).rejects.toThrow();
        expect(writesTo(h.store, 'government_position_holders')).toEqual([]);
    });

    it('still refuses a member of another org', async () => {
        const err = await rejection(() => appointPositionHolder({ positionId: 3, userId: 45, appointedById: 1 }, ORG, { id: 1, permissions: ['gov:manage'] }));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).toBe('Appointee does not belong to this organization.');
        expect(writesTo(h.store, 'government_position_holders')).toEqual([]);
    });
});
