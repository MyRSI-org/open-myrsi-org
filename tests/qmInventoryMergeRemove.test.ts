import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Quartermaster armoury de-dup / remove-with-merge (Bug 2)
// =============================================================================
// Pins the behaviour of the two new inventory paths:
//   * createInventoryItem CONSOLIDATES into an identical non-archived entry
//     (same catalog/custom_name + location + condition) instead of inserting a
//     duplicate row — the "2× JS-400, can't merge" fix.
//   * removeInventoryItem is BOLA-guarded (foreign-org target → SecurityDenial),
//     blocks while outstanding issuances exist, is idempotent on an already
//     archived row, and otherwise hands the atomic move+archive to the
//     qm_merge_and_archive RPC.
//
// Behaviour-true Supabase stub (same shape as crossOrgFkValidation.test.ts) with
// added .neq() filtering and an .rpc() recorder.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        touched: {} as Record<string, number>,
        rpcCalls: [] as Array<{ name: string; params: unknown }>,
        rpcResult: null as unknown,
        // Each table asked of, in order, and each rpc by its name.
        reads: [] as string[],
        // An insert kept (so a second writer's look finds it), the lease keys asked for, and a lease that is busy.
        persistInserts: false,
        leaseKeys: [] as string[],
        leaseBusy: false,
        leaseUnavailable: false,
    };

    type Pred = { op: 'eq' | 'neq' | 'in' | 'is'; col: string; val: unknown };
    const matches = (r: Record<string, unknown>, preds: Pred[]) => preds.every(p => {
        if (p.op === 'eq') return String(r[p.col]) === String(p.val);
        if (p.op === 'neq') return String(r[p.col]) !== String(p.val);
        if (p.op === 'in') return (p.val as unknown[]).map(String).includes(String(r[p.col]));
        // 'is'
        return p.val === null ? (r[p.col] === null || r[p.col] === undefined) : r[p.col] === p.val;
    });

    function makeBuilder(table: string) {
        state.reads.push(table);
        const preds: Pred[] = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let insertRows: Array<Record<string, unknown>> = [];
        let countMode = false;

        const settle = (): Array<Record<string, unknown>> => {
            if (verb === 'insert') {
                state.touched[table] = (state.touched[table] || 0) + insertRows.length;
                const made = insertRows.map((r, i) => ({ id: 1000 + (state.rows[table]?.length ?? 0) + i, created_at: '2026-01-01T00:00:00Z', is_archived: false, ...r }));
                if (state.persistInserts) (state.rows[table] ??= []).push(...made);
                return made;
            }
            const matched = (state.rows[table] || []).filter(r => matches(r, preds));
            if (verb === 'update' || verb === 'delete') {
                state.touched[table] = (state.touched[table] || 0) + matched.length;
            }
            return matched;
        };

        const builder: any = {
            select: (_cols?: unknown, opts?: { head?: boolean; count?: string }) => { if (opts && (opts.head || opts.count)) countMode = true; return builder; },
            insert: (rows: any) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            upsert: (rows: any) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            update: (_vals?: Record<string, unknown>) => { verb = 'update'; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            neq: (col: string, val: unknown) => { preds.push({ op: 'neq', col, val }); return builder; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return builder; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return builder; },
            not: () => builder,
            ilike: () => builder,
            order: () => builder,
            limit: () => builder,
            single: async () => ({ data: settle()[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()[0] ?? null, error: null }),
            then: (resolve: (v: { data: Array<Record<string, unknown>> | null; count?: number; error: null }) => unknown) => {
                const data = settle();
                return resolve(countMode ? { data: null, count: data.length, error: null } : { data, error: null });
            },
        };
        return builder;
    }

    const supabaseStub = {
        from: (table: string) => makeBuilder(table),
        rpc: async (name: string, params: unknown) => { state.reads.push(name); state.rpcCalls.push({ name, params }); return { data: state.rpcResult, error: null }; },
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    };
    // The short lease as a mutex per key (one holder at a time, the next waits its turn), or busy when the test says so.
    const held = new Map<string, Promise<unknown>>();
    const withShortLease = async <T,>(key: string, work: () => Promise<T>) => {
        state.leaseKeys.push(key);
        if (state.leaseUnavailable) return { held: false as const, why: 'unavailable' as const };
        if (state.leaseBusy) return { held: false as const, why: 'busy' as const };
        const run = (held.get(key) ?? Promise.resolve()).then(() => work());
        held.set(key, run.catch(() => undefined));
        return { held: true as const, value: await run };
    };
    return { state, supabaseStub, withShortLease };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: () => undefined,
}));
vi.mock('../lib/db/shortLease.js', () => ({ withShortLease: h.withShortLease }));

