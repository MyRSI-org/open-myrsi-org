// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BOOT_BODY_STALL_MS, BOOT_READ_MAX_AGE_MS, BOOT_READ_SCRIPT, BOOT_READ_URL, BOOT_READ_WAIT_MS, bootHoldMs } from '../lib/bootRead';

// The document's own boot read (the script api/index.ts injects, run here as the browser runs it) and the one reader that may
// take it, apiService.getInitialState. At most once, on the page's first boot read only; never after a session came or went,
// never with a bearer in hand, never on a sign-in's way back; and any answer but a 200 that parses (or the 429, which must not
// be asked again) leaves today's read exactly as it was.
//
// Mutation-proved: the promise left on window; the second call taking it; each condition dropped; a 500 taken as the answer;
// a 429 asked again. The age: never noted; noted for a read the app then made itself; the app's own read leaving it standing.

interface Win { __BOOT_READ__?: unknown }
const win = window as unknown as Win;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const planted = (from: string) => ({ at: Date.now(), answer: Promise.resolve(json({ from })) });

let fetchMock: ReturnType<typeof vi.fn>;
/** What each fetch answers, in order; the last one again after that. */
let answers: Array<() => Promise<Response>>;
// A classic script runs at global scope: an indirect eval.
const runDocumentScript = () => { (0, eval)(BOOT_READ_SCRIPT); };
const freshApi = async () => { vi.resetModules(); return (await import('../services/apiService')).default; };

beforeEach(() => {
    delete win.__BOOT_READ__;
    window.history.replaceState(null, '', '/');
    answers = [async () => json({ from: 'document' }), async () => json({ from: 'app' })];
    let n = 0;
    fetchMock = vi.fn(() => answers[Math.min(n++, answers.length - 1)]());
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the script', () => {
    it('starts ONE read: the URL the app reads, the cookie same-origin, no header of its own, no token', () => {
        runDocumentScript();
        expect(fetchMock.mock.calls).toEqual([[BOOT_READ_URL, { credentials: 'same-origin' }]]);
        expect(win.__BOOT_READ__).toMatchObject({ at: expect.any(Number) });
    });

    it.each(['/?code=abc&state=login:n', '/?state=x&code=abc'])('a sign-in on its way back (%s) starts none', (path) => {
        window.history.replaceState(null, '', path);
        runDocumentScript();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(win.__BOOT_READ__).toBeUndefined();
    });

    it('a read that fails is no unhandled rejection (pwa-init.js reads those)', async () => {
        const unhandled = vi.fn();
        process.on('unhandledRejection', unhandled);
        // A bare function: a mock handles what it returns, and would hide the rejection.
        vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
        runDocumentScript();
        await new Promise((r) => setTimeout(r, 20));
        process.off('unhandledRejection', unhandled);
        expect(unhandled).not.toHaveBeenCalled();
    });
});

it.each([[7_000, 7_000], [0, 1_000], [400, 1_000], [55_000, 30_000], [null, 5_000], [undefined, 5_000], [Number.NaN, 5_000], ['9', 5_000]])('a boot asked to wait %s waits %d ms: a second at least, thirty at most, five where none is named', (asked, ms) => {
    expect(bootHoldMs(asked)).toBe(ms);
});

