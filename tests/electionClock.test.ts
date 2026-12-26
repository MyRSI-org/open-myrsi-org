import { describe, it, expect, beforeEach, vi } from 'vitest';
import { GOV_TEXT_MAX } from '../lib/db/government/textLimits';
import { makeElectionDb, electionRow, iso, type ElectionDb, type Row } from './fixtures/electionDb';
import type { NotifyInput, ResolveInput } from '../lib/db/notifications';
import type { GovTick, SweepLogEntry } from '../lib/sweeps';

// =============================================================================
// The election half of the Government clock (lib/db/government/electionClock.ts)
// =============================================================================
// "Election windows on a 5-minute clock that closes and COUNTS but never certifies or seats; a
// below-quorum vote recorded void; a stalled or pre-upgrade window flagged to the electoral
// officers … anything missed while off is flagged, never advanced."
//
// Every case drives tickElections against a row store that models PostgREST's max-rows cut,
// the conditional UPDATE read-back, the unique indexes and the 009 ballot trigger — so a guard
// that goes shows up as a wrong row, a second notice or a seat, never as a string in a file.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/electionDb').ElectionDb,
    notices: [] as Array<import('../lib/db/notifications').NotifyInput>,
    resolves: [] as Array<import('../lib/db/notifications').ResolveInput>,
    recipients: (() => [900, 901]) as (input: import('../lib/db/notifications').NotifyInput) => number[],
    onNotify: null as null | ((input: import('../lib/db/notifications').NotifyInput) => void),
    electorate: { count: 10, saturated: false } as { count: number; saturated: boolean } | Error,
    electorateReads: 0,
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
        getSystemRoles: async () => ({ client: { id: 3, name: 'Client' }, member: { id: 1, name: 'Member' } }),
    };
});

vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: NotifyInput) => {
        h.notices.push(input);
        h.onNotify?.(input);
        const recipientIds = h.recipients(input).filter((id) => !(input.excludeUserIds ?? []).includes(id));
        return { recipientIds, notificationIds: recipientIds.map((_, i) => i + 1) };
    }),
    resolveNotifications: vi.fn(async (input: ResolveInput) => { h.resolves.push(input); return 0; }),
}));

vi.mock('../lib/db/permissionHolders', () => ({
    usersHoldingPermission: vi.fn(async () => {
        h.electorateReads++;
        if (h.electorate instanceof Error) throw h.electorate;
        return h.electorate;
    }),
    HolderLookupUnavailable: class extends Error {},
}));

const { tickElections, countElection, decideCount } = await import('../lib/db/government/electionClock');

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// 12:10 UTC: past the hourly boundary, so a notice nobody could receive is not retried here.
const NOW = Date.parse('2026-09-23T12:10:00.000Z');

let orgSeq = 0;
let ORG = 'org-clock-0';
let logs: Array<Omit<SweepLogEntry, 'organizationId' | 'job'>> = [];

function tick(over: Partial<GovTick> = {}) {
    return tickElections({
        organizationId: ORG,
        job: 'government_windows',
        nowIso: iso(NOW),
        watchingSince: iso(NOW - DAY),
        firstWatchedAt: iso(NOW - 30 * DAY),
        deadlineMs: Date.now() + 60_000,
        log: (e) => logs.push(e),
        ...over,
    });
}

function seed(tables: Record<string, Row[]>): ElectionDb {
    h.db = makeElectionDb(tables);
    h.db.now = () => NOW;
    return h.db;
}

const election = (id = 42): Row => {
    const row = h.db.tables.government_elections.find((e) => e.id === id);
    if (!row) throw new Error(`no election ${id}`);
    return row;
};

const candidate = (id: number, userId: number, over: Row = {}): Row => ({
    id, organization_id: ORG, election_id: 42, user_id: userId, platform_statement: null,
    declared_at: iso(NOW - 3 * DAY), withdrawn_at: null, is_winner: false, vote_count: null, vote_percentage: null, ...over,
});

/** `n` voters each casting one ballot row for `candidateId` (registry + vote). */
function ballots(candidateId: number, n: number, electionId = 42, prefix = `v${candidateId}`): { votes: Row[]; registry: Row[] } {
    const votes: Row[] = [];
    const registry: Row[] = [];
    for (let i = 0; i < n; i++) {
        votes.push({ id: `${prefix}-${i}`, organization_id: ORG, election_id: electionId, voter_hash: `${prefix}-${i}`, candidate_id: candidateId, rank_order: null });
        registry.push({ id: `${prefix}-r${i}`, organization_id: ORG, election_id: electionId, user_id: 10_000 + registry.length + candidateId * 1000 + i });
    }
    return { votes, registry };
}

const notices = (type: string) => h.notices.filter((n) => n.type === type);
const outcomes = (recordId = '42') => logs.filter((l) => l.recordId === recordId).map((l) => l.outcome);

beforeEach(() => {
    ORG = `org-clock-${++orgSeq}`;
    logs = [];
    h.notices = [];
    h.resolves = [];
    h.recipients = () => [900, 901];
    h.onNotify = null;
    h.electorate = { count: 10, saturated: false };
    h.electorateReads = 0;
});

