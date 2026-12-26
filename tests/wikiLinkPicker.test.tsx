import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import type { Editor } from '@tiptap/react';

// =============================================================================
// The link picker. Two doors: `[[` typed in the words and Link to. Pages come from the reader's own tree only (which
// holds only pages they may read), ranked by quick jump's own ranking; every other kind comes from `wiki_link_targets`,
// never asked for pages, and a page in its answer is never offered. Create "…" as a new page inserts a red link (the
// words, no id). The keyboard drives it throughout.
// =============================================================================

const h = vi.hoisted(() => ({
    targets: vi.fn(async (..._a: unknown[]): Promise<unknown> => ({ wikiLinkTargets: {}, wikiLinkTargetsNarrow: [] })),
}));
vi.mock('../services/apiService', () => ({
    default: { getWikiLinkTargets: (...a: unknown[]) => h.targets(...a), uploadMedia: vi.fn(), uploadOrgMedia: vi.fn() },
}));

import WikiEditor from '../components/views/wiki/WikiEditor';
import { pageRows, landTargets, moreMayMatch } from '../components/views/wiki/editor/wikiLinkPickerModel';
import { rankPages } from '../components/views/wiki/wikiJumpModel';
import { sanitizeTiptapJson } from '../lib/tiptapValidate';
import type { WikiPage } from '../types';
import { timeBudget } from './helpers/timeBudget';

for (const proto of [Element.prototype, Range.prototype] as Array<{ getClientRects?: unknown; getBoundingClientRect?: unknown }>) {
    if (typeof proto.getClientRects !== 'function') proto.getClientRects = () => [];
    if (typeof proto.getBoundingClientRect !== 'function') proto.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}

