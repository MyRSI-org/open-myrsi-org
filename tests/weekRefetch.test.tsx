import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { WeekAnswer, WeekKind } from '../lib/week/kinds';
import { WEEK_KIND_SPECS, WEEK_WORDS, weekKindsInBand } from '../lib/week/kinds';
import { cellsOf, rowsOfGroups, weekDaysOf, weekReadStandingOf } from '../components/views/week/weekModel';

// =============================================================================
//   - each relay the tab already raises marks only its kinds; `shift` is marked by myShift; Mine's notification relay marks the
//     owed tag and the kinds whose module relay the tab does not hear;
//   - one call per tab per 10 s at most, after a 0 to 5 s jitter, naming only the marked kinds, never both bands; a burst of
//     50 relays in a minute makes at most 6 calls;
//   - a first read is the two bands (Mine's band a with the owed tag and the free days); a week stepped back to within a minute
//     makes no call; an answer for a week or scope the page has left is dropped; a 429 says its words;
//   - an answer naming another window (Monday 00:00 passed, the zone changed) lands nothing and both bands are read afresh, at
//     most once per 10 s; on this week the page's clock passing the copy's end does the same, again no sooner than 5 minutes.
// =============================================================================

const h = vi.hoisted(() => ({
    rpc: vi.fn(),
    user: { id: 5, roleId: 2, permissions: ['operations:view'] as string[] },
    myShift: null as null | { id: string; endsAt: string; endedAt: string | null },
}));

vi.mock('../services/apiService', () => ({ default: { rpc: (...a: unknown[]) => h.rpc(...a) } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.user, hasPermission: (p: string) => h.user.permissions.includes(p) }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ myShift: h.myShift, clientRoleId: 9 }) }));

const {
    WEEK_NOTICE_RELAY, WEEK_RELAYS, WEEK_REREAD_FLOOR_MS, WEEK_KEEP_MS, WEEK_TURN_RETRY_MS, WEEK_HIDDEN_REREAD_MS, createWeekRereader,
    createWeekStore, useWeek, weekHearingOf, weekRelayMarks,
} = await import('../hooks/useWeek');
const { DUTY_COVER_RELAY_EVENT, REALTIME_RECONNECTED_EVENT } = await import('../contexts/DataCoreContext');

const OP = '0b0b0b0b-0000-4000-8000-000000000001';
const NONE = { staff: false, peopleOps: false };
const ALL = { staff: true, peopleOps: true };
const ev = (kinds: readonly WeekKind[]) => WEEK_RELAYS.find((r) => r.kinds.join() === kinds.join())?.event as string;

/** An answer naming each asked kind `server` with one row for the operation. */
function answerFor(payload: { scope: string; kinds: WeekKind[]; also?: string[] }, extra: Partial<WeekAnswer> = {}): { data: WeekAnswer } {
    const data: WeekAnswer = {
        zone: 'UTC', zoneSource: 'utc', from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z',
        scope: payload.scope as WeekAnswer['scope'], unit: null,
        groups: payload.kinds.map((kind) => ({
            kind, state: 'server' as const, more: false,
            rows: kind === 'operation' ? [{ kind, id: OP, title: 'Op', sub: '', at: '2026-11-25T10:00:00.000Z', endsAt: null, link: `?view=operation-detail&operation=${OP}`, mine: true }] : [],
        })),
        ...extra,
    };
    if (payload.also?.includes('owed')) data.owed = [];
    if (payload.also?.includes('free')) data.freeDays = 0;
    return { data };
}

const payloads = () => h.rpc.mock.calls.map((c) => c[1] as { scope: string; week: number; kinds: WeekKind[]; also?: string[] });

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-25T08:00:00Z'));
    h.rpc.mockReset();
    h.rpc.mockImplementation((_action: string, p: { scope: string; kinds: WeekKind[]; also?: string[] }) => Promise.resolve(answerFor(p)));
    h.user = { id: 5, roleId: 2, permissions: ['operations:view'] };
    h.myShift = null;
});
afterEach(() => { vi.useRealTimers(); });

