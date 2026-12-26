import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, within, fireEvent, act } from '@testing-library/react';
import { OperationStatus, type HydratedOperation } from '../types';
import type { SplitBasis, SplitBasisRead } from '../lib/operations/splitBasis';

// =============================================================================
// The debrief's Ledger & payout draws the four splits
// =============================================================================
//   - the picker offers the four models in the pass's order (Even, By time, By role weight, Custom), each with its note,
//     and picking By role weight sends the word;
//   - under By role weight every row names its role and weight ("Pilot · ×1.5", "No seat · ×1");
//   - while the split takes a hull allowance there is ONE line under the picker and a HULL column: "+10%" and the
//     allowance on an owner's row, a dash on the rest; Custom takes none, whatever the basis says;
//   - a row that needs a basis this read lacks never shows a figure: Unavailable when the basis was not read (or a
//     closed By role weight op came without one), "At close" before the close fixes the seat roles. Never 0.

const h = vi.hoisted(() => ({
    perms: new Set<string>(['operations:manage']),
    ops: {} as Record<string, ReturnType<typeof vi.fn>>,
}));

const fmt = Object.assign((iso?: string | null) => `T(${iso ?? ''})`, { date: (iso?: string | null) => `d(${iso ?? ''})`, time: () => '', prefs: {} });
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, organizationId: 'org-host' }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {} }, rpcAction: vi.fn(), refreshOperations: vi.fn(async () => undefined) }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => h.ops }));
const roster = [{ id: 1, name: 'Kael Drexler' }, { id: 2, name: 'Odis Vane' }, { id: 4, name: 'Rhea Voss' }];
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: roster, memberById: new Map(roster.map((u) => [u.id, u])) }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
// The debrief's Settle opens the operation's Settle page (useNavigation().openSettle).
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openSettle: vi.fn(), viewMemberProfile: vi.fn() }) }));

const LedgerPayout = (await import('../components/views/operations/debrief/LedgerPayout')).default;
const { mergeOperationDetail } = await import('../components/views/operations/mergeOperationDetail');

type Participant = HydratedOperation['participants'][number];
const participant = (userId: number, name: string): Participant => ({
    userId, user: { id: userId, name, organizationId: 'org-host' } as Participant['user'], timeJoined: '2026-11-01T18:00:00Z', isReady: false,
});

/** Kael flew Pilot (×1.5) in his own hull; Odis never took a seat (×1); Rhea flew Gunner (×1.2). */
const BASIS: SplitBasis = {
    v: 1, mode: 'role', percent: 10, per_hull: 0,
    weights: [{ user_id: 1, tenths: 15, role: 'Pilot' }, { user_id: 2, tenths: 10, role: null }, { user_id: 4, tenths: 12, role: 'Gunner' }],
    hulls: [{ user_id: 1, count: 1 }],
};

function op(over: Partial<HydratedOperation> = {}): HydratedOperation {
    return {
        id: '22222222-2222-4222-8222-222222222222',
        name: 'Thresher',
        organizationId: 'org-host',
        status: OperationStatus.Concluded,
        tracksUec: true,
        totalUec: 100_000,
        totalCosts: 0,
        payoutMode: 'role',
        splitBasis: { state: 'live', basis: BASIS },
        activeStartTime: '2026-11-01T18:00:00Z',
        activeEndTime: '2026-11-01T20:00:00Z',
        debriefLocksAt: '2099-01-01T00:00:00Z',
        settleReadyAt: '2026-11-01T20:00:00Z',
        settledAt: null,
        viewer: { staff: true, deputy: false, onRoster: true },
        debrief: {
            locksAt: '2099-01-01T00:00:00Z', locked: false, logged: true, vouched: true,
            facts: { ranMinutes: 120, tookASeat: 2, neverSeated: 1, late: 0, phasesDone: 1, phasesTotal: 1, paragraph: 'p' },
            whoFlew: [{ userId: 1, seat: 'Pilot', element: null, minutes: 120, late: false }, { userId: 4, seat: 'Gunner', element: null, minutes: 120, late: false }],
            neverSeated: [{ userId: 2, rosterMinutes: 120 }],
        },
        participants: [participant(1, 'Kael Drexler'), participant(2, 'Odis Vane'), participant(4, 'Rhea Voss')],
        log: [],
        ...over,
    } as HydratedOperation;
}

