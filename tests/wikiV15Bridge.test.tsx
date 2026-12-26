import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

// =============================================================================
// The v15 bridge (the vision rule: retire nothing a mounted v15 screen still calls).
//   - the v15 page (WikiPageContent) renders its body from `wiki_page` (useWikiPageDetail), in the REAL v15 editor, whose
//     schema now holds the link node: a body with a link opens whole (an unknown node used to empty the whole document);
//   - it saves with the version its body was read at, sends the level and caveats only when the writer changed them and the level and caveats
//     its body was read at (seenLevel, seenMarkerIds: wikiSeenClassification), and sends every link node back with its nid (an unseen one as {
//     kind, nid }, for the server to restore).
//   - it holds every node the page profile admits that it cannot make (callout, task list, collapsible section), so an
//     untouched save keeps them;
//   - a conflict keeps the editor open and says so.
//   - (the v15 home card retired with the rebuilt home; Featured's blurb is the home read's, tests/wikiHome.test.tsx).
//   - an export round-trips its bodies (its own gated read, no longer the tree's).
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
import { newOrg, seedWiki, viewer, P, U, OTHER } from './fixtures/wikiWorldSeed';
import WikiPageContent from '../components/views/wiki/WikiPageContent';
import WikiRow from '../components/views/search/rows/WikiRow';
import { exportWikiPages, importWikiPages, updateWikiPage } from '../lib/db/wiki';
import type { WikiPage } from '../types';

const PAGE_ID = '5a000000-0000-4000-8000-0000000000aa';
const TREE_ROW: WikiPage = { id: PAGE_ID, parentPageId: null, title: 'Doctrine', classificationLevel: 1, sortOrder: 0, limitingMarkers: [], updatedAt: '2026-10-01T00:00:00.000Z' };
const BODY = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [
        { type: 'text', text: 'Body from the page read. See ' },
        { type: 'wikilink', attrs: { kind: 'page', id: P.open, nid: 'nidLive0001', title: 'Open page', meta: 'plain' } },
        { type: 'text', text: ' and ' },
        { type: 'wikilink', attrs: { kind: 'page', nid: 'nidHidden01' } },
        { type: 'text', text: ' and ' },
        { type: 'wikilink', attrs: { kind: 'page', nid: 'nidRed00001', label: 'Wanted words' } },
    ] }],
};
const detail = (over: Record<string, unknown> = {}) => ({ wikiPage: { ...TREE_ROW, content: BODY, lastEditorId: 15, createdAt: '2026-01-01T00:00:00Z', ...over } });

type Node = { type: string; attrs?: Record<string, unknown>; content?: Node[] };
const linksIn = (doc: Node): Array<Record<string, unknown>> => [
    ...(doc.type === 'wikilink' && doc.attrs ? [doc.attrs] : []), ...(doc.content ?? []).flatMap(linksIn),
];

beforeEach(() => {
    h.getWikiPage = vi.fn(async () => detail());
});

describe('the v15 page reads its body from wiki_page', () => {
    it('renders the projected body in the v15 editor, links included, and the last editor as a chip', async () => {
        render(<WikiPageContent page={TREE_ROW} allPages={[TREE_ROW]} canEdit canDelete={false} onSave={vi.fn()} onDelete={vi.fn()} />);
        expect(await screen.findByText(/Body from the page read/)).toBeInTheDocument();
        expect(h.getWikiPage).toHaveBeenCalledWith(PAGE_ID);
        expect(screen.getByText('Open page')).toBeInTheDocument();
        expect(screen.getByText('Wiki page · not available to you')).toBeInTheDocument();
        expect(screen.getByText('Wanted words')).toBeInTheDocument();
        // The plain frame's meta row draws the last editor first.
        expect(screen.getAllByText('member 15')[0]).toBeInTheDocument();
    });

    it('says the page is not available on the one 404, and offers no Edit', async () => {
        h.getWikiPage = vi.fn(async () => null);
        render(<WikiPageContent page={TREE_ROW} allPages={[TREE_ROW]} canEdit canDelete={false} onSave={vi.fn()} onDelete={vi.fn()} />);
        expect(await screen.findByText('That page is not available.')).toBeInTheDocument();
        expect(screen.queryByText('Edit')).toBeNull();
    });
});

