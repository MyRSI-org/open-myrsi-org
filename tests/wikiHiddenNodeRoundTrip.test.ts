import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A link the editor cannot see round-trips UNSEEN through their save. The editor receives the page projected for them (a
// target they may not read is { kind, nid }); on save the server puts each such node back from the stored body by its
// nid, keeps its link row as the row is, and drops a nid it does not hold, so a writer with less clearance than the
// page's links edits the page without losing one and cannot forge one. The plan's acceptance, through the API: a level 3
// writer links a level 3 page from a level 1 page; a level 1 editor saves the level 1 page as the v15 editor sends it
// (TipTap's attrs, nulls and all) and the link survives, unseen.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, PLANTED, OTHER, link } from './fixtures/wikiWorldSeed';
import { getWikiPageDetail, updateWikiPage } from '../lib/db/wiki';
import { planWikiLinks, writeLinksFrom, clearLinksFrom } from '../lib/db/wikiLinks';
import { collectWikiLinks, WIKI_LINK_NODE } from '../lib/wiki/linkNode';

let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
});

type Doc = { type: string; content: Array<{ type: string; content?: unknown[] }> };
const LOW = () => viewer(org);
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 } });
const sourceRow = () => h.world.tables.wiki_pages.find((p) => p.id === P.source)!;
const rowOf = (nid: string) => h.world.tables.wiki_page_links.find((l) => l.from_id === P.source && l.nid === nid);
const nodesOf = (doc: unknown) => {
    const out = new Map<string, Record<string, unknown>>();
    const visit = (n: unknown) => {
        if (!n || typeof n !== 'object') return;
        const o = n as { type?: string; attrs?: Record<string, unknown>; content?: unknown[] };
        if (o.type === WIKI_LINK_NODE && o.attrs) out.set(String(o.attrs.nid), o.attrs);
        (o.content ?? []).forEach(visit);
    };
    visit(doc);
    return out;
};
/** The body the editor got, with a sentence added: what a save sends back. */
const editedFrom = (content: unknown): Doc => {
    const d = structuredClone(content) as Doc;
    d.content.push({ type: 'paragraph', content: [{ type: 'text', text: 'An added sentence.' }] });
    return d;
};
/** TipTap's getJSON() for the v15 editor's link node: every attribute present, null where the server sent none. */
const asTiptapSendsIt = (content: unknown): unknown => {
    const visit = (n: unknown): unknown => {
        if (!n || typeof n !== 'object') return n;
        const o = n as { type?: string; attrs?: Record<string, unknown>; content?: unknown[] };
        if (o.type === WIKI_LINK_NODE) {
            const a = o.attrs ?? {};
            return { type: WIKI_LINK_NODE, attrs: { kind: a.kind ?? null, id: a.id ?? null, nid: a.nid ?? null, label: a.label ?? null, title: a.title ?? null, meta: a.meta ?? null, state: a.state ?? null } };
        }
        return o.content ? { ...o, content: o.content.map(visit) } : o;
    };
    return visit(content);
};

describe('a low writer saves the page they were given', () => {
    it('every link they cannot see is stored as it was, its row as it was, and reads to every reader as before', async () => {
        const lowBefore = nodesOf((await getWikiPageDetail(org, LOW(), P.source))!.content);
        const highBefore = nodesOf((await getWikiPageDetail(org, HIGH(), P.source))!.content);
        // What the low writer was given carries no hidden target.
        expect(JSON.stringify([...lowBefore.values()])).not.toContain(P.l3);
        const storedBefore = collectWikiLinks(sourceRow().content);

        const given = (await getWikiPageDetail(org, LOW(), P.source))!.content;
        await updateWikiPage(P.source, { overwrite: true, content: editedFrom(given) }, U.reader, org, LOW());

        // The hidden targets are stored exactly as before (same kind, id and nid), in order.
        const storedAfter = collectWikiLinks(sourceRow().content);
        const hidden = ['nidL3page01', 'nidAlpha001', 'nidClient01', 'nidOpL3_001', 'nidSubjH001', 'nidRecL3_01', 'nidRemoved1', 'nidRed00001'];
        for (const nid of hidden) expect(storedAfter.find((a) => a.nid === nid), nid).toEqual(storedBefore.find((a) => a.nid === nid));
        expect(rowOf('nidL3page01')).toMatchObject({ to_kind: 'page', to_id: P.l3, removed: false });
        // A row that existed keeps its truth: the bound row bound, the removed row removed, the red row red.
        expect(rowOf('nidBound001')).toMatchObject({ to_id: P.bound, label: null });
        expect(rowOf('nidRemoved1')).toMatchObject({ to_id: null, label: null, removed: true });
        expect(rowOf('nidRed00001')).toMatchObject({ to_id: null, label: 'Wanted words' });

        // Both readers read the same links after the save (bar the two seeded targets that are not this org's pages at
        // all, which now read removed rather than live-or-withheld).
        const lowAfter = nodesOf((await getWikiPageDetail(org, LOW(), P.source))!.content);
        const highAfter = nodesOf((await getWikiPageDetail(org, HIGH(), P.source))!.content);
        for (const nid of lowBefore.keys()) {
            if (nid === 'nidForeign1' || nid === 'nidMissing1') continue;
            expect(lowAfter.get(nid), `low ${nid}`).toEqual(lowBefore.get(nid));
            expect(highAfter.get(nid), `high ${nid}`).toEqual(highBefore.get(nid));
        }
        expect(lowAfter.get('nidForeign1')).toEqual({ kind: 'page', nid: 'nidForeign1', state: 'removed' });
        expect(highAfter.get('nidL3page01')).toMatchObject({ id: P.l3, title: PLANTED.l3Title });
    });

    it('a nid the stored body does not hold is dropped; a copy of a hidden node does not make a second link', async () => {
        const given = editedFrom((await getWikiPageDetail(org, LOW(), P.source))!.content);
        given.content.push({ type: 'paragraph', content: [
            { type: WIKI_LINK_NODE, attrs: { kind: 'page', nid: 'nidForged999' } },
            { type: WIKI_LINK_NODE, attrs: { kind: 'page', nid: 'nidL3page01' } },
            { type: WIKI_LINK_NODE, attrs: { kind: 'operation', nid: 'nidAlpha001' } },
        ] });
        await updateWikiPage(P.source, { overwrite: true, content: given }, U.reader, org, LOW());
        const stored = collectWikiLinks(sourceRow().content);
        expect(stored.some((a) => a.nid === 'nidForged999')).toBe(false);
        expect(stored.filter((a) => a.id === P.l3)).toHaveLength(1);
        // Every stored node names a target or carries a red link's words: nothing that names nothing is kept.
        expect(stored.filter((a) => a.id === undefined && a.label === undefined)).toEqual([]);
        expect(stored.filter((a) => a.kind === 'operation' && a.id === undefined)).toEqual([]);
        expect(h.world.tables.wiki_page_links.filter((l) => l.to_id === P.l3)).toHaveLength(1);
    });
});

