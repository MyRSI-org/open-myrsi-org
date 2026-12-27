import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor, configure } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';
import { bootSettled } from './helpers/addressBoot';

// =============================================================================
// People Ops' address: `?view=people-ops&page=<page>&tab=<tab>` (lib/addressable.ts), the bare view the viewer's landing (Action
// required for an HR reader, else Openings), which the shell names. Every old way in lands on People Ops and the entry is
// REPLACED, never history (no Back loop): `?view=hr`, the five state-only case-file views, a stored `setActiveView('hr')` (the
// sidebar's old key, every v15 caller), a bell row linking `hr`, a v15 tab's new place. A case file the app opened is reopened by
// Back while its record is held (as v15 did). The bare landing is never written, so walking in is one entry and walking in on the
// landing is none; a move naming no tab opens the page's first. Driven through the real NavigationProvider, AddressableRecords
// and the People Ops shell (its corrections are the landing), as intelAddress.test.tsx drives Intelligence; the v15 bodies are
// stand-ins.
// =============================================================================

const { addToast, gate, refreshHR, fmt, NONE, modals } = vi.hoisted(() => ({
    addToast: vi.fn(),
    gate: { perms: new Set<string>(), hrOn: true, client: false },
    refreshHR: vi.fn(async () => undefined),
    fmt: Object.assign((s: string) => s, { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
    NONE: [] as unknown[],
    modals: { openAddProspectModal: vi.fn(), openAddCaseFileModal: vi.fn(), openCreateJobModal: vi.fn() },
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn(), getOperation: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Pilot Three', role: 'Member', roleId: gate.client ? 1 : 2 }, hasPermission: (p: string) => gate.perms.has(p) }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { hr: { enabled: gate.hrOn } }, clientRoleId: 1 }, isFetching: {}, refreshHR }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: NONE, hrJobs: NONE, hrInterviews: NONE, hrTransfers: NONE, hrRead: { answered: true, applicants: true, interviews: true, transfers: true, failed: false }, refreshHR: vi.fn() }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: NONE }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => modals }));
// The v15 bodies are not under test: a stand-in per body names which one the shell drew.
const stub = (id: string) => ({ default: () => <div data-testid={`body-${id}`} /> });
vi.mock('../components/views/peopleOps/needsYou/NeedsYouPage', () => stub('overview'));
vi.mock('../components/views/peopleOps/casework/CaseworkRegister', () => stub('casework'));
vi.mock('../components/views/peopleOps/openings/OpeningsPage', () => stub('gazette'));
vi.mock('../components/views/hr/MyApplicationsTab', () => stub('my-applications'));
vi.mock('../components/views/hr/MyTransfersTab', () => stub('my-transfers'));
vi.mock('../components/views/peopleOps/recruitment/RecruitmentPage', () => stub('ats'));
vi.mock('../components/views/peopleOps/interviews/InterviewsPage', () => stub('interviews'));
// Manage › People (Casework's Members and Clients moved there): the stand-in names the tab it was opened on, and
// presses a tab (onFilter) or reaches one by an arrow key (onKeyFilter) as its TabStrip would.
vi.mock('../components/views/peopleOps/manage/ManagePeoplePage', () => ({
    default: ({ filter, onFilter, onKeyFilter }: { filter: string; onFilter: (k: string) => void; onKeyFilter?: (k: string) => void }) => (
        <div data-testid={`body-people-${filter}`}>
            <button type="button" data-testid="manage-press-clients" onClick={() => onFilter('clients')} />
            <button type="button" data-testid="manage-key-no-unit" onClick={() => onKeyFilter?.('no-unit')} />
        </div>
    ),
}));
vi.mock('../components/views/peopleOps/onboarding/OnboardingPage', () => stub('probation'));
vi.mock('../components/views/admin/AdminJobsTab', () => stub('manage'));
vi.mock('../components/views/personnel/unit/UnitPage', () => ({ OwnUnitPage: () => <div data-testid="body-my-unit" /> }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import { useOpenNotificationLink } from '../hooks/useOpenNotificationLink';
import {
    LEGACY_HR_CASE_VIEWS, PEOPLE_OPS_PAGES, PEOPLE_OPS_TABS, formatAddress, linkTargetView, parseAddress,
} from '../lib/addressable';
import { HR_TAB_PLACE, PEOPLE_OPS_NAV, moduleJumpRows } from '../lib/moduleNav';
import { canOpenView, type ViewGateContext } from '../lib/viewGates';

// Imported once the stand-ins above exist (the mock factories read them when the shell's bodies load).
const PeopleOpsView = (await import('../components/views/peopleOps/shell/PeopleOpsView')).default;

// Under load a lazy page or an effect's address write can take seconds: wait for the state, on a budget that means a hang.
configure({ asyncUtilTimeout: timeBudget(15_000) });
vi.setConfig({ testTimeout: timeBudget(30_000) });
const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);
const READER = ['hr:view', 'hr:recruiter'];

function Probe() {
    const nav = useNavigation();
    const openLink = useOpenNotificationLink();
    return (
        <div>
            <span data-testid="where">{`${nav.activeView}:${nav.peopleOpsPage ?? ''}:${nav.peopleOpsTab ?? ''}`}</span>
            <button type="button" onClick={() => nav.setActiveView('hr')}>go-hr</button>
            <button type="button" onClick={() => nav.setActiveView('people-ops')}>go-people-ops</button>
            <button type="button" onClick={() => nav.setActiveView('dashboard')}>go-dashboard</button>
            {/* The avatar menu's Job gazette (Header) and the record's Openings door (SelfActions) name the page alone. */}
            <button type="button" onClick={() => nav.openPeopleOps('openings')}>menu-job-gazette</button>
            <button type="button" onClick={() => nav.openPeopleOps('openings', { tab: 'my-unit' })}>open-my-unit</button>
            <button type="button" onClick={() => nav.openPeopleOps('recruitment', { tab: 'interviews' })}>open-interviews</button>
            <button type="button" onClick={() => nav.openPeopleOps('manage')}>open-manage</button>
            <button type="button" onClick={() => nav.openPeopleOps('recruitment', { act: 'applicant' })}>act-applicant</button>
            <button type="button" onClick={() => openLink('hr')}>link-hr</button>
            <button type="button" onClick={() => openLink('?view=hr')}>link-hr-address</button>
            <button type="button" onClick={() => openLink('?view=people-ops&page=casework&tab=members')}>link-members</button>
            {Object.entries(HR_TAB_PLACE).map(([tab, to]) => (
                <button key={tab} type="button" onClick={() => nav.openPeopleOps(to.page, { tab: to.tab })}>{`v15-${tab}`}</button>
            ))}
        </div>
    );
}
function Shell() {
    const { activeView } = useNavigation();
    return activeView === 'people-ops' ? <PeopleOpsView /> : null;
}
function Authed() {
    return (
        <NavigationProvider>
            <AddressableRecords />
            <Probe />
            <Shell />
        </NavigationProvider>
    );
}
const where = () => screen.getByTestId('where').textContent;
const click = async (label: string) => { await act(async () => { screen.getByText(label).click(); }); };
const back = async () => { await act(async () => { window.history.back(); }); };

beforeEach(() => {
    addToast.mockReset();
    modals.openAddProspectModal.mockReset();
    sessionStorage.clear();
    try { localStorage.clear(); } catch { /* jsdom without storage */ }
    setUrl('/');
    gate.perms = new Set(['hr:view']);
    gate.hrOn = true;
    gate.client = false;
});

describe('lib/addressable: People Ops\' pages and tabs', () => {
    it('every page and tab round-trips; a page\'s first tab is never written; the bare view is the landing', () => {
        for (const page of PEOPLE_OPS_PAGES) {
            for (const [i, tab] of PEOPLE_OPS_TABS[page].entries()) {
                const written = formatAddress('/', { view: 'people-ops', peopleOpsPage: page, peopleOpsTab: tab });
                expect(written, `${page}/${tab}`).toBe(i === 0 ? `/?view=people-ops&page=${page}` : `/?view=people-ops&page=${page}&tab=${tab}`);
                const read = parseAddress(written.slice(1));
                expect(read.view).toBe('people-ops');
                expect(read.peopleOpsPage).toBe(page);
                expect(read.peopleOpsTab ?? PEOPLE_OPS_TABS[page][0]).toBe(tab);
                expect(read.peopleOpsLegacy).toBeUndefined();
            }
        }
        expect(formatAddress('/', { view: 'people-ops' })).toBe('/?view=people-ops');
    });

    it('an unknown page or a tab of another page is dropped, never passed on', () => {
        expect(parseAddress('?view=people-ops&page=desk')).toEqual({ view: 'people-ops' });
        expect(parseAddress('?view=people-ops&page=openings&tab=board')).toEqual({ view: 'people-ops', peopleOpsPage: 'openings' });
        expect(parseAddress('?view=people-ops&tab=members')).toEqual({ view: 'people-ops' });
        expect(formatAddress('/', { view: 'people-ops', peopleOpsPage: 'onboarding', peopleOpsTab: 'members' })).toBe('/?view=people-ops&page=onboarding');
        // Only People Ops reads these params.
        expect(parseAddress('?view=fleet&page=casework&tab=members')).toEqual({ view: 'fleet' });
    });

    it('Casework\'s old Members and Clients read as Manage › People with that filter, marked to be replaced', () => {
        expect(parseAddress('?view=people-ops&page=casework&tab=members')).toEqual({ view: 'people-ops', peopleOpsPage: 'manage', peopleOpsLegacy: 'casework/members' });
        expect(parseAddress('?view=people-ops&page=casework&tab=clients')).toEqual({ view: 'people-ops', peopleOpsPage: 'manage', peopleOpsTab: 'clients', peopleOpsLegacy: 'casework/clients' });
        expect(formatAddress('/', parseAddress('?view=people-ops&page=casework&tab=clients'))).toBe('/?view=people-ops&page=manage&tab=clients');
        // Casework keeps one tab; Members and Clients are not its tabs any more.
        expect(PEOPLE_OPS_TABS.casework).toEqual(['cases']);
        expect(PEOPLE_OPS_TABS.manage).toEqual(['members', 'clients', 'onboarding', 'no-unit']);
    });

    it('the HR hub and the five state-only case-file views read as People Ops\' landing, marked to be replaced', () => {
        for (const view of ['hr', ...LEGACY_HR_CASE_VIEWS]) {
            expect(parseAddress(`?view=${view}`), view).toEqual({ view: 'people-ops', peopleOpsLegacy: view });
            expect(formatAddress('/', parseAddress(`?view=${view}`)), view).toBe('/?view=people-ops');
            expect(linkTargetView(`?view=${view}`, 3), view).toBe('people-ops');
        }
        expect(LEGACY_HR_CASE_VIEWS).toHaveLength(5);
    });

    it('the old key answers to People Ops\' gate, for every holder: a bell row linking `hr` is offered exactly when People Ops is', () => {
        for (const perms of [[], ['hr:view'], ['hr:admin'], ['hr:view', 'hr:admin']]) {
            for (const hrOn of [true, false]) {
                for (const isClient of [false, true]) {
                    const ctx: ViewGateContext = { hasPermission: (p) => perms.includes(p), isClient, features: { hr: { enabled: hrOn } }, governmentsEnabled: false };
                    expect(canOpenView('hr', ctx), `${perms} ${hrOn} ${isClient}`).toBe(canOpenView('people-ops', ctx));
                }
            }
        }
        expect(linkTargetView('hr', 3)).toBe('hr');
    });
});

describe('the boot', () => {
    it('`?view=hr` lands a member on Openings, and the entry is REPLACED, never a new one', async () => {
        setUrl('/?view=hr');
        const length = window.history.length;
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('people-ops:openings:'));
        await waitFor(() => expect(here()).toBe('/?view=people-ops&page=openings'));
        expect(screen.getByTestId('body-gazette')).toBeInTheDocument();
        expect(window.history.length).toBe(length);
        expect(addToast).not.toHaveBeenCalled();
    });

    it('`?view=hr` lands an HR reader on Action required', async () => {
        gate.perms = new Set(READER);
        setUrl('/?view=hr');
        const length = window.history.length;
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=people-ops&page=needs-you'));
        expect(screen.getByTestId('body-overview')).toBeInTheDocument();
        expect(window.history.length).toBe(length);
    });

    it.each(LEGACY_HR_CASE_VIEWS.map((v) => [v]))('a state-only case-file view `?view=%s` lands on the landing, replaced', async (view) => {
        gate.perms = new Set(READER);
        localStorage.setItem('selected_job_app_id', 'some-id');
        setUrl(`/?view=${view}`);
        const length = window.history.length;
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=people-ops&page=needs-you'));
        expect(where()).toBe('people-ops:needs-you:');
        expect(window.history.length).toBe(length);
    });

    it('a page and tab the viewer may open are kept as they are', async () => {
        gate.perms = new Set(READER);
        setUrl('/?view=people-ops&page=manage&tab=clients');
        render(<Authed />);
        await waitFor(() => expect(screen.getByTestId('body-people-clients')).toBeInTheDocument());
        expect(where()).toBe('people-ops:manage:clients');
        expect(here()).toBe('/?view=people-ops&page=manage&tab=clients');
    });

    it.each([['members', '/?view=people-ops&page=manage'], ['clients', '/?view=people-ops&page=manage&tab=clients']])('The old Casework › %s address REPLACES to Manage › People with the matching filter', async (tab, to) => {
        gate.perms = new Set(READER);
        setUrl(`/?view=people-ops&page=casework&tab=${tab}`);
        const length = window.history.length;
        const push = vi.spyOn(window.history, 'pushState');
        render(<Authed />);
        await waitFor(() => expect(here()).toBe(to));
        expect(screen.getByTestId(`body-people-${tab}`)).toBeInTheDocument();
        expect(window.history.length).toBe(length);
        expect(push).not.toHaveBeenCalled();
        push.mockRestore();
    });

    it('a page the viewer cannot open is corrected to their landing in place', async () => {
        setUrl('/?view=people-ops&page=manage&tab=clients');
        const length = window.history.length;
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=people-ops&page=openings'));
        expect(screen.queryByTestId('body-people-clients')).toBeNull();
        expect(window.history.length).toBe(length);
    });

    it('a Client is refused whatever it holds, by the Client ROLE ID; so is a viewer with People Ops switched off', async () => {
        gate.client = true;
        gate.perms = new Set(['hr:view', 'hr:admin']);
        setUrl('/?view=hr');
        const first = render(<Authed />);
        await waitFor(() => expect(here()).not.toMatch(/people-ops|view=hr/));
        expect(where()).not.toMatch(/^people-ops/);
        first.unmount();
        gate.client = false;
        gate.hrOn = false;
        setUrl('/?view=people-ops&page=openings');
        render(<Authed />);
        await waitFor(() => expect(here()).not.toMatch(/people-ops/));
        expect(where()).not.toMatch(/^people-ops/);
    });
});

describe('moving, Back and the old ways in', () => {
    it('A Manage tab pressed is a history step (Back returns to the last tab, then leaves); one reached by a key swaps the entry; a reload keeps the tab', async () => {
        gate.perms = new Set(READER);
        setUrl('/?view=people-ops&page=openings');
        const first = render(<Authed />);
        await waitFor(() => expect(where()).toBe('people-ops:openings:'));
        await click('open-manage');
        await waitFor(() => expect(screen.getByTestId('body-people-members')).toBeInTheDocument());
        const length = window.history.length;
        await act(async () => { screen.getByTestId('manage-press-clients').click(); });
        await waitFor(() => expect(here()).toBe('/?view=people-ops&page=manage&tab=clients'));
        expect(screen.getByTestId('body-people-clients')).toBeInTheDocument();
        expect(window.history.length).toBe(length + 1);
        // An arrow key walks to No unit: the entry is swapped, not added.
        await act(async () => { screen.getByTestId('manage-key-no-unit').click(); });
        await waitFor(() => expect(here()).toBe('/?view=people-ops&page=manage&tab=no-unit'));
        expect(window.history.length).toBe(length + 1);
        // Back returns to the tab before (Members), then leaves the page.
        await back();
        await waitFor(() => expect(screen.getByTestId('body-people-members')).toBeInTheDocument());
        expect(here()).toBe('/?view=people-ops&page=manage');
        await back();
        await waitFor(() => expect(where()).toBe('people-ops:openings:'));
        first.unmount();
        // A reload on a tab opens that tab.
        setUrl('/?view=people-ops&page=manage&tab=no-unit');
        render(<Authed />);
        await waitFor(() => expect(screen.getByTestId('body-people-no-unit')).toBeInTheDocument());
        expect(here()).toBe('/?view=people-ops&page=manage&tab=no-unit');
    });

    it('a stored `setActiveView(\'hr\')` (the old sidebar key, every v15 caller) is ONE entry at the new address; no `hr` address is ever written', async () => {
        setUrl('/?view=people-ops&page=openings');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('people-ops:openings:'));
        await click('go-dashboard');
        const push = vi.spyOn(window.history, 'pushState');
        const replace = vi.spyOn(window.history, 'replaceState');
        await click('go-hr');
        await waitFor(() => expect(here()).toBe('/?view=people-ops&page=openings'));
        expect(where()).toBe('people-ops:openings:');
        expect(push).toHaveBeenCalledTimes(1);
        const written = [...push.mock.calls, ...replace.mock.calls].map((c) => String(c[2] ?? ''));
        expect(written.some((u) => /view=hr\b/.test(u))).toBe(false);
        push.mockRestore();
        replace.mockRestore();
        // Back leaves People Ops (no loop through a corrected entry).
        await back();
        await waitFor(() => expect(where()).toMatch(/^dashboard/));
    });

    it('a bell row linking `hr` and an old `?view=hr` link open the landing; a People Ops link opens its page and tab', async () => {
        gate.perms = new Set(READER);
        setUrl('/?view=people-ops&page=onboarding');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('people-ops:onboarding:'));
        await click('link-hr');
        await waitFor(() => expect(here()).toBe('/?view=people-ops&page=needs-you'));
        await click('go-dashboard');
        await click('link-hr-address');
        await waitFor(() => expect(here()).toBe('/?view=people-ops&page=needs-you'));
        // A stored link to Casework › Members opens Manage › People on Members.
        await click('link-members');
        await waitFor(() => expect(here()).toBe('/?view=people-ops&page=manage'));
        expect(screen.getByTestId('body-people-members')).toBeInTheDocument();
    });

    it('every v15 HR tab (an action item, the avatar menu, the overview\'s doors) lands on its new page and tab for HR staff', async () => {
        gate.perms = new Set(['hr:view', 'hr:admin']);
        setUrl('/?view=people-ops&page=needs-you');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('people-ops:needs-you:'));
        for (const [tab, to] of Object.entries(HR_TAB_PLACE)) {
            await click(`v15-${tab}`);
            const shownTab = to.tab === PEOPLE_OPS_TABS[to.page][0] ? '' : to.tab;
            await waitFor(() => expect(where(), tab).toBe(`people-ops:${to.page}:${shownTab}`));
            expect(screen.getByTestId('people-ops-view')).toHaveAttribute('data-people-ops-tab', to.tab);
        }
    });

    it('a tab is a move of its own: Back returns to the page\'s first tab', async () => {
        gate.perms = new Set(READER);
        setUrl('/?view=people-ops&page=recruitment');
        render(<Authed />);
        await waitFor(() => expect(screen.getByTestId('body-ats')).toBeInTheDocument());
        const length = window.history.length;
        await click('open-interviews');
        await waitFor(() => expect(here()).toBe('/?view=people-ops&page=recruitment&tab=interviews'));
        expect(window.history.length).toBe(length + 1);
        await back();
        await waitFor(() => expect(where()).toBe('people-ops:recruitment:'));
        expect(screen.getByTestId('body-ats')).toBeInTheDocument();
    });

    it('Back onto an old case-file entry lands on the landing and corrects that entry in place', async () => {
        gate.perms = new Set(READER);
        setUrl('/?view=people-ops&page=onboarding');
        const settled = bootSettled();
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('people-ops:onboarding:'));
        await settled();
        await act(async () => { window.history.pushState(null, '', '/?view=case-file-detail'); });
        await click('open-interviews');
        await waitFor(() => expect(here()).toBe('/?view=people-ops&page=recruitment&tab=interviews'));
        const length = window.history.length;
        await back();
        await waitFor(() => expect(here()).toBe('/?view=people-ops&page=needs-you'));
        expect(window.history.length).toBe(length);
    });

    it('a command palette flow opens its page and runs once, where the header offers it; the address never carries it', async () => {
        gate.perms = new Set(READER);
        setUrl('/?view=people-ops&page=onboarding');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('people-ops:onboarding:'));
        const row = moduleJumpRows({ hasPermission: (p) => READER.includes(p), isClient: false, features: { hr: { enabled: true } }, governmentsEnabled: false })
            .find((r) => r.module === PEOPLE_OPS_NAV.label && r.label === 'Add applicant');
        expect(row?.address).toEqual({ view: 'people-ops', peopleOps: 'recruitment', act: 'applicant' });
        await click('act-applicant');
        // Add applicant is Recruitment's own sheet (hr:add_applicant), open once.
        await waitFor(() => expect(screen.getByTestId('add-applicant')).toHaveAttribute('open'));
        expect(document.querySelectorAll('[data-testid="add-applicant"][open]')).toHaveLength(1);
        expect(here()).toBe('/?view=people-ops&page=recruitment');
        expect(where()).toBe('people-ops:recruitment:');
    });

    it('a move naming the page alone opens its first tab: the avatar menu\'s Job gazette from My unit is the gazette', async () => {
        setUrl('/?view=people-ops&page=openings&tab=my-unit');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('people-ops:openings:my-unit'));
        await click('menu-job-gazette');
        await waitFor(() => expect(where()).toBe('people-ops:openings:'));
        expect(here()).toBe('/?view=people-ops&page=openings');
        expect(screen.getByTestId('body-gazette')).toBeInTheDocument();
    });

    it('a command palette flow on the page already open keeps the tab it is on', async () => {
        gate.perms = new Set(READER);
        setUrl('/?view=people-ops&page=recruitment&tab=interviews');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('people-ops:recruitment:interviews'));
        await click('act-applicant');
        await waitFor(() => expect(screen.getByTestId('add-applicant')).toHaveAttribute('open'));
        expect(where()).toBe('people-ops:recruitment:interviews');
        await waitFor(() => expect(here()).toBe('/?view=people-ops&page=recruitment&tab=interviews'));
    });

    it('walking in is ONE entry and walking in on the landing is none: the sidebar row twice, then Back leaves', async () => {
        gate.perms = new Set(READER);
        setUrl('/?view=dashboard');
        render(<Authed />);
        await waitFor(() => expect(where()).toMatch(/^dashboard/));
        const start = window.history.length;
        await click('go-people-ops');
        await waitFor(() => expect(here()).toBe('/?view=people-ops&page=needs-you'));
        expect(window.history.length).toBe(start + 1);
        const push = vi.spyOn(window.history, 'pushState');
        await click('go-people-ops');
        await waitFor(() => expect(where()).toBe('people-ops:needs-you:'));
        expect(push).not.toHaveBeenCalled();
        push.mockRestore();
        expect(here()).toBe('/?view=people-ops&page=needs-you');
        expect(window.history.length).toBe(start + 1);
        await back();
        await waitFor(() => expect(where()).toMatch(/^dashboard/));
    });

    it('a bell row linking `hr` while on the landing writes nothing; the bare address is never written', async () => {
        gate.perms = new Set(READER);
        setUrl('/?view=people-ops&page=needs-you');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('people-ops:needs-you:'));
        const push = vi.spyOn(window.history, 'pushState');
        const replace = vi.spyOn(window.history, 'replaceState');
        await click('link-hr');
        await waitFor(() => expect(where()).toBe('people-ops:needs-you:'));
        const written = [...push.mock.calls, ...replace.mock.calls].map((c) => String(c[2] ?? ''));
        push.mockRestore();
        replace.mockRestore();
        expect(written).toEqual([]);
        expect(here()).toBe('/?view=people-ops&page=needs-you');
    });
});
