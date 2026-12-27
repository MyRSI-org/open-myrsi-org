import React, { useEffect } from 'react';
import { existsSync } from 'node:fs';
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, cleanup, act } from '@testing-library/react';
import { CANVAS_BUNDLE, canvasHome, pageMeta } from './fixtures/consoleCanvasOrg';
import type { ConsolePageId } from '../lib/adminConsole/pages';
import { GOVERNMENT_TEMPLATES } from '../lib/governmentTemplates';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The console's Government page, founding and restructure, driven through the REAL AdminPanelView, its frame and the
// page, with the real NavigationProvider; reads and writes answered here. Pinned.
//   - the page is off LegacyMount (the v15 tab is gone): three page tabs on ConsolePage, addressed by `item`;
//   - Government off: the page says so and links to Modules only for a viewer who opens Modules; no second switch;
//   - a failed strict read never opens the founding flow; "No government" only on a read that succeeded;
//   - the founding cards are the template list; founding says what it creates; the restructure's typed count is the
//     preview's own number (a wrong number never sends), sends the preview's baseVersion and adoptTabs false unless
//     chosen, reads the preview again on STALE_PREVIEW, and a busy government says why with no confirm;
//   - the office form never sends permissions_granted or gov:elected_official; an edit sends only what changed;
//   - drag, keyboard and the buttons send the SAME reorder call with the order the page loaded (baseIds); STALE_LIST is
//     said in the server's words and read again; every move is announced;
//   - refusals in the server's words under the row or in the form (OFFICE_IN_USE, BRANCH_IN_USE, office_over_size,
//     APEX_OFFICE); Appoint and Remove only on canHandSeat's rule (hidden for a gov:admin without gov:manage);
//   - Setup's Save sends only the fields changed; the printable constitution.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    govOn: true,
    reads: new Map<string, () => unknown>(),
    readLog: [] as string[],
    rpc: vi.fn<(action: string, payload?: unknown) => Promise<unknown>>(),
    refreshGovernment: vi.fn(async () => undefined),
    addToast: vi.fn(),
    confirm: vi.fn(async (_o?: unknown) => true),
    openLink: vi.fn(),
    print: vi.fn(),
    config: null as Record<string, unknown> | null,
    branches: [] as unknown[],
    positions: [] as unknown[],
    // The chamber layouts a landed government bundle holds (undefined: no read has landed).
    layouts: {} as Record<string, string> | undefined,
    formatDate: Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC' } }),
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            const key = decodeURIComponent(q);
            h.readLog.push(key);
            const answer = h.reads.get(key) ?? h.reads.get(key.split('&')[0]);
            if (!answer) throw Object.assign(new Error(`no read for ${key}`), { status: 500 });
            return answer();
        },
    },
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 7, name: 'Jim Halloran', roleId: 4, permissions: [...h.perms], timezone: 'UTC' },
        hasPermission: (p: string) => h.perms.has(p),
    }),
    useFormatDate: () => h.formatDate,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        orgMeta: { features: {}, memberCount: 412, memberLimit: 500, clientRoleId: 1 },
        governmentsFeatureConfig: { enabled: h.govOn },
        rpcAction: h.rpc,
        refreshMainState: vi.fn(async () => undefined),
        isFetching: {},
        radioChannels: [],
    }),
}));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({
        governmentsFeatureConfig: { enabled: h.govOn },
        governmentConfig: h.config,
        governmentBranches: h.branches,
        governmentPositions: h.positions,
        refreshGovernment: h.refreshGovernment,
        governmentChamberLayouts: h.layouts,
    }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ ...CANVAS_BUNDLE, allUsers: CANVAS_BUNDLE.members, usersMeta: { cap: 500, returned: 3, saturated: false, oldestIncludedAt: null } }) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: { name: 'Jim’s Rescue', iconUrl: '' }, discordConfig: {}, radioConfig: {}, aiConfig: {}, publicPageConfig: {}, themeConfig: {}, starCommsConfig: { configured: false } }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openIssueEamModal: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperationsConfig: () => ({ debriefLockDays: 14 }) }));
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => h.openLink, LINK_REFUSED_MESSAGE: 'x', LINK_FAILED_MESSAGE: 'y' }));
vi.mock('../components/views/wiki/WikiEditor', () => ({
    default: ({ editable, content }: { editable: boolean; content: { text?: string } }) => (editable
        ? <div data-testid="wiki-editor-editable" />
        : <div className="ProseMirror"><p>{content?.text ?? ''}</p></div>),
}));
vi.mock('../components/views/government/constitution/printConstitution', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../components/views/government/constitution/printConstitution')>()),
    printConstitution: h.print,
}));

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const { SubsetWatchContext } = await import('../contexts/useWatchSubset');
const { countingWatch } = await import('./helpers/countingWatch');
const { governmentSaves, orderSet } = await import('../components/views/admin/console/structure/government/governmentSaves');
const { readOrder } = await import('../lib/readRetry');
const AdminPanelView = (await import('../components/views/admin/AdminPanelView')).default;
await import('../components/views/admin/console/registry/structure');
const { constitutionPrintHtml } = await import('../components/views/government/constitution/printConstitution');
const { clearKeptDrafts } = await import('../components/views/admin/console/publicFace/draftStore');

function Console({ page, item = null }: { page: ConsolePageId; item?: string | null }) {
    return (
        <NavigationProvider>
            <Open page={page} item={item} />
            <AdminPanelView />
            <Probe />
        </NavigationProvider>
    );
}
function Open({ page, item }: { page: ConsolePageId; item: string | null }) {
    const { openConsole } = useNavigation();
    useEffect(() => { openConsole(page, item); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- open once
    return null;
}
function Probe() {
    const { consolePage, consoleItem } = useNavigation();
    return <span data-testid="where">{`${consolePage}:${consoleItem ?? ''}`}</span>;
}
const where = () => screen.getByTestId('where').textContent;

// ── The government these tests run on ───────────────────────────────────────────────────────────────────────────

const META = { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null };
const list = <T,>(rows: T[]) => ({ rows, meta: { ...META, returned: rows.length } });
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const DAY = 86_400_000;
const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const NONE = { propose: false, vote: false, veto: false, call: false, issue: false };
const office = (id: number, name: string, over: Record<string, unknown> = {}) => ({
    id, name, icon: null, fillMethod: 'Appointed', maxHolders: 1, termLengthDays: null, apex: false, mayHandSeat: null, powers: NONE, holders: [] as unknown[], ...over,
});

function structure(over: Record<string, unknown> = {}) {
    return {
        government: { name: 'The Republic', description: null, type: 'council_elected', foundedAt: '2025-03-01T00:00:00Z' },
        branches: [
            { id: 1, name: 'Executive', branchType: 'Executive', icon: null, offices: [
                office(11, 'President', { fillMethod: 'Elected', termLengthDays: 90, apex: true, powers: { ...NONE, veto: true, call: true, issue: true },
                    holders: [{ holderId: 101, person: person(21, 'Cdr Vale'), startedAt: iso(NOW - 30 * DAY), termEndsAt: null }] }),
                office(12, 'Treasurer', { fillMethod: 'Appointed' }),
                office(13, 'Herald', { maxHolders: 2, holders: [{ holderId: 102, person: person(22, 'Ens Park'), startedAt: iso(NOW - 3 * DAY), termEndsAt: null }] }),
            ] },
            { id: 2, name: 'Senate', branchType: 'Legislative', icon: null, offices: [
                office(21, 'Senator', { fillMethod: 'Elected', maxHolders: 3, termLengthDays: 120, apex: true, powers: { ...NONE, propose: true, vote: true } }),
            ] },
        ],
        unbranched: [office(31, 'Clerk'), office(32, 'Archivist')],
        ...over,
    };
}
function overview(s: unknown = structure()) {
    return {
        vacancies: { state: 'ok', data: list([{ office: { id: 12, name: 'Treasurer', abolished: false }, branchName: 'Executive', vacant: 1, emptySince: [iso(NOW - 13 * DAY)] }]) },
        termsEnding: { state: 'ok', data: list([]) },
        stalledBills: { state: 'ok', data: list([]) },
        elections: { state: 'ok', data: { awaitingCertification: list([]), flagged: list([]) } },
        floor: { bills: { state: 'ok', data: 0 }, motions: { state: 'ok', data: 0 }, orders: { state: 'ok', data: 0 } },
        decided: { state: 'ok', data: [] },
        structure: s === null ? { state: 'unavailable' } : { state: 'ok', data: s },
    };
}
function officeRecord(id: number, over: Record<string, unknown> = {}) {
    return {
        office: { id, name: 'Treasurer', description: 'Keeps the books.', fillMethod: 'Appointed', termLengthDays: null, maxHolders: 1, createdAt: iso(NOW - 99 * DAY), state: 'live', abolishedAt: null, branch: { id: 1, name: 'Executive', branchType: 'Executive', abolished: false }, icon: null, ...over },
        holders: { state: 'ok', data: [] },
        emptySince: { state: 'ok', data: [] },
        history: { state: 'ok', data: list([]) },
        ordersInForce: { state: 'ok', data: list([]) },
        carries: { powers: { ...NONE }, namedGrants: ['qm:manage'], apex: false, grants: { state: 'ok', data: { on: false, inForce: [] } } },
        mayHandSeat: null,
    };
}
const previewOf = (over: Record<string, unknown> = {}) => ({
    template: { id: 'single_leader', label: 'Single leader (elected)', decides: 'One elected leader.', branches: [{ name: 'The Crew', branchType: 'Executive', offices: [{ name: 'Captain', fillMethod: 'Elected', maxHolders: 1 }] }] },
    founding: false,
    baseVersion: 'v1.11-12.101',
    tabs: { current: null, template: null },
    offices: [
        { id: 11, name: 'President', branchName: 'Executive', link: '?view=government&office=11', holders: [{ holderId: 101, userId: 21, name: 'Cdr Vale' }] },
        { id: 12, name: 'Treasurer', branchName: 'Executive', link: '?view=government&office=12', holders: [] },
    ],
    seatsEnding: 1,
    busy: [],
    cancels: [{ kind: 'election', id: 5, title: 'Treasurer election', status: 'Candidacy', link: '?view=government&page=elections&election=5' }],
    standsInCancelled: false,
    inFlight: [{ kind: 'bill', id: 9, title: 'Salvage Bill', status: 'Debate', link: '?view=government&page=bills&bill=9' }],
    ordersInForce: [{ id: 'o1', title: 'Muster order', officeName: 'President', link: '?view=government&page=orders-in-force&order=o1' }],
    ...over,
});

const ADMIN = ['gov:view', 'gov:participate', 'gov:manage', 'gov:admin', 'admin:config:features'];
const refusal = (message: string, code: string, status = 409) => Object.assign(new Error(`${message} (ref: r-1)`), { code, status });
const rpcCalls = (action: string) => h.rpc.mock.calls.filter(([a]) => a === action).map(([, p]) => p as Record<string, unknown>);
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 25)); });
/** The run's one re-read has landed: this server answers the same structure always, so the row is back where it was. */
const settled = () => waitFor(() => expect(governmentSaves.get()).toMatchObject({ entries: [], held: false }), { timeout: timeBudget(5000) });
const drag = (el: Element, type: 'dragstart' | 'dragover' | 'drop', clientY = 0) => {
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
    Object.defineProperty(ev, 'dataTransfer', { value: { effectAllowed: '', dropEffect: '', setData: () => undefined } });
    el.dispatchEvent(ev);
};

