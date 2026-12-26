import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Election ballots — one voter, one vote per candidate
// =============================================================================
// THE BUG: castElectionVote deduplicated the submitted candidate ids for
// VALIDATION and then inserted the UNDEDUPED array, while every non-preferential
// tally counts one vote per ROW. So a ballot of [{C,1},{C,2},…,{C,N}] passed
// validation — the deduped set {C} is a real candidate of the election —
// inserted N rows, slipped past the partial unique index because each rank_order
// differed, and produced N votes against a turnout of 1. `gov:participate` is a
// seeded MEMBER default, so any member of any org running the Government module
// could decide any election.
//
// Three further defects in the same path, all confirmed by the recon:
//   * WITHDRAWN candidates were votable, tallyable, winnable and auto-appointable
//     — the candidate lookup selected `id` and never filtered withdrawn_at.
//   * The turnout QUORUM could never fire: concludeElection guards on
//     `min_voter_turnout_pct && eligible_voter_count`, and nothing anywhere wrote
//     eligible_voter_count. Operators configured a threshold that was inert.
//   * Ballots were written BEFORE the participation registry. A failed registry
//     insert left counted ballots AND left "have you voted?" answering no, so the
//     voter could cast again — the ordering failed open.
//
// Hosted had ZERO tests over this module before this file.

const h = vi.hoisted(() => ({
    election: { status: 'Voting', election_type: 'SimpleMajority' } as any,
    candidates: [] as any[],
    registryCount: 0,
    inserts: {} as Record<string, any[]>,
    updates: [] as any[],
    candidateFilters: [] as Array<[string, any]>,
    orderOfWrites: [] as string[],
    failVoteInsert: false,
    rpcCalls: [] as Array<{ fn: string; args: any }>,
    failRpc: null as null | { code: string; message: string },
}));

vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const filters: Array<[string, any]> = [];
        const isNullCols: string[] = [];
        const builder: any = {
            select: () => builder,
            eq: (c: string, v: any) => { filters.push([c, v]); return builder; },
            in: (c: string, v: any[]) => { filters.push([c, v]); return builder; },
            is: (c: string, _v: any) => { isNullCols.push(c); return builder; },
            order: () => builder,
            limit: () => builder,
            update: (row: any) => { h.updates.push({ table, row }); return builder; },
            insert: (rows: any) => {
                h.orderOfWrites.push(table);
                if (table === 'government_election_votes' && h.failVoteInsert) {
                    return Promise.resolve({ data: null, error: { message: 'boom' } });
                }
                h.inserts[table] = (h.inserts[table] || []).concat(Array.isArray(rows) ? rows : [rows]);
                return Promise.resolve({ data: null, error: null });
            },
            single: () => Promise.resolve({ data: table === 'government_elections' ? h.election : null, error: null }),
            maybeSingle: () => Promise.resolve({ data: null, error: null }),
            then: (onF: any, onR: any) => {
                if (table === 'government_election_candidates') {
                    h.candidateFilters = filters;
                    // Model the .is('withdrawn_at', null) filter the fix adds.
                    const rows = isNullCols.includes('withdrawn_at')
                        ? h.candidates.filter(c => !c.withdrawn_at)
                        : h.candidates;
                    return Promise.resolve({ data: rows.map(c => ({ id: c.id })), error: null }).then(onF, onR);
                }
                if (table === 'government_election_voter_registry') {
                    return Promise.resolve({ data: null, count: h.registryCount, error: null }).then(onF, onR);
                }
                return Promise.resolve({ data: [], count: 0, error: null }).then(onF, onR);
            },
        };
        return builder;
    };
    return {
        supabase: {
            from: (t: string) => makeBuilder(t),
            // Migration 022's gov_cast_ballot — the registry row and the ballot rows in ONE statement.
            rpc: (fn: string, args: any) => {
                h.rpcCalls.push({ fn, args });
                h.orderOfWrites.push(fn);
                if (h.failRpc) return Promise.resolve({ data: null, error: h.failRpc });
                h.inserts['government_election_voter_registry'] = [{ election_id: args.p_election, user_id: args.p_user }];
                h.inserts['government_election_votes'] = args.p_choices.map((c: any) => ({ candidate_id: c.candidate_id, rank_order: c.rank_order, voter_hash: args.p_voter_hash }));
                return Promise.resolve({ data: 'cast', error: null });
            },
        },
        handleSupabaseError: ({ error, message }: any) => { if (error) throw new Error(message); },
        safeFetch: async (_q: any, fb: any) => fb,
        broadcastToOrg: () => {},
        getSystemRoles: async () => ({}),
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
    };
});

const { castElectionVote } = await import('../lib/db/government/elections');

const ORG = 'org-1';
const VOTER = 5;
const ELECTION = 1;

beforeEach(() => {
    h.election = { status: 'Voting', election_type: 'SimpleMajority' };
    h.candidates = [{ id: 10 }, { id: 11 }, { id: 12 }];
    h.registryCount = 0;
    h.inserts = {};
    h.updates = [];
    h.candidateFilters = [];
    h.orderOfWrites = [];
    h.failVoteInsert = false;
    h.rpcCalls = [];
    h.failRpc = null;
});

