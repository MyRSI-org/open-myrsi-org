import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, waitFor } from '@testing-library/react';
import { _resetRealtimeHealth } from '../lib/realtimeHealth';

// =============================================================================
// The client half of the office grant fan-out (lib/db/government/internal.ts fanOut*)
// =============================================================================
// The real DataCoreProvider and the real SessionProvider. The server tells a member to re-read their own record three ways:
// `user_update { userId }` (one member), `{ userIds }` (a chunk of named members, past 25) and `{ self: true }` (no id: the
// office policy or Government's switch moved). The last two move only the named members' OWN permissions, never a roster row,
// so nobody refetches `main` for them and only the named (or, for `self`, every) tab reads itself. The session reads itself
// again at officeGrantsUntil. Another member's Manage tab (Office permissions) hears the events that name nobody too, through
// the real provider.

interface FakeChannel {
    name: string;
    handlers: Map<string, (payload: unknown) => void>;
    on(kind: string, filter: { event?: string }, cb: (payload: unknown) => void): FakeChannel;
    subscribe(cb?: (status: string) => void): FakeChannel;
}

const SELF = 5;
const OTHER = 6;

const h = vi.hoisted(() => ({
    channels: [] as unknown[],
    subsetReads: [] as string[],
    detailReads: [] as number[],
    fetched: [] as string[],
    serverPerms: ['gov:view'] as string[],
    serverOffice: [] as string[],
    serverUntil: null as string | null,
    currentUser: null as null | Record<string, unknown>,
    // Once booted, a boot read answers what the server holds now: a self read that moves the permissions reads the boot.
    booted: false,
    ui: { setIsTogglingDuty: () => undefined, addToast: () => undefined, playSound: () => undefined, setOperationAlert: () => undefined },
    data: null as unknown as Record<string, unknown>,
    requests: { registerRefreshUser: () => () => undefined },
    notification: { addToast: () => undefined, confirm: async () => true },
}));
h.data = {
    setStateFromData: () => undefined, discordConfig: { clientId: 'c' }, brandingConfig: {}, allUsers: [],
    fetchUserDetail: async (id: number) => {
        h.detailReads.push(id);
        return { id, name: 'Me', permissions: [...h.serverPerms, ...h.serverOffice], officePermissions: [...h.serverOffice], officeGrantsUntil: h.serverUntil };
    },
};

vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), h));
vi.mock('../services/apiService', () => ({
    default: {
        rpc: async () => ({ data: null }),
        getStateSubset: async (q: string) => { h.subsetReads.push(q); return {}; },
        getInitialState: async () => (!h.currentUser ? {} : {
            currentUser: h.booted
                ? { ...h.currentUser, permissions: [...h.serverPerms, ...h.serverOffice], officePermissions: [...h.serverOffice], officeGrantsUntil: h.serverUntil }
                : h.currentUser,
        }),
    },
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => h.data }));
vi.mock('../contexts/UIContext', () => ({ useUI: () => h.ui }));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => h.requests }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => h.notification }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ refreshDuty: async () => undefined }) }));

const { DataCoreProvider, useDataCore } = await import('../contexts/DataCoreContext');
const { SessionProvider, useSession } = await import('../contexts/SessionContext');
const OfficeGrantsManageBlock = (await import('../components/views/personnel/record/OfficeGrantsManageBlock')).default;

let core: ReturnType<typeof useDataCore>;
let session: ReturnType<typeof useSession>;
const CoreProbe: React.FC = () => { const v = useDataCore(); React.useEffect(() => { core = v; }, [v]); return null; };
const SessionProbe: React.FC = () => { const v = useSession(); React.useEffect(() => { session = v; }, [v]); return null; };

const baseChannel = () => (h.channels as FakeChannel[]).filter((c) => c.name === 'live').at(-1) as FakeChannel;
async function fire(payload: Record<string, unknown>) {
    const handler = baseChannel().handlers.get('user_update');
    expect(handler).toBeTypeOf('function');
    await act(async () => { await handler?.({ payload }); });
}
/** Past the relay's cooldown, so the next event is not coalesced into the last. */
const settle = async () => act(async () => { await vi.advanceTimersByTimeAsync(11_000); });

async function boot(over: Record<string, unknown> = {}, extra: React.ReactNode = null) {
    h.currentUser = { id: SELF, name: 'Me', avatarUrl: '', permissions: ['gov:view'], officePermissions: [], timezone: 'UTC', ...over };
    render(<DataCoreProvider><CoreProbe /><SessionProvider><SessionProbe />{extra}</SessionProvider></DataCoreProvider>);
    await act(async () => {
        core.registerFetchDataSubset(async (subset: string) => { h.fetched.push(subset); });
        core.registerFeatureFlags({ warehouseEnabled: false, governmentsEnabled: false, financesEnabled: false, quartermasterEnabled: false });
        await core.notifyDbConnected('org-1');
    });
    await waitFor(() => expect(session.currentUser?.id).toBe(SELF));
    h.booted = true;
    h.fetched = [];
    h.detailReads = [];
}

