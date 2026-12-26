import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent, act } from '@testing-library/react';
import type { BlueprintRequest, LogisticsMovementRow, WarehouseRequest, WarehouseStock } from '../types';
import type { RowNumberParse } from '../components/views/logistics/RowNumberEditor';

/**
 * Warehouse and Blueprints on the Logistics roof, and one page bar across Logistics. Pins.
 *   - the PageBar's section links (additive: a bar without links is the bar it was);
 *   - Warehouse's rules (1h figures over SCU lines only, a withdrawal's facts, the part amount the server clamps too);
 *   - every control on its own permission, hidden never greyed; a Client and a switched-off Warehouse never reach it;
 *   - A failed read says Unavailable (never an empty warehouse, never 0), Blueprints' reads are strict.
 *   - Blueprints' acts mirror the dispatcher (manage alone never releases or cancels), and its realtime relay re-reads.
 */

const isObjLike = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const landedBundle = vi.hoisted(() => () => ({ stock: h.wh.stock.length, requests: h.wh.requests.length, catalog: h.wh.catalog.length }));
const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    features: {} as Record<string, unknown>,
    isClient: false,
    viewer: { id: 1, name: 'D. Okonkwo' } as Record<string, unknown>,
    rpc: vi.fn(async (_a: string, _p?: Record<string, unknown>): Promise<unknown> => null),
    setActiveView: vi.fn(),
    storeItem: null as string | null,
    openStoreItem: vi.fn(),
    replaceStoreItem: vi.fn(),
    confirm: vi.fn(async () => true),
    addToast: vi.fn(),
    // The bundle's read answers the lengths of the bundle in place, as WarehouseProvider's does (the page's verdict reads them).
    wh: { catalog: [] as unknown[], stock: [] as unknown[], requests: [] as unknown[], refresh: vi.fn(async () => landedBundle()) },
    movements: vi.fn(async (_k: unknown, _c: unknown): Promise<unknown> => ({ rows: [], next: null, windowDays: 30, kinds: ['commodity'] })),
}));

// The date formatter the mocked AuthContext hands out: one stable function (a hook returns the same object each render).
const fmtStub = vi.hoisted(() => Object.assign((iso: string) => iso, { date: (iso: string) => iso, time: (iso: string) => iso, prefs: {} }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => fmtStub,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { features: h.features } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: h.setActiveView, storeItem: h.storeItem, openStoreItem: h.openStoreItem, replaceStoreItem: h.replaceStoreItem }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/DataCoreContext', () => ({ REALTIME_RECONNECTED_EVENT: 'app:realtime:reconnected', STAFF_JOIN_PERMS: ['operations:view', 'warehouse:view', 'qm:view'] }));
vi.mock('../contexts/WarehouseContext', () => ({
    useWarehouse: () => ({ refreshWarehouse: h.wh.refresh, warehouseCatalog: h.wh.catalog, warehouseStock: h.wh.stock, warehouseRequests: h.wh.requests }),
}));
vi.mock('../contexts/QuartermasterContext', () => ({
    activePlaces: (ps: Array<{ archivedAt?: string | null }>) => ps.filter((p) => !p.archivedAt),
    useQuartermaster: () => ({ places: [], placesStatus: 'ready', placesArchivedCount: 0, refreshPlaces: async () => undefined }),
}));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: h.isClient, features: h.features, governmentsEnabled: false }),
}));
vi.mock('../components/views/logistics/logisticsReads', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../components/views/logistics/logisticsReads')>()),
    fetchMovements: (k: unknown, c: unknown) => h.movements(k, c),
    fetchEra: async () => ({ current: { number: 3, name: 'Alpha', startedAt: '2026-01-01T00:00:00Z' }, eras: [] }),
}));

const PageBar = (await import('../components/shared/ui/surface/PageBar')).default;
const M = await import('../components/views/warehouse/warehouseModel');
const B = await import('../components/views/blueprints/blueprintsModel');
const WarehouseView = (await import('../components/views/warehouse/WarehouseView')).default;
const RowNumberEditor = (await import('../components/views/logistics/RowNumberEditor')).default;
const BlueprintsView = (await import('../components/views/blueprints/BlueprintsView')).default;
const StockPage = (await import('../components/views/warehouse/stock/StockPage')).default;
const { canOpenView } = await import('../lib/viewGates');
const { isStaffEvent } = await import('../lib/db/common');
const { STAFF_CHANNEL_EVENTS } = await vi.importActual<typeof import('../contexts/DataCoreContext')>('../contexts/DataCoreContext');

const ON = { quartermaster: { enabled: true }, warehouse: { enabled: true }, blueprints: { enabled: true, client_visible: true } };
const MANAGER = ['warehouse:view', 'warehouse:manage', 'warehouse:admin', 'org:places:view'];
const MEMBER = ['warehouse:view', 'warehouse:request', 'blueprint:view', 'blueprint:request'];

const cat = (id: number, name: string, unit = 'SCU', price: number | null = null, catalogue: Record<string, unknown> | null = null) => ({
    id, organizationId: 'o', name, category: 'refined', qualityLabel: null, unit, description: null, archivedAt: null,
    pricePerUnitUec: price, platformCommodityId: catalogue ? id + 100 : null, catalogue, createdAt: '', updatedAt: '',
});
const stock = (id: number, held: number, level: number | null, c = cat(id, `C${id}`), reserved = 0, place = 1): WarehouseStock => ({
    id, organizationId: 'o', catalogId: c.id, catalog: c as WarehouseStock['catalog'], locationId: place, location: { id: place, name: `Bay ${place}`, type: 'hangar' },
    notes: null, quantityOnHand: held, quantityReserved: reserved, minLevel: level, lastCountedAt: null, createdAt: '', updatedAt: '',
});
const ask = (id: string, s: WarehouseStock, qty: number, x: Partial<WarehouseRequest> = {}): WarehouseRequest => ({
    id, organizationId: 'o', stockId: s.id, stock: { id: s.id, catalogId: s.catalogId, catalog: { id: s.catalogId, name: s.catalog?.name ?? '', category: 'refined', qualityLabel: null, unit: s.catalog?.unit ?? 'SCU' }, location: s.location, quantityOnHand: s.quantityOnHand },
    requestedByUserId: 9, requestedBy: { id: 9, name: 'T. Halloran', avatarUrl: null }, requestedQuantity: qty, reasonCategory: 'sale', reasonNotes: null,
    status: 'pending', approvedByUserId: null, approvedAt: null, approvedQuantity: null, fulfilledMovementId: null, fulfilledAt: null, denialReason: null,
    createdAt: '2026-10-03T00:00:00Z', updatedAt: '', ...x,
});
const overview = (stocks: number, open: number) => ({ totalStocks: stocks, totalOnHand: 0, totalReserved: 0, lowStockCount: 0, openRequestCount: open });

beforeEach(() => {
    h.storeItem = null;
    h.openStoreItem.mockReset();
    h.replaceStoreItem.mockReset();
    h.perms = new Set(MANAGER);
    h.features = ON;
    h.isClient = false;
    h.viewer = { id: 1, name: 'D. Okonkwo' };
    h.wh.catalog = [cat(1, 'Agricium')];
    h.wh.stock = [];
    h.wh.requests = [];
    h.rpc.mockReset();
    h.rpc.mockImplementation(async (a: string) => (a === 'warehouse:get_overview' ? overview(h.wh.stock.length, h.wh.requests.length) : null));
    h.setActiveView.mockClear();
    h.addToast.mockClear();
    h.movements.mockClear();
});

// ── The page bar ─────────────────────────────────────────────────────────────────────────────────────────────────
describe('PageBar: the record page\'s bar, crumbs only', () => {
    it('crumbs only: a phone hides the first and keeps its way back on the glyph, the page you are on is the h1', () => {
        const back = vi.fn();
        render(<PageBar icon="fa-truck-ramp-box" crumbs={[{ label: 'Logistics', onClick: back, hideNarrow: true }, { label: 'Q-Record · M. Sovik' }]} meta="4 places" />);
        expect(screen.getAllByRole('navigation').map((n) => n.getAttribute('aria-label'))).toEqual(['Breadcrumb']);
        expect(screen.getByText('Q-Record · M. Sovik')).toHaveAttribute('aria-current', 'page');
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Q-Record · M\. Sovik$/);
        const crumb = screen.getAllByRole('button', { name: 'Logistics' });
        expect(crumb.map((b) => b.closest('li')?.className.includes('max-md:hidden'))).toContain(true);
        fireEvent.click(crumb[0]);
        expect(back).toHaveBeenCalled();
        expect(screen.getByText('4 places')).toHaveClass('flex-none');
    });

    it('it wraps, and no links row can be drawn', () => {
        render(<PageBar icon="fa-vault" crumbs={[{ label: 'Treasury' }]} meta="Append-only" />);
        expect(document.querySelector('[data-page-bar]')).toHaveClass('flex-wrap');
        expect(document.querySelector('[data-page-bar-links]')).toBeNull();
    });
});

