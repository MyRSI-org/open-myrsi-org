import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';

// The idle tab and its return, after the keyless browser. The five-minute hidden close and the reopen on return are the live
// client's (lib/liveClient.ts, tests/liveClient.test.ts "the hidden tab"); the old race this file pinned (supabase-js's
// async leave against a refocus rebuild) left with the Supabase channels. DataCore keeps the tab-visibility resync: a tab
// back after more than 30 s re-reads the hot subsets, and it never stops, rebuilds or doubles the stream on a hide.
//
// 16.0.6 perf: a return whose stream HELD the whole time it was away (the live client's heldSince from the moment it hid;
// tests/liveClient.test.ts holds that answer) reads nothing: every signal reached it. A stream that did not hold, a read that
// failed while away, a retry still waiting and a trailing cooldown call still owed each read as before (late, never frozen).
// Measured here: a held return is 0 subset reads, where it was 4 (main, requests, operations, announcements), each 56 to 95
// statements on the server (realtime-herd). Mutation-proved: returnHeld answering true always (the dropped, failed and owed
// cases go red); the hide time not handed to heldSince (the since case).
//
// Who decides: tests/helpers/fakeLiveClient.ts answers heldSince from `held` (false by default).

const h = vi.hoisted(() => ({ channels: [] as unknown[] }));
vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), h));
vi.mock('../services/apiService', () => ({
    default: { rpc: async () => ({ data: null }), getStateSubset: async () => ({}), getInitialState: async () => ({}) },
}));

const { DataCoreProvider, useDataCore } = await import('../contexts/DataCoreContext');
const { lastLive, setLiveState } = await import('./helpers/fakeLiveClient');

const ORG = '0f3c2a9e-5b1d-4c7a-9e2f-6a8b0c1d2e3f';
let core: ReturnType<typeof useDataCore>;
const CoreProbe: React.FC = () => {
    const value = useDataCore();
    useEffect(() => { core = value; }, [value]);
    return null;
};

let visibility: DocumentVisibilityState = 'visible';
const turnTab = async (to: DocumentVisibilityState) => {
    visibility = to;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
};
const fetched: string[] = [];

async function boot(perms: string[] = ['operations:view']) {
    render(<DataCoreProvider><CoreProbe /></DataCoreProvider>);
    await act(async () => {
        core.registerFetchDataSubset(async (subset: string) => { fetched.push(subset); });
        core.registerViewPermissions(perms, false, 1);
        await core.notifyDbConnected(ORG);
    });
}

beforeEach(() => {
    h.channels = [];
    fetched.length = 0;
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the idle tab is the live client\'s; DataCore keeps the visibility resync', () => {
    it('ten minutes hidden: DataCore neither stops nor rebuilds the stream', async () => {
        await boot();
        await turnTab('hidden');
        await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000); });
        await turnTab('visible');
        expect(h.channels).toHaveLength(1);
        expect(lastLive(h).stopped).toBe(false);
        expect(lastLive(h).starts).toBe(1);
    });

    it('back after more than 30 s: the hot subsets read again; back sooner: nothing', async () => {
        await boot();
        fetched.length = 0;
        await turnTab('hidden');
        await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
        await turnTab('visible');
        expect(fetched).toEqual([]);
        await turnTab('hidden');
        await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
        await turnTab('visible');
        expect([...fetched].sort()).toEqual(['announcements', 'main', 'operations', 'requests']);
    });

    it('a viewer without operations:view (a Client) is never asked for the operations list on return, as on a reconnect', async () => {
        await boot([]);
        fetched.length = 0;
        await turnTab('hidden');
        await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
        await turnTab('visible');
        expect([...fetched].sort()).toEqual(['announcements', 'main', 'requests']);
    });
});

describe('a return whose stream held reads nothing; any doubt reads as before', () => {
    async function away(ms: number, during?: () => Promise<void> | void) {
        await turnTab('hidden');
        await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
        if (during) await act(async () => { await during(); });
        await turnTab('visible');
    }

    it('held: back after more than 30 s reads nothing, and heldSince was asked from the moment the tab hid', async () => {
        await boot();
        lastLive(h).held = true;
        fetched.length = 0;
        const hidAt = Date.now();
        await away(120_000);
        expect(fetched).toEqual([]);
        expect(lastLive(h).heldAsked).toHaveLength(1);
        expect(Math.abs(lastLive(h).heldAsked[0] - hidAt)).toBeLessThan(1_000);
    });

    it('dropped while away (the stream is not open on return): the hot subsets read again', async () => {
        await boot();
        const live = lastLive(h);
        live.held = true;
        fetched.length = 0;
        await away(31_000, () => setLiveState(live, 'connecting'));
        expect([...fetched].sort()).toEqual(['announcements', 'main', 'operations', 'requests']);
    });

    it('the live client says it did not hold (a gap, a stall, a recovery owed): read again', async () => {
        await boot();
        lastLive(h).held = false;
        fetched.length = 0;
        await away(31_000);
        expect([...fetched].sort()).toEqual(['announcements', 'main', 'operations', 'requests']);
    });

    it('held, but a read failed while away: read again', async () => {
        await boot();
        lastLive(h).held = true;
        fetched.length = 0;
        await away(31_000, () => { core.retryRead('main', { status: 400 }, { owed: () => 'yes', own: true, fresh: true }); });
        expect([...fetched].sort()).toEqual(['announcements', 'main', 'operations', 'requests']);
    });

    it('held, but a signal\'s read failed in the hidden tab and its retry waits for the tab: read again', async () => {
        await boot();
        lastLive(h).held = true;
        await away(5_000);
        fetched.length = 0;
        await turnTab('hidden');
        // A signal's read that failed in the hidden tab: its retry waits until the tab is shown.
        await act(async () => { core.retryRead('requests', { status: 503 }, { owed: () => 'yes', own: true, fresh: true }); });
        await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
        await turnTab('visible');
        expect(fetched).toEqual(expect.arrayContaining(['announcements', 'main', 'operations']));
    });

    it('held, but a hot read failed BEFORE the hide and none has landed since (its retries spent): read again until one lands', async () => {
        await boot();
        lastLive(h).held = true;
        // Failed while visible, a refusal-free failure whose retry is not waiting: the tab knows its requests are behind.
        await act(async () => { core.retryRead('requests', { status: 400 }, { owed: () => 'yes', own: true, fresh: true }); });
        await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
        fetched.length = 0;
        await away(31_000);
        expect([...fetched].sort()).toEqual(['announcements', 'main', 'operations', 'requests']);
        // A read of it landed: the next held return reads nothing.
        await act(async () => { core.readLanded('requests'); });
        fetched.length = 0;
        await away(31_000);
        expect(fetched).toEqual([]);
    });

    it('held, but a trailing cooldown call is owed: read again', async () => {
        await boot();
        lastLive(h).held = true;
        fetched.length = 0;
        await away(31_000, () => { core.realtimeRefetch('announcements'); core.realtimeRefetch('announcements'); });
        expect(fetched).toEqual(expect.arrayContaining(['main', 'operations', 'requests']));
    });

    it('held, back sooner than 30 s: nothing, as before', async () => {
        await boot();
        lastLive(h).held = true;
        fetched.length = 0;
        await away(10_000);
        expect(fetched).toEqual([]);
        expect(lastLive(h).heldAsked).toEqual([]);
    });
});
