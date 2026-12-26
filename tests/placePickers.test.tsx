import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent, act } from '@testing-library/react';
import type { OrgPlace, QmLocation, WarehouseStock } from '../types';

/**
 * Every picker offers ACTIVE places only. An archived place leaves every picker; its
 * history keeps its name. Each picker is rendered with a list that holds an archived place
 * (listed FIRST, so a "default to the first place" picker would pick it) and the options
 * are read back. Also pins the "show what holds this place" entry points (a picker opened
 * pre-filtered reads its filter once, at mount) and the stock-row filter used by the
 * transfer dialog and the Marketplace warehouse link.
 */

const h = vi.hoisted(() => ({
    rpcAction: vi.fn(async (_action: string, _payload?: Record<string, unknown>): Promise<unknown> => []),
    addToast: vi.fn(),
    confirm: vi.fn(async () => true),
    orgMeta: { features: { warehouse: { enabled: true } } } as Record<string, unknown>,
    warehouseStock: [] as unknown[],
    perms: new Set<string>(['org:places:view']),
    qm: { places: [] as unknown[], placesStatus: 'ready', placesArchivedCount: 0, refreshPlaces: vi.fn(async () => {}) },
    qmPlace: null as number | null,
    openQuartermaster: vi.fn(),
}));

// The date formatter the mocked AuthContext hands out: one stable function (a hook returns the same object each render).
const fmtStub = vi.hoisted(() => Object.assign((iso: string) => iso, { date: (iso: string) => iso, time: (iso: string) => iso, prefs: {} }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpcAction, orgMeta: h.orgMeta }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/WarehouseContext', () => ({ useWarehouse: () => ({ warehouseRequests: [], warehouseCatalog: [], warehouseStock: h.warehouseStock }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ hasPermission: (p: string) => h.perms.has(p), currentUser: { id: 1 } }),
    useFormatDate: () => fmtStub,
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn(), qmPlace: h.qmPlace, openQuartermaster: h.openQuartermaster }) }));
vi.mock('../components/views/quartermaster/qmReads', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../components/views/quartermaster/qmReads')>()),
    fetchShelf: vi.fn(async (place: number) => ({ placeId: place, lines: [], meta: { cap: 1000, returned: 0, saturated: false, oldestIncludedAt: null } })),
}));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: false, features: h.orgMeta.features, governmentsEnabled: false }) }));
vi.mock('../components/views/logistics/logisticsReads', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../components/views/logistics/logisticsReads')>()),
    fetchMovements: vi.fn(async () => ({ rows: [], next: null, windowDays: 30, kinds: ['commodity'] })),
}));
vi.mock('../contexts/QuartermasterContext', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../contexts/QuartermasterContext')>()),
    useQuartermaster: () => h.qm,
}));

const CreateInventoryModal = (await import('../components/views/quartermaster/CreateInventoryModal')).default;
const ArmouryPage = (await import('../components/views/quartermaster/armoury/ArmouryPage')).default;
const StockPage = (await import('../components/views/warehouse/stock/StockPage')).default;
const WhStockCreateDialog = (await import('../components/views/warehouse/modals/WhStockCreateDialog')).default;
const WhTransferStockDialog = (await import('../components/views/warehouse/modals/WhTransferStockDialog')).default;
const { stockAtLivePlaces, isQmFirstRun, placeDescendants } = await import('../components/views/places/placeHelpers');

const loc = (id: number, name: string, archivedAt: string | null = null): QmLocation => ({
    id, organizationId: 'org-1', name, type: 'hangar', parentId: null, description: null,
    sortOrder: 0, createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z', archivedAt,
});

// Archived FIRST: a picker that defaulted to locations[0] would land on it.
const PLACES: QmLocation[] = [loc(9, 'Old Depot', '2026-09-10T00:00:00Z'), loc(1, 'Main Hangar'), loc(2, 'Bay 2')];

