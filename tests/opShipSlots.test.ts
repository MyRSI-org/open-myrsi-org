import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Operation ship slots + seat assignments
// =============================================================================
// Security + capacity invariants for the slot db layer (lib/db/ops.ts):
//  - addShipSlot rejects a parent_slot_id from another op + an unknown ship id.
//  - Seating someone (opSeats) fails closed on a foreign target user and a
//    foreign slot, maps 015's refusals to words, and refuses deleting a held
//    seat. Capacity and one-seat-each are the DATABASE's (015, proven on
//    PGlite/Postgres).
// Behaviour-true Supabase stub (extends the tests/crossOrgFkValidation.test.ts
// shape with insert/upsert capture + count).

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        touched: {} as Record<string, number>,
        lastInsert: {} as Record<string, Array<Record<string, unknown>>>,
        lastUpdate: {} as Record<string, Record<string, unknown>>,
        rpcs: [] as Array<{ fn: string; args: Record<string, unknown> }>,
        rpc: { data: null as unknown, error: null as unknown },
    };

    type Pred = { op: 'eq' | 'in' | 'is'; col: string; val: unknown };
    const matches = (r: Record<string, unknown>, preds: Pred[]) => preds.every(p => {
        if (p.op === 'eq') return String(r[p.col]) === String(p.val);
        if (p.op === 'in') return (p.val as unknown[]).map(String).includes(String(r[p.col]));
        return p.val === null ? (r[p.col] === null || r[p.col] === undefined) : r[p.col] === p.val;
    });

    function makeBuilder(table: string) {
        const preds: Pred[] = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let insertRows: Array<Record<string, unknown>> = [];
        let countMode = false;
        const settle = (): Array<Record<string, unknown>> => {
            if (verb === 'insert') {
                state.touched[table] = (state.touched[table] || 0) + insertRows.length;
                state.lastInsert[table] = insertRows;
                return insertRows.map((r, i) => ({ id: 5000 + i, created_at: '2026-01-01T00:00:00Z', ...r }));
            }
            const matched = (state.rows[table] || []).filter(r => matches(r, preds));
            if (verb === 'update' || verb === 'delete') state.touched[table] = (state.touched[table] || 0) + matched.length;
            return matched;
        };
        const builder: any = {
            select: (_cols?: unknown, opts?: { head?: boolean; count?: string }) => { if (opts && (opts.head || opts.count)) countMode = true; return builder; },
            insert: (rows: unknown) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows as Array<Record<string, unknown>> : [rows as Record<string, unknown>]; return builder; },
            upsert: (rows: unknown) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows as Array<Record<string, unknown>> : [rows as Record<string, unknown>]; return builder; },
            update: (vals?: Record<string, unknown>) => { verb = 'update'; if (vals) state.lastUpdate[table] = vals; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return builder; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return builder; },
            not: () => builder,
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
        rpc: async (fn: string, args: Record<string, unknown>) => { state.rpcs.push({ fn, args }); return state.rpc; },
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    };
    return { state, supabaseStub };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
}));
vi.mock('../lib/push.js', () => ({
    sendPushToUsers: () => undefined,
    sendPushToStaff: () => undefined,
    sendPushToCommand: () => undefined,
    sendPushToPermission: () => undefined,
}));
// "Can they open operations" is the gate's answer (lib/db/permissionHolders.ts, proven in its own suite):
// here every member can, but the ids in `cantOpen` (a Client, or a role without operations:view).
const hp = vi.hoisted(() => ({ cantOpen: [] as number[], asked: [] as Array<{ org: string; id: number; perm: string }> }));
vi.mock('../lib/db/permissionHolders', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (org: string, id: number, perm: string) => { hp.asked.push({ org, id, perm }); return !hp.cantOpen.includes(id); },
}));

import { addShipSlot, planOperationElements, updateShipSlot } from '../lib/db/ops';
import { validateTemplatePayload } from '../lib/operation-template-validate';
import { SEAT_ROLE_TOO_LONG_WORDS } from '../lib/operations/splitBasis';
import { assertSeatableMember, takeSeat, assertSlotNotHeld } from '../lib/db/opSeats';