// -----------------------------------------------------------------------------
describe('the clock counts and never seats', () => {
    it('closes the polls at voting_end, counts, and stops at Counted: no holder row, no certify call', async () => {
        const a = ballots(1, 6);
        const b = ballots(2, 3);
        seed({
            government_elections: [electionRow({ organization_id: ORG, status: 'Voting', voting_end: iso(NOW - MIN), eligible_voter_count: 10 })],
            government_election_candidates: [candidate(1, 101), candidate(2, 102)],
            government_election_votes: [...a.votes, ...b.votes],
            government_election_voter_registry: [...a.registry, ...b.registry],
            government_position_holders: [],
        });

        const res = await tick();

        const e = election();
        expect(e.status).toBe('Counted');
        expect(e.count_outcome).toBe('elected');
        expect(e.polls_closed_by).toBe('system:government_windows');
        expect(e.total_votes_cast).toBe(9);
        expect(e.certified_at).toBeNull();
        expect(h.db.tables.government_election_candidates.find((c) => c.id === 1)?.is_winner).toBe(true);
        expect(h.db.tables.government_position_holders, 'the clock seated somebody').toEqual([]);
        expect(h.db.writes('government_position_holders')).toEqual([]);
        expect(h.db.calls.filter((c) => c.verb === 'rpc'), 'the clock called certification').toEqual([]);
        expect(res.changed).toBe(true);
        expect(outcomes()).toEqual(['advanced', 'counted', 'told']);
    });

    it('tells the electoral officers the count is ready — an action, candidates left out', async () => {
        const a = ballots(1, 2);
        seed({
            government_elections: [electionRow({ organization_id: ORG, status: 'Voting', voting_end: iso(NOW - MIN) })],
            government_election_candidates: [candidate(1, 101), candidate(2, 102, { withdrawn_at: iso(NOW - DAY) })],
            government_election_votes: a.votes,
            government_election_voter_registry: a.registry,
        });
        await tick();
        const told = notices('election_certify');
        expect(told).toHaveLength(1);
        expect(told[0]).toMatchObject({
            to: { permission: 'gov:electoral_officer' }, kind: 'action', category: 'work',
            source: 'government', sourceId: 'election:42', link: '?view=government&page=elections&election=42', excludeUserIds: [101],
        });
        expect(election().certify_told_at).toBe(iso(NOW));
        // Nothing about the count reaches the whole org.
        expect(h.notices.every((n) => !('permission' in n.to) || n.to.permission !== 'gov:view')).toBe(true);
    });

    it('a candidate whose withdrawal landed after the polls closed is left out of the ask too', async () => {
        const closed = NOW - HOUR;
        seed({
            government_elections: [electionRow({ organization_id: ORG, status: 'Counted', polls_closed_at: iso(closed), counted_at: iso(closed) })],
            government_election_candidates: [
                candidate(1, 101, { is_winner: true }),
                candidate(2, 102, { withdrawn_at: iso(closed + MIN) }),        // raced the close: the count saw them standing
                candidate(3, 103, { withdrawn_at: iso(closed - MIN) }),        // stood down in time
            ],
        });
        await tick();
        const told = notices('election_certify');
        expect(told).toHaveLength(1);
        expect(told[0].excludeUserIds).toEqual([101, 102]);
    });
});

