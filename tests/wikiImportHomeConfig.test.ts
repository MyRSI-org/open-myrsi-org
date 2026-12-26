import { describe, it, expect, vi, beforeEach } from 'vitest';

// A bundle whose featured ids all fail to map leaves the org's featured list as it was (it never empties it); a bundle
// whose Start here lands on a page that is not an onboarding page still applies Featured and the rest, the stored Start
// here kept, and says the home was applied. The real importWikiPages and updateWikiHomeConfig over the wikiWorld
// fixture.
const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, U, P } from './fixtures/wikiWorldSeed';
import { importWikiPages } from '../lib/db/wiki';
import type { WikiExportBundle, WikiHomeConfig } from '../types';

let org: string;
const START = '5a000000-0000-4000-8000-0000000000aa';
const stored = () => (h.world.tables.settings ?? []).find((s) => s.organization_id === org && s.key === 'wikiHomeConfig')?.value as Partial<WikiHomeConfig> | undefined;
const store = (value: Partial<WikiHomeConfig>) => { (h.world.tables.settings ||= []).push({ organization_id: org, key: 'wikiHomeConfig', value }); };
/** The seeded Open page (a doctrine page) as the bundle carries it: skipped on import, so its id maps to itself. */
const openPage = () => {
    const row = (h.world.tables.wiki_pages ?? []).find((p) => p.id === P.open) as Record<string, unknown>;
    return { id: P.open, parentPageId: null, title: row.title, slug: row.slug, content: row.content, classificationLevel: 0, sortOrder: 0, template: 'doctrine' };
};
const bundle = (home: Partial<WikiHomeConfig>, pages: unknown[] = []): WikiExportBundle => ({
    version: 2, exportedAt: '2026-11-27T00:00:00Z', sourceOrg: { id: 'source-org', name: 'Source' }, pages, wikiHomeConfig: home,
} as unknown as WikiExportBundle);

beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
    (h.world.tables.wiki_pages ?? []).push({ ...(h.world.tables.wiki_pages ?? []).find((p) => p.id === P.open), id: START, title: 'Start', slug: 'start-slug-x7', template: 'onboarding' });
});

describe('a wiki import\'s home step', () => {
    it('featured ids none of which maps leave the stored featured list as it was', async () => {
        store({ featuredPageIds: [P.open], hideRecentlyUpdated: false });
        const r = await importWikiPages(bundle({ featuredPageIds: ['5a000000-0000-4000-8000-0000000000f1', '5a000000-0000-4000-8000-0000000000f2'], hideRecentlyUpdated: true }), 'skip', true, U.reader, org, viewer(org));
        expect(r.homeConfigApplied).toBe(true);
        expect(stored()).toMatchObject({ featuredPageIds: [P.open], hideRecentlyUpdated: true });
    });

    it('a Start here that lands on a doctrine page: Featured and the switch applied, the stored Start here kept', async () => {
        store({ featuredPageIds: [], startHerePageId: START, hideRecentlyUpdated: false });
        const r = await importWikiPages(bundle({ featuredPageIds: [P.open], startHerePageId: P.open, hideRecentlyUpdated: true }, [openPage()]), 'skip', true, U.reader, org, viewer(org));
        expect(r.homeConfigApplied).toBe(true);
        expect(stored()).toMatchObject({ featuredPageIds: [P.open], startHerePageId: START, hideRecentlyUpdated: true });
    });

    it('a clean bundle is applied as it was', async () => {
        const r = await importWikiPages(bundle({ featuredPageIds: [P.open], hideRecentlyUpdated: true }, [openPage()]), 'skip', true, U.reader, org, viewer(org));
        expect(r.homeConfigApplied).toBe(true);
        expect(stored()).toMatchObject({ featuredPageIds: [P.open], hideRecentlyUpdated: true });
    });
});
