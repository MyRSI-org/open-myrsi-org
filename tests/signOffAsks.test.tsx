import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within, act, fireEvent } from '@testing-library/react';

// =============================================================================
// Sign-off's "Every ask to join" is honest; a failed `academy:list_enrollment_requests` is Unavailable in words with
// Try again, never "Nobody is waiting for a place."; the empty line only on a read that succeeded. The real queue,
// not a mock of it.
// =============================================================================

const h = vi.hoisted(() => ({
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    addToast: vi.fn(),
    fmt: Object.assign((iso: string) => `at(${iso})`, { date: (iso: string) => `d(${iso.slice(0, 10)})`, time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } }),
}));
const ok = <T,>(data: T) => ({ state: 'ok' as const, data });
const meta = (n: number) => ({ cap: 50, returned: n, saturated: false, oldestIncludedAt: null });
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async () => ({
            academySignoff: {
                curricula: ok({ rows: [], meta: meta(0) }), recommended: ok({ rows: [], meta: meta(0) }),
                notAwarded: ok({ rows: [], canAward: true }), managers: ok({ count: 1 }),
            },
        }),
    },
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, isFetching: {}, members: [] }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: async () => true }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: vi.fn(), replaceAcademy: vi.fn() }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 55, name: 'Kell' }, hasPermission: () => true }), useFormatDate: () => h.fmt }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-testid="member-chip">{person?.name}</span>,
    MemberAvatar: () => null,
}));

import SignOffPage from '../components/views/academy/signoff/SignOffPage';

beforeEach(() => {
    h.rpc.mockReset();
    h.addToast.mockReset();
});

