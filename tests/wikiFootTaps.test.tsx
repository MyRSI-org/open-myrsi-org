import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';

// =============================================================================
// The two taps. This helped and Out of date sit fixed to the foot; a tap marks, a tap again takes it back, and the counts
// drawn are the server's answer, never a guess. After Out of date one optional question with three answers: Skip leaves
// the flag counted with no reason; "Something specific is wrong…" opens a note. A failed tap says so and leaves the
// counts as they were. Editors (wiki:edit_page; the server sends the reasons to them alone) see how many flagged it and
// why, never who.
// =============================================================================

vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], limitingMarkers: [] }) }));
vi.mock('../contexts/AuthContext', () => ({ useFormatDate: () => ({ date: (s: string) => s }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ userId }: { userId: number }) => <span>member {userId}</span> }));

import WikiReaderPage, { type WikiReaderHandlers } from '../components/views/wiki/reader/WikiReaderPage';
import type { WikiMarksView, WikiPage, WikiPageDetail, WikiStaleReasonRow } from '../types';

const ID = '33333333-3333-4333-8333-333333333333';
const page: WikiPage = { id: ID, parentPageId: null, title: 'Convoy SOP', classificationLevel: 0, sortOrder: 0, limitingMarkers: [], updatedAt: '2026-10-20T00:00:00Z', template: 'plain' };
const detail = (over: Partial<WikiPageDetail> = {}): WikiPageDetail => {
    const d = {
        ...page, content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Convoy words.' }] }] },
        createdAt: '2026-01-01T00:00:00Z', startedById: 3, lastEditorId: 3, contributorIds: [3], contributorCount: 1,
        helpedCount: 23, staleCount: 0, myMarks: { helped: false, stale: false }, linkedFrom: { items: [], withheld: 0, next: null }, ...over,
    } as WikiPageDetail & { sortOrder?: number };
    delete d.sortOrder;
    return d;
};
const marks = (helpedCount: number, staleCount: number, helped: boolean, stale: boolean): WikiMarksView => ({ helpedCount, staleCount, myMarks: { helped, stale } });

function mount(d: WikiPageDetail, h: WikiReaderHandlers, canEdit = false) {
    return render(
        <WikiReaderPage page={page} allPages={[page]} detail={{ status: 'ready', page: d, reload: vi.fn() }} canEdit={canEdit} canDelete={false}
            onEdit={vi.fn()} onDelete={vi.fn()} isDeleting={false} deleteError={null} handlers={h} />,
    );
}
const tap = (kind: 'helped' | 'stale') => document.querySelector(`[data-wiki-tap="${kind}"]`) as HTMLButtonElement;

describe('This helped', () => {
    it('marks, then takes the mark back; each count drawn is the server\'s answer', async () => {
        const h: WikiReaderHandlers = { mark: vi.fn(async () => marks(24, 0, true, false)), unmark: vi.fn(async () => marks(23, 0, false, false)) };
        mount(detail(), h);
        await screen.findByText('Convoy words.');
        expect(tap('helped')).toHaveTextContent('This helped23 people');
        expect(tap('helped')).toHaveAttribute('aria-pressed', 'false');
        await act(async () => { fireEvent.click(tap('helped')); });
        expect(h.mark).toHaveBeenCalledWith(ID, 'helped', undefined);
        expect(tap('helped')).toHaveTextContent('24 people');
        expect(tap('helped')).toHaveAttribute('aria-pressed', 'true');
        await act(async () => { fireEvent.click(tap('helped')); });
        expect(h.unmark).toHaveBeenCalledWith(ID, 'helped');
        expect(tap('helped')).toHaveTextContent('23 people');
        expect(tap('helped')).toHaveAttribute('aria-pressed', 'false');
    });

    it('a failed tap says so and leaves the counts as they were', async () => {
        const h: WikiReaderHandlers = { mark: vi.fn(async () => { throw new Error('That page is not available.'); }), unmark: vi.fn() };
        mount(detail(), h);
        await screen.findByText('Convoy words.');
        await act(async () => { fireEvent.click(tap('helped')); });
        expect(screen.getByRole('alert')).toHaveTextContent("Couldn't save your mark: That page is not available.");
        expect(tap('helped')).toHaveTextContent('23 people');
        expect(tap('helped')).toHaveAttribute('aria-pressed', 'false');
    });
});

