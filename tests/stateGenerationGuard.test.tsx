import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import React from 'react';
import { createGenerationGuard } from '../lib/genGuard';

// =============================================================================
// Client state ordering — two writers, one of them unordered
// =============================================================================
// DataContext writes the same arrays from two paths that never reconcile.
//
//   * patchEntityById merges ONE row last-write-wins, comparing updatedAt (lwwUpsert).
//   * fetchDataSubset REPLACES THE WHOLE ARRAY with whatever response resolves last,
//     and never consults updatedAt at all.
//
// So a slow bundle read that STARTED before a realtime patch can LAND after it and
// overwrite it with its own older snapshot. The LWW comparison is real, but only
// one of the two writers uses it. A deleted member resurrects the same way: the
// delete tombstone protects the patch path and not the bundle path.
//
// Not a security defect — transient, self-healing on the next event, no incorrect
// persisted state. Fixed because it is the PREREQUISITE for the realtime work:
// "the UI briefly showed the old value" is indistinguishable from a realtime bug
// until this is ruled out.

describe('generation guard', () => {
    it('admits a write whose generation is still current', () => {
        const g = createGenerationGuard();
        const gen = g.begin('operations');
        expect(g.tryApply('operations', gen)).toBe(true);
    });

    it('REJECTS the older of two concurrent fetches, whichever resolves last', () => {
        // The actual defect: A starts, B starts, A resolves after B. A must lose.
        const g = createGenerationGuard();
        const genA = g.begin('operations');
        const genB = g.begin('operations');
        expect(g.tryApply('operations', genB)).toBe(true);
        expect(g.tryApply('operations', genA)).toBe(false);
    });

    it('a superseded writer stays rejected — a slow response cannot win by retrying', () => {
        const g = createGenerationGuard();
        const stale = g.begin('main');
        g.begin('main');
        expect(g.tryApply('main', stale)).toBe(false);
        expect(g.tryApply('main', stale)).toBe(false);
    });

    it('uses strict equality, not >= — the newest generation is the ONLY writer', () => {
        const g = createGenerationGuard();
        const first = g.begin('hr');
        const second = g.begin('hr');
        expect(g.tryApply('hr', first)).toBe(false);
        expect(g.tryApply('hr', second)).toBe(true);
        // A generation from the future is not admitted either.
        expect(g.tryApply('hr', second + 1)).toBe(false);
    });

    it('keys are independent — a busy subset does not invalidate a quiet one', () => {
        const g = createGenerationGuard();
        const ops = g.begin('operations');
        g.begin('requests');
        g.begin('requests');
        expect(g.tryApply('operations', ops)).toBe(true);
    });

    it('an unknown key admits nothing', () => {
        const g = createGenerationGuard();
        expect(g.tryApply('never-started', 1)).toBe(false);
    });

    it('reset forgets every key', () => {
        const g = createGenerationGuard();
        const gen = g.begin('x');
        g.reset();
        expect(g.current('x')).toBe(0);
        expect(g.tryApply('x', gen)).toBe(false);
    });
});


// ---------------------------------------------------------------------------
// Wiring — asserted by RUNNING fetchDataSubset, not by reading it
// ---------------------------------------------------------------------------
// This half of the file used to be a source scan: it sliced fetchDataSubset out of
// DataContext.tsx and counted `await apiService.getStateSubset(` occurrences
// against `tryApply(subset, gen)` occurrences. That counts words, not order — a
// guard placed AFTER the setter, or attached to the wrong branch, keeps the counts
// equal and the defect open. Group A shipped four regressions past exactly this
// style of assertion.
//
// The provider is now rendered with every feature context stubbed, two fetches for
// the same subset are put in flight, and the OLDER one is resolved LAST. What the
// setter actually receives is the assertion.

/**
 * Feature contexts are stubbed with a Proxy that hands back a recording function
 * for any property. DataContext only ever CALLS what it takes from them inside
 * fetchDataSubset (they are all `set*` writers), so a function per key is enough,
 * and it means this harness does not have to track fifteen context shapes.
 */
const allSpies: Array<{ name: string; fn: ReturnType<typeof vi.fn> }> = [];

const stub = () => {
    const cache = new Map<string, ReturnType<typeof vi.fn>>();
    return new Proxy({}, {
        get(_t, prop: string) {
            if (prop === 'then' || typeof prop === 'symbol') return undefined;
            if (!cache.has(prop)) {
                const fn = vi.fn();
                cache.set(prop, fn);
                allSpies.push({ name: prop, fn });
            }
            return cache.get(prop);
        },
    });
};

/**
 * Writes through every stubbed context SETTER, across all contexts.
 *
 * Only the writers count: `set*` keys, and the `land*` keys that land a whole response.
 * Every property access on a stub mints a spy, and a state update re-renders the provider,
 * which reads plenty of non-setter values off these stubs — counting those would make the
 * number move for reasons that have nothing to do with a fetch applying its result.
 */
const writes = () => allSpies
    .filter(s => s.name.startsWith('set') || s.name.startsWith('land'))
    .reduce((n, s) => n + s.fn.mock.calls.length, 0);

/** One stub per context, shared by every call, so the spies are observable. */
const stubs = new Map<string, unknown>();

