import { describe, it, expect } from 'vitest';
import { noteIsServed, notePress } from '../lib/notePress';

// A painted note is not drawn while the served entries already hold it (the two screens are tests/clientThread.test.tsx and
// tests/requestDetail.test.tsx; the sequence over the providers tests/actsSettle.test.tsx).

describe('a note pressed over the author\'s own entries', () => {
    it('is served once one more of them reads the same than at the press', () => {
        const press = notePress('Fuel low', ['Fuel low', null, undefined, 'Other']);
        expect(press).toEqual({ words: 'Fuel low', before: 1 });
        expect(noteIsServed(press, ['Fuel low', null])).toBe(false);
        expect(noteIsServed(press, ['Other', 'More'])).toBe(false);
        expect(noteIsServed(press, ['Fuel low', 'Fuel low'])).toBe(true);
    });

    it('reads as the server files it: no tags, no control characters, trimmed', () => {
        const press = notePress(' Fuel <b>low</b>\u0007 ', []);
        expect(press.words).toBe('Fuel low');
        expect(noteIsServed(press, ['Fuel low'])).toBe(true);
        expect(noteIsServed(press, [' Fuel <b>low</b>\u0007 '])).toBe(false);
    });

    it('the same words still painted from an earlier press are one entry more', () => {
        const first = notePress('Fuel low', []);
        const second = notePress('Fuel low', [], first);
        expect(noteIsServed(second, ['Fuel low'])).toBe(false);
        expect(noteIsServed(second, ['Fuel low', 'Fuel low'])).toBe(true);
        expect(notePress('Other', [], first).before).toBe(0);
        expect(notePress('Fuel low', [], null).before).toBe(0);
    });
});
