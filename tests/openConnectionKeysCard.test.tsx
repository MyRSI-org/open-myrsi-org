// The card a key is typed into, on the page of its service.
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ rpc: vi.fn(), may: true, confirm: vi.fn(async () => true) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => h.may }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm }) }));
const { default: ConnectionKeys } = await import('../components/open/ConnectionKeys');

const livekit = (state: string) => [{ name: 'url', state, locked: false, value: state === 'none' ? null : 'wss://voice.example.org' }, { name: 'apiKey', state: 'server', locked: true, value: null }, { name: 'apiSecret', state, locked: false, value: null }];
const keys = (state: string) => ({ mayChange: true, services: { livekit: livekit(state) } });
beforeEach(() => { h.rpc.mockReset(); h.confirm.mockClear(); h.may = true; });

describe('the card for the keys of a service', () => {
    it('says what is set where, sends only what was typed, and empties the fields after', async () => {
        h.rpc.mockImplementation(async (a: string) => (a === 'admin:connection_keys' ? keys('none') : { keys: keys('saved'), test: { ok: true, words: 'LiveKit is answering.' } }));
        const changed = vi.fn();
        render(<ConnectionKeys services={['livekit']} onChanged={changed} />);
        const card = within(await screen.findByTestId('keys-livekit'));
        expect(card.getByTestId('key-livekit-apiKey')).toHaveTextContent("Set in the server's settings");
        expect(card.queryByLabelText('API key')).toBeNull();
        const save = card.getByRole('button', { name: 'Save' });
        expect(save).toBeDisabled();
        const secret = card.getByLabelText('API secret');
        expect(secret).toHaveAttribute('type', 'password');
        fireEvent.change(secret, { target: { value: 'typed' } });
        fireEvent.click(save);
        expect(await card.findByRole('status')).toHaveTextContent('Saved. LiveKit is answering.');
        expect(h.rpc).toHaveBeenCalledWith('admin:save_connection_keys', { service: 'livekit', values: { apiSecret: 'typed' } });
        expect(card.getByLabelText('API secret')).toHaveValue('');
        expect(changed).toHaveBeenCalledTimes(1);
    });
    it('asks before it removes, and says a refusal in the server\'s words', async () => {
        h.rpc.mockImplementation(async (a: string) => { if (a === 'admin:connection_keys') return keys('saved'); throw new Error('Turn the bot off first, then remove it.'); });
        render(<ConnectionKeys services={['livekit']} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Remove the keys' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Turn the bot off first');
        expect(h.confirm).toHaveBeenCalledTimes(1);
    });
    it('draws nothing for anyone else', async () => {
        h.rpc.mockResolvedValue({ mayChange: false });
        const { container, unmount } = render(<ConnectionKeys services={['livekit']} />);
        await waitFor(() => expect(h.rpc).toHaveBeenCalled());
        expect(container).toBeEmptyDOMElement();
        unmount(); h.rpc.mockClear(); h.may = false;
        render(<ConnectionKeys services={['livekit']} />);
        expect(h.rpc).not.toHaveBeenCalled();
    });
});
