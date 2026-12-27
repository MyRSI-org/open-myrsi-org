// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { renderHook, act, cleanup } from '@testing-library/react';

// =============================================================================
// Build drift — the version row becomes a reload prompt
// =============================================================================
// The server tells every tab which build it IS: `buildVersion` on the boot bundle's client
// config (target=initial-state) and on the `main` state
// subset — the read every member repeats on reconnect / settings_update / features_update, so a
// running tab learns of a newer server build with no polling and no realtime event of its own.
// ConfigContext keeps the last value it saw as `serverBuildVersion`; `isBuildDrift` decides.
//
// What is pinned here:
//   1. isBuildDrift's truth table — false on missing/empty/equal, true only on a real difference.
//   2. readServerBuildVersion — top-level or under `config`; null (never '') when absent.
//   3. Both query payloads carry the key, and a settings row cannot impersonate it.
//   4. ConfigContext: the slice setter takes the key from either shape and a payload WITHOUT
//      the key does not clear what an earlier one established.

const h = vi.hoisted(() => ({
    ctx: null as any,
    decoded: null as any,
    user: null as any,
    settings: {} as Record<string, unknown>,
}));

function sbBuilder() {
    const b: any = {};
    for (const m of ['from', 'select', 'eq', 'is', 'not', 'order', 'limit', 'gt', 'in', 'single', 'maybeSingle']) b[m] = () => b;
    b.then = (resolve: any) => resolve({ count: 1, data: { id: 4 }, error: null });
    return b;
}

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => h.decoded, tokenIssuedAt: () => new Date(0) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', async () => (await import('./helpers/settingsReadsMock')).withSettingsReads({
    isClientCaller: async (_o: any, u: any) => u?.role === 'Client',
    supabase: sbBuilder(),
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getLandingStats: async () => ({}),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    findActiveBan: async () => null,
    getBanNotice: async () => null,
    getAllSettings: async () => h.settings,
    getSystemRoles: async () => ({ admin: { id: 4 } }),
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    getActiveTenantNotices: async () => [],
    hasFeature: async () => true,
    isGovernmentEnabled: async () => true,
    getMainState: async () => ({ users: [{ id: 6, name: 'Member Six' }], dutyMode: 'availability', onDutyCount: 1 }),
    // `main` also lands the duty board; the shape is not under test here.
    getDutyBoard: async () => ({ mode: 'availability', onDutyCount: 1, shifts: [] }),
}));

import handler from '../api/query';
import { APP_VERSION, isBuildDrift, readServerBuildVersion, releaseLineOf, RELEASE_KEY } from '../lib/version';

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: string) => { res.headers[k] = v; return res; };
    return res;
}
function mockReq(query: any, token?: string) {
    return { method: 'GET', query, headers: token ? { cookie: `myrsi_session=${token}` } : {} } as any;
}

const TENANT = { type: 'TENANT', organizationId: 'org-1', ownerId: 'owner-auth-id', slug: 'lyra' };
const memberUser = { id: 6, organizationId: 'org-1', role: 'Member', permissions: ['user:toggle_duty'], auth_user_id: 'u6' };

beforeEach(() => {
    h.ctx = null; h.decoded = null; h.user = null; h.settings = {};
});
afterEach(cleanup);

describe('isBuildDrift', () => {
    it.each([
        [null, '16.0.0-dev', false],
        [undefined, '16.0.0-dev', false],
        ['', '16.0.0-dev', false],
        ['16.0.0-dev', '16.0.0-dev', false],
        ['16.0.1', '16.0.0-dev', true],
        ['16.0.0', '16.0.0-dev', true],
    ])('server=%j client=%j → %s', (server, client, expected) => {
        expect(isBuildDrift(server, client)).toBe(expected);
    });
});

