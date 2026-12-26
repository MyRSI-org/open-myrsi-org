// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore, type Call } from './fixtures/upliftRowStore';

// =============================================================================
// repairDatabase: the Admin sync runs, and a repair re-seeds nothing it should not
// =============================================================================
// role_permissions has no `id` column — its key is (role_id, permission_id). The repair's
// "does the Admin role have permissions?" head count selected `id`, so PostgREST answered
// 42703 every time, the count came back null, EVERY repair re-seeded the org (re-granting the
// Member and Dispatcher defaults an org had revoked) and the Admin sync never ran. The row
// store models PostgREST here: a select naming a column the table does not have is an error.

const h = vi.hoisted(() => ({
    store: null as unknown as { client: { from: (t: string) => unknown } },
    seeded: [] as string[],
    /** The table whose head count answers neither a number nor an error. */
    nullCount: null as string | null,
}));

function from(table: string): unknown {
    const b = h.store.client.from(table) as Record<string, (...a: unknown[]) => unknown>;
    if (table !== h.nullCount) return b;
    const select = b.select;
    b.select = (cols?: unknown, opts?: unknown) => {
        const r = select(cols, opts);
        if ((opts as { head?: boolean } | undefined)?.head) b.then = (res: unknown, rej: unknown) => Promise.resolve({ count: null, data: null, error: null }).then(res as never, rej as never);
        return r;
    };
    return b;
}

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/seeder', () => ({
    seedNewOrganization: async (organizationId: string) => { h.seeded.push(organizationId); return { success: true }; },
}));

const { repairDatabase, REPAIR_SETS_UNREAD_WORDS, REPAIR_LEFT_FOR_ADMIN_WORDS } = await import('../lib/db/system');
/** Repair's actor: member 1, on the system Admin role (the steps that move permissions are that role's). */
const ADMIN_ACTOR = { id: 1 };
const { categoriesOf, permissionLabel } = await import('../components/views/admin/console/people/peopleModel');

/** PostgREST: selecting a column the table does not have is 42703. */
const ROLE_PERMISSIONS_COLUMNS = new Set(['role_id', 'permission_id']);
const unknownColumn = (c: Call) => {
    if (c.table !== 'role_permissions' || c.verb !== 'select' || !c.columns) return null;
    const plain = c.columns.split(',').map((s) => s.trim()).filter((s) => /^[a-z_]+$/.test(s));
    return plain.some((col) => !ROLE_PERMISSIONS_COLUMNS.has(col))
        ? { code: '42703', message: 'column does not exist' }
        : null;
};

let n = 0;
let ORG = '';
let store: RowStore;
const grants = (roleId: number) => store.tables.role_permissions
    .filter((r) => r.role_id === roleId).map((r) => r.permission_id).sort();

beforeEach(() => {
    ORG = `org-repair-${++n}`;
    h.seeded = [];
    h.nullCount = null;
    store = makeRowStore({
        permissions: [
            { id: 1, name: 'admin:access', description: 'x', category: 'System' },
            { id: 2, name: 'admin:config:roles', description: 'x', category: 'System' },
            { id: 3, name: 'request:accept', description: 'x', category: 'Requests' },
            { id: 4, name: 'gov:manage', description: 'x', category: 'Government' }, // added after seeding
            { id: 5, name: 'gov:admin', description: 'x', category: 'Government' },
            { id: 6, name: 'request:create', description: 'x', category: 'Requests' },
            { id: 7, name: 'admin:user:ban', description: 'x', category: 'User Management' },
        ],
        roles: ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: 10 + i, organization_id: ORG, name, is_system: true })),
        role_permissions: [
            // The Admin role holds all but gov:manage.
            ...[1, 2, 3, 5, 6, 7].map((permission_id) => ({ role_id: 13, permission_id })),
            // The org revoked request:accept from its Member role; only request:create is left.
            { role_id: 11, permission_id: 6 },
        ],
        users: [{ id: 1, organization_id: ORG, role_id: 13, deleted_at: null, created_at: '2026-01-01T00:00:00Z' }],
    });
    store.fail = unknownColumn;
    h.store = store as unknown as typeof h.store;
});

