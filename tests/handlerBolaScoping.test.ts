import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// By-id BOLA regression suite
// =============================================================================
//
// The server talks to Supabase with the SERVICE-ROLE key, which BYPASSES RLS.
// That makes the application-level WHERE predicate (`.eq('organization_id', ...)`
// or, for the org-id-less operation-child tables, `.eq('operation_id', ...)`)
// the ONLY tenant boundary on a by-id mutation. A by-id UPDATE/DELETE that
// matches on the child `id` ALONE will happily mutate a row belonging to
// another org if an attacker passes a foreign child id past the action-layer
// `verifyOperationAccess` / org check (BOLA).
//
// This suite is BEHAVIOUR-TRUE, not string-matching: the supabase stub keeps a
// tiny in-memory table and actually applies the accumulated `.eq()` predicates
// as a WHERE clause (see `applyEq` below). Each case seeds ONE stored row whose
// scope (organization_id / operation_id) does NOT match the caller's scope, then
// drives the real db helper. A correctly-scoped helper produces a WHERE that the
// foreign row fails → 0 rows touched (refusal). A helper that scopes by `id`
// alone matches the foreign row → 1 row mutated. We assert the count of rows the
// verb actually touched.
//
// `tests/deleteOrgScoping` / `tests/orgScopeReadFailClosed` only cover the
// *missing-org* (undefined → throw) class; this covers the *wrong-org* (a real,
// foreign org/op id is supplied) class.
//
// The 5 operation sub-resource UPDATEs were a KNOWN, DELIBERATE bug pinned with
// `it.fails(...)` until Phase 2 threaded `operationId` into them; the pins were
// flipped to plain `it(...)` with the fix and now guard against regression.

// -----------------------------------------------------------------------------
// Recording / filtering supabase stub
// -----------------------------------------------------------------------------
// One `.from(table)` starts a fresh operation builder. The builder accumulates
// `.eq(col, val)` predicates and a verb (update/delete/select). The terminal
// await (or `.single()`/`.maybeSingle()`) applies the predicates as a WHERE over
// the seeded rows for that table and reports how many rows the verb touched into
// the shared `h.state.touched` ledger, keyed by table.

// Everything the hoisted vi.mock factory closes over must itself be hoisted, so
// the recording stub + shared state live in a vi.hoisted block (mirrors the
// `h = vi.hoisted(...)` pattern in tests/queryAuthGate.test.ts).
const h = vi.hoisted(() => {
    const state = {
        // Seeded "stored" rows per table. Each case seeds exactly the foreign row.
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        // How many rows each verb actually MUTATED (update/delete), keyed by table.
        // A scoped helper that refuses the foreign row leaves this at 0.
        touched: {} as Record<string, number>,
    };

    function applyEq(table: string, preds: Array<[string, unknown]>): Array<Record<string, unknown>> {
        const rows = state.rows[table] || [];
        // Stringify both sides so a numeric child id and a string org/op id compare
        // by value (PostgREST coerces param types against the column) without the
        // lint-forbidden `==`.
        return rows.filter(r => preds.every(([col, val]) => String(r[col]) === String(val)));
    }

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        let verb: 'select' | 'update' | 'delete' | null = null;

        const settle = () => {
            const matched = applyEq(table, preds);
            if (verb === 'update' || verb === 'delete') {
                state.touched[table] = (state.touched[table] || 0) + matched.length;
            }
            // Reads return the matched rows so downstream logic (existence checks,
            // follow-up selects) sees a sane shape; mutations resolve to no data.
            return verb === 'select' ? matched : null;
        };

        const builder: any = {
            select: () => { verb = verb ?? 'select'; return builder; },
            update: () => { verb = 'update'; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            insert: () => { verb = 'select'; return builder; },
            upsert: () => { verb = 'select'; return builder; },
            eq: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            in: () => builder,
            is: () => builder,
            not: () => builder,
            ilike: (col: string, val: unknown) => { preds.push([col, String(val).toLowerCase()]); return builder; },
            order: () => builder,
            limit: () => builder,
            // Terminal single-row reads: hand back the first matched row (or null).
            single: async () => ({ data: settle()?.[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()?.[0] ?? null, error: null }),
            // Bare-await terminal (update/delete/select-list).
            then: (resolve: (v: { data: Array<Record<string, unknown>> | null; error: null }) => unknown) =>
                resolve({ data: settle(), error: null }),
        };
        return builder;
    }

    const supabaseStub = {
        from: (table: string) => makeBuilder(table),
    };

    return { state, supabaseStub };
});

// Mock the real source of the service-role client. lib/db/common.ts re-exports
// `supabase` + `handleSupabaseError` from here, so every lib/db/* helper
// runs against this stub. handleSupabaseError is
// a no-op because we never inject an error (the boundary under test is the WHERE
// predicate, not error handling).
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: () => undefined,
}));

