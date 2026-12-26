import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The release briefing on the WIRE: the `release_notices` subset and the boot key
// =============================================================================
// GET /api/query is executed through its real handler. The lib/db barrel is mocked for the boot's
// other readers, but getReleaseBriefing is routed to the REAL reader (lib/db/releaseNotices) over a
// filtering, projecting Supabase stub.
//
//   - `release_notices` subset: 200 for EVERY authed member (Clients get `notices: []`), the
//     viewer is the server-resolved currentUser — never anything on the query string.
//   - `initial-state`: `releaseBriefing` is present ONLY when the viewer has not acked this line
//     AND something survives the reader's filters; after the ack it is gone (and the notice rows
//     are not even read); a reader failure never 500s the boot.
//   - `main` never carries it and never calls the reader.

const h = vi.hoisted(() => ({
    ctx: null as any,
    decoded: null as any,
    user: null as any,
    rows: {} as Record<string, Array<Record<string, unknown>>>,
    reads: [] as Array<{ table: string; select: string }>,
    failRead: {} as Record<string, { code: string; message: string } | undefined>,
    readerCalls: [] as Array<{ organizationId: unknown; viewer: unknown; version: unknown; opts: unknown }>,
    readerThrows: false,
    /** When set, the reader answers this instead of running (pins the boot's OWN gate). */
    readerAnswer: null as any,
    /** getOrgFeatures answers null — "could not read". */
    featuresFail: false,
    /** The boot's reads in the order they START / END (the concurrency pin). */
    order: [] as string[],
    dutyDelayMs: 0,
    dutyThrows: false,
}));

/** The barrel's `supabase` (the boot's admin-count probe): count 1, so the real auth gate runs. */
function probeBuilder() {
    const b: any = {};
    for (const m of ['from', 'select', 'eq', 'is', 'not', 'order', 'limit', 'gt', 'in', 'single', 'maybeSingle']) b[m] = () => b;
    b.then = (resolve: any) => resolve({ count: 1, data: { id: 4 }, error: null });
    return b;
}

function topLevelKeys(select: string): string[] {
    return select.split(',').map(k => k.trim()).filter(Boolean);
}

/** lib/db/common's `supabase` — what the REAL reader and ack run on. */
function tableBuilder(table: string) {
    const q = { select: '', filters: [] as Array<[string, unknown]>, orders: [] as string[], limit: null as number | null, update: undefined as undefined | Record<string, unknown>, returning: false };
    const project = (r: Record<string, unknown>) => Object.fromEntries(topLevelKeys(q.select).filter(k => k in r).map(k => [k, r[k]]));
    const settle = () => {
        const hit = (h.rows[table] ?? []).filter(r => q.filters.every(([c, v]) => r[c] === v));
        if (q.update) {
            for (const r of hit) Object.assign(r, q.update);
            return { data: q.returning ? hit.map(project) : null, error: null };
        }
        h.reads.push({ table, select: q.select });
        const err = h.failRead[table];
        if (err) return { data: null, error: err };
        let out = hit;
        for (const c of [...q.orders].reverse()) out = [...out].sort((a, b) => ((a[c] as number) < (b[c] as number) ? -1 : (a[c] === b[c] ? 0 : 1)));
        if (q.limit !== null) out = out.slice(0, q.limit);
        return { data: out.map(project), error: null };
    };
    const b: any = {
        select: (cols: string) => { if (q.update) q.returning = true; q.select = cols; return b; },
        update: (p: Record<string, unknown>) => { q.update = p; return b; },
        eq: (c: string, v: unknown) => { q.filters.push([c, v]); return b; },
        order: (c: string) => { q.orders.push(c); return b; },
        limit: (n: number) => { q.limit = n; return b; },
        maybeSingle: async () => { const s = settle(); return { data: Array.isArray(s.data) ? (s.data[0] ?? null) : null, error: s.error }; },
        then: (onF: any, onR?: any) => Promise.resolve(settle()).then(onF, onR),
    };
    return b;
}

