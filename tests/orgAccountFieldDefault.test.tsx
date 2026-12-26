import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

// =============================================================================
// The org listing's "Paid into" field. The org's default account, while it is active, is the field's value; a default
// since deactivated is no default: the field asks for an account (never seeming to show the first active one while it
// sends none, which the writer then refuses with NEEDS_ACCOUNT), and the account picked is the one sent.
// =============================================================================

const h = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));

const { AccountField } = await import('../components/views/marketplace/listings/OrgListingFields');

const ACCOUNTS = [
    { id: 5, name: 'Trade account', isActive: true },
    { id: 6, name: 'Operations', isActive: true },
    { id: 7, name: 'Closed', isActive: false },
];

beforeEach(() => {
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => ACCOUNTS);
});

describe('Paid into', () => {
    it('an active default is the value, named as the default', async () => {
        render(<AccountField mayReadAccounts defaultId={5} value={null} onChange={() => undefined} />);
        const select = await screen.findByTestId('org-account') as HTMLSelectElement;
        expect(select.value).toBe('5');
        expect(screen.getByRole('option', { name: 'Trade account (the default)' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'Choose an account' })).toBeNull();
    });

    it('a default since deactivated: the field asks for an account, and the one picked is sent', async () => {
        const onChange = vi.fn();
        render(<AccountField mayReadAccounts defaultId={7} value={null} onChange={onChange} />);
        const select = await screen.findByTestId('org-account') as HTMLSelectElement;
        await waitFor(() => expect(screen.getByRole('option', { name: 'Choose an account' })).toBeInTheDocument());
        expect(select.value).toBe('');
        expect(screen.queryByRole('option', { name: /Closed/ })).toBeNull();
        fireEvent.change(select, { target: { value: '5' } });
        expect(onChange).toHaveBeenCalledWith(5);
    });
});
