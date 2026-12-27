import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within, fireEvent } from '@testing-library/react';

// =============================================================================
// HR's overview is never a lone row in an empty frame
// =============================================================================
// What stayed, for a member without HR permissions, was ONE full-width "My record" row in the main column
// and the quick options in a 320 px aside: a half-empty page. The avatar menu owns "My record"; a plain
// member's Overview is the asks, full width. The overview is the v15 body People Ops mounts at Action
// required (an HR reader's), so it is rendered on its own here, and the hub's other rules are held on
// People Ops (PeopleOpsView).

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => iso, { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
    permissions: new Set<string>(),
    none: [] as unknown[],
    fetching: {},
    openTransfer: vi.fn(),
    openClearance: vi.fn(),
    openConsole: vi.fn(),
    openPeopleOps: vi.fn(),
    replacePeopleOps: vi.fn(),
    page: null as string | null,
    tab: null as string | null,
    roleId: 2,
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Pilot Five', roleId: h.roleId, permissions: [] }, hasPermission: (p: string) => h.permissions.has(p) }),
    useFormatDate: () => h.fmt,
}));
// The org's system Client role is 9: a viewer on it is a Client whatever they hold (the view gate's rule).
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ refreshHR: vi.fn(async () => undefined), isFetching: h.fetching, orgMeta: { clientRoleId: 9, features: {} } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        openConsole: h.openConsole, peopleOpsPage: h.page, peopleOpsTab: h.tab, peopleOpsAct: null,
        openPeopleOps: h.openPeopleOps, replacePeopleOps: h.replacePeopleOps, clearPeopleOpsAct: () => undefined,
    }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: h.none }) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: h.none, hrInterviews: h.none, hrJobs: h.none, hrTransfers: h.none }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openTransferModal: h.openTransfer, openRequestClearanceModal: h.openClearance }) }));
// The tracker and the gazette are not under test here: stand-ins show which page People Ops opened.
vi.mock('../components/views/peopleOps/onboarding/OnboardingPage', () => ({ default: () => <div data-testid="probation-tracker" /> }));
vi.mock('../components/views/peopleOps/openings/OpeningsPage', () => ({ default: () => <div data-testid="gazette" /> }));
// Action required is its own page over people_needs_you (the v15 command centre came off the landing).
vi.mock('../components/views/peopleOps/needsYou/NeedsYouPage', () => ({ default: () => <div data-testid="needs-you" /> }));
vi.mock('../components/views/peopleOps/peopleOpsClient', async (orig) => ({
    ...(await orig<typeof import('../components/views/peopleOps/peopleOpsClient')>()),
    readNeedsYou: () => new Promise(() => undefined),
    readOfficerCount: async () => null,
}));

const { peopleOpsPlaceOfHrTab } = await import('../lib/moduleNav');
const PeopleOpsView = (await import('../components/views/peopleOps/shell/PeopleOpsView')).default;

beforeEach(() => {
    h.permissions = new Set(['hr:view']);
    h.roleId = 2;
    h.page = null;
    h.tab = null;
    h.openConsole.mockClear();
    h.openTransfer.mockClear();
    h.openClearance.mockClear();
    h.openPeopleOps.mockClear();
    h.replacePeopleOps.mockClear();
    try { localStorage.removeItem('hr_active_tab'); } catch { /* jsdom without storage */ }
});
afterEach(cleanup);

// v15's HR Overview body (OverviewTab) is deleted: its command centre is Action required, its asks the record's Requests tab
// (transfer, clearance, applications) and Openings (the gazette).
describe('People Ops lands an HR reader on Action required', () => {
    it('an HR reader opens on Action required', () => {
        h.permissions = new Set(['hr:view', 'hr:recruiter']);
        render(<PeopleOpsView />);
        expect(screen.getByTestId('needs-you')).toBeInTheDocument();
        expect(peopleOpsPlaceOfHrTab('gazette')).toEqual({ page: 'openings', tab: 'openings' });
    });

    it('Interview templates moved to the console: the page says where, and opens it for hr:admin', () => {
        h.permissions = new Set(['hr:view', 'hr:admin']);
        h.page = 'recruitment';
        h.tab = 'templates';
        render(<PeopleOpsView />);
        const moved = screen.getByTestId('protocols-moved');
        expect(moved).toHaveTextContent('Interview protocols are in Admin console › People › Interview protocols.');
        fireEvent.click(within(moved).getByRole('button', { name: 'Open Interview protocols' }));
        expect(h.openConsole).toHaveBeenCalledWith('people.protocols');
    });
});