describe('getInitialState takes it', () => {
    it('once, cleared as it is taken; the second boot read asks the server', async () => {
        const api = await freshApi();
        runDocumentScript();
        const first = api.getInitialState();
        expect(win.__BOOT_READ__).toBeUndefined();
        expect(await first).toEqual({ from: 'document' });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(await api.getInitialState()).toEqual({ from: 'app' });
        // A promise put back later belongs to nobody: only the page's first boot read may take one.
        win.__BOOT_READ__ = planted('planted');
        expect(await api.getInitialState()).toEqual({ from: 'app' });
    });

    it('with none there (a raw index.html) it reads as it always did, and one that turns up later is not taken', async () => {
        const api = await freshApi();
        answers = [async () => json({ from: 'app' })];
        expect(await api.getInitialState()).toEqual({ from: 'app' });
        expect(fetchMock.mock.calls).toEqual([[BOOT_READ_URL, { headers: { 'Content-Type': 'application/json' } }]]);
        win.__BOOT_READ__ = planted('planted');
        expect(await api.getInitialState()).toEqual({ from: 'app' });
    });

    it('too old by the time the app asks: dropped', async () => {
        const api = await freshApi();
        runDocumentScript();
        (win.__BOOT_READ__ as { at: number }).at = Date.now() - BOOT_READ_MAX_AGE_MS;
        expect(await api.getInitialState()).toEqual({ from: 'app' });
        expect(win.__BOOT_READ__).toBeUndefined();
    });

    // The stream opens after the boot is drawn: an answer asked for long before the app took it is read back at its first open.
    it.each([[0, false], [1_500, false], [2_600, true], [14_000, true]])('taken %d ms after the document asked: aged %s, and the app own read is never aged', async (ms, aged) => {
        const api = await freshApi();
        const { bootAnswerAged } = await import('../lib/bootRead');
        expect(bootAnswerAged()).toBe(false);
        runDocumentScript();
        (win.__BOOT_READ__ as { at: number }).at = Date.now() - ms;
        expect(await api.getInitialState()).toEqual({ from: 'document' });
        expect(bootAnswerAged()).toBe(aged);
        expect(await api.getInitialState()).toEqual({ from: 'app' });
        expect(bootAnswerAged()).toBe(false);
    });

    it.each([['too old', 15_000, 200], ['refused', 9_000, 500]] as const)('an early read that was %s is not the answer: not aged', async (_why, ms, status) => {
        const api = await freshApi();
        const { bootAnswerAged } = await import('../lib/bootRead');
        answers = [async () => json({ from: 'document' }, status), async () => json({ from: 'app' })];
        runDocumentScript();
        (win.__BOOT_READ__ as { at: number }).at = Date.now() - ms;
        expect(await api.getInitialState()).toEqual({ from: 'app' });
        expect(bootAnswerAged()).toBe(false);
    });

    it.each(['set', 'clear', 'end'] as const)('a session issued on this page, a session forgotten or a session ended (%s) before the first read: dropped, and never taken after', async (act) => {
        const api = await freshApi();
        answers = [async () => json({ from: 'app' })];
        win.__BOOT_READ__ = planted('document');
        if (act === 'set') api.noteSessionIssued(); else if (act === 'clear') api.forgetSession(); else api.endSession();
        expect(win.__BOOT_READ__).toBeUndefined();
        win.__BOOT_READ__ = planted('document');
        expect(await api.getInitialState()).toEqual({ from: 'app' });
    });

    it('a 401 on another read ends it too', async () => {
        const api = await freshApi();
        win.__BOOT_READ__ = planted('document');
        answers = [async () => json({}, 401), async () => json({ from: 'app' })];
        await expect(api.getStateSubset('main')).rejects.toThrow();
        expect(win.__BOOT_READ__).toBeUndefined();
        expect(await api.getInitialState()).toEqual({ from: 'app' });
    });

    it('a code on the address: dropped', async () => {
        const api = await freshApi();
        runDocumentScript();
        window.history.replaceState(null, '', '/?code=abc');
        expect(await api.getInitialState()).toEqual({ from: 'app' });
    });

    it.each([
        ['a network failure', () => Promise.reject(new TypeError('offline'))],
        ['a 500', async () => json({ from: 'error' }, 500)],
        ['a 401', async () => json({ from: 'error' }, 401)],
        ['a 503', async () => json({ from: 'error' }, 503)],
        ['a 202', async () => json({ from: 'error' }, 202)],
        ['a body that will not parse', async () => new Response('<html>', { status: 200 })],
    ] as Array<[string, () => Promise<Response>]>)('%s takes the read of today, once', async (_name, answer) => {
        const api = await freshApi();
        answers = [answer, async () => json({ from: 'app' })];
        runDocumentScript();
        expect(await api.getInitialState()).toEqual({ from: 'app' });
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('a 429 is the answer: it is never asked again at once, and carries the wait the server named', async () => {
        const api = await freshApi();
        answers = [async () => json({}, 429, { 'Retry-After': '7' }), async () => json({ from: 'app' })];
        runDocumentScript();
        await expect(api.getInitialState()).rejects.toMatchObject({ status: 429, retryAfterMs: 7000 });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it.each([['12', 12_000], ['0', 0], ['soon', null], ['-4', null], [undefined, null]])('the app own read refused 429 with Retry-After %s says so too; any other refusal names no wait', async (header, ms) => {
        const api = await freshApi();
        answers = [async () => json({}, 429, header === undefined ? {} : { 'Retry-After': header }), async () => json({}, 503, { 'Retry-After': '9' })];
        await expect(api.getInitialState()).rejects.toMatchObject({ status: 429, retryAfterMs: ms });
        await expect(api.getInitialState()).rejects.toMatchObject({ status: 503, retryAfterMs: null });
    });
});

// The document's read is waited for a bounded time. One that never settles (a stalled connection) is dropped at the bound and the app
// sends its own boot read, whose answer ends the splash; one that answers in time is used and nothing more is sent.
describe('a document read that never answers', () => {
    afterEach(() => { vi.useRealTimers(); });

    it('past the bound the app reads for itself and its answer is the boot', async () => {
        vi.useFakeTimers();
        const api = await freshApi();
        win.__BOOT_READ__ = { at: Date.now(), answer: new Promise<Response>(() => undefined) };
        answers = [async () => json({ from: 'app' })];
        let boot: unknown = 'waiting';
        void api.getInitialState().then((b) => { boot = b; });
        await vi.advanceTimersByTimeAsync(BOOT_READ_WAIT_MS - 1);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(boot).toBe('waiting');
        await vi.advanceTimersByTimeAsync(1);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe(BOOT_READ_URL);
        await vi.advanceTimersByTimeAsync(0);
        expect(boot).toEqual({ from: 'app' });
    });

    it('one that answers inside the bound is the boot: no second read, then or at the bound', async () => {
        vi.useFakeTimers();
        const api = await freshApi();
        let answer: (r: Response) => void = () => undefined;
        win.__BOOT_READ__ = { at: Date.now(), answer: new Promise<Response>((done) => { answer = done; }) };
        let boot: unknown = 'waiting';
        void api.getInitialState().then((b) => { boot = b; });
        await vi.advanceTimersByTimeAsync(BOOT_READ_WAIT_MS - 100);
        answer(json({ from: 'document' }));
        await vi.advanceTimersByTimeAsync(0);
        expect(boot).toEqual({ from: 'document' });
        await vi.advanceTimersByTimeAsync(BOOT_READ_WAIT_MS);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

// The boot spec: SessionContext ends the first boot read at BOOT_GIVE_UP_MS. The signal ends a read that has not answered, the
// document's and the app's alike, even a fetch that never settles: an AbortError, and nothing more sent.
describe('the boot read ended', () => {
    afterEach(() => { vi.useRealTimers(); });

    it("the app's own read that never answers: an AbortError when the signal ends it, and the fetch it ended carried its own signal", async () => {
        const api = await freshApi();
        answers = [() => new Promise<Response>(() => undefined)];
        const giveUp = new AbortController();
        const boot = api.getInitialState(giveUp.signal);
        await Promise.resolve();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const carried = (fetchMock.mock.calls[0][1] as RequestInit).signal as AbortSignal;
        expect(carried).toBeInstanceOf(AbortSignal);
        expect(carried).not.toBe(giveUp.signal);
        expect(carried.aborted).toBe(false);
        giveUp.abort();
        await expect(boot).rejects.toMatchObject({ name: 'AbortError' });
        expect(carried.aborted).toBe(true);
    });

    it("the document's read that never answers, ended inside its bound: no read of the app's is sent", async () => {
        vi.useFakeTimers();
        const api = await freshApi();
        win.__BOOT_READ__ = { at: Date.now(), answer: new Promise<Response>(() => undefined) };
        const giveUp = new AbortController();
        const boot = api.getInitialState(giveUp.signal);
        const settled = boot.catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(BOOT_READ_WAIT_MS - 1_000);
        giveUp.abort();
        expect(await settled).toMatchObject({ name: 'AbortError' });
        await vi.advanceTimersByTimeAsync(BOOT_READ_WAIT_MS);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('a signal already ended sends nothing', async () => {
        const api = await freshApi();
        const giveUp = new AbortController();
        giveUp.abort();
        await expect(api.getInitialState(giveUp.signal)).rejects.toMatchObject({ name: 'AbortError' });
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

// verify (MEDIUM 1): an answer whose headers are in has been given. The give-up no longer ends it and the document's bound no
// longer drops it: its body is read however long it takes to arrive, and only one that brings nothing for BOOT_BODY_STALL_MS is
// given up (a TimeoutError, its stream cancelled), so a boot still downloading on a slow connection is never called unreachable.
describe('an answer still arriving', () => {
    afterEach(() => { vi.useRealTimers(); });

    const BODY = { from: 'slow', rows: 'x'.repeat(2_000) };
    /** BODY in `parts` pieces: the first at once, each next `gapMs` later, or never once `stopAfter` pieces are sent. */
    const arriving = (opts: { parts: number; gapMs: number; stopAfter?: number; onCancel?: () => void }) => {
        const bytes = new TextEncoder().encode(JSON.stringify(BODY));
        const size = Math.ceil(bytes.length / opts.parts);
        let sent = 0;
        const stream = new ReadableStream<Uint8Array>({
            async pull(c) {
                if (opts.stopAfter !== undefined && sent >= opts.stopAfter) return new Promise<void>(() => undefined);
                if (sent > 0) await new Promise((r) => setTimeout(r, opts.gapMs));
                c.enqueue(bytes.slice(sent * size, (sent + 1) * size));
                sent += 1;
                if (sent === opts.parts) c.close();
            },
            cancel() { opts.onCancel?.(); },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } });
    };

    it("the app's own read: the give-up after its headers ends nothing; the body that lands later is the boot", async () => {
        vi.useFakeTimers();
        const api = await freshApi();
        answers = [async () => arriving({ parts: 2, gapMs: 13_000 })];
        const giveUp = new AbortController();
        let boot: unknown = 'waiting';
        void api.getInitialState(giveUp.signal).then((b) => { boot = b; }, (e: unknown) => { boot = e; });
        await vi.advanceTimersByTimeAsync(12_000);
        giveUp.abort();
        await vi.advanceTimersByTimeAsync(0);
        expect(boot).toBe('waiting');
        expect(((fetchMock.mock.calls[0][1] as RequestInit).signal as AbortSignal).aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(boot).toEqual(BODY);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("the document's read: headers inside its bound and a body whole well past it (the give-up passed meanwhile) is the boot, and no read of the app's is sent", async () => {
        vi.useFakeTimers();
        const api = await freshApi();
        win.__BOOT_READ__ = { at: Date.now(), answer: Promise.resolve(arriving({ parts: 3, gapMs: BOOT_READ_WAIT_MS + 2_000 })) };
        const giveUp = new AbortController();
        let boot: unknown = 'waiting';
        void api.getInitialState(giveUp.signal).then((b) => { boot = b; }, (e: unknown) => { boot = e; });
        await vi.advanceTimersByTimeAsync(BOOT_READ_WAIT_MS + 1_000);
        giveUp.abort();
        await vi.advanceTimersByTimeAsync(2 * (BOOT_READ_WAIT_MS + 2_000));
        expect(boot).toEqual(BODY);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    // Its snapshot is at least as old as its body took to arrive: past 2 s the live stream's first open reads it back.
    it.each([[1_500, false], [2_500, true]])("the app's own read whose body took %d ms to arrive: aged %s", async (gapMs, aged) => {
        vi.useFakeTimers();
        const api = await freshApi();
        const { bootAnswerAged } = await import('../lib/bootRead');
        answers = [async () => arriving({ parts: 2, gapMs })];
        let boot: unknown = 'waiting';
        void api.getInitialState(new AbortController().signal).then((b) => { boot = b; }, (e: unknown) => { boot = e; });
        await vi.advanceTimersByTimeAsync(gapMs);
        expect(boot).toEqual(BODY);
        expect(bootAnswerAged()).toBe(aged);
    });

    it('a body that keeps arriving is read whole however long it takes in all', async () => {
        vi.useFakeTimers();
        const api = await freshApi();
        answers = [async () => arriving({ parts: 4, gapMs: BOOT_BODY_STALL_MS - 1_000 })];
        let boot: unknown = 'waiting';
        void api.getInitialState(new AbortController().signal).then((b) => { boot = b; }, (e: unknown) => { boot = e; });
        await vi.advanceTimersByTimeAsync(3 * BOOT_BODY_STALL_MS);
        expect(boot).toEqual(BODY);
    });

    it('a body that brings nothing for BOOT_BODY_STALL_MS: a TimeoutError at that bound and not before, its stream cancelled', async () => {
        vi.useFakeTimers();
        const api = await freshApi();
        const onCancel = vi.fn();
        answers = [async () => arriving({ parts: 3, gapMs: 1_000, stopAfter: 2, onCancel })];
        let boot: unknown = 'waiting';
        void api.getInitialState(new AbortController().signal).then((b) => { boot = b; }, (e: unknown) => { boot = e; });
        // The second piece lands at 1 s: the bound runs from there.
        await vi.advanceTimersByTimeAsync(1_000 + BOOT_BODY_STALL_MS - 1);
        expect(boot).toBe('waiting');
        await vi.advanceTimersByTimeAsync(1);
        expect(boot).toMatchObject({ name: 'TimeoutError' });
        expect(onCancel).toHaveBeenCalledTimes(1);
    });

    it("the document's answer that stops arriving: the app reads for itself", async () => {
        vi.useFakeTimers();
        const api = await freshApi();
        win.__BOOT_READ__ = { at: Date.now(), answer: Promise.resolve(arriving({ parts: 2, gapMs: 0, stopAfter: 1 })) };
        answers = [async () => json({ from: 'app' })];
        let boot: unknown = 'waiting';
        void api.getInitialState().then((b) => { boot = b; }, (e: unknown) => { boot = e; });
        await vi.advanceTimersByTimeAsync(BOOT_BODY_STALL_MS - 1);
        expect(fetchMock).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(0);
        expect(boot).toEqual({ from: 'app' });
    });

    /** BODY in pieces at the given times (ms from now), then closed. */
    const scheduled = (times: number[], onCancel?: () => void) => {
        const start = Date.now();
        const bytes = new TextEncoder().encode(JSON.stringify(BODY));
        const size = Math.ceil(bytes.length / times.length);
        let sent = 0;
        return new Response(new ReadableStream<Uint8Array>({
            async pull(c) {
                const wait = start + times[sent] - Date.now();
                if (wait > 0) await new Promise((r) => setTimeout(r, wait));
                c.enqueue(bytes.slice(sent * size, (sent + 1) * size));
                sent += 1;
                if (sent === times.length) c.close();
            },
            cancel() { onCancel?.(); },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
    };

    // The document's body is held to BOOT_BODY_STALL_MS as the app's is. One that pauses and resumes is the boot: a read of the app's
    // sent in the pause waits on the same dropped link (A) or a slow server (B), and the give-up ends it first. The call 1 s after
    // navigation, so the give-up at 11 s.
    it.each<[string, number[], number, number]>([
        ["A, the link down from 0.5 s to 10.5 s and the app's headers 1 s after it returns", [0, 250, 500, 10_500, 10_600], 10_500, 1_000],
        ["B, the body paused from 0.5 s to 9 s and the app's headers 6 s after it is sent", [0, 250, 500, 9_000, 9_100], 0, 6_000],
    ])("a document body that pauses and resumes before the give-up (%s): the body is the boot, no read of the app's sent, nothing cancelled", async (_shape, times, linkBackAt, headersMs) => {
        vi.useFakeTimers();
        const api = await freshApi();
        const t0 = Date.now();
        const onCancel = vi.fn();
        win.__BOOT_READ__ = { at: t0 - 1_000, answer: Promise.resolve(scheduled(times, onCancel)) };
        answers = [() => new Promise<Response>((r) => {
            const sentAt = Date.now() - t0;
            setTimeout(() => r(json({ from: 'app' })), Math.max(sentAt, linkBackAt) + headersMs - sentAt);
        })];
        const giveUp = new AbortController();
        const armed = setTimeout(() => giveUp.abort(), 11_000);
        let boot: unknown = 'waiting';
        void api.getInitialState(giveUp.signal).then((b) => { boot = b; }, (e: unknown) => { boot = e; });
        await vi.advanceTimersByTimeAsync(12_000);
        expect(boot).toEqual(BODY);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(onCancel).not.toHaveBeenCalled();
        clearTimeout(armed);
    });

    // Only the page's first boot owes the stream's first open its read-back. A later read in an open tab (a refresh, the session
    // check after the stream stops) whose body is as slow notes nothing, so slow checks never pile up reads.
    it('a later read whose body is slow never marks the boot aged; the first boot whose body was slow did', async () => {
        vi.useFakeTimers();
        const api = await freshApi();
        const { bootAnswerAged } = await import('../lib/bootRead');
        answers = [async () => arriving({ parts: 2, gapMs: 2_500 })];
        let boot: unknown = 'waiting';
        void api.getInitialState(new AbortController().signal).then((b) => { boot = b; });
        await vi.advanceTimersByTimeAsync(2_500);
        expect(boot).toEqual(BODY);
        expect(bootAnswerAged()).toBe(true);
        let later: unknown = 'waiting';
        void api.getInitialState().then((b) => { later = b; });
        await vi.advanceTimersByTimeAsync(2_500);
        expect(later).toEqual(BODY);
        expect(bootAnswerAged()).toBe(false);
        void api.getInitialState().then((b) => { later = b; });
        await vi.advanceTimersByTimeAsync(2_500);
        expect(bootAnswerAged()).toBe(false);
    });
});
