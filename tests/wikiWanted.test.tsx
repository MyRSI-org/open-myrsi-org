import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, act, waitFor } from '@testing-library/react';

// =============================================================================
// Wanted: the server's list (`wiki_wanted`: red words from pages the reader may read, most wanted first, each with how
// many of those pages hold them and up to three named) drawn as sent, in its order, each led by its count, then its title
// and "Linked from" its named pages "and N more" (the rest of the count); the next page by the server's cursor; Write it
// only for a member who may add pages (hidden otherwise), the most wanted row's the primary one; a failed read says so in
// words with Try again, never an empty list; an empty one says nothing is wanted.
// =============================================================================

const h = vi.hoisted(() => ({
    pages: new Map<string | null, unknown>(),
    fail: false,
    asked: [] as Array<string | null>,
    refreshWiki: async () => undefined,
    rpc: async () => ({}),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ wikiPages: [], wikiPagesMeta: null, refreshWiki: h.refreshWiki, rpcAction: h.rpc }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getWikiWanted: async (after: string | null) => {
            h.asked.push(after);
            if (h.fail) throw new Error('down');
            return { wikiWanted: h.pages.get(after) ?? { entries: [], next: null } };
        },
    },
}));

import { WikiProvider } from '../contexts/WikiContext';
import WikiWanted from '../components/views/wiki/WikiWanted';

const ID = (n: number) => `5c000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const FIRST = {
    entries: [
        { label: 'Rescue loadout', pageCount: 6, sources: [{ id: ID(1), title: 'Search and rescue SOP' }, { id: ID(2), title: 'Medical loadouts' }, { id: ID(3), title: 'Your first week' }] },
        { label: 'Hangar etiquette', pageCount: 1, sources: [{ id: ID(4), title: 'Rules of the road' }] },
    ],
    next: 'cursor-2',
};
const SECOND = { entries: [{ label: 'Quantum fuel', pageCount: 1, sources: [] }], next: null };

function mount(onWrite?: (label: string) => void) {
    const onOpenPage = vi.fn();
    render(<WikiProvider><WikiWanted onOpenPage={onOpenPage} onWrite={onWrite} /></WikiProvider>);
    return { onOpenPage };
}
const rows = () => within(screen.getByRole('list')).getAllByRole('listitem');

beforeEach(() => {
    h.pages = new Map<string | null, unknown>([[null, FIRST], ['cursor-2', SECOND]]);
    h.fail = false;
    h.asked = [];
});

describe('the list is the server\'s', () => {
    it('drawn in the order sent, each led by its count, with its named pages (which open) and how many more', async () => {
        const { onOpenPage } = mount();
        await screen.findByText('Rescue loadout');
        expect(rows().map((r) => r.textContent)).toEqual([
            '6pagesRescue loadoutLinked from Search and rescue SOP, Medical loadouts, Your first week and 3 more',
            '1pageHangar etiquetteLinked from Rules of the road',
        ]);
        const named = screen.getByRole('link', { name: 'Medical loadouts' });
        expect(named).toHaveAttribute('href', `/?view=wiki&page=${ID(2)}`);
        fireEvent.click(named);
        expect(onOpenPage).toHaveBeenCalledWith(ID(2));
    });

    it('the next page is read by the server\'s cursor', async () => {
        mount();
        await screen.findByText('Rescue loadout');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Next/ })); });
        expect(await screen.findByText('Quantum fuel')).toBeInTheDocument();
        expect(h.asked).toEqual([null, 'cursor-2']);
    });
});

describe('Write it is for wiki:add_page only', () => {
    it('hidden without it; with it, each row writes its own words', async () => {
        mount();
        await screen.findByText('Rescue loadout');
        expect(screen.queryByRole('button', { name: 'Create page' })).toBeNull();
    });

    it('with it, Write it carries the row\'s words', async () => {
        const onWrite = vi.fn();
        mount(onWrite);
        await screen.findByText('Rescue loadout');
        const writes = screen.getAllByRole('button', { name: 'Create page' });
        expect(writes).toHaveLength(2);
        // The most wanted row's Write it is the primary action; the rest are quiet.
        expect(writes[0].className).toContain('text-on-brand');
        expect(writes[1].className).not.toContain('text-on-brand');
        fireEvent.click(writes[1]);
        expect(onWrite).toHaveBeenCalledWith('Hangar etiquette');
    });
});

describe('failures and empties are words', () => {
    it('a failed read is Unavailable with Try again, never "Nothing is wanted"', async () => {
        h.fail = true;
        mount();
        expect(await screen.findByText("Couldn't load wanted pages")).toBeInTheDocument();
        expect(screen.queryByText('No wanted pages')).toBeNull();
        h.fail = false;
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
        expect(await screen.findByText('Rescue loadout')).toBeInTheDocument();
    });

    it('an empty answer says nothing is wanted', async () => {
        h.pages = new Map<string | null, unknown>([[null, { entries: [], next: null }]]);
        mount();
        await waitFor(() => expect(screen.getByText('No wanted pages')).toBeInTheDocument());
        expect(screen.queryByRole('list')).toBeNull();
    });
});
