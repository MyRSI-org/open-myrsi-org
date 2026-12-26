import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, act, within, cleanup } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The officer's working pages; the Overview (Ready to fly, Needs you), Hulls for a window, Bookings
// =============================================================================
// Behaviour that must fail if a gate goes:
//   - a Client never reaches them (nothing is read); a member without fleet:manage has no tab and an address lands home;
//   - each control is on its own permission and is ABSENT without it (hidden, never greyed): Request / Ask on
//     fleet:manage, Withdraw and Mark flyable also on fleet:manage_own (the dispatcher's key), Approve only on the
//     viewer's own hull;
//   - A failed read says so, never "0 of 0", an empty week or a zero count.
//   - Crew (test 4) "Not assessed", never a figure; a request from Readiness or the calendar goes out as
//     fleet:request_booking and the row shows REQUESTED; declined or lapsed leaves the grid; one day at a time at
//     390.
//   - The lead card never asks for a Visible hull; no ask the server refuses for certain (booked, destroyed, an
//     operation that has started); the calendar read wins over the page's memory of an ask; a request past its
//     answer-by is drawn nowhere; the week stops a year out; an empty org gets one panel and a next step; a history
//     that was not read says so.

const OP = '6f1d2c3b-aaaa-4bbb-8ccc-ddddeeeeffff';
const h = vi.hoisted(() => ({
    viewer: { id: 1, name: 'Tom Halloran', organizationId: 'org-1', roleId: 2 } as Record<string, unknown>,
    perms: new Set<string>(['fleet:manage_own', 'fleet:view', 'fleet:manage', 'operations:view']),
    page: 'readiness' as string | null,
    query: {} as Record<string, unknown>,
    openFleet: vi.fn(),
    // Bookings' filters ride the address; a replace on the shown page lands as the new query.
    rerender: null as null | (() => void),
    replaceFleet: vi.fn((page: string | null, _hull?: number | null, q?: Record<string, unknown>) => { if (page === h.page && q !== undefined) { h.query = q; h.rerender?.(); } }),
    subsets: {} as Record<string, unknown>,
    reads: [] as string[],
    rpc: vi.fn(),
    refreshOps: vi.fn(async () => undefined),
    ops: [] as unknown[],
    opsLoaded: true,
    opsUnavailable: false,
    fmt: Object.assign((s?: string | null) => String(s ?? ''), {
        date: (s?: string | null) => String(s ?? '').slice(0, 10), time: (s?: string | null) => String(s ?? '').slice(11, 16), prefs: { timezone: 'UTC' },
    }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, orgMeta: { memberCount: 40, clientRoleId: 9, features: { fleet: { enabled: true } } }, refreshOperations: h.refreshOps }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ fleetPage: h.page, fleetHull: null, fleetQuery: h.query, openFleet: h.openFleet, replaceFleet: h.replaceFleet, viewOperationDetails: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: async () => true, addToast: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: h.ops, operationsLoaded: h.opsLoaded, operationsUnavailable: h.opsUnavailable }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.reads.push(q);
            const v = h.subsets[q.split('&')[0]];
            if (v === undefined || v === 500) throw Object.assign(new Error('no'), { status: 500 });
            return v;
        },
        getOperation: async () => null,
    },
}));

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;
const { default: FleetManagerView } = await import('../components/views/fleet/FleetManagerView');

const now = Date.now();
const DAY = 86_400_000;
const at = (ms: number) => new Date(ms).toISOString();
const model = { id: 1, name: 'Carrack', manufacturer: 'RSI', role: 'Exploration', career: null, size: 'Large', crewMin: 4, crewMax: 6, cargoCapacity: 456, imageUrl: null };
const hull = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
    id, ownerId: 3, owner: { id: 3, name: 'Mira Sovik', avatarUrl: null }, orgOwned: false, mine: false, ship: model, name,
    claimLevel: 'pledged', condition: 'flyable', berthId: null, coverUntil: null, coverLti: true, lentOut: false, inStorage: false, isPrimary: false,
    capability: 'search_recovery', size: 'large', archived: null, createdAt: '2026-01-01T00:00:00Z', ...extra,
});
const rrow = (hl: Record<string, unknown>, failures: string[], extra: Record<string, unknown> = {}) => ({
    hull: hl, failures, clear: failures.length === 0, crew: { state: 'not_assessed', reason: 'no_operation' }, coverNote: null, ownerGated: !hl.orgOwned, marked: null, clash: null, ...extra,
});
const ALBATROSS = hull(11, 'ALBATROSS');
const SECOND = hull(12, 'SECOND WIND', { condition: 'needs_work' });
const APOLLO = hull(13, 'APOLLO', { orgOwned: true, ownerId: null, owner: null, claimLevel: 'loanable' });
const HALCYON = hull(14, 'HALCYON', { claimLevel: 'visible' });
const readiness = (over: Record<string, unknown> = {}) => ({
    window: { startsAt: at(now + DAY), endsAt: at(now + DAY + 3 * 3_600_000) },
    rows: {
        status: 'ok', assessed: 4, clear: 3, privateCount: 2, rows: [
            rrow(SECOND, ['needs_work'], { marked: { at: at(now - 5 * DAY), actorId: 5 } }),
            rrow(ALBATROSS, []), rrow(APOLLO, []), rrow(HALCYON, []),
        ],
    },
    ...over,
});
const booking = (id: string, hullId: number, state: string, startMs: number, extra: Record<string, unknown> = {}) => ({
    id, userShipId: hullId, state, holderKind: 'operation', startsAt: at(startMs), endsAt: at(startMs + 3 * 3_600_000), requestedUntil: at(startMs - 1_800_000),
    operation: { visible: true, id: OP, name: 'RUSTED CROWN' }, mineToAnswer: false, createdBy: 1, ...extra,
});
const calendar = (rows: unknown[] = [], hulls: unknown[] = [ALBATROSS, SECOND, APOLLO, HALCYON]) => ({
    window: { startsAt: at(now), endsAt: at(now + 7 * DAY) }, hulls: { status: 'ok', rows: hulls }, bookings: { status: 'ok', rows },
});
const maintenance = (over: Record<string, unknown> = {}) => ({
    conditions: { status: 'ok', flyable: 22, needsWork: 1, inRepair: 0, destroyed: 0 },
    needsWork: { status: 'ok', rows: [SECOND], marks: [{ userShipId: 12, at: at(now - 11 * DAY), actorId: 5 }], can: { 12: { markFlyable: true } } },
    cover: { status: 'ok', lti: 14, lapsingSoon: [{ hull: hull(15, 'NOMAD', { coverLti: false, coverUntil: at(now + 9 * DAY).slice(0, 10) }), told: 1 }], lapsed: [], notRecorded: 3 },
    claims: { status: 'ok', rows: [], withheld: 0 },
    ...over,
});
// The officers' loans (Overview's overdue kind), none out by default.
const loans = (rows: unknown[] = []) => ({
    open: { status: 'ok', rows, counts: { out: rows.length, overdue: rows.filter((r) => (r as { loan: { state: string } }).loan.state === 'overdue').length }, withheld: 0 },
    returned: { status: 'ok', rows: [], withheld: 0 },
});

