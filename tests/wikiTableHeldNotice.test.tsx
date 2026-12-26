import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

// =============================================================================
// A table stored before the bounds and wider than 100 columns is drawn cut (lib/tiptapDrawn.ts heldRows), and a save of what
// the editor shows keeps the cut. The editor, while editable, says so above the body; a reader is told nothing, and a table
// within the bounds draws no notice.
// =============================================================================

vi.mock('../services/apiService', () => ({ default: { getWikiLinkTargets: vi.fn(), uploadMedia: vi.fn(), uploadOrgMedia: vi.fn() } }));

import WikiEditor from '../components/views/wiki/WikiEditor';

for (const proto of [Element.prototype, Range.prototype] as Array<{ getClientRects?: unknown; getBoundingClientRect?: unknown }>) {
    if (typeof proto.getClientRects !== 'function') proto.getClientRects = () => [];
    if (typeof proto.getBoundingClientRect !== 'function') proto.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}

const cell = (text = 'c') => ({ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const pageWith = (cells: number) => ({
    type: 'doc',
    content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Page text' }] },
        { type: 'table', content: [{ type: 'tableRow', content: Array.from({ length: cells }, (_, i) => cell(`c${i}`)) }] },
    ],
});
const WORDS = 'A table on this page was too large to edit whole. It is shown cut to 100 columns, and saving the page keeps the cut.';

describe('a stored table the draw cut', () => {
    it('101 columns in an editable editor: the notice above the body, in words, with no em dash', () => {
        render(<WikiEditor profile="wikiPage" content={pageWith(101)} editable />);
        const notice = screen.getByTestId('wiki-editor-table-held');
        expect(notice.textContent).toBe(WORDS);
        expect(notice.textContent).not.toContain('—');
        // Above the body: the notice comes before the editor's frame.
        const frame = document.querySelector('.wk-editor-frame')!;
        expect(notice.compareDocumentPosition(frame) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('a table within the bounds draws no notice', () => {
        render(<WikiEditor profile="wikiPage" content={pageWith(100)} editable />);
        expect(screen.queryByTestId('wiki-editor-table-held')).toBeNull();
    });

    it('a reader (not editable) is told nothing', () => {
        render(<WikiEditor profile="wikiPage" content={pageWith(101)} editable={false} />);
        expect(screen.queryByTestId('wiki-editor-table-held')).toBeNull();
    });
});
