import { describe, it, expect } from 'vitest';
import {
    parseSearchQuery, memberNamedBy, SEARCH_Q_EMPTY_WINDOW, SEARCH_Q_MAX, SEARCH_Q_NEEDS_WORDS, SEARCH_Q_NOT_TEXT, SEARCH_Q_TOO_LONG,
    SEARCH_Q_TOO_MANY, SEARCH_Q_TOO_SHORT,
} from '../lib/search/parseQuery';

// =============================================================================
// What a search was asked. Words and quoted phrases only, 2 to 80 characters, at most six terms, refused in words.
// =============================================================================

const ok = (raw: string) => {
    const p = parseSearchQuery(raw);
    if (!p.ok) throw new Error(p.problem);
    return p.query;
};
const problem = (raw: unknown) => {
    const p = parseSearchQuery(raw);
    if (p.ok) throw new Error('expected a refusal');
    return p.problem;
};

describe('words and quoted phrases', () => {
    it('words, lower case, in order; the same word twice is searched once', () => {
        const q = ok('  Kestrel   Daymar kestrel ');
        expect(q.words).toEqual(['kestrel', 'daymar']);
        expect(q.queryUsed).toBe('Kestrel Daymar');
    });
    it('a quoted phrase is one term; a quoted single word is a word; an unclosed quote reads as words', () => {
        expect(ok('"aaron halo" medic').terms).toEqual([{ text: 'aaron halo', phrase: true }, { text: 'medic', phrase: false }]);
        expect(ok('"aaron halo" medic').queryUsed).toBe('"aaron halo" medic');
        expect(ok('"medic" kit').terms).toEqual([{ text: 'medic', phrase: false }, { text: 'kit', phrase: false }]);
        expect(ok('aaron "halo').words).toEqual(['aaron', 'halo']);
    });
    it('no boolean algebra, parentheses or regex: each is a word like any other', () => {
        expect(ok('kestrel OR (medic*)').words).toEqual(['kestrel', 'or', '(medic*)']);
        expect(ok('-kestrel').words).toEqual(['-kestrel']);
    });
    it('plain words carry no token: no type, handle, window or member', () => {
        const q = ok('kestrel');
        expect([q.type, q.handle, q.since, q.before, q.involves]).toEqual([null, null, null, null, null]);
    });
});

// The four tokens. Now is 1 October 2026, 12:00 UTC (a Thursday).
const NOW = Date.UTC(2026, 9, 1, 12);
const at = (raw: string, zone = 'UTC') => {
    const p = parseSearchQuery(raw, { nowMs: NOW, zone });
    if (!p.ok) throw new Error(p.problem);
    return p.query;
};

