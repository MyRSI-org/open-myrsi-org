import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { encodeControl, HEARTBEAT_LINE, LIVE_PATH } from '../lib/liveWire';
import { LIVE_HIDDEN_CLOSE_MS, LIVE_READY_DEADLINE_MS, LIVE_SESSION_RECHECK_MS } from '../lib/liveClient';

// A tab back after the live client's 5-minute hidden close reads its hot lists ONCE. The real live client and the real
// DataCore, a fake /api/live: the return hands its read to the reopen (takeReturnRead), whose recovery reads after
// `ready`; a reopen that fails or goes degraded first reads once in its place (onReturnRead). Measured (fetcher calls of
// the four hot lists per return, each a GET /api/query): a plain member, the reopen comes up: 4, was 8 (the return's own
// read, then the recovery's, re-issued past the cooldown) a Client (no operations:view): 3, was 6 the reopen fails, then
// comes up: 8, was 8 (the failure path reads as before) the reopen goes degraded: 4 by the deadline, was 4 at once (the
// fallback stands in for the return's read) the reopen is refused (401) or ends: 4 at once, was 4, then the restarted
// stream's recovery (8, was 8) Mutation-proved: takeReturnRead answering false always (8 and 6 again); the fallback
// removed (the failed, degraded, refused and ended cases read nothing until the stream comes up).

const h = vi.hoisted(() => ({ fetched: [] as string[] }));
vi.mock('../services/apiService', () => ({
    default: { rpc: async () => ({ data: null }), getStateSubset: async () => ({}), getInitialState: async () => ({}) },
}));
const { DataCoreProvider, useDataCore } = await import('../contexts/DataCoreContext');

const HOT = ['announcements', 'main', 'operations', 'requests'];
const ORG = '0f3c2a9e-5b1d-4c7a-9e2f-6a8b0c1d2e3f';

// The fake door: each open is a stream the test writes SSE into, or a network failure.
const enc = new TextEncoder();
interface Open { send(text: string): void }
let opens: Open[] = [];
let failNext = 0;
let silentNext = 0;
let refuseNext = 0;
const liveFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    if (String(_url) !== LIVE_PATH) throw new Error(`unexpected fetch ${String(_url)}`);
    if (failNext > 0) { failNext -= 1; throw new TypeError('network'); }
    if (refuseNext > 0) {
        refuseNext -= 1;
        const refused = { status: 401, ok: false, body: null, headers: { get: () => 'application/json' }, clone() { return refused; }, json: async () => ({ message: 'Sign in again.' }) };
        return refused as unknown as Response;
    }
    const queue: Array<Uint8Array | null> = [];
    let waiting: ((r: { done: boolean; value?: Uint8Array }) => void) | null = null;
    const push = (c: Uint8Array | null) => {
        if (waiting) { const w = waiting; waiting = null; w(c === null ? { done: true } : { done: false, value: c }); }
        else queue.push(c);
    };
    init?.signal?.addEventListener('abort', () => push(null));
    const silent = silentNext > 0;
    if (silent) silentNext -= 1;
    opens.push({ send: (t) => { if (!silent) push(enc.encode(t)); } });
    const reader = {
        read: () => new Promise<{ done: boolean; value?: Uint8Array }>((resolve) => {
            if (queue.length) { const c = queue.shift()!; resolve(c === null ? { done: true } : { done: false, value: c }); }
            else waiting = resolve;
        }),
        cancel: async () => { push(null); },
    };
    return {
        status: 200, ok: true, body: { getReader: () => reader },
        headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
        clone() { return this; }, json: async () => ({}),
    } as unknown as Response;
});

let core: ReturnType<typeof useDataCore>;
const CoreProbe: React.FC = () => {
    const value = useDataCore();
    useEffect(() => { core = value; }, [value]);
    return null;
};
let visibility: DocumentVisibilityState = 'visible';
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const turnTab = async (to: DocumentVisibilityState) => {
    visibility = to;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
};
const ready = async () => { opens.at(-1)!.send(encodeControl('ready', { heartbeatMs: 25_000 })); await tick(); };
const hotReads = () => h.fetched.filter((s) => HOT.includes(s));