import { createInventoryItem, removeInventoryItem } from '../lib/db/quartermaster';

const ORG = 'org-caller';
const FOREIGN = 'org-victim';
const ACTOR = 1;

beforeEach(() => {
    h.state.rows = {};
    h.state.touched = {};
    h.state.rpcCalls = [];
    h.state.rpcResult = null;
    h.state.reads = [];
    h.state.persistInserts = false;
    h.state.leaseKeys = [];
    h.state.leaseBusy = false;
    h.state.leaseUnavailable = false;
});

describe('createInventoryItem — de-dup / consolidation', () => {
    it('folds into an identical existing entry (no new inventory row, one adjust movement, consolidated=true)', async () => {
        h.state.rows.quartermaster_inventory = [
            { id: 50, organization_id: ORG, is_archived: false, condition: 'pristine', catalog_id: null, custom_name: 'JS-400', location_id: null },
        ];
        h.state.rows.quartermaster_inventory_movements = [{ inventory_id: 50, delta: 5 }];
        // On hand is the SQL sum (v_qm_inventory_with_qty), never a JS sum over a capped read.
        h.state.rows.v_qm_inventory_with_qty = [{ id: 50, organization_id: ORG, quantity_on_hand: 5, quantity_on_issue: 0 }];

        const res = await createInventoryItem(ORG, ACTOR, { customName: 'JS-400', initialQuantity: 3 });

        expect(res.consolidated).toBe(true);
        expect(res.id).toBe(50);
        // No NEW inventory header row was inserted...
        expect(h.state.touched.quartermaster_inventory || 0).toBe(0);
        // ...only the consolidating movement.
        expect(h.state.touched.quartermaster_inventory_movements).toBe(1);
        // Reported on-hand reflects the existing ledger (5 seeded).
        expect(res.quantityOnHand).toBe(5);
    });

    it('creates a fresh row when nothing identical exists (consolidated=false)', async () => {
        const res = await createInventoryItem(ORG, ACTOR, { customName: 'Novel Item', initialQuantity: 4 });

        expect(res.consolidated).toBe(false);
        expect(h.state.touched.quartermaster_inventory).toBe(1);
        expect(h.state.touched.quartermaster_inventory_movements).toBe(1);
        expect(res.quantityOnHand).toBe(4);
    });

    it('does not consolidate across a different condition (distinct physical stock)', async () => {
        h.state.rows.quartermaster_inventory = [
            { id: 60, organization_id: ORG, is_archived: false, condition: 'damaged', catalog_id: null, custom_name: 'JS-400', location_id: null },
        ];
        const res = await createInventoryItem(ORG, ACTOR, { customName: 'JS-400', condition: 'pristine', initialQuantity: 2 });
        expect(res.consolidated).toBe(false);
        expect(h.state.touched.quartermaster_inventory).toBe(1);
    });
});

