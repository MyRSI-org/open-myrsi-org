import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// user:heartbeat's answer (types.ts HeartbeatAnswer) .
// =============================================================================
// A tab that stays open learns that the notices moved from the heartbeat it already sends every ~4.5
// minutes: the answer carries the force-logout watermark and a stamp of the live notices, and a tab whose
// stamp moved re-reads its own `platform_notices` projection. The stamp is the same process-cached
// platform value pattern as the watermark — one string, nothing per org or per member — so the heartbeats
// of every member cost one notices read per 30 s per process. The REAL updateUserHeartbeat and
// user:heartbeat over a fake client; only the watermark is stubbed.

const h = vi.hoisted(() => {
    const state = {
        notices: [] as Array<Record<string, unknown>>,
        noticeReads: 0,
        noticeError: null as null | { code: string; message: string },
        presenceWrites: [] as unknown[],
        watermark: '2026-10-01T00:00:00.000Z' as string | null,
        platformSettings: {} as Record<string, unknown>,
    };
    function builder(table: string) {
        let op = 'select';
        const b: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'in', 'not', 'is', 'or', 'order', 'limit', 'gt', 'gte', 'maybeSingle', 'single']) b[m] = () => b;
        b.update = (payload: unknown) => {
            op = 'update';
            if (table === 'user_presence') state.presenceWrites.push(payload);
            return b;
        };
        b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => {
            let res: { data: unknown; error: unknown } = { data: null, error: null };
            if (table === 'platform_announcements' && op === 'select') {
                state.noticeReads++;
                res = state.noticeError ? { data: null, error: state.noticeError } : { data: state.notices, error: null };
            }
            return Promise.resolve(res).then(onF, onR);
        };
        return b;
    }
    return {
        state,
        fake: {
            from: (t: string) => builder(t),
            channel: () => ({ httpSend: async () => ({ success: true }) }),
            removeChannel: () => undefined,
        },
    };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.fake,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/platform', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/platform')>()),
    getSessionRevocationWatermark: async () => ({ timestamp: h.state.watermark, degraded: false }),
    getPlatformSettings: async () => h.state.platformSettings,
}));

const { updateUserHeartbeat } = await import('../lib/db/users');
const { userActions } = await import('../api/actions/user');
const { _resetTenantNoticesForTests, invalidatePlatformNoticeCaches, noticesStampOf } = await import('../lib/db/tenantNotices');
type TenantNoticeRow = import('../lib/db/tenantNotices').TenantNoticeRow;

const live = (id: string, updatedAt = '2026-10-02T10:00:00+00:00') => ({
    id, title: 'Voice is down', content: 'Text chat works.', type: 'alert', audience: 'members', is_active: true,
    created_at: '2026-10-02T09:00:00+00:00', updated_at: updatedAt, expires_at: null, kind: 'incident', component: 'voice',
    still_works: 'Text chat works.', starts_at: '2026-10-02T09:00:00+00:00', ends_at: null, resolved_at: null, policy_path: null,
});

beforeEach(() => {
    h.state.notices = [];
    h.state.noticeReads = 0;
    h.state.noticeError = null;
    h.state.presenceWrites = [];
    h.state.watermark = '2026-10-01T00:00:00.000Z';
    h.state.platformSettings = {};
    _resetTenantNoticesForTests();
});

describe('user:heartbeat — the watermark and the live notices\' stamp', () => {
    it('answers exactly the three keys: the watermark, the stamp of what the live set delivers, the window\\u2019s stamp', async () => {
        h.state.notices = [live('a'), live('b')];
        const answer = await updateUserHeartbeat(5);
        expect(Object.keys(answer).sort()).toEqual(['force_logout_timestamp', 'maintenance_stamp', 'platform_notices_stamp']);
        expect(answer.force_logout_timestamp).toBe('2026-10-01T00:00:00.000Z');
        expect(answer.platform_notices_stamp).toMatch(/^[0-9a-f]{16}$/);
        expect(answer.platform_notices_stamp).toBe(noticesStampOf(h.state.notices as unknown as TenantNoticeRow[], Date.now()));
        // The heartbeat is still the presence write it always was.
        expect(h.state.presenceWrites).toEqual([{ last_active_at: expect.any(String) }]);
    });

    it('is the dispatcher action\'s answer too', async () => {
        h.state.notices = [live('a')];
        const answer = await userActions['user:heartbeat']({ userId: 5 });
        expect(answer).toEqual({ force_logout_timestamp: '2026-10-01T00:00:00.000Z', platform_notices_stamp: expect.stringMatching(/^[0-9a-f]{16}$/), maintenance_stamp: null });
    });

    // A tab learns the window moved from the heartbeat it already sends. Rev + phase: an edit moves it and so does the clock.
    // It rides the cached settings read, so it adds nothing per member.
    it('the maintenance stamp: null with no window, then rev and phase, moving with either', async () => {
        h.state.notices = [];
        expect((await updateUserHeartbeat(5)).maintenance_stamp).toBeNull();
        const inAnHour = new Date(Date.now() + 3_600_000).toISOString();
        const window = { v: 1, id: 'w', rev: 3, notice_id: null, scope: 'platform_wide', pause_at: null, close_at: inAnHour, expected_end: new Date(Date.now() + 7_200_000).toISOString(), title: 't', still_works: 's' };
        h.state.platformSettings = { maintenance_window: window };
        expect((await updateUserHeartbeat(5)).maintenance_stamp).toBe('3:announced');
        h.state.platformSettings = { maintenance_window: { ...window, rev: 4 } };
        expect((await updateUserHeartbeat(5)).maintenance_stamp).toBe('4:announced');
        h.state.platformSettings = { maintenance_window: { ...window, rev: 4, paused_at: new Date().toISOString() } };
        expect((await updateUserHeartbeat(5)).maintenance_stamp).toBe('4:paused');
        h.state.platformSettings = { maintenance_mode: true };
        expect((await updateUserHeartbeat(5)).maintenance_stamp).toBe('0:closed');
    });

    it('process-cached: the heartbeats of many members cost ONE notices read', async () => {
        h.state.notices = [live('a')];
        for (let userId = 1; userId <= 6; userId++) await updateUserHeartbeat(userId);
        expect(h.state.noticeReads).toBe(1);
    });

    it('moves when a notice is edited, and stays put when nothing changed', async () => {
        h.state.notices = [live('a')];
        const before = (await updateUserHeartbeat(5)).platform_notices_stamp;
        invalidatePlatformNoticeCaches();
        expect((await updateUserHeartbeat(5)).platform_notices_stamp).toBe(before);
        h.state.notices = [live('a', '2026-10-02T11:00:00+00:00')];
        invalidatePlatformNoticeCaches();
        expect((await updateUserHeartbeat(5)).platform_notices_stamp).not.toBe(before);
    });

    it('a failed notices read answers the last stamp known (nobody re-reads into the failure) — null before any', async () => {
        h.state.noticeError = { code: 'PGRST000', message: 'down' };
        expect((await updateUserHeartbeat(5)).platform_notices_stamp).toBeNull();
        h.state.noticeError = null;
        h.state.notices = [live('a')];
        const known = (await updateUserHeartbeat(5)).platform_notices_stamp;
        expect(known).toMatch(/^[0-9a-f]{16}$/);
        invalidatePlatformNoticeCaches();
        h.state.noticeError = { code: 'PGRST000', message: 'down' };
        const answer = await updateUserHeartbeat(5);
        expect(answer.platform_notices_stamp).toBe(known);
        // …and the watermark still answers beside it.
        expect(answer.force_logout_timestamp).toBe('2026-10-01T00:00:00.000Z');
    });
});
