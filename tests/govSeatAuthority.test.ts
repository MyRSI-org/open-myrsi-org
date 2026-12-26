import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, rowsWhere, type Row } from './fixtures/govClockDb';

// =============================================================================
// Seats carry their powers, in every government, decided in the database layer
// =============================================================================
// gov:elected_official and gov:issue_orders are retired; the writers sit on gov:view and the LIVE SEAT decides:
//   create / propose a bill  a live seat that can propose (a named sponsor office is one of the author's own);
//   update a bill            the author's own Draft only (it was any bill not in Voting, any author's);
//   vote on a bill           a live seat in the named office that can vote;
//   veto                     a live seat that can veto;
//   issue an order           a live seat that can issue (create, every edit of a draft, publish);
//   revoke an order          the author while in the office, its current holder with the power to issue, or gov:admin —
//                            never gov:manage; call an election the electoral officer, or a live seat that
//                            can call one; raise a motion gov:manage, or a live seat that can propose. A
//                            seat counts only while live (term not past), in this org, in an office that was
//                            not abolished.

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/govClockDb').GovDb }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: () => Promise.resolve(),
        getSystemRoles: async () => ({ client: { id: 1, name: 'Client' } }),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: async () => 0,
}));

const legislation = await import('../lib/db/government/legislation');
const orders = await import('../lib/db/government/orders');
const elections = await import('../lib/db/government/elections');
const { SecurityDenial } = await import('../lib/errors');
const { fullPermissionMap } = await import('../api/services');
const { holdsSeatPower, readLiveSeatsOf, assertSeatPower } = await import('../lib/db/government/seatAuthority');

const ORG = 'org-1';
const NOW = Date.now();
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

// Members: a seated Member (senator), an Admin with every role permission and no seat, a minister (issues orders),
// a speaker (calls elections), a president (veto), a former minister (author of an order, seat ended).
const SENATOR = 101;
const ADMIN = 102;
const MINISTER = 103;
const SPEAKER = 104;
const PRESIDENT = 105;
const FORMER = 106;
const MEMBER = 107;
// A judge, a judge in an abolished court, a judge whose seat ended.
const JUDGE = 108;
const JUDGE_ABOLISHED = 109;
const JUDGE_ENDED = 110;
const ADMIN_PERMS = ['gov:view', 'gov:participate', 'gov:manage', 'gov:admin', 'gov:electoral_officer', 'gov:elected_official', 'gov:issue_orders'];
const actor = (id: number, permissions: string[] = ['gov:view', 'gov:participate']) => ({ id, permissions });

const POS = { senate: 1, ministry: 2, speaker: 3, president: 4, abolished: 5, otherOrg: 6, title: 7, house: 8, court: 9, oldCourt: 10 };
const position = (id: number, over: Row): Row => ({
    id, organization_id: ORG, name: `Office ${id}`, icon: null, branch_id: null, fill_method: 'Elected', max_holders: 5,
    archived_at: null, permissions_granted: [], can_propose_legislation: false, can_vote_legislation: false,
    can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, term_length_days: null, ...over,
});
const seat = (id: number, positionId: number, userId: number, over: Row = {}): Row => ({
    id, organization_id: ORG, position_id: positionId, user_id: userId, started_at: iso(NOW - 30 * DAY), ended_at: null, term_ends_at: null, ...over,
});
const bill = (id: number, over: Row = {}): Row => ({
    id, organization_id: ORG, title: `Bill ${id}`, body: '', status: 'Draft', author_id: SENATOR, sponsor_position_id: null, ...over,
});
const order = (id: string, over: Row = {}): Row => ({
    id, organization_id: ORG, title: `Order ${id}`, body: 'Body', status: 'active', issuer_user_id: MINISTER, issuer_position_id: POS.ministry,
    effective_at: iso(NOW - DAY), expires_at: null, issued_at: iso(NOW - DAY), created_at: iso(NOW - DAY), ...over,
});

