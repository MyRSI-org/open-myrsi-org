import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup, act } from '@testing-library/react';
import type { HydratedOperation } from '../types';
import { abilitiesOf } from '../components/views/operations/shell/shellModel';
import { OPERATION_DETAIL_REFRESH_EVENT } from '../components/views/operations/debrief/debriefClient';
import { INTENT_WORDS } from '../lib/operations/intent';
import { lantern, participant, thresher } from './fixtures/opShellFixtures';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The intent bar (v15's RSVP returns as I'm in / Maybe / Can't)
// =============================================================================
// Every answer goes through the server's `operation:set_intent` (the client never decides the roster): I'm in puts
// you on the roster with no seat needed (also while live: the seatless join), Maybe and Can't are an answer and never
// a roster row. Giving up a held seat is said before it is sent. On the roster with the operation live the answer is
// said ("You're in") and Can't make it is Stand down: off the seat (release_seat), still on the operation. The
// server's refusals are shown in its words. Concluded, a PIN stub or no view permission: no bar.

const h = vi.hoisted(() => ({
    rpc: vi.fn(),
    readNow: vi.fn<(id: string) => Promise<void>>(async () => undefined),
    releaseSeat: vi.fn(async () => ({ left: false, slotId: 21 })),
    confirm: vi.fn(async () => true),
}));

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 2 }, hasPermission: () => true }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ releaseSeat: h.releaseSeat, readOperationNow: h.readNow }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: vi.fn() }) }));

const { default: IntentBar } = await import('../components/views/operations/roster/IntentBar');

const OFF = { staff: false, deputy: false, onRoster: false };
const ON = { staff: false, deputy: false, onRoster: true };

let refreshes: string[] = [];
const onRefresh = (e: Event) => { refreshes.push((e as CustomEvent<{ operationId: string }>).detail.operationId); };

beforeEach(() => {
    refreshes = [];
    window.addEventListener(OPERATION_DETAIL_REFRESH_EVENT, onRefresh);
    h.rpc.mockReset();
    h.rpc.mockImplementation(async (_a: string, p: { intent?: string }) => ({ intent: p.intent }));
    h.readNow.mockClear();
    h.releaseSeat.mockClear();
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
});
afterEach(() => {
    window.removeEventListener(OPERATION_DETAIL_REFRESH_EVENT, onRefresh);
    cleanup();
});

function bar(op: HydratedOperation, meId = 11) {
    const onGoTo = vi.fn();
    render(<IntentBar operation={op} abilities={abilitiesOf(op, { id: meId, organizationId: 'org-1' })} onGoTo={onGoTo} />);
    return { onGoTo };
}
const answer = (name: string) => within(within(screen.getByTestId('intent-bar')).getByRole('group')).getByRole('button', { name });

