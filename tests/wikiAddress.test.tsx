import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor, fireEvent } from '@testing-library/react';

// =============================================================================
// The Wiki's addresses: `?view=wiki` is Home, `&tab=wanted` Wanted, a page `?view=wiki&page=<uuid>` and its heading
// `&section=<heading id>`. Driven through the REAL NavigationProvider, AddressableRecords and WikiView (a router harness:
// the address picks the page, never a fixed-id mount). A page the address names is read by its own gated read, so a page
// that is missing, another org's or one the reader may not read is ONE 404, in the same words whether or not the tree
// holds it; `&section=` scrolls to the `h<n>` heading (or the stored id); Back walks the moves; a Client is refused the
// address and nothing is read.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(['wiki:view']),
    client: false,
    pages: [] as unknown[],
    reads: [] as string[],
    bodies: new Map<string, unknown>(),
    addToast: (() => undefined) as (...a: unknown[]) => void,
    refreshWiki: async () => undefined,
    noop: () => undefined,
    rpc: (async () => ({})) as (...a: unknown[]) => Promise<unknown>,
    meta: { returned: 0, cap: 2000, saturated: false, complete: true },
    home: { wikiHome: { startHere: { state: 'ok', data: null }, featured: { state: 'ok', data: [] }, used: { state: 'ok', data: [] }, needs: { state: 'ok', data: { flagged: [], flaggedMore: false, wanted: [], wantedMore: false, unchecked: [], uncheckedMore: false } }, writers: { state: 'ok', data: { writers: [], more: false } } } },
    homeConfig: {},
    fmt: Object.assign((s: string) => s, { date: (s: string) => `D(${String(s).slice(0, 10)})`, prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
const toasts = vi.fn();
h.addToast = toasts;

vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Reader', roleId: h.client ? 1 : 2, clearanceLevel: { level: 0 }, limitingMarkers: [] }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
const ORG_META = { features: { wiki: { enabled: true } }, clientRoleId: 1 };
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: ORG_META, isFetching: {}, wikiPages: h.pages, wikiPagesMeta: h.meta, refreshWiki: h.refreshWiki, rpcAction: h.rpc, reorderWikiPages: h.rpc }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ wikiHomeConfig: h.homeConfig, updateWikiHomeConfig: h.rpc }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => h.noop }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], limitingMarkers: [] }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ userId }: { userId: number }) => <span>member {userId}</span> }));
vi.mock('../services/apiService', () => ({
    default: {
        getWikiPage: async (id: string) => { h.reads.push(id); return h.bodies.has(id) ? { wikiPage: h.bodies.get(id) } : null; },
        getWikiHome: async () => h.home,
        getWikiWanted: async () => ({ wikiWanted: { entries: [], next: null } }),
        getWikiBacklinks: async () => null,
        searchWiki: async () => ({ wikiSearch: { pages: [], truncated: false, cap: 8, queryUsed: '' } }),
        getServiceRequest: async () => null,
        getOperation: async () => null,
    },
}));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import WikiView from '../components/views/wiki/WikiView';
import { formatAddress, parseAddress } from '../lib/addressable';
import { expectPageScrolls } from './helpers/pageScroll';

const A = '5a000000-0000-4000-8000-0000000000a1';
const B = '5a000000-0000-4000-8000-0000000000b2';
const GONE = '5a000000-0000-4000-8000-0000000000c3';
const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const heading = (text: string, id?: string) => ({ type: 'heading', attrs: { level: 2, ...(id ? { id } : {}) }, content: [{ type: 'text', text }] });
const row = (id: string, title: string) => ({ id, parentPageId: null, title, classificationLevel: 0, sortOrder: 0, limitingMarkers: [], updatedAt: '2026-10-20T00:00:00Z', template: 'plain' });
const detailOf = (id: string, title: string, content: unknown) => ({
    ...row(id, title), content, createdAt: '2026-01-01T00:00:00Z', startedById: 3, lastEditorId: 3, contributorIds: [3], contributorCount: 1,
    helpedCount: 0, staleCount: 0, myMarks: { helped: false, stale: false }, facts: [], wordCount: 40, linkedFrom: { items: [], withheld: 0, next: null },
});

function Probe() {
    const nav = useNavigation();
    return <span data-testid="where">{`${nav.activeView}|${nav.wikiTab}|${nav.wikiPageId ?? ''}|${nav.wikiHeading ?? ''}`}</span>;
}
function Shell() {
    const { activeView } = useNavigation();
    return activeView === 'wiki' ? <WikiView /> : null;
}
const mount = () => render(<NavigationProvider><AddressableRecords /><Probe /><Shell /></NavigationProvider>);
const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);
const where = () => screen.getByTestId('where').textContent;
const back = async () => { await act(async () => { window.history.back(); }); };

let scrolled: Element[] = [];
const realScroll = Element.prototype.scrollIntoView;

