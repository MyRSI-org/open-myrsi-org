import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, act, cleanup } from '@testing-library/react';

// =============================================================================
// The Wiki home. The blocks are the server's home read (`wiki_home`, every block over the pages the reader may read): What
// people use, Needs a person (flagged, the top of Wanted, reference pages unchecked), the writers, Start here and Featured;
// By what you came for counts the reader's tree (and says "+" when the tree was cut). Week one's empties say why in one
// plain line; a block that failed says so in words, alone, with Try again; nothing is drawn that the read did not send.
// =============================================================================

const h = vi.hoisted(() => ({
    answer: null as unknown,
    fail: false,
    reads: 0,
    refreshWiki: async () => undefined,
    rpc: async () => ({}),
    fmt: Object.assign((s: string) => s, { date: (s: string) => `D(${String(s).slice(0, 10)})`, prefs: {} }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ wikiPages: [], wikiPagesMeta: null, refreshWiki: h.refreshWiki, rpcAction: h.rpc }) }));
vi.mock('../contexts/AuthContext', () => ({ useFormatDate: () => h.fmt }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ userId }: { userId: number }) => <span data-member-chip={userId}>member {userId}</span> }));
vi.mock('../services/apiService', () => ({
    default: { getWikiHome: async () => { h.reads += 1; if (h.fail) throw new Error('down'); return { wikiHome: h.answer }; } },
}));

import { WikiProvider } from '../contexts/WikiContext';
import { SubsetWatchContext } from '../contexts/useWatchSubset';
import { countingWatch } from './helpers/countingWatch';
import WikiHomePage from '../components/views/wiki/WikiHomePage';
import type { WikiPage, WikiHomeView, WikiHomeConfig } from '../types';
import { WIKI_UPDATE_EVENT } from '../lib/wikiRealtime';

type HomeProps = Omit<React.ComponentProps<typeof WikiHomePage>, 'editing' | 'onEditing'>;
/** Edit home is the Wiki's module bar's (WikiView, tests/wikiHomeBar.test.tsx); this stands in for the bar around the home alone. */
function Home(props: HomeProps) {
    const [editing, setEditing] = React.useState(false);
    return (
        <>
            {props.canEdit && !editing && <button type="button" onClick={() => setEditing(true)}>Edit home</button>}
            <WikiHomePage {...props} editing={editing} onEditing={setEditing} />
        </>
    );
}

describe('where the home sits (1i)', () => {
    it('one centred column at the reading width, its blocks side by side on it: never pinned left with the rest of a wide page empty', async () => {
        h.answer = FULL;
        mount([tree(1, 'doctrine')]);
        await screen.findAllByText('Search and rescue SOP');
        const home = document.querySelector('[data-wiki-home]') as HTMLElement;
        expect(home).toHaveAttribute('data-page-body', 'read');
        expect(home).toHaveClass('mx-auto', 'w-full', 'max-w-[820px]');
        expect(home.contains(screen.getByRole('region', { name: 'Needs a person' }))).toBe(true);
        cleanup();
    });
});

