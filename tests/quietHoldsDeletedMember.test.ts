import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// A hold written in the gap between deleteUser forgetting the member's settings and marking the account deleted is
// released with no preferences row, so the member is due. The release reads which due members are deleted (org-scoped)
// and claims their holds without a push, counted as dropped; a live member with no window is pushed as before; a deleted
// read that fails claims nothing for the due members this tick. The REAL release over a row store.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    pushes: [] as Array<{ ids: number[] }>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { ...actual, supabase: { from: (t: string) => (h.db.client as { from: (t: string) => unknown }).from(t) } };
});
vi.mock('../lib/pushTransport', () => ({
    deliverPush: vi.fn(async (ids: readonly number[]) => { h.pushes.push({ ids: [...ids] }); return { byUser: new Map(), unreadUserIds: [] }; }),
    loadRecipientProfiles: vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, { userId: id, timezone: null, dateFormat: null }]))),
}));

const { runQuietHoursRelease } = await import('../lib/db/notificationHolds');

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER_ORG = 'bbbbbbbb-0000-4000-8000-000000000002';
const NOW = Date.parse('2026-06-02T07:10:00Z');
const GONE = 1;
const LIVE = 2;

let nextNotice = 1;
const heldNotice = (userId: number) => {
    const id = nextNotice++;
    h.db.rows('notifications').push({ id, organization_id: ORG, user_id: userId, category: 'work', read_at: null });
    h.db.rows('notification_push_holds').push({ id: `hold-${userId}-${id}`, organization_id: ORG, user_id: userId, notification_id: id, held_at: new Date(NOW - 3_600_000).toISOString() });
};
const holdsOf = (userId: number) => h.db.rows('notification_push_holds').filter((r) => r.user_id === userId);

beforeEach(() => {
    h.db.reset();
    h.pushes = [];
    nextNotice = 1;
    // No preferences row for either (the deleted member's settings were forgotten first).
    h.db.rows('users').push(
        { id: GONE, organization_id: ORG, deleted_at: '2026-06-02T06:00:00Z' },
        { id: LIVE, organization_id: ORG, deleted_at: null },
    );
    heldNotice(GONE);
    heldNotice(GONE);
    heldNotice(LIVE);
});

describe('the release and a deleted account', () => {
    it('a deleted member\'s holds are claimed and dropped with no push; a live member with no window is pushed', async () => {
        const out = await runQuietHoursRelease({ nowMs: NOW });
        expect(holdsOf(GONE)).toEqual([]);
        expect(h.pushes.flatMap((p) => p.ids)).toEqual([LIVE]);
        expect(out).toMatchObject({ released: 2, pushed: 1, dropped: 2, failed: false });
    });

    it('the deleted read is the org\'s own: another org\'s deleted row of the same id leaves a live member pushed', async () => {
        h.db.rows('users').splice(0, 1, { id: GONE, organization_id: OTHER_ORG, deleted_at: '2026-06-02T06:00:00Z' });
        await runQuietHoursRelease({ nowMs: NOW });
        expect(h.pushes.flatMap((p) => p.ids).sort()).toEqual([GONE, LIVE]);
    });

    it('a deleted read that fails claims nothing and pushes nothing this tick', async () => {
        h.db.failNext.push({ table: 'users', verb: 'select', error: { code: '57014', message: 'canceled' } } as never);
        const out = await runQuietHoursRelease({ nowMs: NOW });
        expect(h.pushes).toEqual([]);
        expect(holdsOf(GONE)).toHaveLength(2);
        expect(holdsOf(LIVE)).toHaveLength(1);
        expect(out.failed).toBe(true);
    });
});
