import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';

// =============================================================================
// The stamp is REQUIRED. An update names the version it started from (`expectedUpdatedAt`): a newer page answers a conflict
// with who and when and nothing is written; a save naming no version is refused in words before anything is written, unless
// the writer chose Overwrite anyway (`overwrite: true`). Every caller sends it: the page's editor (the version of the read it
// opened on; Overwrite anyway keeps it and adds `overwrite`) and the import's overwrite (the version its gated read saw: a
// page saved in between is `changedMeanwhile` and keeps its words). Nothing else calls the save (the home's welcome,
// Government's documents and the operator's posts save through their own actions).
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
        useAuth: () => ({ currentUser: { clearanceLevel: { level: 1 }, limitingMarkers: [] } }),
    };
});
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ userId }: { userId: number }) => <span>member {userId}</span> }));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U } from './fixtures/wikiWorldSeed';
import { updateWikiPage, getWikiPageDetail, importWikiPages, WIKI_SAVE_STAMP_WORDS } from '../lib/db/wiki';
import { pageText } from '../lib/wiki/bodyText';
import WikiPageContent from '../components/views/wiki/WikiPageContent';
import type { WikiExportBundle, WikiPage } from '../types';

let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
});

const body = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const pageRow = () => h.world.tables.wiki_pages.find((p) => p.id === P.open)!;
const words = () => pageText(pageRow().content).excerpt;
const A = () => viewer(org);
const B = () => viewer(org, { id: U.owner });
const writes = () => h.world.rpcs.filter((r) => r.fn === 'wiki_write_page');

describe('the server: the stamp is required', () => {
    it('a save naming no version is refused in words and nothing is written', async () => {
        const before = structuredClone(pageRow());
        await expect(updateWikiPage(P.open, { content: body('blind') }, U.reader, org, A())).rejects.toThrow(WIKI_SAVE_STAMP_WORDS);
        await expect(updateWikiPage(P.open, { content: body('blind'), expectedUpdatedAt: null }, U.reader, org, A())).rejects.toThrow(WIKI_SAVE_STAMP_WORDS);
        await expect(updateWikiPage(P.open, { title: 'Renamed blind' }, U.reader, org, A())).rejects.toThrow(WIKI_SAVE_STAMP_WORDS);
        expect(writes()).toEqual([]);
        expect(pageRow()).toEqual(before);
    });

    it('a stale stamp answers a conflict naming who saved and when, and is not written', async () => {
        const opened = (await getWikiPageDetail(org, A(), P.open))!.updatedAt;
        const first = await updateWikiPage(P.open, { content: body('from B'), expectedUpdatedAt: opened }, U.owner, org, B());
        expect(first).toMatchObject({ id: P.open });
        const second = await updateWikiPage(P.open, { content: body('from A'), expectedUpdatedAt: opened }, U.reader, org, A());
        expect(second).toEqual({ conflict: { at: (first as { updatedAt: string }).updatedAt, byId: U.owner, reclassified: false } });
        expect(words()).toBe('from B');
    });

    it('the current stamp is written and answers the new version', async () => {
        const opened = (await getWikiPageDetail(org, A(), P.open))!.updatedAt;
        const saved = await updateWikiPage(P.open, { content: body('mine'), expectedUpdatedAt: opened }, U.reader, org, A()) as { updatedAt: string };
        expect(saved.updatedAt).not.toBe(opened);
        expect(words()).toBe('mine');
    });

    it('Overwrite anyway wins, with the stale stamp or with none', async () => {
        const opened = (await getWikiPageDetail(org, A(), P.open))!.updatedAt;
        await updateWikiPage(P.open, { content: body('from B'), expectedUpdatedAt: opened }, U.owner, org, B());
        expect(await updateWikiPage(P.open, { content: body('from A'), expectedUpdatedAt: opened, overwrite: true }, U.reader, org, A())).toMatchObject({ id: P.open });
        expect(words()).toBe('from A');
        expect(await updateWikiPage(P.open, { content: body('again'), overwrite: true }, U.reader, org, A())).toMatchObject({ id: P.open });
        expect(words()).toBe('again');
    });

    it('a malformed stamp is refused before any write', async () => {
        await expect(updateWikiPage(P.open, { content: body('x'), expectedUpdatedAt: 'yesterday' }, U.reader, org, A())).rejects.toThrow(/expectedUpdatedAt/);
        expect(h.world.rpcs).toEqual([]);
    });
});

