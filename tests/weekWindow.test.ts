import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The week: Monday 00:00 to the next Monday 00:00 on the zone's wall clock, DST-correct; the zone the member's stored one,
// else the device's, else UTC, named with its source; four weeks back and eight ahead; a span in the week when it overlaps the
// window, a point row when its instant is inside it.
// =============================================================================

vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    isClientCaller: async () => false,
    placedClientRoleId: async () => 1,
    moduleSwitchOf: async () => true,
}));

import { weekActions, weekWindowOf, weekZoneOf } from '../api/actions/week';
import { runWeek } from '../lib/db/week/run';
import { liveGateMaps } from '../api/actions/search';
import { weekLimiter } from '../lib/authRateLimit';
import { WEEK_OFFSET_MAX, WEEK_OFFSET_MIN, WEEK_WORDS } from '../lib/week/kinds';
import { fixtureAdapter, registryOf, rowOf, VIEWERS, WINDOW, NOW, ORG } from './fixtures/weekWorld';

beforeEach(() => { weekLimiter._reset(); });

const H = 3_600_000;

describe('the zone: profile, else device, else UTC, named with its source', () => {
    it('the member\'s stored zone wins when Intl reads it', () => {
        expect(weekZoneOf('Australia/Brisbane', 'Europe/London')).toEqual({ zone: 'Australia/Brisbane', source: 'profile' });
    });
    it('else the device\'s', () => {
        expect(weekZoneOf(null, 'Europe/London')).toEqual({ zone: 'Europe/London', source: 'device' });
        expect(weekZoneOf('Not/AZone', 'Europe/London')).toEqual({ zone: 'Europe/London', source: 'device' });
    });
    it('else UTC', () => {
        expect(weekZoneOf(null, undefined)).toEqual({ zone: 'UTC', source: 'utc' });
        expect(weekZoneOf('', 'Not/AZone')).toEqual({ zone: 'UTC', source: 'utc' });
    });
});

describe('the window: Monday to Monday on the zone\'s wall clock', () => {
    it('Monday 00:00 in Brisbane is Sunday 14:00 UTC', () => {
        const w = weekWindowOf(Date.parse('2026-11-25T12:00:00Z'), 'Australia/Brisbane', 0);
        expect(w).toMatchObject({ zone: 'Australia/Brisbane', from: '2026-11-22T14:00:00.000Z', to: '2026-11-29T14:00:00.000Z' });
    });

    it('a Sunday evening in the zone is still that week, though UTC has reached Monday', () => {
        // Sunday 29 Nov 23:30 in Brisbane is 13:30 UTC on the Sunday; Monday 30 Nov 01:00 there is Sunday 15:00 UTC.
        expect(weekWindowOf(Date.parse('2026-11-29T13:30:00Z'), 'Australia/Brisbane', 0)?.from).toBe('2026-11-22T14:00:00.000Z');
        expect(weekWindowOf(Date.parse('2026-11-29T15:00:00Z'), 'Australia/Brisbane', 0)?.from).toBe('2026-11-29T14:00:00.000Z');
    });

    it('the spring edge: the week the clocks go forward is 167 hours', () => {
        const w = weekWindowOf(Date.parse('2026-03-25T12:00:00Z'), 'Europe/London', 0);
        expect(w).toMatchObject({ from: '2026-03-23T00:00:00.000Z', to: '2026-03-29T23:00:00.000Z' });
        expect((w!.endsMs - w!.startsMs) / H).toBe(167);
    });

    it('the autumn edge: the week the clocks go back is 169 hours', () => {
        const w = weekWindowOf(Date.parse('2026-10-21T12:00:00Z'), 'Europe/London', 0);
        expect(w).toMatchObject({ from: '2026-10-18T23:00:00.000Z', to: '2026-10-26T00:00:00.000Z' });
        expect((w!.endsMs - w!.startsMs) / H).toBe(169);
    });

    it('offsets step whole weeks: four back and eight ahead', () => {
        const now = Date.parse('2026-11-25T12:00:00Z');
        expect(weekWindowOf(now, 'UTC', WEEK_OFFSET_MIN)?.from).toBe('2026-10-26T00:00:00.000Z');
        expect(weekWindowOf(now, 'UTC', WEEK_OFFSET_MAX)?.from).toBe('2027-01-18T00:00:00.000Z');
    });
});

