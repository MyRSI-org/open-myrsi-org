import { describe, it, expect } from 'vitest';
import {
    GEMINI_MODELS, DEFAULT_GEMINI_MODEL, DEFAULT_GEMINI_MODEL_NAME,
    isSupportedGeminiModel, legacyGeminiModels, migratedGeminiModel, resolveGeminiModel,
} from '../lib/geminiModels';

// lib/geminiModels.ts is the allowlist between an admin's saved model choice and the request path
// the Gemini SDK builds (unencoded, with the org's key). These pin the list, the default, the
// migrations, and that nothing outside the list can come out of resolveGeminiModel().

const LISTED = ['gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-4-neon'];

// Written out in full so any change to a migration is a deliberate edit here too.
const MIGRATIONS: Array<[string, string]> = [
    ['gemini-1.5-flash', 'gemini-3.5-flash-lite'],
    ['gemini-1.5-pro', 'gemini-3.8-flash'],
    ['gemini-2.0-flash', 'gemini-3.5-flash-lite'],
    ['gemini-2.0-flash-lite', 'gemini-3.5-flash-lite'],
    ['gemini-flash-latest', 'gemini-3.5-flash-lite'],
    ['gemini-2.5-flash', 'gemini-3.5-flash-lite'],
    ['gemini-2.5-flash-lite', 'gemini-3.5-flash-lite'],
    ['gemini-2.5-pro', 'gemini-3.8-flash'],
];

// Strings that, passed to the SDK as a model, would change the request path or query.
const HOSTILE = [
    '%2e%2e/batches/abc:cancel#',
    'models/%2E%2E/cachedContents#',
    '.%2e/.%2e/v1/models/gemini-3.5-flash-lite#',
    'gemini-3.5-flash-lite:countTokens#',
    'gemini-3.5-flash-lite#frag',
    '{api_version}',
    'models/gemini-3.5-flash-lite',
    'tunedModels/x',
    'gemini-3.5-flash-lite\n',
    ' gemini-3.5-flash-lite',
    'GEMINI-3.5-FLASH-LITE',
];

// Keys a plain-object lookup would find on Object.prototype.
const PROTOTYPE_KEYS = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf'];

describe('the model catalogue', () => {
    it('lists exactly the expected ids, default first', () => {
        expect(GEMINI_MODELS.map((m) => m.id)).toEqual(LISTED);
        expect(DEFAULT_GEMINI_MODEL).toBe('gemini-3.5-flash-lite');
        expect(GEMINI_MODELS[0].id).toBe(DEFAULT_GEMINI_MODEL);
        expect(DEFAULT_GEMINI_MODEL_NAME).toBe('Gemini 3.5 Flash-Lite');
    });

    it('every id is a plain model code that cannot reshape a request path', () => {
        for (const m of GEMINI_MODELS) {
            expect(m.id).toMatch(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/);
            expect(m.name.length).toBeGreaterThan(0);
            expect(m.note.length).toBeGreaterThan(0);
        }
    });

    it('every migration lands on a listed model, and no listed id is itself migrated', () => {
        // The module's own map, so an entry added there without a listed target fails here.
        expect(legacyGeminiModels()).toEqual(MIGRATIONS);
        for (const [from, to] of legacyGeminiModels()) {
            expect(isSupportedGeminiModel(to)).toBe(true);
            expect(isSupportedGeminiModel(from)).toBe(false);
        }
        for (const [from, to] of MIGRATIONS) {
            expect(LISTED).toContain(to);
            expect(LISTED).not.toContain(from);
        }
        for (const id of LISTED) expect(migratedGeminiModel(id)).toBeUndefined();
    });
});

describe('isSupportedGeminiModel', () => {
    it.each(LISTED)('accepts the listed id %s', (id) => {
        expect(isSupportedGeminiModel(id)).toBe(true);
    });

    it.each([...MIGRATIONS.map(([from]) => from), ...HOSTILE, ...PROTOTYPE_KEYS, ''])('refuses %j', (id) => {
        expect(isSupportedGeminiModel(id)).toBe(false);
    });

    it.each([undefined, null, 42, true, {}, ['gemini-3.5-flash-lite']])('refuses the non-string %j', (id) => {
        expect(isSupportedGeminiModel(id)).toBe(false);
    });
});

describe('migratedGeminiModel', () => {
    it.each(MIGRATIONS)('moves %s to %s', (from, to) => {
        expect(migratedGeminiModel(from)).toBe(to);
    });

    it.each([...HOSTILE, ...PROTOTYPE_KEYS, '', 'gemini-9-unknown'])('has no migration for %j', (id) => {
        expect(migratedGeminiModel(id)).toBeUndefined();
    });

    it('has no migration for a non-string', () => {
        expect(migratedGeminiModel(undefined)).toBeUndefined();
        expect(migratedGeminiModel({ toString: () => 'gemini-2.5-flash' })).toBeUndefined();
    });
});

describe('resolveGeminiModel', () => {
    it.each(LISTED)('keeps the listed id %s', (id) => {
        expect(resolveGeminiModel(id)).toBe(id);
    });

    it.each(MIGRATIONS)('migrates %s to %s', (from, to) => {
        expect(resolveGeminiModel(from)).toBe(to);
    });

    it.each([undefined, null, '', 42, {}, 'gemini-9-unknown', ...HOSTILE, ...PROTOTYPE_KEYS])('falls back to the default for %j', (saved) => {
        expect(resolveGeminiModel(saved)).toBe(DEFAULT_GEMINI_MODEL);
    });

    it('never returns an id outside the list', () => {
        const inputs: unknown[] = [...LISTED, ...MIGRATIONS.map(([from]) => from), ...HOSTILE, ...PROTOTYPE_KEYS, undefined, null, '', 7];
        for (const saved of inputs) expect(LISTED).toContain(resolveGeminiModel(saved));
    });
});