describe('the v15 save', () => {
    it('sends the version its body was read at, leaves the classification out when unchanged, and sends every link back with its nid', async () => {
        const onSave = vi.fn(async () => ({ id: PAGE_ID, updatedAt: '2026-10-02T00:00:00.000Z' }));
        render(<WikiPageContent page={TREE_ROW} allPages={[TREE_ROW]} canEdit canDelete={false} onSave={onSave} onDelete={vi.fn()} />);
        fireEvent.click(await screen.findByText('Edit'));
        await screen.findByText(/Body from the page read/);
        await act(async () => { fireEvent.click(screen.getByText('Save')); });
        expect(onSave).toHaveBeenCalledTimes(1);
        const [id, data] = onSave.mock.calls[0] as unknown as [string, Record<string, unknown>];
        expect(id).toBe(PAGE_ID);
        expect(data.expectedUpdatedAt).toBe(TREE_ROW.updatedAt);
        expect(data).not.toHaveProperty('overwrite');
        expect(data).not.toHaveProperty('classificationLevel');
        expect(data).not.toHaveProperty('markerIds');
        // The classification the body was read at rides on every save.
        expect(data).toMatchObject({ seenLevel: 1, seenMarkerIds: [] });
        const sent = linksIn(data.content as Node);
        expect(sent.map((a) => a.nid)).toEqual(['nidLive0001', 'nidHidden01', 'nidRed00001']);
        expect(sent[1]).toMatchObject({ kind: 'page', nid: 'nidHidden01', id: null, label: null });
        // The page is read again after the save.
        await waitFor(() => expect(h.getWikiPage).toHaveBeenCalledTimes(2));
    });

    it('a conflict keeps the editor open and says the page changed', async () => {
        const onSave = vi.fn(async () => ({ conflict: { at: '2026-10-02T00:00:00.000Z', byId: 16, reclassified: true } }));
        render(<WikiPageContent page={TREE_ROW} allPages={[TREE_ROW]} canEdit canDelete={false} onSave={onSave} onDelete={vi.fn()} />);
        fireEvent.click(await screen.findByText('Edit'));
        await act(async () => { fireEvent.click(await screen.findByText('Save')); });
        expect(await screen.findByText("This page's classification changed while you were editing")).toBeInTheDocument();
        // Overwrite never skips a moved classification, so it is not offered.
        expect(screen.queryByText('Overwrite anyway')).toBeNull();
        expect(screen.getByText('Save')).toBeInTheDocument();
    });
});

describe('the v15 save measures the writer\'s changes from when editing began, not from the live tree row', () => {
    let org: string;
    const pageRow = () => h.world.tables.wiki_pages.find((p) => p.id === P.open)!;
    const caveats = () => h.world.tables.wiki_page_limiting_markers.filter((m) => m.page_id === P.open).map((m) => m.marker_id);
    const OPEN_BODY = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Open body words' }] }] };
    /** P.open's tree row as the server's tree would send it now. */
    const treeRow = (): WikiPage => ({
        id: P.open, parentPageId: (pageRow().parent_page_id as string | null) ?? null, title: 'Open page',
        classificationLevel: Number(pageRow().classification_level) || 0, sortOrder: 0, menuStructureLocked: pageRow().menu_structure_locked === true,
        limitingMarkers: caveats().map((id) => ({ id: Number(id), name: 'Noforn', code: 'NOFORN' })), updatedAt: String(pageRow().updated_at),
    });

    beforeEach(() => {
        org = newOrg();
        h.world = makeWorld(seedWiki(org));
        h.getWikiPage = vi.fn(async () => ({ wikiPage: { ...treeRow(), content: OPEN_BODY, lastEditorId: 15, createdAt: '2026-01-01T00:00:00Z' } }));
    });

    /** Open the editor, let another writer move the row (wiki_update re-renders the tree), then press Save. */
    async function saveAfterTheRowMoved(otherWriter: () => void, writer?: () => Promise<void>): Promise<Record<string, unknown>> {
        const onSave = vi.fn(async () => ({ id: P.open, updatedAt: '2026-10-02T00:00:00.000Z' }));
        const props = { allPages: [] as WikiPage[], canEdit: true, canDelete: false, onSave, onDelete: vi.fn() };
        const { rerender } = render(<WikiPageContent page={treeRow()} {...props} />);
        fireEvent.click(await screen.findByText('Edit'));
        await screen.findByText(/Open body words/);
        otherWriter();
        rerender(<WikiPageContent page={treeRow()} {...props} />);
        if (writer) await writer();
        await act(async () => { fireEvent.click(screen.getByText('Save')); });
        expect(onSave).toHaveBeenCalledTimes(1);
        return (onSave.mock.calls[0] as unknown as [string, Record<string, unknown>])[1];
    }

    it('an untouched save sends no level, caveats, parent or lock when another writer changed all four mid-edit; the server keeps theirs', async () => {
        const data = await saveAfterTheRowMoved(() => {
            h.world.tables.wiki_page_limiting_markers.push({ page_id: P.open, marker_id: 1 });
            Object.assign(pageRow(), { classification_level: 1, parent_page_id: P.bound, menu_structure_locked: true, updated_at: '2026-03-01T00:00:00.000Z', updated_by_id: U.high });
        });
        for (const k of ['classificationLevel', 'markerIds', 'parentPageId', 'menuStructureLocked']) expect(data, k).not.toHaveProperty(k);
        // Through the real save path, as a writer cleared for both and holding the caveat: the classification moved since the
        // body was read, so the save is a conflict and writes nothing; the other writer's classification, parent and lock stand.
        const before = structuredClone(pageRow());
        const answer = await updateWikiPage(P.open, data as never, U.reader, org, viewer(org, { limitingMarkers: [{ id: 1 }] }));
        expect(answer).toMatchObject({ conflict: { reclassified: true } });
        expect(caveats()).toEqual([1]);
        expect(pageRow()).toEqual(before);
        expect(pageRow()).toMatchObject({ classification_level: 1, parent_page_id: P.bound, menu_structure_locked: true });
    });

    it('a level the writer did choose rides, measured from when editing began (even when the live row already reads it)', async () => {
        const data = await saveAfterTheRowMoved(() => {
            Object.assign(pageRow(), { classification_level: 1, updated_at: '2026-03-01T00:00:00.000Z' });
        }, async () => {
            fireEvent.click(screen.getByText('Settings'));
            // The form opened at level 0; the writer picks level 1.
            fireEvent.click((screen.getAllByRole('radio') as HTMLInputElement[]).find((r) => r.name === 'wiki-settings-level' && r.value === '1')!);
        });
        expect(data.classificationLevel).toBe(1);
        expect(data).not.toHaveProperty('markerIds');
    });
});