beforeEach(() => {
    h.db = makeGovDb({
        government_positions: [
            position(POS.senate, { can_propose_legislation: true, can_vote_legislation: true }),
            position(POS.ministry, { can_issue_orders: true, fill_method: 'Appointed' }),
            position(POS.speaker, { can_call_elections: true }),
            position(POS.president, { can_veto_legislation: true }),
            position(POS.abolished, { can_propose_legislation: true, can_vote_legislation: true, archived_at: iso(NOW - DAY) }),
            position(POS.otherOrg, { organization_id: 'org-2', can_propose_legislation: true, can_vote_legislation: true, can_issue_orders: true }),
            position(POS.title, { fill_method: 'Appointed' }),
            // A second voting office in this org that the senator does NOT hold.
            position(POS.house, { can_vote_legislation: true }),
            position(POS.court, { can_judge: true, fill_method: 'Appointed' }),
            position(POS.oldCourt, { can_judge: true, fill_method: 'Appointed', archived_at: iso(NOW - DAY) }),
        ],
        government_position_holders: [
            seat(1, POS.senate, SENATOR),
            seat(2, POS.ministry, MINISTER),
            seat(3, POS.speaker, SPEAKER),
            seat(4, POS.president, PRESIDENT),
            seat(5, POS.ministry, FORMER, { ended_at: iso(NOW - DAY), end_reason: 'removed' }),
            seat(6, POS.title, MEMBER),
            seat(7, POS.court, JUDGE),
            seat(8, POS.oldCourt, JUDGE_ABOLISHED),
            seat(9, POS.court, JUDGE_ENDED, { ended_at: iso(NOW - DAY), end_reason: 'removed' }),
        ],
        government_legislation: [
            bill(10),
            bill(11, { status: 'Voting' }),
            bill(12, { status: 'Passed' }),
            bill(13, { author_id: ADMIN }),
            bill(14, { status: 'Proposed' }),
        ],
        government_legislation_votes: [],
        government_orders: [
            order('o-mine'), order('o-former', { issuer_user_id: FORMER }),
            order('o-draft', { status: 'draft', issued_at: null }),
            order('o-foreign', { organization_id: 'org-2' }),
        ],
        government_elections: [],
        government_motions: [],
        users: [SENATOR, ADMIN, MINISTER, SPEAKER, PRESIDENT, FORMER, MEMBER, JUDGE, JUDGE_ABOLISHED, JUDGE_ENDED].map((id) => ({ id, organization_id: ORG, deleted_at: null })),
    });
});

const refusal = async (fn: () => Promise<unknown>): Promise<unknown> => fn().then(() => null, (e: unknown) => e);
const expectDenied = async (fn: () => Promise<unknown>, words: string | RegExp) => {
    const err = await refusal(fn);
    expect(err, 'expected a refusal').toBeInstanceOf(SecurityDenial);
    // A 403 in words: a RenderableDenial (the dispatcher forwards status, code and words; a plain SecurityDenial is a 500).
    expect((err as { httpStatus?: number }).httpStatus, 'a refusal the member is told about is a 403').toBe(403);
    if (typeof words === 'string') expect((err as Error).message).toBe(words);
    else expect((err as Error).message).toMatch(words);
};

describe('the map: the retired permissions gate nothing, gov:view is the floor, the officer keeps what keeps', () => {
    it('no action is gated on gov:elected_official or gov:issue_orders any more', () => {
        const gated = Object.entries(fullPermissionMap).filter(([, p]) => p === 'gov:elected_official' || p === 'gov:issue_orders');
        expect(gated).toEqual([]);
    });
    it.each([
        'gov:create_legislation', 'gov:update_legislation', 'gov:propose_legislation', 'gov:cast_legislation_vote', 'gov:veto_legislation',
        'gov:create_order', 'gov:update_order', 'gov:revoke_order', 'gov:delete_order', 'gov:create_election', 'gov:call_by_election', 'gov:create_motion',
    ])('%s sits on gov:view (the seat decides in the database layer)', (action) => {
        expect(fullPermissionMap[action]).toBe('gov:view');
    });
    it.each(['gov:update_election', 'gov:advance_election', 'gov:cancel_election', 'gov:void_election', 'gov:certify_results'])(
        '%s stays the electoral officer\'s (a calling seat calls, nothing more)', (action) => {
            expect(fullPermissionMap[action]).toBe('gov:electoral_officer');
        },
    );
});

