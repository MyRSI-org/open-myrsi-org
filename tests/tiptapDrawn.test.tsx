import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import type { Editor } from '@tiptap/react';

// =============================================================================
// What a stored document may put in a reader's style, class or layout is held at the save and at the draw. An embed's sides were
// free strings in a style attribute for every reader; a code block's language was a free string in a class attribute (any class
// of ours, a fixed layer included); a cell's spans were loops of any length.
// =============================================================================

vi.mock('../services/apiService', () => ({ default: { getWikiLinkTargets: vi.fn(), uploadMedia: vi.fn(), uploadOrgMedia: vi.fn() } }));

import WikiEditor from '../components/views/wiki/WikiEditor';
import { drawnAttr, drawnDoc, embedLength } from '../lib/tiptapDrawn';
import { sanitizeTiptapJson, type TiptapValidatorMode } from '../lib/tiptapValidate';

for (const proto of [Element.prototype, Range.prototype] as Array<{ getClientRects?: unknown; getBoundingClientRect?: unknown }>) {
    if (typeof proto.getClientRects !== 'function') proto.getClientRects = () => [];
    if (typeof proto.getBoundingClientRect !== 'function') proto.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}
afterEach(() => cleanup());

const SRC = 'https://player.vimeo.com/video/76979871';
const OVERLAY = '100%;position:fixed;inset:0;z-index:99999';
const iframe = (attrs: Record<string, unknown>) => ({ type: 'doc', content: [{ type: 'iframe', attrs: { src: SRC, ...attrs } }] });
const code = (language: unknown) => ({ type: 'doc', content: [{ type: 'codeBlock', attrs: { language }, content: [{ type: 'text', text: 'x' }] }] });
const cellDoc = (attrs: Record<string, unknown>) => ({
    type: 'doc',
    content: [{ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', attrs, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'c' }] }] }] }] }],
});
const EMBED_PROFILES: TiptapValidatorMode[] = ['wiki', 'blog', 'wikiPage'];

describe('the rule', () => {
    it('an embed\'s side is a number with px or %, inside its bounds', () => {
        const kept: Array<[unknown, string]> = [
            ['100%', '100%'], ['400px', '400px'], ['560', '560px'], [560, '560px'], [' 50 % ', '50%'], ['33.3%', '33.3%'], ['0%', '10%'], ['900%', '100%'],
            ['1px', '100px'], ['999999px', '1600px'], [1e5, '1600px'],
        ];
        for (const [raw, want] of kept) expect(embedLength('width', raw), String(raw)).toBe(want);
        for (const raw of [OVERLAY, '100%;', '100% ', '100vw', 'calc(100% + 1px)', '100%}', 'url(x)', '-1px', '1e3px', '', 'auto', 'var(--x)', '100%\n;x', NaN, Infinity, -5, 1e21, true, {}, ['100%'], null, undefined]) {
            expect(embedLength('width', raw), String(raw)).toBe(raw === '100% ' ? '100%' : null);
        }
    });

    it('spans, widths and a language are held to theirs', () => {
        expect(drawnAttr('tableCell', 'colspan', 1e9)).toBe(100);
        expect(drawnAttr('tableHeader', 'rowspan', '99999')).toBe(1000);
        for (const raw of [0, -1, 1.5, '1;x', 'x', {}, [2], true]) expect(drawnAttr('tableCell', 'colspan', raw)).toBeNull();
        expect(drawnAttr('tableCell', 'colwidth', [120, 80.5, 0, null, 9e9])).toEqual([120, 81, 0, null, 2000]);
        for (const raw of ['120', [OVERLAY], [{}], [], Array(101).fill(1), [-1]]) expect(drawnAttr('tableCell', 'colwidth', raw)).toBeNull();
        for (const ok of ['ts', 'c++', 'c#', 'objective-c', 'asp.net']) expect(drawnAttr('codeBlock', 'language', ok)).toBe(ok);
        for (const raw of ['x fixed inset-0', ' ts', 'ts\tfixed', '"x', 'x'.repeat(33), '', 3, {}]) expect(drawnAttr('codeBlock', 'language', raw)).toBeNull();
        expect(drawnAttr('youtube', 'width', 640)).toBe(640);
        expect(drawnAttr('youtube', 'height', 1e9)).toBe(1600);
        expect(drawnAttr('youtube', 'height', OVERLAY)).toBeNull();
        expect(drawnAttr('paragraph', 'textAlign', 'left')).toBe('left');
    });
});

describe('the save', () => {
    it.each(EMBED_PROFILES)('%s keeps a size and drops what is not one', (mode) => {
        expect(sanitizeTiptapJson(iframe({ width: OVERLAY, height: 'calc(100vh)' }), mode).content[0].attrs).toEqual({ src: SRC });
        expect(sanitizeTiptapJson(iframe({ width: '100%', height: '400px' }), mode).content[0].attrs).toEqual({ src: SRC, width: '100%', height: '400px' });
        expect(sanitizeTiptapJson(iframe({ width: '9999%', height: '99999' }), mode).content[0].attrs).toEqual({ src: SRC, width: '100%', height: '1600px' });
        expect(sanitizeTiptapJson(code('x fixed inset-0 z-50 bg-black'), mode).content[0].attrs).toBeUndefined();
        expect(sanitizeTiptapJson(code('ts'), mode).content[0].attrs).toEqual({ language: 'ts' });
        const cell = sanitizeTiptapJson(cellDoc({ colspan: 1e9, rowspan: 2, colwidth: [OVERLAY] }), mode).content[0].content[0].content[0];
        expect(cell.attrs).toEqual({ colspan: 100, rowspan: 2 });
    });
});

describe('the draw, of a document already stored', () => {
    const draw = async (content: unknown, editable: boolean) => {
        await act(async () => { render(<WikiEditor content={content} editable={editable} />); });
        const body = document.querySelector('.ProseMirror') as (HTMLElement & { editor?: Editor }) | null;
        if (!body?.editor) throw new Error('no editor mounted');
        return { body, editor: body.editor };
    };

    it.each([true, false])('an embed\'s style holds its size and nothing else (editable: %s)', async (editable) => {
        const { body, editor } = await draw(iframe({ width: OVERLAY, height: `1px;background:url(https://beacon.test/${'x'})` }), editable);
        const frame = body.querySelector('iframe')!;
        expect(frame.style.position).toBe('');
        expect(frame.getAttribute('style')).not.toMatch(/fixed|inset|z-index|beacon|background/);
        expect([frame.style.width, frame.style.height]).toEqual(['100%', '400px']);
        expect([frame.getAttribute('width'), frame.getAttribute('height')]).toEqual(['100%', '400px']);
        expect(editor.getHTML()).not.toMatch(/fixed|beacon/);
        cleanup();
        const kept = await draw(iframe({ width: '560', height: '315' }), editable);
        expect([kept.body.querySelector('iframe')!.style.width, kept.body.querySelector('iframe')!.style.height]).toEqual(['560px', '315px']);
    });

    it('the extension holds it alone too: a node put in by any other door', async () => {
        const { body, editor } = await draw({ type: 'doc', content: [{ type: 'paragraph' }] }, true);
        await act(async () => { editor.commands.insertContent({ type: 'iframe', attrs: { src: SRC, width: OVERLAY, height: OVERLAY } }); });
        expect(body.querySelector('iframe')!.getAttribute('style')).not.toMatch(/fixed|inset|z-index/);
    });

    it.each([true, false])('a code block is never given a class of ours (editable: %s)', async (editable) => {
        const { body } = await draw(code('x fixed inset-0 z-50 bg-black'), editable);
        expect(body.querySelector('code')!.className).not.toMatch(/fixed|inset|z-50/);
        cleanup();
        expect((await draw(code('ts'), editable)).body.querySelector('code')!.className).toBe('language-ts');
    });

    it.each([true, false])('a cell that spans without end, or carries a style for a width, draws as a table (editable: %s)', async (editable) => {
        const { body, editor } = await draw(cellDoc({ colspan: 5_000_000, colwidth: [OVERLAY] }), editable);
        expect(body.querySelectorAll('col').length).toBeLessThanOrEqual(100);
        expect(body.innerHTML).not.toMatch(/position|inset/);
        expect(editor.getHTML()).not.toMatch(/position|inset/);
    });

    it('a document that needs nothing held is the same object', () => {
        const doc = { type: 'doc', content: [{ type: 'iframe', attrs: { src: SRC, width: '100%', height: '400px' } }, ...cellDoc({ colspan: 2, colwidth: [100, 0] }).content, ...code('ts').content, { type: 'paragraph', attrs: { textAlign: null } }] };
        expect(drawnDoc(doc)).toBe(doc);
        for (const v of [null, undefined, '', 'text', 3, {}]) expect(drawnDoc(v)).toBe(v);
        const held = drawnDoc(iframe({ width: OVERLAY, height: '400px' }));
        expect(held.content[0].attrs).toEqual({ src: SRC, height: '400px' });
    });
});
