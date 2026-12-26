// 15.8's "Rotate Encryption Key", back on Data & maintenance, and the words that say where the other keys are changed.
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ rpc: vi.fn(), may: true }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => h.may }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
const { default: SavedKeys } = await import('../components/open/SavedKeys');

const answers = (state: unknown, result?: unknown) => h.rpc.mockImplementation(async (action: string) => (action === 'admin:saved_keys' ? state : result));
beforeEach(() => { h.rpc.mockReset(); h.may = true; });

describe('the card for the keys', () => {
    it('says where the keys are changed, and offers nothing to press while no old key is set', async () => {
        answers({ mayChange: true, oldKeySet: false });
        render(<SavedKeys />);
        expect(await screen.findByText(/changed on their pages under Connections/)).toBeInTheDocument();
        expect(screen.getByText(/SECRETS_ENCRYPTION_KEY_PREVIOUS/)).toBeInTheDocument();
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('with the old key set, protects the saved keys again and says that the old key may go', async () => {
        answers({ mayChange: true, oldKeySet: true }, { rewritten: 3, current: 0, failed: 0, done: true });
        render(<SavedKeys />);
        fireEvent.click(await screen.findByRole('button', { name: 'Use the new key' }));
        expect(await screen.findByRole('status')).toHaveTextContent('3 keys are now protected by the new key. You can empty SECRETS_ENCRYPTION_KEY_PREVIOUS');
        expect(h.rpc).toHaveBeenCalledWith('admin:rewrite_saved_keys', {});
    });

    it('says to keep the old key when one was left', async () => {
        answers({ mayChange: true, oldKeySet: true }, { rewritten: 2, current: 0, failed: 1, done: false });
        render(<SavedKeys />);
        fireEvent.click(await screen.findByRole('button', { name: 'Use the new key' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('1 saved key could not be changed and was left as before. Keep the old key');
    });

    it('shows nothing to anyone else', async () => {
        answers({ mayChange: false, oldKeySet: false });
        const { container, unmount } = render(<SavedKeys />);
        await waitFor(() => expect(h.rpc).toHaveBeenCalled());
        expect(container).toBeEmptyDOMElement();
        unmount();
        h.rpc.mockClear();
        h.may = false;
        render(<SavedKeys />);
        expect(h.rpc).not.toHaveBeenCalled();
    });
});
