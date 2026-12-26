import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { capturedRealtimeSignals, resetRealtimeCapture } from './helpers/realtimeCapture';

// =============================================================================
// A lock stops changes, not looking. The plain reads named in LOCK_EXEMPT_ACTIONS (api/services.ts) pass the plan lock and the
// maintenance pause (tests/orgEnforcementGate.test.ts and tests/maintenancePauseGate.test.ts drive the real dispatcher). This
// file runs each REAL handler over a database that answers every read and records every write, and finds no write, no rpc, no
// signal and no push: an action added to the list must stay a read.
// =============================================================================

const ORG = '00000000-0000-4000-8000-0000000000aa';
const OP = '11111111-1111-4111-8111-111111111111';

const h = vi.hoisted(() => ({ writes: [] as string[], reads: 0, pushes: 0, rpcAnswers: {} as Record<string, unknown> }));

vi.mock('../lib/supabaseServer.js', () => {
    const rowOf = (table: string): Record<string, unknown> => {
        const now = new Date().toISOString();
        if (table === 'operations') return { id: '11111111-1111-4111-8111-111111111111', organization_id: '00000000-0000-4000-8000-0000000000aa', is_joint: false, status: 'Concluded', type: 'Other', owner_id: 5, clearance_level: 0, is_special: false, name: 'Op', settled_at: null, created_at: now };
        if (table === 'operation_alerts') return { id: 'alert-1', operation_id: '11111111-1111-4111-8111-111111111111', message: 'Hold', sender_name: 'Command', created_at: now };
        if (table === 'units') return { id: 3, organization_id: '00000000-0000-4000-8000-0000000000aa', is_restricted: false, name: 'Unit' };
        if (table === 'users') return { id: 5, organization_id: '00000000-0000-4000-8000-0000000000aa', role_id: 2, name: 'Member', unit_id: 3 };
        // One crew member, the member the users read answers (a settlement preview reads its crew by them).
        if (table === 'operation_participants') return { user_id: 5, joined_at: now, payout_share_percent: null, rsvp_status: 'going', payout_paid_at: null };
        // An active treasury account to pay from.
        if (table === 'treasury_accounts') return { id: 1, organization_id: '00000000-0000-4000-8000-0000000000aa', name: 'Main', balance_cached: 0, is_active: true };
        // The org runs Finances and Operations, so a read behind the module check reaches its own reads.
        if (table === 'organizations') return { id: '00000000-0000-4000-8000-0000000000aa', features: { finances: { enabled: true }, operations: { enabled: true } }, created_at: now };
        // A member's own live listing, as the listing read asks for it.
        if (table === 'marketplace_listings') return { id: '33333333-3333-4333-8333-333333333333', organization_id: '00000000-0000-4000-8000-0000000000aa', seller_id: 5, by_org: false, kind: 'item', listing_type: 'sell', category_id: null, title: 'Item', description: null, quantity: 2, quantity_claimed: 0, price_uec: 10, price_type: 'fixed', platform_location_id: null, location: null, tags: [], visibility: 'internal', status: 'active', expires_at: null, warehouse_stock_id: null, qm_inventory_id: null, blueprint_id: null, lead_time_days: null, build_capacity: null, buyer_supplies_note: null, review_hidden_at: null, moderation_closed_at: null, created_at: now };
        return { id: 1, organization_id: '00000000-0000-4000-8000-0000000000aa', name: 'Item', item_name: 'Item', created_at: now };
    };
    // The org's four system roles, so the Client check places its Client (id 4) and the member (role 2) is not one.
    // An operation carries no limiting marker, so a reader cleared for it reaches its rows.
    const rowsOf = (table: string): Array<Record<string, unknown>> => (table === 'roles'
        ? [['Admin', 1], ['Member', 2], ['Dispatcher', 3], ['Client', 4]].map(([name, id]) => ({ id, name, is_system: true, organization_id: '00000000-0000-4000-8000-0000000000aa' }))
        : table === 'operation_limiting_markers' || table === 'org_alliances' ? [] : [rowOf(table)]);
    const from = (table: string) => {
        const q: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'neq', 'in', 'is', 'not', 'or', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'order', 'limit', 'range', 'contains', 'overlaps', 'filter', 'match']) q[m] = () => q;
        for (const m of ['insert', 'upsert', 'update', 'delete']) q[m] = () => { h.writes.push(`${table}:${m}`); return q; };
        const answer = (many: boolean) => { h.reads++; const rows = rowsOf(table); return { data: many ? rows : rows[0] ?? null, error: null, count: rows.length }; };
        q.single = async () => answer(false);
        q.maybeSingle = async () => answer(false);
        q.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(answer(true)).then(ok, bad);
        return q;
    };
    return {
        supabase: { from, rpc: async (fn: string) => { h.writes.push(`rpc:${fn}`); return { data: h.rpcAnswers[fn] ?? null, error: null }; } },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/push.js', () => ({
    sendPushToUsers: async () => { h.pushes++; },
    sendPushToAll: async () => { h.pushes++; },
    sendPushToStaff: async () => { h.pushes++; },
    sendPushToCommand: async () => { h.pushes++; },
}));