function arrange() {
    h.perms = new Set(ADMIN);
    h.govOn = true;
    h.readLog = [];
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({});
    h.refreshGovernment.mockReset();
    h.refreshGovernment.mockImplementation(async () => undefined);
    h.layouts = {};
    h.addToast.mockReset();
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
    h.openLink.mockReset();
    h.print.mockReset();
    h.config = { id: 'g1', name: 'The Republic', governmentType: 'council_elected', description: 'Of the stars', tabs: null, constitutionContent: { type: 'doc', text: 'We the crew.' } };
    h.branches = [{ id: 1, sortOrder: 10, description: 'Runs it' }, { id: 2, sortOrder: 20, description: null }];
    h.positions = [{ id: 11, branchId: 1, sortOrder: 10 }, { id: 12, branchId: 1, sortOrder: 20 }, { id: 13, branchId: 1, sortOrder: 30 }, { id: 21, branchId: 2, sortOrder: 10 }, { id: 31, branchId: null, sortOrder: 10 }, { id: 32, branchId: null, sortOrder: 20 }];
    h.reads = new Map(Object.entries({
        console_home: () => canvasHome(),
        console_page_meta: () => pageMeta('structure.government', 'gov:admin'),
        gov_overview: () => overview(),
        'gov_office&id=12': () => officeRecord(12),
        gov_restructure_preview: () => previewOf(),
    }));
    window.history.replaceState({}, '', '/');
}
beforeAll(async () => {
    arrange();
    render(<Console page="structure.government" item="offices" />);
    await screen.findByTestId('gov-offices', undefined, { timeout: 60_000 });
    cleanup();
}, timeBudget(90_000));
beforeEach(arrange);
// One queue a tab: each test starts with a clean one.
afterEach(() => { cleanup(); governmentSaves.reset(); });

const openPage = async (item: string | null = null) => {
    render(<Console page="structure.government" item={item} />);
    await screen.findByTestId('gov-console-tabs');
};

// ─── The page ───────────────────────────────────────────────────────────────────────────────────────────────────

describe('the console Government page (off LegacyMount)', () => {
    it('is a real page: four page tabs, no legacy body, the v15 tab gone', async () => {
        await openPage();
        expect(document.querySelector('[data-console-legacy-body]')).toBeNull();
        expect(document.querySelector('[data-console-page="structure.government"]')).not.toBeNull();
        const tabs = within(screen.getByTestId('gov-console-tabs'));
        expect(tabs.getAllByRole('tab').map((t) => t.textContent?.trim())).toEqual(['Setup', 'Offices', 'Chambers', 'Constitution']);
        expect(screen.getByTestId('gov-setup')).toBeInTheDocument();
        fireEvent.click(tabs.getByRole('tab', { name: 'Offices' }));
        await waitFor(() => expect(where()).toBe('structure.government:offices'));
        expect(await screen.findByTestId('gov-offices')).toBeInTheDocument();
        expect(existsSync(new URL('../components/views/admin/GovernmentSettingsTab.tsx', import.meta.url))).toBe(false);
    });

    it('Holds a watch on the government bundle while open for a gov:view holder, none without gov:view', async () => {
        const w = countingWatch();
        const view = render(<SubsetWatchContext value={w.watch}><Console page="structure.government" /></SubsetWatchContext>);
        await screen.findByTestId('gov-console-tabs');
        expect(w.held('government')).toBe(1);
        view.unmount();
        expect(w.held('government')).toBe(0);
        h.perms = new Set(['gov:admin']);
        const other = render(<SubsetWatchContext value={w.watch}><Console page="structure.government" /></SubsetWatchContext>);
        await act(async () => { await Promise.resolve(); });
        expect(w.held('government')).toBe(0);
        other.unmount();
    });

    it('Government off: says so, links to Modules only for a viewer who opens it, and draws nothing else', async () => {
        h.govOn = false;
        // The page is absent from the console while off (its registry module rule); reached anyway, it says so.
        render(<Console page="structure.government" />);
        await waitFor(() => expect(where()).not.toBe('structure.government:'));
        cleanup();
        const { default: Page } = await import('../components/views/admin/console/structure/government/GovernmentConsolePage');
        render(<NavigationProvider><Page page="structure.government" item={null} /></NavigationProvider>);
        expect(screen.getByTestId('gov-console-off')).toHaveTextContent('Government is off');
        expect(screen.getByRole('button', { name: 'Open Modules' })).toBeInTheDocument();
        expect(screen.queryByTestId('gov-console-tabs')).toBeNull();
        expect(screen.queryByRole('switch')).toBeNull();
        cleanup();
        h.perms = new Set(['gov:admin']);
        render(<NavigationProvider><Page page="structure.government" item={null} /></NavigationProvider>);
        // Modules is the one switch: the page leaves the console with the module, so a switch here could turn Government
        // off and never back on. Modules opens for gov:admin, so they get its door, no switch.
        expect(screen.queryAllByRole('button').map((b) => b.textContent)).toEqual(['Open Modules']);
        expect(screen.queryByRole('switch')).toBeNull();
        cleanup();
        h.perms = new Set(['gov:view']);
        render(<NavigationProvider><Page page="structure.government" item={null} /></NavigationProvider>);
        expect(screen.getByTestId('gov-console-off')).toHaveTextContent('Admin console › Modules');
        expect(rpcCalls('gov:update_feature_config')).toEqual([]);
    });

    it('a gov:admin without gov:view is told so in words, and nothing is read for ever', async () => {
        h.perms = new Set(['gov:admin', 'admin:config:features']);
        const { default: Page } = await import('../components/views/admin/console/structure/government/GovernmentConsolePage');
        render(<NavigationProvider><Page page="structure.government" item={null} /></NavigationProvider>);
        expect(screen.getByTestId('gov-console-no-view')).toHaveTextContent('Read permission missing');
        await flush();
        expect(h.readLog.filter((r) => r.startsWith('gov_overview'))).toEqual([]);
        expect(h.refreshGovernment).not.toHaveBeenCalled();
        expect(screen.queryByText(/Couldn.t load/i)).toBeNull();
    });

    it('a strict read that failed says so and never opens the founding flow; a structure block unavailable too', async () => {
        h.reads.set('gov_overview', () => { throw Object.assign(new Error('down'), { status: 500 }); });
        render(<Console page="structure.government" />);
        await screen.findByText(/Couldn.t load/i);
        expect(screen.queryByTestId('founding-flow')).toBeNull();
        cleanup();
        h.reads.set('gov_overview', () => overview(null));
        render(<Console page="structure.government" />);
        await screen.findByText(/Couldn.t load/i);
        expect(screen.queryByTestId('founding-flow')).toBeNull();
    });
});

// ─── Founding ──────────────────────────────────────────────────────────────────────────────────────────────────

describe('founding', () => {
    beforeEach(() => {
        h.reads.set('gov_overview', () => overview(structure({ government: null, branches: [], unbranched: [] })));
        h.reads.set('gov_restructure_preview', () => previewOf({ founding: true, offices: [], seatsEnding: 0, cancels: [], inFlight: [], ordersInForce: [], baseVersion: 'v1..' }));
        h.config = null;
    });

    it('the cards are the template list, in its order, each with its consequence line', async () => {
        render(<Console page="structure.government" />);
        const flow = await screen.findByTestId('founding-flow');
        const cards = Array.from(flow.querySelectorAll('[data-choice]'));
        expect(cards.map((c) => c.getAttribute('data-choice'))).toEqual(GOVERNMENT_TEMPLATES.map((t) => t.id));
        expect(within(flow).getByText('Council (elected)')).toBeInTheDocument();
        const council = flow.querySelector('[data-choice="council_elected"] [data-template-facts]');
        expect(council).toHaveTextContent('3 branches · 4 offices · 3 elected');
        expect(flow.querySelector('[data-choice="direct_democracy"] [data-template-facts]')).toHaveTextContent('no legislature');
        expect(flow.querySelector('[data-choice="custom"] [data-template-facts]')).toHaveTextContent('No offices');
    });

    it('the last step says what it creates and that offices carry no permissions; Found sends the preview\'s base', async () => {
        render(<Console page="structure.government" />);
        const flow = await screen.findByTestId('founding-flow');
        fireEvent.click(within(flow).getByText('Council (elected)'));
        fireEvent.click(screen.getByTestId('founding-continue'));
        expect(await screen.findByTestId('founding-before')).toHaveTextContent('4 offices in 3 branches, 3 elected.');
        expect(screen.getByTestId('founding-before')).toHaveTextContent('Offices start with no permissions. Permissions attached to an office are held by whoever holds it');
        expect(screen.getByTestId('founding-sections')).toHaveTextContent('Sections:');
        expect(screen.queryByTestId('restructure-typed')).toBeNull();
        fireEvent.click(screen.getByTestId('founding-apply'));
        await flush();
        expect(rpcCalls('gov:apply_template')).toEqual([{ templateId: 'council_elected', baseVersion: 'v1..', adoptTabs: false }]);
    });
});

