import { describe, it, expect } from 'vitest';
import { relativeLuminance, contrastRatio, passes, nearestPassingShade, AA_BODY } from '../lib/a11y';

describe('contrast', () => {
    it('luminance: black=0, white=1', () => {
        expect(relativeLuminance('#000000')).toBeCloseTo(0, 5);
        expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 5);
    });
    it('ratio: black on white = 21; white on white = 1', () => {
        expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 1);
        expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
    });
    it('AA body boundary (~4.5): #767676/#fff passes, #777777/#fff fails', () => {
        expect(passes('#767676', '#ffffff', AA_BODY)).toBe(true);
        expect(passes('#777777', '#ffffff', AA_BODY)).toBe(false);
    });
    it('invalid input → luminance 0 (fails safe, never throws)', () => {
        expect(relativeLuminance('red;}body{}')).toBe(0);
    });
});

describe('nearestPassingShade', () => {
    it('returns the input unchanged when it already passes', () => {
        expect(nearestPassingShade('#000000', '#ffffff')).toBe('#000000');
    });
    it('darkens a low-contrast fg on a light bg until it passes', () => {
        const fixed = nearestPassingShade('#9ca3af', '#ffffff');
        expect(passes(fixed, '#ffffff', AA_BODY)).toBe(true);
    });
    it('lightens a low-contrast fg on a dark bg until it passes', () => {
        const fixed = nearestPassingShade('#334155', '#0f172a');
        expect(passes(fixed, '#0f172a', AA_BODY)).toBe(true);
    });
    it('returns a canonical #rrggbb', () => {
        expect(nearestPassingShade('#9ca3af', '#ffffff')).toMatch(/^#[0-9a-f]{6}$/);
    });
});
