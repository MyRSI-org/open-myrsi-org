import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeElectionDb, electionRow, iso, type Row } from './fixtures/electionDb';

// =============================================================================
// "If it closed now" is one reader's, and SEEN SEALS
// =============================================================================
// The projection answers only an electoral officer who is not a candidate (standing or withdrawn), while the polls are
// open, and who is outside the electorate or has already voted. Everyone else (a member, a candidate officer, an officer
// in the electorate who has not voted, any election missing, foreign or not in Voting) gets the SAME null, which the
// subset answers as ONE 404. An officer who voted has their ballot sealed BEFORE the count is read. The numbers are the
// count's own (electionClock.ts decideCount over the same exact reads): the projection and the count agree on the same
// ballots.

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
const { readElectionRecord } = await import('../lib/db/government/reads/records');
const { castElectionVote, COUNT_SEEN_WORDS } = await import('../lib/db/government/elections');
const { countElection } = await import('../lib/db/government/electionClock');

const ORG = 'org-1';
const DAY = 86_400_000;
const OFFICER_VOTED = 201;
const OFFICER_OUTSIDE = 202;
const OFFICER_CANDIDATE = 203;
const OFFICER_WITHDRAWN = 204;
const OFFICER_NOT_VOTED = 205;
const MEMBER = 206;
const VOTERS = [401, 402, 403];

const member = (id: number): Row => ({ id, organization_id: ORG, name: `M${id}`, avatar_url: null, role_id: 1, deleted_at: null });
const candidate = (id: number, userId: number, over: Row = {}): Row => ({ id, organization_id: ORG, election_id: 42, user_id: userId, platform_statement: null, declared_at: iso(Date.now() - 3 * DAY), withdrawn_at: null, is_winner: false, vote_count: null, vote_percentage: null, ...over });

const OFFICER = ['gov:view', 'gov:electoral_officer'];
const ELECTOR = ['gov:view', 'gov:participate'];
const as = (id: number, perms: string[]) => ({ id, permissions: perms });

beforeEach(async () => {
    h.db = makeElectionDb({
        users: [OFFICER_VOTED, OFFICER_OUTSIDE, OFFICER_CANDIDATE, OFFICER_WITHDRAWN, OFFICER_NOT_VOTED, MEMBER, 301, 302, ...VOTERS].map(member),
        government_positions: [{ id: 7, organization_id: ORG, name: 'Chancellor', fill_method: 'Elected', max_holders: 1, archived_at: null }],
        government_elections: [
            electionRow({ status: 'Voting', election_type: 'SimpleMajority', voting_end: iso(Date.now() + DAY), eligible_voter_count: 6, min_voter_turnout_pct: 50 }),
            electionRow({ id: 77, organization_id: 'org-2', status: 'Voting', voting_end: iso(Date.now() + DAY) }),
        ],
        government_election_candidates: [
            candidate(1, 301), candidate(2, 302), candidate(3, OFFICER_CANDIDATE), candidate(4, OFFICER_WITHDRAWN, { withdrawn_at: iso(Date.now() - DAY) }),
        ],
    });
    await castElectionVote(42, OFFICER_VOTED, [{ candidateId: 1 }], ORG);
    await castElectionVote(42, VOTERS[0], [{ candidateId: 1 }], ORG);
    await castElectionVote(42, VOTERS[1], [{ candidateId: 2 }], ORG);
});

const registry = () => h.db.tables.government_election_voter_registry ?? [];
const rowOf = (userId: number) => registry().find((r) => r.user_id === userId);

