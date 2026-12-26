import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The action-site notices (user, intel, operations; Government's are tests/govNoticeTiers.test.ts)
// =============================================================================
// The old push helpers are thin wrappers over `notify()`, and they write an honest
// bell row ONLY from what the call site attaches under `payload.notice`. A site that
// attaches nothing still becomes durable, but as an `about_me` row with no subject and
// no link — the wrapper logs that as a regression. So every site here is pinned on the
// three things the row needs to be worth opening.
//   1. a CATEGORY the member recognises (29f) — never the default;
//   2. a SUBJECT (`source` + `sourceId`) so same-hour rows fold and the module
//      can later resolve them.
//   3. a LINK to the module.
// And the Rule-4 half: free-text reasons (a cancelled election, a vetoed bill, a
// revoked order, a cancelled contract) never ride a row — the record keeps them.
//
// The push layer is mocked at `./lib/push.js`; the db barrel is mocked per
// handler. Both are `.js` specifiers because that is how the action files import
// them.

const h = vi.hoisted(() => ({
    perm: [] as Array<{ permission: string; payload: Record<string, unknown>; organizationId: string }>,
    users: [] as Array<{ userIds: number[]; payload: Record<string, unknown>; organizationId: string }>,
    staff: [] as Array<{ payload: Record<string, unknown>; organizationId: string }>,
    notifications: [] as Array<{ organizationId: string; userId: number; input: Record<string, unknown> }>,
    notifies: [] as Array<Record<string, unknown>>,
    /** What the government db calls return: `{ id, title, status }` per call. */
    govResult: { id: 41, title: 'Senate Act 12', status: undefined as string | undefined },
    /** A status-guarded db call that changed nothing returns null (or throws). */
    govNull: false,
    govThrows: false,
    certified: [] as Array<{ organizationId: string; electionId: number }>,
    closedWork: [] as Array<{ organizationId: string; ids: number[] }>,
    calls: [] as Array<{ fn: string; args: unknown[] }>,
    /** The operation notices that go through notifyOperationPeople (notify(), a deep link). */
    opNotices: [] as unknown[][],
}));

vi.mock('../lib/push.js', () => ({
    sendPushToPermission: vi.fn(async (permission: string, payload: Record<string, unknown>, organizationId: string) => {
        h.perm.push({ permission, payload, organizationId });
    }),
    sendPushToUsers: vi.fn(async (userIds: number[], payload: Record<string, unknown>, organizationId: string) => {
        h.users.push({ userIds, payload, organizationId });
    }),
    sendPushToStaff: vi.fn(async (payload: Record<string, unknown>, organizationId: string) => {
        h.staff.push({ payload, organizationId });
    }),
    sendPushToCommand: vi.fn(async () => undefined),
    sendPushToRoles: vi.fn(async () => undefined),
    sendPushToAll: vi.fn(async () => undefined),
}));

vi.mock('../lib/discord.js', () => ({
    createGuildScheduledEvent: vi.fn(async () => null),
    deleteGuildScheduledEvent: vi.fn(async () => undefined),
    updateGuildScheduledEvent: vi.fn(async () => undefined),
    listGuildChannels: vi.fn(async () => []),
    postOperationAnnouncementEmbed: vi.fn(async () => null),
    editOperationAnnouncementEmbed: vi.fn(async () => undefined),
    deleteDiscordChannelMessage: vi.fn(async () => undefined),
    sendDiscordChannelMessage: vi.fn(async () => null),
    buildMentionContent: vi.fn(() => ({})),
}));

vi.mock('../lib/ai.js', () => ({}));

// Every op-scoped write passes the operation write guard first (lib/db/opPhase.ts, proven
// through the dispatcher in tests/opM02Dispatch.test.ts). Here it admits the caller, as the
// operation's staff when they hold operations:manage; the seat writes are 015's (opSeats).
vi.mock('../lib/db/opPhase.js', () => ({
    loadOpForWrite: vi.fn(async (a: { operationId: string; viewer?: { permissions?: string[] } | null }) => ({
        operationId: a.operationId, hostOrgId: 'org-1', callerOrg: 'org-1', isJoint: false, hostMember: true, pinLocked: false,
        op: { id: a.operationId, status: 'Scheduled' },
        flags: { staff: !!a.viewer?.permissions?.includes('operations:manage'), deputy: false, onRoster: false },
        lock: { locksAt: null, locked: false },
    })),
    lockDateWords: () => null,
    // The rework's allyOwn target check: the mocked guard admits no ally officer (allyOwn absent), so it never bites.
    assertAllyOwnTarget: () => undefined,
    // A member's org alone, read lean: the removal notice's recipient org (the recipient is an ally's member here).
    memberOrgOf: async () => 'org-ally',
}));
vi.mock('../lib/db/opIntents.js', () => ({ clearIntent: vi.fn(async () => undefined) }));
// A write's answer is re-keyed for the caller, and its raw target ids held to the caller's org, through a users read
// (both proven in tests/jointOpGuestAnswers.test.ts); this file is about the bell row, so both pass as they came.
vi.mock('../lib/db/opGuests.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/opGuests')>()),
    guestKeysInAnswer: async (answer: unknown) => answer,
    withGuestTargets: async (_op: string, _host: string, _caller: string, p: unknown) => p,
}));
vi.mock('../lib/db/opSeats.js', () => ({
    assertSeatableMember: vi.fn(async (_op: string, org: string, id: number) => ({ userId: id, organizationId: org })),
    takeSeat: vi.fn(async () => ({ slotId: 1, movedFrom: null })),
    seatCertificateShort: vi.fn(async () => null),
    settleAsksAfterSeat: vi.fn(async () => []),
    assertClaimable: vi.fn(async () => undefined),
    leaveSeat: vi.fn(async () => null),
    slotIdOf: (v: unknown) => (typeof v === 'number' ? v : null),
    readOpenAsks: vi.fn(async () => []),
    resolveAsks: vi.fn(async () => undefined),
}));

