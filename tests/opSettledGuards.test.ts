import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeOpsFake, type OpsFake, type Row } from './fixtures/opsPostgrestFake';
import { RenderableDenial, SecurityDenial } from '../lib/errors';

// =============================================================================
// The operation side of the treasury spine, executed
// =============================================================================
// Settling an operation turns its take, costs and splits into ledger rows (finance:settle_operation,
// never an operation:* action). This file drives the real lib/db/ops.ts writers against a fake that
// models PostgREST and the 010 schema (tests/fixtures/opsPostgrestFake.ts): real column lists, uuid
// ids, and the BEFORE UPDATE trigger that refuses a settled op's money and close columns with P0001
// `operation_settled` and owns `settle_ready_at`. It pins:
//   1. the op's take and costs are whole aUEC above zero, and a cost is one of the six words;
//   2. a settled op refuses the roster and split writes the trigger cannot see, in words;
//   3. the trigger's P0001 from any op write comes back as the same words, never Postgres text;
//   4. a conclude stamps the end time only on the transition in, and no writer sends the ready or
//      settled columns (the trigger owns them). The close is moveOperationStatus (the ONLY status
//      writer — operation:update takes no status); a seat is 015's operation_take_seat (modelled
//      in tests/fixtures/m02Seats.ts, its SQL proven on PGlite/Postgres), which refuses a settled
//      op too.
//   5. the old paid tick is retired; the mark by hand that took its place never writes a settled operation: from then
//      the ledger owns the mirror.

const h = vi.hoisted(() => ({ fake: null as unknown as OpsFake }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (t: string) => h.fake.client.from(t),
        rpc: (fn: string, args: Record<string, unknown>) => h.fake.client.rpc(fn, args),
        channel: () => h.fake.client.channel(),
        removeChannel: () => undefined,
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => {
        if (error) throw new Error(message);
    },
}));
vi.mock('../lib/push.js', () => ({
    sendPushToUsers: async () => undefined,
    sendPushToStaff: async () => undefined,
    sendPushToCommand: async () => undefined,
    sendPushToPermission: async () => undefined,
}));
vi.mock('../lib/db/users', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    getUserById: async (id: number) => ({ id, name: 'Kell', organizationId: 'org-a' }),
}));
vi.mock('../lib/db/notifications', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/notifications')>()),
    createNotification: async () => undefined,
    notify: async () => ({ recipientIds: [], notificationIds: [] }),
}));

const ops = await import('../lib/db/ops');
const { cache } = await import('../lib/cache');
const { takeSeat } = await import('../lib/db/opSeats');
const { takeSeatModel } = await import('./fixtures/m02Seats');
const {
    OPERATION_SETTLED_MESSAGE, addOperationUec, addOperationCost, setOperationPayoutMode, setOperationPayoutSplits,
    joinOperation, leaveOperation, addOperationParticipant,
    moveOperationStatus, updateOperationDetails,
} = ops;

const ORG = 'org-a';
const ALLY = 'org-ally';
const OTHER = 'org-b';
const ACTOR = 7;
const OP_ACTIVE = '0b0b0b0b-0000-4000-8000-000000000001';
const OP_CONCLUDED = '0b0b0b0b-0000-4000-8000-000000000002';
const OP_SETTLED = '0b0b0b0b-0000-4000-8000-000000000003';
const OP_FOREIGN = '0b0b0b0b-0000-4000-8000-000000000004';
const OP_JOINT_SETTLED = '0b0b0b0b-0000-4000-8000-000000000005';
const CLOSED_AT = '2026-09-20T20:00:00.000000+00:00';
const READY_AT = '2026-09-20T20:00:00.123456+00:00';
const SETTLED_AT = '2026-09-21T09:00:00.000000+00:00';
const SLOT = 42;