const ORG = 'org-host';
const FOREIGN = 'org-foreign';
const OP = 'op-1';
const SLOT = 42;
const TARGET = 7;
const ACTOR = 1;
const OTHER = 9;

beforeEach(() => {
    h.state.rows = {};
    h.state.touched = {};
    h.state.lastInsert = {};
    h.state.lastUpdate = {};
    h.state.rpcs = [];
    h.state.rpc = { data: null, error: null };
    // Op owned by the caller's org (verifyOperationAccess direct-access path).
    h.state.rows.operations = [{ id: OP, organization_id: ORG, is_joint: false }];
    h.state.rows.operation_allied_orgs = [];
    hp.cantOpen = [];
    hp.asked = [];
});

/** The write guard's verdict, as assign_slot passes it (memberSeesOperation as the roster). */
const sees = async (): Promise<boolean> => true;

describe('a seat\'s role past its bound is refused in words, never cut', () => {
    const LONG = 'PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP';
    it('addShipSlot and updateShipSlot refuse it, nothing written; 40 passes', async () => {
        await expect(addShipSlot(OP, { label: 'Pilot seat', seatRole: LONG })).rejects.toThrow(SEAT_ROLE_TOO_LONG_WORDS);
        await expect(updateShipSlot(1, { seatRole: LONG }, OP, ORG)).rejects.toThrow(SEAT_ROLE_TOO_LONG_WORDS);
        expect(h.state.touched.operation_ship_slots || 0).toBe(0);
        await addShipSlot(OP, { label: 'Pilot seat', seatRole: LONG.slice(1) });
        expect(h.state.lastInsert.operation_ship_slots[0].seat_role).toBe(LONG.slice(1));
    });
    it('counts what would be stored: a tag the server strips is not counted', async () => {
        await addShipSlot(OP, { label: 'Pilot seat', seatRole: `<b>${LONG.slice(1)}</b>` });
        expect(h.state.lastInsert.operation_ship_slots[0].seat_role).toBe(LONG.slice(1));
    });
    it('an order\'s elements and a template refuse it too', () => {
        const elements = [{ label: 'Nightjar', seats: [{ label: 'Seat 1', role: LONG }] }];
        expect(() => planOperationElements(elements)).toThrow(SEAT_ROLE_TOO_LONG_WORDS);
        expect(() => validateTemplatePayload({ phases: [], elements })).toThrow(SEAT_ROLE_TOO_LONG_WORDS);
    });
});

describe('addShipSlot — FK guards (no verifyOperationAccess; the handler does that)', () => {
    it('rejects a parent_slot_id belonging to another operation', async () => {
        h.state.rows.operation_ship_slots = [{ id: 99, operation_id: 'other-op', capacity: 1 }];
        await expect(addShipSlot(OP, { label: 'Captain', parentSlotId: 99 })).rejects.toThrow(/does not belong to this operation/i);
        expect(h.state.touched.operation_ship_slots || 0).toBe(0);
    });

    it('rejects an unknown ship id', async () => {
        await expect(addShipSlot(OP, { label: 'Perseus', shipId: 12345 })).rejects.toThrow("That ship is not in the catalogue.");
        expect(h.state.touched.operation_ship_slots || 0).toBe(0);
    });

    it('inserts a valid ship/slot', async () => {
        await addShipSlot(OP, { label: 'Perseus', capacity: 6 });
        expect(h.state.touched.operation_ship_slots).toBe(1);
        expect(h.state.lastInsert.operation_ship_slots[0]).toMatchObject({ operation_id: OP, label: 'Perseus', capacity: 6 });
    });

    it('rejects adding a seat under a ship that already has assigned members', async () => {
        h.state.rows.operation_ship_slots = [{ id: SLOT, operation_id: OP, parent_slot_id: null, capacity: 6 }];
        h.state.rows.operation_slot_assignments = [{ id: 1, operation_id: OP, slot_id: SLOT, user_id: OTHER, status: 'assigned' }];
        await expect(addShipSlot(OP, { label: 'Captain', parentSlotId: SLOT })).rejects.toThrow(/remove assigned members/i);
        expect(h.state.touched.operation_ship_slots || 0).toBe(0);
    });

    it('rejects nesting a seat under another seat (max depth 2)', async () => {
        h.state.rows.operation_ship_slots = [
            { id: SLOT, operation_id: OP, parent_slot_id: null, capacity: 1 },
            { id: 100, operation_id: OP, parent_slot_id: SLOT, capacity: 1 },
        ];
        await expect(addShipSlot(OP, { label: 'x', parentSlotId: 100 })).rejects.toThrow(/seats can only be added to a ship/i);
    });
});

