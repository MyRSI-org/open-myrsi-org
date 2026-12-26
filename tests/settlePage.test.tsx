import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import { OperationStatus, type HydratedOperation } from '../types';

// =============================================================================
// Settle is a PAGE under the operation with its own address (`?view=operation-settle&operation=<id>`), crumbs Operations,
// the op, Settle on the kit PageBar, never a dialog; the same reads (finance:list_accounts, finance:preview_settlement)
// and the same rule for who sees it as the debrief's Settle (SettleRoute); settled, it goes back to the operation's
// debrief with no toast.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(['finance:manage']),
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => null),
    toast: vi.fn(),
    nav: {
        selectedOperation: null as unknown,
        setActiveView: vi.fn(),
        viewOperationDetails: vi.fn(),
        replaceOperationDetails: vi.fn(),
        openOperations: vi.fn(),
    },
    refresh: vi.fn(async () => undefined),
    fmt: Object.assign((s?: string | null) => s ?? '', { date: (s?: string | null) => s ?? '', time: (s?: string | null) => s ?? '', prefs: {} }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, organizationId: 'org-host' }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { features: { finances: { enabled: true } } }, refreshOperations: h.refresh }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => h.nav }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: async () => true }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], memberById: new Map() }) }));

const SettlePage = (await import('../components/views/finances/settle/SettlePage')).default;
const SettleRoute = (await import('../components/views/finances/settle/SettleRoute')).default;
const { parseAddress, formatAddress, OPERATION_SETTLE_VIEW } = await import('../lib/addressable');
const { screenReachOf } = await import('../lib/support/screenReach');
const { ALL_NAV_ITEMS } = await import('../lib/navManifest');

const OP = '11111111-1111-4111-8111-111111111111';

function op(over: Partial<HydratedOperation> = {}): HydratedOperation {
    return {
        id: OP, name: 'Halo Sweep', organizationId: 'org-host', status: OperationStatus.Concluded, tracksUec: true,
        totalUec: 3_420_000, totalCosts: 430_000, payoutMode: 'equal', activeStartTime: '2026-09-20T17:00:00Z',
        activeEndTime: '2026-09-20T19:00:00Z', debriefLocksAt: '2099-01-01T00:00:00Z', settleReadyAt: '2026-09-20T19:00:00Z',
        settledAt: null, settledBy: null, viewer: { staff: true, deputy: false, onRoster: true }, alliedOrgs: [], participants: [], log: [],
        ...over,
    } as HydratedOperation;
}

const preview = (accountId?: number) => ({
    operationId: OP, readyAt: '2026-09-20T19:00:00Z', settledAt: null, earned: 1_000, costTotal: 0, pool: 1_000, costs: [],
    payouts: [{ userId: 3, name: 'Ander Kraus', amount: 1_000, sharePercent: 100, payee: 'member', declinedRsvp: false, tickedBefore: false }],
    unpaid: [], payoutTotal: 1_000, orgKeeps: 0, entryCount: 2,
    account: accountId ? { id: accountId, name: 'Ops float', heldBefore: 0, heldAfter: 1_000 } : null, blockers: [], planVersion: 'p2',
});

function wire(accounts = [{ id: 1, name: 'General', isActive: true }, { id: 3, name: 'Ops float', isActive: true }]) {
    h.rpc.mockImplementation(async (a: string, p?: unknown) => {
        if (a === 'finance:list_accounts') return accounts;
        if (a === 'finance:preview_settlement') return preview((p as { accountId?: number }).accountId);
        if (a === 'finance:settle_operation') return { groupId: 'g' };
        return null;
    });
}

beforeEach(() => {
    h.perms = new Set(['finance:manage']);
    h.rpc.mockReset();
    h.toast.mockReset();
    h.refresh.mockClear();
    h.nav.selectedOperation = null;
    h.nav.setActiveView.mockReset();
    h.nav.viewOperationDetails.mockReset();
    h.nav.replaceOperationDetails.mockReset();
    h.nav.openOperations.mockReset();
});
afterEach(cleanup);

const page = (over: Partial<React.ComponentProps<typeof SettlePage>> = {}) => {
    const props = { operationId: OP, operationName: 'Halo Sweep', onOperations: vi.fn(), onOperation: vi.fn(), onSettled: vi.fn(), ...over };
    render(<SettlePage {...props} />);
    return props;
};

