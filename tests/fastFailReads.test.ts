// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// No silent retries for the boot's reads, the sign-in check and the cron job locks; retries elsewhere as now. The REAL
// service client (lib/supabaseServer.ts) over a fetch that answers 503 (the status postgrest-js retries at 1 s, 2 s and 4
// s): inside a fast-fail scope a read is asked once and answers at once; outside it is retried as before. Then each path,
// driven for real: the boot (api/query.ts initial-state), the sign-in check (identifySession) and the cron lease
// (withCronLease) each answer well inside the first retry's second, no request carries X-Retry-Count, and each says so in
// its words.
// =============================================================================

type Seen = { url: string; method: string; retry: string | null };
const seen: Seen[] = [];
const ORG = '00000000-0000-4000-8000-0000000000aa';
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/** What the database answers: `ok` for the reads the case lets through, 503 for everything else. */
let answer: (s: Seen) => Response | null = () => null;

beforeEach(() => {
    seen.length = 0;
    answer = () => null;
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const s: Seen = { url, method: String(init?.method ?? 'GET'), retry: new Headers(init?.headers).get('X-Retry-Count') };
        seen.push(s);
        return answer(s) ?? json({ message: 'down' }, 503);
    });
});
afterEach(() => { vi.unstubAllGlobals(); });

const { supabase } = await import('../lib/supabaseServer');
const { withFastFailReads, retryReadsFromHere } = await import('../lib/fastFailReads');
const { identifySession, SESSION_UNREAD_WORDS } = await import('../lib/live/admit');
const { withCronLease } = await import('../lib/cronLock');
const { signToken } = await import('../lib/auth');
const { ORG_UNREADABLE_WORDS, _resetOrgContextCache, resolveContext } = await import('../lib/context');
const queryHandler = (await import('../api/query')).default;
const { cache } = await import('../lib/cache');

/** The call's answer, or 'slow' when it is still out after 900 ms (the first retry waits 1 s). */
async function quick<T>(p: Promise<T>): Promise<T | 'slow'> {
    return Promise.race([p, new Promise<'slow'>((r) => setTimeout(() => r('slow'), 900))]);
}
const retried = () => seen.filter((s) => s.retry !== null);

function mockRes() {
    const res: Record<string, unknown> & { statusCode: number; body: unknown; headers: Record<string, string> } = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = (k: string, v: string) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    res.set = res.setHeader;
    return res;
}

describe('the scope', () => {
    it('inside it a read meeting 503 is asked once and answers at once', async () => {
        const read = await quick(withFastFailReads(async () => supabase.from('users').select('id').eq('id', 1)));
        expect(read).not.toBe('slow');
        expect((read as { error: unknown }).error).toBeTruthy();
        expect(seen).toHaveLength(1);
    });

    it('outside it the same read is retried as before; retryReadsFromHere hands a scope back to the retries', async () => {
        for (const run of [
            (signal: AbortSignal) => supabase.from('users').select('id').eq('id', 1).abortSignal(signal),
            (signal: AbortSignal) => withFastFailReads(async () => { retryReadsFromHere(); return supabase.from('users').select('id').eq('id', 1).abortSignal(signal); }),
        ]) {
            seen.length = 0;
            const ctrl = new AbortController();
            const out = Promise.resolve(run(ctrl.signal)).catch(() => null);
            const started = Date.now();
            while (seen.length < 2 && Date.now() - started < 3_000) await new Promise((r) => setTimeout(r, 50));
            ctrl.abort();
            await out;
            expect(seen.length).toBeGreaterThanOrEqual(2);
            expect(seen[1].retry).toBe('1');
        }
    }, timeBudget(10_000));
});

describe('the sign-in check (identifySession)', () => {
    it('a session read that fails is not retried and says so: 503 in words, never signed out', async () => {
        const token = signToken({ userId: 5, memberCreatedAt: '2026-01-01T00:00:00.000Z' });
        const out = await quick(identifySession({ token, ctx: { type: 'TENANT', organizationId: ORG, slug: 'lyra' } as never, actorIp: undefined, action: 'user:heartbeat', watermark: 'read' }));
        expect(out).toEqual({ ok: false, status: 503, body: { message: SESSION_UNREAD_WORDS, code: 'SESSION_UNREAD' } });
        expect(seen.length).toBeGreaterThan(0);
        expect(retried()).toEqual([]);
    });
});

