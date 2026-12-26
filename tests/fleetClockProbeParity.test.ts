// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';
import type { SpineInput } from './fixtures/fleetSpine';

// =============================================================================
// fleet_clock's idle halves cost one probe per table. The cover today, cover soon and claims halves each read user_ships
// for anything due, and the two loan stages each read fleet_loans, every five minutes. Now one `limit 1` read per table
// ORs the halves' terms (coverDueTerm, claimDueTerm, loanDueTerm in lib/db/sweeps/fleet.ts); nothing found skips them, a
// hit or an error runs every half as before.
//   - parity: each exported term selects exactly the rows the read of the half it stands for selects, over a grid of rows on
//     each column the halves filter, edges included. The half's read is the one runFleetClock really sends (captured from the
//     fake, filter by filter), never a copy written here;
//   - the cost: an idle tick sends 5 statements, was 8 at d717bba;
//   - equivalence: a due row of each half is acted on as before, and a probe that fails runs every half.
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
vi.mock('../lib/db/opPhase.js', () => ({ memberSeesOperation: async () => true }));

const W = await import('./fixtures/fleetLoanWorld');
const { ORG, HULL, M, isoIn, HOUR, DAY } = W;
const { cache } = await import('../lib/cache');
const { runFleetClock, coverDueTerm, claimDueTerm, loanDueTerm, DIAGRAM_PRESENCE_PRUNE_EVERY_SECONDS } = await import('../lib/db/sweeps/fleet');
const { createBackstop } = await import('../lib/cronBackstop');
const { COVER_WARN_DAYS } = await import('../lib/fleet/condition');
const { LOAN_STAFF_STAGE_DAYS } = await import('../lib/fleet/loans');

type Filter = [string, string, unknown];
type Q = Record<string, (...a: unknown[]) => Q> & PromiseLike<{ data: Row[] | null; error: unknown }>;
const from = (table: string) => (h.db.client as unknown as { from: (t: string) => Q }).from(table);

const NOW = Date.parse('2026-11-17T10:00:00.000Z');
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The halves' own reads of everything due (no org filter, limit 1), as runFleetClock sent them. */
async function halvesReads(): Promise<Record<string, { table: string; filters: Filter[] }>> {
    // Something due in each table, so the probes hit and every half reads for itself.
    h.db.tables.user_ships = [{ id: 1, organization_id: ORG, user_id: 1, status: 'Active', claim_level: 'private', condition: 'destroyed', archived_at: null, cover_lti: false, cover_told: 0, cover_until: day(NOW), insurance_due_at: new Date(NOW - HOUR).toISOString() }];
    h.db.tables.fleet_loans = [{ id: 'l1', organization_id: ORG, user_ship_id: 1, returned_at: null, overdue_told: 0, due_at: new Date(NOW - 5 * DAY).toISOString() }];
    h.db.calls = [];
    await runFleetClock(NOW);
    const out: Record<string, { table: string; filters: Filter[] }> = {};
    for (const c of h.db.calls) {
        if (c.verb !== 'select' || c.filters.some(([op, col]) => op === 'in' && col === 'organization_id')) continue;
        const has = (op: string, col: string, v?: unknown) => c.filters.some((f) => f[0] === op && f[1] === col && (v === undefined || f[2] === v));
        const name = c.table === 'user_ships'
            ? (has('eq', 'cover_told', 0) ? 'cover soon' : has('lt', 'cover_told', 2) ? 'cover today' : has('eq', 'condition', 'destroyed') ? 'claims' : null)
            : c.table === 'fleet_loans' ? (has('eq', 'overdue_told', 0) ? 'loans due' : has('eq', 'overdue_told', 1) ? 'loans staff' : null) : null;
        if (name && !out[name]) out[name] = { table: c.table, filters: c.filters as Filter[] };
    }
    return out;
}

/** Every combination of the values each half filters on, edges either side of each instant. */
function shipGrid(): Row[] {
    const rows: Row[] = [];
    let id = 100;
    const warn = NOW + COVER_WARN_DAYS * DAY;
    for (const archived_at of [null, new Date(NOW - DAY).toISOString()])
        for (const status of ['Active', 'Sold'])
            for (const cover_lti of [false, true])
                for (const cover_told of [0, 1, 2])
                    for (const cover_until of [null, day(NOW - 2 * DAY), day(NOW - DAY), day(NOW), day(NOW + DAY), day(warn), day(warn + DAY)])
                        for (const [condition, insurance_due_at] of [['flyable', null], ['destroyed', null], ['destroyed', new Date(NOW - 1).toISOString()], ['destroyed', new Date(NOW).toISOString()], ['destroyed', new Date(NOW + 1).toISOString()], ['flyable', new Date(NOW - HOUR).toISOString()]] as const)
                            rows.push({ id: id++, organization_id: ORG, user_id: 1, claim_level: 'private', archived_at, status, cover_lti, cover_told, cover_until, condition, insurance_due_at });
    return rows;
}
function loanGrid(): Row[] {
    const rows: Row[] = [];
    let id = 0;
    const staff = NOW - LOAN_STAFF_STAGE_DAYS * DAY;
    for (const returned_at of [null, new Date(NOW - DAY).toISOString()])
        for (const overdue_told of [0, 1, 2])
            for (const due_at of [NOW + DAY, NOW + 1, NOW, NOW - 1, staff + 1, staff, staff - 1, staff - DAY])
                rows.push({ id: `loan-${id++}`, organization_id: ORG, user_ship_id: 1, returned_at, overdue_told, due_at: new Date(due_at).toISOString() });
    return rows;
}