describe('the tokens', () => {
    it('the canvas query: each token read, the phrase searched, the echo parses back to the same query', () => {
        const q = at('type:ship "aaron halo" @okonkwo since:march');
        expect(q.type).toBe('ships');
        expect(q.handle).toBe('okonkwo');
        expect(q.since).toBe('2026-03-01T00:00:00.000Z');
        expect(q.words).toEqual(['aaron halo']);
        expect(q.tokens.map((t) => [t.kind, t.value ?? t.text])).toEqual([['type', 'ships'], ['phrase', 'aaron halo'], ['handle', 'okonkwo'], ['since', '2026-03-01']]);
        expect(at(q.queryUsed)).toEqual(q);
        // The parse never resolves a member: only the server does, from the viewer's roster.
        expect(q.involves).toBeNull();
    });

    it('type: takes a word of a chip, in any case; another word is unknown and searched as words', () => {
        expect(at('TYPE:Ships kestrel').type).toBe('ships');
        expect(at('type:op kestrel').type).toBe('operations');
        const q = at('type:spaceship kestrel');
        expect([q.type, q.words]).toEqual([null, ['type:spaceship', 'kestrel']]);
        expect(q.tokens[0]).toEqual({ kind: 'unknown', text: 'type:spaceship' });
        // `constructor` is not a chip's word.
        expect(at('type:constructor kestrel').type).toBeNull();
    });

    it('a second token of a kind is unknown and searched as words, never dropped', () => {
        const q = at('type:ship type:stock @a1 @b2 since:march since:april kestrel');
        expect([q.type, q.handle, q.since]).toEqual(['ships', 'a1', '2026-03-01T00:00:00.000Z']);
        // A second handle is searched as the name without its @ (as the first is when it names nobody), shown as typed.
        expect(q.words).toEqual(['type:stock', 'b2', 'since:april', 'kestrel']);
        expect(q.tokens.filter((t) => t.kind === 'unknown').map((t) => t.text)).toEqual(['type:stock', '@b2', 'since:april']);
        // The echo parses back to the same search.
        const again = at(q.queryUsed);
        expect([again.handle, again.words]).toEqual(['a1', q.words]);
    });

    it('an unknown key, a date it cannot read and a bad handle are unknown, shown and searched as words', () => {
        const q = at('owner:kestrel since:someday @x medic');
        expect(q.words).toEqual(['owner:kestrel', 'since:someday', '@x', 'medic']);
        expect(q.tokens.map((t) => t.kind)).toEqual(['unknown', 'unknown', 'word', 'word']);
        expect([q.since, q.handle]).toEqual([null, null]);
        // A quoted token is a word: how to search for the text itself.
        const quoted = at('"type:ship" medic');
        expect([quoted.type, quoted.words]).toEqual([null, ['type:ship', 'medic']]);
        expect(at(quoted.queryUsed)).toEqual(quoted);
    });

    it("the date words, each the day it starts, in the viewer's zone", () => {
        const day = (w: string) => at(`kestrel since:${w}`).tokens.find((t) => t.kind === 'since')?.value;
        expect(day('today')).toBe('2026-10-01');
        expect(day('yesterday')).toBe('2026-09-30');
        expect(day('this week')).toBe('2026-09-28');
        expect(day('last week')).toBe('2026-09-21');
        expect(day('this month')).toBe('2026-10-01');
        expect(day('last month')).toBe('2026-09-01');
        expect(day('this year')).toBe('2026-01-01');
        expect(day('last year')).toBe('2025-01-01');
        expect(day('march')).toBe('2026-03-01');
        // A month or a day with no year is its latest one not after today.
        expect(day('december')).toBe('2025-12-01');
        expect(day('12 sep')).toBe('2026-09-12');
        expect(day('sep 12')).toBe('2026-09-12');
        expect(day('12 nov')).toBe('2025-11-12');
        expect(day('12 sep 2024')).toBe('2024-09-12');
        expect(day('march 2025')).toBe('2025-03-01');
        expect(day('2026-02-03')).toBe('2026-02-03');
        expect(day('2025')).toBe('2025-01-01');
        // The words after a date are words again.
        expect(at('since:march kestrel').words).toEqual(['kestrel']);
        expect(at('since:12 sep kestrel').words).toEqual(['kestrel']);
        // Not a real day: unknown.
        expect(at('since:2026-02-30 kestrel').since).toBeNull();
    });

    it("the day starts at midnight in the viewer's zone; an unreadable zone reads UTC", () => {
        expect(at('kestrel since:2026-03-01', 'Australia/Sydney').since).toBe('2026-02-28T13:00:00.000Z');
        expect(at('kestrel before:2026-07-01', 'Europe/London').before).toBe('2026-06-30T23:00:00.000Z');
        expect(at('kestrel since:2026-03-01', 'Not/AZone').since).toBe('2026-03-01T00:00:00.000Z');
    });

    it('where the clock springs forward at midnight the day starts at its first instant (01:00), never an hour early', () => {
        // America/Santiago, 6 September 2026: 23:59 on the 5th (-04) is followed by 01:00 on the 6th (-03).
        expect(at('kestrel since:2026-09-06', 'America/Santiago').since).toBe('2026-09-06T04:00:00.000Z');
        expect(at('kestrel before:2026-09-06', 'America/Santiago').before).toBe('2026-09-06T04:00:00.000Z');
        // The days either side start at their midnights.
        expect(at('kestrel since:2026-09-05', 'America/Santiago').since).toBe('2026-09-05T04:00:00.000Z');
        expect(at('kestrel since:2026-09-07', 'America/Santiago').since).toBe('2026-09-07T03:00:00.000Z');
        // Where it falls back at midnight (5 April 2026, 00:00 -03 becomes 23:00 -04), the day starts when its wall clock first reads it.
        expect(at('kestrel since:2026-04-05', 'America/Santiago').since).toBe('2026-04-05T04:00:00.000Z');
    });

    it('no booleans: AND, OR, NOT and parentheses stay words beside tokens', () => {
        expect(at('kestrel AND type:ship NOT (medic)').words).toEqual(['kestrel', 'and', 'not', '(medic)']);
    });

    it('tokens alone are refused in words; a window nothing falls in is refused; tokens are not terms', () => {
        expect(problem('type:ship @okonkwo since:march')).toBe(SEARCH_Q_NEEDS_WORDS);
        expect(parseSearchQuery('kestrel since:april before:march', { nowMs: NOW })).toEqual({ ok: false, problem: SEARCH_Q_EMPTY_WINDOW });
        expect(at('a1 a2 a3 a4 a5 a6 type:ship @okonkwo since:march before:today').words).toHaveLength(6);
        for (const p of [SEARCH_Q_NEEDS_WORDS, SEARCH_Q_EMPTY_WINDOW]) expect(p).toMatch(/^[A-Z][a-z0-9 ,.]+\.$/);
    });
});

