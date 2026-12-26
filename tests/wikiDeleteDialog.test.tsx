import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react';

// =============================================================================
// The delete dialog (Wiki Redesign 1l "Deletion gets the same treatment"). It says what the delete touches from the
// server's preview: readable pages linking here by name, "and N more", the pages the viewer may not read as a count in
// place. A page with pages under it draws the server's refusal words and no Delete; a refusal at the delete itself is shown
// in the server's words; a preview that failed says so, with Try again.
// =============================================================================

vi.mock('../services/apiService', () => ({ default: {} }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ person }: { person: { name: string } }) => <span data-member-chip="">{person.name}</span> }));

import WikiDeleteDialog from '../components/views/wiki/editor/WikiDeleteDialog';
import { WIKI_DELETE_HAS_CHILDREN_WORDS } from '../lib/wiki/vocab';
import { WIKI_DELETE_HAS_CHILDREN_WORDS as SERVER_WORDS } from '../lib/db/wiki';

const ID = '5a000000-0000-4000-8000-0000000000aa';
const preview = (over: Record<string, unknown> = {}) => ({
    wikiDeletePreview: { linkedFrom: [{ id: 'a', title: 'Rescue Wing standing orders' }, { id: 'b', title: 'Medevac checklist' }], linkedFromMore: 3, withheld: 2, hasChildren: false, cut: false, ...over },
});
const mount = (read: (id: string) => Promise<unknown>, onDelete = vi.fn(async () => undefined), classified = false) => {
    render(<WikiDeleteDialog open pageId={ID} title="Search and rescue SOP" classified={classified} onClose={vi.fn()} onDelete={onDelete} read={read} />);
    return onDelete;
};

describe('what the delete touches', () => {
    it('names the readable pages linking here, counts the rest, and says the links turn red', async () => {
        const read = vi.fn(async () => preview());
        mount(read);
        expect(await screen.findByText('Rescue Wing standing orders')).toBeInTheDocument();
        expect(read).toHaveBeenCalledWith(ID, expect.anything());
        expect(screen.getByText('Medevac checklist')).toBeInTheDocument();
        expect(screen.getByText('and 3 more')).toBeInTheDocument();
        expect(screen.getByText('2 pages you cannot read link here.')).toBeInTheDocument();
        expect(screen.getByText(/turn red and the page joins Wanted/)).toBeInTheDocument();
        expect(screen.getByText('Delete page')).toBeInTheDocument();
    });

    it('a classified page\'s links read as removed', async () => {
        mount(async () => preview(), undefined, true);
        expect(await screen.findByText('Links to it will read as removed.')).toBeInTheDocument();
    });

    it('a page with pages under it says the server\'s words and draws no Delete', async () => {
        expect(WIKI_DELETE_HAS_CHILDREN_WORDS).toBe(SERVER_WORDS);
        mount(async () => preview({ hasChildren: true }));
        expect(await screen.findByText(WIKI_DELETE_HAS_CHILDREN_WORDS)).toBeInTheDocument();
        expect(screen.queryByText('Delete page')).toBeNull();
    });

    it('a refusal at the delete itself is shown in the server\'s words', async () => {
        const onDelete = vi.fn(async () => { throw new Error(SERVER_WORDS); });
        mount(async () => preview({ linkedFrom: [], linkedFromMore: 0, withheld: 0 }), onDelete);
        expect(await screen.findByText('No page links here.')).toBeInTheDocument();
        await act(async () => { fireEvent.click(screen.getByText('Delete page')); });
        expect(onDelete).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('alert')).toHaveTextContent(SERVER_WORDS);
    });

    it('a preview that failed says so, offers Try again, and still lets the server decide', async () => {
        const read = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(preview());
        mount(read);
        expect(await screen.findByText("Couldn't check what links here.")).toBeInTheDocument();
        expect(screen.getByText('Delete page')).toBeInTheDocument();
        await act(async () => { fireEvent.click(screen.getByText('Try again')); });
        expect(await screen.findByText('Rescue Wing standing orders')).toBeInTheDocument();
        expect(read).toHaveBeenCalledTimes(2);
    });

    it('the one 404 is the page not available, with no Delete', async () => {
        mount(async () => null);
        expect(await screen.findByText('That page is not available.')).toBeInTheDocument();
        expect(screen.queryByText('Delete page')).toBeNull();
    });
});

// The preview names the staff notes linking here as Linked from reads them for this viewer.
describe('the staff notes linking here', () => {
    const notes = (staffNotes: unknown) => async () => preview({ linkedFrom: [], linkedFromMore: 0, withheld: 0, staffNotes });

    it('each member through their chip and which note links, "and N more", and the links turn red', async () => {
        mount(notes({ state: 'ok', items: [{ memberId: 11, name: 'Ann Able', admin: true, personnel: false }, { memberId: 12, name: 'Bo Brand', admin: true, personnel: true }], more: 2, cut: false }));
        const box = await screen.findByText('Staff notes').then((h) => h.parentElement as HTMLElement);
        expect(within(box).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Ann Able in the admin notes', 'Bo Brand in the admin and personnel notes']);
        expect(within(box).getByText('and 2 more')).toBeInTheDocument();
        expect(screen.getByText(/turn red and the page joins Wanted/)).toBeInTheDocument();
        expect(screen.queryByText('No page links here.')).toBeNull();
    });

    it('none: nothing drawn for them; a cut says so; an unreadable answer says it could not check, never none', async () => {
        mount(notes({ state: 'ok', items: [], more: 0, cut: false }));
        expect(await screen.findByText('No page links here.')).toBeInTheDocument();
        expect(screen.queryByText('Staff notes')).toBeNull();
        cleanup();
        mount(notes({ state: 'ok', items: [], more: 0, cut: true }));
        expect(await screen.findByText("Couldn't read every staff note linking here.")).toBeInTheDocument();
        cleanup();
        for (const raw of [{ state: 'unavailable' }, undefined]) {
            mount(notes(raw));
            expect(await screen.findByText("Couldn't check the staff notes linking here.")).toBeInTheDocument();
            expect(screen.queryByText('Staff notes')).toBeNull();
            cleanup();
        }
    });
});