let seq = 0;
/** An issued loan, open, due `dueMs` from now, on `userShipId`, borrowed by member 14 (as tests/fleetLoanClockClaimFirst.test.ts). */
function loan(userShipId: number, dueMs: number, overdueTold = 0): string {
    const id = `c10c0000-0000-4000-8000-${(++seq).toString(16).padStart(12, '0')}`;
    (h.db.tables.fleet_loans as Row[]).push({
        id, organization_id: ORG, user_ship_id: userShipId, source: 'issued', borrower_user_id: M.owner, borrower_org_id: null,
        borrower_guest_user_id: null, borrower_label: null, alliance_term_id: null, issued_by: M.owner, issued_at: isoIn(-5 * DAY),
        due_at: isoIn(dueMs), condition_out: 'flyable', handover_note: null, extended_count: 0, nudged_at: null, nudge_count: 0,
        overdue_told: overdueTold, returned_at: null, returned_by: null, return_outcome: null, condition_back: null, created_at: isoIn(-5 * DAY),
    });
    const hull = h.db.tables.user_ships.find((r) => r.id === userShipId);
    if (hull) Object.assign(hull, { lent_out: true, status: 'Lent' });
    return id;
}

async function idsOf(q: Q): Promise<string[]> {
    const { data, error } = await q.order('id', { ascending: true });
    expect(error).toBeNull();
    return (data ?? []).map((r) => String(r.id)).sort();
}

beforeEach(() => {
    W.seedLoanWorld(h.db);
    cache.clear();
    h.sent = [];
});

describe('each term is the read of the half it stands for (parity)', () => {
    it('cover today, cover soon, claims, loans due and loans staff: the same rows, over every edge', async () => {
        const reads = await halvesReads();
        const terms: Record<string, string> = {
            'cover today': coverDueTerm('today', NOW), 'cover soon': coverDueTerm('soon', NOW), claims: claimDueTerm(NOW),
            'loans due': loanDueTerm('due', NOW), 'loans staff': loanDueTerm('staff', NOW),
        };
        expect(Object.keys(reads).sort()).toEqual(Object.keys(terms).sort());
        h.db.maxRows = 1_000_000;
        h.db.tables.user_ships = shipGrid();
        h.db.tables.fleet_loans = loanGrid();
        for (const [name, read] of Object.entries(reads)) {
            let half = from(read.table).select('id');
            for (const [op, col, v] of read.filters) half = half[op](col, v);
            const byHalf = await idsOf(half);
            const byTerm = await idsOf(from(read.table).select('id').or(terms[name]));
            expect(byTerm, name).toEqual(byHalf);
            // Neither empty nor everything: the grid tells the term apart from a wrong one.
            expect(byHalf.length, name).toBeGreaterThan(0);
            expect(byHalf.length, name).toBeLessThan(h.db.tables[read.table].length);
        }
    });

    it('every instant is quoted (a logic tree reserves the colon and the dot); a boolean is bare, as the minute grammar writes it', () => {
        for (const term of [coverDueTerm('today', NOW), coverDueTerm('soon', NOW), claimDueTerm(NOW), loanDueTerm('due', NOW), loanDueTerm('staff', NOW)]) {
            expect(term).toMatch(/^and\(.*\)$/);
            for (const member of term.slice(4, -1).split(',')) expect(member).toMatch(/^[a-z_]+\.(eq|neq|lt|lte|gt)\."[^",()]*"$|^[a-z_]+\.is\.null$|^[a-z_]+\.eq\.(true|false)$/);
        }
        expect(claimDueTerm(NOW)).toContain('insurance_due_at.lte."2026-11-17T10:00:00.000Z"');
    });
});

