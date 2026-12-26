// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { buildNameIndex, foldCatalogueName, matchOne } from '../lib/catalogueMatch';

// =============================================================================
// The one name-match rule (lib/catalogueMatch.ts): NFC → trim → lower case, nothing else; a row
// answers to its name and its nickname, once; exactly one row is a match.
// =============================================================================

describe('foldCatalogueName — NFC, trim, lower case, and nothing else', () => {
    it('folds case and the whitespace around a name', () => {
        expect(foldCatalogueName('  Area18 \t')).toBe('area18');
        expect(foldCatalogueName('GRIM HEX')).toBe('grim hex');
    });

    it('composes before comparing: a decomposed accent folds to the composed one', () => {
        const decomposed = 'Café';
        const composed = 'Café';
        expect(decomposed).not.toBe(composed);
        expect(foldCatalogueName(decomposed)).toBe(foldCatalogueName(composed));
    });

    it('collapses no inner whitespace and strips no punctuation', () => {
        expect(foldCatalogueName('Area 18')).not.toBe(foldCatalogueName('Area18'));
        expect(foldCatalogueName('Grim  HEX')).toBe('grim  hex');
        expect(foldCatalogueName('Grim-HEX')).not.toBe(foldCatalogueName('Grim HEX'));
        expect(foldCatalogueName("Kareah's")).toBe("kareah's");
    });

    it('anything that is not a string folds to the empty key', () => {
        for (const v of [null, undefined, 42, {}, ['Area18']]) expect(foldCatalogueName(v)).toBe('');
    });
});

describe('buildNameIndex + matchOne', () => {
    const catalogue = [
        { id: 10, name: 'Area18', nickname: null },
        { id: 11, name: 'Port Olisar', nickname: 'Olisar' },
        { id: 12, name: 'Lorville', nickname: 'Lorville' },
        { id: 13, name: 'Everus Harbor', nickname: null },
        { id: 14, name: 'everus harbor', nickname: null },
        { id: 15, name: 'Seraphim Station', nickname: 'Everus Harbor' },
        { id: 16, name: 'Baijini Point', nickname: '   ' },
    ];
    const index = buildNameIndex(catalogue);

    it('one row answers ⇒ one, by name or by nickname, whatever the case and outer whitespace', () => {
        expect(matchOne(index, 'Area18')).toEqual({ kind: 'one', id: 10 });
        expect(matchOne(index, '  AREA18 ')).toEqual({ kind: 'one', id: 10 });
        expect(matchOne(index, 'olisar')).toEqual({ kind: 'one', id: 11 });
        expect(matchOne(index, 'Port Olisar')).toEqual({ kind: 'one', id: 11 });
    });

    it('one row hit through both its name and its nickname counts once', () => {
        expect(matchOne(index, 'lorville')).toEqual({ kind: 'one', id: 12 });
    });

    it('two rows ⇒ many (names differing only in case, or one row\'s nickname equal to another\'s name), ids ascending', () => {
        expect(matchOne(index, 'Everus Harbor')).toEqual({ kind: 'many', ids: [13, 14, 15] });
    });

    it('no row ⇒ none; a blank or non-string name ⇒ none, even beside a blank nickname', () => {
        expect(matchOne(index, 'Main Hangar')).toEqual({ kind: 'none' });
        expect(matchOne(index, 'Area 18')).toEqual({ kind: 'none' });
        expect(matchOne(index, '')).toEqual({ kind: 'none' });
        expect(matchOne(index, '   ')).toEqual({ kind: 'none' });
        expect(matchOne(index, null)).toEqual({ kind: 'none' });
        expect(index.has('')).toBe(false);
        // Even against an index that carries an empty key, a blank name is not a match.
        expect(matchOne(new Map([['', [1]]]), '  ')).toEqual({ kind: 'none' });
    });

    it('a row whose id cannot be linked to is left out of the index', () => {
        const odd = buildNameIndex([
            { id: 0, name: 'Zero' },
            { id: -3, name: 'Negative' },
            { id: 1.5, name: 'Fraction' },
            { id: Number.NaN, name: 'Nan' },
            { id: 7, name: 'Seven' },
        ]);
        expect([...odd.keys()]).toEqual(['seven']);
    });

    it('rows without a nickname field index by name alone (the commodity catalogue)', () => {
        const commodities = buildNameIndex([{ id: 1, name: 'Agricium' }, { id: 2, name: 'Laranite' }]);
        expect(matchOne(commodities, 'agricium')).toEqual({ kind: 'one', id: 1 });
    });
});
