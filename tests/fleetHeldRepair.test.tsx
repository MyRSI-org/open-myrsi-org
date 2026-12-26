import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react';

// =============================================================================
// The ship's page works the repair its viewer HOLDS
// =============================================================================
// Behaviour that must fail if a gate goes:
//   - on the read's `repairJob` alone the band is Maintenance › Repairs' own in-hand card: the report, What is wrong,
//     Estimate, Cost and Ready by saved on change, Close the repair; without it (the owner, the borrower, fleet staff, any
//     other viewer) the band is as it was, with no field;
//   - Paid from only on `can.setAccount`; the close's sentence never claims a payment the holder cannot know of;
//   - parts asked only with warehouse:request, warehouse:view (the picker's own read) and Warehouse on;
//   - a refusal is the server's words on the card, in the dialog while one is open, and stays once the job left them;
//   - every write reads the record again; a link lands the holder on the card, once.

const h = vi.hoisted(() => ({
    viewer: { id: 21, name: 'D. Okonkwo', organizationId: 'org-1', roleId: 4 } as Record<string, unknown>,
    perms: new Set<string>(),
    features: {} as Record<string, unknown>,
    hull: 1184 as number | null,
    subsets: {} as Record<string, unknown>,
    reads: [] as string[],
    rpc: vi.fn(),
    toast: vi.fn(),
    openFleet: vi.fn(),
    confirm: vi.fn(async (_o: Record<string, unknown>) => true),
    fmt: Object.assign((s?: string | null) => String(s ?? ''), {
        date: (s?: string | null) => String(s ?? '').slice(0, 10), time: (s?: string | null) => String(s ?? '').slice(11, 16), prefs: { timezone: 'UTC' },
    }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, orgMeta: { memberCount: 40, clientRoleId: 9, features: h.features }, refreshOperations: async () => undefined }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ fleetPage: null, fleetHull: h.hull, openFleet: h.openFleet, replaceFleet: vi.fn(), viewOperationDetails: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: h.toast }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/FleetContext', () => ({
    useFleet: () => ({ userShips: [], fleetGroups: [], refreshFleet: async () => undefined, setUserShips: () => undefined, setFleetGroups: () => undefined, setShipCatalog: () => undefined }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], members: [{ id: 21, name: 'D. Okonkwo', roleId: 4 }], usersMeta: null }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.reads.push(q);
            const v = h.subsets[q.split('&')[0]];
            if (v === undefined || v === 500) throw Object.assign(new Error('no'), { status: 500 });
            return v;
        },
        getOperation: async () => null,
    },
}));

const { default: FleetManagerView } = await import('../components/views/fleet/FleetManagerView');

const HULL_ID = 1184;
const JOB = 'b00c0000-0000-4000-8000-0000000000a1';
const STALE = 'Someone changed this a moment ago. Here is the latest.';
const model = { id: 1, name: 'Carrack', manufacturer: 'RSI', role: 'Exploration', career: null, size: 'Large', crewMin: 4, crewMax: 6, cargoCapacity: 456, imageUrl: null };
const CAN_NONE = { setClaim: false, edit: false, reportOrMove: false, retire: false, requestBooking: false, askClaim: false, book: false };
const WORK = { sendCharge: false, take: false, assign: false, work: true, withdraw: false, setAccount: false };
const brief = { id: JOB, state: 'in_hand', raisedAt: '2026-12-01T00:00:00Z', report: 'Left wing scraped on landing.', fault: null, estimate: null, cost: 240_000, readyBy: null, version: 3 };
const jobRow = (over: Record<string, unknown> = {}) => ({ ...brief, assigneeId: 21, daysWaited: null, closedAt: null, closedById: null, parts: null, can: WORK, ...over });
const record = (job: Record<string, unknown> | null, over: Record<string, unknown> = {}) => ({
    hull: {
        id: HULL_ID, ownerId: 3, owner: { id: 3, name: 'Mira Sovik', avatarUrl: null }, orgOwned: false, mine: false, ship: model, name: 'ALBATROSS',
        claimLevel: 'visible', condition: 'in_repair', berthId: null, coverUntil: null, coverLti: false, lentOut: false, inStorage: false, isPrimary: false,
        capability: 'search_recovery', size: 'large', archived: null, createdAt: '2026-01-01T00:00:00Z',
    },
    berth: { status: 'ok', berth: null }, committed: { status: 'ok', rows: [] }, history: { status: 'ok', rows: [], next: null }, flownOn: { status: 'ok', count: 2 },
    loan: { status: 'ok', loan: null }, repair: { status: 'ok', repair: brief }, claim: { status: 'ok', claim: null }, can: CAN_NONE,
    ...(job ? { repairJob: { financesOn: true, row: jobRow(), ...job } } : {}), ...over,
});