// -----------------------------------------------------------------------------
describe('the windows open and close on their stored times', () => {
    // Candidacy opening is a bell row, no push, to everyone who may stand; nothing else.
    it('opens candidacy at candidacy_start, with one bell row to those who may stand and no push', async () => {
        seed({ government_elections: [electionRow({ organization_id: ORG, status: 'Draft', candidacy_start: iso(NOW - MIN) })] });
        await tick();
        expect(election().status).toBe('Candidacy');
        expect(election().candidacy_opened_at).toBe(iso(NOW));
        expect(election().candidacy_opened_by).toBe('system:government_windows');
        expect(h.notices).toEqual([expect.objectContaining({
            to: { permission: 'gov:participate' }, kind: 'fyi', category: 'org_business', type: 'election_candidacy_open',
            source: 'government', sourceId: 'election:42', link: '?view=government&page=elections&election=42', push: false,
        })]);
    });

    it('leaves an election with no stored time for its next step alone', async () => {
        seed({ government_elections: [
            electionRow({ id: 42, organization_id: ORG, status: 'Draft' }),
            electionRow({ id: 43, organization_id: ORG, status: 'Voting' }),
        ] });
        const res = await tick();
        expect(election(42).status).toBe('Draft');
        expect(election(43).status).toBe('Voting');
        expect(res.changed).toBe(false);
    });

    it('does not act before the time: a window still ahead is left', async () => {
        seed({ government_elections: [electionRow({ organization_id: ORG, status: 'Voting', voting_end: iso(NOW + MIN) })] });
        await tick();
        expect(election().status).toBe('Voting');
    });

    it('closes nominations at candidacy_end and opens voting only at GREATEST(candidacy_end, voting_start)', async () => {
        seed({
            government_elections: [electionRow({
                organization_id: ORG, status: 'Candidacy', min_voter_turnout_pct: 50,
                candidacy_end: iso(NOW - MIN), voting_start: iso(NOW + HOUR), voting_end: iso(NOW + DAY),
            })],
            government_election_candidates: [candidate(1, 101)],
        });
        await tick();
        expect(election().status).toBe('Candidacy');
        expect(election().nominations_closed_by).toBe('system:government_windows');
        expect(election().voting_opened_at).toBeNull();
        expect(notices('election_voting_open')).toEqual([]);
        // Nothing is snapshotted before the ballot opens: the electorate is whoever could vote THEN.
        expect(h.electorateReads).toBe(0);

        h.electorate = { count: 12, saturated: false };
        await tick({ nowIso: iso(NOW + HOUR + MIN) });
        expect(election().status).toBe('Voting');
        expect(election().eligible_voter_count).toBe(12);
        // Voting opening is its own step on the record: when, and that the clock did it.
        expect(election().voting_opened_at).toBe(iso(NOW + HOUR + MIN));
        expect(election().voting_opened_by).toBe('system:government_windows');
        const open = notices('election_voting_open');
        expect(open).toHaveLength(1);
        // Owed work, one action row per voter, pushed, linking the election's record.
        expect(open[0]).toMatchObject({ to: { permission: 'gov:participate' }, kind: 'action', category: 'work', sourceId: 'election:42', link: '?view=government&page=elections&election=42' });
        expect(open[0].push).not.toBe(false);
    });

    it('fewer than the minimum stood: the stated halt — flagged too_few_candidates, status unchanged, nothing opened', async () => {
        seed({
            government_elections: [electionRow({ organization_id: ORG, status: 'Candidacy', min_candidates: 2, candidacy_end: iso(NOW - MIN) })],
            government_election_candidates: [candidate(1, 101), candidate(2, 102, { withdrawn_at: iso(NOW - HOUR) })],
        });
        await tick();
        expect(election().status).toBe('Candidacy');
        expect(election().nominations_closed_at).toBeNull();
        expect(election().flag_reason).toBe('too_few_candidates');
        const flag = notices('election_flag');
        expect(flag).toHaveLength(1);
        expect(flag[0]).toMatchObject({ kind: 'action', push: false, to: { permission: 'gov:electoral_officer' }, sourceId: 'election:42', excludeUserIds: [101] });
    });
});

// -----------------------------------------------------------------------------
describe('flag, never advance', () => {
    const cases: Array<[string, Row]> = [
        ['a candidacy that should have opened', { status: 'Draft', candidacy_start: iso(NOW - 2 * DAY) }],
        ['nominations that should have closed', { status: 'Candidacy', candidacy_end: iso(NOW - 2 * DAY) }],
        ['polls that should have closed', { status: 'Voting', voting_end: iso(NOW - 2 * DAY) }],
    ];
    it.each(cases)('%s before the clock was watching is flagged missed and left where it is', async (_label, over) => {
        seed({
            government_elections: [electionRow({ organization_id: ORG, ...over })],
            government_election_candidates: [candidate(1, 101)],
        });
        await tick();
        expect(election().status).toBe(over.status);
        expect(election().flag_reason).toBe('missed');
        expect(election().polls_closed_at).toBeNull();
        expect(h.db.writes('government_election_candidates')).toEqual([]);
        expect(notices('election_flag')).toHaveLength(1);

        // A second tick changes nothing and tells nobody again.
        await tick({ nowIso: iso(NOW + 5 * MIN) });
        expect(election().status).toBe(over.status);
        expect(notices('election_flag')).toHaveLength(1);
        expect(outcomes().filter((o) => o === 'flagged')).toHaveLength(1);
    });

    it('a due time inside the watch is acted on (the control)', async () => {
        seed({ government_elections: [electionRow({ organization_id: ORG, status: 'Draft', candidacy_start: iso(NOW - HOUR) })] });
        await tick();
        expect(election().status).toBe('Candidacy');
        expect(election().flag_reason).toBeNull();
    });

    it('a flag stops the clock: a flag raised between the scan and the write is not overridden', async () => {
        seed({ government_elections: [electionRow({ organization_id: ORG, status: 'Draft', candidacy_start: iso(NOW - MIN) })] });
        let raced = false;
        h.db.beforeWrite = (call) => {
            if (!raced && call.table === 'government_elections' && call.patch?.status === 'Candidacy') {
                raced = true;
                election().flag_reason = 'missed';
            }
        };
        await tick();
        expect(election().status).toBe('Draft');
    });
});

