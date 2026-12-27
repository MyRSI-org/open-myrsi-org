import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The bill of materials, the craft card's check and the materials ask
// =============================================================================
// Behavioural: the real lib/db/blueprintMaterials.ts, lib/db/blueprints.ts and api/actions/blueprints.ts against a
// table-aware Supabase stub that applies eq / in / is / order / range / limit, keeps what is inserted and deletes
// what is deleted. Each rule below fails with its guard undone.
//   - catalogue lines only, each line built from its three fields (never a spread);
//   - the blueprint, every catalogue row and every commodity in the org or the platform (SecurityDenial);
//   - Blocked derived from both stores at every read and never stored;
//   - the materials ask: the claiming crafter only, lines of that craft's bill only, never past the bill, the org's
//     own stock, all or none through 045's function, with each store's owed row;
//   - archived lines of either store never counted; the craft's own kit requests off the armoury's free figure;
//   - 045: a kept line keeps its id, a bill frozen while anything is asked for, a line gone in words, over the bill refused, a
//     released craft's open asks closed with their owed rows.
// 045's two functions stand in below, guard for guard (the SQL itself, its locks and its transaction, are 045-proof's).

type Row = Record<string, unknown>;

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Row[]>,
        inserts: {} as Record<string, Row[]>,
        writes: 0,
        nextId: 5000,
        modules: { warehouse: true, quartermaster: true } as Record<string, boolean>,
        suspended: false,
        /** One injected failure: the next `op` on `table` (after `skip` of them go through) answers this error. */
        fail: null as null | { table: string; op: 'insert' | 'select' | 'update'; message: string; skip?: number },
        /** Every function call, in order, and what lands just before each one's checks (a second tab, another save). */
        rpcCalls: [] as { name: string; args: Row }[],
        beforeRpc: null as null | (() => void),
        /** One function's answer replaced: an error it raises. */
        rpcError: null as null | { name: string; code: string; message: string },
        broadcasts: [] as { event: string; payload: Row }[],
    };
    const word = (message: string) => ({ data: null, error: { code: 'P0001', message } });
    const ASKED_WH = ['pending', 'approved', 'fulfilled'];
    const ASKED_KIT = ['requested', 'active', 'written_off'];
    const asksOf = (craft: unknown) => ({
        wh: (state.rows.warehouse_requests || []).filter((r) => r.blueprint_request_id === craft && ASKED_WH.includes(String(r.status))),
        kit: (state.rows.quartermaster_issuances || []).filter((r) => r.blueprint_request_id === craft && ASKED_KIT.includes(String(r.status))),
    });
    const sql: Record<string, (a: Row) => { data: unknown; error: { code: string; message: string } | null }> = {
        // 045 blueprint_set_materials: the blueprint, the freeze, the cap, the diff by material.
        blueprint_set_materials: (a) => {
            if (!(state.rows.blueprints || []).some((b) => b.id === a.p_blueprint && b.organization_id === a.p_org)) return word('BLUEPRINT_NOT_FOUND');
            const live = (state.rows.blueprint_requests || []).filter((c) => c.organization_id === a.p_org && c.blueprint_id === a.p_blueprint && ['open', 'claimed', 'ready'].includes(String(c.status)));
            if (live.some((c) => { const s = asksOf(c.id); return s.wh.length > 0 || s.kit.length > 0; })) return word('BILL_FROZEN');
            const lines = a.p_lines as Row[];
            if (lines.length > 30) return word('BILL_TOO_LONG');
            const same = (m: Row, l: Row) => (m.qm_catalog_id ?? null) === (l.qm_catalog_id ?? null) && (m.platform_commodity_id ?? null) === (l.platform_commodity_id ?? null);
            const mine = (state.rows.blueprint_materials || []).filter((m) => m.organization_id === a.p_org && m.blueprint_id === a.p_blueprint);
            const removed = mine.filter((m) => !lines.some((l) => same(m, l)));
            state.rows.blueprint_materials = state.rows.blueprint_materials.filter((m) => !removed.includes(m));
            let added = 0;
            lines.forEach((l, i) => {
                const kept = mine.find((m) => same(m, l));
                if (kept) { Object.assign(kept, { quantity: l.quantity, sort_order: i }); return; }
                added += 1;
                state.rows.blueprint_materials.push({ id: state.nextId++, organization_id: a.p_org, blueprint_id: a.p_blueprint, qm_catalog_id: l.qm_catalog_id ?? null, platform_commodity_id: l.platform_commodity_id ?? null, quantity: l.quantity, sort_order: i });
            });
            state.writes += 1;
            return { data: { kept: lines.length - added, added, removed: removed.length }, error: null };
        },
        // 045 blueprint_ask_materials: the craft, the crafter, claimed, the lines, the stock, the bill, then every row or none.
        blueprint_ask_materials: (a) => {
            const c = (state.rows.blueprint_requests || []).find((r) => r.id === a.p_craft && r.organization_id === a.p_org);
            if (!c) return word('CRAFT_NOT_FOUND');
            if (c.blueprint_id == null) return word('NO_BILL');
            if (c.crafter_id !== a.p_actor) return word('NOT_THE_CRAFTER');
            if (c.status !== 'claimed') return word('CRAFT_NOT_CLAIMED');
            const takes = a.p_takes as Row[];
            const lineOf = (t: Row) => (state.rows.blueprint_materials || []).find((m) => m.id === t.line_id && m.organization_id === a.p_org && m.blueprint_id === c.blueprint_id);
            if (takes.some((t) => !lineOf(t))) return word('BILL_CHANGED');
            const inStore = (t: Row) => {
                const m = lineOf(t) as Row;
                if (t.store === 'warehouse') {
                    const s = (state.rows.warehouse_stock || []).find((r) => r.id === t.id && r.organization_id === a.p_org);
                    const k = s && (state.rows.warehouse_catalog || []).find((r) => r.id === s.catalog_id && r.organization_id === a.p_org);
                    return m.platform_commodity_id != null && k?.platform_commodity_id === m.platform_commodity_id;
                }
                const v = (state.rows.quartermaster_inventory || []).find((r) => r.id === t.id && r.organization_id === a.p_org);
                return m.qm_catalog_id != null && v?.catalog_id === m.qm_catalog_id && v?.is_archived !== true;
            };
            if (takes.some((t) => !inStore(t))) return word('NOT_THE_LINES_STOCK');
            const builds = Math.max(Number(c.quantity) || 1, 1);
            const askedOf = (m: Row): number => {
                const s = asksOf(c.id);
                if (m.platform_commodity_id != null) {
                    return s.wh.filter((r) => {
                        const st = (state.rows.warehouse_stock || []).find((x) => x.id === r.stock_id);
                        return (state.rows.warehouse_catalog || []).find((x) => x.id === st?.catalog_id)?.platform_commodity_id === m.platform_commodity_id;
                    }).reduce((n, r) => n + Number(r.approved_quantity ?? r.requested_quantity), 0);
                }
                return s.kit.filter((r) => (state.rows.quartermaster_inventory || []).find((x) => x.id === r.inventory_id)?.catalog_id === m.qm_catalog_id).reduce((n, r) => n + Number(r.quantity), 0);
            };
            for (const m of new Set(takes.map(lineOf)) as Set<Row>) {
                const more = takes.filter((t) => t.line_id === m.id).reduce((n, t) => n + Number(t.quantity), 0);
                if (more + askedOf(m) > Number(m.quantity) * builds) return word('OVER_BILL');
            }
            const out = takes.map((t) => {
                state.writes += 1;
                if (t.store === 'warehouse') {
                    const row = { id: `wr-${state.nextId++}`, organization_id: a.p_org, stock_id: t.id, requested_by_user_id: a.p_actor, requested_quantity: t.quantity, approved_quantity: null, reason_category: 'craft', reason_notes: 'Materials for a craft', status: 'pending', blueprint_request_id: a.p_craft };
                    (state.rows.warehouse_requests ||= []).push(row);
                    (state.inserts.warehouse_requests ||= []).push(row);
                    return { store: 'warehouse', id: row.id, line_id: t.line_id, quantity: t.quantity };
                }
                const row = { id: state.nextId++, organization_id: a.p_org, inventory_id: t.id, issued_to_user_id: a.p_actor, quantity: t.quantity, status: 'requested', requested_by_user_id: a.p_actor, due_back_at: null, notes: 'Materials for a craft', blueprint_request_id: a.p_craft };
                (state.rows.quartermaster_issuances ||= []).push(row);
                (state.inserts.quartermaster_issuances ||= []).push(row);
                return { store: 'armoury', id: row.id, line_id: t.line_id, quantity: t.quantity };
            });
            return { data: out, error: null };
        },
    };
    type P = { op: 'eq' | 'neq' | 'in' | 'is'; col: string; val: unknown };
    const ok = (r: Row, p: P) => {
        if (p.op === 'eq') return String(r[p.col]) === String(p.val);
        if (p.op === 'neq') return String(r[p.col]) !== String(p.val);
        if (p.op === 'in') return (p.val as unknown[]).map(String).includes(String(r[p.col]));
        return p.val === null ? r[p.col] == null : r[p.col] === p.val;
    };
    function builder(table: string) {
        const preds: P[] = [];
        let verb: 'select' | 'insert' | 'delete' | 'update' = 'select';
        let vals: Row[] = [];
        let patch: Row = {};
        const order: { col: string; asc: boolean }[] = [];
        let range: [number, number] | null = null;
        let limit: number | null = null;
        let head = false;
        const run = (): { data: Row[] | null; error: { message: string; code?: string } | null; count?: number } => {
            if (state.fail && state.fail.table === table && state.fail.op === (verb === 'select' ? 'select' : verb) && (state.fail.skip ?? 0) > 0) {
                state.fail.skip = (state.fail.skip ?? 0) - 1;
            } else if (state.fail && state.fail.table === table && state.fail.op === (verb === 'select' ? 'select' : verb)) {
                const message = state.fail.message;
                state.fail = null;
                return { data: null, error: { message } };
            }
            if (verb === 'insert') {
                state.writes += 1;
                const made = vals.map((v) => ({
                    id: table === 'warehouse_requests' ? `wr-${state.nextId++}` : state.nextId++,
                    ...(table === 'warehouse_requests' ? { status: 'pending' } : {}),
                    ...v,
                }));
                (state.rows[table] ||= []).push(...made);
                (state.inserts[table] ||= []).push(...vals);
                return { data: made, error: null };
            }
            const matched = (state.rows[table] || []).filter((r) => preds.every((p) => ok(r, p)));
            if (verb === 'delete') {
                state.writes += 1;
                state.rows[table] = (state.rows[table] || []).filter((r) => !matched.includes(r));
                return { data: matched, error: null };
            }
            if (verb === 'update') {
                state.writes += 1;
                for (const r of matched) Object.assign(r, patch);
                return { data: matched, error: null };
            }
            let out = [...matched];
            for (const o of [...order].reverse()) {
                out.sort((a, b) => (a[o.col] === b[o.col] ? 0 : (String(a[o.col]) < String(b[o.col]) ? -1 : 1) * (o.asc ? 1 : -1)));
            }
            if (range) out = out.slice(range[0], range[1] + 1);
            if (limit != null) out = out.slice(0, limit);
            return head ? { data: null, error: null, count: out.length } : { data: out.map((r) => ({ ...r })), error: null };
        };
        const b: Record<string, unknown> = {
            select: (_c?: string, o?: { head?: boolean }) => { if (o?.head) head = true; return b; },
            insert: (v: Row | Row[]) => { verb = 'insert'; vals = Array.isArray(v) ? v : [v]; return b; },
            delete: () => { verb = 'delete'; return b; },
            update: (v: Row) => { verb = 'update'; patch = v; return b; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return b; },
            neq: (col: string, val: unknown) => { preds.push({ op: 'neq', col, val }); return b; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return b; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return b; },
            not: () => b, or: () => b, ilike: () => b, lte: () => b, gt: () => b, gte: () => b,
            order: (col: string, o?: { ascending?: boolean }) => { order.push({ col, asc: o?.ascending !== false }); return b; },
            range: (a: number, z: number) => { range = [a, z]; return b; },
            limit: (n: number) => { limit = n; return b; },
            single: async () => { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; },
            maybeSingle: async () => { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; },
            then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
        };
        return b;
    }
    const supabase = {
        from: (t: string) => builder(t),
        rpc: async (name: string, args: Row = {}) => {
            state.rpcCalls.push({ name, args });
            const land = state.beforeRpc;
            state.beforeRpc = null;
            land?.();
            if (state.rpcError?.name === name) {
                const { code, message } = state.rpcError;
                state.rpcError = null;
                return { data: null, error: { code, message } };
            }
            return sql[name] ? sql[name](args) : { data: null, error: null };
        },
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    };
    return { state, supabase };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error, message }: { error: { message?: string } | null; message: string }) => {
        if (error) throw new Error(`${message}: ${error.message}`);
    },
}));
vi.mock('../lib/db/common.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    isModuleOn: async (_org: string, key: string) => h.state.modules[key] !== false,
    isClientCaller: async (_org: string, user?: { roleId?: number | null }) => user?.roleId === 911,
    broadcastToOrg: async (_org: string, event: string, payload: Row = {}) => { h.state.broadcasts.push({ event, payload }); },
}));
vi.mock('../lib/db/notifications.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    resolveNotifications: vi.fn(async () => 1),
}));
vi.mock('../lib/db/sanctions.js', async (importOriginal) => {
    const { RenderableDenial } = await import('../lib/errors');
    return {
        ...(await importOriginal<Record<string, unknown>>()),
        assertNotSuspended: vi.fn(async () => {
            if (h.state.suspended) throw new RenderableDenial('Kit record privileges are suspended.', { auditEvent: 'sanction.refused', clientCode: 'SUSPENDED', httpStatus: 403 });
        }),
    };
});
vi.mock('../lib/push.js', () => ({
    sendPushToPermission: vi.fn(async () => undefined),
    sendPushToUsers: vi.fn(async () => undefined),
    sendPushToStaff: vi.fn(async () => undefined),
    sendPushToCommand: vi.fn(async () => undefined),
}));

