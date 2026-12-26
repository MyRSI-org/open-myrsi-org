// What the lists say before an entry is deleted or joined, and the starting categories put back.
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ rpc: vi.fn(), confirm: vi.fn(), toast: vi.fn() }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: h.toast }) }));
const { default: ListEntries } = await import('../components/open/ListEntries');

const rows = [{ id: 1, name: 'Boats', note: null, values: { name: 'Boats', parent_id: null } }, { id: 2, name: 'Oars', note: null, values: { name: 'Oars', parent_id: '1' } }];
beforeEach(() => {
    h.toast.mockReset(); h.confirm.mockReset().mockResolvedValue(false);
    h.rpc.mockReset().mockImplementation(async (a: string) => (a === 'admin:list_entries' ? { fields: [{ key: 'name', label: 'Name', kind: 'text', required: true }], rows, more: false, canAdd: false, canMerge: true } : { added: 2 }));
});
const asked = () => (h.confirm.mock.calls.at(-1)?.[0] as { message: string }).message;
const choose = async (list: string) => { render(<ListEntries />); fireEvent.change(screen.getByLabelText('Change an entry of'), { target: { value: list } }); await screen.findByText('Boats'); };
const remove = async (name: string) => { fireEvent.click(screen.getByRole('button', { name: `Change ${name}` })); fireEvent.click(await screen.findByRole('button', { name: 'Delete' })); await waitFor(() => expect(h.confirm).toHaveBeenCalled()); };

it.each([
    ['market', 'Boats', 'Every category under it goes too. Listings in any of them are left without a category.'],
    ['market', 'Oars', 'Its listings are left without a category.'],
    ['places', 'Boats', 'It can no longer be picked. A star system takes every place in it along. A fetch may bring it back.'],
    ['ships', 'Boats', 'It can no longer be picked. A fetch may bring it back.'],
])('deleting from %s, %s: what goes with it is said first', async (list, name, words) => {
    await choose(list);
    await remove(name);
    expect(asked()).toBe(words);
    expect(h.rpc.mock.calls.map(([a]) => a)).not.toContain('admin:delete_list_entry');
});
it.each([
    ['ships', 'Boats goes. Hulls, operations and operation templates change over. Links to it on wiki pages stop working.'],
    ['items', 'Boats goes. Stock, blueprints and trades change over. Open requests for it are closed, and links to it on wiki pages stop working.'],
    ['commodities', 'Boats goes. Stock, blueprints and trades change over.'],
])('joining two %s: what changes over and what does not', async (list, words) => {
    await choose(list);
    fireEvent.click(screen.getByRole('button', { name: 'Change Boats' }));
    fireEvent.change(await screen.findByLabelText('Find the one to keep'), { target: { value: 'Oars' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Keep Oars' }));
    await waitFor(() => expect(h.confirm).toHaveBeenCalled());
    expect(asked()).toBe(words);
});
it('the starting categories are put back from their own list, once asked', async () => {
    await choose('market');
    h.confirm.mockResolvedValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Put back the starting ones' }));
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith('2 put back', null, '', { variant: 'success' }));
    expect(h.rpc).toHaveBeenCalledWith('admin:restore_market_categories', {});
});
it('no other list offers them', async () => { await choose('ships'); expect(screen.queryByRole('button', { name: 'Put back the starting ones' })).toBeNull(); });
