import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeElectionDb, electionRow, type Row } from './fixtures/electionDb';
import { makeGovDb } from './fixtures/govClockDb';
import type { NotifyInput, ResolveInput } from '../lib/db/notifications';
import type { GovTick } from '../lib/sweeps';

// =============================================================================
// "Voting is open" is owed work, and EVERY way a vote ends closes it
// =============================================================================
// An election, a bill and a motion opening their vote write one ACTION row per voter (source `government`, subject
// `election:` / `bill:` / `motion:`). A voter's own cast resolves THEIR row (`user:<id>`, scope self) and nobody else's; the
// vote ending resolves everybody's (`system:<reason>`, scope group), by every path:
//   election  the polls close (a person's advance, the clock's tick), the polls' time passing unwatched (flagged: expired),
//             cancel, void, and the cancellation of its contest by a restructure or an abolished office
//             (closeElectionWork); bill the conclusion, a veto; motion the button's close, the clock's close, a flag
//             after its time ran out unwatched (expired), a cancel. A row left open by a missed path is a permanent
//             badge. The spine is modelled here (rows + the resolve's own matching: org, source, open actions,
//             subject, the self recipient, the row types); the writers run for real. Realtime: a ballot emits nothing
//             on the staff channel; a bill or motion vote emits its record's id.

const h = vi.hoisted(() => ({
    db: null as unknown as { client: { from: (t: string) => unknown; rpc: (fn: string, a: Record<string, unknown>) => Promise<unknown> }; tables: Record<string, Array<Record<string, unknown>>> },
    rows: [] as Array<{ id: number; user_id: number; kind: string; source: string | null; source_id: string | null; type: string; resolved_at: string | null; resolved_by: string | null }>,
    holders: {} as Record<string, number[]>,
    broadcasts: [] as Array<{ event: string; payload: unknown }>,
    resolveInputs: [] as ResolveInput[],
    /** notify() writes its rows, then a later chunk fails and it throws (the spine's real failure shape). */
    notifyThrowsAfterWrite: false,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Record<string, unknown>) => h.db.client.rpc(fn, a) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: vi.fn(async (_org: string, event: string, payload: unknown) => { h.broadcasts.push({ event, payload }); }),
        getSystemRoles: async () => ({ client: { id: 9, name: 'Client' } }),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: NotifyInput) => {
        const to = input.to as { users?: number[]; permission?: string };
        const ids = to.users ?? h.holders[to.permission ?? ''] ?? [];
        for (const user_id of ids) {
            h.rows.push({ id: h.rows.length + 1, user_id, kind: input.kind, source: input.source ?? null, source_id: input.sourceId ?? null, type: input.type, resolved_at: null, resolved_by: null });
        }
        if (h.notifyThrowsAfterWrite) throw new Error('a later insert chunk failed');
        return { recipientIds: ids, notificationIds: [] };
    }),
    // The spine's own matching (lib/db/notifications.ts resolveNotifications): open ACTION rows of the source, the subject,
    // the one recipient for scope self, the named row types.
    resolveNotifications: vi.fn(async (input: ResolveInput) => {
        h.resolveInputs.push(input);
        let n = 0;
        for (const r of h.rows) {
            if (r.kind !== 'action' || r.resolved_at !== null || r.source !== input.source) continue;
            if (input.sourceId !== undefined && r.source_id !== input.sourceId) continue;
            if (input.scope === 'self' && r.user_id !== input.userId) continue;
            if (input.types && !input.types.includes(r.type)) continue;
            if (input.excludeTypes && input.excludeTypes.includes(r.type)) continue;
            r.resolved_at = new Date().toISOString();
            r.resolved_by = input.resolvedBy.by === 'user' ? `user:${input.resolvedBy.userId}` : `system:${input.resolvedBy.reason}`;
            n += 1;
        }
        return n;
    }),
}));
vi.mock('../lib/db/permissionHolders', () => ({
    usersHoldingPermission: vi.fn(async (_org: string, permission: string, opts?: { countOnly?: boolean }) => {
        const ids = h.holders[permission] ?? [];
        return opts?.countOnly ? { count: ids.length, saturated: false } : { ids, saturated: false };
    }),
}));