describe('the acceptance: a level 3 link survives a level 1 save in the v15 editor', () => {
    it('The low editor\'s v15 save keeps it, unseen', async () => {
        const highGiven = (await getWikiPageDetail(org, HIGH(), P.source))!.content as Doc;
        highGiven.content.push({ type: 'paragraph', content: [{ type: 'text', text: 'See ' }, link('page', P.l3, 'nidAccept01')] });
        await updateWikiPage(P.source, { overwrite: true, content: highGiven }, U.high, org, HIGH());
        expect(rowOf('nidAccept01')).toMatchObject({ to_kind: 'page', to_id: P.l3 });

        const lowGiven = (await getWikiPageDetail(org, LOW(), P.source))!.content;
        expect(nodesOf(lowGiven).get('nidAccept01')).toEqual({ kind: 'page', nid: 'nidAccept01' });
        await updateWikiPage(P.source, { overwrite: true, content: asTiptapSendsIt(editedFrom(lowGiven)) }, U.reader, org, LOW());

        expect(rowOf('nidAccept01')).toMatchObject({ to_kind: 'page', to_id: P.l3 });
        expect(nodesOf((await getWikiPageDetail(org, HIGH(), P.source))!.content).get('nidAccept01')).toMatchObject({ id: P.l3, title: PLANTED.l3Title });
        expect(JSON.stringify((await getWikiPageDetail(org, LOW(), P.source))!.content)).not.toContain(PLANTED.l3Title);
    });
});
describe('a source other than a page', () => {
    const LESSON = 'c1000000-0000-4000-8000-000000000001';
    const lessonRows = (o: string) => h.world.tables.wiki_page_links.filter((l) => l.from_kind === 'lesson' && l.from_id === LESSON && l.organization_id === o);

    it('writes the rows of planWikiLinks, replaced by nid, in the caller\'s org only', async () => {
        const plan = await planWikiLinks(org, LOW(), { type: 'doc', content: [{ type: 'paragraph', content: [link('page', P.open, 'nidLesson01'), link('page', undefined, 'nidLesson02', 'To write')] }] }, null, null);
        // Another org's row under the same source id is never touched.
        h.world.tables.wiki_page_links.push({ id: 90, organization_id: OTHER, from_kind: 'lesson', from_page_id: null, from_id: LESSON, nid: 'nidTheirs01', to_kind: 'page', to_id: null, label: 'Theirs', removed: false, required: false, created_at: '2026-01-01T00:00:00Z' });
        await writeLinksFrom(org, 'lesson', LESSON, plan.rows);
        expect(lessonRows(org).map((r) => [r.nid, r.to_id, r.label])).toEqual([['nidLesson01', P.open, null], ['nidLesson02', null, 'To write']]);
        await writeLinksFrom(org, 'lesson', LESSON, plan.rows.slice(0, 1));
        expect(lessonRows(org).map((r) => r.nid)).toEqual(['nidLesson01']);
        await clearLinksFrom(org, 'lesson', LESSON);
        expect(lessonRows(org)).toEqual([]);
        expect(lessonRows(OTHER)).toHaveLength(1);
    });

    it('refuses a page target of another org, and a page source (a page\'s rows are its save\'s)', async () => {
        await expect(writeLinksFrom(org, 'lesson', LESSON, [{ nid: 'nidLesson09', to_kind: 'page', to_id: P.foreign, label: null, removed: false }])).rejects.toThrow(/does not belong/);
        await expect(writeLinksFrom(org, 'page', P.source, [])).rejects.toThrow(/written by its save/);
        await expect(clearLinksFrom(org, 'page', P.source)).rejects.toThrow(/written by its save/);
        expect(lessonRows(org)).toEqual([]);
    });
});
