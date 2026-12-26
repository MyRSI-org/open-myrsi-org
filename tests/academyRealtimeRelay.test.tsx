import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { _resetRealtimeHealth } from '../lib/realtimeHealth';

// =============================================================================
// `academy_update` without the v15 staff bundle: the real DataCoreProvider against a fake realtime client (the harness of
// tests/allianceRealtimeRelay.test.tsx), its real handler fired. The signal becomes `app:realtime:academy-update` with
// nothing of its payload (the shell's in-review count reads academy_courses again on it), and no subset is fetched: the
// retired `academy` would answer 410.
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
const { ACADEMY_UPDATE_EVENT } = await import('../components/views/academy/shell/academyShellModel');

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

async function boot() {
    render(<DataCoreProvider><Probe /></DataCoreProvider>);
    await act(async () => {
        core.registerFetchDataSubset(async (subset: string) => { fetched.push(subset); });
        core.registerViewPermissions([...STAFF_JOIN_PERMS], true, 1);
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
    window.addEventListener(ACADEMY_UPDATE_EVENT, listen);
});
afterEach(() => {
    window.removeEventListener(ACADEMY_UPDATE_EVENT, listen);
    vi.useRealTimers();
    cleanup();
});

describe('academy_update is a relay, never a bundle read', () => {
    it('the shell hears the word alone; nothing of the payload, and no subset fetched', async () => {
        await boot();
        fetched.length = 0;
        await act(async () => { await handlerOf('academy_update')({ payload: { courseId: 'c-1', title: 'A secret draft' } }); });
        expect(heard).toEqual([{}]);
        expect(fetched).toEqual([]);
    });
});
