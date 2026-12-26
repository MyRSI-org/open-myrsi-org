import { describe, it, expect } from 'vitest';
import { arrayLiteral, sanitizeOrSearchTerm } from '../lib/pgrest';
import { parseArrayLiteral } from './helpers/arrayLiteral';

// Pins the search-term sanitizer used wherever a free-text term is interpolated into a
// PostgREST .or() filter string (locations / quartermaster / warehouse catalog search). The
// hazard: an .or() argument is a RAW string, so a comma or `col.op.val` fragment in the term
// injects extra disjuncts (e.g. flipping a visibility filter). The sanitizer strips to an
// allowlist so no metacharacter survives. A text array for `.contains()`: each element reads
// back as itself, whatever it holds.
describe('arrayLiteral', () => {
    it('reads back as the same elements: separators, braces, quotes, backslashes, spaces, the word NULL, nothing at all', () => {
        for (const values of [['a'], ['a,b', 'c'], ['{x}', '}'], ['say "hi"', 'back\\slash'], ['null', 'NULL'], ['', ' padded '], []]) {
            expect(parseArrayLiteral(arrayLiteral(values)), JSON.stringify(values)).toEqual(values);
        }
        // What an unquoted join would have been read as.
        expect(parseArrayLiteral('{a,b}')).toEqual(['a', 'b']);
        expect(parseArrayLiteral('{NULL}')).toEqual([null]);
    });
});

describe('sanitizeOrSearchTerm', () => {
    it('strips the .or() metacharacters ( , . ( ) % ) that enable disjunct injection', () => {
        const evil = 'x%,is_hidden.eq.false,name.ilike.%y';
        const safe = sanitizeOrSearchTerm(evil);
        expect(safe).not.toMatch(/[,().%]/);
        expect(safe).toBe('xis_hiddeneqfalsenameilikey');
    });

    it('keeps the allowlisted set (alnum, space, underscore, hyphen) and trims', () => {
        expect(sanitizeOrSearchTerm('  Hornet F7C-M _v2  ')).toBe('Hornet F7C-M _v2');
    });

    it('length-caps to 100 chars by default', () => {
        expect(sanitizeOrSearchTerm('a'.repeat(500))).toHaveLength(100);
    });

    it('returns empty string for all-metacharacter or nullish input (caller skips the .or())', () => {
        expect(sanitizeOrSearchTerm('(),.%')).toBe('');
        expect(sanitizeOrSearchTerm(null)).toBe('');
        expect(sanitizeOrSearchTerm(undefined)).toBe('');
    });
});
