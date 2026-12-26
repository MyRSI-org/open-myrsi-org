import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as renderBare, screen, fireEvent, within, waitFor, cleanup } from '@testing-library/react';

// WHY THIS TEST EXISTS
// --------------------
// The centre. A task is not a message: the bell counts OWED WORK, never unread; "Needs you" is
// oldest first and says how many others could clear it; "Happened" folds same-source fyi rows
// at read time; a resolved row fades and names who acted; an open action is never offered
// "Remove"; every row opens its record through the view gate (the old bell did
// `setActiveView(n.link as any)` ungated — the defect); and the pointer line is always there.
// The spine and every feature context the hook reads are mocked; the kit (OwedRow, Popover,
// TabStrip, StatusChip) is real, so a status word that is not registered would throw here.

const {
    spine, gate, nav, addToast, getServiceRequest, rpcAction, getStateSubset, hr, fmt,
} = vi.hoisted(() => ({
    spine: {
        notifications: [] as unknown[],
        unreadCount: 0,
        openActionCount: 0,
        loaded: true,
        failed: false,
        refresh: vi.fn(async () => undefined),
        markRead: vi.fn(async () => undefined),
        markAllRead: vi.fn(async () => undefined),
        deleteNotification: vi.fn(async () => undefined),
        // Clear read (the held read notices, and the act).
        clearableCount: 0,
        clearRead: vi.fn(async (): Promise<number | null> => 0),
    },
    gate: { perms: new Set<string>(), role: 'Member', features: {} as Record<string, unknown>, governmentsEnabled: false, elections: [] as unknown[], refuseNeedsYou: false },
    nav: { setActiveView: vi.fn(), viewRequestDetails: vi.fn(), setSelectedBulletin: vi.fn(), openGovernment: vi.fn(), openMe: vi.fn() },
    addToast: vi.fn(),
    getServiceRequest: vi.fn(),
    // The hook's lazy RPC (`marketplace:my_contracts`); answers nothing by default.
    rpcAction: vi.fn<(action: string, payload?: unknown) => Promise<unknown>>(async () => []),
    // The hook's lazy subset read.
    getStateSubset: vi.fn<(subset: string) => Promise<unknown>>(async () => ({ changedForMe: { state: 'ok', data: { rows: [], meta: null } } })),
    hr: { hrApplicants: [] as unknown[] },
    fmt: Object.assign((iso?: string | null) => String(iso ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));

vi.mock('../contexts/PersistentNotificationsContext', () => ({
    usePersistentNotifications: () => spine,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: [], orgMeta: { features: gate.features }, rpcAction }),
}));
vi.mock('../contexts/HRContext', () => ({
    useHR: () => ({ hrApplicants: hr.hrApplicants }),
}));
vi.mock('../contexts/IntelContext', () => ({
    useIntel: () => ({ activeBulletins: [] }),
}));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({ governmentElections: gate.elections, governmentsFeatureConfig: { enabled: gate.governmentsEnabled } }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, role: gate.role }, hasPermission: (p: string) => gate.perms.has(p) }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => nav,
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast }),
}));
// The view gate is real; one test makes it refuse the Needs-you page, to see the bell's way there follow it.
vi.mock('../lib/viewGates', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/viewGates')>();
    return { ...real, canOpenView: (view: string, ctx: Parameters<typeof real.canOpenView>[1]) => (view === 'needs-you' && gate.refuseNeedsYou ? false : real.canOpenView(view, ctx)) };
});
vi.mock('../services/apiService', () => ({
    default: { getServiceRequest: (...args: unknown[]) => getServiceRequest(...args), getStateSubset: (subset: string) => getStateSubset(subset) },
}));

import HeaderNotificationsBell, { WHAT_REACHES_ME_CLIENT_HREF, WHAT_REACHES_ME_HREF } from '../components/layout/HeaderNotificationsBell';
import { ActionRequiredProvider } from '../contexts/ActionRequiredProvider';
import { formatAddress, parseAddress } from '../lib/addressable';
import NeedsYouRail from '../components/views/home/NeedsYouRail';
import NeedsYouPage from '../components/views/needsYou/NeedsYouPage';
import { NOTIFICATION_POINTER_LINE } from '../lib/notificationSpine';
import type { PersistentNotification } from '../types';

/** The bell and the rail take the one feed DashboardApp mounts. */
const render = (ui: React.ReactElement) => renderBare(ui, { wrapper: ActionRequiredProvider });

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// A real service-request id (`SR-` + six base-36 chars, upper-case) — the shape lib/addressable.ts accepts.
const REQ = 'SR-A1B2C3';
const ORDER_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const ORDER_B = 'aaaaaaaa-0000-4000-8000-000000000002';
const ORDER_C = 'aaaaaaaa-0000-4000-8000-000000000003';
const ORDER_D = 'aaaaaaaa-0000-4000-8000-000000000004';
/** One row of the strip's "changed for me" line, as the server's orders reader writes it. */
const order = (id: string, title: string, ageMs: number, issuerId = 9) => ({
    id, number: null, title, status: 'active', effectiveAt: null, expiresAt: null,
    issuedAt: new Date(Date.now() - ageMs).toISOString(), revokedAt: null, createdAt: new Date(Date.now() - ageMs).toISOString(),
    issuer: { id: issuerId, name: 'Issuer', avatarUrl: null }, issuerOffice: null, appliesToAll: true, appliesTo: [],
});
/** The bell's part read: the line, and which of its orders the spine already told about (judged on the server). */
const changed = (rows: unknown[], notified: string[] = []) => ({
    changedForMe: { state: 'ok', data: { rows, meta: null } },
    notifiedOrders: { state: 'ok', data: notified },
});

let nextId = 100;
const row = (over: Partial<PersistentNotification> & { agoMs: number }): PersistentNotification => {
    const { agoMs, ...rest } = over;
    return {
        id: nextId++,
        type: 'push',
        title: 'A notice',
        body: '',
        link: null,
        metadata: {},
        readAt: null,
        createdAt: new Date(Date.now() - agoMs).toISOString(),
        kind: 'fyi',
        category: 'about_me',
        source: null,
        sourceId: null,
        resolvedAt: null,
        resolvedBy: null,
        voice: null,
        recipients: null,
        ...rest,
    };
};