const elections = await import('../lib/db/government/elections');
const legislation = await import('../lib/db/government/legislation');
const { tickElections } = await import('../lib/db/government/electionClock');
const { tickMotions, tickTerms } = await import('../lib/db/government/govClock');
const notices = await import('../lib/db/government/notices');
const { deleteGovernmentPosition, resignOffice } = await import('../lib/db/government/abolish');
const { removePositionHolder, updateGovernmentPosition } = await import('../lib/db/government/structure');

const ORG = 'org-1';
const NOW = Date.now();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();
const VOTERS = [101, 102, 103];
const OFFICER = { id: 7, permissions: ['gov:view', 'gov:participate', 'gov:electoral_officer', 'gov:manage', 'gov:admin'] };

const open = (subject: string) => h.rows.filter((r) => r.source_id === subject && r.resolved_at === null).map((r) => r.user_id).sort();
const resolvedAs = (subject: string) => h.rows.filter((r) => r.source_id === subject).map((r) => [r.user_id, r.resolved_by]);
const tick = (over: Partial<GovTick> = {}): GovTick => ({
    organizationId: ORG, job: 'government_windows', nowIso: iso(NOW), watchingSince: iso(NOW - DAY), firstWatchedAt: iso(NOW - 90 * DAY),
    deadlineMs: Date.now() + 60_000, log: () => undefined, ...over,
});

beforeEach(() => {
    h.rows = [];
    h.broadcasts = [];
    h.resolveInputs = [];
    h.notifyThrowsAfterWrite = false;
    h.holders = { 'gov:participate': [...VOTERS], 'gov:view': [...VOTERS, 104] };
});

// ── Elections ──────────────────────────────────────────────────────────────────────────────────────

function seedElection(over: Row = {}): void {
    const db = makeElectionDb({
        users: [7, ...VOTERS].map((id) => ({ id, organization_id: ORG, role_id: 1, deleted_at: null })),
        government_positions: [{ id: 9, organization_id: ORG, name: 'Chair', fill_method: 'Elected', max_holders: 1, archived_at: null, permissions_granted: [] }],
        government_elections: [electionRow({ id: 42, organization_id: ORG, position_id: 9, status: 'Voting', voting_opened_at: iso(NOW - HOUR), ...over })],
        government_election_candidates: [{ id: 1, organization_id: ORG, election_id: 42, user_id: 101, platform_statement: null, withdrawn_at: null }],
        government_election_votes: [],
        government_election_voter_registry: [],
        government_position_holders: [],
        government_legislation_votes: [], government_orders: [], government_motions: [], government_legislation: [],
    });
    h.db = db as unknown as typeof h.db;
}

async function openElectionVote(): Promise<void> {
    await notices.noticeElectionVotingOpen(ORG, 42);
    expect(open('election:42')).toEqual(VOTERS);
}

