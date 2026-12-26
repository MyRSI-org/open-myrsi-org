import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, rowsWhere, type Row } from './fixtures/govClockDb';
import type { GovTick } from '../lib/sweeps';

// =============================================================================
// Bills are only flagged; the conclude button is status-guarded and exact
// =============================================================================
// The clock never concludes a bill. A bill in Voting for 14 days is flagged once
// (`stalled_flagged_at`), and the chamber's live seats that have not voted are told (fyi, generic) —
// unless it stalled before the clock was watching (flag, no notice). The button's conclusion now
// carries its status, so a Draft cannot be "concluded" and a Vetoed bill cannot be re-concluded
// back to Passed (which erased the veto); it decides on an exact count past the 1,000-row cap.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/govClockDb').GovDb,
    broadcasts: [] as Array<{ org: unknown; event: string }>,
    notices: [] as Array<Record<string, unknown>>,
    notifyImpl: null as null | ((input: Record<string, unknown>) => Promise<{ recipientIds: number[]; notificationIds: number[] }>),
    /** The org's system Client role cannot be placed (no client in the system roles). */
    clientUnplaced: false,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t) },
        broadcastToOrg: (org: unknown, event: string) => { h.broadcasts.push({ org, event }); return Promise.resolve(); },
        getSystemRoles: async () => (h.clientUnplaced ? { member: { id: 2, name: 'Member' } } : { client: { id: 1, name: 'Client' }, member: { id: 2, name: 'Member' } }),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: async (input: Record<string, unknown>) => {
        h.notices.push(input);
        if (h.notifyImpl) return h.notifyImpl(input);
        const to = input.to as { users?: number[] };
        return { recipientIds: to.users ?? [], notificationIds: [] };
    },
    resolveNotifications: async () => 0,
}));

const { tickBills } = await import('../lib/db/government/govClock');
const { concludeLegislationVote } = await import('../lib/db/government/legislation');
const { isBillStalled } = await import('../lib/governmentReadTime');

