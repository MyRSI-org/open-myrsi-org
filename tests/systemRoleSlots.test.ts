// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { makeRowStore, type RowStore } from './fixtures/upliftRowStore';

// =============================================================================
// The Member, Dispatcher and Admin slots never land on the placed Client role, and neither Repair nor its re-seed ever
// moves the Client
// =============================================================================
//   - placeSystemRoleSlots (lib/clientRolePlacement.ts, through lib/db/common.ts getSystemRoles): a slot is the role of
//     its own name first, in every shape; position only for a slot no role names, beside a placed Client, and never onto
//     the Client, a role of another seeded name or a role another slot holds; while the Client cannot be placed a slot is
//     only a role of its own name. A renamed Admin set never becomes the Member slot.
//   - Repair (admin:db:repair) and its re-seed leave a renamed system Client placed, never inserting a second Client,
//     never flagging a legacy custom set named Client nor stripping its grants.
//   - V: Repair flags a role named Client only where no role could be the renamed Client (every other role carries a
//     seeded name) or where the runtime already places it (an org from before the flag); otherwise the Client stays
//     unplaced and Repair says why in words.
//   - The staff and command audiences never hold the Client and do hold the Admin, the four out of id order.
//   - Repair never moves the founding Admin onto the Client role when the Client is last by id.
// The REAL getSystemRoles / isClientCaller / resolveAudience / repairDatabase / seedNewOrganization over a row store, with two
// shims for what the store does not model: an inserted role gets an integer id (the store's 'roles-N' strings read as
// unplaced), and Repair's `permissions!inner(name)` embed on role_permissions is resolved.

const h = vi.hoisted(() => ({
    store: null as unknown as { client: { from: (t: string) => unknown }; tables: Record<string, Array<Record<string, unknown>>> },
    nextRoleId: 500,
}));

