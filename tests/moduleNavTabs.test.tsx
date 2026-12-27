import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// "Design consistency around navigation seems to be an issue everywhere." HR hub, Academy, Alliances, Government,
// Marketplace, Intelligence (and a dossier), Operations and Dispatch each hand-rolled a header and a tab bar in their own
// hue. They now open with the kit ModuleHeader (sections from lib/moduleNav.ts, on each module's existing gates) and
// TabStrip page tabs where a section has sub-views; a dossier is a record page (PageBar crumbs). Each rule is pinned by a
// test that fails when it is undone.
//   - the gates are the ones the views had (restated below from the views before the move, for every permission set);
//   - a page the viewer cannot open is neither a tab nor content (a stored tab from another role lands on the fallback);
//   - nothing reachable before is unreachable (every old tab is a page here; People Ops' Positions door is an action);
//   - The HR hub left the tab modules as People Ops (lib/moduleNav.ts PEOPLE_OPS_NAV, an addressed module on the kit
//     ModuleHeader): every v15 HR tab is a page tab there, on the gate it had (HR_TAB_PLACE is the parity).
//   - The Marketplace left the tab modules too (MARKETPLACE_NAV, an addressed module; its model and its mounted bodies
//     are tests/marketplaceNav.test.ts and tests/marketplaceNavMounted.test.tsx); here it is a Client's one module.
//   - Alliances left the tab modules too.
//   - the tab state and the localStorage keys stay;
//   - no view keeps a hand-rolled header, tab bar, sidebar, phone <select> or a module hue on its navigation.

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    // People Ops' Action required read: what `people_needs_you` answers this viewer.
    needs: null as unknown,
    roleId: 2,
    features: {} as Record<string, unknown>,
    over: {} as Record<string, Record<string, unknown>>,
    onBack: vi.fn(),
    jump: vi.fn(),
    openConsole: vi.fn(),
    openPeopleOps: vi.fn(),
    replacePeopleOps: vi.fn(),
    nav: { page: null as string | null, tab: null as string | null },
}));

// Stable context stand-ins: a list where a list is read, a no-op where a verb is called, the figures set by hand.
const { ctx } = vi.hoisted(() => {
    const VERB = /^(refresh|set|open|add|rpc|close|fetch|update|create|delete|remove|confirm|view|register|load|get|clear|mark|handle|select|toggle|show|hide|navigate|replace|stage|move)/;
    const cache = new Map<string, unknown>();
    return {
        ctx: (name: string, over: () => Record<string, unknown>) => {
            if (cache.has(name)) return cache.get(name);
            const memo = new Map<string, unknown>();
            const p = new Proxy({}, {
                get: (_t, k) => {
                    if (typeof k !== 'string' || k === 'then') return undefined;
                    const o = over();
                    if (k in o) return o[k];
                    if (memo.has(k)) return memo.get(k);
                    const v = k === 'isFetching' || /(Config|Meta|Stats)$/.test(k) ? {} : /^(is|can|has)[A-Z]/.test(k) ? false : VERB.test(k) ? async () => [] : [];
                    memo.set(k, v);
                    return v;
                },
            });
            cache.set(name, p);
            return p;
        },
    };
});
const standIn = (name: string) => () => ctx(name, () => h.over[name] ?? {});

vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    const fmt = Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => String(s ?? ''), time: () => '', prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } });
    return {
        useAuth: () => ({ currentUser: { id: 5, name: 'Pilot Five', roleId: h.roleId, organizationId: 'org-1', permissions: [] }, hasPermission: (p: string) => permissionSatisfied([...h.perms], p) }),
        useFormatDate: () => fmt,
    };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ctx('data', () => ({ orgMeta: { clientRoleId: 9, features: h.features }, ...(h.over.data ?? {}) })), useCommsNets: standIn('nets') }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ctx('gov', () => ({ governmentsFeatureConfig: { enabled: true }, ...(h.over.gov ?? {}) })) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ctx('nav', () => ({
        openConsole: h.openConsole, selectedDossierTarget: null,
        peopleOpsPage: h.nav.page, peopleOpsTab: h.nav.tab, peopleOpsAct: null, peopleOpsCase: null,
        openPeopleOps: h.openPeopleOps, replacePeopleOps: h.replacePeopleOps, clearPeopleOpsAct: () => undefined,
    })),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: standIn('members') }));
