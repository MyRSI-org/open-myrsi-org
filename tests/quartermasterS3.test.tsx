import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { expectFocusAtPageTop } from './helpers/pageTop';
import { timeBudget } from './helpers/timeBudget';
import { render, screen, waitFor, within, fireEvent, act } from '@testing-library/react';
import type { QmInventoryItem, QmIssuance, QmQueueRow, QmRecordCounts, QmShelf } from '../types';
import type { ViewGateContext } from '../lib/viewGates';

/**
 * Quartermaster: the armoury, the kit request queue and the Q-Record. Pins.
 *   - the shelf's rules (an item's condition lines summed against the level kept of it at the place; a level read that
 *     failed never says "No level"; a consumable never shows an out count) and the queue's and the record's words;
 *   - every control on its own permission, hidden never greyed; a Client never reaches any page; Requests is qm:manage;
 *   - A failed read says Unavailable, never an empty shelf or a 0.
 *   - the decline: a reason is required, it is what is sent, ASK WHY fills it in; the member reads it on their record;
 *   - the Q-Record section on the member record: own record, or qm:manage for anyone's, never a Client's;
 *   - the Tally kit part, the address of a place and a member, the Places rail's way into the armoury.
 */

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    features: {} as Record<string, unknown>,
    isClient: false,
    viewer: { id: 1, name: 'D. Okonkwo' } as Record<string, unknown> | null,
    rpc: vi.fn(async (_a: string, _p?: Record<string, unknown>): Promise<unknown> => null),
    subset: vi.fn(async (_s: string): Promise<unknown> => null),
    setActiveView: vi.fn(),
    openQuartermaster: vi.fn(),
    replaceStoreItem: vi.fn(),
    qmPlace: null as number | null,
    qmHolder: null as number | null,
    storeItem: null as string | null,
    addToast: vi.fn(),
    places: [] as unknown[],
}));

const fmtStub = vi.hoisted(() => Object.assign((iso: string) => iso, { date: (iso: string) => iso, time: (iso: string) => iso, prefs: {} }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => fmtStub,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { features: h.features, clientRoleId: 99 } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: h.setActiveView, qmPlace: h.qmPlace, qmHolder: h.qmHolder, storeItem: h.storeItem, openQuartermaster: h.openQuartermaster, replaceStoreItem: h.replaceStoreItem }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/DataCoreContext', () => ({ REALTIME_RECONNECTED_EVENT: 'app:realtime:reconnected' }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], members: [{ id: 7, name: 'M. Sovik' }, { id: 8, name: 'L. Brandt' }], units: [] }) }));
vi.mock('../contexts/QuartermasterContext', () => ({
    activePlaces: (ps: Array<{ archivedAt?: string | null }>) => ps.filter((p) => !p.archivedAt),
    useQuartermaster: () => ({
        places: h.places, placesStatus: 'ready', placesArchivedCount: 0, refreshPlaces: async () => undefined,
        qmOverview: { totalItems: 9, distinctSkus: 3, itemsOnIssue: 2, overdueCount: 1, pendingRequests: 2, recentIssuances: [] },
        qmCatalog: [], refreshQuartermaster: async () => undefined,
    }),
}));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: h.isClient, features: h.features, governmentsEnabled: false }),
}));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: (s: string) => h.subset(s) } }));
vi.mock('../lib/clientTier', () => ({ isClientTier: () => h.isClient }));

const M = await import('../components/views/quartermaster/qmModel');
const QuartermasterView = (await import('../components/views/quartermaster/QuartermasterView')).default;

const Tally = (await import('../components/shared/ui/surface/Tally')).default;
const Comb = (await import('../components/shared/ui/surface/Comb')).default;
const { canOpenView } = await import('../lib/viewGates');
const { parseAddress, formatAddress } = await import('../lib/addressable');

const ON = { quartermaster: { enabled: true }, warehouse: { enabled: true } };
const NO_UNIT_ASKS = { rows: [], meta: { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null } };
const MANAGER = ['qm:view', 'qm:manage', 'qm:request', 'org:places:view'];
const MEMBER = ['qm:view', 'qm:request'];
const DAY = 86_400_000;
const NOW = Date.parse('2026-10-05T12:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

let nextId = 100;
const line = (catalogId: number | null, name: string, category: string, condition: QmInventoryItem['condition'], onHand: number, onIssue = 0, place = 1): QmInventoryItem => ({
    id: ++nextId, organizationId: 'o', catalogId, customName: catalogId === null ? name : null,
    catalog: catalogId === null ? undefined : { id: catalogId, slug: '', name, category: category as never, subcategory: null, thumbnailUrl: null, sizeLabel: null, companyName: null, isVehicleItem: false, quality: null, attributes: {} },
    locationId: place, location: { id: place, name: `Place ${place}`, type: 'hangar' }, condition, acquiredAt: '', notes: null, isArchived: false,
    quantityOnHand: onHand, quantityOnIssue: onIssue, lastCountedAt: null, createdAt: '', updatedAt: '',
});
const shelfOf = (rows: QmInventoryItem[], levels: Record<string, number>, saturated = false): QmShelf => {
    const held = new Map<string, number>();
    for (const r of rows) { const k = M.itemKey(r.catalogId, r.customName); held.set(k, (held.get(k) ?? 0) + r.quantityOnHand); }
    return {
        placeId: 1, meta: { cap: 1000, returned: rows.length, saturated, oldestIncludedAt: null },
        lines: rows.map((r) => ({
            inventoryId: r.id, catalogId: r.catalogId, name: r.catalog?.name ?? r.customName ?? '', category: (r.catalog?.category ?? null) as never, subcategory: null,
            condition: r.condition, onHand: r.quantityOnHand, onIssue: r.quantityOnIssue, lastCountedAt: null, isConsumable: r.catalog?.category === 'consumable',
            heldAtPlace: saturated ? null : held.get(M.itemKey(r.catalogId, r.customName)) ?? 0, level: levels[M.itemKey(r.catalogId, r.customName)] ?? null,
        })),
    };
};
const counts = (x: Partial<QmRecordCounts> = {}): QmRecordCounts => ({ onTime: 0, late: 0, damaged: 0, writtenOff: 0, wiped: 0, holding: 0, overdue: 0, ...x });
const issuance = (id: number, x: Partial<QmIssuance> = {}): QmIssuance => ({
    id, organizationId: 'o', inventoryId: id, inventory: { id, customName: null, catalog: { name: 'Medium armour', category: 'armor' } }, issuedToUserId: 7,
    issuedTo: { id: 7, name: 'M. Sovik', avatarUrl: '', rsiHandle: '' }, quantity: 1, status: 'active', requestedAt: null, issuedAt: iso(NOW - 3 * DAY), dueBackAt: null,
    returnedAt: null, returnedQuantity: null, outcome: null, requestedByUserId: null, issuedByUserId: 1, closedByUserId: null, notes: null, operationId: null,
    declineReason: null, declinedAt: null, wipedEraId: null, lastChasedAt: null, chaseCount: 0, isOverdue: false, createdAt: iso(NOW - 3 * DAY), updatedAt: iso(NOW - DAY), ...x,
});

beforeEach(() => {
    nextId = 100;
    h.perms = new Set(MANAGER);
    h.features = ON;
    h.isClient = false;
    h.viewer = { id: 1, name: 'D. Okonkwo' };
    h.qmPlace = 1;
    h.qmHolder = null;
    h.storeItem = null;
    h.places = [{ id: 1, name: 'Main Hangar', archivedAt: null, platformPath: null }];
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => null);
    h.subset.mockReset();
    h.setActiveView.mockClear();
    h.openQuartermaster.mockClear();
    h.addToast.mockClear();
});

// ── The rules ────────────────────────────────────────────────────────────────────────────────────────────────────
describe('the shelf (1f)', () => {
    const rows = () => [
        line(11, 'Medium armour', 'armor', 'pristine', 4, 6),
        line(11, 'Medium armour', 'armor', 'used', 2),
        line(11, 'Medium armour', 'armor', 'damaged', 1),
        line(31, 'Cure pack', 'consumable', 'pristine', 3, 2),
        line(null, 'Old crate', 'misc', 'pristine', 5),
    ];
    it('sums an item\'s condition lines into one row against its level at the place, worst first', () => {
        const r = rows();
        const items = M.shelfItems(r, M.levelsOf(shelfOf(r, { 'c:11': 12, 'c:31': 25 })));
        expect(items).toHaveLength(3);
        const armour = items.find((i) => i.key === 'c:11')!;
        expect(armour.held).toEqual({ good: 4, worn: 2, damaged: 1 });
        expect([armour.here, armour.out, armour.level, armour.levelState]).toEqual([7, 6, 12, 'below']);
        expect(M.combWords(armour)).toBe('7 here · 6 out');
        // A consumable is gone once issued: no out count, its level beside it.
        expect(M.combWords(items.find((i) => i.key === 'c:31')!)).toBe('3 of 25');
        expect(items.find((i) => i.key === 'n:Old crate')!.levelState).toBe('none');
        const groups = M.groupShelf(items);
        expect(groups.map((g) => g.category)).toEqual(['armor', 'consumable', 'misc']);
        expect(groups[0].below).toBe(1);
        expect(M.drawLine(armour)?.condition).toBe('pristine');
    });
    it('Issue draws from a line with something free of a buyer, and from none when a buyer holds it all; Ask still finds one', () => {
        const held = [{ ...line(41, 'Rifle', 'weapon', 'pristine', 2), quantityHeld: 2 }, line(41, 'Rifle', 'weapon', 'used', 1)];
        const [two] = M.shelfItems(held, null);
        expect(M.issueLine(two)?.condition).toBe('used');
        const [one] = M.shelfItems([held[0]], null);
        expect(M.issueLine(one)).toBeNull();
        expect(M.drawLine(one)?.condition).toBe('pristine');
        expect(M.freeToIssue({ quantityOnHand: -2, quantityHeld: 0 })).toBe(0);
    });
    it('levels not read (a failed read, or every place) are unknown, never "No level"', () => {
        const items = M.shelfItems(rows(), null);
        expect(items.every((i) => i.levelState === 'unknown' && i.level === null)).toBe(true);
        const cut = M.shelfItems(rows(), M.levelsOf(shelfOf(rows(), { 'c:11': 12 }, true)));
        expect(cut.find((i) => i.key === 'c:11')!.levelState).toBe('unknown');
    });
    it('the search reaches type, size, maker and grade', () => {
        const r = line(21, 'P4-AR', 'weapon', 'pristine', 2);
        r.catalog = { ...r.catalog!, subcategory: 'Rifle', sizeLabel: 'S3', companyName: 'Behring', attributes: { Grade: 'B' } };
        const items = M.shelfItems([r], null);
        for (const q of ['rifle', 's3', 'behring', 'grade b'.split(' ')[1]]) expect(M.filterItems(items, { q, condition: 'all', category: 'all' })).toHaveLength(1);
        expect(M.itemSub(r.catalog)).toBe('Rifle · S3 · Grade B · Behring');
        expect(M.filterItems(items, { q: '', condition: 'worn', category: 'all' })).toHaveLength(0);
    });
    it('a kit level is a whole number from 1 to 1,000,000; empty is no level', () => {
        expect(M.kitLevelInput('1,200')).toEqual({ ok: true, value: 1200 });
        expect(M.kitLevelInput('')).toEqual({ ok: true, value: null });
        expect(M.kitLevelInput('0')).toEqual({ ok: false });
        expect(M.kitLevelInput('2000000')).toEqual({ ok: false });
    });
});

