import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AuthApiError } from '@supabase/supabase-js';

// =============================================================================
// Another service's words reach no log line. A line names our label and the code; an error object handed over whole (`err`)
// is cut by the logger to what is ours: PostgREST's and Storage's already were, now Auth's (its name, code and status) too.
// The REAL logger writing real lines (stderr and stdout captured), the REAL getOperationById over a store whose read fails
// in the database's words.
// =============================================================================

const DB_WORDS = ['relation operations_secret does not exist', 'Key (handle)=(Ace) already exists.', 'Perhaps you meant column xyz_secret'];
const AUTH_WORDS = 'User not found: owner@example.invalid';

vi.mock('../lib/supabaseServer.js', () => {
    const builder = () => {
        const b: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'in', 'is', 'order', 'limit', 'range', 'update', 'insert', 'upsert']) b[m] = () => b;
        const failed = { data: null, error: { code: '42P01', message: 'relation operations_secret does not exist', details: 'Key (handle)=(Ace) already exists.', hint: 'Perhaps you meant column xyz_secret' } };
        b.maybeSingle = async () => failed;
        b.single = async () => failed;
        b.then = (res: (v: unknown) => unknown) => Promise.resolve(failed).then(res);
        return b;
    };
    return {
        supabase: { from: () => builder() },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const { log, refreshLogLevel } = await import('../lib/log');
const { getOperationById } = await import('../lib/db/ops');

let lines: string[] = [];
let saved: string | undefined;
let outSpy: ReturnType<typeof vi.spyOn>;
let errSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
    lines = [];
    saved = process.env.LOG_LEVEL;
    process.env.LOG_LEVEL = 'debug';
    refreshLogLevel();
    const take = (chunk: string | Uint8Array) => { lines.push(String(chunk)); return true; };
    outSpy = vi.spyOn(process.stdout, 'write').mockImplementation(take);
    errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(take);
});
afterEach(() => {
    outSpy.mockRestore();
    errSpy.mockRestore();
    if (saved === undefined) delete process.env.LOG_LEVEL; else process.env.LOG_LEVEL = saved;
    refreshLogLevel();
});
const written = () => lines.join('');
const record = (msg: string) => lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((r) => r.msg === msg);

describe('the logger cuts another service\'s error to what is ours', () => {

    it('an Auth error under `err`: its name, code and status, never the Auth service\'s words', () => {
        const e = new AuthApiError(AUTH_WORDS, 404, 'user_not_found');
        log.warn('an Auth step failed', { err: e });
        expect(written()).not.toContain('owner@example.invalid');
        expect(record('an Auth step failed')?.err).toEqual({ name: 'AuthApiError', code: 'user_not_found', status: 404 });
    });

    it('our own Error is written as it was: name, message and stack (vacuity)', () => {
        log.warn('ours', { err: new Error('The organization could not be activated.') });
        expect(record('ours')?.err).toMatchObject({ name: 'Error', message: 'The organization could not be activated.' });
    });
});

describe('the sites that wrote another service\'s words', () => {
    it("an operation read that fails: our label and the code, never the database's words", async () => {
        await expect(getOperationById('op-1', { id: 1, organizationId: 'org-1', permissions: [] } as never)).rejects.toBeTruthy();
        expect(record('getOperationById query error')).toMatchObject({ operationId: 'op-1', code: '42P01' });
        for (const w of DB_WORDS) expect(written()).not.toContain(w);
    });
});
