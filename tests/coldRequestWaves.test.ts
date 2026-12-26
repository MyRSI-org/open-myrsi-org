// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createHash } from 'node:crypto';

// =============================================================================
// The cold-request preamble: what every request pays after an idle spell, when the 30 s settings and org-by-slug caches and
// the 5 minute features and roles caches are empty. The REAL handlers (api/query.ts for a state read, api/services.ts for an
// action) over the evaluating fake, a round trip at a time (tests/helpers/statementWaves.ts), in the org of
// tests/fixtures/personnelRecordWavesWorld.ts.
//
//   - The org lookup carries the module switches (lib/context.ts, seedOrgFeatures): a module's gate reads no row of its own.
//   - A state read with a session cookie starts its session read beside the settings read and the org lookup (api/query.ts
//     handler), and takes it where it read it before. An action's stays after the org lookup: the dispatcher's unknown-org
//     and unreadable-org refusals read no session, and an early read would add one there.
//   - Nothing else changes: each answer is the one af34684 gave (its sha1, recorded there over this world), warm and cold.
// =============================================================================

type Fake = import('./helpers/fakePostgrest').FakePostgrest;
const h = vi.hoisted(() => ({ fake: null as unknown as Fake }));

vi.mock('../lib/installation.js', async (real) => ({ ...(await real<typeof import('../lib/installation.js')>()), THE_ORG_ID: '11111111-1111-4111-8111-111111111111' }));
vi.mock('../lib/supabaseServer.js', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    const { worldFrom } = await import('./fixtures/personnelRecordWavesWorld');
    h.fake = makeFakePostgrest();
    const from = worldFrom(h.fake);
    return {
        ...(await importOriginal<object>()),
        supabase: {
            from,
            rpc: async () => ({ data: null, error: null }),
            channel: () => ({ httpSend: async () => ({ success: true }) }),
            removeChannel: () => undefined,
            auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } },
        },
    };
});

const { cache } = await import('../lib/cache');
const { _resetOrgContextCache } = await import('../lib/context');
const { signToken } = await import('../lib/auth');
const { MEMBER_DEFAULT_PERMS, DISPATCHER_DEFAULT_PERMS } = await import('../lib/db/seeder');
const { default: queryHandler } = await import('../api/query');
const { default: servicesHandler } = await import('../api/services');
const W = await import('./fixtures/personnelRecordWavesWorld');
const { inWaves, waveOf } = await import('./helpers/statementWaves');

function mockRes() {
    const res = { statusCode: 0, body: undefined as unknown, headers: {} as Record<string, unknown> } as {
        statusCode: number; body: unknown; headers: Record<string, unknown>;
        status(c: number): unknown; json(b: unknown): unknown; setHeader(k: string, v: unknown): unknown; set(k: string, v: unknown): unknown;
    };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; return res; };
    res.set = res.setHeader;
    return res;
}

interface Case { door: 'state' | 'services'; viewer: number; subset?: string; action?: string }
const CASES: Record<string, Case> = {
    // A module's subset (SUBSET_REQUIRED_FEATURE: operations), as staff, a member and a Client (refused 403 by the role id).
    state_operations_staff: { door: 'state', viewer: W.STAFF, subset: 'operations' },
    state_operations_member: { door: 'state', viewer: W.PEER, subset: 'operations' },
    state_operations_client: { door: 'state', viewer: W.CLIENT_USER, subset: 'operations' },
    // A subset on no module.
    state_requests_staff: { door: 'state', viewer: W.STAFF, subset: 'requests' },
    // An action in a module's namespace (OPTIONAL_FEATURE_NAMESPACES: hr), as staff and a member.
    services_hr_staff: { door: 'services', viewer: W.STAFF, action: 'hr:my_application' },
    services_hr_member: { door: 'services', viewer: W.PEER, action: 'hr:my_application' },
};

interface Sent { status: number; body: unknown; waves: string[][]; selects: Array<{ table: string; select: string | undefined }> }

async function send(c: Case, token: string): Promise<Sent> {
    const headers = { host: `${W.SLUG}.localhost:3000`, cookie: `myrsi_session=${token}` };
    const req = c.door === 'state'
        ? { method: 'GET', query: { target: 'state', subset: c.subset }, headers, ip: '127.0.0.1', socket: {} }
        : { method: 'POST', query: {}, body: { action: c.action, payload: {} }, headers: { ...headers, origin: `http://${W.SLUG}.localhost:3000` }, ip: '127.0.0.1', socket: {} };
    const res = mockRes();
    const handler = c.door === 'state' ? queryHandler : servicesHandler;
    const from = h.fake.calls.length;
    const { waves } = await inWaves(async () => { await handler(req as never, res as never); });
    const selects = h.fake.calls.slice(from).map((call) => ({ table: call.table, select: call.select }));
    return { status: res.statusCode, body: JSON.parse(JSON.stringify(res.body ?? null)) as unknown, waves, selects };
}

