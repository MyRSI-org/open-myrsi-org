import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';

// WHY THIS INVARIANT MATTERS
// --------------------------
// A deep link into the tenant app (`/?view=request-detail&request=<uuid>`) that needs a
// login goes through Discord, and the OAuth callback comes back on `/?code=&state=` with
// our query gone. The one line that makes the link survive is `stashPendingAddress()` at
// the top of `SessionContext.login()`. The addressable-records suite proves what the
// stash does once it exists; this file proves that login() writes it — the wiring the
// other suite simulated by hand.

const { api } = vi.hoisted(() => ({
    api: {
        getInitialState: vi.fn(),
        beginOAuth: vi.fn(),
        rpc: vi.fn(),
    },
}));
vi.mock('../services/apiService', () => ({ default: api }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        setStateFromData: vi.fn(),
        discordConfig: { clientId: 'client-id' },
        brandingConfig: {},
        allUsers: [],
        fetchUserDetail: vi.fn(),
    }),
}));
vi.mock('../contexts/UIContext', () => ({
    useUI: () => ({
        setIsTogglingDuty: vi.fn(), addToast: vi.fn(), playSound: vi.fn(), setOperationAlert: vi.fn(),
    }),
}));
vi.mock('../contexts/DataCoreContext', () => ({
    useDataCore: () => ({ simpleAction: vi.fn(), registerViewPermissions: vi.fn(), registerSessionCheck: vi.fn() }),
}));
// The session provider reaches the members slice for the narrow duty refetch after a
// shift mutation; this harness mounts it without a MembersProvider.
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ refreshDuty: vi.fn() }),
}));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({ registerRefreshUser: vi.fn() }),
}));

import { SessionProvider, useSession } from '../contexts/SessionContext';
import { PENDING_ADDRESS_KEY } from '../lib/addressable';

const U1 = 'SR-A1B2C3';

function Probe() {
    const { login, isInitialized } = useSession();
    return (
        <div>
            <span data-testid="init">{String(isInitialized)}</span>
            <button type="button" onClick={login}>login</button>
        </div>
    );
}

beforeEach(() => {
    sessionStorage.clear();
    api.getInitialState.mockReset().mockResolvedValue({});
    // Never resolve: the redirect that follows would assign window.location, which jsdom
    // cannot do. The stash is written synchronously before the nonce is requested.
    api.beginOAuth.mockReset().mockReturnValue(new Promise(() => {}));
    api.rpc.mockReset().mockResolvedValue({});
});

async function mount(url: string) {
    window.history.replaceState({}, '', url);
    render(<SessionProvider><Probe /></SessionProvider>);
    await waitFor(() => expect(screen.getByTestId('init').textContent).toBe('true'));
}

describe('SessionContext.login() parks the deep link for the OAuth round trip', () => {
    it('stashes our address params, and only ours, before redirecting', async () => {
        await mount(`/?view=request-detail&request=${U1}&utm=x`);
        await act(async () => { screen.getByText('login').click(); });
        expect(sessionStorage.getItem(PENDING_ADDRESS_KEY)).toBe(`?view=request-detail&request=${U1}`);
        expect(api.beginOAuth).toHaveBeenCalledTimes(1);
    });

    it('stashes a changelog version\'s anchor beside the query, the one anchor that rides along', async () => {
        await mount('/?view=changelog#v15.5.0');
        await act(async () => { screen.getByText('login').click(); });
        expect(sessionStorage.getItem(PENDING_ADDRESS_KEY)).toBe('?view=changelog#v15.5.0');
    });

    it('stashes nothing when the address carries nothing of ours', async () => {
        await mount('/?source=pwa');
        await act(async () => { screen.getByText('login').click(); });
        expect(sessionStorage.getItem(PENDING_ADDRESS_KEY)).toBeNull();
    });
});
