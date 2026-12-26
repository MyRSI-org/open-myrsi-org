import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeElectionDb, electionRow, iso, type Row } from './fixtures/electionDb';

// =============================================================================
// An election ballot can be changed until the polls close, through ONE statement
// =============================================================================
// castElectionVote used to refuse a second cast ("You have already voted") and wrote the registry row and the ballot
// rows in two statements. Modelled by tests/fixtures/electionDb.ts); the change REPLACES the earlier ballot, the voter
// keeps one registry row and its first voted_at, a ballot cast after the polls close is refused, and a ballot SEALED is
// never changed. Bill and motion votes stay one cast.

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/electionDb').ElectionDb }));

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
        broadcastToOrg: vi.fn(async () => undefined),
        getSystemRoles: async () => ({ client: { id: 3, name: 'Client' } }),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async () => 0),
}));

const { castElectionVote } = await import('../lib/db/government/elections');

const ORG = 'org-1';
const VOTER = 101;
const DAY = 86_400_000;
const member = (id: number): Row => ({ id, organization_id: ORG, role_id: 1, deleted_at: null });
const candidate = (id: number, userId: number, over: Row = {}): Row => ({ id, organization_id: ORG, election_id: 42, user_id: userId, withdrawn_at: null, ...over });

beforeEach(() => {
    h.db = makeElectionDb({
        users: [member(VOTER), member(102), member(103)],
        government_positions: [{ id: 7, organization_id: ORG, name: 'Chancellor', fill_method: 'Elected', max_holders: 1 }],
        government_elections: [electionRow({ status: 'Voting', election_type: 'Preferential', voting_end: iso(Date.now() + DAY) })],
        government_election_candidates: [candidate(1, 102), candidate(2, 103)],
    });
});

const ballots = () => h.db.tables.government_election_votes ?? [];
const registry = () => h.db.tables.government_election_voter_registry ?? [];

describe('changing an election ballot', () => {
    it('a second cast replaces the first: one registry row, its first voted_at, only the new choices', async () => {
        await castElectionVote(42, VOTER, [{ candidateId: 1, rankOrder: 1 }, { candidateId: 2, rankOrder: 2 }], ORG);
        const firstVotedAt = registry()[0].voted_at;
        await castElectionVote(42, VOTER, [{ candidateId: 2, rankOrder: 1 }], ORG);
        expect(registry()).toHaveLength(1);
        expect(registry()[0].voted_at).toBe(firstVotedAt);
        expect(ballots().map((b) => [b.candidate_id, b.rank_order])).toEqual([[2, 1]]);
    });

    it('another voter\'s ballot is untouched by a change', async () => {
        await castElectionVote(42, 102, [{ candidateId: 1, rankOrder: 1 }], ORG);
        await castElectionVote(42, VOTER, [{ candidateId: 2, rankOrder: 1 }], ORG);
        await castElectionVote(42, VOTER, [{ candidateId: 1, rankOrder: 1 }], ORG);
        expect(registry()).toHaveLength(2);
        expect(ballots().map((b) => b.candidate_id).sort()).toEqual([1, 1]);
        expect(new Set(ballots().map((b) => b.voter_hash)).size).toBe(2);
    });

    it('a change after the polls close is refused and the ballot stands', async () => {
        await castElectionVote(42, VOTER, [{ candidateId: 1, rankOrder: 1 }], ORG);
        h.db.tables.government_elections[0].voting_end = iso(Date.now() - 1000);
        await expect(castElectionVote(42, VOTER, [{ candidateId: 2, rankOrder: 1 }], ORG)).rejects.toThrow('Voting has closed.');
        h.db.tables.government_elections[0].status = 'Counting';
        await expect(castElectionVote(42, VOTER, [{ candidateId: 2, rankOrder: 1 }], ORG)).rejects.toThrow('Voting has closed.');
        expect(ballots().map((b) => b.candidate_id)).toEqual([1]);
    });

    it('a sealed ballot is not changed, in words, and stands', async () => {
        await castElectionVote(42, VOTER, [{ candidateId: 1, rankOrder: 1 }], ORG);
        registry()[0].sealed_at = iso(Date.now());
        await expect(castElectionVote(42, VOTER, [{ candidateId: 2, rankOrder: 1 }], ORG)).rejects.toThrow('Your ballot can no longer be changed.');
        expect(ballots().map((b) => b.candidate_id)).toEqual([1]);
    });

    it('a refused change (a withdrawn candidate) leaves the earlier ballot whole', async () => {
        await castElectionVote(42, VOTER, [{ candidateId: 1, rankOrder: 1 }], ORG);
        h.db.tables.government_election_candidates[1].withdrawn_at = iso(Date.now());
        await expect(castElectionVote(42, VOTER, [{ candidateId: 2, rankOrder: 1 }], ORG)).rejects.toThrow(/invalid candidate selection/i);
        expect(ballots().map((b) => b.candidate_id)).toEqual([1]);
    });

    it('the statement is the only write: no table insert from the server for a ballot', async () => {
        await castElectionVote(42, VOTER, [{ candidateId: 1, rankOrder: 1 }], ORG);
        expect(h.db.writes().map((c) => `${c.verb}:${c.table}`)).toEqual(['rpc:gov_cast_ballot']);
    });
});
