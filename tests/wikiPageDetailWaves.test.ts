import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The Wiki page's read (`wiki_page`, getWikiPageDetail) in waves, over the evaluating fake held a round trip at a time
// (tests/helpers/statementWaves.ts). A reader without wiki:edit_page has their own out-of-date notice resolved
// (wikiStaleOnFailedOpen: a write to their own notifications row) BESIDE the page's reads, never before them: the page's
// own reads go out in the wave they go out in for an editor, and answer the same body.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', async () => {
    const { heldFrom } = await import('./helpers/statementWaves');
    const { clientOf } = await import('./fixtures/wikiWorld');
    const client = () => clientOf(h.world) as unknown as Record<string | symbol, unknown>;
    const from = heldFrom((t: string) => (client().from as (x: string) => unknown)(t));
    return {
        supabase: new Proxy({}, { get: (_t, k) => (k === 'from' ? from : client()[k]) }),
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

import { makeWorld } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, ALL_VIEW } from './fixtures/wikiWorldSeed';
import { inWaves, waveOf } from './helpers/statementWaves';
import { getWikiPageDetail } from '../lib/db/wiki';

let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
});

const READER_PERMS = ALL_VIEW.filter((p) => !['wiki:edit_page', 'wiki:add_page', 'wiki:delete_page'].includes(p));

describe('wiki_page: a reader\'s own notice resolves beside the page\'s reads', () => {
    it('the resolve rides in the wave of the page\'s own reads, never a wave of its own before them', async () => {
        const editor = await inWaves(() => getWikiPageDetail(org, viewer(org), P.source));
        h.world = makeWorld(seedWiki(org));
        const reader = await inWaves(() => getWikiPageDetail(org, viewer(org, { permissions: READER_PERMS }), P.source));
        const resolve = waveOf(reader.waves, 'notifications');
        expect(resolve).toBeGreaterThan(0);
        expect(resolve).toBe(waveOf(reader.waves, 'wiki_page_contributors'));
        expect(waveOf(reader.waves, 'wiki_page_contributors')).toBe(waveOf(editor.waves, 'wiki_page_contributors'));
        // An editor resolves nothing; the same page reaches both.
        expect(waveOf(editor.waves, 'notifications')).toBe(-1);
        expect(reader.answer).toMatchObject({ id: P.source, title: 'Source page' });
        expect((reader.answer as { content: unknown }).content).toEqual((editor.answer as { content: unknown }).content);
    });

    it('a page the reader may not read still resolves after its gate, and answers nothing', async () => {
        const { answer, waves } = await inWaves(() => getWikiPageDetail(org, viewer(org, { permissions: READER_PERMS }), P.l3));
        expect(answer).toBeNull();
        expect(waveOf(waves, 'wiki_page_contributors')).toBe(-1);
    });
});
