import React, { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';

// Going back to a page: SessionContext tells the tab's standing listeners (apiService.tellStandingLost, which empties the read memory)
// at the word: a boot that answers no member, a ban's notice or a suspended org, whether or not that boot lands; a forced logout; Sign
// out as it is pressed. A boot that answers the member, or could not tell, says nothing of it.

const { api, peers } = vi.hoisted(() => ({
    api: { getInitialState: vi.fn(), beginOAuth: vi.fn(), rpc: vi.fn(), onPlatformSignal: vi.fn(() => () => {}), tellStandingLost: vi.fn() },
    peers: {
        setStateFromData: vi.fn(), fetchUserDetail: vi.fn(), setIsTogglingDuty: vi.fn(), addToast: vi.fn(), playSound: vi.fn(), setOperationAlert: vi.fn(),
        simpleAction: vi.fn(), registerViewPermissions: vi.fn(), refreshDuty: vi.fn(), registerRefreshUser: vi.fn(() => () => {}),
        allUsers: [] as never[], discordConfig: { clientId: 'client-id' }, brandingConfig: {},
    },
}));
vi.mock('../services/apiService', () => ({ default: api }));
const forced = vi.hoisted(() => vi.fn());
vi.mock('../lib/forcedExit', () => ({ leaveByForce: forced, leavingByForce: () => false }));
vi.mock('../services/platformStatus', () => ({ STATUS_POLL_MS: 30_000, fetchPlatformStatus: async () => null }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        setStateFromData: peers.setStateFromData, discordConfig: peers.discordConfig, brandingConfig: peers.brandingConfig,
        allUsers: peers.allUsers, fetchUserDetail: peers.fetchUserDetail,
    }),
}));
vi.mock('../contexts/UIContext', () => ({
    useUI: () => ({ setIsTogglingDuty: peers.setIsTogglingDuty, addToast: peers.addToast, playSound: peers.playSound, setOperationAlert: peers.setOperationAlert }),
}));
vi.mock('../contexts/DataCoreContext', () => ({
    REALTIME_RECONNECTED_EVENT: 'app:realtime:reconnected',
    useDataCore: () => ({ simpleAction: peers.simpleAction, registerViewPermissions: peers.registerViewPermissions, registerSessionCheck: () => {} }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ refreshDuty: peers.refreshDuty, dutyReadsNow: () => 0 }) }));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ registerRefreshUser: peers.registerRefreshUser }) }));

const { SessionProvider, useSession } = await import('../contexts/SessionContext');

const probe: { latest: ReturnType<typeof useSession> | null } = { latest: null };
function Probe() {
    const s = useSession();
    useEffect(() => { probe.latest = s; });
    return <span data-testid="init">{String(s.isInitialized)}</span>;
}
const me = { id: 1, name: 'Probe', role: 'Member', roleId: 3, permissions: [], timezone: 'UTC', organizationId: 'org-1' };
const signedIn = async () => {
    render(<SessionProvider><Probe /></SessionProvider>);
    await waitFor(() => expect([screen.getByTestId('init').textContent, probe.latest?.currentUser?.id]).toEqual(['true', 1]));
    api.tellStandingLost.mockClear();
    peers.setStateFromData.mockClear();
};
const read = () => act(async () => { await probe.latest?.refreshUser(); });

beforeEach(() => {
    probe.latest = null;
    api.getInitialState.mockReset().mockResolvedValue({ currentUser: me });
    api.rpc.mockReset().mockResolvedValue({});
    api.tellStandingLost.mockReset();
    forced.mockReset();
    for (const k of ['error', 'warn', 'log'] as const) vi.spyOn(console, k).mockImplementation(() => undefined);
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

describe('a boot read in an open tab', () => {
    it.each([
        ['no member', {}], ['a ban\'s notice', { banNotice: { banId: 1 } }], ['a ban\'s notice beside a member', { currentUser: me, banNotice: { banId: 1 } }],
        ['a suspended org', { suspended: true }], ['a suspended org beside a member', { currentUser: me, suspended: true }],
    ])('%s is told, before anything of that boot lands', async (_what, answer) => {
        await signedIn();
        api.getInitialState.mockResolvedValue(answer);
        await read();
        expect(api.tellStandingLost).toHaveBeenCalledTimes(1);
        expect(api.tellStandingLost.mock.invocationCallOrder[0]).toBeLessThan(peers.setStateFromData.mock.invocationCallOrder[0]);
    });

    it('one overtaken by a newer boot is told all the same', async () => {
        await signedIn();
        let older: (a: unknown) => void = () => undefined;
        api.getInitialState.mockReturnValueOnce(new Promise((r) => { older = r; }));
        let first: Promise<unknown> = Promise.resolve();
        act(() => { first = probe.latest?.refreshUser() ?? first; });
        await read();
        expect(api.tellStandingLost).not.toHaveBeenCalled();
        await act(async () => { older({}); await first; });
        expect(api.tellStandingLost).toHaveBeenCalledTimes(1);
    });

    it('the member again, and one that could not tell, say nothing of it', async () => {
        await signedIn();
        await read();
        api.getInitialState.mockResolvedValue({ error: 'DATABASE_UNAVAILABLE' });
        await read();
        api.getInitialState.mockRejectedValue(Object.assign(new Error('no'), { status: 502 }));
        await read();
        expect(api.tellStandingLost).not.toHaveBeenCalled();
    });

    it('a forced logout newer than this tab is told; an older one is not', async () => {
        await signedIn();
        api.getInitialState.mockResolvedValue({ currentUser: me, platformSettings: { force_logout_timestamp: '2020-01-01T00:00:00.000Z' } });
        await read();
        expect(api.tellStandingLost).not.toHaveBeenCalled();
        expect(forced).not.toHaveBeenCalled();
        api.getInitialState.mockResolvedValue({ currentUser: me, platformSettings: { force_logout_timestamp: new Date(Date.now() + 60_000).toISOString() } });
        await read();
        expect(api.tellStandingLost).toHaveBeenCalledTimes(1);
        // The tab leaves whatever is unsaved in it: nobody is asked (lib/forcedExit.ts).
        expect(forced).toHaveBeenCalledTimes(1);
    });
});

it('Sign out is the member\'s own act: a save still out is asked about', async () => {
    await signedIn();
    await act(async () => { probe.latest?.logout(); });
    await waitFor(() => expect(probe.latest?.currentUser).toBeNull());
    expect(forced).not.toHaveBeenCalled();
});

it('Sign out is told as it is pressed, the revocation not sent yet and the member still here', async () => {
    await signedIn();
    api.rpc.mockReturnValue(new Promise(() => undefined));
    act(() => { probe.latest?.logout(); });
    expect(api.tellStandingLost).toHaveBeenCalledTimes(1);
    expect(probe.latest?.currentUser?.id).toBe(1);
    expect(api.rpc.mock.calls.some(([a]) => a === 'user:logout')).toBe(false);
});
