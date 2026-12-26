import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// A quiet window whose gap is shorter than the release's 5-minute tick (23:58 to 23:55) is in quiet hours at every tick
// that misses the gap, so its holds aged past 48 h and went with no summary. A member still quiet is due too when a window
// end fell inside the last two ticks: the holds written before that end are claimed and ONE summary pushed; the next tick
// claims nothing more, and a hold of the new night waits for its own end. A 22:00 to 07:00 window at 03:00 is held as
// before. The REAL release over a row store; quiet hours on UTC (no stored zone).
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    pushes: [] as Array<{ ids: number[]; title: string }>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { ...actual, supabase: { from: (t: string) => (h.db.client as { from: (t: string) => unknown }).from(t) } };
});
vi.mock('../lib/pushTransport', () => ({
    deliverPush: vi.fn(async (ids: readonly number[], payload: { title: string }) => { h.pushes.push({ ids: [...ids], title: payload.title }); return { byUser: new Map(), unreadUserIds: [] }; }),
    loadRecipientProfiles: vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, { userId: id, timezone: null, dateFormat: null }]))),
}));

const { runQuietHoursRelease } = await import('../lib/db/notificationHolds');

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const at = (iso: string) => Date.parse(iso);
const hm = (hh: number, mm = 0): number => hh * 60 + mm;

let nextNotice = 1;
const pref = (userId: number, start: number, end: number) =>
    h.db.rows('notification_preferences').push({ organization_id: ORG, user_id: userId, push_work: null, push_about_me: null, push_ops_duty: null, push_org_business: null, push_trade: null, quiet_start: start, quiet_end: end });
const heldNotice = (userId: number, heldAt: string) => {
    const id = nextNotice++;
    h.db.rows('notifications').push({ id, organization_id: ORG, user_id: userId, category: 'work', read_at: null });
    h.db.rows('notification_push_holds').push({ id: `hold-${userId}-${id}`, organization_id: ORG, user_id: userId, notification_id: id, held_at: new Date(at(heldAt)).toISOString() });
};
const holdsOf = (userId: number) => h.db.rows('notification_push_holds').filter((r) => r.user_id === userId);

beforeEach(() => {
    h.db.reset();
    h.pushes = [];
    nextNotice = 1;
});

describe('a window with a gap shorter than a tick', () => {
    it('ticks every 5 minutes across its 3-minute gap: released once, one summary, the new night\'s hold kept', async () => {
        pref(1, hm(23, 58), hm(23, 55));
        heldNotice(1, '2026-06-02T22:00:00Z');
        heldNotice(1, '2026-06-02T23:30:00Z');
        for (const tick of ['2026-06-02T23:49:00Z', '2026-06-02T23:54:00Z']) await runQuietHoursRelease({ nowMs: at(tick) });
        expect(h.pushes).toEqual([]);
        await runQuietHoursRelease({ nowMs: at('2026-06-02T23:59:00Z') });
        expect(h.pushes).toEqual([{ ids: [1], title: 'While quiet hours were on, 2 notices arrived' }]);
        // A notice of the new night, then the ticks after: nothing more is pushed and that hold stays for its own end.
        heldNotice(1, '2026-06-03T00:00:00Z');
        for (const tick of ['2026-06-03T00:04:00Z', '2026-06-03T00:09:00Z']) await runQuietHoursRelease({ nowMs: at(tick) });
        expect(h.pushes).toHaveLength(1);
        expect(holdsOf(1).map((r) => r.held_at)).toEqual(['2026-06-03T00:00:00.000Z']);
    });

    it('a 22:00 to 07:00 window at 03:00 is still held', async () => {
        pref(2, hm(22), hm(7));
        heldNotice(2, '2026-06-02T01:00:00Z');
        const out = await runQuietHoursRelease({ nowMs: at('2026-06-02T03:00:00Z') });
        expect(h.pushes).toEqual([]);
        expect(holdsOf(2)).toHaveLength(1);
        expect(out).toMatchObject({ released: 0, pushed: 0 });
    });
});
