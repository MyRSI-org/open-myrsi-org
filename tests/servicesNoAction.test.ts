// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { mockRes } from './fixtures/maintenanceDispatcher';

// =============================================================================
// A JSON POST to /api/services with no body (Express 5 leaves req.body undefined), or a body that is no object, or one with no
// action string, threw on the destructure: a logged generic 500. It answers 400 in words before anything else runs, and logs
// nothing. The real handler (the HTTP half is in tests/serverProcess.test.ts).
// =============================================================================

const h = vi.hoisted(() => ({ settingsRead: 0 }));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db')>()),
    getPlatformSettings: async () => { h.settingsRead++; return {}; },
}));

const services = await import('../api/services');
const { refreshLogLevel } = await import('../lib/log');

async function post(body: unknown): Promise<{ status: number; body: any; lines: string[] }> {
    const lines: string[] = [];
    const level = process.env.LOG_LEVEL;
    process.env.LOG_LEVEL = 'warn';
    refreshLogLevel();
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => { lines.push(String(chunk)); return true; });
    const res = mockRes();
    try {
        await services.default({ method: 'POST', body, headers: { 'content-type': 'application/json' } } as never, res);
    } finally {
        spy.mockRestore();
        process.env.LOG_LEVEL = level;
        refreshLogLevel();
    }
    return { status: res.statusCode, body: res.body, lines };
}

describe('a POST that names no action', () => {
    it.each([
        ['no body', undefined], ['a null body', null], ['[]', []], ['a string', 'auth:begin_oauth'], ['no action', { payload: {} }],
        ['an action that is no string', { action: 7, payload: {} }], ['an empty action', { action: '', payload: {} }], ['an action in a list', { action: ['auth:begin_oauth'] }],
    ])('%s answers 400 in words, reads nothing and logs nothing', async (_n, body) => {
        h.settingsRead = 0;
        const r = await post(body);
        expect(r.status).toBe(400);
        expect(r.body).toEqual({ success: false, message: services.NO_ACTION_WORDS });
        expect(services.NO_ACTION_WORDS).toBe('The request names no action.');
        expect(h.settingsRead).toBe(0);
        expect(r.lines).toEqual([]);
    });

    it('a body that names an action goes on as before', async () => {
        h.settingsRead = 0;
        const r = await post({ action: 'auth:begin_oauth', payload: {} });
        expect(h.settingsRead).toBe(1);
        expect(r.status).not.toBe(400);
    });
});
