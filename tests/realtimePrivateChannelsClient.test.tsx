import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, waitFor, screen } from '@testing-library/react';

// =============================================================================
// The dashboard's live updates come over ONE org stream on our own server
// =============================================================================
// Both left the browser: the tab now opens one stream (GET /api/live, lib/liveClient.ts) and the SERVER decides which
// signals it carries (the staff verdict, joinsStaffChannel in lib/liveWire.ts, tests/liveStaffSplit.test.ts). This
// runs the REAL DataCoreProvider and, for the wire, the REAL SessionProvider, against the live client's seam
// (tests/helpers/fakeLiveClient.ts), and pins.
//   - one org stream per tab through the live client, and no Supabase client or channel built at all;
//   - every handler on that one stream, staff ones included, for a staff member, a non-staff member, a member on the
//     system Client role and an unplaced role alike: the browser decides nothing about staff;
//   - a permission change or a move onto or off the Client role never rebuilds the stream (the server re-judges it);
//   - a stream failure is reported to the beacon as the org stream, never by a fallback;
//   - the recovery re-reads the hot subsets and the staff subsets once and tells the EAM reader once; a degraded round
//     reads the hot set alone;
//   - the stream stopping for the session hands over to SessionContext's refreshUser; the close to the platform signal.

const h = vi.hoisted(() => ({
    channels: [] as unknown[],
    supabaseClients: 0,
    reports: [] as Array<{ channel: string; status: string }>,
    orgMeta: null as null | { clientRoleId?: number | null },
    api: {
        getInitialState: vi.fn(),
        rpc: vi.fn(),
        getStateSubset: vi.fn(),
        beginOAuth: vi.fn(),
        signalClosedAnswer: vi.fn(),
        liveHeaders: vi.fn(() => ({})),
        endSession: vi.fn(),
    },
    peers: {
        setStateFromData: vi.fn(),
        fetchUserDetail: vi.fn(),
        setIsTogglingDuty: vi.fn(), addToast: vi.fn(), playSound: vi.fn(), setOperationAlert: vi.fn(),
        refreshDuty: vi.fn(),
        registerRefreshUser: vi.fn(() => () => {}),
        allUsers: [] as never[],
        discordConfig: { clientId: 'client-id' },
        brandingConfig: {},
    },
}));

vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), h));
vi.mock('@supabase/supabase-js', () => ({
    createClient: () => { h.supabaseClients += 1; return { channel: () => { throw new Error('no browser channel'); } }; },
}));
vi.mock('../lib/realtimeHealth', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/realtimeHealth')>()),
    reportRealtimeHealth: (r: { channel: string; status: string }) => { h.reports.push({ channel: r.channel, status: r.status }); },
}));
vi.mock('../services/apiService', () => ({ default: h.api }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        setStateFromData: h.peers.setStateFromData,
        discordConfig: h.peers.discordConfig,
        brandingConfig: h.peers.brandingConfig,
        allUsers: h.peers.allUsers,
        fetchUserDetail: h.peers.fetchUserDetail,
        orgMeta: h.orgMeta,
    }),
}));
vi.mock('../contexts/UIContext', () => ({
    useUI: () => ({
        setIsTogglingDuty: h.peers.setIsTogglingDuty, addToast: h.peers.addToast, playSound: h.peers.playSound,
        setOperationAlert: h.peers.setOperationAlert,
    }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ refreshDuty: h.peers.refreshDuty }) }));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ registerRefreshUser: h.peers.registerRefreshUser }) }));

const { DataCoreProvider, useDataCore, STAFF_JOIN_PERMS, BASE_CHANNEL_EVENTS, STAFF_CHANNEL_EVENTS, REALTIME_RECONNECTED_EVENT } = await import('../contexts/DataCoreContext');
const { SessionProvider, useSession } = await import('../contexts/SessionContext');
const { lastLive } = await import('./helpers/fakeLiveClient');
const { LIVE_SESSION_RECHECK_MS } = await import('../lib/liveClient');
type FakeLiveStream = import('./helpers/fakeLiveClient').FakeLiveStream;

const ORG = '0f3c2a9e-5b1d-4c7a-9e2f-6a8b0c1d2e3f';
const CLIENT_ROLE = 4;
const MEMBER_ROLE = 9;

let core: ReturnType<typeof useDataCore>;
const CoreProbe: React.FC = () => {
    const value = useDataCore();
    useEffect(() => { core = value; }, [value]);
    return null;
};