// The release briefing keys on the release LINE, derived from APP_VERSION — a hotfix must not
// re-show day one, a member who first signs in after a hotfix must still see it, and a clone
// rehearsal on "-dev" keys the same rows as the release.
describe('releaseLineOf', () => {
    it.each([
        ['16.0.0-dev', '16.0'],
        ['16.0.0', '16.0'],
        ['16.0.1', '16.0'],
        ['16.10.3', '16.10'],
        ['16.0.2-rc.1', '16.0'],
    ])('%j → %j', (v, line) => {
        expect(releaseLineOf(v)).toBe(line);
    });

    it.each([['v16.0.0'], ['16.0'], [''], ['16'], ['16.0.0.0'], ['sixteen'], ['16.0.0-'], [' 16.0.0']])('%j is not a version → null', (v) => {
        expect(releaseLineOf(v)).toBeNull();
    });

    it('RELEASE_KEY is the release the briefing tells of, never one after THIS build', () => {
        const [key, line] = [RELEASE_KEY, releaseLineOf(APP_VERSION) ?? ''].map((v) => v.split('.').map(Number));
        expect(key[0]).toBe(line[0]);
        expect(key[1]).toBeLessThanOrEqual(line[1]);
        expect(RELEASE_KEY).toMatch(/^\d{1,3}\.\d{1,3}$/);
    });
});

describe('readServerBuildVersion', () => {
    it('reads the top-level key (the main subset)', () => {
        expect(readServerBuildVersion({ buildVersion: '16.0.1', users: [] })).toBe('16.0.1');
    });
    it('reads the key under config (the initial-state boot bundle)', () => {
        expect(readServerBuildVersion({ config: { buildVersion: '16.0.2' } })).toBe('16.0.2');
    });
    it('prefers the top-level key when both are present', () => {
        expect(readServerBuildVersion({ buildVersion: 'top', config: { buildVersion: 'nested' } })).toBe('top');
    });
    it.each([
        ['absent', { users: [] }],
        ['empty string', { buildVersion: '' }],
        ['non-string', { buildVersion: 16 }],
        ['config without it', { config: { other: 'x' } }],
        ['null payload', null],
        ['non-object payload', 'v16'],
    ])('returns null when the payload carries nothing usable: %s', (_label, payload) => {
        expect(readServerBuildVersion(payload)).toBeNull();
    });
});

describe('the query payloads carry the server build version', () => {
    it('target=initial-state carries it under config — readable by the boot slice setter', async () => {
        h.ctx = { type: 'LANDING' };
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.config.buildVersion).toBe(APP_VERSION);
        expect(readServerBuildVersion(res.body)).toBe(APP_VERSION);
    });

    it('the main subset carries it at the top level, and a settings row named buildVersion cannot impersonate it', async () => {
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        h.settings = { brandingConfig: { name: 'Lyra Org' }, buildVersion: 'spoofed-by-a-settings-row' };
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'main' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.buildVersion).toBe(APP_VERSION);
        expect(readServerBuildVersion(res.body)).toBe(APP_VERSION);
    });
});

describe('ConfigContext.serverBuildVersion', () => {
    // A DataCore stand-in that keeps the registered slice setters so the test can replay
    // payloads through the same applyStateData fan-out the real provider uses.
    const setters = new Map<string, (data: any) => void>();
    vi.doMock('../contexts/DataCoreContext', () => ({
        useDataCore: () => ({
            rpcAction: async () => ({}),
            registerSliceSetter: (key: string, setter: (data: any) => void) => {
                setters.set(key, setter);
                return () => { setters.delete(key); };
            },
        }),
    }));
    const apply = (data: any) => { for (const s of setters.values()) s(data); };

    it('starts null, takes the key from either payload shape, and is never cleared by a payload without it', async () => {
        const { ConfigProvider, useConfig } = await import('../contexts/ConfigContext');
        const wrapper = ({ children }: { children: React.ReactNode }) => React.createElement(ConfigProvider, null, children);
        const { result } = renderHook(() => useConfig().serverBuildVersion, { wrapper });

        expect(result.current).toBeNull();

        // Boot bundle: the key rides under config.
        act(() => apply({ config: { buildVersion: '16.0.0-dev' }, currentUser: null }));
        expect(result.current).toBe('16.0.0-dev');

        // A subset that does not carry it (hr, wiki, a detail fetch) leaves it alone.
        act(() => apply({ hr: { applications: [] } }));
        expect(result.current).toBe('16.0.0-dev');

        // The main refetch after a deploy: top-level key, newer build.
        act(() => apply({ users: [], buildVersion: '99.0.0' }));
        expect(result.current).toBe('99.0.0');
        expect(isBuildDrift(result.current, APP_VERSION)).toBe(true);
    });
});