const votes = () => h.inserts['government_election_votes'] || [];

describe('ballot stuffing', () => {
    it('REJECTS the same candidate named twice, even with distinct ranks', async () => {
        // The exact attack: distinct rank_order values slipped past the partial index.
        h.election.election_type = 'Preferential';
        const ballot = Array.from({ length: 50 }, (_, i) => ({ candidateId: 10, rankOrder: i + 1 }));
        await expect(castElectionVote(ELECTION, VOTER, ballot, ORG))
            .rejects.toThrow(/each candidate only once/i);
        expect(votes()).toEqual([]);
    });

    it('REJECTS a repeated rank on a preferential ballot', async () => {
        h.election.election_type = 'Preferential';
        await expect(castElectionVote(ELECTION, VOTER, [
            { candidateId: 10, rankOrder: 1 },
            { candidateId: 11, rankOrder: 1 },
        ], ORG)).rejects.toThrow(/each rank only once/i);
    });

    it('bounds the ballot size', async () => {
        h.election.election_type = 'Preferential';
        const huge = Array.from({ length: 101 }, (_, i) => ({ candidateId: i, rankOrder: i + 1 }));
        await expect(castElectionVote(ELECTION, VOTER, huge, ORG)).rejects.toThrow(/at most 100/i);
    });

    it('rejects a non-array and an empty ballot instead of throwing a TypeError', async () => {
        await expect(castElectionVote(ELECTION, VOTER, 'nope' as any, ORG)).rejects.toThrow(/at least one selection/i);
        await expect(castElectionVote(ELECTION, VOTER, [], ORG)).rejects.toThrow(/at least one selection/i);
    });
});

describe('selection count is scoped to the election type', () => {
    it('SimpleMajority accepts one candidate and rejects two', async () => {
        await castElectionVote(ELECTION, VOTER, [{ candidateId: 10 }], ORG);
        expect(votes()).toHaveLength(1);

        h.inserts = {};
        await expect(castElectionVote(ELECTION, VOTER, [{ candidateId: 10 }, { candidateId: 11 }], ORG))
            .rejects.toThrow(/one candidate per ballot/i);
    });

    it('Plurality is single-selection too', async () => {
        h.election.election_type = 'Plurality';
        await expect(castElectionVote(ELECTION, VOTER, [{ candidateId: 10 }, { candidateId: 11 }], ORG))
            .rejects.toThrow(/one candidate per ballot/i);
    });

    it('APPROVAL accepts several distinct candidates — the case the dropped index blocked', async () => {
        h.election.election_type = 'Approval';
        await castElectionVote(ELECTION, VOTER, [{ candidateId: 10 }, { candidateId: 11 }], ORG);
        expect(votes().map((v: any) => v.candidate_id)).toEqual([10, 11]);
    });

    it('Preferential accepts a ranked slate', async () => {
        h.election.election_type = 'Preferential';
        await castElectionVote(ELECTION, VOTER, [
            { candidateId: 10, rankOrder: 1 },
            { candidateId: 11, rankOrder: 2 },
        ], ORG);
        expect(votes()).toHaveLength(2);
    });
});

describe('withdrawn candidates', () => {
    it('REJECTS a vote for a withdrawn candidate', async () => {
        h.candidates = [{ id: 10, withdrawn_at: '2026-01-01' }, { id: 11 }];
        await expect(castElectionVote(ELECTION, VOTER, [{ candidateId: 10 }], ORG))
            .rejects.toThrow(/invalid candidate selection/i);
        expect(votes()).toEqual([]);
    });

    it('the candidate lookup is org-scoped as well as election-scoped', async () => {
        await castElectionVote(ELECTION, VOTER, [{ candidateId: 10 }], ORG);
        expect(h.candidateFilters).toContainEqual(['election_id', ELECTION]);
        expect(h.candidateFilters).toContainEqual(['organization_id', ORG]);
    });
});

// Both land or neither does, and a change replaces the earlier ballot in place.
describe('the ballot is one statement', () => {
    it('casts through gov_cast_ballot alone, with the pseudonym and the choices, never a table write', async () => {
        await castElectionVote(ELECTION, VOTER, [{ candidateId: 10 }], ORG);
        expect(h.orderOfWrites).toEqual(['gov_cast_ballot']);
        expect(h.rpcCalls).toHaveLength(1);
        const args = h.rpcCalls[0].args;
        expect(args.p_org).toBe(ORG);
        expect(args.p_election).toBe(ELECTION);
        expect(args.p_user).toBe(VOTER);
        expect(typeof args.p_voter_hash).toBe('string');
        expect(args.p_voter_hash).toMatch(/^[0-9a-f]{64}$/);
        expect(args.p_choices).toEqual([{ candidate_id: 10, rank_order: null }]);
    });

    it('a refused cast writes nothing and says why', async () => {
        h.failRpc = { code: 'P0001', message: 'bad_ballot' };
        await expect(castElectionVote(ELECTION, VOTER, [{ candidateId: 10 }], ORG)).rejects.toThrow(/invalid candidate selection/i);
        expect(h.inserts['government_election_voter_registry']).toBeUndefined();
        expect(votes()).toEqual([]);
    });
});
