import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import React from 'react';
import type { DutyShiftWire, User } from '../types';

// =============================================================================
// Duty as a shift: the pickers, the hero and the two counters
// =============================================================================
// Nobody may set another member's duty. The MemberPicker used to carry a per-row
// power button behind `allowDutyToggle`, passed by the three dispatch/op modals as
// `hasPermission('admin:user:update')` — a picker that brings somebody on duty is
// exactly the forbidden assertion, so the prop, the button and the hint are gone
// under EVERY permission set, not gated behind a stricter one.
//
// "On duty" is read from the shift board, not the roster flag: a live shift is `available`
// or `tasked` AND its clock has not run out; a `lapsed` row is on the board so Dispatch
// can see the clock ended it but is NOT on duty. The dual-written flag is NEVER consulted
// — the board reaches every dispatch-class viewer, so an empty shifts list means nobody is
// up (or the org does not run shifts), never "not loaded".
//
// The header owns the member's own control — the dashboard hero's staff duty button
// was a second copy that disagreed with it whenever the roster row and currentUser
// diverged. And the on-duty COUNT is the server's one reading: the two counters read
// `onDutyCount`, never `members.filter(isDuty)`.
//
// Every case here renders the real component against mocked hooks and asserts what
// the member sees. None of it scans source text.

const h = vi.hoisted(() => ({
    permissions: new Set<string>(),
    everyPermission: false,
    currentUser: { id: 5, name: 'Pilot Five', avatarUrl: '/a.png', reputation: 12, role: 'Member', isDuty: false, rank: { name: 'Ensign' } } as Record<string, unknown>,
    members: [] as User[],
    allUsers: [] as User[],
    shifts: [] as DutyShiftWire[],
    onDutyCount: 0,
    dutyMode: 'availability' as 'off' | 'availability',
    hydratedServiceRequests: [] as unknown[],
    addToast: vi.fn(),
    confirm: vi.fn(),
    dispatchMembers: vi.fn(),
    addResponder: vi.fn(),
    removeResponder: vi.fn(),
    setLeadResponder: vi.fn(),
    triageRequest: vi.fn(),
    adminAcceptAndAssignRequest: vi.fn(),
    refuseRequest: vi.fn(),
    addOperationParticipant: vi.fn(),
    refreshOperations: vi.fn(),
    /** operation:get_eligible_members' answer for "Add people" (who the server would put on the roster); null ⇒ unreadable. */
    eligible: null as unknown,
    rpcAction: vi.fn(),
}));

const hasPermission = (p: string) => h.everyPermission || h.permissions.has(p);

// A format hook that never touches the session: the hero prints a clock through it.
const fmt = Object.assign((iso?: string | null) => String(iso ?? ''), {
    date: (iso?: string | null) => String(iso ?? '').slice(0, 10),
    time: (iso?: string | null) => String(iso ?? '').slice(11, 16),
    prefs: { timezone: 'UTC', dateFormat: 'iso' },
});

vi.mock('../contexts/AuthContext', () => ({
    // No toggleDutyStatus here on purpose: it is gone from useAuth(), and a
    // surface that still reached for it would throw the moment it was pressed.
    useAuth: () => ({ currentUser: h.currentUser, hasPermission, logout: vi.fn() }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        members: h.members,
        allUsers: h.allUsers,
        units: [],
        ranks: [],
        shifts: h.shifts,
        dutyMode: h.dutyMode,
        onDutyCount: h.onDutyCount,
        myShift: h.shifts.find(s => s.userId === (h.currentUser.id as number)) ?? null,
        shiftFor: (userId: number) => h.shifts.find(s => s.userId === userId) ?? null,
        updateUserRecord: vi.fn(),
        promoteUserToMember: vi.fn(),
    }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        hydratedServiceRequests: h.hydratedServiceRequests,
        isFetching: {},
        rpcAction: h.rpcAction,
        refreshMainState: vi.fn(),
        refreshOperations: h.refreshOperations,
    }),
}));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({
        dispatchMembers: h.dispatchMembers,
        addResponder: h.addResponder,
        removeResponder: h.removeResponder,
        setLeadResponder: h.setLeadResponder,
        triageRequest: h.triageRequest,
        adminAcceptAndAssignRequest: h.adminAcceptAndAssignRequest,
        refuseRequest: h.refuseRequest,
    }),
}));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({ operations: [], addOperationParticipant: h.addOperationParticipant }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ editingServiceType: null, viewRequestDetails: vi.fn() }),
}));
// The band reads the org's name and banner (nothing else in this file reads the config).
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Lyra Org', iconUrl: '' }, publicPageConfig: {} }) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: [] }) }));
vi.mock('../contexts/IntelContext', () => ({ useIntel: () => ({ intelTargetIndex: new Map() }) }));
// The strip's OPEN QUEUE stat asks the view gate; the gate reads the same permission set.
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission, isClient: false, features: {}, governmentsEnabled: false }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({
        openAdjustReputationModal: vi.fn(), openReputationHistoryModal: vi.fn(),
        openAwardSingleCertModal: vi.fn(), openAwardSingleCommendModal: vi.fn(), openAddConductEntryModal: vi.fn(),
    }),
}));
// The admin console's tabs are lazy and beside the point here; the overview tab pulls
// recharts, so it is stubbed rather than loaded.

