import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';

// =============================================================================
// Signing out turns this device's push off. SessionContext.logout() lets the browser's subscription go and sends its
// endpoint on user:logout, so the server drops the row (tests/pushDevicesOwn.test.ts holds the server half). A browser
// with no subscription, or no push machinery, signs out exactly as before.
// =============================================================================

const { api } = vi.hoisted(() => ({
    api: { getInitialState: vi.fn(), beginOAuth: vi.fn(), rpc: vi.fn() },
}));
vi.mock('../services/apiService', () => ({ default: api }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ setStateFromData: vi.fn(), discordConfig: { clientId: 'client-id' }, brandingConfig: {}, allUsers: [], fetchUserDetail: vi.fn() }),
}));
vi.mock('../contexts/UIContext', () => ({
    useUI: () => ({ setIsTogglingDuty: vi.fn(), addToast: vi.fn(), playSound: vi.fn(), setOperationAlert: vi.fn() }),
}));
vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => ({ simpleAction: vi.fn(), registerViewPermissions: vi.fn(), registerSessionCheck: vi.fn() }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ refreshDuty: vi.fn() }) }));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ registerRefreshUser: vi.fn() }) }));

import { SessionProvider, useSession } from '../contexts/SessionContext';

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-abc';

function Probe() {
    const { logout, isInitialized } = useSession();
    return (
        <div>
            <span data-testid="init">{String(isInitialized)}</span>
            <button type="button" onClick={logout}>sign out</button>
        </div>
    );
}

let unsubscribe: ReturnType<typeof vi.fn>;
function installWorker(subscribed: boolean) {
    unsubscribe = vi.fn(async () => true);
    const sub = subscribed ? { endpoint: ENDPOINT, unsubscribe } : null;
    Object.defineProperty(navigator, 'serviceWorker', {
        value: { getRegistration: async () => ({ pushManager: { getSubscription: async () => sub } }) },
        configurable: true,
    });
}

beforeEach(() => {
    api.getInitialState.mockReset().mockResolvedValue({});
    api.beginOAuth.mockReset().mockReturnValue(new Promise(() => {}));
    api.rpc.mockReset().mockResolvedValue({});
});
afterEach(() => { delete (navigator as unknown as Record<string, unknown>).serviceWorker; });

async function signOut() {
    render(<SessionProvider><Probe /></SessionProvider>);
    await waitFor(() => expect(screen.getByTestId('init').textContent).toBe('true'));
    await act(async () => { screen.getByRole('button', { name: 'sign out' }).click(); });
    await waitFor(() => expect(api.rpc.mock.calls.some(([a]) => a === 'user:logout')).toBe(true));
}
const logoutPayload = () => api.rpc.mock.calls.find(([a]) => a === 'user:logout')?.[1];

describe('signing out turns this device’s push off', () => {
    it('the browser lets its subscription go and user:logout carries its endpoint', async () => {
        installWorker(true);
        await signOut();
        expect(logoutPayload()).toEqual({ pushEndpoint: ENDPOINT });
        expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    it('a browser with no subscription signs out as before', async () => {
        installWorker(false);
        await signOut();
        expect(logoutPayload()).toEqual({});
    });

    it('a browser with no push machinery signs out as before', async () => {
        await signOut();
        expect(logoutPayload()).toEqual({});
    });
});
