// The card for myrsi.org in the Admin console: what it says in every state, and that nothing goes out without a press.
import React from 'react';
import { act as reactAct, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ rpc: vi.fn(), may: true, confirm: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => h.may }), useFormatDate: () => (iso: string) => iso.slice(11, 16) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm }) }));
const { default: MyrsiLink } = await import('../components/open/MyrsiLink');

const AT = Date.UTC(2026, 11, 26, 12, 0, 0);
const connection = (over: object = {}) => ({
    address: 'https://ops.example.org', account: 'jo.halloran', switches: { members: true, orgs: true, directory: false }, said: { what: 'ok', at: AT }, card: 'waiting', reason: null, owed: null,
    nextAt: AT + 8 * 3_600_000, sentAt: AT, dueIn: 8 * 3_600_000, ...over,
});
const listing = { name: 'Lyra Freight', description: 'We haul.', focusAreas: ['Cargo', 'Escort'], recruitment: 'Open', rsiOrgId: 'LYRA', discordInvite: 'AbC123', picture: 'UklGRg==' };
const on = (over: object = {}) => ({ mayChange: true, on: true, kept: true, address: 'https://ops.example.org', offer: null, preview: { v: 1, members: 7, orgs: true, directory: false, listing }, connection: connection(), allies: { state: 'off', takesRequests: false, paused: null, failures: 0, lastOkAt: null, live: 0, held: 0 }, ...over });
const answers = (view: unknown, act?: unknown) => h.rpc.mockImplementation(async (a: string) => { if (a === 'admin:myrsi_link') return view; if (act instanceof Error) throw act; return act; });
const calls = () => h.rpc.mock.calls.filter(([a]) => a !== 'admin:myrsi_link');
beforeEach(() => { h.rpc.mockReset(); h.confirm.mockReset().mockResolvedValue(true); h.may = true; });

