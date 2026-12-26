import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

// lib/ai.ts generateOrgText: one text answer on the ORG's own AI settings and key, bounded by the timeout, and every
// way it gives no text a refusal in words.

const h = vi.hoisted(() => ({
    settings: [] as Array<{ key: string; value: unknown }>,
    settingsError: null as null | { message: string },
    key: 'org-gemini-key' as string | null,
    keyCalls: [] as Array<[unknown, unknown]>,
    built: [] as string[],
    versions: [] as unknown[],
    generateContent: vi.fn(),
}));

vi.mock('@google/genai', () => ({
    GoogleGenAI: class { constructor(opts: { apiKey: string; apiVersion?: string }) { h.built.push(opts.apiKey); h.versions.push(opts.apiVersion); } models = { generateContent: h.generateContent }; },
}));
vi.mock('../lib/db.js', () => {
    const chain: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in', 'limit']) chain[m] = () => chain;
    chain.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: h.settingsError ? null : h.settings, error: h.settingsError }).then(res);
    return { supabase: { from: () => chain } };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: vi.fn(async (org: unknown, key: unknown) => { h.keyCalls.push([org, key]); return h.key; }),
}));

const { generateOrgText, generateAARSummary, AiCallFailure } = await import('../lib/ai');

const ORG = 'org-1';
beforeEach(() => {
    h.settings = [{ key: 'aiConfig', value: { enabled: true, model: 'gemini-2.0-flash' } }];
    h.settingsError = null;
    h.key = 'org-gemini-key';
    h.keyCalls = [];
    h.built = [];
    h.versions = [];
    h.generateContent.mockReset();
});
afterEach(() => { vi.useRealTimers(); });

const failure = async (p: Promise<unknown>): Promise<InstanceType<typeof AiCallFailure>> => {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(AiCallFailure);
    return err as InstanceType<typeof AiCallFailure>;
};

