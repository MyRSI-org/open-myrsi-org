import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

// =============================================================================
// The v15 tree's drag reorder at the top level, end to end: the reader's tree from getWikiPages over the fake world, the
// v15 WikiPageTree, a drag of one top-level page after another, and the pairs it sends handed to reorderWikiPages. A page
// listed apart (a withheld ancestor) shows no parent, so the drop took it as a top-level sibling, sent it, and the server
// refused the whole batch in the Elsewhere words, which WikiView only logs: the drag did nothing.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U } from './fixtures/wikiWorldSeed';
import { createWikiPage, getWikiPages, reorderWikiPages } from '../lib/db/wiki';
import WikiPageTree from '../components/views/wiki/WikiPageTree';

const empty = { type: 'doc', content: [] };
const dt = () => ({ dataTransfer: { effectAllowed: '', dropEffect: '', setData: () => undefined, getData: () => '' } });

/** Drag the first top-level page after the second; answer what was sent, the server's answer and the top level after. */
async function dragFirstAfterSecond(withApart: boolean) {
    const org = newOrg();
    const rows = seedWiki(org);
    // Without a page listed apart: the page under the level-3 parent sits at the top instead.
    if (!withApart) rows.wiki_pages.find((p) => p.id === P.child)!.parent_page_id = null;
    h.world = makeWorld(rows);
    const W = viewer(org);
    // A page under a readable page, so the tree holds a page that is not at the top (any real wiki does).
    await createWikiPage({ title: 'Nested', parentPageId: P.open, content: empty }, U.reader, org, W);
    const pages = (await getWikiPages(org, W)).pages;
    const titleOf = (id: string) => pages.find((p) => p.id === id)?.title;
    const top = pages.filter((p) => !p.parentPageId && !p.elsewhere).sort((a, b) => a.sortOrder - b.sortOrder);
    let sent: Array<{ id: string; sortOrder: number }> = [];
    render(<WikiPageTree pages={pages} selectedPageId={null} onSelect={() => undefined} onReorder={(u) => { sent = u; }} canEdit />);
    const rowOf = (title: string) => screen.getAllByText(title)[0].closest('[draggable]') as HTMLElement;
    fireEvent.dragStart(rowOf(top[0].title), dt());
    fireEvent.dragOver(rowOf(top[1].title), { ...dt(), clientY: 0 });
    fireEvent.drop(rowOf(top[1].title), dt());
    cleanup();
    let answer = 'not sent';
    if (sent.length > 0) {
        try { await reorderWikiPages(sent, org, W); answer = 'accepted'; } catch (e) { answer = (e as Error).message; }
    }
    const after = (await getWikiPages(org, W)).pages;
    return {
        apart: pages.filter((p) => p.elsewhere).map((p) => p.title),
        sent: sent.map((s) => titleOf(s.id)),
        answer,
        topAfter: after.filter((p) => !p.parentPageId && !p.elsewhere).map((p) => p.title),
        apartAfter: after.filter((p) => p.elsewhere).map((p) => p.title),
    };
}

describe('the v15 top-level drag reorder with a page listed apart', () => {
    it('without one: the drag reorders', async () => {
        const r = await dragFirstAfterSecond(false);
        expect(r.apart).toEqual([]);
        expect(r.answer).toBe('accepted');
        expect(r.topAfter.slice(0, 2)).toEqual(['Open page', 'Source page']);
    });

    it('with one: the drag sends only the true top-level pages and reorders them; the page listed apart stays apart', async () => {
        const r = await dragFirstAfterSecond(true);
        expect(r.apart).toEqual(['Child page']);
        expect(r.sent).not.toContain('Child page');
        expect(r.answer).toBe('accepted');
        expect(r.topAfter).toEqual(['Open page', 'Source page', 'Bound since']);
        expect(r.apartAfter).toEqual(['Child page']);
    });
});
