import { describe, it, expect, vi } from 'vitest';
import { makeElectionDb, electionRow, type Row } from './fixtures/electionDb';

// =============================================================================
// =============================================================================
// THE CONCRETE FAILURE. The count's turnout test needs `eligible_voter_count`, and the
// Candidacy -> Voting step is the ONLY writer of it anywhere in the tree. Lose that one
// property from the write and the rule is inert forever: an operator configures a 50%
// turnout requirement, the UI shows it, and an election decided on a single ballot stands.
// It fails OPEN and it is silent. `gov:advance_election` maps to `gov:electoral_officer`, a
// seeded Dispatcher-tier permission.
//
// It could not see whether the count is ever CALLED, whether its value is written, or
// whether anything reads the column.
//
// So the load-bearing test here runs advanceElection THREE times — Draft -> Candidacy ->
// Voting -> the count — against a row store that APPLIES writes, so the value the second call
// snapshots is the value the third one divides by. The electorate count itself is the REAL
// usersHoldingPermission walk (permissions -> this org's roles -> role_permissions -> users).
//
// A below-quorum count is VOID, and a count that meets it stops at COUNTED — the advance
// never seats anybody. Certification does.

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
        // Role 3 is the org's system Client role. The electorate keeps a Client whose role
        // holds gov:participate (the vote gate does not refuse them).
        getSystemRoles: async () => ({ client: { id: 3, name: 'Client' }, member: { id: 1, name: 'Member' }, dispatcher: { id: 4, name: 'Dispatcher' }, admin: { id: 5, name: 'Admin' } }),
    };
});

// The notices are not what is under test here (tests/electionClock.test.ts pins them).
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async () => 0),
}));

const { advanceElection, certifyElection } = await import('../lib/db/government/elections');
const { ELECTION_MIN_VOTING_HOURS } = await import('../lib/governmentClock');

const ORG = 'org-1';
const OTHER_ORG = 'org-2';
const ELECTION = 42;
const OFFICER = 1;

/**
 * A voting electorate: roles in the org, a role_permissions grant of gov:participate, and
 * users holding that role — shaped so the real holder walk runs end to end.
 */
function seedElectorate(opts: { voters: number; nonVoters?: number; deleted?: number; otherOrg?: number }): Record<string, Row[]> {
    const users: Row[] = [{ id: OFFICER, organization_id: ORG, role_id: 2, deleted_at: null }];
    let id = 100;
    const push = (o: Row) => users.push({ id: id++, ...o });
    for (let i = 0; i < opts.voters; i++) push({ organization_id: ORG, role_id: 1, deleted_at: null });
    for (let i = 0; i < (opts.nonVoters ?? 0); i++) push({ organization_id: ORG, role_id: 2, deleted_at: null });
    for (let i = 0; i < (opts.deleted ?? 0); i++) push({ organization_id: ORG, role_id: 1, deleted_at: '2026-01-01T00:00:00Z' });
    for (let i = 0; i < (opts.otherOrg ?? 0); i++) push({ organization_id: OTHER_ORG, role_id: 1, deleted_at: null });
    return {
        roles: [{ id: 1, organization_id: ORG }, { id: 2, organization_id: ORG }],
        permissions: [{ id: 31, name: 'gov:participate' }, { id: 32, name: 'gov:legislate' }],
        role_permissions: [{ role_id: 1, permission_id: 31 }, { role_id: 2, permission_id: 32 }],
        users,
    };
}

function seed(electorate: Record<string, Row[]>, over: Row = {}, candidates: Row[] = [cand(1, 100)]) {
    h.db = makeElectionDb({
        ...electorate,
        government_positions: [{ id: 7, organization_id: ORG, fill_method: 'Elected', max_holders: 1, term_length_days: null, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false }],
        government_elections: [electionRow({ id: ELECTION, organization_id: ORG, status: 'Draft', ...over })],
        government_election_candidates: candidates,
        government_election_votes: [],
        government_election_voter_registry: [],
        government_position_holders: [],
    });
}