import { setBlueprintMaterials, getBlueprintBill, getCraftMaterials } from '../lib/db/blueprintMaterials';
import { cancelBlueprintRequest, releaseBlueprintRequest, requestCraftMaterials } from '../lib/db/blueprints';
import { blueprintActions } from '../api/actions/blueprints';
import { BILL_RACE_WORDS } from '../lib/blueprintMaterials';
import { SecurityDenial, RenderableDenial } from '../lib/errors';
import { sendPushToPermission } from '../lib/push.js';
import { resolveNotifications } from '../lib/db/notifications.js';

const ORG = 'org-bom';
const FOREIGN = 'org-other';
const CRAFTER = { userId: 7, permissions: ['blueprint:craft', 'warehouse:request', 'qm:request', 'warehouse:view', 'qm:view'] };

function seed(): void {
    h.state.rows = {
        blueprints: [
            { id: 61, organization_id: ORG, owner_id: 7 },
            { id: 62, organization_id: ORG, owner_id: 9 },
            { id: 63, organization_id: FOREIGN, owner_id: 99 },
        ],
        quartermaster_catalog: [
            { id: 400, organization_id: null, name: 'Power Cell' },
            { id: 401, organization_id: ORG, name: 'Org Widget' },
            { id: 402, organization_id: FOREIGN, name: 'Their Widget' },
        ],
        warehouse_platform_commodities: [{ id: 300, name: 'Titanium' }, { id: 301, name: 'Copper' }],
        blueprint_materials: [
            { id: 81, organization_id: ORG, blueprint_id: 61, platform_commodity_id: 300, qm_catalog_id: null, quantity: 20, sort_order: 0 },
            { id: 82, organization_id: ORG, blueprint_id: 61, platform_commodity_id: null, qm_catalog_id: 400, quantity: 1, sort_order: 1 },
            { id: 83, organization_id: ORG, blueprint_id: 62, platform_commodity_id: 301, qm_catalog_id: null, quantity: 5, sort_order: 0 },
            { id: 84, organization_id: FOREIGN, blueprint_id: 63, platform_commodity_id: 300, qm_catalog_id: null, quantity: 1, sort_order: 0 },
        ],
        blueprint_requests: [
            { id: 91, organization_id: ORG, requester_id: 8, crafter_id: 7, status: 'claimed', blueprint_id: 61, quantity: 2 },
            { id: 92, organization_id: ORG, requester_id: 8, crafter_id: 7, status: 'ready', blueprint_id: 61, quantity: 1 },
            { id: 93, organization_id: FOREIGN, requester_id: 98, crafter_id: 7, status: 'claimed', blueprint_id: 63, quantity: 1 },
            { id: 94, organization_id: ORG, requester_id: 8, crafter_id: 7, status: 'claimed', blueprint_id: null, quantity: 1 },
        ],
        warehouse_catalog: [
            { id: 501, organization_id: ORG, platform_commodity_id: 300, archived_at: null },
            { id: 502, organization_id: ORG, platform_commodity_id: 300, archived_at: null },
            { id: 503, organization_id: FOREIGN, platform_commodity_id: 300, archived_at: null },
            // The org's own Titanium line, archived: its stock never counts and is never asked for.
            { id: 504, organization_id: ORG, platform_commodity_id: 300, archived_at: '2026-10-01T00:00:00Z' },
        ],
        warehouse_stock: [
            { id: 601, organization_id: ORG, catalog_id: 501 },
            { id: 602, organization_id: ORG, catalog_id: 502 },
            { id: 603, organization_id: FOREIGN, catalog_id: 503 },
            { id: 604, organization_id: ORG, catalog_id: 504 },
        ],
        v_warehouse_stock_with_qty: [
            { id: 601, organization_id: ORG, catalog_id: 501, quantity_on_hand: 30, quantity_reserved: 0 },
            { id: 602, organization_id: ORG, catalog_id: 502, quantity_on_hand: 70, quantity_reserved: 0 },
            { id: 603, organization_id: FOREIGN, catalog_id: 503, quantity_on_hand: 1000, quantity_reserved: 0 },
            { id: 604, organization_id: ORG, catalog_id: 504, quantity_on_hand: 500, quantity_reserved: 0 },
        ],
        quartermaster_inventory: [
            { id: 701, organization_id: ORG, catalog_id: 400 },
            { id: 702, organization_id: FOREIGN, catalog_id: 400 },
            { id: 704, organization_id: ORG, catalog_id: 400 },
        ],
        v_qm_inventory_with_qty: [
            { id: 701, organization_id: ORG, catalog_id: 400, quantity_on_hand: 5, quantity_held: 1, is_archived: false },
            { id: 702, organization_id: FOREIGN, catalog_id: 400, quantity_on_hand: 100, quantity_held: 0, is_archived: false },
            // The org's own Power Cell line, archived: never counted, never asked for.
            { id: 704, organization_id: ORG, catalog_id: 400, quantity_on_hand: 50, quantity_held: 0, is_archived: true },
        ],
        warehouse_requests: [],
        quartermaster_issuances: [],
        users: [{ id: 7, organization_id: ORG }, { id: 8, organization_id: ORG }, { id: 9, organization_id: ORG }],
        organizations: [{ id: ORG, features: { finances: { enabled: true } } }],
        treasury_ledger_entries: [],
        marketplace_contracts: [
            { id: 'c-91', seller_org_id: ORG, seller_is_org: true, seller_account_id: 11, status: 'accepted' },
            { id: 'c-94', seller_org_id: ORG, seller_is_org: true, seller_account_id: 11, status: 'accepted' },
        ],
    };
}

