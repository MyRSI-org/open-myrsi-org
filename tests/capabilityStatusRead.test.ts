// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// `capability_status`, the status page's read. Through api/query.ts's real gates: any member reads it with no permission, a
// Client is refused by the system Client ROLE ID before the reader runs, whatever the role holds. The reader itself
// (lib/db/capabilityStatus.ts) on stand-ins for the facts it reads: the unreachable count only to a sender, the part names only
// to admin:access (stripped on the server), one gathering per org per 30 s shared by every reader, and a part that cannot be read
// never NORMAL.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const ORG2 = '22222222-2222-4222-8222-222222222222';
const h = vi.hoisted(() => ({
    viewer: null as any,
    client: false,
    calls: { net: 0, eam: 0, sight: 0, nets: 0, notices: 0, probe: 0, starComms: 0 },
    starComms: { count: 0, error: null } as { count: number | null; error: { code: string } | null },
    starCommsOrgs: [] as string[],
    sightFails: false,
    seen: true,
    countArgs: [] as string[],
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: '11111111-1111-4111-8111-111111111111', ownerId: 'owner-auth', slug: 'org' }) }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: 5, exp: Date.now() + 1000 }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/maintenanceAdmin', async (importOriginal) => ({ ...(await importOriginal<object>()), passesMaintenance: async () => false }));
vi.mock('../lib/db', () => new Proxy({
    getPlatformSettings: async () => ({}),
    getUserById: async () => h.viewer,
    findActiveBan: async () => null,
    resolveActingUser: async (u: unknown) => u,
    isClientCaller: async () => h.client,
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => true,
} as Record<string, unknown>, {
    get(target, key) {
        if (typeof key !== 'string' || key === 'then') return undefined;
        if (key in target) return target[key];
        return async () => ({});
    },
    has: () => true,
}));

// The facts the reader gathers, each counted.
vi.mock('../lib/db/eam', () => ({
    eamNetStatus: async () => { h.calls.net++; return { state: 'live', complete: true }; },
    eamStatusFacts: async () => { h.calls.eam++; return { pushConfigured: true, route: 'not_set', audience: 'read', unreachable: 7 }; },
}));
vi.mock('../lib/db/commsDiscord', () => ({
    readDiscordSight: async () => {
        h.calls.sight++;
        if (h.sightFails) throw new Error('readDiscordSight: 57014');
        return { on: true, seen: h.seen, guildId: '300000000000000001', keepOpChannels: false, heartbeatAt: '2026-11-21T08:40:00.000Z' };
    },
}));
vi.mock('../lib/db/tenantNotices', () => ({
    getActiveTenantNotices: async (org: string, audience: string) => { h.calls.notices++; h.countArgs.push(`${org}:${audience}`); return []; },
}));
vi.mock('../lib/platformHealth', () => ({
    probeDatabase: async () => { h.calls.probe++; },
    platformHealth: () => ({ down: false, since: null, checkedAt: null }),
}));
vi.mock('../lib/db/common', () => {
    // The Discord count ends on .not(); the Star Comms count on .eq('carrier', 'starcomms'), scoped to the org before it.
    let org = '';
    const chain: any = {
        select: () => { org = ''; return chain; },
        eq: (col: string, val: string) => {
            if (col === 'organization_id') org = val;
            if (col === 'carrier' && val === 'starcomms') { h.calls.starComms++; h.starCommsOrgs.push(org); return Promise.resolve(h.starComms); }
            return chain;
        },
        not: () => { h.calls.nets++; return Promise.resolve({ count: 2, error: null }); },
    };
    return { supabase: { from: () => chain } };
});

const { default: query, assertSubsetReadable } = await import('../api/query');
const { readCapabilityStatus, _resetCapabilityStatusCache, pruneCapabilityStatusCache } = await import('../lib/db/capabilityStatus');

