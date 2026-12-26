import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent, act } from '@testing-library/react';
import type { ViewGateContext } from '../lib/navManifest';
import { timeBudget } from './helpers/timeBudget';

/**
 * The Logistics roof. Pins.
 *   - who reaches what (logisticsReach and the nav gates): a manager the org hub, everyone else the member hub, a
 *     Client never; a part whose module is off is not drawn and never named; each control on its own permission;
 *   - hidden, never greyed: a control the viewer cannot use is absent, not disabled;
 *   - A failed read says Unavailable and never draws a zero; a count that could not be read is not summed.
 *   - the Warehouse-off org's member side never mentions Warehouse (1m);
 *   - the ledger and the short list's CSV are defused and say their cut; the record is counts, never a score.
 */

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    features: {} as Record<string, unknown>,
    isClient: false,
    subsets: {} as Record<string, unknown>,
    asked: [] as string[],
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => []),
    setActiveView: vi.fn(),
    wh: { stock: [] as unknown[], requests: [] as unknown[] },
    // The bundle's read answers the lengths of the bundle in place, as WarehouseProvider's does.
    refreshWarehouse: async () => ({ stock: h.wh.stock.length, requests: h.wh.requests.length, catalog: 0 }),
    noCatalog: [] as unknown[],
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => String(s ?? '').slice(0, 10), time: (s?: string | null) => String(s ?? '').slice(11, 16), prefs: {} }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 7, name: 'M. Sovik' }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { features: h.features } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: h.setActiveView }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
vi.mock('../contexts/DataCoreContext', () => ({ REALTIME_RECONNECTED_EVENT: 'app:realtime:reconnected' }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], members: [], units: [] }) }));
// The Overview's Warehouse door reads the Warehouse store's own data (its bundle, checked against its aggregate).
vi.mock('../contexts/WarehouseContext', () => ({
    // Stable like the provider's own (a fresh function each render would re-run the store's read for ever).
    useWarehouse: () => ({ refreshWarehouse: h.refreshWarehouse, warehouseCatalog: h.noCatalog, warehouseStock: h.wh.stock, warehouseRequests: h.wh.requests }),
}));
vi.mock('../contexts/QuartermasterContext', () => ({
    activePlaces: (ps: Array<{ archivedAt?: string | null }>) => ps.filter((p) => !p.archivedAt),
    useQuartermaster: () => ({ places: [], placesStatus: 'ready', placesArchivedCount: 0, refreshPlaces: async () => undefined }),
}));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: h.isClient, features: h.features, governmentsEnabled: false }),
}));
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

const {
    logisticsReach, recordSentence, mergeShort, unchasedMeta, movementLine, movementsCsv, shortCsv, shortAct, pairTransfers,
    movementWhat,
} = await import('../components/views/logistics/logisticsModel');
const { canOpenView } = await import('../lib/viewGates');
const { visibleNav, labelForView } = await import('../lib/navManifest');
const LogisticsView = (await import('../components/views/logistics/LogisticsView')).default;
const { resetStoreCounts } = await import('../hooks/useStoreCounts');

/** The aggregates the doors read beside their lists (warehouse:get_overview, qm:get_overview); every other RPC answers []. */
const rpcDefault = async (a: string): Promise<unknown> => {
    if (a === 'warehouse:get_overview') return { totalStocks: h.wh.stock.length, totalOnHand: 0, totalReserved: 0, lowStockCount: 0, openRequestCount: h.wh.requests.length, catalogueCount: 0 };
    if (a === 'qm:get_overview') return { totalItems: 77, distinctSkus: 9, itemsOnIssue: 17, overdueCount: 0, pendingRequests: 0, recentIssuances: [] };
    return [];
};

const ALL_ON = { quartermaster: { enabled: true }, warehouse: { enabled: true }, blueprints: { enabled: true } };
const WH_OFF = { quartermaster: { enabled: true }, warehouse: { enabled: false }, blueprints: { enabled: true } };
const MEMBER = ['qm:view', 'qm:request', 'warehouse:view', 'warehouse:request', 'blueprint:view', 'blueprint:request'];
const OFFICER = [...MEMBER, 'qm:manage', 'warehouse:manage', 'blueprint:manage', 'blueprint:craft', 'org:places:view', 'org:places:manage', 'admin:data:era'];
const CLIENT = ['blueprint:view', 'blueprint:request', 'marketplace:view'];

const viewer = (perms: string[], features: Record<string, unknown> = ALL_ON, isClient = false) => {
    const has = (p: string) => perms.includes(p);
    const on = (k: string) => {
        const f = features[k] as { enabled?: boolean } | undefined;
        return f?.enabled === true;
    };
    return { has, on: on as (k: 'quartermaster' | 'warehouse' | 'blueprints') => boolean, isClient };
};
const gate = (perms: string[], features: Record<string, unknown> = ALL_ON, isClient = false): ViewGateContext => ({
    hasPermission: (p) => perms.includes(p), isClient, features: features as ViewGateContext['features'], governmentsEnabled: false,
});

const mine = (issuances: unknown[]) => ({
    issuances: { state: 'ok', data: issuances },
    counts: { state: 'ok', data: { lifetime: { onTime: 29, late: 1, damaged: 1, writtenOff: 0, wiped: 0, holding: 1, overdue: 0 }, byEra: [] } },
    era: { state: 'ok', data: { number: 1, name: null, startedAt: null } },
    unitAsks: { state: 'ok', data: [] },
});

beforeEach(() => {
    h.perms = new Set(MEMBER);
    h.features = ALL_ON;
    h.isClient = false;
    h.subsets = {};
    h.asked = [];
    h.rpc.mockReset();
    h.rpc.mockImplementation(rpcDefault);
    h.setActiveView.mockReset();
    h.wh = { stock: [], requests: [] };
    resetStoreCounts();
});

