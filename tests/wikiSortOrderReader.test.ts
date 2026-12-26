import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A page's order never counts a page the reader may not read. The stored sort_order was max+1 over EVERY sibling (034's
// wiki_write_page) and the tree and the export sent it, so a writer learned how many hidden siblings sat beside their
// new page, and any reader saw a gap where a hidden one sat. Now.
//   - a created page's stored order is one past EVERY sibling's under its parent, read and never sent.
//   - the tree and the export send the reader's place among the siblings they see (0, 1, 2 …), never the stored value;
//   - the page's own read carries no order at all.
// Round 2: no number a client sends is stored. Round 4: a reorder writes only orders the shown siblings already held, or
// values past every sibling's; a move and an import land past every sibling's, so every reader in every world sees alike.
// Round 3 (by design): a page appears in the reader's TREE only when every ancestor is readable to them; a page with a
// withheld ancestor is listed apart, in one flat list after the tree, by title then id (its stored order was measured among
// siblings the reader may not read, so it is never consulted); in a sibling set the reader sees the dense rank of the stored
// orders. The two-world harness (tests/wikiTwoWorlds.test.ts) guards the class.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U } from './fixtures/wikiWorldSeed';
import {
    createWikiPage, updateWikiPage, getWikiPages, getWikiPageDetail, exportWikiPages, reorderWikiPages, importWikiPages, WIKI_REORDER_ONE_PARENT_WORDS, WIKI_REORDER_ELSEWHERE_WORDS,
} from '../lib/db/wiki';

let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
});
const LOW = () => viewer(org);
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 } });
const empty = { type: 'doc', content: [] };
const stored = (id: string) => Number(h.world.tables.wiki_pages.find((p) => p.id === id)!.sort_order);

describe('a created page\'s stored order is one past every sibling\'s under its parent: last for every reader', () => {
    it('past the two level-3 pages beside it too, so the writer and a cleared reader both see it last', async () => {
        await createWikiPage({ title: 'Hidden one', parentPageId: P.open, classificationLevel: 3, content: empty }, U.high, org, HIGH());
        await createWikiPage({ title: 'Hidden two', parentPageId: P.open, classificationLevel: 3, content: empty }, U.high, org, HIGH());
        const mine = await createWikiPage({ title: 'Mine', parentPageId: P.open, content: empty }, U.reader, org, LOW());
        expect(stored(mine.id)).toBe(2);
        const next = await createWikiPage({ title: 'Mine too', parentPageId: P.open, content: empty }, U.reader, org, LOW());
        expect(stored(next.id)).toBe(3);
        const under = async (who: ReturnType<typeof LOW>) => (await getWikiPages(org, who)).pages.filter((p) => p.parentPageId === P.open).map((p) => [p.title, p.sortOrder]);
        expect(await under(LOW())).toEqual([['Mine', 0], ['Mine too', 1]]);
        expect(await under(HIGH())).toEqual([['Hidden one', 0], ['Hidden two', 1], ['Mine', 2], ['Mine too', 3]]);
    });
});

