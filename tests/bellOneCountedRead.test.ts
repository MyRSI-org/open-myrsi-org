// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The bell's owed-work count from the Needs-you list's own exact count (lib/db/notifications.ts
// getOpenActionsCounted, api/query.ts subset=notifications)
// =============================================================================
// subset=notifications read the open actions (the Needs-you list, capped at MAX_LIST) and, beside it, a head count of the
// same rows for the badge: two statements over one filter. The list now asks `{ count: 'exact' }` and the badge takes that
// count, one statement and one snapshot. The count is every open action whatever the cap cut (past MAX_LIST it is more than
// the rows); a failure that is not lag throws; the spine's lag answers no rows and the count's own read, as the pair did.
// Pinned over the fake PostgREST through the real subset: 3 statements, was 4.

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ME = 5;

const h = vi.hoisted(() => ({
    fake: null as unknown as import('./helpers/fakePostgrest').FakePostgrest,
    viewer: null as unknown,
}));

vi.mock('../lib/supabaseServer.js', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    return { ...(await importOriginal<object>()), supabase: h.fake.supabase };
});
vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: '11111111-1111-4111-8111-111111111111', ownerId: 'owner-auth', slug: 'org' }) }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: 5, exp: Date.now() + 1000 }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/maintenanceAdmin', async (importOriginal) => ({ ...(await importOriginal<object>()), passesMaintenance: async () => false }));
vi.mock('../lib/db', async () => {
    const real = await vi.importActual<typeof import('../lib/db/notifications')>('../lib/db/notifications');
    return new Proxy({
        getPlatformSettings: async () => ({}),
        getUserById: async () => h.viewer,
        findActiveBan: async () => null,
        resolveActingUser: async (u: unknown) => u,
        isClientCaller: async () => false,
        isModuleOn: async () => true,
        isGovernmentEnabled: async () => true,
        getOpenActions: real.getOpenActions,
        getUserNotifications: real.getUserNotifications,
        getUnreadCount: real.getUnreadCount,
        getOpenActionCount: real.getOpenActionCount,
        getOpenActionsCounted: real.getOpenActionsCounted,
    } as Record<string, unknown>, {
        get(target, key) {
            if (typeof key !== 'string' || key === 'then') return undefined;
            if (key in target) return target[key];
            return async () => ({});
        },
        has: () => true,
    });
});

const notif = await import('../lib/db/notifications');
const { default: query } = await import('../api/query');

async function notificationsSubset(): Promise<{ status: number; body: any }> {
    const res: any = { status(c: number) { res.statusCode = c; return res; }, json(b: unknown) { res.body = b; return res; }, setHeader: () => res, statusCode: 0, body: undefined };
    await query({ method: 'GET', query: { target: 'state', subset: 'notifications' }, headers: { cookie: 'myrsi_session=tok', host: 'org.example.test' } } as never, res);
    return { status: res.statusCode, body: res.body };
}

let seq = 0;
const row = (over: Record<string, unknown>) => {
    seq += 1;
    return {
        id: seq, organization_id: ORG, user_id: ME, type: 'info', title: `T${seq}`, body: '', link: null, metadata: {}, read_at: null,
        created_at: new Date(Date.UTC(2026, 10, 1, 0, 0, seq)).toISOString(), kind: 'fyi', category: null, source: null, source_id: null,
        resolved_at: null, resolved_by: null, voice: null, ...over,
    };
};
const seedOpen = (n: number) => Array.from({ length: n }, () => row({ kind: 'action' }));

const notificationReads = () => h.fake.calls.filter((c) => c.table === 'notifications');

beforeEach(() => {
    seq = 0;
    h.fake.reset();
    h.viewer = { id: ME, organizationId: ORG, roleId: 7, discordId: '300000000000000003', permissions: [], auth_user_id: null, tokensValidFrom: null };
    h.fake.tables.notifications = [
        ...seedOpen(3),
        row({ kind: 'action', resolved_at: '2026-11-02T00:00:00.000Z' }), // resolved: not owed
        row({ kind: 'fyi' }), row({ kind: 'fyi', read_at: '2026-11-02T00:00:00.000Z' }),
        row({ kind: 'action', user_id: 6 }), // another member's
        row({ kind: 'action', organization_id: OTHER }), // another org's
    ];
});

describe('subset=notifications', () => {
    it('reads the open actions and their count in one statement: 3 notifications statements, was 4; the answer as before', async () => {
        const r = await notificationsSubset();
        expect(r.status).toBe(200);
        expect(r.body.openActionCount).toBe(3);
        expect(r.body.unreadCount).toBe(5); // the three open actions, the resolved one and the fyi, none read
        expect(r.body.notifications.filter((n: { kind: string; resolvedAt?: string | null }) => n.kind === 'action' && !n.resolvedAt)).toHaveLength(3);
        expect(notificationReads()).toHaveLength(3); // the open actions (counted), the page, the unread head count
        expect(notificationReads().filter((c) => c.select === 'id')).toHaveLength(1); // only the unread count is a head read
    });

    it('past MAX_LIST the badge counts every open action, more than the list holds', async () => {
        h.fake.tables.notifications = seedOpen(150);
        const { rows, count } = await notif.getOpenActionsCounted(ORG, ME);
        expect(rows).toHaveLength(100);
        expect(count).toBe(150);
        expect(count).toBe(await notif.getOpenActionCount(ORG, ME));
        expect(rows.map((r) => r.id)).toEqual((await notif.getOpenActions(ORG, ME)).map((r) => r.id));
    });

    it('the list and count equal the pair they replace', async () => {
        const { rows, count } = await notif.getOpenActionsCounted(ORG, ME);
        expect(rows).toEqual(await notif.getOpenActions(ORG, ME));
        expect(count).toBe(await notif.getOpenActionCount(ORG, ME));
    });

    it('a failed read throws (an error, never a 0 badge); spine lag is no rows and the count\'s own read, as before', async () => {
        h.fake.failOn('notifications', 1, '57014');
        await expect(notif.getOpenActionsCounted(ORG, ME)).rejects.toThrow('The notifications could not be read.');
        h.fake.reset();
        h.fake.tables.notifications = seedOpen(2);
        h.fake.failOn('notifications', 1, '42703'); // the list's select lags; the count's own read does not
        await expect(notif.getOpenActionsCounted(ORG, ME)).resolves.toEqual({ rows: [], count: 2 });
        expect(notificationReads()).toHaveLength(2); // the two the pair always sent on that path
    });
});
