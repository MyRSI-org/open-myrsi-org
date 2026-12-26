import { describe, it, expect } from 'vitest';
import { classificationCaveats, classificationPart, classificationString } from '../lib/classificationString';

// =============================================================================
// The canonical classification string, "LEVEL (CAV/CAV)"; one formatter for the app's markings, the Discord card and the
// exports. Level first; caveats once each, alphabetical, slash-joined.
// =============================================================================

describe('classificationString', () => {
    it('writes the level first, then the caveats in brackets, alphabetical and joined by a slash', () => {
        expect(classificationString('Confidential', ['SEC', 'NOFORN'])).toBe('CONFIDENTIAL (NOFORN/SEC)');
        expect(classificationString('Secret', ['NOFORN'])).toBe('SECRET (NOFORN)');
    });

    it('with no caveats it is the level alone (never an empty bracket)', () => {
        expect(classificationString('Restricted')).toBe('RESTRICTED');
        expect(classificationString('Restricted', [])).toBe('RESTRICTED');
        expect(classificationString('Restricted', null)).toBe('RESTRICTED');
        expect(classificationString('Restricted', ['', '   '])).toBe('RESTRICTED');
    });

    it('the order is the caveats\' own, never the order they arrived in or the reader\'s locale', () => {
        const a = classificationString('Internal', ['rel', 'Alpha', 'noforn']);
        const b = classificationString('Internal', ['noforn', 'rel', 'Alpha']);
        expect(a).toBe('INTERNAL (ALPHA/NOFORN/REL)');
        expect(b).toBe(a);
        // Code-point order: a digit sorts before a letter, whatever the locale would say.
        expect(classificationString('L1', ['B', '2A'])).toBe('L1 (2A/B)');
    });

    it('each caveat once, however often it was sent or however it was cased', () => {
        expect(classificationString('Secret', ['noforn', 'NOFORN', ' NoForn '])).toBe('SECRET (NOFORN)');
    });

    it('collapses whitespace and keeps a framing character out of a part, so the shape always splits back the same way', () => {
        expect(classificationString('  top   secret ', ['eyes  only'])).toBe('TOP SECRET (EYES ONLY)');
        expect(classificationString('Secret (old)', ['A/B', 'C)'])).toBe('SECRET OLD (A B/C)');
        // A string written by the formatter has exactly one bracket pair and no slash outside it.
        const s = classificationString('L(5)', ['x/y', '(z)']);
        expect(s.match(/\(/g)).toHaveLength(1);
        expect(s.match(/\)/g)).toHaveLength(1);
        expect(s.slice(0, s.indexOf('('))).not.toContain('/');
    });

    it('drops control characters (a marking is one line)', () => {
        expect(classificationString('Secret\nline', ['NO\u0007FORN'])).toBe('SECRET LINE (NO FORN)');
    });

    it('a level that cleans to nothing gives nothing at all (the caller draws no marking)', () => {
        expect(classificationString('', ['NOFORN'])).toBe('');
        expect(classificationString('   ', ['NOFORN'])).toBe('');
        expect(classificationString(null, ['NOFORN'])).toBe('');
        expect(classificationString(undefined)).toBe('');
        expect(classificationString(42 as unknown, ['NOFORN'])).toBe('');
    });

    it('a caveat that is not a string is left out, never written as "[object Object]" or a number', () => {
        expect(classificationString('Secret', [{ code: 'X' }, 7, null, 'SEC'])).toBe('SECRET (SEC)');
    });
});

describe('its parts', () => {
    it('classificationPart cleans one part', () => {
        expect(classificationPart(' noforn ')).toBe('NOFORN');
        expect(classificationPart(undefined)).toBe('');
    });

    it('classificationCaveats: cleaned, each once, in code-point order; anything that is not a list is none', () => {
        expect(classificationCaveats(['sec', 'NOFORN', 'sec'])).toEqual(['NOFORN', 'SEC']);
        expect(classificationCaveats(undefined)).toEqual([]);
        expect(classificationCaveats('SEC' as unknown as string[])).toEqual([]);
    });
});
