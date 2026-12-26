import { describe, it, expect, vi } from 'vitest';
import { makeElectionDb, electionRow, type Row } from './fixtures/electionDb';

// =============================================================================
// Withdrawn candidates are void at COUNT time, not only at cast time
// =============================================================================
// tests/electionBallotIntegrity.test.ts closed the cast-time half: castElectionVote refuses a
// ballot FOR a withdrawn candidate. That left the other half open. A candidate may withdraw
// AFTER voting opens (standing down stays available until the polls close), so the ballots
// already cast stand — and every step downstream used to treat them as live: the tally counted
// them, the is_winner loop stamped the withdrawn candidate as the winner, and the seat went to
// them. gov:withdraw_candidacy carries the same participate-tier permission as declaring, so
// declare, gather votes, withdraw, get seated anyway was reachable by any member.
//
// The fix voids the VOTES, not merely the seat: voiding lets the runner-up win, which is the
// right answer; refusing only the seat leaves is_winner on a withdrawn candidate and the seat
// empty. The count marks winners, certification seats them, re-reading the winners with
// `withdrawn_at IS NULL`; and a withdrawal after the polls close is refused outright, so the
// field the count used cannot change under it.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/electionDb').ElectionDb,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => h.db.client.from(t),
            rpc: (fn: string, args: Record<string, unknown>) => h.db.client.rpc(fn, args),
        },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: () => Promise.resolve(),
        // A placed Client role nobody here holds: an unplaced one refuses every appointment and certification (fail closed).
        getSystemRoles: async () => ({ client: { id: 999_999, name: 'Client' } }),
    };
});

vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async () => 0),
}));

const { countElection } = await import('../lib/db/government/electionClock');
const { certifyElection, withdrawCandidacy } = await import('../lib/db/government/elections');

const ORG = 'org-1';
const ELECTION = 42;
const POSITION = 7;
const OFFICER = 1;
const CLAIM = '2026-09-23T12:00:00.000Z';

/** Candidate `id` belonging to this election, withdrawn or not. */
const cand = (id: number, userId: number, withdrawn = false): Row => ({
    id, user_id: userId, election_id: ELECTION, organization_id: ORG, platform_statement: null,
    withdrawn_at: withdrawn ? '2026-03-01T00:00:00Z' : null, is_winner: false, vote_count: null, vote_percentage: null,
});
const vote = (candidateId: number, voterHash: string, rank: number | null = null): Row => ({
    id: `${voterHash}-${candidateId}`, election_id: ELECTION, organization_id: ORG, candidate_id: candidateId, rank_order: rank, voter_hash: voterHash,
});

function seed(candidates: Row[], votes: Row[], type = 'SimpleMajority') {
    const voters = [...new Set(votes.map((v) => String(v.voter_hash)))];
    h.db = makeElectionDb({
        users: [{ id: OFFICER, organization_id: ORG, deleted_at: null }, ...candidates.map((c) => ({ id: c.user_id, organization_id: ORG, deleted_at: null }))],
        government_positions: [{ id: POSITION, organization_id: ORG, fill_method: 'Elected', max_holders: 1, term_length_days: null, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false }],
        government_elections: [electionRow({ id: ELECTION, organization_id: ORG, position_id: POSITION, status: 'Counting', election_type: type, counting_started_at: CLAIM, polls_closed_at: CLAIM })],
        government_election_candidates: candidates,
        government_election_votes: votes,
        government_election_voter_registry: voters.map((hash, i) => ({ id: i + 1, organization_id: ORG, election_id: ELECTION, user_id: 7000 + i })),
        government_position_holders: [],
    });
}

const count = () => countElection({ organizationId: ORG, nowIso: CLAIM, actor: 'system:government_windows', mode: 'clock' }, ELECTION, CLAIM);
const row = (id: number) => h.db.tables.government_election_candidates.find((c) => c.id === id);
const winners = () => h.db.tables.government_election_candidates.filter((c) => c.is_winner).map((c) => c.id);
const seated = () => h.db.tables.government_position_holders.filter((x) => x.ended_at == null).map((x) => x.user_id);

