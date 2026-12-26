// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore, type Call, type DbError } from './fixtures/upliftRowStore';

// =============================================================================
// Repair says a step that failed: the Admin set's sync, the Client set's strip and the members with no set each answer a
// flag and words when their write (or the read it needed) fails, never a plain success; an org whose Admin set cannot be
// placed answers that the sets were not checked; a re-seed that fails answers fixed words, the cause to the log only.
// The REAL repairDatabase over the row store, each failure injected by the store.
// =============================================================================

const h = vi.hoisted(() => ({
    store: null as unknown as { client: { from: (t: string) => unknown }; tables: Record<string, Record<string, unknown>[]> },
    seedThrows: false,
    /** The REAL seeder runs (its answer says whether the roles' defaults went in). */
    realSeed: false,
    /** The n-th system-roles read of a Repair answers no Admin set (0: never). */
    noAdminOnRead: 0,
    systemRolesReads: 0,
    /** Every log line, to hold that no database words reach it. */
    lines: [] as Array<{ msg: string; fields?: unknown }>,
}));
vi.mock('../lib/log.js', () => {
    const take = (msg: string, fields?: unknown) => { h.lines.push({ msg, fields }); };
    const log: Record<string, unknown> = { debug: take, info: take, warn: take, error: take };
    log.child = () => log;
    return { log };
});

function from(table: string): unknown {
    const b = h.store.client.from(table) as Record<string, (...a: unknown[]) => unknown>;
    if (table === 'role_permissions') {
        const select = b.select;
        // Repair's `permissions!inner(name)` embed, resolved (clientRoleRepairShapes' shim).
        let embed = false;
        b.select = (cols?: unknown, opts?: unknown) => { embed = typeof cols === 'string' && cols.includes('!inner'); return select(embed ? 'role_id, permission_id' : cols, opts); };
        const then = b.then;
        b.then = (res: unknown, rej: unknown) => (then((v: { data: Record<string, unknown>[] | null }) => {
            if (embed && Array.isArray(v?.data)) v.data = v.data.map((r) => ({ ...r, permissions: { name: h.store.tables.permissions.find((p) => p.id === r.permission_id)?.name } }));
            return v;
        }) as Promise<unknown>).then(res as never, rej as never);
    }
    return b;
}

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => {}, registerSecurityEventSink: () => {} }));
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        getSystemRoles: async (organizationId: string) => {
            h.systemRolesReads += 1;
            const roles = await actual.getSystemRoles(organizationId);
            return h.systemRolesReads === h.noAdminOnRead ? { ...roles, admin: undefined } : roles;
        },
    };
});
vi.mock('../lib/db/seeder', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/seeder')>();
    return {
        ...actual,
        seedNewOrganization: async (organizationId: string) => {
            if (h.seedThrows) throw new Error('relation "x" does not exist');
            return h.realSeed ? actual.seedNewOrganization(organizationId) : { ok: true };
        },
    };
});

const { repairDatabase, REPAIR_STEPS_FAILED_WORDS, REPAIR_SETS_UNREAD_WORDS, REPAIR_SEED_FAILED_WORDS } = await import('../lib/db/system');

const ADMIN = 13;
const MEMBER = 11;
let n = 0;
let ORG = '';
let store: RowStore;

