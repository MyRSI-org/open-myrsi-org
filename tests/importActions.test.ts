// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import apiService from '../services/apiService';
import { IMPORT_ACTIONS, IMPORT_ACTION_HEADER } from '../lib/importActions';

// The browser says a file import ahead of its body: the server holds a large body only for who may send it (bodyCaps).
afterEach(() => { vi.unstubAllGlobals(); });

describe('a file import names its action in the header', () => {
    it('every import does, and no other save does', async () => {
        const sent: (string | null)[] = [];
        vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
            sent.push(new Headers(init.headers).get(IMPORT_ACTION_HEADER));
            return new Response('{"success":true}', { status: 200, headers: { 'content-type': 'application/json' } });
        }));
        for (const action of IMPORT_ACTIONS) await apiService.rpc(action, { items: [] });
        expect(sent).toEqual([...IMPORT_ACTIONS]);
        sent.length = 0;
        for (const action of ['wiki:update_page', 'support:file_report', 'user:heartbeat']) await apiService.rpc(action, {});
        expect(sent).toEqual([null, null, null]);
    });
});
