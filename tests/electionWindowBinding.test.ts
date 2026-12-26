import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeElectionDb, electionRow, iso, type Row } from './fixtures/electionDb';

// =============================================================================
// The electorate's window is binding, and whoever read the running count does not decide the election
// =============================================================================
// An electoral officer (a seeded Dispatcher default) could run a snap election (open voting and close the polls on one
// ballot) or close a week-long vote the moment the live projection showed their pick ahead, then certify. Now, below
// gov:admin: a schedule gives voting at least ELECTION_MIN_VOTING_HOURS, voting is not opened by hand with less than that
// left, the close never moves earlier once voting is open, and the polls are not closed by hand before the scheduled
// close (with none, before they have been open that long). And a member with the projection's has-seen-the-count mark
// (039) neither closes the polls, moves the close, cancels, voids nor certifies that election, gov:admin included.
// The REAL writers run over the row store (tests/fixtures/electionDb.ts); the clock's own close is untouched.

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/electionDb').ElectionDb }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, args: Record<string, unknown>) => h.db.client.rpc(fn, args) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: () => Promise.resolve(),
        getSystemRoles: async () => ({ client: { id: 3, name: 'Client' }, member: { id: 1, name: 'Member' }, admin: { id: 5, name: 'Admin' } }),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async () => 0),
}));
vi.mock('../lib/db/permissionHolders', () => ({
    usersHoldingPermission: async () => ({ count: 50, saturated: false }),
    HolderLookupUnavailable: class extends Error {},
}));

const { advanceElection, certifyElection, voidElection, cancelElection, updateElection, createElection, VOTE_TOO_SHORT_WORDS, CLOSE_EARLIER_WORDS, POLLS_HELD_WORDS } = await import('../lib/db/government/elections');
const { ELECTION_MIN_VOTING_HOURS } = await import('../lib/governmentClock');

const ORG = 'org-1';
const ELECTION = 42;
const OFFICER = 1;
const ADMIN = 2;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const OFFICER_USER = { id: OFFICER, roleId: 4, permissions: ['gov:electoral_officer', 'gov:manage', 'gov:view', 'gov:participate'] };
const ADMIN_USER = { id: ADMIN, roleId: 5, permissions: ['gov:admin', 'gov:electoral_officer', 'gov:manage', 'gov:view'] };

const cand = (id: number, userId: number, over: Row = {}): Row => ({
    id, election_id: ELECTION, organization_id: ORG, user_id: userId, platform_statement: null, withdrawn_at: null, is_winner: false, ...over,
});

function seed(over: Row = {}) {
    h.db = makeElectionDb({
        users: [1, 2, 100, 101].map((id) => ({ id, organization_id: ORG, role_id: id === 2 ? 5 : 4, deleted_at: null })),
        government_positions: [{ id: 7, organization_id: ORG, fill_method: 'Elected', max_holders: 1, term_length_days: null, archived_at: null,
            permissions_granted: [], can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, can_vote_legislation: false, can_propose_legislation: false }],
        government_elections: [electionRow({ id: ELECTION, organization_id: ORG, status: 'Draft', ...over })],
        government_election_candidates: [cand(1, 100), cand(2, 101)],
        government_election_votes: [],
        government_election_voter_registry: [],
        government_election_count_seen: [],
        government_position_holders: [],
    });
}
const election = () => h.db.tables.government_elections[0];
const ballotFor = (candidateId: number, n: number) => {
    for (let i = 0; i < n; i++) {
        h.db.tables.government_election_votes.push({ id: `v${candidateId}-${i}`, election_id: ELECTION, organization_id: ORG, candidate_id: candidateId, rank_order: null, voter_hash: `h${candidateId}-${i}` });
        h.db.tables.government_election_voter_registry.push({ id: `r${candidateId}-${i}`, election_id: ELECTION, organization_id: ORG, user_id: 5000 + candidateId * 100 + i });
    }
};
const sawCount = (userId: number) => h.db.tables.government_election_count_seen.push({ organization_id: ORG, election_id: ELECTION, user_id: userId, seen_at: iso(Date.now()) });
const refused = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as { httpStatus?: number; clientCode?: string; message: string });

