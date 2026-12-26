import React, { useLayoutEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';

// =============================================================================
// The pre-session wire through the REAL SessionProvider.
// =============================================================================
// WHY THIS FILE EXISTS. The one load-bearing wire of the founding journey — `claimOrg` writing
// `adminSetupToken` onto the pending identity and `handleNewUserSetup` forwarding it to
// `auth:finalize_setup` — had no test at either end: the wizard tests mock `useSession` (their
// claimOrg mock writes the token itself) and the server tests drive the handlers directly. Drop
// the token from either line and the whole suite stays green while the founder is created as a
// plain member with the single-use code already consumed. So this file mounts the provider itself,
// with the same six mocks tests/loginStashesAddress uses, and pins: (a) the tab store restores
// `pendingUser` on a boot with no `?code=` and NEVER on one with it; (b) claimOrg posts { code
// (normalised), discordId, rsiCodeToken } FROM the identity and writes
//       the adminSetupToken to state AND the store; (c) setPendingHandle persists the handle; (d)
//       handleNewUserSetup finalizes once with the identity's tokens + isAdmin true, awaits the
//       authed bundle BEFORE the identity is cleared (the found strip stays on screen until the
//       gates have a session to route on), and clears the slot after; (e) a member (no claim)
//       finalizes with isAdmin false and no token; (f) checkRsi posts { rsiHandle, discordId,
//       rsiCodeToken } from the identity — never a typed code; (g) a boot whose bundle carries a
//       live currentUser clears a stale stored identity (a session is shared across tabs; the tab
//       store is not). res.adminSetupToken`) → (b) and (d) red; undefined` in the finalize payload)
//       → (d) red; swap refreshUser/writePendingUser back → (d) red; drop the live-session clear in
//       refreshUser → (g) red; drop the code normalisation → (b) red.

const { api, peers } = vi.hoisted(() => ({
    api: {
        getInitialState: vi.fn(),
        beginOAuth: vi.fn(),
        rpc: vi.fn(),
        claimOrg: vi.fn(),
        checkRsi: vi.fn(),
        finalizeUserSetup: vi.fn(),
    },
    // STABLE across renders — the real contexts hand out memoised callbacks, and `refreshUser`
    // (and so the boot effect) is keyed on `setStateFromData`; a fresh vi.fn() per render would
    // re-run the boot on every state change and count a phantom getInitialState.
    peers: {
        setStateFromData: vi.fn(),
        fetchUserDetail: vi.fn(),
        setIsTogglingDuty: vi.fn(), addToast: vi.fn(), playSound: vi.fn(), setOperationAlert: vi.fn(),
        simpleAction: vi.fn(), registerViewPermissions: vi.fn(),
        refreshDuty: vi.fn(),
        registerRefreshUser: vi.fn(() => () => {}),
        allUsers: [] as never[],
        discordConfig: { clientId: 'client-id' },
        brandingConfig: {},
    },
}));
vi.mock('../services/apiService', () => ({ default: api }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        setStateFromData: peers.setStateFromData,
        discordConfig: peers.discordConfig,
        brandingConfig: peers.brandingConfig,
        allUsers: peers.allUsers,
        fetchUserDetail: peers.fetchUserDetail,
    }),
}));
vi.mock('../contexts/UIContext', () => ({
    useUI: () => ({
        setIsTogglingDuty: peers.setIsTogglingDuty, addToast: peers.addToast, playSound: peers.playSound,
        setOperationAlert: peers.setOperationAlert,
    }),
}));
vi.mock('../contexts/DataCoreContext', () => ({
    useDataCore: () => ({ simpleAction: peers.simpleAction, registerViewPermissions: peers.registerViewPermissions, registerSessionCheck: () => {} }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ refreshDuty: peers.refreshDuty }),
}));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({ registerRefreshUser: peers.registerRefreshUser }),
}));

const { SessionProvider, useSession } = await import('../contexts/SessionContext');
const { PENDING_IDENTITY_KEY, savePendingIdentity } = await import('../lib/pendingIdentity');
type Session = ReturnType<typeof useSession>;
type PendingIdentity = NonNullable<Session['pendingUser']>;

