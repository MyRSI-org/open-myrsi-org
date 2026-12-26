import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore } from './fixtures/upliftRowStore';
import { opsClient } from './fixtures/opsRowStoreClient';

// =============================================================================
// A clearance or marker raise takes off the roster every member who no longer meets it, through the one removal path (leaveOperation
// as an officer's removal), judged by the seat write's own verdict in the member's own org; nobody who still meets it (cleared, the
// host's operations manager, the owner) is touched; a member who could not be judged or removed stays and is counted; a concluded
// operation's roster is its record. lib/db/opRosterDrop.ts, executed.
// =============================================================================

type Member = { id: number; organizationId: string; permissions: string[]; clearanceLevel: { level: number }; limitingMarkers: Array<{ id: number }> };

const h = vi.hoisted(() => ({
    client: null as unknown as { from: (t: string) => unknown },
    members: new Map<number, unknown>(),
    unreadable: new Set<number>(),
    asksUnreadable: false,
    resolves: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
// The member's own strict read is the drop's (MEMBER_JUDGE_SELECT); the office half is identity here, failing for an unreadable
// member as a strict read does (tests/opRosterDropStrict.test.ts runs the real one).
vi.mock('../lib/db/officeGrants', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/officeGrants')>()),
    resolveActingUser: async (u: { id?: number } | null, opts?: { strict?: boolean }) => {
        if (!opts?.strict) throw new Error('the drop judges from a strict read only');
        if (u && typeof u.id === 'number' && h.unreadable.has(u.id)) throw new Error('read failed');
        return u;
    },
}));

// A withdrawn seat request resolves its owed work (lib/db/opSeats.ts dropAsks): recorded here.
vi.mock('../lib/db/notifications', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/notifications')>()),
    resolveNotifications: async (input: Record<string, unknown>) => { h.resolves.push(input); return 1; },
}));

const { dropRosterWhoNoLongerSee, rosterDropWords, MEMBER_JUDGE_SELECT } = await import('../lib/db/opRosterDrop');

const ORG = 'org-a';
const ALLY = 'org-b';
const OP = '11111111-1111-4111-8111-111111111111';
const ADMIN = 1;
const MARKERS = 'limiting_markers:operation_limiting_markers(marker_id)';

const member = (id: number, level: number, over: Partial<Member> = {}): Member => ({
    id, organizationId: ORG, permissions: ['operations:view'], clearanceLevel: { level }, limitingMarkers: [], ...over,
});

let store: RowStore;
/** A member as the drop's own select returns them (MEMBER_JUDGE_SELECT): role grants, clearance, marker ids. */
const judgeRow = (m: Member) => ({
    id: m.id, organization_id: m.organizationId, role_id: 2, clearance_reviewed_at: null,
    role: { id: 2, role_permissions: m.permissions.map((name) => ({ permission: { name } })) },
    clearance_level: m.clearanceLevel.level > 0 ? { id: m.clearanceLevel.level, level: m.clearanceLevel.level, name: `L${m.clearanceLevel.level}`, description: null } : null,
    limiting_markers: m.limitingMarkers.map((x) => ({ marker: { id: x.id } })),
});
/** The users read: the drop's select, by id, live rows only. */
const usersTable = () => {
    let ids: number[] = [];
    let cols = '';
    const b: Record<string, unknown> = {
        select: (c: string) => { cols = c; return b; },
        in: (_c: string, v: number[]) => { ids = v; return b; },
        is: () => b,
        order: () => b,
        limit: () => b,
        then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
            // The seat requests' asker orgs (readOpenAsks).
            if (cols === 'id, organization_id') {
                if (h.asksUnreadable) return Promise.resolve({ data: null, error: { code: '57014' } }).then(ok, bad);
                const data = ids.map((id) => h.members.get(id) as Member | undefined).filter((m): m is Member => !!m).map((m) => ({ id: m.id, organization_id: m.organizationId }));
                return Promise.resolve({ data, error: null }).then(ok, bad);
            }
            if (cols !== MEMBER_JUDGE_SELECT) return Promise.resolve({ data: null, error: { code: 'XX000' } }).then(ok, bad);
            const data = ids.map((id) => h.members.get(id) as Member | undefined).filter((m): m is Member => !!m).map(judgeRow);
            return Promise.resolve({ data, error: null }).then(ok, bad);
        },
    };
    return b;
};
const seed = (op: Record<string, unknown>, roster: Member[], more: { intents?: Array<{ user_id: number; intent: string }>; deputies?: number[]; members?: Member[]; asks?: number[] } = {}) => {
    store = makeRowStore({
        operations: [{ id: OP, organization_id: ORG, status: 'Scheduled', type: 'Other', owner_id: 900, is_special: false, clearance_level: 3, [MARKERS]: [], ...op }],
        operation_participants: roster.map((m) => ({ operation_id: OP, user_id: m.id })),
        operation_intents: (more.intents ?? []).map((i) => ({ operation_id: OP, organization_id: ORG, ...i })),
        operation_grants: (more.deputies ?? []).map((id, n) => ({ id: `g${n}`, operation_id: OP, organization_id: ORG, user_id: id, scope: 'run', created_at: `2026-11-2${n}T10:00:00Z` })),
        operation_slot_assignments: (more.asks ?? []).map((id, n) => ({ id: 700 + n, operation_id: OP, slot_id: 70 + n, user_id: id, status: 'applied' })),
    });
    const ops = opsClient(store);
    h.client = { from: (t: string) => (t === 'users' ? usersTable() : ops.from(t)) };
    h.members = new Map([...roster, ...(more.members ?? [])].map((m) => [m.id, m]));
};

