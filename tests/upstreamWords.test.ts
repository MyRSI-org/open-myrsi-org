// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// What another company's server says in its own words stops at our door. The AI draft's failure and a catalogue read's failure are said
// in our words, to the caller and in the log; a machine word we know the shape of is all that is kept. (Discord: discordRefusals.)
// =============================================================================

const h = vi.hoisted(() => {
    const settings = [{ key: 'aiConfig', value: { enabled: true, model: 'gemini-2.5-flash' } }, { key: 'brandingConfig', value: { name: 'Org' } }];
    const chain: Record<string, unknown> = {};
    for (const m of ['select', 'in', 'eq']) chain[m] = () => chain;
    chain.then = (ok: (v: unknown) => unknown) => ok({ data: settings, error: null });
    const lines: unknown[] = [];
    const take = (level: string) => (msg: string, fields?: unknown) => { lines.push({ level, msg, fields }); };
    const log: Record<string, unknown> = { debug: take('debug'), info: take('info'), warn: take('warn'), error: take('error') };
    log.child = () => log;
    return { chain, log, lines, generate: null as unknown as () => Promise<unknown> };
});
vi.mock('@google/genai', () => ({ GoogleGenAI: class { models = { generateContent: () => h.generate() }; } }));
vi.mock('../lib/db.js', () => ({ supabase: { from: () => h.chain } }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => 'gemini-key' }));
vi.mock('../lib/log.js', () => ({ log: h.log }));

const { generateAARSummary } = await import('../lib/ai');
const { fetchUexCategories, fetchUexCommodities } = await import('../lib/db/uex');

const WORDS = 'The key AIzaSyExample was refused for prompt: secret plan';
const op = { name: 'Op', participantCount: 0, entries: [] } as unknown as Parameters<typeof generateAARSummary>[0];
const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
const printed = () => JSON.stringify(spies.map((s) => s.mock.calls));

beforeEach(() => { h.lines.length = 0; for (const s of spies) s.mockClear(); process.env.UEX_API_KEY = 'uex-key'; process.env.UEX_REQUEST_DELAY_MS = '0'; });
afterEach(() => { vi.unstubAllGlobals(); delete process.env.UEX_API_KEY; delete process.env.UEX_REQUEST_DELAY_MS; });

describe('the AI draft', () => {
    it.each<[string, unknown]>([
        ['a plain error', new Error(WORDS)],
        ['an error object in its message', new Error(JSON.stringify({ error: { message: WORDS, status: 'FAILED_PRECONDITION' } }))],
        ['a status that is words', Object.assign(new Error(WORDS), { status: WORDS })],
        ['a thrown string', WORDS],
        ['no answer', null],
    ])('%s: our words to the caller, none of theirs in the log or on the console', async (_name, failure) => {
        h.generate = async () => { if (failure === null) return { text: '' }; throw failure; };
        const said = await generateAARSummary(op, 'org-1').then(() => 'drafted', (e: Error) => e.message);
        expect(said).toBe('The AI could not write the draft. Try again shortly.');
        expect(JSON.stringify(h.lines) + printed()).not.toMatch(/AIzaSy|secret plan/);
        expect(h.lines).toEqual([{ level: 'warn', msg: 'the AI draft failed', fields: { organizationId: 'org-1', status: null, code: expect.toSatisfy((c) => c === null || c === 'FAILED_PRECONDITION') } }]);
    });

    it('the faults it knows are still named, with what to do', async () => {
        for (const [failure, words] of [
            [Object.assign(new Error(WORDS), { status: 503 }), /overloaded/], [Object.assign(new Error(WORDS), { status: 429 }), /quota exceeded/],
            [Object.assign(new Error(WORDS), { status: 404 }), /was not found/], [Object.assign(new Error(WORDS), { status: 403 }), /does not have permission/],
        ] as const) {
            h.generate = async () => { throw failure; };
            const said = await generateAARSummary(op, 'org-1').then(() => 'drafted', (e: Error) => e.message);
            expect(said).toMatch(words);
            expect(said + JSON.stringify(h.lines) + printed()).not.toMatch(/AIzaSy|secret plan/);
        }
        expect(h.lines.at(-1)).toMatchObject({ fields: { status: 403, code: null } });
    });
});

describe('a catalogue read', () => {
    const answer = (body: string, status = 200) => vi.stubGlobal('fetch', async () => new Response(body, { status }));
    const said = (p: Promise<unknown>) => p.then(() => 'read', (e: Error) => e.message);
    it('refused, broken or not JSON: the path, the status and a machine word', async () => {
        answer(WORDS, 503);
        expect(await said(fetchUexCommodities())).toBe('UEX API /commodities returned 503.');
        answer(`<html>${WORDS}</html>`);
        expect(await said(fetchUexCommodities())).toBe('UEX API /commodities did not answer in JSON.');
        answer('null');
        expect(await said(fetchUexCommodities())).toBe('UEX API /commodities did not answer in JSON.');
        answer(JSON.stringify({ status: 'requests_limit_reached', message: WORDS }));
        expect(await said(fetchUexCommodities())).toBe('UEX API /commodities refused the read (requests_limit_reached).');
        for (const status of [WORDS, 7, { a: WORDS }]) {
            answer(JSON.stringify({ status, message: WORDS }));
            expect(await said(fetchUexCommodities())).toBe('UEX API /commodities refused the read (unknown).');
        }
        answer(JSON.stringify({ status: 'ok', data: [] }));
        expect(await said(fetchUexCategories(true))).toBe('read');
    });
});
