// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    createLiveClient, liveState, liveNetworkLine, backoffDelayMs, degradedIntervalMs,
    LIVE_STALL_MS, LIVE_READY_DEADLINE_MS, LIVE_HIDDEN_CLOSE_MS, LIVE_DEGRADED_RETRY_MS,
    LIVE_BACKOFF_MAX_MS, LIVE_FAILED_OPENS_TO_DEGRADE, LIVE_ONLINE_SPACING_MS, LIVE_HELD_GAP_MS,
    type LiveClient, type LiveClientOptions,
} from '../lib/liveClient';
import { encodeControl, encodeSignal, HEARTBEAT_LINE, LIVE_PATH } from '../lib/liveWire';

// =============================================================================
// The browser's reader of GET /api/live. A fake fetch hands back a stream the test writes SSE text into; fake timers drive
// the backoff, the deadlines and the rounds. Each rule below fails if it is undone: the header, the parser, backoff and
// jitter, Retry-After, a 401 stops, the close to the platform signal, a stall reconnects, `reconnect`'s spread, `replaced`
// to degraded and back on focus, the degraded rounds widening, one recovery per reopen, the resync spread, and the hidden
// tab's close and return. The relay's leftovers: the recovery after a stop for the session and after a start behind the
// closed page, a 200 that is no event stream or that ends before `ready` as a failed open, the backoff's true ceiling,
// `online`, the jittered retry. Mutation-proved: the Content-Type check removed and the ended-before-ready branch removed
// (each reopens for ever). 16.0.6 perf, heldSince (the tab's return reads nothing only when it says the stream held): open
// on the same `ready` since the hide, no drop, recovery or degraded round owed, no byte gap (the last byte to now included)
// over LIVE_HELD_GAP_MS (the heartbeat and 10 s). Mutation-proved: the gap check removed (the frozen and gap cases), the
// opened-before check removed (the reopen case), the recovery-owed check removed (the resync case).
// =============================================================================

interface FakeStream { send(text: string): void; end(): void }
interface Call { url: string; init: RequestInit; stream: FakeStream | null }

const enc = new TextEncoder();
function makeStream(signal: AbortSignal | null | undefined): { stream: FakeStream; body: { getReader(): unknown } } {
    const queue: Array<Uint8Array | null> = [];
    let waiting: ((r: { done: boolean; value?: Uint8Array }) => void) | null = null;
    const push = (c: Uint8Array | null) => {
        if (waiting) { const w = waiting; waiting = null; w(c === null ? { done: true } : { done: false, value: c }); }
        else queue.push(c);
    };
    signal?.addEventListener('abort', () => push(null));
    const reader = {
        read: () => new Promise<{ done: boolean; value?: Uint8Array }>((resolve) => {
            if (queue.length) { const c = queue.shift()!; resolve(c === null ? { done: true } : { done: false, value: c }); }
            else waiting = resolve;
        }),
        cancel: async () => { push(null); },
    };
    return { stream: { send: (t) => push(enc.encode(t)), end: () => push(null) }, body: { getReader: () => reader } };
}

type Answer = { kind: 'ok'; type?: string } | { kind: 'refuse'; status: number; body?: unknown; retryAfter?: string } | { kind: 'throw' };
let answers: Answer[] = [];
let calls: Call[] = [];
const fakeFetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const a = answers.shift() ?? { kind: 'ok' };
    const call: Call = { url: String(url), init: init ?? {}, stream: null };
    calls.push(call);
    if (a.kind === 'throw') throw new TypeError('network');
    if (a.kind === 'refuse') {
        const res = {
            status: a.status, ok: false, body: null,
            headers: { get: (h: string) => (h.toLowerCase() === 'retry-after' ? a.retryAfter ?? null : null) },
            json: async () => a.body ?? null,
        };
        return { ...res, clone: () => res } as unknown as Response;
    }
    const { stream, body } = makeStream(init?.signal);
    call.stream = stream;
    const type = a.type ?? 'text/event-stream; charset=utf-8';
    return { status: 200, ok: true, body, headers: { get: (h: string) => (h.toLowerCase() === 'content-type' ? type : null) }, clone() { return this; }, json: async () => ({}) } as unknown as Response;
});