// ─── Restructure ───────────────────────────────────────────────────────────────────────────────────────────────

describe('restructure: the typed count is the preview\'s own number', () => {
    const openRestructure = async () => {
        await openPage();
        fireEvent.click(screen.getByTestId('gov-console-restructure'));
        const dialog = await screen.findByRole('dialog', { name: 'Restructure government' });
        fireEvent.click(within(dialog).getByText('Single leader (elected)'));
        fireEvent.click(within(dialog).getByTestId('founding-continue'));
        await within(dialog).findByTestId('restructure-offices');
        return dialog;
    };

    it('names each holder\'s fate, what it cancels and what carries on, each linked by its address', async () => {
        const dialog = await openRestructure();
        expect(within(dialog).getByTestId('restructure-lead')).toHaveTextContent('Cdr Vale loses their seat.');
        expect(within(dialog).getByTestId('restructure-starts')).toHaveTextContent('2 offices abolished. History is kept. The new office starts empty: it waits for an election.');
        expect(within(dialog).getByTestId('restructure-offices')).toHaveTextContent('Cdr Vale loses the seat');
        // The commit band is the dialog's footer, never inside the scrolling body (nothing scrolls under it).
        expect(within(dialog).getByTestId('founding-commit')).toBeInTheDocument();
        expect(within(dialog).getByTestId('founding-flow').querySelector('[data-testid="founding-commit"]')).toBeNull();
        expect(within(dialog).getByTestId('restructure-cancels')).toHaveTextContent('Treasurer election');
        expect(within(dialog).getByTestId('restructure-carries-on')).toHaveTextContent('Muster order');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Salvage Bill' }));
        expect(h.openLink).toHaveBeenCalledWith('?view=government&page=bills&bill=9');
    });

    it('a wrong number never sends; the right one sends the preview\'s baseVersion with adoptTabs false', async () => {
        const dialog = await openRestructure();
        const typed = within(dialog).getByTestId('restructure-typed');
        const apply = within(dialog).getByTestId('founding-apply');
        expect(within(dialog).getByText('Type 2 to confirm')).toBeInTheDocument();
        for (const wrong of ['1', '3', '02x', 'two', '']) {
            fireEvent.change(typed, { target: { value: wrong } });
            expect(apply).toBeDisabled();
            fireEvent.click(apply);
            fireEvent.keyDown(typed, { key: 'Enter' });
        }
        await flush();
        expect(rpcCalls('gov:apply_template')).toEqual([]);
        fireEvent.change(typed, { target: { value: '2' } });
        expect(apply).not.toBeDisabled();
        fireEvent.click(apply);
        await flush();
        expect(rpcCalls('gov:apply_template')).toEqual([{ templateId: 'single_leader', baseVersion: 'v1.11-12.101', adoptTabs: false }]);
        // Restructured: the dialog closes and the page opens on Offices, where the empty chairs are filled.
        await waitFor(() => expect(where()).toBe('structure.government:offices'));
        expect(screen.queryByRole('dialog', { name: 'Restructure government' })).toBeNull();
    });

    it('the template\'s sections are never offered when they would change nothing', async () => {
        const dialog = await openRestructure();
        expect(within(dialog).queryByTestId('restructure-adopt-tabs')).toBeNull();
        fireEvent.change(within(dialog).getByTestId('restructure-typed'), { target: { value: '2' } });
        fireEvent.click(within(dialog).getByTestId('founding-apply'));
        await flush();
        expect(rpcCalls('gov:apply_template')[0]).toMatchObject({ adoptTabs: false });
    });

    it('adopting the template\'s sections is offered when they differ, off by default, and sent only when chosen', async () => {
        h.reads.set('gov_restructure_preview', () => previewOf({ tabs: { current: null, template: ['overview', 'elections', 'constitution'] } }));
        const dialog = await openRestructure();
        expect(within(dialog).getByTestId('restructure-adopt-tabs')).toHaveTextContent('Template: Overview, Elections, Constitution.');
        const adopt = within(within(dialog).getByTestId('restructure-adopt-tabs')).getByRole('switch');
        expect(adopt).toHaveAttribute('aria-checked', 'false');
        fireEvent.click(adopt);
        fireEvent.change(within(dialog).getByTestId('restructure-typed'), { target: { value: '2' } });
        fireEvent.click(within(dialog).getByTestId('founding-apply'));
        await flush();
        expect(rpcCalls('gov:apply_template')[0]).toMatchObject({ adoptTabs: true });
    });

    it('STALE_PREVIEW reads the preview again, says so, and asks for the count again', async () => {
        const dialog = await openRestructure();
        const before = h.readLog.filter((r) => r.startsWith('gov_restructure_preview')).length;
        h.rpc.mockRejectedValueOnce(refusal('The government changed since you previewed it. Preview it again.', 'STALE_PREVIEW'));
        h.reads.set('gov_restructure_preview', () => previewOf({ baseVersion: 'v1.11-12-13.101', offices: [...previewOf().offices, { id: 13, name: 'Herald', branchName: 'Executive', link: '?view=government&office=13', holders: [] }] }));
        fireEvent.change(within(dialog).getByTestId('restructure-typed'), { target: { value: '2' } });
        fireEvent.click(within(dialog).getByTestId('founding-apply'));
        expect(await within(dialog).findByTestId('founding-notice')).toHaveTextContent('Review the updated changes.');
        await waitFor(() => expect(within(dialog).getByText('Type 3 to confirm')).toBeInTheDocument());
        expect(h.readLog.filter((r) => r.startsWith('gov_restructure_preview')).length).toBe(before + 1);
        expect(within(dialog).getByTestId('restructure-typed')).toHaveValue('');
        fireEvent.change(within(dialog).getByTestId('restructure-typed'), { target: { value: '3' } });
        fireEvent.click(within(dialog).getByTestId('founding-apply'));
        await flush();
        expect(rpcCalls('gov:apply_template').map((p) => p.baseVersion)).toEqual(['v1.11-12.101', 'v1.11-12-13.101']);
    });

    it('a vote under way says why before the click, linked, with no confirm', async () => {
        h.reads.set('gov_restructure_preview', () => previewOf({ busy: [{ kind: 'motion', id: 4, title: 'Censure motion', status: 'Voting', link: '?view=government&page=motions&motion=4' }] }));
        const dialog = await openRestructure();
        expect(within(dialog).getByTestId('restructure-blocked')).toHaveTextContent('1 open vote. Conclude, cancel or certify it first.');
        expect(within(dialog).getByTestId('restructure-blocked')).toHaveTextContent('Censure motion');
        expect(within(dialog).queryByTestId('founding-apply')).toBeNull();
        expect(within(dialog).queryByTestId('restructure-typed')).toBeNull();
    });

    it('the Government view\'s Restructure opens this same flow (founding false, no second title)', async () => {
        const { default: Wizard } = await import('../components/views/government/GovernmentSetupWizard');
        render(<NavigationProvider><Wizard founding={false} titled={false} onComplete={() => undefined} /></NavigationProvider>);
        expect(screen.queryByRole('heading', { name: 'Restructure government' })).toBeNull();
        expect(screen.getByTestId('founding-continue')).toHaveTextContent('Review changes');
    });
});

// ─── Offices ──────────────────────────────────────────────────────────────────────────────────────────────────