beforeEach(() => {
    toasts.mockReset();
    h.perms = new Set(['wiki:view']);
    h.client = false;
    h.reads = [];
    h.pages = [row(A, 'Alpha page'), row(B, 'Bravo page')];
    h.meta = { returned: 2, cap: 2000, saturated: false, complete: true };
    h.bodies = new Map<string, unknown>([
        [A, detailOf(A, 'Alpha page', { type: 'doc', content: [para('Opening words.'), heading('First part'), para('More words.'), heading('Second part'), para('The end.'), heading('Kit list', 'kit-list')] })],
        [B, detailOf(B, 'Bravo page', { type: 'doc', content: [para('Bravo words.')] })],
    ]);
    scrolled = [];
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); } as typeof Element.prototype.scrollIntoView;
    setUrl('/');
});
afterEach(() => { Element.prototype.scrollIntoView = realScroll; });

describe('lib/addressable: the Wiki\'s section', () => {
    it('Wanted is `tab=wanted`, Home the bare view; a section never rides with a page', () => {
        expect(formatAddress('/', { view: 'wiki', wikiTab: 'wanted' })).toBe('/?view=wiki&tab=wanted');
        expect(formatAddress('/', { view: 'wiki', wikiTab: 'home' })).toBe('/?view=wiki');
        expect(parseAddress('?view=wiki&tab=wanted').wikiTab).toBe('wanted');
        expect(parseAddress('?view=wiki&tab=nonsense').wikiTab).toBeUndefined();
        expect(parseAddress(`?view=wiki&page=${A}&tab=wanted`).wikiTab).toBeUndefined();
    });
});

describe('a page address opens the page through its own read', () => {
    it('`?view=wiki&page=<id>` opens that page (its read, by id), and the address stays the page', async () => {
        setUrl(`/?view=wiki&page=${A}`);
        mount();
        expect(await screen.findByRole('heading', { level: 1, name: 'Alpha page' })).toBeInTheDocument();
        expect(await screen.findByText('Opening words.')).toBeInTheDocument();
        expect(h.reads).toContain(A);
        expect(where()).toBe(`wiki|home|${A}|`);
        expect(here()).toBe(`/?view=wiki&page=${A}`);
        // One scroll, to the window's edge: the page's bar and body are inside it, with no scroll box of their own.
        const view = screen.getByTestId('wiki-view');
        expect(expectPageScrolls(view, screen.getByText('Opening words.'))).toHaveAttribute('data-wiki-scroll');
    });

    it('the ONE 404: a page the tree does not hold and the read refuses says the same words as one the tree holds and the read refuses', async () => {
        setUrl(`/?view=wiki&page=${GONE}`);
        const first = mount();
        expect(await screen.findByText('That page is not available.')).toBeInTheDocument();
        expect(h.reads).toContain(GONE);
        // Nothing of another page is drawn in its place, and the address is not silently moved to Home.
        expect(screen.queryByRole('heading', { level: 1, name: /page/ })).toBeNull();
        expect(here()).toBe(`/?view=wiki&page=${GONE}`);
        first.unmount();

        // B is in the reader's tree, but its own read now refuses it (reclassified a moment ago): the same words.
        h.bodies.delete(B);
        setUrl(`/?view=wiki&page=${B}`);
        mount();
        expect(await screen.findByText('That page is not available.')).toBeInTheDocument();
        expect(screen.queryByText('Bravo words.')).toBeNull();
    });

    it('a page outside a cut tree is still opened when its read answers it', async () => {
        const C = '5a000000-0000-4000-8000-0000000000d4';
        h.bodies.set(C, detailOf(C, 'Charlie page', { type: 'doc', content: [para('Charlie words.')] }));
        h.meta = { returned: 2, cap: 2, saturated: true, complete: false };
        setUrl(`/?view=wiki&page=${C}`);
        mount();
        expect(await screen.findByText('Charlie words.')).toBeInTheDocument();
    });
});

describe('a deep link opens in one wave', () => {
    it('the page\'s read goes out beside the tree\'s, and the page its tree row describes takes it (one read)', async () => {
        const order: string[] = [];
        let landTree: () => void = () => undefined;
        const realRefresh = h.refreshWiki;
        h.pages = [];
        h.refreshWiki = () => new Promise<undefined>((done) => { order.push('tree'); landTree = () => done(undefined); });
        try {
            setUrl(`/?view=wiki&page=${A}`);
            mount();
            await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
            order.push(...h.reads.map((id) => `page:${id}`));
            expect(order).toEqual(['tree', `page:${A}`]);
            h.pages = [row(A, 'Alpha page'), row(B, 'Bravo page')];
            await act(async () => { landTree(); });
            expect(await screen.findByText('Opening words.')).toBeInTheDocument();
            // The row's updatedAt is the answer's: the early read was the page's own; nothing read again.
            expect(h.reads).toEqual([A]);
        } finally {
            h.refreshWiki = realRefresh;
        }
    });
});