import MemberPicker from '../components/shared/MemberPicker';
import { MemberChipRosterContext } from '../components/shared/ui/surface/memberChipRoster';
import DispatchModal from '../components/modals/DispatchModal';
import AddResponderModal from '../components/modals/AddResponderModal';
import TriageRequestModal from '../components/modals/TriageRequestModal';
import HomeStrip from '../components/views/home/HomeStrip';
import ClientRecord from '../components/views/admin/console/people/ClientRecord';

// --- fixtures -------------------------------------------------------------------

const member = (id: number, name: string, isDuty: boolean, extra: Partial<User> = {}): User => ({
    id,
    name,
    rsiHandle: name.toLowerCase().replace(/\s+/g, '_'),
    avatarUrl: '/a.png',
    isDuty,
    role: 'Member',
    reputation: 50,
    rank: { id: 1, name: 'Ensign', sortOrder: 1 },
    specializations: [],
    ...extra,
} as unknown as User);

// The clocks are relative to the run: the surfaces read the shift against their own `now`,
// so a live fixture must actually be live and a lapsed one actually past.
const STARTED = new Date(Date.now() - 60 * 60 * 1000).toISOString();
const LIVE_END = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
/** A shift the server still calls available, whose clock ran out five minutes ago. */
const PAST_END = new Date(Date.now() - 5 * 60 * 1000).toISOString();

/** A wire row as the `duty` subset returns it — state already computed server-side. */
const shift = (userId: number, state: DutyShiftWire['state'], capability: string | null = null, endsAt: string = state === 'lapsed' ? PAST_END : LIVE_END): DutyShiftWire => ({
    id: `shift-${userId}`,
    userId,
    capability,
    startedAt: STARTED,
    endsAt,
    toppedUpAt: null,
    endedAt: state === 'lapsed' ? endsAt : null,
    endedReason: state === 'lapsed' ? 'expired' : null,
    clearedBy: null,
    state,
});

const request = {
    id: 'SR-A1B2C3',
    serviceType: 'Medical',
    status: 'Submitted',
    urgency: 'Medium',
    assignedMembers: [],
    assignedMemberIds: [],
    leadResponderId: undefined,
} as never;

/** The four-member board every split case reads: the flag and the shift DISAGREE on purpose. */
const seedDisagreeingBoard = () => {
    h.members = [
        member(1, 'Ada Available', false), // flag off, shift live      → ON duty
        member(2, 'Bob Lapsed', true), // flag on,  shift lapsed    → OFF duty (the clock ended it)
        member(3, 'Cal Flagged', true), // flag on,  no row          → OFF duty (the board is known)
        member(4, 'Dee Tasked', false), // flag off, shift tasked    → ON duty (on a job, still up)
    ];
    h.shifts = [shift(1, 'available', 'Medical'), shift(2, 'lapsed', 'Escort'), shift(4, 'tasked', 'Search & Rescue')];
};

/**
 * Every shape the removed control had: the OffDutyRow's "Bring on" button, the
 * MemberRow's "Toggle duty (set off duty)" button, and the power icon both carried.
 * The off-duty EXPANDER is not a duty control (it reveals rows) and is not matched.
 */
const powerButtons = () => [
    ...screen.queryAllByRole('button', { name: /bring on/i }),
    ...screen.queryAllByRole('button', { name: /toggle duty/i }),
    ...screen.queryAllByTitle(/bring on duty|toggle duty|go on duty|go off duty/i),
    ...Array.from(document.querySelectorAll('.fa-power-off')),
];

const onDutyNames = () => screen.getAllByRole('option').map(o => o.textContent ?? '');