// -----------------------------------------------------------------------------
describe('claim first, then act — the lease fails open', () => {
    it('the due predicate beats a racing extension: an extension that lands first means the polls stay open', async () => {
        const a = ballots(1, 3);
        seed({
            government_elections: [electionRow({ organization_id: ORG, status: 'Voting', voting_end: iso(NOW - MIN) })],
            government_election_candidates: [candidate(1, 101)],
            government_election_votes: a.votes,
            government_election_voter_registry: a.registry,
        });
        h.db.beforeWrite = (call) => {
            if (call.table === 'government_elections' && call.patch?.status === 'Counting') election().voting_end = iso(NOW + DAY);
        };
        await tick();
        expect(election().status).toBe('Voting');
        expect(election().counting_started_at).toBeNull();
        expect(h.db.calls.some((c) => c.table === 'government_election_votes')).toBe(false);
    });

    it('the due predicate beats a racing change of voting_start too: voting stays shut', async () => {
        seed({
            government_elections: [electionRow({ organization_id: ORG, status: 'Candidacy', nominations_closed_at: iso(NOW - HOUR), candidacy_end: iso(NOW - HOUR), voting_start: iso(NOW - MIN) })],
            government_election_candidates: [candidate(1, 101)],
        });
        h.db.beforeWrite = (call) => {
            if (call.table === 'government_elections' && call.patch?.status === 'Voting') election().voting_start = iso(NOW + DAY);
        };
        await tick();
        expect(election().status).toBe('Candidacy');
        expect(notices('election_voting_open')).toEqual([]);
    });

    it('two ticks at once (two replicas): one poll close, one count, one runoff, one notice, one line each', async () => {
        // A 3-3 tie for one seat with runoffs on.
        const a = ballots(1, 3);
        const b = ballots(2, 3);
        seed({
            government_elections: [electionRow({ organization_id: ORG, status: 'Voting', allow_runoff: true, voting_end: iso(NOW - MIN) })],
            government_election_candidates: [candidate(1, 101), candidate(2, 102), candidate(3, 103)],
            government_election_votes: [...a.votes, ...b.votes],
            government_election_voter_registry: [...a.registry, ...b.registry],
        });
        await Promise.all([tick(), tick()]);

        const parent = election();
        expect(parent.status).toBe('Runoff');
        expect(parent.count_outcome).toBe('runoff');
        const children = h.db.tables.government_elections.filter((e) => e.parent_election_id === 42);
        expect(children).toHaveLength(1);
        const child = children[0];
        expect(child.status).toBe('Draft');
        expect(child.flag_reason).toBe('runoff_unscheduled');
        // The clock never invents a schedule.
        expect([child.candidacy_start, child.candidacy_end, child.voting_start, child.voting_end].map((v) => v ?? null)).toEqual([null, null, null, null]);
        const seeded = h.db.tables.government_election_candidates.filter((c) => c.election_id === child.id).map((c) => c.user_id).sort();
        expect(seeded).toEqual([101, 102]);
        expect(outcomes().filter((o) => o === 'advanced')).toHaveLength(1);
        expect(outcomes().filter((o) => o === 'runoff')).toHaveLength(1);
        expect(notices('election_flag').filter((n) => n.sourceId === `election:${String(child.id)}`)).toHaveLength(1);
    });

    it.each([
        ['an ordinary title is kept whole', 'President 2956', 'President 2956 · Runoff'],
        ['the longest title stored before the bounds, spaces and all, is cut to one the database takes (075)', `  ${'\u{1F680}'.repeat(396)}  `, `${'\u{1F680}'.repeat(191)} · Runoff`],
    ])('a runoff is named for its parent: %s', async (_what, title, want) => {
        const [a, b] = [ballots(1, 3), ballots(2, 3)];
        seed({
            government_elections: [electionRow({ organization_id: ORG, title, status: 'Voting', allow_runoff: true, voting_end: iso(NOW - MIN) })],
            government_election_candidates: [candidate(1, 101), candidate(2, 102), candidate(3, 103)],
            government_election_votes: [...a.votes, ...b.votes],
            government_election_voter_registry: [...a.registry, ...b.registry],
        });
        await tick();
        const child = h.db.tables.government_elections.find((e) => e.parent_election_id === 42);
        expect(child?.title).toBe(want);
        expect([...want].length).toBeLessThanOrEqual(GOV_TEXT_MAX.title);
    });

    it('two ticks at once opening voting: one transition, one voting-open notice', async () => {
        seed({
            government_elections: [electionRow({ organization_id: ORG, status: 'Candidacy', candidacy_end: iso(NOW - MIN) })],
            government_election_candidates: [candidate(1, 101)],
        });
        await Promise.all([tick(), tick()]);
        expect(election().status).toBe('Voting');
        expect(notices('election_voting_open')).toHaveLength(1);
        expect(outcomes().filter((o) => o === 'advanced')).toHaveLength(2); // nominations closed, voting opened
    });

    it('a count re-run after a crash finds the runoff it already made (one runoff per parent)', async () => {
        const a = ballots(1, 3);
        const b = ballots(2, 3);
        seed({
            government_elections: [
                electionRow({ organization_id: ORG, status: 'Counting', allow_runoff: true, counting_started_at: iso(NOW - 20 * MIN), polls_closed_at: iso(NOW - 20 * MIN) }),
                // The first worker created the runoff and one seed, then died before landing the count.
                electionRow({ id: 77, organization_id: ORG, status: 'Draft', parent_election_id: 42, flag_reason: 'runoff_unscheduled', flagged_at: iso(NOW - 20 * MIN) }),
            ],
            government_election_candidates: [candidate(1, 101), candidate(2, 102), candidate(50, 101, { election_id: 77 })],
            government_election_votes: [...a.votes, ...b.votes],
            government_election_voter_registry: [...a.registry, ...b.registry],
        });
        await tick();
        expect(election().status).toBe('Runoff');
        expect(h.db.tables.government_elections.filter((e) => e.parent_election_id === 42).map((e) => e.id)).toEqual([77]);
        expect(h.db.tables.government_election_candidates.filter((c) => c.election_id === 77).map((c) => c.user_id).sort()).toEqual([101, 102]);
    });

    it('A runoff whose seeds sit past its 1,000th candidate row is read whole, so no seed is entered twice', async () => {
        const a = ballots(1, 3);
        const b = ballots(2, 3);
        // 1,100 rows first in id order, the two seeds after them: a read cut at 1,000 never sees the seeds.
        const filler = Array.from({ length: 1100 }, (_, i) => candidate(1000 + i, 20_000 + i, { election_id: 77 }));
        seed({
            government_elections: [
                electionRow({ organization_id: ORG, status: 'Counting', allow_runoff: true, counting_started_at: iso(NOW - 20 * MIN), polls_closed_at: iso(NOW - 20 * MIN) }),
                electionRow({ id: 77, organization_id: ORG, status: 'Draft', parent_election_id: 42, flag_reason: 'runoff_unscheduled', flagged_at: iso(NOW - 20 * MIN) }),
            ],
            government_election_candidates: [candidate(1, 101), candidate(2, 102), ...filler, candidate(5000, 101, { election_id: 77 }), candidate(5001, 102, { election_id: 77 })],
            government_election_votes: [...a.votes, ...b.votes],
            government_election_voter_registry: [...a.registry, ...b.registry],
        });
        await tick();
        expect(election().status).toBe('Runoff');
        expect(h.db.writes('government_election_candidates').filter((c) => c.verb === 'insert')).toEqual([]);
    });

    it('a count whose claim was taken over writes nothing when it lands late', async () => {
        const a = ballots(1, 2);
        seed({
            government_elections: [electionRow({ organization_id: ORG, status: 'Counting', counting_started_at: iso(NOW - MIN), polls_closed_at: iso(NOW - MIN) })],
            government_election_candidates: [candidate(1, 101)],
            government_election_votes: a.votes,
            government_election_voter_registry: a.registry,
        });
        h.db.beforeWrite = (call) => {
            if (call.table === 'government_elections' && call.patch?.count_outcome) election().counting_started_at = iso(NOW + 1);
        };
        const res = await countElection({ organizationId: ORG, nowIso: iso(NOW), actor: 'system:government_windows', mode: 'clock' }, 42, iso(NOW - MIN));
        expect(res).toBeNull();
        expect(election().status).toBe('Counting');
        expect(h.notices).toEqual([]);
    });
});

