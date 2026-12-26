// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
// OPERATE › Broadcasts: the emergency-message log (lib/db/eam.ts listEamLog; the `eam_log`
// subset).
//   - the org's threads of the last 90 days, newest first, keyset-paged on (created_at, id) with
//     every thread reached once; never another org's, never one past its 90 days;
//   - each entry: the sender read now, the headline, the line count, reach and the excess, the
//     acknowledged count (the sender left out), the stand-down, live, the Discord outcome;
//   - the subset: admin:broadcast:eam, Client-refused, a malformed cursor a 400 before any read.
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
    return { ...actual, sendDiscordChannelMessage: async () => h.x.discordSend('', {}), editDiscordChannelMessage: async () => ({ ok: true }), listGuildChannels: async () => h.x.guildChannels };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => 'bot-token' }));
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
        resolveActingUser: async (u: any) => u,
        findActiveBan: async () => null,
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        isGovernmentEnabled: async () => false,
        isModuleOn: async () => true,
        getOrgFeatures: async () => ({}),
    };
});

const { sendEam, standDownEam, ackEam, listEamLog, parseEamLogCursor, EAM_LOG_PAGE } = await import('../lib/db/eam');
const query = (await import('../api/query')).default;
const { SUBSET_REQUIRED_PERMISSION, SUBSET_DENIED_TO_CLIENTS } = await import('../api/query');
const { freshHarness, seedOrg, RECIPIENTS, rid } = await import('./fixtures/eamHarness');
const { ORG, OTHER_ORG, member } = await import('./fixtures/eamDb');
const { EAM_RETENTION_DAYS } = await import('../lib/eam');
const { cache } = await import('../lib/cache');

const T0 = Date.parse('2026-10-02T20:14:00.000Z');
const MIN = 60_000;
const DAY = 86_400_000;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.db.reset();
    h.x = freshHarness(h.db);
    cache.clear();
    seedOrg(h.db, T0);
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'owls' };
    h.user = { id: 1, roleId: 13, permissions: ['admin:broadcast:eam'], organizationId: ORG, auth_user_id: 'u1', tokensValidFrom: null, role: 'Dispatcher' };
});
afterEach(() => { vi.useRealTimers(); });

async function sendAt(at: number, n: number, body = 'Break off and RTB. Rally at Olisar.', org = ORG, sender = { id: 1, name: 'Kael' }): Promise<string> {
    vi.setSystemTime(at);
    const out = await sendEam(org, sender, { body, requestId: rid(n) });
    vi.setSystemTime(T0);
    return String(out.eamId);
}

describe('listEamLog', () => {
    it('newest first, each entry whole: sender (read now), headline, lines, reach, acknowledged, stand-down, live, Discord', async () => {
        const older = await sendAt(T0 - 2 * DAY, 1, 'Medical, all hands.');
        const newer = await sendAt(T0 - 20 * MIN, 2);
        vi.setSystemTime(T0 - 18 * MIN);
        await sendEam(ORG, { id: 14, name: 'Ada' }, { body: 'Regroup on me.', requestId: rid(3) });
        await ackEam(ORG, 2, { eamId: newer, rev: 2 });
        await standDownEam(ORG, { id: 14, name: 'Ada' }, { eamId: newer, requestId: rid(4) });
        vi.setSystemTime(T0);
        for (const u of h.db.tables.users) if (u.id === 1) u.display_name = 'Kael Ward';
        const page = await listEamLog(ORG, null);
        expect(page.entries.map((e) => e.id)).toEqual([newer, older]);
        const [e] = page.entries;
        expect(e).toMatchObject({
            sender: { id: 1, name: 'Kael Ward' }, headline: 'Break off and RTB.', lines: 3, recipients: RECIPIENTS.length, overCap: 0,
            acknowledged: 2, live: false, discord: 'posted', stoodDown: { by: { id: 14, name: 'Ada' }, rev: 3 },
        });
        expect(page.entries[1]).toMatchObject({ headline: 'Medical, all hands.', lines: 1, acknowledged: 0, stoodDown: null, live: false });
        expect(page.next).toBeNull();
    });

    it('never another org\'s thread, never one past its 90 days', async () => {
        h.db.tables.users.push({ ...member(60, 21, 'Them'), organization_id: OTHER_ORG }, { ...member(61, 21, 'Them2'), organization_id: OTHER_ORG });
        await sendAt(T0 - MIN, 1, 'Theirs.', OTHER_ORG, { id: 60, name: 'Them' });
        await sendAt(T0 - (EAM_RETENTION_DAYS + 1) * DAY, 2, 'Too old.');
        const mine = await sendAt(T0 - 30 * MIN, 3);
        expect((await listEamLog(ORG, null)).entries.map((e) => e.id)).toEqual([mine]);
    });

    it('pages on (created_at, id), every thread once', async () => {
        const ids: string[] = [];
        // Oldest first, eleven minutes apart (past the merge window); the log reads newest first.
        const count = EAM_LOG_PAGE + 7;
        for (let i = 0; i < count; i++) ids.unshift(await sendAt(T0 - (count - i) * 11 * MIN, 10 + i, `Thread ${i}.`));
        const first = await listEamLog(ORG, null);
        expect(first.entries).toHaveLength(EAM_LOG_PAGE);
        expect(first.next).not.toBeNull();
        expect(parseEamLogCursor(first.next)).not.toBeNull();
        const second = await listEamLog(ORG, first.next);
        expect(second.next).toBeNull();
        const all = [...first.entries, ...second.entries].map((e) => e.id);
        expect(all).toEqual(ids);
    });

    it('an acknowledgement count that could not be read is null, never 0', async () => {
        await sendAt(T0 - MIN, 1);
        h.db.fail = (c) => (c.table === 'eam_recipients' && c.head ? { code: 'PGRST000', message: 'x' } : null);
        expect((await listEamLog(ORG, null)).entries[0].acknowledged).toBeNull();
    });

    it('since: the 16.0 notice\'s day while it is inside the 90 days, and null after (or when it cannot be read)', async () => {
        await sendAt(T0 - MIN, 1);
        // No notice (an org made after 16.0): the log is its whole life.
        expect((await listEamLog(ORG, null)).since).toBeNull();
        const arrived = new Date(T0 - 3 * 86_400_000).toISOString();
        h.db.tables.release_notices = [
            { organization_id: ORG, version: '16.0', module: 'comms', key: 'signal_operator_removed', created_at: arrived },
            // Another org's, another notice's and another release's day are never this org's log (each is older).
            { organization_id: OTHER_ORG, version: '16.0', module: 'comms', key: 'signal_operator_removed', created_at: new Date(T0 - 6 * 86_400_000).toISOString() },
            { organization_id: ORG, version: '16.0', module: 'personnel', key: 'records_and_profiles', created_at: new Date(T0 - 5 * 86_400_000).toISOString() },
            { organization_id: ORG, version: '16.1', module: 'comms', key: 'signal_operator_removed', created_at: new Date(T0 - 4 * 86_400_000).toISOString() },
            { organization_id: ORG, version: '16.0', module: 'comms', key: 'net_census', created_at: new Date(T0 - 7 * 86_400_000).toISOString() },
        ];
        expect((await listEamLog(ORG, null)).since).toBe(arrived);
        // Ninety days on, the log spans its whole window: the 90-day words again.
        expect((await listEamLog(ORG, null, T0 - 3 * 86_400_000 + 91 * 86_400_000)).since).toBeNull();
        h.db.fail = (c) => (c.table === 'release_notices' ? { code: 'PGRST000', message: 'x' } : null);
        expect((await listEamLog(ORG, null)).since).toBeNull();
    });

    it('a cursor that is not one is refused before any read', async () => {
        const before = h.db.calls.length;
        for (const bad of ['', 'x', '2026-10-02|nope', 'not-a-date|e0000000-0000-4000-8000-000000000001', '2026-10-02T20:14:00Z|e0000000-0000-4000-8000-000000000001),or(id.gt.0']) {
            await expect(listEamLog(ORG, bad), bad).rejects.toThrow();
        }
        expect(h.db.calls.length).toBe(before);
    });
});