/** Expand the off-duty section and search for `term` so its rows actually render. */
const revealOffDuty = async (term: string) => {
    fireEvent.click(screen.getByRole('button', { name: /off duty \(/i }));
    fireEvent.change(screen.getByPlaceholderText(/search by name/i), { target: { value: term } });
    await waitFor(() => expect(screen.getByText(new RegExp(term, 'i'))).toBeInTheDocument());
};

beforeEach(() => {
    h.permissions = new Set();
    h.everyPermission = false;
    h.currentUser = { id: 5, name: 'Pilot Five', avatarUrl: '/a.png', reputation: 12, role: 'Member', isDuty: false, rank: { name: 'Ensign' } };
    h.members = [];
    h.allUsers = [];
    h.shifts = [];
    h.onDutyCount = 0;
    h.dutyMode = 'availability';
    h.hydratedServiceRequests = [];
    vi.clearAllMocks();
    // Everyone the board shows may be added unless a test says otherwise.
    h.eligible = { seat: [1, 2, 3, 4], deputy: [1, 2, 3, 4], saturated: false };
    h.rpcAction.mockImplementation(async (action: string) => (action === 'operation:get_eligible_members' ? h.eligible : null));
});
afterEach(cleanup);

// =============================================================================
// MemberPicker — no power button under any permission set
// =============================================================================

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/**
 * Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app, so a chip drawn without a link is
 * the call site's or the gate's doing, never the shell's absence.
 */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;

describe('MemberPicker never offers to bring anybody on duty', () => {
    const permissionSets: Array<{ label: string; perms: string[]; every?: boolean }> = [
        { label: 'no permissions', perms: [] },
        { label: 'admin:user:update (the old gate)', perms: ['admin:user:update'] },
        { label: 'a dispatcher with the admin gate', perms: ['admin:user:update', 'user:toggle_duty', 'request:dispatch', 'request:manage_responders'] },
        { label: 'every permission', perms: [], every: true },
    ];

    for (const set of permissionSets) {
        it(`renders no power button on any on-duty or off-duty row — ${set.label}`, async () => {
            h.permissions = new Set(set.perms);
            h.everyPermission = !!set.every;
            seedDisagreeingBoard();
            render(<MemberPicker assignedIds={new Set()} onToggle={async () => {}} />);

            expect(screen.getAllByRole('option').length).toBeGreaterThan(0);
            await revealOffDuty('Bob');
            expect(screen.getByText('Bob Lapsed')).toBeInTheDocument();

            expect(powerButtons()).toHaveLength(0);
            expect(screen.queryByText(/to bring on duty/i)).toBeNull();
        });
    }

    it('the three modals that used to pass allowDutyToggle render the picker without one, even for an admin', async () => {
        h.everyPermission = true;
        seedDisagreeingBoard();

        render(<DispatchModal isOpen onClose={() => {}} request={request} />);
        expect(screen.getAllByRole('option').length).toBeGreaterThan(0);
        // Dispatch offers who can go NOW — no off-duty expander at all.
        expect(screen.queryByRole('button', { name: /off duty \(/i })).toBeNull();
        expect(powerButtons()).toHaveLength(0);
        cleanup();

        render(<AddResponderModal isOpen onClose={() => {}} request={request} />);
        expect(screen.getAllByRole('option').length).toBeGreaterThan(0);
        await revealOffDuty('Cal');
        expect(powerButtons()).toHaveLength(0);
    });

    it('a row click still toggles ASSIGNMENT — the picker lost the duty control, not its job', async () => {
        seedDisagreeingBoard();
        const onToggle = vi.fn(async () => {});
        render(<MemberPicker assignedIds={new Set([4])} onToggle={onToggle} />);

        fireEvent.click(screen.getByRole('option', { name: /Ada Available/i }));
        fireEvent.click(screen.getByRole('option', { name: /Dee Tasked/i }));
        await waitFor(() => expect(onToggle).toHaveBeenCalledTimes(2));
        expect(onToggle).toHaveBeenNthCalledWith(1, 1, false);
        expect(onToggle).toHaveBeenNthCalledWith(2, 4, true);
    });
});

// =============================================================================
// MemberPicker — the split follows the shift board, not the flag
// =============================================================================

describe('MemberPicker splits on-duty from off-duty by the LIVE shift', () => {
    it('lists available and tasked shifts as on duty; a lapsed row and a bare flag are off', async () => {
        seedDisagreeingBoard();
        render(<MemberPicker assignedIds={new Set()} onToggle={async () => {}} />);

        const names = onDutyNames();
        expect(names.some(n => n.includes('Ada Available'))).toBe(true);
        expect(names.some(n => n.includes('Dee Tasked'))).toBe(true);
        expect(names.some(n => n.includes('Bob Lapsed'))).toBe(false);
        expect(names.some(n => n.includes('Cal Flagged'))).toBe(false);
        expect(screen.getByText(/2 on duty/i)).toBeInTheDocument();

        // The expander counts the same two the flag would have called on duty.
        expect(screen.getByRole('button', { name: /off duty \(2\)/i })).toBeInTheDocument();
        await revealOffDuty('Lapsed');
        expect(screen.getByText('Bob Lapsed')).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: /Bob Lapsed/i })).toBeNull();
    });

    it('never falls back to the roster flag: an empty board means nobody is up, so a flagged member is OFF', () => {
        // The board reaches every dispatch-class viewer; `shifts: []` is the reading (nobody
        // up, or the org does not run shifts), never "not loaded". Two flags say on duty.
        seedDisagreeingBoard();
        h.shifts = [];
        render(<MemberPicker assignedIds={new Set()} onToggle={async () => {}} />);

        expect(screen.queryAllByRole('option')).toEqual([]);
        expect(screen.getByText(/0 on duty/i)).toBeInTheDocument();
        expect(screen.getByText('No members are currently on duty.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /off duty \(4\)/i })).toBeInTheDocument();
    });

    it('reads the clock: a row the server sent as available whose endsAt has passed is OFF before any refetch', async () => {
        h.members = [member(1, 'Ada Available', true), member(7, 'Gus Up', false)];
        h.shifts = [shift(1, 'available', 'Medical', PAST_END), shift(7, 'available')];
        render(<MemberPicker assignedIds={new Set()} onToggle={async () => {}} />);

        const names = onDutyNames();
        expect(names).toHaveLength(1);
        expect(names[0]).toContain('Gus Up');
        expect(screen.getByRole('button', { name: /off duty \(1\)/i })).toBeInTheDocument();
        await revealOffDuty('Ada');
        expect(screen.getByText('Ada Available')).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: /Ada Available/i })).toBeNull();
    });

    it('once ANY shift is known the flag is never consulted — a flagged member without a row is off', () => {
        h.members = [member(3, 'Cal Flagged', true), member(7, 'Gus Up', true)];
        h.shifts = [shift(7, 'available')];
        render(<MemberPicker assignedIds={new Set()} onToggle={async () => {}} />);

        const names = onDutyNames();
        expect(names).toHaveLength(1);
        expect(names[0]).toContain('Gus Up');
        expect(screen.getByRole('button', { name: /off duty \(1\)/i })).toBeInTheDocument();
    });

    it('every picker searches the shown name and the RSI handle only, never a rank or a specialty', async () => {
        // "Search needs to search names": a "J" found a Major (his rank) or a Jump pilot (his specialty) in the crew and dispatch pickers.
        const major = { id: 7, name: 'Major', sortOrder: 1 };
        h.members = [
            member(1, 'Ryker', false, { rank: major, specializations: [{ id: 1, name: 'Jump pilot' }] } as Partial<User>),
            member(2, 'Jenna', false),
            member(3, 'Kat', false, { rsiHandle: 'JaxKat' }),
        ];
        h.allUsers = h.members;
        h.shifts = [];
        render(<MemberPicker assignedIds={new Set()} onToggle={async () => {}} groupByDuty={false} />);
        expect(screen.getAllByRole('option')).toHaveLength(3);
        fireEvent.change(screen.getByPlaceholderText('Search by name or handle…'), { target: { value: 'j' } });
        await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
        const shown = onDutyNames();
        expect(shown.some(n => n.includes('Jenna'))).toBe(true);
        expect(shown.some(n => n.includes('Kat'))).toBe(true);
        expect(shown.some(n => n.includes('Ryker'))).toBe(false);
        fireEvent.change(screen.getByPlaceholderText('Search by name or handle…'), { target: { value: 'major' } });
        await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0));
    });

    it('a flat picker (groupByDuty={false}) lists everybody regardless of shift, with no expander', () => {
        seedDisagreeingBoard();
        render(<MemberPicker assignedIds={new Set()} onToggle={async () => {}} groupByDuty={false} />);
        expect(screen.getAllByRole('option')).toHaveLength(4);
        expect(screen.queryByRole('button', { name: /off duty \(/i })).toBeNull();
        // Duty is not the axis here: no row draws a pip.
        expect(document.querySelector('[data-pip]')).toBeNull();
    });

    // The person in a picker row is the member chip. The pip is the LIVE shift's word; the chip is
    // never a link inside an option (the row's click is the assignment), even for a viewer who
    // could open the record, on a roster that knows everybody.
    it('draws each on-duty row\'s person as the chip with the shift\'s pip, and no link inside the option', () => {
        seedDisagreeingBoard();
        h.everyPermission = true; // a viewer who could open every record
        render(
            <MemberChipRosterContext value={{ byId: new Map(h.members.map(m => [m.id, m] as const)), shiftFor: (id: number) => h.shifts.find(s => s.userId === id) ?? null, shiftsVisible: true, clientRoleId: null, prefs: {} }}>
                <MemberPicker assignedIds={new Set()} onToggle={async () => {}} />
            </MemberChipRosterContext>,
        );
        const ada = screen.getByRole('option', { name: /Ada Available/i });
        const dee = screen.getByRole('option', { name: /Dee Tasked/i });
        expect(ada.querySelector('[data-member-chip="row"]')).not.toBeNull();
        expect(ada.querySelector('[data-pip]')?.getAttribute('data-pip')).toBe('Available');
        expect(dee.querySelector('[data-pip]')?.getAttribute('data-pip')).toBe('Tasked');
        expect(screen.queryAllByRole('link')).toEqual([]);
    });
});

