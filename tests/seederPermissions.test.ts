import { describe, it, expect, vi } from 'vitest';
import { globalPermissionNames } from './fixtures/permissionCatalogue';
import { permissionSatisfied } from '../lib/permissionImplications';

// =============================================================================
// What a new org's four seeded roles hold of Alliances
// =============================================================================
// Members see the Alliances strip on Home, not the console: the seeded Member and Client roles hold no alliance permission,
// directly or by implication. The Dispatcher keeps reading the console. Signing for the org is the Admin role's alone of the
// seeded four (it gets the catalogue), and no default set names it. Runs the real seeder over the real catalogue.

const h = vi.hoisted(() => {
    const writes: Array<{ table: string; payload: unknown }> = [];
    const permissions: Array<{ id: number; name: string }> = [];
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

h.permissions.push(...globalPermissionNames().map((name, i) => ({ id: i + 1, name })));
const { seedNewOrganization } = await import('../lib/db/seeder');

const ALLIANCE = ['alliance:view', 'alliance:manage', 'alliance:sign'];

async function seededRoles(): Promise<Record<string, string[]>> {
    h.writes.length = 0;
    await seedNewOrganization('org-1');
    const roles = h.writes.find((w) => w.table === 'roles')!.payload as Array<{ name: string }>;
    const grants = h.writes.filter((w) => w.table === 'role_permissions').flatMap((w) => w.payload as Array<{ role_id: number; permission_id: number }>);
    const nameOf = new Map(h.permissions.map((p) => [p.id, p.name]));
    return Object.fromEntries(roles.map((r, i) => [r.name, grants.filter((g) => g.role_id === 10 + i).map((g) => nameOf.get(g.permission_id) ?? '?')]));
}

describe('the seeded roles and Alliances', () => {
    it('the catalogue carries alliance:sign (so Admin gets it and Repair syncs it)', () => {
        expect(globalPermissionNames()).toEqual(expect.arrayContaining(ALLIANCE));
    });

    it('a Member sees the partners and may do nothing about them; a Client does not see them', async () => {
        const held = await seededRoles();
        expect(held.Member.filter((p) => p.startsWith('alliance:'))).toEqual(['alliance:view']);
        expect(permissionSatisfied(held.Member, 'alliance:manage')).toBe(false);
        expect(permissionSatisfied(held.Member, 'alliance:sign')).toBe(false);
        expect(held.Client.length).toBeGreaterThan(0);
        expect(held.Client.filter((p) => p.startsWith('alliance:'))).toEqual([]);
        expect(permissionSatisfied(held.Client, 'alliance:view')).toBe(false);
    });

    it('Dispatcher keeps reading the console and neither manages nor signs', async () => {
        const held = await seededRoles();
        expect(held.Dispatcher.filter((p) => p.startsWith('alliance:'))).toEqual(['alliance:view']);
    });

    it('signing is the Admin role\'s alone of the four', async () => {
        const held = await seededRoles();
        expect(held.Admin).toEqual(expect.arrayContaining(ALLIANCE));
        expect(Object.keys(held).filter((role) => held[role].includes('alliance:sign'))).toEqual(['Admin']);
    });
});

// Selling for the org is the Admin role's alone in a new org. The seeded Member and Client roles (and the Dispatcher) do not
// hold it, directly or by implication; the catalogue carries it so Admin gets it and Repair syncs it.
describe('the seeded roles and selling for the org', () => {
    const SELL = 'marketplace:sell_as_org';

    it('the catalogue carries it', () => {
        expect(globalPermissionNames()).toContain(SELL);
    });

    it('Admin holds it; Member, Client and Dispatcher do not, and nothing they hold satisfies it', async () => {
        const held = await seededRoles();
        expect(held.Admin).toContain(SELL);
        for (const role of ['Member', 'Client', 'Dispatcher']) {
            expect(held[role].length, `${role} was seeded nothing at all`).toBeGreaterThan(0);
            expect(permissionSatisfied(held[role], SELL), role).toBe(false);
        }
        expect(Object.keys(held).filter((role) => held[role].includes(SELL))).toEqual(['Admin']);
    });
});

// Answering member reports is the Admin role's alone in a new org. Never the Client's, and no default set names it.
describe('the seeded roles and answering member reports', () => {
    const TRIAGE = 'support:triage';

    it('the catalogue carries it', () => {
        expect(globalPermissionNames()).toContain(TRIAGE);
    });

    it('Admin holds it; Member, Client and Dispatcher do not, and nothing they hold satisfies it', async () => {
        const held = await seededRoles();
        expect(held.Admin).toContain(TRIAGE);
        for (const role of ['Member', 'Client', 'Dispatcher']) {
            expect(held[role].length, `${role} was seeded nothing at all`).toBeGreaterThan(0);
            expect(permissionSatisfied(held[role], TRIAGE), role).toBe(false);
        }
        expect(Object.keys(held).filter((role) => held[role].includes(TRIAGE))).toEqual(['Admin']);
    });
});