describe('Offices (1c, the structure part)', () => {
    it('each office says how it is filled, its seats and term, its seat powers in words, its holders and empty chairs', async () => {
        await openPage('offices');
        const rows = await screen.findAllByTestId('gov-office-row');
        const president = rows.find((r) => r.getAttribute('data-row-id') === '11') as HTMLElement;
        expect(within(president).getByTestId('gov-office-facts')).toHaveTextContent('Elected · 1 seat · 90-day term');
        expect(within(president).getByTestId('gov-office-powers')).toHaveTextContent('Can veto · Calls elections · Issues orders');
        expect(president).toHaveTextContent('Cdr Vale');
        const treasurer = rows.find((r) => r.getAttribute('data-row-id') === '12') as HTMLElement;
        expect(within(treasurer).getByTestId('gov-office-powers')).toHaveTextContent('No seat powers');
        expect(treasurer.querySelector('[data-empty-chair]')).toHaveAttribute('data-tone', 'risk');
        expect(screen.getByTestId('gov-unbranched')).toHaveTextContent('Unassigned offices');
    });

    it('No offices are set up: said only on a read that succeeded, with a way to start', async () => {
        h.reads.set('gov_overview', () => overview(structure({ branches: [], unbranched: [] })));
        await openPage('offices');
        expect(await screen.findByTestId('gov-offices-empty')).toHaveTextContent('No offices');
        fireEvent.click(screen.getByRole('button', { name: 'Use template' }));
        expect(await screen.findByRole('dialog', { name: 'Restructure government' })).toBeInTheDocument();
    });

    it('a new office never sends permissions_granted or gov:elected_official', async () => {
        await openPage('offices');
        fireEvent.click(await screen.findByTestId('gov-new-office'));
        const form = await screen.findByTestId('office-form');
        fireEvent.change(within(form).getByTestId('office-form-name'), { target: { value: 'Herald of Arms' } });
        // One noun (F verify round): the power to issue says "orders", as the Government section does.
        expect(form.querySelector('[data-power="issue"]')).toHaveTextContent('Drafts and issues orders.');
        for (const key of ['propose', 'vote', 'issue']) fireEvent.click(within(form.querySelector(`[data-power="${key}"]`) as HTMLElement).getByRole('switch'));
        fireEvent.click(screen.getByTestId('office-form-save'));
        await flush();
        const [call] = rpcCalls('gov:create_position');
        const data = call.positionData as Record<string, unknown>;
        expect(data).toMatchObject({ name: 'Herald of Arms', branchId: null, canProposeLegislation: true, canVoteLegislation: true, canIssueOrders: true });
        expect(Object.keys(data)).not.toContain('permissionsGranted');
        expect(Object.keys(data)).not.toContain('sortOrder');
        expect(JSON.stringify(h.rpc.mock.calls)).not.toContain('gov:elected_official');
    });

    it('an edit reads the office strictly, sends only what changed, never its named permissions', async () => {
        await openPage('offices');
        const treasurer = (await screen.findAllByTestId('gov-office-row')).find((r) => r.getAttribute('data-row-id') === '12') as HTMLElement;
        fireEvent.click(within(treasurer).getByTestId('gov-edit-office'));
        await waitFor(() => expect(where()).toBe('structure.government:12'));
        const form = await screen.findByTestId('office-form');
        expect(within(form).getByTestId('office-form-duty')).toHaveValue('Keeps the books.');
        fireEvent.change(within(form).getByTestId('office-form-name'), { target: { value: 'High Treasurer' } });
        fireEvent.click(screen.getByTestId('office-form-save'));
        await flush();
        expect(rpcCalls('gov:update_position')).toEqual([{ positionId: 12, updates: { name: 'High Treasurer' } }]);
        expect(JSON.stringify(h.rpc.mock.calls)).not.toMatch(/permissionsGranted|gov:elected_official/);
    });

    it('Can judge is the sixth seat power: a new office sends canJudge, and a seat with it reads as apex', async () => {
        await openPage('offices');
        fireEvent.click(await screen.findByTestId('gov-new-office'));
        const form = await screen.findByTestId('office-form');
        fireEvent.change(within(form).getByTestId('office-form-name'), { target: { value: 'Magistrate' } });
        const judge = form.querySelector('[data-power="judge"]') as HTMLElement;
        expect(judge).toHaveTextContent('Can judge');
        expect(screen.queryByTestId('office-form-apex')).toBeNull();
        fireEvent.click(within(judge).getByRole('switch'));
        expect(screen.getByTestId('office-form-apex')).toHaveTextContent('Only a government administrator can seat someone. Not elected while Appointed.');
        fireEvent.click(screen.getByTestId('office-form-save'));
        await flush();
        const [call] = rpcCalls('gov:create_position');
        expect(call.positionData).toMatchObject({ name: 'Magistrate', canJudge: true, canIssueOrders: false });
        expect(Object.keys(call.positionData as Record<string, unknown>)).not.toContain('permissionsGranted');
    });

    it('An edit that stops an office judging says what follows before Save, and sends canJudge alone', async () => {
        const judging = officeRecord(12);
        h.reads.set('gov_office&id=12', () => ({ ...judging, carries: { ...judging.carries, powers: { ...NONE, judge: true } } }));
        await openPage('offices');
        const treasurer = (await screen.findAllByTestId('gov-office-row')).find((r) => r.getAttribute('data-row-id') === '12') as HTMLElement;
        fireEvent.click(within(treasurer).getByTestId('gov-edit-office'));
        const form = await screen.findByTestId('office-form');
        // Waits: the powers render a tick after the form, and a loaded gate got there first (a red on 11-08 that passed alone).
        const judge = await waitFor(() => within(form.querySelector('[data-power="judge"]') as HTMLElement).getByRole('switch'));
        expect(judge).toHaveAttribute('aria-checked', 'true');
        expect(screen.queryByTestId('office-form-judge-off')).toBeNull();
        fireEvent.click(judge);
        expect(screen.getByTestId('office-form-judge-off')).toHaveTextContent('Its holders leave any bench they sit on, and those cases redraw.');
        fireEvent.click(screen.getByTestId('office-form-save'));
        await flush();
        expect(rpcCalls('gov:update_position')).toEqual([{ positionId: 12, updates: { canJudge: false } }]);
    });

    it('An office that can judge says so in its powers line', async () => {
        h.reads.set('gov_overview', () => overview(structure({ unbranched: [office(31, 'Judge', { apex: true, powers: { ...NONE, judge: true } })] })));
        await openPage('offices');
        const row = (await screen.findAllByTestId('gov-office-row')).find((r) => r.getAttribute('data-row-id') === '31') as HTMLElement;
        expect(within(row).getByTestId('gov-office-powers')).toHaveTextContent('Judges cases');
    });

    it('the office record\'s "Edit the office" (item = its id) opens its form; one not there leaves Offices with a notice', async () => {
        render(<Console page="structure.government" item="12" />);
        expect(await screen.findByTestId('office-form')).toBeInTheDocument();
        cleanup();
        render(<Console page="structure.government" item="999" />);
        expect(await screen.findByTestId('gov-office-gone')).toHaveTextContent("Office not found");
        expect(screen.queryByTestId('office-form')).toBeNull();
    });

    it('a refusal on save is the server\'s words, the form left open (office_over_size)', async () => {
        await openPage('12');
        const form = await screen.findByTestId('office-form');
        fireEvent.change(within(form).getByTestId('office-form-seats'), { target: { value: '1' } });
        fireEvent.change(within(form).getByTestId('office-form-name'), { target: { value: 'Treasurer of the Realm' } });
        h.rpc.mockRejectedValueOnce(refusal('That office has 2 live seats. Remove a holder before you cut it below that.', 'SEAT_RULE'));
        fireEvent.click(screen.getByTestId('office-form-save'));
        expect(await screen.findByTestId('office-form-error')).toHaveTextContent('That office has 2 live seats. Remove a holder before you cut it below that.');
        expect(screen.getByTestId('office-form')).toBeInTheDocument();
    });
});