const opRow = (over: Row): Row => ({
    organization_id: ORG, name: 'RUSTED CROWN', status: 'Active', is_joint: false, is_special: false, join_code: null,
    max_participants: null, clearance_level: 0, live_status: 'Engaged', tracks_uec: true, total_uec: 1000, total_costs: 100,
    payout_mode: 'equal', active_start_time: '2026-09-20T18:00:00.000000+00:00', active_end_time: null,
    settle_ready_at: null, settled_at: null, settled_by: null, ...over,
});
const concludedRow = (id: string, over: Row = {}): Row => opRow({
    id, status: 'Concluded', live_status: null, active_end_time: CLOSED_AT, settle_ready_at: READY_AT, ...over,
});
const roster = (opId: string, ids: number[]): Row[] => ids.map((user_id) => ({
    operation_id: opId, user_id, is_ready: false, live_status: null, attendance_status: 'Registered', rsvp_status: 'Attending',
    joined_at: '2026-09-20T18:00:00.000000+00:00', payout_share_percent: null, payout_paid_at: null, payout_paid_by: null,
}));

beforeEach(() => {
    cache.invalidatePrefix('verifyOpAccess:');
    h.fake = makeOpsFake({
        operations: [
            opRow({ id: OP_ACTIVE }),
            concludedRow(OP_CONCLUDED),
            concludedRow(OP_SETTLED, { settled_at: SETTLED_AT, settled_by: ACTOR }),
            opRow({ id: OP_FOREIGN, organization_id: OTHER }),
            concludedRow(OP_JOINT_SETTLED, { is_joint: true, settled_at: SETTLED_AT, settled_by: ACTOR }),
        ],
        operation_participants: [
            ...roster(OP_ACTIVE, [11, 12]),
            ...roster(OP_CONCLUDED, [11, 12]),
            ...roster(OP_SETTLED, [11, 12]),
            ...roster(OP_FOREIGN, [21]),
            ...roster(OP_JOINT_SETTLED, [11]),
        ],
        operation_allied_orgs: [{ id: 1, operation_id: OP_JOINT_SETTLED, organization_id: ALLY, accepted: true }],
        operation_ship_slots: [OP_ACTIVE, OP_CONCLUDED, OP_SETTLED].map((operation_id, i) => ({
            id: SLOT + i, operation_id, parent_slot_id: null, capacity: 4, label: 'Seat',
        })),
        operation_slot_assignments: [OP_CONCLUDED, OP_SETTLED].map((operation_id, i) => ({
            id: 900 + i, operation_id, slot_id: SLOT + 1 + i, user_id: 31, status: 'applied',
        })),
        operation_log_entries: [],
        users: [
            { id: 11, organization_id: ORG }, { id: 12, organization_id: ORG }, { id: 30, organization_id: ORG },
            { id: 31, organization_id: ORG }, { id: 21, organization_id: OTHER }, { id: 40, organization_id: ALLY },
        ],
    }, {
        validate: ['operations', 'operation_participants', 'operation_log_entries', 'operation_ship_slots', 'operation_slot_assignments'],
        // 015's seat call, modelled over the same rows (its SQL is proven on PGlite and Postgres).
        rpc: { operation_take_seat: (args, state) => takeSeatModel(args, { tables: state.tables, nextId: () => ++seatSeq } as never) },
    });
});

let seatSeq = 5000;

/** A status move as operation:update_status hands it over after the write guard read the op. */
const move = (operationId: string, from: string, to: string, extra: Record<string, unknown> = {}) => moveOperationStatus({
    operationId, hostOrgId: ORG, from: from as never, to, actorId: ACTOR, staff: true, deputy: false, settledAt: null,
    lock: { locksAt: null, locked: false }, lockWords: 'The debrief locked.',
    checklist: { scheduledStart: null, description: null, commsPlanCount: 0, payoutMode: 'equal' },
    ...extra,
});

const op = (id: string) => (h.fake.state.tables.operations ?? []).find((r) => r.id === id) as Row;
const participants = (opId: string) => (h.fake.state.tables.operation_participants ?? []).filter((r) => r.operation_id === opId);
const snapshot = (opId: string) => JSON.parse(JSON.stringify({ op: op(opId), roster: participants(opId) })) as unknown;
const logRows = () => h.fake.state.tables.operation_log_entries ?? [];
const writesTo = (table: string) => h.fake.state.calls.filter((c) => c.table === table && c.verb !== 'select');

