// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import apiService from '../services/apiService';

// =============================================================================
// The two typed EAM reads (services/apiService.ts). The server answers ONE 404 for a message a reader
// cannot have (missing, another org's, not theirs, past its 90 days: lib/db/eam.ts
// EAM_WORDS.notAvailable at api/query.ts `eam_live?id=` and `eam_delivery`). `getStateSubset` folds
// every non-2xx into one error, so before integration the client could not tell that answer from a
// failure: the link resolver took a failed read for "no longer available" (a claim it could not
// make), and "who didn't get it" offered a Try again that could never succeed. These reads keep the
// two apart: the 404 is null, anything else that is not 2xx throws.
// =============================================================================

const ID = '0f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f';
const calls: string[] = [];
let answer: { status: number; body: unknown } = { status: 200, body: {} };

beforeEach(() => {
    calls.length = 0;
    answer = { status: 200, body: {} };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        calls.push(url);
        return {
            ok: answer.status >= 200 && answer.status < 300,
            status: answer.status,
            json: async () => answer.body,
            text: async () => JSON.stringify(answer.body),
            headers: new Headers({ 'content-type': 'application/json' }),
        };
    }));
});
afterEach(() => { vi.unstubAllGlobals(); });

const paramsOf = (url: string) => new URL(url, 'http://app.test').searchParams;

describe('getEamMessage — one message by id, through the viewer\'s own recipient row', () => {
    it('asks `eam_live` for exactly that id and hands back the body', async () => {
        answer = { status: 200, body: { eam: { id: ID } } };
        await expect(apiService.getEamMessage(ID)).resolves.toEqual({ eam: { id: ID } });
        const q = paramsOf(calls[0]);
        expect(calls[0].startsWith('/api/query?')).toBe(true);
        expect([q.get('target'), q.get('subset'), q.get('id')]).toEqual(['state', 'eam_live', ID]);
    });

    it("the server's one 404 is null", async () => {
        answer = { status: 404, body: { message: 'That message is no longer available.' } };
        await expect(apiService.getEamMessage(ID)).resolves.toBeNull();
    });

    it('any other failure throws — never null, so it is never read as "no longer available"', async () => {
        for (const status of [500, 503, 403, 400]) {
            answer = { status, body: { message: 'Database Error' } };
            await expect(apiService.getEamMessage(ID), String(status)).rejects.toThrow();
        }
    });
});

describe('getEamDelivery — who did not get one message, a keyset page at a time', () => {
    it('asks `eam_delivery` for that id, with the cursor exactly as the server wrote it, and only when there is one', async () => {
        answer = { status: 200, body: { rows: [] } };
        await expect(apiService.getEamDelivery(ID, '1:42')).resolves.toEqual({ rows: [] });
        let q = paramsOf(calls[0]);
        expect([q.get('subset'), q.get('id'), q.get('after')]).toEqual(['eam_delivery', ID, '1:42']);
        await apiService.getEamDelivery(ID, null);
        q = paramsOf(calls[1]);
        expect(q.has('after')).toBe(false);
    });

    it("the server's one 404 is null; any other failure throws", async () => {
        answer = { status: 404, body: { message: 'That message is no longer available.' } };
        await expect(apiService.getEamDelivery(ID, null)).resolves.toBeNull();
        for (const status of [500, 403]) {
            answer = { status, body: { message: 'Database Error' } };
            await expect(apiService.getEamDelivery(ID, null), String(status)).rejects.toThrow();
        }
    });
});