describe('through the action: the offsets, their refusal past them, and the zone named', () => {
    const call = (payload: Record<string, unknown>, timezone: string | null = null) =>
        weekActions['week:read']({ ...payload, user: { ...VIEWERS.member, timezone } as never, userId: VIEWERS.member.id, organizationId: ORG });

    it('-4 and 8 are read; -5 and 9 are refused in words', async () => {
        await expect(call({ scope: 'mine', week: -4 })).resolves.toBeTruthy();
        await expect(call({ scope: 'mine', week: 8 })).resolves.toBeTruthy();
        await expect(call({ scope: 'mine', week: -5 })).rejects.toThrow(WEEK_WORDS.payload);
        await expect(call({ scope: 'mine', week: 9 })).rejects.toThrow(WEEK_WORDS.payload);
    });

    it('the answer names its zone and the zone\'s source', async () => {
        expect(await call({ scope: 'mine', week: 0, zone: 'Europe/London' }, 'Australia/Brisbane')).toMatchObject({ zone: 'Australia/Brisbane', zoneSource: 'profile' });
        expect(await call({ scope: 'mine', week: 0, zone: 'Europe/London' })).toMatchObject({ zone: 'Europe/London', zoneSource: 'device' });
        expect(await call({ scope: 'mine', week: 0 })).toMatchObject({ zone: 'UTC', zoneSource: 'utc' });
    });
});

describe('in the week: a span overlaps the window, a point row is inside it', () => {
    it('a span over the window\'s start stays; a point before it, or at its end, does not', async () => {
        const adapter = fixtureAdapter('operation', {
            rows: () => [
                rowOf('operation', 'over-start', '2026-11-22T20:00:00.000Z', { endsAt: '2026-11-23T02:00:00.000Z' }),
                rowOf('operation', 'before', '2026-11-22T23:59:59.000Z'),
                rowOf('operation', 'first-instant', '2026-11-23T00:00:00.000Z'),
                rowOf('operation', 'at-end', '2026-11-30T00:00:00.000Z'),
                rowOf('operation', 'span-ended-before', '2026-11-22T10:00:00.000Z', { endsAt: '2026-11-23T00:00:00.000Z' }),
            ],
        });
        const answer = await runWeek({
            organizationId: ORG, viewer: VIEWERS.member as never, scope: 'org', window: WINDOW, zoneSource: 'utc', kinds: null, also: [],
            maps: await liveGateMaps(), nowMs: NOW, adapters: registryOf({ operation: adapter }),
        });
        expect(answer.groups[0].rows.map((r) => r.id)).toEqual(['over-start', 'first-instant']);
        expect(answer.groups[0].state).toBe('server');
        expect(adapter.calls[0].window).toEqual(WINDOW);
    });
});

// The readers' own SQL runs on the in-memory PostgREST here; with no fake set, every other test reads as before.
const hd = vi.hoisted(() => ({ fake: null as null | { from: (t: string) => unknown } }));
vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/supabaseServer')>();
    const real = actual.supabase as unknown as { from: (t: string) => unknown; rpc: (...a: unknown[]) => unknown };
    return { ...actual, supabase: { from: (t: string) => (hd.fake ? hd.fake.from(t) : real.from(t)), rpc: (...a: unknown[]) => real.rpc(...a) } };
});
import { dutyWorld, DUTY_VIEWERS, watchId, shiftId } from './fixtures/weekDutyWorld';

