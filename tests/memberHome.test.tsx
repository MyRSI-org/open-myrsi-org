import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, createEvent, cleanup, within, waitFor, act } from '@testing-library/react';
import React from 'react';
import { UserRole, type DutyShiftWire, type DutyMode, type User } from '../types';
import type { HomeLayout } from '../lib/homeLayout';
import type { OwedItem } from '../hooks/useActionRequired';

// =============================================================================
// The member home, design 1a. The REAL page, strip, rail, frame, grid, tray and layout
// session render against mocked contexts; the nine widget BODIES are stubbed so what is
// pinned here is the page's own law.
//   - the strip is ONE row — pulse (live only) · greeting + sub-line · divider · four stats as
//     value + label ONLY, the source living in the label (`ON DUTY · LIVE`; a dash reads
//     `OPEN QUEUE · NOT YOURS` / `ON DUTY · NO SHIFTS`) · the EDIT LAYOUT / DONE button;
//   - the rail lists EVERY owed row (no cap), the critical ones first, on the kit row's
//     `rail` variant — tile · title · one mono meta line · the open word — with no kind line
//     and no Remove, and STAYS when empty.
//   - the grid is full width, twelve columns, and PACKS the member's order into full rows
//     (wide + narrow 7 / 5, narrow + wide 5 / 7, a same-width pair 6 / 6, three narrow
//     leftovers 4 / 4 / 4, one alone 12) — never reordering it; no size control, no right
//     column, no radio card; the header carries the mono source word, the gated `ALL →`
//     link, or (ON DUTY NOW) the on-duty count.
//   - editing is a mode with buttons: the controls appear, the links go, the tray sits
//     between the rail and the grid, DONE writes ONE layout only when something changed,
//     hide removes and the tray's ADD row offers it back.
//   - the tray's four rows never share a word: a permission-gated widget names who holds it and offers
//     the ask, a switched-off module is "<Module> is off" with "Turn on →" only for admin:access, an
//     empty row is not drawn, and neither is ever on the page.
//   - a stored key the viewer cannot open is skipped at render and written back UNCHANGED;
//   - a refused write is a risk toast and the page reverts; an unmount mid-arrange still
//     commits the draft;
//   - the org's notices render above the grid;
//   - the release briefing sits under the strip, above the rail, and dismissing it hands focus to the
//     strip's greeting (tests/releaseBriefingMount.test.tsx pins the card itself).

const h = vi.hoisted(() => ({
    openConsole: vi.fn(),
    permissions: new Set<string>(),
    currentUser: null as Record<string, unknown> | null,
    features: {} as Record<string, { enabled?: boolean } | undefined>,
    governmentsEnabled: false,
    dutyMode: 'availability' as DutyMode,
    onDutyCount: 0,
    dutyUnknown: false,
    shiftsWithheld: false,
    rosterState: 'loaded' as 'pending' | 'loaded' | 'missing',
    refreshRoster: vi.fn(async () => undefined),
    opsLoaded: true,
    refreshOperations: vi.fn(() => new Promise<void>(() => undefined)),
    opsUnavailable: false,
    shifts: [] as DutyShiftWire[],
    requests: [] as unknown[],
    operations: [] as unknown[],
    requestCounts: null as null | { open: number; needs_triage: number; accepted: number; en_route: number; queued: number; closed_today: number; all: number },
    announcements: [] as unknown[],
    needsYou: [] as OwedItem[],
    requestsMeta: null as null | { cap: number; returned: number; saturated: boolean; oldestIncludedAt: string | null; oldestIncludedId: string | null },
    countsBehind: false,
    watchCounts: vi.fn(() => () => undefined),
    openActionCount: 0,
    loaded: true,
    readFailed: false,
    peopleNeedsState: 'read' as 'read' | 'reading' | 'failed',
    readAgain: vi.fn(),
    updateHomeLayout: vi.fn(async (_layout: HomeLayout | null) => undefined),
    addToast: vi.fn(),
    setActiveView: vi.fn(),
    releaseBriefing: null as null | { version: string; seen: boolean; notices: unknown[] },
    ackRelease: vi.fn(async () => undefined),
    publicPage: {} as { heroImageUrl?: string; motto?: string },
    branding: { name: 'Lyra Org', iconUrl: '' },
    users: [] as User[],
    viewOperationDetails: vi.fn(),
}));

const hasPermission = (p: string) => h.permissions.has(p);

const fmt = Object.assign((iso?: string | null) => String(iso ?? ''), {
    date: (iso?: string | null) => String(iso ?? '').slice(0, 10),
    time: (iso?: string | null) => String(iso ?? '').slice(11, 16),
    prefs: { timezone: 'UTC', dateFormat: 'iso_24h' },
});

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.currentUser, hasPermission, updateHomeLayout: h.updateHomeLayout }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        hydratedServiceRequests: h.requests,
        announcements: h.announcements,
        orgMeta: { features: h.features, clientRoleId: 1 },
        rpcAction: vi.fn(async () => []),
        refreshOperations: h.refreshOperations,
    }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        dutyMode: h.dutyMode,
        onDutyCount: h.onDutyCount,
        dutyUnknown: h.dutyUnknown,
        shiftsWithheld: h.shiftsWithheld,
        rosterState: h.rosterState,
        refreshRoster: h.refreshRoster,
        shifts: h.shifts,
        allUsers: h.users,
        myShift: h.shifts.find((s) => s.userId === (h.currentUser?.id as number)) ?? null,
    }),
}));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({ operations: h.operations, operationsLoaded: h.opsLoaded, operationsUnavailable: h.opsUnavailable }),
}));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({
        requestCounts: h.requestCounts, requestsMeta: h.requestsMeta, requestCountsBehind: h.countsBehind,
        watchRequestCounts: h.watchCounts, hydratedServiceRequests: h.requests,
    }),
}));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({ governmentsFeatureConfig: { enabled: h.governmentsEnabled }, governmentElections: [] }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast: h.addToast }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        setActiveView: h.setActiveView,
        openConsole: h.openConsole,
        viewRequestDetails: vi.fn(),
        viewOperationDetails: h.viewOperationDetails,
        setSelectedBulletin: vi.fn(),
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({
        radioConfig: { channelName: '', configured: false }, radioChannels: [], serviceTypes: [],
        releaseBriefing: h.releaseBriefing, ackRelease: h.ackRelease,
        brandingConfig: h.branding,
        publicPageConfig: h.publicPage,
    }),
}));
vi.mock('../contexts/PersistentNotificationsContext', () => ({ usePersistentNotifications: () => ({ notifications: [] }) }));
// The tray's held row reads who holds each widget and the member's own asks (tests/widgetTrayHeld.test.tsx pins its states).
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: vi.fn(async (q: string) => (q === 'my_access_asks' ? { asks: [] }
            : { holders: Object.fromEntries(decodeURIComponent(q.split('names=')[1] ?? '').split(',').map((n) => [n, { state: 'ok', ids: [7], more: false }])), people: [{ id: 7, name: 'Mara Quill', avatarUrl: null }] })),
        rpc: vi.fn(async () => ({ data: {} })),
    },
}));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));
vi.mock('../hooks/useActionRequired', () => ({
    useActionRequired: () => ({
        needsYou: h.needsYou,
        happened: [],
        openActionCount: h.openActionCount,
        unreadCount: 0,
        criticalCount: 0,
        loaded: h.loaded,
        readFailed: h.readFailed,
        peopleNeedsState: h.peopleNeedsState,
        readAgain: h.readAgain,
    }),
}));

// A stub that prints its key and the forwarded size is all the frame needs.
const { stub } = vi.hoisted(() => ({
    stub: (key: string) => async () => {
        const R = await import('react');
        return { default: ({ size }: { size: string }) => R.createElement('div', { 'data-testid': `body-${key}` }, `${key}:${size}`) };
    },
}));
vi.mock('../components/views/home/widgets/AssignedWorkWidget', stub('assigned_work'));
vi.mock('../components/views/home/widgets/OnDutyNowWidget', stub('on_duty_now'));
vi.mock('../components/views/home/widgets/OperationsWidget', stub('operations'));
vi.mock('../components/views/home/widgets/OpenQueueWidget', stub('open_queue'));
vi.mock('../components/views/home/widgets/IntelWidget', stub('intel'));
vi.mock('../components/views/home/widgets/MarketplaceWidget', stub('marketplace'));
vi.mock('../components/views/home/widgets/GovernmentWidget', stub('government'));
vi.mock('../components/views/home/widgets/MyCoursesWidget', stub('my_courses'));
vi.mock('../components/views/home/widgets/ExternalToolsWidget', async () => ({ ...(await stub('external_tools')()), ExternalToolsAllLink: () => null, ExternalToolsSourceWord: () => null }));

import MemberHome from '../components/views/home/MemberHome';
import DashboardView from '../components/views/operations/DashboardView';
import WidgetFrame from '../components/views/home/WidgetFrame';
import { HOME_WIDGETS, HOME_WIDGET_LIST } from '../components/views/home/widgetRegistry';
import { DEFAULT_HOME_LAYOUT } from '../lib/homeLayout';
import { PeopleNeedsContext } from '../hooks/usePeopleNeeds';
import OwedRow from '../components/shared/ui/surface/OwedRow';
import { requestHomeArrange } from '../lib/homeArrange';
import apiService from '../services/apiService';
import { NeedsYouRailView } from '../components/views/home/NeedsYouRail';
import { crewGroups, localHour, partOfDay, untilWords } from '../components/views/home/bridgeModel';
import { proseTitle } from '../components/views/home/widgetTitle';
import { needsYouGroups } from '../components/views/needsYou/needsYouGroups';

// --- fixtures -------------------------------------------------------------------

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const LONG_AGO = new Date(Date.now() - 400 * DAY).toISOString();
const LIVE_END = new Date(Date.now() + 2 * HOUR).toISOString();
const LIVE_END_HHMM = LIVE_END.slice(11, 16);
const STARTED = new Date(Date.now() - HOUR).toISOString();

const viewer = (over: Partial<User> & Record<string, unknown> = {}): Record<string, unknown> => ({
    id: 5, name: 'Kael Drexler', role: 'Member', roleId: 2, avatarUrl: '/a.png', createdAt: LONG_AGO, homeLayout: null, ...over,
});

const liveShift = (userId: number): DutyShiftWire => ({
    id: `shift-${userId}`, userId, capability: 'Medic',
    startedAt: STARTED, endsAt: LIVE_END, toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null, state: 'available',
});

const owed = (over: Partial<OwedItem> & { key: string }): OwedItem => ({
    kind: 'action', title: 'Something needs you', at: new Date(Date.now() - HOUR).toISOString(),
    unread: false, origin: 'spine', notificationIds: [], open: vi.fn(), ...over,
});

/** Every perm the nine widgets and the queue stat read, so the whole registry is `ok`. */
const everyWidgetPerm = () => new Set([
    'operations:view', 'request:triage', 'request:dispatch', 'request:manage_responders', 'intel:view', 'hr:view',
    'marketplace:view', 'gov:view', 'academy:view',
]);
const everyFeature = () => { h.features = { marketplace: { enabled: true }, academy: { enabled: true } }; h.governmentsEnabled = true; };

const band = () => screen.getByTestId('home-band');
const crew = () => screen.getByTestId('crew-strip');
const rail = () => screen.getByRole('region', { name: 'Action required' });
const grid = () => screen.getByTestId('widget-grid');
const placedKeys = () => Array.from(grid().querySelectorAll('section[data-widget]')).map((s) => s.getAttribute('data-widget'));
/** Each placed widget's packed span, in DOM order — read from the class Tailwind sees, and cross-checked against `data-span`. */
const placedSpans = (): number[] => Array.from(grid().querySelectorAll('section[data-widget]')).map((s) => {
    const fromClass = s.className.match(/\blg:col-span-(\d+)\b/g) ?? [];
    expect(fromClass).toHaveLength(1);
    const span = Number((fromClass[0] ?? '').replace('lg:col-span-', ''));
    expect(s).toHaveAttribute('data-span', String(span));
    return span;
});
/** A stored layout over the given keys, in that order (sizes are ignored by the page). */
const layoutOf = (keys: string[]): HomeLayout => ({ v: 1, widgets: keys.map((key) => ({ key: key as HomeLayout['widgets'][number]['key'], size: 'S' })) });
/** A layout without the On duty now widget: only then does the page draw the duty strip. */
const noDutyWidget = () => { h.currentUser = viewer({ homeLayout: layoutOf(['assigned_work', 'operations', 'open_queue', 'intel']) }); };
const widget = (title: string) => screen.getByRole('region', { name: proseTitle(title) });
const editButton = () => screen.getByRole('button', { name: /edit layout|^done$/i });
const tray = () => screen.getByRole('region', { name: 'Layout' });
const trayRow = (tag: string) => within(tray()).getByRole('group', { name: tag });
const lastWrite = (): HomeLayout | null => (h.updateHomeLayout.mock.calls.at(-1)?.[0] ?? null);

