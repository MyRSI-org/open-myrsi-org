// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockRes } from './fixtures/maintenanceDispatcher';

// =============================================================================
// A completion refused by a SecurityDenial AFTER its outcome landed. The denial keeps its class with the `requestMoved` mark
// (completionHeldAfterMove), so through the whole dispatcher: exactly ONE security audit record with the denial's auditEvent, the
// request's owed work resolved and its crew asks withdrawn (request:complete), the denial's words to the caller. The REAL handler,
// dispatchAsMember, request:complete and completeRequest (its status write over a row store); only moveClientReputation is made to
// throw. Mutation-proved: completionHeldAfterMove returning the denial without the mark (the asks stay open, this file red).
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const REQ = 'SR-DENIED';
const ACTOR = 5;
const CLIENT = 42;
const CLIENT_ROLE = 1;

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        audits: [] as Array<Record<string, unknown>>,
        resolves: [] as Array<Record<string, unknown>>,
        user: null as unknown,
    };
    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        let verb: 'select' | 'update' | 'insert' | 'delete' | null = null;
        let payload: Record<string, unknown> = {};
        let countMode = false;
        const matched = () => (state.rows[table] || []).filter((r) =>
            preds.every(([col, val]) => (val === null ? r[col] == null : String(r[col]).toLowerCase() === String(val).toLowerCase())));
        const settle = () => {
            if (verb === 'insert') {
                (state.rows[table] ||= []).push({ ...payload });
                return [{ ...payload }];
            }
            const rows = matched();
            if (verb === 'update') for (const r of rows) Object.assign(r, payload);
            return rows;
        };
        const builder: Record<string, unknown> = {
            select: (_cols?: unknown, opts?: { head?: boolean }) => { verb = verb ?? 'select'; if (opts?.head) countMode = true; return builder; },
            update: (p: Record<string, unknown>) => { verb = 'update'; payload = p; return builder; },
            insert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return builder; },
            upsert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            is: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            ilike: (col: string, val: unknown) => { preds.push([col, String(val)]); return builder; },
            in: () => builder,
            not: () => builder,
            order: () => builder,
            limit: () => builder,
            single: async () => ({ data: settle()[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()[0] ?? null, error: null }),
            then: (res: (v: unknown) => unknown) => {
                const data = settle();
                return Promise.resolve(countMode ? { data: null, error: null, count: data.length } : { data, error: null, count: data.length }).then(res);
            },
        };
        return builder;
    }
    return { state, supabase: { from: (t: string) => makeBuilder(t), rpc: async () => ({ data: null, error: null }) } };
});

vi.mock('../lib/db/shortLease.js', () => ({ withShortLease: async (_key: string, work: () => Promise<unknown>) => ({ held: true, value: await work() }) }));
vi.mock('../lib/db/common.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    supabase: h.supabase,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
    broadcastToOrg: vi.fn(),
    getSystemRoles: async () => ({ client: { id: CLIENT_ROLE, name: 'Client' } }),
}));
vi.mock('../lib/db/notifications.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    createNotification: vi.fn().mockResolvedValue(undefined),
    notify: vi.fn().mockResolvedValue({ recipientIds: [], notificationIds: [] }),
    resolveNotifications: async (args: Record<string, unknown>) => { h.state.resolves.push(args); return 1; },
}));
vi.mock('../lib/push.js', async (importOriginal) => ({ ...(await importOriginal<object>()), sendPushToStaff: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/duty.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getDutyReading: vi.fn().mockResolvedValue({ mode: 'availability', onDutyCount: 1 }),
}));
// The refusal after the status write: the client is found not to be one this completion may move.
vi.mock('../lib/db/reputationMoves.js', async (importOriginal) => {
    const { SecurityDenial } = await import('../lib/errors');
    return {
        ...(await importOriginal<object>()),
        moveClientReputation: async () => {
            throw new SecurityDenial('That client is not in this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId: ORG, requestId: REQ } });
        },
    };
});

// The dispatcher's own reads (tests/dispatchAsMemberParity.test.ts's stand-ins): a member of this org, nothing banned or locked.
vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' }) }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.state.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => ({
    ...(await importOriginal<object>()), verifyToken: () => ({ userId: ACTOR }), tokenIssuedAt: () => new Date(Date.now()),
}));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<object>()),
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
    commsUnitLeadCovers: async () => false,
}));

const handler = (await import('../api/services')).default;
const { ServiceRequestStatus: S } = await import('../types');

const complete = async () => {
    const res = mockRes();
    await handler({
        method: 'POST', headers: { cookie: 'myrsi_session=tok' },
        body: { action: 'request:complete', payload: { requestId: REQ, report: { outcome: S.Success, clientReputationChange: 3 } } },
    } as never, res);
    return { status: res.statusCode as number, body: res.body as { message?: string } };
};

beforeEach(() => {
    h.state.audits = [];
    h.state.resolves = [];
    h.state.user = {
        id: ACTOR, organizationId: ORG, roleId: 3, role: 'Dispatcher', permissions: ['request:complete', 'request:dispatch'],
        tokensValidFrom: null, discordId: null, auth_user_id: null,
    };
    h.state.rows = {
        service_requests: [{ id: REQ, organization_id: ORG, client_id: CLIENT, service_type: 'Rescue', status: S.InProgress, queued_reason: null }],
        users: [
            { id: ACTOR, organization_id: ORG, role_id: 3, reputation: 80, rsi_handle: 'theactor' },
            { id: CLIENT, organization_id: ORG, role_id: CLIENT_ROLE, reputation: 50, rsi_handle: 'theclient' },
        ],
        request_responders: [],
        status_history: [],
    };
});

describe('a denial after the completion landed, through the dispatcher', () => {
    it('one audit record with its event, the owed work and the crew asks resolved, and the denial\'s words to the caller', async () => {
        const { status, body } = await complete();
        // The outcome landed before the refusal.
        expect(h.state.rows.service_requests[0].status).toBe(S.Success);
        expect(h.state.audits.filter((a) => a.event === 'authz.cross_org.denied')).toHaveLength(1);
        expect(h.state.audits).toHaveLength(1);
        expect(h.state.audits[0]).toMatchObject({ action: 'request:complete', actorUserId: ACTOR, organizationId: ORG, requestId: expect.any(String) });
        expect(h.state.resolves).toEqual([
            expect.objectContaining({ organizationId: ORG, source: 'request', sourceId: REQ, excludeTypes: ['crew_ask'], resolvedBy: { by: 'user', userId: ACTOR } }),
            expect.objectContaining({ organizationId: ORG, source: 'request', sourceId: REQ, types: ['crew_ask'], resolvedBy: { by: 'system', reason: 'request_closed' } }),
        ]);
        expect(status).toBe(500);
        expect(body.message).toBe('That client is not in this organisation.');
    });

    it('a completion with no reputation to move lands with no audit record and resolves as before (vacuity)', async () => {
        const res = mockRes();
        await handler({
            method: 'POST', headers: { cookie: 'myrsi_session=tok' },
            body: { action: 'request:complete', payload: { requestId: REQ, report: { outcome: S.Success } } },
        } as never, res);
        expect(h.state.audits).toEqual([]);
        expect(h.state.resolves).toHaveLength(2);
        expect(res.statusCode).not.toBe(500);
    });
});