describe('the eam_log subset', () => {
    function mockRes() {
        const res: Record<string, unknown> & { statusCode: number; body: unknown } = { statusCode: 0, body: undefined };
        res.status = (c: number) => { res.statusCode = c; return res; };
        res.json = (b: unknown) => { res.body = b; return res; };
        res.setHeader = () => res;
        return res;
    }
    async function get(q: Record<string, string> = {}) {
        const res = mockRes();
        await query({ method: 'GET', query: { target: 'state', subset: 'eam_log', ...q }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
        return res as unknown as { statusCode: number; body: Record<string, unknown> };
    }

    it('sits on admin:broadcast:eam and is Client-refused', () => {
        expect(SUBSET_REQUIRED_PERMISSION.eam_log).toBe('admin:broadcast:eam');
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('eam_log');
    });

    it('a holder reads the page; a member without the permission and a Client do not', async () => {
        await sendAt(T0 - MIN, 1);
        const ok = await get();
        expect(ok.statusCode).toBe(200);
        expect((ok.body.entries as unknown[]).length).toBe(1);
        h.user = { ...h.user, id: 2, roleId: 12, permissions: ['user:receive:eam'] };
        expect((await get()).statusCode).toBe(403);
        h.user = { ...h.user, id: 7, roleId: 11, permissions: ['admin:broadcast:eam'] };
        expect((await get()).statusCode).toBe(403);
    });

    it('a malformed cursor is a 400 before any read', async () => {
        const before = h.db.reads('eam_messages').length;
        expect((await get({ before: 'yesterday' })).statusCode).toBe(400);
        expect(h.db.reads('eam_messages').length).toBe(before);
    });

    it('a cursor in the right shape but not a real instant is the same 400, never a 500 from the database', async () => {
        const id = 'e0000000-0000-4000-8000-000000000001';
        const before = h.db.reads('eam_messages').length;
        // The last four parse in JavaScript (an offset up to 23:59) but not in Postgres (under 16 hours: 22009).
        for (const at of ['2026-13-45T10:00:00Z', '2026-10-02T25:61:00Z', '2026-10-02T10:00:00+99:99', '2026-02-30T10:00:00Z',
            '2026-10-02T10:00:00+16:00', '2026-10-02T10:00:00-16:00', '2026-10-02T10:00:00+23:59', '2026-10-02T10:00:00-2300']) {
            expect(parseEamLogCursor(`${at}|${id}`), at).toBeNull();
            expect((await get({ before: `${at}|${id}` })).statusCode, at).toBe(400);
        }
        expect(h.db.reads('eam_messages').length).toBe(before);
        // The server's own cursors still read: microseconds and an offset, verbatim.
        expect(parseEamLogCursor(`2026-10-02T20:14:00.123456+00:00|${id}`)).toEqual({ at: '2026-10-02T20:14:00.123456+00:00', id });
        expect(parseEamLogCursor(`2024-02-29T10:00:00Z|${id}`)).not.toBeNull();
        // The widest offsets Postgres takes still read.
        expect(parseEamLogCursor(`2026-10-02T10:00:00+15:59|${id}`)).not.toBeNull();
        expect(parseEamLogCursor(`2026-10-02T10:00:00-1545|${id}`)).not.toBeNull();
    });
});