describe('reorder: drag, keyboard and the buttons are the same call, with the order the page loaded', () => {
    it('Move down, ⌥↓ on the row, and a drag send the same reorder with baseIds', async () => {
        await openPage('offices');
        const row = (id: string) => (screen.getAllByTestId('gov-office-row').find((r) => r.getAttribute('data-row-id') === id) as HTMLElement);
        await screen.findAllByTestId('gov-office-row');
        fireEvent.click(within(row('11')).getByRole('button', { name: 'Move President down' }));
        await settled();
        fireEvent.keyDown(row('11'), { key: 'ArrowDown', altKey: true });
        await settled();
        act(() => drag(within(row('11')).getByTestId('gov-drag-handle'), 'dragstart'));
        const target = row('12');
        Object.defineProperty(target, 'getBoundingClientRect', { value: () => ({ top: 0, height: 40, left: 0, right: 100, bottom: 40, width: 100 }) });
        act(() => drag(target, 'dragover', 30));
        act(() => drag(target, 'drop', 30));
        await settled();
        const calls = rpcCalls('gov:reorder_positions');
        expect(calls).toHaveLength(3);
        for (const c of calls) expect(c).toEqual({ branchId: 1, orderedIds: [12, 11, 13], baseIds: [11, 12, 13] });
        expect(screen.getByTestId('gov-announce')).toHaveTextContent('President moved to 2 of 3.');
    });

    it('a second and a third move while the first is still out: drawn at once, each sent with the order the server then holds', async () => {
        await openPage('offices');
        await screen.findAllByTestId('gov-office-row');
        const answers: Array<() => void> = [];
        h.rpc.mockImplementation(() => new Promise((done) => { answers.push(() => done({})); }));
        const row = (id: string) => (screen.getAllByTestId('gov-office-row').find((r) => r.getAttribute('data-row-id') === id) as HTMLElement);
        const drawn = () => screen.getAllByTestId('gov-office-row').map((r) => r.getAttribute('data-row-id')).filter((id) => ['11', '12', '13'].includes(id ?? ''));
        fireEvent.click(within(row('11')).getByRole('button', { name: 'Move President down' }));
        expect(drawn()).toEqual(['12', '11', '13']);
        fireEvent.click(within(row('11')).getByRole('button', { name: 'Move President down' }));
        expect(drawn()).toEqual(['12', '13', '11']);
        fireEvent.click(within(row('13')).getByRole('button', { name: /^Move .* up$/ }));
        expect(drawn()).toEqual(['13', '12', '11']);
        expect(rpcCalls('gov:reorder_positions')).toHaveLength(1);
        await act(async () => { answers.shift()?.(); });
        await act(async () => { answers.shift()?.(); });
        // The two behind the first went as one, and neither is stale by this page's own doing.
        expect(rpcCalls('gov:reorder_positions')).toEqual([
            { branchId: 1, orderedIds: [12, 11, 13], baseIds: [11, 12, 13] },
            { branchId: 1, orderedIds: [13, 12, 11], baseIds: [12, 11, 13] },
        ]);
        expect(screen.queryByTestId('gov-stale')).toBeNull();
    });

    it('an order made before another admin’s reorder landed is refused, never put over theirs', async () => {
        const row = (id: number) => ({ id });
        const chart = (ids: number[]) => ({ branches: [], unbranched: ids.map(row) }) as unknown as Parameters<typeof governmentSaves.land>[0];
        governmentSaves.reset();
        governmentSaves.land(chart([1, 2, 3]), readOrder());
        let done: () => void = () => {};
        void governmentSaves.write('The change', () => new Promise<void>((r) => { done = r; }), () => true);
        const sent = vi.fn(async () => ({}));
        const out = governmentSaves.add(orderSet({ key: 'unbranched', branchId: null, ids: [1, 2, 3] } as Parameters<typeof orderSet>[0], [2, 1, 3], sent));
        governmentSaves.land(chart([3, 1, 2]), readOrder());
        done();
        expect(await out).toMatchObject({ ok: false, refusal: { stale: true } });
        expect(sent).not.toHaveBeenCalled();
        governmentSaves.reset();
    });

    it('an order made over one that was refused is still sent, and once saved the refusal it covers is gone', async () => {
        const chart = { branches: [], unbranched: [1, 2, 3].map((id) => ({ id })) } as unknown as Parameters<typeof governmentSaves.land>[0];
        const set = (ids: number[]) => ({ key: 'unbranched', branchId: null, ids }) as Parameters<typeof orderSet>[0];
        governmentSaves.reset();
        governmentSaves.land(chart, readOrder());
        let refuseIt: () => void = () => {};
        const first = governmentSaves.add(orderSet(set([1, 2, 3]), [2, 1, 3], () => new Promise((_, no) => { refuseIt = () => no(refusal('Not now.', 'BUSY')); })));
        const sent = vi.fn(async () => ({}));
        const second = governmentSaves.add(orderSet(set([2, 1, 3]), [2, 3, 1], sent));
        refuseIt();
        expect(await first).toMatchObject({ ok: false });
        expect(await second).toMatchObject({ ok: true, sent: true });
        expect(sent).toHaveBeenCalledWith('gov:reorder_positions', { branchId: null, orderedIds: [2, 3, 1], baseIds: [1, 2, 3] });
        expect(governmentSaves.get().refusals).toEqual([]);
        governmentSaves.reset();
    });

    it('a branch form closed before its refusal: the page says it', async () => {
        await openPage('offices');
        let refuseIt: () => void = () => {};
        h.rpc.mockImplementation(() => new Promise((_, no) => { refuseIt = () => no(refusal('A branch has that name.', 'TAKEN')); }));
        const out = governmentSaves.write('The new branch “Guard”', () => h.rpc('gov:create_branch', {}), () => false);
        const thrown = expect(out).rejects.toThrow('A branch has that name.');
        await act(async () => { refuseIt(); });
        await thrown;
        expect(await screen.findByTestId('save-refusals')).toHaveTextContent('The new branch “Guard” not saved');
    });

    it('the branches and the offices in no branch are their own sets', async () => {
        await openPage('offices');
        const executive = (await screen.findAllByTestId('gov-branch-group'))[0];
        fireEvent.click(within(executive).getByRole('button', { name: 'Move Executive down' }));
        await flush();
        fireEvent.click(within(screen.getByTestId('gov-unbranched')).getByRole('button', { name: 'Move Clerk down' }));
        await flush();
        expect(rpcCalls('gov:reorder_branches')).toEqual([{ orderedIds: [2, 1], baseIds: [1, 2] }]);
        expect(rpcCalls('gov:reorder_positions')).toEqual([{ branchId: null, orderedIds: [32, 31], baseIds: [31, 32] }]);
    });

    it('STALE_LIST is said in the server\'s words and the structure read again', async () => {
        await openPage('offices');
        const before = h.readLog.filter((r) => r === 'gov_overview').length;
        h.rpc.mockRejectedValueOnce(refusal('The order was changed by someone else and has been reloaded. Try again.', 'STALE_LIST'));
        fireEvent.click(within((await screen.findAllByTestId('gov-branch-group'))[0]).getByRole('button', { name: 'Move Executive down' }));
        expect(await screen.findByTestId('gov-stale')).toHaveTextContent('The order was changed by someone else and has been reloaded. Try again.Dismiss');
        await waitFor(() => expect(h.readLog.filter((r) => r === 'gov_overview').length).toBeGreaterThan(before));
    });
});

describe('refusals in the server\'s words, and Appoint / Remove on their rule', () => {
    it('OFFICE_IN_USE and BRANCH_IN_USE under the row they were about', async () => {
        await openPage('offices');
        h.rpc.mockRejectedValueOnce(refusal('Cdr Vale holds President. End their seats first.', 'OFFICE_IN_USE'));
        fireEvent.click(within((await screen.findAllByTestId('gov-office-row'))[0]).getByTestId('gov-abolish-office'));
        expect(await screen.findByText('Cdr Vale holds President. End their seats first.')).toBeInTheDocument();
        h.rpc.mockRejectedValueOnce(refusal('3 offices sit in Executive. Move or abolish its offices first.', 'BRANCH_IN_USE'));
        fireEvent.click(within(screen.getAllByTestId('gov-branch-group')[0]).getByTestId('gov-abolish-branch'));
        expect(await screen.findByText('3 offices sit in Executive. Move or abolish its offices first.')).toBeInTheDocument();
    });

    it('APEX_OFFICE on Remove, in its words', async () => {
        await openPage('offices');
        h.rpc.mockRejectedValueOnce(refusal('Only a government administrator can seat or unseat someone in an office with powers.', 'APEX_OFFICE', 403));
        const herald = (await screen.findAllByTestId('gov-office-row')).find((r) => r.getAttribute('data-row-id') === '13') as HTMLElement;
        fireEvent.click(within(herald).getByTestId('gov-remove-holder'));
        expect(await within(herald).findByTestId('gov-row-error')).toHaveTextContent('Only a government administrator can seat or unseat someone in an office with powers.');
    });

    it('Appoint and Remove are hidden for a gov:admin without gov:manage, and where the delegation rule refuses', async () => {
        h.perms = new Set(['gov:view', 'gov:admin']);
        await openPage('offices');
        await screen.findAllByTestId('gov-office-row');
        expect(screen.queryByTestId('gov-appoint')).toBeNull();
        expect(screen.queryByTestId('gov-remove-holder')).toBeNull();
        expect(screen.getAllByTestId('gov-edit-office').length).toBeGreaterThan(0);
        cleanup();
        h.perms = new Set(ADMIN);
        h.reads.set('gov_overview', () => {
            const s = structure();
            (s.branches[0].offices[1] as Record<string, unknown>).mayHandSeat = false;
            return overview(s);
        });
        await openPage('offices');
        const treasurer = (await screen.findAllByTestId('gov-office-row')).find((r) => r.getAttribute('data-row-id') === '12') as HTMLElement;
        expect(within(treasurer).queryByTestId('gov-appoint')).toBeNull();
        const senator = screen.getAllByTestId('gov-office-row').find((r) => r.getAttribute('data-row-id') === '21') as HTMLElement;
        expect(within(senator).getByTestId('gov-appoint')).toBeInTheDocument();
    });
});

describe('Setup', () => {
    it('one Save sends only the fields changed; a section turned off is sent as the set', async () => {
        await openPage();
        fireEvent.change(screen.getByTestId('gov-setup-name'), { target: { value: 'The Republic of the Verse' } });
        fireEvent.click(within(document.querySelector('[data-section="legislation"]') as HTMLElement).getByRole('switch'));
        fireEvent.click(screen.getByRole('button', { name: 'Save setup' }));
        await flush();
        expect(rpcCalls('gov:upsert_config')).toEqual([{ config: { name: 'The Republic of the Verse', tabs: ['overview', 'elections', 'motions', 'orders', 'constitution'] } }]);
    });

    it('says Government is on and links to Modules (no second switch); a draft waits across a tab switch', async () => {
        await openPage();
        expect(screen.getByTestId('gov-setup-switch')).toHaveTextContent('Government is on');
        expect(within(screen.getByTestId('gov-setup')).queryAllByRole('switch').length).toBe(5);
        fireEvent.change(screen.getByTestId('gov-setup-description'), { target: { value: 'Draft words' } });
        fireEvent.click(within(screen.getByTestId('gov-console-tabs')).getByRole('tab', { name: 'Offices' }));
        await screen.findByTestId('gov-offices');
        expect(within(screen.getByTestId('gov-console-tabs')).getByRole('tab', { name: /Setup/ })).toHaveTextContent('Unsaved');
        fireEvent.click(within(screen.getByTestId('gov-console-tabs')).getByRole('tab', { name: /Setup/ }));
        expect(await screen.findByTestId('gov-setup-description')).toHaveValue('Draft words');
        fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    });
});

describe('the printable constitution', () => {
    it('Print sets the document alone on a clean page', async () => {
        await openPage('constitution');
        fireEvent.click(await screen.findByTestId('constitution-print'));
        expect(h.print).toHaveBeenCalledTimes(1);
        const [name, html] = h.print.mock.calls[0] as [string, string];
        expect(name).toBe('The Republic');
        expect(html).toContain('We the crew.');
    });

    it('the print page holds the name and the text in the serif, black on white, and nothing active', () => {
        const page = constitutionPrintHtml('The <Republic>', '<p>We the crew.</p><script>alert(1)</script><img src="x" onerror="alert(2)">');
        expect(page).toContain('The &lt;Republic&gt;');
        expect(page).toContain('<p>We the crew.</p>');
        expect(page).toMatch(/serif/);
        expect(page).toContain('color: CanvasText');
        expect(page).not.toMatch(/<script|onerror/i);
    });
});


