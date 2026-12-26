import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent, act } from '@testing-library/react';
import type { QmInventoryItem, QmOwnUnitAsk, QmUnitAskRow } from '../types';

// =============================================================================
// A unit's kit on screen, and the place on a held line
// =============================================================================
// The block above Needs you on its own read, its words and its presses; the ask dialog's unit choice for a leader alone and more
// than one line; the asker's own asks on their record with a decline's words; the held line's place through PlaceLabel. Rendered,
// through the page and the dialog, with only the network and the contexts stubbed. The server's half is tests/qmUnitAsk.test.ts.

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    viewer: { id: 1, name: 'D. Okonkwo' } as Record<string, unknown> | null,
    units: [] as unknown[],
    rpc: vi.fn(async (_a: string, _p?: Record<string, unknown>): Promise<unknown> => null),
    subset: vi.fn(async (_s: string): Promise<unknown> => null),
    addToast: vi.fn(),
    qmHolder: null as number | null,
}));
const fmtStub = vi.hoisted(() => Object.assign((iso: string) => iso, { date: (iso: string) => `on ${iso.slice(0, 10)}`, time: (iso: string) => iso, prefs: {} }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => fmtStub,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { features: { quartermaster: { enabled: true } }, clientRoleId: 99 } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: vi.fn(), qmPlace: 1, qmHolder: h.qmHolder, openQuartermaster: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/DataCoreContext', () => ({ REALTIME_RECONNECTED_EVENT: 'app:realtime:reconnected' }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], members: [], units: h.units }) }));
vi.mock('../contexts/QuartermasterContext', () => ({
    activePlaces: (ps: Array<{ archivedAt?: string | null }>) => ps.filter((p) => !p.archivedAt),
    useQuartermaster: () => ({
        places: [], placesStatus: 'ready', placesArchivedCount: 0, refreshPlaces: async () => undefined,
        qmOverview: { totalItems: 9, distinctSkus: 3, itemsOnIssue: 2, overdueCount: 0, pendingRequests: 7, recentIssuances: [] }, qmCatalog: [], refreshQuartermaster: async () => undefined,
    }),
}));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: false, features: { quartermaster: { enabled: true } }, governmentsEnabled: false }),
}));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: (s: string) => h.subset(s) } }));
vi.mock('../lib/clientTier', () => ({ isClientTier: () => false }));

const QuartermasterView = (await import('../components/views/quartermaster/QuartermasterView')).default;
const RequestsPage = (await import('../components/views/quartermaster/requests/RequestsPage')).default;
const AskKitDialog = (await import('../components/views/quartermaster/dialogs/AskKitDialog')).default;
const { qmCount, qmMemberDoor, qmOrgDoor } = await import('../components/views/logistics/hub/doorsModel');

const MANAGER = ['qm:view', 'qm:manage', 'qm:request', 'org:places:view'];
const MEMBER = ['qm:view', 'qm:request'];
const DAY = 86_400_000;
const META = { cap: 50, returned: 1, saturated: false, oldestIncludedAt: null };
const iso = (ms: number) => new Date(ms).toISOString();
const ref = (id: number, name: string) => ({ id, name, avatarUrl: '', rsiHandle: '' });

const askRow = (x: Partial<QmUnitAskRow> = {}): QmUnitAskRow => ({
    id: 'ask-1', unitId: 3, unitName: 'Rescue 3', reason: 'Standing kit for the unit', operationId: null, dueBackAt: null, createdAt: iso(Date.now() - DAY),
    requestedBy: ref(7, 'M. Sovik'), members: 4, issuable: 4,
    lines: [
        { inventoryId: 501, name: 'medkit', quantityEach: 1, free: 40, needed: 4, enough: true },
        { inventoryId: 502, name: 'comms unit', quantityEach: 1, free: 9, needed: 4, enough: true },
    ],
    enough: true,
    ...x,
});
const SHORT = askRow({
    id: 'ask-short', enough: false,
    lines: [
        { inventoryId: 501, name: 'medkit', quantityEach: 2, free: 40, needed: 8, enough: true },
        { inventoryId: 502, name: 'comms unit', quantityEach: 1, free: 2, needed: 4, enough: false },
    ],
});

/** The Requests page's reads; a queue of `waiting` rows, the unit asks answered as given (an Error is a failed read). */
const page = (asks: QmUnitAskRow[] | Error, waiting = 0, meta = META) => {
    const queueRow = (id: number) => ({
        issuance: { id, organizationId: 'o', inventoryId: id, inventory: { id, customName: null, catalog: { name: 'Medium armour', category: 'armor' } }, issuedToUserId: 7, issuedTo: ref(7, 'M. Sovik'), quantity: 1, status: 'requested', requestedAt: iso(Date.now()), issuedAt: null, dueBackAt: null, chaseCount: 0, notes: 'For an op', operationId: null, createdAt: iso(Date.now()) },
        requesterCounts: { onTime: 1, late: 0, damaged: 0, writtenOff: 0, wiped: 0, holding: 0, overdue: 0 }, onShelf: 7, heldAtPlace: 7, level: null, operation: null,
    });
    h.subset.mockImplementation(async (s: string) => {
        if (s.startsWith('qm_unit_asks')) { if (asks instanceof Error) throw asks; return { rows: asks, meta }; }
        if (s.startsWith('qm_queue')) return { rows: Array.from({ length: waiting }, (_, i) => queueRow(i + 31)), total: waiting };
        if (s.startsWith('qm_overdue')) return { rows: [], total: 0 };
        if (s.startsWith('qm_mine')) return { issuances: { state: 'ok', data: [] }, counts: { state: 'unavailable' }, era: { state: 'unavailable' }, unitAsks: { state: 'ok', data: [] } };
        throw new Error(s);
    });
    h.rpc.mockImplementation(async (a: string) => (a === 'qm:list_issuances' ? [] : a === 'qm:get_overview' ? { totalItems: 9, itemsOnIssue: 2, overdueCount: 0, pendingRequests: 7, recentIssuances: [] } : a === 'qm:issue_unit_ask' ? { issued: 4, issuanceIds: [1], skipped: 0 } : { applied: true }));
    return render(<QuartermasterView page="requests" />);
};
const refused = (message: string, code: string, body: Record<string, unknown> = {}) => Object.assign(new Error(message), { code, body: { message, code, ...body } });

