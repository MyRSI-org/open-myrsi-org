// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';
import type { SpineInput } from './fixtures/fleetSpine';

// =============================================================================
// The loan clock (lib/db/sweeps/fleet.ts halves 4 and 5). The lease FAILS OPEN, so two replicas can run one tick: each
// stage is claim-first by the id list under its state guard, and only the rows a run flipped are told. Only orgs with
// Fleet on, not suspended, are read or claimed. Day three tells fleet staff once, the owner left out. A backlog past
// PostgREST's 1,000 rows is told across ticks, each loan once.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    sent: [] as SpineInput[],
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    h.db = makeFleetDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/notifications.js', async () => (await import('./fixtures/fleetSpine')).spineOn(() => h.db, () => h.sent));

const W = await import('./fixtures/fleetLoanWorld');
const { ORG, OTHER, M, HULL, isoIn, HOUR, DAY } = W;
const { STAFF } = await import('./fixtures/fleetSpine');
const { cache } = await import('../lib/cache');
const { runFleetClock, FLEET_CLOCK_BATCH } = await import('../lib/db/sweeps/fleet');
const { _resetSharedReads } = await import('../lib/sharedRead');

let seq = 0;
const uuid = () => `c10c0000-0000-4000-8000-${(++seq).toString(16).padStart(12, '0')}`;
const loans = () => h.db.tables.fleet_loans as Row[];
const sentOf = (type: string) => h.sent.filter((n) => n.type === type);

/** An issued loan, open, due `dueMs` from now (negative: past), on hull `userShipId` of `org`, borrowed by `borrower`. */
function loan(userShipId: number, borrower: number, dueMs: number, org = ORG, overdueTold = 0): string {
    const id = uuid();
    loans().push({
        id, organization_id: org, user_ship_id: userShipId, source: 'issued', borrower_user_id: borrower, borrower_org_id: null,
        borrower_guest_user_id: null, borrower_label: null, alliance_term_id: null, issued_by: borrower, issued_at: isoIn(-5 * DAY),
        due_at: isoIn(dueMs), condition_out: 'flyable', handover_note: null, extended_count: 0, nudged_at: null, nudge_count: 0,
        overdue_told: overdueTold, returned_at: null, returned_by: null, return_outcome: null, condition_back: null, created_at: isoIn(-5 * DAY),
    });
    const hull = h.db.tables.user_ships.find((r) => r.id === userShipId);
    if (hull) Object.assign(hull, { lent_out: true, status: 'Lent' });
    return id;
}

/**
 * A second replica's whole tick lands between this run's read and its first claim of `table`: the run's claim must find
 * the rows already flipped and tell nobody (the deterministic form of two replicas in one tick).
 */
function secondReplicaBeforeFirstClaim(table: string): void {
    type Then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => unknown;
    type B = { update: (p: unknown) => B; then: Then };
    const client = h.db.client as unknown as { from: (t: string) => B };
    const real = client.from;
    client.from = (t: string) => {
        const b = real(t);
        if (t !== table) return b;
        const update = b.update.bind(b);
        let updating = false;
        b.update = (p: unknown) => { updating = true; return update(p); };
        const then = b.then.bind(b);
        b.then = (res, rej) => {
            if (!updating) return then(res, rej);
            client.from = real;
            return runFleetClock().then(() => then(res, rej));
        };
        return b;
    };
}

beforeEach(() => {
    W.seedLoanWorld(h.db);
    cache.clear();
    h.sent = [];
});

describe('two replicas in one tick', () => {
    it('a loan falling due is told once: one borrower notice, one owed row', async () => {
        const id = loan(HULL.workhorse, M.owner, -HOUR);
        secondReplicaBeforeFirstClaim('fleet_loans');
        await runFleetClock();
        expect(sentOf('fleet_loan_overdue')).toEqual([expect.objectContaining({ to: { users: [M.owner] }, sourceId: id })]);
        expect(sentOf('fleet_loan_due')).toEqual([expect.objectContaining({ to: { users: [M.peer] }, kind: 'action', sourceId: id })]);
    });

    it('day three is told once, to fleet staff, the owner left out', async () => {
        const id = loan(HULL.workhorse, M.owner, -3 * DAY - HOUR, ORG, 1);
        secondReplicaBeforeFirstClaim('fleet_loans');
        await runFleetClock();
        expect(sentOf('fleet_loan_overdue_staff')).toEqual([expect.objectContaining({
            to: { permission: 'fleet:manage' }, excludeUserIds: [M.peer], sourceId: id, kind: 'fyi', category: 'ops_duty', push: false,
        })]);
        expect(JSON.stringify(sentOf('fleet_loan_overdue_staff'))).not.toContain('WORKHORSE');
    });
});

