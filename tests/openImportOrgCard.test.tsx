// The card that brings an org over from myrsi.org: every state it can be in, what is shown before the press, and the wait for the server.
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadableStream } from 'node:stream/web'; // jsdom has none
import type { ImportCheck, ImportFile, ImportState } from '../lib/orgImport/state';

const h = vi.hoisted(() => ({ may: true, rpc: vi.fn(), confirm: vi.fn(), left: vi.fn() }));
const fmt = Object.assign((v: string) => `on ${v}`, { date: (v: string) => `day ${v}` });
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => h.may }), useFormatDate: () => fmt }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: vi.fn() }) }));
vi.mock('../lib/forcedExit', () => ({ leaveByForce: h.left }));
const { default: ImportOrg } = await import('../components/open/ImportOrg');
const { tabIsHeld } = await import('../lib/heldTab');
const { stopUpload } = await import('../components/open/importOrgSend');

const nothing: ImportState = { there: false, closesAt: null, ready: true, busy: null, failed: null, imported: null, used: null, file: null, databaseBytes: 40_000_000 };
const opened: ImportState = { ...nothing, there: true, closesAt: '2026-12-29' };
const checked: ImportCheck = {
    digest: 'd'.repeat(64), days: 2, notes: ['The Member role loses 1 sensitive permission.'], you: { name: 'Mara', confirm: false },
    comes: [{ table: 'awards', what: 'awards', n: 7 }, { table: 'users', what: 'members', n: 1400 }, { table: 'operations', what: 'operations', n: 12 }],
    pictures: 9,
    left: [...Array.from({ length: 8 }, (_, i) => ({ n: 9 - i, what: `thing ${i}`, why: 'linked record missing', out: true })), { n: 5, what: 'listings', why: 'category not on this server\'s lists', out: false }],
    stays: ['Sealed cases, statements of closed hearings and classified advisories never leave myrsi.org.', 'Wiki and Academy: drafts'],
    feeds: [{ label: 'Border feed', url: 'https://feed.example.org/a' }],
    holders: [
        { id: 2, name: 'Second Admin', handle: 'second', role: 'Admin', clearance: 'Secret', left: false, banned: true, suspended: false },
        { id: 12, name: 'Oona', handle: null, role: 'Dispatcher', clearance: null, left: true, banned: false, suspended: true },
        { id: 3, name: 'Pell', handle: 'pell', role: 'Dispatcher', clearance: null, left: false, banned: false, suspended: false },
    ],
};
const file: ImportFile = { exportId: 'e', org: { name: 'The Paper Fleet', address: 'paper-fleet.myrsi.org', createdAt: '2025-03-04', exportedAt: '2026-12-26', members: 1400 }, parts: 40, whole: true, checked };
const refusal = (status: number | undefined, message: string, code?: string) => Object.assign(new Error(message), { status, code });

