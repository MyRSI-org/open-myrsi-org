// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
// The emergency thread view's read (lib/db/eam.ts getEamThread; the `eam_thread` subset).
//   - one thread whole, oldest first: the first send, every update, the stand-down, each with its sender (read now) and
//     time, the bodies in full (the log carries only the first sentence);
//   - org-scoped on every read, failing closed: another org's thread and one past its 90 days are the same null (the
//     subset's one 404, in words); a failed lines read throws, never a part of the thread;
//   - exactly the log's readers: the log's permission (`admin:broadcast:eam`; the log has no reader without send rights,
//     so there is none here either), Client-refused by the system Client ROLE ID like the log.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as EamFakeDb,
    x: null as unknown as Harness,
    ctx: null as unknown,
    user: null as unknown as Record<string, unknown> | null,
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
vi.mock('../lib/carrierConfig.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/carrierConfig.js')>();
    return { ...actual, readCarrierConfig: async () => h.x.carrier };
});
vi.mock('../lib/livekitRooms.js', () => ({ listRooms: async () => [], listParticipants: async () => [] }));
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(0) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', async () => {
    const eam = await import('../lib/db/eam');
    return {
        ...eam,
        isClientCaller: async (_o: string, u: { roleId?: number | null } | null) => !u || u.roleId === 11,
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getUserById: async () => h.user,
        resolveActingUser: async (u: unknown) => u,
        findActiveBan: async () => null,
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        isGovernmentEnabled: async () => false,
        isModuleOn: async () => true,
        getOrgFeatures: async () => ({}),
    };
});

const { sendEam, standDownEam, getEamThread, EamReadUnavailable } = await import('../lib/db/eam');
const query = (await import('../api/query')).default;
const { SUBSET_REQUIRED_PERMISSION, SUBSET_DENIED_TO_CLIENTS } = await import('../api/query');
const { freshHarness, seedOrg, rid } = await import('./fixtures/eamHarness');
const { ORG, OTHER_ORG, member, DB_SECRET_TEXT } = await import('./fixtures/eamDb');
const { EAM_RETENTION_DAYS } = await import('../lib/eam');
const { cache } = await import('../lib/cache');

const T0 = Date.parse('2026-10-02T20:14:00.000Z');
const MIN = 60_000;
const DAY = 86_400_000;
const GONE = 'That message is no longer available.';
const holder = (perms: string[] = ['admin:broadcast:eam'], over: Record<string, unknown> = {}) =>
    ({ id: 1, roleId: 13, permissions: perms, organizationId: ORG, auth_user_id: 'u1', tokensValidFrom: null, role: 'Dispatcher', clearanceLevel: { level: 1 }, limitingMarkers: [], ...over });

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.db.reset();
    h.x = freshHarness(h.db);
    cache.clear();
    seedOrg(h.db, T0);
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'owls' };
    h.user = holder();
});
afterEach(() => { vi.useRealTimers(); });

/** A thread of three lines: Kael's first send, Ada's update two minutes later, Ada's stand-down. */
async function threeLines(): Promise<string> {
    vi.setSystemTime(T0 - 20 * MIN);
    const sent = await sendEam(ORG, { id: 1, name: 'Kael' }, { body: 'Break off and RTB. Rally at Olisar.', requestId: rid(1) });
    const id = String(sent.eamId);
    vi.setSystemTime(T0 - 18 * MIN);
    const merged = await sendEam(ORG, { id: 14, name: 'Ada' }, { body: 'Regroup on me.', requestId: rid(2) });
    expect(merged.eamId).toBe(id);
    vi.setSystemTime(T0 - 10 * MIN);
    await standDownEam(ORG, { id: 14, name: 'Ada' }, { eamId: id, requestId: rid(3) });
    vi.setSystemTime(T0);
    return id;
}

async function sendAt(at: number, n: number, org = ORG, sender = { id: 1, name: 'Kael' }): Promise<string> {
    vi.setSystemTime(at);
    const out = await sendEam(org, sender, { body: 'Medical, all hands.', requestId: rid(n) });
    vi.setSystemTime(T0);
    return String(out.eamId);
}

