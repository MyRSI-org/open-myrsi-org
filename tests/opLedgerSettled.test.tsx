import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render as rtlRender, screen, cleanup, within, fireEvent, act, waitFor } from '@testing-library/react';
import { OperationStatus, type HydratedOperation } from '../types';
import { SETTLEMENT_BLOCKER_WORDS, type SettlementPreview } from '../lib/settlementPlan';

// =============================================================================
// The payout side of the debrief
// =============================================================================
// The Ledger tab is gone; its job is the debrief's "Ledger & payout". A settled op says so — "Settled {date}
// by {name}. The payouts wait on the treasury desk." — and shows each share's paid state from the ledger's
// mirror (payout_paid_at/by, written when the desk approves the payout), names an allied guest without
// claiming a paid state, splits a loss as nothing, and offers no money control. Settle is the treasury's;
// drawn only for finance:manage with Finances on, in the host org, for an op closed under v16 and not
// settled; hidden otherwise, never greyed.

const h = vi.hoisted(() => ({
    viewer: { id: 1, organizationId: 'org-host' } as { id: number; organizationId: string },
    perms: new Set<string>(['finance:manage', 'operations:manage']),
    features: { finances: { enabled: true } } as Record<string, unknown>,
    rpcAction: vi.fn(async (_action: string, _payload?: unknown): Promise<unknown> => null),
    ops: {} as Record<string, ReturnType<typeof vi.fn>>,
    addToast: vi.fn(),
    viewOp: vi.fn(),
    // The navigation the harness below provides.
    NavCtx: null as unknown as React.Context<Record<string, unknown>>,
    react: null as unknown as typeof React,
}));

const fmt = Object.assign(
    (iso?: string | null) => `T(${iso ?? ''})`,
    { date: (iso?: string | null) => `d(${iso ?? ''})`, time: (iso?: string | null) => `t(${iso ?? ''})`, prefs: {} },
);

import { EMPTY_MEMBER_CHIP_ROSTER, MemberChipRosterContext, type MemberChipRoster } from '../components/shared/ui/surface/memberChipRoster';

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: h.features }, rpcAction: h.rpcAction, refreshOperations: vi.fn(async () => undefined) }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => h.ops }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewMemberProfile: vi.fn(), openOperations: vi.fn(), setActiveView: vi.fn(), ...h.react.use(h.NavCtx) }) }));
const roster = [{ id: 1, name: 'Ander Kraus' }, { id: 2, name: 'Mireille Okonkwo' }, { id: 50, name: 'Quartermaster Rhee' }];
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: roster, memberById: new Map(roster.map((u) => [u.id, u])) }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: async () => true }) }));

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;
const DebriefLedgerPayout = (await import('../components/views/operations/debrief/LedgerPayout')).default;
const SettleRoute = (await import('../components/views/finances/settle/SettleRoute')).default;

/**
 * The debrief's money with the navigation around it: Settle opens the operation's Settle page in its place (the real
 * route, its gate and its way back), and going to the operation brings the debrief back.
 */
const HarnessNavContext = React.createContext<Record<string, unknown>>({});
h.react = React;
h.NavCtx = HarnessNavContext;
function LedgerPayout({ operation, readOnly }: { operation: HydratedOperation; readOnly?: boolean }) {
    const [page, setPage] = React.useState<'debrief' | 'settle'>('debrief');
    const nav = {
        selectedOperation: operation,
        openSettle: () => setPage('settle'),
        viewOperationDetails: (o: unknown, tab: unknown) => { h.viewOp(o, tab); setPage('debrief'); },
        // A Settle page the viewer may no longer use goes to the debrief as a correction (the entry replaced).
        replaceOperationDetails: () => setPage('debrief'),
    };
    return <HarnessNavContext value={nav}>{page === 'settle' ? <SettleRoute /> : <DebriefLedgerPayout operation={operation} readOnly={readOnly} />}</HarnessNavContext>;
}
const { payoutsOf } = await import('../components/views/operations/debrief/debriefModel');
const { projectOperationGuests } = await import('../lib/operations/guestProjection');
const { MemberChipGuestsContext } = await import('../components/shared/ui/surface/memberChipGuests');
const { opGuestsOf } = await import('../components/views/operations/opGuests');
const { PARTNER_WITHHELD_LABEL, WITHHELD_GUEST_LABEL } = await import('../lib/guestLabel');

type Participant = HydratedOperation['participants'][number];
const participant = (userId: number, name: string, orgId: string, over: Partial<Participant> = {}): Participant => ({
    userId,
    user: { id: userId, name, organizationId: orgId } as Participant['user'],
    timeJoined: '2026-09-20T18:00:00Z',
    isReady: false,
    ...over,
});

const SETTLED_AT = '2026-09-20T20:00:00.123456+00:00';
const READY_AT = '2026-09-20T19:00:00Z';
const PAID_AT = '2026-09-21T10:00:00Z';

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
        settledAt: SETTLED_AT,
        settledBy: 50,
        isJoint: true,
        viewer: { staff: true, deputy: false, onRoster: true },
        alliedOrgs: [{ id: 1, operationId: 'x', organizationId: 'org-ally', accepted: true, invitedAt: READY_AT }],
        participants: [
            participant(1, 'Ander Kraus', 'org-host', { payoutPaidAt: PAID_AT, payoutPaidBy: 50 }),
            participant(2, 'Mireille Okonkwo', 'org-host'),
            participant(3, 'Vex', 'org-ally'),
        ],
        log: [],
        ...over,
    } as HydratedOperation;
}

const unsettled = (over: Partial<HydratedOperation> = {}) => op({ settledAt: null, settledBy: null, participants: op().participants.map((p) => ({ ...p, payoutPaidAt: undefined, payoutPaidBy: undefined })), ...over });
const state = (userId: number) => within(screen.getByTestId(`op-payout-row-${userId}`)).getByTestId('op-payout-state');

