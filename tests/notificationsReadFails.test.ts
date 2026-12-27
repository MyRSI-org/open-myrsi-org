// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The inbox reads (the page and Action required) were safeFetch, so any failed read answered [] and the bell and Action required said
// nothing was owed over a read that failed. They read strictly now: the spine's lag and a table not migrated yet are still no rows;
// any other failure rejects with our words and its code, and subset=notifications answers an error. The real readers
// (lib/db/notifications.ts) over a Supabase stub, through api/query.ts's real subset.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({
    error: null as null | { code?: string; message?: string; details?: string; hint?: string },
    countsFail: true,
    viewer: null as any,
}));

vi.mock('../lib/supabaseServer.js', () => {
    // A count (head) read fails only when `countsFail` says so: the subset's answer is then decided by the list reads alone.
    const makeBuilder = () => {
        let head = false;
        const builder: any = {};
        for (const m of ['eq', 'is', 'in', 'or', 'order', 'limit', 'range']) builder[m] = () => builder;
        builder.select = (_cols: unknown, opts?: { head?: boolean }) => { head = opts?.head === true; return builder; };
        const answer = () => (h.error && (!head || h.countsFail) ? { data: null, count: null, error: h.error } : { data: head ? null : [], count: 0, error: null });
        builder.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(answer()).then(resolve, reject);
        return builder;
    };
    return {
        supabase: { from: () => makeBuilder() },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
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

const POSTGREST_FAILURE = { code: '57014', message: 'canceling statement due to statement timeout', details: 'row 41 of notifications', hint: 'raise statement_timeout' };

beforeEach(() => {
    h.error = null;
    h.countsFail = true;
    h.viewer = { id: 5, organizationId: ORG, roleId: 7, discordId: '300000000000000003', permissions: [], auth_user_id: null, tokensValidFrom: null };
});

describe('the inbox reads, strict', () => {
    it('a PostgREST failure rejects both reads with our words and its code, never the database\'s message', async () => {
        h.error = POSTGREST_FAILURE;
        for (const read of [notif.getOpenActions(ORG, 5), notif.getUserNotifications(ORG, 5), notif.getOpenActionsCounted(ORG, 5)]) {
            const err = await read.catch((e: unknown) => e) as Error & { code?: string };
            expect(err).toBeInstanceOf(Error);
            expect(err.message).toBe('The notifications could not be read.');
            expect(err.code).toBe('57014');
            expect(err.message).not.toContain('statement');
        }
    });

    it('subset=notifications answers an error over a failed list read (the counts read), never an empty inbox', async () => {
        h.error = POSTGREST_FAILURE;
        h.countsFail = false;
        const r = await notificationsSubset();
        expect(r.status).not.toBe(200);
        expect(r.status).toBeGreaterThanOrEqual(500);
        expect(r.body?.notifications).toBeUndefined();
        expect(JSON.stringify(r.body ?? {})).not.toContain('statement');
    });

    it('a schema cache that failed to reload (PGRST205, every table at once) throws, never an empty inbox', async () => {
        h.error = { code: 'PGRST205', message: 'Could not find the table in the schema cache' };
        await expect(notif.getOpenActions(ORG, 5)).rejects.toThrow('The notifications could not be read.');
        await expect(notif.getUserNotifications(ORG, 5)).rejects.toThrow('The notifications could not be read.');
    });

    it.each(['42P01', '42703', 'PGRST204'])('a table or column not migrated yet (%s) is still no rows', async (code) => {
        h.error = { code, message: 'relation "notifications" does not exist' };
        await expect(notif.getOpenActions(ORG, 5)).resolves.toEqual([]);
        await expect(notif.getUserNotifications(ORG, 5)).resolves.toEqual([]);
        await expect(notif.getOpenActionsCounted(ORG, 5)).resolves.toEqual({ rows: [], count: 0 });
    });

    it('a 42P01 answers the subset as an empty inbox, as before', async () => {
        h.error = { code: '42P01', message: 'relation "notifications" does not exist' };
        const r = await notificationsSubset();
        expect(r.status).toBe(200);
        expect(r.body).toEqual({ notifications: [], unreadCount: 0, openActionCount: 0 });
    });

    it('the two counts already throw on a failed read (no 0 over a failure)', async () => {
        h.error = POSTGREST_FAILURE;
        await expect(notif.getUnreadCount(ORG, 5)).rejects.toThrow();
        await expect(notif.getOpenActionCount(ORG, 5)).rejects.toThrow();
    });
});
