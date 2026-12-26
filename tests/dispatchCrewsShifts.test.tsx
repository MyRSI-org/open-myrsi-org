import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import React from 'react';
import type { DutyCover, DutyCoverSlot, DutyElementWire, DutyMode, DutyShiftWire, HydratedServiceRequest, User } from '../types';

// =============================================================================
// Dispatch's Crews and Shifts tabs. The REAL DispatchCenterView, its module header and the two tabs, over mocked contexts.
//   - Crews is a section only in Elements mode and above, for a request:dispatch holder off the Client ROLE ID (a role id not
//     known yet: none) while the board does not withhold the elements; Shifts only in Watches, for the keeper. A tab the
//     viewer may not open is not drawn, and an address to it draws the CAD;
//   - Crews lists the crews on duty in the kit's CrewCard with their members' chips, says an unread board with Try again,
//     and the officer's Stand down reaches `duty:stand_down_crew` only after the confirm (the lead's own on the crew they lead);
//   - the viewer's own acts (the header's CrewBranch): Form a crew and Join while on a live shift and in no crew, Leave while
//     crewed, and off duty a sentence and no control;
//   - Shifts draws the keeper's Rota and the Cover (Personnel's own two) behind a Rota | Cover strip, reading the cover; the Rota's
//     Remove reaches `removeWatch` only after its confirm, the Cover's Drop on the viewer's own slot reaches `dropWatch`, and a
//     week picked stays that week when the clock passes Monday 00:00 (held by its address, as Personnel holds it).
// =============================================================================

const LIVE_END = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
const STARTED = new Date(Date.now() - 60 * 60 * 1000).toISOString();

const shift = (id: string, userId: number): DutyShiftWire => ({
    id, userId, state: 'available', capability: null,
    startedAt: STARTED, endsAt: LIVE_END, toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null,
});
const member = (id: number, name: string): User => ({
    id, name, avatarUrl: `/${id}.png`, rsiHandle: name.toLowerCase(), role: 'Member', isDuty: true, permissions: [], createdAt: '',
} as unknown as User);
const seat = (shiftId: string, over: Partial<{ seat: 'pilot' | 'crew'; isLead: boolean }> = {}) => ({ shiftId, seat: 'crew' as const, isLead: false, ...over });
const crew = (over: Partial<DutyElementWire> = {}): DutyElementWire => ({
    id: 'el-r1', kind: 'crew', callsign: 'Rescue 1', capability: 'Medical',
    members: [seat('s-a', { seat: 'pilot', isLead: true }), seat('s-b')],
    state: 'free', standsDownAt: null, net: { name: 'MED-NET', heard: true } as DutyElementWire['net'], ...over,
});
const solo = (shiftId: string): DutyElementWire => ({
    id: `el-solo-${shiftId}`, kind: 'solo', callsign: null, capability: null, members: [seat(shiftId, { seat: 'pilot', isLead: true })],
    state: 'free', standsDownAt: null, net: null,
});

const VIEWER = 99;
const MY_SHIFT = shift('s-me', VIEWER);

const h = vi.hoisted(() => ({
    permissions: [] as string[],
    dutyMode: 'elements' as DutyMode,
    shifts: [] as DutyShiftWire[],
    allUsers: [] as User[],
    requests: [] as HydratedServiceRequest[],
    elements: [] as DutyElementWire[],
    elementsUnknown: false,
    elementsWithheld: false,
    clientRoleId: 1 as number | null,
    viewerRoleId: 3,
    myShift: null as DutyShiftWire | null,
    dispatchTab: null as string | null,
    switchDispatchTab: vi.fn(),
    refreshDuty: vi.fn(async () => {}),
    formCrew: vi.fn(async (_callsign: string): Promise<unknown> => undefined),
    joinCrew: vi.fn(async (_id: string): Promise<unknown> => undefined),
    leaveCrew: vi.fn(async (): Promise<unknown> => undefined),
    standDownCrew: vi.fn(async (_id: string): Promise<unknown> => undefined),
    standDownCrewAsOfficer: vi.fn(async (_id: string): Promise<unknown> => undefined),
    confirm: vi.fn(async (_opts: unknown) => true),
    addToast: vi.fn(),
    cover: null as unknown,
    watchCover: vi.fn((_w: string | null, _z: string) => () => {}),
    refreshCover: vi.fn(async () => {}),
    addWatches: vi.fn(async () => 0),
    repeatWatchWeek: vi.fn(async () => 0),
    removeWatch: vi.fn(async () => {}),
    claimWatch: vi.fn(async () => {}),
    dropWatch: vi.fn(async () => {}),
}));

vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: h.requests, rpcAction: vi.fn(async () => ({})), orgMeta: { features: {} }, refreshRequests: vi.fn(async () => {}) }),
    useCommsNets: () => ({ moveManyToNet: vi.fn(async () => []), callReach: vi.fn(), callNet: vi.fn() }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: h.allUsers,
        members: h.allUsers,
        ranks: [],
        units: [],
        dutyMode: h.dutyMode,
        onDutyCount: h.shifts.length,
        dutyUnknown: false,
        shiftsWithheld: false,
        refreshDuty: h.refreshDuty,
        shifts: h.shifts,
        myShift: h.myShift,
        myElement: h.myShift ? (h.elements.find((e) => e.members.some((m) => m.shiftId === h.myShift?.id)) ?? null) : null,
        shiftFor: (userId: number) => h.shifts.find((s) => s.userId === userId) ?? null,
        elements: h.elements,
        elementsUnknown: h.elementsUnknown,
        elementsWithheld: h.elementsWithheld,
        clientRoleId: h.clientRoleId,
        specializationTags: [],
        cover: h.cover,
        watchCover: h.watchCover,
        refreshCover: h.refreshCover,
        addWatches: h.addWatches,
        repeatWatchWeek: h.repeatWatchWeek,
        removeWatch: h.removeWatch,
        claimWatch: h.claimWatch,
        dropWatch: h.dropWatch,
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: [], starCommsConfig: {} }) }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return {
        useAuth: () => ({
            currentUser: { id: VIEWER, name: 'Dispatcher', role: 'Dispatcher', roleId: h.viewerRoleId },
            hasPermission: (p: string) => permissionSatisfied(h.permissions, p),
            bringOnDuty: vi.fn(), clearDuty: vi.fn(),
            formCrew: h.formCrew, joinCrew: h.joinCrew, leaveCrew: h.leaveCrew,
            standDownCrew: h.standDownCrew, standDownCrewAsOfficer: h.standDownCrewAsOfficer,
        }),
        useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' }, date: (iso: string) => iso.slice(0, 10) }),
    };
});
vi.mock('../contexts/RadioContext', () => ({
    useRadio: () => ({ nets: [], talkRoom: null, listenTo: vi.fn(), talkOn: vi.fn(), stopListening: vi.fn() }),
}));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({
        addResponder: vi.fn(async () => {}), taskElement: vi.fn(async () => {}),
        requestsMeta: { cap: 200, returned: 1, saturated: false, oldestIncludedAt: null, oldestIncludedId: null },
        requestCounts: null, requestCountsBehind: false, watchRequestCounts: vi.fn(() => () => {}),
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast: h.addToast, confirm: h.confirm, playSound: () => {}, volume: 50, setVolume: () => {} }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        viewRequestDetails: vi.fn(), viewMemberProfile: vi.fn(), openRequests: vi.fn(),
        dispatchTab: h.dispatchTab, switchDispatchTab: h.switchDispatchTab, isTogglingDuty: false,
    }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({ setIsCreateModalOpen: vi.fn(), setIsAdHocModalOpen: vi.fn() }),
}));
vi.mock('../components/views/operations/dispatch/MDTPanel', () => ({ default: () => null }));

const DispatchCenterView = (await import('../components/views/operations/DispatchCenterView')).default;
const { weekAddressOf } = await import('../components/views/personnel/duty/coverModel');
const { LEASE_TICK_MS } = await import('../components/shared/ui/surface/Lease');

