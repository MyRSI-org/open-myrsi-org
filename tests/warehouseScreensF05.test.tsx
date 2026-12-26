import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import type { QmLocation, WarehouseCatalogItem, WarehouseStock } from '../types';

/**
 * Rendered with the real components and mocked contexts.
 *   - Delete shows on an empty stock line only (a line holding units always has history, which
 *     the server refuses to delete), and its confirm says what it does, once;
 *   - a stock action does not re-read the places, and every Warehouse places read asks for no
 *     usage counts (only the places panel reads those);
 *   - a failed places load in New Stock says so and offers a retry, and so does a failed
 *     destinations load in Transfer;
 *   - the Marketplace listing form never makes a stock link: an edit of a linked listing shows
 *     that link and the choice to drop it, and reads no places.
 *   - the copy that sits beside "Places" says "place".
 */

type PlacesOpts = { includeArchived?: boolean; withUsage?: boolean };

const h = vi.hoisted(() => ({
    rpcAction: vi.fn(async (_action: string, _payload?: Record<string, unknown>): Promise<unknown> => []),
    addToast: vi.fn(),
    confirm: vi.fn(async (_opts: Record<string, unknown>): Promise<boolean> => false),
    orgMeta: { features: { warehouse: { enabled: true } } } as Record<string, unknown>,
    perms: new Set<string>(),
    warehouse: {
        // The bundle's read answers the lengths of the bundle in place, as WarehouseProvider's does.
        refreshWarehouse: vi.fn(async () => ({ stock: 0, requests: 0, catalog: 0 })),
        warehouseCatalog: [] as unknown[],
        warehouseStock: [] as unknown[],
        warehouseRequests: [] as unknown[],
    },
    qm: {} as Record<string, unknown>,
}));

// The date formatter the mocked AuthContext hands out: one stable function (a hook returns the same object each render).
const fmtStub = vi.hoisted(() => Object.assign((iso: string) => iso, { date: (iso: string) => iso, time: (iso: string) => iso, prefs: {} }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpcAction, orgMeta: h.orgMeta }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/WarehouseContext', () => ({ useWarehouse: () => h.warehouse }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ hasPermission: (p: string) => h.perms.has(p), currentUser: { id: 1 } }),
    useFormatDate: () => fmtStub,
}));
// The v16 screens ask the view gate and read the ledger's first page for the week's figure.
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: false, features: h.orgMeta.features, governmentsEnabled: false }) }));
vi.mock('../components/views/logistics/logisticsReads', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../components/views/logistics/logisticsReads')>()),
    fetchMovements: vi.fn(async () => ({ rows: [], next: null, windowDays: 30, kinds: ['commodity'] })),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: null }) }));
vi.mock('../contexts/QuartermasterContext', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../contexts/QuartermasterContext')>()),
    useQuartermaster: () => h.qm,
}));

const WarehouseView = (await import('../components/views/warehouse/WarehouseView')).default;
const WhStockCreateDialog = (await import('../components/views/warehouse/modals/WhStockCreateDialog')).default;
const WhTransferStockDialog = (await import('../components/views/warehouse/modals/WhTransferStockDialog')).default;
const CatalogueItemEditor = (await import('../components/views/warehouse/catalogue/CatalogueItemEditor')).default;
const { default: ListingEditSection } = await import('../components/views/marketplace/listings/ListingEditSection');
const HowItWorksNotes = (await import('./helpers/howItWorksAll')).default;

const loc = (id: number, name: string, archivedAt: string | null = null): QmLocation => ({
    id, organizationId: 'org-1', name, type: 'hangar', parentId: null, description: null,
    sortOrder: 0, createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z', archivedAt,
});

const catalog = (id: number, name: string): WarehouseCatalogItem => ({
    id, organizationId: 'org-1', name, category: 'refined', qualityLabel: null, unit: 'SCU',
    description: null, archivedAt: null, createdAt: '', updatedAt: '',
});

