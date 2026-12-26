import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { AARCategory, OperationStatus, type HydratedOperation } from '../types';
import { DEBRIEF_COPY } from '../components/views/operations/debrief/debriefModel';
import { OPERATION_DETAIL_REFRESH_EVENT } from '../components/views/operations/debrief/debriefClient';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// =============================================================================
// DebriefPhase({ operation, readOnly }) draws what the server read and the viewer may do: facts that
// could not be read never read zero; the lock line, and a locked debrief is read-only (open actions
// can still be marked done); an operation closed before v16 says its seats weren't logged;
// contributions by role (a member observes, the staff pick and write); an action added, done and
// withdrawn, and the server's refusal for an assignee who cannot open the op shown in its words.
// Every write asks the shell to re-read the detail (the realtime relay's own event).

const MIN = 60_000;
const DAY = 1440 * MIN;
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const CLOSED = NOW - 12 * MIN;

const h = vi.hoisted(() => ({
    viewer: { id: 1, name: 'Rhea Voss', organizationId: 'org-host' } as { id: number; name: string; organizationId: string },
    perms: new Set<string>(['operations:view', 'operations:manage', 'finance:manage']),
    features: { finances: { enabled: true } } as Record<string, unknown>,
    ops: {} as Record<string, ReturnType<typeof vi.fn>>,
    confirm: vi.fn(async () => true),
    addToast: vi.fn(),
    rpcAction: vi.fn(async () => null as unknown),
    aiConfig: { enabled: false } as { enabled: boolean },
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
    useData: () => ({ orgMeta: { features: h.features }, rpcAction: h.rpcAction, refreshOperations: vi.fn(async () => undefined), refreshMainState: vi.fn(async () => undefined) }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => h.ops }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
// The debrief's Settle opens the operation's Settle page (useNavigation().openSettle).
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openSettle: vi.fn(), viewMemberProfile: vi.fn() }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ aiConfig: h.aiConfig }) }));
const roster = [
    { id: 1, name: 'Rhea Voss', organizationId: 'org-host' },
    { id: 2, name: 'Kael Drexler', organizationId: 'org-host' },
    { id: 6, name: 'Odis Vane', organizationId: 'org-host' },
    { id: 7, name: 'Mira Sovik', organizationId: 'org-host' },
    { id: 9, name: 'Pell Amaro', organizationId: 'org-host' },
];
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ members: roster, memberById: new Map(roster.map((u) => [u.id, u])) }),
}));

const { default: DebriefPhase } = await import('../components/views/operations/debrief/DebriefPhase');

type Participant = HydratedOperation['participants'][number];
const participant = (id: number, name: string, over: Partial<Participant> = {}): Participant => ({
    userId: id, user: { id, name, organizationId: 'org-host' } as Participant['user'], timeJoined: iso(CLOSED - 300 * MIN), isReady: true, attendanceStatus: 'Attended', ...over,
});

const facts = { ranMinutes: 118, tookASeat: 3, neverSeated: 1, late: 0, phasesDone: 2, phasesTotal: 3, paragraph: 'The operation ran for 1h 58m.' };

function op(over: Partial<HydratedOperation> = {}): HydratedOperation {
    return {
        id: 'op-1', name: 'OP THRESHER', ownerId: 1, organizationId: 'org-host', status: OperationStatus.Concluded,
        tracksUec: true, totalUec: 1000, totalCosts: 0, payoutMode: 'equal', settleReadyAt: iso(CLOSED), settledAt: null,
        activeStartTime: iso(CLOSED - 118 * MIN), activeEndTime: iso(CLOSED), debriefLocksAt: iso(CLOSED + 14 * DAY),
        aarSummary: 'The operation ran for 1h 58m. 3 members took a seat.',
        viewer: { staff: true, deputy: false, onRoster: true },
        participants: [participant(1, 'Rhea Voss'), participant(2, 'Kael Drexler'), participant(7, 'Mira Sovik'), participant(6, 'Odis Vane', { attendanceStatus: 'Registered' })],
        log: [
            { id: 11, entryType: 'NOTE', logEntry: 'Ready call cleared in 35s', createdAt: iso(CLOSED - 100 * MIN) },
            { id: 12, entryType: 'ALERT', logEntry: 'Operations Alert: Lifeline had no escort', createdAt: iso(CLOSED - 80 * MIN) },
        ],
        aarEntries: [
            { id: 31, operationId: 'op-1', authorId: 1, category: 'action_item', content: 'Name the medical escort', upvotes: 0, createdAt: iso(CLOSED + MIN), assigneeId: 2 },
            { id: 32, operationId: 'op-1', authorId: 7, category: 'observation', content: 'Radar clutter made spacing useless', upvotes: 0, createdAt: iso(CLOSED + 2 * MIN) },
            { id: 33, operationId: 'op-1', authorId: 2, category: 'observation', content: 'My net dropped on quantum', upvotes: 0, createdAt: iso(CLOSED + 3 * MIN) },
        ],
        debrief: {
            locksAt: iso(CLOSED + 14 * DAY), locked: false, logged: true, vouched: true, facts,
            whoFlew: [
                { userId: 1, seat: 'Lead', element: 'Command', minutes: 118, late: false },
                { userId: 2, seat: 'Lead', element: 'Escort', minutes: 118, late: false },
                { userId: 7, seat: 'Turret', element: 'Escort', minutes: 118, late: false },
            ],
            neverSeated: [{ userId: 6, rosterMinutes: 38 }],
        },
        isJoint: false, commsPlan: [], isSpecial: false, clearanceLevel: 0, isTraining: false, limitingMarkers: [],
        ...over,
    } as HydratedOperation;
}

const asMember = (id = 7) => {
    h.viewer = { id, name: roster.find((u) => u.id === id)?.name ?? 'Member', organizationId: 'org-host' };
    h.perms = new Set(['operations:view']);
};
const memberView = { staff: false, deputy: false, onRoster: true };

let refreshes: string[] = [];
const onRefresh = (e: Event) => { refreshes.push((e as CustomEvent<{ operationId: string }>).detail.operationId); };