const CTX = { type: 'TENANT' as const, organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
async function viaState(params: Record<string, string>): Promise<{ status: number; body: any }> {
    const res: any = { status(c: number) { res.statusCode = c; return res; }, json(b: unknown) { res.body = b; return res; }, setHeader: () => res, statusCode: 0, body: undefined };
    await query({ method: 'GET', query: { target: 'state', ...params }, headers: { cookie: 'myrsi_session=tok', host: 'org.example.test' } } as never, res);
    return { status: res.statusCode, body: res.body };
}
const member = (permissions: string[]) => ({ id: 5, organizationId: ORG, roleId: 7, discordId: '300000000000000003', permissions, auth_user_id: null, tokensValidFrom: null });
const T0 = Date.parse('2026-11-21T09:00:00.000Z');
const gathered = () => h.calls.net;

beforeEach(() => {
    h.viewer = member([]);
    h.client = false;
    h.calls = { net: 0, eam: 0, sight: 0, nets: 0, notices: 0, probe: 0, starComms: 0 };
    h.starComms = { count: 0, error: null };
    h.starCommsOrgs = [];
    h.sightFails = false;
    h.seen = true;
    h.countArgs = [];
    _resetCapabilityStatusCache();
});

describe('capability_status through the gates', () => {
    it('a member holding nothing reads the five rows', async () => {
        expect(await assertSubsetReadable(CTX, h.viewer, 'capability_status')).toBeNull();
        const r = await viaState({ subset: 'capability_status', organizationId: ORG2 });
        expect(r.status).toBe(200);
        expect(r.body.rows.map((x: { key: string }) => x.key)).toEqual(['voice', 'presence', 'moves', 'eam', 'rest']);
        // The session's org, never a parameter.
        expect(h.countArgs).toEqual([`${ORG}:members`]);
    });

    it('a Client, by the role id, is refused before the reader runs, whatever the role holds', async () => {
        h.client = true;
        h.viewer = member(['admin:access', 'admin:broadcast:eam']);
        expect(await assertSubsetReadable(CTX, h.viewer, 'capability_status')).toEqual({ status: 403, body: { message: 'This area is not available to clients.' } });
        const r = await viaState({ subset: 'capability_status' });
        expect(r.status).toBe(403);
        expect(gathered()).toBe(0);
    });
});

describe('the reader projects per viewer on the server', () => {
    it('the unreachable count goes to a sender only', async () => {
        const plain = await readCapabilityStatus(ORG, member([]), T0);
        const eamRow = (s: typeof plain) => s.rows.find((r) => r.key === 'eam')!;
        expect(JSON.stringify(eamRow(plain))).not.toMatch(/eam_unreachable|"n":7/);
        const sender = await readCapabilityStatus(ORG, member(['admin:broadcast:eam']), T0);
        expect(eamRow(sender).lines).toContainEqual({ kind: 'eam_unreachable', n: 7 });
    });

    it('the part names go to admin:access only', async () => {
        const plain = await readCapabilityStatus(ORG, member(['admin:broadcast:eam']), T0);
        expect(JSON.stringify(plain)).not.toMatch(/LiveKit|parts/);
        const admin = await readCapabilityStatus(ORG, member(['admin:access']), T0);
        expect(admin.rows.find((r) => r.key === 'voice')!.parts).toEqual(['LiveKit']);
    });
});

describe('the 30 s bound', () => {
    it('one gathering per org per 30 s, shared by concurrent readers and every viewer', async () => {
        await Promise.all([
            readCapabilityStatus(ORG, member([]), T0),
            readCapabilityStatus(ORG, member(['admin:access']), T0 + 1),
            readCapabilityStatus(ORG, member(['admin:broadcast:eam']), T0 + 2),
        ]);
        await readCapabilityStatus(ORG, member([]), T0 + 29_999);
        expect(h.calls).toEqual({ net: 1, eam: 1, sight: 1, nets: 1, notices: 1, probe: 1, starComms: 1 });
        await readCapabilityStatus(ORG, member([]), T0 + 30_000);
        expect(gathered()).toBe(2);
    });

    it('each org gathers its own', async () => {
        await readCapabilityStatus(ORG, member([]), T0);
        await readCapabilityStatus(ORG2, member([]), T0);
        expect(gathered()).toBe(2);
    });

    it('the server\'s cleanup drops an answer once its 30 s are up, never sooner (sweep-eam-duty LOW)', async () => {
        await readCapabilityStatus(ORG, member([]), T0);
        await readCapabilityStatus(ORG2, member([]), T0 + 10_000);
        expect(pruneCapabilityStatusCache(T0 + 29_999)).toBe(0);
        expect(pruneCapabilityStatusCache(T0 + 30_000)).toBe(1);
        expect(pruneCapabilityStatusCache(T0 + 40_000)).toBe(1);
        expect(pruneCapabilityStatusCache(T0 + 40_000)).toBe(0);
    });
});

describe("the worker's health (bot B)", () => {
    it('unseen: seeing says when we lost sight of Discord, at the last heartbeat, and moving is ASK', async () => {
        h.seen = false;
        const s = await readCapabilityStatus(ORG, member([]), T0);
        const presence = s.rows.find((r) => r.key === 'presence')!;
        expect(presence.state).toBe('partly');
        expect(presence.lines).toContainEqual({ kind: 'presence_discord_lost', at: '2026-11-21T08:40:00.000Z' });
        expect(s.rows.find((r) => r.key === 'moves')!.state).toBe('ask');
    });

    it('seen: a Discord-carried net moves as ours do', async () => {
        const s = await readCapabilityStatus(ORG, member([]), T0);
        expect(s.rows.find((r) => r.key === 'moves')!.state).toBe('normal');
    });
});

describe('a part that cannot be read', () => {
    it('our read of the bot failing leaves seeing and moving off NORMAL, and the rest still answer', async () => {
        h.sightFails = true;
        const s = await readCapabilityStatus(ORG, member([]), T0);
        const by = Object.fromEntries(s.rows.map((r) => [r.key, r.state]));
        expect(by.presence).not.toBe('normal');
        expect(by.moves).toBe('ask');
        expect(by.voice).toBe('normal');
    });

    it("the org's own Star Comms nets are counted: the voice rows say MyRSI doesn't check them, and a failed count changes nothing beside live nets", async () => {
        h.starComms = { count: 2, error: null };
        const s = await readCapabilityStatus(ORG, member([]), T0);
        expect(h.starCommsOrgs).toEqual([ORG]);
        for (const key of ['voice', 'presence', 'moves']) {
            expect(s.rows.find((r) => r.key === key)!.lines.at(-1), key).toEqual({ kind: 'starcomms_also' });
        }
        _resetCapabilityStatusCache();
        h.starComms = { count: null, error: { code: '57014' } };
        const failed = await readCapabilityStatus(ORG, member([]), T0);
        expect(JSON.stringify(failed)).not.toMatch(/starcomms/);
        expect(failed.rows.find((r) => r.key === 'voice')!.state).toBe('normal');
    });

    it('no org is refused before anything is read', async () => {
        await expect(readCapabilityStatus('', member([]), T0)).rejects.toThrow(/organizationId is required/);
        expect(gathered()).toBe(0);
    });
});