/** Four system roles (or `roles`), the Admin set holding permissions 1 to 5 of 6, member 1 an Admin. */
function seed(over: { roles?: Array<[number, string, boolean]>; users?: Array<Record<string, unknown>>; clientPerms?: number[] } = {}) {
    n += 1;
    ORG = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const roles = (over.roles ?? [[10, 'Client', true], [MEMBER, 'Member', true], [12, 'Dispatcher', true], [ADMIN, 'Admin', true]])
        .map(([id, name, is_system]) => ({ id, name, is_system, organization_id: ORG, description: null }));
    const user = (id: number, role_id: number | null) => ({ id, role_id, organization_id: ORG, deleted_at: null, departed_at: null, created_at: `2026-01-0${id}T00:00:00Z`, name: `u${id}` });
    store = makeRowStore({
        permissions: [1, 2, 3, 4, 5, 6].map((id) => ({ id, name: id === 1 ? 'admin:access' : `test:perm${id}`, description: 'x', category: 'System' })),
        roles,
        role_permissions: [
            ...[1, 2, 3, 4, 5].map((permission_id) => ({ role_id: ADMIN, permission_id })),
            ...(over.clientPerms ?? []).map((permission_id) => ({ role_id: 10, permission_id })),
        ],
        users: over.users ?? [user(1, ADMIN)],
        organization_bans: [], settings: [],
        organizations: [{ id: ORG, name: 'Org', member_count: 1, pricing_tier: 'free', tier_override: false, subscription_status: 'active', stripe_subscription_id: null, over_cap_grace_until: null }],
    });
    h.store = store as unknown as typeof h.store;
}
const failWhen = (pick: (c: Call) => boolean) => { store.fail = (c: Call): DbError | null => (pick(c) ? { code: 'XX000', message: 'relation "x" does not exist' } : null); };

beforeEach(() => { h.seedThrows = false; h.realSeed = false; h.noAdminOnRead = 0; h.systemRolesReads = 0; h.lines = []; });

describe('Repair says a step that failed', () => {
    it('every step written: a plain success', async () => {
        seed();
        expect(await repairDatabase(ORG, { id: 1 })).toEqual({ success: true, message: 'Database repair complete.' });
    });

    it("the Admin set's sync refused: the flag and the words, never a plain success", async () => {
        seed();
        failWhen((c) => c.table === 'role_permissions' && c.verb === 'upsert');
        const r = await repairDatabase(ORG, { id: 1 });
        expect(r).toMatchObject({ success: true, stepsFailed: true });
        expect(r.message).toContain(REPAIR_STEPS_FAILED_WORDS);
    });

    it("the Client set's strip refused: the flag and the words", async () => {
        seed({ clientPerms: [1] });
        failWhen((c) => c.table === 'role_permissions' && c.verb === 'delete');
        const r = await repairDatabase(ORG, { id: 1 });
        expect(r).toMatchObject({ stepsFailed: true });
        expect(r.message).toContain(REPAIR_STEPS_FAILED_WORDS);
    });

    it('the members with no set left unfixed: the flag and the words', async () => {
        seed({ users: [{ id: 1, role_id: ADMIN, organization_id: '', deleted_at: null, departed_at: null, created_at: '2026-01-01T00:00:00Z', name: 'u1' }, { id: 2, role_id: null, deleted_at: null, departed_at: null, created_at: '2026-01-02T00:00:00Z', name: 'u2' }] });
        for (const u of store.tables.users) u.organization_id = ORG;
        failWhen((c) => c.table === 'users' && c.verb === 'update' && c.preds.some((p) => p.col === 'role_id' && p.op === 'is'));
        const r = await repairDatabase(ORG, { id: 1 });
        expect(r).toMatchObject({ stepsFailed: true });
        expect(store.tables.users.find((u) => u.id === 2)?.role_id).toBeNull();
    });

    it('no Admin set placed: the sets were not checked, and Repair says so', async () => {
        seed({ roles: [[10, 'Client', true], [MEMBER, 'Member', true], [12, 'Dispatcher', true], [ADMIN, 'Member', false]] });
        const r = await repairDatabase(ORG, { id: 1 });
        expect(r).toMatchObject({ setsUnchecked: true });
        expect(r.message).toContain(REPAIR_SETS_UNREAD_WORDS);
    });

    it("the sync's own read finding no Admin set after the first did: the sets were not checked, and Repair says so", async () => {
        seed();
        h.noAdminOnRead = 2;
        const r = await repairDatabase(ORG, { id: 1 });
        expect(r).toMatchObject({ setsUnchecked: true });
        expect(r.message).toContain(REPAIR_SETS_UNREAD_WORDS);
    });

    it('a permission description that did not update: the flag and the words', async () => {
        seed();
        failWhen((c) => c.table === 'permissions' && c.verb === 'update');
        const r = await repairDatabase(ORG, { id: 1 });
        expect(r).toMatchObject({ stepsFailed: true });
        expect(r.message).toContain(REPAIR_STEPS_FAILED_WORDS);
        expect(JSON.stringify(r)).not.toMatch(/relation|does not exist/);
    });

    it('a re-seed that fails answers fixed words: no database words reach the answer', async () => {
        seed({ roles: [[10, 'Client', true], [MEMBER, 'Member', true], [ADMIN, 'Admin', true]] });
        h.seedThrows = true;
        const r = await repairDatabase(ORG, { id: 1 });
        expect(r).toEqual({ success: false, message: REPAIR_SEED_FAILED_WORDS, stepsFailed: true, attempted: true });
        expect(JSON.stringify(r)).not.toMatch(/relation|does not exist/);
        // The log carries our label and the kind, never the throw's words.
        expect(h.lines.find((l) => l.msg === 'repair re-seed failed')?.fields).toMatchObject({ code: null, name: 'Error' });
        expect(JSON.stringify(h.lines)).not.toMatch(/relation|does not exist/);
    });
});

