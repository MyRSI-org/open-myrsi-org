// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// The operator's worker switch (`platform_settings.discord_gateway_enabled`) never fails open. getPlatformSettings never throws; on a
// failed or slow read it serves the defaults, which carry no gateway key, and an absent key reads as on. The supervisor reads the settings
// through readGatewaySettings (lib/discordGateway/supervisor.ts), which says whether the read was fresh, so a switch the operator turned
// off stays off through a degraded read: no socket, no /gateway/bot read, no identify carrying an org's token. The real platform reader
// over a stubbed platform_settings table and the real supervisor and socket on the fake gateway.
// =============================================================================

const h = vi.hoisted(() => {
    let selectImpl: () => Promise<{ data: unknown; error: unknown }> = async () => ({ data: [], error: null });
    const cacheStore = new Map<string, unknown>();
    return {
        cacheStore,
        supabase: { from: (_t: string) => ({ select: () => selectImpl(), upsert: async () => ({ error: null }) }) },
        setSelect: (fn: typeof selectImpl) => { selectImpl = fn; },
    };
});
vi.mock('../lib/db/common.js', () => ({ supabase: h.supabase }));
vi.mock('../lib/audit.js', () => ({ securityAudit: vi.fn() }));
vi.mock('../lib/cache.js', () => ({
    cache: { get: (k: string) => h.cacheStore.get(k), set: (k: string, v: unknown) => { h.cacheStore.set(k, v); }, invalidate: (k: string) => { h.cacheStore.delete(k); } },
    TTL: { PLATFORM_SETTINGS: 60 },
}));

// Loaded here, with the file, rather than inside the first test's time (readGatewaySettings imports it on use).
import '../lib/db/platform';
import { createGatewaySupervisor, gatewaySwitchOn, readGatewaySettings, type SupervisorDeps } from '../lib/discordGateway/supervisor';
import { FakeGateway } from './helpers/fakeGateway';

const ORG = '11111111-1111-4111-8111-111111111111';
const read = (rows: Array<{ key: string; value: unknown }>) => async () => ({ data: rows, error: null });
const OFF = read([{ key: 'discord_gateway_enabled', value: false }]);
const ON = read([{ key: 'discord_gateway_enabled', value: true }]);
const FAILS = async () => ({ data: null, error: { code: 'XX000', message: 'db down' } });

beforeEach(() => { h.cacheStore.clear(); h.setSelect(OFF); });
afterEach(() => { vi.useRealTimers(); });

describe('the switch is read fresh, or not at all', () => {
    it('readGatewaySettings: a fresh read says so; a failed one is not fresh, and its blob has no switch (it would read as on)', async () => {
        const fresh = await readGatewaySettings();
        expect(fresh.fresh).toBe(true);
        expect(gatewaySwitchOn(fresh.settings)).toBe(false);
        h.cacheStore.clear();
        h.setSelect(FAILS);
        const degraded = await readGatewaySettings();
        expect(degraded.fresh).toBe(false);
        expect(gatewaySwitchOn(degraded.settings)).toBe(true);
    });

    it('switched off, then a failed read: nothing opens and nothing identifies; a fresh on opens it', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-11-17T10:00:00Z'));
        const gw = new FakeGateway();
        const deps: SupervisorDeps = {
            holdLease: async () => true,
            releaseLease: async () => undefined,
            readSettings: () => readGatewaySettings(),
            listLinks: async () => [{ organizationId: ORG, applicationId: '100000000000000001', guildId: '200000000000000002', state: 'live', lastHeartbeatAt: null, toldLostAt: null, updatedAt: new Date(Date.now() - 600_000).toISOString() }],
            stampHeartbeats: async () => undefined,
            writeState: async () => undefined,
            enterFault: async () => false,
            markStale: async () => undefined,
            markUnseen: async () => undefined,
            claimLinkLost: async () => false,
            notifyLinkLost: async () => undefined,
            readToken: async () => 'tok',
            readApplication: async () => ({ ok: false, status: null }),
            interactionsAddress: () => null,
            hooksFor: () => undefined,
            openSocket: gw.openSocket,
            fetch: gw.fetch,
            now: () => Date.now(),
            random: () => 0.5,
        };
        const s = createGatewaySupervisor(deps);
        await s.tick();
        await vi.advanceTimersByTimeAsync(3_000);
        expect(gw.sockets).toHaveLength(0);
        for (let i = 0; i < 3; i++) {
            h.cacheStore.clear();
            h.setSelect(FAILS);
            await vi.advanceTimersByTimeAsync(57_000);
            await s.tick();
            await vi.advanceTimersByTimeAsync(3_000);
        }
        const identifies = gw.sockets.flatMap((x) => x.frames).filter((f) => f.op === 2).length;
        expect({ sockets: gw.sockets.length, fetches: gw.fetches.length, identifies }).toEqual({ sockets: 0, fetches: 0, identifies: 0 });
        h.cacheStore.clear();
        h.setSelect(ON);
        await vi.advanceTimersByTimeAsync(57_000);
        await s.tick();
        await vi.advanceTimersByTimeAsync(3_000);
        expect(s.snapshot().sockets.map((x) => x.status.phase)).toEqual(['live']);
        await s.shutdown();
    });
});
