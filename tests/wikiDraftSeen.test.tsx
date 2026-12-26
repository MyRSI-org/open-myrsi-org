import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';

// =============================================================================
// An opened draft's save names the draft's OWN version and the classification its words were read at (WikiPageEditor,
// draftSaveBasis). Run end to end against the real updateWikiPage, saveWikiDraft and readWikiDrafts on the wikiWorld
// fixture.
// - kept from a reclassified conflict and opened in a fresh editor, it is refused as reclassified (the level-1 words never
//   reach the page declassified to 0), and Overwrite anyway is not offered;
// - kept from a plain conflict, it answers the conflict (a newer page is never overwritten unasked), and Overwrite anyway
//   then writes it, the classification unmoved;
// - a new tab (nothing in memory) reads its classification from the draft's row (045), so all of the above holds there;
// - A re-kept one still keeps none.
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    org: '',
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../services/apiService', () => ({
    default: {
        getWikiPage: async (id: string) => ({ wikiPage: await getWikiPageDetail(h.org, A(), id) }),
        getWikiDrafts: async (which: { page?: string }) => ({ wikiDrafts: await readWikiDrafts(h.org, A(), { pageId: which.page }) }),
        getWikiLinkTargets: async () => ({ wikiLinkTargets: {}, wikiLinkTargetsNarrow: [] }),
        getWikiClassifyPreview: async () => ({ wikiClassifyPreview: { readers: 1 } }),
        uploadOrgMedia: vi.fn(), uploadMedia: vi.fn(),
    },
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], limitingMarkers: [] }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((s: string) => s, { date: (s: string) => s });
    return { useFormatDate: () => fmt, useAuth: () => ({ currentUser: { clearanceLevel: { level: 1 }, limitingMarkers: [] } }) };
});
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ userId }: { userId: number }) => <span>member {userId}</span> }));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U } from './fixtures/wikiWorldSeed';
import { updateWikiPage, getWikiPageDetail } from '../lib/db/wiki';
import { readWikiDrafts, saveWikiDraft } from '../lib/db/wikiDrafts';
import { pageText } from '../lib/wiki/bodyText';
import WikiPageContent from '../components/views/wiki/WikiPageContent';
import type { WikiPage } from '../types';
import { timeBudget } from './helpers/timeBudget';

const A = () => viewer(h.org);
const B = () => viewer(h.org, { id: U.owner });
const body = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const MINE = 'SECRET RENDEZVOUS AT YELA';

/** A (level 1) has the page open in the editor; B then saves it (`declassify`: redacted and declassified to 0). */
async function openThenBSaves(declassify: boolean) {
    h.org = newOrg();
    h.world = makeWorld(seedWiki(h.org));
    const row = () => h.world.tables.wiki_pages.find((p) => p.id === P.source)!;
    Object.assign(row(), { content: body(MINE) });
    const tree = (): WikiPage => ({
        id: P.source, parentPageId: null, title: String(row().title), classificationLevel: Number(row().classification_level) || 0, sortOrder: 0,
        menuStructureLocked: false, limitingMarkers: [], updatedAt: String(row().updated_at),
    });
    const saves: Array<Record<string, unknown>> = [];
    const onSave = vi.fn(async (_id: string, data: Record<string, unknown>) => { saves.push(data); return updateWikiPage(P.source, data as never, U.reader, h.org, A()); });
    const call = vi.fn(async (action: string, payload: Record<string, unknown>) => {
        if (action === 'wiki:save_draft') return saveWikiDraft(h.org, A(), U.reader, payload as never);
        if (action === 'wiki:edit_heartbeat') return { editorIds: [] };
        return {};
    });
    const view = (t: WikiPage) => <WikiPageContent page={t} allPages={[t]} canEdit canDelete={false} onSave={onSave} onDelete={vi.fn()} call={call} />;
    const r = render(view(tree()));
    expect(Number(row().classification_level)).toBe(1);

    fireEvent.click(await screen.findByText('Edit'));
    await screen.findByText(MINE);

    const theirs = declassify ? 'Public summary only' : 'Their rewrite';
    const read = (await getWikiPageDetail(h.org, B(), P.source))!;
    await updateWikiPage(P.source, { content: body(theirs), ...(declassify ? { classificationLevel: 0 } : {}), seenLevel: 1, seenMarkerIds: [], expectedUpdatedAt: read.updatedAt } as never, U.owner, h.org, B());
    expect(Number(row().classification_level)).toBe(declassify ? 0 : 1);

    // A saves: refused, and keeps the words as a draft, then closes the dialog and the editor.
    await act(async () => { fireEvent.click(screen.getByText('Save')); });
    await screen.findByRole('dialog');
    expect(pageText(row().content).excerpt).toBe(theirs);
    await act(async () => { fireEvent.click(screen.getByText('Keep mine as a draft')); });
    await waitFor(() => expect(h.world.tables.wiki_page_drafts?.length ?? 0).toBe(1));
    const draftBase = String(h.world.tables.wiki_page_drafts![0].base_updated_at);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /close/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Back to the page' }));

    /** The tree row moves; A opens the editor again (a fresh read), opens the draft and saves it. */
    const reopenDraftAndSave = async () => {
        r.rerender(view(tree()));
        fireEvent.click(await screen.findByText('Edit'));
        await screen.findByText(theirs);
        fireEvent.click(await screen.findByText('Open it'));
        await screen.findByText(MINE);
        await act(async () => { fireEvent.click(screen.getByText('Save')); });
        return screen.findByRole('dialog');
    };
    return { row, saves, draftBase, theirs, reopenDraftAndSave };
}

