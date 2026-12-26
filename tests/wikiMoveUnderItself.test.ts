import { describe, it, expect, vi, beforeEach } from 'vitest';

// A page is never moved under a page beneath it. updateWikiPage took any readable page of the org as the new parent, so a page
// moved under its own child (or deeper) left the pair on a ring under no top-level page; out of every reader's tree. The walk
// climbs only the parents the writer may read: a page they may not read on the way refuses the move in its own words, whatever
// lies above it (review MEDIUM: a walk of the whole stored chain told a writer below a withheld page whether it hung under the
// page moved). The REAL writer runs against the wiki world fake.

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, U } from './fixtures/wikiWorldSeed';
import { createWikiPage, updateWikiPage, importWikiPages, WIKI_MOVE_TOO_DEEP_WORDS, WIKI_MOVE_UNDER_ELSEWHERE_WORDS, WIKI_MOVE_UNDER_ITSELF_WORDS } from '../lib/db/wiki';

let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
});
const LOW = () => viewer(org);
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 } });
const empty = { type: 'doc', content: [] };
const parentOf = (id: string) => h.world.tables.wiki_pages.find((p) => p.id === id)!.parent_page_id ?? null;
const slugOf = (id: string) => h.world.tables.wiki_pages.find((p) => p.id === id)!.slug as string;
const filePage = (id: string, title: string, slug: string, parentPageId: string | null) =>
    ({ id, parentPageId, title, slug, content: empty, classificationLevel: 0, sortOrder: 0, caveats: [] });
const fileOf = (pages: ReturnType<typeof filePage>[]) => ({ version: 2 as const, exportedAt: '2026-11-21T00:00:00Z', pages }) as never;

describe('a page moved under a page beneath it is refused in words, and stays where it was', () => {
    it('its child, its grandchild, and a grandchild under a page the writer may not read', async () => {
        const top = await createWikiPage({ title: 'Top', content: empty }, U.high, org, HIGH());
        const child = await createWikiPage({ title: 'Child', parentPageId: top.id, content: empty }, U.high, org, HIGH());
        const grand = await createWikiPage({ title: 'Grand', parentPageId: child.id, content: empty }, U.high, org, HIGH());
        const hidden = await createWikiPage({ title: 'Hidden', parentPageId: child.id, classificationLevel: 3, content: empty }, U.high, org, HIGH());
        const deep = await createWikiPage({ title: 'Deep', parentPageId: hidden.id, content: empty }, U.high, org, HIGH());
        for (const under of [child.id, grand.id]) {
            await expect(updateWikiPage(top.id, { overwrite: true, parentPageId: under }, U.reader, org, LOW())).rejects.toThrow(WIKI_MOVE_UNDER_ITSELF_WORDS);
            expect(parentOf(top.id)).toBeNull();
        }
        await expect(updateWikiPage(top.id, { overwrite: true, parentPageId: deep.id }, U.reader, org, LOW())).rejects.toThrow(WIKI_MOVE_UNDER_ELSEWHERE_WORDS);
        expect(parentOf(top.id)).toBeNull();
        await expect(updateWikiPage(child.id, { overwrite: true, parentPageId: deep.id }, U.high, org, HIGH())).rejects.toThrow(WIKI_MOVE_UNDER_ITSELF_WORDS);
        expect(parentOf(child.id)).toBe(top.id);
    });

    it('a page listed apart answers the same whether or not the page moved lies above its withheld page (no placement)', async () => {
        const top = await createWikiPage({ title: 'Top', content: empty }, U.high, org, HIGH());
        const child = await createWikiPage({ title: 'Child', parentPageId: top.id, content: empty }, U.high, org, HIGH());
        const hidden = await createWikiPage({ title: 'Hidden', parentPageId: child.id, classificationLevel: 3, content: empty }, U.high, org, HIGH());
        const deep = await createWikiPage({ title: 'Deep', parentPageId: hidden.id, content: empty }, U.high, org, HIGH());
        const hidden2 = await createWikiPage({ title: 'Hidden2', classificationLevel: 3, content: empty }, U.high, org, HIGH());
        const deep2 = await createWikiPage({ title: 'Deep2', parentPageId: hidden2.id, content: empty }, U.high, org, HIGH());
        for (const under of [deep.id, deep2.id]) {
            await expect(updateWikiPage(top.id, { overwrite: true, parentPageId: under }, U.reader, org, LOW())).rejects.toThrow(WIKI_MOVE_UNDER_ELSEWHERE_WORDS);
            expect(parentOf(top.id)).toBeNull();
        }
        // A writer who reads the whole chain moves it there.
        await updateWikiPage(top.id, { overwrite: true, parentPageId: deep2.id }, U.high, org, HIGH());
        expect(parentOf(top.id)).toBe(deep2.id);
    });

    it('a move beside or above is still made', async () => {
        const a = await createWikiPage({ title: 'A', content: empty }, U.high, org, HIGH());
        const b = await createWikiPage({ title: 'B', content: empty }, U.high, org, HIGH());
        const c = await createWikiPage({ title: 'C', parentPageId: a.id, content: empty }, U.high, org, HIGH());
        await updateWikiPage(a.id, { overwrite: true, parentPageId: b.id }, U.reader, org, LOW());
        expect(parentOf(a.id)).toBe(b.id);
        await updateWikiPage(c.id, { overwrite: true, parentPageId: b.id }, U.reader, org, LOW());
        expect(parentOf(c.id)).toBe(b.id);
        const b1 = await createWikiPage({ title: 'B1', parentPageId: b.id, content: empty }, U.high, org, HIGH());
        const b2 = await createWikiPage({ title: 'B2', parentPageId: b1.id, content: empty }, U.high, org, HIGH());
        const d = await createWikiPage({ title: 'D', content: empty }, U.high, org, HIGH());
        await updateWikiPage(d.id, { overwrite: true, parentPageId: b2.id }, U.reader, org, LOW());
        expect(parentOf(d.id)).toBe(b2.id);
    });
});

