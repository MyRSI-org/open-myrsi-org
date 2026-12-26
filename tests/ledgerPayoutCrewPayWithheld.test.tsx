import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import { OperationStatus, type HydratedOperation } from '../types';

// =============================================================================
// The debrief draws "Withheld" for another member's payout to a reader the books preset narrows
// =============================================================================
// The read is the server's own (lib/operations/crewPay.ts withholdCrewPay, the function lib/db/opGuests.ts applies): the
// screen draws its rows and works nothing out. The reader's own line keeps its figure, another member's says Withheld in
// the payout column (never 0 or a figure), a settled unstamped line says Withheld too, and no paid count is drawn.
// An open read draws every figure as before. The Custom shares editor never opens over a narrowed read.

const h = vi.hoisted(() => ({
    viewer: { id: 2, organizationId: 'org-host' } as { id: number; organizationId: string },
    perms: new Set<string>(['operations:view']),
}));

const fmt = Object.assign(
    (iso?: string | null) => `T(${iso ?? ''})`,
    { date: (iso?: string | null) => `d(${iso ?? ''})`, time: (iso?: string | null) => `t(${iso ?? ''})`, prefs: {} },
);

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: { finances: { enabled: true } } }, rpcAction: vi.fn(), refreshOperations: vi.fn(async () => undefined) }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ setOperationPayoutMode: vi.fn(), setOperationPayoutSplits: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewMemberProfile: vi.fn() }) }));
const roster = [{ id: 1, name: 'Ander Kraus' }, { id: 2, name: 'Mireille Okonkwo' }, { id: 4, name: 'Odis Vane' }];
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: roster, memberById: new Map(roster.map((u) => [u.id, u])) }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));

const LedgerPayout = (await import('../components/views/operations/debrief/LedgerPayout')).default;
const { payoutsOf } = await import('../components/views/operations/debrief/debriefModel');
const { withholdCrewPay } = await import('../lib/operations/crewPay');

type Participant = HydratedOperation['participants'][number];
const participant = (userId: number, name: string, over: Partial<Participant> = {}): Participant => ({
    userId,
    user: { id: userId, name, organizationId: 'org-host' } as Participant['user'],
    timeJoined: '2026-09-20T18:00:00Z',
    isReady: false,
    ...over,
});
const READY_AT = '2026-09-20T19:00:00Z';
const PAID_AT = '2026-09-21T10:00:00Z';

/** Concluded, unsettled, an Even split of 2,990,000 over three: 996,666 each. */
function op(over: Partial<HydratedOperation> = {}): HydratedOperation {
    return {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Halo Sweep',
        organizationId: 'org-host',
        status: OperationStatus.Concluded,
        tracksUec: true,
        totalUec: 3_420_000,
        totalCosts: 430_000,
        payoutMode: 'equal',
        activeStartTime: '2026-09-20T17:00:00Z',
        activeEndTime: READY_AT,
        debriefLocksAt: '2099-01-01T00:00:00Z',
        settleReadyAt: READY_AT,
        settledAt: null,
        viewer: { staff: false, deputy: false, onRoster: true },
        participants: [participant(1, 'Ander Kraus'), participant(2, 'Mireille Okonkwo'), participant(4, 'Odis Vane')],
        log: [],
        ...over,
    } as HydratedOperation;
}
/** The read as the server sends it to reader 2 under Summary only. */
const narrowed = (o: HydratedOperation) => withholdCrewPay(o, 2, Date.parse(READY_AT));
const amountOf = (id: number) => within(screen.getByTestId(`op-payout-row-${id}`)).getByTestId('payout-amount');
const stateOf = (id: number) => within(screen.getByTestId(`op-payout-row-${id}`)).getByTestId('op-payout-state');

beforeEach(() => {
    h.viewer = { id: 2, organizationId: 'org-host' };
    h.perms = new Set(['operations:view']);
});
afterEach(() => { cleanup(); });