describe('Setup and the Constitution draw only an answer the bundle gave', () => {
    const holdBundle = () => {
        let release: () => void = () => undefined;
        h.refreshGovernment.mockImplementationOnce(() => new Promise<undefined>((r) => { release = () => r(undefined); }));
        return () => act(async () => { release(); await new Promise((r) => setTimeout(r, 10)); });
    };

    it('the Constitution never says "not drafted" or offers Draft while the bundle reads or after it failed', async () => {
        h.config = null;
        const release = holdBundle();
        await openPage('constitution');
        expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
        expect(screen.queryByTestId('constitution-empty')).toBeNull();
        expect(screen.queryByText(/Draft constitution/)).toBeNull();
        expect(screen.queryByText(/Couldn.t load/i)).toBeNull();
        await release();
        // Settled with nothing: a failure said as one, never an empty constitution whose Draft would write over the real one.
        expect(await screen.findByText(/Couldn.t load/i)).toBeInTheDocument();
        expect(screen.queryByTestId('constitution-empty')).toBeNull();
        expect(screen.queryByText(/Draft constitution/)).toBeNull();
        expect(screen.queryByTestId('wiki-editor-editable')).toBeNull();
        expect(rpcCalls('gov:update_constitution')).toEqual([]);
    });

    it('Setup shows a skeleton while the bundle reads, never "Couldn\'t load" before it settled', async () => {
        h.config = null;
        const release = holdBundle();
        await openPage();
        expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
        expect(screen.queryByText(/Couldn.t load/i)).toBeNull();
        expect(screen.queryByTestId('gov-setup')).toBeNull();
        await release();
        expect(await screen.findByText(/Couldn.t load/i)).toBeInTheDocument();
    });

    it('the Constitution in the console is the page column, its name not repeated, Print and Edit together', async () => {
        await openPage('constitution');
        const doc = await screen.findByTestId('constitution-document');
        expect(doc).not.toHaveTextContent('The Republic');
        expect(doc.className).not.toMatch(/mx-auto/);
        expect(screen.getByTestId('constitution-print').parentElement).toBe(screen.getByTestId('constitution-edit').parentElement);
    });
});

describe('the office form: legacy bounds, the icon, the place', () => {
    it('an office stored outside the form\'s bounds still saves a rename; a NEW value out of bounds is said in words', async () => {
        h.reads.set('gov_office&id=12', () => officeRecord(12, { maxHolders: 150, termLengthDays: 5000 }));
        await openPage('12');
        const form = await screen.findByTestId('office-form');
        expect(within(form).getByTestId('office-form-seats')).toHaveValue('150');
        fireEvent.change(within(form).getByTestId('office-form-name'), { target: { value: 'High Treasurer' } });
        fireEvent.click(screen.getByTestId('office-form-save'));
        await flush();
        expect(rpcCalls('gov:update_position')).toEqual([{ positionId: 12, updates: { name: 'High Treasurer' } }]);
        cleanup();
        h.rpc.mockClear();
        await openPage('12');
        const again = await screen.findByTestId('office-form');
        fireEvent.change(within(again).getByTestId('office-form-seats'), { target: { value: '151' } });
        fireEvent.click(screen.getByTestId('office-form-save'));
        await flush();
        expect(within(again).getByText('1 to 100 seats.')).toBeInTheDocument();
        expect(rpcCalls('gov:update_position')).toEqual([]);
    });

    it('an icon once chosen can be cleared (None sends empty)', async () => {
        h.reads.set('gov_office&id=12', () => officeRecord(12, { icon: 'fa-solid fa-coins' }));
        await openPage('12');
        const form = await screen.findByTestId('office-form');
        expect(within(form).getByText('Icon')).toBeInTheDocument();
        fireEvent.click(form.querySelector('[data-choice="none"] input') as HTMLElement);
        fireEvent.click(screen.getByTestId('office-form-save'));
        await flush();
        expect(rpcCalls('gov:update_position')).toEqual([{ positionId: 12, updates: { icon: '' } }]);
    });

    it('New office and New branch are the Offices header\'s; a new branch sends no place', async () => {
        await openPage('offices');
        await screen.findByTestId('gov-offices');
        const header = document.querySelector('[data-module-actions]') as HTMLElement;
        expect(within(header).getByTestId('gov-new-office')).toBeInTheDocument();
        fireEvent.click(within(header).getByTestId('gov-new-branch'));
        fireEvent.change(await screen.findByTestId('branch-form-name'), { target: { value: 'Judiciary' } });
        fireEvent.click(screen.getByTestId('branch-form-save'));
        await flush();
        const [call] = rpcCalls('gov:create_branch');
        expect(call.branchData).toMatchObject({ name: 'Judiciary' });
        expect(Object.keys(call.branchData as object)).not.toContain('sortOrder');
        // Not on Setup: the verbs belong to the tab they act on.
        cleanup();
        await openPage();
        expect(screen.queryByTestId('gov-new-office')).toBeNull();
    });
});

describe('Offices: moving by the arrows and opening an office', () => {
    it('an arrow click keeps the focus on that arrow in the MOVED row, so a second click moves the same office', async () => {
        await openPage('offices');
        const row = (id: string) => (screen.getAllByTestId('gov-office-row').find((r) => r.getAttribute('data-row-id') === id) as HTMLElement);
        await screen.findAllByTestId('gov-office-row');
        fireEvent.click(within(row('11')).getByRole('button', { name: 'Move President down' }));
        await flush();
        expect(document.activeElement).toBe(within(row('11')).getByRole('button', { name: 'Move President down' }));
        expect(row('11')).toHaveAttribute('data-moved');
        await settled();
        // Top level it can only move down: the focus takes the arrow that is left (the server's re-read has the new order).
        h.reads.set('gov_overview', () => {
            const st = structure();
            const ex = st.branches[0];
            ex.offices = [ex.offices[1], ex.offices[0], ex.offices[2]];
            return overview(st);
        });
        fireEvent.click(within(row('12')).getByRole('button', { name: 'Move Treasurer up' }));
        await flush();
        expect(within(row('12')).queryByRole('button', { name: 'Move Treasurer up' })).toBeNull();
        expect(document.activeElement).toBe(within(row('12')).getByRole('button', { name: 'Move Treasurer down' }));
    });

    it('an office\'s name opens its record in Government (where its by-election is called)', async () => {
        await openPage('offices');
        const president = (await screen.findAllByTestId('gov-office-row')).find((r) => r.getAttribute('data-row-id') === '11') as HTMLElement;
        fireEvent.click(within(president).getByTestId('gov-office-open'));
        expect(h.openLink).toHaveBeenCalledWith('?view=government&page=overview&office=11');
    });

    it('the order hint is a foot line, and says nothing when there is nothing to order', async () => {
        await openPage('offices');
        expect(await screen.findByTestId('gov-order-hint')).toBeInTheDocument();
        cleanup();
        h.reads.set('gov_overview', () => overview(structure({ branches: [], unbranched: [] })));
        await openPage('offices');
        await screen.findByTestId('gov-offices-empty');
        expect(screen.queryByTestId('gov-order-hint')).toBeNull();
    });
});

