import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import type { Editor } from '@tiptap/react';

// =============================================================================
// The one editor's own tools (Wiki Redesign 1p): select to format (six tools, each only where the host's profile keeps
// its mark or node), the drag handle and its keyboard twin (a whole block moves, the caret with it; the moves hidden at
// either end), table controls on the table (merge and split only while they can), the words' count with the reading
// time the path uses, and a Wiki page's heading ids kept through an edit (a deep link keeps its heading).
// =============================================================================

vi.mock('../services/apiService', () => ({ default: { getWikiLinkTargets: vi.fn(), uploadMedia: vi.fn(), uploadOrgMedia: vi.fn() } }));

import WikiEditor from '../components/views/wiki/WikiEditor';
import { moveBlock } from '../components/views/wiki/editor/blockMove';

for (const proto of [Element.prototype, Range.prototype] as Array<{ getClientRects?: unknown; getBoundingClientRect?: unknown }>) {
    if (typeof proto.getClientRects !== 'function') proto.getClientRects = () => [];
    if (typeof proto.getBoundingClientRect !== 'function') proto.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}

type Doc = { type: string; attrs?: Record<string, unknown>; content?: Doc[]; text?: string };
const editorIn = (): Editor => {
    const el = document.querySelector('.ProseMirror') as (HTMLElement & { editor?: Editor }) | null;
    if (!el?.editor) throw new Error('no editor mounted');
    return el.editor;
};
const p = (text: string): Doc => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const THREE = { type: 'doc', content: [p('First'), p('Second'), p('Third')] };
const texts = () => ((editorIn().getJSON() as Doc).content ?? []).map((n) => (n.content ?? []).map((c) => c.text ?? '').join(''));

describe('the drag handle\'s keyboard twin and its menu', () => {
    it('Alt with Arrow Down moves the caret\'s block down, the caret with it; Undo takes it back', async () => {
        render(<WikiEditor profile="wiki" content={THREE} editable />);
        await act(async () => { editorIn().chain().focus().setTextSelection(3).run(); });
        await act(async () => { fireEvent.keyDown(editorIn().view.dom, { key: 'ArrowDown', altKey: true }); });
        expect(texts()).toEqual(['Second', 'First', 'Third']);
        expect(editorIn().state.selection.$from.parent.textContent).toBe('First');
        await act(async () => { editorIn().chain().undo().run(); });
        expect(texts()).toEqual(['First', 'Second', 'Third']);
        await act(async () => { editorIn().chain().focus().setTextSelection(10).run(); });
        await act(async () => { fireEvent.keyDown(editorIn().view.dom, { key: 'ArrowUp', altKey: true }); });
        expect(texts()).toEqual(['Second', 'First', 'Third']);
    });

    it('moveBlock refuses past either end', async () => {
        render(<WikiEditor profile="wiki" content={THREE} editable />);
        const { state } = editorIn();
        expect(moveBlock(state, 0, 'up')).toBe(false);
        expect(moveBlock(state, 2, 'down')).toBe(false);
        expect(moveBlock(state, 1, 'up')).toBe(true);
    });

    it('the handle beside the caret\'s block offers Move up, Move down and Delete, hiding a move at either end', async () => {
        render(<WikiEditor profile="wiki" content={THREE} editable />);
        await act(async () => { editorIn().chain().focus().setTextSelection(3).run(); });
        fireEvent.click(await screen.findByRole('button', { name: 'Move this block' }));
        const menu = screen.getByRole('menu', { name: 'This block' });
        expect(within(menu).getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['Move down', 'Delete']);
        await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: 'Move down' })); });
        expect(texts()).toEqual(['Second', 'First', 'Third']);
    });

    it('a reader has no handle', () => {
        render(<WikiEditor profile="wiki" content={THREE} editable={false} />);
        expect(screen.queryByRole('button', { name: 'Move this block' })).toBeNull();
    });
});

