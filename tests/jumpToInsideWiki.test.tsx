import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent, waitFor, within } from '@testing-library/react';

// The Wiki's Jump is the app's Jump to. Two things only the real WikiView beside the real JumpTo shows.
//   - the Wiki's phone tree is the kit Modal's sheet, mounted only while open; shut, nothing of it may read as an open
//     dialog, or every Jump in the Wiki, Ctrl+K and the sidebar's Jump to all do nothing there; open, it holds Jump to shut;
//   - a page chosen from Jump to only changes the address, so the address naming a page must win over New page (the
//     removed WikiQuickJump opened through WikiView's openPage, which cleared it).

const h = vi.hoisted(() => ({
    pages: [] as unknown[],
    perms: new Set<string>(['wiki:view', 'wiki:add_page']),
    noop: () => undefined,
    rpc: async () => ({}),
    home: { wikiHome: { startHere: { state: 'ok', data: null }, featured: { state: 'ok', data: [] }, used: { state: 'ok', data: [] }, needs: { state: 'ok', data: { flagged: [], flaggedMore: false, wanted: [], wantedMore: false, unchecked: [], uncheckedMore: false } }, writers: { state: 'ok', data: { writers: [], more: false } } } },
    fmt: Object.assign((s: string) => s, { date: (s: string) => s, prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));

vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.noop }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Reader', roleId: 2, clearanceLevel: { level: 0 }, limitingMarkers: [] }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
const ORG_META = { features: { wiki: { enabled: true } }, clientRoleId: 1 };
const refreshWiki = async () => undefined;
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: ORG_META, isFetching: {}, wikiPages: h.pages, wikiPagesMeta: { returned: h.pages.length, cap: 2000, saturated: false, complete: true }, refreshWiki, rpcAction: h.rpc, reorderWikiPages: h.rpc }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ wikiHomeConfig: {}, updateWikiHomeConfig: h.rpc }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => h.noop }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], limitingMarkers: [] }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ userId }: { userId: number }) => <span>member {userId}</span> }));
vi.mock('../services/apiService', () => ({
    default: {
        rpc: async () => ({ data: { records: [], failed: [] } }),
        getWikiHome: async () => h.home,
        getWikiWanted: async () => ({ wikiWanted: { entries: [], next: null } }),
        getWikiPage: async () => null,
        getWikiBacklinks: async () => null,
        searchWiki: async () => ({ wikiSearch: { pages: [], truncated: false, cap: 8, queryUsed: '' } }),
        getServiceRequest: async () => null,
        getOperation: async () => null,
    },
}));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import { SearchProvider } from '../contexts/SearchContext';
import WikiView from '../components/views/wiki/WikiView';
import JumpTo from '../components/layout/JumpTo';
import { preloadJumpToCode } from '../components/layout/jumpToCode';
import { JumpToSourcesValueProvider } from '../components/layout/jumpToSourcesContext';
import { useOpenNotificationLink } from '../hooks/useOpenNotificationLink';
import { JUMP_TO_EVENT } from '../hooks/useJumpTo';
// The palette is code of its own: here, as a first ⌘K leaves it.
await preloadJumpToCode();

const A = '5d000000-0000-4000-8000-0000000000a1';
const B = '5d000000-0000-4000-8000-0000000000b2';
const row = (id: string, title: string, sortOrder: number) => ({ id, parentPageId: null, title, classificationLevel: 0, sortOrder, limitingMarkers: [], updatedAt: '2026-10-20T00:00:00Z', template: 'plain' });

function Sources({ children }: { children: React.ReactNode }) {
    const open = useOpenNotificationLink();
    return <JumpToSourcesValueProvider value={{ candidates: [], wikiPages: h.pages as never, openLink: open, scope: null }}>{children}</JumpToSourcesValueProvider>;
}

