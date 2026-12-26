import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor, cleanup } from '@testing-library/react';
import type { PlatformStatusAnswer } from '../lib/maintenanceWindow';

// =============================================================================
// SessionContext decides the outage page. The boot's DATABASE_UNAVAILABLE is `down` (no longer the login card's text); a
// boot with no answer (the network, a proxy's 5xx) is `unreachable`; a refusal (4xx) is neither. In an open tab, a server
// failure asks /api/status, and only its `down` counts.
// =============================================================================

const { api, peers, h } = vi.hoisted(() => ({
    api: {
        getInitialState: vi.fn(),
        beginOAuth: vi.fn(),
        rpc: vi.fn(),
        onPlatformSignal: vi.fn(),
    },
    peers: {
        setStateFromData: vi.fn(), fetchUserDetail: vi.fn(),
        setIsTogglingDuty: vi.fn(), addToast: vi.fn(), playSound: vi.fn(), setOperationAlert: vi.fn(),
        simpleAction: vi.fn(), registerViewPermissions: vi.fn(), refreshDuty: vi.fn(),
        registerRefreshUser: vi.fn(() => () => {}),
        allUsers: [] as never[], discordConfig: { clientId: 'client-id' }, brandingConfig: {},
    },
    h: { listener: null as null | ((s: unknown) => void), status: null as PlatformStatusAnswer | null },
}));
vi.mock('../services/apiService', () => ({ default: api }));
vi.mock('../services/platformStatus', () => ({ STATUS_POLL_MS: 30_000, fetchPlatformStatus: async () => h.status }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        setStateFromData: peers.setStateFromData, discordConfig: peers.discordConfig, brandingConfig: peers.brandingConfig,
        allUsers: peers.allUsers, fetchUserDetail: peers.fetchUserDetail,
    }),
}));
vi.mock('../contexts/UIContext', () => ({
    useUI: () => ({ setIsTogglingDuty: peers.setIsTogglingDuty, addToast: peers.addToast, playSound: peers.playSound, setOperationAlert: peers.setOperationAlert }),
}));
vi.mock('../contexts/DataCoreContext', () => ({
    useDataCore: () => ({ simpleAction: peers.simpleAction, registerViewPermissions: peers.registerViewPermissions, registerSessionCheck: () => {} }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ refreshDuty: peers.refreshDuty }) }));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ registerRefreshUser: peers.registerRefreshUser }) }));

const { SessionProvider, useSession } = await import('../contexts/SessionContext');

const probe: { latest: ReturnType<typeof useSession> | null } = { latest: null };
function Probe() {
    const s = useSession();
    useEffect(() => { probe.latest = s; });
    return <span data-testid="init">{String(s.isInitialized)}</span>;
}

async function mount() {
    render(<SessionProvider><Probe /></SessionProvider>);
    await waitFor(() => expect(screen.getByTestId('init').textContent).toBe('true'));
    await act(async () => { await Promise.resolve(); });
}
const outage = () => probe.latest?.platformOutage;