describe('The look and the write of a line take turns per identity', () => {
    it('two adds of a new item at once make one line: the second finds the first (consolidated), never a twin', async () => {
        h.state.persistInserts = true;
        const [a, b] = await Promise.all([
            createInventoryItem(ORG, ACTOR, { customName: 'Novel Item', initialQuantity: 1 }),
            createInventoryItem(ORG, ACTOR, { customName: 'Novel Item', initialQuantity: 1 }),
        ]);
        expect(h.state.touched.quartermaster_inventory).toBe(1);
        expect([a.consolidated, b.consolidated].sort()).toEqual([false, true]);
        expect(a.id).toBe(b.id);
        // One key per identity, scoped to the org, never the raw name (a long custom name cannot overflow the lease's key).
        expect(new Set(h.state.leaseKeys).size).toBe(1);
        expect(h.state.leaseKeys[0]).toMatch(/^qm-line:org-caller:[0-9a-f]{32}$/);
    });

    it('another condition is another identity: its own turn', async () => {
        await createInventoryItem(ORG, ACTOR, { customName: 'Novel Item', condition: 'pristine', initialQuantity: 1 });
        await createInventoryItem(ORG, ACTOR, { customName: 'Novel Item', condition: 'damaged', initialQuantity: 1 });
        expect(new Set(h.state.leaseKeys).size).toBe(2);
    });

    it('a turn that could not be had refuses in words, 409 LINE_BUSY, and nothing is written', async () => {
        h.state.leaseBusy = true;
        await expect(createInventoryItem(ORG, ACTOR, { customName: 'Novel Item', initialQuantity: 4 })).rejects.toMatchObject({
            clientCode: 'LINE_BUSY', httpStatus: 409, message: 'That line is being changed just now. Try again.',
        });
        expect(h.state.touched.quartermaster_inventory ?? 0).toBe(0);
        expect(h.state.touched.quartermaster_inventory_movements ?? 0).toBe(0);
    });

    it('a turn that could not be asked for says so, 503 LINE_UNCHECKED, never busy, and nothing is written', async () => {
        h.state.leaseUnavailable = true;
        await expect(createInventoryItem(ORG, ACTOR, { customName: 'Novel Item', initialQuantity: 4 })).rejects.toMatchObject({
            clientCode: 'LINE_UNCHECKED', httpStatus: 503, message: 'That stock could not be saved just now. Try again.',
        });
        expect(h.state.touched.quartermaster_inventory ?? 0).toBe(0);
        expect(h.state.touched.quartermaster_inventory_movements ?? 0).toBe(0);
    });
});