describe('getEamThread', () => {
    it('the whole thread oldest first: every line in full, each with its sender (read now) and time', async () => {
        const id = await threeLines();
        for (const u of h.db.tables.users) if (u.id === 1) u.display_name = 'Kael Ward';
        const t = await getEamThread(ORG, id);
        expect(t?.eamId).toBe(id);
        expect(t?.total).toBe(3);
        expect(t?.lines.map((l) => l.kind)).toEqual(['send', 'update', 'stand_down']);
        expect(t?.lines.map((l) => l.rev)).toEqual([1, 2, 3]);
        expect(t?.lines.map((l) => l.sender)).toEqual([{ id: 1, name: 'Kael Ward' }, { id: 14, name: 'Ada' }, { id: 14, name: 'Ada' }]);
        expect(t?.lines[0].body).toBe('Break off and RTB. Rally at Olisar.');
        expect(t?.lines[1].body).toBe('Regroup on me.');
        expect(t?.lines.map((l) => Date.parse(l.at))).toEqual([T0 - 20 * MIN, T0 - 18 * MIN, T0 - 10 * MIN]);
    });

    it('reads only this org, names no recipient, and a departed sender reads as a former member', async () => {
        const id = await threeLines();
        for (const u of h.db.tables.users) if (u.id === 14) u.deleted_at = new Date(T0 - DAY).toISOString();
        const before = h.db.calls.length;
        const t = await getEamThread(ORG, id);
        expect(t?.lines[2].sender.id).toBe(14);
        expect(t?.lines[2].sender.name).not.toBe('Ada');
        const reads = h.db.calls.slice(before);
        expect(reads.map((c) => c.table).sort()).toEqual(['eam_messages', 'eam_messages', 'users']);
        for (const c of reads) expect(c.preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
    });

    it('another org\'s thread and one past its 90 days are the same null; a day inside is read', async () => {
        h.db.tables.users.push({ ...member(60, 21, 'Them'), organization_id: OTHER_ORG }, { ...member(61, 21, 'Them2'), organization_id: OTHER_ORG });
        const theirs = await sendAt(T0 - MIN, 1, OTHER_ORG, { id: 60, name: 'Them' });
        const old = await sendAt(T0 - (EAM_RETENTION_DAYS + 1) * DAY, 2);
        const inside = await sendAt(T0 - (EAM_RETENTION_DAYS - 1) * DAY, 3);
        expect(await getEamThread(ORG, theirs)).toBeNull();
        expect(await getEamThread(ORG, old)).toBeNull();
        expect(await getEamThread(OTHER_ORG, inside)).toBeNull();
        expect((await getEamThread(ORG, inside))?.lines).toHaveLength(1);
    });

    it('a failed lines read throws its fixed words, never a part of the thread', async () => {
        const id = await threeLines();
        h.db.fail = (c) => (c.table === 'eam_messages' && c.preds.some((p) => p.col === 'head_id' && p.op === 'eq') ? { code: 'PGRST000', message: DB_SECRET_TEXT } : null);
        const err = await getEamThread(ORG, id).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(EamReadUnavailable);
        expect(String((err as Error).message)).not.toContain('DB-TEXT');
    });

    it('throws without an org', async () => {
        await expect(getEamThread('', '00000000-0000-4000-8000-000000000001')).rejects.toThrow(/organizationId is required/);
    });
});

describe('the subset', () => {
    function mockRes() {
        const res: Record<string, unknown> & { statusCode: number; body: unknown } = { statusCode: 0, body: undefined };
        res.status = (c: number) => { res.statusCode = c; return res; };
        res.json = (b: unknown) => { res.body = b; return res; };
        res.setHeader = () => res;
        return res;
    }
    async function get(q: Record<string, string>) {
        const res = mockRes();
        await query({ method: 'GET', query: { target: 'state', subset: 'eam_thread', ...q }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
        return res as unknown as { statusCode: number; body: Record<string, unknown> };
    }

    it('sits on the log\'s own permission and is Client-refused, as the log is', () => {
        expect(SUBSET_REQUIRED_PERMISSION.eam_thread).toBe(SUBSET_REQUIRED_PERMISSION.eam_log);
        expect(SUBSET_REQUIRED_PERMISSION.eam_thread).toBe('admin:broadcast:eam');
        expect(SUBSET_DENIED_TO_CLIENTS).toEqual(expect.arrayContaining(['eam_log', 'eam_thread']));
    });

    it('a sender reads it whole; a notices holder, a receiver and a Client on the Client role id are refused', async () => {
        const id = await threeLines();
        const ok = await get({ id });
        expect(ok.statusCode).toBe(200);
        expect((ok.body.lines as unknown[]).length).toBe(3);
        // Another sender (not the one who wrote it) reads it the same.
        h.user = holder(['admin:broadcast:eam'], { id: 11, roleId: 15 });
        expect((await get({ id })).statusCode).toBe(200);
        // OPERATE › Broadcasts' other half: a notices holder never reads the log, so never the thread.
        h.user = holder(['admin:config:notices'], { id: 12, roleId: 16 });
        expect((await get({ id })).statusCode).toBe(403);
        h.user = holder(['user:receive:eam'], { id: 2, roleId: 12 });
        expect((await get({ id })).statusCode).toBe(403);
        h.user = holder(['admin:broadcast:eam'], { id: 7, roleId: 11 });
        expect((await get({ id })).statusCode).toBe(403);
    });

    it('another org\'s thread and one past its 90 days are the one 404, in words', async () => {
        h.db.tables.users.push({ ...member(60, 21, 'Them'), organization_id: OTHER_ORG }, { ...member(61, 21, 'Them2'), organization_id: OTHER_ORG });
        const theirs = await sendAt(T0 - MIN, 1, OTHER_ORG, { id: 60, name: 'Them' });
        const old = await sendAt(T0 - (EAM_RETENTION_DAYS + 1) * DAY, 2);
        for (const id of [theirs, old]) {
            const r = await get({ id });
            expect(r.statusCode).toBe(404);
            expect(r.body).toEqual({ message: GONE });
        }
    });

    it('400 for a malformed id, before any read', async () => {
        const before = h.db.reads('eam_messages').length;
        expect((await get({ id: 'nope' })).statusCode).toBe(400);
        expect((await get({})).statusCode).toBe(400);
        expect(h.db.reads('eam_messages').length).toBe(before);
    });
});
