import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { _resetRealtimeHealth } from '../lib/realtimeHealth';

// =============================================================================
// The Fleet relay rebuilt from both ids
// =============================================================================
// The real DataCoreProvider against a fake realtime client (the harness of tests/allianceRealtimeRelay.test.tsx), its
// real staff `fleet_update` handler fired. `{ userShipId }` still patches the hull and relays it; `{ diagramId }` relays
// the diagram's id ALONE (well-formed, lower-cased; nothing else of the payload) to the Fleet pages, which read their own
// subsets, and never refetches the legacy fleet bundle; a malformed id is dropped and the signal is treated as before.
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

const { DataCoreProvider, useDataCore, STAFF_JOIN_PERMS } = await import('../contexts/DataCoreContext');

const FLEET_EVENT = 'app:realtime:fleet-update';
const DIAGRAM = 'D0000000-0000-4000-8000-0000000000A1';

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
async function fire(payload: unknown) {
    await act(async () => { await handlerOf('fleet_update')({ payload }); });
}
const cool = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(11_000); }); };

async function boot() {
    render(<DataCoreProvider><Probe /></DataCoreProvider>);
    await act(async () => {
        core.registerFetchDataSubset(async (subset: string) => { fetched.push(subset); });
        core.registerViewPermissions([...STAFF_JOIN_PERMS, 'fleet:view'], true, 1);
        core.registerFeatureFlags({ warehouseEnabled: false, governmentsEnabled: false, financesEnabled: false, quartermasterEnabled: false });
        await core.notifyDbConnected('org-1');
    });
}

beforeEach(() => {
    rt.channels = [];
    heard.length = 0;
    fetched.length = 0;
    _resetRealtimeHealth();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    window.addEventListener(FLEET_EVENT, listen);
});
afterEach(() => {
    window.removeEventListener(FLEET_EVENT, listen);
    vi.useRealTimers();
    cleanup();
});

describe('the fleet relay carries the diagram id and nothing else of the payload', () => {
    it('{ diagramId }: relayed alone, lower-cased; the legacy fleet bundle is not refetched', async () => {
        await boot();
        await fire({ diagramId: DIAGRAM, name: 'Lift', operationId: '33333333-3333-4333-8333-333333333333', organizationId: 'org-2' });
        await cool();
        expect(heard[0]).toEqual({ diagramId: DIAGRAM.toLowerCase() });
        expect(fetched).not.toContain('fleet');
    });

    it('a malformed diagram id is dropped; with no other id the signal refetches the bundle as before', async () => {
        await boot();
        await fire({ diagramId: 'nope; drop table' });
        await cool();
        expect(heard[0]).toEqual({});
        expect(fetched).toContain('fleet');
    });

    it('{ userShipId } still relays the hull, untouched by the diagram branch', async () => {
        await boot();
        await fire({ userShipId: 8 });
        await cool();
        expect(heard[0]).toEqual({ userShipId: 8 });
    });
});