describe('a parent deeper than the walk reads (64 pages) with no ring', () => {
    it('is refused in its own words, never as a page beneath it, and nothing moves', async () => {
        const moved = await createWikiPage({ title: 'Moved', content: empty }, U.high, org, HIGH());
        let parent: string | null = null;
        for (let i = 0; i < 66; i++) parent = (await createWikiPage({ title: `Level ${i}`, parentPageId: parent, content: empty }, U.high, org, HIGH())).id;
        await expect(updateWikiPage(moved.id, { overwrite: true, parentPageId: parent }, U.high, org, HIGH())).rejects.toThrow(WIKI_MOVE_TOO_DEEP_WORDS);
        expect(parentOf(moved.id)).toBeNull();
    });
});

describe('an import moves a page as an update does (verify MEDIUM: the import walk stopped at a withheld page)', () => {
    it('Top under Deep (Top > Child > Hidden > Deep, Hidden withheld) is refused in the words of an update and nothing moves', async () => {
        const top = await createWikiPage({ title: 'Top', content: empty }, U.high, org, HIGH());
        const child = await createWikiPage({ title: 'Child', parentPageId: top.id, content: empty }, U.high, org, HIGH());
        const hidden = await createWikiPage({ title: 'Hidden', parentPageId: child.id, classificationLevel: 3, content: empty }, U.high, org, HIGH());
        const deep = await createWikiPage({ title: 'Deep', parentPageId: hidden.id, content: empty }, U.high, org, HIGH());
        const before = JSON.stringify(h.world.tables.wiki_pages);
        const file = fileOf([filePage('b-top', 'Top', slugOf(top.id), 'b-deep'), filePage('b-deep', 'Deep', slugOf(deep.id), null)]);
        await expect(importWikiPages(file, 'overwrite', false, U.reader, org, LOW())).rejects.toThrow(WIKI_MOVE_UNDER_ELSEWHERE_WORDS);
        expect(parentOf(top.id)).toBeNull();
        expect(JSON.stringify(h.world.tables.wiki_pages)).toBe(before);
    });

    it('a move under a page listed apart is refused whether or not a ring would form; a writer who reads the chain makes it', async () => {
        const top = await createWikiPage({ title: 'Top', content: empty }, U.high, org, HIGH());
        const hidden2 = await createWikiPage({ title: 'Hidden2', classificationLevel: 3, content: empty }, U.high, org, HIGH());
        const deep2 = await createWikiPage({ title: 'Deep2', parentPageId: hidden2.id, content: empty }, U.high, org, HIGH());
        const file = fileOf([filePage('b-top', 'Top', slugOf(top.id), 'b-deep'), filePage('b-deep', 'Deep2', slugOf(deep2.id), null)]);
        await expect(importWikiPages(file, 'overwrite', false, U.reader, org, LOW())).rejects.toThrow(WIKI_MOVE_UNDER_ELSEWHERE_WORDS);
        expect(parentOf(top.id)).toBeNull();
        await importWikiPages(file, 'overwrite', false, U.high, org, HIGH());
        expect(parentOf(top.id)).toBe(deep2.id);
    });

    it('a new page imported under a page listed apart is placed there, as a create places it', async () => {
        const hidden2 = await createWikiPage({ title: 'Hidden2', classificationLevel: 3, content: empty }, U.high, org, HIGH());
        const deep2 = await createWikiPage({ title: 'Deep2', parentPageId: hidden2.id, content: empty }, U.high, org, HIGH());
        const file = fileOf([filePage('b-deep', 'Deep2', slugOf(deep2.id), null), filePage('b-new', 'Fresh', 'fresh-page-under-deep2', 'b-deep')]);
        await importWikiPages(file, 'skip', false, U.reader, org, LOW());
        const fresh = h.world.tables.wiki_pages.find((p) => p.organization_id === org && p.title === 'Fresh')!;
        expect(fresh.parent_page_id).toBe(deep2.id);
    });
});