beforeEach(() => {
    h.perms = new Set(MANAGER);
    h.viewer = { id: 1, name: 'D. Okonkwo' };
    h.units = [];
    h.qmHolder = null;
    h.rpc.mockReset();
    h.subset.mockReset();
    h.addToast.mockClear();
});

describe('the block above Needs you (21g)', () => {
    it('draws the row in the drawn words, in the accent head, above Needs you', async () => {
        page([askRow()], 1);
        const row = await screen.findByTestId('unit-ask-ask-1');
        expect(row).toHaveTextContent('Rescue 3, 4 members');
        expect(row).toHaveTextContent('4× medkit, 4× comms unit');
        expect(row).toHaveTextContent('Standing kit for the unit');
        expect(row).toHaveTextContent('Unit request, no single record');
        expect(row).toHaveTextContent('Enough for all 4');
        expect(within(row).getByRole('button', { name: 'Issue all to Rescue 3' })).toBeInTheDocument();
        expect(within(row).getByRole('button', { name: "Decline Rescue 3's request" })).toBeInTheDocument();
        // Whoever asked, through the chip, never a bare name.
        expect(within(row).getByText('Asked by')).toBeInTheDocument();
        // The card's header is the accent, not grey.
        expect(screen.getByRole('heading', { name: 'Unit requests' }).className).toContain('text-accent');
        const needs = await screen.findByTestId('needs-you');
        expect(screen.getByTestId('unit-asks').compareDocumentPosition(needs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('a line past one each says the whole and the each; members not counted say the each and never a total', async () => {
        const two = askRow({ lines: [{ inventoryId: 501, name: 'medkit', quantityEach: 2, free: 40, needed: 8, enough: true }] });
        const unknown = askRow({ id: 'ask-2', members: null, issuable: null, enough: null, lines: [{ inventoryId: 501, name: 'medkit', quantityEach: 2, free: 40, needed: null, enough: null }] });
        page([two, unknown]);
        expect(await screen.findByTestId('unit-ask-ask-1')).toHaveTextContent('8× medkit (2 each)');
        const row = screen.getByTestId('unit-ask-ask-2');
        expect(row).toHaveTextContent('Rescue 3, members not counted');
        expect(row).toHaveTextContent('2× medkit each');
        expect(row).not.toHaveTextContent('Enough');
        expect(within(row).getByText('Unavailable')).toBeInTheDocument();
    });

    it('the short line names what is short and takes ISSUE ALL away, hidden not greyed; Decline stays', async () => {
        page([SHORT]);
        const row = await screen.findByTestId('unit-ask-ask-short');
        expect(row).toHaveTextContent('Short: 2 of 4 comms unit');
        expect(row).not.toHaveTextContent('medkit, 2 of');
        expect(row).not.toHaveTextContent('Enough');
        expect(within(row).queryByRole('button', { name: /Issue all/ })).toBeNull();
        expect(within(row).getByRole('button', { name: /Decline/ })).toBeEnabled();
    });

    it('a line known short says so even when another line could not be read', async () => {
        page([askRow({
            id: 'ask-mixed', enough: null,
            lines: [{ inventoryId: 501, name: 'medkit', quantityEach: 1, free: null, needed: 4, enough: null }, { inventoryId: 502, name: 'comms unit', quantityEach: 1, free: 2, needed: 4, enough: false }],
        })]);
        const row = await screen.findByTestId('unit-ask-ask-mixed');
        expect(row).toHaveTextContent('Short: 2 of 4 comms unit');
        expect(within(row).queryByRole('button', { name: /Issue all/ })).toBeNull();
    });

    it('a unit with nobody in it offers no press', async () => {
        page([askRow({ id: 'ask-none', members: 0, issuable: 0, lines: [{ inventoryId: 501, name: 'medkit', quantityEach: 1, free: 40, needed: 0, enough: true }] })]);
        const row = await screen.findByTestId('unit-ask-ask-none');
        expect(row).toHaveTextContent('Rescue 3, no members');
        expect(row).toHaveTextContent('Nobody in the unit');
        expect(within(row).queryByRole('button', { name: /Issue all/ })).toBeNull();
    });

    it('when only the suspended would make it short the press stays: the words say who it covers, never "all"', async () => {
        page([askRow({ id: 'ask-rest', members: 3, issuable: 2, lines: [{ inventoryId: 501, name: 'medkit', quantityEach: 1, free: 2, needed: 2, enough: true }] })]);
        const row = await screen.findByTestId('unit-ask-ask-rest');
        expect(row).toHaveTextContent('Rescue 3, 3 members');
        expect(row).toHaveTextContent('2× medkit');
        expect(within(row).getByTestId('unit-ask-available')).toHaveTextContent('Enough for the 2 not suspended');
        expect(row).not.toHaveTextContent('Enough for all');
        expect(within(row).getByRole('button', { name: 'Issue all to Rescue 3' })).toBeInTheDocument();
    });

    it('everyone suspended offers no press and never a total of nothing; Decline stays', async () => {
        page([askRow({ id: 'ask-all', members: 3, issuable: 0, lines: [{ inventoryId: 501, name: 'medkit', quantityEach: 1, free: 40, needed: 0, enough: true }] })]);
        const row = await screen.findByTestId('unit-ask-ask-all');
        expect(row).toHaveTextContent('Rescue 3, 3 members');
        expect(row).toHaveTextContent('1× medkit each');
        expect(row).not.toHaveTextContent('0× medkit');
        expect(within(row).getByTestId('unit-ask-available')).toHaveTextContent('All under a kit suspension');
        expect(within(row).queryByRole('button', { name: /Issue all/ })).toBeNull();
        expect(within(row).getByRole('button', { name: /Decline/ })).toBeEnabled();
    });

    it('a suspension read that failed is Unavailable and keeps the press: the members stand, nothing says enough', async () => {
        page([askRow({ id: 'ask-unread-s', members: 3, issuable: null, enough: null, lines: [{ inventoryId: 501, name: 'medkit', quantityEach: 1, free: 40, needed: null, enough: null }] })]);
        const row = await screen.findByTestId('unit-ask-ask-unread-s');
        expect(row).toHaveTextContent('Rescue 3, 3 members');
        expect(within(row).getByTestId('unit-ask-available')).toHaveTextContent('Unavailable');
        expect(row).not.toHaveTextContent('Enough');
        expect(within(row).getByRole('button', { name: 'Issue all to Rescue 3' })).toBeInTheDocument();
    });

    it('a figure that could not be read is Unavailable, never "Enough"', async () => {
        page([askRow({ id: 'ask-unread', enough: null, lines: [{ inventoryId: 501, name: 'medkit', quantityEach: 1, free: null, needed: 4, enough: null }] })]);
        const row = await screen.findByTestId('unit-ask-ask-unread');
        expect(within(row).getByTestId('unit-ask-available')).toHaveTextContent('Unavailable');
        expect(row).not.toHaveTextContent('Enough');
    });

    it('A failed read says Unavailable with Try again, and the page never says nothing waits', async () => {
        page(new Error('down'), 0);
        const block = await screen.findByTestId('unit-asks');
        expect(within(block).getByRole('status')).toHaveTextContent("Couldn't read the unit requests.");
        expect(within(block).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
        expect(await screen.findByText('No single member is waiting on you.')).toBeInTheDocument();
        expect(screen.queryByText('Nothing waiting on you.')).toBeNull();
        // The pill does not count what it could not read.
        expect(screen.getByRole('button', { name: /Needs you/ }).textContent).not.toMatch(/\d/);
    });

    it('an answer with nothing open draws no block, and only then "Nothing waiting on you" where the page stays on it', async () => {
        h.perms = new Set(MANAGER);
        page([], 0);
        // With nothing waiting the page lands on what is out; Needs you on demand says the plain empty.
        fireEvent.click(await screen.findByRole('button', { name: /Needs you/ }));
        expect(await screen.findByText('Nothing waiting on you.')).toBeInTheDocument();
        expect(screen.queryByTestId('unit-asks')).toBeNull();
    });

    it('a unit ask waiting alone holds the page on Needs you, counted, with no empty queue under it', async () => {
        page([askRow()], 0);
        await screen.findByTestId('unit-ask-ask-1');
        await waitFor(() => expect(screen.getByRole('button', { name: /Needs you/ })).toHaveTextContent('1'));
        expect(screen.queryByTestId('on-issue')).toBeNull();
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('qm:list_issuances', expect.anything()));
        expect(screen.queryByText('Nothing waiting on you.')).toBeNull();
        const requestsTab = within(screen.getByRole('tablist', { name: 'Quartermaster pages' })).getByRole('tab', { name: /Requests/ });
        await waitFor(() => expect(requestsTab.querySelector('[data-tab-count]')).toHaveTextContent('1'));
    });

    it('a block at its cap is a floor: the pill counts nothing and the tab never the floor', async () => {
        page([askRow()], 3, { ...META, saturated: true });
        await screen.findByTestId('unit-ask-ask-1');
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('qm:list_issuances', expect.anything()));
        expect(screen.getByRole('button', { name: /Needs you/ }).textContent).not.toMatch(/[0-9]/);
        const requestsTab = within(screen.getByRole('tablist', { name: 'Quartermaster pages' })).getByRole('tab', { name: /Requests/ });
        // The tab keeps the overview's exact count; never the floor the block and the queue would add to (1 + 3).
        expect(requestsTab.querySelector('[data-tab-count]')?.textContent).not.toBe('4');
    });

    it('asks and the queue count together on the pill and the tab', async () => {
        page([askRow(), SHORT], 3);
        await screen.findByTestId('unit-ask-ask-1');
        await waitFor(() => expect(screen.getByRole('button', { name: /Needs you/ })).toHaveTextContent('5'));
        const requestsTab = within(screen.getByRole('tablist', { name: 'Quartermaster pages' })).getByRole('tab', { name: /Requests/ });
        await waitFor(() => expect(requestsTab.querySelector('[data-tab-count]')).toHaveTextContent('5'));
    });

    it('hidden without qm:manage: the block is not drawn and its read is never asked for', async () => {
        h.perms = new Set(MEMBER);
        h.subset.mockImplementation(async () => { throw new Error('no read expected'); });
        h.rpc.mockImplementation(async () => null);
        const can = { view: true, request: true, manage: false, admin: false, viewPlaces: false, managePlaces: false };
        render(<RequestsPage can={can} actions={{} as never} rev={0} waiting={null} mine={{ state: { status: 'loading' }, reload: () => undefined }} header={() => null} tabs={() => null} />);
        await act(async () => { await Promise.resolve(); });
        expect(screen.queryByTestId('unit-asks')).toBeNull();
        expect(h.subset.mock.calls.map(([s]) => s)).not.toContain('qm_unit_asks');
    });

    it('a member never opens the page at all', async () => {
        h.perms = new Set(MEMBER);
        h.subset.mockImplementation(async () => ({ issuances: { state: 'unavailable' }, counts: { state: 'unavailable' }, era: { state: 'unavailable' }, unitAsks: { state: 'unavailable' } }));
        h.rpc.mockImplementation(async () => null);
        render(<QuartermasterView page="requests" />);
        await act(async () => { await Promise.resolve(); });
        expect(screen.queryByTestId('unit-asks')).toBeNull();
        expect(h.subset.mock.calls.map(([s]) => s)).not.toContain('qm_unit_asks');
    });
});

describe('the press', () => {
    it('ISSUE ALL sends the ask alone, once, and tells how many went', async () => {
        page([askRow()]);
        fireEvent.click(await screen.findByRole('button', { name: 'Issue all to Rescue 3' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Issued', null, '', expect.objectContaining({ variant: 'success', description: 'Rescue 3 · 4 members' })));
        const presses = h.rpc.mock.calls.filter(([a]) => a === 'qm:issue_unit_ask');
        expect(presses).toEqual([['qm:issue_unit_ask', { askId: 'ask-1' }]]);
    });

    it('a suspended member is named with their end date before the rest go; the second press is a flag, never a list', async () => {
        page([askRow()]);
        const until = '2026-12-01T00:00:00.000Z';
        const base = h.rpc.getMockImplementation()!;
        h.rpc.mockImplementation(async (a: string, p?: Record<string, unknown>) => {
            if (a === 'qm:issue_unit_ask' && !p?.excludeSuspended) throw refused('Some of this unit are under a kit suspension. Issue to the rest?', 'MEMBERS_SUSPENDED', { suspended: [{ memberId: 9, name: 'T. Ansel', endsAt: until }] });
            if (a === 'qm:issue_unit_ask') return { issued: 3, issuanceIds: [1], skipped: 1 };
            return base(a, p);
        });
        fireEvent.click(await screen.findByRole('button', { name: 'Issue all to Rescue 3' }));
        const dialog = await screen.findByTestId('unit-ask-suspended');
        expect(dialog).toHaveTextContent('T. Ansel');
        expect(dialog).toHaveTextContent('Until on 2026-12-01');
        // Nothing has gone: only the first press so far.
        expect(h.addToast).not.toHaveBeenCalledWith('Issued', null, '', expect.anything());
        fireEvent.click(await within(dialog).findByRole('button', { name: 'Issue to the rest' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Issued', null, '', expect.objectContaining({ description: 'Rescue 3 · 3 members, 1 suspended left out' })));
        const presses = h.rpc.mock.calls.filter(([a]) => a === 'qm:issue_unit_ask').map(([, p]) => p);
        expect(presses).toEqual([{ askId: 'ask-1' }, { askId: 'ask-1', excludeSuspended: true }]);
        await waitFor(() => expect(screen.queryByTestId('unit-ask-suspended')).toBeNull());
    });

    it('cancelling the named list sends nothing more', async () => {
        page([askRow()]);
        const base = h.rpc.getMockImplementation()!;
        h.rpc.mockImplementation(async (a: string, p?: Record<string, unknown>) => {
            if (a === 'qm:issue_unit_ask') throw refused('Some of this unit are under a kit suspension. Issue to the rest?', 'MEMBERS_SUSPENDED', { suspended: [{ memberId: 9, name: 'T. Ansel', endsAt: '2026-12-01T00:00:00.000Z' }] });
            return base(a, p);
        });
        fireEvent.click(await screen.findByRole('button', { name: 'Issue all to Rescue 3' }));
        const dialog = await screen.findByTestId('unit-ask-suspended');
        fireEvent.click(await within(dialog).findByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByTestId('unit-ask-suspended')).toBeNull());
        expect(h.rpc.mock.calls.filter(([a]) => a === 'qm:issue_unit_ask')).toHaveLength(1);
    });

    it("the server's refusal reaches the quartermaster in its words, and the row is read again", async () => {
        page([askRow()]);
        const base = h.rpc.getMockImplementation()!;
        h.rpc.mockImplementation(async (a: string, p?: Record<string, unknown>) => {
            if (a === 'qm:issue_unit_ask') throw refused('Not enough comms unit for everyone.', 'UNIT_ASK_SHORT', { inventoryId: 502 });
            return base(a, p);
        });
        fireEvent.click(await screen.findByRole('button', { name: 'Issue all to Rescue 3' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith("Couldn't issue it", null, '', expect.objectContaining({ variant: 'error', description: 'Not enough comms unit for everyone.' })));
        expect(screen.queryByTestId('unit-ask-suspended')).toBeNull();
        await waitFor(() => expect(h.subset.mock.calls.filter(([s]) => s === 'qm_unit_asks').length).toBeGreaterThan(1));
    });

    it('DECLINE asks for a reason, sends what was typed and says who reads it; no reason sends nothing', async () => {
        page([askRow()]);
        fireEvent.click(await screen.findByRole('button', { name: "Decline Rescue 3's request" }));
        const dialog = await screen.findByTestId('unit-ask-decline');
        expect(dialog).toHaveTextContent('M. Sovik reads the reason.');
        await act(async () => { fireEvent.submit(dialog.querySelector('form')!); });
        expect(h.rpc.mock.calls.filter(([a]) => a === 'qm:decline_unit_ask')).toEqual([]);
        expect(dialog).toHaveTextContent('Say why.');
        fireEvent.change(screen.getByTestId('unit-ask-decline-reason'), { target: { value: '  Not this week  ' } });
        await act(async () => { fireEvent.submit(dialog.querySelector('form')!); });
        expect(h.rpc).toHaveBeenCalledWith('qm:decline_unit_ask', { askId: 'ask-1', reason: 'Not this week' });
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Request declined', null, '', expect.anything()));
    });

    it('someone decided first: said, never as a success', async () => {
        page([askRow()]);
        const base = h.rpc.getMockImplementation()!;
        h.rpc.mockImplementation(async (a: string, p?: Record<string, unknown>) => (a === 'qm:decline_unit_ask' ? { applied: false } : base(a, p)));
        fireEvent.click(await screen.findByRole('button', { name: "Decline Rescue 3's request" }));
        fireEvent.change(await screen.findByTestId('unit-ask-decline-reason'), { target: { value: 'No' } });
        await act(async () => { fireEvent.submit(screen.getByTestId('unit-ask-decline').querySelector('form')!); });
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Already decided', null, '', expect.anything()));
        expect(h.addToast).not.toHaveBeenCalledWith('Request declined', null, '', expect.anything());
    });
});

const LINE = (id: number, name: string, onHand = 40): QmInventoryItem => ({
    id, organizationId: 'o', catalogId: id, customName: null, catalog: { id, slug: '', name, category: 'consumable' } as never, locationId: 1, location: { id: 1, name: 'Armoury', type: 'hangar' } as never,
    condition: 'pristine', acquiredAt: '', notes: null, isArchived: false, quantityOnHand: onHand, quantityOnIssue: 0, lastCountedAt: null, createdAt: '', updatedAt: '',
});
const RESCUE = { id: 3, name: 'Rescue 3', leaderId: 1 };
const ask = (line: QmInventoryItem | null = LINE(501, 'Medkit')) => {
    const onDone = vi.fn();
    const onClose = vi.fn();
    h.rpc.mockImplementation(async (a: string) => (a === 'qm:list_inventory' ? [LINE(501, 'Medkit'), LINE(502, 'Comms unit', 9), LINE(503, 'Stim', 3)] : { id: 1 }));
    render(<AskKitDialog line={line} name={line?.catalog?.name} onClose={onClose} onDone={onDone} />);
    return { onDone, onClose };
};
const submit = async () => { await act(async () => { fireEvent.submit(screen.getByTestId('ask-dialog').querySelector('form')!); }); };
const addLine = async (name: RegExp) => {
    fireEvent.click(screen.getByTestId('ask-add'));
    fireEvent.click(await screen.findByRole('button', { name }));
    await screen.findByTestId('ask-add');
};

describe('the ask dialog', () => {
    it('Ask for is a unit leader\'s alone: not a member\'s, not a quartermaster\'s who leads nothing', async () => {
        h.units = [{ id: 3, name: 'Rescue 3', leaderId: 2 }];
        ask();
        expect(screen.queryByText('Ask for')).toBeNull();
        expect(screen.queryByRole('radio', { name: 'Rescue 3' })).toBeNull();
    });

    it('a leader chooses Me or the unit; each stays on its own path; the unit needs a reason', async () => {
        h.units = [RESCUE, { id: 4, name: 'Escort 2', leaderId: 2 }];
        const { onDone, onClose } = ask();
        expect(screen.getByRole('radio', { name: 'Me' })).toBeChecked();
        expect(screen.queryByRole('radio', { name: 'Escort 2' })).toBeNull();
        fireEvent.click(screen.getByRole('radio', { name: 'Rescue 3' }));
        expect(screen.getByText('How many each')).toBeInTheDocument();
        expect(screen.getByText('Whoever is in Rescue 3 when it is issued gets this.')).toBeInTheDocument();
        await submit();
        expect(h.rpc.mock.calls.filter(([a]) => a === 'qm:ask_unit_kit')).toEqual([]);
        expect(screen.getByTestId('ask-dialog')).toHaveTextContent('Say what it is for.');
        fireEvent.change(screen.getByTestId('ask-qty'), { target: { value: '2' } });
        fireEvent.change(screen.getByTestId('ask-note'), { target: { value: ' Standing kit ' } });
        await submit();
        expect(h.rpc).toHaveBeenCalledWith('qm:ask_unit_kit', { unitId: 3, lines: [{ inventoryId: 501, quantityEach: 2 }], reason: 'Standing kit' });
        expect(h.rpc.mock.calls.filter(([a]) => a === 'qm:request_issuance')).toEqual([]);
        expect(onDone).toHaveBeenCalled();
        expect(onClose).toHaveBeenCalled();
    });

    it('a leader who stays on Me asks for themselves, the reason still optional', async () => {
        h.units = [RESCUE];
        ask();
        await submit();
        expect(h.rpc).toHaveBeenCalledWith('qm:request_issuance', { inventoryId: 501, quantity: 1, notes: undefined });
        expect(h.rpc.mock.calls.filter(([a]) => a === 'qm:ask_unit_kit')).toEqual([]);
    });

    it('a leader of three or more picks from a menu; a refusal stays in the dialog in the server\'s words', async () => {
        h.units = [RESCUE, { id: 4, name: 'Escort 2', leaderId: 1 }, { id: 5, name: 'Salvage 1', leaderId: 1 }];
        ask();
        fireEvent.change(screen.getByTestId('ask-for-select'), { target: { value: '5' } });
        fireEvent.change(screen.getByTestId('ask-note'), { target: { value: 'Refit' } });
        h.rpc.mockImplementation(async () => { throw new Error('You do not lead that unit.'); });
        await submit();
        expect(await screen.findByRole('alert')).toHaveTextContent('You do not lead that unit.');
        expect(h.rpc).toHaveBeenCalledWith('qm:ask_unit_kit', expect.objectContaining({ unitId: 5 }));
    });

    it('a unit ask holds a reason of 140 and an each of 1,000', async () => {
        h.units = [RESCUE];
        ask();
        fireEvent.click(screen.getByRole('radio', { name: 'Rescue 3' }));
        fireEvent.change(screen.getByTestId('ask-note'), { target: { value: 'x'.repeat(141) } });
        await submit();
        expect(screen.getByTestId('ask-dialog')).toHaveTextContent('Keep it to 140 characters.');
        fireEvent.change(screen.getByTestId('ask-note'), { target: { value: 'ok' } });
        fireEvent.change(screen.getByTestId('ask-qty'), { target: { value: '1001' } });
        await submit();
        expect(screen.getByTestId('ask-dialog')).toHaveTextContent('At most 1,000 each.');
        expect(h.rpc.mock.calls.filter(([a]) => a === 'qm:ask_unit_kit')).toEqual([]);
    });

    it('more than one line: the picker offers only what is not on the ask, a unit sends them as one ask', async () => {
        h.units = [RESCUE];
        ask();
        fireEvent.click(screen.getByTestId('ask-add'));
        const list = await screen.findByRole('list', { name: 'Kit you can ask for' });
        const offered = within(list).getAllByRole('button').map((b) => b.textContent ?? '');
        expect(offered.some((t) => t.startsWith('Medkit'))).toBe(false);
        expect(offered.some((t) => t.startsWith('Comms unit'))).toBe(true);
        fireEvent.click(screen.getByRole('button', { name: /^Comms unit/ }));
        const lines = await screen.findByTestId('ask-lines');
        expect(lines).toHaveTextContent('Medkit');
        expect(lines).toHaveTextContent('Comms unit');
        expect(screen.getByRole('heading', { name: 'Ask for kit' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('radio', { name: 'Rescue 3' }));
        fireEvent.change(screen.getByTestId('ask-qty-502'), { target: { value: '3' } });
        fireEvent.change(screen.getByTestId('ask-note'), { target: { value: 'Standing kit' } });
        await submit();
        expect(h.rpc).toHaveBeenCalledWith('qm:ask_unit_kit', {
            unitId: 3, reason: 'Standing kit', lines: [{ inventoryId: 501, quantityEach: 1 }, { inventoryId: 502, quantityEach: 3 }],
        });
    });

    it('a line comes off the ask, and a bad quantity on any line stops the press and says which', async () => {
        ask();
        await addLine(/^Comms unit/);
        await addLine(/^Stim/);
        fireEvent.click(screen.getByRole('button', { name: 'Take Stim off the ask' }));
        expect(screen.getByTestId('ask-lines')).not.toHaveTextContent('Stim');
        fireEvent.change(screen.getByTestId('ask-qty-502'), { target: { value: '0' } });
        await submit();
        expect(screen.getByTestId('ask-lines')).toHaveTextContent('A whole number, 1 or more.');
        expect(h.rpc.mock.calls.filter(([a]) => a === 'qm:request_issuance')).toEqual([]);
    });

    it('for me, each line is its own request, in order, with the same reason', async () => {
        const { onClose } = ask();
        await addLine(/^Comms unit/);
        fireEvent.change(screen.getByTestId('ask-qty-502'), { target: { value: '2' } });
        fireEvent.change(screen.getByTestId('ask-note'), { target: { value: 'An op' } });
        await submit();
        expect(h.rpc.mock.calls.filter(([a]) => a === 'qm:request_issuance').map(([, p]) => p)).toEqual([
            { inventoryId: 501, quantity: 1, notes: 'An op' },
            { inventoryId: 502, quantity: 2, notes: 'An op' },
        ]);
        expect(h.addToast).toHaveBeenCalledWith('Asked', null, '', expect.objectContaining({ description: '2 items' }));
        expect(onClose).toHaveBeenCalled();
    });

    it('a refusal part way says how far it got and keeps only what was not sent, so a second press asks for nothing twice', async () => {
        const { onDone, onClose } = ask();
        await addLine(/^Comms unit/);
        await addLine(/^Stim/);
        const list = h.rpc.getMockImplementation()!;
        h.rpc.mockImplementation(async (a: string, p?: Record<string, unknown>) => {
            if (a === 'qm:request_issuance' && p?.inventoryId === 502) throw new Error('Your kit is suspended until 1 December.');
            return list(a, p);
        });
        await submit();
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('1 of 3 sent. Your kit is suspended until 1 December.');
        expect(onClose).not.toHaveBeenCalled();
        expect(onDone).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('ask-lines')).not.toHaveTextContent('Medkit');
        expect(screen.getByTestId('ask-lines')).toHaveTextContent('Comms unit');
        h.rpc.mockClear();
        await submit();
        expect(h.rpc.mock.calls.filter(([a]) => a === 'qm:request_issuance').map(([, p]) => (p as { inventoryId: number }).inventoryId)).toEqual([502]);
    });

    it('nothing went: no "of" sentence, and the line stays', async () => {
        const { onDone } = ask();
        h.rpc.mockImplementation(async () => { throw new Error('Your kit is suspended until 1 December.'); });
        await submit();
        expect(await screen.findByRole('alert')).toHaveTextContent(/^Not sent.*Your kit is suspended until 1 December\.$/);
        expect(onDone).not.toHaveBeenCalled();
    });

    it('at most 20: the twentieth line takes Add away, hidden not greyed, and says why', async () => {
        const many = Array.from({ length: 22 }, (_, i) => LINE(600 + i, `Item ${String(i).padStart(2, '0')}`));
        h.rpc.mockImplementation(async (a: string) => (a === 'qm:list_inventory' ? many : { id: 1 }));
        render(<AskKitDialog line={many[0]} name="Item 00" onClose={vi.fn()} onDone={vi.fn()} />);
        for (let i = 1; i < 20; i += 1) {
            fireEvent.click(screen.getByTestId('ask-add'));
            fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^Item ${String(i).padStart(2, '0')}`) }));
            await waitFor(() => expect(screen.queryByTestId('ask-picker')).toBeNull());
        }
        expect(screen.getByTestId('ask-lines').querySelectorAll('li')).toHaveLength(20);
        expect(screen.queryByTestId('ask-add')).toBeNull();
        expect(screen.getByTestId('ask-full')).toHaveTextContent('An ask holds at most 20 items.');
    }, 30_000);

    it('Back from the picker leaves the ask as it was', async () => {
        ask();
        fireEvent.change(screen.getByTestId('ask-qty'), { target: { value: '5' } });
        fireEvent.click(screen.getByTestId('ask-add'));
        fireEvent.click(await screen.findByTestId('ask-back'));
        expect(await screen.findByTestId('ask-qty')).toHaveValue('5');
    });
});

const own = (x: Partial<QmOwnUnitAsk> = {}): QmOwnUnitAsk => ({
    id: 'm1', unitId: 3, unitName: 'Rescue 3', reason: 'Standing kit', operationId: null, dueBackAt: null, createdAt: iso(Date.now() - DAY),
    status: 'requested', declineReason: null, decidedAt: null, lines: [{ inventoryId: 501, name: 'medkit', quantityEach: 1 }], ...x,
});
const recordWith = (holding: unknown[] = []) => ({
    subject: { id: 1, name: 'D. Okonkwo', avatarUrl: null, joinedAt: null },
    counts: { state: 'ok', data: { lifetime: { onTime: 1, late: 0, damaged: 0, writtenOff: 0, wiped: 0, holding: holding.length, overdue: 0 }, byEra: [] } },
    holding: { state: 'ok', data: holding },
    history: { state: 'ok', data: { rows: [], next: null } },
    eras: { state: 'ok', data: [] },
});
const myRecord = (unitAsks: unknown, holding: unknown[] = []) => {
    h.subset.mockImplementation(async (s: string) => {
        if (s.startsWith('qm_record')) return recordWith(holding);
        if (s.startsWith('qm_mine')) return { issuances: { state: 'ok', data: [] }, counts: { state: 'unavailable' }, era: { state: 'unavailable' }, unitAsks };
        throw new Error(s);
    });
    h.rpc.mockImplementation(async (a: string) => (a === 'qm:list_inventory' ? [] : { applied: true }));
    return render(<QuartermasterView page="record" />);
};

describe("the asker's own asks (qm_mine)", () => {
    it('an answer without the asks is could-not-tell, never none', async () => {
        h.subset.mockImplementation(async () => ({ issuances: { state: 'ok', data: [] }, counts: { state: 'unavailable' }, era: { state: 'unavailable' } }));
        const { fetchMine } = await import('../components/views/logistics/logisticsReads');
        expect((await fetchMine()).unitAsks).toEqual({ state: 'unavailable' });
    });

    it('a declined ask carries its words to the leader, with the rest of what they asked', async () => {
        h.perms = new Set(MEMBER);
        h.units = [RESCUE];
        myRecord({ state: 'ok', data: [own({ id: 'm2', status: 'declined', declineReason: 'Armour is promised this week.', decidedAt: '2026-11-01T00:00:00.000Z' })] });
        const block = await screen.findByTestId('q-unit-asks');
        expect(block).toHaveTextContent('Rescue 3 · 1× medkit each');
        expect(block).toHaveTextContent('Armour is promised this week.');
        expect(block).toHaveTextContent('Declined');
        expect(screen.getByRole('heading', { name: 'Unit requests' }).className).toContain('text-accent');
        // Closed: nothing left to withdraw.
        expect(within(block).queryByRole('button', { name: /Withdraw/ })).toBeNull();
    });

    it("a decline's words are drawn only on a declined ask", async () => {
        h.perms = new Set(MEMBER);
        myRecord({ state: 'ok', data: [own({ id: 'm3', status: 'issued', declineReason: 'leftover words' })] });
        const block = await screen.findByTestId('q-unit-asks');
        expect(block).toHaveTextContent('Issued');
        expect(block).not.toHaveTextContent('leftover words');
    });

    it("Withdraw is on an open ask, for the unit's leader: it sends the ask and reads again", async () => {
        h.perms = new Set(MEMBER);
        h.units = [RESCUE];
        myRecord({ state: 'ok', data: [own()] });
        const block = await screen.findByTestId('q-unit-asks');
        expect(block).toHaveTextContent('With QM');
        fireEvent.click(within(block).getByRole('button', { name: 'Withdraw the request for Rescue 3' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('qm:withdraw_unit_ask', { askId: 'm1' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Withdrawn', null, '', expect.anything()));
        await waitFor(() => expect(h.subset.mock.calls.filter(([s]) => s === 'qm_mine').length).toBeGreaterThan(1));
    });

    it('someone who no longer leads the unit, and holds no qm:manage, has no Withdraw; a quartermaster does', async () => {
        h.perms = new Set(MEMBER);
        h.units = [{ id: 3, name: 'Rescue 3', leaderId: 2 }];
        const first = myRecord({ state: 'ok', data: [own()] });
        expect(within(await screen.findByTestId('q-unit-asks')).queryByRole('button', { name: /Withdraw/ })).toBeNull();
        first.unmount();
        h.perms = new Set(MANAGER);
        myRecord({ state: 'ok', data: [own()] });
        expect(within(await screen.findByTestId('q-unit-asks')).getByRole('button', { name: /Withdraw/ })).toBeInTheDocument();
    });

    it('That part failing says Unavailable; none asked draws no block', async () => {
        h.perms = new Set(MEMBER);
        const first = myRecord({ state: 'unavailable' });
        expect(await screen.findByTestId('q-unit-asks')).toHaveTextContent("Couldn't read your unit requests.");
        first.unmount();
        myRecord({ state: 'ok', data: [] });
        await screen.findByTestId('q-record');
        await waitFor(() => expect(h.subset.mock.calls.some(([s]) => s === 'qm_mine')).toBe(true));
        await act(async () => { await Promise.resolve(); });
        expect(screen.queryByTestId('q-unit-asks')).toBeNull();
    });

    it("another member's record never shows your asks", async () => {
        h.viewer = { id: 9, name: 'Q. Master' };
        h.qmHolder = 1;
        myRecord({ state: 'ok', data: [own()] });
        await screen.findByTestId('q-record');
        await act(async () => { await Promise.resolve(); });
        expect(screen.queryByTestId('q-unit-asks')).toBeNull();
    });

    it("the door's Waiting counts an open unit ask; a closed one does not", () => {
        const counts = { state: 'ok', data: { lifetime: { holding: 0, overdue: 0, onTime: 0, late: 0, damaged: 0, writtenOff: 0, wiped: 0 }, byEra: [] } };
        const mine = (unitAsks: unknown) => ({ status: 'ok', at: 1, data: { issuances: { state: 'ok', data: [{ status: 'requested' }] }, counts, era: { state: 'unavailable' }, unitAsks } });
        const waiting = (u: unknown) => qmMemberDoor({ mine: mine(u) as never, canAsk: true, now: 1 }).figures.find((f) => f.key === 'waiting')?.value;
        expect(waiting({ state: 'ok', data: [own(), own({ id: 'm2', status: 'declined' })] })).toBe(2);
        expect(waiting({ state: 'unavailable' })).toBe(1);
    });
});

describe("the quartermaster's door", () => {
    const queue = { status: 'ok', at: 1, data: { rows: [], total: 0 } } as never;
    const overdue = { status: 'ok', at: 1, data: { rows: [], total: 0 } } as never;
    const figures = (pendingRequests: number) => ({ status: 'ok', at: 1, data: { totalItems: 1, itemsOnIssue: 0, overdueCount: 0, pendingRequests, distinctSkus: 1, recentIssuances: [] } }) as never;
    it('a unit ask waiting alone fills Work requests and never says nothing waits, on the door and its count', () => {
        const door = qmOrgDoor({ figures: figures(1), queue, overdue, now: 1 });
        expect(door.act).toMatchObject({ label: 'Work requests', count: 1 });
        expect(door.lines[0]).toMatchObject({ lead: '1 kit request', text: ' waits on you.' });
        expect(qmCount('org', queue, { status: 'loading' }, figures(1))).toEqual({ n: 1, urgent: true });
    });
    it('with nothing waiting it says so; without the overview the queue is all that speaks', () => {
        expect(qmOrgDoor({ figures: figures(0), queue, overdue, now: 1 }).lines[0]).toEqual({ text: 'No kit requests waiting.' });
        expect(qmOrgDoor({ figures: null, queue, overdue, now: 1 }).act).toMatchObject({ count: 0 });
        expect(qmCount('org', queue, { status: 'loading' }, null)).toEqual({ n: 0, urgent: true });
    });
});

describe('the place on a held line', () => {
    const held = (x: Record<string, unknown>) => ({
        id: 41, organizationId: 'o', inventoryId: 41, inventory: { id: 41, customName: null, catalog: { name: 'Ballistic armour, medium', category: 'armor' } }, issuedToUserId: 1,
        issuedTo: ref(1, 'D. Okonkwo'), quantity: 1, status: 'active', requestedAt: null, issuedAt: iso(Date.now() - 14 * DAY), dueBackAt: null, chaseCount: 0, operationId: null, createdAt: iso(Date.now() - 14 * DAY), ...x,
    });
    const line = async (x: Record<string, unknown>) => {
        myRecord({ state: 'ok', data: [] }, [held(x)]);
        return screen.findByTestId('held-line-41');
    };
    it('leads with the place through PlaceLabel, then how long it has been out', async () => {
        const el = await line({ place: { name: 'Armoury', path: 'Stanton > ArcCorp > Area18' } });
        expect(el).toHaveTextContent('Area18 · Armoury · out 14 days');
        // PlaceLabel's own: every stop rides as its title.
        expect(within(el).getByTitle('Stanton > ArcCorp > Area18 · Armoury')).toBeInTheDocument();
    });
    it('a line with no place says nothing of one', async () => {
        const el = await line({ place: null });
        expect(el).toHaveTextContent(/^Out 14 days$/);
    });
    it('a place that could not be read says so, never a line that reads as having none', async () => {
        const el = await line({});
        expect(el).toHaveTextContent('Place unavailable · out 14 days');
    });
    it('a consumable keeps its place: each member\'s record says where the kit came from', async () => {
        const el = await line({ place: { name: 'Armoury', path: null }, inventory: { id: 41, customName: null, catalog: { name: 'Medkit', category: 'consumable' } } });
        expect(el).toHaveTextContent('Armoury · consumable, not expected back');
    });
    it('an overdue line keeps its place beside its days', async () => {
        const el = await line({ place: { name: 'Main Hangar', path: null }, dueBackAt: iso(Date.now() - 9 * DAY), isOverdue: true });
        expect(el.textContent).toMatch(/^Main Hangar · due .* · 9 days over$/);
    });
});