// -----------------------------------------------------------------------------
describe('quorum fails closed', () => {
    it('an electorate that cannot be counted does not open voting; after the grace it is flagged electorate_unknown', async () => {
        seed({
            government_elections: [electionRow({ organization_id: ORG, status: 'Candidacy', min_voter_turnout_pct: 40, candidacy_end: iso(NOW - MIN) })],
            government_election_candidates: [candidate(1, 101)],
        });
        h.electorate = new Error('permissions read failed');
        await tick();
        expect(election().status).toBe('Candidacy');
        expect(election().flag_reason).toBeNull();

        await tick({ nowIso: iso(NOW + 20 * MIN) });
        expect(election().status).toBe('Candidacy');
        expect(election().flag_reason).toBe('electorate_unknown');
        expect(notices('election_voting_open')).toEqual([]);
    });

    it('a saturated electorate is unknown too', async () => {
        seed({
            government_elections: [electionRow({ organization_id: ORG, status: 'Candidacy', min_voter_turnout_pct: 40, candidacy_end: iso(NOW - 30 * MIN) })],
            government_election_candidates: [candidate(1, 101)],
        });
        h.electorate = { count: 2000, saturated: true };
        await tick();
        expect(election().status).toBe('Candidacy');
        expect(election().flag_reason).toBe('electorate_unknown');
    });

    it('without a turnout rule an unknown electorate does not hold voting up', async () => {
        seed({
            government_elections: [electionRow({ organization_id: ORG, status: 'Candidacy', candidacy_end: iso(NOW - MIN) })],
            government_election_candidates: [candidate(1, 101)],
        });
        h.electorate = new Error('permissions read failed');
        await tick();
        expect(election().status).toBe('Voting');
        expect(election().eligible_voter_count).toBeNull();
    });

    it('below the quorum the count is Void no_quorum, seats nobody and asks nobody to certify', async () => {
        const a = ballots(1, 1);
        seed({
            government_elections: [electionRow({ organization_id: ORG, status: 'Voting', min_voter_turnout_pct: 50, eligible_voter_count: 10, voting_end: iso(NOW - MIN) })],
            government_election_candidates: [candidate(1, 101)],
            government_election_votes: a.votes,
            government_election_voter_registry: a.registry,
        });
        await tick();
        expect(election().status).toBe('Void');
        expect(election().count_outcome).toBe('no_quorum');
        expect(String(election().conclusion_reason)).toBe('Turnout was 10.0%. The quorum is 50%.');
        expect(h.db.tables.government_election_candidates[0].is_winner).toBe(false);
        expect(notices('election_certify')).toEqual([]);
        const v = notices('election_void');
        expect(v).toHaveLength(1);
        expect(v[0]).toMatchObject({ to: { permission: 'gov:electoral_officer' }, kind: 'fyi', category: 'org_business' });
    });

    it('a turnout rule with no electorate on record flags the count, never passes it', async () => {
        const a = ballots(1, 5);
        seed({
            government_elections: [electionRow({ organization_id: ORG, status: 'Voting', min_voter_turnout_pct: 10, eligible_voter_count: null, voting_end: iso(NOW - MIN) })],
            government_election_candidates: [candidate(1, 101)],
            government_election_votes: a.votes,
            government_election_voter_registry: a.registry,
        });
        await tick();
        expect(election().status).toBe('Counting');
        expect(election().flag_reason).toBe('electorate_unknown');
        expect(election().count_outcome).toBeNull();
    });
});