describe('repairDatabase and the Admin role', () => {
    it('adds the catalogue permission the Admin role lacks, and does not re-seed', async () => {
        await expect(repairDatabase(ORG, ADMIN_ACTOR)).resolves.toMatchObject({ success: true });
        expect(h.seeded, 'a repair of a healthy org must not re-seed it').toEqual([]);
        expect(grants(13)).toContain(4);
    });

    it('leaves a default the org revoked revoked', async () => {
        await repairDatabase(ORG, ADMIN_ACTOR);
        expect(grants(11)).toEqual([6]);
    });

    it('counts on a column role_permissions actually has', async () => {
        await repairDatabase(ORG, ADMIN_ACTOR);
        const count = store.calls.find((c) => c.table === 'role_permissions' && c.head);
        expect(count?.columns).toBe('role_id');
    });

    // Read as zero, either count re-seeded the org, and the seed gives back every default it took away (the Member's
    // request:accept here), behind a plain success.
    describe.each([['the roles', 'roles'], ['the Admin role\'s permissions', 'role_permissions']])('the count of %s', (_what, table) => {
        it.each(['fails', 'answers no number'])('%s: nothing is re-seeded, the sync still runs, and Repair says so', async (how) => {
            if (how === 'fails') store.fail = (c) => (c.table === table && c.head ? { code: '57014', message: 'boom' } : unknownColumn(c));
            else h.nullCount = table;
            const r = await repairDatabase(ORG, ADMIN_ACTOR);
            expect(h.seeded).toEqual([]);
            expect(grants(11)).toEqual([6]);
            expect(grants(13)).toContain(4);
            expect(r).toEqual({ success: true, message: `Database repair complete. ${REPAIR_SETS_UNREAD_WORDS}`, setsUnchecked: true });
        });
    });

    it('both counts read: a plain success', async () => {
        expect(await repairDatabase(ORG, ADMIN_ACTOR)).toEqual({ success: true, message: 'Database repair complete.' });
    });

    it('still re-seeds an org with 3 roles, the Admin set among them', async () => {
        store.tables.roles = store.tables.roles.slice(1);
        const r = await repairDatabase(ORG, ADMIN_ACTOR);
        expect(h.seeded).toEqual([ORG]);
        expect(r).not.toHaveProperty('setsUnchecked');
    });

    it('an org with no roles left is not re-seeded from the console (nobody is on the Admin role): the owner\'s portal repairs it', async () => {
        store.tables.roles = [];
        const r = await repairDatabase(ORG, ADMIN_ACTOR);
        expect(h.seeded).toEqual([]);
        expect(r).toMatchObject({ setsUnchecked: true, leftForAdmin: true });
    });

    // Repair treats support:triage as its sisters. A Repair run before the paste writes the catalogue's words, and 046 refuses a row with
    // other words, so the two must be the same.
    describe('support:triage', () => {
        const triage = () => store.tables.permissions.find((p) => p.name === 'support:triage');

        it('gives it to the Admin role alone', async () => {
            await repairDatabase(ORG, ADMIN_ACTOR);
            const id = triage()?.id;
            expect(store.tables.role_permissions.filter((g) => g.permission_id === id).map((g) => g.role_id)).toEqual([13]);
        });

        it('leaves it where an Admin role already holds it, and rewrites a row in old words', async () => {
            store.tables.permissions.push({ id: 9, name: 'support:triage', description: 'Old words', category: 'Old' });
            store.tables.role_permissions.push({ role_id: 13, permission_id: 9 });
            await repairDatabase(ORG, ADMIN_ACTOR);
            expect(triage()).toMatchObject({ id: 9, description: 'Answer member reports for the org', category: 'Help' });
            expect(store.tables.role_permissions.filter((g) => g.permission_id === 9)).toHaveLength(1);
        });

        it('Permission sets draws it as a Help group of its own, in the catalogue\'s words', async () => {
            await repairDatabase(ORG, ADMIN_ACTOR);
            const rows = store.tables.permissions.map((p, i) => ({ ...p, id: i + 1 })) as unknown as Parameters<typeof categoriesOf>[0];
            const help = categoriesOf(rows, '').find((c) => c.label === 'Help');
            expect(help?.perms.map((p) => p.name)).toEqual(['support:triage']);
            expect(help?.perms.map(permissionLabel)).toEqual(['Answer member reports for the org']);
        });
    });

    it('still re-seeds an org whose Admin role has (almost) nothing', async () => {
        store.tables.role_permissions = store.tables.role_permissions.filter((r) => r.role_id !== 13);
        await repairDatabase(ORG, ADMIN_ACTOR);
        expect(h.seeded).toEqual([ORG]);
    });
});

