import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
// The resolver itself, as each replica loads it: tests/setup.ts's tripwire wrapper is a held mock, which vi.resetModules keeps.
vi.unmock('../lib/db/officeGrants.js');
import { makeOfficeGrantsDb, type OfficeGrantsDb, type Row } from './fixtures/officeGrantsDb';

// =============================================================================
// The acting user's office grants (lib/db/officeGrants.ts resolveActingUser)
// =============================================================================
// Office grants go live in v16.0, opt in per org. The acting member's resolved set is their role's grants ∪
// (permissions_granted ∩ released − NEVER_OFFICE_GRANTABLE − retired) over their LIVE seats, only while the org's switch
// is on, never for a member on the system Client ROLE ID. The switch is read UNCACHED on every resolution, so a flip is
// instant on every replica; a failed read is role grants only. toUser stays synchronous and role-only, and the TIER is
// derived from role grants alone. Everything here runs the real query chain over a row store.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/officeGrantsDb').OfficeGrantsDb,
    sys: {} as Record<string, { id: number; name: string } | undefined>,
    sysThrows: false,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Row) => h.db.client.rpc(fn, a) },
        broadcastToOrg: async () => undefined,
        getSystemRoles: async () => {
            if (h.sysThrows) throw new Error('roles unreadable');
            return h.sys;
        },
    };
});

const { resolveActingUser, readOfficeGrantPolicy } = await import('../lib/db/officeGrants');
const { toUser, inferUserRoleTier } = await import('../lib/db/mappers');
const { UserRole } = await import('../types');

const ORG = 'org-1';
const OTHER = 'org-2';
const CLIENT_ROLE = 1;
const MEMBER_ROLE = 2;
const CUSTOM_ROLE = 5;
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

const MEMBER_GRANTS = ['request:accept', 'user:toggle_duty', 'gov:view'];

/** The member as the request's read hands them over: toUser over a users row with its role's grants embedded. */
function actor(id: number, roleId: number, grants: readonly string[], org = ORG) {
    const u = toUser({
        id, organization_id: org, role_id: roleId, name: `M${id}`, discord_id: String(1000 + id), created_at: iso(0),
        role: { id: roleId, name: 'r', description: null, role_permissions: grants.map((name) => ({ permission: { name } })) },
    } as unknown as Parameters<typeof toUser>[0]);
    if (!u) throw new Error('toUser');
    return u;
}

const office = (id: number, granted: string[], over: Row = {}): Row => ({
    id, organization_id: ORG, name: `Office ${id}`, fill_method: 'Appointed', archived_at: null, permissions_granted: granted, ...over,
});
const seat = (id: number, userId: number, positionId: number, over: Row = {}): Row => ({
    id, organization_id: ORG, position_id: positionId, user_id: userId, started_at: iso(Date.now() - 10 * HOUR),
    term_ends_at: null, ended_at: null, end_reason: null, ...over,
});
const policy = (enabled: boolean, released: string[], org = ORG): Row => ({
    organization_id: org, grants_enabled: enabled, released, updated_by_id: null, updated_at: '2026-10-01T00:00:00.000+00:00',
});

function seed(tables: Record<string, Row[]> = {}): OfficeGrantsDb {
    h.db = makeOfficeGrantsDb({
        office_grant_policy: [policy(true, ['intel:view', 'fleet:manage', 'request:accept', 'user:toggle_duty'])],
        government_positions: [office(10, ['intel:view', 'operations:view'])],
        government_position_holders: [seat(100, 42, 10)],
        ...tables,
    });
    return h.db;
}

beforeEach(() => {
    h.sys = { client: { id: CLIENT_ROLE, name: 'Client' }, member: { id: MEMBER_ROLE, name: 'Member' } };
    h.sysThrows = false;
    seed();
});
afterEach(() => { vi.useRealTimers(); });

const policyReads = () => h.db.reads('office_grant_policy').length;
const seatReads = () => h.db.reads('government_position_holders').length;

describe('toUser stays synchronous and role-only', () => {
    it('maps the role grants and nothing else, whatever the member sits in', () => {
        const u = actor(42, MEMBER_ROLE, MEMBER_GRANTS);
        expect(u).not.toBeInstanceOf(Promise);
        expect(u.permissions).toEqual(MEMBER_GRANTS);
        expect(u.officePermissions).toBeUndefined();
        expect(h.db.calls).toEqual([]);
    });
});

