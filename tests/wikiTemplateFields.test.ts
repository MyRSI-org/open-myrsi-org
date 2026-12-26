// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The template fields' allowlist. A create and an update write the template, summary, cover, facts, doctrine status and
// reading minutes each only when sent, as plain words and bounded values; anything else is refused in words; nothing
// outside the list is ever written from a payload. And the page's settings send only what the writer changed since the
// editor opened (settingsPatch).
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U } from './fixtures/wikiWorldSeed';
import {
    createWikiPage, updateWikiPage, WIKI_TEMPLATE_WORDS, WIKI_COVER_WORDS, WIKI_FACTS_WORDS, WIKI_DOCTRINE_STATUS_WORDS, WIKI_READING_MINUTES_WORDS,
} from '../lib/db/wiki';
import { settingsPatch, settingsOfPage } from '../components/views/wiki/editor/wikiAuthoringModel';
import type { WikiPage } from '../types';

let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
});
const W = () => viewer(org);
const row = (id: string) => h.world.tables.wiki_pages.find((p) => p.id === id)!;
const save = (data: Record<string, unknown>) => updateWikiPage(P.open, { ...data, overwrite: true } as never, U.reader, org, W());

describe('the server takes the template fields from an allowlist', () => {
    it('a create stores the template and its fields as plain, bounded words', async () => {
        const { id } = await createWikiPage({
            title: 'SOP', template: 'doctrine', summary: '<b>Hold</b> at 2km', doctrineStatus: 'current', readingMinutes: 6,
            facts: [{ label: '<i>Lead</i>', value: 'Rescue Wing' }, { label: '', value: '' }],
            coverImageUrl: 'https://cdn.example.com/cover.png',
        }, U.reader, org, W());
        expect(row(id)).toMatchObject({
            template: 'doctrine', summary: 'Hold at 2km', doctrine_status: 'current', reading_minutes: 6,
            facts: [{ label: 'Lead', value: 'Rescue Wing' }], cover_image_url: 'https://cdn.example.com/cover.png',
        });
    });

    it('an update writes only the fields it sends, and blank clears one', async () => {
        Object.assign(row(P.open), { template: 'plain', summary: 'Kept', facts: [{ label: 'A', value: 'B' }], doctrine_status: 'draft' });
        await save({ template: 'reference', readingMinutes: '' });
        expect(row(P.open)).toMatchObject({ template: 'reference', summary: 'Kept', facts: [{ label: 'A', value: 'B' }], doctrine_status: 'draft', reading_minutes: null });
        await save({ summary: '', doctrineStatus: null, coverImageUrl: '' });
        expect(row(P.open)).toMatchObject({ summary: null, doctrine_status: null, cover_image_url: null });
    });

    it('an own-org media address is stored as its key; another org\'s, a script and a plain web page are refused in words', async () => {
        // A cover of ours new to the page is the saver's own upload (named for them); another member's, or one uploaded before
        // uploads were named, is refused as another org's is. The page's own cover is kept on a later save.
        const cover = `org/${org}/wiki/${U.reader}-aaaaaaaa-0000-4000-8000-000000000001.webp`;
        await save({ coverImageUrl: cover });
        expect(row(P.open).cover_image_url).toBe(cover);
        await save({ coverImageUrl: cover, title: 'Open page' });
        expect(row(P.open).cover_image_url).toBe(cover);
        for (const bad of ['javascript:alert(1)', 'org/another-org/wiki/x.png', 'http://insecure.example.com/x.png', 42,
            `org/${org}/wiki/${U.high}-aaaaaaaa-0000-4000-8000-000000000002.webp`, `org/${org}/wiki/cover.webp`, `org/${org}/academy/${U.reader}-aaaaaaaa-0000-4000-8000-000000000003.webp`]) {
            await expect(save({ coverImageUrl: bad })).rejects.toThrow(WIKI_COVER_WORDS);
        }
        expect(row(P.open).cover_image_url).toBe(cover);
    });

    it('refuses what the columns cannot hold, in words, before anything is written', async () => {
        const before = structuredClone(row(P.open));
        await expect(save({ template: 'wide' })).rejects.toThrow(WIKI_TEMPLATE_WORDS);
        await expect(save({ doctrineStatus: 'retired' })).rejects.toThrow(WIKI_DOCTRINE_STATUS_WORDS);
        for (const m of [0, 241, 2.5, '6']) await expect(save({ readingMinutes: m })).rejects.toThrow(WIKI_READING_MINUTES_WORDS);
        await expect(save({ facts: Array.from({ length: 13 }, () => ({ label: 'a', value: 'b' })) })).rejects.toThrow(WIKI_FACTS_WORDS);
        await expect(save({ facts: 'Lead: me' })).rejects.toThrow(WIKI_FACTS_WORDS);
        expect(row(P.open)).toEqual(before);
    });

    it('nothing outside the list rides in from a payload', async () => {
        await save({ title: 'Open page', slug: 'chosen', checked_at: '2020-01-01T00:00:00Z', created_by_id: 1, organization_id: 'other' });
        expect(row(P.open).slug).not.toBe('chosen');
        expect(row(P.open).checked_at ?? null).toBeNull();
        expect(row(P.open).organization_id).toBe(org);
        const fields = h.world.rpcs.find((r) => r.fn === 'wiki_write_page')!.args.p_fields as Record<string, unknown>;
        expect(Object.keys(fields).sort()).toEqual(['title']);
    });
});