describe('generateOrgText', () => {
    it('answers on the org\'s own key and model (a retired name moved on); the key is asked for THIS org only', async () => {
        h.generateContent.mockResolvedValue({ text: '  A read.  ' });
        await expect(generateOrgText(ORG, 'prompt')).resolves.toEqual({ text: 'A read.', model: 'gemini-3.5-flash-lite' });
        expect(h.keyCalls).toEqual([[ORG, 'GEMINI_API_KEY']]);
        expect(h.built).toEqual(['org-gemini-key']);
        expect(h.generateContent).toHaveBeenCalledWith({ model: 'gemini-3.5-flash-lite', contents: 'prompt' });
    });

    it('both calls are made on v1beta, named in code: @google/genai 3 defaults to v1 and reads GOOGLE_GENAI_API_VERSION, and the named version wins over both', async () => {
        h.generateContent.mockResolvedValue({ text: JSON.stringify({ summary: 's', lessonsLearned: '- l' }) });
        await generateOrgText(ORG, 'prompt');
        await generateAARSummary({ name: 'Op', participantCount: 1, entries: [] }, ORG);
        expect(h.built).toEqual(['org-gemini-key', 'org-gemini-key']);
        expect(h.versions).toEqual(['v1beta', 'v1beta']);
    });

    it('refuses with no org at all (never a platform key)', async () => {
        await expect(generateOrgText('', 'p')).rejects.toThrow(/organizationId is required/);
        expect(h.keyCalls).toEqual([]);
    });

    it('AI off, or no settings: "off" in words, and no call', async () => {
        h.settings = [{ key: 'aiConfig', value: { enabled: false } }];
        const off = await failure(generateOrgText(ORG, 'p'));
        expect(off.kind).toBe('off');
        expect(off.message).toMatch(/^AI is turned off for this organisation\./);
        h.settings = [];
        expect((await failure(generateOrgText(ORG, 'p'))).kind).toBe('off');
        expect(h.built).toEqual([]);
    });

    it('a settings read that failed is said, never read as off', async () => {
        h.settingsError = { message: 'boom' };
        const f = await failure(generateOrgText(ORG, 'p'));
        expect(f.kind).toBe('config');
        expect(f.message).toBe('The AI settings could not be read. Try again.');
    });

    it('no key: "no_key" in words, and no call', async () => {
        h.key = null;
        const f = await failure(generateOrgText(ORG, 'p'));
        expect(f.kind).toBe('no_key');
        expect(f.message).toBe('This organisation has no AI key. An admin adds one in the Admin console, under Connections.');
        expect(h.built).toEqual([]);
    });

    it('a call that never answers is cut at the timeout and said', async () => {
        vi.useFakeTimers();
        h.generateContent.mockReturnValue(new Promise(() => { /* never */ }));
        const p = generateOrgText(ORG, 'p').then(() => null, (e: unknown) => e);
        await vi.advanceTimersByTimeAsync(91_000);
        const f = await p as InstanceType<typeof AiCallFailure>;
        expect(f).toBeInstanceOf(AiCallFailure);
        expect(f.kind).toBe('timeout');
        expect(f.message).toBe('The AI took too long to answer. Try again shortly.');
    });

    it('a refusal (no text, a safety finish or a blocked prompt) is "declined"; an empty answer otherwise is "failed"', async () => {
        h.generateContent.mockResolvedValue({ text: undefined, candidates: [{ finishReason: 'SAFETY' }] });
        expect((await failure(generateOrgText(ORG, 'p'))).kind).toBe('declined');
        h.generateContent.mockResolvedValue({ text: '', promptFeedback: { blockReason: 'OTHER' } });
        const declined = await failure(generateOrgText(ORG, 'p'));
        expect(declined.message).toBe('The AI declined to write this read.');
        h.generateContent.mockResolvedValue({ text: '   ', candidates: [{ finishReason: 'STOP' }] });
        const empty = await failure(generateOrgText(ORG, 'p'));
        expect(empty.kind).toBe('failed');
        expect(empty.message).toBe('The AI gave no answer. Try again in a moment.');
    });

    it('a project not set up for the model (FAILED_PRECONDITION: region or billing) says so and where the key is', async () => {
        h.generateContent.mockRejectedValueOnce(Object.assign(
            new Error('{"error":{"code":400,"message":"User location is not supported for the API use raw.","status":"FAILED_PRECONDITION"}}'), { status: 400 }));
        const f = await failure(generateOrgText(ORG, 'p'));
        expect(f.kind).toBe('setup');
        expect(f.message).toBe('This organisation\'s AI key is for a project that is not set up for this (its region or billing). An admin checks the key in the Admin console, under Connections.');
    });

    it('the provider\'s errors in words, never its raw text', async () => {
        for (const [err, kind] of [
            [Object.assign(new Error('RESOURCE_EXHAUSTED raw'), { status: 429 }), 'quota'],
            [Object.assign(new Error('UNAVAILABLE raw'), { status: 503 }), 'busy'],
            [Object.assign(new Error('NOT_FOUND raw'), { status: 404 }), 'model'],
            [Object.assign(new Error('API_KEY_INVALID raw'), { status: 400 }), 'key'],
            [new Error('something raw'), 'failed'],
        ] as const) {
            h.generateContent.mockRejectedValueOnce(err);
            const f = await failure(generateOrgText(ORG, 'p'));
            expect(f.kind).toBe(kind);
            expect(f.message).not.toContain('raw');
        }
    });

    it('internal link codes never reach the provider (promptForProvider at the send)', async () => {
        h.generateContent.mockResolvedValue({ text: 'ok' });
        await generateOrgText(ORG, 'Seen near [[operation:5ab1ec70-0000-4000-8000-000000000001#n1|Secret Name]] now');
        const sent = (h.generateContent.mock.calls[0][0] as { contents: string }).contents;
        expect(sent).not.toContain('5ab1ec70');
        expect(sent).not.toContain('Secret Name');
    });
});