const ORG = 'org-1';
const DAY = 86_400_000;
const T0 = Date.parse('2026-09-23T12:17:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

const bill = (id: number, over: Row = {}): Row => ({
    id, organization_id: ORG, title: `Bill ${id}`, status: 'Voting', voting_start: iso(T0 - 15 * DAY), stalled_flagged_at: null,
    votes_for: 0, votes_against: 0, votes_abstain: 0, passed_at: null, voting_end: null, ...over,
});

const tick = (over: Partial<GovTick> = {}): GovTick & { lines: Array<Record<string, unknown>> } => {
    const lines: Array<Record<string, unknown>> = [];
    return {
        organizationId: ORG, job: 'government_windows', nowIso: iso(T0), watchingSince: iso(T0 - 3 * DAY), firstWatchedAt: iso(T0 - 90 * DAY),
        deadlineMs: Date.now() + 60_000, log: (e) => { lines.push(e as Record<string, unknown>); }, lines, ...over,
    };
};

// The chamber: office 3 votes on legislation, office 4 does not. Seats: 10 (voted), 11 (not voted),
// 12 (lapsed term — not a seat), 13 (a Client), 14 (office 4 — not the chamber), 15 (deleted member).
function seed(): Record<string, Row[]> {
    const seat = (id: number, userId: number, positionId: number, over: Row = {}): Row => ({
        id, organization_id: ORG, position_id: positionId, user_id: userId, started_at: iso(T0 - 100 * DAY), term_ends_at: null, ended_at: null, ...over,
    });
    return {
        government_legislation: [bill(1)],
        government_legislation_votes: [{ id: 1, organization_id: ORG, legislation_id: 1, user_id: 10, position_id: 3, vote: 'for', cast_at: iso(T0 - 14 * DAY) }],
        government_positions: [
            { id: 3, organization_id: ORG, can_vote_legislation: true },
            { id: 4, organization_id: ORG, can_vote_legislation: false },
        ],
        government_position_holders: [
            seat(100, 10, 3), seat(101, 11, 3), seat(102, 12, 3, { term_ends_at: iso(T0 - DAY) }), seat(103, 13, 3), seat(104, 14, 4), seat(105, 15, 3),
        ],
        users: [
            { id: 10, organization_id: ORG, role_id: 2, deleted_at: null },
            { id: 11, organization_id: ORG, role_id: 2, deleted_at: null },
            { id: 12, organization_id: ORG, role_id: 2, deleted_at: null },
            { id: 13, organization_id: ORG, role_id: 1, deleted_at: null },
            { id: 14, organization_id: ORG, role_id: 2, deleted_at: null },
            { id: 15, organization_id: ORG, role_id: 2, deleted_at: iso(T0 - DAY) },
        ],
    };
}

beforeEach(() => {
    h.db = makeGovDb(seed());
    h.broadcasts = [];
    h.notices = [];
    h.notifyImpl = null;
    h.clientUnplaced = false;
});

const row = (id: number) => rowsWhere(h.db, 'government_legislation', { id })[0];

describe('isBillStalled', () => {
    it('is a Voting bill whose vote opened 14 days ago or more', () => {
        expect(isBillStalled({ status: 'Voting', votingStart: iso(T0 - 14 * DAY) }, T0)).toBe(true);
        expect(isBillStalled({ status: 'Voting', votingStart: iso(T0 - 14 * DAY + 1) }, T0)).toBe(false);
        expect(isBillStalled({ status: 'Passed', votingStart: iso(T0 - 30 * DAY) }, T0)).toBe(false);
        expect(isBillStalled({ status: 'Voting', votingStart: null }, T0)).toBe(false);
    });
});

describe('tickBills', () => {
    it('flags a bill in Voting for 14 days once, never changes its status, and tells the unvoted live chamber seats only', async () => {
        const t = tick();
        expect(await tickBills(t)).toEqual({ changed: true });
        expect(row(1)).toMatchObject({ status: 'Voting', stalled_flagged_at: iso(T0), voting_end: null, passed_at: null });
        expect(h.notices).toHaveLength(1);
        expect(h.notices[0]).toMatchObject({
            organizationId: ORG, to: { users: [11] }, kind: 'fyi', category: 'work', source: 'government',
            sourceId: 'bill:1', type: 'bill_stalled', link: '?view=government&page=bills&bill=1',
        });
        expect(JSON.stringify(h.notices[0])).not.toContain('Bill 1');
        expect(t.lines).toEqual([
            { subject: 'government_bill', recordId: '1', outcome: 'flagged' },
            { subject: 'government_bill', recordId: '1', outcome: 'told', count: 1 },
        ]);
        // Flagged once: the next tick does nothing.
        const again = tick({ nowIso: iso(T0 + 5 * 60_000) });
        expect(await tickBills(again)).toEqual({ changed: false });
        expect(h.notices).toHaveLength(1);
        expect(row(1).status).toBe('Voting');
    });

    it('leaves a bill under 14 days, and a bill not in Voting, alone', async () => {
        h.db.tables.government_legislation = [bill(1, { voting_start: iso(T0 - 13 * DAY) }), bill(2, { status: 'Passed', voting_start: iso(T0 - 40 * DAY) })];
        expect(await tickBills(tick())).toEqual({ changed: false });
        expect(h.db.writes()).toEqual([]);
    });

    it('a bill that stalled before the clock was watching is flagged with no notice', async () => {
        h.db.tables.government_legislation = [bill(1, { voting_start: iso(T0 - 40 * DAY) })];
        const t = tick({ watchingSince: iso(T0 - 60_000) });
        await tickBills(t);
        expect(row(1).stalled_flagged_at).toBe(iso(T0));
        expect(h.notices).toEqual([]);
        expect(t.lines).toEqual([{ subject: 'government_bill', recordId: '1', outcome: 'flagged' }]);
    });

    it('a notice that throws un-flags the bill so the next tick flags and tells again', async () => {
        h.notifyImpl = async () => { throw new Error('down'); };
        const t = tick();
        await tickBills(t);
        expect(row(1).stalled_flagged_at).toBeNull();
        expect(t.lines.map((l) => l.outcome)).toEqual(['flagged', 'failed']);
        h.notifyImpl = null;
        await tickBills(tick({ nowIso: iso(T0 + 5 * 60_000) }));
        expect(row(1).stalled_flagged_at).toBe(iso(T0 + 5 * 60_000));
        expect(h.notices).toHaveLength(2);
    });

    // An org whose Client role cannot be placed (getSystemRoles answers no client on a failed roles read too) used to flag, fail
    // and un-flag every five minutes; holding the flag instead lost the notice for good. Now the flag is released and the retry
    // held to once an hour, so the chamber is told once the role is placed. Mutants: hold the flag and member 11 is never told;
    // drop the hourly hold and the five-minute tick flags and fails again.
    it('the Client role cannot be placed: nobody told, the flag released, retried hourly, told once the role is placed', async () => {
        h.clientUnplaced = true;
        const t = tick();
        expect(await tickBills(t)).toEqual({ changed: true });
        expect(t.lines.map((l) => l.outcome)).toEqual(['flagged', 'failed']);
        expect(row(1).stalled_flagged_at).toBeNull();
        expect(h.notices).toEqual([]);

        // Held: the five-minute ticks inside the hour leave it alone, even once the role is placed.
        const again = tick({ nowIso: iso(T0 + 5 * 60_000) });
        expect(await tickBills(again)).toEqual({ changed: false });
        expect(again.lines).toEqual([]);
        h.clientUnplaced = false;
        const placed = tick({ nowIso: iso(T0 + 55 * 60_000) });
        expect(await tickBills(placed)).toEqual({ changed: false });
        expect(placed.lines).toEqual([]);
        expect(h.notices).toEqual([]);

        // The hourly retry: flagged and the unvoted live seat told.
        const hourly = tick({ nowIso: iso(T0 + 60 * 60_000) });
        expect(await tickBills(hourly)).toEqual({ changed: true });
        expect(hourly.lines.map((l) => l.outcome)).toEqual(['flagged', 'told']);
        expect(row(1).stalled_flagged_at).toBe(iso(T0 + 60 * 60_000));
        expect(h.notices).toHaveLength(1);
        expect(h.notices[0]).toMatchObject({ to: { users: [11] }, type: 'bill_stalled' });
    });

    it('everyone voted: flagged, told_nobody, no notice written', async () => {
        h.db.tables.government_legislation_votes.push({ id: 2, organization_id: ORG, legislation_id: 1, user_id: 11, position_id: 3, vote: 'against', cast_at: iso(T0 - DAY) });
        const t = tick();
        await tickBills(t);
        expect(h.notices).toEqual([]);
        expect(t.lines.map((l) => l.outcome)).toEqual(['flagged', 'told_nobody']);
    });

    it('reads the votes exactly past the 1,000-row cap (a voter on page two is not told)', async () => {
        const many = Array.from({ length: 1200 }, (_, i) => ({ id: 100 + i, organization_id: ORG, legislation_id: 1, user_id: 1000 + i, position_id: 3, vote: 'for', cast_at: iso(T0 - DAY) }));
        many[1100] = { ...many[1100], user_id: 11 };
        many[1150] = { ...many[1150], user_id: 10 };
        h.db.tables.government_legislation_votes = many;
        await tickBills(tick());
        expect(h.notices).toEqual([]);
    });

    it('two ticks racing flag once and tell once', async () => {
        const a = tick();
        const b = tick();
        await Promise.all([tickBills(a), tickBills(b)]);
        expect([...a.lines, ...b.lines].filter((l) => l.outcome === 'flagged')).toHaveLength(1);
        expect(h.notices).toHaveLength(1);
    });

    it('refuses a tick with no org', async () => {
        await expect(tickBills(tick({ organizationId: '' }))).rejects.toThrow(/organizationId is required/);
    });
});

describe('concludeLegislationVote — the button', () => {
    it('concludes only a bill in Voting: a Vetoed bill is not re-concluded, a Draft is not concluded', async () => {
        h.db.tables.government_legislation = [bill(1, { status: 'Vetoed', votes_for: 9 }), bill(2, { status: 'Draft' })];
        expect(await concludeLegislationVote(1, ORG)).toBeNull();
        expect(await concludeLegislationVote(2, ORG)).toBeNull();
        expect(row(1).status).toBe('Vetoed');
        expect(row(2).status).toBe('Draft');
        expect(h.db.writes()).toEqual([]);
        expect(h.broadcasts).toEqual([]);
    });

    it('decides on an exact count past the 1,000-row cap and writes it with the result', async () => {
        h.db.tables.government_legislation_votes = [
            ...Array.from({ length: 900 }, (_, i) => ({ id: i + 1, organization_id: ORG, legislation_id: 1, user_id: i + 1, position_id: 3, vote: 'against', cast_at: iso(T0 - DAY) })),
            ...Array.from({ length: 950 }, (_, i) => ({ id: 5000 + i, organization_id: ORG, legislation_id: 1, user_id: 5000 + i, position_id: 3, vote: 'for', cast_at: iso(T0 - DAY) })),
        ];
        const r = await concludeLegislationVote(1, ORG);
        expect(r).toEqual({ id: 1, title: 'Bill 1', status: 'Passed' });
        expect(row(1)).toMatchObject({ status: 'Passed', votes_for: 950, votes_against: 900 });
        expect(h.broadcasts).toEqual([{ org: ORG, event: 'government_update' }]);
    });

    it('counts only this org\'s votes', async () => {
        h.db.tables.government_legislation_votes = [
            { id: 1, organization_id: ORG, legislation_id: 1, user_id: 10, position_id: 3, vote: 'against', cast_at: iso(T0 - DAY) },
            ...Array.from({ length: 3 }, (_, i) => ({ id: 50 + i, organization_id: 'org-2', legislation_id: 1, user_id: 50 + i, position_id: 3, vote: 'for', cast_at: iso(T0 - DAY) })),
        ];
        expect(await concludeLegislationVote(1, ORG)).toMatchObject({ status: 'Failed' });
        expect(row(1)).toMatchObject({ votes_for: 0, votes_against: 1 });
    });

    it('a running recount racing the conclusion never overwrites it', async () => {
        const { castLegislationVote } = await import('../lib/db/government/legislation');
        h.db.after = (c) => {
            if (c.table === 'government_legislation_votes' && c.verb === 'insert') Object.assign(row(1), { status: 'Passed', votes_for: 42 });
        };
        await castLegislationVote(1, 11, 3, 'against', ORG);
        expect(row(1)).toMatchObject({ status: 'Passed', votes_for: 42, votes_against: 0 });
    });

    it('two concurrent concludes conclude once', async () => {
        const [a, b] = await Promise.all([concludeLegislationVote(1, ORG), concludeLegislationVote(1, ORG)]);
        expect([a, b].filter((x) => x !== null)).toHaveLength(1);
    });

    it('refuses without an org', async () => {
        await expect(concludeLegislationVote(1, '')).rejects.toThrow(/organizationId is required/);
    });
});