describe('each relay marks only its kinds', () => {
    it('in Mine, each module relay its own kinds', () => {
        expect(weekRelayMarks(ev(['operation']), 'mine', ALL)).toEqual(['operation']);
        expect(weekRelayMarks(ev(['event']), 'mine', ALL)).toEqual(['event']);
        expect(weekRelayMarks(DUTY_COVER_RELAY_EVENT, 'mine', ALL)).toEqual(['watch']);
        expect(weekRelayMarks(ev(['booking', 'loan']), 'mine', ALL)).toEqual(['booking', 'loan']);
        expect(weekRelayMarks(ev(['run']), 'mine', ALL)).toEqual(['run']);
        expect(weekRelayMarks(ev(['government']), 'mine', ALL)).toEqual(['government']);
        expect(weekRelayMarks(ev(['interview', 'onboarding']), 'mine', ALL)).toEqual(['interview', 'onboarding']);
        expect(weekRelayMarks('app:realtime:something-else', 'mine', ALL)).toEqual([]);
    });
    it('in My unit only the unit\'s kinds (operation, event, watch)', () => {
        expect(weekRelayMarks(ev(['operation']), 'unit', ALL)).toEqual(['operation']);
        expect(weekRelayMarks(DUTY_COVER_RELAY_EVENT, 'unit', ALL)).toEqual(['watch']);
        expect(weekRelayMarks(ev(['booking', 'loan']), 'unit', ALL)).toEqual([]);
        expect(weekRelayMarks(ev(['government']), 'unit', ALL)).toEqual([]);
    });
    it('the notification relay, in Mine only: the owed tag and every kind whose module relay this tab does not hear', () => {
        expect(weekRelayMarks(WEEK_NOTICE_RELAY, 'mine', ALL)).toEqual(['owed', 'milestone']);
        expect(weekRelayMarks(WEEK_NOTICE_RELAY, 'mine', { staff: true, peopleOps: false })).toEqual(['owed', 'interview', 'onboarding', 'milestone']);
        expect(weekRelayMarks(WEEK_NOTICE_RELAY, 'mine', NONE))
            .toEqual(['owed', 'operation', 'event', 'government', 'booking', 'loan', 'run', 'interview', 'onboarding', 'milestone']);
        expect(weekRelayMarks(WEEK_NOTICE_RELAY, 'org', NONE)).toEqual([]);
        expect(weekRelayMarks(WEEK_NOTICE_RELAY, 'unit', NONE)).toEqual([]);
    });
    it('what the tab hears is DataCoreContext\'s own join rule: never on the Client role id, the People Ops relay to its readers', () => {
        expect(weekHearingOf(['operations:view'], 2, 9)).toEqual({ staff: true, peopleOps: false });
        expect(weekHearingOf(['operations:view'], 9, 9)).toEqual(NONE);
        expect(weekHearingOf(['operations:view'], 2, null)).toEqual(NONE);
        expect(weekHearingOf(['hr:view', 'hr:recruiter'], 2, 9)).toEqual(ALL);
        expect(weekHearingOf([], 2, 9)).toEqual(NONE);
    });
});

describe('one trailing timer a tab', () => {
    const rereader = (random = 0.5) => {
        const sent: { at: number; marks: string[] }[] = [];
        const r = createWeekRereader({ send: (marks) => { sent.push({ at: Date.now(), marks }); return Promise.resolve(); }, random: () => random });
        return { r, sent };
    };
    it('the first mark starts it at the jitter; marks before it fires ride the same call; only the marked kinds', async () => {
        const { r, sent } = rereader(0.5);
        const t0 = Date.now();
        r.mark(['operation']);
        await vi.advanceTimersByTimeAsync(1_000);
        r.mark(['watch', 'operation']);
        await vi.advanceTimersByTimeAsync(1_499);
        expect(sent).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(sent).toEqual([{ at: t0 + 2_500, marks: ['operation', 'watch'] }]);
    });
    it('at most one call per 10 s; a mark while a call is out waits for the next turn', async () => {
        let release: () => void = () => {};
        const sent: number[] = [];
        const r = createWeekRereader({ send: () => { sent.push(Date.now()); return new Promise<void>((res) => { release = res; }); }, random: () => 0 });
        r.mark(['operation']);
        await vi.advanceTimersByTimeAsync(0);
        expect(sent).toHaveLength(1);
        r.mark(['event']);
        await vi.advanceTimersByTimeAsync(20_000);
        expect(sent).toHaveLength(1);
        release();
        await vi.advanceTimersByTimeAsync(0);
        expect(sent).toHaveLength(2);
        expect(sent[1] - sent[0]).toBeGreaterThanOrEqual(WEEK_REREAD_FLOOR_MS);
    });
    it('a burst of 50 relays in a minute makes at most 6 calls, each 10 s or more apart', async () => {
        const { r, sent } = rereader(0);
        const start = Date.now();
        for (let i = 0; i < 50; i++) {
            r.mark([i % 2 === 0 ? 'operation' : 'watch']);
            await vi.advanceTimersByTimeAsync(1_200);
        }
        const inMinute = sent.filter((s) => s.at - start < 60_000);
        expect(inMinute.length).toBeLessThanOrEqual(6);
        for (let i = 1; i < sent.length; i++) expect(sent[i].at - sent[i - 1].at).toBeGreaterThanOrEqual(WEEK_REREAD_FLOOR_MS);
    });
    it('drain takes what was not sent; cancel sends nothing more', async () => {
        const { r, sent } = rereader(0.5);
        r.mark(['era']);
        expect(r.drain()).toEqual(['era']);
        await vi.advanceTimersByTimeAsync(6_000);
        expect(sent).toEqual([]);
        r.mark(['era']);
        r.cancel();
        await vi.advanceTimersByTimeAsync(6_000);
        expect(sent).toEqual([]);
    });
});

