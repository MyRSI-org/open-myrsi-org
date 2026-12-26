import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import React from 'react';

// =============================================================================
// Sync members from Discord shows a server run (admin:sync_all_member_roles) instead of driving one from the tab. It reads
// the run's status as it opens, starts it with one call, reads its counts every MEMBER_SYNC_POLL_MS while it runs and stops
// reading when it ends; it closes while the run goes on (the run is the server's); Stop asks the server; a refusal is said
// in the dialog; a status it could not read is never drawn as "Ready to start".
// =============================================================================

const h = vi.hoisted(() => ({
    answers: {} as Record<string, unknown[]>,
    calls: [] as string[],
}));

vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        rpcAction: async (action: string) => {
            h.calls.push(action);
            const queue = h.answers[action] ?? [];
            const next = queue.length > 1 ? queue.shift() : queue[0];
            if (next instanceof Error) throw next;
            return next;
        },
    }),
}));

const { default: SyncUsersModal } = await import('../components/modals/SyncUsersModal');
const { MEMBER_SYNC_POLL_MS } = await import('../components/modals/syncUsersModel');

const status = (state: string, over: Record<string, unknown> = {}) => ({ state, total: null, done: 0, failed: 0, notInServer: 0, cut: false, startedAt: null, endedAt: null, ...over });
const STATUS = 'admin:member_sync_status';
const START = 'admin:sync_all_member_roles';
const STOP = 'admin:stop_member_sync';

const open = async (onClose = vi.fn()) => {
    render(<SyncUsersModal isOpen onClose={onClose} />);
    await act(async () => { await Promise.resolve(); });
    return { dialog: screen.getByRole('dialog', { name: 'Sync members from Discord' }), onClose };
};
const press = async (dialog: HTMLElement, name: string) => { await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name })); }); };
const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    h.answers = { [STATUS]: [status('idle')] };
    h.calls = [];
});
afterEach(() => { vi.useRealTimers(); });

