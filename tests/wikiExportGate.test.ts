import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Export v2 (`wiki:export_pages` on wiki:edit_page).
//   - version 2: the reader's pages only (the gate in SQL), each caveat's code beside its name, the template, every body
//     projected for the exporter (tests/wikiExportProjected.test.ts holds the projection's detail);
//   - the home config as its reader may read it: a featured page or a Start here they may not read leaves no id;
//   - a v2 export imports in another org with its caveats intact BY CODE (the name there differs), where a v1 bundle,
//     which names caveats only, is refused in words;
//   - the Wiki tools' figure (lib/db/console.ts) is the count of the pages the viewer may read: the same in two worlds
//     that differ only in pages they may not read.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, MARK, ROLE } from './fixtures/wikiWorldSeed';
import { exportWikiPages, importWikiPages, countWikiPagesForReader, wikiImportCaveatWords } from '../lib/db/wiki';
import type { WikiExportBundle } from '../types';

let org: string;
const seed = (extra?: (rows: Record<string, Row[]>) => void) => {
    org = newOrg();
    const rows = seedWiki(org, { settings: [{ organization_id: org, key: 'wikiHomeConfig', value: { featuredPageIds: [P.l3, P.open], startHerePageId: P.l3 } }] });
    extra?.(rows);
    h.world = makeWorld(rows);
};
beforeEach(() => seed());
const EDITOR = () => viewer(org, { permissions: ['wiki:view', 'wiki:edit_page'] });

describe('bundle v2: the reader\'s pages, caveat codes, the template', () => {
    it('a level-1 exporter holding no caveat carries only the pages they may read; a level-3 holder of Alpha carries its code and name', async () => {
        const low = await exportWikiPages(org, EDITOR());
        expect(low.version).toBe(2);
        expect(low.pages.map((p) => p.id).sort()).toEqual([P.bound, P.child, P.open, P.source].sort());
        expect(low.pages.find((p) => p.id === P.open)).toMatchObject({ template: 'doctrine', caveats: [] });
        expect(low.pages.every((p) => !('markerNames' in p))).toBe(true);
        const high = await exportWikiPages(org, viewer(org, { clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }] }));
        expect(high.pages.find((p) => p.id === P.alpha)).toMatchObject({ caveats: [{ code: 'ALPHA', name: 'Alpha' }], template: 'plain' });
    });

    it('the home config leaves as its reader may read it: no featured page or Start here they may not read', async () => {
        expect((await exportWikiPages(org, EDITOR())).wikiHomeConfig).toEqual({ featuredPageIds: [P.open] });
        expect((await exportWikiPages(org, viewer(org, { clearanceLevel: { level: 3 } }))).wikiHomeConfig).toEqual({ featuredPageIds: [P.l3, P.open], startHerePageId: P.l3 });
    });

    it('a home config that cannot be read refuses the export (never a bundle that says there is none)', async () => {
        h.world.failOn = (table, verb) => (table === 'settings' && verb === 'select' ? { code: '57014', message: 'timeout' } : null);
        await expect(exportWikiPages(org, EDITOR())).rejects.toThrow('Failed to read the wiki home config');
    });
});

describe('a v2 export round-trips into another org with its caveats, matched by code', () => {
    const B = '0000000b-0000-4000-8000-00000000b0b0';
    const B_NOFORN = 101;
    const intoB = (rows: Record<string, Row[]>) => {
        rows.organizations.push({ id: B, name: 'B', slug: 'b', features: {} });
        rows.users.push({ id: 501, organization_id: B, name: 'B importer', display_name: null, role_id: ROLE.member, deleted_at: null, clearance_level_id: null, clearance_reviewed_at: null });
        rows.security_limiting_markers.push({ id: B_NOFORN, organization_id: B, name: 'No foreign nationals', code: 'NOFORN', description: null, sync_restricted: false });
    };
    const IMPORTER_B = () => viewer(B, { id: 501, clearanceLevel: { level: 3 }, limitingMarkers: [{ id: B_NOFORN }], permissions: ['wiki:view', 'wiki:add_page', 'wiki:edit_page'] });

    it('the Noforn page lands in B under B\'s own NOFORN; the same pages as a v1 bundle (names only) are refused, nothing written', async () => {
        seed(intoB);
        h.world.tables.wiki_page_limiting_markers.push({ page_id: P.open, marker_id: MARK.noforn });
        const bundle = await exportWikiPages(org, viewer(org, { limitingMarkers: [{ id: MARK.noforn }] }));
        const open = bundle.pages.find((p) => p.id === P.open)!;
        expect(open.caveats).toEqual([{ code: 'NOFORN', name: 'Noforn' }]);
        const v1: WikiExportBundle = { ...bundle, version: 1, pages: bundle.pages.map(({ caveats, template: _t, ...p }) => ({ ...p, markerNames: (caveats ?? []).map((c) => c.name) })) };
        const before = h.world.tables.wiki_pages.length;
        await expect(importWikiPages(v1, 'new', false, 501, B, IMPORTER_B())).rejects.toThrow(wikiImportCaveatWords('Noforn'));
        expect(h.world.tables.wiki_pages.length).toBe(before);
        expect(await importWikiPages(bundle, 'new', false, 501, B, IMPORTER_B())).toEqual({ inserted: bundle.pages.length, updated: 0, skipped: 0 });
        const copy = h.world.tables.wiki_pages.find((p) => p.organization_id === B && p.title === 'Open page')!;
        expect(copy.template).toBe('doctrine');
        expect(h.world.tables.wiki_page_limiting_markers.filter((m) => m.page_id === copy.id).map((m) => m.marker_id)).toEqual([B_NOFORN]);
        // No id of the source org's pages survives in B's bodies or link rows.
        const inB = JSON.stringify([h.world.tables.wiki_pages.filter((p) => p.organization_id === B), h.world.tables.wiki_page_links.filter((l) => l.organization_id === B)]);
        for (const id of [P.source, P.open, P.bound, P.child, P.l3]) expect(inB, id).not.toContain(id);
    });
});

describe('the Wiki tools\' figure', () => {
    it('counts the pages the viewer may read: the same with three hidden pages as with none', async () => {
        const counts: number[] = [];
        for (const k of [0, 3]) {
            seed((rows) => {
                for (let i = 0; i < k; i += 1) rows.wiki_pages.push({ ...rows.wiki_pages.find((p) => p.id === P.l3)!, id: `7e000000-0000-4000-8000-00000000000${i}`, slug: `hidden-${i}` });
            });
            counts.push(await countWikiPagesForReader(org, EDITOR()));
        }
        expect(counts).toEqual([4, 4]);
        // A reader cleared for them counts them (the figure is the reader's, never the org's).
        expect(await countWikiPagesForReader(org, viewer(org, { clearanceLevel: { level: 3 } }))).toBeGreaterThan(4 + 3);
    });
});
