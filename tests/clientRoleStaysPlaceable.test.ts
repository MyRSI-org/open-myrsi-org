import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore } from './fixtures/upliftRowStore';

// The runtime places the Client only by the seeder's marker, the ONE is_system role named Client (seededClientRole);
// a second one places none, and every member, the Admin included, is then refused as a Client. Two ordinary admin
// steps used to reach it: Admin > Roles adds a set named "Client", then Database Tools > Repair flags every role so
// named is_system. Now.
//   - addRole and updateRole refuse the four seeded names (trimmed, any case);
//   - Repair flags a seeded name only while no system role carries it (a legacy custom "Client" stays custom);
//   - the member count refuses when the Client cannot be placed, so no recount takes every Client as a member
//     (the automatic tier and the over-cap clock read that count).
// The scan's half ('ambiguous').

const h = vi.hoisted(() => ({ store: null as unknown as { client: { from: (t: string) => unknown } } }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.store.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/seeder', () => ({ seedNewOrganization: async () => ({ success: true }) }));

const { repairDatabase, addRole, updateRole } = await import('../lib/db/system');
const { getSystemRoles, isClientCaller } = await import('../lib/db/common');
const { calculateMemberCount, updateOrgMemberCount } = await import('../lib/db/organizations');
const { cache } = await import('../lib/cache');

let n = 0;
let ORG = '';
let store: RowStore;
function seed(roles: Array<{ id: number; name: string; is_system: boolean }>) {
    store = makeRowStore({
        permissions: [
            { id: 1, name: 'admin:access', description: 'x', category: 'System' },
            { id: 2, name: 'admin:config:roles', description: 'x', category: 'System' },
            { id: 6, name: 'request:create', description: 'x', category: 'Requests' },
        ],
        roles: roles.map((r) => ({ ...r, organization_id: ORG })),
        role_permissions: [1, 2, 6].map((permission_id) => ({ role_id: 13, permission_id })),
        users: [
            { id: 1, organization_id: ORG, role_id: 13, deleted_at: null, created_at: '2026-01-01T00:00:00Z' },
            { id: 2, organization_id: ORG, role_id: 10, deleted_at: null, created_at: '2026-01-02T00:00:00Z' },
            { id: 3, organization_id: ORG, role_id: 10, deleted_at: null, created_at: '2026-01-03T00:00:00Z' },
        ],
        organizations: [{ id: ORG, member_count: 1, pricing_tier: 'free', tier_override: null, subscription_status: null, stripe_subscription_id: null, over_cap_grace_until: null }],
    });
    h.store = store as unknown as typeof h.store;
}
const SEEDED = ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: 10 + i, name, is_system: true }));
const ADMIN = { roleId: 13, permissions: ['admin:access', 'admin:config:roles'] };
const roleWrites = () => store.calls.filter((c) => c.table === 'roles' && c.verb !== 'select');

beforeEach(() => {
    ORG = `org-placeable-${++n}`;
    cache.invalidate(`system_roles:${ORG}`);
    seed(SEEDED);
});

describe('a permission set never takes a seeded name', () => {
    it('addRole refuses Client, Member, Dispatcher and Admin, trimmed and in any case, and writes nothing', async () => {
        for (const name of ['Client', ' client ', 'MEMBER', 'Dispatcher', 'admin']) {
            await expect(addRole({ name } as never, ORG)).rejects.toThrow('That name belongs to a built-in permission set.');
        }
        expect(roleWrites()).toEqual([]);
        await addRole({ name: 'Customers' } as never, ORG);
        expect(store.tables.roles.some((r) => r.name === 'Customers')).toBe(true);
    });

    it('updateRole refuses moving a custom set onto a seeded name, and still saves one that keeps its own name', async () => {
        store.tables.roles.push({ id: 30, organization_id: ORG, name: 'Escorts', is_system: false });
        await expect(updateRole({ id: 30, name: ' Client' } as never, ORG)).rejects.toThrow('That name belongs to a built-in permission set.');
        await expect(updateRole({ id: 30, name: 'dispatcher' } as never, ORG)).rejects.toThrow('That name belongs to a built-in permission set.');
        expect(store.tables.roles.find((r) => r.id === 30)!.name).toBe('Escorts');
        // A legacy custom set already holding a seeded name keeps it while its description changes.
        store.tables.roles.push({ id: 31, organization_id: ORG, name: 'member', is_system: false });
        await updateRole({ id: 31, name: 'member', description: 'old one' } as never, ORG);
        expect(store.tables.roles.find((r) => r.id === 31)!.description).toBe('old one');
    });
});

describe('Repair flags a seeded name only while no system role carries it', () => {
    it('a legacy custom role named Client stays custom: the seeded Client is still placed and the Admin is not a Client', async () => {
        store.tables.roles.push({ id: 20, organization_id: ORG, name: 'Client', is_system: false });
        await repairDatabase(ORG, { id: 1 });
        expect(store.tables.roles.find((r) => r.id === 20)!.is_system).toBe(false);
        expect(store.tables.roles.filter((r) => r.is_system === true).map((r) => r.id).sort()).toEqual([10, 11, 12, 13]);
        cache.invalidate(`system_roles:${ORG}`);
        expect((await getSystemRoles(ORG)).client).toEqual({ id: 10, name: 'Client' });
        expect(await isClientCaller(ORG, ADMIN)).toBe(false);
    });

    it('an org that predates the flag still has its four seeded names flagged', async () => {
        seed(SEEDED.map((r) => ({ ...r, is_system: false })));
        await repairDatabase(ORG, { id: 1 });
        expect(store.tables.roles.filter((r) => r.is_system === true).map((r) => r.id).sort()).toEqual([10, 11, 12, 13]);
    });
});