describe('a candidate who withdraws after voting opens cannot win', () => {
    it('the runner-up wins, and certification seats them — never the withdrawn leader', async () => {
        // 3 votes for the withdrawn candidate, 2 for the survivor.
        seed([cand(1, 101, true), cand(2, 202)], [vote(1, 'a'), vote(1, 'b'), vote(1, 'c'), vote(2, 'd'), vote(2, 'e')]);

        const res = await count();

        expect(res?.status).toBe('Counted');
        expect(winners()).toEqual([2]);
        expect(seated(), 'the count seated somebody').toEqual([]);
        await certifyElection(ELECTION, OFFICER, ORG);
        expect(seated()).toEqual([202]);
    });

    it('the withdrawn candidate is not even present in the results', async () => {
        // The working drives the public results view and the runoff seeding, so a withdrawn
        // candidate lingering there with a vote count is its own wrong answer.
        seed([cand(1, 101, true), cand(2, 202)], [vote(1, 'a'), vote(1, 'b'), vote(2, 'c')]);
        await count();
        expect(row(1)?.vote_count).toBeNull();
        expect(row(2)?.vote_count).toBe(1);
        expect(winners()).not.toContain(1);
    });

    it('percentages are of VALID votes — the standard treatment of a void ballot', async () => {
        seed([cand(1, 101, true), cand(2, 202), cand(3, 303)], [vote(1, 'a'), vote(1, 'b'), vote(2, 'c'), vote(2, 'd'), vote(2, 'e'), vote(3, 'f')]);
        await count();
        // 3 of the 4 surviving votes, not 3 of 6.
        expect(row(2)?.vote_percentage).toBe(75);
    });

    it('leaves a normal election untouched', async () => {
        // The no-op direction. A fix that quietly drops live candidates would pass every
        // assertion above and lose real elections.
        seed([cand(1, 101), cand(2, 202)], [vote(1, 'a'), vote(1, 'b'), vote(2, 'c')]);
        await count();
        expect([row(1)?.vote_count, row(2)?.vote_count]).toEqual([2, 1]);
        expect(winners()).toEqual([1]);
    });

    it('an election every candidate abandoned is void and seats nobody', async () => {
        seed([cand(1, 101, true), cand(2, 202, true)], [vote(1, 'a'), vote(2, 'b')]);
        const res = await count();
        expect(res?.status).toBe('Void');
        expect(winners()).toEqual([]);
        expect(seated()).toEqual([]);
    });
});

describe('preferential ballots redistribute rather than being discarded', () => {
    it('a first preference for a withdrawn candidate flows to the next surviving one', async () => {
        // IRV already has the mechanism; so the voter still gets a say.
        seed([cand(1, 101, true), cand(2, 202), cand(3, 303)], [
            // Three voters lead with the withdrawn candidate 1, then split 2/2/3.
            vote(1, 'v1', 1), vote(2, 'v1', 2),
            vote(1, 'v2', 1), vote(2, 'v2', 2),
            vote(1, 'v3', 1), vote(3, 'v3', 2),
            // Two voters back 3 outright.
            vote(3, 'v4', 1),
            vote(3, 'v5', 1),
        ], 'Preferential');

        await count();

        // Without redistribution candidate 1 leads 3-2 and wins. With it, the two transfers
        // put 3 on 4 against 2's 1.
        expect(winners()).toEqual([3]);
        expect(row(1)?.vote_count).toBeNull();
    });

    it('a preferential race with no withdrawals is unchanged', async () => {
        seed([cand(1, 101), cand(2, 202)], [vote(1, 'v1', 1), vote(1, 'v2', 1), vote(2, 'v3', 1)], 'Preferential');
        await count();
        expect(winners()).toEqual([1]);
    });
});

describe('the reads that carry the fix are scoped', () => {
    it('the candidate read (which carries the withdrawals) is org-scoped AND election-scoped', async () => {
        // The service-role client bypasses RLS and election_id is an enumerable integer.
        seed([cand(1, 101, true), cand(2, 202)], [vote(2, 'a')]);
        await count();
        const reads = h.db.calls.filter((c) => c.table === 'government_election_candidates' && c.verb === 'select');
        expect(reads.length).toBeGreaterThan(0);
        for (const r of reads) {
            expect(r.preds).toContainEqual({ op: 'eq', col: 'election_id', val: ELECTION });
            expect(r.preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
        }
    });

    it('a candidate from another org is never counted', async () => {
        seed([cand(1, 101), cand(2, 202)], [vote(1, 'a'), vote(2, 'b'), vote(2, 'c')]);
        h.db.tables.government_election_candidates.push({ ...cand(9, 909), organization_id: 'org-2' });
        h.db.tables.government_election_votes.push({ ...vote(9, 'x'), organization_id: 'org-2' });
        await count();
        expect(winners()).toEqual([2]);
    });
});

describe('the field is fixed once the polls close', () => {
    it('a withdrawal after the polls close is refused', async () => {
        seed([cand(1, 101), cand(2, 202)], [vote(1, 'a')]);
        await expect(withdrawCandidacy(ELECTION, 101, ORG)).rejects.toThrow('The polls have closed. You can no longer withdraw.');
        expect(row(1)?.withdrawn_at).toBeNull();
    });

    it('certification re-reads the winners: a winner row marked withdrawn is not seated', async () => {
        // The second line of defence, for a row changed by anything other than the refused
        // path. The result is voided, never certified around the missing winner.
        seed([cand(1, 101), cand(2, 202)], [vote(1, 'a'), vote(1, 'b')]);
        await count();
        const winner = row(1);
        if (winner) winner.withdrawn_at = '2026-09-23T12:30:00Z';
        await expect(certifyElection(ELECTION, OFFICER, ORG)).rejects.toThrow('A winner can no longer hold this office. Void it with a reason.');
        expect(seated()).toEqual([]);
    });
});