describe('the boot (initial-state)', () => {
    const boot = async (token?: string) => {
        _resetOrgContextCache();
        cache.clear();
        const res = mockRes();
        await queryHandler({ method: 'GET', query: { target: 'initial-state' }, headers: { host: 'lyra.localhost:3000', ...(token ? { cookie: `myrsi_session=${token}` } : {}) } } as never, res as never);
        return res;
    };

    // The platform settings read answers (no rows: open), so the boot is not held by a close through a failed read.
    const settingsOpen = (s: Seen) => (s.url.includes('/platform_settings?') ? json([]) : null);

    it('an org lookup that fails is not retried: the outage answer in words at once', async () => {
        answer = settingsOpen;
        const res = await quick(boot());
        expect(res).not.toBe('slow');
        expect((res as ReturnType<typeof mockRes>).statusCode).toBe(503);
        expect((res as ReturnType<typeof mockRes>).body).toEqual({ message: ORG_UNREADABLE_WORDS, code: 'ORG_UNREADABLE' });
        expect(retried()).toEqual([]);
    });

    it("a member's session read that fails says the database is down, never boots them signed out", async () => {
        answer = (s) => {
            if (settingsOpen(s)) return settingsOpen(s);
            if (s.url.includes('/organizations?')) return json({ id: ORG, owner_id: 'owner', subscription_status: 'active', suspended_at: null });
            if (s.url.includes('/roles?')) return json([1, 2, 3, 4].map((id) => ({ id, name: ['Client', 'Member', 'Dispatcher', 'Admin'][id - 1], is_system: true })));
            if (s.method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-range': '*/1' } });
            return null;
        };
        const res = await quick(boot(signToken({ userId: 5, memberCreatedAt: '2026-01-01T00:00:00.000Z' })));
        expect(res).not.toBe('slow');
        expect((res as ReturnType<typeof mockRes>).statusCode).toBe(200);
        expect((res as ReturnType<typeof mockRes>).body).toMatchObject({ error: 'DATABASE_UNAVAILABLE' });
        expect(retried()).toEqual([]);
    });

    // The member's own row reads, and only the org ban meets one 503. Asked once, it says so: the outage answer, never the
    // sign-in page (the public payload), never the banned screen, never the bundle.
    it("a member whose ban read fails is told the database is down, never booted signed out", async () => {
        const created = '2026-01-01T00:00:00.000Z';
        const userRow = {
            id: 5, organization_id: ORG, created_at: created, name: 'Pilot', display_name: 'Pilot', discord_id: '123456789012345678',
            role_id: 2, tokens_valid_from: null, deleted_at: null, departed_at: null, avatar_url: null, rsi_handle: null,
            role: { id: 2, name: 'Member', is_system: true, role_permissions: [] },
        };
        answer = (s) => {
            if (settingsOpen(s)) return settingsOpen(s);
            if (s.url.includes('/organizations?')) return json({ id: ORG, owner_id: 'owner', subscription_status: 'active', suspended_at: null });
            if (s.url.includes('/roles?')) return json([1, 2, 3, 4].map((id) => ({ id, name: ['Client', 'Member', 'Dispatcher', 'Admin'][id - 1], is_system: true })));
            if (s.method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-range': '*/1' } });
            if (s.url.includes('/users?')) return json(userRow);
            if (s.url.includes('/organization_bans?')) return null;
            return json([]);
        };
        const res = await quick(boot(signToken({ userId: 5, memberCreatedAt: created })));
        expect(res).not.toBe('slow');
        expect(seen.filter((s) => s.url.includes('/organization_bans?'))).toHaveLength(1);
        expect((res as ReturnType<typeof mockRes>).statusCode).toBe(200);
        const body = (res as ReturnType<typeof mockRes>).body as Record<string, unknown>;
        expect(Object.keys(body).sort()).toEqual(['config', 'error']);
        expect(body.error).toBe('DATABASE_UNAVAILABLE');
        expect(retried()).toEqual([]);
    });
});

// The org lookup's cache is the whole server's. A boot's org read meeting one 503 is asked once and answers the outage; the
// next door of that org (services, a subset, live, uploads) asks and retries for itself, never answered from the boot's one
// failed attempt.
describe("the boot's failed org lookup stays its own", () => {
    const ORGROW = { id: ORG, owner_id: 'owner', subscription_status: 'active', suspended_at: null };
    const host = { host: 'lyra.localhost:3000' };

    it('control: a door outside the scope meets the same one 503, its retry lands, and it resolves the org', async () => {
        _resetOrgContextCache();
        cache.clear();
        let orgReads = 0;
        answer = (s) => { if (s.url.includes('/organizations?')) { orgReads++; return orgReads === 1 ? null : json(ORGROW); } return null; };
        const ctx = await resolveContext({ headers: host } as never);
        expect(ctx).toMatchObject({ type: 'TENANT', organizationId: ORG });
        expect(orgReads).toBe(2);
    }, timeBudget(15_000));

    it('after a boot met that 503, the next door reads the org itself and resolves it', async () => {
        _resetOrgContextCache();
        cache.clear();
        let orgReads = 0;
        answer = (s) => {
            if (s.url.includes('/platform_settings?')) return json([]);
            if (s.url.includes('/organizations?')) { orgReads++; return orgReads === 1 ? null : json(ORGROW); }
            return null;
        };
        const bootRes = mockRes();
        await queryHandler({ method: 'GET', query: { target: 'initial-state' }, headers: host } as never, bootRes as never);
        expect(bootRes.statusCode).toBe(503);
        expect(bootRes.body).toEqual({ message: ORG_UNREADABLE_WORDS, code: 'ORG_UNREADABLE' });
        expect(orgReads).toBe(1);
        const ctx = await resolveContext({ headers: host } as never);
        expect(ctx).toMatchObject({ type: 'TENANT', organizationId: ORG });
        expect(ctx.unreadable).toBeUndefined();
        expect(orgReads).toBe(2);
    }, timeBudget(15_000));
});

describe('the cron job lock (withCronLease)', () => {
    it('the lock is decided at once: its settings read is asked once, never retried (a failed read keeps the last known window)', async () => {
        cache.clear();
        const out = await quick(withCronLease('w10-probe', 30, async () => undefined));
        expect(out).not.toBe('slow');
        expect(seen.filter((s) => s.url.includes('/platform_settings?'))).toHaveLength(1);
        expect(retried()).toEqual([]);
    });
});