describe('an election\'s owed votes', () => {
    it('a voter\'s cast clears THEIR row only, as themselves; a changed ballot finds it already cleared', async () => {
        seedElection();
        await openElectionVote();
        await elections.castElectionVote(42, 102, [{ candidateId: 1 }], ORG);
        expect(open('election:42')).toEqual([101, 103]);
        expect(resolvedAs('election:42')).toContainEqual([102, 'user:102']);
        await elections.castElectionVote(42, 102, [{ candidateId: 1 }], ORG);
        expect(open('election:42')).toEqual([101, 103]);
    });

    it('a ballot emits NOTHING on the channel (the moment of a cast is not broadcast)', async () => {
        seedElection();
        await elections.castElectionVote(42, 103, [{ candidateId: 1 }], ORG);
        expect(h.broadcasts).toEqual([]);
    });

    it('the polls closed by a person (advance) close everybody\'s row as the system\'s', async () => {
        seedElection();
        await openElectionVote();
        // Before the scheduled close only a government administrator closes the polls by hand.
        await elections.advanceElection(42, ORG, 7, { id: 7, permissions: ['gov:admin', 'gov:electoral_officer'] });
        expect(open('election:42')).toEqual([]);
        expect(new Set(resolvedAs('election:42').map(([, by]) => by))).toEqual(new Set(['system:closed']));
    });

    it('the polls closed by the clock close them too', async () => {
        seedElection({ voting_end: iso(NOW - 60_000) });
        await openElectionVote();
        await tickElections(tick());
        expect(open('election:42')).toEqual([]);
    });

    it('polls whose close time passed unwatched are flagged, and the owed votes end as expired', async () => {
        seedElection({ voting_end: iso(NOW - 2 * DAY) });
        await openElectionVote();
        await tickElections(tick());
        expect(open('election:42')).toEqual([]);
        expect(new Set(resolvedAs('election:42').map(([, by]) => by))).toEqual(new Set(['system:expired']));
    });

    it('a cancel closes the votes as the system\'s (cancelled), whoever cancels', async () => {
        seedElection();
        await openElectionVote();
        await elections.castElectionVote(42, 101, [{ candidateId: 1 }], ORG);
        await elections.cancelElection(42, 7, 'Called in error.', ORG);
        expect(open('election:42')).toEqual([]);
        expect(resolvedAs('election:42')).toEqual([[101, 'user:101'], [102, 'system:cancelled'], [103, 'system:cancelled']]);
    });

    it('a void closes anything still open (the count\'s own rows and any vote row)', async () => {
        seedElection({ status: 'Counted', polls_closed_at: iso(NOW - HOUR) });
        // A vote row a failed close left open (the spine's resolve is best-effort), beside the count's own row.
        h.rows.push({ id: 900, user_id: 102, kind: 'action', source: 'government', source_id: 'election:42', type: 'election_voting_open', resolved_at: null, resolved_by: null });
        h.rows.push({ id: 901, user_id: 7, kind: 'action', source: 'government', source_id: 'election:42', type: 'election_certify', resolved_at: null, resolved_by: null });
        await elections.voidElection(42, 7, 'Winner left.', ORG);
        expect(open('election:42')).toEqual([]);
    });

    it('closeElectionWork (a restructure\'s or an abolished office\'s cancelled contests) closes every row about the election', async () => {
        seedElection();
        await openElectionVote();
        await elections.closeElectionWork(ORG, [42], 'cancelled');
        expect(open('election:42')).toEqual([]);
        expect(new Set(resolvedAs('election:42').map(([, by]) => by))).toEqual(new Set(['system:cancelled']));
    });

    it('an office abolished closes the work of its contests not yet at the vote', async () => {
        seedElection({ status: 'Candidacy' });
        // An owed row about the Candidacy election (an officer's flag, say).
        h.rows.push({ id: 900, user_id: 7, kind: 'action', source: 'government', source_id: 'election:42', type: 'election_flag', resolved_at: null, resolved_by: null });
        // The office was used (an old seat), so it is archived and its Candidacy election cancelled.
        h.db.tables.government_position_holders.push({ id: 5, organization_id: ORG, position_id: 9, user_id: 101, ended_at: iso(NOW - DAY), term_ends_at: null });
        const res = await deleteGovernmentPosition(9, ORG, OFFICER);
        expect(res).toEqual({ outcome: 'archived', cancelledElections: [42] });
        expect(open('election:42')).toEqual([]);
    });

    it('the rows written after an early voter cast (the opening race) are settled: the early voter owes nothing', async () => {
        seedElection();
        // 103 voted before the rows existed (the registry has them).
        h.db.tables.government_election_voter_registry.push({ id: 1, organization_id: ORG, election_id: 42, user_id: 103, voted_at: iso(NOW), sealed_at: null });
        await notices.noticeElectionVotingOpen(ORG, 42);
        expect(open('election:42')).toEqual([101, 102]);
    });

    it('rows written after the vote already ended are closed at once', async () => {
        seedElection({ status: 'Counting' });
        await notices.noticeElectionVotingOpen(ORG, 42);
        expect(open('election:42')).toEqual([]);
    });
});

// ── Bills ─────────────────────────────────────────────────────────────────────────────────────────

function seedBill(over: Row = {}): void {
    const db = makeGovDb({
        users: [7, ...VOTERS, 104].map((id) => ({ id, organization_id: ORG, deleted_at: null })),
        government_positions: [{ id: 1, organization_id: ORG, name: 'Senate', archived_at: null, can_vote_legislation: true, can_propose_legislation: true, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false }],
        government_position_holders: VOTERS.map((u, i) => ({ id: 20 + i, organization_id: ORG, position_id: 1, user_id: u, ended_at: null, term_ends_at: null })),
        government_legislation: [{ id: 7, organization_id: ORG, title: 'Act 7', status: 'Debate', parent_legislation_id: null, parent_action: null, ...over }],
        government_legislation_votes: [],
    });
    h.db = db as unknown as typeof h.db;
}

