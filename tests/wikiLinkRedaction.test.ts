import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A link's target never leaks through a page a reader may read. A body is projected per reader on the server: a target the
// reader may not read leaves as { kind, nid } (no title, no id, no level, no label), every one the same whatever the
// reason (above their clearance, a caveat they lack, another org's, missing, a Client); only a red link carries words; the
// link row wins over the stored node (a red link bound later reads live). Pinned on the reads that carry bodies: the
// page's own read (getWikiPageDetail, subset `wiki_page`) and the projection itself, over a PostgREST-shaped fake that
// evaluates the gate.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, PLANTED, U, SOURCE_BODY, link, doc } from './fixtures/wikiWorldSeed';
import { getWikiPageDetail, getWikiPages, updateWikiPage } from '../lib/db/wiki';
import { projectDocForReader, restoreWithheldNodes } from '../lib/db/wikiLinks';
import { collectWikiLinks } from '../lib/wiki/linkNode';

let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
});

type Node = { type: string; attrs: Record<string, unknown> };
const nodesOf = (d: unknown): Node[] => {
    const out: Node[] = [];
    const walk = (n: unknown) => {
        if (!n || typeof n !== 'object') return;
        const o = n as { type?: string; attrs?: Record<string, unknown>; content?: unknown[] };
        if (o.type === 'wikilink') out.push(o as Node);
        (o.content ?? []).forEach(walk);
    };
    walk(d);
    return out;
};
const byNid = (d: unknown) => new Map(nodesOf(d).map((n) => [n.attrs.nid as string, n.attrs]));

describe('the page read (wiki_page) projects its body for the reader', () => {
    it('a level-1 reader without the Alpha caveat: no title, id or label of anything they may not read, anywhere in the answer', async () => {
        const page = await getWikiPageDetail(org, viewer(org), P.source);
        expect(page).not.toBeNull();
        const wire = JSON.stringify(page);
        for (const words of [PLANTED.l3Title, PLANTED.alphaTitle, PLANTED.foreignTitle, PLANTED.clientName, PLANTED.l3OpName, PLANTED.l3RecordSummary, PLANTED.hiddenSubjectHandle]) {
            expect(wire, `"${words}" left the server`).not.toContain(words);
        }
        for (const id of [P.l3, P.alpha, P.foreign, P.missing, String(U.client)]) expect(wire).not.toContain(id);
        // The stored words of a red link that was later bound never leave.
        expect(wire).not.toContain('Old red words');
    });

    it('every withheld node has the same shape, { kind, nid } and nothing else, whatever the reason', async () => {
        const page = await getWikiPageDetail(org, viewer(org), P.source);
        const nodes = byNid(page?.content);
        for (const nid of ['nidL3page01', 'nidAlpha001', 'nidForeign1', 'nidMissing1']) {
            expect(nodes.get(nid), nid).toEqual({ kind: 'page', nid });
        }
        expect(nodes.get('nidClient01')).toEqual({ kind: 'member', nid: 'nidClient01' });
        expect(nodes.get('nidOpL3_001')).toEqual({ kind: 'operation', nid: 'nidOpL3_001' });
        expect(nodes.get('nidSubjH001')).toEqual({ kind: 'subject', nid: 'nidSubjH001' });
        expect(nodes.get('nidRecL3_01')).toEqual({ kind: 'record', nid: 'nidRecL3_01' });
    });

    it('a readable target reads live; a red link carries its words; a removed one says removed and nothing else', async () => {
        const page = await getWikiPageDetail(org, viewer(org), P.source);
        const nodes = byNid(page?.content);
        expect(nodes.get('nidOpen001')).toEqual({ kind: 'page', id: P.open, nid: 'nidOpen001', title: 'Open page', meta: 'doctrine' });
        expect(nodes.get('nidMember01')).toEqual({ kind: 'member', id: String(U.high), nid: 'nidMember01', title: 'H. Fifteen', meta: null });
        expect(nodes.get('nidDepart01')).toMatchObject({ kind: 'member', title: 'Former member 4821' });
        expect(nodes.get('nidRed00001')).toEqual({ kind: 'page', nid: 'nidRed00001', label: 'Wanted words' });
        expect(nodes.get('nidRemoved1')).toEqual({ kind: 'page', nid: 'nidRemoved1', state: 'removed' });
    });

    it('the link row wins over the stored node: a red link bound since reads live under the page that now holds it', async () => {
        const page = await getWikiPageDetail(org, viewer(org), P.source);
        expect(byNid(page?.content).get('nidBound001')).toEqual({ kind: 'page', id: P.bound, nid: 'nidBound001', title: 'Bound since', meta: 'plain' });
    });

    it('a reader cleared to level 3 and holding Alpha reads both pages live (the gate is the reader\'s, not a blanket strip)', async () => {
        const page = await getWikiPageDetail(org, viewer(org, { clearanceLevel: { level: 3 }, limitingMarkers: [{ id: 2 }] }), P.source);
        const nodes = byNid(page?.content);
        expect(nodes.get('nidL3page01')).toMatchObject({ id: P.l3, title: PLANTED.l3Title });
        expect(nodes.get('nidAlpha001')).toMatchObject({ id: P.alpha, title: PLANTED.alphaTitle });
        // Another org's and a missing page stay withheld for everyone.
        expect(nodes.get('nidForeign1')).toEqual({ kind: 'page', nid: 'nidForeign1' });
        expect(nodes.get('nidMissing1')).toEqual({ kind: 'page', nid: 'nidMissing1' });
    });
});

