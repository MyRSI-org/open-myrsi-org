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
const choose = async (list: string) => { render(<ListEntries />); fireEvent.change(screen.getByLabelText('Edit entries'), { target: { value: list } }); await screen.findByText('Boats'); };
const remove = async (name: string) => { fireEvent.click(screen.getByRole('button', { name: `Edit ${name}` })); fireEvent.click(await screen.findByRole('button', { name: 'Delete' })); await waitFor(() => expect(h.confirm).toHaveBeenCalled()); };

it.each([
    ['market', 'Boats', 'Its subcategories are deleted too. Affected listings lose their category.'],
    ['market', 'Oars', 'Its listings lose their category.'],
    ['places', 'Boats', 'It can no longer be selected. Deleting a star system deletes every place in it. The next update may restore it.'],
    ['ships', 'Boats', 'It can no longer be selected. The next update may restore it.'],
])('deleting from %s, %s: what goes with it is said first', async (list, name, words) => {
    await choose(list);
    await remove(name);
    expect(asked()).toBe(words);
    expect(h.rpc.mock.calls.map(([a]) => a)).not.toContain('admin:delete_list_entry');
});
it.each([
    ['ships', 'Boats is deleted. Hulls, operations and operation templates move to the kept entry. Wiki links to it stop working.'],
    ['items', 'Boats is deleted. Stock, blueprints and trades move to the kept entry. Open requests for it are closed. Wiki links to it stop working.'],
    ['commodities', 'Boats is deleted. Stock, blueprints and trades move to the kept entry.'],
])('joining two %s: what changes over and what does not', async (list, words) => {
    await choose(list);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Boats' }));
    fireEvent.change(await screen.findByLabelText('Entry to keep'), { target: { value: 'Oars' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Merge into Oars' }));
    await waitFor(() => expect(h.confirm).toHaveBeenCalled());
    expect(asked()).toBe(words);
});
it('the starting categories are put back from their own list, once asked', async () => {
    await choose('market');
    h.confirm.mockResolvedValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Restore default categories' }));
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith('2 restored', null, '', { variant: 'success' }));
    expect(h.rpc).toHaveBeenCalledWith('admin:restore_market_categories', {});
});
it('no other list offers them', async () => { await choose('ships'); expect(screen.queryByRole('button', { name: 'Restore default categories' })).toBeNull(); });