describe('the tree and the export send the reader\'s place among the siblings they see', () => {
    it('no gap where a hidden sibling sits, in the tree or the export', async () => {
        await createWikiPage({ title: 'Visible A', parentPageId: P.open, content: empty }, U.high, org, HIGH());
        await createWikiPage({ title: 'Hidden middle', parentPageId: P.open, classificationLevel: 3, content: empty }, U.high, org, HIGH());
        await createWikiPage({ title: 'Visible B', parentPageId: P.open, content: empty }, U.high, org, HIGH());
        // The stored values do have the gap.
        const storedB = stored(h.world.tables.wiki_pages.find((p) => p.title === 'Visible B')!.id as string);
        expect(storedB).toBe(2);
        const tree = (await getWikiPages(org, LOW())).pages.filter((p) => p.parentPageId === P.open);
        const exp = (await exportWikiPages(org, LOW())).pages.filter((p) => p.parentPageId === P.open);
        expect(tree.map((p) => [p.title, p.sortOrder])).toEqual([['Visible A', 0], ['Visible B', 1]]);
        expect(exp.map((p) => [p.title, p.sortOrder])).toEqual([['Visible A', 0], ['Visible B', 1]]);
        // The cleared reader sees all three, in their stored order.
        const all = (await getWikiPages(org, HIGH())).pages.filter((p) => p.parentPageId === P.open);
        expect(all.map((p) => [p.title, p.sortOrder])).toEqual([['Visible A', 0], ['Hidden middle', 1], ['Visible B', 2]]);
    });

    it('a page with a withheld ancestor is listed apart, after the tree, by title then id: never by its stored order', async () => {
        // P.child sits under the level-3 page at stored order 0, below every true top-level page's 5; a second page under it
        // (and a third under that one: a READABLE parent, a withheld grandparent) at stored orders that would put them first.
        for (const p of h.world.tables.wiki_pages) if (p.organization_id === org && p.parent_page_id === null) p.sort_order = 5;
        h.world.tables.wiki_pages.find((p) => p.id === P.child)!.sort_order = 9;
        const extra = (id: string, title: string, parent: string, order: number) => ({ ...h.world.tables.wiki_pages.find((p) => p.id === P.child)!, id, title, parent_page_id: parent, sort_order: order });
        h.world.tables.wiki_pages.push(extra('5a000000-0000-4000-8000-0000000000a1', 'Annex', P.l3, 0), extra('5a000000-0000-4000-8000-0000000000a2', 'Zulu', P.child, 0));
        const tree = (await getWikiPages(org, LOW())).pages;
        const exp = (await exportWikiPages(org, LOW())).pages;
        const apart = tree.filter((p) => p.elsewhere);
        expect(apart.map((p) => [p.title, p.sortOrder])).toEqual([['Annex', 3], ['Child page', 4], ['Zulu', 5]]);
        // The tree's own pages come first, densely ranked; the readable parent of a page listed apart is still named.
        expect(tree.filter((p) => !p.elsewhere).map((p) => p.sortOrder)).toEqual([0, 0, 0]);
        expect(apart.find((p) => p.title === 'Zulu')!.parentPageId).toBe(P.child);
        expect(apart.find((p) => p.title === 'Child page')!.parentPageId).toBeNull();
        // The export takes the same order (by title after the tree).
        expect(exp.map((p) => p.title).slice(-3)).toEqual(['Annex', 'Child page', 'Zulu']);
        expect(exp.map((p) => p.sortOrder).slice(-3)).toEqual([3, 4, 5]);
    });

    it('a tie in stored order reads as a tie (the dense rank), the id ordering it', async () => {
        const a = await createWikiPage({ title: 'A', parentPageId: P.open, content: empty }, U.high, org, HIGH());
        const b = await createWikiPage({ title: 'B', parentPageId: P.open, content: empty }, U.high, org, HIGH());
        const c = await createWikiPage({ title: 'C', parentPageId: P.open, content: empty }, U.high, org, HIGH());
        h.world.tables.wiki_pages.find((p) => p.id === b.id)!.sort_order = stored(a.id);
        h.world.tables.wiki_pages.find((p) => p.id === c.id)!.sort_order = stored(a.id) + 7;
        const under = (await getWikiPages(org, LOW())).pages.filter((p) => p.parentPageId === P.open);
        expect(under.map((p) => [p.title, p.sortOrder])).toEqual([['A', 0], ['B', 0], ['C', 1]]);
    });

    it('the page\'s own read carries no order', async () => {
        const detail = await getWikiPageDetail(org, LOW(), P.open);
        expect(detail).not.toBeNull();
        expect(detail).not.toHaveProperty('sortOrder');
    });
});

/**
 * Two worlds that differ only by what the low writer may not read: `childUnderHidden` keeps P.child under the level-3 page.
 * Its stored order is 7 in both (as if measured among seven siblings), above every top-level page's 0.
 */
const freshWorld = (childUnderHidden: boolean) => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
    const child = h.world.tables.wiki_pages.find((p) => p.id === P.child)!;
    child.sort_order = 7;
    if (!childUnderHidden) child.parent_page_id = null;
};
const topTitles = async () => (await getWikiPages(org, LOW())).pages.filter((p) => p.parentPageId === null && !p.elsewhere).map((p) => p.title);