// ── Warehouse rules ──────────────────────────────────────────────────────────────────────────────────────────────
describe('Warehouse rules (1h, 1i)', () => {
    it('sums SCU over SCU lines only, prices only where set, and flags only what is held and illegal', () => {
        const s = M.stockSummary([
            stock(1, 1240, 3000, cat(1, 'Agricium', 'SCU', 27200, { illegal: false })),
            stock(2, 40, null, cat(2, 'Widow', 'SCU', null, { illegal: true })),
            stock(3, 12, 20, cat(3, 'Crates', 'crates', 5)),
            stock(4, 0, 10, cat(4, 'Laranite', 'SCU', null, { illegal: true })),
        ]);
        expect(s.heldScu).toBe(1280);
        expect(s.priced).toBe(2);
        expect(s.value).toBe(1240 * 27200 + 60);
        expect(s.flagged).toBe(1);
        expect(s.belowLevel).toBe(3);
        expect(s.levelled).toBe(3);
    });

    it('reads worst first: the flagged line, then the furthest under its level; no level is never short', () => {
        const order = M.sortStock([stock(1, 900, 1000), stock(2, 10, null), stock(3, 100, 1000), stock(4, 5, null, cat(4, 'W', 'SCU', null, { illegal: true }))]);
        expect(order.map((s) => s.id)).toEqual([4, 3, 1, 2]);
        expect(M.isBelowLevel(stock(5, 0, null))).toBe(false);
    });

    it('a withdrawal says what it leaves, under the level or below zero, and what it is worth only when priced', () => {
        const line = stock(1, 1240, 1000, cat(1, 'Agricium', 'SCU', 27200));
        expect(M.withdrawalFacts(ask('a', line, 2000), line)).toMatchObject({ leaves: -760, underLevel: true, worth: 54_400_000, onHand: 1240 });
        expect(M.withdrawalFacts(ask('b', line, 100), line)).toMatchObject({ leaves: 1140, underLevel: false });
        const unpriced = stock(2, 50, null);
        expect(M.withdrawalFacts(ask('c', unpriced, 10), unpriced).worth).toBeNull();
    });

    it('a part amount is a whole number from 1 to the ask; a level from 1 to 100,000,000 or empty', () => {
        expect(M.partAmount('600', 1000)).toBe(600);
        for (const bad of ['0', '1001', '2.5', '-3', '', 'ten']) expect(M.partAmount(bad, 1000)).toBeNull();
        expect(M.levelInput('3,000')).toEqual({ ok: true, value: 3000 });
        expect(M.levelInput('')).toEqual({ ok: true, value: null });
        expect(M.levelInput('0').ok).toBe(false);
    });

    it('the requester reads the part approved and why, or why it was declined', () => {
        const line = stock(1, 1000, null);
        expect(M.decisionLine(ask('a', line, 1000, { status: 'approved', approvedQuantity: 600, approvalReason: 'Keeping 400.' }))).toBe('600 SCU of 1,000 approved: Keeping 400.');
        expect(M.decisionLine(ask('b', line, 1000, { status: 'denied', denialReason: 'Below level.' }))).toBe('Declined: Below level.');
        expect(M.decisionLine(ask('c', line, 1000, { status: 'approved', approvedQuantity: 1000 }))).toBeNull();
    });

    it('moved this week: a transfer counts once, era entries never, and a full page inside the week is a floor', () => {
        const now = Date.parse('2026-10-05T12:00:00Z');
        const row = (id: number, reason: string, delta: number, daysAgo: number): LogisticsMovementRow => ({
            kind: 'commodity', id: `commodity:${id}`, at: new Date(now - daysAgo * 86_400_000).toISOString(), reason, delta, itemName: 'A', unit: 'SCU',
            actor: { id: id % 2, name: 'x' }, party: null, place: null, eraId: null,
        });
        const rows = [row(1, 'transfer_out', -800, 0), row(2, 'transfer_in', 800, 0), row(3, 'restock', 100, 1), row(4, 'era_wipe', -50, 1), row(5, 'loss', -10, 9)];
        expect(M.weekMoved(rows, now, 50)).toEqual({ scu: 900, movements: 2, people: 1, partial: false });
        expect(M.weekMoved(rows.slice(0, 3), now, 3).partial).toBe(true);
    });
});

// ── Gates ────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('Warehouse gates: hidden, never greyed; a Client and a switched-off Warehouse never reach it', () => {
    it('a Client is never let in, and every Warehouse page key refuses one', async () => {
        h.isClient = true;
        h.perms = new Set([...MANAGER, 'warehouse:request']);
        render(<WarehouseView />);
        expect(screen.getByText("This page isn't available.")).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalled();
        const ctx = { hasPermission: () => true, isClient: true, features: ON, governmentsEnabled: false };
        for (const v of ['warehouse', 'warehouse-withdrawals', 'warehouse-catalogue', 'warehouse-movements', 'logistics', 'blueprints-registry', 'blueprints-craftable']) {
            expect(canOpenView(v, ctx as never), v).toBe(false);
        }
    });

    it('Warehouse switched off (or Logistics off) closes every Warehouse page', () => {
        h.features = { ...ON, warehouse: { enabled: false } };
        render(<WarehouseView page="withdrawals" />);
        expect(screen.getByText("This page isn't available.")).toBeInTheDocument();
        const ctx = (features: Record<string, unknown>) => ({ hasPermission: () => true, isClient: false, features, governmentsEnabled: false });
        expect(canOpenView('warehouse-catalogue', ctx({ ...ON, logistics: { enabled: false } }) as never)).toBe(false);
        expect(canOpenView('warehouse-catalogue', ctx(ON) as never)).toBe(true);
    });

    it('a member who asks for stock gets Withdraw and nothing a manager has', async () => {
        h.perms = new Set(MEMBER);
        h.wh.stock = [stock(1, 100, 50), stock(2, 0, null)];
        render(<WarehouseView />);
        await screen.findByTestId('stock-row-1');
        expect(within(screen.getByTestId('stock-row-1')).getByRole('button', { name: /Withdraw/ })).toBeInTheDocument();
        expect(within(screen.getByTestId('stock-row-2')).queryByRole('button', { name: /Withdraw/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /More for/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /Add stock/ })).toBeNull();
        expect(document.querySelector('button[disabled]')).toBeNull();
    });

    it('a manager who may not ask has no Withdraw; Set a level is the manager\'s, Edit commodity the admin\'s', async () => {
        h.perms = new Set(['warehouse:view', 'warehouse:manage']);
        h.wh.stock = [stock(1, 100, 50)];
        render(<WarehouseView />);
        fireEvent.click(await screen.findByRole('button', { name: 'More for C1' }));
        const items = screen.getAllByRole('menuitem').map((m) => m.textContent);
        expect(items).toContain('Change the level');
        expect(items).not.toContain('Edit commodity');
        expect(screen.queryByRole('button', { name: /Withdraw C1/ })).toBeNull();
    });

    it('a member sees their own asks and never the decision queue', async () => {
        h.perms = new Set(MEMBER);
        const line = stock(1, 100, null);
        h.wh.stock = [line];
        h.wh.requests = [ask('a', line, 10, { requestedByUserId: 1 })];
        const closedMeta = { cap: 25, returned: 1, saturated: false, oldestIncludedAt: null };
        h.rpc.mockImplementation(async (a: string, p?: Record<string, unknown>) => (a === 'warehouse:get_overview' ? overview(1, 1)
            : a === 'warehouse:list_withdrawals' && p?.paged === true && p.mine === true
                ? (p.cursor ? { rows: [ask('c2', line, 3, { requestedByUserId: 1, status: 'cancelled' })], next: null, meta: closedMeta }
                    : { rows: [ask('c1', line, 4, { requestedByUserId: 1, status: 'fulfilled' })], next: { before: '2026-10-01T10:00:00.000Z', beforeId: '00000000-0000-4000-8000-0000000000c1' }, meta: closedMeta })
                : null));
        render(<WarehouseView page="withdrawals" />);
        await screen.findByTestId('ask-a');
        expect(screen.queryByRole('button', { name: /^Needs you/ })).toBeNull();
        expect(screen.queryByTestId('decision-card')).toBeNull();
        // Their closed asks are the server's closed page of their own (the session's member, never an id sent), a page at a time
        // with the Pager, never one window of 200 with no way past it.
        expect(await screen.findByTestId('ask-c1')).toBeInTheDocument();
        expect(h.rpc).toHaveBeenCalledWith('warehouse:list_withdrawals', { paged: true, limit: 25, mine: true });
        expect(h.rpc.mock.calls.some(([a, p]) => a === 'warehouse:list_withdrawals' && isObjLike(p) && 'requesterUserId' in p)).toBe(false);
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Your closed asks pages' })).getByRole('button', { name: 'Older' }));
        expect(await screen.findByTestId('ask-c2')).toBeInTheDocument();
        expect(screen.getByTestId('ask-a')).toBeInTheDocument();
    });
});

// ── The decision ─────────────────────────────────────────────────────────────────────────────────────────────────
describe('Withdrawals: approve, approve part of it (clamped), decline with a reason', () => {
    const setup = (onHand: number, qty: number) => {
        const line = stock(1, onHand, 100, cat(1, 'Agricium', 'SCU', 10));
        h.wh.stock = [line];
        h.wh.requests = [ask('w1', line, qty)];
    };

    it('the oldest ask leads; Approve is hidden when the shelf cannot cover it, and the part form opens instead', async () => {
        setup(1240, 2000);
        render(<WarehouseView page="withdrawals" />);
        const card = await screen.findByTestId('decision-card');
        expect(within(card).getByTestId('decision-leaves')).toHaveTextContent('−760 SCU · short');
        expect(within(card).queryByRole('button', { name: 'Approve' })).toBeNull();
        // The shelf is a fact in the card (toned), never repeated under the buttons.
        expect(within(card).getByText('1,240 SCU')).toHaveClass('text-warn');
        expect(within(card).queryByText(/on the shelf./)).toBeNull();
    });

    it('a part above the ask is refused before it is sent; a part with a reason sends both', async () => {
        setup(5000, 2000);
        render(<WarehouseView page="withdrawals" />);
        fireEvent.click(await screen.findByRole('button', { name: 'Approve part of it' }));
        fireEvent.change(screen.getByTestId('part-amount'), { target: { value: '2500' } });
        // Grouped as typed; the act stays shut until an amount below the ask and a reason are both in.
        expect(screen.getByTestId('part-amount')).toHaveValue('2,500');
        expect(await screen.findByText('A whole number from 1 to 2,000.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Approve part' })).toBeDisabled();
        fireEvent.submit(screen.getByTestId('part-form'));
        expect(h.rpc).not.toHaveBeenCalledWith('warehouse:approve_withdrawal', expect.anything());
        expect(screen.queryByText(/Required/i)).toBeNull();
        fireEvent.change(screen.getByTestId('part-amount'), { target: { value: '800' } });
        fireEvent.change(screen.getByTestId('part-reason'), { target: { value: 'Keeping the rest for the refinery.' } });
        await act(async () => { fireEvent.submit(screen.getByTestId('part-form')); });
        expect(h.rpc).toHaveBeenCalledWith('warehouse:approve_withdrawal', { requestId: 'w1', approvedQuantity: 800, reason: 'Keeping the rest for the refinery.' });
    });

    it('decline needs a reason the requester reads', async () => {
        setup(5000, 100);
        render(<WarehouseView page="withdrawals" />);
        fireEvent.click(await screen.findByRole('button', { name: 'Decline with a reason' }));
        const form = screen.getByTestId('decline-form');
        fireEvent.submit(form);
        expect(await within(form).findByText('Say why.')).toBeInTheDocument();
        fireEvent.change(within(form).getByRole('textbox'), { target: { value: 'Below level until the haul.' } });
        await act(async () => { fireEvent.submit(form); });
        expect(h.rpc).toHaveBeenCalledWith('warehouse:deny_withdrawal', { requestId: 'w1', denialReason: 'Below level until the haul.' });
    });
});