const billOf = (blueprintId: number) => (h.state.rows.blueprint_materials || []).filter((r) => r.blueprint_id === blueprintId);
const stockRow = (id: number) => (h.state.rows.v_warehouse_stock_with_qty || []).find((r) => r.id === id) as Row;
const kitRow = (id: number) => (h.state.rows.v_qm_inventory_with_qty || []).find((r) => r.id === id) as Row;
const kitAsk = (inventoryId: number, quantity: number, status: string, craft = 91): Row =>
    ({ id: 8000 + h.state.rows.quartermaster_issuances.length, organization_id: ORG, inventory_id: inventoryId, quantity, status, blueprint_request_id: craft });
/** What the craft's kit requests not yet handed over add up to on one armoury line. */
const requestedOn = (inventoryId: number, craft = 91) => h.state.rows.quartermaster_issuances
    .filter((r) => r.inventory_id === inventoryId && r.status === 'requested' && r.blueprint_request_id === craft)
    .reduce((n, r) => n + Number(r.quantity), 0);
const denied = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);

beforeEach(() => {
    seed();
    h.state.inserts = {};
    h.state.writes = 0;
    h.state.modules = { warehouse: true, quartermaster: true };
    h.state.suspended = false;
    h.state.fail = null;
    h.state.rpcCalls = [];
    h.state.beforeRpc = null;
    h.state.rpcError = null;
    h.state.broadcasts = [];
    vi.mocked(sendPushToPermission).mockClear();
    vi.mocked(resolveNotifications).mockClear();
});

