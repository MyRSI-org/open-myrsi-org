import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Every Wiki write is clearance-gated (a writer must be able to read what they write, level AND caveats), over a
// PostgREST-shaped fake that evaluates the queries and models 034's wiki_write_page (tests/fixtures/wikiWorld.ts).
//   - create: the level within the author's clearance as it reads, every caveat this org's AND held, the parent this
//     org's AND readable, each refused BEFORE the write (no wiki_write_page call); the writer's level and caveats go to
//     the write as its own backstop;
//   - update: the page as it is must be readable (a markerIds: [] declassification of a compartment the writer lacks is
//     refused, as is a plain title edit); a new level or caveat within the writer's own; the level written is the level
//     validated (2.7 -> 2);
//   - delete and reorder: the same read gate, the whole batch refused when one page is unreadable;
//   - a NEW link names only a target in the org that the writer may see (each kind's own gate as theirs): anything else
//     saves as a red link (a page) or plain text (any other kind), the same for foreign, missing and unreadable.
// History: the write path once gated the level but never the page's CURRENT caveats, so a wiki:edit_page holder without
// marker M could post `markerIds: []` and declassify that compartment for the whole org.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, MARK, OP, PLANTED, link } from './fixtures/wikiWorldSeed';
import { createWikiPage, updateWikiPage, deleteWikiPage, reorderWikiPages, WIKI_NOT_HELD_CAVEAT_WORDS } from '../lib/db/wiki';
import { collectWikiLinks } from '../lib/wiki/linkNode';

let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
});

const pageRow = (id: string) => h.world.tables.wiki_pages.find((p) => p.id === id);
const caveatsOf = (id: string) => h.world.tables.wiki_page_limiting_markers.filter((m) => m.page_id === id).map((m) => m.marker_id);
const writes = () => h.world.rpcs.filter((r) => r.fn === 'wiki_write_page');
const GONE = /does not belong to this organization/i;
const body = (text: string, ...nodes: unknown[]) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }, ...nodes] }] });

describe('create: the author\'s authority, before any write', () => {
    it('refuses a level above the author\'s clearance as it reads, and fails closed without a viewer', async () => {
        await expect(createWikiPage({ title: 'Too high', classificationLevel: 2 }, U.reader, org, viewer(org))).rejects.toThrow(/above your own clearance/i);
        await expect(createWikiPage({ title: 'No viewer', classificationLevel: 1 }, U.reader, org, undefined)).rejects.toThrow(/above your own clearance/i);
        expect(writes()).toEqual([]);
    });

    it('refuses a caveat the author does not hold, and one of another org', async () => {
        await expect(createWikiPage({ title: 'Alpha', markerIds: [MARK.alpha] }, U.reader, org, viewer(org))).rejects.toThrow(WIKI_NOT_HELD_CAVEAT_WORDS);
        await expect(createWikiPage({ title: 'Theirs', markerIds: [MARK.foreign] }, U.reader, org, viewer(org, { limitingMarkers: [{ id: MARK.foreign }] })))
            .rejects.toThrow(/limiting markers do not belong/i);
        expect(writes()).toEqual([]);
    });

    it('refuses a parent the author may not read, as it refuses another org\'s', async () => {
        await expect(createWikiPage({ title: 'Under L3', parentPageId: P.l3 }, U.reader, org, viewer(org))).rejects.toThrow(/parent page does not belong/i);
        await expect(createWikiPage({ title: 'Under foreign', parentPageId: P.foreign }, U.reader, org, viewer(org))).rejects.toThrow(/parent page does not belong/i);
        expect(writes()).toEqual([]);
    });

    it('writes a page the author may read, under a readable parent, with the caveats they hold; the write carries their level and caveats', async () => {
        const v = viewer(org, { limitingMarkers: [{ id: MARK.noforn }] });
        const made = await createWikiPage({ title: 'Field notes', classificationLevel: 1, markerIds: [MARK.noforn], parentPageId: P.open, content: body('Hello there') }, U.reader, org, v);
        const row = pageRow(made.id)!;
        expect(row).toMatchObject({ title: 'Field notes', classification_level: 1, parent_page_id: P.open, excerpt: 'Hello there', word_count: 2 });
        expect(caveatsOf(made.id)).toEqual([MARK.noforn]);
        expect(writes()[0].args).toMatchObject({ p_reader_level: 1, p_reader_held: [MARK.noforn], p_page: null });
    });
});

