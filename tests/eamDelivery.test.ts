// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
// "Who didn't get it" (lib/db/eam.ts getEamDelivery; the `eam_delivery` subset).
//   - the four counts are EXACT head counts, past PostgREST's 1,000-row cap, the sender left out;
//   - the rows are the members still out — never an acknowledged one — "not reached" first, keyset
//     paged (state_rank, user_id) with every row reached exactly once;
//   - STATES ONLY: no row carries a time (a structural check over every key and value);
//   - `net` only for a radio:manage holder and only while the thread is live, read live from
//     LiveKit and never stored; an operation's net named only when the viewer can see it; LiveKit
//     down reads `unknown`, never "off";
//   - the subset: admin:broadcast:eam, Client-refused, 400 for a bad id or cursor, the one 404.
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
vi.mock('../lib/livekitRooms.js', () => ({
    listRooms: async () => { const rooms = h.x.rooms; if (rooms instanceof Error) throw rooms; return rooms; },
    listParticipants: async (_u: string, _k: string, _s: string, room: string) => {
        const p = h.x.participants[room];
        if (p instanceof Error) throw p;
        return p ?? [];
    },
}));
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

const { sendEam, ackEam, recordEamReceipt, getEamDelivery, _resetEamNetCache, EAM_DELIVERY_PAGE } = await import('../lib/db/eam');
const query = (await import('../api/query')).default;
const { SUBSET_REQUIRED_PERMISSION, SUBSET_DENIED_TO_CLIENTS } = await import('../api/query');
const { freshHarness, seedOrg, RECIPIENTS, recipientsOf, rid } = await import('./fixtures/eamHarness');
const { ORG, OTHER_ORG, member } = await import('./fixtures/eamDb');
const { EAM_LIVE_MS } = await import('../lib/eam');
const { cache } = await import('../lib/cache');
const { opNetIdentityOf } = await import('../lib/db/opGuests');

const T0 = Date.parse('2026-10-02T20:14:00.000Z');
const OP = 'c0000000-0000-4000-8000-000000000001';
const SECRET_OP = 'c0000000-0000-4000-8000-000000000002';
const holder = (perms: string[] = ['admin:broadcast:eam']) =>
    ({ id: 1, roleId: 13, permissions: perms, organizationId: ORG, auth_user_id: 'u1', tokensValidFrom: null, role: 'Dispatcher', clearanceLevel: { level: 1 }, limitingMarkers: [] });
const LIVEKIT = { state: 'configured', url: 'wss://lk.example.com', apiKey: 'k', apiSecret: 's' };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.db.reset();
    h.x = freshHarness(h.db);
    cache.clear();
    _resetEamNetCache();
    seedOrg(h.db, T0);
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'owls' };
    h.user = holder();
});
afterEach(() => { vi.useRealTimers(); });

async function thread(): Promise<string> {
    const out = await sendEam(ORG, { id: 1, name: 'Kael' }, { body: 'Break off and RTB.', requestId: rid(1) });
    return String(out.eamId);
}

/** Every key a delivery row may carry. A time would be a new key or an ISO-shaped value. */
const ROW_KEYS = new Set(['userId', 'name', 'state', 'push', 'app', 'net']);
const ISO_TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