describe('watch and shift in the window: a slot in the week its start falls in; a live shift over the window\'s start', () => {
    const read = async (opts: Parameters<typeof dutyWorld>[0], nowMs = NOW, window = WINDOW) => {
        hd.fake = dutyWorld({ base: false, ...opts }).supabase;
        try {
            return await runWeek({
                organizationId: ORG, viewer: DUTY_VIEWERS.member as never, scope: 'mine', window, zoneSource: 'utc', kinds: ['watch', 'shift'], also: [],
                maps: await liveGateMaps(), nowMs,
            });
        } finally { hd.fake = null; }
    };
    const ids = (a: Awaited<ReturnType<typeof read>>, kind: string) => a.groups.find((g) => g.kind === kind)?.rows.map((r) => r.id);

    it('a slot starting at the first instant is in it; one running into it from the week before, or starting at its end, is not (the cover\'s rule)', async () => {
        const a = await read({ watches: [
            { id: watchId(1), holder: 10, start: '2026-11-23T00:00:00.000Z', end: '2026-11-23T02:00:00.000Z' },
            { id: watchId(2), holder: 10, start: '2026-11-22T23:00:00.000Z', end: '2026-11-23T03:00:00.000Z' },
            { id: watchId(3), holder: 10, start: '2026-11-30T00:00:00.000Z', end: '2026-11-30T02:00:00.000Z' },
            { id: watchId(4), holder: 10, start: '2026-11-29T23:30:00.000Z', end: '2026-11-30T01:30:00.000Z' },
        ] });
        expect(ids(a, 'watch')).toEqual([watchId(1), watchId(4)]);
        expect(a.groups.find((g) => g.kind === 'watch')?.rows[1]).toMatchObject({ at: '2026-11-29T23:30:00.000Z', endsAt: '2026-11-30T01:30:00.000Z' });
    });

    it('a live shift begun before the window stays (a span over its start); one past its end, or in a week it does not reach, does not', async () => {
        const overStart = { id: shiftId(1), user: 10, started: '2026-11-22T22:00:00.000Z', ends: '2026-11-23T04:00:00.000Z' };
        expect(ids(await read({ shifts: [overStart] }, Date.parse('2026-11-23T01:00:00.000Z')), 'shift')).toEqual([shiftId(1)]);
        expect(ids(await read({ shifts: [overStart] }, Date.parse('2026-11-23T05:00:00.000Z')), 'shift')).toEqual([]);
        const next = { zone: 'UTC', from: '2026-11-30T00:00:00.000Z', to: '2026-12-07T00:00:00.000Z', startsMs: Date.parse('2026-11-30T00:00:00.000Z'), endsMs: Date.parse('2026-12-07T00:00:00.000Z') };
        const today = { id: shiftId(2), user: 10, started: '2026-11-25T10:00:00.000Z', ends: '2026-11-25T23:00:00.000Z' };
        expect(ids(await read({ shifts: [today] }, NOW, next), 'shift')).toEqual([]);
        expect(ids(await read({ shifts: [today] }), 'shift')).toEqual([shiftId(2)]);
    });
});

import { readWeekShift } from '../lib/db/duty';

describe("the shift's leg: a live shift that began after a week's end is not that week's", () => {
    it('last week asked today: no row from the leg itself, whatever the run would drop', async () => {
        hd.fake = dutyWorld({ base: false, shifts: [{ id: shiftId(7), user: 10, started: '2026-11-25T10:00:00.000Z', ends: '2026-11-25T23:00:00.000Z' }] }).supabase;
        try {
            expect(await readWeekShift(ORG, 10, { from: '2026-11-16T00:00:00.000Z', to: '2026-11-23T00:00:00.000Z', nowMs: NOW })).toBeNull();
            expect(await readWeekShift(ORG, 10, { from: WINDOW.from, to: WINDOW.to, nowMs: NOW })).toMatchObject({ id: shiftId(7) });
        } finally { hd.fake = null; }
    });
});

import { govWorld, GOV_VIEWERS, election, seat, era } from './fixtures/weekGovWorld';

