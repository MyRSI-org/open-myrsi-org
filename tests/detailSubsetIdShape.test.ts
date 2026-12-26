// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// =============================================================================
// The by-id `*_detail` subsets: the id has its column's shape before any read
// =============================================================================
// Each `*_detail` case of handleState compares its `?id=` with a uuid, integer or bigint column. A malformed value reached
// PostgREST, Postgres refused the cast (22P02, 22003) and the read answered a 500 with an error log. DETAIL_SUBSET_ID names
// every case's shape; handleState checks it once, after the read gates and before the switch, so a malformed id is a 400 in
// words and no reader runs (and no table is asked). Drives the REAL handler over a recording lib/db and Supabase client.

const ORG = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({
    viewer: null as any,
    reached: [] as string[],
    tables: [] as string[],
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: '11111111-1111-4111-8111-111111111111', ownerId: 'owner-auth', slug: 'org' }) }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: 5, exp: Date.now() + 1000 }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/maintenanceAdmin', async (importOriginal) => ({ ...(await importOriginal<object>()), passesMaintenance: async () => false }));
vi.mock('../lib/supabaseServer.js', () => {
    // Any table read is recorded and answers nothing (a chain that resolves to no row).
    const chain = (): any => new Proxy({}, {
        get(_t, key) {
            if (key === 'then') return (ok: (v: unknown) => unknown) => ok({ data: null, error: null, count: 0 });
            return () => chain();
        },
    });
    return {
        supabase: { from: (t: string) => { h.tables.push(t); return chain(); }, rpc: (f: string) => { h.tables.push(`rpc:${f}`); return chain(); } },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db', () => new Proxy({
    getPlatformSettings: async () => ({}),
    getUserById: async () => h.viewer,
    findActiveBan: async () => null,
    resolveActingUser: async (u: unknown) => u,
    isClientCaller: async () => false,
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => true,
} as Record<string, unknown>, {
    // Any other reader: recorded by name, with nothing to say.
    get(target, key) {
        if (typeof key !== 'string' || key === 'then') return undefined;
        if (key in target) return target[key];
        return async () => { h.reached.push(key); return null; };
    },
    has: () => true,
}));

const { default: query, DETAIL_SUBSET_ID, DETAIL_SUBSET_ID_CHECKED_BY_READER, SUBSET_REQUIRED_PERMISSION, detailIdProblem } = await import('../api/query');
const { readEventDetail } = await import('../lib/db/events');

async function viaState(subset: string, id?: string): Promise<{ status: number; body: unknown }> {
    const res: any = { status(c: number) { res.statusCode = c; return res; }, json(b: unknown) { res.body = b; return res; }, setHeader: () => res, statusCode: 0, body: undefined };
    const q: Record<string, unknown> = { target: 'state', subset };
    if (id !== undefined) q.id = id;
    await query({ method: 'GET', query: q, headers: { cookie: 'myrsi_session=tok', host: 'org.example.test' } } as never, res);
    return { status: res.statusCode, body: res.body };
}

const everyPermission = () => ({
    id: 5, organizationId: ORG, roleId: 2, discordId: '300000000000000003',
    permissions: [...new Set(Object.values(SUBSET_REQUIRED_PERMISSION).flat())], auth_user_id: null, tokensValidFrom: null,
});

const MALFORMED: Record<string, string[]> = {
    uuid: ['not-a-uuid', '00000000-0000-4000-8000-00000000000g', '00000000-0000-4000-8000-0000000000011', '12', 'SR-ABC123', `${'a'.repeat(4000)}`, "x' or '1'='1"],
    int4: ['0', '-1', '1.5', '1e3', '12abc', ' 1', '012', '2147483648', '9999999999', '00000000-0000-4000-8000-000000000001'],
    int8: ['0', '-1', '1.5', '1e3', '12abc', ' 1', '012', '9007199254740992', '99999999999999999', '00000000-0000-4000-8000-000000000001'],
    request: ['SR-ABC12', 'SR-ABC1234', 'SR-ABC 12', 'ABC123', '12', '00000000-0000-4000-8000-000000000001'],
};
const WELL_FORMED: Record<string, string[]> = {
    uuid: ['00000000-0000-4000-8000-000000000001', 'ABCDEF00-0000-4000-8000-00000000000A'],
    int4: ['1', '2147483647'],
    int8: ['1', '2147483648', '9007199254740991'],
    request: ['SR-ABC123', 'sr-abc123'],
};

beforeEach(() => {
    h.viewer = everyPermission();
    h.reached = [];
    h.tables = [];
});

describe('every *_detail case of handleState names its id shape', () => {
    const source = readFileSync(resolve(__dirname, '../api/query.ts'), 'utf8');
    const cases = [...source.matchAll(/^\s*case '([a-z_]+_detail)':/gm)].map((m) => m[1]);

    it('finds the detail cases at all', () => {
        expect(cases.length).toBeGreaterThanOrEqual(18);
    });

    it('each case is in DETAIL_SUBSET_ID or checks its id in its reader, and the map names only real cases', () => {
        for (const c of cases) {
            expect(Object.prototype.hasOwnProperty.call(DETAIL_SUBSET_ID, c) || DETAIL_SUBSET_ID_CHECKED_BY_READER.includes(c), c).toBe(true);
        }
        for (const k of [...Object.keys(DETAIL_SUBSET_ID), ...DETAIL_SUBSET_ID_CHECKED_BY_READER]) expect(cases, k).toContain(k);
    });
});

describe('a malformed or missing id is a 400 in words, and no reader runs', () => {
    const rows = Object.entries(DETAIL_SUBSET_ID).flatMap(([subset, shape]) => MALFORMED[shape].map((bad) => [subset, shape, bad] as const));
    it.each(rows)('%s (%s) refuses %j', async (subset, _shape, bad) => {
        expect(await viaState(subset, bad)).toEqual({ status: 400, body: { message: 'Invalid id parameter' } });
        expect(h.reached).toEqual([]);
        expect(h.tables.filter((t) => t !== 'roles' && t !== 'organizations')).toEqual([]);
    });

    it.each(Object.keys(DETAIL_SUBSET_ID))('%s with no id: Missing id parameter, nothing read', async (subset) => {
        expect(await viaState(subset)).toEqual({ status: 400, body: { message: 'Missing id parameter' } });
        expect(h.reached).toEqual([]);
    });
});

describe('a well-formed id passes the shape check to its reader', () => {
    const rows = Object.entries(DETAIL_SUBSET_ID).flatMap(([subset, shape]) => WELL_FORMED[shape].map((good) => [subset, shape, good] as const));
    it.each(rows)('%s (%s) reads %j', async (subset, shape, good) => {
        expect(detailIdProblem(shape, good)).toBeNull();
        const { status } = await viaState(subset, good);
        expect(status).not.toBe(400);
        expect(h.reached.length + h.tables.length).toBeGreaterThan(0);
    });
});

describe('event_detail checks its own id before any read', () => {
    it.each(MALFORMED.uuid)('readEventDetail(%j) is null and asks no table', async (bad) => {
        expect(await readEventDetail(ORG, { id: 5, permissions: [] } as never, bad)).toBeNull();
        expect(h.tables).toEqual([]);
    });
});