vi.mock('../contexts/HRContext', () => ({ useHR: standIn('hr') }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: standIn('note') }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: standIn('modals') }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: standIn('config') }));
vi.mock('../contexts/QuartermasterContext', () => ({ useQuartermaster: standIn('qm') }));
vi.mock('../contexts/WarehouseContext', () => ({ useWarehouse: standIn('wh') }));

// The bodies are not under test: a stand-in per page names which one the view drew.
const stub = (id: string) => ({ default: () => <div data-testid={`page-${id}`} /> });
vi.mock('../components/views/peopleOps/needsYou/NeedsYouPage', () => stub('overview'));
vi.mock('../components/views/peopleOps/casework/CaseworkRegister', () => stub('casework'));
vi.mock('../components/views/peopleOps/peopleOpsClient', async (orig) => ({
    ...(await orig<typeof import('../components/views/peopleOps/peopleOpsClient')>()),
    readNeedsYou: async () => {
        if (!h.needs) throw new Error('unread');
        return h.needs;
    },
    readOfficerCount: async () => null,
}));
vi.mock('../components/views/peopleOps/openings/OpeningsPage', () => stub('gazette'));
vi.mock('../components/views/hr/MyApplicationsTab', () => stub('my-applications'));
vi.mock('../components/views/hr/MyTransfersTab', () => stub('my-posting'));
vi.mock('../components/views/peopleOps/recruitment/RecruitmentPage', () => stub('case-management'));
vi.mock('../components/views/peopleOps/interviews/InterviewsPage', () => stub('manage-interviews'));
// Casework's Members and Clients are Manage › People (the v15 bodies are deleted).
vi.mock('../components/views/peopleOps/manage/ManagePeoplePage', () => stub('manage-people'));
vi.mock('../components/views/personnel/unit/UnitPage', () => ({ OwnUnitPage: () => <div data-testid="page-my-unit" /> }));
// Onboarding is its own page over people_onboarding; its header facts are the page's read, said through onFacts.
vi.mock('../components/views/peopleOps/onboarding/OnboardingPage', () => ({
    default: function OnboardingStub({ onFacts }: { onFacts?: (f: string[]) => void }) {
        React.useEffect(() => { onFacts?.(['2 in track']); }, [onFacts]);
        return <div data-testid="page-probation" />;
    },
}));
vi.mock('../components/views/admin/AdminJobsTab', () => stub('manage-vacancy'));

import {
    ACADEMY_NAV, ALLIANCES_NAV, DISPATCH_NAV, HR_TAB_PLACE, MARKETPLACE_NAV, MODULE_NAV, OPERATIONS_NAV, PEOPLE_OPS_NAV, TAB_MODULE_NAV,
    dispatchCrewsOpen, dispatchShiftsOpen, moduleJumpRows, peopleOpsPlaceOfHrTab, peopleOpsPositionsDoor, tabSectionOf, visibleActions, visibleSections, visibleTabSections, type TabModuleKey,
} from '../lib/moduleNav';
import { PEOPLE_OPS_TABS } from '../lib/addressable';
import { canOpenView, type ViewGateContext } from '../lib/viewGates';
import { canOpenConsolePage } from '../lib/navManifest';
import { permissionSatisfied } from '../lib/permissionImplications';
import { MetaFacts } from '../components/shared/nav/TabModuleNav';

const PeopleOpsView = (await import('../components/views/peopleOps/shell/PeopleOpsView')).default;

