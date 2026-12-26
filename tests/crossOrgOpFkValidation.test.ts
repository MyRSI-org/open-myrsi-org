import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Operation-participant / op-child cross-org FK guards (joint-op aware)
// =============================================================================
// Operations support JOINT ops (host org + ACCEPTED allies via
// operation_allied_orgs.accepted=true), so client-supplied user/ship/unit FKs
// can't be scoped to the caller's org. verifyOperationAccess gates the CALLER's
// org but never validates the FK VALUES. These pin the new guards:
//   - addOperationParticipant: enrollee must be a member of host OR an ACCEPTED
//     ally (a pending-invite org is refused).
//   - updateOperationParticipant: target must already be a participant.
//   - join: the roster row carries no ship.
//   - tasks / command nodes: assignedUserId -> allowed-org member; assignedUnitId
//     / fleetGroupId -> HOST org only.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        touched: {} as Record<string, number>,
        inserted: {} as Record<string, Array<Record<string, unknown>>>,
        rpcs: [] as Array<{ fn: string; args: Record<string, unknown> }>,
    };
    type Pred = { op: 'eq' | 'in' | 'is' | 'notnull'; col: string; val: unknown };
    const matches = (r: Record<string, unknown>, preds: Pred[]) => preds.every(p => {
        if (p.op === 'eq') return String(r[p.col]) === String(p.val);
        if (p.op === 'in') return (p.val as unknown[]).map(String).includes(String(r[p.col]));
        if (p.op === 'notnull') return r[p.col] !== null && r[p.col] !== undefined;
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
                (state.inserted[table] ||= []).push(...insertRows);
                return insertRows.map((r, i) => ({ id: 5000 + i, created_at: '2026-01-01T00:00:00Z', ...r }));
            }
            const m = (state.rows[table] || []).filter(r => matches(r, preds));
            if (verb === 'update' || verb === 'delete') state.touched[table] = (state.touched[table] || 0) + m.length;
            return m;
        };

        const builder: any = {
            select: (_c?: unknown, opts?: { head?: boolean; count?: string }) => { if (opts && (opts.head || opts.count)) countMode = true; return builder; },
            insert: (rows: any) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            upsert: (rows: any) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            update: () => { verb = 'update'; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return builder; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return builder; },
            // `col IS NOT NULL` as PostgREST reads it (the paid marks' clear on a roster change filters on it).
            not: (col: string, op: string, val: unknown) => { if (op === 'is' && val === null) preds.push({ op: 'notnull', col, val }); return builder; },
            order: () => builder,
            limit: () => builder,
            single: async () => ({ data: settle()[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()[0] ?? null, error: null }),
            then: (resolve: (v: { data: unknown; count?: number; error: null }) => unknown) => {
                const data = settle();
                return resolve(countMode ? { data: null, count: data.length, error: null } : { data, error: null });
            },
        };
        return builder;
    }

    const supabaseStub = {
        from: (t: string) => makeBuilder(t),
        // Leaving the roster releases the seat through 015's operation_leave_seat (no seat here).
        rpc: async (fn: string, args: Record<string, unknown>) => { state.rpcs.push({ fn, args }); return { data: null, error: null }; },
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    };
    return { state, supabaseStub };
});

vi.mock('../lib/supabaseServer.js', () => ({ supabase: h.supabaseStub, handleSupabaseError: () => undefined }));
vi.mock('../lib/cache.js', () => ({ cache: { get: () => undefined, set: () => undefined, generation: () => 0, setIfCurrent: () => false, delete: () => undefined }, TTL: new Proxy({}, { get: () => 1000 }) }));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/db/users.js', () => ({ getUserById: async () => ({ id: 0, name: 'X' }) }));

import {
    addOperationParticipant, updateOperationParticipant, joinOperation,
    addOperationTask, addCommandNode, leaveOperation,
} from '../lib/db/ops';

const HOST = 'org-host';
const ALLY = 'org-ally-accepted';
const PENDING = 'org-ally-pending';
const FOREIGN = 'org-foreign';

beforeEach(() => {
    h.state.rows = {};
    h.state.touched = {};
    h.state.inserted = {};
    h.state.rpcs = [];
});

// Seed an op whose host org is HOST (caller acts as host). Unique id per call. `status` because the
// join and RSVP writers read it; 'Planning' keeps every path here open.
function seedOp(id: string, isJoint = false) {
    h.state.rows.operations = [...(h.state.rows.operations || []), { id, organization_id: HOST, status: 'Planning', is_joint: isJoint, is_special: false, join_code: null, max_participants: null }];
}