describe('the queue (1g) and the record (1e): facts and counts, never a score', () => {
    const row = (onShelf: number | null, held: number | null, level: number | null, quantity = 1) => ({ onShelf, heldAtPlace: held, level, issuance: { quantity } });
    it('says what the shelf can give, and when giving it drops the item below its level', () => {
        expect(M.availability(row(7, 7, 12))).toMatchObject({ words: '7 on the shelf', sub: 'Below level', canIssue: true });
        expect(M.availability(row(1, 1, null))).toMatchObject({ words: '1 on the shelf, the only one', sub: null });
        expect(M.availability(row(5, 12, 12))).toMatchObject({ sub: 'Below level after this' });
        expect(M.availability(row(0, 0, null))).toMatchObject({ words: 'None on the shelf', canIssue: false });
        expect(M.availability(row(1, 1, null, 2))).toMatchObject({ canIssue: false, sub: '2 asked' });
        expect(M.availability(row(null, null, null))).toMatchObject({ words: 'Shelf not read', canIssue: true });
        // Some of it sold and held for a buyer: offered only while what is left covers the ask.
        expect(M.availability({ ...row(5, 5, null, 2), heldForBuyer: 4 })).toMatchObject({ words: '5 on the shelf', sub: '4 held for a buyer', canIssue: false });
        expect(M.availability({ ...row(5, 5, null, 1), heldForBuyer: 4 })).toMatchObject({ canIssue: true });
    });
    it('the record beside an ask: back on time of back, then the fact that matters now', () => {
        expect(M.recordBrief(counts({ onTime: 29, late: 1, damaged: 1, overdue: 1 }))).toEqual({ lead: '29/31 on time', note: '1 overdue now', noteTone: 'risk' });
        expect(M.recordBrief(counts({ onTime: 6, late: 4, writtenOff: 1 }))).toMatchObject({ lead: '6/11 on time', note: '1 written off' });
        expect(M.recordBrief(counts())).toEqual({ lead: 'First draw', note: null, noteTone: 'dim' });
        expect(M.recordTone(counts({ onTime: 3, writtenOff: 1 }))).toBe('risk');
        expect(M.recordTone(counts({ onTime: 3, late: 1, overdue: 1 }))).toBe('ok');
    });
    it('outcomes in the record\'s words; a decline carries its reason as the note', () => {
        expect(M.outcomeWord({ status: 'returned', outcome: 'returned_late' })).toBe('Late');
        expect(M.outcomeWord({ status: 'returned', outcome: 'returned_damaged' })).toBe('Damaged');
        expect(M.outcomeWord({ status: 'written_off', outcome: 'lost' })).toBe('Written off');
        expect(M.historyLine(issuance(1, { status: 'declined', declineReason: 'Heavy team only.' }))).toMatchObject({ what: 'Asked for 1× Medium armour', word: 'Declined', note: 'Heavy team only.' });
        expect(M.declineProblem('  ')).toBe('Say why.');
        expect(M.declineProblem('x'.repeat(301))).toMatch(/300/);
    });
    it('a chase is at most daily; overdue kit is said with its days', () => {
        expect(M.canChase({ lastChasedAt: iso(NOW - 3600e3) }, NOW)).toBe(false);
        expect(M.canChase({ lastChasedAt: iso(NOW - 25 * 3600e3) }, NOW)).toBe(true);
        expect(M.chasedWords(1)).toBe('Chased once');
        const held = [issuance(1, { quantity: 2 }), issuance(2, { dueBackAt: iso(NOW - 9 * DAY), isOverdue: true })];
        expect(M.holdingWords(held, NOW)).toEqual({ base: 'Holds 3 items now', over: '1 of them 9 days overdue' });
        expect(M.eraOf(iso(NOW - DAY), [{ id: 1, number: 3, name: 'x', startedAt: iso(NOW - 10 * DAY), reversedAt: null, undoableUntil: null }])).toBe(3);
        expect(M.eraOf(iso(NOW - 20 * DAY), [{ id: 1, number: 3, name: 'x', startedAt: iso(NOW - 10 * DAY), reversedAt: null, undoableUntil: null }])).toBe(1);
    });
});

// ── Gates ────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('who reaches which page (hidden, never greyed)', () => {
    const gate = (perms: string[], x: Partial<{ client: boolean; features: Record<string, unknown> }> = {}): ViewGateContext => ({
        hasPermission: (p: string) => perms.includes(p), isClient: !!x.client, features: (x.features ?? ON) as ViewGateContext['features'], governmentsEnabled: false,
    });
    const PAGES = ['quartermaster', 'quartermaster-requests', 'quartermaster-catalogue', 'quartermaster-record'];
    it('a Client never reaches any Quartermaster page, whatever they hold', () => {
        for (const v of PAGES) expect(canOpenView(v, gate(MANAGER, { client: true }))).toBe(false);
    });
    it('the queue is qm:manage; the armoury and catalogue qm:view; a Q-Record any member\'s own', () => {
        expect(canOpenView('quartermaster-requests', gate(MEMBER))).toBe(false);
        expect(canOpenView('quartermaster-requests', gate(MANAGER))).toBe(true);
        expect(canOpenView('quartermaster', gate([]))).toBe(false);
        expect(canOpenView('quartermaster-catalogue', gate(MEMBER))).toBe(true);
        expect(canOpenView('quartermaster-record', gate([]))).toBe(true);
    });
    it('Quartermaster off (or the Logistics parent off): none of them', () => {
        for (const v of PAGES) expect(canOpenView(v, gate(MANAGER, { features: { quartermaster: { enabled: false } } }))).toBe(false);
        for (const v of PAGES) expect(canOpenView(v, gate(MANAGER, { features: { logistics: { enabled: false }, quartermaster: { enabled: true } } }))).toBe(false);
    });
    it('a Client gets the one line and no chrome', () => {
        h.isClient = true;
        render(<QuartermasterView page="armoury" />);
        expect(screen.getByTestId('page-not-available')).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalled();
        expect(h.subset).not.toHaveBeenCalled();
    });
});

// ── The armoury ──────────────────────────────────────────────────────────────────────────────────────────────────
describe('the armoury (1f)', () => {
    const shelfRows = () => [line(11, 'Medium armour', 'armor', 'pristine', 4, 2), line(31, 'Cure pack', 'consumable', 'pristine', 3)];
    const arm = (rows: QmInventoryItem[] | Error, shelf: QmShelf | Error) => {
        h.rpc.mockImplementation(async (a: string) => {
            if (a === 'qm:list_inventory') { if (rows instanceof Error) throw rows; return rows; }
            return null;
        });
        h.subset.mockImplementation(async (s: string) => { if (shelf instanceof Error) throw shelf; if (s.startsWith('qm_shelf')) return shelf; throw new Error(s); });
        return render(<QuartermasterView page="armoury" />);
    };
    it('a quartermaster: Issue on each row, Restock on the one below its level, the row menu, Add stock', async () => {
        const r = shelfRows();
        arm(r, shelfOf(r, { 'c:11': 12 }));
        const row = await screen.findByTestId('shelf-row-1|c:11');
        expect(within(row).getByRole('button', { name: 'Issue Medium armour' })).toBeInTheDocument();
        expect(within(row).getByRole('button', { name: 'Restock Medium armour' })).toBeInTheDocument();
        expect(within(row).getByRole('button', { name: 'More for Medium armour' })).toBeInTheDocument();
        expect(within(row).queryByRole('button', { name: /Ask/ })).toBeNull();
        expect(within(screen.getByTestId('shelf-row-1|c:31')).queryByRole('button', { name: /Restock/ })).toBeNull();
        expect(screen.getByRole('button', { name: /Add stock/ })).toBeInTheDocument();
        expect(screen.getByTestId('armoury-below')).toHaveTextContent('1');
    });
    it('a row a buyer holds all of offers no Issue; the row beside it does', async () => {
        const [armour, pack] = shelfRows();
        const r = [{ ...armour, quantityHeld: 4 }, pack];
        arm(r, shelfOf(r, {}));
        const row = await screen.findByTestId('shelf-row-1|c:11');
        expect(within(row).queryByRole('button', { name: /^Issue/ })).toBeNull();
        expect(within(screen.getByTestId('shelf-row-1|c:31')).getByRole('button', { name: 'Issue Cure pack' })).toBeInTheDocument();
    });
    it('The row\'s date is its last movement (an issue, a return, a Move part, a sale), never "Counted" without a count', async () => {
        const r = [{ ...line(11, 'Medium armour', 'armor', 'pristine', 4, 2), lastCountedAt: '2026-12-01T10:00:00Z' }, line(31, 'Cure pack', 'consumable', 'pristine', 3)];
        arm(r, shelfOf(r, {}));
        const moved = await screen.findByTestId('shelf-row-1|c:11');
        expect(moved).toHaveTextContent(/Last movement/);
        expect(moved).not.toHaveTextContent(/Counted|Not counted/);
        expect(screen.getByTestId('shelf-row-1|c:31')).toHaveTextContent('No movement');
        expect(M.lastMovementWords(null, () => 'x')).toBe('No movement');
        expect(M.lastMovementWords('2026-12-01T10:00:00Z', () => '1 Dec')).toBe('Last movement 1 Dec');
    });
    it('a member: Ask only (no Issue, no Restock, no menu, no Add stock); without qm:request, no act at all', async () => {
        h.perms = new Set(MEMBER);
        const r = shelfRows();
        arm(r, shelfOf(r, { 'c:11': 12 }));
        const row = await screen.findByTestId('shelf-row-1|c:11');
        expect(within(row).getByRole('button', { name: 'Ask for Medium armour' })).toBeInTheDocument();
        expect(within(row).queryByRole('button', { name: /Issue|Restock|More for/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /Add stock/ })).toBeNull();
    });
    it('Ask sends the line, the quantity and what it is for', async () => {
        h.perms = new Set(MEMBER);
        const r = shelfRows();
        arm(r, shelfOf(r, {}));
        fireEvent.click(await screen.findByRole('button', { name: 'Ask for Medium armour' }));
        fireEvent.change(screen.getByTestId('ask-qty'), { target: { value: '2' } });
        fireEvent.change(screen.getByTestId('ask-note'), { target: { value: 'Op Rusted Crown' } });
        await act(async () => { fireEvent.submit(screen.getByTestId('ask-dialog').querySelector('form')!); });
        expect(h.rpc).toHaveBeenCalledWith('qm:request_issuance', { inventoryId: r[0].id, quantity: 2, notes: 'Op Rusted Crown' });
    });
    it('The armoury read failed says so; a level read that failed says so and no row says "No level"', async () => {
        arm(new Error('down'), shelfOf([], {}));
        expect(await screen.findByText("Couldn't read the armoury.")).toBeInTheDocument();
        expect(screen.queryByTestId('armoury-head')).toBeNull();
    });
    it('Levels unavailable', async () => {
        arm(shelfRows(), new Error('down'));
        await screen.findByTestId('shelf-row-1|c:11');
        await waitFor(() => expect(screen.getByText("Levels didn't load.")).toBeInTheDocument());
        expect(screen.queryByText('No level')).toBeNull();
        expect(screen.queryByTestId('armoury-below')).toBeNull();
    });
    it('a place is addressable: a choice on the Place facet opens the armoury there', async () => {
        h.places = [{ id: 1, name: 'Main Hangar', archivedAt: null }, { id: 3, name: 'Bay 3', archivedAt: null }];
        arm(shelfRows(), shelfOf(shelfRows(), {}));
        fireEvent.click(await screen.findByRole('button', { name: /^Place / }));
        fireEvent.click(within(screen.getByRole('menu', { name: 'Place' })).getByRole('menuitemradio', { name: /Bay 3/ }));
        expect(h.openQuartermaster).toHaveBeenCalledWith('quartermaster', { place: 3 });
    });
});