const ROOT = join(__dirname, '..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

const ALL_ON = { academy: { enabled: true }, marketplace: { enabled: true, client_visible: true }, hr: { enabled: true }, alliances: { enabled: true }, intel: { enabled: true }, operations: { enabled: true } };
const ctxOf = (perms: string[], extra: Partial<ViewGateContext> = {}): ViewGateContext => ({
    hasPermission: (p) => permissionSatisfied(perms, p), isClient: false, features: ALL_ON, governmentsEnabled: true, ...extra,
});
/** Every subset of a few permissions (the ones a module's gates read), so a rule is held for every holder. */
const subsets = (perms: readonly string[]): string[][] =>
    Array.from({ length: 1 << perms.length }, (_, m) => perms.filter((_p, i) => m & (1 << i)));
const pageKeys = (module: TabModuleKey, ctx: ViewGateContext) => visibleTabSections(module, ctx).flatMap((s) => s.pages.map((p) => p.key));

beforeEach(() => {
    h.perms = new Set();
    h.roleId = 2;
    h.features = ALL_ON;
    h.over = {};
    h.onBack.mockClear();
    h.jump.mockClear();
    h.openConsole.mockClear();
    h.openPeopleOps.mockClear();
    h.replacePeopleOps.mockClear();
    h.nav = { page: null, tab: null };
    try { localStorage.clear(); } catch { /* jsdom without storage */ }
});
afterEach(cleanup);

const sectionRow = () => document.querySelector('[data-module-sections]') as HTMLElement | null;
const sectionNames = () => Array.from(sectionRow()?.querySelectorAll('button, a') ?? []).map((b) => b.querySelector('span:not([data-section-count])')?.textContent ?? '');
const pageTabs = () => screen.queryAllByRole('tab').map((t) => t.querySelector('span')?.textContent ?? '');

// =============================================================================
// The gates are the views' own: restated from the views as they were at 8d41cd2f, for every permission set
// =============================================================================
describe('lib/moduleNav.ts tab modules: one list, the gates the views had', () => {
    it('People Ops: every v15 HR tab opens at its new place exactly when it opened in the hub, for every holder', () => {
        // The v15 hub's gates, restated from HRHubView as it was at 2e31d40c: self service and the gazette for every member;
        // case work on recruiter or admin; vacancies on manager or admin; templates on admin. The overview is the one change,
        // on purpose (each section behind its own permission): it is Action required now, an HR reader's.
        for (const perms of subsets(['hr:recruiter', 'hr:manager', 'hr:admin', 'hr:manage:positions'])) {
            const held = ['hr:view', ...perms];
            const has = (p: string) => permissionSatisfied(held, p);
            const r = has('hr:recruiter'), m = has('hr:manager'), a = has('hr:admin');
            const before = new Set(['my-unit', 'my-posting', 'my-applications', 'gazette']);
            if (r || m || a) before.add('overview');
            if (r || a) for (const t of ['case-management', 'manage-members', 'client-register', 'probation', 'my-interviews', 'manage-interviews']) before.add(t);
            if (m || a) before.add('manage-vacancy');
            if (a) before.add('manage-templates');
            const ctx = ctxOf(held);
            const open = new Set(visibleSections(PEOPLE_OPS_NAV, ctx).flatMap((s) => s.pages.map((pg) => s.key + '/' + pg.key)));
            const after = new Set(Object.keys(HR_TAB_PLACE).filter((t) => t !== 'ats' && open.has(HR_TAB_PLACE[t].page + '/' + HR_TAB_PLACE[t].tab)));
            expect(after, held.join(',')).toEqual(before);
            // Nothing is drawn that no v15 tab was: every open page is some old tab's place, or Recruitment's Board, which is
            // v15's case register opened on applicants (on the register's own gate), or one of Manage › People's filters on
            // v15's Manage Members roster (HR Redesign 1l: Onboarding, No unit), on that roster's gate.
            const places = new Set(Object.values(HR_TAB_PLACE).map((x) => x.page + '/' + x.tab));
            const rosterFilters = ['manage/onboarding', 'manage/no-unit'];
            for (const o of open) expect(places.has(o) || o === 'recruitment/board' || rosterFilters.includes(o), o).toBe(true);
            for (const o of rosterFilters) expect(open.has(o), `${o} ${held.join(',')}`).toBe(before.has('manage-members'));
            expect(open.has('recruitment/board'), held.join(',')).toBe(before.has('case-management'));
            // The Positions door: HR staff (any of the three) AND the console page's own gate.
            expect(peopleOpsPositionsDoor(ctx), held.join(',')).toBe((r || m || a) && canOpenConsolePage('structure.positions', ctx));
            // The header's flows, on the gates their v15 buttons had (the case register's, the vacancy manager's).
            expect(visibleActions(PEOPLE_OPS_NAV, ctx).map((x) => x.key), held.join(',')).toEqual([
                ...(r || a ? ['applicant', 'case'] : []), ...(m || a ? ['vacancy'] : []),
            ]);
        }
    });

    it('People Ops: every v15 tab has a place, each place is a real page tab, and a plain member is offered Openings alone', () => {
        for (const [tab, to] of Object.entries(HR_TAB_PLACE)) {
            expect(PEOPLE_OPS_TABS[to.page], tab).toContain(to.tab);
            expect(peopleOpsPlaceOfHrTab(tab), tab).toBe(to);
        }
        expect(peopleOpsPlaceOfHrTab('notices')).toBeNull();
        expect(peopleOpsPlaceOfHrTab('__proto__')).toBeNull();
        // The nav's tabs and the address scheme's are one list.
        for (const sec of PEOPLE_OPS_NAV.sections) {
            const first = sec.pages[0].address;
            expect('peopleOps' in first ? PEOPLE_OPS_TABS[first.peopleOps] : null, sec.key).toEqual(sec.pages.map((pg) => pg.key));
        }
        expect(visibleSections(PEOPLE_OPS_NAV, ctxOf(['hr:view'])).map((x) => x.key)).toEqual(['openings']);
        // The module switch off, or no hr:view: nothing.
        expect(visibleSections(PEOPLE_OPS_NAV, ctxOf(['hr:admin']))).toEqual([]);
        expect(visibleSections(PEOPLE_OPS_NAV, ctxOf(['hr:view', 'hr:admin'], { features: { ...ALL_ON, hr: { enabled: false } } }))).toEqual([]);
    });

    it('People Ops left the tab modules for the module bar, and the command palette offers each section and flow by its own word', () => {
        expect(Object.keys(TAB_MODULE_NAV)).not.toContain('hr');
        expect(MODULE_NAV['people-ops']).toBe(PEOPLE_OPS_NAV);
        const rows = moduleJumpRows(ctxOf(['hr:view', 'hr:admin'])).filter((r) => r.module === 'People Ops');
        expect(rows.map((r) => r.label)).toEqual(['Action required', 'Recruitment', 'Casework', 'Onboarding', 'Openings', 'Manage', 'Add applicant', 'Open a case', 'Post a vacancy']);
        expect(rows.find((r) => r.label === 'Openings')?.keywords).toContain('Job gazette');
        expect(rows.find((r) => r.label === 'Add applicant')?.address).toEqual({ view: 'people-ops', peopleOps: 'recruitment', act: 'applicant' });
        // Member is offered Openings alone; a Client nothing.
        expect(moduleJumpRows(ctxOf(['hr:view'])).filter((r) => r.module === 'People Ops').map((r) => r.label)).toEqual(['Openings']);
        expect(moduleJumpRows(ctxOf(['hr:view', 'hr:admin'], { isClient: true })).filter((r) => r.module === 'People Ops')).toEqual([]);
    });

    // The Academy left the tab modules for the module bar (its pages and gates: tests/academyNav.test.ts).
    it('the Academy left TAB_MODULE_NAV for MODULE_NAV, and its pages are addresses', () => {
        expect(Object.keys(TAB_MODULE_NAV)).not.toContain('academy');
        expect(MODULE_NAV.academy).toBe(ACADEMY_NAV);
        expect(ACADEMY_NAV.sections.flatMap((s) => s.pages.map((p) => p.address))).toEqual(
            ['learning', 'catalogue', 'instruction', 'courses', 'runs', 'signoff', 'records'].map((academy) => ({ view: 'academy', academy })),
        );
    });

    it('Alliances is an addressed module now, not a view\'s tab state', () => {
        expect(Object.keys(TAB_MODULE_NAV)).not.toContain('alliances');
        expect(MODULE_NAV.alliances).toBe(ALLIANCES_NAV);
    });

    it('Operations and Dispatch: every tab is anyone\'s who can open the view, bar Dispatch\'s two duty tabs', () => {
        // v16 Events EB: Events is a second tab beside board, on the view's own gate (no page gate of its own).
        expect(pageKeys('operations', ctxOf(['operations:view']))).toEqual(['board', 'events']);
        // Crews and Shifts read the duty facts the view hands in; without them, neither.
        expect(pageKeys('dispatch', ctxOf(['request:dispatch']))).toEqual(['cad', 'mdt']);
    });

    it('Dispatch\'s Crews and Shifts: each on its duty mode, request:dispatch and the Client role placed off it', () => {
        type Duty = NonNullable<ViewGateContext['duty']>;
        const duty = (mode: Duty['mode'], over: Partial<Duty> = {}): Partial<ViewGateContext> => ({ duty: { mode, elementsWithheld: false, offClientRole: true, ...over } });
        const expected: Record<Duty['mode'], string[]> = {
            off: ['cad', 'mdt'], availability: ['cad', 'mdt'], elements: ['cad', 'mdt', 'crews'], watches: ['cad', 'mdt', 'crews', 'shifts'],
        };
        for (const mode of ['off', 'availability', 'elements', 'watches'] as const) {
            expect(pageKeys('dispatch', ctxOf(['request:dispatch'], duty(mode))), mode).toEqual(expected[mode]);
            // Without request:dispatch the view itself is shut: no section at all.
            expect(pageKeys('dispatch', ctxOf([], duty(mode))), mode).toEqual([]);
            // On the Client role, or while it is not placed: neither (the console's own rule: a role id not known yet is a Client).
            expect(pageKeys('dispatch', ctxOf(['request:dispatch'], duty(mode, { offClientRole: false }))), mode).toEqual(['cad', 'mdt']);
            expect(dispatchCrewsOpen(ctxOf(['request:dispatch'], { ...duty(mode), isClient: true })), mode).toBe(false);
            expect(dispatchShiftsOpen(ctxOf(['request:dispatch'], { ...duty(mode), isClient: true })), mode).toBe(false);
        }
        // Elements board withholds draw no Crews; the keeper's Shifts stay.
        expect(pageKeys('dispatch', ctxOf(['request:dispatch'], duty('watches', { elementsWithheld: true })))).toEqual(['cad', 'mdt', 'shifts']);
        // A tab the viewer may not open is no section: its key finds nothing, so the view draws its fallback (the CAD).
        expect(tabSectionOf(visibleTabSections('dispatch', ctxOf(['request:dispatch'], duty('availability'))), 'crews')).toBeNull();
        expect(tabSectionOf(visibleTabSections('dispatch', ctxOf(['request:dispatch'], duty('elements'))), 'shifts')).toBeNull();
        expect(tabSectionOf(visibleTabSections('dispatch', ctxOf(['request:dispatch'], duty('elements'))), 'crews')?.section.label).toBe('Crews');
        expect(tabSectionOf(visibleTabSections('dispatch', ctxOf(['request:dispatch'], duty('watches'))), 'shifts')?.section.label).toBe('Shifts');
    });

    it('a module the viewer cannot open offers no section: its view gate (canOpenView) comes first', () => {
        const opens: Array<[TabModuleKey, string[], Partial<ViewGateContext>]> = [
            ['operations', [], {}], ['dispatch', [], {}],
        ];
        for (const [key, perms, extra] of opens) {
            const ctx = ctxOf(perms, extra);
            expect(canOpenView(TAB_MODULE_NAV[key].view, ctx), key).toBe(false);
            expect(visibleTabSections(key, ctx), key).toEqual([]);
        }
    });

    it('a Client gets the Marketplace\'s sections (it is theirs to open) and no other module\'s, whatever they hold', () => {
        const everything = ['hr:view', 'hr:admin', 'academy:view', 'academy:manage', 'alliance:view', 'alliance:manage', 'gov:view', 'marketplace:view', 'marketplace:contract', 'intel:view', 'intel:create', 'operations:view', 'request:dispatch'];
        const client = ctxOf(everything, { isClient: true });
        for (const key of Object.keys(TAB_MODULE_NAV) as TabModuleKey[]) {
            expect(visibleTabSections(key, client), key).toEqual([]);
        }
        // Of the addressed modules, the Marketplace alone is a Client's (its Market section; never the org's or the desk).
        for (const [key, def] of Object.entries(MODULE_NAV)) {
            expect(visibleSections(def, client).map((s) => s.key), key).toEqual(key === 'marketplace' ? ['market'] : []);
        }
        expect(peopleOpsPositionsDoor(client)).toBe(false);
        expect(visibleSections(PEOPLE_OPS_NAV, client)).toEqual([]);
        expect(visibleActions(PEOPLE_OPS_NAV, client)).toEqual([]);
        // The org's switch that hides it from Clients hides the sections too.
        expect(visibleSections(MARKETPLACE_NAV, ctxOf(['marketplace:view'], { isClient: true, features: { ...ALL_ON, marketplace: { enabled: true, client_visible: false } } }))).toEqual([]);
    });

    it('nothing is lost: every tab each view had is a page here, and no page is a tab twice', () => {
        const before: Record<TabModuleKey, string[]> = {
            operations: ['board', 'events'], dispatch: ['cad', 'mdt', 'crews', 'shifts'],
        };
        for (const [key, def] of Object.entries(TAB_MODULE_NAV) as Array<[TabModuleKey, typeof DISPATCH_NAV]>) {
            const keys = def.sections.flatMap((s) => s.pages.map((p) => p.key));
            expect(new Set(keys).size, key).toBe(keys.length);
            expect(new Set(keys), key).toEqual(new Set(before[key]));
        }
    });

    it('every section has an icon and a purpose line; no word on screen carries an em dash; labels are sentence case', () => {
        for (const def of [ACADEMY_NAV, ALLIANCES_NAV, MARKETPLACE_NAV, OPERATIONS_NAV, DISPATCH_NAV, PEOPLE_OPS_NAV]) {
            expect(def.label).not.toMatch(/—/);
            for (const s of [...def.sections, ...('actions' in def ? def.actions ?? [] : [])]) {
                expect(s.icon, s.key).toMatch(/^fa-[a-z0-9-]+$/);
                expect(s.purpose.length, s.key).toBeGreaterThan(8);
                for (const w of [s.label, s.purpose, ...s.pages.map((p) => p.label)]) {
                    expect(w).not.toMatch(/—/);
                    // Sentence case: no word after the first is capitalised, bar the acronyms.
                    expect(w.split(' ').slice(1).filter((x) => /^[A-Z][a-z]/.test(x)), w).toEqual([]);
                }
            }
        }
    });

    it('tabSectionOf finds the section and page a tab key belongs to, among the visible ones only', () => {
        const desk = visibleTabSections('dispatch', ctxOf(['request:dispatch']));
        expect(tabSectionOf(desk, 'mdt')?.section.key).toBe('mdt');
        expect(tabSectionOf(desk, 'nowhere')).toBeNull();
        expect(tabSectionOf(visibleTabSections('dispatch', ctxOf([])), 'mdt')).toBeNull();
    });
});

// =============================================================================
// The views: one ModuleHeader, page tabs where a section has sub-views, nothing drawn that does not open
// =============================================================================
describe('People Ops on the module header', () => {
    // A section is a link (it has an address); a reader that is not on one is a button.
    const sectionButton = (name: RegExp) => {
        const el = Array.from(sectionRow()?.querySelectorAll('a, button') ?? []).find((x) => name.test(x.textContent ?? ''));
        if (!el) throw new Error(`no section ${name}`);
        return el as HTMLElement;
    };

    it('a member: Openings alone (no section row, the title says where), its four page tabs, the gazette drawn; the landing is named', () => {
        h.perms = new Set(['hr:view']);
        render(<PeopleOpsView />);
        expect(screen.getByRole('heading', { level: 1, name: 'People Ops' })).toBeInTheDocument();
        expect(sectionRow()).toBeNull();
        expect(pageTabs()).toEqual(['Openings', 'My applications', 'My transfers', 'My unit']);
        expect(screen.getByTestId('page-gazette')).toBeInTheDocument();
        // The bare view is the landing: the shell names it, as a correction (replaced, never pushed).
        expect(h.replacePeopleOps).toHaveBeenCalledWith('openings', { tab: 'openings' });
        // No flow is offered on a page the member cannot act on (hidden, never greyed).
        expect(screen.queryByTestId('people-ops-act-vacancy')).toBeNull();
        // The scroller carries the house gutter; inside it the body keeps to the one module cap.
        const capped = (document.querySelector('[data-shell-scroller]') as HTMLElement).firstElementChild as HTMLElement;
        expect(capped).toHaveAttribute('data-page-body', 'default');
        expect(capped).toHaveClass('mx-auto', 'max-w-[1480px]');
        expect(document.querySelector('[data-shell-scroller]')).toHaveClass('px-4', 'md:px-8');
    });

    it('an HR admin lands on Action required; the five sections each move to their address; page tabs move within the page', async () => {
        h.perms = new Set(['hr:view', 'hr:admin']);
        h.over.hr = { hrJobs: [{ id: 1, status: 'Open' }, { id: 2, status: 'Open' }], hrApplicants: [{ id: 'a', status: 'Applied', createdAt: '2020-01-01T00:00:00Z' }], hrInterviews: [] };
        // The facts are the Action required read's (people_needs_you), not the HR bundle's.
        const band = (rows: unknown[]) => ({ rows, meta: null, more: false });
        h.needs = {
            owed: band([]), interviews: band([]), owned: band([]), month: { opened: 1, decided: 0 },
            unclaimed: band([{ id: '00000000-0000-4000-8000-000000000001', withheld: false, level: 'full', canWrite: true, kind: 'conduct', tier: 'routine', subject: { userId: 7, name: 'Example', handle: null }, ladderStage: 'reported', stageId: null, ownerId: null, outcome: null, createdAt: '2020-01-01T00:00:00Z', stageDueAt: null, overdue: false }]),
        };
        render(<PeopleOpsView />);
        expect(sectionNames()).toEqual(['Action required', 'Recruitment', 'Casework', 'Onboarding', 'Openings', 'Manage']);
        expect(sectionButton(/^Action required/)).toHaveAttribute('aria-current', 'page');
        expect(screen.getByTestId('page-overview')).toBeInTheDocument();
        expect(h.replacePeopleOps).toHaveBeenCalledWith('needs-you', { tab: 'overview' });
        // The facts: own owed work and the unclaimed pool, nothing about who is looking.
        await waitFor(() => expect(document.querySelector('[data-meta-facts]')?.textContent).toBe('0 yours · 1 unclaimed'));
        h.needs = null;
        fireEvent.click(sectionButton(/^Casework/));
        expect(h.openPeopleOps).toHaveBeenCalledWith('casework', { tab: 'cases' });
    });

    it('a page names its tab, and a tab the viewer cannot open is corrected to the first they can (replaced)', () => {
        h.perms = new Set(['hr:view', 'hr:recruiter']);
        h.nav = { page: 'recruitment', tab: 'templates' };
        render(<PeopleOpsView />);
        expect(pageTabs()).toEqual(['Board', 'Interviews']);
        expect(screen.getByTestId('page-case-management')).toBeInTheDocument();
        expect(h.replacePeopleOps).toHaveBeenCalledWith('recruitment', { tab: 'board' });
        fireEvent.click(screen.getByRole('tab', { name: 'Interviews' }));
        expect(h.openPeopleOps).toHaveBeenCalledWith('recruitment', { tab: 'interviews' });
    });

    it('an arrow key on the page tabs replaces the entry; a click still pushes one', () => {
        h.perms = new Set(['hr:view', 'hr:recruiter']);
        h.nav = { page: 'recruitment', tab: 'board' };
        render(<PeopleOpsView />);
        h.openPeopleOps.mockClear();
        h.replacePeopleOps.mockClear();
        fireEvent.keyDown(screen.getByRole('tab', { name: 'Board' }), { key: 'ArrowRight' });
        expect(h.replacePeopleOps).toHaveBeenCalledWith('recruitment', { tab: 'interviews' });
        expect(h.openPeopleOps).not.toHaveBeenCalled();
    });

    it('each page offers its own flow as the primary, on its own gate; the Positions door is in more', () => {
        h.perms = new Set(['hr:view', 'hr:recruiter', 'hr:manage:positions']);
        h.nav = { page: 'recruitment', tab: null };
        const a = render(<PeopleOpsView />);
        expect(screen.getByTestId('people-ops-act-applicant')).toHaveTextContent('Add applicant');
        expect(screen.queryByTestId('people-ops-act-case')).toBeNull();
        a.unmount();
        h.nav = { page: 'casework', tab: null };
        const b = render(<PeopleOpsView />);
        expect(screen.getByTestId('people-ops-act-case')).toHaveTextContent('Open a case');
        b.unmount();
        // A recruiter is not a vacancy manager: Openings offers them no Post a vacancy.
        h.nav = { page: 'openings', tab: null };
        render(<PeopleOpsView />);
        expect(screen.queryByTestId('people-ops-act-vacancy')).toBeNull();
        expect(screen.getAllByRole('button', { name: /^Positions/ }).length).toBeGreaterThan(0);
    });

    it('a page the viewer cannot open lands on their landing; the v15 stored tab steers nothing and is removed', () => {
        localStorage.setItem('hr_active_tab', 'case-management');
        h.perms = new Set(['hr:view']);
        h.nav = { page: 'casework', tab: 'cases' };
        render(<PeopleOpsView />);
        expect(screen.queryByTestId('page-case-management')).toBeNull();
        expect(screen.getByTestId('page-gazette')).toBeInTheDocument();
        expect(h.replacePeopleOps).toHaveBeenCalledWith('openings', { tab: 'openings' });
        expect(localStorage.getItem('hr_active_tab')).toBeNull();
    });

    it('a Client (by the Client ROLE ID) is refused, whatever it holds', () => {
        h.perms = new Set(['hr:view', 'hr:admin']);
        h.roleId = 9;
        render(<PeopleOpsView />);
        expect(screen.getByTestId('people-ops-refused')).toBeInTheDocument();
        expect(document.querySelector('[data-module-sections]')).toBeNull();
        expect(h.replacePeopleOps).not.toHaveBeenCalled();
    });
});

describe('meta facts', () => {
    it('leaves empty parts out and joins the rest with a middle dot; a state fact keeps its colour', () => {
        const { container } = render(<MetaFacts parts={['41 records', false, null, { text: '2 critical', tone: 'risk' }, '6 in 7 days']} />);
        expect(container.textContent).toBe('41 records · 2 critical · 6 in 7 days');
        expect(container.querySelector('[data-fact-tone="risk"]')?.className).toContain('text-risk');
    });
});

// =============================================================================
// The source rules: the old shells cannot come back unnoticed
// =============================================================================
describe('no view keeps a hand-rolled header or tab bar', () => {
    const VIEWS = [
        'components/views/operations/centre/OperationsCentre.tsx', 'components/views/operations/DispatchCenterView.tsx',
    ];
    const strip = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join('\n');

    it.each(VIEWS)('%s opens with TabModuleHeader, and has no HeroShell, sidebar nav, phone <select> or hued tab', (file) => {
        const s = strip(src(file));
        expect(s).toMatch(/<TabModuleHeader\b/);
        expect(s).not.toMatch(/\bHeroShell\b|\bHeroStat\b/);
        expect(s).not.toMatch(/\bNavigationItem\b/);
        expect(s).not.toMatch(/<optgroup\b/);
        // A per-module hue on a navigating word (the old tab bars' active underline and pill).
        expect(s).not.toMatch(/text-(emerald|purple|indigo|amber|sky|rose)-300 border-\1-400/);
        expect(s).not.toMatch(/bg-(emerald|purple)-500\/15 text-\1-300 border/);
        expect(s).not.toMatch(/uppercase tracking-widest border-b-2/);
    });

});

// =============================================================================
// Review fixes: each pinned by a test that fails when it is undone
// =============================================================================
describe('review fixes', () => {
    it('People Ops: Onboarding says how many are in the track as a fact from its own read, never as a count on the section', async () => {
        h.perms = new Set(['hr:view', 'hr:admin']);
        h.nav = { page: 'onboarding', tab: null };
        h.over.members = { members: [{ id: 1, probationEnd: '2026-11-01' }, { id: 2, probationEnd: '2026-11-02' }, { id: 3 }] };
        render(<PeopleOpsView />);
        const onboarding = Array.from(sectionRow()?.querySelectorAll('a, button') ?? []).find((x) => /^Onboarding/.test(x.textContent ?? ''));
        expect(onboarding, 'vacuity: the section is drawn').toBeTruthy();
        expect(onboarding?.querySelector('[data-section-count]')).toBeNull();
        await waitFor(() => expect(document.querySelector('[data-meta-facts]')?.textContent).toBe('2 in track'));
        expect(screen.getByTestId('page-probation')).toBeInTheDocument();
    });

    it('meta facts: each fact is one unbroken item with its separator (so a narrow header drops whole facts), ok for what is live', () => {
        const { container } = render(<MetaFacts parts={['2 live now', { text: '1 live now', tone: 'ok' }, '3 scheduled']} />);
        const items = Array.from(container.querySelectorAll('[data-fact-item]'));
        expect(items.map((i) => i.textContent)).toEqual(['2 live now', ' · 1 live now', ' · 3 scheduled']);
        expect(items.every((i) => i.className.includes('whitespace-pre'))).toBe(true);
        const row = container.querySelector('[data-meta-facts]')!;
        expect(row.className).toMatch(/\bflex-wrap\b/);
        expect(row.className).toMatch(/\boverflow-hidden\b/);
        expect(container.querySelector('[data-fact-tone="ok"]')?.className).toContain('text-ok');
    });

    it('Operations names Templates from md', () => {
        expect(src('components/views/operations/centre/OperationsCentre.tsx')).toMatch(/<span className="hidden md:inline">Templates<\/span>/);
    });
});