beforeEach(() => {
    h.channels = []; h.subsetReads = []; h.detailReads = []; h.fetched = []; h.serverPerms = ['gov:view']; h.serverOffice = []; h.serverUntil = null; h.booted = false;
    _resetRealtimeHealth();
    vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => { vi.useRealTimers(); cleanup(); });

describe('{ userIds }: a chunk of named members', () => {
    it('naming me: my record is re-read and the grant lands; nobody refetches the roster', async () => {
        await boot();
        await settle();
        h.serverOffice = ['intel:view'];
        await fire({ userIds: [OTHER, SELF, 99] });
        await waitFor(() => expect(session.currentUser?.permissions).toContain('intel:view'));
        await settle();
        expect(h.detailReads).toEqual([SELF]);
        expect(h.fetched).not.toContain('main');
    });

    it('not naming me: no re-read of my record, and no roster refetch', async () => {
        await boot();
        await settle();
        await fire({ userIds: [OTHER, 99] });
        await settle();
        await settle();
        expect(h.detailReads).toEqual([]);
        expect(h.fetched).not.toContain('main');
    });
});

describe('{ self: true }: no id, every tab re-reads itself', () => {
    it('my record is re-read and the grant goes; the roster is not refetched', async () => {
        await boot({ permissions: ['gov:view', 'intel:view'], officePermissions: ['intel:view'] });
        await settle();
        await fire({ self: true });
        await settle();
        await waitFor(() => expect(session.currentUser?.permissions).not.toContain('intel:view'));
        expect(session.currentUser?.officePermissions).toEqual([]);
        expect(h.detailReads).toEqual([SELF]);
        expect(h.fetched).not.toContain('main');
    });

    it('a bulk event still refetches the roster (the roles editor, an award): that path is unchanged', async () => {
        await boot();
        await settle();
        await fire({ bulk: true, count: 30 });
        await settle();
        expect(h.fetched).toContain('main');
    });
});

describe('officeGrantsUntil: the session reads itself when the giving seat ends', () => {
    it('at the instant the term ends the record is read again and the grant goes, with no event from the server', async () => {
        const until = new Date(Date.now() + 60_000).toISOString();
        await boot({ permissions: ['gov:view', 'intel:view'], officePermissions: ['intel:view'], officeGrantsUntil: until });
        // The server now refuses it (the term ended); nothing is broadcast.
        h.serverOffice = [];
        await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
        expect(h.detailReads).toEqual([]);
        await act(async () => { await vi.advanceTimersByTimeAsync(32_000); });
        await waitFor(() => expect(session.currentUser?.permissions).not.toContain('intel:view'));
        expect(h.detailReads).toEqual([SELF]);
        expect(session.currentUser?.officeGrantsUntil).toBeNull();
    });

    it('no term to wait for: no timer, no read', async () => {
        await boot({ permissions: ['gov:view', 'intel:view'], officePermissions: ['intel:view'], officeGrantsUntil: null });
        await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000); });
        expect(h.detailReads).toEqual([]);
    });
});

describe("Office permissions on another member's Manage tab hears the events that name nobody", () => {
    const MEMBER = 41;
    const reads = () => h.subsetReads.filter((q) => q === `member_office_grants&id=${MEMBER}`).length;
    const bootWithBlock = async () => {
        await boot({ permissions: ['gov:view', 'admin:config:roles'] }, <OfficeGrantsManageBlock memberId={MEMBER} memberName="River" timeZone="UTC" alone />);
        await waitFor(() => expect(reads()).toBe(1));
        await settle();
    };

    it('a policy save or a Government switch move ({ self: true }) reads it again; the roster is not refetched', async () => {
        await bootWithBlock();
        await fire({ self: true });
        await waitFor(() => expect(reads()).toBe(2));
        await settle();
        expect(h.fetched).not.toContain('main');
    });

    it('a bulk one (a role change) reads it again; one naming somebody else does not', async () => {
        await bootWithBlock();
        await fire({ userId: 99 });
        await settle();
        expect(reads()).toBe(1);
        await fire({ userIds: [99, OTHER] });
        await settle();
        expect(reads()).toBe(1);
        await fire({ bulk: true, count: 30 });
        await waitFor(() => expect(reads()).toBe(2));
    });

    it('one naming the member reads it again', async () => {
        await bootWithBlock();
        await fire({ userIds: [MEMBER] });
        await waitFor(() => expect(reads()).toBe(2));
    });

    it('a flood that names nobody is coalesced: a burst and one trailing read, never one read per event', async () => {
        await bootWithBlock();
        for (let i = 0; i < 12; i += 1) await fire({ self: true });
        await settle();
        await settle();
        expect(reads()).toBeGreaterThan(1);
        expect(reads()).toBeLessThanOrEqual(1 + 3 + 1);
    });
});