describe('bills', () => {
    it('a seated Member drafts a bill, sponsored by their own proposing seat', async () => {
        await legislation.createLegislation({ title: 'Act', userId: SENATOR, sponsorPositionId: POS.senate }, ORG);
        expect(rowsWhere(h.db, 'government_legislation', { title: 'Act' })).toHaveLength(1);
    });

    it('an Admin with every role permission and no seat is refused, in words, and nothing is written', async () => {
        await expectDenied(() => legislation.createLegislation({ title: 'Act', userId: ADMIN }, ORG), 'You need a seat that can propose bills to do that.');
        // Bill 13 is the Admin's own Draft: the author alone proposes, and only from a proposing seat.
        await expectDenied(() => legislation.proposeLegislation(13, ORG, ADMIN), 'You need a seat that can propose bills to do that.');
        expect(h.db.writes('government_legislation')).toEqual([]);
        expect(rowsWhere(h.db, 'government_legislation', { id: 13 })[0].status).toBe('Draft');
    });

    it('a sponsor office must be one of the author\'s own proposing seats', async () => {
        await expectDenied(() => legislation.createLegislation({ title: 'Act', userId: SENATOR, sponsorPositionId: POS.president }, ORG), 'You need a seat that can propose bills to do that.');
    });

    it('a seated Member puts a draft on the floor', async () => {
        await legislation.proposeLegislation(10, ORG, SENATOR);
        expect(rowsWhere(h.db, 'government_legislation', { id: 10 })[0].status).toBe('Proposed');
    });

    it('a lapsed seat, an abolished office and another org\'s office propose nothing', async () => {
        h.db.tables.government_position_holders[0].term_ends_at = iso(NOW - 1000);
        await expectDenied(() => legislation.proposeLegislation(10, ORG, SENATOR), 'You need a seat that can propose bills to do that.');
        h.db.tables.government_position_holders.push(seat(20, POS.abolished, SENATOR), seat(21, POS.otherOrg, SENATOR, { organization_id: 'org-2' }));
        await expectDenied(() => legislation.proposeLegislation(10, ORG, SENATOR), 'You need a seat that can propose bills to do that.');
        expect(rowsWhere(h.db, 'government_legislation', { id: 10 })[0].status).toBe('Draft');
    });

    it('an author edits their own Draft; another author\'s draft and a proposed bill are refused', async () => {
        await legislation.updateLegislation(10, { title: 'Renamed' }, ORG, SENATOR);
        expect(rowsWhere(h.db, 'government_legislation', { id: 10 })[0].title).toBe('Renamed');
        await expectDenied(() => legislation.updateLegislation(13, { title: 'Hijack' }, ORG, SENATOR), 'Only the author can edit this bill.');
        await expect(legislation.updateLegislation(14, { title: 'Late' }, ORG, SENATOR)).rejects.toThrow(/Only a draft can be edited/);
        await expect(legislation.updateLegislation(12, { title: 'Law rewrite' }, ORG, SENATOR)).rejects.toThrow(/Only a draft can be edited/);
        expect(rowsWhere(h.db, 'government_legislation', { id: 13 })[0].title).toBe('Bill 13');
        expect(rowsWhere(h.db, 'government_legislation', { id: 12 })[0].title).toBe('Bill 12');
    });

    it('a seated Member votes through their voting seat', async () => {
        await legislation.castLegislationVote(11, SENATOR, POS.senate, 'for', ORG);
        expect(rowsWhere(h.db, 'government_legislation_votes', { legislation_id: 11 })).toEqual([
            expect.objectContaining({ user_id: SENATOR, position_id: POS.senate, vote: 'for' }),
        ]);
    });

    it('a bill vote stays one cast: a second vote is refused by the one-vote key in words, the first stands', async () => {
        await legislation.castLegislationVote(11, SENATOR, POS.senate, 'for', ORG);
        h.db.fail = (call) => (call.table === 'government_legislation_votes' && call.verb === 'insert' ? { code: '23505', message: 'duplicate key value' } : null);
        const again = await legislation.castLegislationVote(11, SENATOR, POS.senate, 'against', ORG).then(() => null, (e: unknown) => e as { message: string; httpStatus?: number });
        expect(again?.message).toBe(legislation.ALREADY_VOTED_WORDS.bill);
        expect(again?.httpStatus).toBe(409);
        expect(rowsWhere(h.db, 'government_legislation_votes', { legislation_id: 11 }).map((v) => v.vote)).toEqual(['for']);
    });

    it('a vote through a seat the member does not hold, or one that cannot vote, is refused in words', async () => {
        await expectDenied(() => legislation.castLegislationVote(11, ADMIN, POS.senate, 'for', ORG), 'You need a seat that can vote on bills to do that.');
        await expectDenied(() => legislation.castLegislationVote(11, PRESIDENT, POS.president, 'for', ORG), 'You need a seat that can vote on bills to do that.');
        expect(h.db.writes('government_legislation_votes')).toEqual([]);
    });

    // The vote names an office, and it must be one the voter holds. A senator (who holds a voting seat) voting
    // through the House's office would record a public vote as another chamber's.
    it('a member with a voting seat cannot vote through an office they do not hold', async () => {
        await expectDenied(() => legislation.castLegislationVote(11, SENATOR, POS.house, 'for', ORG), 'You need a seat that can vote on bills to do that.');
        expect(h.db.writes('government_legislation_votes')).toEqual([]);
    });

    // A sponsor office changed on edit is one of the author's own proposing seats, never any office.
    it('an edit that names another office as sponsor is refused, and nothing is written', async () => {
        await expectDenied(() => legislation.updateLegislation(10, { title: 'Hijack', sponsorPositionId: POS.president }, ORG, SENATOR), 'You need a seat that can propose bills to do that.');
        expect(rowsWhere(h.db, 'government_legislation', { id: 10 })[0]).toMatchObject({ title: 'Bill 10', sponsor_position_id: null });
        expect(h.db.writes('government_legislation')).toEqual([]);
    });

    // The author and the Draft status ride the write, so a bill proposed between the read and the write is not edited.
    it('a draft proposed between the read and the write is not edited', async () => {
        h.db.after = (c) => {
            if (c.table === 'government_legislation' && c.verb === 'select') rowsWhere(h.db, 'government_legislation', { id: 10 })[0].status = 'Proposed';
        };
        await expect(legislation.updateLegislation(10, { title: 'Late' }, ORG, SENATOR)).rejects.toThrow('This bill is no longer a draft.');
        expect(rowsWhere(h.db, 'government_legislation', { id: 10 })[0].title).toBe('Bill 10');
    });

    it('another member\'s bill is refused as a 403 in words; a missing one is ONE 404', async () => {
        await expectDenied(() => legislation.updateLegislation(13, { title: 'Hijack' }, ORG, SENATOR), 'Only the author can edit this bill.');
        const gone = await refusal(() => legislation.updateLegislation(999, { title: 'x' }, ORG, SENATOR));
        expect((gone as { httpStatus?: number }).httpStatus).toBe(404);
        expect((gone as Error).message).toBe('That bill is no longer available.');
    });

    it('only a seat with a veto vetoes', async () => {
        await expectDenied(() => legislation.vetoLegislation(12, SENATOR, 'no', ORG), 'You need a seat with a veto to do that.');
        await legislation.vetoLegislation(12, PRESIDENT, 'no', ORG);
        expect(rowsWhere(h.db, 'government_legislation', { id: 12 })[0].status).toBe('Vetoed');
    });
});