describe('Unavailable is never drawn as an empty warehouse or a 0', () => {
    it('a failed overview says Unavailable with Try again, and no figure', async () => {
        h.rpc.mockImplementation(async () => { throw new Error('down'); });
        render(<WarehouseView />);
        expect(await screen.findByText("Couldn't read the warehouse.")).toBeInTheDocument();
        expect(screen.queryByTestId('stock-figures')).toBeNull();
        expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    });

    it('a bundle that came back without the lines the overview counts is a failed read, not "no stock"', async () => {
        h.wh.stock = [];
        h.rpc.mockImplementation(async (a: string) => (a === 'warehouse:get_overview' ? overview(5, 0) : null));
        render(<WarehouseView />);
        expect(await screen.findByText("Couldn't read the warehouse.")).toBeInTheDocument();
        expect(screen.queryByText('No stock held yet.')).toBeNull();
    });

    it('a stock read cut at its cap says how many of how many, and every figure over it is a floor', async () => {
        const lines = [stock(1, 10, 20, cat(1, 'Agricium', 'SCU', 5, { illegal: true })), stock(2, 5, null)];
        render(<StockPage data={{ status: 'ok', overview: { ...overview(1200, 0), catalogueCount: 2 }, catalog: [], stock: lines, requests: [], stockCut: true, reload: vi.fn() }} can={{ view: true, request: false, manage: false, admin: false }} actions={{} as never} places={[]} waiting={null} />);
        expect(await screen.findByText('Showing 2 of 1,200 lines.')).toBeInTheDocument();
        const figures = screen.getByTestId('stock-figures');
        expect(figures).toHaveTextContent('15+SCU');
        expect(figures).toHaveTextContent('across 2+ commodities');
        expect(figures).toHaveTextContent('of 2+ have a price set');
        expect(within(screen.getByTestId('stock-look')).getByText('1+')).toBeInTheDocument();
    });

    it('only a read that filled its cap is cut: a short list against a stale aggregate is the whole of it', async () => {
        h.wh.stock = [stock(1, 10, null), stock(2, 5, null)];
        h.rpc.mockImplementation(async (a: string) => (a === 'warehouse:get_overview' ? overview(1200, 0) : null));
        render(<WarehouseView />);
        await screen.findByTestId('stock-row-1');
        expect(screen.queryByText(/Showing 2 of/)).toBeNull();
    });

    it('Warehouse › Movements reads commodities alone, and its Reason filter narrows what is loaded', async () => {
        const mk = (id: number, reason: string, note: string | null = null): LogisticsMovementRow => ({
            kind: 'commodity', id: `commodity:${id}`, at: '2026-10-04T10:00:00Z', reason, delta: -5, itemName: 'Agricium', unit: 'SCU',
            actor: { id: 1, name: 'D. Okonkwo' }, party: null, place: { id: 1, name: 'Bay 3' }, eraId: null, lineId: 1, quality: null, note, source: null,
        });
        h.movements.mockImplementation(async () => ({ rows: [mk(1, 'restock', 'Bought at Lorville.'), mk(2, 'loss')], next: null, windowDays: 30, kinds: ['commodity'] }));
        render(<WarehouseView page="movements" />);
        expect(await screen.findByText('Bought at Lorville.')).toBeInTheDocument();
        expect(h.movements).toHaveBeenCalledWith(['commodity'], null);
        // Reason is a round facet on the kit FilterBar (a menu of choices), no longer a select.
        fireEvent.click(screen.getByRole('button', { name: /^Reason / }));
        fireEvent.click(within(screen.getByRole('menu', { name: 'Reason' })).getByRole('menuitemradio', { name: /^Loss/ }));
        expect(screen.queryByText('Bought at Lorville.')).toBeNull();
        expect(within(screen.getByRole('region', { name: 'Movements' })).getByText('Loss')).toBeInTheDocument();
    });
});

// ── Blueprints ───────────────────────────────────────────────────────────────────────────────────────────────────
const craft = (id: number, status: BlueprintRequest['status'], requesterId: number, crafterId: number | null): BlueprintRequest => ({
    id, requesterId, crafterId, blueprintId: null, qmCatalogId: null, itemName: `Item ${id}`, quantity: 1, materialsNote: null, offerPriceUec: null, status,
    claimedAt: null, readyAt: null, deliveredAt: null, completedAt: null, cancelledAt: null, cancelReason: null, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
});

describe('Blueprints (1j): acts mirror the dispatcher, reads are strict, the relay re-reads', () => {
    const can = (perms: string[], isClient = false) => B.blueprintCan({ id: 5, isClient, has: (p) => perms.includes(p) });

    it('manage alone never releases or cancels; a crafter works only their own; a Client never crafts', () => {
        const manageOnly = can(['blueprint:manage']);
        expect(B.craftActs(craft(1, 'claimed', 7, 9), 5, manageOnly)).toEqual([]);
        expect(B.craftActs(craft(1, 'claimed', 7, 9), 5, can(['blueprint:manage', 'blueprint:craft', 'blueprint:request']))).toEqual(['release', 'cancel']);
        expect(B.craftActs(craft(2, 'claimed', 7, 5), 5, can(['blueprint:craft']))).toEqual(['ready', 'release']);
        expect(B.craftActs(craft(3, 'open', 5, null), 5, can(['blueprint:craft', 'blueprint:request']))).toEqual(['cancel']);
        expect(B.craftActs(craft(4, 'delivered', 5, 9), 5, can(['blueprint:request']))).toEqual(['received', 'cancel']);
        expect(can(['blueprint:craft', 'blueprint:manage'], true)).toMatchObject({ craft: false, manage: false, moderateRelease: false });
        expect(B.requestScopes(can(['blueprint:request']))).toEqual(['mine']);
        expect(B.requestScopes(can(['blueprint:request', 'blueprint:manage']))).toEqual(['mine', 'all']);
    });

    it('a member who cannot craft sees no Claim, and the read is strict (a failure says Unavailable)', async () => {
        h.perms = new Set(MEMBER);
        h.rpc.mockImplementation(async (a: string) => (a === 'blueprint:list_requests' ? [craft(1, 'open', 9, null), craft(2, 'claimed', 1, 5)] : null));
        const { unmount } = render(<BlueprintsView />);
        await screen.findByTestId('craft-2');
        expect(h.rpc).toHaveBeenCalledWith('blueprint:list_requests', expect.objectContaining({ strict: true }));
        expect(screen.queryByRole('button', { name: 'Claim it' })).toBeNull();
        expect(screen.queryByRole('button', { name: /Open board/ })).toBeNull();
        unmount();
        h.rpc.mockImplementation(async () => { throw new Error('down'); });
        render(<BlueprintsView />);
        expect(await screen.findByText("Couldn't read the craft requests.")).toBeInTheDocument();
    });

    it('a crafter lands on their bench and claims from the board; the realtime relay re-reads', async () => {
        h.perms = new Set(['blueprint:view', 'blueprint:craft', 'blueprint:request']);
        h.viewer = { id: 5, name: 'K. Arven' };
        h.rpc.mockImplementation(async (a: string) => (a === 'blueprint:list_requests' ? [craft(1, 'open', 9, null), craft(2, 'claimed', 7, 5)] : null));
        render(<BlueprintsView />);
        expect(await screen.findByTestId('craft-2')).toBeInTheDocument();
        expect(screen.getByTestId('craft-headline')).toHaveTextContent('1');
        fireEvent.click(screen.getByRole('button', { name: /Open board/ }));
        fireEvent.click(await screen.findByRole('button', { name: 'Claim it' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('blueprint:claim_request', { requestId: 1 }));
        const reads = () => h.rpc.mock.calls.filter((c) => c[0] === 'blueprint:list_requests').length;
        const before = reads();
        vi.useFakeTimers();
        act(() => { window.dispatchEvent(new CustomEvent(B.BLUEPRINT_SIGNAL)); });
        await act(async () => { vi.advanceTimersByTime(1000); });
        vi.useRealTimers();
        await waitFor(() => expect(reads()).toBeGreaterThan(before));
    });

    it('a Client keeps Craftable and their own requests, never the Registry', async () => {
        h.isClient = true;
        h.perms = new Set(['blueprint:view', 'blueprint:request']);
        h.rpc.mockImplementation(async (a: string) => (a === 'blueprint:list_craftable' ? [{ qmCatalogId: 1, itemName: 'Shotgun', category: null, requestable: true, offeredByYou: false }] : a === 'blueprint:list_requests' ? [] : null));
        render(<BlueprintsView />);
        expect(await screen.findByText('Shotgun')).toBeInTheDocument();
        // A Client's Blueprints is a module header of its own (no other store, no Logistics), its pages as tabs.
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Blueprints$/);
        expect(document.body.textContent).not.toMatch(/Logistics|Quartermaster|Warehouse/);
        expect(screen.queryByRole('navigation', { name: 'Logistics' })).toBeNull();
        const links = screen.getByRole('tablist', { name: 'Blueprints pages' });
        expect(within(links).getAllByRole('tab').map((b) => b.textContent)).toEqual(['Craftable', 'My requests']);
        expect(within(links).getByRole('tab', { name: 'Craftable' })).toHaveAttribute('aria-selected', 'true');
        // A Client never reads Live: the relay that would keep it so rides the staff channel.
        fireEvent.click(within(links).getByRole('tab', { name: 'My requests' }));
        expect(await screen.findByText(/As of/)).toBeInTheDocument();
        expect(screen.queryByText('Registry')).toBeNull();
        expect(h.rpc).not.toHaveBeenCalledWith('blueprint:list_registry', expect.anything());
    });

    it('blueprint_update rides the staff channel, never the one every Client joins', () => {
        expect(isStaffEvent('blueprint_update')).toBe(true);
        expect(STAFF_CHANNEL_EVENTS).toContain('blueprint_update');
    });
});

const L = await import('../components/views/logistics/logisticsModel');
const { bundleMissed } = await import('../components/views/warehouse/useWarehouseData');
const isPrimary = (el: HTMLElement) => el.className.includes('shadow-accent');

describe('One bar, one order, a heading, a way home', () => {
    it('Warehouse\'s page tabs keep one order on every page; the one you are on is selected; Warehouse is the lit section', async () => {
        const order = async (page: 'stock' | 'withdrawals') => {
            const { unmount } = render(<WarehouseView page={page} />);
            const row = await screen.findByRole('tablist', { name: 'Warehouse pages' });
            const labels = within(row).getAllByRole('tab').map((b) => b.textContent?.replace(/\d+$/, ''));
            const current = within(row).getAllByRole('tab').find((b) => b.getAttribute('aria-selected') === 'true')?.textContent;
            // The module is the page's h1; the store is the section row's one current section.
            expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Logistics$/);
            const sections = screen.getByRole('navigation', { name: 'Logistics' });
            expect(sections.querySelector('[data-module-sections] [aria-current="page"]')).toHaveTextContent(/^Warehouse/);
            unmount();
            return { labels, current };
        };
        const stockBar = await order('stock');
        const askBar = await order('withdrawals');
        // Movements is labelled Ledger (one word, one page); its view key is unchanged.
        expect(stockBar.labels).toEqual(['Stock', 'Withdrawals', 'Catalogue', 'Ledger']);
        expect(askBar.labels).toEqual(stockBar.labels);
        expect(stockBar.current).toBe('Stock');
        expect(askBar.current).toMatch(/^Withdrawals/);
    });

    it('PageBar draws the last crumb as the page heading, with or without links', () => {
        render(<PageBar icon="fa-vault" crumbs={[{ label: 'Finances', onClick: vi.fn() }, { label: 'Treasury' }]} />);
        expect(screen.getByRole('heading', { level: 1, name: 'Treasury' })).toBeInTheDocument();
        expect(screen.getByText('Treasury')).toHaveAttribute('aria-current', 'page');
    });

    it('the h1 says the page alone, with nothing added for a screen reader', () => {
        render(<PageBar icon="fa-truck-ramp-box" crumbs={[{ label: 'Logistics', onClick: vi.fn() }, { label: 'New era' }]} />);
        const h1 = screen.getByRole('heading', { level: 1 });
        expect(h1.textContent).toBe('New era');
        expect(h1.querySelector('.sr-only')).toBeNull();
    });

    it('the actions wrap with the crumbs (no links row ever takes their place)', () => {
        const actions = <button type="button">Export</button>;
        render(<PageBar icon="fa-vault" crumbs={[{ label: 'Treasury' }]} actions={actions} />);
        expect(document.querySelector('[data-page-bar-actions]')).not.toHaveClass('max-md:basis-full');
        expect(document.querySelector('[data-page-bar]')).toHaveClass('flex-wrap');
    });

    it('a page the viewer cannot open offers the way home, never a bare line', () => {
        h.isClient = true;
        render(<WarehouseView page="catalogue" />);
        fireEvent.click(screen.getByRole('button', { name: 'Back to Home' }));
        expect(h.setActiveView).toHaveBeenCalledWith('dashboard');
    });
});