describe('a page under a withheld parent is listed apart: no write at the top counts it or places it', () => {
    it('a page created at the top lands last among the true top-level pages, whatever order the page listed apart holds', async () => {
        const worlds: unknown[] = [];
        for (const order of [0, 7]) {
            freshWorld(true);
            h.world.tables.wiki_pages.find((p) => p.id === P.child)!.sort_order = order;
            const mine = await createWikiPage({ title: 'Mine', parentPageId: null, content: empty }, U.reader, org, LOW());
            worlds.push([await topTitles(), stored(mine.id)]);
        }
        expect(worlds[1]).toEqual(worlds[0]);
        expect((worlds[0] as [string[]])[0]).toEqual(['Source page', 'Open page', 'Bound since', 'Mine']);
        // One past the true top level's highest (0), never past the page listed apart (7).
        expect((worlds[1] as [string[], number])[1]).toBe(1);
    });

    it('a reorder naming a page listed apart is refused in words, alone or with a true top-level page', async () => {
        freshWorld(true);
        await expect(reorderWikiPages([{ id: P.child, sortOrder: 0 }], org, LOW())).rejects.toThrow(WIKI_REORDER_ELSEWHERE_WORDS);
        await expect(reorderWikiPages([{ id: P.source, sortOrder: 0 }, { id: P.child, sortOrder: 1 }], org, LOW())).rejects.toThrow(WIKI_REORDER_ELSEWHERE_WORDS);
        expect(stored(P.child)).toBe(7);
    });

    it('a page moved to the top lands last there, whatever its order under its old parent', async () => {
        const worlds: string[][] = [];
        for (const order of [0, 7]) {
            freshWorld(true);
            h.world.tables.wiki_pages.find((p) => p.id === P.child)!.sort_order = order;
            const mine = await createWikiPage({ title: 'Mine', parentPageId: P.open, content: empty }, U.reader, org, LOW());
            await updateWikiPage(mine.id, { overwrite: true, parentPageId: null }, U.reader, org, LOW());
            worlds.push(await topTitles());
        }
        expect(worlds[0]).toEqual(worlds[1]);
        expect(worlds[0][worlds[0].length - 1]).toBe('Mine');
    });
});