const sectionRow = () => document.querySelector('[data-module-sections]') as HTMLElement;
const sections = () => within(sectionRow()).getAllByRole('button').map((b) => b.textContent?.trim() ?? '');
const hasSection = (name: string) => sections().some((s) => s.startsWith(name));
const openSection = (name: RegExp) => fireEvent.click(within(sectionRow()).getByRole('button', { name }));
const crewsTab = () => screen.getByTestId('dispatch-crews');
const crewCard = (id: string) => document.querySelector(`[data-testid="dispatch-crew"][data-element-id="${id}"]`) as HTMLElement;

// The cover's week is read at a fixed clock (a Wednesday), as tests/coverTakePaint.test.tsx reads it.
const WEEK_NOW = Date.parse('2026-11-25T10:00:00.000Z');
const at = (hours: number) => new Date(WEEK_NOW + hours * 3_600_000).toISOString();
const slot = (over: Partial<DutyCoverSlot> = {}): DutyCoverSlot => ({
    id: 'w-1', capability: 'Medical', startsAt: at(26), endsAt: at(30), holder: null, mine: false, gap: true, takeAt: at(-1), ...over,
});
const coverOf = (slots: DutyCoverSlot[]): DutyCover => ({
    mode: 'watches', timeZone: 'UTC', week: 0, startsAt: '2026-11-23T00:00:00.000Z', endsAt: '2026-11-30T00:00:00.000Z', slots,
    meta: { returned: slots.length, cap: 400, saturated: false } as never, gaps: slots.filter((s) => s.gap).length,
});

beforeEach(() => {
    vi.clearAllMocks();
    h.permissions = ['request:dispatch', 'user:toggle_duty'];
    h.dutyMode = 'elements';
    h.allUsers = [member(1, 'Ann'), member(2, 'Bob'), member(3, 'Cid'), member(VIEWER, 'Dispatcher')];
    h.shifts = [shift('s-a', 1), shift('s-b', 2), shift('s-c', 3)];
    h.elements = [crew(), crew({ id: 'el-s2', callsign: 'Salvage 2', state: 'tasked', members: [seat('s-c', { isLead: true })], hull: null })];
    h.elementsUnknown = false;
    h.elementsWithheld = false;
    h.clientRoleId = 1;
    h.viewerRoleId = 3;
    h.myShift = null;
    h.dispatchTab = null;
    h.requests = [{
        id: 'SR-ABC123', status: 'Accepted', urgency: 'Low', serviceType: 'Rescue', location: 'Yela', createdAt: new Date().toISOString(),
        assignedMembers: [], client: null, responderElements: [{ userId: 3, elementId: 'el-s2', callsign: 'Salvage 2' }],
    } as unknown as HydratedServiceRequest];
    h.cover = { week: weekAddressOf(0, 'UTC', WEEK_NOW), zone: 'UTC', state: 'ready', cover: coverOf([slot()]) };
    h.confirm.mockResolvedValue(true);
});
afterEach(() => cleanup());