describe('The bundle check reads one load, never a live patch against an older overview', () => {
    it('bundleMissed counts the catalogue too', () => {
        expect(bundleMissed({ totalStocks: 0, openRequestCount: 0, catalogueCount: 3 }, { stock: 0, requests: 0, catalog: 0 })).toBe(true);
        expect(bundleMissed({ totalStocks: 0, openRequestCount: 0, catalogueCount: 0 }, { stock: 0, requests: 0, catalog: 0 })).toBe(false);
        expect(bundleMissed({ totalStocks: 2, openRequestCount: 1, catalogueCount: 1 }, { stock: 2, requests: 1, catalog: 1 })).toBe(false);
    });

    it('deciding the last open ask empties the list without the page going Unavailable', async () => {
        const line = stock(1, 5000, null, cat(1, 'Agricium', 'SCU', 10));
        h.wh.stock = [line];
        h.wh.requests = [ask('w1', line, 100)];
        const { rerender } = render(<WarehouseView page="withdrawals" />);
        await screen.findByTestId('decision-card');
        h.wh.requests = [];
        rerender(<WarehouseView page="withdrawals" />);
        expect(await screen.findByText(/^Nothing waiting./)).toBeInTheDocument();
        expect(screen.queryByText("Couldn't read the withdrawals.")).toBeNull();
    });

    it('a failed bundle in an org with catalogue lines is Unavailable, never the first-run card that invites duplicates', async () => {
        h.wh.catalog = [];
        h.rpc.mockImplementation(async (a: string) => (a === 'warehouse:get_overview' ? { ...overview(0, 0), catalogueCount: 3 } : null));
        render(<WarehouseView />);
        expect(await screen.findByText("Couldn't read the warehouse.")).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Add a commodity/ })).toBeNull();
    });
});

describe('review: withdrawals', () => {
    const setup = (onHand: number, qty: number, x: Partial<WarehouseRequest> = {}) => {
        const line = stock(1, onHand, null, cat(1, 'Agricium', 'SCU', 10));
        h.wh.stock = [line];
        h.wh.requests = [ask('w1', line, qty, x)];
        return line;
    };

    it('another manager decided first: the card says so and claims nothing', async () => {
        setup(5000, 100);
        h.rpc.mockImplementation(async (a: string) => (a === 'warehouse:get_overview' ? overview(1, 1) : a === 'warehouse:approve_withdrawal' ? { applied: false } : null));
        render(<WarehouseView page="withdrawals" />);
        const approve = await screen.findByRole('button', { name: 'Approve' });
        await act(async () => { fireEvent.click(approve); });
        expect(h.addToast).toHaveBeenCalledWith('Already decided', null, '', expect.objectContaining({ variant: 'info' }));
        expect(h.addToast).not.toHaveBeenCalledWith('Approved', expect.anything(), expect.anything(), expect.anything());
    });

    it('v15 one step is kept: a pending ask can be handed over at once', async () => {
        setup(5000, 100);
        h.rpc.mockImplementation(async (a: string) => (a === 'warehouse:get_overview' ? overview(1, 1) : a === 'warehouse:fulfil_withdrawal' ? 'm1' : null));
        render(<WarehouseView page="withdrawals" />);
        const once = await screen.findByRole('button', { name: 'Approve and mark fulfilled' });
        await act(async () => { fireEvent.click(once); });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('warehouse:fulfil_withdrawal', { requestId: 'w1' }));
    });

    it('an approved ask: Mark fulfilled is a quiet act and a manager alone has it; its owner may only cancel', async () => {
        const line = stock(1, 5000, null, cat(1, 'Agricium', 'SCU', 10));
        h.wh.stock = [line];
        h.wh.requests = [ask('w1', line, 100), ask('w2', line, 50, { status: 'approved', approvedAt: '2026-10-04T00:00:00Z', requestedByUserId: 1 })];
        h.perms = new Set([...MANAGER, 'warehouse:request']);
        const { unmount } = render(<WarehouseView page="withdrawals" />);
        const fulfil = within(await screen.findByTestId('ask-w2')).getByRole('button', { name: 'Mark fulfilled' });
        expect(isPrimary(fulfil)).toBe(false);
        expect(screen.getAllByRole('button').filter(isPrimary).map((b) => b.textContent)).toEqual(['Approve']);
        unmount();
        h.perms = new Set(MEMBER);
        render(<WarehouseView page="withdrawals" />);
        const mine = await screen.findByTestId('ask-w2');
        expect(within(mine).queryByRole('button', { name: 'Mark fulfilled' })).toBeNull();
        expect(within(mine).queryByRole('button', { name: 'Decline' })).toBeNull();
        expect(within(mine).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    });

    it('a member page leads with their own figure, and their rows never end in "You"', async () => {
        h.perms = new Set(MEMBER);
        const line = setup(5000, 10, { requestedByUserId: 1 });
        h.rpc.mockImplementation(async (a: string, p?: Record<string, unknown>) => (a === 'warehouse:get_overview' ? overview(1, 1)
            : a === 'warehouse:list_withdrawals' && p?.paged === true
                ? { rows: [ask('old', line, 5, { requestedByUserId: 1, status: 'denied', denialReason: 'Below level.' })], next: null, meta: { cap: 25, returned: 1, saturated: false, oldestIncludedAt: null } }
                : null));
        render(<WarehouseView page="withdrawals" />);
        const head = await screen.findByTestId('withdrawals-head');
        expect(head).toHaveTextContent('1waiting on a decision');
        expect(await screen.findByText('Declined: Below level.')).toBeInTheDocument();
        expect(screen.queryByText(/· You/)).toBeNull();
    });
});

describe('review: stock', () => {
    it('the flagged figure sits on its wash and filters the table to itself', async () => {
        h.wh.stock = [stock(1, 40, null, cat(1, 'Widow', 'SCU', null, { illegal: true })), stock(2, 900, null)];
        render(<WarehouseView />);
        const look = await screen.findByTestId('stock-look');
        expect(look.className).toContain('bg-risk/8');
        fireEvent.click(look);
        expect(look).toHaveAttribute('aria-pressed', 'true');
        await waitFor(() => expect(screen.queryByTestId('stock-row-2')).toBeNull());
        expect(screen.getByTestId('stock-row-1')).toBeInTheDocument();
    });

    it('Withdraw shows only while something is free to give (all of it held for asks is none)', async () => {
        h.perms = new Set(MEMBER);
        h.wh.stock = [stock(1, 100, null, cat(1, 'Agricium'), 100), stock(2, 100, null, cat(2, 'Quantanium'), 40)];
        render(<WarehouseView />);
        await screen.findByTestId('stock-row-1');
        expect(within(screen.getByTestId('stock-row-1')).queryByRole('button', { name: /Withdraw/ })).toBeNull();
        expect(within(screen.getByTestId('stock-row-2')).getByRole('button', { name: /Withdraw/ })).toBeInTheDocument();
    });
});

describe('The catalogue (warehouse:admin acts, one inline act, the not-priced filter)', () => {
    const linked = cat(2, 'Quantanium', 'SCU', 88000, { name: 'Quantanium', sellPerUnitUec: 88000, refinable: true, illegal: false, volatile: true });

    it('a manager without warehouse:admin gets no price, link, edit or add', async () => {
        h.perms = new Set(['warehouse:view', 'warehouse:manage']);
        h.wh.catalog = [cat(1, 'Salvaged RMC'), linked];
        render(<WarehouseView page="catalogue" />);
        await screen.findByTestId('catalogue-row-1');
        expect(screen.queryByRole('button', { name: /More for/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /Link to the catalogue/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /Add a commodity/ })).toBeNull();
    });

    it('an admin links an unlinked line inline; a linked line keeps its acts in the menu', async () => {
        h.wh.catalog = [cat(1, 'Salvaged RMC'), linked];
        render(<WarehouseView page="catalogue" />);
        const org = await screen.findByTestId('catalogue-row-1');
        expect(within(org).getByRole('button', { name: /Link to the catalogue/ })).toBeInTheDocument();
        expect(within(screen.getByTestId('catalogue-row-2')).queryByRole('button', { name: /Link to the catalogue/ })).toBeNull();
        fireEvent.click(within(screen.getByTestId('catalogue-row-2')).getByRole('button', { name: 'More for Quantanium' }));
        expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Change the price', 'Change the link', 'Unlink', 'Edit']);
        expect(screen.getByRole('button', { name: /Add a commodity/ })).toBeInTheDocument();
    });

    it('"not priced" is a warn filter', async () => {
        h.wh.catalog = [cat(1, 'Salvaged RMC'), linked];
        render(<WarehouseView page="catalogue" />);
        const tile = await screen.findByTestId('catalogue-unpriced');
        expect(tile).toHaveTextContent('1 not priced');
        fireEvent.click(tile);
        await waitFor(() => expect(screen.queryByTestId('catalogue-row-2')).toBeNull());
        expect(screen.getByTestId('catalogue-row-1')).toBeInTheDocument();
    });
});