describe('blueprint:set_materials: catalogue lines only, the bill replaced', () => {
    it('refuses a free-text line, a line naming two materials and a line twice, in words, writing nothing', async () => {
        for (const lines of [
            [{ name: 'Titanium', quantity: 4 }],
            [{ qmCatalogId: 400, platformCommodityId: 300, quantity: 1 }],
            [{ qmCatalogId: '400', quantity: 1 }],
            [{ platformCommodityId: 300, quantity: 1 }, { platformCommodityId: 300, quantity: 2 }],
            [{ platformCommodityId: 300, quantity: 0 }],
            'Titanium x4',
        ]) {
            const e = await denied(setBlueprintMaterials(ORG, { userId: 7, canManage: false }, 61, lines));
            expect(e).toBeInstanceOf(RenderableDenial);
            expect(e).toMatchObject({ clientCode: 'BILL_REFUSED', httpStatus: 400 });
        }
        expect(h.state.writes).toBe(0);
        expect(billOf(61)).toHaveLength(2);
    });

    it('refuses more than 30 lines before reading the catalogue', async () => {
        const lines = Array.from({ length: 31 }, (_, i) => ({ platformCommodityId: 1000 + i, quantity: 1 }));
        await expect(setBlueprintMaterials(ORG, { userId: 7, canManage: false }, 61, lines)).rejects.toThrow('A bill has at most 30 lines.');
        expect(h.state.writes).toBe(0);
    });

    it('replaces the bill with exactly the lines sent, each line from its checked fields and the session, never the payload\'s keys', async () => {
        const out = await setBlueprintMaterials(ORG, { userId: 7, canManage: false }, 61, [
            { platformCommodityId: 301, quantity: 12, organization_id: FOREIGN, blueprint_id: 63, id: 84, sort_order: 9 },
            { qmCatalogId: 401, quantity: 3 },
        ]);
        expect(h.state.rpcCalls).toEqual([{ name: 'blueprint_set_materials', args: {
            p_org: ORG, p_blueprint: 61, p_lines: [{ platform_commodity_id: 301, quantity: 12 }, { qm_catalog_id: 401, quantity: 3 }],
        } }]);
        expect(billOf(61).map((r) => [r.platform_commodity_id, r.qm_catalog_id, r.quantity])).toEqual([[301, null, 12], [null, 401, 3]]);
        expect(out.lines.map((l) => [l.name, l.unit, l.quantity])).toEqual([['Copper', 'SCU', 12], ['Org Widget', null, 3]]);
        // The foreign bill the payload named is untouched.
        expect(billOf(63)).toHaveLength(1);
    });

    it('an empty list clears the bill', async () => {
        await setBlueprintMaterials(ORG, { userId: 7, canManage: false }, 61, []);
        expect(billOf(61)).toHaveLength(0);
    });

    it('a kept line keeps its id, wherever it moves and whatever its quantity; a new one comes in, a dropped one goes', async () => {
        const out = await setBlueprintMaterials(ORG, { userId: 7, canManage: false }, 61, [
            { qmCatalogId: 401, quantity: 3 },
            { platformCommodityId: 300, quantity: 25 },
        ]);
        expect(out.lines.map((l) => [l.platformCommodityId, l.qmCatalogId, l.quantity, l.sortOrder])).toEqual([[null, 401, 3, 0], [300, null, 25, 1]]);
        expect(out.lines[1].lineId).toBe(81);
        expect(billOf(61).some((r) => r.id === 82)).toBe(false);
        // The save is the one function, never a statement of its own on the table.
        expect(h.state.rpcCalls.map((c) => c.name)).toEqual(['blueprint_set_materials']);
        // So a card open on the kept line can still ask for it.
        await expect(requestCraftMaterials(ORG, CRAFTER, 91, [81])).resolves.toMatchObject({ asks: [{ lineId: 81, quantity: 50 }] });
    });

    it('frozen while a craft not yet finished has anything asked for: refused in words, the bill as it stood', async () => {
        const before = billOf(61).map((r) => ({ ...r }));
        h.state.rows.warehouse_requests.push({ id: 'wr-1', organization_id: ORG, stock_id: 601, requested_quantity: 5, status: 'pending', blueprint_request_id: 91 });
        const e = await denied(setBlueprintMaterials(ORG, { userId: 7, canManage: false }, 61, [{ platformCommodityId: 301, quantity: 1 }]));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'BILL_FROZEN', httpStatus: 409, message: BILL_RACE_WORDS.FROZEN });
        expect(billOf(61)).toEqual(before);
        // The ask goes back, and the save lands.
        h.state.rows.warehouse_requests[0].status = 'cancelled';
        await expect(setBlueprintMaterials(ORG, { userId: 7, canManage: false }, 61, [{ platformCommodityId: 301, quantity: 1 }])).resolves.toMatchObject({ blueprintId: 61 });
    });

    it('a fault in the save throws, opaque, the bill as it stood: one transaction, nothing to put back', async () => {
        const before = billOf(61).map((r) => ({ ...r }));
        h.state.rpcError = { name: 'blueprint_set_materials', code: '57014', message: 'canceling statement due to statement timeout' };
        const e = await denied(setBlueprintMaterials(ORG, { userId: 7, canManage: false }, 61, [{ platformCommodityId: 301, quantity: 1 }]));
        expect(e).toBeInstanceOf(Error);
        expect(e).not.toBeInstanceOf(RenderableDenial);
        expect(billOf(61)).toEqual(before);
    });

    it('the function\'s other refusals answer in the bill\'s own words, and 036\'s catalogue trigger as the cross-org denial', async () => {
        for (const [message, clientCode] of [['BILL_TOO_LONG', 'BILL_REFUSED'], ['BILL_REFUSED', 'BILL_REFUSED']] as const) {
            h.state.rpcError = { name: 'blueprint_set_materials', code: 'P0001', message };
            await expect(denied(setBlueprintMaterials(ORG, { userId: 7, canManage: false }, 61, []))).resolves.toMatchObject({ clientCode, httpStatus: 400 });
        }
        for (const message of ['CROSS_TENANT_CATALOG', 'BLUEPRINT_NOT_FOUND']) {
            h.state.rpcError = { name: 'blueprint_set_materials', code: 'P0001', message };
            const e = await denied(setBlueprintMaterials(ORG, { userId: 7, canManage: false }, 61, []));
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        }
    });

    it('the blueprint\'s owner or blueprint:manage; anyone else is refused', async () => {
        const e = await denied(setBlueprintMaterials(ORG, { userId: 9, canManage: false }, 61, []));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.ownership.denied' });
        expect(h.state.writes).toBe(0);
        await setBlueprintMaterials(ORG, { userId: 9, canManage: true }, 61, [{ platformCommodityId: 300, quantity: 2 }]);
        expect(billOf(61)).toHaveLength(1);
    });

    it('in the org or the platform: another org\'s blueprint, catalogue row or an unknown commodity is a cross-org denial before any write', async () => {
        for (const [bp, lines] of [
            [63, [{ platformCommodityId: 300, quantity: 1 }]],
            [61, [{ qmCatalogId: 402, quantity: 1 }]],
            [61, [{ qmCatalogId: 499, quantity: 1 }]],
            [61, [{ platformCommodityId: 399, quantity: 1 }]],
        ] as const) {
            const e = await denied(setBlueprintMaterials(ORG, { userId: 7, canManage: true }, bp, lines));
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        }
        expect(h.state.writes).toBe(0);
        // Platform's catalogue row (no org) and the org's own are both accepted.
        await setBlueprintMaterials(ORG, { userId: 7, canManage: false }, 61, [{ qmCatalogId: 400, quantity: 1 }, { qmCatalogId: 401, quantity: 1 }]);
        expect(billOf(61)).toHaveLength(2);
    });

    it('blueprint:get_materials reads the bill in its order, in the org only', async () => {
        const bill = await getBlueprintBill(ORG, 61);
        expect(bill.lines.map((l) => [l.lineId, l.name, l.quantity])).toEqual([[81, 'Titanium', 20], [82, 'Power Cell', 1]]);
        await expect(getBlueprintBill(ORG, 63)).rejects.toBeInstanceOf(SecurityDenial);
    });
});