describe('Setup: the console\'s one save row, and the switch for one who cannot open Modules', () => {
    it('Save is always there, says nothing is unsaved until something is', async () => {
        await openPage();
        expect(screen.getByTestId('section-status')).toHaveTextContent('No changes');
        expect(screen.getByRole('button', { name: 'Save setup' })).toBeDisabled();
        fireEvent.change(screen.getByTestId('gov-setup-name'), { target: { value: 'The Verse Republic' } });
        expect(screen.getByTestId('section-status')).toHaveTextContent(/1 unsaved/);
        expect(screen.getByRole('button', { name: 'Save setup' })).not.toBeDisabled();
    });

    it('no switch here for anyone: off would take the page away with it, so Modules is the one', async () => {
        h.perms = new Set(['gov:view', 'gov:participate', 'gov:manage', 'gov:admin']);
        await openPage();
        const banner = screen.getByTestId('gov-setup-switch');
        expect(banner).toHaveTextContent('Government is on');
        // gov:admin opens Modules, so the banner's one control is its door.
        expect(within(banner).queryAllByRole('button').map((b) => b.textContent)).toEqual(['Open Modules']);
        expect(screen.queryByRole('button', { name: /Turn it off/ })).toBeNull();
        cleanup();
        h.perms = new Set(ADMIN);
        await openPage();
        expect(within(screen.getByTestId('gov-setup-switch')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Open Modules']);
        expect(rpcCalls('gov:update_feature_config')).toEqual([]);
        expect(h.confirm).not.toHaveBeenCalled();
    });
});


describe('offices that stand with no government saved', () => {
    // v15 built branches, offices and seats without ever saving a government: no config row, offices live, a holder seated.
    beforeEach(() => {
        h.reads.set('gov_overview', () => overview(structure({ government: null })));
        h.reads.set('gov_restructure_preview', () => previewOf({ founding: true, cancels: [], inFlight: [], ordersInForce: [] }));
        h.config = null;
        clearKeptDrafts();
    });

    it('the page manages them (Setup and Offices), never opening the founding flow over them', async () => {
        await openPage();
        expect(screen.queryByTestId('founding-flow')).toBeNull();
        const tabs = within(screen.getByTestId('gov-console-tabs'));
        // No government row to write a constitution to: that tab waits for the name.
        expect(tabs.getAllByRole('tab').map((t) => t.textContent?.trim())).toEqual(['Setup', 'Offices', 'Chambers']);
        expect(await screen.findByTestId('gov-setup-unnamed')).toHaveTextContent('No government name');
        expect(screen.getByTestId('gov-setup-name')).toHaveValue('');
        expect(screen.queryByText(/Couldn.t load/i)).toBeNull();
        fireEvent.click(tabs.getByRole('tab', { name: 'Offices' }));
        const rows = await screen.findAllByTestId('gov-office-row');
        expect(rows.map((r) => r.getAttribute('data-row-id'))).toContain('11');
    });

    it('Setup\'s Save names the government (only what was typed), and nothing else changes', async () => {
        await openPage();
        await screen.findByTestId('gov-setup-unnamed');
        expect(screen.getByRole('button', { name: 'Save setup' })).toBeDisabled();
        fireEvent.change(screen.getByTestId('gov-setup-name'), { target: { value: '  The Crew Council ' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save setup' }));
        await flush();
        expect(rpcCalls('gov:upsert_config')).toEqual([{ config: { name: 'The Crew Council' } }]);
        expect(rpcCalls('gov:apply_template')).toEqual([]);
    });

    it('the Constitution\'s address lands on Setup, corrected in place', async () => {
        render(<Console page="structure.government" item="constitution" />);
        await screen.findByTestId('gov-setup-unnamed');
        await waitFor(() => expect(where()).toBe('structure.government:'));
        expect(screen.queryByTestId('constitution-document')).toBeNull();
    });

    it('Restructure is a founding over them: it names each holder, says what it ends, and asks for the typed count', async () => {
        await openPage();
        fireEvent.click(screen.getByTestId('gov-console-restructure'));
        const dialog = await screen.findByRole('dialog', { name: 'Restructure government' });
        fireEvent.click(within(dialog).getByText('Single leader (elected)'));
        fireEvent.click(within(dialog).getByTestId('founding-continue'));
        const block = await within(dialog).findByTestId('restructure-offices');
        expect(block).toHaveTextContent('Replaced offices');
        expect(within(dialog).getByTestId('restructure-lead')).toHaveTextContent('Cdr Vale loses their seat.');
        expect(within(dialog).getByTestId('restructure-starts')).toHaveTextContent('2 offices abolished. History is kept.');
        expect(block).toHaveTextContent('Cdr Vale loses the seat');
        // What it creates is still said.
        expect(within(dialog).getByTestId('founding-creates')).toHaveTextContent(/[0-9]+ offices? in [0-9]+ branch/);
        const apply = within(dialog).getByTestId('founding-apply');
        expect(apply).toHaveTextContent('Create government');
        expect(apply).toBeDisabled();
        expect(within(dialog).getByText('Type 2 to confirm')).toBeInTheDocument();
        fireEvent.click(apply);
        fireEvent.change(within(dialog).getByTestId('restructure-typed'), { target: { value: '1' } });
        fireEvent.click(apply);
        await flush();
        expect(rpcCalls('gov:apply_template')).toEqual([]);
        fireEvent.change(within(dialog).getByTestId('restructure-typed'), { target: { value: '2' } });
        fireEvent.click(apply);
        await flush();
        expect(rpcCalls('gov:apply_template')).toEqual([{ templateId: 'single_leader', baseVersion: 'v1.11-12.101', adoptTabs: false }]);
    });

    it('the Government view\'s founding flow says the same over them (its "No government yet" door)', async () => {
        const { default: Wizard } = await import('../components/views/government/GovernmentSetupWizard');
        render(<NavigationProvider><Wizard founding onComplete={() => undefined} /></NavigationProvider>);
        fireEvent.click(screen.getByText('Council (elected)'));
        fireEvent.click(screen.getByTestId('founding-continue'));
        expect(await screen.findByTestId('restructure-lead')).toHaveTextContent('Cdr Vale loses their seat.');
        expect(screen.getByTestId('founding-apply')).toBeDisabled();
        fireEvent.change(screen.getByTestId('restructure-typed'), { target: { value: '2' } });
        expect(screen.getByTestId('founding-apply')).not.toBeDisabled();
    });

    it('a founding that ends nothing still asks for nothing; a vote under way refuses a founding too, before the click', async () => {
        const { default: Wizard } = await import('../components/views/government/GovernmentSetupWizard');
        h.reads.set('gov_restructure_preview', () => previewOf({ founding: true, offices: [], seatsEnding: 0, cancels: [], inFlight: [], ordersInForce: [] }));
        const a = render(<NavigationProvider><Wizard founding onComplete={() => undefined} /></NavigationProvider>);
        fireEvent.click(screen.getByText('Council (elected)'));
        fireEvent.click(screen.getByTestId('founding-continue'));
        await screen.findByTestId('founding-before');
        expect(screen.queryByTestId('restructure-offices')).toBeNull();
        expect(screen.queryByTestId('restructure-typed')).toBeNull();
        expect(screen.getByTestId('founding-apply')).not.toBeDisabled();
        a.unmount();
        h.reads.set('gov_restructure_preview', () => previewOf({ founding: true, offices: [], seatsEnding: 0, cancels: [], inFlight: [], ordersInForce: [], busy: [{ kind: 'bill', id: 9, title: 'Salvage Bill', status: 'Voting', link: '?view=government&page=bills&bill=9' }] }));
        render(<NavigationProvider><Wizard founding onComplete={() => undefined} /></NavigationProvider>);
        fireEvent.click(screen.getByText('Council (elected)'));
        fireEvent.click(screen.getByTestId('founding-continue'));
        expect(await screen.findByTestId('restructure-blocked')).toHaveTextContent('1 open vote.');
        expect(screen.queryByTestId('founding-apply')).toBeNull();
    });
});

describe('Setup says what a hidden section keeps', () => {
    it('a section turned off leaves the menu, and its records still open from a link', async () => {
        await openPage();
        const sections = screen.getByRole('region', { name: 'Visible sections' });
        expect(sections).toHaveTextContent('Direct links to their records still work.');
    });
});

describe('the print frame is sandboxed', () => {
    it('never allows scripts, forms, popups or navigation in the printed document', async () => {
        const actual = await vi.importActual<typeof import('../components/views/government/constitution/printConstitution')>('../components/views/government/constitution/printConstitution');
        actual.printConstitution('The Republic', '<p>We the crew.</p><img src="x" onerror="alert(1)">');
        const frame = document.querySelector('iframe[title="Constitution, for printing"]') as HTMLIFrameElement;
        expect(frame).not.toBeNull();
        const sandbox = (frame.getAttribute('sandbox') ?? '').split(/\s+/);
        expect(sandbox).toEqual(expect.arrayContaining(['allow-same-origin', 'allow-modals']));
        for (const banned of ['allow-scripts', 'allow-forms', 'allow-popups', 'allow-top-navigation']) expect(sandbox).not.toContain(banned);
        expect(frame.srcdoc).toContain('We the crew.');
        frame.onload = null;
        frame.remove();
    });
});

// Restructure holds the template picked; Esc and the X ask before it is dropped.
describe('restructure asks before a picked template is dropped', () => {
    it('untouched, Esc closes; a template picked, Esc asks and Keep holds the pick', async () => {
        await openPage();
        fireEvent.click(screen.getByTestId('gov-console-restructure'));
        const quiet = await screen.findByRole('dialog', { name: 'Restructure government' });
        h.confirm.mockClear();
        await act(async () => { fireEvent(quiet, new Event('cancel', { cancelable: true })); });
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Restructure government' })).toBeNull());
        expect(h.confirm).not.toHaveBeenCalled();

        fireEvent.click(screen.getByTestId('gov-console-restructure'));
        const dialog = await screen.findByRole('dialog', { name: 'Restructure government' });
        fireEvent.click(within(dialog).getByText('Single leader (elected)'));
        h.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(h.confirm.mock.calls[0][0]).toMatchObject({ title: 'Discard changes?' });
        expect(dialog).toBeInTheDocument();
    });
});

// ─── The government chamber: Chambers, each chamber's layout ─────────────────────────────────────────────

describe('Chambers: how each chamber is drawn', () => {
    it('lists the chambers (branches with an office that votes on bills), hemicycle in use, and saves a choice through the switch action', async () => {
        h.rpc.mockResolvedValue({ chamberLayouts: { 2: 'round' } });
        await openPage('chambers');
        const page = await screen.findByTestId('gov-chambers');
        // Only the Senate votes on bills: one radio per layout card, for it alone.
        expect([...page.querySelectorAll('input[type="radio"]')].map((r) => (r as HTMLInputElement).dataset.chamber)).toEqual(['2', '2', '2', '2']);
        const checked = page.querySelector('input[type="radio"]:checked') as HTMLInputElement;
        expect(checked.value).toBe('hemicycle');
        expect(page.querySelector('[data-layout-card="hemicycle"]')?.textContent).toContain('In use');
        fireEvent.click(page.querySelector('[data-layout-card="round"] input[type="radio"]') as HTMLInputElement);
        expect(screen.getByTestId('section-status').textContent).toBe('1 unsaved change');
        expect(screen.getByTestId('gov-chambers-changes').textContent).toBe('Senate: round table, was hemicycle');
        // The drawing below follows the choice before it is saved.
        expect(page.querySelector('figure[data-chamber-layout]')?.getAttribute('data-chamber-layout')).toBe('round');
        fireEvent.click(within(screen.getByTestId('gov-chambers-bar')).getByRole('button', { name: 'Save layouts' }));
        await flush();
        expect(rpcCalls('gov:update_feature_config')).toEqual([{ config: { chamberLayouts: { 2: 'round' } } }]);
        expect(h.refreshGovernment).toHaveBeenCalled();
    });

    it('a refusal is said in place and the choice stays', async () => {
        h.rpc.mockRejectedValue(refusal('Government changed while you saved. Nothing was saved. Try again.', 'GOVERNMENT_MOVED'));
        await openPage('chambers');
        const page = await screen.findByTestId('gov-chambers');
        fireEvent.click(page.querySelector('[data-layout-card="benches"] input[type="radio"]') as HTMLInputElement);
        fireEvent.click(within(screen.getByTestId('gov-chambers-bar')).getByRole('button', { name: 'Save layouts' }));
        await flush();
        expect(screen.getByTestId('section-save-failed').textContent).toContain('Government changed while you saved.');
        expect((page.querySelector('[data-layout-card="benches"] input[type="radio"]') as HTMLInputElement).checked).toBe(true);
    });

    it('is hidden from a viewer without gov:admin, and its address falls back to Setup', async () => {
        // The console's page is gov:admin's, so the page is mounted alone here, its item following the address as the
        // console passes it (a fixed item would never see its own correction land).
        h.perms = new Set(['gov:view', 'gov:participate', 'gov:manage']);
        const { default: Page } = await import('../components/views/admin/console/structure/government/GovernmentConsolePage');
        function Addressed() {
            const { consoleItem } = useNavigation();
            return <Page page="structure.government" item={consoleItem ?? null} />;
        }
        render(<NavigationProvider><Open page="structure.government" item="chambers" /><Addressed /><Probe /></NavigationProvider>);
        const tabs = within(await screen.findByTestId('gov-console-tabs'));
        await waitFor(() => expect(where()).toBe('structure.government:'));
        expect(tabs.getAllByRole('tab').map((t) => t.textContent?.trim())).toEqual(['Setup', 'Offices', 'Constitution']);
        expect(screen.queryByTestId('gov-chambers')).toBeNull();
    });
});

// Review fixes (w6-gov): Chambers is drawn from a landed read only, sends only the chambers changed, and keeps the admin's
// choice when a read lands under it.
describe('Chambers: the read under it and the save', () => {
    const twoChambers = () => structure({ branches: [
        { id: 1, name: 'Executive', branchType: 'Executive', icon: null, offices: [
            office(11, 'President', { maxHolders: 1, powers: { ...NONE, vote: true }, holders: [{ holderId: 101, person: person(21, 'Cdr Vale'), startedAt: iso(NOW - 30 * DAY), termEndsAt: null }] }),
        ] },
        { id: 2, name: 'Senate', branchType: 'Legislative', icon: null, offices: [
            office(21, 'Senator', { fillMethod: 'Elected', maxHolders: 3, termLengthDays: 120, apex: true, powers: { ...NONE, propose: true, vote: true } }),
        ] },
    ] });
    const radio = (layout: string, chamber: number) => screen.getByTestId('gov-chambers').querySelector(`[data-layout-card="${layout}"] input[data-chamber="${chamber}"]`) as HTMLInputElement;
    const save = () => fireEvent.click(within(screen.getByTestId('gov-chambers-bar')).getByRole('button', { name: 'Save layouts' }));

    it('while the government bundle reads: a skeleton, never a confident Hemicycle in use, and nothing to save', async () => {
        h.layouts = undefined;
        h.refreshGovernment.mockImplementation(() => new Promise<undefined>(() => undefined));
        h.reads.set('gov_overview', () => overview(twoChambers()));
        await openPage('chambers');
        await flush();
        expect(screen.queryByTestId('gov-chambers')).toBeNull();
        expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
        expect(rpcCalls('gov:update_feature_config')).toEqual([]);
    });

    it("a bundle read that settled without the layouts says Couldn't load, and draws no chamber", async () => {
        h.layouts = undefined;
        h.reads.set('gov_overview', () => overview(twoChambers()));
        await openPage('chambers');
        await flush();
        expect(screen.queryByTestId('gov-chambers')).toBeNull();
        expect(document.querySelector('[data-console-unavailable]')).not.toBeNull();
    });

    it("sends only the chamber changed: another chamber's stored layout is never sent back", async () => {
        h.layouts = { 1: 'round', 2: 'benches' };
        h.reads.set('gov_overview', () => overview(twoChambers()));
        await openPage('chambers');
        await screen.findByTestId('gov-chambers');
        expect(radio('round', 1).checked).toBe(true);
        expect(radio('benches', 2).checked).toBe(true);
        fireEvent.click(radio('horseshoe', 1));
        expect(screen.getByTestId('gov-chambers-changes').textContent).toBe('Executive: horseshoe, was round table');
        save();
        await flush();
        expect(rpcCalls('gov:update_feature_config')).toEqual([{ config: { chamberLayouts: { 1: 'horseshoe' } } }]);
    });

    it('a save that lands and is read back says Saved', async () => {
        h.layouts = { 2: 'benches' };
        h.reads.set('gov_overview', () => overview(twoChambers()));
        h.rpc.mockImplementation(async (action) => { if (action !== 'gov:update_feature_config') return undefined; h.layouts = { 1: 'round', 2: 'benches' }; return { chamberLayouts: h.layouts }; });
        await openPage('chambers');
        await screen.findByTestId('gov-chambers');
        fireEvent.click(radio('round', 1));
        save();
        await flush();
        await flush();
        expect(screen.getByTestId('section-status').textContent).toBe('Saved.');
        expect(radio('round', 1).checked).toBe(true);
        expect(screen.getByTestId('gov-chambers').querySelector('[data-layout-card="round"]')?.textContent).toContain('In use');
    });

    it("a read that lands mid-edit keeps the admin's other choice, still unsaved", async () => {
        h.layouts = { 2: 'benches' };
        h.reads.set('gov_overview', () => overview(twoChambers()));
        let land: () => void = () => undefined;
        h.rpc.mockImplementation(() => new Promise((resolve) => { land = () => { h.layouts = { 2: 'round' }; resolve({ chamberLayouts: h.layouts }); }; }));
        await openPage('chambers');
        await screen.findByTestId('gov-chambers');
        fireEvent.click(radio('round', 2));
        save();
        // While the Senate's save is out, the Executive is chosen too; then the save lands and the bundle is read again.
        fireEvent.click(radio('horseshoe', 1));
        await act(async () => { land(); });
        await flush();
        await flush();
        expect(radio('horseshoe', 1).checked).toBe(true);
        expect(radio('round', 2).checked).toBe(true);
        expect(screen.getByTestId('gov-chambers-changes').textContent).toBe('Executive: horseshoe, was hemicycle');
    });

    // Verify fixes (w6-gov): a choice the server holds is no longer the admin's own, so a later read moves its radio.
    it("once the server holds a saved choice, another admin's later save lands as the server's: no change line, nothing to save", async () => {
        h.layouts = { 2: 'benches' };
        h.reads.set('gov_overview', () => overview(twoChambers()));
        h.rpc.mockImplementation(async (action) => { if (action !== 'gov:update_feature_config') return undefined; h.layouts = { 2: 'round' }; return { chamberLayouts: h.layouts }; });
        const view = render(<Console page="structure.government" item="chambers" />);
        await screen.findByTestId('gov-chambers');
        fireEvent.click(radio('round', 2));
        save();
        await flush();
        await flush();
        expect(screen.getByTestId('section-status').textContent).toBe('Saved.');
        expect(radio('round', 2).checked).toBe(true);
        // Another admin saves the Senate facing benches; this tab's government bundle is read again and lands it.
        h.layouts = { 2: 'benches' };
        view.rerender(<Console page="structure.government" item="chambers" />);
        await flush();
        expect(radio('benches', 2).checked).toBe(true);
        expect(radio('round', 2).checked).toBe(false);
        expect(screen.getByTestId('gov-chambers').querySelector('[data-layout-card="benches"]')?.textContent).toContain('In use');
        expect(screen.queryByTestId('gov-chambers-changes')).toBeNull();
        expect(screen.getByTestId('section-status').textContent).not.toMatch(/unsaved/);
        expect(within(screen.getByTestId('gov-chambers-bar')).getByRole('button', { name: 'Save layouts' })).toBeDisabled();
    });

    it("As drawn, coloured by office: every seat in both chambers wears its own key row's swatch", async () => {
        const { MOTION_ATTR } = await import('../lib/motion');
        const tokenOf = (cls: string | null | undefined, prefix: 'fill' | 'bg') => (cls ?? '').split(/\s+/).find((c) => c.startsWith(`${prefix}-`))?.slice(prefix.length + 1);
        const held = (holderId: number, id: number, name: string) => ({ holderId, person: person(id, name), startedAt: iso(NOW - 9 * DAY), termEndsAt: null });
        h.reads.set('gov_overview', () => overview(structure({ branches: [
            { id: 1, name: 'Executive', branchType: 'Executive', icon: null, offices: [
                office(11, 'President', { maxHolders: 1, powers: { ...NONE, vote: true }, holders: [held(101, 21, 'Cdr Vale')] }),
            ] },
            { id: 2, name: 'Senate', branchType: 'Legislative', icon: null, offices: [
                office(21, 'Senator', { fillMethod: 'Elected', maxHolders: 3, termLengthDays: 120, apex: true, powers: { ...NONE, propose: true, vote: true },
                    holders: [held(201, 31, 'Sen Ames'), held(202, 32, 'Sen Roe')] }),
            ] },
        ] })));
        document.documentElement.setAttribute(MOTION_ATTR, 'reduce');
        try {
            await openPage('chambers');
            await screen.findByTestId('gov-chambers');
            fireEvent.click(screen.getByRole('radio', { name: 'Office' }));
            const key = screen.getByTestId('gov-chambers-key');
            for (const chamber of ['gov-chambers-drawn-1', 'gov-chambers-drawn-2']) {
                const seats = [...screen.getByTestId(chamber).querySelectorAll('[data-seat^="office:"]')];
                expect(seats.length).toBeGreaterThan(0);
                for (const g of seats) {
                    const officeKey = g.getAttribute('data-seat');
                    const fill = tokenOf(g.querySelector('circle')?.getAttribute('class'), 'fill');
                    expect(fill, `${chamber} ${officeKey}`).toBe(tokenOf(key.querySelector(`[data-key="${officeKey}"] [data-swatch]`)?.getAttribute('class'), 'bg'));
                }
            }
            // The Senate's one office is not drawn in the Executive's first colour.
            const senator = tokenOf(screen.getByTestId('gov-chambers-drawn-2').querySelector('[data-seat="office:Senator"] circle')?.getAttribute('class'), 'fill');
            const president = tokenOf(screen.getByTestId('gov-chambers-drawn-1').querySelector('[data-seat="office:President"] circle')?.getAttribute('class'), 'fill');
            expect(senator).not.toBe(president);
        } finally {
            document.documentElement.removeAttribute(MOTION_ATTR);
        }
    });
});