let rnd = 0.5;
const seen = {
    recover: 0, degradedReads: 0, session: [] as string[], closed: [] as unknown[], health: [] as string[],
};
let client: LiveClient | null = null;
function make(extra: Partial<LiveClientOptions> = {}): LiveClient {
    client = createLiveClient({
        fetch: fakeFetch as unknown as typeof fetch,
        random: () => rnd,
        headers: () => ({ Authorization: 'Bearer t-1' }),
        onRecover: () => { seen.recover += 1; },
        onDegradedRead: () => { seen.degradedReads += 1; },
        onSessionEnd: (why) => { seen.session.push(why); },
        onPlatformClosed: (a) => { seen.closed.push(a); },
        onHealth: (s) => { seen.health.push(s); },
        ...extra,
    });
    return client;
}
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const last = () => calls.at(-1)!;
async function openReady(c: LiveClient) {
    c.start();
    await tick();
    last().stream!.send(encodeControl('ready', { heartbeatMs: 25_000 }));
    await tick();
    expect(c.state()).toBe('open');
}

let vis: DocumentVisibilityState = 'visible';
beforeEach(() => {
    vi.useFakeTimers();
    answers = []; calls = []; rnd = 0.5; vis = 'visible';
    seen.recover = 0; seen.degradedReads = 0; seen.session = []; seen.closed = []; seen.health = [];
    fakeFetch.mockClear();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => vis });
});
afterEach(() => {
    client?.stop();
    client = null;
    vi.useRealTimers();
});
const setVisible = (v: DocumentVisibilityState) => { vis = v; document.dispatchEvent(new Event('visibilitychange')); };

describe('the open and the wire', () => {
    it('sends X-MyRSI-Live: 1 and the bearer to /api/live, and a signal reaches its handler as { payload }', async () => {
        const c = make();
        const got: unknown[] = [];
        c.on('request_update', (m) => got.push(m));
        await openReady(c);
        expect(last().url).toBe(LIVE_PATH);
        const headers = last().init.headers as Record<string, string>;
        expect(headers['x-myrsi-live']).toBe('1');
        expect(headers.Authorization).toBe('Bearer t-1');
        expect(last().init.credentials).toBe('same-origin');
        // A heartbeat, then a signal split across two chunks, then a CRLF-framed one: each parsed once.
        const line = encodeSignal('request_update', { requestId: 7 });
        last().stream!.send(HEARTBEAT_LINE + line.slice(0, 10));
        last().stream!.send(line.slice(10));
        last().stream!.send(encodeSignal('request_update', { requestId: 8 }).replace(/\n/g, '\r\n'));
        await tick();
        expect(got).toEqual([{ payload: { requestId: 7 } }, { payload: { requestId: 8 } }]);
        expect(liveState()).toBe('open');
    });

    it('a handler that throws does not stop the next one', async () => {
        const c = make();
        const got: number[] = [];
        c.on('x', () => { throw new Error('boom'); });
        c.on('x', () => got.push(1));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await openReady(c);
        last().stream!.send(encodeSignal('x', {}));
        await tick();
        expect(got).toEqual([1]);
        warn.mockRestore();
    });
});