const { LOCK_EXEMPT_ACTIONS, LOGISTICS_AND_TREASURY_READS, isLockExemptAction } = await import('../api/services');
const { financesActions } = await import('../api/actions/finances');
const { quartermasterActions: qmActions } = await import('../api/actions/quartermaster');
const { warehouseActions: warehouseActionsMap } = await import('../api/actions/warehouse');
const { blueprintActions: blueprintActionsMap } = await import('../api/actions/blueprints');
const { adminActions } = await import('../api/actions/admin');
const { marketplaceActions } = await import('../api/actions/marketplace');
const { hrActions } = await import('../api/actions/hr');
const { banActions } = await import('../api/actions/bans');
const { systemActions } = await import('../api/actions/system');
const { operationActions } = await import('../api/actions/operations');
const { userActions } = await import('../api/actions/user');

const R9_READS = ['operation:get_details', 'operation:get_alert', 'operation:get_participant_ships', 'operation:get_awards', 'unit:get_feed'];
const handlers = { ...operationActions, ...userActions } as unknown as Record<string, (p: Record<string, unknown>) => Promise<unknown>>;
const member = {
    id: 5, organizationId: ORG, roleId: 2, name: 'Member',
    permissions: ['operations:view', 'operations:manage', 'admin:award:commendation', 'user:view:roster', 'units:view_all'],
    clearanceLevel: { id: 5, level: 5, name: 'L5' }, limitingMarkers: [],
};
const payloadFor = () => ({ operationId: OP, alertId: 'alert-1', unitId: 3, userIds: [5], userId: 5, organizationId: ORG, user: member });

beforeEach(() => {
    h.writes = [];
    h.reads = 0;
    h.pushes = 0;
    h.rpcAnswers = {};
    resetRealtimeCapture();
});

describe('Each read the lock and the pause let through writes nothing', () => {
    it('every one is on the list the lock and the pause share', () => {
        for (const action of R9_READS) expect(LOCK_EXEMPT_ACTIONS, action).toContain(action);
    });

    it.each(R9_READS)('%s: reads, and writes, calls, signals and pushes nothing', async (action) => {
        const handler = handlers[action];
        expect(typeof handler).toBe('function');
        await handler(payloadFor()).catch(() => undefined);
        expect(h.reads, `${action} read nothing, so this proves nothing`).toBeGreaterThan(0);
        expect(h.writes).toEqual([]);
        expect(capturedRealtimeSignals()).toEqual([]);
        expect(h.pushes).toBe(0);
    });
});