describe('an idle tick', () => {
    it('costs 5 statements on the hour (was 8 at d717bba), 4 at every other tick (was 5 at e28651d): the presence prune is hourly', async () => {
        // Hulls and a loan, none due; no operation ahead (half 7 then reads nothing past its probe).
        loan(HULL.workhorse, DAY);
        h.db.tables.operations = [];
        // A fresh process's prune memory: due on the first tick of each UTC hour, once.
        const prune = createBackstop(DIAGRAM_PRESENCE_PRUNE_EVERY_SECONDS);
        const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
        h.db.calls = [];
        const r = await runFleetClock(hour, { presencePrune: prune });
        expect(r).toMatchObject({ failed: false, coverTold: 0, loansOverdue: 0, loansStaffTold: 0, claimsSettled: 0 });
        const sent = h.db.calls.map((c) => `${c.verb} ${c.table}`);
        expect(sent).toEqual([
            'select fleet_bookings', // the lapse
            'select user_ships', // the probe: cover today, cover soon, claims
            'select fleet_loans', // the probe: loans due, loans staff
            'delete fleet_diagram_editors', // the hour's prune
            'select operations',
        ]);
        expect(h.db.writes().filter((c) => c.table !== 'fleet_diagram_editors')).toEqual([]);
        // The other eleven ticks of the hour: no prune. An idle day: 1,176 statements, was 1,440 (288 ticks of 5).
        let rest = 0;
        for (let t = 1; t < 12; t++) {
            h.db.calls = [];
            await runFleetClock(hour + t * 5 * 60_000, { presencePrune: prune });
            expect(h.db.calls.map((c) => `${c.verb} ${c.table}`)).toEqual(['select fleet_bookings', 'select user_ships', 'select fleet_loans', 'select operations']);
            rest += h.db.calls.length;
        }
        expect(24 * (sent.length + rest)).toBe(1176);
    });

    it('a prune that failed is tried again at the next tick, then not until the next hour', async () => {
        h.db.tables.operations = [];
        const prune = createBackstop(DIAGRAM_PRESENCE_PRUNE_EVERY_SECONDS);
        const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
        const pruned = () => h.db.calls.some((c) => c.verb === 'delete' && c.table === 'fleet_diagram_editors');
        h.db.failNext.push({ table: 'fleet_diagram_editors', verb: 'delete' });
        h.db.calls = [];
        expect((await runFleetClock(hour, { presencePrune: prune })).failed).toBe(true);
        expect(pruned()).toBe(true);
        h.db.calls = [];
        expect((await runFleetClock(hour + 5 * 60_000, { presencePrune: prune })).failed).toBe(false);
        expect(pruned()).toBe(true);
        h.db.calls = [];
        await runFleetClock(hour + 10 * 60_000, { presencePrune: prune });
        expect(pruned()).toBe(false);
        h.db.calls = [];
        await runFleetClock(hour + 60 * 60_000, { presencePrune: prune });
        expect(pruned()).toBe(true);
    });
});

describe('when something is due, every half as before', () => {
    it('a claim due: the probe hits, the claim settles', async () => {
        Object.assign(h.db.tables.user_ships.find((r) => r.id === HULL.albatross) as Row, {
            condition: 'destroyed', status: 'Damaged', lent_out: false, in_storage: false, insurance_opened_at: isoIn(-10 * DAY), insurance_due_at: isoIn(-HOUR),
        });
        const r = await runFleetClock();
        expect(r.claimsSettled).toBe(1);
        expect(r.failed).toBe(false);
    });

    it('a cover lapsing today: told', async () => {
        Object.assign(h.db.tables.user_ships.find((r) => r.id === HULL.albatross) as Row, { cover_lti: false, cover_told: 0, cover_until: day(Date.now()) });
        const r = await runFleetClock();
        expect(r.coverTold).toBe(1);
    });

    it('a loan three days overdue: both stages read for themselves in the one tick (the first stage\'s claim lets the second tell)', async () => {
        loan(HULL.workhorse, -(LOAN_STAFF_STAGE_DAYS + 1) * DAY);
        expect(await runFleetClock()).toMatchObject({ loansOverdue: 1, loansStaffTold: 1, failed: false });
        expect(await runFleetClock()).toMatchObject({ loansOverdue: 0, loansStaffTold: 0, failed: false });
    });

    for (const table of ['user_ships', 'fleet_loans'] as const) {
        it(`a ${table} probe that fails runs every half: the due row is acted on all the same`, async () => {
            Object.assign(h.db.tables.user_ships.find((r) => r.id === HULL.albatross) as Row, {
                condition: 'destroyed', status: 'Damaged', lent_out: false, in_storage: false, insurance_opened_at: isoIn(-10 * DAY), insurance_due_at: isoIn(-HOUR),
            });
            loan(HULL.workhorse, -HOUR);
            // The probe is the first read of its table in the tick (the lapse reads fleet_bookings).
            h.db.failNext.push({ table, verb: 'select' });
            const r = await runFleetClock();
            expect(r.claimsSettled).toBe(1);
            expect(r.loansOverdue).toBe(1);
        });
    }
});