describe('backoff, Retry-After and the session', () => {
    it('a failed open retries after a full-jitter delay whose ceiling doubles from 1 s', async () => {
        expect(backoffDelayMs(1, () => 1)).toBe(1_000);
        expect(backoffDelayMs(2, () => 1)).toBe(2_000);
        expect(backoffDelayMs(9, () => 1)).toBe(LIVE_BACKOFF_MAX_MS);
        expect(backoffDelayMs(1, () => 0.25)).toBe(250);
        answers = [{ kind: 'refuse', status: 500 }, { kind: 'refuse', status: 500 }];
        const c = make();
        c.start();
        await tick();
        expect(calls).toHaveLength(1);
        expect(seen.health).toEqual(['STREAM_ERROR']);
        await tick(499);
        expect(calls).toHaveLength(1);
        await tick(1);
        expect(calls).toHaveLength(2); // 0.5 x 1 s
        await tick(999);
        expect(calls).toHaveLength(2);
        await tick(1);
        expect(calls).toHaveLength(3); // 0.5 x 2 s
        expect(c.state()).toBe('connecting');
    });

    it('the ceiling is the one the tab reaches: the last wait before degraded mode is under it, and none is longer', async () => {
        rnd = 1;
        answers = Array.from({ length: LIVE_FAILED_OPENS_TO_DEGRADE }, () => ({ kind: 'throw' as const }));
        const c = make();
        c.start();
        await tick();
        let at = Date.now();
        const waits: number[] = [];
        for (let i = 1; i < LIVE_FAILED_OPENS_TO_DEGRADE; i++) {
            while (calls.length === i) await tick(1);
            waits.push(Date.now() - at);
            at = Date.now();
        }
        expect(waits).toEqual([1_000, 2_000]);
        expect(Math.max(...waits)).toBe(LIVE_BACKOFF_MAX_MS);
        expect(c.state()).toBe('degraded');
    });

    it('Retry-After is honoured over a shorter jittered delay', async () => {
        rnd = 0;
        answers = [{ kind: 'refuse', status: 503, body: { code: 'LIVE_CAPPED' }, retryAfter: '5' }];
        const c = make();
        c.start();
        await tick(4_999);
        expect(calls).toHaveLength(1);
        await tick(1);
        expect(calls).toHaveLength(2);
    });

    it('a 401 stops: the session layer is told, and nothing opens again', async () => {
        answers = [{ kind: 'refuse', status: 401 }];
        const c = make();
        c.start();
        await tick(120_000);
        expect(seen.session).toEqual(['unauthorised']);
        expect(calls).toHaveLength(1);
        expect(c.state()).toBe('closed');
    });

    it('an end for the session stops; only start() opens again', async () => {
        const c = make();
        await openReady(c);
        last().stream!.send(encodeControl('end', { reason: 'revoked' }));
        await tick(300_000);
        expect(seen.session).toEqual(['revoked']);
        expect(calls).toHaveLength(1);
        c.start();
        await tick();
        expect(calls).toHaveLength(2);
        // What the stream carried between the stop and the restart is read back.
        expect(seen.recover).toBe(0);
        last().stream!.send(encodeControl('ready', {}));
        await tick(1_500);
        expect(c.state()).toBe('open');
        expect(seen.recover).toBe(1);
        // Once: a later plain drop is its own recovery, nothing is owed.
        await tick(30_000);
        expect(seen.recover).toBe(1);
    });

    it('a 403 at the door, then a restart after a live session check: the first ready resyncs', async () => {
        answers = [{ kind: 'refuse', status: 403 }];
        const c = make();
        c.start();
        await tick(60_000);
        expect(seen.session).toEqual(['forbidden']);
        c.start();
        await tick();
        last().stream!.send(encodeControl('ready', {}));
        await tick(1_500);
        expect(seen.recover).toBe(1);
    });
});

describe('a 200 that is no stream is a failed open', () => {
    it("an HTML 200 (a proxy's page, the app's own index.html): three in a row, then degraded, never a reopen loop", async () => {
        answers = Array.from({ length: 40 }, () => ({ kind: 'ok' as const, type: 'text/html; charset=utf-8' }));
        const c = make();
        c.start();
        await tick(60_000);
        expect(calls).toHaveLength(3);
        expect(c.state()).toBe('degraded');
        expect(seen.health.filter(s => s === 'STREAM_ERROR')).toHaveLength(3);
        expect(seen.health).toContain('DEGRADED');
        expect(calls.every(call => (call.init.signal as AbortSignal).aborted)).toBe(true); // the bodies let go
        // The degraded retry meets the same page: one ask, still degraded.
        await tick(LIVE_DEGRADED_RETRY_MS - 60_000 + 10_000);
        expect(calls).toHaveLength(4);
        expect(c.state()).toBe('degraded');
    });

    it('a 200 that says nothing of its type is none either', async () => {
        answers = [{ kind: 'ok', type: '' }];
        const c = make();
        c.start();
        await tick(499);
        expect(calls).toHaveLength(1);
        expect(seen.health).toEqual(['STREAM_ERROR']);
        await tick(1);
        expect(calls).toHaveLength(2);
    });

    it('an event stream that ends before ready: three in a row, then degraded', async () => {
        const c = make();
        c.start();
        for (let i = 1; i <= 3; i++) {
            await tick();
            expect(calls).toHaveLength(i);
            last().stream!.send(HEARTBEAT_LINE);
            last().stream!.end();
            await tick(i === 1 ? 500 : 1_000); // the backoff after the first, then the second
        }
        expect(c.state()).toBe('degraded');
        expect(calls).toHaveLength(3);
        await tick(60_000);
        expect(calls).toHaveLength(3);
    });

    it('a stream that ends after ready is a drop: opened again within a second, no failed open counted', async () => {
        const c = make();
        for (let i = 0; i < 4; i++) {
            if (i === 0) await openReady(c);
            else { last().stream!.send(encodeControl('ready', {})); await tick(); }
            last().stream!.end();
            await tick(500);
            expect(calls).toHaveLength(i + 2);
        }
        expect(c.state()).toBe('connecting');
        expect(seen.health).toEqual([]);
    });
});