beforeEach(() => {
    h.permissions = new Set();
    h.currentUser = viewer();
    // Alliances is on unless switched off, and ALLIANCES is every member's: off here so the arrangement tests keep
    // their two every-member widgets; everyFeature() and the tray test turn it on.
    h.features = { alliances: { enabled: false } };
    h.governmentsEnabled = false;
    h.dutyMode = 'availability';
    h.onDutyCount = 0;
    h.dutyUnknown = false;
    h.shiftsWithheld = false;
    h.rosterState = 'loaded';
    h.refreshRoster.mockClear();
    h.opsLoaded = true;
    h.opsUnavailable = false;
    h.shifts = [];
    h.requests = [];
    h.operations = [];
    h.requestCounts = null;
    h.requestsMeta = null;
    h.countsBehind = false;
    h.watchCounts.mockClear();
    h.loaded = true;
    h.readFailed = false;
    h.peopleNeedsState = 'read';
    h.readAgain.mockClear();
    h.announcements = [];
    h.needsYou = [];
    h.openActionCount = 0;
    h.updateHomeLayout.mockReset();
    h.updateHomeLayout.mockImplementation(async () => undefined);
    h.addToast.mockReset();
    h.setActiveView.mockReset();
    h.releaseBriefing = null;
    h.ackRelease.mockClear();
    h.publicPage = {};
    h.branding = { name: 'Lyra Org', iconUrl: '' };
    h.users = [];
    h.viewOperationDetails.mockClear();
    vi.mocked(apiService.rpc).mockClear();
});
afterEach(cleanup);

// =============================================================================
// The band
// =============================================================================