beforeEach(() => {
    h.viewer = { id: 1, name: 'Rhea Voss', organizationId: 'org-host' };
    h.perms = new Set(['operations:view', 'operations:manage', 'finance:manage']);
    h.features = { finances: { enabled: true } };
    h.ops = {
        saveDebrief: vi.fn(async () => undefined),
        addAction: vi.fn(async () => ({ id: 99 })),
        completeAction: vi.fn(async () => ({ done: true })),
        addContribution: vi.fn(async () => ({ id: 98 })),
        deleteContribution: vi.fn(async () => undefined),
        updateOperationParticipant: vi.fn(async () => undefined),
        setOperationPayoutMode: vi.fn(async () => undefined),
        setOperationPayoutSplits: vi.fn(async () => undefined),
        addOperationUec: vi.fn(async () => undefined),
        addOperationCost: vi.fn(async () => undefined),
    };
    h.confirm.mockClear();
    h.confirm.mockImplementation(async () => true);
    h.addToast.mockClear();
    h.aiConfig = { enabled: false };
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async () => null);
    refreshes = [];
    window.addEventListener(OPERATION_DETAIL_REFRESH_EVENT, onRefresh);
});
afterEach(() => { window.removeEventListener(OPERATION_DETAIL_REFRESH_EVENT, onRefresh); });

describe('facts the server could not read never read zero', () => {
    it('an unreadable seat log draws no figure, no count and no zero — it says so', () => {
        render(<DebriefPhase operation={op({ debrief: { locksAt: iso(CLOSED + 14 * DAY), locked: false, logged: false, vouched: false, facts: null, whoFlew: [], neverSeated: [] } })} />);
        expect(screen.getAllByText(DEBRIEF_COPY.factsUnavailable).length).toBeGreaterThanOrEqual(1);
        expect(screen.queryByTestId('debrief-facts')).toBeNull();
        expect(screen.getByTestId('debrief-headline')).not.toHaveTextContent(/took a seat|ran /i);
        expect(within(screen.getByTestId('debrief-who-flew')).queryByText(/from seat claims/i)).toBeNull();
        expect(screen.getByTestId('debrief-phase')).not.toHaveTextContent(/\b0 took a seat\b|Never seated\s*0/);
    });

    it('before the detail lands, the facts read "Reading the debrief", not zeros', () => {
        render(<DebriefPhase operation={op({ debrief: undefined })} />);
        expect(screen.getAllByText(DEBRIEF_COPY.reading).length).toBeGreaterThanOrEqual(1);
        expect(screen.queryByTestId('debrief-facts')).toBeNull();
    });

    it('the facts, in plain digits, when the log was read', () => {
        render(<DebriefPhase operation={op()} />);
        const tiles = screen.getByTestId('debrief-facts');
        expect(tiles).toHaveTextContent('1:58');
        expect(tiles).toHaveTextContent('3');
        expect(tiles).toHaveTextContent('2/3');
        expect(screen.getByTestId('debrief-headline')).toHaveTextContent('Closed 12m ago · ran 1h 58m · 3 took a seat');
    });
});

