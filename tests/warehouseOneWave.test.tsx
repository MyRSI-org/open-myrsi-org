import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, cleanup } from '@testing-library/react';

/**
 * Warehouse's Stock page opens in ONE wave. Before: the bundle, then (after it) the overview aggregate, then (after the
 * verdict) the week's movements: three round trips in a row. Now all three go out together, and the honest verdict is
 * asked of the bundle's own lengths as it landed, never of lists a render commits later.
 *   - the REAL WarehouseView, StockPage and useWarehouseData, every read held until the test answers it, counted in order;
 *   - a bundle whose lists the page has not committed yet is still the bundle it read (no false Unavailable);
 *   - no bundle landed while the aggregate counts lines is Unavailable, never an empty warehouse;
 *   - an Unavailable page asks nothing of the movements until Try again;
 *   - the REAL WarehouseProvider answers the lengths of the whole bundle that landed (a one-list patch never moves them, a
 *     failed read answers the last that landed).
 */

const h = vi.hoisted(() => ({
    sent: [] as Array<{ what: string; answer: (v: unknown) => void; fail: (e: unknown) => void }>,
    lists: { catalog: [] as unknown[], stock: [] as unknown[], requests: [] as unknown[] },
}));
const hold = (what: string) => new Promise<unknown>((answer, fail) => { h.sent.push({ what, answer, fail }); });

const fmtStub = vi.hoisted(() => Object.assign((iso: string) => iso, { date: (iso: string) => iso, time: (iso: string) => iso, prefs: {} }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'D. Okonkwo' }, hasPermission: (p: string) => p.startsWith('warehouse:') }),
    useFormatDate: () => fmtStub,
}));
const rpc = vi.hoisted(() => ({ fn: (action: string): Promise<unknown> => hold(`rpc:${action}`) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: rpc.fn, orgMeta: { features: { warehouse: { enabled: true } } } }) }));
const nav = vi.hoisted(() => ({ setActiveView: () => undefined, storeItem: null, openStoreItem: () => undefined, replaceStoreItem: () => undefined }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => nav }));
const note = vi.hoisted(() => ({ addToast: () => undefined, confirm: async () => true }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => note }));
const core = vi.hoisted(() => ({ setters: new Map<string, (data: unknown) => void>() }));
vi.mock('../contexts/DataCoreContext', () => {
    const value = {
        registerSliceSetter: (key: string, fn: (data: unknown) => void) => { core.setters.set(key, fn); return () => { core.setters.delete(key); }; },
    };
    return { REALTIME_RECONNECTED_EVENT: 'app:realtime:reconnected', STAFF_JOIN_PERMS: ['warehouse:view'], useDataCore: () => value };
});
const wh = vi.hoisted(() => ({ refresh: (): Promise<unknown> => Promise.resolve(null) }));
vi.mock('../contexts/WarehouseContext', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../contexts/WarehouseContext')>()),
    // Stable like the provider's own.
    useWarehouse: () => ({ refreshWarehouse: wh.refresh, warehouseCatalog: h.lists.catalog, warehouseStock: h.lists.stock, warehouseRequests: h.lists.requests }),
}));
vi.mock('../contexts/QuartermasterContext', () => ({
    activePlaces: (ps: Array<{ archivedAt?: string | null }>) => ps.filter((p) => !p.archivedAt),
    useQuartermaster: () => ({ places: [], placesStatus: 'ready', placesArchivedCount: 0, refreshPlaces: async () => undefined }),
}));
const gate = vi.hoisted(() => ({ hasPermission: (p: string) => p.startsWith('warehouse:'), isClient: false, features: { warehouse: { enabled: true } }, governmentsEnabled: false }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => gate }));
vi.mock('../components/views/logistics/logisticsReads', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../components/views/logistics/logisticsReads')>()),
    fetchMovements: () => hold('movements'),
}));

const WarehouseView = (await import('../components/views/warehouse/WarehouseView')).default;
const { WarehouseProvider, useWarehouse: realUseWarehouse } = await vi.importActual<typeof import('../contexts/WarehouseContext')>('../contexts/WarehouseContext');