describe('the member count refuses while the Client cannot be placed', () => {
    it('places the Client: counts members only (the two Clients are left out)', async () => {
        expect(await calculateMemberCount(ORG, true)).toBe(1);
    });

    it('two system roles named Client: the count refuses and the recount leaves the stored count, tier and clock alone', async () => {
        seed([...SEEDED, { id: 20, name: 'Client', is_system: true }]);
        await expect(calculateMemberCount(ORG, true)).rejects.toThrow(/Client role cannot be placed/);
        await expect(updateOrgMemberCount(ORG)).rejects.toThrow(/Client role cannot be placed/);
        expect(store.calls.filter((c) => c.table === 'organizations' && c.verb === 'update')).toEqual([]);
        expect(store.tables.organizations[0]).toMatchObject({ member_count: 1, pricing_tier: 'free', over_cap_grace_until: null });
    });

    it('an organisation nobody is in has no members, whatever its roles are; the departed are not in it', async () => {
        seed([]);
        for (const u of store.tables.users) u.deleted_at = '2026-11-01T00:00:00Z';
        expect(await calculateMemberCount(ORG, true)).toBe(0);
        store.tables.users.length = 0;
        expect(await calculateMemberCount(ORG, true)).toBe(0);
        store.tables.users.push({ id: 4, organization_id: ORG, role_id: 10, deleted_at: null, created_at: '2026-01-04T00:00:00Z' });
        await expect(calculateMemberCount(ORG, true)).rejects.toThrow(/Client role cannot be placed/);
    });
});

// 11-22 review (security MEDIUM 2): an org from before the flag places its Client by name only while every set carries a
// seeded name. A set added or renamed there a moment ago cannot be the seeded Client renamed, so addRole and updateRole flag
// the placed sets first (what Repair would) and the Client stays placed; without it every member, the Admin included, was
// refused as a Client and Repair could not undo it.
describe('an org from before the flag keeps its Client placed through an added or renamed set', () => {
    const PRE_FLAG = SEEDED.map((r) => ({ ...r, is_system: false }));
    const flagged = () => store.tables.roles.filter((r) => r.is_system === true).map((r) => r.id).sort();
    const placedNow = async () => { cache.invalidate(`system_roles:${ORG}`); return (await getSystemRoles(ORG)).client; };

    it('adding a set flags the four seeded sets first: the Client stays placed and the Admin is not a Client', async () => {
        seed(PRE_FLAG);
        expect(await placedNow()).toEqual({ id: 10, name: 'Client' });
        await addRole({ name: 'Officers' } as never, ORG);
        expect(store.tables.roles.find((r) => r.name === 'Officers')?.is_system).not.toBe(true);
        expect(flagged()).toEqual([10, 11, 12, 13]);
        expect(await placedNow()).toEqual({ id: 10, name: 'Client' });
        expect(await isClientCaller(ORG, ADMIN)).toBe(false);
    });

    it('a rename flags them first, so a seeded set then keeps its name; a description edit flags nothing; a custom set renames freely', async () => {
        seed(PRE_FLAG);
        await updateRole({ id: 11, name: 'Member', description: 'crew' } as never, ORG);
        expect(flagged()).toEqual([]);
        await expect(updateRole({ id: 10, name: 'Customers' } as never, ORG)).rejects.toThrow('A built-in permission set keeps its name.');
        expect(store.tables.roles.find((r) => r.id === 10)!.name).toBe('Client');
        expect(flagged()).toEqual([10, 11, 12, 13]);
        expect(await placedNow()).toEqual({ id: 10, name: 'Client' });
        store.tables.roles.push({ id: 30, organization_id: ORG, name: 'Escorts', is_system: false });
        await updateRole({ id: 30, name: 'Outriders' } as never, ORG);
        expect(store.tables.roles.find((r) => r.id === 30)!.name).toBe('Outriders');
        expect(await isClientCaller(ORG, ADMIN)).toBe(false);
    });

    // 11-22 verify (HIGH): the operator takes the first system role by id as the Client once an org has four. A seeded set
    // below the Client stays unflagged, on the add, the rename and Repair alike, so that role is never Member to strip.
    it('the Client with the highest id (re-inserted last): the add flags the Client alone, a rename and Repair flag nothing ahead of it', async () => {
        seed([
            { id: 11, name: 'Member', is_system: false },
            { id: 12, name: 'Dispatcher', is_system: false },
            { id: 13, name: 'Admin', is_system: false },
            { id: 14, name: 'Client', is_system: false },
        ]);
        expect(await placedNow()).toEqual({ id: 14, name: 'Client' });
        await addRole({ name: 'Officers' } as never, ORG);
        expect(flagged()).toEqual([14]);
        expect(await placedNow()).toEqual({ id: 14, name: 'Client' });
        await updateRole({ id: 12, name: 'Dispatch' } as never, ORG);
        expect(store.tables.roles.find((r) => r.id === 12)!.name).toBe('Dispatch');
        await repairDatabase(ORG, { id: 1 });
        expect(flagged()).toEqual([14]);
        expect(await placedNow()).toEqual({ id: 14, name: 'Client' });
        expect(await isClientCaller(ORG, ADMIN)).toBe(false);
    });

    it('an org from before the flag that already holds another name is left as it is: no flag on an add (that Client stays with Repair and support)', async () => {
        seed([...PRE_FLAG, { id: 20, name: 'Customers', is_system: false }]);
        await addRole({ name: 'Officers' } as never, ORG);
        expect(flagged()).toEqual([]);
        expect(await placedNow()).toBeUndefined();
    });
});
