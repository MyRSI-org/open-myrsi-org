import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeOfficeGrantsDb, type OfficeGrantsDb, type Row } from './fixtures/officeGrantsDb';

// =============================================================================
// "Who holds P" unions the office holders (lib/db/permissionHolders.ts + lib/db/officeGrants.ts)
// =============================================================================
// usersHoldingPermission / userHoldsPermission answer like the gate: once an org's offices grant, a member on a LIVE
// seat of a live office whose released grants satisfy P holds P, under the org's switch (read uncached), never on the
// system Client role, never departed. Paged past PostgREST's 1,000 rows, saturated honestly. A guard that must count
// ROLE holders only passes `source: 'role'`. The real query chain runs over a row store with PostgREST's max-rows.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/officeGrantsDb').OfficeGrantsDb,
    sys: {} as Record<string, { id: number; name: string } | undefined>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t) },
        broadcastToOrg: async () => undefined,
        getSystemRoles: async () => h.sys,
    };
});
vi.mock('../lib/db/bans', () => ({ filterActivelyBanned: async () => new Set<number>() }));

const { usersHoldingPermission, userHoldsPermission, HolderLookupUnavailable, HOLDER_CAP_MAX } = await import('../lib/db/permissionHolders');
const { officeHoldersOf, grantingPolicyMemo } = await import('../lib/db/officeGrants');

const ORG = 'org-1';
const OTHER = 'org-2';
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

const CATALOGUE = ['intel:view', 'intel:view:clearance', 'gov:view', 'gov:participate', 'request:accept', 'user:toggle_duty', 'admin:user:ban', 'fleet:manage'];
const perm = (name: string) => CATALOGUE.indexOf(name) + 1;
const ROLE = { client: 1, member: 2, admin: 4, plain: 5 } as const;

const grants = (roleId: number, names: string[]): Row[] => names.map((n) => ({ role_id: roleId, permission_id: perm(n) }));
const user = (id: number, roleId: number, over: Row = {}): Row => ({ id, organization_id: ORG, role_id: roleId, deleted_at: null, ...over });
const office = (id: number, granted: string[], over: Row = {}): Row => ({ id, organization_id: ORG, name: `O${id}`, archived_at: null, permissions_granted: granted, ...over });
const seat = (id: number, userId: number, positionId: number, over: Row = {}): Row => ({
    id, organization_id: ORG, position_id: positionId, user_id: userId, started_at: iso(Date.now() - HOUR), term_ends_at: null, ended_at: null, ...over,
});
const policy = (enabled: boolean, released: string[]): Row => ({ organization_id: ORG, grants_enabled: enabled, released, updated_at: '2026-10-01T00:00:00.000+00:00' });

function seed(over: Record<string, Row[]> = {}): OfficeGrantsDb {
    h.db = makeOfficeGrantsDb({
        permissions: CATALOGUE.map((name) => ({ id: perm(name), name })),
        roles: [
            { id: ROLE.client, organization_id: ORG }, { id: ROLE.member, organization_id: ORG },
            { id: ROLE.admin, organization_id: ORG }, { id: ROLE.plain, organization_id: ORG },
            { id: 90, organization_id: OTHER },
        ],
        role_permissions: [
            ...grants(ROLE.member, ['gov:view', 'gov:participate', 'request:accept']),
            ...grants(ROLE.admin, ['gov:view', 'intel:view', 'admin:user:ban']),
            ...grants(90, ['intel:view']),
        ],
        users: [
            user(1, ROLE.admin),      // holds intel:view by role
            user(2, ROLE.member),     // holds it only through office 10 below
            user(3, ROLE.admin),      // holds it both ways: counted once
            user(4, ROLE.client),     // a Client with a seat: never
            user(5, ROLE.plain, { deleted_at: iso(Date.now() - HOUR) }), // departed, with a seat: never
            user(6, ROLE.plain),      // a seat that ended
            user(7, ROLE.plain),      // a seat past its term
            user(8, ROLE.plain),      // a seat in an abolished office
            user(9, ROLE.plain),      // a seat in an office naming intel:view:clearance (the ladder)
            user(11, ROLE.plain),     // a seat in an office naming nothing released
            { id: 50, organization_id: OTHER, role_id: 90, deleted_at: null },
        ],
        office_grant_policy: [policy(true, ['intel:view', 'intel:view:clearance', 'fleet:manage'])],
        government_positions: [
            office(10, ['intel:view']),
            office(11, ['intel:view'], { archived_at: iso(Date.now() - HOUR) }),
            office(12, ['intel:view:clearance']),
            office(13, ['operations:view']),
        ],
        government_position_holders: [
            seat(100, 2, 10), seat(101, 3, 10), seat(102, 4, 10), seat(103, 5, 10),
            seat(104, 6, 10, { ended_at: iso(Date.now() - HOUR) }),
            seat(105, 7, 10, { term_ends_at: iso(Date.now() - 1) }),
            seat(106, 8, 11),
            seat(107, 9, 12),
            seat(108, 11, 13),
        ],
        ...over,
    });
    return h.db;
}

