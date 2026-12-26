import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeOpsFake, type OpsFake, type Row } from './fixtures/opsPostgrestFake';
import { RenderableDenial, SecurityDenial } from '../lib/errors';

// =============================================================================
// The roster writes a member's record counts from
// =============================================================================
// The record counts the Concluded operations a member did not decline or miss. Without these guards
// any member could raise their own number after the fact: join a concluded op, re-join over a No
// Show (the join upsert reset it to Registered), or flip Declined to Accepted once it ran. The real
// lib/db/ops.ts writers run over the PostgREST fake (tests/fixtures/opsPostgrestFake.ts: real column
// lists, uuid ids, `ignoreDuplicates` honoured on an upsert, RETURNING only what was inserted).
//
//   - join: refused on a Concluded op (after the settled check, so a settled op keeps its words);
//     a re-join never touches an existing row's attendance or RSVP; the op row is read in its host
//     org, and a failed read refuses;
//   - an officer's add: a re-add keeps the mark and is not a second "Added to an operation";
//   - Its SQL is proven on PGlite and Postgres); Accepted before go-live, and a Declined never
//     becomes an Accepted once the op is live.
//   - A known mark, except that the row's own stored mark may be re-sent unchanged;
//     attendance only (a role or a ship is no longer a participant edit).
//   - every new check runs AFTER the existing access and participant guards.
// Fold 3 review:
//   - leave: leaving deletes the row and a re-join writes a fresh one that counts, so a member
//     may not take THEMSELVES off a concluded op, over a No Show / Excused mark, or over a
//     Declined RSVP once RSVPs are closed; an officer still may. Leaving the roster yourself is
//     pre-live only — during a run a member leaves their seat — so a live op refuses it
//     outright.
//   - a first join is ONE statement (a failed follow-up can no longer report a join that happened as
//     a failure), and a failed participant read is words, never a cross-org SecurityDenial.

const FAULT = { code: '57P01', message: 'terminating connection' };

const h = vi.hoisted(() => ({
    fake: null as unknown as OpsFake,
    /** Fail the next `operations` read whose select names `status` (the writers' own op read). */
    failStatusRead: false,
    notices: [] as Array<{ orgId: string; userId: number; title: string }>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (t: string) => {
            const q = h.fake.client.from(t);
            if (t !== 'operations') return q;
            const select = q.select.bind(q);
            (q as unknown as { select: typeof select }).select = (cols?: string, o?: { count?: string; head?: boolean }) => {
                if (h.failStatusRead && typeof cols === 'string' && /\bstatus\b/.test(cols)) h.fake.state.faults['operations:select'] = FAULT;
                else delete h.fake.state.faults['operations:select'];
                return select(cols, o);
            };
            return q;
        },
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
    getUserById: async (id: number) => ({ id, name: `Pilot ${id}`, organizationId: 'org-a' }),
}));
vi.mock('../lib/db/notifications', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/notifications')>()),
    createNotification: async (orgId: string, userId: number, n: { title: string }) => { h.notices.push({ orgId, userId, title: n.title }); },
}));

const { cache } = await import('../lib/cache');
const {
    joinOperation, addOperationParticipant, updateOperationParticipant, leaveOperation, OPERATION_SETTLED_MESSAGE,
    OPERATION_CONCLUDED_MESSAGE, OPERATION_UNCHECKED_MESSAGE, ATTENDANCE_UNKNOWN_MESSAGE, OPERATION_ATTENDANCE_MARKS,
    SELF_LEAVE_MESSAGES, LEAVE_LIVE_MESSAGE, JOIN_CODE_MESSAGE,
} = await import('../lib/db/ops');
const { takeSeat } = await import('../lib/db/opSeats');
const { takeSeatModel, leaveSeatModel } = await import('./fixtures/m02Seats');
const { rosterRowCounts, selfLeaveBlock } = await import('../lib/memberRecordConfig');

