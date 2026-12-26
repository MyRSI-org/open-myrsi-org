import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Tier A — cross-org write CRITICALs (security-review backlog)
// =============================================================================
// The server talks to Supabase with the SERVICE-ROLE key, which BYPASSES RLS,
// so the application-level org check is the ONLY tenant boundary. Two by-id
// write paths accepted a client-supplied FK VALUE without confirming it lives in
// the caller's org:
//   - adjustInventoryStock  -> qm_adjust_inventory RPC (the RPC derives org from
//     the inventory row itself, so a foreign inventoryId tampered another org's
//     stock + ledger).
//   - appointPositionHolder -> government_position_holders insert (a foreign
//     appointee user id was granted this org's position permissions + PII via the
//     holder embed).
//
// Behaviour-true stub (same shape as tests/handlerBolaScoping.test.ts): seed the
// FOREIGN row, drive the real helper, and assert it REFUSES (throws, and never
// performs the RPC / insert). A matching in-org case proves the guard doesn't
// over-block.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        inserted: {} as Record<string, Array<Record<string, unknown>>>,
        rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
    };

    function applyEq(table: string, preds: Array<[string, unknown]>): Array<Record<string, unknown>> {
        const rows = state.rows[table] || [];
        return rows.filter(r => preds.every(([col, val]) =>
            val === null ? (r[col] === null || r[col] === undefined) : String(r[col]) === String(val)));
    }

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let insertRow: Record<string, unknown> | null = null;
        let countMode = false;

        const settle = (): Array<Record<string, unknown>> => {
            if (verb === 'insert') {
                const full = {
                    id: 1, started_at: null, ended_at: null, end_reason: null,
                    created_at: '2026-01-01T00:00:00Z', ...(insertRow || {}),
                };
                state.inserted[table] = state.inserted[table] || [];
                state.inserted[table].push(full);
                return [full];
            }
            return applyEq(table, preds);
        };

        const builder: any = {
            select: (_cols?: unknown, opts?: { head?: boolean }) => { if (opts && opts.head) countMode = true; return builder; },
            insert: (row: Record<string, unknown>) => { verb = 'insert'; insertRow = row; return builder; },
            update: () => { verb = 'update'; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            is: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            in: () => builder,
            order: () => builder,
            limit: () => builder,
            single: async () => ({ data: settle()[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()[0] ?? null, error: null }),
            then: (resolve: (v: { data: unknown; count?: number; error: null }) => unknown) => {
                const matched = settle();
                return resolve(countMode ? { data: null, count: matched.length, error: null } : { data: matched, error: null });
            },
        };
        return builder;
    }

    const supabaseStub = {
        from: (table: string) => makeBuilder(table),
        rpc: async (fn: string, args: Record<string, unknown>) => { state.rpcCalls.push({ fn, args }); return { data: null, error: null }; },
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    };

    return { state, supabaseStub };
});

// lib/db/common.ts re-exports supabase + handleSupabaseError from here, so every
// lib/db/* helper (and common's broadcastToOrg) runs against this stub.
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: () => undefined,
}));

// Push fan-out is a fire-and-forget side effect — stub it so it can't reach the
// network or throw at import/runtime.
vi.mock('../lib/push.js', () => ({
    sendPushToUsers: () => undefined,
    sendPushToStaff: () => undefined,
    sendPushToCommand: () => undefined,
}));

import { adjustInventoryStock } from '../lib/db/quartermaster';
import { appointPositionHolder } from '../lib/db/government/internal';

const CALLER_ORG = 'org-caller';
const FOREIGN_ORG = 'org-victim';

beforeEach(() => {
    h.state.rows = {};
    h.state.inserted = {};
    h.state.rpcCalls = [];
});

describe('adjustInventoryStock — cross-org stock tampering (CRITICAL)', () => {
    it('refuses a foreign-org inventory id (throws, RPC never fires)', async () => {
        h.state.rows.quartermaster_inventory = [{ id: 7, organization_id: FOREIGN_ORG }];
        await expect(
            adjustInventoryStock(CALLER_ORG, 99, { inventoryId: 7, delta: -5, reason: 'loss' }),
        ).rejects.toThrow(/does not belong to this organization/i);
        expect(h.state.rpcCalls.length).toBe(0);
    });

    it('proceeds for an in-org inventory id (RPC invoked)', async () => {
        h.state.rows.quartermaster_inventory = [{ id: 7, organization_id: CALLER_ORG }];
        await adjustInventoryStock(CALLER_ORG, 99, { inventoryId: 7, delta: -5, reason: 'loss' });
        expect(h.state.rpcCalls.length).toBe(1);
        expect(h.state.rpcCalls[0].fn).toBe('qm_adjust_inventory');
        expect(h.state.rpcCalls[0].args.p_inventory_id).toBe(7);
    });
});

describe('appointPositionHolder — cross-org appointment (CRITICAL)', () => {
    it('refuses a foreign-org appointee (throws, no insert)', async () => {
        h.state.rows.government_positions = [{ id: 3, organization_id: CALLER_ORG, max_holders: 5 }];
        h.state.rows.users = [{ id: 42, organization_id: FOREIGN_ORG }];
        await expect(
            appointPositionHolder({ positionId: 3, userId: 42, appointedById: 99 }, CALLER_ORG),
        ).rejects.toThrow(/does not belong to this organization/i);
        expect((h.state.inserted.government_position_holders || []).length).toBe(0);
    });

    it('refuses a missing appointee id (throws, no insert)', async () => {
        h.state.rows.government_positions = [{ id: 3, organization_id: CALLER_ORG, max_holders: 5 }];
        await expect(
            appointPositionHolder({ positionId: 3, userId: undefined, appointedById: 99 }, CALLER_ORG),
        ).rejects.toThrow(/valid appointee/i);
        expect((h.state.inserted.government_position_holders || []).length).toBe(0);
    });

    it('proceeds for an in-org appointee (insert recorded)', async () => {
        h.state.rows.government_positions = [{ id: 3, organization_id: CALLER_ORG, max_holders: 5 }];
        h.state.rows.users = [{ id: 42, organization_id: CALLER_ORG }];
        // The seeded four: an appointment refuses while the Client role cannot be placed.
        h.state.rows.roles = ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: 10 + i, organization_id: CALLER_ORG, name, is_system: true }));
        h.state.rows.government_position_holders = [];
        const result = await appointPositionHolder({ positionId: 3, userId: 42, appointedById: 99 }, CALLER_ORG);
        const inserted = h.state.inserted.government_position_holders || [];
        expect(inserted.length).toBe(1);
        expect(inserted[0].user_id).toBe(42);
        expect(inserted[0].organization_id).toBe(CALLER_ORG);
        expect(result).not.toBeNull();
    });
});