async function expectSettledWords(p: Promise<unknown>): Promise<void> {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(RenderableDenial);
    const denial = err as RenderableDenial;
    expect(denial.message).toBe(OPERATION_SETTLED_MESSAGE);
    expect(denial.clientCode).toBe('OPERATION_SETTLED');
    expect(denial.httpStatus).toBe(409);
    expect(denial.message).not.toMatch(/P0001|operation_settled/);
}

// -----------------------------------------------------------------------------
describe('1. the take and the costs are whole aUEC above zero, and a cost is one of the six words', () => {
    const BAD_AMOUNTS: unknown[] = [0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '100', 2 ** 53, null, undefined];

    it.each(BAD_AMOUNTS.map((a) => [String(a), a]))('add_uec refuses %s before anything is written', async (_label, amount) => {
        await expect(addOperationUec(OP_ACTIVE, amount as number, 'haul', ACTOR, ORG)).rejects.toThrow('Enter a whole number of aUEC above zero.');
        expect(h.fake.state.rpcs).toHaveLength(0);
        expect(op(OP_ACTIVE).total_uec).toBe(1000);
        expect(logRows()).toHaveLength(0);
    });

    it('add_uec takes a whole amount: the total and the log line carry the same number', async () => {
        await addOperationUec(OP_ACTIVE, 250, 'haul', ACTOR, ORG);
        expect(h.fake.state.rpcs).toEqual([{ fn: 'add_uec_to_operation', args: { op_id: OP_ACTIVE, amount_to_add: 250 } }]);
        expect(op(OP_ACTIVE).total_uec).toBe(1250);
        expect(logRows()).toEqual([expect.objectContaining({ operation_id: OP_ACTIVE, entry_type: 'UEC_DEPOSIT', uec_amount: 250 })]);
    });

    it.each(BAD_AMOUNTS.map((a) => [String(a), a]))('add_cost refuses %s before anything is written', async (_label, amount) => {
        await expect(addOperationCost(OP_ACTIVE, amount as number, 'fuel', undefined, ACTOR, ORG)).rejects.toThrow('Enter a whole number of aUEC above zero.');
        expect(h.fake.state.rpcs).toHaveLength(0);
        expect(op(OP_ACTIVE).total_costs).toBe(100);
        expect(logRows()).toHaveLength(0);
    });

    it.each(['Fuel', 'fuel ', 'misc', '', 'toString', 'constructor', '__proto__', 'hasOwnProperty'])(
        'add_cost refuses the cost word %j before anything is written', async (word) => {
            await expect(addOperationCost(OP_ACTIVE, 50, word, undefined, ACTOR, ORG)).rejects.toThrow('Pick a cost type from the list.');
            expect(h.fake.state.rpcs).toHaveLength(0);
            expect(op(OP_ACTIVE).total_costs).toBe(100);
            expect(logRows()).toHaveLength(0);
        });

    it('add_cost refuses a missing word', async () => {
        await expect(addOperationCost(OP_ACTIVE, 50, undefined as unknown as string, undefined, ACTOR, ORG)).rejects.toThrow('Pick a cost type from the list.');
        expect(h.fake.state.rpcs).toHaveLength(0);
    });

    it.each(['fuel', 'repairs', 'supplies', 'consumables', 'crew', 'other'])('add_cost takes %s: the total and the log line agree', async (word) => {
        await addOperationCost(OP_ACTIVE, 75, word, 'a note', ACTOR, ORG);
        expect(h.fake.state.rpcs).toEqual([{ fn: 'add_cost_to_operation', args: { op_id: OP_ACTIVE, amount_to_add: 75 } }]);
        expect(op(OP_ACTIVE).total_costs).toBe(175);
        expect(logRows()).toEqual([expect.objectContaining({ entry_type: 'UEC_COST', uec_amount: 75, cost_category: word })]);
    });
});

