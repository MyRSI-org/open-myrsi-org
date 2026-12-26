import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// =============================================================================
// The tray's held row, against a mocked server. Every state the row draws, from the two reads it sends when the tray opens
// (one permission_holders for every held name, one my_access_asks).
//   - "Held by" and up to five MemberChips, "and others" past them; "Nobody holds this yet." only on a whole empty
//     answer; "Could not read who holds this." on a failed read or a name the server could not read, and no Ask then.
//   - none: Ask for access opens a required reason IN PLACE (no dialog) and Send; open: "Asked 3 Nov." and Withdraw;
//     declined: its words and Ask again, or "You can ask again on 10 Nov."; a withdrawal still cooling: the day only;
//   - a failed my_access_asks: "Could not read your requests." and no Ask;
//   - an act asks the inbox to read again and the row reads again; a notice naming the viewer reads again;
//   - a Client (by the role id) sends no read and sees the group word alone: no name, no button.
// heldRowModel's rules are pinned on their own at the end.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso?: string | null) => String(iso ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
    getStateSubset: vi.fn(),
    rpc: vi.fn(),
    openConsole: vi.fn(),
    roleId: 2,
    perms: new Set<string>(),
}));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: h.getStateSubset, rpc: h.rpc } }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, roleId: h.roleId, role: 'Member' }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { hr: { enabled: true } }, clientRoleId: 9 } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: true } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openConsole: h.openConsole, setActiveView: vi.fn() }) }));

const { default: WidgetTray } = await import('../components/views/home/WidgetTray');
const { INBOX_REFRESH_EVENT } = await import('../lib/inboxRefresh');
const { ASKABLE_WIDGETS } = await import('../lib/accessAsks');
const { heldRowModel, holdersOf, askStateOf, dayMonthWords } = await import('../components/views/home/heldRowModel');
type Groups = React.ComponentProps<typeof WidgetTray>['groups'];
type Spec = Groups['held'][number];

const NOW = Date.parse('2026-11-05T12:00:00.000Z');
const spec = (key: string, title: string, heldBy: string): Spec => ({ key, title, icon: 'fa-users', heldBy } as unknown as Spec);
const PEOPLE_OPS = spec('recruitment', 'PEOPLE OPS', 'members of People Ops');
const QUEUE = spec('open_queue', 'OPEN QUEUE', 'dispatchers and triage');
const groups = (held: Spec[]): Groups => ({ available: [], shown: [], held, off: [] } as unknown as Groups);

const person = (id: number) => ({ id, name: `Pilot ${id}`, avatarUrl: null });
const ok = (ids: number[], more = false) => ({ state: 'ok', ids, more });
let holders: Record<string, unknown> = {};
let people: Array<ReturnType<typeof person>> = [];
let asks: unknown[] = [];
let holdersFail = false;
let asksFail = false;

function serve() {
    h.getStateSubset.mockImplementation(async (q: string) => {
        if (q.startsWith('permission_holders&names=')) {
            if (holdersFail) throw Object.assign(new Error('Failed to fetch state subset'), { status: 500 });
            return { holders, people };
        }
        if (q === 'my_access_asks') {
            if (asksFail) throw Object.assign(new Error('Failed to fetch state subset'), { status: 500 });
            return { asks };
        }
        throw new Error(`unexpected read ${q}`);
    });
}
const reads = (prefix: string) => h.getStateSubset.mock.calls.filter(([q]) => String(q).startsWith(prefix));
const row = (key: string) => document.querySelector(`[data-tray-item="${key}"]`) as HTMLElement;
/** The names the row's chips print (a chip also carries its initials). */
const chipNames = (key: string) => [...row(key).querySelectorAll('[data-member-chip]')].map((c) => c.textContent?.match(/Pilot \d+/)?.[0]);
const mount = (held: Spec[] = [PEOPLE_OPS]) => render(<WidgetTray groups={groups(held)} onAdd={vi.fn()} now={NOW} />);
const settled = async (key = 'recruitment') => waitFor(() => {
    expect(row(key).querySelector('[data-held-holders="loading"]')).toBeNull();
    expect(row(key).querySelector('[data-held-ask="loading"]')).toBeNull();
});