describe('a full page of seats is refused, never trusted', () => {
    // A member holding 100 rows could be one whose 101st is the one that matters.
    it('100 seat rows: the seat read throws and the bill is not written', async () => {
        for (let i = 0; i < 99; i++) h.db.tables.government_position_holders.push(seat(1000 + i, POS.title, SENATOR));
        expect(rowsWhere(h.db, 'government_position_holders', { user_id: SENATOR })).toHaveLength(100);
        await expect(legislation.createLegislation({ title: 'Act', userId: SENATOR, sponsorPositionId: POS.senate }, ORG)).rejects.toThrow('Could not read your offices.');
        expect(h.db.writes('government_legislation')).toEqual([]);
    });
});

describe('orders', () => {
    const input = { issuerPositionId: POS.ministry, title: 'Curfew', body: 'Lights out.', appliesToAll: true };

    it('no issuing seat: refused in words (the 403 the dispatcher forwards), nothing written', async () => {
        await expectDenied(() => orders.createGovernmentOrder(input, ADMIN, ORG), 'You need a seat that can issue orders to do that.');
        expect(h.db.writes('government_orders')).toEqual([]);
    });

    it('a member in an issuing seat issues', async () => {
        await orders.createGovernmentOrder({ ...input, status: 'active' }, MINISTER, ORG);
        expect(rowsWhere(h.db, 'government_orders', { title: 'Curfew' })).toEqual([expect.objectContaining({ status: 'active', issuer_user_id: MINISTER })]);
    });

    it('an abolished issuing office issues nothing', async () => {
        h.db.tables.government_positions.find((p) => p.id === POS.ministry)!.archived_at = iso(NOW - 1000);
        await expectDenied(() => orders.createGovernmentOrder(input, MINISTER, ORG), 'You need a seat that can issue orders to do that.');
    });

    it('the author in the office revokes, signed with the office', async () => {
        await orders.revokeGovernmentOrder('o-mine', 'Done.', actor(MINISTER), ORG);
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-mine' })[0]).toMatchObject({ status: 'revoked', revoked_by_user_id: MINISTER, revoked_by_position_id: POS.ministry });
    });

    it('whoever holds the office now with the power to issue revokes a predecessor\'s order', async () => {
        await orders.revokeGovernmentOrder('o-former', 'Superseded.', actor(MINISTER), ORG);
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-former' })[0]).toMatchObject({ status: 'revoked', revoked_by_user_id: MINISTER, revoked_by_position_id: POS.ministry });
    });

    it('the author who left the office, gov:manage and an unrelated seat are refused; nothing is written', async () => {
        await expectDenied(() => orders.revokeGovernmentOrder('o-former', 'x', actor(FORMER), ORG), orders.REVOKE_REFUSED_WORDS);
        await expectDenied(() => orders.revokeGovernmentOrder('o-mine', 'x', actor(SENATOR, ['gov:view', 'gov:manage', 'gov:electoral_officer']), ORG), orders.REVOKE_REFUSED_WORDS);
        expect(h.db.writes('government_orders')).toEqual([]);
    });

    it('gov:admin revokes from outside the office, signed with no office', async () => {
        await orders.revokeGovernmentOrder('o-former', 'Lapsed author.', actor(ADMIN, ADMIN_PERMS), ORG);
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-former' })[0]).toMatchObject({ status: 'revoked', revoked_by_user_id: ADMIN, revoked_by_position_id: null });
    });

    // A holder of the issuing office WITHOUT the power to issue revokes only their own orders.
    it('a holder of the office that lost its power to issue cannot revoke someone else\'s order', async () => {
        h.db.tables.government_positions.find((p) => p.id === POS.ministry)!.can_issue_orders = false;
        h.db.tables.government_position_holders.push(seat(30, POS.ministry, PRESIDENT));
        await expectDenied(() => orders.revokeGovernmentOrder('o-mine', 'x', actor(PRESIDENT), ORG), orders.REVOKE_REFUSED_WORDS);
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-mine' })[0].status).toBe('active');
        expect(h.db.writes('government_orders')).toEqual([]);
    });

    // Another org's order is not here. Missing and foreign are ONE 404 in words, never a 500, and nothing is written,
    // gov:admin included.
    it('another org\'s order is ONE 404 for revoke, edit and delete, and is never touched', async () => {
        for (const run of [
            () => orders.revokeGovernmentOrder('o-foreign', 'x', actor(ADMIN, ADMIN_PERMS), ORG),
            () => orders.updateGovernmentOrder('o-foreign', { title: 'x' }, MINISTER, ORG),
            () => orders.deleteGovernmentOrder('o-foreign', MINISTER, ORG),
            () => orders.revokeGovernmentOrder('o-missing', 'x', actor(ADMIN, ADMIN_PERMS), ORG),
        ]) {
            const err = await refusal(run);
            expect((err as Error).name).toBe('RenderableDenial');
            expect((err as { httpStatus?: number }).httpStatus).toBe(404);
            expect((err as Error).message).toBe(orders.ORDER_GONE_WORDS);
        }
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-foreign' })[0]).toMatchObject({ status: 'active', organization_id: 'org-2' });
        expect(h.db.writes('government_orders')).toEqual([]);
    });

    it('another member\'s draft is the same 404 (drafts are their author\'s alone); the author edits and deletes it', async () => {
        for (const run of [
            () => orders.updateGovernmentOrder('o-draft', { title: 'x' }, SENATOR, ORG),
            () => orders.deleteGovernmentOrder('o-draft', SENATOR, ORG),
        ]) {
            const err = await refusal(run);
            expect((err as { httpStatus?: number }).httpStatus).toBe(404);
        }
        expect(h.db.writes('government_orders')).toEqual([]);
        await orders.updateGovernmentOrder('o-draft', { title: 'Mine' }, MINISTER, ORG);
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-draft' })[0].title).toBe('Mine');
        await orders.deleteGovernmentOrder('o-draft', MINISTER, ORG);
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-draft' })).toEqual([]);
    });

    it('the author while in an office that lost its power to issue still revokes their own order', async () => {
        h.db.tables.government_positions.find((p) => p.id === POS.ministry)!.can_issue_orders = false;
        await orders.revokeGovernmentOrder('o-mine', 'Done.', actor(MINISTER), ORG);
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-mine' })[0].status).toBe('revoked');
    });
});

