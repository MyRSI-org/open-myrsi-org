import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A reclassification between the check and the write answers a CONFLICT, overwrite or not, and no caveat is ever
// stripped. updateWikiPage reads the page's level and caveats, checks the writer against them, and hands exactly what it
// saw to wiki_write_page, which compares under the row lock. Here another writer moves the page in that window (the fake
// world's beforeRpc runs inside the write call, after the check); the save comes back as { conflict: { reclassified: true
// } } and the page, its body and its caveats are as the other writer left them.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, MARK } from './fixtures/wikiWorldSeed';
import { updateWikiPage } from '../lib/db/wiki';

let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
});

const page = () => h.world.tables.wiki_pages.find((p) => p.id === P.open)!;
const caveats = () => h.world.tables.wiki_page_limiting_markers.filter((m) => m.page_id === P.open).map((m) => m.marker_id);
const body = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
/** Another writer adds NOFORN to the page after the check, before the write. */
const addCaveatInTheWindow = () => {
    h.world.beforeRpc = () => {
        h.world.tables.wiki_page_limiting_markers.push({ page_id: P.open, marker_id: MARK.noforn });
        Object.assign(page(), { updated_at: '2026-03-01T00:00:00.000Z', updated_by_id: U.high });
        h.world.beforeRpc = null;
    };
};
const WRITER = () => viewer(org, { limitingMarkers: [{ id: MARK.noforn }] });

describe('a reclassification between the check and the write', () => {
    it('answers a conflict to an overwriting save (the v15 editor sends no expectedUpdatedAt), and writes nothing', async () => {
        addCaveatInTheWindow();
        const answer = await updateWikiPage(P.open, { overwrite: true, title: 'Mine', content: body('mine') }, U.reader, org, WRITER());
        expect(answer).toEqual({ conflict: { at: '2026-03-01T00:00:00.000Z', byId: U.high, reclassified: true } });
        expect(page().title).toBe('Open page');
        expect(caveats()).toEqual([MARK.noforn]);
    });

    it('answers a conflict to an explicit overwrite too: overwrite never skips the classification condition', async () => {
        addCaveatInTheWindow();
        const answer = await updateWikiPage(P.open, { content: body('mine'), expectedUpdatedAt: '2026-01-01T00:00:00.000Z', overwrite: true }, U.reader, org, WRITER());
        expect(answer).toMatchObject({ conflict: { reclassified: true } });
    });

    it('never strips the caveat the other writer added: a save of the caveats the writer saw ([]) is a conflict', async () => {
        addCaveatInTheWindow();
        const answer = await updateWikiPage(P.open, { overwrite: true, markerIds: [] }, U.reader, org, WRITER());
        expect(answer).toMatchObject({ conflict: { reclassified: true } });
        expect(caveats()).toEqual([MARK.noforn]);
    });

    it('a level raised in the window is a conflict as well', async () => {
        h.world.beforeRpc = () => { page().classification_level = 1; h.world.beforeRpc = null; };
        const answer = await updateWikiPage(P.open, { overwrite: true, title: 'Mine' }, U.reader, org, WRITER());
        expect(answer).toMatchObject({ conflict: { reclassified: true } });
        expect(page().title).toBe('Open page');
    });

    it('the write is handed the level and caveats the check saw, not the ones the save asks for', async () => {
        await updateWikiPage(P.open, { overwrite: true, markerIds: [MARK.noforn] }, U.reader, org, WRITER());
        const args = h.world.rpcs.find((r) => r.fn === 'wiki_write_page')!.args;
        expect(args).toMatchObject({ p_seen_level: 0, p_seen_caveats: [], p_caveats: [MARK.noforn] });
        expect(caveats()).toEqual([MARK.noforn]);
    });
});