describe('the three answers, before go-live', () => {
    it('none given: none checked; each answer is one set_intent, then the operation is read again', async () => {
        const op = lantern({ viewer: OFF, myIntent: null });
        bar(op);
        expect(screen.getByRole('group', { name: 'Coming?' })).toBeInTheDocument();
        for (const name of ["I'm in", 'Maybe', "Can't"]) expect(answer(name)).toHaveAttribute('aria-pressed', 'false');
        fireEvent.click(answer('Maybe'));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:set_intent', { operationId: op.id, intent: 'maybe' }));
        await waitFor(() => expect(refreshes).toContain(op.id));
        expect(h.readNow).toHaveBeenCalledWith(op.id);
        fireEvent.click(answer("I'm in"));
        await waitFor(() => expect(h.rpc).toHaveBeenLastCalledWith('operation:set_intent', { operationId: op.id, intent: 'in' }));
    });

    it('the answer given is checked: the roster row is "in" whatever is stored; pressing it again sends nothing', () => {
        bar(lantern({ viewer: OFF, myIntent: 'cant' }));
        expect(answer("Can't")).toHaveAttribute('aria-pressed', 'true');
        expect(screen.queryByTestId('intent-unread')).toBeNull();
        fireEvent.click(answer("Can't"));
        expect(h.rpc).not.toHaveBeenCalled();
        cleanup();
        bar(lantern({ viewer: ON, myIntent: 'maybe' }), 10);
        expect(answer("I'm in")).toHaveAttribute('aria-pressed', 'true');
        expect(answer('Maybe')).toHaveAttribute('aria-pressed', 'false');
    });

    it('an answer that could not be read (absent) checks nothing and says so; any press still asks the server', async () => {
        const op = lantern({ viewer: OFF });
        bar(op);
        for (const name of ["I'm in", 'Maybe', "Can't"]) expect(answer(name)).toHaveAttribute('aria-pressed', 'false');
        expect(screen.getByTestId('intent-unread')).toHaveTextContent("Couldn't read your answer.");
        fireEvent.click(answer("I'm in"));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:set_intent', { operationId: op.id, intent: 'in' }));
    });

    it('leaving the roster gives up a held seat: said first, and a "no" sends nothing', async () => {
        const op = lantern({ viewer: ON });
        h.confirm.mockImplementation(async () => false);
        bar(op, 2);
        fireEvent.click(answer("Can't"));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Give up your seat?', message: 'Vanduul-Bait · Seat 1 · Pilot opens for someone else.' })));
        expect(h.rpc).not.toHaveBeenCalled();
        h.confirm.mockImplementation(async () => true);
        fireEvent.click(answer('Maybe'));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:set_intent', { operationId: op.id, intent: 'maybe' }));
    });

    it('the server\'s refusal is shown in its words (no room left, a leave the record will not allow)', async () => {
        h.rpc.mockRejectedValueOnce(new Error(INTENT_WORDS.full));
        bar(lantern({ viewer: OFF, myIntent: null }));
        fireEvent.click(answer("I'm in"));
        expect(await screen.findByTestId('intent-refusal')).toHaveTextContent('This operation has no room left.');
    });

    it('the role leaving its box saves at once; a refusal keeps it open with the server\'s words, and Done waits', async () => {
        const op = lantern({ viewer: ON, participants: [participant(1), participant(10, { roleRequested: '' })] });
        h.rpc.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'OP_PHASE', body: { message: 'The order is frozen.' } }));
        bar(op, 10);
        fireEvent.click(screen.getByTestId('intent-role'));
        const form = screen.getByTestId('intent-role-form');
        const box = within(form).getByLabelText("Role I'd like");
        fireEvent.change(box, { target: { value: 'Pilot' } });
        fireEvent.blur(box);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:set_intent', { operationId: op.id, intent: 'in', role: 'Pilot' }), { timeout: 300 });
        await waitFor(() => expect(within(form).getByRole('alert')).toHaveTextContent('The order is frozen.'));
        fireEvent.click(within(form).getByRole('button', { name: 'Done' }));
        expect(screen.getByTestId('intent-role-form')).toBeInTheDocument();
    });

    it("a role left for Maybe: the role's write lands before the answer is sent, so the member ends on Maybe", async () => {
        const op = lantern({ viewer: ON, participants: [participant(1), participant(10, { roleRequested: '' })] });
        let landRole!: () => void;
        h.rpc.mockImplementationOnce(() => new Promise((res) => { landRole = () => res({ intent: 'in' }); }));
        bar(op, 10);
        fireEvent.click(screen.getByTestId('intent-role'));
        const box = within(screen.getByTestId('intent-role-form')).getByLabelText("Role I'd like");
        fireEvent.change(box, { target: { value: 'Pilot' } });
        fireEvent.blur(box);
        fireEvent.click(answer('Maybe'));
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(h.rpc.mock.calls.map((c) => c[1])).toEqual([{ operationId: op.id, intent: 'in', role: 'Pilot' }]);
        await act(async () => { landRole(); await Promise.resolve(); });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(2));
        expect(h.rpc.mock.calls[1][1]).toEqual({ operationId: op.id, intent: 'maybe' });
    });

    it('a role still waiting for its pause when Maybe is pressed goes first, at once', async () => {
        const op = lantern({ viewer: ON, participants: [participant(1), participant(10, { roleRequested: '' })] });
        bar(op, 10);
        fireEvent.click(screen.getByTestId('intent-role'));
        fireEvent.change(within(screen.getByTestId('intent-role-form')).getByLabelText("Role I'd like"), { target: { value: 'Pilot' } });
        await act(async () => { fireEvent.click(answer('Maybe')); await Promise.resolve(); await Promise.resolve(); });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(2), { timeout: 400 });
        expect(h.rpc.mock.calls.map((c) => c[1])).toEqual([
            { operationId: op.id, intent: 'in', role: 'Pilot' },
            { operationId: op.id, intent: 'maybe' },
        ]);
    });

    it('a role queued behind its own write still out, then Maybe: the queued role goes before the answer, so the member ends on Maybe', async () => {
        const op = lantern({ viewer: ON, participants: [participant(1), participant(10, { roleRequested: '' })] });
        let landRole!: () => void;
        h.rpc.mockImplementationOnce(() => new Promise((res) => { landRole = () => res({ intent: 'in' }); }));
        bar(op, 10);
        fireEvent.click(screen.getByTestId('intent-role'));
        const box = within(screen.getByTestId('intent-role-form')).getByLabelText("Role I'd like");
        fireEvent.change(box, { target: { value: 'Pilot' } });
        fireEvent.blur(box); // the role's write is out
        fireEvent.change(box, { target: { value: 'Pilot lead' } });
        fireEvent.blur(box); // the press on Maybe takes the focus: queued behind the write still out
        fireEvent.click(answer('Maybe'));
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(h.rpc).toHaveBeenCalledTimes(1);
        await act(async () => { landRole(); await Promise.resolve(); await Promise.resolve(); });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(3));
        expect(h.rpc.mock.calls.map((c) => c[1])).toEqual([
            { operationId: op.id, intent: 'in', role: 'Pilot' },
            { operationId: op.id, intent: 'in', role: 'Pilot lead' },
            { operationId: op.id, intent: 'maybe' },
        ]);
    });

    it('once in: "Role I\'d like" (v15\'s role request) is saved through the same call', async () => {
        const op = lantern({ viewer: ON, participants: [participant(1), participant(10, { roleRequested: '' })] });
        bar(op, 10);
        fireEvent.click(screen.getByTestId('intent-role'));
        const form = screen.getByTestId('intent-role-form');
        expect(within(form).queryByRole('button', { name: 'Save' })).toBeNull();
        fireEvent.change(within(form).getByLabelText("Role I'd like"), { target: { value: '  Medic ' } });
        // It saves on the pause, with no Save button; Done closes it, showing the role as saved.
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:set_intent', { operationId: op.id, intent: 'in', role: 'Medic' }), { timeout: timeBudget(2000) });
        await waitFor(() => expect(within(form).getByRole('status')).toHaveTextContent('Saved'));
        fireEvent.click(within(form).getByRole('button', { name: 'Done' }));
        expect(screen.getByTestId('intent-role')).toHaveTextContent('Role: Medic');
        cleanup();
        bar(lantern({ viewer: ON, participants: [participant(10, { roleRequested: 'Medic' })] }), 10);
        expect(screen.getByTestId('intent-role')).toHaveTextContent('Role: Medic');
        cleanup();
        // Not in: no role.
        bar(lantern({ viewer: OFF, myIntent: 'maybe' }));
        expect(screen.queryByTestId('intent-role')).toBeNull();
    });
});

