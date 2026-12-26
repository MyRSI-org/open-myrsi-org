import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import type { OrgPlace } from '../types';

/**
 * The two module views that host the places panel, rendered with their tabs stubbed.
 *   - Quartermaster's first-run screen keys on "never had a place" (active + ARCHIVED) and no
 *     stock, so an org whose places are all archived keeps its tabs; an unknown list is never
 *     first run; the first-place button is on org:places:manage;
 *   - both views read the org's places (a manager's read carries archived ones) instead of an
 *     RPC-loaded local list, so a Warehouse-only org sees place changes over places_update;
 *   - the panel's "Show items" opens Quartermaster's armoury filtered to the place, and any tab click clears
 *     the filter (its Stock page filters by place).
 *   - a transfer gets the active place ids once the list is known, and null before.
 */

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    qm: {} as Record<string, unknown>,
    props: {} as Record<string, Record<string, unknown>>,
    rpcAction: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => null),
}));

const capture = (name: string) => (props: Record<string, unknown>) => {
    h.props[name] = props;
    return <div data-testid={`stub-${name}`} />;
};

vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpcAction }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], members: [], units: [] }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: (p: string) => h.perms.has(p), currentUser: { id: 1 } }), useFormatDate: () => fmtStub }));
// The date formatter the mocked AuthContext hands out: one stable function.
const fmtStub = vi.hoisted(() => Object.assign((iso: string) => iso, { date: (iso: string) => iso, time: (iso: string) => iso, prefs: {} }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/WarehouseContext', () => ({
    useWarehouse: () => ({
        refreshWarehouse: vi.fn(async () => {}),
        warehouseCatalog: [{ id: 1, name: 'Agricium' }],
        warehouseStock: [{ id: 1 }],
        warehouseRequests: [],
    }),
}));
vi.mock('../contexts/QuartermasterContext', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../contexts/QuartermasterContext')>()),
    useQuartermaster: () => h.qm,
}));

// Quartermaster: the shell renders the real armoury; its reads, the bar's navigation and the modals are stubbed.
vi.mock('../components/views/quartermaster/QmCatalogTab', () => ({ default: capture('QmCatalogTab') }));
vi.mock('../components/views/quartermaster/CreateInventoryModal', () => ({ default: capture('CreateInventoryModal') }));
vi.mock('../components/views/places/PlaceFormModal', () => ({ default: capture('PlaceFormModal') }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn(), qmPlace: null, qmHolder: null, openQuartermaster: vi.fn() }) }));
vi.mock('../contexts/DataCoreContext', () => ({ REALTIME_RECONNECTED_EVENT: 'app:realtime:reconnected' }));
vi.mock('../components/views/quartermaster/qmReads', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../components/views/quartermaster/qmReads')>()),
    fetchShelf: vi.fn(async (place: number) => ({ placeId: place, lines: [], meta: { cap: 1000, returned: 0, saturated: false, oldestIncludedAt: null } })),
}));
// Warehouse's pages (each a view key of its own), stubbed like the tabs they replaced.
vi.mock('../components/views/warehouse/stock/StockPage', () => ({ default: capture('StockPage') }));
vi.mock('../components/views/warehouse/withdrawals/WithdrawalsPage', () => ({ default: capture('WithdrawalsPage') }));
vi.mock('../components/views/warehouse/catalogue/CataloguePage', () => ({ default: capture('CataloguePage') }));
vi.mock('../components/views/logistics/ledger/LedgerPage', () => ({ default: capture('LedgerPage') }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: false, features: { warehouse: { enabled: true }, quartermaster: { enabled: true } }, governmentsEnabled: false }) }));
vi.mock('../components/views/warehouse/modals/WhAdjustStockDialog', () => ({ default: capture('WhAdjustStockDialog') }));
vi.mock('../components/views/warehouse/modals/WhTransferStockDialog', () => ({ default: capture('WhTransferStockDialog') }));
vi.mock('../components/views/warehouse/modals/WhWithdrawalRequestDialog', () => ({ default: capture('WhWithdrawalRequestDialog') }));
vi.mock('../components/views/warehouse/modals/WhCatalogEditDialog', () => ({ default: capture('WhCatalogEditDialog') }));
vi.mock('../components/views/warehouse/modals/WhStockCreateDialog', () => ({ default: capture('WhStockCreateDialog') }));

const QuartermasterView = (await import('../components/views/quartermaster/QuartermasterView')).default;
const WarehouseView = (await import('../components/views/warehouse/WarehouseView')).default;
const { SubsetWatchContext } = await import('../contexts/useWatchSubset');

const place = (id: number, name: string, archivedAt: string | null = null): OrgPlace => ({
    id, organizationId: 'org-1', name, type: 'hangar', parentId: null, description: null, sortOrder: 0,
    createdAt: '', updatedAt: '', archivedAt, usage: { stockRows: 0, qmItems: 0, openIssuances: 0, openRequests: 0, openKitAsks: 0, openStockAsks: 0 },
});