describe('the settings send only what changed since the editor opened', () => {
    const page = {
        id: P.open, parentPageId: null, title: 'Open', classificationLevel: 1, sortOrder: 0, limitingMarkers: [{ id: 1, name: 'Noforn' }], updatedAt: 'x',
        template: 'doctrine', summary: 'S', facts: [{ label: 'A', value: 'B' }], doctrineStatus: 'current', readingMinutes: 5, menuStructureLocked: false,
    } as unknown as WikiPage;

    it('an untouched panel sends nothing; each change sends that field alone', () => {
        const opened = settingsOfPage(page);
        expect(settingsPatch(opened, opened)).toEqual({});
        expect(settingsPatch(opened, { ...opened, summary: 'New' })).toEqual({ summary: 'New' });
        expect(settingsPatch(opened, { ...opened, facts: [...opened.facts, { label: '', value: '', key: 'f9' }] })).toEqual({});
        expect(settingsPatch(opened, { ...opened, facts: [{ label: 'A', value: 'C', key: 'f0' }] })).toEqual({ facts: [{ label: 'A', value: 'C' }] });
        expect(settingsPatch(opened, { ...opened, readingMinutes: '' })).toEqual({ readingMinutes: '' });
        expect(settingsPatch(opened, { ...opened, readingMinutes: 'six' })).toEqual({ readingMinutes: 'six' });
        expect(settingsPatch(opened, { ...opened, markerIds: [] })).toEqual({ markerIds: [] });
        expect(settingsPatch(opened, { ...opened, coverImageUrl: 'https://x.example/c.png' })).toEqual({ coverImageUrl: 'https://x.example/c.png' });
    });
});

// Drop bindDocMediaToSaver (or WIKI_MEDIA) from the page's body save and a picture of ours copied from a document the writer
// could read (a bill's, another member's upload on a page with fewer readers) is kept, then signed for every reader of this
// page.
describe('A page body keeps only its own pictures', () => {
    const key = (folder: string, uploader: number | null, n: number) => `org/${org}/${folder}/${uploader === null ? '' : `${uploader}-`}aaaaaaaa-0000-4000-8000-00000000000${n}.webp`;
    // The editor sends each picture as its signed address (the sanitiser drops a bare key); the row stores the key.
    const signed = (k: string) => `https://proj.supabase.co/storage/v1/object/sign/org-media/${k}?token=t`;
    const doc = (srcs: string[], as = signed) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Rally' }] }, ...srcs.map((src) => ({ type: 'image', attrs: { src: as(src) } }))] });
    const srcsOf = (d: unknown) => ((d as { content?: Array<{ type: string; attrs?: { src: string } }> })?.content ?? []).filter((n) => n.type === 'image').map((n) => n.attrs!.src);

    it("the page's own picture stays, the saver's upload is kept, another's, an unnamed one and another folder's are dropped", async () => {
        const onPage = key('wiki', U.high, 1);
        row(P.open).content = doc([onPage], (k) => k);
        const mine = key('wiki', U.reader, 2);
        await save({ content: doc([onPage, mine, key('wiki', U.high, 3), key('wiki', null, 4), key('legislation', U.reader, 5)]) });
        expect(srcsOf(row(P.open).content)).toEqual([onPage, mine]);
    });
});

// Leave the saver's own draft out of bodyForSave's kept set and publishing a draft drops a picture uploaded before uploads
// were named that the draft holds.
describe('Publishing a draft keeps the pictures it holds', () => {
    const signed = (k: string) => `https://proj.supabase.co/storage/v1/object/sign/org-media/${k}?token=t`;
    const pics = (...keys: string[]) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Rally' }] }, ...keys.map((k) => ({ type: 'image', attrs: { src: signed(k) } }))] });
    const srcs = (d: unknown) => ((d as { content?: Array<{ type: string; attrs?: { src: string } }> }).content ?? []).filter((n) => n.type === 'image').map((n) => n.attrs!.src);
    const old = () => `org/${org}/wiki/aaaaaaaa-0000-4000-8000-0000000000b1.webp`;
    const other = () => `org/${org}/wiki/aaaaaaaa-0000-4000-8000-0000000000b2.webp`;
    const draftOf = (userId: number, pageId: string | null) => ({ id: `dddddddd-0000-4000-8000-00000000000${pageId ? 2 : 3}`, organization_id: org, user_id: userId, page_id: pageId, parent_page_id: null, title: 'Draft', template: 'plain', base_updated_at: null, seen_level: null, seen_caveats: null, saved_at: '2026-12-01T00:00:00.000Z', content: { type: 'doc', content: [{ type: 'image', attrs: { src: old() } }] } });

    it("a page save keeps a picture on the saver's own draft of that page, not one on another member's draft or a new page's", async () => {
        // Another member's draft of the page, and the saver's draft of a NEW page: neither is this page's own.
        h.world.tables.wiki_page_drafts = [draftOf(U.high, P.open), draftOf(U.reader, null)];
        await save({ content: pics(old(), other()) });
        expect(srcs(row(P.open).content)).toEqual([]);
        h.world.tables.wiki_page_drafts = [draftOf(U.reader, P.open)];
        await save({ content: pics(old(), other()) });
        expect(srcs(row(P.open).content)).toEqual([old()]);
    });

    it("a new page keeps a picture on the saver's own new-page draft", async () => {
        h.world.tables.wiki_page_drafts = [draftOf(U.reader, null)];
        const { id } = await createWikiPage({ title: 'From my draft', content: pics(old(), other()) }, U.reader, org, W());
        expect(srcs(row(id).content)).toEqual([old()]);
    });
});