describe('government and era in the window: an edge, a term end and an era begun each on its own instant, inside it only', () => {
    const read = async (opts: Parameters<typeof govWorld>[0], nowMs = NOW, window = WINDOW, scope: 'mine' | 'org' = 'org') => {
        hd.fake = govWorld({ base: false, ...opts }).supabase;
        try {
            return await runWeek({
                organizationId: ORG, viewer: GOV_VIEWERS.member as never, scope, window, zoneSource: 'utc', kinds: ['government', 'era'], also: [],
                maps: await liveGateMaps(), nowMs,
            });
        } finally { hd.fake = null; }
    };
    const ids = (a: Awaited<ReturnType<typeof read>>, kind: string) => a.groups.find((g) => g.kind === kind)?.rows.map((r) => r.id);

    it("an edge at the window's first instant is in it; one a second before it, or at its end, is not; a span alone draws nothing", async () => {
        const a = await read({ elections: [
            election(1, { candidacy_start: '2026-11-22T23:59:59.000Z', candidacy_end: '2026-11-23T00:00:00.000Z', voting_start: '2026-11-29T23:59:00.000Z', voting_end: '2026-11-30T00:00:00.000Z' }),
            election(2, { candidacy_start: '2026-11-01T00:00:00.000Z', voting_end: '2026-12-30T00:00:00.000Z' }),
        ] });
        expect(ids(a, 'government')).toEqual(['election:1:candidacy_closes', 'election:1:voting_opens']);
        expect(a.groups.find((g) => g.kind === 'government')?.rows.map((r) => [r.at, r.endsAt, r.edge])).toEqual([
            ['2026-11-23T00:00:00.000Z', null, 'candidacy_closes'], ['2026-11-29T23:59:00.000Z', null, 'voting_opens'],
        ]);
    });

    it('a term end is a row only while the seat is live: asked before it ends it shows, once run out it never does', async () => {
        const seats = [seat(1, 10, 5, '2026-11-24T12:00:00.000Z'), seat(2, 10, 5, '2026-11-27T12:00:00.000Z')];
        // Wednesday noon: Tuesday's term has run out (a lapse, the office's history), Friday's has not.
        expect(ids(await read({ seats }), 'government')).toEqual(['office:5:term_ends:2']);
        // Asked on the Monday: both live, both in the week.
        expect(ids(await read({ seats }, Date.parse('2026-11-23T01:00:00.000Z')), 'government')).toEqual(['office:5:term_ends:1', 'office:5:term_ends:2']);
        const last = { zone: 'UTC', from: '2026-11-16T00:00:00.000Z', to: '2026-11-23T00:00:00.000Z', startsMs: Date.parse('2026-11-16T00:00:00.000Z'), endsMs: Date.parse('2026-11-23T00:00:00.000Z') };
        expect(ids(await read({ seats: [seat(3, 10, 5, '2026-11-20T12:00:00.000Z')] }, NOW, last), 'government')).toEqual([]);
    });

    it("an era begun at the window's first instant is in it; one begun at its end is next week's", async () => {
        const a = await read({ eras: [era(1, '2026-11-23T00:00:00.000Z'), era(2, '2026-11-30T00:00:00.000Z')] });
        expect(ids(a, 'era')).toEqual(['1']);
    });
});

import { bandBWorld, BANDB_VIEWERS, HULL, COURSE, booking as bkRow, loan as lnRow, run as runRow, hull as hullRow } from './fixtures/weekBandBWorld';

