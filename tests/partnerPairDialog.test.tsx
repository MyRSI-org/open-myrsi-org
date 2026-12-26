// Adding a partner that is paired already is asked about before the line goes.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ rpc: vi.fn(), confirm: vi.fn() }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: h.confirm }) }));

const PairDialog = (await import('../components/views/alliances/partners/PairDialog')).default;
const added = vi.fn();
const PAIRED = Object.assign(new Error('Atlas is paired at this address already.'), { code: 'PARTNER_PAIRED' });
const add = (partnerId?: string) => {
    render(<PairDialog open address="https://their.example" partnerId={partnerId} onClose={() => undefined} onAdded={added} />);
    fireEvent.change(screen.getByLabelText(/Their code/), { target: { value: 'a-code' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add partner' }));
};
beforeEach(() => { h.rpc.mockReset(); h.confirm.mockReset(); added.mockReset(); });
afterEach(cleanup);

describe('adding a partner that is paired already', () => {
    it('asks in the server\'s words, and goes on only with a yes', async () => {
        h.rpc.mockRejectedValueOnce(PAIRED).mockResolvedValueOnce({ partnerId: 'p' });
        h.confirm.mockResolvedValue(true);
        add();
        await waitFor(() => expect(added).toHaveBeenCalledWith('p'));
        expect(h.confirm.mock.calls[0][0].message).toBe(PAIRED.message);
        expect(h.rpc.mock.calls.map((c) => (c[1] as { again?: boolean }).again)).toEqual([undefined, true]);
    });
    it('a no leaves everything as it is', async () => {
        h.rpc.mockRejectedValueOnce(PAIRED);
        h.confirm.mockResolvedValue(false);
        add();
        await waitFor(() => expect(screen.getByRole('button', { name: 'Add partner' })).toBeEnabled());
        expect(h.confirm).toHaveBeenCalled();
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(added).not.toHaveBeenCalled();
    });
    it('any other refusal is said, not asked', async () => {
        h.rpc.mockRejectedValueOnce(new Error('That is not a public https address.'));
        add('p');
        expect(await screen.findByText('That is not a public https address.')).toBeInTheDocument();
        expect(h.confirm).not.toHaveBeenCalled();
        expect(h.rpc.mock.calls[0][1]).toMatchObject({ partnerId: 'p' });
    });
});
