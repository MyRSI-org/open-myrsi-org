import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { OperationStatus, type HydratedOperation } from '../types';
import { DEBRIEF_COPY, handMarkOf, payoutsOf, whoFlewRows } from '../components/views/operations/debrief/debriefModel';
import { OPERATION_DETAIL_REFRESH_EVENT } from '../components/views/operations/debrief/debriefClient';

// =============================================================================
// Operations rework, the debrief: members who said "I'm in" and never took a seat
// =============================================================================
// They come FIRST in Who flew, with a one-tap mark for the staff (Attended · Late · No show; Excused in the
// full menu) until the debrief locks. Unmarked they count as having taken part and are payees. Marks are the
// staff's to read and give: hidden from everyone else. The seat log is the only evidence: nobody is called
// seatless when it cannot vouch. Paid is the treasury desk's mirror (payout_paid_at), never a tick on the op.

const MIN = 60_000;
const DAY = 1440 * MIN;
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const CLOSED = NOW - 12 * MIN;

const h = vi.hoisted(() => ({
    viewer: { id: 1, name: 'Rhea Voss', organizationId: 'org-host' } as { id: number; name: string; organizationId: string },
    perms: new Set<string>(['operations:view', 'operations:manage']),
    ops: {} as Record<string, ReturnType<typeof vi.fn>>,
    addToast: vi.fn(),
}));

const fmt = Object.assign((s?: string | null) => `T(${s ?? ''})`, {
    date: (s?: string | null) => `D(${(s ?? '').slice(0, 10)})`,
    time: (s?: string | null) => `t(${s ?? ''})`,
    prefs: {},
});

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: { finances: { enabled: true } } }, rpcAction: vi.fn(async () => null), refreshOperations: vi.fn(async () => undefined) }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => h.ops }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: async () => true }) }));
// The debrief's Settle opens the operation's Settle page (useNavigation().openSettle).
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openSettle: vi.fn(), viewMemberProfile: vi.fn() }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ aiConfig: { enabled: false } }) }));
const roster = [
    { id: 1, name: 'Rhea Voss', organizationId: 'org-host' },
    { id: 2, name: 'Kael Drexler', organizationId: 'org-host' },
    { id: 5, name: 'Dov Keel', organizationId: 'org-host' },
    { id: 6, name: 'Odis Vane', organizationId: 'org-host' },
    { id: 8, name: 'Ilse Marr', organizationId: 'org-host' },
];
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ members: roster, memberById: new Map(roster.map((u) => [u.id, u])) }),
}));

const { default: DebriefPhase } = await import('../components/views/operations/debrief/DebriefPhase');

type Participant = HydratedOperation['participants'][number];
const participant = (id: number, over: Partial<Participant> = {}): Participant => ({
    userId: id,
    user: { id, name: roster.find((u) => u.id === id)?.name ?? '?', organizationId: 'org-host' } as Participant['user'],
    timeJoined: iso(CLOSED - 300 * MIN),
    isReady: true,
    attendanceStatus: 'Attended',
    ...over,
});

const facts = { ranMinutes: 118, tookASeat: 3, neverSeated: 2, late: 1, phasesDone: 2, phasesTotal: 3, paragraph: 'The operation ran for 1h 58m.' };
const debrief = (over: Partial<NonNullable<HydratedOperation['debrief']>> = {}): NonNullable<HydratedOperation['debrief']> => ({
    locksAt: iso(CLOSED + 14 * DAY), locked: false, logged: true, vouched: true, facts,
    whoFlew: [
        { userId: 5, seat: 'Turret', element: 'Escort', minutes: 84, late: true },
        { userId: 1, seat: 'Lead', element: 'Command', minutes: 118, late: false },
        { userId: 2, seat: 'Lead', element: 'Escort', minutes: 118, late: false },
    ],
    neverSeated: [{ userId: 6, rosterMinutes: 38 }, { userId: 8, rosterMinutes: 118 }],
    ...over,
});