const ID = (n: number) => `5b000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const tree = (n: number, template: WikiPage['template'], extra: Partial<WikiPage> = {}): WikiPage => ({
    id: ID(n), parentPageId: null, title: `Page ${n}`, classificationLevel: 0, sortOrder: n, limitingMarkers: [], updatedAt: '2026-10-20T00:00:00Z', template, ...extra,
});
const ok = <T,>(data: T) => ({ state: 'ok' as const, data });
const EMPTY: WikiHomeView = {
    startHere: ok(null), featured: ok([]), used: ok([]),
    needs: ok({ flagged: [], flaggedMore: false, wanted: [], wantedMore: false, unchecked: [], uncheckedMore: false }),
    writers: ok({ writers: [], more: false }),
    welcome: ok(null),
};
const FULL: WikiHomeView = {
    startHere: ok({ id: ID(90), title: 'Your first week', template: 'onboarding', blurb: 'Start here.' }),
    featured: ok([{ id: ID(91), title: 'Rules of the road', template: 'plain', blurb: 'How we fly together.' }]),
    used: ok([{ id: ID(1), title: 'Search and rescue SOP', template: 'doctrine', helpedCount: 23 }, { id: ID(2), title: 'Medical loadouts', template: 'reference', helpedCount: 17 }]),
    needs: ok({
        flagged: [{ id: ID(1), title: 'Search and rescue SOP', template: 'doctrine', staleCount: 3 }], flaggedMore: false,
        wanted: [{ label: 'Rescue loadout', pageCount: 6, sources: [] }], wantedMore: true,
        unchecked: [{ id: ID(2), title: 'Price reference', template: 'reference', checkedAt: null }, { id: ID(3), title: 'Metals', template: 'reference', checkedAt: '2026-03-01T00:00:00Z' }], uncheckedMore: false,
    }),
    writers: ok({ writers: [{ userId: 15, pageCount: 18, lastAt: '2026-10-01T00:00:00Z' }, { userId: 22, pageCount: 1, lastAt: '2026-09-01T00:00:00Z' }], more: true }),
    welcome: ok({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Welcome to the Rangers.' }] }] }),
};

const handlers = () => ({ onOpenPage: vi.fn(), onOpenWanted: vi.fn(), onSaveConfig: vi.fn(async () => undefined) });
function mount(pages: WikiPage[], opts: { canEdit?: boolean; cut?: boolean } = {}) {
    const hs = handlers();
    render(
        <WikiProvider>
            <Home config={{}} visiblePages={pages} pagesCut={opts.cut} canEdit={opts.canEdit ?? false} {...hs} />
        </WikiProvider>,
    );
    return hs;
}
const card = (name: string) => screen.getByRole('region', { name });

beforeEach(() => { h.answer = EMPTY; h.fail = false; h.reads = 0; });

describe('the blocks are the home read', () => {
    it('What people use, Needs a person and the writers draw what the read sent, and open what they name', async () => {
        h.answer = FULL;
        const hs = mount([tree(1, 'doctrine'), tree(2, 'reference')]);
        await within(card('What people use')).findByText('Search and rescue SOP');
        expect(within(card('What people use')).getAllByRole('button').map((b) => b.textContent)).toEqual(['23 helpedSearch and rescue SOPDoctrine', '17 helpedMedical loadoutsReference']);

        const needs = card('Needs a person');
        expect(within(needs).getByText('3 people flagged it out of date')).toBeInTheDocument();
        expect(within(needs).getByText('6 pages link to it · not written yet')).toBeInTheDocument();
        expect(within(needs).getByText('Never checked')).toBeInTheDocument();
        expect(within(needs).getByText('Last checked D(2026-03-01)')).toBeInTheDocument();
        // Four rows shown and Wanted holds more: the count is a floor.
        expect(within(needs).getByText('4+')).toBeInTheDocument();
        fireEvent.click(within(needs).getByText('Rescue loadout'));
        expect(hs.onOpenWanted).toHaveBeenCalledTimes(1);
        fireEvent.click(within(needs).getByText('Price reference'));
        expect(hs.onOpenPage).toHaveBeenCalledWith(ID(2));

        const writers = card('The people who wrote it');
        expect(within(writers).getAllByText(/member \d+/).map((e) => e.getAttribute('data-member-chip'))).toEqual(['15', '22']);
        expect(within(writers).getByText('· 18 pages')).toBeInTheDocument();
        expect(within(writers).getByText('· 1 page')).toBeInTheDocument();
        expect(within(writers).getByText('and others')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Start here' }));
        expect(hs.onOpenPage).toHaveBeenLastCalledWith(ID(90));
        expect(within(card('Featured')).getByText('How we fly together.')).toBeInTheDocument();
    });
});

describe('week one: each empty block says why, in one plain line', () => {
    it('no marks, no writers, nothing waiting and no template yet', async () => {
        mount([tree(1, 'plain'), tree(2, 'plain')]);
        expect(await within(card('What people use')).findByText('Empty until readers tap This helped on the pages they use.')).toBeInTheDocument();
        expect(within(card('Needs a person')).getByText('Nothing needs a person right now.')).toBeInTheDocument();
        expect(within(card('The people who wrote it')).getByText('Writers appear here from their first save after 16.0.')).toBeInTheDocument();
        expect(within(card('By what you came for')).getByText('No page has a template yet.')).toBeInTheDocument();
        // No Start here is set, and Featured has nothing: neither is drawn.
        expect(screen.queryByRole('button', { name: 'Start here' })).toBeNull();
        expect(screen.queryByRole('region', { name: 'Featured' })).toBeNull();
    });
});

describe('failures are words, each block alone', () => {
    it('a block the read could not answer says so, beside the blocks it did answer', async () => {
        h.answer = { ...FULL, used: { state: 'unavailable' }, writers: { state: 'unavailable' } };
        mount([tree(1, 'doctrine')]);
        expect(await within(card('What people use')).findByText('What people use is unavailable.')).toBeInTheDocument();
        expect(within(card('The people who wrote it')).getByText('The writers are unavailable.')).toBeInTheDocument();
        expect(within(card('Needs a person')).getByText('3 people flagged it out of date')).toBeInTheDocument();
        // Never a confident empty in place of the failure.
        expect(screen.queryByText('Empty until readers tap This helped on the pages they use.')).toBeNull();
    });

    it('a failed read leaves every block in words with Try again, and Try again reads it again', async () => {
        h.fail = true;
        mount([tree(1, 'doctrine')]);
        expect(await within(card('Needs a person')).findByText('Needs a person is unavailable.')).toBeInTheDocument();
        expect(within(card('What people use')).getByText('What people use is unavailable.')).toBeInTheDocument();
        expect(screen.queryByText('Nothing needs a person right now.')).toBeNull();
        // The welcome words ride the read, so they say they could not be read (never the empty welcome).
        expect(screen.queryByText('Welcome to the wiki.')).toBeNull();
        expect(screen.getByText("Couldn't read the welcome words.")).toBeInTheDocument();
        const before = h.reads;
        h.fail = false;
        h.answer = FULL;
        await act(async () => { fireEvent.click(within(card('What people use')).getByRole('button', { name: 'Try again' })); });
        await waitFor(() => expect(h.reads).toBe(before + 1));
        expect(await within(card('What people use')).findByText('Medical loadouts')).toBeInTheDocument();
    });
});

describe('By what you came for counts the reader\'s tree', () => {
    const PAGES = [tree(1, 'doctrine', { flagged: true }), tree(2, 'doctrine'), tree(3, 'lore'), tree(4, 'plain'), tree(5, 'reference')];

    it('each template\'s pages and flags; a template with none is not a door; a door lists its pages', async () => {
        const hs = mount(PAGES);
        const doors = card('By what you came for');
        await within(card('What people use')).findByText(/Empty until/);
        expect(within(doors).getByText('2 pages · 1 flagged')).toBeInTheDocument();
        // Lore and Reference, one page each.
        expect(within(doors).getAllByText('1 page')).toHaveLength(2);
        expect(within(doors).getByText('No pages yet')).toBeInTheDocument();
        // Onboarding has no pages: it is drawn, but it is no control.
        expect(within(doors).queryByRole('button', { name: /Onboarding/ })).toBeNull();
        fireEvent.click(within(doors).getByRole('button', { name: /Doctrine/ }));
        const list = within(doors).getByRole('list', { name: 'Doctrine pages' });
        expect(within(list).getAllByRole('button').map((b) => b.textContent)).toEqual(['Page 1', 'Page 2']);
        fireEvent.click(within(list).getByText('Page 2'));
        expect(hs.onOpenPage).toHaveBeenCalledWith(ID(2));
    });

    it('a cut tree says its counts are a floor', async () => {
        mount(PAGES, { cut: true });
        const doors = card('By what you came for');
        await within(card('What people use')).findByText(/Empty until/);
        expect(within(doors).getByText('2+ pages · 1 flagged')).toBeInTheDocument();
        expect(within(doors).getAllByText('1+ pages')).toHaveLength(2);
        expect(within(doors).getByText('Counted from the pages the list holds; the wiki has more.')).toBeInTheDocument();
    });
});

describe('the welcome block', () => {
    it('The words stand alone in the block; Jump and Edit home are the module bar\'s, never a column beside them', async () => {
        h.answer = FULL;
        mount([], { canEdit: true });
        await screen.findByText('Welcome to the Rangers.');
        const block = document.querySelector('[data-wiki-home-welcome]') as HTMLElement;
        expect(within(block).queryByRole('button', { name: 'Jump' })).toBeNull();
        expect(within(block).queryByRole('button', { name: 'Edit home' })).toBeNull();
        // Start here, the org's own way in, follows the words in the same column.
        const start = within(block).getByRole('button', { name: 'Start here' });
        expect(start.closest('[data-wiki-home-welcome] > div')?.contains(within(block).getByText('Welcome to the Rangers.'))).toBe(true);
    });
});

describe('The welcome words come from the home read, and Edit home never draws a confident nothing', () => {
    function editing(opts: { pagesStatus?: 'ready' | 'unavailable'; pages?: WikiPage[] } = {}) {
        const hs = handlers();
        const onRetryPages = vi.fn();
        render(
            <WikiProvider>
                <Home config={{ featuredPageIds: [ID(91)] }} visiblePages={opts.pages ?? []} pagesStatus={opts.pagesStatus ?? 'ready'} onRetryPages={onRetryPages} canEdit {...hs} />
            </WikiProvider>,
        );
        return { ...hs, onRetryPages };
    }

    it('the welcome draws what the read sent; a reader with none is welcomed in words', async () => {
        h.answer = FULL;
        mount([]);
        expect(await screen.findByText('Welcome to the Rangers.')).toBeInTheDocument();
        cleanup();
        h.answer = EMPTY;
        mount([]);
        expect(await screen.findByText('Welcome to the wiki.')).toBeInTheDocument();
    });

    it('a read of the home while the welcome is being edited never replaces the words in the editor', async () => {
        h.answer = FULL;
        editing({ pages: [tree(91, 'plain')] });
        fireEvent.click(await screen.findByRole('button', { name: 'Edit home' }));
        expect(await screen.findByText('Welcome to the Rangers.')).toBeInTheDocument();
        const before = h.reads;
        h.answer = { ...FULL, welcome: ok({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Changed by another.' }] }] }) };
        await act(async () => { window.dispatchEvent(new CustomEvent(WIKI_UPDATE_EVENT, { detail: { part: 'home' } })); });
        await waitFor(() => expect(h.reads).toBe(before + 1));
        await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
        expect(screen.queryByText('Changed by another.')).toBeNull();
        expect(screen.getByText('Welcome to the Rangers.')).toBeInTheDocument();
    });

    it('the welcome unread: the editor says so with Try again and opens no empty editor to save over the words', async () => {
        h.answer = { ...FULL, welcome: { state: 'unavailable' } };
        editing({ pages: [tree(91, 'plain')] });
        fireEvent.click(await screen.findByRole('button', { name: 'Edit home' }));
        const box = document.querySelector('[data-wiki-home-edit-welcome]') as HTMLElement;
        expect(within(box).getByText("Couldn't read the welcome words.")).toBeInTheDocument();
        expect(document.querySelector('.ProseMirror')).toBeNull();
        const before = h.reads;
        h.answer = FULL;
        await act(async () => { fireEvent.click(within(box).getByRole('button', { name: 'Try again' })); });
        await waitFor(() => expect(h.reads).toBe(before + 1));
    });

    it('the tree unread: Featured and Start here say they could not read the pages, with Try again, and offer no save', async () => {
        h.answer = FULL;
        const hs = editing({ pagesStatus: 'unavailable' });
        fireEvent.click(await screen.findByRole('button', { name: 'Edit home' }));
        expect(screen.queryByText('No featured articles selected.')).toBeNull();
        expect(screen.queryByText('Write a page on the onboarding template to set one.')).toBeNull();
        expect(screen.getAllByText("Couldn't read the pages.")).toHaveLength(2);
        expect(screen.queryByRole('button', { name: 'Save Start here and Featured' })).toBeNull();
        fireEvent.click(within(document.querySelector('[data-wiki-home-edit-featured]') as HTMLElement).getByRole('button', { name: 'Try again' }));
        expect(hs.onRetryPages).toHaveBeenCalledTimes(1);
    });

    it('with the tree read and no featured page in it, the list says so in words and the save is offered', async () => {
        h.answer = FULL;
        editing({ pages: [tree(12, 'doctrine')] });
        fireEvent.click(await screen.findByRole('button', { name: 'Edit home' }));
        expect(screen.getByText('No featured articles selected.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Save Start here and Featured' })).toBeInTheDocument();
    });

    describe('Main could not check the featured and Start here pages (pagesUnchecked)', () => {
        const PAGES = [tree(91, 'plain'), tree(10, 'onboarding', { title: 'Your first week' })];
        function uncheckedThenRead() {
            const hs = handlers();
            const onRetryPages = vi.fn(), onRetryConfig = vi.fn();
            const view = (config: WikiHomeConfig) => (
                <WikiProvider>
                    <Home config={config} visiblePages={PAGES} pagesStatus="ready" onRetryPages={onRetryPages} onRetryConfig={onRetryConfig} canEdit {...hs} />
                </WikiProvider>
            );
            const r = render(view({ pagesUnchecked: true }));
            return { ...hs, onRetryPages, onRetryConfig, reread: (config: WikiHomeConfig) => r.rerender(view(config)) };
        }

        it('Edit home draws neither as none and offers no save; Try again reads the config again, not the tree', async () => {
            h.answer = FULL;
            const hs = uncheckedThenRead();
            fireEvent.click(await screen.findByRole('button', { name: 'Edit home' }));
            expect(screen.queryByText('No featured articles selected.')).toBeNull();
            expect(screen.queryByRole('combobox', { name: 'The Start here page' })).toBeNull();
            expect(screen.getAllByText("Couldn't read the pages.")).toHaveLength(2);
            expect(screen.queryByRole('button', { name: 'Save Start here and Featured' })).toBeNull();
            fireEvent.click(within(document.querySelector('[data-wiki-home-edit-featured]') as HTMLElement).getByRole('button', { name: 'Try again' }));
            expect(hs.onRetryConfig).toHaveBeenCalledTimes(1);
            expect(hs.onRetryPages).not.toHaveBeenCalled();
            expect(hs.onSaveConfig).not.toHaveBeenCalled();
        });

        it('read again with the pages checked, Edit home takes the list and Start here then, and saves them as they were', async () => {
            h.answer = FULL;
            const hs = uncheckedThenRead();
            fireEvent.click(await screen.findByRole('button', { name: 'Edit home' }));
            hs.reread({ featuredPageIds: [ID(91)], startHerePageId: ID(10) });
            expect(screen.queryByText('No featured articles selected.')).toBeNull();
            expect(screen.getByRole('button', { name: 'Remove Page 91 from featured' })).toBeInTheDocument();
            expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'The Start here page' }).value).toBe(ID(10));
            await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Start here and Featured' })); });
            expect(hs.onSaveConfig).toHaveBeenCalledTimes(1);
            expect((hs.onSaveConfig.mock.calls[0] as unknown[])[0]).toStrictEqual({ featuredPageIds: [ID(91)], startHerePageId: ID(10) });
        });
    });
});

describe('Edit home: the Start here chooser', () => {
    const START = ID(10);
    const PAGES = [tree(10, 'onboarding', { title: 'Your first week' }), tree(11, 'onboarding', { title: 'Your first op' }), tree(12, 'doctrine', { title: 'Search and rescue SOP' })];
    function edit(config: WikiHomeConfig) {
        const onSaveConfig = vi.fn(async (_c: WikiHomeConfig) => undefined);
        render(
            <WikiProvider>
                <Home config={config} visiblePages={PAGES} canEdit {...handlers()} onSaveConfig={onSaveConfig} />
            </WikiProvider>,
        );
        fireEvent.click(screen.getByRole('button', { name: 'Edit home' }));
        return onSaveConfig;
    }
    const chooser = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'The Start here page' });
    const options = () => [...chooser().options].map((o) => [o.value, o.textContent]);
    const choose = (value: string) => fireEvent.change(chooser(), { target: { value } });
    const save = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Start here and Featured' })); }); };

    it('lists the onboarding pages the editor may read, after No Start here page, and opens on the stored one', () => {
        edit({ startHerePageId: START, featuredPageIds: [] });
        expect(options()).toEqual([['', 'No Start here page'], [ID(10), 'Your first week'], [ID(11), 'Your first op']]);
        expect(chooser().value).toBe(START);
    });

    it('choosing a page sends its id; "No Start here page" sends null, the clear', async () => {
        const saved = edit({ startHerePageId: START, featuredPageIds: [ID(12)] });
        choose(ID(11));
        await save();
        expect(saved).toHaveBeenLastCalledWith({ startHerePageId: ID(11), featuredPageIds: [ID(12)] });
        choose('');
        await save();
        expect(saved).toHaveBeenCalledTimes(2);
        expect(saved.mock.calls[1][0]).toHaveProperty('startHerePageId', null);
    });

    it('left alone, the stored Start here goes back as it was; with none in the config (none set, or one this editor may not read), none is sent', async () => {
        const saved = edit({ startHerePageId: START, featuredPageIds: [ID(12)] });
        await save();
        expect(saved.mock.calls[0][0]).toStrictEqual({ startHerePageId: START, featuredPageIds: [ID(12)] });
        cleanup();
        const unset = edit({ featuredPageIds: [] });
        expect(chooser().value).toBe('');
        await save();
        expect(unset.mock.calls[0][0]).toStrictEqual({ featuredPageIds: [] });
        expect(unset.mock.calls[0][0]).not.toHaveProperty('startHerePageId');
    });

    it('a Start here the editor may not read is kept as "The page set now", and cleared only by choosing to', async () => {
        const HIDDEN = ID(99);
        const saved = edit({ startHerePageId: HIDDEN, featuredPageIds: [] });
        expect(options()).toEqual([['', 'No Start here page'], [HIDDEN, 'The page set now'], [ID(10), 'Your first week'], [ID(11), 'Your first op']]);
        expect(chooser().value).toBe(HIDDEN);
        await save();
        expect(saved.mock.calls[0][0]).toStrictEqual({ startHerePageId: HIDDEN, featuredPageIds: [] });
        choose('');
        await save();
        expect(saved.mock.calls[1][0]).toHaveProperty('startHerePageId', null);
    });

    it('with no onboarding page and none stored, it says how to make one', () => {
        render(
            <WikiProvider>
                <Home config={{}} visiblePages={[tree(12, 'doctrine')]} canEdit {...handlers()} />
            </WikiProvider>,
        );
        fireEvent.click(screen.getByRole('button', { name: 'Edit home' }));
        expect(screen.queryByRole('combobox', { name: 'The Start here page' })).toBeNull();
        expect(screen.getByText('Write a page on the onboarding template to set one.')).toBeInTheDocument();
    });
});

describe('The Wiki follows its tree while it is open', () => {
    it('WikiProvider holds a watch on the wiki subset while mounted and lets it go when it unmounts', () => {
        const w = countingWatch();
        const view = render(<SubsetWatchContext value={w.watch}><WikiProvider><span /></WikiProvider></SubsetWatchContext>);
        expect(w.held('wiki')).toBe(1);
        view.unmount();
        expect(w.held('wiki')).toBe(0);
    });
});