// Push fan-out is a fire-and-forget side-effect of requests/hr updates — stub it
// so it can't reach the network or throw.
vi.mock('../lib/push.js', () => ({
    sendPushToUsers: () => undefined,
    sendPushToStaff: () => undefined,
    sendPushToCommand: () => undefined,
}));

// updateRequestStatus may dip into reputation on terminal states; the cases here
// don't, but stub defensively so an unexpected status can't pull in users.ts.
vi.mock('../lib/db/users.js', async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    adminAdjustUserReputation: () => undefined,
    promoteUserToMember: () => undefined,
}));

import {
    updateOperationPhase, updateScheduleEntry, updateOperationTask,
    updateCommandNode, updateBoardElement, deleteOperationPhase,
} from '../lib/db/ops';
import { RECORD_GONE_WORDS } from '../lib/db/recordGone';
import { updateRequestStatus } from '../lib/db/requests';
import { updateApplicationData } from '../lib/db/hr';
import { updateFleetGroup } from '../lib/db/fleet';

// The caller's scope. Every seeded row below uses the FOREIGN scope so a properly
// scoped helper's WHERE never matches it.
const CALLER_ORG = 'org-caller';
const CALLER_OP = 'op-caller';
const FOREIGN_ORG = 'org-victim';
const FOREIGN_OP = 'op-victim';

beforeEach(() => {
    h.state.rows = {};
    h.state.touched = {};
});

// -----------------------------------------------------------------------------
// Operation sub-resource UPDATEs — FIXED in Phase 2
// -----------------------------------------------------------------------------
// Phase 2 threaded operationId into these 5 helpers (required — they throw
// without it) and added `.eq('operation_id', operationId)` to the UPDATE (and
// to updateOperationPhase's completion cascades). The caller scopes to
// op-caller, the seeded row belongs to op-victim, so the WHERE never matches:
// 0 rows touched. These were `it.fails` pins while the bug existed (see git
// history) and flipped to plain `it` with the fix, per the Phase-0 contract.
describe('operation sub-resource UPDATEs refuse a foreign-op child (fixed in Phase 2)', () => {
    it('updateOperationPhase does not mutate a phase from another op', async () => {
        h.state.rows.operation_phases = [{ id: 1, operation_id: FOREIGN_OP }];
        // A write that matched no row of this operation answers the one 404, never a silent success.
        await expect(updateOperationPhase(1, { name: 'pwn' }, CALLER_OP, CALLER_ORG)).rejects.toThrow(RECORD_GONE_WORDS);
        expect(h.state.touched.operation_phases || 0).toBe(0);
    });

    it('updateOperationPhase completion cascade does not touch a foreign phase\'s children', async () => {
        // A foreign phaseId is the one 404 before any cascade, and cascade-completes nothing of another op.
        h.state.rows.operation_phases = [{ id: 1, operation_id: FOREIGN_OP }];
        h.state.rows.operation_tasks = [{ id: 11, phase_id: 1, operation_id: FOREIGN_OP, status: 'Pending' }];
        h.state.rows.operation_schedule_entries = [{ id: 12, phase_id: 1, operation_id: FOREIGN_OP, status: 'Pending' }];
        await expect(updateOperationPhase(1, { status: 'Completed' }, CALLER_OP, CALLER_ORG)).rejects.toThrow(RECORD_GONE_WORDS);
        expect(h.state.touched.operation_phases || 0).toBe(0);
        expect(h.state.touched.operation_tasks || 0).toBe(0);
        expect(h.state.touched.operation_schedule_entries || 0).toBe(0);
    });

    it('updateScheduleEntry does not mutate a schedule entry from another op', async () => {
        h.state.rows.operation_schedule_entries = [{ id: 2, operation_id: FOREIGN_OP }];
        await expect(updateScheduleEntry(2, { label: 'pwn' }, CALLER_OP, CALLER_ORG)).rejects.toThrow(RECORD_GONE_WORDS);
        expect(h.state.touched.operation_schedule_entries || 0).toBe(0);
    });

    it('updateOperationTask does not mutate a task from another op', async () => {
        h.state.rows.operation_tasks = [{ id: 3, operation_id: FOREIGN_OP }];
        await expect(updateOperationTask(3, { title: 'pwn' }, CALLER_OP, CALLER_ORG)).rejects.toThrow(RECORD_GONE_WORDS);
        expect(h.state.touched.operation_tasks || 0).toBe(0);
    });

    it('updateCommandNode does not mutate a command node from another op', async () => {
        h.state.rows.operation_command_nodes = [{ id: 4, operation_id: FOREIGN_OP }];
        await expect(updateCommandNode(4, { label: 'pwn' }, CALLER_OP, CALLER_ORG)).rejects.toThrow(RECORD_GONE_WORDS);
        expect(h.state.touched.operation_command_nodes || 0).toBe(0);
    });

    it('updateBoardElement does not mutate a board element from another op', async () => {
        h.state.rows.operation_board_elements = [{ id: 5, operation_id: FOREIGN_OP }];
        // A write that matched no row is refused in words, never a silent success.
        await expect(updateBoardElement(5, { label: 'pwn' }, CALLER_OP)).rejects.toThrow(/no longer on the board/);
        expect(h.state.touched.operation_board_elements || 0).toBe(0);
    });

    it('the 5 update helpers fail closed when operationId is missing', async () => {
        await expect(updateOperationPhase(1, { name: 'x' })).rejects.toThrow(/operationId is required/);
        await expect(updateScheduleEntry(2, { label: 'x' })).rejects.toThrow(/operationId is required/);
        await expect(updateOperationTask(3, { title: 'x' })).rejects.toThrow(/operationId is required/);
        await expect(updateCommandNode(4, { label: 'x' })).rejects.toThrow(/operationId is required/);
        await expect(updateBoardElement(5, { label: 'x' })).rejects.toThrow(/operationId is required/);
    });
});

