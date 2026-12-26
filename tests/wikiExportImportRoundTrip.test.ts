import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Does a wiki export bring its images back when it is imported? The real exportWikiPages and importWikiPages, on the
// wikiWorld fixture's model of the save path. The file carries bare storage keys (the body as stored; nothing is signed for
// a file that outlives the signature), and the import runs them through the Wiki page's sanitiser and then the media
// normaliser. A page's images, words, level, caveats, template and place come back in the org that exported them; another
// org's import keeps the words and drops the key it cannot read.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, OTHER } from './fixtures/wikiWorldSeed';
import { exportWikiPages, importWikiPages } from '../lib/db/wiki';
import { collectImageSrcs } from '../lib/tiptapValidate';
import { ORG_PRIVATE_BUCKET } from '../lib/storage';
import type { WikiExportBundle } from '../types';

const EXTERNAL = 'https://cdn.example.com/map.png';
let org: string;
let KEY: string;
const body = (...srcs: string[]) => ({
    type: 'doc',
    content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Rally points' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Meet at Yela.' }] },
        ...srcs.map((src) => ({ type: 'image', attrs: { src, alt: 'A map' } })),
    ],
});
const page = (id: string) => h.world.tables.wiki_pages.find((p) => p.id === id)!;
const srcsOf = (doc: unknown) => [...collectImageSrcs(doc)].sort();
const exportAs = () => exportWikiPages(org, viewer(org));
const importAs = (bundle: WikiExportBundle, mode: 'skip' | 'overwrite' | 'new', into = org) =>
    importWikiPages(bundle, mode, false, U.reader, into, viewer(into));

beforeEach(() => {
    org = newOrg();
    KEY = `org/${org}/wiki/a.webp`;
    h.world = makeWorld(seedWiki(org));
    page(P.open).content = body(KEY, EXTERNAL);
});

describe('the file', () => {
    it('carries the stored key and no signed address', async () => {
        const bundle = await exportAs();
        const out = bundle.pages.find((p) => p.id === P.open)!;
        expect(srcsOf(out.content)).toEqual([EXTERNAL, KEY].sort());
        expect(JSON.stringify(bundle)).not.toContain('token=');
    });
});

// The import is bound as a save is. An overwrite keeps the pictures its page holds; a picture of ours the page does not hold comes
// in only when the importer uploaded it (named for them), so a key taken from a page the importer could read is never signed for
// another page's readers. Mutant: drop bindDocMediaToSaver from the import and the taken key lands.
const theirs = () => `org/${org}/wiki/${U.high}-aaaaaaaa-0000-4000-8000-000000000001.webp`;
const mine = () => `org/${org}/wiki/${U.reader}-aaaaaaaa-0000-4000-8000-000000000002.webp`;

describe('back into the org it came from', () => {
    it('Overwrite keeps the page\'s images, own key and outside address alike, and its words', async () => {
        const bundle = await exportAs();
        const r = await importAs(bundle, 'overwrite');
        expect(r.updated).toBeGreaterThan(0);
        expect(srcsOf(page(P.open).content)).toEqual([EXTERNAL, KEY].sort());
        const text = JSON.stringify(page(P.open).content);
        expect(text).toContain('Rally points');
        expect(text).toContain('Meet at Yela.');
    });

    it('an Overwrite brings back no picture of ours the page no longer holds unless the importer uploaded it', async () => {
        const bundle = await exportAs();
        page(P.open).content = body();
        const r = await importAs({ ...bundle, pages: bundle.pages.filter((p) => p.id === P.open).map((p) => ({ ...p, content: body(KEY, theirs(), mine(), EXTERNAL) })) }, 'overwrite');
        expect(r.updated).toBe(1);
        expect(srcsOf(page(P.open).content)).toEqual([EXTERNAL, mine()].sort());
    });

    it('Add as new keeps the importer\'s own uploads and outside addresses, never a key of ours it did not upload', async () => {
        const before = h.world.tables.wiki_pages.length;
        const bundle = await exportAs();
        const pages = bundle.pages.filter((p) => p.id === P.open);
        const r = await importAs({ ...bundle, pages: pages.map((p) => ({ ...p, parentPageId: null, content: body(KEY, theirs(), mine(), EXTERNAL) })) }, 'new');
        expect(r.inserted).toBe(1);
        expect(h.world.tables.wiki_pages).toHaveLength(before + 1);
        const made = h.world.tables.wiki_pages[before];
        expect(made.id).not.toBe(P.open);
        expect(srcsOf(made.content)).toEqual([EXTERNAL, mine()].sort());
    });

    it('Skip leaves the page as it stands', async () => {
        const bundle = await exportAs();
        page(P.open).content = body(EXTERNAL);
        await importAs(bundle, 'skip');
        expect(srcsOf(page(P.open).content)).toEqual([EXTERNAL]);
    });

    it('a signed address of this org\'s own, in a file someone edited by hand, lands as the key', async () => {
        const bundle = await exportAs();
        const signed = `https://proj.supabase.co/storage/v1/object/sign/${ORG_PRIVATE_BUCKET}/${KEY}?token=xyz`;
        const r = await importAs({ ...bundle, pages: bundle.pages.filter((p) => p.id === P.open).map((p) => ({ ...p, parentPageId: null, content: body(signed) })) }, 'overwrite');
        expect(r.updated).toBe(1);
        expect(srcsOf(page(P.open).content)).toEqual([KEY]);
    });
});