/** The brief's fixture: 2 open actions (one held by 9), 1 resolved by a member, 1 by the system, 13 fyi of which 12 fold. */
function fixture() {
    const groupAction = row({
        id: 1, kind: 'action', category: 'work', source: 'finance', sourceId: '42', type: 'finance',
        title: 'A deposit is awaiting confirmation', link: 'finances', recipients: 9, agoMs: 6 * DAY,
    });
    const soloAction = row({
        id: 2, kind: 'action', category: 'work', source: 'qm', sourceId: '7', type: 'qm_issuance',
        title: 'A kit issuance has been requested', link: 'quartermaster', recipients: 1, agoMs: 2 * DAY,
    });
    const resolvedByUser = row({
        id: 3, kind: 'action', category: 'work', source: 'warehouse', sourceId: '9', type: 'warehouse',
        title: 'A stock withdrawal has been requested', link: 'warehouse', recipients: 3, agoMs: 5 * DAY,
        resolvedAt: new Date(Date.now() - 4 * DAY).toISOString(), resolvedBy: { by: 'user', userId: 7, name: 'Cdr Vale' }, readAt: new Date().toISOString(),
    });
    const resolvedBySystem = row({
        id: 4, kind: 'action', category: 'work', source: 'academy', sourceId: '11', type: 'academy_recommended',
        title: 'A student has been recommended for certification', link: 'academy', recipients: 2, agoMs: 3 * DAY,
        resolvedAt: new Date(Date.now() - 2 * DAY).toISOString(), resolvedBy: { by: 'system', reason: 'withdrawn' }, readAt: new Date().toISOString(),
    });
    // Twelve request notices in the last hour: one source, one category → one row.
    const folded: PersistentNotification[] = [];
    for (let i = 0; i < 12; i++) {
        folded.push(row({
            id: 10 + i, kind: 'fyi', category: 'ops_duty', source: 'request', sourceId: REQ, type: 'request',
            title: `Request update ${i + 1}`, body: 'A request you are assigned to changed.',
            link: `?view=request-detail&request=${REQ}`, agoMs: 5 * MIN + i * 4 * MIN,
        }));
    }
    const lone = row({
        id: 30, kind: 'fyi', category: 'work', source: 'hr', sourceId: 'app-1', type: 'hr_assignment',
        title: 'A case was assigned to you', link: 'hr', agoMs: 3 * HOUR,
    });
    return { groupAction, soloAction, resolvedByUser, resolvedBySystem, folded, lone };
}

function loadFixture() {
    const f = fixture();
    spine.notifications = [f.soloAction, f.resolvedBySystem, ...f.folded, f.groupAction, f.lone, f.resolvedByUser];
    spine.unreadCount = 15;   // 2 open actions + 13 fyi
    spine.openActionCount = 2;
    return f;
}

const openBell = () => {
    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
    return screen.getByRole('dialog', { name: 'Notifications' });
};

const rowsIn = (section: HTMLElement) => within(section).getAllByRole('listitem');
/** The open control is the row's first button; Remove, when offered, is its sibling. */
const openButton = (r: HTMLElement) => within(r).getAllByRole('button')[0];

beforeEach(() => {
    nextId = 100;
    spine.notifications = [];
    spine.unreadCount = 0;
    spine.openActionCount = 0;
    spine.loaded = true;
    spine.failed = false;
    spine.refresh.mockClear();
    spine.markRead.mockClear();
    spine.markAllRead.mockClear();
    spine.deleteNotification.mockClear();
    spine.clearableCount = 0;
    spine.clearRead.mockReset();
    spine.clearRead.mockResolvedValue(0);
    gate.refuseNeedsYou = false;
    gate.perms = new Set();
    gate.role = 'Member';
    gate.features = {};
    gate.governmentsEnabled = false;
    gate.elections = [];
    nav.setActiveView.mockReset();
    nav.openGovernment.mockReset();
    nav.openMe.mockReset();
    getStateSubset.mockReset();
    nav.viewRequestDetails.mockReset();
    nav.setSelectedBulletin.mockReset();
    addToast.mockReset();
    getServiceRequest.mockReset();
    rpcAction.mockReset();   // back to the `[]` default (vi.fn(impl) restores it)
    hr.hrApplicants = [];
});

// rel-screen: on a phone 70vh is the viewport behind the browser's bars, so the panel's foot ran under them.
describe('HeaderNotificationsBell — the panel fits the visible screen', () => {
    it('is capped at a share of the visible viewport (dvh), never of the one behind the bars (vh)', () => {
        loadFixture();
        render(<HeaderNotificationsBell />);
        const caps = [...openBell().classList].filter((c) => /^max-h-/.test(c));
        expect(caps).toEqual(['max-h-[70dvh]']);
    });
});