describe('the band — the Bridge home on what Home already reads', () => {
    it('with no banner set: the plain ground in the accent, the org mark as its initials, the name, no image', () => {
        render(<MemberHome />);
        const b = band();
        expect(b).toHaveAttribute('data-banner', 'none');
        expect(within(b).getByTestId('band-plain').className).toMatch(/from-accent/);
        expect(b.querySelector('img')).toBeNull();
        expect(within(b).getByTestId('band-mark')).toHaveTextContent('LO');
        expect(b).toHaveTextContent('Lyra Org');
    });

    it('with a banner and an icon: the banner behind the greeting, the icon as the mark, the motto under the name', () => {
        h.publicPage = { heroImageUrl: 'https://cdn.example/banner.jpg', motto: 'Nobody left in the black.' };
        h.branding = { name: 'Lyra Org', iconUrl: 'https://cdn.example/icon.png' };
        render(<MemberHome />);
        const b = band();
        expect(b).toHaveAttribute('data-banner', 'image');
        expect(within(b).getByTestId('band-banner')).toHaveAttribute('src', 'https://cdn.example/banner.jpg');
        expect(within(b).getByTestId('band-banner')).toHaveAttribute('alt', '');
        expect(within(b).queryByTestId('band-plain')).toBeNull();
        expect(within(b).getByTestId('band-mark').querySelector('img')).toHaveAttribute('src', 'https://cdn.example/icon.png');
        expect(b).toHaveTextContent('Nobody left in the black.');
    });

    it('greets by the viewer\'s local time: morning from 05:00, afternoon from 12:00, evening from 18:00, in their zone', () => {
        expect([4, 5, 11, 12, 17, 18, 23].map(partOfDay)).toEqual(['Evening', 'Morning', 'Morning', 'Afternoon', 'Afternoon', 'Evening', 'Evening']);
        const noonUtc = Date.UTC(2026, 10, 29, 12, 0);
        expect(localHour(noonUtc, 'UTC')).toBe(12);
        expect(localHour(noonUtc, 'Australia/Sydney')).toBe(23);
        expect(localHour(noonUtc, 'Not/AZone')).toBe(new Date(noonUtc).getHours());
        render(<MemberHome />);
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^(Morning|Afternoon|Evening), Kael\.$/);
    });

    it('the live line: the duty board\'s reading and the next scheduled operation within a day, which opens', () => {
        h.permissions = new Set(['operations:view']);
        h.onDutyCount = 7;
        const soon = new Date(Date.now() + 2 * HOUR + 10 * 60 * 1000 + 5_000).toISOString();
        h.operations = [
            { id: 'op-late', name: 'Operation Far', status: 'Scheduled', scheduledStart: new Date(Date.now() + 2 * DAY).toISOString(), participants: [] },
            { id: 'op-soon', name: 'Operation Lantern', status: 'Scheduled', scheduledStart: soon, participants: [] },
            { id: 'op-live', name: 'Operation Now', status: 'Active', scheduledStart: new Date(Date.now() + HOUR).toISOString(), participants: [] },
        ];
        render(<MemberHome />);
        const line = screen.getByTestId('band-live');
        expect(line).toHaveTextContent('7 on duty');
        expect(line).toHaveTextContent('Operation Lantern starts in 2 h 11');
        expect(line).not.toHaveTextContent('Operation Far');
        expect(line).not.toHaveTextContent('Operation Now');
        fireEvent.click(within(line).getByRole('button', { name: 'Operation Lantern' }));
        expect(h.viewOperationDetails).toHaveBeenCalledWith(expect.objectContaining({ id: 'op-soon' }));
        expect(untilWords(45 * 60 * 1000)).toBe('45 min');
        expect(untilWords(3 * HOUR)).toBe('3 h');
        // Only an operation more than a day out: the line names none.
        cleanup();
        h.operations = [h.operations[0]];
        render(<MemberHome />);
        expect(screen.getByTestId('band-live')).not.toHaveTextContent('launches');
    });

    it('operations not yet read, or not the viewer\'s, add nothing to the line', () => {
        h.operations = [{ id: 'op-soon', name: 'Operation Lantern', status: 'Scheduled', scheduledStart: new Date(Date.now() + HOUR).toISOString(), participants: [] }];
        h.permissions = new Set(['operations:view']);
        h.opsLoaded = false;
        render(<MemberHome />);
        expect(band()).not.toHaveTextContent('Operation Lantern');
        cleanup();
        h.permissions = new Set();
        h.opsLoaded = true;
        render(<MemberHome />);
        expect(band()).not.toHaveTextContent('Operation Lantern');
    });

    it('a duty board that could not be read says so, never 0 nor Off duty; nobody on duty is said in words', () => {
        h.dutyUnknown = true;
        render(<MemberHome />);
        expect(screen.getByTestId('band-live')).toHaveTextContent('Duty status unavailable');
        expect(band()).not.toHaveTextContent(/0 on duty|Off duty/);
        expect(screen.queryByTestId('band-duty-state')).toBeNull();
        cleanup();
        h.dutyUnknown = false;
        h.onDutyCount = 0;
        render(<MemberHome />);
        expect(screen.getByTestId('band-live')).toHaveTextContent('No one on duty');
    });

    it('mode off: no duty words at all in the band', () => {
        h.dutyMode = 'off';
        render(<MemberHome />);
        expect(screen.queryByTestId('band-live')).toBeNull();
        expect(screen.queryByTestId('band-duty-state')).toBeNull();
        expect(band()).not.toHaveTextContent(/duty|shift/i);
    });

    it('the viewer\'s own duty state: on duty with the page\'s one live pulse and the end; off it, Off duty and no pulse', () => {
        h.shifts = [liveShift(5)];
        render(<MemberHome />);
        expect(band()).toHaveAttribute('data-live', 'true');
        expect(screen.getAllByTestId('duty-pulse')).toHaveLength(1);
        expect(screen.getByTestId('band-duty-state')).toHaveTextContent(`On duty until ${LIVE_END_HHMM}`);
        cleanup();
        h.shifts = [];
        render(<MemberHome />);
        expect(band()).toHaveAttribute('data-live', 'false');
        expect(screen.queryByTestId('duty-pulse')).toBeNull();
        expect(screen.getByTestId('band-duty-state')).toHaveTextContent('Off duty');
    });

    it('the four stats are gone from the band, and it holds no control but the next operation\'s link', () => {
        h.permissions = new Set(['request:dispatch']);
        h.shifts = [liveShift(5)];
        render(<MemberHome />);
        for (const name of [/ACTION REQUIRED/, /ASSIGNED/, /ON DUTY ·/, /OPEN QUEUE/]) expect(within(band()).queryByRole('group', { name })).toBeNull();
        expect(within(band()).queryAllByRole('button')).toHaveLength(0);
    });

    it('Edit layout sits over the widgets, after Action required: DONE when editing, the tray under it', () => {
        h.needsYou = [owed({ key: 'n-1', title: 'A report waits' })];
        render(<MemberHome />);
        const button = editButton();
        expect(within(band()).queryByRole('button', { name: /edit layout/i })).toBeNull();
        expect(button).toHaveAttribute('aria-pressed', 'false');
        expect(button.querySelector('.fa-sliders')).not.toBeNull();
        expect(button.compareDocumentPosition(grid()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(rail().compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        fireEvent.click(button);
        expect(editButton()).toHaveTextContent(/^done$/i);
        expect(editButton()).toHaveAttribute('aria-pressed', 'true');
        expect(editButton().compareDocumentPosition(tray()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('Tonight is not drawn: Home asks no week read', async () => {
        h.permissions = everyWidgetPerm();
        everyFeature();
        render(<MemberHome />);
        await act(async () => { await Promise.resolve(); });
        expect(vi.mocked(apiService.rpc).mock.calls.map((c) => c[0])).not.toContain('week:read');
        expect(screen.queryByRole('region', { name: 'Tonight' })).toBeNull();
    });
});

// =============================================================================
// Action required (the Bridge: capped at three on Home, the page's Urgent rows first, the door to the page)
// =============================================================================

describe('Action required on Home', () => {
    it('each tile is the rail\'s words in a card: tile and age · title · one meta line · the open word, hot when critical, no Remove', () => {
        const open = vi.fn();
        h.needsYou = [
            owed({ key: 'c-req-1', title: 'Medical · In-Progress', detail: 'REF-9F4D2E · CRITICAL · YOU ARE LEAD', category: 'ops_duty', critical: true, open }),
            owed({ key: 'n-2', title: 'A deposit is awaiting confirmation', detail: 'Assigned to 3 people', category: 'work', others: 2, remove: vi.fn() }),
            owed({ key: 'n-3', title: 'A notice with no category' }),
        ];
        render(<MemberHome />);
        const r = rail();
        expect(within(r).getByTestId('needs-you-count')).toHaveTextContent('3');
        const rows = within(r).getAllByRole('listitem');
        expect(rows).toHaveLength(3);
        expect(rows[0]).toHaveAttribute('data-owed-variant', 'tile');
        expect(rows[0].querySelector('[data-tile-tone="risk"] .fa-kit-medical')).not.toBeNull();
        expect(rows[0].querySelector('[data-owed-meta]')).toHaveTextContent('REF-9F4D2E · CRITICAL · YOU ARE LEAD');
        expect(rows[0].querySelector('time')).not.toBeNull();
        const hot = within(rows[0]).getByText('OPEN');
        expect(hot).toHaveAttribute('data-cta', 'hot');
        expect(hot.closest('button')).toBe(within(rows[0]).getByRole('button'));
        fireEvent.click(within(rows[0]).getByRole('button'));
        expect(open).toHaveBeenCalledTimes(1);
        expect(within(rows[1]).getByText('REVIEW')).toHaveAttribute('data-cta', 'plain');
        expect(rows[1].querySelector('[data-owed-meta]')).toHaveTextContent(/^Assigned to 3 people$/);
        expect(rows[2].querySelector('[data-tile-tone="mute"]')).not.toBeNull();
        expect(within(r).queryByText('Action')).toBeNull();
        expect(within(r).queryByRole('button', { name: 'Remove' })).toBeNull();
        // Three or fewer: no more tile.
        expect(within(r).queryByTestId('needs-you-more')).toBeNull();
        // The heading is the card-header accent, in sentence case.
        expect(within(r).getByRole('heading', { name: 'Action required' }).className).toMatch(/\btext-accent\b/);
    });

    it('is capped at three, urgent first then the feed\'s order, and "N more" opens the page', () => {
        h.needsYou = [
            ...Array.from({ length: 5 }, (_, i) => owed({ key: `n-${i}`, title: `Filed ${i}`, category: 'work' })),
            owed({ key: 'c-1', title: 'Medical Evac at Daymar', category: 'ops_duty', critical: true, origin: 'computed' }),
        ];
        render(<MemberHome />);
        const r = rail();
        expect(within(r).getByTestId('needs-you-count')).toHaveTextContent('6');
        const tiles = within(r).getAllByRole('listitem').filter((el) => el.getAttribute('data-owed-variant') === 'tile');
        expect(tiles.map((t) => within(t).getByText(/^(Filed \d|Medical Evac at Daymar)$/).textContent)).toEqual(['Medical Evac at Daymar', 'Filed 0', 'Filed 1']);
        const more = within(r).getByTestId('needs-you-more');
        expect(more).toHaveTextContent('3more');
        expect(more).toHaveAttribute('href', '?view=needs-you');
        fireEvent.click(more);
        expect(h.setActiveView).toHaveBeenCalledWith('needs-you');
        h.setActiveView.mockClear();
        // A modified click keeps the browser's (a new tab).
        fireEvent.click(more, { ctrlKey: true });
        expect(h.setActiveView).not.toHaveBeenCalled();
        // The heading's door opens the page too.
        fireEvent.click(within(r).getByTestId('needs-you-open'));
        expect(h.setActiveView).toHaveBeenCalledWith('needs-you');
    });

    it('review fix: an urgent spine row the page lists under Urgent is never hidden behind older routine work (the page\'s own rule)', () => {
        const at = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
        // The spine's order: oldest first. Three older owed rows, then the newest, a crew ask told to one member
        // (lib/db/requests.ts, category ops_duty). No row is critical.
        h.needsYou = [
            owed({ key: 'w-1', title: 'Deposit pending review', category: 'work', others: 2, at: at(72) }),
            owed({ key: 'w-2', title: 'A count is ready to certify', category: 'org_business', others: 2, at: at(48) }),
            owed({ key: 'w-3', title: 'A listing waits on you', category: 'trade', others: 2, at: at(24) }),
            owed({ key: 'crew', title: 'You were asked to crew a request', category: 'ops_duty', others: 0, at: at(1) }),
        ];
        h.openActionCount = 4;
        render(<MemberHome />);
        const tiles = () => within(rail()).getAllByRole('listitem').filter((el) => el.getAttribute('data-owed-variant') === 'tile');
        expect(tiles()).toHaveLength(3);
        expect(tiles()[0]).toHaveTextContent('You were asked to crew a request');
        expect(tiles()[1]).toHaveTextContent('Deposit pending review');
        expect(tiles()[2]).toHaveTextContent('A count is ready to certify');
        expect(within(rail()).getByTestId('needs-you-more')).toHaveTextContent('1more');
        // The page's first group leads with that row (the most pressing kind first, its urgent row first): Home and the page agree.
        const owedGroups = needsYouGroups(h.needsYou, [], { filter: 'needs', search: '' }).owed;
        expect(owedGroups[0].items[0].key).toBe('crew');
        cleanup();
        // A watch that needs cover (lib/db/dutyWatches.ts, ops_duty) and an emergency message are urgent too: both lead, in the
        // feed's order, ahead of the older routine rows.
        h.needsYou = [
            ...h.needsYou.slice(0, 3),
            owed({ key: 'watch', title: 'Watch needs cover', category: 'ops_duty', others: 4, at: at(2) }),
            owed({ key: 'eam', title: 'An emergency message to acknowledge', category: 'emergency', others: 9, at: at(1) }),
        ];
        h.openActionCount = 5;
        render(<MemberHome />);
        expect(tiles()[0]).toHaveTextContent('Watch needs cover');
        expect(tiles()[1]).toHaveTextContent('An emergency message to acknowledge');
        expect(tiles()[2]).toHaveTextContent('Deposit pending review');
    });

    it('verify fix: a critical row leads even behind older urgent spine rows (computed rows come after every spine row in the feed)', () => {
        const at = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
        const tiles = () => within(rail()).getAllByRole('listitem').filter((el) => el.getAttribute('data-owed-variant') === 'tile');
        // useActionRequired: the spine's open actions first, oldest first, then the computed rows. Three older watches that need
        // cover (ops_duty, urgent by category), then a crewed Critical request (computed, critical, ops_duty).
        h.needsYou = [
            owed({ key: 'n-w1', title: 'Watch needs cover 1', category: 'ops_duty', others: 4, at: at(30) }),
            owed({ key: 'n-w2', title: 'Watch needs cover 2', category: 'ops_duty', others: 4, at: at(20) }),
            owed({ key: 'n-w3', title: 'Watch needs cover 3', category: 'ops_duty', others: 4, at: at(10) }),
            owed({ key: 'c-req-SR1', title: 'Medical Evac · Accepted', category: 'ops_duty', critical: true, origin: 'computed', at: at(0.2) }),
        ];
        h.openActionCount = 4;
        render(<MemberHome />);
        expect(tiles()).toHaveLength(3);
        expect(tiles()[0]).toHaveTextContent('Medical Evac · Accepted');
        expect(within(tiles()[0]).getByText('OPEN')).toHaveAttribute('data-cta', 'hot');
        expect(tiles()[1]).toHaveTextContent('Watch needs cover 1');
        expect(tiles()[2]).toHaveTextContent('Watch needs cover 2');
        expect(within(rail()).getByTestId('needs-you-more')).toHaveTextContent(/^1more$/);
        cleanup();
        // People Ops with something overdue (computed, critical, category work, no stamp) leads a crew ask, a seat ask and an
        // emergency message, which keep the feed's order behind it.
        h.needsYou = [
            owed({ key: 'n-s1', title: 'You were asked to crew a request', category: 'ops_duty', others: 0, at: at(30) }),
            owed({ key: 'n-s2', title: 'A seat needs you', category: 'ops_duty', others: 0, at: at(20) }),
            owed({ key: 'n-e1', title: 'An emergency message to acknowledge', category: 'emergency', others: 9, at: at(10) }),
            owed({ key: 'c-people-ops', title: '2 pending in People Ops', detail: '1 overdue', category: 'work', critical: true, origin: 'computed', at: '' }),
        ];
        render(<MemberHome />);
        expect(tiles()[0]).toHaveTextContent('2 pending in People Ops');
        expect(tiles()[1]).toHaveTextContent('You were asked to crew a request');
        expect(tiles()[2]).toHaveTextContent('A seat needs you');
        expect(within(rail()).getByTestId('needs-you-more')).toHaveTextContent(/^1more$/);
    });

    it('review fix: the count and the more tile are the server\'s whole owed figure past the inbox\'s 100 rows, a floor while People Ops failed', () => {
        h.needsYou = Array.from({ length: 100 }, (_, i) => owed({ key: `n-${i}`, title: `Owed ${i}`, category: 'work', others: 2 }));
        h.openActionCount = 140;
        render(<MemberHome />);
        expect(within(rail()).getByTestId('needs-you-count')).toHaveTextContent(/^140$/);
        expect(within(rail()).getByTestId('needs-you-more')).toHaveTextContent(/^137more$/);
        cleanup();
        h.peopleNeedsState = 'failed';
        render(<MemberHome />);
        expect(within(rail()).getByTestId('needs-you-count')).toHaveTextContent(/^140\+$/);
        expect(within(rail()).getByTestId('needs-you-more')).toHaveTextContent(/^137\+more$/);
        cleanup();
        // A server count behind the rows held never draws fewer than the rows: four held, a count of 2, one more.
        h.peopleNeedsState = 'read';
        h.needsYou = h.needsYou.slice(0, 4);
        h.openActionCount = 2;
        render(<MemberHome />);
        expect(within(rail()).getByTestId('needs-you-count')).toHaveTextContent(/^4$/);
        expect(within(rail()).getByTestId('needs-you-more')).toHaveTextContent(/^1more$/);
    });

    it('without a cap (the view\'s other callers) every row is listed on rail rows, with no door', () => {
        const items = Array.from({ length: 9 }, (_, i) => owed({ key: `n-${i}`, title: `Owed ${i}`, category: 'work' }));
        render(<NeedsYouRailView items={items} />);
        const r = rail();
        expect(within(r).getAllByRole('listitem')).toHaveLength(9);
        expect(within(r).getAllByRole('listitem')[0]).toHaveAttribute('data-owed-variant', 'rail');
        expect(within(r).queryByTestId('needs-you-more')).toBeNull();
        expect(within(r).queryByTestId('needs-you-open')).toBeNull();
    });

    it('nothing owed: the whole section is gone, heading, count and link', () => {
        render(<MemberHome />);
        expect(screen.queryByRole('region', { name: 'Action required' })).toBeNull();
        expect(screen.queryByRole('heading', { name: 'Action required' })).toBeNull();
        expect(screen.queryByTestId('needs-you-count')).toBeNull();
        expect(screen.queryByTestId('needs-you-open')).toBeNull();
        expect(document.body.textContent).not.toMatch(/Nothing is waiting/);
    });

    it('a failed read with nothing held is never "nothing": the section stands with Couldn\'t load this and Try again', () => {
        h.loaded = false;
        h.readFailed = true;
        render(<MemberHome />);
        const r = rail();
        expect(within(r).getByRole('heading', { name: 'Action required' })).toBeInTheDocument();
        expect(within(r).getByText("Couldn't load required actions")).toBeInTheDocument();
        expect(within(r).queryByTestId('needs-you-count')).toBeNull();
        fireEvent.click(within(r).getByRole('button', { name: 'Try again' }));
        expect(h.readAgain).toHaveBeenCalledTimes(1);
    });

    it('before the inbox has answered: three waiting tiles, no figure, no "nothing"', () => {
        h.loaded = false;
        h.needsYou = [owed({ key: 'c-req-1', title: 'Medical · In-Progress' })];
        render(<MemberHome />);
        const r = rail();
        expect(within(r).getAllByTestId('needs-you-waiting')).toHaveLength(3);
        expect(within(r).queryByTestId('needs-you-count')).toBeNull();
        expect(within(r).queryAllByRole('listitem')).toHaveLength(0);
        expect(r.textContent).not.toMatch(/[0-9]/);
        expect(document.body.textContent).not.toMatch(/Nothing is waiting/);
    });

    it('a first read that failed says so, offers it again, and still shows the rows the page holds', () => {
        h.loaded = false;
        h.readFailed = true;
        h.needsYou = [owed({ key: 'c-req-1', title: 'Medical · In-Progress' })];
        render(<MemberHome />);
        const r = rail();
        expect(within(r).getByText("Couldn't load required actions")).toBeInTheDocument();
        expect(within(r).getByText('Medical · In-Progress')).toBeInTheDocument();
        expect(within(r).queryByTestId('needs-you-count')).toBeNull();
        fireEvent.click(within(r).getByRole('button', { name: 'Try again' }));
        expect(h.readAgain).toHaveBeenCalledTimes(1);
    });

    it('the inbox answered with nothing and People Ops is out or failed: no 0 and no "nothing waits"', () => {
        h.peopleNeedsState = 'reading';
        render(<MemberHome />);
        expect(within(rail()).getAllByTestId('needs-you-waiting')).toHaveLength(3);
        expect(document.body.textContent).not.toMatch(/Nothing is waiting/);
        cleanup();
        h.peopleNeedsState = 'failed';
        render(<MemberHome />);
        expect(within(rail()).getByText("Couldn't load required actions")).toBeInTheDocument();
        expect(within(rail()).queryByTestId('needs-you-count')).toBeNull();
        expect(document.body.textContent).not.toMatch(/Nothing is waiting/);
    });

    it.each(['reading', 'failed'] as const)('rows held are drawn and counted while People Ops is %s (a floor once it failed)', (state) => {
        h.peopleNeedsState = state;
        h.needsYou = [owed({ key: 'n-1', title: 'A report waits' })];
        render(<MemberHome />);
        const r = rail();
        expect(within(r).getByText('A report waits')).toBeInTheDocument();
        expect(within(r).getByTestId('needs-you-count')).toHaveTextContent(state === 'failed' ? /^1\+$/ : /^1$/);
        expect(within(r).queryByTestId('needs-you-waiting')).toBeNull();
    });

    it('Home asks People Ops as it opens and spends the answer as it closes, with no People Ops widget on it', () => {
        const ask = vi.fn(async () => { throw new Error('not under test'); });
        const spend = vi.fn();
        const at = (reader: boolean) => <PeopleNeedsContext value={{ reader, ask, spend, takePeopleOps: () => null }}><MemberHome /></PeopleNeedsContext>;
        const { unmount, rerender } = render(at(false));
        expect(ask).not.toHaveBeenCalled();
        rerender(at(true));
        expect(placedKeys()).not.toContain('recruitment');
        expect(ask.mock.calls).toEqual([[false]]);
        rerender(at(true));
        expect(ask).toHaveBeenCalledTimes(1);
        expect(spend).not.toHaveBeenCalled();
        unmount();
        expect(spend).toHaveBeenCalledTimes(1);
    });

    it('sits under the band and above the crew strip and the grid', () => {
        noDutyWidget();
        h.needsYou = [owed({ key: 'n-1', title: 'A report waits' })];
        h.onDutyCount = 1;
        render(<MemberHome />);
        expect(band().compareDocumentPosition(rail()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(rail().compareDocumentPosition(crew()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(rail().compareDocumentPosition(grid()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
});

// =============================================================================
// On duty now (the Bridge's crew strip, from the duty board Home already holds)
// =============================================================================

describe('On duty now — the crew strip', () => {
    const member = (id: number, name: string): User => ({ id, name, avatarUrl: null } as unknown as User);
    const shiftOf = (userId: number, capability: string | null, state: DutyShiftWire['state'] = 'available'): DutyShiftWire => ({ ...liveShift(userId), capability, state });
    beforeEach(noDutyWidget);

    it('is drawn only while the On duty now widget is not on the page: one list of who is on', () => {
        h.onDutyCount = 3;
        h.shiftsWithheld = true;
        render(<MemberHome />);
        expect(crew()).toBeInTheDocument();
        cleanup();
        h.currentUser = viewer({ homeLayout: layoutOf(['on_duty_now', 'intel']) });
        render(<MemberHome />);
        expect(screen.queryByTestId('crew-strip')).toBeNull();
    });

    it('one member chip per live shift, grouped by the shift\'s declared capability, largest first, Others last; the count is the reading', () => {
        h.users = [member(1, 'Moss'), member(2, 'Vex'), member(3, 'Arden'), member(4, 'Rook'), member(6, 'Tal'), member(7, 'Wren'), member(8, 'Kite'), member(9, 'Hale')];
        // Others is the largest group and still comes last; Hale's shift ran out, so it is not listed.
        h.shifts = [shiftOf(1, 'Dispatch'), shiftOf(2, 'Dispatch', 'tasked'), shiftOf(3, 'Medic'), shiftOf(4, 'medic'), shiftOf(6, null), shiftOf(7, null), shiftOf(8, null),
            { ...shiftOf(9, 'Medic'), endsAt: new Date(Date.now() - HOUR).toISOString() }];
        h.onDutyCount = 7;
        render(<MemberHome />);
        const c = crew();
        expect(within(c).getByTestId('crew-count')).toHaveTextContent('7');
        const groups = within(c).getAllByRole('group');
        expect(groups.map((g) => g.getAttribute('data-crew-group'))).toEqual(['Dispatch', 'Medic', 'Other']);
        expect(groups[0]).toHaveTextContent('Dispatch · 2');
        const dispatch = within(groups[0]).getAllByTestId('crew-member');
        expect(dispatch[0]).toHaveTextContent('Moss');
        expect(dispatch[1]).toHaveTextContent('Vex');
        expect(dispatch[1]).toHaveTextContent('Tasked');
        expect(groups[1]).toHaveTextContent('Medic · 2');
        expect(groups[2]).toHaveTextContent('Other · 3');
        expect(c).not.toHaveTextContent('Hale');
        expect(within(c).getAllByTestId('crew-member')).toHaveLength(7);
    });

    it('no shift carries a capability: one strip with no group label', () => {
        h.users = [member(1, 'Moss'), member(2, 'Vex')];
        h.shifts = [shiftOf(1, null), shiftOf(2, '  ')];
        h.onDutyCount = 2;
        render(<MemberHome />);
        const groups = within(crew()).getAllByRole('group');
        expect(groups).toHaveLength(1);
        expect(groups[0]).toHaveAttribute('data-crew-group', '');
        expect(crewGroups(h.shifts, h.users, Date.now())[0].label).toBeNull();
    });

    it('honest states: names withheld say so, an unread board says so and never looks like nobody, and an org without shifts or with nobody on duty draws no strip', () => {
        h.onDutyCount = 3;
        h.shiftsWithheld = true;
        render(<MemberHome />);
        expect(crew()).toHaveTextContent('On duty3Names restricted');
        cleanup();
        h.shiftsWithheld = false;
        h.onDutyCount = 0;
        render(<MemberHome />);
        // Read, and nobody is on: no strip at all.
        expect(screen.queryByTestId('crew-strip')).toBeNull();
        cleanup();
        h.dutyUnknown = true;
        render(<MemberHome />);
        expect(crew()).toHaveTextContent('Duty status unavailable');
        expect(within(crew()).queryByTestId('crew-count')).toBeNull();
        cleanup();
        h.dutyUnknown = false;
        h.dutyMode = 'off';
        render(<MemberHome />);
        expect(screen.queryByTestId('crew-strip')).toBeNull();
    });

    it('A roster read that failed says so with Try again, one being read draws a skeleton, never "restricted"', () => {
        h.onDutyCount = 3;
        h.rosterState = 'missing';
        render(<MemberHome />);
        expect(crew()).toHaveTextContent("On duty3Couldn't load names");
        expect(crew()).not.toHaveTextContent('restricted');
        fireEvent.click(within(screen.getByTestId('crew-names-failed')).getByRole('button', { name: 'Try again' }));
        expect(h.refreshRoster).toHaveBeenCalledTimes(1);
        cleanup();
        h.rosterState = 'pending';
        render(<MemberHome />);
        expect(crew()).not.toHaveTextContent('restricted');
        expect(within(crew()).getByRole('status')).toBeInTheDocument();
    });
});

// =============================================================================
// A wide page: the fixed sections stand in a column of their own beside the widgets (styles/surfaces.css .home-widget-grid)
// =============================================================================

describe('the wide layout\'s two columns', () => {
    const fixed = () => screen.getByTestId('home-fixed');
    const main = () => screen.getByTestId('home-widgets');

    it('holds the briefing, Action required, On duty and the notices, before the widgets in the page\'s order', () => {
        h.permissions = everyWidgetPerm();
        h.onDutyCount = 1;
        h.needsYou = [owed({ key: 'n-1', title: 'A report waits' })];
        h.announcements = [{ id: 'a1', title: 'For members', body: 'Read me', author: 'Ops', type: 'Information', audience: ['Member'], publishDate: LONG_AGO }];
        h.currentUser = viewer({ permissions: ['request:accept'], homeLayout: layoutOf(['assigned_work', 'operations']) });
        render(<MemberHome />);
        for (const part of [rail(), crew(), screen.getByRole('region', { name: 'From Lyra Org' })]) expect(fixed()).toContainElement(part);
        expect(main()).toContainElement(grid());
        expect(fixed()).not.toContainElement(grid());
        expect(band()).not.toContainElement(fixed());
        expect(fixed().compareDocumentPosition(main()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        // The visual order is the DOM's: nothing is moved by CSS `order`.
        expect(`${fixed().className} ${main().className}`).not.toMatch(/\border-/);
    });

    it('with nothing to show the column has no child at all, so `empty:hidden` hands its room to the widgets', () => {
        render(<MemberHome />);
        expect(fixed()).toBeEmptyDOMElement();
        expect(fixed().className).toMatch(/\bempty:hidden\b/);
    });

    it('the widgets keep the member\'s order in the DOM and each measures the rows it takes', () => {
        render(<MemberHome />);
        expect(grid()).toHaveClass('home-widget-grid');
        const frames = [...grid().querySelectorAll<HTMLElement>(':scope > [data-widget]')];
        expect(frames.length).toBeGreaterThan(1);
        for (const el of frames) expect(el.style.getPropertyValue('--widget-rows')).toMatch(/^\d+$/);
    });
});

// =============================================================================
// Parity: every element of the home before the Bridge has a place on it
// =============================================================================

describe('parity with the home before the Bridge', () => {
    it('the strip\'s four figures, Action required, the notices, the tray and the grid each live on, in the page\'s order', () => {
        h.permissions = everyWidgetPerm();
        everyFeature();
        h.onDutyCount = 2;
        h.needsYou = [owed({ key: 'n-1', title: 'A report waits' })];
        h.announcements = [{ id: 'a1', title: 'For members', body: 'Read me', author: 'Ops', type: 'Information', audience: ['Member'], publishDate: LONG_AGO }];
        h.currentUser = viewer({ permissions: ['request:accept'] });
        render(<MemberHome />);
        // ACTION REQUIRED: the section's count and its door.
        expect(within(rail()).getByTestId('needs-you-count')).toHaveTextContent('1');
        expect(within(rail()).getByTestId('needs-you-open')).toHaveAttribute('href', '?view=needs-you');
        // ASSIGNED and OPEN QUEUE: their widgets, placed by default; ON DUTY: the band's line and its widget (the crew strip stands in only without it).
        expect(placedKeys()).toEqual(expect.arrayContaining(['assigned_work', 'open_queue', 'on_duty_now']));
        expect(screen.getByTestId('band-live')).toHaveTextContent('2 on duty');
        expect(screen.queryByTestId('crew-strip')).toBeNull();
        // The notices between Action required and the grid.
        const notices = screen.getByRole('region', { name: 'From Lyra Org' });
        expect(rail().compareDocumentPosition(notices) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(notices.compareDocumentPosition(grid()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        // Edit layout and the tray.
        fireEvent.click(editButton());
        expect(tray()).toBeInTheDocument();
    });
});

// =============================================================================
// The grid, the frame and edit mode (1a: full width, wide / narrow)
// =============================================================================

describe('the grid and the frame', () => {
    it('renders the default arrangement in order, full width, packed into full rows from each spec\'s width — no right column, no radio card', () => {
        h.permissions = everyWidgetPerm();
        everyFeature();
        render(<MemberHome />);
        expect(placedKeys()).toEqual(DEFAULT_HOME_LAYOUT.widgets.map((w) => w.key));
        // Every widget's header is the org's accent (the card-header rule), never the old dim.
        const titles = Array.from(grid().querySelectorAll('section[data-widget] > header h2'));
        expect(titles).toHaveLength(DEFAULT_HOME_LAYOUT.widgets.length);
        titles.forEach((t) => expect(t.className).toMatch(/\btext-accent\b/));
        expect(grid().className).toMatch(/lg:grid-cols-12/);
        // The packer replaced the dense flow: the order on screen is the member's, and every row sums to twelve.
        expect(grid().className).not.toMatch(/grid-flow-dense/);
        for (const spec of HOME_WIDGET_LIST) expect(widget(spec.title)).toHaveAttribute('data-width', spec.width);
        expect(HOME_WIDGETS.assigned_work.width).toBe('wide');
        expect(HOME_WIDGETS.on_duty_now.width).toBe('narrow');
        expect(HOME_WIDGETS.operations.width).toBe('wide');
        expect(HOME_WIDGETS.open_queue.width).toBe('wide');
        expect(HOME_WIDGETS.intel.width).toBe('narrow');
        // The default order alternates — assigned · on duty · operations · intel · open queue · recruitment · marketplace
        // · government · my courses · who we fly with · we also use — so the packer fills every row: 7/5 · 7/5 · 7/5 ·
        // 6/6 · 4/4/4 (lib/homeLayout.ts DEFAULT_HOME_LAYOUT).
        expect(placedSpans()).toEqual([7, 5, 7, 5, 7, 5, 6, 6, 6, 6]);
        // The stored size is forwarded to the body untouched (the shape is kept for forward compatibility).
        expect(screen.getByTestId('body-assigned_work')).toHaveTextContent('assigned_work:L');
        // Nothing to the right: no aside, no radio card, no size control, no tray, no add tile.
        expect(screen.queryByRole('complementary')).toBeNull();
        expect(screen.queryByRole('region', { name: 'Radio' })).toBeNull();
        expect(screen.queryByRole('radiogroup')).toBeNull();
        expect(screen.queryByRole('region', { name: 'Layout' })).toBeNull();
        expect(screen.queryByRole('button', { name: /add a widget/i })).toBeNull();
        expect(editButton()).toHaveAttribute('aria-pressed', 'false');
    });

    it('Every header is the title in sentence case in the accent, with no LIVE or FETCHED word', () => {
        h.permissions = everyWidgetPerm();
        everyFeature();
        render(<MemberHome />);
        for (const spec of HOME_WIDGET_LIST) {
            const heading = within(widget(spec.title)).getByRole('heading', { level: 2 });
            expect(heading).toHaveTextContent(proseTitle(spec.title));
            expect(heading.className).toMatch(/text-accent/);
            expect(heading.className).not.toMatch(/uppercase/);
            expect(within(widget(spec.title)).queryByTestId('widget-source')).toBeNull();
            expect(widget(spec.title).querySelector('header')?.textContent).not.toMatch(/LIVE|FETCHED/);
        }
        expect(proseTitle('PEOPLE OPS')).toBe('People Ops');
        expect(proseTitle('INTEL & CAUTIONS')).toBe('Intel & cautions');
        // No foot sentence anywhere.
        expect(screen.queryByText(/, live\.$|as of|restricted\./i)).toBeNull();
    });

    it('the header link opens the spec view through the navigation', () => {
        h.permissions = everyWidgetPerm();
        render(<MemberHome />);
        fireEvent.click(within(widget('OPEN QUEUE')).getByRole('button', { name: 'View all: Open queue' }));
        expect(h.setActiveView).toHaveBeenCalledWith('requests');
        fireEvent.click(within(widget('MY ASSIGNED WORK')).getByRole('button', { name: 'View all: My assigned work' }));
        expect(h.setActiveView).toHaveBeenLastCalledWith('requests');
    });

    it('ON DUTY NOW shows the on-duty COUNT in its header, in its tint — no roster link — and nothing when the org runs no shifts', () => {
        h.onDutyCount = 7;
        render(<MemberHome />);
        const duty = widget('ON DUTY NOW');
        const count = within(duty).getByTestId('widget-count');
        expect(count).toHaveTextContent('7');
        expect(count).toHaveClass('text-ok');
        expect(within(duty).queryByRole('button', { name: /roster/i })).toBeNull();
        expect(within(duty).queryByRole('button')).toBeNull();
        cleanup();

        h.dutyMode = 'off';
        render(<MemberHome />);
        expect(within(widget('ON DUTY NOW')).queryByTestId('widget-count')).toBeNull();
    });

    it('a header link is rendered only when the viewer can open its view (the sidebar gate) .', () => {
        const frameProps = { span: 5 as const, size: 'S' as const, now: Date.now(), arranging: false, isFirst: true, isLast: true, onMoveUp: vi.fn(), onMoveDown: vi.fn(), onHide: vi.fn() };
        // A spec pointing at the Duty Roster, which is gated on user:toggle_duty.
        const spec = { ...HOME_WIDGETS.on_duty_now, link: { view: 'roster' } };
        render(<WidgetFrame spec={spec} {...frameProps} />);
        expect(screen.queryByRole('button', { name: 'View all: On duty now' })).toBeNull();
        cleanup();

        h.permissions = new Set(['user:toggle_duty']);
        render(<WidgetFrame spec={spec} {...frameProps} />);
        fireEvent.click(screen.getByRole('button', { name: 'View all: On duty now' }));
        expect(h.setActiveView).toHaveBeenCalledWith('roster');
    });

    it('the frame wears the span the grid hands it, never its spec\'s width', () => {
        const frameProps = { size: 'S' as const, now: Date.now(), arranging: false, isFirst: true, isLast: true, onMoveUp: vi.fn(), onMoveDown: vi.fn(), onHide: vi.fn() };
        // A NARROW spec on a 12 span (alone on its row) and a WIDE spec on a 6 span (a wide+wide pair).
        const { rerender } = render(<WidgetFrame spec={HOME_WIDGETS.on_duty_now} span={12} {...frameProps} />);
        let section = screen.getByRole('region', { name: 'On duty now' });
        expect(section).toHaveClass('lg:col-span-12');
        expect(section).toHaveAttribute('data-width', 'narrow');
        expect(section.className).not.toMatch(/lg:col-span-5\b/);
        rerender(<WidgetFrame spec={HOME_WIDGETS.assigned_work} span={6} {...frameProps} />);
        section = screen.getByRole('region', { name: 'My assigned work' });
        expect(section).toHaveClass('lg:col-span-6');
        expect(section.className).not.toMatch(/lg:col-span-7\b/);
    });
});

// =============================================================================
// The row packer: the member's order in, full rows out (never a hole, never one alone on a short row)
// =============================================================================

describe('the grid packs the member\'s order into full rows', () => {
    /** Every registry key in an order that alternates wide / narrow before the three narrow leftovers. */
    const ALTERNATING = ['assigned_work', 'on_duty_now', 'operations', 'intel', 'open_queue', 'recruitment', 'marketplace', 'government', 'my_courses'];

    beforeEach(() => {
        h.permissions = everyWidgetPerm();
        everyFeature();
    });

    it('nine widgets, wide and narrow alternating, pack 7/5 · 7/5 · 7/5 · 4/4/4, in the member\'s order', () => {
        h.currentUser = viewer({ homeLayout: layoutOf(ALTERNATING) });
        render(<MemberHome />);
        expect(placedKeys()).toEqual(ALTERNATING);
        expect(placedSpans()).toEqual([7, 5, 7, 5, 7, 5, 4, 4, 4]);
        // Only the five classes the packer can produce are ever on a frame — never the old static 7 / 5 by spec.
        expect(widget('INTEL & CAUTIONS')).toHaveClass('lg:col-span-5');
        expect(widget('OPEN QUEUE')).toHaveClass('lg:col-span-7');
        expect(widget('MARKETPLACE')).toHaveClass('lg:col-span-4');
    });

    it('hide one narrow of the last three and the two left pack 6/6; hide another and the one left is the full width', () => {
        h.currentUser = viewer({ homeLayout: layoutOf(ALTERNATING) });
        render(<MemberHome />);
        fireEvent.click(editButton());
        fireEvent.click(within(widget('MARKETPLACE')).getByRole('button', { name: 'Hide MARKETPLACE' }));
        expect(placedKeys().slice(-2)).toEqual(['government', 'my_courses']);
        expect(placedSpans()).toEqual([7, 5, 7, 5, 7, 5, 6, 6]);

        fireEvent.click(within(widget('GOVERNMENT')).getByRole('button', { name: 'Hide GOVERNMENT' }));
        expect(placedKeys().slice(-1)).toEqual(['my_courses']);
        expect(placedSpans()).toEqual([7, 5, 7, 5, 7, 5, 12]);
        expect(widget('MY COURSES')).toHaveClass('lg:col-span-12');
    });

    it('a wide + wide pair packs 6/6; a narrow-then-wide pair packs 5/7; the packer never reorders', () => {
        h.currentUser = viewer({ homeLayout: layoutOf(['operations', 'open_queue']) });
        render(<MemberHome />);
        expect(placedKeys()).toEqual(['operations', 'open_queue']);
        expect(placedSpans()).toEqual([6, 6]);
        cleanup();

        h.currentUser = viewer({ homeLayout: layoutOf(['on_duty_now', 'assigned_work']) });
        render(<MemberHome />);
        expect(placedKeys()).toEqual(['on_duty_now', 'assigned_work']);
        expect(placedSpans()).toEqual([5, 7]);
        cleanup();

        // Three leftovers that are NOT all narrow are a pair and one alone — never 4/4/4.
        h.currentUser = viewer({ homeLayout: layoutOf(['intel', 'operations', 'recruitment']) });
        render(<MemberHome />);
        expect(placedKeys()).toEqual(['intel', 'operations', 'recruitment']);
        expect(placedSpans()).toEqual([5, 7, 12]);
    });

    it('the DOM order is the member\'s order, and a move in edit mode re-packs the rows around it', () => {
        h.currentUser = viewer({ homeLayout: layoutOf(['on_duty_now', 'intel', 'assigned_work']) });
        render(<MemberHome />);
        expect(placedKeys()).toEqual(['on_duty_now', 'intel', 'assigned_work']);
        expect(placedSpans()).toEqual([6, 6, 12]);
        fireEvent.click(editButton());
        fireEvent.click(within(widget('MY ASSIGNED WORK')).getByRole('button', { name: 'Move MY ASSIGNED WORK up' }));
        expect(placedKeys()).toEqual(['on_duty_now', 'assigned_work', 'intel']);
        expect(placedSpans()).toEqual([5, 7, 12]);
        fireEvent.click(within(widget('MY ASSIGNED WORK')).getByRole('button', { name: 'Move MY ASSIGNED WORK up' }));
        expect(placedKeys()).toEqual(['assigned_work', 'on_duty_now', 'intel']);
        expect(placedSpans()).toEqual([7, 5, 12]);
    });
});

describe('edit mode', () => {
    it('EDIT LAYOUT shows the grip and the up · down · hide buttons, hides the links and the count, opens the tray between the rail and the grid; DONE with nothing changed writes nothing', () => {
        h.needsYou = [owed({ key: 'n-1', title: 'A report waits' })];
        h.onDutyCount = 4;
        h.features = { ...h.features, externalTools: { enabled: false } };   // Else the links widget is every member's third
        render(<MemberHome />);
        fireEvent.click(editButton());
        expect(editButton()).toHaveAttribute('aria-pressed', 'true');

        const first = widget('MY ASSIGNED WORK');
        expect(first).toHaveClass('border-accent-line');
        expect(first.querySelector('header .fa-grip-vertical')).not.toBeNull();
        expect(within(first).queryByRole('button', { name: 'ALL →' })).toBeNull();
        expect(within(first).queryByRole('radiogroup')).toBeNull();
        expect(within(first).getByRole('button', { name: 'Move MY ASSIGNED WORK up' })).toBeDisabled();
        expect(within(first).getByRole('button', { name: 'Move MY ASSIGNED WORK down' })).toBeEnabled();
        const hide = within(first).getByRole('button', { name: 'Hide MY ASSIGNED WORK' });
        expect(hide.className).toMatch(/risk/);
        const last = widget('ON DUTY NOW');   // the two every member can open, with no perms
        expect(within(last).getByRole('button', { name: 'Move ON DUTY NOW down' })).toBeDisabled();
        expect(within(last).queryByTestId('widget-count')).toBeNull();

        // The tray: one panel, in edit mode only, between the rail and the grid.
        const t = tray();
        expect(t.className).toMatch(/border-dashed/);
        expect(within(t).getByText('LAYOUT')).toBeInTheDocument();
        expect(rail().compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(t.compareDocumentPosition(grid()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(within(t).queryByRole('button', { name: /close/i })).toBeNull();
        expect(within(t).queryByRole('radiogroup')).toBeNull();
        expect(within(trayRow('ADD')).getByText('ALL WIDGETS ADDED')).toBeInTheDocument();

        fireEvent.click(editButton());
        expect(editButton()).toHaveAttribute('aria-pressed', 'false');
        expect(h.updateHomeLayout).not.toHaveBeenCalled();
        expect(screen.queryByRole('region', { name: 'Layout' })).toBeNull();
        expect(first.querySelector('header .fa-grip-vertical')).toBeNull();
        expect(within(widget('MY ASSIGNED WORK')).getByRole('button', { name: 'View all: My assigned work' })).toBeInTheDocument();
        expect(within(widget('ON DUTY NOW')).getByTestId('widget-count')).toHaveTextContent('4');
    });

    it('move down, DONE: ONE write carrying the reordered draft, sizes as stored', async () => {
        h.permissions = everyWidgetPerm();
        everyFeature();
        render(<MemberHome />);
        fireEvent.click(editButton());

        fireEvent.click(within(widget('MY ASSIGNED WORK')).getByRole('button', { name: 'Move MY ASSIGNED WORK down' }));
        expect(placedKeys().slice(0, 3)).toEqual(['on_duty_now', 'assigned_work', 'operations']);
        expect(h.updateHomeLayout).not.toHaveBeenCalled();

        fireEvent.click(editButton());
        expect(h.updateHomeLayout).toHaveBeenCalledTimes(1);
        const written = lastWrite();
        expect(written?.widgets.slice(0, 3)).toEqual([
            { key: 'on_duty_now', size: 'S' },
            { key: 'assigned_work', size: 'L' },
            { key: 'operations', size: 'M' },
        ]);
        expect(written?.widgets).toHaveLength(DEFAULT_HOME_LAYOUT.widgets.length);
        // Optimistic: the draft stays on screen while the write lands, and after.
        expect(placedKeys()[0]).toBe('on_duty_now');
        await waitFor(() => expect(placedKeys()[0]).toBe('on_duty_now'));
    });

    it('move up on the second widget swaps it with the first; the ends are disabled', () => {
        h.features = { ...h.features, externalTools: { enabled: false } };   // Else the links widget is every member's third
        render(<MemberHome />);
        fireEvent.click(editButton());
        fireEvent.click(within(widget('ON DUTY NOW')).getByRole('button', { name: 'Move ON DUTY NOW up' }));
        expect(placedKeys()).toEqual(['on_duty_now', 'assigned_work']);
        expect(within(widget('ON DUTY NOW')).getByRole('button', { name: 'Move ON DUTY NOW up' })).toBeDisabled();
        expect(within(widget('MY ASSIGNED WORK')).getByRole('button', { name: 'Move MY ASSIGNED WORK down' })).toBeDisabled();
    });

    it('drag: a widget dropped on another takes its place, the rows re-pack, and DONE writes that order once', async () => {
        h.permissions = new Set(['intel:view']);
        h.features = { ...h.features, externalTools: { enabled: false } };
        // OPERATIONS is stored but not the viewer's to open: it keeps its order among the rest and is written back.
        h.currentUser = viewer({ homeLayout: layoutOf(['assigned_work', 'operations', 'intel', 'on_duty_now']) });
        render(<MemberHome />);
        expect(widget('ON DUTY NOW')).not.toHaveAttribute('draggable');
        fireEvent.click(editButton());
        expect(placedKeys()).toEqual(['assigned_work', 'intel', 'on_duty_now']);

        // Something dragged in from outside the page (a file) is not a widget: no drop is offered and nothing moves.
        expect(fireEvent.dragOver(widget('MY ASSIGNED WORK'), { dataTransfer: { types: ['Files'], dropEffect: 'none' } })).toBe(true);
        fireEvent.drop(widget('MY ASSIGNED WORK'), { dataTransfer: { types: ['Files'] } });
        expect(placedKeys()).toEqual(['assigned_work', 'intel', 'on_duty_now']);

        // ON DUTY NOW dropped on the first widget takes its place; the rest shift down one.
        const dt = { effectAllowed: 'none', dropEffect: 'none', setData: vi.fn() };
        expect(widget('ON DUTY NOW')).toHaveAttribute('draggable', 'true');
        fireEvent.dragStart(widget('ON DUTY NOW'), { dataTransfer: dt });
        expect(dt.effectAllowed).toBe('move');
        expect(dt.setData).toHaveBeenCalledWith('text/plain', proseTitle('ON DUTY NOW'));
        expect(widget('ON DUTY NOW')).toHaveClass('opacity-50');
        expect(fireEvent.dragOver(widget('MY ASSIGNED WORK'), { dataTransfer: dt })).toBe(false);
        expect(widget('MY ASSIGNED WORK')).toHaveAttribute('data-drop-target', 'true');
        fireEvent.drop(widget('MY ASSIGNED WORK'), { dataTransfer: dt });
        fireEvent.dragEnd(widget('ON DUTY NOW'), { dataTransfer: dt });
        expect(placedKeys()).toEqual(['on_duty_now', 'assigned_work', 'intel']);
        expect(placedSpans()).toEqual([5, 7, 12]);
        expect(grid().querySelector('[data-drop-target]')).toBeNull();
        expect(widget('ON DUTY NOW')).not.toHaveClass('opacity-50');

        // MY ASSIGNED WORK dropped on a widget after it lands just after that one.
        fireEvent.dragStart(widget('MY ASSIGNED WORK'), { dataTransfer: dt });
        fireEvent.dragOver(widget('INTEL & CAUTIONS'), { dataTransfer: dt });
        fireEvent.drop(widget('INTEL & CAUTIONS'), { dataTransfer: dt });
        fireEvent.dragEnd(widget('MY ASSIGNED WORK'), { dataTransfer: dt });
        expect(placedKeys()).toEqual(['on_duty_now', 'intel', 'assigned_work']);
        expect(placedSpans()).toEqual([6, 6, 12]);
        expect(h.updateHomeLayout).not.toHaveBeenCalled();

        fireEvent.click(editButton());
        expect(h.updateHomeLayout).toHaveBeenCalledTimes(1);
        expect(lastWrite()).toEqual(layoutOf(['on_duty_now', 'operations', 'intel', 'assigned_work']));
        expect(widget('ON DUTY NOW')).not.toHaveAttribute('draggable');
        await act(async () => undefined);
    });

    it('drag: the ring goes when the pointer is in a gap between widgets or leaves the grid, never on a move inside a widget', () => {
        h.features = { ...h.features, externalTools: { enabled: false } };
        render(<MemberHome />);
        fireEvent.click(editButton());
        const dt = { effectAllowed: 'none', dropEffect: 'none', setData: vi.fn() };
        const ringed = () => grid().querySelector('[data-drop-target]')?.getAttribute('data-widget') ?? null;
        // A dragleave whose next element is `to` (jsdom's DragEvent carries no relatedTarget of its own).
        const leave = (from: Element, to: Element | null) => {
            const ev = createEvent.dragLeave(from, { dataTransfer: dt });
            Object.defineProperty(ev, 'relatedTarget', { value: to });
            fireEvent(from, ev);
        };
        fireEvent.dragStart(widget('ON DUTY NOW'), { dataTransfer: dt });
        fireEvent.dragOver(widget('MY ASSIGNED WORK'), { dataTransfer: dt });
        expect(ringed()).toBe('assigned_work');

        // From the widget's header into its body: still over it, the ring stays.
        const inside = widget('MY ASSIGNED WORK').querySelector('header') as HTMLElement;
        leave(inside, widget('MY ASSIGNED WORK'));
        expect(ringed()).toBe('assigned_work');

        // Into the gap between widgets: the pointer is over the grid itself, and no widget is the target.
        fireEvent.dragOver(grid(), { dataTransfer: dt });
        expect(ringed()).toBeNull();

        // Back over a widget, then out of the grid: the ring goes.
        fireEvent.dragOver(widget('MY ASSIGNED WORK'), { dataTransfer: dt });
        expect(ringed()).toBe('assigned_work');
        leave(widget('MY ASSIGNED WORK'), document.body);
        expect(ringed()).toBeNull();

        // A drop in a gap is no move: the drag's end clears what is left, and the order stands.
        fireEvent.dragOver(widget('MY ASSIGNED WORK'), { dataTransfer: dt });
        fireEvent.dragEnd(widget('ON DUTY NOW'), { dataTransfer: dt });
        expect(ringed()).toBeNull();
        expect(widget('ON DUTY NOW')).not.toHaveClass('opacity-50');
        expect(placedKeys()).toEqual(['assigned_work', 'on_duty_now']);
    });

    it('hide removes the widget; the tray offers it under ADD as a chip; the chip adds it back at S; DONE writes once', async () => {
        h.features = { ...h.features, externalTools: { enabled: false } };   // Else the links widget is every member's third
        render(<MemberHome />);
        fireEvent.click(editButton());
        fireEvent.click(within(widget('ON DUTY NOW')).getByRole('button', { name: 'Hide ON DUTY NOW' }));
        expect(placedKeys()).toEqual(['assigned_work']);

        const add = trayRow('ADD');
        const chip = within(add).getByRole('button', { name: 'Add On duty now' });
        expect(chip.querySelector('.fa-plus')).not.toBeNull();
        expect(chip.querySelector('.fa-user-shield')).not.toBeNull();
        expect(within(add).queryByText('ALL WIDGETS ADDED')).toBeNull();
        const shown = trayRow('ADDED');
        expect(within(shown).getByText('My assigned work')).toBeInTheDocument();
        expect(within(shown).queryByText('On duty now')).toBeNull();
        expect(within(shown).queryByRole('button')).toBeNull();   // shown chips carry no action

        fireEvent.click(chip);
        expect(placedKeys()).toEqual(['assigned_work', 'on_duty_now']);
        expect(within(trayRow('ADD')).queryByRole('button', { name: 'Add On duty now' })).toBeNull();
        expect(within(trayRow('ADD')).getByText('ALL WIDGETS ADDED')).toBeInTheDocument();
        expect(within(trayRow('ADDED')).getByText('On duty now')).toBeInTheDocument();

        fireEvent.click(editButton());
        expect(h.updateHomeLayout).toHaveBeenCalledTimes(1);
        // The default lists every key; the viewer's gated ones stay where they were (a preference,
        // not a permission), the hidden one is gone from the array, the re-added one is appended at S.
        const rest = DEFAULT_HOME_LAYOUT.widgets.filter((w) => w.key !== 'on_duty_now');
        expect(lastWrite()).toEqual({ v: 1, widgets: [...rest, { key: 'on_duty_now', size: 'S' }] });
        expect(screen.queryByRole('region', { name: 'Layout' })).toBeNull();
        await act(async () => undefined);
    });
});

// =============================================================================
// The tray's rows and the page hiding what you cannot open
// =============================================================================

describe("An ask's answer opens Arrange once (?view=dashboard&arrange=1)", () => {
    it('a request waiting when the home mounts opens the tray, once; a request while the home is up opens it at once', async () => {
        requestHomeArrange();
        render(<MemberHome />);
        await waitFor(() => expect(screen.getByRole('region', { name: 'Layout' })).toBeInTheDocument());
        cleanup();

        // Spent: the next mount is the plain home.
        render(<MemberHome />);
        await act(async () => {});
        expect(screen.queryByRole('region', { name: 'Layout' })).toBeNull();
        await act(async () => { requestHomeArrange(); });
        await waitFor(() => expect(screen.getByRole('region', { name: 'Layout' })).toBeInTheDocument());
    });
});

describe('the tray — absence and permission never share a word', () => {
    it('a permission-gated widget is under NO ACCESS, held by named members with Ask for access, never a plan, and never on the page', async () => {
        // Every module is ON for the org, but the viewer holds no permission at all.
        everyFeature();
        render(<MemberHome />);
        expect(screen.queryByRole('region', { name: 'MARKETPLACE' })).toBeNull();
        expect(screen.queryByTestId('body-marketplace')).toBeNull();
        fireEvent.click(editButton());
        const held = trayRow('NO ACCESS');
        expect(within(held).getByText('Marketplace')).toBeInTheDocument();
        expect(within(held).getByText('Open queue')).toBeInTheDocument();
        // Each names who holds it and offers the ask; the group word is a Client's alone.
        const market = held.querySelector('[data-tray-item="marketplace"]') as HTMLElement;
        await waitFor(() => expect(within(market).getByRole('button', { name: 'Ask for access' })).toBeInTheDocument());
        expect(within(market).getByText('Held by')).toBeInTheDocument();
        expect(within(market).getByText('Mara Quill')).toBeInTheDocument();
        expect(within(held).queryByText('Held by marketplace viewers.')).toBeNull();
        // Nothing is addable, and nothing on the tray says "plan" or "upgrade".
        expect(tray().textContent).not.toMatch(/plan/i);
        expect(tray().textContent).not.toMatch(/upgrade/i);
        expect(within(trayRow('ADD')).queryByText('Marketplace')).toBeNull();
        expect(screen.queryByRole('group', { name: 'MODULE OFF' })).toBeNull();   // an empty row is not drawn
    });

    it('a switched-off module is under MODULE OFF — even for a viewer who holds the permission — with "Turn on →" only for whoever can open Modules', () => {
        h.permissions = everyWidgetPerm();
        h.features = { marketplace: { enabled: false } };   // academy absent = off; government off
        render(<MemberHome />);
        expect(screen.queryByRole('region', { name: 'MARKETPLACE' })).toBeNull();
        expect(screen.queryByRole('region', { name: 'GOVERNMENT' })).toBeNull();
        fireEvent.click(editButton());
        const off = trayRow('MODULE OFF');
        expect(within(off).getByText('Marketplace is off')).toBeInTheDocument();
        expect(within(off).getByText('Academy is off')).toBeInTheDocument();
        expect(within(off).getByText('Government is off')).toBeInTheDocument();
        expect(within(off).queryByRole('button', { name: /turn/i })).toBeNull();
        expect(screen.queryByRole('group', { name: 'NO ACCESS' })).toBeNull();
        cleanup();

        // admin:access alone opens the console but not Modules — no switch to send them to.
        h.permissions = new Set(['marketplace:view', 'admin:access']);
        render(<MemberHome />);
        fireEvent.click(editButton());
        expect(within(trayRow('MODULE OFF')).queryByRole('button', { name: /turn .* on/i })).toBeNull();
        cleanup();

        h.permissions = new Set(['marketplace:view', 'admin:config:features']);
        render(<MemberHome />);
        fireEvent.click(editButton());
        const links = within(trayRow('MODULE OFF')).getAllByRole('button', { name: /turn .* on/i });
        expect(links.length).toBeGreaterThan(0);
        expect(links[0]).toHaveTextContent('Turn on →');
        fireEvent.click(links[0]);
        expect(h.openConsole).toHaveBeenCalledWith('modules');
    });

    it('"Turn on →" only where Modules draws the viewer that switch (Government on gov:admin, the rest on admin:config:features)', () => {
        h.features = { marketplace: { enabled: false } };   // academy absent = off; government off
        h.permissions = new Set(['marketplace:view', 'gov:view', 'gov:admin']);
        render(<MemberHome />);
        fireEvent.click(editButton());
        const off = trayRow('MODULE OFF');
        expect(within(off).queryByRole('button', { name: 'Turn Marketplace on in the Admin console' })).toBeNull();
        expect(within(off).queryByRole('button', { name: 'Turn Academy on in the Admin console' })).toBeNull();
        expect(within(off).getByRole('button', { name: 'Turn Government on in the Admin console' })).toBeInTheDocument();
        cleanup();

        h.permissions = new Set(['marketplace:view', 'gov:view', 'admin:config:features']);
        render(<MemberHome />);
        fireEvent.click(editButton());
        const off2 = trayRow('MODULE OFF');
        expect(within(off2).getByRole('button', { name: 'Turn Marketplace on in the Admin console' })).toBeInTheDocument();
        expect(within(off2).queryByRole('button', { name: 'Turn Government on in the Admin console' })).toBeNull();
    });

    it('lists every registry entry exactly once across the rows', () => {
        h.permissions = new Set(['operations:view', 'hr:view']);
        h.features = { academy: { enabled: true } };
        render(<MemberHome />);
        fireEvent.click(editButton());
        const items = Array.from(tray().querySelectorAll('[data-tray-item]')).map((el) => el.getAttribute('data-tray-item'));
        expect([...items].sort()).toEqual(['assigned_work', 'external_tools', 'government', 'intel', 'marketplace', 'my_courses', 'on_duty_now', 'open_queue', 'operations', 'recruitment']);
        expect(trayRow('ADDED').querySelectorAll('[data-tray-item]')).toHaveLength(5);   // assigned, on duty, operations, recruitment, we also use
        expect(within(trayRow('NO ACCESS')).getByText('My courses')).toBeInTheDocument();   // academy on, no academy:view
        expect(within(trayRow('MODULE OFF')).getByText('Marketplace is off')).toBeInTheDocument();
    });
});

describe('a stored layout with a key the viewer cannot open', () => {
    const stored: HomeLayout = {
        v: 1,
        widgets: [
            { key: 'marketplace', size: 'M' },   // the viewer lacks marketplace:view
            { key: 'on_duty_now', size: 'S' },
            { key: 'assigned_work', size: 'L' },
        ],
    };

    it('renders without it, and writes it back UNCHANGED at its place (a preference is not a permission)', async () => {
        h.currentUser = viewer({ homeLayout: stored });
        h.features = { marketplace: { enabled: true } };
        render(<MemberHome />);
        expect(placedKeys()).toEqual(['on_duty_now', 'assigned_work']);

        fireEvent.click(editButton());
        // The visible neighbour swap: moving ASSIGNED up swaps it with ON DUTY, not with the invisible marketplace slot.
        fireEvent.click(within(widget('MY ASSIGNED WORK')).getByRole('button', { name: 'Move MY ASSIGNED WORK up' }));
        expect(placedKeys()).toEqual(['assigned_work', 'on_duty_now']);
        expect(within(widget('MY ASSIGNED WORK')).getByRole('button', { name: 'Move MY ASSIGNED WORK up' })).toBeDisabled();
        fireEvent.click(editButton());

        expect(h.updateHomeLayout).toHaveBeenCalledTimes(1);
        expect(lastWrite()).toEqual({ v: 1, widgets: [
            { key: 'marketplace', size: 'M' },
            { key: 'assigned_work', size: 'L' },
            { key: 'on_duty_now', size: 'S' },
        ] });
        await act(async () => undefined);
    });

    it('a stored key the viewer cannot open is not "hidden" either — it is neither in the grid nor under ADD', () => {
        h.currentUser = viewer({ homeLayout: stored });
        h.features = { marketplace: { enabled: true } };
        render(<MemberHome />);
        fireEvent.click(editButton());
        expect(within(trayRow('ADD')).queryByText('Marketplace')).toBeNull();
        expect(within(trayRow('ADDED')).queryByText('Marketplace')).toBeNull();
        expect(within(trayRow('NO ACCESS')).getByText('Marketplace')).toBeInTheDocument();
    });
});

// =============================================================================
// The write: optimistic, a refusal reverts, an unmount mid-arrange flushes
// =============================================================================

describe('committing the arrangement', () => {
    it('a refused write is a risk toast and the page reverts to the stored arrangement', async () => {
        h.updateHomeLayout.mockRejectedValueOnce(new Error('The arrangement was refused.'));
        h.features = { ...h.features, externalTools: { enabled: false } };   // Else the links widget is every member's third
        render(<MemberHome />);
        fireEvent.click(editButton());
        fireEvent.click(within(widget('ON DUTY NOW')).getByRole('button', { name: 'Move ON DUTY NOW up' }));
        fireEvent.click(editButton());
        // Painted from the committed draft first…
        expect(placedKeys()).toEqual(['on_duty_now', 'assigned_work']);
        // …then the refusal lands.
        await waitFor(() => expect(h.addToast).toHaveBeenCalledTimes(1));
        expect(h.addToast.mock.calls[0][0]).toBe('Layout not saved');
        expect(h.addToast.mock.calls[0][3]).toMatchObject({ variant: 'error', description: 'The arrangement was refused.' });
        await waitFor(() => expect(placedKeys()).toEqual(['assigned_work', 'on_duty_now']));
    });

    it('unmounting while arranging commits the draft the same way — once, with the change', async () => {
        const { unmount } = render(<MemberHome />);
        fireEvent.click(editButton());
        fireEvent.click(within(widget('ON DUTY NOW')).getByRole('button', { name: 'Hide ON DUTY NOW' }));
        expect(h.updateHomeLayout).not.toHaveBeenCalled();
        unmount();
        expect(h.updateHomeLayout).toHaveBeenCalledTimes(1);
        expect(lastWrite()).toEqual({ v: 1, widgets: DEFAULT_HOME_LAYOUT.widgets.filter((w) => w.key !== 'on_duty_now') });
        await act(async () => undefined);
    });

    it('unmounting while arranging with nothing changed writes nothing', () => {
        const { unmount } = render(<MemberHome />);
        fireEvent.click(editButton());
        unmount();
        expect(h.updateHomeLayout).not.toHaveBeenCalled();
    });

    it('a refusal on the unmount flush still reaches the toast', async () => {
        h.updateHomeLayout.mockRejectedValueOnce(new Error('Refused.'));
        const { unmount } = render(<MemberHome />);
        fireEvent.click(editButton());
        fireEvent.click(within(widget('ON DUTY NOW')).getByRole('button', { name: 'Hide ON DUTY NOW' }));
        unmount();
        await waitFor(() => expect(h.addToast).toHaveBeenCalledTimes(1));
        expect(h.addToast.mock.calls[0][3]).toMatchObject({ variant: 'error', description: 'Refused.' });
    });
});

// =============================================================================
// The notices and the entry point
// =============================================================================

describe('the release briefing', () => {
    const DAY_ONE = {
        version: '16.0', seen: false,
        notices: [{ id: 'n1', module: 'notices', title: 'Notices go away when somebody deals with them', body: 'B', link: null, linkLabel: null, owed: false, subject: null, writtenAt: LONG_AGO }],
    };

    it('sits under the band and above Action required', () => {
        h.needsYou = [owed({ key: 'n-1', title: 'A report waits' })];
        h.releaseBriefing = DAY_ONE;
        render(<MemberHome />);
        const card = screen.getByRole('status', { name: 'What changed for you · v16.0' });
        expect(band().compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(card.compareDocumentPosition(rail()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(h.ackRelease).not.toHaveBeenCalled();
    });

    it('dismissed, it hands focus to the band\'s greeting — never to <body>', () => {
        h.releaseBriefing = DAY_ONE;
        render(<MemberHome />);
        const gotIt = screen.getByRole('button', { name: 'Got it' });
        gotIt.focus();
        fireEvent.click(gotIt);
        expect(screen.queryByRole('status', { name: 'What changed for you · v16.0' })).toBeNull();
        expect(document.activeElement).toBe(within(band()).getByRole('heading', { level: 1 }));
        expect(h.ackRelease).toHaveBeenCalledTimes(1);
    });

    it('nothing under the band without a briefing', () => {
        render(<MemberHome />);
        expect(screen.queryByRole('status', { name: /What changed for you/ })).toBeNull();
    });
});

describe('the notices and the entry point', () => {
    it('renders the org\'s notices addressed to the viewer, unexpired, one quiet line each that opens the notice, above the grid and below Action required', () => {
        h.needsYou = [owed({ key: 'n-1', title: 'A report waits' })];
        h.announcements = [
            { id: 'a1', title: 'For members', body: 'Read me', author: 'Ops', type: 'Information', audience: ['Member'], publishDate: LONG_AGO },
            { id: 'a2', title: 'For admins', body: 'Not you', author: 'Ops', type: 'Information', audience: ['Admin'], publishDate: LONG_AGO },
            { id: 'a3', title: 'Expired', body: 'Gone', author: 'Ops', type: 'Information', audience: ['Member'], publishDate: LONG_AGO, expiryDate: new Date(Date.now() - HOUR).toISOString() },
        ];
        // The audience is read off what the viewer holds: a member (request:accept), not an Admin (no admin:access).
        h.currentUser = viewer({ permissions: ['request:accept'] });
        render(<MemberHome />);
        // ONE panel from the org (the kit OrgNoticeGroup, lines): each notice one line, its poster on it; the line opens it.
        const notices = screen.getByRole('region', { name: 'From Lyra Org' });
        expect(within(notices).getByText('For members')).toBeInTheDocument();
        expect(within(notices).getByText('1 active')).toBeInTheDocument();
        const line = within(notices).getByRole('button', { name: /For members/ });
        expect(line).toHaveAttribute('aria-expanded', 'false');
        expect(line).toHaveTextContent(/Ops · /);
        expect(notices).not.toHaveTextContent('Read me');
        fireEvent.click(line);
        expect(line).toHaveAttribute('aria-expanded', 'true');
        expect(notices).toHaveTextContent('Read me');
        expect(notices).toHaveTextContent('Posted by Ops');
        expect(within(notices).queryByText('For admins')).toBeNull();
        expect(within(notices).queryByText('Expired')).toBeNull();
        expect(rail().compareDocumentPosition(notices) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(notices.compareDocumentPosition(grid()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        // In edit mode the tray sits under Edit layout, after the notices and before the grid.
        fireEvent.click(editButton());
        expect(screen.getByRole('region', { name: 'From Lyra Org' }).compareDocumentPosition(tray()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(tray().compareDocumentPosition(grid()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('an Admin\'s home shows the Members\' notices as well as the Admins\' (2026-10-06); a Client-only one stays off it', () => {
        h.announcements = [
            { id: 'a1', title: 'For members', body: 'Read me', author: 'Ops', type: 'Information', audience: ['Member'], publishDate: LONG_AGO },
            { id: 'a2', title: 'For admins', body: 'You too', author: 'Ops', type: 'Information', audience: ['Admin'], publishDate: LONG_AGO },
            { id: 'a4', title: 'For clients', body: 'Not you', author: 'Ops', type: 'Information', audience: ['Client'], publishDate: LONG_AGO },
        ];
        h.currentUser = viewer({ role: UserRole.Admin, permissions: ['admin:access', 'request:accept'] });
        render(<MemberHome />);
        const notices = screen.getByRole('region', { name: 'From Lyra Org' });
        expect(within(notices).getByText('For members')).toBeInTheDocument();
        expect(within(notices).getByText('For admins')).toBeInTheDocument();
        expect(within(notices).queryByText('For clients')).toBeNull();
        expect(within(notices).getByText('2 active')).toBeInTheDocument();
        // The two share one panel, so the narrow one says who it is for; the one every member reads carries no mark.
        const rows = Array.from(notices.querySelectorAll('[data-notice-line]'));
        expect(rows.find((r) => r.textContent?.includes('For admins'))?.querySelector('[data-notice-tag]')).toHaveTextContent('Admins only');
        expect(rows.find((r) => r.textContent?.includes('For members'))?.querySelector('[data-notice-tag]')).toBeNull();
    });

    it('a member\'s home never marks a notice by audience (nothing to tell apart)', () => {
        h.announcements = [
            { id: 'a1', title: 'For members', body: 'Read me', author: 'Ops', type: 'Information', audience: ['Member'], publishDate: LONG_AGO },
        ];
        h.currentUser = viewer({ permissions: ['request:accept'] });
        render(<MemberHome />);
        expect(document.querySelector('[data-notice-tag]')).toBeNull();
    });

    it('draws no notices region when nothing is addressed to the viewer', () => {
        render(<MemberHome />);
        expect(screen.queryByRole('region', { name: 'From Lyra Org' })).toBeNull();
        expect(document.querySelector('[data-org-notices]')).toBeNull();
    });

    it('DashboardView is the member home, and nothing of the v15 dashboard survives', () => {
        render(<DashboardView />);
        expect(screen.getByTestId('member-home')).toBeInTheDocument();
        expect(screen.queryByText(/Quick Actions/i)).toBeNull();
        expect(screen.queryByText(/Good (Morning|Afternoon|Evening)/i)).toBeNull();
        expect(screen.queryByText(/Pending Requests|Active Cautions|On-Duty Members/i)).toBeNull();
        expect(screen.queryByRole('tab')).toBeNull();
    });

    it('renders nothing without a viewer', () => {
        h.currentUser = null;
        const { container } = render(<MemberHome />);
        expect(container.innerHTML).toBe('');
    });
});

// =============================================================================
// The kit: OwedRow's dressings (tile · cta) and its `rail` variant
// =============================================================================

describe('OwedRow — tile and cta (the rail\'s dressing on the kit row)', () => {
    const NOW = Date.parse('2026-09-21T12:00:00Z');

    it('without them the row is exactly what the bell renders; with them neither reaches the DOM root', () => {
        const { rerender } = render(<OwedRow kind="action" title="Plain" at={NOW - HOUR} now={NOW} onOpen={() => undefined} data-testid="row" />);
        expect(document.querySelector('[data-tile-tone]')).toBeNull();
        expect(document.querySelector('[data-cta]')).toBeNull();

        rerender(<OwedRow kind="action" title="Dressed" at={NOW - HOUR} now={NOW} onOpen={() => undefined} tile={{ icon: 'fa-key', tone: 'info' }} cta={{ label: 'REVIEW', hot: true }} data-testid="row" />);
        const root = screen.getByTestId('row');
        for (const attr of ['tile', 'cta', 'variant']) expect(root).not.toHaveAttribute(attr);
        expect(root.querySelector('[data-tile-tone="info"] .fa-key')).not.toBeNull();
        const word = screen.getByText('REVIEW');
        expect(word).toHaveAttribute('data-cta', 'hot');
        expect(word.tagName).toBe('SPAN');
        // ONE control: the word is inside the row's open button, and there is no second button.
        expect(screen.getAllByRole('button')).toHaveLength(1);
        expect(word.closest('button')).toBe(screen.getByRole('button'));
    });

    it('the cta is a word for the open control, so it is not rendered on a row that cannot be opened', () => {
        render(<OwedRow kind="fyi" title="Static" at={NOW - HOUR} now={NOW} cta={{ label: 'OPEN' }} tile={{ icon: 'fa-store', tone: 'accent' }} />);
        expect(screen.queryByText('OPEN')).toBeNull();
        expect(document.querySelector('[data-cta]')).toBeNull();
        // The tile is decoration and stays.
        expect(document.querySelector('[data-tile-tone="accent"]')).not.toBeNull();
        expect(screen.queryAllByRole('button')).toHaveLength(0);
    });

    it('every tone paints the tile from the token layer, and a plain cta is framed, not filled', () => {
        for (const tone of ['ok', 'warn', 'risk', 'info', 'accent', 'mute'] as const) {
            cleanup();
            render(<OwedRow kind="action" title={tone} at={NOW - HOUR} now={NOW} onOpen={() => undefined} tile={{ icon: 'fa-circle', tone }} cta={{ label: 'OPEN' }} />);
            const tile = document.querySelector(`[data-tile-tone="${tone}"]`) as HTMLElement;
            expect(tile).not.toBeNull();
            expect(tile.className).toMatch(tone === 'mute' ? /text-mute/ : tone === 'accent' ? /text-accent/ : new RegExp(`text-${tone}`));
            expect(screen.getByText('OPEN')).toHaveAttribute('data-cta', 'plain');
            expect(screen.getByText('OPEN').className).not.toMatch(/bg-accent(?!-)/);
        }
    });
});

describe('OwedRow — the rail variant (design 1a)', () => {
    const NOW = Date.parse('2026-09-21T12:00:00Z');

    it('house is the bell\'s row: the kind line with the ownership word and the age, the detail, and Remove where allowed', () => {
        render(<OwedRow kind="fyi" title="A notice" detail="Its detail" at={NOW - 4 * HOUR} now={NOW} onOpen={() => undefined} onDelete={() => undefined} grouped={3} data-testid="row" />);
        expect(screen.getByText('FYI')).toBeInTheDocument();
        expect(screen.getByText('GROUPED · 3')).toBeInTheDocument();
        expect(screen.getByText('4h').tagName).toBe('TIME');
        expect(screen.getByText('Its detail')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument();
        expect(screen.getByTestId('row')).not.toHaveAttribute('data-owed-variant');
    });

    it('rail drops the kind line — no chip, no ownership word, no age — and never renders Remove', () => {
        render(<OwedRow kind="fyi" variant="rail" title="A notice" detail="Its detail" at={NOW - 4 * HOUR} now={NOW} onOpen={() => undefined} onDelete={() => undefined} grouped={3} data-testid="row" />);
        expect(screen.getByTestId('row')).toHaveAttribute('data-owed-variant', 'rail');
        expect(screen.queryByText('FYI')).toBeNull();
        expect(screen.queryByText(/GROUPED/)).toBeNull();
        expect(document.querySelector('time')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
        expect(screen.getAllByRole('button')).toHaveLength(1);
        // What the kind line said is folded into the one mono meta line.
        expect(document.querySelector('[data-owed-meta]')).toHaveTextContent(/^Its detail · Grouped · 3$/);
        expect((document.querySelector('[data-owed-meta]') as HTMLElement).className).toMatch(/font-mono/);
    });

    it('rail folds an action\'s diffusion into the meta: alone when there is no detail, after the detail otherwise, and never twice', () => {
        const { rerender } = render(<OwedRow kind="action" variant="rail" title="Owed" at={NOW - HOUR} now={NOW} onOpen={() => undefined} others={17} />);
        expect(document.querySelector('[data-owed-meta]')).toHaveTextContent(/^Assigned to 18 people$/);
        expect(screen.queryByText(/YOURS/)).toBeNull();

        rerender(<OwedRow kind="action" variant="rail" title="Owed" detail="Daymar" at={NOW - HOUR} now={NOW} onOpen={() => undefined} others={2} />);
        expect(document.querySelector('[data-owed-meta]')).toHaveTextContent(/^Daymar · Assigned to 3 people$/);

        // useActionRequired already writes the diffusion line INTO the detail: it is not repeated.
        rerender(<OwedRow kind="action" variant="rail" title="Owed" detail="Assigned to 18 people" at={NOW - HOUR} now={NOW} onOpen={() => undefined} others={17} />);
        expect(document.querySelector('[data-owed-meta]')).toHaveTextContent(/^Assigned to 18 people$/);

        // An action nobody else can clear, with no detail: no meta line at all — the title stands alone.
        rerender(<OwedRow kind="action" variant="rail" title="Owed" at={NOW - HOUR} now={NOW} onOpen={() => undefined} />);
        expect(document.querySelector('[data-owed-meta]')).toBeNull();
    });

    it('rail keeps the tile and the cta, and a resolved row still names who acted', () => {
        render(<OwedRow kind="resolved" variant="rail" title="Done" resolvedBy={{ name: 'Mara Voss', after: 'issued it' }} at={NOW - HOUR} now={NOW} onOpen={() => undefined} tile={{ icon: 'fa-key', tone: 'info' }} cta={{ label: 'OPEN' }} />);
        expect(document.querySelector('[data-tile-tone="info"] .fa-key')).not.toBeNull();
        expect(screen.getByText('OPEN')).toHaveAttribute('data-cta', 'plain');
        expect(screen.getByText('Mara Voss issued it')).toBeInTheDocument();
        expect(screen.queryByText('Resolved')).toBeNull();
        expect(screen.queryByText('NOT DELETED')).toBeNull();
    });
});

describe('the notices read ROLE grants, never an office\'s', () => {
    it('a member whose Member-tier permissions come only from an office reads the Clients\' notices, not the Members\'', () => {
        h.announcements = [
            { id: 'a1', title: 'For members', body: 'Read me', author: 'Ops', type: 'Information', audience: ['Member'], publishDate: LONG_AGO },
            { id: 'a4', title: 'For clients', body: 'Them', author: 'Ops', type: 'Information', audience: ['Client'], publishDate: LONG_AGO },
        ];
        h.currentUser = viewer({ permissions: ['request:accept', 'user:toggle_duty'], officePermissions: ['request:accept', 'user:toggle_duty'] });
        render(<MemberHome />);
        const notices = screen.getByRole('region', { name: 'From Lyra Org' });
        expect(within(notices).getByText('For clients')).toBeInTheDocument();
        expect(within(notices).queryByText('For members')).toBeNull();
        cleanup();
        // The same permissions on the role: the Members' notice.
        h.currentUser = viewer({ permissions: ['request:accept', 'user:toggle_duty'], officePermissions: [] });
        render(<MemberHome />);
        expect(within(screen.getByRole('region', { name: 'From Lyra Org' })).getByText('For members')).toBeInTheDocument();
    });
});
// =============================================================================
// Action required's door to the Needs-you page, while it is still being read too
// =============================================================================

describe("Action required's door opens the Needs-you page", () => {
    it('the heading door is there while the figure is being read, and draws no figure', () => {
        h.loaded = false;
        render(<MemberHome />);
        const door = within(rail()).getByTestId('needs-you-open');
        expect(door).toHaveAttribute('href', '?view=needs-you');
        expect(rail().textContent).not.toMatch(/[0-9]/);
        fireEvent.click(door);
        expect(h.setActiveView).toHaveBeenCalledWith('needs-you');
    });
});