// -----------------------------------------------------------------------------
describe('2. a settled op refuses the roster and split writes the trigger cannot see', () => {
    const cases: Array<[string, (opId: string) => Promise<unknown>]> = [
        ['set_payout_splits', (id) => setOperationPayoutSplits(id, [{ userId: 11, percent: 60 }, { userId: 12, percent: 40 }], ACTOR, ORG)],
        ['join', (id) => joinOperation(id, 30, undefined, ORG, { codeRequired: false })],
        ['leave', (id) => leaveOperation(id, 11, ORG)],
        ['an officer removing someone', (id) => leaveOperation(id, 11, ORG, 'officer')],
        ['add participant', (id) => addOperationParticipant(id, 30, ACTOR, ORG)],
    ];

    it.each(cases)('%s on a settled op: refused in words, and the roster is untouched', async (_name, run) => {
        const before = snapshot(OP_SETTLED);
        await expectSettledWords(run(OP_SETTLED));
        expect(snapshot(OP_SETTLED)).toEqual(before);
        expect(writesTo('operation_participants')).toHaveLength(0);
        expect(writesTo('operation_slot_assignments')).toHaveLength(0);
        expect(logRows()).toHaveLength(0);
    });

    // Fold 3: a member no longer joins or leaves a concluded op (either would move it on or off their
    // record after the fact); every other roster write, an officer's add or removal included, still
    // reaches a concluded op.
    it.each(cases.filter(([name]) => name !== 'join' && name !== 'leave'))('%s on a concluded op that is not settled still goes through', async (_name, run) => {
        await run(OP_CONCLUDED);
        expect(writesTo('operation_participants').length).toBeGreaterThan(0);
    });

    it.each([
        ['join', () => joinOperation(OP_CONCLUDED, 30, undefined, ORG, { codeRequired: false })],
        ['leave', () => leaveOperation(OP_CONCLUDED, 11, ORG)],
    ] as Array<[string, () => Promise<unknown>]>)('a member\'s own %s on a concluded op that is not settled is refused in its own words, and nothing is written', async (_name, run) => {
        const before = snapshot(OP_CONCLUDED);
        await expect(run()).rejects.toThrow('That operation has concluded.');
        expect(snapshot(OP_CONCLUDED)).toEqual(before);
        expect(writesTo('operation_participants')).toHaveLength(0);
        expect(logRows()).toHaveLength(0);
    });

    // A seat is 015's operation_take_seat, which reads the op in the host org and refuses a
    // settled one (P0001 operation_settled) and a concluded one (P0001 op_concluded) itself.
    it('a seat on a settled op: the settled words, and no hold, roster row or seat event is written', async () => {
        const before = snapshot(OP_SETTLED);
        await expectSettledWords(takeSeat(ORG, OP_SETTLED, SLOT + 2, 30, ACTOR));
        expect(snapshot(OP_SETTLED)).toEqual(before);
        expect((h.fake.state.tables.operation_slot_assignments ?? []).filter((r) => r.status === 'assigned')).toHaveLength(0);
        expect(h.fake.state.tables.operation_seat_events ?? []).toHaveLength(0);
    });

    it('a seat on a concluded op that is not settled is refused too (a seat is a live write)', async () => {
        const before = snapshot(OP_CONCLUDED);
        await expect(takeSeat(ORG, OP_CONCLUDED, SLOT + 1, 30, ACTOR)).rejects.toMatchObject({ message: 'That operation has concluded.', clientCode: 'OP_CONCLUDED' });
        expect(snapshot(OP_CONCLUDED)).toEqual(before);
        expect(h.fake.state.tables.operation_seat_events ?? []).toHaveLength(0);
    });

    it('a seat on an open op is held, and its roster row and claim event are written in the same call', async () => {
        await expect(takeSeat(ORG, OP_ACTIVE, SLOT, 30, ACTOR)).resolves.toEqual({ slotId: SLOT, movedFrom: null });
        expect(h.fake.state.tables.operation_slot_assignments).toContainEqual(expect.objectContaining({ operation_id: OP_ACTIVE, slot_id: SLOT, user_id: 30, status: 'assigned', assigned_by: ACTOR }));
        expect(participants(OP_ACTIVE).map((r) => r.user_id)).toContain(30);
        expect(h.fake.state.tables.operation_seat_events).toEqual([expect.objectContaining({ operation_id: OP_ACTIVE, slot_id: SLOT, user_id: 30, kind: 'claim', actor_id: ACTOR })]);
    });

    it("an allied member joining a settled joint op is checked against the host's row", async () => {
        const before = snapshot(OP_JOINT_SETTLED);
        await expectSettledWords(joinOperation(OP_JOINT_SETTLED, 40, undefined, ALLY, { codeRequired: false }));
        expect(snapshot(OP_JOINT_SETTLED)).toEqual(before);
    });

    it('the settled check reads the host row in the host org and fails closed when it is not there', async () => {
        // A stale or wrong access answer (verifyOperationAccess caches positives) names ORG as the
        // host of another org's op: the check finds no such row and refuses, rather than reading
        // "not settled" and letting the join through.
        cache.set(`verifyOpAccess:${OP_FOREIGN}::${ORG}`, { isJoint: false, hostOrgId: ORG }, 30_000);
        const before = snapshot(OP_FOREIGN);
        await expect(joinOperation(OP_FOREIGN, 30, undefined, ORG, { codeRequired: false })).rejects.toBeInstanceOf(SecurityDenial);
        expect(snapshot(OP_FOREIGN)).toEqual(before);
        expect(writesTo('operation_participants')).toHaveLength(0);
    });
});