describe('HeaderNotificationsBell — the badge counts owed work', () => {
    it('shows the open action count, not the unread count, and names it for a screen reader', () => {
        loadFixture();
        render(<HeaderNotificationsBell />);
        expect(screen.getByTestId('bell-badge')).toHaveTextContent('2');
        expect(screen.getByRole('button', { name: 'Notifications, 2 need you' })).toBeInTheDocument();
        // 15 unread, and the badge says 2: unread is not what the bell counts.
        expect(screen.queryByText('15')).toBeNull();
    });

    it('shows nothing at zero — no badge, no count in the name', () => {
        spine.unreadCount = 4;   // unread alone earns no badge
        render(<HeaderNotificationsBell />);
        expect(screen.queryByTestId('bell-badge')).toBeNull();
        expect(screen.getByRole('button', { name: 'Notifications' })).toBeInTheDocument();
    });

    it('adds the computed action items to the spine count (the one People Ops item, from people_needs_you)', async () => {
        loadFixture();
        gate.perms = new Set(['hr:view', 'hr:recruiter']);
        getStateSubset.mockImplementation(async (subset) => (subset === 'people_needs_you&view=home' ? { peopleNeedsYou: { owed: { rows: [], meta: null, more: false }, interviews: { rows: [{ id: 'i1', withheld: false, applicationId: 'c1', candidateName: 'Cand', scheduledAt: '2099-01-01T00:00:00Z', completedAt: null, status: 'Scheduled', templateId: null, interviewerId: 1, panelIds: [] }], meta: null, more: false }, owned: null, unclaimed: null, month: null } } : {}));
        render(<HeaderNotificationsBell />);
        await waitFor(() => expect(screen.getByTestId('bell-badge')).toHaveTextContent('3'));
    });

    it('carries animate-rise and no pulse class (one animation, no pulsing bell)', () => {
        loadFixture();
        render(<HeaderNotificationsBell />);
        const badge = screen.getByTestId('bell-badge');
        expect(badge.className).toContain('animate-rise');
        expect(badge.className).not.toContain('animate-pulse');
        expect(document.querySelector('.animate-pulse, .animate-pulse-live')).toBeNull();
    });

    it('rises once: a count change updates the same badge node in place, so the rise does not replay', () => {
        loadFixture();
        const { rerender } = render(<HeaderNotificationsBell />);
        const before = screen.getByTestId('bell-badge');
        expect(before).toHaveTextContent('2');
        spine.openActionCount = 3;
        rerender(<HeaderNotificationsBell />);
        const after = screen.getByTestId('bell-badge');
        expect(after).toHaveTextContent('3');
        // The same DOM node — not unmounted and remounted, which is what would replay the CSS rise.
        expect(after).toBe(before);
        expect(after.className).toContain('animate-rise');
    });

    it('a fresh order is read, not owed (29b): no badge, and it lands under Happened', async () => {
        gate.governmentsEnabled = true;
        gate.perms = new Set(['gov:view']);
        getStateSubset.mockImplementation(async (subset) => (subset === 'gov_citizen&part=changed' ? changed([order(ORDER_A, 'Fleet-wide comms blackout', 2 * HOUR)]) : {}));
        render(<HeaderNotificationsBell />);
        const dialog = openBell();
        // The order arrives from its lazy RPC; the negative assertions mean nothing until it has.
        const happened = await within(dialog).findByRole('region', { name: 'Happened' });
        expect(within(happened).getByText('HAPPENED · NEWEST FIRST')).toBeInTheDocument();
        const rows = rowsIn(happened);
        expect(rows).toHaveLength(1);
        expect(within(rows[0]).getByText('A new order applies to you')).toBeInTheDocument();
        expect(within(rows[0]).getByText('Fleet-wide comms blackout')).toBeInTheDocument();
        expect(within(rows[0]).getByText('FYI')).toBeInTheDocument();
        // Nothing owed: no Needs you section, a zero pill, no badge, no count in the name.
        expect(within(dialog).queryByRole('region', { name: 'Needs you' })).toBeNull();
        expect(within(dialog).getAllByRole('tab').map((t) => t.textContent)).toEqual(['All1', 'Needs you0', 'Unread0']);
        expect(screen.queryByTestId('bell-badge')).toBeNull();
        expect(screen.getByRole('button', { name: 'Notifications' })).toBeInTheDocument();
        // The row opens the order's own record, never the bare view; the read was the member's own line.
        fireEvent.click(openButton(rows[0]));
        expect(nav.openGovernment).toHaveBeenCalledWith('orders', { kind: 'order', id: ORDER_A });
        expect(nav.setActiveView).not.toHaveBeenCalled();
        expect(getStateSubset.mock.calls.map(([sub]) => sub)).toEqual(['gov_citizen&part=changed']);
        expect(rpcAction.mock.calls.map(([a]) => a)).not.toContain('gov:list_orders');
    });

    it('an order is said once: not the member\'s own, not one the spine already told, not one older than 48 hours', async () => {
        gate.governmentsEnabled = true;
        gate.perms = new Set(['gov:view']);
        // The spine's row for ORDER_B is NOT on the member's inbox page (not landed, fallen off it, or removed): the
        // server's told-check decides, so the line is still never said twice.
        spine.notifications = [];
        getStateSubset.mockImplementation(async () => changed([
            order(ORDER_A, 'Mine', HOUR, 1),
            order(ORDER_B, 'Told by the spine', HOUR),
            order(ORDER_C, 'Three days old', 72 * HOUR),
            order(ORDER_D, 'Fresh and new', HOUR),
        ], [ORDER_B]));
        render(<HeaderNotificationsBell />);
        const dialog = openBell();
        await within(dialog).findByText('Fresh and new');
        for (const gone of ['Mine', 'Told by the spine', 'Three days old']) expect(within(dialog).queryByText(gone)).toBeNull();
    });

    it('a line the server could not read adds nothing (never a guess), and without gov:view nothing is read at all', async () => {
        gate.governmentsEnabled = true;
        gate.perms = new Set(['gov:view']);
        getStateSubset.mockImplementation(async () => ({ changedForMe: { state: 'unavailable' }, notifiedOrders: { state: 'unavailable' } }));
        render(<HeaderNotificationsBell />);
        await waitFor(() => expect(getStateSubset).toHaveBeenCalledTimes(1));
        expect(within(openBell()).queryByText('A new order applies to you')).toBeNull();
    });

    it('a told-check the server could not make adds nothing: the order may already have been told', async () => {
        gate.governmentsEnabled = true;
        gate.perms = new Set(['gov:view']);
        getStateSubset.mockImplementation(async () => ({ ...changed([order(ORDER_A, 'Maybe told', HOUR)]), notifiedOrders: { state: 'unavailable' } }));
        render(<HeaderNotificationsBell />);
        await waitFor(() => expect(getStateSubset).toHaveBeenCalledTimes(1));
        await Promise.resolve();
        expect(within(openBell()).queryByText('Maybe told')).toBeNull();
    });

    it('a later read that fails clears the line: an order shown before is not vouched for any more', async () => {
        gate.governmentsEnabled = true;
        gate.perms = new Set(['gov:view']);
        getStateSubset.mockImplementationOnce(async () => changed([order(ORDER_A, 'Soon revoked', HOUR)]));
        render(<HeaderNotificationsBell />);
        const dialog = openBell();
        await within(dialog).findByText('Soon revoked');
        getStateSubset.mockImplementation(async () => { throw new Error('Forbidden'); });
        const realNow = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(realNow + 3 * 60 * 1000);
        try {
            fireEvent(document, new Event('visibilitychange'));
            await waitFor(() => expect(getStateSubset).toHaveBeenCalledTimes(2));
            await waitFor(() => expect(within(dialog).queryByText('Soon revoked')).toBeNull());
        } finally {
            clock.mockRestore();
        }
    });

    it('without gov:view, or with Government off, the order line is never read', () => {
        gate.governmentsEnabled = true;
        gate.perms = new Set(['gov:participate']);
        const { unmount } = render(<HeaderNotificationsBell />);
        unmount();
        gate.governmentsEnabled = false;
        gate.perms = new Set(['gov:view']);
        render(<HeaderNotificationsBell />);
        expect(getStateSubset).not.toHaveBeenCalled();
    });

    it('the "Cast your vote" fallback opens the election\'s own record', async () => {
        gate.governmentsEnabled = true;
        gate.perms = new Set(['gov:view', 'gov:participate']);
        gate.elections = [{ id: 7, title: 'Speaker', status: 'Voting', hasVoted: false, votingEnd: new Date(Date.now() + DAY).toISOString(), votingStart: new Date(Date.now() - HOUR).toISOString() }];
        render(<HeaderNotificationsBell />);
        const needs = within(openBell()).getByRole('region', { name: 'Needs you' });
        const rows = rowsIn(needs);
        expect(within(rows[0]).getByText('Cast your vote')).toBeInTheDocument();
        fireEvent.click(openButton(rows[0]));
        expect(nav.openGovernment).toHaveBeenCalledWith('elections', { kind: 'election', id: '7' });
    });

    it('A pending application of your own is on your record\'s Requests tab, never a bell row: no badge, nothing listed', () => {
        gate.perms = new Set(['hr:view']);   // an applicant, not HR staff
        hr.hrApplicants = [{ id: 'a1', status: 'Applied', linkedUserId: 1 }];
        render(<HeaderNotificationsBell />);
        expect(screen.queryByTestId('bell-badge')).toBeNull();
        const dialog = openBell();
        expect(within(dialog).queryByText('1 application in progress')).toBeNull();
        expect(within(dialog).queryByRole('region', { name: 'Needs you' })).toBeNull();
    });
});

describe('HeaderNotificationsBell — Needs you', () => {
    it('sorts oldest first and says how many people can do it', () => {
        loadFixture();
        const panel = () => openBell();
        render(<HeaderNotificationsBell />);
        const dialog = panel();
        const needs = within(dialog).getByRole('region', { name: 'Needs you' });
        expect(within(needs).getByText('NEEDS YOU · 2 · OLDEST WAITING 6 DAYS')).toBeInTheDocument();
        const rows = rowsIn(needs);
        expect(rows).toHaveLength(2);
        // 6 days old before 2 days old.
        expect(within(rows[0]).getByText('A deposit is awaiting confirmation')).toBeInTheDocument();
        expect(within(rows[1]).getByText('A kit issuance has been requested')).toBeInTheDocument();
        // The diffusion line, and the ownership word derived from recipients.
        expect(within(rows[0]).getByText('9 people can do this · nobody has yet')).toBeInTheDocument();
        expect(within(rows[0]).getByText("YOURS AND 8 OTHERS'")).toBeInTheDocument();
        expect(within(rows[1]).getByText('YOURS')).toBeInTheDocument();
        expect(within(rows[0]).getAllByText('Action').length).toBeGreaterThan(0);
    });

    it('An owed row whose holders were not counted never says YOURS, nor how many people can do it', () => {
        const f = fixture();
        spine.notifications = [{ ...f.soloAction, recipients: null }];
        spine.unreadCount = 1;
        spine.openActionCount = 1;
        render(<HeaderNotificationsBell />);
        const [owed] = rowsIn(within(openBell()).getByRole('region', { name: 'Needs you' }));
        expect(within(owed).getByText('A kit issuance has been requested')).toBeInTheDocument();
        expect(within(owed).queryByText(/YOURS/)).toBeNull();
        expect(within(owed).queryByText(/people can do this/)).toBeNull();
    });

    it('never offers Remove on an open action', () => {
        loadFixture();
        render(<HeaderNotificationsBell />);
        const needs = within(openBell()).getByRole('region', { name: 'Needs you' });
        expect(within(needs).queryByRole('button', { name: 'Remove' })).toBeNull();
    });
});

