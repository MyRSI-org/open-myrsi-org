import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// =============================================================================
// Admin Console › People › Access asks (`people-asks`), on admin:config:roles, the permission that gives.
//   - the page: absent without the permission and for a Client by the role id; its id carries no dot, so the owed row's link
//     (lib/accessAsks.ts ACCESS_ASKS_PAGE_LINK) is a link notify() keeps and the console opens;
//   - a row: the member as a MemberChip, the widget or page asked for in its word, the reason, when;
//   - the ways to give it are drawn only for a viewer they open for (Change their role: the record's Manage tab; Permission sets);
//   - Decline opens in the row and needs words; the list reads again; a member who holds it now is said in words;
//   - "Nobody is waiting." only on a read that succeeded; a failed read is Unavailable with Try again; the Pager.
// =============================================================================

const h = vi.hoisted(() => ({
    getStateSubset: vi.fn(),
    rpc: vi.fn(),
    addToast: vi.fn(),
    openConsole: vi.fn(),
    perms: new Set<string>(),
}));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: h.getStateSubset, rpc: h.rpc } }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openConsole: h.openConsole, setActiveView: vi.fn() }) }));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: false, features: {}, governmentsEnabled: false }),
}));
vi.mock('../components/views/admin/console/shell/ConsolePage', () => ({
    default: ({ children }: { children?: React.ReactNode }) => <div data-console-page-stub="">{children}</div>,
}));

const { default: AccessAsksPage } = await import('../components/views/admin/console/people/AccessAsksPage');
const { canOpenPage, consolePagesFor, placeOf } = await import('../lib/adminConsole/pages');
const { canOpenConsolePage } = await import('../lib/navManifest');
const { ACCESS_ASKS_PAGE_LINK } = await import('../lib/accessAsks');
const { isNotificationLink } = await import('../lib/notificationSpine');
const { parseAddress } = await import('../lib/addressable');
const { INBOX_REFRESH_EVENT } = await import('../lib/inboxRefresh');

const ask = (id: string, memberId: number, key: string, reason: string) => ({
    id, member: { id: memberId, name: `Pilot ${memberId}`, avatarUrl: null }, memberId, key, reason, at: '2026-11-03T09:00:00.000Z',
});
const A1 = ask('a1', 42, 'recruitment', 'I run our recruiting nights.');
const A2 = ask('a2', 43, 'view:operations', 'I lead the Friday mining op.');
let pages: Record<string, { asks: unknown[]; next: string | null }> = {};
let fail = false;

function serve() {
    h.getStateSubset.mockImplementation(async (q: string) => {
        if (!q.startsWith('access_asks')) throw new Error(`unexpected read ${q}`);
        if (fail) throw Object.assign(new Error('Failed to fetch state subset'), { status: 500 });
        const after = q.includes('&after=') ? decodeURIComponent(q.split('&after=')[1]) : '';
        const p = pages[after] ?? { asks: [], next: null };
        return { asks: p.asks, meta: { cap: 50, returned: p.asks.length, saturated: p.next !== null, oldestIncludedAt: null }, next: p.next };
    });
}
const mount = () => render(<AccessAsksPage page="people-asks" item={null} />);
const rowOf = (id: string) => document.querySelector(`[data-access-ask="${id}"]`) as HTMLElement;
const queueReads = () => h.getStateSubset.mock.calls.length;

beforeEach(() => {
    h.getStateSubset.mockReset();
    h.rpc.mockReset();
    h.addToast.mockReset();
    h.openConsole.mockReset();
    h.perms = new Set(['admin:config:roles']);
    h.rpc.mockResolvedValue({ data: { id: 'a1', outcome: 'declined' } });
    pages = { '': { asks: [A1, A2], next: null } };
    fail = false;
    serve();
});
afterEach(cleanup);

