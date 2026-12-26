// The Client role through Repair, the portal repair and the seed, over real seeder and Repair code.

// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { makeRowStore, type RowStore } from './fixtures/upliftRowStore';

// The REAL repairDatabase, seedNewOrganization, resetOrgDefaults, getSystemRoles and isClientCaller over the lane's row
// store, with the lane's two shims (an inserted role gets an integer id; Repair's `permissions!inner(name)` embed is
// resolved). Part A: the brief's shapes, each asserting the SAFE answer. Part B: a seeded fuzz over org shapes, asserting
// invariants after Repair, Repair again, the portal's repair and a repeated checkout (the seed twice).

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

const { repairDatabase } = await import('../lib/db/system');
const { seedNewOrganization, resetOrgDefaults } = await import('../lib/db/seeder');
const { getSystemRoles, isClientCaller } = await import('../lib/db/common');
const { cache } = await import('../lib/cache');
const { CLIENT_DEFAULT_PERMS } = await import('../lib/clientRolePermissions');
const { MEMBER_DEFAULT_PERMS, DISPATCHER_DEFAULT_PERMS } = await import('../lib/db/seeder');

type R = { id: number; name: string; is_system: boolean };
const sys = (id: number, name: string): R => ({ id, name, is_system: true });
const custom = (id: number, name: string): R => ({ id, name, is_system: false });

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
type U = { id: number; role_id: number | null };
function seed(roles: R[], users: U[], grants: Array<{ role_id: number; permission_id: number }>) {
    ORG = `org-verify3-${++n}`;
    cache.invalidate(`system_roles:${ORG}`);
    store = makeRowStore({
        permissions: PERMS,
        roles: roles.map((r) => ({ ...r, organization_id: ORG, description: null })),
        role_permissions: grants,
        users: users.map((u) => ({ ...u, organization_id: ORG, deleted_at: null, departed_at: null, created_at: `2026-01-${String(u.id).padStart(2, '0')}T00:00:00Z`, name: `u${u.id}` })),
        organization_bans: [],
        organizations: [{ id: ORG, name: 'Org', member_count: 1, pricing_tier: 'free', tier_override: null, subscription_status: null, stripe_subscription_id: null, over_cap_grace_until: null }],
    });
    h.store = store as unknown as typeof h.store;
}
const roleRows = () => store.tables.roles.map((r) => `${String(r.id)}:${String(r.name)}:${r.is_system ? 'sys' : 'custom'}`);
const flagged = () => store.tables.roles.filter((r) => r.is_system === true).map((r) => Number(r.id)).sort((a, b) => a - b);
const grantNames = (roleId: number) => store.tables.role_permissions.filter((g) => g.role_id === roleId)
    .map((g) => String(store.tables.permissions.find((p) => String(p.id) === String(g.permission_id))?.name)).sort();
const clientNow = async () => (await getSystemRoles(ORG)).client?.id ?? null;
const slotIds = async () => { const s = await getSystemRoles(ORG); return { client: s.client?.id, member: s.member?.id, dispatcher: s.dispatcher?.id, admin: s.admin?.id }; };
const usersRoles = () => Object.fromEntries(store.tables.users.map((u) => [String(u.id), u.role_id ?? null]));
/**
 * Repair's steps that move permissions are the system Admin role's; it runs as the member on the Admin slot as the org places
 * it now, else as the org's first member.
 */
async function repairAsAdmin() {
    const admin = (await getSystemRoles(ORG)).admin?.id ?? null;
    const actor = store.tables.users.find((u) => admin !== null && u.role_id === admin) ?? store.tables.users[0];
    return repairDatabase(ORG, { id: Number(actor?.id ?? 1) });
}
const extraClientGrants = (roleId: number) => grantNames(roleId).filter((p) => !(CLIENT_DEFAULT_PERMS as readonly string[]).includes(p));

// =====================================================================================================================
// Part A: the brief's shapes
// =====================================================================================================================

