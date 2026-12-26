// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';

// A form's refusal in words (the maintenance window's acts, PlatformRefusal with `errors`) reaches the caller by field, so the
// Maintenance card can put each one on its field. The pairs are rebuilt key by key: anything else in the body stays behind.

afterEach(() => { vi.unstubAllGlobals(); });

describe('apiService.portalRpc carries a refusal\'s words by field', () => {
    it('the code, the message and each field\'s words; nothing else from the body', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
            success: false, code: 'WINDOW_DRAFT', message: 'Set when the platform closes.',
            errors: [{ field: 'close_at', message: 'The close has to be in the future.', stray: 'x' }, { field: 7 }, 'junk'],
        }), { status: 400, headers: { 'content-type': 'application/json' } })));
        const apiService = (await import('../services/apiService')).default;
        const err = await apiService.portalRpc('platform:maintenance_schedule', {}).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect(err).toMatchObject({ status: 400, code: 'WINDOW_DRAFT', message: 'Set when the platform closes.' });
        expect((err as { errors?: unknown }).errors).toEqual([{ field: 'close_at', message: 'The close has to be in the future.' }]);
    });

    it('a refusal with no field words carries none', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: false, code: 'WINDOW_STALE', message: 'The window changed. Reload it.' }), {
            status: 409, headers: { 'content-type': 'application/json' },
        })));
        const apiService = (await import('../services/apiService')).default;
        const err = await apiService.portalRpc('platform:maintenance_close_now', {}).catch((e: unknown) => e);
        expect(err).toMatchObject({ status: 409, code: 'WINDOW_STALE' });
        expect((err as { errors?: unknown }).errors).toBeUndefined();
    });
});

describe('A portal call that never answers is ended in words', () => {
    it('past PORTAL_RPC_TIMEOUT_MS the call is aborted and refused, status 0, saying it may still have gone through', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const seen: AbortSignal[] = [];
            vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_ok, no) => {
                if (init?.signal) {
                    seen.push(init.signal);
                    init.signal.addEventListener('abort', () => no(new DOMException('This operation was aborted', 'AbortError')), { once: true });
                }
            })));
            const mod = await import('../services/apiService');
            const pending = mod.default.portalRpc('platform:maintenance_close_now', { rev: 3 }).catch((e: unknown) => e);
            await vi.advanceTimersByTimeAsync(mod.PORTAL_RPC_TIMEOUT_MS - 1);
            expect(seen).toHaveLength(1);
            expect(seen[0].aborted).toBe(false);
            await vi.advanceTimersByTimeAsync(1);
            const err = await pending;
            expect(seen[0].aborted).toBe(true);
            expect(err).toMatchObject({ status: 0, message: mod.PORTAL_RPC_TIMEOUT_WORDS });
        } finally {
            vi.useRealTimers();
        }
    });

    it('an answer in time clears the bound: nothing is aborted after it', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            let signal: AbortSignal | undefined;
            vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
                signal = init?.signal ?? undefined;
                return new Response(JSON.stringify({ success: true, data: { ok: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
            }));
            const mod = await import('../services/apiService');
            await expect(mod.default.portalRpc('platform:get_settings', {})).resolves.toEqual({ ok: 1 });
            await vi.advanceTimersByTimeAsync(mod.PORTAL_RPC_TIMEOUT_MS + 1);
            expect(signal?.aborted).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });
});