describe('a bill\'s owed votes', () => {
    it('opening the vote owes each live voting seat a row; a cast clears the voter\'s own and emits the bill\'s id', async () => {
        seedBill();
        expect(await legislation.startLegislationVote(7, ORG)).toMatchObject({ id: 7, status: 'Voting' });
        await notices.noticeBillVoteOpen(ORG, 7);
        expect(open('bill:7')).toEqual(VOTERS);
        h.broadcasts = [];
        await legislation.castLegislationVote(7, 101, 1, 'for', ORG);
        expect(open('bill:7')).toEqual([102, 103]);
        expect(h.broadcasts).toEqual([{ event: 'government_update', payload: { kind: 'bill', id: 7 } }]);
    });

    it('the conclusion closes everybody else\'s as the system\'s', async () => {
        seedBill();
        await legislation.startLegislationVote(7, ORG);
        await notices.noticeBillVoteOpen(ORG, 7);
        await legislation.castLegislationVote(7, 101, 1, 'for', ORG);
        await legislation.concludeLegislationVote(7, ORG);
        expect(open('bill:7')).toEqual([]);
        expect(resolvedAs('bill:7')).toEqual([[101, 'user:101'], [102, 'system:closed'], [103, 'system:closed']]);
    });

    it('a veto closes any row still open on the bill', async () => {
        seedBill({ status: 'Passed' });
        h.db.tables.government_positions[0].can_veto_legislation = true;
        h.rows.push({ id: 900, user_id: 102, kind: 'action', source: 'government', source_id: 'bill:7', type: 'bill_vote_open', resolved_at: null, resolved_by: null });
        expect(await legislation.vetoLegislation(7, 101, 'No.', ORG)).toMatchObject({ status: 'Vetoed' });
        expect(open('bill:7')).toEqual([]);
    });

    it('a vote that did not open (not Proposed or in Debate) returns null and owes nothing', async () => {
        seedBill({ status: 'Draft' });
        expect(await legislation.startLegislationVote(7, ORG)).toBeNull();
    });
});

// ── Motions ───────────────────────────────────────────────────────────────────────────────────────

function seedMotion(over: Row = {}): void {
    const db = makeGovDb({
        users: [7, ...VOTERS].map((id) => ({ id, organization_id: ORG, deleted_at: null })),
        government_motions: [{
            id: 3, organization_id: ORG, title: 'Motion 3', status: 'Voting', is_secret_ballot: false, restricted_to_position_ids: null,
            voting_start: iso(NOW - HOUR), closes_at: iso(NOW + HOUR), concluded_at: null, concluded_by: null, flagged_at: null, flag_told_at: null,
            votes_for: 0, votes_against: 0, votes_abstain: 0, voting_end: null, ...over,
        }],
        government_motion_votes: [],
        government_motion_voter_registry: [],
        government_position_holders: [],
    });
    h.db = db as unknown as typeof h.db;
}

describe('a motion\'s owed votes', () => {
    it('a cast clears the voter\'s own row and emits the motion\'s id', async () => {
        seedMotion();
        await notices.noticeMotionVoteOpen(ORG, 3, null);
        expect(open('motion:3')).toEqual(VOTERS);
        h.broadcasts = [];
        await legislation.castMotionVote(3, 102, 'for', ORG);
        expect(open('motion:3')).toEqual([101, 103]);
        expect(h.broadcasts).toEqual([{ event: 'government_update', payload: { kind: 'motion', id: 3 } }]);
    });

    it('the button\'s close closes the rest', async () => {
        seedMotion();
        await notices.noticeMotionVoteOpen(ORG, 3, null);
        await legislation.closeMotion(ORG, 3, 'user:7');
        expect(open('motion:3')).toEqual([]);
        expect(new Set(resolvedAs('motion:3').map(([, by]) => by))).toEqual(new Set(['system:closed']));
    });

    it('the clock\'s close (closeMotion as the clock) closes them', async () => {
        seedMotion({ closes_at: iso(NOW - 60_000) });
        await notices.noticeMotionVoteOpen(ORG, 3, null);
        await tickMotions(tick());
        expect(open('motion:3')).toEqual([]);
    });

    it('a motion whose time ran out unwatched is flagged, and its owed votes end as expired', async () => {
        seedMotion({ closes_at: iso(NOW - 2 * DAY) });
        await notices.noticeMotionVoteOpen(ORG, 3, null);
        await tickMotions(tick());
        expect(h.db.tables.government_motions[0].status).toBe('Voting');
        expect(open('motion:3')).toEqual([]);
        expect(new Set(resolvedAs('motion:3').map(([, by]) => by))).toEqual(new Set(['system:expired']));
    });

    it('a cancel closes them as cancelled', async () => {
        seedMotion();
        await notices.noticeMotionVoteOpen(ORG, 3, null);
        await legislation.cancelMotion(3, ORG, 7);
        expect(open('motion:3')).toEqual([]);
        expect(new Set(resolvedAs('motion:3').map(([, by]) => by))).toEqual(new Set(['system:cancelled']));
    });
});