const stock = (id: number, name: string, place: { id: number; name: string } | null, onHand: number, reserved = 0): WarehouseStock => ({
    id, organizationId: 'org-1', catalogId: id + 100, catalog: catalog(id + 100, name),
    locationId: place?.id ?? 0,
    location: place ? { id: place.id, name: place.name, type: 'hangar' } : undefined,
    notes: null, quantityOnHand: onHand, quantityReserved: reserved, createdAt: '', updatedAt: '',
});

const MAIN = { id: 1, name: 'Main Hangar' };
const DEPOT = { id: 9, name: 'Old Depot' };

const WH_MANAGER = ['warehouse:view', 'warehouse:manage', 'org:places:view', 'org:places:manage'];

let stockRows: WarehouseStock[] = [];
/** The v16 Stock page reads the lines from WarehouseContext (kept live by realtime), and the overview counts them. */
const setStock = (rows: WarehouseStock[]) => { stockRows = rows; h.warehouse.warehouseStock = rows; };

function qmState(over: Record<string, unknown> = {}) {
    return {
        places: [loc(1, 'Main Hangar')],
        placesStatus: 'ready',
        refreshPlaces: vi.fn(async (_o?: PlacesOpts) => {}),
        ...over,
    };
}

const callsTo = (action: string) => h.rpcAction.mock.calls.filter(c => c[0] === action).length;
const optionTexts = (select: HTMLElement) => within(select).getAllByRole('option').map(o => o.textContent);

beforeEach(() => {
    h.perms = new Set(WH_MANAGER);
    h.qm = qmState();
    h.warehouse.refreshWarehouse = vi.fn(async () => ({ stock: h.warehouse.warehouseStock.length, requests: h.warehouse.warehouseRequests.length, catalog: h.warehouse.warehouseCatalog.length }));
    h.warehouse.warehouseCatalog = [catalog(150, 'Agricium')];
    h.warehouse.warehouseStock = [];
    h.warehouse.warehouseRequests = [];
    h.orgMeta = { features: { warehouse: { enabled: true } } };
    stockRows = [];
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async (action: string) => {
        if (action === 'warehouse:get_overview') return { totalStocks: stockRows.length, totalOnHand: 0, totalReserved: 0, lowStockCount: 0, openRequestCount: 0 };
        if (action === 'warehouse:list_stock') return stockRows;
        if (action === 'warehouse:count_stock') return stockRows.length;
        return null;
    });
    h.addToast.mockClear();
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => false);
});

// ---------------------------------------------------------------------------
// The Stock page keeps every rule here. A line's acts sit in its row menu; Delete is offered on an empty line only
// and its confirm says what it does, once.
const openMenu = async (name: string) => fireEvent.click(await screen.findByRole('button', { name: `More for ${name}` }));
const menuItems = () => screen.getAllByRole('menuitem').map((m) => m.textContent);

