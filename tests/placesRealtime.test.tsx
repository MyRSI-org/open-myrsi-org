import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import React from 'react';
import { _resetRealtimeHealth } from '../lib/realtimeHealth';

// =============================================================================
// The client half of `places_update`
// =============================================================================
// Places are org-level: Quartermaster and Warehouse share one list, and either module
// can be switched off while the other runs. So the handler.
//   - rides the STAFF channel (it is declared in STAFF_CHANNEL_EVENTS, never BASE);
//   - checks NO module flag — a Warehouse-only org still hears place changes;
//   - refetches the `places` subset only for a viewer who holds org:places:view (the read
//     gate's permission, ladder-aware), never on the payload's say-so.
// Asserted by rendering DataCoreProvider against a fake realtime client and firing the
// handler, as tests/realtimeAmplification.test.tsx does.

interface FakeChannel {
    name: string;
    handlers: Map<string, (payload: unknown) => void>;
    on(kind: string, filter: { event?: string }, cb: (payload: unknown) => void): FakeChannel;
    subscribe(cb?: (status: string) => void): FakeChannel;
}

const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));

vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), rt));

vi.mock('../services/apiService', () => ({
    default: {
        rpc: async () => ({ data: null }),
        getStateSubset: async () => ({}),
        getInitialState: async () => ({}),
    },
}));

const { DataCoreProvider, useDataCore, STAFF_CHANNEL_EVENTS, BASE_CHANNEL_EVENTS } = await import('../contexts/DataCoreContext');

const ORG = 'org-1';
let core: ReturnType<typeof useDataCore>;
let fetched: string[];

const Probe: React.FC = () => {
    const value = useDataCore();
    React.useEffect(() => { core = value; }, [value]);
    return null;
};

const staffChannel = () => (rt.channels as FakeChannel[]).filter(c => c.name === 'live').at(-1);

/** Boot as a NON-privileged viewer holding exactly `perms`, every optional module OFF. */
async function boot(perms: string[]) {
    render(<DataCoreProvider><Probe /></DataCoreProvider>);
    await act(async () => {
        core.registerFetchDataSubset(async (subset: string) => { fetched.push(subset); });
        core.registerViewPermissions(perms, false, 1);
        core.registerFeatureFlags({
            warehouseEnabled: false, governmentsEnabled: false, financesEnabled: false, quartermasterEnabled: false,
        });
        await core.notifyDbConnected(ORG);
    });
}

async function firePlacesUpdate() {
    const ch = staffChannel();
    expect(ch, 'the viewer must be on the staff channel for this test to mean anything').toBeDefined();
    const handler = ch?.handlers.get('places_update');
    expect(handler, 'no places_update handler on the staff channel').toBeTypeOf('function');
    await act(async () => { handler?.({ payload: { placeId: 3 } }); });
}

beforeEach(() => {
    rt.channels = [];
    fetched = [];
    _resetRealtimeHealth();
});
afterEach(() => { cleanup(); });

describe('places_update — the client half', () => {
    it('is declared on the STAFF channel list and not the base one', () => {
        expect(STAFF_CHANNEL_EVENTS).toContain('places_update');
        expect(BASE_CHANNEL_EVENTS).not.toContain('places_update');
    });

    it('refetches the places subset with EVERY module off (no module flag gates it)', async () => {
        await boot(['warehouse:view', 'org:places:view']);
        await firePlacesUpdate();
        expect(fetched).toEqual(['places']);
    });

    it('does nothing for a staff viewer who cannot read places', async () => {
        // hr:view puts the viewer on the staff channel; it grants no place read.
        await boot(['hr:view']);
        await firePlacesUpdate();
        expect(fetched).toEqual([]);
    });

    it('reaches a warehouse:view holder through the permission ladder (org:places:view is implied)', async () => {
        await boot(['warehouse:view']);
        await firePlacesUpdate();
        expect(fetched).toEqual(['places']);
    });

    it('reaches a qm:view holder in a Quartermaster-off org', async () => {
        await boot(['qm:view']);
        await firePlacesUpdate();
        expect(fetched).toEqual(['places']);
    });
});