describe('HeaderNotificationsBell — Happened', () => {
    it('folds the twelve same-source fyi rows into one; the three newest of what is left are drawn, the rest on Needs you (w6-needs)', () => {
        loadFixture();
        render(<HeaderNotificationsBell />);
        const happened = within(openBell()).getByRole('region', { name: 'Happened' });
        expect(within(happened).getByText('HAPPENED · NEWEST FIRST')).toBeInTheDocument();
        const rows = rowsIn(happened);
        // The fold, the lone notice and the newer resolved row; the oldest (Cdr Vale's) waits on the page.
        expect(rows).toHaveLength(3);
        expect(within(happened).queryByText('Cdr Vale cleared it')).toBeNull();
        // Newest first: the fold's head (5 minutes ago) leads.
        expect(within(rows[0]).getByText('GROUPED · 12')).toBeInTheDocument();
        expect(within(rows[0]).getByText('Request update 1')).toBeInTheDocument();
        expect(screen.queryByText('Request update 2')).toBeNull();
        expect(within(happened).getAllByText('FYI')).toHaveLength(2);
    });

    it('renders a resolved row faded, as Resolved, naming who acted', () => {
        const f = loadFixture();
        // Both resolved rows among the three newest the panel draws.
        spine.notifications = spine.notifications.filter((n) => n !== f.lone);
        render(<HeaderNotificationsBell />);
        const happened = within(openBell()).getByRole('region', { name: 'Happened' });
        expect(happened.querySelectorAll('[data-status="Resolved"]')).toHaveLength(2);
        expect(within(happened).getByText('Cdr Vale cleared it')).toBeInTheDocument();
        expect(within(happened).getByText('This was withdrawn')).toBeInTheDocument();
        expect(within(happened).getAllByText('NOT DELETED')).toHaveLength(2);
        const vale = within(happened).getByText('Cdr Vale cleared it').closest('[role="listitem"]');
        expect(vale?.className).toContain('opacity-(--sf-fade)');
    });

    it("a fyi row's Remove deletes the notice — every row of a fold, each the member's own copy", async () => {
        loadFixture();
        render(<HeaderNotificationsBell />);
        const happened = within(openBell()).getByRole('region', { name: 'Happened' });
        const rows = rowsIn(happened);
        const lone = rows.find((r) => within(r).queryByText('A case was assigned to you') !== null);
        expect(lone).toBeDefined();
        if (!lone) return;
        fireEvent.click(within(lone).getByRole('button', { name: 'Remove' }));
        await waitFor(() => expect(spine.deleteNotification).toHaveBeenCalledWith(30));
        expect(spine.deleteNotification).toHaveBeenCalledTimes(1);

        fireEvent.click(within(rows[0]).getByRole('button', { name: 'Remove' }));
        await waitFor(() => expect(spine.deleteNotification).toHaveBeenCalledTimes(13));
        for (let i = 0; i < 12; i++) expect(spine.deleteNotification).toHaveBeenCalledWith(10 + i);
        // Removing a notice never navigated.
        expect(nav.setActiveView).not.toHaveBeenCalled();
        expect(getServiceRequest).not.toHaveBeenCalled();
    });
});