// The answer shows pressed at the press and stands until the read AFTER the write (the detail's own, whose viewer flags
// are a new object with every read); never back to unanswered in between, and never past a newer read.
describe('the answer paints, then settles', () => {
    const at = (over: Partial<HydratedOperation>) => lantern({ viewer: { ...OFF }, myIntent: null, ...over });
    const shown = (op: HydratedOperation) => <IntentBar operation={op} abilities={abilitiesOf(op, { id: 11, organizationId: 'org-1' })} onGoTo={vi.fn()} />;
    const pressed = () => ["I'm in", 'Maybe', "Can't"].filter((n) => answer(n).getAttribute('aria-pressed') === 'true');

    it('Maybe is pressed at once, through the answer and a list row that lands first, until the detail read', async () => {
        let land!: () => void;
        const answered = new Promise<{ intent: string }>((res) => { land = () => res({ intent: 'maybe' }); });
        h.rpc.mockImplementationOnce(() => answered);
        const before = at({});
        const { rerender } = render(shown(before));
        fireEvent.click(answer('Maybe'));
        expect(pressed()).toEqual(['Maybe']);
        expect(answer('Maybe')).not.toBeDisabled();
        await act(async () => { land(); await Promise.resolve(); await Promise.resolve(); });
        expect(pressed()).toEqual(['Maybe']);
        // The list row landed first: the detail's flags and answer are still the old read's.
        rerender(shown({ ...before, participants: [...(before.participants ?? [])] }));
        expect(pressed()).toEqual(['Maybe']);
        // The detail read after the write.
        rerender(shown(at({ myIntent: 'maybe' })));
        expect(pressed()).toEqual(['Maybe']);
    });

    it('a newer read wins: another tab answered since, so the paint never survives it', async () => {
        const before = at({});
        const { rerender } = render(shown(before));
        await act(async () => { fireEvent.click(answer("I'm in")); });
        expect(pressed()).toEqual(["I'm in"]);
        rerender(shown(at({ myIntent: 'cant' })));
        expect(pressed()).toEqual(["Can't"]);
    });

    it('an answer belongs to its operation: the next one opened is never drawn with it', async () => {
        h.rpc.mockImplementationOnce(() => new Promise(() => undefined));
        const { rerender } = render(shown(at({})));
        fireEvent.click(answer('Maybe'));
        expect(pressed()).toEqual(['Maybe']);
        rerender(shown(at({ id: '99999999-0000-4000-8000-000000000001' })));
        expect(pressed()).toEqual([]);
    });

    it('a refusal takes the answer back and says the server\'s words', async () => {
        h.rpc.mockRejectedValueOnce(new Error(INTENT_WORDS.full));
        render(shown(at({ myIntent: 'maybe' })));
        await act(async () => { fireEvent.click(answer("I'm in")); });
        expect(pressed()).toEqual(['Maybe']);
        expect(screen.getByTestId('intent-refusal')).toHaveTextContent('This operation has no room left.');
    });
});

