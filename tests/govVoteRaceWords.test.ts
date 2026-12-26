// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
//   - the money look's LOW 2: a vote sent many times at once counts once, and every other answer is "already voted" (409),
//     never a 500: the secret motion's registry key, its ballot key and the roll-call key (motion_id, user_id) each answer so;
//   - The secret writer sends no time of its own (063's trigger writes the motion's created_at on the registry row and
//     the ballot); a roll-call vote still sends the instant its close check read.
// The bill vote's key is held in tests/govSeatAuthority.test.ts. The database half is proven in a separate proof: 063-proof.
// =============================================================================

const h = vi.hoisted(() => ({
    rows: {} as Record<string, Array<Record<string, unknown>>>,
    inserts: [] as Array<{ table: string; row: Record<string, unknown> }>,
    clashOn: null as string | null,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const makeBuilder = (table: string) => {
        const preds: Array<[string, unknown]> = [];
        let head = false;
        let pendingUpdate: Record<string, unknown> | null = null;
        const settle = () => (h.rows[table] || []).filter((r) => preds.every(([c, v]) => String(r[c]) === String(v)));
        const b: Record<string, unknown> = {
            select: (_c?: unknown, o?: { head?: boolean; count?: string }) => { if (o && (o.head || o.count)) head = true; return b; },
            eq: (c: string, v: unknown) => { preds.push([c, v]); return b; },
            is: () => b, in: () => b, not: () => b, order: () => b, limit: () => b, lte: () => b, or: () => b,
            update: (patch: Record<string, unknown>) => { pendingUpdate = patch; return b; },
            insert: async (row: Record<string, unknown>) => {
                h.inserts.push({ table, row });
                // The one-vote key: a second row for the same voter on the same motion (or the table named) meets 23505.
                const key = table === 'government_motion_voter_registry' ? 'user_id' : row.voter_hash ? 'voter_hash' : 'user_id';
                const dup = (h.rows[table] || []).some((r) => r.motion_id === row.motion_id && r[key] === row[key]);
                if (h.clashOn === table || dup) return { error: { message: 'duplicate key value violates unique constraint', code: '23505' } };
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
        safeFetch: async (q: unknown) => { const r = await (q as Promise<{ data?: unknown }>); return r?.data ?? []; },
    };
});

const { castMotionVote, ALREADY_VOTED_WORDS } = await import('../lib/db/government/legislation');
const { RenderableDenial } = await import('../lib/errors');

const ORG = 'org-1';
const MOTION = 7;
const VOTER = 42;

const motion = (secret: boolean) => ({ id: MOTION, organization_id: ORG, status: 'Voting', is_secret_ballot: secret, restricted_to_position_ids: null, closes_at: null });

beforeEach(() => {
    h.inserts = [];
    h.clashOn = null;
    h.rows = { government_motions: [motion(true)], government_motion_voter_registry: [], government_motion_votes: [] };
});

const caught = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);
const expectAlreadyVoted = (e: unknown) => {
    expect(e).toBeInstanceOf(RenderableDenial);
    expect((e as InstanceType<typeof RenderableDenial>).message).toBe(ALREADY_VOTED_WORDS.motion);
    expect((e as InstanceType<typeof RenderableDenial>).httpStatus).toBe(409);
};

describe('LOW 2: a vote sent many times at once', () => {
    it.each([[true], [false]])('counts once; every other answer is "already voted" (secret %s)', async (secret) => {
        h.rows.government_motions = [motion(secret)];
        const answers = await Promise.all(Array.from({ length: 6 }, () => caught(castMotionVote(MOTION, VOTER, 'for', ORG))));
        expect(answers.filter((a) => a === null)).toHaveLength(1);
        for (const e of answers.filter((a) => a !== null)) expectAlreadyVoted(e);
        expect(h.rows.government_motion_votes).toHaveLength(1);
    });

    it('a secret registry row that meets its key answers "already voted" and casts no ballot', async () => {
        h.clashOn = 'government_motion_voter_registry';
        expectAlreadyVoted(await caught(castMotionVote(MOTION, VOTER, 'for', ORG)));
        expect(h.rows.government_motion_votes).toHaveLength(0);
    });

    it('a secret ballot that meets its key answers "already voted"', async () => {
        h.clashOn = 'government_motion_votes';
        expectAlreadyVoted(await caught(castMotionVote(MOTION, VOTER, 'for', ORG)));
    });

    it('a roll-call vote that meets its key answers "already voted"', async () => {
        h.rows.government_motions = [motion(false)];
        h.clashOn = 'government_motion_votes';
        expectAlreadyVoted(await caught(castMotionVote(MOTION, VOTER, 'for', ORG)));
    });

    it('any other failure is still a failure, not "already voted"', async () => {
        const e = await caught(castMotionVote(MOTION, 0 as never, 'for', 'org-missing'));
        expect((e as Error).message).not.toBe(ALREADY_VOTED_WORDS.motion);
    });
});

describe('The secret writer sends no time of its own', () => {
    it('neither the registry row nor the ballot carries a cast time from the server', async () => {
        await castMotionVote(MOTION, VOTER, 'for', ORG);
        const reg = h.inserts.find((i) => i.table === 'government_motion_voter_registry')!.row;
        const ballot = h.inserts.find((i) => i.table === 'government_motion_votes')!.row;
        expect(reg).not.toHaveProperty('voted_at');
        expect(ballot).not.toHaveProperty('cast_at');
        expect(ballot).not.toHaveProperty('id');
        expect(ballot).not.toHaveProperty('user_id');
    });

    it('a roll-call vote still sends the instant its close check read', async () => {
        h.rows.government_motions = [motion(false)];
        await castMotionVote(MOTION, VOTER, 'for', ORG);
        const ballot = h.inserts.find((i) => i.table === 'government_motion_votes')!.row;
        expect(typeof ballot.cast_at).toBe('string');
        expect(ballot.user_id).toBe(VOTER);
    });
});
