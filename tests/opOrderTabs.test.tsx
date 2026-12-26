import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { LogisticsCategory, LogisticsStatus, type HydratedOperation, type OperationLogisticsItem } from '../types';
import { OPERATION_DETAIL_REFRESH_EVENT } from '../components/views/operations/debrief/debriefClient';
import { closed, lantern, logLine, NOW, MIN, thresher } from './fixtures/opShellFixtures';

// =============================================================================
// The order's five tabs (S · M · E · A · C), rendered in the shell
// =============================================================================
// Each tab is one part of the order, under its word (never an S-number). The staff write S, M and E before go-live;
// after it each of the three opens on "Frozen at go-live · N logged orders" with that tab's logged orders under it,
// and the staff and the deputies issue one under that tab's heading while it runs. A and C stay editable while live.
// Situation carries the facts card, the places (#14 returns) and the allies; Mission the kind, ROE and the notes;
// Execution the phases (drag or Move earlier / later), milestones and tasks. Every control the viewer may not use is
// absent (the server's `viewer`).

const h = vi.hoisted(() => ({
    me: { id: 1, name: 'Rhea Voss', organizationId: 'org-1' } as { id: number; name: string; organizationId: string },
    perms: new Set<string>(['operations:view', 'operations:manage', 'operations:create']),
    detail: null as unknown,
    rpc: vi.fn(),
    confirm: vi.fn(async () => true),
    ops: {} as Record<string, ReturnType<typeof vi.fn>>,
    tab: null as string | null,
}));

vi.mock('../hooks/useNow', () => ({ useNow: () => new Date(Date.parse('2026-09-15T17:50:00Z')) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((s?: string | null) => `T(${s ?? ''})`, { date: (s?: string | null) => `D(${(s ?? '').slice(0, 10)})`, time: (s?: string | null) => `t(${s ?? ''})`, prefs: { timezone: 'UTC' } });
    return { useAuth: () => ({ currentUser: h.me, hasPermission: (p: string) => h.perms.has(p) }), useFormatDate: () => fmt };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, orgMeta: { features: {} }, refreshOperations: vi.fn(async () => undefined), ensureFleetLoaded: vi.fn(async () => undefined) }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [], ...h.ops }), useOperationsConfig: () => ({ debriefLockDays: 14 }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ operationTab: h.tab, setOperationTab: (t: string | null) => { h.tab = t; }, replaceOperationTab: (t: string | null) => { h.tab = t; }, viewOperationDetails: vi.fn(), viewMemberProfile: vi.fn() }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ members: [{ id: 40, name: 'Gideon Tal' }], securityClearances: [], limitingMarkers: [], units: [], dutyMode: 'off', shiftFor: () => null, myShift: null, memberById: new Map() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: vi.fn() }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ discordConfig: null, radioConfig: null, starCommsConfig: null }) }));
vi.mock('../components/views/operations/seats/SeatBoard', () => ({ default: ({ mode }: { mode: string }) => <div data-testid="seat-board" data-mode={mode} /> }));
vi.mock('../components/views/operations/debrief/DebriefPhase', () => ({ default: () => <div data-testid="debrief-phase" /> }));
vi.mock('../components/views/operations/debrief/LedgerPayout', () => ({ default: () => <div data-testid="ledger-payout" /> }));
vi.mock('../components/views/operations/OpRadioPanel', () => ({ default: () => null }));
vi.mock('../components/views/operations/useOpNetDrop', () => ({ useOpNetDrop: () => undefined }));
vi.mock('../components/views/operations/board/TacticalBoard', () => ({ default: ({ canManage }: { canManage: boolean }) => <div data-testid="tactical-board" data-manage={canManage ? '' : undefined} /> }));
vi.mock('../components/eam/EamComposer', () => ({ default: () => null }));
vi.mock('../components/views/tools/StarCommsNetsPanel', () => ({ default: () => null }));

const { default: OperationDetailView } = await import('../components/views/operations/OperationDetailView');