describe('the craft card: Blocked derived from both stores at every read, never stored', () => {
    const viewer = { userId: 7, canManage: false, permissions: CRAFTER.permissions };

    it('names what is short, then reads ready once the shelf holds enough, writing nothing either time', async () => {
        stockRow(602).quantity_on_hand = 5; // free 35 of the 40 two builds need
        const first = await getCraftMaterials(ORG, viewer, 91);
        expect(first.state).toBe('blocked');
        expect(first.blockedLine).toBe('Blocked: needs 5 SCU Titanium the org hasn\'t got');
        expect(first.lines.map((l) => [l.name, l.need, l.free, l.short, l.state])).toEqual([
            ['Titanium', 40, 35, 5, 'short'],
            ['Power Cell', 2, 4, 0, 'enough'],
        ]);
        stockRow(602).quantity_on_hand = 70;
        const second = await getCraftMaterials(ORG, viewer, 91);
        expect(second.state).toBe('ready');
        expect(second.blockedLine).toBeNull();
        expect(h.state.writes).toBe(0);
    });

    it('another org\'s stock never counts, nor an archived line of either store, and what is reserved or held is not free', async () => {
        stockRow(601).quantity_reserved = 30;
        stockRow(602).quantity_on_hand = 9;
        const out = await getCraftMaterials(ORG, viewer, 91);
        // Not the 500 on the archived catalogue line (604) nor the foreign 1000 (603).
        expect(out.lines[0]).toMatchObject({ free: 9, short: 31, state: 'short' });
        // 5 on hand less 1 held; not the 50 on the archived armoury line (704) nor the foreign 100 (702).
        expect(out.lines[1]).toMatchObject({ free: 4 });
        // An archived line on its own is no stock at all.
        stockRow(601).quantity_on_hand = 0;
        stockRow(602).quantity_on_hand = 0;
        kitRow(701).quantity_on_hand = 1;
        const bare = await getCraftMaterials(ORG, viewer, 91);
        expect(bare.lines.map((l) => [l.free, l.state])).toEqual([[0, 'short'], [0, 'short']]);
    });

    it('kit the craft has requested is its own: off the line\'s free figure, so a raised bill reads short; kit handed over is not taken off twice', async () => {
        // Handed over (active): the issue already moved it off on hand, so the line keeps its free figure.
        h.state.rows.quartermaster_issuances.push(kitAsk(701, 1, 'active'));
        const handed = await getCraftMaterials(ORG, viewer, 91);
        expect(handed.lines[1]).toMatchObject({ need: 2, asked: 1, free: 4, short: 0, state: 'enough' });
        // Requested, not handed over: it moves no stock until issued, so it is taken off what is free.
        h.state.rows.quartermaster_issuances = [kitAsk(701, 2, 'requested')];
        Object.assign(kitRow(701), { quantity_on_hand: 3, quantity_held: 0 });
        // The blueprint's owner raises the line mid-craft: 2 a build, 4 for the craft's two.
        Object.assign(billOf(61).find((r) => r.id === 82) as Row, { quantity: 2 });
        const raised = await getCraftMaterials(ORG, viewer, 91);
        expect(raised.lines[1]).toMatchObject({ need: 4, asked: 2, free: 1, short: 1, state: 'short' });
        expect(raised.state).toBe('blocked');
        const e = await denied(requestCraftMaterials(ORG, CRAFTER, 91, [82]));
        expect(e).toMatchObject({ clientCode: 'BLOCKED', httpStatus: 409 });
        expect(h.state.writes).toBe(0);
        expect(requestedOn(701)).toBe(2);
    });

    it('what the craft has already asked for is its own: the line reads asked, never short', async () => {
        h.state.rows.warehouse_requests.push({ id: 'wr-1', organization_id: ORG, stock_id: 601, requested_quantity: 40, approved_quantity: null, status: 'pending', blueprint_request_id: 91 });
        stockRow(601).quantity_reserved = 30;
        stockRow(602).quantity_reserved = 10;
        const out = await getCraftMaterials(ORG, viewer, 91);
        expect(out.lines[0]).toMatchObject({ asked: 40, state: 'asked', short: 0 });
        expect(out.state).toBe('ready');
    });

    it('a store switched off or unreadable is unknown, never ready and never blocked', async () => {
        h.state.modules.warehouse = false;
        const off = await getCraftMaterials(ORG, viewer, 91);
        expect(off.stores).toEqual({ warehouse: 'off', armoury: 'read' });
        expect(off.state).toBe('unknown');
        expect(off.lines[0]).toMatchObject({ free: null, state: 'unknown' });
        h.state.modules.warehouse = true;
        h.state.fail = { table: 'v_warehouse_stock_with_qty', op: 'select', message: 'down' };
        const failed = await getCraftMaterials(ORG, viewer, 91);
        expect(failed.stores.warehouse).toBe('unavailable');
        expect(failed.state).toBe('unknown');
    });

    it('Says whether the craft is a build the org sells (the one craft whose materials the org pays back), bill or none', async () => {
        await expect(getCraftMaterials(ORG, viewer, 91)).resolves.toMatchObject({ orgBuild: false });
        (h.state.rows.blueprint_requests.find((r) => r.id === 91) as Row).marketplace_contract_id = 'c-91';
        (h.state.rows.blueprint_requests.find((r) => r.id === 94) as Row).marketplace_contract_id = 'c-94';
        await expect(getCraftMaterials(ORG, viewer, 91)).resolves.toMatchObject({ orgBuild: true });
        await expect(getCraftMaterials(ORG, viewer, 94)).resolves.toMatchObject({ orgBuild: true, state: 'no_bill' });
    });

    it('Claimable only while the claim would be taken, by the claim\'s own checks (the card offers it on nothing else)', async () => {
        const craft91 = h.state.rows.blueprint_requests.find((r) => r.id === 91) as Row;
        await expect(getCraftMaterials(ORG, viewer, 91)).resolves.toMatchObject({ orgBuild: false, claimable: false });
        craft91.marketplace_contract_id = 'c-91';
        (h.state.rows.blueprint_requests.find((r) => r.id === 94) as Row).marketplace_contract_id = 'c-94';
        await expect(getCraftMaterials(ORG, viewer, 91)).resolves.toMatchObject({ orgBuild: true, claimable: true });
        await expect(getCraftMaterials(ORG, viewer, 94)).resolves.toMatchObject({ state: 'no_bill', claimable: true });
        // Only the claiming crafter claims: a blueprint:manage reader is never offered it.
        await expect(getCraftMaterials(ORG, { userId: 9, canManage: true, permissions: [] }, 91)).resolves.toMatchObject({ orgBuild: true, claimable: false });
        // A cancelled craft is never claimed for.
        craft91.status = 'cancelled';
        await expect(getCraftMaterials(ORG, viewer, 91)).resolves.toMatchObject({ claimable: false });
        craft91.status = 'claimed';
        // Finances off: the claim writes nothing, so it is not offered.
        (h.state.rows.organizations[0] as Row).features = { finances: { enabled: false } };
        await expect(getCraftMaterials(ORG, viewer, 91)).resolves.toMatchObject({ orgBuild: true, claimable: false });
        (h.state.rows.organizations[0] as Row).features = { finances: { enabled: true } };
        // Claimed already, in any state (one the desk rejected included): never offered again. Another org's line for the
        // same pair, another craft's, or another crafter's under the old pair, does not count.
        h.state.rows.treasury_ledger_entries.push(
            { id: 'le-x', organization_id: FOREIGN, source: 'blueprint', source_id: 'craft:91:materials:7', status: 'pending' },
            { id: 'le-y', organization_id: ORG, source: 'blueprint', source_id: 'craft:92:materials:7', status: 'pending' },
            { id: 'le-w', organization_id: ORG, source: 'blueprint', source_id: 'craft:91:materials', counterparty_user_id: 9, status: 'pending' },
            { id: 'le-v', organization_id: ORG, source: 'blueprint', source_id: 'craft:91:materials:9', counterparty_user_id: 9, status: 'pending' },
        );
        await expect(getCraftMaterials(ORG, viewer, 91)).resolves.toMatchObject({ claimable: true });
        h.state.rows.treasury_ledger_entries.push({ id: 'le-z', organization_id: ORG, source: 'blueprint', source_id: 'craft:91:materials:7', counterparty_user_id: 7, status: 'rejected' });
        await expect(getCraftMaterials(ORG, viewer, 91)).resolves.toMatchObject({ orgBuild: true, claimable: false });
        // Their own line under the old pair, the same.
        h.state.rows.treasury_ledger_entries = [{ id: 'le-o', organization_id: ORG, source: 'blueprint', source_id: 'craft:91:materials', counterparty_user_id: 7, status: 'pending' }];
        await expect(getCraftMaterials(ORG, viewer, 91)).resolves.toMatchObject({ claimable: false });
        // A contract since cancelled, or one this org does not sell: the claim refuses, so the card does not offer.
        h.state.rows.treasury_ledger_entries = [];
        const contract = h.state.rows.marketplace_contracts.find((c) => c.id === 'c-91') as Row;
        contract.status = 'cancelled';
        await expect(getCraftMaterials(ORG, viewer, 91)).resolves.toMatchObject({ orgBuild: true, claimable: false });
        contract.status = 'accepted';
        contract.seller_is_org = false;
        await expect(getCraftMaterials(ORG, viewer, 91)).resolves.toMatchObject({ claimable: false });
        contract.seller_is_org = true;
        // A ledger read that fails is the whole read failing (the card says Unavailable), never a claim nobody checked.
        h.state.fail = { table: 'treasury_ledger_entries', op: 'select', message: 'down' };
        await expect(getCraftMaterials(ORG, viewer, 91)).rejects.toThrow(/materials claim/);
    });

    it('a store\'s figure only for a viewer who may see that store', async () => {
        const out = await getCraftMaterials(ORG, { userId: 7, canManage: false, permissions: ['blueprint:craft'] }, 91);
        expect(out.lines.map((l) => l.free)).toEqual([null, null]);
        expect(out.state).toBe('ready');
    });

    it('the claiming crafter or blueprint:manage; a craft with no bill says so', async () => {
        const e = await denied(getCraftMaterials(ORG, { userId: 9, canManage: false, permissions: [] }, 91));
        expect(e).toBeInstanceOf(SecurityDenial);
        await expect(getCraftMaterials(ORG, { userId: 9, canManage: true, permissions: [] }, 91)).resolves.toMatchObject({ requestId: 91 });
        await expect(getCraftMaterials(ORG, viewer, 94)).resolves.toMatchObject({ state: 'no_bill', lines: [] });
        await expect(getCraftMaterials(ORG, viewer, 93)).rejects.toBeInstanceOf(SecurityDenial);
    });
});

