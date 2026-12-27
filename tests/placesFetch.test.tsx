import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import React from 'react';

// =============================================================================
// The `places` branch of fetchDataSubset (contexts/DataContext.tsx)
// =============================================================================
// Asserted by RUNNING DataContext's registered fetcher, with every feature context stubbed
// (the tests/stateGenerationGuard.test.tsx harness):
//   - `places` is LAZY: a realtime (non-forced) refetch before any place surface has loaded
//     it issues nothing;
//   - refreshPlaces({ includeArchived, withUsage }) reads with those flags, and the realtime
//     refetch that follows (a places surface on screen) reuses them (it cannot know who is looking); an omitted flag keeps
//     the last answer, so only an explicit withUsage: false stops the usage scan;
//   - the response lands through landPlaces, after the generation check (an older read
//     that resolves last writes nothing);
//   - a failed read is reported through failPlaces.

const allStubs = new Map<string, Record<string, ReturnType<typeof vi.fn>>>();

const stub = () => {
    const cache: Record<string, ReturnType<typeof vi.fn>> = {};
    return new Proxy(cache, {
        get(target, prop: string) {
            if (prop === 'then' || typeof prop === 'symbol') return undefined;
            if (!(prop in target)) target[prop] = vi.fn();
            return target[prop];
        },
    });
};

for (const ctx of [
    'MembersContext', 'ConfigContext', 'OperationsContext', 'IntelContext', 'HRContext',
    'WarehouseContext', 'FleetContext',
    'GovernmentContext', 'RequestsContext', 'AnnouncementsContext', 'FinancesContext',
    'QuartermasterContext',
]) {
    const hook = 'use' + ctx.replace('Context', '');
    const s = stub();
    allStubs.set(ctx, s);
    vi.doMock(`../contexts/${ctx}`, () => ({ [hook]: () => s }));
}

const core = vi.hoisted(() => ({
    fetchDataSubset: null as null | ((subset: string, options?: { force?: boolean }) => Promise<void>),
}));

vi.mock('../contexts/DataCoreContext', () => ({
    useDataCore: () => ({
        rpcAction: vi.fn(async () => ({})),
        simpleAction: vi.fn(async () => ({})),
        notifyDbConnected: vi.fn(async () => {}),
        registerFetchDataSubset: (fn: typeof core.fetchDataSubset) => { core.fetchDataSubset = fn; },
        registerEntityPatcher: vi.fn(),
        registerFeatureFlags: vi.fn(),
        registerViewPermissions: vi.fn(),
        registerSubsetFetcher: () => () => {},
        registerSliceSetter: () => () => {},
        applyStateData: vi.fn(),
        realtimeRefetch: vi.fn(),
        retryRead: vi.fn(() => false),
        readLanded: vi.fn(),
        registerSessionCheck: () => {},
    }),
}));

const api = vi.hoisted(() => ({
    calls: [] as Array<{ includeArchived?: boolean; withUsage?: boolean; resolve: (v: unknown) => void; reject: (e: unknown) => void }>,
    subset: null as null | ((subset: string) => Promise<unknown>),
}));

vi.mock('../services/apiService', () => ({
    default: {
        rpc: async () => ({ data: null }),
        getStateSubset: (subset: string) => (api.subset ? api.subset(subset) : new Promise(() => {})),
        getInitialState: () => new Promise(() => {}),
        getPlaces: (opts: { includeArchived?: boolean; withUsage?: boolean } = {}) => new Promise((resolve, reject) => {
            api.calls.push({ includeArchived: opts.includeArchived, withUsage: opts.withUsage, resolve, reject });
        }),
    },
}));

const { DataProvider } = await import('../contexts/DataContext');
const { useWatchSubset } = await import('../contexts/useWatchSubset');

/** A places surface on screen (a signal re-reads the places only while one is). */
const PlacesOnScreen: React.FC = () => { useWatchSubset('places'); return null; };
const qm = () => {
    const s = allStubs.get('QuartermasterContext');
    if (!s) throw new Error('no QuartermasterContext stub');
    return s;
};

