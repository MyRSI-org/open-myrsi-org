import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// CRON_JOBS.quiet_hours_release. withCronLease fails open, so two replicas can run one tick: `DELETE ... RETURNING` is the
// claim and only what a run deleted is counted, so a member gets ONE summary push. Only held ids still unread count (a
// muted kind's notice was never held, so it counts nothing); nothing unread, no push; a hold past 48 h goes without a push;
// a member still inside their window is left alone; the distinct members are paged past PostgREST's 1,000-row cut. The REAL
// release and preference reader over a row store; the zones and the transport are stand-ins. Quiet hours below are 22:00 to
// 07:00 on UTC (no stored zone) unless a case says otherwise.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    pushes: [] as Array<{ ids: number[]; payload: { title: string; body: string; tag?: string; data?: Record<string, unknown> } }>,
    zones: new Map<number, string>(),
    zoneUnread: new Set<number>(),
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { ...actual, supabase: { from: (t: string) => (h.db.client as { from: (t: string) => unknown }).from(t) } };
});
vi.mock('../lib/pushTransport', () => ({
    deliverPush: vi.fn(async (ids: readonly number[], payload: never) => { h.pushes.push({ ids: [...ids], payload }); return { byUser: new Map(), unreadUserIds: [] }; }),
    // As the real reader: no stored zone is present with timezone null; a member whose read failed is left out.
    loadRecipientProfiles: vi.fn(async (ids: number[]) => new Map(ids.filter((id) => !h.zoneUnread.has(id)).map((id) => [id, { userId: id, timezone: h.zones.get(id) ?? null, dateFormat: null }]))),
}));

const { runQuietHoursRelease, HOLD_MAX_AGE_MS } = await import('../lib/db/notificationHolds');

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const ORG_B = 'bbbbbbbb-0000-4000-8000-000000000002';
const MORNING = Date.parse('2026-06-02T07:10:00Z'); // the window is over
const NIGHT = Date.parse('2026-06-02T03:00:00Z'); // still inside
const HOUR = 3_600_000;
const hm = (hh: number, mm = 0): number => hh * 60 + mm;

let nextNotice = 1;
const pref = (userId: number, start: number | null = hm(22), end: number | null = hm(7), org = ORG, more: Record<string, unknown> = {}) =>
    h.db.rows('notification_preferences').push({ organization_id: org, user_id: userId, push_work: null, push_about_me: null, push_ops_duty: null, push_org_business: null, push_trade: null, quiet_start: start, quiet_end: end, ...more });
const notice = (userId: number, opts: { read?: boolean; category?: string; org?: string } = {}): number => {
    const id = nextNotice++;
    h.db.rows('notifications').push({ id, organization_id: opts.org ?? ORG, user_id: userId, category: opts.category ?? 'work', read_at: opts.read ? '2026-06-02T06:00:00Z' : null });
    return id;
};
const hold = (userId: number, notificationId: number, heldAt = MORNING - 8 * HOUR, org = ORG) =>
    h.db.rows('notification_push_holds').push({ id: `hold-${org}-${userId}-${notificationId}`, organization_id: org, user_id: userId, notification_id: notificationId, held_at: new Date(heldAt).toISOString() });
const heldNotice = (userId: number, opts: { read?: boolean; heldAt?: number } = {}): number => {
    const id = notice(userId, opts);
    hold(userId, id, opts.heldAt);
    return id;
};
const holdsOf = (userId: number, org = ORG) => h.db.rows('notification_push_holds').filter((r) => r.user_id === userId && r.organization_id === org);
const pushedTo = (userId: number) => h.pushes.filter((p) => p.ids.includes(userId));

beforeEach(() => {
    h.db.reset();
    h.pushes = [];
    h.zones = new Map();
    h.zoneUnread = new Set();
    nextNotice = 1;
});

describe('the window over: one summary push of the held notices still unread', () => {
    it('three held, one already read: one push saying 2, to the bell, the holds gone, no bell row of its own', async () => {
        pref(1);
        heldNotice(1); heldNotice(1); heldNotice(1, { read: true });
        const before = h.db.rows('notifications').length;
        const out = await runQuietHoursRelease({ nowMs: MORNING });
        expect(h.pushes).toHaveLength(1);
        expect(h.pushes[0].ids).toEqual([1]);
        expect(h.pushes[0].payload.title).toBe('While quiet hours were on, 2 notices arrived');
        expect(h.pushes[0].payload.data).toEqual({ url: '/' });
        expect(holdsOf(1)).toEqual([]);
        expect(h.db.rows('notifications')).toHaveLength(before);
        expect(out).toMatchObject({ members: 1, released: 1, pushed: 1, dropped: 0, failed: false });
    });

    it('one held: the words say one notice', async () => {
        pref(1);
        heldNotice(1);
        await runQuietHoursRelease({ nowMs: MORNING });
        expect(h.pushes[0].payload.title).toBe('While quiet hours were on, 1 notice arrived');
    });

    it('quiet hours turned off (a cleared window, or no row at all): released too', async () => {
        pref(1, null, null);
        heldNotice(1);
        heldNotice(2);
        await runQuietHoursRelease({ nowMs: NIGHT });
        expect(h.pushes.flatMap((p) => p.ids).sort()).toEqual([1, 2]);
        expect(h.db.rows('notification_push_holds')).toEqual([]);
    });

    it("read on the member's zone: 03:00 UTC is 13:00 in Sydney, so a Sydney member's night is over", async () => {
        pref(1);
        h.zones.set(1, 'Australia/Sydney');
        heldNotice(1);
        await runQuietHoursRelease({ nowMs: NIGHT });
        expect(pushedTo(1)).toHaveLength(1);
    });
});