// Repair sits on admin:config:roles, which a custom set below Admin can hold. The steps that change who holds which permissions
// (the re-seed, the Admin set's sync, role-less members put on the Member set) run only for the system Admin role, read from the
// database; anyone else gets the rest, and the answer says some fixes were left for an Admin.
describe('Repair run by a holder of admin:config:roles who is not on the Admin role', () => {
    const EDITOR = { id: 2 };
    beforeEach(() => {
        store.tables.roles.push({ id: 20, organization_id: ORG, name: 'Role editors', is_system: false });
        store.tables.role_permissions.push({ role_id: 20, permission_id: 2 });
        store.tables.users.push({ id: 2, organization_id: ORG, role_id: 20, deleted_at: null, created_at: '2025-12-01T00:00:00Z' });
    });

    it('the Admin set is not synced, and Repair says a fix was left for an Admin', async () => {
        const r = await repairDatabase(ORG, EDITOR);
        expect(grants(13)).not.toContain(4);
        expect(r).toEqual({ success: true, message: `Database repair complete. ${REPAIR_LEFT_FOR_ADMIN_WORDS}`, leftForAdmin: true });
    });

    it('an Admin set holding (almost) nothing is not re-seeded', async () => {
        store.tables.role_permissions = store.tables.role_permissions.filter((r) => r.role_id !== 13);
        const r = await repairDatabase(ORG, EDITOR);
        expect(h.seeded).toEqual([]);
        expect(grants(13)).toEqual([]);
        expect(r).toMatchObject({ leftForAdmin: true });
    });

    it('a member on no set is not put on the Member set', async () => {
        store.tables.users.push({ id: 3, organization_id: ORG, role_id: null, deleted_at: null, created_at: '2026-02-01T00:00:00Z' });
        const r = await repairDatabase(ORG, EDITOR);
        expect(store.tables.users.find((u) => u.id === 3)?.role_id).toBeNull();
        expect(r).toMatchObject({ leftForAdmin: true });
    });

    it('nobody is made an Admin, though the editor is the earliest member', async () => {
        store.tables.users = store.tables.users.filter((u) => u.id !== 1);
        await repairDatabase(ORG, EDITOR);
        expect(store.tables.users.filter((u) => u.role_id === 13)).toEqual([]);
    });

    it('the catalogue is still repaired', async () => {
        await repairDatabase(ORG, EDITOR);
        expect(store.tables.permissions.some((p) => p.name === 'support:triage')).toBe(true);
    });

    it('the Admin role is read from the database, never the actor object', async () => {
        await repairDatabase(ORG, { id: 2, roleId: 13 } as never);
        expect(grants(13)).not.toContain(4);
    });

    it('the system Admin role runs every step, a role-less member placed on the Member set', async () => {
        store.tables.users.push({ id: 3, organization_id: ORG, role_id: null, deleted_at: null, created_at: '2026-02-01T00:00:00Z' });
        await repairDatabase(ORG, ADMIN_ACTOR);
        expect(grants(13)).toContain(4);
        expect(store.tables.users.find((u) => u.id === 3)?.role_id).toBe(11);
    });

    it('no actor is refused before anything is read', async () => {
        await expect(repairDatabase(ORG, {})).rejects.toBeInstanceOf(Error);
        expect(store.calls).toEqual([]);
    });
});