describe('who reaches what', () => {
    it('a manager gets the org hub, a member the member hub, a Client and an org with all three off nothing', () => {
        expect(logisticsReach(viewer(OFFICER)).version).toBe('org');
        expect(logisticsReach(viewer(MEMBER)).version).toBe('member');
        expect(logisticsReach(viewer([...OFFICER], ALL_ON, true)).version).toBe('none');
        expect(logisticsReach(viewer(OFFICER, { quartermaster: { enabled: false } })).version).toBe('none');
    });

    it('each part is its permission AND its module', () => {
        const off = logisticsReach(viewer(OFFICER, WH_OFF));
        expect(off.commodityShort).toBe(false);
        expect(off.doors.warehouse).toBeNull();
        expect(off.kitShort).toBe(true);
        expect(logisticsReach(viewer(MEMBER, WH_OFF)).withdraw).toBe(false);
        const m = logisticsReach(viewer(MEMBER));
        expect(m.askKit).toBe(true);
        // Browsing what the QM holds is offered beside asking for it (1c draws both).
        expect(m.browseKit).toBe(true);
        expect(logisticsReach(viewer(['qm:view'])).askKit).toBe(false);
        expect(logisticsReach(viewer(['qm:view'])).browseKit).toBe(true);
        expect(logisticsReach(viewer(['blueprint:view'])).requestCraft).toBe(false);
        // A member reads no org queue, whatever else they hold.
        for (const k of ['kitQueue', 'overdue', 'work', 'moving'] as const) expect(m[k]).toBe(false);
        expect(m.doors.warehouse).not.toBe('org');
    });

    it('the nav: Logistics for any member while a store is on, never for a Client; each page on its own gate', () => {
        expect(canOpenView('logistics', gate(['user:toggle_duty']))).toBe(true);
        expect(canOpenView('logistics', gate(OFFICER, {}))).toBe(false);
        expect(canOpenView('logistics', gate(CLIENT, ALL_ON, true))).toBe(false);
        expect(visibleNav(gate(CLIENT, ALL_ON, true)).pinned.map((i) => i.view)).not.toContain('logistics');
        const assets = visibleNav(gate(OFFICER)).groups.find((g) => g.key === 'assets')?.items.map((i) => i.view);
        // Blueprints' door is Logistics (its own row is a Client's); it keeps its own gate.
        expect(assets).toEqual(['logistics']);
        expect(canOpenView('blueprints', gate(OFFICER))).toBe(true);
        // Quartermaster and Warehouse keep their old gates and names, under the roof.
        expect(canOpenView('quartermaster', gate(['user:toggle_duty']))).toBe(false);
        expect(canOpenView('quartermaster', gate(['qm:view']))).toBe(true);
        expect(labelForView('quartermaster')).toBe('Quartermaster');
        expect(canOpenView('warehouse', gate(['warehouse:view'], WH_OFF))).toBe(false);
        // Places opens on org:places:view even with every store off; a Client never.
        expect(canOpenView('logistics-places', gate(['org:places:view'], {}))).toBe(true);
        expect(canOpenView('logistics-places', gate(['org:places:view'], ALL_ON, true))).toBe(false);
        expect(canOpenView('logistics-era', gate(MEMBER))).toBe(false);
        expect(canOpenView('logistics-era', gate([...MEMBER, 'admin:data:era']))).toBe(true);
        expect(canOpenView('logistics-movements', gate(['qm:view'], { quartermaster: { enabled: true } }))).toBe(false);
        expect(canOpenView('logistics-movements', gate(['qm:manage'], { quartermaster: { enabled: true } }))).toBe(true);
    });
});