describe('an opened draft saves against its own version and classification', () => {
    it('the row keeps what the editor last showed its author', async () => {
        const w = await openThenBSaves(true);
        expect(h.world.tables.wiki_page_drafts![0]).toMatchObject({ seen_level: 1, seen_caveats: [] });
        expect(pageText(w.row().content).excerpt).toBe('Public summary only');
    }, timeBudget(30_000));

    it('kept from a reclassified conflict: refused as reclassified, and the level-1 words never reach the page at 0', async () => {
        const w = await openThenBSaves(true);
        const dialog = await w.reopenDraftAndSave();
        expect(dialog).toHaveTextContent("This page's classification changed while you were editing");
        expect(within(dialog).queryByText('Overwrite anyway')).toBeNull();
        const last = w.saves[w.saves.length - 1];
        expect(last).toMatchObject({ seenLevel: 1, seenMarkerIds: [] });
        expect(Date.parse(String(last.expectedUpdatedAt))).toBe(Date.parse(w.draftBase));
        expect(pageText(w.row().content).excerpt).toBe('Public summary only');
        expect(Number(w.row().classification_level)).toBe(0);
    }, timeBudget(30_000));

    it('kept from a plain conflict: a newer page answers the conflict, and Overwrite anyway then writes it', async () => {
        const w = await openThenBSaves(false);
        const dialog = await w.reopenDraftAndSave();
        expect(dialog).toHaveTextContent('saved this page while you were editing');
        expect(pageText(w.row().content).excerpt).toBe('Their rewrite');
        await act(async () => { fireEvent.click(within(dialog).getByText('Overwrite anyway')); });
        await waitFor(() => expect(pageText(w.row().content).excerpt).toBe(MINE));
        expect(Number(w.row().classification_level)).toBe(1);
    }, timeBudget(30_000));

    it('a new tab: nothing in memory, the row says what was seen, so Overwrite anyway is offered on a plain conflict', async () => {
        // The first describe's first test proved the refusal; this one reads the pair back through the read a reload makes.
        const w = await openThenBSaves(false);
        const { draft } = await readWikiDrafts(h.org, A(), { pageId: P.source });
        expect(draft?.seen).toEqual({ level: 1, markerIds: [] });
        const dialog = await w.reopenDraftAndSave();
        expect(within(dialog).getByText('Overwrite anyway')).toBeInTheDocument();
    }, timeBudget(30_000));

    it('The editor cannot vouch for it', async () => {
        const w = await openThenBSaves(true);
        Object.assign(h.world.tables.wiki_page_drafts![0], { seen_level: null, seen_caveats: null });
        const dialog = await w.reopenDraftAndSave();
        await act(async () => { fireEvent.click(within(dialog).getByText('Keep mine as a draft')); });
        await waitFor(() => expect(h.world.tables.wiki_page_drafts![0].saved_at).toBeTruthy());
        expect(h.world.tables.wiki_page_drafts).toHaveLength(1);
        expect(h.world.tables.wiki_page_drafts![0]).toMatchObject({ seen_level: null, seen_caveats: null });
    }, timeBudget(30_000));

    it('The conflict, and never an overwrite', async () => {
        const w = await openThenBSaves(true);
        Object.assign(h.world.tables.wiki_page_drafts![0], { seen_level: null, seen_caveats: null });
        const dialog = await w.reopenDraftAndSave();
        expect(dialog).toHaveTextContent('saved this page while you were editing');
        expect(within(dialog).queryByText('Overwrite anyway')).toBeNull();
        expect(dialog).toHaveTextContent('Your draft was kept from an earlier version of the page, so it cannot replace this one.');
        expect(w.saves.some((s) => s.overwrite === true)).toBe(false);
        expect(pageText(w.row().content).excerpt).toBe('Public summary only');
        expect(Number(w.row().classification_level)).toBe(0);
    }, timeBudget(30_000));
});