const OVERVIEW = { totalItems: 0, distinctSkus: 0, itemsOnIssue: 0, overdueCount: 0, pendingRequests: 0, recentIssuances: [] };

function qmState(over: Record<string, unknown> = {}) {
    return {
        qmOverview: OVERVIEW, qmCatalog: [], qmIssuances: [], qmMemberRecords: [], qmLowStock: [],
        refreshQuartermaster: vi.fn(async () => {}),
        refreshQmIssuances: vi.fn(async () => {}),
        places: [], placesStatus: 'ready', placesArchivedCount: 0,
        refreshPlaces: vi.fn(async (_o?: { includeArchived?: boolean }) => {}),
        ...over,
    };
}

const QM_MANAGER = ['qm:view', 'qm:manage', 'org:places:view', 'org:places:manage'];

beforeEach(() => {
    h.props = {};
    h.perms = new Set(QM_MANAGER);
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async (action: string) => (action === 'warehouse:get_overview' ? { openRequestCount: 0 } : []));
});

const FIRST_RUN = 'Nothing in the armoury yet.';
const loaded = async () => { await waitFor(() => expect(screen.queryByText(FIRST_RUN) ?? screen.queryByTestId('armoury-head')).not.toBeNull()); };
const line = (id: number, locationId: number | null) => ({
    id, organizationId: 'org-1', catalogId: null, customName: 'Medkit', locationId, location: locationId ? { id: locationId, name: 'Main Hangar', type: 'hangar' } : undefined,
    condition: 'pristine', acquiredAt: '', notes: null, isArchived: false, quantityOnHand: 3, quantityOnIssue: 0, lastCountedAt: null, createdAt: '', updatedAt: '',
});

// The first run is the armoury's own, on the same rule: never had a place (active OR archived) and no stock.
describe('Quartermaster — first run keys on "never had a place"', () => {
    it('a brand new org sees the first-run screen, with the first-place button for a places manager', async () => {
        h.qm = qmState();
        render(<QuartermasterView />);
        await loaded();
        expect(screen.getByText(FIRST_RUN)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /Add your first place/ }));
        expect(screen.getByTestId('stub-PlaceFormModal')).toBeInTheDocument();
    });

    it('an org whose places are ALL archived keeps its armoury', async () => {
        h.qm = qmState({ places: [], placesArchivedCount: 2 });
        render(<QuartermasterView />);
        await loaded();
        expect(screen.queryByText(FIRST_RUN)).not.toBeInTheDocument();
        expect(screen.getByTestId('armoury-head')).toBeInTheDocument();
    });

    it('an unknown place list is never first run', async () => {
        h.qm = qmState({ placesStatus: 'error' });
        render(<QuartermasterView />);
        await loaded();
        expect(screen.queryByText(FIRST_RUN)).not.toBeInTheDocument();
    });

    it('an org with stock but no place keeps its armoury', async () => {
        h.qm = qmState();
        h.rpcAction.mockImplementation(async (action: string) => (action === 'qm:list_inventory' ? [line(1, null)] : []));
        render(<QuartermasterView />);
        await loaded();
        expect(screen.queryByText(FIRST_RUN)).not.toBeInTheDocument();
    });

    it('a places manager who is not a QM manager still gets the first-place button', async () => {
        // warehouse:manage + qm:view: org:places:manage by the ladder, but no qm:manage.
        h.perms = new Set(['qm:view', 'org:places:view', 'org:places:manage']);
        h.qm = qmState();
        render(<QuartermasterView />);
        await loaded();
        expect(screen.getByRole('button', { name: /Add your first place/ })).toBeInTheDocument();
    });

    it('the first-place button is on org:places:manage, hidden without it', async () => {
        h.perms = new Set(['qm:view', 'org:places:view']);
        h.qm = qmState();
        render(<QuartermasterView />);
        await loaded();
        expect(screen.getByText(FIRST_RUN)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Add your first place/ })).not.toBeInTheDocument();
    });
});

describe('Quartermaster — places wiring', () => {
    it('reads the places on mount (with archived ones for a manager), never asking for usage', async () => {
        h.qm = qmState({ places: [place(1, 'Main Hangar')] });
        render(<QuartermasterView />);
        await loaded();
        // Explicit false: the usage scan is Logistics › Places', and leaving it stops the scan.
        expect(h.qm.refreshPlaces).toHaveBeenCalledWith({ includeArchived: true, withUsage: false });
    });

    it('the first-run form reloads the places without usage', async () => {
        h.qm = qmState();
        render(<QuartermasterView />);
        await loaded();
        fireEvent.click(screen.getByRole('button', { name: /Add your first place/ }));
        (h.qm.refreshPlaces as ReturnType<typeof vi.fn>).mockClear();
        act(() => { (h.props.PlaceFormModal as { onSaved: () => void }).onSaved(); });
        expect(h.qm.refreshPlaces).toHaveBeenCalledWith({ includeArchived: true, withUsage: false });
    });

    it('Add stock gets the place list\'s status and a retry that reloads without usage', async () => {
        h.qm = qmState({ places: [place(1, 'Main Hangar')], placesStatus: 'error' });
        render(<QuartermasterView />);
        await loaded();
        fireEvent.click(screen.getByRole('button', { name: /Add stock/ }));
        const modal = h.props.CreateInventoryModal as { placesStatus: string; onRetryPlaces: () => unknown };
        expect(modal.placesStatus).toBe('error');
        (h.qm.refreshPlaces as ReturnType<typeof vi.fn>).mockClear();
        act(() => { void modal.onRetryPlaces(); });
        expect(h.qm.refreshPlaces).toHaveBeenCalledWith({ includeArchived: true, withUsage: false });
    });
});

