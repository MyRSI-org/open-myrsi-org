import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A member's drafts (lib/db/wikiDrafts.ts; `wiki:save_draft`, `wiki:discard_draft`, `wiki_drafts`).
//   - own only: a member lists, opens, replaces and discards only their own; another's draft id answers one way;
//   - a draft of a page the member may no longer read is withheld: not listed, not opened, not counted (so the count cap
//     says nothing about it), and kept;
//   - the caps: at most 20 shown drafts, then a new one is refused in words; the body's bytes as Postgres measures 034's
//     CHECK (jsonb text), refused in words past 512 KB;
//   - the page's pipeline up to the write: sanitised with the `wikiPage` profile, media stored as keys (another org's
//     dropped), a new link to a page the member may not read saved as red words; the page itself is never touched;
//   - a page's draft asks wiki:edit_page and the page's gate (missing, another org's and unreadable answer alike); a new
//     page's asks wiki:add_page and a readable parent of this org;
//   - nothing is broadcast.
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    broadcasts: [] as unknown[],
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/common')>()),
    broadcastToOrg: (...a: unknown[]) => { h.broadcasts.push(a); },
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, link, P, U } from './fixtures/wikiWorldSeed';
import {
    saveWikiDraft, discardWikiDraft, readWikiDrafts, jsonbTextBytes,
    WIKI_DRAFTS_MAX, WIKI_DRAFTS_FULL_WORDS, WIKI_DRAFT_TOO_LARGE_WORDS, WIKI_DRAFT_GONE_WORDS, WIKI_DRAFT_EDIT_WORDS, WIKI_DRAFT_ADD_WORDS, WIKI_DRAFT_PARENT_WORDS, WIKI_DRAFT_BAD_WORDS,
} from '../lib/db/wikiDrafts';
import { WIKI_WRITE_GONE_WORDS } from '../lib/db/wikiGate';
import { WIKI_DRAFT_BYTES_MAX } from '../lib/wiki/vocab';

let org: string;
const LOW = () => viewer(org);
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 } });
const said = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => `${(e as Error).constructor.name}: ${(e as Error).message}`);
const para = (...nodes: unknown[]) => ({ type: 'doc', content: [{ type: 'paragraph', content: nodes }] });
const text = (t: string) => ({ type: 'text', text: t });
beforeEach(() => {
    org = newOrg();
    const rows = seedWiki(org);
    rows.wiki_page_drafts = [];
    h.world = makeWorld(rows);
    h.broadcasts = [];
});
const stored = () => h.world.tables.wiki_page_drafts as Row[];
const pageBefore = () => JSON.stringify(h.world.tables.wiki_pages);

describe('own only', () => {
    it('each member lists and opens only their own; another\'s draft id answers one way and changes nothing', async () => {
        const before = pageBefore();
        const mine = await saveWikiDraft(org, LOW(), U.reader, { pageId: P.open, title: 'Mine', content: para(text('my words')) });
        const fresh = await saveWikiDraft(org, LOW(), U.reader, { title: 'A new page', content: para(text('new words')) });
        await saveWikiDraft(org, HIGH(), U.high, { pageId: P.open, title: 'Theirs', content: para(text('their words')) });
        expect(pageBefore()).toBe(before);
        expect((await readWikiDrafts(org, LOW())).drafts.map((d) => d.title).sort()).toEqual(['A new page', 'Mine']);
        expect((await readWikiDrafts(org, HIGH())).drafts.map((d) => d.title)).toEqual(['Theirs']);
        expect((await readWikiDrafts(org, LOW(), { pageId: P.open })).draft).toMatchObject({ id: mine.id, title: 'Mine', content: para(text('my words')) });
        expect((await readWikiDrafts(org, HIGH(), { id: fresh.id })).draft).toBeNull();
        // Another member's new-page draft cannot be replaced or discarded by its id.
        const other = await said(saveWikiDraft(org, HIGH(), U.high, { draftId: fresh.id, title: 'Hijack' }));
        const missing = await said(saveWikiDraft(org, HIGH(), U.high, { draftId: 'dd000000-0000-4000-8000-0000000000ff', title: 'Hijack' }));
        expect(other).toBe(`SecurityDenial: ${WIKI_DRAFT_GONE_WORDS}`);
        expect(missing).toBe(other);
        await discardWikiDraft(org, HIGH(), U.high, { draftId: fresh.id });
        expect(stored().find((d) => d.id === fresh.id)).toMatchObject({ title: 'A new page', user_id: U.reader });
        // The member's own: replaced in place, then discarded.
        await saveWikiDraft(org, LOW(), U.reader, { draftId: fresh.id, title: 'Renamed' });
        expect(stored().find((d) => d.id === fresh.id)?.title).toBe('Renamed');
        await discardWikiDraft(org, LOW(), U.reader, { draftId: fresh.id });
        await discardWikiDraft(org, LOW(), U.reader, { pageId: P.open });
        expect(stored().map((d) => d.title)).toEqual(['Theirs']);
        expect(h.broadcasts).toEqual([]);
    });

    it('a page\'s second save replaces the member\'s one draft of it', async () => {
        const a = await saveWikiDraft(org, LOW(), U.reader, { pageId: P.open, title: 'One' });
        const b = await saveWikiDraft(org, LOW(), U.reader, { pageId: P.open, title: 'Two', baseUpdatedAt: '2026-02-01T00:00:00.000Z' });
        expect(b.id).toBe(a.id);
        expect(stored()).toHaveLength(1);
        expect(b).toMatchObject({ title: 'Two', pageId: P.open, baseUpdatedAt: '2026-02-01T00:00:00.000Z' });
    });
});