describe('a parent the reader may not read is withheld too', () => {
    it('the tree and the page show a page under a hidden parent at the top of the reader\'s tree, never the parent\'s id', async () => {
        const tree = await getWikiPages(org, viewer(org));
        expect(tree.pages.find((p) => p.id === P.child)?.parentPageId).toBeNull();
        expect(JSON.stringify(tree)).not.toContain(P.l3);
        expect((await getWikiPageDetail(org, viewer(org), P.child))?.parentPageId).toBeNull();
        // A reader cleared for the parent sees it.
        const cleared = viewer(org, { clearanceLevel: { level: 3 } });
        expect((await getWikiPages(org, cleared)).pages.find((p) => p.id === P.child)?.parentPageId).toBe(P.l3);
        expect((await getWikiPageDetail(org, cleared, P.child))?.parentPageId).toBe(P.l3);
    });

    it('the "no parent" that reader\'s editor sends back keeps the hidden parent; a reader cleared for it may still move the page', async () => {
        await updateWikiPage(P.child, { overwrite: true, parentPageId: null }, U.reader, org, viewer(org));
        expect(h.world.tables.wiki_pages.find((p) => p.id === P.child)?.parent_page_id).toBe(P.l3);
        await updateWikiPage(P.child, { overwrite: true, parentPageId: null }, U.high, org, viewer(org, { id: U.high, clearanceLevel: { level: 3 } }));
        expect(h.world.tables.wiki_pages.find((p) => p.id === P.child)?.parent_page_id).toBeNull();
    });
});

describe('the projection itself', () => {
    it('the same unreadable target reads the same whatever the stored node carried (a forged label never leaves)', async () => {
        const forged = doc(link('page', P.l3, 'nidForged01', 'I typed this title'), link('operation', 'not-a-uuid', 'nidBadId001'));
        const out = await projectDocForReader(org, viewer(org), forged);
        const nodes = byNid(out);
        expect(nodes.get('nidForged01')).toEqual({ kind: 'page', nid: 'nidForged01' });
        expect(nodes.get('nidBadId001')).toEqual({ kind: 'operation', nid: 'nidBadId001' });
        expect(JSON.stringify(out)).not.toContain('I typed this title');
    });

    it('a stored body\'s nodes all come back, in order, one for one (nothing dropped, nothing added)', async () => {
        const out = await projectDocForReader(org, viewer(org), SOURCE_BODY, { kind: 'reader' }, { fromKind: 'page', fromId: P.source });
        expect(nodesOf(out).map((n) => n.attrs.nid)).toEqual(collectWikiLinks(SOURCE_BODY).map((a) => a.nid));
    });

    it('no reader resolves nothing: a missing viewer reads every target withheld', async () => {
        const out = await projectDocForReader(org, null, SOURCE_BODY);
        for (const n of nodesOf(out)) expect(n.attrs.id).toBeUndefined();
    });
});

describe('the round trip (restoreWithheldNodes): what the editor got back is put back as stored', () => {
    it('a withheld or removed node is restored from the stored body by its nid; an unknown nid is dropped; red and live nodes stay as sent', async () => {
        const projected = await projectDocForReader(org, viewer(org), SOURCE_BODY, { kind: 'reader' }, { fromKind: 'page', fromId: P.source });
        // The editor sends the projection back, plus a forged withheld node naming a nid the page never held, and a new live link.
        const sent = doc(...nodesOf(projected), link('page', undefined, 'nidForgedXX'), link('page', P.open, 'nidNewLink1'));
        const restored = restoreWithheldNodes(sent, SOURCE_BODY);
        const back = byNid(restored);
        expect(back.get('nidL3page01')).toEqual({ kind: 'page', id: P.l3, nid: 'nidL3page01' });
        expect(back.get('nidClient01')).toEqual({ kind: 'member', id: String(U.client), nid: 'nidClient01' });
        expect(back.get('nidRemoved1')).toEqual({ kind: 'page', id: P.child, nid: 'nidRemoved1' });
        expect(back.has('nidForgedXX')).toBe(false);
        expect(back.get('nidNewLink1')).toEqual({ kind: 'page', id: P.open, nid: 'nidNewLink1' });
        expect(back.get('nidRed00001')).toEqual({ kind: 'page', nid: 'nidRed00001', label: 'Wanted words' });
        // A withheld node cannot change its kind on the way back.
        expect(byNid(restoreWithheldNodes(doc({ type: 'wikilink', attrs: { kind: 'member', nid: 'nidL3page01' } }), SOURCE_BODY)).size).toBe(0);
    });
});

describe('the outsider mode (built here, called by nothing yet)', () => {
    it('pages in the set at or under the level with no caveat outside the travelling ones read live; every other node is its kind word alone', async () => {
        const out = await projectDocForReader(org, viewer(org, { clearanceLevel: { level: 5 }, limitingMarkers: [{ id: 2 }] }), SOURCE_BODY, {
            kind: 'outsider', pageIds: new Set([P.open, P.l3, P.alpha]), maxLevel: 1, travellingCaveatIds: new Set([1]),
        }, { fromKind: 'page', fromId: P.source });
        const nodes = byNid(out);
        expect(nodes.get('nidOpen001')).toMatchObject({ id: P.open, title: 'Open page' });
        expect(nodes.get('nidL3page01')).toEqual({ kind: 'page', nid: 'nidL3page01' });
        expect(nodes.get('nidAlpha001')).toEqual({ kind: 'page', nid: 'nidAlpha001' });
        expect(nodes.get('nidMember01')).toEqual({ kind: 'member', nid: 'nidMember01' });
        expect(nodes.get('nidRed00001')).toEqual({ kind: 'page', nid: 'nidRed00001' });
        expect(nodes.get('nidRemoved1')).toEqual({ kind: 'page', nid: 'nidRemoved1' });
        expect(JSON.stringify(out)).not.toContain('Wanted words');
    });
});