beforeEach(() => { seed(); });

describe('the snap election (the review\'s PoC) is closed', () => {
    it('an officer opens voting by hand with no schedule and cannot close the polls on one ballot', async () => {
        await advanceElection(ELECTION, ORG, OFFICER, OFFICER_USER); // Draft -> Candidacy
        await advanceElection(ELECTION, ORG, OFFICER, OFFICER_USER); // Candidacy -> Voting, now
        expect(election().status).toBe('Voting');
        ballotFor(1, 1);
        const e = await refused(advanceElection(ELECTION, ORG, OFFICER, OFFICER_USER));
        expect({ status: e?.httpStatus, code: e?.clientCode, words: e?.message }).toEqual({ status: 403, code: 'POLLS_HELD', words: POLLS_HELD_WORDS });
        expect(election().status).toBe('Voting');
        expect(election().polls_closed_at).toBeNull();
    });

    it('with no scheduled close the polls close by hand once they have been open the window', async () => {
        seed({ status: 'Voting', voting_opened_at: iso(Date.now() - ELECTION_MIN_VOTING_HOURS * HOUR - 60_000) });
        ballotFor(1, 1);
        await advanceElection(ELECTION, ORG, OFFICER, OFFICER_USER);
        expect(election().status).toBe('Counted');
    });

    it('an open time that is unknown holds the polls for everyone below gov:admin (fail closed)', async () => {
        seed({ status: 'Voting', voting_opened_at: null });
        expect((await refused(advanceElection(ELECTION, ORG, OFFICER)))?.clientCode).toBe('POLLS_HELD');
        expect(election().status).toBe('Voting');
    });
});

describe('the scheduled close binds the officer', () => {
    it('a week-long vote is not closed by hand a week early; a gov:admin may', async () => {
        seed({ status: 'Voting', voting_opened_at: iso(Date.now() - 2 * DAY), voting_end: iso(Date.now() + 5 * DAY) });
        ballotFor(1, 1);
        expect((await refused(advanceElection(ELECTION, ORG, OFFICER, OFFICER_USER)))?.clientCode).toBe('POLLS_HELD');
        expect(election().status).toBe('Voting');
        await advanceElection(ELECTION, ORG, ADMIN, ADMIN_USER);
        expect(election().status).toBe('Counted');
        expect(election().polls_closed_by).toBe(`user:${ADMIN}`);
    });

    it('once the scheduled close has passed the officer closes the polls (the clock\'s late close, by hand)', async () => {
        seed({ status: 'Voting', voting_opened_at: iso(Date.now() - 2 * DAY), voting_end: iso(Date.now() - 60_000) });
        await advanceElection(ELECTION, ORG, OFFICER, OFFICER_USER);
        expect(election().polls_closed_by).toBe(`user:${OFFICER}`);
    });

    it('the close is judged again in its own write: a close moved later in between is not overtaken', async () => {
        seed({ status: 'Voting', voting_opened_at: iso(Date.now() - 2 * DAY), voting_end: iso(Date.now() - 60_000) });
        h.db.beforeWrite = (c) => {
            if (c.table === 'government_elections' && c.patch?.status === 'Counting') election().voting_end = iso(Date.now() + DAY);
        };
        await expect(advanceElection(ELECTION, ORG, OFFICER, OFFICER_USER)).rejects.toThrow('This election has moved on.');
        expect(election().status).toBe('Voting');
    });

    it('below gov:admin the close only moves later once voting is open, and is never taken away', async () => {
        const end = Date.now() + 5 * DAY;
        seed({ status: 'Voting', voting_opened_at: iso(Date.now() - 2 * DAY), voting_end: iso(end) });
        for (const votingEnd of [iso(Date.now() + HOUR), null]) {
            const e = await refused(updateElection(ELECTION, { votingEnd } as never, ORG, OFFICER, OFFICER_USER));
            expect({ status: e?.httpStatus, code: e?.clientCode, words: e?.message }).toEqual({ status: 403, code: 'CLOSE_EARLIER', words: CLOSE_EARLIER_WORDS });
        }
        // Unhanded caller: no gov:admin seen, so the same refusal.
        expect((await refused(updateElection(ELECTION, { votingEnd: iso(Date.now() + HOUR) } as never, ORG, OFFICER)))?.clientCode).toBe('CLOSE_EARLIER');
        expect(Date.parse(election().voting_end as string)).toBe(end);
        await updateElection(ELECTION, { votingEnd: iso(end + DAY) } as never, ORG, OFFICER, OFFICER_USER);
        expect(Date.parse(election().voting_end as string)).toBe(end + DAY);
        await updateElection(ELECTION, { votingEnd: iso(Date.now() + HOUR) } as never, ORG, ADMIN, ADMIN_USER);
        expect(Date.parse(election().voting_end as string)).toBeLessThan(Date.now() + 2 * HOUR);
    });
});