describe('still inside the window: left alone', () => {
    it('no claim, no push, the holds kept', async () => {
        pref(1);
        heldNotice(1); heldNotice(1);
        const out = await runQuietHoursRelease({ nowMs: NIGHT });
        expect(h.pushes).toEqual([]);
        expect(holdsOf(1)).toHaveLength(2);
        expect(h.db.writes('notification_push_holds').every((c) => c.preds.some((p) => p.op === 'lt' && p.col === 'held_at'))).toBe(true);
        expect(out).toMatchObject({ members: 1, released: 0, pushed: 0 });
    });

    it('a preference read that fails claims nothing: the holds wait for the next tick', async () => {
        pref(1);
        heldNotice(1);
        h.db.failNext.push({ table: 'notification_preferences', verb: 'select', error: { code: '57014', message: 'canceled' } });
        const out = await runQuietHoursRelease({ nowMs: MORNING });
        expect(h.pushes).toEqual([]);
        expect(holdsOf(1)).toHaveLength(1);
        expect(out.failed).toBe(true);
    });
});

describe('a zone that could not be read: could not tell, so nothing claimed', () => {
    it('UTC says the window is over, but the member is not judged on it: no claim, no push, the run says it failed', async () => {
        pref(1);
        pref(2);
        h.zoneUnread.add(1);
        heldNotice(1);
        heldNotice(2);
        const out = await runQuietHoursRelease({ nowMs: MORNING });
        expect(pushedTo(1)).toEqual([]);
        expect(holdsOf(1)).toHaveLength(1);
        expect(pushedTo(2)).toHaveLength(1);
        expect(out).toMatchObject({ released: 1, failed: true });
    });

    it('a hold past 48 h still goes, without a push', async () => {
        pref(1);
        h.zoneUnread.add(1);
        heldNotice(1, { heldAt: MORNING - HOLD_MAX_AGE_MS - HOUR });
        heldNotice(1);
        const out = await runQuietHoursRelease({ nowMs: MORNING });
        expect(h.pushes).toEqual([]);
        expect(holdsOf(1)).toHaveLength(1);
        expect(out.dropped).toBe(1);
    });
});

describe('claim-first: two replicas on one tick, one push', () => {
    it('both runs see the member; only the one whose DELETE took the rows counts them and pushes', async () => {
        pref(1); pref(2);
        heldNotice(1); heldNotice(1); heldNotice(2);
        const [a, b] = await Promise.all([runQuietHoursRelease({ nowMs: MORNING }), runQuietHoursRelease({ nowMs: MORNING })]);
        expect(pushedTo(1)).toHaveLength(1);
        expect(pushedTo(2)).toHaveLength(1);
        expect(a.released + b.released).toBe(2);
        expect(a.pushed + b.pushed).toBe(2);
        expect(h.db.rows('notification_push_holds')).toEqual([]);
    });

    it('a second tick after the first pushes nothing', async () => {
        pref(1);
        heldNotice(1);
        await runQuietHoursRelease({ nowMs: MORNING });
        await runQuietHoursRelease({ nowMs: MORNING + 5 * 60_000 });
        expect(h.pushes).toHaveLength(1);
    });
});