const MEMBER = { staff: false, deputy: false, onRoster: true };
const STAFF = { staff: true, deputy: false, onRoster: true };
const DEPUTY = { staff: false, deputy: true, onRoster: true };

let refreshes: string[] = [];
const onRefresh = (e: Event) => { refreshes.push((e as CustomEvent<{ operationId: string }>).detail.operationId); };

beforeEach(() => {
    refreshes = [];
    h.tab = null;
    h.me = { id: 1, name: 'Rhea Voss', organizationId: 'org-1' };
    h.perms = new Set(['operations:view', 'operations:manage', 'operations:create']);
    window.addEventListener(OPERATION_DETAIL_REFRESH_EVENT, onRefresh);
    h.rpc.mockReset();
    h.rpc.mockImplementation(async (action: string) => (action === 'operation:get_details' ? h.detail : action === 'discord:list_guild_channels' ? { channels: [] } : null));
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
    const ok = () => vi.fn(async () => undefined);
    h.ops = {
        updateOperationDetails: ok(), updateOperationStatus: ok(), issueOrder: ok(), leaveOperation: ok(), releaseSeat: vi.fn(async () => ({ left: true })),
        removeOperationParticipant: ok(), addOperationParticipant: ok(), updateOperationParticipant: ok(), deleteOperation: ok(),
    };
});
afterEach(() => {
    window.removeEventListener(OPERATION_DETAIL_REFRESH_EVENT, onRefresh);
    cleanup();
});

/** Open the shell on a tab as the viewer `meId`. */
async function on(tab: string, op: HydratedOperation, meId = 1) {
    h.tab = tab;
    h.me = { id: meId, name: 'Someone', organizationId: 'org-1' };
    if (meId !== 1) h.perms = new Set(['operations:view']);
    h.detail = op;
    render(<OperationDetailView operation={op} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.queryByTestId('op-loading')).toBeNull());
    return screen.getByTestId(`op-tab-body-${tab}`);
}

/** A logistics need: four med pens, one brought. */
const medPens = (id: number): OperationLogisticsItem => ({
    id, operationId: 'op', itemName: 'Med pens', category: LogisticsCategory.Medical, status: LogisticsStatus.Partial, quantityNeeded: 4, quantityFulfilled: 1, createdAt: '2026-09-14T10:00:00Z',
});

describe('each tab is its part of the order, under its word', () => {
    it('S, M, E: their headings carry no S-number', async () => {
        for (const [tab, heading] of [['situation', 'Situation'], ['mission', 'Mission & intent'], ['execution', 'Execution · 2 phases']] as const) {
            const body = await on(tab, lantern());
            expect(within(body).getAllByRole('heading', { level: 2 }).map((el) => el.textContent)).toContain(heading);
            expect(body.textContent).not.toMatch(/\bS[1-7]\b/);
            cleanup();
        }
    });

    it('A and C mount the existing sections, their S-numbers no longer drawn', async () => {
        let body = await on('admin', lantern());
        expect(within(body).getByRole('heading', { level: 2, name: 'Roster' })).toBeInTheDocument();
        expect(body.textContent).not.toMatch(/\bS4\b/);
        cleanup();
        body = await on('command', lantern());
        expect(within(body).getByRole('heading', { level: 2, name: 'Command & signal' })).toBeInTheDocument();
        expect(body.textContent).not.toMatch(/\bS5\b/);
    });

    // The Operations sweep: a card's head is in the accent (Logistics, Command, Comms plan were ink with no reason).
    it('A and C: each section card\'s head is in the accent', async () => {
        let body = await on('admin', lantern());
        expect(within(body).getByRole('heading', { level: 3, name: 'Logistics' })).toHaveClass('text-accent');
        cleanup();
        body = await on('command', lantern());
        for (const name of ['Command', 'Comms plan']) expect(within(body).getByRole('heading', { level: 3, name })).toHaveClass('text-accent');
    });
});