describe('a vote row is only ever a vote row', () => {
    it('the end of a vote never touches an officer\'s flag or certify row on the same subject', async () => {
        seedElection();
        await openElectionVote();
        h.rows.push({ id: 901, user_id: 7, kind: 'action', source: 'government', source_id: 'election:42', type: 'election_certify', resolved_at: null, resolved_by: null });
        await notices.resolveVoteEnded(ORG, 'election', 42, 'closed');
        expect(h.rows.find((r) => r.id === 901)?.resolved_at).toBeNull();
        expect(open('election:42')).toEqual([7]);
    });
});

// ── The quiet own resolve, the opening race settled exactly, a seat that ended ────────

type FailingDb = { fail: (call: { table: string; verb: string }) => { code: string; message: string } | null };

describe('a voter\'s own resolve is quiet, and touches their vote row only', () => {
    it('an election cast resolves quietly (no signal names the voter); the end of the vote signals its whole audience', async () => {
        seedElection();
        await openElectionVote();
        h.resolveInputs = [];
        await elections.castElectionVote(42, 102, [{ candidateId: 1 }], ORG);
        expect(h.resolveInputs).toEqual([expect.objectContaining({ scope: 'self', userId: 102, signal: 'none', types: ['election_voting_open'] })]);
        h.resolveInputs = [];
        await notices.resolveVoteEnded(ORG, 'election', 42, 'closed');
        expect(h.resolveInputs).toEqual([expect.objectContaining({ scope: 'group', signal: 'audience' })]);
    });

    it('a bill cast and a motion cast resolve quietly too', async () => {
        seedBill();
        await legislation.startLegislationVote(7, ORG);
        await notices.noticeBillVoteOpen(ORG, 7);
        h.resolveInputs = [];
        await legislation.castLegislationVote(7, 101, 1, 'for', ORG);
        expect(h.resolveInputs).toEqual([expect.objectContaining({ sourceId: 'bill:7', scope: 'self', userId: 101, signal: 'none' })]);
        seedMotion();
        await notices.noticeMotionVoteOpen(ORG, 3, null);
        h.resolveInputs = [];
        await legislation.castMotionVote(3, 102, 'for', ORG);
        expect(h.resolveInputs).toEqual([expect.objectContaining({ sourceId: 'motion:3', scope: 'self', userId: 102, signal: 'none' })]);
    });

    it('an electoral officer who votes keeps their open flag row on the same election', async () => {
        seedElection();
        h.holders['gov:participate'] = [...VOTERS, 7];
        await notices.noticeElectionVotingOpen(ORG, 42);
        h.rows.push({ id: 950, user_id: 7, kind: 'action', source: 'government', source_id: 'election:42', type: 'election_flag', resolved_at: null, resolved_by: null });
        await elections.castElectionVote(42, 7, [{ candidateId: 1 }], ORG);
        expect(h.rows.find((r) => r.id === 950)?.resolved_at).toBeNull();
        expect(h.rows.filter((r) => r.user_id === 7 && r.type === 'election_voting_open').map((r) => r.resolved_by)).toEqual(['user:7']);
    });
});