describe('Out of date and its one question', () => {
    it('the flag counts at once; the question is skippable and Skip sends nothing more', async () => {
        const h: WikiReaderHandlers = { mark: vi.fn(async () => marks(23, 1, false, true)), unmark: vi.fn() };
        mount(detail(), h);
        await screen.findByText('Convoy words.');
        expect(tap('stale')).toHaveTextContent('Out of dateTap to flag');
        await act(async () => { fireEvent.click(tap('stale')); });
        expect(h.mark).toHaveBeenCalledTimes(1);
        expect(h.mark).toHaveBeenLastCalledWith(ID, 'stale', undefined);
        expect(tap('stale')).toHaveTextContent('1 person');
        const sheet = screen.getByRole('group', { name: 'Why is it out of date?' });
        expect(within(sheet).getAllByRole('button').map((b) => b.textContent)).toEqual(
            ['The game changed', "We don't do it this way any more", 'Something specific is wrong…', 'Skip'],
        );
        fireEvent.click(within(sheet).getByRole('button', { name: 'Skip' }));
        expect(screen.queryByRole('group', { name: 'Why is it out of date?' })).toBeNull();
        expect(h.mark).toHaveBeenCalledTimes(1);
    });

    it('an answer rides a second mark with its reason; the specific answer opens a note that rides with it', async () => {
        const h: WikiReaderHandlers = { mark: vi.fn(async () => marks(23, 1, false, true)), unmark: vi.fn() };
        mount(detail(), h);
        await screen.findByText('Convoy words.');
        await act(async () => { fireEvent.click(tap('stale')); });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: "We don't do it this way any more" })); });
        expect(h.mark).toHaveBeenLastCalledWith(ID, 'stale', { reason: 'not_how_we_do_it' });
        expect(screen.queryByRole('group', { name: 'Why is it out of date?' })).toBeNull();

        // Taking it back and flagging again asks again; this time the reader writes what is wrong.
        (h.unmark as ReturnType<typeof vi.fn>).mockResolvedValue(marks(23, 0, false, false));
        await act(async () => { fireEvent.click(tap('stale')); });
        expect(h.unmark).toHaveBeenCalledWith(ID, 'stale');
        expect(tap('stale')).toHaveTextContent('Tap to flag');
        await act(async () => { fireEvent.click(tap('stale')); });
        fireEvent.click(screen.getByRole('button', { name: 'Something specific is wrong…' }));
        fireEvent.change(screen.getByRole('textbox', { name: 'What is wrong' }), { target: { value: '  net changed to RESCUE NET  ' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
        expect(h.mark).toHaveBeenLastCalledWith(ID, 'stale', { reason: 'specific', note: 'net changed to RESCUE NET' });
        await waitFor(() => expect(screen.queryByRole('group', { name: 'Why is it out of date?' })).toBeNull());
    });

    it('the note is held to 280 characters', async () => {
        const h: WikiReaderHandlers = { mark: vi.fn(async () => marks(23, 1, false, true)), unmark: vi.fn() };
        mount(detail(), h);
        await screen.findByText('Convoy words.');
        await act(async () => { fireEvent.click(tap('stale')); });
        fireEvent.click(screen.getByRole('button', { name: 'Something specific is wrong…' }));
        const box = screen.getByRole('textbox', { name: 'What is wrong' }) as HTMLTextAreaElement;
        fireEvent.change(box, { target: { value: 'x'.repeat(400) } });
        expect(box.value).toHaveLength(280);
        expect(screen.getByText('0 left')).toBeInTheDocument();
    });
});

describe('what editors are told', () => {
    const reasons: WikiStaleReasonRow[] = [
        { reason: 'not_how_we_do_it', note: null }, { reason: 'not_how_we_do_it', note: null },
        { reason: 'specific', note: 'net changed to RESCUE NET weeks ago' },
    ];

    it('an editor sees how many flagged it, each reason with its count and the notes, never who; Mark as checked clears it', async () => {
        const markChecked = vi.fn(async () => ({}));
        mount(detail({ staleCount: 3, staleReasons: reasons }), { mark: vi.fn(), unmark: vi.fn(), markChecked }, true);
        await screen.findByText('Convoy words.');
        const box = document.querySelector('[data-wiki-editor-reasons]') as HTMLElement;
        expect(box).toHaveTextContent('3 people flagged it out of date');
        expect(box).toHaveTextContent("We don't do it this way any more · 2");
        expect(box).toHaveTextContent('Something specific is wrong · 1');
        expect(box).toHaveTextContent('net changed to RESCUE NET weeks ago');
        expect(box).not.toHaveTextContent(/member/);
        await act(async () => { fireEvent.click(within(box).getByRole('button', { name: 'Mark as checked' })); });
        expect(markChecked).toHaveBeenCalledWith(ID);
    });

    it('a reader who may not edit sees none of it, even were the reasons to arrive', async () => {
        mount(detail({ staleCount: 3, staleReasons: reasons }), { mark: vi.fn(), unmark: vi.fn() }, false);
        await screen.findByText('Convoy words.');
        expect(document.querySelector('[data-wiki-editor-reasons]')).toBeNull();
        expect(screen.queryByText(/net changed/)).toBeNull();
        expect(tap('stale')).toHaveTextContent('3 people');
    });
});