describe('a draft of a page the member may no longer read is withheld', () => {
    it('not listed, not opened, not counted, and kept', async () => {
        await saveWikiDraft(org, LOW(), U.reader, { pageId: P.source, title: 'Of the source' });
        for (let i = 0; i < WIKI_DRAFTS_MAX - 1; i += 1) await saveWikiDraft(org, LOW(), U.reader, { title: `New ${i}` });
        expect(await said(saveWikiDraft(org, LOW(), U.reader, { title: 'One too many' }))).toBe(`Error: ${WIKI_DRAFTS_FULL_WORDS}`);
        // The source page goes above the member's clearance.
        h.world.tables.wiki_pages.find((p) => p.id === P.source)!.classification_level = 3;
        const view = await readWikiDrafts(org, LOW(), { pageId: P.source });
        expect(view.draft).toBeNull();
        expect(view.drafts).toHaveLength(WIKI_DRAFTS_MAX - 1);
        expect(view.drafts.some((d) => d.pageId === P.source)).toBe(false);
        // Not counted: the next new draft lands, as it would had the page been deleted.
        expect(await said(saveWikiDraft(org, LOW(), U.reader, { title: 'Room again' }))).toBe('ok');
        expect(stored().some((d) => d.page_id === P.source)).toBe(true);
    });

    it('a new page\'s parent the member may no longer read reads as none', async () => {
        await saveWikiDraft(org, LOW(), U.reader, { title: 'Under source', parentPageId: P.source });
        expect((await readWikiDrafts(org, LOW())).drafts[0].parentPageId).toBe(P.source);
        h.world.tables.wiki_pages.find((p) => p.id === P.source)!.classification_level = 3;
        expect((await readWikiDrafts(org, LOW())).drafts[0]).toMatchObject({ title: 'Under source', parentPageId: null });
    });
});

describe('the seen pair (045)', () => {
    const asked = { pageId: P.open, content: { type: 'doc', content: [] }, title: 'Mine' };
    const row = () => h.world.tables.wiki_page_drafts!.find((d) => d.page_id === P.open && d.user_id === U.reader);

    it('is kept with a page\'s draft, comes back on the read, and a save that names none clears it', async () => {
        const saved = await saveWikiDraft(org, viewer(org), U.reader, { ...asked, seenLevel: 2, seenMarkerIds: [1, 1, 2] });
        expect(saved.seen).toEqual({ level: 2, markerIds: [1, 2] });
        expect(row()).toMatchObject({ seen_level: 2, seen_caveats: [1, 2] });
        expect((await readWikiDrafts(org, viewer(org), { pageId: P.open })).draft?.seen).toEqual({ level: 2, markerIds: [1, 2] });
        const again = await saveWikiDraft(org, viewer(org), U.reader, asked);
        expect(again.seen).toBeNull();
        expect(row()).toMatchObject({ seen_level: null, seen_caveats: null });
    });

    it('a draft whose row holds none reads as none, half a pair too', async () => {
        await saveWikiDraft(org, viewer(org), U.reader, asked);
        expect((await readWikiDrafts(org, viewer(org), { pageId: P.open })).draft?.seen).toBeNull();
        Object.assign(row()!, { seen_level: 1, seen_caveats: null });
        expect((await readWikiDrafts(org, viewer(org), { pageId: P.open })).draft?.seen).toBeNull();
    });

    it.each([
        ['a level that is no whole number', { seenLevel: 1.5, seenMarkerIds: [] }],
        ['a negative level', { seenLevel: -1, seenMarkerIds: [] }],
        ['a level past the column', { seenLevel: 2 ** 31, seenMarkerIds: [] }],
        ['a level as words', { seenLevel: 'secret', seenMarkerIds: [] }],
        ['a level with no caveats', { seenLevel: 1 }],
        ['caveats with no level', { seenMarkerIds: [1] }],
        ['caveats that are no ids', { seenLevel: 1, seenMarkerIds: ['x'] }],
        ['a caveat past the column', { seenLevel: 1, seenMarkerIds: [2 ** 31] }],
        ['more caveats than the bound', { seenLevel: 1, seenMarkerIds: Array.from({ length: 201 }, (_, n) => n + 1) }],
    ])('%s is refused in words, nothing written', async (_what, seen) => {
        await expect(saveWikiDraft(org, viewer(org), U.reader, { ...asked, ...seen })).rejects.toThrow(WIKI_DRAFT_BAD_WORDS);
        expect(row()).toBeUndefined();
    });

    it('a new page\'s draft names none', async () => {
        await expect(saveWikiDraft(org, viewer(org), U.reader, { content: asked.content, title: 'New', seenLevel: 0, seenMarkerIds: [] })).rejects.toThrow(WIKI_DRAFT_BAD_WORDS);
    });
});