describe('addOperationParticipant — enrollee must be in an allowed org', () => {
    it('refuses a foreign-org user (no participant write)', async () => {
        seedOp('40000000-0000-4000-8000-000000000001');
        h.state.rows.users = [{ id: 42, organization_id: FOREIGN }];
        await expect(addOperationParticipant('40000000-0000-4000-8000-000000000001', 42, 1, HOST)).rejects.toThrow(/participating in this operation/i);
        expect(h.state.touched.operation_participants || 0).toBe(0);
    });

    it('refuses a member of a PENDING (not yet accepted) ally org', async () => {
        seedOp('40000000-0000-4000-8000-000000000002', true);
        h.state.rows.operation_allied_orgs = [{ operation_id: '40000000-0000-4000-8000-000000000002', organization_id: PENDING, accepted: false }];
        h.state.rows.users = [{ id: 42, organization_id: PENDING }];
        await expect(addOperationParticipant('40000000-0000-4000-8000-000000000002', 42, 1, HOST)).rejects.toThrow(/participating in this operation/i);
        expect(h.state.touched.operation_participants || 0).toBe(0);
    });

    // An id is a positive integer and nothing else. PostgREST casts a numeric string to the member it names, so a shape the
    // check skipped would still be written. Mutant: the old early return on anything that is not a number.
    it.each([['42'], [' 42 '], [42.5], [-42], [0], [NaN], [true], [[42]], [{ id: 42 }], [null], [undefined], ['']])('refuses %j as an enrollee, and writes nothing', async (id) => {
        seedOp('40000000-0000-4000-8000-000000000004');
        h.state.rows.users = [{ id: 42, organization_id: FOREIGN }];
        await expect(addOperationParticipant('40000000-0000-4000-8000-000000000004', id as never, 1, HOST)).rejects.toThrow(/participating in this operation/i);
        h.state.rows.users = [{ id: 42, organization_id: HOST }];
        await expect(addOperationParticipant('40000000-0000-4000-8000-000000000004', id as never, 1, HOST)).rejects.toThrow(/participating in this operation/i);
        expect(h.state.touched.operation_participants || 0).toBe(0);
    });

    it('accepts a host-org user', async () => {
        seedOp('40000000-0000-4000-8000-000000000003');
        h.state.rows.users = [{ id: 42, organization_id: HOST }];
        await addOperationParticipant('40000000-0000-4000-8000-000000000003', 42, 1, HOST);
        expect(h.state.touched.operation_participants).toBe(1);
    });

    it('accepts a member of an ACCEPTED ally org', async () => {
        seedOp('40000000-0000-4000-8000-000000000004', true);
        h.state.rows.operation_allied_orgs = [{ operation_id: '40000000-0000-4000-8000-000000000004', organization_id: ALLY, accepted: true }];
        h.state.rows.users = [{ id: 42, organization_id: ALLY }];
        await addOperationParticipant('40000000-0000-4000-8000-000000000004', 42, 1, HOST);
        expect(h.state.touched.operation_participants).toBe(1);
    });
});

describe('updateOperationParticipant — target must already be a participant', () => {
    it('refuses a non-participant target (no write)', async () => {
        seedOp('40000000-0000-4000-8000-000000000005');
        // 'Confirmed' is not an attendance mark, but the participant guard fires FIRST: a foreign
        // target keeps its SecurityDenial and its audit record, whatever the value.
        await expect(updateOperationParticipant('40000000-0000-4000-8000-000000000005', 42, { attendanceStatus: 'Confirmed' }, HOST))
            .rejects.toThrow(/not a participant/i);
        expect(h.state.touched.operation_participants || 0).toBe(0);
    });
});

describe('join — the roster row carries no ship', () => {
    // A ship is no longer a join (or RSVP) field: a hull is brought to an ELEMENT through
    // fleet_bookings, whose writer refuses a hull the actor does not own (operation:bring_hull,
    // proven through the dispatcher in tests/opM02Dispatch.test.ts). rsvpOperation is gone: a seat
    // is the RSVP.
    it('joinOperation writes the caller alone, Registered, "I\'m in" (Accepted), with no ship column at all', async () => {
        seedOp('40000000-0000-4000-8000-000000000006');
        h.state.rows.user_ships = [{ id: 50, user_id: 999 }];
        await joinOperation('40000000-0000-4000-8000-000000000006', 7, undefined, HOST, { codeRequired: false });
        const rows = h.state.inserted.operation_participants || [];
        expect(rows).toEqual([{ operation_id: '40000000-0000-4000-8000-000000000006', user_id: 7, attendance_status: 'Registered', is_ready: false, rsvp_status: 'Accepted', rsvp_at: expect.any(String) }]);
    });
});

