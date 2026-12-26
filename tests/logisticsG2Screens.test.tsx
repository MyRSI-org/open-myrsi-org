import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent, act } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';

/**
 * Pins.
 *   - NEEDS HAULING and ORG CAN CREW obey the server: a key absent draws nothing, a failed read says Unavailable, never 0;
 *   - Buy | Ask members and the offers are a store's manager's alone, each store on its own permission; a line that cannot be asked offers no choice;
 *   - the buy list takes the Buy lines, and waits when what is asked could not be read.
 *   - Received and Decline in place, through the store's namespace; Received once under two presses;
 *   - an ask with no line on the list stays answerable, so owed work never loses its screen;
 *   - a member offers and withdraws, reads only their own offer, and a failed read is Unavailable, never "nothing asked for".
 */

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    features: {} as Record<string, unknown>,
    subsets: {} as Record<string, unknown>,
    asked: [] as string[],
    rpc: vi.fn(async (_a: string, _p?: Record<string, unknown>): Promise<unknown> => null),
    confirm: vi.fn(async () => true),
    addToast: vi.fn(),
    csv: vi.fn(),
    setActiveView: vi.fn(),
    noCatalog: [] as unknown[],
    // The bundle's read answers the lengths of the bundle in place, as WarehouseProvider's does (nothing held here).
    refreshWarehouse: async () => ({ stock: 0, requests: 0, catalog: 0 }),
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => String(s ?? '').slice(0, 10), time: (s?: string | null) => String(s ?? '').slice(11, 16), prefs: {} }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 7, name: 'M. Sovik' }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { features: h.features } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: h.setActiveView, viewMemberProfile: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/DataCoreContext', () => ({ REALTIME_RECONNECTED_EVENT: 'app:realtime:reconnected', STAFF_JOIN_PERMS: ['qm:view', 'warehouse:view'] }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], members: [], units: [] }) }));
vi.mock('../contexts/WarehouseContext', () => ({
    useWarehouse: () => ({ refreshWarehouse: h.refreshWarehouse, warehouseCatalog: h.noCatalog, warehouseStock: h.noCatalog, warehouseRequests: h.noCatalog }),
}));
vi.mock('../contexts/QuartermasterContext', () => ({
    activePlaces: (ps: Array<{ archivedAt?: string | null }>) => ps.filter((p) => !p.archivedAt),
    useQuartermaster: () => ({ places: [], placesStatus: 'ready', placesArchivedCount: 0, refreshPlaces: async () => undefined }),
}));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: false, features: h.features, governmentsEnabled: false }),
}));
vi.mock('../lib/csv', async (original) => ({ ...(await original<typeof import('../lib/csv')>()), downloadCsv: (name: string, body: string) => h.csv(name, body) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (s: string) => {
            h.asked.push(s);
            const key = s.split('&')[0];
            const kind = /kind=(\w+)/.exec(s)?.[1];
            const v = h.subsets[kind ? `${key}:${kind}` : key];
            if (v === undefined || v instanceof Error) throw new Error(`Failed to fetch state subset: ${s}`);
            return v;
        },
    },
}));

const WithdrawalsPage = (await import('../components/views/warehouse/withdrawals/WithdrawalsPage')).default;
const ShortListPage = (await import('../components/views/logistics/short/ShortListPage')).default;
const LogisticsView = (await import('../components/views/logistics/LogisticsView')).default;

const ON = { quartermaster: { enabled: true }, warehouse: { enabled: true }, blueprints: { enabled: true }, fleet: { enabled: true } };
const NOW = Date.now();
const iso = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
const meta = (returned: number, saturated = false) => ({ cap: 100, returned, saturated, oldestIncludedAt: null });

// ── Withdrawals ────────────────────────────────────────────────────────────────────────────────────────────────

const cat = { id: 1, name: 'Agricium', unit: 'SCU', category: 'refined', pricePerUnitUec: 27200, qualityLabel: null };
const STOCK = { id: 1, organizationId: 'o', catalogId: 1, catalog: cat, locationId: 1, location: { id: 1, name: 'Bay 3', type: 'hangar' }, quantityOnHand: 5000, quantityReserved: 0, minLevel: 500, notes: null, lastCountedAt: null, createdAt: '', updatedAt: '' };
const REQUEST = {
    id: 'r1', organizationId: 'o', stockId: 1, stock: { id: 1, catalogId: 1, catalog: cat, location: STOCK.location, quantityOnHand: 5000, quantityReserved: 0, minLevel: 500 },
    requestedByUserId: 9, requestedBy: { id: 9, name: 'T. Halloran', avatarUrl: null }, requestedQuantity: 2000, reasonCategory: 'sale', reasonNotes: null, status: 'pending',
    approvedByUserId: null, approvedAt: null, approvedQuantity: null, fulfilledMovementId: null, fulfilledAt: null, denialReason: null, createdAt: iso(1), updatedAt: iso(1),
};
const whData = { status: 'ok', overview: null, catalog: [], stock: [STOCK], requests: [REQUEST], stockCut: false, reload: () => {} };
const HAUL = { rows: [{ requestId: 'r1', scu: 2000, runs: 5 }], haulClass: { state: 'ok', data: { name: 'Hull-C', capacity: 400 } }, crew: { state: 'ok', data: { flyable: 0 } } };