vi.mock('../lib/db.js', () => {
    const gov = (fn = 'gov') => vi.fn(async (...args: unknown[]) => {
        h.calls.push({ fn, args });
        if (h.govThrows) throw new Error('This election can no longer be cancelled.');
        return h.govNull ? null : { ...h.govResult };
    });
    // The writers that really return nothing (they throw on anything they did not write): a mock
    // returning a titled row here would pin a notice body the product never sends.
    const voidGov = (fn = 'gov') => vi.fn(async (...args: unknown[]) => {
        h.calls.push({ fn, args });
        if (h.govThrows) throw new Error('refused');
        return undefined;
    });
    // A settings read that finds no Discord channel, so the fire-and-forget
    // intel Discord post returns before it builds an embed.
    const noSettings = { select: () => noSettings, eq: () => noSettings, in: () => noSettings, then: (r: (v: unknown) => unknown) => r({ data: [], error: null }) };
    return {
        supabase: { from: () => noSettings },
        // --- government ---
        createElection: gov(), advanceElection: gov('advanceElection'), cancelElection: gov('cancelElection'), certifyElection: gov('certifyElection'),
        voidElection: gov('voidElection'), updateElection: gov('updateElection'),
        callByElection: gov(), proposeLegislation: gov(), startLegislationVote: gov(),
        concludeLegislationVote: gov(), vetoLegislation: voidGov(), repealLegislation: gov(),
        createMotion: gov(), startMotionVote: gov('startMotionVote'), closeMotion: gov('closeMotion'), cancelMotion: gov('cancelMotion'),
        createGovernmentOrder: gov('createGovernmentOrder'), updateGovernmentOrder: voidGov('updateGovernmentOrder'), revokeGovernmentOrder: voidGov(),
        deleteGovernmentPosition: vi.fn(async () => { h.calls.push({ fn: 'deleteGovernmentPosition', args: [] }); }),
        listOpenElectionIdsForPosition: vi.fn(async () => { h.calls.push({ fn: 'listOpenElectionIdsForPosition', args: [] }); return [5, 6]; }),
        closeElectionWork: vi.fn(async (organizationId: string, ids: number[]) => { h.calls.push({ fn: 'closeElectionWork', args: [] }); h.closedWork.push({ organizationId, ids }); }),
        // --- operations ---
        leaveOperation: vi.fn(async () => true),
        verifyOperationAccess: vi.fn(async () => ({ isJoint: false, hostOrgId: 'org-1' })),
        broadcastOpChange: vi.fn(async () => undefined),
        addOperationTask: vi.fn(async () => ({ id: 1, assigned_user_id: 9 })),
        addCommandNode: vi.fn(async () => ({ id: 2, assigned_user_id: 9 })),
        logLiveChange: vi.fn(async () => undefined),
        notifyOperationPeople: vi.fn(async (...args: unknown[]) => { h.opNotices.push(args); return 1; }),
        getUserById: vi.fn(async (id: number) => ({ id, organizationId: 'org-ally' })),
        createNotification: vi.fn(async (organizationId: string, userId: number, input: Record<string, unknown>) => {
            h.notifications.push({ organizationId, userId, input });
            return null;
        }),
        // Send a test goes straight through notify() with selfTest (its rules: tests/testPushIgnoresPrefs.test.ts).
        notify: vi.fn(async (input: Record<string, unknown>) => { h.notifies.push(input); return { recipientIds: [], notificationIds: [] }; }),
        // Send a test first checks the caller's devices are on the push services.
        assertOwnPushDevicesOnService: vi.fn(async () => undefined),
        SELF_TEST_TYPE: 'system-test',
    };
});