describe('a schedule below gov:admin gives voting the window', () => {
    const at = (ms: number) => iso(Date.now() + ms);
    it('createElection: a one-hour vote is refused to the officer, a day is not, and gov:admin may go shorter', async () => {
        const e = await refused(createElection({ title: 'x', positionId: 7, votingStart: at(HOUR), votingEnd: at(2 * HOUR) } as never, ORG, OFFICER_USER));
        expect({ status: e?.httpStatus, code: e?.clientCode, words: e?.message }).toEqual({ status: 403, code: 'VOTE_TOO_SHORT', words: VOTE_TOO_SHORT_WORDS });
        // A close with no opening time counts from now.
        expect((await refused(createElection({ title: 'x', positionId: 7, votingEnd: at(HOUR) } as never, ORG, OFFICER_USER)))?.clientCode).toBe('VOTE_TOO_SHORT');
        expect(h.db.tables.government_elections).toHaveLength(1);
        await createElection({ title: 'x', positionId: 7, votingStart: at(HOUR), votingEnd: at(HOUR + DAY) } as never, ORG, OFFICER_USER);
        await createElection({ title: 'x', positionId: 7, votingStart: at(HOUR), votingEnd: at(2 * HOUR) } as never, ORG, ADMIN_USER);
        // No scheduled close: the hand close holds the window.
        await createElection({ title: 'x', positionId: 7 } as never, ORG, OFFICER_USER);
        expect(h.db.tables.government_elections).toHaveLength(4);
    });

    it('updateElection before the vote: a change that shortens voting below the window is refused to the officer', async () => {
        seed({ status: 'Candidacy', voting_start: at(DAY), voting_end: at(3 * DAY) });
        const e = await refused(updateElection(ELECTION, { votingEnd: at(DAY + HOUR) } as never, ORG, OFFICER, OFFICER_USER));
        expect(e?.message).toBe(VOTE_TOO_SHORT_WORDS);
        expect(e?.clientCode).toBe('VOTE_TOO_SHORT');
        expect((await refused(updateElection(ELECTION, { votingStart: at(3 * DAY - HOUR) } as never, ORG, OFFICER, OFFICER_USER)))?.clientCode).toBe('VOTE_TOO_SHORT');
        await updateElection(ELECTION, { votingEnd: at(4 * DAY) } as never, ORG, OFFICER, OFFICER_USER);
        await updateElection(ELECTION, { votingEnd: at(DAY + HOUR) } as never, ORG, ADMIN, ADMIN_USER);
        // A legacy short schedule is not re-judged by an edit that leaves the windows alone.
        await updateElection(ELECTION, { title: 'Renamed' } as never, ORG, OFFICER, OFFICER_USER);
        expect(election().title).toBe('Renamed');
    });

    it('voting is not opened by hand with less than the window left before its scheduled close', async () => {
        seed({ status: 'Candidacy', voting_end: at(2 * HOUR) });
        expect((await refused(advanceElection(ELECTION, ORG, OFFICER, OFFICER_USER)))?.clientCode).toBe('VOTE_TOO_SHORT');
        expect(election().status).toBe('Candidacy');
        await advanceElection(ELECTION, ORG, ADMIN, ADMIN_USER);
        expect(election().status).toBe('Voting');
    });
});

