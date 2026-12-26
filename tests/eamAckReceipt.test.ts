// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
// A member's two writes on their OWN row (lib/db/eam.ts ackEam / recordEamReceipt) and the
// `broadcast:` namespace through the REAL dispatcher (api/services.ts).
//   - the acknowledgement only rises and never past the thread's revision; again is a no-op answer;
//   - receipts only upgrade (none → delivered → seen), never down;
//   - only the caller's row moves (the dispatcher forces `userId`); another member's, a foreign
//     thread, a missing one and a pruned one are the ONE 404 in words;
//   - `broadcast:` is Client-denied by the system Client ROLE ID above the permission gate (a
//     Client whose role drifted into admin:broadcast:eam can neither send nor acknowledge); the
//     five EAM actions pass a billing lock, the system broadcast does not.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as EamFakeDb,
    x: null as unknown as Harness,
    ctx: null as unknown,
    user: null as unknown as Record<string, unknown> | null,
    audits: [] as Array<Record<string, unknown>>,
    locked: false,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeEamDb } = await import('./fixtures/eamDb');
    h.db = makeEamDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async () => {
    const { fakeNotify } = await import('./fixtures/eamHarness');
    return { notify: (input: never) => fakeNotify(h.x, input) };
});
vi.mock('../lib/discord.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/discord.js')>();
    return { ...actual, sendDiscordChannelMessage: async () => ({ messageId: '300000000000000001' }), editDiscordChannelMessage: async () => ({ ok: true }), listGuildChannels: async () => h.x.guildChannels };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => 'bot-token' }));
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', async () => {
    const eam = await import('../lib/db/eam');
    return {
        ...eam,
        isClientCaller: async (_o: string, u: { roleId?: number | null } | null) => !u || u.roleId === 11,
        supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getUserById: async () => h.user,
        resolveActingUser: async (u: any) => u,
        getUserByAuthId: async () => h.user,
        findActiveBan: async () => null,
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: h.locked, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        hasFeature: async () => true,
        isGovernmentEnabled: async () => false,
        isModuleOn: async () => true,
        getOrgFeatures: async () => ({}),
        broadcastSystemAlert: async () => undefined,
    };
});

const { sendEam, ackEam, recordEamReceipt, EAM_WORDS } = await import('../lib/db/eam');
const services = await import('../api/services');
const handler = services.default;
const { fullPermissionMap, CLIENT_DENIED_NAMESPACES, LOCK_EXEMPT_ACTIONS, PROTECTED_PREFIXES, isLockExemptAction, validatePermissionMap } = services;
const { RenderableDenial } = await import('../lib/errors');
const { freshHarness, seedOrg, recipientsOf, rid } = await import('./fixtures/eamHarness');
const { ORG, OTHER_ORG } = await import('./fixtures/eamDb');
const { EAM_ACTIONS, EAM_RETENTION_DAYS } = await import('../lib/eam');
const { cache } = await import('../lib/cache');

const T0 = Date.parse('2026-10-02T20:14:00.000Z');
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'owls' };
const person = (id: number, roleId: number, permissions: string[]) =>
    ({ id, roleId, permissions, organizationId: ORG, auth_user_id: `u${id}`, tokensValidFrom: null, role: 'Member', name: `P${id}` });
const WREN = person(2, 12, ['user:receive:eam']);
const CLARA = person(7, 11, ['user:receive:eam', 'admin:broadcast:eam']);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.db.reset();
    h.x = freshHarness(h.db);
    cache.clear();
    seedOrg(h.db, T0);
    h.ctx = { ...TENANT };
    h.user = { ...WREN };
    h.audits = [];
    h.locked = false;
    services.perUserActionLimiter._reset();
});
afterEach(() => { vi.useRealTimers(); });

async function thread(): Promise<string> {
    const out = await sendEam(ORG, { id: 1, name: 'Kael' }, { body: 'Break off and RTB.', requestId: rid(1) });
    return String(out.eamId);
}
const rowOf = (id: string, userId: number) => recipientsOf(h.db, id).find((r) => r.user_id === userId);