describe('The ledger finds a transfer from either end', () => {
    const mk = (id: number, reason: string, lineId: number, place: string, delta: number): LogisticsMovementRow => ({
        kind: 'commodity', id: `commodity:${id}`, at: '2026-10-04T10:00:00Z', reason, delta, itemName: 'Agricium', unit: 'SCU',
        actor: { id: 1, name: 'D. Okonkwo' }, party: null, place: { id: lineId, name: place }, eraId: null, lineId, quality: null, note: null, source: null,
    });
    const rows = [mk(1, 'transfer_out', 1, 'Bay 1', -800), mk(2, 'transfer_in', 2, 'Bay 3', 800)];

    it('a joined transfer answers to its arrival line and to Transfer in', () => {
        const [joined] = L.pairTransfers(rows);
        expect(joined).toMatchObject({ toLineId: 2, to: { id: 2, name: 'Bay 3' } });
        expect(L.matchesLine(joined, '2')).toBe(true);
        expect(L.matchesLine(joined, '1')).toBe(true);
        expect(L.matchesLine(joined, '3')).toBe(false);
        expect(L.matchesReason(joined, 'transfer_in')).toBe(true);
        const opts = L.ledgerFilterOptions(L.pairTransfers(rows));
        expect(opts.lines.map((o) => o.key).sort()).toEqual(['1', '2']);
        expect(opts.reasons.map((o) => o.key).sort()).toEqual(['transfer_in', 'transfer_out']);
    });

    it('Warehouse › Movements offers the arrival line, finds the transfer under it, and draws no Kind column', async () => {
        h.movements.mockImplementation(async () => ({ rows: [...rows, mk(3, 'restock', 1, 'Bay 1', 100)], next: null, windowDays: 30, kinds: ['commodity'] }));
        render(<WarehouseView page="movements" />);
        const region = await screen.findByRole('region', { name: 'Movements' });
        await within(region).findAllByRole('listitem');
        expect(within(region).queryByText('Commodity')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /^Line / }));
        fireEvent.click(within(screen.getByRole('menu', { name: 'Line' })).getByRole('menuitemradio', { name: /Bay 3/ }));
        await waitFor(() => expect(within(region).getAllByRole('listitem')).toHaveLength(1));
        expect(within(region).getByText(/transferred/i)).toBeInTheDocument();
    });
});

// Part of an armoury line moved writes a `transfer` minus and plus at one instant; the ledger joins them.
describe('5: the ledger joins a kit move', () => {
    const kit = (id: string, delta: number, place: string, at = '2026-12-01T10:00:00Z'): LogisticsMovementRow => ({
        kind: 'kit', id: `kit:${id}`, at, reason: 'transfer', delta, itemName: 'P4-AR', unit: null,
        actor: { id: 1, name: 'D. Okonkwo' }, party: null, place: { id: place === 'Area18' ? 1 : 2, name: place }, eraId: null,
    } as LogisticsMovementRow);

    it('the two halves read as one "Moved" line from the place it left to the place it reached, whichever is listed first', () => {
        for (const rows of [[kit('a', -20, 'Area18'), kit('b', 20, 'Lorville')], [kit('b', 20, 'Lorville'), kit('a', -20, 'Area18')]]) {
            const out = L.pairTransfers(rows);
            expect(out).toHaveLength(1);
            expect(out[0]).toMatchObject({ id: 'kit:a', place: { name: 'Area18' }, to: { name: 'Lorville' } });
            expect(L.movementWhat(out[0])).toBe('Moved 20× P4-AR');
        }
    });

    it('halves of different moves, or a commodity arrival, are never joined to a kit move', () => {
        const rows = [kit('a', -20, 'Area18'), kit('b', 5, 'Lorville'), kit('c', 20, 'Lorville', '2026-12-01T11:00:00Z')];
        expect(L.pairTransfers(rows).map((r) => r.to ?? null)).toEqual([null, null, null]);
        const stock = { ...kit('d', 20, 'Lorville'), kind: 'commodity', reason: 'transfer_in', itemName: 'P4-AR' } as LogisticsMovementRow;
        expect(L.pairTransfers([kit('a', -20, 'Area18'), stock]).map((r) => r.to ?? null)).toEqual([null, null]);
    });
});

describe('review: Blueprints', () => {
    const can = (perms: string[], isClient = false) => B.blueprintCan({ id: 5, isClient, has: (p) => perms.includes(p) });

    it('a member named as a craft crafter keeps their bench without blueprint:craft; never the open board', () => {
        expect(B.requestScopes(can(['blueprint:request', 'blueprint:manage']), true)).toEqual(['craft', 'mine', 'all']);
        expect(B.onBench(craft(1, 'claimed', 7, 5), 5)).toBe(true);
        expect(B.onBench(craft(1, 'completed', 7, 5), 5)).toBe(false);
    });

    it('Live only where the relay reaches: a staff-channel member with blueprint:view; a Client reads As of', () => {
        const has = (perms: string[]) => (p: string) => perms.includes(p);
        expect(B.blueprintsLive(false, has(['blueprint:view', 'warehouse:view']), ['warehouse:view'])).toBe(true);
        expect(B.blueprintsLive(false, has(['blueprint:view']), ['warehouse:view'])).toBe(false);
        expect(B.blueprintsLive(true, has(['blueprint:view', 'warehouse:view']), ['warehouse:view'])).toBe(false);
    });

    it('the bench: one filled act on the page (the oldest), the rest quiet; a ready row takes the ok rule; staff read Live', async () => {
        h.perms = new Set(['blueprint:view', 'blueprint:craft', 'warehouse:view']);
        h.viewer = { id: 5, name: 'K. Arven' };
        h.rpc.mockImplementation(async (a: string) => (a === 'blueprint:list_requests' ? [craft(1, 'claimed', 7, 5), { ...craft(2, 'claimed', 8, 5), createdAt: '2026-10-02T00:00:00Z' }, craft(3, 'ready', 9, 5)] : null));
        render(<BlueprintsView />);
        await screen.findByTestId('craft-2');
        const filled = screen.getAllByRole('button').filter(isPrimary);
        expect(filled).toHaveLength(1);
        expect(within(screen.getByTestId('craft-1')).getByRole('button', { name: 'Mark ready' })).toBe(filled[0]);
        expect(screen.getByTestId('craft-3').className).toContain('var(--sf-ok)');
        expect(screen.getByText('Live')).toBeInTheDocument();
    });

    it('the Registry: Offer is the owner, the menu the owner or a moderator (with blueprint:register); the handle only when it differs', async () => {
        const bp = (id: number, ownerId: number, name: string, handle: string) => ({
            id, ownerId, qmCatalogId: null, itemName: `BP ${id}`, category: null, notes: null, offersCrafting: false, createdAt: '', updatedAt: '',
            owner: { id: ownerId, name, avatarUrl: null, rsiHandle: handle },
        });
        h.rpc.mockImplementation(async (a: string) => (a === 'blueprint:list_registry' ? [bp(1, 1, 'D. Okonkwo', 'DOkonkwo'), bp(2, 9, 'T. Halloran', 'THalloran'), bp(3, 8, 'K. Arven', 'Ghost-7')] : null));
        h.perms = new Set(['blueprint:view', 'blueprint:register']);
        const { unmount } = render(<BlueprintsView page="registry" />);
        const own = await screen.findByTestId('blueprint-1');
        expect(within(own).getByRole('button', { name: 'Offer to craft' })).toBeInTheDocument();
        expect(within(own).getByRole('button', { name: 'More for BP 1' })).toBeInTheDocument();
        expect(within(screen.getByTestId('blueprint-2')).queryByRole('button')).toBeNull();
        expect(within(screen.getByTestId('blueprint-2')).getByText('T. Halloran')).toBeInTheDocument();
        expect(screen.getByTestId('blueprint-3')).toHaveTextContent('K. Arven · Ghost-7');
        unmount();
        h.perms = new Set(['blueprint:view', 'blueprint:register', 'blueprint:manage']);
        const second = render(<BlueprintsView page="registry" />);
        const other = await screen.findByTestId('blueprint-2');
        expect(within(other).queryByRole('button', { name: /Offer to craft/ })).toBeNull();
        expect(within(other).getByRole('button', { name: 'More for BP 2' })).toBeInTheDocument();
        second.unmount();
        h.perms = new Set(['blueprint:view', 'blueprint:manage']);
        render(<BlueprintsView page="registry" />);
        await screen.findByTestId('blueprint-1');
        expect(screen.queryByRole('button', { name: /More for|Offer to craft|Register a blueprint/ })).toBeNull();
    });

    it('the hubs speak the Blueprints page words for a craft', async () => {
        const fs = await import('node:fs');
        for (const f of ['components/views/logistics/hub/OrgHub.tsx', 'components/views/logistics/hub/MemberHub.tsx']) {
            const src = fs.readFileSync(f, 'utf8');
            expect(src, f).toContain("import { CRAFT_WORD } from '../../blueprints/blueprintsModel'");
            expect(src, f).not.toMatch(/'In progress'|'Unclaimed'|"Unclaimed"/);
        }
        expect(B.CRAFT_WORD.claimed).toBe('Claimed');
        expect(B.ownerLine('T. Halloran', 'THalloran')).toBe('T. Halloran');
    });
});