// -----------------------------------------------------------------------------
describe("3. the trigger's P0001 from any op write comes back as the settled words", () => {
    const cases: Array<[string, () => Promise<unknown>]> = [
        ['add_uec (money RPC)', () => addOperationUec(OP_SETTLED, 100, 'late haul', ACTOR, ORG)],
        ['add_cost (money RPC)', () => addOperationCost(OP_SETTLED, 100, 'fuel', undefined, ACTOR, ORG)],
        ['set_payout_mode', () => setOperationPayoutMode(OP_SETTLED, 'weighted', ACTOR, ORG)],
        // The guard read the op before it settled (a stale read): the reopen reaches the trigger.
        ['a reopen past a stale read (the trigger)', () => move(OP_SETTLED, 'Concluded', 'Active')],
        // The guard read it settled: the reopen is refused before any write.
        ['a reopen of a settled op (the guard)', () => move(OP_SETTLED, 'Concluded', 'Active', { settledAt: SETTLED_AT })],
    ];

    it.each(cases)('%s on a settled op: the words, and the row is byte-identical', async (_name, run) => {
        const before = snapshot(OP_SETTLED);
        await expectSettledWords(run());
        expect(snapshot(OP_SETTLED)).toEqual(before);
        expect(logRows()).toHaveLength(0);
    });

    it.each([
        ['another P0001', { code: 'P0001', message: 'something_else' }],
        ['another error carrying the word', { code: 'XX000', message: 'operation_settled' }],
    ])('%s is not dressed up as the settled words', async (_label, fault) => {
        h.fake.state.faults['rpc:add_uec_to_operation'] = fault;
        const err = await addOperationUec(OP_ACTIVE, 100, 'haul', ACTOR, ORG).then(() => null, (e: unknown) => e);
        expect(err).not.toBeInstanceOf(RenderableDenial);
        expect((err as Error).message).toBe('Failed to add UEC');
    });

    it('a settled op keeps the edits that are not money: a rename goes through', async () => {
        await updateOperationDetails(OP_SETTLED, { name: 'RUSTED CROWN (debrief)' }, ACTOR, ORG);
        expect(op(OP_SETTLED)).toMatchObject({ name: 'RUSTED CROWN (debrief)', settled_at: SETTLED_AT, active_end_time: CLOSED_AT });
    });
});