describe('the store: first reads, the copy kept a minute, late answers, re-reads', () => {
    const store = () => createWeekStore({ rpc: (p) => h.rpc('week:read', p), random: () => 0, zone: () => 'Australia/Brisbane' });

    it('a first read is the two bands; Mine\'s band a asks the owed tag and the free days, the other scopes never', async () => {
        const s = store();
        s.show('mine', 0);
        await vi.advanceTimersByTimeAsync(0);
        expect(payloads()).toEqual([
            { scope: 'mine', week: 0, kinds: weekKindsInBand('a'), zone: 'Australia/Brisbane', also: ['owed', 'free'] },
            { scope: 'mine', week: 0, kinds: weekKindsInBand('b'), zone: 'Australia/Brisbane' },
        ]);
        h.rpc.mockClear();
        s.show('org', 0);
        await vi.advanceTimersByTimeAsync(0);
        expect(payloads().map((p) => [p.kinds, p.also])).toEqual([
            [['operation', 'event', 'watch', 'government', 'era'], undefined],
            [weekKindsInBand('b'), undefined],
        ]);
        h.rpc.mockClear();
        s.show('unit', 0);
        await vi.advanceTimersByTimeAsync(0);
        expect(payloads().map((p) => p.kinds)).toEqual([['operation', 'event', 'watch']]);
    });

    it('a week stepped back to within a minute is drawn at once with no call; after a minute it is read again', async () => {
        const s = store();
        s.show('mine', 0);
        await vi.advanceTimersByTimeAsync(0);
        s.leave();
        s.show('mine', 1);
        await vi.advanceTimersByTimeAsync(30_000);
        s.leave();
        h.rpc.mockClear();
        expect(s.viewFor('mine', 0).phase).toBe('answered');
        s.show('mine', 0);
        expect(h.rpc).not.toHaveBeenCalled();
        expect(s.viewFor('mine', 0).groups.find((g) => g.kind === 'operation')?.rows.map((r) => r.id)).toEqual([OP]);
        s.leave();
        await vi.advanceTimersByTimeAsync(WEEK_KEEP_MS);
        expect(s.viewFor('mine', 0).phase).toBe('loading');
        s.show('mine', 0);
        expect(h.rpc).toHaveBeenCalledTimes(2);
    });

    it('an answer for a week the page has left is dropped, and that week is read afresh when it comes back', async () => {
        const out: Array<{ p: { scope: string; week: number; kinds: WeekKind[]; also?: string[] }; resolve: (v: unknown) => void }> = [];
        h.rpc.mockImplementation((_a: string, p: never) => new Promise((resolve) => { out.push({ p, resolve }); }));
        const s = store();
        s.show('mine', 0);
        s.leave();
        s.show('mine', 1);
        for (const o of out.filter((x) => x.p.week === 0)) o.resolve(answerFor(o.p));
        await vi.advanceTimersByTimeAsync(0);
        expect(s.viewFor('mine', 1).phase).toBe('loading');
        expect(s.viewFor('mine', 1).groups).toEqual([]);
        for (const o of out.filter((x) => x.p.week === 1)) o.resolve(answerFor(o.p));
        await vi.advanceTimersByTimeAsync(0);
        expect(s.viewFor('mine', 1).phase).toBe('answered');
        s.leave();
        h.rpc.mockClear();
        s.show('mine', 0);
        expect(h.rpc).toHaveBeenCalledTimes(2);
    });

    it('a relay re-reads only its kinds after the jitter, one call, never both bands; the other kinds stay as they were', async () => {
        const s = store();
        s.setHearing(ALL);
        s.show('mine', 0);
        await vi.advanceTimersByTimeAsync(0);
        const before = s.viewFor('mine', 0).groups.map((g) => g.kind);
        h.rpc.mockClear();
        s.relay(ev(['operation']));
        s.relay(ev(['operation']));
        await vi.advanceTimersByTimeAsync(0);
        expect(payloads()).toEqual([{ scope: 'mine', week: 0, kinds: ['operation'], zone: 'Australia/Brisbane' }]);
        expect(s.viewFor('mine', 0).groups.map((g) => g.kind)).toEqual(before);
    });

    it('myShift marks shift in Mine only; the notification relay asks the owed tag and the unheard kinds', async () => {
        const s = store();
        s.setHearing(ALL);
        s.show('mine', 0);
        await vi.advanceTimersByTimeAsync(0);
        h.rpc.mockClear();
        s.shiftChanged();
        await vi.advanceTimersByTimeAsync(0);
        expect(payloads().map((p) => [p.kinds, p.also])).toEqual([[['shift'], undefined]]);
        h.rpc.mockClear();
        s.relay(WEEK_NOTICE_RELAY);
        await vi.advanceTimersByTimeAsync(WEEK_REREAD_FLOOR_MS);
        expect(payloads().map((p) => [p.kinds, p.also])).toEqual([[['milestone'], ['owed']]]);
        s.leave();
        s.show('org', 0);
        await vi.advanceTimersByTimeAsync(0);
        h.rpc.mockClear();
        s.shiftChanged();
        s.relay(WEEK_NOTICE_RELAY);
        await vi.advanceTimersByTimeAsync(WEEK_REREAD_FLOOR_MS);
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('a relay heard while another week is on screen is sent when that week is shown again', async () => {
        const s = store();
        s.show('mine', 0);
        await vi.advanceTimersByTimeAsync(0);
        s.leave();
        s.show('mine', 1);
        await vi.advanceTimersByTimeAsync(0);
        h.rpc.mockClear();
        s.relay(DUTY_COVER_RELAY_EVENT);
        s.leave();
        await vi.advanceTimersByTimeAsync(WEEK_REREAD_FLOOR_MS);
        expect(h.rpc).not.toHaveBeenCalled();
        s.show('mine', 0);
        await vi.advanceTimersByTimeAsync(WEEK_REREAD_FLOOR_MS);
        expect(payloads().map((p) => [p.week, p.kinds])).toEqual([[0, ['watch']]]);
    });

    it('a 429 says its words; a first read that fails is the could-not-load state; Try again asks only what failed', async () => {
        h.rpc.mockImplementation(() => Promise.reject(Object.assign(new Error('x'), { code: 'WEEK_RATE_LIMITED', status: 429 })));
        const s = store();
        s.show('mine', 0);
        await vi.advanceTimersByTimeAsync(0);
        const v = s.viewFor('mine', 0);
        expect(v.phase).toBe('failed');
        expect(v.problem).toBe(WEEK_WORDS.rateLimited);
        expect(v.rateLimited).toBe(true);
        expect(v.owed).toBeNull();
        h.rpc.mockReset();
        h.rpc.mockImplementation((_a: string, p: never) => Promise.resolve(answerFor(p)));
        s.retry();
        await vi.advanceTimersByTimeAsync(0);
        expect(s.viewFor('mine', 0).phase).toBe('answered');
        expect(s.viewFor('mine', 0).problem).toBeNull();
        // A known kind failing on a re-read is named, and Try again asks it alone.
        h.rpc.mockImplementation(() => Promise.reject(new Error('down')));
        s.relay(ev(['operation']));
        await vi.advanceTimersByTimeAsync(WEEK_REREAD_FLOOR_MS);
        expect(s.viewFor('mine', 0).failedKinds).toEqual(['operation']);
        expect(s.viewFor('mine', 0).standings.get('operation')).toBe('failed');
        expect(s.viewFor('mine', 0).problem).toBe(WEEK_WORDS.unreadable);
        h.rpc.mockReset();
        h.rpc.mockImplementation((_a: string, p: never) => Promise.resolve(answerFor(p)));
        s.retry();
        await vi.advanceTimersByTimeAsync(0);
        expect(payloads().map((p) => [p.kinds, p.also])).toEqual([[['operation'], undefined]]);
        expect(s.viewFor('mine', 0).failedKinds).toEqual([]);
    });

    it('a kind the answer leaves out is absent (off or not permitted), never failed or pending', async () => {
        h.rpc.mockImplementation((_a: string, p: { scope: string; kinds: WeekKind[]; also?: string[] }) =>
            Promise.resolve(answerFor({ ...p, kinds: p.kinds.filter((k) => k !== 'booking') })));
        const s = store();
        s.show('mine', 0);
        await vi.advanceTimersByTimeAsync(0);
        const v = s.viewFor('mine', 0);
        expect(v.standings.has('booking')).toBe(false);
        expect(v.groups.some((g) => g.kind === 'booking')).toBe(false);
        expect(v.standings.get('loan')).toBe('server');
    });
});

describe('a new window: rows of two weeks or two zones never share a page', () => {
    const store = () => createWeekStore({ rpc: (p) => h.rpc('week:read', p), random: () => 0, zone: () => 'Australia/Brisbane' });
    const H = 3_600_000;
    const W = 7 * 24 * H;
    const MON = Date.parse('2026-11-23T00:00:00.000Z');
    const iso = (ms: number) => new Date(ms).toISOString();
    const eventIdOf = (n: number, shifted: boolean) => `0e0e0e0e-0000-4000-8000-${String(n * 10 + (shifted ? 1 : 0)).padStart(12, '0')}`;
    const s = { zone: 'UTC', lagMs: 0 };
    type P = { scope: string; week: number; kinds: WeekKind[]; also?: string[] };
    /** The server: week 0 is the week holding ITS now in its zone (the member's profile); one event each week, on the Wednesday. */
    function server(_a: string, p: P): Promise<{ data: WeekAnswer }> {
        const shift = s.zone === 'Australia/Brisbane' ? 10 * H : 0;
        const n = Math.floor((Date.now() - s.lagMs + shift - MON) / W) + p.week;
        const from = MON + n * W - shift;
        const id = eventIdOf(n, shift !== 0);
        const data: WeekAnswer = {
            zone: s.zone, zoneSource: s.zone === 'UTC' ? 'utc' : 'profile', from: iso(from), to: iso(from + W),
            scope: p.scope as WeekAnswer['scope'], unit: null,
            groups: p.kinds.map((kind) => ({
                kind, state: 'server' as const, more: false,
                rows: kind === 'event'
                    ? [{ kind, id, title: 'Event', sub: '', at: iso(from + 2 * 24 * H + 18 * H), endsAt: null, link: `?view=event-detail&event=${id}`, mine: true }]
                    : [],
            })),
        };
        if (p.also?.includes('owed')) data.owed = [];
        if (p.also?.includes('free')) data.freeDays = 0;
        return Promise.resolve({ data });
    }
    const bandsOf = (scope: 'mine' | 'org') => [weekKindsInBand('a'), weekKindsInBand('b')].map((ks) => ks.filter((k) => WEEK_KIND_SPECS[k].scopes.includes(scope)));
    /** What the page would draw: the event's day filled, every other day empty, and the read whole. */
    const drawnOf = (v: { from: string | null; zone: string | null; groups: Parameters<typeof rowsOfGroups>[0]; standings: ReadonlyMap<WeekKind, unknown> }) => {
        const days = weekDaysOf(v.from as string, v.zone as string);
        const rows = rowsOfGroups(v.groups, null);
        return {
            ids: rows.map((r) => r.id),
            cells: days ? cellsOf(days, rows, v.standings.values() as never).map((c) => c.state) : null,
            standing: weekReadStandingOf(v.standings.values() as never),
        };
    };
    const WED = ['empty', 'empty', 'filled', 'empty', 'empty', 'empty', 'empty'];

    beforeEach(() => {
        s.zone = 'UTC';
        s.lagMs = 0;
        h.rpc.mockImplementation(server);
    });

    it('Mine: the owed re-read after Monday 00:00 lands nothing; both bands are read afresh and the new week drawn whole', async () => {
        vi.setSystemTime(new Date('2026-11-29T23:50:00.000Z'));
        const st = store();
        st.setHearing(ALL);
        st.show('mine', 0);
        await vi.advanceTimersByTimeAsync(0);
        expect(st.viewFor('mine', 0).from).toBe('2026-11-23T00:00:00.000Z');
        expect(drawnOf(st.viewFor('mine', 0))).toEqual({ ids: [eventIdOf(0, false)], cells: WED, standing: 'whole' });
        vi.setSystemTime(new Date('2026-11-30T00:05:00.000Z'));
        h.rpc.mockClear();
        st.relay(WEEK_NOTICE_RELAY);
        await vi.advanceTimersByTimeAsync(WEEK_REREAD_FLOOR_MS);
        const [a, b] = bandsOf('mine');
        expect(payloads().map((p) => [p.kinds, p.also])).toEqual([[['milestone'], ['owed']], [a, ['owed', 'free']], [b, undefined]]);
        const v = st.viewFor('mine', 0);
        expect(v.from).toBe('2026-11-30T00:00:00.000Z');
        expect(drawnOf(v)).toEqual({ ids: [eventIdOf(1, false)], cells: WED, standing: 'whole' });
        st.leave();
    });

    it('The org: one module relay after Monday 00:00 does the same (never the old week\'s rows under the new week\'s days)', async () => {
        vi.setSystemTime(new Date('2026-11-29T23:50:00.000Z'));
        const st = store();
        st.setHearing(ALL);
        st.show('org', 0);
        await vi.advanceTimersByTimeAsync(0);
        vi.setSystemTime(new Date('2026-11-30T00:05:00.000Z'));
        h.rpc.mockClear();
        st.relay(ev(['operation']));
        await vi.advanceTimersByTimeAsync(WEEK_REREAD_FLOOR_MS);
        expect(payloads().map((p) => p.kinds)).toEqual([['operation'], ...bandsOf('org')]);
        const v = st.viewFor('org', 0);
        expect(v.from).toBe('2026-11-30T00:00:00.000Z');
        expect(drawnOf(v)).toEqual({ ids: [eventIdOf(1, false)], cells: WED, standing: 'whole' });
        st.leave();
    });

    it('the profile zone changed under the page: the re-read in the new zone lands nothing; both bands are read in it', async () => {
        const st = store();
        st.setHearing(ALL);
        st.show('mine', 0);
        await vi.advanceTimersByTimeAsync(0);
        expect(st.viewFor('mine', 0).zone).toBe('UTC');
        s.zone = 'Australia/Brisbane';
        h.rpc.mockClear();
        st.relay(ev(['operation']));
        await vi.advanceTimersByTimeAsync(WEEK_REREAD_FLOOR_MS);
        expect(payloads().map((p) => p.kinds)).toEqual([['operation'], ...bandsOf('mine')]);
        const v = st.viewFor('mine', 0);
        expect([v.zone, v.from]).toEqual(['Australia/Brisbane', '2026-11-22T14:00:00.000Z']);
        expect(drawnOf(v)).toEqual({ ids: [eventIdOf(0, true)], cells: WED, standing: 'whole' });
        st.leave();
    });

    it('a zone of another name over the same instants (UTC to Europe/London in November) is read afresh too', async () => {
        const st = store();
        st.show('org', 0);
        await vi.advanceTimersByTimeAsync(0);
        s.zone = 'Europe/London';
        h.rpc.mockClear();
        st.relay(ev(['operation']));
        await vi.advanceTimersByTimeAsync(WEEK_REREAD_FLOOR_MS);
        expect(payloads().map((p) => p.kinds)).toEqual([['operation'], ...bandsOf('org')]);
        expect([st.viewFor('org', 0).zone, st.viewFor('org', 0).from]).toEqual(['Europe/London', '2026-11-23T00:00:00.000Z']);
        st.leave();
    });

    it('on this week, the clock passing the copy\'s end reads both bands with no signal; another week\'s copy is left to its re-reads', async () => {
        vi.setSystemTime(new Date('2026-11-29T23:50:00.000Z'));
        const st = store();
        st.show('mine', 0);
        await vi.advanceTimersByTimeAsync(0);
        h.rpc.mockClear();
        st.clock(Date.parse('2026-11-29T23:59:00.000Z'));
        await vi.advanceTimersByTimeAsync(0);
        expect(h.rpc).not.toHaveBeenCalled();
        vi.setSystemTime(new Date('2026-11-30T00:00:30.000Z'));
        st.clock(Date.now());
        await vi.advanceTimersByTimeAsync(0);
        expect(payloads().map((p) => p.kinds)).toEqual(bandsOf('mine'));
        expect(st.viewFor('mine', 0).from).toBe('2026-11-30T00:00:00.000Z');
        st.leave();
        st.show('mine', 1);
        await vi.advanceTimersByTimeAsync(0);
        h.rpc.mockClear();
        st.clock(Date.parse(st.viewFor('mine', 1).to as string) + 1);
        await vi.advanceTimersByTimeAsync(WEEK_REREAD_FLOOR_MS);
        expect(h.rpc).not.toHaveBeenCalled();
        st.leave();
    });

    it('a server still on the ended week (its clock behind) is asked again no sooner than 5 minutes', async () => {
        vi.setSystemTime(new Date('2026-11-29T23:50:00.000Z'));
        s.lagMs = 10 * 60_000;
        const st = store();
        st.show('mine', 0);
        await vi.advanceTimersByTimeAsync(0);
        h.rpc.mockClear();
        const tick = async (at: string) => {
            vi.setSystemTime(new Date(at));
            st.clock(Date.now());
            await vi.advanceTimersByTimeAsync(0);
        };
        await tick('2026-11-30T00:00:30.000Z');
        expect(h.rpc).toHaveBeenCalledTimes(2);
        expect(st.viewFor('mine', 0).from).toBe('2026-11-23T00:00:00.000Z');
        await tick('2026-11-30T00:01:30.000Z');
        await tick('2026-11-30T00:04:30.000Z');
        expect(h.rpc).toHaveBeenCalledTimes(2);
        await tick(iso(Date.parse('2026-11-30T00:00:30.000Z') + WEEK_TURN_RETRY_MS));
        expect(h.rpc).toHaveBeenCalledTimes(4);
        await tick('2026-11-30T00:10:31.000Z');
        expect(h.rpc).toHaveBeenCalledTimes(6);
        expect(drawnOf(st.viewFor('mine', 0))).toEqual({ ids: [eventIdOf(1, false)], cells: WED, standing: 'whole' });
        st.leave();
    });

    it('a server naming another window each call is read afresh at most once per 10 s, the kinds it answered left pending', async () => {
        let n = 0;
        h.rpc.mockImplementation((a: string, p: P) => {
            s.zone = n++ % 2 === 0 ? 'UTC' : 'Australia/Brisbane';
            return server(a, p);
        });
        const st = store();
        st.show('mine', 0);
        await vi.advanceTimersByTimeAsync(0);
        expect(h.rpc).toHaveBeenCalledTimes(4);
        const v = st.viewFor('mine', 0);
        const [a, b] = bandsOf('mine');
        expect(a.every((k) => v.standings.get(k) === 'server')).toBe(true);
        expect(b.every((k) => v.standings.get(k) === 'pending')).toBe(true);
        expect(drawnOf(v).standing).toBe('pending');
        await vi.advanceTimersByTimeAsync(WEEK_REREAD_FLOOR_MS - 1);
        expect(h.rpc).toHaveBeenCalledTimes(4);
        await vi.advanceTimersByTimeAsync(1);
        expect(h.rpc).toHaveBeenCalledTimes(6);
        st.leave();
    });

    it('the hook: the page\'s clock passing this week\'s end reads both bands again', async () => {
        vi.setSystemTime(new Date('2026-11-29T23:50:00.000Z'));
        const { result, rerender, unmount } = renderHook(({ nowMs }: { nowMs: number }) => useWeek({ scope: 'mine', offset: 0, nowMs }), { initialProps: { nowMs: Date.now() } });
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(result.current.from).toBe('2026-11-23T00:00:00.000Z');
        h.rpc.mockClear();
        vi.setSystemTime(new Date('2026-11-30T00:00:30.000Z'));
        rerender({ nowMs: Date.now() });
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(h.rpc).toHaveBeenCalledTimes(2);
        expect(result.current.from).toBe('2026-11-30T00:00:00.000Z');
        unmount();
    });
});

describe('the hook: the window relays and myShift on screen', () => {
    it('a window relay re-reads its kind; myShift changing re-reads shift; nothing after the page leaves', async () => {
        const { result, rerender, unmount } = renderHook(({ offset }: { offset: number }) => useWeek({ scope: 'mine', offset }), { initialProps: { offset: 0 } });
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(h.rpc).toHaveBeenCalledTimes(2);
        expect(result.current.phase).toBe('answered');
        h.rpc.mockClear();
        await act(async () => {
            window.dispatchEvent(new Event(ev(['operation'])));
            await vi.advanceTimersByTimeAsync(5_000);
        });
        expect(payloads().map((p) => p.kinds)).toEqual([['operation']]);
        h.rpc.mockClear();
        h.myShift = { id: 's1', endsAt: '2026-11-25T12:00:00.000Z', endedAt: null };
        rerender({ offset: 0 });
        await act(async () => { await vi.advanceTimersByTimeAsync(WEEK_REREAD_FLOOR_MS); });
        expect(payloads().map((p) => p.kinds)).toEqual([['shift']]);
        h.rpc.mockClear();
        unmount();
        window.dispatchEvent(new Event(ev(['operation'])));
        await vi.advanceTimersByTimeAsync(WEEK_REREAD_FLOOR_MS);
        expect(h.rpc).not.toHaveBeenCalled();
    });
});

describe('a re-read keeps what is drawn; answers land in call order; the keep checks the window; Try again always asks', () => {
    type P = { scope: string; week: number; kinds: WeekKind[]; also?: string[] };
    const store = () => createWeekStore({ rpc: (p) => h.rpc('week:read', p), random: () => 0, zone: () => 'Australia/Brisbane' });
    const OP2 = '0b0b0b0b-0000-4000-8000-000000000002';
    /** The same answer with the operation's row under another id (a newer read of it). */
    const withOp = (p: P, id: string) => {
        const a = answerFor(p);
        a.data.groups = a.data.groups.map((g) => (g.kind === 'operation' ? { ...g, rows: g.rows.map((r) => ({ ...r, id, link: `?view=operation-detail&operation=${id}` })) } : g));
        return a;
    };
    const held = () => {
        const out: Array<{ p: P; resolve: (v: unknown) => void }> = [];
        h.rpc.mockImplementation((_a: string, p: P) => new Promise((resolve) => { out.push({ p, resolve }); }));
        return out;
    };
    const opIds = (s: ReturnType<typeof store>) => rowsOfGroups(s.viewFor('org', 0).groups, null).map((r) => r.id);

    it('a signal re-read of a kind already answered stays drawn as answered until its answer lands; only a first read is pending', async () => {
        const out = held();
        const s = store();
        s.setHearing(ALL);
        s.show('org', 0);
        expect(s.viewFor('org', 0).standings.get('operation')).toBe('pending');
        for (const o of out.splice(0)) o.resolve(answerFor(o.p));
        await vi.advanceTimersByTimeAsync(0);
        expect(weekReadStandingOf(s.viewFor('org', 0).standings.values())).toBe('whole');
        s.relay(ev(['operation']));
        await vi.advanceTimersByTimeAsync(0);
        expect(out.map((o) => o.p.kinds)).toEqual([['operation']]);
        const during = s.viewFor('org', 0);
        expect(during.standings.get('operation')).toBe('server');
        expect(weekReadStandingOf(during.standings.values())).toBe('whole');
        expect(opIds(s)).toEqual([OP]);
        out[0].resolve(withOp(out[0].p, OP2));
        await vi.advanceTimersByTimeAsync(0);
        expect(opIds(s)).toEqual([OP2]);
    });

    it('answers land in call order: a first read\'s late band never puts older rows back over a newer re-read of the same kind', async () => {
        const out = held();
        const s = store();
        s.setHearing(ALL);
        s.show('org', 0);
        s.relay(ev(['operation']));
        await vi.advanceTimersByTimeAsync(0);
        expect(out).toHaveLength(3);
        const [bandA, bandB, reread] = out;
        expect(bandA.p.kinds).toContain('operation');
        expect(reread.p.kinds).toEqual(['operation']);
        reread.resolve(withOp(reread.p, OP2));
        await vi.advanceTimersByTimeAsync(0);
        expect(opIds(s)).toEqual([OP2]);
        bandA.resolve(answerFor(bandA.p));
        bandB.resolve(answerFor(bandB.p));
        await vi.advanceTimersByTimeAsync(0);
        const v = s.viewFor('org', 0);
        expect(opIds(s)).toEqual([OP2]);
        // The band's other kinds landed as ever.
        expect(bandA.p.kinds.every((k) => v.standings.get(k) === 'server')).toBe(true);
        expect(weekReadStandingOf(v.standings.values())).toBe('whole');
    });

    it('an older call failing after a newer one landed leaves the newer rows, never a failed kind', async () => {
        const out = held();
        const s = store();
        s.setHearing(ALL);
        s.show('org', 0);
        s.relay(ev(['operation']));
        await vi.advanceTimersByTimeAsync(0);
        const [bandA, bandB, reread] = out;
        reread.resolve(withOp(reread.p, OP2));
        bandB.resolve(answerFor(bandB.p));
        await vi.advanceTimersByTimeAsync(0);
        bandA.resolve({ data: null });
        await vi.advanceTimersByTimeAsync(0);
        const v = s.viewFor('org', 0);
        expect(opIds(s)).toEqual([OP2]);
        expect(v.standings.get('operation')).toBe('server');
        expect(v.failedKinds).not.toContain('operation');
    });

    it('a copy kept from just before Monday 00:00 is not drawn as this week after it: the week is read afresh', async () => {
        const MON2 = Date.parse('2026-11-30T00:00:00.000Z');
        h.rpc.mockImplementation((_a: string, p: P) => {
            const a = answerFor(p);
            if (Date.now() >= MON2) { a.data.from = '2026-11-30T00:00:00.000Z'; a.data.to = '2026-12-07T00:00:00.000Z'; }
            return Promise.resolve(a);
        });
        vi.setSystemTime(new Date('2026-11-29T23:59:30.000Z'));
        const s = store();
        s.show('mine', 0);
        await vi.advanceTimersByTimeAsync(0);
        expect(s.viewFor('mine', 0).from).toBe('2026-11-23T00:00:00.000Z');
        s.leave();
        vi.setSystemTime(new Date('2026-11-30T00:00:05.000Z'));
        s.show('org', 0);
        await vi.advanceTimersByTimeAsync(0);
        s.leave();
        vi.setSystemTime(new Date('2026-11-30T00:00:10.000Z'));
        h.rpc.mockClear();
        expect(s.viewFor('mine', 0).phase).toBe('loading');
        s.show('mine', 0);
        expect(h.rpc).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(0);
        expect(s.viewFor('mine', 0).from).toBe('2026-11-30T00:00:00.000Z');
    });

    it('a copy kept within the same day is still drawn at once with no call', async () => {
        vi.setSystemTime(new Date('2026-11-29T23:58:30.000Z'));
        const s = store();
        s.show('mine', 0);
        await vi.advanceTimersByTimeAsync(0);
        s.leave();
        vi.setSystemTime(new Date('2026-11-29T23:59:20.000Z'));
        h.rpc.mockClear();
        expect(s.viewFor('mine', 0).phase).toBe('answered');
        s.show('mine', 0);
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('Try again with nothing failed (the answer\'s window could not be drawn) reads both bands afresh, never a dead button', async () => {
        const s = store();
        s.show('mine', 0);
        await vi.advanceTimersByTimeAsync(0);
        expect(s.viewFor('mine', 0).failedKinds).toEqual([]);
        h.rpc.mockClear();
        s.retry();
        expect(payloads().map((p) => p.kinds)).toEqual([weekKindsInBand('a'), weekKindsInBand('b')]);
        expect(s.viewFor('mine', 0).retrying).toBe(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(s.viewFor('mine', 0).retrying).toBe(false);
        expect(s.viewFor('mine', 0).phase).toBe('answered');
    });
});

describe('the hook: both bands again after a reconnect and on focus after a minute hidden', () => {
    let visibility: DocumentVisibilityState = 'visible';
    beforeEach(() => {
        visibility = 'visible';
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    });
    afterEach(() => { delete (document as { visibilityState?: unknown }).visibilityState; });
    const bands = () => [weekKindsInBand('a'), weekKindsInBand('b')];

    it('the realtime socket reconnecting reads both bands again', async () => {
        const { unmount } = renderHook(() => useWeek({ scope: 'mine', offset: 0 }));
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        h.rpc.mockClear();
        await act(async () => {
            window.dispatchEvent(new Event(REALTIME_RECONNECTED_EVENT));
            await vi.advanceTimersByTimeAsync(0);
        });
        expect(payloads().map((p) => p.kinds)).toEqual(bands());
        unmount();
        h.rpc.mockClear();
        window.dispatchEvent(new Event(REALTIME_RECONNECTED_EVENT));
        await vi.advanceTimersByTimeAsync(0);
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('shown after a minute hidden reads both bands again; a shorter hide reads nothing', async () => {
        const { unmount } = renderHook(() => useWeek({ scope: 'mine', offset: 0 }));
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        h.rpc.mockClear();
        const hideFor = (ms: number) => act(async () => {
            visibility = 'hidden';
            document.dispatchEvent(new Event('visibilitychange'));
            await vi.advanceTimersByTimeAsync(ms);
            visibility = 'visible';
            document.dispatchEvent(new Event('visibilitychange'));
            await vi.advanceTimersByTimeAsync(0);
        });
        await hideFor(WEEK_HIDDEN_REREAD_MS - 1_000);
        expect(h.rpc).not.toHaveBeenCalled();
        await hideFor(WEEK_HIDDEN_REREAD_MS);
        expect(payloads().map((p) => p.kinds)).toEqual(bands());
        unmount();
    });
});