// -----------------------------------------------------------------------------
// Control + cross-domain cases — these MUST be plain it(...) and GREEN.
// If any is red, the scoping is genuinely missing (report it, don't weaken).
// -----------------------------------------------------------------------------
describe('by-id mutations refuse a wrong-org / wrong-op target (scoped, GREEN)', () => {
    // Control: an already-FIXED operation-child sibling. deleteOperationPhase
    // requires operationId and scopes by `.eq('operation_id', op)`, so the
    // foreign-op phase is NOT matched. This proves the test harness can detect
    // a scoped vs unscoped path (it goes red if the predicate were dropped),
    // making the it.fails markers above meaningful rather than vacuous.
    it('deleteOperationPhase (fixed sibling control) does not delete a foreign-op phase', async () => {
        h.state.rows.operation_phases = [{ id: 10, operation_id: FOREIGN_OP }];
        await expect(deleteOperationPhase(10, CALLER_OP, CALLER_ORG)).rejects.toThrow(RECORD_GONE_WORDS);
        expect(h.state.touched.operation_phases || 0).toBe(0);
    });

    it('updateRequestStatus refuses a request from another org', async () => {
        // The ONE status writer now reads the row IN-ORG before the ladder guard, so
        // a foreign id is a SecurityDenial before any write; the strongest refusal
        // (zero rows touched), no longer a silent zero-row UPDATE.
        h.state.rows.service_requests = [{ id: 'req-1', organization_id: FOREIGN_ORG, status: 'Accepted' }];
        await expect(
            updateRequestStatus('req-1', 'In-Progress', 99, undefined, undefined, undefined, CALLER_ORG),
        ).rejects.toThrow(/not found or access denied/i);
        expect(h.state.touched.service_requests || 0).toBe(0);
    });

    it('updateApplicationData does not update an HR application from another org', async () => {
        h.state.rows.hr_applications = [{ id: 'app-1', organization_id: FOREIGN_ORG }];
        // The org-scoped write runs and matches no row of ours: refused as gone, never a quiet success.
        await expect(updateApplicationData('app-1', { foo: 'pwn' }, CALLER_ORG, {})).rejects.toThrow('That is no longer available.');
        expect(h.state.touched.hr_applications || 0).toBe(0);
    });

    it('updateFleetGroup does not update a fleet group from another org', async () => {
        h.state.rows.fleet_groups = [{ id: 20, organization_id: FOREIGN_ORG }];
        // Refused as a SecurityDenial, never a silent org-scoped no-op.
        await expect(updateFleetGroup(20, { name: 'pwn' }, CALLER_ORG)).rejects.toThrow('Fleet group not found.');
        expect(h.state.touched.fleet_groups || 0).toBe(0);
    });
});
