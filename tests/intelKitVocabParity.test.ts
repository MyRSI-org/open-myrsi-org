// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONFIDENCE_STEPS, STANDING_KEYS, confidenceWord, standingWord } from '../components/shared/ui/surface/intelMeasure';

// =============================================================================
// The kit's word keys must equal the server's. StandingMark and ConfidencePips read a value they do not know as "Not
// checked", so a key that differs from the schema's by one spelling (`single` against `single_source`) would silently draw
// "Not checked" for every subject at that step. lib/intelVocab.ts is the server's list; it lands in a sibling lane, so this
// test holds the two equal from the moment the files meet. Until the file exists only the kit's own shape is held.
// =============================================================================

const VOCAB = resolve(__dirname, '../lib/intelVocab.ts');

/** Every exported list of strings in a module (its arrays), by the export's name. */
function stringLists(mod: Record<string, unknown>): Array<{ name: string; values: string[] }> {
    const out: Array<{ name: string; values: string[] }> = [];
    for (const [name, v] of Object.entries(mod)) {
        if (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string')) out.push({ name, values: v as string[] });
    }
    return out;
}

describe('the kit\'s words', () => {
    it('six threat words and four confidence steps, each a word of its own (never "Not checked")', () => {
        expect(STANDING_KEYS).toHaveLength(6);
        expect(new Set(STANDING_KEYS).size).toBe(6);
        expect(CONFIDENCE_STEPS).toHaveLength(4);
        for (const k of STANDING_KEYS) expect(standingWord(k), k).not.toBe('Not checked');
        for (const c of CONFIDENCE_STEPS) expect(confidenceWord(c), c).not.toBe('Not checked');
    });

    it('equal the server\'s lists in lib/intelVocab.ts, once that file is here', async () => {
        if (!existsSync(VOCAB)) return;
        const mod = await import(/* @vite-ignore */ pathToFileURL(VOCAB).href) as Record<string, unknown>;
        const lists = stringLists(mod);
        const standing = lists.filter((l) => l.values.includes('hostile'));
        const confidence = lists.filter((l) => l.values.includes('corroborated'));
        expect(standing.length, 'lib/intelVocab.ts exports no list holding the threat words').toBeGreaterThan(0);
        expect(confidence.length, 'lib/intelVocab.ts exports no list holding the confidence steps').toBeGreaterThan(0);
        // At least one list is exactly the kit's (a list that also holds more words, an override or a sentinel, is not judged).
        const same = (values: readonly string[], kit: readonly string[]) => values.length === kit.length && kit.every((k) => values.includes(k));
        expect(standing.some((l) => same(l.values, STANDING_KEYS)), standing.map((l) => `${l.name}: ${l.values.join(',')}`).join(' | ')).toBe(true);
        // A server list may carry "none" (nothing on file) beside the four steps; the kit reads "none" as No record.
        expect(confidence.some((l) => same(l.values.filter((v) => v !== 'none'), CONFIDENCE_STEPS)), confidence.map((l) => `${l.name}: ${l.values.join(',')}`).join(' | ')).toBe(true);
    });
});