beforeEach(() => {
    h.perms = new Set();
    h.getStateSubset.mockReset();
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({ data: { id: 'a1', at: '2026-11-05T12:00:00.000Z' } });
    h.roleId = 2;
    holders = { 'hr:view': ok([3, 1]), 'request:triage': ok([]), 'request:dispatch': ok([4]), 'request:manage_responders': ok([]) };
    people = [person(1), person(3), person(4)];
    asks = [];
    holdersFail = false;
    asksFail = false;
    serve();
});
afterEach(cleanup);

describe('who holds it', () => {
    it('sends ONE holders read for every held name and ONE asks read; names the holders as chips in member id order', async () => {
        mount([PEOPLE_OPS, QUEUE]);
        await settled();
        expect(reads('permission_holders')).toHaveLength(1);
        expect(reads('permission_holders')[0][0]).toBe(`permission_holders&names=${encodeURIComponent('hr:view,request:triage,request:dispatch,request:manage_responders')}`);
        expect(reads('my_access_asks')).toHaveLength(1);
        expect(chipNames('recruitment')).toEqual(['Pilot 1', 'Pilot 3']);
        expect(within(row('recruitment')).getByText('Held by')).toBeInTheDocument();
        expect(within(row('recruitment')).queryByText('and others')).toBeNull();
        // Any of the queue's three names opens it: their holders together.
        expect(chipNames('open_queue')).toEqual(['Pilot 4']);
    });

    it('draws at most five, then "and others"', async () => {
        holders['hr:view'] = ok([1, 2, 3, 4, 5, 6], true);
        people = [1, 2, 3, 4, 5, 6].map(person);
        mount();
        await settled();
        expect(row('recruitment').querySelectorAll('[data-member-chip]')).toHaveLength(5);
        expect(within(row('recruitment')).getByText('and others')).toBeInTheDocument();
    });

    it('says "Nobody holds this yet." only on a whole empty answer, and still offers the ask', async () => {
        holders['hr:view'] = ok([]);
        mount();
        await settled();
        expect(within(row('recruitment')).getByText('Nobody holds this yet.')).toBeInTheDocument();
        expect(within(row('recruitment')).getByRole('button', { name: 'Ask for access' })).toBeInTheDocument();
    });

    it('a failed read says "Could not read who holds this." and hides Ask; so does a name the server could not read', async () => {
        holdersFail = true;
        mount();
        await settled();
        expect(within(row('recruitment')).getByText('Could not read who holds this.')).toBeInTheDocument();
        expect(within(row('recruitment')).queryByText('Nobody holds this yet.')).toBeNull();
        expect(within(row('recruitment')).queryByRole('button', { name: 'Ask for access' })).toBeNull();
        cleanup();

        holdersFail = false;
        holders['request:triage'] = { state: 'unavailable' };
        mount([QUEUE]);
        await settled('open_queue');
        expect(within(row('open_queue')).getByText('Could not read who holds this.')).toBeInTheDocument();
        expect(row('open_queue').querySelectorAll('[data-member-chip]')).toHaveLength(0);
        expect(within(row('open_queue')).queryByRole('button', { name: 'Ask for access' })).toBeNull();
    });
});

