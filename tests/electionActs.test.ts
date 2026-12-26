import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeElectionDb, electionRow, iso, type ElectionDb, type Row } from './fixtures/electionDb';
import type { NotifyInput, ResolveInput } from '../lib/db/notifications';
import { SecurityDenial } from '../lib/errors';

// =============================================================================
// The human acts on an election (lib/db/government/elections.ts)
// =============================================================================
// The clock counts; a PERSON certifies, voids or cancels with a reason, advances by hand and
// reschedules the windows still ahead (1b "Extend a window").

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/electionDb').ElectionDb,
    notices: [] as Array<import('../lib/db/notifications').NotifyInput>,
    resolves: [] as Array<import('../lib/db/notifications').ResolveInput>,
    electorate: { count: 10, saturated: false } as { count: number; saturated: boolean } | Error,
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
        broadcastToOrg: vi.fn(async () => undefined),
        // Role 3 is the org's system Client role.
        getSystemRoles: async () => ({ client: { id: 3, name: 'Client' }, member: { id: 1, name: 'Member' } }),
    };
});

vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: NotifyInput) => {
        h.notices.push(input);
        const recipientIds = [900, 901].filter((id) => !(input.excludeUserIds ?? []).includes(id));
        return { recipientIds, notificationIds: recipientIds.map((_, i) => i + 1) };
    }),
    resolveNotifications: vi.fn(async (input: ResolveInput) => { h.resolves.push(input); return 0; }),
}));

vi.mock('../lib/db/permissionHolders', () => ({
    usersHoldingPermission: vi.fn(async () => {
        if (h.electorate instanceof Error) throw h.electorate;
        return h.electorate;
    }),
    HolderLookupUnavailable: class extends Error {},
}));

const {
    advanceElection, certifyElection, voidElection, cancelElection, updateElection,
    declareCandidacy, withdrawCandidacy, castElectionVote, getElectionsState, createElection,
    listOpenElectionIdsForPosition,
} = await import('../lib/db/government/elections');
const { appointPositionHolder } = await import('../lib/db/government/internal');

const ORG = 'org-1';
const OFFICER = 7;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const member = (id: number, over: Row = {}): Row => ({ id, organization_id: ORG, role_id: 1, deleted_at: null, ...over });
const candidate = (id: number, userId: number, over: Row = {}): Row => ({
    id, organization_id: ORG, election_id: 42, user_id: userId, platform_statement: null,
    declared_at: iso(Date.now() - 3 * DAY), withdrawn_at: null, is_winner: false, vote_count: null, vote_percentage: null, ...over,
});
const office = (over: Row = {}): Row => ({
    id: 7, organization_id: ORG, name: 'Chancellor', fill_method: 'Elected', max_holders: 1, term_length_days: 90,
    can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, can_vote_legislation: false, ...over,
});
const holder = (id: number, userId: number, over: Row = {}): Row => ({
    id, organization_id: ORG, position_id: 7, user_id: userId, election_id: null, appointed_by_id: null,
    started_at: iso(Date.now() - 100 * DAY), term_ends_at: null, ended_at: null, end_reason: null, created_at: iso(Date.now() - 100 * DAY), ...over,
});

function seed(tables: Record<string, Row[]>): ElectionDb {
    h.db = makeElectionDb({ users: [member(OFFICER), member(101), member(102), member(103)], government_positions: [office()], ...tables });
    return h.db;
}

const election = (id = 42): Row => {
    const row = h.db.tables.government_elections.find((e) => e.id === id);
    if (!row) throw new Error(`no election ${id}`);
    return row;
};
const userRow = (id: number): Row => {
    const row = h.db.tables.users.find((u) => u.id === id);
    if (!row) throw new Error('no user ' + id);
    return row;
};
const openSeats = () => h.db.tables.government_position_holders.filter((x) => x.ended_at == null);
const rejection = async (fn: () => Promise<unknown>): Promise<Error & Partial<SecurityDenial>> => {
    try { await fn(); } catch (e) { return e as Error & Partial<SecurityDenial>; }
    throw new Error('expected a rejection');
};

beforeEach(() => {
    h.notices = [];
    h.resolves = [];
    h.electorate = { count: 10, saturated: false };
});