describe('Settle is a page under the operation, never a dialog', () => {
    it('crumbs Operations, the op, Settle on the page bar; the page is Settle; the two crumbs go back', async () => {
        wire();
        const props = page();
        await screen.findByTestId('settle-to-pay');
        expect(screen.queryByRole('dialog')).toBeNull();
        const crumbs = screen.getByTestId('settle-crumbs');
        expect(within(crumbs).getByRole('heading', { level: 1 })).toHaveTextContent(/^Settle$/);
        fireEvent.click(within(crumbs).getByRole('button', { name: 'Halo Sweep' }));
        expect(props.onOperation).toHaveBeenCalledTimes(1);
        // A phone's glyph is the same way back as the crumb.
        for (const b of within(crumbs).getAllByRole('button', { name: 'Operations' })) fireEvent.click(b);
        expect(props.onOperations).toHaveBeenCalled();
        // The consequence is the bar's quiet line.
        expect(within(crumbs).getByText(/^Debrief closed · 1 participant$/)).toBeInTheDocument();
    });

    it('a classified operation\'s name in the crumbs is out of a report\'s picture; an open one\'s is not', async () => {
        wire([]);
        page({ classified: true });
        await screen.findByTestId('settle-crumbs');
        expect(within(screen.getByTestId('settle-crumbs')).getByText('Halo Sweep')).toHaveAttribute('data-capture', 'classified');
        cleanup();
        page();
        expect(within(screen.getByTestId('settle-crumbs')).getByText('Halo Sweep')).not.toHaveAttribute('data-capture');
    });

    it("a classified operation's Settle page is a classified view, as its record is; an open one's is not", async () => {
        wire([]);
        page({ classified: true });
        expect(await screen.findByTestId('settle-page')).toHaveAttribute('data-capture-view', 'classified');
        cleanup();
        page();
        expect(screen.getByTestId('settle-page')).not.toHaveAttribute('data-capture-view');
    });

    it('asks for the account before it offers Settle (hidden, never greyed), then Settle writes the previewed batch', async () => {
        wire();
        const props = page();
        await waitFor(() => expect(screen.getByTestId('settle-choose')).toHaveTextContent('Choose the account to pay from.'));
        expect(screen.queryByRole('button', { name: /^Settle ·/ })).toBeNull();
        fireEvent.click(screen.getByRole('radio', { name: /Ops float/ }));
        await waitFor(() => expect(screen.getByRole('button', { name: 'Settle · write 2 entries' })).toBeEnabled());
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Settle · write 2 entries' })); });
        expect(h.rpc).toHaveBeenCalledWith('finance:settle_operation', { operationId: OP, accountId: 3, planVersion: 'p2' });
        expect(props.onSettled).toHaveBeenCalledTimes(1);
    });

    it('A settlement that takes the account below zero says so plainly before Settle; one that does not says nothing', async () => {
        wire();
        h.rpc.mockImplementation(async (a: string, p?: unknown) => {
            if (a === 'finance:list_accounts') return [{ id: 1, name: 'General', isActive: true }, { id: 3, name: 'Ops float', isActive: true }];
            if (a !== 'finance:preview_settlement') return null;
            const base = preview((p as { accountId?: number }).accountId);
            return (p as { accountId?: number }).accountId === 1 ? { ...base, costTotal: 1_400, account: { id: 1, name: 'General', heldBefore: 0, heldAfter: -400 } } : base;
        });
        page();
        fireEvent.click(await screen.findByRole('radio', { name: /General/ }));
        const said = await screen.findByTestId('settle-below-zero');
        expect(said).toHaveTextContent(/^Settling takes this account below zero/);
        expect(said).toHaveTextContent(/The operation's costs are booked as already paid\. The payouts wait until the account holds enough to cover them\.$/);
        expect(screen.getByRole('button', { name: 'Settle · write 2 entries' })).toBeEnabled();
        fireEvent.click(screen.getByRole('radio', { name: /Ops float/ }));
        await waitFor(() => expect(screen.getByTestId('settle-account')).toHaveTextContent(/^Ops float holds/));
        expect(screen.queryByTestId('settle-below-zero')).toBeNull();
    });

    it.each([
        ['raised from below zero with no costs: nothing said', { costTotal: 0, heldBefore: -1_500, heldAfter: -500 }, null],
        ['raised from below zero with costs under its earnings: nothing said', { costTotal: 200, heldBefore: -1_500, heldAfter: -700 }, null],
        ['lowered from below zero: further below zero, the costs and no payouts', { costTotal: 1_400, payoutTotal: 0, heldBefore: -100, heldAfter: -500 },
            /^Settling takes this account further below zero\s*The operation's costs are booked as already paid\.$/],
        ['lowered with no costs named: the payouts alone', { costTotal: 0, payoutTotal: 1_000, heldBefore: 0, heldAfter: -400 },
            /^Settling takes this account below zero\s*The payouts wait until the account holds enough to cover them\.$/],
    ])('The below-zero notice, %s', async (_name, over, words) => {
        const { heldBefore, heldAfter, ...plan } = over as { heldBefore: number; heldAfter: number; costTotal: number; payoutTotal?: number };
        h.rpc.mockImplementation(async (a: string, p?: unknown) => {
            if (a === 'finance:list_accounts') return [{ id: 1, name: 'General', isActive: true }];
            if (a !== 'finance:preview_settlement') return null;
            const base = preview((p as { accountId?: number }).accountId);
            return { ...base, ...plan, account: { id: 1, name: 'General', heldBefore, heldAfter } };
        });
        page();
        fireEvent.click(await screen.findByRole('radio', { name: /General/ }));
        await waitFor(() => expect(screen.getByTestId('settle-account')).toHaveTextContent(/^General holds/));
        if (words === null) expect(screen.queryByTestId('settle-below-zero')).toBeNull();
        else expect(screen.getByTestId('settle-below-zero')).toHaveTextContent(words);
    });

    it('a refused Settle is said on the page in the server\'s words and nothing moves on', async () => {
        wire([{ id: 1, name: 'General', isActive: true }]);
        h.rpc.mockImplementation(async (a: string, p?: unknown) => {
            if (a === 'finance:list_accounts') return [{ id: 1, name: 'General', isActive: true }];
            if (a === 'finance:preview_settlement') return preview((p as { accountId?: number }).accountId);
            throw new Error('The account does not hold enough. (ref: 7)');
        });
        const props = page();
        await waitFor(() => expect(screen.getByRole('button', { name: 'Settle · write 2 entries' })).toBeEnabled());
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Settle · write 2 entries' })); });
        expect(screen.getByRole('alert')).toHaveTextContent(/^The account does not hold enough\.$/);
        expect(props.onSettled).not.toHaveBeenCalled();
    });
});

describe('SettleRoute: the debrief\'s own rule for Settle, and the way back', () => {
    it('a finance:manage holder on a ready operation gets the page; settled, it goes to the debrief with no toast', async () => {
        wire([{ id: 1, name: 'General', isActive: true }]);
        const o = op();
        h.nav.selectedOperation = o;
        render(<SettleRoute />);
        await waitFor(() => expect(screen.getByRole('button', { name: 'Settle · write 2 entries' })).toBeEnabled());
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Settle · write 2 entries' })); });
        expect(h.nav.viewOperationDetails).toHaveBeenCalledWith(o, 'debrief');
        expect(h.nav.replaceOperationDetails).not.toHaveBeenCalled();
        expect(h.refresh).toHaveBeenCalled();
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('without finance:manage nothing is drawn or read: the operation\'s debrief instead', () => {
        h.perms = new Set();
        const o = op();
        h.nav.selectedOperation = o;
        render(<SettleRoute />);
        expect(screen.queryByTestId('settle-page')).toBeNull();
        expect(h.rpc).not.toHaveBeenCalled();
        // A correction (the entry replaced), never a navigation: Back passes the Settle address.
        expect(h.nav.replaceOperationDetails).toHaveBeenCalledWith(o, 'debrief');
        expect(h.nav.viewOperationDetails).not.toHaveBeenCalled();
    });

    it('an operation settled meanwhile, or none open, takes the page away', () => {
        const o = op({ settledAt: '2026-09-21T10:00:00Z' });
        h.nav.selectedOperation = o;
        render(<SettleRoute />);
        expect(screen.queryByTestId('settle-page')).toBeNull();
        expect(h.nav.replaceOperationDetails).toHaveBeenCalledWith(o, 'debrief');
        expect(h.nav.viewOperationDetails).not.toHaveBeenCalled();
        cleanup();
        h.nav.selectedOperation = null;
        render(<SettleRoute />);
        expect(h.nav.setActiveView).toHaveBeenCalledWith('operations');
    });
});

describe('the address and the picture', () => {
    it('`?view=operation-settle&operation=<id>` is the operation\'s Settle page, written back the same; its record keeps its tab', () => {
        const a = parseAddress(`?view=operation-settle&operation=${OP}&tab=debrief`);
        expect(a).toMatchObject({ entity: { kind: 'operation', id: OP }, view: OPERATION_SETTLE_VIEW, opSettle: true });
        expect(a.opTab).toBeUndefined();
        expect(formatAddress('/', a)).toBe(`/?view=operation-settle&operation=${OP}`);
        const rec = parseAddress(`?view=operation-detail&operation=${OP}&tab=debrief`);
        expect(rec.opSettle).toBeUndefined();
        expect(formatAddress('/', rec)).toBe(`/?view=operation-detail&operation=${OP}&tab=debrief`);
    });

    it('the page is under Operations in the nav and its picture is the reporter\'s alone (payees by relation, accounts by permission)', () => {
        expect(ALL_NAV_ITEMS.find((i) => i.view === 'operations')?.alsoActive).toContain(OPERATION_SETTLE_VIEW);
        expect(screenReachOf(OPERATION_SETTLE_VIEW)).toBe('reporterOnly');
    });
});
