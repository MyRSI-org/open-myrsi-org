import { describe, it, expect, vi, beforeEach } from 'vitest';

// The AI provider never receives an internal link code. Both sends (the subject file's AI read, generateOrgText, and the
// AAR draft) pass the whole prompt through the Discord path's cleaner (lib/wiki/textTokens.ts textForOutsiders). The v15
// dossier summary's send went with it; its half-cut case is the AI read's now.

const h = vi.hoisted(() => {
    const settings = [
        { key: 'aiConfig', value: { enabled: true, model: 'gemini-2.5-flash' } },
        { key: 'brandingConfig', value: { name: 'Org' } },
    ];
    const chain: Record<string, unknown> = {};
    Object.assign(chain, {
        select: () => chain, in: () => chain, eq: () => chain, limit: () => chain,
        then: (res: (v: { data: unknown[]; error: null }) => void) => res({ data: settings, error: null }),
    });
    const sent: string[] = [];
    const generateContent = vi.fn(async (req: { contents: string }) => {
        sent.push(req.contents);
        return { text: '{"summary":"s","lessonsLearned":"- l"}' };
    });
    return { chain, sent, generateContent };
});

vi.mock('@google/genai', () => ({ GoogleGenAI: class { models = { generateContent: h.generateContent }; } }));
vi.mock('../lib/db.js', () => ({ supabase: { from: () => h.chain } }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: vi.fn(async () => 'gemini-key') }));

import { generateOrgText, generateAARSummary } from '../lib/ai';

const UUID = '3f2a9c1e-7b4d-4e2a-9c1e-7b4d4e2a9c1e';
const LINK = `[[operation:${UUID}#n1|Operation Nightfall]]`;
const MEMBER = '[[member:42#n2|Kael Varn]]';

beforeEach(() => { h.sent.length = 0; });

describe('an internal link code never reaches the AI provider', () => {
    it('the AAR draft: description, facts and every entry', async () => {
        await generateAARSummary({
            name: 'Op', participantCount: 2, description: `Staged from ${LINK}.`, facts: `Lead ${MEMBER}.`,
            entries: [{ category: 'sustain', content: `Good comms with ${MEMBER}` }],
        }, 'org-1');
        expect(h.sent).toHaveLength(1);
        expect(h.sent[0]).not.toContain('[[');
        expect(h.sent[0]).not.toContain(UUID);
        expect(h.sent[0]).not.toContain('Kael Varn');
        expect(h.sent[0]).toContain('Staged from an operation.');
        expect(h.sent[0]).toContain('Good comms with a member');
    });

    it('the subject file\'s AI read, a code cut in half by a field limit included', async () => {
        // A record line keeps a set number of characters: the second code is cut mid-way.
        const prompt = `Record 1: Seen near ${LINK}\nRecord 2: Asked for ${LINK.slice(0, 30)}`;
        await generateOrgText('org-1', prompt);
        expect(h.sent).toHaveLength(1);
        expect(h.sent[0]).not.toContain('[[');
        expect(h.sent[0]).not.toContain(UUID.slice(0, 8));
        expect(h.sent[0]).toContain('Seen near an operation');
    });
});
