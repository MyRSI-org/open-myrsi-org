import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, rowsWhere, type Row } from './fixtures/govClockDb';

// =============================================================================
// A seat past its RECORDED term end is not a seat, at read time, at every gate
// =============================================================================
// From v16 a term's end is written when the seat is filled (`term_ends_at`). The terms job only
// RECORDS the lapse later (hourly), so the security boundary is the read: every holder read that
// decides something — vote a bill, veto, vote a restricted motion, issue an order, list my issuing
// offices, the government state, unseat — must treat a seat whose `term_ends_at` has passed as
// ended, whether or not the job has run. A seat with no recorded end is open-ended.
//
// Each gate is DRIVEN through the real function against a row store that honours the live-seat
// predicate (`.is('ended_at', null).or('term_ends_at.is.null,term_ends_at.gt."<now>"')`), with one
// holder whose term ended yesterday, one whose term ends tomorrow and one with no recorded end.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/govClockDb').GovDb,
    broadcasts: [] as Array<{ org: unknown; event: string }>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t) },
        broadcastToOrg: (org: unknown, event: string) => { h.broadcasts.push({ org, event }); return Promise.resolve(); },
        getSystemRoles: async () => ({ client: { id: 1, name: 'Client' } }),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: async () => ({ recipientIds: [], notificationIds: [] }),
    resolveNotifications: async () => 0,
}));

const { castLegislationVote, vetoLegislation, castMotionVote } = await import('../lib/db/government/legislation');
const { createGovernmentOrder } = await import('../lib/db/government/orders');
const { getGovernmentState, removePositionHolder } = await import('../lib/db/government/structure');
const { isSeatLive } = await import('../lib/governmentReadTime');
import { SecurityDenial } from '../lib/errors';

const ORG = 'org-1';
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const NOW = Date.now();

const LAPSED = 10;   // term ended yesterday, not yet recorded
const LIVE = 11;     // term ends tomorrow
const OPEN = 12;     // no recorded end (legacy / an office with no term)

const OFFICE = { id: 3, organization_id: ORG, name: 'Senator', icon: null, fill_method: 'Appointed', can_vote_legislation: true, can_veto_legislation: true, can_issue_orders: true, can_call_elections: false, max_holders: 5 };

function seed(): Record<string, Row[]> {
    return {
        government_positions: [OFFICE],
        government_position_holders: [
            { id: 100, organization_id: ORG, position_id: 3, user_id: LAPSED, started_at: iso(NOW - 90 * DAY), term_ends_at: iso(NOW - DAY), ended_at: null, end_reason: null },
            { id: 101, organization_id: ORG, position_id: 3, user_id: LIVE, started_at: iso(NOW - 90 * DAY), term_ends_at: iso(NOW + DAY), ended_at: null, end_reason: null },
            { id: 102, organization_id: ORG, position_id: 3, user_id: OPEN, started_at: iso(NOW - 900 * DAY), term_ends_at: null, ended_at: null, end_reason: null },
        ],
        government_legislation: [
            { id: 50, organization_id: ORG, title: 'Bill', status: 'Voting' },
            { id: 51, organization_id: ORG, title: 'Passed bill', status: 'Passed' },
        ],
        government_legislation_votes: [],
        government_motions: [
            { id: 60, organization_id: ORG, title: 'Restricted', status: 'Voting', is_secret_ballot: false, restricted_to_position_ids: [3], closes_at: iso(NOW + DAY) },
        ],
        government_motion_votes: [],
        government_orders: [],
        users: [LAPSED, LIVE, OPEN].map((id) => ({ id, organization_id: ORG, name: `U${id}`, role_id: 2, deleted_at: null })),
        settings: [],
    };
}

beforeEach(() => {
    h.db = makeGovDb(seed());
    h.broadcasts = [];
});

const denied = async (p: Promise<unknown>) => {
    try { await p; } catch (e) { return e; }
    return null;
};

describe('isSeatLive — the in-memory twin of the SQL predicate', () => {
    it('an ended seat is not live; a passed term is not live; a future or absent term is', () => {
        expect(isSeatLive({ endedAt: iso(NOW - DAY) }, NOW)).toBe(false);
        expect(isSeatLive({ termEndsAt: iso(NOW - 1) }, NOW)).toBe(false);
        expect(isSeatLive({ termEndsAt: iso(NOW) }, NOW)).toBe(false);          // the end instant is the end
        expect(isSeatLive({ termEndsAt: iso(NOW + 1) }, NOW)).toBe(true);
        expect(isSeatLive({ termEndsAt: null }, NOW)).toBe(true);
        expect(isSeatLive({ term_ends_at: iso(NOW - 1), ended_at: null }, NOW)).toBe(false);
        expect(isSeatLive({ termEndsAt: 'not a date' }, NOW)).toBe(false);      // unreadable ⇒ fail closed
    });
});