function GoToWiki() {
    const nav = useNavigation();
    return (
        <>
            <button type="button" onClick={() => nav.openWiki('home')}>to the wiki</button>
            <button type="button" onClick={() => nav.replaceWiki('wanted')}>correct to wanted</button>
            <button type="button" onClick={() => nav.replaceWiki('home', { page: B })}>correct to bravo</button>
            <output data-probe-page="">{nav.wikiPageId ?? ''}</output>
            <output data-probe-tab="">{nav.wikiTab}</output>
        </>
    );
}
const mount = () => render(
    <NavigationProvider><SearchProvider><Sources><GoToWiki /><WikiView /><JumpTo /></Sources></SearchProvider></NavigationProvider>,
);
const enterWiki = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'to the wiki' })); }); };
const newPageOpen = () => document.querySelector('[data-wiki-new-page]') !== null;
const jumpToBox = () => screen.queryAllByRole('combobox').find((c) => c.getAttribute('placeholder') === 'Search, or jump to…') ?? null;
/** The two Jump buttons the Wiki draws on Home: the module bar's and the rail's (Home's welcome block draws none). */
const jumpButtons = () => screen.getAllByRole('button', { name: /^Jump/ });

const pickFromJumpTo = async (term: string, title: string) => {
    const box = jumpToBox();
    expect(box).not.toBeNull();
    await act(async () => { fireEvent.change(box!, { target: { value: term } }); });
    const dialog = box!.closest('dialog') as HTMLElement;
    expect(within(dialog).getAllByRole('option')[0].textContent).toContain(title);
    await act(async () => { fireEvent.keyDown(box!, { key: 'Enter' }); });
};

beforeEach(() => {
    window.history.replaceState({}, '', '/?view=wiki');
    h.pages = [row(A, 'Alpha page', 0), row(B, 'Bravo page', 1)];
});

