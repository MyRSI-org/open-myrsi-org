import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { OperationStatus, type HydratedOperation } from '../types';
import { landOnAwards } from '../components/views/operations/debrief/debriefClient';
import type { OperationAwards } from '../lib/awards';

// =============================================================================
// The debrief's awards, behaviour
// =============================================================================
// DebriefPhase draws the panel beside the ledger, in place, for a holder of the award permission on the host's concluded
// operation, and for nobody else. What it offers follows the read: an ally's guest is never offered; a withheld operation
// prefills no citation; the running line counts who the press would reach; a failed read says Unavailable, never 0.

const MIN = 60_000;
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const OP_ID = 'op-1';

const h = vi.hoisted(() => ({
    viewer: { id: 1, name: 'Rhea Voss', organizationId: 'org-host' } as { id: number; name: string; organizationId: string },
    perms: new Set<string>(),
    awards: null as unknown,
    fail: false,
    issueFail: null as string | null,
    clientRoleId: 99 as number | null,
    rpc: vi.fn(),
    confirm: vi.fn(async () => true),
}));

const fmt = Object.assign((s?: string | null) => `T(${s ?? ''})`, { date: (s?: string | null) => `D(${(s ?? '').slice(0, 10)})`, time: () => '', prefs: {} });
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {} }, rpcAction: h.rpc, refreshOperations: vi.fn(async () => undefined), refreshMainState: vi.fn(async () => undefined) }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({}) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: h.confirm }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ aiConfig: { enabled: false } }) }));
const roster = [{ id: 1, name: 'Rhea Voss' }, { id: 2, name: 'Kael Drexler' }, { id: 3, name: 'Mira Sovik' }, { id: 4, name: 'Jax Ornell' }, { id: 5, name: 'Odis Vane' }];
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: roster, memberById: new Map(roster.map((u) => [u.id, u])), clientRoleId: h.clientRoleId }) }));
vi.mock('../components/views/operations/debrief/LedgerPayout', () => ({ default: () => <div data-testid="ledger-payout" /> }));

const { default: DebriefPhase } = await import('../components/views/operations/debrief/DebriefPhase');

type Participant = HydratedOperation['participants'][number];
const P = (id: number, name: string, over: Partial<Participant> = {}): Participant => ({
    userId: id, user: { id, name, organizationId: 'org-host' } as Participant['user'], timeJoined: iso(NOW - 300 * MIN), isReady: true, attendanceStatus: 'Attended', ...over,
} as Participant);
const GUEST = { userId: -41, user: { id: -41, name: 'Sparrow · CV' } as Participant['user'], timeJoined: iso(NOW - 300 * MIN), isReady: true, guest: { handle: 'Sparrow', orgCode: 'CV', certifications: null } } as unknown as Participant;

function op(over: Partial<HydratedOperation> = {}): HydratedOperation {
    return {
        id: OP_ID, name: 'THRESHER', ownerId: 1, organizationId: 'org-host', status: OperationStatus.Concluded, tracksUec: true, totalUec: 1000, totalCosts: 0, payoutMode: 'equal',
        settleReadyAt: iso(NOW), settledAt: null, activeStartTime: iso(NOW - 118 * MIN), activeEndTime: iso(NOW - 12 * MIN), debriefLocksAt: iso(NOW + 14 * 1440 * MIN), aarSummary: 'Ran.',
        viewer: { staff: true, deputy: false, onRoster: true },
        participants: [P(1, 'Rhea Voss'), P(2, 'Kael Drexler'), P(3, 'Mira Sovik'), P(4, 'Jax Ornell'), P(5, 'Odis Vane', { attendanceStatus: 'No Show' }), GUEST],
        log: [], aarEntries: [],
        debrief: {
            locksAt: iso(NOW + 14 * 1440 * MIN), locked: false, logged: true, vouched: true,
            facts: { ranMinutes: 118, tookASeat: 5, neverSeated: 0, late: 0, phasesDone: 2, phasesTotal: 3, paragraph: 'Ran.' },
            whoFlew: [
                { userId: 1, seat: 'Pilot', element: 'Escort', minutes: 118, late: false },
                { userId: 2, seat: 'Turret', element: 'Escort', minutes: 118, late: false },
                { userId: 3, seat: 'Medic', element: 'Medical', minutes: 118, late: false },
                { userId: 4, seat: 'Pilot', element: 'Medical', minutes: 118, late: false },
                { userId: -41, seat: 'Turret', element: 'Escort', minutes: 118, late: false },
            ],
            neverSeated: [],
        },
        ...over,
    } as unknown as HydratedOperation;
}