describe('the tabs are drawn by the duty mode and the viewer, never greyed', () => {
    it('Availability: neither tab; Elements: Crews; Watches: Crews and Shifts', () => {
        h.dutyMode = 'availability';
        const { unmount } = render(<DispatchCenterView />);
        expect(hasSection('CAD board')).toBe(true);
        expect(hasSection('MDT lookup')).toBe(true);
        expect(hasSection('Crews')).toBe(false);
        expect(hasSection('Shifts')).toBe(false);
        unmount();

        h.dutyMode = 'elements';
        const second = render(<DispatchCenterView />);
        expect(hasSection('Crews')).toBe(true);
        expect(hasSection('Shifts')).toBe(false);
        second.unmount();

        h.dutyMode = 'watches';
        render(<DispatchCenterView />);
        expect(hasSection('Crews')).toBe(true);
        expect(hasSection('Shifts')).toBe(true);
    });

    it('a viewer on the Client role, or with the Client role not yet placed, gets neither', () => {
        h.dutyMode = 'watches';
        h.viewerRoleId = 1;
        const { unmount } = render(<DispatchCenterView />);
        expect(hasSection('Crews')).toBe(false);
        expect(hasSection('Shifts')).toBe(false);
        unmount();
        h.viewerRoleId = 3;
        h.clientRoleId = null;
        render(<DispatchCenterView />);
        expect(hasSection('Crews')).toBe(false);
        expect(hasSection('Shifts')).toBe(false);
    });

    it('elements the board withholds draw no Crews (the keeper keeps Shifts)', () => {
        h.dutyMode = 'watches';
        h.elementsWithheld = true;
        render(<DispatchCenterView />);
        expect(hasSection('Crews')).toBe(false);
        expect(hasSection('Shifts')).toBe(true);
    });

    it('an address to a tab the viewer may not open draws the CAD', () => {
        h.dutyMode = 'availability';
        h.dispatchTab = 'crews';
        const { unmount } = render(<DispatchCenterView />);
        expect(screen.queryByTestId('dispatch-crews')).toBeNull();
        expect(screen.getByRole('region', { name: 'Incidents' })).toBeInTheDocument();
        unmount();
        h.dutyMode = 'elements';
        h.dispatchTab = 'shifts';
        render(<DispatchCenterView />);
        expect(screen.queryByTestId('dispatch-shifts')).toBeNull();
        expect(screen.getByRole('region', { name: 'Incidents' })).toBeInTheDocument();
    });

    it('an address to a tab the viewer may open opens it; a section pressed switches the address', () => {
        h.dispatchTab = 'crews';
        const { unmount } = render(<DispatchCenterView />);
        expect(crewsTab()).toBeInTheDocument();
        expect(screen.queryByRole('region', { name: 'Incidents' })).toBeNull();
        unmount();
        h.dispatchTab = null;
        h.dutyMode = 'watches';
        render(<DispatchCenterView />);
        openSection(/^Shifts/);
        expect(h.switchDispatchTab).toHaveBeenLastCalledWith('shifts');
        expect(screen.getByTestId('dispatch-shifts')).toBeInTheDocument();
        openSection(/^Crews/);
        expect(h.switchDispatchTab).toHaveBeenLastCalledWith('crews');
        expect(crewsTab()).toBeInTheDocument();
    });
});