// -----------------------------------------------------------------------------
describe('4. the end time moves only on the transition into Concluded; the trigger owns the ready stamp', () => {
    it('closing an active op stamps the end time and the debrief lock, and the trigger stamps ready', async () => {
        await move(OP_ACTIVE, 'Active', 'Concluded');
        expect(op(OP_ACTIVE).status).toBe('Concluded');
        expect(op(OP_ACTIVE).active_end_time).toEqual(expect.any(String));
        expect(op(OP_ACTIVE).debrief_locks_at).toEqual(expect.any(String));
        expect(op(OP_ACTIVE).settle_ready_at).toEqual(expect.any(String));
    });

    it('a second close is no move: refused in words, and neither the end time nor the ready stamp moves', async () => {
        await expect(move(OP_CONCLUDED, 'Concluded', 'Concluded')).rejects.toMatchObject({ clientCode: 'OP_NO_TRANSITION' });
        expect(op(OP_CONCLUDED)).toMatchObject({ status: 'Concluded', active_end_time: CLOSED_AT, settle_ready_at: READY_AT });
    });

    it('the details writer takes no status: it keeps the end time and still saves the rest', async () => {
        await updateOperationDetails(OP_CONCLUDED, { status: 'Active', name: 'RUSTED CROWN II' }, ACTOR, ORG);
        expect(op(OP_CONCLUDED)).toMatchObject({ name: 'RUSTED CROWN II', status: 'Concluded', active_end_time: CLOSED_AT, settle_ready_at: READY_AT });
    });

    it('the details writer cannot conclude: the status stays, and no end time is stamped', async () => {
        await updateOperationDetails(OP_ACTIVE, { status: 'Concluded' }, ACTOR, ORG);
        expect(op(OP_ACTIVE)).toMatchObject({ status: 'Active', live_status: 'Engaged', active_end_time: null });
    });

    it('nothing moves a settled op: a second close is no move, and an edit with a status changes nothing frozen', async () => {
        await expect(move(OP_SETTLED, 'Concluded', 'Concluded', { settledAt: SETTLED_AT })).rejects.toMatchObject({ clientCode: 'OP_NO_TRANSITION' });
        await expect(updateOperationDetails(OP_SETTLED, { status: 'Concluded' }, ACTOR, ORG)).resolves.toBeUndefined();
        expect(op(OP_SETTLED)).toMatchObject({ status: 'Concluded', active_end_time: CLOSED_AT, settle_ready_at: READY_AT, settled_at: SETTLED_AT });
    });

    it('no writer sends the ready or settled columns, whatever the client puts in the patch', async () => {
        await move(OP_ACTIVE, 'Active', 'Concluded');
        await move(OP_ACTIVE, 'Concluded', 'Active');
        await move(OP_ACTIVE, 'Active', 'Concluded');
        await updateOperationDetails(OP_ACTIVE, {
            status: 'Concluded', settleReadyAt: '2020-01-01T00:00:00Z', settle_ready_at: '2020-01-01T00:00:00Z',
            settledAt: '2020-01-01T00:00:00Z', settled_at: '2020-01-01T00:00:00Z', settledBy: ACTOR, settled_by: ACTOR,
            name: 'RUSTED CROWN III',
        }, ACTOR, ORG);
        const patches = writesTo('operations').map((c) => c.patch ?? {});
        expect(patches.length).toBeGreaterThanOrEqual(4);
        for (const p of patches) {
            for (const col of ['settle_ready_at', 'settled_at', 'settled_by']) expect(p).not.toHaveProperty(col);
        }
        expect(op(OP_ACTIVE).settled_at).toBeNull();
    });

    it("a close of another org's op matches nothing there: refused, and nothing is written", async () => {
        const before = snapshot(OP_FOREIGN);
        await expect(move(OP_FOREIGN, 'Active', 'Concluded')).rejects.toMatchObject({ clientCode: 'OP_CHANGED' });
        expect(snapshot(OP_FOREIGN)).toEqual(before);
        expect(logRows()).toHaveLength(0);
    });
});

// -----------------------------------------------------------------------------
describe('5. the old paid tick is retired; the mark by hand never writes a settled operation', () => {
    it('the old writer is gone from the operations module (operation:toggle_payout_paid is retired with it)', () => {
        // The dispatcher half (400, no map entry, no handler, no rule) is tests/opServerFollowups.test.ts.
        expect(Object.prototype.hasOwnProperty.call(ops, 'toggleParticipantPayoutPaid')).toBe(false);
    });
    it('setParticipantPayoutPaid refuses a settled operation in the settled words, and stamps nothing', async () => {
        await expect(ops.setParticipantPayoutPaid(ORG, OP_SETTLED, 11, true, ACTOR)).rejects.toMatchObject({ clientCode: 'OPERATION_SETTLED' });
        expect(writesTo('operation_participants')).toHaveLength(0);
        expect(participants(OP_SETTLED).every((p) => !p.payout_paid_at)).toBe(true);
    });
});