describe('while live', () => {
    it('off the roster: I\'m in joins now, no seat needed (the seatless join); Maybe and Can\'t stay answers', async () => {
        const op = thresher({ viewer: OFF, myIntent: null });
        bar(op, 13);
        expect(screen.getByRole('group', { name: 'Live now' })).toBeInTheDocument();
        fireEvent.click(answer("I'm in"));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:set_intent', { operationId: op.id, intent: 'in' }));
        expect(screen.queryByTestId('intent-role')).toBeNull();
    });

    it('on the roster with a seat: "You\'re in", the seat, and Stand down (off the seat, still on the operation)', async () => {
        const op = thresher({ viewer: ON });
        bar(op, 2);
        const b = screen.getByTestId('intent-bar');
        expect(b).toHaveTextContent("You're in");
        expect(screen.getByTestId('intent-seat')).toHaveTextContent('Vanduul-Bait · Seat 1 · Pilot');
        expect(screen.queryByRole('group')).toBeNull();
        fireEvent.click(within(b).getByRole('button', { name: 'Stand down' }));
        await waitFor(() => expect(h.releaseSeat).toHaveBeenCalledWith(op.id));
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Stand down?' }));
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('on the roster without a seat: "No seat", and Take a seat opens Admin & Logistics', () => {
        const { onGoTo } = bar(thresher({ viewer: ON }), 10);
        expect(screen.getByTestId('intent-seat')).toHaveTextContent('No seat');
        fireEvent.click(screen.getByRole('button', { name: 'Take a seat' }));
        expect(onGoTo).toHaveBeenCalledWith('admin');
    });
});

