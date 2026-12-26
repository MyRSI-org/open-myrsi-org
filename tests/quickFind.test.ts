import { describe, it, expect, vi, afterEach } from 'vitest';

// =============================================================================
// Jump to's quick find (lib/search/quickFind.ts). It names what the browser already holds: the ladder's first three rungs
// only (never a body match), the top eight, and never a fetch; the bridge to Search is always the last row for a typed term.
// =============================================================================

import { bridgeWords, isQuickBridge, quickFind, quickWords, withBridge, QUICK_FIND_MAX, type QuickFindCandidate } from '../lib/search/quickFind';

const at = (n: number) => new Date(Date.UTC(2026, 9, 1) + n * 60_000).toISOString();

const person = (id: number, name: string, handle: string, n = 0): QuickFindCandidate => ({
    record: { kind: 'member', id: String(id), title: name, sub: '', link: `?view=member-record&member=${id}`, mono: handle },
    exact: [name, handle], names: [name, handle], at: at(n),
});
const op = (id: string, name: string, n = 0): QuickFindCandidate => ({
    record: { kind: 'operation', id, title: name, sub: '', link: `?view=operation-detail&operation=${id}` },
    exact: [], names: [name], at: at(n),
});

afterEach(() => { vi.restoreAllMocks(); });

describe('rungs 1 to 3 of the ladder, nothing below', () => {
    it('an exact handle, then the start of a name or of a word in it, then a name holding the term; age only inside a rung', () => {
        const pool = [
            op('o-3', 'Escort for Okonkwo-run convoy', 9),
            person(3, 'Bokon Vale', 'bokon', 8),
            person(2, 'Mireille Okonkwo', 'MOkonkwo', 1),
            person(1, 'Okon', 'okon', 0),
        ];
        const hits = quickFind('okon', pool);
        expect(hits.map((h) => [h.record.id, h.rung])).toEqual([['1', 1], ['o-3', 2], ['2', 2], ['3', 3]]);
    });

    it('every word must be in what the row shows; a word in nothing it shows finds nothing', () => {
        const pool = [person(1, 'Mireille Okonkwo', 'MOkonkwo')];
        expect(quickFind('mir okon', pool).map((h) => h.record.id)).toEqual(['1']);
        expect(quickFind('okon salvage', pool)).toEqual([]);
    });

    it('a record is offered once, and nothing under two characters', () => {
        const p = person(1, 'Okon', 'okon');
        expect(quickFind('okon', [p, p])).toHaveLength(1);
        expect(quickWords(' o ')).toEqual([]);
        expect(quickFind('o', [p])).toEqual([]);
        expect(quickFind('', [p])).toEqual([]);
    });
});

describe('at most eight', () => {
    it('twenty matches answer eight, the strongest; a larger ask is still eight', () => {
        const pool = Array.from({ length: 20 }, (_, i) => person(i + 1, `Kestrel ${String(i).padStart(2, '0')}`, `k${i}`, i));
        expect(quickFind('kestrel', pool)).toHaveLength(QUICK_FIND_MAX);
        expect(QUICK_FIND_MAX).toBe(8);
        expect(quickFind('kestrel', pool, 50)).toHaveLength(8);
        expect(quickFind('kestrel', [...pool, person(99, 'Kestrel', 'kes', -5)])[0].record.id).toBe('99');
    });
});

describe('the bridge is always the last row', () => {
    it('after any rows, once, carrying the term; an empty field has none', () => {
        const rows = ['a', 'b', { bridge: true as const, term: 'old' }, 'c'];
        const out = withBridge(rows, '  okon ');
        expect(out).toHaveLength(4);
        expect(out.slice(0, 3)).toEqual(['a', 'b', 'c']);
        const last = out[out.length - 1];
        expect(isQuickBridge(last) && last.term).toBe('okon');
        expect(withBridge([], 'x').map((r) => isQuickBridge(r))).toEqual([true]);
        expect(withBridge(['a'], '   ')).toEqual(['a']);
        expect(bridgeWords(' okon ')).toBe('Search everything for “okon”');
    });
});

describe('no fetch', () => {
    it('ranks from what it is handed and asks nothing of the network', () => {
        const fetchSpy = vi.fn();
        vi.stubGlobal('fetch', fetchSpy);
        const xhr = vi.fn();
        vi.stubGlobal('XMLHttpRequest', xhr);
        quickFind('okon', [person(1, 'Okon', 'okon')]);
        withBridge([], 'okon');
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(xhr).not.toHaveBeenCalled();
        vi.unstubAllGlobals();
    });
});
