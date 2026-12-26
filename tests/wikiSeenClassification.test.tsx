import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

// =============================================================================
// The v15 save checks the classification it OPENED on. A page declassified and redacted while a v15 editor sat open used
// to take that editor's untouched save: the body it opened on, redacted words and all, written at the new lower level.
// Now the editor sends the level and caveats its body was read at (the page's own read), and the server answers a
// conflict, writing nothing, overwrite or not, when the page's classification moved since. It is asked only of a writer
// who may read the page as it now is, so the answer tells nobody anything new.
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    getWikiPage: null as unknown as (id: string) => Promise<unknown>,
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../services/apiService', () => ({ default: { getWikiPage: (id: string) => h.getWikiPage(id), uploadOrgMedia: vi.fn(), uploadMedia: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], limitingMarkers: [] }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((s: string) => s, { date: (s: string) => s });
    return {
        useFormatDate: () => fmt,
        useAuth: () => ({ currentUser: { clearanceLevel: { level: 3 }, limitingMarkers: [{ id: 1 }] } }),
    };
});
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ userId }: { userId: number }) => <span>member {userId}</span> }));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, MARK } from './fixtures/wikiWorldSeed';
import WikiPageContent from '../components/views/wiki/WikiPageContent';
import { getWikiPageDetail, updateWikiPage, WIKI_WRITE_GONE_WORDS } from '../lib/db/wiki';
import type { WikiPage } from '../types';

let org: string;
const SECRET = 'GRID 7 FALLBACK CODEWORD';
const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const pageRow = () => h.world.tables.wiki_pages.find((p) => p.id === P.open)!;
const caveats = () => h.world.tables.wiki_page_limiting_markers.filter((m) => m.page_id === P.open).map((m) => Number(m.marker_id));
const treeRow = (): WikiPage => ({
    id: P.open, parentPageId: null, title: 'Open page', classificationLevel: Number(pageRow().classification_level) || 0, sortOrder: 0,
    menuStructureLocked: false, limitingMarkers: caveats().map((id) => ({ id, name: 'Noforn', code: 'NOFORN' })), updatedAt: String(pageRow().updated_at),
});

beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
    // P.open is level 1 and NOFORN; its body holds a NOFORN line.
    Object.assign(pageRow(), { classification_level: 1, content: { type: 'doc', content: [para('Public intro.'), para(SECRET)] } });
    h.world.tables.wiki_page_limiting_markers.push({ page_id: P.open, marker_id: MARK.noforn });
    // The page's own read: the body, at the classification it is read at.
    h.getWikiPage = vi.fn(async () => ({ wikiPage: { ...treeRow(), content: pageRow().content, lastEditorId: 15, createdAt: '2026-01-01T00:00:00Z' } }));
});

const CLEARED = () => viewer(org, { id: U.reader, clearanceLevel: { level: 1 }, limitingMarkers: [{ id: MARK.noforn }] });
const OTHER_WRITER = () => viewer(org, { id: U.high, clearanceLevel: { level: 1 }, limitingMarkers: [{ id: MARK.noforn }] });
const PLAIN_READER = () => viewer(org, { id: U.owner, clearanceLevel: { level: 0 }, limitingMarkers: [] });
const redact = () => updateWikiPage(P.open, { overwrite: true, content: { type: 'doc', content: [para('Public intro.')] }, classificationLevel: 0, markerIds: [] }, U.high, org, OTHER_WRITER());