beforeEach(() => {
    core.fetchDataSubset = null;
    api.calls = [];
    api.subset = null;
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => { vi.useRealTimers(); cleanup(); });

function boot() {
    render(<DataProvider><PlacesOnScreen /></DataProvider>);
    const fetchDataSubset = core.fetchDataSubset;
    expect(fetchDataSubset, 'DataContext must register its fetcher').toBeTypeOf('function');
    const register = qm().registerRefreshPlaces;
    expect(register).toHaveBeenCalled();
    const refreshPlaces = register.mock.calls.at(-1)?.[0] as (opts?: { includeArchived?: boolean; withUsage?: boolean }) => Promise<void>;
    return { fetchDataSubset: fetchDataSubset as NonNullable<typeof core.fetchDataSubset>, refreshPlaces };
}

describe('fetchDataSubset("places")', () => {
    it('is lazy: a realtime refetch before any load issues nothing', async () => {
        const { fetchDataSubset } = boot();
        await act(async () => { void fetchDataSubset('places'); });
        expect(api.calls).toHaveLength(0);
    });

    it('reads with the includeArchived flag it was last given, and the realtime refetch reuses it', async () => {
        const { fetchDataSubset, refreshPlaces } = boot();
        await act(async () => { void refreshPlaces({ includeArchived: true }); });
        expect(api.calls.map(c => c.includeArchived)).toEqual([true]);
        await act(async () => { api.calls[0].resolve({ places: [], archivedCount: 0 }); });

        // Past the 2s dedupe: a realtime (non-forced) refetch now runs — the subset is loaded.
        vi.setSystemTime(Date.now() + 5_000);
        await act(async () => { void fetchDataSubset('places'); });
        expect(api.calls.map(c => c.includeArchived)).toEqual([true, true]);

        await act(async () => { void refreshPlaces({ includeArchived: false }); });
        expect(api.calls.at(-1)?.includeArchived).toBe(false);
    });

    it('requests for usage only after an explicit withUsage: true, keeps it for the realtime refetch, and stops on false', async () => {
        const { fetchDataSubset, refreshPlaces } = boot();
        await act(async () => { void refreshPlaces({ includeArchived: true }); });
        expect(api.calls.map(c => c.withUsage)).toEqual([false]);

        await act(async () => { void refreshPlaces({ includeArchived: true, withUsage: true }); });
        expect(api.calls.at(-1)?.withUsage).toBe(true);
        await act(async () => { api.calls.at(-1)?.resolve({ places: [], archivedCount: 0 }); });

        // The realtime refetch past the dedupe keeps asking while nothing has said otherwise…
        vi.setSystemTime(Date.now() + 5_000);
        await act(async () => { void fetchDataSubset('places'); });
        expect(api.calls.at(-1)?.withUsage).toBe(true);
        // …an omitted flag keeps the last answer…
        await act(async () => { void refreshPlaces({ includeArchived: true }); });
        expect(api.calls.at(-1)?.withUsage).toBe(true);
        // …and another surface's explicit false stops the scan, for the realtime refetch too.
        await act(async () => { void refreshPlaces({ includeArchived: true, withUsage: false }); });
        expect(api.calls.at(-1)?.withUsage).toBe(false);
        await act(async () => { api.calls.at(-1)?.resolve({ places: [], archivedCount: 0 }); });
        vi.setSystemTime(Date.now() + 5_000);
        await act(async () => { void fetchDataSubset('places'); });
        expect(api.calls.at(-1)?.withUsage).toBe(false);
    });

    it('lands the response through landPlaces', async () => {
        const { refreshPlaces } = boot();
        await act(async () => { void refreshPlaces(); });
        const body = { places: [{ id: 1, name: 'A' }], archivedCount: 3 };
        await act(async () => { api.calls[0].resolve(body); });
        expect(qm().landPlaces).toHaveBeenCalledWith(body);
    });

    it('an older read that resolves last writes nothing', async () => {
        const { refreshPlaces } = boot();
        await act(async () => { void refreshPlaces(); void refreshPlaces(); });
        expect(api.calls).toHaveLength(2);
        await act(async () => { api.calls[1].resolve({ places: [{ id: 2, name: 'new' }] }); });
        await act(async () => { api.calls[0].resolve({ places: [{ id: 1, name: 'stale' }] }); });
        expect(qm().landPlaces.mock.calls.map(c => c[0])).toEqual([{ places: [{ id: 2, name: 'new' }] }]);
    });

    it('a failed read is reported through failPlaces', async () => {
        const { refreshPlaces } = boot();
        const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
        await act(async () => { void refreshPlaces(); });
        await act(async () => { api.calls[0].reject(new Error('Failed to fetch places')); });
        expect(qm().failPlaces).toHaveBeenCalledTimes(1);
        expect(qm().landPlaces).not.toHaveBeenCalled();
        quiet.mockRestore();
    });
});

// A forced read that brings no answer is told to whoever waits on it.
describe('a read that brings no answer is told, never left waiting', () => {
    const down = async () => { throw Object.assign(new Error('down'), { status: 503 }); };

    it('hr: the slice is told by a failure and by an answer without it, never by one with it', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { fetchDataSubset } = boot();
        const fail = (allStubs.get('HRContext') as Record<string, ReturnType<typeof vi.fn>>).failHrRead;
        fail.mockClear();
        api.subset = async () => ({ hr: { applicants: [] } });
        await act(async () => { await fetchDataSubset('hr', { force: true }); });
        expect(fail).not.toHaveBeenCalled();
        api.subset = async () => ({});
        await act(async () => { await fetchDataSubset('hr', { force: true }); });
        expect(fail).toHaveBeenCalledTimes(1);
        api.subset = down;
        await act(async () => { await fetchDataSubset('hr', { force: true }); });
        expect(fail).toHaveBeenCalledTimes(2);
    });

    it('quartermaster: the refresh the context runs hands its onFailed on', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        boot();
        const refresh = qm().registerRefreshQuartermaster.mock.calls.at(-1)?.[0] as (o?: { onFailed?: () => void }) => Promise<void>;
        const failed = vi.fn();
        api.subset = async () => ({ qmCatalog: [] });
        await act(async () => { await refresh({ onFailed: failed }); });
        expect(failed).not.toHaveBeenCalled();
        api.subset = down;
        await act(async () => { await refresh({ onFailed: failed }); });
        expect(failed).toHaveBeenCalledTimes(1);
    });
});