beforeEach(() => {
    h.sys = { client: { id: ROLE.client, name: 'Client' }, member: { id: ROLE.member, name: 'Member' }, admin: { id: ROLE.admin, name: 'Admin' } };
    seed();
});

describe('usersHoldingPermission unions the office holders', () => {
    it('ON: the role holders and the members a live seat gives it to, each once, in id order', async () => {
        expect(await usersHoldingPermission(ORG, 'intel:view')).toEqual({ ids: [1, 2, 3, 9], saturated: false });
        expect(await usersHoldingPermission(ORG, 'intel:view', { countOnly: true })).toEqual({ count: 4, saturated: false });
    });

    it('OFF (or no policy row): role holders only, and no office is read', async () => {
        h.db.tables.office_grant_policy = [policy(false, ['intel:view'])];
        expect(await usersHoldingPermission(ORG, 'intel:view')).toEqual({ ids: [1, 3], saturated: false });
        h.db.tables.office_grant_policy = [];
        expect(await usersHoldingPermission(ORG, 'intel:view')).toEqual({ ids: [1, 3], saturated: false });
        expect(h.db.reads('government_positions')).toEqual([]);
    });

    it('a released list that does not cover P adds nobody', async () => {
        h.db.tables.office_grant_policy = [policy(true, ['fleet:manage'])];
        expect(await usersHoldingPermission(ORG, 'intel:view')).toEqual({ ids: [1, 3], saturated: false });
    });

    it('never a Client, even where the caller keeps Clients in (excludeClients: false); never a departed member', async () => {
        const { ids } = await usersHoldingPermission(ORG, 'intel:view', { excludeClients: false });
        expect(ids).not.toContain(4);
        expect(ids).not.toContain(5);
    });

    it("never an ended seat, a seat past its term, an abolished office, or an office naming nothing released", async () => {
        const { ids } = await usersHoldingPermission(ORG, 'intel:view');
        for (const id of [6, 7, 8, 11]) expect(ids, String(id)).not.toContain(id);
    });

    it('source: role answers the role holders only', async () => {
        expect(await usersHoldingPermission(ORG, 'intel:view', { source: 'role' })).toEqual({ ids: [1, 3], saturated: false });
        expect(h.db.reads('office_grant_policy')).toEqual([]);
    });

    it('a permission no office can grant reads no policy at all', async () => {
        expect(await usersHoldingPermission(ORG, 'admin:user:ban')).toEqual({ ids: [1, 3], saturated: false });
        expect(h.db.reads('office_grant_policy')).toEqual([]);
    });

    it('a policy read that fails answers the role holders, marked saturated (a holder may be missing)', async () => {
        h.db.fail = (c) => (c.table === 'office_grant_policy' ? { code: '57014', message: 'timeout' } : null);
        expect(await usersHoldingPermission(ORG, 'intel:view')).toEqual({ ids: [1, 3], saturated: true });
    });

    it('a seat read that fails answers the role holders, marked saturated', async () => {
        h.db.fail = (c) => (c.table === 'government_position_holders' ? { code: '57014', message: 'timeout' } : null);
        expect(await usersHoldingPermission(ORG, 'intel:view')).toEqual({ ids: [1, 3], saturated: true });
    });

    it('an office half alone (no role holds P) still answers', async () => {
        h.db.tables.role_permissions = grants(ROLE.member, ['gov:view']);
        // Member 3's role no longer holds it either; their seat in office 10 does.
        expect(await usersHoldingPermission(ORG, 'intel:view')).toEqual({ ids: [2, 3, 9], saturated: false });
        expect(await usersHoldingPermission(ORG, 'intel:view', { countOnly: true })).toEqual({ count: 3, saturated: false });
    });

    it('pages past PostgREST\'s 1,000 rows: 1,500 office-only holders are all counted', async () => {
        const many = Array.from({ length: 1500 }, (_, i) => 3000 + i);
        h.db.tables.users.push(...many.map((id) => user(id, ROLE.plain)));
        h.db.tables.government_position_holders.push(...many.map((id, i) => seat(5000 + i, id, 10)));
        const answer = await usersHoldingPermission(ORG, 'intel:view');
        expect(answer.saturated).toBe(false);
        expect(answer.ids.length).toBe(4 + 1500);
        expect(answer.ids.slice(0, 4)).toEqual([1, 2, 3, 9]);
        expect((await usersHoldingPermission(ORG, 'intel:view', { countOnly: true })).count).toBe(1504);
        // The walk really was cut by the server's page size and kept going.
        expect(h.db.reads('government_position_holders').length).toBeGreaterThan(1);
    });

    it(`past the cap (${HOLDER_CAP_MAX} members) the answer says saturated, never a confident list`, async () => {
        const many = Array.from({ length: HOLDER_CAP_MAX + 500 }, (_, i) => 3000 + i);
        h.db.tables.users.push(...many.map((id) => user(id, ROLE.plain)));
        h.db.tables.government_position_holders.push(...many.map((id, i) => seat(9000 + i, id, 10)));
        const answer = await usersHoldingPermission(ORG, 'intel:view');
        expect(answer.saturated).toBe(true);
        expect(answer.ids.length).toBeLessThanOrEqual(HOLDER_CAP_MAX);
    });
});

