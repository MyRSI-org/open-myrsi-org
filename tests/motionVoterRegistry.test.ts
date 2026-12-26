import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Secret motions get a voter registry, so the pseudonym is not the only guard
// =============================================================================
// Elections were immune: government_election_voter_registry UNIQUE (election_id,
// user_id) is their real double-vote guard. Secret MOTIONS had no such table —
// castMotionVote did no prior-vote lookup at all, and its only guard was UNIQUE
// (motion_id, voter_hash), which compares a STORED hash to a FRESHLY COMPUTED one.
// Rotate the key and the same member's hash changes, the index stops recognising them,
// and both ballots get counted by updateMotionVoteCounts, which recounts rows without
// deduplication.
//
// The registry makes the hash non-load-bearing for double-vote prevention.

const h = vi.hoisted(() => ({
    rows: {} as Record<string, Array<Record<string, any>>>,
    inserts: [] as Array<{ table: string; row: Record<string, any> }>,
    failInsertOn: null as string | null,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const makeBuilder = (table: string) => {
        const preds: Array<[string, unknown]> = [];
        let head = false;
        let pendingUpdate: Record<string, any> | null = null;
        const settle = () => (h.rows[table] || []).filter(r => preds.every(([c, v]) => String(r[c]) === String(v)));
        const b: any = {
            select: (_c?: unknown, o?: { head?: boolean; count?: string }) => { if (o && (o.head || o.count)) head = true; return b; },
            eq: (c: string, v: unknown) => { preds.push([c, v]); return b; },
            is: () => b, in: () => b, not: () => b, order: () => b, limit: () => b,
            update: (patch: Record<string, any>) => { pendingUpdate = patch; return b; },
            insert: async (row: Record<string, any>) => {
                h.inserts.push({ table, row });
                if (h.failInsertOn === table) return { error: { message: 'insert failed', code: 'XX000' } };
                (h.rows[table] ||= []).push({ ...row });
                return { error: null };
            },
            single: async () => ({ data: settle()[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()[0] ?? null, error: null }),
            then: (resolve: (v: unknown) => unknown) => {
                const data = settle();
                if (pendingUpdate) {
                    for (const row of data) Object.assign(row, pendingUpdate);
                    return resolve({ data: null, error: null });
                }
                return resolve(head ? { data: null, count: data.length, error: null } : { data, error: null });
            },
        };
        return b;
    };
    return {
        ...actual,
        supabase: { from: (t: string) => makeBuilder(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
        broadcastToOrg: () => {},
        hasFeature: async () => true,
        isGovernmentEnabled: async () => true,
        invalidateFeatureCache: () => {},
        invalidateGovernmentEnabledCache: () => {},
        getOrgFeatures: async () => ({}),
        safeFetch: async (q: unknown) => { const r: any = await q; return r?.data ?? []; },
    };
});

const { castMotionVote } = await import('../lib/db/government/legislation');

const ORG = 'org-1';
const MOTION = 7;
const VOTER = 42;

beforeEach(() => {
    h.inserts = [];
    h.failInsertOn = null;
    h.rows = {
        government_motions: [{ id: MOTION, organization_id: ORG, status: 'Voting', is_secret_ballot: true, restricted_to_position_ids: null }],
        government_motion_voter_registry: [],
        government_motion_votes: [],
    };
});

const registryRows = () => h.rows.government_motion_voter_registry;
const ballotRows = () => h.rows.government_motion_votes;

describe('a secret motion ballot writes a registry row', () => {
    it('records THAT the member voted, and the ballot carries no user_id', () => {
        // The privacy model is unchanged: the registry says who participated, the
        // ballot says what was chosen, and nothing joins them.
        return castMotionVote(MOTION, VOTER, 'for', ORG).then(() => {
            expect(registryRows()).toHaveLength(1);
            expect(registryRows()[0]).toMatchObject({ motion_id: MOTION, user_id: VOTER, organization_id: ORG });
            expect(ballotRows()).toHaveLength(1);
            expect(ballotRows()[0].user_id, 'a secret ballot must not carry a user id').toBeUndefined();
            expect(ballotRows()[0].voter_hash).toMatch(/^[0-9a-f]{64}$/);
        });
    });

    it('REGISTRY FIRST — the order that fails closed', async () => {
        // Ballot-then-registry fails OPEN: a failed registry insert leaves a counted
        // ballot behind and leaves "have you voted?" answering no.
        await castMotionVote(MOTION, VOTER, 'for', ORG);
        const order = h.inserts.map(i => i.table);
        expect(order.indexOf('government_motion_voter_registry'))
            .toBeLessThan(order.indexOf('government_motion_votes'));
    });

    it('a failed ballot insert still records participation — recoverable, never inflating', async () => {
        h.failInsertOn = 'government_motion_votes';
        await expect(castMotionVote(MOTION, VOTER, 'for', ORG)).rejects.toThrow(/Failed to cast motion vote/);
        expect(registryRows(), 'the member is recorded as having voted').toHaveLength(1);
        expect(ballotRows(), 'and no ballot was counted').toHaveLength(0);
    });

    it('a failed REGISTRY insert casts no ballot at all', async () => {
        h.failInsertOn = 'government_motion_voter_registry';
        await expect(castMotionVote(MOTION, VOTER, 'for', ORG)).rejects.toThrow(/Failed to record vote participation/);
        expect(ballotRows()).toHaveLength(0);
    });
});

describe('the registry is the double-vote guard, not the pseudonym', () => {
    it('refuses a second vote from the same member', async () => {
        await castMotionVote(MOTION, VOTER, 'for', ORG);
        await expect(castMotionVote(MOTION, VOTER, 'against', ORG))
            .rejects.toThrow(/already voted/);
        expect(ballotRows(), 'the second ballot must not be counted').toHaveLength(1);
    });

    it('refuses it EVEN IF the pseudonym changes — the rotation case', async () => {
        // The whole point. Before the registry, rotating SECRETS_ENCRYPTION_KEY changed
        // the member's hash, so UNIQUE (motion_id, voter_hash) no longer recognised
        // them and the second ballot was accepted and counted.
        await castMotionVote(MOTION, VOTER, 'for', ORG);
        const firstHash = ballotRows()[0].voter_hash;

        const saved = process.env.SECRETS_ENCRYPTION_KEY;
        try {
            process.env.SECRETS_ENCRYPTION_KEY = 'a-rotated-key';
            await expect(castMotionVote(MOTION, VOTER, 'against', ORG)).rejects.toThrow(/already voted/);
        } finally {
            process.env.SECRETS_ENCRYPTION_KEY = saved;
        }

        expect(ballotRows()).toHaveLength(1);
        expect(ballotRows()[0].voter_hash).toBe(firstHash);
    });

    it('still lets a DIFFERENT member vote', async () => {
        await castMotionVote(MOTION, VOTER, 'for', ORG);
        await castMotionVote(MOTION, 43, 'against', ORG);
        expect(ballotRows()).toHaveLength(2);
        expect(registryRows()).toHaveLength(2);
    });
});

describe('a NON-secret motion is untouched', () => {
    it('writes user_id on the ballot and no registry row', async () => {
        h.rows.government_motions = [{ id: MOTION, organization_id: ORG, status: 'Voting', is_secret_ballot: false, restricted_to_position_ids: null }];
        await castMotionVote(MOTION, VOTER, 'for', ORG);
        expect(registryRows(), 'an open ballot needs no registry — user_id is on the vote').toHaveLength(0);
        expect(ballotRows()[0]).toMatchObject({ user_id: VOTER });
        expect(ballotRows()[0].voter_hash).toBeUndefined();
    });
});