describe('elections and motions', () => {
    const election = { title: 'Senate', positionId: POS.senate };

    it('a calling seat calls an election; the officer does; a member with neither is refused in words', async () => {
        await elections.createElection(election, ORG, actor(SPEAKER));
        await elections.createElection(election, ORG, actor(ADMIN, ['gov:view', 'gov:electoral_officer']));
        expect(rowsWhere(h.db, 'government_elections', { position_id: POS.senate }).map((e) => e.created_by_id)).toEqual([SPEAKER, ADMIN]);
        await expectDenied(() => elections.createElection(election, ORG, actor(MEMBER)),
            'You need a seat that can call elections, or to be an electoral officer, to do that.');
        await expectDenied(() => elections.callByElection(election, ORG, actor(MEMBER)),
            'You need a seat that can call elections, or to be an electoral officer, to do that.');
    });

    it('the caller is the actor, never a client-sent userId', async () => {
        await elections.createElection({ ...election, userId: MEMBER } as never, ORG, actor(SPEAKER));
        expect(rowsWhere(h.db, 'government_elections', { position_id: POS.senate })[0].created_by_id).toBe(SPEAKER);
    });

    it('a motion is raised by gov:manage or a proposing seat; a plain member is refused', async () => {
        await legislation.createMotion({ title: 'By seat' }, ORG, actor(SENATOR));
        await legislation.createMotion({ title: 'By manager' }, ORG, actor(ADMIN, ['gov:view', 'gov:manage']));
        expect(rowsWhere(h.db, 'government_motions', {}).map((m) => [m.title, m.created_by_id])).toEqual([['By seat', SENATOR], ['By manager', ADMIN]]);
        await expectDenied(() => legislation.createMotion({ title: 'No' }, ORG, actor(MEMBER)),
            'You need a seat that can propose, or to manage the government, to raise a motion.');
    });
});

describe('the judge power: a live seat in an office that can judge', () => {
    it('a live judging seat judges; a title seat, an issuing seat, a seat that ended and an abolished court do not', async () => {
        expect(await holdsSeatPower(ORG, JUDGE, 'judge')).toBe(true);
        expect(await holdsSeatPower(ORG, MEMBER, 'judge')).toBe(false);
        expect(await holdsSeatPower(ORG, MINISTER, 'judge')).toBe(false);
        expect(await holdsSeatPower(ORG, JUDGE_ENDED, 'judge')).toBe(false);
        expect(await holdsSeatPower(ORG, JUDGE_ABOLISHED, 'judge')).toBe(false);
    });

    it('a seat that only judges carries a power, and the refusal says what would let the member do it', async () => {
        const [court] = await readLiveSeatsOf(ORG, JUDGE);
        expect([...court.powers]).toEqual(['judge']);
        const err = await refusal(() => assertSeatPower(ORG, MEMBER, 'judge'));
        expect((err as { httpStatus?: number }).httpStatus).toBe(403);
        expect((err as Error).message).toBe('You need a seat that can judge cases to do that.');
    });
});