describe('`&section=` scrolls to a heading', () => {
    it('an `h<n>` heading: the n-th top-level heading, drawn with that id, is scrolled into view', async () => {
        setUrl(`/?view=wiki&page=${A}&section=h2`);
        mount();
        await screen.findByText('Second part');
        await waitFor(() => expect(scrolled.map((e) => e.textContent)).toContain('Second part'));
        const target = scrolled.find((e) => e.textContent === 'Second part') as HTMLElement;
        expect(target.tagName).toBe('H2');
        expect(target.id).toBe('h2');
        // Every top-level heading carries the id the server's sections name it by.
        expect(document.getElementById('h1')?.textContent).toBe('First part');
        expect(document.getElementById('kit-list')?.textContent).toBe('Kit list');
        expect(scrolled.some((e) => e.textContent === 'First part')).toBe(false);
        expect(here()).toBe(`/?view=wiki&page=${A}&section=h2`);
    });

    it('a stored heading id scrolls to its own heading; a page with no section scrolls to none', async () => {
        setUrl(`/?view=wiki&page=${A}&section=kit-list`);
        const first = mount();
        await waitFor(() => expect(scrolled.map((e) => e.textContent)).toContain('Kit list'));
        first.unmount();
        scrolled = [];
        setUrl(`/?view=wiki&page=${A}`);
        mount();
        await screen.findByText('Second part');
        expect(scrolled.filter((e) => /^H\d$/.test(e.tagName))).toHaveLength(0);
    });
});

describe('the moves are history', () => {
    it('Wanted is an address; a page opened from the tree is one; Back walks them', async () => {
        setUrl('/?view=wiki');
        mount();
        await screen.findAllByText('Alpha page');
        await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /Wanted/ })[0]); });
        await waitFor(() => expect(here()).toBe('/?view=wiki&tab=wanted'));
        expect(await screen.findByText('Nothing is wanted.')).toBeInTheDocument();
        // The Wiki reads at the reading width, Wanted too.
        expect(screen.getByText('Nothing is wanted.').closest('[data-page-body]')).toHaveAttribute('data-page-body', 'read');

        await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Bravo page' })[0]); });
        await waitFor(() => expect(here()).toBe(`/?view=wiki&page=${B}`));
        expect(await screen.findByText('Bravo words.')).toBeInTheDocument();

        await back();
        await waitFor(() => expect(where()).toBe('wiki|wanted||'));
        await back();
        await waitFor(() => expect(where()).toBe('wiki|home||'));
    });
});

describe('the gate', () => {
    it('a Client is refused a page address by role id: nothing is read and nothing opens', async () => {
        h.client = true;
        setUrl(`/?view=wiki&page=${A}`);
        mount();
        await waitFor(() => expect(toasts).toHaveBeenCalled());
        expect(h.reads).toEqual([]);
        expect(where()?.startsWith('wiki|')).toBe(false);
    });
});

describe('an onboarding page\'s path, from the screen to the action', () => {
    const PATH = '5a000000-0000-4000-8000-0000000000d4';
    const pathOf = (bDone: boolean) => ({
        steps: [
            { id: A, title: 'Alpha page', template: 'plain', minutes: 2, done: true },
            { id: B, title: 'Bravo page', template: 'plain', minutes: 3, done: bDone },
        ],
        complete: false,
    });

    it('Done sends wiki:set_path_step with the path, the step and done, and the page redraws from the answer', async () => {
        const realRpc = h.rpc;
        const sent: unknown[][] = [];
        let answer: unknown = pathOf(true);
        h.rpc = async (...a: unknown[]) => { sent.push(a); return answer; };
        try {
            h.pages = [...h.pages, { ...row(PATH, 'Your first week'), template: 'onboarding' }];
            h.bodies.set(PATH, { ...detailOf(PATH, 'Your first week', { type: 'doc', content: [para('Read these in order.')] }), template: 'onboarding', path: pathOf(false) });
            setUrl(`/?view=wiki&page=${PATH}`);
            mount();
            const panel = await screen.findByRole('region', { name: 'Your path' });
            const dial = () => panel.querySelector('[role="img"]');
            expect(dial()).toHaveAttribute('aria-label', '1 of 2 steps done');
            fireEvent.click(screen.getByRole('button', { name: 'Done: Bravo page' }));
            await waitFor(() => expect(dial()).toHaveAttribute('aria-label', '2 of 2 steps done'));
            expect(sent).toEqual([['wiki:set_path_step', { pathPageId: PATH, stepPageId: B, done: true }]]);
            expect(screen.getByRole('button', { name: 'Done: Bravo page' })).toHaveAttribute('aria-pressed', 'true');
            // An answer the wiki does not give is refused on the way in (landPath): never a guessed tick.
            answer = { steps: 'nonsense' };
            fireEvent.click(screen.getByRole('button', { name: 'Done: Bravo page' }));
            await waitFor(() => expect(sent).toHaveLength(2));
            expect(sent[1]).toEqual(['wiki:set_path_step', { pathPageId: PATH, stepPageId: B, done: false }]);
            expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save that: the answer was not one the wiki gives");
            expect(dial()).toHaveAttribute('aria-label', '2 of 2 steps done');
        } finally {
            h.rpc = realRpc;
        }
    });
});
