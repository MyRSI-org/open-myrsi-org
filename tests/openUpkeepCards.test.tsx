// Close the site, sign everyone out, the treasury check and the health page, as the Admin role sees them.
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ may: true, rpc: vi.fn(), confirm: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => h.may }), useFormatDate: () => (v: string) => v }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: vi.fn() }) }));
const { default: Upkeep } = await import('../components/open/Upkeep');

const open = { closed: false, message: '', since: null };
const account = { accountId: 3, name: 'Main', stored: 90, booked: 100, seenAt: '2026-12-25T03:00:00Z' };
let accounts = [account];
beforeEach(() => {
    h.may = true; accounts = [account]; h.confirm.mockReset().mockResolvedValue(true);
    h.rpc.mockReset().mockImplementation(async (a: string, p: { message?: string }) => {
        if (a === 'admin:site_state' || a === 'admin:open_site') return open;
        if (a === 'admin:close_site') return { closed: true, message: p.message, since: '2026-12-25T10:00:00Z' };
        if (a === 'admin:drifted_accounts') return { accounts, total: accounts.length };
        if (a === 'admin:repair_balance') { accounts = []; return { success: true }; }
        return {};
    });
});

it('closing asks first, sends the message, and then offers to open', async () => {
    h.confirm.mockResolvedValueOnce(false);
    render(<Upkeep />);
    fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'Back at nine.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close the site' }));
    await waitFor(() => expect(h.confirm).toHaveBeenCalledOnce());
    expect(h.rpc).not.toHaveBeenCalledWith('admin:close_site', expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'Close the site' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open the site' }));
    expect(h.rpc).toHaveBeenCalledWith('admin:close_site', { message: 'Back at nine.' });
    expect(await screen.findByText('The site is open.')).toBeInTheDocument();
});
it('signing everyone out is asked first', async () => {
    h.confirm.mockResolvedValueOnce(false);
    render(<Upkeep />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign everyone out' }));
    await waitFor(() => expect(h.confirm).toHaveBeenCalledOnce());
    expect(h.rpc).not.toHaveBeenCalledWith('admin:sign_everyone_out', expect.anything());
});
it('a balance that is off is put right with the two figures that were on the screen', async () => {
    render(<Upkeep />);
    fireEvent.click(await screen.findByRole('button', { name: 'Use the ledger' }));
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('admin:repair_balance', { accountId: 3, stored: 90, booked: 100 }));
    expect(await screen.findByText('Main now matches its ledger.')).toBeInTheDocument();
});
it('nothing is drawn for another role, whether the permission or the server says no', async () => {
    h.rpc.mockRejectedValue(new Error('no'));
    const { container, unmount } = render(<Upkeep />);
    await waitFor(() => expect(h.rpc).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    unmount(); h.may = false; h.rpc.mockReset();
    expect(render(<Upkeep />).container).toBeEmptyDOMElement();
    expect(h.rpc).not.toHaveBeenCalled();
});
