import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { reportRealtimeHealth, _resetRealtimeHealth } from '../lib/realtimeHealth';

// =============================================================================
// A live stream that stops opening, stalls or degrades must be VISIBLE in production
// =============================================================================
// Every diagnostic in the realtime path goes through `rtLog`, which is
// `debugLog` (lib/debugLog.ts) — and Vite statically replaces
// process.env.NODE_ENV, so in a production build those calls compile to a no-op.
// The live client's failure branches therefore emit NOTHING in prod: the
// dashboard keeps rendering, the data is late, and nobody is told.
//
// That is the failure mode the standing rule forbids — "never ship this blind: a
// wrong guess takes realtime dark with no production signal" — and a proxy that
// buffers the stream presents exactly as this silence.
//
// Two outputs, and the split matters:
//   * console.warn EVERY time, so a persistent fault looks persistent to anyone
//     with the console open;
//   * ONE beacon per stream+status per page load, because the stream
//     retries on a timer and a per-retry beacon would turn a realtime outage into
//     a second outage.

const fetchMock = vi.fn((_url: string, _init: RequestInit) => Promise.resolve({ ok: true } as Response));
let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
    _resetRealtimeHealth();
    fetchMock.mockClear();
    vi.stubGlobal('fetch', fetchMock);
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
    warnSpy.mockRestore();
    vi.unstubAllGlobals();
});

const body = (call: number) => JSON.parse(String(fetchMock.mock.calls[call][1].body));

describe('the beacon', () => {
    it('warns AND posts on the first failure', () => {
        reportRealtimeHealth({ channel: 'org', status: 'STREAM_ERROR', organizationId: 'org-1' });

        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe('/api/realtime-health');
    });

    it('posts ONCE per channel+status, however many times it fires', () => {
        // The stream retries on a timer. A beacon per retry would make the
        // outage worse than the thing it reports.
        for (let i = 0; i < 50; i++) {
            reportRealtimeHealth({ channel: 'org', status: 'STREAM_ERROR', organizationId: 'org-1' });
        }
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('still WARNS every time — a persistent fault must look persistent', () => {
        for (let i = 0; i < 5; i++) {
            reportRealtimeHealth({ channel: 'org', status: 'STREAM_ERROR' });
        }
        expect(warnSpy).toHaveBeenCalledTimes(5);
    });

    it('treats the org stream and the board stream as separate signals', () => {
        // A board stream failing leaves the org stream up, so nothing else in the app
        // notices. Collapsing the two would hide exactly that case.
        reportRealtimeHealth({ channel: 'org', status: 'STREAM_ERROR' });
        reportRealtimeHealth({ channel: 'board', status: 'STREAM_ERROR' });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(body(0).channel).toBe('org');
        expect(body(1).channel).toBe('board');
    });

    it('treats a different status as a separate signal', () => {
        reportRealtimeHealth({ channel: 'org', status: 'STREAM_ERROR' });
        reportRealtimeHealth({ channel: 'org', status: 'STREAM_STALLED' });
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('carries only the channel kind, status and org — never the topic or a payload', () => {
        // The topic string is not sent; the org id is what tells triage whether one
        // tenant is dark or all of them.
        reportRealtimeHealth({ channel: 'board', status: 'STREAM_ERROR', organizationId: 'org-9' });
        expect(body(0)).toEqual({ channel: 'board', status: 'STREAM_ERROR', organizationId: 'org-9' });
    });

    it('uses keepalive, so a failure at teardown still leaves the tab', () => {
        reportRealtimeHealth({ channel: 'org', status: 'DEGRADED' });
        expect(fetchMock.mock.calls[0][1].keepalive).toBe(true);
    });

    it('NEVER throws into the realtime handler, even when fetch is broken', () => {
        // It is called from inside the live client's failure path. A diagnostic that can
        // throw there would make the outage worse than the thing it reports.
        fetchMock.mockImplementationOnce(() => { throw new Error('offline'); });
        expect(() => reportRealtimeHealth({ channel: 'org', status: 'STREAM_ERROR' })).not.toThrow();

        vi.stubGlobal('fetch', undefined);
        expect(() => reportRealtimeHealth({ channel: 'board', status: 'STREAM_ERROR' })).not.toThrow();
    });

    it('ATTACHES a rejection handler, so a failed post is not an unhandled rejection', () => {
        // Asserted on the handler being attached, not on 'does not throw' — a
        // rejected promise never throws synchronously, so the obvious version of
        // this test passes whether or not the .catch() is there. A dropped .catch()
        // is an unhandled rejection in every user's console during an outage.
        const catchSpy = vi.fn(() => Promise.resolve());
        fetchMock.mockImplementationOnce(() => ({ catch: catchSpy } as unknown as Promise<Response>));

        expect(() => reportRealtimeHealth({ channel: 'org', status: 'STREAM_STALLED' })).not.toThrow();
        expect(catchSpy).toHaveBeenCalledTimes(1);
    });

    it('reports without an org id rather than not reporting', () => {
        // orgIdRef can legitimately be undefined on an early failure, and that is
        // precisely when you most want to hear about it.
        reportRealtimeHealth({ channel: 'org', status: 'STREAM_ERROR' });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(body(0).organizationId).toBeUndefined();
    });
});