describe('booking, loan and run in the window: a span when it overlaps, a point when its instant is inside', () => {
    const read = async (opts: Parameters<typeof bandBWorld>[0], viewer: unknown, scope: 'mine' | 'org', nowMs = NOW) => {
        hd.fake = bandBWorld({ base: false, ...opts }).supabase;
        try {
            return await runWeek({
                organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['booking', 'loan', 'run'], also: [],
                maps: await liveGateMaps(), nowMs,
            });
        } finally { hd.fake = null; }
    };
    const ids = (a: Awaited<ReturnType<typeof read>>, kind: string) => a.groups.find((g) => g.kind === kind)?.rows.map((r) => r.id).sort();
    const id = (prefix: string, n: number) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;

    it("a booking over the window's start is in it; one ending at its first instant, or starting at its end, is not", async () => {
        const hulls = [hullRow(HULL.albatross, 10, 'pledged')];
        const bookings = [
            bkRow(id('0b0c0c0c', 1), HULL.albatross, 'element', '2026-11-22T20:00:00.000Z', '2026-11-23T00:00:01.000Z'),
            bkRow(id('0b0c0c0c', 2), HULL.albatross, 'element', '2026-11-22T20:00:00.000Z', '2026-11-23T00:00:00.000Z'),
            bkRow(id('0b0c0c0c', 3), HULL.albatross, 'element', '2026-11-30T00:00:00.000Z', '2026-11-30T02:00:00.000Z'),
            bkRow(id('0b0c0c0c', 4), HULL.albatross, 'element', '2026-11-29T23:00:00.000Z', '2026-11-30T02:00:00.000Z'),
        ];
        expect(ids(await read({ hulls, bookings }, BANDB_VIEWERS.member, 'mine'), 'booking')).toEqual([id('0b0c0c0c', 1), id('0b0c0c0c', 4)]);
    });

    it("a loan due at the window's first instant is in it; one due at its end is next week's; asked last Wednesday, nothing is carried", async () => {
        const hulls = [hullRow(5001, null, 'pledged'), hullRow(5002, null, 'pledged')];
        const loans = [lnRow(id('01020202', 1), 5001, 10, '2026-11-23T00:00:00.000Z'), lnRow(id('01020202', 2), 5002, 10, '2026-11-30T00:00:00.000Z')];
        expect(ids(await read({ hulls, loans }, BANDB_VIEWERS.admin, 'org'), 'loan')).toEqual([id('01020202', 1)]);
        // A week that is not the current one carries no overdue loan: asked from the week before, this week's Monday loan is
        // still not due, and the week after holds only what falls due in it.
        expect(ids(await read({ hulls, loans }, BANDB_VIEWERS.admin, 'org', Date.parse('2026-11-18T12:00:00.000Z')), 'loan')).toEqual([id('01020202', 1)]);
    });

    it("a run with no end starting at the window's first instant is in it, one starting at its end is not; a run spanning the week is in it", async () => {
        const runs = [
            runRow(id('0a0b0b0b', 1), COURSE.pub, '2026-11-23T00:00:00.000Z', null),
            runRow(id('0a0b0b0b', 2), COURSE.pub, '2026-11-30T00:00:00.000Z', null),
            runRow(id('0a0b0b0b', 3), COURSE.pub, '2026-11-22T23:59:59.000Z', null),
            runRow(id('0a0b0b0b', 4), COURSE.pub, '2026-11-20T00:00:00.000Z', '2026-12-05T00:00:00.000Z', { status: 'in_progress' }),
        ];
        expect(ids(await read({ runs }, BANDB_VIEWERS.admin, 'org'), 'run')).toEqual([id('0a0b0b0b', 1), id('0a0b0b0b', 4)]);
        expect(ids(await read({ runs }, BANDB_VIEWERS.member, 'org'), 'run')).toEqual([id('0a0b0b0b', 1), id('0a0b0b0b', 4)]);
    });
});

import { readWeekHangarBookings, readWeekLoans } from '../lib/db/fleetReads';