describe('the network coming back', () => {
    const online = () => window.dispatchEvent(new Event('online'));

    it('asks at once from the backoff, once: not over an attempt out, and not again for 10 s however it flaps', async () => {
        rnd = 1;
        answers = [{ kind: 'throw' }, { kind: 'throw' }];
        const c = make();
        c.start();
        await tick(10);
        expect(calls).toHaveLength(1);
        online(); online();
        expect(calls).toHaveLength(2); // 990 ms before the backoff's own
        await tick();
        online(); online();
        await tick(100);
        expect(calls).toHaveLength(2);
        // The backoff it left running asks on its own time, and that one opens.
        await tick(1_900);
        expect(calls).toHaveLength(3);
        last().stream!.send(encodeControl('ready', {}));
        await tick();
        expect(c.state()).toBe('open');
        online();
        await tick(LIVE_ONLINE_SPACING_MS);
        online();
        await tick();
        expect(calls).toHaveLength(3); // an open stream is left alone
    });

    it('asks at once from degraded mode (visible), then again only after the spacing', async () => {
        answers = Array.from({ length: 6 }, () => ({ kind: 'throw' as const }));
        const c = make();
        c.start();
        await tick(2_000);
        expect(c.state()).toBe('degraded');
        expect(calls).toHaveLength(3);
        await tick(LIVE_ONLINE_SPACING_MS);
        online();
        expect(calls).toHaveLength(4);
        await tick();
        online();
        await tick(LIVE_ONLINE_SPACING_MS - 1);
        online();
        expect(calls).toHaveLength(4);
        await tick(1);
        online();
        expect(calls).toHaveLength(5);
        await tick(LIVE_ONLINE_SPACING_MS);
        vis = 'hidden';
        online();
        expect(calls).toHaveLength(5); // a degraded tab out of sight asks nothing
    });

    it("never sooner than the door's Retry-After, never for a tab closed while hidden, never once stopped", async () => {
        answers = [{ kind: 'refuse', status: 503, body: { code: 'LIVE_CAPPED' }, retryAfter: '30' }];
        const c = make();
        c.start();
        await tick(5_000);
        online();
        await tick(24_999);
        expect(calls).toHaveLength(1);
        await tick(1);
        expect(calls).toHaveLength(2);
        last().stream!.send(encodeControl('ready', {}));
        await tick();
        setVisible('hidden');
        for (let t = 0; t < LIVE_HIDDEN_CLOSE_MS; t += 25_000) { last().stream!.send(HEARTBEAT_LINE); await tick(25_000); }
        expect(c.state()).toBe('closed');
        online();
        await tick();
        expect(calls).toHaveLength(2);
        setVisible('visible');
        await tick();
        expect(calls).toHaveLength(3);
        c.stop();
        await tick(LIVE_ONLINE_SPACING_MS);
        online();
        await tick();
        expect(calls).toHaveLength(3);
    });
});

