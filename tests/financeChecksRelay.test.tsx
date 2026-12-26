import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { _resetRealtimeHealth } from '../lib/realtimeHealth';

// =============================================================================
// The client half of `finances:checks_update`. The real DataCoreProvider against a fake realtime client (the harness of
// tests/fleetRealtimeRelay.test.tsx), its real staff handler fired: relayed as FINANCE_CHECKS_RELAY_EVENT with NO detail
// (the id is never passed on; the Treasury re-reads finance_checks), only while Finances is on and only to a finance:view
// holder; it refetches no bundle.
// =============================================================================

interface FakeChannel {
    name: string;
    handlers: Map<string, (payload: unknown) => void>;
    on(kind: string, filter: { event?: string }, cb: (payload: unknown) => void): FakeChannel;
    subscribe(cb?: (status: string) => void): FakeChannel;
}

const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));

vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), rt));
vi.mock('../services/apiService', () => ({
    default: { rpc: async () => ({ data: null }), getStateSubset: async () => ({}), getInitialState: async () => ({}) },
}));

const { DataCoreProvider, useDataCore, STAFF_JOIN_PERMS, FINANCE_CHECKS_RELAY_EVENT } = await import('../contexts/DataCoreContext');

let core: ReturnType<typeof useDataCore>;
const Probe: React.FC = () => {
    const value = useDataCore();
    React.useEffect(() => { core = value; }, [value]);
    return null;
};

const heard: unknown[] = [];
const listen = (e: Event) => { heard.push((e as CustomEvent).detail); };
const fetched: string[] = [];

const handlerOf = (event: string) => {
    const ch = (rt.channels as FakeChannel[]).filter((c) => c.handlers.has(event)).at(-1);
    const h = ch?.handlers.get(event);
    expect(h, `no ${event} handler`).toBeTypeOf('function');
    return h!;
};
const fire = async (payload: unknown) => { await act(async () => { await handlerOf('finances:checks_update')({ payload }); }); };
const cool = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(11_000); }); };

async function boot(perms: string[], financesEnabled: boolean) {
    render(<DataCoreProvider><Probe /></DataCoreProvider>);
    await act(async () => {
        core.registerFetchDataSubset(async (subset: string) => { fetched.push(subset); });
        core.registerViewPermissions([...STAFF_JOIN_PERMS.filter((p) => p !== 'finance:view'), ...perms], false, 1);
        core.registerFeatureFlags({ warehouseEnabled: false, governmentsEnabled: false, financesEnabled, quartermasterEnabled: false });
        await core.notifyDbConnected('org-1');
    });
}

beforeEach(() => {
    rt.channels = [];
    heard.length = 0;
    fetched.length = 0;
    _resetRealtimeHealth();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    window.addEventListener(FINANCE_CHECKS_RELAY_EVENT, listen);
});
afterEach(() => {
    window.removeEventListener(FINANCE_CHECKS_RELAY_EVENT, listen);
    vi.useRealTimers();
    cleanup();
});

describe('finances:checks_update reaches the Treasury as a bare relay', () => {
    it('relayed with no detail to a finance:view holder while Finances is on; no bundle is refetched', async () => {
        await boot(['finance:view'], true);
        await fire({ statementId: '11111111-1111-4111-8111-111111111111', amount: 55_000 });
        await cool();
        expect(heard).toEqual([null]);
        expect(fetched).toEqual([]);
    });

    it('nothing without finance:view', async () => {
        await boot([], true);
        await fire({ accountId: 4 });
        await cool();
        expect(heard).toEqual([]);
    });

    it('nothing while Finances is off', async () => {
        await boot(['finance:view'], false);
        await fire({ accountId: 4 });
        await cool();
        expect(heard).toEqual([]);
    });
});