describe('Jump to inside the Wiki (the Wiki\'s Jump is the app\'s Jump to)', () => {
    it('the Wiki mounts no tree sheet while it is shut', async () => {
        mount();
        await enterWiki();
        expect(screen.queryByRole('dialog', { name: 'Pages' })).toBeNull();
        expect(document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')).toBeNull();
    });

    it('each of the Wiki\'s Jump buttons opens Jump to: the module bar\'s and the rail\'s', async () => {
        mount();
        await enterWiki();
        await waitFor(() => expect(jumpButtons().length).toBe(2));
        for (let i = 0; i < 2; i += 1) {
            await act(async () => { fireEvent.click(jumpButtons()[i]); });
            const box = jumpToBox();
            expect(box, `Jump button ${i}`).not.toBeNull();
            const dialog = box!.closest('dialog') as HTMLElement;
            await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
            expect(jumpToBox()).toBeNull();
        }
    });

    it('Ctrl+K inside the Wiki opens Jump to', async () => {
        mount();
        await enterWiki();
        await act(async () => { fireEvent.keyDown(window, { key: 'k', ctrlKey: true }); });
        expect(jumpToBox()).not.toBeNull();
    });

    it("the sidebar's Jump to (the app:jump-to event) opens it inside the Wiki", async () => {
        mount();
        await enterWiki();
        await act(async () => { window.dispatchEvent(new CustomEvent(JUMP_TO_EVENT)); });
        expect(jumpToBox()).not.toBeNull();
    });

    it('an OPEN tree sheet still holds it shut (never a dialog from a dialog)', async () => {
        mount();
        await enterWiki();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pages' })); });
        expect(screen.getByRole('dialog', { name: 'Pages' })).toHaveAttribute('open');
        await act(async () => { fireEvent.keyDown(window, { key: 'k', ctrlKey: true }); });
        expect(jumpToBox()).toBeNull();
    });

    it('a page chosen from Jump to while New page is open opens, and New page closes', async () => {
        mount();
        await enterWiki();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New page' })); });
        expect(newPageOpen()).toBe(true);
        await act(async () => { fireEvent.click(jumpButtons()[0]); });
        await pickFromJumpTo('alpha', 'Alpha page');
        expect(document.querySelector('[data-probe-page]')?.textContent).toBe(A);
        await waitFor(() => expect(newPageOpen()).toBe(false));
    });

    it('from a page: Add a page under it, then Jump to another page, opens that page', async () => {
        mount();
        await enterWiki();
        await act(async () => { fireEvent.click(screen.getAllByText('Alpha page')[0]); });
        expect(document.querySelector('[data-probe-page]')?.textContent).toBe(A);
        await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Add child page under Alpha page' })[0]); });
        expect(newPageOpen()).toBe(true);
        await act(async () => { fireEvent.keyDown(window, { key: 'k', ctrlKey: true }); });
        await pickFromJumpTo('bravo', 'Bravo page');
        expect(document.querySelector('[data-probe-page]')?.textContent).toBe(B);
        await waitFor(() => expect(newPageOpen()).toBe(false));
    });

    // A section chosen from Jump to goes through openWiki, not WikiView's openSection: the address (and every open) must
    // close New page by itself.
    const jumpToOption = (term: string, ...words: string[]) => {
        const dialog = jumpToBox()!.closest('dialog') as HTMLElement;
        const opt = within(dialog).getAllByRole('option').find((o) => words.every((w) => (o.textContent ?? '').includes(w)));
        expect(opt, `a row for ${term} naming ${words.join(' and ')}`).toBeTruthy();
        return opt!;
    };
    const chooseFromJumpTo = async (term: string, ...words: string[]) => {
        await act(async () => { fireEvent.keyDown(window, { key: 'k', ctrlKey: true }); });
        await act(async () => { fireEvent.change(jumpToBox()!, { target: { value: term } }); });
        const opt = jumpToOption(term, ...words);
        await act(async () => { fireEvent.click(opt); });
        expect(jumpToBox(), 'Jump to closed').toBeNull();
    };
    const probeTab = () => document.querySelector('[data-probe-tab]')?.textContent;

    it('a Wiki section chosen from Jump to while New page is open opens it, and New page closes', async () => {
        mount();
        await enterWiki();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New page' })); });
        expect(newPageOpen()).toBe(true);
        await chooseFromJumpTo('wanted', 'Wanted', 'Wiki');
        expect(probeTab()).toBe('wanted');
        expect(newPageOpen()).toBe(false);
    });

    it('Home chosen from Jump to while New page is open on Home (the same address) closes New page', async () => {
        mount();
        await enterWiki();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New page' })); });
        expect(newPageOpen()).toBe(true);
        await chooseFromJumpTo('home', 'Home', 'Wiki');
        expect(probeTab()).toBe('home');
        expect(newPageOpen()).toBe(false);
    });

    it('the page New page was started under, chosen from Jump to (the same address), opens and New page closes', async () => {
        mount();
        await enterWiki();
        await act(async () => { fireEvent.click(screen.getAllByText('Alpha page')[0]); });
        await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Add child page under Alpha page' })[0]); });
        expect(newPageOpen()).toBe(true);
        await act(async () => { fireEvent.keyDown(window, { key: 'k', ctrlKey: true }); });
        await pickFromJumpTo('alpha', 'Alpha page');
        expect(document.querySelector('[data-probe-page]')?.textContent).toBe(A);
        expect(newPageOpen()).toBe(false);
    });

    it('a correction of the address to a page closes New page too', async () => {
        mount();
        await enterWiki();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New page' })); });
        expect(newPageOpen()).toBe(true);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'correct to bravo' })); });
        expect(document.querySelector('[data-probe-page]')?.textContent).toBe(B);
        expect(newPageOpen()).toBe(false);
    });

    it('a correction of the address to another section closes New page too', async () => {
        mount();
        await enterWiki();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New page' })); });
        expect(newPageOpen()).toBe(true);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'correct to wanted' })); });
        expect(probeTab()).toBe('wanted');
        expect(newPageOpen()).toBe(false);
    });

    it('control: the tree opens a page and leaves New page (WikiView openPage)', async () => {
        mount();
        await enterWiki();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New page' })); });
        expect(newPageOpen()).toBe(true);
        await act(async () => { fireEvent.click(screen.getAllByText('Alpha page')[0]); });
        await waitFor(() => expect(newPageOpen()).toBe(false));
    });
});