beforeEach(() => {
    h.viewer = { id: 1, organizationId: 'org-host' };
    h.perms = new Set(['finance:manage', 'operations:manage']);
    h.features = { finances: { enabled: true } };
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async () => null);
    h.addToast.mockClear();
    h.viewOp.mockClear();
    h.ops = {
        setOperationPayoutMode: vi.fn(async () => undefined),
        setOperationPayoutSplits: vi.fn(async () => undefined),
        addOperationUec: vi.fn(async () => undefined),
        addOperationCost: vi.fn(async () => undefined),
    };
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('a settled operation — settled and paid read from the ledger', () => {
    it('says it is settled, by whom, and shows each share\'s paid state from the mirror', () => {
        render(<LedgerPayout operation={op()} />);
        expect(screen.getByTestId('op-settled')).toHaveTextContent(`Settled d(${SETTLED_AT}) by Quartermaster Rhee. The payouts wait on the treasury desk.`);
        expect(state(1)).toHaveTextContent(`Paid d(${PAID_AT}) by Quartermaster Rhee`);
        expect(state(2)).toHaveTextContent('Not paid');
        // A guest's desk payout is not mirrored here: the row says who they are, never a paid state.
        expect(state(3)).toHaveTextContent(/^Allied guest$/);
        expect(screen.getByTestId('paid-count')).toHaveTextContent('1 of 2 paid');
    });

    it('the shares are the kit RowTable: it scrolls sideways on its own, a phone row is the member over the payout, the paid state under the name', () => {
        render(<LedgerPayout operation={op()} />);
        const table = screen.getByTestId('payout-table');
        expect(table.querySelector('table')).toBeNull();
        expect(within(table).getByRole('region', { name: 'Payouts' })).toHaveClass('overflow-x-auto');
        const row = within(screen.getByTestId('op-payout-row-1'));
        const cellOf = (el: HTMLElement) => el.closest('[role="cell"]') as HTMLElement;
        const [member] = row.getAllByRole('cell');
        expect(member).not.toHaveClass('max-sm:hidden');
        expect(cellOf(row.getByTestId('payout-amount'))).not.toHaveClass('max-sm:hidden');
        expect(cellOf(row.getByTestId('op-payout-state'))).toHaveClass('max-sm:hidden');
        expect(member.querySelector('.sm\\:hidden')).toHaveTextContent(/^Paid/);
    });

    it('offers no money control: no record, no split control, no settle — the mode as words, payouts not estimated', () => {
        render(<LedgerPayout operation={op()} />);
        expect(screen.queryByRole('button', { name: /Record take|Record cost/ })).toBeNull();
        expect(screen.queryByRole('radiogroup', { name: 'Split model' })).toBeNull();
        expect(screen.queryByTestId('settle-open')).toBeNull();
        expect(screen.getByTestId('payout-mode')).toHaveTextContent('Even');
        expect(screen.getByRole('columnheader', { name: 'Payout' })).toBeInTheDocument();
        expect(screen.queryByRole('columnheader', { name: 'Estimate' })).toBeNull();
    });

    it('a share that rounds to nothing is owed nothing (a guest\'s too)', () => {
        render(<LedgerPayout operation={op({
            payoutMode: 'custom',
            participants: [
                participant(1, 'Ander Kraus', 'org-host', { payoutSharePercent: 100 }),
                participant(2, 'Mireille Okonkwo', 'org-host', { payoutSharePercent: 0 }),
                participant(3, 'Vex', 'org-ally', { payoutSharePercent: 0 }),
            ],
        })} />);
        expect(state(2)).toHaveTextContent(/^Nothing owed$/);
        expect(state(3)).toHaveTextContent(/^Nothing owed$/);
        expect(state(1)).toHaveTextContent('Not paid');
        expect(screen.getByTestId('paid-count')).toHaveTextContent('0 of 1 paid');
        // Settled: the custom shares are words, never inputs, whoever is looking.
        expect(screen.queryAllByRole('textbox')).toHaveLength(0);
        expect(screen.getByTestId('op-payout-row-1')).toHaveTextContent('100.0%');
    });

    it('a member reads a custom split as words: no share input, no save', () => {
        h.perms = new Set(['operations:view']);
        render(<LedgerPayout operation={unsettled({
            status: OperationStatus.Active, payoutMode: 'custom', viewer: { staff: false, deputy: false, onRoster: true },
            participants: [participant(1, 'Ander Kraus', 'org-host', { payoutSharePercent: 60 }), participant(2, 'Mireille Okonkwo', 'org-host', { payoutSharePercent: 40 })],
        })} />);
        expect(screen.queryAllByRole('textbox')).toHaveLength(0);
        expect(screen.queryByRole('button', { name: /Save shares|Reset to even/ })).toBeNull();
        expect(screen.getByTestId('op-payout-row-1')).toHaveTextContent('60.0%');
    });

    it('a guest is whoever is not of the host org — from an allied viewer\'s side too', () => {
        h.viewer = { id: 3, organizationId: 'org-ally' };
        render(<LedgerPayout operation={op({ viewer: { staff: false, deputy: false, onRoster: true } })} />);
        expect(state(3)).toHaveTextContent(/^Allied guest$/);
        expect(state(2)).toHaveTextContent('Not paid');
    });
});

// The recorded bug: the host's debrief read a guest by their user object's org, which the guest projection never sets
// (guestUserOf), so a settled joint op's guest read "Not paid" and was counted owed. The host's settlement writes a
// guest's payout as a named desk line paid by hand (no member to mark), so the debrief claims no paid state for it.
describe('a guest as the server sends them: their key and label, no org on their user', () => {
    const GUEST_KEY = -4821;
    const asServerSends = (o: HydratedOperation, label: { handle: string; orgCode: string }) =>
        projectOperationGuests(o, new Set([1, 2, 50]), new Map([[3, { key: GUEST_KEY, label, certifications: label.orgCode ? [] : null }]]));
    const renderAs = (o: HydratedOperation) => render(
        <MemberChipGuestsContext value={opGuestsOf(o)}><LedgerPayout operation={o} /></MemberChipGuestsContext>,
    );

    it('settled: the guest line reads as the desk\'s, not "Not paid", and is not counted owed', () => {
        const o = asServerSends(op(), { handle: 'Vex', orgCode: 'CV' });
        expect(o.participants.find((p) => p.userId === GUEST_KEY)?.user?.organizationId).toBeUndefined();
        renderAs(o);
        expect(state(GUEST_KEY)).toHaveTextContent(/^Allied guest$/);
        expect(screen.getByTestId('paid-count')).toHaveTextContent('1 of 2 paid');
        const s = payoutsOf(o, Date.parse(READY_AT));
        expect(s.rows.find((r) => r.userId === GUEST_KEY)).toMatchObject({ guest: true, paid: { word: 'Allied guest' } });
        expect([s.paidCount, s.owed]).toEqual([1, 2]);
    });

    it('not settled yet: the guest\'s share is still owed, "Not paid"', () => {
        const s = payoutsOf(asServerSends(unsettled(), { handle: 'Vex', orgCode: 'CV' }), Date.parse(READY_AT));
        expect(s.rows.find((r) => r.userId === GUEST_KEY)).toMatchObject({ guest: true, paid: { word: 'Not paid' } });
        expect(s.owed).toBe(3);
    });

    it('a guest whose org is withheld from the reader is "Another org": nothing of the org, no link, and the same settled line', () => {
        const o = asServerSends(op(), WITHHELD_GUEST_LABEL);
        renderAs(o);
        const row = screen.getByTestId(`op-payout-row-${GUEST_KEY}`);
        expect(row).toHaveTextContent(PARTNER_WITHHELD_LABEL);
        expect(row).not.toHaveTextContent(/Vex|CV|org-ally/);
        expect(within(row).queryByRole('link')).toBeNull();
        expect(state(GUEST_KEY)).toHaveTextContent(/^Allied guest$/);
        expect(screen.getByTestId('paid-count')).toHaveTextContent('1 of 2 paid');
    });
});

// The Operations sweep: a settled By role weight op said "Shares follow the weight your org sets for each seat role", a
// sentence about the org's weights today over a split already paid on the weights at its close.
describe('the note under the split says what it was once settled', () => {
    it.each([
        ['role', 'Each share followed the weight of the seat role held at the close.', 'Shares follow the weight your org sets for each seat role.'],
        ['custom', 'Every share was set by hand.', 'You set every share. They must add up to 100%.'],
        ['equal', 'Everyone on the roster got the same share.', 'Everyone on the roster gets the same share.'],
    ] as const)('%s: settled, the past; before, what it does', (payoutMode, settledNote, liveNote) => {
        render(<LedgerPayout operation={op({ payoutMode })} />);
        expect(screen.getByTestId('payout-mode-note')).toHaveTextContent(settledNote);
        cleanup();
        render(<LedgerPayout operation={unsettled({ payoutMode })} />);
        expect(screen.getByTestId('payout-mode-note')).toHaveTextContent(liveNote);
    });
});

describe('the split', () => {
    it('a loss splits nothing: no negative share, settled or not, and the net still shows the loss', () => {
        for (const loss of [op({ totalUec: 100_000, totalCosts: 600_000, participants: unsettled().participants }), unsettled({ totalUec: 100_000, totalCosts: 600_000, status: OperationStatus.Active })]) {
            render(<LedgerPayout operation={loss} />);
            for (const id of [1, 2, 3]) expect(screen.getByTestId(`op-payout-row-${id}`)).not.toHaveTextContent(/[-−]\s?\d/);
            expect(screen.getByTestId('ledger-net')).toHaveTextContent('−500,000');
            expect(screen.getByText('A loss splits nothing.')).toBeInTheDocument();
            cleanup();
        }
    });

    it('a weighted split with no recorded end shows the same figures whenever it is opened (it runs to the ready time)', () => {
        const weighted = op({
            payoutMode: 'weighted', totalUec: 1_000_000, totalCosts: 0, activeStartTime: '2026-09-20T18:00:00Z', activeEndTime: undefined, isJoint: false, alliedOrgs: [],
            participants: [participant(1, 'Ander Kraus', 'org-host', { timeJoined: '2026-09-20T18:00:00Z' }), participant(2, 'Mireille Okonkwo', 'org-host', { timeJoined: '2026-09-20T18:40:00Z' })],
        });
        vi.useFakeTimers({ toFake: ['Date'] });
        for (const now of ['2026-09-20T19:30:00Z', '2026-09-25T09:00:00Z']) {
            vi.setSystemTime(new Date(now));
            render(<LedgerPayout operation={weighted} />);
            expect(screen.getByTestId('op-payout-row-1')).toHaveTextContent('750,000');
            expect(screen.getByTestId('op-payout-row-2')).toHaveTextContent('250,000');
            cleanup();
        }
    });

    it('the staff of a live op record take and costs and choose the split; the payouts are an estimate, with no paid column', async () => {
        render(<LedgerPayout operation={unsettled({ status: OperationStatus.Active, settleReadyAt: null, activeEndTime: undefined })} />);
        expect(screen.getByRole('button', { name: 'Record take' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Record cost' })).toBeInTheDocument();
        expect(screen.getByRole('columnheader', { name: 'Estimate' })).toBeInTheDocument();
        expect(screen.queryAllByTestId('op-payout-state')).toHaveLength(0);
        await act(async () => { fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Split model' })).getByRole('radio', { name: 'By time' })); });
        expect(h.ops.setOperationPayoutMode).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', 'weighted');
        expect(screen.queryByTestId('settle-open')).toBeNull();
    });

    it('a member sees the split and the estimate, and no control', () => {
        h.perms = new Set(['operations:view']);
        render(<LedgerPayout operation={unsettled({ status: OperationStatus.Active, viewer: { staff: false, deputy: false, onRoster: true } })} />);
        expect(screen.queryByRole('button', { name: /Record take|Record cost/ })).toBeNull();
        expect(screen.queryByRole('radiogroup', { name: 'Split model' })).toBeNull();
        expect(screen.getByTestId('payout-mode')).toHaveTextContent('Even');
    });

    it('custom shares save only when they make 100%', async () => {
        render(<LedgerPayout operation={unsettled({ status: OperationStatus.Active, payoutMode: 'custom', participants: [participant(1, 'Ander Kraus', 'org-host'), participant(2, 'Mireille Okonkwo', 'org-host')] })} />);
        const save = screen.getByRole('button', { name: 'Save shares' });
        // While shares are typed a phone row is the member over the share box (the kit TextInput), not the estimate.
        const box = screen.getByLabelText('Share for Ander Kraus, percent');
        expect(box.className).toContain('py-[11px]');
        expect(box.closest('[role="cell"]')).not.toHaveClass('max-sm:hidden');
        expect(within(screen.getByTestId('op-payout-row-1')).getByTestId('payout-amount').closest('[role="cell"]')).toHaveClass('max-sm:hidden');
        fireEvent.change(box, { target: { value: '70' } });
        expect(save).toBeDisabled();
        fireEvent.change(screen.getByLabelText('Share for Mireille Okonkwo, percent'), { target: { value: '30' } });
        await act(async () => { fireEvent.click(save); });
        expect(h.ops.setOperationPayoutSplits).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', [{ userId: 1, percent: 70 }, { userId: 2, percent: 30 }]);
    });
});

describe('Settle: the treasury\'s, shown only to finance:manage with Finances on — hidden otherwise, never greyed', () => {
    const ready = () => unsettled({ isJoint: false, alliedOrgs: [] });

    it('drawn for treasury authority with Finances on, in the host org, for a ready op', () => {
        render(<LedgerPayout operation={ready()} />);
        expect(screen.getByTestId('settle-open')).toHaveTextContent('Settle 3 payouts…');
        expect(screen.queryByText('Ready to settle. The treasury settles it.')).toBeNull();
    });

    it('without finance:manage it is not drawn, and the op reads ready for the treasury', () => {
        h.perms = new Set(['operations:manage']);
        render(<LedgerPayout operation={ready()} />);
        expect(screen.queryByTestId('settle-open')).toBeNull();
        expect(screen.queryByRole('button', { name: /Settle/ })).toBeNull();
        expect(screen.getByText('Ready to settle. The treasury settles it.')).toBeInTheDocument();
    });

    it('with Finances off it is not drawn', () => {
        h.features = { finances: { enabled: false } };
        render(<LedgerPayout operation={ready()} />);
        expect(screen.queryByTestId('settle-open')).toBeNull();
    });

    it('an allied org\'s treasurer is not offered the host\'s settlement', () => {
        h.viewer = { id: 7, organizationId: 'org-ally' };
        render(<LedgerPayout operation={ready()} />);
        expect(screen.queryByTestId('settle-open')).toBeNull();
    });

    it('an op closed before v16 is not offered, and says why', () => {
        render(<LedgerPayout operation={unsettled({ isJoint: false, alliedOrgs: [], settleReadyAt: null })} />);
        expect(screen.queryByTestId('settle-open')).toBeNull();
        expect(screen.getByText(SETTLEMENT_BLOCKER_WORDS.closed_before_v16)).toBeInTheDocument();
    });

    it('a live op is not offered (it is not closed)', () => {
        render(<LedgerPayout operation={unsettled({ status: OperationStatus.Active, settleReadyAt: null })} />);
        expect(screen.queryByTestId('settle-open')).toBeNull();
    });
});

describe('Finances off: the paid mark by hand, a tick per line and the count', () => {
    beforeEach(() => {
        h.features = { finances: { enabled: false } };
        h.perms = new Set(['operations:manage']);
        h.ops.setPayoutPaid = vi.fn(async () => undefined);
    });
    const tickOf = (userId: number) => within(state(userId)).queryByTestId('payout-paid-tick') as HTMLInputElement | null;

    it('the staff tick each member line, an allied guest is never ticked, the count is x of y, and nothing says the treasury settles it', () => {
        render(<LedgerPayout operation={unsettled({ participants: [participant(1, 'Ander Kraus', 'org-host', { payoutPaidAt: PAID_AT, payoutPaidBy: 1 }), participant(2, 'Mireille Okonkwo', 'org-host'), participant(3, 'Vex', 'org-ally')] })} />);
        expect(tickOf(1)?.checked).toBe(true);
        expect(state(1)).toHaveTextContent(`d(${PAID_AT})`);
        expect(tickOf(2)?.checked).toBe(false);
        expect(tickOf(3)).toBeNull();
        expect(state(3)).toHaveTextContent(/^Allied guest$/);
        expect(screen.getByTestId('paid-count')).toHaveTextContent('1 of 2 paid');
        expect(screen.queryByText('Ready to settle. The treasury settles it.')).toBeNull();
        expect(screen.queryByTestId('settle-open')).toBeNull();
    });

    it('a tick sends the act for that member, and an untick takes it back', async () => {
        render(<LedgerPayout operation={unsettled({ participants: [participant(1, 'Ander Kraus', 'org-host', { payoutPaidAt: PAID_AT, payoutPaidBy: 1 }), participant(2, 'Mireille Okonkwo', 'org-host')] })} />);
        fireEvent.click(tickOf(2) as HTMLInputElement);
        await waitFor(() => expect(h.ops.setPayoutPaid).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', 2, true));
        await waitFor(() => expect((tickOf(1) as HTMLInputElement).disabled).toBe(false));
        fireEvent.click(tickOf(1) as HTMLInputElement);
        await waitFor(() => expect(h.ops.setPayoutPaid).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', 1, false));
    });

    it('a refusal is said in its words', async () => {
        h.ops.setPayoutPaid = vi.fn(async () => { throw new Error('Finances is on, so payouts are marked paid on the treasury desk.'); });
        render(<LedgerPayout operation={unsettled({ isJoint: false, alliedOrgs: [], participants: [participant(2, 'Mireille Okonkwo', 'org-host')] })} />);
        fireEvent.click(tickOf(2) as HTMLInputElement);
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Not marked paid', null, '', expect.objectContaining({ variant: 'error', description: 'Finances is on, so payouts are marked paid on the treasury desk.' })));
    });

    it('a member who is not staff reads the paid state, with no tick', () => {
        render(<LedgerPayout operation={unsettled({ viewer: { staff: false, deputy: false, onRoster: true } as HydratedOperation['viewer'] })} />);
        expect(tickOf(2)).toBeNull();
        expect(state(2)).toHaveTextContent('Not paid');
        expect(screen.getByTestId('paid-count')).toHaveTextContent('0 of 2 paid');
    });

    it('a preview, a settled operation and Finances on draw no tick', () => {
        const { unmount } = render(<LedgerPayout operation={unsettled()} readOnly />);
        expect(tickOf(2)).toBeNull();
        unmount();
        const second = render(<LedgerPayout operation={op()} />);
        expect(tickOf(2)).toBeNull();
        second.unmount();
        h.features = { finances: { enabled: true } };
        render(<LedgerPayout operation={unsettled()} />);
        expect(within(screen.getByTestId('op-payout-row-2')).queryByTestId('payout-paid-tick')).toBeNull();
        expect(screen.queryByTestId('paid-count')).toBeNull();
    });

    it('a line the split pays nothing is owed nothing, and is not counted', () => {
        render(<LedgerPayout operation={unsettled({ totalUec: 100, totalCosts: 500 })} />);
        expect(tickOf(2)).toBeNull();
        expect(state(2)).toHaveTextContent(/^Nothing owed$/);
        expect(screen.queryByTestId('paid-count')).toBeNull();
    });
});

/** The chip's own roster, as MembersProvider publishes it: a link needs someone it holds. */
function ChipRoster({ children }: { children: React.ReactNode }) {
    const byId = new Map(roster.map((u) => [u.id, u])) as unknown as MemberChipRoster['byId'];
    return <MemberChipRosterContext value={{ ...EMPTY_MEMBER_CHIP_ROSTER, byId }}>{children}</MemberChipRosterContext>;
}

describe('the settle modal: \'s preview, then \'s settle at that plan', () => {
    const preview = (over: Partial<SettlementPreview> = {}): SettlementPreview => ({
        operationId: '11111111-1111-4111-8111-111111111111', readyAt: READY_AT, settledAt: null,
        earned: 3_420_000, costTotal: 430_000, pool: 2_990_000,
        costs: [{ category: 'kit_supply', amount: 300_000 }, { category: null, amount: 130_000 }],
        payouts: [
            { userId: 1, name: 'Ander Kraus', amount: 996_666, sharePercent: 33.3, payee: 'member', declinedRsvp: false, tickedBefore: true },
            { userId: 3, name: 'Vex', amount: 996_666, sharePercent: 33.3, payee: 'guest', declinedRsvp: false, tickedBefore: false },
        ],
        unpaid: [], payoutTotal: 1_993_332, orgKeeps: 996_668, entryCount: 5,
        account: null, blockers: [], planVersion: 's1.abc',
        ...over,
    });
    const accounts = [{ id: 7, name: 'Ops fund', isActive: true }, { id: 8, name: 'Old', isActive: false }];

    const wire = (opts: { blockers?: SettlementPreview['blockers']; settle?: () => Promise<unknown> } = {}) => {
        h.rpcAction.mockImplementation(async (action: string, payload?: unknown) => {
            if (action === 'finance:list_accounts') return accounts;
            if (action === 'finance:preview_settlement') {
                const accountId = (payload as { accountId?: number }).accountId;
                return preview({
                    blockers: opts.blockers ?? [],
                    account: accountId ? { id: accountId, name: 'Ops fund', heldBefore: 1_000_000, heldAfter: 3_990_000 } : null,
                });
            }
            if (action === 'finance:settle_operation') return opts.settle ? opts.settle() : { groupId: 'g-1' };
            return null;
        });
    };

    it('A payee links to their record where the reader may open it: never a guest, never someone off the roster', async () => {
        h.perms = new Set(['finance:manage', 'operations:manage', 'user:view:roster']);
        h.rpcAction.mockImplementation(async (action: string) => {
            if (action === 'finance:list_accounts') return accounts;
            if (action === 'finance:preview_settlement') return preview({
                payouts: [
                    { userId: 1, name: 'Ander Kraus', amount: 996_666, sharePercent: 33.3, payee: 'member', declinedRsvp: false, tickedBefore: true },
                    { userId: 99, name: 'Left Already', amount: 1, sharePercent: 0, payee: 'member', declinedRsvp: false, tickedBefore: false },
                    { userId: 3, name: 'Vex', amount: 996_666, sharePercent: 33.3, payee: 'guest', declinedRsvp: false, tickedBefore: false },
                ],
            });
            return null;
        });
        render(<ChipRoster><LedgerPayout operation={unsettled({ isJoint: false, alliedOrgs: [] })} /></ChipRoster>);
        fireEvent.click(screen.getByTestId('settle-open'));
        const modal = await screen.findByTestId('settle-page');
        await waitFor(() => expect(modal.querySelector('[data-payee="1"]')).not.toBeNull());
        const payee = (id: number) => modal.querySelector(`[data-payee="${id}"]`) as HTMLElement;
        expect(within(payee(1)).getByRole('link', { name: /Ander Kraus/ })).toBeInTheDocument();
        expect(within(payee(99)).queryByRole('link')).toBeNull();
        expect(payee(99)).toHaveTextContent('Left Already');
        expect(within(payee(3)).queryByRole('link')).toBeNull();
    });

    it('decision 5: an allied guest reads as their label, marked a guest and paid by hand, in the row and in who rounds to nothing', async () => {
        h.perms = new Set(['finance:manage', 'operations:manage', 'user:view:roster']);
        h.rpcAction.mockImplementation(async (action: string) => {
            if (action === 'finance:list_accounts') return accounts;
            if (action === 'finance:preview_settlement') return preview({
                payouts: [{ userId: 3, name: 'Vance (JIM)', amount: 996_666, sharePercent: 33.3, payee: 'guest', declinedRsvp: false, tickedBefore: false }],
                unpaid: [{ userId: 4, name: 'Allied guest' }],
            });
            return null;
        });
        render(<ChipRoster><LedgerPayout operation={unsettled({ isJoint: false, alliedOrgs: [] })} /></ChipRoster>);
        fireEvent.click(screen.getByTestId('settle-open'));
        const modal = await screen.findByTestId('settle-page');
        await waitFor(() => expect(modal.querySelector('[data-payee="3"]')).not.toBeNull());
        const row = modal.querySelector('[data-payee="3"]') as HTMLElement;
        expect(row).toHaveTextContent('Vance (JIM)');
        expect(row).toHaveTextContent('Guest');
        expect(within(row).queryByRole('link')).toBeNull();
        expect(within(modal).getByText(/Their share rounds to nothing: Allied guest\./)).toBeInTheDocument();
    });

    it('A reader who may not open the record reads the payee as text', async () => {
        h.perms = new Set(['finance:manage', 'operations:manage']);
        wire();
        render(<ChipRoster><LedgerPayout operation={unsettled({ isJoint: false, alliedOrgs: [] })} /></ChipRoster>);
        fireEvent.click(screen.getByTestId('settle-open'));
        const modal = await screen.findByTestId('settle-page');
        await waitFor(() => expect(modal.querySelector('[data-payee="1"]')).not.toBeNull());
        const row = modal.querySelector('[data-payee="1"]') as HTMLElement;
        expect(row).toHaveTextContent('Ander Kraus');
        expect(within(row).queryByRole('link')).toBeNull();
    });

    it('Each payee\'s line names the role, the weight and the hull allowance its amount was split on', async () => {
        h.rpcAction.mockImplementation(async (action: string) => {
            if (action === 'finance:list_accounts') return accounts;
            if (action === 'finance:preview_settlement') return preview({
                allowancePercent: 10,
                payouts: [
                    { userId: 1, name: 'Ander Kraus', amount: 1_452_285, sharePercent: 48.57, payee: 'member', declinedRsvp: false, tickedBefore: false, role: 'Pilot', tenths: 15, hulls: 1, allowance: 299_000 },
                    { userId: 2, name: 'Mireille Okonkwo', amount: 768_857, sharePercent: 25.71, payee: 'member', declinedRsvp: false, tickedBefore: false, noSeat: true, role: null, tenths: 10, hulls: 0, allowance: 0 },
                ],
            });
            return null;
        });
        render(<LedgerPayout operation={unsettled({ isJoint: false, alliedOrgs: [], payoutMode: 'role' })} />);
        fireEvent.click(screen.getByTestId('settle-open'));
        const modal = within(await screen.findByTestId('settle-page'));
        const lines = await modal.findAllByTestId('settle-split-line');
        expect(lines.map((l) => l.textContent)).toEqual(['Pilot · ×1.5 · Hull +10% · 299,000', 'No seat · ×1']);
        expect(modal.getByTestId('settle-split')).toHaveTextContent('By role weight');
        expect(screen.getByText(/^Debrief closed/)).toHaveTextContent(/^Debrief closed · 2 participants$/);
    });

    it('While the basis could not be read the plan has no payout lines; Unavailable, never 0 or "pays nobody"', async () => {
        // The server's shape (lib/settlementPlan.ts): basis_unread, no payout lines, so nothing paid and the pool "kept".
        h.rpcAction.mockImplementation(async (action: string) => {
            if (action === 'finance:list_accounts') return accounts;
            if (action === 'finance:preview_settlement') return preview({ blockers: ['basis_unread'], allowancePercent: undefined, payouts: [], payoutTotal: 0, orgKeeps: 2_990_000, entryCount: 3 });
            return null;
        });
        render(<LedgerPayout operation={unsettled({ isJoint: false, alliedOrgs: [], payoutMode: 'custom', splitBasis: { state: 'unread' } })} />);
        fireEvent.click(screen.getByTestId('settle-open'));
        const modal = within(await screen.findByTestId('settle-page'));
        await waitFor(() => expect(modal.getByTestId('settle-blocked')).toHaveTextContent(SETTLEMENT_BLOCKER_WORDS.basis_unread));
        expect(modal.getByTestId('settle-to-pay')).toHaveTextContent(/^Unavailable$/);
        // No count it cannot vouch for: the split's word alone under To pay, and the batch Unavailable (the plan lists no payout).
        const focal = modal.getByTestId('settle-focal');
        expect(focal).toHaveTextContent('Custom shares');
        expect(focal).not.toHaveTextContent(/\d+\s+payouts?/i);
        expect(modal.getByTestId('settle-batch')).toHaveTextContent(/^Entries in one batch: Unavailable$/);
        expect(modal.getByTestId('settle-writes')).not.toHaveTextContent(/\d+\s+entr(y|ies) in one batch/i);
        expect(modal.getByTestId('settle-payees-unread')).toHaveTextContent('Unavailable.');
        expect(modal.queryByText('This split pays nobody.')).toBeNull();
        expect(modal.queryByTestId('settle-keeps')).toBeNull();
        // The page bar's line names no count either: never "0 participants".
        expect(screen.getByText(/^Debrief closed/)).toHaveTextContent(/^Debrief closed$/);
    });

    it('shows the preview\'s figures — take, costs by the ledger\'s words, payouts, what the org keeps, the account before and after', async () => {
        wire();
        render(<LedgerPayout operation={unsettled({ isJoint: false, alliedOrgs: [] })} />);
        fireEvent.click(screen.getByTestId('settle-open'));
        const modal = within(await screen.findByTestId('settle-page'));
        await waitFor(() => expect(modal.getByTestId('settle-account')).toBeInTheDocument());
        expect(h.rpcAction).toHaveBeenCalledWith('finance:list_accounts', {});
        expect(h.rpcAction).toHaveBeenCalledWith('finance:preview_settlement', { operationId: '11111111-1111-4111-8111-111111111111', accountId: 7 });
        const figures = modal.getByTestId('settle-figures');
        expect(figures).toHaveTextContent('+3,420,000');
        expect(figures).toHaveTextContent('KIT & SUPPLY');
        expect(figures).toHaveTextContent('UNSORTED');
        expect(figures).toHaveTextContent('2,990,000');
        // The sheet leads with what it pays out, then what the org keeps; the split is the op's own.
        const focal = modal.getByTestId('settle-focal');
        expect(modal.getByTestId('settle-to-pay')).toHaveTextContent('1,993,332');
        expect(focal).toHaveTextContent('2 payouts · Even split');
        expect(modal.getByTestId('settle-keeps')).toHaveTextContent('996,668');
        expect(modal.getByTestId('settle-writes')).toHaveTextContent('5 entries in one batch');
        // Each cost category is its own entry, at its exact amount (v15 listed them; never only a compact figure).
        const writes = within(modal.getByTestId('settle-writes'));
        expect(writes.getByText(/· KIT & SUPPLY$/).closest('li')!).toHaveTextContent('300,000');
        expect(writes.getByText(/· UNSORTED$/).closest('li')!).toHaveTextContent('130,000');
        expect(modal.getByTestId('settle-account')).toHaveTextContent('Ops fund holds 1,000,000 now and 3,990,000 once settled.');
        const payees = modal.getByTestId('settle-payouts');
        const vex = within(payees).getByText('Vex').closest('li')!;
        expect(vex).toHaveTextContent('Guest');
        expect(vex).toHaveTextContent('By hand');
        // The state column carries the exceptions only: a member's payout says nothing there.
        expect(within(payees).getByText('Ander Kraus').closest('li')!).not.toHaveTextContent('Will write');
        expect(payees).toHaveTextContent('Marked paid before');
        expect(modal.getByTestId('settle-told')).toHaveTextContent('1 member is told their share');
        // Only active accounts are offered.
        expect(modal.queryByRole('radio', { name: /Old/ })).toBeNull();
        expect(modal.getByRole('radio', { name: /Ops fund/ })).toBeChecked();
    });

    it('names a payee who never sat "No seat" only on the server\'s vouched word', async () => {
        h.rpcAction.mockImplementation(async (action: string) => {
            if (action === 'finance:list_accounts') return accounts;
            if (action === 'finance:preview_settlement') {
                return preview({
                    payouts: [
                        { userId: 1, name: 'Ander Kraus', amount: 996_666, sharePercent: 33.3, payee: 'member', declinedRsvp: false, noSeat: false, tickedBefore: false },
                        { userId: 2, name: 'Mireille Okonkwo', amount: 996_666, sharePercent: 33.3, payee: 'member', declinedRsvp: false, noSeat: true, tickedBefore: false },
                        // No word from the server (its seat log could not vouch): nothing is said.
                        { userId: 4, name: 'Tamsin Holt', amount: 996_666, sharePercent: 33.3, payee: 'member', declinedRsvp: false, tickedBefore: false },
                    ],
                });
            }
            return null;
        });
        render(<LedgerPayout operation={unsettled({ isJoint: false, alliedOrgs: [] })} />);
        fireEvent.click(screen.getByTestId('settle-open'));
        const modal = within(await screen.findByTestId('settle-page'));
        const list = await modal.findByTestId('settle-payouts');
        const line = (name: string) => within(list).getByText(name).closest('li')!;
        expect(line('Mireille Okonkwo')).toHaveTextContent(/No seat/);
        expect(line('Mireille Okonkwo')).toHaveTextContent('996,666');
        expect(line('Ander Kraus')).not.toHaveTextContent(/No seat/);
        expect(line('Tamsin Holt')).not.toHaveTextContent(/No seat/);
    });

    it('Settle writes \'s settle at the previewed plan, then says so', async () => {
        wire();
        render(<LedgerPayout operation={unsettled({ isJoint: false, alliedOrgs: [] })} />);
        fireEvent.click(screen.getByTestId('settle-open'));
        const modal = within(await screen.findByTestId('settle-page'));
        await waitFor(() => expect(modal.getByTestId('settle-account')).toBeInTheDocument());
        await act(async () => { fireEvent.click(modal.getByRole('button', { name: 'Settle · write 5 entries' })); });
        expect(h.rpcAction).toHaveBeenCalledWith('finance:settle_operation', { operationId: '11111111-1111-4111-8111-111111111111', accountId: 7, planVersion: 's1.abc' });
        // Lane 7: settled, the page goes back to the operation's debrief, whose settled line is the answer: no toast.
        expect(h.viewOp).toHaveBeenCalledWith(expect.objectContaining({ id: '11111111-1111-4111-8111-111111111111' }), 'debrief');
        expect(h.addToast).not.toHaveBeenCalled();
        expect(screen.queryByTestId('settle-page')).toBeNull();
        expect(screen.getByTestId('ledger-payout')).toBeInTheDocument();
    });

    it('a plan that moved is refused in words and read again', async () => {
        const stale = Object.assign(new Error('The numbers changed since you opened this. Review them again. (ref: 9)'), { code: 'STALE_PREVIEW' });
        wire({ settle: async () => { throw stale; } });
        render(<LedgerPayout operation={unsettled({ isJoint: false, alliedOrgs: [] })} />);
        fireEvent.click(screen.getByTestId('settle-open'));
        const modal = within(await screen.findByTestId('settle-page'));
        await waitFor(() => expect(modal.getByTestId('settle-account')).toBeInTheDocument());
        const reads = h.rpcAction.mock.calls.filter(([a]) => a === 'finance:preview_settlement').length;
        await act(async () => { fireEvent.click(modal.getByRole('button', { name: 'Settle · write 5 entries' })); });
        expect(modal.getByRole('alert')).toHaveTextContent('The numbers changed since you opened this. Review them again.');
        await waitFor(() => expect(h.rpcAction.mock.calls.filter(([a]) => a === 'finance:preview_settlement').length).toBe(reads + 1));
    });

    it('a blocked plan says why and offers no Settle', async () => {
        wire({ blockers: ['cost_log_exceeds_total'] });
        render(<LedgerPayout operation={unsettled({ isJoint: false, alliedOrgs: [] })} />);
        fireEvent.click(screen.getByTestId('settle-open'));
        const modal = within(await screen.findByTestId('settle-page'));
        await waitFor(() => expect(modal.getByTestId('settle-blocked')).toHaveTextContent(SETTLEMENT_BLOCKER_WORDS.cost_log_exceeds_total));
        expect(modal.queryByRole('button', { name: /^Settle/ })).toBeNull();
        // The refusal is the risk box and the focal point; the figures it cannot write are drawn quiet, with no state.
        expect(modal.getByTestId('settle-blocked')).toHaveAttribute('role', 'alert');
        expect(modal.getByTestId('settle-to-pay').querySelector('[aria-hidden="true"]')!.className).not.toContain('text-accent');
        expect(modal.getByTestId('settle-payouts')).not.toHaveTextContent('By hand');
    });
});

// -----------------------------------------------------------------------------------------------
// Review
// -----------------------------------------------------------------------------------------------
describe('the payout table on the kit page footer (2026-10-06, where "+ N more participants" was)', () => {
    const crew = (n: number) => Array.from({ length: n }, (_, i) => participant(100 + i, `Pilot ${String(i).padStart(2, '0')}`, 'org-host'));
    const rows = () => within(screen.getByTestId('payout-table')).getAllByTestId(/^op-payout-row-/);

    it('25 rows a page; the footer says the whole and Next shows the rest; no fold control', () => {
        render(<LedgerPayout operation={unsettled({ isJoint: false, alliedOrgs: [], participants: crew(30) })} />);
        expect(rows()).toHaveLength(25);
        const pager = screen.getByRole('navigation', { name: 'Payout pages' });
        expect(pager).toHaveTextContent('Page 1 of 2');
        expect(pager).toHaveTextContent('30 participants');
        expect(screen.queryByTestId('payout-more')).toBeNull();
        fireEvent.click(within(pager).getByRole('button', { name: /Next/ }));
        expect(rows()).toHaveLength(5);
    });

    it('a short table is one page and says its size; typing custom shares: every row, no pages (each share is needed to make 100%)', () => {
        render(<LedgerPayout operation={unsettled({ participants: crew(6) })} />);
        expect(rows()).toHaveLength(6);
        expect(screen.getByRole('navigation', { name: 'Payout pages' })).toHaveTextContent('6 participants');
        expect(screen.queryByRole('button', { name: /Next/ })).toBeNull();
        cleanup();
        render(<LedgerPayout operation={unsettled({ status: OperationStatus.Active, payoutMode: 'custom', participants: crew(30) })} />);
        expect(screen.getAllByRole('textbox')).toHaveLength(30);
        expect(screen.queryByRole('navigation', { name: 'Payout pages' })).toBeNull();
    });

    it('the late and the never-seated are on page 1 by the fold\'s rule, however long the roster', () => {
        const seatLog = {
            locksAt: '2099-01-01T00:00:00Z', locked: false, logged: true, vouched: true,
            facts: { ranMinutes: 118, tookASeat: 29, neverSeated: 1, late: 1, phasesDone: 1, phasesTotal: 1, paragraph: 'x' },
            whoFlew: [{ userId: 128, seat: 'Seat', element: 'Wing', minutes: 40, late: true }],
            neverSeated: [{ userId: 129, rosterMinutes: 30 }],
        };
        render(<LedgerPayout operation={unsettled({ isJoint: false, alliedOrgs: [], participants: crew(30), debrief: seatLog as never })} />);
        const ids = rows().map((r) => r.getAttribute('data-testid'));
        expect(ids).toHaveLength(25);
        // In the table's own order: the roster as it joined, then the late joiner, then who never sat (the page's foot).
        expect(ids.slice(-2)).toEqual(['op-payout-row-128', 'op-payout-row-129']);
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Payout pages' })).getByRole('button', { name: /Next/ }));
        expect(rows().map((r) => r.getAttribute('data-testid'))).not.toContain('op-payout-row-128');
        expect(rows()).toHaveLength(5);
    });

    it('nothing to split yet: the drawn fold, six rows and "+ N more participants", which opens the pages', () => {
        render(<LedgerPayout operation={unsettled({ isJoint: false, alliedOrgs: [], participants: crew(30), totalUec: 0, totalCosts: 0 })} />);
        expect(rows()).toHaveLength(6);
        expect(screen.queryByRole('navigation', { name: 'Payout pages' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: '+ 24 more participants' }));
        expect(rows()).toHaveLength(25);
        expect(screen.getByRole('navigation', { name: 'Payout pages' })).toHaveTextContent('30 participants');
    });
});

describe('review: custom shares another officer saved reach an untouched editor; typing is never clobbered', () => {
    const custom = (a: number, b: number) => unsettled({
        status: OperationStatus.Active, payoutMode: 'custom',
        participants: [participant(1, 'Ander Kraus', 'org-host', { payoutSharePercent: a }), participant(2, 'Mireille Okonkwo', 'org-host', { payoutSharePercent: b })],
    });
    const box = (name: string) => screen.getByLabelText(`Share for ${name}, percent`);

    it('a save elsewhere re-seeds the inputs (they never show, or save back, shares that are gone)', async () => {
        const { rerender } = render(<LedgerPayout operation={custom(50, 50)} />);
        expect(box('Ander Kraus')).toHaveValue('50.00');
        rerender(<LedgerPayout operation={custom(70, 30)} />);
        expect(box('Ander Kraus')).toHaveValue('70.00');
        expect(box('Mireille Okonkwo')).toHaveValue('30.00');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save shares' })); });
        expect(h.ops.setOperationPayoutSplits).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', [{ userId: 1, percent: 70 }, { userId: 2, percent: 30 }]);
    });

    it('while this officer is typing, a refetch leaves the typing alone', () => {
        const { rerender } = render(<LedgerPayout operation={custom(50, 50)} />);
        fireEvent.change(box('Ander Kraus'), { target: { value: '65' } });
        rerender(<LedgerPayout operation={custom(70, 30)} />);
        expect(box('Ander Kraus')).toHaveValue('65');
        expect(box('Mireille Okonkwo')).toHaveValue('50.00');
    });
});

describe('review: Settle refused because the op moved under the modal: said in words, read again, never offered twice', () => {
    const FUND = { id: 7, name: 'Ops fund', isActive: true };
    const RESERVE = { id: 9, name: 'Reserve', isActive: true };
    const preview = (blockers: SettlementPreview['blockers'] = []): SettlementPreview => ({
        operationId: '11111111-1111-4111-8111-111111111111', readyAt: READY_AT, settledAt: blockers.includes('settled') ? SETTLED_AT : null,
        earned: 3_420_000, costTotal: 430_000, pool: 2_990_000, costs: [],
        payouts: [{ userId: 1, name: 'Ander Kraus', amount: 2_990_000, sharePercent: 100, payee: 'member', declinedRsvp: false, tickedBefore: false }],
        unpaid: [], payoutTotal: 2_990_000, orgKeeps: 0, entryCount: 3, account: null, blockers, planVersion: 's1.abc',
    });
    const coded = (code: string, message: string) => Object.assign(new Error(`${message} (ref: 4)`), { code });

    it('another treasurer settled it first: "Already settled", and no Settle left to press', async () => {
        // Settled by someone else between this preview and the press: from then on the preview says so.
        let settledElsewhere = false;
        h.rpcAction.mockImplementation(async (action: string) => {
            if (action === 'finance:list_accounts') return [FUND];
            if (action === 'finance:preview_settlement') return preview(settledElsewhere ? ['settled'] : []);
            if (action === 'finance:settle_operation') { settledElsewhere = true; throw coded('ALREADY_SETTLED', 'This operation is already settled.'); }
            return null;
        });
        render(<LedgerPayout operation={unsettled({ isJoint: false, alliedOrgs: [] })} />);
        fireEvent.click(screen.getByTestId('settle-open'));
        const modal = within(await screen.findByTestId('settle-page'));
        await waitFor(() => expect(modal.getByRole('button', { name: 'Settle · write 3 entries' })).toBeEnabled());
        await act(async () => { fireEvent.click(modal.getByRole('button', { name: 'Settle · write 3 entries' })); });
        // The refusal in its words (the banner the re-read brings is an alert too).
        await waitFor(() => expect(modal.getAllByRole('alert').map((n) => n.textContent ?? '').join(' | ')).toContain('This operation is already settled.'));
        await waitFor(() => expect(modal.getByTestId('settle-blocked')).toHaveTextContent('Already settled'));
        expect(modal.queryByRole('button', { name: /^Settle/ })).toBeNull();
    });

    it('the account was archived since: the accounts are read again and the choice starts over', async () => {
        let lists = 0;
        h.rpcAction.mockImplementation(async (action: string) => {
            if (action === 'finance:list_accounts') return lists++ === 0 ? [FUND] : [{ ...FUND, isActive: false }, RESERVE];
            if (action === 'finance:preview_settlement') return preview();
            if (action === 'finance:settle_operation') throw coded('ACCOUNT_INACTIVE', 'That account is archived. Choose an active account.');
            return null;
        });
        render(<LedgerPayout operation={unsettled({ isJoint: false, alliedOrgs: [] })} />);
        fireEvent.click(screen.getByTestId('settle-open'));
        const modal = within(await screen.findByTestId('settle-page'));
        await waitFor(() => expect(modal.getByRole('button', { name: 'Settle · write 3 entries' })).toBeEnabled());
        await act(async () => { fireEvent.click(modal.getByRole('button', { name: 'Settle · write 3 entries' })); });
        expect(modal.getByRole('alert')).toHaveTextContent('That account is archived. Choose an active account.');
        await waitFor(() => expect(modal.getByRole('radio', { name: new RegExp(RESERVE.name) })).toBeInTheDocument());
        expect(modal.queryByRole('radio', { name: new RegExp(FUND.name) })).toBeNull();
        expect(lists).toBe(2);
    });

    it('a read that lands the op settled takes the Settle page away: back to the debrief, which says so', async () => {
        h.rpcAction.mockImplementation(async (action: string) => {
            if (action === 'finance:list_accounts') return [FUND];
            if (action === 'finance:preview_settlement') return preview();
            return null;
        });
        const { rerender } = render(<LedgerPayout operation={unsettled({ isJoint: false, alliedOrgs: [] })} />);
        fireEvent.click(screen.getByTestId('settle-open'));
        await screen.findByTestId('settle-page');
        rerender(<LedgerPayout operation={op({ isJoint: false, alliedOrgs: [] })} />);
        expect(screen.queryByTestId('settle-page')).toBeNull();
        expect(screen.getByTestId('op-settled')).toBeInTheDocument();
    });
});

describe('review: Record take / Record cost go with the right that opened them', () => {
    it('an open Record take closes when a read lands the money closed (here: the op settled)', () => {
        const live = unsettled({ status: OperationStatus.Active, settleReadyAt: null, activeEndTime: undefined });
        const { rerender } = render(<LedgerPayout operation={live} />);
        fireEvent.click(screen.getByRole('button', { name: 'Record take' }));
        expect(screen.getByRole('dialog', { name: /Record take/ })).toBeInTheDocument();
        rerender(<LedgerPayout operation={{ ...live, status: OperationStatus.Concluded, settleReadyAt: READY_AT, settledAt: SETTLED_AT }} />);
        expect(screen.queryByRole('dialog', { name: /Record take/ })).toBeNull();
    });
});

describe('The ledger on Admin & Logistics before go-live', () => {
    it('has no Time column until the operation has run (nobody has seat time yet)', () => {
        render(<LedgerPayout operation={unsettled({ status: OperationStatus.Scheduled, settleReadyAt: null })} />);
        expect(within(screen.getByTestId('payout-table')).queryByRole('columnheader', { name: 'Time' })).toBeNull();
        expect(within(screen.getByTestId('payout-table')).queryByText('—')).toBeNull();
        cleanup();
        render(<LedgerPayout operation={op()} />);
        expect(within(screen.getByTestId('payout-table')).getByRole('columnheader', { name: 'Time' })).toBeInTheDocument();
    });
});

describe('A settled op\'s rows come from the basis it was settled on, never the org\'s settings now', () => {
    // The org's settings TODAY (were anything on the op screen to read them): a 15% allowance and other weights. A settled
    // op's rows never move with them.
    beforeEach(() => {
        h.ops = { ...h.ops, operationsConfig: { debriefLockDays: 14, hullAllowancePercent: 15, seatRoles: [{ label: 'Pilot', tenths: 30 }] } as unknown as ReturnType<typeof vi.fn> };
    });
    const row = (userId: number) => within(screen.getByTestId(`op-payout-row-${userId}`));

    it('By role weight with the allowance: each row\'s role, weight, hull and amount as the stored basis paid them', () => {
        render(<LedgerPayout operation={op({
            payoutMode: 'role',
            splitBasis: {
                state: 'stored',
                basis: {
                    v: 1, mode: 'role', percent: 10, per_hull: 299_000,
                    weights: [{ user_id: 1, tenths: 15, role: 'Pilot' }, { user_id: 2, tenths: 10, role: null }, { user_id: 3, tenths: 10, role: null }],
                    hulls: [{ user_id: 1, count: 1 }],
                },
            },
        })} />);
        expect(screen.getByRole('columnheader', { name: 'Payout' })).toBeInTheDocument();
        expect(screen.getByTestId('payout-allowance')).toHaveTextContent('Ship owners take 10% for each hull off the top before the split.');
        expect(row(1).getByTestId('payout-role')).toHaveTextContent('Pilot · ×1.5');
        expect(row(2).getByTestId('payout-role')).toHaveTextContent('No role · ×1');
        // 2,990,000: 299,000 for Ander's hull, 2,691,000 split 15 : 10 : 10.
        expect(row(1).getByTestId('payout-hull')).toHaveTextContent('+10% 299,000');
        expect(row(1).getByTestId('payout-amount')).toHaveTextContent('1,452,285');
        expect(row(2).getByTestId('payout-amount')).toHaveTextContent('768,857');
        expect(row(2).getByTestId('payout-hull')).toHaveTextContent(/^–None$/);
    });

    it('What was paid, no allowance, no HULL column', () => {
        render(<LedgerPayout operation={op({ splitBasis: { state: 'none_before_041' } })} />);
        expect(screen.queryByTestId('payout-allowance')).toBeNull();
        expect(screen.queryByRole('columnheader', { name: 'Hull' })).toBeNull();
        expect(screen.queryAllByTestId('payout-role')).toHaveLength(0);
        // The even split of 2,990,000 in three, as settled.
        expect(screen.getAllByTestId('payout-amount').map((c) => c.textContent)).toEqual(['996,666', '996,666', '996,666']);
    });
});
