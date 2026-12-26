import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup, act } from '@testing-library/react';
import { LogisticsCategory, LogisticsStatus, OperationStatus, type HydratedOperation, type OperationCommandNode, type OperationLogisticsItem } from '../types';
import { OPERATION_DETAIL_REFRESH_EVENT } from '../components/views/operations/debrief/debriefClient';
import { lantern, task, thresher } from './fixtures/opShellFixtures';

// =============================================================================
// The Operations order in place (fifteen-worst item 4). The four texts open in their section and save themselves before
// go-live (after it the frozen bar's Post files a logged order); phases, tasks and milestones, the command roles, the comms
// plan and a need open or arrive as rows; a row act paints at once and a refusal takes it back with the server's words. No
// dialog for any of them, no success toast. Rendered in the real shell.
// =============================================================================

const h = vi.hoisted(() => ({
    me: { id: 1, name: 'Rhea Voss', organizationId: 'org-1' } as { id: number; name: string; organizationId: string },
    perms: new Set<string>(['operations:view', 'operations:manage', 'operations:create']),
    detail: null as unknown,
    rpc: vi.fn(),
    confirm: vi.fn(async () => true),
    toast: vi.fn(),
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
    useMembers: () => ({ members: [], securityClearances: [], limitingMarkers: [], units: [{ id: 5, name: 'SAR Wing' }], dutyMode: 'off', shiftFor: () => null, myShift: null, memberById: new Map() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: h.toast }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ discordConfig: null, radioConfig: null, starCommsConfig: null }) }));
vi.mock('../components/views/operations/seats/SeatBoard', () => ({ default: () => <div data-testid="seat-board" /> }));
vi.mock('../components/views/operations/debrief/DebriefPhase', () => ({ default: () => null }));
vi.mock('../components/views/operations/debrief/LedgerPayout', () => ({ default: () => null }));
vi.mock('../components/views/operations/OpRadioPanel', () => ({ default: () => null }));
vi.mock('../components/views/operations/useOpNetDrop', () => ({ useOpNetDrop: () => undefined }));
vi.mock('../components/views/operations/board/TacticalBoard', () => ({ default: () => null }));
vi.mock('../components/eam/EamComposer', () => ({ default: () => null }));
vi.mock('../components/views/tools/StarCommsNetsPanel', () => ({ default: () => null }));

const { default: OperationDetailView } = await import('../components/views/operations/OperationDetailView');

const STAFF = { staff: true, deputy: false, onRoster: true };

let refreshes: string[] = [];
const onRefresh = (e: Event) => { refreshes.push((e as CustomEvent<{ operationId: string }>).detail.operationId); };

/** A write held open until the test lets it land, or refuses it. */
function held() {
    let land!: (v: unknown) => void;
    let refuse!: (e: unknown) => void;
    const promise = new Promise((res, rej) => { land = res; refuse = rej; });
    return { promise, land, refuse };
}

beforeEach(() => {
    refreshes = [];
    h.tab = null;
    h.me = { id: 1, name: 'Rhea Voss', organizationId: 'org-1' };
    window.addEventListener(OPERATION_DETAIL_REFRESH_EVENT, onRefresh);
    h.rpc.mockReset();
    h.rpc.mockImplementation(async (action: string) => (action === 'operation:get_details' ? h.detail : action === 'discord:list_guild_channels' ? { channels: [] } : null));
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
    h.toast.mockReset();
    const ok = () => vi.fn(async () => undefined);
    h.ops = { updateOperationDetails: ok(), updateOperationStatus: ok(), issueOrder: ok(), leaveOperation: ok(), removeOperationParticipant: ok(), addOperationParticipant: ok() };
});
afterEach(() => {
    window.removeEventListener(OPERATION_DETAIL_REFRESH_EVENT, onRefresh);
    cleanup();
});

async function on(tab: string, op: HydratedOperation) {
    h.tab = tab;
    h.detail = op;
    render(<OperationDetailView operation={op} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.queryByTestId('op-loading')).toBeNull());
    return screen.getByTestId(`op-tab-body-${tab}`);
}

/** The rpc answers `action` with the held write; everything else as the harness does. */
function hold(action: string) {
    const w = held();
    const base = h.rpc.getMockImplementation() as (a: string, p: unknown) => Promise<unknown>;
    h.rpc.mockImplementation((a: string, p: unknown) => (a === action ? w.promise : base(a, p)));
    return w;
}

const refusal = (message: string) => Object.assign(new Error(message), { code: 'OP_REFUSED' });