beforeEach(() => {
    probe.latest = null;
    h.listener = null;
    h.status = null;
    api.getInitialState.mockReset().mockResolvedValue({});
    api.beginOAuth.mockReset().mockReturnValue(new Promise(() => {}));
    api.rpc.mockReset().mockResolvedValue({});
    api.onPlatformSignal.mockReset().mockImplementation((fn: (s: unknown) => void) => { h.listener = fn; return () => { h.listener = null; }; });
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

describe('the boot', () => {
    it('DATABASE_UNAVAILABLE: the outage page (down), not the login card\'s words', async () => {
        api.getInitialState.mockResolvedValue({ config: {}, error: 'DATABASE_UNAVAILABLE' });
        await mount();
        expect(outage()).toBe('down');
        expect(probe.latest?.authError).toBeNull();
    });

    it('no answer at all (the network, a proxy\'s 5xx): unreachable', async () => {
        for (const failure of [new TypeError('Failed to fetch'), Object.assign(new Error('Failed to fetch initial state'), { status: 502 })]) {
            api.getInitialState.mockRejectedValue(failure);
            await mount();
            expect(outage(), String(failure)).toBe('unreachable');
            cleanup();
        }
    });

    it('a refusal (401, 403) or an ordinary boot: no outage', async () => {
        api.getInitialState.mockRejectedValue(Object.assign(new Error('Failed to fetch initial state'), { status: 403 }));
        await mount();
        expect(outage()).toBeNull();
        cleanup();
        api.getInitialState.mockResolvedValue({ config: {} });
        await mount();
        expect(outage()).toBeNull();
    });
});

describe('an open tab', () => {
    it('a server failure asks /api/status: down draws the outage page', async () => {
        await mount();
        h.status = { state: 'down', window: null, outage: { ref: 'INC-20261117-0341', since: '2026-11-17T03:41:00.000Z', checkedAt: null, words: 'x' } };
        await act(async () => { h.listener?.({ kind: 'server_error' }); await Promise.resolve(); });
        expect(outage()).toBe('down');
    });

    it('a server failure while the status says up (a bug, not an outage): nothing changes', async () => {
        await mount();
        h.status = { state: 'up', window: null, outage: null };
        await act(async () => { h.listener?.({ kind: 'server_error' }); await Promise.resolve(); });
        expect(outage()).toBeNull();
    });

    it('a later refresh (after a save) meets a blip or a deploy\'s 502 while the status says up: the tab stays', async () => {
        api.getInitialState.mockResolvedValue({ config: {}, currentUser: { id: 7, name: 'mira' } });
        await mount();
        h.status = { state: 'up', window: null, outage: null };
        for (const failure of [new TypeError('Failed to fetch'), Object.assign(new Error('Failed to fetch initial state'), { status: 502 })]) {
            api.getInitialState.mockRejectedValueOnce(failure);
            await act(async () => { await probe.latest?.refreshUser(); await Promise.resolve(); });
            expect(outage(), String(failure)).toBeNull();
        }
    });

    // Sweep (recorded item): a later refresh answered DATABASE_UNAVAILABLE took the tab over without asking /api/status, and
    // wrote the error answer's empty state over what the tab held. Mutant: drop the open-tab branch and both go red.
    it('a later refresh answered DATABASE_UNAVAILABLE asks /api/status: up keeps the tab and what it holds, down draws the page', async () => {
        api.getInitialState.mockResolvedValue({ config: {}, currentUser: { id: 7, name: 'mira' } });
        await mount();
        h.status = { state: 'up', window: null, outage: null };
        api.getInitialState.mockResolvedValueOnce({ config: {}, error: 'DATABASE_UNAVAILABLE' });
        await act(async () => { await probe.latest?.refreshUser(); await Promise.resolve(); });
        expect(outage()).toBeNull();
        expect(probe.latest?.currentUser).toMatchObject({ id: 7 });
        h.status = { state: 'down', window: null, outage: null };
        api.getInitialState.mockResolvedValueOnce({ config: {}, error: 'DATABASE_UNAVAILABLE' });
        await act(async () => { await probe.latest?.refreshUser(); await Promise.resolve(); });
        await waitFor(() => expect(outage()).toBe('down'));
    });

    it('a later refresh that fails while the status says down: the outage page (down), never unreachable', async () => {
        api.getInitialState.mockResolvedValue({ config: {}, currentUser: { id: 7, name: 'mira' } });
        await mount();
        h.status = { state: 'down', window: null, outage: { ref: 'INC-20261117-0341', since: '2026-11-17T03:41:00.000Z', checkedAt: null, words: 'x' } };
        api.getInitialState.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        await act(async () => { await probe.latest?.refreshUser(); await Promise.resolve(); });
        expect(outage()).toBe('down');
    });
});