describe('a narrowed read on the debrief', () => {
    it("draws the reader's own figure and Withheld for every other member's payout", () => {
        render(<LedgerPayout operation={narrowed(op())} />);
        expect(amountOf(2)).toHaveTextContent(/^996,666$/);
        for (const id of [1, 4]) {
            expect(amountOf(id)).toHaveTextContent(/^Withheld$/);
            expect(screen.getByTestId(`op-payout-row-${id}`)).not.toHaveTextContent('996,666');
            expect(screen.getByTestId(`op-payout-row-${id}`)).not.toHaveTextContent('%');
        }
        expect(screen.getByTestId('op-payout-row-2')).toHaveTextContent('33.3%');
        // The totals stay: the preset shows totals.
        expect(screen.getByTestId('ledger-net')).toHaveTextContent('2,990,000');
    });

    it('works nothing out: the model reads the server rows, a figure it does not carry is null, never 0', () => {
        const s = payoutsOf(narrowed(op()), Date.parse(READY_AT));
        expect(s.rows.find((r) => r.userId === 2)).toMatchObject({ withheld: false, amount: 996_666 });
        expect(s.rows.find((r) => r.userId === 1)).toMatchObject({ withheld: true, amount: null, sharePercent: null, allowance: null });
        expect(s).toMatchObject({ owed: null, paidCount: null, countWithheld: true });
        // A crewPay that says another figure is what is drawn: the screen never recomputes it.
        const o = narrowed(op());
        const forged = { ...o, crewPay: { ...o.crewPay!, rows: o.crewPay!.rows.map((r) => (r.userId === 2 ? { ...r, amount: 5 } : r)) } };
        expect(payoutsOf(forged, Date.parse(READY_AT)).rows.find((r) => r.userId === 2)?.amount).toBe(5);
    });

    it('settled: a stamped line reads Paid, an unstamped one Withheld, and no paid count is drawn (an open read keeps it)', () => {
        const settled = op({
            settledAt: '2026-09-20T20:00:00Z',
            participants: [participant(1, 'Ander Kraus', { payoutPaidAt: PAID_AT, payoutPaidBy: 1 }), participant(2, 'Mireille Okonkwo'), participant(4, 'Odis Vane')],
        });
        render(<LedgerPayout operation={narrowed(settled)} />);
        expect(stateOf(1)).toHaveTextContent('Paid');
        expect(stateOf(4)).toHaveTextContent(/^Withheld$/);
        expect(stateOf(2)).toHaveTextContent('Not paid');
        // Beside the stamps a count would name who was owed nothing; none, and not "Paid: Unavailable" either.
        expect(screen.queryByTestId('paid-count')).toBeNull();
        expect(screen.queryByText(/ of \d+ paid|Paid: Unavailable/)).toBeNull();
        cleanup();
        render(<LedgerPayout operation={settled} />);
        expect(screen.getByTestId('paid-count')).toHaveTextContent('1 of 3 paid');
    });

    it('never opens the Custom shares editor over a narrowed read, whoever holds the pen', () => {
        h.perms = new Set(['operations:view', 'operations:manage']);
        const custom = op({ payoutMode: 'custom', settleReadyAt: null, viewer: { staff: true, deputy: false, onRoster: true } });
        render(<LedgerPayout operation={narrowed(custom)} />);
        expect(screen.queryAllByRole('textbox')).toHaveLength(0);
        cleanup();
        render(<LedgerPayout operation={custom} />);
        expect(screen.queryAllByRole('textbox')).toHaveLength(3);
    });
});

describe('an open read', () => {
    it('draws every figure as before, no Withheld', () => {
        render(<LedgerPayout operation={op()} />);
        for (const id of [1, 2, 4]) expect(amountOf(id)).toHaveTextContent(/^996,666$/);
        expect(screen.queryByText('Withheld')).toBeNull();
    });
});

describe('the list row and the detail together (mergeOperationDetail)', () => {
    it("keeps the withheld lines whichever read carries them, the detail's first", async () => {
        const { mergeOperationDetail } = await import('../components/views/operations/mergeOperationDetail');
        const list = narrowed(op());
        const detail = narrowed(op({ totalUec: 4_000_000 }));
        expect(mergeOperationDetail(op(), detail).crewPay).toEqual(detail.crewPay);
        expect(mergeOperationDetail(list, op()).crewPay).toEqual(list.crewPay);
        expect(mergeOperationDetail(list, detail).crewPay).toEqual(detail.crewPay);
        expect(mergeOperationDetail(op(), op())).not.toHaveProperty('crewPay', expect.anything());
    });
});