describe('removeInventoryItem — guards + atomic dispatch', () => {
    it('refuses a foreign-org target (SecurityDenial, no RPC)', async () => {
        h.state.rows.quartermaster_inventory = [{ id: 10, organization_id: FOREIGN, is_archived: false }];
        await expect(removeInventoryItem(ORG, ACTOR, 10)).rejects.toThrow(/does not belong to this organization/i);
        expect(h.state.rpcCalls.length).toBe(0);
    });

    it('blocks while outstanding issuances exist (no RPC)', async () => {
        h.state.rows.quartermaster_inventory = [
            { id: 10, organization_id: ORG, is_archived: false, catalog_id: null, custom_name: 'JS-400', location_id: null, condition: 'pristine' },
        ];
        h.state.rows.quartermaster_issuances = [{ id: 1, organization_id: ORG, inventory_id: 10, status: 'active' }];
        await expect(removeInventoryItem(ORG, ACTOR, 10)).rejects.toThrow(/outstanding issuances/i);
        expect(h.state.rpcCalls.length).toBe(0);
    });

    it('Refuses in words while a Marketplace sale holds units of it (no RPC, nothing moved to the sibling)', async () => {
        h.state.rows.quartermaster_inventory = [
            { id: 10, organization_id: ORG, is_archived: false, catalog_id: null, custom_name: 'JS-400', location_id: null, condition: 'pristine' },
            { id: 11, organization_id: ORG, is_archived: false, catalog_id: null, custom_name: 'JS-400', location_id: null, condition: 'pristine' },
        ];
        h.state.rows.v_qm_inventory_with_qty = [{ id: 10, organization_id: ORG, quantity_on_hand: 5, quantity_on_issue: 0, quantity_held: 2 }];
        await expect(removeInventoryItem(ORG, ACTOR, 10)).rejects.toMatchObject({
            clientCode: 'HELD_FOR_BUYER', httpStatus: 409, message: 'Some of this is sold and held for a buyer.',
        });
        expect(h.state.rpcCalls.length).toBe(0);
        // Nothing held: the same line archives into its sibling as before.
        h.state.rows.v_qm_inventory_with_qty = [{ id: 10, organization_id: ORG, quantity_on_hand: 5, quantity_on_issue: 0, quantity_held: 0 }];
        h.state.rpcResult = { archived: true, merged: true, movedQuantity: 5, siblingId: 11 };
        await expect(removeInventoryItem(ORG, ACTOR, 10)).resolves.toMatchObject({ merged: true, siblingId: 11 });
        expect(h.state.rpcCalls.map((c) => c.name)).toEqual(['qm_merge_and_archive']);
    });

    it('076: refuses a line below zero in words, a twin beside it or none (no RPC); counted to none it goes', async () => {
        const line = { organization_id: ORG, is_archived: false, catalog_id: null, custom_name: 'JS-400', location_id: null, condition: 'pristine' };
        for (const lines of [[{ id: 10, ...line }, { id: 11, ...line }], [{ id: 10, ...line }]]) {
            h.state.rows.quartermaster_inventory = lines;
            h.state.rows.v_qm_inventory_with_qty = [{ id: 10, organization_id: ORG, quantity_on_hand: -3, quantity_on_issue: 0, quantity_held: 0 }];
            await expect(removeInventoryItem(ORG, ACTOR, 10)).rejects.toMatchObject({
                clientCode: 'BELOW_ZERO', httpStatus: 409, message: 'This line is below zero. Count it first.',
            });
        }
        expect(h.state.rpcCalls).toEqual([]);
        h.state.rows.v_qm_inventory_with_qty = [{ id: 10, organization_id: ORG, quantity_on_hand: 0, quantity_on_issue: 0, quantity_held: 0 }];
        await expect(removeInventoryItem(ORG, ACTOR, 10)).resolves.toMatchObject({ archived: true });
        expect(h.state.rpcCalls.map((c) => c.name)).toEqual(['qm_merge_and_archive']);
    });

    it('076: the figures are read last, straight before the move, so a line that fell below zero during the earlier looks is refused', async () => {
        h.state.rows.quartermaster_inventory = [
            { id: 10, organization_id: ORG, is_archived: false, catalog_id: null, custom_name: 'JS-400', location_id: null, condition: 'pristine' },
        ];
        h.state.rows.v_qm_inventory_with_qty = [{ id: 10, organization_id: ORG, quantity_on_hand: 2, quantity_on_issue: 0, quantity_held: 0 }];
        await removeInventoryItem(ORG, ACTOR, 10);
        const move = h.state.reads.indexOf('qm_merge_and_archive');
        expect(h.state.reads[move - 1]).toBe('v_qm_inventory_with_qty');
    });

    it('is an idempotent no-op on an already archived row (no RPC)', async () => {
        h.state.rows.quartermaster_inventory = [{ id: 10, organization_id: ORG, is_archived: true }];
        const res = await removeInventoryItem(ORG, ACTOR, 10);
        expect(res).toEqual({ archived: true, merged: false, siblingId: null, movedQuantity: 0 });
        expect(h.state.rpcCalls.length).toBe(0);
    });

    it('hands the move+archive to qm_merge_and_archive with the server-derived sibling', async () => {
        h.state.rows.quartermaster_inventory = [
            { id: 10, organization_id: ORG, is_archived: false, catalog_id: null, custom_name: 'JS-400', location_id: null, condition: 'pristine' },
            { id: 11, organization_id: ORG, is_archived: false, catalog_id: null, custom_name: 'JS-400', location_id: null, condition: 'pristine' },
        ];
        h.state.rpcResult = { archived: true, merged: true, movedQuantity: 5, siblingId: 11 };

        const res = await removeInventoryItem(ORG, ACTOR, 10);

        expect(h.state.rpcCalls.length).toBe(1);
        expect(h.state.rpcCalls[0].name).toBe('qm_merge_and_archive');
        expect(h.state.rpcCalls[0].params).toMatchObject({ p_source_id: 10, p_sibling_id: 11, p_actor_id: ACTOR });
        expect(res).toEqual({ archived: true, merged: true, siblingId: 11, movedQuantity: 5 });
    });

    it('reports movedQuantity as a magnitude even when a negative balance is conserved', async () => {
        h.state.rows.quartermaster_inventory = [
            { id: 10, organization_id: ORG, is_archived: false, catalog_id: null, custom_name: 'JS-400', location_id: null, condition: 'pristine' },
            { id: 11, organization_id: ORG, is_archived: false, catalog_id: null, custom_name: 'JS-400', location_id: null, condition: 'pristine' },
        ];
        h.state.rpcResult = { archived: true, merged: true, movedQuantity: -3, siblingId: 11 };
        const res = await removeInventoryItem(ORG, ACTOR, 10);
        expect(res.movedQuantity).toBe(3);
        expect(res.merged).toBe(true);
    });
});