function mockRes() {
    const res: Record<string, unknown> & { statusCode: number; body: unknown } = { statusCode: 0, body: undefined };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = () => res;
    return res;
}
async function call(action: string, payload: Record<string, unknown>) {
    const res = mockRes();
    await handler({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res as unknown as { statusCode: number; body: Record<string, unknown> & { data?: unknown } };
}

describe('the acknowledgement', () => {
    it('moves only the caller\'s row, only up, never past the thread', async () => {
        const id = await thread();
        await expect(ackEam(ORG, 2, { eamId: id, rev: 9 })).resolves.toMatchObject({ ackedRev: 1, acks: { count: 1, of: 10 } });
        expect(rowOf(id, 2)?.acked_rev).toBe(1);
        expect(rowOf(id, 3)?.acked_rev).toBeNull();
        // Again is the same answer, nothing moves.
        await expect(ackEam(ORG, 2, { eamId: id, rev: 1 })).resolves.toMatchObject({ ackedRev: 1 });
        // A merge makes rev 2; acknowledging rev 2 rises, acknowledging rev 1 after it does not fall back.
        vi.setSystemTime(T0 + 60_000);
        await sendEam(ORG, { id: 14, name: 'Ada' }, { body: 'Regroup on me.', requestId: rid(2) });
        await expect(ackEam(ORG, 2, { eamId: id, rev: 2 })).resolves.toMatchObject({ ackedRev: 2 });
        await expect(ackEam(ORG, 2, { eamId: id, rev: 1 })).resolves.toMatchObject({ ackedRev: 2 });
        expect(rowOf(id, 2)?.acked_rev).toBe(2);
    });

    it('missing, another org\'s, not theirs and pruned are the ONE 404 in words', async () => {
        const id = await thread();
        h.db.tables.users.push({ id: 40, organization_id: ORG, role_id: 12, name: 'Latecomer', display_name: null, deleted_at: null });
        const answers = await Promise.all([
            ackEam(ORG, 2, { eamId: 'e0000000-0000-4000-8000-0000000000ff', rev: 1 }).catch((e) => e),
            ackEam(OTHER_ORG, 30, { eamId: id, rev: 1 }).catch((e) => e),
            ackEam(ORG, 40, { eamId: id, rev: 1 }).catch((e) => e),
            ackEam(ORG, 2, { eamId: 'not-a-uuid', rev: 1 }).catch((e) => e),
        ]);
        for (const e of answers) {
            expect(e).toBeInstanceOf(RenderableDenial);
            expect(e).toMatchObject({ httpStatus: 404, clientCode: 'EAM_GONE', message: EAM_WORDS.notAvailable });
        }
        vi.setSystemTime(T0 + (EAM_RETENTION_DAYS + 1) * 86_400_000);
        await expect(ackEam(ORG, 2, { eamId: id, rev: 1 })).rejects.toMatchObject({ httpStatus: 404, message: EAM_WORDS.notAvailable });
        expect(rowOf(id, 2)?.acked_rev).toBeNull();
    });
});

describe('the receipts', () => {
    it('only upgrade: none → delivered → seen, never down', async () => {
        const id = await thread();
        await expect(recordEamReceipt(ORG, 2, { eamId: id, state: 'delivered' })).resolves.toEqual({ app: 'delivered' });
        await expect(recordEamReceipt(ORG, 2, { eamId: id, state: 'seen' })).resolves.toEqual({ app: 'seen' });
        await expect(recordEamReceipt(ORG, 2, { eamId: id, state: 'delivered' })).resolves.toEqual({ app: 'seen' });
        expect(rowOf(id, 2)).toMatchObject({ app: 'seen', state_rank: 2 });
        expect(rowOf(id, 3)).toMatchObject({ app: 'none', state_rank: 0 });
    });

    it('a state that is not a receipt is refused; another member\'s thread is the one 404', async () => {
        const id = await thread();
        await expect(recordEamReceipt(ORG, 2, { eamId: id, state: 'acknowledged' })).rejects.toThrow(EAM_WORDS.notAvailable);
        h.db.tables.users.push({ id: 40, organization_id: ORG, role_id: 12, name: 'Latecomer', display_name: null, deleted_at: null });
        await expect(recordEamReceipt(ORG, 40, { eamId: id, state: 'seen' })).rejects.toMatchObject({ httpStatus: 404 });
    });
});

describe('the dispatcher', () => {
    it('maps the five EAM actions: the send side on admin:broadcast:eam, the receive side on any session', () => {
        expect(fullPermissionMap[EAM_ACTIONS.send]).toBe('admin:broadcast:eam');
        expect(fullPermissionMap[EAM_ACTIONS.reach]).toBe('admin:broadcast:eam');
        expect(fullPermissionMap[EAM_ACTIONS.standDown]).toBe('admin:broadcast:eam');
        expect(fullPermissionMap[EAM_ACTIONS.ack]).toBe('user:manage:self');
        expect(fullPermissionMap[EAM_ACTIONS.receipt]).toBe('user:manage:self');
        expect(PROTECTED_PREFIXES).toContain('broadcast:');
        expect(CLIENT_DENIED_NAMESPACES).toContain('broadcast:');
        expect(validatePermissionMap()).toEqual({ missing: [], stale: [] });
    });

    it('acknowledges the CALLER\'s row whatever `userId` the payload names', async () => {
        const id = await thread();
        const res = await call(EAM_ACTIONS.ack, { eamId: id, rev: 1, userId: 3 });
        expect(res.statusCode).toBe(200);
        expect(rowOf(id, 2)?.acked_rev).toBe(1);
        expect(rowOf(id, 3)?.acked_rev).toBeNull();
    });

    it('a Client is refused above the gate — even one whose role drifted into the sender permission', async () => {
        const id = await thread();
        h.user = { ...CLARA };
        for (const action of [EAM_ACTIONS.ack, EAM_ACTIONS.receipt, EAM_ACTIONS.send, EAM_ACTIONS.standDown, EAM_ACTIONS.reach, 'broadcast:alert']) {
            const res = await call(action, { eamId: id, rev: 1, state: 'seen', body: 'Break off and RTB.', message: 'x' });
            expect(res.statusCode, action).toBe(403);
            expect(res.body.message, action).toBe('This area is not available to clients.');
        }
        expect(h.audits.filter((a) => a.event === 'authz.client_namespace.denied')).toHaveLength(6);
        expect(h.db.rpcCalls.filter((c) => c.args.p_sender === 7)).toEqual([]);
    });

    it('a member without the sender permission cannot send, stand down or ask the reach', async () => {
        await thread();
        for (const action of [EAM_ACTIONS.send, EAM_ACTIONS.standDown, EAM_ACTIONS.reach]) {
            const res = await call(action, { body: 'Break off and RTB.' });
            expect(res.statusCode, action).toBe(403);
        }
    });

    it('a malformed send is a 400 in words with no audit record', async () => {
        h.user = person(1, 13, ['admin:broadcast:eam', 'user:receive:eam']);
        const res = await call(EAM_ACTIONS.send, { body: '' });
        expect(res.statusCode).toBe(400);
        expect(res.body.message).toBe('Write the message first.');
        expect(h.audits).toEqual([]);
    });

    it('the five EAM actions pass a billing lock; the system broadcast does not', async () => {
        for (const a of Object.values(EAM_ACTIONS)) {
            expect(LOCK_EXEMPT_ACTIONS).toContain(a);
            expect(isLockExemptAction(a)).toBe(true);
        }
        expect(isLockExemptAction('broadcast:alert')).toBe(false);
        const id = await thread();
        h.locked = true;
        expect((await call(EAM_ACTIONS.ack, { eamId: id, rev: 1 })).statusCode).toBe(200);
        h.user = person(1, 13, ['admin:broadcast:eam', 'user:receive:eam']);
        expect((await call('broadcast:alert', { message: 'Rally at the hangar.' })).statusCode).toBe(403);
    });
});