for (const ctx of [
    'MembersContext', 'ConfigContext', 'OperationsContext', 'IntelContext', 'HRContext',
    'WarehouseContext', 'FleetContext',
    'GovernmentContext', 'RequestsContext', 'AnnouncementsContext', 'FinancesContext',
    'QuartermasterContext',
]) {
    const hook = 'use' + ctx.replace('Context', '');
    stubs.set(ctx, stub());
    vi.doMock(`../contexts/${ctx}`, () => ({ [hook]: () => stubs.get(ctx) }));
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
        registerSessionCheck: () => {},
    }),
}));

const api = vi.hoisted(() => ({
    /** Queue of deferred responses per subset, in call order. */
    pending: [] as Array<{ subset: string; resolve: (v: unknown) => void }>,
}));

vi.mock('../services/apiService', () => ({
    default: {
        rpc: async () => ({ data: null }),
        getStateSubset: (subset: string) => new Promise(resolve => { api.pending.push({ subset, resolve }); }),
        getInitialState: () => new Promise(resolve => { api.pending.push({ subset: 'initial', resolve }); }),
    },
}));

const { DataProvider } = await import('../contexts/DataContext');
/** The shared RequestsContext stub — the same object DataContext is handed. */
const requestsStub = stubs.get('RequestsContext') as { setHydratedServiceRequests: ReturnType<typeof vi.fn> };

beforeEach(() => {
    core.fetchDataSubset = null;
    api.pending = [];
    // The context stubs are shared across tests so the spies are observable;
    // clear them or one test reads the previous one's writes.
    vi.clearAllMocks();
});
afterEach(cleanup);

/** Render the provider and hand back the registered fetchDataSubset. */
function boot() {
    render(<DataProvider><div /></DataProvider>);
    expect(core.fetchDataSubset, 'DataContext must register its fetcher on mount').toBeTypeOf('function');
    return core.fetchDataSubset!;
}

describe('fetchDataSubset is generation-guarded end to end', () => {
    it('the OLDER of two in-flight fetches loses, whichever resolves last', async () => {
        // The defect: fetchDataSubset REPLACES whole arrays with whatever resolves
        // last and never consults updatedAt, so a slow read that started earlier
        // overwrites a newer one with its own older snapshot.
        const fetchDataSubset = boot();
        const setter = requestsStub.setHydratedServiceRequests;

        await act(async () => {
            void fetchDataSubset('requests', { force: true });
            void fetchDataSubset('requests', { force: true });
        });
        expect(api.pending).toHaveLength(2);
        const [a, b] = api.pending.map(p => p.resolve);

        await act(async () => { b({ requests: [{ id: 'new' }] }); });
        await act(async () => { a({ requests: [{ id: 'stale' }] }); });

        const applied = setter.mock.calls.map(c => c[0]);
        expect(applied).toHaveLength(1);
        expect(applied[0]).toEqual([{ id: 'new' }]);
    });

    it('a single fetch still applies — the guard must not block the normal case', async () => {
        const fetchDataSubset = boot();
        const setter = requestsStub.setHydratedServiceRequests;

        await act(async () => { void fetchDataSubset('requests', { force: true }); });
        await act(async () => { api.pending[0].resolve({ requests: [{ id: 'only' }] }); });

        expect(setter.mock.calls.map(c => c[0])).toEqual([[{ id: 'only' }]]);
    });

    it('holds across EVERY subset branch, not just the first one', async () => {
        // The count-based assertion this replaces could not tell a guarded branch
        // from an unguarded one; it only knew the two totals matched. Each subset is
        // driven for real, and the property asserted is the one that matters: once
        // the newer response has been applied, the older one writes NOTHING.
        const SUBSETS = [
            'requests', 'operations', 'warrants', 'intel', 'hr', 'fleet', 'alliances',
            'government', 'finances', 'quartermaster', 'warehouse', 'announcements', 'academy',
        ];
        const fetchDataSubset = boot();
        const covered: string[] = [];

        for (const subset of SUBSETS) {
            api.pending = [];
            await act(async () => {
                void fetchDataSubset(subset, { force: true });
                void fetchDataSubset(subset, { force: true });
            });
            if (api.pending.length < 2) continue; // branch issues no fetch of its own
            const [stale, fresh] = api.pending.map(p => p.resolve);

            await act(async () => { fresh({}); });
            const afterWinner = writes();
            await act(async () => { stale({}); });

            expect(writes(), `${subset}: the superseded fetch still wrote`).toBe(afterWinner);
            covered.push(subset);
        }
        // Guard the guard: if the subset names drift and every branch silently
        // stops issuing a fetch, the loop above would assert nothing at all.
        expect(covered.length).toBeGreaterThanOrEqual(10);
    });

    it('the WINNER does write — the guard is not simply blocking everything', async () => {
        // The other direction of the same property. An over-eager guard produces a
        // UI that never updates, which a "stale wrote nothing" assertion alone
        // cannot distinguish from a correct one.
        const fetchDataSubset = boot();
        await act(async () => {
            void fetchDataSubset('operations', { force: true });
            void fetchDataSubset('operations', { force: true });
        });
        const [stale, fresh] = api.pending.map(p => p.resolve);

        const before = writes();
        await act(async () => { fresh({ operations: [{ id: 1 }] }); });
        expect(writes()).toBeGreaterThan(before);

        const afterWinner = writes();
        await act(async () => { stale({ operations: [{ id: 0 }] }); });
        expect(writes()).toBe(afterWinner);
    });
});