async function boot(perms: string[]) {
    render(<DataCoreProvider><CoreProbe /></DataCoreProvider>);
    await act(async () => {
        core.registerFetchDataSubset(async (subset: string) => { h.fetched.push(subset); });
        core.registerViewPermissions(perms, false, 1);
        await core.notifyDbConnected(ORG);
    });
    await ready();
}

/** Hidden past the close (heartbeats until it, so nothing but the close ends the stream), then back. */
async function awayPastTheClose() {
    await turnTab('hidden');
    for (let t = 0; t < LIVE_HIDDEN_CLOSE_MS; t += 20_000) { await tick(20_000); opens.at(-1)!.send(HEARTBEAT_LINE); }
    await tick(60_000);
    h.fetched.length = 0;
    await turnTab('visible');
}

beforeEach(() => {
    h.fetched.length = 0;
    opens = []; failNext = 0; silentNext = 0; refuseNext = 0;
    liveFetch.mockClear();
    vi.stubGlobal('fetch', liveFetch);
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    vi.useFakeTimers();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('a return after the hidden close reads its hot lists once', () => {
    it('a plain member: 4 hot reads, was 8; none before the reopen is up', async () => {
        await boot(['operations:view']);
        await awayPastTheClose();
        expect(opens).toHaveLength(2);
        await tick(5_000);
        expect(hotReads()).toEqual([]); // nothing read before `ready`: a read then could miss a write
        await ready();
        await tick(60_000);
        expect([...hotReads()].sort()).toEqual(HOT);
    });

    it('a Client (no operations:view): 3 hot reads, was 6', async () => {
        await boot([]);
        await awayPastTheClose();
        await ready();
        await tick(60_000);
        expect([...hotReads()].sort()).toEqual(['announcements', 'main', 'requests']);
    });

    it('the reopen fails: the return read runs once at the failure, and the recovery when it comes up (8, was 8)', async () => {
        await boot(['operations:view']);
        failNext = 1;
        await awayPastTheClose();
        await tick();
        expect([...hotReads()].sort()).toEqual(HOT);
        await tick(3_000); // the backoff's reopen
        expect(opens).toHaveLength(2);
        await ready();
        await tick(60_000);
        expect(hotReads()).toHaveLength(8);
    });

    it('the reopen never says `ready` (degraded): the return read runs once at the deadline, never twice', async () => {
        await boot(['operations:view']);
        silentNext = 1;
        await awayPastTheClose();
        await tick(LIVE_READY_DEADLINE_MS - 1);
        expect(hotReads()).toEqual([]);
        await tick(1);
        expect([...hotReads()].sort()).toEqual(HOT);
        await tick(20_000); // short of the first degraded round (24 s at the least)
        expect(hotReads()).toHaveLength(4);
    });

    // A refusal at the reopen's door, or an `end` before its `ready`, hands over to the session layer: the return's read runs
    // first, as it did on return before (a check that confirms the session lands nothing here), then the restarted stream's
    // recovery reads when it comes up.
    it.each([['refused at the door (401)', 'refused'], ['ended before `ready`', 'ended']])('the reopen is %s: the return read runs at once (4, was 4), the restart recovers (8, was 8)', async (_how, how) => {
        await boot(['operations:view']);
        core.registerSessionCheck(async () => 'live');
        if (how === 'refused') refuseNext = 1;
        await awayPastTheClose();
        if (how === 'ended') { opens.at(-1)!.send(encodeControl('end', { reason: 'revoked' })); }
        await tick();
        expect([...hotReads()].sort()).toEqual(HOT);
        await tick(LIVE_SESSION_RECHECK_MS);
        await ready();
        await tick(60_000);
        expect(hotReads()).toHaveLength(8);
    });

    it('a second return while the first reopen is up reads for itself, as before (the take is one return\'s)', async () => {
        await boot(['operations:view']);
        await awayPastTheClose();
        await ready();
        await tick(60_000);
        h.fetched.length = 0;
        // Away 40 s, no heartbeat: the stream did not hold, it was not closed while hidden, so the return reads itself.
        await turnTab('hidden');
        await tick(40_000);
        await turnTab('visible');
        expect([...hotReads()].sort()).toEqual(HOT);
    });
});