describe('blueprint:request_materials: the crafter\'s ask, carrying the craft', () => {
    it('requests for exactly what the bill needs, from the org\'s own stock (most free first), as a withdrawal carrying the craft', async () => {
        const out = await requestCraftMaterials(ORG, CRAFTER, 91, [81]);
        expect(h.state.rpcCalls).toEqual([{ name: 'blueprint_ask_materials', args: {
            p_org: ORG, p_craft: 91, p_actor: 7, p_takes: [{ store: 'warehouse', id: 602, line_id: 81, quantity: 40 }],
        } }]);
        expect(h.state.inserts.warehouse_requests).toEqual([expect.objectContaining({
            organization_id: ORG, stock_id: 602, requested_by_user_id: 7, requested_quantity: 40,
            reason_category: 'craft', reason_notes: 'Materials for a craft', blueprint_request_id: 91,
        })]);
        expect(out).toEqual({ requestId: 91, asks: [{ store: 'warehouse', id: expect.any(String), lineId: 81, quantity: 40 }] });
        // Never a stock write: no movement, no stock row touched.
        expect(h.state.inserts.warehouse_movements).toBeUndefined();
        // The store's own signal, ids only, as its request path sends it.
        expect(h.state.broadcasts).toContainEqual({ event: 'warehouse:request_update', payload: { requestId: out.asks[0].id } });
    });

    it('never past the bill: what the craft already asked for is taken off, and a line wholly asked for is refused', async () => {
        h.state.rows.warehouse_requests.push({ id: 'wr-1', organization_id: ORG, stock_id: 601, requested_quantity: 25, approved_quantity: null, status: 'pending', blueprint_request_id: 91 });
        // A denied ask does not count; another craft's ask does not count.
        h.state.rows.warehouse_requests.push({ id: 'wr-2', organization_id: ORG, stock_id: 601, requested_quantity: 40, approved_quantity: null, status: 'denied', blueprint_request_id: 91 });
        h.state.rows.warehouse_requests.push({ id: 'wr-3', organization_id: ORG, stock_id: 601, requested_quantity: 40, approved_quantity: null, status: 'pending', blueprint_request_id: 92 });
        const out = await requestCraftMaterials(ORG, CRAFTER, 91, [81]);
        expect(out.asks.reduce((n, a) => n + a.quantity, 0)).toBe(15);
        const again = await denied(requestCraftMaterials(ORG, CRAFTER, 91, [81]));
        expect(again).toMatchObject({ clientCode: 'ALREADY_ASKED', httpStatus: 409 });
        expect(h.state.inserts.warehouse_requests).toHaveLength(1);
    });

    it('an item line is a kit request to the crafter carrying the craft', async () => {
        const out = await requestCraftMaterials(ORG, CRAFTER, 91, [82]);
        expect(h.state.inserts.quartermaster_issuances).toEqual([expect.objectContaining({
            organization_id: ORG, inventory_id: 701, issued_to_user_id: 7, quantity: 2, status: 'requested',
            requested_by_user_id: 7, due_back_at: null, notes: 'Materials for a craft', blueprint_request_id: 91,
        })]);
        expect(h.state.broadcasts).toContainEqual({ event: 'qm:issuance_update', payload: { issuanceId: out.asks[0].id } });
    });

    it('never past the bill for kit: the craft\'s own kit requests are taken off, and the line wholly asked for is refused', async () => {
        h.state.rows.quartermaster_issuances.push(kitAsk(701, 2, 'requested'));
        // Returned kit does not count; another craft's request does not count.
        h.state.rows.quartermaster_issuances.push(kitAsk(701, 1, 'returned'));
        h.state.rows.quartermaster_issuances.push(kitAsk(701, 2, 'requested', 92));
        const card = await getCraftMaterials(ORG, { userId: 7, canManage: false, permissions: CRAFTER.permissions }, 91);
        // 5 on hand less 1 held less the 2 this craft has requested.
        expect(card.lines[1]).toMatchObject({ need: 2, asked: 2, free: 2, state: 'asked' });
        const again = await denied(requestCraftMaterials(ORG, CRAFTER, 91, [82]));
        expect(again).toMatchObject({ clientCode: 'ALREADY_ASKED', httpStatus: 409 });
        expect(h.state.writes).toBe(0);
    });

    it('a line drawn on two rows goes in as one ask, all of it; a fault writes nothing and the retry asks for the whole line', async () => {
        Object.assign(kitRow(701), { quantity_on_hand: 3, quantity_held: 0 });
        h.state.rows.v_qm_inventory_with_qty.push({ id: 703, organization_id: ORG, catalog_id: 400, quantity_on_hand: 1, quantity_held: 0, is_archived: false });
        h.state.rows.quartermaster_inventory.push({ id: 703, organization_id: ORG, catalog_id: 400 });
        (h.state.rows.blueprint_requests.find((r) => r.id === 91) as Row).quantity = 4; // one Power Cell a build: all 4 on the shelves
        h.state.rpcError = { name: 'blueprint_ask_materials', code: '57014', message: 'canceling statement due to statement timeout' };
        const e = await denied(requestCraftMaterials(ORG, CRAFTER, 91, [82]));
        expect(e).toBeInstanceOf(Error);
        expect(e).not.toBeInstanceOf(RenderableDenial);
        expect([requestedOn(701), requestedOn(703)]).toEqual([0, 0]);
        const retry = await requestCraftMaterials(ORG, CRAFTER, 91, [82]);
        expect(retry.asks).toEqual([
            { store: 'armoury', id: expect.any(Number), lineId: 82, quantity: 3 },
            { store: 'armoury', id: expect.any(Number), lineId: 82, quantity: 1 },
        ]);
        expect(h.state.rpcCalls).toHaveLength(2);
        expect([requestedOn(701), requestedOn(703)]).toEqual([3, 1]);
    });

    it('over the bill: a second tab landing between the read and the lock is refused in words, nothing written of this one', async () => {
        h.state.beforeRpc = () => {
            h.state.rows.warehouse_requests.push({ id: 'wr-other', organization_id: ORG, stock_id: 601, requested_quantity: 30, approved_quantity: null, status: 'pending', blueprint_request_id: 91 });
        };
        const e = await denied(requestCraftMaterials(ORG, CRAFTER, 91, [81]));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'OVER_BILL', httpStatus: 409, message: BILL_RACE_WORDS.OVER });
        expect(h.state.rows.warehouse_requests.map((r) => r.id)).toEqual(['wr-other']);
        expect(h.state.broadcasts.filter((b) => b.event === 'warehouse:request_update')).toEqual([]);
    });

    it('a line gone reads The bill changed, before the read and between the read and the lock; a foreign id stays the denial', async () => {
        // No row holds it: the bill moved under the screen.
        const gone = await denied(requestCraftMaterials(ORG, CRAFTER, 91, [81, 999]));
        expect(gone).toBeInstanceOf(RenderableDenial);
        expect(gone).toMatchObject({ clientCode: 'BILL_CHANGED', httpStatus: 409, message: 'The bill of materials has changed. Review it and try again.' });
        // It went between the read and the lock.
        h.state.beforeRpc = () => { h.state.rows.blueprint_materials = h.state.rows.blueprint_materials.filter((m) => m.id !== 81); };
        await expect(denied(requestCraftMaterials(ORG, CRAFTER, 91, [81]))).resolves.toMatchObject({ clientCode: 'BILL_CHANGED', httpStatus: 409 });
        expect(h.state.rows.warehouse_requests).toEqual([]);
    });

    it('the function\'s own answers, asked again under its locks, are the same words and the same denials as the read\'s', async () => {
        for (const [message, clientCode] of [['CRAFT_NOT_CLAIMED', 'CRAFT_NOT_CLAIMED'], ['NO_BILL', 'NO_BILL'], ['NOT_THE_LINES_STOCK', 'STOCK_CHANGED']] as const) {
            h.state.rpcError = { name: 'blueprint_ask_materials', code: 'P0001', message };
            await expect(denied(requestCraftMaterials(ORG, CRAFTER, 91, [81]))).resolves.toMatchObject({ clientCode, httpStatus: 409 });
        }
        for (const [message, auditEvent] of [['NOT_THE_CRAFTER', 'authz.ownership.denied'], ['CRAFT_NOT_FOUND', 'authz.cross_org.denied']] as const) {
            h.state.rpcError = { name: 'blueprint_ask_materials', code: 'P0001', message };
            const e = await denied(requestCraftMaterials(ORG, CRAFTER, 91, [81]));
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent });
        }
    });

    it('the claiming crafter only: the requester and another member are refused, nothing written', async () => {
        for (const userId of [8, 9]) {
            const e = await denied(requestCraftMaterials(ORG, { ...CRAFTER, userId }, 91, [81]));
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.ownership.denied' });
        }
        expect(h.state.writes).toBe(0);
    });

    it('only while claimed, and only for a craft with a bill', async () => {
        await expect(denied(requestCraftMaterials(ORG, CRAFTER, 92, [81]))).resolves.toMatchObject({ clientCode: 'CRAFT_NOT_CLAIMED' });
        await expect(denied(requestCraftMaterials(ORG, CRAFTER, 94, [81]))).resolves.toMatchObject({ clientCode: 'NO_BILL' });
        expect(h.state.writes).toBe(0);
    });

    it('only lines of that craft\'s bill: another org\'s craft is the cross-org denial; another blueprint\'s or another org\'s line reads as a line gone', async () => {
        const e = await denied(requestCraftMaterials(ORG, CRAFTER, 93, [84]));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        for (const lines of [[83], [84], [81, 999, 84]]) {
            await expect(denied(requestCraftMaterials(ORG, CRAFTER, 91, lines))).resolves.toMatchObject({ clientCode: 'BILL_CHANGED', httpStatus: 409, message: 'The bill of materials has changed. Review it and try again.' });
        }
        expect(h.state.writes).toBe(0);
    });

    it('refuses an empty or oversized list of lines in words', async () => {
        for (const lines of [[], 'all', [0], Array.from({ length: 31 }, (_, i) => i + 1)]) {
            await expect(denied(requestCraftMaterials(ORG, CRAFTER, 91, lines))).resolves.toMatchObject({ clientCode: 'LINES_REFUSED', httpStatus: 400 });
        }
    });

    it('short of what is free: refused with the Blocked words, nothing written', async () => {
        stockRow(602).quantity_on_hand = 0;
        const e = await denied(requestCraftMaterials(ORG, CRAFTER, 91, [81, 82]));
        expect(e).toMatchObject({ clientCode: 'BLOCKED', message: 'Blocked: needs 10 SCU Titanium the org hasn\'t got' });
        expect(h.state.writes).toBe(0);
    });

    it('the store\'s own gates: its request permission, its module, a kit suspension, a readable shelf', async () => {
        const noWh = await denied(requestCraftMaterials(ORG, { userId: 7, permissions: ['blueprint:craft', 'qm:request'] }, 91, [81]));
        expect(noWh).toBeInstanceOf(SecurityDenial);
        const noQm = await denied(requestCraftMaterials(ORG, { userId: 7, permissions: ['blueprint:craft', 'warehouse:request'] }, 91, [82]));
        expect(noQm).toBeInstanceOf(SecurityDenial);
        h.state.modules.quartermaster = false;
        await expect(denied(requestCraftMaterials(ORG, CRAFTER, 91, [82]))).resolves.toMatchObject({ clientCode: 'STORE_OFF' });
        h.state.modules.quartermaster = true;
        h.state.suspended = true;
        await expect(denied(requestCraftMaterials(ORG, CRAFTER, 91, [82]))).resolves.toMatchObject({ clientCode: 'SUSPENDED' });
        h.state.suspended = false;
        h.state.fail = { table: 'v_warehouse_stock_with_qty', op: 'select', message: 'down' };
        await expect(denied(requestCraftMaterials(ORG, CRAFTER, 91, [81]))).resolves.toMatchObject({ clientCode: 'STOCK_UNREAD' });
        expect(h.state.writes).toBe(0);
    });
});