// =============================================================================
// Fold 3 — the Probation count is HR's
// =============================================================================
// The roster carries another member's probation dates only to HR's rungs and admin:user:update, so a plain member's count
// would be a confident 0 (or 1, their own). The tracker is People Ops' Onboarding, which only the tracker's own gate
// draws (hidden, never greyed).
describe('People Ops: Onboarding holds the probation tracker', () => {
    const sectionRow = () => document.querySelector('[data-module-sections]') as HTMLElement | null;
    const onboarding = () => Array.from(sectionRow()?.querySelectorAll('a, button') ?? []).find((x) => /^Onboarding/.test(x.textContent ?? ''));

    it('hr:view alone: no Onboarding, and an address naming it lands on Openings instead', () => {
        h.page = 'onboarding';
        render(<PeopleOpsView />);
        expect(screen.getByTestId('gazette'), 'vacuity: the landing rendered').toBeInTheDocument();
        expect(onboarding()).toBeUndefined();
        expect(screen.queryByTestId('probation-tracker')).toBeNull();
        expect(h.replacePeopleOps).toHaveBeenCalledWith('openings', { tab: 'openings' });
    });

    it.each([['hr:recruiter'], ['hr:admin']])('hr:view + %s: Onboarding opens the tracker', (perm) => {
        h.permissions = new Set(['hr:view', perm]);
        h.page = 'onboarding';
        render(<PeopleOpsView />);
        expect(onboarding()).toHaveAttribute('aria-current', 'page');
        expect(screen.getByTestId('probation-tracker')).toBeInTheDocument();
    });
});

// =============================================================================
// A position is defined in Admin Console › Structure › Positions: People Ops' door to that page is drawn only for a viewer
// who can open it (the console's gate: hr:manage:positions, never a Client, and not an HR rung, so an HR admin without it
// gets no door). A stored v15 tab (Notices included) steers nothing: People Ops opens on the address or the landing.
describe('People Ops — Positions is a door to the console; a stored tab steers nothing', () => {
    const positionsRow = () => screen.queryAllByRole('button', { name: /^Positions/ });

    it('hr:manage:positions with HR staff rights: the Positions door opens Structure › Positions', () => {
        h.permissions = new Set(['hr:view', 'hr:recruiter', 'hr:manage:positions']);
        render(<PeopleOpsView />);
        const rows = positionsRow();
        expect(rows.length).toBeGreaterThan(0);
        fireEvent.click(rows[0]);
        expect(h.openConsole).toHaveBeenCalledWith('structure.positions');
        expect(h.openConsole).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['an HR recruiter', ['hr:view', 'hr:recruiter']],
        ['an HR admin (hr:manage:positions is not a rung)', ['hr:view', 'hr:admin']],
    ])('%s without hr:manage:positions: no Positions door (hidden, never greyed)', (_who, perms) => {
        h.permissions = new Set(perms);
        render(<PeopleOpsView />);
        expect(document.querySelector('[data-module-sections]'), 'vacuity: the HR staff sections rendered').not.toBeNull();
        expect(positionsRow()).toHaveLength(0);
    });

    it('a Client (by the Client ROLE ID) holding hr:manage:positions gets no door and no section (People Ops is not theirs)', () => {
        h.permissions = new Set(['hr:view', 'hr:recruiter', 'hr:manage:positions']);
        h.roleId = 9;
        render(<PeopleOpsView />);
        expect(screen.getByTestId('people-ops-refused'), 'vacuity: the refusal rendered').toBeInTheDocument();
        expect(document.querySelector('[data-module-sections]')).toBeNull();
        expect(positionsRow()).toHaveLength(0);
    });

    it('a stored Notices tab (or any v15 tab) is removed and the landing opens', () => {
        try { localStorage.setItem('hr_active_tab', 'notices'); } catch { /* jsdom without storage */ }
        h.permissions = new Set(['hr:view', 'hr:recruiter', 'hr:manage:positions']);
        render(<PeopleOpsView />);
        expect(screen.queryByRole('tab', { name: /^Notices/ })).toBeNull();
        expect(screen.getByTestId('needs-you'), 'the landing, not an empty frame').toBeInTheDocument();
        expect(localStorage.getItem('hr_active_tab')).toBeNull();
    });
});
