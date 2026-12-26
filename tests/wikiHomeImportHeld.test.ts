import { describe, it, expect, vi, beforeEach } from 'vitest';

// A wiki import whose bundle welcome holds a table wider than the bound (written before the bound) holds it, as the import
// holds the same table on a page; the editor's save of the same welcome is refused in words as before. The real
// importWikiPages and updateWikiHomeConfig over the wikiWorld fixture.
const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, U } from './fixtures/wikiWorldSeed';
import { importWikiPages } from '../lib/db/wiki';
import { updateWikiHomeConfig } from '../lib/db/system';
import { TABLE_TOO_LARGE_WORDS } from '../lib/tiptapDrawn';
import type { WikiExportBundle } from '../types';

let org: string;
const para = { type: 'paragraph', content: [{ type: 'text', text: 'c' }] };
const cell = () => ({ type: 'tableCell', attrs: {}, content: [para] });
/** A welcome holding one row of 101 cells: one column over the bound. */
const wideWelcome = () => ({ type: 'doc', content: [{ type: 'table', content: [{ type: 'tableRow', content: Array.from({ length: 101 }, cell) }] }] });
const stored = () => (h.world.tables.settings ?? []).find((s) => s.organization_id === org && s.key === 'wikiHomeConfig');
const widestRow = (doc: unknown): number => {
    const table = (doc as { content: Array<{ type: string; content: Array<{ content: unknown[] }> }> }).content.find((n) => n.type === 'table');
    return Math.max(...(table?.content ?? []).map((r) => r.content.length));
};
const bundle = (): WikiExportBundle => ({
    version: 2, exportedAt: '2026-11-27T00:00:00Z', sourceOrg: { id: org, name: 'Org' }, pages: [],
    wikiHomeConfig: { welcomeContent: wideWelcome(), hideRecentlyUpdated: false },
} as unknown as WikiExportBundle);

beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
});

describe("the wiki home's welcome with a table over the bound", () => {
    it('an import holds it: the home is applied and the welcome stored inside the bound', async () => {
        const r = await importWikiPages(bundle(), 'skip', true, U.reader, org, viewer(org));
        expect(r.homeConfigApplied).toBe(true);
        const welcome = (stored()!.value as { welcomeContent: unknown }).welcomeContent;
        expect(JSON.stringify(welcome)).toContain('"table"');
        expect(widestRow(welcome)).toBeLessThanOrEqual(100);
    });

    it("the editor's save of the same welcome is refused in words, and nothing is stored", async () => {
        await expect(updateWikiHomeConfig({ welcomeContent: wideWelcome() } as never, org, viewer(org))).rejects.toThrow(TABLE_TOO_LARGE_WORDS);
        expect(stored()?.value ?? null).toBeNull();
    });
});
