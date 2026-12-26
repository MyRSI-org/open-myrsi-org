import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, rowsWhere, type Row } from './fixtures/govClockDb';

// =============================================================================
// The console's Government page, its server half, driven through the REAL dispatcher (api/services.ts ->
// api/actions/government.ts -> lib/db/government/structure.ts) over a row-store fake (tests/fixtures/govClockDb.ts).
//   - the reorder stale-list guard: gov:reorder_branches and gov:reorder_positions take the order the client LOADED
//     (`baseIds`) and refuse 409 STALE_LIST in words, writing nothing, when the live siblings moved, or the new order is
//     not exactly that set (partial, archived, repeated); a foreign id stays a cross-org denial;
//   - the office form sends no permissions_granted: gov:create_position writes '{}' without it, gov:update_position leaves
//     the stored list as it is;
//   - gov:upsert_config writes only the fields it is sent and the section set `tabs` (null: all six; an unknown or
//     empty set refused in words).
//   - the government bundle carries `tabs`, so the stored set hides the sections it leaves out.
// =============================================================================

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER = 'bbbbbbbb-0000-4000-8000-000000000002';
const CLIENT_ROLE = 99;
const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/govClockDb').GovDb,
    user: null as Record<string, unknown> | null,
    ctx: null as Record<string, unknown> | null,
    audits: [] as Array<Record<string, unknown>>,
    users: {} as Record<number, Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (t: string) => h.db.client.from(t),
        rpc: async () => ({ data: null, error: { code: 'XX000', message: 'not modelled' } }),
        auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no session' } }) },
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/auth')>()),
    verifyToken: () => ({ userId: h.user?.id }),
    tokenIssuedAt: () => new Date(Date.now()),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined, sendPushToPermission: async () => undefined, sendPushToRoles: async () => undefined }));
vi.mock('../lib/db/notifications', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/notifications')>()),
    notify: async () => ({ recipientIds: [], notificationIds: [] }),
    resolveNotifications: async () => 0,
    createNotification: async () => null,
}));
vi.mock('../lib/db/users', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    getUserById: async (id: number) => h.users[id] ?? null,
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: async () => undefined,
    isModuleOn: async () => true,
    getSystemRoles: async () => ({ client: { id: CLIENT_ROLE, name: 'Client' } }),
    isClientCaller: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
}));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db')>()),
    resolveActingUser: async (u: unknown) => u,
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    isGovernmentEnabled: async () => true,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    isClientCaller: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
}));

const services = (await import('../api/services')).default;
const { perUserActionLimiter } = await import('../api/services');
const { cache } = await import('../lib/cache');
const {
    GOV_REORDER_STALE_WORDS, GOVERNMENT_TABS_WORDS, GOVERNMENT_NAME_MAX, GOVERNMENT_NAME_WORDS, GOVERNMENT_DESCRIPTION_MAX,
    GOVERNMENT_DESCRIPTION_WORDS, GOVERNMENT_TYPE_WORDS,
} = await import('../lib/db/government/structure');
const { toGovernmentConfig } = await import('../lib/db/government/internal');

const ADMIN_PERMS = ['gov:view', 'gov:participate', 'gov:manage', 'gov:admin', 'gov:electoral_officer'];
const USERS: Record<number, Row> = {
    102: { id: 102, name: 'Government admin', organizationId: ORG, roleId: 2, permissions: ADMIN_PERMS },
};

const branch = (id: number, sort: number, over: Row = {}): Row => ({
    id, organization_id: ORG, name: `Branch ${id}`, branch_type: 'Custom', description: null, icon: null, sort_order: sort, archived_at: null, created_at: '2026-01-01T00:00:00Z', ...over,
});
const office = (id: number, branchId: number | null, sort: number, over: Row = {}): Row => ({
    id, organization_id: ORG, branch_id: branchId, name: `Office ${id}`, description: null, icon: null, fill_method: 'Appointed', max_holders: 1,
    term_length_days: null, sort_order: sort, archived_at: null, permissions_granted: [], can_propose_legislation: false,
    can_vote_legislation: false, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, created_at: '2026-01-01T00:00:00Z', ...over,
});

