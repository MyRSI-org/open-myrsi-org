import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The table bounds (lib/tiptapDrawn.ts) refuse at a SAVE only. A read of a body stored before them, and a wiki import of one
// exported before them, hold the table inside the bounds: the body around it is never lost for its table (a news post read
// whole, an imported page never written over with an empty body).
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U } from './fixtures/wikiWorldSeed';
import { importWikiPages } from '../lib/db/wiki';
import { sanitizeTiptapJson, tiptapJsonToSafeHtml, tiptapJsonToSafeHtmlForRead } from '../lib/tiptapValidate';
import { sanitizeDocKeepingOwnMedia } from '../lib/orgMediaDocs';
import { TABLE_TOO_LARGE_WORDS } from '../lib/tiptapDrawn';
import type { WikiExportBundle, WikiExportPage } from '../types';

const cell = (text = 'x') => ({ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
/** A paragraph of the page's words and one table 101 columns wide: legal before the bounds, over them now. */
const storedDoc = () => ({
    type: 'doc',
    content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Important page text' }] },
        { type: 'table', content: [{ type: 'tableRow', content: Array.from({ length: 101 }, (_, i) => cell(`c${i}`)) }] },
    ],
});
type Doc = { content: Array<{ type: string; content?: Array<{ content?: unknown[] }> }> };
const firstRowCells = (doc: unknown) => ((doc as Doc).content.find((n) => n.type === 'table')!.content![0].content ?? []);

describe('a read holds a stored table over its bounds and draws the body whole', () => {
    it.each(['blog', 'wiki', 'wikiPage'] as const)('%s: the words around it are drawn, the table cut at 100 columns', (mode) => {
        const html = tiptapJsonToSafeHtmlForRead(storedDoc(), mode);
        expect(html).toContain('Important page text');
        expect(html.match(/<td>/g)).toHaveLength(100);
        expect(html).toContain('c99');
        expect(html).not.toContain('c100');
    });
});

describe('a save still refuses it in words', () => {
    it.each(['blog', 'wiki', 'wikiPage'] as const)('%s', (mode) => {
        expect(() => sanitizeTiptapJson(storedDoc(), mode)).toThrow(TABLE_TOO_LARGE_WORDS);
        expect(() => tiptapJsonToSafeHtml(storedDoc(), mode)).toThrow(TABLE_TOO_LARGE_WORDS);
        // The welcome's save path (lib/db/system.ts) runs this sanitiser with the default.
        expect(() => sanitizeDocKeepingOwnMedia('00000000-0000-0000-0000-000000000001', storedDoc(), mode)).toThrow(TABLE_TOO_LARGE_WORDS);
    });
});

describe('a wiki import holds it and keeps the page\'s body', () => {
    let org: string;
    const row = (id: string) => h.world.tables.wiki_pages.find((p) => p.id === id)!;
    const IMPORTER = () => viewer(org, { id: U.high, permissions: ['wiki:view', 'wiki:add_page', 'wiki:edit_page'], clearanceLevel: { level: 1 } });
    const bundle = (pages: Array<Partial<WikiExportPage>>): WikiExportBundle => ({
        version: 1, exportedAt: '2026-10-20T00:00:00Z', sourceOrg: { id: org, name: 'Org' }, wikiHomeConfig: null,
        pages: pages.map((p, n) => ({ id: `b${n}`, parentPageId: null, title: 'T', slug: `fresh-${n}`, content: storedDoc(), classificationLevel: 0, sortOrder: n, markerNames: [], ...p })),
    });
    const kept = (content: unknown) => {
        expect(JSON.stringify(content)).toContain('Important page text');
        expect(firstRowCells(content)).toHaveLength(100);
    };

    beforeEach(() => {
        org = newOrg();
        h.world = makeWorld(seedWiki(org));
    });

    it('a new page', async () => {
        const res = await importWikiPages(bundle([{ title: 'Fresh' }]), 'skip', false, U.high, org, IMPORTER());
        expect(res.inserted).toBe(1);
        const made = h.world.tables.wiki_pages.find((p) => p.title === 'Fresh')!;
        kept(made.content);
        expect(made.excerpt).toContain('Important page text');
    });

    it('an overwrite never writes the page over with an empty body', async () => {
        const res = await importWikiPages(bundle([{ slug: String(row(P.source).slug), title: 'Source page', classificationLevel: 0 }]), 'overwrite', false, U.high, org, IMPORTER());
        expect(res).toEqual({ inserted: 0, updated: 1, skipped: 0 });
        kept(row(P.source).content);
    });
});