describe('Search\'s wiki row', () => {
    it('shows the words wiki_search matched where the slug was (a page has none), never "/undefined"', () => {
        const hit = { id: PAGE_ID, kind: 'wiki' as const, title: 'Doctrine', sub: '', at: TREE_ROW.updatedAt ?? null, link: `?view=wiki&page=${PAGE_ID}`, rung: 3 as const, why: '', mine: false, snippet: 'Opening \uE000words\uE001 here' };
        const { container } = render(<WikiRow hit={hit} selected={false} onOpen={null} />);
        expect(container.textContent).toContain('Opening words here');
        expect(container.querySelector('mark')?.textContent).toBe('words');
        expect(container.textContent).not.toContain('/undefined');
    });
});

describe('an export round-trips its bodies', () => {
    it('a page\'s body leaves in the export and arrives in the importing org', async () => {
        const org = newOrg();
        const seed = seedWiki(org);
        const words = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Exported words survive' }] }] };
        seed.wiki_pages.find((p) => p.id === P.open)!.content = words;
        h.world = makeWorld(seed);
        const bundle = await exportWikiPages(org, viewer(org));
        const exported = bundle.pages.find((p) => p.id === P.open)!;
        expect(JSON.stringify(exported.content)).toContain('Exported words survive');
        // The open page alone, imported by a member of the other org.
        await importWikiPages({ ...bundle, pages: [{ ...exported, parentPageId: null }] }, 'new', false, U.stranger, OTHER, viewer(OTHER, { id: U.stranger }));
        const arrived = h.world.tables.wiki_pages.filter((p) => p.organization_id === OTHER && JSON.stringify(p.content).includes('Exported words survive'));
        expect(arrived).toHaveLength(1);
    });
});

describe('the nodes a Wiki page holds that the v15 editor cannot make', () => {
    const HELD = {
        type: 'doc',
        content: [
            { type: 'callout', attrs: { variant: 'warning' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Callout words' }] }] },
            { type: 'taskList', content: [
                { type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Done task' }] }] },
                { type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Open task' }] }] },
            ] },
            { type: 'details', attrs: { open: true }, content: [
                { type: 'detailsSummary', content: [{ type: 'text', text: 'Section summary' }] },
                { type: 'detailsContent', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Section body' }] }] },
            ] },
        ],
    };
    // The node as it reads: its type, its set attributes (the editor adds textAlign: null to a paragraph), its words.
    const strip = (n: Node): unknown => {
        const attrs = Object.fromEntries(Object.entries(n.attrs ?? {}).filter(([, v]) => v !== null));
        const text = (n as { text?: string }).text;
        return { type: n.type, ...(Object.keys(attrs).length ? { attrs } : {}), ...(n.content ? { content: n.content.map(strip) } : {}), ...(text ? { text } : {}) };
    };

    it('each opens in the reader and survives an untouched save, attributes and words as they came', async () => {
        h.getWikiPage = vi.fn(async () => detail({ content: HELD }));
        const onSave = vi.fn(async () => ({ id: PAGE_ID, updatedAt: '2026-10-02T00:00:00.000Z' }));
        render(<WikiPageContent page={TREE_ROW} allPages={[TREE_ROW]} canEdit canDelete={false} onSave={onSave} onDelete={vi.fn()} />);
        // The reader shows them (an unknown node would have emptied the whole body).
        for (const words of ['Callout words', 'Done task', 'Section summary', 'Section body']) expect(await screen.findByText(words)).toBeInTheDocument();
        fireEvent.click(await screen.findByText('Edit'));
        await screen.findByText('Open task');
        await act(async () => { fireEvent.click(screen.getByText('Save')); });
        const data = (onSave.mock.calls[0] as unknown as [string, Record<string, unknown>])[1];
        const sent = data.content as Node;
        expect((sent.content ?? []).slice(0, HELD.content.length).map(strip)).toEqual(HELD.content.map((n) => strip(n as Node)));
        // Past them, at most the editor's own empty closing paragraph.
        expect((sent.content ?? []).slice(HELD.content.length).map(strip)).toEqual((sent.content ?? []).slice(HELD.content.length).map(() => ({ type: 'paragraph' })));
    });
});