describe('the counts and the rows', () => {
    it('counts each state exactly with the sender left out; lists the members still out, not reached first', async () => {
        const id = await thread();
        await ackEam(ORG, 2, { eamId: id, rev: 1 });
        await recordEamReceipt(ORG, 3, { eamId: id, state: 'seen' });
        await recordEamReceipt(ORG, 4, { eamId: id, state: 'delivered' });
        const d = await getEamDelivery(ORG, holder(), id, null);
        expect(d?.counts).toEqual({ acknowledged: 1, seen: 1, delivered: 1, not_reached: RECIPIENTS.length - 3 });
        const rows = d?.rows ?? [];
        expect(rows.map((r) => r.userId)).toEqual([...RECIPIENTS.filter((u) => u > 4), 4, 3]);
        expect(rows.map((r) => r.state)).toEqual([...Array(RECIPIENTS.length - 3).fill('not_reached'), 'delivered', 'seen']);
        expect(rows.map((r) => r.userId)).not.toContain(2);
        expect(rows.map((r) => r.userId)).not.toContain(1);
        expect(d?.eam).toMatchObject({ id, recipients: RECIPIENTS.length, acknowledged: 1, live: true, headline: 'Break off and RTB.' });
        expect(d?.next).toBeNull();
    });

    it('no row carries a time — every key is a state, a name or an id', async () => {
        const id = await thread();
        await recordEamReceipt(ORG, 3, { eamId: id, state: 'seen' });
        h.user = holder(['admin:broadcast:eam', 'radio:manage']);
        const d = await getEamDelivery(ORG, holder(['admin:broadcast:eam', 'radio:manage']), id, null);
        expect((d?.rows ?? []).length).toBeGreaterThan(0);
        for (const row of d?.rows ?? []) {
            for (const [k, v] of Object.entries(row)) {
                expect(ROW_KEYS.has(k), k).toBe(true);
                expect(JSON.stringify(v), k).not.toMatch(ISO_TIME);
            }
        }
    });

    it('counts past the 1,000-row cap exactly, and pages every row once', async () => {
        for (let i = 100; i < 1300; i++) h.db.tables.users.push(member(i, 12, `M${i}`));
        const id = await thread();
        const total = RECIPIENTS.length + 1200;
        const first = await getEamDelivery(ORG, holder(), id, null);
        expect(first?.counts.not_reached).toBe(total);
        const seen: number[] = [];
        let cursor: string | null = null;
        let pages = 0;
        do {
            const page = await getEamDelivery(ORG, holder(), id, cursor);
            expect(page?.rows.length).toBeLessThanOrEqual(EAM_DELIVERY_PAGE);
            seen.push(...(page?.rows ?? []).map((r) => r.userId));
            cursor = page?.next ?? null;
            pages++;
        } while (cursor !== null && pages < 50);
        expect(seen).toHaveLength(total);
        expect(new Set(seen).size).toBe(total);
    });

    it('a missing or another org\'s thread is null (the subset\'s 404)', async () => {
        const id = await thread();
        expect(await getEamDelivery(ORG, holder(), 'e0000000-0000-4000-8000-0000000000ff', null)).toBeNull();
        expect(await getEamDelivery(OTHER_ORG, holder(), id, null)).toBeNull();
    });
});