describe('the ask', () => {
    it('opens a required reason in place, refuses an empty one, sends it, asks the inbox to read again and reads the row again', async () => {
        const refreshed = vi.fn();
        window.addEventListener(INBOX_REFRESH_EVENT, refreshed);
        mount();
        await settled();
        fireEvent.click(within(row('recruitment')).getByRole('button', { name: 'Ask for access' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        const reason = within(row('recruitment')).getByLabelText('Why do you need it?');
        // The reason being typed never goes into a report's picture.
        expect(reason.closest('[data-held-form]')).toHaveAttribute('data-capture', 'secret');
        expect(reason).toBeRequired();
        expect(reason).toHaveAttribute('maxLength', '300');
        fireEvent.click(within(row('recruitment')).getByRole('button', { name: 'Send' }));
        expect(within(row('recruitment')).getByRole('alert')).toHaveTextContent('Say why you need it.');
        expect(h.rpc).not.toHaveBeenCalled();

        asks = [{ id: 'a1', key: 'recruitment', status: 'open', at: '2026-11-03T09:00:00.000Z' }];
        fireEvent.change(reason, { target: { value: '  I run our recruiting nights.  ' } });
        await act(async () => { fireEvent.click(within(row('recruitment')).getByRole('button', { name: 'Send' })); });
        expect(h.rpc).toHaveBeenCalledWith('personnel:ask_access', { key: 'recruitment', reason: 'I run our recruiting nights.' });
        expect(refreshed).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(within(row('recruitment')).getByText('Asked 3 Nov. Whoever can give it has been told.')).toBeInTheDocument());
        expect(reads('my_access_asks')).toHaveLength(2);
        expect(within(row('recruitment')).queryByRole('button', { name: 'Ask for access' })).toBeNull();
        window.removeEventListener(INBOX_REFRESH_EVENT, refreshed);
    });

    it("a refusal is the server's own words under the row", async () => {
        // The dispatcher's answer to a refusal (tests/accessAskRefusalStatus.test.ts): a 400, its words and the ref.
        h.rpc.mockRejectedValue(Object.assign(new Error('You already asked. (ref: r1)'), { status: 400 }));
        mount();
        await settled();
        fireEvent.click(within(row('recruitment')).getByRole('button', { name: 'Ask for access' }));
        fireEvent.change(within(row('recruitment')).getByLabelText('Why do you need it?'), { target: { value: 'Recruiting' } });
        await act(async () => { fireEvent.click(within(row('recruitment')).getByRole('button', { name: 'Send' })); });
        expect(within(row('recruitment')).getByRole('alert')).toHaveTextContent('You already asked.');
        // Sweep: a refusal can mean the ask moved, so the row reads again (mutant: drop isAskRefusal's onMoved, red here).
        await waitFor(() => expect(reads('my_access_asks')).toHaveLength(2));
    });

    it('a refused Withdraw reads the row again, so an ask closed elsewhere follows the server; a 5xx does not read again', async () => {
        asks = [{ id: 'a7', key: 'recruitment', status: 'open', at: '2026-11-03T09:00:00.000Z' }];
        h.rpc.mockRejectedValueOnce(Object.assign(new Error('Server error'), { status: 503 }));
        mount();
        await settled();
        await act(async () => { fireEvent.click(within(row('recruitment')).getByRole('button', { name: 'Withdraw' })); });
        expect(reads('my_access_asks')).toHaveLength(1);
        h.rpc.mockRejectedValueOnce(Object.assign(new Error('This ask was already closed. (ref: r2)'), { status: 400 }));
        asks = [];
        await act(async () => { fireEvent.click(within(row('recruitment')).getByRole('button', { name: 'Withdraw' })); });
        await waitFor(() => expect(within(row('recruitment')).getByRole('button', { name: 'Ask for access' })).toBeInTheDocument());
        expect(reads('my_access_asks')).toHaveLength(2);
    });

    it('an open ask reads its date and Withdraw, which withdraws it by id and reads again', async () => {
        asks = [{ id: 'a7', key: 'recruitment', status: 'open', at: '2026-11-03T09:00:00.000Z' }];
        mount();
        await settled();
        expect(within(row('recruitment')).getByText('Asked 3 Nov. Whoever can give it has been told.')).toBeInTheDocument();
        asks = [];
        await act(async () => { fireEvent.click(within(row('recruitment')).getByRole('button', { name: 'Withdraw' })); });
        expect(h.rpc).toHaveBeenCalledWith('personnel:withdraw_access_ask', { id: 'a7' });
        await waitFor(() => expect(within(row('recruitment')).getByRole('button', { name: 'Ask for access' })).toBeInTheDocument());
    });

    it('a decline reads its words, then "You can ask again on" its day while it cools, or Ask again once it has', async () => {
        asks = [{ id: 'a2', key: 'recruitment', status: 'declined', at: '2026-11-03T09:00:00.000Z', words: 'Ask your unit lead first.', askAgainAt: '2026-11-10T09:00:00.000Z' }];
        mount();
        await settled();
        expect(within(row('recruitment')).getByText('Declined 3 Nov: Ask your unit lead first.')).toBeInTheDocument();
        // The words are the asker's and the giver's alone, so a report's picture leaves them out.
        expect(within(row('recruitment')).getByText('Declined 3 Nov: Ask your unit lead first.')).toHaveAttribute('data-capture', 'secret');
        expect(within(row('recruitment')).getByText('You can ask again on 10 Nov.')).toBeInTheDocument();
        expect(within(row('recruitment')).queryByRole('button', { name: /ask/i })).toBeNull();
        cleanup();

        asks = [{ id: 'a2', key: 'recruitment', status: 'declined', at: '2026-10-20T09:00:00.000Z', words: 'Not this month.' }];
        mount();
        await settled();
        expect(within(row('recruitment')).getByText('Declined 20 Oct: Not this month.')).toBeInTheDocument();
        expect(within(row('recruitment')).getByRole('button', { name: 'Ask again' })).toBeInTheDocument();
    });

    it('a withdrawal still cooling says the day only; a failed asks read says so and hides Ask', async () => {
        asks = [{ id: 'a3', key: 'recruitment', status: 'withdrawn', at: '2026-11-05T09:00:00.000Z', askAgainAt: '2026-11-06T09:00:00.000Z' }];
        mount();
        await settled();
        expect(within(row('recruitment')).getByText('You can ask again on 6 Nov.')).toBeInTheDocument();
        expect(within(row('recruitment')).queryByRole('button', { name: /ask/i })).toBeNull();
        cleanup();

        asksFail = true;
        mount();
        await settled();
        expect(within(row('recruitment')).getByText('Could not read your requests.')).toBeInTheDocument();
        expect(within(row('recruitment')).queryByRole('button', { name: /ask/i })).toBeNull();
    });

    it('a notice naming the viewer reads the row again', async () => {
        mount();
        await settled();
        asks = [{ id: 'a4', key: 'recruitment', status: 'declined', at: '2026-11-04T09:00:00.000Z', words: 'No.', askAgainAt: '2026-11-11T09:00:00.000Z' }];
        await act(async () => { window.dispatchEvent(new Event('app:realtime:notification-update')); });
        await waitFor(() => expect(within(row('recruitment')).getByText('Declined 4 Nov: No.')).toBeInTheDocument());
        expect(reads('my_access_asks')).toHaveLength(2);
        expect(reads('permission_holders')).toHaveLength(2);
    });
});

describe('a Client', () => {
    it('sends no read and sees the group word alone: no name, no button', async () => {
        h.roleId = 9;
        mount([PEOPLE_OPS, QUEUE]);
        await act(async () => {});
        expect(h.getStateSubset).not.toHaveBeenCalled();
        expect(within(row('recruitment')).getByText('Held by members of People Ops.')).toBeInTheDocument();
        expect(row('recruitment').querySelectorAll('[data-member-chip]')).toHaveLength(0);
        expect(screen.queryByRole('button', { name: /ask|withdraw/i })).toBeNull();
    });
});

describe('heldRowModel', () => {
    const T = ASKABLE_WIDGETS.recruitment;
    const answer = (h1: unknown, ppl = [person(1)]) => ({ status: 'ok' as const, answer: { holders: { 'hr:view': h1 } as never, people: ppl } });

    it('an id the answer could not name is "and others", never a gap; nothing named while more exist is unavailable', () => {
        expect(holdersOf(T, answer(ok([1, 2])))).toEqual({ kind: 'named', people: [person(1)], more: true });
        expect(holdersOf(T, answer(ok([], true)))).toEqual({ kind: 'unavailable' });
        expect(holdersOf(T, answer(ok([2]), []))).toEqual({ kind: 'unavailable' });
    });

    it("the latest ask for the key decides; a decline's wait that has passed offers Ask again", () => {
        const read = { status: 'ok' as const, asks: [
            { id: 'n', key: 'recruitment', status: 'declined' as const, at: '2026-10-01T00:00:00.000Z', words: 'No', askAgainAt: '2026-11-05T11:00:00.000Z' },
            { id: 'o', key: 'recruitment', status: 'open' as const, at: '2026-09-01T00:00:00.000Z' },
        ] };
        expect(askStateOf(T, read, NOW)).toEqual({ kind: 'declined', at: '2026-10-01T00:00:00.000Z', words: 'No', againAt: null });
        expect(heldRowModel(T, answer(ok([1])), read, NOW).mayAsk).toBe(true);
        expect(heldRowModel(T, answer(ok([1])), read, Date.parse('2026-11-05T10:00:00.000Z')).mayAsk).toBe(false);
        expect(askStateOf(T, { status: 'ok', asks: [{ id: 'g', key: 'recruitment', status: 'granted', at: '2026-10-01T00:00:00.000Z' }] }, NOW)).toEqual({ kind: 'none' });
    });

    it("an ask through a twin key is this row's ask: the People Ops page and the People Ops widget are one access", () => {
        const read = { status: 'ok' as const, asks: [{ id: 'p', key: 'view:people-ops', status: 'open' as const, at: '2026-11-03T09:00:00.000Z' }] };
        expect(askStateOf(T, read, NOW)).toEqual({ kind: 'open', id: 'p', at: '2026-11-03T09:00:00.000Z' });
        expect(heldRowModel(T, answer(ok([1])), read, NOW).mayAsk).toBe(false);
        expect(askStateOf(ASKABLE_WIDGETS.open_queue, read, NOW)).toEqual({ kind: 'none' });
    });

    it('dates are the day and month in the viewer\'s zone', () => {
        expect(dayMonthWords('2026-11-03T23:30:00.000Z', 'UTC')).toBe('3 Nov');
        expect(dayMonthWords('2026-11-03T23:30:00.000Z', 'Australia/Sydney')).toBe('4 Nov');
        expect(dayMonthWords('2026-11-03T23:30:00.000Z', 'Not/AZone')).toBe('3 Nov');
    });
});

// The off row names the module in the Admin console's word, for every module a widget rides.
describe("the tray's off row", () => {
    it('Operations, Intelligence and People Ops off: each row and its switch name the module', async () => {
        const { HOME_WIDGETS } = await import('../components/views/home/widgetRegistry');
        h.perms = new Set(['admin:access', 'admin:config:features']);
        const off = [HOME_WIDGETS.operations, HOME_WIDGETS.intel, HOME_WIDGETS.recruitment, HOME_WIDGETS.marketplace];
        render(<WidgetTray groups={{ available: [], shown: [], held: [], off } as unknown as Groups} onAdd={vi.fn()} now={NOW} />);
        for (const [key, word] of [['operations', 'Operations'], ['intel', 'Intelligence'], ['recruitment', 'People Ops'], ['marketplace', 'Marketplace']] as const) {
            const line = row(key);
            expect(line).toHaveTextContent(`${word} is off`);
            expect(line).not.toHaveTextContent('That module');
            expect(within(line).getByRole('button', { name: `Turn ${word} on in the Admin console` })).toBeInTheDocument();
        }
    });
});
