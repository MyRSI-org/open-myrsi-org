// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockRes } from './fixtures/maintenanceDispatcher';

// =============================================================================
// A service type's name is cleaned (cleanDisplayName) and bound to the 200 characters the filing door accepts
// (lib/db/requests.ts offeredServiceTypeOf), so the form never offers a type that can never be filed. admin:add_service_type
// and admin:update_service_type refuse an empty name or one past 200 in words (400) before the write; an update that names no
// name passes as today. Through the REAL handler and dispatchAsMember over a row store. Mutation-proved: either handler
// passing the name through unchecked (its 201 case red: saved).
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const ACTOR = 5;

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
            // A key sent as undefined is no key on the wire (JSON drops it), as PostgREST receives it.
            if (verb === 'update') rows.forEach((r) => Object.assign(r, JSON.parse(JSON.stringify(payload))));
            if (verb === 'delete') state.rows[table] = (state.rows[table] || []).filter((r) => !rows.includes(r));
            if (verb === 'insert') { const added = { id: 100 + (state.rows[table] ?? []).length, ...payload }; (state.rows[table] ||= []).push(added); return { data: [{ ...added }], error: null }; }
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
vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' }) }));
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

const send = async (action: string, payload: Record<string, unknown>) => {
    const res = mockRes();
    await handler({ method: 'POST', headers: { cookie: 'myrsi_session=tok' }, body: { action, payload } } as never, res);
    return { status: res.statusCode as number, message: (res.body as { message?: string }).message };
};
const types = () => h.state.rows.service_types ?? [];

beforeEach(() => {
    h.state.lines = [];
    h.state.settingsReadFails = false;
    h.state.user = {
        id: ACTOR, organizationId: ORG, roleId: 3, role: 'Admin', permissions: ['admin:access', 'admin:config:servicetypes'], tokensValidFrom: null, discordId: null, auth_user_id: null,
    };
    h.state.rows = {
        users: [{ id: ACTOR, organization_id: ORG, role_id: 3, deleted_at: null }],
        service_types: [{ id: 7, organization_id: ORG, name: 'Rescue', icon: 'x', color: '#fff', description: '', is_active: true }],
    };
});

describe('a service type name the filing door accepts', () => {
    it('add: 201 characters is refused 400 in words and nothing is written; 200 is saved', async () => {
        expect(await send('admin:add_service_type', { name: 'a'.repeat(201), icon: 'x', color: '#fff', isActive: true })).toEqual({
            status: 400, message: 'A service type name is 200 characters at most.',
        });
        expect(types()).toHaveLength(1);
        expect((await send('admin:add_service_type', { name: 'b'.repeat(200), icon: 'x', color: '#fff', isActive: true })).status).toBe(200);
        expect(types().map((t) => t.name)).toEqual(['Rescue', 'b'.repeat(200)]);
    });

    it('add: a name of invisible characters only is refused 400; a name with spaces around it is saved cleaned', async () => {
        expect(await send('admin:add_service_type', { name: '\u200B\u200B \u2060', icon: 'x', color: '#fff', isActive: true })).toEqual({
            status: 400, message: 'A service type needs a name.',
        });
        expect(types()).toHaveLength(1);
        expect((await send('admin:add_service_type', { name: '  Medical   evac  ', icon: 'x', color: '#fff', isActive: true })).status).toBe(200);
        expect(types().map((t) => t.name)).toEqual(['Rescue', 'Medical evac']);
    });

    it('update: 201 characters and invisible-only are refused 400, the type unchanged; 200 is saved; no name keeps the name', async () => {
        expect((await send('admin:update_service_type', { id: 7, name: 'c'.repeat(201), icon: 'x', color: '#fff', isActive: true })).status).toBe(400);
        expect((await send('admin:update_service_type', { id: 7, name: '\u200B', icon: 'x', color: '#fff', isActive: true })).status).toBe(400);
        expect(types()[0].name).toBe('Rescue');
        expect((await send('admin:update_service_type', { id: 7, name: 'd'.repeat(200), icon: 'x', color: '#fff', isActive: true })).status).toBe(200);
        expect(types()[0].name).toBe('d'.repeat(200));
        expect((await send('admin:update_service_type', { id: 7, icon: 'y', color: '#000', isActive: false })).status).toBe(200);
        expect(types()[0]).toMatchObject({ name: 'd'.repeat(200), icon: 'y', is_active: false });
    });
});
