import { readdirSync, statSync  } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { globalPermissionNames } from './fixtures/permissionCatalogue';

function walkSql(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir).sort()) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walkSql(full, out);
        else if (name.endsWith('.sql')) out.push(full);
    }
    return out;
}

const h = vi.hoisted(() => {
    const writes: Array<{ table: string; payload: unknown }> = [];
    const permissions: Array<{ id: number; name: string }> = [];
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: (): unknown => logger };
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
    return { writes, permissions, logger, supabase: { from: (t: string) => builder(t) } };
});
vi.mock('../lib/supabaseServer.js', () => ({ supabase: h.supabase, handleSupabaseError: () => undefined }));
vi.mock('../lib/log.js', () => ({ log: h.logger }));

describe('the seeder says which default it could not grant', () => {
    const UNRESOLVED = 'seed: default permissions the catalogue does not hold were granted to nobody';
    beforeEach(() => { h.writes.length = 0; h.logger.warn.mockClear(); });

    it('a catalogue missing two defaults: their count and names, never an id; the rest granted', async () => {
        const { CLIENT_DEFAULT_PERMS } = await import('../lib/clientRolePermissions');
        const gone = [...CLIENT_DEFAULT_PERMS].slice(0, 2);
        expect(gone.length, 'vacuity: the Client defaults were read').toBe(2);
        h.permissions.length = 0;
        h.permissions.push(...globalPermissionNames().filter((n) => !gone.includes(n)).map((name, i) => ({ id: i + 1, name })));
        const { seedNewOrganization } = await import('../lib/db/seeder');
        await seedNewOrganization('org-1');
        const said = h.logger.warn.mock.calls.filter((c) => c[0] === UNRESOLVED);
        expect(said).toEqual([[UNRESOLVED, { organizationId: 'org-1', count: 2, names: [...gone].sort() }]]);
        expect(h.writes.some((w) => w.table === 'role_permissions')).toBe(true);
    });

    it('a whole catalogue: nothing said', async () => {
        h.permissions.length = 0;
        h.permissions.push(...globalPermissionNames().map((name, i) => ({ id: i + 1, name })));
        const { seedNewOrganization } = await import('../lib/db/seeder');
        await seedNewOrganization('org-1');
        expect(h.logger.warn.mock.calls.filter((c) => c[0] === UNRESOLVED)).toEqual([]);
    });
});
