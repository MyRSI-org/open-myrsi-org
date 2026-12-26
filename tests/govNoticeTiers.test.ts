// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, type Row } from './fixtures/govClockDb';
import type { NotifyInput, ResolveInput } from '../lib/db/notifications';

// =============================================================================
// Government notices, tiered: notifyOrg is gone
// =============================================================================
// Every notice goes through notify() from lib/db/government/notices.ts with a prefixed subject, a GENERIC body (no title,
// name or reason: a push lands on a lock screen) and a deep link to the record, to the tier's audience:
//   election called / by-election / cancelled / candidacy open   gov:participate        bell, no push, fyi
//   election voting open                                          gov:participate        push, ACTION
//   certified                                                     gov:view               push, fyi
//   order issued                                                  all ? gov:view : the scoped units' gov:view holders
//   bill proposed / vetoed                                        live voting seats      push, fyi
//   bill vote open                                                live voting seats      push, ACTION
//   motion vote open                                              restricted seats, else gov:participate; push, ACTION
// and the handlers fire one only when the guarded write really changed something (a no-op tells nobody); the record
// changes (conclude, repeal, cancel a motion, revoke, raise a motion) tell nobody.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/govClockDb').GovDb,
    notices: [] as NotifyInput[],
    resolves: [] as ResolveInput[],
    holders: {} as Record<string, number[]>,
    /** The holder list answers cut at the recipient cap (saturated) when set. */
    saturated: false,
    /** What the gate says, asked about one member (userHoldsPermission). */
    direct: {} as Record<string, number[]>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Row) => h.db.client.rpc(fn, a) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: () => Promise.resolve(),
        getSystemRoles: async () => ({ client: { id: 9, name: 'Client' } }),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: NotifyInput) => {
        h.notices.push(input);
        const to = input.to as { users?: number[]; permission?: string };
        return { recipientIds: to.users ?? h.holders[to.permission ?? ''] ?? [], notificationIds: [] };
    }),
    resolveNotifications: vi.fn(async (input: ResolveInput) => { h.resolves.push(input); return 0; }),
}));
vi.mock('../lib/db/permissionHolders', () => ({
    usersHoldingPermission: vi.fn(async (_org: string, permission: string) => ({ ids: h.holders[permission] ?? [], saturated: h.saturated })),
    userHoldsPermission: vi.fn(async (_org: string, userId: number, permission: string) => (h.direct[permission] ?? []).includes(userId)),
}));

const notices = await import('../lib/db/government/notices');
const { isNotificationLink } = await import('../lib/notificationSpine');
const { parseGovernmentAddress } = await import('../lib/addressable');

const ORG = 'org-1';
const NOW = Date.now();
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const ORDER = '0f3c2a9e-1b2c-4d5e-8f90-1234567890ab';
const TITLES = ['Secret Treaty Act', 'Curfew for Sector 9', 'Motion to Censure Vex'];

// Offices: 1 Senate (votes), 2 House (votes, ABOLISHED), 3 Cabinet (no vote). Seats: 101 + 102 on 1, 103 on 1 but
// lapsed, 104 on 1 but ended, 105 on 2 (abolished office), 106 on 3. Members 101..106 (+ 107 in unit 50, 108 in unit 51).
function seed(): void {
    h.db = makeGovDb({
        government_positions: [
            { id: 1, organization_id: ORG, name: 'Senate', can_vote_legislation: true, archived_at: null },
            { id: 2, organization_id: ORG, name: 'House', can_vote_legislation: true, archived_at: iso(NOW - DAY) },
            { id: 3, organization_id: ORG, name: 'Cabinet', can_vote_legislation: false, archived_at: null },
        ],
        government_position_holders: [
            { id: 11, organization_id: ORG, position_id: 1, user_id: 101, ended_at: null, term_ends_at: null },
            { id: 12, organization_id: ORG, position_id: 1, user_id: 102, ended_at: null, term_ends_at: iso(NOW + DAY) },
            { id: 13, organization_id: ORG, position_id: 1, user_id: 103, ended_at: null, term_ends_at: iso(NOW - DAY) },
            { id: 14, organization_id: ORG, position_id: 1, user_id: 104, ended_at: iso(NOW - DAY), term_ends_at: null },
            { id: 15, organization_id: ORG, position_id: 2, user_id: 105, ended_at: null, term_ends_at: null },
            { id: 16, organization_id: ORG, position_id: 3, user_id: 106, ended_at: null, term_ends_at: null },
            // A live voting seat whose holder cannot read Government (a Client, or a role without gov:view): never told.
            { id: 17, organization_id: ORG, position_id: 1, user_id: 110, ended_at: null, term_ends_at: null },
        ],
        users: [101, 102, 103, 104, 105, 106].map((id): Row => ({ id, organization_id: ORG, unit_id: null, deleted_at: null }))
            .concat([
                { id: 107, organization_id: ORG, unit_id: 50, deleted_at: null },
                { id: 108, organization_id: ORG, unit_id: 51, deleted_at: null },
                { id: 109, organization_id: ORG, unit_id: 50, deleted_at: iso(NOW - DAY) },
                { id: 110, organization_id: ORG, unit_id: 50, deleted_at: null },
            ]),
        government_elections: [{ id: 42, organization_id: ORG, status: 'Voting' }],
        government_legislation: [{ id: 7, organization_id: ORG, status: 'Voting' }],
        government_motions: [{ id: 3, organization_id: ORG, status: 'Voting' }],
        government_election_voter_registry: [],
        government_legislation_votes: [],
        government_motion_voter_registry: [],
        government_motion_votes: [],
    });
}