describe('a declassify-and-redact while a v15 editor is open', () => {
    it('the editor\'s untouched save answers a conflict and writes nothing; the redacted words never reach a plain reader', async () => {
        const onSave = vi.fn(async (_id: string, data: Record<string, unknown>) => updateWikiPage(P.open, data as never, U.reader, org, CLEARED()));
        const props = { allPages: [] as WikiPage[], canEdit: true, canDelete: false, onSave, onDelete: vi.fn() };
        const { rerender } = render(<WikiPageContent page={treeRow()} {...props} />);
        fireEvent.click(await screen.findByText('Edit'));
        await screen.findByText(SECRET);

        expect(await redact()).toMatchObject({ id: P.open });
        const afterRedaction = structuredClone(pageRow());
        rerender(<WikiPageContent page={treeRow()} {...props} />); // wiki_update moves the tree row under the open editor
        await act(async () => { fireEvent.click(screen.getByText('Save')); });

        const data = (onSave.mock.calls[0] as unknown as [string, Record<string, unknown>])[1];
        expect(data).toMatchObject({ seenLevel: 1, seenMarkerIds: [MARK.noforn] });
        expect(await onSave.mock.results[0].value).toMatchObject({ conflict: { reclassified: true } });
        expect(await screen.findByText("This page's classification changed while you were editing")).toBeInTheDocument();
        expect(pageRow()).toEqual(afterRedaction);
        expect(JSON.stringify((await getWikiPageDetail(org, PLAIN_READER(), P.open))?.content)).not.toContain(SECRET);
    });

    it('an editor opened after the change saves as before', async () => {
        await redact();
        const onSave = vi.fn(async (_id: string, data: Record<string, unknown>) => updateWikiPage(P.open, data as never, U.reader, org, CLEARED()));
        render(<WikiPageContent page={treeRow()} allPages={[]} canEdit canDelete={false} onSave={onSave} onDelete={vi.fn()} />);
        fireEvent.click(await screen.findByText('Edit'));
        await screen.findByText('Public intro.');
        await act(async () => { fireEvent.click(screen.getByText('Save')); });
        expect((onSave.mock.calls[0] as unknown as [string, Record<string, unknown>])[1]).toMatchObject({ seenLevel: 0, seenMarkerIds: [] });
        expect(await onSave.mock.results[0].value).toMatchObject({ id: P.open });
    });
});

describe('the server\'s check of the classification an editor opened on', () => {
    const body = { type: 'doc', content: [para(SECRET)] };

    it('a moved level or caveat set answers a conflict, overwrite or not, with or without expectedUpdatedAt; nothing is written', async () => {
        await redact();
        const before = structuredClone(pageRow());
        for (const extra of [{}, { overwrite: true }, { expectedUpdatedAt: String(before.updated_at), overwrite: true }]) {
            expect(await updateWikiPage(P.open, { overwrite: true, content: body, seenLevel: 1, seenMarkerIds: [MARK.noforn], ...extra }, U.reader, org, CLEARED()))
                .toEqual({ conflict: { at: before.updated_at, byId: U.high, reclassified: true } });
            // The caveats alone moved (the level the same) is a conflict too.
            expect(await updateWikiPage(P.open, { overwrite: true, content: body, seenLevel: 0, seenMarkerIds: [MARK.noforn], ...extra }, U.reader, org, CLEARED()))
                .toMatchObject({ conflict: { reclassified: true } });
        }
        expect(pageRow()).toEqual(before);
    });

    it('the classification as it is writes; a writer who may not read the page as it now is gets the one gone answer, not a conflict', async () => {
        expect(await updateWikiPage(P.open, { overwrite: true, content: body, seenLevel: 1, seenMarkerIds: [MARK.noforn] }, U.reader, org, CLEARED())).toMatchObject({ id: P.open });
        // Reclassified to level 3: a level-1 writer is refused as if the page were not there, whatever they say they saw.
        pageRow().classification_level = 3;
        await expect(updateWikiPage(P.open, { overwrite: true, content: body, seenLevel: 1, seenMarkerIds: [MARK.noforn] }, U.reader, org, CLEARED())).rejects.toThrow(WIKI_WRITE_GONE_WORDS);
        await expect(updateWikiPage(P.open, { overwrite: true, content: body, seenLevel: 3, seenMarkerIds: [MARK.noforn] }, U.reader, org, CLEARED())).rejects.toThrow(WIKI_WRITE_GONE_WORDS);
    });

    it('a malformed seen value is refused, never read as a match', async () => {
        await expect(updateWikiPage(P.open, { overwrite: true, content: body, seenLevel: -1 }, U.reader, org, CLEARED())).rejects.toThrow('Invalid seen classification');
        await expect(updateWikiPage(P.open, { overwrite: true, content: body, seenMarkerIds: ['1'] as unknown as number[] }, U.reader, org, CLEARED())).rejects.toThrow('Invalid seen classification');
    });
});