// =============================================================================
// TriageRequestModal — only live shifts, available first, with the capability
// =============================================================================

describe('TriageRequestModal offers only members with a LIVE shift', () => {
    // The label has no htmlFor, so the select is found through its placeholder option.
    const assignmentSelect = (): HTMLSelectElement => {
        const select = screen.getByText('- Triage for General Pickup -').closest('select');
        if (!select) throw new Error('assignment select not rendered');
        return select;
    };
    const assignmentOptions = () =>
        Array.from(assignmentSelect().options).slice(1).map(o => ({ value: o.value, text: o.textContent ?? '' }));

    it('lists available then tasked with the declared capability; lapsed rows and bare flags are absent', () => {
        h.members = [
            member(1, 'Zed Available', false),
            member(2, 'Aaron Tasked', false),
            member(3, 'Lars Lapsed', true),
            member(4, 'Finn Flagged', true),
            member(5, 'Mia Plain', false),
        ];
        h.shifts = [
            shift(2, 'tasked', 'Escort'),
            shift(3, 'lapsed', 'Medical'),
            shift(1, 'available', 'Medical'),
            shift(5, 'available', null),
        ];
        render(<TriageRequestModal isOpen onClose={() => {}} request={request} />);

        expect(assignmentOptions()).toEqual([
            { value: '5', text: 'Mia Plain · On duty' },
            { value: '1', text: 'Zed Available · Medical' },
            { value: '2', text: 'Aaron Tasked · Escort' },
        ]);
    });

    it('offers nobody when no shift is live, even if the roster flag says otherwise', () => {
        h.members = [member(4, 'Finn Flagged', true), member(3, 'Lars Lapsed', true)];
        h.shifts = [shift(3, 'lapsed', 'Medical')];
        render(<TriageRequestModal isOpen onClose={() => {}} request={request} />);
        expect(assignmentOptions()).toEqual([]);
    });

    it('reads the clock: a row the server sent as available whose endsAt has passed is excluded before any refetch', () => {
        h.members = [member(1, 'Zed Available', false), member(6, 'Old Row', true)];
        h.shifts = [shift(1, 'available', 'Medical'), shift(6, 'available', 'Salvage', PAST_END)];
        render(<TriageRequestModal isOpen onClose={() => {}} request={request} />);
        expect(assignmentOptions()).toEqual([{ value: '1', text: 'Zed Available · Medical' }]);
    });

    it('assigns the chosen live member as lead through the existing path', async () => {
        h.members = [member(1, 'Zed Available', false)];
        h.shifts = [shift(1, 'available', 'Medical')];
        h.adminAcceptAndAssignRequest.mockResolvedValue(undefined);
        render(<TriageRequestModal isOpen onClose={() => {}} request={request} />);

        fireEvent.change(assignmentSelect(), { target: { value: '1' } });
        fireEvent.click(screen.getByRole('button', { name: /assign lead/i }));
        await waitFor(() => expect(h.adminAcceptAndAssignRequest).toHaveBeenCalledWith('SR-A1B2C3', 1, '', 'Medium'));
    });
});

