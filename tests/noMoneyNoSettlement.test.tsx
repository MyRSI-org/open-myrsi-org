import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { OperationStatus, type HydratedOperation } from '../types';
import { operationHasMoney, HAS_MONEY_SQL } from '../lib/settlementPlan';
import { abilitiesOf, DEBRIEF_COPY, type DebriefViewer } from '../components/views/operations/debrief/debriefModel';
import { toReadyToSettlePage } from '../contexts/FinancesContext';
import { needsAPersonTiles } from '../components/views/finances/treasury/needsAPersonTiles';
import { buildDeskModel } from '../components/views/finances/desk/deskModel';

// =============================================================================
// ONE rule (lib/settlementPlan.ts operationHasMoney: it tracks aUEC and a take or costs are recorded), run in SQL by
// the server's ready list (tests/financeReadyToSettle.test.ts) and read here by the client: an op with no money is
// not listed, not counted, not offered Settle, and its debrief says there is nothing to pay; an op with money
// settles exactly as before (every settlement test is untouched).
// =============================================================================

const MIN = 60_000;
const DAY = 1440 * MIN;
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const CLOSED = NOW - 12 * MIN;

const h = vi.hoisted(() => ({
    viewer: { id: 1, name: 'Rhea Voss', organizationId: 'org-host' },
    perms: new Set<string>(),
}));
const fmt = vi.hoisted(() => Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => String(s ?? '').slice(0, 10), time: () => '', prefs: {} }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: { finances: { enabled: true } } }, rpcAction: vi.fn(async () => null), refreshOperations: vi.fn(async () => undefined) }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => new Proxy({}, { get: () => vi.fn(async () => undefined) }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
// The debrief's Settle opens the operation's Settle page (useNavigation().openSettle).
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openSettle: vi.fn(), viewMemberProfile: vi.fn() }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ aiConfig: { enabled: false } }) }));
const roster = [{ id: 1, name: 'Rhea Voss', organizationId: 'org-host' }, { id: 2, name: 'Kael Drexler', organizationId: 'org-host' }];
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: roster, memberById: new Map(roster.map((u) => [u.id, u])) }) }));

const { default: DebriefPhase } = await import('../components/views/operations/debrief/DebriefPhase');

const part = (id: number) => ({ userId: id, user: { id, name: roster.find((r) => r.id === id)!.name, organizationId: 'org-host' }, timeJoined: iso(CLOSED - 120 * MIN), isReady: true, attendanceStatus: 'Attended' });
function op(over: Partial<HydratedOperation> = {}): HydratedOperation {
    return {
        id: 'op-1', name: 'OP QUIET HOUR', ownerId: 1, organizationId: 'org-host', status: OperationStatus.Concluded,
        tracksUec: true, totalUec: 1000, totalCosts: 200, payoutMode: 'equal', settleReadyAt: iso(CLOSED), settledAt: null,
        activeStartTime: iso(CLOSED - 118 * MIN), activeEndTime: iso(CLOSED), debriefLocksAt: iso(CLOSED + 14 * DAY),
        viewer: { staff: false, deputy: false, onRoster: true },
        participants: [part(1), part(2)], log: [], aarEntries: [],
        debrief: { locksAt: iso(CLOSED + 14 * DAY), locked: false, logged: true, vouched: true, facts: { ranMinutes: 118, tookASeat: 2, neverSeated: 0, late: 0, phasesDone: 1, phasesTotal: 1, paragraph: 'Ran.' }, whoFlew: [], neverSeated: [] },
        isJoint: false, commsPlan: [], isSpecial: false, clearanceLevel: 0, isTraining: false, limitingMarkers: [],
        ...over,
    } as HydratedOperation;
}
const NO_TRACKING = { tracksUec: false, totalUec: null, totalCosts: 0 } as unknown as Partial<HydratedOperation>;
const NOTHING_RECORDED = { tracksUec: true, totalUec: null, totalCosts: 0 } as unknown as Partial<HydratedOperation>;

const treasurer: DebriefViewer = { id: 7, organizationId: 'org-host', financeManage: true, financesOn: true };
const lockOpen = { locksAt: iso(NOW + DAY), locked: false };

