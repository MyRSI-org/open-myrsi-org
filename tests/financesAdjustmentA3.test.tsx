import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import type { TreasuryAccount } from '../types';
import { ADJUSTMENT_UNREAD } from '../lib/ledger';

// =============================================================================
// One request id per opening, sent on every press of it (a lost answer, a gateway's page, a 5xx); an answer that the
// adjustment was already recorded closes the dialog as done and names the entry; a lost answer keeps the dialog open with
// look-first words. A new opening is a new request id.
// =============================================================================

const h = vi.hoisted(() => ({
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    toast: vi.fn(),
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => `d(${String(s ?? '').slice(0, 10)})`, time: () => '', prefs: {} }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Ander Kraus', organizationId: 'org-1' }, hasPermission: () => true }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: vi.fn(async () => true) }) }));

const { default: AdjustmentDialog } = await import('../components/views/finances/accounts/AdjustmentDialog');

const account = (o: Partial<TreasuryAccount> = {}): TreasuryAccount => ({
    id: 1, organizationId: 'org-1', name: 'General', type: 'general', description: null, gameHandle: 'LYRAR_BANK', balanceCached: 5_000_000,
    isActive: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...o,
});
const OVERDRAWN = account({ id: 5, name: 'Overdrawn', gameHandle: null, balanceCached: -1_200, isActive: false });

/** Opens and closes the dialog as Accounts & rules does: mounted per opening, gone on Cancel or done. */
function Host({ writeOff }: { writeOff?: TreasuryAccount }) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <button type="button" onClick={() => setOpen(true)}>Open</button>
            {open && <AdjustmentDialog accounts={[account()]} writeOff={writeOff} held={writeOff ? 9_238_800 : undefined} onClose={() => setOpen(false)} onDone={() => setOpen(false)} />}
        </>
    );
}

const recorded = (amount: number) => ({
    id: '0b6f1c1e-7c1a-4c55-9a43-2a1d1e7c9f10', accountId: 1, entryType: 'adjustment', amount, status: 'confirmed', category: 'correction',
    createdAt: '2026-11-27T09:59:00Z', approvedAt: '2026-11-27T10:00:00Z', alreadyRecorded: true, words: 'This adjustment was already recorded.',
});
const lost = () => new TypeError('Failed to fetch');
const status = (message: string, code: number, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), { status: code, ...extra });
const ids = () => h.rpc.mock.calls.filter((c) => c[0] === 'finance:record_adjustment').map((c) => (c[1] as { requestId: string }).requestId);

async function openAdjust() {
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    await screen.findByTestId('adjust-dialog');
    fireEvent.change(screen.getByTestId('adjust-amount'), { target: { value: '2500' } });
    fireEvent.change(screen.getByTestId('adjust-reason'), { target: { value: 'Count was short' } });
}
async function press(testId: string) {
    await waitFor(() => expect(screen.getByTestId(testId)).toBeEnabled());
    fireEvent.click(screen.getByTestId(testId));
    await waitFor(() => expect(h.rpc).toHaveBeenCalled());
}

beforeEach(() => {
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => ({}));
    h.toast.mockReset();
});
afterEach(cleanup);