// -----------------------------------------------------------------------------
describe('the count reads exactly', () => {
    it('counts 1,500 approval rows exactly past the 1,000-row cut', async () => {
        // 500 voters × 3 approvals = 1,500 rows: 1 on every ballot, 2 on 450, 3 on 350, 4 on 200.
        const votes: Row[] = [];
        const registry: Row[] = [];
        for (let i = 0; i < 500; i++) {
            const picks = [1, i < 450 ? 2 : 4, i < 300 ? 3 : (i < 450 ? 4 : 3)];
            for (const c of picks) votes.push({ id: `b${i}-${c}`, organization_id: ORG, election_id: 42, voter_hash: `h${i}`, candidate_id: c, rank_order: null });
            registry.push({ id: `r${i}`, organization_id: ORG, election_id: 42, user_id: 20_000 + i });
        }
        const truth = new Map<number, number>();
        for (const v of votes) truth.set(Number(v.candidate_id), (truth.get(Number(v.candidate_id)) ?? 0) + 1);
        expect(votes.length).toBe(1500);
        seed({
            government_elections: [electionRow({ organization_id: ORG, status: 'Voting', election_type: 'Approval', max_winners: 2, voting_end: iso(NOW - MIN) })],
            government_election_candidates: [candidate(1, 101), candidate(2, 102), candidate(3, 103), candidate(4, 104)],
            government_election_votes: votes,
            government_election_voter_registry: registry,
        });
        await tick();
        for (const c of h.db.tables.government_election_candidates) {
            expect(c.vote_count, `candidate ${String(c.id)}`).toBe(truth.get(Number(c.id)) ?? null);
        }
        expect(election().total_votes_cast).toBe(500);
        // The ballots were paged, org-scoped.
        const reads = h.db.calls.filter((c) => c.table === 'government_election_votes' && !c.head);
        expect(reads.length).toBeGreaterThan(1);
        expect(reads.every((c) => c.range !== null && c.preds.some((p) => p.col === 'organization_id' && p.val === ORG))).toBe(true);
    });

    it('a ballot read that fails keeps the claim; the resumed count is flagged count_failed after the grace', async () => {
        const a = ballots(1, 2);
        seed({
            government_elections: [electionRow({ organization_id: ORG, status: 'Voting', voting_end: iso(NOW - MIN) })],
            government_election_candidates: [candidate(1, 101)],
            government_election_votes: a.votes,
            government_election_voter_registry: a.registry,
        });
        h.db.fail = (call) => (call.table === 'government_election_votes' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        await tick();
        expect(election().status).toBe('Counting');
        expect(election().flag_reason).toBeNull();
        expect(outcomes()).toContain('failed');

        // Picked up again past COUNT_RESUME_SECONDS and past the grace: flagged, never passed.
        await tick({ nowIso: iso(NOW + 16 * MIN) });
        expect(election().status).toBe('Counting');
        expect(election().flag_reason).toBe('count_failed');

        // Once reads work, a stale claim that is not flagged lands.
        election().flag_reason = null;
        h.db.fail = () => null;
        await tick({ nowIso: iso(NOW + 30 * MIN) });
        expect(election().status).toBe('Counted');
    });
});

// -----------------------------------------------------------------------------
describe('the told stamps', () => {
    it('nobody to tell: the stamp stays empty, told_nobody is logged, and it waits for the hourly retry', async () => {
        seed({ government_elections: [electionRow({ organization_id: ORG, status: 'Candidacy', min_candidates: 2, candidacy_end: iso(NOW - MIN) })] });
        h.recipients = () => [];
        await tick();
        expect(election().flag_reason).toBe('too_few_candidates');
        expect(election().flag_told_at).toBeNull();
        expect(outcomes()).toContain('told_nobody');

        const before = h.notices.length;
        await tick({ nowIso: iso(NOW + 5 * MIN) });
        expect(h.notices.length, 'retried before the hour').toBe(before);

        h.recipients = () => [900];
        await tick({ nowIso: '2026-09-23T13:02:00.000Z' });
        expect(notices('election_flag').length).toBe(2);
        expect(election().flag_told_at).toBe('2026-09-23T13:02:00.000Z');
    });

    it('a notice another worker already claimed is not sent twice', async () => {
        seed({ government_elections: [electionRow({ organization_id: ORG, status: 'Draft', flag_reason: 'missed', flagged_at: iso(NOW - MIN) })] });
        // The rival's claim lands between this tick's scan and its claim.
        h.db.beforeWrite = (call) => {
            if (call.patch && 'flag_told_at' in call.patch && call.patch.flag_told_at !== null) election().flag_told_at = iso(NOW - 1000);
        };
        await tick();
        expect(notices('election_flag')).toEqual([]);
        expect(election().flag_told_at).toBe(iso(NOW - 1000));
    });

    // A notice that throws waits for the hourly retry as one nobody could receive does, so the log says `failed` once an
    // hour, not every five minutes. Mutant: drop the hold in tellOne's catch and the 12:15 tick tries (and logs `failed`)
    // again.
    it('a notice that throws is un-claimed and retried on the hourly retry, not every tick', async () => {
        seed({ government_elections: [electionRow({ organization_id: ORG, status: 'Candidacy', min_candidates: 2, candidacy_end: iso(NOW - MIN) })] });
        let tries = 0;
        h.onNotify = () => { tries++; if (tries === 1) throw new Error('spine down'); };
        await tick();
        expect(election().flag_told_at).toBeNull();
        expect(outcomes().filter((o) => o === 'failed')).toHaveLength(1);
        await tick({ nowIso: iso(NOW + 5 * MIN) });
        expect(tries, 'retried before the hour').toBe(1);
        expect(election().flag_told_at).toBeNull();
        expect(outcomes().filter((o) => o === 'failed')).toHaveLength(1);
        await tick({ nowIso: '2026-09-23T13:02:00.000Z' });
        expect(tries).toBe(2);
        expect(election().flag_told_at).toBe('2026-09-23T13:02:00.000Z');
    });

    it('a flag cleared between the claim and the write: the late rows are resolved, not left as badges', async () => {
        seed({ government_elections: [electionRow({ organization_id: ORG, status: 'Candidacy', min_candidates: 2, candidacy_end: iso(NOW - MIN) })] });
        h.onNotify = (input) => { if (input.type === 'election_flag') { election().flag_reason = null; election().flag_told_at = null; } };
        await tick();
        expect(h.resolves).toContainEqual(expect.objectContaining({
            source: 'government', sourceId: 'election:42', scope: 'group', types: ['election_flag'],
            resolvedBy: { by: 'system', reason: 'completed' },
        }));
    });

    it('re-tells a flag whose stamp was cleared (Government switched off and on)', async () => {
        seed({ government_elections: [electionRow({ organization_id: ORG, status: 'Draft', flag_reason: 'missed', flagged_at: iso(NOW - 3 * DAY), flag_told_at: null })] });
        await tick({ watchingSince: iso(NOW) });
        expect(notices('election_flag')).toHaveLength(1);
        expect(election().flag_told_at).toBe(iso(NOW));
    });
});

// -----------------------------------------------------------------------------
describe('the tick contract', () => {
    it('refuses to run without an org', async () => {
        await expect(tick({ organizationId: '' })).rejects.toThrow(/organizationId is required/);
    });

    it('starts nothing past the soft deadline, and says so', async () => {
        seed({ government_elections: [electionRow({ organization_id: ORG, status: 'Draft', candidacy_start: iso(NOW - MIN) })] });
        const res = await tick({ deadlineMs: 0 });
        expect(election().status).toBe('Draft');
        expect(res.changed).toBe(false);
        expect(logs.map((l) => l.outcome)).toEqual(['deferred']);
    });

    it('only this org: another org\'s due election is not touched', async () => {
        seed({ government_elections: [electionRow({ organization_id: 'org-other', status: 'Draft', candidacy_start: iso(NOW - MIN) })] });
        await tick();
        expect(election().status).toBe('Draft');
    });

    // 16.0.6: one probe before the seven scans (tests/govClockDueProbe.test.ts holds them to one definition).
    it('an idle org costs one read (was seven): the probe, and no scan', async () => {
        seed({
            government_elections: [
                electionRow({ id: 42, organization_id: ORG, status: 'Draft', candidacy_start: iso(NOW + HOUR) }),
                electionRow({ id: 43, organization_id: ORG, status: 'Voting', voting_end: iso(NOW + DAY) }),
                electionRow({ id: 44, organization_id: ORG, status: 'Counted', certify_told_at: iso(NOW - DAY) }),
                electionRow({ id: 45, organization_id: 'org-other', status: 'Draft', candidacy_start: iso(NOW - MIN) }),
            ],
        });
        await expect(tick()).resolves.toEqual({ changed: false });
        const reads = h.db.calls.filter((c) => c.table === 'government_elections');
        expect(reads).toHaveLength(1);
        expect(reads[0]).toMatchObject({ verb: 'select', columns: 'id', limit: 1 });
        expect(logs).toEqual([]);
    });

    it('a Candidacy election parked with voting ahead does not keep the probe true (the voting rule is in SQL)', async () => {
        seed({ government_elections: [electionRow({ organization_id: ORG, status: 'Candidacy', candidacy_end: iso(NOW - HOUR), nominations_closed_at: iso(NOW - HOUR), voting_start: iso(NOW + DAY) })] });
        await tick();
        expect(h.db.calls.filter((c) => c.table === 'government_elections')).toHaveLength(1);
        expect(election().status).toBe('Candidacy');
        // Its voting_start comes: the probe finds it and the clock opens voting on time.
        await tick({ nowIso: iso(NOW + DAY) });
        expect(election().status).toBe('Voting');
    });

    it('a probe that cannot be read scans as before: a due election still moves', async () => {
        seed({ government_elections: [electionRow({ organization_id: ORG, status: 'Draft', candidacy_start: iso(NOW - MIN) })] });
        h.db.fail = (call) => (call.table === 'government_elections' && call.columns === 'id' && call.limit === 1 ? { code: 'PGRST000', message: 'down' } : null);
        await tick();
        expect(election().status).toBe('Candidacy');
        expect(h.db.calls.filter((c) => c.table === 'government_elections' && c.verb === 'select').length).toBeGreaterThan(1);
    });

    it('one record failing does not stop the next', async () => {
        seed({
            government_elections: [
                electionRow({ id: 42, organization_id: ORG, status: 'Candidacy', candidacy_end: iso(NOW - 2 * MIN) }),
                electionRow({ id: 43, organization_id: ORG, status: 'Draft', candidacy_start: iso(NOW - MIN) }),
            ],
        });
        h.db.fail = (call) => (call.table === 'government_election_candidates' && call.head ? { code: 'XX000', message: 'boom' } : null);
        await tick();
        expect(outcomes('42')).toContain('failed');
        expect(election(43).status).toBe('Candidacy');
    });
});

// -----------------------------------------------------------------------------
describe('decideCount —, test by test, in order', () => {
    const base = {
        electionType: 'SimpleMajority', minCandidates: 1, maxWinners: 1, turnoutPct: null, thresholdPct: null,
        allowRunoff: false, runoffTopN: 2, eligibleVoters: 10, voters: 5, standing: 2, withdrawn: new Set<number>(),
    };
    const rows = (spec: Record<number, number>) => Object.entries(spec).flatMap(([c, n]) =>
        Array.from({ length: n }, (_, i) => ({ candidate_id: Number(c), rank_order: null, voter_hash: `${c}-${i}` })));

    it('too few stood ⇒ Void inconclusive, before anything else', () => {
        const d = decideCount({ ...base, standing: 1, minCandidates: 2, turnoutPct: 90, ballots: rows({ 1: 1 }) });
        expect(d).toMatchObject({ kind: 'result', status: 'Void', outcome: 'inconclusive' });
    });
    it('no ballots ⇒ Void no_votes', () => {
        expect(decideCount({ ...base, voters: 0, ballots: [] })).toMatchObject({ status: 'Void', outcome: 'no_votes' });
    });
    it('every ballot for a withdrawn candidate ⇒ Void no_votes', () => {
        expect(decideCount({ ...base, ballots: rows({ 1: 3 }), withdrawn: new Set([1]) })).toMatchObject({ status: 'Void', outcome: 'no_votes' });
    });
    it('threshold missed with runoffs off ⇒ Void inconclusive; on ⇒ Runoff with the top two', () => {
        const ballots = rows({ 1: 4, 2: 3, 3: 3 });
        expect(decideCount({ ...base, standing: 3, thresholdPct: 50, ballots })).toMatchObject({ status: 'Void', outcome: 'inconclusive' });
        const r = decideCount({ ...base, standing: 3, thresholdPct: 50, allowRunoff: true, ballots });
        expect(r).toMatchObject({ status: 'Runoff', outcome: 'runoff' });
        if (r.kind === 'result') expect([...r.runoffSeeds].sort()).toEqual([1, 2]);
    });
    it('a tie at the cut ⇒ Void tie with runoffs off', () => {
        expect(decideCount({ ...base, ballots: rows({ 1: 3, 2: 3 }) })).toMatchObject({ status: 'Void', outcome: 'tie' });
    });
    it('a clean winner ⇒ Counted elected (waiting for a person)', () => {
        expect(decideCount({ ...base, ballots: rows({ 1: 3, 2: 2 }) })).toMatchObject({ status: 'Counted', outcome: 'elected', reason: null });
    });
});