describe('Sign-off: Every ask to join', () => {
    it('a failed read is Unavailable with Try again, never "Nobody is waiting"; Try again reads it, and none only then', async () => {
        h.rpc.mockImplementation(async (a: string) => { if (a === 'academy:list_enrollment_requests') throw new Error('down'); return {}; });
        render(<SignOffPage />);
        const card = await screen.findByTestId('signoff-asks');
        await waitFor(() => expect(within(card).getByTestId('asks-unavailable')).toHaveTextContent("Couldn't read the asks to join."));
        expect(card).not.toHaveTextContent(/Nobody is waiting/);
        expect(h.rpc).toHaveBeenCalledWith('academy:list_enrollment_requests', {});
        h.rpc.mockImplementation(async () => []);
        await act(async () => { within(card).getByRole('button', { name: 'Try again' }).click(); });
        await waitFor(() => expect(card).toHaveTextContent(/Nobody is waiting for a place\./));
        expect(within(card).queryByTestId('asks-unavailable')).toBeNull();
    });

    it('a read that answers draws the asks', async () => {
        h.rpc.mockImplementation(async (a: string) => (a === 'academy:list_enrollment_requests'
            ? [{ id: 'q1', student: { id: 7, name: 'Mira Sovik' }, courseTitle: 'SAR II', sessionTitle: 'Intake 4', createdAt: new Date().toISOString(), message: null }]
            : {}));
        render(<SignOffPage />);
        const card = await screen.findByTestId('signoff-asks');
        await waitFor(() => expect(card).toHaveTextContent('Mira Sovik'));
        expect(within(card).getByRole('button', { name: 'Give a place' })).toBeInTheDocument();
        expect(within(card).queryByTestId('asks-unavailable')).toBeNull();
    });
    it('Give a place sends the decision; Decline asks why first, then sends the reason the learner will see', async () => {
        const ask = { id: 'q1', student: { id: 7, name: 'Mira Sovik', avatarUrl: '' }, courseTitle: 'SAR II', sessionTitle: null, createdAt: new Date(Date.now() - 9 * 86_400_000).toISOString(), message: null };
        h.rpc.mockImplementation(async (a: string) => (a === 'academy:list_enrollment_requests' ? [ask] : {}));
        render(<SignOffPage />);
        const card = await screen.findByTestId('signoff-asks');
        await waitFor(() => expect(card).toHaveTextContent('asked 9 days ago'));
        expect(within(card).getByText('asked 9 days ago')).toHaveClass('text-warn');
        // Sweep: on a phone the facts stack and every separator dot is hidden, so none dangles at a line's end.
        const meta = within(card).getByTestId('ask-meta');
        expect(meta).toHaveClass('max-md:flex-col');
        const dots = within(meta).getAllByText('·');
        expect(dots.length).toBeGreaterThan(0);
        for (const d of dots) expect(d).toHaveClass('max-md:hidden');
        await act(async () => { within(card).getByRole('button', { name: 'Give a place' }).click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:decide_enrollment_request', { requestId: 'q1', approve: true, reason: null });
        expect(h.rpc).not.toHaveBeenCalledWith('academy:decide_enrollment_request', expect.objectContaining({ approve: false }));
        await act(async () => { within(card).getByRole('button', { name: 'Decline' }).click(); });
        const why = within(card).getByLabelText(/Why/);
        expect(card).toHaveTextContent('Mira Sovik will see it.');
        fireEvent.change(why, { target: { value: '  This intake is full.  ' } });
        await act(async () => { within(card).getByRole('button', { name: 'Decline the ask' }).click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:decide_enrollment_request', { requestId: 'q1', approve: false, reason: 'This intake is full.' });
    });

    // Sweep: a refusal is said in its own words, never with the support reference the RPC client appends.
    it('a refused decision says the server’s words without " (ref: <id>)"', async () => {
        const ask = { id: 'q1', student: { id: 7, name: 'Mira Sovik' }, courseTitle: 'SAR II', sessionTitle: null, createdAt: new Date().toISOString(), message: null };
        h.rpc.mockImplementation(async (a: string) => {
            if (a === 'academy:list_enrollment_requests') return [ask];
            throw new Error('That ask was already answered. (ref: 0f9e8d7c-1a2b-4c3d-9e8f-001122334455)');
        });
        render(<SignOffPage />);
        const card = await screen.findByTestId('signoff-asks');
        await waitFor(() => expect(card).toHaveTextContent('Mira Sovik'));
        await act(async () => { within(card).getByRole('button', { name: 'Give a place' }).click(); });
        await waitFor(() => expect(h.addToast).toHaveBeenCalled());
        expect(h.addToast.mock.calls.at(-1)![0]).toBe('That ask was already answered.');
    });
});

// =============================================================================
// A decision stands in the place of the row's two acts from the press; the row stays until a read that began after the
// answer, the count is the read's, and a refusal gives the acts (and a decline's reason) back.
// =============================================================================
describe('Sign-off: a decision paints, then settles', () => {
    const held = () => { let yes: (v?: unknown) => void = () => undefined; let no: (e: Error) => void = () => undefined; const p = new Promise<unknown>((a, b) => { yes = a; no = b; }); return { p, yes, no }; };
    const ask = (id: string, name: string) => ({ id, student: { id: 7, name, avatarUrl: '' }, courseTitle: 'SAR II', sessionTitle: null, createdAt: new Date().toISOString(), message: null });
    const mountAsks = async (list: () => Promise<unknown>, decide: () => Promise<unknown>) => {
        h.rpc.mockImplementation((a: string) => (a === 'academy:list_enrollment_requests' ? list() : a === 'academy:decide_enrollment_request' ? decide() : Promise.resolve({})));
        render(<SignOffPage />);
        const card = await screen.findByTestId('signoff-asks');
        await waitFor(() => expect(within(card).getAllByTestId('ask-row').length).toBeGreaterThan(0));
        return card;
    };

    it('Place given from the press, in the row; a read begun before a later answer never lands after it', async () => {
        const decided = held(); const second = held(); const decisions = [decided, second]; const late = held(); const after = held();
        const lists: Array<() => Promise<unknown>> = [async () => [ask('q1', 'Mira Sovik'), ask('q2', 'Nils Ek')], () => late.p, () => after.p];
        const card = await mountAsks(() => lists.shift()!(), () => decisions.shift()!.p);
        const row = (n: number) => within(card).getAllByTestId('ask-row')[n];
        fireEvent.click(within(row(0)).getByRole('button', { name: 'Give a place' }));
        expect(within(row(0)).getByTestId('ask-decided')).toHaveTextContent('Place given');
        expect(within(row(0)).queryByRole('button')).toBeNull();
        expect(within(row(1)).getByRole('button', { name: 'Give a place' })).toBeEnabled();
        expect(within(card).getAllByTestId('ask-row')).toHaveLength(2);
        await act(async () => { decided.yes({}); });
        // The read after the answer is out: the row still says it, its acts are not offered again.
        expect(within(row(0)).getByTestId('ask-decided')).toBeInTheDocument();
        // The second decision is answered, then the first one's read lands: it began before, and knows nothing of it.
        await act(async () => { fireEvent.click(within(row(1)).getByRole('button', { name: 'Give a place' })); });
        await act(async () => { second.yes({}); });
        await act(async () => { late.yes([ask('q2', 'Nils Ek')]); });
        expect(within(card).getAllByTestId('ask-decided')).toHaveLength(2);
        await act(async () => { after.yes([]); });
        expect(within(card).queryAllByTestId('ask-row')).toHaveLength(0);
        expect(card).toHaveTextContent('Nobody is waiting for a place.');
    });

    it('a double click on Decline the ask declines one: the form folds and the next row\'s Give a place comes up under the finger', async () => {
        const card = await mountAsks(async () => [ask('q1', 'Mira Sovik'), ask('q2', 'Nils Ek')], () => new Promise(() => undefined));
        fireEvent.click(within(card).getAllByRole('button', { name: 'Decline' })[0]);
        fireEvent.click(within(card).getByRole('button', { name: 'Decline the ask' }));
        fireEvent.click(within(card).getByRole('button', { name: 'Give a place' }));
        await act(async () => undefined);
        expect(within(card).getAllByTestId('ask-decided').map((d) => d.textContent)).toEqual(['Declined']);
        expect(h.rpc.mock.calls.filter(([a]) => a === 'academy:decide_enrollment_request')).toHaveLength(1);
    });

    it('two places given one after the other are two', async () => {
        const card = await mountAsks(async () => [ask('q1', 'Mira Sovik'), ask('q2', 'Nils Ek')], () => new Promise(() => undefined));
        fireEvent.click(within(card).getAllByRole('button', { name: 'Give a place' })[0]);
        fireEvent.click(within(card).getAllByRole('button', { name: 'Give a place' })[0]);
        expect(within(card).getAllByTestId('ask-decided')).toHaveLength(2);
    });

    it('a refused decline gives its reason back to its own row, never another ask\'s form: that form stays as it is, and sends what was written in it', async () => {
        const decided = held();
        const sent: unknown[] = [];
        h.rpc.mockImplementation((a: string, p: unknown) => {
            if (a === 'academy:list_enrollment_requests') return Promise.resolve([ask('q1', 'Mira Sovik'), ask('q2', 'Nils Ek')]);
            if (a !== 'academy:decide_enrollment_request') return Promise.resolve({});
            sent.push(p);
            return sent.length === 1 ? decided.p : new Promise(() => undefined);
        });
        render(<SignOffPage />);
        const card = await screen.findByTestId('signoff-asks');
        await waitFor(() => expect(within(card).getAllByTestId('ask-row')).toHaveLength(2));
        fireEvent.click(within(card).getAllByRole('button', { name: 'Decline' })[0]);
        fireEvent.change(within(card).getByLabelText(/Why/), { target: { value: 'Mira: failed the medical.' } });
        fireEvent.click(within(card).getByRole('button', { name: 'Decline the ask' }));
        // Nils Ek's form is opened, blank, while the first is out.
        fireEvent.click(within(card).getByRole('button', { name: 'Decline' }));
        expect(card).toHaveTextContent('Nils Ek will see it.');
        await act(async () => { decided.no(new Error('Try again in a moment.')); });
        expect(card).toHaveTextContent('Nils Ek will see it.');
        // Each row keeps its own form; Mira's comes back with her reason, Nils's stays blank.
        const rows = within(card).getAllByTestId('ask-row');
        expect(within(rows[0]).getByLabelText(/Why/)).toHaveValue('Mira: failed the medical.');
        expect(within(rows[1]).getByLabelText(/Why/)).toHaveValue('');
        await act(async () => { await new Promise((r) => setTimeout(r, 550)); });
        fireEvent.click(within(rows[1]).getByRole('button', { name: 'Decline the ask' }));
        await act(async () => undefined);
        expect(sent[1]).toEqual({ requestId: 'q2', approve: false, reason: null });
    });

    // A decision closes only its own row's form, and only once it is answered.
    it('a decline form with a reason on one ask survives Give a place on another, answered or refused', async () => {
        const outcomes = [held(), held()];
        const card = await mountAsks(async () => [ask('q1', 'Mira Sovik'), ask('q2', 'Nils Ek')], () => outcomes.shift()!.p);
        const rows = () => within(card).getAllByTestId('ask-row');
        fireEvent.click(within(rows()[1]).getByRole('button', { name: 'Decline' }));
        fireEvent.change(within(rows()[1]).getByLabelText(/Why/), { target: { value: 'Nils: no medical yet.' } });
        const refused = outcomes[0];
        fireEvent.click(within(rows()[0]).getByRole('button', { name: 'Give a place' }));
        expect(within(rows()[1]).getByLabelText(/Why/)).toHaveValue('Nils: no medical yet.');
        await act(async () => { refused.no(new Error('That ask was already answered.')); });
        expect(within(rows()[1]).getByLabelText(/Why/)).toHaveValue('Nils: no medical yet.');
        await act(async () => { await new Promise((r) => setTimeout(r, 550)); });
        const answered = outcomes[0];
        fireEvent.click(within(rows()[0]).getByRole('button', { name: 'Give a place' }));
        await act(async () => { answered.yes({}); });
        expect(within(rows()[1]).getByLabelText(/Why/)).toHaveValue('Nils: no medical yet.');
    });

    it('two declines out and both refused: each row gets its own reason back', async () => {
        const outcomes = [held(), held()];
        const [first, second] = outcomes;
        const card = await mountAsks(async () => [ask('q1', 'Mira Sovik'), ask('q2', 'Nils Ek')], () => outcomes.shift()!.p);
        const rows = () => within(card).getAllByTestId('ask-row');
        fireEvent.click(within(rows()[0]).getByRole('button', { name: 'Decline' }));
        fireEvent.click(within(rows()[1]).getByRole('button', { name: 'Decline' }));
        fireEvent.change(within(rows()[0]).getByLabelText(/Why/), { target: { value: 'Mira: intake full.' } });
        fireEvent.change(within(rows()[1]).getByLabelText(/Why/), { target: { value: 'Nils: no medical yet.' } });
        fireEvent.click(within(rows()[0]).getByRole('button', { name: 'Decline the ask' }));
        await act(async () => { await new Promise((r) => setTimeout(r, 550)); });
        fireEvent.click(within(rows()[1]).getByRole('button', { name: 'Decline the ask' }));
        expect(within(card).getAllByTestId('ask-decided')).toHaveLength(2);
        await act(async () => { first.no(new Error('Try again in a moment.')); });
        await act(async () => { second.no(new Error('Try again in a moment.')); });
        expect(within(rows()[0]).getByLabelText(/Why/)).toHaveValue('Mira: intake full.');
        expect(within(rows()[1]).getByLabelText(/Why/)).toHaveValue('Nils: no medical yet.');
    });

    it('a refused decline opens again with the reason that was written, in the server\'s words', async () => {
        const decided = held();
        const card = await mountAsks(async () => [ask('q1', 'Mira Sovik')], () => decided.p);
        fireEvent.click(within(card).getByRole('button', { name: 'Decline' }));
        fireEvent.change(within(card).getByLabelText(/Why/), { target: { value: 'This intake is full.' } });
        fireEvent.click(within(card).getByRole('button', { name: 'Decline the ask' }));
        expect(within(card).getByTestId('ask-decided')).toHaveTextContent('Declined');
        expect(within(card).queryByLabelText(/Why/)).toBeNull();
        await act(async () => { decided.no(new Error('That ask was already answered.')); });
        expect(within(card).queryByTestId('ask-decided')).toBeNull();
        expect(within(card).getByLabelText(/Why/)).toHaveValue('This intake is full.');
        expect(h.addToast.mock.calls.at(-1)![0]).toBe('That ask was already answered.');
    });
});
