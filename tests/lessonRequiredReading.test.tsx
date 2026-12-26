import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import type { Editor } from '@tiptap/react';

// =============================================================================
// A lesson's editor.
//   - the doors: `[[` and Link to, and Add required reading, which offers pages ALONE from the author's own tree (no
//     page they may not read, no other kind asked for, no red link), and puts a reading card at the top of the body;
//     the doors only for an author who may read the Wiki with the Wiki on (the body still opens whole without).
//   - the warning line after a card is added: "28 of 34 enrolled students cannot read this page" from
//     `wiki_reading_check`; a warning, never a block; Unavailable in words when the read fails (Try again), never a 0; a
//     cut count in words; the one 404 says nothing; the line goes with its card.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(['wiki:view', 'academy:instruct']),
    features: { wiki: { enabled: true }, academy: { enabled: true } } as Record<string, { enabled: boolean }>,
    pages: [] as unknown[],
    meta: { cap: 5000, returned: 4, saturated: false, oldestIncludedAt: null } as unknown,
    refreshWiki: vi.fn(async (_o?: { onFailed?: () => void }) => undefined),
    check: vi.fn(async (..._a: unknown[]): Promise<unknown> => ({ wikiReadingCheck: { enrolled: 34, cannotRead: 28 } })),
    targets: vi.fn(async (..._a: unknown[]): Promise<unknown> => ({ wikiLinkTargets: {}, wikiLinkTargetsNarrow: [] })),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getWikiReadingCheck: (...a: unknown[]) => h.check(...a),
        getWikiLinkTargets: (...a: unknown[]) => h.targets(...a),
        uploadMedia: vi.fn(), uploadOrgMedia: vi.fn(),
    },
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: h.features }, wikiPages: h.pages, wikiPagesMeta: h.meta, refreshWiki: h.refreshWiki }),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: (p: string) => h.perms.has(p) }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({}) }));

import { LessonContentEditor } from '../components/views/academy/LessonRichText';
import type { WikiPage } from '../types';

for (const proto of [Element.prototype, Range.prototype] as Array<{ getClientRects?: unknown; getBoundingClientRect?: unknown }>) {
    if (typeof proto.getClientRects !== 'function') proto.getClientRects = () => [];
    if (typeof proto.getBoundingClientRect !== 'function') proto.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}