describe('every caller sends it', () => {
    const treeRow = (): WikiPage => ({
        id: P.open, parentPageId: null, title: String(pageRow().title), classificationLevel: Number(pageRow().classification_level) || 0, sortOrder: 0,
        menuStructureLocked: false, limitingMarkers: [], updatedAt: String(pageRow().updated_at),
    });
    beforeEach(() => {
        Object.assign(pageRow(), { content: body('As it was read') });
        h.getWikiPage = vi.fn(async () => ({ wikiPage: { ...treeRow(), content: pageRow().content, lastEditorId: U.high, createdAt: '2026-01-01T00:00:00Z' } }));
    });
    const mount = () => {
        const onSave = vi.fn(async (_id: string, data: Record<string, unknown>) => updateWikiPage(P.open, data as never, U.reader, org, A()));
        render(<WikiPageContent page={treeRow()} allPages={[]} canEdit canDelete={false} onSave={onSave} onDelete={vi.fn()} />);
        return onSave;
    };

    it('the page editor sends the version of the read it opened on, and the server writes it', async () => {
        const opened = String(pageRow().updated_at);
        const onSave = mount();
        fireEvent.click(await screen.findByText('Edit'));
        await screen.findByText('As it was read');
        await act(async () => { fireEvent.click(screen.getByText('Save')); });
        const data = (onSave.mock.calls[0] as unknown as [string, Record<string, unknown>])[1];
        expect(data.expectedUpdatedAt).toBe(opened);
        expect(data).not.toHaveProperty('overwrite');
        expect(await onSave.mock.results[0].value).toMatchObject({ id: P.open });
    });

    it('a save after another writer saved opens the conflict; nothing is written until Overwrite anyway, which keeps the stamp', async () => {
        const opened = String(pageRow().updated_at);
        const onSave = mount();
        fireEvent.click(await screen.findByText('Edit'));
        await screen.findByText('As it was read');
        // Another writer saves meanwhile.
        await updateWikiPage(P.open, { content: body('Theirs'), expectedUpdatedAt: opened }, U.owner, org, B());
        await act(async () => { fireEvent.click(screen.getByText('Save')); });
        expect(await screen.findByText(/saved this page while you were editing/)).toBeInTheDocument();
        expect(screen.getByText(`member ${U.owner}`)).toBeInTheDocument();
        expect(words()).toBe('Theirs');
        await act(async () => { fireEvent.click(screen.getByText('Overwrite anyway')); });
        const again = (onSave.mock.calls[1] as unknown as [string, Record<string, unknown>])[1];
        expect(again).toMatchObject({ expectedUpdatedAt: opened, overwrite: true });
        await waitFor(() => expect(words()).toBe('As it was read'));
    });

    it('the import\'s overwrite names the version its read saw: a page saved in between keeps its words', async () => {
        pageRow().slug = 'open-page';
        const bundle = {
            version: 1, exportedAt: '2026-10-20T00:00:00Z', sourceOrg: { id: org, name: 'Org' }, wikiHomeConfig: null,
            pages: [{ id: 'x', parentPageId: null, title: 'Imported', slug: 'open-page', content: body('Imported words'), classificationLevel: 0, sortOrder: 0, markerNames: [] }],
        } as unknown as WikiExportBundle;
        const IMPORTER = () => viewer(org, { permissions: ['wiki:view', 'wiki:add_page', 'wiki:edit_page'] });
        // Between the import's read and its write, another writer saves the page.
        h.world.beforeRpc = (fn, args) => {
            if (fn === 'wiki_write_page' && args.p_page === P.open) Object.assign(pageRow(), { content: body('Saved meanwhile'), updated_at: '2030-01-01T00:00:00.000Z' });
        };
        const result = await importWikiPages(bundle, 'overwrite', false, U.reader, org, IMPORTER());
        expect(result).toMatchObject({ updated: 0, changedMeanwhile: 1 });
        expect(writes().find((w) => w.args.p_page === P.open)?.args).toMatchObject({ p_overwrite: false });
        expect(words()).toBe('Saved meanwhile');
        // With nothing in between, it overwrites as it always did.
        h.world.beforeRpc = null;
        expect(await importWikiPages(bundle, 'overwrite', false, U.reader, org, IMPORTER())).toMatchObject({ updated: 1 });
        expect(words()).toBe('Imported words');
    });
});
