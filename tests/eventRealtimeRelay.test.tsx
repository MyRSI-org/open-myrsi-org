import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { _resetRealtimeHealth } from '../lib/realtimeHealth';

// =============================================================================
// v16 Events, the page's own signal: the real DataCoreProvider against a fake realtime client (tests/fleetRealtimeRelay's
// harness), its real staff `event_update` handler fired. The relay carries the signal's eventId ALONE (well-formed, lower-
// cased; nothing else of the payload), so an event's page re-reads only on its own; a malformed or missing id names none (every
// list and page hears it); the coalesced trailing call names none; a member without operations:view is relayed nothing.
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
const { EVENT_REFRESH } = await import('../hooks/useEvents');

const EVENT = 'E0000000-0000-4000-8000-0000000000A1';

let core: ReturnType<typeof useDataCore>;
const Probe: React.FC = () => {
    const value = useDataCore();
    React.useEffect(() => { core = value; }, [value]);
    return null;
};

const heard: unknown[] = [];
const listen = (e: Event) => { heard.push((e as CustomEvent).detail); };

const handlerOf = (event: string) => {
    const ch = (rt.channels as FakeChannel[]).filter((c) => c.handlers.has(event)).at(-1);
    const h = ch?.handlers.get(event);
    expect(h, `no ${event} handler`).toBeTypeOf('function');
    return h!;
};
async function fire(payload: unknown) {
    await act(async () => { await handlerOf('event_update')({ payload }); });
}
const cool = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(11_000); }); };

async function boot(perms: string[] = [...STAFF_JOIN_PERMS, 'operations:view'], privileged = true) {
    render(<DataCoreProvider><Probe /></DataCoreProvider>);
    await act(async () => {
        core.registerFetchDataSubset(async () => undefined);
        core.registerViewPermissions(perms, privileged, 1);
        core.registerFeatureFlags({ warehouseEnabled: false, governmentsEnabled: false, financesEnabled: false, quartermasterEnabled: false });
        await core.notifyDbConnected('org-1');
    });
}

beforeEach(() => {
    rt.channels = [];
    heard.length = 0;
    _resetRealtimeHealth();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    window.addEventListener(EVENT_REFRESH, listen);
});
afterEach(() => {
    window.removeEventListener(EVENT_REFRESH, listen);
    vi.useRealTimers();
    cleanup();
});

describe('the event relay carries the event id and nothing else of the payload', () => {
    it('{ eventId }: relayed alone, lower-cased', async () => {
        await boot();
        await fire({ eventId: EVENT, title: 'Secret', organizationId: 'org-2' });
        expect(heard[0]).toEqual({ eventId: EVENT.toLowerCase() });
    });

    it('a malformed or missing id names no event', async () => {
        await boot();
        await fire({ eventId: 'nope; drop table' });
        await cool();
        await fire({});
        expect(heard).toEqual([{}, {}]);
    });

    it('a burst: the first names its event, the coalesced trailing call names none', async () => {
        await boot();
        for (let i = 0; i < 6; i++) await fire({ eventId: EVENT });
        await cool();
        expect(heard[0]).toEqual({ eventId: EVENT.toLowerCase() });
        expect(heard.at(-1)).toEqual({});
    });

    it('a member without operations:view is relayed nothing', async () => {
        await boot(['intel:view'], false);
        const ch = (rt.channels as FakeChannel[]).filter((c) => c.handlers.has('event_update')).at(-1);
        expect(ch, 'the staff channel carries the handler').toBeDefined();
        await act(async () => { await ch!.handlers.get('event_update')!({ payload: { eventId: EVENT } }); });
        await cool();
        expect(heard).toEqual([]);
    });
});