describe('who may read it', () => {
    it('ONE null for everyone else: a member, an officer who stands (or stood), an officer in the electorate who has not voted', async () => {
        expect(await readElectionProjection(ORG, as(MEMBER, ELECTOR), 42)).toBeNull();
        // A member who has voted, or who is outside the electorate, is still not an officer.
        expect(await readElectionProjection(ORG, as(VOTERS[0], ELECTOR), 42)).toBeNull();
        expect(await readElectionProjection(ORG, as(MEMBER, ['gov:view']), 42)).toBeNull();
        expect(await readElectionProjection(ORG, as(OFFICER_CANDIDATE, OFFICER), 42)).toBeNull();
        expect(await readElectionProjection(ORG, as(OFFICER_WITHDRAWN, OFFICER), 42)).toBeNull();
        expect(await readElectionProjection(ORG, as(OFFICER_NOT_VOTED, [...OFFICER, 'gov:participate']), 42)).toBeNull();
        // Nothing was sealed by a refusal.
        expect(registry().every((r) => r.sealed_at == null)).toBe(true);
    });

    it('ONE null for an election that is missing, another org\'s, or not in Voting', async () => {
        expect(await readElectionProjection(ORG, as(OFFICER_OUTSIDE, OFFICER), 4242)).toBeNull();
        expect(await readElectionProjection(ORG, as(OFFICER_OUTSIDE, OFFICER), 77)).toBeNull();
        h.db.tables.government_elections[0].status = 'Counting';
        expect(await readElectionProjection(ORG, as(OFFICER_OUTSIDE, OFFICER), 42)).toBeNull();
    });

    it('an officer outside the electorate reads it, and has no ballot to seal (none is made)', async () => {
        const p = await readElectionProjection(ORG, as(OFFICER_OUTSIDE, OFFICER), 42);
        expect(p).toMatchObject({ electionId: 42, voters: 3, electorate: 6, decision: 'Counted', outcome: 'elected', winners: [1], sealed: false });
        expect(p?.results).toEqual([{ candidateId: 1, votes: 2, percent: 66.67 }, { candidateId: 2, votes: 1, percent: 33.33 }]);
        expect(rowOf(OFFICER_OUTSIDE)).toBeUndefined();
    });

    it('the election record says who may read it (the same rule), without reading or sealing anything', async () => {
        expect((await readElectionRecord(ORG, as(OFFICER_VOTED, [...OFFICER, 'gov:participate']), 42))?.me).toEqual({ hasVoted: true, sealed: false, mayProject: true });
        expect((await readElectionRecord(ORG, as(OFFICER_NOT_VOTED, [...OFFICER, 'gov:participate']), 42))?.me.mayProject).toBe(false);
        expect((await readElectionRecord(ORG, as(OFFICER_CANDIDATE, OFFICER), 42))?.me.mayProject).toBe(false);
        expect((await readElectionRecord(ORG, as(OFFICER_OUTSIDE, OFFICER), 42))?.me.mayProject).toBe(true);
        expect(rowOf(OFFICER_VOTED)?.sealed_at).toBeNull();
    });
});