describe('no number a client sends is stored, so no write measures a sibling the writer may not read', () => {
    /** A level-3 writer's `hidden` pages under P.open, then a visible V (its id). */
    const besideHidden = async (hidden: number) => {
        org = newOrg();
        h.world = makeWorld(seedWiki(org));
        for (let i = 0; i < hidden; i += 1) await createWikiPage({ title: `Hidden ${i}`, parentPageId: P.open, classificationLevel: 3, content: empty }, U.high, org, HIGH());
        return (await createWikiPage({ title: 'Visible V', parentPageId: P.open, content: empty }, U.high, org, HIGH())).id;
    };
    const xBeforeV = async (x: string, v: string) => {
        const under = (await getWikiPages(org, LOW())).pages.filter((p) => p.parentPageId === P.open).map((p) => p.id);
        return under.indexOf(x) < under.indexOf(v);
    };

    it('a reorder to any place answers the same with three hidden siblings as with none (a place, never a stored number)', async () => {
        const answers: Array<Record<number, boolean>> = [];
        for (const hidden of [0, 3]) {
            const v = await besideHidden(hidden);
            const x = await createWikiPage({ title: 'Mine X', parentPageId: P.open, content: empty }, U.reader, org, LOW());
            const got: Record<number, boolean> = {};
            for (const k of [0, 1, 2, 3, 4]) {
                await reorderWikiPages([{ id: x.id, sortOrder: k }], org, LOW());
                got[k] = await xBeforeV(x.id, v);
            }
            answers.push(got);
        }
        expect(answers[1]).toEqual(answers[0]);
        expect(answers[0]).toEqual({ 0: true, 1: false, 2: false, 3: false, 4: false });
    });

    it('a reorder stores only the orders the siblings already held; the hidden siblings are untouched', async () => {
        const v = await besideHidden(3);
        const x = await createWikiPage({ title: 'Mine X', parentPageId: P.open, content: empty }, U.reader, org, LOW());
        const held = [stored(v), stored(x.id)].sort((a, b) => a - b);
        await reorderWikiPages([{ id: x.id, sortOrder: 0 }, { id: v, sortOrder: 1 }], org, LOW());
        expect([stored(x.id), stored(v)]).toEqual(held);
        const hidden = h.world.tables.wiki_pages.filter((p) => String(p.title).startsWith('Hidden ')).map((p) => Number(p.sort_order));
        expect(hidden).toEqual([0, 1, 2]);
    });

    it('a reorder writes every shown sibling\'s slot and no other row: as many writes with three hidden siblings (tied, between) as with none', async () => {
        const counts: number[] = [];
        for (const hidden of [0, 3]) {
            const v = await besideHidden(hidden);
            const x = await createWikiPage({ title: 'Mine X', parentPageId: P.open, content: empty }, U.reader, org, LOW());
            // A legacy tie, and a hidden sibling's order between and onto the visible ones.
            h.world.tables.wiki_pages.find((p) => p.id === x.id)!.sort_order = stored(v);
            const before = h.world.tables.wiki_pages.filter((p) => String(p.title).startsWith('Hidden ')).map((p) => [p.id, p.sort_order]);
            const n = h.world.requests.length;
            await reorderWikiPages([{ id: x.id, sortOrder: 0 }], org, LOW());
            const writes = h.world.requests.slice(n).filter((r) => r.table === 'wiki_pages' && r.calls.some((c) => c[0] === 'update'));
            counts.push(writes.length);
            expect(writes.map((r) => r.calls.find((c) => c[0] === 'eq' && c[1] === 'id')![2]).sort()).toEqual([v, x.id].sort());
            expect(h.world.tables.wiki_pages.filter((p) => String(p.title).startsWith('Hidden ')).map((p) => [p.id, p.sort_order])).toEqual(before);
        }
        expect(counts).toEqual([2, 2]);
    });

    it('a reorder names pages under one parent as the writer is shown it', async () => {
        const mine = await createWikiPage({ title: 'Mine', parentPageId: P.open, content: empty }, U.reader, org, LOW());
        await expect(reorderWikiPages([{ id: mine.id, sortOrder: 0 }, { id: P.source, sortOrder: 1 }], org, LOW())).rejects.toThrow(WIKI_REORDER_ONE_PARENT_WORDS);
        // P.child (under a withheld parent) is listed apart: never a sibling of P.source (truly at the top).
        await expect(reorderWikiPages([{ id: P.child, sortOrder: 0 }, { id: P.source, sortOrder: 1 }], org, LOW())).rejects.toThrow(WIKI_REORDER_ELSEWHERE_WORDS);
    });

    it('a page moved under a parent lands after every sibling there, never with the order it carried', async () => {
        const answers: boolean[] = [];
        for (const hidden of [0, 3]) {
            const v = await besideHidden(hidden);
            const x = await createWikiPage({ title: 'Mine X', parentPageId: null, content: empty }, U.reader, org, LOW());
            await updateWikiPage(x.id, { overwrite: true, parentPageId: P.open }, U.reader, org, LOW());
            answers.push(await xBeforeV(x.id, v));
            expect(stored(x.id)).toBe(stored(v) + 1);
        }
        expect(answers).toEqual([false, false]);
    });

    it('an imported page lands after every sibling there, whatever order its bundle gives it', async () => {
        const answers: boolean[] = [];
        for (const hidden of [0, 3]) {
            const v = await besideHidden(hidden);
            const bundle = {
                version: 1 as const, exportedAt: '2026-10-20T00:00:00Z', sourceOrg: { id: org, name: 'Org' }, wikiHomeConfig: null,
                pages: [
                    { id: 'b-open', parentPageId: null, title: 'Open page', slug: 'open-page-slug-x7', content: empty, classificationLevel: 0, sortOrder: 0, markerNames: [] },
                    { id: 'b-x', parentPageId: 'b-open', title: 'Imported X', slug: 'imported-x', content: empty, classificationLevel: 0, sortOrder: 0, markerNames: [] },
                ],
            };
            await importWikiPages(bundle, 'skip', false, U.reader, org, LOW());
            const x = h.world.tables.wiki_pages.find((p) => p.title === 'Imported X')!;
            expect(x.parent_page_id).toBe(P.open);
            answers.push(await xBeforeV(x.id as string, v));
            expect(Number(x.sort_order)).toBe(stored(v) + 1);
        }
        expect(answers).toEqual([false, false]);
    });
});