const NOMS = [
    { id: 'n-2', memberId: 2, nominatedBy: 1, why: 'Held the rear screen', createdAt: iso(NOW - 60 * MIN), citationPrefill: 'Held the rear screen' },
    { id: 'n-3', memberId: 3, nominatedBy: 2, why: 'Pulled three out under fire', createdAt: iso(NOW - 50 * MIN), citationPrefill: 'Pulled three out under fire' },
];
const read = (over: Partial<OperationAwards> = {}): OperationAwards => ({
    open: true, locksAt: iso(NOW + 14 * 1440 * MIN), mayCatalogue: true, citationPrefill: 'Operation THRESHER.', nominations: NOMS,
    catalogue: [{ id: 11, name: 'Lifesaver', ribbon: 'ok', reputationValue: 8 }, { id: 12, name: 'First Sortie', ribbon: 'violet', reputationValue: 2 }],
    awards: [], ...over,
});
const ACTIONS = (name: string) => h.rpc.mock.calls.filter((c) => c[0] === name);

beforeEach(() => {
    h.viewer = { id: 1, name: 'Rhea Voss', organizationId: 'org-host' };
    h.perms = new Set(['operations:view', 'admin:award:commendation']);
    h.awards = read();
    h.fail = false;
    h.issueFail = null;
    h.clientRoleId = 99;
    h.confirm.mockClear();
    h.rpc.mockReset();
    h.rpc.mockImplementation(async (action: string, payload: { memberIds?: number[]; nominationIds?: string[] }) => {
        if (action === 'operation:get_awards') {
            if (h.fail) throw new Error('The operation could not be read.');
            return h.awards;
        }
        if (action === 'operation:issue_awards') {
            if (h.issueFail) throw new Error(h.issueFail);
            return { awarded: payload.memberIds?.length ?? 0, already: 0, skipped: 0, commendationId: 77, nominationsClosed: payload.nominationIds?.length ?? 0, nominationsLeftOpen: false };
        }
        return null;
    });
});
afterEach(cleanup);

/** The panel, as REVIEW NOMINATIONS opens it. */
async function openPanel(operation = op()) {
    landOnAwards(operation.id);
    render(<DebriefPhase operation={operation} />);
    return screen.findByTestId('awards-make');
}
const running = () => screen.getByTestId('awards-running').textContent;
const recipients = () => screen.getAllByTestId('award-recipient').map((r) => Number(r.getAttribute('data-member')));
const name = (text: string) => fireEvent.change(screen.getByTestId('award-name'), { target: { value: text } });
const citation = () => screen.getByRole('textbox', { name: /citation/i }) as HTMLTextAreaElement;
const issue = () => fireEvent.click(screen.getByTestId('awards-issue'));
const issued = () => ACTIONS('operation:issue_awards').map((c) => c[1] as Record<string, unknown>);

describe('who sees it: the award holder, on the host, once it has concluded', () => {
    it('without the permission there is no panel, no rail card and no read', async () => {
        h.perms = new Set(['operations:view', 'operations:manage']);
        render(<DebriefPhase operation={op()} />);
        expect(screen.getByTestId('debrief-phase')).toBeInTheDocument();
        fireEvent.click(screen.getByTestId('open-ledger'));
        expect(await screen.findByTestId('ledger-payout')).toBeInTheDocument();
        expect(screen.queryByTestId('awards-panel')).toBeNull();
        expect(screen.queryByTestId('nominated-rail')).toBeNull();
        expect(ACTIONS('operation:get_awards')).toEqual([]);
    });

    it('an operation with no money and no permission has no second screen at all', () => {
        h.perms = new Set(['operations:view']);
        landOnAwards(OP_ID);
        render(<DebriefPhase operation={op({ tracksUec: false })} />);
        expect(screen.getByTestId('debrief-phase').getAttribute('data-view')).toBe('debrief');
        expect(screen.queryByTestId('awards-panel')).toBeNull();
    });

    it("an ally's officer holding the permission in their own org sees none of it", () => {
        h.viewer = { id: 9, name: 'Sparrow', organizationId: 'org-ally' };
        render(<DebriefPhase operation={op()} />);
        expect(screen.queryByTestId('nominated-rail')).toBeNull();
        expect(ACTIONS('operation:get_awards')).toEqual([]);
    });

    it("the shell's dimmed preview asks for nothing, and a live operation has nothing to award yet", () => {
        render(<DebriefPhase operation={op()} readOnly />);
        expect(screen.queryByTestId('nominated-rail')).toBeNull();
        cleanup();
        render(<DebriefPhase operation={op({ status: OperationStatus.Active, debrief: undefined })} />);
        expect(screen.queryByTestId('nominated-rail')).toBeNull();
        expect(ACTIONS('operation:get_awards')).toEqual([]);
    });
});