describe("the member a handle names (one rule, the server's roster read and the browser's chips)", () => {
    const rows = [
        { id: 1, name: 'Mireille Okonkwo', handle: 'Okonkwo' },
        { id: 2, name: 'Okonkwo', handle: 'Mo_Two' },
        { id: 3, name: 'Sam Lee', handle: 'slee' },
        { id: 4, name: 'Sam Lee', handle: 'slee2' },
    ];
    it('an exact handle first, ignoring case; else one exact name; two of a name is no one', () => {
        expect(memberNamedBy('okonkwo', rows)).toBe(1);
        expect(memberNamedBy('SLEE', rows)).toBe(3);
        expect(memberNamedBy('Sam Lee', rows)).toBeNull();
        expect(memberNamedBy('okon', rows)).toBeNull();
        expect(memberNamedBy('', rows)).toBeNull();
    });
    it("outer spaces as the server's exact match reads them: ASCII ones aside, a no-break space never", () => {
        expect(memberNamedBy('slee', [{ id: 5, name: 'X', handle: '  slee\t' }])).toBe(5);
        // Postgres `\s` keeps U+00A0, so the server searches "bob" as a word: the chips must not name Bob either.
        expect(memberNamedBy('bob', [{ id: 6, name: 'Bob\u00a0', handle: 'bob_6' }])).toBeNull();
        expect(memberNamedBy('bob', [{ id: 7, name: 'Kim', handle: 'bob\u00a0' }])).toBeNull();
    });
});


describe('refused in words', () => {
    it('not text, or a control character', () => {
        expect(problem(42)).toBe(SEARCH_Q_NOT_TEXT);
        expect(problem(undefined)).toBe(SEARCH_Q_NOT_TEXT);
        expect(problem(`kest${String.fromCharCode(7)}rel`)).toBe(SEARCH_Q_NOT_TEXT);
        expect(problem(`kest${String.fromCharCode(0x2028)}rel`)).toBe(SEARCH_Q_NOT_TEXT);
    });
    it('fewer than 2 characters, or more than 80', () => {
        expect(problem('k')).toBe(SEARCH_Q_TOO_SHORT);
        expect(problem('" "')).toBe(SEARCH_Q_TOO_SHORT);
        expect(ok('ab').words).toEqual(['ab']);
        expect(ok('a'.repeat(SEARCH_Q_MAX)).words).toHaveLength(1);
        expect(problem('a'.repeat(SEARCH_Q_MAX + 1))).toBe(SEARCH_Q_TOO_LONG);
    });
    it('more than six terms', () => {
        expect(ok('a1 a2 a3 a4 a5 a6').words).toHaveLength(6);
        expect(problem('a1 a2 a3 a4 a5 a6 a7')).toBe(SEARCH_Q_TOO_MANY);
        expect(ok('"one two three four five six seven"').terms).toHaveLength(1);
    });
    it('every refusal is plain words with no term in it', () => {
        for (const p of [SEARCH_Q_NOT_TEXT, SEARCH_Q_TOO_SHORT, SEARCH_Q_TOO_LONG, SEARCH_Q_TOO_MANY]) expect(p).toMatch(/^[A-Z][a-z0-9 ,.]+\.$/);
    });
});
