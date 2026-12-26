// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockRes } from './fixtures/maintenanceDispatcher';

// =============================================================================
// The signed-in claim (org:claim) refuses a wrong, expired or throttled code in its pinned words
// (tests/claimCodeAtomicity.test.ts) as a 400, never a 500 the founder's card must read as a server fault, and the dispatcher
// logs no "error executing action" for it. A database fault (the code's read failing) keeps its 500. Through the REAL
// handler, dispatchAsMember and org:claim; the database is a row store. Mutation-proved: org:claim throwing a plain Error
// again (this file red: 500 and the error line).
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const ACTOR = 5;
const CODE = 'SETUP-DEADBEEF';

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        settingsReadFails: false,
        lines: [] as Array<{ level: string; msg: string }>,
        user: null as unknown,
    };
    function makeBuilder(table: string) {
        const eqs: Array<[string, unknown]> = [];
        const isNulls: string[] = [];
        let verb: 'select' | 'update' | 'delete' | 'insert' = 'select';
        let payload: Record<string, unknown> = {};
        const read = (row: Record<string, unknown>, col: string): unknown => {
            const arrow = col.indexOf('->');
            if (arrow === -1) return row[col];
            const blob = row[col.slice(0, arrow)] as Record<string, unknown> | null;
            const v = blob?.[col.slice(arrow).replace(/^->>?/, '')];
            return col.slice(arrow).startsWith('->>') ? (v === undefined ? undefined : String(v)) : v;
        };
        const matched = () => (state.rows[table] || []).filter((r) => eqs.every(([c, v]) => read(r, c) === v) && isNulls.every((c) => (read(r, c) ?? null) === null));
        const settle = (): { data: Array<Record<string, unknown>> | null; error: unknown } => {
            if (table === 'settings' && verb === 'select' && state.settingsReadFails) return { data: null, error: { code: '57014', message: 'canceling statement' } };
            const rows = matched();
            if (verb === 'update') rows.forEach((r) => Object.assign(r, payload));
            if (verb === 'delete') state.rows[table] = (state.rows[table] || []).filter((r) => !rows.includes(r));
            if (verb === 'insert') { (state.rows[table] ||= []).push({ ...payload }); return { data: [{ ...payload }], error: null }; }
            return { data: rows.map((r) => ({ ...r })), error: null };
        };
        const b: Record<string, unknown> = {
            select: () => b,
            update: (p: Record<string, unknown>) => { verb = 'update'; payload = p; return b; },
            insert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return b; },
            upsert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return b; },
            delete: () => { verb = 'delete'; return b; },
            eq: (c: string, v: unknown) => { eqs.push([c, v]); return b; },
            is: (c: string) => { isNulls.push(c); return b; },
            in: () => b, not: () => b, or: () => b, order: () => b, limit: () => b,
            single: async () => { const r = settle(); return r.error ? { data: null, error: r.error } : { data: r.data![0] ?? null, error: r.data!.length ? null : { code: 'PGRST116' } }; },
            maybeSingle: async () => { const r = settle(); return r.error ? { data: null, error: r.error } : { data: r.data![0] ?? null, error: null }; },
            then: (res: (v: unknown) => unknown) => Promise.resolve(settle()).then(res),
        };
        return b;
    }
    return { state, supabase: { from: (t: string) => makeBuilder(t), rpc: async () => ({ data: null, error: null }) } };
});