import { userActions } from '../api/actions/user';
import { operationActions } from '../api/actions/operations';
import { isNotificationCategory } from '../lib/notificationSpine';

type Handler = (payload: Record<string, unknown>) => Promise<unknown>;
const usr = userActions as unknown as Record<string, Handler>;
const ops = operationActions as unknown as Record<string, Handler>;

const ORG = 'org-1';
const ACTOR = 7;

/** Let the fire-and-forget `.catch` chains settle so every mock call is recorded. */
const settle = () => new Promise<void>(r => setTimeout(r, 0));

beforeEach(() => {
    h.perm = []; h.users = []; h.staff = []; h.notifications = []; h.notifies = [];
    h.govResult = { id: 41, title: 'Senate Act 12', status: undefined };
    h.govNull = false;
    h.govThrows = false;
    h.certified = [];
    h.closedWork = [];
    h.calls = [];
});

// Its sites are pinned by tests/govNoticeTiers.test.ts.

// marketplace — moved: every Marketplace notice, v15's six pushes included, is written by lib/db/marketplace/notices.ts from
// the writers through notify(), in the recipient's own org. Proved by behaviour in tests/marketplaceNoticePairs.test.ts,
// tests/marketplaceNoticeAudience.test.ts and tests/marketplaceNoticesGeneric.test.ts.

// -----------------------------------------------------------------------------
// user.ts — the self-test writes a row too
// -----------------------------------------------------------------------------
describe('user:test_push', () => {
    it('is filed in the caller\'s org as `about_me`, and it says it is a test', async () => {
        await usr['user:test_push']({ userId: ACTOR, organizationId: ORG });
        // Straight through notify() (a row and a push), as the caller's own Send a test.
        expect(h.users).toHaveLength(0);
        expect(h.notifies).toHaveLength(1);
        const input = h.notifies[0];
        expect(input.organizationId).toBe(ORG);
        expect(input.to).toEqual({ users: [ACTOR] });
        expect(input.selfTest).toEqual({ callerId: ACTOR });
        expect({ kind: input.kind, category: input.category, type: input.type, source: input.source }).toEqual({ kind: 'fyi', category: 'about_me', type: 'system-test', source: undefined });
        // The Settings tab's words (the Alerts card's "Send a test"); the title says it is a test.
        expect(input.title, 'M03 re-worded the self-test: the title says it is a test').toBe('Test alert');
        expect(input.body, 'M03 re-worded the self-test body').toBe('Alerts reach this device.');
    });
});

// -----------------------------------------------------------------------------
// intel — moved: a bulletin's notice is written by lib/db/intelNotices.ts through notify(), to the READ GATE (`{
// permission: 'intel:view' }`, never the staff roles), generic when classified or caveated, signalling the whole
// intel:view audience. Proved by behaviour in tests/intelBulletinWrites.test.ts.
// -----------------------------------------------------------------------------