describe("the booking and loan legs: what lies outside the week is not the leg's, whatever the run would drop", () => {
    it('a booking starting at the week\'s end, or ending at its start, is not read; a loan due outside the week is not read off the current week', async () => {
        const inWeek = '0b0d0d0d-0000-4000-8000-000000000001';
        const atEnd = '0b0d0d0d-0000-4000-8000-000000000002';
        const atStart = '0b0d0d0d-0000-4000-8000-000000000003';
        hd.fake = bandBWorld({
            base: false, hulls: [hullRow(HULL.albatross, 10, 'pledged'), hullRow(5003, null, 'pledged')],
            bookings: [
                bkRow(inWeek, HULL.albatross, 'element', '2026-11-24T10:00:00.000Z', '2026-11-24T11:00:00.000Z'),
                bkRow(atEnd, HULL.albatross, 'element', '2026-11-30T00:00:00.000Z', '2026-11-30T01:00:00.000Z'),
                bkRow(atStart, HULL.albatross, 'element', '2026-11-22T20:00:00.000Z', '2026-11-23T00:00:00.000Z'),
            ],
            loans: [lnRow('01030303-0000-4000-8000-000000000001', 5003, 10, '2026-11-18T12:00:00.000Z')],
        }).supabase;
        try {
            const got = await readWeekHangarBookings(ORG, BANDB_VIEWERS.member as never, { from: WINDOW.from, to: WINDOW.to, clientRoleId: 1 });
            expect(got.map((b) => b.booking.id)).toEqual([inWeek]);
            const ask = { from: WINDOW.from, to: WINDOW.to, clientRoleId: 1, nowMs: NOW };
            expect((await readWeekLoans(ORG, BANDB_VIEWERS.admin as never, { ...ask, carry: false })).map((l) => l.loan.id)).toEqual([]);
            expect((await readWeekLoans(ORG, BANDB_VIEWERS.admin as never, { ...ask, carry: true })).map((l) => l.loan.id)).toEqual(['01030303-0000-4000-8000-000000000001']);
        } finally { hd.fake = null; }
    });
});

// ── interview, onboarding and milestone in the window (tests/fixtures/weekBandBWorld.ts) ───────────────────────
import { APP, interview as ivRow, application as appRow, track as trRow, milestone as msRow } from './fixtures/weekBandBWorld';

describe('interview, onboarding and milestone in the window: each a point, in the week when its instant is inside it', () => {
    const read = async (opts: Parameters<typeof bandBWorld>[0], viewer: unknown, scope: 'mine' | 'org') => {
        hd.fake = bandBWorld({ base: false, ...opts }).supabase;
        try {
            return await runWeek({
                organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['interview', 'onboarding', 'milestone'], also: [],
                maps: await liveGateMaps(), nowMs: NOW,
            });
        } finally { hd.fake = null; }
    };
    const ids = (a: Awaited<ReturnType<typeof read>>, kind: string) => a.groups.find((g) => g.kind === kind)?.rows.map((r) => r.id).sort();
    const id = (prefix: string, n: number) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const EDGES = ['2026-11-22T23:59:59.000Z', '2026-11-23T00:00:00.000Z', '2026-11-29T23:59:59.000Z', '2026-11-30T00:00:00.000Z'];

    it("an interview at the window's first instant is in it, one at its end is next week's (a seat and the org alike)", async () => {
        const interviews = EDGES.map((at, i) => ivRow(id('01b0eeee', i), APP.open, 16, at));
        const opts = { applications: [appRow(APP.open, 20)], interviews };
        expect(ids(await read(opts, BANDB_VIEWERS.sponsorProbation, 'mine'), 'interview')).toEqual([id('01b0eeee', 1), id('01b0eeee', 2)]);
        expect(ids(await read(opts, BANDB_VIEWERS.recruiter, 'org'), 'interview')).toEqual([id('01b0eeee', 1), id('01b0eeee', 2)]);
    });

    it("an onboarding review ending at the window's first instant is in it, one ending at its end is next week's", async () => {
        const tracks = EDGES.map((at, i) => trRow(id('0d0deeee', i), i === 0 ? 10 : 20 + i, 16, at));
        expect(ids(await read({ tracks }, BANDB_VIEWERS.recruiter, 'org'), 'onboarding')).toEqual([id('0d0deeee', 1), id('0d0deeee', 2)]);
        expect(ids(await read({ tracks: [trRow(id('0d0dffff', 1), 10, null, EDGES[1]), trRow(id('0d0dffff', 2), 10, null, EDGES[3], { organization_id: ORG })] }, BANDB_VIEWERS.member, 'mine'), 'onboarding')).toEqual([id('0d0dffff', 1)]);
    });

    it('each act of a milestone stands on its own instant: delivered last week and received this week is one row, received', async () => {
        const ct = '0c7c7c7c-0000-4000-8000-000000000001';
        const milestones = [
            msRow(801, ct, 1, { delivered_at: EDGES[0], received_at: EDGES[1] }),
            msRow(802, ct, 2, { delivered_at: EDGES[2], received_at: EDGES[3] }),
            msRow(803, ct, 3, { delivered_at: EDGES[3] }),
        ];
        expect(ids(await read({ milestones }, BANDB_VIEWERS.member, 'mine'), 'milestone')).toEqual(['801:received', '802:delivered']);
    });
});