vi.mock('../lib/log', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const make = (): Record<string, unknown> => ({
        debug: (msg: string) => { h.state.lines.push({ level: 'debug', msg }); },
        info: (msg: string) => { h.state.lines.push({ level: 'info', msg }); },
        warn: (msg: string) => { h.state.lines.push({ level: 'warn', msg }); },
        error: (msg: string) => { h.state.lines.push({ level: 'error', msg }); },
        child: () => make(),
    });
    return { ...real, log: make() };
});
vi.mock('../lib/db/common.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    supabase: h.supabase,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    broadcastToOrg: vi.fn(),
}));
vi.mock('../lib/orgSetup.js', async (importOriginal) => ({ ...(await importOriginal<object>()), adminRoleToClaim: async () => ({ id: 99 }) }));
vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' }) }));
vi.mock('../lib/firstBoot.js', () => ({ assertNoAdminYet: async () => undefined }));
vi.mock('../lib/setup/licence.js', () => ({ assertLicenceAgreed: async () => undefined, nameWhoAgreed: async () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => ({
    ...(await importOriginal<object>()), verifyToken: () => ({ userId: ACTOR }), tokenIssuedAt: () => new Date(Date.now()),
}));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    supabase: h.supabase,
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.state.user,
    getUserByAuthId: async () => h.state.user,
    resolveActingUser: async (u: Record<string, unknown>) => u,
    hasFeature: async () => true,
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => true,
    getOrgFeatures: async () => ({}),
    isClientCaller: async () => false,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 10, memberLimit: 20, graceUntil: null }),
    updateOrgMemberCount: async () => undefined,
    startSetupState: async () => ({ startedAt: 'x', fresh: false }),
}));

const handler = (await import('../api/services')).default;
const { _resetClaimGuesses, CLAIM_REFUSAL_MESSAGES } = await import('../api/actions/auth');

const claim = async (code: string) => {
    const res = mockRes();
    await handler({ method: 'POST', headers: { cookie: 'myrsi_session=tok' }, body: { action: 'org:claim', payload: { code } } } as never, res);
    return { status: res.statusCode as number, message: (res.body as { message?: string }).message };
};
const errorLines = () => h.state.lines.filter((l) => l.level === 'error' && l.msg === 'error executing action');

beforeEach(() => {
    _resetClaimGuesses();
    h.state.lines = [];
    h.state.settingsReadFails = false;
    h.state.user = {
        id: ACTOR, organizationId: ORG, roleId: 3, role: 'Member', permissions: [], tokensValidFrom: null, discordId: null, auth_user_id: null,
    };
    h.state.rows = {
        users: [{ id: ACTOR, organization_id: ORG, discord_id: '777777777777777777', role_id: 3, deleted_at: null }],
        settings: [{ organization_id: ORG, key: 'admin_setup_code', value: { code: CODE, created_at: new Date().toISOString() } }],
    };
});

describe('org:claim through the dispatcher', () => {
    it('a wrong code: 400 in the pinned words, no "error executing action" line', async () => {
        expect(await claim('SETUP-WRONG')).toEqual({ status: 400, message: CLAIM_REFUSAL_MESSAGES.invalid });
        expect(errorLines()).toEqual([]);
    });

    it('an expired code and a used one: 400 in their words', async () => {
        h.state.rows.settings[0].value = { code: CODE, created_at: new Date(Date.now() - 100 * 60 * 60 * 1000).toISOString() };
        expect(await claim(CODE)).toEqual({ status: 400, message: CLAIM_REFUSAL_MESSAGES.expired });
        expect(await claim(CODE)).toEqual({ status: 400, message: CLAIM_REFUSAL_MESSAGES.none });
        expect(errorLines()).toEqual([]);
    });

    it('a claimant made to wait: 400 in the throttled words', async () => {
        for (let n = 0; n < 9; n++) await claim('SETUP-WRONG');
        expect(await claim('SETUP-WRONG')).toEqual({ status: 400, message: CLAIM_REFUSAL_MESSAGES.throttled });
        expect(await claim(CODE)).toEqual({ status: 400, message: CLAIM_REFUSAL_MESSAGES.throttled });
        expect(errorLines()).toEqual([]);
    });

    it('the code cannot be read (a database fault): 500 as before, and logged', async () => {
        h.state.settingsReadFails = true;
        expect(await claim(CODE)).toEqual({ status: 500, message: 'Failed to verify claim code. Please try again.' });
        expect(errorLines()).toHaveLength(1);
    });

    it('the right code: claimed (vacuity)', async () => {
        const res = await claim(CODE);
        expect(res.status).toBe(200);
        expect(h.state.rows.users[0].role_id).toBe(99);
    });
});