describe('Debrief entries the server could not read are said so, never drawn as none', () => {
    const unread = (over: Partial<HydratedOperation> = {}) => op({ aarEntries: [], aarEntriesUnavailable: true, ...over });
    const PANELS = ['debrief-picks-sustain', 'debrief-picks-improve', 'debrief-actions', 'debrief-contributions'];

    it('both questions, the actions and the contributions each say they could not load them — no chips, no list, nothing to add', () => {
        render(<DebriefPhase operation={unread()} />);
        for (const id of PANELS) expect(within(screen.getByTestId(id)).getByText(/^Couldn't read /), id).toBeInTheDocument();
        expect(screen.queryAllByTestId('debrief-chip')).toEqual([]);
        expect(screen.queryByText('Nothing in the log to suggest.')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Write your own' })).toBeNull();
        expect(screen.queryByRole('button', { name: /Add an action/ })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Add an observation' })).toBeNull();
    });

    it('Try again asks the shell to read the detail again', () => {
        render(<DebriefPhase operation={unread()} />);
        fireEvent.click(within(screen.getByTestId('debrief-actions')).getByRole('button', { name: 'Try again' }));
        expect(refreshes).toEqual(['op-1']);
    });

    it('a member is told too: an unread question is never just missing', () => {
        asMember(7);
        render(<DebriefPhase operation={unread({ viewer: memberView })} />);
        for (const id of PANELS) expect(within(screen.getByTestId(id)).getByText(/^Couldn't read /), id).toBeInTheDocument();
    });
});

describe('an operation closed before v16', () => {
    it('says its seats weren\'t logged, and draws no seat count', () => {
        render(<DebriefPhase operation={op({ debriefLocksAt: null, activeEndTime: iso(NOW - 2 * DAY), debrief: { locksAt: null, locked: false, logged: false, vouched: false, facts: { ...facts, tookASeat: 0, neverSeated: 4 }, whoFlew: [], neverSeated: [] } })} />);
        expect(screen.getAllByText(DEBRIEF_COPY.seatsNotLogged).length).toBeGreaterThanOrEqual(1);
        const tiles = screen.getByTestId('debrief-facts');
        expect(within(tiles).getAllByText('·').length).toBe(2);
        expect(screen.getByTestId('debrief-headline')).not.toHaveTextContent(/took a seat/);
    });

    it('a v16 close where nobody sat says so (its lock was stamped)', () => {
        render(<DebriefPhase operation={op({ debrief: { locksAt: iso(CLOSED + 14 * DAY), locked: false, logged: false, vouched: true, facts: { ...facts, tookASeat: 0 }, whoFlew: [], neverSeated: [] } })} />);
        expect(screen.getByText(DEBRIEF_COPY.nobodySeated)).toBeInTheDocument();
        expect(screen.queryByText(DEBRIEF_COPY.seatsNotLogged)).toBeNull();
    });
});

describe('the lock', () => {
    it('an open debrief says when it locks, in the headline and the rail', () => {
        render(<DebriefPhase operation={op()} />);
        expect(screen.getByTestId('debrief-headline')).toHaveTextContent(`locks D(${iso(CLOSED + 14 * DAY).slice(0, 10)}) (14 days)`);
        expect(screen.getByTestId('debrief-lock-note')).toHaveTextContent(/Locks D\(.*\)\. After that nothing here can be edited/);
        expect(screen.queryByTestId('debrief-locked')).toBeNull();
    });

    it('a locked debrief says when it locked and is read-only — but an open action can still be marked done by its assignee', () => {
        asMember(2);
        const lockedAt = CLOSED - 60 * MIN;
        render(<DebriefPhase operation={op({ viewer: memberView, debriefLocksAt: iso(lockedAt), debrief: { ...op().debrief!, locked: true, locksAt: iso(lockedAt) } })} />);
        expect(screen.getByTestId('debrief-locked')).toHaveTextContent(`Debrief locked D(${iso(lockedAt).slice(0, 10)}). It can't be edited.`);
        expect(screen.queryByRole('button', { name: 'Add an observation' })).toBeNull();
        expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
        expect(screen.getByRole('button', { name: 'Mark done: Name the medical escort' })).toBeInTheDocument();
    });

    it('locked, the staff lose every debrief write too (edit, picks, actions, marks, observations)', () => {
        const lockedAt = CLOSED - 60 * MIN;
        render(<DebriefPhase operation={op({ debriefLocksAt: iso(lockedAt), debrief: { ...op().debrief!, locked: true, locksAt: iso(lockedAt) } })} />);
        expect(screen.queryByRole('button', { name: 'Edit what happened' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Add an action and assign it' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Write your own' })).toBeNull();
        expect(screen.queryAllByRole('button', { pressed: false })).toHaveLength(0);
        expect(screen.queryByRole('button', { name: /^Attendance for/ })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Add an observation' })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Withdraw/ })).toBeNull();
    });
});

describe('contributions by role', () => {
    it('a member adds an observation, removes their own and nobody else\'s, and sees no staff control', async () => {
        asMember(7);
        render(<DebriefPhase operation={op({ viewer: memberView })} />);
        expect(screen.queryByRole('button', { name: 'Edit what happened' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Write your own' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Add an action and assign it' })).toBeNull();
        expect(screen.queryAllByRole('button', { pressed: false })).toHaveLength(0);
        expect(screen.queryByRole('button', { name: /^Attendance for/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Withdraw/ })).toBeNull();
        expect(screen.getByRole('button', { name: 'Remove the observation: Radar clutter made spacing useless' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Remove the observation: My net dropped on quantum' })).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'Add an observation' }));
        fireEvent.change(screen.getByLabelText('Your observation'), { target: { value: 'Comms were clean' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add' })); });
        expect(h.ops.addContribution).toHaveBeenCalledWith('op-1', { category: 'observation', content: 'Comms were clean' });
        expect(refreshes).toEqual(['op-1']);
    });

    it('the staff pick what the log noticed (a pick is a contribution of that question) and take it back', async () => {
        const picked = op({ aarEntries: [...op().aarEntries!, { id: 40, operationId: 'op-1', authorId: 1, category: AARCategory.Improve, content: 'Lifeline had no escort', upvotes: 0, createdAt: iso(CLOSED) }] });
        render(<DebriefPhase operation={picked} />);
        const keep = within(screen.getByTestId('debrief-picks-sustain'));
        await act(async () => { fireEvent.click(keep.getByRole('button', { name: 'Ready call cleared in 35s', pressed: false })); });
        expect(h.ops.addContribution).toHaveBeenCalledWith('op-1', { category: 'sustain', content: 'Ready call cleared in 35s' });
        const fix = within(screen.getByTestId('debrief-picks-improve'));
        expect(fix.getByRole('button', { name: DEBRIEF_COPY.neverSeatedChip(1), pressed: false })).toBeInTheDocument();
        await act(async () => { fireEvent.click(fix.getByRole('button', { name: 'Lifeline had no escort', pressed: true })); });
        expect(h.ops.deleteContribution).toHaveBeenCalledWith('op-1', 40);
        expect(refreshes).toEqual(['op-1', 'op-1']);
    });

    it('a member reads the picks as words, never as controls; an unanswered question draws nothing for them', () => {
        asMember(7);
        const picked = op({ viewer: memberView, aarEntries: [{ id: 40, operationId: 'op-1', authorId: 1, category: AARCategory.Improve, content: 'Lifeline had no escort', upvotes: 0, createdAt: iso(CLOSED) }] });
        render(<DebriefPhase operation={picked} />);
        const fix = screen.getByTestId('debrief-picks-improve');
        expect(fix).toHaveTextContent('Lifeline had no escort');
        expect(within(fix).queryByRole('button')).toBeNull();
        expect(screen.queryByTestId('debrief-picks-sustain')).toBeNull();
    });

    it('the staff write their own words, and see the server\'s refusal in its words', async () => {
        h.ops.addContribution.mockRejectedValueOnce(new Error('A contribution is 1-1000 characters. (ref: 7f3a)'));
        render(<DebriefPhase operation={op()} />);
        const keep = within(screen.getByTestId('debrief-picks-sustain'));
        fireEvent.click(keep.getByRole('button', { name: 'Write your own' }));
        fireEvent.change(keep.getByLabelText('Something to keep doing'), { target: { value: 'Escort discipline' } });
        await act(async () => { fireEvent.click(keep.getByRole('button', { name: 'Add' })); });
        expect(h.ops.addContribution).toHaveBeenCalledWith('op-1', { category: 'sustain', content: 'Escort discipline' });
        expect(keep.getByRole('alert')).toHaveTextContent('A contribution is 1-1000 characters.');
        expect(keep.getByRole('alert')).not.toHaveTextContent('ref');
    });
});

describe('a debrief action: added, done, withdrawn', () => {
    // "Who it lands on" is a search picker over the server's answer (get_eligible_members' seat).
    const eligibleAre = (seat: number[], saturated = false) => h.rpcAction.mockImplementation(async (...args: unknown[]) =>
        (args[0] === 'operation:get_eligible_members' ? { seat, saturated } : null));
    const openForm = () => {
        fireEvent.click(screen.getByRole('button', { name: 'Add an action and assign it' }));
        return within(screen.getByTestId('debrief-action-form'));
    };
    const openPicker = async (form: ReturnType<typeof openForm>) => {
        fireEvent.click(form.getByLabelText('Who it lands on'));
        return screen.findByRole('dialog', { name: 'Who it lands on' });
    };
    const offered = (dialog: HTMLElement) => Array.from(dialog.querySelectorAll('button[aria-pressed]')).map((b) => b.querySelector('[data-chip-name]')?.textContent);

    it('the staff add one on a named person, picked by name', async () => {
        eligibleAre([2, 6, 7, 9]);
        render(<DebriefPhase operation={op()} />);
        const form = openForm();
        fireEvent.change(form.getByLabelText('Action'), { target: { value: 'Run a comms check' } });
        // Asked as the picker opens, never before.
        expect(h.rpcAction).not.toHaveBeenCalledWith('operation:get_eligible_members', expect.anything());
        const picker = await openPicker(form);
        expect(h.rpcAction).toHaveBeenCalledWith('operation:get_eligible_members', { operationId: 'op-1' });
        fireEvent.change(within(picker).getByRole('searchbox', { name: 'Find a member' }), { target: { value: 'pell' } });
        await waitFor(() => expect(offered(picker)).toEqual(['Pell Amaro']));
        fireEvent.click(within(picker).getByRole('button', { name: /^Pell Amaro/ }));
        expect(screen.queryByRole('dialog', { name: 'Who it lands on' })).toBeNull();
        expect(form.getByLabelText('Who it lands on')).toHaveAccessibleName('Who it lands on: Pell Amaro');
        await act(async () => { fireEvent.click(form.getByRole('button', { name: 'Assign' })); });
        expect(h.ops.addAction).toHaveBeenCalledWith('op-1', { text: 'Run a comms check', assigneeId: 9 });
        expect(refreshes).toEqual(['op-1']);
        expect(screen.queryByTestId('debrief-action-form')).toBeNull();
    });

    // One it would refuse is not offered.
    it("offers only the host's members in the server's answer, the operation's people first, at most twelve", async () => {
        const extra = Array.from({ length: 15 }, (_, i) => ({ id: 100 + i, name: `Crew ${100 + i}`, organizationId: 'org-host' }));
        roster.push(...extra);
        try {
            // Rhea is not in the answer; 555 is (an ally's member on the roster) but not in the host's directory.
            eligibleAre([2, 6, 7, 9, 555, ...extra.map((m) => m.id)]);
            render(<DebriefPhase operation={op()} />);
            const picker = await openPicker(openForm());
            await waitFor(() => expect(offered(picker)).toHaveLength(12));
            expect(offered(picker)).toEqual(['Kael Drexler', 'Mira Sovik', 'Odis Vane', 'Crew 100', 'Crew 101', 'Crew 102', 'Crew 103', 'Crew 104', 'Crew 105', 'Crew 106', 'Crew 107', 'Crew 108']);
            expect(within(picker).getByRole('button', { name: /^Kael Drexler/ })).toHaveTextContent('On this operation');
            fireEvent.change(within(picker).getByRole('searchbox', { name: 'Find a member' }), { target: { value: 'rhea' } });
            expect(offered(picker)).toEqual([]);
            expect(within(picker).getByText('Nobody matches.')).toBeInTheDocument();
        } finally {
            roster.splice(5);
        }
    });

    it('a read that failed offers nobody and says so, and Try again asks again', async () => {
        let asks = 0;
        h.rpcAction.mockImplementation(async (...args: unknown[]) => {
            if (args[0] !== 'operation:get_eligible_members') return null;
            asks += 1;
            if (asks === 1) throw new Error('HTTP 502');
            return { seat: [9], saturated: false };
        });
        render(<DebriefPhase operation={op()} />);
        const picker = await openPicker(openForm());
        expect(await within(picker).findByText("Couldn't check who can take it.")).toBeInTheDocument();
        expect(offered(picker)).toEqual([]);
        await act(async () => { fireEvent.click(within(picker).getByRole('button', { name: 'Try again' })); });
        await waitFor(() => expect(offered(picker)).toEqual(['Pell Amaro']));
    });

    it('a list cut at the cap says someone may be missing', async () => {
        eligibleAre([9], true);
        render(<DebriefPhase operation={op()} />);
        const cut = await openPicker(openForm());
        expect(await within(cut).findByText('Not everyone could be checked, so someone may be missing.')).toBeInTheDocument();
    });

    it('an assignee who cannot open the operation is refused in the server\'s words, under the picker', async () => {
        eligibleAre([9]);
        h.ops.addAction.mockRejectedValueOnce(new Error("They can't open this operation, so they wouldn't see it. (ref: 1a2b)"));
        render(<DebriefPhase operation={op()} />);
        const form = openForm();
        fireEvent.change(form.getByLabelText('Action'), { target: { value: 'Brief the medics' } });
        const picker = await openPicker(form);
        fireEvent.click(await within(picker).findByRole('button', { name: /^Pell Amaro/ }));
        await act(async () => { fireEvent.click(form.getByRole('button', { name: 'Assign' })); });
        expect(form.getByRole('alert')).toHaveTextContent("They can't open this operation, so they wouldn't see it.");
        expect(form.getByLabelText('Who it lands on')).toHaveAttribute('aria-invalid', 'true');
        expect(refreshes).toEqual([]);
    });

    it('its assignee marks it done; nobody else who is not staff can', async () => {
        asMember(2);
        const { unmount } = render(<DebriefPhase operation={op({ viewer: memberView })} />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Mark done: Name the medical escort' })); });
        expect(h.ops.completeAction).toHaveBeenCalledWith('op-1', 31);
        expect(refreshes).toEqual(['op-1']);
        unmount();
        asMember(7);
        render(<DebriefPhase operation={op({ viewer: memberView })} />);
        expect(screen.queryByRole('button', { name: /^Mark done/ })).toBeNull();
    });

    it('a done action says who did it and offers nothing more', () => {
        const done = op({ aarEntries: [{ id: 31, operationId: 'op-1', authorId: 1, category: AARCategory.ActionItem, content: 'Name the medical escort', upvotes: 0, createdAt: iso(CLOSED), assigneeId: 2, doneBy: 2, doneAt: iso(CLOSED + DAY) }] });
        render(<DebriefPhase operation={done} />);
        const row = screen.getByTestId('debrief-action-31');
        expect(row).toHaveTextContent(`Done by Kael Drexler · D(${iso(CLOSED + DAY).slice(0, 10)})`);
        expect(within(row).queryByRole('button', { name: /Mark done|Withdraw/ })).toBeNull();
    });

    it('the staff withdraw an open one, after asking', async () => {
        render(<DebriefPhase operation={op()} />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Withdraw: Name the medical escort' })); });
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Withdraw this action?', message: "It comes off the debrief and off Kael Drexler's list." }));
        expect(h.ops.deleteContribution).toHaveBeenCalledWith('op-1', 31);
        h.ops.deleteContribution.mockClear();
        h.confirm.mockImplementationOnce(async () => false);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Withdraw: Name the medical escort' })); });
        expect(h.ops.deleteContribution).not.toHaveBeenCalled();
    });
});

describe('who flew, and the commander\'s marks', () => {
    it('lists the seat log\'s rows and the never-seated; the staff mark the unmarked', async () => {
        render(<DebriefPhase operation={op()} />);
        const panel = within(screen.getByTestId('debrief-who-flew'));
        expect(panel.getByText('4 · 3 took a seat')).toBeInTheDocument();
        expect(screen.getByTestId('who-flew-2')).toHaveTextContent('Escort Lead · 1:58');
        expect(screen.getByTestId('who-flew-6')).toHaveTextContent(/No seat · 0:38(?! on)/);
        // Excused is one step away on a member who never sat (the one-tap marks are opDebriefUnseated's).
        fireEvent.click(panel.getByRole('button', { name: 'More marks for Odis Vane' }));
        await act(async () => { fireEvent.click(screen.getByRole('menuitemradio', { name: 'Excused' })); });
        expect(h.ops.updateOperationParticipant).toHaveBeenCalledWith('op-1', 6, { attendanceStatus: 'Excused' });
        expect(panel.getByRole('button', { name: 'Attendance for Kael Drexler: Attended' })).toBeInTheDocument();
    });
});

describe('what happened (staff edit, before the lock)', () => {
    it('saves the paragraph through save_debrief as it is typed: a pause sends it, with no Save button', async () => {
        render(<DebriefPhase operation={op()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Edit what happened' }));
        expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
        fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'Escorted the hull in.' } });
        await waitFor(() => expect(h.ops.saveDebrief).toHaveBeenCalledWith('op-1', 'Escorted the hull in.'), { timeout: timeBudget(2000) });
        await waitFor(() => expect(refreshes).toEqual(['op-1']));
        await waitFor(() => expect(screen.getByTestId('order-text-editor')).toHaveTextContent('Saved'));
    });

    it('Done closes it once saved and shows the paragraph as saved until the read brings it; a refusal keeps it open in the server\'s words', async () => {
        h.ops.saveDebrief.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'OP_LOCKED', body: { message: 'The debrief is locked.' } }));
        render(<DebriefPhase operation={op()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Edit what happened' }));
        fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'Escorted the hull in.' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Done' })); });
        await waitFor(() => expect(screen.getByTestId('order-text-editor')).toHaveTextContent('The debrief is locked.'));
        fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'Escorted the hull home.' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Done' })); });
        await waitFor(() => expect(screen.queryByTestId('order-text-editor')).toBeNull());
        expect(h.ops.saveDebrief).toHaveBeenLastCalledWith('op-1', 'Escorted the hull home.');
        expect(screen.getByTestId('debrief-what-happened-text')).toHaveTextContent('Escorted the hull home.');
    });
});

describe('Draft with AI never stores over the written debrief unseen', () => {
    const drafted = () => {
        h.aiConfig = { enabled: true };
        h.rpcAction.mockImplementation(async (...args: unknown[]) => (args[0] === 'operation:generate_aar_summary' ? { summary: 'Machine words about the run.' } : null));
    };

    it('the draft comes in held: no pause or leaving the box stores it, and Undo the draft puts the written words back with no write', async () => {
        drafted();
        render(<DebriefPhase operation={op({ aarSummary: 'Our own words: the escort held.' })} />);
        fireEvent.click(screen.getByRole('button', { name: 'Edit what happened' }));
        const box = screen.getByLabelText('What happened');
        expect(box).toHaveValue('Our own words: the escort held.');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Draft with AI/ })); });
        await waitFor(() => expect(box).toHaveValue('Machine words about the run.'));
        fireEvent.blur(box);
        await act(async () => { await new Promise((r) => setTimeout(r, 900)); });
        expect(h.ops.saveDebrief).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Undo the draft' }));
        expect(box).toHaveValue('Our own words: the escort held.');
        expect(screen.queryByRole('button', { name: 'Undo the draft' })).toBeNull();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Done' })); });
        await waitFor(() => expect(screen.queryByTestId('order-text-editor')).toBeNull());
        expect(h.ops.saveDebrief).not.toHaveBeenCalled();
    });

    it('a draft left in the box when the editor goes (the tab left) is never stored', async () => {
        drafted();
        const view = render(<DebriefPhase operation={op({ aarSummary: 'Our own words: the escort held.' })} />);
        fireEvent.click(screen.getByRole('button', { name: 'Edit what happened' }));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Draft with AI/ })); });
        await waitFor(() => expect(screen.getByLabelText('What happened')).toHaveValue('Machine words about the run.'));
        view.unmount();
        await act(async () => { await new Promise((r) => setTimeout(r, 900)); });
        expect(h.ops.saveDebrief).not.toHaveBeenCalled();
    });

    it('Done stores the draft, as chosen', async () => {
        drafted();
        render(<DebriefPhase operation={op({ aarSummary: 'Our own words: the escort held.' })} />);
        fireEvent.click(screen.getByRole('button', { name: 'Edit what happened' }));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Draft with AI/ })); });
        await waitFor(() => expect(screen.getByLabelText('What happened')).toHaveValue('Machine words about the run.'));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Done' })); });
        await waitFor(() => expect(screen.queryByTestId('order-text-editor')).toBeNull());
        expect(h.ops.saveDebrief).toHaveBeenCalledTimes(1);
        expect(h.ops.saveDebrief).toHaveBeenCalledWith('op-1', 'Machine words about the run.');
    });
});