// ── Warehouse and Blueprints, stores on the Logistics module header ──────────────────────────────────────────
describe('The store\'s actions sit in the header; Blueprints is a store too', () => {
    const actionsRow = () => document.querySelector('[data-module-actions]') as HTMLElement;
    const litSection = () => screen.getByRole('navigation', { name: 'Logistics' }).querySelector('[data-module-sections] [aria-current="page"]');

    it('Warehouse Stock: Add stock (warehouse:manage) and Export CSV in the header, never New era (an Overview action)', async () => {
        h.perms = new Set([...MANAGER, 'admin:data:era']);
        h.wh.stock = [stock(1, 40, null)];
        render(<WarehouseView />);
        await screen.findByTestId('stock-row-1');
        expect(within(actionsRow()).getByRole('button', { name: /Add stock/ })).toBeInTheDocument();
        expect(within(actionsRow()).getByRole('button', { name: /Export CSV/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /New era/ })).toBeNull();
        expect(litSection()).toHaveTextContent(/^Warehouse/);
        expect(litSection()?.querySelector('i')).toHaveClass('fa-boxes-stacked');
        // The stock list is the kit FilterBar and Pager.
        expect(screen.getByRole('search', { name: 'Filter the stock' })).toBeInTheDocument();
        expect(screen.getByRole('navigation', { name: 'Stock pages' })).toHaveTextContent(/1 line/);
    });

    it('a member who can only read: no Add stock, still Export CSV', async () => {
        h.perms = new Set(MEMBER);
        h.wh.stock = [stock(1, 40, null)];
        render(<WarehouseView />);
        await screen.findByTestId('stock-row-1');
        expect(screen.queryByRole('button', { name: /Add stock/ })).toBeNull();
        expect(within(actionsRow()).getByRole('button', { name: /Export CSV/ })).toBeInTheDocument();
    });

    it('a member\'s Blueprints: the scroll lit in the Logistics row, its pages as tabs, Register a blueprint in the header on every page', async () => {
        h.perms = new Set(['blueprint:view', 'blueprint:request', 'blueprint:register']);
        h.rpc.mockImplementation(async (a: string) => (a === 'blueprint:list_requests' || a === 'blueprint:list_craftable' || a === 'blueprint:list_registry' ? [] : null));
        for (const page of ['requests', 'craftable', 'registry'] as const) {
            const { unmount } = render(<BlueprintsView page={page} />);
            const tabs = await screen.findByRole('tablist', { name: 'Blueprints pages' });
            expect(within(tabs).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Requests', 'Craftable', 'Registry']);
            expect(within(tabs).getByRole('tab', { selected: true })).toHaveTextContent(page[0].toUpperCase() + page.slice(1));
            expect(litSection()).toHaveTextContent(/^Blueprints/);
            expect(litSection()?.querySelector('i')).toHaveClass('fa-scroll');
            expect(within(actionsRow()).getByTestId('bp-register')).toHaveTextContent('Register a blueprint');
            unmount();
        }
    });

    it('a Client registers nothing and sees no other store', async () => {
        h.isClient = true;
        h.perms = new Set(['blueprint:view', 'blueprint:request', 'blueprint:register']);
        h.rpc.mockImplementation(async (a: string) => (a === 'blueprint:list_craftable' ? [] : null));
        render(<BlueprintsView />);
        await screen.findByRole('tablist', { name: 'Blueprints pages' });
        expect(screen.queryByTestId('bp-register')).toBeNull();
        expect(document.querySelector('[data-module-header] i')).toHaveClass('fa-scroll');
        expect(screen.queryByRole('navigation', { name: 'Logistics' })).toBeNull();
    });
});

// A search's stock row opens the Stock page on its commodity (?view=warehouse&item=<id>): a Commodity facet holds it while
// the stock read holds that commodity, and clearing it opens the page as it is; an id the read does not hold opens the page
// as it is and corrects the address.
describe('the Stock page on the commodity the address names', () => {
    const lines = () => [stock(1, 10, null, cat(1, 'Agricium')), stock(2, 5, null, cat(2, 'Titanium'))];
    const page = () => render(<StockPage data={{ status: 'ok', overview: { ...overview(2, 0), catalogueCount: 2 }, catalog: [], stock: lines(), requests: [], stockCut: false, reload: vi.fn() }} can={{ view: true, request: false, manage: false, admin: false }} actions={{} as never} places={[]} waiting={null} />);

    it('shows that commodity alone, under a Commodity facet naming it', async () => {
        h.storeItem = '2';
        page();
        const table = screen.getByTestId('stock-table');
        expect(within(table).getByText('Titanium')).toBeInTheDocument();
        expect(within(table).queryByText('Agricium')).toBeNull();
        expect(h.openStoreItem).not.toHaveBeenCalled();
        expect(h.replaceStoreItem).not.toHaveBeenCalled();
    });

    it('a commodity the read does not hold opens the page as it is and corrects the address in place (replaced, never a move)', async () => {
        h.storeItem = '99';
        page();
        const table = screen.getByTestId('stock-table');
        expect(within(table).getByText('Agricium')).toBeInTheDocument();
        expect(within(table).getByText('Titanium')).toBeInTheDocument();
        expect(h.replaceStoreItem).toHaveBeenCalledWith('warehouse', null);
        expect(h.openStoreItem).not.toHaveBeenCalled();
    });
});

// The crafting notice lands on its build (?view=blueprints&request=<id>): that request alone, on the scope that holds it, under
// a Request facet; one the read does not hold opens the requests as they are, the address corrected.
describe('the craft requests on the build the address names', () => {
    const crafter = () => {
        h.perms = new Set(['blueprint:view', 'blueprint:craft', 'blueprint:request']);
        h.viewer = { id: 5, name: 'D. Okonkwo' };
        h.rpc.mockImplementation(async (a: string) => (a === 'blueprint:list_requests' ? [craft(1, 'claimed', 7, 5), craft(2, 'open', 9, null), craft(3, 'open', 8, null)] : null));
    };

    it('shows that build alone, on the open board that holds it, named on the bar; clearing the facet opens the board', async () => {
        crafter();
        h.storeItem = '2';
        render(<BlueprintsView />);
        expect(await screen.findByTestId('craft-2')).toBeInTheDocument();
        expect(screen.queryByTestId('craft-1')).toBeNull();
        expect(screen.queryByTestId('craft-3')).toBeNull();
        // The scope's own figure, never the one row: the board holds two.
        expect(screen.getByTestId('craft-headline')).toHaveTextContent('2');
        expect(h.replaceStoreItem).not.toHaveBeenCalled();
        expect(h.openStoreItem).not.toHaveBeenCalled();
    });

    it('a build the read does not hold: the requests as they are, the address corrected in place (replaced, never a move)', async () => {
        crafter();
        h.storeItem = '99';
        render(<BlueprintsView />);
        expect(await screen.findByTestId('craft-1')).toBeInTheDocument();
        await waitFor(() => expect(h.replaceStoreItem).toHaveBeenCalledWith('blueprints', null));
        expect(h.openStoreItem).not.toHaveBeenCalled();
    });
});

// A search's blueprint row opens the Registry on that blueprint (?view=blueprints-registry&blueprint=<id>): the Registry's
// own read for that one id, under a Blueprint facet; an id the read does not answer opens the Registry as it is.
describe('the Registry on the blueprint the address names', () => {
    const bp = (id: number) => ({ id, ownerId: 9, qmCatalogId: null, itemName: `BP ${id}`, category: null, notes: null, offersCrafting: false, createdAt: '', updatedAt: '', owner: { id: 9, name: 'T. Halloran', avatarUrl: null, rsiHandle: 'THalloran' } });

    it('reads that one blueprint by its id and draws it alone, named on the bar', async () => {
        h.storeItem = '12';
        h.perms = new Set(['blueprint:view']);
        h.rpc.mockImplementation(async (a: string, p?: Record<string, unknown>) => (a === 'blueprint:list_registry' ? (p?.blueprintId === 12 ? [bp(12)] : [bp(1), bp(12)]) : null));
        render(<BlueprintsView page="registry" />);
        expect(await screen.findByTestId('blueprint-12')).toBeInTheDocument();
        expect(screen.queryByTestId('blueprint-1')).toBeNull();
        expect(h.rpc).toHaveBeenCalledWith('blueprint:list_registry', { strict: true, blueprintId: 12, limit: 1 });
        expect(h.openStoreItem).not.toHaveBeenCalled();
        expect(h.replaceStoreItem).not.toHaveBeenCalled();
    });

    it('an id the read does not answer: the address is corrected to the Registry as it is, in place (replaced, never a move)', async () => {
        h.storeItem = '77';
        h.perms = new Set(['blueprint:view']);
        h.rpc.mockImplementation(async (a: string, p?: Record<string, unknown>) => (a === 'blueprint:list_registry' ? (p?.blueprintId === 77 ? [] : [bp(1)]) : null));
        render(<BlueprintsView page="registry" />);
        await waitFor(() => expect(h.replaceStoreItem).toHaveBeenCalledWith('blueprints-registry', null));
        expect(h.openStoreItem).not.toHaveBeenCalled();
    });
});

// -----------------------------------------------------------------------------------------------
// A line's level and a catalogue price edit in the opened row, saved on Enter or leaving the field once it parses; no
// dialog, no Save, no toast; a refusal said on the row's save line in the server's words.
// -----------------------------------------------------------------------------------------------
const WhCataloguePage = (await import('../components/views/warehouse/catalogue/CataloguePage')).default;

describe('A level and a price edit in the row', () => {
    const data = (lines: WarehouseStock[], reload = vi.fn()) => ({ status: 'ok' as const, overview: { ...overview(lines.length, 0), catalogueCount: lines.length }, catalog: lines.map((l) => l.catalog), stock: lines, requests: [], stockCut: false, reload });
    const manage = { view: true, request: false, manage: true, admin: true };
    beforeEach(() => { h.storeItem = null; h.rpc.mockReset(); h.rpc.mockImplementation(async () => null); h.addToast.mockReset(); });

    it('Set a level opens in the row; Enter saves the parsed level, says Saved and reads again, with no dialog or toast', async () => {
        const reload = vi.fn();
        render(<StockPage data={data([stock(1, 100, null)], reload) as never} can={manage} actions={{} as never} places={[]} waiting={null} />);
        fireEvent.click(screen.getByRole('button', { name: 'More for C1' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Set a level' }));
        const row = screen.getByTestId('stock-row-1');
        const editor = within(row).getByRole('group', { name: 'Level of C1' });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(within(editor).queryByRole('button', { name: 'Save' })).toBeNull();
        const input = within(editor).getByTestId('level-input');
        fireEvent.change(input, { target: { value: '1,500' } });
        expect(h.rpc).not.toHaveBeenCalled();
        await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
        expect(h.rpc).toHaveBeenCalledWith('warehouse:set_level', { stockId: 1, minLevel: 1500 });
        await waitFor(() => expect(within(editor).getByRole('status')).toHaveTextContent('Saved just now'));
        expect(reload).toHaveBeenCalled();
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('Edit note opens in the row, saves itself and reads again; blank goes as blank; hidden without warehouse:manage', async () => {
        const reload = vi.fn();
        const noted = { ...stock(1, 100, null), notes: 'Top shelf' };
        const { unmount } = render(<StockPage data={data([noted, stock(2, 5, null)], reload) as never} can={manage} actions={{} as never} places={[]} waiting={null} />);
        fireEvent.click(screen.getByRole('button', { name: 'More for C2' }));
        expect(screen.getByRole('menuitem', { name: 'Add a note' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'More for C1' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Edit note' }));
        const editor = screen.getByRole('group', { name: 'Note on C1' });
        const box = within(editor).getByRole('textbox', { name: 'Note' });
        expect(box).toHaveValue('Top shelf');
        expect(box).toHaveAttribute('maxlength', '400');
        expect(screen.queryByTestId('stock-note')).toBeNull();
        fireEvent.change(box, { target: { value: 'Bay 3' } });
        await act(async () => { fireEvent.blur(box); });
        expect(h.rpc).toHaveBeenCalledWith('warehouse:set_note', { stockId: 1, notes: 'Bay 3' });
        await waitFor(() => expect(within(editor).getByRole('status')).toHaveTextContent('Saved just now'));
        expect(reload).toHaveBeenCalled();
        fireEvent.change(box, { target: { value: '' } });
        await act(async () => { fireEvent.blur(box); });
        expect(h.rpc).toHaveBeenLastCalledWith('warehouse:set_note', { stockId: 1, notes: '' });
        fireEvent.click(within(editor).getByRole('button', { name: 'Close' }));
        expect(screen.getByTestId('stock-note')).toHaveTextContent('Top shelf');
        expect(h.addToast).not.toHaveBeenCalled();
        unmount();
        render(<StockPage data={data([noted]) as never} can={{ ...manage, manage: false }} actions={{} as never} places={[]} waiting={null} />);
        fireEvent.click(screen.getByRole('button', { name: 'More for C1' }));
        expect(screen.queryByRole('menuitem', { name: /note/i })).toBeNull();
    });

    it('a level that does not parse is said and never sent; No level clears a set one', async () => {
        render(<StockPage data={data([stock(1, 100, 50)]) as never} can={manage} actions={{} as never} places={[]} waiting={null} />);
        fireEvent.click(screen.getByRole('button', { name: 'More for C1' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Change the level' }));
        const editor = screen.getByRole('group', { name: 'Level of C1' });
        const input = within(editor).getByTestId('level-input');
        fireEvent.change(input, { target: { value: 'lots' } });
        fireEvent.blur(input);
        expect(within(editor).getByText('A whole number from 1 to 100,000,000.')).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalled();
        await act(async () => { fireEvent.click(within(editor).getByRole('button', { name: 'No level' })); });
        expect(h.rpc).toHaveBeenCalledWith('warehouse:set_level', { stockId: 1, minLevel: null });
    });

    it("a level typed back to the read before the last save's read lands is sent (the correction), and once is enough", async () => {
        render(<StockPage data={data([stock(1, 100, 50)]) as never} can={manage} actions={{} as never} places={[]} waiting={null} />);
        fireEvent.click(screen.getByRole('button', { name: 'More for C1' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Change the level' }));
        const editor = screen.getByRole('group', { name: 'Level of C1' });
        const input = within(editor).getByTestId('level-input');
        fireEvent.change(input, { target: { value: '60' } });
        await act(async () => { fireEvent.blur(input); });
        // Saved; the read still says 50. Typed back to 50: the correction goes.
        fireEvent.change(input, { target: { value: '50' } });
        await act(async () => { fireEvent.blur(input); });
        expect(h.rpc.mock.calls.filter((c) => c[0] === 'warehouse:set_level').map((c) => c[1])).toEqual([
            { stockId: 1, minLevel: 60 }, { stockId: 1, minLevel: 50 },
        ]);
        await act(async () => { fireEvent.blur(input); });
        expect(h.rpc.mock.calls.filter((c) => c[0] === 'warehouse:set_level')).toHaveLength(2);
    });

    it('the editor opens focused, so Close leaves its box: only focused and left it sends nothing, whatever the read did since the last save', async () => {
        const send = vi.fn(async () => ({}));
        const parse: RowNumberParse = (t) => (t.trim() === '' ? { ok: true, value: null } : Number.isFinite(Number(t)) ? { ok: true, value: Number(t) } : { ok: false });
        const editor = (value: number | null) => (
            <RowNumberEditor name="Level of C1" label="Keep at least (SCU)" record={1} value={value} format={String} parse={parse}
                invalidWords="Bad" send={send} onSaved={() => undefined} clearLabel="No level" onClose={() => undefined} />
        );
        const { rerender } = render(editor(50));
        const box = screen.getByRole('textbox', { name: 'Keep at least (SCU)' });
        const sent = () => send.mock.calls.map((c) => (c as unknown[])[0]);
        fireEvent.change(box, { target: { value: '60' } });
        await act(async () => { fireEvent.blur(box); });
        rerender(editor(60)); // its own read
        rerender(editor(40)); // another manager's level
        expect(box).toHaveValue('40');
        await act(async () => { fireEvent.focus(box); fireEvent.blur(box); });
        expect(sent()).toEqual([60]);
        // Its own read has come: the level typed to the read shown is the server's, not a correction.
        fireEvent.change(box, { target: { value: 'x' } });
        fireEvent.change(box, { target: { value: '40' } });
        await act(async () => { fireEvent.blur(box); });
        expect(sent()).toEqual([60]);
        // Its own read never seen (another change came in the same re-read): Close leaves the box, and nothing goes.
        fireEvent.change(box, { target: { value: '70' } });
        await act(async () => { fireEvent.blur(box); });
        rerender(editor(80));
        expect(box).toHaveValue('80');
        await act(async () => { fireEvent.focus(box); fireEvent.blur(box); });
        expect(sent()).toEqual([60, 70]);
    });

    it('the price saves on leaving the field (no Save); a refusal stays on the row in the server\'s words with Try again', async () => {
        const c = cat(1, 'Agricium', 'SCU', null, null);
        h.rpc.mockImplementation(async () => { throw new Error('That price is out of range. (ref: 3)'); });
        render(<WhCataloguePage data={{ ...data([stock(1, 1, null, c)]), catalog: [c] } as never} can={manage} actions={{ addCommodity: vi.fn(), importExport: vi.fn() } as never} waiting={null} />);
        fireEvent.click(screen.getByRole('button', { name: 'More for Agricium' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Set a price' }));
        const editor = screen.getByTestId('price-editor');
        expect(within(editor).queryByRole('button', { name: 'Save' })).toBeNull();
        const input = within(editor).getByRole('textbox');
        fireEvent.change(input, { target: { value: '12,000' } });
        await act(async () => { fireEvent.blur(input); });
        expect(h.rpc).toHaveBeenCalledWith('warehouse:set_price', { catalogId: 1, price: 12000 });
        await waitFor(() => expect(within(editor).getByRole('alert')).toHaveTextContent('Not saved. That price is out of range.'));
        expect(within(editor).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('Use it saves the catalogue\'s sell price at once', async () => {
        const c = cat(1, 'Agricium', 'SCU', null, { name: 'Agricium', sellPerUnitUec: 2500, illegal: false });
        render(<WhCataloguePage data={{ ...data([stock(1, 1, null, c)]), catalog: [c] } as never} can={manage} actions={{ addCommodity: vi.fn(), importExport: vi.fn() } as never} waiting={null} />);
        fireEvent.click(screen.getByRole('button', { name: 'More for Agricium' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Set a price' }));
        await act(async () => { fireEvent.click(within(screen.getByTestId('price-editor')).getByRole('button', { name: 'Use it' })); });
        expect(h.rpc).toHaveBeenCalledWith('warehouse:set_price', { catalogId: 1, price: 2500 });
    });
});

describe('A commodity edits in its opened row', () => {
    const data = (lines: WarehouseStock[]) => ({ status: 'ok' as const, overview: { ...overview(lines.length, 0), catalogueCount: lines.length }, catalog: lines.map((l) => l.catalog), stock: lines, requests: [], stockCut: false, reload: vi.fn() });
    const admin = { view: true, request: false, manage: true, admin: true };
    const open = (c = cat(1, 'Agricium')) => {
        render(<WhCataloguePage data={{ ...data([stock(1, 1, null, c)]), catalog: [c] } as never} can={admin} actions={{ addCommodity: vi.fn(), importExport: vi.fn() } as never} waiting={null} />);
        fireEvent.click(screen.getByRole('button', { name: 'More for Agricium' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
        return within(screen.getByTestId('catalogue-row-1')).getByRole('group', { name: 'Edit Agricium' });
    };
    beforeEach(() => { h.rpc.mockReset(); h.rpc.mockImplementation(async () => null); h.addToast.mockReset(); h.confirm.mockClear(); });

    it('Edit opens the commodity in its row (no dialog, no Save): the name saves on leaving, the category as picked, each its own column', async () => {
        const editor = open();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(within(editor).queryByRole('button', { name: 'Save' })).toBeNull();
        const name = within(editor).getByLabelText('Name');
        fireEvent.change(name, { target: { value: 'Agricium (raw) ' } });
        await act(async () => { fireEvent.blur(name); });
        expect(h.rpc).toHaveBeenCalledWith('warehouse:update_catalog_item', { catalogId: 1, name: 'Agricium (raw)' });
        await act(async () => { fireEvent.change(within(editor).getByLabelText('Category'), { target: { value: 'ore' } }); });
        expect(h.rpc).toHaveBeenCalledWith('warehouse:update_catalog_item', { catalogId: 1, category: 'ore' });
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('a unit cleared is said as invalid and never sent (the server would write "units" over it)', async () => {
        const editor = open();
        const unit = within(editor).getByLabelText('Unit');
        fireEvent.change(unit, { target: { value: ' ' } });
        await act(async () => { fireEvent.blur(unit); });
        expect(within(editor).getByText('Give the unit, like SCU.')).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalled();
        fireEvent.change(unit, { target: { value: 'L' } });
        await act(async () => { fireEvent.blur(unit); });
        expect(h.rpc).toHaveBeenCalledWith('warehouse:update_catalog_item', { catalogId: 1, unit: 'L' });
    });

    it('an empty name is refused before the call, in words', () => {
        const editor = open();
        const name = within(editor).getByLabelText('Name');
        fireEvent.change(name, { target: { value: '  ' } });
        fireEvent.blur(name);
        expect(within(editor).getByText('Name the commodity.')).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('Delete is asked in the row (never a dialog); Keep it writes nothing; a refusal stays in the row in the server\'s words', async () => {
        const editor = open();
        fireEvent.click(within(editor).getByRole('button', { name: 'Delete' }));
        let ask = within(editor).getByRole('group', { name: 'Delete it?' });
        expect(h.confirm).not.toHaveBeenCalled();
        fireEvent.click(within(ask).getByRole('button', { name: 'Keep it' }));
        expect(h.rpc).not.toHaveBeenCalled();
        h.rpc.mockImplementation(async () => { throw new Error('It still has stock on hand.'); });
        fireEvent.click(within(editor).getByRole('button', { name: 'Delete' }));
        ask = within(editor).getByRole('group', { name: 'Delete it?' });
        await act(async () => { fireEvent.click(within(ask).getByRole('button', { name: 'Delete it' })); });
        expect(h.rpc).toHaveBeenCalledWith('warehouse:delete_catalog_item', { catalogId: 1 });
        await waitFor(() => expect(within(ask).getByRole('alert')).toHaveTextContent('It still has stock on hand.'));
    });

    it('a stock line\'s Edit commodity opens the same fields in that row', () => {
        render(<StockPage data={data([stock(1, 100, null, cat(1, 'Agricium'))]) as never} can={admin} actions={{ addCommodity: vi.fn() } as never} places={[]} waiting={null} />);
        fireEvent.click(screen.getByRole('button', { name: 'More for Agricium' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Edit commodity' }));
        expect(within(screen.getByTestId('stock-row-1')).getByRole('group', { name: 'Edit Agricium' })).toBeInTheDocument();
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});

describe('A blueprint edits in its opened row', () => {
    const bp = (id: number, ownerId: number, x: Record<string, unknown> = {}) => ({
        id, ownerId, qmCatalogId: null, itemName: `BP ${id}`, category: null, notes: null, offersCrafting: false, createdAt: '', updatedAt: '',
        owner: { id: ownerId, name: 'T. Halloran', avatarUrl: null, rsiHandle: 'THalloran' }, ...x,
    });
    beforeEach(() => { h.rpc.mockReset(); h.addToast.mockReset(); h.features = ON; });

    it('a manager edits another\'s blueprint in the row (no dialog, no Save): the item saves on leaving, its own column only, never the owner\'s offer', async () => {
        h.perms = new Set(['blueprint:view', 'blueprint:register', 'blueprint:manage']);
        h.rpc.mockImplementation(async (a: string) => (a === 'blueprint:list_registry' ? [bp(2, 9, { qmCatalogId: 44 })] : null));
        render(<BlueprintsView page="registry" />);
        fireEvent.click(await screen.findByRole('button', { name: 'More for BP 2' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
        const editor = within(screen.getByTestId('blueprint-2')).getByRole('group', { name: 'Edit BP 2' });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(within(editor).queryByRole('button', { name: 'Save' })).toBeNull();
        expect(within(editor).queryByRole('checkbox')).toBeNull();
        const item = within(editor).getByLabelText('Item');
        fireEvent.change(item, { target: { value: 'Ballista Dunestalker' } });
        await act(async () => { fireEvent.blur(item); });
        expect(h.rpc).toHaveBeenCalledWith('blueprint:update', { blueprintId: 2, itemName: 'Ballista Dunestalker' });
        await act(async () => { fireEvent.click(within(editor).getByRole('button', { name: 'Unlink from the catalogue' })); });
        expect(h.rpc).toHaveBeenCalledWith('blueprint:update', { blueprintId: 2, qmCatalogId: null });
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('an unlinked blueprint is linked by picking its catalogue item: the link alone is written, the item stays as typed (assets-6)', async () => {
        h.perms = new Set(['blueprint:view', 'blueprint:register', 'qm:view']);
        let fail = true;
        h.rpc.mockImplementation(async (a: string) => {
            if (a === 'blueprint:list_registry') return [bp(1, 1)];
            if (a !== 'qm:search_catalog') return null;
            if (fail) throw new Error('down');
            return [{ id: 44, name: 'Ballista Dunestalker', category: 'Weapon' }];
        });
        render(<BlueprintsView page="registry" />);
        fireEvent.click(await screen.findByRole('button', { name: 'More for BP 1' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
        const editor = screen.getByRole('group', { name: 'Edit BP 1' });
        fireEvent.click(within(editor).getByRole('button', { name: 'Link to the catalogue' }));
        const search = within(editor).getByRole('searchbox', { name: 'Find it in the item catalogue' });
        fireEvent.change(search, { target: { value: 'Balli' } });
        expect(await within(editor).findByText("Couldn't search the catalogue.")).toBeInTheDocument();
        fail = false;
        fireEvent.change(search, { target: { value: 'Ballista' } });
        const hit = await within(editor).findByRole('button', { name: /Ballista Dunestalker/ });
        await act(async () => { fireEvent.click(hit); });
        expect(h.rpc.mock.calls.filter(([a]) => a === 'blueprint:update')).toEqual([['blueprint:update', { blueprintId: 1, qmCatalogId: 44 }]]);
        expect(within(editor).queryByRole('searchbox')).toBeNull();
    });

    it('Link to the catalogue is hidden from a member who cannot read the item catalogue', async () => {
        h.perms = new Set(['blueprint:view', 'blueprint:register']);
        h.rpc.mockImplementation(async (a: string) => (a === 'blueprint:list_registry' ? [bp(1, 1)] : null));
        render(<BlueprintsView page="registry" />);
        fireEvent.click(await screen.findByRole('button', { name: 'More for BP 1' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
        expect(within(screen.getByRole('group', { name: 'Edit BP 1' })).queryByRole('button', { name: 'Link to the catalogue' })).toBeNull();
    });

    it('an emptied item is refused before the call, in words', async () => {
        h.perms = new Set(['blueprint:view', 'blueprint:register']);
        h.rpc.mockImplementation(async (a: string) => (a === 'blueprint:list_registry' ? [bp(1, 1)] : null));
        render(<BlueprintsView page="registry" />);
        fireEvent.click(await screen.findByRole('button', { name: 'More for BP 1' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
        const editor = screen.getByRole('group', { name: 'Edit BP 1' });
        const item = within(editor).getByLabelText('Item');
        fireEvent.change(item, { target: { value: '' } });
        fireEvent.blur(item);
        expect(within(editor).getByText('Name the item.')).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalledWith('blueprint:update', expect.anything());
    });
});
// ── Withdrawals History is paged on the server and searched there ─────────────────────────────
describe('Withdrawals History reads closed asks a page at a time, searched on the server', () => {
    const C1 = { before: '2026-10-01T10:00:00.000Z', beforeId: '00000000-0000-4000-8000-000000000001' };
    /** `pages`: the server's answer by the cursor's id ('' for the first page) and term. */
    const history = (answer: (p: Record<string, unknown>) => unknown) => {
        h.wh.stock = [stock(1, 100, null)];
        h.rpc.mockImplementation(async (a: string, p?: Record<string, unknown>) => (a === 'warehouse:get_overview'
            ? overview(1, 0)
            : a === 'warehouse:list_withdrawals' ? (p?.paged === true ? answer(p) : []) : null));
        render(<WarehouseView page="withdrawals" />);
    };
    const openHistory = async () => { fireEvent.click(await screen.findByRole('button', { name: /^History/ })); };
    const meta = { cap: 25, returned: 1, saturated: false, oldestIncludedAt: null };

    it('reads the first page paged, and Older reads the page after the cursor the server gave', async () => {
        history((p) => (p.cursor
            ? { rows: [ask('c2', stock(1, 100, null), 2, { status: 'denied' })], next: null, meta }
            : { rows: [ask('c1', stock(1, 100, null), 5, { status: 'fulfilled' })], next: C1, meta }));
        await openHistory();
        expect(await screen.findByTestId('ask-c1')).toBeInTheDocument();
        expect(h.rpc).toHaveBeenCalledWith('warehouse:list_withdrawals', { paged: true, limit: 25 });
        // Paging reaches every closed ask: there is no cut line pointing elsewhere.
        expect(screen.queryByText('Older asks are in the Ledger')).toBeNull();
        fireEvent.click(within(screen.getByRole('navigation', { name: 'History pages' })).getByRole('button', { name: 'Older' }));
        expect(await screen.findByTestId('ask-c2')).toBeInTheDocument();
        expect(h.rpc).toHaveBeenCalledWith('warehouse:list_withdrawals', { paged: true, limit: 25, cursor: C1 });
        expect(screen.queryByTestId('ask-c1')).toBeNull();
    });

    it('the search goes to the server as a term (a moment after the last key), never a filter of the page', async () => {
        history((p) => (p.term === 'agricium'
            ? { rows: [ask('t1', stock(1, 100, null), 3, { status: 'fulfilled' })], next: null, meta }
            : { rows: [ask('c1', stock(1, 100, null), 5, { status: 'fulfilled' })], next: null, meta }));
        await openHistory();
        await screen.findByTestId('ask-c1');
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search the withdrawal history' }), { target: { value: ' agricium ' } });
        expect(await screen.findByTestId('ask-t1')).toBeInTheDocument();
        expect(h.rpc).toHaveBeenCalledWith('warehouse:list_withdrawals', { paged: true, limit: 25, term: 'agricium' });
    });

    it("a search the server refuses says its words in place; an empty page says what it found", async () => {
        history((p) => {
            if (p.term === 'a') throw Object.assign(new Error('More than 200 members or items match that. Type more of the name.'), { status: 400 });
            return { rows: [], next: null, meta: { ...meta, returned: 0 } };
        });
        await openHistory();
        expect(await screen.findByText('Nothing closed yet.')).toBeInTheDocument();
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search the withdrawal history' }), { target: { value: 'zz' } });
        expect(await screen.findByText('No closed ask matches "zz".')).toBeInTheDocument();
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search the withdrawal history' }), { target: { value: 'a' } });
        expect(await screen.findByRole('alert')).toHaveTextContent('More than 200 members or items match that. Type more of the name.');
    });
});
