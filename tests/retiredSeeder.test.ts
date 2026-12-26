import { describe, it, expect, vi } from 'vitest';

// =============================================================================
// A new org's Admin role gets every catalogue permission except a retired one (lib/retiredPermissions.ts)
// =============================================================================
// The seeder grants the Admin role "every row in the permissions table". A retired name (gov:elected_official,
// gov:issue_orders) gates nothing; a new org must not be handed one (its roles editor would never show it, and it
// could never be taken away there either).

const h = vi.hoisted(() => {
    const writes: Array<{ table: string; payload: unknown }> = [];
    const permissions = [
        { id: 1, name: 'admin:access' }, { id: 2, name: 'request:create' }, { id: 3, name: 'gov:view' },
        { id: 4, name: 'gov:elected_official' }, { id: 5, name: 'gov:issue_orders' }, { id: 6, name: 'gov:admin' },
    ];
    const builder = (table: string) => {
        let op = 'select';
        let payload: unknown;
        const b: Record<string, unknown> = {};
        const done = () => {
            if (op !== 'select') writes.push({ table, payload });
            if (table === 'roles' && op === 'upsert') return { data: (payload as Array<{ name: string }>).map((r, i) => ({ id: 10 + i, name: r.name })), error: null };
            if (table === 'permissions') return { data: permissions, error: null };
            if (table === 'organizations') return { data: { name: 'Aurora' }, error: null };
            return { data: null, error: null };
        };
        for (const k of ['select', 'order', 'limit', 'eq', 'in']) b[k] = () => b;
        b.upsert = (p: unknown) => { op = 'upsert'; payload = p; return b; };
        b.insert = (p: unknown) => { op = 'insert'; payload = p; return b; };
        b.single = () => Promise.resolve(done());
        b.maybeSingle = () => Promise.resolve(done());
        b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => Promise.resolve(done()).then(onF, onR);
        return b;
    };
    return { writes, permissions, supabase: { from: (t: string) => builder(t) } };
});

vi.mock('../lib/supabaseServer.js', () => ({ supabase: h.supabase, handleSupabaseError: () => undefined }));

const { seedNewOrganization } = await import('../lib/db/seeder');

describe('seedNewOrganization', () => {
    it('grants the Admin role every catalogue permission but the retired ones', async () => {
        await seedNewOrganization('org-1');
        const rolePerms = h.writes.filter((w) => w.table === 'role_permissions').flatMap((w) => w.payload as Array<{ role_id: number; permission_id: number }>);
        const roles = h.writes.find((w) => w.table === 'roles')!.payload as Array<{ name: string }>;
        const adminId = 10 + roles.findIndex((r) => r.name === 'Admin');
        const adminPerms = rolePerms.filter((r) => r.role_id === adminId).map((r) => h.permissions.find((p) => p.id === r.permission_id)?.name).sort();
        expect(adminPerms).toEqual(['admin:access', 'gov:admin', 'gov:view', 'request:create']);
        // and no role at all is seeded a retired one
        expect(rolePerms.map((r) => r.permission_id)).not.toContain(4);
        expect(rolePerms.map((r) => r.permission_id)).not.toContain(5);
    });
});