/** One request, cold (every cache empty) or warm (the same request once before). */
async function open(key: string, cold: boolean): Promise<Sent> {
    const c = CASES[key];
    W.seedWorld(h.fake, { member: [...MEMBER_DEFAULT_PERMS], dispatcher: [...DISPATCHER_DEFAULT_PERMS] });
    (h.fake.tables as Record<string, unknown[]>).pricing_tiers = [{ tier_name: 'pro', is_active: true, min_members: 1, max_members: 3000 }];
    const token = signToken({ userId: c.viewer, memberCreatedAt: W.SESSION_CREATED });
    cache.clear();
    _resetOrgContextCache();
    if (!cold) await send(c, token);
    return send(c, token);
}

/** The mapper's stand-in for a participant it could not read is stamped when the module loads: its time is not the answer's. */
const standInFree = (v: unknown): unknown => JSON.parse(JSON.stringify(v), function (this: Record<string, unknown>, k, x) {
    return k === 'createdAt' && this.name === 'Unknown Agent' && this.id === 0 ? 'stand-in' : x;
});
const sha = (v: unknown) => createHash('sha1').update(JSON.stringify(standInFree(v))).digest('hex').slice(0, 10);

beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(W.NOW));
});
afterAll(() => { vi.useRealTimers(); });

/**
 * Each answer's status and sha1 at af34684 over this world, warm and cold alike. The same answer with `operationTemplatesMeta`
 * beside the templates (a whole window, none held; 0938b5d472 and 325f246b11 before, every other key and every operation
 * byte-identical, measured against e28651d).
 */
const ANSWERS: Record<string, [number, string]> = {
    state_operations_staff: [200, '864ffa1134'],
    state_operations_member: [200, '3d246dca2b'],
    state_operations_client: [403, '6d8d9e8590'],
    state_requests_staff: [200, 'a97100b7d3'],
    services_hr_staff: [200, '9e0d6228e4'],
    services_hr_member: [200, '9e0d6228e4'],
};

describe('every answer is the one it was', () => {
    it.each(Object.keys(CASES).map((k) => [k]))('%s: warm and cold', async (key) => {
        for (const cold of [false, true]) {
            const got = await open(key, cold);
            expect([got.status, sha(got.body)]).toEqual(ANSWERS[key]);
        }
    });
});

/** [warm waves, warm statements, cold waves, cold statements]. `base`: the same on e28651d. `af34684`: the same at af34684. */
type Four = [number, number, number, number];
const CEILINGS: Record<string, { now: Four; base: Four; af34684: Four }> = {
    state_operations_staff: { now: [4, 12, 5, 15], base: [5, 13, 6, 16], af34684: [5, 13, 8, 17] },
    state_operations_member: { now: [4, 11, 5, 14], base: [5, 12, 6, 15], af34684: [5, 12, 8, 16] },
    state_operations_client: { now: [2, 3, 3, 6], base: [2, 3, 3, 6], af34684: [2, 3, 4, 6] },
    state_requests_staff: { now: [4, 12, 5, 15], base: [4, 12, 5, 15], af34684: [4, 12, 6, 15] },
    services_hr_staff: { now: [3, 4, 7, 9], base: [3, 4, 7, 9], af34684: [3, 4, 8, 10] },
    services_hr_member: { now: [3, 4, 7, 9], base: [3, 4, 7, 9], af34684: [3, 4, 8, 10] },
};

describe('the round trips a request costs (waves N, was M)', () => {
    it.each(Object.entries(CEILINGS).map(([k, c]) => [k, c.now, c.base, c.af34684]))('%s: %j, was %j on e28651d (%j at af34684)', async (key) => {
        const warm = await open(key as string, false);
        const cold = await open(key as string, true);
        const got = [warm.waves.length, warm.waves.flat().length, cold.waves.length, cold.waves.flat().length];
        expect(got).toEqual(CEILINGS[key as string].now);
    });
});

describe('what the cold request reads of the org row', () => {
    it.each(Object.keys(CASES).map((k) => [k]))('%s: the org lookup carries the switches; no statement reads them alone', async (key) => {
        const cold = await open(key, true);
        const orgReads = cold.selects.filter((x) => x.table === 'organizations').map((x) => x.select);
        expect(orgReads[0]).toBe('id, slug, owner_id, subscription_status, suspended_at, features, over_cap_grace_until, member_count, pricing_tier');
        expect(orgReads).not.toContain('features');
    });
});

describe('where the session read goes, cold', () => {
    it.each(Object.keys(CASES).map((k) => [k]))('%s', async (key) => {
        const { waves } = await open(key, true);
        if (CASES[key].door === 'state') {
            // Beside the settings read, before the org lookup answers.
            expect(waveOf(waves, 'users')).toBe(0);
            expect(waveOf(waves, 'platform_settings')).toBe(0);
            expect(waveOf(waves, 'organizations')).toBe(1);
        } else {
            // The dispatcher's order: the settings, the org, then the session.
            expect([waveOf(waves, 'platform_settings'), waveOf(waves, 'organizations'), waveOf(waves, 'users')]).toEqual([0, 1, 2]);
        }
    });
});