describe('the rule: an operation needs settling only when it has money on it', () => {
    it.each([
        [{ tracksUec: true, totalUec: 1, totalCosts: 0 }, true],
        [{ tracksUec: true, totalUec: null, totalCosts: 5 }, true],
        [{ tracksUec: true, totalUec: 0, totalCosts: 0 }, false],
        [{ tracksUec: true, totalUec: null, totalCosts: null }, false],
        [{ tracksUec: false, totalUec: null, totalCosts: 0 }, false],
        [{ tracksUec: false, totalUec: 9_000, totalCosts: 0 }, false],
        [{ tracksUec: null, totalUec: 9_000, totalCosts: 0 }, false],
    ])('%o has money: %s', (o, want) => {
        expect(operationHasMoney(o)).toBe(want);
    });
    it('the SQL form is the same rule (the ready list runs it; financeReadyToSettle proves it on the fake)', () => {
        expect(HAS_MONEY_SQL).toEqual({ tracksUec: true, moneyOr: 'total_uec.gt.0,total_costs.gt.0' });
    });
});

describe('the debrief: nothing offered, nothing waiting, and said plainly', () => {
    const lockShut = { locksAt: iso(NOW - DAY), locked: true };
    it.each([['tracked no aUEC', NO_TRACKING, lockOpen], ['recorded nothing, debrief locked', NOTHING_RECORDED, lockShut]])('%s: no Settle for the treasurer, nothing to pay for everyone', (_l, money, lock) => {
        const a = abilitiesOf(op(money), treasurer, lock, false);
        expect([a.settle, a.closedBeforeV16, a.hasMoney, a.nothingToPay, a.nothingYet]).toEqual([false, false, false, true, false]);
        // Closed before v16 with no money: still nothing to pay, never "isn't settled".
        const old = abilitiesOf(op({ ...money, settleReadyAt: null }), treasurer, lock, false);
        expect([old.settle, old.closedBeforeV16, old.nothingToPay]).toEqual([false, false, true]);
    });
    it('tracked, nothing recorded, the debrief still open: never the final word (a take can still land), "yet" instead', () => {
        const a = abilitiesOf(op(NOTHING_RECORDED), treasurer, lockOpen, false);
        expect([a.settle, a.hasMoney, a.nothingToPay, a.nothingYet]).toEqual([false, false, false, true]);
    });
    it('an op with money: Settle for the treasurer exactly as before, and no "nothing to pay"', () => {
        const a = abilitiesOf(op(), treasurer, lockOpen, false);
        expect([a.settle, a.closedBeforeV16, a.hasMoney, a.nothingToPay]).toEqual([true, false, true, false]);
        expect(abilitiesOf(op({ settleReadyAt: null }), treasurer, lockOpen, false).closedBeforeV16).toBe(true);
        expect(abilitiesOf(op({ settledAt: iso(NOW) }), treasurer, lockOpen, false).nothingToPay).toBe(false);
        expect(abilitiesOf(op({ status: OperationStatus.Active, ...NOTHING_RECORDED }), treasurer, lockOpen, false).nothingToPay).toBe(false);
    });
});