const CLIENT_ROLE = 1;

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => h.decoded, tokenIssuedAt: () => new Date(0) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => tableBuilder(t) },
        isClientCaller: async (_o: string, u: { roleId?: number | null } | null) => !u || u.roleId === CLIENT_ROLE,
        isClientCallerFailClosed: async (_o: string, u: { roleId?: number | null } | null) => !u || u.roleId === CLIENT_ROLE,
        isModuleOn: async () => true,
        getOrgFeatures: async () => (h.featuresFail ? null : {}),
    };
});
vi.mock('../lib/db', async () => {
    const real = await import('../lib/db/releaseNotices');
    return (await import('./helpers/settingsReadsMock')).withSettingsReads({
        isClientCaller: async (_o: any, u: any) => u?.roleId === CLIENT_ROLE,
        supabase: probeBuilder(),
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getLandingStats: async () => ({}),
        getUserById: async () => h.user,
        resolveActingUser: async (u: any) => u,
        findActiveBan: async () => null,
        getBanNotice: async () => null,
        getAllSettings: async () => ({ brandingConfig: { name: 'Lyra Org', iconUrl: '/icon.svg' } }),
        getSystemRoles: async () => ({ admin: { id: 4 } }),
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        getActiveTenantNotices: async () => [],
        hasFeature: async () => true,
        isModuleOn: async () => true,
        isGovernmentEnabled: async () => true,
        getState: async () => ({ users: [{ id: 8, name: 'Member Eight' }], onDutyCount: 0, dutyMode: 'availability' }),
        getMainState: async () => ({ users: [{ id: 8, name: 'Member Eight' }], onDutyCount: 0, dutyMode: 'availability' }),
        getDutyBoard: async () => {
            h.order.push('duty:start');
            if (h.dutyDelayMs > 0) await new Promise(r => setTimeout(r, h.dutyDelayMs));
            h.order.push('duty:end');
            if (h.dutyThrows) throw new Error('duty board read failed');
            return { mode: 'availability', onDutyCount: 0, shifts: [] };
        },
        getReleaseBriefing: async (organizationId: string, viewer: any, version?: string, opts?: any) => {
            h.order.push('reader');
            h.readerCalls.push({ organizationId, viewer, version, opts });
            if (h.readerThrows) throw new Error('reader exploded');
            if (h.readerAnswer) return h.readerAnswer;
            return real.getReleaseBriefing(organizationId, viewer, version, opts);
        },
    });
});

import handler from '../api/query';
const { ackRelease } = await import('../lib/db/releaseNotices');
const { RELEASE_KEY } = await import('../lib/version');
const { cache } = await import('../lib/cache');

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: string) => { res.headers[k] = v; return res; };
    return res;
}
function mockReq(query: any) {
    return { method: 'GET', query, headers: { cookie: 'myrsi_session=tok' } } as any;
}
/** What actually crosses the wire (undefined-valued keys vanish). */
const wire = (body: unknown) => JSON.parse(JSON.stringify(body));

const ORG = 'org-1';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth-id', slug: 'lyra' };
const member = { id: 8, organizationId: ORG, roleId: 2, role: 'Member', permissions: ['user:toggle_duty'], auth_user_id: 'u8', tokensValidFrom: null };
const client = { id: 5, organizationId: ORG, roleId: CLIENT_ROLE, role: 'Client', permissions: ['user:toggle_duty'], auth_user_id: 'u5', tokensValidFrom: null };

const NOTICE = {
    id: 'n-1', organization_id: ORG, version: RELEASE_KEY, module: 'duty', key: 'shift_clock', priority: 10,
    audience_permission: 'user:toggle_duty', title: 'You can see when your duty runs out, and top it up',
    body: 'Going on duty starts a three-hour shift.', link: null, link_label: null, action_source: null, action_id: null,
    created_at: '2026-09-23T10:00:00.000000+00:00',
};
const ADMIN_ONLY = { ...NOTICE, id: 'n-2', key: 'mode_default', priority: 20, audience_permission: 'admin:config:branding' };
/** A notice about a switchable module, to every member — its switch must be READ to be shown. */
const FLEET = { ...NOTICE, id: 'n-3', module: 'fleet', key: 'placements', priority: 30, audience_permission: null };

async function boot() {
    const res = mockRes();
    await handler(mockReq({ target: 'initial-state' }), res);
    return res;
}
async function subset(name: string, extra: Record<string, string> = {}) {
    const res = mockRes();
    await handler(mockReq({ target: 'state', subset: name, ...extra }), res);
    return res;
}

beforeEach(() => {
    h.ctx = TENANT;
    h.decoded = { userId: 8 };
    h.user = { ...member };
    h.rows = {
        users: [
            { id: 8, organization_id: ORG, release_seen_version: null, created_at: '2026-09-01T00:00:00.000000+00:00' },
            { id: 5, organization_id: ORG, release_seen_version: null, created_at: '2026-09-01T00:00:00.000000+00:00' },
        ],
        release_notices: [{ ...NOTICE }, { ...ADMIN_ONLY }],
    };
    h.reads = [];
    h.failRead = {};
    h.readerCalls = [];
    h.readerThrows = false;
    h.readerAnswer = null;
    h.featuresFail = false;
    h.order = [];
    h.dutyDelayMs = 0;
    h.dutyThrows = false;
    // The reader memoises the org's rows for a short TTL — every case starts from the table.
    cache.clear();
});