// -----------------------------------------------------------------------------
describe('the manual advance: the clock\'s transitions, attributed to a person', () => {
    it('Draft → Candidacy records who did it', async () => {
        seed({ government_elections: [electionRow({ status: 'Draft', candidacy_start: iso(Date.now() + DAY) })] });
        const res = await advanceElection(42, ORG, OFFICER);
        expect(election().status).toBe('Candidacy');
        expect(election().candidacy_opened_by).toBe('user:7');
        // Stored schedule kept, so the record can say how early the step was.
        expect(election().candidacy_start).not.toBeNull();
        expect(res?.status).toBe('Candidacy');
    });

    it('moving a flagged election on clears the flag and resolves the officers\' flag rows', async () => {
        seed({ government_elections: [electionRow({ status: 'Draft', flag_reason: 'missed', flagged_at: iso(Date.now() - HOUR), flag_told_at: iso(Date.now() - HOUR) })] });
        await advanceElection(42, ORG, OFFICER);
        expect(election().flag_reason).toBeNull();
        expect(election().flag_told_at).toBeNull();
        expect(h.resolves).toContainEqual(expect.objectContaining({
            source: 'government', sourceId: 'election:42', scope: 'group', types: ['election_flag'], resolvedBy: { by: 'user', userId: OFFICER },
        }));
    });

    it('Candidacy → Voting closes nominations in the same write, snapshots the electorate and tells who can vote', async () => {
        seed({
            government_elections: [electionRow({ status: 'Candidacy', candidacy_end: iso(Date.now() + DAY) })],
            government_election_candidates: [candidate(1, 101)],
        });
        h.electorate = { count: 6, saturated: false };
        await advanceElection(42, ORG, OFFICER);
        expect(election().status).toBe('Voting');
        expect(election().nominations_closed_by).toBe('user:7');
        expect(election().voting_opened_by).toBe('user:7');
        expect(election().eligible_voter_count).toBe(6);
        expect(h.notices.map((n) => n.type)).toEqual(['election_voting_open']);
    });

    it('closing nominations early leaves a later voting time alone: nominations close, voting waits, nobody is told yet', async () => {
        const votingStart = iso(Date.now() + DAY);
        seed({
            government_elections: [electionRow({
                status: 'Candidacy', candidacy_end: iso(Date.now() + HOUR), voting_start: votingStart, voting_end: iso(Date.now() + 2 * DAY),
            })],
            government_election_candidates: [candidate(1, 101)],
        });
        const res = await advanceElection(42, ORG, OFFICER);
        expect(election().status).toBe('Candidacy');
        expect(election().nominations_closed_by).toBe('user:7');
        expect(election().voting_opened_at ?? null).toBeNull();
        expect(election().voting_start).toBe(votingStart);
        expect(h.notices.map((n) => n.type)).not.toContain('election_voting_open');
        expect(res?.status).toBe('Candidacy');
    });

    it('in the gap (the clock closed nominations, voting not yet open) opening voting by hand goes on the record as the person\'s', async () => {
        const votingStart = iso(Date.now() + DAY);
        seed({
            government_elections: [electionRow({
                status: 'Candidacy', candidacy_end: iso(Date.now() - HOUR), voting_start: votingStart, voting_end: iso(Date.now() + 2 * DAY),
                nominations_closed_at: iso(Date.now() - HOUR), nominations_closed_by: 'system:government_windows',
            })],
            government_election_candidates: [candidate(1, 101)],
        });
        const before = Date.now();
        await advanceElection(42, ORG, OFFICER);
        expect(election().status).toBe('Voting');
        // Each step keeps its own actor: the clock closed nominations, the officer opened voting early.
        expect(election().nominations_closed_by).toBe('system:government_windows');
        expect(election().voting_opened_by).toBe('user:7');
        expect(Date.parse(String(election().voting_opened_at))).toBeGreaterThanOrEqual(before);
        expect(Date.parse(String(election().voting_opened_at))).toBeLessThanOrEqual(Date.now());
        // The stored schedule stays, so the record can say how early it was.
        expect(election().voting_start).toBe(votingStart);
    });

    it('refuses below min_candidates, and writes nothing', async () => {
        seed({
            government_elections: [electionRow({ status: 'Candidacy', min_candidates: 2 })],
            government_election_candidates: [candidate(1, 101), candidate(2, 102, { withdrawn_at: iso(Date.now()) })],
        });
        await expect(advanceElection(42, ORG, OFFICER)).rejects.toThrow(/at least 2 candidate\(s\), currently 1/);
        expect(election().status).toBe('Candidacy');
    });

    it('refuses to open voting under a turnout rule when the electorate cannot be counted', async () => {
        seed({
            government_elections: [electionRow({ status: 'Candidacy', min_voter_turnout_pct: 30 })],
            government_election_candidates: [candidate(1, 101)],
        });
        h.electorate = new Error('down');
        await expect(advanceElection(42, ORG, OFFICER)).rejects.toThrow(/Could not count who can vote/);
        expect(election().status).toBe('Candidacy');
        expect(h.notices).toEqual([]);
    });

    it('from Voting it closes the polls, counts, and STOPS at Counted — nobody is seated', async () => {
        seed({
            government_elections: [electionRow({ status: 'Voting', voting_end: iso(Date.now() + DAY) })],
            government_election_candidates: [candidate(1, 101), candidate(2, 102)],
            government_election_votes: [
                { id: 'a', organization_id: ORG, election_id: 42, voter_hash: 'a', candidate_id: 1, rank_order: null },
                { id: 'b', organization_id: ORG, election_id: 42, voter_hash: 'b', candidate_id: 1, rank_order: null },
            ],
            government_election_voter_registry: [
                { id: 1, organization_id: ORG, election_id: 42, user_id: 201 },
                { id: 2, organization_id: ORG, election_id: 42, user_id: 202 },
            ],
            government_position_holders: [],
        });
        // A day before the scheduled close only a government administrator closes the polls by hand.
        const res = await advanceElection(42, ORG, OFFICER, { id: OFFICER, permissions: ['gov:admin', 'gov:electoral_officer'] });
        expect(res?.status).toBe('Counted');
        expect(election().polls_closed_by).toBe('user:7');
        expect(openSeats()).toEqual([]);
        expect(h.db.calls.some((c) => c.verb === 'rpc')).toBe(false);
        // The officers are asked to certify now, not at the next tick — the candidates are not.
        const ask = h.notices.find((n) => n.type === 'election_certify');
        expect(ask).toMatchObject({ kind: 'action', to: { permission: 'gov:electoral_officer' }, excludeUserIds: [101, 102] });
    });

    it('another org cannot advance it', async () => {
        seed({ government_elections: [electionRow({ status: 'Draft' })] });
        const err = await rejection(() => advanceElection(42, 'org-2', OFFICER));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(election().status).toBe('Draft');
    });

    it('a person who loses the race to the clock is told it moved on, and nothing is overwritten', async () => {
        seed({ government_elections: [electionRow({ status: 'Draft', candidacy_start: iso(Date.now() - MIN) })] });
        h.db.beforeWrite = (call) => {
            if (call.patch?.status === 'Candidacy') Object.assign(election(), { status: 'Candidacy', candidacy_opened_by: 'system:government_windows' });
        };
        await expect(advanceElection(42, ORG, OFFICER)).rejects.toThrow('This election has moved on. Reload to see where it is.');
        expect(election().candidacy_opened_by).toBe('system:government_windows');
    });

    it('a count still running is not restarted by hand', async () => {
        seed({ government_elections: [electionRow({ status: 'Counting', counting_started_at: iso(Date.now() - MIN) })] });
        await expect(advanceElection(42, ORG, OFFICER)).rejects.toThrow(/still running/);
    });
});