describe('the caps', () => {
    it('a member is shown at most 20 drafts; the 21st new one is refused, a replacement still lands', async () => {
        expect(WIKI_DRAFTS_MAX).toBe(20);
        for (let i = 0; i < WIKI_DRAFTS_MAX; i += 1) await saveWikiDraft(org, LOW(), U.reader, { title: `New ${i}` });
        expect(await said(saveWikiDraft(org, LOW(), U.reader, { pageId: P.open, title: 'A page' }))).toBe(`Error: ${WIKI_DRAFTS_FULL_WORDS}`);
        const first = (await readWikiDrafts(org, LOW())).drafts.find((d) => d.title === 'New 0')!;
        expect(await said(saveWikiDraft(org, LOW(), U.reader, { draftId: first.id, title: 'Replaced' }))).toBe('ok');
        expect(stored()).toHaveLength(WIKI_DRAFTS_MAX);
    });

    it('the byte cap measures the body as Postgres prints jsonb (", " and ": "), and refuses past 512 KB in words', async () => {
        expect(jsonbTextBytes({ a: 1, b: [1, 2] })).toBe('{"a": 1, "b": [1, 2]}'.length);
        expect(jsonbTextBytes({ t: 'é' })).toBe(Buffer.byteLength('{"t": "é"}', 'utf8'));
        expect(jsonbTextBytes([])).toBe(2);
        // Many short text nodes: under the cap as JSON.stringify counts, over it as jsonb::text does.
        const nodes = Array.from({ length: 8_000 }, (_v, i) => ({ type: 'paragraph', content: [text(`w${i % 10}`)] }));
        const big = { type: 'doc', content: nodes };
        expect(Buffer.byteLength(JSON.stringify(big))).toBeLessThan(WIKI_DRAFT_BYTES_MAX);
        expect(jsonbTextBytes(big)).toBeGreaterThan(WIKI_DRAFT_BYTES_MAX);
        expect(await said(saveWikiDraft(org, LOW(), U.reader, { title: 'Big', content: big }))).toBe(`Error: ${WIKI_DRAFT_TOO_LARGE_WORDS}`);
        expect(await said(saveWikiDraft(org, LOW(), U.reader, { title: 'Fits', content: { type: 'doc', content: nodes.slice(0, 1000) } }))).toBe('ok');
        expect(stored().map((d) => d.title)).toEqual(['Fits']);
    });
});