describe('tasks / command nodes — assignee + unit/fleet FKs', () => {
    it('addOperationTask refuses a foreign assigned user', async () => {
        seedOp('40000000-0000-4000-8000-000000000008');
        h.state.rows.users = [{ id: 42, organization_id: FOREIGN }];
        await expect(addOperationTask('40000000-0000-4000-8000-000000000008', { title: 'T', assignedUserId: 42 }))
            .rejects.toThrow(/participating in this operation/i);
        expect(h.state.touched.operation_tasks || 0).toBe(0);
    });

    it('addOperationTask refuses a foreign-org assigned unit (host-org only)', async () => {
        seedOp('40000000-0000-4000-8000-000000000009');
        h.state.rows.units = [{ id: 9, organization_id: FOREIGN }];
        await expect(addOperationTask('40000000-0000-4000-8000-000000000009', { title: 'T', assignedUnitId: 9 }))
            .rejects.toThrow(/not in this operation's organization/i);
        expect(h.state.touched.operation_tasks || 0).toBe(0);
    });

    it('addOperationTask accepts a host-org user + unit', async () => {
        seedOp('40000000-0000-4000-8000-000000000010');
        h.state.rows.users = [{ id: 42, organization_id: HOST }];
        h.state.rows.units = [{ id: 9, organization_id: HOST }];
        // The member must also see the operation (the action layer's verdict); here they do.
        await addOperationTask('40000000-0000-4000-8000-000000000010', { title: 'T', assignedUserId: 42, assignedUnitId: 9 }, async () => true);
        expect(h.state.touched.operation_tasks).toBe(1);
    });

    it('addCommandNode refuses a foreign-org fleet group (host-org only)', async () => {
        seedOp('40000000-0000-4000-8000-000000000011');
        h.state.rows.fleet_groups = [{ id: 3, organization_id: FOREIGN }];
        await expect(addCommandNode('40000000-0000-4000-8000-000000000011', { label: 'N', fleetGroupId: 3 }))
            .rejects.toThrow(/not in this operation's organization/i);
        expect(h.state.touched.operation_command_nodes || 0).toBe(0);
    });

    it('the refusal names the kind of thing in words, never the function or the table (those stay in the audit)', async () => {
        seedOp('40000000-0000-4000-8000-000000000012');
        h.state.rows.units = [{ id: 9, organization_id: FOREIGN }];
        h.state.rows.fleet_groups = [{ id: 3, organization_id: FOREIGN }];
        const refusal = async (p: Promise<unknown>): Promise<{ message: string; auditFields: Record<string, unknown> }> => {
            try { await p; } catch (e) { return e as { message: string; auditFields: Record<string, unknown> }; }
            throw new Error('expected a refusal');
        };
        const unit = await refusal(addOperationTask('40000000-0000-4000-8000-000000000012', { title: 'T', assignedUnitId: 9 }));
        expect(unit.message).toBe("That unit is not in this operation's organization.");
        expect(unit.auditFields).toMatchObject({ table: 'units', targetId: 9 });
        expect(typeof unit.auditFields.fnName).toBe('string');
        const bad = await refusal(addOperationTask('40000000-0000-4000-8000-000000000012', { title: 'T', assignedUnitId: 'x' as unknown as number }));
        expect(bad.message).toBe('That unit is not valid for this organization.');
        const group = await refusal(addCommandNode('40000000-0000-4000-8000-000000000012', { label: 'N', fleetGroupId: 3 }));
        expect(group.message).toBe("That fleet group is not in this operation's organization.");
    });
});

// leaveOperation returns whether a participant row was ACTUALLY removed — the
// leave handler notifies only on a real removal, so a no-op delete of a client-
// supplied non-participant targetUserId can't fire a false "you were removed".
describe('leaveOperation — reports a real removal only', () => {
    it('returns false and removes nothing when the target is not a participant', async () => {
        seedOp('40000000-0000-4000-8000-000000000012');
        const removed = await leaveOperation('40000000-0000-4000-8000-000000000012', 42, HOST);
        expect(removed).toBe(false);
        expect(h.state.touched.operation_participants || 0).toBe(0);
    });

    it('returns true when a participant row is removed', async () => {
        seedOp('40000000-0000-4000-8000-000000000013');
        h.state.rows.operation_participants = [{ operation_id: '40000000-0000-4000-8000-000000000013', user_id: 42 }];
        const removed = await leaveOperation('40000000-0000-4000-8000-000000000013', 42, HOST);
        expect(removed).toBe(true);
        expect(h.state.touched.operation_participants).toBe(1);
        expect(h.state.rpcs).toEqual([{ fn: 'operation_leave_seat', args: { p_org: HOST, p_op: '40000000-0000-4000-8000-000000000013', p_user: 42, p_actor: 42 } }]);
    });
});