describe('Crews: the crews on duty', () => {
    beforeEach(() => { h.dispatchTab = 'crews'; });

    it('each crew in the kit\'s card with who is in it, the lead first; Free or Tasked in words, and where it is tasked', () => {
        render(<DispatchCenterView />);
        const rescue = crewCard('el-r1');
        expect(rescue.querySelector('[data-crew-card="crew"]')).toHaveTextContent('Rescue 1');
        expect(rescue.querySelector('[data-crew-facts]')).toHaveTextContent('2 crew · MED-NET');
        expect(rescue.querySelector('[data-crew-state]')).toHaveTextContent('Free');
        const people = within(within(rescue).getByTestId('dispatch-crew-members')).getAllByRole('listitem');
        expect(people.map((li) => li.textContent)).toEqual([expect.stringMatching(/Ann.*Lead · Pilot/), expect.stringMatching(/Bob.*Crew/)]);
        const salvage = crewCard('el-s2');
        expect(salvage.querySelector('[data-crew-state]')).toHaveTextContent('Tasked');
        expect(salvage.querySelector('[data-crew-facts]')).toHaveTextContent('No hull');
        expect(salvage.querySelector('[data-crew-facts]')).toHaveTextContent('REF-ABC123');
        // The callsign carries the capture marking, on the crew as on Your crew.
        expect(rescue).toHaveAttribute('data-capture', 'classified');
        expect(screen.getByRole('heading', { name: /Crews on duty/ })).toHaveTextContent('2');
    });

    it('none on duty is said in words', () => {
        h.elements = [solo('s-a')];
        render(<DispatchCenterView />);
        expect(crewsTab()).toHaveTextContent('No crews on duty');
        expect(screen.queryByTestId('dispatch-crew')).toBeNull();
    });

    it('elements the board could not read are said with Try again, and nothing is offered on a guess', async () => {
        h.elements = [];
        h.elementsUnknown = true;
        h.myShift = MY_SHIFT;
        h.shifts = [...h.shifts, MY_SHIFT];
        render(<DispatchCenterView />);
        expect(crewsTab()).toHaveTextContent('Crews couldn\'t be read.');
        expect(crewsTab()).not.toHaveTextContent('No crews on duty');
        expect(screen.queryByRole('button', { name: 'Form a crew' })).toBeNull();
        await act(async () => { fireEvent.click(within(crewsTab()).getByRole('button', { name: /Try again/ })); });
        expect(h.refreshDuty).toHaveBeenCalled();
    });

    it('Stand down asks first, then is the officer\'s act on that crew; a no sends nothing', async () => {
        render(<DispatchCenterView />);
        h.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent.click(within(crewCard('el-r1')).getByRole('button', { name: 'Stand down Rescue 1' })); });
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Stand down Rescue 1?', message: 'Everyone in it stays on duty and is told.' }));
        expect(h.standDownCrewAsOfficer).not.toHaveBeenCalled();
        await act(async () => { fireEvent.click(within(crewCard('el-r1')).getByRole('button', { name: 'Stand down Rescue 1' })); });
        expect(h.standDownCrewAsOfficer).toHaveBeenCalledTimes(1);
        expect(h.standDownCrewAsOfficer).toHaveBeenCalledWith('el-r1');
        expect(h.standDownCrew).not.toHaveBeenCalled();
    });

    it('a refused stand-down is a toast in the server\'s words', async () => {
        h.standDownCrewAsOfficer.mockRejectedValueOnce(new Error('That crew has already stood down.'));
        render(<DispatchCenterView />);
        await act(async () => { fireEvent.click(within(crewCard('el-r1')).getByRole('button', { name: 'Stand down Rescue 1' })); });
        expect(h.addToast).toHaveBeenCalledWith('The crew did not stand down', null, '', expect.objectContaining({ variant: 'error', description: 'That crew has already stood down.' }));
    });

    it('on the crew the viewer leads, Stand down is the lead\'s own act', async () => {
        h.myShift = MY_SHIFT;
        h.shifts = [...h.shifts, MY_SHIFT];
        h.elements = [crew({ members: [seat('s-me', { seat: 'pilot', isLead: true }), seat('s-b')] })];
        render(<DispatchCenterView />);
        await act(async () => { fireEvent.click(within(crewCard('el-r1')).getByRole('button', { name: 'Stand down Rescue 1' })); });
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'Everyone in it stays on duty.' }));
        expect(h.standDownCrew).toHaveBeenCalledWith('el-r1');
        expect(h.standDownCrewAsOfficer).not.toHaveBeenCalled();
    });
});