import { readWeekAllInterviews, readWeekMyInterviews } from '../lib/db/peopleOpsReads/interviews';
import { readWeekOwnInterviews } from '../lib/db/hr';
import { readWeekOnboarding } from '../lib/db/memberRecord';
import { readWeekOrgOnboarding } from '../lib/db/peopleOpsReads/onboarding';
import { readWeekMilestones } from '../lib/db/marketplace/reads/contracts';

describe("the interview, onboarding and milestone legs: what lies outside the week is not the leg's, whatever the run would drop", () => {
    it('a slot, an end or an act outside the week is not read, in SQL before the cut', async () => {
        const out = '2026-11-30T00:00:00.000Z';
        const before = '2026-11-22T23:59:59.000Z';
        const ct = '0c7c7c7c-0000-4000-8000-000000000001';
        hd.fake = bandBWorld({
            base: false, applications: [appRow(APP.open, 20)],
            interviews: [
                ivRow('01b0ffff-0000-4000-8000-000000000001', APP.open, 21, out), ivRow('01b0ffff-0000-4000-8000-000000000002', APP.open, 21, '2026-11-24T10:00:00.000Z'),
                ivRow('01b0ffff-0000-4000-8000-000000000003', APP.open, 21, before),
            ],
            tracks: [trRow('0d0d1234-0000-4000-8000-000000000001', 20, null, out), trRow('0d0d1234-0000-4000-8000-000000000002', 21, null, before)],
            milestones: [
                msRow(901, ct, 1, { delivered_at: out }), msRow(902, ct, 2, { delivered_at: '2026-11-22T10:00:00.000Z', received_at: '2026-11-22T11:00:00.000Z' }),
                msRow(903, ct, 3, { delivered_at: before, received_at: '2026-11-24T10:00:00.000Z' }),
            ],
        }).supabase;
        try {
            const ask = { from: WINDOW.from, to: WINDOW.to, cap: 200 };
            expect((await readWeekAllInterviews(ORG, { userId: 13, permissions: BANDB_VIEWERS.recruiter.permissions }, ask)).rows.map((r) => r.id)).toEqual(['01b0ffff-0000-4000-8000-000000000002']);
            expect((await readWeekOrgOnboarding(ORG, ask)).rows).toEqual([]);
            // A milestone delivered before the week and received in it: the received act alone is the leg's.
            expect((await readWeekMilestones(ORG, 10, 'mine', ask)).acts.map((a) => `${a.milestoneId}:${a.act}`)).toEqual(['903:received']);
            // Mine's legs: a seat, an own application's interview and the own track, each outside the week, are not read.
            expect((await readWeekMyInterviews(ORG, { userId: 21, permissions: [] }, ask)).rows.map((r) => r.id)).toEqual(['01b0ffff-0000-4000-8000-000000000002']);
            expect((await readWeekOwnInterviews(ORG, 20, ask)).rows.map((r) => r.id)).toEqual(['01b0ffff-0000-4000-8000-000000000002']);
            expect((await readWeekOnboarding(ORG, 20, [], 1, ask)).rows).toEqual([]);
        } finally { hd.fake = null; }
    });
});