describe('into another org', () => {
    it('keeps the words and an outside address, and drops the key it may not read', async () => {
        const bundle = await exportAs();
        const other = newOrg();
        h.world = makeWorld(seedWiki(other));
        h.world.tables.organizations.push({ id: org, name: 'Exporter', slug: 'exporter', features: {} });
        const pages = bundle.pages.filter((p) => p.id === P.open).map((p) => ({ ...p, parentPageId: null, slug: 'from-elsewhere' }));
        const r = await importAs({ ...bundle, pages }, 'skip', other);
        expect(r.inserted).toBe(1);
        const made = h.world.tables.wiki_pages.find((p) => p.slug === 'from-elsewhere')!;
        expect(srcsOf(made.content)).toEqual([EXTERNAL]);
        expect(JSON.stringify(made.content)).toContain('Meet at Yela.');
        expect(JSON.stringify(h.world.tables.wiki_pages)).not.toContain(KEY);
    });

    it('another org\'s signed address in a file is dropped too: it never lands on the page', async () => {
        const bundle = await exportAs();
        const signed = `https://proj.supabase.co/storage/v1/object/sign/${ORG_PRIVATE_BUCKET}/org/${OTHER}/wiki/theirs.webp?token=xyz`;
        await importAs({ ...bundle, pages: bundle.pages.filter((p) => p.id === P.open).map((p) => ({ ...p, parentPageId: null, content: body(signed, EXTERNAL) })) }, 'overwrite');
        expect(srcsOf(page(P.open).content)).toEqual([EXTERNAL]);
    });

    it('a stand-in a file wrote for itself never lands another org\'s key', async () => {
        const bundle = await exportAs();
        const forged = `/__own-org-media__/org/${OTHER}/wiki/theirs.webp`;
        const r = await importAs({ ...bundle, pages: bundle.pages.filter((p) => p.id === P.open).map((p) => ({ ...p, parentPageId: null, content: body(forged, `org/${OTHER}/wiki/bare.webp`, EXTERNAL) })) }, 'overwrite');
        expect(r.updated).toBe(1);
        expect(srcsOf(page(P.open).content)).toEqual([EXTERNAL]);
    });
});

describe('the wiki home in the file', () => {
    const stored = () => (h.world.tables.settings ?? []).find((s) => s.organization_id === org && s.key === 'wikiHomeConfig');
    const home = (...srcs: string[]) => ({ welcomeContent: body(...srcs), hideRecentlyUpdated: false });

    it('a welcome page keeps the pictures the home holds and the importer\'s own; one the home no longer holds is not brought back', async () => {
        (h.world.tables.settings ||= []).push({ organization_id: org, key: 'wikiHomeConfig', value: home(KEY, EXTERNAL) });
        const bundle = await exportAs();
        expect(srcsOf(bundle.wikiHomeConfig?.welcomeContent)).toEqual([EXTERNAL, KEY].sort());
        stored()!.value = home(KEY);
        const welcome = { ...bundle.wikiHomeConfig, welcomeContent: body(KEY, theirs(), mine(), EXTERNAL) };
        const r = await importWikiPages({ ...bundle, pages: [], wikiHomeConfig: welcome } as never, 'skip', true, U.reader, org, viewer(org));
        expect(r.homeConfigApplied).toBe(true);
        expect(srcsOf((stored()!.value as { welcomeContent: unknown }).welcomeContent)).toEqual([EXTERNAL, KEY, mine()].sort());
        stored()!.value = home();
        await importWikiPages({ ...bundle, pages: [] }, 'skip', true, U.reader, org, viewer(org));
        expect(srcsOf((stored()!.value as { welcomeContent: unknown }).welcomeContent)).toEqual([EXTERNAL]);
    });
});
