import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';

// =============================================================================
// The screens read the clock the way the server does
// =============================================================================
// A motion shows its close time and stops offering the ballot once it passes (the server refuses it anyway); a manager
// picks the vote's length when opening it. An order past its expiry reads Expired whether or not the clock has recorded it.
// A stalled bill says so. An order's controls follow the server's rules. Hidden, not disabled.

const h = vi.hoisted(() => ({
    permissions: ['gov:manage', 'gov:participate', 'gov:view'] as string[],
    holders: [] as unknown[],
    positions: [] as unknown[],
    subsets: {} as Record<string, unknown>,
    rpc: vi.fn(async (_action: string, _payload?: unknown): Promise<unknown> => ({})),
}));

/** The viewer's date formatter, fixed so the text is assertable: `T(<iso>)`. */
const fmt = Object.assign(
    (iso?: string | null) => `T(${iso ?? ''})`,
    { date: (iso?: string | null) => `d(${iso ?? ''})`, time: (iso?: string | null) => `t(${iso ?? ''})`, prefs: {} },
);

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5 }, hasPermission: (p: string) => h.permissions.includes(p) }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, units: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({ governmentPositions: h.positions, governmentPositionHolders: h.holders, refreshGovernment: async () => undefined }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: () => undefined, confirm: async () => true }) }));
vi.mock('../components/views/wiki/WikiEditor', () => ({ default: () => null }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            const key = Object.keys(h.subsets).find((k) => subset.startsWith(k));
            if (!key) throw Object.assign(new Error('not here'), { status: 500 });
            const v = h.subsets[key];
            if (v instanceof Error) throw v;
            return JSON.parse(JSON.stringify(v));
        },
    },
}));

const { default: MotionRecordPage } = await import('../components/views/government/motions/MotionRecordPage');
const { default: OrderRecordPage } = await import('../components/views/government/orders/OrderRecordPage');
const { default: OrdersTab } = await import('../components/views/government/OrdersTab');
const { default: LegislationTab } = await import('../components/views/government/LegislationTab');

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();
const meta = { cap: 25, returned: 1, saturated: false, oldestIncludedAt: null };
const person = (id: number, name: string) => ({ id, name, avatarUrl: null });

const motionRecord = (over: Record<string, unknown> = {}) => ({
    motion: {
        id: 1, title: 'That the fleet buys a Reclaimer', status: 'Voting', isSecretBallot: false, restrictedToOfficeIds: [], restrictedOffices: [],
        createdBy: person(9, 'Ander Kraus'), votingStart: iso(Date.now() - HOUR), closesAt: iso(Date.now() + 5 * HOUR), concludedAt: null, flaggedAt: null,
        tally: { for: 1, against: 0, abstain: 0 }, hasVoted: false, createdAt: iso(Date.now() - DAY), description: null, concludedBy: null, ...over,
    },
    voted: { state: 'ok', data: { count: 1, of: 7 } },
    me: { hasVoted: false },
});
const motionPage = () => render(<MotionRecordPage motionId={1} crumbs={[{ label: 'Government' }, { label: 'Motions' }]} icon="fa-landmark" bodyClassName="" onGone={() => undefined} />);

beforeEach(() => {
    h.permissions = ['gov:manage', 'gov:participate', 'gov:view'];
    h.holders = [];
    h.positions = [];
    h.subsets = {};
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => ({}));
});
afterEach(cleanup);