describe('Draft with AI while a typed save waits behind one in flight', () => {
    it('the queued resend never stores the draft nobody accepted; leaving writes the typed words back', async () => {
        h.aiConfig = { enabled: true };
        h.rpcAction.mockImplementation(async (...args: unknown[]) => (args[0] === 'operation:generate_aar_summary' ? { summary: 'Machine words about the run.' } : null));
        let land!: () => void;
        const first = new Promise<void>((res) => { land = res; });
        h.ops.saveDebrief = vi.fn().mockImplementationOnce(() => first).mockImplementation(async () => undefined);
        const { unmount } = render(<DebriefPhase operation={op({ aarSummary: 'Our own words.' })} />);
        fireEvent.click(screen.getByRole('button', { name: 'Edit what happened' }));
        const box = screen.getByLabelText('What happened');
        fireEvent.change(box, { target: { value: 'Our own words: the escort held.' } });
        await act(async () => { await new Promise((r) => setTimeout(r, timeBudget(900))); });
        expect(h.ops.saveDebrief).toHaveBeenCalledTimes(1);
        fireEvent.change(box, { target: { value: 'Our own words: the escort held, all of it.' } });
        await act(async () => { await new Promise((r) => setTimeout(r, timeBudget(900))); });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Draft with AI/ })); });
        await waitFor(() => expect(box).toHaveValue('Machine words about the run.'));
        await act(async () => { land(); await new Promise((r) => setTimeout(r, 50)); });
        expect(h.ops.saveDebrief.mock.calls.map((c) => c[1])).toEqual(['Our own words: the escort held.']);
        // Leaving the tab with the draft unaccepted: the typed words go, the draft never.
        await act(async () => { unmount(); });
        expect(h.ops.saveDebrief.mock.calls.map((c) => c[1])).toEqual(['Our own words: the escort held.', 'Our own words: the escort held, all of it.']);
    });
});