describe('S · Situation (#13, #14, #15, #22)', () => {
    it('the text, the places (primary first, then the others) and the facts card', async () => {
        const body = await on('situation', lantern({
            locationText: 'Stanton > Crusader > Yela belt', additionalLocationTexts: ['Grim HEX', 'Port Olisar'], maxParticipants: 12, clearanceLevel: 1,
            intents: { counts: { in: 4, maybe: 3, cant: 1 } }, tracksUec: true, payoutMode: 'equal',
            alliedOrgs: [{ id: 1, operationId: 'op', organizationId: 'org-2', accepted: true, invitedAt: '2026-09-14T10:00:00Z', profile: { displayName: 'Crusader Sec' } } as never,
                { id: 2, operationId: 'op', organizationId: 'org-3', accepted: false, invitedAt: '2026-09-14T10:00:00Z', profile: { displayName: 'Hurston Dyn' } } as never],
        }));
        expect(within(body).getByText('Two caution flags on the belt.')).toBeInTheDocument();
        const places = within(body).getByTestId('situation-places');
        expect(places).toHaveTextContent('Stanton > Crusader > Yela belt');
        expect(within(places).getAllByTestId('situation-place').map((li) => li.textContent)).toEqual(['Grim HEX', 'Port Olisar']);
        expect(within(body).getByTestId('fact-when')).toHaveTextContent('15 SEP 20:00');
        expect(within(body).getByTestId('fact-when')).toHaveTextContent('2h 00m');
        expect(within(body).getByTestId('fact-roster')).toHaveTextContent('4 of 12 in');
        expect(within(body).getByTestId('fact-roster')).toHaveTextContent("3 maybe · 1 can't");
        expect(within(body).getByTestId('fact-who')).toHaveTextContent('Clearance 1+');
        const allies = within(body).getByTestId('fact-allies');
        expect(allies).toHaveTextContent('Crusader SecIn');
        expect(allies).toHaveTextContent('Hurston DynInvited');
        expect(within(body).getByTestId('fact-payout')).toHaveTextContent('Even split');
    });

    it('an allied org withheld from the reader is the facts card\'s "Another org", its state kept', async () => {
        const body = await on('situation', lantern({
            alliedOrgs: [{ id: 1, operationId: 'op', organizationId: 'org-2', accepted: true, invitedAt: '2026-09-14T10:00:00Z', profile: { displayName: 'Crusader Sec' } } as never,
                { id: 2, operationId: 'op', accepted: true, invitedAt: '2026-09-14T10:00:00Z', withheld: true }],
        }));
        const rows = within(within(body).getByTestId('fact-allies')).getAllByRole('listitem').map((li) => li.textContent);
        expect(rows).toEqual(['Crusader SecIn', 'Another orgIn']);
    });

    it('answers that could not be read are said so, never "0 maybe"; no room set is just the count', async () => {
        const body = await on('situation', lantern({ intents: undefined, intentsUnavailable: true }));
        expect(within(body).getByTestId('fact-roster')).toHaveTextContent('4 in');
        expect(within(body).getByTestId('fact-roster')).toHaveTextContent("Couldn't read the answers.");
    });

    it('the staff edit the situation and the places before go-live (the places through the order\'s details); a member edits nothing', async () => {
        const op = lantern();
        const body = await on('situation', op);
        fireEvent.click(within(body).getByRole('button', { name: 'Edit the situation' }));
        const box = within(within(body).getByTestId('order-text-editor')).getByRole('textbox');
        fireEvent.change(box, { target: { value: 'Clear skies.' } });
        fireEvent.blur(box);
        await waitFor(() => expect(h.ops.updateOperationDetails).toHaveBeenCalledWith(op.id, { situation: 'Clear skies.' }));
        await waitFor(() => expect(refreshes).toContain(op.id));
        fireEvent.click(within(body).getByRole('button', { name: 'Edit the places' }));
        expect(await screen.findByTestId('order-details')).toHaveTextContent('The order · Name, time and place');
        expect(screen.queryByRole('dialog')).toBeNull();
        cleanup();
        const member = await on('situation', lantern({ viewer: MEMBER }), 3);
        expect(within(member).queryAllByRole('button', { name: /^Edit / })).toEqual([]);
    });
});