describe('Warehouse — places wiring', () => {
    const WH_MANAGER = ['warehouse:view', 'warehouse:manage', 'org:places:view', 'org:places:manage'];

    it('reads the org places, never the old RPC list', async () => {
        h.perms = new Set(WH_MANAGER);
        h.qm = qmState({ places: [place(1, 'Main Hangar')] });
        render(<WarehouseView />);
        await waitFor(() => expect(h.qm.refreshPlaces).toHaveBeenCalledWith({ includeArchived: true, withUsage: false }));
        expect(h.rpcAction).not.toHaveBeenCalledWith('warehouse:list_locations', expect.anything());
        expect((h.props.StockPage.places as OrgPlace[]).map(p => p.id)).toEqual([1]);
    });

    it('each page is its own view key: Catalogue mounts the catalogue alone, and no places panel anywhere', async () => {
        h.perms = new Set(WH_MANAGER);
        h.qm = qmState({ places: [place(1, 'Main Hangar')] });
        render(<WarehouseView page="catalogue" />);
        await waitFor(() => expect(screen.getByTestId('stub-CataloguePage')).toBeInTheDocument());
        expect(screen.queryByTestId('stub-StockPage')).not.toBeInTheDocument();
        expect(screen.queryByText(/Places/)).not.toBeInTheDocument();
    });

    it('a transfer gets the ACTIVE place ids once the list is known, and null before', async () => {
        h.perms = new Set(WH_MANAGER);
        h.qm = qmState({ places: [place(1, 'Main Hangar'), place(2, 'Old', '2026-09-10T00:00:00Z')] });
        const { unmount } = render(<WarehouseView />);
        await waitFor(() => expect(h.props.WhTransferStockDialog).toBeDefined());
        expect([...(h.props.WhTransferStockDialog.activePlaceIds as Set<number>)]).toEqual([1]);
        unmount();

        h.props = {};
        h.qm = qmState({ places: [], placesStatus: 'idle' });
        render(<WarehouseView />);
        await waitFor(() => expect(h.props.WhTransferStockDialog).toBeDefined());
        expect(h.props.WhTransferStockDialog.activePlaceIds).toBeNull();
        expect(h.props.WhStockCreateDialog.locationsLoading).toBe(true);
    });
});

// Each lazy screen holds a watch on the subsets it shows while it is mounted (a signal re-reads them only then).
describe('the lazy subsets each screen watches', () => {
    const watching = () => {
        const held = new Map<string, number>();
        const watch = vi.fn((subset: string) => {
            held.set(subset, (held.get(subset) ?? 0) + 1);
            return () => { held.set(subset, (held.get(subset) ?? 0) - 1); };
        });
        const heldNow = () => [...held].filter(([, n]) => n > 0).map(([k]) => k).sort();
        return { watch, heldNow };
    };

    it('Quartermaster watches its bundle and the places while open, and lets both go when it leaves', async () => {
        h.qm = qmState();
        const w = watching();
        const view = render(<SubsetWatchContext value={w.watch}><QuartermasterView /></SubsetWatchContext>);
        await loaded();
        expect(w.heldNow()).toEqual(['places', 'quartermaster']);
        view.unmount();
        expect(w.heldNow()).toEqual([]);
    });

    it('Warehouse watches its bundle and the places while open, and lets both go when it leaves', async () => {
        h.perms = new Set(['warehouse:view', 'warehouse:manage', 'org:places:view', 'org:places:manage']);
        h.qm = qmState({ places: [place(1, 'Main Hangar')] });
        const w = watching();
        const view = render(<SubsetWatchContext value={w.watch}><WarehouseView /></SubsetWatchContext>);
        await waitFor(() => expect(h.props.StockPage).toBeDefined());
        expect(w.heldNow()).toEqual(['places', 'warehouse']);
        view.unmount();
        expect(w.heldNow()).toEqual([]);
    });

    it('a viewer who may not read the places holds no watch on them', async () => {
        h.perms = new Set(['qm:view']);
        h.qm = qmState();
        const w = watching();
        render(<SubsetWatchContext value={w.watch}><QuartermasterView /></SubsetWatchContext>);
        await loaded();
        expect(w.heldNow()).toEqual(['quartermaster']);
    });
});