const optionTexts = (select: HTMLElement) => within(select).getAllByRole('option').map(o => o.textContent);

const stock = (id: number, locationId: number, name: string): WarehouseStock => ({
    id, organizationId: 'org-1', catalogId: 50, locationId,
    catalog: { id: 50, organizationId: 'org-1', name: 'Agricium', category: 'refined', qualityLabel: null, unit: 'SCU', description: null, archivedAt: null, createdAt: '', updatedAt: '' } as unknown as WarehouseStock['catalog'],
    location: { id: locationId, name, type: 'hangar' },
    notes: null, quantityOnHand: 10, quantityReserved: 0, createdAt: '', updatedAt: '',
});

beforeEach(() => {
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async (action: string) => {
        if (action === 'qm:count_inventory' || action === 'warehouse:count_stock') return 0;
        if (action === 'qm:list_inventory_facets') return {};
        return [];
    });
    h.addToast.mockClear();
});

describe('Quartermaster pickers', () => {
    it('Add Stock offers active places only and defaults to the first ACTIVE one', () => {
        render(<CreateInventoryModal locations={PLACES} onClose={() => {}} onSubmitted={() => {}} />);
        const select = screen.getByRole('combobox', { name: 'Place' });
        expect(optionTexts(select)).toEqual(['unassigned', 'Main Hangar', 'Bay 2']);
        expect((select as HTMLSelectElement).value).toBe('1');
    });

    // Place is the kit FilterBar's round facet (Every place is its unset choice); it offers active places only.
    const armoury = () => {
        const noop = () => {};
        const can = { view: true, request: false, manage: false, admin: false, viewPlaces: true, managePlaces: false };
        const actions = { issue: noop, returnOne: noop, returnMany: noop, writeOff: noop, decline: noop, adjust: noop, remove: noop, editLine: noop, movePart: noop, ask: noop, setLevel: async () => undefined, createStock: noop, addPlace: noop };
        const mine = { state: { status: 'loading' as const }, reload: noop };
        return render(<ArmouryPage can={can} actions={actions} rev={0} waiting={null} mine={mine} header={() => null} tabs={() => null} />);
    };
    it('the armoury place facet offers active places only', async () => {
        h.qm = { ...h.qm, places: PLACES };
        h.qmPlace = null;
        armoury();
        fireEvent.click(await screen.findByRole('button', { name: /^Place / }));
        const menu = screen.getByRole('menu', { name: 'Place' });
        expect(within(menu).getAllByRole('menuitemradio').map((b) => b.querySelector('span')?.textContent)).toEqual(['Every place', 'Bay 2', 'Main Hangar']);
        expect(h.rpcAction).toHaveBeenCalledWith('qm:list_inventory', expect.objectContaining({ locationId: null }));
    });

    it('the armoury opens at a place when asked (Places › Open in the armoury)', async () => {
        h.qm = { ...h.qm, places: PLACES };
        h.qmPlace = 2;
        armoury();
        expect(await screen.findByRole('button', { name: 'Place Bay 2' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Clear Place' })).toBeInTheDocument();
        h.qmPlace = null;
    });
});

describe('Warehouse pickers', () => {
    const noop = () => {};
    // The Stock page reads the lines from the warehouse bundle; its place filter names the places that hold a line (an
    // archived place keeps no picker, and holds nothing: an archive is refused while a line holds units).
    const data = (rows: WarehouseStock[]) => ({
        status: 'ok' as const, overview: null, catalog: [], stock: rows, requests: [], stockCut: false, reload: noop,
    });
    const can = { view: true, request: false, manage: false, admin: false };
    const actions = { adjust: noop, transfer: noop, withdraw: noop, createStock: noop, addCommodity: noop, importExport: noop, deleteStock: noop };

    it('the place filter offers the places holding a line, and a pick narrows the table to it', async () => {
        render(<StockPage data={data([stock(11, 1, 'Main Hangar'), stock(13, 2, 'Bay 2')])} can={can} actions={actions} places={PLACES} waiting={null} />);
        // Place is a round facet on the kit FilterBar.
        fireEvent.click(screen.getByRole('button', { name: /^Place / }));
        const filter = screen.getByRole('menu', { name: 'Place' });
        expect(within(filter).getAllByRole('menuitemradio').map((b) => b.querySelector('span')?.textContent)).toEqual(['Every place', 'Bay 2', 'Main Hangar']);
        expect(screen.getAllByTestId(/^stock-row-/)).toHaveLength(2);
        fireEvent.click(within(filter).getByRole('menuitemradio', { name: /Bay 2/ }));
        await waitFor(() => expect(screen.getAllByTestId(/^stock-row-/)).toHaveLength(1));
        expect(screen.getByTestId('stock-row-13')).toBeInTheDocument();
    });

    it('New Stock offers active places only, from the list it is given (no RPC of its own)', () => {
        render(<WhStockCreateDialog isOpen locations={PLACES} onClose={noop} onSubmitted={noop} />);
        const select = screen.getAllByRole('combobox').find(el => within(el).queryByText('Main Hangar'));
        expect(select).toBeDefined();
        expect(optionTexts(select as HTMLElement)).toEqual(['Select…', 'Main Hangar', 'Bay 2']);
        expect(h.rpcAction).not.toHaveBeenCalledWith('warehouse:list_locations', expect.anything());
    });

    it('New Stock says so when there is no active place, and shows loading while the list loads', () => {
        const { unmount } = render(<WhStockCreateDialog isOpen locations={[loc(9, 'Old Depot', '2026-09-10T00:00:00Z')]} onClose={noop} onSubmitted={noop} />);
        expect(screen.getByText('No places yet. Add one in Logistics › Places.')).toBeInTheDocument();
        unmount();
        render(<WhStockCreateDialog isOpen locations={[]} locationsLoading onClose={noop} onSubmitted={noop} />);
        expect(screen.getByRole('option', { name: 'Loading…' })).toBeInTheDocument();
    });

    it('a transfer never offers a destination at an archived place', async () => {
        h.rpcAction.mockImplementation(async () => [stock(11, 1, 'Main Hangar'), stock(12, 9, 'Old Depot'), stock(13, 2, 'Bay 2')]);
        const from = stock(10, 2, 'Bay 2');
        render(<WhTransferStockDialog isOpen fromStock={{ ...from, id: 10 }} activePlaceIds={new Set([1, 2])} onClose={noop} onSubmitted={noop} />);
        const select = await screen.findByRole('combobox');
        expect(optionTexts(select)).toEqual(['Select a place…', 'Main Hangar (currently 10)', 'Bay 2 (currently 10)']);
    });

    it('a transfer hides nothing while the place list is unknown', async () => {
        h.rpcAction.mockImplementation(async () => [stock(11, 1, 'Main Hangar'), stock(12, 9, 'Old Depot')]);
        render(<WhTransferStockDialog isOpen fromStock={stock(10, 2, 'Bay 2')} activePlaceIds={null} onClose={noop} onSubmitted={noop} />);
        const select = await screen.findByRole('combobox');
        expect(optionTexts(select)).toEqual(['Select a place…', 'Main Hangar (currently 10)', 'Old Depot (currently 10)']);
    });
});

// The Marketplace warehouse-link picker (only a BUY link hides stock at an archived place)
// is pinned in tests/warehouseScreensF05.test.tsx.

describe('place helpers', () => {
    it('stockAtLivePlaces keeps rows at active places, keeps the chosen row, and hides nothing when unknown', () => {
        const rows = [{ id: 1, locationId: 1 }, { id: 2, locationId: 9 }, { id: 3, locationId: 9 }];
        expect(stockAtLivePlaces(rows, new Set([1])).map(r => r.id)).toEqual([1]);
        expect(stockAtLivePlaces(rows, new Set([1]), 3).map(r => r.id)).toEqual([1, 3]);
        expect(stockAtLivePlaces(rows, null).map(r => r.id)).toEqual([1, 2, 3]);
    });

    it('QM first run: never with an archived place, never with stock, never on an unknown list', () => {
        const base = { placesStatus: 'ready' as const, activeCount: 0, archivedCount: 0, totalItems: 0 };
        expect(isQmFirstRun(base)).toBe(true);
        // An org whose places are ALL archived keeps its tabs.
        expect(isQmFirstRun({ ...base, archivedCount: 2 })).toBe(false);
        expect(isQmFirstRun({ ...base, activeCount: 1 })).toBe(false);
        expect(isQmFirstRun({ ...base, totalItems: 5 })).toBe(false);
        expect(isQmFirstRun({ ...base, placesStatus: 'idle' })).toBe(false);
        expect(isQmFirstRun({ ...base, placesStatus: 'error' })).toBe(false);
    });

    it('placeDescendants walks every level and survives a cycle in bad data', () => {
        const tree: Pick<OrgPlace, 'id' | 'parentId'>[] = [
            { id: 1, parentId: null }, { id: 2, parentId: 1 }, { id: 3, parentId: 2 }, { id: 4, parentId: null },
            { id: 5, parentId: 6 }, { id: 6, parentId: 5 },
        ];
        expect([...placeDescendants(tree, 1)].sort()).toEqual([2, 3]);
        expect([...placeDescendants(tree, 4)]).toEqual([]);
        expect([...placeDescendants(tree, 5)]).toEqual([6]);
    });
});

// A kit level edits in the armoury's opened row on Enter or leaving it, never a dialog with Save.
describe('a kit level in its row', () => {
    it('Set a level opens in the row; Enter sends the parsed level through the page\'s write; a bad one is said and never sent', async () => {
        h.qm = { ...h.qm, places: PLACES };
        h.qmPlace = 2;
        h.rpcAction.mockImplementation(async (action: string) => (action === 'qm:list_inventory' ? [{
            id: 71, organizationId: 'org-1', catalogId: 9, customName: null, catalog: { name: 'Medpen', category: 'consumable' }, locationId: 2,
            location: { name: 'Bay 2' }, condition: 'pristine', quantityOnHand: 5, quantityOnIssue: 0, isArchived: false, lastCountedAt: null,
        }] : []));
        const setLevel = vi.fn(async () => null);
        const noop = () => {};
        const can = { view: true, request: false, manage: true, admin: false, viewPlaces: true, managePlaces: false };
        const actions = { issue: noop, returnOne: noop, returnMany: noop, writeOff: noop, decline: noop, adjust: noop, remove: noop, editLine: noop, movePart: noop, ask: noop, setLevel, createStock: noop, addPlace: noop };
        render(<ArmouryPage can={can} actions={actions} rev={0} waiting={null} mine={{ state: { status: 'loading' as const }, reload: noop }} header={() => null} tabs={() => null} />);
        fireEvent.click(await screen.findByRole('button', { name: 'More for Medpen' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Set a level' }));
        const editor = screen.getByRole('group', { name: 'Level of Medpen' });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(within(editor).queryByRole('button', { name: 'Save' })).toBeNull();
        const input = within(editor).getByTestId('kit-level-input');
        fireEvent.change(input, { target: { value: '0' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(within(editor).getByText('A whole number from 1 to 1,000,000.')).toBeInTheDocument();
        expect(setLevel).not.toHaveBeenCalled();
        fireEvent.change(input, { target: { value: '4' } });
        await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
        expect(setLevel).toHaveBeenCalledWith(expect.objectContaining({ placeId: 2, catalogId: 9, name: 'Medpen' }), 4);
        h.qmPlace = null;
    });
});