describe('the gates', () => {
    it('a lapsed seat cannot vote a bill; a live one and an open-ended one can', async () => {
        const e = await denied(castLegislationVote(50, LAPSED, 3, 'for', ORG));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(h.db.tables.government_legislation_votes).toHaveLength(0);
        await castLegislationVote(50, LIVE, 3, 'for', ORG);
        await castLegislationVote(50, OPEN, 3, 'against', ORG);
        expect(h.db.tables.government_legislation_votes.map((v) => v.user_id)).toEqual([LIVE, OPEN]);
    });

    it('a lapsed seat cannot veto; a live one can', async () => {
        const e = await denied(vetoLegislation(51, LAPSED, 'no', ORG));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(rowsWhere(h.db, 'government_legislation', { id: 51 })[0].status).toBe('Passed');
        await vetoLegislation(51, LIVE, 'no', ORG);
        expect(rowsWhere(h.db, 'government_legislation', { id: 51 })[0].status).toBe('Vetoed');
    });

    it('a lapsed seat cannot vote a motion restricted to its office; a live one can', async () => {
        const e = await denied(castMotionVote(60, LAPSED, 'for', ORG));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(h.db.tables.government_motion_votes).toHaveLength(0);
        await castMotionVote(60, LIVE, 'for', ORG);
        expect(h.db.tables.government_motion_votes.map((v) => v.user_id)).toEqual([LIVE]);
    });

    it('a lapsed seat cannot issue an order; a live one and an open-ended one can', async () => {
        const e = await denied(createGovernmentOrder({ issuerPositionId: 3, title: 'Order', body: 'Do the thing.', status: 'active', appliesToAll: true }, LAPSED, ORG));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(h.db.tables.government_orders).toHaveLength(0);
        await createGovernmentOrder({ issuerPositionId: 3, title: 'Order', body: 'Do the thing.', status: 'active', appliesToAll: true }, LIVE, ORG);
        expect(h.db.tables.government_orders).toHaveLength(1);
        h.db.tables.government_orders.length = 0;
        await createGovernmentOrder({ issuerPositionId: 3, title: 'Order', body: 'Do the thing.', status: 'active', appliesToAll: true }, OPEN, ORG);
        expect(h.db.tables.government_orders).toHaveLength(1);
    });

    it('an issuing office held in ANOTHER org does not count here', async () => {
        h.db.tables.government_position_holders.push({ id: 200, organization_id: 'org-2', position_id: 3, user_id: 77, started_at: iso(NOW - DAY), term_ends_at: null, ended_at: null });
        const e = await denied(createGovernmentOrder({ issuerPositionId: 3, title: 'Order', body: 'Do the thing.', status: 'active', appliesToAll: true }, 77, ORG));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(h.db.tables.government_orders).toHaveLength(0);
    });

    it('the government state lists live seats only', async () => {
        const state = await getGovernmentState(ORG, LIVE);
        expect(state.governmentPositionHolders.map((x) => x.userId).sort()).toEqual([LIVE, OPEN]);
        expect(state.governmentPositionHolders.find((x) => x.userId === LIVE)?.termEndsAt).toBe(iso(NOW + DAY));
        const office = state.governmentPositions.find((p) => p.id === 3);
        expect(office?.currentHolders?.map((x) => x.userId).sort()).toEqual([LIVE, OPEN]);
    });

    it('unseating a lapsed seat writes nothing (its end is the term end, recorded by the terms job); a live seat is removed', async () => {
        const MANAGER = { id: 1, permissions: ['gov:manage', 'gov:admin'] };
        // A lapsed seat is no live seat: the one 404, nothing written.
        await expect(removePositionHolder(100, 'removed', ORG, MANAGER)).rejects.toMatchObject({ httpStatus: 404, clientCode: 'RECORD_GONE' });
        expect(rowsWhere(h.db, 'government_position_holders', { id: 100 })[0]).toMatchObject({ ended_at: null, end_reason: null });
        await removePositionHolder(101, 'removed', ORG, MANAGER);
        expect(rowsWhere(h.db, 'government_position_holders', { id: 101 })[0]).toMatchObject({ end_reason: 'removed' });
    });

    it('unseating fails closed when the holder read fails (it must not skip the apex ceiling)', async () => {
        h.db.fail = (c) => (c.table === 'government_position_holders' && c.verb === 'select' ? { code: 'XX000', message: 'down' } : null);
        await expect(removePositionHolder(101, 'removed', ORG, { id: 1, permissions: ['gov:manage', 'gov:admin'] })).rejects.toThrow();
        expect(h.db.writes('government_position_holders')).toEqual([]);
    });
});
