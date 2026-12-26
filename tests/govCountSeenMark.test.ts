import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeElectionDb, electionRow, iso, type Row } from './fixtures/electionDb';

// =============================================================================
// Reading "If it closed now" leaves a has-seen-the-count mark, and the ballot refuses it
// =============================================================================
// An officer outside the electorate has no ballot to seal, so the projection leaves a mark instead
// (government_election_count_seen): FIRST, before the seal and before any ballot is read, in the caller's org, for every
// officer it answers (in the electorate or outside it). Mutation-proved.

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/electionDb').ElectionDb }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Record<string, unknown>) => h.db.client.rpc(fn, a) },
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
vi.mock('../lib/db/permissionHolders', () => ({ usersHoldingPermission: async () => ({ count: 6, saturated: false }) }));

const { readElectionProjection } = await import('../lib/db/government/reads/projection');
const { castElectionVote, COUNT_SEEN_WORDS } = await import('../lib/db/government/elections');

const ORG = 'org-1';
const DAY = 86_400_000;
const OUTSIDE = 202;
const VOTED = 201;
const OTHER_OFFICER = 207;
const CANDIDATE = 203;
const MEMBER = 206;
const VOTERS = [401, 402];

const member = (id: number): Row => ({ id, organization_id: ORG, name: `M${id}`, avatar_url: null, role_id: 1, deleted_at: null });
const candidate = (id: number, userId: number, electionId = 42): Row => ({ id, organization_id: ORG, election_id: electionId, user_id: userId, platform_statement: null, declared_at: iso(Date.now() - 3 * DAY), withdrawn_at: null, is_winner: false, vote_count: null, vote_percentage: null });
const OFFICER = ['gov:view', 'gov:electoral_officer'];
const ELECTOR = ['gov:view', 'gov:participate'];
const as = (id: number, perms: string[]) => ({ id, permissions: perms });
const marks = () => h.db.tables.government_election_count_seen ?? [];
const callIndex = (pred: (c: { table: string; verb: string }) => boolean) => h.db.calls.findIndex(pred);

beforeEach(async () => {
    h.db = makeElectionDb({
        users: [OUTSIDE, VOTED, OTHER_OFFICER, CANDIDATE, MEMBER, 301, 302, ...VOTERS].map(member),
        government_positions: [{ id: 7, organization_id: ORG, name: 'Chancellor', fill_method: 'Elected', max_holders: 1, archived_at: null }],
        government_elections: [
            electionRow({ status: 'Voting', election_type: 'SimpleMajority', voting_end: iso(Date.now() + DAY), eligible_voter_count: 6 }),
            electionRow({ id: 43, status: 'Voting', election_type: 'SimpleMajority', voting_end: iso(Date.now() + DAY), eligible_voter_count: 6 }),
        ],
        government_election_candidates: [candidate(1, 301), candidate(2, 302), candidate(3, CANDIDATE), candidate(11, 301, 43)],
    });
    await castElectionVote(42, VOTED, [{ candidateId: 1 }], ORG);
    await castElectionVote(42, VOTERS[0], [{ candidateId: 1 }], ORG);
    await castElectionVote(42, VOTERS[1], [{ candidateId: 2 }], ORG);
    h.db.calls.length = 0;
});

describe('the count read leaves the mark first', () => {
    it('an officer outside the electorate: the mark is written before any ballot is read, in the caller\'s org', async () => {
        const p = await readElectionProjection(ORG, as(OUTSIDE, OFFICER), 42);
        expect(p).toMatchObject({ electionId: 42, voters: 3, sealed: false });
        expect(marks()).toEqual([expect.objectContaining({ organization_id: ORG, election_id: 42, user_id: OUTSIDE })]);
        const mark = callIndex((c) => c.table === 'government_election_count_seen' && c.verb === 'insert');
        const ballots = callIndex((c) => c.table === 'government_election_votes' && c.verb === 'select');
        expect(mark).toBeGreaterThan(-1);
        expect(ballots).toBeGreaterThan(mark);
    });

    it('an officer in the electorate who voted is marked too, before their ballot is sealed', async () => {
        const p = await readElectionProjection(ORG, as(VOTED, [...OFFICER, 'gov:participate']), 42);
        expect(p?.sealed).toBe(true);
        expect(marks().map((m) => m.user_id)).toEqual([VOTED]);
        const mark = callIndex((c) => c.table === 'government_election_count_seen' && c.verb === 'insert');
        const seal = callIndex((c) => c.table === 'government_election_voter_registry' && c.verb === 'update');
        expect(mark).toBeGreaterThan(-1);
        expect(seal).toBeGreaterThan(mark);
        await expect(castElectionVote(42, VOTED, [{ candidateId: 2 }], ORG)).rejects.toThrow(COUNT_SEEN_WORDS);
    });

    it('reading it again writes no second mark (one a voter an election)', async () => {
        await readElectionProjection(ORG, as(OUTSIDE, OFFICER), 42);
        await readElectionProjection(ORG, as(OUTSIDE, OFFICER), 42);
        expect(marks()).toHaveLength(1);
    });

    it('a mark that cannot be written answers nothing: no ballot is read, no seal is written', async () => {
        h.db.fail = (c) => (c.table === 'government_election_count_seen' && c.verb === 'insert' ? { code: '57014', message: 'x' } : null);
        await expect(readElectionProjection(ORG, as(OUTSIDE, OFFICER), 42)).rejects.toThrow();
        await expect(readElectionProjection(ORG, as(VOTED, [...OFFICER, 'gov:participate']), 42)).rejects.toThrow();
        expect(h.db.calls.filter((c) => c.table === 'government_election_votes' && c.verb === 'select')).toEqual([]);
        expect(h.db.calls.filter((c) => c.table === 'government_election_voter_registry' && c.verb === 'update')).toEqual([]);
    });

    it('a reader the projection refuses (a member, a candidate officer, another org) is never marked', async () => {
        expect(await readElectionProjection(ORG, as(MEMBER, ELECTOR), 42)).toBeNull();
        expect(await readElectionProjection(ORG, as(CANDIDATE, OFFICER), 42)).toBeNull();
        expect(await readElectionProjection('org-2', as(OUTSIDE, OFFICER), 42)).toBeNull();
        expect(marks()).toEqual([]);
    });
});

describe('the ballot refuses the mark, in words', () => {
    it('the officer outside the electorate, given gov:participate later, cannot vote in that election; nothing is written', async () => {
        await readElectionProjection(ORG, as(OUTSIDE, OFFICER), 42);
        const votesBefore = (h.db.tables.government_election_votes ?? []).length;
        await expect(castElectionVote(42, OUTSIDE, [{ candidateId: 2 }], ORG)).rejects.toThrow(COUNT_SEEN_WORDS);
        expect((h.db.tables.government_election_voter_registry ?? []).some((r) => r.user_id === OUTSIDE)).toBe(false);
        expect((h.db.tables.government_election_votes ?? []).length).toBe(votesBefore);
    });

    it('the mark is this election\'s only: another election, and an officer who never read it, vote as before', async () => {
        await readElectionProjection(ORG, as(OUTSIDE, OFFICER), 42);
        await castElectionVote(43, OUTSIDE, [{ candidateId: 11 }], ORG);
        await castElectionVote(42, OTHER_OFFICER, [{ candidateId: 2 }], ORG);
        expect((h.db.tables.government_election_voter_registry ?? []).filter((r) => r.user_id === OUTSIDE || r.user_id === OTHER_OFFICER)
            .map((r) => [r.user_id, r.election_id])).toEqual([[OUTSIDE, 43], [OTHER_OFFICER, 42]]);
    });
});