const ORG = 'org-a';
const OTHER = 'org-b';
const OFFICER = 7;
const OP_PLANNING = '0c0c0c0c-0000-4000-8000-000000000001';
const OP_SCHEDULED = '0c0c0c0c-0000-4000-8000-000000000002';
const OP_ACTIVE = '0c0c0c0c-0000-4000-8000-000000000003';
const OP_CONCLUDED = '0c0c0c0c-0000-4000-8000-000000000004';
const OP_SETTLED = '0c0c0c0c-0000-4000-8000-000000000005';
const OP_FOREIGN = '0c0c0c0c-0000-4000-8000-000000000006';
const NO_SHOW = 11;     // marked No Show, RSVP Declined, on every op
const LEGACY = 12;      // a stored mark from before the list ('Confirmed')
const PLAIN = 13;       // Registered, no RSVP
const NEWCOMER = 30;    // on no op yet
const SEAT = 500;

const opRow = (id: string, status: string, over: Row = {}): Row => ({
    id, organization_id: ORG, name: 'KESTREL', status, is_joint: false, is_special: false, join_code: null,
    max_participants: null, clearance_level: 0, live_status: null, tracks_uec: false, total_uec: 0, total_costs: 0,
    payout_mode: 'equal', active_start_time: null, active_end_time: null, settle_ready_at: null, settled_at: null, settled_by: null, ...over,
});
const part = (opId: string, userId: number, attendance: string | null, rsvp: string | null, over: Row = {}): Row => ({
    operation_id: opId, user_id: userId, attendance_status: attendance, rsvp_status: rsvp, role_requested: 'Gunner',
    ship_utilized: null, ship_id: null, user_ship_id: null, is_ready: true, live_status: null, ...over,
});
const OPS = [OP_PLANNING, OP_SCHEDULED, OP_ACTIVE, OP_CONCLUDED, OP_SETTLED];

beforeEach(() => {
    cache.invalidatePrefix('verifyOpAccess:');
    h.failStatusRead = false;
    h.notices = [];
    h.fake = makeOpsFake({
        operations: [
            opRow(OP_PLANNING, 'Planning'),
            opRow(OP_SCHEDULED, 'Scheduled'),
            opRow(OP_ACTIVE, 'Active'),
            opRow(OP_CONCLUDED, 'Concluded', { active_end_time: '2026-09-20T20:00:00+00:00' }),
            opRow(OP_SETTLED, 'Concluded', { settled_at: '2026-09-21T09:00:00+00:00', settled_by: OFFICER }),
            opRow(OP_FOREIGN, 'Planning', { organization_id: OTHER }),
        ],
        operation_participants: [
            ...OPS.flatMap((opId) => [
                part(opId, NO_SHOW, 'No Show', 'Declined'),
                part(opId, LEGACY, 'Confirmed', 'Accepted'),
                part(opId, PLAIN, 'Registered', null),
            ]),
            part(OP_FOREIGN, 21, 'Registered', null),
        ],
        operation_allied_orgs: [],
        operation_log_entries: [],
        // One seat per op: 015's seat functions are modelled over these rows.
        operation_ship_slots: OPS.map((operation_id, i) => ({ id: SEAT + i, operation_id, parent_slot_id: null, capacity: 4, label: 'Seat' })),
        operation_slot_assignments: [],
        users: [
            { id: NO_SHOW, organization_id: ORG }, { id: LEGACY, organization_id: ORG }, { id: PLAIN, organization_id: ORG },
            { id: NEWCOMER, organization_id: ORG }, { id: OFFICER, organization_id: ORG }, { id: 21, organization_id: OTHER },
        ],
    }, {
        validate: ['operations', 'operation_participants', 'operation_log_entries'],
        rpc: {
            operation_take_seat: (args, state) => takeSeatModel(args, { tables: state.tables, nextId: () => ++seatSeq } as never),
            operation_leave_seat: (args, state) => leaveSeatModel(args, { tables: state.tables, nextId: () => ++seatSeq } as never),
        },
    });
});

let seatSeq = 7000;
const seatOf = (opId: string) => SEAT + OPS.indexOf(opId);

const row = (opId: string, userId: number) =>
    (h.fake.state.tables.operation_participants ?? []).find((r) => r.operation_id === opId && r.user_id === userId) as Row | undefined;