describe('the switch', () => {
    it('ON: a live seat adds the released names its office carries, on top of the role, and says which they are', async () => {
        const u = await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS));
        expect(u.permissions).toEqual([...MEMBER_GRANTS, 'intel:view']);
        expect(u.officePermissions).toEqual(['intel:view']);
        // operations:view is named by the office but not released: never conferred.
        expect(u.permissions).not.toContain('operations:view');
    });

    it('no policy row is OFF: role grants only, and the seats are never read', async () => {
        seed({ office_grant_policy: [] });
        const u = await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS));
        expect(u.permissions).toEqual(MEMBER_GRANTS);
        expect(u.officePermissions).toEqual([]);
        expect(policyReads()).toBe(1);
        expect(seatReads()).toBe(0);
    });

    it('grants_enabled false is OFF whatever is released', async () => {
        seed({ office_grant_policy: [policy(false, ['intel:view'])] });
        const u = await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS));
        expect(u.permissions).toEqual(MEMBER_GRANTS);
        expect(seatReads()).toBe(0);
    });

    it("reads THIS org's switch: another org's policy row turns nothing on", async () => {
        seed({ office_grant_policy: [policy(true, ['intel:view'], OTHER)] });
        const u = await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS));
        expect(u.permissions).toEqual(MEMBER_GRANTS);
    });

    it('a policy read that fails is role grants only: never a throw, never a 500 for the member', async () => {
        h.db.fail = (c) => (c.table === 'office_grant_policy' ? { code: '57014', message: 'timeout' } : null);
        const u = await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS));
        expect(u.permissions).toEqual(MEMBER_GRANTS);
        expect(u.officePermissions).toEqual([]);
        expect(await readOfficeGrantPolicy(ORG)).toEqual({ ok: false });
    });

    it('a seat read that fails is role grants only', async () => {
        h.db.fail = (c) => (c.table === 'government_position_holders' ? { code: '57014', message: 'timeout' } : null);
        const u = await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS));
        expect(u.permissions).toEqual(MEMBER_GRANTS);
    });
});

describe('the kill switch across two replicas: read uncached on every resolution', () => {
    it('two resolutions with the flip between them: the second sees it, on this replica and on another', async () => {
        const replicaA = resolveActingUser;
        vi.resetModules();
        const replicaB = (await import('../lib/db/officeGrants')).resolveActingUser;
        expect(replicaB).not.toBe(replicaA);

        expect((await replicaA(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).permissions).toContain('intel:view');
        expect((await replicaB(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).permissions).toContain('intel:view');

        // The owner switches grants off (one row, the database both replicas share).
        Object.assign(h.db.tables.office_grant_policy[0], { grants_enabled: false, updated_at: '2026-10-02T00:00:00.000+00:00' });

        expect((await replicaA(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).permissions).not.toContain('intel:view');
        expect((await replicaB(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).permissions).not.toContain('intel:view');
        // One policy read per resolution: nothing was cached.
        expect(policyReads()).toBe(4);

        // And back on: instant again.
        Object.assign(h.db.tables.office_grant_policy[0], { grants_enabled: true });
        expect((await replicaA(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).permissions).toContain('intel:view');
        expect(policyReads()).toBe(5);
    });
});

describe('never a Client', () => {
    it('a member on the system Client ROLE ID is granted nothing by an office, and holds only the Client set of what their role holds', async () => {
        const u = await resolveActingUser(actor(42, CLIENT_ROLE, [...MEMBER_GRANTS, 'request:create', 'marketplace:view']));
        expect(u.permissions).toEqual(['request:create', 'marketplace:view']);
        expect(u.officePermissions).toEqual([]);
        expect(seatReads()).toBe(0);
    });

    it('the Client clamp holds whatever the office policy reads: off, or unreadable', async () => {
        Object.assign(h.db.tables.office_grant_policy[0], { grants_enabled: false });
        expect((await resolveActingUser(actor(42, CLIENT_ROLE, [...MEMBER_GRANTS, 'request:rate']))).permissions).toEqual(['request:rate']);
        h.db.fail = (c) => (c.table === 'office_grant_policy' ? { code: '57014', message: 'timeout' } : null);
        expect((await resolveActingUser(actor(42, CLIENT_ROLE, [...MEMBER_GRANTS, 'request:rate']))).permissions).toEqual(['request:rate']);
        expect((await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).permissions).toEqual(MEMBER_GRANTS);
    });

    it('a Client role that cannot be placed reads every member as a Client (fail closed): the Client set only, no office', async () => {
        h.sys = {};
        expect((await resolveActingUser(actor(42, MEMBER_ROLE, [...MEMBER_GRANTS, 'request:create']))).permissions).toEqual(['request:create']);
        h.sysThrows = true;
        expect((await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).permissions).toEqual([]);
        await expect(resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS), { strict: true })).rejects.toThrow('The Client role could not be placed.');
    });
});

describe('only what is released, never the denylist or a retired name', () => {
    it('a denylisted or retired name confers nothing, released or not (the store here has no CHECK)', async () => {
        seed({
            office_grant_policy: [policy(true, ['gov:admin', 'admin:config:roles', 'user:receive:eam', 'gov:elected_official', 'intel:view'])],
            government_positions: [office(10, ['gov:admin', 'admin:config:roles', 'user:receive:eam', 'gov:elected_official', 'intel:view'])],
        });
        const u = await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS));
        expect(u.officePermissions).toEqual(['intel:view']);
        for (const p of ['gov:admin', 'admin:config:roles', 'user:receive:eam', 'gov:elected_official']) expect(u.permissions, p).not.toContain(p);
    });

    it('an office never removes a role grant, and a grant the role already holds is not called an office grant', async () => {
        const u = await resolveActingUser(actor(42, MEMBER_ROLE, [...MEMBER_GRANTS, 'intel:view']));
        expect(u.permissions).toEqual([...MEMBER_GRANTS, 'intel:view']);
        expect(u.officePermissions).toEqual([]);
    });

    it('a second resolution starts again from the role (an office grant does not stick once the switch is off)', async () => {
        const once = await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS));
        expect(once.officePermissions).toEqual(['intel:view']);
        Object.assign(h.db.tables.office_grant_policy[0], { grants_enabled: false });
        const twice = await resolveActingUser(once);
        expect(twice.permissions).toEqual(MEMBER_GRANTS);
        expect(twice.officePermissions).toEqual([]);
    });
});