beforeEach(() => {
    h.notices = [];
    h.resolves = [];
    // 101, 102, 106, 107 can read Government; 102 cannot participate; 110 holds nothing (a Client, say).
    h.holders = { 'gov:view': [101, 102, 103, 105, 106, 107], 'gov:participate': [101, 105, 106, 107] };
    h.saturated = false;
    h.direct = {};
    seed();
});

/** Every notice's shared rules: the module noun, a prefixed subject, a link that opens that record, generic words. */
function expectWellFormed(n: NotifyInput, kind: 'election' | 'bill' | 'motion' | 'order', id: number | string) {
    expect(n.source).toBe('government');
    expect(n.sourceId).toBe(`${kind}:${id}`);
    expect(isNotificationLink(n.link)).toBe(true);
    const parsed = parseGovernmentAddress(new URLSearchParams(String(n.link).slice(1)));
    expect(parsed.govRecord).toEqual({ kind, id: String(id) });
    for (const t of TITLES) {
        expect(n.title).not.toContain(t);
        expect(n.body ?? '').not.toContain(t);
    }
    expect(JSON.stringify(n)).not.toMatch(/reason|title":"[^"]*(Act|Curfew|Censure)/);
}

describe('the tier table, function by function', () => {
    it('an election called or a by-election called: a bell row to gov:participate, no push', async () => {
        await notices.noticeElectionCalled(ORG, 42);
        await notices.noticeElectionCalled(ORG, 43, true);
        expect(h.notices.map((n) => [n.to, n.kind, n.category, n.push, n.type])).toEqual([
            [{ permission: 'gov:participate' }, 'fyi', 'org_business', false, 'election_called'],
            [{ permission: 'gov:participate' }, 'fyi', 'org_business', false, 'by_election_called'],
        ]);
        expectWellFormed(h.notices[0], 'election', 42);
        expectWellFormed(h.notices[1], 'election', 43);
    });

    it('an election cancelled and candidacy opening: bell rows to gov:participate, no push', async () => {
        await notices.noticeElectionCancelled(ORG, 42);
        await notices.noticeCandidacyOpen(ORG, 42);
        for (const n of h.notices) {
            expect(n).toMatchObject({ to: { permission: 'gov:participate' }, kind: 'fyi', category: 'org_business', push: false });
            expectWellFormed(n, 'election', 42);
        }
        expect(h.notices.map((n) => n.type)).toEqual(['election_cancelled', 'election_candidacy_open']);
    });

    it('voting open: owed work for every member who may vote, pushed, its own row type (never grouped: an action)', async () => {
        await notices.noticeElectionVotingOpen(ORG, 42);
        expect(h.notices).toHaveLength(1);
        expect(h.notices[0]).toMatchObject({ to: { permission: 'gov:participate' }, kind: 'action', category: 'work', type: 'election_voting_open' });
        expect(h.notices[0].push).toMatchObject({ tag: 'gov-election-42' });
        expectWellFormed(h.notices[0], 'election', 42);
    });

    it('certified: once, to everyone who can see Government, pushed', async () => {
        await notices.noticeCertified(ORG, 42);
        expect(h.notices[0]).toMatchObject({ to: { permission: 'gov:view' }, kind: 'fyi', category: 'org_business', type: 'election_certified' });
        expect(h.notices[0].push).toBeUndefined();
        expectWellFormed(h.notices[0], 'election', 42);
    });

    it('bill proposed, vote open, vetoed: the LIVE seats that can vote (not lapsed, not ended, not an abolished office), who can read it', async () => {
        await notices.noticeBillProposed(ORG, 7);
        await notices.noticeBillVoteOpen(ORG, 7);
        await notices.noticeBillVetoed(ORG, 7);
        expect(h.notices.map((n) => n.to)).toEqual([{ users: [101, 102] }, { users: [101, 102] }, { users: [101, 102] }]);
        expect(h.notices.map((n) => [n.kind, n.category, n.type])).toEqual([
            ['fyi', 'org_business', 'bill_proposed'], ['action', 'work', 'bill_vote_open'], ['fyi', 'org_business', 'bill_vetoed'],
        ]);
        expect(h.notices[1].push).toMatchObject({ tag: 'gov-bill-7' });
        for (const n of h.notices) expectWellFormed(n, 'bill', 7);
    });

    it('a bill with no live voting seat tells nobody (no notify at all)', async () => {
        h.db.tables.government_position_holders = [];
        await notices.noticeBillProposed(ORG, 7);
        await notices.noticeBillVoteOpen(ORG, 7);
        expect(h.notices).toEqual([]);
    });

    it('motion vote open: its restricted seats who may vote, else every gov:participate holder; owed work, pushed', async () => {
        await notices.noticeMotionVoteOpen(ORG, 3, [1, 3]);
        await notices.noticeMotionVoteOpen(ORG, 4, null);
        // Seats on 1 (101, 102) and 3 (106), who may vote (gov:participate: 101, 106; 102 may not).
        expect(h.notices[0]).toMatchObject({ to: { users: [101, 106] }, kind: 'action', category: 'work', type: 'motion_vote_open' });
        expect(h.notices[1]).toMatchObject({ to: { permission: 'gov:participate' }, kind: 'action', type: 'motion_vote_open' });
        expectWellFormed(h.notices[0], 'motion', 3);
        expectWellFormed(h.notices[1], 'motion', 4);
    });

    it('order issued: everyone who can read Government when it applies to all; else ONLY the scoped units\' readers', async () => {
        await notices.noticeOrderIssued(ORG, ORDER, { appliesToAll: true, unitIds: [] });
        await notices.noticeOrderIssued(ORG, ORDER, { appliesToAll: false, unitIds: [50] });
        expect(h.notices[0]).toMatchObject({ to: { permission: 'gov:view' }, kind: 'fyi', category: 'org_business', type: 'order_issued' });
        // Unit 50: 107 (reads Government), 109 (left the org), 110 (holds nothing). Never unit 51's 108, never the org.
        expect(h.notices[1]).toMatchObject({ to: { users: [107] } });
        for (const n of h.notices) expectWellFormed(n, 'order', ORDER);
    });

    it('a scoped order whose units reach nobody tells nobody (it never widens to the org)', async () => {
        await notices.noticeOrderIssued(ORG, ORDER, { appliesToAll: false, unitIds: [51] });
        await notices.noticeOrderIssued(ORG, ORDER, { appliesToAll: false, unitIds: [] });
        expect(h.notices).toEqual([]);
    });

    it('a notice that throws never fails the caller', async () => {
        const { notify } = await import('../lib/db/notifications');
        vi.mocked(notify).mockRejectedValueOnce(new Error('spine down'));
        await expect(notices.noticeCertified(ORG, 42)).resolves.toBe(0);
    });
});

describe('the member who acted is not told of their own act; owed work is never withheld from them', () => {
    it('every fyi with an actor leaves exactly that member out', async () => {
        await notices.noticeElectionCalled(ORG, 42, false, 7);
        await notices.noticeElectionCalled(ORG, 43, true, 7);
        await notices.noticeElectionCancelled(ORG, 42, 7);
        await notices.noticeCandidacyOpen(ORG, 42, 7);
        await notices.noticeCertified(ORG, 42, 7);
        await notices.noticeBillProposed(ORG, 7, 101);
        await notices.noticeBillVetoed(ORG, 7, 102);
        await notices.noticeOrderIssued(ORG, ORDER, { appliesToAll: true, unitIds: [] }, 107);
        await notices.noticeOrderIssued(ORG, ORDER, { appliesToAll: false, unitIds: [50] }, 7);
        expect(h.notices.map((n) => n.excludeUserIds)).toEqual([[7], [7], [7], [7], [7], [101], [102], [107], [7]]);
    });

    it('the clock (no actor) leaves nobody out', async () => {
        await notices.noticeCandidacyOpen(ORG, 42);
        await notices.noticeCertified(ORG, 42, null);
        expect(h.notices.map((n) => n.excludeUserIds)).toEqual([undefined, undefined]);
    });

    it('a vote opening owes the opener their vote like anyone else (no exclusion on an action)', async () => {
        await notices.noticeElectionVotingOpen(ORG, 42);
        await notices.noticeBillVoteOpen(ORG, 7);
        await notices.noticeMotionVoteOpen(ORG, 3, null);
        expect(h.notices.map((n) => [n.kind, n.excludeUserIds])).toEqual([['action', undefined], ['action', undefined], ['action', undefined]]);
    });
});

describe('a holder list cut at the recipient cap is not trusted to say no', () => {
    it('a seat holder the cut list does not name is asked directly, and told only when the gate says yes', async () => {
        // The cut list names 101 only; asked directly, 102 reads Government and 110 does not.
        h.holders = { 'gov:view': [101], 'gov:participate': [101] };
        h.saturated = true;
        h.direct = { 'gov:view': [101, 102] };
        expect(await notices.billVoters(ORG)).toEqual([101, 102]);
        await notices.noticeBillVoteOpen(ORG, 7);
        expect(h.notices[0].to).toEqual({ users: [101, 102] });
    });

    it('a list that was not cut is the answer (nobody is asked one by one)', async () => {
        const { userHoldsPermission } = await import('../lib/db/permissionHolders');
        vi.mocked(userHoldsPermission).mockClear();
        expect(await notices.billVoters(ORG)).toEqual([101, 102]);
        expect(vi.mocked(userHoldsPermission)).not.toHaveBeenCalled();
    });
});