const rosterOf = (opId: string) => JSON.parse(JSON.stringify((h.fake.state.tables.operation_participants ?? []).filter((r) => r.operation_id === opId))) as unknown;
const participantWrites = () => h.fake.state.calls.filter((c) => c.table === 'operation_participants' && c.verb !== 'select');
const logRows = () => h.fake.state.tables.operation_log_entries ?? [];

async function rejection(p: Promise<unknown>): Promise<unknown> {
    return p.then(() => null, (e: unknown) => e);
}

// -----------------------------------------------------------------------------
describe('join (onto the roster with no seat; the seat is the RSVP)', () => {
    it('a No Show re-joining an Active op: nothing of their row moves', async () => {
        const before = rosterOf(OP_ACTIVE);
        await joinOperation(OP_ACTIVE, NO_SHOW, undefined, ORG, { codeRequired: false });
        expect(row(OP_ACTIVE, NO_SHOW)).toMatchObject({ attendance_status: 'No Show', rsvp_status: 'Declined', role_requested: 'Gunner', is_ready: true });
        expect(rosterOf(OP_ACTIVE)).toEqual(before);
        // The rework: a re-join reads the row first and, on a live operation, writes nothing to it (no mark, no RSVP, no role).
        expect(participantWrites().map((c) => c.verb)).toEqual([]);
        expect(logRows()).toHaveLength(0);
    });

    it('a first join starts Registered and not ready, and logs once', async () => {
        await joinOperation(OP_ACTIVE, NEWCOMER, undefined, ORG, { codeRequired: false });
        expect(row(OP_ACTIVE, NEWCOMER)).toMatchObject({ attendance_status: 'Registered', is_ready: false });
        expect(logRows()).toEqual([expect.objectContaining({ entry_type: 'JOIN', author_id: NEWCOMER })]);
    });

    it('a Concluded op refuses a join in words, and nothing is written — not even for a No Show', async () => {
        for (const who of [NEWCOMER, NO_SHOW]) {
            const before = rosterOf(OP_CONCLUDED);
            await expect(joinOperation(OP_CONCLUDED, who, undefined, ORG, { codeRequired: false })).rejects.toThrow(OPERATION_CONCLUDED_MESSAGE);
            expect(rosterOf(OP_CONCLUDED)).toEqual(before);
        }
        expect(OPERATION_CONCLUDED_MESSAGE).toBe('That operation has concluded.');
        expect(participantWrites()).toHaveLength(0);
        expect(logRows()).toHaveLength(0);
    });

    it('a settled op still answers with the settled words (the settled check runs first)', async () => {
        const err = await rejection(joinOperation(OP_SETTLED, NEWCOMER, undefined, ORG, { codeRequired: false }));
        expect(err).toBeInstanceOf(RenderableDenial);
        expect((err as Error).message).toBe(OPERATION_SETTLED_MESSAGE);
        expect(participantWrites()).toHaveLength(0);
    });

    it('the op row is read in its host org, and a failed read refuses (it used to skip the join code and the cap)', async () => {
        h.failStatusRead = true;
        await expect(joinOperation(OP_PLANNING, NEWCOMER, undefined, ORG, { codeRequired: false })).rejects.toThrow(OPERATION_UNCHECKED_MESSAGE);
        expect(participantWrites()).toHaveLength(0);
        h.failStatusRead = false;
        await joinOperation(OP_PLANNING, NEWCOMER, undefined, ORG, { codeRequired: false });
        const statusRead = h.fake.state.calls.filter((c) => c.table === 'operations' && c.verb === 'select' && /\bstatus\b/.test(c.columns ?? '')).pop();
        expect(statusRead?.filters).toEqual(expect.arrayContaining([
            { op: 'eq', col: 'id', val: OP_PLANNING }, { op: 'eq', col: 'organization_id', val: ORG },
        ]));
    });

    it('a PIN operation wants its code when the code is required', async () => {
        const op = h.fake.state.tables.operations.find((r) => r.id === OP_PLANNING) as Row;
        op.is_special = true;
        op.join_code = 'K3STR3L';
        await expect(joinOperation(OP_PLANNING, NEWCOMER, 'wrong', ORG, { codeRequired: true })).rejects.toThrow(JOIN_CODE_MESSAGE);
        await expect(joinOperation(OP_PLANNING, NEWCOMER, undefined, ORG, { codeRequired: true })).rejects.toThrow(JOIN_CODE_MESSAGE);
        expect(participantWrites()).toHaveLength(0);
        await joinOperation(OP_PLANNING, NEWCOMER, 'K3STR3L', ORG, { codeRequired: true });
        expect(row(OP_PLANNING, NEWCOMER)).toMatchObject({ attendance_status: 'Registered' });
    });
});