// The commander's override is operation:assign_slot → lib/db/opSeats.ts. The seat call is 015's
// operation_take_seat — the DATABASE holds capacity (the trigger) and one seat each (the unique index);
// that SQL is proven on PGlite and real Postgres 17/18 (the slice-1 harness). What is pinned here is the
// server's half: who may be seated (BOLA), the call's arguments, and the refusals in words. A hull is no
// longer a seat field (bring_hull books it through fleet_bookings); applying for a seat is retired.
describe("the commander's override — who may be seated (org-scope, BOLA)", () => {
    it('refuses a target user from a foreign org, before any seat call', async () => {
        h.state.rows.users = [{ id: TARGET, organization_id: FOREIGN, deleted_at: null }];
        await expect(assertSeatableMember(OP, ORG, TARGET, sees)).rejects.toThrow("They aren't in an org on this operation.");
        expect(h.state.rpcs).toEqual([]);
    });

    it("refuses a PENDING ally's member and seats an ACCEPTED ally's", async () => {
        h.state.rows.users = [{ id: TARGET, organization_id: 'org-pending', deleted_at: null }, { id: OTHER, organization_id: 'org-ally', deleted_at: null }];
        // The ally's system roles (the guest org's Client check reads them by id and fails closed without them).
        h.state.rows.roles = ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, k) => ({ id: 800 + k, organization_id: 'org-ally', name, is_system: true }));
        h.state.rows.operation_allied_orgs = [
            { operation_id: OP, organization_id: 'org-pending', accepted: false },
            { operation_id: OP, organization_id: 'org-ally', accepted: true },
        ];
        await expect(assertSeatableMember(OP, ORG, TARGET, sees)).rejects.toThrow("They aren't in an org on this operation.");
        await expect(assertSeatableMember(OP, ORG, OTHER, sees)).resolves.toEqual({ userId: OTHER, organizationId: 'org-ally' });
        // Asked in the member's OWN org (an ally's member holds operations:view there, not in the host's).
        expect(hp.asked).toEqual([{ org: 'org-ally', id: OTHER, perm: 'operations:view' }]);
    });

    it('refuses a deleted member and a non-id', async () => {
        h.state.rows.users = [{ id: TARGET, organization_id: ORG, deleted_at: '2026-01-01T00:00:00Z' }];
        await expect(assertSeatableMember(OP, ORG, TARGET, sees)).rejects.toThrow("They aren't in an org on this operation.");
        await expect(assertSeatableMember(OP, ORG, '7; drop', sees)).rejects.toThrow("They aren't in an org on this operation.");
    });

    it('refuses, in one sentence each, a member who cannot open operations and one the operation would stay hidden from', async () => {
        h.state.rows.users = [{ id: TARGET, organization_id: ORG, deleted_at: null }];
        hp.cantOpen = [TARGET];
        await expect(assertSeatableMember(OP, ORG, TARGET, sees)).rejects.toMatchObject({
            clientCode: 'SEAT_MEMBER', httpStatus: 409, message: "They can't open operations, so they couldn't see their seat.",
        });
        hp.cantOpen = [];
        const seen: Array<[number, string]> = [];
        await expect(assertSeatableMember(OP, ORG, TARGET, async (id, org) => { seen.push([id, org]); return false; })).rejects.toMatchObject({
            clientCode: 'SEAT_MEMBER', httpStatus: 409, message: "They can't open this operation, so they couldn't see their seat.",
        });
        expect(seen).toEqual([[TARGET, ORG]]);
        expect(h.state.rpcs).toEqual([]);
    });
});