describe('the order\'s texts open in their section and save themselves', () => {
    it('the pen opens the mission line in place, no dialog; leaving it sends it and the detail is read again; no toast', async () => {
        const op = lantern();
        const body = await on('mission', op);
        fireEvent.click(within(body).getByRole('button', { name: 'Edit the mission line' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        const box = within(body).getByRole('textbox', { name: /Mission line/ });
        expect(box).toHaveValue('Sweep the Yela belt for distress beacons.');
        fireEvent.change(box, { target: { value: 'Find the beacon. ' } });
        fireEvent.blur(box);
        await waitFor(() => expect(h.ops.updateOperationDetails).toHaveBeenCalledWith(op.id, { description: 'Find the beacon.' }), { timeout: 300 }); // on leaving it, not after the pause
        await waitFor(() => expect(refreshes).toContain(op.id));
        await waitFor(() => expect(within(body).getByTestId('order-text-editor')).toHaveTextContent('Saved'));
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('the saved text is painted only over the read it closed on: a later read putting the old text back shows as read', async () => {
        const op = lantern();
        h.tab = 'situation';
        h.detail = op;
        const { rerender } = render(<OperationDetailView operation={op} onBack={vi.fn()} />);
        await waitFor(() => expect(screen.queryByTestId('op-loading')).toBeNull());
        const body = () => screen.getByTestId('op-tab-body-situation');
        fireEvent.click(within(body()).getByRole('button', { name: 'Edit the situation' }));
        fireEvent.change(within(body()).getByRole('textbox', { name: /Situation/ }), { target: { value: 'Clear skies over the belt.' } });
        fireEvent.click(within(body()).getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(within(body()).queryByTestId('order-text-editor')).toBeNull());
        expect(body()).toHaveTextContent('Clear skies over the belt.');
        // The read brings the save; then another writer puts the old text back: it shows, never the spent paint.
        rerender(<OperationDetailView operation={{ ...op, situation: 'Clear skies over the belt.' }} onBack={vi.fn()} />);
        expect(body()).toHaveTextContent('Clear skies over the belt.');
        rerender(<OperationDetailView operation={{ ...op }} onBack={vi.fn()} />);
        expect(body()).toHaveTextContent(op.situation as string);
        expect(body()).not.toHaveTextContent('Clear skies over the belt.');
    });

    it('Done closes it and the text shows as saved before the read brings it', async () => {
        const op = lantern();
        const body = await on('situation', op);
        fireEvent.click(within(body).getByRole('button', { name: 'Edit the situation' }));
        const box = within(body).getByRole('textbox', { name: /Situation/ });
        fireEvent.change(box, { target: { value: 'Clear skies over the belt.' } });
        fireEvent.click(within(body).getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(h.ops.updateOperationDetails).toHaveBeenCalledWith(op.id, { situation: 'Clear skies over the belt.' }));
        // The read still holds the old text (h.detail is unchanged); the section paints what was saved.
        await waitFor(() => expect(within(body).queryByTestId('order-text-editor')).toBeNull());
        expect(within(body).getByText('Clear skies over the belt.')).toBeInTheDocument();
    });

    it('a refusal is said under the text in the server\'s words with Try again, and Done keeps it open', async () => {
        h.ops.updateOperationDetails.mockRejectedValue(refusal('The rules of engagement are too long.'));
        const body = await on('mission', lantern());
        fireEvent.click(within(body).getByRole('button', { name: 'Edit the rules of engagement' }));
        const box = within(body).getByRole('textbox', { name: /Rules of engagement/ });
        fireEvent.change(box, { target: { value: 'Weapons free.' } });
        fireEvent.blur(box);
        const alert = await within(body).findByRole('alert');
        expect(alert).toHaveTextContent('Not saved. The rules of engagement are too long.');
        expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
        fireEvent.click(within(body).getByRole('button', { name: 'Done' }));
        await act(async () => { await Promise.resolve(); });
        expect(within(body).getByTestId('order-text-editor')).toBeInTheDocument();
    });

    it('while one text is open the other pens are hidden, so no open text is left without its Done', async () => {
        const op = lantern({ viewer: STAFF, commanderNotes: 'Watch the six.' });
        const body = await on('mission', op);
        expect(within(body).getByRole('button', { name: 'Edit the rules of engagement' })).toBeInTheDocument();
        fireEvent.click(within(body).getByRole('button', { name: 'Edit the mission line' }));
        expect(within(body).queryByRole('button', { name: 'Edit the rules of engagement' })).toBeNull();
        expect(within(body).queryByRole('button', { name: "Edit the commander's notes" })).toBeNull();
        fireEvent.click(within(body).getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(within(body).queryByTestId('order-text-editor')).toBeNull());
        expect(within(body).getByRole('button', { name: 'Edit the rules of engagement' })).toBeInTheDocument();
        expect(within(body).getByRole('button', { name: "Edit the commander's notes" })).toBeInTheDocument();
    });

    it('an emptied mission line sends nothing and says so', async () => {
        const body = await on('mission', lantern());
        fireEvent.click(within(body).getByRole('button', { name: 'Edit the mission line' }));
        const box = within(body).getByRole('textbox', { name: /Mission line/ });
        fireEvent.change(box, { target: { value: '   ' } });
        fireEvent.blur(box);
        expect(await within(body).findByText('Write the mission line first.')).toBeInTheDocument();
        await act(async () => { await new Promise((r) => setTimeout(r, 900)); });
        expect(h.ops.updateOperationDetails).not.toHaveBeenCalled();
    });

    it('after go-live the order has no pen (its Post files a logged order); the notes, a setting, still save as typed', async () => {
        const op = thresher({ viewer: STAFF, commanderNotes: 'Watch the six.' });
        const body = await on('mission', op);
        expect(within(body).queryByRole('button', { name: 'Edit the mission line' })).toBeNull();
        expect(within(body).getByRole('button', { name: 'Issue an order' })).toBeInTheDocument();
        fireEvent.click(within(body).getByRole('button', { name: "Edit the commander's notes" }));
        const box = within(body).getByRole('textbox', { name: /Notes/ });
        fireEvent.change(box, { target: { value: 'Watch the six and the belt.' } });
        fireEvent.blur(box);
        await waitFor(() => expect(h.ops.updateOperationDetails).toHaveBeenCalledWith(op.id, { commanderNotes: 'Watch the six and the belt.' }));
    });
});

describe('Execution: phases, tasks and milestones as rows and painted acts', () => {
    it('a phase opens in place: its name saves on leaving it, its kind as picked; no dialog', async () => {
        const op = lantern();
        const body = await on('execution', op);
        fireEvent.click(within(body).getByRole('button', { name: 'Form up at Grim HEX: phase actions' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Edit the phase' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        const open = within(body).getByTestId('phase-open');
        const name = within(open).getByRole('textbox', { name: /Name/ });
        fireEvent.change(name, { target: { value: 'Form up at Port Olisar' } });
        fireEvent.blur(name);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_phase', { operationId: op.id, phaseId: 1, data: { name: 'Form up at Port Olisar' } }));
        fireEvent.change(within(open).getByRole('combobox', { name: 'Kind' }), { target: { value: 'contingency' } });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_phase', { operationId: op.id, phaseId: 1, data: { phaseType: 'contingency' } }));
    });

    it('Add phase puts a new row in place with the cursor in its name; Add files it; a refusal is said in the row', async () => {
        const op = lantern();
        const body = await on('execution', op);
        fireEvent.click(within(body).getByRole('button', { name: /Add phase/ }));
        expect(screen.queryByRole('dialog')).toBeNull();
        const row = within(body).getByTestId('new-phase');
        const name = within(row).getByRole('textbox', { name: /Name/ });
        expect(name).toHaveFocus();
        h.rpc.mockImplementationOnce(async () => { throw refusal('The order froze at go-live.'); });
        fireEvent.change(name, { target: { value: 'Extract' } });
        fireEvent.click(within(row).getByRole('button', { name: 'Add the phase' }));
        expect(await within(row).findByText('The order froze at go-live.')).toBeInTheDocument();
        fireEvent.click(within(row).getByRole('button', { name: 'Add the phase' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:add_phase', { operationId: op.id, data: { name: 'Extract', description: null, phaseType: 'sequential', sortOrder: 2 } }));
        await waitFor(() => expect(within(body).queryByTestId('new-phase')).toBeNull());
    });

    it('a task opens in place and Given to saves as picked', async () => {
        const op = lantern({ tasks: [task(7, 'Scan the belt', 1)] });
        const body = await on('execution', op);
        fireEvent.click(within(body).getByRole('button', { name: 'Scan the belt' }));
        const open = within(body).getByTestId('task-open');
        fireEvent.change(within(open).getByRole('combobox', { name: 'Given to' }), { target: { value: '3' } });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_task', { operationId: op.id, taskId: 7, data: { assignedUserId: 3 } }), { timeout: 300 }); // a pick goes as chosen, never after a pause
    });

    it('a milestone\'s time saves on leaving it, as one value', async () => {
        const op = lantern({ scheduleEntries: [{ id: 4, operationId: 'op', label: 'Waypoint 3', scheduledTime: '2026-09-15T20:15:00.000Z', phaseId: 1, sortOrder: 0, createdAt: '' } as never] });
        const body = await on('execution', op);
        fireEvent.click(within(body).getByRole('button', { name: 'Waypoint 3' }));
        const open = within(body).getByTestId('milestone-open');
        const at = within(open).getByRole('textbox', { name: 'At' });
        fireEvent.change(at, { target: { value: '2130' } });
        fireEvent.blur(at);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_schedule_entry', { operationId: op.id, entryId: 4, data: { scheduledTime: '2026-09-15T21:30:00.000Z' } }));
    });

    it('Done on an open task closes it only once what was typed is saved; a refusal keeps it open in the server\'s words', async () => {
        const op = lantern({ tasks: [task(7, 'Scan the belt', 1)] });
        const body = await on('execution', op);
        const w = hold('operation:update_task');
        fireEvent.click(within(body).getByRole('button', { name: 'Scan the belt' }));
        const open = within(body).getByTestId('task-open');
        fireEvent.change(within(open).getByRole('textbox', { name: /Task/ }), { target: { value: 'Scan the whole belt' } });
        // Done sends what the row holds (no pause, no leaving the box first) and waits for it.
        fireEvent.click(within(open).getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_task', { operationId: op.id, taskId: 7, data: { title: 'Scan the whole belt' } }), { timeout: 300 });
        expect(within(body).getByTestId('task-open')).toBeInTheDocument();
        await act(async () => { w.refuse(refusal('The order froze at go-live.')); });
        expect(await within(within(body).getByTestId('task-open')).findByText('Not saved. The order froze at go-live.')).toBeInTheDocument();
        await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
        expect(within(body).getByTestId('task-open')).toBeInTheDocument();
    });

    it('Done on an open phase waits for its name to land, then closes the row', async () => {
        const op = lantern();
        const body = await on('execution', op);
        const w = hold('operation:update_phase');
        fireEvent.click(within(body).getByRole('button', { name: 'Form up at Grim HEX: phase actions' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Edit the phase' }));
        const open = within(body).getByTestId('phase-open');
        fireEvent.change(within(open).getByRole('textbox', { name: /Name/ }), { target: { value: 'Form up at Port Olisar' } });
        fireEvent.click(within(open).getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_phase', { operationId: op.id, phaseId: 1, data: { name: 'Form up at Port Olisar' } }));
        expect(within(body).getByTestId('phase-open')).toBeInTheDocument();
        await act(async () => { w.land(null); });
        await waitFor(() => expect(within(body).queryByTestId('phase-open')).toBeNull());
    });

    it('Delete is asked in the card (no dialog); yes takes the phase off at once; a refusal brings it back with the server\'s words', async () => {
        const op = lantern();
        const body = await on('execution', op);
        const w = hold('operation:delete_phase');
        fireEvent.click(within(body).getByRole('button', { name: 'Form up at Grim HEX: phase actions' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Delete the phase' }));
        expect(h.confirm).not.toHaveBeenCalled();
        const ask = within(body).getByTestId('inline-ask');
        fireEvent.click(within(ask).getByRole('button', { name: 'Delete' }));
        // Painted before the server answers.
        expect(within(body).getAllByTestId('exec-phase')).toHaveLength(1);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:delete_phase', { operationId: op.id, phaseId: 1 }));
        await act(async () => { w.refuse(refusal('A live phase stays.')); });
        await waitFor(() => expect(within(body).getAllByTestId('exec-phase')).toHaveLength(2));
        expect(within(body).getByText('A live phase stays.')).toBeInTheDocument();
    });

    it('Move later paints the new order before the writes land', async () => {
        const op = lantern();
        const body = await on('execution', op);
        hold('operation:update_phase');
        fireEvent.click(within(body).getByRole('button', { name: 'Form up at Grim HEX: phase actions' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Move later' }));
        const names = within(body).getAllByTestId('exec-phase').map((li) => within(li).getByRole('heading', { level: 3 }).textContent);
        expect(names).toEqual(['Sweep grid west to east', 'Form up at Grim HEX']);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_phase', { operationId: op.id, phaseId: 2, data: { sortOrder: 0 } }));
    });
});

const pens = (id: number): OperationLogisticsItem => ({
    id, operationId: 'op', itemName: 'Med pens', category: LogisticsCategory.Medical, status: LogisticsStatus.Partial, quantityNeeded: 4, quantityFulfilled: 1, createdAt: '2026-09-14T10:00:00Z',
});

describe('Admin: a need as a new row, its fills and removals painted', () => {
    it('Add a need puts a row in the list, no dialog; Add files it', async () => {
        const op = lantern();
        const body = await on('admin', op);
        fireEvent.click(within(body).getByRole('button', { name: /Add a need/ }));
        expect(screen.queryByRole('dialog')).toBeNull();
        const row = within(body).getByTestId('new-need');
        fireEvent.change(within(row).getByRole('textbox', { name: /What/ }), { target: { value: 'Medpens' } });
        fireEvent.click(within(row).getByRole('button', { name: 'Add' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:add_logistics', { operationId: op.id, data: { itemName: 'Medpens', quantityNeeded: 1, category: 'general', notes: undefined } }));
        await waitFor(() => expect(within(body).queryByTestId('new-need')).toBeNull());
    });

    it('+1 shows at once; a refusal takes it back and says why on the row', async () => {
        const op = lantern({ logistics: [pens(7)] });
        const body = await on('admin', op);
        const w = hold('operation:fulfill_logistics');
        fireEvent.click(within(body).getByRole('button', { name: "I'm bringing one: Med pens" }));
        expect(within(body).getByTestId('admin-logistics')).toHaveTextContent('2/4');
        await act(async () => { w.refuse(refusal('Only someone on the roster brings a need.')); });
        await waitFor(() => expect(within(body).getByTestId('admin-logistics')).toHaveTextContent('1/4'));
        expect(within(body).getByText('Only someone on the roster brings a need.')).toBeInTheDocument();
    });

    it('an amount is brought in one write, painted at once; past what is left it is said in the row and not sent', async () => {
        const op = lantern({ logistics: [{ ...pens(7), quantityNeeded: 60 }] });
        const body = await on('admin', op);
        const box = within(body).getByRole('textbox', { name: "How many I'm bringing: Med pens" });
        const bring = within(body).getByRole('button', { name: 'Bring that many: Med pens' });
        for (const bad of ['60', '0', '1.5', '']) {
            fireEvent.change(box, { target: { value: bad } });
            fireEvent.click(bring);
            expect(within(body).getByText('Enter a whole number from 1 to 59.')).toBeInTheDocument();
        }
        expect(h.rpc).not.toHaveBeenCalledWith('operation:fulfill_logistics', expect.anything());
        hold('operation:fulfill_logistics');
        fireEvent.change(box, { target: { value: '50' } });
        fireEvent.click(bring);
        expect(within(body).getByTestId('admin-logistics')).toHaveTextContent('51/60');
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:fulfill_logistics', { operationId: op.id, itemId: 7, quantity: 50 }));
        expect(h.rpc.mock.calls.filter((c) => c[0] === 'operation:fulfill_logistics')).toHaveLength(1);
    });

    it('a refused amount goes back in the box; the note on a bad one goes when +1 is pressed, so the refusal is what is read', async () => {
        const op = lantern({ logistics: [{ ...pens(7), quantityNeeded: 60 }] });
        const body = await on('admin', op);
        const box = within(body).getByRole('textbox', { name: "How many I'm bringing: Med pens" });
        const bring = within(body).getByRole('button', { name: 'Bring that many: Med pens' });
        const w = hold('operation:fulfill_logistics');
        fireEvent.change(box, { target: { value: '50' } });
        fireEvent.click(bring);
        expect(box).toHaveValue('');
        await act(async () => { w.refuse(refusal('Only 4 still needed.')); });
        await waitFor(() => expect(box).toHaveValue('50'));
        expect(within(body).getByText('Only 4 still needed.')).toBeInTheDocument();
        fireEvent.change(box, { target: { value: '99' } });
        fireEvent.click(bring);
        expect(within(body).getByText('Enter a whole number from 1 to 59.')).toBeInTheDocument();
        fireEvent.click(within(body).getByRole('button', { name: "I'm bringing one: Med pens" }));
        await waitFor(() => expect(within(body).getByText('Only 4 still needed.')).toBeInTheDocument());
        expect(within(body).queryByText('Enter a whole number from 1 to 59.')).toBeNull();
    });

    it('with one left there is only +1', async () => {
        const body = await on('admin', lantern({ logistics: [{ ...pens(7), quantityFulfilled: 3 }] }));
        expect(within(body).getByRole('button', { name: "I'm bringing one: Med pens" })).toBeInTheDocument();
        expect(within(body).queryByRole('button', { name: /^Bring that many/ })).toBeNull();
    });

    it('a need opens in its row while the operation runs: how many on leaving it, never below what is brought, its kind as picked; Done closes it', async () => {
        const op = lantern({ status: OperationStatus.Active, logistics: [{ ...pens(7), quantityNeeded: 500, quantityFulfilled: 5 }] });
        const body = await on('admin', op);
        // Live: the need is changed, never removed.
        expect(within(body).queryByRole('button', { name: 'Remove Med pens' })).toBeNull();
        fireEvent.click(within(body).getByRole('button', { name: 'Edit Med pens' }));
        const row = within(body).getByTestId('need-open');
        const many = within(row).getByRole('textbox', { name: /How many/ });
        fireEvent.change(many, { target: { value: '4' } });
        fireEvent.blur(many);
        expect(within(row).getByText('Enter a whole number from 5 to 9999')).toBeInTheDocument();
        fireEvent.change(many, { target: { value: '50' } });
        fireEvent.blur(many);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_logistics', { operationId: op.id, itemId: 7, data: { quantityNeeded: 50 } }));
        fireEvent.change(within(row).getByRole('combobox', { name: /Kind/ }), { target: { value: 'fuel' } });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_logistics', { operationId: op.id, itemId: 7, data: { category: 'fuel' } }));
        fireEvent.change(within(row).getByRole('textbox', { name: /What/ }), { target: { value: 'Medpens' } });
        fireEvent.click(within(row).getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_logistics', { operationId: op.id, itemId: 7, data: { itemName: 'Medpens' } }));
        await waitFor(() => expect(within(body).queryByTestId('need-open')).toBeNull());
    });

    it('a new kind read back while the need is open leaves the note being typed, and its focus, where they are; Done moves it', async () => {
        const op = lantern({ logistics: [pens(7)] });
        const body = await on('admin', op);
        fireEvent.click(within(body).getByRole('button', { name: 'Edit Med pens' }));
        const row = within(body).getByTestId('need-open');
        h.detail = { ...op, logistics: [{ ...pens(7), category: LogisticsCategory.Fuel }] };
        fireEvent.change(within(row).getByRole('combobox', { name: /Kind/ }), { target: { value: 'fuel' } });
        const notes = within(row).getByRole('textbox', { name: /Notes/ });
        notes.focus();
        fireEvent.change(notes, { target: { value: 'At the ga' } });
        const reads = () => h.rpc.mock.calls.filter((c) => c[0] === 'operation:get_details').length;
        const before = reads();
        act(() => { window.dispatchEvent(new CustomEvent(OPERATION_DETAIL_REFRESH_EVENT, { detail: { operationId: op.id } })); });
        await waitFor(() => expect(reads()).toBeGreaterThan(before));
        await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
        expect(within(body).getByRole('textbox', { name: /Notes/ })).toBe(notes);
        expect(notes).toHaveValue('At the ga');
        expect(document.activeElement).toBe(notes);
        expect(h.rpc).not.toHaveBeenCalledWith('operation:update_logistics', expect.objectContaining({ data: { notes: 'At the ga' } }));
        fireEvent.click(within(row).getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(within(body).queryByTestId('need-open')).toBeNull());
        expect(within(body).getByRole('heading', { name: 'Fuel' })).toBeInTheDocument();
    });

    it('a member who does not run the operation has no Edit, nor has anyone once it concluded', async () => {
        const body = await on('admin', lantern({ viewer: { staff: false, deputy: false, onRoster: true }, logistics: [pens(7)] }));
        expect(within(body).getByRole('button', { name: "I'm bringing one: Med pens" })).toBeInTheDocument();
        expect(within(body).queryByRole('button', { name: 'Edit Med pens' })).toBeNull();
        cleanup();
        const done = await on('admin', lantern({ status: OperationStatus.Concluded, logistics: [pens(7)] }));
        expect(within(done).queryByRole('button', { name: 'Edit Med pens' })).toBeNull();
    });

    it('Remove takes the need off at once', async () => {
        const op = lantern({ logistics: [pens(7)] });
        const body = await on('admin', op);
        hold('operation:delete_logistics');
        fireEvent.click(within(body).getByRole('button', { name: 'Remove Med pens' }));
        expect(within(body).queryByText('Med pens')).toBeNull();
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:delete_logistics', { operationId: op.id, itemId: 7 }));
    });
});

const node = (id: number, label: string, nodeType: OperationCommandNode['nodeType'], parentId: number | null): OperationCommandNode =>
    ({ id, operationId: 'op', label, nodeType, parentId: parentId ?? undefined, posX: 0, posY: 0, sortOrder: id, createdAt: '' }) as OperationCommandNode;
const NODES = [node(1, 'Op command', 'command', null), node(2, 'SAR element', 'unit', 1), node(3, 'Medic', 'position', 2)];

describe('Command: a role opens in the list before go-live; a reassignment while live stays the picker', () => {
    it('before go-live the role opens in place: its name on leaving it, who holds it as picked', async () => {
        const op = lantern({ commandNodes: NODES });
        const body = await on('command', op);
        fireEvent.click(within(body).getByRole('button', { name: 'Edit Medic' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        const open = within(body).getByTestId('command-open');
        const name = within(open).getByRole('textbox', { name: /Name/ });
        fireEvent.change(name, { target: { value: 'Medic 1' } });
        fireEvent.blur(name);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_command_node', { operationId: op.id, nodeId: 3, data: { label: 'Medic 1' } }));
        fireEvent.change(within(open).getByRole('combobox', { name: 'Held by' }), { target: { value: '3' } });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_command_node', { operationId: op.id, nodeId: 3, data: { assignedUserId: 3 } }));
    });

    it('Done keeps the role open while its save is refused, with the server\'s words under the field', async () => {
        const op = lantern({ commandNodes: NODES });
        const body = await on('command', op);
        const w = hold('operation:update_command_node');
        fireEvent.click(within(body).getByRole('button', { name: 'Edit Medic' }));
        const open = within(body).getByTestId('command-open');
        fireEvent.change(within(open).getByRole('textbox', { name: /Name/ }), { target: { value: 'Medic 1' } });
        fireEvent.click(within(open).getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_command_node', { operationId: op.id, nodeId: 3, data: { label: 'Medic 1' } }));
        expect(within(body).getByTestId('command-open')).toBeInTheDocument();
        await act(async () => { w.refuse(refusal('The order froze at go-live.')); });
        expect(await within(within(body).getByTestId('command-open')).findByText('Not saved. The order froze at go-live.')).toBeInTheDocument();
        expect(within(body).getByTestId('command-open')).toBeInTheDocument();
    });

    it('Delete is asked in the row and takes the role off at once', async () => {
        const op = lantern({ commandNodes: NODES });
        const body = await on('command', op);
        hold('operation:delete_command_node');
        fireEvent.click(within(body).getByRole('button', { name: 'Edit Medic' }));
        fireEvent.click(within(within(body).getByTestId('command-open')).getByRole('button', { name: 'Delete' }));
        fireEvent.click(within(within(body).getByTestId('inline-ask')).getByRole('button', { name: 'Delete' }));
        expect(within(body).queryByText('Medic')).toBeNull();
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:delete_command_node', { operationId: op.id, nodeId: 3 }));
    });

    it('Add element or position is a new row with its Add', async () => {
        const op = lantern({ commandNodes: NODES });
        const body = await on('command', op);
        fireEvent.click(within(body).getByRole('button', { name: /Add element or position/ }));
        const row = within(body).getByTestId('new-node');
        fireEvent.change(within(row).getByRole('textbox', { name: /Name/ }), { target: { value: 'Escort element' } });
        fireEvent.click(within(row).getByRole('button', { name: 'Add' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:add_command_node', {
            operationId: op.id, data: { label: 'Escort element', nodeType: 'unit', parentId: null, assignedUserId: null, assignedUnitId: null, sortOrder: 3 },
        }));
    });

    it('while live a role\'s button reassigns through the picker', async () => {
        const body = await on('command', thresher({ viewer: STAFF, commandNodes: NODES }));
        fireEvent.click(within(body).getByRole('button', { name: 'Reassign Medic' }));
        expect(await screen.findByRole('dialog', { name: 'Reassign Medic' })).toBeInTheDocument();
        expect(within(body).queryByTestId('command-open')).toBeNull();
    });
});

describe('an open row closes when the operation goes live under it', () => {
    const goLive = async (op: HydratedOperation) => {
        h.detail = { ...op, status: 'Active' };
        await act(async () => { window.dispatchEvent(new CustomEvent(OPERATION_DETAIL_REFRESH_EVENT, { detail: { operationId: op.id } })); });
    };

    it('a task open in Execution closes once the operation is live', async () => {
        const op = lantern({ tasks: [task(7, 'Scan the belt', 1)] });
        const body = await on('execution', op);
        fireEvent.click(within(body).getByRole('button', { name: 'Scan the belt' }));
        expect(within(body).getByTestId('task-open')).toBeInTheDocument();
        await goLive(op);
        await waitFor(() => expect(within(screen.getByTestId('op-tab-body-execution')).queryByTestId('task-open')).toBeNull());
        expect(within(screen.getByTestId('op-tab-body-execution')).getByText('Scan the belt')).toBeInTheDocument();
    });

    it('a command role open in place closes once the operation is live (a change is then a reassignment)', async () => {
        const op = lantern({ viewer: STAFF, commandNodes: NODES });
        const body = await on('command', op);
        fireEvent.click(within(body).getByRole('button', { name: 'Edit Medic' }));
        expect(within(body).getByTestId('command-open')).toBeInTheDocument();
        await goLive(op);
        await waitFor(() => expect(within(screen.getByTestId('op-tab-body-command')).queryByTestId('command-open')).toBeNull());
        expect(within(screen.getByTestId('op-tab-body-command')).getByRole('button', { name: 'Reassign Medic' })).toBeInTheDocument();
    });
});

describe('a refused role delete is said on its row', () => {
    it('the role comes back with the server’s words under it, not at the foot of the list', async () => {
        const op = lantern({ commandNodes: NODES });
        const body = await on('command', op);
        const w = hold('operation:delete_command_node');
        fireEvent.click(within(body).getByRole('button', { name: 'Edit Medic' }));
        fireEvent.click(within(within(body).getByTestId('command-open')).getByRole('button', { name: 'Delete' }));
        fireEvent.click(within(within(body).getByTestId('inline-ask')).getByRole('button', { name: 'Delete' }));
        await act(async () => { w.refuse(refusal('Medic is held by someone on the roster.')); });
        const alert = await within(body).findByText('Medic is held by someone on the roster.');
        const row = within(body).getAllByTestId('command-row').find((r) => r.textContent?.includes('Medic'));
        expect(row).toBeTruthy();
        // The words sit in the row's own list, right under it.
        expect((row as HTMLElement).nextElementSibling).toContainElement(alert);
    });
});

describe('the comms plan edits in its section, each line saving itself', () => {
    it('Edit opens it in place; a typed purpose saves the plan on leaving it; a removed net goes at once', async () => {
        const op = lantern({ commsPlan: [{ id: 'n1', provider: 'op_radio', purpose: 'OPS-LANTERN' }, { id: 'n2', provider: 'op_radio', purpose: 'Second net' }] });
        const body = await on('command', op);
        fireEvent.click(within(body).getByRole('button', { name: 'Edit' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        const editor = within(body).getByTestId('comms-plan-editor');
        const purpose = within(editor).getAllByRole('textbox', { name: 'Purpose' })[0];
        fireEvent.change(purpose, { target: { value: 'Command net' } });
        fireEvent.blur(purpose);
        await waitFor(() => expect(h.ops.updateOperationDetails).toHaveBeenCalledWith(op.id, { commsPlan: [
            expect.objectContaining({ id: 'n1', provider: 'op_radio', purpose: 'Command net' }), expect.objectContaining({ id: 'n2', purpose: 'Second net' }),
        ] }));
        fireEvent.click(within(editor).getByRole('button', { name: 'Remove net 2' }));
        await waitFor(() => expect(h.ops.updateOperationDetails).toHaveBeenLastCalledWith(op.id, { commsPlan: [expect.objectContaining({ id: 'n1', purpose: 'Command net' })] }), { timeout: 300 }); // a removal goes at once
    });

    it('Add a net puts the new line in place with the cursor in its Purpose', async () => {
        const body = await on('command', lantern());
        fireEvent.click(within(body).getByRole('button', { name: 'Edit' }));
        const editor = within(body).getByTestId('comms-plan-editor');
        const before = within(editor).getAllByRole('textbox', { name: 'Purpose' }).length;
        fireEvent.click(within(editor).getByRole('button', { name: 'Add a net' }));
        const purposes = within(editor).getAllByRole('textbox', { name: 'Purpose' });
        expect(purposes).toHaveLength(before + 1);
        expect(document.activeElement).toBe(purposes[before]);
    });

    it('a refusal is said in the section in the server\'s words', async () => {
        h.ops.updateOperationDetails.mockRejectedValue(refusal('Comms net #1 needs a name.'));
        const body = await on('command', lantern());
        fireEvent.click(within(body).getByRole('button', { name: 'Edit' }));
        const editor = within(body).getByTestId('comms-plan-editor');
        fireEvent.change(within(editor).getByRole('combobox', { name: 'Carrier' }), { target: { value: 'mumble' } });
        expect(await within(editor).findByRole('alert')).toHaveTextContent('Not saved. Comms net #1 needs a name.');
    });
});

describe('the order\'s details and Administer are two sections: opening one never takes the other away', () => {
    it('a template name typed in Administer stays while the pen opens the details beside it; Done on the details closes them alone', async () => {
        await on('mission', lantern());
        fireEvent.click(screen.getByTestId('op-gear'));
        const admin = await screen.findByTestId('administer');
        fireEvent.change(within(admin).getByLabelText(/Template name/), { target: { value: 'Night convoy' } });
        fireEvent.click(screen.getByRole('button', { name: 'Edit the name, time and place' }));
        expect(screen.getByTestId('order-details')).toBeInTheDocument();
        expect(within(screen.getByTestId('administer')).getByLabelText(/Template name/)).toHaveValue('Night convoy');
        expect(h.confirm).not.toHaveBeenCalled();
        fireEvent.click(within(screen.getByTestId('order-details')).getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(screen.queryByTestId('order-details')).toBeNull());
        expect(within(screen.getByTestId('administer')).getByLabelText(/Template name/)).toHaveValue('Night convoy');
    });
});

describe('a milestone time that does not parse holds the row open (verify fix 2026-11-23)', () => {
    it('Done keeps the row open with the words and sends nothing; put right, the time is sent and Done closes the row', async () => {
        const op = lantern({ scheduleEntries: [{ id: 4, operationId: 'op', label: 'Waypoint 3', scheduledTime: '2026-09-15T20:15:00.000Z', phaseId: 1, sortOrder: 0, createdAt: '' } as never] });
        const body = await on('execution', op);
        fireEvent.click(within(body).getByRole('button', { name: 'Waypoint 3' }));
        const open = within(body).getByTestId('milestone-open');
        const at = within(open).getByRole('textbox', { name: 'At' });
        fireEvent.change(at, { target: { value: '9pm' } });
        fireEvent.blur(at);
        await act(async () => { fireEvent.click(within(open).getByRole('button', { name: 'Done' })); });
        await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
        expect(within(body).getByTestId('milestone-open')).toBeInTheDocument();
        expect(within(open).getByText('Give the milestone a date and a 24-hour time, like 20:15.')).toBeInTheDocument();
        expect(h.rpc.mock.calls.some((c) => c[0] === 'operation:update_schedule_entry')).toBe(false);
        fireEvent.change(at, { target: { value: '2130' } });
        fireEvent.blur(at);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_schedule_entry', { operationId: op.id, entryId: 4, data: { scheduledTime: '2026-09-15T21:30:00.000Z' } }));
        await act(async () => { fireEvent.click(within(open).getByRole('button', { name: 'Done' })); });
        await waitFor(() => expect(within(body).queryByTestId('milestone-open')).toBeNull());
    });
});