// The latest context value, published from an effect (never from render) so the tests can call
// the provider's methods and read its state after each act().
const probe: { latest: Session | null } = { latest: null };
function Probe() {
    const s = useSession();
    // A layout effect lands in the commit that draws `init`; a passive one can run after mount() has seen it say true.
    useLayoutEffect(() => { probe.latest = s; });
    return <span data-testid="init">{String(s.isInitialized)}</span>;
}
const session = (): Session => {
    if (!probe.latest) throw new Error('the probe never rendered');
    return probe.latest;
};

const identity = (extra: Partial<PendingIdentity> = {}): PendingIdentity => ({
    discordId: '1234567890',
    name: 'mira.vaunt',
    avatarUrl: '',
    rsiVerificationCode: 'RSI-7K4QBX2N1234',
    rsiCodeToken: 'signed.rsi.token',
    isAdminSetup: false,
    exp: Date.now() + 3_600_000,
    ...extra,
});
const storedIdentity = (): Record<string, unknown> | null => JSON.parse(sessionStorage.getItem(PENDING_IDENTITY_KEY) ?? 'null');
const MEMBER = { id: 7, name: 'mira.vaunt', avatarUrl: '', permissions: [] as string[], timezone: 'UTC' };

beforeEach(() => {
    probe.latest = null;
    sessionStorage.clear();
    localStorage.clear();
    api.getInitialState.mockReset().mockResolvedValue({});
    // Never resolve: the redirect that follows would assign window.location, which jsdom cannot do.
    api.beginOAuth.mockReset().mockReturnValue(new Promise(() => {}));
    api.rpc.mockReset().mockResolvedValue({});
    api.claimOrg.mockReset();
    api.checkRsi.mockReset();
    api.finalizeUserSetup.mockReset();
});
afterEach(() => {
    vi.restoreAllMocks();
});

async function mount(url = '/') {
    window.history.replaceState({}, '', url);
    render(<SessionProvider><Probe /></SessionProvider>);
    await waitFor(() => expect(screen.getByTestId('init').textContent).toBe('true'));
    return session();
}

describe('(a) the tab store on boot', () => {
    it('restores the pending identity when the URL carries no ?code=', async () => {
        savePendingIdentity(window.sessionStorage, identity({ rsiHandle: 'MiraVaunt', claimed: true, adminSetupToken: 'held' }));
        const s = await mount('/');
        expect(s.pendingUser).toMatchObject({ discordId: '1234567890', rsiHandle: 'MiraVaunt', claimed: true, adminSetupToken: 'held' });
        expect(s.currentUser).toBeNull();
    });

    it('NEVER restores it on a ?code= boot — that callback is about to mint a fresh identity', async () => {
        // The forged/replayed-callback branch (no state nonce) logs and stops; that log is the branch's, not a defect here.
        vi.spyOn(console, 'error').mockImplementation(() => {});
        savePendingIdentity(window.sessionStorage, identity());
        const s = await mount('/?code=x');
        expect(s.pendingUser).toBeNull();
    });
});

describe('(b) claimOrg — the claim posts the identity in hand and records the proof', () => {
    it('posts { code (trimmed + uppercased), discordId, rsiCodeToken } from pendingUser; the token lands on state AND in the store', async () => {
        savePendingIdentity(window.sessionStorage, identity());
        const s = await mount();
        expect(s.pendingUser?.adminSetupToken).toBeUndefined();
        api.claimOrg.mockResolvedValue({ claimed: true, fresh: true, adminSetupToken: 't' });
        let res: unknown;
        await act(async () => { res = await session().claimOrg('  setup-4qx7t2 '); });
        expect(api.claimOrg).toHaveBeenCalledTimes(1);
        expect(api.claimOrg).toHaveBeenCalledWith({ code: 'SETUP-4QX7T2', discordId: '1234567890', rsiCodeToken: 'signed.rsi.token' });
        expect(res).toEqual({ claimed: true, fresh: true, adminSetupToken: 't' });
        await waitFor(() => expect(session().pendingUser?.adminSetupToken).toBe('t'));
        expect(session().pendingUser).toMatchObject({ claimed: true, isAdminSetup: true, adminSetupToken: 't', discordId: '1234567890' });
        expect(storedIdentity()).toMatchObject({ claimed: true, adminSetupToken: 't', rsiCodeToken: 'signed.rsi.token' });
    });

    it('a refused claim is returned as data and records NOTHING', async () => {
        savePendingIdentity(window.sessionStorage, identity());
        await mount();
        api.claimOrg.mockResolvedValue({ claimed: false, reason: 'invalid', attemptsLeft: 9, message: 'Invalid Claim Code. Please check and try again.' });
        let res: unknown;
        await act(async () => { res = await session().claimOrg('SETUP-WRONG1'); });
        expect(res).toMatchObject({ claimed: false, reason: 'invalid', attemptsLeft: 9 });
        expect(session().pendingUser?.adminSetupToken).toBeUndefined();
        expect(session().pendingUser?.claimed).toBeUndefined();
        expect(storedIdentity()).not.toHaveProperty('adminSetupToken');
    });

    it('without an identity the claim is refused client-side and nothing is posted', async () => {
        await mount();
        await expect(session().claimOrg('SETUP-4QX7T2')).rejects.toThrow(/Sign in with Discord/);
        expect(api.claimOrg).not.toHaveBeenCalled();
    });
});