describe('only held ids are counted', () => {
    it("a muted kind's unread notice (never held) and an unheld unread notice count nothing", async () => {
        pref(1, hm(22), hm(7), ORG, { push_trade: false });
        heldNotice(1);
        notice(1, { category: 'trade' });
        notice(1);
        await runQuietHoursRelease({ nowMs: MORNING });
        expect(h.pushes[0].payload.title).toBe('While quiet hours were on, 1 notice arrived');
    });

    it("a held id that is not the member's own row in this org counts nothing", async () => {
        pref(1);
        const elsewhere = notice(1, { org: ORG_B });
        const someoneElse = notice(9);
        hold(1, elsewhere);
        hold(1, someoneElse);
        await runQuietHoursRelease({ nowMs: MORNING });
        expect(h.pushes).toEqual([]);
        expect(holdsOf(1)).toEqual([]);
        const counts = h.db.calls.filter((c) => c.table === 'notifications' && c.verb === 'select');
        for (const c of counts) {
            expect(c.preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
            expect(c.preds).toContainEqual({ op: 'eq', col: 'user_id', val: 1 });
            expect(c.preds).toContainEqual({ op: 'is', col: 'read_at', val: null });
        }
    });

    it('nothing still unread: no push, and the holds are claimed all the same', async () => {
        pref(1);
        heldNotice(1, { read: true });
        heldNotice(1, { read: true });
        const out = await runQuietHoursRelease({ nowMs: MORNING });
        expect(h.pushes).toEqual([]);
        expect(holdsOf(1)).toEqual([]);
        expect(out.released).toBe(1);
    });

    it('a count that cannot be read sends nothing (the claim is spent: quieter, never louder)', async () => {
        pref(1);
        heldNotice(1);
        h.db.failNext.push({ table: 'notifications', verb: 'select', error: { code: '57014', message: 'canceled' } });
        const out = await runQuietHoursRelease({ nowMs: MORNING });
        expect(h.pushes).toEqual([]);
        expect(out.failed).toBe(true);
    });
});

describe('holds past 48 h go without a push', () => {
    it('the window over: an old hold is dropped and not counted, a fresh one is', async () => {
        pref(1);
        heldNotice(1, { heldAt: MORNING - HOLD_MAX_AGE_MS - HOUR });
        heldNotice(1);
        const out = await runQuietHoursRelease({ nowMs: MORNING });
        expect(h.pushes[0].payload.title).toBe('While quiet hours were on, 1 notice arrived');
        expect(out.dropped).toBe(1);
    });

    it('every hold old: no push at all', async () => {
        pref(1);
        heldNotice(1, { heldAt: MORNING - HOLD_MAX_AGE_MS - HOUR });
        await runQuietHoursRelease({ nowMs: MORNING });
        expect(h.pushes).toEqual([]);
        expect(holdsOf(1)).toEqual([]);
    });

    it('still inside the window: the old hold is dropped, the fresh one kept, nothing pushed', async () => {
        pref(1);
        const old = heldNotice(1, { heldAt: NIGHT - HOLD_MAX_AGE_MS - HOUR });
        heldNotice(1, { heldAt: NIGHT - HOUR });
        const out = await runQuietHoursRelease({ nowMs: NIGHT });
        expect(h.pushes).toEqual([]);
        expect(holdsOf(1).map((r) => r.notification_id)).not.toContain(old);
        expect(holdsOf(1)).toHaveLength(1);
        expect(out.dropped).toBe(1);
    });
});

describe('paged past 1,000', () => {
    it('1,203 members with holds across two orgs: every one released once, each list page at most 500 rows', async () => {
        for (let id = 1; id <= 1203; id++) {
            const org = id % 2 === 0 ? ORG_B : ORG;
            pref(id, hm(22), hm(7), org);
            const n = notice(id, { org });
            hold(id, n, MORNING - HOUR, org);
        }
        const out = await runQuietHoursRelease({ nowMs: MORNING });
        const pushed = h.pushes.flatMap((p) => p.ids);
        expect(pushed).toHaveLength(1203);
        expect(new Set(pushed).size).toBe(1203);
        expect(h.db.rows('notification_push_holds')).toEqual([]);
        expect(out).toMatchObject({ members: 1203, released: 1203, pushed: 1203, failed: false });
        const lists = h.db.calls.filter((c) => c.table === 'notification_push_holds' && c.verb === 'select');
        expect(lists.length).toBeGreaterThanOrEqual(3);
    });

    it('a member with more holds than a page is one member, and the next page moves past them', async () => {
        pref(1); pref(2);
        for (let i = 0; i < 620; i++) heldNotice(1);
        heldNotice(2);
        const out = await runQuietHoursRelease({ nowMs: MORNING });
        expect(out.members).toBe(2);
        expect(pushedTo(1)).toHaveLength(1);
        expect(pushedTo(1)[0].payload.title).toBe('While quiet hours were on, 620 notices arrived');
        expect(pushedTo(2)).toHaveLength(1);
    });
});

describe('A tick that runs out of time hands its place to the next', () => {
    it('the members past the first page come round: the next tick starts where the last stopped, and the end hands back the start', async () => {
        // 500 members still quiet fill the first page; 100 past them are due (quiet hours off).
        for (let id = 1; id <= 600; id++) {
            if (id <= 500) pref(id); else pref(id, null, null);
            heldNotice(id, { heldAt: NIGHT - HOUR });
        }
        // Each tick's budget lets ONE page start: the second look at the clock is past stopAtMs.
        const onePage = () => { let looks = 0; return vi.spyOn(Date, 'now').mockImplementation(() => (looks++ === 0 ? 0 : 10_000)); };
        let spy = onePage();
        const first = await runQuietHoursRelease({ nowMs: NIGHT, stopAtMs: 5_000 });
        spy.mockRestore();
        expect(first.released).toBe(0);
        expect(first.resume).toEqual({ org: ORG, user: 500 });
        spy = onePage();
        const second = await runQuietHoursRelease({ nowMs: NIGHT, stopAtMs: 5_000, resume: first.resume });
        spy.mockRestore();
        expect(second).toMatchObject({ members: 100, released: 100, pushed: 100 });
        expect(second.resume).toBeNull();
        expect(holdsOf(501)).toEqual([]);
        expect(holdsOf(1)).toHaveLength(1);
    });
});