describe('the close', () => {
    const answer = { success: false, code: 'PLATFORM_CLOSED', message: 'MyRSI is closed for maintenance.', window: null };
    it('a 503 PLATFORM_CLOSED goes to the platform signal and does not retry', async () => {
        answers = [{ kind: 'refuse', status: 503, body: answer }];
        const c = make();
        c.start();
        await tick(120_000);
        expect(seen.closed).toEqual([answer]);
        expect(calls).toHaveLength(1);
    });
    it('the closed control goes to the platform signal with its answer', async () => {
        const c = make();
        await openReady(c);
        last().stream!.send(encodeControl('closed', answer));
        await tick(120_000);
        expect(seen.closed).toEqual([answer]);
        expect(calls).toHaveLength(1);
        expect(c.state()).toBe('closed');
    });
    it('a tab that booted into the close: started with `recover`, its first ready resyncs; a plain first open does not', async () => {
        const c = make();
        c.start({ recover: true });
        await tick();
        last().stream!.send(encodeControl('ready', {}));
        await tick(1_500);
        expect(seen.recover).toBe(1);
        c.stop();
        seen.recover = 0;
        const d = make();
        d.start();
        await tick();
        last().stream!.send(encodeControl('ready', {}));
        await tick(5_000);
        expect(seen.recover).toBe(0);
        // Asked of a stream already running, it owes nothing: the shell's own effect may run again.
        d.start({ recover: true });
        last().stream!.send(HEARTBEAT_LINE);
        await tick(5_000);
        expect(seen.recover).toBe(0);
    });

    // The shell starts the stream again when the closed page lifts in place (DashboardApp); the first ready after a
    // close runs the recovery, so what changed during the close is read back.
    it('a close lifted: start() opens the stream again and its first ready resyncs, whether the close came as a control or at the door', async () => {
        const c = make();
        await openReady(c);
        last().stream!.send(encodeControl('closed', answer));
        await tick(120_000);
        expect(c.state()).toBe('closed');
        c.start();
        await tick();
        expect(calls).toHaveLength(2);
        last().stream!.send(encodeControl('ready', {}));
        await tick(1_500);
        expect(c.state()).toBe('open');
        expect(seen.recover).toBe(1);
        c.stop();

        calls = []; seen.recover = 0;
        answers = [{ kind: 'refuse', status: 503, body: answer }];
        const d = make();
        d.start();
        await tick(120_000);
        expect(calls).toHaveLength(1);
        d.start();
        await tick();
        expect(calls).toHaveLength(2);
        last().stream!.send(encodeControl('ready', {}));
        await tick(1_500);
        expect(seen.recover).toBe(1);
    });
});

describe('drops, stalls and the recovery', () => {
    it('no byte for 60 s is a stall: reported, the stream opened again, and the recovery runs once after its spread', async () => {
        const c = make();
        await openReady(c);
        expect(seen.recover).toBe(0); // the first open is no recovery
        await tick(LIVE_STALL_MS - 1);
        expect(calls).toHaveLength(1);
        await tick(1);
        expect(seen.health).toContain('STREAM_STALLED');
        await tick(500); // 0.5 x 1 s
        expect(calls).toHaveLength(2);
        last().stream!.send(encodeControl('ready', {}));
        await tick(1_499);
        expect(seen.recover).toBe(0); // 0.5 x 3 s spread
        await tick(1);
        expect(seen.recover).toBe(1);
        await tick(60_000 - 1_500);
        expect(seen.recover).toBe(1);
    });

    it('a heartbeat keeps the stream alive past a minute', async () => {
        const c = make();
        await openReady(c);
        for (let i = 0; i < 4; i++) { await tick(25_000); last().stream!.send(HEARTBEAT_LINE); }
        await tick(1);
        expect(calls).toHaveLength(1);
    });

    it('reconnect comes back after a random 0 to 10 s, then resyncs once', async () => {
        const c = make();
        await openReady(c);
        last().stream!.send(encodeControl('reconnect'));
        await tick(4_999);
        expect(calls).toHaveLength(1);
        await tick(1);
        expect(calls).toHaveLength(2); // 0.5 x 10 s
        last().stream!.send(encodeControl('ready', {}));
        await tick(1_500);
        expect(seen.recover).toBe(1);
    });

    it('resync runs the recovery after its spread, without reopening', async () => {
        const c = make();
        await openReady(c);
        last().stream!.send(encodeControl('resync'));
        await tick(1_499);
        expect(seen.recover).toBe(0);
        await tick(1);
        expect(seen.recover).toBe(1);
        expect(calls).toHaveLength(1);
    });
});