const cand = (id: number, userId: number, over: Row = {}): Row => ({
    id, election_id: ELECTION, organization_id: ORG, user_id: userId, platform_statement: null, withdrawn_at: null, is_winner: false, ...over,
});
const election = () => h.db.tables.government_elections[0];

/** Cast `n` ballots for `candidateId`, registering each voter so turnout counts them. */
function castBallots(candidateId: number, n: number) {
    for (let i = 0; i < n; i++) {
        h.db.tables.government_election_votes.push({ id: `v${candidateId}-${i}`, election_id: ELECTION, organization_id: ORG, candidate_id: candidateId, rank_order: null, voter_hash: `h${candidateId}-${i}` });
        h.db.tables.government_election_voter_registry.push({ id: `r${candidateId}-${i}`, election_id: ELECTION, organization_id: ORG, user_id: 5000 + candidateId * 100 + i });
    }
}

describe('the fixture applies writes', () => {
    it('a second advanceElection sees what the first one wrote', async () => {
        // Guard the guard. If updates were merely RECORDED rather than applied, every
        // phase-transition assertion below would be testing a Draft election over and over.
        seed(seedElectorate({ voters: 4 }));
        await advanceElection(ELECTION, ORG, OFFICER);
        expect(election().status).toBe('Candidacy');
        await advanceElection(ELECTION, ORG, OFFICER);
        expect(election().status).toBe('Voting');
    });
});

describe('advanceElection snapshots the electorate as voting opens', () => {
    const open = async () => { await advanceElection(ELECTION, ORG, OFFICER); await advanceElection(ELECTION, ORG, OFFICER); };

    it('writes eligible_voter_count — the column nothing else in the tree writes', async () => {
        seed(seedElectorate({ voters: 6 }));
        await open();
        expect(election().eligible_voter_count, 'the quorum denominator was not snapshotted').toBe(6);
    });

    it('counts only members whose ROLE grants gov:participate', async () => {
        seed(seedElectorate({ voters: 3, nonVoters: 5 }));
        await open();
        expect(election().eligible_voter_count).toBe(3);
    });

    it('excludes soft-deleted members — the assertion, now measured by the number', async () => {
        seed(seedElectorate({ voters: 4, deleted: 6 }));
        await open();
        expect(election().eligible_voter_count).toBe(4);
    });

    it('excludes another tenant\'s members', async () => {
        seed(seedElectorate({ voters: 2, otherOrg: 9 }));
        await open();
        expect(election().eligible_voter_count).toBe(2);
    });

    // The vote gate now refuses a Client by the Client ROLE ID (`gov:` is Client-denied), so the electorate, the
    // quorum's denominator, leaves them out by the same id, whatever their role was given.
    it('Drops a Client whose role holds gov:participate — the count matches the vote gate, which refuses them', async () => {
        const e = seedElectorate({ voters: 4 });
        e.roles.push({ id: 3, organization_id: ORG });
        e.role_permissions.push({ role_id: 3, permission_id: 31 });
        e.users.push({ id: 900, organization_id: ORG, role_id: 3, deleted_at: null }, { id: 901, organization_id: ORG, role_id: 3, deleted_at: null });
        seed(e);
        await open();
        expect(election().eligible_voter_count).toBe(4);
    });

    it('refuses to open voting below min_candidates', async () => {
        seed(seedElectorate({ voters: 4 }), { min_candidates: 3 });
        await advanceElection(ELECTION, ORG, OFFICER);
        await expect(advanceElection(ELECTION, ORG, OFFICER)).rejects.toThrow(/at least 3 candidate/);
        expect(election().status, 'a refused transition must not have written anything').toBe('Candidacy');
    });

    it('does not count a WITHDRAWN candidate toward min_candidates', async () => {
        seed(seedElectorate({ voters: 4 }), { min_candidates: 2 }, [cand(1, 100), cand(2, 101, { withdrawn_at: '2026-02-01T00:00:00Z' })]);
        await advanceElection(ELECTION, ORG, OFFICER);
        await expect(advanceElection(ELECTION, ORG, OFFICER)).rejects.toThrow(/currently 1/);
    });

    it('is org-scoped — another tenant cannot advance this election', async () => {
        seed(seedElectorate({ voters: 4 }));
        await expect(advanceElection(ELECTION, OTHER_ORG, OFFICER)).rejects.toThrow(/Election not found/);
        expect(election().status).toBe('Draft');
    });
});