describe('only a LIVE seat, in a live office, in this org', () => {
    it('an ended seat confers nothing', async () => {
        seed({ government_position_holders: [seat(100, 42, 10, { ended_at: iso(Date.now() - HOUR), end_reason: 'removed' })] });
        expect((await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).officePermissions).toEqual([]);
    });

    it('an abolished (archived) office confers nothing, even on a seat still open', async () => {
        seed({ government_positions: [office(10, ['intel:view'], { archived_at: iso(Date.now() - HOUR) })] });
        expect((await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).officePermissions).toEqual([]);
    });

    it("a seat row or an office of another org confers nothing", async () => {
        seed({ government_position_holders: [seat(100, 42, 10, { organization_id: OTHER })] });
        expect((await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).officePermissions).toEqual([]);
        seed({ government_positions: [office(10, ['intel:view'], { organization_id: OTHER })] });
        expect((await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).officePermissions).toEqual([]);
    });

    it("someone else's seat gives this member nothing", async () => {
        seed({ government_position_holders: [seat(100, 43, 10)] });
        expect((await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).officePermissions).toEqual([]);
    });

    it('the grant lapses AT THE READ when the term ends, before any it', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const now = Date.parse('2026-10-08T12:00:00.000Z');
        vi.setSystemTime(now);
        seed({ government_position_holders: [seat(100, 42, 10, { started_at: iso(now - 90 * 24 * HOUR), term_ends_at: iso(now + HOUR) })] });
        expect((await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).officePermissions).toEqual(['intel:view']);
        vi.setSystemTime(now + HOUR + 1);
        const later = await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS));
        expect(later.permissions).toEqual(MEMBER_GRANTS);
        expect(later.officePermissions).toEqual([]);
        // Nobody recorded the end: the seat row is still open.
        expect(h.db.tables.government_position_holders[0].ended_at).toBeNull();
        expect(h.db.writes()).toEqual([]);
    });
});

describe('the tier stays derived from ROLE grants', () => {
    it('an office giving a tier input (request:accept, user:toggle_duty) adds the permissions and never moves the tier', async () => {
        seed({ government_positions: [office(10, ['request:accept', 'user:toggle_duty'])] });
        const before = actor(42, CUSTOM_ROLE, ['gov:view']);
        expect(before.role).toBe(UserRole.Client);
        const u = await resolveActingUser(before);
        expect(u.permissions).toEqual(['gov:view', 'request:accept', 'user:toggle_duty']);
        expect(u.role).toBe(UserRole.Client);
        // The resolved set alone would read as a Member: the tier is never computed from it.
        expect(inferUserRoleTier(u.permissions)).toBe(UserRole.Member);
    });
});