describe('The Finances, Logistics and Warehouse reads pass the lock and the pause and write nothing', () => {
    const all = { ...financesActions, ...qmActions, ...warehouseActionsMap, ...blueprintActionsMap } as unknown as Record<string, (p: Record<string, unknown>) => Promise<unknown>>;
    const reader = {
        ...member,
        // operations:view: a settlement preview is read only by a treasurer who may see the operation.
        permissions: ['finance:view', 'finance:manage', 'operations:view', 'qm:view', 'qm:manage', 'warehouse:view', 'warehouse:manage', 'warehouse:admin', 'blueprint:view', 'blueprint:craft', 'blueprint:manage', 'fleet:view'],
    };
    const logisticsPayload = () => ({
        ...payloadFor(), user: reader, entryId: 'e1', accountId: 1, blueprintId: 1, requestId: 1, requestIds: ['22222222-2222-4222-8222-222222222222'],
        query: 'iron', items: [{ name: 'Iron', category: 'ore' }], catalogId: 1, stockId: 1,
    });
    // The overviews count through one STABLE function each (a read the database itself refuses to write in); any other rpc
    // fails the run below.
    const STABLE_READ_RPCS: Record<string, string> = {
        finance_overview_stats: 'schema.sql',
        qm_overview_stats: 'schema.sql',
        warehouse_overview_stats: 'schema.sql',
    };

    it('the overviews\' three counting functions are each declared STABLE where they are last defined', () => {
        for (const [fn, file] of Object.entries(STABLE_READ_RPCS)) {
            const sql = readFileSync(resolve(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
            const at = sql.lastIndexOf(`CREATE FUNCTION ${fn}(`);
            expect(at, fn).toBeGreaterThan(-1);
            const head = sql.slice(at, sql.indexOf('AS $', at));
            expect(head, fn).toMatch(/\bSTABLE\b/);
        }
    });

    it('each is on the list the lock and the pause share, and passes the lock by name', () => {
        for (const action of LOGISTICS_AND_TREASURY_READS) {
            expect(LOCK_EXEMPT_ACTIONS, action).toContain(action);
            expect(isLockExemptAction(action), action).toBe(true);
        }
        // Their writes stay held.
        for (const write of ['finance:submit_deposit', 'finance:settle_operation', 'qm:issue_direct', 'warehouse:adjust_stock', 'warehouse:import_catalog', 'blueprint:register']) {
            expect(isLockExemptAction(write), write).toBe(false);
        }
    });

    it.each([...LOGISTICS_AND_TREASURY_READS])('%s: reads, and writes, calls, signals and pushes nothing', async (action) => {
        const handler = all[action];
        expect(typeof handler, action).toBe('function');
        // Round 2: the handler FINISHED, so its real reads ran (a throw at a module, Client or payload check proved nothing).
        let threw: unknown = null;
        await handler(logisticsPayload()).catch((e: unknown) => { threw = e; });
        expect(threw instanceof Error ? threw.message : threw, `${action} stopped before its reads`).toBeNull();
        expect(h.reads, `${action} read nothing, so this proves nothing`).toBeGreaterThan(0);
        expect(h.writes.filter((w) => !(w.startsWith('rpc:') && w.slice(4) in STABLE_READ_RPCS))).toEqual([]);
        expect(capturedRealtimeSignals()).toEqual([]);
        expect(h.pushes).toBe(0);
    });
});

describe('16.0.7: the reads the Marketplace, the membership card, Bans and Feeds and keys open on pass the lock and the pause', () => {
    const all = { ...marketplaceActions, ...hrActions, ...banActions, ...systemActions } as unknown as Record<string, (p: Record<string, unknown>) => Promise<unknown>>;
    const LISTING = '33333333-3333-4333-8333-333333333333';
    const SCREEN_READS = [
        'marketplace:shelf', 'marketplace:listing', 'marketplace:my_listings', 'marketplace:trader_record', 'marketplace:get_categories',
        'hr:my_application', 'ban:list', 'api:list_keys',
    ];
    // Reads the database itself refuses to write in, each STABLE where it is last defined.
    const STABLE_READ_RPCS: Record<string, string> = {
        marketplace_shelf_page: 'schema.sql',
        marketplace_shelf_counts: 'schema.sql',
        marketplace_trader_record: 'schema.sql',
    };

    it('the shelf\'s and the trading record\'s functions are each declared STABLE where they are last defined', () => {
        for (const [fn, file] of Object.entries(STABLE_READ_RPCS)) {
            const sql = readFileSync(resolve(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
            const at = sql.lastIndexOf(`CREATE FUNCTION ${fn}(`);
            expect(at, fn).toBeGreaterThan(-1);
            expect(sql.slice(at, sql.indexOf('AS $', at)), fn).toMatch(/\bSTABLE\b/);
        }
    });

    it('each passes by name; their writes stay held', () => {
        for (const action of SCREEN_READS) expect(isLockExemptAction(action), action).toBe(true);
        for (const write of ['marketplace:create_listing', 'marketplace:report_listing', 'hr:apply', 'ban:place', 'ban:lift', 'api:create_key', 'api:delete_key']) {
            expect(isLockExemptAction(write), write).toBe(false);
        }
    });

    it.each(SCREEN_READS)('%s: reads, and writes, calls, signals and pushes nothing', async (action) => {
        h.rpcAnswers = {
            marketplace_shelf_page: { rows: [], next: null },
            marketplace_shelf_counts: { total: 0, own: 0, allied: 0, platform: 0, sell: 0, buy: 0, offer: 0, request: 0 },
            marketplace_trader_record: { ratings: 0, mean_stars: null, completed: 0, delivered_as_seller: 0, accepted_as_seller: 0, median_reply_seconds: null, replies: 0, cancelled: 0 },
        };
        let threw: unknown = null;
        await all[action]({ ...payloadFor(), ...(action === 'marketplace:trader_record' ? { memberId: 5 } : { listingId: LISTING }) }).catch((e: unknown) => { threw = e; });
        expect(threw instanceof Error ? threw.message : threw, `${action} stopped before its reads`).toBeNull();
        expect(h.reads + h.writes.length, `${action} read nothing, so this proves nothing`).toBeGreaterThan(0);
        expect(h.writes.filter((w) => !(w.startsWith('rpc:') && w.slice(4) in STABLE_READ_RPCS))).toEqual([]);
        expect(capturedRealtimeSignals()).toEqual([]);
        expect(h.pushes).toBe(0);
    });
});

describe('The member sync status, which the dialog reads while a run goes on, passes the lock and the pause', () => {
    it('is on the list the lock and the pause share', () => {
        expect(LOCK_EXEMPT_ACTIONS).toContain('admin:member_sync_status');
        expect(isLockExemptAction('admin:member_sync_status')).toBe(true);
        // Its siblings start and stop a run: still held.
        expect(isLockExemptAction('admin:sync_all_member_roles')).toBe(false);
        expect(isLockExemptAction('admin:stop_member_sync')).toBe(false);
    });

    it('answers the counts it holds in memory and writes, calls, signals and pushes nothing', async () => {
        const handler = (adminActions as unknown as Record<string, (p: Record<string, unknown>) => Promise<unknown>>)['admin:member_sync_status'];
        const status = await handler({ organizationId: ORG, userId: 5, user: member });
        expect(status).toMatchObject({ state: 'idle' });
        expect(h.writes).toEqual([]);
        expect(capturedRealtimeSignals()).toEqual([]);
        expect(h.pushes).toBe(0);
    });
});