describe('(c) setPendingHandle', () => {
    it('persists the handle so a reload resumes at VERIFY', async () => {
        savePendingIdentity(window.sessionStorage, identity());
        await mount();
        act(() => { session().setPendingHandle('MiraVaunt'); });
        await waitFor(() => expect(session().pendingUser?.rsiHandle).toBe('MiraVaunt'));
        expect(storedIdentity()).toMatchObject({ rsiHandle: 'MiraVaunt', rsiCodeToken: 'signed.rsi.token' });
    });
});

describe('(d) handleNewUserSetup — the founder', () => {
    it('finalizes ONCE with the identity’s tokens + isAdmin true, awaits the authed bundle BEFORE clearing the identity, and clears it after', async () => {
        savePendingIdentity(window.sessionStorage, identity({ claimed: true, isAdminSetup: true, adminSetupToken: 't', rsiHandle: 'JimHalloway' }));
        await mount();
        const finalized = { ...MEMBER, id: 9, name: 'jim.halloway' };
        api.finalizeUserSetup.mockResolvedValue(finalized);
        // What the store held at the moment the AUTHED bundle was requested: the identity must
        // still be there — the gates route on this bundle, and clearing first re-rendered the
        // founding wizard with no identity and needsSetup still true (a blank card, UNCLAIMED).
        const slotWhenRefreshed: (string | null)[] = [];
        api.getInitialState.mockReset().mockImplementation(async () => {
            slotWhenRefreshed.push(sessionStorage.getItem(PENDING_IDENTITY_KEY));
            return { currentUser: finalized, needsSetup: false };
        });
        await act(async () => { await session().handleNewUserSetup('JimHalloway'); });
        expect(api.finalizeUserSetup).toHaveBeenCalledTimes(1);
        expect(api.finalizeUserSetup.mock.calls[0][0]).toMatchObject({
            discordId: '1234567890',
            rsiHandle: 'JimHalloway',
            verificationCode: 'RSI-7K4QBX2N1234',
            rsiCodeToken: 'signed.rsi.token',
            adminSetupToken: 't',
            isAdmin: true,
        });
        // The name and avatar are the signed token's at the server: the page sends neither.
        expect(api.finalizeUserSetup.mock.calls[0][0]).not.toHaveProperty('name');
        expect(api.finalizeUserSetup.mock.calls[0][0]).not.toHaveProperty('avatarUrl');
        expect(slotWhenRefreshed).toHaveLength(1);
        expect(slotWhenRefreshed[0]).not.toBeNull();
        expect(JSON.parse(slotWhenRefreshed[0] as string)).toMatchObject({ adminSetupToken: 't' });
        // After: the session is live, setup is no longer "needed", the identity is gone from both places.
        await waitFor(() => expect(session().currentUser?.id).toBe(9));
        expect(session().needsSetup).toBe(false);
        expect(session().pendingUser).toBeNull();
        expect(sessionStorage.getItem(PENDING_IDENTITY_KEY)).toBeNull();
    });

    it('when the refreshed bundle carries no user (a failed fetch), the finalize’s own user is the fallback and the identity still clears', async () => {
        savePendingIdentity(window.sessionStorage, identity({ claimed: true, adminSetupToken: 't', rsiHandle: 'JimHalloway' }));
        await mount();
        api.finalizeUserSetup.mockResolvedValue({ ...MEMBER, id: 11 });
        api.getInitialState.mockReset().mockRejectedValue(new Error('network'));
        vi.spyOn(console, 'error').mockImplementation(() => {});
        await act(async () => { await session().handleNewUserSetup('JimHalloway'); });
        await waitFor(() => expect(session().currentUser?.id).toBe(11));
        expect(session().pendingUser).toBeNull();
        expect(sessionStorage.getItem(PENDING_IDENTITY_KEY)).toBeNull();
    });

    it('a failed finalize rethrows and keeps the identity (the strip shows the message and keeps looking)', async () => {
        savePendingIdentity(window.sessionStorage, identity({ claimed: true, adminSetupToken: 't', rsiHandle: 'JimHalloway' }));
        await mount();
        api.finalizeUserSetup.mockRejectedValue(new Error('Verification failed. Ensure the code is saved in your RSI bio and try again.'));
        vi.spyOn(console, 'error').mockImplementation(() => {});
        await expect(session().handleNewUserSetup('JimHalloway')).rejects.toThrow(/Verification failed/);
        expect(session().pendingUser?.adminSetupToken).toBe('t');
        expect(storedIdentity()).toMatchObject({ adminSetupToken: 't' });
        expect(api.getInitialState).toHaveBeenCalledTimes(1); // the boot only — no refresh on a failed finalize
    });
});