describe('readOnly (the shell\'s dimmed preview) and an operation that has not closed', () => {
    it('readOnly draws no write anywhere, staff or not', () => {
        render(<DebriefPhase operation={op()} readOnly />);
        expect(screen.queryByRole('button', { name: 'Edit what happened' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Add an action and assign it' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Add an observation' })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Mark done|^Withdraw|^Remove|^Attendance for/ })).toBeNull();
        expect(screen.queryAllByRole('button', { pressed: false })).toHaveLength(0);
        fireEvent.click(screen.getByTestId('open-ledger'));
        expect(screen.queryByRole('button', { name: /Record take|Record cost|^Settle/ })).toBeNull();
        expect(screen.queryByRole('radiogroup', { name: 'Split model' })).toBeNull();
    });

    it('before it closes, the debrief is not open; the ledger is one step away', () => {
        render(<DebriefPhase operation={op({ status: OperationStatus.Active, activeEndTime: undefined, debrief: undefined, settleReadyAt: null })} />);
        expect(screen.getByTestId('debrief-not-open')).toHaveTextContent(DEBRIEF_COPY.notOpen);
        fireEvent.click(screen.getByTestId('open-ledger'));
        expect(screen.getByTestId('debrief-phase')).toHaveAttribute('data-view', 'ledger');
        expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('OP THRESHER · ledger');
        fireEvent.click(screen.getByRole('button', { name: 'Back to the debrief' }));
        expect(screen.getByTestId('debrief-phase')).toHaveAttribute('data-view', 'debrief');
    });

    it('an operation that does not track aUEC offers no ledger', () => {
        render(<DebriefPhase operation={op({ tracksUec: false })} />);
        expect(screen.queryByTestId('open-ledger')).toBeNull();
    });

    it('a PIN stub draws nothing', () => {
        const { container } = render(<DebriefPhase operation={op({ withheld: 'code' })} />);
        expect(container).toBeEmptyDOMElement();
    });
});