describe('Crews: the viewer\'s own crew acts (the header\'s CrewBranch)', () => {
    beforeEach(() => { h.dispatchTab = 'crews'; });

    it('off duty: said in words, and no Form a crew or Join is drawn', () => {
        render(<DispatchCenterView />);
        expect(screen.getByTestId('dispatch-crews-off-duty')).toHaveTextContent('Go on duty to form or join a crew.');
        expect(screen.queryByRole('button', { name: 'Form a crew' })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Join / })).toBeNull();
    });

    it('without the verb (user:toggle_duty) nothing of the own acts is drawn', () => {
        h.permissions = ['request:dispatch'];
        h.myShift = MY_SHIFT;
        h.shifts = [...h.shifts, MY_SHIFT];
        render(<DispatchCenterView />);
        expect(screen.queryByTestId('dispatch-own-crew')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Form a crew' })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Join / })).toBeNull();
        // The officer's act stays.
        expect(within(crewCard('el-r1')).getByRole('button', { name: 'Stand down Rescue 1' })).toBeInTheDocument();
    });

    it('on duty in no crew: Form a crew sends the callsign alone, and Join beside a crew sends its id', async () => {
        h.myShift = MY_SHIFT;
        h.shifts = [...h.shifts, MY_SHIFT];
        h.elements = [...h.elements, solo('s-me')];
        render(<DispatchCenterView />);
        expect(screen.queryByTestId('dispatch-crews-off-duty')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Form a crew' }));
        const form = screen.getByTestId('duty-form-crew');
        fireEvent.change(within(form).getByLabelText('Callsign'), { target: { value: 'Rescue 2' } });
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Go' })); });
        expect(h.formCrew).toHaveBeenCalledTimes(1);
        expect(h.formCrew).toHaveBeenCalledWith('Rescue 2');
        await act(async () => { fireEvent.click(within(crewCard('el-r1')).getByRole('button', { name: 'Join Rescue 1' })); });
        expect(h.joinCrew).toHaveBeenCalledWith('el-r1');
        // The crews are listed once, by the page: the branch draws no second list.
        expect(screen.getAllByRole('button', { name: /^Join / })).toHaveLength(2);
    });

    it('a refused form is a toast in the server\'s words, as the header says it', async () => {
        h.formCrew.mockRejectedValueOnce(new Error('This org does not run crews.'));
        h.myShift = MY_SHIFT;
        h.shifts = [...h.shifts, MY_SHIFT];
        render(<DispatchCenterView />);
        fireEvent.click(screen.getByRole('button', { name: 'Form a crew' }));
        fireEvent.change(screen.getByLabelText('Callsign'), { target: { value: 'Rescue 2' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go' })); });
        expect(h.addToast).toHaveBeenCalledWith('Duty was not changed', null, '', expect.objectContaining({ variant: 'error', description: 'This org does not run crews.' }));
    });

    it('crewed: Leave, and no Form a crew or Join', async () => {
        h.myShift = MY_SHIFT;
        h.shifts = [...h.shifts, MY_SHIFT];
        h.elements = [crew({ members: [seat('s-a', { seat: 'pilot', isLead: true }), seat('s-me')] }), crew({ id: 'el-s2', callsign: 'Salvage 2', members: [seat('s-c', { isLead: true })] })];
        render(<DispatchCenterView />);
        const mine = screen.getByTestId('duty-my-crew');
        expect(mine).toHaveTextContent('Rescue 1');
        expect(screen.queryByRole('button', { name: 'Form a crew' })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Join / })).toBeNull();
        await act(async () => { fireEvent.click(within(mine).getByRole('button', { name: 'Leave' })); });
        expect(h.leaveCrew).toHaveBeenCalledTimes(1);
    });

    it('a lapsed shift is off duty for the acts', () => {
        const lapsed = { ...MY_SHIFT, endsAt: new Date(Date.now() - 60_000).toISOString() };
        h.myShift = lapsed;
        h.shifts = [...h.shifts, lapsed];
        render(<DispatchCenterView />);
        expect(screen.getByTestId('dispatch-crews-off-duty')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Form a crew' })).toBeNull();
    });
});

describe('Shifts: the keeper\'s Rota and the Cover', () => {
    beforeEach(() => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        vi.setSystemTime(WEEK_NOW);
        h.dutyMode = 'watches';
        h.dispatchTab = 'shifts';
    });
    afterEach(() => { vi.useRealTimers(); });

    it('draws the Rota first, the Cover behind the strip, and reads this week\'s cover in the viewer\'s zone while on screen', () => {
        const { unmount } = render(<DispatchCenterView />);
        const tab = screen.getByTestId('dispatch-shifts');
        expect(within(tab).getByRole('tablist', { name: 'Shifts' })).toBeInTheDocument();
        expect(within(tab).getByTestId('rota-tab')).toBeInTheDocument();
        expect(within(tab).queryByTestId('cover-tab')).toBeNull();
        expect(h.watchCover).toHaveBeenCalledWith(null, 'UTC');
        fireEvent.click(within(tab).getByRole('tab', { name: 'Cover' }));
        expect(within(tab).getByTestId('cover-tab')).toBeInTheDocument();
        expect(within(tab).queryByTestId('rota-tab')).toBeNull();
        // The Cover offers Take to a viewer who may hold a shift.
        expect(within(screen.getByTestId('cover-tab')).getAllByRole('button', { name: /^Take/ }).length).toBeGreaterThan(0);
        unmount();
    });

    it('Take on the Cover is the member\'s own claim', async () => {
        render(<DispatchCenterView />);
        fireEvent.click(screen.getByRole('tab', { name: 'Cover' }));
        await act(async () => { fireEvent.click(within(screen.getByTestId('cover-tab')).getAllByRole('button', { name: /^Take/ })[0]); });
        expect(h.claimWatch).toHaveBeenCalledWith('w-1');
    });

    it('off the Shifts tab the cover is not read', () => {
        h.dispatchTab = 'crews';
        render(<DispatchCenterView />);
        expect(h.watchCover).not.toHaveBeenCalled();
    });

    it("Remove on the Rota asks first, then reaches removeWatch with the watch's id; a no sends nothing", async () => {
        h.confirm.mockResolvedValueOnce(false);
        render(<DispatchCenterView />);
        const remove = () => within(screen.getByTestId('rota-slots')).getByRole('button', { name: /^Remove / });
        await act(async () => { fireEvent.click(remove()); });
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Remove this watch?', confirmText: 'Remove' }));
        expect(h.removeWatch).not.toHaveBeenCalled();
        await act(async () => { fireEvent.click(remove()); });
        expect(h.confirm).toHaveBeenCalledTimes(2);
        expect(h.removeWatch).toHaveBeenCalledTimes(1);
        expect(h.removeWatch).toHaveBeenCalledWith('w-1');
    });

    it("Drop on the Cover, on the viewer's own slot, reaches dropWatch with the watch's id", async () => {
        h.cover = {
            week: weekAddressOf(0, 'UTC', WEEK_NOW), zone: 'UTC', state: 'ready',
            cover: coverOf([slot({ id: 'w-2', mine: true, gap: false, holder: { id: VIEWER }, takeAt: null })]),
        };
        render(<DispatchCenterView />);
        fireEvent.click(screen.getByRole('tab', { name: 'Cover' }));
        const cover = screen.getByTestId('cover-tab');
        expect(within(cover).queryAllByRole('button', { name: /^Take/ })).toHaveLength(0);
        await act(async () => { fireEvent.click(within(cover).getByRole('button', { name: /^Drop/ })); });
        expect(h.dropWatch).toHaveBeenCalledTimes(1);
        expect(h.dropWatch).toHaveBeenCalledWith('w-2');
        expect(h.claimWatch).not.toHaveBeenCalled();
    });

    it('a week picked stays that week when the clock passes Monday 00:00: its address is held, never an offset', () => {
        // Each week asked is answered at once, so the Pager is never left waiting on a read.
        h.watchCover.mockImplementation((week: string | null, zone: string) => {
            h.cover = { week, zone, state: 'ready', cover: coverOf([]) };
            return () => {};
        });
        const view = render(<DispatchCenterView />);
        const pager = () => screen.getByRole('navigation', { name: 'Rota weeks' });
        for (let i = 0; i < 2; i += 1) {
            fireEvent.click(within(pager()).getByRole('button', { name: /Next week/ }));
            view.rerender(<DispatchCenterView />);
        }
        const picked = weekAddressOf(2, 'UTC', WEEK_NOW);
        expect(h.watchCover).toHaveBeenLastCalledWith(picked, 'UTC');
        expect(pager()).toHaveTextContent('2 weeks ahead');
        // Monday 00:00 passes (WEEK_NOW is a Wednesday): the week picked is now one ahead, and it is still the week read.
        act(() => {
            vi.setSystemTime(Date.parse('2026-11-30T01:00:00.000Z'));
            vi.advanceTimersByTime(LEASE_TICK_MS);
        });
        view.rerender(<DispatchCenterView />);
        expect(h.watchCover).toHaveBeenLastCalledWith(picked, 'UTC');
        expect(pager()).toHaveTextContent('1 week ahead');
    });
});