describe('Record adjustment', () => {
    it('an answer that it was already recorded closes the dialog as done and names the entry: no second entry, no error tone', async () => {
        h.rpc.mockImplementation(async () => recorded(2_500));
        render(<Host />);
        await openAdjust();
        await press('adjust-submit');
        await waitFor(() => expect(screen.queryByTestId('adjust-dialog')).toBeNull());
        expect(h.toast).toHaveBeenCalledTimes(1);
        expect(h.toast).toHaveBeenCalledWith('Already recorded', null, '', { variant: 'success', description: 'General · +2,500 aUEC · d(2026-11-27)' });
        expect(ids()).toHaveLength(1);
    });

    it('a lost answer (no reply, a gateway\'s page, a 5xx) keeps the dialog open with look-first words; every press is the same request; a new opening is a new one', async () => {
        const answers: Array<() => unknown> = [
            () => { throw lost(); },
            () => { throw status('Bad gateway', 502); },
            () => { throw status('Failed to create adjustment (ref: 9a)', 500); },
            () => recorded(2_500),
        ];
        h.rpc.mockImplementation(async () => (answers.shift() ?? (() => ({ ...recorded(2_500), alreadyRecorded: undefined })))());
        render(<Host />);
        await openAdjust();
        for (let n = 1; n <= 3; n += 1) {
            await press('adjust-submit');
            await waitFor(() => expect(ids()).toHaveLength(n));
            const dialog = screen.getByTestId('adjust-dialog');
            const banner = await within(dialog).findByTestId('adjust-failure');
            expect(banner).toHaveAttribute('data-failure', 'lost');
            expect(banner).toHaveTextContent('Not confirmed');
            expect(banner).toHaveTextContent(ADJUSTMENT_UNREAD);
            expect(banner).not.toHaveTextContent('Adjustment not recorded');
            expect(banner).not.toHaveTextContent(/Failed|gateway|ref:/);
        }
        await press('adjust-submit');
        await waitFor(() => expect(screen.queryByTestId('adjust-dialog')).toBeNull());
        expect(h.toast).toHaveBeenCalledWith('Already recorded', null, '', expect.objectContaining({ variant: 'success' }));
        expect(ids()).toHaveLength(4);
        expect(new Set(ids()).size).toBe(1);

        // Opened again for a new adjustment: its own request id.
        await openAdjust();
        await press('adjust-submit');
        await waitFor(() => expect(ids()).toHaveLength(5));
        expect(ids()[4]).not.toBe(ids()[0]);
        expect(ids()[4]).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('a refusal is said as one: a request id already on another entry is Already sent, the rest Adjustment not recorded', async () => {
        h.rpc.mockImplementationOnce(async () => { throw status('This adjustment was already sent. Check the ledger before recording another. (ref: 1)', 409, { code: 'ADJUSTMENT_DONE' }); });
        h.rpc.mockImplementationOnce(async () => { throw status('That account is archived. Restore it first.', 409, { code: 'ACCOUNT_ARCHIVED' }); });
        render(<Host />);
        await openAdjust();
        await press('adjust-submit');
        let banner = await screen.findByTestId('adjust-failure');
        expect(banner).toHaveAttribute('data-failure', 'sent');
        expect(banner).toHaveTextContent('Already sent');
        expect(banner).toHaveTextContent('This adjustment was already sent. Check the ledger before recording another.');
        expect(banner).not.toHaveTextContent('ref:');
        await press('adjust-submit');
        await waitFor(() => expect(screen.getByTestId('adjust-failure')).toHaveAttribute('data-failure', 'refused'));
        banner = screen.getByTestId('adjust-failure');
        expect(banner).toHaveTextContent('Adjustment not recorded');
        expect(banner).toHaveTextContent('That account is archived. Restore it first.');
        expect(h.toast).not.toHaveBeenCalled();
        expect(screen.getByTestId('adjust-dialog')).toBeInTheDocument();
    });

    it('a lost answer stays said when the account is changed (the press it was about may still have landed)', async () => {
        h.rpc.mockImplementation(async () => { throw lost(); });
        render(<Host />);
        await openAdjust();
        await press('adjust-submit');
        await screen.findByTestId('adjust-failure');
        fireEvent.change(screen.getByTestId('adjust-account'), { target: { value: '1' } });
        expect(screen.getByTestId('adjust-failure')).toHaveAttribute('data-failure', 'lost');
    });
});

describe('Write off', () => {
    it('a lost answer keeps it open with look-first words and the same request id; already recorded closes it, naming the entry', async () => {
        h.rpc.mockImplementationOnce(async () => { throw status('Gateway timeout', 504); });
        h.rpc.mockImplementationOnce(async () => ({ ...recorded(1_200), accountId: 5 }));
        render(<Host writeOff={OVERDRAWN} />);
        fireEvent.click(screen.getByRole('button', { name: 'Open' }));
        await screen.findByTestId('write-off-dialog');
        fireEvent.change(screen.getByTestId('write-off-reason'), { target: { value: 'Never existed in game' } });
        await press('write-off-submit');
        const banner = await screen.findByTestId('adjust-failure');
        expect(banner).toHaveAttribute('data-failure', 'lost');
        expect(banner).toHaveTextContent('Not confirmed');
        expect(banner).toHaveTextContent(ADJUSTMENT_UNREAD);
        expect(banner).not.toHaveTextContent('Write-off failed');
        await press('write-off-submit');
        await waitFor(() => expect(screen.queryByTestId('write-off-dialog')).toBeNull());
        expect(h.toast).toHaveBeenCalledTimes(1);
        expect(h.toast).toHaveBeenCalledWith('Already written off', null, '', { variant: 'success', description: 'Overdrawn · +1,200 aUEC · d(2026-11-27)' });
        expect(h.rpc.mock.calls.map((c) => c[1])).toEqual([
            { accountId: 5, amount: 1_200, reason: 'Never existed in game', requestId: ids()[0] },
            { accountId: 5, amount: 1_200, reason: 'Never existed in game', requestId: ids()[0] },
        ]);
    });

    it('a write-off the server refuses in words says Write-off failed, in its words', async () => {
        h.rpc.mockImplementation(async () => { throw status('That account no longer holds money. (ref: 4)', 409, { code: 'X' }); });
        render(<Host writeOff={OVERDRAWN} />);
        fireEvent.click(screen.getByRole('button', { name: 'Open' }));
        await screen.findByTestId('write-off-dialog');
        fireEvent.change(screen.getByTestId('write-off-reason'), { target: { value: 'Never existed in game' } });
        await press('write-off-submit');
        const banner = await screen.findByTestId('adjust-failure');
        expect(banner).toHaveAttribute('data-failure', 'refused');
        expect(banner).toHaveTextContent('Write-off failed');
        expect(banner).toHaveTextContent('That account no longer holds money.');
        expect(banner).not.toHaveTextContent('ref:');
    });
});
