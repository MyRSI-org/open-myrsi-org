import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * updateElection never read `status`, and its flat allowlist contained every column
 * concludeElection reads to decide the result. gov:update_election maps to
 * gov:electoral_officer — a seeded DISPATCHER default — so an officer could rewrite
 * the tally rules over ballots ALREADY CAST: switch election_type, drop
 * max_winners, lower min_vote_threshold_pct until their candidate clears it, or
 * flip allow_runoff to turn a loss into a second go. The vote rows never change;
 * the arithmetic applied to them does.
 */
const h = vi.hoisted(() => ({
    election: null as any,
    updates: [] as any[],
    predicates: [] as Array<Array<[string, unknown]>>,
}));

vi.mock('../lib/db/common', () => {
    const makeBuilder = () => {
        const filters: Array<[string, unknown]> = [];
        let pending: any = null;
        const b: any = {
            select: () => b,
            eq: (c: string, v: unknown) => { filters.push([c, v]); return b; },
            is: () => b, in: () => b, order: () => b, limit: () => b,
            update: (row: any) => { pending = row; return b; },
            insert: () => b,
            maybeSingle: () => {
                if (pending) {
                    h.updates.push(pending);
                    h.predicates.push([...filters]);
                    // Model PostgREST: a predicate that does not match returns no row.
                    const statusEq = filters.find(([c]) => c === 'status');
                    const matched = !statusEq || statusEq[1] === h.election?.status;
                    return Promise.resolve({ data: matched ? { id: 1 } : null, error: null });
                }
                return Promise.resolve({ data: h.election, error: null });
            },
            single: () => Promise.resolve({ data: h.election, error: null }),
            then: (onF: any, onR: any) => Promise.resolve({ data: [], error: null }).then(onF, onR),
        };
        return b;
    };
    return {
        supabase: { from: () => makeBuilder() },
        handleSupabaseError: ({ error, message }: any) => { if (error) throw new Error(message); },
        safeFetch: async (_q: any, fb: any) => fb,
        broadcastToOrg: () => {},
        getSystemRoles: async () => ({}),
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
    };
});

const { updateElection } = await import('../lib/db/government/elections');
import { SecurityDenial } from '../lib/errors';

const ORG = 'org-1';
const denial = async (fn: () => Promise<unknown>) => {
    try { await fn(); } catch (e) { return e as any; }
    return null;
};

beforeEach(() => {
    h.election = { id: 1, status: 'Draft' };
    h.updates = [];
    h.predicates = [];
});

const BALLOT_RULES: Array<[string, unknown]> = [
    ['electionType', 'ProportionalRepresentation'],
    ['maxWinners', 9],
    ['minVoterTurnoutPct', '1'],
    ['minVoteThresholdPct', '1'],
    ['allowRunoff', true],
    ['runoffTopN', 5],
];

describe('ballot rules freeze once the election leaves Draft', () => {
    it('ALLOWS every rule change while still in Draft — the legitimate editing window', async () => {
        for (const [key, value] of BALLOT_RULES) {
            h.updates = [];
            await updateElection(1, { [key]: value } as any, ORG);
            expect(h.updates, `${key} should be editable in Draft`).toHaveLength(1);
        }
    });

    for (const status of ['Candidacy', 'Voting', 'Counting', 'Counted', 'Void', 'Concluded', 'Runoff', 'Cancelled']) {
        it(`DENIES every rule change at status ${status}`, async () => {
            h.election = { id: 1, status };
            for (const [key, value] of BALLOT_RULES) {
                h.updates = [];
                const err = await denial(() => updateElection(1, { [key]: value } as any, ORG));
                expect(err, `${key} must be frozen at ${status}`).toBeInstanceOf(SecurityDenial);
                expect(err.auditEvent).toBe('authz.election_rules.denied');
                expect(h.updates, 'nothing may be written on a denial').toEqual([]);
            }
        });
    }

    it('names the attempted fields and the status in the audit record', async () => {
        h.election = { id: 1, status: 'Voting' };
        const err = await denial(() => updateElection(1, { maxWinners: 9, allowRunoff: true } as any, ORG));
        expect(err.auditFields.attemptedFields).toEqual(expect.arrayContaining(['maxWinners', 'allowRunoff']));
        expect(err.auditFields.status).toBe('Voting');
        expect(err.auditFields.electionId).toBe(1);
    });

    it('is ALL-OR-NOTHING on a mixed payload — no partial application', async () => {
        // Applying the permitted half would leave the caller believing the whole
        // edit landed, and the title change would mask the refused rule change.
        h.election = { id: 1, status: 'Voting' };
        const err = await denial(() => updateElection(1, { title: 'New title', maxWinners: 9 } as any, ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(h.updates).toEqual([]);
    });

    it('keeps title and description editable at every status', async () => {
        for (const status of ['Draft', 'Candidacy', 'Voting', 'Concluded']) {
            h.election = { id: 1, status };
            h.updates = [];
            await updateElection(1, { title: 'Renamed' } as any, ORG);
            expect(h.updates[0].title, `title must stay editable at ${status}`).toBe('Renamed');
        }
    });
});

describe('schedule freezes once the election is closed', () => {
    // A moved window must be in the future, so the date is relative, never a literal that
    // turns into the past on a calendar day.
    const votingEnd = new Date(Date.now() + 7 * 86_400_000).toISOString();

    it('ALLOWS rescheduling while the election is live', async () => {
        for (const status of ['Draft', 'Candidacy', 'Voting']) {
            h.election = { id: 1, status };
            h.updates = [];
            await updateElection(1, { votingEnd } as any, ORG);
            expect(h.updates, `schedule must be editable at ${status}`).toHaveLength(1);
        }
    });

    // counting, counted and void are closed too.
    for (const status of ['Concluded', 'Cancelled', 'Runoff', 'Counting', 'Counted', 'Void']) {
        it(`DENIES rescheduling a ${status} election`, async () => {
            h.election = { id: 1, status };
            const err = await denial(() => updateElection(1, { votingEnd } as any, ORG));
            expect(err).toBeInstanceOf(SecurityDenial);
            expect(h.updates).toEqual([]);
        });
    }
});

describe('the write is guarded as well as the check', () => {
    it('carries a status predicate AND checks the returning clause', async () => {
        await updateElection(1, { title: 'x' } as any, ORG);
        const cols = h.predicates.at(-1)!.map(([c]) => c);
        expect(cols).toContain('status');
        expect(cols).toContain('organization_id');
    });

    it('THROWS when the election changed status between the read and the write', async () => {
        // A zero-row PostgREST update is not an error, so the predicate alone would
        // silently no-op and report success. The returning clause is what makes it real.
        h.election = { id: 1, status: 'Draft' };
        const original = h.election;
        // Flip the status after the read, before the update's predicate is evaluated.
        let reads = 0;
        Object.defineProperty(h, 'election', {
            configurable: true,
            get() { return reads++ === 0 ? original : { id: 1, status: 'Voting' }; },
            set() { /* ignore */ },
        });
        const err = await denial(() => updateElection(1, { title: 'x' } as any, ORG));
        delete (h as any).election;
        (h as any).election = original;
        expect(err).toBeInstanceOf(Error);
        expect(String(err.message)).toBe('This election has moved on. Reload to see where it is.');
    });

    it('refuses an election that is not in the caller org', async () => {
        h.election = null;
        const err = await denial(() => updateElection(1, { title: 'x' } as any, ORG));
        expect(String(err.message)).toContain('not found');
        expect(h.updates).toEqual([]);
    });
});