function mockRes() {
    const res: Record<string, unknown> & { statusCode: number; body: Record<string, unknown> | undefined } = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: Record<string, unknown>) => { res.body = b; return res; };
    res.setHeader = () => res;
    res.getHeader = () => undefined;
    return res;
}
async function as(userId: number, action: string, payload: Record<string, unknown> = {}) {
    const u = USERS[userId];
    h.user = { ...u, auth_user_id: `auth-${userId}`, role: 'Admin', tokensValidFrom: null };
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'portal-owner', slug: 'org' };
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res;
}
const ok = (res: ReturnType<typeof mockRes>) => expect(res.statusCode, String(res.body?.message)).toBe(200);
const stale = (res: ReturnType<typeof mockRes>) => {
    expect(res.statusCode, String(res.body?.message)).toBe(409);
    expect(res.body?.code).toBe('STALE_LIST');
    expect(res.body?.message).toBe(GOV_REORDER_STALE_WORDS);
};
const order = (table: string, where: Row = {}) => rowsWhere(h.db, table, where)
    .filter((r) => r.organization_id === ORG && r.archived_at == null)
    .sort((a, b) => Number(a.sort_order) - Number(b.sort_order) || Number(a.id) - Number(b.id))
    .map((r) => r.id);

beforeEach(() => {
    h.db = makeGovDb({
        government_branches: [
            branch(1, 10), branch(2, 20), branch(3, 30),
            branch(4, 25, { archived_at: '2026-02-01T00:00:00Z' }),        // abolished: not a sibling
            branch(8, 5, { organization_id: OTHER }),                     // another org's
        ],
        government_positions: [
            office(11, 1, 10), office(12, 1, 20), office(13, 1, 30),
            office(14, 1, 15, { archived_at: '2026-02-01T00:00:00Z' }),    // abolished, in branch 1
            office(21, 2, 10),
            office(31, null, 10), office(32, null, 20),                    // the offices in no branch: one sibling set
            office(41, null, 5, { organization_id: OTHER }),
        ],
        government_position_holders: [],
        government_configs: [],
        users: [{ id: 102, organization_id: ORG, role_id: 2, deleted_at: null, name: 'Government admin' }],
        organization_bans: [],
    });
    h.users = Object.fromEntries(Object.entries(USERS).map(([k, u]) => [k, { ...u }]));
    h.audits = [];
    cache.clear();
    perUserActionLimiter._reset();
});