type Doc = { type: string; attrs?: Record<string, unknown>; content?: Doc[]; text?: string };
const COURSE = 'c0000000-0000-4000-8000-000000000001';
const ID = (n: number) => `5c000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const page = (n: number, title: string, extra: Partial<WikiPage> = {}): WikiPage => ({
    id: ID(n), parentPageId: null, title, classificationLevel: 0, sortOrder: n, limitingMarkers: [], updatedAt: '2026-10-10T00:00:00Z', ...extra,
});
// The author's tree: what they may read. "Rescue casualty reports" is above their clearance, so it is not in it.
const TREE = [page(1, 'Search and Rescue standing procedure'), page(2, 'Rescue loadout'), page(3, 'Medical loadouts')];
const UNREADABLE = { id: ID(9), title: 'Rescue casualty reports', meta: null };
const BODY = JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Rescue calls arrive in three ways.' }] }] });

const editorIn = (): Editor => {
    const el = document.querySelector('.ProseMirror') as (HTMLElement & { editor?: Editor }) | null;
    if (!el?.editor) throw new Error('no editor mounted');
    return el.editor;
};
let saved: Doc | null = null;
const mount = async (value = BODY, courseId: string | undefined = COURSE) => {
    saved = null;
    render(<LessonContentEditor value={value} courseId={courseId} onChange={(s) => { saved = JSON.parse(s) as Doc; }} />);
    await act(async () => { editorIn().commands.focus('end'); });
};
const picker = () => screen.findByTestId('wiki-link-picker');
const rowTitles = (root: HTMLElement) => within(root).queryAllByRole('option').map((o) => o.querySelector('.truncate')?.textContent ?? '');
const openReading = async () => {
    fireEvent.click(screen.getByTestId('add-required-reading'));
    return picker();
};
const addReading = async (title: string) => {
    const p = await openReading();
    fireEvent.change(within(p).getByRole('combobox'), { target: { value: title } });
    fireEvent.click(within(p).getAllByRole('option').find((o) => o.textContent?.includes(title)) as HTMLElement);
};
const cardsIn = (d: Doc | null) => (d?.content ?? []).filter((n) => n.type === 'wikireading');
const checkLines = () => screen.queryAllByRole('status').filter((s) => s.hasAttribute('data-reading-check'));

beforeEach(() => {
    h.perms = new Set(['wiki:view', 'academy:instruct']);
    h.features = { wiki: { enabled: true }, academy: { enabled: true } };
    h.pages = TREE;
    h.meta = { cap: 5000, returned: 3, saturated: false, oldestIncludedAt: null };
    h.refreshWiki.mockReset();
    h.refreshWiki.mockResolvedValue(undefined);
    h.check.mockReset();
    h.check.mockResolvedValue({ wikiReadingCheck: { enrolled: 34, cannotRead: 28 } });
    h.targets.mockReset();
    h.targets.mockResolvedValue({ wikiLinkTargets: { page: [UNREADABLE], unit: [{ id: '44', title: 'Rescue Wing', meta: null }] }, wikiLinkTargetsNarrow: ['unit'] });
});

describe('Add required reading: pages alone, from the author\'s own tree', () => {
    it('offers the tree\'s pages for the words, never one they may not read, never another kind, never a red link', async () => {
        await mount();
        const p = await openReading();
        fireEvent.change(within(p).getByRole('combobox'), { target: { value: 'rescue' } });
        await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
        expect(rowTitles(p)).toEqual(['Rescue loadout', 'Search and Rescue standing procedure']);
        expect(h.targets).not.toHaveBeenCalled();
        expect(p.textContent).not.toMatch(/Rescue casualty reports|Rescue Wing|Create "/);
        fireEvent.change(within(p).getByRole('combobox'), { target: { value: 'zzz' } });
        expect(within(p).getByText('No page you can read matches.')).toBeInTheDocument();
    });

    it('a pick puts a reading card at the top of the body, naming the page and no nid; the text stays', async () => {
        await mount();
        await addReading('Search and Rescue standing procedure');
        await waitFor(() => expect(cardsIn(saved)).toHaveLength(1));
        expect(cardsIn(saved)[0].attrs).toMatchObject({ kind: 'page', id: ID(1), label: 'Search and Rescue standing procedure' });
        expect(cardsIn(saved)[0].attrs?.nid ?? null).toBeNull();
        expect(saved?.content?.[0]).toMatchObject({ type: 'paragraph' });
        expect(document.querySelector('[data-wiki-reading]')?.textContent).toContain('Search and Rescue standing procedure');
    });

    it('with no tree held it reads the tree once and says so; a failed read says Unavailable with Try again', async () => {
        h.pages = [];
        h.meta = null;
        h.refreshWiki.mockImplementation(async (o?: { onFailed?: () => void }) => { o?.onFailed?.(); });
        await mount();
        expect(h.refreshWiki).toHaveBeenCalledTimes(1);
        const p = await openReading();
        expect(within(p).getByText('The page list is unavailable.')).toBeInTheDocument();
        expect(within(p).queryByText('No page you can read matches.')).toBeNull();
        fireEvent.click(within(p).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(h.refreshWiki).toHaveBeenCalledTimes(2));
    });
});

describe('the warning line: a count, never a block, never a guessed 0', () => {
    it('"28 of 34 enrolled students cannot read this page", asked with the course and the page', async () => {
        await mount();
        await addReading('Search and Rescue standing procedure');
        expect(await screen.findByText('28 of 34 enrolled students cannot read this page.')).toBeInTheDocument();
        expect(h.check).toHaveBeenCalledWith(COURSE, ID(1));
        // A warning only: the card stays in the body and nothing stops the save.
        expect(cardsIn(saved)).toHaveLength(1);
        expect(checkLines()[0].getAttribute('data-reading-check')).toBe('warn');
    });

    it('everyone can read it, or no one is enrolled: said so, as a count that was made', async () => {
        h.check.mockResolvedValue({ wikiReadingCheck: { enrolled: 34, cannotRead: 0 } });
        await mount();
        await addReading('Rescue loadout');
        expect(await screen.findByText('All 34 enrolled students can read this page.')).toBeInTheDocument();
    });

    // Sweep: the count leaves out Clients and members gone, so a 0 names who was counted, never "No one is enrolled".
    it('a count of 0 says no current member is enrolled, never that no one is', async () => {
        h.check.mockResolvedValue({ wikiReadingCheck: { enrolled: 0, cannotRead: 0 } });
        await mount();
        await addReading('Rescue loadout');
        expect(await screen.findByText('No current member is enrolled on this course.')).toBeInTheDocument();
        expect(screen.queryByText(/No one is enrolled/)).toBeNull();
    });

    it('a failed read is Unavailable in words with Try again, never a 0; a cut count says it could not count', async () => {
        h.check.mockRejectedValueOnce(new Error('down'));
        await mount();
        await addReading('Rescue loadout');
        expect(await screen.findByText('Who on the course can read it is unavailable.')).toBeInTheDocument();
        expect(checkLines()[0].textContent).not.toMatch(/\b0\b/);
        h.check.mockResolvedValueOnce({ wikiReadingCheck: { enrolled: null, cannotRead: null, reason: 'cut' } });
        fireEvent.click(within(checkLines()[0]).getByRole('button', { name: 'Try again' }));
        expect(await screen.findByText("Couldn't count every enrolled student.")).toBeInTheDocument();
        expect(checkLines()[0].textContent).not.toMatch(/\b0\b/);
    });

    it('an answer not in its shape is Unavailable, never drawn', async () => {
        h.check.mockResolvedValue({ wikiReadingCheck: { enrolled: 3, cannotRead: 9 } });
        await mount();
        await addReading('Rescue loadout');
        expect(await screen.findByText('Who on the course can read it is unavailable.')).toBeInTheDocument();
    });

    it('the one 404 says nothing; the line goes when its card is taken out', async () => {
        h.check.mockResolvedValueOnce(null);
        await mount();
        await addReading('Rescue loadout');
        await waitFor(() => expect(h.check).toHaveBeenCalledTimes(1));
        expect(checkLines()).toHaveLength(0);
        await addReading('Search and Rescue standing procedure');
        expect(await screen.findByText('28 of 34 enrolled students cannot read this page.')).toBeInTheDocument();
        await act(async () => {
            const ed = editorIn();
            let at = -1;
            ed.state.doc.forEach((n, pos) => { if (n.type.name === 'wikireading' && n.attrs.id === ID(1)) at = pos; });
            ed.chain().deleteRange({ from: at, to: at + 1 }).run();
        });
        await waitFor(() => expect(screen.queryByText('28 of 34 enrolled students cannot read this page.')).toBeNull());
    });
});

describe('the doors follow the author', () => {
    it('Pages and other kinds, an inline link inserted', async () => {
        await mount();
        await act(async () => { editorIn().chain().focus('end').insertContent(' [[Rescue l').run(); });
        const p = await picker();
        expect(rowTitles(p)[0]).toBe('Rescue loadout');
        fireEvent.click(within(p).getAllByRole('option')[0]);
        await waitFor(() => expect(JSON.stringify(saved)).toContain('"type":"wikilink"'));
    });

    it('without wiki:view, with the Wiki off, or outside a course: no door; a body holding a card and a link opens whole', async () => {
        const stored = JSON.stringify({
            type: 'doc', content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'See ' }, { type: 'wikilink', attrs: { kind: 'page', nid: 'nidHidden03' } }] },
                { type: 'wikireading', attrs: { kind: 'page', nid: 'nidHidden01' } },
            ],
        });
        const cases: Array<[() => void, string | undefined]> = [
            [() => { h.perms.delete('wiki:view'); }, COURSE],
            [() => { h.features = { wiki: { enabled: false }, academy: { enabled: true } }; }, COURSE],
            [() => undefined, undefined],
        ];
        for (const [setup, courseId] of cases) {
            setup();
            const r = render(<LessonContentEditor value={stored} courseId={courseId} onChange={(s) => { saved = JSON.parse(s) as Doc; }} />);
            expect(screen.queryByTestId('add-required-reading')).toBeNull();
            expect(screen.queryByRole('button', { name: /Link to/ })).toBeNull();
            // Opened whole: an edit sends both nodes back as they came, the withheld ones by their nids.
            await act(async () => { editorIn().chain().focus('end').insertContent(' more').run(); });
            expect(JSON.stringify(saved)).toContain('"nid":"nidHidden03"');
            expect(JSON.stringify(saved)).toContain('"nid":"nidHidden01"');
            expect(h.refreshWiki).not.toHaveBeenCalled();
            r.unmount();
            h.perms = new Set(['wiki:view', 'academy:instruct']);
            h.features = { wiki: { enabled: true }, academy: { enabled: true } };
        }
    });
});