describe('the page', () => {
    const ctx = (held: string[], isClient = false) => ({ hasPermission: (p: string) => held.includes(p), isClient, features: {}, governmentsEnabled: false });

    it('opens on admin:config:roles alone, never for a Client, and sits in People', () => {
        expect(canOpenPage([], 'people-asks', () => true)).toBe(false);
        expect(canOpenPage(['admin:view:roster', 'hr:view'], 'people-asks', () => true)).toBe(false);
        expect(canOpenPage(['admin:config:roles'], 'people-asks', () => true)).toBe(true);
        expect(consolePagesFor(['admin:config:roles'], () => true)).toContain('people-asks');
        expect(canOpenConsolePage('people-asks', ctx(['admin:config:roles']))).toBe(true);
        expect(canOpenConsolePage('people-asks', ctx(['admin:config:roles'], true))).toBe(false);
        expect(placeOf('people-asks')).toBe('Admin console › People › Access asks');
    });

    it("the owed row's link carries the id as it is and opens this page", () => {
        expect('people-asks').not.toContain('.');
        expect(isNotificationLink(ACCESS_ASKS_PAGE_LINK)).toBe(true);
        expect(parseAddress(ACCESS_ASKS_PAGE_LINK)).toMatchObject({ view: 'admin', page: 'people-asks' });
    });
});