// -----------------------------------------------------------------------------
describe('an officer\'s add', () => {
    it('re-adding a No Show keeps the mark and sends no second "Added to an operation" (no log line either)', async () => {
        await addOperationParticipant(OP_ACTIVE, NO_SHOW, OFFICER, ORG);
        expect(row(OP_ACTIVE, NO_SHOW)).toMatchObject({ attendance_status: 'No Show', rsvp_status: 'Declined' });
        expect(h.notices).toEqual([]);
        expect(logRows()).toEqual([]);
    });

    it('a first add writes Registered, logs once and tells the member once', async () => {
        await addOperationParticipant(OP_ACTIVE, NEWCOMER, OFFICER, ORG);
        expect(row(OP_ACTIVE, NEWCOMER)).toMatchObject({ attendance_status: 'Registered' });
        expect(h.notices).toEqual([{ orgId: 'org-a', userId: NEWCOMER, title: 'Added to an operation' }]);
        expect(logRows()).toEqual([expect.objectContaining({ entry_type: 'ADD_MEMBER' })]);
    });

    it('an officer may still add someone to a concluded op (reconciling after the fact)', async () => {
        await addOperationParticipant(OP_CONCLUDED, NEWCOMER, OFFICER, ORG);
        expect(row(OP_CONCLUDED, NEWCOMER)).toMatchObject({ attendance_status: 'Registered' });
    });
});

// -----------------------------------------------------------------------------
describe('a seat is the RSVP — and a Declined never becomes an Accepted once the op is live', () => {
    it.each([['Planning', OP_PLANNING], ['Scheduled', OP_SCHEDULED]])('a seat on a %s op answers the RSVP Accepted, over a Declined; the mark stays', async (_label, opId) => {
        await takeSeat(ORG, opId, seatOf(opId), NO_SHOW, NO_SHOW);
        expect(row(opId, NO_SHOW)).toMatchObject({ rsvp_status: 'Accepted', attendance_status: 'No Show' });
    });

    it('a seat on an Active op leaves a Declined RSVP Declined (RSVPs close at go-live)', async () => {
        await takeSeat(ORG, OP_ACTIVE, seatOf(OP_ACTIVE), NO_SHOW, NO_SHOW);
        expect(row(OP_ACTIVE, NO_SHOW)).toMatchObject({ rsvp_status: 'Declined', attendance_status: 'No Show' });
    });

    it('a first seat on an Active op puts the member on the roster, Registered, with the RSVP unanswered', async () => {
        await takeSeat(ORG, OP_ACTIVE, seatOf(OP_ACTIVE), NEWCOMER, NEWCOMER);
        expect(row(OP_ACTIVE, NEWCOMER)).toMatchObject({ attendance_status: 'Registered', rsvp_status: 'Pending' });
    });

    it('a concluded op takes no seat: refused in words, and the roster is untouched', async () => {
        const before = rosterOf(OP_CONCLUDED);
        await expect(takeSeat(ORG, OP_CONCLUDED, seatOf(OP_CONCLUDED), NO_SHOW, NO_SHOW)).rejects.toThrow(OPERATION_CONCLUDED_MESSAGE);
        expect(rosterOf(OP_CONCLUDED)).toEqual(before);
    });
});