describe('M · Mission (#12, #28, #29)', () => {
    it('the pen saves the mission line and asks the shell to read the operation again', async () => {
        const op = lantern();
        const body = await on('mission', op);
        expect(within(body).getByTestId('mission-kind')).toHaveTextContent('Non-Combat');
        expect(within(body).getByTestId('plan-roe')).toHaveTextContent('Return fire only.');
        fireEvent.click(within(body).getByRole('button', { name: 'Edit the mission line' }));
        const box = within(within(body).getByTestId('order-text-editor')).getByRole('textbox');
        fireEvent.change(box, { target: { value: 'Find the beacon.' } });
        fireEvent.blur(box);
        await waitFor(() => expect(h.ops.updateOperationDetails).toHaveBeenCalledWith(op.id, { description: 'Find the beacon.' }));
        await waitFor(() => expect(refreshes).toContain(op.id));
    });

    it('the staff see the notes and the pens; a member reads the order with no pen and no notes (the server sends none)', async () => {
        let body = await on('mission', lantern());
        expect(within(body).getByTestId('plan-notes')).toHaveTextContent('Pair the recruits with Mira.');
        for (const name of ['Edit the mission line', 'Edit the rules of engagement', "Edit the commander's notes"]) {
            expect(within(body).getByRole('button', { name })).toBeInTheDocument();
        }
        cleanup();
        body = await on('mission', lantern({ viewer: MEMBER, commanderNotes: undefined }), 3);
        expect(within(body).queryAllByRole('button', { name: /^Edit / })).toEqual([]);
        expect(within(body).queryByTestId('plan-notes')).toBeNull();
    });

    // The row carries no ROE, notes or debrief text; until the detail lands the page waits, never "none written".
    it('opened on its row, which carries no ROE: the wait, then the detail\'s words', async () => {
        const op = lantern();
        const row = { ...op, roe: undefined, commanderNotes: undefined, aarSummary: undefined, aarLessonsLearned: undefined };
        let land: (v: unknown) => void = () => undefined;
        h.rpc.mockImplementation((action: string) => (action === 'operation:get_details' ? new Promise((r) => { land = r; }) : Promise.resolve(null)));
        h.tab = 'mission';
        render(<OperationDetailView operation={row} onBack={vi.fn()} />);
        expect(screen.getByTestId('op-loading')).toBeInTheDocument();
        expect(screen.queryByText('No rules of engagement written.')).toBeNull();
        expect(screen.queryByTestId('plan-roe')).toBeNull();
        land(op);
        await waitFor(() => expect(screen.getByTestId('plan-roe')).toHaveTextContent('Return fire only.'));
        expect(screen.getByTestId('plan-notes')).toHaveTextContent('Pair the recruits with Mira.');
    });
});

describe('E · Execution (#16, #30–#33)', () => {
    it('the staff add phases; a member reads them', async () => {
        let body = await on('execution', lantern());
        expect(within(body).getByRole('button', { name: /Add phase/ })).toBeInTheDocument();
        expect(within(body).getAllByTestId('exec-phase')).toHaveLength(2);
        cleanup();
        body = await on('execution', lantern({ viewer: MEMBER }), 3);
        expect(within(body).queryByRole('button', { name: /Add phase/ })).toBeNull();
    });

    it('a phase dragged onto another takes its place: each phase whose position changed is written once', async () => {
        const op = lantern();
        const body = await on('execution', op);
        const [first, second] = within(body).getAllByTestId('exec-phase');
        expect(first).toHaveAttribute('draggable', 'true');
        const dataTransfer = { setData: vi.fn(), effectAllowed: '' };
        fireEvent.dragStart(second, { dataTransfer });
        fireEvent.dragOver(first, { dataTransfer });
        fireEvent.drop(first, { dataTransfer });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_phase', { operationId: op.id, phaseId: 2, data: { sortOrder: 0 } }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_phase', { operationId: op.id, phaseId: 1, data: { sortOrder: 1 } }));
    });

    it('after go-live nothing in it is draggable or added; a phase moves only by Advance on Live', async () => {
        const body = await on('execution', thresher({ viewer: STAFF }));
        expect(within(body).queryByRole('button', { name: /Add phase/ })).toBeNull();
        for (const card of within(body).getAllByTestId('exec-phase')) expect(card).not.toHaveAttribute('draggable');
    });
});

