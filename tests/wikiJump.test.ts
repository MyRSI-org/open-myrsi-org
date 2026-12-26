// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';

// =============================================================================
// The Wiki's page ranking rides the search ladder and keeps the order the v15 title score gave for every title case the
// `[[` picker pins (tests/wikiLinkPicker.test.tsx), plus the score's own tiers (the whole title, then a title the words
// start, then a word inside it). Jump to looks to rung 3 (inside a word); the picker stops at rung 2, so a match inside a
// word leaves the picker and only there.
// =============================================================================

import { JUMP_PAGE_RUNGS, PICKER_PAGE_RUNGS, rankPages } from '../components/views/wiki/wikiJumpModel';
import { pageRows } from '../components/views/wiki/editor/wikiLinkPickerModel';
import type { WikiPage } from '../types';

const ID = (n: number) => `5c000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const page = (n: number, title: string, extra: Partial<WikiPage> = {}): WikiPage => ({
    id: ID(n), parentPageId: null, title, classificationLevel: 0, sortOrder: n, limitingMarkers: [], updatedAt: `2026-10-${String(10 + n).padStart(2, '0')}T00:00:00Z`, ...extra,
});
// The picker test's tree, as it pins it.
const TREE = [
    page(1, 'Organisation'),
    page(2, 'Rescue Wing', { parentPageId: ID(1) }),
    page(3, 'Rescue Wing standing orders'),
    page(4, 'Medical loadouts'),
];

/** The v15 title score, kept here as the order the ladder must keep. */
function v15Rank(pages: readonly WikiPage[], query: string, max: number): string[] {
    if (!query) return pages.slice().sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, max).map((p) => p.id);
    const score = (p: WikiPage): number => {
        const q = query.toLowerCase();
        const t = p.title.toLowerCase();
        if (t === q) return 1000;
        if (t.startsWith(q)) return 500;
        if (t.split(/\s+/).some((w) => w.startsWith(q))) return 300;
        if (t.includes(q)) return 150;
        return 0;
    };
    return pages.map((p) => ({ p, s: score(p) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, max).map((x) => x.p.id);
}

const ids = (r: ReturnType<typeof rankPages>) => r.map((s) => s.page.id);

describe('the ladder keeps the v15 order for the title cases the picker pins', () => {
    it.each(['', 'rescue', 'rescue w', 'wing', 'orders', 'med', 'zzz'])('"%s"', (q) => {
        expect(ids(rankPages(TREE, q, 6))).toEqual(v15Rank(TREE, q, 6));
        expect(ids(rankPages(TREE, q, 6, PICKER_PAGE_RUNGS))).toEqual(v15Rank(TREE, q, 6));
    });

    it('the picker indexes the tree once for its rows, however many it lists', () => {
        let ids = 0;
        const tree = Array.from({ length: 60 }, (_, i) => {
            const p = page(i + 1, `Rescue ${i}`, { parentPageId: i > 0 ? ID(i) : null, updatedAt: '2026-10-10T00:00:00Z' });
            const own = p.id;
            return Object.defineProperty(p, 'id', { get: () => { ids += 1; return own; }, enumerable: true });
        });
        const rows = pageRows(tree, 'rescue');
        expect(rows).toHaveLength(6);
        expect(rows[2].meta).toBe('Rescue 0 › Rescue 1 · Page');
        // The index reads each page's id once; six rebuilds of it would read 360 before ranking read any.
        expect(ids).toBeLessThan(6 * tree.length);
    });

    it('the newest page does not jump a tie: inside a rung the tree keeps its order', () => {
        // Rescue Wing standing orders is the newer page; the v15 score kept the tree's order, and so does the ladder here.
        expect(ids(rankPages(TREE, 'rescue', 6))).toEqual([ID(2), ID(3)]);
    });

    it('the whole title, then a title the words start, then a word inside it', () => {
        const pages = [page(1, 'Rescue Wing'), page(2, 'Wing commanders'), page(3, 'Wing')];
        expect(ids(rankPages(pages, 'wing', 6))).toEqual([ID(3), ID(2), ID(1)]);
        expect(ids(rankPages(pages, 'wing', 6))).toEqual(v15Rank(pages, 'wing', 6));
    });

    it('a name match lies above a match inside a word, whatever the tree order', () => {
        const pages = [page(1, 'Bloodwing tactics'), page(2, 'Wing drills')];
        expect(ids(rankPages(pages, 'wing', 6))).toEqual([ID(2), ID(1)]);
    });

    it('takes at most the number asked', () => {
        const many = Array.from({ length: 14 }, (_, i) => page(i + 1, `Drill ${i + 1}`));
        expect(rankPages(many, 'drill', 12)).toHaveLength(12);
        expect(rankPages(many, '', 8)).toHaveLength(8);
    });
});

describe('Jump to looks inside a word; the picker does not', () => {
    it('a match inside a word is rung 3: Jump to finds it, the picker does not offer it', () => {
        expect(JUMP_PAGE_RUNGS).toBe(3);
        expect(ids(rankPages(TREE, 'dical', 6))).toEqual([ID(4)]);
        expect(rankPages(TREE, 'dical', 6)[0].rung).toBe(3);
        expect(pageRows(TREE, 'dical')).toEqual([]);
        expect(pageRows(TREE, 'med').map((r) => r.key)).toEqual([`page:${ID(4)}`]);
    });

    it('every word must be in the title, in any order (the ladder reads words, not one string)', () => {
        expect(ids(rankPages(TREE, 'orders rescue', 6))).toEqual([ID(3)]);
        expect(ids(rankPages(TREE, 'rescue zzz', 6))).toEqual([]);
    });
});