describe('the card for myrsi.org', () => {
    it('switched off in the settings: what it is, which setting turns it on, and nothing to press', async () => {
        answers({ mayChange: true, on: false, kept: false });
        render(<MyrsiLink />);
        expect(await screen.findByText(/set MYRSI_LINK to on in the server's settings and restart/)).toBeInTheDocument();
        expect(screen.getByText(/Nothing is sent\./)).toBeInTheDocument();
        expect(screen.queryByRole('button')).toBeNull();
        expect(screen.queryByText(/Still connected/)).toBeNull();
    });
    it('switched off while connected says what myrsi.org still has', async () => {
        answers({ mayChange: true, on: false, kept: true });
        render(<MyrsiLink />);
        expect(await screen.findByText(/stops showing this server after 30 days and deletes it after 90/)).toBeInTheDocument();
    });
    it('not connected: what connecting sends at once, one warning, and the code goes only with Connect', async () => {
        answers({ mayChange: true, on: true, kept: false, address: 'https://ops.example.org', offer: 'first' }, on({ connection: connection({ switches: { members: false, orgs: false, directory: false }, card: null }), preview: { v: 1, members: null, orgs: false, directory: false, listing: null } }));
        render(<MyrsiLink />);
        expect(await screen.findByText(/Connecting sends this server's address/)).toHaveTextContent('https://ops.example.org');
        expect(screen.getByText(/Only use a code you generated yourself/)).toBeInTheDocument();
        const box = screen.getByLabelText(/^Code/);
        expect(box).toHaveAttribute('data-capture', 'secret');
        expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
        fireEvent.change(box, { target: { value: 'pasted' } });
        expect(calls()).toEqual([]);
        fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
        expect(await screen.findByText('jo.halloran')).toBeInTheDocument();
        expect(calls()).toEqual([['admin:connect_myrsi', { code: 'pasted' }]]);
        expect(screen.getByRole('status')).toHaveTextContent('Connected.');
        expect(screen.getAllByRole('switch').map((s) => s.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false', 'false']);
        expect(screen.queryByLabelText(/^Code/)).toBeNull();
    });
    it('a refused code says why and stays in the box', async () => {
        answers({ mayChange: true, on: true, kept: false, address: 'https://ops.example.org', offer: 'first' }, new Error('This code does not work.'));
        render(<MyrsiLink />);
        fireEvent.change(await screen.findByLabelText(/^Code/), { target: { value: 'pasted' } });
        fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('This code does not work.');
        expect(screen.getByLabelText(/^Code/)).toHaveValue('pasted');
    });
    it('without a usable APP_URL there is no box', async () => {
        answers({ mayChange: true, on: true, kept: false, address: null, offer: 'first' });
        render(<MyrsiLink />);
        expect(await screen.findByText(/APP_URL has to be the https address/)).toBeInTheDocument();
        expect(screen.queryByRole('textbox')).toBeNull();
    });
    it('connected: whose account, the three switches, exactly what is sent, and how it went', async () => {
        answers(on());
        render(<MyrsiLink />);
        expect((await screen.findByText('jo.halloran')).closest('p')).toHaveTextContent('Account jo.halloran. Not yours? Disconnect.');
        expect(screen.getAllByRole('switch').map((s) => s.getAttribute('aria-checked'))).toEqual(['true', 'true', 'false', 'false']);
        const sent = within(screen.getByTestId('myrsi-sent'));
        for (const words of ['https://ops.example.org', '7', 'Lyra Freight', 'We haul.', 'Cargo, Escort', 'Open', 'LYRA', 'AbC123']) expect(sent.getByText(words)).toBeInTheDocument();
        expect(sent.getByRole('img')).toHaveAttribute('src', 'data:image/webp;base64,UklGRg==');
        expect(sent.getByText(/with changes made in Branding/)).toBeInTheDocument();
        expect(screen.getByText(/yours can be guessed/)).toBeInTheDocument();
        expect(screen.getByText('Last sent 12:00. Next at 20:00.')).toBeInTheDocument();
        expect(screen.queryByText('myrsi.org took the last message.')).toBeNull();
        expect(screen.getByText(/Your card is awaiting review/)).toBeInTheDocument();
        expect(calls()).toEqual([]);
    });
    it('a switch acts at once, and one taken back but not confirmed says so', async () => {
        answers(on(), on({ connection: connection({ switches: { members: true, orgs: false, directory: false }, owed: 'off', said: { what: 'unreachable', at: AT } }) }));
        render(<MyrsiLink />);
        fireEvent.click(await screen.findByRole('switch', { name: 'Show our card on the public list of orgs' }));
        expect(await screen.findByText(/^Off here\. myrsi\.org has not confirmed yet\./)).toHaveTextContent('press Remove on your myrsi.org account');
        expect(screen.getByText('myrsi.org could not be reached.')).toBeInTheDocument();
        expect(calls()).toEqual([['admin:switch_myrsi', { which: 'orgs', on: false }]]);
    });
    it('Send now, and Disconnect only after a question', async () => {
        answers(on(), { mayChange: true, on: true, kept: false, address: 'https://ops.example.org', offer: 'first', gone: true });
        h.confirm.mockResolvedValueOnce(false);
        render(<MyrsiLink />);
        expect(await screen.findByRole('button', { name: 'Send now' })).toBeEnabled();
        fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
        await waitFor(() => { expect(h.confirm).toHaveBeenCalledTimes(1); });
        expect(calls()).toEqual([]);
        fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
        expect(await screen.findByRole('status')).toHaveTextContent("myrsi.org has deleted this server's data");
        expect(calls()).toEqual([['admin:disconnect_myrsi', {}]]);
    });
    it('a refused card says what to change', async () => {
        answers(on({ connection: connection({ card: 'refused', reason: 'link' }) }));
        render(<MyrsiLink />);
        expect(await screen.findByText('Your card was not accepted because of a link. Change it in Branding, then press Send now.')).toBeInTheDocument();
    });
    it.each([[null, "This server's address changed"], ['leaving', 'Off here. myrsi.org has not confirmed yet']])('at another address (%s): a copy is told to change nothing, and only Disconnect is there to press', async (offer, title) => {
        answers(on({ address: 'https://test.example.org', offer, preview: null, connection: connection(offer ? { owed: 'leave', said: { what: 'unreachable', at: AT } } : {}) }));
        render(<MyrsiLink />);
        expect(await screen.findByText(title)).toBeInTheDocument();
        const card = screen.getByTestId('myrsi-link');
        expect(card).toHaveTextContent('If this is a copy of your server, change nothing here. Disconnect would take the real one off myrsi.org. If you moved,');
        expect(card).not.toHaveTextContent(/every eight hours|made in Branding|keeps trying|tries again|Couldn't load/);
        expect(screen.queryByRole('switch')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument();
    });
    it('a Disconnect that was refused says why', async () => {
        answers(on({ offer: 'leaving', connection: connection({ owed: 'leave', said: { what: 'clock', at: AT } }) }));
        const { unmount } = render(<MyrsiLink />);
        expect(await screen.findByText(/Check this server's clock/)).toHaveTextContent('This server keeps trying.');
        unmount();
        answers(on({ offer: 'leaving', connection: connection({ owed: 'leave' }) }));
        render(<MyrsiLink />);
        await screen.findByText('Off here. myrsi.org has not confirmed yet');
        expect(screen.queryByText(/took the last message/)).toBeNull();
    });
    it('a message of the eight hours that failed is tried again, and says so', async () => {
        answers(on({ connection: connection({ said: { what: 'closed', at: AT } }) }));
        render(<MyrsiLink />);
        expect(await screen.findByText('myrsi.org is not taking messages from servers at the moment. This server tries again.')).toBeInTheDocument();
    });
    it.each([['leaving', 'Off here. myrsi.org has not confirmed yet', false], ['stopped', 'myrsi.org does not know this server any more', true], ['key', 'The saved key cannot be opened', true], ['gone', 'This server has to be connected again', true]])('%s: says so and takes a new code', async (offer, words, leave) => {
        answers(on({ offer }));
        render(<MyrsiLink />);
        expect(await screen.findByText(words)).toBeInTheDocument();
        expect(screen.getByLabelText(/^Code/)).toBeInTheDocument();
        expect(screen.queryByRole('switch')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Disconnect' }) !== null).toBe(leave);
    });
    it('a connect that a Disconnect overtook is not called connected', async () => {
        answers({ mayChange: true, on: true, kept: false, address: 'https://ops.example.org', offer: 'first' }, { mayChange: true, on: true, kept: false, address: 'https://ops.example.org', offer: 'first' });
        render(<MyrsiLink />);
        fireEvent.change(await screen.findByLabelText(/^Code/), { target: { value: 'pasted' } });
        fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
        await waitFor(() => { expect(screen.getByLabelText(/^Code/)).toHaveValue(''); });
        expect(screen.queryByRole('status')).toBeNull();
    });
    it('what cannot be read is said, never drawn as empty', async () => {
        answers(on({ preview: null }));
        const { unmount } = render(<MyrsiLink />);
        expect(await screen.findByText(/Couldn't load what is sent/)).toBeInTheDocument();
        unmount();
        h.rpc.mockRejectedValue(new Error('no'));
        render(<MyrsiLink />);
        expect(await screen.findByText("Couldn't load the connection to myrsi.org")).toBeInTheDocument();
        answers(on());
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByText('jo.halloran')).toBeInTheDocument();
    });
    it('shows nothing to anyone else', async () => {
        answers({ mayChange: false });
        const { container, unmount } = render(<MyrsiLink />);
        await waitFor(() => expect(h.rpc).toHaveBeenCalled());
        expect(container).toBeEmptyDOMElement();
        unmount();
        h.rpc.mockClear();
        h.may = false;
        render(<MyrsiLink />);
        expect(h.rpc).not.toHaveBeenCalled();
    });
});

describe('while something is owed', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });
    const wait = (ms: number) => reactAct(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const looks = () => h.rpc.mock.calls.length - calls().length;
    const waiting = (over: object = {}) => on({ connection: connection({ owed: 'off', dueIn: 58_000, nextAt: AT + 58_000, ...over }) });

    it('waiting for the minute is no fault, and the page finds out by itself when it is done', async () => {
        answers(waiting());
        render(<MyrsiLink />);
        await wait(0);
        expect(screen.getByText('Sending in about a minute.')).toBeInTheDocument();
        expect(screen.queryByText(/has not confirmed|Remove/)).toBeNull();
        await wait(50_000);
        expect(looks()).toBe(1);
        answers(on());
        await wait(15_000);
        expect(looks()).toBe(2);
        expect(screen.queryByText(/about a minute/)).toBeNull();
        // Nothing is owed: it does not ask again
        await wait(24 * 3_600_000);
        expect(looks()).toBe(2);
    });
    it('told that it was too soon is no fault either, and nobody is sent to press Remove', async () => {
        answers(waiting({ said: { what: 'slow_down', at: AT } }));
        render(<MyrsiLink />);
        await wait(0);
        expect(screen.getByText('Sending in about a minute.')).toBeInTheDocument();
        expect(screen.queryByText(/has not confirmed|Remove|less than a minute ago/)).toBeNull();
    });
    it('Send now within the minute says that it goes', async () => {
        answers(on(), waiting({ owed: 'change' }));
        render(<MyrsiLink />);
        await wait(0);
        fireEvent.click(screen.getByRole('button', { name: 'Send now' }));
        await wait(0);
        expect(screen.getByText('Sending in about a minute.')).toBeInTheDocument();
    });
    it('looks when the tab is seen again, never while it is not, and goes on after a look that failed', async () => {
        const seen = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        answers(waiting({ said: { what: 'unreachable', at: AT }, dueIn: 0 }));
        render(<MyrsiLink />);
        await wait(3_600_000);
        expect(looks()).toBe(1);
        seen.mockReturnValue('visible');
        h.rpc.mockRejectedValueOnce(new Error('no'));
        fireEvent(document, new Event('visibilitychange'));
        await wait(0);
        expect(looks()).toBe(2);
        expect(screen.getByText(/^Off here\. myrsi\.org has not confirmed yet\./)).toBeInTheDocument();
        // Tried every few minutes there: never asked for more often than twice a minute here
        for (let i = 0; i < 10; i += 1) await wait(30_000);
        expect(looks()).toBeGreaterThanOrEqual(10);
        expect(looks()).toBeLessThanOrEqual(12);
        seen.mockRestore();
    });
    it('a switch that is on is never called off', async () => {
        answers(waiting({ owed: 'change', said: { what: 'unreachable', at: AT }, dueIn: 0 }));
        render(<MyrsiLink />);
        await wait(0);
        expect(screen.getByText('myrsi.org has not confirmed yet. This server keeps trying.')).toBeInTheDocument();
    });
});

describe('alliances on the card', () => {
    const allies = (over: object = {}) => ({ state: 'on', takesRequests: true, paused: null, failures: 0, lastOkAt: null, live: 0, held: 0, ...over });
    const box = async () => within(await screen.findByTestId('myrsi-allies'));
    it('off at first; one press switches them on, and only then is there a switch for requests', async () => {
        answers(on({ allies: allies({ state: 'off' }) }), on({ allies: allies() }));
        render(<MyrsiLink />);
        expect((await box()).getAllByRole('switch')).toHaveLength(1);
        fireEvent.click((await box()).getByRole('switch', { name: /Alliances with orgs on myrsi.org/ }));
        await waitFor(() => expect(calls()).toEqual([['admin:switch_myrsi', { which: 'allies', on: true }]]));
        fireEvent.click(await screen.findByRole('switch', { name: 'Requests from other orgs' }));
        await waitFor(() => expect(calls()[1]).toEqual(['admin:switch_myrsi', { which: 'requests', on: false }]));
    });
    it('cannot be switched off with any alive, and Disconnect names what it ends', async () => {
        h.confirm.mockResolvedValue(false);
        answers(on({ allies: allies({ live: 3 }) }));
        render(<MyrsiLink />);
        expect((await box()).getByRole('switch', { name: /Alliances with orgs/ })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalled());
        expect(h.confirm.mock.calls[0][0].message).toMatch(/This ends the 3 alliances on myrsi\.org.*use Connect again/);
        expect(calls()).toEqual([]);
    });
    it('a database without the update, or one that cannot be read, has no switch', async () => {
        answers(on({ allies: allies({ state: 'update' }) }));
        render(<MyrsiLink />);
        expect((await box()).getByText(/Run update-16\.1\.sql/)).toBeInTheDocument();
        expect((await box()).queryByRole('switch')).toBeNull();
        cleanup();
        answers(on({ allies: null }));
        render(<MyrsiLink />);
        expect((await box()).getByText("Couldn't load alliances")).toBeInTheDocument();
        expect((await box()).queryByRole('switch')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalled());
        expect(h.confirm.mock.calls[0][0].message).toMatch(/^This ends every alliance on myrsi\.org/);
    });
    it('Connect again has its box at once when two copies run, and one press away otherwise', async () => {
        answers(on({ allies: allies({ paused: 'two_copies' }) }), on({ allies: allies() }));
        render(<MyrsiLink />);
        expect((await box()).getByText(/Another copy of this server is using the same connection/)).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText(/^Code/), { target: { value: 'a-code' } });
        fireEvent.click(screen.getByRole('button', { name: 'Connect again' }));
        await waitFor(() => expect(calls()).toEqual([['admin:connect_myrsi', { code: 'a-code' }]]));
        await waitFor(() => expect(screen.queryByLabelText(/^Code/)).toBeNull());
        fireEvent.click(screen.getByRole('button', { name: 'Connect again' }));
        expect(screen.getByLabelText(/^Code/)).toBeInTheDocument();
    });
    it('at another address it is connected again, without a Disconnect first', async () => {
        answers(on({ address: 'https://new.example.org', allies: allies({ state: 'link' }) }));
        render(<MyrsiLink />);
        expect(await screen.findByRole('button', { name: 'Connect again' })).toBeInTheDocument();
        expect(screen.getByLabelText(/^Code/)).toBeInTheDocument();
        expect(screen.queryByTestId('myrsi-allies')).toBeNull();
    });
});
