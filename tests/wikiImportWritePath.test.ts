import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Every import write goes through wiki_write_page. The plain overwrite (a bundle page with no caveats) wrote title,
// content and a LOWER level with a bare UPDATE: the old excerpt, sections and link rows stayed, so a level-0 reader read
// the classified excerpt; that UPDATE and the parent pass checked no level or caveat, so a page reclassified in between
// was overwritten; and a bundle could make a page its own parent or a loop. Now each page is ONE wiki_write_page (words
// rebuilt; the seen level and caveats required, else a conflict and nothing written, counted in `changedMeanwhile`), a
// parent before the pages under it, and a loop is refused in words before any write.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U } from './fixtures/wikiWorldSeed';
import { importWikiPages, getWikiPages, exportWikiPages, getWikiPageDetail, WIKI_IMPORT_LOOP_WORDS, WIKI_IMPORT_SLUG_TWICE_WORDS, WIKI_IMPORT_SLUG_SHARED_WORDS } from '../lib/db/wiki';
import type { WikiExportBundle, WikiExportPage } from '../types';

let org: string;
const row = (id: string) => h.world.tables.wiki_pages.find((p) => p.id === id)!;
const IMPORTER = () => viewer(org, { id: U.high, permissions: ['wiki:view', 'wiki:add_page', 'wiki:edit_page'], clearanceLevel: { level: 1 } });
const words = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const bundle = (pages: Array<Partial<WikiExportPage>>): WikiExportBundle => ({
    version: 1, exportedAt: '2026-10-20T00:00:00Z', sourceOrg: { id: org, name: 'Org' }, wikiHomeConfig: null,
    pages: pages.map((p, n) => ({ id: `b${n}`, parentPageId: null, title: 'T', slug: `fresh-${n}`, content: words('New words'), classificationLevel: 0, sortOrder: n, markerNames: [], ...p })),
});
const slugOf = (id: string) => String(row(id).slug);

beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
    // P.source (level 1) carries words a level-0 reader must never read: its excerpt, a section and its link rows.
    Object.assign(row(P.source), { excerpt: 'LEVEL ONE WORDS', word_count: 3 });
    (h.world.tables.wiki_page_sections ??= []).push({ organization_id: org, page_id: P.source, n: 0, heading: 'Secret', anchor: 'secret', words: 'LEVEL ONE WORDS' });
});

describe('the plain overwrite (no caveats) is the save path', () => {
    it('a lower level declassifies only with the words rebuilt: no old excerpt, section or link row survives', async () => {
        const res = await importWikiPages(bundle([{ slug: slugOf(P.source), title: 'Source page', classificationLevel: 0 }]), 'overwrite', false, U.high, org, IMPORTER());
        expect(res).toEqual({ inserted: 0, updated: 1, skipped: 0 });
        expect(h.world.rpcs.filter((r) => r.fn === 'wiki_write_page' && r.args.p_page === P.source)).toHaveLength(1);
        expect(row(P.source).classification_level).toBe(0);
        expect(row(P.source).excerpt).toBe('New words');
        expect((h.world.tables.wiki_page_sections ?? []).filter((s) => s.page_id === P.source).map((s) => s.words).join(' ')).not.toContain('LEVEL ONE');
        expect((h.world.tables.wiki_page_links ?? []).filter((l) => l.from_id === P.source)).toEqual([]);
        // What a level-0 reader is now shown of it is the new excerpt only.
        const shown = (await getWikiPages(org, viewer(org, { clearanceLevel: { level: 0 } }))).pages.find((p) => p.id === P.source)!;
        expect(shown.excerpt).toBe('New words');
        // No bare row write on wiki_pages anywhere in the import (but the out-of-date claim's own column, cleared because
        // the level moved, and nothing else).
        const claimOnly = (c: unknown[]) => c[0] === 'update' && JSON.stringify(Object.keys(c[1] as object)) === '["stale_told_at"]';
        expect(h.world.requests.filter((r) => r.table === 'wiki_pages' && r.calls.some((c) => (c[0] === 'update' && !claimOnly(c)) || c[0] === 'insert'))).toEqual([]);
    });

    it('a new page is written through wiki_write_page too, with its words', async () => {
        const res = await importWikiPages(bundle([{ title: 'Fresh', content: words('Fresh words here') }]), 'skip', false, U.high, org, IMPORTER());
        expect(res.inserted).toBe(1);
        const made = h.world.tables.wiki_pages.find((p) => p.title === 'Fresh')!;
        expect(made.excerpt).toBe('Fresh words here');
        expect(h.world.requests.filter((r) => r.table === 'wiki_pages' && r.calls.some((c) => c[0] === 'insert'))).toEqual([]);
    });
});