// -----------------------------------------------------------------------------
describe('attendance', () => {
    it('"Present" is not an attendance mark: refused, nothing written', async () => {
        await expect(updateOperationParticipant(OP_ACTIVE, PLAIN, { attendanceStatus: 'Present' }, ORG)).rejects.toThrow(ATTENDANCE_UNKNOWN_MESSAGE);
        expect(participantWrites()).toHaveLength(0);
        expect(row(OP_ACTIVE, PLAIN)?.attendance_status).toBe('Registered');
    });

    it.each([...OPERATION_ATTENDANCE_MARKS])('%s is taken', async (mark) => {
        await updateOperationParticipant(OP_ACTIVE, PLAIN, { attendanceStatus: mark }, ORG);
        expect(row(OP_ACTIVE, PLAIN)?.attendance_status).toBe(mark);
    });

    it('the marks are the six the brief names', () => {
        expect([...OPERATION_ATTENDANCE_MARKS]).toEqual(['Pending', 'Registered', 'Attended', 'Late', 'No Show', 'Excused']);
    });

    it('a legacy stored mark re-sent unchanged is accepted; a change TO it on another row is refused', async () => {
        await updateOperationParticipant(OP_ACTIVE, LEGACY, { attendanceStatus: 'Confirmed' }, ORG);
        expect(row(OP_ACTIVE, LEGACY)).toMatchObject({ attendance_status: 'Confirmed' });
        await expect(updateOperationParticipant(OP_ACTIVE, PLAIN, { attendanceStatus: 'Confirmed' }, ORG)).rejects.toThrow(ATTENDANCE_UNKNOWN_MESSAGE);
        expect(row(OP_ACTIVE, PLAIN)).toMatchObject({ attendance_status: 'Registered' });
    });

    it('an edit with no attendance writes nothing: a role is no longer a participant edit', async () => {
        await updateOperationParticipant(OP_ACTIVE, NO_SHOW, { roleRequested: 'Scout' }, ORG);
        expect(row(OP_ACTIVE, NO_SHOW)).toMatchObject({ role_requested: 'Gunner', attendance_status: 'No Show' });
        expect(participantWrites()).toHaveLength(0);
    });

    it('a target who is not a participant gets the SecurityDenial, not the words, whatever the mark', async () => {
        const err = await rejection(updateOperationParticipant(OP_ACTIVE, NEWCOMER, { attendanceStatus: 'Present' }, ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).not.toBe(ATTENDANCE_UNKNOWN_MESSAGE);
        expect(participantWrites()).toHaveLength(0);
    });

    it('a participant read that FAILED is words, never "not a participant" (no false cross-org audit)', async () => {
        h.fake.state.faults['operation_participants:select'] = FAULT;
        const err = await rejection(updateOperationParticipant(OP_ACTIVE, PLAIN, { attendanceStatus: 'Attended' }, ORG));
        expect(err).not.toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).toBe(OPERATION_UNCHECKED_MESSAGE);
        expect(participantWrites()).toHaveLength(0);
    });
});