describe('after go-live the order is frozen', () => {
    it('S, M and E open on "Frozen at go-live" with that tab\'s logged orders; no pen on the order; the notes stay the staff\'s', async () => {
        let body = await on('execution', thresher({ viewer: STAFF, commanderNotes: 'Watch the six.' }));
        expect(within(body).getByTestId('order-frozen')).toHaveTextContent('Frozen at go-live · 1 logged order');
        expect(within(body).getByTestId('logged-orders')).toHaveTextContent('Stay inside 2km, call contacts.');
        cleanup();
        body = await on('mission', thresher({ viewer: STAFF, commanderNotes: 'Watch the six.' }));
        expect(within(body).getByTestId('order-frozen')).toHaveTextContent('Frozen at go-live · No logged orders');
        expect(within(body).queryByTestId('logged-orders')).toBeNull();
        expect(within(body).queryByRole('button', { name: 'Edit the mission line' })).toBeNull();
        expect(within(body).getByRole('button', { name: "Edit the commander's notes" })).toBeInTheDocument();
        cleanup();
        body = await on('situation', thresher({ viewer: STAFF }));
        expect(within(body).getByTestId('order-frozen')).toBeInTheDocument();
        cleanup();
        // Before go-live there is no frozen line.
        body = await on('situation', lantern());
        expect(within(body).queryByTestId('order-frozen')).toBeNull();
    });

    it('a deputy issues an order under the tab\'s own heading; a member reads the line and cannot', async () => {
        const op = thresher({ viewer: DEPUTY });
        let body = await on('situation', op, 2);
        fireEvent.click(within(body).getByRole('button', { name: 'Issue an order' }));
        const form = within(body).getByTestId('issue-order');
        fireEvent.change(within(form).getByRole('textbox'), { target: { value: 'Pirates at the belt edge.' } });
        fireEvent.click(within(form).getByRole('button', { name: 'Log the order' }));
        await waitFor(() => expect(h.ops.issueOrder).toHaveBeenCalledWith(op.id, 'situation', 'Pirates at the belt edge.'));
        expect(await within(body).findByRole('status')).toHaveTextContent('Order logged.');
        cleanup();
        body = await on('situation', thresher({ viewer: MEMBER }), 3);
        expect(within(body).getByTestId('order-frozen')).toBeInTheDocument();
        expect(within(body).queryByRole('button', { name: 'Issue an order' })).toBeNull();
    });

    it('A and C stay editable while live: no frozen line, only the way to log an order there, for the run staff', async () => {
        const op = thresher({ viewer: STAFF, log: [...thresher().log, logLine(200, 'ORDER', 'Medics to Lifeline.', NOW - 5 * MIN, 1, { section: 'admin' })] });
        let body = await on('admin', op);
        const bar = within(body).getByTestId('order-frozen');
        expect(bar).toHaveAttribute('data-editable');
        expect(bar).not.toHaveTextContent('Frozen');
        fireEvent.click(within(bar).getByRole('button', { name: 'Issue an order' }));
        fireEvent.change(within(body).getByRole('textbox', { name: /The order/ }), { target: { value: 'Two more medpens each.' } });
        fireEvent.click(within(body).getByRole('button', { name: 'Log the order' }));
        await waitFor(() => expect(h.ops.issueOrder).toHaveBeenCalledWith(op.id, 'admin', 'Two more medpens each.'));
        cleanup();
        body = await on('command', thresher({ viewer: MEMBER }), 3);
        expect(within(body).queryByTestId('order-frozen')).toBeNull();
    });

    it('once closed nobody edits the order or issues one', async () => {
        for (const tab of ['situation', 'mission', 'execution']) {
            const body = await on(tab, closed({ viewer: STAFF, commanderNotes: 'Watch the six.' }));
            expect(within(body).queryAllByRole('button', { name: /^Edit / })).toEqual([]);
            expect(within(body).queryByRole('button', { name: 'Issue an order' })).toBeNull();
            cleanup();
        }
    });
});