const OVERVIEW = (stocks: number) => ({ totalStocks: stocks, totalOnHand: 10, totalReserved: 0, lowStockCount: 0, openRequestCount: 0, catalogueCount: stocks });
const MOVED = { rows: [], next: null, windowDays: 30, kinds: ['commodity'] };
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
/** The reads out now (sent, not yet answered), in the order they went. */
const out = (): string[] => h.sent.map((s) => s.what);
/** Answers every read out now: one wave. */
const answerWave = async (answers: Record<string, unknown>) => {
    const wave = h.sent.splice(0);
    await act(async () => {
        for (const s of wave) {
            const a = answers[s.what];
            if (a instanceof Error) s.fail(a); else s.answer(a);
        }
        for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    return wave.map((s) => s.what);
};

beforeEach(() => {
    h.sent = [];
    h.lists = { catalog: [], stock: [], requests: [] };
    wh.refresh = () => hold('warehouse');
});
afterEach(() => cleanup());

describe('Warehouse Stock opens in one wave', () => {
    it('the bundle, the aggregate and the week\'s movements all go out together, and nothing after', async () => {
        render(<WarehouseView />);
        await flush();
        // ['warehouse'], then the aggregate, then the movements.
        expect([...out()].sort()).toEqual(['movements', 'rpc:warehouse:get_overview', 'warehouse']);
        const first = await answerWave({ warehouse: { stock: 0, requests: 0, catalog: 0 }, 'rpc:warehouse:get_overview': OVERVIEW(0), movements: MOVED });
        expect(first).toHaveLength(3);
        await flush();
        expect(out()).toEqual([]);
    });

    it('the verdict is the bundle\'s own lengths: lists not yet committed are not a failed bundle', async () => {
        render(<WarehouseView />);
        await flush();
        // The bundle landed two lines (its answer), while the lists this render holds are still empty. Every wave answered.
        const answers = { warehouse: { stock: 2, requests: 0, catalog: 2 }, 'rpc:warehouse:get_overview': OVERVIEW(2), movements: MOVED };
        while (out().length > 0) await answerWave(answers);
        await flush();
        // The old verdict read the committed lists (still empty here) and said Unavailable.
        expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
    });

    it('No bundle landed while the aggregate counts lines is Unavailable, never an empty warehouse', async () => {
        render(<WarehouseView />);
        await flush();
        await answerWave({ warehouse: null, 'rpc:warehouse:get_overview': OVERVIEW(3), movements: MOVED });
        expect(await screen.findByRole('button', { name: /try again/i })).toBeInTheDocument();
        expect(out()).toEqual([]);
    });

    it('a failed aggregate is Unavailable, and the movements are asked again only by Try again', async () => {
        render(<WarehouseView />);
        await flush();
        await answerWave({ warehouse: { stock: 0, requests: 0, catalog: 0 }, 'rpc:warehouse:get_overview': new Error('no'), movements: MOVED });
        const retry = await screen.findByRole('button', { name: /try again/i });
        await flush();
        expect(out()).toEqual([]);
        await act(async () => { retry.click(); });
        await flush();
        expect([...out()].sort()).toEqual(['movements', 'rpc:warehouse:get_overview', 'warehouse']);
    });
});

describe('WarehouseProvider answers the bundle it landed', () => {
    const Probe: React.FC<{ onReady: (refresh: () => Promise<unknown>) => void }> = ({ onReady }) => {
        const { refreshWarehouse, registerRefreshWarehouse } = realUseWarehouse();
        React.useEffect(() => registerRefreshWarehouse(async () => { await reader.read(); }), [registerRefreshWarehouse]);
        React.useEffect(() => { onReady(refreshWarehouse); }, [onReady, refreshWarehouse]);
        return null;
    };
    const reader = { read: async () => undefined as void };
    const land = (data: unknown) => { for (const fn of core.setters.values()) fn(data); };

    it('the lengths of the last whole bundle, taken as it lands; a one-list patch never moves them; a failed read answers the last', async () => {
        let refresh: () => Promise<unknown> = async () => undefined;
        render(<WarehouseProvider><Probe onReady={(r) => { refresh = r; }} /></WarehouseProvider>);
        await flush();
        // Nothing landed yet.
        expect(await refresh()).toBeNull();
        reader.read = async () => { land({ warehouseCatalog: [1, 2, 3], warehouseStock: [1, 2], warehouseRequests: [1] }); };
        expect(await refresh()).toEqual({ stock: 2, requests: 1, catalog: 3 });
        // A single-slice read (warehouse_stock) is no bundle.
        reader.read = async () => { land({ warehouseStock: [1, 2, 3, 4, 5] }); };
        expect(await refresh()).toEqual({ stock: 2, requests: 1, catalog: 3 });
        // A read that failed (its fetch swallows it) lands nothing: the bundle in place is the last that landed.
        reader.read = async () => undefined;
        expect(await refresh()).toEqual({ stock: 2, requests: 1, catalog: 3 });
    });
});