describe('a craft released: what it has not been handed closes', () => {
    const openAsks = () => {
        h.state.rows.warehouse_requests.push(
            { id: 'wr-p', organization_id: ORG, stock_id: 601, requested_by_user_id: 7, requested_quantity: 5, status: 'pending', blueprint_request_id: 91 },
            { id: 'wr-a', organization_id: ORG, stock_id: 602, requested_by_user_id: 7, requested_quantity: 5, status: 'approved', blueprint_request_id: 91 },
            { id: 'wr-f', organization_id: ORG, stock_id: 602, requested_by_user_id: 7, requested_quantity: 5, status: 'fulfilled', blueprint_request_id: 91 },
            { id: 'wr-other', organization_id: ORG, stock_id: 602, requested_by_user_id: 7, requested_quantity: 5, status: 'pending', blueprint_request_id: 92 },
        );
        h.state.rows.quartermaster_issuances.push(
            { id: 8001, organization_id: ORG, inventory_id: 701, issued_to_user_id: 7, quantity: 1, status: 'requested', blueprint_request_id: 91 },
            { id: 8002, organization_id: ORG, inventory_id: 701, issued_to_user_id: 7, quantity: 1, status: 'active', blueprint_request_id: 91 },
            { id: 8003, organization_id: ORG, inventory_id: 701, issued_to_user_id: 7, quantity: 1, status: 'requested', blueprint_request_id: 92 },
        );
    };
    const statuses = (table: string) => Object.fromEntries(h.state.rows[table].map((r) => [r.id, r.status]));

    it('each unfulfilled ask closes through its store\'s path, its owed row resolved; what was handed over, and another craft\'s, stay', async () => {
        openAsks();
        const released = await releaseBlueprintRequest(91, 7, ORG, false);
        expect(released).toMatchObject({ status: 'open', crafterId: null, releasedCrafterId: 7 });
        expect(statuses('warehouse_requests')).toEqual({ 'wr-p': 'cancelled', 'wr-a': 'cancelled', 'wr-f': 'fulfilled', 'wr-other': 'pending' });
        expect(statuses('quartermaster_issuances')).toEqual({ 8001: 'declined', 8002: 'active', 8003: 'requested' });
        expect(h.state.rows.quartermaster_issuances[0]).toMatchObject({ decline_reason: 'The craft was released.', closed_by_user_id: 7 });
        const resolved = vi.mocked(resolveNotifications).mock.calls.map((c) => [c[0].source, c[0].sourceId, c[0].scope]);
        expect(resolved).toEqual([['warehouse', 'wr-a', 'group'], ['warehouse', 'wr-p', 'group'], ['qm', '8001', 'group']]);
        expect(h.state.broadcasts).toContainEqual({ event: 'qm:issuance_update', payload: { issuanceId: 8001 } });
    });

    it('a craft cancelled closes them the same way, in its own words: no ask waits on a craft that is gone', async () => {
        openAsks();
        await cancelBlueprintRequest(91, 9, ORG, true, 'No longer needed');
        expect(statuses('warehouse_requests')).toEqual({ 'wr-p': 'cancelled', 'wr-a': 'cancelled', 'wr-f': 'fulfilled', 'wr-other': 'pending' });
        expect(statuses('quartermaster_issuances')).toEqual({ 8001: 'declined', 8002: 'active', 8003: 'requested' });
        expect(h.state.rows.quartermaster_issuances[0]).toMatchObject({ decline_reason: 'The craft was cancelled.' });
        const resolved = vi.mocked(resolveNotifications).mock.calls.map((c) => [c[0].source, c[0].sourceId]);
        expect(resolved).toEqual([['warehouse', 'wr-a'], ['warehouse', 'wr-p'], ['qm', '8001']]);
    });

    it('a blueprint:manage holder releasing someone else\'s claim closes them too, the crafter\'s asks as the crafter\'s', async () => {
        openAsks();
        await releaseBlueprintRequest(91, 9, ORG, true);
        expect(statuses('warehouse_requests')['wr-p']).toBe('cancelled');
        expect(h.state.rows.quartermaster_issuances[0]).toMatchObject({ status: 'declined', closed_by_user_id: 9 });
        expect(vi.mocked(resolveNotifications).mock.calls[0][0].resolvedBy).toEqual({ by: 'user', userId: 9 });
    });

    it('an ask the store decided between the read and the close is left to the store: no row moved, nothing resolved', async () => {
        openAsks();
        h.state.rows.warehouse_requests = h.state.rows.warehouse_requests.filter((r) => r.id !== 'wr-a');
        const real = h.supabase.from;
        const spy = vi.spyOn(h.supabase, 'from').mockImplementation(((t: string) => {
            if (t === 'warehouse_requests' && h.state.rows.warehouse_requests.some((r) => r.id === 'wr-p' && r.status === 'pending')) {
                // The read has happened once the close is about to run: fulfil wr-p first.
                const b = real(t) as Record<string, unknown>;
                const update = b.update as (v: Row) => unknown;
                b.update = (v: Row) => { (h.state.rows.warehouse_requests.find((r) => r.id === 'wr-p') as Row).status = 'fulfilled'; return update(v); };
                return b;
            }
            return real(t);
        }) as typeof h.supabase.from);
        await releaseBlueprintRequest(91, 7, ORG, false);
        spy.mockRestore();
        expect(statuses('warehouse_requests')['wr-p']).toBe('fulfilled');
        expect(vi.mocked(resolveNotifications).mock.calls.map((c) => c[0].sourceId)).toEqual(['8001']);
    });

    it('a kit request the armoury issued between the read and the close is left to it: no row moved, nothing resolved', async () => {
        const row: Row = { id: 8001, organization_id: ORG, inventory_id: 701, issued_to_user_id: 7, quantity: 1, status: 'requested', blueprint_request_id: 91 };
        h.state.rows.quartermaster_issuances.push(row);
        const real = h.supabase.from;
        const spy = vi.spyOn(h.supabase, 'from').mockImplementation(((t: string) => {
            const b = real(t) as Record<string, unknown>;
            if (t === 'quartermaster_issuances') {
                const update = b.update as (v: Row) => unknown;
                b.update = (v: Row) => { row.status = 'active'; return update(v); };
            }
            return b;
        }) as typeof h.supabase.from);
        await releaseBlueprintRequest(91, 7, ORG, false);
        spy.mockRestore();
        expect(row.status).toBe('active');
        expect(resolveNotifications).not.toHaveBeenCalled();
    });

    it('the release stands when a close fails: a read that fails, or one ask, is logged and the rest go on', async () => {
        openAsks();
        h.state.fail = { table: 'warehouse_requests', op: 'select', message: 'down' };
        await expect(releaseBlueprintRequest(91, 7, ORG, false)).resolves.toMatchObject({ status: 'open' });
        expect(statuses('quartermaster_issuances')[8001]).toBe('requested');
        expect(resolveNotifications).not.toHaveBeenCalled();
        // One ask failing leaves it open and unresolved; the others still close.
        Object.assign(h.state.rows.blueprint_requests.find((r) => r.id === 91) as Row, { status: 'claimed', crafter_id: 7 });
        h.state.fail = { table: 'warehouse_requests', op: 'update', message: 'down' };
        await expect(releaseBlueprintRequest(91, 7, ORG, false)).resolves.toMatchObject({ status: 'open' });
        expect(statuses('warehouse_requests')).toMatchObject({ 'wr-a': 'approved', 'wr-p': 'cancelled' });
        expect(statuses('quartermaster_issuances')[8001]).toBe('declined');
        expect(vi.mocked(resolveNotifications).mock.calls.map((c) => c[0].sourceId)).toEqual(['wr-p', '8001']);
    });

    it('then a second crafter asks anew: what the first was handed still counts against the bill', async () => {
        h.state.rows.warehouse_requests.push(
            { id: 'wr-f', organization_id: ORG, stock_id: 602, requested_by_user_id: 7, requested_quantity: 10, status: 'fulfilled', blueprint_request_id: 91 },
            { id: 'wr-p', organization_id: ORG, stock_id: 602, requested_by_user_id: 7, requested_quantity: 30, status: 'pending', blueprint_request_id: 91 },
        );
        await releaseBlueprintRequest(91, 7, ORG, false);
        Object.assign(h.state.rows.blueprint_requests.find((r) => r.id === 91) as Row, { status: 'claimed', crafter_id: 9, blueprint_id: 61 });
        const out = await requestCraftMaterials(ORG, { ...CRAFTER, userId: 9 }, 91, [81]);
        expect(out.asks.reduce((n, a) => n + a.quantity, 0)).toBe(30);
    });
});