describe("Repair's re-seed: the seeder's own answer says whether the roles' defaults went in (it logs a refused grant and returns)", () => {
    /** Two of the four roles: Repair re-seeds, and the REAL seeder writes the other two and every role's defaults. */
    // Only Repair's actor on the system Admin role re-seeds, so the org keeps that role (holding nothing) and its holder runs
    // Repair; the Dispatcher is the seeded role it lacks.
    function bareOrg() {
        seed({ roles: [[10, 'Client', true], [MEMBER, 'Member', true], [ADMIN, 'Admin', true]] });
        store.tables.role_permissions = [];
        h.realSeed = true;
    }
    const seedGrant = (c: Call) => c.table === 'role_permissions' && c.verb === 'upsert';
    /** The first role_permissions upsert (the seed's, ahead of the Admin sync) refused. */
    function refuseSeedGrants(): () => number {
        let upserts = 0;
        store.fail = (c: Call): DbError | null => (seedGrant(c) && ++upserts === 1 ? { code: 'XX000', message: 'relation "x" does not exist' } : null);
        return () => upserts;
    }
    const grantsOf = (name: string) => {
        const role = store.tables.roles.find((x) => x.name === name);
        return store.tables.role_permissions.filter((rp) => rp.role_id === role?.id);
    };

    it("the re-seed's role grants refused: success false, the words and the flag, no database words", async () => {
        bareOrg();
        const upserts = refuseSeedGrants();
        const r = await repairDatabase(ORG, { id: 1 });
        expect(r).toEqual({ success: false, message: REPAIR_SEED_FAILED_WORDS, stepsFailed: true, attempted: true });
        expect(JSON.stringify(r)).not.toMatch(/relation|does not exist/);
        expect(upserts()).toBe(1);
    });

    it('refused where the slots that survived already hold grants: still the re-seed failing, never a success', async () => {
        // Client, Member and Admin survive (Admin holding 1 to 5); the Dispatcher is re-created and its defaults refused.
        seed({ roles: [[10, 'Client', true], [MEMBER, 'Member', true], [ADMIN, 'Admin', true]] });
        h.realSeed = true;
        refuseSeedGrants();
        const r = await repairDatabase(ORG, { id: 1 });
        expect(store.tables.roles.some((x) => x.name === 'Dispatcher')).toBe(true);
        expect(grantsOf('Dispatcher')).toHaveLength(0);
        expect(grantsOf('Admin')).toHaveLength(5);
        expect(r).toEqual({ success: false, message: REPAIR_SEED_FAILED_WORDS, stepsFailed: true, attempted: true });
    });

    it('a Member re-created holding nothing: Repair stops before it puts the members with no set on it', async () => {
        seed({
            roles: [[10, 'Client', true], [12, 'Dispatcher', true], [ADMIN, 'Admin', true]],
            users: [
                { id: 1, role_id: ADMIN, organization_id: '', deleted_at: null, departed_at: null, created_at: '2026-01-01T00:00:00Z', name: 'u1' },
                { id: 2, role_id: null, organization_id: '', deleted_at: null, departed_at: null, created_at: '2026-01-02T00:00:00Z', name: 'u2' },
            ],
        });
        for (const u of store.tables.users) u.organization_id = ORG;
        h.realSeed = true;
        refuseSeedGrants();
        const r = await repairDatabase(ORG, { id: 1 });
        expect(grantsOf('Member')).toHaveLength(0);
        expect(store.tables.users.find((u) => u.id === 2)?.role_id).toBeNull();
        expect(r).toEqual({ success: false, message: REPAIR_SEED_FAILED_WORDS, stepsFailed: true, attempted: true });
    });

    // The roles write refused leaves a seeded role not re-created; Repair says the re-seed failed, never complete.
    it("the re-seed's roles write refused: success false, the words and the flag, no database words", async () => {
        bareOrg();
        store.fail = (c: Call): DbError | null => (c.table === 'roles' && c.verb === 'upsert' ? { code: 'XX000', message: 'relation "x" does not exist' } : null);
        const r = await repairDatabase(ORG, { id: 1 });
        expect(r).toEqual({ success: false, message: REPAIR_SEED_FAILED_WORDS, stepsFailed: true, attempted: true });
        expect(store.tables.roles.map((x) => x.name).sort()).toEqual(['Admin', 'Client', 'Member']);
        expect(JSON.stringify(r)).not.toMatch(/relation|does not exist/);
    });

    it("the seeder's answer: rolesFailed only when the roles write was refused", async () => {
        const { seedNewOrganization } = await vi.importActual<typeof import('../lib/db/seeder')>('../lib/db/seeder');
        bareOrg();
        store.fail = (c: Call): DbError | null => (c.table === 'roles' && c.verb === 'upsert' ? { code: 'XX000', message: 'boom' } : null);
        expect(await seedNewOrganization(ORG)).toMatchObject({ success: true, rolesFailed: true });
        bareOrg();
        expect(await seedNewOrganization(ORG)).toMatchObject({ success: true, rolesFailed: false, grantsFailed: false });
    });

    it("the seeder's answer: grantsFailed only when the write of the roles' defaults was refused", async () => {
        const { seedNewOrganization } = await vi.importActual<typeof import('../lib/db/seeder')>('../lib/db/seeder');
        bareOrg();
        refuseSeedGrants();
        expect(await seedNewOrganization(ORG)).toMatchObject({ success: true, grantsFailed: true });
        bareOrg();
        expect(await seedNewOrganization(ORG)).toMatchObject({ success: true, grantsFailed: false });
    });

    it('a re-seed that lands: Repair goes on as before', async () => {
        bareOrg();
        const r = await repairDatabase(ORG, { id: 1 });
        expect(r.success).toBe(true);
        expect(r.message).not.toContain(REPAIR_SEED_FAILED_WORDS);
        expect(store.tables.roles.map((x) => x.name).sort()).toEqual(['Admin', 'Client', 'Dispatcher', 'Member']);
        expect(grantsOf('Dispatcher').length).toBeGreaterThan(0);
    });

    it('a re-seed that lands beside slots that already hold grants: a plain success', async () => {
        seed({ roles: [[10, 'Client', true], [MEMBER, 'Member', true], [ADMIN, 'Admin', true]] });
        h.realSeed = true;
        const r = await repairDatabase(ORG, { id: 1 });
        expect(r).toEqual({ success: true, message: 'Database repair complete.' });
        expect(grantsOf('Dispatcher').length).toBeGreaterThan(0);
    });
});