const row = (userId: number) => within(screen.getByTestId(`op-payout-row-${userId}`));
const amounts = () => screen.getAllByTestId('payout-amount').map((c) => c.textContent);

beforeEach(() => {
    h.perms = new Set(['operations:manage']);
    h.ops = { setOperationPayoutMode: vi.fn(async () => undefined), setOperationPayoutSplits: vi.fn(async () => undefined) };
});
afterEach(cleanup);

describe('the picker: four models in the pass\'s order, each with its note', () => {
    it('offers Even, By time, By role weight and Custom, and By role weight sends its word', async () => {
        render(<LedgerPayout operation={op({ payoutMode: 'equal', splitBasis: { state: 'live', basis: { ...BASIS, mode: 'equal', weights: [], percent: 0, hulls: [] } } })} />);
        const group = screen.getByRole('radiogroup', { name: 'Split model' });
        expect(within(group).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Even', 'By time', 'By role weight', 'Custom']);
        expect(screen.getByText('Everyone on the roster gets the same share.')).toBeInTheDocument();
        await act(async () => { fireEvent.click(within(group).getByRole('radio', { name: 'By role weight' })); });
        expect(h.ops.setOperationPayoutMode).toHaveBeenCalledWith(op().id, 'role');
    });

    it('a viewer who may not change the split reads its name and note, never the picker', () => {
        render(<LedgerPayout operation={op({ viewer: { staff: false, deputy: false, onRoster: true } })} />);
        expect(screen.queryByRole('radiogroup', { name: 'Split model' })).toBeNull();
        expect(screen.getByTestId('payout-mode')).toHaveTextContent('By role weight');
        expect(screen.getByText('Shares follow the weight your org sets for each seat role.')).toBeInTheDocument();
    });
});

describe('By role weight: each row names its role and weight', () => {
    it('Pilot · ×1.5, No seat · ×1, Gunner · ×1.2, and the amounts follow the weights after the allowance', () => {
        render(<LedgerPayout operation={op()} />);
        expect(row(1).getByTestId('payout-role')).toHaveTextContent('Pilot · ×1.5');
        expect(row(2).getByTestId('payout-role')).toHaveTextContent('No seat · ×1');
        expect(row(4).getByTestId('payout-role')).toHaveTextContent('Gunner · ×1.2');
        // 10,000 off the top for Kael's hull; 90,000 split 15 : 10 : 12.
        expect(row(1).getByTestId('payout-amount')).toHaveTextContent('46,486');
        expect(row(2).getByTestId('payout-amount')).toHaveTextContent('24,324');
        expect(row(4).getByTestId('payout-amount')).toHaveTextContent('29,189');
    });

    it('no other split names a role or a weight', () => {
        render(<LedgerPayout operation={op({ payoutMode: 'equal', splitBasis: { state: 'live', basis: { ...BASIS, mode: 'equal', weights: [] } } })} />);
        expect(screen.queryAllByTestId('payout-role')).toHaveLength(0);
    });
});

describe('the hull allowance: one line under the picker and the HULL column', () => {
    it('"+10%" and the allowance on the owner\'s row, a dash on the rest, and the line in the basis\'s percent', () => {
        render(<LedgerPayout operation={op()} />);
        expect(screen.getByTestId('payout-allowance')).toHaveTextContent('Ship owners take 10% for each hull off the top before the split.');
        expect(screen.getByRole('columnheader', { name: 'Hull' })).toBeInTheDocument();
        expect(row(1).getByTestId('payout-hull')).toHaveTextContent('+10% 10,000');
        expect(row(2).getByTestId('payout-hull')).toHaveTextContent(/^–None$/);
        expect(row(4).getByTestId('payout-hull')).toHaveTextContent(/^–None$/);
    });

    it('Even with the allowance on takes it too', () => {
        render(<LedgerPayout operation={op({ payoutMode: 'equal', splitBasis: { state: 'live', basis: { ...BASIS, mode: 'equal', weights: [] } } })} />);
        // 10,000 for the hull, 90,000 in three.
        expect(row(1).getByTestId('payout-amount')).toHaveTextContent('40,000');
        expect(row(2).getByTestId('payout-amount')).toHaveTextContent('30,000');
        expect(row(1).getByTestId('payout-hull')).toHaveTextContent('+10%');
    });

    it('Custom shows no allowance, whatever the basis carries: no line, no HULL column', () => {
        render(<LedgerPayout operation={op({
            payoutMode: 'custom',
            participants: op().participants.map((p, i) => ({ ...p, payoutSharePercent: [50, 25, 25][i] })),
        })} />);
        expect(screen.queryByTestId('payout-allowance')).toBeNull();
        expect(screen.queryByRole('columnheader', { name: 'Hull' })).toBeNull();
        expect(screen.queryAllByTestId('payout-hull')).toHaveLength(0);
        expect(row(1).getByTestId('payout-amount')).toHaveTextContent('50,000');
    });

    it('with the allowance off there is no line and no HULL column', () => {
        render(<LedgerPayout operation={op({ splitBasis: { state: 'live', basis: { ...BASIS, percent: 0, hulls: [] } } })} />);
        expect(screen.queryByTestId('payout-allowance')).toBeNull();
        expect(screen.queryByRole('columnheader', { name: 'Hull' })).toBeNull();
    });

    it('the widest row (time, share, hull, payout, paid) keeps the member 11rem at its floor, and the role line wraps whole', () => {
        const paid = { ...participant(1, 'Kael Drexler'), payoutPaidAt: '2026-11-02T10:00:00Z', payoutPaidBy: 1 } as Participant;
        render(<LedgerPayout operation={op({ participants: [paid, participant(2, 'Odis Vane'), participant(4, 'Rhea Voss')] })} />);
        expect(screen.getByRole('columnheader', { name: 'Paid' })).toBeInTheDocument();
        const table = screen.getByRole('table');
        const tracks = table.style.getPropertyValue('--rt-cols-md').trim().split(/\s+(?![^(]*\))/);
        expect(tracks).toHaveLength(6);
        // The member track's own minimum, and the floor the row scrolls at reserves it beside the fixed tracks
        // (RowTable's geometry: 0.75rem between cells, 2.25rem of gutter), so a narrow card never squeezes the name.
        const memberMin = Number(/^minmax\(([\d.]+)rem,/.exec(tracks[0])?.[1]);
        expect(memberMin).toBeGreaterThanOrEqual(11);
        const fixedRem = tracks.slice(1).reduce((sum, t) => sum + Number(t.replace('px', '')) / 16, 0);
        const memberAtFloor = parseFloat(table.style.getPropertyValue('--row-floor-md')) - fixedRem - (tracks.length - 1) * 0.75 - 2.25;
        expect(memberAtFloor).toBeGreaterThanOrEqual(11);
        const role = row(4).getByTestId('payout-role');
        expect(role).toHaveTextContent('Gunner · ×1.2');
        expect(role).not.toHaveClass('truncate');
        expect(role).toHaveClass('break-words');
    });
});

describe('settled under a basis this read lacks', () => {
    const settled = (over: Partial<HydratedOperation> = {}) => op({ settledAt: '2026-09-21T10:00:00Z', settledBy: 1, splitBasis: { state: 'unread' }, ...over });
    const states = () => screen.getAllByTestId('op-payout-state').map((s) => s.textContent);

    it('says Unavailable, never "N of M paid" or "Nothing owed": who is owed cannot be told', () => {
        render(<LedgerPayout operation={settled({ payoutMode: 'equal' })} />);
        expect(screen.getByTestId('paid-count')).toHaveTextContent(/^Paid: Unavailable$/);
        expect(states().every((w) => w === 'Unavailable')).toBe(true);
    });

    it('a stamped payment stays Paid: that is the ledger\'s mirror, whatever the basis', () => {
        const first = op().participants[0];
        render(<LedgerPayout operation={settled({ payoutMode: 'equal', participants: [{ ...first, payoutPaidAt: '2026-09-22T00:00:00Z', payoutPaidBy: 1 }, ...op().participants.slice(1)] })} />);
        expect(states()[0]).toMatch(/^Paid/);
        expect(screen.getByTestId('paid-count')).toHaveTextContent(/^Paid: Unavailable$/);
    });

    it('Custom needs no basis, so it still counts; a stored basis too', () => {
        render(<LedgerPayout operation={settled({ payoutMode: 'custom' })} />);
        expect(screen.getByTestId('paid-count')).toHaveTextContent(/ of \d+ paid$/);
    });

    it('an unknown share is said to a screen reader, not an aria-label on a span nothing reads', () => {
        render(<LedgerPayout operation={op({ payoutMode: 'equal', splitBasis: { state: 'unread' } })} />);
        const mark = screen.getAllByTestId('payout-share-unknown')[0];
        expect(mark).not.toHaveAttribute('aria-label');
        expect(within(mark).getByText('Not known')).toHaveClass('sr-only');
    });
});

describe('Unavailable, never 0', () => {
    const unread: SplitBasisRead = { state: 'unread' };

    it('a basis that could not be read: every row of a split that needs it says Unavailable, with no role, share or hull', () => {
        for (const payoutMode of ['role', 'equal', 'weighted'] as const) {
            render(<LedgerPayout operation={op({ payoutMode, splitBasis: unread })} />);
            expect(amounts()).toEqual(['Unavailable', 'Unavailable', 'Unavailable']);
            expect(screen.getByTestId('payout-table').textContent).not.toMatch(/\b0\b|×|%/);
            expect(screen.queryByTestId('payout-allowance')).toBeNull();
            expect(screen.queryByRole('columnheader', { name: 'Hull' })).toBeNull();
            // The treasury's control names no count it cannot vouch for.
            cleanup();
        }
    });

    it('a closed By role weight op that came without a basis is Unavailable too, never ×1 each', () => {
        render(<LedgerPayout operation={op({ splitBasis: undefined })} />);
        expect(amounts()).toEqual(['Unavailable', 'Unavailable', 'Unavailable']);
        expect(screen.queryAllByTestId('payout-role')).toHaveLength(0);
    });

    it('before the close By role weight has no weights yet: each row says At close', () => {
        render(<LedgerPayout operation={op({ status: OperationStatus.Active, splitBasis: undefined, activeEndTime: undefined, settleReadyAt: null, debrief: undefined })} />);
        expect(amounts()).toEqual(['At close', 'At close', 'At close']);
    });

    it('a basis worked out for another split vouches for no row of this one: Unavailable, never ×1 each', () => {
        // Even -> By role weight, and By role weight over an Even basis would weigh everyone ×1.
        render(<LedgerPayout operation={op({ splitBasis: { state: 'live', basis: { ...BASIS, mode: 'equal', weights: [] } } })} />);
        expect(amounts()).toEqual(['Unavailable', 'Unavailable', 'Unavailable']);
        expect(screen.queryAllByTestId('payout-role')).toHaveLength(0);
        expect(screen.queryByTestId('payout-allowance')).toBeNull();
        expect(screen.queryByRole('columnheader', { name: 'Hull' })).toBeNull();
        cleanup();
        // Custom -> Even: a Custom basis takes no allowance, and the Even split now takes one.
        render(<LedgerPayout operation={op({ payoutMode: 'equal', splitBasis: { state: 'live', basis: { v: 1, mode: 'custom', percent: 0, per_hull: 0, weights: [], hulls: [] } } })} />);
        expect(amounts()).toEqual(['Unavailable', 'Unavailable', 'Unavailable']);
    });

    it('a basis kept with no mode is Even, as the mapper reads a null payout_mode: an Even op works from it', () => {
        render(<LedgerPayout operation={op({ payoutMode: 'equal', splitBasis: { state: 'live', basis: { ...BASIS, mode: null, weights: [] } } })} />);
        expect(amounts()).toEqual(['40,000', '30,000', '30,000']);
    });

    it('Custom needs no basis: an unread one leaves its shares as they are', () => {
        render(<LedgerPayout operation={op({
            payoutMode: 'custom', splitBasis: unread,
            participants: op().participants.map((p, i) => ({ ...p, payoutSharePercent: [50, 25, 25][i] })),
        })} />);
        expect(amounts()).toEqual(['50,000', '25,000', '25,000']);
    });
});

describe("through the op screen's merge: the debrief works from the detail read's basis", () => {
    // OperationDetailView hands the debrief mergeOperationDetail(listRow, detail). Only the detail read carries splitBasis;
    // the list row never does. Dropping it in the merge made every closed By role weight row Unavailable and kept the
    // allowance out of the figures.
    const listRow = (over: Partial<HydratedOperation> = {}) => op({ splitBasis: undefined, ...over });

    it('a closed By role weight op: each row its role, weight and amount after the allowance, never Unavailable', () => {
        render(<LedgerPayout operation={mergeOperationDetail(listRow(), op())} />);
        expect(row(1).getByTestId('payout-role')).toHaveTextContent('Pilot · ×1.5');
        expect(row(1).getByTestId('payout-amount')).toHaveTextContent('46,486');
        expect(row(2).getByTestId('payout-amount')).toHaveTextContent('24,324');
        expect(row(4).getByTestId('payout-amount')).toHaveTextContent('29,189');
        expect(screen.getByTestId('payout-allowance')).toHaveTextContent('Ship owners take 10% for each hull off the top before the split.');
    });

    it('Even with the allowance on: the HULL column and the estimate that takes the allowance', () => {
        const even = { payoutMode: 'equal' as const };
        render(<LedgerPayout operation={mergeOperationDetail(listRow(even), op({ ...even, splitBasis: { state: 'live', basis: { ...BASIS, mode: 'equal', weights: [] } } }))} />);
        expect(screen.getByRole('columnheader', { name: 'Hull' })).toBeInTheDocument();
        expect(row(1).getByTestId('payout-hull')).toHaveTextContent('+10% 10,000');
        expect(row(1).getByTestId('payout-amount')).toHaveTextContent('40,000');
        expect(row(2).getByTestId('payout-amount')).toHaveTextContent('30,000');
        expect(row(4).getByTestId('payout-amount')).toHaveTextContent('30,000');
    });

    // A split change re-reads the list and the detail separately; either may land first.
    const evenWithHull = { payoutMode: 'equal' as const, splitBasis: { state: 'live', basis: { ...BASIS, mode: 'equal', weights: [] } } as SplitBasisRead };

    it('Even -> By role weight, the list re-read first: the old read\'s Even figures, never the new model over the old basis', () => {
        render(<LedgerPayout operation={mergeOperationDetail(listRow({ payoutMode: 'role' }), op(evenWithHull))} />);
        expect(amounts()).toEqual(['40,000', '30,000', '30,000']);
        expect(screen.queryAllByTestId('payout-role')).toHaveLength(0);
        expect(screen.getByRole('columnheader', { name: 'Hull' })).toBeInTheDocument();
    });

    it('Even -> By role weight, the detail re-read first: the new model with its own basis', () => {
        render(<LedgerPayout operation={mergeOperationDetail(listRow({ payoutMode: 'equal' }), op())} />);
        expect(row(1).getByTestId('payout-role')).toHaveTextContent('Pilot · ×1.5');
        expect([1, 2, 4].map((id) => row(id).getByTestId('payout-amount').textContent)).toEqual(['46,486', '24,324', '29,189']);
    });
});
