import { describe, it, expect } from 'vitest';
import { normalizeClassificationLevel } from '../lib/db/actorClearance';

// =============================================================================
// =============================================================================
// This expression existed inline in four places — assertCanClassify and the three
// write paths — and createIntelReport VALIDATED the normalised value while PERSISTING
// the raw one. The two were not the same number.
describe('classification level normalisation', () => {
    it('floors a fractional level, which the validator always did and the write did not', () => {
        // `2.7` validated as 2 and stored 2.7. int4in rejects it, so it failed safe —
        // but as a 500 carrying a Postgrest message, not a clean denial.
        expect(normalizeClassificationLevel(2.7)).toBe(2);
        expect(normalizeClassificationLevel(0.9)).toBe(0);
    });

    it('clamps a negative level to 0', () => {
        // Worse than harmless before: `-1` validated to 0, which takes
        // assertCanClassify's "level 0 and no markers is always allowed" early return —
        // declassification, deliberately unguarded — and then persisted -1.
        expect(normalizeClassificationLevel(-1)).toBe(0);
        expect(normalizeClassificationLevel(-99.5)).toBe(0);
    });

    it('treats junk as 0 rather than NaN', () => {
        for (const v of [null, undefined, '', 'abc', {}, [], NaN]) {
            expect(normalizeClassificationLevel(v)).toBe(0);
        }
    });

    it('passes an ordinary level through unchanged', () => {
        for (const n of [0, 1, 2, 5, 99]) expect(normalizeClassificationLevel(n)).toBe(n);
    });

    it('accepts a numeric STRING, which is what a JSON payload often carries', () => {
        expect(normalizeClassificationLevel('3')).toBe(3);
        expect(normalizeClassificationLevel('3.9')).toBe(3);
    });
});