describe('the rows', () => {
    it('each row is the member as a chip, what they asked for in its word, the reason and when', async () => {
        mount();
        await waitFor(() => expect(rowOf('a1')).toBeTruthy());
        expect(within(rowOf('a1')).getByText('Pilot 42')).toBeInTheDocument();
        expect(rowOf('a1').querySelector('[data-member-chip]')).not.toBeNull();
        expect(within(rowOf('a1')).getByText('People Ops')).toBeInTheDocument();
        expect(within(rowOf('a1')).getByText('“I run our recruiting nights.”')).toBeInTheDocument();
        expect(within(rowOf('a1')).getByText(/^Asked /)).toBeInTheDocument();
        expect(within(rowOf('a2')).getByText('Operations')).toBeInTheDocument();
    });

    it('the ways to give it are drawn only where the viewer may open them', async () => {
        mount();
        await waitFor(() => expect(rowOf('a1')).toBeTruthy());
        expect(within(rowOf('a1')).getByRole('button', { name: 'Permission sets' })).toBeInTheDocument();
        expect(within(rowOf('a1')).queryByRole('button', { name: 'Change their role' })).toBeNull();
        cleanup();

        h.perms = new Set(['admin:config:roles', 'admin:view:roster', 'admin:user:update_role']);
        mount();
        await waitFor(() => expect(rowOf('a1')).toBeTruthy());
        fireEvent.click(within(rowOf('a1')).getByRole('button', { name: 'Change their role' }));
        expect(h.openConsole).toHaveBeenCalledWith('people.members', '42', 'manage');
        fireEvent.click(within(rowOf('a1')).getByRole('button', { name: 'Permission sets' }));
        expect(h.openConsole).toHaveBeenCalledWith('people.sets', null);
    });

    it('Decline opens in the row, needs words, sends them, asks the inbox to read again and reads the list again', async () => {
        const refreshed = vi.fn();
        window.addEventListener(INBOX_REFRESH_EVENT, refreshed);
        mount();
        await waitFor(() => expect(rowOf('a1')).toBeTruthy());
        fireEvent.click(within(rowOf('a1')).getByRole('button', { name: 'Decline' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        const words = within(rowOf('a1')).getByLabelText('Why it was declined');
        expect(words).toBeRequired();
        fireEvent.click(within(rowOf('a1')).getByRole('button', { name: 'Decline' }));
        expect(within(rowOf('a1')).getByRole('alert')).toHaveTextContent('Say why it was declined.');
        expect(h.rpc).not.toHaveBeenCalled();

        fireEvent.change(words, { target: { value: ' Ask your unit lead first. ' } });
        pages = { '': { asks: [A2], next: null } };
        await act(async () => { fireEvent.click(within(rowOf('a1')).getByRole('button', { name: 'Decline' })); });
        expect(h.rpc).toHaveBeenCalledWith('personnel:decline_access_ask', { id: 'a1', words: 'Ask your unit lead first.' });
        expect(refreshed).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(rowOf('a1')).toBeNull());
        expect(rowOf('a2')).toBeTruthy();
        expect(h.addToast).not.toHaveBeenCalled();
        window.removeEventListener(INBOX_REFRESH_EVENT, refreshed);
    });

    it('a member who holds it now is said in words; a refusal is the server\'s words in the row', async () => {
        h.rpc.mockResolvedValueOnce({ data: { id: 'a1', outcome: 'granted', message: 'They have it now, so the ask was closed.' } });
        mount();
        await waitFor(() => expect(rowOf('a1')).toBeTruthy());
        fireEvent.click(within(rowOf('a1')).getByRole('button', { name: 'Decline' }));
        fireEvent.change(within(rowOf('a1')).getByLabelText('Why it was declined'), { target: { value: 'No' } });
        await act(async () => { fireEvent.click(within(rowOf('a1')).getByRole('button', { name: 'Decline' })); });
        expect(h.addToast).toHaveBeenCalledWith('They have it now, so the ask was closed.', null, '', { variant: 'info' });

        h.rpc.mockRejectedValueOnce(Object.assign(new Error('This ask was already closed. (ref: r1)'), { status: 400 }));
        fireEvent.click(within(rowOf('a2')).getByRole('button', { name: 'Decline' }));
        fireEvent.change(within(rowOf('a2')).getByLabelText('Why it was declined'), { target: { value: 'No' } });
        const beforeRefusal = queueReads();
        await act(async () => { fireEvent.click(within(rowOf('a2')).getByRole('button', { name: 'Decline' })); });
        expect(within(rowOf('a2')).getByRole('alert')).toHaveTextContent('This ask was already closed.');
        // Sweep: the refusal can mean the ask closed under the viewer, so the list reads again (mutant: drop it, red here).
        await waitFor(() => expect(queueReads()).toBe(beforeRefusal + 1));
    });
});

describe('honest results and the pager', () => {
    it('"Nobody is waiting." only on a read that succeeded', async () => {
        pages = { '': { asks: [], next: null } };
        mount();
        await waitFor(() => expect(screen.getByText('Nobody is waiting.')).toBeInTheDocument());
        cleanup();

        fail = true;
        mount();
        await waitFor(() => expect(document.querySelector('[data-console-unavailable]')).not.toBeNull());
        expect(screen.queryByText('Nobody is waiting.')).toBeNull();
        const before = queueReads();
        fail = false;
        pages = { '': { asks: [A1], next: null } };
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
        await waitFor(() => expect(rowOf('a1')).toBeTruthy());
        expect(queueReads()).toBe(before + 1);
    });

    it('a second page is read by its cursor through the Pager', async () => {
        pages = { '': { asks: [A1], next: 'cur-1' }, 'cur-1': { asks: [A2], next: null } };
        mount();
        await waitFor(() => expect(rowOf('a1')).toBeTruthy());
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Next/ })); });
        await waitFor(() => expect(rowOf('a2')).toBeTruthy());
        expect(h.getStateSubset).toHaveBeenLastCalledWith('access_asks&after=cur-1');
        expect(rowOf('a1')).toBeNull();
    });

    // Sweep (recorded item): exactly 50 open asks give page 1 a cursor and an empty page 2, which said "Nobody is waiting."
    // Mutant: the page-2 words back to "Nobody is waiting." goes red here.
    it('an empty later page says nobody else is waiting, never that nobody is', async () => {
        pages = { '': { asks: [A1], next: 'cur-1' }, 'cur-1': { asks: [], next: null } };
        mount();
        await waitFor(() => expect(rowOf('a1')).toBeTruthy());
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Next/ })); });
        await waitFor(() => expect(screen.getByText('Nobody else is waiting.')).toBeInTheDocument());
        expect(screen.queryByText('Nobody is waiting.')).toBeNull();
    });
});
