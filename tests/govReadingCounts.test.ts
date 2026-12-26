import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, type Row } from './fixtures/govClockDb';

// =============================================================================
// The Orders counts back, and the drawn figures, as EXACT server head counts
// =============================================================================
// Over the row-store fake, the real readers: every count is `{ count: 'exact', head: true }` (never a row read, never a
// safeFetch), each under the list's own filter (a Draft only its author's; another member's draft never counted), and a
// count that could not be read is null (Unavailable), never 0, without emptying anything else. The figures: each list's
// quick-row counts, the Orders tabs and header totals, "3 of 7 seats have voted" on a stalled bill (the division's rule),
// and a holder's seating turnout.

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/govClockDb').GovDb }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Row) => h.db.client.rpc(fn, a) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: async () => undefined,
    };
});

const { readOrderCounts, startOfYearUtc } = await import('../lib/db/government/reads/orders');
const { readBillCounts, readBillsPage, readElectionCounts, readElectionsPage, readMotionCounts, readStatuteCounts } = await import('../lib/db/government/reads/lists');
const { readSeatsVoted, seatsVotedOf } = await import('../lib/db/government/reads/records');
const { readGovOverview } = await import('../lib/db/government/reads/overview');
const { readOfficeRecord } = await import('../lib/db/government/reads/office');
const { quickCountOf } = await import('../lib/governmentReads');

const ORG = 'org-1';
const OTHER = 'org-2';
const ME = 7;
const THEM = 8;
const viewer = { id: ME, permissions: ['gov:view'] };
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const now = Date.now();
const thisYear = new Date(Date.UTC(new Date(now).getUTCFullYear(), 0, 1)).getTime();

const order = (id: string, over: Row): Row => ({
    id, organization_id: ORG, title: `Order ${id}`, status: 'active', issuer_user_id: THEM, issuer_position_id: 2,
    applies_to_all: true, created_at: iso(now - DAY), expires_at: null, revoked_at: null, ...over,
});

beforeEach(() => {
    h.db = makeGovDb({
        government_orders: [
            order('a1', {}),
            order('a2', { expires_at: iso(now + DAY) }),
            order('x1', { expires_at: iso(now - DAY) }), // expired: not in force
            order('r1', { status: 'revoked', revoked_at: iso(thisYear + DAY) }),
            order('r2', { status: 'revoked', revoked_at: iso(Math.max(thisYear + 1000, now - 1000)) }),
            order('r0', { status: 'revoked', revoked_at: iso(thisYear - DAY) }), // last year
            order('d1', { status: 'draft', issuer_user_id: ME }),
            order('d2', { status: 'draft', issuer_user_id: ME }),
            order('d9', { status: 'draft', issuer_user_id: THEM }), // another member's draft: never counted for ME
            order('o1', { organization_id: OTHER }),
        ],
        government_legislation: [
            { id: 1, organization_id: ORG, status: 'Draft', author_id: ME, title: 'Mine', created_at: iso(now) },
            { id: 2, organization_id: ORG, status: 'Draft', author_id: THEM, title: 'Theirs', created_at: iso(now) },
            { id: 3, organization_id: ORG, status: 'Voting', author_id: THEM, title: 'Vote', created_at: iso(now), voting_start: iso(now - 20 * DAY) },
            { id: 4, organization_id: ORG, status: 'Voting', author_id: THEM, title: 'Vote 2', created_at: iso(now), voting_start: iso(now - DAY) },
            { id: 5, organization_id: ORG, status: 'Failed', author_id: THEM, title: 'Fell', created_at: iso(now) },
            { id: 6, organization_id: ORG, status: 'Passed', author_id: THEM, title: 'Act', created_at: iso(now) },
            { id: 7, organization_id: ORG, status: 'Repealed', author_id: THEM, title: 'Gone', created_at: iso(now) },
            { id: 8, organization_id: OTHER, status: 'Voting', author_id: THEM, title: 'Elsewhere', created_at: iso(now) },
            { id: 9, organization_id: OTHER, status: 'Passed', author_id: THEM, title: 'Their act', created_at: iso(now) }, // never on this org's statute book
        ],
        government_motions: [
            { id: 1, organization_id: ORG, status: 'Open', title: 'm1' },
            { id: 2, organization_id: ORG, status: 'Voting', title: 'm2' },
            { id: 3, organization_id: ORG, status: 'Passed', title: 'm3' },
            { id: 4, organization_id: OTHER, status: 'Open', title: 'm4' },
            { id: 5, organization_id: ORG, status: 'Withdrawn', title: 'm5' },
        ],
        government_elections: [
            { id: 1, organization_id: ORG, status: 'Voting', position_id: 2, title: 'e1', created_at: iso(now) },
            { id: 2, organization_id: ORG, status: 'Voting', position_id: 3, title: 'e2', created_at: iso(now) },
            { id: 3, organization_id: ORG, status: 'Concluded', position_id: 2, title: 'e3', created_at: iso(now) },
            { id: 4, organization_id: OTHER, status: 'Voting', position_id: 2, title: 'e4', created_at: iso(now) },
        ],
    });
});

