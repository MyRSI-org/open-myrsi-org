import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import { watchDialogCode } from './helpers/watchDialogCode';
import React from 'react';
import { STATUS_WORDS } from '../lib/statusVocabulary';
import { UrgencyLevel } from '../types';
import { urgencyTone, timeAgo, timeAgoShort } from '../components/views/operations/requests/requestStyles';

// =============================================================================
// The service-request queue
// =============================================================================
// The queue is the kit RowTable on the kit ModuleHeader, filter bar and page footer. The rules
// pinned here, each executed against a rendered tree with the contexts mocked.
//   - the header is the kit ModuleHeader: the title is the page's h1, the three state facts its
//     meta (triage in amber while it waits), New request its action, Log ad-hoc its other act;
//   - the six counted states and ALL are the kit's page tabs under the header, above the bar; the
//     queue spans the page.
//   - the bar is the kit FilterBar: search first, Urgency / Service / Clients (flagged) as round
//     FacetMenu pills counted with every other filter applied, the count only while search or a
//     facet narrows, Clear all (the search and the facets; the state tab stays where it is);
//   - the six states carry counts DERIVED from the rows they would show; only when the server
//     says the list is capped (`requestsMeta.saturated`) do the server's head counts stand in,
//     and then a Provenance line says the list is bounded (never otherwise);
//   - the page footer is the kit Pager, 25 a page (the reader's 25 / 50 / 100), Newer /
//     Older, a dead end hidden, back to page 1 on any filter change; it states a total only
//     where the read can vouch for it.
//   - ALL is the last state and the un-filter: every loaded row, and the one list whose Older
//     reads PAST the window — `requests_page` from the window's oldest row, then from each
//     page's last row, until the page asked for is full (four reads a press at most); the
//     pages are view-local, deduped under the window, dropped when the window's boundary
//     moves; the list is always in the server's order (created_at desc, id desc), "is there
//     more" is never a live length against a snapshot count, the total is never below the
//     rows, and the last page makes the read complete (no line, no Older).
//   - page 1 is live; a later page holds still under realtime and offers one line back to page 1;
//   - a request the reader came from opens on the page that holds it, wherever it falls;
//   - QUEUED is Submitted + a stored reason: a queued row is in Open and Queued and NEVER in
//     Needs triage; its expanded region carries the reason line;
//   - the expanded region shows what the client wrote, verbatim;
//   - the caution flag is gated on the viewer's PERMS, not on the slice happening to be empty,
//     and the one-liner names a level, never a body;
//   - Accept / Triage / Dispatch follow their gates (hide, don't disable);
//   - a viewer without board perms holds one list, "My requests", and no dispatcher chrome.
// The expanded region is the canvas's two columns: what they said + the four actions, last
// movement as "text · when" lines + the caution box.

const NOW = Date.parse('2026-09-20T12:00:00.000Z');
const MIN = 60_000;
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

const ghost = { id: 9, name: 'Ghost Light', rsiHandle: 'ghost', reputation: 58, avatarUrl: '' };
const newbie = { id: 10, name: 'New Face', rsiHandle: 'newbie', reputation: 50, avatarUrl: '' };
const pilot = { id: 21, name: 'Pilot One', rsiHandle: 'pilot1', reputation: 70, avatarUrl: '' };

type Row = Record<string, unknown>;
const row = (over: Row): Row => ({
    id: 'SR-XXXXXX',
    clientId: ghost.id,
    client: ghost,
    serviceType: 'Rescue',
    location: 'Daymar',
    description: 'Stranded near the outpost.',
    status: 'Submitted',
    urgency: 'Medium',
    threatLevel: 'None',
    createdAt: at(-10 * MIN),
    updatedAt: at(-10 * MIN),
    rated: false,
    assignedMembers: [],
    assignedMemberIds: [],
    queuedReason: null,
    acceptedAt: null,
    closedAt: null,
    statusHistory: [],
    // The server's word for the client: ghost is HOSTILE on file.
    ...(over.clientId === undefined ? { assessment: 'hostile' } : {}),
    ...over,
});

/** The fixture the tabs are counted over. */
const fixture = (): Row[] => [
    // A: FILED, Critical (60 min target), filed 70 min ago → over pickup; the caution handle.
    row({ id: 'SR-AAAAAA', status: 'Submitted', urgency: 'Critical', createdAt: at(-70 * MIN), description: 'Ship down.  Two aboard — please hurry.', statusHistory: [
        { status: 'Submitted', updatedAt: at(-70 * MIN), updatedBy: ghost, clientVisible: true },
    ] }),
    // B: QUEUED — Submitted + a stored reason. A different client with no history yet.
    row({ id: 'SR-BBBBBB', clientId: newbie.id, client: newbie, status: 'Submitted', queuedReason: 'no_units', description: 'Fuel please', urgency: 'Medium', createdAt: at(-10 * MIN) }),
    // C: ACCEPTED — the pickup clock stopped at acceptedAt; one crew member, the lead.
    row({ id: 'SR-CCCCCC', clientId: newbie.id, client: newbie, status: 'Accepted', createdAt: at(-30 * MIN), acceptedAt: at(-20 * MIN), leadResponderId: pilot.id, leadResponder: pilot, assignedMembers: [pilot], assignedMemberIds: [pilot.id] }),
    // D: EN ROUTE
    row({ id: 'SR-DDDDDD', clientId: newbie.id, client: newbie, status: 'In-Progress', createdAt: at(-40 * MIN), acceptedAt: at(-35 * MIN) }),
    // E: COMPLETED today — ghost's history, so A's client is not NEW.
    row({ id: 'SR-EEEEEE', status: 'Success', createdAt: at(-3 * 60 * MIN), acceptedAt: at(-170 * MIN), closedAt: at(-60 * MIN) }),
    // F: STOOD DOWN yesterday — terminal, not closed today.
    row({ id: 'SR-FFFFFF', status: 'Cancelled', createdAt: at(-30 * 60 * MIN), closedAt: at(-26 * 60 * MIN) }),
];

const h = vi.hoisted(() => ({
    // The address's state tab, the switch the list writes it with and the one correction on arrival (a replace);
    // undefined: a harness with no address.
    requestsTab: undefined as string | null | undefined,
    switchRequestsTab: undefined as ((tab: string | null) => void) | undefined,
    replaceRequestsTab: undefined as ((tab: string | null) => void) | undefined,
    permissions: [] as string[],
    currentUser: { id: 5, name: 'Dispatcher', role: 'Dispatcher' } as Record<string, unknown>,
    rows: [] as Record<string, unknown>[],
    requestCounts: null as Record<string, number> | null,
    requestsMeta: null as Record<string, unknown> | null,
    serviceTypes: [{ id: 1, name: 'Rescue', icon: 'fa-x', color: '', isActive: true }, { id: 2, name: 'Refuel', icon: 'fa-y', color: '', isActive: true }],
    selectedRequest: null as Record<string, unknown> | null,
    isFetching: {} as Record<string, boolean>,
    acceptRequest: vi.fn(),
    viewRequestDetails: vi.fn(),
    addToast: vi.fn(),
    getRequestsPage: vi.fn(),
}));

// One stable formatter object, built once outside any render (the purity rule reads a mock's
// factory as a hook body). ISO passthrough: the queue only ever puts a timestamp in a title.
const iso = (v?: string | null) => String(v ?? '');
const FMT = Object.assign(iso, { date: iso, time: iso, prefs: {} });

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.currentUser, hasPermission: (p: string) => h.permissions.includes(p) }),
    useFormatDate: () => FMT,
}));
// The page's Syncing flag is its own read (contexts/useIsFetching), apart from useData().
vi.mock('../contexts/useIsFetching', () => ({ useIsFetching: (subset: string) => h.isFetching[subset] === true }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: h.rows }),
}));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({ requestCounts: h.requestCounts, requestsMeta: h.requestsMeta, acceptRequest: h.acceptRequest }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: h.serviceTypes }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ viewRequestDetails: h.viewRequestDetails, selectedRequest: h.selectedRequest, requestsTab: h.requestsTab, switchRequestsTab: h.switchRequestsTab, replaceRequestsTab: h.replaceRequestsTab }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../services/apiService', () => ({ default: { getRequestsPage: h.getRequestsPage } }));

const ServiceRequestsView = (await import('../components/views/operations/ServiceRequestsView')).default;

const BOARD = ['request:triage', 'request:accept', 'request:dispatch', 'warrant:view', 'intel:view'];
const REGISTERED = new Set(Object.values(STATUS_WORDS).flat());

const openCreateModal = vi.fn();
const openAdHocModal = vi.fn();
const openTriageModal = vi.fn();
const openDispatchModal = vi.fn();

const renderQueue = () => render(
    <ServiceRequestsView
        openCreateModal={openCreateModal}
        openAdHocModal={openAdHocModal}
        openTriageModal={openTriageModal}
        openDispatchModal={openDispatchModal}
    />,
);

const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A state tab by its name; a warn count (work waiting) adds "waiting" in words, which the name may carry. */
const tab = (name: string) => screen.getByRole('tab', { name: new RegExp(`^${escapeRe(name)}( waiting)?$`) });
const stateTabs = () => screen.getByRole('tablist', { name: 'Filter requests by state' });
const rowOf = (ref: string) => {
    const el = screen.getByText(ref).closest('[role="row"]');
    if (!el) throw new Error(`no row for ${ref}`);
    return el as HTMLElement;
};
const expand = (ref: string) => fireEvent.click(within(rowOf(ref)).getByRole('button', { name: 'Expand row' }));
const region = () => document.querySelector('[role="row"][id]') as HTMLElement;
const chipWords = () => Array.from(document.querySelectorAll('[data-status]')).map((el) => el.getAttribute('data-status') ?? '');

/** The window's boundary: F is the oldest row the fixture holds, so the first page starts from it. */
const OLDEST_AT = at(-30 * 60 * MIN);
const OLDEST_ID = 'SR-FFFFFF';
const WINDOW_CURSOR = { before: OLDEST_AT, beforeId: OLDEST_ID };

/** The server says the window is capped at the six rows the fixture holds, and that `all` rows exist under the viewer's scope. */
const saturate = (all: number) => {
    h.requestsMeta = { cap: 6, returned: 6, saturated: true, oldestIncludedAt: OLDEST_AT, oldestIncludedId: OLDEST_ID };
    h.requestCounts = { open: 4, needs_triage: 1, accepted: 1, en_route: 1, queued: 1, closed_today: 1, all };
};

/** A completed row from `hoursAgo` hours back — older than every window row (F is 30h). */
const olderRow = (id: string, hoursAgo: number): Row =>
    row({ id, status: 'Success', createdAt: at(-hoursAgo * 60 * MIN), acceptedAt: at(-hoursAgo * 60 * MIN + 10 * MIN), closedAt: at(-hoursAgo * 60 * MIN + 60 * MIN) });
const G = olderRow('SR-GGGGGG', 40);
const H = olderRow('SR-HHHHHH', 50);
const I = olderRow('SR-IIIIII', 60);
const J = olderRow('SR-JJJJJJ', 70);
const K = olderRow('SR-KKKKKK', 80);

/** One `requests_page` response per the wire contract: the rows newest first, `next` the page's last row. */
const page = (rows: Row[], hasMore: boolean) => ({
    requests: rows,
    _meta: {
        limit: 50,
        returned: rows.length,
        hasMore,
        next: rows.length ? { before: rows[rows.length - 1].createdAt, beforeId: rows[rows.length - 1].id } : null,
    },
});
/** One server page per row, each saying there is more except the last (`lastMore`): a press reads them in turn. */
const chain = (rows: Row[], lastMore: boolean) => {
    rows.forEach((r, i) => { h.getRequestsPage.mockResolvedValueOnce(page([r], i < rows.length - 1 || lastMore)); });
};

/** `n` filed requests a minute apart, newest first: enough rows for the footer to page. */
const many = (n: number, from = 0): Row[] => Array.from({ length: n }, (_, i) => row({
    id: `SR-P${String(from + i).padStart(5, '0')}`, clientId: newbie.id, client: newbie,
    createdAt: at(-(from + i + 1) * MIN), updatedAt: at(-(from + i + 1) * MIN),
}));

