import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import type { FinanceBooks, TreasuryAccount } from '../types';
import type { FinanceRead } from '../components/views/finances/useFinanceRead';

// Accounts & rules' Service fees, the one choice of where a completed client job's fee lands; the org's active accounts
// or none, a choice archived since named as archived, a refusal said in its words.

const h = vi.hoisted(() => ({
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({ accountId: null })),
    toast: vi.fn(),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast }) }));

const ServiceFees = (await import('../components/views/finances/accounts/ServiceFees')).default;
const { SERVICE_FEE_WORDS, landBooks } = await import('../components/views/finances/accounts/accountsModel');

const account = (id: number, name: string, isActive = true) => ({ id, name, isActive, balanceCached: 0 }) as unknown as TreasuryAccount;
const ACCOUNTS = [account(1, 'Contracts'), account(2, 'General'), account(3, 'Old box', false)];
const booksWith = (fee: FinanceBooks['serviceFeeAccount']): FinanceRead<FinanceBooks> => ({
    read: { status: 'ok', refreshing: false, data: { serviceFeeAccount: fee } as FinanceBooks },
    retry: vi.fn(async () => undefined),
});
const select = () => screen.getByTestId('service-fee-account') as HTMLSelectElement;
const optionWords = () => Array.from(select().options).map((o) => o.textContent);

beforeEach(() => { h.rpc.mockClear(); h.toast.mockClear(); });
afterEach(() => cleanup());

describe('Service fees', () => {
    it('none chosen: None, then the active accounts only, and the hint says nothing is booked', () => {
        render(<ServiceFees books={booksWith({ state: 'ok', data: null })} accounts={ACCOUNTS} onSaved={vi.fn()} />);
        expect(select().value).toBe('');
        expect(optionWords()).toEqual(['None', 'Contracts', 'General']);
        expect(screen.getByText(SERVICE_FEE_WORDS.hintNone)).toBeInTheDocument();
    });

    it('choosing an account sends its id, choosing None sends null; each is told and the read is taken again', async () => {
        const onSaved = vi.fn();
        const { unmount } = render(<ServiceFees books={booksWith({ state: 'ok', data: null })} accounts={ACCOUNTS} onSaved={onSaved} />);
        fireEvent.change(select(), { target: { value: '2' } });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('finance:set_service_fee_account', { accountId: 2 }));
        await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
        unmount();
        render(<ServiceFees books={booksWith({ state: 'ok', data: 1 })} accounts={ACCOUNTS} onSaved={onSaved} />);
        expect(select().value).toBe('1');
        expect(screen.getByText(SERVICE_FEE_WORDS.hintChosen)).toBeInTheDocument();
        fireEvent.change(select(), { target: { value: '' } });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('finance:set_service_fee_account', { accountId: null }));
    });

    it('a choice archived since is named as archived, never offered as active', () => {
        render(<ServiceFees books={booksWith({ state: 'ok', data: 3 })} accounts={ACCOUNTS} onSaved={vi.fn()} />);
        expect(select().value).toBe('3');
        expect(optionWords()).toEqual(['None', 'Old box (archived)', 'Contracts', 'General']);
        expect(screen.getByText(SERVICE_FEE_WORDS.hintArchived)).toBeInTheDocument();
    });

    it('a refusal is said in its words; an unread choice says so, never None', async () => {
        h.rpc.mockRejectedValueOnce(new Error('That account is archived. Choose an active account.'));
        const { unmount } = render(<ServiceFees books={booksWith({ state: 'ok', data: null })} accounts={ACCOUNTS} onSaved={vi.fn()} />);
        fireEvent.change(select(), { target: { value: '1' } });
        await waitFor(() => expect(h.toast).toHaveBeenCalledWith(SERVICE_FEE_WORDS.notSaved, null, '', expect.objectContaining({ variant: 'error', description: 'That account is archived. Choose an active account.' })));
        unmount();
        render(<ServiceFees books={booksWith({ state: 'unavailable' })} accounts={ACCOUNTS} onSaved={vi.fn()} />);
        expect(screen.queryByTestId('service-fee-account')).toBeNull();
    });

    it('the books read lands the choice block by block: a junk value is unavailable, never None', () => {
        const base = { holders: {}, memberSet: { state: 'unavailable' }, otherReadingSets: { state: 'unavailable' } };
        expect(landBooks({ ...base, serviceFeeAccount: { state: 'ok', data: 4 } })?.serviceFeeAccount).toEqual({ state: 'ok', data: 4 });
        expect(landBooks({ ...base, serviceFeeAccount: { state: 'ok', data: null } })?.serviceFeeAccount).toEqual({ state: 'ok', data: null });
        expect(landBooks({ ...base, serviceFeeAccount: { state: 'ok', data: '4' } })?.serviceFeeAccount).toEqual({ state: 'unavailable' });
        expect(landBooks({ ...base })?.serviceFeeAccount).toEqual({ state: 'unavailable' });
    });
});