const renderWithdrawals = (manage = true) => render(<WithdrawalsPage data={whData as never} can={{ view: true, request: true, manage, admin: false }} />);
const answerHaul = (answer: unknown) => h.rpc.mockImplementation(async (a: string) => {
    if (a !== 'warehouse:get_haul') return null;
    if (answer instanceof Error) throw answer;
    return answer;
});

describe('NEEDS HAULING and ORG CAN CREW (21i)', () => {
    beforeEach(() => { h.perms = new Set(['warehouse:view', 'warehouse:manage', 'fleet:view']); });

    it('draws the runs and the flyable count, red at nothing flyable, asking only for the card on screen', async () => {
        answerHaul(HAUL);
        renderWithdrawals();
        expect(await screen.findByText('5 Hull-C runs')).toHaveAttribute('data-testid', 'decision-hauling');
        const crew = screen.getByTestId('decision-crew');
        expect(crew).toHaveTextContent('0 Hull-C flyable');
        expect(crew.className).toMatch(/\btext-risk\b/);
        expect(h.rpc.mock.calls.filter(([a]) => a === 'warehouse:get_haul').map(([, p]) => p)).toEqual([{ requestIds: ['r1'] }]);
    });

    it('sits between Worth and the buttons, as drawn', async () => {
        answerHaul(HAUL);
        renderWithdrawals();
        await screen.findByText('5 Hull-C runs');
        const card = screen.getByTestId('decision-card');
        const labels = [...card.querySelectorAll('dt')].map((d) => d.textContent);
        expect(labels.slice(0, 4)).toEqual(['Leaves you with', 'Worth', 'Needs hauling', 'Org can crew']);
        const facts = card.querySelector('dl') as HTMLElement;
        const approve = within(card).getByRole('button', { name: 'Approve' });
        expect(facts.compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('one run is a run; hulls to fly are not red', async () => {
        answerHaul({ ...HAUL, rows: [{ requestId: 'r1', scu: 300, runs: 1 }], crew: { state: 'ok', data: { flyable: 2 } } });
        renderWithdrawals();
        expect(await screen.findByText('1 Hull-C run')).toBeInTheDocument();
        const crew = screen.getByTestId('decision-crew');
        expect(crew).toHaveTextContent('2 Hull-C flyable');
        expect(crew.className).not.toMatch(/\btext-risk\b/);
    });

    it('no crew key (no fleet:view): the crew half is absent, the runs stand', async () => {
        answerHaul({ rows: HAUL.rows, haulClass: HAUL.haulClass });
        renderWithdrawals();
        expect(await screen.findByText('5 Hull-C runs')).toBeInTheDocument();
        expect(screen.queryByText('Org can crew')).toBeNull();
        expect(screen.queryByTestId('decision-crew')).toBeNull();
    });

    it('Fleet off: no crew half, no class; the load stands alone and nothing names the module', async () => {
        h.features = { ...ON, fleet: { enabled: false } };
        answerHaul({ rows: [{ requestId: 'r1', scu: 2000, runs: null }] });
        renderWithdrawals();
        expect(await screen.findByText('2,000 SCU')).toHaveAttribute('data-testid', 'decision-hauling');
        expect(screen.queryByText('Org can crew')).toBeNull();
        expect(screen.getByTestId('decision-card').textContent).not.toMatch(/Hull|Fleet|flyable/);
    });

    it('a register that could not be read says Unavailable on both, never 0', async () => {
        answerHaul({ rows: [{ requestId: 'r1', scu: 2000, runs: null }], haulClass: { state: 'unavailable' }, crew: { state: 'unavailable' } });
        renderWithdrawals();
        await waitFor(() => expect(within(screen.getByTestId('decision-hauling')).getByText('Unavailable')).toBeInTheDocument());
        const crew = screen.getByTestId('decision-crew');
        expect(within(crew).getByText('Unavailable')).toBeInTheDocument();
        expect(crew.textContent).not.toMatch(/\d/);
    });

    it('the read failing: Unavailable, and Try again reads again', async () => {
        answerHaul(new Error('down'));
        renderWithdrawals();
        await waitFor(() => expect(within(screen.getByTestId('decision-hauling')).getByText('Unavailable')).toBeInTheDocument());
        expect(within(screen.getByTestId('decision-crew')).getByText('Unavailable')).toBeInTheDocument();
        answerHaul(HAUL);
        fireEvent.click(within(screen.getByTestId('decision-hauling')).getByRole('button', { name: 'Try again' }));
        expect(await screen.findByText('5 Hull-C runs')).toBeInTheDocument();
    });

    it('the read failing never conjures a crew cell for Fleet off or a reader without fleet:view', async () => {
        answerHaul(new Error('down'));
        h.features = { ...ON, fleet: { enabled: false } };
        const first = renderWithdrawals();
        await waitFor(() => expect(within(screen.getByTestId('decision-hauling')).getByText('Unavailable')).toBeInTheDocument());
        expect(screen.queryByTestId('decision-crew')).toBeNull();
        first.unmount();
        h.features = ON;
        h.perms.delete('fleet:view');
        renderWithdrawals();
        await waitFor(() => expect(within(screen.getByTestId('decision-hauling')).getByText('Unavailable')).toBeInTheDocument());
        expect(screen.queryByTestId('decision-crew')).toBeNull();
    });

    it('an answer that is not the shape asked for is Unavailable, as is a row the server did not return', async () => {
        answerHaul(null);
        const first = renderWithdrawals();
        await waitFor(() => expect(within(screen.getByTestId('decision-hauling')).getByText('Unavailable')).toBeInTheDocument());
        first.unmount();
        answerHaul({ ...HAUL, rows: [] });
        renderWithdrawals();
        await waitFor(() => expect(within(screen.getByTestId('decision-hauling')).getByText('Unavailable')).toBeInTheDocument());
        expect(screen.getByTestId('decision-crew')).toHaveTextContent('0 Hull-C flyable');
    });

    it('an unknown weight says so, never a load or a run', async () => {
        answerHaul({ ...HAUL, rows: [{ requestId: 'r1', scu: null, runs: null }] });
        renderWithdrawals();
        expect(await screen.findByText('Weight unknown')).toHaveAttribute('data-testid', 'decision-hauling');
        expect(screen.getByTestId('decision-card').textContent).not.toMatch(/\brun/);
    });

    it('no cargo hull on the register says so with the load; the count is no class of hull', async () => {
        answerHaul({ rows: [{ requestId: 'r1', scu: 2000, runs: null }], haulClass: { state: 'ok', data: null }, crew: { state: 'ok', data: { flyable: 0 } } });
        renderWithdrawals();
        expect(await screen.findByText('2,000 SCU · no cargo hull')).toBeInTheDocument();
        expect(screen.getByTestId('decision-crew')).toHaveTextContent(/^0 flyable$/);
    });

    it('a member who cannot manage is never asked about hauling', async () => {
        answerHaul(HAUL);
        h.perms = new Set(['warehouse:view', 'warehouse:request']);
        renderWithdrawals(false);
        await screen.findByTestId('withdrawals-head');
        expect(h.rpc.mock.calls.some(([a]) => a === 'warehouse:get_haul')).toBe(false);
        expect(screen.queryByText('Needs hauling')).toBeNull();
    });
});

// ── The rebuild list ───────────────────────────────────────────────────────────────────────────────────────────

const kitLine = (x: Record<string, unknown> = {}) => ({ refId: 11, placeId: 1, placeName: 'Armoury', catalogId: 2, itemName: 'Cure pack', unit: null, held: 5, minLevel: 25, ...x });
const stockLine = (x: Record<string, unknown> = {}) => ({ refId: 21, placeId: 3, placeName: 'Bay 3', catalogId: 5, itemName: 'Agricium', unit: 'SCU', held: 800, minLevel: 2000, ...x });
const short = (kind: string, rows: unknown[], x: Record<string, unknown> = {}) => ({ kind, rows, total: rows.length, levelled: rows.length || 1, meta: meta(rows.length), ...x });
const offer = (id: string, memberId: number, name: string, quantity: number) => ({ id, askId: 'k1', memberId, member: { id: memberId, name, avatarUrl: '', rsiHandle: '' }, quantity, createdAt: iso(0) });
const kitAsk = (x: Record<string, unknown> = {}) => ({ id: 'k1', store: 'kit', itemName: 'Cure pack', catalogId: 2, stockId: null, placeId: 1, placeName: 'Armoury', unit: null, quantityWanted: 20, createdAt: iso(1), myOffer: null, ...x });
const stockAsk = (x: Record<string, unknown> = {}) => ({ id: 'c1', store: 'commodity', itemName: 'Agricium', catalogId: null, stockId: 21, placeId: 3, placeName: 'Bay 3', unit: 'SCU', quantityWanted: 1200, createdAt: iso(1), myOffer: null, ...x });
const supply = (kind: string, asks: unknown[], x: Record<string, unknown> = {}) => ({ kind, asks, meta: meta(asks.length), mine: [], ...x });
const TWO_OFFERS = [offer('o1', 8, 'R. Voss', 10), offer('o2', 9, 'L. Brandt', 5)];

function setShort(kit: unknown[], stock: unknown[], kitSupply: unknown = supply('kit', []), stockSupply: unknown = supply('commodity', [])) {
    h.subsets = {
        'logistics_short:kit': short('kit', kit), 'logistics_short:commodity': short('commodity', stock),
        'logistics_supply:kit': kitSupply, 'logistics_supply:commodity': stockSupply,
    };
}
const choice = (name: string) => screen.findByRole('radiogroup', { name: `${name}: buy it or ask members` });
const checked = (group: HTMLElement) => within(group).getByRole('radio', { checked: true }).textContent;
const MANAGER = ['qm:view', 'qm:manage', 'warehouse:view', 'warehouse:manage'];

describe('Buy | Ask members: managers only, each store on its own permission', () => {
    beforeEach(() => { h.perms = new Set(MANAGER); });

    it('a line with an open ask reads Ask members, a line without reads Buy', async () => {
        setShort([kitLine()], [stockLine()], supply('kit', [kitAsk({ offers: [] })]));
        render(<ShortListPage />);
        expect(checked(await choice('Cure pack'))).toBe('Ask members');
        expect(checked(await choice('Agricium'))).toBe('Buy');
    });

    it('a kit manager gets the choice on kit alone; a commodity line is not theirs', async () => {
        h.perms = new Set(['qm:view', 'qm:manage', 'warehouse:view']);
        setShort([kitLine()], [stockLine()], supply('kit', []), supply('commodity', [stockAsk()]));
        render(<ShortListPage />);
        await choice('Cure pack');
        expect(screen.queryByRole('radiogroup', { name: /Agricium/ })).toBeNull();
        expect(screen.queryByTestId('supply-offers-c1')).toBeNull();
    });

    it('a warehouse manager gets it on commodities alone', async () => {
        h.perms = new Set(['qm:view', 'warehouse:view', 'warehouse:manage']);
        setShort([kitLine()], [stockLine()]);
        render(<ShortListPage />);
        await choice('Agricium');
        expect(screen.queryByRole('radiogroup', { name: /Cure pack/ })).toBeNull();
    });

    it('a reader without manage gets no choice and no offers, and reads that a line is asked', async () => {
        h.perms = new Set(['qm:view', 'warehouse:view']);
        setShort([kitLine()], [stockLine()], supply('kit', [kitAsk({ offers: TWO_OFFERS })]));
        render(<ShortListPage />);
        expect(await screen.findByText(/asked of members/)).toBeInTheDocument();
        expect(screen.queryAllByRole('radiogroup')).toEqual([]);
        expect(screen.queryByText('R. Voss')).toBeNull();
        expect(screen.queryByRole('button', { name: /^Received/ })).toBeNull();
    });

    it('a kit level kept under a custom name is only ever bought: no choice to make', async () => {
        setShort([kitLine({ refId: 13, catalogId: null, itemName: 'Old issue torch' })], []);
        render(<ShortListPage />);
        await screen.findByText('Old issue torch');
        expect(screen.queryAllByRole('radiogroup')).toEqual([]);
    });

    it('Ask members asks through the store of the line, for the gap in whole units', async () => {
        setShort([kitLine()], [stockLine({ held: 800.5 })]);
        render(<ShortListPage />);
        fireEvent.click(within(await choice('Cure pack')).getByRole('radio', { name: 'Ask members' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('qm:ask_supply', { catalogId: 2, placeId: 1, quantity: 20 }));
        fireEvent.click(within(await choice('Agricium')).getByRole('radio', { name: 'Ask members' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('warehouse:ask_supply', { stockId: 21, quantity: 1200 }));
    });

    it('the press re-reads, and the answer is what stands', async () => {
        setShort([kitLine()], []);
        h.rpc.mockImplementation(async (a: string) => {
            if (a === 'qm:ask_supply') h.subsets['logistics_supply:kit'] = supply('kit', [kitAsk({ offers: [] })]);
            return { askId: 'k1' };
        });
        render(<ShortListPage />);
        fireEvent.click(within(await choice('Cure pack')).getByRole('radio', { name: 'Ask members' }));
        expect(await screen.findByText('No offers yet')).toBeInTheDocument();
        expect(checked(await choice('Cure pack'))).toBe('Ask members');
    });

    it('a press the server refuses goes back to Buy and says why', async () => {
        setShort([kitLine()], []);
        h.rpc.mockImplementation(async () => { throw new Error('The org is already asking for this.'); });
        render(<ShortListPage />);
        const group = await choice('Cure pack');
        fireEvent.click(within(group).getByRole('radio', { name: 'Ask members' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith("That didn't go through", null, '', expect.objectContaining({ description: 'The org is already asking for this.' })));
        await waitFor(() => expect(checked(group)).toBe('Buy'));
    });

    it('back to Buy with live offers asks first; declining the confirm changes nothing', async () => {
        setShort([kitLine()], [], supply('kit', [kitAsk({ offers: TWO_OFFERS })]));
        h.confirm.mockResolvedValueOnce(false);
        render(<ShortListPage />);
        const group = await choice('Cure pack');
        fireEvent.click(within(group).getByRole('radio', { name: 'Buy' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('2 offers end') })));
        await waitFor(() => expect(checked(group)).toBe('Ask members'));
        expect(h.rpc.mock.calls.some(([a]) => a === 'qm:close_supply')).toBe(false);
        fireEvent.click(within(group).getByRole('radio', { name: 'Buy' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('qm:close_supply', { askId: 'k1' }));
    });

    it('back to Buy with no offers closes at once, on the commodity store for a commodity', async () => {
        setShort([], [stockLine()], supply('kit', []), supply('commodity', [stockAsk({ offers: [] })]));
        render(<ShortListPage />);
        fireEvent.click(within(await choice('Agricium')).getByRole('radio', { name: 'Buy' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('warehouse:close_supply', { askId: 'c1' }));
        expect(h.confirm).not.toHaveBeenCalled();
    });
});

describe('a manager hears of an offer on the notice relay', () => {
    it('an offer on a commodity line reaches them as their owed row, and the page re-reads', async () => {
        h.perms = new Set(MANAGER);
        setShort([], [stockLine()], supply('kit', []), supply('commodity', [stockAsk({ offers: [] })]));
        render(<ShortListPage />);
        expect(await screen.findByText('No offers yet')).toBeInTheDocument();
        h.subsets['logistics_supply:commodity'] = supply('commodity', [stockAsk({ offers: [{ ...offer('o7', 8, 'R. Voss', 40), askId: 'c1' }] })]);
        window.dispatchEvent(new Event('app:realtime:notification-update'));
        expect(await screen.findByTestId('supply-offer-o7', undefined, { timeout: timeBudget(3000) })).toBeInTheDocument();
    });
});

describe('the buy list takes the Buy lines', () => {
    beforeEach(() => { h.perms = new Set(MANAGER); });

    it('leaves out a line asked of members, and says it did', async () => {
        setShort([kitLine(), kitLine({ refId: 12, catalogId: 3, itemName: 'Medium armour' })], [stockLine()], supply('kit', [kitAsk({ offers: [] })]));
        render(<ShortListPage />);
        fireEvent.click(await screen.findByRole('button', { name: 'Buy list' }));
        expect(h.csv).toHaveBeenCalledTimes(1);
        const body = h.csv.mock.calls[0][1] as string;
        expect(body).toContain('Medium armour');
        expect(body).toContain('Agricium');
        expect(body).not.toContain('Cure pack');
        expect(body).toContain('1 asked of members left out');
    });

    it('a custom-named level is on it: it can only be bought', async () => {
        setShort([kitLine({ refId: 13, catalogId: null, itemName: 'Old issue torch' })], []);
        render(<ShortListPage />);
        fireEvent.click(await screen.findByRole('button', { name: 'Buy list' }));
        expect(h.csv.mock.calls[0][1]).toContain('Old issue torch');
    });

    it('every line asked: nothing to buy, no button', async () => {
        setShort([kitLine()], [], supply('kit', [kitAsk({ offers: [] })]));
        render(<ShortListPage />);
        await choice('Cure pack');
        expect(screen.queryByRole('button', { name: 'Buy list' })).toBeNull();
    });

    it('asks that could not be read: Unavailable, no choice, and no buy list on a guess', async () => {
        setShort([kitLine()], [stockLine()], new Error('down'), supply('commodity', []));
        render(<ShortListPage />);
        await screen.findByText('Cure pack');
        expect(await screen.findByText(/what is asked of members/)).toBeInTheDocument();
        expect(screen.getByText(/Couldn.t read what is asked of members/).closest('[role="status"]')).toHaveAttribute('data-read-failed');
        expect(screen.queryByRole('radiogroup', { name: /Cure pack/ })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Buy list' })).toBeNull();
    });

    it('asks past the read\'s window say so', async () => {
        setShort([kitLine()], [], supply('kit', [], { meta: meta(100, true) }));
        render(<ShortListPage />);
        expect(await screen.findByText(/Only the oldest asks and offers are shown/)).toBeInTheDocument();
    });

    it('inside the era page the list carries the same choice and its own buy list', async () => {
        setShort([kitLine()], []);
        render(<ShortListPage embedded />);
        await choice('Cure pack');
        expect(screen.getByRole('button', { name: 'Buy list' })).toBeInTheDocument();
    });
});

describe('"2 offers" with Received and Decline in place', () => {
    beforeEach(() => {
        h.perms = new Set(MANAGER);
        setShort([kitLine()], [], supply('kit', [kitAsk({ offers: TWO_OFFERS })]));
    });
    const row = (id: string) => screen.findByTestId(`supply-offer-${id}`);

    it('counts them and names each through the member chip', async () => {
        render(<ShortListPage />);
        const block = await screen.findByTestId('supply-offers-k1');
        expect(within(block).getByText('2 offers')).toBeInTheDocument();
        expect(block.textContent).toContain('asked for 20');
        const first = await row('o1');
        expect(first.querySelector('[data-member-chip]')).toHaveTextContent('R. Voss');
        expect(first.textContent).toContain('can bring 10');
    });

    it('Received: through the store, once under two presses, and the page re-reads', async () => {
        let release: (v: unknown) => void = () => {};
        h.rpc.mockImplementation(() => new Promise((r) => { release = r; }));
        render(<ShortListPage />);
        const button = within(await row('o1')).getByRole('button', { name: /^Received/ });
        const before = h.asked.filter((s) => s.startsWith('logistics_short')).length;
        fireEvent.click(button);
        fireEvent.click(button);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(1));
        expect(h.rpc).toHaveBeenCalledWith('qm:receive_supply', { offerId: 'o1' });
        await act(async () => { release({ applied: true }); });
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Received', null, '', expect.objectContaining({ variant: 'success', description: '10× Cure pack' })));
        await waitFor(() => expect(h.asked.filter((s) => s.startsWith('logistics_short')).length).toBeGreaterThan(before));
    });

    it('answered elsewhere: never claims the stock moved', async () => {
        h.rpc.mockResolvedValue({ applied: false });
        render(<ShortListPage />);
        fireEvent.click(within(await row('o1')).getByRole('button', { name: /^Received/ }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Already answered', null, '', expect.objectContaining({ variant: 'info' })));
        expect(h.addToast).not.toHaveBeenCalledWith('Received', null, '', expect.anything());
    });

    it('a failed add says why and the offer stays to be answered', async () => {
        h.rpc.mockRejectedValue(new Error('The stock could not be added.'));
        render(<ShortListPage />);
        fireEvent.click(within(await row('o1')).getByRole('button', { name: /^Received/ }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith("That didn't go through", null, '', expect.objectContaining({ description: 'The stock could not be added.' })));
        expect(within(await row('o1')).getByRole('button', { name: /^Received/ })).toBeInTheDocument();
    });

    it('Decline takes words: none is refused with no call, words go to the member', async () => {
        h.rpc.mockResolvedValue({ applied: true });
        render(<ShortListPage />);
        const r = await row('o2');
        fireEvent.click(within(r).getByRole('button', { name: /^Decline/ }));
        fireEvent.click(within(r).getByRole('button', { name: 'Decline' }));
        expect(await within(r).findByText('Say why.')).toBeInTheDocument();
        expect(h.rpc.mock.calls.some(([a]) => a === 'qm:decline_supply_offer')).toBe(false);
        fireEvent.change(within(r).getByRole('textbox'), { target: { value: '  Enough of these already  ' } });
        fireEvent.click(within(r).getByRole('button', { name: 'Decline' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('qm:decline_supply_offer', { offerId: 'o2', reason: 'Enough of these already' }));
    });

    it('a commodity\'s offers answer on the warehouse namespace, and read in its unit', async () => {
        setShort([], [stockLine()], supply('kit', []), supply('commodity', [stockAsk({ offers: [{ ...offer('o5', 8, 'R. Voss', 40), askId: 'c1' }] })]));
        h.rpc.mockResolvedValue({ applied: true });
        render(<ShortListPage />);
        const r = await row('o5');
        expect(r.textContent).toContain('can bring 40 SCU');
        fireEvent.click(within(r).getByRole('button', { name: /^Received/ }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('warehouse:receive_supply', { offerId: 'o5' }));
    });

    it('a member whose row went is said in words, never a blank', async () => {
        setShort([kitLine()], [], supply('kit', [kitAsk({ offers: [{ ...offer('o6', 8, '', 3), memberId: null, member: undefined }] })]));
        render(<ShortListPage />);
        expect((await row('o6')).textContent).toContain('A former member');
    });
});

describe('an ask whose line has left the list', () => {
    beforeEach(() => { h.perms = new Set(MANAGER); });

    it('stays answerable: its offers, Received and Stop asking, under a card head in the accent', async () => {
        setShort([], [stockLine()], supply('kit', [kitAsk({ offers: TWO_OFFERS })]));
        render(<ShortListPage />);
        const head = await screen.findByRole('heading', { name: 'Also asked of members' });
        expect(head.className).toMatch(/\btext-accent\b/);
        const ask = await screen.findByTestId('off-list-ask-k1');
        expect(within(ask).getByText('2 offers')).toBeInTheDocument();
        expect(within(ask).getAllByRole('button', { name: /^Received/ })).toHaveLength(2);
        fireEvent.click(within(ask).getByRole('button', { name: /^Stop asking/ }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('qm:close_supply', { askId: 'k1' }));
    });

    it('stands even when every level is met', async () => {
        setShort([], [], supply('kit', [kitAsk({ offers: TWO_OFFERS })]));
        render(<ShortListPage />);
        expect(await screen.findByText('Every level is met.')).toBeInTheDocument();
        expect(await screen.findByTestId('off-list-ask-k1')).toBeInTheDocument();
    });

    it('is not drawn for a reader who cannot answer it', async () => {
        h.perms = new Set(['qm:view', 'warehouse:view']);
        setShort([], [stockLine()], supply('kit', [kitAsk()]));
        render(<ShortListPage />);
        await screen.findByText('Agricium');
        expect(screen.queryByRole('heading', { name: 'Also asked of members' })).toBeNull();
    });
});

// ── The member's hub ───────────────────────────────────────────────────────────────────────────────────────────

const MEMBER = ['qm:view', 'qm:request', 'warehouse:view', 'warehouse:request'];
const MINE = { issuances: { state: 'ok', data: [] }, unitAsks: { state: 'ok', data: [] }, counts: { state: 'ok', data: { lifetime: { onTime: 0, late: 0, damaged: 0, writtenOff: 0, wiped: 0, holding: 0, overdue: 0 }, byEra: [] } }, era: { state: 'ok', data: null } };
const own = (x: Record<string, unknown> = {}) => ({ id: 'd1', askId: 'x1', itemName: 'Medkit', placeName: 'Armoury', unit: null, quantity: 4, status: 'declined', declineReason: 'Enough of these already', createdAt: iso(5), updatedAt: iso(2), ...x });

function setHub(kit: unknown, stock: unknown) {
    h.subsets = { qm_mine: MINE, 'logistics_supply:kit': kit, 'logistics_supply:commodity': stock };
}
const panel = () => screen.findByRole('region', { name: 'The org is asking for' });

describe('"The org is asking for" on the member hub', () => {
    beforeEach(() => { h.perms = new Set(MEMBER); });

    it('lists what is asked, its card head in the accent', async () => {
        setHub(supply('kit', [kitAsk()]), supply('commodity', [stockAsk()]));
        render(<LogisticsView page="hub" />);
        const p = await panel();
        expect(within(p).getByRole('heading', { name: 'The org is asking for' }).className).toMatch(/\btext-accent\b/);
        expect((await screen.findByTestId('supply-ask-k1')).textContent).toContain('20 wanted');
        expect((await screen.findByTestId('supply-ask-c1')).textContent).toContain('1,200 SCU wanted');
    });

    it('I can bring [n]: offered through the store of the ask, then re-read', async () => {
        setHub(supply('kit', [kitAsk()]), supply('commodity', [stockAsk()]));
        h.rpc.mockImplementation(async (a: string) => {
            if (a === 'qm:offer_supply') h.subsets['logistics_supply:kit'] = supply('kit', [kitAsk({ myOffer: { id: 'mine', quantity: 5 } })]);
            return a.endsWith('offer_supply') ? { offerId: 'mine' } : [];
        });
        render(<LogisticsView page="hub" />);
        const kit = await screen.findByTestId('supply-ask-k1');
        fireEvent.change(within(kit).getByRole('textbox', { name: 'I can bring, of Cure pack' }), { target: { value: '5' } });
        fireEvent.click(within(kit).getByRole('button', { name: 'Offer: Cure pack' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('qm:offer_supply', { askId: 'k1', quantity: 5 }));
        await waitFor(() => expect(screen.getByTestId('supply-ask-k1').textContent).toContain('Your offer: 5'));
        const stock = screen.getByTestId('supply-ask-c1');
        fireEvent.change(within(stock).getByRole('textbox', { name: 'I can bring, of Agricium' }), { target: { value: '1,200' } });
        fireEvent.click(within(stock).getByRole('button', { name: 'Offer: Agricium' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('warehouse:offer_supply', { askId: 'c1', quantity: 1200 }));
    });

    it('takes a whole number only: nothing to send until there is one', async () => {
        setHub(supply('kit', [kitAsk()]), supply('commodity', []));
        render(<LogisticsView page="hub" />);
        const kit = await screen.findByTestId('supply-ask-k1');
        const button = within(kit).getByRole('button', { name: 'Offer: Cure pack' });
        const input = within(kit).getByRole('textbox') as HTMLInputElement;
        expect(button).toBeDisabled();
        fireEvent.change(input, { target: { value: 'abc' } });
        expect(input.value).toBe('');
        fireEvent.change(input, { target: { value: '0' } });
        expect(within(kit).getByRole('alert')).toHaveTextContent('A quantity is 1 to');
        expect(button).toBeDisabled();
        fireEvent.click(button);
        expect(h.rpc.mock.calls.some(([a]) => a === 'qm:offer_supply')).toBe(false);
    });

    it('a refusal (a kit suspension) says why, and the form stays', async () => {
        setHub(supply('kit', [kitAsk()]), supply('commodity', []));
        h.rpc.mockImplementation(async (a: string) => { if (a === 'qm:offer_supply') throw new Error('You are under a kit suspension.'); return []; });
        render(<LogisticsView page="hub" />);
        const kit = await screen.findByTestId('supply-ask-k1');
        fireEvent.change(within(kit).getByRole('textbox'), { target: { value: '5' } });
        fireEvent.click(within(kit).getByRole('button', { name: 'Offer: Cure pack' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith("That didn't go through", null, '', expect.objectContaining({ description: 'You are under a kit suspension.' })));
        expect(within(screen.getByTestId('supply-ask-k1')).getByRole('textbox')).toBeInTheDocument();
    });

    it('your offer and Withdraw, in place of the form', async () => {
        setHub(supply('kit', [kitAsk({ myOffer: { id: 'mine', quantity: 5 } })]), supply('commodity', []));
        h.rpc.mockImplementation(async (a: string) => (a.endsWith('withdraw_supply_offer') ? { applied: true } : []));
        render(<LogisticsView page="hub" />);
        const kit = await screen.findByTestId('supply-ask-k1');
        expect(kit.textContent).toContain('Your offer: 5');
        expect(within(kit).queryByRole('textbox')).toBeNull();
        fireEvent.click(within(kit).getByRole('button', { name: 'Withdraw: Cure pack' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('qm:withdraw_supply_offer', { offerId: 'mine' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Offer withdrawn', null, '', expect.anything()));
    });

    it('a member sees only their own offer: nobody else\'s, no manager\'s act, whatever the answer holds', async () => {
        setHub(supply('kit', [kitAsk({ myOffer: { id: 'mine', quantity: 5 }, offers: TWO_OFFERS })]), supply('commodity', []));
        render(<LogisticsView page="hub" />);
        const p = await panel();
        await screen.findByTestId('supply-ask-k1');
        expect(p.textContent).not.toMatch(/R\. Voss|L\. Brandt|offers/);
        expect(within(p).queryByRole('button', { name: /^Received/ })).toBeNull();
        expect(within(p).queryByRole('button', { name: /^Decline/ })).toBeNull();
    });

    it('what became of their offers: a decline\'s words, a received; gone after a month', async () => {
        setHub(supply('kit', [], { mine: [own(), own({ id: 'old', itemName: 'Ancient kit', updatedAt: iso(31) })] }), supply('commodity', [], { mine: [own({ id: 'd2', itemName: 'Quantanium', unit: 'SCU', quantity: 40, status: 'received', declineReason: null })] }));
        render(<LogisticsView page="hub" />);
        const p = await panel();
        await within(p).findByText(/“Enough of these already”/);
        expect(p.textContent).toContain('4× Medkit');
        expect(p.textContent).toContain('40 SCU Quantanium');
        expect(within(p).getByText('Received')).toHaveAttribute('data-status', 'Received');
        expect(within(p).getByText('Declined')).toHaveAttribute('data-status', 'Declined');
        expect(p.textContent).not.toContain('Ancient kit');
    });

    it('a failed read is Unavailable, never nothing asked', async () => {
        setHub(new Error('down'), new Error('down'));
        render(<LogisticsView page="hub" />);
        const p = await panel();
        const line = await within(p).findByText(/Couldn.t read what the org is asking for/);
        expect(line.closest('[role="status"]')).toHaveAttribute('data-read-failed');
    });

    it('one store failing keeps the other, and names what is missing', async () => {
        setHub(new Error('down'), supply('commodity', [stockAsk()]));
        render(<LogisticsView page="hub" />);
        const p = await panel();
        await screen.findByTestId('supply-ask-c1');
        await within(p).findByText(/Couldn.t read the kit the org is asking for/);
    });

    it('an answer in the wrong shape is a failed read: asks, then mine, each alone', async () => {
        setHub({ ...supply('kit', []), asks: 'nope' }, supply('commodity', []));
        const first = render(<LogisticsView page="hub" />);
        await within(await panel()).findByText(/Couldn.t read the kit the org is asking for/);
        first.unmount();
        setHub({ ...supply('kit', []), mine: null }, supply('commodity', []));
        render(<LogisticsView page="hub" />);
        await within(await panel()).findByText(/Couldn.t read the kit the org is asking for/);
    });

    it('nothing asked and nothing decided: no panel stands empty', async () => {
        setHub(supply('kit', []), supply('commodity', []));
        render(<LogisticsView page="hub" />);
        await waitFor(() => expect(h.asked.some((s) => s.includes('kind=commodity'))).toBe(true));
        await screen.findByRole('heading', { name: 'Your kit' });
        await waitFor(() => expect(screen.queryByRole('region', { name: 'The org is asking for' })).toBeNull());
    });

    it('asks only of a store the member can offer to', async () => {
        h.perms = new Set(['qm:view', 'qm:request', 'warehouse:view']);
        setHub(supply('kit', [kitAsk()]), supply('commodity', [stockAsk()]));
        render(<LogisticsView page="hub" />);
        await screen.findByTestId('supply-ask-k1');
        expect(screen.queryByTestId('supply-ask-c1')).toBeNull();
        expect(h.asked.filter((s) => s.startsWith('logistics_supply')).some((s) => s.includes('commodity'))).toBe(false);
    });

    it('a member with no request permission reads nothing and gets no panel', async () => {
        h.perms = new Set(['qm:view', 'warehouse:view']);
        setHub(supply('kit', [kitAsk()]), supply('commodity', [stockAsk()]));
        render(<LogisticsView page="hub" />);
        await screen.findByRole('heading', { name: 'Your kit' });
        expect(h.asked.some((s) => s.startsWith('logistics_supply'))).toBe(false);
        expect(screen.queryByRole('region', { name: 'The org is asking for' })).toBeNull();
    });

    it('an ask opening reaches them on the notice relay', async () => {
        setHub(supply('kit', []), supply('commodity', []));
        render(<LogisticsView page="hub" />);
        await screen.findByRole('heading', { name: 'Your kit' });
        await waitFor(() => expect(h.asked.some((s) => s.includes('logistics_supply') && s.includes('kind=kit'))).toBe(true));
        h.subsets['logistics_supply:kit'] = supply('kit', [kitAsk()]);
        window.dispatchEvent(new Event('app:realtime:notification-update'));
        expect(await screen.findByTestId('supply-ask-k1', undefined, { timeout: timeBudget(3000) })).toBeInTheDocument();
    });
});

beforeEach(() => {
    h.perms = new Set();
    h.features = ON;
    h.subsets = {};
    h.asked = [];
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => null);
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
    h.addToast.mockClear();
    h.csv.mockClear();
});
