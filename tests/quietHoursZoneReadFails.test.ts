import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// The REAL notify(), release and loadRecipientProfiles (lib/pushTransport.ts) over a row store; only the audience and
// deliverPush are stand-ins. A member in Sydney with quiet hours 22:00 to 07:00, at 13:00 UTC = 23:00 AEST (inside; UTC
// alone would read outside). A failed users read leaves the member out of the profiles, which is "could not tell": the hold
// holds them and the release claims nothing (quieter, never louder).
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    pushes: [] as Array<{ ids: number[]; title?: string }>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return {
        ...actual,
        supabase: { from: (t: string) => (h.db.client as { from: (t: string) => unknown }).from(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
        broadcastToOrg: vi.fn(async () => undefined),
    };
});
vi.mock('../lib/db/notificationAudience', () => ({
    resolveAudience: vi.fn(async (_org: string, to: { users?: number[] }) => to.users ?? []),
}));
vi.mock('../lib/pushTransport', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        deliverPush: vi.fn(async (ids: readonly number[], payload: { title?: string }) => { h.pushes.push({ ids: [...ids], title: (payload as { title?: string })?.title }); return { byUser: new Map(), unreadUserIds: [] }; }),
    };
});

const { notify } = await import('../lib/db/notifications');
const { runQuietHoursRelease } = await import('../lib/db/notificationHolds');

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const NOW = Date.parse('2026-06-02T13:00:00Z'); // 23:00 in Sydney (AEST, UTC+10)
const hm = (hh: number, mm = 0): number => hh * 60 + mm;
const failUsersRead = () => h.db.failNext.push({ table: 'users', verb: 'select', error: { code: '57014', message: 'statement timeout' } } as never);

beforeEach(() => {
    h.db.reset();
    h.pushes = [];
    h.db.rows('users').push({ id: 1, organization_id: ORG, timezone: 'Australia/Sydney', date_format: null, deleted_at: null });
    h.db.rows('notification_preferences').push({ organization_id: ORG, user_id: 1, push_work: null, push_about_me: null, push_ops_duty: null, push_org_business: null, push_trade: null, quiet_start: hm(22), quiet_end: hm(7) });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
});
afterEach(() => { vi.useRealTimers(); });

describe('a zone read that fails is never read as UTC', () => {
    it('control: zone read ok -> the release leaves the Sydney member alone at 23:00 local', async () => {
        h.db.rows('notifications').push({ id: 501, organization_id: ORG, user_id: 1, category: 'work', read_at: null });
        h.db.rows('notification_push_holds').push({ id: 'x1', organization_id: ORG, user_id: 1, notification_id: 501, held_at: new Date(NOW - 3_600_000).toISOString() });
        await runQuietHoursRelease({ nowMs: NOW });
        expect(h.pushes).toEqual([]);
        expect(h.db.rows('notification_push_holds')).toHaveLength(1);
    });

    it('the release: users read fails -> the summary must NOT be pushed at 23:00 Sydney (quieter, never louder)', async () => {
        h.db.rows('notifications').push({ id: 501, organization_id: ORG, user_id: 1, category: 'work', read_at: null });
        h.db.rows('notification_push_holds').push({ id: 'x1', organization_id: ORG, user_id: 1, notification_id: 501, held_at: new Date(NOW - 3_600_000).toISOString() });
        failUsersRead();
        await runQuietHoursRelease({ nowMs: NOW });
        expect(h.pushes).toEqual([]);
        expect(h.db.rows('notification_push_holds')).toHaveLength(1);
    });

    it('control: notify() holds the Sydney member at 23:00 local when the zone reads', async () => {
        await notify({ organizationId: ORG, to: { users: [1] }, kind: 'fyi', category: 'work', type: 'finance_approval', title: 'An approval is waiting' });
        expect(h.pushes).toEqual([]);
        expect(h.db.rows('notification_push_holds')).toHaveLength(1);
    });

    it('notify(): users read fails -> must NOT push at 23:00 Sydney', async () => {
        failUsersRead();
        await notify({ organizationId: ORG, to: { users: [1] }, kind: 'fyi', category: 'work', type: 'finance_approval', title: 'An approval is waiting' });
        expect(h.pushes).toEqual([]);
        expect(h.db.rows('notification_push_holds')).toHaveLength(1);
    });
});