describe('the handlers: the owed row, and a Client keeps Craftable only', () => {
    const actor = (over: Record<string, unknown> = {}) => ({ organizationId: ORG, userId: 7, user: { roleId: 913, permissions: CRAFTER.permissions }, ...over });

    it('each ask raises its store\'s owed row, as the store\'s own request does', async () => {
        await blueprintActions['blueprint:request_materials']({ ...actor(), requestId: 91, lineIds: [81, 82] });
        const calls = vi.mocked(sendPushToPermission).mock.calls;
        expect(calls.map((c) => c[0])).toEqual(['warehouse:manage', 'qm:manage']);
        const wr = h.state.rows.warehouse_requests[0];
        const qi = h.state.rows.quartermaster_issuances[0];
        expect(calls[0][1]).toMatchObject({ notice: { kind: 'action', source: 'warehouse', sourceId: String(wr.id), excludeUserIds: [7] } });
        expect(calls[1][1]).toMatchObject({ notice: { kind: 'action', source: 'qm', sourceId: String(qi.id), excludeUserIds: [7] } });
    });

    it('a Client, even with a custom grant, is refused all four by role id; nothing written or read', async () => {
        const client = actor({ user: { roleId: 911, permissions: ['blueprint:view', 'blueprint:request', 'blueprint:register', 'blueprint:craft', 'blueprint:manage'] } });
        const calls = [
            () => blueprintActions['blueprint:set_materials']({ ...client, blueprintId: 61, lines: [] }),
            () => blueprintActions['blueprint:get_materials']({ ...client, blueprintId: 61 }),
            () => blueprintActions['blueprint:craft_materials']({ ...client, requestId: 91 }),
            () => blueprintActions['blueprint:request_materials']({ ...client, requestId: 91, lineIds: [81] }),
        ];
        for (const call of calls) {
            const e = await denied(call());
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.role.denied' });
        }
        expect(h.state.writes).toBe(0);
        expect(billOf(61)).toHaveLength(2);
    });

    it('the dispatcher: each sits on its plan permission and is denied to the Client role by id', async () => {
        const { fullPermissionMap, CLIENT_DENIED_ACTIONS } = await import('../api/services');
        expect({
            set: fullPermissionMap['blueprint:set_materials'],
            get: fullPermissionMap['blueprint:get_materials'],
            card: fullPermissionMap['blueprint:craft_materials'],
            ask: fullPermissionMap['blueprint:request_materials'],
        }).toEqual({ set: 'blueprint:register', get: 'blueprint:view', card: 'blueprint:craft', ask: 'blueprint:craft' });
        for (const a of ['blueprint:set_materials', 'blueprint:get_materials', 'blueprint:craft_materials', 'blueprint:request_materials']) {
            expect(CLIENT_DENIED_ACTIONS.has(a)).toBe(true);
        }
        expect(CLIENT_DENIED_ACTIONS.has('blueprint:list_craftable')).toBe(false);
    });
});