describe('(e) handleNewUserSetup — a member', () => {
    it('finalizes with isAdmin false and NO adminSetupToken', async () => {
        savePendingIdentity(window.sessionStorage, identity({ rsiHandle: 'MiraVaunt' }));
        await mount();
        api.finalizeUserSetup.mockResolvedValue({ ...MEMBER });
        api.getInitialState.mockReset().mockResolvedValue({ currentUser: { ...MEMBER }, needsSetup: false });
        await act(async () => { await session().handleNewUserSetup('MiraVaunt'); });
        expect(api.finalizeUserSetup).toHaveBeenCalledTimes(1);
        const sent = api.finalizeUserSetup.mock.calls[0][0];
        expect(sent).toMatchObject({ discordId: '1234567890', rsiHandle: 'MiraVaunt', rsiCodeToken: 'signed.rsi.token', isAdmin: false });
        expect(sent.adminSetupToken).toBeUndefined();
        await waitFor(() => expect(session().currentUser?.id).toBe(7));
        expect(sessionStorage.getItem(PENDING_IDENTITY_KEY)).toBeNull();
    });
});

describe('(f) checkRsi — the probe', () => {
    it('posts { rsiHandle, discordId, rsiCodeToken } from the identity and hands the answer back', async () => {
        savePendingIdentity(window.sessionStorage, identity());
        await mount();
        api.checkRsi.mockResolvedValue({ status: 'code_absent', checkedAt: 'x' });
        let res: unknown;
        await act(async () => { res = await session().checkRsi('MiraVaunt'); });
        expect(api.checkRsi).toHaveBeenCalledWith({ rsiHandle: 'MiraVaunt', discordId: '1234567890', rsiCodeToken: 'signed.rsi.token' });
        expect(res).toEqual({ status: 'code_absent', checkedAt: 'x' });
    });

    it('without an identity the probe is refused client-side and nothing is posted', async () => {
        await mount();
        await expect(session().checkRsi('MiraVaunt')).rejects.toThrow(/Sign in with Discord/);
        expect(api.checkRsi).not.toHaveBeenCalled();
    });
});

describe('(g) a live session clears a stale stored identity', () => {
    it('a boot whose bundle carries currentUser drops the tab’s pending identity from state and the store', async () => {
        savePendingIdentity(window.sessionStorage, identity({ rsiHandle: 'MiraVaunt' }));
        api.getInitialState.mockReset().mockResolvedValue({ currentUser: { ...MEMBER }, needsSetup: false });
        const s = await mount();
        expect(s.currentUser?.id).toBe(7);
        expect(s.pendingUser).toBeNull();
        expect(sessionStorage.getItem(PENDING_IDENTITY_KEY)).toBeNull();
    });

    it('a boot with no session keeps it (the arrival resumes at VERIFY)', async () => {
        savePendingIdentity(window.sessionStorage, identity({ rsiHandle: 'MiraVaunt' }));
        api.getInitialState.mockReset().mockResolvedValue({ needsSetup: false });
        const s = await mount();
        expect(s.currentUser).toBeNull();
        expect(s.pendingUser?.rsiHandle).toBe('MiraVaunt');
        expect(storedIdentity()).toMatchObject({ rsiHandle: 'MiraVaunt' });
    });
});
