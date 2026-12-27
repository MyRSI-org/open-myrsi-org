import { describe, it, expect } from 'vitest';
import { compareLadder, isRecentlyMine, ladderRung, ladderWhy, rankByLadder, LADDER_MINE_DAYS } from '../lib/search/ladder';

// =============================================================================
// The ladder. Five rungs; age only inside a rung; the one nudge for the viewer's own recent record, inside its rung and
// never out of it; every row says why.
// =============================================================================

const f = (names: string[], body: string[] = [], exact: string[] = names, files: string[] = []) => ({ exact, names, body, files });

describe('five rungs of match strength', () => {
    it('1: the whole query is an exact id or handle', () => {
        expect(ladderRung(['sr-ab12cd'], f(['SR-AB12CD']))).toBe(1);
        expect(ladderRung(['okonkwo'], f(['Okonkwo']))).toBe(1);
    });
    it('2: every word starts the name or a word in it', () => {
        expect(ladderRung(['okon'], f(['Okonkwo']))).toBe(2);
        expect(ladderRung(['halo'], f(['Aaron Halo']))).toBe(2);
        expect(ladderRung(['halo'], f(['aaron-halo']))).toBe(2);
    });
    it('3: anywhere in the name', () => {
        expect(ladderRung(['konk'], f(['Okonkwo']))).toBe(3);
    });
    it('4: in the body, a label or a tag', () => {
        expect(ladderRung(['daymar'], f(['Medical'], ['pilot down near Daymar']))).toBe(4);
    });
    it('5: an attachment file name alone', () => {
        expect(ladderRung(['manifest'], f(['Cargo run'], [], [], ['manifest.pdf']))).toBe(5);
    });
    it('several words sit on the weakest word\'s rung; a word in nothing the row shows is no match', () => {
        expect(ladderRung(['kestrel', 'daymar'], f(['Kestrel Escort'], ['near Daymar']))).toBe(4);
        expect(ladderRung(['kestrel', 'yela'], f(['Kestrel Escort'], ['near Daymar']))).toBeNull();
        expect(ladderRung([], f(['x']))).toBeNull();
    });
});

describe('ordering: rung first, age only inside a rung, the nudge inside its rung', () => {
    const row = (id: string, rung: 1 | 2 | 3 | 4 | 5, at: string | null, mine = false) => ({ id, rung, at, mine });
    it('recency never lifts a text match above a name match', () => {
        const ordered = rankByLadder([row('old-name', 2, '2020-01-01T00:00:00Z'), row('new-text', 4, '2026-11-01T00:00:00Z')]);
        expect(ordered.map((r) => r.id)).toEqual(['old-name', 'new-text']);
    });
    it('inside a rung, newest first; then the reader\'s own order; then the id', () => {
        const ordered = rankByLadder([row('a', 3, '2026-01-01T00:00:00Z'), row('b', 3, '2026-02-01T00:00:00Z'), row('c', 3, null)]);
        expect(ordered.map((r) => r.id)).toEqual(['b', 'a', 'c']);
        expect(compareLadder({ id: 'z', rung: 4, at: null, mine: false, seq: 0 }, { id: 'a', rung: 4, at: null, mine: false, seq: 1 })).toBeLessThan(0);
    });
    it('the viewer\'s own record moves ahead inside its rung and never out of it', () => {
        const ordered = rankByLadder([
            row('theirs-new', 3, '2026-11-01T00:00:00Z'), row('mine-old', 3, '2026-01-01T00:00:00Z', true), row('name-match', 2, '2020-01-01T00:00:00Z'),
        ]);
        expect(ordered.map((r) => r.id)).toEqual(['name-match', 'mine-old', 'theirs-new']);
    });
    it('the nudge is for a record of theirs changed in the last 30 days, and says so', () => {
        const now = Date.UTC(2026, 10, 8);
        expect(isRecentlyMine(true, new Date(now - 5 * 86_400_000).toISOString(), now)).toBe(true);
        expect(isRecentlyMine(true, new Date(now - (LADDER_MINE_DAYS + 1) * 86_400_000).toISOString(), now)).toBe(false);
        expect(isRecentlyMine(false, new Date(now).toISOString(), now)).toBe(false);
        expect(isRecentlyMine(true, 'not a date', now)).toBe(false);
        expect(ladderWhy(2, false)).toBe('Name starts with');
        expect(ladderWhy(1, true)).toBe('Exact match; yours, changed in the last 30 days');
    });
});
