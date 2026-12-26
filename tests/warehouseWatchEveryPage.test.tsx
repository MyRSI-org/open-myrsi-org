import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import React from 'react';

// =============================================================================
// Every Warehouse page shows the held withdrawal requests (the tabs' "withdrawals waiting"), Movements included, which
// reads no bundle of its own. So the REAL WarehouseView holds the warehouse watch on every page: after Stock ->
// Movements a withdrawal raised elsewhere still reaches the slice (by id, and an id-less signal by list), and only
// leaving Warehouse lets the signals go. Run on the REAL DataProvider (every feature context stubbed, the
// tests/lazySubsetWatch.test.tsx harness); the pages and dialogs are stubs.
// =============================================================================

const bridge = vi.hoisted(() => ({ refresh: null as null | (() => Promise<void>) }));

const stub = (overrides: Record<string, unknown> = {}) => {
    const cache: Record<string, unknown> = { ...overrides };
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
    const s = ctx === 'WarehouseContext'
        ? stub({ refreshWarehouse: () => bridge.refresh?.(), warehouseCatalog: [], warehouseStock: [], warehouseRequests: [] })
        : ctx === 'QuartermasterContext'
            ? stub({ places: [], placesStatus: 'idle', refreshPlaces: async () => undefined })
            : stub();
    vi.doMock(`../contexts/${ctx}`, () => ({ [hook]: () => s }));
}

const auth = { currentUser: { id: 1 }, hasPermission: (p: string) => p.startsWith('warehouse:') };
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
const notification = { addToast: () => undefined, confirm: async () => false };
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => notification }));
const gate = { hasPermission: () => true, isClient: false, features: { warehouse: { enabled: true } }, governmentsEnabled: false };
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => gate }));
vi.mock('../hooks/useStoreCounts', () => ({ usePublishStoreCount: () => undefined, viewerKey: (id: unknown) => String(id ?? '') }));
vi.mock('../components/views/logistics/LogisticsFrame', () => ({
    LogisticsFrame: ({ children }: { children: React.ReactNode }) => children,
    PageNotAvailable: () => null,
}));
for (const page of [
    'logistics/ledger/LedgerPage', 'warehouse/stock/StockPage', 'warehouse/withdrawals/WithdrawalsPage', 'warehouse/catalogue/CataloguePage',
    'warehouse/modals/WhAdjustStockDialog', 'warehouse/modals/WhTransferStockDialog', 'warehouse/modals/WhWithdrawalRequestDialog',
    'warehouse/modals/WhCatalogEditDialog', 'warehouse/modals/WhStockCreateDialog', 'warehouse/modals/WhCatalogImportExportModal',
]) {
    vi.doMock(`../components/views/${page}`, () => ({ default: () => null }));
}

type Fetch = (subset: string, options?: { force?: boolean; heard?: number }) => Promise<void>;
type Patch = (subset: string, id: string | number) => Promise<void>;
const core = vi.hoisted(() => ({ fetchDataSubset: null as null | Fetch, patch: null as null | Patch, refetches: [] as string[] }));
vi.mock('../contexts/DataCoreContext', () => {
    const value = {
        rpcAction: vi.fn(async () => ({})), simpleAction: vi.fn(async () => ({})), notifyDbConnected: vi.fn(async () => {}),
        registerFetchDataSubset: (fn: Fetch) => { core.fetchDataSubset = fn; },
        registerEntityPatcher: (fn: Patch) => { core.patch = fn; },
        registerFeatureFlags: vi.fn(), registerViewPermissions: vi.fn(), registerSubsetFetcher: () => () => {},
        registerSliceSetter: () => () => {}, applyStateData: vi.fn(),
        realtimeRefetch: vi.fn((subset: string) => { core.refetches.push(subset); }),
        retryRead: vi.fn(() => false), readLanded: vi.fn(), registerSessionCheck: () => {},
    };
    return { useDataCore: () => value };
});
const api = vi.hoisted(() => ({ reads: [] as Array<{ subset: string; resolve: (v: unknown) => void }>, byId: [] as string[] }));
vi.mock('../services/apiService', () => ({
    default: {
        rpc: async () => ({ data: null }),
        getStateSubset: (subset: string) => new Promise((resolve) => { api.reads.push({ subset, resolve }); }),
        getInitialState: () => new Promise(() => {}),
        getPlaces: () => new Promise(() => {}),
        getWarehouseRequest: (id: string) => { api.byId.push(id); return new Promise(() => {}); },
        getWarehouseStockRow: (id: string) => { api.byId.push(id); return new Promise(() => {}); },
    },
}));

const { DataProvider, useData } = await import('../contexts/DataContext');
const { default: WarehouseView } = await import('../components/views/warehouse/WarehouseView');

/** Points the stubbed WarehouseContext's refresh at the real provider's, as the real WarehouseProvider does. */
const Bridge: React.FC = () => {
    const { refreshWarehouse } = useData();
    // A layout effect, so it lands before any page's own read (a passive effect).
    React.useLayoutEffect(() => { bridge.refresh = refreshWarehouse; }, [refreshWarehouse]);
    return null;
};
const Tree: React.FC<{ page: 'stock' | 'movements' | null }> = ({ page }) => (
    <DataProvider>
        <Bridge />
        {page !== null && <WarehouseView page={page} />}
    </DataProvider>
);

const readsOf = (subset: string) => api.reads.filter((r) => r.subset === subset).length;
const later = () => vi.setSystemTime(Date.now() + 5_000);
const patch = async (id: string) => { later(); await act(async () => { void (core.patch as Patch)('warehouse_requests', id); }); };
const listSignal = async () => {
    later();
    await act(async () => { void (core.fetchDataSubset as Fetch)('warehouse', { heard: Number.MAX_SAFE_INTEGER }); });
};

beforeEach(() => { api.reads = []; api.byId = []; core.refetches = []; vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { vi.useRealTimers(); cleanup(); });

describe('Warehouse follows its signals on every page', () => {
    it('after Stock -> Movements a withdrawal raised elsewhere reaches the held requests, by id and by list', async () => {
        const view = render(<Tree page="stock" />);
        expect(readsOf('warehouse')).toBe(1);
        await act(async () => { for (const r of api.reads) r.resolve({}); });
        await patch('r1');
        expect(api.byId).toEqual(['r1']);

        view.rerender(<Tree page="movements" />);
        await act(async () => { await vi.advanceTimersByTimeAsync(5); });
        // The ledger reads no bundle of its own and the page change takes nothing back: no read goes out for it.
        expect(readsOf('warehouse')).toBe(1);
        await patch('r2');
        expect(api.byId).toEqual(['r1', 'r2']);
        await listSignal();
        expect(readsOf('warehouse')).toBe(2);
        expect(core.refetches).toEqual([]);
    });

    it('leaving Warehouse lets the signals go: nothing is read for a slice no page shows', async () => {
        const view = render(<Tree page="movements" />);
        // Movements opened first reads nothing: nothing was read to follow.
        expect(readsOf('warehouse')).toBe(0);
        view.rerender(<Tree page="stock" />);
        expect(readsOf('warehouse')).toBe(1);
        await act(async () => { for (const r of api.reads) r.resolve({}); });

        view.rerender(<Tree page={null} />);
        await patch('r3');
        await listSignal();
        expect(api.byId).toEqual([]);
        expect(readsOf('warehouse')).toBe(1);
        expect(core.refetches).toEqual([]);
    });
});