describe('Warehouse stock lines (a line with history is never deleted)', () => {
    it('Delete shows on an empty line only: a line holding or reserving units has history', async () => {
        setStock([stock(60, 'Agricium', MAIN, 0, 0)]);
        const { unmount } = render(<WarehouseView />);
        await openMenu('Agricium');
        expect(menuItems()).toContain('Delete line');
        unmount();
        for (const line of [stock(61, 'Quantanium', MAIN, 10, 0), stock(62, 'Laranite', MAIN, 0, 2)]) {
            setStock([line]);
            const r = render(<WarehouseView />);
            await openMenu(line.catalog?.name ?? '');
            expect(menuItems()).not.toContain('Delete line');
            r.unmount();
        }
    });

    it('the delete confirm says what it does, once, and a declined confirm deletes nothing', async () => {
        setStock([stock(60, 'Agricium', MAIN, 0, 0)]);
        render(<WarehouseView />);
        await openMenu('Agricium');
        fireEvent.click(screen.getByRole('menuitem', { name: 'Delete line' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Delete Agricium at Main Hangar?',
            message: 'Nothing was ever held on this line.',
        }));
        expect(callsTo('warehouse:delete_stock')).toBe(0);
    });

    it('a line with no place is titled without one', async () => {
        setStock([stock(60, 'Agricium', null, 0, 0)]);
        render(<WarehouseView />);
        expect(await screen.findByText('No place')).toBeInTheDocument();
        await openMenu('Agricium');
        fireEvent.click(screen.getByRole('menuitem', { name: 'Delete line' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete Agricium?' })));
    });

    it('the server refusal lands as the toast description', async () => {
        setStock([stock(60, 'Agricium', MAIN, 0, 0)]);
        h.confirm.mockImplementation(async () => true);
        const inner = h.rpcAction.getMockImplementation();
        h.rpcAction.mockImplementation(async (action: string, payload?: Record<string, unknown>) => {
            if (action === 'warehouse:delete_stock') throw new Error("This stock line has history, so it can't be deleted.");
            return inner?.(action, payload);
        });
        render(<WarehouseView />);
        await openMenu('Agricium');
        fireEvent.click(screen.getByRole('menuitem', { name: 'Delete line' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith("Couldn't delete the line", null, '',
            { variant: 'error', description: "This stock line has history, so it can't be deleted." }));
    });
});

// ---------------------------------------------------------------------------
describe('Warehouse places reads (no usage scan off the places panel)', () => {
    it('the mount reads the places without usage (a manager asks for archived ones too)', async () => {
        render(<WarehouseView />);
        await waitFor(() => expect(h.qm.refreshPlaces).toHaveBeenCalledWith({ includeArchived: true, withUsage: false }));
    });

    it('a viewer who cannot manage places reads active ones, still without usage', async () => {
        h.perms = new Set(['warehouse:view', 'org:places:view']);
        render(<WarehouseView />);
        await waitFor(() => expect(h.qm.refreshPlaces).toHaveBeenCalledWith({ includeArchived: false, withUsage: false }));
    });

    it('a stock action refreshes the stock and never re-reads the places', async () => {
        setStock([stock(60, 'Agricium', MAIN, 0, 0)]);
        h.confirm.mockImplementation(async () => true);
        render(<WarehouseView />);
        await openMenu('Agricium');
        await waitFor(() => expect(h.qm.refreshPlaces).toHaveBeenCalledTimes(1));
        const warehouseReadsBefore = (h.warehouse.refreshWarehouse as ReturnType<typeof vi.fn>).mock.calls.length;
        fireEvent.click(screen.getByRole('menuitem', { name: 'Delete line' }));
        await waitFor(() => expect(callsTo('warehouse:delete_stock')).toBe(1));
        await waitFor(() => expect((h.warehouse.refreshWarehouse as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(warehouseReadsBefore));
        expect(h.qm.refreshPlaces).toHaveBeenCalledTimes(1);
    });
});

// ---------------------------------------------------------------------------
describe('New Stock: a failed places load is not "no places"', () => {
    const noop = () => {};

    it('WarehouseView passes the failed status and a retry that reads without usage', async () => {
        h.qm = qmState({ places: [], placesStatus: 'error' });
        render(<WarehouseView />);
        await waitFor(() => expect(h.qm.refreshPlaces).toHaveBeenCalledTimes(1));
        fireEvent.click((await screen.findAllByRole('button', { name: /Add stock/ }))[0]);
        expect(await screen.findByText("Places didn't load.")).toBeInTheDocument();
        expect(screen.queryByText('No places yet. Add one in Logistics › Places.')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(h.qm.refreshPlaces).toHaveBeenCalledTimes(2));
        expect(h.qm.refreshPlaces).toHaveBeenLastCalledWith({ includeArchived: true, withUsage: false });
    });


    it('shows the failure with a retry, and loading while the retry is out', async () => {
        let finish: () => void = () => {};
        const retry = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
        render(<WhStockCreateDialog isOpen locations={[]} locationsFailed onRetryLocations={retry} onClose={noop} onSubmitted={noop} />);
        expect(screen.getByRole('alert')).toHaveTextContent("Places didn't load.");
        expect(screen.queryByText('No places yet. Add one in Logistics › Places.')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(retry).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('option', { name: 'Loading…' })).toBeInTheDocument();
        finish();
        await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled());
    });

    it('a viewer who may not read the places is told nothing about them, never "no places"', () => {
        render(<WhStockCreateDialog isOpen locations={[]} canViewPlaces={false} onClose={noop} onSubmitted={noop} />);
        expect(screen.queryByText('No places yet. Add one in Logistics › Places.')).not.toBeInTheDocument();
        expect(screen.queryByText("Places didn't load.")).not.toBeInTheDocument();
    });

    it('WarehouseView passes what the viewer may read', async () => {
        h.perms = new Set(['warehouse:view', 'warehouse:manage']);
        h.qm = qmState({ places: [], placesStatus: 'idle' });
        render(<WarehouseView />);
        fireEvent.click((await screen.findAllByRole('button', { name: /Add stock/ }))[0]);
        await screen.findByText('Initial quantity');
        expect(screen.queryByText('No places yet. Add one in Logistics › Places.')).not.toBeInTheDocument();
    });

    it('a real empty list keeps its own words', () => {
        render(<WhStockCreateDialog isOpen locations={[]} onClose={noop} onSubmitted={noop} />);
        expect(screen.getByText('No places yet. Add one in Logistics › Places.')).toBeInTheDocument();
        expect(screen.queryByText("Places didn't load.")).not.toBeInTheDocument();
    });

    // 16.0.7: the org keeps one line a commodity at a place, so Add stock on one already there adds to it and says so.
    const addStock = async (answer: Record<string, unknown>, quantity: string, note: string) => {
        h.rpcAction.mockImplementation(async (action: string) => (action === 'warehouse:create_stock' ? answer : action === 'warehouse:search_catalog' ? [{ id: 150, name: 'Agricium', source: 'custom', category: 'refined' }] : {}));
        const { unmount } = render(<WhStockCreateDialog isOpen locations={[loc(1, 'Main Hangar')]} onClose={noop} onSubmitted={noop} />);
        const pick = screen.getByPlaceholderText("Search the org's and the game's commodities");
        fireEvent.focus(pick);
        fireEvent.change(pick, { target: { value: 'Agri' } });
        await waitFor(() => expect(callsTo('warehouse:search_catalog')).toBe(1));
        fireEvent.mouseDown(await screen.findByText('Agricium'));
        fireEvent.change(screen.getByRole('combobox', { name: 'Place' }), { target: { value: '1' } });
        if (quantity) fireEvent.change(screen.getByRole('spinbutton', { name: /Initial quantity/ }), { target: { value: quantity } });
        if (note) fireEvent.change(screen.getByRole('textbox', { name: 'Notes' }), { target: { value: note } });
        fireEvent.click(screen.getByRole('button', { name: 'Create' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledTimes(1));
        const [words, , , options] = h.addToast.mock.calls[0] as [string, unknown, unknown, { variant?: string; description?: string } | undefined];
        const adjusts = h.rpcAction.mock.calls.filter((c) => c[0] === 'warehouse:adjust_stock').map((c) => c[1]);
        unmount(); h.addToast.mockClear(); h.rpcAction.mockClear();
        return { words, options, adjusts };
    };

    it('a line already there takes the quantity as a restock, and says so; a note it did not take is said', async () => {
        const held = { id: 61, notes: 'Top shelf', quantityOnHand: 40, consolidated: true };
        const added = await addStock(held, '200', '');
        expect(added).toMatchObject({ words: 'Added to the line already there', options: { variant: 'success' }, adjusts: [{ stockId: 61, delta: 200, reason: 'restock' }] });
        expect((await addStock(held, '200', 'Top shelf')).options?.description).toBeUndefined();
        expect((await addStock(held, '200', 'Bottom shelf')).options).toMatchObject({ variant: 'warning', description: 'Your note was not saved.' });
        const none = await addStock(held, '', '');
        expect(none).toMatchObject({ words: 'That line is already there', options: { description: 'This place already keeps that commodity. Nothing was added.' }, adjusts: [] });
        expect(await addStock({ id: 70, notes: null }, '200', 'x')).toMatchObject({ words: 'Stock created', adjusts: [{ stockId: 70, delta: 200, reason: 'initial' }] });
    });

    it('a quantity whose answer was lost is never added twice: the second press sends it only if the line has not moved', async () => {
        const press = async (after: number, note = '') => {
            let creates = 0;
            let adjusts = 0;
            h.addToast.mockClear();
            h.rpcAction.mockImplementation(async (action: string) => {
                if (action === 'warehouse:search_catalog') return [{ id: 150, name: 'Agricium', source: 'custom', category: 'refined' }];
                if (action === 'warehouse:create_stock') { creates += 1; return creates === 1 ? { id: 70, notes: 'Top shelf', quantityOnHand: 0, consolidated: true } : { id: 70, notes: 'Top shelf', quantityOnHand: after, consolidated: true }; }
                if (action === 'warehouse:adjust_stock') { adjusts += 1; if (adjusts === 1) throw new Error('Failed to fetch'); }
                return {};
            });
            const { unmount } = render(<WhStockCreateDialog isOpen locations={[loc(1, 'Main Hangar')]} onClose={noop} onSubmitted={noop} />);
            const pick = screen.getByPlaceholderText("Search the org's and the game's commodities");
            fireEvent.focus(pick);
            fireEvent.change(pick, { target: { value: 'Agri' } });
            fireEvent.mouseDown(await screen.findByText('Agricium'));
            fireEvent.change(screen.getByRole('combobox', { name: 'Place' }), { target: { value: '1' } });
            fireEvent.change(screen.getByRole('spinbutton', { name: /Initial quantity/ }), { target: { value: '200' } });
            if (note) fireEvent.change(screen.getByRole('textbox', { name: 'Notes' }), { target: { value: note } });
            fireEvent.click(screen.getByRole('button', { name: 'Create' }));
            await waitFor(() => expect(adjusts).toBe(1));
            await waitFor(() => expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled());
            fireEvent.click(screen.getByRole('button', { name: 'Create' }));
            await waitFor(() => expect(h.addToast).toHaveBeenCalledTimes(1));
            unmount();
            return { adjusts, words: h.addToast.mock.calls[0][0] as string, said: (h.addToast.mock.calls[0][3] as { description?: string }).description ?? '' };
        };
        expect(await press(200)).toMatchObject({ adjusts: 1, words: 'That line now holds 200', said: 'Your first try may have gone through, so nothing more was added. Check the line.' });
        expect((await press(200, 'Bottom shelf')).said).toMatch(/Your note was not saved\.$/);
        expect(await press(0)).toMatchObject({ adjusts: 2, words: 'Added to the line already there' });
    });

    it('a stock line\'s note is on the Stock page, and the form takes no more than 400 characters', async () => {
        setStock([{ ...stock(60, 'Agricium', MAIN, 5), notes: 'Bottom shelf, reserved for the medical wing' }, stock(61, 'Laranite', MAIN, 5)]);
        const { unmount } = render(<WarehouseView />);
        expect(within(await screen.findByTestId('stock-row-60')).getByTestId('stock-note')).toHaveTextContent('Bottom shelf, reserved for the medical wing');
        expect(within(screen.getByTestId('stock-row-61')).queryByTestId('stock-note')).toBeNull();
        unmount();
        render(<WhStockCreateDialog isOpen locations={[loc(1, 'Main Hangar')]} onClose={noop} onSubmitted={noop} />);
        expect(screen.getByRole('textbox', { name: 'Notes' })).toHaveAttribute('maxlength', '400');
    });

    it('is titled for places, and the place field is labelled', () => {
        render(<WhStockCreateDialog isOpen locations={[loc(1, 'Main Hangar')]} onClose={noop} onSubmitted={noop} />);
        expect(screen.getByText('Add stock at a place')).toBeInTheDocument();
        expect(optionTexts(screen.getByRole('combobox', { name: 'Place' }))).toEqual(['Select…', 'Main Hangar']);
    });
});

// ---------------------------------------------------------------------------
describe('Transfer: a failed destinations load is not "no other place"', () => {
    const noop = () => {};

    it('says it failed, and Try again reads again', async () => {
        let fail = true;
        h.rpcAction.mockImplementation(async (action: string) => {
            if (action !== 'warehouse:list_stock') return null;
            if (fail) throw new Error('network');
            return [stock(11, 'Agricium', MAIN, 4)];
        });
        render(<WhTransferStockDialog isOpen fromStock={stock(10, 'Agricium', DEPOT, 5)} activePlaceIds={null} onClose={noop} onSubmitted={noop} />);
        expect(await screen.findByText("Destinations didn't load.")).toBeInTheDocument();
        expect(screen.queryByText(/No other place holds this commodity yet/)).not.toBeInTheDocument();

        fail = false;
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        const select = await screen.findByRole('combobox');
        expect(optionTexts(select)).toEqual(['Select a place…', 'Main Hangar (currently 4)']);
        expect(callsTo('warehouse:list_stock')).toBe(2);
        expect(screen.queryByText("Destinations didn't load.")).not.toBeInTheDocument();
    });

    it('an empty answer still says no other place holds it', async () => {
        render(<WhTransferStockDialog isOpen fromStock={stock(10, 'Agricium', DEPOT, 5)} activePlaceIds={null} onClose={noop} onSubmitted={noop} />);
        expect(await screen.findByText(/No other place holds this commodity yet/)).toBeInTheDocument();
        expect(screen.queryByText("Destinations didn't load.")).not.toBeInTheDocument();
    });
});

// ---------------------------------------------------------------------------
describe('Commodity delete copy', () => {
    // Lane 7: a commodity is edited in its row, and Delete is asked there, never a dialog over it.
    it('Delete asks in the row and says what it does; nothing is sent until Yes', () => {
        const item = catalog(150, 'Agricium');
        render(<CatalogueItemEditor item={item} onChanged={() => {}} onClose={() => {}} />);
        fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
        const ask = screen.getByRole('group', { name: 'Delete it?' });
        expect(ask).toHaveTextContent('Removes "Agricium" from the catalogue.');
        expect(h.confirm).not.toHaveBeenCalled();
        expect(callsTo('warehouse:delete_catalog_item')).toBe(0);
    });
});

// ---------------------------------------------------------------------------
describe('Warehouse copy says "place"', () => {
    it('the Stock page: a line moves to another place, and an empty warehouse says so', async () => {
        setStock([stock(61, 'Quantanium', MAIN, 10, 0)]);
        const { unmount } = render(<WarehouseView />);
        await openMenu('Quantanium');
        expect(menuItems()).toContain('Transfer');
        unmount();

        setStock([]);
        render(<WarehouseView />);
        expect(await screen.findByText('No stock held yet.')).toBeInTheDocument();
    });

    it('the first-run screen', async () => {
        h.perms = new Set([...WH_MANAGER, 'warehouse:admin']);
        h.warehouse.warehouseCatalog = [];
        render(<WarehouseView />);
        expect(await screen.findByText('Nothing in the warehouse yet.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Add a commodity' })).toBeInTheDocument();
    });


    it('the field manual says Delete takes an unused line only', () => {
        render(<HowItWorksNotes />);
        const item = screen.getByText('Stock:').closest('li') as HTMLElement;
        expect(item.textContent).toBe('Stock: what each place holds. A warehouse manager can Count or adjust a line with a reason, Transfer stock to another place, or Delete line (unused lines only).');
    });
});

// ---------------------------------------------------------------------------
describe('Marketplace: the listing edit never makes a stock link; it keeps or drops the one it has', () => {
    const PLACES = [loc(1, 'Main Hangar'), loc(9, 'Old Depot', '2026-09-10T00:00:00Z')];
    const placeOf = (t: string | null) => t?.split(' @ ')[1]?.split(' · ')[0] ?? t;
    type Existing = Parameters<typeof ListingEditSection>[0]['row'];
    const send = vi.fn(async (_patch: unknown) => undefined);
    const edit = (row: Existing) => render(<ListingEditSection row={row} categories={[]} send={send} />);
    const linked = (over: Record<string, unknown> = {}) => ({ id: 'l1', kind: 'item', listingType: 'buy', categoryId: 5, title: 'Buy ore', description: null, quantity: 1, priceUec: 0, priceType: 'fixed', location: null, visibility: 'internal', warehouseStockId: 22, considerations: [], ...over }) as unknown as Existing;
    const noLink = () => {
        expect(screen.queryByText(/Source from Warehouse|Deliver to Warehouse/)).toBeNull();
        expect(screen.queryByDisplayValue('Manual (no warehouse link)')).toBeNull();
    };

    beforeEach(() => {
        h.warehouse.warehouseStock = [stock(21, 'Agricium', MAIN, 10), stock(22, 'Agricium', DEPOT, 3)];
        h.qm = qmState({ places: PLACES, placesStatus: 'idle' });
        h.perms = new Set(['org:places:view', 'warehouse:manage']);
    });

    it('an edit of a listing without a link offers none', () => {
        edit(linked({ warehouseStockId: null }));
        noLink();
    });

    it('an edit of a linked listing shows its link and the choice to drop it, nothing else', () => {
        edit(linked());
        const select = screen.getByDisplayValue(/Old Depot/) as HTMLSelectElement;
        expect(select.value).toBe('22');
        expect(optionTexts(select).map(placeOf)).toEqual(['Manual (no warehouse link)', 'Old Depot']);
        expect(h.qm.refreshPlaces).not.toHaveBeenCalled();
    });

    it('a linked listing whose line this tab does not hold still reads linked, never "Manual"', () => {
        h.warehouse.warehouseStock = [];
        edit(linked());
        const select = screen.getByDisplayValue('Linked warehouse line') as HTMLSelectElement;
        expect(select.value).toBe('22');
        expect(optionTexts(select)).toEqual(['Manual (no warehouse link)', 'Linked warehouse line']);
        cleanup();
        // Held, it is the line itself and no stand-in.
        h.warehouse.warehouseStock = [stock(22, 'Agricium', DEPOT, 3)];
        edit(linked());
        expect(screen.queryByText('Linked warehouse line')).toBeNull();
    });

    it('dropping the link sends it as null, alone, as picked; no toast', async () => {
        send.mockClear();
        edit(linked());
        fireEvent.change(screen.getByDisplayValue(/Old Depot/), { target: { value: '' } });
        await waitFor(() => expect(send).toHaveBeenCalledWith({ warehouseStockId: null }));
        expect(send).toHaveBeenCalledTimes(1);
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('Warehouse off: an edit of a linked listing shows no link (it is kept as it is)', () => {
        h.orgMeta.features = { warehouse: { enabled: false } };
        try {
            edit(linked());
            noLink();
        } finally {
            h.orgMeta.features = { warehouse: { enabled: true } };
        }
    });
});