describe('A and C, mounted as they are until / (nothing goes missing)', () => {
    it('A: the staff see the roster, the adds and the needs; a member brings a need, someone off the roster does not', async () => {
        let body = await on('admin', lantern({ logistics: [medPens(1)] }));
        expect(within(body).getAllByTestId('roster-row')).toHaveLength(4);
        expect(within(body).getByRole('button', { name: /Add a need/ })).toBeInTheDocument();
        expect(within(body).getByRole('button', { name: 'Remove Med pens' })).toBeInTheDocument();
        cleanup();
        const op = lantern({ viewer: MEMBER, logistics: [medPens(7)] });
        body = await on('admin', op, 3);
        fireEvent.click(within(body).getByRole('button', { name: "I'm bringing one: Med pens" }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:fulfill_logistics', { operationId: op.id, itemId: 7, quantity: 1 }));
        cleanup();
        body = await on('admin', lantern({ viewer: { staff: false, deputy: false, onRoster: false }, logistics: [medPens(7)] }), 11);
        expect(within(body).queryByRole('button', { name: "I'm bringing one: Med pens" })).toBeNull();
    });

    it('A: the staff take someone off after a confirm (never the commander)', async () => {
        const op = lantern();
        const body = await on('admin', op);
        expect(within(body).queryByRole('button', { name: 'Take Rhea Voss off' })).toBeNull();
        fireEvent.click(within(body).getByRole('button', { name: 'Take Kael Drexler off' }));
        await waitFor(() => expect(h.ops.removeOperationParticipant).toHaveBeenCalledWith(op.id, 2));
    });

    it('C: the command list, the comms plan and the board, open at full width; the staff draw on it, a member reads it', async () => {
        let body = await on('command', lantern({ commsPlan: [] }));
        expect(within(body).getByTestId('op-command')).toHaveTextContent('Rhea Voss');
        expect(within(body).getByRole('button', { name: 'Write the comms plan' })).toBeInTheDocument();
        // No "Open the board": the board is drawn, under the command and the signal, the tab's full width.
        expect(within(body).queryByRole('button', { name: 'Open the board' })).toBeNull();
        expect(await within(body.querySelector('[data-op-home="board-command"]') as HTMLElement).findByTestId('tactical-board')).toHaveAttribute('data-manage');
        cleanup();
        body = await on('command', lantern({ viewer: MEMBER, commsPlan: [] }), 3);
        expect(within(body).getByText('No comms plan yet.')).toBeInTheDocument();
        expect(await within(body.querySelector('[data-op-home="board-command"]') as HTMLElement).findByTestId('tactical-board')).not.toHaveAttribute('data-manage');
    });

    it('C:, OP COMMAND says it could not load the deputies rather than naming the commander alone', async () => {
        const body = await on('command', lantern({ runDeputies: [], runDeputiesUnavailable: true }));
        const card = within(body).getByTestId('op-command');
        expect(within(card).getByText("Couldn't read the deputies.")).toBeInTheDocument();
    });
});

describe('the order\'s details, in place: the other places (#14 returns)', () => {
    it('listed from the op, added and removed, the list sent whole once it changed (a removal at once)', async () => {
        const op = lantern({ locationText: 'Yela belt', additionalLocationTexts: ['Grim HEX'] });
        await on('situation', op);
        fireEvent.click(screen.getByRole('button', { name: 'Edit the name, time and place' }));
        const panel = await screen.findByTestId('order-details');
        expect(screen.queryByRole('dialog')).toBeNull();
        expect((within(panel).getByLabelText('Other place 1') as HTMLInputElement).value).toBe('Grim HEX');
        fireEvent.click(within(panel).getByRole('button', { name: 'Add a place' }));
        fireEvent.change(within(panel).getByLabelText('Other place 2'), { target: { value: 'Port Olisar' } });
        fireEvent.click(within(panel).getByRole('button', { name: 'Remove other place 1' }));
        await waitFor(() => expect(h.ops.updateOperationDetails).toHaveBeenCalledWith(op.id, { additionalLocationTexts: ['Port Olisar'] }));
    });

    it('an unrelated edit sends that field alone: no places, no name', async () => {
        const op = lantern({ locationText: 'Yela belt', additionalLocationTexts: ['Grim HEX'] });
        await on('situation', op);
        fireEvent.click(screen.getByRole('button', { name: 'Edit the name, time and place' }));
        const panel = await screen.findByTestId('order-details');
        fireEvent.change(within(panel).getByRole('combobox', { name: 'Kind' }), { target: { value: 'PvE' } });
        await waitFor(() => expect(h.ops.updateOperationDetails).toHaveBeenCalledWith(op.id, { type: 'PvE' }));
    });

    it('the name saves on leaving it; emptied, it sends nothing and says so in place', async () => {
        const op = lantern();
        await on('situation', op);
        fireEvent.click(screen.getByRole('button', { name: 'Edit the name, time and place' }));
        const panel = await screen.findByTestId('order-details');
        const name = within(panel).getByRole('textbox', { name: /^Name/ });
        fireEvent.change(name, { target: { value: 'OP LANTERN II' } });
        fireEvent.blur(name);
        await waitFor(() => expect(h.ops.updateOperationDetails).toHaveBeenCalledWith(op.id, { name: 'OP LANTERN II' }));
        fireEvent.change(name, { target: { value: '  ' } });
        fireEvent.blur(name);
        expect(await within(panel).findByText(/Name the operation\./)).toBeInTheDocument();
        expect(h.ops.updateOperationDetails).toHaveBeenCalledTimes(1);
    });

    it('a new start keeps the window\'s length and goes as one value on leaving the box', async () => {
        const op = lantern();
        await on('situation', op);
        fireEvent.click(screen.getByRole('button', { name: 'Edit the name, time and place' }));
        const panel = await screen.findByTestId('order-details');
        const at = within(panel).getByRole('textbox', { name: 'At' });
        fireEvent.change(at, { target: { value: '2130' } });
        fireEvent.blur(at);
        await waitFor(() => expect(h.ops.updateOperationDetails).toHaveBeenCalledWith(op.id, { scheduledStart: '2026-09-15T21:30:00.000Z', scheduledEnd: '2026-09-15T23:30:00.000Z' }));
    });
});


// Every card's header is the org's accent; grey only with a reason.
describe('the card headers of the order are the accent', () => {
    const greyHeads = (root: HTMLElement) => Array.from(root.querySelectorAll('h2.font-mono, h3.font-mono'))
        .filter((el) => !/\btext-accent\b/.test(el.className))
        .map((el) => el.textContent);

    it('S, M, E, A and C: every section card and sub-card, the facts and the board', async () => {
        for (const tab of ['situation', 'mission', 'execution', 'admin', 'command']) {
            const body = await on(tab, lantern());
            expect(body.querySelectorAll('h2.font-mono, h3.font-mono').length, tab).toBeGreaterThan(0);
            expect(greyHeads(body), tab).toEqual([]);
            cleanup();
        }
    });
});