const LOW = member(111, 1);
const HIGH = member(112, 5);
const MANAGER = member(113, 0, { permissions: ['operations:view', 'operations:manage'] });
const OWNER = member(900, 0);
const ALLY_LOW = member(201, 1, { organizationId: ALLY });
const ALLY_MANAGER = member(202, 0, { organizationId: ALLY, permissions: ['operations:view', 'operations:manage'] });

beforeEach(() => {
    h.unreadable = new Set();
    h.asksUnreadable = false;
    h.resolves = [];
});

describe('a raise takes off the roster whoever no longer meets it', () => {
    // Review (withheld, MEDIUMs 3 and 4): a Maybe and a live deputy follow the operation off the roster (go-live's fyi, a seat
    // request's owed work), so the raise clears the answer and takes back the grant of whoever it keeps out, and says so.
    it('clears the stored answer of a member it keeps out and takes back an uncleared deputy grant; the cleared keep theirs', async () => {
        const maybeLow = member(121, 1);
        const cantLow = member(122, 0);
        const maybeHigh = member(123, 5);
        const deputyLow = member(124, 0);
        const deputyHigh = member(125, 4);
        seed({}, [HIGH], {
            intents: [{ user_id: 121, intent: 'maybe' }, { user_id: 122, intent: 'cant' }, { user_id: 123, intent: 'maybe' }],
            deputies: [124, 125],
            members: [maybeLow, cantLow, maybeHigh, deputyLow, deputyHigh],
        });
        const leave = vi.fn(async (..._a: unknown[]) => true);
        const answer = await dropRosterWhoNoLongerSee(ORG, OP, ADMIN, leave);
        expect(answer).toEqual({ dropped: 0, unchecked: 0, answersCleared: 2, deputiesRevoked: 1 });
        expect(leave).not.toHaveBeenCalled();
        expect(store.tables.operation_intents.map((i) => i.user_id)).toEqual([123]);
        expect(store.tables.operation_grants.map((g) => g.user_id)).toEqual([125]);
        expect(rosterDropWords(answer)).toBe("1 deputy no longer cleared was taken off the deputies. 2 Maybe or Can't answers from members no longer cleared were cleared.");
    });

    // Verify (withheld, MEDIUM 1): a seat request needs no place on the roster, and its outcome is told to the asker, so the raise
    // withdraws the open request of every asker it keeps out (by the system: the owed work resolves in the host's org and the asker's).
    it('withdraws the open seat request of an asker it keeps out (an ally\'s member in theirs); the cleared keep theirs; said', async () => {
        const askLow = member(131, 1);
        const askHigh = member(132, 5);
        const allyAskLow = member(203, 0, { organizationId: ALLY });
        seed({}, [HIGH], { asks: [131, 132, 203, 112], members: [askLow, askHigh, allyAskLow] });
        const leave = vi.fn(async (..._a: unknown[]) => true);
        const answer = await dropRosterWhoNoLongerSee(ORG, OP, ADMIN, leave);
        expect(answer).toEqual({ dropped: 0, unchecked: 0, asksWithdrawn: 2 });
        expect(leave).not.toHaveBeenCalled();
        expect(store.tables.operation_slot_assignments.map((a) => a.user_id).sort()).toEqual([112, 132]);
        expect(h.resolves.map((r) => [r.organizationId, r.sourceId, r.resolvedBy])).toEqual([
            [ORG, '700', { by: 'system', reason: 'withdrawn' }],
            [ORG, '702', { by: 'system', reason: 'withdrawn' }],
            [ALLY, '702', { by: 'system', reason: 'withdrawn' }],
        ]);
        expect(rosterDropWords(answer)).toBe('2 seat requests from members no longer cleared were withdrawn.');
    });

    it('seat requests that cannot be read are unchecked, never "nobody": every request stays open and the words say look', async () => {
        seed({}, [HIGH], { asks: [131], members: [member(131, 1)] });
        h.asksUnreadable = true;
        const answer = await dropRosterWhoNoLongerSee(ORG, OP, ADMIN, vi.fn(async () => true));
        expect(answer).toEqual({ dropped: 0, unchecked: 1 });
        expect(store.tables.operation_slot_assignments).toHaveLength(1);
        expect(h.resolves).toEqual([]);
        expect(rosterDropWords(answer)).toBe('1 member could not be checked against the new clearance: look at the roster, the deputies and the seat requests.');
    });

    it('a member who cannot be judged keeps their answer and their grant, counted once', async () => {
        seed({}, [], { intents: [{ user_id: 126, intent: 'maybe' }], deputies: [126], members: [member(126, 0)] });
        h.unreadable.add(126);
        const answer = await dropRosterWhoNoLongerSee(ORG, OP, ADMIN, vi.fn(async () => true));
        expect(answer).toEqual({ dropped: 0, unchecked: 1 });
        expect(store.tables.operation_intents).toHaveLength(1);
        expect(store.tables.operation_grants).toHaveLength(1);
    });

    it('drops the uncleared (an ally\'s manager among them, judged in their own org); keeps the cleared, the host\'s manager and the owner', async () => {
        seed({}, [LOW, HIGH, MANAGER, OWNER, ALLY_LOW, ALLY_MANAGER]);
        const leave = vi.fn(async (..._a: unknown[]) => true);
        const answer = await dropRosterWhoNoLongerSee(ORG, OP, ADMIN, leave);
        expect(answer).toEqual({ dropped: 3, unchecked: 0 });
        expect(leave.mock.calls.map((c) => c[1]).sort()).toEqual([111, 201, 202]);
        for (const call of leave.mock.calls) expect(call).toEqual([OP, call[1], ORG, 'officer', ADMIN]);
        expect(rosterDropWords(answer)).toBe('3 members no longer cleared were taken off the roster.');
    });

    it('a marker raise drops whoever lacks it', async () => {
        const marked = member(114, 9, { limitingMarkers: [{ id: 7 }] });
        seed({ clearance_level: 0, [MARKERS]: [{ marker_id: 7 }] }, [HIGH, marked]);
        const leave = vi.fn(async (..._a: unknown[]) => true);
        expect(await dropRosterWhoNoLongerSee(ORG, OP, ADMIN, leave)).toEqual({ dropped: 1, unchecked: 0 });
        expect(leave.mock.calls.map((c) => c[1])).toEqual([112]);
    });

    it('a member who could not be judged, or whose removal failed, stays on the roster and is counted; the words say so', async () => {
        seed({}, [LOW, member(115, 0)]);
        h.unreadable.add(115);
        const leave = vi.fn(async (..._a: unknown[]): Promise<boolean> => { throw new Error('seat release failed'); });
        const answer = await dropRosterWhoNoLongerSee(ORG, OP, ADMIN, leave);
        expect(answer).toEqual({ dropped: 0, unchecked: 2 });
        expect(leave.mock.calls.map((c) => c[1])).toEqual([111]);
        expect(rosterDropWords(answer)).toBe('2 members could not be checked against the new clearance: look at the roster, the deputies and the seat requests.');
    });

    it('a concluded operation\'s roster is its record; an operation with nothing raised drops nobody', async () => {
        const leave = vi.fn(async (..._a: unknown[]) => true);
        seed({ status: 'Concluded' }, [LOW]);
        expect(await dropRosterWhoNoLongerSee(ORG, OP, ADMIN, leave)).toEqual({ dropped: 0, unchecked: 0 });
        seed({ clearance_level: 0 }, [LOW]);
        expect(await dropRosterWhoNoLongerSee(ORG, OP, ADMIN, leave)).toEqual({ dropped: 0, unchecked: 0 });
        expect(leave).not.toHaveBeenCalled();
        expect(rosterDropWords({ dropped: 0, unchecked: 0 })).toBeNull();
        expect(rosterDropWords({ dropped: 1, unchecked: 0 })).toBe('1 member no longer cleared was taken off the roster.');
    });

    it('another org\'s operation is never read as this org\'s: nobody is dropped and the words say it could not check', async () => {
        seed({ organization_id: ALLY }, [LOW]);
        const leave = vi.fn(async (..._a: unknown[]) => true);
        expect(await dropRosterWhoNoLongerSee(ORG, OP, ADMIN, leave)).toEqual({ dropped: 0, unchecked: 1 });
        expect(leave).not.toHaveBeenCalled();
    });
});