describe('HeaderNotificationsBell — opening a row', () => {
    it("a fold's head marks only itself read, then opens the record by id through the gated fetcher", async () => {
        loadFixture();
        getServiceRequest.mockResolvedValue({ id: REQ, serviceType: 'Rescue' });
        render(<HeaderNotificationsBell />);
        const dialog = openBell();
        const happened = within(dialog).getByRole('region', { name: 'Happened' });
        fireEvent.click(openButton(rowsIn(happened)[0]));
        expect(spine.markRead).toHaveBeenCalledTimes(1);
        expect(spine.markRead).toHaveBeenCalledWith([10]);
        expect(getServiceRequest).toHaveBeenCalledWith(REQ);
        await waitFor(() => expect(nav.viewRequestDetails).toHaveBeenCalledWith({ id: REQ, serviceType: 'Rescue' }));
        expect(nav.setActiveView).not.toHaveBeenCalled();
        expect(addToast).not.toHaveBeenCalled();
        // The row click closed the panel.
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('a view the gate refuses toasts and never navigates', () => {
        loadFixture();   // the 6-day action links to `finances`; no finance:view, feature off
        render(<HeaderNotificationsBell />);
        const needs = within(openBell()).getByRole('region', { name: 'Needs you' });
        fireEvent.click(openButton(rowsIn(needs)[0]));
        expect(spine.markRead).toHaveBeenCalledWith([1]);
        expect(nav.setActiveView).not.toHaveBeenCalled();
        expect(addToast).toHaveBeenCalledTimes(1);
        expect(addToast.mock.calls[0][0]).toMatch(/can't be opened from here/);
        expect(addToast.mock.calls[0][3]).toEqual({ variant: 'warning' });
    });

    it('a view the gate allows opens', () => {
        loadFixture();
        gate.perms = new Set(['finance:view']);
        gate.features = { finances: { enabled: true } };
        render(<HeaderNotificationsBell />);
        const needs = within(openBell()).getByRole('region', { name: 'Needs you' });
        fireEvent.click(openButton(rowsIn(needs)[0]));
        expect(nav.setActiveView).toHaveBeenCalledWith('finances');
        expect(addToast).not.toHaveBeenCalled();
    });

    it('a row already read is not marked again', () => {
        const f = loadFixture();
        // Cdr Vale's resolved row among the three newest the panel draws.
        spine.notifications = spine.notifications.filter((n) => n !== f.lone);
        gate.perms = new Set(['warehouse:view']);
        gate.features = { warehouse: { enabled: true } };
        render(<HeaderNotificationsBell />);
        const happened = within(openBell()).getByRole('region', { name: 'Happened' });
        const vale = within(happened).getByText('Cdr Vale cleared it').closest('[role="listitem"]') as HTMLElement;
        fireEvent.click(openButton(vale));
        expect(spine.markRead).not.toHaveBeenCalled();
        expect(nav.setActiveView).toHaveBeenCalledWith('warehouse');
    });

    it('a request the server will not hand back lands on the list with a toast', async () => {
        loadFixture();
        getServiceRequest.mockResolvedValue({ id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' });   // a different row
        render(<HeaderNotificationsBell />);
        const happened = within(openBell()).getByRole('region', { name: 'Happened' });
        fireEvent.click(openButton(rowsIn(happened)[0]));
        await waitFor(() => expect(nav.setActiveView).toHaveBeenCalledWith('requests'));
        expect(nav.viewRequestDetails).not.toHaveBeenCalled();
        expect(addToast).toHaveBeenCalledTimes(1);
    });

    it('a fetch that throws lands on the list with a toast, and the app is still standing', async () => {
        loadFixture();
        getServiceRequest.mockRejectedValue(new Error('network'));
        render(<HeaderNotificationsBell />);
        const happened = within(openBell()).getByRole('region', { name: 'Happened' });
        fireEvent.click(openButton(rowsIn(happened)[0]));
        await waitFor(() => expect(nav.setActiveView).toHaveBeenCalledWith('requests'));
        expect(nav.viewRequestDetails).not.toHaveBeenCalled();
        expect(addToast.mock.calls[0][0]).toMatch(/did not answer/);
    });
});

describe('HeaderNotificationsBell — a grouped notice expands', () => {
    const OTHER_REQ = 'SR-Z9Y8X7';
    /** Two request notices within the hour, about two different requests. */
    function twoRequests() {
        const newer = row({ id: 60, kind: 'fyi', category: 'ops_duty', source: 'request', sourceId: REQ, type: 'request', title: 'Unit dispatched', link: `?view=request-detail&request=${REQ}`, agoMs: 5 * MIN });
        const older = row({ id: 61, kind: 'fyi', category: 'ops_duty', source: 'request', sourceId: OTHER_REQ, type: 'request', title: 'Request closed', link: `?view=request-detail&request=${OTHER_REQ}`, agoMs: 20 * MIN });
        spine.notifications = [newer, older];
        spine.unreadCount = 2;
        return { newer, older };
    }

    it('collapsed, the fold names its head alone; Expand lists the rest, Collapse folds it again', () => {
        twoRequests();
        render(<HeaderNotificationsBell />);
        const happened = within(openBell()).getByRole('region', { name: 'Happened' });
        expect(within(happened).getByText('GROUPED · 2')).toBeInTheDocument();
        expect(within(happened).queryByText('Request closed')).toBeNull();
        const toggle = within(happened).getByRole('button', { name: 'Expand the 2 grouped notices' });
        expect(toggle).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(toggle);
        const list = within(happened).getByRole('list', { name: 'Grouped with this notice' });
        expect(within(list).getAllByRole('listitem')).toHaveLength(1);
        expect(within(list).getByRole('button', { name: /Request closed/ })).toBeInTheDocument();
        fireEvent.click(within(happened).getByRole('button', { name: 'Collapse the 2 grouped notices' }));
        expect(within(happened).queryByText('Request closed')).toBeNull();
    });

    it('a folded row opens its OWN record and marks only itself read; the head marks only the head', async () => {
        twoRequests();
        getServiceRequest.mockResolvedValue({ id: OTHER_REQ, serviceType: 'Rescue' });
        render(<HeaderNotificationsBell />);
        let happened = within(openBell()).getByRole('region', { name: 'Happened' });
        fireEvent.click(within(happened).getByRole('button', { name: /^Expand/ }));
        fireEvent.click(within(happened).getByRole('button', { name: /Request closed/ }));
        expect(spine.markRead).toHaveBeenCalledTimes(1);
        expect(spine.markRead).toHaveBeenCalledWith([61]);
        expect(getServiceRequest).toHaveBeenCalledWith(OTHER_REQ);
        await waitFor(() => expect(nav.viewRequestDetails).toHaveBeenCalledWith({ id: OTHER_REQ, serviceType: 'Rescue' }));
        // Opening it closed the panel, as a row's open does.
        expect(screen.queryByRole('dialog')).toBeNull();

        spine.markRead.mockClear();
        getServiceRequest.mockResolvedValue({ id: REQ, serviceType: 'Rescue' });
        happened = within(openBell()).getByRole('region', { name: 'Happened' });
        fireEvent.click(openButton(rowsIn(happened)[0]));
        expect(spine.markRead).toHaveBeenCalledWith([60]);
        expect(getServiceRequest).toHaveBeenLastCalledWith(REQ);
    });

    it('Remove stays a whole-fold act', async () => {
        twoRequests();
        render(<HeaderNotificationsBell />);
        const happened = within(openBell()).getByRole('region', { name: 'Happened' });
        fireEvent.click(within(happened).getByRole('button', { name: 'Remove' }));
        await waitFor(() => expect(spine.deleteNotification).toHaveBeenCalledTimes(2));
        expect(spine.deleteNotification).toHaveBeenCalledWith(60);
        expect(spine.deleteNotification).toHaveBeenCalledWith(61);
    });

    it('a lone notice and an owed row offer no Expand', () => {
        loadFixture();
        spine.notifications = spine.notifications.filter((n) => (n as PersistentNotification).source !== 'request');
        render(<HeaderNotificationsBell />);
        expect(within(openBell()).queryByRole('button', { name: /^Expand/ })).toBeNull();
    });
});

describe('HeaderNotificationsBell — nothing is said before the inbox has answered', () => {
    /** Each pill with no figure beside its word. */
    const bare = (dialog: HTMLElement) => ['All', 'Needs you', 'Unread'].every((name) => within(dialog).queryByRole('tab', { name }) !== null);

    it('while the inbox is being read: waiting rows, no count on any pill, never caught up', () => {
        spine.loaded = false;
        render(<HeaderNotificationsBell />);
        const dialog = openBell();
        expect(within(dialog).getByRole('status', { name: 'Reading your notifications' })).toBeInTheDocument();
        expect(within(dialog).getAllByTestId('bell-waiting')).toHaveLength(3);
        expect(within(dialog).queryByText("You're all caught up.")).toBeNull();
        expect(bare(dialog)).toBe(true);
        for (const pill of ['Needs you', 'Unread']) {
            fireEvent.click(within(dialog).getByRole('tab', { name: pill }));
            expect(within(dialog).queryByText("You're all caught up.")).toBeNull();
        }
    });

    it('a first read that failed says so with Try again, which asks the inbox again', () => {
        spine.loaded = false;
        spine.failed = true;
        render(<HeaderNotificationsBell />);
        const dialog = openBell();
        expect(dialog).toHaveTextContent("Couldn't read what needs you.");
        expect(within(dialog).queryByText("You're all caught up.")).toBeNull();
        expect(bare(dialog)).toBe(true);
        fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
        expect(spine.refresh).toHaveBeenCalledTimes(1);
    });

    it("an empty inbox is not caught up until People Ops has answered too; the inbox's own rows and Unread stand", async () => {
        gate.perms = new Set(['hr:view']);
        let fail: (e: Error) => void = () => undefined;
        getStateSubset.mockImplementation((subset) => (subset === 'people_needs_you&view=home' ? new Promise((_res, rej) => { fail = rej; }) : Promise.resolve({})));
        const f = fixture();
        spine.notifications = [f.lone];
        spine.unreadCount = 1;
        render(<HeaderNotificationsBell />);
        const dialog = openBell();
        expect(within(dialog).getByRole('status', { name: 'Reading your notifications' })).toBeInTheDocument();
        expect(within(dialog).getByRole('region', { name: 'Happened' })).toHaveTextContent('HAPPENED · NEWEST FIRST');
        expect(within(dialog).getByRole('tab', { name: 'Needs you' })).toBeInTheDocument();
        expect(within(dialog).getByRole('tab', { name: /^Unread\s*1$/ })).toBeInTheDocument();
        fail(new Error('down'));
        expect(await within(dialog).findByText("Couldn't read what needs you.")).toBeInTheDocument();
        expect(within(dialog).queryByText("You're all caught up.")).toBeNull();
    });

    it('Under Unread, nothing unread held is not caught up while owed work or unread notices wait past the page', () => {
        // Owed work the server counts past the rows held (the page holds none of it): more may be waiting.
        const f = fixture();
        spine.notifications = [f.resolvedByUser];
        spine.unreadCount = 0;
        spine.openActionCount = 2;
        render(<HeaderNotificationsBell />);
        let dialog = openBell();
        fireEvent.click(within(dialog).getByRole('tab', { name: /^Unread/ }));
        expect(within(dialog).queryByText("You're all caught up.")).toBeNull();
        expect(within(within(dialog).getByTestId('bell-may-be-waiting')).getByRole('link', { name: 'More may be waiting on Needs you' })).toBeInTheDocument();
        cleanup();
        // Unread notices the server counts, none of them among the rows held.
        spine.openActionCount = 0;
        spine.unreadCount = 4;
        render(<HeaderNotificationsBell />);
        dialog = openBell();
        fireEvent.click(within(dialog).getByRole('tab', { name: /^Unread/ }));
        expect(within(dialog).queryByText("You're all caught up.")).toBeNull();
        expect(within(dialog).getByTestId('bell-may-be-waiting')).toBeInTheDocument();
    });

    it('answered and empty: caught up, with its zeros', () => {
        render(<HeaderNotificationsBell />);
        const dialog = openBell();
        expect(within(dialog).getByText("You're all caught up.")).toBeInTheDocument();
        expect(within(dialog).getByRole('tab', { name: /^All\s*0$/ })).toBeInTheDocument();
    });
});

describe('HeaderNotificationsBell — chrome', () => {
    it('the pointer line is there with an empty inbox', () => {
        render(<HeaderNotificationsBell />);
        const dialog = openBell();
        expect(within(dialog).getByText("You're all caught up.")).toBeInTheDocument();
        expect(within(dialog).getByText(NOTIFICATION_POINTER_LINE)).toBeInTheDocument();
        expect(within(dialog).queryByRole('button', { name: 'Mark all read' })).toBeNull();
    });

    it('and with a full one', () => {
        loadFixture();
        render(<HeaderNotificationsBell />);
        const dialog = openBell();
        expect(within(dialog).queryByText("You're all caught up.")).toBeNull();
        expect(within(dialog).getByText(NOTIFICATION_POINTER_LINE)).toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Mark all read' }));
        expect(spine.markAllRead).toHaveBeenCalledTimes(1);
    });

    it('the pills carry counts and filter the two sections', () => {
        loadFixture();
        render(<HeaderNotificationsBell />);
        const dialog = openBell();
        const tabs = within(dialog).getAllByRole('tab');
        expect(tabs.map((t) => t.textContent)).toEqual(['All6', 'Needs you2', 'Unread15']);

        fireEvent.click(within(dialog).getByRole('tab', { name: /Needs you/ }));
        expect(within(dialog).getByRole('region', { name: 'Needs you' })).toBeInTheDocument();
        expect(within(dialog).queryByRole('region', { name: 'Happened' })).toBeNull();

        fireEvent.click(within(dialog).getByRole('tab', { name: /Unread/ }));
        // The two resolved rows are read; the fold and the lone fyi are not.
        expect(rowsIn(within(dialog).getByRole('region', { name: 'Happened' }))).toHaveLength(2);
        expect(within(dialog).queryByText('Cdr Vale cleared it')).toBeNull();
    });
});

describe('NeedsYouRail — the rail (the same feed as the bell, on the member home)', () => {
    // The rail is pinned, always first — it STAYS at zero and says so. The v15 panel hid
    // itself; a spine that disappears is a spine the member cannot learn to look at.
    it('stays at zero and says nothing is waiting', () => {
        render(<NeedsYouRail />);
        const rail = screen.getByRole('region', { name: 'Needs you' });
        expect(within(rail).getByText('Nothing is waiting on you.')).toBeInTheDocument();
        expect(within(rail).getByTestId('needs-you-count')).toHaveTextContent('0');
        expect(within(rail).queryAllByRole('listitem')).toHaveLength(0);
    });

    it('renders needs-you on compact rows, oldest first, with the count and the open word', () => {
        loadFixture();
        render(<NeedsYouRail />);
        const rail = screen.getByRole('region', { name: 'Needs you' });
        expect(within(rail).getByRole('heading', { name: 'Needs you' })).toBeInTheDocument();
        expect(within(rail).getByTestId('needs-you-count')).toHaveTextContent('2');
        const rows = rowsIn(rail);
        expect(rows).toHaveLength(2);
        expect(within(rows[0]).getByText('A deposit is awaiting confirmation')).toBeInTheDocument();
        expect(rows[0].className).toContain('min-h-11');
        // A `work` row wears the list-check tile and the REVIEW word, inside its one open button.
        expect(rows[0].querySelector('[data-tile-tone="warn"] .fa-list-check')).not.toBeNull();
        expect(within(rows[0]).getByText('REVIEW').closest('button')).toBe(openButton(rows[0]));
        // Happened never reaches the rail; an action row has no Remove.
        expect(screen.queryByText('GROUPED · 12')).toBeNull();
        expect(within(rail).queryByRole('button', { name: 'Remove' })).toBeNull();
        expect(screen.queryByText(/CRITICAL/)).toBeNull();
    });

    // Design 1a: the rail is the whole owed list — no cap, no "Show all".
    it('lists every owed row, with no cap and no show-all control', () => {
        const rows: PersistentNotification[] = [];
        for (let i = 0; i < 7; i++) {
            rows.push(row({ id: 50 + i, kind: 'action', category: 'work', source: 'finance', sourceId: String(i), title: `Owed ${i}`, link: 'finances', recipients: 1, agoMs: (i + 1) * HOUR }));
        }
        spine.notifications = rows;
        spine.openActionCount = 7;
        render(<NeedsYouRail />);
        const rail = screen.getByRole('region', { name: 'Needs you' });
        expect(rowsIn(rail)).toHaveLength(7);
        expect(within(rail).queryByRole('button', { name: /show all|show fewer/i })).toBeNull();
        // A rail row has no kind line: the one control per row is the open button.
        expect(within(rail).queryByText('Action')).toBeNull();
        expect(within(rail).queryByText('YOURS')).toBeNull();
    });

    it('an advisory never reaches the rail: a pending application of your own leaves it empty', async () => {
        gate.perms = new Set(['hr:view']);
        hr.hrApplicants = [{ id: 'a1', status: 'Applied', linkedUserId: 1 }];
        const none = { rows: [], meta: null, more: false };
        getStateSubset.mockImplementation(async (subset) => (subset === 'people_needs_you&view=home' ? { peopleNeedsYou: { owed: none, interviews: none, owned: null, unclaimed: null, month: null } } : {}));
        render(<NeedsYouRail />);
        const rail = screen.getByRole('region', { name: 'Needs you' });
        // Empty is People Ops' answer too: the rail says it once that has landed.
        expect(await within(rail).findByText('Nothing is waiting on you.')).toBeInTheDocument();
        expect(screen.queryByText('1 application in progress')).toBeNull();
    });
});

describe('The bell links to What reaches me', () => {
    it('a member: the link is the Settings tab of their own surface, a real address that round-trips, and a click opens it in place', () => {
        render(<HeaderNotificationsBell />);
        const panel = openBell();
        const link = within(panel).getByRole('link', { name: 'What reaches me' });
        expect(link).toHaveAttribute('href', WHAT_REACHES_ME_HREF);
        const address = parseAddress(WHAT_REACHES_ME_HREF);
        expect(address).toMatchObject({ view: 'me', tab: 'settings' });
        expect(formatAddress('/', address)).toBe(`/${WHAT_REACHES_ME_HREF}`);
        fireEvent.click(link);
        expect(nav.openMe).toHaveBeenCalledWith('settings');
        expect(nav.setActiveView).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog', { name: 'Notifications' })).toBeNull();
    });

    it('a Client: the link is their Settings page (they have no record surface)', () => {
        gate.role = 'Client';
        render(<HeaderNotificationsBell />);
        const link = within(openBell()).getByRole('link', { name: 'What reaches me' });
        expect(link).toHaveAttribute('href', WHAT_REACHES_ME_CLIENT_HREF);
        expect(formatAddress('/', parseAddress(WHAT_REACHES_ME_CLIENT_HREF))).toBe(`/${WHAT_REACHES_ME_CLIENT_HREF}`);
        fireEvent.click(link);
        expect(nav.setActiveView).toHaveBeenCalledWith('profile');
        expect(nav.openMe).not.toHaveBeenCalled();
    });
});

// "A way to clear/remove/delete read notifications in bulk" and "a way to get to the needs you or notification centre". Clear
// read is offered only while a read notice is held, asks nothing, says what happened inside the panel (never a toast) and
// leaves the list to the inbox's own read; Open Needs you follows the view gate.
describe('Clear read and the way to Needs you', () => {
    it('Clear read is not offered while no read notice is held (unread, owed and done rows are never cleared)', () => {
        loadFixture();
        spine.clearableCount = 0;
        render(<HeaderNotificationsBell />);
        expect(within(openBell()).queryByRole('button', { name: 'Clear read' })).toBeNull();
    });

    it('a press clears with no question asked and says how many went, in the panel; the panel stays open', async () => {
        loadFixture();
        spine.clearableCount = 3;
        spine.clearRead.mockResolvedValue(3);
        render(<HeaderNotificationsBell />);
        const panel = openBell();
        fireEvent.click(within(panel).getByRole('button', { name: 'Clear read' }));
        expect(spine.clearRead).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('alertdialog')).toBeNull();
        await waitFor(() => expect(within(panel).getByRole('status')).toHaveTextContent('Cleared 3 read alerts.'));
        expect(screen.getByRole('dialog', { name: 'Notifications' })).toBeInTheDocument();
        expect(addToast).not.toHaveBeenCalled();
    });

    it('a clear that takes the last read notice takes Clear read with it, and the keyboard lands on the outcome, inside the panel', async () => {
        spine.clearableCount = 2;
        let rerenderNow: (() => void) | null = null;
        spine.clearRead.mockImplementation(async () => {
            // As the provider does: the inbox is read again before the act answers, and nothing read is held any more.
            spine.clearableCount = 0;
            rerenderNow?.();
            return 2;
        });
        const view = render(<HeaderNotificationsBell />);
        rerenderNow = () => view.rerender(<HeaderNotificationsBell />);
        const panel = openBell();
        const button = within(panel).getByRole('button', { name: 'Clear read' });
        button.focus();
        fireEvent.click(button);
        const outcome = await within(panel).findByRole('status');
        expect(outcome).toHaveTextContent('Cleared 2 read alerts.');
        expect(within(panel).queryByRole('button', { name: 'Clear read' })).toBeNull();
        await waitFor(() => expect(document.activeElement).toBe(outcome));
        expect(panel.contains(document.activeElement)).toBe(true);
    });

    it('a reader who moved on while the clear ran keeps their place', async () => {
        spine.clearableCount = 2;
        const pending: { answer?: (cleared: number | null) => void } = {};
        spine.clearRead.mockImplementation(() => new Promise<number | null>((resolve) => { pending.answer = resolve; }));
        render(<HeaderNotificationsBell />);
        const panel = openBell();
        const button = within(panel).getByRole('button', { name: 'Clear read' });
        button.focus();
        fireEvent.click(button);
        const needsYouLink = within(panel).getByRole('link', { name: 'Open Needs you' });
        needsYouLink.focus();
        pending.answer?.(2);
        await within(panel).findByRole('status');
        expect(document.activeElement).toBe(needsYouLink);
    });

    it('says the outcome in words for one, none, and a count the server did not say', async () => {
        for (const [cleared, words] of [[1, 'Cleared 1 read alert.'], [0, 'Nothing read to clear.'], [null, 'Read alerts cleared.']] as const) {
            spine.clearableCount = 1;
            spine.clearRead.mockResolvedValueOnce(cleared);
            const { unmount } = render(<HeaderNotificationsBell />);
            const panel = openBell();
            fireEvent.click(within(panel).getByRole('button', { name: 'Clear read' }));
            await waitFor(() => expect(within(panel).getByRole('status')).toHaveTextContent(words));
            unmount();
        }
    });

    it("a refusal is said in the panel in the server's words, never a toast; a wire failure in the panel's own", async () => {
        spine.clearableCount = 2;
        spine.clearRead.mockRejectedValueOnce(new Error('Too many requests. Please slow down and try again shortly.'));
        render(<HeaderNotificationsBell />);
        const panel = openBell();
        fireEvent.click(within(panel).getByRole('button', { name: 'Clear read' }));
        await waitFor(() => expect(within(panel).getByRole('alert')).toHaveTextContent('Too many requests. Please slow down and try again shortly.'));
        spine.clearRead.mockRejectedValueOnce(new Error('Failed to fetch'));
        fireEvent.click(within(panel).getByRole('button', { name: 'Clear read' }));
        await waitFor(() => expect(within(panel).getByRole('alert')).toHaveTextContent("Couldn't clear read alerts. Try again."));
        expect(addToast).not.toHaveBeenCalled();
    });

    it('what it said is gone when the panel opens again', async () => {
        spine.clearableCount = 1;
        spine.clearRead.mockResolvedValueOnce(1);
        render(<HeaderNotificationsBell />);
        fireEvent.click(within(openBell()).getByRole('button', { name: 'Clear read' }));
        await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Cleared 1 read alert.'));
        fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));   // close
        expect(within(openBell()).queryByText('Cleared 1 read alert.')).toBeNull();
    });

    it('a Client is offered it too: their inbox is their own (user:manage:self)', () => {
        gate.role = 'Client';
        spine.clearableCount = 1;
        render(<HeaderNotificationsBell />);
        expect(within(openBell()).getByRole('button', { name: 'Clear read' })).toBeInTheDocument();
    });

    it('Open Needs you is shown to a member and a Client, at the page\'s real address, and opens it in place', () => {
        for (const role of ['Member', 'Client']) {
            gate.role = role;
            nav.setActiveView.mockReset();
            const { unmount } = render(<HeaderNotificationsBell />);
            const link = within(openBell()).getByRole('link', { name: 'Open Needs you' });
            expect(link).toHaveAttribute('href', '?view=needs-you');
            fireEvent.click(link);
            expect(nav.setActiveView).toHaveBeenCalledWith('needs-you');
            expect(screen.queryByRole('dialog', { name: 'Notifications' })).toBeNull();
            unmount();
        }
    });

    it('Open Needs you is hidden from a viewer the view gate refuses the page', () => {
        gate.refuseNeedsYou = true;
        spine.clearableCount = 1;
        render(<HeaderNotificationsBell />);
        const panel = openBell();
        expect(within(panel).queryByRole('link', { name: 'Open Needs you' })).toBeNull();
        expect(within(panel).getByRole('button', { name: 'Clear read' })).toBeInTheDocument();
    });
});

describe('w6-needs review fixes, on the real feed', () => {
    it("the panel's three newest are taken by time: a fresh order (2 hours) leads three older spine notices", async () => {
        gate.governmentsEnabled = true;
        gate.perms = new Set(['gov:view']);
        getStateSubset.mockImplementation(async (subset) => (subset === 'gov_citizen&part=changed' ? changed([order(ORDER_A, 'Fleet-wide comms blackout', 2 * HOUR)]) : {}));
        spine.notifications = [
            row({ kind: 'fyi', source: 'wiki', title: 'Older wiki notice', agoMs: DAY }),
            row({ kind: 'fyi', source: 'event', title: 'Older event notice', agoMs: 2 * DAY }),
            row({ kind: 'fyi', source: 'academy', title: 'Older academy notice', agoMs: 3 * DAY }),
        ];
        spine.unreadCount = 3;
        render(<HeaderNotificationsBell />);
        const dialog = openBell();
        const happened = within(dialog).getByRole('region', { name: 'Happened' });
        await waitFor(() => expect(within(happened).getByText('A new order applies to you')).toBeInTheDocument());
        const rows = rowsIn(happened);
        expect(rows).toHaveLength(3);
        expect(rows[0]).toHaveTextContent('A new order applies to you');
        expect(rows[1]).toHaveTextContent('Older wiki notice');
        expect(rows[2]).toHaveTextContent('Older event notice');
        expect(within(happened).queryByText('Older academy notice')).toBeNull();
    });

    it("a fold counts as its notices on Needs you: five request notices in one fold, one of them read, say 5 and 4 unread", () => {
        spine.notifications = Array.from({ length: 5 }, (_, i) => row({
            kind: 'fyi', category: 'ops_duty', source: 'request', title: `Request update ${i}`, agoMs: (5 + i) * MIN,
            readAt: i === 2 ? new Date().toISOString() : null,
        }));
        spine.unreadCount = 4;
        render(<NeedsYouPage />);
        const card = document.querySelector('section[data-group="notice:requests"]') as HTMLElement;
        expect(within(card).getAllByRole('listitem')).toHaveLength(1);
        expect(within(card).getByTestId('needs-group-count')).toHaveTextContent('5');
        expect(within(card).getByText('4 unread')).toBeInTheDocument();
    });
});

// The Intelligence directions: reports waiting for review are ONE bell row ("4 reports wait for your review") opening the
// queue, and the owed count stays the notices': 4 reviews and 1 other owed row are 5, so "N more on Needs you" counts the fold
// as four. A single review keeps its own row. The fold keeps who else can clear them, never "YOURS" alone while others hold
// them, and says the age once (the row's own), not a third time under it. Killed by drawing each review as its own row, by
// counting the fold as one, or by dropping the others from the fold.
describe('the bell\'s Intelligence rows: the reviews fold, the count does not', () => {
    const review = (id: number, agoMs: number, recipients = 1) => row({
        id, kind: 'action', category: 'work', source: 'intel', sourceId: null, type: 'intel_report_filed',
        title: 'A report is waiting for review', body: 'Accept it, reject it or ask its filer a question.', link: '?view=intel&page=queue', recipients, agoMs,
    });

    it('four reviews are one row with the oldest\'s age; the more line counts four', () => {
        spine.notifications = [review(201, 6 * HOUR), review(202, 3 * HOUR), review(203, 2 * HOUR), review(204, HOUR), fixture().soloAction];
        spine.unreadCount = 5;
        spine.openActionCount = 5;
        render(<HeaderNotificationsBell />);
        const panel = openBell();
        const needs = within(panel).getByRole('region', { name: 'Needs you' });
        const rows = rowsIn(needs);
        expect(rows).toHaveLength(2);
        expect(within(needs).getAllByText('4 reports wait for your review')).toHaveLength(1);
        expect(within(needs).queryByText('A report is waiting for review')).toBeNull();
        expect(needs).not.toHaveTextContent('Oldest waiting');
        // 5 owed, 2 rows drawn standing for 5 notices: nothing more waits on Needs you.
        expect(within(panel).queryByTestId('bell-needs-more')).toBeNull();
        expect(panel).toHaveTextContent(/NEEDS YOU · 5/);
    });

    it("The fold keeps who else can clear them", () => {
        spine.notifications = [review(221, 6 * HOUR, 4), review(222, 3 * HOUR, 3), review(223, 2 * HOUR, 5), fixture().soloAction];
        spine.unreadCount = 4;
        spine.openActionCount = 4;
        render(<HeaderNotificationsBell />);
        const needs = within(openBell()).getByRole('region', { name: 'Needs you' });
        const fold = rowsIn(needs).find((r) => within(r).queryByText('3 reports wait for your review') !== null)!;
        expect(within(fold).getByText("YOURS AND 2 OTHERS'")).toBeInTheDocument();
        expect(fold).toHaveTextContent('3 people can do this · nobody has yet');
        expect(within(fold).queryByText('YOURS')).toBeNull();
    });

    it("a fold holding a review that is the reader's alone says YOURS, never more help than that review has", () => {
        spine.notifications = [review(231, 6 * HOUR, 3), review(232, 3 * HOUR, 1), fixture().soloAction];
        spine.unreadCount = 3;
        spine.openActionCount = 3;
        render(<HeaderNotificationsBell />);
        const needs = within(openBell()).getByRole('region', { name: 'Needs you' });
        const fold = rowsIn(needs).find((r) => within(r).queryByText('2 reports wait for your review') !== null)!;
        expect(within(fold).getByText('YOURS')).toBeInTheDocument();
        expect(fold).not.toHaveTextContent(/OTHERS'|people can do this/);
    });

    it('Opening the fold reads every review still unread in it, the oldest by its own open, once each', () => {
        spine.notifications = [review(241, 6 * HOUR), review(242, 3 * HOUR), { ...review(243, 2 * HOUR), readAt: new Date().toISOString() }, review(244, HOUR), fixture().soloAction];
        spine.unreadCount = 4;
        spine.openActionCount = 5;
        render(<HeaderNotificationsBell />);
        const needs = within(openBell()).getByRole('region', { name: 'Needs you' });
        const fold = rowsIn(needs).find((r) => within(r).queryByText('4 reports wait for your review') !== null)!;
        fireEvent.click(openButton(fold));
        const marked = (spine.markRead.mock.calls as unknown as number[][][]).flatMap((c) => c[0]).sort((a, b) => a - b);
        expect(marked).toEqual([241, 242, 244]);
    });

    it('Encounters are named apart, never counted as reports', () => {
        const encounter = (id: number, agoMs: number) => ({ ...review(id, agoMs), title: 'An encounter is waiting for review' });
        spine.notifications = [review(251, 6 * HOUR), review(252, 3 * HOUR), encounter(253, 2 * HOUR), fixture().soloAction];
        spine.unreadCount = 4;
        spine.openActionCount = 4;
        render(<HeaderNotificationsBell />);
        const needs = within(openBell()).getByRole('region', { name: 'Needs you' });
        expect(within(needs).getByText('2 reports and 1 encounter wait for your review')).toBeInTheDocument();
    });

    it('one review keeps its own row and words', () => {
        spine.notifications = [review(211, 2 * HOUR), fixture().soloAction];
        spine.unreadCount = 2;
        spine.openActionCount = 2;
        render(<HeaderNotificationsBell />);
        const needs = within(openBell()).getByRole('region', { name: 'Needs you' });
        expect(within(needs).getByText('A report is waiting for review')).toBeInTheDocument();
        expect(within(needs).queryByText(/reports wait for your review/)).toBeNull();
    });
});
