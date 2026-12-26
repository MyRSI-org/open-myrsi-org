// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recoverFromChunkFailure } from '../lib/chunkRecovery';

/**
 * lib/chunkRecovery.ts: the ONE reload, once per address in a tab, never beside pwa-init.js's own, and only with a server to
 * reload from. (jsdom cannot navigate: the marks are read.)
 */
const w = window as unknown as { __chunkErrorRecovery?: boolean };
const KEY = `chunk-reload-${window.location.pathname}`;
const version = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const drawn = () => true;
/** Nothing was taken and nothing was spent: the next failure on this address may still have its reload. */
const untouched = () => {
    expect(w.__chunkErrorRecovery).toBeUndefined();
    expect(sessionStorage.getItem(KEY)).toBeNull();
};

beforeEach(() => {
    delete w.__chunkErrorRecovery;
    sessionStorage.clear();
    version.mockReset().mockImplementation(async () => new Response('{"buildId":"newer"}'));
    vi.stubGlobal('fetch', version);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); delete w.__chunkErrorRecovery; sessionStorage.clear(); });

describe('recoverFromChunkFailure', () => {
    it('marks this address and takes the recovery once the server has answered, never before', async () => {
        let answer: (r: Response) => void = () => undefined;
        version.mockReturnValue(new Promise<Response>((r) => { answer = r; }));
        const taken = recoverFromChunkFailure(drawn);
        expect(version).toHaveBeenCalledWith('/api/version', expect.objectContaining({ cache: 'no-store' }));
        untouched();
        answer(new Response('{"buildId":"newer"}'));
        await taken;
        expect(sessionStorage.getItem(KEY)).toBe('1');
        expect(w.__chunkErrorRecovery).toBe(true);
    });

    it('once per address: an address already reloaded is not reloaded again, and the server is not asked', async () => {
        sessionStorage.setItem(KEY, '1');
        await recoverFromChunkFailure(drawn);
        expect(w.__chunkErrorRecovery).toBeUndefined();
        expect(version).not.toHaveBeenCalled();
    });

    it('two failures at once take it once', async () => {
        const marks = vi.spyOn(Storage.prototype, 'setItem');
        await Promise.all([recoverFromChunkFailure(drawn), recoverFromChunkFailure(drawn)]);
        expect(marks).toHaveBeenCalledTimes(1);
    });

    it('defers to a recovery already under way (pwa-init.js), leaving this address its own', async () => {
        w.__chunkErrorRecovery = true;
        await recoverFromChunkFailure(drawn);
        expect(sessionStorage.getItem(KEY)).toBeNull();
        expect(version).not.toHaveBeenCalled();
    });

    it('and to one that began while the server was being asked', async () => {
        version.mockImplementation(async () => { w.__chunkErrorRecovery = true; return new Response('{}'); });
        await recoverFromChunkFailure(drawn);
        expect(sessionStorage.getItem(KEY)).toBeNull();
    });

    it('storage that cannot be written is no reload: without the mark it could loop', async () => {
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
        await recoverFromChunkFailure(drawn);
        expect(w.__chunkErrorRecovery).toBeUndefined();
    });

    it('storage that cannot be read is no reload, and no rejection', async () => {
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
        await expect(recoverFromChunkFailure(drawn)).resolves.toBeUndefined();
        expect(w.__chunkErrorRecovery).toBeUndefined();
    });
});

describe('with no server to reload from the tab stays, its one reload unspent', () => {
    it('offline: nothing is asked and nothing is taken', async () => {
        vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
        await recoverFromChunkFailure(drawn);
        untouched();
        expect(version).not.toHaveBeenCalled();
    });

    it.each([
        ['nothing listens', async (): Promise<Response> => { throw new TypeError('Failed to fetch'); }],
        ['the proxy answers for a server that is restarting', async () => new Response('Bad gateway', { status: 502 })],
    ])('%s', async (_what, answer) => {
        version.mockImplementation(answer);
        await recoverFromChunkFailure(drawn);
        expect(version).toHaveBeenCalledTimes(1);
        untouched();
    });

    it('the answer does not come: given up on after 4 s', async () => {
        vi.useFakeTimers();
        version.mockImplementation((_url, init) => new Promise((_answer, reject) => {
            init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }));
        let done = false;
        void recoverFromChunkFailure(drawn).then(() => { done = true; });
        await vi.advanceTimersByTimeAsync(3900);
        expect(done).toBe(false);
        await vi.advanceTimersByTimeAsync(100);
        expect(done).toBe(true);
        untouched();
    });

    it('it is back by the next failure: that one takes the reload', async () => {
        version.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        await recoverFromChunkFailure(drawn);
        untouched();
        await recoverFromChunkFailure(drawn);
        expect(sessionStorage.getItem(KEY)).toBe('1');
    });
});

it('the member left the page while the server was being asked: the page they moved to is not reloaded', async () => {
    let waiting = true;
    version.mockImplementation(async () => { waiting = false; return new Response('{}'); });
    await recoverFromChunkFailure(() => waiting);
    untouched();
});
