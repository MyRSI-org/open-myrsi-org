import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { _resetRealtimeHealth } from '../lib/realtimeHealth';

// =============================================================================
// =============================================================================
// The record re-read whenever its subject's roster row OBJECT changed, and every `main` refetch
// replaces every row: a reference / settings / features update, a bulk user_update, a tab-focus
// resync each re-ran the record's dozen reads for every viewer with a record open. Pinned by
// running the real DataCoreProvider against a fake realtime client (the harness
// tests/realtimeAmplification.test.tsx uses), firing the real handler, and watching the watcher.
//   - a user_update naming the watched member reaches its watcher; another member, a bulk and an
//     id-less update do not;
//   - a flood naming the open record is COALESCED by the relay cooldown (never one read per message);
//   - unmounting the record unwatches it.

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

const { DataCoreProvider, useDataCore, useMemberUpdates, STAFF_JOIN_PERMS } = await import('../contexts/DataCoreContext');

const ORG = 'org-1';
const SUBJECT = 11;
const OTHER = 12;

let core: ReturnType<typeof useDataCore>;
const Probe: React.FC = () => {
    const value = useDataCore();
    React.useEffect(() => { core = value; }, [value]);
    return null;
};
/** An open record's watch, as usePersonnelRecord declares it. */
const Watch: React.FC<{ id: number | null; onUpdate: () => void }> = ({ id, onUpdate }) => {
    useMemberUpdates(id, onUpdate);
    return null;
};

const baseChannel = () => (rt.channels as FakeChannel[]).filter((c) => c.name === 'live').at(-1) as FakeChannel;
async function fire(payload: Record<string, unknown>) {
    const handler = baseChannel().handlers.get('user_update');
    expect(handler, 'no user_update handler').toBeTypeOf('function');
    await act(async () => { await handler?.({ payload }); });
}

async function boot(onUpdate: () => void, id: number | null = SUBJECT) {
    const utils = render(<DataCoreProvider><Probe /><Watch id={id} onUpdate={onUpdate} /></DataCoreProvider>);
    await act(async () => {
        core.registerFetchDataSubset(async () => undefined);
        core.registerViewPermissions([...STAFF_JOIN_PERMS], true, 1);
        core.registerFeatureFlags({ warehouseEnabled: false, governmentsEnabled: false, financesEnabled: false, quartermasterEnabled: false });
        await core.notifyDbConnected(ORG);
    });
    return utils;
}

beforeEach(() => {
    rt.channels = [];
    _resetRealtimeHealth();
    vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => { vi.useRealTimers(); cleanup(); });

describe('the open record reads again on a user_update naming its subject, and on nothing else', () => {
    it('a user_update naming the watched member reaches the watcher; another member, a bulk and an id-less one do not', async () => {
        const onUpdate = vi.fn();
        await boot(onUpdate);
        await fire({ userId: OTHER });
        await fire({ bulk: true, count: 40 });
        await fire({});
        expect(onUpdate).not.toHaveBeenCalled();
        await fire({ userId: SUBJECT });
        expect(onUpdate).toHaveBeenCalledTimes(1);
        // A departed member's update reads the record again too (which answers the one 404).
        await fire({ userId: SUBJECT, deleted: true });
        expect(onUpdate).toHaveBeenCalledTimes(2);
    });

    it('an id that is not a number (a forged payload) reaches nobody', async () => {
        const onUpdate = vi.fn();
        await boot(onUpdate);
        await fire({ userId: String(SUBJECT) });
        expect(onUpdate).not.toHaveBeenCalled();
    });

    it('a flood naming the open record is coalesced: a burst, then ONE trailing read, never one per message', async () => {
        const onUpdate = vi.fn();
        await boot(onUpdate);
        for (let i = 0; i < 20; i++) await fire({ userId: SUBJECT });
        const immediate = onUpdate.mock.calls.length;
        expect(immediate).toBeGreaterThanOrEqual(1);
        expect(immediate).toBeLessThanOrEqual(3);
        await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
        expect(onUpdate).toHaveBeenCalledTimes(immediate + 1);
    });

    it('closing the record unwatches it; watching nobody watches nothing', async () => {
        const onUpdate = vi.fn();
        const { rerender } = await boot(onUpdate);
        rerender(<DataCoreProvider><Probe /><Watch id={null} onUpdate={onUpdate} /></DataCoreProvider>);
        await fire({ userId: SUBJECT });
        expect(onUpdate).not.toHaveBeenCalled();
    });
});