describe('the release_notices subset', () => {
    it('answers 200 for a member with the notices their permissions reach', async () => {
        const res = await subset('release_notices');
        expect(res.statusCode).toBe(200);
        expect(res.body.version).toBe(RELEASE_KEY);
        expect(res.body.seen).toBe(false);
        expect(res.body.notices.map((n: any) => n.id)).toEqual(['n-1']);
    });

    it('the viewer is the server-resolved caller — nothing on the query string can name another', async () => {
        const res = await subset('release_notices', { id: '5', userId: '5', organizationId: 'org-2' });
        expect(res.statusCode).toBe(200);
        expect(h.readerCalls).toHaveLength(1);
        expect(h.readerCalls[0].organizationId).toBe(ORG);
        expect((h.readerCalls[0].viewer as { id: number }).id).toBe(8);
        expect(res.body.version).toBe(RELEASE_KEY);
    });

    it('no ?version reads THIS build\'s line', async () => {
        await subset('release_notices');
        expect(h.readerCalls[0].version).toBe(RELEASE_KEY);
    });

    it('?version=<a release line> reads that line (Help re-reading a past release), through the same filters', async () => {
        h.rows.release_notices.push(
            { ...NOTICE, id: 'n-old', version: '15.9', key: 'old' },
            { ...ADMIN_ONLY, id: 'n-old-admin', version: '15.9', key: 'old_admin' },
        );
        const res = await subset('release_notices', { version: '15.9' });
        expect(res.statusCode).toBe(200);
        expect(h.readerCalls[0].version).toBe('15.9');
        expect(res.body.version).toBe('15.9');
        expect(res.body.notices.map((n: any) => n.id)).toEqual(['n-old']);
    });

    it.each([['16.0.0'], ['v16.0'], ['16'], [''], ['16.0;drop'], ['1234.0']])('?version=%j is a 400 before any read', async (v) => {
        const res = await subset('release_notices', { version: v });
        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({ message: 'Invalid version' });
        expect(h.readerCalls).toEqual([]);
        expect(h.reads.filter(r => r.table === 'release_notices')).toEqual([]);
    });

    it('a repeated ?version (an array) is read like a missing one — this build\'s line', async () => {
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'release_notices', version: ['15.9', '16.0'] }), res);
        expect(res.statusCode).toBe(200);
        expect(h.readerCalls[0].version).toBe(RELEASE_KEY);
    });

    it('a Client asking for another line still reads nothing', async () => {
        h.user = { ...client }; h.decoded = { userId: 5 };
        const res = await subset('release_notices', { version: '15.9' });
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ version: '15.9', seen: false, notices: [] });
        expect(h.reads.filter(r => r.table === 'release_notices')).toEqual([]);
    });

    it('an unreadable module switch: the subset answers the empty briefing, not a partial one', async () => {
        h.rows.release_notices = [{ ...NOTICE }, { ...FLEET }];
        h.featuresFail = true;
        const res = await subset('release_notices');
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ version: RELEASE_KEY, seen: false, notices: [] });
    });

    it('answers 200 for a Client — never a 403 — with no notices and no notice read', async () => {
        h.user = { ...client }; h.decoded = { userId: 5 };
        const res = await subset('release_notices');
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ version: RELEASE_KEY, seen: false, notices: [] });
        expect(h.reads.filter(r => r.table === 'release_notices')).toEqual([]);
    });

    it('still answers after the ack (Help re-reads the release): seen, with the notices', async () => {
        await ackRelease(8, ORG);
        const res = await subset('release_notices');
        expect(res.statusCode).toBe(200);
        expect(res.body.seen).toBe(true);
        expect(res.body.notices.map((n: any) => n.id)).toEqual(['n-1']);
    });
});