function op(over: Partial<HydratedOperation> = {}): HydratedOperation {
    return {
        id: 'op-1', name: 'OP THRESHER', ownerId: 1, organizationId: 'org-host', status: OperationStatus.Concluded,
        tracksUec: true, totalUec: 1000, totalCosts: 0, payoutMode: 'equal', settleReadyAt: iso(CLOSED), settledAt: null,
        activeStartTime: iso(CLOSED - 118 * MIN), activeEndTime: iso(CLOSED), debriefLocksAt: iso(CLOSED + 14 * DAY),
        aarSummary: 'The operation ran for 1h 58m.',
        viewer: { staff: true, deputy: false, onRoster: true },
        participants: [
            participant(1), participant(2), participant(5, { attendanceStatus: 'Late' }),
            // The two who said "I'm in" and never sat: the close leaves them unmarked.
            participant(6, { attendanceStatus: 'Pending' }), participant(8, { attendanceStatus: null as unknown as string }),
        ],
        log: [], aarEntries: [],
        debrief: debrief(),
        isJoint: false, commsPlan: [], isSpecial: false, clearanceLevel: 0, isTraining: false, limitingMarkers: [],
        ...over,
    } as HydratedOperation;
}

const asMember = () => {
    h.viewer = { id: 2, name: 'Kael Drexler', organizationId: 'org-host' };
    h.perms = new Set(['operations:view']);
};
const memberView = { staff: false, deputy: false, onRoster: true };
const items = () => within(screen.getByTestId('debrief-who-flew')).getAllByRole('listitem').map((li) => li.getAttribute('data-testid'));
const marks = (name: string) => screen.queryByRole('radiogroup', { name: `Attendance for ${name}` });

let refreshes: string[] = [];
const onRefresh = (e: Event) => { refreshes.push((e as CustomEvent<{ operationId: string }>).detail.operationId); };

beforeEach(() => {
    h.viewer = { id: 1, name: 'Rhea Voss', organizationId: 'org-host' };
    h.perms = new Set(['operations:view', 'operations:manage']);
    h.ops = {
        updateOperationParticipant: vi.fn(async () => undefined),
        setOperationPayoutMode: vi.fn(async () => undefined),
        setOperationPayoutSplits: vi.fn(async () => undefined),
    };
    h.addToast.mockClear();
    refreshes = [];
    window.addEventListener(OPERATION_DETAIL_REFRESH_EVENT, onRefresh);
});
afterEach(() => { window.removeEventListener(OPERATION_DETAIL_REFRESH_EVENT, onRefresh); });

describe('the order: the seatless first, then the seat log (on time, then late)', () => {
    it('whoFlewRows puts every member who never sat before anyone who flew', () => {
        expect(whoFlewRows(op()).map((r) => [r.userId, r.kind])).toEqual([[6, 'never'], [8, 'never'], [1, 'flew'], [2, 'flew'], [5, 'flew']]);
    });

    it('the list draws that order, for the staff and for a member alike', () => {
        const { unmount } = render(<DebriefPhase operation={op()} />);
        expect(items()).toEqual(['who-flew-6', 'who-flew-8', 'who-flew-1', 'who-flew-2', 'who-flew-5']);
        expect(screen.getByTestId('who-flew-6')).toHaveTextContent(/No seat · 0:38/);
        expect(screen.getByTestId('who-flew-5')).toHaveTextContent(/Joined late · 1:24/);
        unmount();
        asMember();
        render(<DebriefPhase operation={op({ viewer: memberView })} />);
        expect(items()).toEqual(['who-flew-6', 'who-flew-8', 'who-flew-1', 'who-flew-2', 'who-flew-5']);
    });

    it('the rail folds to six with the seatless in view and their one-tap marks; "All 33" opens the whole list, 25 a page', () => {
        const many = Array.from({ length: 30 }, (_, i) => ({ userId: 100 + i, seat: 'Seat', element: 'Wing', minutes: 118, late: false }));
        const big = op({ debrief: debrief({ whoFlew: [...many, { userId: 5, seat: 'Seat', element: 'Wing', minutes: 84, late: true }] }), participants: [...op().participants, ...many.map((m) => participant(m.userId))] });
        render(<DebriefPhase operation={big} />);
        // The glance: the seatless, the first who flew, the late joiner (the drawn fold).
        expect(items()).toEqual(['who-flew-6', 'who-flew-8', 'who-flew-100', 'who-flew-101', 'who-flew-102', 'who-flew-5']);
        expect(marks('Odis Vane')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'All 33 →' }));
        const shown = items();
        expect(shown).toHaveLength(25);
        expect(shown.slice(0, 2)).toEqual(['who-flew-6', 'who-flew-8']);
        // The late joiner is on page 1 by the fold's rule (its last row, in the list's order), never left to page 2.
        expect(shown[24]).toBe('who-flew-5');
        expect(marks('Odis Vane')).toBeInTheDocument();
        const pager = screen.getByRole('navigation', { name: 'Attendance pages' });
        expect(pager).toHaveTextContent('Page 1 of 2');
        expect(pager).toHaveTextContent('33 members');
        fireEvent.click(within(pager).getByRole('button', { name: /Next/ }));
        expect(items()).toHaveLength(8);
        expect(items()).not.toContain('who-flew-6');
        expect(items()).not.toContain('who-flew-5');
    });
});