describe('Sync members from Discord shows the server\'s run', () => {
    it('reads the status as it opens; idle is Ready to start with Start sync', async () => {
        const { dialog } = await open();
        expect(h.calls).toEqual([STATUS]);
        expect(within(dialog).getByRole('status')).toHaveTextContent('Ready to start.');
        expect(within(dialog).getByRole('button', { name: 'Start sync' })).toBeEnabled();
        expect(within(dialog).queryByRole('button', { name: 'Stop' })).toBeNull();
    });

    it('Start sync starts the run with one call, reads its counts while it runs, and stops reading when it ends', async () => {
        h.answers[START] = [status('running', { total: 3 })];
        const { dialog } = await open();
        h.answers[STATUS] = [status('running', { total: 3, done: 1, notInServer: 1 }), status('finished', { total: 3, done: 1, failed: 1, notInServer: 1 })];
        await press(dialog, 'Start sync');
        expect(h.calls).toEqual([STATUS, START]);
        expect(within(dialog).getByRole('button', { name: 'Stop' })).toBeInTheDocument();
        expect(within(dialog).queryByRole('button', { name: 'Start sync' })).toBeNull();
        await tick(MEMBER_SYNC_POLL_MS);
        expect(within(dialog).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '2');
        expect(within(dialog).getByText('2 / 3 processed')).toBeInTheDocument();
        await tick(MEMBER_SYNC_POLL_MS);
        expect(within(dialog).getByRole('status')).toHaveTextContent('Finished.');
        expect(within(dialog).getByLabelText('Sync counts')).toHaveTextContent(/Synced\s*1\s*Not in the server\s*1\s*Failed\s*1/);
        const reads = h.calls.length;
        await tick(MEMBER_SYNC_POLL_MS * 3);
        expect(h.calls).toHaveLength(reads);
        expect(within(dialog).getByRole('button', { name: 'Start sync' })).toBeEnabled();
    });

    it('closes while the run goes on: Esc and Close close it, and nothing stops the run', async () => {
        h.answers[STATUS] = [status('running', { total: 40, done: 12 })];
        const { dialog, onClose } = await open();
        expect(within(dialog).getByText('12 / 40 processed')).toBeInTheDocument();
        await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
        expect(onClose).toHaveBeenCalledTimes(1);
        // The X and the footer's Close both close it.
        for (const button of within(dialog).getAllByRole('button', { name: 'Close' })) await act(async () => { fireEvent.click(button); });
        expect(onClose).toHaveBeenCalledTimes(3);
        expect(h.calls).not.toContain(STOP);
    });

    it('a read that fails while the run goes keeps the last counts and reads again', async () => {
        h.answers[STATUS] = [status('running', { total: 40, done: 12 }), new Error('RPC action admin:member_sync_status failed: HTTP 502'), status('running', { total: 40, done: 20 })];
        const { dialog } = await open();
        await tick(MEMBER_SYNC_POLL_MS);
        expect(within(dialog).getByText('12 / 40 processed')).toBeInTheDocument();
        await tick(MEMBER_SYNC_POLL_MS);
        expect(within(dialog).getByText('20 / 40 processed')).toBeInTheDocument();
    });

    it('Stop asks the server, says Stopping until the run reports it stopped', async () => {
        h.answers[STATUS] = [status('running', { total: 40, done: 12 }), status('running', { total: 40, done: 13 }), status('stopped', { total: 40, done: 13 })];
        h.answers[STOP] = [status('running', { total: 40, done: 12 })];
        const { dialog } = await open();
        await press(dialog, 'Stop');
        expect(h.calls).toContain(STOP);
        expect(within(dialog).getByRole('button', { name: /Stopping/ })).toBeDisabled();
        await tick(MEMBER_SYNC_POLL_MS);
        expect(within(dialog).getByRole('button', { name: /Stopping/ })).toBeDisabled();
        await tick(MEMBER_SYNC_POLL_MS);
        expect(within(dialog).getByRole('status')).toHaveTextContent('Stopped.');
        expect(within(dialog).getByRole('button', { name: 'Start sync' })).toBeEnabled();
    });

    it('a refused start is said inside the dialog, in the server\'s words', async () => {
        h.answers[START] = [new Error('A sync is already running. Try again in a few minutes.')];
        const { dialog, onClose } = await open();
        await press(dialog, 'Start sync');
        expect(within(dialog).getByRole('alert')).toHaveTextContent('A sync is already running. Try again in a few minutes.');
        expect(onClose).not.toHaveBeenCalled();
    });

    // A run another server holds (or one a restart left) is running elsewhere, never "Ready to start"; the status says so, with no
    // Start sync and no Stop, and is read on until it ends; a refused start (409) reads the status again, so it shows.
    it('a run held elsewhere: said running, no Start or Stop, read on until it ends, then Start sync', async () => {
        h.answers[STATUS] = [status('elsewhere'), status('elsewhere'), status('idle')];
        const { dialog } = await open();
        expect(within(dialog).getByRole('status')).toHaveTextContent('A sync is already running. You can start one when it has finished.');
        expect(within(dialog).queryByRole('button', { name: 'Start sync' })).toBeNull();
        expect(within(dialog).queryByRole('button', { name: 'Stop' })).toBeNull();
        expect(within(dialog).queryByLabelText('Sync counts')).toBeNull();
        await tick(MEMBER_SYNC_POLL_MS);
        await tick(MEMBER_SYNC_POLL_MS);
        expect(h.calls).toEqual([STATUS, STATUS, STATUS]);
        expect(within(dialog).getByRole('status')).toHaveTextContent('Ready to start.');
        expect(within(dialog).getByRole('button', { name: 'Start sync' })).toBeEnabled();
    });

    it('a start refused because a run goes elsewhere reads the status again and shows it running', async () => {
        h.answers[START] = [new Error('A sync is already running. Try again in a few minutes.')];
        h.answers[STATUS] = [status('idle'), status('elsewhere')];
        const { dialog } = await open();
        await press(dialog, 'Start sync');
        await act(async () => { await Promise.resolve(); });
        expect(h.calls).toEqual([STATUS, START, STATUS]);
        expect(within(dialog).getByRole('status')).not.toHaveTextContent('Ready to start.');
        expect(within(dialog).getByRole('status')).toHaveTextContent('A sync is already running.');
    });

    it('a run that lost its lease says so, never Stopped', async () => {
        h.answers[STATUS] = [status('lost', { total: 40, done: 12 })];
        const { dialog } = await open();
        expect(within(dialog).getByRole('status')).toHaveTextContent('The sync stopped part way. Start it again to finish.');
        expect(within(dialog).getByRole('button', { name: 'Start sync' })).toBeEnabled();
    });

    it('a status it could not read is never Ready to start: it is said with Try again, and Start sync waits for one', async () => {
        h.answers[STATUS] = [new Error('RPC action admin:member_sync_status failed: HTTP 502')];
        const { dialog } = await open();
        expect(within(dialog).getByTestId('sync-unread')).toHaveTextContent("Couldn't read the sync.");
        expect(within(dialog).getByRole('button', { name: 'Try again' })).toBeEnabled();
        expect(dialog).not.toHaveTextContent('Ready to start.');
        expect(within(dialog).queryByRole('button', { name: 'Start sync' })).toBeNull();
    });

    it('an answer that is not the server’s status shape is not drawn either: it could not be read', async () => {
        h.answers[STATUS] = [[]];
        const { dialog } = await open();
        expect(within(dialog).getByTestId('sync-unread')).toHaveTextContent("Couldn't read the sync.");
        expect(within(dialog).getByRole('button', { name: 'Try again' })).toBeEnabled();
        expect(within(dialog).queryByRole('button', { name: 'Start sync' })).toBeNull();
    });

    it('a first read that failed, then Try again: the running counts land, the poll starts, and focus stays in the dialog', async () => {
        h.answers[STATUS] = [new Error('RPC action admin:member_sync_status failed: HTTP 502'), status('running', { total: 40, done: 12 }), status('running', { total: 40, done: 13 })];
        const { dialog } = await open();
        await tick(MEMBER_SYNC_POLL_MS * 3);
        expect(h.calls).toEqual([STATUS]);
        const again = within(dialog).getByRole('button', { name: 'Try again' });
        again.focus();
        await press(dialog, 'Try again');
        await act(async () => { await Promise.resolve(); });
        expect(h.calls).toEqual([STATUS, STATUS]);
        expect(within(dialog).queryByTestId('sync-unread')).toBeNull();
        expect(dialog).toHaveTextContent('12 / 40 processed');
        expect(within(dialog).getByRole('button', { name: 'Stop' })).toBeEnabled();
        expect(document.activeElement).not.toBe(document.body);
        expect(dialog.contains(document.activeElement)).toBe(true);
        await tick(MEMBER_SYNC_POLL_MS);
        expect(h.calls).toEqual([STATUS, STATUS, STATUS]);
        expect(dialog).toHaveTextContent('13 / 40 processed');
    });

    it('a roster too big for one run says how many it syncs', async () => {
        h.answers[STATUS] = [status('finished', { total: 10000, done: 10000, cut: true })];
        const { dialog } = await open();
        expect(dialog).toHaveTextContent('More members than one sync takes: the first 10000 are synced.');
    });
});