describe("the seat call — 015's function, the host org, the officer as the actor", () => {
    it('passes the host org, the operation, the slot, the member and the actor, and nothing else', async () => {
        h.state.rpc = { data: [{ slot_id: SLOT, moved_from: 3 }], error: null };
        await expect(takeSeat(ORG, OP, String(SLOT), TARGET, ACTOR)).resolves.toEqual({ slotId: SLOT, movedFrom: 3 });
        expect(h.state.rpcs).toEqual([{ fn: 'operation_take_seat', args: { p_org: ORG, p_op: OP, p_slot: SLOT, p_user: TARGET, p_actor: ACTOR } }]);
    });

    it('refuses a slot that is not a positive integer before any call', async () => {
        for (const bad of [0, -1, 1.5, 'x', null, undefined]) {
            await expect(takeSeat(ORG, OP, bad, TARGET, ACTOR)).rejects.toThrow('Pick a seat.');
        }
        expect(h.state.rpcs).toEqual([]);
    });

    it("answers the database's refusals in words, with a code the client branches on", async () => {
        const cases: Array<[{ code: string; message: string }, string, string]> = [
            [{ code: 'P0001', message: 'seat_full' }, 'That seat was just taken.', 'SEAT_FULL'],
            [{ code: 'P0001', message: 'seat_is_ship' }, 'Pick a seat, not the ship.', 'SEAT_IS_SHIP'],
            [{ code: '23505', message: 'duplicate key value violates unique constraint "operation_slot_assignments_one_seat"' }, 'You already hold a seat on this operation.', 'SEAT_ONE_EACH'],
            [{ code: 'P0001', message: 'op_concluded' }, 'That operation has concluded.', 'OP_CONCLUDED'],
        ];
        for (const [error, words, code] of cases) {
            h.state.rpc = { data: null, error };
            await expect(takeSeat(ORG, OP, SLOT, TARGET, ACTOR)).rejects.toMatchObject({ message: words, clientCode: code, httpStatus: 409 });
        }
    });

    it('a slot from another operation (or another org) is a cross-org refusal, never a seat', async () => {
        for (const message of ['seat_missing', 'op_missing']) {
            h.state.rpc = { data: null, error: { code: 'P0001', message } };
            await expect(takeSeat(ORG, OP, SLOT, TARGET, ACTOR)).rejects.toMatchObject({
                name: 'SecurityDenial', message: "That seat isn't on this operation.", auditEvent: 'authz.cross_org.denied',
            });
        }
    });

    it('an unmodelled database error is not swallowed as a refusal', async () => {
        h.state.rpc = { data: null, error: { code: '40P01', message: 'deadlock detected' } };
        await expect(takeSeat(ORG, OP, SLOT, TARGET, ACTOR)).rejects.toMatchObject({ code: '40P01' });
    });
});

describe('deleting a seat members hold is refused', () => {
    it('counts the holds on the slot and its seats, and refuses in words', async () => {
        h.state.rows.operation_ship_slots = [
            { id: SLOT, operation_id: OP, parent_slot_id: null },
            { id: 100, operation_id: OP, parent_slot_id: SLOT },
        ];
        h.state.rows.operation_slot_assignments = [
            { id: 1, operation_id: OP, slot_id: 100, user_id: OTHER, status: 'assigned' },
            { id: 2, operation_id: OP, slot_id: SLOT, user_id: TARGET, status: 'assigned' },
            { id: 3, operation_id: OP, slot_id: 100, user_id: ACTOR, status: 'applied' },
        ];
        await expect(assertSlotNotHeld(OP, SLOT)).rejects.toMatchObject({ message: '2 people hold seats here. Move them first.', clientCode: 'SEAT_HELD' });
        h.state.rows.operation_slot_assignments = [];
        await expect(assertSlotNotHeld(OP, SLOT)).resolves.toBeUndefined();
    });
});