// =============================================================================
// The band — the header owns the control
// =============================================================================

const stripProps = { now: Date.now() };

describe('the band carries no duty control', () => {
    it('renders no button on or off duty; the duty state reads the shift, never the flag', () => {
        h.currentUser = { ...h.currentUser, isDuty: true, rank: { name: 'Ensign' }, unit: { name: 'Alpha' } };
        h.shifts = [shift(5, 'available', 'Medical')];
        render(<HomeStrip {...stripProps} />);
        expect(screen.queryAllByRole('button')).toHaveLength(0);
        expect(screen.queryByTitle(/duty/i)).toBeNull();
        // A live shift is "on duty".
        expect(screen.getByTestId('band-duty-state')).toHaveTextContent(/^On duty until/);
        cleanup();

        h.currentUser = { ...h.currentUser, isDuty: true };
        h.shifts = [];
        render(<HomeStrip {...stripProps} />);
        expect(screen.queryAllByRole('button')).toHaveLength(0);
        // The flag alone never makes the band claim a shift.
        expect(screen.getByTestId('band-duty-state')).toHaveTextContent('No shift set');
        expect(screen.queryByTestId('duty-pulse')).toBeNull();
    });

    // The band is the MEMBER home's and never says "standing" about anyone's reputation.
    it('renders no duty button for a viewer with no shift either, and no reputation line', () => {
        render(<HomeStrip {...stripProps} />);
        expect(screen.queryAllByRole('button')).toHaveLength(0);
        expect(screen.queryByRole('button', { name: /duty/i })).toBeNull();
        expect(screen.queryByText(/Reputation/i)).toBeNull();
        expect(screen.queryByText(/standing/i)).toBeNull();
    });
});