async function show() {
    const view = render(<FleetManagerView />);
    h.rerender = () => view.rerender(<FleetManagerView />);
    for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); });
    return view;
}
const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };
const asOfficer = () => { h.viewer = { id: 1, name: 'Tom Halloran', organizationId: 'org-1', roleId: 2 }; h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage', 'operations:view']); h.opsLoaded = true; h.opsUnavailable = false; };
const tabs = () => within(screen.getByRole('navigation', { name: 'Fleet' })).queryAllByRole('link').map((t) => t.textContent);
/** Bookings opens on the hulls with something this week; this draws every hull (the address's has=all). */
const everyHull = async () => {
    await act(async () => { fireEvent.click(within(screen.getByRole('group', { name: 'What the hull has this week' })).getByRole('button', { name: /^Every hull/ })); });
    await settle();
};

beforeEach(() => {
    cleanup();
    asOfficer();
    h.page = 'readiness';
    h.query = {};
    h.openFleet.mockReset();
    h.subsets = { fleet_readiness: readiness(), fleet_calendar: calendar(), fleet_maintenance: maintenance(), fleet_loans: loans(), fleet_hangar: { hulls: { status: 'ok', rows: [] }, ahead: { status: 'ok', rows: [] }, summary: { status: 'ok', registered: 0, flyable: 0, needsWork: 0, private: 0, retired: 0, soonestCoverLapse: null } }, fleet_berths: { berths: { status: 'ok', rows: [] }, unplaced: { status: 'ok', count: 0 } } };
    h.reads = [];
    h.rpc.mockReset();
    h.ops = [{ id: OP, name: 'RUSTED CROWN', status: 'Scheduled', scheduledStart: at(now + DAY), scheduledEnd: at(now + DAY + 3 * 3_600_000) }];
});

describe('who reaches the officer pages', () => {
    it('Fleet staff land on the Overview, with My hangar, Hulls, Bookings, Maintenance and Diagrams beside it and Setup as an action', async () => {
        h.page = null;
        await show();
        expect(tabs()).toEqual(['Overview', 'My hangar', 'Hulls', 'Bookings', 'Maintenance', 'Diagrams']);
        expect(screen.getByTestId('fleet-page-overview')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
        expect(screen.getByTestId('fleet-setup-open')).toBeInTheDocument();
    });

    it('a Client never reaches them, holding every fleet permission, and nothing is read', async () => {
        for (const page of ['overview', 'hulls', 'bookings', 'setup']) {
            cleanup();
            h.viewer = { id: 77, name: 'A client', organizationId: 'org-1', roleId: 9 };
            h.page = page;
            h.reads = [];
            await show();
            expect(screen.getByTestId('fleet-refused')).toBeInTheDocument();
            expect(h.reads).toEqual([]);
        }
    });

    it('a member without fleet:manage has no Overview, Bookings or Setup; an address naming one lands on My hangar unread', async () => {
        h.perms = new Set(['fleet:manage_own', 'fleet:view']);
        for (const page of ['overview', 'bookings', 'setup']) {
            cleanup();
            h.page = page;
            h.reads = [];
            await show();
            expect(tabs()).toEqual(['My hangar', 'Hulls', 'Diagrams']);
            expect(screen.queryByTestId('fleet-setup-open')).toBeNull();
            expect(screen.getByTestId('fleet-view')).toHaveAttribute('data-fleet-current', 'hangar');
            expect(h.reads.some((q) => /^fleet_(readiness|calendar|maintenance)/.test(q))).toBe(false);
        }
    });
});

describe('Overview › Ready to fly (was Readiness 1g)', () => {
    beforeEach(() => { h.page = 'overview'; });

    it('leads with the dial and the headline in words; never a bare percentage; crew is Not assessed, folded under it', async () => {
        await show();
        expect(screen.getByTestId('ready-dial')).toHaveAttribute('aria-label', '3 of 4 shared hulls clear');
        expect(screen.getByTestId('ready-headline')).toHaveTextContent('Three hulls are clear for the next three hours. The other one fails a test.');
        expect(screen.getByTestId('fleet-page-overview').textContent).not.toMatch(/%/);
        expect(screen.getByTestId('ready-tests')).toHaveTextContent('Crewable. Every seat held, and the certificates each seat asks for.');
        expect(screen.getByTestId('ready-tests')).not.toHaveAttribute('open');
        expect(screen.getByTestId('ready-foot')).toHaveTextContent('2 private hulls are not assessed.');
        // With no operation the reason is said once, never a figure.
        expect(screen.getByTestId('ready-foot')).toHaveTextContent('Crew not assessed: no operation chosen.');
        expect(screen.getByRole('heading', { level: 1, name: 'Fleet' })).toBeInTheDocument();
    });

    it('each shortfall count opens Hulls for the same window, showing just those', async () => {
        await show();
        fireEvent.click(document.querySelector('[data-shortfall="needs_work"]') as HTMLElement);
        expect(h.openFleet).toHaveBeenCalledWith('hulls', null, { ready: 'next', state: 'needs_work' });
        fireEvent.click(screen.getByRole('radio', { name: 'An operation' }));
        await settle();
        fireEvent.click(document.querySelector('[data-shortfall="needs_work"]') as HTMLElement);
        expect(h.openFleet).toHaveBeenLastCalledWith('hulls', null, { op: OP, state: 'needs_work' });
    });

    it('An operation\'s window asks for its crew; a short crew is a shortfall of its own that opens Hulls', async () => {
        await show();
        h.subsets.fleet_readiness = readiness({ rows: { status: 'ok', assessed: 2, clear: 1, privateCount: 0, rows: [
            rrow(ALBATROSS, ['crew_short'], { crew: { state: 'assessed', met: false, seatless: false, open: [{ slotId: 1, label: 'Seat 3 · Medic', open: 1 }], lacking: [], allied: [] } }),
            rrow(APOLLO, [], { crew: { state: 'not_assessed', reason: 'not_on_operation' } }),
        ] } });
        fireEvent.click(screen.getByRole('radio', { name: 'An operation' }));
        await settle();
        expect(h.reads.some((q) => q.startsWith('fleet_readiness') && q.includes(`op=${OP}`))).toBe(true);
        expect(screen.getByTestId('ready-foot')).toHaveTextContent('Crew assessed for the one hull on Op RUSTED CROWN.');
        const chip = document.querySelector('[data-shortfall="crew_short"]') as HTMLElement;
        expect(chip).toHaveTextContent('Crew short');
        fireEvent.click(chip);
        expect(h.openFleet).toHaveBeenLastCalledWith('hulls', null, { op: OP, state: 'crew_short' });
    });

    it('A failed read says so, with no dial and no figure', async () => {
        h.subsets.fleet_readiness = 500;
        await show();
        expect(screen.getByText("Couldn't read readiness.")).toBeInTheDocument();
        expect(screen.queryByTestId('ready-dial')).toBeNull();
        expect(screen.getByTestId('overview-ready').textContent).not.toMatch(/\b0 of\b/);
    });

    it('"An operation" is offered only when an operation the read accepts exists', async () => {
        h.ops = [{ id: OP, name: 'FAR OFF', status: 'Scheduled', scheduledStart: at(now + 90 * DAY), scheduledEnd: at(now + 90 * DAY + 3_600_000) }];
        await show();
        expect(screen.queryByRole('radio', { name: 'An operation' })).toBeNull();
        expect(screen.getByRole('radio', { name: 'Pick a time' })).toBeInTheDocument();
        // Nothing to plan for: the card is absent, never greyed.
        expect(document.querySelector('[data-action="plan"]')).toBeNull();
    });

    it('an org with no shared hull: one panel with the next step, no dial and no "0 of 0"', async () => {
        h.subsets.fleet_readiness = readiness({ rows: { status: 'ok', assessed: 0, clear: 0, privateCount: 3, rows: [] } });
        await show();
        expect(screen.getByTestId('ready-empty')).toHaveTextContent('3 hulls are kept private. None is shared yet.');
        expect(within(screen.getByTestId('ready-empty')).getByRole('button', { name: 'Ask owners to share one' })).toBeInTheDocument();
        expect(screen.queryByTestId('ready-dial')).toBeNull();
        expect(screen.getByTestId('overview-ready').textContent).not.toMatch(/\b0 of\b/i);
    });

    it('operations coming up carry what they hold this week, and Plan hulls opens Hulls for that operation', async () => {
        h.subsets.fleet_calendar = calendar([booking('b-1', 11, 'held', now + DAY), booking('b-2', 13, 'requested', now + DAY)]);
        await show();
        const ops = screen.getByTestId('overview-ops');
        expect(ops).toHaveTextContent('Op RUSTED CROWN');
        expect(ops).toHaveTextContent('1 booked · 1 asked');
        fireEvent.click(within(ops).getByRole('button', { name: 'Plan hulls' }));
        expect(h.openFleet).toHaveBeenCalledWith('hulls', null, { op: OP });
    });

    it('Operations not read are never "No operation is coming up": waiting waits, a failed read says so, a viewer sent none has no block', async () => {
        h.ops = [];
        h.opsLoaded = false;
        h.refreshOps.mockImplementationOnce(() => new Promise<undefined>(() => undefined));
        await show();
        expect(screen.getByTestId('overview-ops')).not.toHaveTextContent('No operation is coming up.');
        expect(within(screen.getByTestId('overview-ops')).getByRole('status', { name: 'Loading the operations' })).toBeInTheDocument();
        cleanup();
        // A read that brought nothing, and a read the server said failed.
        for (const said of [false, true]) {
            h.opsUnavailable = said;
            await show();
            expect(screen.getByTestId('overview-ops')).toHaveTextContent("Couldn't read the operations.");
            expect(screen.getByTestId('overview-ops')).not.toHaveTextContent('No operation is coming up.');
            cleanup();
        }
        h.opsUnavailable = true;
        h.refreshOps.mockClear();
        await show();
        await act(async () => { fireEvent.click(within(screen.getByTestId('overview-ops')).getByRole('button', { name: 'Try again' })); });
        expect(h.refreshOps).toHaveBeenCalledTimes(1);
        cleanup();
        h.opsUnavailable = false;
        h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage']);
        await show();
        expect(screen.queryByTestId('overview-ops')).toBeNull();
        cleanup();
        asOfficer();
        await show();
        expect(screen.getByTestId('overview-ops')).toHaveTextContent('No operation is coming up.');
    });

    it('what you can do: each card goes where the work is; the ask for a hull goes by capability', async () => {
        h.rpc.mockResolvedValue({ sent: 2 });
        await show();
        fireEvent.click(document.querySelector('[data-action="book"]') as HTMLElement);
        expect(h.openFleet).toHaveBeenCalledWith('bookings', null);
        fireEvent.click(document.querySelector('[data-action="setup"]') as HTMLElement);
        expect(h.openFleet).toHaveBeenCalledWith('setup', null);
        // The chain of command has its own card, onto Setup's groups tab.
        fireEvent.click(screen.getByRole('button', { name: /Arrange command groups/ }));
        expect(h.openFleet).toHaveBeenCalledWith('setup', null, { tab: 'groups' });
        fireEvent.click(document.querySelector('[data-action="find"]') as HTMLElement);
        expect(h.openFleet).toHaveBeenCalledWith('hulls', null);
    });
});

describe('Overview › Needs you (was Maintenance 1k and the waiting requests)', () => {
    beforeEach(() => { h.page = 'overview'; });

    it('in the order it is worked: my own hull to answer, then the waiting requests, then repairs aged from their mark, then cover', async () => {
        h.subsets.fleet_calendar = calendar([
            booking('b-mine', 11, 'requested', now + 2 * DAY, { mineToAnswer: true }),
            booking('b-wait', 13, 'requested', now + DAY),
        ]);
        await show();
        const kinds = [...screen.getByTestId('overview-needs-you').querySelectorAll('[data-need]')].map((n) => n.getAttribute('data-need'));
        expect(kinds).toEqual(['answer', 'waiting', 'repair', 'lapsing']);
        const nw = screen.getByTestId('overview-needs-you');
        expect(nw).toHaveTextContent('SECOND WIND');
        expect(nw).toHaveTextContent('waiting 11 days');
        expect(nw).toHaveTextContent('Owner told once');
        expect(screen.getByTestId('needs-you-cover')).toHaveTextContent('14 on LTI');
    });

    it('Approve answers a request on my own hull; it is absent without fleet:manage_own', async () => {
        h.rpc.mockResolvedValue({});
        h.subsets.fleet_calendar = calendar([booking('b-mine', 11, 'requested', now + 2 * DAY, { mineToAnswer: true })]);
        await show();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Approve' })); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:answer_booking', { bookingId: 'b-mine', approve: true });
        cleanup();
        h.perms = new Set(['fleet:view', 'fleet:manage']);
        await show();
        expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
        expect(document.querySelector('[data-need="answer"]')).toBeNull();
    });

    it('a kind past a few shows three and "N more", which opens it in place; ten lines a page; the total said once', async () => {
        const many = Array.from({ length: 14 }, (_, i) => hull(40 + i, `WORK ${i}`, { condition: 'needs_work' }));
        const lapsed = Array.from({ length: 2 }, (_, i) => hull(70 + i, `LAPSED ${i}`, { coverLti: false, coverUntil: at(now - 3 * DAY).slice(0, 10) }));
        h.subsets.fleet_maintenance = maintenance({ needsWork: { status: 'ok', rows: many, marks: [] }, cover: { status: 'ok', lti: 0, lapsingSoon: [], lapsed, notRecorded: 0 } });
        await show();
        const block = screen.getByTestId('overview-needs-you');
        // Every kind is on page 1: three repairs, then one line for the other eleven, then the cover.
        expect([...block.querySelectorAll('[data-need]')].map((n) => n.getAttribute('data-need'))).toEqual(['repair', 'repair', 'repair', 'lapsed', 'lapsed']);
        expect(block.querySelector('[data-need-more="repair"]')).toHaveTextContent('11 more needing work or in repair');
        expect(screen.getByTestId('needs-you-count')).toHaveTextContent('16 to do');
        expect(within(block).queryByRole('navigation', { name: 'Needs you pages' })).toBeNull();
        await act(async () => { fireEvent.click(within(block.querySelector('[data-need-more="repair"]') as HTMLElement).getByRole('button')); });
        expect(block.querySelector('[data-need-more]')).toBeNull();
        expect(block.querySelectorAll('[data-need]')).toHaveLength(10);
        // The pager pages the lines and leaves the total to the head: it is never said twice.
        const pager = within(block).getByRole('navigation', { name: 'Needs you pages' });
        expect(pager).toHaveTextContent('Page 1 of 2');
        expect(pager).not.toHaveTextContent('16');
        await act(async () => { fireEvent.click(within(block).getByRole('button', { name: /Next/ })); });
        expect(block.querySelectorAll('[data-need]')).toHaveLength(6);
    });

    it('the exact condition counts sit under the list; each with hulls opens Hulls for that state; destroyed hulls are counted and reachable', async () => {
        h.subsets.fleet_maintenance = maintenance({ conditions: { status: 'ok', flyable: 22, needsWork: 1, inRepair: 0, destroyed: 2 } });
        await show();
        const c = screen.getByTestId('needs-you-conditions');
        expect(c).toHaveTextContent('Flyable22');
        expect(c).toHaveTextContent('Destroyed2');
        expect(c.querySelector('button[data-condition="flyable"]')).toBeNull();
        expect(c.querySelector('button[data-condition="in_repair"]')).toBeNull();
        fireEvent.click(c.querySelector('button[data-condition="destroyed"]') as HTMLElement);
        expect(h.openFleet).toHaveBeenLastCalledWith('hulls', null, { state: 'destroyed' });
        cleanup();
        h.subsets.fleet_maintenance = maintenance({ conditions: { status: 'unavailable' } });
        await show();
        expect(screen.getByTestId('needs-you-conditions')).toHaveTextContent("Couldn't read the condition counts.");
        expect(screen.getByTestId('needs-you-conditions')).not.toHaveTextContent(/\d/);
    });

    it('With one part unread the total is not drawn (it would be a guess); an unread bookings block is said on the operations too', async () => {
        h.subsets.fleet_calendar = { ...calendar([booking('b-wait', 13, 'requested', now + DAY)]), bookings: { status: 'unavailable' } };
        await show();
        expect(screen.queryByTestId('needs-you-count')).toBeNull();
        expect(screen.getByTestId('needs-you-unavailable')).toHaveTextContent("Couldn't read the requests.");
        expect(screen.getByTestId('ops-tally-unavailable')).toBeInTheDocument();
    });

    it('A history that was not read says so; a mark from another year carries its year', async () => {
        h.subsets.fleet_maintenance = maintenance({
            needsWork: { status: 'ok', rows: [SECOND, hull(18, 'OLD TIMER', { condition: 'needs_work' })], marks: [{ userShipId: 18, at: '2024-10-14T10:00:00Z', actorId: 5 }], marksUnread: [12] },
        });
        await show();
        const nw = screen.getByTestId('overview-needs-you');
        expect(nw).toHaveTextContent('Date not read.');
        expect(nw).not.toHaveTextContent('No date on record.');
        expect(nw).toHaveTextContent('since Mon 14 Oct 2024');
    });

    it('Mark flyable sets the condition; it is absent without fleet:manage_own', async () => {
        h.rpc.mockResolvedValue({});
        await show();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Mark flyable' })); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:set_condition', { userShipId: 12, condition: 'flyable' });
        cleanup();
        const { default: OverviewPage } = await import('../components/views/fleet/overview/OverviewPage');
        render(<OverviewPage shell={{ has: (p: string) => p === 'fleet:manage', open: vi.fn(), meId: 1 }} weekAhead={{ state: { status: 'ok', data: calendar() as never }, reload: vi.fn() }} />);
        await settle();
        expect(screen.getByTestId('overview-needs-you')).toHaveTextContent('SECOND WIND');
        expect(screen.queryByRole('button', { name: 'Mark flyable' })).toBeNull();
    });

    it('Needs you gains both owed kinds: a loan past due (Nudge on its flag) and an open claim (Settle now on its flag)', async () => {
        const LOAN = 'a1000000-0000-4000-8000-0000000000d1';
        const DRIFT = hull(30, 'DRIFT', { condition: 'destroyed' });
        const MERCY = hull(31, 'MERCY', { lentOut: true, claimLevel: 'loanable' });
        const loan = { id: LOAN, userShipId: 31, source: 'issued', borrowerId: 7, borrowerLabel: null, lentById: 3, issuedAt: at(now - 9 * DAY), dueAt: at(now - 2 * DAY),
            conditionOut: 'flyable', note: null, extendedCount: 0, nudgedAt: null, state: 'overdue', daysOverdue: 2 };
        h.subsets.fleet_loans = loans([
            { hull: MERCY, loan, can: { returnLoan: true, extendLoan: true, nudgeLoan: true, nameBorrower: false } },
            { hull: hull(32, 'PISCES', { lentOut: true }), loan: { ...loan, id: 'a1000000-0000-4000-8000-0000000000d2', userShipId: 32, dueAt: at(now + 2 * DAY), state: 'out', daysOverdue: 0 }, can: { returnLoan: true, extendLoan: true, nudgeLoan: true, nameBorrower: false } },
        ]);
        h.subsets.fleet_maintenance = maintenance({ claims: { status: 'ok', withheld: 0, rows: [{ hull: DRIFT, openedAt: at(now - 4 * DAY), dueAt: at(now + 3 * DAY), daysLeft: 3, can: { settle: true } }] } });
        h.rpc.mockResolvedValue({});
        await show();
        const block = screen.getByTestId('overview-needs-you');
        // Only the overdue loan is owed; the loan still in its time is not a line.
        expect([...block.querySelectorAll('[data-need]')].map((n) => n.getAttribute('data-need'))).toEqual(['loan', 'claim', 'repair', 'lapsing']);
        const loanLine = block.querySelector('[data-need="loan"]') as HTMLElement;
        expect(loanLine).toHaveTextContent('MERCY');
        expect(loanLine).toHaveTextContent('2 days overdue');
        const claimLine = block.querySelector('[data-need="claim"]') as HTMLElement;
        expect(claimLine).toHaveTextContent('Insurance claim open · 3 days left');
        await act(async () => { fireEvent.click(within(loanLine).getByRole('button', { name: 'Nudge the borrower' })); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:nudge_loan', { loanId: LOAN });
        await act(async () => { fireEvent.click(within(claimLine).getByRole('button', { name: 'Settle now' })); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:settle_claim', { userShipId: 30 });
        // Each act is on its row's flag (and a loan's on fleet:manage_own too): withheld, not drawn.
        cleanup();
        h.subsets.fleet_maintenance = maintenance({ claims: { status: 'ok', withheld: 0, rows: [{ hull: DRIFT, openedAt: at(now - 4 * DAY), dueAt: null, daysLeft: null, can: { settle: false } }] } });
        h.perms = new Set(['fleet:view', 'fleet:manage']);
        await show();
        const again = screen.getByTestId('overview-needs-you');
        expect(again.querySelector('[data-need="claim"]')).toHaveTextContent('settled by hand');
        expect(within(again).queryByRole('button', { name: 'Settle now' })).toBeNull();
        expect(within(again).queryByRole('button', { name: /Nudge/ })).toBeNull();
    });

    it('The loans unread is said once, and the total is not claimed', async () => {
        h.subsets.fleet_loans = 500;
        await show();
        expect(screen.getByTestId('needs-you-unavailable')).toHaveTextContent("Couldn't read the loans.");
        expect(screen.queryByTestId('needs-you-count')).toBeNull();
    });

    it('A read that failed says so with Try again, never "Nothing needs you"', async () => {
        h.subsets.fleet_maintenance = 500;
        await show();
        expect(screen.getByTestId('needs-you-unavailable')).toHaveTextContent("Couldn't read repairs, cover and claims.");
        expect(screen.queryByTestId('needs-you-none')).toBeNull();
        cleanup();
        h.subsets.fleet_calendar = 500;
        h.subsets.fleet_maintenance = maintenance();
        await show();
        expect(screen.getByTestId('needs-you-unavailable')).toHaveTextContent("Couldn't read the requests.");
        expect(screen.getByTestId('ops-tally-unavailable')).toBeInTheDocument();
    });
});

describe('Hulls for a window (Readiness folded in, 1i step 1)', () => {
    beforeEach(() => { h.page = 'hulls'; h.query = { op: OP }; });
    const rowOf = (id: number) => document.querySelector(`[data-hull-row="${id}"]`) as HTMLElement;

    it('with an operation chosen, Request asks for a pledged hull and the row shows REQUESTED; the first clear one is the page\'s one primary', async () => {
        h.rpc.mockResolvedValue({ id: 'b-1', state: 'requested' });
        await show();
        // A window leads with how many can go, in words, and lists them first.
        expect(screen.getByTestId('hulls-window-headline')).toHaveTextContent('Three hulls are clear for Op RUSTED CROWN. The other one fails a test.');
        expect(screen.getByTestId('hulls-window')).toHaveTextContent('Worked out for Op RUSTED CROWN');
        expect([...document.querySelectorAll('[data-hull-row]')].map((r) => Number(r.getAttribute('data-hull-row')))).toEqual([11, 13, 14, 12]);
        expect(screen.getByRole('navigation', { name: 'Hull pages' })).toHaveTextContent('clear first');
        expect(rowOf(11).querySelector('[data-row-action="request"]')).toHaveAttribute('data-lead', 'true');
        expect(document.querySelectorAll('[data-lead]')).toHaveLength(1);
        h.subsets.fleet_calendar = calendar([booking('b-1', 11, 'requested', now + DAY)]);
        await act(async () => { fireEvent.click(within(rowOf(11)).getByRole('button', { name: 'Request' })); });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:request_booking', { userShipId: 11, operationId: OP });
        expect(within(rowOf(11)).getByText('Requested')).toBeInTheDocument();
        expect(within(rowOf(11)).queryByRole('button', { name: 'Request' })).toBeNull();
        // An org-owned hull is booked outright; a Visible one can only be asked to pledge.
        expect(within(rowOf(13)).getByRole('button', { name: 'Book' })).toBeInTheDocument();
        expect(within(rowOf(14)).getByRole('button', { name: 'Ask to pledge' })).toBeInTheDocument();
        expect(within(rowOf(14)).queryByRole('button', { name: 'Request' })).toBeNull();
        // The shortfall is named, with who marked it; crew stays words, never a column.
        expect(rowOf(12)).toHaveTextContent('Marked needs work by');
        expect(rowOf(11)).toHaveTextContent('crew 4–6');
    });

    it('The operation is asked for; a short crew names its open seats, allied crew their label, and the list says it once', async () => {
        h.subsets.fleet_readiness = readiness({ rows: { status: 'ok', assessed: 3, clear: 1, privateCount: 0, rows: [
            rrow(ALBATROSS, ['crew_short'], { crew: { state: 'assessed', met: false, seatless: false, open: [{ slotId: 1, label: 'Seat 3 · Medic', open: 1 }], lacking: [], allied: [] } }),
            rrow(APOLLO, [], { crew: { state: 'assessed', met: true, seatless: false, open: [], lacking: [], allied: [{ slotId: 2, label: 'Seat 1 · Pilot', handle: 'Raven', orgCode: 'KSTRL' }] } }),
            rrow(HALCYON, [], { crew: { state: 'not_assessed', reason: 'not_on_operation' } }),
        ] } });
        await show();
        expect(h.reads.some((q) => q.startsWith('fleet_readiness') && q.includes(`op=${OP}`))).toBe(true);
        expect(screen.getByTestId('hulls-crew-line')).toHaveTextContent('Crew assessed for the two hulls on Op RUSTED CROWN.');
        expect(rowOf(11)).toHaveTextContent('One seat open: Seat 3 · Medic.');
        expect(within(rowOf(11)).getByText('Crew short')).toBeInTheDocument();
        // Clear, and its allied crew still named by label, never assessed.
        expect(rowOf(13)).toHaveTextContent('Raven · KSTRL in Seat 1 · Pilot. Not assessed: allied crew.');
        // The label is a name of its own: no roster of ours holds it, so the mark is what leaves it out.
        expect(within(rowOf(13)).getByText('Raven · KSTRL').getAttribute('data-capture')).toBe('name');
        // A hull not on the operation says nothing of its own; the list's line covers it.
        expect(rowOf(14).querySelector('[data-missing]')).toBeNull();
        expect(document.body.textContent).not.toMatch(/\d+%|\d+ of \d+ seats/);
    });

    it('A window not tied to an operation says once that crew was not assessed, and why', async () => {
        h.query = { ready: 'next' };
        await show();
        expect(h.reads.some((q) => q.startsWith('fleet_readiness') && q.includes('op='))).toBe(false);
        expect(screen.getByTestId('hulls-crew-line')).toHaveTextContent('Crew not assessed: no operation chosen.');
    });

    it('the calendar wins over the page: a request declined since the ask leaves the row, and Request is back', async () => {
        h.rpc.mockResolvedValue({ id: 'b-1', state: 'requested' });
        await show();
        h.subsets.fleet_calendar = calendar([booking('b-1', 11, 'declined', now + DAY)]);
        await act(async () => { fireEvent.click(within(rowOf(11)).getByRole('button', { name: 'Request' })); });
        await settle();
        expect(within(rowOf(11)).queryByText('Requested')).toBeNull();
        expect(within(rowOf(11)).getByRole('button', { name: 'Request' })).toBeInTheDocument();
    });

    it('the lead never asks for a Visible hull (the server refuses a request on one)', async () => {
        h.subsets.fleet_readiness = readiness({ rows: { status: 'ok', assessed: 1, clear: 1, privateCount: 0, rows: [rrow(HALCYON, [])] } });
        await show();
        expect(document.querySelector('[data-lead]')).toBeNull();
    });

    it('no ask the server would refuse: a hull booked across the window, a destroyed one, one in repair, or an operation that has started', async () => {
        h.subsets.fleet_readiness = readiness({ rows: { status: 'ok', assessed: 4, clear: 1, privateCount: 0, rows: [
            rrow(ALBATROSS, ['booked'], { clash: { startsAt: at(now + DAY), endsAt: at(now + DAY + 3_600_000), operation: { visible: false } } }),
            rrow(APOLLO, ['destroyed']), rrow(hull(16, 'NOMAD'), []),
            rrow(hull(17, 'DRYDOCK', { condition: 'in_repair' }), ['in_repair']),
        ] } });
        await show();
        expect(rowOf(11).querySelector('[data-row-action]')).toBeNull();
        expect(rowOf(13).querySelector('[data-row-action]')).toBeNull();
        expect(rowOf(17).querySelector('[data-row-action]')).toBeNull();
        expect(within(rowOf(16)).getByRole('button', { name: 'Request' })).toBeInTheDocument();
        cleanup();
        h.ops = [{ id: OP, name: 'RUSTED CROWN', status: 'Active', scheduledStart: at(now - 3_600_000), scheduledEnd: at(now + 3_600_000) }];
        await show();
        expect(document.querySelector('[data-row-action]')).toBeNull();
        expect(document.querySelector('[data-lead]')).toBeNull();
    });

    it('a hull already asked for that operation (the calendar read) shows REQUESTED and offers no second ask', async () => {
        h.subsets.fleet_calendar = calendar([booking('b-2', 11, 'requested', now + DAY)]);
        await show();
        expect(within(rowOf(11)).getByText('Requested')).toBeInTheDocument();
        expect(within(rowOf(11)).queryByRole('button', { name: 'Request' })).toBeNull();
    });

    it('A window that could not be read says so with Try again, never an empty list', async () => {
        h.subsets.fleet_readiness = 500;
        await show();
        expect(screen.getByTestId('hulls-window-unavailable')).toHaveTextContent("Couldn't read readiness for that window.");
        expect(document.querySelector('[data-hull-row]')).toBeNull();
    });

    it('without fleet:manage nothing asks and no window is read (absent, never greyed), whatever the address says', async () => {
        h.subsets.fleet_register = { hulls: { status: 'ok', rows: [ALBATROSS, APOLLO], hullsMeta: { cap: 10000, returned: 2, saturated: false, oldestIncludedAt: null } }, funnel: { status: 'unavailable' }, privateByCapability: { status: 'unavailable' } };
        h.perms = new Set(['fleet:manage_own', 'fleet:view']);
        await show();
        expect(h.reads.some((q) => q.startsWith('fleet_readiness'))).toBe(false);
        expect(document.querySelector('[data-row-action]')).toBeNull();
        expect(document.querySelector('[data-action="ask-capability"]')).toBeNull();
        expect(screen.queryByRole('button', { name: /READY FOR/i })).toBeNull();
        expect(document.querySelector('button[disabled], [aria-disabled="true"]')).toBeNull();
    });

    it('hydrate only what is shown: a reader who is not fleet staff never loads the operations; fleet staff do', async () => {
        const reg = { hulls: { status: 'ok', rows: [ALBATROSS, APOLLO], hullsMeta: { cap: 10000, returned: 2, saturated: false, oldestIncludedAt: null } }, funnel: { status: 'unavailable' }, privateByCapability: { status: 'unavailable' } };
        h.subsets.fleet_register = reg;
        h.query = {};
        h.ops = [];
        h.refreshOps.mockClear();
        h.perms = new Set(['fleet:manage_own', 'fleet:view', 'operations:view']);
        h.opsLoaded = false;
        await show();
        expect(h.refreshOps).not.toHaveBeenCalled();
        cleanup();
        asOfficer();
        h.opsLoaded = false;
        await show();
        expect(h.refreshOps).toHaveBeenCalledTimes(1);
    });
});

describe('Hulls asked for repair states (the old Maintenance link)', () => {
    beforeEach(() => {
        h.page = 'hulls';
        h.query = { state: 'needs_work,in_repair' };
        const DRY = hull(17, 'DRYDOCK', { condition: 'in_repair' });
        h.subsets.fleet_register = { hulls: { status: 'ok', rows: [ALBATROSS, SECOND, DRY], hullsMeta: { cap: 10000, returned: 3, saturated: false, oldestIncludedAt: null } }, funnel: { status: 'ok', onPaper: 3, shared: 3, keptPrivate: 0, flyableNow: 1, needWork: 2, bookedNow: 0, lent: 0, crewableTonight: 'not_assessed', exclusions: { archived: 0, departedOrClient: 0 }, bookedNowIds: [] }, privateByCapability: { status: 'ok', counts: {} } };
        h.subsets.fleet_maintenance = maintenance({ needsWork: { status: 'ok', rows: [SECOND, DRY], marks: [{ userShipId: 12, at: at(now - 3 * DAY), actorId: 5 }, { userShipId: 17, at: at(now - 11 * DAY), actorId: 5 }], can: { 12: { markFlyable: true }, 17: { markFlyable: true } } } });
    });
    const rowOf = (id: number) => document.querySelector(`[data-hull-row="${id}"]`) as HTMLElement;

    it('the oldest mark first, how long each has waited, and Mark flyable (the first on the page is the primary)', async () => {
        h.rpc.mockResolvedValue({});
        await show();
        expect([...document.querySelectorAll('[data-hull-row]')].map((r) => Number(r.getAttribute('data-hull-row')))).toEqual([17, 12]);
        expect(rowOf(17)).toHaveTextContent('In repair since');
        expect(rowOf(17)).toHaveTextContent('waiting 11 days');
        expect(rowOf(12)).toHaveTextContent('waiting 3 days');
        expect(rowOf(17).querySelector('[data-action="mark-flyable"]')).toHaveAttribute('data-lead', 'true');
        expect(document.querySelectorAll('[data-lead]')).toHaveLength(1);
        expect(screen.getByRole('navigation', { name: 'Hull pages' })).toHaveTextContent('oldest first');
        await act(async () => { fireEvent.click(within(rowOf(12)).getByRole('button', { name: 'Mark flyable' })); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:set_condition', { userShipId: 12, condition: 'flyable' });
    });

    it('When the marks could not be read it says so, and the rows stay', async () => {
        h.subsets.fleet_maintenance = 500;
        await show();
        expect(screen.getByTestId('hulls-marks-unavailable')).toHaveTextContent("Couldn't read when each was marked.");
        expect(rowOf(17)).toBeInTheDocument();
    });

    it('without fleet:manage the repair view is not drawn and the maintenance read is never made', async () => {
        h.perms = new Set(['fleet:manage_own', 'fleet:view']);
        await show();
        expect(h.reads.some((q) => q.startsWith('fleet_maintenance'))).toBe(false);
        expect(document.querySelector('[data-action="mark-flyable"]')).toBeNull();
    });
});

describe('Bookings (1h)', () => {
    beforeEach(() => { h.page = 'bookings'; });

    it('A large fleet pages its hulls 25 at a time with the kit Pager, never one long scroll; a page keeps its blocks', async () => {
        const many = Array.from({ length: 30 }, (_, i) => hull(100 + i, `HULL ${String(i).padStart(2, '0')}`));
        h.subsets.fleet_calendar = calendar([booking('b-held', 129, 'held', now + 3 * 3_600_000)], many);
        await show();
        await everyHull();
        const pager = screen.getByRole('navigation', { name: 'Hull pages' });
        expect(pager).toHaveTextContent('Page 1 of 2 · 30 hulls');
        const rowsOnPage = () => within(screen.getByRole('grid')).getAllByRole('rowheader').length;
        expect(rowsOnPage()).toBe(25);
        await act(async () => { fireEvent.click(within(pager).getByRole('button', { name: /Next/ })); });
        expect(rowsOnPage()).toBe(5);
    });

    it('draws held and requested blocks; a declined or lapsed request leaves the grid, and so does one past its answer-by', async () => {
        h.subsets.fleet_calendar = calendar([
            booking('b-held', 13, 'held', now + 3 * 3_600_000),
            booking('b-req', 11, 'requested', now + 3 * 3_600_000),
            booking('b-dec', 12, 'declined', now + 3 * 3_600_000),
            booking('b-lap', 14, 'lapsed', now + 3 * 3_600_000),
            // Lapsed at the server's clock but not yet swept: still 'requested' in the read.
            booking('b-old', 14, 'requested', now + 3 * 3_600_000, { requestedUntil: at(now - 60_000) }),
        ]);
        await show();
        const grid = screen.getByRole('grid');
        const states = [...grid.querySelectorAll('[data-block-state]')].map((el) => el.getAttribute('data-block-state'));
        expect(states.sort()).toEqual(['held', 'requested']);
        // The block says the operation only; the cell's words carry the state.
        expect([...grid.querySelectorAll('[data-block-state]')].map((el) => el.textContent)).toEqual(['RUSTED CROWN', 'RUSTED CROWN']);
        expect(screen.getAllByRole('gridcell').some((c) => c.getAttribute('aria-label')?.startsWith('ALBATROSS') && c.getAttribute('aria-label')?.includes('Requested: RUSTED CROWN'))).toBe(true);
        // The waiting request leads the page, with Withdraw for staff; the one past its answer-by is not there.
        const waiting = screen.getByTestId('bookings-waiting');
        expect(within(waiting).getByRole('button', { name: 'Withdraw' })).toBeInTheDocument();
        expect(waiting.querySelector('[data-waiting="b-old"]')).toBeNull();
        expect(screen.getByRole('heading', { level: 1, name: 'Fleet' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: /^Bookings/ })).toHaveAttribute('aria-current', 'page');
    });

    it('an operation the viewer cannot see is "Another operation", never "Op Another operation"', async () => {
        h.subsets.fleet_calendar = calendar([booking('b-req', 11, 'requested', now + 3 * 3_600_000, { operation: { visible: false } })]);
        await show();
        expect(screen.getByTestId('bookings-waiting')).toHaveTextContent('ALBATROSS · Another operation');
        expect(screen.getByTestId('fleet-page-bookings').textContent).not.toMatch(/Op Another/);
    });

    it('the week steps a year either way and no further (the step past it is absent, never greyed)', async () => {
        await show();
        const { WEEK_LIMIT } = await import('../components/views/fleet/bookings/bookingsModel');
        for (let i = 0; i < WEEK_LIMIT; i++) {
            await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next week' })); });
        }
        await settle();
        expect(screen.queryByRole('button', { name: 'Next week' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Previous week' })).toBeInTheDocument();
        // Every calendar read stayed inside the server's reach (a year).
        const froms = h.reads.flatMap((q) => /^fleet_calendar.*from=(\d{4}-\d{2}-\d{2})/.exec(q)?.[1] ?? []).map((d) => Date.parse(d));
        expect(froms.length).toBeGreaterThan(1);
        expect(Math.max(...froms)).toBeLessThanOrEqual(now + 365 * DAY);
    }, timeBudget(30_000));

    it('an org with no shared hull: one panel and its next step; no legend under no grid', async () => {
        h.subsets.fleet_calendar = calendar([], []);
        await show();
        expect(screen.getByTestId('bookings-empty')).toHaveTextContent('No hull is shared with the org yet.');
        expect(within(screen.getByTestId('bookings-empty')).getByRole('button', { name: 'Register a hull' })).toBeInTheDocument();
        expect(screen.queryByRole('list', { name: 'Key' })).toBeNull();
        expect(screen.queryByRole('grid')).toBeNull();
    });

    it('a free day asks for the hull: the request goes out as fleet:request_booking for the chosen operation', async () => {
        h.rpc.mockResolvedValue({ id: 'b-3', state: 'requested' });
        await show();
        await everyHull();
        const cell = screen.getAllByRole('gridcell').find((c) => c.getAttribute('aria-label')?.startsWith('ALBATROSS') && c.getAttribute('aria-label')?.includes('Free')) as HTMLElement;
        fireEvent.click(cell);
        await settle();
        const dialog = screen.getByRole('dialog');
        fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: OP } });
        await act(async () => { fireEvent.click(within(dialog).getByTestId('cell-request')); });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:request_booking', { userShipId: 11, operationId: OP });
    });

    it('A free day over operations that could not be read says so, never that none has a time set', async () => {
        h.ops = [];
        h.opsUnavailable = true;
        await show();
        await everyHull();
        const cell = screen.getAllByRole('gridcell').find((c) => c.getAttribute('aria-label')?.startsWith('ALBATROSS') && c.getAttribute('aria-label')?.includes('Free')) as HTMLElement;
        fireEvent.click(cell);
        await settle();
        expect(screen.getByRole('dialog')).toHaveTextContent("Couldn't read the operations.");
        expect(screen.getByRole('dialog')).not.toHaveTextContent('No operation ahead has a time set.');
        cleanup();
        h.opsUnavailable = false;
        await show();
        await everyHull();
        const again = screen.getAllByRole('gridcell').find((c) => c.getAttribute('aria-label')?.startsWith('ALBATROSS') && c.getAttribute('aria-label')?.includes('Free')) as HTMLElement;
        fireEvent.click(again);
        await settle();
        expect(screen.getByRole('dialog')).toHaveTextContent('No operation ahead has a time set.');
    });

    it('without fleet:manage_own there is no Withdraw (the dispatcher would refuse it), and a free day asks nothing without fleet:manage', async () => {
        h.subsets.fleet_calendar = calendar([booking('b-req', 11, 'requested', now + 3_600_000)]);
        const { default: BookingsPage } = await import('../components/views/fleet/bookings/BookingsPage');
        render(<BookingsPage shell={{ has: (p) => p === 'fleet:manage', open: vi.fn(), meId: 1 }} />);
        await settle();
        expect(within(screen.getByTestId('bookings-waiting')).queryByRole('button', { name: 'Withdraw' })).toBeNull();
        cleanup();
        render(<BookingsPage shell={{ has: () => false, open: vi.fn(), meId: 1 }} />);
        await settle();
        const free = screen.getAllByRole('gridcell').find((c) => c.getAttribute('aria-label')?.includes('Nothing booked'));
        expect(free).toBeTruthy();
        expect(screen.getAllByRole('gridcell').some((c) => c.getAttribute('aria-label')?.includes('Free'))).toBe(false);
    });

    it('a request on the officer’s own hull is theirs to answer here', async () => {
        h.subsets.fleet_calendar = calendar([booking('b-own', 11, 'requested', now + 3_600_000, { mineToAnswer: true, createdBy: 5 })]);
        h.rpc.mockResolvedValue({});
        await show();
        const waiting = screen.getByTestId('bookings-waiting');
        await act(async () => { fireEvent.click(within(waiting).getByRole('button', { name: 'Approve' })); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:answer_booking', { bookingId: 'b-own', approve: true });
    });

    it('A failed calendar read draws no grid and says so', async () => {
        h.subsets.fleet_calendar = 500;
        await show();
        expect(screen.getByTestId('bookings-unavailable')).toHaveTextContent("Couldn't read the bookings.");
        expect(screen.queryByRole('grid')).toBeNull();
    });

    it('at 390 the week is one day at a time', async () => {
        const mm = window.matchMedia;
        (window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({ matches: q.includes('max-width: 639px'), media: q, addEventListener() {}, removeEventListener() {} });
        try {
            await show();
            await everyHull();
            const grid = screen.getByRole('grid');
            expect(within(grid).getAllByRole('columnheader')).toHaveLength(2); // Hull + one day, for screen readers only
            expect(grid.querySelector('[role="row"]')).toHaveClass('sr-only');
            // One stepper: it walks the days, and past Sunday into the next week.
            const today = new Date(); const toSunday = (7 - today.getDay()) % 7;
            for (let i = 0; i < toSunday; i++) await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next day' })); });
            await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next day' })); });
            await settle();
            expect(screen.getAllByRole('gridcell')[0].getAttribute('aria-label')).toMatch(/Monday/);
            expect(screen.getByRole('button', { name: 'Back to this week' })).toBeInTheDocument();
        } finally {
            (window as unknown as { matchMedia: unknown }).matchMedia = mm;
        }
    });
});

// A refresh that fails over a list on hand keeps the list and says so; withheld is never said as a failure.
const { OperationPick, RequestDialog } = await import('../components/views/fleet/hull/HullDialogs');
const { AttachDialog } = await import('../components/views/fleet/diagrams/DiagramDialogs');
describe('The operation lists across Fleet, refreshed and withheld', () => {
    const noFailure = () => expect(document.body.textContent).not.toMatch(/couldn.t/i);

    it('Overview: rows on hand and the read unavailable: the rows stand with the refresh line and Try again', async () => {
        h.page = 'overview';
        h.opsUnavailable = true;
        await show();
        const ops = screen.getByTestId('overview-ops');
        expect(ops).toHaveTextContent('Op RUSTED CROWN');
        expect(ops).not.toHaveTextContent("Couldn't read the operations.");
        const line = within(ops).getByTestId('ops-refresh-failed');
        expect(line).toHaveTextContent("Couldn't refresh.");
        h.refreshOps.mockClear();
        await act(async () => { fireEvent.click(within(line).getByRole('button', { name: 'Try again' })); });
        expect(h.refreshOps).toHaveBeenCalledTimes(1);
    });

    it("The Overview's Try again goes when pressed: focus is on the block's heading, never the body", async () => {
        h.page = 'overview';
        h.opsUnavailable = true;
        await show();
        const ops = screen.getByTestId('overview-ops');
        const again = within(within(ops).getByTestId('ops-refresh-failed')).getByRole('button', { name: 'Try again' });
        again.focus();
        h.refreshOps.mockImplementationOnce(() => new Promise<undefined>(() => undefined));
        await act(async () => { fireEvent.click(again); });
        await settle();
        expect(within(ops).queryByTestId('ops-refresh-failed')).toBeNull();
        expect(document.activeElement).toBe(within(ops).getByRole('heading', { name: 'Operations coming up' }));
    });

    it("The hull dialog's operation pick: Try again goes when pressed and focus stays inside the dialog, on its title", async () => {
        h.opsUnavailable = true;
        render(<RequestDialog hull={{ id: 7, name: 'Mercy', shipModel: 'Cutlass Red' } as never} standing={null} busy={false} onClose={() => undefined} run={async () => true} />);
        await settle();
        const dialog = screen.getByRole('dialog');
        const again = within(within(dialog).getByTestId('ops-refresh-failed')).getByRole('button', { name: 'Try again' });
        again.focus();
        h.refreshOps.mockImplementationOnce(() => new Promise<undefined>(() => undefined));
        await act(async () => { fireEvent.click(again); });
        await settle();
        expect(within(dialog).queryByTestId('ops-refresh-failed')).toBeNull();
        expect(dialog.contains(document.activeElement)).toBe(true);
        expect(document.activeElement?.tagName).toBe('H2');
    });

    it('The ORBAT attach: Try again goes when pressed and focus stays inside the dialog, on its title', async () => {
        h.opsUnavailable = true;
        render(<AttachDialog diagram={{ id: 'd-1', name: 'Wing' }} runsAll meId={1} busy={false} onClose={() => undefined} run={async () => null} />);
        await settle();
        const dialog = screen.getByRole('dialog');
        const again = within(within(dialog).getByTestId('ops-refresh-failed')).getByRole('button', { name: 'Try again' });
        again.focus();
        h.refreshOps.mockImplementationOnce(() => new Promise<undefined>(() => undefined));
        await act(async () => { fireEvent.click(again); });
        await settle();
        expect(within(dialog).queryByTestId('ops-refresh-failed')).toBeNull();
        expect(dialog.contains(document.activeElement)).toBe(true);
        expect(document.activeElement?.tagName).toBe('H2');
    });

    it('the operation pick: rows on hand stay with the refresh line; withheld says the viewer cannot see them, no failure', async () => {
        h.opsUnavailable = true;
        const view = render(<OperationPick value="" onChange={() => undefined} />);
        await settle();
        expect(screen.getByRole('option', { name: /RUSTED CROWN/ })).toBeInTheDocument();
        expect(screen.getByTestId('ops-refresh-failed')).toHaveTextContent("Couldn't refresh.");
        view.unmount();
        h.opsUnavailable = false;
        h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage']);
        render(<OperationPick value="" onChange={() => undefined} />);
        await settle();
        expect(screen.getByTestId('ops-withheld')).toHaveTextContent("You can't see the operations.");
        expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
        noFailure();
    });

    it('the ORBAT attach: rows on hand stay with the refresh line; withheld names no failure', async () => {
        h.opsUnavailable = true;
        const view = render(<AttachDialog diagram={{ id: 'd-1', name: 'Wing' }} runsAll meId={1} busy={false} onClose={() => undefined} run={async () => null} />);
        await settle();
        expect(screen.getByRole('option', { name: 'RUSTED CROWN' })).toBeInTheDocument();
        expect(screen.getByTestId('ops-refresh-failed')).toHaveTextContent("Couldn't refresh.");
        view.unmount();
        h.opsUnavailable = false;
        h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage']);
        render(<AttachDialog diagram={{ id: 'd-1', name: 'Wing' }} runsAll meId={1} busy={false} onClose={() => undefined} run={async () => null} />);
        await settle();
        expect(screen.getByTestId('ops-withheld')).toHaveTextContent("You can't see the operations.");
        noFailure();
    });

    it("Hulls: an address's operation the viewer is sent no operations for is said, never as a failure", async () => {
        h.page = 'hulls';
        h.query = { op: OP };
        h.ops = [];
        h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage']);
        await show();
        expect(screen.getByTestId('hulls-op-withheld')).toHaveTextContent("You can't see the operations, so the list is read for now.");
        expect(document.body.textContent).not.toMatch(/Couldn.t read the operations/);
    });
});

describe('the roster card everywhere: Needs you names who holds a late loan and who marked a repair with the chip’s link and card', () => {
    it('the late loan’s holder and the repair’s marker each open their record, on the record’s own gate', async () => {
        h.page = 'overview';
        h.perms.add('user:view:roster'); // the record's own gate: the Personnel row's
        const loan = { id: 'a1000000-0000-4000-8000-0000000000d1', userShipId: 31, source: 'issued', borrowerId: 7, borrowerLabel: null, lentById: 3, issuedAt: at(now - 9 * DAY), dueAt: at(now - 2 * DAY),
            conditionOut: 'flyable', note: null, extendedCount: 0, nudgedAt: null, state: 'overdue', daysOverdue: 2 };
        h.subsets.fleet_loans = loans([{ hull: hull(31, 'MERCY', { lentOut: true, claimLevel: 'loanable' }), loan, can: { returnLoan: true, extendLoan: true, nudgeLoan: true, nameBorrower: false } }]);
        const { MemberChipRosterContext, EMPTY_MEMBER_CHIP_ROSTER } = await import('../components/shared/ui');
        const byId = new Map([[7, { id: 7, name: 'Bea Borrow' }], [5, { id: 5, name: 'Rae Marker' }]]);
        render(<MemberChipRosterContext value={{ ...EMPTY_MEMBER_CHIP_ROSTER, byId: byId as never }}><FleetManagerView /></MemberChipRosterContext>);
        await settle();
        const block = screen.getByTestId('overview-needs-you');
        expect(within(block.querySelector('[data-need="loan"]') as HTMLElement).getByRole('link', { name: "Open Bea Borrow's record" })).toBeInTheDocument();
        expect(within(block.querySelector('[data-need="repair"]') as HTMLElement).getByRole('link', { name: "Open Rae Marker's record" })).toBeInTheDocument();
    });
});
