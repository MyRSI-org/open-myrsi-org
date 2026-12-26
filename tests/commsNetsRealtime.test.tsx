import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import React from 'react';
import { _resetRealtimeHealth } from '../lib/realtimeHealth';
import { joinsStaffChannel } from '../lib/liveWire';
import { HERD_SPREAD_MS } from '../lib/realtimeCooldown';

// =============================================================================
// The client half of the nets editor's realtime
// =============================================================================
//   - `comms_update { netKey }` rides the STAFF channel; its handler re-reads the radio:manage-
//     gated `comms_nets` subset (ladder-aware), never on the payload's say-so, and does nothing
//     for a staff viewer who cannot read the nets;
//   - `reference_update` (base channel: a standing LiveKit net's name / order / create / delete,
//     a unit's rename) re-reads `main` as before AND the nets for a radio:manage holder only;
//   - STAFF_JOIN_PERMS is not widened: a radio:manage-only viewer is on no staff channel (the
//     recorded gap) but still hears reference_update on the base channel.
// DataContext then drops a `comms_nets` refetch unless an editor is on screen
// (tests/commsNetsData.test.tsx). Asserted by rendering DataCoreProvider against a fake realtime
// client, as tests/placesRealtime.test.tsx does.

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
const baseChannel = () => (rt.channels as FakeChannel[]).filter(c => c.name === 'live').at(-1);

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

async function fire(channel: FakeChannel | undefined, event: string, payload: unknown) {
    expect(channel, `no channel to fire ${event} on`).toBeDefined();
    const handler = channel?.handlers.get(event);
    expect(handler, `no ${event} handler on ${channel?.name}`).toBeTypeOf('function');
    await act(async () => { handler?.({ payload }); });
}

beforeEach(() => {
    rt.channels = [];
    fetched = [];
    _resetRealtimeHealth();
});
afterEach(() => { cleanup(); });

describe('comms_update — the client half', () => {
    it('is declared on the STAFF channel list and not the base one', () => {
        expect(STAFF_CHANNEL_EVENTS).toContain('comms_update');
        expect(BASE_CHANNEL_EVENTS).not.toContain('comms_update');
    });

    it('re-reads the nets for a staff viewer who holds radio:manage', async () => {
        await boot(['hr:view', 'radio:manage']);
        await fire(staffChannel(), 'comms_update', { netKey: 'channel:dispatch' });
        expect(fetched).toEqual(['comms_nets']);
    });

    it('does nothing for a staff viewer who cannot read the nets', async () => {
        await boot(['hr:view']);
        await fire(staffChannel(), 'comms_update', { netKey: 'channel:dispatch' });
        expect(fetched).toEqual([]);
    });
});

describe('reference_update also refreshes the nets, for radio:manage only', () => {
    // `main` waits out the org-wide herd's spread (0 to HERD_SPREAD_MS); the nets read stays immediate.
    beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
    afterEach(() => { vi.useRealTimers(); });
    const outlastSpread = () => act(async () => { await vi.advanceTimersByTimeAsync(HERD_SPREAD_MS); });

    it('main and the nets for a radio:manage holder', async () => {
        await boot(['hr:view', 'radio:manage']);
        await fire(baseChannel(), 'reference_update', {});
        expect(fetched).toEqual(['comms_nets']);
        await outlastSpread();
        expect([...fetched].sort()).toEqual(['comms_nets', 'main']);
    });

    it('main alone for anyone else', async () => {
        await boot(['hr:view']);
        await fire(baseChannel(), 'reference_update', {});
        await outlastSpread();
        expect(fetched).toEqual(['main']);
    });

    it('a radio:manage-only viewer gets no staff signals (STAFF_JOIN_PERMS not widened) but still hears reference_update', async () => {
        await boot(['radio:manage']);
        // The staff verdict is the server's now (lib/liveWire.ts, applied by the live door): not widened to radio:manage.
        expect(joinsStaffChannel(['radio:manage'], { roleId: 2, clientRoleId: 9 })).toBe(false);
        await fire(baseChannel(), 'reference_update', {});
        await outlastSpread();
        expect([...fetched].sort()).toEqual(['comms_nets', 'main']);
    });
});