describe('the payout side opens from the debrief', () => {
    it('"Ledger & payout" swaps to the crew\'s money and back', async () => {
        render(<DebriefPhase operation={op()} />);
        fireEvent.click(screen.getByTestId('open-ledger'));
        expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Close out OP THRESHER');
        expect(screen.getByTestId('ledger-payout')).toBeInTheDocument();
        await waitFor(() => expect(screen.getByTestId('settle-open')).toBeInTheDocument());
    });
});

// -----------------------------------------------------------------------------------------------
// Review
// -----------------------------------------------------------------------------------------------
describe('review: seats the log cannot vouch for are never claimed', () => {
    // What the server sends for an operation with no seat event (lib/db/opDebrief.ts over an empty log).
    const emptyLogFacts = { ranMinutes: 118, tookASeat: 0, neverSeated: 4, late: 0, phasesDone: 2, phasesTotal: 3, paragraph: 'The operation ran for 1h 58m. Nobody took a seat. 4 members on the roster never took a seat. 2 of 3 phases were completed.' };

    it('closed before v16 with nothing written: the paragraph says how long it ran and the phases — never "Nobody took a seat"', () => {
        render(<DebriefPhase operation={op({ aarSummary: undefined, debriefLocksAt: null, activeEndTime: iso(NOW - 2 * DAY), debrief: { locksAt: null, locked: false, logged: false, vouched: false, facts: emptyLogFacts, whoFlew: [], neverSeated: [] } })} />);
        const what = screen.getByTestId('debrief-what-happened');
        expect(what).toHaveTextContent('The operation ran for 1h 58m. 2 of 3 phases were completed.');
        expect(screen.getByTestId('debrief-phase')).not.toHaveTextContent(/Nobody took a seat|never took a seat/i);
        expect(screen.getAllByText(DEBRIEF_COPY.seatsNotLogged).length).toBeGreaterThanOrEqual(1);
    });

    it('live across the upgrade (lock stamped, seats held, an empty log): "not logged", no never-seated rows or chips', () => {
        const heldSlots = [{ id: 70, operationId: 'op-1', label: 'Lead', capacity: 1, sortOrder: 0, assignments: [{ id: 1, slotId: 70, operationId: 'op-1', userId: 2, status: 'assigned' }] }] as unknown as HydratedOperation['shipSlots'];
        render(<DebriefPhase operation={op({
            aarSummary: emptyLogFacts.paragraph, shipSlots: heldSlots,
            debrief: { locksAt: iso(CLOSED + 14 * DAY), locked: false, logged: false, vouched: false, facts: emptyLogFacts, whoFlew: [], neverSeated: [1, 2, 6, 7].map((userId) => ({ userId, rosterMinutes: 118 })) },
        })} />);
        expect(screen.getByTestId('debrief-phase')).not.toHaveTextContent(/Nobody took a seat|never took a seat/i);
        expect(within(screen.getByTestId('debrief-who-flew')).getByText(DEBRIEF_COPY.seatsNotLogged)).toBeInTheDocument();
        expect(screen.getByTestId('debrief-headline')).not.toHaveTextContent(/took a seat/);
    });

    it('Live across the upgrade, its pre-015 sitters all unseated before the close (a log of releases only, nobody holding a seat): "not logged", never "0 took a seat" or a never-seated list', () => {
        // The server sends the run-and-phases paragraph when its log does not vouch (lib/db/opDebrief.ts).
        const unvouched = { ...emptyLogFacts, paragraph: 'The operation ran for 1h 58m. 2 of 3 phases were completed.' };
        render(<DebriefPhase operation={op({
            aarSummary: undefined, shipSlots: [],
            debrief: { locksAt: iso(CLOSED + 14 * DAY), locked: false, logged: false, vouched: false, facts: unvouched, whoFlew: [], neverSeated: [1, 2, 6, 7].map((userId) => ({ userId, rosterMinutes: 118 })) },
        })} />);
        expect(screen.getByTestId('debrief-phase')).not.toHaveTextContent(/Nobody took a seat|never took a seat/i);
        expect(within(screen.getByTestId('debrief-who-flew')).getByText(DEBRIEF_COPY.seatsNotLogged)).toBeInTheDocument();
        expect(screen.getByTestId('debrief-headline')).not.toHaveTextContent(/took a seat/);
        expect(within(screen.getByTestId('debrief-facts')).getAllByText('·').length).toBe(2);
    });
});

