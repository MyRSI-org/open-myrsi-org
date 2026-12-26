import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// notify()'s push step holds a push for a member inside their quiet hours, read on THEIR stored zone (else UTC): a
// notification_push_holds row carrying their own bell row's id instead of the push. The bell row is written and signalled
// either way. The emergency message is never held. A hold that cannot be written is no push (quieter). The REAL notify(),
// preference reader and hold writer over a row store; the audience, the zones and the transport are stand-ins. The
// instant is fixed at 22:30 UTC on 1 June 2026: 08:30 in Sydney (AEST), 18:30 in New York (EDT).
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    pushes: [] as Array<{ ids: number[] }>,
    zones: new Map<number, string>(),
    zoneUnread: new Set<number>(),
    signals: [] as number[][],
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return {
        ...actual,
        supabase: { from: (t: string) => (h.db.client as { from: (t: string) => unknown }).from(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
        broadcastToOrg: vi.fn(async (_org: string, _event: string, payload: { targetUserIds: number[] }) => { h.signals.push([...payload.targetUserIds]); }),
    };
});
vi.mock('../lib/db/notificationAudience', () => ({
    resolveAudience: vi.fn(async (_org: string, to: { users?: number[] }) => to.users ?? []),
}));
vi.mock('../lib/pushTransport', () => ({
    deliverPush: vi.fn(async (ids: readonly number[]) => { h.pushes.push({ ids: [...ids] }); return { byUser: new Map(), unreadUserIds: [] }; }),
    // As the real reader: no stored zone is present with timezone null; a member whose read failed is left out.
    loadRecipientProfiles: vi.fn(async (ids: number[]) => new Map(ids.filter((id) => !h.zoneUnread.has(id)).map((id) => [id, { userId: id, timezone: h.zones.get(id) ?? null, dateFormat: null }]))),
}));

const { notify } = await import('../lib/db/notifications');

const ORG = 'org-quiet';
const NOW = Date.parse('2026-06-01T22:30:00Z');
const hm = (hh: number, mm = 0): number => hh * 60 + mm;
const pref = (userId: number, start: number | null, end: number | null, more: Record<string, unknown> = {}) =>
    h.db.rows('notification_preferences').push({ organization_id: ORG, user_id: userId, push_work: null, push_about_me: null, push_ops_duty: null, push_org_business: null, push_trade: null, quiet_start: start, quiet_end: end, ...more });
const work = (users: number[], push?: false) =>
    notify({ organizationId: ORG, to: { users }, kind: 'fyi', category: 'work', type: 'finance_approval', title: 'An approval is waiting', ...(push === false ? { push } : {}) });
const holds = () => h.db.rows('notification_push_holds').map((r) => ({ org: r.organization_id, user: r.user_id, notice: r.notification_id }));
const rowIdOf = (userId: number) => h.db.rows('notifications').find((r) => r.user_id === userId)?.id;

beforeEach(() => {
    h.db.reset();
    h.pushes = [];
    h.zones = new Map();
    h.zoneUnread = new Set();
    h.signals = [];
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
});
afterEach(() => { vi.useRealTimers(); });

describe('inside quiet hours, the push is held by the notice id', () => {
    it("a member inside their window gets a hold carrying their own row's id, no push; the others are pushed", async () => {
        pref(1, hm(22), hm(7)); // no stored zone: UTC, 22:30 is inside
        pref(2, null, null);
        const out = await work([1, 2, 3]);
        expect(h.pushes).toEqual([{ ids: [2, 3] }]);
        expect(holds()).toEqual([{ org: ORG, user: 1, notice: rowIdOf(1) }]);
        expect(out.notificationIds).toContain(rowIdOf(1));
    });

    it('the bell fills: every row is written and the signal names the held member too', async () => {
        pref(1, hm(22), hm(7));
        await work([1, 2]);
        expect(h.db.rows('notifications').map((r) => r.user_id)).toEqual([1, 2]);
        expect(h.signals).toEqual([[1, 2]]);
    });

    it("read on the member's stored zone: 22:00 to 07:00 is not quiet at 08:30 in Sydney, though UTC reads 22:30", async () => {
        pref(1, hm(22), hm(7));
        h.zones.set(1, 'Australia/Sydney');
        await work([1]);
        expect(h.pushes).toEqual([{ ids: [1] }]);
        expect(holds()).toEqual([]);
    });

    it("and the other way: 18:00 to 19:00 in New York is quiet at 18:30 EDT, though UTC reads 22:30", async () => {
        pref(1, hm(18), hm(19));
        h.zones.set(1, 'America/New_York');
        await work([1]);
        expect(h.pushes).toEqual([]);
        expect(holds()).toEqual([{ org: ORG, user: 1, notice: rowIdOf(1) }]);
    });

    it('outside the window, or quiet hours off: pushed, nothing held', async () => {
        pref(1, hm(8), hm(9));
        pref(2, null, null);
        await work([1, 2]);
        expect(h.pushes).toEqual([{ ids: [1, 2] }]);
        expect(holds()).toEqual([]);
    });

    it('a zone that could not be read is held, never pushed on UTC (quieter, never louder); a read zone is not', async () => {
        pref(1, hm(8), hm(9)); // 22:30 UTC is outside; the member's own zone could put them inside
        pref(2, hm(8), hm(9)); // no stored zone: UTC, outside
        h.zoneUnread.add(1);
        await work([1, 2]);
        expect(h.pushes).toEqual([{ ids: [2] }]);
        expect(holds()).toEqual([{ org: ORG, user: 1, notice: rowIdOf(1) }]);
    });

    it('a kind switched off is neither pushed nor held (so the release never counts it)', async () => {
        pref(1, hm(22), hm(7), { push_work: false });
        await work([1]);
        expect(h.pushes).toEqual([]);
        expect(holds()).toEqual([]);
    });

    it('bell only stays bell only: nothing held', async () => {
        pref(1, hm(22), hm(7));
        await work([1], false);
        expect(holds()).toEqual([]);
        expect(h.pushes).toEqual([]);
    });

    it('a hold that cannot be written is no push for that member (quieter, never louder); the rest are pushed', async () => {
        pref(1, hm(22), hm(7));
        h.db.failNext.push({ table: 'notification_push_holds', verb: 'insert', error: { code: '57014', message: 'canceled' } });
        await work([1, 2]);
        expect(h.pushes).toEqual([{ ids: [2] }]);
        expect(h.db.rows('notifications').map((r) => r.user_id)).toEqual([1, 2]);
    });
});

describe('the emergency message is never held', () => {
    it('inside quiet hours, every kind off: it pushes to every recipient and writes no hold', async () => {
        for (const id of [1, 2]) {
            pref(id, 0, 1439, { push_work: false, push_about_me: false, push_ops_duty: false, push_org_business: false, push_trade: false });
        }
        await notify({
            organizationId: ORG, to: { users: [1, 2] }, kind: 'fyi', category: 'emergency', voice: 'org', source: 'eam', sourceId: 'eam-1',
            type: 'eam', title: 'Emergency message from Vance', body: 'Open it now.',
        });
        expect(h.pushes).toEqual([{ ids: [1, 2] }]);
        expect(holds()).toEqual([]);
        expect(h.db.calls.filter((c) => c.table === 'notification_push_holds')).toEqual([]);
    });
});