describe("9g's rail points at the panel", () => {
    it('names who was nominated and why; Issue awards & pay opens the panel beside the ledger, focus on its heading', async () => {
        render(<DebriefPhase operation={op()} />);
        expect(await screen.findAllByTestId('nominated-row')).toHaveLength(2);
        const rail = screen.getByTestId('nominated-rail');
        expect(rail).toHaveTextContent('Held the rear screen');
        expect(rail).toHaveTextContent('Kael Drexler');
        fireEvent.click(within(rail).getByTestId('issue-awards-pay'));
        expect(await screen.findByTestId('awards-panel')).toBeInTheDocument();
        expect(screen.getByTestId('ledger-payout')).toBeInTheDocument();
        await waitFor(() => expect(document.activeElement?.id).toBe('debrief-awards'));
        expect(screen.getByTestId('ledger-subline')).toHaveTextContent('2 nominations pending');
    });

    it('an operation that tracked no money still reaches it, in words without the pay', async () => {
        render(<DebriefPhase operation={op({ tracksUec: false })} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Issue awards' }));
        expect(await screen.findByTestId('awards-panel')).toBeInTheDocument();
        expect(screen.queryByTestId('ledger-payout')).toBeNull();
    });

    it('nobody nominated says so; REVIEW NOMINATIONS lands on the panel once, not on the next visit', async () => {
        h.awards = read({ nominations: [] });
        landOnAwards(OP_ID);
        const first = render(<DebriefPhase operation={op()} />);
        expect(screen.getByTestId('debrief-phase').getAttribute('data-view')).toBe('ledger');
        first.unmount();
        render(<DebriefPhase operation={op()} />);
        expect(screen.getByTestId('debrief-phase').getAttribute('data-view')).toBe('debrief');
        expect(await screen.findByTestId('nominated-none')).toHaveTextContent('Nobody was nominated.');
    });
});

describe('who is offered', () => {
    it("an ally's guest is not offered: not in the list, not in the count, not in the press", async () => {
        await openPanel();
        expect(recipients()).not.toContain(-41);
        expect(screen.queryByText(/Sparrow/)).toBeNull();
        expect(screen.getByTestId('awards-preset-all')).toHaveTextContent('All who flew (3)');
        fireEvent.click(screen.getByTestId('awards-preset-all'));
        name('Held the Screen');
        issue();
        await waitFor(() => expect(issued()).toHaveLength(1));
        expect(issued()[0].memberIds).toEqual(expect.arrayContaining([2, 3, 4]));
        expect(issued()[0].memberIds).toHaveLength(3);
    });

    it('a member marked No show did not fly, so All who flew leaves them out', async () => {
        await openPanel();
        expect(recipients()).not.toContain(5);
    });

    it('nominated come first and selected; All who flew and Nominated are presets', async () => {
        await openPanel();
        expect(recipients().slice(0, 2)).toEqual([2, 3]);
        expect(running()).toContain('2 selected');
        fireEvent.click(screen.getByTestId('awards-preset-all'));
        expect(running()).toContain('3 selected');
        fireEvent.click(screen.getByTestId('awards-preset-nominated'));
        expect(running()).toContain('2 selected');
    });

    it('By element takes one element whole, and a second press lets it go', async () => {
        h.awards = read({ nominations: [] });
        await openPanel();
        expect(running()).toContain('0 selected');
        fireEvent.click(screen.getByTestId('awards-preset-element'));
        const escort = screen.getByTestId('awards-element-Escort');
        // Rhea, who is pressing, and Kael; the guest in the same element is not counted, and nor is the one pressing.
        expect(escort).toHaveTextContent('Escort (1)');
        fireEvent.click(escort);
        expect(running()).toContain('1 selected');
        fireEvent.click(screen.getByTestId('awards-element-Escort'));
        expect(running()).toContain('0 selected');
    });

    it('a seat log that cannot vouch offers the roster and says so, never "who flew"', async () => {
        await openPanel(op({ debrief: { ...op().debrief!, logged: false, vouched: false, whoFlew: [] } } as Partial<HydratedOperation>));
        expect(screen.getByTestId('awards-preset-all')).toHaveTextContent('Everyone on the roster (3)');
    });

    it('the one pressing is off every list and every count, nominated or not (a reading he can veto)', async () => {
        const mine = { id: 'n-1', memberId: 1, nominatedBy: 2, why: 'Held the line', createdAt: iso(NOW - 40 * MIN), citationPrefill: 'Held the line' };
        h.awards = read({ nominations: [...NOMS, mine] });
        await openPanel();
        expect(recipients()).not.toContain(1);
        expect(screen.getByTestId('awards-preset-nominated')).toHaveTextContent('Nominated (2)');
        expect(screen.getByTestId('awards-preset-all')).toHaveTextContent('All who flew (3)');
        expect(running()).toContain('2 selected');
        fireEvent.click(screen.getByTestId('awards-preset-element'));
        expect(screen.getByTestId('awards-element-Escort')).toHaveTextContent('Escort (1)');
    });

    it('the rail does not list the holder either: the nominated are told nothing', async () => {
        const mine = { id: 'n-1', memberId: 1, nominatedBy: 2, why: 'Held the line', createdAt: iso(NOW - 40 * MIN), citationPrefill: 'Held the line' };
        h.awards = read({ nominations: [...NOMS, mine] });
        render(<DebriefPhase operation={op()} />);
        expect(await screen.findAllByTestId('nominated-row')).toHaveLength(2);
        expect(screen.getByTestId('nominated-rail')).not.toHaveTextContent('Held the line');
    });

});

describe('a Client is never offered, by the role id', () => {
    const asClient = (id: number, name: string) => P(id, name, { user: { id, name, organizationId: 'org-host', roleId: 99 } as Participant['user'] });

    it('a member on the system Client role who flew is off the list and out of All who flew', async () => {
        await openPanel(op({ participants: [P(1, 'Rhea Voss'), P(2, 'Kael Drexler'), P(3, 'Mira Sovik'), asClient(4, 'Jax Ornell')] }));
        expect(screen.getByTestId('awards-preset-all')).toHaveTextContent('All who flew (2)');
        fireEvent.click(screen.getByTestId('awards-preset-all'));
        expect(recipients()).toEqual(expect.not.arrayContaining([4]));
        expect(screen.queryByText('Jax Ornell')).toBeNull();
    });

    it('a Client role that cannot be placed: Unavailable, no form to press', async () => {
        h.clientRoleId = null;
        landOnAwards(OP_ID);
        render(<DebriefPhase operation={op()} />);
        await waitFor(() => expect(screen.getByTestId('awards-not-read')).toHaveTextContent('Unavailable'));
        expect(screen.queryByTestId('awards-make')).toBeNull();
        expect(screen.queryByTestId('awards-issue')).toBeNull();
    });

    it('once the debrief has locked the list of what was issued needs no role to read', async () => {
        h.clientRoleId = null;
        h.awards = read({ open: false, nominations: [] });
        landOnAwards(OP_ID);
        render(<DebriefPhase operation={op()} />);
        expect(await screen.findByTestId('awards-locked')).toBeInTheDocument();
    });
});

describe('a debrief opened from another, under a detail view that stays mounted', () => {
    const A = 'op-a';
    const B = 'op-b';
    const answer = (byOp: Record<string, () => OperationAwards>) => h.rpc.mockImplementation(async (action: string, payload: { operationId: string }) => (action === 'operation:get_awards' ? byOp[payload.operationId]() : null));
    const onA = () => read({ citationPrefill: 'Operation A.', nominations: [{ id: 'n-2', memberId: 2, nominatedBy: 1, why: 'Held the screen on A', createdAt: iso(NOW - 60 * MIN), citationPrefill: 'Held the screen on A' }] });
    const asked = (id: string) => ACTIONS('operation:get_awards').some((c) => (c[1] as { operationId: string }).operationId === id);

    async function fromAToB() {
        landOnAwards(A);
        const view = render(<DebriefPhase operation={op({ id: A, name: 'A' })} />);
        await screen.findByTestId('awards-make');
        expect(running()).toMatch(/^1 selected/);
        landOnAwards(B);
        view.rerender(<DebriefPhase operation={op({ id: B, name: 'B' })} />);
        await waitFor(() => expect(asked(B)).toBe(true));
    }

    it("B's read lands: A's selection and A's words are gone; nobody is ticked who nobody nominated on B", async () => {
        answer({ [A]: onA, [B]: () => read({ citationPrefill: 'Operation B.', nominations: [] }) });
        await fromAToB();
        await waitFor(() => expect(citation().value).toBe('Operation B.'));
        expect(running()).toMatch(/^0 selected/);
        expect(screen.queryByText('Held the screen on A')).toBeNull();
    });

    it("B's read fails: Unavailable, never A's list drawn as B's", async () => {
        answer({ [A]: onA, [B]: () => { throw new Error('The operation could not be read.'); } });
        await fromAToB();
        await waitFor(() => expect(screen.getByTestId('awards-not-read')).toHaveTextContent('Unavailable'));
        expect(screen.queryByTestId('awards-make')).toBeNull();
        expect(screen.queryByText('Held the screen on A')).toBeNull();
    });

    it('the same operation re-read keeps the choice: only another operation starts fresh', async () => {
        answer({ [A]: onA });
        landOnAwards(A);
        const view = render(<DebriefPhase operation={op({ id: A, name: 'A' })} />);
        await screen.findByTestId('awards-make');
        fireEvent.click(screen.getByTestId('awards-preset-all'));
        const chosen = running();
        view.rerender(<DebriefPhase operation={op({ id: A, name: 'A', aarSummary: 'Ran again.' })} />);
        expect(running()).toBe(chosen);
    });
});

describe('the list', () => {
    const crew = Array.from({ length: 14 }, (_, i) => P(100 + i, `Member ${100 + i}`));
    const large = () => op({
        participants: [...crew, P(2, 'Kael Drexler'), P(3, 'Mira Sovik')],
        debrief: { ...op().debrief!, whoFlew: [...crew, P(2, 'Kael Drexler'), P(3, 'Mira Sovik')].map((p) => ({ userId: p.userId, seat: 'Seat', element: 'Wing', minutes: 60, late: false })) },
    } as Partial<HydratedOperation>);

    it('folds to six with the nominated in view, and + N more opens the rest with its search', async () => {
        await openPanel(large());
        expect(recipients()).toHaveLength(6);
        expect(recipients().slice(0, 2)).toEqual([2, 3]);
        expect(screen.queryByRole('searchbox')).toBeNull();
        const more = screen.getByTestId('awards-more');
        expect(more).toHaveTextContent('+ 10 more');
        fireEvent.click(more);
        expect(recipients()).toHaveLength(16);
        fireEvent.change(screen.getByRole('searchbox', { name: 'Find a member' }), { target: { value: 'Member 105' } });
        expect(recipients()).toEqual([105]);
    });

    it('a pick below the fold is still counted', async () => {
        await openPanel(large());
        fireEvent.click(screen.getByTestId('awards-preset-all'));
        expect(running()).toContain('16 selected');
        expect(recipients()).toHaveLength(6);
    });

    it('pressing the row ticks it, as the box does, once; the Drop on it does not', async () => {
        await openPanel();
        const row = () => screen.getAllByTestId('award-recipient').find((r) => r.getAttribute('data-member') === '4') as HTMLElement;
        fireEvent.click(row());
        expect(running()).toContain('3 selected');
        fireEvent.click(screen.getByRole('checkbox', { name: 'Award Jax Ornell' }));
        expect(running()).toContain('2 selected');
        // The box's own mark: a browser sends the label's click and the box's, and the row hears neither.
        const mark = within(row()).getByRole('checkbox', { name: 'Award Jax Ornell' }).parentElement!.querySelector('i')!;
        fireEvent.click(mark);
        expect(running()).toContain('3 selected');
        fireEvent.click(mark);
        expect(running()).toContain('2 selected');
        h.confirm.mockResolvedValueOnce(false);
        fireEvent.click(screen.getByRole('button', { name: 'Drop the nomination of Kael Drexler' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalled());
        expect(running()).toContain('2 selected');
    });

    it("selects the nominated once the detail's roster has landed, not from a list row's short one", async () => {
        landOnAwards(OP_ID);
        const short = op({ debrief: undefined, participants: [] });
        const view = render(<DebriefPhase operation={short} />);
        await screen.findByTestId('awards-make');
        view.rerender(<DebriefPhase operation={op()} />);
        expect(running()).toContain('2 selected');
    });
});

describe('the citation prefill (the record is read by every roster reader)', () => {
    it('several picked: "Operation X."; one nominated picked: their words; it stays editable', async () => {
        await openPanel();
        expect(citation().value).toBe('Operation THRESHER.');
        fireEvent.click(screen.getByRole('checkbox', { name: 'Award Mira Sovik' }));
        expect(citation().value).toBe('Held the rear screen');
        fireEvent.change(citation(), { target: { value: 'For the rear screen at Yela.' } });
        fireEvent.click(screen.getByRole('checkbox', { name: 'Award Jax Ornell' }));
        expect(citation().value).toBe('For the rear screen at Yela.');
    });

    it('a clearance, marker or PIN operation prefills nothing, says where it shows, and the press is refused until written', async () => {
        h.awards = read({ citationPrefill: null, nominations: NOMS.map((n) => ({ ...n, citationPrefill: null })) });
        await openPanel();
        expect(citation().value).toBe('');
        fireEvent.click(screen.getByRole('checkbox', { name: 'Award Mira Sovik' }));
        expect(citation().value).toBe('');
        expect(screen.getByText('This shows on their record.')).toBeInTheDocument();
        name('Held the Screen');
        issue();
        expect(await screen.findByRole('alert')).toHaveTextContent('A commendation needs a citation.');
        expect(issued()).toEqual([]);
    });
});

describe('the running line', () => {
    it('counts who is picked at what each is worth, and the button and Where reputation goes say the same', async () => {
        await openPanel();
        expect(running()).toContain('2 selected');
        expect(running()).toContain('+5 member rep each · 10 total');
        expect(screen.getByTestId('awards-issue')).toHaveTextContent('Issue to 2 members');
        expect(screen.getByTestId('awards-where-total')).toHaveTextContent('+10');
        fireEvent.click(screen.getByRole('button', { name: 'One more member reputation' }));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Award Jax Ornell' }));
        expect(running()).toContain('3 selected');
        expect(running()).toContain('+6 member rep each · 18 total');
        expect(screen.getByTestId('awards-issue')).toHaveTextContent('Issue to 3 members');
    });

    it('one who already holds this award from this operation is not counted and cannot be ticked', async () => {
        h.awards = read({ awards: [{ id: 1, memberId: 2, commendationId: 11, name: 'Lifesaver', ribbon: 'ok', citation: 'x', awardedAt: iso(NOW), awardedBy: 1, reputationValue: 8 }] });
        await openPanel();
        fireEvent.click(within(screen.getByTestId('awards-catalogue')).getByRole('button', { name: /Lifesaver/ }));
        expect(running()).toContain('1 selected');
        expect(running()).toContain('+8 member rep each · 8 total');
        expect(screen.queryByRole('checkbox', { name: 'Award Kael Drexler' })).toBeNull();
        expect(screen.getByText('Holds this award')).toBeInTheDocument();
        expect(screen.getByTestId('awards-where-total')).toHaveTextContent('+16');
    });

    it('a value that is not a whole number says so, draws no zero and is refused in the server\'s words', async () => {
        await openPanel();
        fireEvent.change(screen.getByTestId('reputation-input'), { target: { value: '-3' } });
        expect(running()).toContain('Member rep needs a number');
        expect(running()).not.toContain('0 total');
        name('Held the Screen');
        issue();
        expect(await screen.findByRole('alert')).toHaveTextContent('Member reputation is a whole number, zero or more.');
        expect(issued()).toEqual([]);
    });
});

describe('make one, or reuse one', () => {
    it('Add to org catalogue is drawn only for a catalogue holder', async () => {
        h.awards = read({ mayCatalogue: false });
        await openPanel();
        expect(screen.getByTestId('award-this-op')).toBeInTheDocument();
        expect(screen.queryByTestId('award-catalogue')).toBeNull();
    });

    it('THIS OP ONLY sends catalogue false; ADD TO ORG CATALOGUE sends true; name, ribbon and value go as made', async () => {
        await openPanel();
        name('Held the Screen');
        fireEvent.click(screen.getByTestId('ribbon-violet'));
        expect(screen.getByTestId('ribbon-plate').getAttribute('data-ribbon')).toBe('violet');
        expect(screen.getByTestId('ribbon-plate')).toHaveTextContent('Held the Screen');
        issue();
        await waitFor(() => expect(issued()).toHaveLength(1));
        expect(issued()[0].make).toEqual({ name: 'Held the Screen', ribbon: 'violet', value: 5, catalogue: false });
        expect(issued()[0].commendationId).toBeUndefined();
        cleanup();
        h.rpc.mockClear();
        await openPanel();
        name('Held the Screen');
        fireEvent.click(screen.getByTestId('award-catalogue'));
        issue();
        await waitFor(() => expect(issued()).toHaveLength(1));
        expect((issued()[0].make as { catalogue: boolean }).catalogue).toBe(true);
    });

    it('reusing one sends its id and no make, and the make fields go away until it is let go', async () => {
        await openPanel();
        fireEvent.click(within(screen.getByTestId('awards-catalogue')).getByRole('button', { name: /Lifesaver/ }));
        expect(screen.queryByTestId('award-name')).toBeNull();
        expect(screen.getByTestId('awards-picked')).toHaveTextContent('+8 member rep');
        expect(running()).toContain('+8 member rep each · 16 total');
        issue();
        await waitFor(() => expect(issued()).toHaveLength(1));
        expect(issued()[0].commendationId).toBe(11);
        expect(issued()[0].make).toBeUndefined();
    });

    it('nothing named and nothing picked: refused in words, no request', async () => {
        await openPanel();
        issue();
        expect(await screen.findByRole('alert')).toHaveTextContent(/An award needs a name/);
        expect(issued()).toEqual([]);
    });
});

describe('the press', () => {
    it('sends the members, the citation and only the nominations it answers, says what happened, and reads again', async () => {
        await openPanel();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Award Mira Sovik' }));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Award Jax Ornell' }));
        name('Held the Screen');
        const reads = ACTIONS('operation:get_awards').length;
        issue();
        await waitFor(() => expect(issued()).toHaveLength(1));
        expect(issued()[0]).toMatchObject({ operationId: OP_ID, memberIds: [2, 4], nominationIds: ['n-2'] });
        expect(await screen.findByTestId('awards-notice')).toHaveTextContent('Awarded to 2 members.');
        await waitFor(() => expect(ACTIONS('operation:get_awards').length).toBeGreaterThan(reads));
        expect(running()).toContain('0 selected');
    });

    it('a roster over the server\'s cap goes in presses of 100, each with its own members', async () => {
        const many = Array.from({ length: 130 }, (_, i) => P(100 + i, `Member ${100 + i}`));
        h.awards = read({ nominations: [] });
        await openPanel(op({
            participants: many,
            debrief: { ...op().debrief!, whoFlew: many.map((p) => ({ userId: p.userId, seat: 'Seat', element: 'Wing', minutes: 60, late: false })) },
        } as Partial<HydratedOperation>));
        fireEvent.click(screen.getByTestId('awards-preset-all'));
        name('Held the Screen');
        issue();
        await waitFor(() => expect(issued()).toHaveLength(2));
        expect((issued()[0].memberIds as number[])).toHaveLength(100);
        expect((issued()[1].memberIds as number[])).toHaveLength(30);
        expect(await screen.findByTestId('awards-notice')).toHaveTextContent('Awarded to 130 members.');
    });

    it("the server's refusal is shown in its words and the form keeps what was typed", async () => {
        h.issueFail = 'An award of that name already exists with another value or ribbon. Reuse it, or name this one differently. (ref: 1a2b)';
        await openPanel();
        name('Held the Screen');
        issue();
        expect(await screen.findByRole('alert')).toHaveTextContent('An award of that name already exists with another value or ribbon. Reuse it, or name this one differently.');
        expect(screen.getByRole('alert')).not.toHaveTextContent('ref:');
        expect((screen.getByTestId('award-name') as HTMLInputElement).value).toBe('Held the Screen');
    });

    it('Drop asks first, then drops that nomination by id; declining keeps it', async () => {
        await openPanel();
        h.confirm.mockResolvedValueOnce(false);
        fireEvent.click(screen.getByRole('button', { name: 'Drop the nomination of Kael Drexler' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
        expect(ACTIONS('operation:drop_nomination')).toEqual([]);
        fireEvent.click(screen.getByRole('button', { name: 'Drop the nomination of Kael Drexler' }));
        await waitFor(() => expect(ACTIONS('operation:drop_nomination')).toHaveLength(1));
        expect(ACTIONS('operation:drop_nomination')[0][1]).toEqual({ operationId: OP_ID, nominationId: 'n-2' });
    });
});

describe('honest states', () => {
    it('a failed read says Unavailable in the rail and the panel, with no count and no form', async () => {
        h.fail = true;
        render(<DebriefPhase operation={op()} />);
        expect(await within(await screen.findByTestId('nominated-rail')).findByText('Unavailable')).toBeInTheDocument();
        expect(screen.queryByTestId('issue-awards-pay')).toBeNull();
        cleanup();
        landOnAwards(OP_ID);
        render(<DebriefPhase operation={op()} />);
        expect(await within(await screen.findByTestId('awards-panel')).findByText('Unavailable')).toBeInTheDocument();
        expect(screen.queryByTestId('awards-running')).toBeNull();
        expect(screen.queryByTestId('awards-where-total')).toBeNull();
    });

    it('after the lock it is the list of what was issued, nothing can be pressed and nothing is shown as waiting', async () => {
        h.awards = read({ open: false, awards: [{ id: 1, memberId: 2, commendationId: 11, name: 'Lifesaver', ribbon: 'ok', citation: 'x', awardedAt: iso(NOW), awardedBy: 1, reputationValue: 8 }] });
        await expect(openPanel()).rejects.toBeTruthy();
        expect(screen.getByTestId('awards-locked')).toBeInTheDocument();
        expect(screen.getByTestId('awards-issued')).toHaveTextContent('Lifesaver');
        expect(screen.getByTestId('awards-issued')).toHaveTextContent('Kael Drexler');
        expect(screen.queryByTestId('awards-issue')).toBeNull();
        expect(screen.queryByTestId('award-drop')).toBeNull();
        expect(screen.getByTestId('ledger-subline')).not.toHaveTextContent('pending');
        fireEvent.click(screen.getByRole('button', { name: 'Back to the debrief' }));
        expect(await screen.findByTestId('issue-awards-pay')).toHaveTextContent('See the awards');
        expect(screen.queryByTestId('nominated-row')).toBeNull();
    });

    it('after the lock with nothing issued the rail draws nothing', async () => {
        h.awards = read({ open: false, nominations: [] });
        render(<DebriefPhase operation={op()} />);
        await waitFor(() => expect(ACTIONS('operation:get_awards').length).toBeGreaterThan(0));
        await waitFor(() => expect(screen.queryByTestId('nominated-rail')).toBeNull());
    });
});

describe('card headers', () => {
    it("every card's header in the panel and the rail is the accent", async () => {
        h.awards = read({ awards: [{ id: 1, memberId: 2, commendationId: 11, name: 'Lifesaver', ribbon: 'ok', citation: 'x', awardedAt: iso(NOW), awardedBy: 1, reputationValue: 8 }] });
        await openPanel();
        for (const title of ['Awards & reputation', 'Issue to', 'Issued from this operation', 'Where reputation goes']) {
            const head = screen.getByRole('heading', { name: title });
            expect(head.className).toMatch(/\btext-accent\b/);
            expect(head.className).not.toMatch(/\btext-(ink|ink-2|mute|dim|faint)\b/);
        }
        cleanup();
        render(<DebriefPhase operation={op()} />);
        const head = await screen.findByRole('heading', { name: 'Nominated during the op' });
        expect(head.className).toMatch(/\btext-accent\b/);
    });
});