describe('update: the page as it is, and the classification authority', () => {
    it('refuses a markerIds: [] declassification from a writer lacking the page\'s caveat; the caveat stays', async () => {
        await expect(updateWikiPage(P.alpha, { overwrite: true, markerIds: [] }, U.reader, org, viewer(org))).rejects.toThrow(GONE);
        expect(writes()).toEqual([]);
        expect(caveatsOf(P.alpha)).toEqual([MARK.alpha]);
    });

    it('allows it from a writer who holds the caveat', async () => {
        await updateWikiPage(P.alpha, { overwrite: true, markerIds: [] }, U.reader, org, viewer(org, { limitingMarkers: [{ id: MARK.alpha }] }));
        expect(caveatsOf(P.alpha)).toEqual([]);
    });

    it('gates a plain title edit too, and a page above the writer\'s level, and fails closed without a viewer', async () => {
        await expect(updateWikiPage(P.alpha, { overwrite: true, title: 'new' }, U.reader, org, viewer(org))).rejects.toThrow(GONE);
        await expect(updateWikiPage(P.l3, { overwrite: true, title: 'new' }, U.reader, org, viewer(org))).rejects.toThrow(GONE);
        await expect(updateWikiPage(P.source, { overwrite: true, title: 'new' }, U.reader, org, undefined)).rejects.toThrow(GONE);
        expect(writes()).toEqual([]);
        expect(pageRow(P.l3)!.title).toBe(PLANTED.l3Title);
    });

    it('refuses a foreign, missing or malformed page in the same words', async () => {
        for (const id of [P.foreign, P.missing, 'not-a-page']) {
            await expect(updateWikiPage(id, { overwrite: true, title: 'new' }, U.reader, org, viewer(org))).rejects.toThrow(GONE);
        }
        expect(writes()).toEqual([]);
    });

    it('refuses raising the level above the writer\'s, and adding a caveat they do not hold', async () => {
        await expect(updateWikiPage(P.open, { overwrite: true, classificationLevel: 2 }, U.reader, org, viewer(org))).rejects.toThrow(/not cleared to change/i);
        await expect(updateWikiPage(P.open, { overwrite: true, markerIds: [MARK.alpha] }, U.reader, org, viewer(org))).rejects.toThrow(WIKI_NOT_HELD_CAVEAT_WORDS);
        expect(writes()).toEqual([]);
    });

    it('writes the level it validated (2.7 -> 2, -1 -> 0, junk -> 0) and leaves the level and caveats alone when they are not sent', async () => {
        const v = viewer(org, { clearanceLevel: { level: 3 } });
        for (const [sent, stored] of [[2.7, 2], [-1, 0], ['3abc', 0], [3, 3]] as const) {
            await updateWikiPage(P.open, { overwrite: true, classificationLevel: sent as unknown as number }, U.reader, org, v);
            expect(pageRow(P.open)!.classification_level).toBe(stored);
        }
        h.world.rpcs = [];
        await updateWikiPage(P.open, { overwrite: true, title: 'Renamed' }, U.reader, org, v);
        expect(writes()[0].args.p_fields).not.toHaveProperty('classification_level');
        expect(writes()[0].args.p_caveats).toBeNull();
    });
});