const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };
async function show() { render(<FleetManagerView />); await settle(); }
const band = () => screen.getByTestId('hull-repair');
const fact = (key: string) => band().querySelector(`[data-repair-fact="${key}"]`);
const acts = () => [...band().querySelectorAll('[data-repair-act]')].map((b) => b.textContent);
const press = async (name: string) => { fireEvent.click(within(band()).getByRole('button', { name })); await settle(); };
const save = async (field: string, value: string) => {
    const input = screen.getByTestId(`repair-${field}-${JOB}`);
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
    await settle();
};
const hullReads = () => h.reads.filter((q) => q.startsWith('fleet_hull')).length;

beforeEach(() => {
    cleanup();
    h.perms = new Set(['fleet:manage_own', 'fleet:view']);
    h.features = { fleet: { enabled: true }, warehouse: { enabled: true } };
    h.hull = HULL_ID;
    h.subsets = { fleet_hull: record({}) };
    h.reads = [];
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({ version: 4 });
    h.toast.mockReset();
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
});

describe('the holder’s job on the ship’s page', () => {
    it('the in-hand card with the report, its fields and the close; no Paid from, no staff act', async () => {
        await show();
        expect(band().querySelector('[data-repair-mark]')).toHaveTextContent('You have it');
        expect(band().querySelector('[data-repair-report] q')).toHaveTextContent('Left wing scraped on landing.');
        for (const f of ['fault', 'estimate', 'cost', 'ready']) expect(screen.getByTestId(`repair-${f}-${JOB}`)).toBeEnabled();
        expect(fact('account')).toBeNull();
        expect(acts()).toEqual(['Close the repair']);
    });

    it('without the job in the read (the owner, a borrower, fleet staff, any other viewer) the band is text with no control', async () => {
        for (const perms of [['fleet:manage_own', 'fleet:view'], ['fleet:manage_own', 'fleet:view', 'fleet:manage', 'warehouse:request', 'warehouse:view']]) {
            cleanup();
            h.perms = new Set(perms);
            h.subsets.fleet_hull = record(null);
            await show();
            expect(band().querySelector('[data-repair-mark]')).toHaveTextContent('In hand');
            expect(fact('cost')).toHaveTextContent('240,000');
            expect(band().querySelector('input, select, button')).toBeNull();
        }
    });

    it('a field saved on change goes on the version read, and the ship is read again', async () => {
        await show();
        const before = hullReads();
        await save('fault', 'Wing spar cracked');
        expect(h.rpc).toHaveBeenCalledWith('fleet:update_repair', { repairId: JOB, fault: 'Wing spar cracked', expectedVersion: 3 });
        expect(hullReads()).toBeGreaterThan(before);
        await save('ready', '2026-12-30');
        expect(h.rpc).toHaveBeenLastCalledWith('fleet:update_repair', { repairId: JOB, readyBy: '2026-12-30', expectedVersion: 4 });
    });

    it('a version conflict is said on the card, the latest shown; the next save clears it', async () => {
        await show();
        h.rpc.mockRejectedValueOnce(new Error(STALE));
        h.subsets.fleet_hull = record({ row: jobRow({ cost: 260_000, version: 5 }) });
        await save('cost', '250000');
        expect(within(band()).getByTestId('repair-refusal')).toHaveTextContent(STALE);
        expect(h.toast).not.toHaveBeenCalled();
        expect(screen.getByTestId(`repair-cost-${JOB}`)).toHaveValue('260,000');
        await save('cost', '270000');
        expect(h.rpc).toHaveBeenLastCalledWith('fleet:update_repair', { repairId: JOB, cost: 270_000, expectedVersion: 5 });
        expect(screen.queryByTestId('repair-refusal')).toBeNull();
    });

    it('a refused save is still said when another save waiting behind it lands', async () => {
        await show();
        let refuse: (e: Error) => void = () => {};
        h.rpc.mockImplementationOnce(() => new Promise((_res, rej) => { refuse = rej; }));
        await save('cost', '250000');
        await save('fault', 'Wing spar cracked');
        await act(async () => { refuse(new Error('The connection dropped.')); await new Promise((r) => setTimeout(r, 0)); });
        expect(h.rpc).toHaveBeenLastCalledWith('fleet:update_repair', expect.objectContaining({ fault: 'Wing spar cracked' }));
        expect(within(band()).getByTestId('repair-refusal')).toHaveTextContent('The connection dropped.');
    });

    it('given to someone else meanwhile: the words stay beside the band, with no field left', async () => {
        await show();
        h.rpc.mockRejectedValueOnce(new Error('Only its owner or fleet staff can do that.'));
        h.subsets.fleet_hull = record(null);
        await save('cost', '250000');
        expect(screen.getByTestId('repair-refusal')).toHaveTextContent('Only its owner or fleet staff can do that.');
        expect(band().querySelector('input, button')).toBeNull();
    });

    it('the close: honest about a payment the holder cannot see, refused in the dialog, then closed on the latest version', async () => {
        await show();
        await press('Close the repair');
        expect(screen.getByTestId('close-sentence')).toHaveTextContent('Closing sends a charge only if an account is named and Finances is on.');
        expect(screen.queryByTestId('close-account')).toBeNull();
        h.rpc.mockRejectedValueOnce(new Error('That account is archived. Fleet staff can name another one.'));
        await act(async () => { fireEvent.click(screen.getByTestId('close-save')); });
        await settle();
        expect(within(screen.getByRole('dialog')).getByText('That account is archived. Fleet staff can name another one.')).toBeInTheDocument();
        h.rpc.mockResolvedValueOnce({ version: 4, charge: { state: 'not_sent', reason: 'no_account' } });
        h.subsets.fleet_hull = record(null, { repair: { status: 'ok', repair: null } });
        await act(async () => { fireEvent.click(screen.getByTestId('close-save')); });
        await settle();
        expect(h.rpc).toHaveBeenLastCalledWith('fleet:close_repair', { repairId: JOB, expectedVersion: 3 });
        expect(h.toast).toHaveBeenCalledWith('ALBATROSS is repaired. Charge not sent.', null, '', expect.objectContaining({ variant: 'success' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.queryByTestId('hull-repair')).toBeNull();
    });

    it('parts only where the holder may ask and may read the stock, and Warehouse is on', async () => {
        const asks = async (perms: string[], warehouse = true) => {
            cleanup();
            h.perms = new Set(['fleet:manage_own', 'fleet:view', ...perms]);
            h.features = { fleet: { enabled: true }, ...(warehouse ? { warehouse: { enabled: true } } : {}) };
            await show();
            return within(band()).queryByRole('button', { name: 'Ask Logistics for parts' }) !== null;
        };
        expect(await asks([])).toBe(false);
        expect(await asks(['warehouse:request'])).toBe(false);
        expect(await asks(['warehouse:view'])).toBe(false);
        expect(await asks(['warehouse:request', 'warehouse:view'], false)).toBe(false);
        expect(await asks(['warehouse:request', 'warehouse:view'])).toBe(true);
        h.subsets.warehouse_stock = { warehouseStock: [{ id: 7, quantity: 5, reservedQuantity: 0, catalog: { name: 'Hull plate', unit: 'units' }, location: { name: 'Bay 2' } }] };
        await press('Ask Logistics for parts');
        expect(h.reads).toContain('warehouse_stock');
    });

    it('fleet staff who hold it name the account here, and give it to someone else; withdraw asks first', async () => {
        h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage']);
        h.subsets.fleet_hull = record({ accounts: { status: 'ok', rows: [{ id: 801, name: 'Hangar fund' }] }, row: jobRow({ account: null, can: { ...WORK, assign: true, withdraw: true, setAccount: true } }) });
        await show();
        expect(acts()).toEqual(['Close the repair', 'Assign someone', 'Withdraw']);
        fireEvent.change(screen.getByTestId(`repair-account-${JOB}`), { target: { value: '801' } });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:set_repair_account', { repairId: JOB, accountId: 801 });
        await press('Withdraw');
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(h.rpc).toHaveBeenLastCalledWith('fleet:withdraw_repair', { repairId: JOB });
    });
});

describe('landing', () => {
    it('a link lands the holder on their card once, and moves nobody else', async () => {
        const into = vi.fn();
        const was = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function (this: Element) { into(this.getAttribute('data-testid')); };
        try {
            await show();
            expect(into.mock.calls).toEqual([['hull-repair']]);
            await save('fault', 'Wing spar cracked');
            expect(into).toHaveBeenCalledTimes(1);
            cleanup();
            h.subsets.fleet_hull = record(null);
            await show();
            expect(into).toHaveBeenCalledTimes(1);
        } finally { Element.prototype.scrollIntoView = was; }
    });
});