// -----------------------------------------------------------------------------
// operations.ts — a direct bell row gains the ops_duty subject; an assignment goes through the operation's audience
// -----------------------------------------------------------------------------
describe('operations: every direct bell row is ops_duty about its operation, filed in the recipient\'s org', () => {
    const OP = 'op-uuid-1';
    const TARGET = 9;

    const SITES: Array<[string, Record<string, unknown>, string]> = [
        ['operation:leave', { operationId: OP, targetUserId: TARGET, user: { permissions: ['operations:manage'] } }, 'Removed from an operation'],
    ];

    it.each(SITES)('%s', async (action, payload, title) => {
        await ops[action]({ ...payload, userId: ACTOR, organizationId: ORG });
        expect(h.notifications, `${action} wrote no row`).toHaveLength(1);
        const row = h.notifications[0];
        // Unchanged: the row is filed under the recipient's OWN org (joint-op safe).
        expect(row.organizationId).toBe('org-ally');
        expect(row.userId).toBe(TARGET);
        expect(row.input.title).toBe(title);
        expect(row.input.link).toBe('operations');
        expect(row.input.category).toBe('ops_duty');
        expect(isNotificationCategory(row.input.category)).toBe(true);
        expect(row.input.source).toBe('operation');
        expect(row.input.sourceId).toBe(OP);
        expect(row.input.kind).toBeUndefined();
    });

    // A task's or a command role's assignee is told through the operation's notice audience (notifyOperationPeople: only a
    // member the operation's read would show it to now, a failed read tells nobody; the real judge runs in
    // opNoticeVisibility.test.ts), never a direct bell row; assigning yourself tells nobody.
    it.each([
        ['operation:add_task', { operationId: OP, data: { title: 't' } }, { type: 'operation_assigned', title: 'New task assignment', body: 'You have been assigned a task in an operation.', tab: 'execution', push: true }],
        ['operation:add_command_node', { operationId: OP, data: { title: 'c' } }, { type: 'operation_assigned', title: 'Assigned a command role', body: 'You have been assigned a command position in an operation.', tab: 'command', push: true }],
    ] as Array<[string, Record<string, unknown>, Record<string, unknown>]>)('%s tells the assignee only through the operation notice audience', async (action, payload, words) => {
        h.opNotices = [];
        await ops[action]({ ...payload, userId: ACTOR, organizationId: ORG });
        expect(h.notifications, `${action} wrote a bell row past the operation's audience`).toHaveLength(0);
        expect(h.opNotices).toEqual([['org-1', OP, [TARGET], words]]);
        h.opNotices = [];
        await ops[action]({ ...payload, userId: TARGET, organizationId: ORG });
        expect(h.opNotices, 'assigning yourself tells nobody').toEqual([]);
        expect(h.notifications).toHaveLength(0);
    });

    // Seating someone is the commander's override; the seat application is retired. The notice goes
    // through notifyOperationPeople — notify(), ops_duty about the operation, a deep link to its
    // phase, filed per recipient org (its notify() shape is pinned in opM02Dispatch.test.ts).
    it('operation:assign_slot tells the seated member through the operation notice, never the officer', async () => {
        h.opNotices = [];
        await ops['operation:assign_slot']({ operationId: OP, slotId: 1, targetUserId: TARGET, userId: ACTOR, organizationId: ORG, user: { permissions: ['operations:manage'] } });
        expect(h.notifications).toHaveLength(0);
        expect(h.opNotices).toEqual([['org-1', OP, [TARGET], { type: 'operation_seat', title: 'Your seat changed', body: 'Open the operation to see where.', tab: 'admin', push: false }]]);
        h.opNotices = [];
        await ops['operation:assign_slot']({ operationId: OP, slotId: 1, targetUserId: ACTOR, userId: ACTOR, organizationId: ORG, user: { permissions: ['operations:manage'] } });
        expect(h.opNotices, 'seating yourself tells nobody').toEqual([]);
    });

    // Fold 3 review: a member's own leave is held to the record's rule; a manager's removal is not.
    it('operation:leave tells the writer who asked: a manager removing someone is "officer", anyone leaving is "self"', async () => {
        const db = await import('../lib/db.js');
        const leave = vi.mocked(db.leaveOperation);
        leave.mockClear();
        await ops['operation:leave']({ operationId: OP, targetUserId: TARGET, user: { permissions: ['operations:manage'] }, userId: ACTOR, organizationId: ORG });
        await ops['operation:leave']({ operationId: OP, userId: ACTOR, organizationId: ORG, user: { permissions: ['operations:manage'] } });
        await ops['operation:leave']({ operationId: OP, targetUserId: ACTOR, userId: ACTOR, organizationId: ORG, user: { permissions: [] } });
        expect(leave.mock.calls.map((c) => [c[1], c[3]])).toEqual([[TARGET, 'officer'], [ACTOR, 'self'], [ACTOR, 'self']]);
    });
});