describe('the count enforces the turnout quorum against that snapshot', () => {
    /** Draft -> Candidacy -> Voting with a real electorate. */
    async function openVoting(opts: { voters: number; turnoutPct: number | null }) {
        seed(seedElectorate({ voters: opts.voters }), { min_voter_turnout_pct: opts.turnoutPct }, [cand(1, 100), cand(2, 101)]);
        await advanceElection(ELECTION, ORG, OFFICER);
        await advanceElection(ELECTION, ORG, OFFICER);
    }
    // The officer closes the polls by hand once they have been open the electorate's window (no scheduled close).
    const count = () => {
        election().voting_opened_at = new Date(Date.now() - (ELECTION_MIN_VOTING_HOURS + 1) * 3_600_000).toISOString();
        return advanceElection(ELECTION, ORG, OFFICER);
    };

    it('VOIDS an election that fails the configured turnout', async () => {
        // 1 ballot from an electorate of 10 is 10%, against a 50% requirement.
        await openVoting({ voters: 10, turnoutPct: 50 });
        expect(election().eligible_voter_count).toBe(10);
        castBallots(1, 1);

        await count();

        expect(election().status).toBe('Void');
        expect(election().count_outcome).toBe('no_quorum');
        expect(String(election().conclusion_reason)).toMatch(/Turnout was 10\.0%/);
        expect(h.db.tables.government_position_holders, 'nobody may be seated by a void count').toEqual([]);
        await expect(certifyElection(ELECTION, OFFICER, ORG)).rejects.toThrow('Only a counted result can be certified.');
    });

    it('COUNTS an election that meets it — and stops there: the winner is seated only by certification', async () => {
        await openVoting({ voters: 10, turnoutPct: 50 });
        castBallots(1, 6);

        await count();

        expect(election().status).toBe('Counted');
        expect(h.db.tables.government_position_holders, 'the advance seated somebody').toEqual([]);

        await certifyElection(ELECTION, OFFICER, ORG);
        expect(election().status).toBe('Concluded');
        expect(h.db.tables.government_position_holders.map((x) => x.user_id)).toEqual([100]);
    });

    it('the quorum is measured against the SNAPSHOT, not the electorate at count time', async () => {
        // The reason the count is taken when voting opens rather than when it closes:
        // otherwise a recruitment drive during a contested election moves the threshold
        // retroactively. 6 of 10 passes; growing the org to 100 mid-vote must not turn that
        // into a 6% failure.
        await openVoting({ voters: 10, turnoutPct: 50 });
        castBallots(1, 6);
        for (let i = 0; i < 90; i++) h.db.tables.users.push({ id: 3000 + i, organization_id: ORG, role_id: 1, deleted_at: null });

        await count();

        expect(election().eligible_voter_count).toBe(10);
        expect(election().status).toBe('Counted');
    });

    it('an election with NO turnout requirement is counted on a single ballot', async () => {
        // The control. Without it, "Void" above could be caused by anything.
        await openVoting({ voters: 10, turnoutPct: null });
        castBallots(1, 1);

        await count();

        expect(election().status).toBe('Counted');
    });

    it('refuses to advance an election that is already over', async () => {
        seed(seedElectorate({ voters: 4 }), { status: 'Concluded' });
        await expect(count()).rejects.toThrow(/Cannot advance election from status: Concluded/);
    });
});