describe('whoever read the running count does not decide the election', () => {
    it('cannot close the polls, gov:admin included, even after the scheduled close', async () => {
        seed({ status: 'Voting', voting_opened_at: iso(Date.now() - 2 * DAY), voting_end: iso(Date.now() - 60_000) });
        sawCount(ADMIN);
        const e = await refused(advanceElection(ELECTION, ORG, ADMIN, ADMIN_USER));
        expect({ status: e?.httpStatus, code: e?.clientCode, words: e?.message })
            .toEqual({ status: 403, code: 'COUNT_SEEN', words: 'You read the running count of this election, so you cannot close its polls.' });
        expect(election().status).toBe('Voting');
        // Another officer, who did not read it, may.
        await advanceElection(ELECTION, ORG, OFFICER, OFFICER_USER);
        expect(election().polls_closed_by).toBe(`user:${OFFICER}`);
    });

    it('cannot move the close, nor cancel the vote', async () => {
        seed({ status: 'Voting', voting_opened_at: iso(Date.now() - 2 * DAY), voting_end: iso(Date.now() + 5 * DAY) });
        sawCount(OFFICER);
        expect((await refused(updateElection(ELECTION, { votingEnd: iso(Date.now() + 9 * DAY) } as never, ORG, OFFICER, OFFICER_USER)))?.clientCode).toBe('COUNT_SEEN');
        expect((await refused(cancelElection(ELECTION, OFFICER, 'because', ORG)))?.clientCode).toBe('COUNT_SEEN');
        expect(election().status).toBe('Voting');
        // The title is not the close: still editable.
        await updateElection(ELECTION, { title: 'Renamed' } as never, ORG, OFFICER, OFFICER_USER);
        expect(election().title).toBe('Renamed');
    });

    it('cannot void or certify the result; another officer can', async () => {
        seed({ status: 'Counted', count_outcome: 'elected', polls_closed_at: iso(Date.now() - HOUR), counted_at: iso(Date.now() - HOUR) });
        h.db.tables.government_election_candidates[0].is_winner = true;
        sawCount(OFFICER);
        expect((await refused(certifyElection(ELECTION, OFFICER, ORG, OFFICER_USER)))?.clientCode).toBe('COUNT_SEEN');
        expect((await refused(voidElection(ELECTION, OFFICER, 'because', ORG)))?.clientCode).toBe('COUNT_SEEN');
        expect(election().status).toBe('Counted');
        await certifyElection(ELECTION, ADMIN, ORG, ADMIN_USER);
        expect(election().status).toBe('Concluded');
        expect(h.db.tables.government_position_holders.map((x) => x.user_id)).toEqual([100]);
    });

    it('a mark that cannot be read refuses (never a guessed "not seen")', async () => {
        seed({ status: 'Voting', voting_opened_at: iso(Date.now() - 2 * DAY), voting_end: iso(Date.now() - 60_000) });
        h.db.fail = (c) => (c.table === 'government_election_count_seen' ? { code: 'XX000', message: 'down' } : null);
        await expect(advanceElection(ELECTION, ORG, OFFICER, OFFICER_USER)).rejects.toThrow('Could not check whether you read the running count.');
        expect(election().status).toBe('Voting');
    });
});