describe('gov:reorder_branches: the stale-list guard', () => {
    it('the happy path: the live order is the base, the new order is that set, written in steps of ten', async () => {
        ok(await as(102, 'gov:reorder_branches', { orderedIds: [3, 1, 2], baseIds: [1, 2, 3] }));
        expect(order('government_branches')).toEqual([3, 1, 2]);
        expect(rowsWhere(h.db, 'government_branches', { id: 3 })[0].sort_order).toBe(10);
        expect(rowsWhere(h.db, 'government_branches', { id: 4 })[0].sort_order).toBe(25);
    });

    it('a stale base (the live order moved since the client loaded it) is 409 STALE_LIST in words, nothing written', async () => {
        stale(await as(102, 'gov:reorder_branches', { orderedIds: [3, 1, 2], baseIds: [2, 1, 3] }));
        expect(h.db.writes('government_branches')).toEqual([]);
    });

    it('a base that misses a live sibling (one added in between) is stale', async () => {
        stale(await as(102, 'gov:reorder_branches', { orderedIds: [2, 1], baseIds: [1, 2] }));
        expect(h.db.writes()).toEqual([]);
    });

    it('a partial new order is refused, nothing written', async () => {
        stale(await as(102, 'gov:reorder_branches', { orderedIds: [2, 1], baseIds: [1, 2, 3] }));
        expect(h.db.writes()).toEqual([]);
    });

    it('an abolished branch is refused, in the new order or in the base', async () => {
        stale(await as(102, 'gov:reorder_branches', { orderedIds: [4, 1, 2, 3], baseIds: [1, 2, 3] }));
        stale(await as(102, 'gov:reorder_branches', { orderedIds: [4, 1, 2, 3], baseIds: [1, 2, 4, 3] }));
        expect(h.db.writes()).toEqual([]);
    });

    it('a foreign id is the one 404 (audited), nothing written', async () => {
        const res = await as(102, 'gov:reorder_branches', { orderedIds: [8, 1, 2, 3], baseIds: [1, 2, 3] });
        expect(res.statusCode).toBe(404);
        expect(res.body?.code).not.toBe('STALE_LIST');
        expect(h.audits.filter((a) => a.event === 'authz.not_found.denied')).toHaveLength(1);
        expect(h.db.writes()).toEqual([]);
    });

    it('a repeated id and a missing base are refused, nothing written', async () => {
        const repeated = await as(102, 'gov:reorder_branches', { orderedIds: [1, 1, 2], baseIds: [1, 2, 3] });
        expect(repeated.statusCode).not.toBe(200);
        stale(await as(102, 'gov:reorder_branches', { orderedIds: [3, 1, 2] }));
        stale(await as(102, 'gov:reorder_branches', { orderedIds: [3, 1, 2], baseIds: [1, 2, 2] }));
        expect(h.db.writes()).toEqual([]);
    });
});

describe('gov:reorder_positions: the stale-list guard, per sibling set', () => {
    it('the happy path inside a branch (an abolished office in it is not a sibling)', async () => {
        ok(await as(102, 'gov:reorder_positions', { branchId: 1, orderedIds: [13, 11, 12], baseIds: [11, 12, 13] }));
        expect(order('government_positions', { branch_id: 1 })).toEqual([13, 11, 12]);
        expect(rowsWhere(h.db, 'government_positions', { id: 14 })[0].sort_order).toBe(15);
    });

    it('the offices in no branch are one sibling set', async () => {
        ok(await as(102, 'gov:reorder_positions', { branchId: null, orderedIds: [32, 31], baseIds: [31, 32] }));
        expect(order('government_positions', { branch_id: null })).toEqual([32, 31]);
        stale(await as(102, 'gov:reorder_positions', { branchId: null, orderedIds: [31, 32], baseIds: [31, 32] }));
    });

    it('a stale base, a partial order and an abolished office are each refused, nothing written', async () => {
        stale(await as(102, 'gov:reorder_positions', { branchId: 1, orderedIds: [13, 11, 12], baseIds: [12, 11, 13] }));
        stale(await as(102, 'gov:reorder_positions', { branchId: 1, orderedIds: [12, 11], baseIds: [11, 12, 13] }));
        stale(await as(102, 'gov:reorder_positions', { branchId: 1, orderedIds: [14, 11, 12, 13], baseIds: [11, 12, 13] }));
        expect(h.db.writes()).toEqual([]);
    });

    it('a foreign office or another branch\'s office is a denial, nothing written', async () => {
        for (const res of [
            await as(102, 'gov:reorder_positions', { branchId: null, orderedIds: [41, 31, 32], baseIds: [31, 32] }),
            await as(102, 'gov:reorder_positions', { branchId: 1, orderedIds: [21, 11, 12, 13], baseIds: [11, 12, 13] }),
        ]) {
            // The ONE 404 (tests/govStructureOneGone.test.ts).
            expect(res.statusCode).toBe(404);
            expect(res.body?.code).not.toBe('STALE_LIST');
        }
        expect(h.audits.filter((a) => a.event === 'authz.not_found.denied')).toHaveLength(2);
        expect(h.audits.filter((a) => a.event === 'authz.cross_org.denied')).toHaveLength(0);
        expect(h.db.writes()).toEqual([]);
    });
});