// -----------------------------------------------------------------------------
describe('a member leaving', () => {
    const DECLINED = 14;          // Registered, RSVP Declined
    const PRESENT_DECLINED = 15;  // Attended, RSVP Declined (a present mark wins: the op counts)
    beforeEach(() => {
        for (const opId of OPS) {
            h.fake.state.tables.operation_participants.push(part(opId, DECLINED, 'Registered', 'Declined'), part(opId, PRESENT_DECLINED, 'Attended', 'Declined'));
        }
        h.fake.state.tables.users.push({ id: DECLINED, organization_id: ORG }, { id: PRESENT_DECLINED, organization_id: ORG });
    });
    const deletes = () => participantWrites().filter((c) => c.verb === 'delete');

    it('a live op refuses a member\'s own leave in words, whatever the row says; leave-then-join cannot clear a mark', async () => {
        for (const who of [NO_SHOW, DECLINED, PLAIN, PRESENT_DECLINED]) {
            await expect(leaveOperation(OP_ACTIVE, who, ORG)).rejects.toThrow(LEAVE_LIVE_MESSAGE);
        }
        expect(deletes()).toHaveLength(0);
        await joinOperation(OP_ACTIVE, NO_SHOW, undefined, ORG, { codeRequired: false });
        expect(row(OP_ACTIVE, NO_SHOW)).toMatchObject({ attendance_status: 'No Show', rsvp_status: 'Declined' });
        expect(logRows().filter((l) => l.entry_type === 'LEAVE')).toHaveLength(0);
    });

    it.each([['No Show'], ['Excused'], ['no-show'], ['EXCUSED']])('a %j mark refuses a self-leave on a Planning op too (it is the officer\'s mark)', async (mark) => {
        (row(OP_PLANNING, PLAIN) as Row).attendance_status = mark;
        await expect(leaveOperation(OP_PLANNING, PLAIN, ORG)).rejects.toThrow(SELF_LEAVE_MESSAGES.marked);
        expect(row(OP_PLANNING, PLAIN)).toBeDefined();
    });

    it('a Declined RSVP does not hold a member before go-live, while RSVPs are open', async () => {
        for (const opId of [OP_PLANNING, OP_SCHEDULED]) {
            await expect(leaveOperation(opId, DECLINED, ORG)).resolves.toBe(true);
            expect(row(opId, DECLINED)).toBeUndefined();
        }
    });

    it('a row that already counts may leave before go-live (it only lowers the number): Attended over a Declined RSVP, and a plain member', async () => {
        await expect(leaveOperation(OP_SCHEDULED, PRESENT_DECLINED, ORG)).resolves.toBe(true);
        await expect(leaveOperation(OP_SCHEDULED, PLAIN, ORG)).resolves.toBe(true);
        expect(row(OP_SCHEDULED, PRESENT_DECLINED)).toBeUndefined();
        expect(row(OP_SCHEDULED, PLAIN)).toBeUndefined();
        expect(logRows().filter((l) => l.entry_type === 'LEAVE')).toHaveLength(2);
        expect(h.fake.state.rpcs.filter((r) => r.fn === 'operation_leave_seat').map((r) => r.args)).toEqual([
            { p_org: ORG, p_op: OP_SCHEDULED, p_user: PRESENT_DECLINED, p_actor: PRESENT_DECLINED },
            { p_org: ORG, p_op: OP_SCHEDULED, p_user: PLAIN, p_actor: PLAIN },
        ]);
    });

    it('a concluded op refuses a member\'s own leave in the concluded words, whatever their row says', async () => {
        for (const who of [PLAIN, PRESENT_DECLINED, NO_SHOW]) {
            await expect(leaveOperation(OP_CONCLUDED, who, ORG)).rejects.toThrow(OPERATION_CONCLUDED_MESSAGE);
            expect(row(OP_CONCLUDED, who)).toBeDefined();
        }
        expect(deletes()).toHaveLength(0);
    });

    it('an officer may still take anyone off an unsettled op, a No Show on a concluded op included', async () => {
        await expect(leaveOperation(OP_ACTIVE, NO_SHOW, ORG, 'officer', OFFICER)).resolves.toBe(true);
        await expect(leaveOperation(OP_ACTIVE, DECLINED, ORG, 'officer', OFFICER)).resolves.toBe(true);
        await expect(leaveOperation(OP_CONCLUDED, NO_SHOW, ORG, 'officer', OFFICER)).resolves.toBe(true);
        expect(row(OP_ACTIVE, NO_SHOW)).toBeUndefined();
        expect(row(OP_ACTIVE, DECLINED)).toBeUndefined();
        expect(row(OP_CONCLUDED, NO_SHOW)).toBeUndefined();
        // A live op's seat is released with the OFFICER as the actor; a concluded op's seat log is the record.
        expect(h.fake.state.rpcs.filter((r) => r.fn === 'operation_leave_seat').map((r) => [r.args.p_op, r.args.p_user, r.args.p_actor])).toEqual([
            [OP_ACTIVE, NO_SHOW, OFFICER], [OP_ACTIVE, DECLINED, OFFICER],
        ]);
    });

    it('the op is read in its host org, and a failed read of the op or of the row refuses; nothing is removed', async () => {
        h.failStatusRead = true;
        await expect(leaveOperation(OP_SCHEDULED, PLAIN, ORG)).rejects.toThrow(OPERATION_UNCHECKED_MESSAGE);
        h.failStatusRead = false;
        h.fake.state.faults['operation_participants:select'] = FAULT;
        await expect(leaveOperation(OP_SCHEDULED, PLAIN, ORG)).rejects.toThrow(OPERATION_UNCHECKED_MESSAGE);
        delete h.fake.state.faults['operation_participants:select'];
        expect(deletes()).toHaveLength(0);
        expect(row(OP_SCHEDULED, PLAIN)).toBeDefined();
        await leaveOperation(OP_SCHEDULED, PLAIN, ORG);
        const statusRead = h.fake.state.calls.filter((c) => c.table === 'operations' && c.verb === 'select' && /\bstatus\b/.test(c.columns ?? '')).pop();
        expect(statusRead?.filters).toEqual(expect.arrayContaining([
            { op: 'eq', col: 'id', val: OP_SCHEDULED }, { op: 'eq', col: 'organization_id', val: ORG },
        ]));
    });

    it('a settled op still answers a member\'s leave with the settled words (the settled check runs first)', async () => {
        const err = await rejection(leaveOperation(OP_SETTLED, NO_SHOW, ORG));
        expect(err).toBeInstanceOf(RenderableDenial);
        expect((err as Error).message).toBe(OPERATION_SETTLED_MESSAGE);
    });

    it('the leave rule reads the record\'s own took-part patterns', () => {
        expect(rosterRowCounts({ attendance: 'Registered', rsvp: null })).toBe(true);
        expect(rosterRowCounts({ attendance: 'Late', rsvp: 'Declined' })).toBe(true);
        expect(rosterRowCounts({ attendance: 'No Show', rsvp: 'Accepted' })).toBe(false);
        expect(rosterRowCounts({ attendance: null, rsvp: 'declined' })).toBe(false);
        // A pattern matches the WHOLE value, as PostgREST's ilike does (verify pass): a legacy mark that
        // only contains one is not it, or the leave rule and the record's SQL tree would disagree.
        expect(rosterRowCounts({ attendance: 'Unexcused', rsvp: null })).toBe(true);
        expect(rosterRowCounts({ attendance: 'Latecomer', rsvp: 'Declined' })).toBe(false);
        expect(selfLeaveBlock({ attendance: 'Unexcused', rsvp: null }, 'Active')).toBeNull();
        expect(selfLeaveBlock(null, 'Concluded')).toBe('concluded');
        expect(selfLeaveBlock(null, 'Active')).toBeNull();
        expect(selfLeaveBlock({ attendance: 'Registered', rsvp: 'Declined' }, 'Scheduled')).toBeNull();
        expect(selfLeaveBlock({ attendance: 'Registered', rsvp: 'Declined' }, 'Active')).toBe('declined');
        expect(selfLeaveBlock({ attendance: 'Excused', rsvp: 'Accepted' }, 'Planning')).toBe('marked');
    });
});