describe('the opening race, settled exactly', () => {
    it('a notify that wrote its rows and then failed is still settled: a vote already ended closes them', async () => {
        seedElection({ status: 'Counting' });
        h.notifyThrowsAfterWrite = true;
        await expect(notices.noticeElectionVotingOpen(ORG, 42)).resolves.toBe(0);
        expect(h.rows.filter((r) => r.source_id === 'election:42')).toHaveLength(3);
        expect(open('election:42')).toEqual([]);
    });

    it('... and the early voters among rows a failed notify left are cleared', async () => {
        seedElection();
        h.db.tables.government_election_voter_registry.push({ id: 1, organization_id: ORG, election_id: 42, user_id: 103, voted_at: iso(NOW), sealed_at: null });
        h.notifyThrowsAfterWrite = true;
        await notices.noticeElectionVotingOpen(ORG, 42);
        expect(open('election:42')).toEqual([101, 102]);
    });

    it('past 1,000 early voters, every one is cleared (the read pages past the row cap)', async () => {
        const many = Array.from({ length: 1205 }, (_, i) => 1000 + i);
        seedElection();
        h.holders['gov:participate'] = many;
        h.db.tables.government_election_voter_registry.push(...many.slice(0, 1100)
            .map((user_id, i) => ({ id: i + 1, organization_id: ORG, election_id: 42, user_id, voted_at: iso(NOW), sealed_at: null })));
        await notices.noticeElectionVotingOpen(ORG, 42);
        expect(open('election:42')).toEqual(many.slice(1100));
    });

    it('a status read that fails is tried again before the settle decides', async () => {
        seedElection({ status: 'Counting' });
        let failures = 2;
        (h.db as unknown as FailingDb).fail = (call) =>
            (call.table === 'government_elections' && call.verb === 'select' && failures-- > 0 ? { code: 'PGRST000', message: 'down' } : null);
        await notices.noticeElectionVotingOpen(ORG, 42);
        expect(open('election:42')).toEqual([]);
    });

    it('a status read that never answers settles nothing: neither "open" nor "ended" is guessed', async () => {
        seedElection({ status: 'Counting' });
        h.db.tables.government_election_voter_registry.push({ id: 1, organization_id: ORG, election_id: 42, user_id: 103, voted_at: iso(NOW), sealed_at: null });
        (h.db as unknown as FailingDb).fail = (call) =>
            (call.table === 'government_elections' && call.verb === 'select' ? { code: 'PGRST000', message: 'down' } : null);
        await notices.noticeElectionVotingOpen(ORG, 42);
        expect(open('election:42')).toEqual(VOTERS);
    });
});

describe('a bill has no clock: a member whose last voting seat ends is released from its vote', () => {
    async function openBill(): Promise<void> {
        seedBill();
        await legislation.startLegislationVote(7, ORG);
        await notices.noticeBillVoteOpen(ORG, 7);
        expect(open('bill:7')).toEqual(VOTERS);
    }

    it('resigning the only voting seat releases the member (system:withdrawn); the others still owe', async () => {
        await openBill();
        await resignOffice(ORG, { id: 101, permissions: ['gov:view'] }, 1);
        expect(open('bill:7')).toEqual([102, 103]);
        expect(resolvedAs('bill:7')).toContainEqual([101, 'system:withdrawn']);
    });

    it('a member who still holds another voting seat keeps the vote they owe', async () => {
        await openBill();
        h.db.tables.government_positions.push({ id: 2, organization_id: ORG, name: 'House', archived_at: null, can_vote_legislation: true, can_propose_legislation: false, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false });
        h.db.tables.government_position_holders.push({ id: 30, organization_id: ORG, position_id: 2, user_id: 101, ended_at: null, term_ends_at: null });
        await resignOffice(ORG, { id: 101, permissions: ['gov:view'] }, 1);
        expect(open('bill:7')).toEqual(VOTERS);
    });

    it('a member removed from their seat is released', async () => {
        await openBill();
        await removePositionHolder(21, 'removed', ORG, OFFICER);
        expect(open('bill:7')).toEqual([101, 103]);
        expect(resolvedAs('bill:7')).toContainEqual([102, 'system:withdrawn']);
    });

    it('a seat whose term the clock records as lapsed releases its holder', async () => {
        await openBill();
        const seat = h.db.tables.government_position_holders.find((s) => s.id === 22)!;
        seat.term_ends_at = iso(Date.now() - 60_000);
        await tickTerms(tick({ job: 'government_terms', nowIso: new Date().toISOString() }));
        expect(seat.end_reason).toBe('term_ended');
        expect(open('bill:7')).toEqual([101, 102]);
    });

    it('a member who already voted has nothing left to release; a seat ending with no bill at the vote touches nothing', async () => {
        await openBill();
        await legislation.castLegislationVote(7, 101, 1, 'for', ORG);
        await resignOffice(ORG, { id: 101, permissions: ['gov:view'] }, 1);
        expect(resolvedAs('bill:7')).toContainEqual([101, 'user:101']);
        seedBill();
        h.resolveInputs = [];
        await resignOffice(ORG, { id: 102, permissions: ['gov:view'] }, 1);
        expect(h.resolveInputs).toEqual([]);
    });
});