describe('a page reclassified between the import\'s read and its write is not written', () => {
    it('the overwrite answers a conflict: the page as it is, counted in changedMeanwhile', async () => {
        // Reclassified after the import read it, while an earlier page of the bundle is written.
        h.world.beforeRpc = (fn, args) => { if (fn === 'wiki_write_page' && args.p_page === P.bound) row(P.open).classification_level = 1; };
        const res = await importWikiPages(bundle([
            { slug: slugOf(P.bound), title: 'Bound since' },
            { slug: slugOf(P.open), title: 'Overwritten', content: words('Overwritten words') },
        ]), 'overwrite', false, U.high, org, IMPORTER());
        expect(res).toEqual({ inserted: 0, updated: 1, skipped: 0, changedMeanwhile: 1 });
        expect(row(P.open).title).toBe('Open page');
        expect(row(P.open).classification_level).toBe(1);
    });

    it('reclassified at the very write (the row locked by wiki_write_page): the same', async () => {
        h.world.beforeRpc = (fn, args) => { if (fn === 'wiki_write_page' && args.p_page === P.open) row(P.open).classification_level = 1; };
        const res = await importWikiPages(bundle([{ slug: slugOf(P.open), title: 'Overwritten' }]), 'overwrite', false, U.high, org, IMPORTER());
        expect(res).toEqual({ inserted: 0, updated: 0, skipped: 0, changedMeanwhile: 1 });
        expect(row(P.open).title).toBe('Open page');
    });

    it('a move to a new parent is the same write: reclassified meanwhile, its parent is left as it was', async () => {
        h.world.beforeRpc = (fn, args) => { if (fn === 'wiki_write_page' && args.p_page === P.open) h.world.tables.wiki_page_limiting_markers.push({ page_id: P.open, marker_id: 1 }); };
        const importer = viewer(org, { id: U.high, permissions: ['wiki:view', 'wiki:add_page', 'wiki:edit_page'], clearanceLevel: { level: 1 }, limitingMarkers: [{ id: 1 }] });
        const res = await importWikiPages(bundle([
            { id: 'parent', slug: slugOf(P.bound), title: 'Bound since' },
            { id: 'moved', slug: slugOf(P.open), title: 'Open page', parentPageId: 'parent' },
        ]), 'overwrite', false, U.high, org, importer);
        expect(res).toEqual({ inserted: 0, updated: 1, skipped: 0, changedMeanwhile: 1 });
        expect(row(P.open).parent_page_id).toBeNull();
    });
});

describe('an import never puts a page under itself', () => {
    const untouched = () => h.world.rpcs.filter((r) => r.fn === 'wiki_write_page').length;

    it('a bundle page naming itself as its parent is refused in words, nothing written', async () => {
        await expect(importWikiPages(bundle([{ id: 'self', slug: slugOf(P.open), parentPageId: 'self' }]), 'overwrite', false, U.high, org, IMPORTER()))
            .rejects.toThrow(WIKI_IMPORT_LOOP_WORDS);
        expect(untouched()).toBe(0);
        expect(row(P.open).parent_page_id).toBeNull();
    });

    it('a ring of bundle pages is refused', async () => {
        await expect(importWikiPages(bundle([{ id: 'x', parentPageId: 'y' }, { id: 'y', parentPageId: 'x' }]), 'new', false, U.high, org, IMPORTER()))
            .rejects.toThrow(WIKI_IMPORT_LOOP_WORDS);
        expect(untouched()).toBe(0);
    });

    it('a move under a page that already sits below it is refused (measured on the tree as it would stand)', async () => {
        // Under P.open sits K; the bundle overwrites P.open to move it under K.
        const k = { ...row(P.bound), id: '5a000000-0000-4000-8000-0000000000b1', slug: 'k-slug', title: 'K', parent_page_id: P.open };
        h.world.tables.wiki_pages.push(k);
        await expect(importWikiPages(bundle([
            { id: 'k', slug: 'k-slug', title: 'K' },
            { id: 'open', slug: slugOf(P.open), title: 'Open page', parentPageId: 'k' },
        ]), 'overwrite', false, U.high, org, IMPORTER())).rejects.toThrow(WIKI_IMPORT_LOOP_WORDS);
        expect(untouched()).toBe(0);
        expect(row(P.open).parent_page_id).toBeNull();
    });
});