describe('degraded mode', () => {
    it('three failed opens in a row: degraded, the beacon told once, rounds widening from 30 s to 60 s to 120 s', async () => {
        expect([degradedIntervalMs(0), degradedIntervalMs(119_999), degradedIntervalMs(120_000), degradedIntervalMs(600_000)])
            .toEqual([30_000, 30_000, 60_000, 120_000]);
        answers = [{ kind: 'throw' }, { kind: 'throw' }, { kind: 'throw' }];
        const c = make();
        c.start();
        await tick(500 + 1_000 + 10);
        expect(calls).toHaveLength(3);
        expect(c.state()).toBe('degraded');
        expect(seen.health.filter((s) => s === 'DEGRADED')).toHaveLength(1);
        // rnd 0.5: every round exactly on its interval (the fifth's jitter centred).
        await tick(30_000);
        expect(seen.degradedReads).toBe(1);
        await tick(90_000);
        expect(seen.degradedReads).toBe(4); // 30, 60, 90, 120 s
        await tick(60_000);
        expect(seen.degradedReads).toBe(5); // then 60 s apart
        expect(seen.health.filter((s) => s === 'DEGRADED')).toHaveLength(1);
    });

    it('the rounds jitter by a fifth either way', async () => {
        rnd = 0;
        answers = [{ kind: 'throw' }, { kind: 'throw' }, { kind: 'throw' }];
        let degradedAt = 0;
        const c = make({ onState: (s) => { if (s === 'degraded') degradedAt = Date.now(); } });
        c.start();
        await tick(10);
        expect(c.state()).toBe('degraded');
        await tick(degradedAt + 24_000 - 1 - Date.now());
        expect(seen.degradedReads).toBe(0);
        await tick(1);
        expect(seen.degradedReads).toBe(1); // 0.8 x 30 s
    });

    it('a stream that brings no ready within 10 s is degraded, and the stream is retried every 2 minutes', async () => {
        const c = make();
        c.start();
        await tick(LIVE_READY_DEADLINE_MS - 1);
        expect(c.state()).toBe('connecting');
        await tick(1);
        expect(c.state()).toBe('degraded');
        expect(calls).toHaveLength(1);
        await tick(LIVE_DEGRADED_RETRY_MS);
        expect(calls).toHaveLength(2);
        last().stream!.send(encodeControl('ready', {}));
        await tick(1_500);
        expect(c.state()).toBe('open');
        expect(seen.recover).toBe(1); // leaving degraded resyncs
    });

    it('an open whose headers never come (a proxy holding the whole response, a hung door) is degraded 10 s after asking, aborted, and read', async () => {
        const signals: AbortSignal[] = [];
        const hang = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
            const signal = init!.signal!;
            signals.push(signal);
            signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }));
        const c = make({ fetch: hang as unknown as typeof fetch });
        c.start();
        await tick(LIVE_READY_DEADLINE_MS - 1);
        expect(c.state()).toBe('connecting');
        await tick(1);
        expect(c.state()).toBe('degraded');
        expect(signals[0].aborted).toBe(true);
        expect(seen.health).toEqual(['DEGRADED']);
        await tick(30_000);
        expect(seen.degradedReads).toBe(1);
        // The 2-minute retry asks again; that ask hanging too is bounded the same way, and the tab stays degraded and reading.
        await tick(LIVE_DEGRADED_RETRY_MS - 30_000);
        expect(hang).toHaveBeenCalledTimes(2);
        await tick(LIVE_READY_DEADLINE_MS);
        expect(signals[1].aborted).toBe(true);
        expect(c.state()).toBe('degraded');
        expect(seen.degradedReads).toBeGreaterThan(1);
        expect(seen.session).toEqual([]);
    });

    it('the 2-minute retry is jittered by a fifth either way, so degraded tabs do not come back together', async () => {
        for (const [r, ms] of [[0, 96_000], [1, 144_000]] as const) {
            calls = [];
            rnd = r;
            let degradedAt = 0;
            answers = Array.from({ length: 3 }, () => ({ kind: 'throw' as const }));
            const c = make({ onState: (s) => { if (s === 'degraded' && !degradedAt) degradedAt = Date.now(); } });
            c.start();
            while (c.state() !== 'degraded') await tick(1);
            expect(calls).toHaveLength(3);
            await tick(degradedAt + ms - 1 - Date.now());
            expect(calls).toHaveLength(3);
            await tick(1);
            expect(calls).toHaveLength(4);
            c.stop();
        }
        expect([0.8, 1.2].map(f => f * LIVE_DEGRADED_RETRY_MS)).toEqual([96_000, 144_000]);
    });

    it('a degraded round reads only while the tab is visible', async () => {
        answers = [{ kind: 'throw' }, { kind: 'throw' }, { kind: 'throw' }];
        const c = make();
        c.start();
        await tick(2_000);
        expect(c.state()).toBe('degraded');
        vis = 'hidden'; // no event: the hidden close is the next test's
        await tick(30_000);
        expect(seen.degradedReads).toBe(0);
        vis = 'visible';
        await tick(30_000);
        expect(seen.degradedReads).toBe(1);
    });

    it('end replaced drops to degraded and tries the stream again on the next focus', async () => {
        const c = make();
        await openReady(c);
        last().stream!.send(encodeControl('end', { reason: 'replaced' }));
        await tick();
        expect(c.state()).toBe('degraded');
        expect(seen.session).toEqual([]);
        expect(calls).toHaveLength(1);
        window.dispatchEvent(new Event('focus'));
        await tick();
        expect(calls).toHaveLength(2);
        last().stream!.send(encodeControl('ready', {}));
        await tick(1_500);
        expect(c.state()).toBe('open');
        expect(seen.recover).toBe(1);
    });
});