describe('userHoldsPermission unions the same way', () => {
    it('a member holding P only through a live seat holds it; the role holder too', async () => {
        expect(await userHoldsPermission(ORG, 2, 'intel:view')).toBe(true);
        expect(await userHoldsPermission(ORG, 1, 'intel:view')).toBe(true);
        expect(await userHoldsPermission(ORG, 9, 'intel:view')).toBe(true);
    });

    it('never a Client, an ended or lapsed seat, or an abolished office', async () => {
        for (const id of [4, 6, 7, 8, 11]) expect(await userHoldsPermission(ORG, id, 'intel:view'), String(id)).toBe(false);
        expect(await userHoldsPermission(ORG, 4, 'intel:view', { excludeClients: false })).toBe(false);
    });

    it('source: role answers the role alone', async () => {
        expect(await userHoldsPermission(ORG, 2, 'intel:view', { source: 'role' })).toBe(false);
        expect(await userHoldsPermission(ORG, 1, 'intel:view', { source: 'role' })).toBe(true);
    });

    it('OFF: the office holder does not hold it', async () => {
        h.db.tables.office_grant_policy = [policy(false, ['intel:view'])];
        expect(await userHoldsPermission(ORG, 2, 'intel:view')).toBe(false);
    });

    it('an office half that cannot be read is never "no": it throws once the role said no; a role holder needs no read', async () => {
        h.db.fail = (c) => (c.table === 'office_grant_policy' ? { code: '57014', message: 'timeout' } : null);
        await expect(userHoldsPermission(ORG, 2, 'intel:view')).rejects.toBeInstanceOf(HolderLookupUnavailable);
        expect(await userHoldsPermission(ORG, 1, 'intel:view')).toBe(true);
    });
});


describe('Government off: offices grant nothing, so they hold nothing', () => {
    it('the office holders drop out of the list, the count and the one-member answer; the role holders stay', async () => {
        h.db.governmentOn = false;
        expect(await usersHoldingPermission(ORG, 'intel:view')).toEqual({ ids: [1, 3], saturated: false });
        expect(await usersHoldingPermission(ORG, 'intel:view', { countOnly: true })).toEqual({ count: 2, saturated: false });
        expect(await userHoldsPermission(ORG, 2, 'intel:view')).toBe(false);
        expect(h.db.reads('government_position_holders')).toEqual([]);
    });

    it("Government's switch is read only once the policy says on (an org that never turned grants on pays one read)", async () => {
        h.db.tables.office_grant_policy = [];
        await usersHoldingPermission(ORG, 'intel:view');
        expect(h.db.reads('settings')).toEqual([]);
    });

    it('a Government switch that cannot be read is "could not tell": a list saturated, a count and a one-member "no" throw', async () => {
        h.db.fail = (c) => (c.table === 'settings' ? { code: '57014', message: 'timeout' } : null);
        expect(await usersHoldingPermission(ORG, 'intel:view')).toEqual({ ids: [1, 3], saturated: true });
        await expect(usersHoldingPermission(ORG, 'intel:view', { countOnly: true })).rejects.toBeInstanceOf(HolderLookupUnavailable);
        await expect(userHoldsPermission(ORG, 2, 'intel:view')).rejects.toBeInstanceOf(HolderLookupUnavailable);
    });
});