describe('review: the picked chips lead, and a tap moves its chip at once', () => {
    const twoNotes = () => op({
        log: [
            { id: 11, entryType: 'NOTE', logEntry: 'Ready call cleared in 35s', createdAt: iso(CLOSED - 100 * MIN) },
            { id: 13, entryType: 'NOTE', logEntry: 'Medical held station under fire', createdAt: iso(CLOSED - 90 * MIN) },
        ],
    });
    const order = (category: string) => within(screen.getByTestId(`debrief-picks-${category}`)).getAllByTestId('debrief-chip').map((li) => li.textContent);

    it('a picked chip is drawn before the ones not picked', () => {
        const picked = twoNotes();
        picked.aarEntries = [...(picked.aarEntries ?? []), { id: 50, operationId: 'op-1', authorId: 1, category: AARCategory.Sustain, content: 'Medical held station under fire', upvotes: 0, createdAt: iso(CLOSED) }];
        render(<DebriefPhase operation={picked} />);
        expect(order('sustain')).toEqual(['Medical held station under fire', 'Ready call cleared in 35s']);
    });

    it('tapped, it is picked and first before the write lands; refused, it goes back and says why', async () => {
        let refuse: (e: Error) => void = () => undefined;
        h.ops.addContribution.mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = reject; }));
        render(<DebriefPhase operation={twoNotes()} />);
        expect(order('sustain')).toEqual(['Ready call cleared in 35s', 'Medical held station under fire']);
        act(() => { fireEvent.click(screen.getByRole('button', { name: 'Medical held station under fire' })); });
        expect(order('sustain')).toEqual(['Medical held station under fire', 'Ready call cleared in 35s']);
        expect(screen.getByRole('button', { name: 'Medical held station under fire' })).toHaveAttribute('aria-pressed', 'true');
        expect(h.ops.addContribution).toHaveBeenCalledWith('op-1', { category: 'sustain', content: 'Medical held station under fire' });
        await act(async () => { refuse(new Error('The debrief locked on 3 Oct. (ref: 1)')); });
        expect(order('sustain')).toEqual(['Ready call cleared in 35s', 'Medical held station under fire']);
        expect(screen.getByRole('button', { name: 'Medical held station under fire' })).toHaveAttribute('aria-pressed', 'false');
        expect(h.addToast).toHaveBeenCalledWith('Not saved', null, '', expect.objectContaining({ description: 'The debrief locked on 3 Oct.' }));
    });

    it('a pick the server took stays picked until the read lands, and a second tap takes back the entry it made', async () => {
        h.ops.addContribution.mockResolvedValueOnce({ id: 77 });
        render(<DebriefPhase operation={twoNotes()} />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Medical held station under fire' })); });
        expect(screen.getByRole('button', { name: 'Medical held station under fire' })).toHaveAttribute('aria-pressed', 'true');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Medical held station under fire' })); });
        expect(h.ops.deleteContribution).toHaveBeenCalledWith('op-1', 77);
        expect(order('sustain')).toEqual(['Ready call cleared in 35s', 'Medical held station under fire']);
    });
});

describe('review: the contributions read in 9g\'s words', () => {
    it('"Any participant can add an observation until the debrief locks. Two have."', () => {
        render(<DebriefPhase operation={op()} />);
        expect(screen.getByTestId('contributions-lead')).toHaveTextContent(/^Any participant can add an observation until the debrief locks\. Two have\.$/);
    });

    it('none read: the count is not said', () => {
        render(<DebriefPhase operation={op({ aarEntries: [] })} />);
        expect(screen.getByTestId('contributions-lead')).toHaveTextContent(/^Any participant can add an observation until the debrief locks\.$/);
    });
});

