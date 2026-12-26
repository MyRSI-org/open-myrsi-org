import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakeDb, Row } from './fixtures/placesFakeDb';

// =============================================================================
// The `places` read computes usage only on request, only for a places manager.
// =============================================================================
// What sits at each place is an org-wide scan of stock, requests, armory lines, movements and
// issuances. Only the places panel shows it, and only a caller who could archive needs it. So:
//   - `?usage=1` from a caller holding org:places:manage → rows carry `usage`;
//   - `?usage=1` from anyone else (a Member reaching org:places:view through qm:view) → rows carry
//     NO `usage`, and NOT ONE read touches the stock / request / armory / movement / issuance
//     tables;
//   - no `?usage=1` → the same plain list, for a manager too (the pickers never pay for the scan).
// Driven through the REAL read router (api/query.ts) and the REAL lib/db/places against the row
// store fake (tests/fixtures/placesFakeDb.ts), so the gate and the scan are both the shipped code.

const h = vi.hoisted(() => ({
    db: null as unknown as FakeDb,
    ctx: null as unknown,
    user: null as unknown as { id: number; permissions: string[]; role: string } | null,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakeDb } = await import('./fixtures/placesFakeDb');
    h.db = makeFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', async () => {
    // The places reads are the real ones; the rest of the barrel is what the read router needs.
    const places = await import('../lib/db/places');
    return {
        isClientCaller: async () => false,
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getUserById: async () => h.user,
        resolveActingUser: async (u: any) => u,
        getUserByAuthId: async () => h.user,
        findActiveBan: async () => null,
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        isGovernmentEnabled: async () => false,
        isModuleOn: async () => true,
        getOrgFeatures: async () => ({}),
        listPlaces: places.listPlaces,
        countArchivedPlaces: places.countArchivedPlaces,
    };
});

const query = (await import('../api/query')).default;

const ORG = '11111111-1111-4111-8111-111111111111';
const T = '2026-09-01T00:00:00Z';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const member = (permissions: string[]) => ({ id: 6, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null });

/** Every table the usage scan reads. None of them may be touched by a read that did not earn it. */
const USAGE_TABLES = [
    'v_warehouse_stock_with_qty', 'warehouse_stock', 'warehouse_requests',
    'quartermaster_inventory', 'quartermaster_inventory_movements', 'quartermaster_issuances',
];

function place(id: number, over: Row = {}): Row {
    return {
        id, organization_id: ORG, name: `Place ${id}`, type: 'hangar', parent_id: null, description: null,
        sort_order: id, created_at: T, updated_at: T, platform_location_id: null, archived_at: null, archived_by_id: null,
        ...over,
    };
}

function mockRes() {
    const res: { statusCode: number; body: unknown; headers: Record<string, unknown> } & Record<string, unknown> = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function read(q: Record<string, string>) {
    const res = mockRes();
    await query({ method: 'GET', query: { target: 'state', subset: 'places', ...q }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res as { statusCode: number; body: { places: Array<Record<string, unknown>>; archivedCount: number } };
}
const usageReads = () => h.db.calls.filter(c => USAGE_TABLES.includes(c.table));

beforeEach(() => {
    h.db.reset();
    h.ctx = { ...TENANT };
    h.db.tables.quartermaster_locations = [place(1, { name: 'Hangar 3' }), place(2, { name: 'Pad 9' }), place(3, { name: 'Old Bay', archived_at: T })];
    h.db.tables.v_warehouse_stock_with_qty = [{ id: 11, organization_id: ORG, location_id: 1, quantity_on_hand: 4, quantity_reserved: 0 }];
    h.db.tables.warehouse_stock = [{ id: 11, organization_id: ORG, location_id: 1 }];
    h.db.tables.warehouse_requests = [{ id: 'r1', organization_id: ORG, stock_id: 11, status: 'pending' }];
    h.db.tables.quartermaster_inventory = [{ id: 21, organization_id: ORG, location_id: 2, is_archived: false }];
    h.db.tables.quartermaster_inventory_movements = [{ id: 'm1', organization_id: ORG, inventory_id: 21, delta: 2 }];
    h.db.tables.quartermaster_issuances = [{ id: 31, organization_id: ORG, inventory_id: 21, status: 'active' }];
});

describe('the `places` read — usage only for a manager who asks', () => {
    it('a Member (qm:view) asking ?usage=1 gets rows WITHOUT usage, and no usage table is read', async () => {
        h.user = member(['qm:view']);
        const res = await read({ usage: '1', archived: '1' });
        expect(res.statusCode).toBe(200);
        expect(res.body.places.map(p => p.name)).toEqual(['Hangar 3', 'Pad 9']);
        for (const p of res.body.places) expect(p).not.toHaveProperty('usage');
        expect(usageReads()).toEqual([]);
        expect(new Set(h.db.calls.map(c => c.table))).toEqual(new Set(['quartermaster_locations']));
    });

    it.each([['warehouse:view'], ['org:places:view']])('%s asking ?usage=1 gets no usage either', async (perm) => {
        h.user = member([perm]);
        const res = await read({ usage: '1' });
        expect(res.statusCode).toBe(200);
        for (const p of res.body.places) expect(p).not.toHaveProperty('usage');
        expect(usageReads()).toEqual([]);
    });

    it.each([['qm:manage'], ['warehouse:manage'], ['org:places:manage']])('%s asking ?usage=1 gets each place\'s usage', async (perm) => {
        h.user = member([perm]);
        const res = await read({ usage: '1' });
        expect(res.statusCode).toBe(200);
        const byName = Object.fromEntries(res.body.places.map(p => [p.name, p.usage]));
        expect(byName['Hangar 3']).toEqual({ stockRows: 1, openRequests: 1, qmItems: 0, openIssuances: 0, openKitAsks: 0, openStockAsks: 0 });
        expect(byName['Pad 9']).toEqual({ stockRows: 0, openRequests: 0, qmItems: 1, openIssuances: 1, openKitAsks: 0, openStockAsks: 0 });
        expect(usageReads().length).toBeGreaterThan(0);
    });

    it('a manager who does not ask gets the plain list, and no usage table is read (the pickers\' read)', async () => {
        h.user = member(['qm:manage', 'warehouse:manage']);
        const res = await read({ archived: '1' });
        expect(res.statusCode).toBe(200);
        expect(res.body.places.map(p => p.name)).toEqual(['Hangar 3', 'Pad 9', 'Old Bay']);
        for (const p of res.body.places) expect(p).not.toHaveProperty('usage');
        expect(usageReads()).toEqual([]);
        expect(res.body.archivedCount).toBe(1);
    });

    it('only the exact flag asks: ?usage=true does not', async () => {
        h.user = member(['org:places:manage']);
        const res = await read({ usage: 'true' });
        for (const p of res.body.places) expect(p).not.toHaveProperty('usage');
        expect(usageReads()).toEqual([]);
    });
});