const pager = () => screen.getByRole('navigation', { name: 'Request pages' });
/** The footer's line: "Page 2 of 3 · 60 requests". */
const footer = () => pager().querySelector('p') as HTMLElement;
const move = (dir: 'back' | 'fwd') => document.querySelector(`[data-pager] [data-move="${dir}"]`) as HTMLElement | null;
/** Older, while the footer offers it (a hidden end keeps its slot but is no move). */
const olderShown = () => { const b = move('fwd'); return b !== null && b.getAttribute('aria-hidden') !== 'true'; };
const clickOlder = () => act(async () => { fireEvent.click(within(pager()).getByRole('button', { name: /Older/ })); });
const clickNewer = () => act(async () => { fireEvent.click(within(pager()).getByRole('button', { name: /Newer/ })); });
const refs = () => screen.queryAllByText(/^REF-[A-Z0-9]{6}$/).map((el) => el.textContent);
const search = () => screen.getByRole('searchbox', { name: 'Search requests' });
const bar = () => screen.getByRole('search', { name: 'Filter requests' });
const barCount = () => bar().querySelector('[data-filter-count]');
/** Open a facet's menu and take a choice. */
const pick = (facet: string, choice: RegExp) => {
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${facet} `) }));
    fireEvent.click(within(screen.getByRole('menu', { name: facet })).getByRole('menuitemradio', { name: choice }));
};
const rerenderQueue = (view: ReturnType<typeof renderQueue>) =>
    view.rerender(<ServiceRequestsView openCreateModal={openCreateModal} openAdHocModal={openAdHocModal} openTriageModal={openTriageModal} openDispatchModal={openDispatchModal} />);

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    h.permissions = [...BOARD];
    h.currentUser = { id: 5, name: 'Dispatcher', role: 'Dispatcher' };
    h.rows = fixture();
    h.requestCounts = null;
    h.requestsMeta = { cap: 200, returned: 6, saturated: false, oldestIncludedAt: OLDEST_AT, oldestIncludedId: OLDEST_ID };
    h.selectedRequest = null;
    h.requestsTab = undefined;
    h.switchRequestsTab = undefined;
    h.replaceRequestsTab = undefined;
    h.isFetching = {};
    vi.clearAllMocks();
    h.acceptRequest.mockResolvedValue(undefined);
    // A queued `mockResolvedValueOnce` a test did not consume must not feed the next one.
    h.getRequestsPage.mockReset();
    // The page size is the reader's, per device: every test starts at the default.
    try { window.localStorage.clear(); } catch { /* none */ }
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

/** `a` precedes `b` in document order. */
const before = (a: Element, b: Element): boolean => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

describe('the page: the kit module header, the bar, the list and its footer', () => {
    it('opens on the kit module header: the title is the page\'s one h1, and its fact is the one the state row cannot say, what waits past pickup', () => {
        renderQueue();
        const title = screen.getByRole('heading', { level: 1, name: 'Service requests' });
        const header = title.closest('[data-module-header]') as HTMLElement;
        expect(header).not.toBeNull();
        expect(document.querySelectorAll('h1')).toHaveLength(1);
        // A (Critical, filed 70 minutes ago, nobody has it) is past its 60-minute target; C was picked up, so it waits on nobody.
        const facts = within(header).getByTestId('queue-headline');
        expect(facts.textContent).toBe('1 past pickup');
        expect(within(facts).getByText('1 past pickup')).toHaveAttribute('data-fact-tone', 'risk');
        // The state row's numbers are not repeated in the header.
        expect(facts).not.toHaveTextContent(/open|triage|queued/);
        // The v15 hero is gone for good.
        expect(screen.queryByText(/MODULE ·/)).toBeNull();
        cleanup();
        // Nothing waiting past pickup: the fact says so, calm.
        h.rows = fixture().filter((r) => r.id !== 'SR-AAAAAA');
        renderQueue();
        expect(within(screen.getByTestId('queue-headline')).getByText('Nothing past pickup')).toHaveAttribute('data-fact-tone', 'ok');
        cleanup();
        // Over a cut window the oldest waiting requests may be the ones it did not read: no figure at all.
        h.rows = fixture();
        saturate(9);
        renderQueue();
        expect(screen.queryByTestId('queue-headline')).toBeNull();
    });

    it('New request is the header\'s action and Log ad-hoc its other act; then the state tabs, the bar, the table and its footer', () => {
        h.permissions = [...BOARD, 'request:create', 'request:create_adhoc'];
        renderQueue();
        const header = document.querySelector('[data-module-header]') as HTMLElement;
        const create = within(header).getByRole('button', { name: /New request/ });
        const adHoc = within(header).getByRole('button', { name: /Log ad-hoc/ });
        expect(before(adHoc, create)).toBe(true);
        fireEvent.click(create);
        expect(openCreateModal).toHaveBeenCalledTimes(1);
        fireEvent.click(adHoc);
        expect(openAdHocModal).toHaveBeenCalledTimes(1);
        const tabs = stateTabs();
        const table = screen.getByRole('table', { name: 'Service requests' });
        expect(before(header, tabs)).toBe(true);
        expect(before(tabs, search())).toBe(true);
        expect(before(search(), table)).toBe(true);
        // The list is the selected tab's panel.
        const panel = table.closest('[role="tabpanel"]') as HTMLElement;
        expect(panel).toHaveAttribute('aria-labelledby', tab('All open 4').id);
        expect(before(table, pager())).toBe(true);
    });

    it('keeps the header actions on their gates (hidden, never greyed)', () => {
        renderQueue();
        const header = document.querySelector('[data-module-header]') as HTMLElement;
        expect(within(header).queryByRole('button', { name: /New request/ })).toBeNull();
        expect(within(header).queryByRole('button', { name: /Log ad-hoc/ })).toBeNull();
        expect(within(header).queryByRole('button', { name: /More/ })).toBeNull();
    });

    it('the bar: search first, then Urgency, Service and Assessment as pills; the states are tabs above it, never pills in it; no select, no switch', () => {
        renderQueue();
        const b = bar();
        const s = within(b).getByRole('searchbox', { name: 'Search requests' });
        expect(s).toHaveAttribute('placeholder', 'Handle, ref, place or details');
        const urgency = within(b).getByRole('button', { name: 'Urgency Any' });
        const service = within(b).getByRole('button', { name: 'Service Any' });
        const clients = within(b).getByRole('button', { name: 'Assessment Any' });
        expect(before(s, urgency) && before(urgency, service) && before(service, clients)).toBe(true);
        expect(b.contains(stateTabs())).toBe(false);
        expect(within(b).queryByRole('group', { name: 'Filter requests by state' })).toBeNull();
        for (const pill of [urgency, service, clients]) expect(pill.closest('[data-facet]')?.className).toMatch(/\brounded-full\b/);
        expect(b.querySelector('select')).toBeNull();
        expect(screen.queryByRole('switch')).toBeNull();
        // Nothing narrows: the bar says the order alone, the footer says the size, and there is nothing to clear.
        expect(barCount()?.textContent).toBe('newest first');
        expect(footer()).toHaveTextContent('4 requests · One page');
        expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();
    });

    it('the eight columns read in the canvas\'s order', () => {
        renderQueue();
        const headers = screen.getAllByRole('columnheader').map((el) => el.textContent?.trim()).filter(Boolean);
        expect(headers).toEqual(['Status', 'Service', 'Client', 'Location', 'Urgency', 'Crew', 'Pickup', 'Age']);
        // Every row is its own grid: no track may size to its content, or a late request's row (the long pickup
        // reading) lays its columns out differently from the rows around it.
        const root = document.querySelector('[style*="--rt-cols-xl"]') as HTMLElement;
        expect(root.getAttribute('style')).toContain('140px');
        expect(root.getAttribute('style')).not.toMatch(/\bauto\b/);
    });

    // Org Dashboard 1c: the queue spans the page, no centred column. The page scrolls once: the view
    // is the one scroll box and nothing inside it scrolls up and down.
    it('full width and one scroll: the page\'s own, no inner scroll box', () => {
        h.rows = many(60);
        renderQueue();
        const root = screen.getByTestId('requests-view');
        expect(root.className).toMatch(/\boverflow-y-auto\b/);
        // (The phone's filter sheet is a dialog of its own, not a box inside the page.)
        const inner = Array.from(root.querySelectorAll('[class*="overflow-y-auto"]')).filter((el) => !el.closest('dialog, [role="dialog"]'));
        expect(inner).toHaveLength(0);
        const body = screen.getByTestId('queue-body');
        expect(body.className).toMatch(/\bw-full\b/);
        expect(body.className).not.toMatch(/max-w-|mx-auto/);
        expect(body.contains(screen.getByRole('table', { name: 'Service requests' }))).toBe(true);
        expect(body.contains(pager())).toBe(true);
        // Nothing between the page and the list holds it to a column.
        for (let el: HTMLElement | null = screen.getByRole('table', { name: 'Service requests' }); el && el !== root; el = el.parentElement) {
            expect(el.className).not.toMatch(/max-w-|mx-auto/);
        }
    });

    // The states are the kit's page tabs (TabStrip): one selected at a time, in ink on the kit's underline, whichever it is;
    // never a filled pill and never the registry hue of the tab's word.
    it('the selected state is the kit\'s page tab, whichever is picked; Home goes back to the first', () => {
        renderQueue();
        expect(stateTabs()).toHaveAttribute('data-tab-variant', 'tabs');
        for (const name of ['Needs triage 1', 'Accepted 1', 'En route 1', 'Queued 1', 'Closed today 1', 'All 6']) {
            fireEvent.click(tab(name));
            expect(tab(name)).toHaveAttribute('aria-selected', 'true');
            expect(within(stateTabs()).getAllByRole('tab').filter((t) => t.getAttribute('aria-selected') === 'true')).toHaveLength(1);
            expect(tab(name).className).toMatch(/\bsf-tab\b/);
            expect(tab(name).className).not.toMatch(/bg-(accent|warn|ok|info|risk|alert)\b/);
        }
        fireEvent.keyDown(tab('All 6'), { key: 'Home' });
        expect(tab('All open 4')).toHaveAttribute('aria-selected', 'true');
    });

    it('a row\'s status is the rail and the word in the word\'s hue, never a chip', () => {
        renderQueue();
        const hueOf = (el: Element) => (el.getAttribute('data-rail') === 'neutral' ? 'dim' : el.getAttribute('data-rail'));
        const cell = rowOf('REF-AAAAAA').querySelector('[data-status]') as HTMLElement;
        expect(cell).toHaveAttribute('data-status', 'Needs triage');
        expect(cell.querySelector('[aria-hidden="true"]')?.className).toMatch(new RegExp(`\\bbg-${hueOf(cell)}\\b`));
        // The rail and the word wear one hue, the word's own; the ref sits under it.
        expect(within(cell).getByText('Needs triage').className).toMatch(new RegExp(`\\btext-${hueOf(cell)}\\b`));
        expect(within(cell).getByText('REF-AAAAAA')).toBeInTheDocument();
        // A stood-down row is the quiet hue.
        fireEvent.click(tab('All 6'));
        const down = Array.from(document.querySelectorAll('[data-status="Stood down"]'));
        expect(down.length).toBeGreaterThan(0);
        for (const d of down) expect(d).toHaveAttribute('data-rail', 'neutral');
    });

    // Below `sm` the RowTable renders only the phone pair. The queue claims STATUS and SERVICE
    // (the row's identity), so a collapsed phone row is never "● NEEDS TRIAGE / 1h 10m".
    it('claims STATUS and SERVICE as the phone pair; AGE, the last column, is deferred to the region', () => {
        renderQueue();
        const cells = within(rowOf('REF-AAAAAA')).getAllByRole('cell');
        // cells[0] is the expand cell; then the eight columns in order.
        expect(cells[1].className).not.toMatch(/max-sm:hidden/);
        expect(cells[2].className).not.toMatch(/max-sm:hidden/);
        expect(cells[3].className).toMatch(/max-sm:hidden/);
        // CREW and AGE give way below xl, so PICKUP fits beside the rest on a 1024 screen (both open in the row there).
        expect(cells[6].className).toMatch(/max-xl:hidden/);
        expect(cells[8].className).toMatch(/max-xl:hidden/);
        expect(cells[7].className).not.toMatch(/max-xl:hidden|max-lg:hidden/);
    });

    it('below md the service cell carries a second line: the urgency and the pickup, each in its own hue, then the place', () => {
        renderQueue();
        const cells = within(rowOf('REF-AAAAAA')).getAllByRole('cell');
        const line = cells[2].querySelector('[data-phone-line]') as HTMLElement;
        expect(line).not.toBeNull();
        expect(line.className).toMatch(/\bmd:hidden\b/);
        expect(line.textContent).toBe('Critical · +10m over pickup · Daymar');
        expect(within(line).getByText('Critical').className).toMatch(/\btext-risk\b/);
        expect(within(line).getByText('+10m over pickup').className).toMatch(/\btext-alert\b/);
        // URGENCY and PICKUP are hidden there as columns, and the open row does not say them a second time.
        expect(cells[5].className).toMatch(/max-md:hidden/);
        expect(cells[7].className).toMatch(/max-md:hidden/);
        expand('REF-AAAAAA');
        expect(region().querySelector('dl')?.textContent ?? '').not.toMatch(/Urgency|Pickup/);
        // A clock still running inside its target says how long is left; a taken request, how long pickup took.
        expect(within(rowOf('REF-BBBBBB')).getAllByRole('cell')[2].querySelector('[data-phone-line]')?.textContent).toBe('Medium · 11h 50m left to pickup · Daymar');
        expect(within(rowOf('REF-CCCCCC')).getAllByRole('cell')[2].querySelector('[data-phone-line]')?.textContent).toBe('Medium · picked up in 10m · Daymar');
    });

    it('a row is the canvas\'s cells: word over ref, icon + service, handle · the client\'s word · band on one line, a boxed urgency chip', () => {
        renderQueue();
        const r = rowOf('REF-AAAAAA');
        const cells = within(r).getAllByRole('cell');
        // STATUS: the word above the ref, in one cell.
        expect(cells[1]).toHaveTextContent('Needs triage');
        expect(cells[1]).toHaveTextContent('REF-AAAAAA');
        expect(before(within(cells[1]).getByText('Needs triage'), within(cells[1]).getByText('REF-AAAAAA'))).toBe(true);
        // SERVICE: the org's icon for the type (the fixture's Rescue is fa-x), then the name.
        expect(cells[2].querySelector('i.fa-x')).not.toBeNull();
        expect(cells[2]).toHaveTextContent('Rescue');
        // CLIENT: the person's line is the handle and the band (one flex parent, in that order); the client's word (the kit
        // StandingMark) sits apart from the person, after them, in its own file mark (the Intelligence directions, vignette 04).
        const handle = within(cells[3]).getByText('@ghost');
        const caution = cells[3].querySelector('[data-assessment]') as HTMLElement;
        expect(caution).toHaveTextContent('Hostile');
        const band = within(cells[3]).getByText('NEUTRAL · 58');
        expect(handle.parentElement).toBe(band.parentElement);
        const file = caution.closest('[data-on-file]') as HTMLElement;
        expect(file).not.toBeNull();
        expect(file.parentElement).toBe(handle.parentElement);
        expect(caution.parentElement).not.toBe(handle.parentElement);
        expect(before(handle, band) && before(band, caution)).toBe(true);
        const urgency = within(cells[5]).getByText('Critical');
        expect(urgency).not.toHaveAttribute('data-status');
        expect(document.querySelectorAll('[data-status="Critical"]').length).toBe(0);
    });

    // The canvas's service glyph is the org accent (iconColor = accent), not dim.
    it('paints the SERVICE glyph in the accent', () => {
        renderQueue();
        const glyph = within(rowOf('REF-AAAAAA')).getAllByRole('cell')[2].querySelector('i.fa-x') as HTMLElement;
        expect(glyph.className).toMatch(/\btext-accent\b/);
        expect(glyph.className).not.toMatch(/\btext-dim\b/);
    });

    // ONE urgency ladder. The chip's hue is requestStyles.urgencyTone — the function the
    // detail's FACTS cell and the mission log read — so a High row cannot be alert here and warn
    // there. The ladder is four rungs, every level painted: Critical risk · High alert · Medium
    // warn · Low info.
    it('the urgency chip wears urgencyTone\'s hue — the same ladder the detail and the mission log read', () => {
        expect(urgencyTone(UrgencyLevel.Critical)).toBe('risk');
        expect(urgencyTone(UrgencyLevel.High)).toBe('alert');
        expect(urgencyTone(UrgencyLevel.Medium)).toBe('warn');
        expect(urgencyTone(UrgencyLevel.Low)).toBe('info');
        h.rows = [
            ...fixture(),
            row({ id: 'SR-HIGHHH', urgency: 'High', createdAt: at(-5 * MIN) }),
            row({ id: 'SR-LOWWWW', urgency: 'Low', createdAt: at(-5 * MIN) }),
        ];
        renderQueue();
        const levels: ReadonlyArray<readonly [string, UrgencyLevel]> = [
            ['REF-AAAAAA', UrgencyLevel.Critical], ['REF-HIGHHH', UrgencyLevel.High], ['REF-BBBBBB', UrgencyLevel.Medium], ['REF-LOWWWW', UrgencyLevel.Low],
        ];
        for (const [ref, level] of levels) {
            const chip = within(within(rowOf(ref)).getAllByRole('cell')[5]).getByText(level);
            expect(chip.className).toMatch(new RegExp(`\\btext-${urgencyTone(level)}\\b`));
        }
    });

    it('the band chip is border-only: NEUTRAL · 58 in info, NEW · — dim on the hairline, neither filled', () => {
        renderQueue();
        const neutral = within(rowOf('REF-AAAAAA')).getByText('NEUTRAL · 58');
        expect(neutral).toHaveAttribute('data-band', 'NEUTRAL');
        expect(neutral.className).toMatch(/\btext-info\b/);
        expect(neutral.className).toMatch(/\bborder-info\//);
        expect(neutral.className).not.toMatch(/\bbg-/);
        const fresh = within(rowOf('REF-BBBBBB')).getByText('NEW');
        expect(fresh).toHaveAttribute('data-band', 'NEW');
        expect(fresh.className).toMatch(/\btext-dim\b/);
        expect(fresh.className).toMatch(/\bborder-line-strong\b/);
        expect(fresh.className).not.toMatch(/\bbg-/);
        expect(fresh.className).not.toMatch(/\btext-info\b/);
        // The client's word beside the handle is the kit's StandingMark, in its own hue.
        expect(rowOf('REF-AAAAAA').querySelector('[data-assessment="hostile"]')?.querySelector('.text-risk')).not.toBeNull();
        // Intelligence's word on a client is a block in a report's picture.
        expect(rowOf('REF-AAAAAA').querySelector('[data-assessment="hostile"]')).toHaveAttribute('data-capture', 'classified');
    });

    it('says it is syncing beside the headline while the slice is fetching', () => {
        h.isFetching = { service_requests: true };
        renderQueue();
        expect(screen.getByRole('status')).toHaveTextContent('Syncing');
        cleanup();
        h.isFetching = {};
        renderQueue();
        expect(screen.queryByText('Syncing')).toBeNull();
    });
});

describe('seven counted states — six and ALL, last — the kit\'s page tabs', () => {
    it('renders the six states with counts derived from the rows each would show, then ALL counting every loaded row', () => {
        renderQueue();
        // A, B, C, D are active; A alone needs triage; B alone is queued; E alone closed today (F was yesterday).
        expect(tab('All open 4')).toHaveAttribute('aria-selected', 'true');
        expect(tab('Needs triage 1')).toBeInTheDocument();
        expect(tab('Accepted 1')).toBeInTheDocument();
        expect(tab('En route 1')).toBeInTheDocument();
        expect(tab('Queued 1')).toBeInTheDocument();
        expect(tab('Closed today 1')).toBeInTheDocument();
        // ALL is the seventh and last: the six loaded rows, F (stood down yesterday) included.
        expect(tab('All 6')).toBeInTheDocument();
        const group = stateTabs();
        const names = within(group).getAllByRole('tab').map((b) => b.textContent?.replace(/\s+/g, ' ').trim());
        expect(names).toEqual(['All open 4', 'Needs triage 1 waiting', 'Accepted 1', 'En route 1', 'Queued 1', 'Closed today 1', 'All 6']);
        // The tabs WRAP at every width, phone included: never a sideways scroll, never a menu in their place.
        expect(group.className).toMatch(/\bflex-wrap\b/);
        expect(group.className).not.toMatch(/overflow-x-auto|flex-nowrap|w-max|max-md:hidden/);
        expect(screen.queryByRole('button', { name: /^Show / })).toBeNull();
        fireEvent.click(tab('Queued 1'));
        expect(tab('Queued 1')).toHaveAttribute('aria-selected', 'true');
        expect(footer()).toHaveTextContent('1 request · One page');
    });

    it('Needs triage counts in warn while requests wait on it, said in words too, picked or not; quiet when nothing waits', () => {
        const countOf = (t: HTMLElement) => t.querySelector('[data-tab-count]') as HTMLElement;
        renderQueue();
        expect(countOf(tab('Needs triage 1')).className).toMatch(/\btext-warn\b/);
        expect(tab('Needs triage 1')).toHaveAccessibleName('Needs triage 1 waiting');
        expect(countOf(tab('Accepted 1')).className).not.toMatch(/\btext-warn\b/);
        fireEvent.click(tab('Needs triage 1'));
        expect(countOf(tab('Needs triage 1')).className).toMatch(/\btext-warn\b/);
        cleanup();
        h.rows = fixture().filter((r) => r.id !== 'SR-AAAAAA');
        renderQueue();
        expect(countOf(tab('Needs triage 0')).className).not.toMatch(/\btext-warn\b/);
        expect(tab('Needs triage 0')).toHaveAccessibleName('Needs triage 0');
    });

    it('uses the server head counts ONLY when the list is capped — ALL included — and then states the bound', () => {
        h.requestsMeta = { cap: 200, returned: 200, saturated: true, oldestIncludedAt: OLDEST_AT, oldestIncludedId: OLDEST_ID };
        h.requestCounts = { open: 40, needs_triage: 7, accepted: 9, en_route: 12, queued: 3, closed_today: 15, all: 312 };
        renderQueue();
        expect(tab('All open 40')).toBeInTheDocument();
        expect(tab('Needs triage 7')).toBeInTheDocument();
        expect(tab('Queued 3')).toBeInTheDocument();
        expect(tab('All 312')).toBeInTheDocument();
        // On a state the line counts that state's rows against the server's figure for it, never the window's ceiling.
        const line = document.querySelector('[data-provenance="partial"]');
        expect(line).not.toBeNull();
        expect(line).toHaveTextContent(/Showing 4 of 40 open requests/);
        expect(line).toHaveTextContent(/Open requests older than/);
        expect(line).not.toHaveTextContent(/ceiling/);
        // The list holds 4 of them, and nothing vouches for its end: the bar says what it shows, the footer stays away.
        expect(barCount()).toHaveTextContent('4 requests · newest first');
        expect(screen.queryByRole('navigation', { name: 'Request pages' })).toBeNull();
        // All: the window's own line.
        fireEvent.click(tab('All 312'));
        expect(document.querySelector('[data-provenance="partial"]')).toHaveTextContent(/Showing the first 200 requests \(ceiling 200\)/);
    });

    it('a malformed count over a cut window counts nothing: no number on a state, no total in the footer', () => {
        h.requestsMeta = { cap: 6, returned: 6, saturated: true, oldestIncludedAt: OLDEST_AT, oldestIncludedId: OLDEST_ID };
        h.requestCounts = null;
        renderQueue();
        const group = stateTabs();
        expect(within(group).getAllByRole('tab').map((b) => b.textContent?.trim())).toEqual(['All open', 'Needs triage', 'Accepted', 'En route', 'Queued', 'Closed today', 'All']);
        fireEvent.click(tab('All'));
        expect(screen.queryByText(/6 requests · One page/)).toBeNull();
        expect(barCount()).toHaveTextContent('6 requests · newest first');
    });

    // The server answers null counts when it could not read them. The held rows are then 200 of nobody knows how many.
    it('counts that could not be read over a cut window: Older stays, no total is claimed, and a page that says there is no more ends it', async () => {
        h.requestsMeta = { cap: 6, returned: 6, saturated: true, oldestIncludedAt: OLDEST_AT, oldestIncludedId: OLDEST_ID };
        h.requestCounts = null;
        renderQueue();
        fireEvent.click(tab('All'));
        expect(olderShown()).toBe(true);
        expect(footer()).not.toHaveTextContent('6 requests');
        h.getRequestsPage.mockResolvedValueOnce(page([], false));
        await clickOlder();
        expect(olderShown()).toBe(false);
    });

    it('and once a page is under the window its line names what is loaded, never "of" a total nobody read', async () => {
        h.requestsMeta = { cap: 6, returned: 6, saturated: true, oldestIncludedAt: OLDEST_AT, oldestIncludedId: OLDEST_ID };
        h.requestCounts = null;
        renderQueue();
        fireEvent.click(tab('All'));
        const older = { ...fixture()[0], id: 'SR-OLDER1', createdAt: '2026-01-01T00:00:00.000Z' };
        h.getRequestsPage.mockResolvedValueOnce(page([older], true));
        h.getRequestsPage.mockRejectedValue(new Error('down'));
        await clickOlder();
        const line = document.querySelector('[data-provenance="partial"]');
        expect(line).toHaveTextContent(/7 requests/);
        expect(line).not.toHaveTextContent(/of 7/);
        expect(olderShown()).toBe(true);
    });

    it('ignores server counts and renders no provenance line while the list is complete', () => {
        h.requestCounts = { open: 40, needs_triage: 7, accepted: 9, en_route: 12, queued: 3, closed_today: 15, all: 312 };
        renderQueue();
        expect(tab('All open 4')).toBeInTheDocument();
        expect(tab('All 6')).toBeInTheDocument();
        expect(screen.queryByRole('tab', { name: /^All open 40/ })).toBeNull();
        expect(screen.queryByRole('button', { name: 'All 312' })).toBeNull();
        expect(document.querySelector('[data-provenance]')).toBeNull();
    });

    // The remedy names the control the reader actually has. On a state the pointer is All; on the
    // un-filtered list itself the footer's Older IS the remedy, directly above the line, so no
    // remedy sentence prints there; the headline still discloses the bound.
    it('the bound\'s remedy points a state at All; on a row-scoped viewer\'s one list the footer\'s Older is the remedy and no sentence prints', () => {
        saturate(9);
        h.requestCounts = { ...(h.requestCounts as Record<string, number>), open: 7 };
        renderQueue();
        const line = document.querySelector('[data-provenance="partial"]');
        expect(line).toHaveTextContent('Showing 4 of 7 open requests');
        expect(line).toHaveTextContent('Older requests are under All.');
        expect(line).not.toHaveTextContent(/load more/i);
        expect(line).not.toHaveTextContent(/reference link/);
        cleanup();
        h.permissions = ['request:create'];
        h.currentUser = { id: 9, name: 'Ghost Light', role: 'Client' };
        renderQueue();
        const mine = document.querySelector('[data-provenance="partial"]');
        expect(mine).toHaveTextContent(/Showing the first 6 requests \(ceiling 6\)/);
        expect(mine).toHaveTextContent(/older than/);
        expect(mine).not.toHaveTextContent(/load more/i);
        expect(mine).not.toHaveTextContent(/under All/);
        // The remedy is on screen: the footer's own Older, directly above.
        expect(olderShown()).toBe(true);
    });

    it('picking a state goes back to page 1 and closes an open row', () => {
        h.rows = many(60);
        renderQueue();
        fireEvent.click(within(pager()).getByRole('button', { name: /Older/ }));
        expect(footer()).toHaveTextContent('Page 2 of 3');
        fireEvent.click(within(rowOf('REF-P00030')).getByRole('button', { name: 'Expand row' }));
        expect(region()).not.toBeNull();
        fireEvent.click(tab('Needs triage 60'));
        expect(footer()).toHaveTextContent('Page 1 of 3');
        expect(region()).toBeNull();
    });
});

describe('the bar: search, the facets, the count and Clear all', () => {
    it('Urgency counts each choice with every other filter applied, narrows, and comes off with its own ×', () => {
        renderQueue();
        fireEvent.click(screen.getByRole('button', { name: 'Urgency Any' }));
        const items = within(screen.getByRole('menu', { name: 'Urgency' })).getAllByRole('menuitemradio');
        // Most urgent first; the counts are the rows each choice would leave under All open.
        expect(items.map((i) => i.textContent)).toEqual(['Any4', 'Critical1', 'High0', 'Medium3', 'Low0']);
        fireEvent.click(items[1]);
        expect(screen.getByText('REF-AAAAAA')).toBeInTheDocument();
        expect(screen.queryByText('REF-BBBBBB')).toBeNull();
        // The bar counts while it narrows ("1 of 4"), and the pill is set, with its own clear.
        expect(barCount()).toHaveTextContent('1 of 4');
        expect(screen.getByRole('button', { name: 'Urgency Critical' }).closest('[data-facet]')).toHaveAttribute('data-set');
        fireEvent.click(screen.getByRole('button', { name: 'Clear Urgency' }));
        expect(screen.getByText('REF-BBBBBB')).toBeInTheDocument();
        expect(barCount()?.textContent).toBe('newest first');
        expect(screen.queryByRole('button', { name: 'Clear Urgency' })).toBeNull();
    });

    it('Service narrows to one type, and a type with nothing under it says so; the search narrows the facet counts too', () => {
        renderQueue();
        fireEvent.click(screen.getByRole('button', { name: 'Service Any' }));
        expect(within(screen.getByRole('menu', { name: 'Service' })).getAllByRole('menuitemradio').map((i) => i.textContent)).toEqual(['Any4', 'Rescue4', 'Refuel0']);
        fireEvent.click(screen.getByRole('menuitemradio', { name: /^Refuel/ }));
        expect(refs()).toEqual([]);
        expect(screen.getByText('Nothing matches these filters.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Clear Service' }));
        fireEvent.change(search(), { target: { value: 'hurry' } });
        fireEvent.click(screen.getByRole('button', { name: 'Urgency Any' }));
        expect(within(screen.getByRole('menu', { name: 'Urgency' })).getAllByRole('menuitemradio').map((i) => i.textContent)).toEqual(['Any1', 'Critical1', 'High0', 'Medium0', 'Low0']);
    });

    it('Clear all is drawn only while the search or a facet is set, puts them back, and leaves the state tab where it is', () => {
        renderQueue();
        expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();
        fireEvent.click(tab('Queued 1'));
        // A state is where the reader is, not a filter: picking one alone sets nothing to clear.
        expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();
        fireEvent.click(tab('All open 4'));
        fireEvent.change(search(), { target: { value: 'fuel' } });
        pick('Urgency', /^Medium/);
        expect(screen.getAllByRole('button', { name: 'Clear all' }).length).toBeGreaterThan(0);
        fireEvent.click(screen.getAllByRole('button', { name: 'Clear all' })[0]);
        expect(tab('All open 4')).toHaveAttribute('aria-selected', 'true');
        expect(search()).toHaveValue('');
        expect(screen.getByRole('button', { name: 'Urgency Any' })).toBeInTheDocument();
        expect(refs()).toHaveLength(4);
        expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();
    });

    it('on a phone the facets sit behind one Filters button, and a set facet shows as a chip with its own clear', () => {
        renderQueue();
        expect(screen.getByRole('button', { name: 'Filters' })).toHaveClass('md:hidden');
        pick('Urgency', /^Critical/);
        expect(screen.getByRole('button', { name: 'Filters 1 set' })).toBeInTheDocument();
        const chips = screen.getByRole('group', { name: 'Filters set' });
        expect(chips).toHaveTextContent('Critical');
    });
});

describe('the page footer: 25 a page, Newer and Older, back to page 1 on a change', () => {
    it('the footer is the kit bar under the list, outside the table: the one list footer every list now draws', () => {
        h.rows = many(60);
        renderQueue();
        expect(pager()).toHaveAttribute('data-pager', 'bar');
        expect(pager().className.split(/\s+/)).toEqual(expect.arrayContaining(['mt-3', 'rounded-xl', 'border', 'border-line']));
        expect(screen.getByRole('table', { name: 'Service requests' }).contains(pager())).toBe(false);
        expect(within(pager()).getByRole('button', { name: /25 per page/ })).toBeInTheDocument();
    });

    it('pages 25 at a time and says where you are; each dead end is hidden, never greyed', () => {
        h.rows = many(60);
        renderQueue();
        expect(footer()).toHaveTextContent('Page 1 of 3 · 60 requests');
        expect(refs()).toHaveLength(25);
        expect(refs()[0]).toBe('REF-P00000');
        expect(move('back')).toHaveAttribute('aria-hidden', 'true');
        expect(move('back')?.className).toMatch(/\binvisible\b/);
        fireEvent.click(within(pager()).getByRole('button', { name: /Older/ }));
        expect(footer()).toHaveTextContent('Page 2 of 3 · 60 requests');
        expect(refs()[0]).toBe('REF-P00025');
        fireEvent.click(within(pager()).getByRole('button', { name: /Older/ }));
        expect(footer()).toHaveTextContent('Page 3 of 3');
        expect(refs()).toHaveLength(10);
        expect(move('fwd')).toHaveAttribute('aria-hidden', 'true');
        fireEvent.click(within(pager()).getByRole('button', { name: /Newer/ }));
        expect(footer()).toHaveTextContent('Page 2 of 3');
        // No read went to the server: the window holds every one of these rows.
        expect(h.getRequestsPage).not.toHaveBeenCalled();
    });

    it('a list on one page says so and draws no moves', () => {
        renderQueue();
        expect(footer()).toHaveTextContent('4 requests · One page');
        expect(move('fwd')).toBeNull();
        expect(move('back')).toBeNull();
    });

    it('any filter change goes back to page 1', () => {
        h.rows = many(60);
        renderQueue();
        fireEvent.click(within(pager()).getByRole('button', { name: /Older/ }));
        expect(footer()).toHaveTextContent('Page 2 of 3');
        fireEvent.change(search(), { target: { value: 'p0001' } });
        expect(footer()).toHaveTextContent('10 requests · One page');
        expect(refs()[0]).toBe('REF-P00010');
        fireEvent.change(search(), { target: { value: '' } });
        expect(footer()).toHaveTextContent('Page 1 of 3');
        fireEvent.click(within(pager()).getByRole('button', { name: /Older/ }));
        pick('Urgency', /^Medium/);
        expect(footer()).toHaveTextContent('Page 1 of 3');
    });

    it('the page size is the reader\'s: 50 a page, remembered on the device', () => {
        h.rows = many(60);
        const view = renderQueue();
        fireEvent.click(within(pager()).getByRole('button', { name: /per page/ }));
        fireEvent.click(screen.getByRole('menuitemradio', { name: '50 per page' }));
        expect(footer()).toHaveTextContent('Page 1 of 2 · 60 requests');
        expect(refs()).toHaveLength(50);
        view.unmount();
        renderQueue();
        expect(footer()).toHaveTextContent('Page 1 of 2');
    });

    it('a move puts the focus on the list\'s heading, which names the rows now shown', () => {
        h.rows = many(60);
        renderQueue();
        fireEvent.click(within(pager()).getByRole('button', { name: /Older/ }));
        const heading = screen.getByRole('heading', { level: 2, name: 'Requests 26 to 50' });
        expect(document.activeElement).toBe(heading);
    });
});

// Page 1 is live; a later page holds still (the Finances ledger's rule): nothing slots in above the
// reader, and one quiet line goes back to page 1 instead.
describe('realtime never moves the reader off a later page', () => {
    it('page 1 is live: a request someone files lands at its top at once', () => {
        h.rows = many(60);
        const view = renderQueue();
        h.rows = [row({ id: 'SR-NEW001', clientId: newbie.id, client: newbie, createdAt: at(0), updatedAt: at(0) }), ...h.rows];
        rerenderQueue(view);
        expect(refs()[0]).toBe('REF-NEW001');
        expect(screen.queryByTestId('queue-new')).toBeNull();
    });

    it('on page 2 a new request moves nothing; "New requests arrived" takes the reader back to page 1, where it is', () => {
        h.rows = many(60);
        const view = renderQueue();
        fireEvent.click(within(pager()).getByRole('button', { name: /Older/ }));
        const held = refs();
        expect(held[0]).toBe('REF-P00025');
        h.rows = [row({ id: 'SR-NEW001', clientId: newbie.id, client: newbie, createdAt: at(0), updatedAt: at(0) }), ...h.rows];
        rerenderQueue(view);
        // The page holds still; the total is the live list's, the new request counted.
        expect(footer()).toHaveTextContent('Page 2 of 3 · 61 requests');
        expect(refs()).toEqual(held);
        expect(screen.queryByText('REF-NEW001')).toBeNull();
        const line = screen.getByTestId('queue-new');
        expect(line).toHaveTextContent('New requests arrived.');
        fireEvent.click(within(line).getByRole('button', { name: 'Back to page 1' }));
        expect(footer()).toHaveTextContent('Page 1 of 3');
        expect(refs()[0]).toBe('REF-NEW001');
        expect(screen.queryByTestId('queue-new')).toBeNull();
    });

    it('on a held page a row whose state moved keeps its place and shows its new state; a deleted one keeps the copy the reader saw', () => {
        h.rows = many(60);
        const view = renderQueue();
        fireEvent.click(tab('Needs triage 60'));
        fireEvent.click(within(pager()).getByRole('button', { name: /Older/ }));
        const held = refs();
        h.rows = h.rows.filter((r) => r.id !== 'SR-P00031').map((r) => (r.id === 'SR-P00030' ? { ...r, status: 'Triaged' } : r));
        rerenderQueue(view);
        expect(refs()).toEqual(held);
        // The total is the live list's: neither row is under Needs triage now (the deleted one's copy is not counted).
        expect(footer()).toHaveTextContent('58 requests');
        expect(within(rowOf('REF-P00030')).getByText('Triaged')).toBeInTheDocument();
        expect(screen.getByTestId('queue-new')).toHaveTextContent('The list has changed since you opened this page.');
        // Back on page 1 the live list stands: neither row is under Needs triage now.
        fireEvent.click(within(screen.getByTestId('queue-new')).getByRole('button', { name: 'Back to page 1' }));
        fireEvent.click(within(pager()).getByRole('button', { name: /Older/ }));
        expect(screen.queryByText('REF-P00030')).toBeNull();
        expect(screen.queryByText('REF-P00031')).toBeNull();
    });

    it('a filter change lets the held page go', () => {
        h.rows = many(60);
        const view = renderQueue();
        fireEvent.click(within(pager()).getByRole('button', { name: /Older/ }));
        h.rows = [row({ id: 'SR-NEW001', clientId: newbie.id, client: newbie, createdAt: at(0), updatedAt: at(0) }), ...h.rows];
        rerenderQueue(view);
        expect(screen.getByTestId('queue-new')).toBeInTheDocument();
        fireEvent.change(search(), { target: { value: 'p0000' } });
        expect(screen.queryByTestId('queue-new')).toBeNull();
        expect(footer()).toHaveTextContent('10 requests · One page');
    });
});

describe('back on the list from a request it opened, the reader is where they were', () => {
    const openFromList = (ref: string) => {
        expand(ref);
        fireEvent.click(within(region()).getByRole('button', { name: /Open request/ }));
    };

    it('lands once on the page that holds the request, and marks it current', () => {
        h.rows = many(60);
        const first = renderQueue();
        fireEvent.click(within(pager()).getByRole('button', { name: /Older/ }));
        fireEvent.click(within(pager()).getByRole('button', { name: /Older/ }));
        openFromList('REF-P00055');
        expect(h.viewRequestDetails).toHaveBeenCalledWith(expect.objectContaining({ id: 'SR-P00055' }));
        // The detail opens (the list unmounts) and the reader comes back to the list.
        first.unmount();
        h.selectedRequest = { id: 'SR-P00055' };
        renderQueue();
        expect(footer()).toHaveTextContent('Page 3 of 3');
        expect(rowOf('REF-P00055')).toHaveAttribute('aria-current', 'true');
        // Once: a later visit with the same request still selected opens on page 1, the row merely marked where it falls.
        cleanup();
        renderQueue();
        expect(footer()).toHaveTextContent('Page 1 of 3');
    });

    it('the state comes back too; a request that left it lands the reader on the page they were on', () => {
        const first = renderQueue();
        fireEvent.click(tab('Needs triage 1'));
        openFromList('REF-AAAAAA');
        first.unmount();
        // Triaged and taken meanwhile: A is under Accepted now, not under Needs triage.
        h.rows = fixture().map((r) => (r.id === 'SR-AAAAAA' ? { ...r, status: 'Accepted', acceptedAt: at(-MIN) } : r));
        h.selectedRequest = { id: 'SR-AAAAAA' };
        renderQueue();
        expect(tab('Needs triage 0')).toHaveAttribute('aria-selected', 'true');
        expect(screen.queryByText('REF-AAAAAA')).toBeNull();
    });

    it('The list opens on the state tab the address names, and a switch writes it back as a history step (Open is the bare view)', () => {
        const replace = vi.fn();
        const choose = vi.fn();
        h.requestsTab = 'needs_triage';
        h.replaceRequestsTab = replace;
        h.switchRequestsTab = choose;
        renderQueue();
        expect(tab('Needs triage 1')).toHaveAttribute('aria-selected', 'true');
        fireEvent.click(tab('Accepted 1'));
        expect(choose).toHaveBeenLastCalledWith('accepted');
        fireEvent.click(tab('All open 4'));
        expect(choose).toHaveBeenLastCalledWith(null);
        // A reader's switch is never the replace (that is the arrival's correction alone).
        expect(replace).not.toHaveBeenCalled();
    });

    it('A return to the list keeps where the reader was over the address, and puts the address right once', () => {
        const first = renderQueue();
        fireEvent.click(tab('Needs triage 1'));
        openFromList('REF-AAAAAA');
        first.unmount();
        const replace = vi.fn();
        const choose = vi.fn();
        h.requestsTab = null;
        h.replaceRequestsTab = replace;
        h.switchRequestsTab = choose;
        h.selectedRequest = { id: 'SR-AAAAAA' };
        renderQueue();
        expect(tab('Needs triage 1')).toHaveAttribute('aria-selected', 'true');
        expect(replace.mock.calls).toEqual([['needs_triage']]);
        expect(choose).not.toHaveBeenCalled();
    });

    it('A viewer with no state tabs is never moved by a tab in the address', () => {
        h.permissions = [];
        const replace = vi.fn();
        h.requestsTab = 'accepted';
        h.replaceRequestsTab = replace;
        renderQueue();
        expect(screen.queryByRole('tablist', { name: 'Filter requests by state' })).toBeNull();
        expect(replace.mock.calls).toEqual([[null]]);
    });

    it('a request opened from anywhere else (the bell, a link) never moves the list: page 1 of All open, the row marked if it is there', () => {
        h.selectedRequest = { id: 'SR-FFFFFF' };
        renderQueue();
        expect(tab('All open 4')).toHaveAttribute('aria-selected', 'true');
        expect(screen.queryByText('REF-FFFFFF')).toBeNull();
        cleanup();
        h.rows = many(60);
        h.selectedRequest = { id: 'SR-P00055' };
        renderQueue();
        expect(footer()).toHaveTextContent('Page 1 of 3');
        expect(screen.queryByText('REF-P00055')).toBeNull();
        cleanup();
        h.selectedRequest = { id: 'SR-P00003' };
        renderQueue();
        expect(rowOf('REF-P00003')).toHaveAttribute('aria-current', 'true');
    });
});

describe('the gates, per role (perm-derived; hidden, never greyed)', () => {
    const chrome = () => ({
        states: screen.queryByRole('tablist', { name: 'Filter requests by state' }) !== null,
        urgency: screen.queryByRole('button', { name: 'Urgency Any' }) !== null,
        service: screen.queryByRole('button', { name: 'Service Any' }) !== null,
        clients: screen.queryByRole('button', { name: 'Assessment Any' }) !== null,
        headline: screen.queryByTestId('queue-headline') !== null,
        search: screen.queryByRole('searchbox', { name: 'Search requests' }) !== null,
    });
    const actionsOn = (ref: string) => {
        expand(ref);
        const r = region();
        const names = ['Accept', 'Triage', 'Dispatch'].filter((n) => within(r).queryByRole('button', { name: n }) !== null);
        fireEvent.click(within(rowOf(ref)).getByRole('button', { name: 'Collapse row' }));
        return names;
    };

    it('a dispatcher: every state, every facet (Assessment with intel sight), and Accept / Triage / Dispatch', () => {
        renderQueue();
        expect(chrome()).toEqual({ states: true, urgency: true, service: true, clients: true, headline: true, search: true });
        expect(actionsOn('REF-AAAAAA')).toEqual(['Accept', 'Triage', 'Dispatch']);
    });

    it('a triage-only member: the board\'s bar without Assessment, and Triage alone', () => {
        h.permissions = ['request:triage'];
        renderQueue();
        expect(chrome()).toEqual({ states: true, urgency: true, service: true, clients: false, headline: true, search: true });
        expect(actionsOn('REF-AAAAAA')).toEqual(['Triage']);
    });

    it('a responder (request:accept, no dispatch): the board\'s bar without Assessment, and Accept alone', () => {
        h.permissions = ['request:accept', 'request:start', 'request:complete'];
        renderQueue();
        expect(chrome()).toEqual({ states: true, urgency: true, service: true, clients: false, headline: true, search: true });
        expect(actionsOn('REF-AAAAAA')).toEqual(['Accept']);
    });

    it('a member who only files: their own list, named beside the title, the search and the footer, no staff filter', () => {
        h.permissions = ['request:create'];
        h.currentUser = { id: 9, name: 'Ghost Light', role: 'Member' };
        h.rows = fixture().filter((r) => r.clientId === 9);
        renderQueue();
        expect(chrome()).toEqual({ states: false, urgency: false, service: false, clients: false, headline: false, search: true });
        expect(document.querySelector('[data-module-here]')).toHaveTextContent('My requests');
        expect(screen.queryByRole('button', { name: 'Filters' })).toBeNull();
        expect(footer()).toHaveTextContent('3 requests · One page');
    });
});

describe('ALL reads past the window through the footer\'s Older', () => {
    it('shows every loaded row — F, stood down yesterday, sits in no state and in ALL', () => {
        renderQueue();
        expect(screen.queryByText('REF-FFFFFF')).toBeNull();
        fireEvent.click(tab('All 6'));
        expect(tab('All 6')).toHaveAttribute('aria-selected', 'true');
        for (const ref of ['REF-AAAAAA', 'REF-BBBBBB', 'REF-CCCCCC', 'REF-DDDDDD', 'REF-EEEEEE', 'REF-FFFFFF']) expect(screen.getByText(ref)).toBeInTheDocument();
        expect(footer()).toHaveTextContent('6 requests · One page');
        fireEvent.click(tab('Closed today 1'));
        expect(screen.getByText('REF-EEEEEE')).toBeInTheDocument();
        expect(screen.queryByText('REF-FFFFFF')).toBeNull();
    });

    it('offers Older on ALL alone, and only when the window is capped with more under it; a state never claims a total it cannot vouch for', () => {
        renderQueue();
        expect(olderShown()).toBe(false);
        fireEvent.click(tab('All 6'));
        expect(footer()).toHaveTextContent('6 requests · One page');
        expect(olderShown()).toBe(false);
        cleanup();

        // Capped, and the count says three more exist: ALL counts to the server's total and offers Older.
        saturate(9);
        renderQueue();
        expect(olderShown()).toBe(false);
        // A state over a capped window: the footer names no total and claims no end (the rows cannot vouch for
        // either); on one page it is not drawn, and the bar says how many rows the list shows.
        expect(screen.queryByRole('navigation', { name: 'Request pages' })).toBeNull();
        expect(barCount()).toHaveTextContent('4 requests · newest first');
        fireEvent.click(tab('All 9'));
        expect(footer()).toHaveTextContent('Page 1 · 9 requests');
        expect(olderShown()).toBe(true);
        fireEvent.click(tab('All open 4'));
        expect(olderShown()).toBe(false);
        cleanup();

        // Capped but the count equals the window: nothing older to fetch.
        saturate(6);
        renderQueue();
        fireEvent.click(tab('All 6'));
        expect(footer()).toHaveTextContent('6 requests · One page');
        expect(olderShown()).toBe(false);
    });

    it('reads from the window\'s oldest row, then from each page\'s last row, until the page is full or nothing older exists; the rows land under the window, deduped', async () => {
        saturate(9);
        // The first page carries F again (a stamp tie at the edge): the window wins, F renders once.
        h.getRequestsPage.mockResolvedValueOnce(page([fixture()[5], G, H], true)).mockResolvedValueOnce(page([I], false));
        renderQueue();
        fireEvent.click(tab('All 9'));
        await clickOlder();
        expect(h.getRequestsPage).toHaveBeenCalledTimes(2);
        expect(h.getRequestsPage).toHaveBeenNthCalledWith(1, WINDOW_CURSOR, 50);
        expect(h.getRequestsPage).toHaveBeenNthCalledWith(2, { before: H.createdAt, beforeId: 'SR-HHHHHH' }, 50);
        expect(screen.getAllByText('REF-FFFFFF')).toHaveLength(1);
        // Newest first, the window then the pages: F above G above H above I, all on page 1 (nine rows).
        expect(refs().slice(-4)).toEqual(['REF-FFFFFF', 'REF-GGGGGG', 'REF-HHHHHH', 'REF-IIIIII']);
        expect(footer()).toHaveTextContent('9 requests · One page');
        expect(olderShown()).toBe(false);
        expect(tab('All 9')).toBeInTheDocument();
    });

    it('one press reads at most four server pages; the next press goes on from the last', async () => {
        saturate(12);
        chain([G, H, I, J, K], false);
        renderQueue();
        fireEvent.click(tab('All 12'));
        await clickOlder();
        expect(h.getRequestsPage).toHaveBeenCalledTimes(4);
        expect(screen.getByText('REF-JJJJJJ')).toBeInTheDocument();
        expect(screen.queryByText('REF-KKKKKK')).toBeNull();
        expect(olderShown()).toBe(true);
        await clickOlder();
        expect(h.getRequestsPage).toHaveBeenCalledTimes(5);
        expect(h.getRequestsPage).toHaveBeenLastCalledWith({ before: J.createdAt, beforeId: 'SR-JJJJJJ' }, 50);
        expect(screen.getByText('REF-KKKKKK')).toBeInTheDocument();
        expect(olderShown()).toBe(false);
    });

    it('past a full window Older opens the next page once it is read, and Newer steps back with no read', async () => {
        const windowRows = many(25);
        h.rows = windowRows;
        h.requestsMeta = { cap: 25, returned: 25, saturated: true, oldestIncludedAt: windowRows[24].createdAt, oldestIncludedId: windowRows[24].id };
        h.requestCounts = { open: 25, needs_triage: 25, accepted: 0, en_route: 0, queued: 0, closed_today: 0, all: 60 };
        h.getRequestsPage.mockResolvedValueOnce(page(many(25, 25), true));
        renderQueue();
        fireEvent.click(tab('All 60'));
        expect(footer()).toHaveTextContent('Page 1 · 60 requests');
        await clickOlder();
        expect(h.getRequestsPage).toHaveBeenCalledTimes(1);
        expect(h.getRequestsPage).toHaveBeenCalledWith({ before: windowRows[24].createdAt, beforeId: 'SR-P00024' }, 50);
        expect(footer()).toHaveTextContent('Page 2 · 60 requests');
        expect(refs()[0]).toBe('REF-P00025');
        expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: 'Requests 26 to 50' }));
        await clickNewer();
        expect(refs()[0]).toBe('REF-P00000');
        await clickOlder();
        expect(h.getRequestsPage).toHaveBeenCalledTimes(1);
        expect(refs()[0]).toBe('REF-P00025');
    });

    // The last page is the server's word that nothing older exists. From then on the read is
    // COMPLETE, however far ahead a stale count sits: the loaded rows are the total, Older is
    // gone, and the provenance line ("older than … are not included") is gone too.
    it('once a page says there is no more the read is complete: the rows are the total, no Older, no provenance line, whatever the count said', async () => {
        saturate(12);
        h.getRequestsPage.mockResolvedValueOnce(page([G], false));
        renderQueue();
        fireEvent.click(tab('All 12'));
        expect(document.querySelector('[data-provenance="partial"]')).not.toBeNull();
        await clickOlder();
        expect(footer()).toHaveTextContent('7 requests · One page');
        expect(olderShown()).toBe(false);
        expect(document.querySelector('[data-provenance]')).toBeNull();
        expect(h.getRequestsPage).toHaveBeenCalledTimes(1);
    });

    it('an EMPTY first page that says there is no more is the same complete read: the window is the total and the line is gone', async () => {
        saturate(7);
        h.getRequestsPage.mockResolvedValueOnce(page([], false));
        renderQueue();
        fireEvent.click(tab('All 7'));
        expect(footer()).toHaveTextContent('Page 1 · 7 requests');
        expect(document.querySelector('[data-provenance="partial"]')).toHaveTextContent(/Showing the first 6 requests \(ceiling 6\)/);
        await clickOlder();
        expect(footer()).toHaveTextContent('6 requests · One page');
        expect(olderShown()).toBe(false);
        expect(document.querySelector('[data-provenance]')).toBeNull();
        // A search that matches nothing may now say so plainly — the read is not bounded.
        fireEvent.change(search(), { target: { value: 'zzz-no-such-row' } });
        expect(screen.getByText('Nothing matches these filters.')).toBeInTheDocument();
        expect(screen.queryByText(/Nothing found in what we looked at/)).toBeNull();
    });

    it('says Loading while the page is in flight and takes one press at a time', async () => {
        saturate(9);
        let land: (v: unknown) => void = () => undefined;
        h.getRequestsPage.mockImplementationOnce(() => new Promise((resolve) => { land = resolve; }));
        renderQueue();
        fireEvent.click(tab('All 9'));
        fireEvent.click(within(pager()).getByRole('button', { name: /Older/ }));
        expect(pager()).toHaveAttribute('aria-busy', 'true');
        expect(footer()).toHaveTextContent('Loading');
        expect(move('fwd')).toHaveAttribute('aria-disabled', 'true');
        fireEvent.click(move('fwd') as HTMLElement);
        expect(h.getRequestsPage).toHaveBeenCalledTimes(1);
        await act(async () => { land(page([G, H, I], false)); });
        expect(screen.getByText('REF-IIIIII')).toBeInTheDocument();
        expect(footer()).toHaveTextContent('9 requests · One page');
    });

    it('a search narrows only what is loaded: the bar says "1 request" (no of), the footer drops its total, and Older still reads', async () => {
        saturate(9);
        h.getRequestsPage.mockResolvedValueOnce(page([G, H], false));
        renderQueue();
        fireEvent.click(tab('All 9'));
        fireEvent.change(search(), { target: { value: 'ref-bbb' } });
        expect(screen.getByText('REF-BBBBBB')).toBeInTheDocument();
        expect(screen.queryByText('REF-AAAAAA')).toBeNull();
        // Over a cut window nothing vouches for an "of": the bar says what it shows.
        expect(barCount()).toHaveTextContent('1 request · newest first');
        expect(footer().textContent).toBe('Page 1');
        await clickOlder();
        expect(barCount()).toHaveTextContent('1 of 8');
        fireEvent.change(search(), { target: { value: '' } });
        expect(footer()).toHaveTextContent('8 requests · One page');
    });

    it('a page that fails toasts, keeps every row read before it and the cursor, and offers Older again', async () => {
        saturate(9);
        h.getRequestsPage.mockResolvedValueOnce(page([G, H], true)).mockRejectedValueOnce(new Error('Failed to fetch requests page'));
        renderQueue();
        fireEvent.click(tab('All 9'));
        await clickOlder();
        expect(h.addToast).toHaveBeenCalledTimes(1);
        expect(h.addToast.mock.calls[0][0]).toBe('Older requests did not load');
        expect(h.addToast.mock.calls[0][3]).toMatchObject({ variant: 'error', description: 'Failed to fetch requests page' });
        // Nothing was lost and nothing is stuck.
        expect(screen.getByText('REF-GGGGGG')).toBeInTheDocument();
        expect(screen.getByText('REF-HHHHHH')).toBeInTheDocument();
        expect(footer()).toHaveTextContent('Page 1 · 9 requests');
        expect(pager()).not.toHaveAttribute('aria-busy');
        expect(olderShown()).toBe(true);
        // The retry starts where the failed read did — from the last page's last row, not from the window.
        h.getRequestsPage.mockResolvedValueOnce(page([I], false));
        await clickOlder();
        expect(h.getRequestsPage).toHaveBeenLastCalledWith({ before: H.createdAt, beforeId: 'SR-HHHHHH' }, 50);
        expect(screen.getByText('REF-IIIIII')).toBeInTheDocument();
    });

    it('a window refetch that lands the same boundary keeps the pages; a new boundary drops them and reads again from the new edge', async () => {
        saturate(9);
        h.getRequestsPage.mockResolvedValueOnce(page([G, H], false));
        const view = renderQueue();
        fireEvent.click(tab('All 9'));
        await clickOlder();
        expect(screen.getByText('REF-GGGGGG')).toBeInTheDocument();

        // A realtime refetch: new row array, new _meta OBJECT, the same boundary values.
        h.rows = fixture();
        h.requestsMeta = { cap: 6, returned: 6, saturated: true, oldestIncludedAt: OLDEST_AT, oldestIncludedId: OLDEST_ID };
        rerenderQueue(view);
        expect(screen.getByText('REF-GGGGGG')).toBeInTheDocument();
        expect(screen.getByText('REF-HHHHHH')).toBeInTheDocument();

        // The window moved (a new request pushed F out): the pages were read from an edge that no longer exists.
        const newest = row({ id: 'SR-NEWEST', createdAt: at(-MIN) });
        h.rows = [newest, ...fixture().slice(0, 5)];
        h.requestsMeta = { cap: 6, returned: 6, saturated: true, oldestIncludedAt: at(-3 * 60 * MIN), oldestIncludedId: 'SR-EEEEEE' };
        h.requestCounts = { ...h.requestCounts, all: 10 };
        rerenderQueue(view);
        expect(screen.queryByText('REF-GGGGGG')).toBeNull();
        expect(screen.queryByText('REF-HHHHHH')).toBeNull();
        expect(footer()).toHaveTextContent('Page 1 · 10 requests');
        h.getRequestsPage.mockResolvedValueOnce(page([fixture()[5], G], false));
        await clickOlder();
        expect(h.getRequestsPage).toHaveBeenLastCalledWith({ before: at(-3 * 60 * MIN), beforeId: 'SR-EEEEEE' }, 50);
        expect(screen.getByText('REF-FFFFFF')).toBeInTheDocument();
        expect(screen.getByText('REF-GGGGGG')).toBeInTheDocument();
        expect(footer()).toHaveTextContent('8 requests · One page');
    });

    // Once pages sit under the window, "requests older than <the window's oldest> are not
    // included" is false — the line describes the LOADED set, and vanishes when every row is in.
    it('the provenance line follows the loaded set once a page lands, and stands down with the last page', async () => {
        saturate(12);
        chain([G, H, I, J], true);
        renderQueue();
        fireEvent.click(tab('All 12'));
        expect(document.querySelector('[data-provenance="partial"]')).toHaveTextContent(/Showing the first 6 requests \(ceiling 6\)/);
        await clickOlder();
        const line = document.querySelector('[data-provenance="partial"]');
        expect(line).toHaveTextContent(/Showing 10 of 12 requests/);
        expect(line).not.toHaveTextContent(/ceiling/);
        expect(line).toHaveTextContent(/older than/);
        // On All the footer's Older is the remedy, directly above: no sentence sends the reader there.
        expect(line).not.toHaveTextContent(/load more/i);
        expect(olderShown()).toBe(true);
        h.getRequestsPage.mockResolvedValueOnce(page([K], false));
        await clickOlder();
        expect(document.querySelector('[data-provenance]')).toBeNull();
        expect(footer()).toHaveTextContent('11 requests · One page');
    });

    it('with every row loaded, a search that matches nothing says so plainly — the bounded empty is for a bounded read', async () => {
        saturate(7);
        h.getRequestsPage.mockResolvedValueOnce(page([G], false));
        renderQueue();
        fireEvent.click(tab('All 7'));
        await clickOlder();
        fireEvent.change(search(), { target: { value: 'zzz-no-such-row' } });
        expect(screen.getByText('Nothing matches these filters.')).toBeInTheDocument();
        expect(screen.queryByText(/Nothing found in what we looked at/)).toBeNull();
    });

    it('a page reply with no cursor to continue from is the end, whatever hasMore says', async () => {
        saturate(9);
        h.getRequestsPage.mockResolvedValueOnce({ requests: [G], _meta: { limit: 50, returned: 1, hasMore: true, next: null } });
        renderQueue();
        fireEvent.click(tab('All 9'));
        await clickOlder();
        expect(h.getRequestsPage).toHaveBeenCalledTimes(1);
        expect(screen.getByText('REF-GGGGGG')).toBeInTheDocument();
        expect(olderShown()).toBe(false);
    });

    // A page whose `next` is the very cursor it was asked with cannot advance — every press
    // would re-read the same page. Only a server defect produces one (the keyset is strictly
    // older), so the client treats it as the end rather than trusting `hasMore`.
    it('a page that echoes its own cursor is the end, whatever hasMore says', async () => {
        saturate(9);
        h.getRequestsPage.mockResolvedValue({ requests: [G], _meta: { limit: 50, returned: 1, hasMore: true, next: WINDOW_CURSOR } });
        renderQueue();
        fireEvent.click(tab('All 9'));
        await clickOlder();
        expect(h.getRequestsPage).toHaveBeenCalledTimes(1);
        expect(h.getRequestsPage).toHaveBeenNthCalledWith(1, WINDOW_CURSOR, 50);
        expect(screen.getByText('REF-GGGGGG')).toBeInTheDocument();
        expect(olderShown()).toBe(false);
        expect(footer()).toHaveTextContent('7 requests · One page');
    });
});

// What Older keeps, and when it opens a page: every row a page brings is kept by the pages (even one the screen
// already shows), the page opens only on the list it was pressed for, and a press that finds nothing says so.
describe('Older keeps what it reads and opens only what was asked for', () => {
    it('a row the window holds only by a realtime patch is kept by the pages, so a refetch that drops it from the window loses nothing', async () => {
        saturate(8);
        // A by-id patch landed G (older than the window's edge) in the window before the reader pressed Older.
        h.rows = [...fixture(), G];
        const view = renderQueue();
        fireEvent.click(tab('All 8'));
        h.getRequestsPage.mockResolvedValueOnce(page([G, H], false));
        await clickOlder();
        expect(screen.getByText('REF-HHHHHH')).toBeInTheDocument();
        // A window refetch with the SAME boundary: G is no longer in the window, but the pages read it.
        h.rows = fixture();
        h.requestsMeta = { cap: 6, returned: 6, saturated: true, oldestIncludedAt: OLDEST_AT, oldestIncludedId: OLDEST_ID };
        rerenderQueue(view);
        expect(screen.getByText('REF-GGGGGG')).toBeInTheDocument();
        expect(footer()).toHaveTextContent('8 requests · One page');
    });

    it('on a held page whose window moved, Older keeps the rows the reader already sees, so page 1 onwards loses none', async () => {
        const windowRows = many(25);
        h.rows = windowRows;
        h.requestsMeta = { cap: 25, returned: 25, saturated: true, oldestIncludedAt: windowRows[24].createdAt, oldestIncludedId: windowRows[24].id };
        h.requestCounts = { open: 25, needs_triage: 25, accepted: 0, en_route: 0, queued: 0, closed_today: 0, all: 100 };
        h.getRequestsPage.mockResolvedValueOnce(page(many(25, 25), true));
        const view = renderQueue();
        fireEvent.click(tab('All 100'));
        await clickOlder();
        expect(refs()[0]).toBe('REF-P00025');
        // A full window refetch after someone filed: a new row on top, the window's edge one row newer.
        const fresh = row({ id: 'SR-NEW001', clientId: newbie.id, client: newbie, createdAt: at(0), updatedAt: at(0) });
        h.rows = [fresh, ...windowRows.slice(0, 24)];
        h.requestsMeta = { cap: 25, returned: 25, saturated: true, oldestIncludedAt: windowRows[23].createdAt, oldestIncludedId: windowRows[23].id };
        h.requestCounts = { ...h.requestCounts, all: 101 };
        rerenderQueue(view);
        expect(refs()[0]).toBe('REF-P00025');
        // Older reads again from the new edge.
        h.getRequestsPage.mockResolvedValueOnce(page(many(50, 24), true));
        await clickOlder();
        expect(refs()[0]).toBe('REF-P00050');
        fireEvent.click(within(screen.getByTestId('queue-new')).getByRole('button', { name: 'Back to page 1' }));
        const seen: (string | null)[] = [...refs()];
        await clickOlder();
        seen.push(...refs());
        await clickOlder();
        seen.push(...refs());
        // Nothing was read past and lost.
        expect(seen).toEqual(['REF-NEW001', ...Array.from({ length: 74 }, (_, i) => `REF-P${String(i).padStart(5, '0')}`)]);
    });

    it('a state picked while Older is out stays where the reader put it when the read lands', async () => {
        const windowRows = many(25);
        h.rows = windowRows;
        h.requestsMeta = { cap: 25, returned: 25, saturated: true, oldestIncludedAt: windowRows[24].createdAt, oldestIncludedId: windowRows[24].id };
        h.requestCounts = { open: 25, needs_triage: 25, accepted: 0, en_route: 0, queued: 0, closed_today: 0, all: 60 };
        let land: (v: unknown) => void = () => undefined;
        h.getRequestsPage.mockImplementationOnce(() => new Promise((resolve) => { land = resolve; }));
        renderQueue();
        fireEvent.click(tab('All 60'));
        fireEvent.click(within(pager()).getByRole('button', { name: /Older/ }));
        fireEvent.click(tab('All open 25'));
        await act(async () => { land(page(many(25, 25), true)); });
        expect(tab('All open 25')).toHaveAttribute('aria-selected', 'true');
        expect(document.querySelector('[data-queue-page]')?.getAttribute('data-queue-page')).toBe('1');
        // The rows it read are kept: All now opens its second page with no read.
        fireEvent.click(tab('All 60'));
        await clickOlder();
        expect(h.getRequestsPage).toHaveBeenCalledTimes(1);
        expect(refs()[0]).toBe('REF-P00025');
    });

    it('a press that finds nothing for a narrowed list says so, and the note goes with the filter', async () => {
        saturate(12);
        chain([G, H, I, J, K], true);
        renderQueue();
        fireEvent.click(tab('All 12'));
        fireEvent.change(search(), { target: { value: 'ship down' } });
        expect(refs()).toEqual(['REF-AAAAAA']);
        await clickOlder();
        expect(h.getRequestsPage).toHaveBeenCalledTimes(4);
        expect(screen.getByTestId('older-note')).toHaveTextContent('None of the next 4 older requests match.');
        expect(screen.getByTestId('older-note')).toHaveAttribute('role', 'status');
        fireEvent.change(search(), { target: { value: '' } });
        expect(screen.queryByTestId('older-note')).toBeNull();
    });
});

describe('honest counts over a cut window, and the empty list\'s words', () => {
    it('the state row counts with the search and facets applied while the read is complete', () => {
        renderQueue();
        fireEvent.change(search(), { target: { value: 'fuel' } });
        // B alone says "Fuel please": it is open and queued, nothing else.
        expect(tab('All open 1')).toBeInTheDocument();
        expect(tab('Queued 1')).toBeInTheDocument();
        expect(tab('Needs triage 0')).toBeInTheDocument();
        expect(tab('All 1')).toBeInTheDocument();
    });

    it('over a cut window a narrowed state row and the facets draw no number: the loaded rows cannot count the list', () => {
        saturate(9);
        renderQueue();
        expect(tab('All open 4')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Urgency Any' }));
        expect(within(screen.getByRole('menu', { name: 'Urgency' })).getAllByRole('menuitemradio').map((i) => i.textContent)).toEqual(['Any', 'Critical', 'High', 'Medium', 'Low']);
        fireEvent.click(screen.getByRole('menuitemradio', { name: /^Critical/ }));
        const group = stateTabs();
        expect(within(group).getAllByRole('tab').map((b) => b.textContent?.trim())).toEqual(['All open', 'Needs triage', 'Accepted', 'En route', 'Queued', 'Closed today', 'All']);
        expect(barCount()).toHaveTextContent('1 request · newest first');
    });

    it('an empty state says so in its own words; a narrowed empty list offers its way out in place', () => {
        h.rows = fixture().filter((r) => r.id !== 'SR-CCCCCC');
        renderQueue();
        fireEvent.click(tab('Accepted 0'));
        expect(screen.getByText('No accepted requests right now.')).toBeInTheDocument();
        expect(screen.queryByText(/New requests land here/)).toBeNull();
        fireEvent.click(tab('Queued 1'));
        fireEvent.change(search(), { target: { value: 'zzz-no-such-row' } });
        expect(screen.getByText('Nothing matches these filters.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
        // The search comes off, the state stays, and the reader starts again at the search.
        expect(search()).toHaveValue('');
        expect(tab('Queued 1')).toHaveAttribute('aria-selected', 'true');
        expect(refs()).toEqual(['REF-BBBBBB']);
        expect(document.activeElement).toBe(search());
    });
});

// The count is a SNAPSHOT and the rows are LIVE. The realtime hub grows the window by every
// request other people file — a by-id prepend (DataContext `lwwUpsert`) that relands neither
// `counts` nor `_meta`; those follow only a full `requests` fetch. So the queue never compares a
// live client-side length against the server's count: before any page it compares the two
// numbers ONE fetch returned (`_meta.returned` against `counts.all`); after a page, the server's
// own `hasMore` is the authority. And the footer never states a total below what is loaded.
describe('Older and the total under a window that grows beneath a frozen count', () => {
    /** A request someone else just filed, landed by the realtime by-id patch: prepended, counts untouched. */
    const filed = (id: string, minutesAgo: number): Row => row({ id, clientId: newbie.id, client: newbie, createdAt: at(-minutesAgo * MIN), updatedAt: at(-minutesAgo * MIN) });

    it('pages in, then two requests land under the count: Older stays while the server says more, and the total never reads below the rows', async () => {
        saturate(9);
        chain([G, H, I, J], true);
        const view = renderQueue();
        fireEvent.click(tab('All 9'));
        await clickOlder();
        expect(footer()).toHaveTextContent('Page 1 · 10 requests');
        expect(olderShown()).toBe(true);

        h.rows = [filed('SR-NEW111', 2), filed('SR-NEW222', 1), ...h.rows];
        rerenderQueue(view);
        // Twelve loaded under a count of nine: the footer says twelve, and K is still reachable.
        expect(footer()).toHaveTextContent('Page 1 · 12 requests');
        expect(olderShown()).toBe(true);
        h.getRequestsPage.mockResolvedValueOnce(page([K], false));
        await clickOlder();
        expect(h.getRequestsPage).toHaveBeenLastCalledWith({ before: J.createdAt, beforeId: 'SR-JJJJJJ' }, 50);
        expect(screen.getByText('REF-KKKKKK')).toBeInTheDocument();
        expect(footer()).toHaveTextContent('13 requests · One page');
        expect(olderShown()).toBe(false);
    });

    it('no page yet, the window grows past the count: Older is offered because the window came back short of the count it was fetched with', async () => {
        saturate(7);
        h.getRequestsPage.mockResolvedValueOnce(page([G], false));
        const view = renderQueue();
        fireEvent.click(tab('All 7'));
        expect(footer()).toHaveTextContent('Page 1 · 7 requests');

        h.rows = [filed('SR-NEW111', 2), filed('SR-NEW222', 1), ...h.rows];
        rerenderQueue(view);
        expect(footer()).toHaveTextContent('Page 1 · 8 requests');
        expect(olderShown()).toBe(true);
        await clickOlder();
        expect(h.getRequestsPage).toHaveBeenCalledWith(WINDOW_CURSOR, 50);
        expect(screen.getByText('REF-GGGGGG')).toBeInTheDocument();
        expect(footer()).toHaveTextContent('9 requests · One page');
        expect(olderShown()).toBe(false);
    });

    it('every page in, then one request lands: the total follows the rows and the line stays silent', async () => {
        saturate(7);
        h.getRequestsPage.mockResolvedValueOnce(page([G], false));
        const view = renderQueue();
        fireEvent.click(tab('All 7'));
        await clickOlder();
        expect(footer()).toHaveTextContent('7 requests · One page');

        h.rows = [filed('SR-NEW111', 1), ...h.rows];
        rerenderQueue(view);
        expect(footer()).toHaveTextContent('8 requests · One page');
        expect(olderShown()).toBe(false);
        expect(document.querySelector('[data-provenance]')).toBeNull();
        expect(screen.getByText('REF-NEW111')).toBeInTheDocument();
    });

    // The by-id patch PREPENDS a row the window does not hold — and once pages sit under the
    // window, every paged row is such a row. Dedupe keeps it to one; the merge sorts the list into
    // the server's own order (created_at desc, id desc), so the touched row keeps its place.
    it('a paged row someone touches lands at the top of the window and is put back in its chronological place, the fresh copy winning', async () => {
        saturate(9);
        h.getRequestsPage.mockResolvedValueOnce(page([G, H], false));
        const view = renderQueue();
        fireEvent.click(tab('All 9'));
        await clickOlder();
        expect(before(rowOf('REF-FFFFFF'), rowOf('REF-GGGGGG')) && before(rowOf('REF-GGGGGG'), rowOf('REF-HHHHHH'))).toBe(true);

        h.rows = [{ ...G, location: 'Yela', updatedAt: at(0) }, ...fixture()];
        rerenderQueue(view);
        expect(screen.getAllByText('REF-GGGGGG')).toHaveLength(1);
        const g = rowOf('REF-GGGGGG');
        expect(g).toHaveTextContent('Yela');
        expect(before(rowOf('REF-FFFFFF'), g)).toBe(true);
        expect(before(g, rowOf('REF-HHHHHH'))).toBe(true);
        // The list as a whole reads newest first: B (10 min) at the top, H (50 h) at the bottom.
        expect(refs()).toEqual(['REF-BBBBBB', 'REF-CCCCCC', 'REF-DDDDDD', 'REF-AAAAAA', 'REF-EEEEEE', 'REF-FFFFFF', 'REF-GGGGGG', 'REF-HHHHHH']);
        expect(footer()).toHaveTextContent('8 requests · One page');
    });

    it('the window itself is read in the server\'s order: a same-stamp pair breaks the tie on id, descending', () => {
        const stamp = at(-30 * MIN);
        h.rows = [...fixture(), row({ id: 'SR-CCCCCA', createdAt: stamp }), row({ id: 'SR-CCCCCZ', createdAt: stamp })];
        renderQueue();
        fireEvent.click(tab('All 8'));
        const all = refs();
        expect(all.indexOf('REF-CCCCCZ')).toBeLessThan(all.indexOf('REF-CCCCCC'));
        expect(all.indexOf('REF-CCCCCC')).toBeLessThan(all.indexOf('REF-CCCCCA'));
        expect(all[0]).toBe('REF-BBBBBB');
        expect(all[all.length - 1]).toBe('REF-FFFFFF');
    });
});


describe('QUEUED is a facet of FILED', () => {
    it('a queued row sits in All open and Queued and never in Needs triage', () => {
        renderQueue();
        expect(screen.getByText('REF-BBBBBB')).toBeInTheDocument();
        expect(screen.getByText('REF-AAAAAA')).toBeInTheDocument();

        fireEvent.click(tab('Needs triage 1'));
        expect(screen.getByText('REF-AAAAAA')).toBeInTheDocument();
        expect(screen.queryByText('REF-BBBBBB')).toBeNull();
        expect(footer()).toHaveTextContent('1 request · One page');

        fireEvent.click(tab('Queued 1'));
        expect(screen.getByText('REF-BBBBBB')).toBeInTheDocument();
        expect(screen.queryByText('REF-AAAAAA')).toBeNull();
    });

    it('the queued row wears the word Queued and its expanded region carries the reason', () => {
        renderQueue();
        expect(within(rowOf('REF-BBBBBB')).getByText('Queued')).toBeInTheDocument();
        expand('REF-BBBBBB');
        expect(region()).toHaveTextContent('Queued · no units were on duty when this arrived');
    });

    it('a filed row with no reason carries no queued line', () => {
        renderQueue();
        expand('REF-AAAAAA');
        expect(region()).not.toHaveTextContent(/Queued —/);
    });
});

describe('the expanded region', () => {
    it('shows what the client said, verbatim, in place under the row', () => {
        renderQueue();
        expect(screen.queryByText(/what they said/i)).toBeNull();
        expand('REF-AAAAAA');
        const r = region();
        expect(r).toHaveTextContent(/what they said/i);
        // Double space and the dash preserved — nothing trimmed or rewritten (3d). Raw textContent,
        // because testing-library's default matcher would collapse the very whitespace under test.
        const said = within(r).getByText((_, el) => el?.tagName === 'P' && el.textContent === 'Ship down.  Two aboard — please hurry.');
        expect(said).toBeInTheDocument();
        expect(r).toHaveTextContent(/last movement/i);
        expect(r).toHaveTextContent('Ghost Light');
    });

    it('clicking the row itself toggles the region', () => {
        renderQueue();
        fireEvent.click(rowOf('REF-CCCCCC'));
        expect(region()).toHaveTextContent('Stranded near the outpost.');
        fireEvent.click(rowOf('REF-CCCCCC'));
        expect(region()).toBeNull();
    });

    // The canvas's two columns: what they said + the four actions on the left; LAST MOVEMENT as
    // "text · when" lines and the caution box on the right.
    it('reads LAST MOVEMENT as "who did what · when", with the waiting line under a row nobody has taken', () => {
        renderQueue();
        expand('REF-AAAAAA');
        const r = region();
        const items = within(r).getAllByRole('listitem').map((li) => li.textContent);
        expect(items).toEqual(['Ghost Light filed the request · 1h 10m ago', 'Nobody has triaged it · still waiting']);
        // The actions follow the brief, Open request first.
        const said = within(r).getByText(/what they said/i);
        const open = within(r).getByRole('button', { name: 'Open request' });
        const accept = within(r).getByRole('button', { name: 'Accept' });
        expect(before(said, open) && before(open, accept)).toBe(true);
        expect(before(accept, within(r).getByText(/last movement/i))).toBe(true);
    });

    it('a queued row\'s waiting line is the stored reason, and a taken row has no waiting line', () => {
        renderQueue();
        // B carries no history in the fixture: the first line says so, the second is the reason.
        expand('REF-BBBBBB');
        expect(within(region()).getAllByRole('listitem').map((li) => li.textContent))
            .toEqual(['No movement recorded.', 'Queued · no units were on duty when this arrived · still waiting']);
        expand('REF-CCCCCC');
        const items = within(region()).getAllByRole('listitem').map((li) => li.textContent);
        expect(items).toHaveLength(1);
        expect(items[0]).toBe('No movement recorded.');
    });

    // A note is filed at the CURRENT status (lib/db/requests addRequestNote), so the newest
    // history row is not the last movement. The who, the verb and the when all come from the
    // newest row whose status differs from the row before it — never from the note.
    it('LAST MOVEMENT is the newest movement, not the newest note: a note after the accept does not rename or re-time it', () => {
        const dee = { id: 31, name: 'Dispatcher Dee', rsiHandle: 'dee', reputation: 70, avatarUrl: '' };
        h.rows = [...fixture(), row({ id: 'SR-NOTEDD', status: 'Accepted', createdAt: at(-40 * MIN), acceptedAt: at(-35 * MIN), leadResponderId: pilot.id, leadResponder: pilot, assignedMembers: [pilot], assignedMemberIds: [pilot.id], statusHistory: [
            // Arrives out of order on purpose: the order the slice arrives in is not a contract.
            { status: 'Accepted', updatedAt: at(-2 * MIN), updatedBy: dee, note: 'Crew is fuelling.', clientVisible: false },
            { status: 'Submitted', updatedAt: at(-40 * MIN), updatedBy: ghost, clientVisible: true },
            { status: 'Accepted', updatedAt: at(-35 * MIN), updatedBy: pilot, clientVisible: true },
        ] })];
        renderQueue();
        expand('REF-NOTEDD');
        const items = within(region()).getAllByRole('listitem').map((li) => li.textContent);
        expect(items).toEqual(['Pilot One accepted it · 35m ago']);
        expect(region()).not.toHaveTextContent('Dispatcher Dee');
        expect(region()).not.toHaveTextContent('2m ago');
    });

    // The canvas draws Accept ok-outlined — the affirming secondary — so it never reads as one
    // more ghost beside Triage and Dispatch.
    it('Accept is the ok variant; Triage and Dispatch stay ghosts', () => {
        renderQueue();
        expand('REF-AAAAAA');
        const r = region();
        const accept = within(r).getByRole('button', { name: 'Accept' });
        expect(accept.className).toMatch(/\btext-ok\b/);
        expect(accept.className).toMatch(/\bborder-ok\//);
        for (const name of ['Triage', 'Dispatch']) {
            const b = within(r).getByRole('button', { name });
            expect(b.className).not.toMatch(/\btext-ok\b/);
            expect(b.className).toMatch(/\bbg-ghost\b/);
        }
    });

    it('a movement to a stop with no verb of its own reads "moved it to" + the registry word', () => {
        h.rows = [...fixture(), row({ id: 'SR-GGGGGG', status: 'In-Progress', createdAt: at(-40 * MIN), acceptedAt: at(-35 * MIN), statusHistory: [
            { status: 'Accepted', updatedAt: at(-35 * MIN), updatedBy: pilot, clientVisible: true },
            { status: 'In-Progress', updatedAt: at(-5 * MIN), updatedBy: pilot, clientVisible: true },
        ] })];
        renderQueue();
        expand('REF-GGGGGG');
        const item = within(region()).getAllByRole('listitem')[0];
        // The word is the kit's dot chip (its "●" sits in the text), never the stored "In-Progress".
        expect(item).toHaveTextContent(/^Pilot One moved it to .?En route · 5m ago$/);
        expect(item.querySelector('[data-status="En route"]')).not.toBeNull();
        expect(item).not.toHaveTextContent('In-Progress');
    });

    it('the caution is a risk box (an alert) in the region, not a bare line', () => {
        renderQueue();
        expand('REF-AAAAAA');
        const alert = within(region()).getByRole('alert');
        expect(alert).toHaveTextContent('Intelligence has this client at HOSTILE');
        // The word is a block in a report's picture.
        expect(alert.closest('[data-capture="classified"]')).not.toBeNull();
        expand('REF-BBBBBB');
        expect(within(region()).queryByRole('alert')).toBeNull();
    });
});

describe('the words are the registry\'s', () => {
    it('renders only registered words and never the stored enum values', () => {
        renderQueue();
        fireEvent.click(tab('Closed today 1'));
        const words = chipWords();
        expect(words.length).toBeGreaterThan(0);
        for (const w of words) expect(REGISTERED.has(w)).toBe(true);
        expect(screen.queryByText('Submitted')).toBeNull();
        expect(screen.queryByText('In-Progress')).toBeNull();
        expect(screen.queryByText('Success')).toBeNull();
        expect(within(rowOf('REF-EEEEEE')).getByText('Completed')).toBeInTheDocument();
    });

    it('the active rows read Needs triage / Queued / Accepted / En route', () => {
        renderQueue();
        expect(within(rowOf('REF-AAAAAA')).getByText('Needs triage')).toBeInTheDocument();
        expect(within(rowOf('REF-BBBBBB')).getByText('Queued')).toBeInTheDocument();
        expect(within(rowOf('REF-CCCCCC')).getByText('Accepted')).toBeInTheDocument();
        expect(within(rowOf('REF-DDDDDD')).getByText('En route')).toBeInTheDocument();
    });
});

describe('the client cell', () => {
    it('carries the reputation band beside the handle and no VIP chip', () => {
        renderQueue();
        expect(screen.queryByText(/VIP/)).toBeNull();
        // ghost has a completed request in the slice (E) → a band; newbie has none yet → NEW with a dash.
        expect(within(rowOf('REF-AAAAAA')).getByText('NEUTRAL · 58')).toBeInTheDocument();
        expect(within(rowOf('REF-BBBBBB')).getByText('NEW')).toBeInTheDocument();
        expect(within(rowOf('REF-AAAAAA')).getByText('@ghost')).toBeInTheDocument();
    });

    // A returning client whose closes fell out of the window is not NEW when the server says so
    // (`clientHasHistory`, exact over the org's every request). A row the server could not tell (null) that
    // the loaded slice cannot vouch for draws NO band; one the slice vouches for keeps its band.
    it('reads the server\'s clientHasHistory: true is the band whatever the slice holds; null with nothing in the slice draws no band', () => {
        h.rows = fixture().map((r) => (r.id === 'SR-BBBBBB' ? { ...r, clientHasHistory: true } : r.clientId === newbie.id ? { ...r, clientHasHistory: null } : r));
        renderQueue();
        expect(within(rowOf('REF-BBBBBB')).getByText('NEUTRAL · 50')).toBeInTheDocument();
        expect(within(rowOf('REF-BBBBBB')).queryByText('NEW')).toBeNull();
        // The same client's other row, which the server could not tell, and no other close in the slice: no band, not NEW.
        expect(within(rowOf('REF-CCCCCC')).queryByText('NEW')).toBeNull();
        expect(rowOf('REF-CCCCCC').querySelector('[data-band]')).toBeNull();
    });

    it('a row the server could not tell keeps its band when the loaded slice holds another close for the client', () => {
        h.rows = fixture().map((r) => (r.id === 'SR-AAAAAA' ? { ...r, clientHasHistory: null } : r));
        renderQueue();
        // E (ghost, completed today) is in the slice: the band stands on it.
        expect(within(rowOf('REF-AAAAAA')).getByText('NEUTRAL · 58')).toBeInTheDocument();
    });

    // Fold 3: the server sends a client's score only for a filer on the Client role. A member who
    // files a request arrives with no score, and gets no band — not "POOR · 0" (reputationBand of
    // nothing) and not "NEW · —".
    it('a client with no score on the wire (a member who filed) gets no band', () => {
        const teammate = { id: 11, name: 'Team Mate', rsiHandle: 'teammate', avatarUrl: '' };
        h.rows = [
            ...fixture(),
            row({ id: 'SR-MEMBER', clientId: teammate.id, client: teammate, status: 'Submitted', createdAt: at(-5 * MIN) }),
        ];
        renderQueue();
        const r = rowOf('REF-MEMBER');
        expect(within(r).getByText('@teammate'), 'vacuity: the handle rendered').toBeInTheDocument();
        expect(r.querySelector('[data-band]')).toBeNull();
        expect(within(r).queryByText(/POOR|NEUTRAL|GOOD|TRUSTED|NEW ·/)).toBeNull();
        // …while a Client's row keeps its band beside it.
        expect(rowOf('REF-AAAAAA').querySelector('[data-band]')).not.toBeNull();
    });

    // Fold 3 review. A linked account speaks for itself: once deleted, its row reads its name, never
    // the handle typed when a walk-in was logged and never "Ad-hoc client" (which says nobody had an
    // account). The typed handle shows only on a request with no account behind it.
    it('a deleted account reads "Deleted User", never its typed handle or "Ad-hoc client"; a walk-in keeps its handle', () => {
        const gone = { id: 12, name: 'Deleted User', rsiHandle: '', avatarUrl: '' };
        h.rows = [
            ...fixture(),
            row({ id: 'SR-GONE01', clientId: gone.id, client: gone, unregisteredClientRsiHandle: 'vex', status: 'Submitted', createdAt: at(-5 * MIN) }),
            row({ id: 'SR-GONE02', clientId: gone.id, client: gone, status: 'Submitted', createdAt: at(-6 * MIN) }),
            row({ id: 'SR-WALKIN', clientId: null, client: null, unregisteredClientRsiHandle: 'walker', status: 'Submitted', createdAt: at(-7 * MIN) }),
        ];
        renderQueue();
        for (const ref of ['REF-GONE01', 'REF-GONE02']) {
            const r = rowOf(ref);
            expect(within(r).getByText('Deleted User')).toBeInTheDocument();
            expect(r).not.toHaveTextContent('@vex');
            expect(r).not.toHaveTextContent('Ad-hoc client');
        }
        expect(within(rowOf('REF-WALKIN')).getByText('@walker')).toBeInTheDocument();
        // A search finds what a row shows, not the handle typed at filing.
        fireEvent.change(search(), { target: { value: 'vex' } });
        expect(screen.queryByText('REF-GONE01')).toBeNull();
        fireEvent.change(search(), { target: { value: 'deleted user' } });
        expect(screen.getByText('REF-GONE01')).toBeInTheDocument();
    });

    // The mark is the server's per-row word, never a client-side join of retired slices.
    it('marks a client by the server\'s word on the row (WATCH or worse), naming the word and never a body', () => {
        renderQueue();
        expect(rowOf('REF-AAAAAA').querySelector('[data-assessment="hostile"]')).toHaveTextContent('Hostile');
        expect(rowOf('REF-BBBBBB').querySelector('[data-assessment]')).toBeNull();
        expand('REF-AAAAAA');
        expect(region()).toHaveTextContent('Intelligence has this client at HOSTILE');
    });

    it('marks nothing below WATCH, and says "Not checked" for a check that did not run (never left to read as clean)', () => {
        h.rows = fixture().map((r) => (r.id === 'SR-AAAAAA' ? { ...r, assessment: 'clear' } : r.id === 'SR-BBBBBB' ? { ...r, assessment: 'not_checked' } : r));
        renderQueue();
        expect(rowOf('REF-AAAAAA').querySelector('[data-assessment]')).toBeNull();
        expect(rowOf('REF-BBBBBB').querySelector('[data-assessment="not_checked"]')).toHaveTextContent('Not checked');
        expand('REF-BBBBBB');
        expect(within(region()).queryByRole('alert')).toBeNull();
        // Not checked is a facet choice only when some row reads it.
        fireEvent.click(screen.getByRole('button', { name: 'Assessment Any' }));
        expect(within(screen.getByRole('menu', { name: 'Assessment' })).getAllByRole('menuitemradio').map((i) => i.textContent)).toEqual(['Any4', 'Hostile0', 'Caution0', 'Watch0', 'Not checked1']);
    });

    it('withholds the mark from a viewer without intel:view even when the row carries a word', () => {
        h.permissions = ['request:triage', 'request:accept', 'request:dispatch'];
        renderQueue();
        expect(rowOf('REF-AAAAAA').querySelector('[data-assessment]')).toBeNull();
        // The Assessment facet is drawn only for a viewer the server sends words to (intel:view).
        expect(screen.queryByRole('button', { name: /^Assessment / })).toBeNull();
        expect(screen.getByRole('button', { name: 'Urgency Any' })).toBeInTheDocument();
        expand('REF-AAAAAA');
        expect(region()).not.toHaveTextContent(/Intelligence has this client/);
    });

    it('a word under the Assessment facet narrows the list to clients the server marks with it, counted', () => {
        renderQueue();
        fireEvent.click(screen.getByRole('button', { name: 'Assessment Any' }));
        expect(within(screen.getByRole('menu', { name: 'Assessment' })).getAllByRole('menuitemradio').map((i) => i.textContent)).toEqual(['Any4', 'Hostile1', 'Caution0', 'Watch0']);
        fireEvent.click(screen.getByRole('menuitemradio', { name: /^Hostile/ }));
        expect(screen.getByRole('button', { name: 'Assessment Hostile' })).toBeInTheDocument();
        expect(screen.getByText('REF-AAAAAA')).toBeInTheDocument();
        expect(screen.queryByText('REF-BBBBBB')).toBeNull();
        expect(screen.queryByText('REF-CCCCCC')).toBeNull();
    });
});

describe('pickup and age', () => {
    it('reads over-pickup for a Critical row filed past its target and a fixed number once accepted', () => {
        renderQueue();
        const pickupCell = (ref: string) => within(rowOf(ref)).getAllByRole('cell')[7];
        expect(pickupCell('REF-AAAAAA')).toHaveTextContent('+10m over pickup');
        expect(within(pickupCell('REF-AAAAAA')).getByText('+10m over pickup').className).toMatch(/\btext-alert\b/);
        // C: accepted after 10 → the pickup is the number 10m, and it stays that way.
        expect(pickupCell('REF-CCCCCC').textContent).toBe('10m');
        act(() => { vi.advanceTimersByTime(30 * MIN); });
        expect(pickupCell('REF-CCCCCC').textContent).toBe('10m');
        expect(pickupCell('REF-AAAAAA')).toHaveTextContent('+40m over pickup');
        // A closed request nobody accepted has no pickup: a dim dot, never a number.
        fireEvent.click(tab('All 6'));
        expect(pickupCell('REF-FFFFFF').textContent).toBe('·');
    });

    // The canvas's CREW cell is the lead's initials disc (named for assistive tech) and "+N" /
    // "unassigned" in mono beside it — not the lead's name, which the 96px track cannot seat.
    it('crew reads the lead as an initials disc named for them, or a dash, with unassigned / +N in mono', () => {
        h.rows = [...fixture(), row({ id: 'SR-HHHHHH', status: 'Accepted', createdAt: at(-30 * MIN), acceptedAt: at(-20 * MIN), leadResponderId: pilot.id, leadResponder: pilot, assignedMembers: [pilot, ghost, newbie], assignedMemberIds: [pilot.id, ghost.id, newbie.id] })];
        renderQueue();
        const c = rowOf('REF-CCCCCC');
        expect(within(c).getByRole('img', { name: 'Pilot One' })).toHaveTextContent('PO');
        expect(within(c).queryByText('Pilot One')).toBeNull();
        expect(within(c).queryByText(/^\+\d+$/)).toBeNull();
        expect(within(rowOf('REF-AAAAAA')).getByText('unassigned')).toBeInTheDocument();
        expect(within(rowOf('REF-AAAAAA')).queryByRole('img')).toBeNull();
        expect(within(rowOf('REF-HHHHHH')).getByText('+2')).toBeInTheDocument();
    });
});

describe('the buttons follow their gates', () => {
    it('offers Accept / Triage / Dispatch on a filed row for a viewer holding each perm', () => {
        renderQueue();
        expand('REF-AAAAAA');
        const r = region();
        expect(within(r).getByRole('button', { name: 'Open request' })).toBeInTheDocument();
        expect(within(r).getByRole('button', { name: 'Accept' })).toBeInTheDocument();
        expect(within(r).getByRole('button', { name: 'Triage' })).toBeInTheDocument();
        expect(within(r).getByRole('button', { name: 'Dispatch' })).toBeInTheDocument();

        fireEvent.click(within(r).getByRole('button', { name: 'Dispatch' }));
        expect(openDispatchModal).toHaveBeenCalledWith(expect.objectContaining({ id: 'SR-AAAAAA' }));
        fireEvent.click(within(r).getByRole('button', { name: 'Triage' }));
        expect(openTriageModal).toHaveBeenCalledWith(expect.objectContaining({ id: 'SR-AAAAAA' }));
        fireEvent.click(within(r).getByRole('button', { name: 'Open request' }));
        expect(h.viewRequestDetails).toHaveBeenCalledWith(expect.objectContaining({ id: 'SR-AAAAAA' }));
    });

    it("Triage and Dispatch on a row start their dialog's code when about to be pressed", () => {
        const started = watchDialogCode();
        renderQueue();
        expand('REF-AAAAAA');
        fireEvent.pointerDown(within(region()).getByRole('button', { name: 'Triage' }));
        fireEvent.focus(within(region()).getByRole('button', { name: 'Dispatch' }));
        expect(started).toEqual(['triage', 'dispatch']);
    });

    // The context rolls a refused Accept back and rethrows; this surface is the one caller with
    // nothing above it to catch, so the member is told here — never an unhandled rejection and a
    // row that silently snaps to whoever got there first.
    it('a refused Accept toasts the reason and does not open the request', async () => {
        h.acceptRequest.mockRejectedValueOnce(new Error('Someone has already taken this request.'));
        renderQueue();
        expand('REF-AAAAAA');
        await act(async () => {
            fireEvent.click(within(region()).getByRole('button', { name: 'Accept' }));
        });
        expect(h.addToast).toHaveBeenCalledTimes(1);
        expect(h.addToast.mock.calls[0][0]).toBe('The request was not accepted');
        expect(h.addToast.mock.calls[0][3]).toMatchObject({ variant: 'error', description: 'Someone has already taken this request.' });
        expect(h.viewRequestDetails).not.toHaveBeenCalled();
    });

    it('Accept calls the context with the request and the viewer, then opens the request', async () => {
        renderQueue();
        expand('REF-AAAAAA');
        await act(async () => {
            fireEvent.click(within(region()).getByRole('button', { name: 'Accept' }));
        });
        expect(h.acceptRequest).toHaveBeenCalledWith('SR-AAAAAA', 5);
        expect(h.viewRequestDetails).toHaveBeenCalledWith(expect.objectContaining({ id: 'SR-AAAAAA' }));
    });

    it('hides each button the viewer lacks the perm for (never greys it)', () => {
        h.permissions = ['request:accept'];
        renderQueue();
        expand('REF-AAAAAA');
        const r = region();
        expect(within(r).getByRole('button', { name: 'Accept' })).toBeInTheDocument();
        expect(within(r).queryByRole('button', { name: 'Triage' })).toBeNull();
        expect(within(r).queryByRole('button', { name: 'Dispatch' })).toBeNull();
        expect(document.querySelector('button[disabled]')).toBeNull();
    });

    // A re-triage (a new urgency) is admitted by the ladder and offered by the detail, so the
    // queue offers it too; Accept and Dispatch stay open on a TRIAGED row as before.
    it('keeps Triage (and Accept, Dispatch) on a TRIAGED row — a re-triage is reachable from the queue', () => {
        h.rows = [...fixture(), row({ id: 'SR-TTTTTT', status: 'Triaged', urgency: 'Low', createdAt: at(-5 * MIN), triagedAt: at(-2 * MIN) })];
        renderQueue();
        expand('REF-TTTTTT');
        const r = region();
        expect(within(r).getByRole('button', { name: 'Triage' })).toBeInTheDocument();
        expect(within(r).getByRole('button', { name: 'Accept' })).toBeInTheDocument();
        expect(within(r).getByRole('button', { name: 'Dispatch' })).toBeInTheDocument();
    });

    it('offers none of the three once a crew holds the request (Triage only while filed)', () => {
        renderQueue();
        expand('REF-CCCCCC');
        const r = region();
        expect(within(r).getByRole('button', { name: 'Open request' })).toBeInTheDocument();
        expect(within(r).queryByRole('button', { name: 'Accept' })).toBeNull();
        expect(within(r).queryByRole('button', { name: 'Triage' })).toBeNull();
        expect(within(r).queryByRole('button', { name: 'Dispatch' })).toBeNull();
    });

    it('keeps the header actions on their gates', () => {
        h.permissions = ['request:create'];
        renderQueue();
        expect(screen.getByRole('button', { name: /New request/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Log ad-hoc/ })).toBeNull();
    });
});

describe('search and filters', () => {
    it('searches handle, ref, location and description', () => {
        renderQueue();
        const box = search();
        fireEvent.change(box, { target: { value: 'ref-bbb' } });
        expect(screen.getByText('REF-BBBBBB')).toBeInTheDocument();
        expect(screen.queryByText('REF-AAAAAA')).toBeNull();
        fireEvent.change(box, { target: { value: 'hurry' } });
        expect(screen.getByText('REF-AAAAAA')).toBeInTheDocument();
        expect(screen.queryByText('REF-BBBBBB')).toBeNull();
        fireEvent.change(box, { target: { value: 'newbie' } });
        expect(screen.getByText('REF-BBBBBB')).toBeInTheDocument();
        expect(screen.queryByText('REF-AAAAAA')).toBeNull();
        fireEvent.change(box, { target: { value: 'daymar' } });
        expect(refs()).toHaveLength(4);
    });

    it('narrows by urgency, and the bar counts what is left of the state', () => {
        renderQueue();
        pick('Urgency', /^Critical/);
        expect(screen.getByText('REF-AAAAAA')).toBeInTheDocument();
        expect(screen.queryByText('REF-BBBBBB')).toBeNull();
        expect(barCount()).toHaveTextContent('1 of 4');
        expect(footer()).toHaveTextContent('1 request · One page');
    });
});

describe('a viewer without board perms', () => {
    it('holds one list, My requests, over their rows, and none of the dispatcher chrome', () => {
        h.permissions = ['request:create', 'request:cancel', 'request:rate'];
        h.currentUser = { id: 9, name: 'Ghost Light', role: 'Client' };
        h.rows = fixture().filter((r) => r.clientId === 9);
        renderQueue();
        expect(document.querySelector('[data-module-here]')).toHaveTextContent('My requests');
        expect(screen.queryByRole('tablist', { name: 'Filter requests by state' })).toBeNull();
        expect(screen.queryByRole('tab', { name: /All open/ })).toBeNull();
        expect(screen.queryByTestId('queue-headline')).toBeNull();
        expect(screen.queryByRole('button', { name: /^Urgency / })).toBeNull();
        expect(screen.getByText('REF-AAAAAA')).toBeInTheDocument();
        // Their own row carries no word and no band about themselves.
        expect(rowOf('REF-AAAAAA').querySelector('[data-assessment]')).toBeNull();
        expect(within(rowOf('REF-AAAAAA')).queryByText(/NEUTRAL/)).toBeNull();
        expand('REF-AAAAAA');
        expect(region()).not.toHaveTextContent(/Intelligence has this client/);
        expect(within(region()).queryByRole('button', { name: 'Accept' })).toBeNull();
        // Their one list is their all: the footer says its size, complete, with nothing older to read.
        expect(footer()).toHaveTextContent('3 requests · One page');
        expect(olderShown()).toBe(false);
    });

    it('My requests IS their all: the total is the server\'s `all` under their scope when capped, and Older reads their older rows in', async () => {
        h.permissions = ['request:create', 'request:cancel', 'request:rate'];
        h.currentUser = { id: 9, name: 'Ghost Light', role: 'Client' };
        h.rows = fixture().filter((r) => r.clientId === 9);
        h.requestsMeta = { cap: 3, returned: 3, saturated: true, oldestIncludedAt: OLDEST_AT, oldestIncludedId: OLDEST_ID };
        h.requestCounts = { open: 1, needs_triage: 1, accepted: 0, en_route: 0, queued: 0, closed_today: 1, all: 5 };
        h.getRequestsPage.mockResolvedValueOnce(page([G, H], false));
        renderQueue();
        expect(footer()).toHaveTextContent('Page 1 · 5 requests');
        await clickOlder();
        expect(h.getRequestsPage).toHaveBeenCalledWith(WINDOW_CURSOR, 50);
        expect(screen.getByText('REF-GGGGGG')).toBeInTheDocument();
        expect(footer()).toHaveTextContent('5 requests · One page');
        expect(olderShown()).toBe(false);
    });

    // lib/db.ts getRequestsState: a row-scoped viewer's window is `saturated` when their own
    // responder list hit ITS cap, even though the window itself came back short of the request
    // cap. The line must still show — with no ceiling it never reached — and an empty search over
    // it is the bounded empty. (A `limit` of the cap made the kit read 3 < 200 as complete.)
    it('a window saturated by their responder scope below the cap still states the bound, with no ceiling', () => {
        h.permissions = ['request:create', 'request:cancel', 'request:rate'];
        h.currentUser = { id: 9, name: 'Ghost Light', role: 'Client' };
        h.rows = fixture().filter((r) => r.clientId === 9);
        h.requestsMeta = { cap: 200, returned: 3, saturated: true, oldestIncludedAt: OLDEST_AT, oldestIncludedId: OLDEST_ID };
        renderQueue();
        const line = document.querySelector('[data-provenance="partial"]');
        expect(line).not.toBeNull();
        expect(line).toHaveTextContent(/Showing the first 3 requests\./);
        expect(line).toHaveTextContent(/older than/);
        expect(line).not.toHaveTextContent(/ceiling/);
        fireEvent.change(search(), { target: { value: 'zzz-no-such-row' } });
        expect(screen.getByText(/Nothing found in what we looked at/)).toBeInTheDocument();
        expect(screen.queryByText('Nothing matches these filters.')).toBeNull();
    });
});

describe('relative times take the surface\'s `now`', () => {
    // The queue keeps one ticking `now` for every timed cell; the helpers the sibling surfaces
    // call must read the SAME tick, never the wall clock mid-render (react-hooks/purity cannot
    // see through a helper). The wall clock is only the default for a caller with no tick.
    it('timeAgo / timeAgoShort read the given now, and fall back to the wall clock without one', () => {
        const filed = at(-35 * MIN);
        expect(timeAgo(filed, NOW)).toBe('35m ago');
        expect(timeAgoShort(filed, NOW)).toBe('35m');
        // A tick an hour later reads the same row differently — the clock is the caller's.
        expect(timeAgo(filed, NOW + 60 * MIN)).toBe('2h ago');
        expect(timeAgoShort(filed, NOW + 60 * MIN)).toBe('2h');
        // Under the fake timers the wall clock IS `NOW`, so the default agrees with the explicit tick.
        expect(timeAgo(filed)).toBe('35m ago');
        expect(timeAgoShort(filed)).toBe('35m');
    });
});

describe('partner priority', () => {
    it('an open request the server marks Partner priority leads the list with its chip; a closed one keeps its place in time', () => {
        h.rows = fixture().map((r) => (r.id === 'SR-DDDDDD' || r.id === 'SR-EEEEEE' ? { ...r, partnerPriority: true } : r));
        renderQueue();
        expect(refs()).toEqual(['REF-DDDDDD', 'REF-BBBBBB', 'REF-CCCCCC', 'REF-AAAAAA']);
        expect(within(rowOf('REF-DDDDDD')).getByText('Partner · priority')).toHaveAttribute('data-partner-priority');
        expect(rowOf('REF-BBBBBB').querySelector('[data-partner-priority]')).toBeNull();
        fireEvent.click(tab('All 6'));
        expect(refs()).toEqual(['REF-DDDDDD', 'REF-BBBBBB', 'REF-CCCCCC', 'REF-AAAAAA', 'REF-EEEEEE', 'REF-FFFFFF']);
        expect(within(rowOf('REF-EEEEEE')).getByText('Partner · priority')).toBeTruthy();
    });

    it('without the mark from the server the list is the server order and no row is chipped', () => {
        renderQueue();
        expect(refs()).toEqual(['REF-BBBBBB', 'REF-CCCCCC', 'REF-DDDDDD', 'REF-AAAAAA']);
        expect(document.querySelectorAll('[data-partner-priority]')).toHaveLength(0);
    });
});