describe('the stages, each once', () => {
    it('due, then day three, then nothing more however many ticks', async () => {
        const id = loan(HULL.workhorse, M.owner, -HOUR);
        const r1 = await runFleetClock();
        expect(r1).toMatchObject({ loansOverdue: 1, loansStaffTold: 0 });
        expect((await runFleetClock()).loansOverdue).toBe(0);
        // Not yet three days: no staff notice.
        expect(sentOf('fleet_loan_overdue_staff')).toEqual([]);
        (loans().find((l) => l.id === id) as Row).due_at = isoIn(-3 * DAY - HOUR);
        expect((await runFleetClock()).loansStaffTold).toBe(1);
        expect((await runFleetClock()).loansStaffTold).toBe(0);
        expect(sentOf('fleet_loan_overdue')).toHaveLength(1);
        expect(sentOf('fleet_loan_due')).toHaveLength(1);
        expect(sentOf('fleet_loan_overdue_staff')).toHaveLength(1);
        expect(h.db.tables.sweep_actions).toEqual(expect.arrayContaining([expect.objectContaining({ organization_id: ORG, job: 'fleet_clock', subject: 'fleet_loans', outcome: 'told', count: 1, record_id: null })]));
    });

    it('a loan not yet due, a returned one and one with no due date (carried) are never told', async () => {
        loan(HULL.workhorse, M.owner, HOUR);
        const back = loan(HULL.apollo, M.peer, -HOUR);
        Object.assign(loans().find((l) => l.id === back) as Row, { returned_at: isoIn(-HOUR / 2) });
        const carried = loan(HULL.albatross, M.peer, -HOUR);
        Object.assign(loans().find((l) => l.id === carried) as Row, { source: 'unrecorded', borrower_user_id: null, due_at: null });
        expect((await runFleetClock()).loansOverdue).toBe(0);
        expect(h.sent).toEqual([]);
    });

    it('an org-owned hull: fleet staff are owed it, named; a gone or Client borrower is not told', async () => {
        const id = loan(HULL.apollo, M.client, -HOUR);
        await runFleetClock();
        expect(sentOf('fleet_loan_due')).toEqual([expect.objectContaining({ to: { permission: 'fleet:manage' }, title: 'APOLLO is not back from its loan', sourceId: id })]);
        expect(sentOf('fleet_loan_overdue')).toEqual([]);
    });
});

describe('gated orgs only', () => {
    it('an org with Fleet off is neither read into the batch nor claimed; told once it is on', async () => {
        h.db.tables.organizations[1].features = { fleet: { enabled: false } };
        const theirs = loan(HULL.foreign, M.other, -HOUR, OTHER);
        const ours = loan(HULL.workhorse, M.owner, -HOUR);
        await runFleetClock();
        expect((loans().find((l) => l.id === theirs) as Row).overdue_told).toBe(0);
        expect((loans().find((l) => l.id === ours) as Row).overdue_told).toBe(1);
        expect(h.sent.filter((n) => n.organizationId === OTHER)).toEqual([]);
        h.db.tables.organizations[1].features = {};
        // The next tick comes minutes later: the org gate's shared read (at most 15 s old, lib/sharedRead.ts) is long gone.
        _resetSharedReads();
        await runFleetClock();
        expect((loans().find((l) => l.id === theirs) as Row).overdue_told).toBe(1);
        expect(sentOf('fleet_loan_due').filter((n) => n.organizationId === OTHER)).toHaveLength(1);
    });

    it('a suspended org is not told; nothing of its is claimed', async () => {
        h.db.tables.organizations[0].suspended_at = isoIn(-DAY);
        const id = loan(HULL.workhorse, M.owner, -HOUR);
        await runFleetClock();
        expect((loans().find((l) => l.id === id) as Row).overdue_told).toBe(0);
        expect(h.sent).toEqual([]);
    });

    it('an org whose Client role cannot be placed waits, and does not crowd another org out of the batch', async () => {
        const ours = loan(HULL.workhorse, M.owner, -HOUR);
        for (let i = 0; i < FLEET_CLOCK_BATCH; i++) loan(HULL.foreign, M.other, -2 * DAY - i, OTHER);
        h.db.tables.roles = h.db.tables.roles.filter((r) => r.organization_id !== OTHER);
        const r = await runFleetClock();
        expect(r.failed).toBe(true);
        expect((loans().find((l) => l.id === ours) as Row).overdue_told).toBe(1);
        expect(loans().filter((l) => l.organization_id === OTHER && l.overdue_told !== 0)).toEqual([]);
    });
});

describe('a backlog past 1,000 rows', () => {
    it('1,200 loans falling due are each told once, across ticks', async () => {
        const base = h.db.tables.user_ships.find((r) => r.id === HULL.workhorse) as Row;
        const ids: string[] = [];
        for (let i = 0; i < 1200; i++) {
            h.db.tables.user_ships.push({ ...base, id: 5000 + i, custom_name: `HULL${i}` });
            ids.push(loan(5000 + i, M.owner, -HOUR - i * 1000));
        }
        const told: number[] = [];
        for (let tick = 0; tick < 5; tick++) told.push((await runFleetClock()).loansOverdue);
        expect(told).toEqual([FLEET_CLOCK_BATCH, FLEET_CLOCK_BATCH, 1200 - 2 * FLEET_CLOCK_BATCH, 0, 0]);
        const per = new Map<string, number>();
        for (const n of sentOf('fleet_loan_due')) per.set(String(n.sourceId), (per.get(String(n.sourceId)) ?? 0) + 1);
        expect(per.size).toBe(1200);
        expect([...per.values()].every((c) => c === 1)).toBe(true);
        expect(ids.every((id) => (loans().find((l) => l.id === id) as Row).overdue_told === 1)).toBe(true);
        expect(h.db.tables.notifications.filter((r) => r.user_id === STAFF)).toEqual([]);
    });
});