describe('the debrief, drawn', () => {
    beforeEach(() => { h.perms = new Set(['operations:view', 'finance:manage']); h.viewer = { id: 7, name: 'Ander Kraus', organizationId: 'org-host' }; });
    afterEach(cleanup);
    const openLedger = async () => { await act(async () => { fireEvent.click(screen.getByTestId('open-ledger')); }); };

    it('a treasurer on an op that recorded nothing, debrief open: "yet" on the debrief, a quiet ledger step, no final word', async () => {
        render(<DebriefPhase operation={op(NOTHING_RECORDED)} />);
        expect(screen.getByTestId('debrief-nothing-to-pay')).toHaveTextContent(DEBRIEF_COPY.nothingYetMark);
        expect(screen.getByTestId('open-ledger').className).not.toContain('from-brand-2');
        await openLedger();
        expect(screen.queryByTestId('settle-open')).toBeNull();
        expect(screen.queryByTestId('op-nothing-to-pay')).toBeNull();
        expect(screen.getByText('No take or costs recorded yet.')).toBeInTheDocument();
        expect(screen.queryByText(DEBRIEF_COPY.readyToSettle)).toBeNull();
    });
    it('the same op once the debrief locked: "Nothing to pay" on the debrief and once under the ledger', async () => {
        render(<DebriefPhase operation={op({ ...NOTHING_RECORDED, debriefLocksAt: iso(NOW - DAY) })} />);
        expect(screen.getByTestId('debrief-nothing-to-pay')).toHaveTextContent(DEBRIEF_COPY.nothingToPayMark);
        await openLedger();
        expect(screen.queryByTestId('settle-open')).toBeNull();
        expect(screen.getByTestId('op-nothing-to-pay')).toHaveTextContent(DEBRIEF_COPY.nothingToPay);
    });
    it('an op that tracked no aUEC: no ledger step, and the debrief says nothing to pay (commander and treasurer)', () => {
        render(<DebriefPhase operation={op(NO_TRACKING)} />);
        expect(screen.queryByTestId('open-ledger')).toBeNull();
        expect(screen.getByTestId('debrief-nothing-to-pay')).toHaveTextContent(DEBRIEF_COPY.noUecTracked);
        cleanup();
        h.perms = new Set(['operations:view', 'operations:manage']);
        h.viewer = { id: 1, name: 'Rhea Voss', organizationId: 'org-host' };
        render(<DebriefPhase operation={op({ ...NO_TRACKING, viewer: { staff: true, deputy: false, onRoster: true } })} />);
        expect(screen.getByTestId('debrief-nothing-to-pay')).toBeInTheDocument();
    });
    it('an op with earnings and payouts: Settle 2 payouts, and no "nothing to pay"', async () => {
        render(<DebriefPhase operation={op()} />);
        await openLedger();
        expect(screen.getByTestId('settle-open')).toHaveTextContent('Settle 2 payouts');
        expect(screen.queryByTestId('op-nothing-to-pay')).toBeNull();
        expect(screen.queryByTestId('debrief-nothing-to-pay')).toBeNull();
    });
    it('a commander who is not the treasury, on an op with money: "Ready to settle" as before', async () => {
        h.perms = new Set(['operations:view', 'operations:manage']);
        render(<DebriefPhase operation={op({ viewer: { staff: true, deputy: false, onRoster: true } })} />);
        await openLedger();
        expect(screen.getByText(DEBRIEF_COPY.readyToSettle)).toBeInTheDocument();
        expect(screen.queryByTestId('op-nothing-to-pay')).toBeNull();
    });
});

describe('the desk and the treasury never list or count one', () => {
    const wire = (ops: Array<Record<string, unknown>>, total = ops.length) => ({ ops, total });
    const none = { id: 'op-none', name: 'OP QUIET HOUR', settleReadyAt: iso(CLOSED - DAY), tracksUec: false, totalUec: null, totalCosts: 0 };
    const money = { id: 'op-money', name: 'OP THRESHER', settleReadyAt: iso(CLOSED), tracksUec: true, totalUec: 1_840_000, totalCosts: 210_000 };

    it('the rows and the count are the server\'s, never re-decided by the client (the list and its badge always agree)', () => {
        expect(toReadyToSettlePage(wire([money], 40))).toEqual({ ops: [money], total: 40 });
        expect(toReadyToSettlePage(wire([none, money]))).toEqual({ ops: [none, money], total: 2 });
    });

    it("the org's stuck op alone: the server lists nothing, so no Operation to settle tile, a desk band of zero", () => {
        const ready = toReadyToSettlePage(wire([]));
        const { tiles } = needsAPersonTiles(null, { entries: [], total: 0 }, ready, { approve: true, manage: true }, NOW);
        expect(tiles.find((t) => t.key === 'settle')).toBeUndefined();
        const desk = buildDeskModel({ entries: [] } as never, null, { entries: [], total: 0 }, ready, { approve: true, manage: true });
        expect(desk.counts.settle).toBe(0);
    });

    it('with an op that has money: it is listed and counted exactly as before', () => {
        const ready = toReadyToSettlePage(wire([money]));
        const { tiles } = needsAPersonTiles(null, { entries: [], total: 0 }, ready, { approve: true, manage: true }, NOW);
        expect(tiles.find((t) => t.key === 'settle')).toMatchObject({ count: 1, opId: 'op-money' });
        const desk = buildDeskModel({ entries: [] } as never, null, { entries: [], total: 0 }, ready, { approve: true, manage: true });
        expect(desk.counts.settle).toBe(1);
    });
});