function wrappedFrom(table: string): unknown {
    const b = h.store.client.from(table) as Record<string, (...a: unknown[]) => unknown>;
    if (table === 'roles') {
        const withIds = (rows: unknown) => (Array.isArray(rows) ? rows : [rows]).map((r: Record<string, unknown>) => (r.id === undefined ? { ...r, id: h.nextRoleId++ } : r));
        const upsert = b.upsert;
        const insert = b.insert;
        b.upsert = (rows: unknown, opts?: unknown) => upsert(withIds(rows), opts);
        b.insert = (rows: unknown) => insert(withIds(rows));
    }
    if (table === 'role_permissions') {
        const origSelect = b.select;
        let embed = false;
        b.select = (cols?: unknown, opts?: unknown) => {
            if (typeof cols === 'string' && cols.includes('permissions!inner(name)')) { embed = true; return origSelect('role_id, permission_id', opts); }
            return origSelect(cols, opts);
        };
        const origThen = b.then;
        b.then = (res: unknown, rej: unknown) => (origThen((v: { data: Array<Record<string, unknown>> | null }) => {
            if (embed && v && Array.isArray(v.data)) {
                v.data = v.data.map((r) => ({ ...r, permissions: { name: (h.store.tables.permissions ?? []).find((p) => String(p.id) === String(r.permission_id))?.name } }));
            }
            return v;
        }) as Promise<unknown>).then(res as never, rej as never);
    }
    return b;
}

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => wrappedFrom(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

const { placeSystemRoleSlots, planSeedRoles, planSystemFlags, placeClientRole } = await import('../lib/clientRolePlacement');
const { repairDatabase } = await import('../lib/db/system');
const { resetOrgDefaults } = await import('../lib/db/seeder');
const { getSystemRoles, isClientCaller } = await import('../lib/db/common');
const { resolveAudience } = await import('../lib/db/notificationAudience');
const { cache } = await import('../lib/cache');
const { CLIENT_DEFAULT_PERMS } = await import('../lib/clientRolePermissions');

type R = { id: number; name: string; is_system: boolean };
const sys = (id: number, name: string): R => ({ id, name, is_system: true });
const custom = (id: number, name: string): R => ({ id, name, is_system: false });
const ids = (slots: ReturnType<typeof placeSystemRoleSlots>) => ({
    client: slots.client?.id, member: slots.member?.id, dispatcher: slots.dispatcher?.id, admin: slots.admin?.id,
});

const PERMS = [
    { id: 1, name: 'admin:access', description: 'x', category: 'System' },
    { id: 2, name: 'admin:config:roles', description: 'x', category: 'System' },
    { id: 3, name: 'request:dispatch', description: 'x', category: 'Requests' },
    { id: 4, name: 'hr:view', description: 'x', category: 'HR' },
    { id: 5, name: 'intel:view', description: 'x', category: 'Intel' },
    { id: 6, name: 'request:create', description: 'x', category: 'Requests' },
];
const grantsOf = (roleId: number, perms: number[]) => perms.map((permission_id) => ({ role_id: roleId, permission_id }));

let n = 0;
let ORG = '';
let store: RowStore;
function seed(roles: R[], users: Array<{ id: number; role_id: number | null }>, grants: Array<{ role_id: number; permission_id: number }>) {
    ORG = `org-system-slots-${++n}`;
    cache.invalidate(`system_roles:${ORG}`);
    store = makeRowStore({
        permissions: PERMS,
        roles: roles.map((r) => ({ ...r, organization_id: ORG, description: null })),
        role_permissions: grants,
        users: users.map((u) => ({ ...u, organization_id: ORG, deleted_at: null, departed_at: null, created_at: `2026-01-0${u.id}T00:00:00Z`, name: `u${u.id}` })),
        organization_bans: [],
        organizations: [{ id: ORG, name: 'Org', member_count: 1, pricing_tier: 'free', tier_override: null, subscription_status: null, stripe_subscription_id: null, over_cap_grace_until: null }],
    });
    h.store = store as unknown as typeof h.store;
}
const reseeded = () => store.calls.filter((c) => c.table === 'service_types' && c.verb === 'upsert').length;
const flagged = () => store.tables.roles.filter((r) => r.is_system === true).map((r) => Number(r.id)).sort((a, b) => a - b);
const roleRows = () => store.tables.roles.map((r) => `${String(r.id)}:${String(r.name)}:${r.is_system ? 'sys' : 'custom'}`);
// Repair's step 0 first fills the catalogue with every GLOBAL_PERMISSIONS row, so names are read from the store's catalogue.
const grantNames = (roleId: number) => store.tables.role_permissions.filter((g) => g.role_id === roleId)
    .map((g) => String(store.tables.permissions.find((p) => String(p.id) === String(g.permission_id))?.name)).sort();
/** The role holds every permission the catalogue had before Repair ran, and at least as many as the catalogue's live rows less the retired. */
const holdsEveryPermission = (roleId: number) => PERMS.every((p) => grantNames(roleId).includes(p.name)) && grantNames(roleId).length > PERMS.length;
const clientNow = async () => (await getSystemRoles(ORG)).client?.id ?? null;
/**
 * Repair's steps that move permissions are the system Admin role's, so Repair runs as a member on the Admin slot as the org
 * places it now (an existing one, else member 99 put there); with no Admin slot placed, as the org's first member (or member 99
 * on no set in an org with none).
 */
async function repairAsAdmin() {
    const admin = (await getSystemRoles(ORG)).admin?.id ?? null;
    let actor = admin === null ? store.tables.users[0] : store.tables.users.find((u) => u.role_id === admin && !u.deleted_at);
    if (!actor) {
        actor = { id: 99, organization_id: ORG, role_id: admin, deleted_at: null, departed_at: null, created_at: '2026-02-01T00:00:00Z', name: 'u99' };
        store.tables.users.push(actor);
    }
    return repairDatabase(ORG, { id: Number(actor.id) });
}

describe('the slots: by name first in every shape, never the Client', () => {
    it('the seeded four in seed order', () => {
        expect(ids(placeSystemRoleSlots([sys(10, 'Client'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin')])))
            .toEqual({ client: 10, member: 11, dispatcher: 12, admin: 13 });
    });
    it('the four out of id order, a renamed Client among them, go by name', () => {
        expect(ids(placeSystemRoleSlots([sys(20, 'Admin'), sys(21, 'Member'), sys(22, 'Customers'), sys(23, 'Dispatcher')])))
            .toEqual({ client: 22, member: 21, dispatcher: 23, admin: 20 });
        expect(ids(placeSystemRoleSlots([sys(20, 'Admin'), sys(21, 'Member'), sys(22, 'Dispatcher'), sys(23, 'Customers')])))
            .toEqual({ client: 23, member: 21, dispatcher: 22, admin: 20 });
        expect(ids(placeSystemRoleSlots([sys(20, 'Admin'), sys(21, 'Member'), sys(22, 'Dispatcher'), sys(23, 'Client')])))
            .toEqual({ client: 23, member: 21, dispatcher: 22, admin: 20 });
    });
    it('a renamed seeded role no other role names keeps its seed position', () => {
        expect(ids(placeSystemRoleSlots([sys(10, 'Client'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Commander')])))
            .toEqual({ client: 10, member: 11, dispatcher: 12, admin: 13 });
        expect(ids(placeSystemRoleSlots([sys(10, 'Customers'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin'), sys(30, 'Client')])))
            .toEqual({ client: 30, member: 11, dispatcher: 12, admin: 13 });
    });
    it('S: the Client placed, no four-role proof, the renamed Admin set below the Member: the Member slot is the role named Member', () => {
        // sys2 Commanders is the Admin set renamed; position alone made it the Member slot.
        expect(ids(placeSystemRoleSlots([sys(1, 'Client'), sys(2, 'Commanders'), sys(3, 'Dispatcher'), sys(4, 'Member')])))
            .toEqual({ client: 1, member: 4, dispatcher: 3, admin: undefined });
        // A renamed Member no role names: its position holds the role named Admin, so the Member slot is empty, never the Admin set.
        expect(ids(placeSystemRoleSlots([sys(1, 'Client'), sys(2, 'Admin'), sys(3, 'Dispatcher'), sys(4, 'Crew')])))
            .toEqual({ client: 1, member: undefined, dispatcher: 3, admin: 2 });
    });
    it('a positional slot on the Client, on a role of another seeded name, or on a role taken is undefined', () => {
        // Five system roles (no proof): the Admin position holds the placed Client.
        expect(ids(placeSystemRoleSlots([sys(20, 'Commander'), sys(21, 'Member'), sys(22, 'Dispatcher'), sys(23, 'Client'), sys(24, 'Officer')])))
            .toEqual({ client: 23, member: 21, dispatcher: 22, admin: undefined });
        // Two system roles named Client place none; the roles named Member and Admin are still those slots by name, and the
        // Dispatcher (no role of that name) has no position to take while the Client is unplaced.
        expect(ids(placeSystemRoleSlots([sys(1, 'Client'), sys(2, 'Officer'), sys(3, 'Member'), sys(4, 'Client'), sys(5, 'Admin')])))
            .toEqual({ client: undefined, member: 3, dispatcher: undefined, admin: 5 });
    });
    it('the Client unplaced: a slot is only a role of its own name, never a role that may be the renamed Client', () => {
        // Two renamed system roles out of seed order; the real Client (Customers) sits in the Admin position.
        expect(ids(placeSystemRoleSlots([sys(20, 'Admin'), sys(21, 'Member'), sys(22, 'Leaders'), sys(23, 'Customers')])))
            .toEqual({ client: undefined, member: 21, dispatcher: undefined, admin: 20 });
        // Five system roles, a legacy second Admin: each slot is the first role of its name.
        expect(ids(placeSystemRoleSlots([sys(10, 'Customers'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin'), sys(14, 'Admin')])))
            .toEqual({ client: undefined, member: 11, dispatcher: 12, admin: 13 });
        // An org that predates the flag with no role named Client: by name only, never the next position.
        expect(ids(placeSystemRoleSlots([custom(1, 'Admin'), custom(2, 'Customers'), custom(3, 'Officer'), custom(4, 'Member')])))
            .toEqual({ client: undefined, member: 4, dispatcher: undefined, admin: 1 });
    });
    it('an org that predates the flag places its Client by name only while no other role could be the Client renamed', () => {
        expect(ids(placeSystemRoleSlots([custom(1, 'Admin'), custom(2, 'Client'), custom(3, 'Dispatcher'), custom(4, 'Member')])))
            .toEqual({ client: 2, member: 4, dispatcher: 3, admin: 1 });
        // Beside any other name the set named Client is no proof: unplaced, and the slots by their own names only.
        expect(ids(placeSystemRoleSlots([custom(1, 'Officer'), custom(2, 'Client'), custom(3, 'Staff'), custom(4, 'Boss')])))
            .toEqual({ client: undefined, member: undefined, dispatcher: undefined, admin: undefined });
        expect(ids(placeSystemRoleSlots([custom(10, 'Customers'), custom(11, 'Member'), custom(12, 'Dispatcher'), custom(13, 'Admin'), custom(30, 'Client')])))
            .toEqual({ client: undefined, member: 11, dispatcher: 12, admin: 13 });
    });
});

describe('planSeedRoles: a re-seed never writes the Client by name where another role may be it renamed', () => {
    it('a new org gets the four seeded rows, flagged', () => {
        expect(planSeedRoles([])).toEqual({ insert: ['client', 'member', 'dispatcher', 'admin'], insertSystem: true, grant: {}, withheld: [] });
    });
    it('a renamed system Client: no row inserted, no grant to it or to a custom set named Client; the other slots by their names', () => {
        expect(planSeedRoles([sys(10, 'Customers'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin')]))
            .toEqual({ insert: [], insertSystem: true, grant: { member: 11, dispatcher: 12, admin: 13 }, withheld: ['client'] });
        expect(planSeedRoles([sys(10, 'Customers'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin'), custom(30, 'Client')]))
            .toEqual({ insert: [], insertSystem: true, grant: { member: 11, dispatcher: 12, admin: 13 }, withheld: [] });
    });
    it('a missing seeded name is inserted only while every role carries one of the four names', () => {
        expect(planSeedRoles([sys(1, 'Client'), sys(2, 'Member'), sys(3, 'Dispatcher')]))
            .toEqual({ insert: ['admin'], insertSystem: true, grant: { client: 1, member: 2, dispatcher: 3 }, withheld: [] });
        // A role of another name may be the missing one renamed: nothing inserted, and the answer names what was left out.
        expect(planSeedRoles([sys(1, 'Customers'), sys(2, 'Member'), sys(3, 'Admin')]))
            .toMatchObject({ insert: [], withheld: ['client', 'dispatcher'] });
        expect(planSeedRoles([sys(1, 'Client'), sys(2, 'Member'), sys(3, 'Dispatcher'), custom(4, 'Officer')]))
            .toMatchObject({ insert: [], withheld: ['admin'] });
    });
    it('an org from before the flag: the rows it inserts stay unflagged, so the Client stays where the runtime places it', () => {
        expect(planSeedRoles([custom(1, 'Client'), custom(2, 'Member')]))
            .toEqual({ insert: ['dispatcher', 'admin'], insertSystem: false, grant: { client: 1, member: 2 }, withheld: [] });
    });
    it('an org with more roles than it can read whole: nothing inserted, nothing granted', () => {
        expect(planSeedRoles([sys(1, 'Client'), sys(2, 'Member')], false)).toEqual({ insert: [], insertSystem: true, grant: {}, withheld: ['dispatcher', 'admin'] });
    });
});

describe('planSystemFlags: the flags never move a placed Client', () => {
    const shapes: R[][] = [
        [custom(1, 'Client'), custom(2, 'Member'), custom(3, 'Dispatcher'), custom(4, 'Admin')],
        [sys(10, 'Customers'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin'), custom(30, 'Client')],
        [sys(10, 'Client'), custom(11, 'Member'), custom(12, 'Dispatcher'), custom(13, 'Admin'), custom(14, 'client')],
        [sys(10, 'Client'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin'), custom(20, 'Client')],
        [custom(1, 'Client'), custom(2, 'Member')],
    ];
    it.each(shapes.map((s, i) => [i, s] as const))('shape %i: the placement after the flags is the placement before', (_i, roles) => {
        const before = placeClientRole(roles);
        expect('placed' in before).toBe(true);
        const plan = planSystemFlags(roles);
        const after = placeClientRole(roles.map((r) => (plan.flag.includes(r.id) ? { ...r, is_system: true } : r)));
        expect(after).toEqual(before);
    });
    it('an org from before the flag beside another name: the set named Client is left unflagged, with the sets that may be it', () => {
        const roles = [custom(1, 'Client'), custom(2, 'Member'), custom(3, 'Dispatcher'), custom(4, 'Admin'), custom(5, 'Officer')];
        expect(placeClientRole(roles)).toEqual({ unplaced: 'none' });
        expect(planSystemFlags(roles)).toEqual({ flag: [2, 3, 4], clientWithheld: { id: 1, name: 'Client', mayBe: ['Officer'] } });
    });
    it('an incomplete read flags nothing', () => {
        expect(planSystemFlags([custom(1, 'Client'), custom(2, 'Member')], false)).toEqual({ flag: [], refused: 'incomplete' });
    });
});

describe('Repair and its re-seed leave a renamed system Client placed beside a legacy custom set named Client', () => {
    it('RS1: the Admin set under five grants re-seeds; the custom set named Client is never flagged nor stripped, read at once', async () => {
        seed([sys(10, 'Customers'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin'), custom(30, 'Client')],
            [{ id: 1, role_id: 13 }, { id: 2, role_id: 10 }, { id: 4, role_id: 30 }],
            [...grantsOf(13, [1, 2, 6]), ...grantsOf(30, [1, 2])]);
        expect(await clientNow()).toBe(10);
        expect(await isClientCaller(ORG, { roleId: 10 })).toBe(true);

        const result = await repairAsAdmin();
        // No TTL passes: what Repair leaves is what the next gate reads.
        expect({
            reseeded: reseeded(),
            roles: roleRows(),
            clientId: await clientNow(),
            customersIsClient: await isClientCaller(ORG, { roleId: 10 }),
            customSetIsClient: await isClientCaller(ORG, { roleId: 30 }),
            customSetGrants: grantNames(30),
            adminHoldsEvery: holdsEveryPermission(13),
        }).toEqual({
            reseeded: 1,
            roles: ['10:Customers:sys', '11:Member:sys', '12:Dispatcher:sys', '13:Admin:sys', '30:Client:custom'],
            clientId: 10,
            customersIsClient: true,
            customSetIsClient: false,
            customSetGrants: ['admin:access', 'admin:config:roles'],
            adminHoldsEvery: true,
        });
        expect(result).toEqual({ success: true, message: 'Database repair complete.' });
    });

    it('RS2: the Admin not yet flagged: Repair flags it, which proves Customers, and leaves the custom set alone', async () => {
        seed([sys(10, 'Customers'), sys(11, 'Member'), sys(12, 'Dispatcher'), custom(13, 'Admin'), custom(30, 'Client')],
            [{ id: 1, role_id: 13 }, { id: 2, role_id: 10 }, { id: 4, role_id: 30 }],
            [...grantsOf(13, [1, 2, 6]), ...grantsOf(30, [1, 2])]);
        await repairAsAdmin();
        expect({ reseeded: reseeded(), flagged: flagged(), clientId: await clientNow(), customersIsClient: await isClientCaller(ORG, { roleId: 10 }), customSetGrants: grantNames(30).length })
            .toEqual({ reseeded: 1, flagged: [10, 11, 12, 13], clientId: 10, customersIsClient: true, customSetGrants: 2 });
    });

    it('RS3: a renamed system Client alone, the Admin set under five grants: the re-seed inserts no second Client', async () => {
        seed([sys(10, 'Customers'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin')],
            [{ id: 1, role_id: 13 }, { id: 2, role_id: 10 }],
            grantsOf(13, [1, 2, 6]));
        expect(await clientNow()).toBe(10);
        await repairAsAdmin();
        expect({ reseeded: reseeded(), roles: roleRows(), clientId: await clientNow(), customersIsClient: await isClientCaller(ORG, { roleId: 10 }) })
            .toEqual({ reseeded: 1, roles: ['10:Customers:sys', '11:Member:sys', '12:Dispatcher:sys', '13:Admin:sys'], clientId: 10, customersIsClient: true });
    });

    it('RS3 control: the Admin set at five grants or more re-seeds nothing (the count is the trigger)', async () => {
        seed([sys(10, 'Customers'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin')],
            [{ id: 1, role_id: 13 }, { id: 2, role_id: 10 }],
            grantsOf(13, [1, 2, 3, 4, 5, 6]));
        await repairAsAdmin();
        expect({ reseeded: reseeded(), clientId: await clientNow() }).toEqual({ reseeded: 0, clientId: 10 });
    });

    it('the seeded four named, the Admin set under five grants: the re-seed regrants them and changes no role', async () => {
        seed([sys(10, 'Client'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin')],
            [{ id: 1, role_id: 13 }, { id: 2, role_id: 10 }],
            grantsOf(13, [1, 2, 6]));
        await repairAsAdmin();
        expect({ reseeded: reseeded(), roles: roleRows(), clientId: await clientNow(), adminHoldsEvery: holdsEveryPermission(13), clientGrants: grantNames(10).filter((p) => !(CLIENT_DEFAULT_PERMS as readonly string[]).includes(p)) })
            .toEqual({ reseeded: 1, roles: ['10:Client:sys', '11:Member:sys', '12:Dispatcher:sys', '13:Admin:sys'], clientId: 10, adminHoldsEvery: true, clientGrants: [] });
        expect(grantNames(10)).toContain('request:create');
    });

    it('a renamed Admin set under five grants: no second Admin set appears, and the renamed one gets every permission', async () => {
        seed([sys(10, 'Client'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Commanders')],
            [{ id: 1, role_id: 13 }, { id: 2, role_id: 10 }],
            grantsOf(13, [1, 2, 6]));
        await repairAsAdmin();
        expect({ reseeded: reseeded(), roles: roleRows(), admin: (await getSystemRoles(ORG)).admin?.id, adminHoldsEvery: holdsEveryPermission(13) })
            .toEqual({ reseeded: 1, roles: ['10:Client:sys', '11:Member:sys', '12:Dispatcher:sys', '13:Commanders:sys'], admin: 13, adminHoldsEvery: true });
    });

    it("the portal's repair (resetOrgDefaults) is the same seed: the renamed Client stays, the custom set stays custom", async () => {
        seed([sys(10, 'Customers'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin'), custom(30, 'Client')],
            [{ id: 1, role_id: 13 }, { id: 2, role_id: 10 }, { id: 4, role_id: 30 }],
            [...grantsOf(13, [1, 2, 6]), ...grantsOf(30, [1, 2])]);
        await resetOrgDefaults(ORG);
        expect({ roles: roleRows(), clientId: await clientNow(), customSetGrants: grantNames(30) }).toEqual({
            roles: ['10:Customers:sys', '11:Member:sys', '12:Dispatcher:sys', '13:Admin:sys', '30:Client:custom'],
            clientId: 10,
            customSetGrants: ['admin:access', 'admin:config:roles'],
        });
    });

    it('a new org: the seed writes the four flagged rows and places them', async () => {
        seed([], [], []);
        await resetOrgDefaults(ORG);
        expect(roleRows().map((r) => r.split(':').slice(1).join(':'))).toEqual(['Client:sys', 'Member:sys', 'Dispatcher:sys', 'Admin:sys']);
        const slots = await getSystemRoles(ORG);
        expect([slots.client?.name, slots.member?.name, slots.dispatcher?.name, slots.admin?.name]).toEqual(['Client', 'Member', 'Dispatcher', 'Admin']);
    });

    it('an org from before the flag missing two roles: the seed inserts them unflagged and the Client stays placed', async () => {
        seed([custom(1, 'Client'), custom(2, 'Member')], [{ id: 1, role_id: 2 }], []);
        await resetOrgDefaults(ORG);
        expect(roleRows().slice(0, 2)).toEqual(['1:Client:custom', '2:Member:custom']);
        expect(store.tables.roles.slice(2).map((r) => `${String(r.name)}:${r.is_system ? 'sys' : 'custom'}`)).toEqual(['Dispatcher:custom', 'Admin:custom']);
        expect(await clientNow()).toBe(1);
        // Repair then flags all four by name, the Client where it was.
        await repairAsAdmin();
        expect(flagged()).toEqual(store.tables.roles.map((r) => Number(r.id)).sort((a, b) => a - b));
        expect(await clientNow()).toBe(1);
    });

    it('an org that predates the flag with only the seeded names still has its four flagged by name, and the flag is read at once', async () => {
        seed([custom(1, 'Client'), custom(2, 'Member'), custom(3, 'Dispatcher'), custom(4, 'Admin')],
            [{ id: 1, role_id: 4 }], grantsOf(4, [1, 2, 6]));
        // A placement cached before Repair runs: the flags Repair writes must replace it at once.
        cache.set(`system_roles:${ORG}`, { client: { id: 99, name: 'Stale' } }, 60_000);
        const result = await repairAsAdmin();
        expect(flagged()).toEqual([1, 2, 3, 4]);
        expect(ids(await getSystemRoles(ORG))).toEqual({ client: 1, member: 2, dispatcher: 3, admin: 4 });
        // The stale placement held no Admin set when the sets were counted, so this pass did not check them, and says so.
        const { REPAIR_SETS_UNREAD_WORDS } = await import('../lib/db/system');
        expect(result).toEqual({ success: true, message: `Database repair complete. ${REPAIR_SETS_UNREAD_WORDS}`, setsUnchecked: true });
    });
    it('an org that predates the flag beside another name: the set named Client is not the Client, Repair leaves it and says so', async () => {
        seed([custom(1, 'Client'), custom(2, 'Member'), custom(3, 'Dispatcher'), custom(4, 'Admin'), custom(5, 'Officer')],
            [{ id: 1, role_id: 4 }], [...grantsOf(4, [1, 2, 6]), ...grantsOf(1, [1, 2])]);
        expect(await clientNow()).toBeNull();
        const result = await repairAsAdmin();
        expect(flagged()).toEqual([2, 3, 4]);
        expect(ids(await getSystemRoles(ORG))).toEqual({ client: undefined, member: 2, dispatcher: 3, admin: 4 });
        expect(grantNames(1).length).toBe(2);
        expect(result).toMatchObject({ clientRoleUnplaced: true });
        expect(result.message).toContain('the set named "Client" was left as an ordinary set, because "Officer" may be the built-in Client set renamed');
    });
});

describe('V: Repair never flags a custom set named Client while another role may be the renamed Client, and says so', () => {
    // Each shape: the renamed Client (user 2 on it) and custom30 Client (user 4 on it, two grants), plus the shape's own
    // roles. The custom set must stay unflagged, never the Client, its grants kept; the answer says why, in words.
    const after = async () => ({
        flagged: flagged(),
        clientId: await clientNow(),
        realClientsAreClients: await isClientCaller(ORG, { roleId: 10 }),
        customSetGrants: grantNames(30).length,
    });
    const base = [sys(10, 'Customers'), sys(11, 'Member'), sys(12, 'Dispatcher')];
    const users = [{ id: 1, role_id: 13 }, { id: 2, role_id: 10 }, { id: 4, role_id: 30 }];
    const customSet = grantsOf(30, [1, 2]);

    it('A second renamed system role (no proof): the Client stays unplaced, every member read as one', async () => {
        seed([...base, sys(13, 'Leaders'), custom(30, 'Client')], users, [...grantsOf(13, [1, 2, 6]), ...customSet]);
        const result = await repairAsAdmin();
        expect(await after()).toEqual({ flagged: [10, 11, 12, 13], clientId: null, realClientsAreClients: true, customSetGrants: 2 });
        expect(result).toMatchObject({ success: true, clientRoleUnplaced: true });
        expect(result.message).toContain('the set named "Client" was left as an ordinary set, because "Customers" and "Leaders" may be the built-in Client set renamed');
    });
    it('A legacy duplicate Admin flagged before 11-03: the Client stays unplaced, the custom set unflagged', async () => {
        seed([...base, sys(13, 'Admin'), sys(14, 'Admin'), custom(30, 'Client')], users, [...grantsOf(13, [1, 2, 6]), ...customSet]);
        const result = await repairAsAdmin();
        expect(await after()).toEqual({ flagged: [10, 11, 12, 13, 14], clientId: null, realClientsAreClients: true, customSetGrants: 2 });
        expect(result).toMatchObject({ clientRoleUnplaced: true });
        expect(result.message).toContain('because "Customers" may be the built-in Client set renamed');
    });
    it('The renamed Client was never flagged (Member, Dispatcher and Admin flagged before 11-03): nothing flagged for the Client', async () => {
        seed([custom(10, 'Customers'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin'), custom(30, 'Client')],
            users, [...grantsOf(13, [1, 2, 3, 4, 5, 6]), ...customSet]);
        expect(await clientNow()).toBeNull();
        const result = await repairAsAdmin();
        expect({ reseeded: reseeded(), ...(await after()), customSetIsClient: await isClientCaller(ORG, { roleId: 30 }) })
            .toEqual({ reseeded: 0, flagged: [11, 12, 13], clientId: null, realClientsAreClients: true, customSetGrants: 2, customSetIsClient: true });
        expect(result).toEqual({
            success: true,
            clientRoleUnplaced: true,
            message: 'Database repair complete. Repair could not identify this org\'s Client set: the set named "Client" was left as an ordinary set, because "Customers" may be the built-in Client set renamed. '
                + 'Until it is identified, every member is treated as a Client and kept out of what Clients cannot use. Whoever runs this server can mark the right set.',
        });
    });
    it('An org from before the flag, its Client renamed beside a custom set named Client: nothing guessed by name', async () => {
        seed([custom(10, 'Customers'), custom(11, 'Member'), custom(12, 'Dispatcher'), custom(13, 'Admin'), custom(30, 'Client')],
            users, [...grantsOf(13, [1, 2, 3, 4, 5, 6]), ...customSet]);
        expect(await clientNow()).toBeNull();
        expect(await isClientCaller(ORG, { roleId: 30 })).toBe(true);
        const result = await repairAsAdmin();
        expect({ reseeded: reseeded(), ...(await after()), customSetIsClient: await isClientCaller(ORG, { roleId: 30 }) })
            .toEqual({ reseeded: 0, flagged: [11, 12, 13], clientId: null, realClientsAreClients: true, customSetGrants: 2, customSetIsClient: true });
        expect(result).toMatchObject({ success: true, clientRoleUnplaced: true });
        expect(result.message).toContain('the set named "Client" was left as an ordinary set, because "Customers" may be the built-in Client set renamed');
        // A second Repair changes nothing the first left.
        await repairAsAdmin();
        expect(await after()).toEqual({ flagged: [11, 12, 13], clientId: null, realClientsAreClients: true, customSetGrants: 2 });
    });
    it('a custom Officer, the lowest id, may be the renamed Client: Member, Dispatcher and Admin flagged, the set named Client left', async () => {
        seed([custom(1, 'Officer'), sys(2, 'Member'), custom(3, 'Dispatcher'), custom(4, 'Admin'), custom(5, 'Client')],
            [{ id: 1, role_id: 4 }], grantsOf(4, [1, 2, 6]));
        const result = await repairAsAdmin();
        expect(flagged()).toEqual([2, 3, 4]);
        expect(ids(await getSystemRoles(ORG))).toEqual({ client: undefined, member: 2, dispatcher: 3, admin: 4 });
        expect(result).toMatchObject({ clientRoleUnplaced: true });
        expect(result.message).toContain('because "Officer" may be the built-in Client set renamed');
    });
    it('every other role carries a seeded name: the role named Client is flagged and placed, no set below it flagged (slot 0)', async () => {
        seed([sys(2, 'Member'), custom(3, 'Dispatcher'), custom(4, 'Admin'), custom(5, 'Client')], [{ id: 1, role_id: 4 }], grantsOf(4, [1, 2, 6]));
        const result = await repairAsAdmin();
        // Dispatcher and Admin sit below the Client: flagged, the org would have four system roles with Member first, which
        // the operator's positional read takes for the Client (11-22 verify). They stay unflagged and are found by name.
        expect(flagged()).toEqual([2, 5]);
        expect(ids(await getSystemRoles(ORG))).toEqual({ client: 5, member: 2, dispatcher: 3, admin: 4 });
        expect(result).toEqual({ success: true, message: 'Database repair complete.' });
    });
});

describe('S: the Client placed, no four-role proof, the renamed Admin set below the Member', () => {
    it('the Member slot is the role named Member; Repair puts a role-less member there, never on the Admin set', async () => {
        // sys1 Client, sys2 Commanders (every grant), sys3 Dispatcher, sys4 Member. User 5 has no role. Only a member on the Admin
        // set places a role-less member, so sys6 Admin is placed by name and Repair runs as its member 6.
        seed([sys(1, 'Client'), sys(2, 'Commanders'), sys(3, 'Dispatcher'), sys(4, 'Member'), sys(6, 'Admin')],
            [{ id: 1, role_id: 2 }, { id: 5, role_id: null }, { id: 6, role_id: 6 }],
            grantsOf(2, [1, 2, 3, 4, 5, 6]));
        const sr = await getSystemRoles(ORG);
        await repairAsAdmin();
        expect({ member: sr.member?.id ?? null, user5Role: store.tables.users.find((u) => u.id === 5)?.role_id ?? null })
            .toEqual({ member: 4, user5Role: 4 });
    });
});

describe('The Client unplaced, the real one in the Admin position: no audience and no Repair aims at it', () => {
    it('staff and command never hold the real Client, and Repair grants its role nothing', async () => {
        seed([sys(20, 'Admin'), sys(21, 'Member'), sys(22, 'Leaders'), sys(23, 'Customers')],
            [{ id: 1, role_id: 20 }, { id: 2, role_id: 21 }, { id: 3, role_id: 23 }], grantsOf(20, [1, 2, 6]));
        expect(ids(await getSystemRoles(ORG))).toEqual({ client: undefined, member: 21, dispatcher: undefined, admin: 20 });
        expect([...await resolveAudience(ORG, { staff: true })]).not.toContain(3);
        expect([...await resolveAudience(ORG, { command: true })]).not.toContain(3);
        const result = await repairAsAdmin();
        expect(store.tables.role_permissions.filter((g) => g.role_id === 23)).toEqual([]);
        expect(store.tables.users.find((u) => u.id === 3)?.role_id).toBe(23);
        expect(roleRows()).toEqual(['20:Admin:sys', '21:Member:sys', '22:Leaders:sys', '23:Customers:sys']);
        expect(result.message).toContain('the built-in sets do not show which of "Leaders" and "Customers" is the Client set renamed');
    });
});

describe('The four out of id order: the staff and command audiences hold the Admin, never the Client', () => {
    it('staff is Member, Dispatcher and Admin; command is Dispatcher and Admin', async () => {
        seed([sys(20, 'Admin'), sys(21, 'Member'), sys(22, 'Customers'), sys(23, 'Dispatcher')],
            [{ id: 1, role_id: 21 }, { id: 2, role_id: 22 }, { id: 3, role_id: 20 }, { id: 5, role_id: 23 }], grantsOf(20, [1, 2, 6]));
        expect(ids(await getSystemRoles(ORG))).toEqual({ client: 22, member: 21, dispatcher: 23, admin: 20 });
        expect([...await resolveAudience(ORG, { staff: true })].sort()).toEqual([1, 3, 5]);
        expect([...await resolveAudience(ORG, { command: true })].sort()).toEqual([3, 5]);
    });
});

describe('The renamed Client last by id', () => {
    it("Repair never moves the org's founding Admin onto the Client role", async () => {
        seed([sys(20, 'Admin'), sys(21, 'Member'), sys(22, 'Dispatcher'), sys(23, 'Customers')],
            [{ id: 1, role_id: 20 }, { id: 2, role_id: 21 }], grantsOf(20, [1, 2, 6]));
        expect(ids(await getSystemRoles(ORG))).toEqual({ client: 23, member: 21, dispatcher: 22, admin: 20 });
        await repairAsAdmin();
        expect(store.tables.users.find((u) => u.id === 1)?.role_id).toBe(20);
        expect(store.tables.users.find((u) => u.id === 2)?.role_id).toBe(21);
        expect(roleRows()).toEqual(['20:Admin:sys', '21:Member:sys', '22:Dispatcher:sys', '23:Customers:sys']);
    });
});