const streams = () => (h.channels as FakeLiveStream[]).filter((c) => c.name === 'live');
const flags = { warehouseEnabled: true, governmentsEnabled: true, financesEnabled: true, quartermasterEnabled: true };
const fetched: string[] = [];

async function boot(perms: string[] = [...STAFF_JOIN_PERMS]) {
    render(<DataCoreProvider><CoreProbe /></DataCoreProvider>);
    await act(async () => {
        core.registerFetchDataSubset(async (subset: string) => { fetched.push(subset); });
        core.registerViewPermissions(perms, false, 1);
        core.registerFeatureFlags(flags);
        await core.notifyDbConnected(ORG);
    });
}

beforeEach(() => {
    h.channels = [];
    h.reports = [];
    h.supabaseClients = 0;
    h.orgMeta = null;
    h.api.signalClosedAnswer.mockClear();
    h.api.endSession.mockClear();
    fetched.length = 0;
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('one org stream per tab, no Supabase channel', () => {
    it('notifyDbConnected opens one stream through the live client and builds no Supabase client', async () => {
        await boot();
        expect(streams()).toHaveLength(1);
        expect(lastLive(h).starts).toBe(1);
        expect(h.supabaseClients).toBe(0);
    });

    it('a second notifyDbConnected starts the same stream again, never a second one', async () => {
        await boot();
        await act(async () => { await core.notifyDbConnected(ORG); await core.notifyDbConnected(); });
        expect(streams()).toHaveLength(1);
        expect(lastLive(h).starts).toBe(3);
    });

    it('a tab that stood behind the closed page: its stream is started with the recovery owed, opened first or opened again', async () => {
        render(<DataCoreProvider><CoreProbe /></DataCoreProvider>);
        await act(async () => { await core.notifyDbConnected(ORG, { recover: true }); });
        expect(lastLive(h).startedWith).toEqual([{ recover: true }]);
        await act(async () => { await core.notifyDbConnected(ORG); await core.notifyDbConnected(ORG, { recover: true }); });
        expect(streams()).toHaveLength(1);
        expect(lastLive(h).startedWith).toEqual([{ recover: true }, undefined, { recover: true }]);
    });

    it('no organization, no stream (fail closed)', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        render(<DataCoreProvider><CoreProbe /></DataCoreProvider>);
        await act(async () => { await core.notifyDbConnected(undefined); });
        expect(streams()).toHaveLength(0);
        warn.mockRestore();
    });

    it('the provider leaving stops the stream', async () => {
        await boot();
        cleanup();
        expect(lastLive(h).stopped).toBe(true);
    });

    it('a stream failure is reported to the beacon as the org stream, and nothing is rebuilt', async () => {
        await boot();
        await act(async () => {
            lastLive(h).opts.onHealth?.('STREAM_ERROR');
            lastLive(h).opts.onHealth?.('DEGRADED');
        });
        expect(h.reports).toEqual([{ channel: 'org', status: 'STREAM_ERROR' }, { channel: 'org', status: 'DEGRADED' }]);
        expect(streams()).toHaveLength(1);
    });
});

describe('the browser decides nothing about staff: the server does', () => {
    const everyEvent = [...BASE_CHANNEL_EVENTS, ...STAFF_CHANNEL_EVENTS];
    it.each([
        ['a staff permission holder', [...STAFF_JOIN_PERMS]],
        ['a non-staff member', ['request:create', 'academy:view']],
        ['the derived Admin tier alone', ['admin:access']],
        ['nobody yet', []],
    ])('%s: one stream carrying every handler, staff ones included', async (_who, perms) => {
        await boot(perms);
        expect(streams()).toHaveLength(1);
        expect([...lastLive(h).handlers.keys()].sort()).toEqual([...everyEvent].sort());
    });

    it('a permission change never rebuilds or stops the stream (the server re-judges it)', async () => {
        await boot(['operations:view']);
        await act(async () => {
            core.registerViewPermissions([], false, 1);
            core.registerViewPermissions([...STAFF_JOIN_PERMS], true, 1);
            await new Promise((r) => setTimeout(r, 20));
        });
        expect(streams()).toHaveLength(1);
        expect(lastLive(h).stopped).toBe(false);
        expect(lastLive(h).starts).toBe(1);
    });
});

describe('the recovery and the degraded round', () => {
    it('a recovery re-reads the hot and the staff subsets and tells the EAM reader once', async () => {
        await boot(['operations:view', 'hr:view', 'fleet:view']);
        let heard = 0;
        const ear = () => { heard += 1; };
        window.addEventListener(REALTIME_RECONNECTED_EVENT, ear);
        fetched.length = 0;
        await act(async () => { lastLive(h).opts.onRecover(); });
        window.removeEventListener(REALTIME_RECONNECTED_EVENT, ear);
        expect(heard).toBe(1);
        expect(fetched).toEqual(expect.arrayContaining(['main', 'requests', 'operations', 'announcements', 'hr', 'fleet']));
        expect(fetched).not.toContain('intel'); // behind its own permission
    });

    // What a drop lost beyond the hot and staff bundles, each behind its own handler's gate.
    it('a recovery reads external tools, places, issuances and comms nets for a viewer who may read them', async () => {
        await boot(['org:places:view', 'comms:manage', 'qm:manage', 'qm:view']);
        fetched.length = 0;
        await act(async () => { lastLive(h).opts.onRecover(); });
        expect(fetched).toEqual(expect.arrayContaining(['external_tools', 'places', 'comms_nets', 'qm_issuances']));
    });

    it('and never asks the gated three of one who may not read them, nor issuances with Quartermaster off', async () => {
        await boot(['request:create']);
        fetched.length = 0;
        await act(async () => { lastLive(h).opts.onRecover(); });
        expect(fetched).toContain('external_tools');
        for (const s of ['places', 'comms_nets', 'qm_issuances']) expect(fetched).not.toContain(s);
        cleanup();
        await boot(['qm:manage', 'qm:view']);
        await act(async () => { core.registerFeatureFlags({ ...flags, quartermasterEnabled: false }); });
        fetched.length = 0;
        await act(async () => { lastLive(h).opts.onRecover(); });
        expect(fetched).not.toContain('qm_issuances');
    });

    // An alliance_update or diplomacy_update lost during the drop reaches the Alliances screens on a reopen, as one relay
    // naming no kind; never for a viewer without alliance:view, and never on a degraded round.
    it('a recovery tells the Alliances screens once, with no kind, for an alliance:view holder; a degraded round does not', async () => {
        const heard: unknown[] = [];
        const ear = (e: Event) => { heard.push((e as CustomEvent).detail); };
        window.addEventListener('app:realtime:alliances-update', ear);
        try {
            await boot(['alliance:view']);
            await act(async () => { lastLive(h).opts.onDegradedRead(); });
            expect(heard).toEqual([]);
            await act(async () => { lastLive(h).opts.onRecover(); });
            expect(heard).toEqual([{}]);
            cleanup();
            heard.length = 0;
            await boot(['hr:view', 'fleet:view']);
            await act(async () => { lastLive(h).opts.onRecover(); });
            expect(heard).toEqual([]);
        } finally {
            window.removeEventListener('app:realtime:alliances-update', ear);
        }
    });

    it('a degraded round reads the hot set alone, operations only for a reader of them', async () => {
        await boot(['hr:view']);
        fetched.length = 0;
        await act(async () => { lastLive(h).opts.onDegradedRead(); });
        expect([...fetched].sort()).toEqual(['announcements', 'main', 'requests']);
    });
});

describe('the session and the close', () => {
    const SessionProbe: React.FC = () => {
        const s = useSession();
        return <span data-testid="who">{s.isInitialized ? String(s.currentUser?.id ?? 'none') : 'booting'}</span>;
    };
    async function signIn(roleId = MEMBER_ROLE) {
        h.api.getInitialState.mockReset().mockResolvedValue({
            currentUser: { id: 7, name: 'mira.vaunt', avatarUrl: '', timezone: 'UTC', roleId, permissions: ['operations:view'], role: 'Member' },
            needsSetup: false,
        });
        h.api.rpc.mockReset().mockResolvedValue({});
        render(<DataCoreProvider><CoreProbe /><SessionProvider><SessionProbe /></SessionProvider></DataCoreProvider>);
        await waitFor(() => expect(screen.getByTestId('who').textContent).toBe('7'));
        await act(async () => {
            core.registerFetchDataSubset(async () => undefined);
            core.registerFeatureFlags(flags);
            await core.notifyDbConnected(ORG);
        });
    }

    it('the stream stopping for the session hands over to refreshUser; a live session opens it again a minute later', async () => {
        h.orgMeta = { clientRoleId: CLIENT_ROLE };
        await signIn();
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const before = h.api.getInitialState.mock.calls.length;
        const starts = lastLive(h).starts;
        await act(async () => { lastLive(h).opts.onSessionEnd('revoked'); });
        await waitFor(() => expect(h.api.getInitialState.mock.calls.length).toBe(before + 1));
        await act(async () => { await vi.advanceTimersByTimeAsync(LIVE_SESSION_RECHECK_MS - 1_000); });
        expect(lastLive(h).starts).toBe(starts);
        await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
        expect(lastLive(h).starts).toBe(starts + 1);
        expect(h.api.endSession).not.toHaveBeenCalled();
    });

    // A dead session is signed out, never knocked for again: the stream reopening on it would be one audited refusal and one
    // boot read a minute for ever (a reloaded tab holds no bearer, so a read's 401 alone would not sign it out).
    async function stopAndWait(why: Parameters<FakeLiveStream['opts']['onSessionEnd']>[0], answer: () => Promise<unknown>) {
        h.orgMeta = { clientRoleId: CLIENT_ROLE };
        await signIn();
        vi.useFakeTimers({ shouldAdvanceTime: true });
        h.api.getInitialState.mockReset().mockImplementation(answer);
        const starts = lastLive(h).starts;
        await act(async () => { lastLive(h).opts.onSessionEnd(why); });
        await waitFor(() => expect(h.api.getInitialState).toHaveBeenCalledTimes(1));
        await act(async () => { await vi.advanceTimersByTimeAsync(3 * LIVE_SESSION_RECHECK_MS); });
        return lastLive(h).starts - starts;
    }
    const noMember = () => Promise.resolve({ needsSetup: false });

    it.each(['revoked', 'signed_out', 'expired', 'unauthorised', 'access', 'forbidden'] as const)(
        '%s, and the boot answers no member (a revoked session boots public, 200): signed out, and the stream never reopens',
        async (why) => {
            const reopened = await stopAndWait(why, noMember);
            expect(h.api.endSession).toHaveBeenCalledTimes(1);
            expect(reopened).toBe(0);
        });

    it("the session check's own 401 is a dead session: signed out, no reopen", async () => {
        const reopened = await stopAndWait('unauthorised', () => Promise.reject(Object.assign(new Error('Failed to fetch initial state'), { status: 401 })));
        expect(h.api.endSession).toHaveBeenCalledTimes(1);
        expect(reopened).toBe(0);
    });

    it('a check that cannot tell: signed out when the server said the session is over, else the stream reopens a minute later', async () => {
        const statusFetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
        try {
            const reopened = await stopAndWait('revoked', () => Promise.reject(new TypeError('Failed to fetch')));
            expect(h.api.endSession).toHaveBeenCalledTimes(1);
            expect(reopened).toBe(0);
            cleanup(); vi.useRealTimers(); h.api.endSession.mockClear();

            const again = await stopAndWait('access', () => Promise.reject(new TypeError('Failed to fetch')));
            expect(h.api.endSession).not.toHaveBeenCalled();
            expect(again).toBe(1);
        } finally {
            statusFetch.mockRestore();
        }
    });

    it("a ban notice is the wall's to show: neither signed out nor reopened", async () => {
        const reopened = await stopAndWait('access', () => Promise.resolve({
            needsSetup: false,
            banNotice: { reason: 'Conduct', expiresAt: null, appealStatus: null, canAppeal: false },
        }));
        expect(h.api.endSession).not.toHaveBeenCalled();
        expect(reopened).toBe(0);
    });

    it('a member on the system Client role signed in through the real session gets the same one stream', async () => {
        h.orgMeta = { clientRoleId: CLIENT_ROLE };
        await signIn(CLIENT_ROLE);
        expect(streams()).toHaveLength(1);
        expect(lastLive(h).handlers.has('operation_update')).toBe(true);
    });

    it('the close goes to the platform signal with its answer', async () => {
        await boot();
        const answer = { success: false, code: 'PLATFORM_CLOSED', message: 'MyRSI is closed for maintenance.', window: null };
        await act(async () => { lastLive(h).opts.onPlatformClosed(answer); });
        expect(h.api.signalClosedAnswer).toHaveBeenCalledWith(answer);
    });
});