describe('the page\'s pipeline, up to the write', () => {
    it('sanitised, media as keys, another org\'s media dropped, a link to a page the member may not read saved as red words', async () => {
        // The saver's own upload is named for them and kept; a key of ours that is not theirs and not on the page is dropped.
        const shot = `org/${org}/wiki/${U.reader}-aaaaaaaa-0000-4000-8000-000000000001.webp`;
        const signed = `https://proj.supabase.co/storage/v1/object/sign/org-media/${shot}?token=abc`;
        const copied = `org/${org}/wiki/${U.high}-aaaaaaaa-0000-4000-8000-000000000002.webp`;
        const content = {
            type: 'doc',
            content: [
                { type: 'paragraph', content: [text('Hi'), link('page', P.open, 'nidDraft01'), { ...link('page', P.l3, 'nidDraft02'), attrs: { kind: 'page', id: P.l3, nid: 'nidDraft02', label: 'Guessed words' } }] },
                { type: 'image', attrs: { src: signed } },
                { type: 'image', attrs: { src: 'org/someone-else/wiki/theirs.webp' } },
                { type: 'image', attrs: { src: `https://proj.supabase.co/storage/v1/object/sign/org-media/${copied}?token=abc` } },
                { type: 'image', attrs: { src: `https://proj.supabase.co/storage/v1/object/sign/org-media/org/${org}/wiki/legacy.webp?token=abc` } },
                { type: 'iframe', attrs: { src: 'https://evil.example' } },
            ],
        };
        await saveWikiDraft(org, LOW(), U.reader, { title: '<b>Bold</b> title', content });
        const row = stored()[0];
        const json = JSON.stringify(row.content);
        expect(row.title).toBe('Bold title');
        expect(json).toContain(`"src":"${shot}"`);
        expect(json).not.toContain(copied);
        expect(json).not.toContain('legacy.webp');
        expect(json).not.toContain('token=abc');
        expect(json).not.toContain('someone-else');
        expect(json).not.toContain('iframe');
        expect(json).not.toContain(P.l3);
        expect(json).toContain('Guessed words');
        // Read back: the live link resolves for its reader; the red words stay words.
        const draft = (await readWikiDrafts(org, LOW(), { id: row.id })).draft!;
        expect(JSON.stringify(draft.content)).toContain('"title":"Open page"');
    });

    it('a page\'s draft asks wiki:edit_page and the page\'s gate; a new page\'s asks wiki:add_page and a readable parent', async () => {
        const gone = [];
        for (const pageId of [P.l3, P.foreign, P.missing, 'nope']) gone.push(await said(saveWikiDraft(org, LOW(), U.reader, { pageId, title: 'x' })));
        expect(new Set(gone)).toEqual(new Set([`SecurityDenial: ${WIKI_WRITE_GONE_WORDS}`]));
        const parents = [];
        for (const parentPageId of [P.l3, P.foreign, P.missing]) parents.push(await said(saveWikiDraft(org, LOW(), U.reader, { parentPageId, title: 'x' })));
        expect(new Set(parents)).toEqual(new Set([`SecurityDenial: ${WIKI_DRAFT_PARENT_WORDS}`]));
        expect(await said(saveWikiDraft(org, viewer(org, { permissions: ['wiki:view', 'wiki:add_page'] }), U.reader, { pageId: P.open }))).toBe(`SecurityDenial: ${WIKI_DRAFT_EDIT_WORDS}`);
        expect(await said(saveWikiDraft(org, viewer(org, { permissions: ['wiki:view', 'wiki:edit_page'] }), U.reader, { title: 'x' }))).toBe(`SecurityDenial: ${WIKI_DRAFT_ADD_WORDS}`);
        expect(stored()).toEqual([]);
    });
});

// Leave the member's own draft out of the kept set (saveWikiDraft's ownDraftContents) and a picture uploaded before uploads
// were named, kept on their draft, is dropped by the draft's next save.
describe('A draft keeps the pictures it already holds', () => {
    const signed = (k: string) => `https://proj.supabase.co/storage/v1/object/sign/org-media/${k}?token=t`;
    const pics = (...keys: string[]) => ({ type: 'doc', content: keys.map((k) => ({ type: 'image', attrs: { src: signed(k) } })) });
    const srcs = (d: unknown) => ((d as { content?: Array<{ type: string; attrs?: { src: string } }> }).content ?? []).filter((n) => n.type === 'image').map((n) => n.attrs!.src);
    const old = () => `org/${org}/wiki/aaaaaaaa-0000-4000-8000-0000000000a1.webp`;
    const other = () => `org/${org}/wiki/aaaaaaaa-0000-4000-8000-0000000000a2.webp`;
    const draftRow = (over: Row) => ({ id: 'dddddddd-0000-4000-8000-000000000001', organization_id: org, user_id: U.reader, page_id: null, parent_page_id: null, title: 'Old', template: 'plain', base_updated_at: null, seen_level: null, seen_caveats: null, saved_at: '2026-12-01T00:00:00.000Z', ...over });

    it("a page's draft keeps its own unnamed picture on the next save; one it never held is dropped; another member's draft is not theirs", async () => {
        stored().push(draftRow({ page_id: P.open, content: { type: 'doc', content: [{ type: 'image', attrs: { src: old() } }] } }));
        await saveWikiDraft(org, LOW(), U.reader, { pageId: P.open, content: pics(old(), other()) });
        expect(srcs(stored().find((r) => r.user_id === U.reader)!.content)).toEqual([old()]);
        await saveWikiDraft(org, HIGH(), U.high, { pageId: P.open, content: pics(old()) });
        expect(srcs(stored().find((r) => r.user_id === U.high)!.content)).toEqual([]);
    });

    it("a new page's draft named by its id keeps its own unnamed picture", async () => {
        stored().push(draftRow({ content: { type: 'doc', content: [{ type: 'image', attrs: { src: old() } }] } }));
        await saveWikiDraft(org, LOW(), U.reader, { draftId: 'dddddddd-0000-4000-8000-000000000001', content: pics(old(), other()) });
        expect(srcs(stored()[0].content)).toEqual([old()]);
    });
});