type Doc = { type: string; attrs?: Record<string, unknown>; content?: Doc[]; text?: string };
const ID = (n: number) => `5c000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const page = (n: number, title: string, extra: Partial<WikiPage> = {}): WikiPage => ({
    id: ID(n), parentPageId: null, title, classificationLevel: 0, sortOrder: n, limitingMarkers: [], updatedAt: `2026-10-${String(10 + n).padStart(2, '0')}T00:00:00Z`, ...extra,
});
// The reader's tree: what they may read. "Rescue Wing casualty reports" is not in it (above their clearance).
const TREE = [
    page(1, 'Organisation'),
    page(2, 'Rescue Wing', { parentPageId: ID(1) }),
    page(3, 'Rescue Wing standing orders'),
    page(4, 'Medical loadouts'),
];
const UNREADABLE = { id: ID(9), title: 'Rescue Wing casualty reports', meta: null };

const editorIn = (): Editor => {
    const el = document.querySelector('.ProseMirror') as (HTMLElement & { editor?: Editor }) | null;
    if (!el?.editor) throw new Error('no editor mounted');
    return el.editor;
};
const links = (d: Doc): Doc[] => [...(d.type === 'wikilink' ? [d] : []), ...(d.content ?? []).flatMap(links)];
const textOf = (d: Doc): string => (d.text ?? '') + (d.content ?? []).map(textOf).join('');

async function mount(content: unknown = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Raise the op against the ' }] }] }) {
    render(<WikiEditor profile="wikiPage" content={content} editable linkPages={TREE} />);
    await act(async () => { editorIn().commands.focus('end'); });
}
async function type(words: string) {
    await act(async () => { editorIn().chain().focus().insertContent(words).run(); });
}
const keyInEditor = async (key: string) => { await act(async () => { fireEvent.keyDown(editorIn().view.dom, { key }); }); };
const picker = () => screen.findByTestId('wiki-link-picker');
const rowTitles = (root: HTMLElement) => within(root).getAllByRole('option').map((o) => o.querySelector('.truncate')?.textContent ?? '');
const selected = (root: HTMLElement) => within(root).getAllByRole('option').find((o) => o.getAttribute('aria-selected') === 'true')?.getAttribute('data-row');

beforeEach(() => {
    h.targets.mockReset();
    h.targets.mockImplementation(async () => ({
        wikiLinkTargets: { unit: [{ id: '44', title: 'Rescue Wing', meta: null }], page: [UNREADABLE] },
        wikiLinkTargetsNarrow: ['unit'],
    }));
});

describe('the pages are quick jump\'s, verbatim', () => {
    it('pageRows ranks the tree exactly as quick jump does', () => {
        for (const q of ['', 'rescue', 'rescue w', 'wing', 'orders', 'med', 'zzz']) {
            expect(pageRows(TREE, q).map((r) => r.key)).toEqual(rankPages(TREE, q, 6).map((s) => `page:${s.page.id}`));
        }
        expect(pageRows(TREE, 'rescue w')[0]).toMatchObject({ title: 'Rescue Wing', meta: 'Organisation · Page' });
    });
    it('a page in the server\'s answer is dropped; a failed read throws, never an empty answer', () => {
        const a = landTargets({ wikiLinkTargets: { page: [UNREADABLE], unit: [{ id: '44', title: 'Rescue Wing', meta: null }] }, wikiLinkTargetsNarrow: ['unit', 'page'] });
        expect(a.targets.page).toBeUndefined();
        expect(a.narrow).toEqual(['unit']);
        expect(() => landTargets({ nope: true })).toThrow();
        expect(moreMayMatch({ targets: { member: Array.from({ length: 8 }, (_, i) => ({ id: String(i), title: `M${i}`, meta: null })) }, narrow: [] })).toBe(true);
        expect(moreMayMatch({ targets: { member: [{ id: '1', title: 'M', meta: null }] }, narrow: ['member'] })).toBe(false);
    });
});

describe('the [[ door, by keyboard', () => {
    it('typing [[ opens it; Arrow Down then Enter inserts that row as a link node and takes the typed words away', async () => {
        await mount();
        await type('[[rescue w');
        const list = await picker();
        expect(rowTitles(list).slice(0, 2)).toEqual(['Rescue Wing', 'Rescue Wing standing orders']);
        expect(selected(list)).toBe(`page:${ID(2)}`);
        // The typed door is marked in the words while the picker is open (1d, 11b: an outlined accent chip).
        expect(editorIn().view.dom.querySelector('.wk-trigger')?.textContent).toBe('[[rescue w');
        await keyInEditor('ArrowDown');
        expect(selected(list)).toBe(`page:${ID(3)}`);
        await keyInEditor('Enter');
        await waitFor(() => expect(screen.queryByTestId('wiki-link-picker')).toBeNull());
        const doc = editorIn().getJSON() as Doc;
        expect(links(doc).map((l) => ({ kind: l.attrs?.kind, id: l.attrs?.id, nid: l.attrs?.nid ?? null }))).toEqual([{ kind: 'page', id: ID(3), nid: null }]);
        expect(textOf(doc)).not.toContain('[[');
        expect(editorIn().view.dom.querySelector('.wk-trigger')).toBeNull();
        expect(screen.getByText('Rescue Wing standing orders')).toBeInTheDocument();
    });

    it('Escape closes it and inserts nothing', async () => {
        await mount();
        await type('[[med');
        await picker();
        await keyInEditor('Escape');
        await waitFor(() => expect(screen.queryByTestId('wiki-link-picker')).toBeNull());
        expect(links(editorIn().getJSON() as Doc)).toEqual([]);
    });

    it('the other kinds arrive once the typing pauses, marked Not a page; the server is never asked for pages', async () => {
        await mount();
        await type('[[rescue w');
        const list = await picker();
        await waitFor(() => expect(rowTitles(list)).toContain('Rescue Wing'));
        await waitFor(() => expect(within(list).getByText('NOT A PAGE')).toBeInTheDocument());
        const [q, kinds] = h.targets.mock.calls.at(-1) as [string, string[]];
        expect(q).toBe('rescue w');
        expect(kinds).not.toContain('page');
        expect(kinds).toContain('unit');
        // The unit is offered as a unit: picking it inserts a unit link.
        const unitRow = within(list).getAllByRole('option').find((o) => o.getAttribute('data-row') === 'unit:44')!;
        await act(async () => { fireEvent.click(unitRow); });
        expect(links(editorIn().getJSON() as Doc).map((l) => [l.attrs?.kind, l.attrs?.id])).toEqual([['unit', '44']]);
    });
});

describe('no page the reader may not read is ever offered', () => {
    it('a page outside the tree is not offered, even when the server\'s answer names it', async () => {
        await mount();
        await type('[[rescue wing c');
        const list = await picker();
        await waitFor(() => expect(h.targets).toHaveBeenCalled());
        await waitFor(() => expect(within(list).getAllByRole('option').some((o) => o.getAttribute('data-row') === 'unit:44')).toBe(true));
        expect(within(list).queryByText('Rescue Wing casualty reports')).toBeNull();
        expect(within(list).getAllByRole('option').some((o) => o.getAttribute('data-row') === `page:${ID(9)}`)).toBe(false);
    });
});

describe('Create "…" inserts a red link', () => {
    it('the last row makes a page link of the typed words alone, which the server keeps as a red link', async () => {
        await mount();
        await type('[[Rescue loadout');
        const list = await picker();
        await keyInEditor('End');
        expect(selected(list)).toBe('create');
        expect(within(list).getByText('Create "Rescue loadout" as a new page')).toBeInTheDocument();
        expect(within(list).getByText('Inserts a red link, write it now or leave it')).toBeInTheDocument();
        await keyInEditor('Enter');
        const doc = editorIn().getJSON() as Doc;
        const [red] = links(doc);
        expect(red.attrs).toMatchObject({ kind: 'page', label: 'Rescue loadout' });
        expect(red.attrs?.id ?? null).toBeNull();
        const [kept] = links(sanitizeTiptapJson(doc, 'wikiPage') as Doc);
        expect(kept.attrs).toEqual({ kind: 'page', label: 'Rescue loadout' });
    });
});

describe('Link to, the second door', () => {
    it('opens over the selected words with its own field; Enter links them to the best page', async () => {
        await mount({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ask Rescue Wing first.' }] }] });
        await act(async () => { editorIn().chain().focus().setTextSelection({ from: 5, to: 16 }).run(); });
        fireEvent.click(screen.getByRole('button', { name: 'Link to' }));
        const field = await screen.findByRole('combobox', { name: 'Link to' });
        expect((field as HTMLInputElement).value).toBe('Rescue Wing');
        await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }); });
        const doc = editorIn().getJSON() as Doc;
        expect(links(doc).map((l) => [l.attrs?.kind, l.attrs?.id])).toEqual([['page', ID(2)]]);
        expect(textOf(doc)).toBe('Ask  first.');
    });

    it('a failed read of the other kinds says so with Try again, and pages still answer', async () => {
        h.targets.mockImplementation(async () => { throw new Error('down'); });
        await mount();
        fireEvent.click(screen.getByRole('button', { name: 'Link to' }));
        const field = await screen.findByRole('combobox', { name: 'Link to' });
        fireEvent.change(field, { target: { value: 'medical' } });
        expect(await screen.findByText('Members, operations and records are unavailable.')).toBeInTheDocument();
        expect(screen.queryByText('Type more of the name to narrow.')).toBeNull();
        expect(rowTitles(await picker())[0]).toBe('Medical loadouts');
        h.targets.mockImplementation(async () => ({ wikiLinkTargets: {}, wikiLinkTargetsNarrow: [] }));
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(screen.queryByText('Members, operations and records are unavailable.')).toBeNull());
    });

    it('while the other kinds are read their place is the kit skeleton, named, and the pages still answer', async () => {
        h.targets.mockImplementation(() => new Promise(() => {}));
        await mount();
        fireEvent.click(screen.getByRole('button', { name: 'Link to' }));
        const field = await screen.findByRole('combobox', { name: 'Link to' });
        fireEvent.change(field, { target: { value: 'medical' } });
        // The typing's pause (250 ms) and then the kit's 200 ms before a wait draws.
        const wait = await screen.findByRole('status', { name: 'Looking for members, operations and records' }, { timeout: timeBudget(2_000) });
        expect(wait).toHaveAttribute('aria-busy', 'true');
        expect(wait.textContent).toBe('');
        expect(screen.queryByText(/Looking for members/)).toBeNull();
        expect(screen.queryByText('Members, operations and records are unavailable.')).toBeNull();
        expect(rowTitles(await picker())[0]).toBe('Medical loadouts');
    });

    it('a host that keeps no link node offers neither door', async () => {
        render(<WikiEditor profile="wiki" content={{}} editable />);
        expect(screen.queryByRole('button', { name: 'Link to' })).toBeNull();
        await act(async () => { editorIn().chain().focus().insertContent('[[rescue').run(); });
        expect(screen.queryByTestId('wiki-link-picker')).toBeNull();
    });
});