describe('who flew: a glance in the rail, the whole list in the wide column (2026-10-06)', () => {
    const flyers = [1, 2, 7, 9, 11, 12, 13].map((userId) => ({ userId, seat: 'Lead', element: 'Escort', minutes: 118, late: false }));
    const late = { userId: 14, seat: 'Wing', element: 'Escort', minutes: 84, late: true };
    const nine = () => op({ debrief: { ...op().debrief!, whoFlew: [...flyers.slice(0, 3), late, ...flyers.slice(3)], neverSeated: [{ userId: 6, rosterMinutes: 38 }] } });
    const panel = () => within(screen.getByTestId('debrief-who-flew'));
    const ids = () => panel().getAllByTestId(/^who-flew-\d+$/).map((li) => li.getAttribute('data-testid'));

    it('the rail folds to six as drawn (the seatless and the late kept in view), one number on the card, then "All 9"', () => {
        render(<DebriefPhase operation={nine()} />);
        expect(screen.getByTestId('debrief-who-flew')).toHaveAttribute('data-mode', 'glance');
        expect(ids()).toEqual(['who-flew-6', 'who-flew-1', 'who-flew-2', 'who-flew-7', 'who-flew-9', 'who-flew-14']);
        expect(panel().getByText('9 · 8 took a seat')).toBeInTheDocument();
        expect(panel().queryByRole('search')).toBeNull();
        expect(panel().queryByRole('navigation', { name: 'Who flew pages' })).toBeNull();
        expect(panel().getByRole('button', { name: 'All 9 →' })).toBeInTheDocument();
    });

    it('"All 9" opens the whole list in the wide column with the bar and the Pager; Show fewer folds it back and returns the focus', () => {
        render(<DebriefPhase operation={nine()} />);
        fireEvent.click(panel().getByRole('button', { name: 'All 9 →' }));
        const whole = screen.getByTestId('debrief-who-flew');
        expect(whole).toHaveAttribute('data-mode', 'all');
        // The wide column, not the rail: the rail holds the contributions alone now.
        expect(within(screen.getByRole('complementary', { name: 'Who flew and contributions' })).queryByTestId('debrief-who-flew')).toBeNull();
        expect(document.activeElement).toBe(whole);
        expect(ids()).toEqual(['who-flew-6', 'who-flew-1', 'who-flew-2', 'who-flew-7', 'who-flew-9', 'who-flew-11', 'who-flew-12', 'who-flew-13', 'who-flew-14']);
        expect(panel().getByRole('navigation', { name: 'Who flew pages' })).toHaveTextContent('9 members');
        fireEvent.click(panel().getByRole('button', { name: 'Joined late 1' }));
        expect(ids()).toEqual(['who-flew-14']);
        fireEvent.click(panel().getByRole('button', { name: 'No seat 1' }));
        expect(ids()).toEqual(['who-flew-6']);
        fireEvent.click(panel().getByRole('button', { name: /^Everyone/ }));
        expect(ids()).toHaveLength(9);
        fireEvent.click(panel().getByRole('button', { name: 'Show fewer' }));
        expect(screen.getByTestId('debrief-who-flew')).toHaveAttribute('data-mode', 'glance');
        expect(document.activeElement).toBe(panel().getByRole('button', { name: 'All 9 →' }));
    });

    it('a search that names nobody in a group keeps that group on the quick row (counted 0), so typing never takes the row away', () => {
        const many = [...flyers, ...[20, 21, 22, 23, 24, 25].map((userId) => ({ userId, seat: 'Wing', element: 'Escort', minutes: 118, late: false }))];
        const named = (id: number, name: string) => participant(id, name);
        render(<DebriefPhase operation={op({
            participants: [...op().participants, ...[9, 11, 12, 13, 14, 20, 21, 22, 23, 24, 25].map((id) => named(id, `Crew ${id}`))],
            debrief: { ...op().debrief!, whoFlew: [...many, late], neverSeated: [{ userId: 6, rosterMinutes: 38 }] },
        })} />);
        fireEvent.click(panel().getByRole('button', { name: /^All \d+ →$/ }));
        fireEvent.change(panel().getByRole('searchbox', { name: 'Find who flew' }), { target: { value: 'crew 2' } });
        expect(panel().getByRole('button', { name: 'No seat 0' })).toBeInTheDocument();
        expect(panel().getByRole('button', { name: 'Joined late 0' })).toBeInTheDocument();
    });
});

describe('the layout: the rail reaches the page header', () => {
    // "The right sidebar column doesn't reach the page hero/header; 'No aUEC tracked · nothing to pay' breaks it, and so
    // does the debrief locked bar." Both were drawn across the page above the two columns, pushing the rail down.
    it('the top line, the no-money mark and the locked bar open the main column; nothing sits above the two columns', () => {
        const lockedAt = CLOSED - 60 * MIN;
        render(<DebriefPhase operation={op({ tracksUec: false, totalUec: 0, totalCosts: 0, debriefLocksAt: iso(lockedAt), debrief: { ...op().debrief!, locked: true, locksAt: iso(lockedAt) } })} />);
        const phase = screen.getByTestId('debrief-phase');
        const columns = screen.getByTestId('debrief-columns');
        const main = screen.getByTestId('debrief-main');
        const rail = screen.getByRole('complementary', { name: 'Who flew and contributions' });
        // The two columns are all the phase draws: the rail starts level with the main column, straight under the tabs.
        expect(Array.from(phase.children)).toEqual([columns]);
        expect(Array.from(columns.children)).toEqual([main, rail]);
        // The line (headline and "No aUEC tracked · nothing to pay"), then the locked bar, lead the main column.
        const mark = screen.getByTestId('debrief-nothing-to-pay');
        expect(mark).toHaveTextContent(DEBRIEF_COPY.noUecTracked);
        const top = screen.getByTestId('debrief-top');
        expect(top).toContainElement(screen.getByTestId('debrief-headline'));
        expect(top).toContainElement(mark);
        expect(main.children[0]).toBe(top);
        expect(main.children[1]).toBe(screen.getByTestId('debrief-locked'));
        expect(rail).not.toContainElement(mark);
    });

    it('an open debrief that tracks aUEC: the line with its Ledger step leads the main column, and the rail is still level', () => {
        render(<DebriefPhase operation={op()} />);
        const main = screen.getByTestId('debrief-main');
        expect(Array.from(screen.getByTestId('debrief-phase').children)).toEqual([screen.getByTestId('debrief-columns')]);
        expect(main.children[0]).toBe(screen.getByTestId('debrief-top'));
        expect(screen.getByTestId('debrief-top')).toContainElement(screen.getByTestId('open-ledger'));
        expect(screen.queryByTestId('debrief-locked')).toBeNull();
    });
});