describe('The seeded four in and out of id order, the Admin set under five grants', () => {
    it('Repair twice, the portal repair twice and the seed twice change no role, keep the Client, regrant', async () => {
        seed([sys(10, 'Client'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin')],
            [{ id: 1, role_id: 13 }, { id: 2, role_id: 10 }, { id: 3, role_id: 11 }], grantsOf(13, [1, 2, 6]));
        await repairAsAdmin(); await repairAsAdmin();
        await resetOrgDefaults(ORG); await resetOrgDefaults(ORG);
        await seedNewOrganization(ORG); await seedNewOrganization(ORG);
        expect({ roles: roleRows(), slots: await slotIds(), users: usersRoles(), clientExtra: extraClientGrants(10),
            clientIs: await isClientCaller(ORG, { roleId: 10 }), memberIs: await isClientCaller(ORG, { roleId: 11 }), adminIs: await isClientCaller(ORG, { roleId: 13 }) })
            .toEqual({ roles: ['10:Client:sys', '11:Member:sys', '12:Dispatcher:sys', '13:Admin:sys'], slots: { client: 10, member: 11, dispatcher: 12, admin: 13 },
                users: { 1: 13, 2: 10, 3: 11 }, clientExtra: [], clientIs: true, memberIs: false, adminIs: false });
        expect(grantNames(11)).toContain('hr:view');
        expect(grantNames(12)).toContain('request:dispatch');
    });
    it('out of id order (Admin 20, Member 21, Client 22, Dispatcher 23): nothing moves', async () => {
        seed([sys(20, 'Admin'), sys(21, 'Member'), sys(22, 'Client'), sys(23, 'Dispatcher')],
            [{ id: 1, role_id: 20 }, { id: 2, role_id: 22 }, { id: 3, role_id: 21 }, { id: 4, role_id: null }], grantsOf(20, [1, 2, 6]));
        await repairAsAdmin(); await resetOrgDefaults(ORG); await seedNewOrganization(ORG); await repairAsAdmin();
        expect({ roles: roleRows(), slots: await slotIds(), users: usersRoles(), clientExtra: extraClientGrants(22) })
            .toEqual({ roles: ['20:Admin:sys', '21:Member:sys', '22:Client:sys', '23:Dispatcher:sys'], slots: { client: 22, member: 21, dispatcher: 23, admin: 20 },
                users: { 1: 20, 2: 22, 3: 21, 4: 21 }, clientExtra: [] });
    });
    it('out of id order with the Client renamed (Admin 20, Member 21, Customers 22, Dispatcher 23), a custom Client 30: nothing moves', async () => {
        seed([sys(20, 'Admin'), sys(21, 'Member'), sys(22, 'Customers'), sys(23, 'Dispatcher'), custom(30, 'Client')],
            [{ id: 1, role_id: 20 }, { id: 2, role_id: 22 }, { id: 4, role_id: 30 }], [...grantsOf(20, [1, 2, 6]), ...grantsOf(30, [1, 2])]);
        await repairAsAdmin(); await resetOrgDefaults(ORG); await seedNewOrganization(ORG); await repairAsAdmin();
        expect({ roles: roleRows(), client: await clientNow(), customGrants: grantNames(30), users: usersRoles(),
            realClient: await isClientCaller(ORG, { roleId: 22 }), customSet: await isClientCaller(ORG, { roleId: 30 }) })
            .toEqual({ roles: ['20:Admin:sys', '21:Member:sys', '22:Customers:sys', '23:Dispatcher:sys', '30:Client:custom'], client: 22,
                customGrants: ['admin:access', 'admin:config:roles'], users: { 1: 20, 2: 22, 4: 30 }, realClient: true, customSet: false });
    });
});

describe('A renamed Client; two renamed system roles', () => {
    it('the renamed Client stays the Client through every writer', async () => {
        seed([sys(10, 'Customers'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin')],
            [{ id: 1, role_id: 13 }, { id: 2, role_id: 10 }], grantsOf(13, [1]));
        await repairAsAdmin(); await repairAsAdmin(); await resetOrgDefaults(ORG); await seedNewOrganization(ORG); await seedNewOrganization(ORG);
        expect({ roles: roleRows(), client: await clientNow(), realClient: await isClientCaller(ORG, { roleId: 10 }), admin: await isClientCaller(ORG, { roleId: 13 }) })
            .toEqual({ roles: ['10:Customers:sys', '11:Member:sys', '12:Dispatcher:sys', '13:Admin:sys'], client: 10, realClient: true, admin: false });
    });
    it('Unplaced throughout, nothing inserted or flagged, no grants lost', async () => {
        seed([sys(10, 'Customers'), sys(11, 'Member'), sys(12, 'Leaders'), sys(13, 'Admin'), custom(30, 'Client'), custom(31, 'Officer')],
            [{ id: 1, role_id: 13 }, { id: 2, role_id: 10 }, { id: 4, role_id: 30 }], [...grantsOf(13, [1, 2]), ...grantsOf(30, [1, 2]), ...grantsOf(12, [3, 4])]);
        const r = await repairAsAdmin(); await resetOrgDefaults(ORG); await seedNewOrganization(ORG); await repairAsAdmin();
        expect({ roles: roleRows(), client: await clientNow(), customGrants: grantNames(30), leaders: grantNames(12),
            anyoneIsClient: [await isClientCaller(ORG, { roleId: 13 }), await isClientCaller(ORG, { roleId: 30 }), await isClientCaller(ORG, { roleId: 10 })] })
            .toEqual({ roles: ['10:Customers:sys', '11:Member:sys', '12:Leaders:sys', '13:Admin:sys', '30:Client:custom', '31:Officer:custom'], client: null,
                customGrants: ['admin:access', 'admin:config:roles'], leaders: ['hr:view', 'request:dispatch'], anyoneIsClient: [true, true, true] });
        expect(r).toMatchObject({ clientRoleUnplaced: true });
    });
});

describe('A custom role named Client beside a renamed system Client', () => {
    it('The custom set is never flagged, placed or stripped', async () => {
        seed([sys(10, 'Customers'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin'), custom(30, 'Client')],
            [{ id: 1, role_id: 13 }, { id: 2, role_id: 10 }, { id: 4, role_id: 30 }], grantsOf(30, [1, 2, 3, 4, 5]));
        await repairAsAdmin(); await resetOrgDefaults(ORG); await repairAsAdmin(); await seedNewOrganization(ORG);
        expect({ roles: roleRows(), client: await clientNow(), custom: grantNames(30).length, customIs: await isClientCaller(ORG, { roleId: 30 }) })
            .toEqual({ roles: ['10:Customers:sys', '11:Member:sys', '12:Dispatcher:sys', '13:Admin:sys', '30:Client:custom'], client: 10, custom: 5, customIs: false });
    });
    it('Repair places Customers, never the custom set', async () => {
        seed([sys(10, 'Customers'), custom(11, 'Member'), custom(12, 'Dispatcher'), custom(13, 'Admin'), custom(30, 'Client')],
            [{ id: 1, role_id: 13 }, { id: 2, role_id: 10 }, { id: 4, role_id: 30 }], [...grantsOf(13, [1, 2, 6]), ...grantsOf(30, [1, 2])]);
        expect(await clientNow()).toBeNull();
        await repairAsAdmin();
        expect({ flagged: flagged(), client: await clientNow(), custom: grantNames(30).length }).toEqual({ flagged: [10, 11, 12, 13], client: 10, custom: 2 });
    });
    it('Never guessed by name; 30 stays unflagged with its grants, said in words', async () => {
        seed([custom(10, 'Customers'), custom(11, 'Member'), custom(12, 'Dispatcher'), custom(13, 'Admin'), custom(30, 'Client')],
            [{ id: 1, role_id: 13 }, { id: 2, role_id: 10 }, { id: 4, role_id: 30 }], [...grantsOf(13, [1, 2, 6]), ...grantsOf(30, [1, 2])]);
        const before = await clientNow();
        const r = await repairAsAdmin();
        expect({ before, after: await clientNow(), flagged: flagged(), custom: grantNames(30).length }).toEqual({ before: null, after: null, flagged: [11, 12, 13], custom: 2 });
        expect(r.message).toContain('because "Customers" may be the built-in Client set renamed');
    });
});

describe('duplicates', () => {
    it('unplaced, nothing flagged, nobody stripped, said in words', async () => {
        seed([sys(10, 'Client'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin'), sys(14, 'client')],
            [{ id: 1, role_id: 13 }, { id: 2, role_id: 10 }, { id: 3, role_id: 14 }], [...grantsOf(13, [1, 2]), ...grantsOf(14, [1, 2]), ...grantsOf(10, [1])]);
        const r = await repairAsAdmin(); await resetOrgDefaults(ORG);
        expect({ roles: roleRows(), client: await clientNow(), g14: grantNames(14), g10: grantNames(10).filter((p) => p === 'admin:access') })
            .toEqual({ roles: ['10:Client:sys', '11:Member:sys', '12:Dispatcher:sys', '13:Admin:sys', '14:client:sys'], client: null, g14: ['admin:access', 'admin:config:roles'], g10: ['admin:access'] });
        expect(r.message).toContain('each claim to be the built-in Client set');
    });
    it('The Client stays, the custom stays unflagged', async () => {
        seed([sys(10, 'Client'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin'), sys(14, 'admin'), custom(20, 'client ')],
            [{ id: 1, role_id: 13 }, { id: 2, role_id: 10 }, { id: 3, role_id: 20 }], [...grantsOf(13, [1]), ...grantsOf(20, [1, 2])]);
        await repairAsAdmin(); await resetOrgDefaults(ORG); await repairAsAdmin();
        expect({ client: await clientNow(), flagged: flagged(), g20: grantNames(20).length, rows: store.tables.roles.length }).toEqual({ client: 10, flagged: [10, 11, 12, 13, 14], g20: 2, rows: 6 });
    });
    it('Unplaced before and after, neither flagged or stripped', async () => {
        seed([custom(1, 'Client'), custom(2, 'Member'), custom(3, 'Dispatcher'), custom(4, 'Admin'), custom(5, 'client')],
            [{ id: 1, role_id: 4 }, { id: 2, role_id: 1 }, { id: 3, role_id: 5 }], [...grantsOf(4, [1, 2, 6]), ...grantsOf(5, [1, 2]), ...grantsOf(1, [1])]);
        const before = await clientNow();
        await repairAsAdmin(); await resetOrgDefaults(ORG);
        expect({ before, after: await clientNow(), flagged: flagged(), g5: grantNames(5).length, g1: grantNames(1).includes('admin:access'), rows: store.tables.roles.length })
            .toEqual({ before: null, after: null, flagged: [2, 3, 4], g5: 2, g1: true, rows: 5 });
    });
});

describe('Fewer than four roles', () => {
    it('The seed inserts Dispatcher and Admin flagged', async () => {
        seed([sys(1, 'Client'), sys(2, 'Member')], [{ id: 1, role_id: 2 }, { id: 2, role_id: 1 }], []);
        // Nobody is on an Admin set, so the console's Repair re-seeds nothing and says so; the owner's portal repair
        // (resetOrgDefaults) is the same seed.
        expect(await repairAsAdmin()).toMatchObject({ leftForAdmin: true });
        expect(store.tables.roles).toHaveLength(2);
        await resetOrgDefaults(ORG);
        expect({ names: store.tables.roles.map((r) => `${String(r.name)}:${r.is_system ? 'sys' : 'custom'}`), client: await clientNow(), user1: usersRoles()['1'] })
            .toMatchObject({ names: ['Client:sys', 'Member:sys', 'Dispatcher:sys', 'Admin:sys'], client: 1 });
    });
    it('Nothing inserted, unplaced, Customers not stripped', async () => {
        seed([sys(1, 'Customers'), sys(2, 'Member'), sys(3, 'Admin')], [{ id: 1, role_id: 3 }, { id: 2, role_id: 1 }], [...grantsOf(1, [1, 2])]);
        const r = await repairAsAdmin(); await resetOrgDefaults(ORG);
        expect({ rows: roleRows(), client: await clientNow(), g1: grantNames(1) }).toEqual({ rows: ['1:Customers:sys', '2:Member:sys', '3:Admin:sys'], client: null, g1: ['admin:access', 'admin:config:roles'] });
        expect(r).toMatchObject({ clientRoleUnplaced: true });
    });
    it('Nothing inserted (it may be any seeded role renamed), unplaced', async () => {
        seed([custom(1, 'Officer')], [{ id: 1, role_id: 1 }], grantsOf(1, [1, 2]));
        const r = await repairAsAdmin(); await seedNewOrganization(ORG);
        expect({ rows: roleRows(), client: await clientNow(), g1: grantNames(1) }).toEqual({ rows: ['1:Officer:custom'], client: null, g1: ['admin:access', 'admin:config:roles'] });
        expect(r).toMatchObject({ clientRoleUnplaced: true });
    });
    it('Three inserted unflagged, then flagged by Repair; the Client is 1 throughout', async () => {
        seed([custom(1, 'Client')], [{ id: 2, role_id: 1 }], []);
        await seedNewOrganization(ORG);
        const mid = await clientNow();
        await repairAsAdmin();
        expect({ mid, after: await clientNow(), flaggedCount: flagged().length, rows: store.tables.roles.length }).toEqual({ mid: 1, after: 1, flaggedCount: 4, rows: 4 });
    });
});

describe('A brand-new org', () => {
    it('gets four flagged rows with the default grants, placed by name', async () => {
        seed([], [], []);
        // The catalogue as Repair writes it, so the defaults resolve.
        await repairAsAdmin().catch(() => undefined);
        // repairDatabase on an empty org re-seeds itself (roleCount 0): start again on a clean store with the full catalogue.
        const catalogue = store.tables.permissions.map((p) => ({ ...p }));
        ORG = `org-verify3-${++n}`;
        store = makeRowStore({ permissions: catalogue, roles: [], role_permissions: [], users: [], organizations: [{ id: ORG, name: 'Org' }] });
        h.store = store as unknown as typeof h.store;
        const res = await seedNewOrganization(ORG);
        const slots = await getSystemRoles(ORG);
        expect(roleRows().map((r) => r.split(':').slice(1).join(':'))).toEqual(['Client:sys', 'Member:sys', 'Dispatcher:sys', 'Admin:sys']);
        expect([slots.client?.name, slots.member?.name, slots.dispatcher?.name, slots.admin?.name]).toEqual(['Client', 'Member', 'Dispatcher', 'Admin']);
        expect(Object.keys(res.roles).sort()).toEqual(['Admin', 'Client', 'Dispatcher', 'Member']);
        const known = new Set(catalogue.map((p) => String(p.name)));
        expect(grantNames(slots.client!.id)).toEqual([...CLIENT_DEFAULT_PERMS].filter((p) => known.has(p)).sort());
        expect(grantNames(slots.member!.id)).toEqual([...MEMBER_DEFAULT_PERMS].filter((p) => known.has(p)).sort());
        expect(grantNames(slots.dispatcher!.id)).toEqual([...DISPATCHER_DEFAULT_PERMS].filter((p) => known.has(p)).sort());
        expect(grantNames(slots.admin!.id).length).toBeGreaterThan(50);
    });
});

// =====================================================================================================================
// Part B: a seeded fuzz over org shapes
// =====================================================================================================================

function rng(seedN: number) {
    let s = seedN >>> 0;
    return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}
const NAMES = ['Client', 'client', 'Client ', 'Member', 'member', 'Dispatcher', 'Admin', 'ADMIN', 'Customers', 'Officer', 'Command', 'Leaders'];

type Shape = { roles: R[]; users: U[]; grants: Array<{ role_id: number; permission_id: number }> };
function makeShape(rand: () => number): Shape {
    const count = Math.floor(rand() * 7); // 0..6
    const names: string[] = [];
    while (names.length < count) {
        const nm = NAMES[Math.floor(rand() * NAMES.length)];
        if (!names.includes(nm)) names.push(nm);
    }
    const ids: number[] = [];
    while (ids.length < count) { const id = 10 + Math.floor(rand() * 40); if (!ids.includes(id)) ids.push(id); }
    const allSys = rand() < 0.35; const noneSys = !allSys && rand() < 0.3;
    const roles = names.map((nm, i) => ({ id: ids[i], name: nm, is_system: allSys ? true : noneSys ? false : rand() < 0.6 }));
    const users: U[] = roles.map((r, i) => ({ id: i + 1, role_id: r.id }));
    users.push({ id: 9, role_id: null });
    const grants: Shape['grants'] = [];
    for (const r of roles) {
        const k = Math.floor(rand() * 7);
        for (let p = 1; p <= k; p++) grants.push({ role_id: r.id, permission_id: p });
    }
    return { roles, users, grants };
}

type Snapshot = { client: number | null; rows: Map<number, { name: string; sys: boolean }>; grants: Map<number, Set<string>>; users: Record<string, unknown> };
async function snap(): Promise<Snapshot> {
    const rows = new Map<number, { name: string; sys: boolean }>();
    for (const r of store.tables.roles) rows.set(Number(r.id), { name: String(r.name), sys: r.is_system === true });
    const grants = new Map<number, Set<string>>();
    for (const id of rows.keys()) grants.set(id, new Set(grantNames(id)));
    return { client: await clientNow(), rows, grants, users: usersRoles() };
}
const norm = (s: string) => s.trim().toLowerCase();
const SEEDED = ['client', 'member', 'dispatcher', 'admin'];

function compare(label: string, a: Snapshot, b: Snapshot, flagRun: boolean): string[] {
    const out: string[] = [];
    if (a.client !== null && b.client !== a.client) out.push(`${label}: placed Client moved ${a.client} -> ${b.client}`);
    if (a.client === null && b.client !== null) {
        const placedRole = b.rows.get(b.client);
        const was = a.rows.get(b.client);
        const kind = !was ? 'INSERTED' : was.sys ? (SEEDED.includes(norm(was.name)) ? 'sys-named' : 'ELIMINATION-sys-renamed') : (norm(was.name) === 'client' ? 'custom-Client-flagged' : 'CUSTOM-OTHER');
        out.push(`${label}: unplaced -> placed ${b.client} (${placedRole?.name}) kind=${kind}`);
    }
    for (const [id, r] of a.rows) {
        const r2 = b.rows.get(id);
        if (!r2) { out.push(`${label}: role ${id} gone`); continue; }
        if (r2.name !== r.name) out.push(`${label}: role ${id} renamed`);
        if (r.sys && !r2.sys) out.push(`${label}: role ${id} unflagged`);
        if (!r.sys && r2.sys && !flagRun) out.push(`${label}: role ${id} flagged by a seed`);
        if (!r.sys && r2.sys && !SEEDED.includes(norm(r.name))) out.push(`${label}: role ${id} (${r.name}) flagged without a seeded name`);
        const lost = [...(a.grants.get(id) ?? [])].filter((g) => !(b.grants.get(id) ?? new Set()).has(g));
        if (lost.length > 0 && id !== b.client) out.push(`${label}: role ${id} (${r.name}) lost ${lost.join(',')} while not the placed Client`);
        if (lost.length > 0 && id === b.client && a.client !== b.client) out.push(`${label}: role ${id} (${r.name}) newly placed and stripped of ${lost.join(',')}`);
    }
    const before = [...a.rows.values()];
    const anyOther = before.some((r) => !SEEDED.includes(norm(r.name)));
    for (const [id, r] of b.rows) {
        if (a.rows.has(id)) continue;
        if (anyOther && before.length > 0) out.push(`${label}: inserted ${r.name} beside a role with another name`);
        if (before.some((x) => norm(x.name) === norm(r.name))) out.push(`${label}: inserted a second ${r.name}`);
        if (before.length > 0 && before.some((x) => x.sys) !== r.sys && before.length > 0) out.push(`${label}: inserted ${r.name} sys=${r.sys} into an org whose flags say otherwise`);
    }
    // users: only null -> something, or one promotion onto the Admin slot
    for (const [uid, rid] of Object.entries(a.users)) {
        const rid2 = b.users[uid];
        if (rid !== rid2 && rid !== null) out.push(`${label}: user ${uid} moved ${String(rid)} -> ${String(rid2)}${a.client !== null && rid === a.client ? ' (was a placed Client)' : ''}${rid2 === b.client ? ' (onto the Client)' : ''}`);
        if (rid === null && rid2 !== null && rid2 === b.client) out.push(`${label}: role-less user ${uid} put on the Client`);
    }
    return out;
}


// =====================================================================================================================
// Part C: Repair's "at least one Admin" step and the Client
// =====================================================================================================================

describe('C: an org with no live member on the Admin set', () => {
    it('Repair never makes a Client the Admin (the earliest live member is a Client; an officer with admin:config:roles runs it)', async () => {
        // The seeded four, the Admin set holding every catalogue row (no re-seed). u1 the founder on Admin, account deleted;
        // u2 a Client (joined second); u3 an officer on custom20 Officers, which holds admin:config:roles (admin:db:repair's gate).
        seed([sys(10, 'Client'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin'), custom(20, 'Officers')],
            [{ id: 1, role_id: 13 }, { id: 2, role_id: 10 }, { id: 3, role_id: 20 }],
            [...grantsOf(13, [1, 2, 3, 4, 5, 6]), ...grantsOf(20, [1, 2])]);
        store.tables.users.find((u) => u.id === 1)!.deleted_at = '2026-06-01T00:00:00Z';
        expect(await isClientCaller(ORG, { roleId: 10 })).toBe(true);
        await repairAsAdmin();
        const u2 = store.tables.users.find((u) => u.id === 2)!;
        expect({ u2Role: u2.role_id, u2IsClient: await isClientCaller(ORG, { roleId: u2.role_id as number }) })
            .toEqual({ u2Role: 10, u2IsClient: true });
    });
});

// =====================================================================================================================
// Part D: per-member gate answers over sequences of the writers
// =====================================================================================================================


describe('safe /: pre-flag orgs', () => {
    it('Member, Dispatcher and Admin flagged by name, the set named Client left unflagged, Officer untouched', async () => {
        seed([custom(1, 'Client'), custom(2, 'Member'), custom(3, 'Dispatcher'), custom(4, 'Admin'), custom(5, 'Officer')],
            [{ id: 1, role_id: 4 }, { id: 2, role_id: 1 }, { id: 3, role_id: 5 }], [...grantsOf(4, [1, 2, 6]), ...grantsOf(5, [1, 2, 3])]);
        await repairAsAdmin(); await resetOrgDefaults(ORG); await repairAsAdmin();
        expect({ rows: roleRows(), slots: await slotIds(), officer: grantNames(5), users: usersRoles() })
            .toEqual({ rows: ['1:Client:custom', '2:Member:sys', '3:Dispatcher:sys', '4:Admin:sys', '5:Officer:custom'], slots: { client: undefined, member: 2, dispatcher: 3, admin: 4 },
                officer: ['admin:access', 'admin:config:roles', 'request:dispatch'], users: { 1: 4, 2: 1, 3: 5 } });
    });
    it('The four flagged by name, the Client where it was', async () => {
        seed([custom(1, 'Client'), custom(2, 'Member'), custom(3, 'Dispatcher'), custom(4, 'Admin')],
            [{ id: 1, role_id: 4 }, { id: 2, role_id: 1 }], grantsOf(4, [1, 2, 6]));
        await repairAsAdmin(); await resetOrgDefaults(ORG); await repairAsAdmin();
        expect({ rows: roleRows(), slots: await slotIds(), users: usersRoles() })
            .toEqual({ rows: ['1:Client:sys', '2:Member:sys', '3:Dispatcher:sys', '4:Admin:sys'], slots: { client: 1, member: 2, dispatcher: 3, admin: 4 }, users: { 1: 4, 2: 1 } });
    });
});