describe('Government off: offices grant nothing', () => {
    it('with Government off a live seat gives nothing (it is read beside the switch, once, and never judged)', async () => {
        h.db.governmentOn = false;
        const u = await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS));
        expect(u.permissions).toEqual(MEMBER_GRANTS);
        expect(u.officePermissions).toEqual([]);
        expect(seatReads()).toBe(1);
    });

    it('a Government switch that cannot be read is role grants only (never a 500), and so is a stored switch that is not exactly true', async () => {
        h.db.fail = (c) => (c.table === 'settings' ? { code: '57014', message: 'timeout' } : null);
        expect((await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).officePermissions).toEqual([]);
        h.db.fail = () => null;
        h.db.tables.settings = [{ organization_id: ORG, key: 'governmentsConfig', value: { enabled: 'true' } }];
        expect((await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).officePermissions).toEqual([]);
        h.db.tables.settings = [{ organization_id: ORG, key: 'governmentsConfig', value: { enabled: true } }];
        expect((await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).officePermissions).toEqual(['intel:view']);
    });

    it("Government's switch is read uncached, only once the policy is on", async () => {
        await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS));
        await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS));
        expect(h.db.reads('settings')).toHaveLength(2);
        seed({ office_grant_policy: [] });
        await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS));
        expect(h.db.reads('settings')).toHaveLength(0);
    });
});

describe('a member with no role is never granted anything by an office', () => {
    it('role grants only, and nothing is read', async () => {
        const u = await resolveActingUser({ ...actor(42, MEMBER_ROLE, MEMBER_GRANTS), roleId: null } as unknown as ReturnType<typeof actor>);
        expect(u.officePermissions).toEqual([]);
        expect(policyReads()).toBe(0);
        expect(seatReads()).toBe(0);
    });
});

describe('the held-seat bound', () => {
    const seats = (n: number) => Array.from({ length: n }, (_, i) => seat(1000 + i, 42, 10));
    it('exactly 100 live seats is read whole; one more is not trusted (role grants only)', async () => {
        seed({ government_position_holders: seats(100) });
        expect((await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).officePermissions).toEqual(['intel:view']);
        seed({ government_position_holders: seats(101) });
        expect((await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).officePermissions).toEqual([]);
    });
});

describe('what the role already satisfies an office does not add', () => {
    it('an office naming intel:view gives nothing to a role that holds intel:view:clearance (the ladder)', async () => {
        seed({ office_grant_policy: [policy(true, ['intel:view', 'fleet:manage'])], government_positions: [office(10, ['intel:view', 'fleet:manage'])] });
        const u = await resolveActingUser(actor(42, MEMBER_ROLE, [...MEMBER_GRANTS, 'intel:view:clearance']));
        expect(u.officePermissions).toEqual(['fleet:manage']);
        expect(u.permissions).toEqual([...MEMBER_GRANTS, 'intel:view:clearance', 'fleet:manage']);
    });
});

describe("officeGrantsUntil: when the earliest seat that gives something ends", () => {
    it('the earliest term end among the seats that give one of officePermissions; an open-ended seat says nothing', async () => {
        const soon = iso(Date.now() + 2 * HOUR);
        const later = iso(Date.now() + 5 * HOUR);
        seed({
            government_positions: [office(10, ['intel:view']), office(11, ['fleet:manage']), office(12, ['gov:view'])],
            government_position_holders: [
                seat(100, 42, 10, { term_ends_at: later }),
                seat(101, 42, 11, { term_ends_at: null }),
                // gov:view is the role's already: this seat gives nothing, so its earlier end is not the one.
                seat(102, 42, 12, { term_ends_at: iso(Date.now() + HOUR) }),
            ],
            office_grant_policy: [policy(true, ['intel:view', 'fleet:manage', 'gov:view'])],
        });
        const u = await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS));
        expect(u.officePermissions).toEqual(['intel:view', 'fleet:manage']);
        expect(u.officeGrantsUntil).toBe(new Date(Date.parse(later)).toISOString());
        h.db.tables.government_position_holders[0].term_ends_at = soon;
        expect((await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).officeGrantsUntil).toBe(new Date(Date.parse(soon)).toISOString());
    });

    it('null when every giving seat is open-ended, and on every role-only answer', async () => {
        expect((await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).officeGrantsUntil).toBeNull();
        seed({ office_grant_policy: [] });
        expect((await resolveActingUser(actor(42, MEMBER_ROLE, MEMBER_GRANTS))).officeGrantsUntil).toBeNull();
    });
});