// Two pages sharing a slug were both planned onto one row, so an honest round trip (the exporter's own file, "Replace existing
// pages") wrote one page's title, body and lower level onto the other and left that page's level-2 summary, facts and cover
// under the lower level. Skip and overwrite match by slug, so a slug naming two pages, in the file or among the pages the
// importer reads, now matches neither: refused in words before anything is read or written.
describe('a slug naming two pages matches neither', () => {
    const Q = '5c000000-0000-4000-8000-000000000001';
    const R2 = () => viewer(org, { id: U.owner, clearanceLevel: { level: 2 }, permissions: ['wiki:view', 'wiki:add_page', 'wiki:edit_page'] });
    const writes = () => h.world.rpcs.filter((r) => r.fn === 'wiki_write_page').length;
    const asWas = (id: string) => ({ title: row(id).title, level: row(id).classification_level, body: JSON.stringify(row(id).content), summary: row(id).summary });
    beforeEach(() => {
        Object.assign(row(P.open), { slug: 'twin-slug', title: 'First page', content: words('first words'), classification_level: 0 });
        h.world.tables.wiki_pages.push({
            ...row(P.open), id: Q, title: 'Second page', content: words('second words'), classification_level: 2,
            summary: 'Level two summary words', facts: [{ label: 'Grid', value: 'Level two fact' }], cover_image_url: 'https://example.com/level-two-cover.png',
        });
    });

    it.each(['overwrite', 'skip'] as const)('%s: the exporter\'s own file holding both is refused in words; both pages stay as they were', async (mode) => {
        const before = { open: asWas(P.open), q: asWas(Q) };
        const file = await exportWikiPages(org, R2());
        expect(file.pages.filter((p) => p.slug === 'twin-slug').map((p) => p.id).sort()).toEqual([P.open, Q].sort());
        await expect(importWikiPages(file, mode, false, U.owner, org, R2())).rejects.toThrow(WIKI_IMPORT_SLUG_TWICE_WORDS);
        expect(writes()).toBe(0);
        expect({ open: asWas(P.open), q: asWas(Q) }).toEqual(before);
        expect(await getWikiPageDetail(org, viewer(org), Q)).toBeNull();
    });

    it('"Add as new" imports that file: fresh slugs, the pages here untouched', async () => {
        const before = { open: asWas(P.open), q: asWas(Q) };
        const file = await exportWikiPages(org, R2());
        expect(await importWikiPages(file, 'new', false, U.owner, org, R2())).toEqual({ inserted: file.pages.length, updated: 0, skipped: 0 });
        expect({ open: asWas(P.open), q: asWas(Q) }).toEqual(before);
    });

    it.each(['overwrite', 'skip'] as const)('%s: one slug the file names that two readable pages hold is refused in words', async (mode) => {
        await expect(importWikiPages(bundle([{ slug: 'twin-slug', title: 'Probe' }]), mode, false, U.owner, org, R2())).rejects.toThrow(WIKI_IMPORT_SLUG_SHARED_WORDS);
        expect(writes()).toBe(0);
    });

    it.each(['overwrite', 'skip'] as const)('%s: a file naming one slug for two pages is refused, whatever the pages here', async (mode) => {
        h.world.tables.wiki_pages.splice(h.world.tables.wiki_pages.findIndex((p) => p.id === Q), 1);
        for (const slug of ['twin-slug', 'no-page-holds-this']) {
            await expect(importWikiPages(bundle([{ slug, title: 'One' }, { slug, title: 'Two' }]), mode, false, U.owner, org, R2())).rejects.toThrow(WIKI_IMPORT_SLUG_TWICE_WORDS);
        }
        expect(writes()).toBe(0);
    });

    it('a twin the importer may not read is absent: the overwrite answers as if it were not there (no oracle)', async () => {
        const answer = await importWikiPages(bundle([{ slug: 'twin-slug', title: 'First page' }]), 'overwrite', false, U.high, org, IMPORTER());
        expect(answer).toEqual({ inserted: 0, updated: 1, skipped: 0 });
        expect(row(Q).classification_level).toBe(2);
        expect(row(Q).title).toBe('Second page');
    });
});

// A page moved under its own child is accepted, and the export carried the ring, so the exporter's own file was refused in
// every mode. A page on a ring of exported pages now leaves with no parent.
describe('an export never carries a ring', () => {
    const K = '5a000000-0000-4000-8000-0000000000c1';
    const UNDER = '5a000000-0000-4000-8000-0000000000c2';
    const R2 = () => viewer(org, { id: U.owner, clearanceLevel: { level: 2 }, permissions: ['wiki:view', 'wiki:add_page', 'wiki:edit_page'] });
    beforeEach(() => {
        h.world.tables.wiki_pages.push(
            { ...row(P.open), id: K, slug: 'ring-k', title: 'Ring K', parent_page_id: P.open },
            { ...row(P.open), id: UNDER, slug: 'ring-under', title: 'Under K', parent_page_id: K },
        );
        row(P.open).parent_page_id = K;
    });

    it('both ring pages leave with no parent; the page under one keeps it', async () => {
        const pages = (await exportWikiPages(org, R2())).pages;
        const parentOf = (id: string) => pages.find((p) => p.id === id)?.parentPageId;
        expect([parentOf(P.open), parentOf(K), parentOf(UNDER)]).toEqual([null, null, K]);
    });

    it.each(['overwrite', 'skip', 'new'] as const)('%s: the exporter\'s own file imports', async (mode) => {
        const file = await exportWikiPages(org, R2());
        const answer = await importWikiPages(file, mode, false, U.owner, org, R2());
        expect(answer.inserted + answer.updated + answer.skipped).toBe(file.pages.length);
    });
});