describe('a read that failed is a failure, never a cross-org record', () => {
    it('the offices read failing answers an error with no denial audited, nothing written', async () => {
        h.db.fail = (c) => (c.table === 'government_positions' && c.verb === 'select' ? { code: 'XX000', message: 'boom' } : null);
        const res = await as(102, 'gov:reorder_positions', { branchId: 1, orderedIds: [13, 11, 12], baseIds: [11, 12, 13] });
        expect(res.statusCode).not.toBe(200);
        expect(h.audits.some((a) => a.event === 'authz.cross_org.denied')).toBe(false);
        expect(h.db.writes()).toEqual([]);
    });

    it('the branch read failing answers an error with no denial audited, nothing written', async () => {
        h.db.fail = (c) => (c.table === 'government_branches' && c.verb === 'select' ? { code: 'XX000', message: 'boom' } : null);
        const res = await as(102, 'gov:reorder_positions', { branchId: 1, orderedIds: [13, 11, 12], baseIds: [11, 12, 13] });
        expect(res.statusCode).not.toBe(200);
        expect(h.audits.some((a) => a.event === 'authz.cross_org.denied')).toBe(false);
        expect(h.db.writes()).toEqual([]);
    });
});

describe('a new branch or office named no place goes last in its own set', () => {
    it('an office lands after the last LIVE office of the branch it goes into (not the one the form opened on)', async () => {
        ok(await as(102, 'gov:create_position', { positionData: { name: 'Steward', branchId: 1 } }));
        expect(rowsWhere(h.db, 'government_positions', { name: 'Steward' })[0].sort_order).toBe(40);
        ok(await as(102, 'gov:create_position', { positionData: { name: 'Envoy', branchId: 2 } }));
        expect(rowsWhere(h.db, 'government_positions', { name: 'Envoy' })[0].sort_order).toBe(20);
        ok(await as(102, 'gov:create_position', { positionData: { name: 'Scribe', branchId: null } }));
        expect(rowsWhere(h.db, 'government_positions', { name: 'Scribe' })[0].sort_order).toBe(30);
        expect(order('government_positions', { branch_id: 1 })).toEqual([11, 12, 13, rowsWhere(h.db, 'government_positions', { name: 'Steward' })[0].id]);
    });

    it('a branch lands after the last live branch of this org; a place the caller names is kept', async () => {
        ok(await as(102, 'gov:create_branch', { branchData: { name: 'Judiciary', branchType: 'Judicial' } }));
        expect(rowsWhere(h.db, 'government_branches', { name: 'Judiciary' })[0].sort_order).toBe(40);
        ok(await as(102, 'gov:create_branch', { branchData: { name: 'First', sortOrder: 1 } }));
        expect(rowsWhere(h.db, 'government_branches', { name: 'First' })[0].sort_order).toBe(1);
    });

    it('the place read failing writes nothing (a new row is never placed on a guess)', async () => {
        h.db.fail = (c) => (c.table === 'government_positions' && c.verb === 'select' && (c.columns ?? '').includes('sort_order') ? { code: 'XX000', message: 'boom' } : null);
        const res = await as(102, 'gov:create_position', { positionData: { name: 'Steward', branchId: 1 } });
        expect(res.statusCode).not.toBe(200);
        expect(h.db.writes('government_positions')).toEqual([]);
    });
});