// ── Every other way a voting seat ends, and Government coming back on ──────────

function seedCertify(winner: number): void {
    const member = (id: number): Row => ({ id, organization_id: ORG, role_id: 1, deleted_at: null });
    h.db = makeElectionDb({
        users: [member(7), member(101), member(102), member(103)],
        government_positions: [{
            id: 7, organization_id: ORG, name: 'Senator', fill_method: 'Elected', max_holders: 1, term_length_days: 90,
            can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, can_vote_legislation: true,
            archived_at: null, branch_id: null, permissions_granted: [],
        }],
        government_position_holders: [{
            id: 500, organization_id: ORG, position_id: 7, user_id: 103, election_id: null, appointed_by_id: null,
            started_at: iso(NOW - 100 * DAY), term_ends_at: null, ended_at: null, end_reason: null, created_at: iso(NOW - 100 * DAY),
        }],
        government_elections: [electionRow({ status: 'Counted', count_outcome: 'elected', counted_at: iso(NOW - HOUR) })],
        government_election_candidates: [{
            id: 1, organization_id: ORG, election_id: 42, user_id: winner, platform_statement: null,
            declared_at: iso(NOW - 3 * DAY), withdrawn_at: null, is_winner: true, vote_count: null, vote_percentage: null,
        }],
        government_legislation: [{ id: 5, organization_id: ORG, title: 'Act 5', status: 'Voting' }],
        government_legislation_votes: [],
    }) as unknown as typeof h.db;
    h.rows.push({ id: 900, user_id: 103, kind: 'action', source: 'government', source_id: 'bill:5', type: 'bill_vote_open', resolved_at: null, resolved_by: null });
}

describe('a voting seat that ends any other way releases its bill votes too', () => {
    it('a certified result that ends an incumbent releases them (an ousted seat owes no bill vote it can never cast)', async () => {
        seedCertify(101);
        expect((await elections.certifyElection(42, 7, ORG))?.status).toBe('Concluded');
        expect(h.db.tables.government_position_holders.find((s) => s.id === 500)?.ended_at).not.toBeNull();
        expect(resolvedAs('bill:5')).toEqual([[103, 'system:withdrawn']]);
    });

    it('a re-elected incumbent (ended and seated again in the one call) keeps the vote they owe', async () => {
        seedCertify(103);
        expect((await elections.certifyElection(42, 7, ORG))?.status).toBe('Concluded');
        expect(open('bill:5')).toEqual([103]);
    });

    it('an office that stops voting on bills releases its holders; one that still votes releases nobody', async () => {
        seedBill();
        await legislation.startLegislationVote(7, ORG);
        await notices.noticeBillVoteOpen(ORG, 7);
        await updateGovernmentPosition(1, { name: 'Senate (renamed)', canVoteLegislation: true }, ORG);
        expect(open('bill:7')).toEqual(VOTERS);
        await updateGovernmentPosition(1, { canVoteLegislation: false }, ORG);
        expect(open('bill:7')).toEqual([]);
        expect(new Set(resolvedAs('bill:7').map(([, by]) => by))).toEqual(new Set(['system:withdrawn']));
    });
});