// ── The queue ────────────────────────────────────────────────────────────────────────────────────────────────────
describe('the request queue (1g)', () => {
    const queueRow = (id: number, x: Partial<QmQueueRow> = {}, i: Partial<QmIssuance> = {}): QmQueueRow => ({
        issuance: issuance(id, { status: 'requested', requestedAt: iso(Date.now() - 2 * DAY), issuedAt: null, ...i }),
        requesterCounts: counts({ onTime: 29, late: 1, damaged: 1, overdue: 1 }), onShelf: 7, heldAtPlace: 7, level: 12,
        operation: { visible: true, id: 'op', name: 'RUSTED CROWN', scheduledStart: null }, ...x,
    });
    const queue = (rows: QmQueueRow[] | Error) => {
        h.subset.mockImplementation(async (s: string) => {
            if (s.startsWith('qm_unit_asks')) return NO_UNIT_ASKS;
            if (s.startsWith('qm_queue')) { if (rows instanceof Error) throw rows; return { rows, total: Array.isArray(rows) ? rows.length : 0 }; }
            if (s.startsWith('qm_overdue')) return { rows: [], total: 0 };
            throw new Error(s);
        });
        h.rpc.mockImplementation(async (a: string) => (a === 'qm:list_issuances' ? [] : a === 'qm:decline_issuance' || a === 'qm:fulfil_issuance' ? { applied: true } : null));
        return render(<QuartermasterView page="requests" />);
    };
    it('A classified operation\'s name on an ask carries the mark; an open one\'s does not', async () => {
        queue([queueRow(31), queueRow(33, { operation: { visible: true, id: 'op2', name: 'BLACK LANTERN', scheduledStart: null, classified: true } })]);
        const marked = await screen.findByTestId('ask-33');
        expect(within(marked).getByText('BLACK LANTERN')).toHaveAttribute('data-capture', 'classified');
        expect(within(screen.getByTestId('ask-31')).getByText('RUSTED CROWN')).not.toHaveAttribute('data-capture');
    });

    it('leads with what waits on you, oldest first, with how long, the record and the shelf beside it; the op only by name', async () => {
        queue([queueRow(31), queueRow(32, { operation: { visible: false } }, { issuedToUserId: 9, issuedTo: { id: 9, name: 'J. Vance', avatarUrl: '', rsiHandle: '' } })]);
        const first = await screen.findByTestId('ask-31');
        expect(first).toHaveTextContent('Waiting 2 days');
        expect(first).toHaveTextContent('Op RUSTED CROWN');
        expect(first).toHaveTextContent('29/31 on time');
        expect(first).toHaveTextContent('7 on the shelf');
        expect(screen.getByTestId('ask-32')).toHaveTextContent('A restricted operation');
        expect(within(first).getByRole('button', { name: 'Issue to M. Sovik' })).toBeInTheDocument();
    });
    it('Issue reads the queue it left and On issue again, nothing else; the row leaving is the answer (no toast)', async () => {
        queue([queueRow(31)]);
        await screen.findByTestId('ask-31');
        await waitFor(() => expect(h.subset.mock.calls.some(([s]) => String(s).startsWith('qm_overdue'))).toBe(true));
        await act(async () => { await Promise.resolve(); });
        h.subset.mockClear();
        h.rpc.mockClear();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Issue to M. Sovik' })); });
        expect(h.rpc).toHaveBeenCalledWith('qm:fulfil_issuance', { issuanceId: 31 });
        await waitFor(() => expect(h.subset.mock.calls.some(([s]) => String(s).startsWith('qm_queue'))).toBe(true));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('qm:list_issuances', expect.objectContaining({ status: 'active' })));
        const read = h.subset.mock.calls.map(([s]) => String(s).split('&')[0]);
        expect(read).not.toContain('qm_overdue');
        expect(read).not.toContain('qm_unit_asks');
        expect(h.addToast).not.toHaveBeenCalled();
    });
    it('A refused Issue puts the row back with the server\'s words on it, no toast', async () => {
        queue([queueRow(31)]);
        h.rpc.mockImplementation(async (a: string) => {
            if (a === 'qm:fulfil_issuance') throw new Error('Nothing on the shelf to issue.');
            return a === 'qm:list_issuances' ? [] : null;
        });
        const issue = await screen.findByRole('button', { name: 'Issue to M. Sovik' });
        await act(async () => { fireEvent.click(issue); });
        const row = screen.getByTestId('ask-31');
        await waitFor(() => expect(within(row).getByRole('alert')).toHaveTextContent('Not issued. Nothing on the shelf to issue.'));
        expect(row.className).not.toContain('sf-leave');
        expect(h.addToast).not.toHaveBeenCalled();
    });
    it('Decline needs a reason, sends it as typed, and the row leaves', async () => {
        queue([queueRow(31)]);
        fireEvent.click(await screen.findByRole('button', { name: "Decline M. Sovik's request" }));
        const form = screen.getByTestId('decline-dialog').querySelector('form')!;
        await act(async () => { fireEvent.submit(form); });
        expect(h.rpc).not.toHaveBeenCalledWith('qm:decline_issuance', expect.anything());
        expect(screen.getByText('Say why.')).toBeInTheDocument();
        fireEvent.change(screen.getByTestId('decline-reason'), { target: { value: 'Not for this op' } });
        await act(async () => { fireEvent.submit(form); });
        expect(h.rpc).toHaveBeenCalledWith('qm:decline_issuance', { issuanceId: 31, reason: 'Not for this op' });
    });
    it('ASK WHY on an ask with no reason: a decline with the question filled in', async () => {
        queue([queueRow(33, { operation: null }, { notes: null })]);
        fireEvent.click(await screen.findByRole('button', { name: 'Ask M. Sovik why' }));
        expect(screen.getByTestId('decline-reason')).toHaveValue(M.ASK_WHY_REASON);
    });
    it('Issue is hidden when the shelf cannot give the ask (never greyed)', async () => {
        queue([queueRow(31, { onShelf: 0 })]);
        const row = await screen.findByTestId('ask-31');
        expect(within(row).queryByRole('button', { name: /Issue/ })).toBeNull();
        expect(row).toHaveTextContent('None on the shelf');
    });
    it('The queue failed: Unavailable, never "Nothing waiting"', async () => {
        queue(new Error('down'));
        expect(await screen.findByText(/Couldn't read the kit requests/)).toBeInTheDocument();
        expect(screen.queryByText('Nothing waiting on you.')).toBeNull();
    });
});

// ── The Q-Record ─────────────────────────────────────────────────────────────────────────────────────────────────
const record = (x: Partial<{ holding: QmIssuance[]; history: QmIssuance[]; counts: QmRecordCounts | null }> = {}) => ({
    subject: { id: 7, name: 'M. Sovik', avatarUrl: null, joinedAt: '2025-02-14T00:00:00Z' },
    counts: x.counts === null ? { state: 'unavailable' } : { state: 'ok', data: { lifetime: x.counts ?? counts({ onTime: 29, late: 1, damaged: 1, holding: 2, overdue: 1 }), byEra: [] } },
    holding: { state: 'ok', data: x.holding ?? [issuance(41, { dueBackAt: iso(Date.now() - 9.5 * DAY), isOverdue: true, chaseCount: 1 }), issuance(51)] },
    history: { state: 'ok', data: { rows: x.history ?? [issuance(63, { status: 'declined', declineReason: 'Heavy team only.' })], next: null } },
    eras: { state: 'ok', data: [] },
});

describe('the Q-Record (1e)', () => {
    it('a new page of the history takes the focus at the top of its lines, never left on the Pager at their foot', async () => {
        h.perms = new Set(MEMBER);
        h.viewer = { id: 7, name: 'M. Sovik' };
        const first = record();
        h.subset.mockImplementation(async (s: string) => (s.includes('before=')
            ? record({ history: [issuance(12, { status: 'declined', declineReason: 'An older line.' })] })
            : { ...first, history: { state: 'ok', data: { rows: first.history.data.rows, next: { before: '2026-01-01T00:00:00Z', beforeId: 63 } } } }));
        render(<QuartermasterView page="record" />);
        const history = await screen.findByTestId('q-history');
        const pager = within(history).getByRole('navigation', { name: 'History pages' });
        fireEvent.click(within(pager).getByRole('button', { name: 'Older' }));
        await waitFor(() => expect(screen.getByTestId('q-history')).toHaveTextContent('An older line.'));
        await waitFor(() => expect(within(screen.getByTestId('q-history')).getByRole('navigation', { name: 'History pages' })).toHaveTextContent('Page 2'));
        // The focus moves a frame after the page lands: under the full suite's load that took past waitFor's second.
        await waitFor(() => expectFocusAtPageTop(screen.getByTestId('q-history').querySelector('ol')!, 'History, page 2'), { timeout: timeBudget(3_000) });
    });

    it('your own: read for your own id, the ring and the live fact first, the decline\'s reason in the history, overdue says how', async () => {
        h.perms = new Set(MEMBER);
        h.viewer = { id: 7, name: 'M. Sovik' };
        h.subset.mockImplementation(async (s: string) => record());
        render(<QuartermasterView page="record" />);
        const band = await screen.findByTestId('q-band');
        expect(h.subset).toHaveBeenCalledWith(expect.stringContaining('qm_record&member=7'));
        expect(within(band).getByRole('img', { name: '29 of 31 back on time' })).toBeInTheDocument();
        // The live fact leads (in risk); the record's sentence steps down a line; the ring's figure is not said again.
        expect(band).toHaveTextContent('Holds 2 items now, 1 of them 9 days overdue.');
        expect(band).toHaveTextContent('29 of 31 back on time, 1 late, 1 damaged.');
        expect([...band.querySelectorAll('dt')].map((d) => d.textContent)).toEqual(['Late', 'Damaged', 'Written off']);
        expect(screen.getByTestId('q-history')).toHaveTextContent('Heavy team only.');
        expect(screen.queryByRole('button', { name: /Record return|Write off|Issue kit|Return it/ })).toBeNull();
        // The overdue line: in risk with the Overdue chip and how to hand it back, no button that does nothing.
        const late = screen.getByTestId('held-41');
        expect(late).toHaveTextContent('Overdue');
        expect(late).toHaveTextContent('Hand it to a quartermaster.');
        expect(within(late).queryByRole('button')).toBeNull();
        expect(screen.getByTestId('q-record-visibility')).toHaveTextContent('You and the quartermasters see this');
    });
    it('a quartermaster on someone\'s record: Record return and Write off on what they hold, Issue kit locked to them', async () => {
        h.qmHolder = 7;
        h.subset.mockImplementation(async () => record());
        render(<QuartermasterView page="record" />);
        await screen.findByTestId('q-holding');
        expect(screen.getAllByRole('button', { name: 'Record return' })).toHaveLength(2);
        expect(screen.getByRole('button', { name: /Issue kit/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Return it' })).toBeNull();
        // Write off sits behind the ⋯ as on the queue, never a peer of Record return.
        expect(screen.queryByRole('button', { name: 'Write off' })).toBeNull();
        expect(screen.getAllByRole('button', { name: 'More for Medium armour' })).toHaveLength(2);
        expect(screen.getByTestId('q-record-visibility')).toHaveTextContent('M. Sovik and the quartermasters see this');
    });
    it('Counts unread say so (never 0 of 0), and a refused read is one line', async () => {
        h.perms = new Set(MEMBER);
        h.viewer = { id: 7, name: 'M. Sovik' };
        h.subset.mockImplementation(async () => record({ counts: null }));
        const { unmount } = render(<QuartermasterView page="record" />);
        expect(await screen.findByText("Couldn't read the counts.")).toBeInTheDocument();
        expect(screen.queryByRole('img', { name: /back on time/ })).toBeNull();
        unmount();
        h.subset.mockImplementation(async () => { throw new Error('404'); });
        render(<QuartermasterView page="record" />);
        expect(await screen.findByText(/Couldn't read the Q-Record/)).toBeInTheDocument();
    });
});

describe('the Q-Record is the Quartermaster\'s page, never the personnel record', () => {
    it('your own: present while Quartermaster is on, for a member holding no Quartermaster permission', async () => {
        h.viewer = { id: 7, name: 'M. Sovik' };
        h.perms = new Set();
        h.subset.mockImplementation(async () => record());
        render(<QuartermasterView page="record" />);
        await waitFor(() => expect(h.subset).toHaveBeenCalledWith(expect.stringMatching(/^qm_record&member=7/)));
        expect(await screen.findByTestId('q-record-visibility')).toHaveTextContent(M.whoSees(null));
    });
    it('someone else\'s: reached from the person (their record\'s rail, Their kit; tests/memberRecordView) and the queue\'s named holders, never a directory menu on the armoury', async () => {
        const rows = [line(11, 'Medium armour', 'armor', 'pristine', 4, 2)];
        h.rpc.mockImplementation(async (a: string) => (a === 'qm:list_inventory' ? rows : null));
        h.subset.mockImplementation(async () => shelfOf(rows, {}));
        h.perms = new Set(MANAGER);
        render(<QuartermasterView page="armoury" />);
        await screen.findByTestId('shelf-row-1|c:11');
        expect(screen.queryByRole('combobox', { name: /Q-Record/ })).toBeNull();
        expect(screen.queryByText(/Q-Record of/)).toBeNull();
    });
    it('someone else\'s that the server refuses (a Client, someone gone): one line, no kit', async () => {
        h.perms = new Set(['qm:manage', 'qm:view']);
        h.qmHolder = 7;
        h.subset.mockImplementation(async () => { throw new Error('404'); });
        render(<QuartermasterView page="record" />);
        expect(await screen.findByText(/Couldn't read the Q-Record/)).toBeInTheDocument();
        expect(screen.queryByTestId('q-record-visibility')).toBeNull();
    });
    it('a Client viewer, or Quartermaster off: no Q-Record page, even their own', () => {
        const gate = (isClient: boolean, features: Record<string, unknown>) => canOpenView('quartermaster-record', { hasPermission: () => true, isClient, features: features as never, governmentsEnabled: false });
        expect(gate(true, { quartermaster: { enabled: true } })).toBe(false);
        expect(gate(false, { quartermaster: { enabled: false } })).toBe(false);
        expect(gate(false, { quartermaster: { enabled: true } })).toBe(true);
    });
});

// ── The kit part and the address ─────────────────────────────────────────────────────────────────────────────────
describe('Tally (kit)', () => {
    it('names each count; the figure is real text (the ticking digits are decoration); past 999 drawn grouped', () => {
        render(<Tally items={[{ key: 'a', label: 'On time', value: 29, tone: 'ok' }, { key: 'b', label: 'Units', value: 1240 }]} />);
        expect(screen.getByText('On time').tagName).toBe('DT');
        expect(screen.getByText('29')).toHaveClass('sr-only');
        expect(document.querySelector('.sf-tally-n')).toHaveAttribute('aria-hidden', 'true');
        expect(screen.getByText('1,240')).toBeInTheDocument();
    });
    it('tick none draws the value at once', () => {
        render(<Tally tick="none" items={[{ key: 'a', label: 'Late', value: 1, tone: 'warn' }]} />);
        expect(document.querySelector('.sf-tally-n')).toBeNull();
        expect(screen.getByText('1')).toHaveClass('text-warn');
    });
});

describe('the address of a place and a member', () => {
    it('round-trips place and holder, ids only', () => {
        expect(parseAddress('?view=quartermaster&place=3')).toEqual({ view: 'quartermaster', qmPlace: 3 });
        expect(parseAddress('?view=quartermaster-record&holder=7')).toEqual({ view: 'quartermaster-record', holder: 7 });
        expect(parseAddress('?view=quartermaster&place=../x')).toEqual({ view: 'quartermaster' });
        expect(parseAddress('?view=quartermaster-record&place=3')).toEqual({ view: 'quartermaster-record' });
        expect(formatAddress('/', { view: 'quartermaster', qmPlace: 3 })).toBe('/?view=quartermaster&place=3');
        expect(formatAddress('/', { view: 'quartermaster-record', holder: 7 })).toBe('/?view=quartermaster-record&holder=7');
        expect(formatAddress('/', { view: 'warehouse', qmPlace: 3 })).toBe('/?view=warehouse');
    });
});

// ── The review ──────────────────────────────────────────────────────────────────────────────────────────────
describe('holds', () => {
    const mineWith = (asked: QmIssuance[]) => ({ issuances: { state: 'ok', data: asked }, counts: { state: 'unavailable' }, era: { state: 'unavailable' }, unitAsks: { state: 'ok', data: [] } });
    it('a record for another member never shows under a new holder: loading, no kit, no Issue kit', async () => {
        h.qmHolder = 7;
        h.subset.mockImplementation(async (sub: string) => (sub.includes('member=9') ? new Promise(() => undefined) : record()));
        const view = render(<QuartermasterView page="record" />);
        await screen.findByTestId('held-41');
        h.qmHolder = 9;
        view.rerender(<QuartermasterView page="record" />);
        expect(screen.queryByTestId('held-41')).toBeNull();
        expect(screen.queryByRole('button', { name: /Issue kit|Record return/ })).toBeNull();
        expect(screen.getByLabelText('Loading the Q-Record')).toBeInTheDocument();
    });
    it('the kit held stops at its cap and says so against the count', async () => {
        h.qmHolder = 7;
        h.subset.mockImplementation(async () => record({ counts: counts({ onTime: 3, holding: 250 }) }));
        render(<QuartermasterView page="record" />);
        expect(await screen.findByTestId('q-holding')).toHaveTextContent('Showing 2 of 250');
    });
    it('your own record lists your asks waiting, and Ask for kit steps back while one waits', async () => {
        h.perms = new Set(MEMBER);
        h.viewer = { id: 7, name: 'M. Sovik' };
        const empty = record({ holding: [], history: [], counts: counts() });
        h.subset.mockImplementation(async (sub: string) => (sub.startsWith('qm_mine')
            ? mineWith([issuance(81, { status: 'requested', requestedAt: iso(Date.now() - 2 * DAY), issuedAt: null })]) : empty));
        render(<QuartermasterView page="record" />);
        const asks = await screen.findByTestId('q-asks');
        expect(asks).toHaveTextContent('Medium armour');
        expect(asks).toHaveTextContent('With QM');
        expect(screen.queryByRole('button', { name: /Ask for kit/ })).toBeNull();
    });
    it('an empty own record shows what is free on the shelf, each with Ask', async () => {
        h.perms = new Set(MEMBER);
        h.viewer = { id: 7, name: 'M. Sovik' };
        const empty = record({ holding: [], history: [], counts: counts() });
        h.subset.mockImplementation(async (sub: string) => (sub.startsWith('qm_mine') ? mineWith([]) : empty));
        h.rpc.mockImplementation(async (a: string) => (a === 'qm:list_inventory'
            ? [line(11, 'Medium armour', 'armor', 'pristine', 4), line(31, 'Cure pack', 'consumable', 'pristine', 0)] : null));
        render(<QuartermasterView page="record" />);
        const peek = await screen.findByTestId('q-peek');
        expect(peek).toHaveTextContent('On the shelf at Main Hangar');
        expect(within(peek).getByRole('button', { name: 'Ask for Medium armour' })).toBeInTheDocument();
        expect(peek).not.toHaveTextContent('Cure pack');
        expect(screen.getByRole('button', { name: /Ask for kit/ })).toBeInTheDocument();
    });
    it('the Q-Record page says who sees it once, one string with the hub', async () => {
        h.viewer = { id: 7, name: 'M. Sovik' };
        h.perms = new Set();
        h.subset.mockImplementation(async () => record());
        render(<QuartermasterView page="record" />);
        expect(await screen.findByTestId('q-record-visibility')).toHaveTextContent(M.whoSees(null));
        expect(screen.getAllByTestId('q-record-visibility')).toHaveLength(1);
        expect(M.whoSees('M. Sovik')).toBe('M. Sovik and the quartermasters see this');
    });

    const armRows = () => [line(11, 'Medium armour', 'armor', 'pristine', 4, 2), line(31, 'Cure pack', 'consumable', 'pristine', 3)];
    it('a level read for another place is never drawn under this one', async () => {
        const r = armRows();
        h.rpc.mockImplementation(async (a: string) => (a === 'qm:list_inventory' ? r : null));
        h.subset.mockImplementation(async () => ({ ...shelfOf(r, { 'c:11': 12 }), placeId: 3 }));
        render(<QuartermasterView page="armoury" />);
        const row = await screen.findByTestId('shelf-row-1|c:11');
        await act(async () => { await new Promise((res) => setTimeout(res, 20)); });
        expect(screen.queryByTestId('armoury-below')).toBeNull();
        expect(row).not.toHaveTextContent('Below level');
    });
    it('an address naming a place the org does not have falls back and is dropped; a stored one is forgotten', async () => {
        const r = armRows();
        h.rpc.mockImplementation(async (a: string) => (a === 'qm:list_inventory' ? r : null));
        h.subset.mockImplementation(async () => shelfOf(r, {}));
        h.qmPlace = 99;
        const first = render(<QuartermasterView page="armoury" />);
        await screen.findByTestId('shelf-row-1|c:11');
        expect(h.openQuartermaster).toHaveBeenCalledWith('quartermaster', { place: null });
        expect(h.subset.mock.calls.some(([sub]) => String(sub).includes('place=99'))).toBe(false);
        expect(screen.getByTestId('armoury-head')).toHaveTextContent('Main Hangar');
        first.unmount();
        h.qmPlace = null;
        localStorage.setItem('myrsi.qm.armoury.place', '42');
        render(<QuartermasterView page="armoury" />);
        await screen.findByTestId('shelf-row-1|c:11');
        await waitFor(() => expect(localStorage.getItem('myrsi.qm.armoury.place')).toBeNull());
    });
    it('a member is led by what is free to ask for and their own asks; Below level is a quiet pill', async () => {
        h.perms = new Set(MEMBER);
        const r = armRows();
        h.rpc.mockImplementation(async (a: string) => (a === 'qm:list_inventory' ? r : null));
        h.subset.mockImplementation(async (sub: string) => (sub.startsWith('qm_mine')
            ? mineWith([issuance(81, { status: 'requested', issuedAt: null })]) : shelfOf(r, { 'c:11': 12 })));
        render(<QuartermasterView page="armoury" />);
        const free = await screen.findByTestId('armoury-free');
        expect(free).toHaveTextContent('Free to ask for');
        expect(free).toHaveTextContent('2');
        expect(await screen.findByTestId('armoury-my-asks')).toHaveTextContent('Your ask waiting');
        await waitFor(() => expect(screen.getByTestId('armoury-below')).toHaveTextContent('1 below level'));
        fireEvent.click(free);
        expect(free).toHaveAttribute('aria-pressed', 'true');
    });
    it('the landing place: the address, else the stored pick, else the busiest; never a place the org lacks', () => {
        const live = [{ id: 1 }, { id: 3 }];
        expect(M.landingPlace(3, 1, live, 1)).toEqual({ pick: 3, addressBad: false, storedBad: false });
        expect(M.landingPlace(99, 1, live, 3)).toEqual({ pick: 1, addressBad: true, storedBad: false });
        expect(M.landingPlace(null, 42, live, 3)).toEqual({ pick: 3, addressBad: false, storedBad: true });
        expect(M.landingPlace(null, 'all', live, 3).pick).toBe('all');
        expect(M.landingPlace(5, null, null, null).pick).toBeNull();
        expect(M.landingPlace(null, null, [], null).pick).toBe('all');
    });

    it('Needs you past the first page: the Pager reads the server\'s next page (50 a page) and Previous comes back', async () => {
        const ask = (id: number, who: number) => ({
            issuance: issuance(id, { status: 'requested', requestedAt: iso(Date.now() - DAY), issuedAt: null, issuedToUserId: who, issuedTo: { id: who, name: `M${who}`, avatarUrl: '', rsiHandle: '' } }),
            requesterCounts: counts(), onShelf: 7, heldAtPlace: 7, level: null, operation: null,
        });
        h.subset.mockImplementation(async (sub: string) => {
            if (sub.startsWith('qm_unit_asks')) return NO_UNIT_ASKS;
            if (sub.startsWith('qm_queue&from=50')) return { rows: [ask(32, 9)], total: 51 };
            if (sub.startsWith('qm_queue')) return { rows: [ask(31, 8)], total: 51 };
            if (sub.startsWith('qm_overdue')) return { rows: [], total: 0 };
            throw new Error(sub);
        });
        h.rpc.mockImplementation(async (a: string) => (a === 'qm:list_issuances' ? [] : null));
        render(<QuartermasterView page="requests" />);
        await screen.findByTestId('ask-31');
        const pages = screen.getByRole('navigation', { name: 'Kit request pages' });
        expect(pages).toHaveTextContent(/Page 1 of 2/);
        fireEvent.click(within(pages).getByRole('button', { name: /Next/ }));
        expect(await screen.findByTestId('ask-32')).toBeInTheDocument();
        expect(screen.queryByTestId('ask-31')).toBeNull();
        expect(screen.queryByRole('button', { name: /Show \d+ more/ })).toBeNull();
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Kit request pages' })).getByRole('button', { name: /Previous/ }));
        expect(await screen.findByTestId('ask-31')).toBeInTheDocument();
    });
    it('A later page of Needs you never shows the last page\'s asks while it is read; the Requests tab counts the live queue', async () => {
        const ask = (id: number, who: number) => ({
            issuance: issuance(id, { status: 'requested', requestedAt: iso(Date.now() - DAY), issuedAt: null, issuedToUserId: who, issuedTo: { id: who, name: `M${who}`, avatarUrl: '', rsiHandle: '' } }),
            requesterCounts: counts(), onShelf: 7, heldAtPlace: 7, level: null, operation: null,
        });
        let release: (v: unknown) => void = () => undefined;
        const third = new Promise((res) => { release = res; });
        h.subset.mockImplementation(async (sub: string) => {
            if (sub.startsWith('qm_unit_asks')) return NO_UNIT_ASKS;
            if (sub.startsWith('qm_queue&from=100')) return third;
            if (sub.startsWith('qm_queue&from=50')) return { rows: [ask(32, 9)], total: 101 };
            if (sub.startsWith('qm_queue')) return { rows: [ask(31, 8)], total: 101 };
            if (sub.startsWith('qm_overdue')) return { rows: [], total: 0 };
            throw new Error(sub);
        });
        h.rpc.mockImplementation(async (a: string) => (a === 'qm:list_issuances' ? [] : null));
        render(<QuartermasterView page="requests" />);
        await screen.findByTestId('ask-31');
        // The tab says the queue the page shows (101), not the bundle's overview.
        const requestsTab = within(screen.getByRole('tablist', { name: 'Quartermaster pages' })).getByRole('tab', { name: /Requests/ });
        await waitFor(() => expect(requestsTab.querySelector('[data-tab-count]')).toHaveTextContent('101'));
        const pager = () => screen.getByRole('navigation', { name: 'Kit request pages' });
        fireEvent.click(within(pager()).getByRole('button', { name: /Next/ }));
        expect(await screen.findByTestId('ask-32')).toBeInTheDocument();
        fireEvent.click(within(pager()).getByRole('button', { name: /Next/ }));
        await waitFor(() => expect(pager()).toHaveTextContent(/Page 3 of 3/));
        // Page 3 is still being read: page 2's ask is not drawn under it.
        expect(screen.queryByTestId('ask-32')).toBeNull();
        await act(async () => { release({ rows: [ask(33, 10)], total: 101 }); });
        expect(await screen.findByTestId('ask-33')).toBeInTheDocument();
    });
    it('the catalogue bar draws no count (the bundle has no read state, so it could say 0 for unread)', async () => {
        render(<QuartermasterView page="catalogue" />);
        await act(async () => { await new Promise((res) => setTimeout(res, 10)); });
        expect(document.body.textContent).not.toMatch(/org items?/);
    });
    it('the address takes a place or member id up to 15 digits only', () => {
        expect(parseAddress('?view=quartermaster&place=123456789012345')).toEqual({ view: 'quartermaster', qmPlace: 123456789012345 });
        expect(parseAddress('?view=quartermaster&place=1234567890123456')).toEqual({ view: 'quartermaster' });
    });
    it('the armoury groups\' slide folds under both reduce settings', async () => {
        const { readFileSync } = await import('node:fs');
        const css = readFileSync('styles/surfaces.css', 'utf8').replace(/\r\n/g, '\n');
        expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\n {2}\.qm-group::details-content \{ transition: none; \}/);
        expect(css).toContain(":root[data-motion='reduce'] .qm-group::details-content");
    });
});

describe('Comb on a shelf row (kit)', () => {
    it('below its level the comb takes the shortage (warn, risk with none); over it a tick marks the level; no level reads against the largest', () => {
        const { container, rerender } = render(<Comb held={{ good: 3 }} level={25} shortTone max={12} />);
        expect(container.querySelector('.sf-level-fill')).toHaveClass('bg-warn');
        rerender(<Comb held={{ good: 2 }} level={5} shortTone max={12} />);
        expect([...container.querySelectorAll('[data-tooth="held"]')].every((t) => t.classList.contains('bg-warn'))).toBe(true);
        rerender(<Comb held={{ good: 2 }} level={5} max={12} />);
        expect(container.querySelector('[data-tooth="held"]')).toHaveClass('bg-ok');
        rerender(<Comb held={{ good: 14 }} level={10} shortTone max={12} />);
        expect(container.querySelector('[data-level-tick]')).toHaveStyle({ left: `${(10 / 14) * 100}%` });
        rerender(<Comb held={{ good: 11 }} scale={22} max={10} />);
        expect(container.querySelector('.sf-level-fill')).toHaveStyle({ width: '50%' });
    });
});

// ── Quartermaster on the Logistics module header ─────────────────────────────────────────────────────────────
describe('Quartermaster is a store on the Logistics module header', () => {
    const mineWith = (c: Partial<QmRecordCounts>) => ({
        issuances: { state: 'ok', data: [] }, counts: { state: 'ok', data: { lifetime: counts(c), byEra: [] } }, era: { state: 'unavailable' }, unitAsks: { state: 'ok', data: [] },
    });
    const subsets = (s: string): unknown => {
        if (s.startsWith('qm_mine')) return mineWith({ holding: 3, overdue: 1 });
        if (s.startsWith('qm_record')) return record();
        if (s.startsWith('qm_queue') || s.startsWith('qm_overdue')) return { rows: [], total: 0 };
        if (s.startsWith('qm_shelf')) return shelfOf([], {});
        throw new Error(s);
    };
    const sections = () => screen.getByRole('navigation', { name: 'Logistics' });
    const litSection = () => sections().querySelector('[data-module-sections] [aria-current="page"]');
    const tabs = () => screen.getByRole('tablist', { name: 'Quartermaster pages' });

    it('every page: Logistics is the h1, Quartermaster the lit section, its pages the tabs (the one you are on selected), Issue kit for qm:manage', async () => {
        h.subset.mockImplementation(async (s: string) => subsets(s));
        h.rpc.mockImplementation(async (a: string) => (a === 'qm:list_inventory' || a === 'qm:list_issuances' ? [] : null));
        for (const [page, tab] of [['armoury', 'Armoury'], ['requests', 'Requests'], ['catalogue', 'Catalogue'], ['record', 'My record']] as const) {
            const { unmount } = render(<QuartermasterView page={page} />);
            await waitFor(() => expect(within(tabs()).getByRole('tab', { selected: true })).toHaveTextContent(new RegExp(`^${tab}`)));
            expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Logistics$/);
            expect(litSection()).toHaveTextContent(/^Quartermaster/);
            expect(litSection()?.querySelector('i')).toHaveClass('fa-shield-halved');
            // The label alone: TabStrip adds " N" and what it counts: " waiting" for a warn count, or the tab's own word.
            expect(within(tabs()).getAllByRole('tab').map((t) => t.textContent?.replace(/\s*\d+( waiting| overdue)?$/, ''))).toEqual(['Armoury', 'Requests', 'Catalogue', 'My record']);
            expect(screen.getByTestId('qm-issue-kit')).toHaveTextContent('Issue kit');
            unmount();
        }
    });

    it('My record counts what you hold that is overdue, red with its word, and nothing else; a member has no Requests tab and no Issue kit', async () => {
        h.perms = new Set(MEMBER);
        h.subset.mockImplementation(async (s: string) => subsets(s));
        h.rpc.mockImplementation(async (a: string) => (a === 'qm:list_inventory' ? [] : null));
        render(<QuartermasterView page="catalogue" />);
        const mine = await within(tabs()).findByRole('tab', { name: /My record/ });
        // Holding 3, one overdue: the badge is the work waiting on you (1), never what you hold.
        await waitFor(() => expect(mine.querySelector('[data-tab-count]')).toHaveTextContent('1'));
        expect(mine.querySelector('[data-tab-count]')).toHaveClass('text-risk');
        expect(within(tabs()).getAllByRole('tab').map((t) => t.textContent?.replace(/\s*\d+( waiting| overdue)?$/, ''))).toEqual(['Armoury', 'Catalogue', 'My record']);
        // My record says what its count counts, never "waiting".
        expect(mine).toHaveAccessibleName('My record 1 overdue');
        // The same read lights Quartermaster's section for a member; their overdue kit, from the read the page made.
        await waitFor(() => expect(within(sections()).getAllByRole('link', { name: 'Quartermaster 1 overdue' }).length).toBeGreaterThan(0));
        expect(screen.queryByTestId('qm-issue-kit')).toBeNull();
        // A tab goes to its page.
        fireEvent.click(within(tabs()).getByRole('tab', { name: /Armoury/ }));
        expect(h.setActiveView).toHaveBeenCalledWith('quartermaster');
    });

    it('one tap to another store: the section row goes to its first page', async () => {
        h.perms = new Set([...MANAGER, 'warehouse:view']);
        h.subset.mockImplementation(async (s: string) => subsets(s));
        render(<QuartermasterView page="catalogue" />);
        await screen.findByRole('tablist', { name: 'Quartermaster pages' });
        fireEvent.click(within(sections()).getAllByRole('link', { name: /Warehouse/ })[0]);
        expect(h.setActiveView).toHaveBeenCalledWith('warehouse');
    });

    it('someone else\'s Q-Record is a record page: crumbs naming the member, no module header, no page tabs', async () => {
        h.qmHolder = 7;
        h.subset.mockImplementation(async (s: string) => subsets(s));
        render(<QuartermasterView page="record" />);
        await screen.findByTestId('q-holding');
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Q-Record · M\. Sovik$/);
        expect(document.querySelector('[data-module-header]')).toBeNull();
        expect(screen.queryByRole('tablist')).toBeNull();
        expect(screen.getByRole('button', { name: 'Quartermaster' })).toBeInTheDocument();
    });
});

// A search's stock row opens the armoury on its item (?view=quartermaster&item=<catalogue id> or item=line-<id>): every place,
// that item alone; an item the read does not hold opens the page as it is and corrects the address.
describe('the armoury on the item the address names', () => {
    const arm = (rows: QmInventoryItem[]) => {
        h.rpc.mockImplementation(async (a: string) => (a === 'qm:list_inventory' ? rows : null));
        h.subset.mockImplementation(async (s: string) => { throw new Error(s); });
        return render(<QuartermasterView page="armoury" />);
    };
    beforeEach(() => {
        h.qmPlace = null;
        h.places = [{ id: 1, name: 'Main Hangar', archivedAt: null, platformPath: null }, { id: 2, name: 'Second Bay', archivedAt: null, platformPath: null }];
        h.openQuartermaster.mockReset();
        h.replaceStoreItem.mockReset();
    });

    it('a catalogue item: every place holding it, nothing else', async () => {
        h.storeItem = '31';
        arm([line(11, 'Medium armour', 'armor', 'pristine', 4), line(31, 'Cure pack', 'consumable', 'pristine', 3), line(31, 'Cure pack', 'consumable', 'pristine', 6, 0, 2)]);
        expect(await screen.findByTestId('shelf-row-1|c:31')).toBeInTheDocument();
        expect(screen.getByTestId('shelf-row-2|c:31')).toBeInTheDocument();
        expect(screen.queryByTestId('shelf-row-1|c:11')).toBeNull();
        expect(h.openQuartermaster).not.toHaveBeenCalledWith('quartermaster', expect.objectContaining({ item: null }));
        expect(h.replaceStoreItem).not.toHaveBeenCalled();
    });

    it('a typed name, named by one of its lines', async () => {
        const typed = line(null, 'Ration pack', 'consumable', 'pristine', 8, 0, 2);
        h.storeItem = `line-${typed.id}`;
        arm([line(11, 'Medium armour', 'armor', 'pristine', 4), typed]);
        expect(await screen.findByTestId('shelf-row-2|n:Ration pack')).toBeInTheDocument();
        expect(screen.queryByTestId('shelf-row-1|c:11')).toBeNull();
    });

    it('an item the read does not hold: the page as it is, the address corrected in place (replaced, never a move)', async () => {
        h.storeItem = '77';
        arm([line(11, 'Medium armour', 'armor', 'pristine', 4)]);
        expect(await screen.findByTestId('shelf-row-1|c:11')).toBeInTheDocument();
        await waitFor(() => expect(h.replaceStoreItem).toHaveBeenCalledWith('quartermaster', null));
        expect(h.openQuartermaster).not.toHaveBeenCalledWith('quartermaster', expect.objectContaining({ item: null }));
    });
});
// ── Kit History is paged on the server and searched there ─────────────────────────────────────
describe('Kit History reads closed issues a page at a time, searched on the server', () => {
    const C1 = { before: '2026-10-01T10:00:00.000Z', beforeId: 61 };
    const history = (answer: (p: Record<string, unknown>) => unknown) => {
        h.subset.mockImplementation(async (s: string) => {
            if (s.startsWith('qm_unit_asks')) return NO_UNIT_ASKS;
            if (s.startsWith('qm_queue')) return { rows: [], total: 0 };
            if (s.startsWith('qm_overdue')) return { rows: [], total: 0 };
            throw new Error(s);
        });
        h.rpc.mockImplementation(async (a: string, p?: Record<string, unknown>) => (a === 'qm:list_issuances' ? (p?.paged === true ? answer(p) : []) : null));
        render(<QuartermasterView page="requests" />);
    };
    const openHistory = async () => { fireEvent.click(await screen.findByRole('button', { name: /^History/ })); };
    const closedAt: Partial<QmIssuance> = { returnedAt: iso(NOW - DAY), outcome: 'returned_on_time' };
    const meta = { cap: 25, returned: 1, saturated: false, oldestIncludedAt: null };

    it('reads the first page paged, and Older reads the page after the cursor the server gave', async () => {
        history((p) => (p.cursor
            ? { rows: [issuance(62, { status: 'declined', declineReason: 'An older line.' })], next: null, meta }
            : { rows: [issuance(61, { status: 'returned', ...closedAt })], next: C1, meta }));
        await openHistory();
        expect(await screen.findByTestId('history')).toHaveTextContent('M. Sovik');
        expect(h.rpc).toHaveBeenCalledWith('qm:list_issuances', { paged: true, limit: 25 });
        // Paging reaches every closed issue: there is no cut line pointing elsewhere.
        expect(screen.queryByText('Older kit is in Movements')).toBeNull();
        fireEvent.click(within(screen.getByRole('navigation', { name: 'History pages' })).getByRole('button', { name: 'Older' }));
        await waitFor(() => expect(screen.getByTestId('history')).toHaveTextContent('An older line.'));
        expect(h.rpc).toHaveBeenCalledWith('qm:list_issuances', { paged: true, limit: 25, cursor: C1 });
    });

    it('the search goes to the server as a term (a moment after the last key), never a filter of the page', async () => {
        history((p) => (p.term === 'medpen'
            ? { rows: [issuance(70, { status: 'returned', ...closedAt })], next: null, meta }
            : { rows: [issuance(61, { status: 'returned', ...closedAt })], next: null, meta }));
        await openHistory();
        await screen.findByTestId('history');
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search the kit history' }), { target: { value: 'medpen ' } });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('qm:list_issuances', { paged: true, limit: 25, term: 'medpen' }));
    });

    it('a search the server refuses says its words in place; an empty page says what it found', async () => {
        history((p) => {
            if (p.term === 'a') throw Object.assign(new Error('More than 200 members or items match that. Type more of the name.'), { status: 400 });
            return { rows: [], next: null, meta: { ...meta, returned: 0 } };
        });
        await openHistory();
        expect(await screen.findByText('No closed kit yet.')).toBeInTheDocument();
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search the kit history' }), { target: { value: 'zz' } });
        expect(await screen.findByText('No closed kit matches "zz".')).toBeInTheDocument();
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search the kit history' }), { target: { value: 'a' } });
        expect(await screen.findByRole('alert')).toHaveTextContent('More than 200 members or items match that. Type more of the name.');
    });
});
// ── Edit line in the armoury's row menu ───────────────────────────────────────────────────────
describe('A line edited from the armoury row menu (qm:update_inventory)', () => {
    const arm = (rows: QmInventoryItem[], update: (p?: Record<string, unknown>) => unknown = () => undefined) => {
        h.places = [{ id: 1, name: 'Main Hangar', archivedAt: null, platformPath: null }, { id: 2, name: 'Lorville', archivedAt: null, platformPath: null }];
        h.rpc.mockImplementation(async (a: string, p?: Record<string, unknown>) => (a === 'qm:list_inventory' ? rows : a === 'qm:update_inventory' ? update(p) : null));
        h.subset.mockImplementation(async () => shelfOf(rows, {}));
        render(<QuartermasterView page="armoury" />);
    };
    const updates = () => h.rpc.mock.calls.filter(([a]) => a === 'qm:update_inventory').map(([, p]) => p);

    it('offers Edit line per condition line and sends only what changed', async () => {
        const good = line(11, 'Medium armour', 'armor', 'pristine', 4);
        const worn = line(11, 'Medium armour', 'armor', 'used', 2);
        arm([good, worn]);
        fireEvent.click(await screen.findByRole('button', { name: 'More for Medium armour' }));
        expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(expect.arrayContaining(['Edit line · good', 'Edit line · worn']));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Edit line · worn' }));
        const dialog = await screen.findByTestId('edit-line-dialog');
        fireEvent.change(within(dialog).getByLabelText('Place'), { target: { value: '2' } });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save' })); });
        expect(updates()).toEqual([{ inventoryId: worn.id, locationId: 2 }]);
    });

    it("a custom line's name is required before the call; the server's refusal is said in the dialog", async () => {
        const crate = line(null, 'Old crate', 'misc', 'pristine', 5);
        arm([crate], () => { throw new Error('That place already has a line of this item in that condition. Count the stock into that line, then remove this one.'); });
        fireEvent.click(await screen.findByRole('button', { name: 'More for Old crate' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Edit line' }));
        const dialog = await screen.findByTestId('edit-line-dialog');
        const name = within(dialog).getByDisplayValue('Old crate');
        fireEvent.change(name, { target: { value: '  ' } });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save' })); });
        expect(within(dialog).getByText('Name the line.')).toBeInTheDocument();
        expect(updates()).toEqual([]);
        fireEvent.change(name, { target: { value: 'Crate' } });
        fireEvent.change(within(dialog).getByLabelText('Condition'), { target: { value: 'used' } });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save' })); });
        expect(updates()).toEqual([{ inventoryId: crate.id, customName: 'Crate', condition: 'used' }]);
        expect(await screen.findByText(/That place already has a line of this item/)).toBeInTheDocument();
        expect(screen.getByTestId('edit-line-dialog')).toBeInTheDocument();
    });
});

// ── Move part in the armoury's row menu (qm:transfer_inventory, 068) ─────────────────────────────
describe('Part of a line moved from the armoury row menu (qm:transfer_inventory)', () => {
    const arm = (rows: QmInventoryItem[], move: (p?: Record<string, unknown>) => unknown = () => ({ targetId: 99, created: true, left: 1 })) => {
        h.places = [{ id: 1, name: 'Main Hangar', archivedAt: null, platformPath: null }, { id: 2, name: 'Lorville', archivedAt: null, platformPath: null }];
        h.rpc.mockImplementation(async (a: string, p?: Record<string, unknown>) => (a === 'qm:list_inventory' ? rows : a === 'qm:transfer_inventory' ? move(p) : null));
        h.subset.mockImplementation(async () => shelfOf(rows, {}));
        render(<QuartermasterView page="armoury" />);
    };
    const moves = () => h.rpc.mock.calls.filter(([a]) => a === 'qm:transfer_inventory').map(([, p]) => p);
    const open = async (item: string, entry: string) => {
        fireEvent.click(await screen.findByRole('button', { name: `More for ${item}` }));
        fireEvent.click(screen.getByRole('menuitem', { name: entry }));
        return screen.findByTestId('move-part-dialog');
    };

    it('is offered only for a line holding two or more (one always stays); sends the line, how many and where', async () => {
        const good = line(11, 'Medium armour', 'armor', 'pristine', 50);
        const worn = line(11, 'Medium armour', 'armor', 'used', 1);
        arm([good, worn]);
        fireEvent.click(await screen.findByRole('button', { name: 'More for Medium armour' }));
        const items = screen.getAllByRole('menuitem').map((m) => m.textContent);
        expect(items).toContain('Move part · good');
        expect(items).not.toContain('Move part · worn');
        fireEvent.click(screen.getByRole('menuitem', { name: 'Move part · good' }));
        const dialog = await screen.findByTestId('move-part-dialog');
        expect(dialog).toHaveTextContent('50 on hand');
        fireEvent.change(within(dialog).getByLabelText(/How many/), { target: { value: '20' } });
        fireEvent.change(within(dialog).getByLabelText('To'), { target: { value: '2' } });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Move' })); });
        expect(moves()).toEqual([{ inventoryId: good.id, quantity: 20, toPlaceId: 2 }]);
        await waitFor(() => expect(screen.queryByTestId('move-part-dialog')).toBeNull());
    });

    it('a regrade where the line is sends the condition and the same place', async () => {
        const good = line(11, 'Medium armour', 'armor', 'pristine', 10);
        arm([good]);
        const dialog = await open('Medium armour', 'Move part');
        fireEvent.change(within(dialog).getByLabelText(/How many/), { target: { value: '3' } });
        fireEvent.change(within(dialog).getByLabelText('Condition'), { target: { value: 'damaged' } });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Move' })); });
        expect(moves()).toEqual([{ inventoryId: good.id, quantity: 3, toPlaceId: 1, condition: 'damaged' }]);
    });

    it('all of the line, a number that is not whole, or nowhere new: said under the field, nothing sent', async () => {
        const good = line(11, 'Medium armour', 'armor', 'pristine', 10);
        arm([good]);
        const dialog = await open('Medium armour', 'Move part');
        const count = within(dialog).getByLabelText(/How many/);
        fireEvent.change(count, { target: { value: '10' } });
        fireEvent.change(within(dialog).getByLabelText('To'), { target: { value: '2' } });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Move' })); });
        expect(within(dialog).getByText('Up to 9 can be moved. To move all 10, use Edit line.')).toBeInTheDocument();
        fireEvent.change(count, { target: { value: '2.5' } });
        expect(within(dialog).getByText('Move a whole number, at least 1.')).toBeInTheDocument();
        fireEvent.change(count, { target: { value: '2' } });
        fireEvent.change(within(dialog).getByLabelText('To'), { target: { value: '1' } });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Move' })); });
        expect(within(dialog).getByText('Choose another place or condition.')).toBeInTheDocument();
        expect(moves()).toEqual([]);
    });

    it("the server's refusal is said inside the dialog, which stays open", async () => {
        const good = line(11, 'Medium armour', 'armor', 'pristine', 10);
        arm([good], () => { throw new Error('Some of this is sold and held for a buyer.'); });
        const dialog = await open('Medium armour', 'Move part');
        fireEvent.change(within(dialog).getByLabelText(/How many/), { target: { value: '4' } });
        fireEvent.change(within(dialog).getByLabelText('To'), { target: { value: '2' } });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Move' })); });
        expect(await within(screen.getByTestId('move-part-dialog')).findByText('Some of this is sold and held for a buyer.')).toBeInTheDocument();
    });
});

describe('On issue returns lines across members as one qm:return_bulk', () => {
    const onIssue = (rows: QmIssuance[]) => {
        h.subset.mockImplementation(async (s: string) => {
            if (s.startsWith('qm_unit_asks')) return NO_UNIT_ASKS;
            if (s.startsWith('qm_queue')) return { rows: [], total: 0 };
            if (s.startsWith('qm_overdue')) return { rows: [], total: 0 };
            throw new Error(s);
        });
        h.rpc.mockImplementation(async (a: string) => (a === 'qm:list_issuances' ? rows : a === 'qm:return_bulk' ? { closed: 2 } : null));
        return render(<QuartermasterView page="requests" />);
    };
    const vance = { issuedToUserId: 9, issuedTo: { id: 9, name: 'J. Vance', avatarUrl: '', rsiHandle: '' } };
    it('ticked rows of two members open one return naming each line\'s member, sent as one qm:return_bulk', async () => {
        onIssue([issuance(41), issuance(42, { ...vance, inventory: { id: 42, customName: null, catalog: { name: 'P4-AR', category: 'weapon' } } })]);
        await screen.findByTestId('on-issue');
        expect(screen.queryByTestId('on-issue-chosen')).toBeNull();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select 1× Medium armour on issue to M. Sovik' }));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select 1× P4-AR on issue to J. Vance' }));
        expect(screen.getByTestId('on-issue-chosen')).toHaveTextContent('2 selected');
        fireEvent.click(screen.getByRole('button', { name: 'Return selected' }));
        const dialog = await screen.findByRole('dialog');
        expect(dialog).toHaveTextContent('Return 2 lines');
        expect(dialog).toHaveTextContent('M. Sovik');
        expect(dialog).toHaveTextContent('J. Vance');
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Close 2' })); });
        const sent = h.rpc.mock.calls.filter(([a]) => a === 'qm:return_bulk');
        expect(sent).toHaveLength(1);
        expect((sent[0][1] as { lines: Array<{ issuanceId: number }> }).lines.map((l) => l.issuanceId).sort()).toEqual([41, 42]);
    });
    it('holds at most 100 lines, the most one return takes: past it a row cannot be ticked, and the return is the 100', async () => {
        onIssue(Array.from({ length: 101 }, (_, n) => issuance(500 + n)));
        await screen.findByTestId('on-issue');
        for (let guard = 0; guard < 20; guard++) {
            for (const box of screen.getAllByRole('checkbox') as HTMLInputElement[]) if (!box.checked && !box.disabled) fireEvent.click(box);
            const next = within(screen.getByRole('navigation', { name: 'Kit out pages' })).queryByRole('button', { name: 'Next' });
            if (!next) break;
            fireEvent.click(next);
        }
        expect(screen.getByTestId('on-issue-chosen')).toHaveTextContent('100 selected, the most one return takes');
        const open = (screen.getAllByRole('checkbox') as HTMLInputElement[]).filter((b) => !b.checked);
        expect(open).toHaveLength(1);
        expect(open[0].disabled).toBe(true);
        fireEvent.click(screen.getByRole('button', { name: 'Return selected' }));
        expect(await screen.findByRole('dialog')).toHaveTextContent('Return 100 lines');
    });
    it('Clear empties the choice; one member\'s record still returns from that member alone', async () => {
        onIssue([issuance(41), issuance(42, vance)]);
        await screen.findByTestId('on-issue');
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select 1× Medium armour on issue to M. Sovik' }));
        fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
        expect(screen.queryByTestId('on-issue-chosen')).toBeNull();
        expect(screen.getByRole('checkbox', { name: 'Select 1× Medium armour on issue to M. Sovik' })).not.toBeChecked();
    });
    it("the bar leaving with focus in it hands focus to the panel's heading, never the page: Clear, and Return selected once its lines go", async () => {
        let out = [issuance(41), issuance(42, vance), issuance(43, { inventory: { id: 43, customName: null, catalog: { name: 'P4-AR', category: 'weapon' } } })];
        h.subset.mockImplementation(async (s: string) => {
            if (s.startsWith('qm_unit_asks')) return NO_UNIT_ASKS;
            if (s.startsWith('qm_queue') || s.startsWith('qm_overdue')) return { rows: [], total: 0 };
            throw new Error(s);
        });
        h.rpc.mockImplementation(async (a: string, p?: Record<string, unknown>) => {
            if (a === 'qm:list_issuances') return out;
            if (a !== 'qm:return_bulk') return null;
            const gone = new Set((p as { lines: Array<{ issuanceId: number }> }).lines.map((l) => l.issuanceId));
            out = out.filter((i) => !gone.has(i.id));
            return { closed: gone.size };
        });
        render(<QuartermasterView page="requests" />);
        await screen.findByTestId('on-issue');
        const heading = () => screen.getByRole('heading', { name: 'Kit on issue' });
        const sovik = 'Select 1× Medium armour on issue to M. Sovik';

        fireEvent.click(screen.getByRole('checkbox', { name: sovik }));
        const clear = screen.getByRole('button', { name: 'Clear' });
        clear.focus();
        fireEvent.click(clear);
        expect(screen.queryByTestId('on-issue-chosen')).toBeNull();
        expect(document.activeElement).toBe(heading());

        fireEvent.click(screen.getByRole('checkbox', { name: sovik }));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select 1× Medium armour on issue to J. Vance' }));
        const back = screen.getByRole('button', { name: 'Return selected' });
        back.focus();
        fireEvent.click(back);
        const dialog = await screen.findByRole('dialog');
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Close 2' })); });
        await waitFor(() => expect(screen.queryByTestId('on-issue-chosen')).toBeNull());
        expect(screen.getAllByRole('checkbox')).toHaveLength(1);
        expect(document.activeElement).toBe(heading());

        // The last line returned: the panel says No kit is out, and focus is still on its heading.
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select 1× P4-AR on issue to M. Sovik' }));
        const last = screen.getByRole('button', { name: 'Return selected' });
        last.focus();
        fireEvent.click(last);
        const one = await screen.findByRole('dialog');
        await act(async () => { fireEvent.click(within(one).getByRole('button', { name: 'Close issuance' })); });
        expect(await screen.findByText('No kit is out.')).toBeInTheDocument();
        expect(document.activeElement).toBe(heading());
    });
});

describe('3: Withdraw on your own ask', () => {
    const mineOf = (asked: QmIssuance[]) => ({ issuances: { state: 'ok', data: asked }, counts: { state: 'unavailable' }, era: { state: 'unavailable' }, unitAsks: { state: 'ok', data: [] } });
    const own = () => {
        h.viewer = { id: 7, name: 'M. Sovik' };
        const empty = record({ holding: [], history: [], counts: counts() });
        h.subset.mockImplementation(async (sub: string) => (sub.startsWith('qm_mine')
            ? mineOf([issuance(81, { status: 'requested', requestedAt: iso(Date.now() - 2 * DAY), issuedAt: null })]) : empty));
    };
    const mineReads = () => h.subset.mock.calls.filter(([s]) => String(s).startsWith('qm_mine')).length;
    it('sends qm:withdraw_issuance for that ask, says Withdrawn, and reads your asks again', async () => {
        h.perms = new Set(MEMBER);
        own();
        h.rpc.mockImplementation(async (a: string) => (a === 'qm:withdraw_issuance' ? { applied: true } : null));
        render(<QuartermasterView page="record" />);
        const asks = await screen.findByTestId('q-asks');
        const before = mineReads();
        await act(async () => { fireEvent.click(within(asks).getByRole('button', { name: 'Withdraw the ask for 1× Medium armour' })); });
        expect(h.rpc).toHaveBeenCalledWith('qm:withdraw_issuance', { issuanceId: 81 });
        expect(h.addToast).toHaveBeenCalledWith('Withdrawn', null, '', expect.objectContaining({ variant: 'success' }));
        await waitFor(() => expect(mineReads()).toBeGreaterThan(before));
    });
    it('a quartermaster who decided it first: Already decided', async () => {
        h.perms = new Set(MEMBER);
        own();
        h.rpc.mockImplementation(async (a: string) => (a === 'qm:withdraw_issuance' ? { applied: false } : null));
        render(<QuartermasterView page="record" />);
        const asks = await screen.findByTestId('q-asks');
        await act(async () => { fireEvent.click(within(asks).getByRole('button', { name: /^Withdraw the ask/ })); });
        expect(h.addToast).toHaveBeenCalledWith('Already decided', null, '', expect.objectContaining({ variant: 'info' }));
    });
    it("a failure says the server's words, and a dropped wire's diagnostic never reaches the member", async () => {
        h.perms = new Set(MEMBER);
        own();
        h.rpc.mockImplementation(async (a: string) => {
            if (a === 'qm:withdraw_issuance') throw new Error('RPC action qm:withdraw_issuance failed: HTTP 502 Bad Gateway: <html>');
            return null;
        });
        render(<QuartermasterView page="record" />);
        const asks = await screen.findByTestId('q-asks');
        await act(async () => { fireEvent.click(within(asks).getByRole('button', { name: /^Withdraw the ask/ })); });
        expect(h.addToast).toHaveBeenCalledWith("Couldn't withdraw it", null, '', expect.objectContaining({ variant: 'error', description: 'Try again.' }));
        h.addToast.mockClear();
        h.rpc.mockImplementation(async (a: string) => {
            if (a === 'qm:withdraw_issuance') throw new Error('Choose a kit request.');
            return null;
        });
        await act(async () => { fireEvent.click(within(asks).getByRole('button', { name: /^Withdraw the ask/ })); });
        expect(h.addToast).toHaveBeenCalledWith("Couldn't withdraw it", null, '', expect.objectContaining({ variant: 'error', description: 'Choose a kit request.' }));
    });
    it('hidden, never greyed, without qm:request', async () => {
        h.perms = new Set(['qm:view']);
        own();
        render(<QuartermasterView page="record" />);
        const asks = await screen.findByTestId('q-asks');
        expect(asks).toHaveTextContent('With QM');
        expect(within(asks).queryByRole('button', { name: /Withdraw/ })).toBeNull();
    });
});
