import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// No reading record: no read returns who marked a page, and no read carries a per-member figure. The marks of members
// planted with distinctive ids never surface in the tree, the page (an editor's included, reasons and all), Linked from,
// Wanted, the export or a mark's own answer; and no read of wiki_page_marks selects who (its member is only ever a
// filter: the viewer's own marks).
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    spine: null as unknown as ReturnType<typeof import('./fixtures/wikiNoticeSpine').wikiNoticeSpine>,
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: (i: Record<string, unknown>) => h.spine.notify(i),
    resolveNotifications: (i: Record<string, unknown>) => h.spine.resolveNotifications(i),
}));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async () => false,
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, ROLE } from './fixtures/wikiWorldSeed';
import { wikiNoticeSpine } from './fixtures/wikiNoticeSpine';
import { markWikiPage, unmarkWikiPage, markWikiPageChecked } from '../lib/db/wikiMarks';
import { readWikiWanted, readWikiBacklinks } from '../lib/db/wikiHome';
import { getWikiPages, getWikiPageDetail, exportWikiPages } from '../lib/db/wiki';

/** Members whose marks are planted: ids that appear nowhere else in the world. */
const PLANTED = [70707, 80808, 90909];
let org: string;

beforeEach(() => {
    org = newOrg();
    const rows = seedWiki(org);
    for (const id of PLANTED) rows.users.push({ id, organization_id: org, name: `Planted ${id}`, display_name: null, role_id: ROLE.member, deleted_at: null, clearance_level_id: null, clearance_reviewed_at: null });
    const mark = (id: number, kind: string, extra: Row = {}): Row => ({ organization_id: org, page_id: P.open, user_id: id, kind, reason: null, note: null, created_at: `2026-03-0${PLANTED.indexOf(id) + 1}T00:00:00Z`, ...extra });
    rows.wiki_page_marks = [
        mark(70707, 'helped'), mark(80808, 'helped'), mark(80808, 'stale', { reason: 'game_changed', note: 'Patch 4.1 moved it' }), mark(90909, 'stale'),
    ];
    // P.source links P.open live, so Linked from and the detail carry a row.
    rows.wiki_page_links.push({ id: 9, organization_id: org, from_kind: 'page', from_page_id: P.source, from_id: P.source, nid: 'nidOpen001', to_kind: 'page', to_id: P.open, label: null, removed: false, required: false, created_at: '2026-01-01T00:00:00Z' });
    Object.assign(rows.wiki_pages.find((p) => p.id === P.open)!, { helped_count: 2, stale_count: 2 });
    h.world = makeWorld(rows);
    h.spine = wikiNoticeSpine(() => h.world);
});

const carries = (v: unknown): number[] => PLANTED.filter((id) => new RegExp(`\\b${id}\\b`).test(JSON.stringify(v)));

describe('no read returns who marked, and none carries a per-member figure', () => {
    it('every read a reader and an editor make, and every mark\'s answer, names none of the members who marked', async () => {
        const editor = viewer(org, { id: U.high, clearanceLevel: { level: 3 } });
        const outs: unknown[] = [
            await getWikiPages(org, viewer(org)),
            await getWikiPageDetail(org, viewer(org), P.open),
            await getWikiPageDetail(org, editor, P.open),
            await readWikiBacklinks(org, viewer(org), P.open),
            await readWikiWanted(org, viewer(org)),
            await exportWikiPages(org, editor),
            await markWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'helped' }),
            await unmarkWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'helped' }),
            await markWikiPageChecked(org, editor, U.high, { pageId: P.open }),
        ];
        for (const out of outs) expect(carries(out)).toEqual([]);
        // The counts are about the page: the editor saw two helped and two out of date, and the reasons without who.
        const detail = outs[2] as { helpedCount: number; staleCount: number; staleReasons: unknown[] };
        expect(detail).toMatchObject({ helpedCount: 2, staleCount: 2 });
        expect(detail.staleReasons).toHaveLength(2);
        for (const r of detail.staleReasons) expect(Object.keys(r as object).sort()).toEqual(['note', 'reason']);
    });

    it('no read of the marks selects who marked; the member is only a filter, the viewer\'s own', async () => {
        const editor = viewer(org, { id: U.high, clearanceLevel: { level: 3 } });
        await getWikiPageDetail(org, editor, P.open);
        await markWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'stale' });
        await unmarkWikiPage(org, viewer(org), U.reader, { pageId: P.open, kind: 'stale' });
        const reads = h.world.reads('wiki_page_marks').filter((r) => r.select && !r.calls.some((c) => c[0] === 'delete' || c[0] === 'upsert' || c[0] === 'update'));
        expect(reads.length).toBeGreaterThan(0);
        for (const r of reads) {
            expect(r.select).not.toMatch(/\buser_id\b|\bcreated_at\b/);
            const byMember = r.calls.filter((c) => c[0] === 'eq' && c[1] === 'user_id');
            for (const c of byMember) expect([U.reader, U.high]).toContain(c[2]);
        }
    });
});