// -----------------------------------------------------------------------------
describe('certification: the named human act that seats', () => {
    function counted(over: Row = {}, cands: Row[] = [candidate(1, 101, { is_winner: true }), candidate(2, 102)]) {
        return seed({
            government_elections: [electionRow({ status: 'Counted', count_outcome: 'elected', counted_at: iso(Date.now() - HOUR), ...over })],
            government_election_candidates: cands,
            government_position_holders: [holder(500, 103)],
        });
    }

    it('refuses a candidate who is still standing — a SecurityDenial with its audit event, nothing written', async () => {
        counted({}, [candidate(1, 101, { is_winner: true }), candidate(2, OFFICER)]);
        const err = await rejection(() => certifyElection(42, OFFICER, ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.auditEvent).toBe('authz.election_certify.conflict');
        expect(err.auditFields).toEqual({ organizationId: ORG, electionId: 42, userId: OFFICER });
        expect(election().status).toBe('Counted');
        expect(h.db.calls.some((c) => c.verb === 'rpc')).toBe(false);
    });

    it('ends the incumbent and seats the winner in one step, with the office\'s term', async () => {
        counted();
        const before = Date.now();
        const res = await certifyElection(42, OFFICER, ORG);
        expect(res?.status).toBe('Concluded');
        expect(election().certified_by_id).toBe(OFFICER);
        const incumbent = h.db.tables.government_position_holders.find((x) => x.id === 500);
        expect(incumbent?.ended_at).not.toBeNull();
        expect(incumbent?.end_reason).toBe('term_ended');
        const seats = openSeats();
        expect(seats.map((s) => s.user_id)).toEqual([101]);
        expect(seats[0].election_id).toBe(42);
        const ends = Date.parse(String(seats[0].term_ends_at));
        expect(ends).toBeGreaterThanOrEqual(before + 90 * DAY);
        expect(ends).toBeLessThanOrEqual(Date.now() + 90 * DAY);
        expect(h.resolves).toContainEqual(expect.objectContaining({ sourceId: 'election:42', types: ['election_certify', 'election_flag'], resolvedBy: { by: 'user', userId: OFFICER } }));
    });

    it('a second certification is refused and seats nobody twice', async () => {
        counted();
        await certifyElection(42, OFFICER, ORG);
        await expect(certifyElection(42, OFFICER, ORG)).rejects.toThrow(/already certified/);
        expect(openSeats().filter((s) => s.user_id === 101)).toHaveLength(1);
    });

    it('a winner who has left is refused — void it — and nothing is written', async () => {
        counted();
        Object.assign(userRow(101), { deleted_at: iso(Date.now() - MIN) });
        await expect(certifyElection(42, OFFICER, ORG)).rejects.toThrow('A winner can no longer hold this office. Void it with a reason.');
        expect(election().status).toBe('Counted');
        expect(openSeats().map((s) => s.user_id)).toEqual([103]);
    });

    it('a winner on the Client role is refused too', async () => {
        counted();
        Object.assign(userRow(101), { role_id: 3 });
        await expect(certifyElection(42, OFFICER, ORG)).rejects.toThrow(/Void it with a reason/);
    });

    it('a winner under an active permanent ban is refused — void it — and the incumbent keeps the seat', async () => {
        counted();
        h.db.tables.organization_bans = [{ id: 1, organization_id: ORG, user_id: 101, banned_at: iso(Date.now() - HOUR), lifted_at: null, expires_at: null }];
        await expect(certifyElection(42, OFFICER, ORG)).rejects.toThrow('A winner can no longer hold this office. Void it with a reason.');
        expect(election().status).toBe('Counted');
        expect(openSeats().map((s) => s.user_id)).toEqual([103]);
        expect(h.db.calls.some((c) => c.verb === 'rpc')).toBe(false);
    });

    it('a temporary, a lifted, or another org\'s ban does not stop the seat', async () => {
        const bans: Row[] = [
            { organization_id: ORG, expires_at: iso(Date.now() + DAY), lifted_at: null },
            { organization_id: ORG, expires_at: null, lifted_at: iso(Date.now() - MIN) },
            { organization_id: 'org-2', expires_at: null, lifted_at: null },
        ];
        for (const ban of bans) {
            counted();
            h.db.tables.organization_bans = [{ id: 1, user_id: 101, banned_at: iso(Date.now() - HOUR), ...ban }];
            const res = await certifyElection(42, OFFICER, ORG);
            expect(res?.status, JSON.stringify(ban)).toBe('Concluded');
            expect(openSeats().map((s) => s.user_id), JSON.stringify(ban)).toEqual([101]);
        }
    });

    it('a winner whose withdrawal landed after the count is not dropped from the slate: nothing is certified', async () => {
        const closed = Date.now() - HOUR;
        seed({
            users: [member(OFFICER), member(101), member(102)],
            government_positions: [office({ max_holders: 3 })],
            government_elections: [electionRow({ status: 'Counted', max_winners: 2, polls_closed_at: iso(closed) })],
            government_election_candidates: [
                candidate(1, 101, { is_winner: true }),
                candidate(2, 102, { is_winner: true, withdrawn_at: iso(closed + MIN) }),
            ],
            government_position_holders: [],
        });
        await expect(certifyElection(42, OFFICER, ORG)).rejects.toThrow('A winner can no longer hold this office. Void it with a reason.');
        expect(election().status).toBe('Counted');
        expect(openSeats()).toEqual([]);
        expect(h.db.calls.some((c) => c.verb === 'rpc')).toBe(false);
    });

    it('a candidate whose withdrawal landed after the polls closed still may not certify', async () => {
        const closed = Date.now() - HOUR;
        counted({ polls_closed_at: iso(closed) }, [candidate(1, 101, { is_winner: true }), candidate(2, OFFICER, { withdrawn_at: iso(closed + MIN) })]);
        const err = await rejection(() => certifyElection(42, OFFICER, ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.auditEvent).toBe('authz.election_certify.conflict');
        expect(election().status).toBe('Counted');
        expect(h.db.calls.some((c) => c.verb === 'rpc')).toBe(false);
        // …at the very instant the polls closed, too.
        counted({ polls_closed_at: iso(closed) }, [candidate(1, 101, { is_winner: true }), candidate(2, OFFICER, { withdrawn_at: iso(closed) })]);
        expect((await rejection(() => certifyElection(42, OFFICER, ORG))).auditEvent).toBe('authz.election_certify.conflict');
    });

    it('a candidate who stood down before the polls closed may certify', async () => {
        const closed = Date.now() - HOUR;
        counted({ polls_closed_at: iso(closed) }, [candidate(1, 101, { is_winner: true }), candidate(2, OFFICER, { withdrawn_at: iso(closed - MIN) })]);
        const res = await certifyElection(42, OFFICER, ORG);
        expect(res?.status).toBe('Concluded');
    });

    it('a legacy result: a candidate who withdrew after it concluded may not stamp it either', async () => {
        const concluded = Date.now() - DAY;
        counted({ status: 'Concluded', count_outcome: null, concluded_at: iso(concluded) },
            [candidate(1, 101, { is_winner: true }), candidate(2, OFFICER, { withdrawn_at: iso(concluded + HOUR) })]);
        const err = await rejection(() => certifyElection(42, OFFICER, ORG));
        expect(err.auditEvent).toBe('authz.election_certify.conflict');
        expect(election().certified_at).toBeNull();
    });

    it('all or none: when the office changes under it, nothing is certified and nobody is seated', async () => {
        counted();
        h.db.fail = (call) => {
            if (call.verb === 'rpc') h.db.tables.government_position_holders.push(holder(501, 102, { started_at: iso(Date.now()) }));
            return null;
        };
        await expect(certifyElection(42, OFFICER, ORG)).rejects.toThrow(/changed while you certified it/);
        expect(election().status).toBe('Counted');
        expect(election().certified_at).toBeNull();
        expect(openSeats().map((s) => s.user_id).sort()).toEqual([102, 103]);
    });

    it('multi-seat: a re-elected incumbent gets a new term; only as many others end as the winners need, oldest first', async () => {
        seed({
            users: [member(OFFICER), ...[101, 102, 103, 104, 105, 106].map((id) => member(id))],
            government_positions: [office({ max_holders: 3 })],
            government_elections: [electionRow({ status: 'Counted', max_winners: 2 })],
            government_election_candidates: [candidate(1, 101, { is_winner: true }), candidate(2, 104, { is_winner: true })],
            government_position_holders: [
                holder(501, 101, { started_at: iso(Date.now() - 50 * DAY) }),
                holder(502, 102, { started_at: iso(Date.now() - 300 * DAY) }),
                holder(503, 103, { started_at: iso(Date.now() - 200 * DAY) }),
            ],
        });
        await certifyElection(42, OFFICER, ORG);
        const ended = h.db.tables.government_position_holders.filter((x) => x.ended_at != null).map((x) => x.id).sort();
        expect(ended).toEqual([501, 502]);
        expect(openSeats().map((s) => s.user_id).sort()).toEqual([101, 103, 104]);
    });

    it('a by-election ends nobody and inherits the vacated term', async () => {
        const vacatedEnd = iso(Date.now() + 40 * DAY);
        seed({
            government_positions: [office({ max_holders: 2 })],
            government_elections: [electionRow({ status: 'Counted', is_by_election: true })],
            government_election_candidates: [candidate(1, 101, { is_winner: true })],
            government_position_holders: [
                holder(500, 103),
                holder(499, 102, { ended_at: iso(Date.now() - DAY), end_reason: 'org_left', term_ends_at: vacatedEnd }),
            ],
        });
        await certifyElection(42, OFFICER, ORG);
        expect(h.db.tables.government_position_holders.find((x) => x.id === 500)?.ended_at).toBeNull();
        const seat = openSeats().find((s) => s.user_id === 101);
        expect(seat?.term_ends_at).toBe(vacatedEnd);
    });

    it('a by-election inherits only from the seat it fills: the last seat ended had no recorded term, so the office term applies', async () => {
        // A re-elected member's old seat ended earlier with a recorded end 10 days out; the seat this
        // by-election fills (a legacy holder, removed) ended last and has none. The winner must not
        // get the other seat's 10 days.
        seed({
            users: [member(OFFICER), member(101), member(102), member(103)],
            government_positions: [office({ max_holders: 5 })],
            government_elections: [electionRow({ status: 'Counted', is_by_election: true })],
            government_election_candidates: [candidate(1, 101, { is_winner: true })],
            government_position_holders: [
                holder(497, 102, { ended_at: iso(Date.now() - 5 * DAY), end_reason: 'term_ended', term_ends_at: iso(Date.now() + 10 * DAY) }),
                holder(498, 103, { ended_at: iso(Date.now() - DAY), end_reason: 'removed', term_ends_at: null }),
            ],
        });
        const before = Date.now();
        await certifyElection(42, OFFICER, ORG);
        const ends = Date.parse(String(openSeats().find((s) => s.user_id === 101)?.term_ends_at));
        expect(ends).toBeGreaterThanOrEqual(before + 90 * DAY);
        expect(ends).toBeLessThanOrEqual(Date.now() + 90 * DAY);
    });

    it('a vacated term that has already run out is not inherited: the office term applies', async () => {
        seed({
            government_positions: [office({ max_holders: 2 })],
            government_elections: [electionRow({ status: 'Counted', is_by_election: true })],
            government_election_candidates: [candidate(1, 101, { is_winner: true })],
            government_position_holders: [holder(499, 102, { ended_at: iso(Date.now() - DAY), end_reason: 'org_left', term_ends_at: iso(Date.now() - HOUR) })],
        });
        const before = Date.now();
        const res = await certifyElection(42, OFFICER, ORG);
        expect(res?.status).toBe('Concluded');
        const ends = Date.parse(String(openSeats().find((s) => s.user_id === 101)?.term_ends_at));
        expect(ends).toBeGreaterThanOrEqual(before + 90 * DAY);
    });

    it('an apex office the electorate may not fill is refused (the old viaElection rule)', async () => {
        counted();
        h.db.tables.government_positions[0].fill_method = 'Appointed';
        h.db.tables.government_positions[0].can_veto_legislation = true;
        const err = await rejection(() => certifyElection(42, OFFICER, ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.auditEvent).toBe('authz.apex_office.denied');
        expect(election().status).toBe('Counted');
    });

    it('only a counted result can be certified', async () => {
        for (const status of ['Voting', 'Counting', 'Void', 'Cancelled', 'Runoff']) {
            counted({ status });
            await expect(certifyElection(42, OFFICER, ORG), status).rejects.toThrow('Only a counted result can be certified.');
        }
    });

    it('a legacy Concluded result (seated by v15) is certified as a stamp that seats nobody', async () => {
        counted({ status: 'Concluded', count_outcome: null });
        await certifyElection(42, OFFICER, ORG);
        expect(election().certified_by_id).toBe(OFFICER);
        expect(openSeats().map((s) => s.user_id)).toEqual([103]);
        expect(h.db.calls.some((c) => c.verb === 'rpc')).toBe(false);
    });
});

// -----------------------------------------------------------------------------
describe('void and cancel take a reason and refuse a stale status', () => {
    it('void: Counted → Void with the reason and who did it; resolves the certify ask', async () => {
        seed({ government_elections: [electionRow({ status: 'Counted' })], government_election_candidates: [candidate(1, 101, { is_winner: true })] });
        await voidElection(42, OFFICER, '  The winner resigned.  ', ORG);
        expect(election().status).toBe('Void');
        expect(election().conclusion_reason).toBe('The winner resigned.');
        expect(election().ended_by).toBe('user:7');
        expect(h.resolves).toContainEqual(expect.objectContaining({ types: ['election_certify', 'election_flag'] }));
        await expect(voidElection(42, OFFICER, 'again', ORG)).rejects.toThrow('Only a counted result can be voided.');
    });

    it('void: a blank or overlong reason is refused before anything is read or written', async () => {
        seed({ government_elections: [electionRow({ status: 'Counted' })] });
        await expect(voidElection(42, OFFICER, '   ', ORG)).rejects.toThrow('Give a reason.');
        await expect(voidElection(42, OFFICER, 'x'.repeat(501), ORG)).rejects.toThrow('Keep the reason to 500 characters.');
        expect(election().status).toBe('Counted');
    });

    it('void: a candidate may not void either', async () => {
        seed({ government_elections: [electionRow({ status: 'Counted' })], government_election_candidates: [candidate(1, OFFICER)] });
        const err = await rejection(() => voidElection(42, OFFICER, 'no', ORG));
        expect(err.auditEvent).toBe('authz.election_void.conflict');
        expect(election().status).toBe('Counted');
        // A withdrawal written after the polls closed does not lift it.
        const closed = Date.now() - HOUR;
        seed({ government_elections: [electionRow({ status: 'Counted', polls_closed_at: iso(closed) })], government_election_candidates: [candidate(1, OFFICER, { withdrawn_at: iso(closed + MIN) })] });
        expect((await rejection(() => voidElection(42, OFFICER, 'no', ORG))).auditEvent).toBe('authz.election_void.conflict');
        expect(election().status).toBe('Counted');
    });

    it('void loses a race cleanly: a result certified in between is not voided', async () => {
        seed({ government_elections: [electionRow({ status: 'Counted' })] });
        h.db.beforeWrite = (call) => { if (call.patch?.status === 'Void') election().status = 'Concluded'; };
        await expect(voidElection(42, OFFICER, 'reason', ORG)).rejects.toThrow('This election can no longer be voided.');
        expect(election().status).toBe('Concluded');
    });

    it('cancel: a stuck count that a person restarts in the meantime is not cancelled', async () => {
        seed({ government_elections: [electionRow({ status: 'Counting', flag_reason: 'count_failed', counting_started_at: iso(Date.now() - HOUR) })] });
        h.db.beforeWrite = (call) => {
            if (call.patch?.status === 'Cancelled') Object.assign(election(), { flag_reason: null, counting_started_at: iso(Date.now()) });
        };
        await expect(cancelElection(42, OFFICER, 'Stuck', ORG)).rejects.toThrow('This election can no longer be cancelled.');
        expect(election().status).toBe('Counting');
    });

    it('cancel: a candidate may not cancel a stuck count — its own audit event, nothing written', async () => {
        const closed = Date.now() - HOUR;
        const stuck = () => seed({
            government_elections: [electionRow({ status: 'Counting', flag_reason: 'count_failed', polls_closed_at: iso(closed), counting_started_at: iso(closed) })],
            government_election_candidates: [candidate(1, 101, { is_winner: true }), candidate(2, OFFICER)],
        });
        stuck();
        const err = await rejection(() => cancelElection(42, OFFICER, 'The count cannot finish.', ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.auditEvent).toBe('authz.election_cancel.conflict');
        expect(err.auditFields).toEqual({ organizationId: ORG, electionId: 42, userId: OFFICER });
        expect(err.message).toBe('You are a candidate in this election, so you cannot cancel it.');
        expect(election()).toMatchObject({ status: 'Counting', flag_reason: 'count_failed', ended_by: null });
        expect(h.resolves).toEqual([]);
        // A withdrawal that raced the close does not buy the right either…
        stuck();
        h.db.tables.government_election_candidates[1].withdrawn_at = iso(closed + MIN);
        expect((await rejection(() => cancelElection(42, OFFICER, 'r', ORG))).auditEvent).toBe('authz.election_cancel.conflict');
        // …and an officer who is not standing cancels it.
        stuck();
        await cancelElection(42, 103, 'The count cannot finish.', ORG);
        expect(election()).toMatchObject({ status: 'Cancelled', ended_by: 'user:103' });
    });

    it('cancel: Draft → Cancelled with the reason and who did it', async () => {
        seed({ government_elections: [electionRow({ status: 'Draft', flag_reason: 'runoff_unscheduled' })] });
        await cancelElection(42, OFFICER, 'Called in error', ORG);
        expect(election()).toMatchObject({ status: 'Cancelled', conclusion_reason: 'Called in error', ended_by: 'user:7', flag_reason: null });
    });

    it('cancel: needs a reason; refuses a counted result; allows a stuck (flagged) count, not a running one', async () => {
        seed({ government_elections: [electionRow({ status: 'Voting' })] });
        await expect(cancelElection(42, OFFICER, '', ORG)).rejects.toThrow('Give a reason.');
        seed({ government_elections: [electionRow({ status: 'Counted' })] });
        await expect(cancelElection(42, OFFICER, 'r', ORG)).rejects.toThrow('This election can no longer be cancelled.');
        seed({ government_elections: [electionRow({ status: 'Counting', counting_started_at: iso(Date.now()) })] });
        await expect(cancelElection(42, OFFICER, 'r', ORG)).rejects.toThrow('This election can no longer be cancelled.');
        seed({ government_elections: [electionRow({ status: 'Counting', flag_reason: 'count_failed' })] });
        await cancelElection(42, OFFICER, 'The count cannot finish.', ORG);
        expect(election().status).toBe('Cancelled');
    });
});

// -----------------------------------------------------------------------------
describe('the schedule: only the windows ahead, in the future, in order (1b)', () => {
    it('extending the window a flag is about clears it and resolves the flag rows', async () => {
        seed({ government_elections: [electionRow({ status: 'Candidacy', candidacy_end: iso(Date.now() - HOUR), flag_reason: 'too_few_candidates', flag_told_at: iso(Date.now()) })] });
        await updateElection(42, { candidacyEnd: iso(Date.now() + DAY) }, ORG, OFFICER);
        expect(election().flag_reason).toBeNull();
        expect(election().flag_told_at).toBeNull();
        expect(h.resolves).toContainEqual(expect.objectContaining({ types: ['election_flag'], resolvedBy: { by: 'user', userId: OFFICER } }));
    });

    it('a change that leaves the next step in the past keeps the flag', async () => {
        seed({ government_elections: [electionRow({ status: 'Candidacy', candidacy_end: iso(Date.now() - HOUR), flag_reason: 'missed' })] });
        await updateElection(42, { votingEnd: iso(Date.now() + 2 * DAY) }, ORG, OFFICER);
        expect(election().flag_reason).toBe('missed');
        expect(h.resolves).toEqual([]);
    });

    it('refuses a window already passed, one in the past, and one out of order', async () => {
        seed({ government_elections: [electionRow({ status: 'Voting', candidacy_end: iso(Date.now() - DAY), voting_end: iso(Date.now() + DAY) })] });
        await expect(updateElection(42, { candidacyEnd: iso(Date.now() + HOUR) }, ORG, OFFICER)).rejects.toThrow('Only the windows still ahead can be changed.');
        await expect(updateElection(42, { votingEnd: iso(Date.now() - HOUR) }, ORG, OFFICER)).rejects.toThrow('A new time has to be in the future.');
        seed({ government_elections: [electionRow({ status: 'Draft' })] });
        await expect(updateElection(42, { candidacyStart: iso(Date.now() + 2 * DAY), candidacyEnd: iso(Date.now() + DAY) }, ORG, OFFICER)).rejects.toThrow('Those times are out of order.');
        expect(election().candidacy_start).toBeNull();
    });

    it('an extension of nominations that the clock\'s close overtakes is refused, and nothing moves', async () => {
        // The officer read nominations open; the clock closed them before the write. Landing the
        // extension would leave nominations shut and only push voting back.
        const end = iso(Date.now() + MIN);
        // Voting runs at least the electorate's window after the new close of nominations.
        seed({ government_elections: [electionRow({ status: 'Candidacy', candidacy_end: end, voting_end: iso(Date.now() + 2 * DAY) })] });
        h.db.beforeWrite = (call) => {
            if (call.patch && 'candidacy_end' in call.patch) {
                Object.assign(election(), { nominations_closed_at: iso(Date.now()), nominations_closed_by: 'system:government_windows' });
            }
        };
        await expect(updateElection(42, { candidacyEnd: iso(Date.now() + 3 * HOUR) }, ORG, OFFICER))
            .rejects.toThrow('This election has moved on. Reload to see where it is.');
        expect(election().candidacy_end).toBe(end);
    });

    it('a schedule change that a flag overtakes is refused, and the flag stays for a person', async () => {
        // The officer read no flag; the clock flagged too_few_candidates before the write. Landing the
        // extension would reopen nominations on an election the clock will never move again.
        const end = iso(Date.now() + MIN);
        // Voting runs at least the electorate's window after the new close of nominations.
        seed({ government_elections: [electionRow({ status: 'Candidacy', candidacy_end: end, voting_end: iso(Date.now() + 2 * DAY) })] });
        h.db.beforeWrite = (call) => {
            if (call.patch && 'candidacy_end' in call.patch) Object.assign(election(), { flag_reason: 'too_few_candidates', flagged_at: iso(Date.now()) });
        };
        await expect(updateElection(42, { candidacyEnd: iso(Date.now() + 3 * HOUR) }, ORG, OFFICER))
            .rejects.toThrow('This election has moved on. Reload to see where it is.');
        expect(election()).toMatchObject({ candidacy_end: end, flag_reason: 'too_few_candidates' });
        expect(h.resolves).toEqual([]);
    });

    it('re-sending a stored window unchanged is not a change', async () => {
        const past = iso(Date.now() - DAY);
        seed({ government_elections: [electionRow({ status: 'Voting', candidacy_end: past, voting_end: iso(Date.now() + DAY) })] });
        await updateElection(42, { candidacyEnd: past.replace('Z', '+00:00'), title: 'Renamed' }, ORG, OFFICER);
        expect(election().title).toBe('Renamed');
    });

    it('create checks the windows and that the seats fit the office', async () => {
        seed({ government_elections: [] });
        await expect(createElection({ title: 'x', positionId: 7, userId: OFFICER, votingEnd: iso(Date.now() - HOUR) }, ORG, { id: OFFICER, permissions: ['gov:electoral_officer'] })).rejects.toThrow('A new time has to be in the future.');
        await expect(createElection({ title: 'x', positionId: 7, userId: OFFICER, maxWinners: 2 }, ORG, { id: OFFICER, permissions: ['gov:electoral_officer'] })).rejects.toThrow('This office has 1 seat. An election cannot fill more.');
        await createElection({ title: 'x', positionId: 7, userId: OFFICER, candidacyStart: iso(Date.now() + HOUR), candidacyEnd: iso(Date.now() + DAY), votingEnd: iso(Date.now() + 2 * DAY) }, ORG, { id: OFFICER, permissions: ['gov:electoral_officer'] });
        expect(h.db.tables.government_elections).toHaveLength(1);
    });
});

// -----------------------------------------------------------------------------
describe('candidacy and the ballot follow the stored windows', () => {
    it('declaring after nominations close, or into a runoff, is refused', async () => {
        seed({ government_elections: [electionRow({ status: 'Candidacy', candidacy_end: iso(Date.now() - MIN) })] });
        await expect(declareCandidacy(42, 101, null, ORG)).rejects.toThrow('Nominations have closed.');
        seed({ government_elections: [electionRow({ status: 'Candidacy', parent_election_id: 41 })] });
        await expect(declareCandidacy(42, 101, null, ORG)).rejects.toThrow("A runoff's candidates come from the count.");
        seed({ government_elections: [electionRow({ status: 'Candidacy', candidacy_end: iso(Date.now() + DAY) })], government_election_candidates: [] });
        await declareCandidacy(42, 101, null, ORG);
        expect(h.db.tables.government_election_candidates).toHaveLength(1);
    });

    it('withdrawing after the polls close is refused; withdrawing when not standing says so', async () => {
        seed({ government_elections: [electionRow({ status: 'Counting' })], government_election_candidates: [candidate(1, 101)] });
        await expect(withdrawCandidacy(42, 101, ORG)).rejects.toThrow('The polls have closed. You can no longer withdraw.');
        seed({ government_elections: [electionRow({ status: 'Voting' })], government_election_candidates: [candidate(1, 101)] });
        await expect(withdrawCandidacy(42, 102, ORG)).rejects.toThrow('You are not standing in this election.');
        await withdrawCandidacy(42, 101, ORG);
        expect(h.db.tables.government_election_candidates[0].withdrawn_at).not.toBeNull();
    });

    it('a vote after voting_end, or one the ballot trigger refuses, reads "Voting has closed."', async () => {
        seed({ government_elections: [electionRow({ status: 'Voting', voting_end: iso(Date.now() - MIN) })], government_election_candidates: [candidate(1, 101)] });
        await expect(castElectionVote(42, 101, [{ candidateId: 1 }], ORG)).rejects.toThrow('Voting has closed.');
        seed({ government_elections: [electionRow({ status: 'Voting' })], government_election_candidates: [candidate(1, 101)] });
        h.db.fail = (call) => (call.table === 'gov_cast_ballot' && call.verb === 'rpc' ? { code: 'P0001', message: 'polls_closed' } : null);
        await expect(castElectionVote(42, 101, [{ candidateId: 1 }], ORG)).rejects.toThrow('Voting has closed.');
    });

    it('a vote on an election whose polls have closed reads "Voting has closed.", and writes nothing', async () => {
        for (const status of ['Counting', 'Counted', 'Void', 'Runoff', 'Concluded']) {
            seed({ government_elections: [electionRow({ status })], government_election_candidates: [candidate(1, 101)] });
            await expect(castElectionVote(42, 101, [{ candidateId: 1 }], ORG), status).rejects.toThrow('Voting has closed.');
            expect(h.db.writes(), status).toEqual([]);
        }
        seed({ government_elections: [electionRow({ status: 'Candidacy' })], government_election_candidates: [candidate(1, 101)] });
        await expect(castElectionVote(42, 101, [{ candidateId: 1 }], ORG)).rejects.toThrow('Election is not in voting phase');
    });
});

// -----------------------------------------------------------------------------
describe('the state read', () => {
    it('answers hasVoted for the viewer on every opened poll, and hides counts until the count lands', async () => {
        seed({
            government_elections: [
                electionRow({ id: 42, status: 'Voting' }),
                electionRow({ id: 43, status: 'Counted' }),
                electionRow({ id: 44, status: 'Candidacy' }),
            ],
            government_election_candidates: [
                candidate(1, 101, { election_id: 42, vote_count: 5 }),
                candidate(2, 102, { election_id: 43, vote_count: 7, is_winner: true }),
            ],
            government_election_voter_registry: [{ id: 1, organization_id: ORG, election_id: 43, user_id: 101 }],
        });
        const list = await getElectionsState(ORG, 101);
        const by = new Map(list.map((e) => [e.id, e]));
        expect(by.get(42)?.hasVoted).toBe(false);
        expect(by.get(43)?.hasVoted).toBe(true);
        expect(by.get(44)?.hasVoted).toBeUndefined();
        expect(by.get(42)?.candidates?.[0].voteCount).toBeUndefined();
        expect(by.get(43)?.candidates?.[0].voteCount).toBe(7);
    });

    it('refuses to run without an org', async () => {
        await expect(getElectionsState('')).rejects.toThrow(/organizationId is required/);
    });

    it('lists the elections of an office that could still owe work (for the office delete)', async () => {
        seed({ government_elections: [
            electionRow({ id: 42, status: 'Counted' }),
            electionRow({ id: 43, status: 'Concluded' }),
            electionRow({ id: 44, status: 'Draft', position_id: 8 }),
            electionRow({ id: 45, status: 'Voting', organization_id: 'org-2' }),
        ] });
        expect(await listOpenElectionIdsForPosition(7, ORG)).toEqual([42]);
    });
});

// -----------------------------------------------------------------------------
describe('appointment records the term and counts live seats', () => {
    it('writes term_ends_at from the office, and a seat past its term does not fill the office', async () => {
        seed({ government_position_holders: [holder(500, 103, { term_ends_at: iso(Date.now() - DAY) })] });
        h.db.tables.government_positions[0].fill_method = 'Appointed';
        await appointPositionHolder({ positionId: 7, userId: 101, appointedById: OFFICER }, ORG, { id: OFFICER, permissions: ['gov:manage'] });
        const seat = h.db.tables.government_position_holders.find((x) => x.user_id === 101);
        expect(seat).toBeDefined();
        expect(Date.parse(String(seat?.term_ends_at))).toBeGreaterThan(Date.now() + 89 * DAY);
    });

    it('an office with no recorded term seats open-ended', async () => {
        seed({ government_positions: [office({ fill_method: 'Appointed', term_length_days: null })], government_position_holders: [] });
        await appointPositionHolder({ positionId: 7, userId: 101, appointedById: OFFICER }, ORG, { id: OFFICER, permissions: ['gov:manage'] });
        expect(h.db.tables.government_position_holders[0].term_ends_at).toBeNull();
    });

    it('a live seat still fills it', async () => {
        seed({ government_positions: [office({ fill_method: 'Appointed' })], government_position_holders: [holder(500, 103, { term_ends_at: iso(Date.now() + DAY) })] });
        await expect(appointPositionHolder({ positionId: 7, userId: 101, appointedById: OFFICER }, ORG, { id: OFFICER, permissions: ['gov:manage'] })).rejects.toThrow(/This office is full/);
    });
});