describe('select to format: six tools, each only where the profile keeps it', () => {
    const toolsFor = async (profile: 'wikiPage' | 'wiki' | 'minimal') => {
        render(<WikiEditor profile={profile} content={{ type: 'doc', content: [p('Hold at two kilometres')] }} editable headingLevels={profile === 'minimal' ? [2, 3] : [1, 2, 3]} />);
        await act(async () => { editorIn().chain().focus().setTextSelection({ from: 1, to: 5 }).run(); });
        const bubble = await screen.findByTestId('wiki-format-bubble', {}, { timeout: 2000 });
        await waitFor(() => expect(within(bubble).getAllByRole('button').length).toBeGreaterThan(0));
        return within(bubble).getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    };
    it('a Wiki page: bold, italic, a web link, Link to, a heading, a quote', async () => {
        expect(await toolsFor('wikiPage')).toEqual(['Bold', 'Italic', 'Web link', 'Link to', 'Heading', 'Quote']);
    });
    it('Government\'s documents: no Link to (the wiki profile keeps no link node)', async () => {
        expect(await toolsFor('wiki')).toEqual(['Bold', 'Italic', 'Web link', 'Heading', 'Quote']);
    });
    it('the blurb and lessons: no quote (minimal keeps no blockquote)', async () => {
        expect(await toolsFor('minimal')).toEqual(['Bold', 'Italic', 'Web link', 'Heading']);
    });
    it('Bold marks the selection', async () => {
        await toolsFor('wiki');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Bold' })); });
        const first = ((editorIn().getJSON() as Doc).content ?? [])[0].content ?? [];
        expect(first[0]).toMatchObject({ text: 'Hold', marks: [{ type: 'bold' }] });
    });
});

describe('table controls sit on the table', () => {
    it('appear while the caret is in a table, merge and split only while they can', async () => {
        render(<WikiEditor profile="wiki" content={{ type: 'doc', content: [p('Above')] }} editable />);
        await act(async () => { editorIn().chain().focus().insertTable({ rows: 2, cols: 2, withHeaderRow: true }).run(); });
        const bar = await screen.findByTestId('wiki-table-controls', {}, { timeout: 2000 });
        const names = () => within(bar).getAllByRole('button').map((b) => b.textContent);
        await waitFor(() => expect(names()).toContain('Row below'));
        expect(names()).not.toContain('Merge');
        expect(names()).not.toContain('Split');
        await act(async () => { fireEvent.click(within(bar).getByRole('button', { name: 'Row below' })); });
        const table = ((editorIn().getJSON() as Doc).content ?? []).find((n) => n.type === 'table');
        expect(table?.content).toHaveLength(3);
    });
});

describe('the words\' count', () => {
    it('counts the words and gives the reading time the path uses (200 a minute, rounded up)', async () => {
        const words = Array.from({ length: 201 }, (_, i) => `w${i}`).join(' ');
        render(<WikiEditor profile="wikiPage" content={{ type: 'doc', content: [p(words)] }} editable />);
        expect(screen.getByTestId('wiki-editor-count').textContent).toBe('201 words · 2 min read');
    });

    it('an empty body gives no reading time (never 1 min read for 0 words)', async () => {
        render(<WikiEditor profile="wikiPage" content={{ type: 'doc', content: [] }} editable />);
        expect(screen.getByTestId('wiki-editor-count').textContent).toBe('0 words');
    });
});

describe('a Wiki page keeps its heading ids through an edit', () => {
    it('a heading the server named keeps its id in the body the editor sends back', async () => {
        const doc = { type: 'doc', content: [{ type: 'heading', attrs: { level: 2, id: 'rescue-steps' }, content: [{ type: 'text', text: 'Steps' }] }, p('Body')] };
        render(<WikiEditor profile="wikiPage" content={doc} editable />);
        await act(async () => { editorIn().chain().focus('end').insertContent(' more').run(); });
        const heading = ((editorIn().getJSON() as Doc).content ?? [])[0];
        expect(heading.attrs).toMatchObject({ level: 2, id: 'rescue-steps' });
    });
});
