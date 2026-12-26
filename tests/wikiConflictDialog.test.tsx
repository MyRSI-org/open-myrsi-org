import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';

// =============================================================================
// The conflict dialog. Who saved and when; Open theirs in a new tab (the page's own address), Keep mine as a draft (the
// member's own draft of the page, with the version it started from), Copy my version out (the words to the clipboard),
// Overwrite anyway. A moved classification offers no Overwrite anyway (the server never writes over one). The writer's
// words stay in the editor whatever they choose.
// =============================================================================

vi.mock('../services/apiService', () => ({ default: { getWikiDrafts: vi.fn(async () => ({ wikiDrafts: { drafts: [], draft: null } })), uploadOrgMedia: vi.fn(), uploadMedia: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], limitingMarkers: [] }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((s: string) => `at ${s}`, { date: (s: string) => s });
    return {
        useFormatDate: () => fmt,
        useAuth: () => ({ currentUser: { clearanceLevel: { level: 1 }, limitingMarkers: [] } }),
    };
});
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ userId }: { userId: number }) => <span>member {userId}</span> }));

import WikiConflictDialog from '../components/views/wiki/editor/WikiConflictDialog';
import WikiPageEditor, { type WikiCall, type WikiSaveAnswer } from '../components/views/wiki/WikiPageEditor';
import type { WikiPage, WikiPageDetail } from '../types';

const PAGE_ID = '5a000000-0000-4000-8000-0000000000aa';
const OPENED_AT = '2026-10-01T00:00:00.000Z';
const PAGE: WikiPage = { id: PAGE_ID, parentPageId: null, title: 'Rescue SOP', classificationLevel: 0, sortOrder: 0, limitingMarkers: [], updatedAt: OPENED_AT };
const BODY = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hold at 2km until the commander calls it.' }] }] };
const OPENED = { ...PAGE, content: BODY, createdAt: '2026-01-01T00:00:00Z' } as unknown as WikiPageDetail;
const SAVED_AT = '2026-10-02T09:30:00.000Z';

describe('the dialog', () => {
    const base = { pageHref: `/?view=wiki&page=${PAGE_ID}`, when: (s: string) => `at ${s}`, onClose: vi.fn(), onKeepDraft: vi.fn(), onCopy: vi.fn(), onOverwrite: vi.fn() };

    it('says who saved and when, and offers the four ways on', () => {
        render(<WikiConflictDialog {...base} conflict={{ at: SAVED_AT, byId: 16, reclassified: false }} />);
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByText('member 16')).toBeInTheDocument();
        expect(dialog).toHaveTextContent('saved this page while you were editing');
        expect(dialog).toHaveTextContent(`Saved at ${SAVED_AT}.`);
        expect(dialog).toHaveTextContent('Your changes are still here and nothing has been lost yet.');
        const theirs = within(dialog).getByText('Open theirs in a new tab').closest('a')!;
        expect(theirs).toHaveAttribute('href', `/?view=wiki&page=${PAGE_ID}`);
        expect(theirs).toHaveAttribute('target', '_blank');
        for (const word of ['Keep mine as a draft', 'Copy my version out', 'Overwrite anyway']) expect(within(dialog).getByText(word)).toBeInTheDocument();
    });

    it('a moved classification offers no Overwrite anyway', () => {
        render(<WikiConflictDialog {...base} conflict={{ at: SAVED_AT, byId: 16, reclassified: true }} />);
        expect(screen.getByRole('dialog')).toHaveTextContent("This page's classification changed while you were editing");
        expect(screen.queryByText('Overwrite anyway')).toBeNull();
        expect(screen.getByText('Keep mine as a draft')).toBeInTheDocument();
    });

    it('names nobody when the save carried no one', () => {
        render(<WikiConflictDialog {...base} conflict={{ at: null, byId: null, reclassified: false }} />);
        expect(screen.getByRole('dialog')).toHaveTextContent('Someone saved this page while you were editing');
    });
});

describe('from the page editor', () => {
    let call: ReturnType<typeof vi.fn<WikiCall>>;
    let onSave: ReturnType<typeof vi.fn<(id: string, data: Record<string, unknown>) => Promise<WikiSaveAnswer>>>;
    let writeText: ReturnType<typeof vi.fn>;
    beforeEach(() => {
        call = vi.fn<WikiCall>(async (action: string) => (action === 'wiki:edit_heartbeat' ? { editorIds: [] } : { id: 'd1' }));
        onSave = vi.fn<(id: string, data: Record<string, unknown>) => Promise<WikiSaveAnswer>>(async () => ({ conflict: { at: SAVED_AT, byId: 16, reclassified: false } }));
        writeText = vi.fn(async () => undefined);
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    });
    const conflictOpen = async () => {
        render(<WikiPageEditor page={PAGE} opened={OPENED} allPages={[]} onSave={onSave} onSaved={vi.fn()} onCancel={vi.fn()} call={call} />);
        await screen.findByText(/Hold at 2km/);
        await act(async () => { fireEvent.click(screen.getByText('Save')); });
        return screen.findByRole('dialog');
    };

    it('Keep mine as a draft keeps the words as the member\'s own draft of the page, with the version it started from', async () => {
        await conflictOpen();
        await act(async () => { fireEvent.click(screen.getByText('Keep mine as a draft')); });
        expect(call).toHaveBeenCalledWith('wiki:save_draft', expect.objectContaining({ pageId: PAGE_ID, title: 'Rescue SOP', template: 'plain', baseUpdatedAt: OPENED_AT, content: expect.objectContaining({ type: 'doc' }) }));
        const sent = call.mock.calls.find((c) => c[0] === 'wiki:save_draft')![1] as { content: unknown };
        expect(JSON.stringify(sent.content)).toContain('Hold at 2km');
        expect(await screen.findByText(/Kept as a draft/)).toBeInTheDocument();
        // Nothing was written over theirs.
        expect(onSave).toHaveBeenCalledTimes(1);
    });

    it('Copy my version out puts the title and the words on the clipboard', async () => {
        await conflictOpen();
        await act(async () => { fireEvent.click(screen.getByText('Copy my version out')); });
        expect(writeText).toHaveBeenCalledWith('Rescue SOP\n\nHold at 2km until the commander calls it.');
        expect(await screen.findByText('Copied your version.')).toBeInTheDocument();
    });

    it('a copy the browser refuses says so', async () => {
        writeText.mockRejectedValueOnce(new Error('denied'));
        await conflictOpen();
        await act(async () => { fireEvent.click(screen.getByText('Copy my version out')); });
        expect(await screen.findByText(/Couldn't copy/)).toBeInTheDocument();
    });

    it('closing the dialog leaves the words in the editor', async () => {
        await conflictOpen();
        await act(async () => { fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }); fireEvent(screen.getByRole('dialog'), new Event('cancel')); });
        expect(screen.getByText(/Hold at 2km/)).toBeInTheDocument();
        expect(screen.getByText('Save')).toBeInTheDocument();
    });
});
