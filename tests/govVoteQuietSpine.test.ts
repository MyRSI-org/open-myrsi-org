import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeElectionDb, electionRow, type Row } from './fixtures/electionDb';
import { makeGovDb } from './fixtures/govClockDb';

// =============================================================================
// A vote names nobody on the channel every member's socket joins
// =============================================================================
// The spine's resolve emits an id-only `notification_update { targetUserIds }` on the org's BASE channel, which every
// member joins (Clients included). So no resolve about a vote may name a set that depends on who voted:
//   - a voter's own cast resolves QUIETLY (a first cast resolves, a changed ballot does not: the signal would say "this
//     member just voted"), and their own tab reads its inbox again;
//   - the END of a vote (the polls closed, a motion closed, a contest cancelled with its office or a restructure,
//     Government switched off) names the vote's WHOLE audience, the rows already resolved included. Naming only the rows
//     it closed would name exactly the members who did not vote, and the opening named everyone: the difference is the
//     voters (verify round, probe A);
//   - a member released from their bill votes (their last voting seat ended) is named whatever was open.
// The REAL spine (lib/db/notifications.ts resolveNotifications) runs over a row store; only the transport is recorded.

const h = vi.hoisted(() => ({
    db: null as unknown as { client: { from: (t: string) => unknown; rpc: (fn: string, a: Record<string, unknown>) => Promise<unknown> }; tables: Record<string, Array<Record<string, unknown>>> },
    broadcasts: [] as Array<{ event: string; payload: unknown }>,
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

const elections = await import('../lib/db/government/elections');
const legislation = await import('../lib/db/government/legislation');
const notices = await import('../lib/db/government/notices');
const { closeGovernmentNoticesOnSwitchOff } = await import('../lib/db/sweeps/watch');

const ORG = 'org-1';
const NOW = Date.now();
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const VOTERS = [101, 102, 103];
const EVERYONE = { targetUserIds: VOTERS };

const owed = (subject: string, type: string, base = 500): Row[] => VOTERS.map((user_id, i) => ({
    id: base + i, organization_id: ORG, user_id, kind: 'action', source: 'government', source_id: subject, type,
    resolved_at: null, resolved_by: null, read_at: null,
}));
/** The rows as they stand after `voted` cast (their own rows resolved as themselves). */
const owedAfter = (subject: string, type: string, voted: readonly number[], base = 500): Row[] => owed(subject, type, base).map((r) =>
    (voted.includes(r.user_id as number) ? { ...r, resolved_at: iso(NOW - 60_000), resolved_by: `user:${r.user_id}` } : r));
const notes = () => h.db.tables.notifications;
const signals = () => h.broadcasts.filter((b) => b.event === 'notification_update').map((b) => b.payload);

function electionWorld(rows: Row[]): void {
    h.db = makeElectionDb({
        users: [7, ...VOTERS].map((id) => ({ id, organization_id: ORG, role_id: 1, deleted_at: null })),
        government_positions: [{ id: 9, organization_id: ORG, name: 'Chair', fill_method: 'Elected', max_holders: 1, archived_at: null, permissions_granted: [] }],
        government_elections: [electionRow({ id: 42, organization_id: ORG, position_id: 9, status: 'Voting', voting_opened_at: iso(NOW - HOUR) })],
        government_election_candidates: [{ id: 1, organization_id: ORG, election_id: 42, user_id: 101, platform_statement: null, withdrawn_at: null }],
        government_election_votes: [], government_election_voter_registry: [], government_position_holders: [],
        notifications: rows,
    }) as unknown as typeof h.db;
}

const secretMotion = (over: Row = {}): Row => ({
    id: 3, organization_id: ORG, title: 'Motion 3', status: 'Voting', is_secret_ballot: true, restricted_to_position_ids: null,
    voting_start: iso(NOW - HOUR), closes_at: iso(NOW + HOUR), concluded_at: null, concluded_by: null, flagged_at: null, flag_told_at: null,
    votes_for: 0, votes_against: 0, votes_abstain: 0, voting_end: null, ...over,
});

function chamberWorld(rows: Row[]): void {
    h.db = makeGovDb({
        users: [7, ...VOTERS].map((id) => ({ id, organization_id: ORG, deleted_at: null })),
        government_positions: [{ id: 1, organization_id: ORG, name: 'Senate', archived_at: null, can_vote_legislation: true, can_propose_legislation: true, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false }],
        government_position_holders: VOTERS.map((u, i) => ({ id: 20 + i, organization_id: ORG, position_id: 1, user_id: u, ended_at: null, term_ends_at: null })),
        government_legislation: [{ id: 7, organization_id: ORG, title: 'Act 7', status: 'Voting' }],
        government_legislation_votes: [],
        government_elections: [],
        government_motions: [secretMotion()],
        government_motion_votes: [], government_motion_voter_registry: [],
        notifications: rows,
    }) as unknown as typeof h.db;
}

beforeEach(() => { h.broadcasts = []; });

describe('a cast resolves the voter\'s own row with no signal', () => {
    it('an election ballot: the row resolves as the voter, and nothing is broadcast at all', async () => {
        electionWorld(owed('election:42', 'election_voting_open'));
        await elections.castElectionVote(42, 102, [{ candidateId: 1 }], ORG);
        expect(notes().find((n) => n.user_id === 102)).toMatchObject({ resolved_by: 'user:102' });
        expect(notes().filter((n) => n.resolved_at === null).map((n) => n.user_id)).toEqual([101, 103]);
        expect(h.broadcasts).toEqual([]);
    });

    it('a bill vote and a motion vote: the record\'s own refresh only, never the voter\'s id', async () => {
        chamberWorld([...owed('bill:7', 'bill_vote_open'), ...owed('motion:3', 'motion_vote_open', 600)]);
        await legislation.castLegislationVote(7, 101, 1, 'for', ORG);
        await legislation.castMotionVote(3, 102, 'for', ORG);
        expect(notes().filter((n) => n.resolved_at !== null).map((n) => [n.source_id, n.resolved_by])).toEqual([['bill:7', 'user:101'], ['motion:3', 'user:102']]);
        expect(signals()).toEqual([]);
        expect(JSON.stringify(h.broadcasts)).not.toMatch(/101|102/);
    });
});

describe("a cast leaves no moment of the voter's on their owed row", () => {
    const OPENED = iso(NOW - 3 * HOUR);
    const opened = (rows: Row[]): Row[] => rows.map((r) => ({ ...r, created_at: OPENED }));

    it('an election ballot and a secret motion vote: the row reads resolved at the time it was owed, never the cast', async () => {
        electionWorld(opened(owed('election:42', 'election_voting_open')));
        await elections.castElectionVote(42, 102, [{ candidateId: 1 }], ORG);
        expect(notes().find((n) => n.user_id === 102)).toMatchObject({ resolved_by: 'user:102', resolved_at: OPENED });
        chamberWorld(opened(owed('motion:3', 'motion_vote_open', 600)));
        await legislation.castMotionVote(3, 103, 'against', ORG);
        expect(notes().find((n) => n.user_id === 103)).toMatchObject({ resolved_by: 'user:103', resolved_at: OPENED });
        expect(notes().filter((n) => n.resolved_at === null).map((n) => n.user_id)).toEqual([101, 102]);
        expect(signals()).toEqual([]);
    });

    // The database's own time, microseconds kept (an ISO round trip cut them; resolved before it was created).
    it('a row created at a time with microseconds reads resolved at exactly that string', async () => {
        const MICRO = '2026-11-28T10:00:00.123456+00:00';
        electionWorld(owed('election:42', 'election_voting_open').map((r) => ({ ...r, created_at: MICRO })));
        await elections.castElectionVote(42, 102, [{ candidateId: 1 }], ORG);
        expect(notes().find((n) => n.user_id === 102)).toMatchObject({ resolved_by: 'user:102', resolved_at: MICRO });
    });
});

describe('the end of a vote names its WHOLE audience, never the members who did not vote', () => {
    it('an election: 102 votes, the polls close by hand: the one signal names all three, the voter included (and only this org)', async () => {
        // Another org's row on a subject spelt the same: never read, never named on this org's channel. Its id sorts
        // FIRST, so a page read that lost its org filter would reach it.
        electionWorld([...owed('election:42', 'election_voting_open'),
            { id: 1, organization_id: 'org-2', user_id: 201, kind: 'action', source: 'government', source_id: 'election:42', type: 'election_voting_open', resolved_at: null, resolved_by: null, read_at: null }]);
        await elections.castElectionVote(42, 102, [{ candidateId: 1 }], ORG);
        // Before the window is over only a government administrator closes the polls by hand.
        await elections.advanceElection(42, ORG, 7, { id: 7, permissions: ['gov:admin', 'gov:electoral_officer'] });
        expect(signals()).toEqual([EVERYONE]);
        const ours = notes().filter((n) => n.organization_id === ORG);
        expect(ours.map((n) => n.resolved_by)).toEqual(['system:closed', 'user:102', 'system:closed']);
        expect(notes().find((n) => n.id === 1)).toMatchObject({ resolved_at: null });
    });

    it('a secret motion: 102 votes, the motion is closed: the one signal names all three', async () => {
        chamberWorld(owed('motion:3', 'motion_vote_open', 600));
        await legislation.castMotionVote(3, 102, 'for', ORG);
        await legislation.closeMotion(ORG, 3, 'user:7');
        expect(signals()).toEqual([EVERYONE]);
        expect(notes().filter((n) => n.resolved_at === null)).toEqual([]);
    });

    it('the signal is the same whoever voted: nobody, one member, or everyone (even when nothing was left to close)', async () => {
        const heard: unknown[] = [];
        for (const voted of [[], [102], [101, 103], VOTERS]) {
            electionWorld(owedAfter('election:42', 'election_voting_open', voted));
            h.broadcasts = [];
            await notices.resolveVoteEnded(ORG, 'election', 42, 'closed');
            heard.push(signals());
        }
        expect(heard).toEqual([[EVERYONE], [EVERYONE], [EVERYONE], [EVERYONE]]);
    });

    it('a contest cancelled with its office or by a restructure (closeElectionWork) names all three', async () => {
        electionWorld([...owedAfter('election:42', 'election_voting_open', [102]),
            { id: 900, organization_id: ORG, user_id: 7, kind: 'action', source: 'government', source_id: 'election:42', type: 'election_flag', resolved_at: null, resolved_by: null, read_at: null }]);
        await elections.closeElectionWork(ORG, [42], 'cancelled');
        // The votes end as a vote ends, then the officers' flag (its own recipient, the officer).
        expect(signals()).toEqual([EVERYONE, { targetUserIds: [7] }]);
        expect(notes().every((n) => n.resolved_at !== null)).toBe(true);
    });

    it('a bill concluded names its whole chamber', async () => {
        chamberWorld(owedAfter('bill:7', 'bill_vote_open', [101]));
        h.db.tables.government_legislation_votes.push({ id: 1, organization_id: ORG, legislation_id: 7, user_id: 101, position_id: 1, vote: 'for' });
        await legislation.concludeLegislationVote(7, ORG);
        expect(signals()).toEqual([EVERYONE]);
    });
});

describe('Government switched off: each open vote closes on its own, naming its whole audience', () => {
    const flagRow = (): Row => ({ id: 950, organization_id: ORG, user_id: 7, kind: 'action', source: 'government', source_id: 'election:42', type: 'election_flag', resolved_at: null, resolved_by: null, read_at: null });

    it('the officers\' rows as before, then every vote by itself; nothing names only the members who had not voted', async () => {
        chamberWorld([
            ...owedAfter('election:42', 'election_voting_open', [102]),
            ...owedAfter('bill:7', 'bill_vote_open', [101], 600),
            ...owedAfter('motion:3', 'motion_vote_open', [101, 103], 700),
            flagRow(),
            // Another org's open vote: untouched, never named.
            { id: 990, organization_id: 'org-2', user_id: 201, kind: 'action', source: 'government', source_id: 'bill:9', type: 'bill_vote_open', resolved_at: null, resolved_by: null, read_at: null },
        ]);
        await closeGovernmentNoticesOnSwitchOff(ORG);
        expect(signals()).toEqual([{ targetUserIds: [7] }, EVERYONE, EVERYONE, EVERYONE]);
        expect(notes().filter((n) => n.organization_id === ORG && n.resolved_at === null)).toEqual([]);
        expect(notes().find((n) => n.id === 990)).toMatchObject({ resolved_at: null });
    });

    it('when the open votes cannot be read one by one, they still all close, and the nobody', async () => {
        chamberWorld([...owedAfter('election:42', 'election_voting_open', [102]), ...owedAfter('bill:7', 'bill_vote_open', [101], 600)]);
        (h.db as unknown as { fail: (c: { table: string; verb: string; columns: string | null }) => unknown }).fail = (c) =>
            (c.table === 'notifications' && c.verb === 'select' && c.columns === 'source_id' ? { code: 'PGRST000', message: 'down' } : null);
        await closeGovernmentNoticesOnSwitchOff(ORG);
        expect(signals()).toEqual([]);
        expect(notes().filter((n) => n.resolved_at === null)).toEqual([]);
        expect(new Set(notes().filter((n) => !String(n.resolved_by).startsWith('user:')).map((n) => n.resolved_by))).toEqual(new Set(['system:closed']));
    });
});

describe('a member released from their bill votes is named whatever was open', () => {
    it('the same one signal whether they had voted or not', async () => {
        const heard: unknown[] = [];
        for (const voted of [[], [103]]) {
            chamberWorld(owedAfter('bill:7', 'bill_vote_open', voted));
            h.db.tables.government_position_holders.find((s) => s.user_id === 103)!.ended_at = iso(NOW - 1000);
            h.broadcasts = [];
            await notices.releaseBillVotesOf(ORG, [103]);
            heard.push(signals());
            expect(notes().find((n) => n.user_id === 103)?.resolved_at).not.toBeNull();
        }
        expect(heard).toEqual([[{ targetUserIds: [103] }], [{ targetUserIds: [103] }]]);
    });

    it('a member still seated is not named at all (nothing about them changed)', async () => {
        chamberWorld(owed('bill:7', 'bill_vote_open'));
        await notices.releaseBillVotesOf(ORG, [103]);
        expect(signals()).toEqual([]);
        expect(notes().filter((n) => n.resolved_at === null).map((n) => n.user_id)).toEqual(VOTERS);
    });
});