// =============================================================================
// The two counters read the one reading
// =============================================================================

describe('the on-duty counters read onDutyCount, never the roster flag', () => {
    // Three flagged members on the roster versus a server reading of seven: a counter
    // that filtered the flag would print 3.
    const seedDisagreeingCount = () => {
        h.members = [member(1, 'A', true), member(2, 'B', true), member(3, 'C', true), member(4, 'D', false)];
        h.allUsers = [...h.members, member(9, 'Client Nine', true, { role: 'Client' } as Partial<User>)];
        h.onDutyCount = 7;
    };

    // The band's live line carries the reading.
    it('the band shows the server count in its live line', () => {
        seedDisagreeingCount();
        render(<HomeStrip {...stripProps} />);
        const line = screen.getByTestId('band-live');
        expect(line).toHaveTextContent('7 on duty');
        expect(line).not.toHaveTextContent('3 on duty');
    });

    it('the band reads zero as nobody on duty even when the flag says otherwise', () => {
        seedDisagreeingCount();
        h.onDutyCount = 0;
        render(<HomeStrip {...stripProps} />);
        expect(screen.getByTestId('band-live')).toHaveTextContent('Nobody on duty');
        expect(screen.getByTestId('band-live')).not.toHaveTextContent('3');
    });

    it('the band says nothing of duty, not a zero, when the org does not run shifts', () => {
        seedDisagreeingCount();
        h.dutyMode = 'off';
        render(<HomeStrip {...stripProps} />);
        expect(screen.queryByTestId('band-live')).toBeNull();
        expect(screen.getByTestId('home-band')).not.toHaveTextContent(/duty|[037]/i);
    });
});

// =============================================================================
// ClientRecord — a Client cannot hold a shift
// =============================================================================

describe('ClientRecord has no Connected/Offline tile', () => {
    it('renders the standing and the account, and nothing built on the flag, whatever it says', () => {
        h.everyPermission = true;
        const client = member(42, 'Casey Client', true, { role: 'Client', reputation: 60, createdAt: '2026-01-01T00:00:00.000Z' } as Partial<User>);
        h.allUsers = [client];
        render(<ClientRecord client={client} />);

        expect(screen.queryByText(/connected/i)).toBeNull();
        expect(screen.queryByText(/offline/i)).toBeNull();
        expect(screen.queryByText(/on duty|off duty|available/i)).toBeNull();
        expect(screen.getByTestId('client-standing')).toHaveTextContent('Good standing');
        expect(screen.getByText('Requests filed')).toBeInTheDocument();
    });
});