describe('the hidden tab', () => {
    it('closes its stream after 5 minutes hidden, opens it on return, and resyncs', async () => {
        const c = make();
        await openReady(c);
        setVisible('hidden');
        for (let t = 0; t < LIVE_HIDDEN_CLOSE_MS - 25_000; t += 25_000) { await tick(25_000); last().stream!.send(HEARTBEAT_LINE); }
        await tick(24_999);
        expect(c.state()).toBe('open');
        await tick(1);
        expect(c.state()).toBe('closed');
        await tick(600_000);
        expect(calls).toHaveLength(1); // closed means closed: no reconnect while hidden
        setVisible('visible');
        await tick();
        expect(calls).toHaveLength(2);
        last().stream!.send(encodeControl('ready', {}));
        await tick(1_500);
        expect(seen.recover).toBe(1);
    });

    it('takeReturnRead: true only after the hidden close and before `ready`, once a return reader is given', async () => {
        let returnReads = 0;
        const c = make({ onReturnRead: () => { returnReads += 1; } });
        await openReady(c);
        expect(c.takeReturnRead()).toBe(false); // open: the return reads (or holds) for itself
        setVisible('hidden');
        await tick(LIVE_HIDDEN_CLOSE_MS);
        expect(c.state()).toBe('closed');
        setVisible('visible');
        expect(c.takeReturnRead()).toBe(true);
        await tick();
        last().stream!.send(encodeControl('ready', {}));
        await tick(3_000);
        expect(seen.recover).toBe(1);
        expect(returnReads).toBe(0);
        expect(c.takeReturnRead()).toBe(false); // up again: the take was that return's
        c.stop();
        const bare = make();
        await openReady(bare);
        setVisible('hidden');
        await tick(LIVE_HIDDEN_CLOSE_MS);
        setVisible('visible');
        expect(bare.takeReturnRead()).toBe(false); // no return reader: the return reads for itself
    });

    it('a short absence keeps the stream', async () => {
        const c = make();
        await openReady(c);
        setVisible('hidden');
        await tick(30_000);
        last().stream!.send(HEARTBEAT_LINE);
        await tick(30_000);
        last().stream!.send(HEARTBEAT_LINE);
        setVisible('visible');
        for (let t = 0; t < LIVE_HIDDEN_CLOSE_MS; t += 25_000) { await tick(25_000); last().stream!.send(HEARTBEAT_LINE); }
        await tick();
        expect(calls).toHaveLength(1);
        expect(c.state()).toBe('open');
    });

    it('the report sheet\'s network line: open connected, degraded disconnected, no stream nothing', async () => {
        expect(liveNetworkLine()).toBeNull();
        const c = make();
        c.start();
        await tick();
        expect(liveNetworkLine()).toBe('connecting');
        last().stream!.send(encodeControl('ready', {}));
        await tick();
        expect(liveNetworkLine()).toBe('connected');
        last().stream!.send(encodeControl('end', { reason: 'replaced' }));
        await tick();
        expect(liveNetworkLine()).toBe('disconnected');
        c.stop();
        expect(liveNetworkLine()).toBeNull();
    });

    it("a board stream never takes the tab's slot: the network line stays the org stream's", async () => {
        const org = make();
        await openReady(org);
        const board = createLiveClient({
            path: '/api/live/board/op-1', fetch: fakeFetch as unknown as typeof fetch, random: () => rnd,
            onRecover: () => undefined, onDegradedRead: () => undefined, onSessionEnd: () => undefined, onPlatformClosed: () => undefined,
        });
        board.start();
        await tick();
        expect(last().url).toBe('/api/live/board/op-1');
        expect(board.state()).toBe('connecting');
        expect(liveNetworkLine()).toBe('connected');
        board.stop();
        expect(liveState()).toBe('open');
    });

    it("a refusal reaches the session layer with the door's words; a status outside the refusals retries", async () => {
        answers = [{ kind: 'refuse', status: 403, body: { message: 'Insufficient permissions' } }];
        const words: Array<string | undefined> = [];
        make({ onSessionEnd: (why, w) => { seen.session.push(why); words.push(w); } }).start();
        await tick(120_000);
        expect(seen.session).toEqual(['forbidden']);
        expect(words).toEqual(['Insufficient permissions']);
        expect(calls).toHaveLength(1);
        client?.stop();

        calls = []; seen.session = [];
        answers = [{ kind: 'refuse', status: 404, body: { message: 'Not found' } }, { kind: 'refuse', status: 404, body: { message: 'Not found' } }];
        make({ refusals: [401, 403, 404] }).start();
        await tick(120_000);
        expect(seen.session).toEqual(['forbidden']);
        expect(calls).toHaveLength(1);
        client?.stop();

        calls = []; seen.session = [];
        answers = [{ kind: 'refuse', status: 404 }];
        make().start();
        await tick(5_000);
        expect(seen.session).toEqual([]);
        expect(calls.length).toBeGreaterThan(1);
    });

    it('stop closes for good: no state is reported for a stopped client', async () => {
        const c = make();
        await openReady(c);
        c.stop();
        await tick(600_000);
        expect(calls).toHaveLength(1);
        expect(liveState()).toBeNull();
    });
});