describe('the screens', () => {
    it('a Client never reaches Logistics: one line, no chrome, nothing read', async () => {
        h.perms = new Set(CLIENT);
        h.isClient = true;
        render(<LogisticsView page="hub" />);
        expect(screen.getByText("This page isn't available.")).toBeInTheDocument();
        expect(screen.queryByRole('navigation', { name: 'Logistics' })).not.toBeInTheDocument();
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        expect(h.asked).toEqual([]);
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('the member hub of a Warehouse-off org never mentions Warehouse', async () => {
        h.features = WH_OFF;
        h.subsets = { qm_mine: mine([]) };
        render(<LogisticsView page="hub" />);
        await screen.findByText('You hold no org kit.');
        expect(document.body.textContent).not.toMatch(/warehouse|withdraw|commodit/i);
        expect(h.asked.some((s) => s.startsWith('warehouse'))).toBe(false);
    });

    it('the hub bar names the page, never who is looking (one rule across the module bars)', async () => {
        h.subsets = { qm_mine: mine([]) };
        render(<LogisticsView page="hub" />);
        await screen.findByText('You hold no org kit.');
        expect(document.querySelector('[data-module-header]')).not.toHaveTextContent('M. Sovik');
    });

    it('controls are hidden, never greyed: a member who cannot ask for kit has no Ask for kit at all', async () => {
        h.perms = new Set(['qm:view', 'blueprint:view']);
        h.subsets = { qm_mine: mine([]) };
        render(<LogisticsView page="hub" />);
        await screen.findByText('You hold no org kit.');
        expect(screen.queryByRole('button', { name: /Ask for kit/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Request a craft/ })).not.toBeInTheDocument();
        // Browsing is the door itself; its name is the way into the store (the old "Browse what's available").
        fireEvent.click(within(screen.getByTestId('door-quartermaster')).getByRole('link', { name: 'Quartermaster' }));
        expect(h.setActiveView).toHaveBeenCalledWith('quartermaster');
        for (const b of screen.getAllByRole('button')) expect(b).not.toBeDisabled();
    });

    it('the member reads their record as counts, and overdue kit says how to return it (the Q-Record\'s chip and line, no button)', async () => {
        const now = Date.now();
        h.subsets = { qm_mine: mine([{
            id: 1, inventory: { catalog: { name: 'P4-AR carbine', category: 'weapon' } }, quantity: 1, status: 'active',
            issuedAt: new Date(now - 20 * 864e5).toISOString(), dueBackAt: new Date(now - 9 * 864e5).toISOString(), isOverdue: true, createdAt: new Date(now - 20 * 864e5).toISOString(),
        }]) };
        render(<LogisticsView page="hub" />);
        expect(await screen.findByRole('img', { name: '29 of 31 back on time' })).toBeInTheDocument();
        expect(screen.getByText('29 of 31 back on time, 1 late, 1 damaged.')).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/%|good standing/i);
        expect(screen.queryByRole('button', { name: /Return it/ })).toBeNull();
        expect(within(screen.getByRole('region', { name: 'Signed out to you' })).getByText('Overdue')).toBeInTheDocument();
        expect(within(screen.getByRole('region', { name: 'Signed out to you' })).getByText('Hand it to a quartermaster.')).toBeVisible();
        // The Quartermaster door names it too, in its own line.
        expect(screen.getByTestId('door-quartermaster')).toHaveTextContent('P4-AR carbine is 9 days over. Hand it to a quartermaster.');
    });
    it("A unit ask you filed is in What you've asked for, a decline with its words; a closed one is not; that part failing says so", async () => {
        const ask = (x: Record<string, unknown>) => ({ id: 'a', unitId: 3, unitName: 'Rescue 3', reason: 'Kit', createdAt: new Date(Date.now() - 2 * 864e5).toISOString(), status: 'requested', declineReason: null, decidedAt: null, lines: [], ...x });
        h.subsets = { qm_mine: { ...mine([]), unitAsks: { state: 'ok', data: [
            ask({}),
            ask({ id: 'b', unitName: 'Escort 2', status: 'declined', declineReason: 'Promised elsewhere.', decidedAt: '2026-11-01T00:00:00.000Z' }),
            ask({ id: 'c', unitName: 'Salvage 1', status: 'issued' }),
        ] } } };
        const first = render(<LogisticsView page="hub" />);
        const panel = await screen.findByRole('region', { name: "What you've asked for" });
        expect(panel).toHaveTextContent('Rescue 3 · unit request, waiting 2 days');
        expect(panel).toHaveTextContent('With QM');
        expect(panel).toHaveTextContent('Escort 2 · unit request');
        expect(panel).toHaveTextContent('Promised elsewhere.');
        expect(panel).not.toHaveTextContent('Salvage 1');
        first.unmount();
        h.subsets = { qm_mine: { ...mine([]), unitAsks: { state: 'unavailable' } } };
        render(<LogisticsView page="hub" />);
        const failed = await screen.findByRole('region', { name: "What you've asked for" });
        expect(within(failed).getByRole('status')).toHaveTextContent("Couldn't read");
        expect(failed).not.toHaveTextContent('Nothing asked for yet.');
    });
    it('An ask the member took back reads Withdrawn with no words quoted; a quartermaster\'s decline stays Declined with its own', async () => {
        const kit = (x: Record<string, unknown>) => ({ inventory: { catalog: { name: 'Medkit', category: 'medical' } }, quantity: 1, status: 'declined', issuedToUserId: 7, requestedByUserId: 7, declinedAt: '2026-11-30T00:00:00.000Z', createdAt: '2026-11-29T00:00:00.000Z', ...x });
        h.subsets = { qm_mine: mine([
            kit({ id: 1, closedByUserId: 7, declineReason: 'Withdrawn.' }),
            kit({ id: 2, closedByUserId: 2, declineReason: 'Heavy team only.', inventory: { catalog: { name: 'P4-AR carbine', category: 'weapon' } } }),
        ]) };
        render(<LogisticsView page="hub" />);
        const panel = await screen.findByRole('region', { name: "What you've asked for" });
        const rows = within(panel).getAllByRole('listitem');
        const withdrawn = rows.find((r) => r.textContent?.includes('Medkit'))!;
        const declined = rows.find((r) => r.textContent?.includes('P4-AR carbine'))!;
        expect(withdrawn).toHaveTextContent('Withdrawn');
        expect(withdrawn).not.toHaveTextContent('Declined');
        expect(withdrawn).not.toHaveTextContent('Withdrawn.');
        expect(declined).toHaveTextContent('Declined');
        expect(declined).toHaveTextContent('Heavy team only.');
    });
    it('The member reaches their whole Q-Record from the hub (Your kit), now the personnel record carries no kit', async () => {
        h.subsets = { qm_mine: mine([]) };
        render(<LogisticsView page="hub" />);
        fireEvent.click(await screen.findByTestId('hub-your-kit'));
        expect(screen.getByTestId('hub-your-kit')).toHaveTextContent('Open');
        expect(screen.getByRole('heading', { name: 'Your kit' })).toBeInTheDocument();
        expect(h.setActiveView).toHaveBeenCalledWith('quartermaster-record');
    });
    it('The way to the Q-Record is drawn whatever the hub read did (a failed read still has it)', async () => {
        h.subsets = { qm_mine: new Error('down') };
        render(<LogisticsView page="hub" />);
        fireEvent.click(await screen.findByTestId('hub-your-kit'));
        expect(h.setActiveView).toHaveBeenCalledWith('quartermaster-record');
    });

    it('A queue that failed says Unavailable, and the total is not claimed', async () => {
        h.perms = new Set(OFFICER);
        h.subsets = {
            'logistics_short:kit': { kind: 'kit', rows: [], total: 0, levelled: 3, meta: { cap: 12, returned: 0, saturated: false, oldestIncludedAt: null } },
            'logistics_short:commodity': new Error('down'),
            qm_queue: new Error('down'),
            qm_overdue: { rows: [], total: 0 },
            logistics_movements: { rows: [], next: null, windowDays: 30, kinds: ['kit'] },
            logistics_work: { since: new Date().toISOString(), rows: [], kinds: [] },
        };
        h.wh = { stock: [], requests: [{ id: 'w', status: 'pending', requestedByUserId: 9, requestedQuantity: 2000, stock: { catalog: { unit: 'SCU' } } }] };
        render(<LogisticsView page="hub" />);
        // The queue's failure is said on the Quartermaster door, and its button is never filled for a count it could not read.
        const qm = await screen.findByTestId('door-quartermaster');
        await waitFor(() => expect(qm).toHaveTextContent("Couldn't read the kit requests."));
        expect(qm).not.toHaveAttribute('data-waits');
        expect(within(qm).getByRole('button', { name: 'Work requests' })).not.toHaveClass('shadow-accent');
        // ... and the section row claims no count for it (never a 0 for "could not tell").
        const row = screen.getByRole('navigation', { name: 'Logistics' }).querySelector('[data-module-sections]') as HTMLElement;
        expect(within(row).getByRole('link', { name: /^Quartermaster/ }).querySelector('[data-section-count]')).toBeNull();
        const wh = screen.getByTestId('door-warehouse');
        await waitFor(() => expect(wh).toHaveTextContent('1 withdrawal to approve, 2,000 SCU in all.'));
        expect(wh).toHaveAttribute('data-waits');
        const short = screen.getByRole('region', { name: "What's short" });
        await waitFor(() => expect(within(short).getByText(/Couldn't read commodity levels/)).toBeInTheDocument());
        expect(within(short).queryByText('Every level is met.')).not.toBeInTheDocument();
        expect(within(short).queryByText(/0 below level/)).not.toBeInTheDocument();
    });

    it('The org hub\'s kit rows open the request queue, never the armoury', async () => {
        h.perms = new Set(OFFICER);
        h.subsets = {
            'logistics_short:kit': { kind: 'kit', rows: [], total: 0, levelled: 3, meta: { cap: 12, returned: 0, saturated: false, oldestIncludedAt: null } },
            'logistics_short:commodity': { kind: 'commodity', rows: [], total: 0, levelled: 0, meta: { cap: 12, returned: 0, saturated: false, oldestIncludedAt: null } },
            qm_queue: { rows: [], total: 2 },
            qm_overdue: { rows: [{ id: 41, chaseCount: 0, dueBackAt: new Date(Date.now() - 2 * 864e5).toISOString() }], total: 1 },
            logistics_movements: { rows: [], next: null, windowDays: 30, kinds: ['kit'] },
            logistics_work: { since: new Date().toISOString(), rows: [], kinds: [] },
        };
        render(<LogisticsView page="hub" />);
        // The queue and the overdue kit nobody chased are the Quartermaster door's lines; its one button is the queue.
        const qm = await screen.findByTestId('door-quartermaster');
        await waitFor(() => expect(qm).toHaveTextContent('2 kit requests wait on you.'));
        expect(qm).toHaveTextContent('1 overdue, not chased. One 2 days over.');
        fireEvent.click(within(qm).getByRole('button', { name: 'Work requests' }));
        expect(h.setActiveView.mock.calls.map(([v]) => v)).toEqual(['quartermaster-requests']);
    });

    it('a member never asks for an org queue', async () => {
        h.subsets = { qm_mine: mine([]) };
        render(<LogisticsView page="hub" />);
        await screen.findByText('You hold no org kit.');
        for (const s of ['qm_queue', 'qm_overdue', 'logistics_work', 'logistics_movements', 'warehouse_requests', 'logistics_short']) {
            expect(h.asked.some((a) => a.startsWith(s))).toBe(false);
        }
        // A member's doors read what is theirs and the stores' own member reads, never a manager's figures or board.
        const asked = h.rpc.mock.calls.map(([a, p]) => `${a}${(p as { status?: string } | undefined)?.status ? `:${(p as { status: string }).status}` : ''}`);
        expect(asked).not.toContain('qm:get_overview');
        expect(asked).not.toContain('blueprint:list_requests:open');
    });
});

describe('the rules the panels read', () => {
    it('one short list, worst first, kit and commodities together', () => {
        const kit = [{ refId: 1, placeId: 1, placeName: 'A', catalogId: 1, itemName: 'Armour', unit: null, held: 7, minLevel: 12 }];
        const stock = [{ refId: 2, placeId: 1, placeName: 'A', catalogId: 2, itemName: 'Agricium', unit: 'SCU', held: 300, minLevel: 2000 }];
        expect(mergeShort(kit, stock).map((l) => l.itemName)).toEqual(['Agricium', 'Armour']);
        const csv = shortCsv(mergeShort(kit, [{ ...stock[0], itemName: '=HYPERLINK("x")' }]), 'Below level, the first 2 of 9');
        expect(csv.split('\r\n')[0]).toBe('"Below level, the first 2 of 9"');
        expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    });

    it('queue lines: overdue counted only when nobody chased it', () => {
        const now = Date.UTC(2026, 9, 5);
        expect(unchasedMeta([
            { chaseCount: 0, dueBackAt: new Date(now - 9 * 864e5).toISOString() },
            { chaseCount: 1, dueBackAt: new Date(now - 20 * 864e5).toISOString() },
        ], now)).toEqual({ count: 1, meta: 'One 9 days over' });
    });

    it('the record is counts; a loss leads with its word; the ledger CSV says its window', () => {
        expect(recordSentence({ onTime: 0, late: 0, damaged: 0, writtenOff: 0, wiped: 0, holding: 0, overdue: 0 })).toBe('Nothing drawn yet.');
        const loss = { kind: 'kit' as const, id: 'kit:1', at: '2026-10-05T12:07:00Z', reason: 'loss', delta: -4, itemName: 'cure pack', unit: null, actor: { id: 1, name: 'D. Okonkwo' }, party: null, place: null, eraId: null };
        expect(movementLine(loss)).toEqual({ who: null, lead: 'Loss recorded', text: '4× cure pack, signed by D. Okonkwo' });
        const csv = movementsCsv([loss], 'Movements, last 30 days');
        expect(csv.split('\r\n')[0]).toBe('"Movements, last 30 days"');
        expect(csv).toContain('"Loss 4× cure pack"');
    });
});

describe('Places (1d)', () => {
    it('a manager finds the place in the catalogue, names their part of it, and the create carries the pin', async () => {
        h.perms = new Set(['org:places:view', 'org:places:manage']);
        h.rpc.mockImplementation(async (a: string) => (a === 'system:search_locations'
            ? [{ id: 901, kind: 'space_station', name: 'Grim HEX', path: 'Stanton > Crusader > Yela > Grim HEX', isArmistice: false }]
            : { id: 77 }));
        render(<LogisticsView page="places" />);
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search the game catalogue' }), { target: { value: 'grim hex' } });
        const pick = await screen.findByRole('button', { name: /Grim HEX/ });
        expect(pick).toHaveTextContent('No armistice');
        fireEvent.click(pick);
        const form = screen.getByRole('form', { name: 'Name your part of it' });
        fireEvent.change(within(form).getByRole('textbox', { name: 'Your label' }), { target: { value: ' Bay 1 ' } });
        fireEvent.click(within(form).getByRole('button', { name: 'Add place' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('org:places:create', { name: 'Bay 1', type: 'hangar', platformLocationId: 901 }));
    });

    it('a viewer who cannot manage places has no add flow at all', () => {
        h.perms = new Set(['org:places:view']);
        h.features = {};
        render(<LogisticsView page="places" />);
        expect(screen.queryByRole('region', { name: 'Add a place' })).not.toBeInTheDocument();
        expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
        // Logistics is off for this org: the breadcrumb names it without linking to a hub the viewer cannot open.
        expect(screen.queryByRole('button', { name: 'Logistics' })).not.toBeInTheDocument();
    });
});

// ── The s2 review's fixes ────────────────────────────────────────────────────────────────────────────────────────

const META = { cap: 12, returned: 0, saturated: false, oldestIncludedAt: null };
const short = (kind: 'kit' | 'commodity', rows: unknown[], total: number, levelled: number) => ({ kind, rows, total, levelled, meta: META });
const move = (id: string, kind: 'kit' | 'commodity' | 'craft', reason: string, extra: Record<string, unknown> = {}) => ({
    kind, id, at: '2026-10-05T10:00:00.000Z', reason, delta: 1, itemName: 'Thing', unit: null, actor: { id: 1, name: 'D. Okonkwo' }, party: null, place: null, eraId: null, ...extra,
});

describe('s2 review: the gates', () => {
    it('the craft panels need blueprint:view, the read the server gates them on', () => {
        const noView = OFFICER.filter((p) => p !== 'blueprint:view');
        const r = logisticsReach(viewer(noView));
        expect(r.craftBoard).toBe(false);
        expect(r.builds).toBe(false);
        expect(r.myCrafts).toBe(false);
        expect(logisticsReach(viewer(OFFICER)).craftBoard).toBe(true);
    });

    it('a member with nothing to read gets no hub and no nav item; one who only reads the warehouse can browse it', () => {
        const qmOff = { quartermaster: { enabled: false }, warehouse: { enabled: true }, blueprints: { enabled: false } };
        expect(logisticsReach(viewer(['user:toggle_duty'], qmOff)).version).toBe('none');
        expect(canOpenView('logistics', gate(['user:toggle_duty'], qmOff))).toBe(false);
        const reader = logisticsReach(viewer(['warehouse:view'], qmOff));
        expect(reader.version).toBe('member');
        expect(reader.browseStock).toBe(true);
        expect(canOpenView('logistics', gate(['warehouse:view'], qmOff))).toBe(true);
    });

    it('Restock only for a qm:manage holder; anyone else opens the item', () => {
        expect(shortAct({ kind: 'kit' }, true)).toBe('Restock');
        expect(shortAct({ kind: 'kit' }, false)).toBe('Open');
        expect(shortAct({ kind: 'commodity' }, false)).toBe('Buy list');
    });
});

describe('s2 review: the org hub', () => {
    const base = () => ({
        'logistics_short:kit': short('kit', [], 0, 4),
        'logistics_short:commodity': short('commodity', [], 0, 2),
        qm_queue: { rows: [], total: 0 },
        qm_overdue: { rows: [], total: 0 },
        warehouse_requests: { warehouseRequests: [] },
        logistics_movements: { rows: [], next: null, windowDays: 30, kinds: ['kit'] },
        logistics_work: { since: new Date().toISOString(), rows: [], kinds: [] },
    });

    it('every queue at zero is one line, and no levels set is never drawn as Clear', async () => {
        h.perms = new Set(OFFICER);
        h.subsets = { ...base(), 'logistics_short:kit': short('kit', [], 0, 0), 'logistics_short:commodity': short('commodity', [], 0, 0) };
        render(<LogisticsView page="hub" />);
        // Every door says its queue is empty in one line, and no door's button is filled.
        await waitFor(() => expect(screen.getByTestId('door-quartermaster')).toHaveTextContent('No kit requests waiting.'));
        await waitFor(() => expect(screen.getByTestId('door-warehouse')).toHaveTextContent('No withdrawals waiting.'));
        await waitFor(() => expect(screen.getByTestId('door-blueprints')).toHaveTextContent('Nothing on the board.'));
        expect(document.querySelectorAll('[data-store-door][data-waits]')).toHaveLength(0);
        for (const b of document.querySelectorAll('[data-store-door] button')) expect(b).not.toHaveClass('shadow-accent');
        const shortPanel = screen.getByRole('region', { name: "What's short" });
        await waitFor(() => expect(within(shortPanel).getByText('No levels set yet.')).toBeInTheDocument());
        expect(within(shortPanel).queryByText('Clear')).not.toBeInTheDocument();
        expect(within(shortPanel).queryByText('Every level is met.')).not.toBeInTheDocument();
    });

    it('every read failed: one notice and one Try again, never a stack of panels', async () => {
        h.perms = new Set(OFFICER);
        h.subsets = {};
        h.rpc.mockImplementation(async () => { throw new Error('down'); });
        render(<LogisticsView page="hub" />);
        const notice = (await screen.findByText("Couldn't read Logistics.")).closest('[data-read-failed="page"]') as HTMLElement;
        expect(notice).toHaveTextContent("Couldn't read Logistics.");
        expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
        expect(document.querySelector('[data-store-doors]')).toBeNull();
    });

    it('a partial short total is a floor, a capped overdue list is a floor, and the craft read is strict', async () => {
        h.perms = new Set(OFFICER);
        const kit = [{ refId: 1, placeId: 1, placeName: 'A', catalogId: 1, itemName: 'Armour', unit: null, held: 7, minLevel: 12 }];
        h.subsets = {
            ...base(),
            'logistics_short:kit': short('kit', kit, 1, 4),
            'logistics_short:commodity': new Error('down'),
            qm_overdue: { rows: [{ id: 1, chaseCount: 0, dueBackAt: new Date(Date.now() - 3 * 864e5).toISOString() }], total: 250 },
        };
        render(<LogisticsView page="hub" />);
        const shortPanel = await screen.findByRole('region', { name: "What's short" });
        await waitFor(() => expect(within(shortPanel).getByText('1+ below level')).toBeInTheDocument());
        // Small kit is a comb, a tooth a unit.
        expect(within(shortPanel).getByRole('img', { name: /7 of 12\. 5 below level\./ })).toBeInTheDocument();
        // The unchased count from a capped overdue list is a floor on the Quartermaster door's line too.
        await waitFor(() => expect(screen.getByTestId('door-quartermaster')).toHaveTextContent('1+ overdue, not chased'));
        expect(h.rpc).toHaveBeenCalledWith('blueprint:list_requests', { strict: true, status: 'open', limit: 500 });
        expect(h.rpc).toHaveBeenCalledWith('blueprint:list_requests', { strict: true });
    });

    it('What\'s moving says Live only when the kit relay feeds every kind in it', async () => {
        h.perms = new Set(OFFICER);
        h.subsets = { ...base(), logistics_movements: { rows: [move('kit:1', 'kit', 'issue')], next: null, windowDays: 30, kinds: ['kit', 'commodity'] } };
        render(<LogisticsView page="hub" />);
        const moving = await screen.findByRole('region', { name: "What's moving" });
        await waitFor(() => expect(within(moving).getByText(/As of/)).toBeInTheDocument());
        expect(within(moving).queryByText('Live')).not.toBeInTheDocument();
    });

    it('a row that arrives live washes once, and the wash clears even when a second arrival lands inside it', async () => {
        h.perms = new Set(['qm:view', 'qm:manage']);
        h.features = { quartermaster: { enabled: true } };
        h.subsets = { ...base(), logistics_movements: { rows: [move('kit:1', 'kit', 'issue')], next: null, windowDays: 30, kinds: ['kit'] } };
        render(<LogisticsView page="hub" />);
        const moving = await screen.findByRole('region', { name: "What's moving" });
        await waitFor(() => expect(within(moving).getByText('Live')).toBeInTheDocument());
        h.subsets.logistics_movements = { rows: [move('kit:2', 'kit', 'issue'), move('kit:1', 'kit', 'issue')], next: null, windowDays: 30, kinds: ['kit'] };
        window.dispatchEvent(new Event('app:realtime:qm-armory-refresh'));
        await waitFor(() => expect(moving.querySelector('[data-fresh]')).not.toBeNull(), { timeout: 3000 });
        h.subsets.logistics_movements = { rows: [move('kit:3', 'kit', 'issue'), move('kit:2', 'kit', 'issue'), move('kit:1', 'kit', 'issue')], next: null, windowDays: 30, kinds: ['kit'] };
        window.dispatchEvent(new Event('app:realtime:qm-armory-refresh'));
        await waitFor(() => expect(moving.querySelectorAll('li')).toHaveLength(3), { timeout: 3000 });
        await waitFor(() => expect(moving.querySelector('[data-fresh]')).toBeNull(), { timeout: 4000 });
    }, timeBudget(12000));
});

describe('s2 review: the ledger', () => {
    const page = (rows: unknown[], kinds: string[], next: unknown = null) => ({ rows, next, windowDays: 30, kinds });

    it('A later page names its own dates; the CSV is every page read; a failed live check says so', async () => {
        h.perms = new Set(OFFICER);
        h.subsets = { logistics_era: { current: { number: 1, name: null, startedAt: null }, eras: [] } };
        const first = page([move('kit:3', 'kit', 'issue', { itemName: 'Armour', at: '2026-10-05T10:00:00.000Z' })], ['kit'], { before: 'b', key: 'kit:3' });
        const second = page([
            move('kit:2', 'kit', 'issue', { itemName: 'Rifle', at: '2026-09-20T10:00:00.000Z' }),
            move('kit:1', 'kit', 'issue', { itemName: 'Helmet', at: '2026-09-12T10:00:00.000Z' }),
        ], ['kit']);
        let probeDown = false;
        let firstReads = 0;
        const api = (await import('../services/apiService')).default as unknown as { getStateSubset: (s: string) => Promise<unknown> };
        const real = api.getStateSubset;
        api.getStateSubset = async (sub: string) => {
            if (!sub.startsWith('logistics_movements')) return real(sub);
            if (/before=/.test(sub)) return second;
            firstReads++;
            if (probeDown && firstReads > 1) throw new Error('down');
            return first;
        };
        const csv: string[] = [];
        const RealBlob = globalThis.Blob;
        globalThis.Blob = class extends RealBlob {
            constructor(parts: BlobPart[], opts?: BlobPropertyBag) { super(parts, opts); csv.push(String(parts[0])); }
        } as typeof Blob;
        const url = URL as unknown as { createObjectURL?: unknown; revokeObjectURL?: unknown };
        const [cou, rou] = [url.createObjectURL, url.revokeObjectURL];
        url.createObjectURL = () => 'blob:x';
        url.revokeObjectURL = () => undefined;
        try {
            render(<LogisticsView page="movements" />);
            await screen.findByText(/Issued 1× Armour/);
            fireEvent.click(within(screen.getByRole('navigation', { name: 'Movement pages' })).getByRole('button', { name: /Older/ }));
            await screen.findByText(/Issued 1× Rifle/);
            // The page's own span, never "Since" (which reads as everything since).
            const meta = document.querySelector('[data-module-meta]') as HTMLElement;
            expect(meta.textContent).toMatch(/^Page 2 · /);
            expect(meta.textContent).not.toMatch(/Since/);
            fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }));
            const out = csv[csv.length - 1];
            expect(out).toMatch(/pages 1 to 2, back to/);
            for (const item of ['Armour', 'Rifle', 'Helmet']) expect(out).toContain(item);
            // A live check that fails says so, quietly, with a way to try again; nothing on screen changes.
            probeDown = true;
            window.dispatchEvent(new Event('app:realtime:qm-armory-refresh'));
            expect(await screen.findByTestId('ledger-stale', {}, { timeout: 3000 })).toHaveTextContent(/Couldn't check for new movements/);
            expect(screen.getByText(/Issued 1× Rifle/)).toBeInTheDocument();
        } finally {
            api.getStateSubset = real;
            globalThis.Blob = RealBlob;
            url.createObjectURL = cou;
            url.revokeObjectURL = rou;
        }
    }, timeBudget(10000));

    it('the kind pills survive a pick, and a failed filter read says Unavailable, never the last filter\'s rows', async () => {
        h.perms = new Set(OFFICER);
        h.subsets = { logistics_era: { current: { number: 1, name: null, startedAt: null }, eras: [] } };
        const answers: Record<string, unknown> = {
            all: page([move('kit:1', 'kit', 'issue', { itemName: 'Armour' }), move('commodity:1', 'commodity', 'restock', { itemName: 'Agricium' })], ['kit', 'commodity', 'craft']),
            kit: page([move('kit:1', 'kit', 'issue', { itemName: 'Armour' })], ['kit']),
            commodity: new Error('down'),
        };
        const api = (await import('../services/apiService')).default as unknown as { getStateSubset: (s: string) => Promise<unknown> };
        const real = api.getStateSubset;
        api.getStateSubset = async (sub: string) => {
            if (!sub.startsWith('logistics_movements')) return real(sub);
            const k = /kinds=(\w+)/.exec(sub)?.[1] ?? 'all';
            const a = answers[k];
            if (a instanceof Error) throw a;
            return a;
        };
        try {
            render(<LogisticsView page="movements" />);
            await screen.findByText(/Issued 1× Armour/);
            fireEvent.click(screen.getByRole('button', { name: /^Kit/ }));
            await waitFor(() => expect(screen.queryByText(/Restocked/)).not.toBeInTheDocument());
            for (const name of [/^Everything/, /^Kit/, /^Commodities/, /^Crafts/, /^Losses only/]) expect(screen.getByRole('button', { name })).toBeInTheDocument();
            fireEvent.click(screen.getByRole('button', { name: /^Commodities/ }));
            await waitFor(() => expect(screen.getByText(/Couldn't read the movements/)).toBeInTheDocument());
            expect(screen.queryByText(/Issued 1× Armour/)).not.toBeInTheDocument();
        } finally {
            api.getStateSubset = real;
        }
    });

    it('a transfer reads as one line, from and to', () => {
        const out = move('commodity:1', 'commodity', 'transfer_out', { delta: -800, unit: 'SCU', itemName: 'Agricium', place: { id: 3, name: 'Bay 3' } });
        const inn = move('commodity:2', 'commodity', 'transfer_in', { delta: 800, unit: 'SCU', itemName: 'Agricium', place: { id: 1, name: 'Bay 1' } });
        const lines = pairTransfers([out, inn] as never);
        expect(lines).toHaveLength(1);
        expect(lines[0].to).toEqual({ id: 1, name: 'Bay 1' });
        expect(movementWhat(lines[0])).toBe('Transferred 800 SCU Agricium');
        expect(movementsCsv(lines, 'w')).toContain('Bay 3 → Bay 1');
        expect(movementWhat(move('kit:5', 'kit', 'era_restore', { itemName: 'P4-AR carbine' }) as never)).toBe('P4-AR carbine: back after the era undo');
    });
});

describe('s2 review: the era', () => {
    it('a phrase typed in lower case starts the era, and the start sends what was typed', async () => {
        h.perms = new Set([...MEMBER, 'admin:data:era']);
        const figures = { era: 4, kit_lines: 2, kit_units: 12, stock_lines: 1, stock_units: 800, scu: 800, issuances: 0, withdrawals: 0, listings: 0 };
        h.subsets = { logistics_era: { current: { number: 3, name: 'Alpha 4.2', startedAt: '2026-05-15T00:00:00Z' }, eras: [], figures: { state: 'ok', data: { figures, phrase: 'START ERA 4' } } } };
        h.rpc.mockImplementation(async () => ({ number: 4, kitLines: 2, stockLines: 1, issuancesWiped: 0, listingsPaused: 0, withdrawalsDenied: [] }));
        render(<LogisticsView page="era" />);
        expect(await screen.findByText('You hold 12 kit items and 800 SCU')).toBeInTheDocument();
        fireEvent.change(screen.getByRole('textbox', { name: 'Name the era' }), { target: { value: 'Alpha 4.3' } });
        fireEvent.change(screen.getByRole('textbox', { name: 'Type START ERA 4' }), { target: { value: 'start era 4' } });
        fireEvent.click(screen.getByRole('button', { name: 'Start era 4' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('logistics:start_era', { name: 'Alpha 4.3', phrase: 'START ERA 4', expected: figures }));
        // Undo is said once on the page, and the era the org is in is marked.
        expect(screen.queryByText(/Undo within/)).not.toBeInTheDocument();
    });

    it('a phrase typed with doubled spaces arms the start, and the start sends the phrase the server checks', async () => {
        h.perms = new Set([...MEMBER, 'admin:data:era']);
        const figures = { era: 4, kit_lines: 2, kit_units: 12, stock_lines: 1, stock_units: 800, scu: 800, issuances: 0, withdrawals: 0, listings: 0 };
        h.subsets = { logistics_era: { current: { number: 3, name: 'Alpha 4.2', startedAt: '2026-05-15T00:00:00Z' }, eras: [], figures: { state: 'ok', data: { figures, phrase: 'START ERA 4' } } } };
        h.rpc.mockImplementation(async () => ({ number: 4, kitLines: 2, stockLines: 1, issuancesWiped: 0, listingsPaused: 0, withdrawalsDenied: [] }));
        render(<LogisticsView page="era" />);
        expect(await screen.findByText('You hold 12 kit items and 800 SCU')).toBeInTheDocument();
        fireEvent.change(screen.getByRole('textbox', { name: 'Name the era' }), { target: { value: 'Alpha 4.3' } });
        fireEvent.change(screen.getByRole('textbox', { name: 'Type START ERA 4' }), { target: { value: 'start  era   4' } });
        fireEvent.click(screen.getByRole('button', { name: 'Start era 4' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('logistics:start_era', { name: 'Alpha 4.3', phrase: 'START ERA 4', expected: figures }));
    });
});

// ── The Overview on the Logistics module header ──────────────────────────────────────────────────────────────
describe('The hub is the Overview section', () => {
    it('Logistics is the h1, Overview the lit section, Summary and Below level its tabs; New era is the Overview\'s action for admin:data:era', async () => {
        h.perms = new Set(['qm:view', 'qm:request', 'admin:data:era']);
        h.subsets = { qm_mine: mine([]) };
        render(<LogisticsView page="hub" />);
        await screen.findByText('You hold no org kit.');
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Logistics$/);
        const lit = screen.getByRole('navigation', { name: 'Logistics' }).querySelector('[data-module-sections] [aria-current="page"]');
        expect(lit).toHaveTextContent(/^Overview/);
        const tabs = screen.getByRole('tablist', { name: 'Overview pages' });
        expect(within(tabs).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Summary', 'Below level']);
        fireEvent.click(screen.getByTestId('logistics-era-open'));
        expect(h.setActiveView).toHaveBeenCalledWith('logistics-era');
    });

    it('without admin:data:era there is no New era anywhere (hidden, never greyed)', async () => {
        h.subsets = { qm_mine: mine([]) };
        render(<LogisticsView page="hub" />);
        await screen.findByText('You hold no org kit.');
        expect(screen.queryByRole('button', { name: /New era/ })).toBeNull();
    });
});

// ── A kit move names both ends, and a regrade in place says what changed ─────────────────
describe('A kit move on Movements, the Overview and the CSV', () => {
    const HANGAR = { id: 1, name: 'Main Hangar' };
    const LORVILLE = { id: 2, name: 'Lorville' };
    /** 068's two halves: one instant, one actor, the same units; each carries its own line's place and condition. */
    const half = (id: string, delta: number, place: { id: number; name: string } | null, condition = 'pristine') => ({
        kind: 'kit', id: `kit:${id}`, at: '2026-12-01T10:00:00.000Z', reason: 'transfer', delta, itemName: 'P4-AR', unit: null,
        actor: { id: 1, name: 'D. Okonkwo' }, party: null, place, eraId: null, condition,
    });
    const CASES = [
        { label: 'out of a line with no place', rows: [half('b', 20, LORVILLE), half('a', -20, null)], what: 'Moved 20× P4-AR', where: /No place\s*to\s*Lorville/, csv: 'No place → Lorville' },
        { label: 'to no place', rows: [half('a', -20, HANGAR), half('b', 20, null)], what: 'Moved 20× P4-AR', where: /Main Hangar\s*to\s*No place/, csv: 'Main Hangar → No place' },
        { label: 'a regrade in place', rows: [half('a', -3, HANGAR), half('b', 3, HANGAR, 'damaged')], what: 'Set 3× P4-AR to damaged', where: /^Main Hangar$/, csv: 'Main Hangar' },
        { label: 'a move that regrades', rows: [half('a', -3, HANGAR), half('b', 3, LORVILLE, 'used')], what: 'Moved 3× P4-AR, set to worn', where: /Main Hangar\s*to\s*Lorville/, csv: 'Main Hangar → Lorville' },
    ] as const;

    for (const c of CASES) {
        it(`Movements draws ${c.label} as one line naming where it went`, async () => {
            h.perms = new Set(OFFICER);
            h.features = { quartermaster: { enabled: true } };
            h.subsets = {
                logistics_era: { current: { number: 1, name: null, startedAt: null }, eras: [] },
                logistics_movements: { rows: [...c.rows], next: null, windowDays: 30, kinds: ['kit'] },
            };
            render(<LogisticsView page="movements" />);
            const row = (await screen.findByText(c.what)).closest('li') as HTMLElement;
            expect(screen.getAllByText(/P4-AR/)).toHaveLength(1);
            const cells = [...row.querySelectorAll(':scope > span')].map((s) => (s.textContent ?? '').trim());
            expect(cells.at(-1)).toMatch(c.where);
            expect(row.textContent).not.toMatch(/Main Hangar\s*to\s*Main Hangar/);
        });
    }

    it('the Overview\'s What\'s moving says the same, actor first', async () => {
        h.perms = new Set(['qm:view', 'qm:manage']);
        h.features = { quartermaster: { enabled: true } };
        const base = {
            'logistics_short:kit': short('kit', [], 0, 4),
            'logistics_short:commodity': short('commodity', [], 0, 2),
            qm_queue: { rows: [], total: 0 },
            qm_overdue: { rows: [], total: 0 },
            warehouse_requests: { warehouseRequests: [] },
            logistics_work: { since: new Date().toISOString(), rows: [], kinds: [] },
        };
        h.subsets = { ...base, logistics_movements: { rows: [...CASES[2].rows, ...CASES[0].rows.map((r) => ({ ...r, id: `${r.id}2`, at: '2026-12-01T09:00:00.000Z' }))], next: null, windowDays: 30, kinds: ['kit'] } };
        render(<LogisticsView page="hub" />);
        const moving = await screen.findByRole('region', { name: "What's moving" });
        await waitFor(() => expect(moving.querySelectorAll('li')).toHaveLength(2));
        const [regrade, move] = [...moving.querySelectorAll('li')];
        expect(regrade).toHaveTextContent('D. Okonkwo set 3× P4-AR to damaged');
        expect(regrade.querySelector('[data-moving-store]')?.textContent).toBe('Quartermaster · Main Hangar');
        expect(move).toHaveTextContent('D. Okonkwo moved 20× P4-AR');
        expect(move.querySelector('[data-moving-store]')?.textContent).toMatch(/^Quartermaster · No place\s*→\s*to\s*Lorville$/);
    });

    it('the CSV names both ends, and a regrade its one place', () => {
        for (const c of CASES) {
            const [line] = pairTransfers(c.rows as never);
            expect(movementWhat(line)).toBe(c.what);
            const csv = movementsCsv([line], 'Movements, last 30 days');
            expect(csv).toContain(`"${c.what}"`);
            expect(csv.split('\r\n')[2]).toContain(`"${c.csv}"`);
            expect(csv).not.toContain('Main Hangar → Main Hangar');
        }
    });

    it('a lone half or two halves with nothing changed never read as a regrade', () => {
        expect(movementWhat(pairTransfers([half('a', -3, HANGAR)] as never)[0])).toBe('Moved 3× P4-AR');
        // Both lines read pristine now (one was edited since): the move is still drawn, at its one place.
        const [same] = pairTransfers([half('a', -3, HANGAR), half('b', 3, HANGAR)] as never);
        expect(movementWhat(same)).toBe('Moved 3× P4-AR');
        expect(movementLine(same).text).toBe('moved 3× P4-AR');
    });
});