describe('seen seals', () => {
    it('an officer who voted reads it once and their ballot is sealed: a change is then refused, in words', async () => {
        const p = await readElectionProjection(ORG, as(OFFICER_VOTED, [...OFFICER, 'gov:participate']), 42);
        expect(p?.sealed).toBe(true);
        const stamp = rowOf(OFFICER_VOTED)?.sealed_at;
        expect(typeof stamp).toBe('string');
        // 039: the read's has-seen-the-count mark refuses first (tests/govCountSeenMark); without it, the seal does.
        await expect(castElectionVote(42, OFFICER_VOTED, [{ candidateId: 2 }], ORG)).rejects.toThrow(COUNT_SEEN_WORDS);
        h.db.tables.government_election_count_seen = [];
        await expect(castElectionVote(42, OFFICER_VOTED, [{ candidateId: 2 }], ORG)).rejects.toThrow('Your ballot can no longer be changed.');
        // Another voter's change is untouched by the seal.
        await castElectionVote(42, VOTERS[1], [{ candidateId: 1 }], ORG);
        // Idempotent: a second read keeps the first stamp.
        await new Promise((r) => setTimeout(r, 5));
        await readElectionProjection(ORG, as(OFFICER_VOTED, [...OFFICER, 'gov:participate']), 42);
        expect(rowOf(OFFICER_VOTED)?.sealed_at).toBe(stamp);
        expect((await readElectionRecord(ORG, as(OFFICER_VOTED, OFFICER), 42))?.me.sealed).toBe(true);
    });

    it('an officer in the electorate who has not voted is refused; once they vote, reading seals them', async () => {
        const perms = [...OFFICER, 'gov:participate'];
        expect(await readElectionProjection(ORG, as(OFFICER_NOT_VOTED, perms), 42)).toBeNull();
        await castElectionVote(42, OFFICER_NOT_VOTED, [{ candidateId: 2 }], ORG);
        expect((await readElectionProjection(ORG, as(OFFICER_NOT_VOTED, perms), 42))?.sealed).toBe(true);
        await expect(castElectionVote(42, OFFICER_NOT_VOTED, [{ candidateId: 1 }], ORG)).rejects.toThrow(COUNT_SEEN_WORDS);
        h.db.tables.government_election_count_seen = [];
        await expect(castElectionVote(42, OFFICER_NOT_VOTED, [{ candidateId: 1 }], ORG)).rejects.toThrow('Your ballot can no longer be changed.');
    });

    it('a seal that cannot be written answers nothing (the count is never shown unsealed)', async () => {
        h.db.fail = (c) => (c.verb === 'update' && c.table === 'government_election_voter_registry' ? { code: '57014', message: 'x' } : null);
        await expect(readElectionProjection(ORG, as(OFFICER_VOTED, [...OFFICER, 'gov:participate']), 42)).rejects.toThrow();
        // The ballots were never read for it.
        expect(h.db.calls.filter((c) => c.table === 'government_election_votes' && c.verb === 'select')).toEqual([]);
    });

    it('the seal is the caller\'s own row in the caller\'s org, nobody else\'s', async () => {
        await readElectionProjection(ORG, as(OFFICER_VOTED, [...OFFICER, 'gov:participate']), 42);
        const seal = h.db.writes('government_election_voter_registry').find((c) => c.verb === 'update');
        expect(seal?.preds).toEqual(expect.arrayContaining([
            { op: 'eq', col: 'organization_id', val: ORG },
            { op: 'eq', col: 'election_id', val: 42 },
            { op: 'eq', col: 'user_id', val: OFFICER_VOTED },
        ]));
        expect(registry().filter((r) => r.sealed_at != null).map((r) => r.user_id)).toEqual([OFFICER_VOTED]);
    });
});

describe('the count\'s own numbers', () => {
    it('the projection agrees with the count on the same ballots', async () => {
        const p = await readElectionProjection(ORG, as(OFFICER_OUTSIDE, OFFICER), 42);
        const claim = new Date().toISOString();
        Object.assign(h.db.tables.government_elections[0], { status: 'Counting', counting_started_at: claim, polls_closed_at: claim });
        const counted = await countElection({ organizationId: ORG, nowIso: claim, actor: 'user:202', mode: 'manual' }, 42, claim);
        expect(counted?.status).toBe(p?.decision);
        const stored = (h.db.tables.government_election_candidates ?? [])
            .filter((c) => c.vote_count != null).map((c) => ({ candidateId: c.id, votes: c.vote_count }));
        expect(p?.results.map((r) => ({ candidateId: r.candidateId, votes: r.votes }))).toEqual(stored);
    });

    it('below the quorum it says the count would void, as the count would', async () => {
        h.db.tables.government_elections[0].eligible_voter_count = 10;
        const p = await readElectionProjection(ORG, as(OFFICER_OUTSIDE, OFFICER), 42);
        expect(p).toMatchObject({ decision: 'Void', outcome: 'no_quorum' });
    });

    it('never a pseudonym or a ballot row: totals only', async () => {
        const p = await readElectionProjection(ORG, as(OFFICER_OUTSIDE, OFFICER), 42);
        const text = JSON.stringify(p);
        expect(text).not.toMatch(/voter_hash|voterHash|rank_order|"v\d+"/);
        for (const b of h.db.tables.government_election_votes ?? []) expect(text).not.toContain(String(b.voter_hash));
    });
});