describe('the boot key (initial-state)', () => {
    it('is present while the viewer has not acked and something survives the filters', async () => {
        const res = await boot();
        expect(res.statusCode).toBe(200);
        const body = wire(res.body);
        expect(body.releaseBriefing).toMatchObject({ version: RELEASE_KEY, seen: false });
        expect(body.releaseBriefing.notices.map((n: any) => n.id)).toEqual(['n-1']);
        expect(Object.keys(body.releaseBriefing.notices[0]).sort()).toEqual(
            ['body', 'id', 'link', 'linkLabel', 'module', 'owed', 'subject', 'title', 'writtenAt'],
        );
        // The rest of the bundle is untouched.
        expect(body.duty).toEqual({ mode: 'availability', onDutyCount: 0, shifts: [] });
    });

    it('is absent after the ack — and the notice rows are not even read', async () => {
        expect(wire((await boot()).body).releaseBriefing).toBeDefined();
        const ack = await ackRelease(8, ORG, RELEASE_KEY);
        expect(ack.acked).toBe(true);
        h.reads = [];
        const res = await boot();
        expect(res.statusCode).toBe(200);
        expect('releaseBriefing' in wire(res.body)).toBe(false);
        expect(h.reads.filter(r => r.table === 'release_notices')).toEqual([]);
    });

    it('is absent when nothing survives the filters (no notice the viewer holds)', async () => {
        h.rows.release_notices = [{ ...ADMIN_ONLY }];
        const res = await boot();
        expect(res.statusCode).toBe(200);
        expect('releaseBriefing' in wire(res.body)).toBe(false);
    });

    it('is absent for a Client, whose boot reads no notice rows', async () => {
        h.user = { ...client }; h.decoded = { userId: 5 };
        const res = await boot();
        expect(res.statusCode).toBe(200);
        expect('releaseBriefing' in wire(res.body)).toBe(false);
        expect(h.reads.filter(r => r.table === 'release_notices')).toEqual([]);
    });

    it('a DB without (42703 on the self row) boots 200 without the key', async () => {
        h.failRead.users = { code: '42703', message: 'column users.release_seen_version does not exist' };
        const res = await boot();
        expect(res.statusCode).toBe(200);
        expect(res.body.error).toBeUndefined();
        expect('releaseBriefing' in wire(res.body)).toBe(false);
        expect(res.body.currentUser?.id).toBe(8);
    });

    it('a reader that throws never 500s the boot: 200, no key, the rest intact', async () => {
        h.readerThrows = true;
        const res = await boot();
        expect(res.statusCode).toBe(200);
        expect(res.body.error).toBeUndefined();
        expect('releaseBriefing' in wire(res.body)).toBe(false);
        expect(res.body.duty).toEqual({ mode: 'availability', onDutyCount: 0, shifts: [] });
    });

    it('the boot\'s OWN gate: a reader answer that says seen never becomes a boot key, even with notices', async () => {
        // The reader's unseenOnly short-circuit is the first layer; this pins the second, so a
        // reader change that returns the notices to an acked viewer still cannot re-show day one.
        h.readerAnswer = {
            version: RELEASE_KEY,
            seen: true,
            notices: [{ id: 'n-1', module: 'duty', title: 't', body: 'b', link: null, linkLabel: null, owed: false, subject: null, writtenAt: '2026-09-23T10:00:00.000Z' }],
        };
        const res = await boot();
        expect(res.statusCode).toBe(200);
        expect('releaseBriefing' in wire(res.body)).toBe(false);
        h.readerAnswer = { ...h.readerAnswer, seen: false };
        const res2 = await boot();
        expect(wire(res2.body).releaseBriefing?.notices).toHaveLength(1);
    });

    it('asks the reader for the unseen-only answer on THIS build\'s line', async () => {
        await boot();
        expect(h.readerCalls).toHaveLength(1);
        expect(h.readerCalls[0].version).toBe(RELEASE_KEY);
        expect(h.readerCalls[0].opts).toEqual({ unseenOnly: true });
    });

    it('a module switch that cannot be read: NO boot key — never a partial briefing the member would ack', async () => {
        h.rows.release_notices = [{ ...NOTICE }, { ...FLEET }];
        // Readable: both notices ride the boot.
        expect(wire((await boot()).body).releaseBriefing.notices.map((n: any) => n.id)).toEqual(['n-1', 'n-3']);
        // Unreadable: the duty notice alone would survive — the key is withheld entirely.
        h.featuresFail = true;
        const res = await boot();
        expect(res.statusCode).toBe(200);
        expect(res.body.error).toBeUndefined();
        expect('releaseBriefing' in wire(res.body)).toBe(false);
    });

    it('runs CONCURRENTLY with the duty board — the reader starts before the board has answered', async () => {
        h.dutyDelayMs = 25;
        const res = await boot();
        expect(res.statusCode).toBe(200);
        expect(wire(res.body).releaseBriefing).toBeDefined();
        // The board now waits for the Client role read (its crews are withheld by role id), so it may start a
        // tick after the reader; what this pins is that neither waits for the other's ANSWER.
        expect(h.order).toContain('duty:start');
        expect(h.order.indexOf('reader')).toBeGreaterThan(-1);
        expect(h.order.indexOf('reader')).toBeLessThan(h.order.indexOf('duty:end'));
    });

    it('the duty board\'s failure semantics are unchanged: its throw still fails the boot into the minimal state', async () => {
        h.dutyThrows = true;
        const res = await boot();
        expect(res.statusCode).toBe(200);
        expect(res.body.error).toBe('Database Connection Error');
        expect('releaseBriefing' in wire(res.body)).toBe(false);
        expect(wire(res.body).duty.unknown).toBe(true);
    });
});

describe('main never carries it', () => {
    it('an unseen member with notices: `main` has no releaseBriefing and never calls the reader', async () => {
        const res = await subset('main');
        expect(res.statusCode).toBe(200);
        expect('releaseBriefing' in wire(res.body)).toBe(false);
        expect(h.readerCalls).toEqual([]);
    });
});