let state: ImportState;
let acts: Record<string, (p: Record<string, unknown>) => unknown>;
const called = (action: string) => h.rpc.mock.calls.filter(([a]) => a === action).map(([, p]) => p as unknown);
beforeEach(() => {
    h.may = true; state = opened; acts = {};
    h.confirm.mockReset().mockResolvedValue(true); h.left.mockReset();
    h.rpc.mockReset().mockImplementation(async (a: string, p: Record<string, unknown>) => (acts[a] ? acts[a](p) : state));
});
afterEach(() => { cleanup(); stopUpload(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const heading = (name: string) => screen.findByRole('heading', { level: 3, name });

describe('who sees it', () => {
    it('nobody without the right, and nobody the server refuses', async () => {
        h.may = false;
        const { container, unmount } = render(<ImportOrg />);
        expect(container).toBeEmptyDOMElement();
        expect(h.rpc).not.toHaveBeenCalled();
        unmount();
        h.may = true;
        acts['admin:import_state'] = () => { throw refusal(403, 'no'); };
        const next = render(<ImportOrg />);
        await waitFor(() => expect(next.container).toBeEmptyDOMElement());
    });
    it('a server in use has one line and nothing to press', async () => {
        state = { ...nothing, used: 'This server is in use already.' };
        render(<ImportOrg />);
        expect(await screen.findByText('This server is in use already. To start clean, use a new Supabase project.')).toBeInTheDocument();
        expect(screen.queryByRole('button')).toBeNull();
    });
    it('a server that came into use after the text was run keeps its ways out: check, start over, close', async () => {
        state = { ...opened, used: 'This server is in use already.', file, failed: { words: 'This server is in use already.', code: 'IMPORT_IN_USE', at: '2026-12-27' } };
        acts['admin:import_check'] = () => state;
        acts['admin:import_start_over'] = () => { state = { ...state, file: null, failed: null }; return state; };
        render(<ImportOrg />);
        await heading('The Paper Fleet');
        expect(screen.getAllByText('This server is in use already.')).toHaveLength(1);
        expect(screen.getByText('Import open until on 2026-12-29')).toBeInTheDocument();
        expect(button('Close import')).toBeEnabled();
        expect(screen.queryByRole('button', { name: 'Import' })).toBeNull();
        fireEvent.click(button('Check again'));
        await waitFor(() => expect(called('admin:import_check')).toEqual([{}]));
        await waitFor(() => expect(button('Start over')).toBeEnabled());
        fireEvent.click(button('Start over'));
        await heading('Server in use');
        expect(screen.queryByRole('button', { name: 'Start over' })).toBeNull();
        expect(button('Close import')).toBeEnabled();
    });
    it('a release without a key says so', async () => {
        state = { ...nothing, ready: false };
        render(<ImportOrg />);
        expect(await screen.findByText('This release cannot import an org. Update the server first.')).toBeInTheDocument();
        expect(called('admin:import_state')).toEqual([{}]);
    });
    it('a failed read offers another', async () => {
        acts['admin:import_state'] = () => { throw refusal(500, 'x'); };
        render(<ImportOrg />);
        const again = await screen.findByRole('button', { name: /again|retry/i });
        acts = {};
        fireEvent.click(again);
        expect(await heading('Export file')).toBeInTheDocument();
    });
});

describe('before the check', () => {
    it('the paste: the text, Copy, and a look at the database when it has been run', async () => {
        state = nothing;
        acts['admin:import_state'] = (p) => (p.text ? { ...nothing, text: 'select 1;' } : state);
        const write = vi.fn(async () => undefined);
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: write } });
        render(<ImportOrg />);
        await heading('Database access');
        expect(screen.getByLabelText('Query')).toHaveValue('select 1;');
        fireEvent.click(button('Copy'));
        expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
        expect(write).toHaveBeenCalledWith('select 1;');
        fireEvent.click(button('Continue'));
        expect(await screen.findByRole('alert')).toHaveTextContent('Not found in the database.');
        expect(called('admin:import_state')).toContainEqual({ wait: true });
        state = opened;
        fireEvent.click(button('Continue'));
        expect(await heading('Export file')).toBeInTheDocument();
        expect(screen.getByText('Import open until on 2026-12-29')).toBeInTheDocument();
    });
    it('closing it is asked first', async () => {
        acts['admin:import_close'] = () => { state = nothing; return nothing; };
        h.confirm.mockResolvedValueOnce(false);
        render(<ImportOrg />);
        fireEvent.click(await screen.findByRole('button', { name: 'Close import' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledOnce());
        expect(called('admin:import_close')).toEqual([]);
        fireEvent.click(button('Close import'));
        expect(await screen.findByText('Import closed.')).toBeInTheDocument();
        expect(await heading('Database access')).toBeInTheDocument();
    });
    /** jsdom's Blob has no stream(). */
    const holding = (text: string) => ({ size: text.length, stream: () => new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(text)); c.close(); } }) }) as unknown as Partial<File>;
    const pick = (f: Partial<File>) => { fireEvent.change(screen.getByTestId('import-file'), { target: { files: [f] } }); };
    it('a file is uploaded with its progress, then checked', async () => {
        let answer: (v: unknown) => void = () => undefined;
        acts['admin:import_part'] = () => new Promise((r) => { answer = r; });
        acts['admin:import_check'] = () => { state = { ...opened, busy: 'checking' }; return state; };
        render(<ImportOrg />);
        await heading('Export file');
        pick({ ...holding('{"kind":"header"}\n{"kind":"seal","n":0}\n'), name: 'org.ndjson' });
        const bar = await screen.findByRole('progressbar', { name: 'org.ndjson' });
        expect(bar).toHaveAttribute('aria-valuenow', '0');
        expect(button('Cancel')).toBeInTheDocument();
        await waitFor(() => expect(called('admin:import_part')).toEqual([{ parts: [{ text: '{"kind":"header"}\n', seal: '{"kind":"seal","n":0}' }], after: null }]));
        await act(async () => { answer({ after: 'a', parts: 1, whole: true, exportId: 'e', org: file.org }); });
        expect(await screen.findByText('Checking the file')).toBeInTheDocument();
        expect(called('admin:import_check')).toEqual([{}]);
    });
    it('a refused upload shows the words of the server and takes another file', async () => {
        acts['admin:import_part'] = () => { throw refusal(409, 'This file was changed.', 'IMPORT_UNSEALED'); };
        render(<ImportOrg />);
        await heading('Export file');
        pick({ ...holding('hello'), name: 'x.txt' });
        expect(await screen.findByText('This file was changed.')).toBeInTheDocument();
        expect(button('Choose file')).toBeEnabled();
    });
    it('a file over the limit is not sent, one that may not fit the free plan is asked about', async () => {
        render(<ImportOrg />);
        await heading('Export file');
        pick({ name: 'x', size: 200_000_000 });
        expect(await screen.findByRole('alert')).toHaveTextContent('This file is 200 MB.');
        h.confirm.mockResolvedValueOnce(false);
        state = { ...opened, databaseBytes: 400_000_000 };
        cleanup();
        render(<ImportOrg />);
        await heading('Export file');
        pick({ name: 'x', size: 100_000_000 });
        await waitFor(() => expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Database size', message: expect.stringContaining('500 MB') })));
        expect(called('admin:import_part')).toEqual([]);
    });
    it('an upload somebody left half done: the same file again, or start over', async () => {
        state = { ...opened, file: { ...file, whole: false, checked: null } };
        acts['admin:import_start_over'] = () => { state = opened; return state; };
        render(<ImportOrg />);
        await heading('The Paper Fleet');
        expect(screen.getByText('Upload incomplete. Choose the same file again.')).toBeInTheDocument();
        fireEvent.click(button('Start over'));
        expect(await heading('Export file')).toBeInTheDocument();
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Start over?', variant: 'danger' }));
    });
    it('a check that is under way is followed to its end; what it refused is said', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        state = { ...opened, busy: 'checking' };
        render(<ImportOrg />);
        await screen.findByText('Checking the file');
        state = { ...opened, file: { ...file, checked: null }, failed: { words: 'A vote is open in your org.', code: 'VOTE', at: '2026-12-27' } };
        await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
        expect(screen.getByText('A vote is open in your org.')).toBeInTheDocument();
        fireEvent.click(button('Check'));
        await waitFor(() => expect(called('admin:import_check')).toEqual([{}]));
    });
});