describe('the office form sends no permissions_granted', () => {
    it('gov:create_position without the key writes an empty list', async () => {
        ok(await as(102, 'gov:create_position', { positionData: { name: 'Clerk', branchId: 1, fillMethod: 'Appointed', maxHolders: 1, canIssueOrders: true } }));
        const made = rowsWhere(h.db, 'government_positions', { name: 'Clerk' })[0];
        expect(made.permissions_granted).toEqual([]);
        expect(made.can_issue_orders).toBe(true);
    });

    it('gov:update_position without the key leaves the stored list as it is (the write names no permissions_granted)', async () => {
        rowsWhere(h.db, 'government_positions', { id: 11 })[0].permissions_granted = ['qm:manage'];
        ok(await as(102, 'gov:update_position', { positionId: 11, updates: { name: 'Quartermaster-General', canVoteLegislation: true } }));
        const row = rowsWhere(h.db, 'government_positions', { id: 11 })[0];
        expect(row.permissions_granted).toEqual(['qm:manage']);
        expect(row.name).toBe('Quartermaster-General');
        const patches = h.db.writes('government_positions').filter((c) => c.verb === 'update').map((c) => c.patch as Row);
        expect(patches.length).toBeGreaterThan(0);
        for (const p of patches) expect(Object.keys(p)).not.toContain('permissions_granted');
    });
});

