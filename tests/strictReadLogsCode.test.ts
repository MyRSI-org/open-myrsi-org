import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// A failed strict read logs PostgREST's error code alone, never its message, details or hint (they can hold row values, SQL and
// constraint names: another service's words reach no log), and the caller still gets our generic words. The REAL
// handleSupabaseError, the REAL feature reads beside it (hasFeature, getOrgFeatures, isGovernmentEnabled) and the REAL logger
// writing its lines; only the database's answers are stood in.
// =============================================================================

const DB_WORDS = {
    code: '23505',
    message: 'duplicate key value violates unique constraint "users_handle_key" for handle secret-handle',
    details: 'Key (handle)=(secret-handle) already exists.',
    hint: 'Check row 4242 in public.users',
};
const LEAKS = ['duplicate key', 'users_handle_key', 'secret-handle', 'Key (handle)', 'row 4242', 'public.users'];
/** postgrest-js's own shape: an Error subclass whose message, details and hint are the database's words. */
class PostgrestError extends Error {
    code: string; details: string; hint: string;
    constructor(e: typeof DB_WORDS) { super(e.message); this.name = 'PostgrestError'; this.code = e.code; this.details = e.details; this.hint = e.hint; }
}

const h = vi.hoisted(() => ({ error: null as unknown }));

vi.mock('../lib/supabaseServer.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/supabaseServer')>();
    const from = () => {
        const q: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'in', 'is', 'order', 'limit']) q[m] = () => q;
        q.maybeSingle = async () => ({ data: null, error: h.error });
        q.single = async () => ({ data: null, error: h.error });
        q.then = (ok: (v: unknown) => unknown) => ok({ data: null, error: h.error });
        return q;
    };
    return { ...actual, supabase: { from } };
});

const { handleSupabaseError } = await import('../lib/supabaseServer');
const { hasFeature, getOrgFeatures, isGovernmentEnabled } = await import('../lib/db/common');
const { log, refreshLogLevel } = await import('../lib/log');

let written: string[] = [];
const priorLevel = process.env.LOG_LEVEL;

beforeEach(() => {
    written = [];
    h.error = { ...DB_WORDS };
    process.env.LOG_LEVEL = 'debug';
    refreshLogLevel();
    const capture = ((chunk: unknown) => { written.push(String(chunk)); return true; }) as typeof process.stderr.write;
    vi.spyOn(process.stderr, 'write').mockImplementation(capture);
    vi.spyOn(process.stdout, 'write').mockImplementation(capture);
});
afterEach(() => {
    vi.restoreAllMocks();
    if (priorLevel === undefined) delete process.env.LOG_LEVEL; else process.env.LOG_LEVEL = priorLevel;
    refreshLogLevel();
});

const logged = () => written.join('');
const expectNoDbWords = () => {
    for (const leak of LEAKS) expect(logged(), leak).not.toContain(leak);
};

describe('A failed strict read logs the code alone', () => {
    it.each([['a plain error object', () => ({ ...DB_WORDS })], ['a PostgrestError', () => new PostgrestError(DB_WORDS)]])(
        'handleSupabaseError (%s): the line carries our words and the code; the caller gets our words alone', (_shape, make) => {
            expect(() => handleSupabaseError({ error: make(), message: 'Failed to save the member' })).toThrow(new Error('Failed to save the member'));
            expect(logged()).toContain('Failed to save the member');
            expect(logged()).toContain('"code":"23505"');
            expectNoDbWords();
        });

    it('the feature reads beside it log the code alone too', async () => {
        const org = '00000000-0000-4000-8000-0000000000ab';
        expect(await hasFeature(org, 'finances' as never)).toBe(false);
        expect(await getOrgFeatures(org)).toBeNull();
        expect(await isGovernmentEnabled(org)).toBe(false);
        expect(logged()).toContain('"code":"23505"');
        expectNoDbWords();
    });

    it('a raw PostgREST error handed to the logger whole, plain or a PostgrestError, is reduced to its name and code', () => {
        log.error('a read failed', { err: { ...DB_WORDS, name: 'PostgrestError' } });
        log.error('a read failed', { err: new PostgrestError(DB_WORDS) });
        expect(logged().match(/"code":"23505"/g)).toHaveLength(2);
        expectNoDbWords();
    });

    it('an Error of our own keeps its words: only the database words are held back', () => {
        log.error('a write failed', { err: new Error('The seat is taken.') });
        expect(logged()).toContain('The seat is taken.');
    });
});