describe('a motion on its record page', () => {
    it('a voting motion shows when it closes and offers the ballot', async () => {
        const closesAt = iso(Date.now() + 5 * HOUR);
        h.subsets = { 'gov_motion&': motionRecord({ closesAt }) };
        motionPage();
        expect(await screen.findByText(`Motion · Closes T(${closesAt})`)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'For' })).toBeInTheDocument();
    });

    it('past its close time the ballot is gone and it says so', async () => {
        h.subsets = { 'gov_motion&': motionRecord({ closesAt: iso(Date.now() - 60_000) }) };
        motionPage();
        expect(await screen.findByText('Motion · Voting has closed')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'For' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Against' })).toBeNull();
    });

    it('a flagged motion tells a manager what to do; a member without gov:manage does not see it', async () => {
        h.subsets = { 'gov_motion&': motionRecord({ closesAt: iso(Date.now() - DAY), flaggedAt: iso(Date.now() - HOUR) }) };
        const { unmount } = motionPage();
        expect(await screen.findByTestId('motion-flag')).toHaveTextContent('Its vote time ran out');
        expect(screen.getByTestId('motion-flag')).toHaveTextContent('Conclude or cancel it.');
        unmount();
        h.permissions = ['gov:participate', 'gov:view'];
        motionPage();
        await screen.findByTestId('motion-record');
        expect(screen.queryByTestId('motion-flag')).toBeNull();
    });

    it('opening the vote sends the chosen length (default 24 hours)', async () => {
        h.subsets = { 'gov_motion&': motionRecord({ status: 'Open', closesAt: null, votingStart: null }) };
        motionPage();
        const length = await screen.findByLabelText('The vote runs for') as HTMLSelectElement;
        expect(length.value).toBe('24');
        expect(within(length).getAllByRole('option').map((o) => o.textContent)).toEqual(['1 hour', '6 hours', '12 hours', '24 hours', '48 hours', '72 hours']);
        fireEvent.change(length, { target: { value: '6' } });
        fireEvent.click(screen.getByRole('button', { name: 'Open the vote' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:start_motion_vote', { motionId: 1, durationHours: 6 }));
    });

    it('the length control is hidden from a member who cannot open votes', async () => {
        h.permissions = ['gov:participate', 'gov:view'];
        h.subsets = { 'gov_motion&': motionRecord({ status: 'Open', closesAt: null }) };
        motionPage();
        await screen.findByTestId('motion-record');
        expect(screen.queryByLabelText('The vote runs for')).toBeNull();
        expect(screen.queryByTestId('motion-manage')).toBeNull();
    });
});

const orderRow = (id: string, over: Record<string, unknown> = {}) => ({
    id, number: null, title: `Order ${id}`, status: 'active', effectiveAt: iso(Date.now() - DAY), expiresAt: null, issuedAt: iso(Date.now() - DAY),
    revokedAt: null, createdAt: iso(Date.now() - DAY), issuer: person(5, 'Me'), issuerOffice: { id: 2, name: 'Ministry', abolished: false },
    appliesToAll: true, appliesTo: [], preamble: null, revokedReason: null, ...over,
});

describe('standing orders read the clock', () => {
    it('an order in force past its expiry reads Expired', async () => {
        h.subsets = { 'gov_orders&': { govOrders: [orderRow('a', { expiresAt: iso(Date.now() - 60_000) }), orderRow('b')], govOrdersMeta: { ...meta, returned: 2 }, govOrdersNext: null } };
        render(<OrdersTab filter="all" embedded />);
        const a = (await screen.findByText('Order a')).closest('[role="row"]') as HTMLElement;
        expect(within(a).getByText('Expired')).toBeInTheDocument();
        const b = screen.getByText('Order b').closest('[role="row"]') as HTMLElement;
        expect(within(b).queryByText('Expired')).toBeNull();
        expect(within(b).getByTestId('order-in-force')).toHaveTextContent(/^Since/);
    });
});

// Editing a draft needs its issuing office with the power to issue; revoke is the author while in the office (even one
// that lost the power), the office's holder with the power, or gov:admin.
describe('an order\'s record shows only what the server would let this member do', () => {
    const seatIn = (positionId: number) => ({ id: 1, positionId, userId: 5, startedAt: iso(Date.now() - DAY), endedAt: null, termEndsAt: null });
    const ID = 'aaaaaaaa-0000-4000-8000-00000000000d';
    const open = async (row: Record<string, unknown>) => {
        h.permissions = ['gov:participate', 'gov:view'];
        h.subsets = { 'gov_order&': { order: { ...row, body: 'Body', rationale: null, revokedBy: null, revokedByOffice: null, relatedBill: null } } };
        render(<OrderRecordPage orderId={ID} crumbs={[{ label: 'Government' }]} icon="fa-landmark" bodyClassName="" onGone={() => undefined} onClosed={() => undefined} onOpenBill={() => undefined} />);
        return screen.findByTestId('order-record');
    };

    it('a draft author who no longer holds an issuing seat sees Delete, never Edit', async () => {
        h.positions = [{ id: 2, name: 'Ministry', canIssueOrders: true }];
        await open(orderRow(ID, { status: 'draft', issuedAt: null }));
        expect(screen.queryByRole('button', { name: 'Edit draft' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Put it in force' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Delete draft' })).toBeInTheDocument();
    });

    it('a draft author in the issuing office with the power sees Edit and Put it in force', async () => {
        h.positions = [{ id: 2, name: 'Ministry', canIssueOrders: true }];
        h.holders = [seatIn(2)];
        await open(orderRow(ID, { status: 'draft', issuedAt: null }));
        expect(screen.getByRole('button', { name: 'Edit draft' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Put it in force' })).toBeInTheDocument();
    });

    it('the author still in an office that lost the power to issue sees Revoke', async () => {
        h.positions = [{ id: 2, name: 'Ministry', canIssueOrders: false }];
        h.holders = [seatIn(2)];
        await open(orderRow(ID));
        expect(screen.getByRole('button', { name: 'Revoke' })).toBeInTheDocument();
    });

    it('a holder of that office who is not the author, without the power, sees no Revoke', async () => {
        h.positions = [{ id: 2, name: 'Ministry', canIssueOrders: false }];
        h.holders = [seatIn(2)];
        await open(orderRow(ID, { issuer: person(9, 'Someone else') }));
        expect(screen.queryByRole('button', { name: 'Revoke' })).toBeNull();
    });
});

describe('a stalled bill says so', () => {
    it('a bill in Voting the server flags as stalled wears Stalled; a younger one does not', async () => {
        const bill = (id: number, stalled: boolean) => ({
            id, title: `Bill ${id}`, summary: null, status: 'Voting', author: person(9, 'Ada'), sponsorOffice: null, isConstitutionalAmendment: false,
            votingStart: iso(Date.now() - (stalled ? 15 : 2) * DAY), votingEnd: null, tally: { for: 0, against: 0, abstain: 0 }, stalled,
            createdAt: iso(Date.now() - 20 * DAY), updatedAt: iso(Date.now() - DAY),
        });
        h.subsets = { 'gov_bills&': { govBills: [bill(1, true), bill(2, false)], govBillsMeta: { ...meta, returned: 2 }, govBillsNext: null } };
        render(<LegislationTab onViewLegislation={() => undefined} embedded />);
        const stalled = await screen.findAllByTestId('bill-stalled');
        expect(stalled).toHaveLength(1);
        expect(screen.getByText('Bill 1').closest('li')).toContainElement(stalled[0]);
    });
});
