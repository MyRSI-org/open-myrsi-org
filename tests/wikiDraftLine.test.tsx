import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

// =============================================================================
// The draft line. Opening a page's editor asks for THIS member's draft of THIS page: "You have a draft from 2 days ago",
// Open it (the draft's words) and Discard. Nothing when there is none; a failed read says so with Try again, never "no
// draft".
// =============================================================================

vi.mock('../services/apiService', () => ({ default: {} }));

import WikiDraftLine from '../components/views/wiki/editor/WikiDraftLine';

const PAGE = '5a000000-0000-4000-8000-0000000000aa';
const OPENED_AT = '2026-10-20T10:00:00.000Z';
const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000 - 60_000).toISOString();
const draftBody = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'My kept words' }] }] };
const answer = (draft: Record<string, unknown> | null) => ({ wikiDrafts: { drafts: [], draft } });
const DRAFT = { id: 'd1', pageId: PAGE, parentPageId: null, title: 'SOP', template: 'plain', baseUpdatedAt: OPENED_AT, savedAt: twoDaysAgo, content: draftBody };

const mount = (read: (id: string) => Promise<unknown>, onOpen = vi.fn(), onDiscard = vi.fn(async () => undefined)) => {
    const view = render(<WikiDraftLine pageId={PAGE} pageUpdatedAt={OPENED_AT} date={(s) => s} onOpen={onOpen} onDiscard={onDiscard} read={read} />);
    return { ...view, onOpen, onDiscard };
};

describe('the draft line', () => {
    it('asks for the member\'s own draft of this page and offers Open it and Discard', async () => {
        const read = vi.fn(async () => answer(DRAFT));
        const { onOpen } = mount(read);
        expect(await screen.findByText('You have a draft from 2 days ago.')).toBeInTheDocument();
        expect(read).toHaveBeenCalledWith(PAGE, expect.anything());
        fireEvent.click(screen.getByText('Open it'));
        expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'd1', content: draftBody }));
        expect(screen.queryByText(/You have a draft/)).toBeNull();
    });

    it('says when the page was saved after the draft', async () => {
        mount(async () => answer({ ...DRAFT, baseUpdatedAt: '2026-10-10T00:00:00.000Z' }));
        expect(await screen.findByText('You have a draft from 2 days ago, and the page was saved after it.')).toBeInTheDocument();
    });

    it('Discard removes it and the line goes', async () => {
        const { onDiscard } = mount(async () => answer(DRAFT));
        await screen.findByText(/You have a draft/);
        await act(async () => { fireEvent.click(screen.getByText('Discard')); });
        expect(onDiscard).toHaveBeenCalledTimes(1);
        expect(screen.queryByText(/You have a draft/)).toBeNull();
    });

    it('a discard that failed says so and keeps the line', async () => {
        mount(async () => answer(DRAFT), vi.fn(), vi.fn(async () => { throw new Error('That draft is not available.'); }));
        await screen.findByText(/You have a draft/);
        await act(async () => { fireEvent.click(screen.getByText('Discard')); });
        expect(screen.getByRole('alert')).toHaveTextContent('That draft is not available.');
        expect(screen.getByText(/You have a draft/)).toBeInTheDocument();
    });

    it('draws nothing with no draft, or with a draft of another page', async () => {
        const { container, unmount } = mount(async () => answer(null));
        await act(async () => { await Promise.resolve(); });
        expect(container).toBeEmptyDOMElement();
        unmount();
        const other = mount(async () => answer({ ...DRAFT, pageId: '5a000000-0000-4000-8000-0000000000bb' }));
        await act(async () => { await Promise.resolve(); });
        expect(other.container).toBeEmptyDOMElement();
    });

    it('a failed read says so, never "no draft", and Try again asks again', async () => {
        const read = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(answer(DRAFT));
        mount(read);
        expect(await screen.findByText("Couldn't check for a draft of yours.")).toBeInTheDocument();
        await act(async () => { fireEvent.click(screen.getByText('Try again')); });
        expect(await screen.findByText(/You have a draft/)).toBeInTheDocument();
    });
});