describe('heldSince: whether the stream held while the tab was away', () => {
    async function heartbeats(ms: number) {
        for (let t = 0; t < ms; t += 25_000) { await tick(25_000); last().stream!.send(HEARTBEAT_LINE); await tick(); }
    }

    it('open the whole time, a heartbeat every 25 s: held', async () => {
        const c = make();
        await openReady(c);
        const hidAt = Date.now();
        setVisible('hidden');
        await heartbeats(150_000);
        expect(c.heldSince(hidAt)).toBe(true);
        expect(LIVE_HELD_GAP_MS).toBe(35_000);
    });

    it('a gap between two bytes over the heartbeat and its margin (a frozen page, a sleeping laptop): not held', async () => {
        const c = make();
        await openReady(c);
        const hidAt = Date.now();
        setVisible('hidden');
        await heartbeats(50_000);
        await tick(LIVE_HELD_GAP_MS + 1);
        last().stream!.send(HEARTBEAT_LINE);
        await tick();
        await heartbeats(50_000);
        expect(c.state()).toBe('open');
        expect(c.heldSince(hidAt)).toBe(false);
        // A gap before the hide says nothing of the time away.
        expect(c.heldSince(Date.now() - 20_000)).toBe(true);
    });

    it('no byte since longer than the margin (the page woke before its reader did): not held', async () => {
        const c = make();
        await openReady(c);
        const hidAt = Date.now();
        setVisible('hidden');
        await tick(LIVE_HELD_GAP_MS + 1);
        expect(c.state()).toBe('open');
        expect(c.heldSince(hidAt)).toBe(false);
    });

    it('dropped and reopened while away (a new `ready` after the hide): not held', async () => {
        const c = make();
        await openReady(c);
        const hidAt = Date.now();
        setVisible('hidden');
        await tick(5_000);
        last().stream!.end();
        await tick(2_000);
        last().stream!.send(encodeControl('ready', {}));
        await tick();
        expect(c.state()).toBe('open');
        await heartbeats(50_000);
        expect(c.heldSince(hidAt)).toBe(false);
    });

    it('a `resync` whose recovery has not run yet: not held', async () => {
        const c = make();
        await openReady(c);
        const hidAt = Date.now();
        setVisible('hidden');
        await heartbeats(50_000);
        rnd = 0.99;
        last().stream!.send(encodeControl('resync', {}));
        await tick();
        expect(c.heldSince(hidAt)).toBe(false);
    });

    it('closed after 5 minutes hidden, degraded, connecting or stopped: not held', async () => {
        const c = make();
        await openReady(c);
        const hidAt = Date.now();
        setVisible('hidden');
        await heartbeats(LIVE_HIDDEN_CLOSE_MS + 25_000);
        expect(c.state()).toBe('closed');
        expect(c.heldSince(hidAt)).toBe(false);
        c.stop();

        const d = make();
        await openReady(d);
        last().stream!.send(encodeControl('end', { reason: 'replaced' }));
        await tick();
        expect(d.state()).toBe('degraded');
        expect(d.heldSince(Date.now())).toBe(false);
        d.stop();
        expect(d.heldSince(Date.now())).toBe(false);
    });

    it('a stream that never opened: not held', async () => {
        const c = make();
        c.start();
        await tick();
        expect(c.state()).toBe('connecting');
        expect(c.heldSince(Date.now())).toBe(false);
    });
});