describe('the review', () => {
    beforeEach(() => { state = { ...opened, file }; });
    const type = (v: string) => { fireEvent.change(screen.getByLabelText('Org address'), { target: { value: v } }); };

    it('names the org, what comes, what does not and who becomes Admin, before anything can be pressed', async () => {
        render(<ImportOrg />);
        await heading('The Paper Fleet');
        const part = (name: string) => within(screen.getByRole('region', { name }));
        expect(part('Included').getByText('Members').nextSibling).toHaveTextContent('1,400');
        expect(part('Included').getByText('Pictures').nextSibling).toHaveTextContent('9');
        expect(part('Included').queryByText('Awards')).toBeNull();
        fireEvent.click(part('Included').getByRole('button', { name: 'Show all 4, included' }));
        expect(part('Included').getByText('Awards')).toBeInTheDocument();
        expect(part('Not included').getAllByRole('listitem')).toHaveLength(6);
        fireEvent.click(part('Not included').getByRole('button', { name: 'Show all 8, not included' }));
        expect(part('Not included').getAllByRole('listitem')).toHaveLength(8);
        expect(part('Not in any export').getByText(/^Sealed cases/)).toBeInTheDocument();
        expect(part('Changed').getByText('listings')).toBeInTheDocument();
        expect(part('Intelligence feeds to re-add').getByRole('list')).toHaveAttribute('data-capture', 'secret');
        expect(screen.getByText('The Member role loses 1 sensitive permission.')).toBeInTheDocument();
        expect(part('Import').getByText('Mara (you)')).toBeInTheDocument();
        expect(part('Import').getByText('Closed during the import. Everyone has to sign in again.')).toBeInTheDocument();
        expect(button('Import')).toBeDisabled();
    });
    it('nobody is ticked at first; the press carries who is, after the confirm', async () => {
        acts['admin:import_run'] = () => ({ ...opened, file: null, busy: 'pictures' });
        render(<ImportOrg />);
        await heading('The Paper Fleet');
        const boxes = screen.getAllByRole('checkbox');
        expect(boxes).toHaveLength(3);
        for (const b of boxes) expect(b).not.toBeChecked();
        expect(within(screen.getByRole('group', { name: 'Dispatcher' })).getAllByRole('checkbox')).toHaveLength(2);
        expect(screen.getByText('0 of 3 selected')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('checkbox', { name: /Oona.*Left the org/ }));
        expect(screen.getByText('Oona (Dispatcher)')).toBeInTheDocument();
        type('paper-fleet');
        h.confirm.mockResolvedValueOnce(false);
        fireEvent.click(button('Import'));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledOnce());
        expect(h.confirm.mock.calls[0][0]).toMatchObject({ title: 'Import The Paper Fleet?', variant: 'danger', message: expect.stringMatching(/site closes.*You become Admin\. 1 other person keeps.*can't be undone/) });
        expect(called('admin:import_run')).toEqual([]);
        fireEvent.submit(screen.getByLabelText('Org address').closest('form') as HTMLFormElement);
        expect(await screen.findByText('Copying pictures. The site is closed.')).toBeInTheDocument();
        expect(called('admin:import_run')).toEqual([{ digest: checked.digest, address: 'paper-fleet', ticks: [12] }]);
        expect(tabIsHeld()).toBe(true);
    });
    it('says who is banned, suspended or gone, and that a selection takes it back', async () => {
        const { unmount } = render(<ImportOrg />);
        await heading('The Paper Fleet');
        const line = 'Selecting someone also lifts their ban or suspension and restores them to the org.';
        expect(screen.getByText(line)).toBeInTheDocument();
        expect(screen.getByRole('checkbox', { name: /Second Admin.*Banned/ })).toBeInTheDocument();
        expect(screen.queryByText('Restored')).toBeNull();
        fireEvent.click(screen.getByRole('checkbox', { name: /Pell/ }));
        expect(screen.queryByText('Restored')).toBeNull();
        fireEvent.click(screen.getByRole('checkbox', { name: /Second Admin/ }));
        fireEvent.click(screen.getByRole('checkbox', { name: /Oona/ }));
        expect(screen.getByText('Second Admin (banned), Oona (suspended, left the org)')).toBeInTheDocument();
        unmount();
        state = { ...opened, file: { ...file, checked: { ...checked, holders: [checked.holders[2]] } } };
        render(<ImportOrg />);
        await heading('The Paper Fleet');
        expect(screen.queryByText(line)).toBeNull();
    });
    it('it can be checked again, after the lists have been fetched', async () => {
        acts['admin:import_check'] = () => { state = { ...opened, busy: 'checking' }; return state; };
        render(<ImportOrg />);
        await heading('The Paper Fleet');
        fireEvent.click(button('Check again'));
        expect(await screen.findByText('Checking the file')).toBeInTheDocument();
        expect(called('admin:import_check')).toEqual([{}]);
    });
    it('a wrong address is said at the field, and what was ticked stays', async () => {
        acts['admin:import_run'] = () => { throw refusal(400, 'That is not the address of this org.', 'IMPORT_ADDRESS'); };
        render(<ImportOrg />);
        await heading('The Paper Fleet');
        fireEvent.click(screen.getByRole('checkbox', { name: /Pell/ }));
        type('other');
        fireEvent.click(button('Import'));
        await waitFor(() => expect(screen.getByLabelText('Org address')).toHaveAccessibleDescription(/That is not the address of this org\./));
        expect(screen.getByRole('checkbox', { name: /Pell/ })).toBeChecked();
    });
    it('somebody who was not a member has to say it is the right file', async () => {
        state = { ...opened, file: { ...file, checked: { ...checked, you: { name: null, confirm: true } } } };
        render(<ImportOrg />);
        await heading('The Paper Fleet');
        type('paper-fleet');
        expect(button('Import')).toBeDisabled();
        fireEvent.click(screen.getByRole('checkbox', { name: 'This is the right file' }));
        fireEvent.click(button('Import'));
        await waitFor(() => expect(called('admin:import_run')).toEqual([{ digest: checked.digest, address: 'paper-fleet', ticks: [], notMe: true }]));
    });
    it('every control has a name, is reached by the keyboard, and is 44 px high on a phone', async () => {
        const { container } = render(<ImportOrg />);
        await heading('The Paper Fleet');
        for (const b of screen.getAllByRole('button')) { expect(b).toHaveAccessibleName(); expect(b.tabIndex).toBe(0); expect(b.className).toContain('max-md:min-h-11'); }
        for (const b of screen.getAllByRole('checkbox')) { expect(b).toHaveAccessibleName(); expect(b.closest('label')?.className).toContain('min-h-11'); }
        // Nothing is wider than a phone: no fixed width, and long words break
        expect(container.innerHTML).not.toMatch(/min-w-\[|(?<!max-)w-\[\d{3,}px\]/);
        expect(container.textContent).not.toContain('\u2014');
    });
});

describe('the run', () => {
    /** /healthz and /api/status, as the server answers them. */
    let up = true, site = 'up';
    beforeEach(() => {
        up = true; site = 'closed';
        vi.useFakeTimers({ shouldAdvanceTime: true });
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            if (!up) throw new TypeError('Failed to fetch');
            return new Response(JSON.stringify(String(url).includes('healthz') ? { status: 'ok' } : { state: site }), { status: 200, headers: { 'content-type': 'application/json' } });
        }));
        state = { ...opened, busy: 'records' };
    });
    const go = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const out = () => { acts['admin:import_state'] = () => { throw refusal(401, 'signed out'); }; };

    it('shows the step, and what came of it when it did not go through', async () => {
        render(<ImportOrg />);
        expect(await screen.findByText('Importing records. The site is closed.')).toBeInTheDocument();
        expect(within(screen.getByRole('list', { name: 'Import progress' })).getAllByRole('listitem')).toHaveLength(3);
        expect(tabIsHeld()).toBe(true);
        state = { ...opened, file, failed: { words: 'The treasury does not add up. Nothing was changed.', code: 'MONEY', at: '2026-12-27' } };
        await go(2_100);
        expect(screen.getByText('The treasury does not add up. Nothing was changed.')).toBeInTheDocument();
        expect(button('Import')).toBeInTheDocument();
        // A press of an earlier test may still hold it for its two seconds
        await waitFor(() => expect(tabIsHeld()).toBe(false), { timeout: 3_000 });
    });
    it('signed out, down and back: complete, with Sign in', async () => {
        render(<ImportOrg />);
        await screen.findByText('Importing records. The site is closed.');
        out(); up = false;
        await go(4_100);
        expect(screen.getByText('Restarting the server. The site is closed.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
        up = true; site = 'up';
        await go(4_100);
        expect(screen.getByText('Import complete')).toBeInTheDocument();
        expect(tabIsHeld()).toBe(true);
    });
    it('a server nobody starts: after two minutes it says so, and still comes back by itself', async () => {
        render(<ImportOrg />);
        await screen.findByText('Importing records. The site is closed.');
        out(); up = false;
        await go(100_000);
        expect(screen.queryByText('Server offline')).toBeNull();
        await go(30_000);
        expect(screen.getByText('Server offline')).toBeInTheDocument();
        up = true; site = 'up';
        await go(4_100);
        expect(screen.getByText('Import complete')).toBeInTheDocument();
    });
    it('a session that ended long after the last answer proves nothing', async () => {
        render(<ImportOrg />);
        await screen.findByText('Importing records. The site is closed.');
        acts['admin:import_state'] = () => { throw refusal(undefined, 'Failed to fetch'); };
        up = false;
        await go(330_000);
        out(); up = true; site = 'up';
        await go(4_100);
        expect(screen.queryByText('Import complete')).toBeNull();
        expect(screen.getByText('Sign in to see the result.')).toBeInTheDocument();
    });
    it('a hiccup is not the end', async () => {
        render(<ImportOrg />);
        await screen.findByText('Importing records. The site is closed.');
        acts['admin:import_state'] = () => { throw refusal(503, 'x'); };
        await go(6_100);
        expect(screen.getByText('Importing records. The site is closed.')).toBeInTheDocument();
        acts = {};
        state = { ...opened, busy: 'restarting' };
        await go(2_100);
        expect(screen.getByText('Restarting the server. The site is closed.')).toBeInTheDocument();
    });
});

it('afterwards: where it came from, who did it, and for a month what is left to do', async () => {
    const at = new Date().toISOString();
    state = { ...nothing, imported: { name: 'The Paper Fleet', address: 'paper-fleet.myrsi.org', exportedAt: '2026-12-26', at, by: 1, byName: 'Mara', counts: checked.comes, left: checked.left } };
    const { unmount } = render(<ImportOrg />);
    await heading('The Paper Fleet');
    expect(screen.getByText(`Imported from paper-fleet.myrsi.org on on ${at} by Mara.`)).toBeInTheDocument();
    expect(screen.getByText(/^Delete the export file\./)).toBeInTheDocument();
    expect(screen.queryByText('Members')).toBeNull();
    fireEvent.click(button('Details'));
    expect(screen.getByText('Members')).toBeInTheDocument();
    expect(button('Hide details')).toHaveAttribute('aria-expanded', 'true');
    unmount();
    state = { ...state, imported: { ...state.imported!, at: '2025-01-01T00:00:00Z' } };
    render(<ImportOrg />);
    await heading('The Paper Fleet');
    expect(screen.queryByText(/^Delete the export file\./)).toBeNull();
});
