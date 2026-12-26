// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// The EAM page names an operation's net by the rule for an operation named beside another record; a DRAFT only to its staff and
// its roster, a PIN operation only to a viewer who opens it in full, as before. A numeric identity past users.id's range never
// reaches eam_reach_counts' p_on_net.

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

const { sendEam, getEamDelivery, eamStatusFacts, _resetEamNetCache } = await import('../lib/db/eam');
const { freshHarness, seedOrg, rid } = await import('./fixtures/eamHarness');
const { ORG } = await import('./fixtures/eamDb');
const { cache } = await import('../lib/cache');

const T0 = Date.parse('2026-10-02T20:14:00.000Z');
const OP = 'c0000000-0000-4000-8000-000000000001';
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

const VIEWER = ['admin:broadcast:eam', 'radio:manage', 'operations:view'];
const netOf10 = async (id: string, viewer = holder(VIEWER)) =>
    Object.fromEntries(((await getEamDelivery(ORG, viewer, id, null))?.rows ?? []).map((r) => [r.userId, r.net]))[10];

beforeEach(() => {
    h.x.carrier = LIVEKIT;
    h.db.tables.operations = [{ id: OP, organization_id: ORG, name: 'Nightfall', owner_id: 99, clearance_level: 0, is_special: false, status: 'Planning' }];
    h.db.tables.operation_limiting_markers = [];
    (h.db.tables as Record<string, unknown[]>).operation_participants = [{ operation_id: OP, user_id: 10 }];
    (h.db.tables as Record<string, unknown[]>).operation_grants = [];
    h.x.rooms = [{ name: `op-radio-${OP}`, numParticipants: 1 }];
    h.x.participants = { [`op-radio-${OP}`]: [{ identity: '10' }] };
});

describe('A draft operation\'s net on the EAM page', () => {
    it('a viewer off the draft\'s roster, cleared, with operations:view: "An operation net", never its name', async () => {
        const id = await thread();
        const d = await getEamDelivery(ORG, holder(VIEWER), id, null);
        expect(Object.fromEntries((d?.rows ?? []).map((r) => [r.userId, r.net]))[10]).toEqual({ state: 'on', label: 'An operation net' });
        expect(JSON.stringify(d)).not.toContain('Nightfall');
    });

    it('its owner, or a member on its roster: its name', async () => {
        const id = await thread();
        (h.db.tables.operations[0] as Record<string, unknown>).owner_id = 1;
        expect(await netOf10(id)).toEqual({ state: 'on', label: 'Nightfall' });
        (h.db.tables.operations[0] as Record<string, unknown>).owner_id = 99;
        (h.db.tables as Record<string, unknown[]>).operation_participants.push({ operation_id: OP, user_id: 1 });
        _resetEamNetCache();
        expect(await netOf10(id)).toEqual({ state: 'on', label: 'Nightfall' });
    });

    it('a Scheduled operation: named as today', async () => {
        (h.db.tables.operations[0] as Record<string, unknown>).status = 'Scheduled';
        const id = await thread();
        expect(await netOf10(id)).toEqual({ state: 'on', label: 'Nightfall' });
    });

    it('a PIN operation closed to the viewer: as today, "An operation net"', async () => {
        Object.assign(h.db.tables.operations[0] as Record<string, unknown>, { status: 'Active', is_special: true });
        const id = await thread();
        expect(await netOf10(id)).toEqual({ state: 'on', label: 'An operation net' });
    });
});

describe('The EAM nets read sends only in-range ids', () => {
    it('a room holding a member and identities past users.id\'s range: p_on_net names the member alone', async () => {
        h.x.rooms = [{ name: 'radio-dispatch', numParticipants: 3 }];
        h.x.participants = { 'radio-dispatch': [{ identity: '5' }, { identity: '3000000000' }, { identity: '9999999999' }] };
        await eamStatusFacts(ORG);
        const reach = h.db.rpcCalls.filter((c) => c.fn === 'eam_reach_counts');
        expect(reach.length).toBeGreaterThan(0);
        for (const call of reach) expect(call.args.p_on_net).toEqual([5]);
    });
});