describe('delete and reorder: the same read gate', () => {
    it('delete refuses a page the writer may not read; a cleared writer deletes it', async () => {
        await expect(deleteWikiPage(P.alpha, org, viewer(org))).rejects.toThrow(GONE);
        expect(pageRow(P.alpha)).toBeDefined();
        await deleteWikiPage(P.alpha, org, viewer(org, { limitingMarkers: [{ id: MARK.alpha }] }));
        expect(pageRow(P.alpha)).toBeUndefined();
    });

    it('reorder refuses the whole batch when one page is unreadable, and writes none of it', async () => {
        await expect(reorderWikiPages([{ id: P.open, sortOrder: 5 }, { id: P.alpha, sortOrder: 6 }], org, viewer(org))).rejects.toThrow(GONE);
        expect(pageRow(P.open)!.sort_order).toBe(0);
        await reorderWikiPages([{ id: P.open, sortOrder: 5 }], org, viewer(org));
        // A place, never a number to store: past the end is last. Its three shown siblings at the true top level tie at 0, so
        // the first keeps 0 and the others go past every top-level page's order (0): 1, then 2 (P.child, under a withheld
        // parent, is listed apart and never counted).
        expect(pageRow(P.open)!.sort_order).toBe(2);
    });

    it('reorder reports a failed write, and caps the batch before any write', async () => {
        h.world.failOn = (table, verb) => (table === 'wiki_pages' && verb === 'update' ? { code: '22P02', message: 'invalid input syntax' } : null);
        await expect(reorderWikiPages([{ id: P.open, sortOrder: 1 }], org, viewer(org))).rejects.toThrow();
        h.world.failOn = () => null;
        const tooMany = Array.from({ length: 201 }, (_, i) => ({ id: `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`, sortOrder: i }));
        await expect(reorderWikiPages(tooMany, org, viewer(org))).rejects.toThrow(/more than 200/);
    });
});

describe('a new link names only what the writer may see, in the org', () => {
    it('a page the writer cannot read, another org\'s or a missing one saves as a red link with their words; a readable one live', async () => {
        await updateWikiPage(P.open, { overwrite: true,
            content: body('See ',
                link('page', P.l3, 'nidNewL3_01', 'My words one'),
                link('page', P.foreign, 'nidNewFor01', 'My words two'),
                link('page', P.missing, 'nidNewMis01', 'My words three'),
                link('page', P.bound, 'nidNewOk_01')),
        }, U.reader, org, viewer(org));
        const nodes = collectWikiLinks(pageRow(P.open)!.content);
        expect(nodes).toEqual([
            { kind: 'page', nid: 'nidNewL3_01', label: 'My words one' },
            { kind: 'page', nid: 'nidNewFor01', label: 'My words two' },
            { kind: 'page', nid: 'nidNewMis01', label: 'My words three' },
            { kind: 'page', id: P.bound, nid: 'nidNewOk_01' },
        ]);
        const rows = h.world.tables.wiki_page_links.filter((l) => l.from_id === P.open);
        expect(rows.map((r) => [r.nid, r.to_id, r.label])).toEqual([
            ['nidNewL3_01', null, 'My words one'], ['nidNewFor01', null, 'My words two'], ['nidNewMis01', null, 'My words three'], ['nidNewOk_01', P.bound, null],
        ]);
        // No title of the unreadable page reached the store.
        expect(JSON.stringify(h.world.tables.wiki_page_links)).not.toContain(PLANTED.l3Title);
    });

    it('any other kind the writer cannot see, or not in the org as a target, saves as plain text of their words', async () => {
        await updateWikiPage(P.open, { overwrite: true,
            content: body('Ops: ', link('operation', OP.l3, 'nidOpHigh01', 'that op'), link('member', String(U.client), 'nidCli0001', 'that client'),
                link('member', String(U.departed), 'nidGone0001', 'gone member'), link('operation', OP.open, 'nidOpOpen01')),
        }, U.reader, org, viewer(org));
        const stored = pageRow(P.open)!.content as { content: Array<{ content: Array<Record<string, unknown>> }> };
        expect(stored.content[0].content).toEqual([
            { type: 'text', text: 'Ops: ' }, { type: 'text', text: 'that op' }, { type: 'text', text: 'that client' }, { type: 'text', text: 'gone member' },
            { type: 'wikilink', attrs: { kind: 'operation', id: OP.open, nid: 'nidOpOpen01' } },
        ]);
    });
});
