import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup, waitFor } from '@testing-library/react';
import { SKELETON_DELAY_MS } from '../components/shared/ui/surface/useShownAfter';

// =============================================================================
// v16 Events EB: Operations › Events, through the app's own routing (tests/helpers/eventsHarness.tsx).
//   - read lazily: nothing until the tab is open, nothing once it is left;
//   - Upcoming, Past and Cancelled as the FilterBar's quick row, each its own read; the server's cursor through the Pager;
//   - rows of date, title, place, who for and my answer, each opening that event's page;
//   - "From allies": the org, the title, the time and the place, and nothing that opens or answers; unread says so;
//   - a failed list says so with Try again, never "Nothing coming up."; a signal re-reads page 1 in place.
//   - New event only for operations:create.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(['operations:view']),
    reads: [] as string[],
    answer: (_subset: string): unknown => null,
    fail: new Set<string>(),
    rpc: vi.fn(),
    toast: vi.fn(),
    fmt: Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Kael', organizationId: 'org-1', roleId: 2 }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, units: [{ id: 3, name: 'Wolf Pack' }], orgMeta: { features: { operations: { enabled: true } }, clientRoleId: 9 } }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: vi.fn() }) }));
vi.mock('../components/views/operations/centre/OperationsCentre', () => ({ default: () => <p data-testid="board">The board</p> }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: vi.fn(async (subset: string) => {
            h.reads.push(subset);
            if ([...h.fail].some((f) => subset.startsWith(f))) throw Object.assign(new Error('Failed'), { status: 500 });
            return h.answer(subset);
        }),
    },
}));

const { EventsHarness } = await import('./helpers/eventsHarness');
const { evRow, evList, evDetail, EV_A, EV_B } = await import('./helpers/eventsFixtures');
type Handle = Parameters<typeof EventsHarness>[0]['handle'];

const eventsReads = () => h.reads.filter((r) => r.startsWith('events&'));

function mount(start: Parameters<typeof EventsHarness>[0]['start'] = (n) => n.openOperations('events')) {
    const handle: Handle = { current: null };
    render(<EventsHarness handle={handle} start={start} />);
    return handle;
}

beforeEach(() => {
    try { sessionStorage.clear(); } catch { /* jsdom without storage */ }
    h.perms = new Set(['operations:view']);
    h.reads = [];
    h.fail = new Set();
    h.rpc.mockReset();
    h.toast.mockReset();
    h.answer = (s) => {
        if (s.startsWith('events&filter=upcoming')) {
            return evList([
                evRow({ id: EV_A, title: 'Friday pub night', myAnswer: 'going' }),
                evRow({ id: EV_B, title: 'Wolf Pack race', audience: 'unit', unitId: 3, placeLabel: 'Daymar', startsAt: '2026-11-22T18:00:00.000Z' }),
            ], null, [{ orgName: 'Blue Fleet', title: 'Open day', startsAt: '2026-11-21T12:00:00.000Z', placeLabel: 'Lorville' }]);
        }
        if (s.startsWith('events&filter=past')) return evList([evRow({ id: EV_B, title: 'Last week race', startsAt: '2026-11-01T18:00:00.000Z' })]);
        if (s.startsWith('events&filter=cancelled')) return evList([]);
        if (s.startsWith('event_detail&')) return evDetail({}, { id: s.includes(EV_B) ? EV_B : EV_A, title: s.includes(EV_B) ? 'Wolf Pack race' : 'Friday pub night' });
        return null;
    };
});
afterEach(cleanup);

describe('Events tab: lazy, and only on the tab', () => {
    it('reads nothing on the board, reads Upcoming when the tab opens, and nothing more once it is left', async () => {
        const nav = mount((n) => n.openOperations(null));
        expect(await screen.findByTestId('board')).toBeTruthy();
        expect(eventsReads()).toEqual([]);
        act(() => nav.current!.openOperations('events'));
        expect(await screen.findByTestId('events-tab')).toBeTruthy();
        await waitFor(() => expect(eventsReads()).toEqual(['events&filter=upcoming']));
        act(() => nav.current!.openOperations(null));
        expect(await screen.findByTestId('board')).toBeTruthy();
        window.dispatchEvent(new CustomEvent('app:realtime:event-refresh'));
        expect(eventsReads()).toEqual(['events&filter=upcoming']);
    });
});