/** Every read of `table` was a head count (never a row read). */
const onlyHeadCounts = (table: string) => {
    const calls = h.db.calls.filter((c) => c.table === table);
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c.head, `${table} read rows`).toBe(true);
};

describe('the Orders counts', () => {
    it('each tab under its own scope, and the header totals, exact head counts', async () => {
        const c = await readOrderCounts(ORG, viewer, null);
        // In force: a1, a2. All: every order but another member's draft (a1 a2 x1 r1 r2 r0 d1 d2). Mine: d1, d2.
        expect(c).toEqual({ scopes: { in_force: 2, all: 8, mine: 2 }, inForce: 2, revokedThisYear: 2 });
        onlyHeadCounts('government_orders');
        for (const call of h.db.calls) expect(call.preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
    });

    it('a count that could not be read is null (Unavailable), never 0, and the others still answer', async () => {
        h.db.fail = (call) => (call.preds.some((p) => p.col === 'revoked_at') ? { code: 'XX000', message: 'boom' } : null);
        const c = await readOrderCounts(ORG, viewer, null);
        expect(c.revokedThisYear).toBeNull();
        expect(c.scopes).toEqual({ in_force: 2, all: 8, mine: 2 });
        h.db.fail = (call) => (call.preds.some((p) => p.col === 'issuer_user_id' && p.val === ME) ? { code: 'XX000', message: 'boom' } : null);
        expect((await readOrderCounts(ORG, viewer, null)).scopes.mine).toBeNull();
    });

    it('"this year" starts on 1 January, UTC', () => {
        expect(startOfYearUtc('2026-10-31T23:59:00Z')).toBe('2026-01-01T00:00:00.000Z');
        expect(startOfYearUtc('2027-01-01T00:00:00Z')).toBe('2027-01-01T00:00:00.000Z');
    });
});

describe('the quick-row counts', () => {
    it('bills: a Draft only the viewer\'s own, the page\'s statuses only, exact; a quick option sums its statuses', async () => {
        const c = await readBillCounts(ORG, viewer, null);
        expect(c.byStatus).toEqual({ Draft: 1, Proposed: 0, Debate: 0, Voting: 2, Failed: 1, Vetoed: 0, Withdrawn: 0 });
        expect(c.all).toBe(4); // never the Passed act, never their draft, never another org's
        expect(quickCountOf(c, ['Failed', 'Vetoed', 'Withdrawn'])).toBe(1);
        expect(quickCountOf(c, null)).toBe(4);
        onlyHeadCounts('government_legislation');
    });

    it('a bill count agrees with the page it counts', async () => {
        const c = await readBillCounts(ORG, viewer, null);
        for (const status of ['Draft', 'Voting', 'Failed']) {
            const page = await readBillsPage(ORG, viewer, { limit: 100, before: null, statuses: [status] });
            expect(page.rows.length, status).toBe(c.byStatus[status]);
        }
    });

    it('elections: under the office as the page reads it; the statute book and motions too', async () => {
        const e = await readElectionCounts(ORG, { officeId: 2 });
        expect(e.all).toBe(2);
        expect(e.byStatus.Voting).toBe(1);
        expect(e.byStatus.Concluded).toBe(1);
        const page = await readElectionsPage(ORG, viewer, { limit: 100, before: null, statuses: null, officeId: 2 });
        expect(page.rows.length).toBe(e.all);
        h.db.calls.length = 0;
        const s = await readStatuteCounts(ORG, null);
        expect(s).toEqual({ all: 2, byStatus: { Passed: 1, Repealed: 1, Amended: 0 } });
        // Another org's act is never counted: every statute count is this org's (the page applies the same filter).
        for (const call of h.db.calls.filter((c) => c.table === 'government_legislation')) expect(call.preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
        const m = await readMotionCounts(ORG, null);
        expect(m).toEqual({ all: 4, byStatus: { Open: 1, Voting: 1, Passed: 1, Failed: 0, Cancelled: 0, Withdrawn: 1 } });
    });

    it('one status that could not be read is null, and so is any quick option it is in; never 0', async () => {
        h.db.fail = (call) => (call.head && call.preds.some((p) => p.op === 'eq' && p.col === 'status' && p.val === 'Voting') ? { code: 'XX000', message: 'boom' } : null);
        const c = await readBillCounts(ORG, viewer, null);
        expect(c.byStatus.Voting).toBeNull();
        expect(c.byStatus.Draft).toBe(1);
        expect(c.all).toBe(4);
        expect(quickCountOf(c, ['Voting'])).toBeNull();
        expect(quickCountOf(null, null)).toBeNull();
    });
});

describe('"3 of 7 seats have voted" on a stalled bill, the division\'s rule', () => {
    const chamber = () => {
        h.db.tables.government_positions = [
            { id: 10, organization_id: ORG, name: 'Senate', can_vote_legislation: true, archived_at: null, max_holders: 3, sort_order: 1 },
            { id: 11, organization_id: ORG, name: 'Speaker', can_vote_legislation: true, archived_at: null, max_holders: 1, sort_order: 2 },
            { id: 12, organization_id: ORG, name: 'Clerk', can_vote_legislation: false, archived_at: null, max_holders: 1, sort_order: 3 },
        ];
        h.db.tables.government_position_holders = [
            { id: 1, organization_id: ORG, position_id: 10, user_id: 21, started_at: iso(now - 9 * DAY), ended_at: null, term_ends_at: null },
            { id: 2, organization_id: ORG, position_id: 10, user_id: 22, started_at: iso(now - 9 * DAY), ended_at: null, term_ends_at: null },
            { id: 3, organization_id: ORG, position_id: 11, user_id: 23, started_at: iso(now - 9 * DAY), ended_at: null, term_ends_at: null },
            { id: 4, organization_id: ORG, position_id: 10, user_id: 24, started_at: iso(now - 90 * DAY), ended_at: iso(now - 30 * DAY), term_ends_at: null },
        ];
        h.db.tables.government_legislation_votes = [
            { id: 1, organization_id: ORG, legislation_id: 3, user_id: 21, position_id: 10, vote: 'for' },
            { id: 2, organization_id: ORG, legislation_id: 3, user_id: 23, position_id: 11, vote: 'against' },
            // A vote from a seat no longer held is not a seat that has voted.
            { id: 3, organization_id: ORG, legislation_id: 3, user_id: 24, position_id: 10, vote: 'for' },
            { id: 4, organization_id: ORG, legislation_id: 4, user_id: 22, position_id: 10, vote: 'abstain' },
        ];
    };

    it('every chair of every office that votes (held or empty) and the held ones that voted, exact', async () => {
        chamber();
        const m = await readSeatsVoted(ORG, [3, 4]);
        // Senate 3 chairs (2 held, 1 empty) + Speaker 1: 4 seats.
        expect(m.get(3)).toEqual({ voted: 2, seats: 4 });
        expect(m.get(4)).toEqual({ voted: 1, seats: 4 });
        expect(seatsVotedOf([], [], [])).toEqual({ voted: 0, seats: 0 });
    });

    it("another org's vote on the same bill id, from the same seat and member ids, is never counted (follow-ups 2026-10-31)", async () => {
        chamber();
        // Theirs first by id, so a read that dropped the filter on either the count or the rows would take them.
        h.db.tables.government_legislation_votes = [
            { id: 1, organization_id: OTHER, legislation_id: 4, user_id: 21, position_id: 10, vote: 'for' },
            { id: 2, organization_id: OTHER, legislation_id: 4, user_id: 23, position_id: 11, vote: 'against' },
            ...h.db.tables.government_legislation_votes.map((v) => ({ ...v, id: Number(v.id) + 10 })),
        ];
        const m = await readSeatsVoted(ORG, [3, 4]);
        expect(m.get(3)).toEqual({ voted: 2, seats: 4 });
        expect(m.get(4)).toEqual({ voted: 1, seats: 4 });
    });

    it('the Overview\'s stalled bill row carries it; a failed read says Unavailable on the row (null), never 0', async () => {
        chamber();
        const ok = await readGovOverview(ORG);
        expect(ok.stalledBills).toMatchObject({ state: 'ok' });
        const rows = ok.stalledBills.state === 'ok' ? ok.stalledBills.data.rows : [];
        expect(rows.map((r) => [r.id, r.seatsVoted])).toEqual([[3, { voted: 2, seats: 4 }]]);
        h.db.fail = (call) => (call.table === 'government_legislation_votes' ? { code: 'XX000', message: 'boom' } : null);
        const failed = await readGovOverview(ORG);
        const failedRows = failed.stalledBills.state === 'ok' ? failed.stalledBills.data.rows : [];
        expect(failedRows.map((r) => [r.id, r.seatsVoted])).toEqual([[3, null]]);
    });
});

describe('a holder\'s seating turnout', () => {
    const office = (eligible: number | null) => {
        h.db.tables.government_positions = [{
            id: 30, organization_id: ORG, name: 'Quartermaster-General', archived_at: null, branch_id: null, max_holders: 1,
            fill_method: 'Elected', created_at: iso(now - 99 * DAY), permissions_granted: [],
        }];
        h.db.tables.government_position_holders = [
            { id: 9, organization_id: ORG, position_id: 30, user_id: 21, election_id: 40, started_at: iso(now - DAY), ended_at: null, term_ends_at: null },
        ];
        h.db.tables.government_elections = [{ id: 40, organization_id: ORG, title: 'QMG 2026', status: 'Concluded', total_votes_cast: 41, eligible_voter_count: eligible }];
        h.db.tables.government_election_voter_registry = Array.from({ length: 41 }, (_, i) => ({ id: i + 1, organization_id: ORG, election_id: 40, user_id: 100 + i }));
        h.db.tables.users = [{ id: 21, organization_id: ORG, name: 'ana', display_name: 'Ana', deleted_at: null }];
    };
    const mandateOf = async () => {
        const rec = await readOfficeRecord(ORG, viewer, 30);
        return rec?.holders.state === 'ok' ? rec.holders.data[0]?.mandate : undefined;
    };

    it('the voters (an exact head count) over the electorate snapshot', async () => {
        office(100);
        expect(await mandateOf()).toMatchObject({ electionId: 40, ballotsCast: 41, turnout: 41 });
        const registry = h.db.calls.filter((c) => c.table === 'government_election_voter_registry');
        expect(registry.every((c) => c.head)).toBe(true);
    });

    it('no snapshot, or a registry that could not be read: no turnout (null), never a guess, and the holder still shows', async () => {
        office(null);
        expect((await mandateOf())?.turnout).toBeNull();
        office(100);
        h.db.fail = (call) => (call.table === 'government_election_voter_registry' ? { code: 'XX000', message: 'boom' } : null);
        expect(await mandateOf()).toMatchObject({ ballotsCast: 41, turnout: null });
    });
});
