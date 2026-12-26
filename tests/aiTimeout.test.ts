import { describe, it, expect, vi, afterEach } from 'vitest';

/**
 * A hung Gemini response must not pin the request worker; the call is bounded
 * by a timeout and the catch surfaces a friendly message.
 */

const h = vi.hoisted(() => {
    const settings = [
        { key: 'aiConfig', value: { enabled: true, model: 'gemini-2.5-flash' } },
        { key: 'brandingConfig', value: { name: 'Org' } },
    ];
    const makeChain = () => {
        const chain = {
            select: () => chain,
            in: () => chain,
            eq: () => chain,
            then: (res: (v: { data: unknown[]; error: null }) => void) => res({ data: settings, error: null }),
        };
        return chain;
    };
    const generateContent = vi.fn(() => new Promise(() => { /* never resolves */ }));
    return { makeChain, generateContent };
});

vi.mock('@google/genai', () => ({
    GoogleGenAI: class { models = { generateContent: h.generateContent }; },
}));
vi.mock('../lib/db.js', () => ({
    supabase: { from: () => h.makeChain() },
}));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: vi.fn(async () => 'gemini-key'),
}));

import { generateAARSummary } from '../lib/ai';

afterEach(() => {
    vi.useRealTimers();
});

// The subject file's AI read (generateOrgText) has its own timeout case in tests/aiOrgText.test.ts; the v15 dossier
// summary's went with it.
describe('Gemini generateContent timeout', () => {
    it('generateAARSummary surfaces a timeout when the model call hangs', async () => {
        vi.useFakeTimers();
        const op = { name: 'Op', participantCount: 0, entries: [] } as unknown as Parameters<typeof generateAARSummary>[0];
        const p = generateAARSummary(op, 'org-1');
        const rejects = expect(p).rejects.toThrow(/timed out/i); // the AAR path THROWS
        await vi.advanceTimersByTimeAsync(91_000);
        await rejects;
        expect(h.generateContent).toHaveBeenCalled();
    });
});
