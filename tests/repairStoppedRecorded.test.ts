// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore, type Call, type DbError } from './fixtures/upliftRowStore';

// =============================================================================
// A Health check Repair that stopped after its re-seed wrote is never silent in the org's audit log. The seed's grants run
// although its roles write was refused (the Member and Client defaults written again, the Admin set given every permission),
// and a refused write's commit is not known; Repair then answers `success: false`, which saves nothing to the recorder. Its
// stop answers carry `attempted`, and admin:db:repair files people.permission_sets.repair_failed. The REAL repairDatabase, the
// REAL seeder and the REAL recordConsoleChange (the dispatcher's next step, api/services.ts) over the row store.
// =============================================================================

const h = vi.hoisted(() => ({
    store: null as unknown as { client: { from: (t: string) => unknown }; tables: Record<string, Record<string, unknown>[]> },
}));
vi.mock('../lib/log.js', () => {
    const take = () => {};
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

const { repairDatabase, REPAIR_SEED_FAILED_WORDS } = await import('../lib/db/system');
const { recordConsoleChange } = await import('../lib/db/auditLog');

const ADMIN = 13;
const MEMBER = 11;
const REQUEST_CREATE = 7;
let n = 0;
let ORG = '';
let store: RowStore;

/**
 * Three roles (the Dispatcher deleted), so Repair re-seeds; the org took request:create away from its Member set. The Admin
 * set holds 1 to 5, member 1 is an Admin.
 */
function seedOrg() {
    n += 1;
    ORG = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    store = makeRowStore({
        permissions: [
            ...[1, 2, 3, 4, 5].map((id) => ({ id, name: id === 1 ? 'admin:access' : `test:perm${id}`, description: 'x', category: 'System' })),
            { id: REQUEST_CREATE, name: 'request:create', description: 'x', category: 'Requests' },
        ],
        roles: [[10, 'Client'], [MEMBER, 'Member'], [ADMIN, 'Admin']].map(([id, name]) => ({ id, name, is_system: true, organization_id: ORG, description: null })),
        role_permissions: [1, 2, 3, 4, 5].map((permission_id) => ({ role_id: ADMIN, permission_id })),
        users: [{ id: 1, role_id: ADMIN, organization_id: ORG, deleted_at: null, departed_at: null, created_at: '2026-01-01T00:00:00Z', name: 'u1' }],
        organization_bans: [], settings: [], org_audit_log: [],
        organizations: [{ id: ORG, name: 'Org', member_count: 1, pricing_tier: 'free', tier_override: false, subscription_status: 'active', stripe_subscription_id: null, over_cap_grace_until: null }],
    });
    h.store = store as unknown as typeof h.store;
}
const connectionLost: DbError = { code: '08006', message: 'connection failure' };
const grantsOf = (roleId: number) => store.tables.role_permissions.filter((rp) => rp.role_id === roleId).map((rp) => rp.permission_id);
const lines = () => store.tables.org_audit_log.map((l) => ({ action: l.action, actor_kind: l.actor_kind, actor_user_id: l.actor_user_id, target_kind: l.target_kind, target_id: l.target_id, detail: l.detail }));
const failedLine = { action: 'people.permission_sets.repair_failed', actor_kind: 'member', actor_user_id: 1, target_kind: null, target_id: null, detail: null };

/** Repair, then what the dispatcher does next for admin:db:repair. */
async function repairAndRecord() {
    const result = await repairDatabase(ORG, { id: 1 });
    await recordConsoleChange(ORG, 1, 'admin:db:repair', { organizationId: ORG, userId: 1 }, result, undefined);
    return result;
}

beforeEach(() => seedOrg());

describe('a Repair that stopped after its re-seed wrote files the failed line', () => {
    it("the seed's roles write refused after its grants landed: the revoked default is back, and one repair_failed line is filed", async () => {
        store.fail = (c: Call): DbError | null => (c.table === 'roles' && c.verb === 'upsert' ? connectionLost : null);
        const result = await repairAndRecord();
        expect(grantsOf(MEMBER)).toContain(REQUEST_CREATE);
        expect(grantsOf(ADMIN)).toContain(REQUEST_CREATE);
        expect(result).toEqual({ success: false, message: REPAIR_SEED_FAILED_WORDS, stepsFailed: true, attempted: true });
        expect(lines()).toEqual([failedLine]);
    });

    it("the seed's grants write refused, its commit not known: one repair_failed line", async () => {
        let upserts = 0;
        store.fail = (c: Call): DbError | null => (c.table === 'role_permissions' && c.verb === 'upsert' && ++upserts === 1 ? connectionLost : null);
        const result = await repairAndRecord();
        expect(upserts).toBe(1);
        expect(result).toMatchObject({ success: false, attempted: true });
        expect(lines()).toEqual([failedLine]);
    });

    it('the seed threw after its first wave wrote (its roles read refused): one repair_failed line', async () => {
        // The first two reads of the roles are Repair's own placement of its actor (is it on the Admin role? With fewer than
        // four system roles getSystemRoles reads twice); the seed's is the third.
        let reads = 0;
        store.fail = (c: Call): DbError | null => (c.table === 'roles' && c.verb === 'select' && !c.head && ++reads === 3 ? connectionLost : null);
        const result = await repairAndRecord();
        expect(reads).toBe(3);
        // The first wave's defaults went in before the throw.
        expect((store.tables.ranks ?? []).length).toBeGreaterThan(0);
        expect(result).toMatchObject({ success: false, attempted: true });
        expect(lines()).toEqual([failedLine]);
    });

    it('a re-seed that lands: the repaired line alone, never the failed one', async () => {
        const result = await repairAndRecord();
        expect(result.success).toBe(true);
        expect(lines()).toEqual([{ ...failedLine, action: 'people.permission_sets.repaired' }]);
    });
});

describe('the recorder: an attempted refusal files only an entry that names a failed line', () => {
    it('a refusal that is not attempted files nothing', async () => {
        await recordConsoleChange(ORG, 1, 'admin:db:repair', {}, { success: false, message: REPAIR_SEED_FAILED_WORDS, stepsFailed: true });
        await recordConsoleChange(ORG, 1, 'admin:db:repair', {}, { success: false, attempted: 'yes' });
        expect(lines()).toEqual([]);
    });

    it('an attempted refusal of an entry with no failed line files nothing (the list stays closed)', async () => {
        await recordConsoleChange(ORG, 1, 'admin:delete_unit', { unitId: 4 }, { success: false, attempted: true });
        await recordConsoleChange(ORG, 1, 'admin:not_listed', {}, { success: false, attempted: true });
        expect(lines()).toEqual([]);
    });

    it('an attempted refusal still needs the org and a member signer', async () => {
        await recordConsoleChange(undefined, 1, 'admin:db:repair', {}, { success: false, attempted: true });
        await recordConsoleChange(ORG, undefined, 'admin:db:repair', {}, { success: false, attempted: true });
        expect(lines()).toEqual([]);
    });
});