describe('gov:upsert_config writes only what it is sent', () => {
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'We the crew.' }] }] };

    it('a name save never touches the constitution (it used to write it back as empty)', async () => {
        h.db.tables.government_configs = [{ id: 'g1', organization_id: ORG, government_type: 'council_elected', name: 'Republic', description: 'Old', constitution_content: doc, tabs: null, created_at: 'x', updated_at: 'x' }];
        ok(await as(102, 'gov:upsert_config', { config: { name: 'The Republic' } }));
        const row = h.db.tables.government_configs[0];
        expect(row.name).toBe('The Republic');
        expect(row.constitution_content).toEqual(doc);
        expect(row.description).toBe('Old');
        expect(row.government_type).toBe('council_elected');
        const patch = h.db.writes('government_configs').find((c) => c.verb === 'update')?.patch as Row;
        expect(Object.keys(patch).sort()).toEqual(['name', 'updated_at']);
    });

    it('the section set: a subset in the module\'s order, all six as null, an unknown or empty set refused in words', async () => {
        h.db.tables.government_configs = [{ id: 'g1', organization_id: ORG, government_type: 'custom', name: 'Gov', description: null, constitution_content: null, tabs: null, created_at: 'x', updated_at: 'x' }];
        ok(await as(102, 'gov:upsert_config', { config: { tabs: ['orders', 'overview', 'elections'] } }));
        expect(h.db.tables.government_configs[0].tabs).toEqual(['overview', 'elections', 'orders']);
        ok(await as(102, 'gov:upsert_config', { config: { tabs: ['overview', 'elections', 'legislation', 'motions', 'orders', 'constitution'] } }));
        expect(h.db.tables.government_configs[0].tabs).toBeNull();
        // The Overview is always shown: a set without it gains it (the console's switches draw it always on).
        ok(await as(102, 'gov:upsert_config', { config: { tabs: ['constitution'] } }));
        expect(h.db.tables.government_configs[0].tabs).toEqual(['overview', 'constitution']);
        ok(await as(102, 'gov:upsert_config', { config: { tabs: null } }));
        for (const bad of [[], ['overview', 'justice'], 'overview', [1]]) {
            const res = await as(102, 'gov:upsert_config', { config: { tabs: bad } });
            expect(res.statusCode, JSON.stringify(bad)).toBe(400);
            expect(res.body?.code).toBe('BAD_TABS');
            expect(res.body?.message).toBe(GOVERNMENT_TABS_WORDS);
        }
        expect(h.db.tables.government_configs[0].tabs).toBeNull();
    });

    it('no government yet: one is created with the defaults for what was not sent, in this org', async () => {
        ok(await as(102, 'gov:upsert_config', { config: { governmentType: 'custom', name: 'Government' } }));
        const rows = h.db.tables.government_configs;
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ organization_id: ORG, government_type: 'custom', name: 'Government' });
    });

    it('the name, the description and the type are held to the form\'s bounds, refused in words with nothing written', async () => {
        const stored = { id: 'g1', organization_id: ORG, government_type: 'feudal_court', name: 'Republic', description: 'Old', constitution_content: null, tabs: null, created_at: 'x', updated_at: 'x' };
        h.db.tables.government_configs = [{ ...stored }];
        const refused = async (config: Record<string, unknown>, code: string, words: string) => {
            const before = h.db.writes('government_configs').length;
            const res = await as(102, 'gov:upsert_config', { config });
            expect(res.statusCode, JSON.stringify(config).slice(0, 80)).toBe(400);
            expect(res.body?.code).toBe(code);
            expect(res.body?.message).toBe(words);
            expect(h.db.writes('government_configs').length).toBe(before);
        };
        await refused({ name: 'x'.repeat(GOVERNMENT_NAME_MAX + 1) }, 'NAME_TOO_LONG', GOVERNMENT_NAME_WORDS);
        await refused({ name: 'x'.repeat(50_000) }, 'NAME_TOO_LONG', GOVERNMENT_NAME_WORDS);
        await refused({ description: 'y'.repeat(GOVERNMENT_DESCRIPTION_MAX + 1) }, 'DESCRIPTION_TOO_LONG', GOVERNMENT_DESCRIPTION_WORDS);
        await refused({ governmentType: '<script>' }, 'BAD_GOVERNMENT_TYPE', GOVERNMENT_TYPE_WORDS);
        await refused({ governmentType: ['custom'] }, 'BAD_GOVERNMENT_TYPE', GOVERNMENT_TYPE_WORDS);
        // A refused field takes the whole save with it: the name beside a bad type is not written either.
        await refused({ name: 'Fine', governmentType: 'not_a_type' }, 'BAD_GOVERNMENT_TYPE', GOVERNMENT_TYPE_WORDS);
        expect(h.db.tables.government_configs[0]).toMatchObject({ name: 'Republic', description: 'Old', government_type: 'feudal_court' });

        // At the bounds, a known word (the founding list's or a v15 one), and the government's own older type all save.
        ok(await as(102, 'gov:upsert_config', { config: { name: `  ${'n'.repeat(GOVERNMENT_NAME_MAX)}  `, description: 'd'.repeat(GOVERNMENT_DESCRIPTION_MAX) } }));
        expect(h.db.tables.government_configs[0].name).toBe('n'.repeat(GOVERNMENT_NAME_MAX));
        ok(await as(102, 'gov:upsert_config', { config: { governmentType: 'feudal_court', name: 'Court' } }));
        expect(h.db.tables.government_configs[0]).toMatchObject({ name: 'Court', government_type: 'feudal_court' });
        ok(await as(102, 'gov:upsert_config', { config: { governmentType: 'pirate_code' } }));
        ok(await as(102, 'gov:upsert_config', { config: { governmentType: 'two_chamber' } }));
        expect(h.db.tables.government_configs[0].government_type).toBe('two_chamber');
        // Once it moved on, the old word is no longer this government's own: it is refused like any unknown one.
        await refused({ governmentType: 'feudal_court' }, 'BAD_GOVERNMENT_TYPE', GOVERNMENT_TYPE_WORDS);
        // No government yet: an unknown type has no stored one to match.
        h.db.tables.government_configs = [];
        await refused({ governmentType: 'feudal_court', name: 'New' }, 'BAD_GOVERNMENT_TYPE', GOVERNMENT_TYPE_WORDS);
        expect(h.db.tables.government_configs).toHaveLength(0);
    });

    it('the bundle\'s mapper carries the section set (null is all six)', () => {
        const base = { id: 'g1', organization_id: ORG, government_type: 'custom', name: 'Gov', created_at: 'x', updated_at: 'x' };
        expect(toGovernmentConfig({ ...base, tabs: ['overview', 'orders'] } as never).tabs).toEqual(['overview', 'orders']);
        expect(toGovernmentConfig({ ...base } as never).tabs).toBeNull();
    });
});