describe('one-tap marks on the seatless (the staff, until the lock)', () => {
    it('Attended · Late · No show, nothing checked while unmarked; one tap writes the mark and shows it at once', async () => {
        let land: () => void = () => undefined;
        h.ops.updateOperationParticipant.mockImplementation(() => new Promise<void>((r) => { land = r; }));
        render(<DebriefPhase operation={op()} />);
        const group = marks('Odis Vane')!;
        expect(within(group).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Attended', 'Late', 'No show']);
        expect(within(group).queryByRole('radio', { checked: true })).toBeNull();
        fireEvent.click(within(group).getByRole('radio', { name: 'No show' }));
        expect(h.ops.updateOperationParticipant).toHaveBeenCalledWith('op-1', 6, { attendanceStatus: 'No Show' });
        expect(within(group).getByRole('radio', { name: 'No show' })).toHaveAttribute('aria-checked', 'true');
        expect(screen.getByTestId('who-flew-6')).toHaveTextContent(/No seat · 0:38 · No show/);
        await act(async () => { land(); });
        expect(refreshes).toEqual(['op-1']);
    });

    it('a member the staff already marked reads that mark, checked', () => {
        render(<DebriefPhase operation={op({ participants: op().participants.map((p) => (p.userId === 8 ? { ...p, attendanceStatus: 'Late' } : p)) })} />);
        expect(within(marks('Ilse Marr')!).getByRole('radio', { name: 'Late' })).toHaveAttribute('aria-checked', 'true');
        expect(screen.getByTestId('who-flew-8')).toHaveTextContent(/No seat · 1:58 · Late/);
    });

    it('Excused is in the full menu, one step away', async () => {
        render(<DebriefPhase operation={op()} />);
        fireEvent.click(screen.getByRole('button', { name: 'More options for Ilse Marr' }));
        await act(async () => { fireEvent.click(screen.getByRole('menuitemradio', { name: 'Excused' })); });
        expect(h.ops.updateOperationParticipant).toHaveBeenCalledWith('op-1', 8, { attendanceStatus: 'Excused' });
    });

    it('a refused mark is said in the server\'s words and the row goes back to unmarked', async () => {
        h.ops.updateOperationParticipant.mockRejectedValueOnce(Object.assign(new Error('The debrief is locked.'), { status: 409 }));
        render(<DebriefPhase operation={op()} />);
        await act(async () => { fireEvent.click(within(marks('Odis Vane')!).getByRole('radio', { name: 'Attended' })); });
        expect(h.addToast).toHaveBeenCalledWith('Not marked', null, '', expect.objectContaining({ variant: 'error' }));
        expect(within(marks('Odis Vane')!).queryByRole('radio', { checked: true })).toBeNull();
        expect(refreshes).toEqual([]);
    });

    it('a row that flew keeps its quiet mark menu, never the one-tap marks', () => {
        render(<DebriefPhase operation={op()} />);
        expect(marks('Kael Drexler')).toBeNull();
        expect(screen.getByRole('button', { name: 'Attendance for Kael Drexler: Attended' })).toBeInTheDocument();
    });
});

describe('hidden, never greyed: who gets no marks', () => {
    it('a member sees the seatless first but no mark, neither a control nor the word', () => {
        asMember();
        render(<DebriefPhase operation={op({ viewer: memberView, participants: op().participants.map((p) => (p.userId === 6 ? { ...p, attendanceStatus: 'No Show' } : p)) })} />);
        expect(marks('Odis Vane')).toBeNull();
        expect(screen.queryByRole('button', { name: /^More marks for/ })).toBeNull();
        expect(screen.getByTestId('who-flew-6')).toHaveTextContent(/No seat · 0:38$/);
    });

    it('locked, the staff lose the marks (the debrief can\'t be edited)', () => {
        const lockedAt = CLOSED - 60 * MIN;
        render(<DebriefPhase operation={op({ debriefLocksAt: iso(lockedAt), debrief: debrief({ locked: true, locksAt: iso(lockedAt) }) })} />);
        expect(items()[0]).toBe('who-flew-6');
        expect(screen.queryAllByRole('radiogroup', { name: /^Attendance for/ })).toHaveLength(0);
        expect(screen.queryByRole('button', { name: /^More marks for|^Attendance for/ })).toBeNull();
    });

    it('the shell\'s read-only preview draws no mark', () => {
        render(<DebriefPhase operation={op()} readOnly />);
        expect(screen.queryAllByRole('radiogroup', { name: /^Attendance for/ })).toHaveLength(0);
    });
});

describe('the seat log is the only evidence: nobody is called seatless on a guess', () => {
    it.each([
        ['unreadable', debrief({ logged: false, vouched: false, facts: null, whoFlew: [], neverSeated: [] }), DEBRIEF_COPY.factsUnavailable],
        ['closed before v16', debrief({ logged: false, vouched: false, whoFlew: [], neverSeated: [{ userId: 6, rosterMinutes: 38 }] }), DEBRIEF_COPY.seatsNotLogged],
    ])('%s: no seatless row, no mark, and it says why', (_label, d, words) => {
        const o = op({ debrief: d, debriefLocksAt: _label === 'closed before v16' ? null : iso(CLOSED + 14 * DAY) });
        expect(whoFlewRows(o)).toEqual([]);
        render(<DebriefPhase operation={o} />);
        expect(screen.getByTestId('debrief-who-flew')).toHaveTextContent(words);
        expect(screen.queryByTestId('who-flew-6')).toBeNull();
        expect(screen.queryAllByRole('radiogroup', { name: /^Attendance for/ })).toHaveLength(0);
    });

    it('before the detail lands: "Reading the debrief", no rows', async () => {
        render(<DebriefPhase operation={op({ debrief: undefined })} />);
        expect(await within(screen.getByTestId('debrief-who-flew')).findByRole('status', { name: DEBRIEF_COPY.reading })).toBeInTheDocument();
        expect(screen.queryByTestId('who-flew-6')).toBeNull();
    });

    it('a v16 close nobody sat in lists everyone on the roster as seatless, with marks', () => {
        render(<DebriefPhase operation={op({ debrief: debrief({ logged: false, vouched: true, whoFlew: [], facts: { ...facts, tookASeat: 0 } }) })} />);
        expect(screen.getByTestId('debrief-who-flew')).toHaveTextContent(DEBRIEF_COPY.nobodySeated);
        expect(items()).toEqual(['who-flew-6', 'who-flew-8']);
        expect(marks('Odis Vane')).not.toBeNull();
    });

    it('handMarkOf reads only the four hand marks; the close\'s Pending / Registered are unmarked', () => {
        expect(['Attended', 'Late', 'Excused', 'No Show', 'Pending', 'Registered', null, undefined, 'no show'].map(handMarkOf))
            .toEqual(['Attended', 'Late', 'Excused', 'No Show', null, null, null, null, null]);
    });
});

describe('payees by default: the split is \'s, a seat never enters it', () => {
    it('a member who never sat is a payee: the same even share, named "No seat", not dimmed', () => {
        const rows = payoutsOf(op(), NOW).rows;
        const odis = rows.find((r) => r.userId === 6)!;
        expect(odis).toMatchObject({ neverSeated: true, noShow: false, amount: 200, sharePercent: 20 });
        expect(rows.every((r) => r.amount === 200)).toBe(true);
        render(<DebriefPhase operation={op()} />);
        fireEvent.click(screen.getByTestId('open-ledger'));
        const row = screen.getByTestId('op-payout-row-6');
        expect(row).toHaveTextContent(DEBRIEF_COPY.noSeat);
        expect(row).toHaveTextContent('200');
        expect(within(row).getByTestId('payout-amount')).toHaveClass('text-accent');
    });

    it('a payout row grows with its member cell (No seat, Joined late), never the house row\'s fixed height', () => {
        render(<DebriefPhase operation={op()} />);
        fireEvent.click(screen.getByTestId('open-ledger'));
        const unseated = screen.getByTestId('op-payout-row-6');
        const late = screen.getByTestId('op-payout-row-5');
        const plain = screen.getByTestId('op-payout-row-1');
        expect(unseated).toHaveTextContent(DEBRIEF_COPY.noSeat);
        expect(late).toHaveTextContent('Joined late');
        for (const row of [unseated, late, plain]) {
            expect(row).toHaveAttribute('role', 'row');
            expect(row).toHaveClass('h-auto', 'min-h-14', 'py-2');
        }
        expect(unseated).toHaveClass('bg-alert/4');
        expect(late).not.toHaveClass('bg-alert/4');
    });

    it('marked No show, the row is named so to the staff and still paid by the split (custom shares change it)', () => {
        const marked = op({ participants: op().participants.map((p) => (p.userId === 6 ? { ...p, attendanceStatus: 'No Show' } : p)) });
        expect(payoutsOf(marked, NOW).rows.find((r) => r.userId === 6)).toMatchObject({ noShow: true, amount: 200 });
        const { unmount } = render(<DebriefPhase operation={marked} />);
        fireEvent.click(screen.getByTestId('open-ledger'));
        expect(within(screen.getByTestId('op-payout-row-6')).getByTestId('payout-no-show')).toHaveTextContent(DEBRIEF_COPY.noShow);
        unmount();
        asMember();
        render(<DebriefPhase operation={{ ...marked, viewer: memberView }} />);
        fireEvent.click(screen.getByTestId('open-ledger'));
        expect(screen.queryByTestId('payout-no-show')).toBeNull();
    });

    it('Paid is the treasury desk\'s mirror on a seatless payee too; nothing on the op ticks it', () => {
        const settled = op({
            settledAt: iso(CLOSED + 60 * MIN), settledBy: 1,
            participants: op().participants.map((p) => (p.userId === 6 ? { ...p, payoutPaidAt: iso(CLOSED + 2 * DAY), payoutPaidBy: 1 } : p)),
        });
        render(<DebriefPhase operation={settled} />);
        fireEvent.click(screen.getByTestId('open-ledger'));
        expect(within(screen.getByTestId('op-payout-row-6')).getByTestId('op-payout-state')).toHaveTextContent(`Paid D(${iso(CLOSED + 2 * DAY).slice(0, 10)}) by Rhea Voss`);
        expect(within(screen.getByTestId('op-payout-row-8')).getByTestId('op-payout-state')).toHaveTextContent('Not paid');
        expect(screen.getByTestId('paid-count')).toHaveTextContent('1 of 5 paid');
        expect(screen.queryByRole('checkbox')).toBeNull();
        expect(screen.queryByRole('button', { name: /paid/i })).toBeNull();
    });
});

describe('the keyboard on the one-tap marks (a radio group: an arrow picks)', () => {
    it('arrowing past a mark still in flight lands the last one picked, and that one reads checked', async () => {
        const writes: Array<{ mark: string; done: () => void }> = [];
        h.ops.updateOperationParticipant = vi.fn((_op: string, _id: number, u: { attendanceStatus: string }) =>
            new Promise<void>((resolve) => { writes.push({ mark: u.attendanceStatus, done: resolve }); }));
        render(<DebriefPhase operation={op()} />);
        const group = marks('Odis Vane')!;
        const first = within(group).getByRole('radio', { name: 'Attended' });
        first.focus();
        fireEvent.keyDown(first, { key: 'ArrowRight' }); // Late, in flight
        fireEvent.keyDown(within(group).getByRole('radio', { name: 'Late' }), { key: 'ArrowRight' }); // No show, while Late is in flight
        expect(within(group).getByRole('radio', { name: 'No show' })).toHaveAttribute('aria-checked', 'true');
        await act(async () => { writes[0]!.done(); });
        await act(async () => { writes[1]?.done(); });
        expect(writes.map((w) => w.mark)).toEqual(['Late', 'No Show']);
        expect(within(group).getByRole('radio', { name: 'No show' })).toHaveAttribute('aria-checked', 'true');
        expect(h.addToast).not.toHaveBeenCalled();
    });
});