// -----------------------------------------------------------------------------
describe('a join is one statement', () => {
    it('a first join is the one insert: no follow-up UPDATE is ever sent, so no fault there can fail a join that happened', async () => {
        h.fake.state.faults['operation_participants:update'] = FAULT;
        await joinOperation(OP_ACTIVE, NEWCOMER, undefined, ORG, { codeRequired: false });
        expect(row(OP_ACTIVE, NEWCOMER)).toMatchObject({ attendance_status: 'Registered' });
        expect(participantWrites().map((c) => c.verb)).toEqual(['upsert']);
        expect(logRows()).toEqual([expect.objectContaining({ entry_type: 'JOIN', author_id: NEWCOMER })]);
    });

    it('a live re-join writes nothing, and it changes nothing (a role is written only when one is given)', async () => {
        h.fake.state.faults['operation_participants:update'] = FAULT;
        await joinOperation(OP_ACTIVE, PLAIN, undefined, ORG, { codeRequired: false });
        expect(participantWrites().map((c) => c.verb)).toEqual([]);
        expect(row(OP_ACTIVE, PLAIN)).toMatchObject({ role_requested: 'Gunner', attendance_status: 'Registered' });
        expect(logRows().filter((l) => l.entry_type === 'JOIN')).toHaveLength(0);
    });
});
