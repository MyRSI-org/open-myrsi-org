import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, waitFor } from '@testing-library/react';

// =============================================================================
// v16 Events, the week after and the page's own signal, through the app's routing (tests/helpers/eventsHarness.tsx).
//   - a taken patch day's page draws "The week after": the two counts as the server sent them, a count it could not take
//     Unavailable (never 0), a misshapen answer Unavailable too; no section on an event, or when the server sends none;
//   - the rebuild list's link only for whoever may open Logistics › Below level (kit qm:view with Quartermaster on, commodities
//     warehouse:view with Warehouse on), hidden for anyone else; it opens that page;
//   - the page re-reads on a signal naming it, or naming none, and never on a signal naming another event; the list still
//     re-reads on any signal.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(['operations:view']),
    features: {} as Record<string, { enabled: boolean }>,
    reads: [] as string[],
    answer: (_subset: string): unknown => null,
    fmt: Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Kael', organizationId: 'org-1', roleId: 2 }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: vi.fn(), units: [], orgMeta: { features: h.features, clientRoleId: 9 } }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn() }) }));
vi.mock('../components/views/operations/centre/OperationsCentre', () => ({ default: () => <p data-testid="board">The board</p> }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: vi.fn(async (subset: string) => {
            h.reads.push(subset);
            return h.answer(subset);
        }),
    },
}));

const { EventsHarness } = await import('./helpers/eventsHarness');
const { evDetail, evList, evRow, EV_A, EV_B } = await import('./helpers/eventsFixtures');
type Handle = Parameters<typeof EventsHarness>[0]['handle'];

const PATCH = { kind: 'patch_day' as const, title: 'Alpha 4.2 patch day', placeLabel: null, patchLabel: 'Alpha 4.2' };
let weekAfter: unknown;
const detailReads = (id = EV_A) => h.reads.filter((r) => r === `event_detail&id=${id}`);

function mount(start: Parameters<typeof EventsHarness>[0]['start'] = (n) => n.viewEvent(EV_A)) {
    const handle: Handle = { current: null };
    render(<EventsHarness handle={handle} start={start} />);
    return handle;
}
const on = (...keys: string[]) => Object.fromEntries(keys.map((k) => [k, { enabled: true }]));

beforeEach(() => {
    h.perms = new Set(['operations:view']);
    h.features = on('operations', 'logistics', 'quartermaster', 'warehouse');
    h.reads = [];
    weekAfter = { zeroed: 214, backAtLevel: 37 };
    h.answer = (s) => {
        if (s.startsWith('event_detail&')) {
            const base = evDetail({}, { id: EV_A, ...PATCH });
            return weekAfter === undefined ? base : { ...base, weekAfter };
        }
        if (s.startsWith('events&')) return evList([evRow({ id: EV_A, title: 'Friday pub night' })]);
        return null;
    };
});
afterEach(cleanup);

describe('the week after on a taken patch day', () => {
    it('draws the two counts the server sent, under "The week after"', async () => {
        mount();
        const section = await screen.findByTestId('event-week-after');
        expect(section.textContent).toContain('The week after');
        expect(screen.getByTestId('event-week-zeroed').textContent).toContain('214');
        expect(screen.getByTestId('event-week-zeroed').textContent).toContain('Zeroed by the era');
        expect(screen.getByTestId('event-week-back').textContent).toContain('37');
        expect(screen.getByTestId('event-week-back').textContent).toContain('Back at level');
    });

    it('a count the server could not take reads Unavailable, never 0; a misshapen answer is Unavailable too', async () => {
        weekAfter = { zeroed: null, backAtLevel: 12 };
        mount();
        await screen.findByTestId('event-week-after');
        expect(screen.getByTestId('event-week-zeroed').textContent).toContain('Unavailable');
        expect(screen.getByTestId('event-week-zeroed').textContent).not.toMatch(/\b0\b/);
        expect(screen.getByTestId('event-week-back').textContent).toContain('12');
        cleanup();
        weekAfter = { zeroed: 'lots', backAtLevel: -3 };
        mount();
        await screen.findByTestId('event-week-after');
        expect(screen.getByTestId('event-week-zeroed').textContent).toContain('Unavailable');
        expect(screen.getByTestId('event-week-back').textContent).toContain('Unavailable');
    });

    it('no section when the server sends none, and none on an ordinary event whatever it sends', async () => {
        weekAfter = undefined;
        mount();
        await screen.findByTestId('event-tiles');
        expect(screen.queryByTestId('event-week-after')).toBeNull();
        cleanup();
        weekAfter = { zeroed: 5, backAtLevel: 1 };
        h.answer = (s) => (s.startsWith('event_detail&') ? { ...evDetail({}, { id: EV_A }), weekAfter } : null);
        mount();
        await screen.findByTestId('event-tiles');
        expect(screen.queryByTestId('event-week-after')).toBeNull();
    });
});

describe('the rebuild list link: only for whoever may open Below level', () => {
    it('hidden for an operations:view reader without a store permission; the counts are still there', async () => {
        mount();
        await screen.findByTestId('event-week-after');
        expect(screen.queryByTestId('event-rebuild-list')).toBeNull();
        expect(screen.getByTestId('event-week-zeroed').textContent).toContain('214');
    });

    it('drawn for qm:view with Quartermaster on, and it opens Below level', async () => {
        h.perms = new Set(['operations:view', 'qm:view']);
        const nav = mount();
        fireEvent.click(await screen.findByTestId('event-rebuild-list'));
        await waitFor(() => expect(nav.current?.view()).toBe('logistics-short'));
    });

    it('drawn for warehouse:view with Warehouse on; hidden with that store off, or with Logistics off', async () => {
        h.perms = new Set(['operations:view', 'warehouse:view']);
        mount();
        expect(await screen.findByTestId('event-rebuild-list')).toBeTruthy();
        cleanup();
        h.features = { ...on('operations', 'logistics', 'quartermaster'), warehouse: { enabled: false } };
        mount();
        await screen.findByTestId('event-week-after');
        expect(screen.queryByTestId('event-rebuild-list')).toBeNull();
        cleanup();
        h.perms = new Set(['operations:view', 'qm:view', 'warehouse:view']);
        h.features = { ...on('operations', 'quartermaster', 'warehouse'), logistics: { enabled: false } };
        mount();
        await screen.findByTestId('event-week-after');
        expect(screen.queryByTestId('event-rebuild-list')).toBeNull();
    });
});

describe("the page re-reads on its own event's signal", () => {
    const signal = async (detail?: unknown) => {
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:event-refresh', detail === undefined ? undefined : { detail })); });
    };

    it('never on a signal naming another event; on its own id (any case), and on one naming none', async () => {
        mount();
        await screen.findByTestId('event-week-after');
        expect(detailReads()).toHaveLength(1);
        await signal({ eventId: EV_B });
        await new Promise((r) => setTimeout(r, 20));
        expect(detailReads()).toHaveLength(1);
        await signal({ eventId: EV_A.toUpperCase() });
        await waitFor(() => expect(detailReads()).toHaveLength(2));
        await signal({});
        await waitFor(() => expect(detailReads()).toHaveLength(3));
        await signal();
        await waitFor(() => expect(detailReads()).toHaveLength(4));
    });

    it('the list still re-reads on a signal naming any event', async () => {
        mount((n) => n.openOperations('events'));
        await screen.findAllByTestId('event-row-open');
        const listReads = () => h.reads.filter((r) => r.startsWith('events&'));
        const before = listReads().length;
        await signal({ eventId: EV_B });
        await waitFor(() => expect(listReads().length).toBe(before + 1));
    });
});