describe('a count whose office half could not be read is Unavailable, never "many"', () => {
    it('the policy read failing: the list is the role holders marked saturated; the count throws', async () => {
        h.db.fail = (c) => (c.table === 'office_grant_policy' ? { code: '57014', message: 'timeout' } : null);
        expect(await usersHoldingPermission(ORG, 'intel:view')).toEqual({ ids: [1, 3], saturated: true });
        await expect(usersHoldingPermission(ORG, 'intel:view', { countOnly: true })).rejects.toBeInstanceOf(HolderLookupUnavailable);
    });
});

describe('a Client role that cannot be placed is "could not tell", never "none"', () => {
    it('the list, the count and the one-member answer all throw, a role holder\'s too (fail closed on the role half as well, 2026-11-03)', async () => {
        h.sys = { member: { id: ROLE.member, name: 'Member' }, admin: { id: ROLE.admin, name: 'Admin' } };
        await expect(usersHoldingPermission(ORG, 'intel:view')).rejects.toBeInstanceOf(HolderLookupUnavailable);
        await expect(usersHoldingPermission(ORG, 'intel:view', { countOnly: true })).rejects.toBeInstanceOf(HolderLookupUnavailable);
        await expect(userHoldsPermission(ORG, 2, 'intel:view')).rejects.toBeInstanceOf(HolderLookupUnavailable);
        await expect(userHoldsPermission(ORG, 1, 'intel:view')).rejects.toBeInstanceOf(HolderLookupUnavailable);
    });
});

describe('a member with no role is never an office holder', () => {
    it('neither listed nor held', async () => {
        h.db.tables.users.push(user(12, null as unknown as number));
        h.db.tables.government_position_holders.push(seat(109, 12, 10));
        expect((await usersHoldingPermission(ORG, 'intel:view')).ids).not.toContain(12);
        expect(await userHoldsPermission(ORG, 12, 'intel:view')).toBe(false);
    });
});

describe('the seat cap says saturated only when a seat lies past it', () => {
    const seats = (n: number) => {
        h.db.tables.users = Array.from({ length: n }, (_, i) => user(100 + i, ROLE.plain));
        h.db.tables.government_position_holders = Array.from({ length: n }, (_, i) => seat(1000 + i, 100 + i, 10));
    };

    it('exactly the cap is whole', async () => {
        seats(3);
        expect(await officeHoldersOf(ORG, 'intel:view', 'ladder', 3)).toEqual({ state: 'ok', members: [100, 101, 102].map((id) => ({ id, roleId: ROLE.plain })), saturated: false });
    });

    it('one past it is cut, and the member past it is not named', async () => {
        seats(4);
        expect(await officeHoldersOf(ORG, 'intel:view', 'ladder', 3)).toEqual({ state: 'ok', members: [100, 101, 102].map((id) => ({ id, roleId: ROLE.plain })), saturated: true });
    });
});

describe('a walk over many members reads the policy once', () => {
    it('one memo: the policy and the Government switch are read once for the whole loop', async () => {
        const grantingPolicy = grantingPolicyMemo();
        for (const id of [2, 6, 7, 8, 9, 11]) await userHoldsPermission(ORG, id, 'intel:view', { grantingPolicy });
        expect(h.db.reads('office_grant_policy')).toHaveLength(1);
        expect(h.db.reads('settings')).toHaveLength(1);
        // Without one, each member asks again (uncached: the switch is a kill switch).
        h.db.calls.length = 0;
        for (const id of [6, 7]) await userHoldsPermission(ORG, id, 'intel:view');
        expect(h.db.reads('office_grant_policy')).toHaveLength(2);
    });
});
