// The two parts the console has only in this edition: the lists of the game, and the notes of the upgrade.
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ may: true, rpc: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: (p: string) => h.may && p === 'admin:config:features' }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../components/open/ListEntries', () => ({ default: () => null }));
const { default: GameLists } = await import('../components/open/GameLists');
const { default: UpgradeNotes } = await import('../components/open/UpgradeNotes');

const lists = (more: object = {}) => ({ running: null, uexKey: true, lists: ['ships', 'commodities', 'items', 'places'].map((id, i) => ({ id, count: i === 0 ? 1234 : i === 1 ? null : 0, last: null })), ...more });
beforeEach(() => { h.may = true; h.rpc.mockReset(); });

it('the lists: how many of each, and a press that fetches them all', async () => {
    h.rpc.mockImplementation(async (a: string) => (a === 'admin:fetch_catalogue_lists' ? lists({ running: 'ships' }) : lists()));
    render(<GameLists />);
    expect(await screen.findByTestId('game-list-ships')).toHaveTextContent('1,234');
    expect(screen.getByTestId('game-list-commodities')).toHaveTextContent('Count unavailable');
    expect(screen.getByTestId('game-list-items')).toHaveTextContent('None');
    expect(screen.queryByTestId('needs-uex-key')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(screen.getByTestId('game-list-ships')).toHaveTextContent('Updating from the Star Citizen Wiki'));
    expect(h.rpc).toHaveBeenCalledWith('admin:fetch_catalogue_lists', {});
});
it('the lists: a server without a key says who adds one, and a read that failed is not "none"', async () => {
    h.rpc.mockResolvedValueOnce(lists({ uexKey: false }));
    const { unmount } = render(<GameLists />);
    expect(await screen.findByTestId('needs-uex-key')).toHaveTextContent('added below by an Admin');
    unmount(); h.rpc.mockRejectedValueOnce(new Error('no'));
    render(<GameLists />);
    expect(await screen.findByText("Couldn't load game data. Reload the page.")).toBeInTheDocument(); expect(screen.queryByText('None')).toBeNull();
});
it('the notes: shown until they are put away; a press that failed leaves them', async () => {
    h.rpc.mockResolvedValueOnce({ notes: ['One thing to do.'] }).mockRejectedValueOnce(new Error('no')).mockResolvedValueOnce({ success: true });
    render(<UpgradeNotes />);
    expect(await screen.findByText('One thing to do.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss for everyone' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument(); expect(screen.getByText('One thing to do.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss for everyone' }));
    await waitFor(() => expect(screen.queryByTestId('upgrade-notes')).toBeNull());
    expect(h.rpc).toHaveBeenLastCalledWith('admin:put_upgrade_notes_away', {});
});
it('neither is asked for or drawn for somebody who may not', () => {
    h.may = false;
    const { container } = render(<><GameLists /><UpgradeNotes /></>);
    expect(container).toBeEmptyDOMElement(); expect(h.rpc).not.toHaveBeenCalled();
});