describe('Government back on: a bill or motion still at the vote is owed again', () => {
    const spineNotify = async () => vi.mocked((await import('../lib/db/notifications')).notify);

    function seedBackOn(): void {
        h.db = makeGovDb({
            users: [7, ...VOTERS].map((id) => ({ id, organization_id: ORG, deleted_at: null })),
            government_positions: [{ id: 1, organization_id: ORG, name: 'Senate', archived_at: null, can_vote_legislation: true, can_propose_legislation: true, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false }],
            government_position_holders: VOTERS.map((u, i) => ({ id: 20 + i, organization_id: ORG, position_id: 1, user_id: u, ended_at: null, term_ends_at: null })),
            government_legislation: [
                { id: 7, organization_id: ORG, title: 'Act 7', status: 'Voting' },
                { id: 8, organization_id: ORG, title: 'Act 8', status: 'Voting' },
                { id: 9, organization_id: ORG, title: 'Act 9', status: 'Passed' },
                { id: 10, organization_id: 'org-2', title: 'Theirs', status: 'Voting' },
            ],
            // 102 voted on bill 7 before Government was switched off.
            government_legislation_votes: [{ id: 1, organization_id: ORG, legislation_id: 7, user_id: 102, position_id: 1, vote: 'for' }],
            government_motions: [
                { id: 3, organization_id: ORG, title: 'Open', status: 'Voting', is_secret_ballot: true, restricted_to_position_ids: null, closes_at: iso(NOW + HOUR) },
                { id: 4, organization_id: ORG, title: 'Past its close', status: 'Voting', is_secret_ballot: false, restricted_to_position_ids: null, closes_at: iso(NOW - HOUR) },
                { id: 5, organization_id: ORG, title: 'No close time', status: 'Voting', is_secret_ballot: false, restricted_to_position_ids: [1], closes_at: null },
            ],
            government_motion_votes: [],
            government_motion_voter_registry: [{ id: 1, organization_id: ORG, motion_id: 3, user_id: 103 }],
            // What the open-row check reads (the spine's table): bill 8's row is still open.
            notifications: [{ id: 3, organization_id: ORG, user_id: 101, kind: 'action', source: 'government', source_id: 'bill:8', type: 'bill_vote_open', resolved_at: null }],
        }) as unknown as typeof h.db;
        // The switch-off closed bill 7's rows; bill 8's row was never closed (still open: left alone).
        h.rows.push(
            { id: 1, user_id: 101, kind: 'action', source: 'government', source_id: 'bill:7', type: 'bill_vote_open', resolved_at: iso(NOW - DAY), resolved_by: 'system:closed' },
            { id: 2, user_id: 102, kind: 'action', source: 'government', source_id: 'bill:7', type: 'bill_vote_open', resolved_at: iso(NOW - 2 * DAY), resolved_by: 'user:102' },
            { id: 3, user_id: 101, kind: 'action', source: 'government', source_id: 'bill:8', type: 'bill_vote_open', resolved_at: null, resolved_by: null },
        );
    }

    it('to the whole audience, with no push; the members who voted are settled quietly at once', async () => {
        seedBackOn();
        const notify = await spineNotify();
        notify.mockClear();
        expect(await notices.reopenOwedVotes(ORG)).toEqual({ bills: 1, motions: 2 });
        const asked = notify.mock.calls.map(([input]) => [input.sourceId, input.to, input.push, input.kind]);
        expect(asked).toEqual([
            ['bill:7', { users: VOTERS }, false, 'action'],
            ['motion:3', { permission: 'gov:participate' }, false, 'action'],
            ['motion:5', { users: VOTERS }, false, 'action'],
        ]);
        // Who voted is settled by the voter's own quiet resolve, never by a shorter list.
        expect(open('bill:7')).toEqual([101, 103]);
        expect(open('motion:3')).toEqual([101, 102]);
        expect(open('motion:5')).toEqual(VOTERS);
        expect(h.resolveInputs.filter((r) => r.scope === 'self').map((r) => r.signal)).toEqual(['none', 'none']);
        // Bill 8 still had its row: not asked twice.
        expect(h.rows.filter((r) => r.source_id === 'bill:8')).toHaveLength(1);
    });

    it('a read that fails asks nothing and never throws', async () => {
        seedBackOn();
        (h.db as unknown as { fail: (c: { table: string }) => unknown }).fail = () => ({ code: 'PGRST000', message: 'down' });
        const notify = await spineNotify();
        notify.mockClear();
        await expect(notices.reopenOwedVotes(ORG)).resolves.toEqual({ bills: 0, motions: 0 });
        expect(notify).not.toHaveBeenCalled();
    });
});
