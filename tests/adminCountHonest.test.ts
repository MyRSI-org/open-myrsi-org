// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { makeRowStore, type RowStore } from './fixtures/upliftRowStore';

// =============================================================================
// An Admin count that FAILED was read as zero. Repair then made the org's earliest member an Admin beside the Admins it has, and the operator's reissue minted a setup code for a
// live org. Both refuse in words now. The REAL repairDatabase and the REAL portal dispatcher over the row store, the count failed by the store.
// =============================================================================

const h = vi.hoisted(() => ({
    store: null as unknown as { client: { from: (t: string) => unknown }; tables: Record<string, Record<string, unknown>[]> },
    fail: null as null | 'count' | 'null count' | 'earliest' | 'promote' | 'code',
}));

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
    const bad = (answer: Record<string, unknown>) => { b.then = (res: unknown, rej: unknown) => Promise.resolve(answer).then(res as never, rej as never); };
    if (table === 'settings' && h.fail === 'code') {
        const upsert = b.upsert;
        b.upsert = (...a: unknown[]) => { upsert(...a); bad({ data: null, error: { code: 'XX000' } }); return b; };
    }
    if (table === 'users') {
        const { select, update, eq, maybeSingle } = b;
        let counting = false;
        let role = false;
        b.select = (cols?: unknown, opts?: unknown) => { counting = !!(opts as { head?: boolean } | undefined)?.head; return select(cols, opts); };
        b.update = (p: unknown) => { const r = update(p); if (h.fail === 'promote' && 'role_id' in (p as object) && (p as { role_id: number }).role_id === ADMIN) bad({ data: null, error: { code: 'XX000' } }); return r; };
        b.eq = (c: unknown, v: unknown) => {
            if (c === 'role_id' && v === ADMIN) role = true;
            const r = eq(c, v);
            if (counting && role && h.fail === 'count') bad({ count: null, data: null, error: { code: '57014' } });
            if (counting && role && h.fail === 'null count') bad({ count: null, data: null, error: null });
            return r;
        };
        b.maybeSingle = () => (h.fail === 'earliest' ? Promise.resolve({ data: null, error: { code: 'XX000' } }) : maybeSingle());
    }
    return b;
}
const ADMIN = 13;

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (t: string) => from(t),
        auth: { getUser: async () => ({ data: { user: { id: 'op-1', email: 'op@example.test', email_confirmed_at: '2026-01-01T00:00:00Z', identities: [{ provider: 'discord' }] } }, error: null }) },
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => {}, registerSecurityEventSink: () => {} }));

const db = await import('../lib/db');
const { REPAIR_ADMIN_UNREAD_WORDS, REPAIR_NO_ADMIN_WORDS } = await import('../lib/db/system');

const priorAdmin = process.env.ADMIN_UID;
beforeAll(() => { process.env.ADMIN_UID = 'op-1'; });
afterAll(() => { if (priorAdmin === undefined) delete process.env.ADMIN_UID; else process.env.ADMIN_UID = priorAdmin; });

let n = 0;
let ORG = '';
let store: RowStore;
/** Member 1 is the earliest; member 2 is the Admin when `withAdmin`. */
function seed(withAdmin: boolean) {
    n += 1;
    ORG = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const sys = (id: number, name: string) => ({ id, name, is_system: true, organization_id: ORG, description: null });
    const user = (id: number, role_id: number) => ({ id, role_id, organization_id: ORG, deleted_at: null, departed_at: null, created_at: `2026-01-0${id}T00:00:00Z`, name: `u${id}` });
    store = makeRowStore({
        permissions: [{ id: 1, name: 'admin:access', description: 'x', category: 'System' }],
        roles: [sys(10, 'Client'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(ADMIN, 'Admin')],
        role_permissions: [1].map((permission_id) => ({ role_id: ADMIN, permission_id })),
        users: [user(1, 11), user(2, withAdmin ? ADMIN : 11)],
        organization_bans: [], settings: [],
        organizations: [{ id: ORG, name: 'Org', member_count: 2, pricing_tier: 'free', tier_override: null, subscription_status: null, stripe_subscription_id: null, over_cap_grace_until: null }],
        platform_settings: [], platform_users: [], platform_admin_actions: [],
    });
    h.store = store as unknown as typeof h.store;
}
const admins = () => store.tables.users.filter((u) => u.role_id === ADMIN).map((u) => u.id);
beforeEach(() => { h.fail = null; });

describe('Repair never promotes on a count it could not read', () => {
    it.each(['count', 'null count'] as const)('%s: nobody is promoted, and Repair says so', async (how) => {
        seed(true);
        h.fail = how;
        const r = await db.repairDatabase(ORG, { id: 2 });
        expect(admins()).toEqual([2]);
        expect(r).toMatchObject({ adminUnchecked: true });
        expect(r.message).toContain(REPAIR_ADMIN_UNREAD_WORDS);
    });

    it('a count it read: an org with an Admin is left alone', async () => {
        seed(true);
        expect(await db.repairDatabase(ORG, { id: 2 })).toEqual({ success: true, message: 'Database repair complete.' });
        expect(admins()).toEqual([2]);
    });
});

describe('Repair names no Admin: an org with none is told its owner names one', () => {
    it('nobody is promoted, the earliest member included, and Repair says so in words', async () => {
        seed(false);
        const r = await db.repairDatabase(ORG, { id: 1 });
        expect(admins()).toEqual([]);
        expect(r).toMatchObject({ success: true, noAdmin: true });
        expect(r.message).toContain(REPAIR_NO_ADMIN_WORDS);
        expect(store.calls.filter((c) => c.table === 'users' && c.verb === 'update')).toEqual([]);
    });
    it('whatever the reads do', async () => {
        for (const how of ['earliest', 'promote'] as const) {
            seed(false);
            h.fail = how;
            await db.repairDatabase(ORG, { id: 1 });
            expect(admins(), how).toEqual([]);
        }
    });
});