describe('on a net: radio:manage only, live only, read live', () => {
    beforeEach(() => {
        h.x.carrier = LIVEKIT;
        h.db.tables.radio_channels = [{ id: 'dispatch', organization_id: ORG, name: 'Dispatch' }];
        h.db.tables.units = [{ id: 3, organization_id: ORG, name: '2nd Squad' }];
        h.db.tables.operations = [
            { id: OP, organization_id: ORG, name: 'Nightfall', owner_id: 99, clearance_level: 0 },
            { id: SECRET_OP, organization_id: ORG, name: 'Blacklight', owner_id: 99, clearance_level: 5 },
        ];
        h.db.tables.operation_limiting_markers = [];
        h.x.rooms = [
            { name: 'radio-dispatch', numParticipants: 1 }, { name: 'radio-unit-3', numParticipants: 1 },
            { name: `op-radio-${OP}`, numParticipants: 1 }, { name: `op-radio-${SECRET_OP}`, numParticipants: 1 },
            { name: 'not-ours', numParticipants: 3 },
        ];
        h.x.participants = {
            'radio-dispatch': [{ identity: '5' }], 'radio-unit-3': [{ identity: '6' }],
            [`op-radio-${OP}`]: [{ identity: '10' }], [`op-radio-${SECRET_OP}`]: [{ identity: '11' }],
        };
    });

    it('a radio:manage holder sees who is on a net, by the net\'s name — an op\'s only when they can see the op', async () => {
        const id = await thread();
        const d = await getEamDelivery(ORG, holder(['admin:broadcast:eam', 'radio:manage', 'operations:view']), id, null);
        const net = Object.fromEntries((d?.rows ?? []).map((r) => [r.userId, r.net]));
        expect(net[5]).toEqual({ state: 'on', label: 'Dispatch' });
        expect(net[6]).toEqual({ state: 'on', label: '2nd Squad' });
        expect(net[10]).toEqual({ state: 'on', label: 'Nightfall' });
        expect(net[11]).toEqual({ state: 'on', label: 'An operation net' });
        expect(net[4]).toEqual({ state: 'off' });
        expect(d?.netsReadable).toBe(true);
    });

    it('On a shared operation net a member is known by an identity that is not their id, and still reads as on it', async () => {
        h.x.participants[`op-radio-${OP}`] = [{ identity: opNetIdentityOf(OP, 10) }];
        const id = await thread();
        const d = await getEamDelivery(ORG, holder(['admin:broadcast:eam', 'radio:manage', 'operations:view']), id, null);
        expect(Object.fromEntries((d?.rows ?? []).map((r) => [r.userId, r.net]))[10]).toEqual({ state: 'on', label: 'Nightfall' });
    });

    it('an operation\'s net is named only with operations:view and Operations switched on (pin-ops )', async () => {
        const id = await thread();
        const noView = await getEamDelivery(ORG, holder(['admin:broadcast:eam', 'radio:manage']), id, null);
        expect(Object.fromEntries((noView?.rows ?? []).map((r) => [r.userId, r.net]))[10]).toEqual({ state: 'on', label: 'An operation net' });
        expect(JSON.stringify(noView)).not.toContain('Nightfall');
        (h.db.tables.organizations as Record<string, unknown>[]).forEach((o) => { o.features = { operations: { enabled: false } }; });
        cache.clear();
        _resetEamNetCache();
        const off = await getEamDelivery(ORG, holder(['admin:broadcast:eam', 'radio:manage', 'operations:view']), id, null);
        expect(Object.fromEntries((off?.rows ?? []).map((r) => [r.userId, r.net]))[10]).toEqual({ state: 'on', label: 'An operation net' });
        expect(JSON.stringify(off)).not.toContain('Nightfall');
    });

    it('roster only: a PIN operation\'s net is named only to a viewer who opens it in full, never to a cleared outsider', async () => {
        // Nightfall is PIN, open otherwise; viewer 1 is not its owner (99), holds no operations:manage, and is on no roster.
        Object.assign(h.db.tables.operations[0] as Record<string, unknown>, { is_special: true, status: 'Active' });
        (h.db.tables as Record<string, unknown[]>).operation_participants = [{ operation_id: OP, user_id: 10 }];
        (h.db.tables as Record<string, unknown[]>).operation_grants = [];
        const id = await thread();
        const outsider = await getEamDelivery(ORG, holder(['admin:broadcast:eam', 'comms:manage', 'operations:view']), id, null);
        const seen = Object.fromEntries((outsider?.rows ?? []).map((r) => [r.userId, r.net]));
        expect(seen[10]).toEqual({ state: 'on', label: 'An operation net' });
        expect(JSON.stringify(outsider)).not.toContain('Nightfall');
        // On its roster: named.
        (h.db.tables as Record<string, unknown[]>).operation_participants.push({ operation_id: OP, user_id: 1 });
        _resetEamNetCache();
        const onRoster = await getEamDelivery(ORG, holder(['admin:broadcast:eam', 'comms:manage', 'operations:view']), id, null);
        expect(Object.fromEntries((onRoster?.rows ?? []).map((r) => [r.userId, r.net]))[10]).toEqual({ state: 'on', label: 'Nightfall' });
    });

    it('The gate is comms:manage — a comms:manage-only holder reads the column, as a radio:manage holder (its alias) does', async () => {
        const id = await thread();
        const d = await getEamDelivery(ORG, holder(['admin:broadcast:eam', 'comms:manage']), id, null);
        expect(d?.netsReadable).toBe(true);
        expect(Object.fromEntries((d?.rows ?? []).map((r) => [r.userId, r.net]))[5]).toEqual({ state: 'on', label: 'Dispatch' });
    });

    it('without radio:manage there is no net column at all', async () => {
        const id = await thread();
        const d = await getEamDelivery(ORG, holder(), id, null);
        for (const row of d?.rows ?? []) expect(row).not.toHaveProperty('net');
        expect(d?.netsReadable).toBe(false);
    });

    it('past the live window there is no net column, even for radio:manage', async () => {
        const id = await thread();
        vi.setSystemTime(T0 + EAM_LIVE_MS + 1000);
        const d = await getEamDelivery(ORG, holder(['admin:broadcast:eam', 'radio:manage']), id, null);
        for (const row of d?.rows ?? []) expect(row).not.toHaveProperty('net');
    });

    it('LiveKit down reads unknown for everyone — never "off"', async () => {
        h.x.rooms = new Error('connect ECONNREFUSED');
        const id = await thread();
        const d = await getEamDelivery(ORG, holder(['admin:broadcast:eam', 'radio:manage']), id, null);
        expect(new Set((d?.rows ?? []).map((r) => JSON.stringify(r.net)))).toEqual(new Set([JSON.stringify({ state: 'unknown' })]));
        expect(d?.netsReadable).toBe(false);
    });

    it('a room whose people could not be read leaves its absentees unknown, not off', async () => {
        h.x.participants['radio-unit-3'] = new Error('timeout');
        const id = await thread();
        const d = await getEamDelivery(ORG, holder(['admin:broadcast:eam', 'radio:manage']), id, null);
        const net = Object.fromEntries((d?.rows ?? []).map((r) => [r.userId, r.net]));
        expect(net[6]).toEqual({ state: 'unknown' });
        expect(net[4]).toEqual({ state: 'unknown' });
        expect(net[5]).toEqual({ state: 'on', label: 'Dispatch' });
    });

    it('nothing about a net is stored', async () => {
        const id = await thread();
        await getEamDelivery(ORG, holder(['admin:broadcast:eam', 'radio:manage']), id, null);
        expect(h.db.writes().filter((c) => c.verb !== 'insert' || c.table !== 'eam_messages').filter((c) => c.table === 'eam_recipients' && c.verb === 'update')).toEqual([]);
        for (const r of recipientsOf(h.db, id)) expect(Object.keys(r).sort()).toEqual(['acked_rev', 'app', 'eam_id', 'organization_id', 'push', 'state_rank', 'user_id']);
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
        await query({ method: 'GET', query: { target: 'state', subset: 'eam_delivery', ...q }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
        return res as unknown as { statusCode: number; body: Record<string, unknown> };
    }

    it('sits on admin:broadcast:eam and is Client-refused', () => {
        expect(SUBSET_REQUIRED_PERMISSION.eam_delivery).toBe('admin:broadcast:eam');
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('eam_delivery');
    });

    it('a holder reads it; a member without the permission and a Client do not', async () => {
        const id = await thread();
        expect((await get({ id })).statusCode).toBe(200);
        h.user = { ...holder(['user:receive:eam']), id: 2, roleId: 12 };
        expect((await get({ id })).statusCode).toBe(403);
        h.user = { ...holder(['admin:broadcast:eam']), id: 7, roleId: 11 };
        expect((await get({ id })).statusCode).toBe(403);
    });

    it('400 for a malformed id or cursor before any read; the one 404 for a missing thread', async () => {
        await thread();
        const before = h.db.reads('eam_recipients').length;
        expect((await get({ id: 'nope' })).statusCode).toBe(400);
        expect((await get({ id: 'e0000000-0000-4000-8000-0000000000ff', after: '3:5' })).statusCode).toBe(400);
        expect((await get({ id: 'e0000000-0000-4000-8000-0000000000ff', after: '0:5,user_id.gt.0' })).statusCode).toBe(400);
        expect(h.db.reads('eam_recipients').length).toBe(before);
        const missing = await get({ id: 'e0000000-0000-4000-8000-0000000000ff' });
        expect(missing.statusCode).toBe(404);
        expect(missing.body.message).toBe('That message is no longer available.');
    });
});