describe('Events tab: the rows', () => {
    it('draws date, title, place, who for (a unit by its name) and my answer, and a row opens that event\'s page', async () => {
        const nav = mount();
        const rows = await screen.findAllByTestId('event-row-open');
        expect(rows.map((r) => r.textContent)).toEqual(['Friday pub night', 'Wolf Pack race']);
        expect(screen.getAllByTestId('event-row-for').map((x) => x.textContent)).toEqual(['Everyone in the org', 'Wolf Pack']);
        expect(screen.getAllByTestId('event-row-answer').map((x) => x.textContent)).toEqual(['Going', 'No reply']);
        expect(screen.getByText('Daymar')).toBeTruthy();
        expect(rows[1].getAttribute('href')).toBe(`?view=event-detail&event=${EV_B}`);
        fireEvent.click(rows[1]);
        await waitFor(() => expect(nav.current!.view()).toBe('event-detail'));
        expect(nav.current!.eventId()).toBe(EV_B);
        await waitFor(() => expect(h.reads).toContain(`event_detail&id=${EV_B}`));
        expect(await screen.findByTestId('event-page')).toBeTruthy();
    });

    it('each filter is its own read; Past draws its rows and Cancelled says it has none, with no allies section off Upcoming', async () => {
        mount();
        await screen.findAllByTestId('event-row-open');
        expect(screen.getByTestId('events-allies')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Past' }));
        expect(await screen.findByText('Last week race')).toBeTruthy();
        expect(screen.queryByTestId('events-allies')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Cancelled' }));
        expect((await screen.findByTestId('events-empty')).textContent).toContain('Nothing cancelled.');
        expect(eventsReads()).toEqual(['events&filter=upcoming', 'events&filter=past', 'events&filter=cancelled']);
    });

    // Sweep (eb-events review-correctness): Back from an event's page lands on the filter the viewer left, not Upcoming.
    it('Back from an event opened under Past lands on Past again (the filter outlives the page)', async () => {
        const nav = mount();
        await screen.findAllByTestId('event-row-open');
        fireEvent.click(screen.getByRole('button', { name: 'Past' }));
        expect(await screen.findByText('Last week race')).toBeTruthy();
        fireEvent.click(screen.getByTestId('event-row-open'));
        await waitFor(() => expect(nav.current!.view()).toBe('event-detail'));
        h.reads = [];
        act(() => { nav.current!.openOperations('events'); });
        expect(await screen.findByText('Last week race')).toBeTruthy();
        expect(eventsReads()).toEqual(['events&filter=past']);
    });

    it('a full page carries the server\'s cursor to the next page', async () => {
        const cursor = '2026-11-22T18:00:00.000Z~bbbbbbbb-0000-4000-8000-000000000002';
        const was = h.answer;
        h.answer = (s) => (s === 'events&filter=upcoming' ? evList([evRow()], cursor) : s.includes('&after=') ? evList([evRow({ id: EV_B, title: 'Page two night' })]) : was(s));
        mount();
        await screen.findAllByTestId('event-row-open');
        fireEvent.click(screen.getByRole('button', { name: /Next/ }));
        expect(await screen.findByText('Page two night')).toBeTruthy();
        expect(eventsReads()[1]).toBe(`events&filter=upcoming&after=${encodeURIComponent(cursor)}`);
    });
});

describe('Events tab: From allies', () => {
    it('draws the org, the title, the time and the place, and nothing in it opens or answers', async () => {
        mount();
        const allies = await screen.findByTestId('events-allies');
        const row = within(allies).getByTestId('events-allied-row');
        expect(row.textContent).toContain('Blue Fleet');
        expect(row.textContent).toContain('Open day');
        expect(row.textContent).toContain('Lorville');
        expect(within(allies).queryAllByRole('link')).toEqual([]);
        expect(within(allies).queryAllByRole('button')).toEqual([]);
    });

    // Sweep: no id crosses from an ally, so two rows can match in every field; both are drawn, keyed apart.
    it('two allied rows alike in every field are both drawn, with no key clash', async () => {
        const same = { orgName: 'Blue Fleet', title: 'Open day', startsAt: '2026-11-21T12:00:00.000Z', placeLabel: 'Lorville' };
        h.answer = (s) => (s.startsWith('events&filter=upcoming') ? evList([], null, [same, { ...same }]) : null);
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        mount();
        const allies = await screen.findByTestId('events-allies');
        expect(within(allies).getAllByTestId('events-allied-row')).toHaveLength(2);
        expect(errors.mock.calls.some((c) => String(c[0]).includes('same key'))).toBe(false);
        errors.mockRestore();
    });

    it("the ally's name is the org's mark, so a report picture marks it; it is never drawn unmarked", async () => {
        mount();
        const row = within(await screen.findByTestId('events-allies')).getByTestId('events-allied-row');
        const mark = row.querySelector('[data-actor="org"]');
        expect(mark?.getAttribute('data-capture')).toBe('name');
        expect(mark?.textContent).toContain('Blue Fleet');
        const unmarked = [...row.querySelectorAll('*')].filter((el) => el.children.length === 0 && el.textContent?.includes('Blue Fleet') && !el.closest('[data-capture="name"]'));
        expect(unmarked).toEqual([]);
    });

    it('an unread allies read says so (null), and Alliances off draws no section (absent)', async () => {
        const was = h.answer;
        h.answer = (s) => (s === 'events&filter=upcoming' ? evList([evRow()], null, null) : was(s));
        mount();
        expect((await screen.findByTestId('events-allies-unavailable')).textContent).toBe("Events from allies couldn't be loaded.");
        cleanup();
        h.answer = (s) => (s === 'events&filter=upcoming' ? evList([evRow()]) : was(s));
        mount();
        await screen.findAllByTestId('event-row-open');
        expect(screen.queryByTestId('events-allies')).toBeNull();
    });
});

describe('Events tab: honest and live', () => {
    it('a failed list says so with Try again and never "Nothing coming up."; Try again reads it again', async () => {
        h.fail.add('events&');
        mount();
        const unavailable = await screen.findByTestId('events-unavailable');
        expect(unavailable.textContent).toContain("Couldn't read the events.");
        expect(screen.queryByTestId('events-empty')).toBeNull();
        h.fail.clear();
        fireEvent.click(within(unavailable).getByRole('button', { name: 'Try again' }));
        expect(await screen.findAllByTestId('event-row-open')).toHaveLength(2);
    });

    it('a list that is not the read\'s shape is a failure, not an empty list', async () => {
        const was = h.answer;
        h.answer = (s) => (s === 'events&filter=upcoming' ? { rows: [{ id: 'nope' }], next: null } : was(s));
        mount();
        expect(await screen.findByTestId('events-unavailable')).toBeTruthy();
        expect(screen.queryByTestId('events-empty')).toBeNull();
    });

    it('event_update re-reads page 1 in place: the rows stay on screen and the new one lands', async () => {
        mount();
        await screen.findAllByTestId('event-row-open');
        const was = h.answer;
        // The refresh is held past the skeleton's delay, so a wait drawn over the rows held would be on screen to find.
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => { release = resolve; });
        h.answer = (s) => (s === 'events&filter=upcoming' ? held.then(() => evList([evRow({ title: 'Renamed pub night' })])) : was(s));
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:event-refresh')); });
        await waitFor(() => expect(eventsReads()).toHaveLength(2));
        await act(async () => { await new Promise((r) => setTimeout(r, SKELETON_DELAY_MS + 50)); });
        expect(screen.getAllByTestId('event-row-open').length).toBeGreaterThan(0);
        expect(screen.queryByTestId('events-loading')).toBeNull();
        expect(screen.queryByRole('status', { name: 'Loading the events' })).toBeNull();
        release();
        expect(await screen.findByText('Renamed pub night')).toBeTruthy();
        expect(eventsReads()).toEqual(['events&filter=upcoming', 'events&filter=upcoming']);
    });
});

describe('Events tab: New event, hidden never greyed', () => {
    it('is absent without operations:create and opens the form with it', async () => {
        mount();
        await screen.findAllByTestId('event-row-open');
        expect(screen.queryByTestId('event-new')).toBeNull();
        cleanup();
        h.perms.add('operations:create');
        h.answer = ((was) => (s: string) => (s.startsWith('alliance_partners') ? { alliancePartners: { for: 'joint_ops', partners: [] } } : was(s)))(h.answer);
        const nav = mount();
        fireEvent.click(await screen.findByTestId('event-new'));
        await waitFor(() => expect(nav.current!.view()).toBe('event-new'));
        expect(await screen.findByTestId('event-create')).toBeTruthy();
    });

    it('the header draws Operations and Events as its two sections, Events the current one', async () => {
        mount();
        await screen.findByTestId('events-tab');
        const nav = screen.getByRole('navigation', { name: 'Operations' });
        const tabs = within(nav).getAllByRole('button').map((b) => b.textContent?.trim());
        expect(tabs).toEqual(expect.arrayContaining(['Operations', 'Events']));
        expect(within(nav).getByRole('button', { name: 'Events' }).getAttribute('aria-current')).toBe('page');
        expect(within(nav).getByRole('button', { name: 'Operations' }).getAttribute('aria-current')).toBeNull();
    });
});
