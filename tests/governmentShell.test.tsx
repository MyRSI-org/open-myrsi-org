import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, act, waitFor, cleanup } from '@testing-library/react';
import { permissionSatisfied } from '../lib/permissionImplications';

// =============================================================================
// Government on the kit ModuleHeader (it left TAB_MODULE_NAV). lib/moduleNav.ts GOVERNMENT_NAV is the one list: six
// sections, Legislation's two pages, Orders' three (My drafts an issuer's: a live seat that can issue orders, from the
// government bundle, never user.role); a government's stored section set hides the others; a Client gets none of it, by
// the Client ROLE ID. The shell (GovernmentView) draws the header, the page tabs and the record pages, mounts the v15
// bodies at the new addresses and corrects what this viewer cannot open in place.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    client: false,
    enabled: true,
    config: { id: 'g1', name: 'The Assembly', governmentType: 'westminster' } as Record<string, unknown> | null,
    positions: [] as unknown[],
    holders: [] as unknown[],
    elections: [] as unknown[],
    floor: { elections: null as number | null, bills: null as number | null, motions: null as number | null },
    // A bill, a motion and an order read their own strict record; ONE 404 for the ids here (`<testId>:<id>`).
    goneRecords: new Set<string>(),
    fetching: {} as Record<string, boolean>,
    toast: vi.fn(),
    canCreate: false,
    refresh: vi.fn((): Promise<void> => Promise.resolve()),
    // An election's record page reads its own strict record; the mock answers its title, or the ONE 404.
    electionTitles: {} as Record<number, string>,
    goneElections: new Set<number>(),
    // An office's record page reads its own strict record too; the mock answers its name, or the ONE 404.
    officeNames: {} as Record<number, string>,
    goneOffices: new Set<number>(),
    // The bundle's per-viewer Justice keys.
    justice: { involvedOpen: null as boolean | null, mayRefer: null as boolean | null },
    // What the Orders list hands up from its first page (null.
    orderCounts: null as unknown,
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Ada', role: 'Member', roleId: h.client ? 1 : 2 }, hasPermission: (p: string) => permissionSatisfied([...h.perms], p) }),
}));
// The page's Syncing flag is its own read (contexts/useIsFetching), apart from useData().
vi.mock('../contexts/useIsFetching', () => ({ useIsFetching: (subset: string) => h.fetching[subset] === true }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {}, clientRoleId: 1 }, rpcAction: async () => null }) }));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({
        governmentsFeatureConfig: { enabled: h.enabled },
        governmentConfig: h.config,
        governmentBranches: [],
        governmentPositions: h.positions,
        governmentPositionHolders: h.holders,
        governmentElections: h.elections,
        governmentFloor: h.floor,
        governmentJustice: h.justice,
        refreshGovernment: h.refresh,
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: async () => true }) }));
vi.mock('../services/apiService', () => ({ default: {} }));

// The bodies are mounted as they are; here each says what it was handed. The Overview opens records by target.
vi.mock('../components/views/government/GovernmentOverview', () => ({
    default: ({ onOpen }: { onOpen: (t: { page: string; record: { kind: string; id: string } | null }) => void }) => (
        <div data-testid="body-overview">
            <button type="button" onClick={() => onOpen({ page: 'elections', record: { kind: 'election', id: '12' } })}>open-12</button>
            <button type="button" onClick={() => onOpen({ page: 'overview', record: { kind: 'office', id: '9' } })}>open-office-9</button>
        </div>
    ),
}));
vi.mock('../components/views/government/office/OfficeRecordPage', async () => {
    const { PageBar } = await vi.importActual<typeof import('../components/shared/ui')>('../components/shared/ui');
    function OfficeRecordPage({ officeId, crumbs, onGone }: { officeId: number; crumbs: Array<{ label: string; onClick?: () => void }>; onGone: () => void }) {
        React.useEffect(() => { if (h.goneOffices.has(officeId)) onGone(); }, [officeId, onGone]);
        return (
            <div data-testid="government-view">
                <PageBar crumbs={[...crumbs, { label: h.officeNames[officeId] ?? 'Office' }]} />
                <div data-testid="body-office" data-id={officeId} />
            </div>
        );
    }
    return { default: OfficeRecordPage };
});
// The list bodies take the shell's props: embedded (no title row of their own), the verb's gate and its dialog.
type ShellProps = {
    embedded?: boolean; createOpen?: boolean; onCreateClose?: () => void; onCanCreate?: (can: boolean) => void;
    onViewElection?: unknown;
};
function ShellBody({ id, embedded, createOpen, onCreateClose, onCanCreate, onViewElection, ...data }: ShellProps & { id: string } & Record<string, unknown>) {
    React.useEffect(() => { onCanCreate?.(h.canCreate); }, [onCanCreate]);
    void onViewElection;
    return (
        <div data-testid={id} data-embedded={String(!!embedded)} data-create={String(!!createOpen)} {...data}>
            <button type="button" onClick={() => onCreateClose?.()}>{`close-${id}`}</button>
        </div>
    );
}
vi.mock('../components/views/government/ElectionsTab', () => ({ default: (p: ShellProps) => <ShellBody id="body-elections" {...p} /> }));
vi.mock('../components/views/government/elections/ElectionRecordPage', async () => {
    const { PageBar } = await vi.importActual<typeof import('../components/shared/ui')>('../components/shared/ui');
    function ElectionRecordPage({ electionId, crumbs, onGone, onOpenElection }: {
        electionId: number; crumbs: Array<{ label: string; onClick?: () => void }>; onGone: () => void; onOpenElection: (id: number) => void;
    }) {
            React.useEffect(() => { if (h.goneElections.has(electionId)) onGone(); }, [electionId, onGone]);
            return (
                <div data-testid="government-view">
                    <PageBar crumbs={[...crumbs, { label: h.electionTitles[electionId] ?? 'Election' }]} />
                    <div data-testid="body-election" data-id={electionId}><button type="button" onClick={() => onOpenElection(77)}>open-77</button></div>
                </div>
            );
    }
    return { default: ElectionRecordPage };
});
vi.mock('../components/views/government/LegislationTab', () => ({
    default: ({ scope, onViewLegislation: _v, ...p }: ShellProps & { scope?: string; onViewLegislation?: unknown }) => <ShellBody id="body-legislation" data-scope={scope ?? 'bills'} {...p} />,
}));
// A bill, a motion and an order are record pages that read their own strict record; the mock answers ONE 404 for the ids
// in h.goneRecords.
async function recordPage(testId: string, idProp: string) {
    const { PageBar } = await vi.importActual<typeof import('../components/shared/ui')>('../components/shared/ui');
    return function RecordPage(props: Record<string, unknown> & { crumbs: Array<{ label: string; onClick?: () => void }>; onGone: () => void; editing?: boolean; onEdit?: (open: boolean) => void }) {
        const id = String(props[idProp]);
        React.useEffect(() => { if (h.goneRecords.has(`${testId}:${id}`)) props.onGone(); }, [id, props]);
        return (
            <div data-testid="government-view">
                <PageBar crumbs={[...props.crumbs, { label: `Record ${id}` }]} />
                <div data-testid={testId} data-id={id} data-editing={String(!!props.editing)} />
                {props.onEdit && <><button type="button" onClick={() => props.onEdit?.(true)}>edit-on</button><button type="button" onClick={() => props.onEdit?.(false)}>edit-off</button></>}
            </div>
        );
    };
}
vi.mock('../components/views/government/legislation/BillRecordPage', async () => ({ default: await recordPage('body-bill', 'billId') }));
vi.mock('../components/views/government/motions/MotionRecordPage', async () => ({ default: await recordPage('body-motion', 'motionId') }));
vi.mock('../components/views/government/orders/OrderRecordPage', async () => ({ default: await recordPage('body-order', 'orderId') }));
vi.mock('../components/views/government/MotionsTab', () => ({
    default: ({ onViewMotion, ...p }: ShellProps & { onViewMotion?: (m: { id: number }) => void }) => (
        <><ShellBody id="body-motions" {...p} /><button type="button" onClick={() => onViewMotion?.({ id: 4 })}>open-motion-4</button></>
    ),
}));
vi.mock('../components/views/government/OrdersTab', () => ({
    default: function OrdersStub({ filter, onOpenOrder, createOpen, onCounts }: { filter?: string; onOpenOrder?: (id: string | null) => void; createOpen?: boolean; onCounts?: (c: never) => void }) {
        React.useEffect(() => { onCounts?.(h.orderCounts as never); }, [onCounts]);
        return <div data-testid="body-orders" data-filter={filter} data-create={String(!!createOpen)}><button type="button" onClick={() => onOpenOrder?.('0b6c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e')}>open-order</button></div>;
    },
}));
vi.mock('../components/views/government/ConstitutionTab', () => ({ default: () => <div data-testid="body-constitution" /> }));
// Justice's pages and records (their reads and states are tests/justiceCaseOnlyFrame.test.tsx's); here, where they mount.
vi.mock('../components/views/government/justice/JusticeLists', () => ({
    CasesPage: ({ onOpenCase }: { onOpenCase: (id: string) => void }) => <div data-testid="body-cases"><button type="button" onClick={() => onOpenCase('6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293')}>open-case</button></div>,
    JudgmentsPage: () => <div data-testid="body-judgments" />,
}));
vi.mock('../components/views/government/justice/JusticeRecords', async () => {
    const { PageBar } = await vi.importActual<typeof import('../components/shared/ui')>('../components/shared/ui');
    const page = (testId: string) => function JusticeRecord({ id, crumbs, onGone, judging, onJudge }: { id: string; crumbs: Array<{ label: string; onClick?: () => void }>; onGone?: () => void; judging?: boolean; onJudge?: (open: boolean) => void }) {
        React.useEffect(() => { if (h.goneRecords.has(`${testId}:${id}`)) onGone?.(); }, [id, onGone]);
        return (
            <div data-testid="government-view">
                <PageBar crumbs={[...crumbs, { label: `Record ${id}` }]} />
                <div data-testid={testId} data-id={id} data-has-gone={String(!!onGone)} data-judging={String(!!judging)} />
                {onJudge && <><button type="button" onClick={() => onJudge(true)}>judge-on</button><button type="button" onClick={() => onJudge(false)}>judge-off</button></>}
            </div>
        );
    };
    return { CaseRecordPage: page('body-case'), JudgmentRecordPage: page('body-judgment') };
});
// Cases and the case record have files of their own; the shell mounts the same stand-ins.
vi.mock('../components/views/government/justice/CasesPage', async () => ({
    CasesPage: (await import('../components/views/government/justice/JusticeLists') as unknown as { CasesPage: unknown }).CasesPage,
}));
vi.mock('../components/views/government/justice/CaseRecordPage', async () => ({
    default: (await import('../components/views/government/justice/JusticeRecords') as unknown as { CaseRecordPage: unknown }).CaseRecordPage,
}));
// Refer a case (its steps, the forecast, the attestation are tests/referCaseDialog.test.tsx's); here, that it opens.
vi.mock('../components/views/government/justice/ReferCaseDialog', () => ({
    default: ({ onClose }: { onClose: () => void }) => <div data-testid="refer-dialog"><button type="button" onClick={onClose}>close-refer</button></div>,
}));
// The flow itself (its dialog frame, the kit Modal, its commit band in the footer) is tests/govConsolePage.test.tsx's; here, how
// the view opens it.
vi.mock('../components/views/government/GovernmentSetupWizard', () => ({
    default: (p: { frame?: string; founding?: boolean; onCancel?: () => void; crumbs?: ReadonlyArray<{ label: string; onClick?: () => void }> }) => (
        <div data-testid="setup-wizard" data-frame={p.frame ?? 'page'} data-founding={String(p.founding ?? true)} data-crumbs={(p.crumbs ?? []).map((c) => c.label).join('/')}>
            {p.onCancel && <button type="button" onClick={p.onCancel}>Cancel the restructure</button>}
        </div>
    ),
}));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import { SearchProvider } from '../contexts/SearchContext';
import JumpTo from '../components/layout/JumpTo';
import { preloadJumpToCode } from '../components/layout/jumpToCode';
import GovernmentView from '../components/views/government/GovernmentView';
import { GOVERNMENT_NAV, GOVERNMENT_SECTION_KEYS, JUSTICE_REFER_BUILT, MODULE_NAV, TAB_MODULE_NAV, governmentTabsOf, moduleJumpRows, visibleSections } from '../lib/moduleNav';
import { GOVERNMENT_PAGES, type GovernmentForm, type GovernmentPage, type GovernmentRecord } from '../lib/addressable';
import type { ViewGateContext } from '../lib/viewGates';
import { isOrderIssuer, resolveGovernmentAddress, resolveGovernmentPage, withEverySection } from '../components/views/government/shell/governmentPages';
// The palette is code of its own: here, as a first ⌘K leaves it.
await preloadJumpToCode();

const ctxOf = (perms: string[], extra: Partial<ViewGateContext> = {}): ViewGateContext => ({
    hasPermission: (p) => permissionSatisfied(perms, p), isClient: false, features: {}, governmentsEnabled: true, ...extra,
});
const keys = (ctx: ViewGateContext) => visibleSections(GOVERNMENT_NAV, ctx).map((s) => s.key);
const pagesOf = (ctx: ViewGateContext, section: string) => visibleSections(GOVERNMENT_NAV, ctx).find((s) => s.key === section)?.pages.map((p) => p.label) ?? [];
const NOW = Date.parse('2026-10-07T12:00:00Z');

beforeEach(() => {
    h.perms = new Set(['gov:view']);
    h.client = false;
    h.enabled = true;
    h.config = { id: 'g1', name: 'The Assembly', governmentType: 'westminster' };
    h.positions = [];
    h.holders = [];
    h.elections = [];
    h.floor = { elections: null, bills: null, motions: null };
    h.goneRecords = new Set();
    h.fetching = {};
    h.toast.mockReset();
    h.canCreate = false;
    h.refresh = vi.fn((): Promise<void> => Promise.resolve());
    h.electionTitles = {};
    h.goneElections = new Set();
    h.officeNames = {};
    h.goneOffices = new Set();
    h.justice = { involvedOpen: null, mayRefer: null };
    h.orderCounts = null;
    Reflect.deleteProperty(document as unknown as { startViewTransition?: unknown }, 'startViewTransition');
});

describe('lib/moduleNav.ts GOVERNMENT_NAV', () => {
    it('Government left the tab modules for the module bar: one entry, in MODULE_NAV only', () => {
        expect(MODULE_NAV.government).toBe(GOVERNMENT_NAV);
        expect(Object.keys(TAB_MODULE_NAV)).not.toContain('government');
    });

    it('six sections in order for any gov:view holder; Legislation has Bills and the Statute book; Orders In force and All orders', () => {
        const member = ctxOf(['gov:view']);
        expect(keys(member)).toEqual(['overview', 'elections', 'legislation', 'motions', 'orders', 'constitution']);
        expect(pagesOf(member, 'legislation')).toEqual(['Bills', 'Statute book']);
        expect(pagesOf(member, 'orders')).toEqual(['In force', 'All orders']);
    });

    it('My drafts is an issuer\'s page, and the issuer fact is never a permission: gov:admin alone does not bring it', () => {
        expect(pagesOf(ctxOf(['gov:view'], { government: { issuer: true } }), 'orders')).toEqual(['In force', 'All orders', 'My drafts']);
        expect(pagesOf(ctxOf(['gov:view', 'gov:admin', 'gov:manage']), 'orders')).toEqual(['In force', 'All orders']);
    });

    it('a stored section set hides the sections it leaves out: hidden, never greyed', () => {
        expect(keys(ctxOf(['gov:view'], { government: { tabs: ['overview', 'motions'] } }))).toEqual(['overview', 'motions']);
        // No set, an empty set or one naming nothing known: all six (a member is never left with no section).
        for (const tabs of [null, [], ['justice', 'nonsense']]) {
            expect(keys(ctxOf(['gov:view'], { government: { tabs } })), JSON.stringify(tabs)).toHaveLength(6);
        }
    });

    it('governmentTabsOf keeps the known keys in the module\'s order, once each', () => {
        expect(governmentTabsOf(['orders', 'overview', 'orders', 'x'])).toEqual(['overview', 'orders']);
        expect(governmentTabsOf('overview')).toBeNull();
        expect(governmentTabsOf(undefined)).toBeNull();
    });

    it('never a Client (by the Client ROLE ID, whatever it holds), never without gov:view, never with the module off', () => {
        const all = ['gov:view', 'gov:admin', 'gov:manage', 'gov:participate'];
        expect(keys(ctxOf(all, { isClient: true, government: { issuer: true } }))).toEqual([]);
        expect(keys(ctxOf(['gov:participate']))).toEqual([]);
        expect(keys(ctxOf(all, { governmentsEnabled: false }))).toEqual([]);
        expect(moduleJumpRows(ctxOf(all, { isClient: true })).filter((r) => r.module === 'Government')).toEqual([]);
    });

    it('nothing is lost: every Government page is a page of a section', () => {
        const reached = new Set(GOVERNMENT_NAV.sections.flatMap((s) => s.pages).map((p) => ('government' in p.address ? p.address.government : null)));
        for (const page of GOVERNMENT_PAGES) expect(reached.has(page), page).toBe(true);
    });

    it('⌘K lists each visible section by its word, and leaves out a hidden one', () => {
        const rows = moduleJumpRows(ctxOf(['gov:view'])).filter((r) => r.module === 'Government');
        expect(rows.map((r) => r.label)).toEqual(['Overview', 'Elections', 'Legislation', 'Motions', 'Orders', 'Constitution']);
        expect(rows.find((r) => r.label === 'Legislation')?.address).toEqual({ view: 'government', government: 'bills' });
        const hidden = moduleJumpRows(ctxOf(['gov:view'], { government: { tabs: ['overview'] } })).filter((r) => r.module === 'Government');
        expect(hidden.map((r) => r.label)).toEqual(['Overview']);
    });
});

describe('who is an issuer', () => {
    const OFFICES = [{ id: 1, canIssueOrders: true }, { id: 2, canIssueOrders: false }];
    it('a live seat in an office that can issue orders', () => {
        expect(isOrderIssuer(5, OFFICES, [{ userId: 5, positionId: 1 }], NOW)).toBe(true);
        expect(isOrderIssuer(5, OFFICES, [{ userId: 5, positionId: 1, termEndsAt: '2026-12-01T00:00:00Z' }], NOW)).toBe(true);
    });
    it('not an ended seat, a seat past its term, an office that cannot issue, someone else\'s seat, or nobody', () => {
        expect(isOrderIssuer(5, OFFICES, [{ userId: 5, positionId: 1, endedAt: '2026-10-01T00:00:00Z' }], NOW)).toBe(false);
        expect(isOrderIssuer(5, OFFICES, [{ userId: 5, positionId: 1, termEndsAt: '2026-10-01T00:00:00Z' }], NOW)).toBe(false);
        expect(isOrderIssuer(5, OFFICES, [{ userId: 5, positionId: 2 }], NOW)).toBe(false);
        expect(isOrderIssuer(5, OFFICES, [{ userId: 6, positionId: 1 }], NOW)).toBe(false);
        expect(isOrderIssuer(null, OFFICES, [{ userId: 5, positionId: 1 }], NOW)).toBe(false);
    });
    it('where an address lands: its page, else its section\'s first page, else the first section', () => {
        const member = visibleSections(GOVERNMENT_NAV, ctxOf(['gov:view']));
        expect(resolveGovernmentPage(member, 'statute')?.page.label).toBe('Statute book');
        expect(resolveGovernmentPage(member, 'my-drafts')?.page.label).toBe('In force');
        const two = visibleSections(GOVERNMENT_NAV, ctxOf(['gov:view'], { government: { tabs: ['motions', 'constitution'] } }));
        expect(resolveGovernmentPage(two, 'bills')?.page.label).toBe('Motions');
    });
    it('a record lands on its own page over every section the viewer may open, the stored set notwithstanding', () => {
        const ctx = ctxOf(['gov:view'], { government: { tabs: ['overview', 'legislation', 'motions', 'orders', 'constitution'] } });
        const menu = visibleSections(GOVERNMENT_NAV, ctx);
        const reachable = visibleSections(GOVERNMENT_NAV, withEverySection(ctx));
        expect(menu.map((s) => s.key)).not.toContain('elections');
        expect(resolveGovernmentAddress(menu, reachable, 'elections', { kind: 'election' })?.page.label).toBe('Elections');
        // No record: the page alone still lands where the menu shows.
        expect(resolveGovernmentAddress(menu, reachable, 'elections', null)?.page.label).toBe('Overview');
        // The viewer's own gates still hold: a Client, or a page that is not theirs (My drafts), is never reached this way.
        expect(resolveGovernmentAddress(menu, reachable, 'my-drafts', { kind: 'order' })?.page.label).toBe('In force');
        const client = ctxOf(['gov:view'], { isClient: true });
        expect(visibleSections(GOVERNMENT_NAV, withEverySection(client))).toEqual([]);
    });
});

// ---------------------------------------------------------------------------------------------------------------------
// The shell
// ---------------------------------------------------------------------------------------------------------------------
function Probe() {
    const nav = useNavigation();
    const rec = nav.govRecord ? `${nav.govRecord.kind}=${nav.govRecord.id}` : '';
    return <><span data-testid="where">{`${nav.activeView}|${nav.govPage}|${rec}`}</span><span data-testid="form">{nav.govForm ?? ''}</span></>;
}
function Go({ page, record, form }: { page: GovernmentPage; record?: GovernmentRecord | null; form?: GovernmentForm | null }) {
    const nav = useNavigation();
    return <button type="button" onClick={() => nav.openGovernment(page, record ?? null, null, form ?? null)}>{`go-${page}-${record?.kind ?? ''}`}</button>;
}
function mount(page: GovernmentPage = 'overview', record: GovernmentRecord | null = null, form: GovernmentForm | null = null) {
    const utils = render(
        <NavigationProvider>
            <Go page={page} record={record} form={form} />
            <Probe />
            <GovernmentView />
        </NavigationProvider>,
    );
    act(() => { screen.getByText(`go-${page}-${record?.kind ?? ''}`).click(); });
    return utils;
}
const where = () => screen.getByTestId('where').textContent;
const formNow = () => screen.getByTestId('form').textContent;
const sectionLinks = () => within(document.querySelector('[data-module-sections]') as HTMLElement).getAllByRole('link').map((a) => a.textContent?.replace(/\d+$/, '').trim());
const pageTabs = () => screen.queryAllByRole('tab').map((t) => t.textContent?.replace(/\d+$/, '').trim());

describe('the shell', () => {
    it('opens on the kit ModuleHeader: "Government" the h1, the six sections as links to their addresses', () => {
        mount();
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Government');
        expect(sectionLinks()).toEqual(['Overview', 'Elections', 'Legislation', 'Motions', 'Orders', 'Constitution']);
        const legislation = within(document.querySelector('[data-module-sections]') as HTMLElement).getByRole('link', { name: /Legislation/ });
        expect(legislation.getAttribute('href')).toBe('/?view=government&page=bills');
        expect(screen.getByTestId('body-overview')).toBeInTheDocument();
    });

    it('a section opens its first page; Legislation draws its two pages as page tabs and the Statute book mounts the list in its scope', () => {
        mount();
        fireEvent.click(within(document.querySelector('[data-module-sections]') as HTMLElement).getByRole('link', { name: /Legislation/ }));
        expect(where()).toBe('government|bills|');
        expect(pageTabs()).toEqual(['Bills', 'Statute book']);
        expect(screen.getByTestId('body-legislation')).toHaveAttribute('data-scope', 'bills');
        fireEvent.click(screen.getByRole('tab', { name: 'Statute book' }));
        expect(where()).toBe('government|statute|');
        expect(screen.getByTestId('body-legislation')).toHaveAttribute('data-scope', 'statute');
    });

    it('Orders: In force and All orders for a member; My drafts too for an issuer; each page hands the list its filter', () => {
        mount('orders');
        expect(pageTabs()).toEqual(['In force', 'All orders']);
        expect(screen.getByTestId('body-orders')).toHaveAttribute('data-filter', 'active');
        fireEvent.click(screen.getByRole('tab', { name: 'All orders' }));
        expect(screen.getByTestId('body-orders')).toHaveAttribute('data-filter', 'all');
    });

    it('The Orders page tabs carry the exact counts of the list; a count it could not read draws none, never a 0', async () => {
        h.positions = [{ id: 3, canIssueOrders: true }];
        h.holders = [{ id: 1, userId: 5, positionId: 3, startedAt: '2026-01-01T00:00:00Z' }];
        h.orderCounts = { scopes: { in_force: 7, all: 12, mine: null }, inForce: 7, revokedThisYear: 3 };
        mount('orders');
        const count = (name: string) => screen.getByRole('tab', { name: new RegExp(`^${name}`) }).querySelector('[data-tab-count]')?.textContent ?? null;
        await waitFor(() => expect(count('In force')).toBe('7'));
        expect(count('All orders')).toBe('12');
        expect(count('My drafts')).toBeNull();
        // Legislation's page tabs carry none.
        fireEvent.click(within(document.querySelector('[data-module-sections]') as HTMLElement).getByRole('link', { name: /Legislation/ }));
        expect(screen.getByRole('tab', { name: 'Bills' }).querySelector('[data-tab-count]')).toBeNull();
    });

    it('an issuer (a live seat that can issue orders) gets My drafts, which shows their drafts', () => {
        h.positions = [{ id: 3, canIssueOrders: true }];
        h.holders = [{ id: 1, userId: 5, positionId: 3, startedAt: '2026-01-01T00:00:00Z' }];
        mount('my-drafts');
        expect(pageTabs()).toEqual(['In force', 'All orders', 'My drafts']);
        expect(where()).toBe('government|my-drafts|');
        expect(screen.getByTestId('body-orders')).toHaveAttribute('data-filter', 'drafts');
    });

    it('My drafts for someone who is not an issuer lands on In force, corrected in place', async () => {
        mount('my-drafts');
        await waitFor(() => expect(where()).toBe('government|orders|'));
        expect(pageTabs()).toEqual(['In force', 'All orders']);
    });

    it('a stored section set hides the other sections, and a page in a hidden section lands on the first shown', async () => {
        h.config = { id: 'g1', name: 'The Assembly', governmentType: 'westminster', tabs: ['overview', 'motions'] };
        mount('bills');
        await waitFor(() => expect(where()).toBe('government|overview|'));
        expect(sectionLinks()).toEqual(['Overview', 'Motions']);
    });

    it('a record opens on its page whatever the stored set shows (an owed vote, a count to certify); its hidden list is named, never opened', async () => {
        h.config = { id: 'g1', name: 'The Assembly', governmentType: 'westminster', tabs: ['overview', 'motions'] };
        const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
        const crumbs = () => within(screen.getByRole('navigation', { name: 'Breadcrumb' }));
        // The bell's "Voting is open" and the officer's Certify both open the election by its address.
        const a = mount('elections', { kind: 'election', id: '12' });
        await settle();
        expect(where()).toBe('government|elections|election=12');
        expect(screen.getByTestId('body-election')).toHaveAttribute('data-id', '12');
        expect(crumbs().getByText('Elections')).toBeInTheDocument();
        expect(crumbs().queryByRole('button', { name: 'Elections' })).toBeNull();
        a.unmount();
        // A bill vote has no clock: its owed rows would stay open for ever if Legislation's records could not be opened.
        const b2 = mount('bills', { kind: 'bill', id: '9' });
        await settle();
        expect(where()).toBe('government|bills|bill=9');
        expect(screen.getByTestId('body-bill')).toHaveAttribute('data-id', '9');
        expect(crumbs().queryByRole('button', { name: 'Bills' })).toBeNull();
        b2.unmount();
        const c = mount('all-orders', { kind: 'order', id: '0b6c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e' });
        await settle();
        expect(where()).toBe('government|all-orders|order=0b6c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e');
        expect(screen.getByTestId('body-order')).toBeInTheDocument();
        c.unmount();
        // A shown section's record keeps its way back to the list.
        const d = mount('motions', { kind: 'motion', id: '4' });
        await settle();
        expect(where()).toBe('government|motions|motion=4');
        fireEvent.click(crumbs().getByRole('button', { name: 'Motions' }));
        expect(where()).toBe('government|motions|');
        d.unmount();
        // The page alone, with no record, still lands where the stored set shows.
        mount('elections');
        await waitFor(() => expect(where()).toBe('government|overview|'));
        expect(sectionLinks()).toEqual(['Overview', 'Motions']);
    });

    it('a record still opens only on the viewer\'s own gates: My drafts is an issuer\'s whatever the stored set shows', async () => {
        h.config = { id: 'g1', name: 'The Assembly', governmentType: 'westminster', tabs: ['overview'] };
        mount('my-drafts', { kind: 'order', id: '0b6c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e' });
        await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
        // Not an issuer: My drafts is not theirs, so the order opens on a page that is (In force), never on My drafts.
        expect(where()).toBe('government|orders|order=0b6c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e');
        expect(screen.getByTestId('body-order')).toBeInTheDocument();
    });

    it('a Client never sees Government, whatever it holds', () => {
        h.client = true;
        h.perms = new Set(['gov:view', 'gov:admin']);
        mount('bills');
        expect(screen.getByTestId('government-refused')).toHaveTextContent("You can't open Government.");
        expect(document.querySelector('[data-module-sections]')).toBeNull();
        expect(screen.queryByTestId('body-legislation')).toBeNull();
    });

    it('an election is a record page of its own: its own read, crumbs only, the way back to its list, never the bundle', () => {
        // The bundle does not hold election 12; the record page reads its own strict record and opens anyway.
        h.electionTitles = { 12: 'Speaker election' };
        mount('elections', { kind: 'election', id: '12' });
        expect(document.querySelector('[data-module-sections]')).toBeNull();
        const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
        expect(within(crumbs).getByText('Elections')).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Speaker election');
        expect(screen.getByTestId('body-election')).toHaveAttribute('data-id', '12');
        expect(h.toast).not.toHaveBeenCalled();
        // Another election (its runoff) opens as its own record.
        fireEvent.click(screen.getByText('open-77'));
        expect(where()).toBe('government|elections|election=77');
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByText('Elections'));
        expect(where()).toBe('government|elections|');
    });

    it('a bill on the statute book keeps its page in the crumbs (its own read, never the bundle)', () => {
        // The bundle holds no bill 7: the record page reads its own strict record and opens anyway.
        mount('statute', { kind: 'bill', id: '7' });
        expect(document.querySelector('[data-module-sections]')).toBeNull();
        expect(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByText('Statute book')).toBeInTheDocument();
        expect(screen.getByTestId('body-bill')).toHaveAttribute('data-id', '7');
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('A motion and an order are record pages of their own', () => {
        const a = mount('motions', { kind: 'motion', id: '4' });
        expect(screen.getByTestId('body-motion')).toHaveAttribute('data-id', '4');
        expect(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByText('Motions')).toBeInTheDocument();
        expect(screen.queryByTestId('body-motions')).toBeNull();
        a.unmount();
        mount('all-orders', { kind: 'order', id: '0b6c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e' });
        expect(screen.getByTestId('body-order')).toHaveAttribute('data-id', '0b6c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e');
        // F review: the crumb names the section (Orders), never the page tab it came from; its link still returns there.
        const crumbs = within(screen.getByRole('navigation', { name: 'Breadcrumb' }));
        expect(crumbs.getByText('Orders')).toBeInTheDocument();
        expect(crumbs.queryByText('All orders')).toBeNull();
        fireEvent.click(crumbs.getByText('Orders'));
        expect(where()).toBe('government|all-orders|');
    });

    it('each list opens its record\'s address', () => {
        const a = mount('motions');
        fireEvent.click(screen.getByText('open-motion-4'));
        expect(where()).toBe('government|motions|motion=4');
        a.unmount();
        mount('orders');
        fireEvent.click(screen.getByText('open-order'));
        expect(where()).toBe('government|orders|order=0b6c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e');
    });

    it('a record that is not there leaves its list open and says so, the address corrected', async () => {
        h.goneElections = new Set([99]);
        mount('elections', { kind: 'election', id: '99' });
        await waitFor(() => expect(where()).toBe('government|elections|'));
        expect(h.toast).toHaveBeenCalledWith('That election could not be opened', expect.anything(), '', expect.objectContaining({ variant: 'warning' }));
        expect(screen.getByTestId('body-elections')).toBeInTheDocument();
    });

    it.each([
        ['bill', 'bills', '12', 'body-bill', 'That bill could not be opened'],
        ['motion', 'motions', '4', 'body-motion', 'That motion could not be opened'],
        ['order', 'orders', '0b6c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e', 'body-order', 'That order could not be opened'],
    ] as const)('a %s its record read answers ONE 404 for leaves its list open and says so', async (kind, page, id, testId, words) => {
        h.goneRecords = new Set([`${testId}:${id}`]);
        mount(page, { kind, id });
        await waitFor(() => expect(where()).toBe(`government|${page}|`));
        expect(h.toast).toHaveBeenCalledWith(words, expect.anything(), '', expect.objectContaining({ variant: 'warning' }));
    });

    it('An office is a record page of its own: its own read (never the bundle), crumbs only, the way back to the Overview', () => {
        // The bundle does not hold office 9; the record page reads its own strict record and opens anyway.
        h.officeNames = { 9: 'Treasurer' };
        mount('overview', { kind: 'office', id: '9' });
        expect(document.querySelector('[data-module-sections]')).toBeNull();
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Treasurer');
        expect(screen.getByTestId('body-office')).toHaveAttribute('data-id', '9');
        expect(screen.queryByTestId('body-overview')).toBeNull();
        expect(h.toast).not.toHaveBeenCalled();
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByText('Overview'));
        expect(where()).toBe('government|overview|');
        expect(screen.getByTestId('body-overview')).toBeInTheDocument();
    });

    it('An office that is not there (its ONE 404) opens the Overview with a notice, the address corrected', async () => {
        h.goneOffices = new Set([41]);
        mount('overview', { kind: 'office', id: '41' });
        await waitFor(() => expect(where()).toBe('government|overview|'));
        expect(h.toast).toHaveBeenCalledWith('That office could not be opened', expect.anything(), '', expect.objectContaining({ variant: 'warning' }));
        expect(screen.getByTestId('body-overview')).toBeInTheDocument();
    });

    it('The Overview opens an office as its record', () => {
        mount();
        fireEvent.click(screen.getByText('open-office-9'));
        expect(where()).toBe('government|overview|office=9');
        expect(screen.getByTestId('body-office')).toHaveAttribute('data-id', '9');
    });

    it('the overview opens an election as its record', () => {
        mount();
        fireEvent.click(screen.getByText('open-12'));
        expect(where()).toBe('government|elections|election=12');
        expect(screen.getByTestId('body-election')).toHaveAttribute('data-id', '12');
    });

    it('Restructure is gov:admin\'s action, absent for anyone else', () => {
        const a = mount();
        expect(screen.queryByTestId('government-restructure')).toBeNull();
        a.unmount();
        h.perms = new Set(['gov:view', 'gov:admin']);
        mount();
        expect(screen.getByTestId('government-restructure')).toBeInTheDocument();
    });
});

describe('the review', () => {
    it('each list page\'s one verb is the header\'s primary, on the body\'s own gate; the body drops its title row; Restructure stays ghost before it', async () => {
        h.perms = new Set(['gov:view', 'gov:admin']);
        h.canCreate = true;
        mount('elections');
        const actions = document.querySelector('[data-module-actions]') as HTMLElement;
        await waitFor(() => expect(within(actions).getByRole('button', { name: 'Call an election' })).toBeInTheDocument());
        // Restructure is the page's other act (a quiet button from md, the More menu on a phone); the primary is last.
        expect(within(actions).getAllByRole('button').map((b) => b.textContent?.trim())).toEqual(['Restructure', 'More', 'Call an election']);
        expect(screen.getByTestId('government-restructure').className).toContain('max-md:hidden');
        expect(screen.getByTestId('body-elections')).toHaveAttribute('data-embedded', 'true');
        expect(screen.getByTestId('body-elections')).toHaveAttribute('data-create', 'false');
        fireEvent.click(within(actions).getByRole('button', { name: 'Call an election' }));
        expect(screen.getByTestId('body-elections')).toHaveAttribute('data-create', 'true');
        fireEvent.click(screen.getByText('close-body-elections'));
        expect(screen.getByTestId('body-elections')).toHaveAttribute('data-create', 'false');
    });

    it('a body that says no draws no verb; the statute book and the Overview have none; the constitution\'s is gov:admin\'s', async () => {
        h.canCreate = false;
        const a = mount('motions');
        await act(async () => { await Promise.resolve(); });
        expect(screen.queryByTestId('government-verb')).toBeNull();
        a.unmount();
        h.canCreate = true;
        const b = mount('statute');
        await act(async () => { await Promise.resolve(); });
        expect(screen.queryByTestId('government-verb')).toBeNull();
        b.unmount();
        const c = mount('constitution');
        expect(screen.queryByTestId('government-verb')).toBeNull();
        c.unmount();
        h.perms = new Set(['gov:view', 'gov:admin']);
        mount('constitution');
        expect(screen.getByTestId('government-verb')).toHaveTextContent('Draft the constitution');
    });

    it('The Elections page has ONE header verb, Call an election (the dialog itself carries the by-election)', async () => {
        h.canCreate = true;
        mount('elections');
        expect(await screen.findByTestId('government-verb')).toHaveTextContent('Call an election');
        await act(async () => { await Promise.resolve(); });
        expect(screen.queryByTestId('government-by-election')).toBeNull();
        expect(screen.queryByRole('button', { name: /by-election/i })).toBeNull();
        fireEvent.click(screen.getByTestId('government-verb'));
        expect(screen.getByTestId('body-elections')).toHaveAttribute('data-create', 'true');
    });

    it('a dialog asked for on one page never opens on the next', async () => {
        h.canCreate = true;
        mount('elections');
        fireEvent.click(await screen.findByTestId('government-verb'));
        expect(screen.getByTestId('body-elections')).toHaveAttribute('data-create', 'true');
        fireEvent.click(within(document.querySelector('[data-module-sections]') as HTMLElement).getByRole('link', { name: /Motions/ }));
        expect(screen.getByTestId('body-motions')).toHaveAttribute('data-create', 'false');
        fireEvent.click(within(document.querySelector('[data-module-sections]') as HTMLElement).getByRole('link', { name: /Elections/ }));
        expect(screen.getByTestId('body-elections')).toHaveAttribute('data-create', 'false');
    });

    it('a correction keeps a record that may sit on the page it lands on', async () => {
        const id = '0b6c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e';
        mount('my-drafts', { kind: 'order', id });
        await waitFor(() => expect(where()).toBe(`government|orders|order=${id}`));
        expect(screen.getByTestId('body-order')).toHaveAttribute('data-id', id);
    });

    it('opening an election, a bill, a motion, an order or an office is a page transition', async () => {
        const start = vi.fn((update: () => void) => { update(); return { finished: Promise.resolve(), updateCallbackDone: Promise.resolve() }; });
        (document as unknown as { startViewTransition?: unknown }).startViewTransition = start;
        h.positions = [{ id: 9, name: 'Speaker', canIssueOrders: false }];
        render(
            <NavigationProvider>
                <Go page="elections" />
                <Go page="elections" record={{ kind: 'election', id: '12' }} />
                <Go page="motions" />
                <Go page="motions" record={{ kind: 'motion', id: '4' }} />
                <Go page="overview" />
                <Go page="overview" record={{ kind: 'office', id: '9' }} />
                <Probe />
                <GovernmentView />
            </NavigationProvider>,
        );
        act(() => { screen.getByText('go-elections-').click(); });
        start.mockClear();
        act(() => { screen.getByText('go-elections-election').click(); });
        expect(start).toHaveBeenCalledTimes(1);
        expect(where()).toBe('government|elections|election=12');
        // And back out of it, by its crumb.
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByText('Elections'));
        expect(start).toHaveBeenCalledTimes(2);
        act(() => { screen.getByText('go-motions-').click(); });
        start.mockClear();
        act(() => { screen.getByText('go-motions-motion').click(); });
        expect(start).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('body-motion')).toHaveAttribute('data-id', '4');
        act(() => { screen.getByText('go-overview-').click(); });
        start.mockClear();
        act(() => { screen.getByText('go-overview-office').click(); });
        expect(start).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('body-office')).toHaveAttribute('data-id', '9');
    });

    it('the section counts say what they count ("open"): the floor\'s exact head counts', () => {
        h.floor = { elections: 4, bills: 1, motions: 2 };
        // The bundle's election list (a window of 50, read through safeFetch) is never counted: the floor is.
        h.elections = [{ id: 1, status: 'Voting' }];
        mount();
        const sections = within(document.querySelector('[data-module-sections]') as HTMLElement);
        expect(sections.getByRole('link', { name: /Elections/ })).toHaveTextContent(/Elections\s*4\s*open/);
        const legislation = sections.getByRole('link', { name: /Legislation/ });
        expect(legislation).toHaveTextContent(/Legislation\s*1\s*open/);
        expect(legislation.textContent).not.toMatch(/waiting/);
        expect(sections.getByRole('link', { name: /Motions/ })).toHaveTextContent(/Motions\s*2\s*open/);
    });

    it('a count the bundle could not read draws none (never a 0), and a 0 draws none either', () => {
        h.floor = { elections: null, bills: null, motions: 0 };
        // Open elections in the bundle's list never stand in for a count the floor could not read.
        h.elections = [{ id: 1, status: 'Voting' }, { id: 2, status: 'Candidacy' }];
        mount();
        const sections = within(document.querySelector('[data-module-sections]') as HTMLElement);
        expect(sections.getByRole('link', { name: /Elections/ }).textContent).not.toMatch(/\d/);
        expect(sections.getByRole('link', { name: /Legislation/ }).textContent).not.toMatch(/\d/);
        expect(sections.getByRole('link', { name: /Motions/ }).textContent).not.toMatch(/\d/);
    });

    it('the header facts go by worth (officials, vacant seats, the type) and Syncing comes last', () => {
        h.positions = [{ id: 3, maxHolders: 2, currentHolders: [{ id: 1 }], canIssueOrders: false }, { id: 4, maxHolders: 1, currentHolders: [], canIssueOrders: false }];
        h.holders = [{ id: 1, userId: 9, positionId: 3, startedAt: '2026-01-01T00:00:00Z' }];
        h.fetching = { government: true };
        mount('elections');
        const facts = Array.from(document.querySelectorAll('[data-fact]')).map((f) => f.textContent);
        expect(facts).toEqual(['1 official', '2 vacant seats', 'Westminster Parliament', 'Syncing']);
        expect(document.querySelector('[data-fact-tone="warn"]')).toHaveTextContent('2 vacant seats');
    });

    it('on the Overview the header carries none of them: the page says each once, from its own read', () => {
        h.positions = [{ id: 3, maxHolders: 2, currentHolders: [{ id: 1 }], canIssueOrders: false }];
        h.holders = [{ id: 1, userId: 9, positionId: 3, startedAt: '2026-01-01T00:00:00Z' }];
        h.fetching = { government: true };
        mount();
        const facts = Array.from(document.querySelectorAll('[data-fact]')).map((f) => f.textContent);
        expect(facts).toEqual(['Syncing']);
    });

    it('Restructure opens the one flow as a page of its own (form=restructure: crumbs back, no module header), and leaves it', () => {
        h.perms = new Set(['gov:view', 'gov:admin']);
        mount();
        expect(screen.queryByTestId('setup-wizard')).toBeNull();
        fireEvent.click(screen.getByTestId('government-restructure'));
        const wizard = screen.getByTestId('setup-wizard');
        expect(wizard).toHaveAttribute('data-frame', 'standalone');
        expect(wizard).toHaveAttribute('data-founding', 'false');
        expect(wizard).toHaveAttribute('data-crumbs', 'Government');
        expect(formNow()).toBe('restructure');
        expect(where()).toBe('government|overview|');
        expect(screen.queryByTestId('government-restructure')).toBeNull();
        fireEvent.click(within(wizard).getByRole('button', { name: 'Cancel the restructure' }));
        expect(screen.queryByTestId('setup-wizard')).toBeNull();
        expect(formNow()).toBe('');
        expect(screen.getByTestId('government-restructure')).toBeInTheDocument();
    });

    it('an address naming Restructure for a viewer without gov:admin opens the Overview, the form taken off in place', async () => {
        mount('overview', null, 'restructure');
        await waitFor(() => expect(formNow()).toBe(''));
        expect(screen.queryByTestId('setup-wizard')).toBeNull();
        expect(where()).toBe('government|overview|');
    });
});

// ---------------------------------------------------------------------------------------------------------------------
// Legislation's verb names what this viewer may start: one instrument opens its own form, several the chooser, each
// offered ONLY to whoever may start it, and only while its page is shown in this government
// ---------------------------------------------------------------------------------------------------------------------
describe('the instrument chooser', () => {
    const live = (positionId: number) => ({ id: positionId, userId: 5, positionId, startedAt: '2026-01-01T00:00:00Z', endedAt: null, termEndsAt: null });
    const VERBS = { 'Raise a motion': 'A motion', 'Draft a bill': 'A bill', 'Issue an order': 'An order' } as const;
    const offered = () => within(screen.getByTestId('instrument-chooser')).getAllByRole('button').map((b) => VERBS[(b.getAttribute('aria-label') ?? '').split(':')[0] as keyof typeof VERBS]);
    const openChooser = () => { fireEvent.click(screen.getByTestId('government-verb')); return screen.getByTestId('instrument-chooser'); };
    const pick = (verb: keyof typeof VERBS) => fireEvent.click(within(screen.getByTestId('instrument-chooser')).getByRole('button', { name: new RegExp(`^${verb}:`) }));

    it('a member who may start nothing gets no New on either Legislation page', async () => {
        const a = mount('bills');
        await act(async () => { await Promise.resolve(); });
        expect(screen.queryByTestId('government-verb')).toBeNull();
        a.unmount();
        mount('statute');
        await act(async () => { await Promise.resolve(); });
        expect(screen.queryByTestId('government-verb')).toBeNull();
    });

    it('a proposing seat is offered a motion and a bill (the verb names both); one instrument is its own verb, no chooser', () => {
        h.positions = [{ id: 3, name: 'Senate', canProposeLegislation: true }, { id: 4, name: 'Ministry', canIssueOrders: true }];
        h.holders = [live(3)];
        const a = mount('bills');
        expect(screen.getByTestId('government-verb')).toHaveTextContent('New bill or motion');
        openChooser();
        expect(offered()).toEqual(['A motion', 'A bill']);
        a.unmount();
        h.holders = [live(3), live(4)];
        const all = mount('bills');
        expect(screen.getByTestId('government-verb')).toHaveTextContent('New bill, motion or order');
        all.unmount();
        // An issuing seat alone: "Issue an order", straight to the Orders page's form.
        h.holders = [live(4)];
        const b = mount('statute');
        expect(screen.getByTestId('government-verb')).toHaveTextContent('Issue an order');
        fireEvent.click(screen.getByTestId('government-verb'));
        expect(screen.queryByTestId('instrument-chooser')).toBeNull();
        expect(where()).toBe('government|orders|');
        expect(screen.getByTestId('body-orders')).toHaveAttribute('data-create', 'true');
        b.unmount();
        // gov:manage alone: "Raise a motion".
        h.holders = [];
        h.perms = new Set(['gov:view', 'gov:manage']);
        mount('bills');
        expect(screen.getByTestId('government-verb')).toHaveTextContent('Raise a motion');
    });

    it('an instrument whose page this government hides is not offered (its form lives there)', () => {
        h.positions = [{ id: 3, name: 'Senate', canProposeLegislation: true }];
        h.holders = [live(3)];
        h.config = { id: 'g1', name: 'The Assembly', governmentType: 'westminster', tabs: ['overview', 'legislation'] };
        mount('bills');
        // Motions are hidden in this government: the proposer starts a bill only.
        expect(screen.getByTestId('government-verb')).toHaveTextContent('Draft a bill');
        fireEvent.click(screen.getByTestId('government-verb'));
        expect(screen.queryByTestId('instrument-chooser')).toBeNull();
        expect(screen.getByTestId('body-legislation')).toHaveAttribute('data-create', 'true');
    });

    it('a lapsed seat starts nothing', async () => {
        h.positions = [{ id: 3, name: 'Senate', canProposeLegislation: true }];
        h.holders = [{ ...live(3), termEndsAt: '2026-01-02T00:00:00Z' }];
        mount('bills');
        await act(async () => { await Promise.resolve(); });
        expect(screen.queryByTestId('government-verb')).toBeNull();
    });

    it('picking a motion opens Motions with its dialog; a bill picked on the statute book opens Bills with the editor', () => {
        h.positions = [{ id: 3, name: 'Senate', canProposeLegislation: true }];
        h.holders = [live(3)];
        const a = mount('bills');
        openChooser();
        // One tap: the card is the button.
        pick('Raise a motion');
        expect(where()).toBe('government|motions|');
        expect(screen.getByTestId('body-motions')).toHaveAttribute('data-create', 'true');
        a.unmount();
        mount('statute');
        openChooser();
        pick('Draft a bill');
        expect(where()).toBe('government|bills|');
        expect(screen.getByTestId('body-legislation')).toHaveAttribute('data-create', 'true');
        expect(screen.getByTestId('body-legislation')).toHaveAttribute('data-scope', 'bills');
    });
});

describe('⌘K opens a Government section on its page', () => {
    it('typing a section word offers it, and Enter goes there', () => {
        render(<NavigationProvider><SearchProvider><JumpTo /><Probe /></SearchProvider></NavigationProvider>);
        fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'legislation' } });
        const row = screen.getAllByRole('option').find((o) => /Legislation/.test(o.textContent ?? '') && /Government/.test(o.textContent ?? '')) as HTMLElement;
        fireEvent.click(row);
        expect(where()).toBe('government|bills|');
    });

    it('typing "judgment" offers Judgments and Enter opens it; with the mode Off it offers no Government row', () => {
        h.config = { ...h.config, justiceMode: 'court' };
        const a = render(<NavigationProvider><SearchProvider><JumpTo /><Probe /></SearchProvider></NavigationProvider>);
        fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'judgment' } });
        const row = screen.getAllByRole('option').find((o) => /Judgments/.test(o.textContent ?? '') && /Government/.test(o.textContent ?? '')) as HTMLElement;
        fireEvent.click(row);
        expect(where()).toBe('government|judgments|');
        a.unmount();
        h.config = { ...h.config, justiceMode: 'off' };
        render(<NavigationProvider><SearchProvider><JumpTo /><Probe /></SearchProvider></NavigationProvider>);
        fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'judgment' } });
        expect(screen.queryAllByRole('option').filter((o) => /Government/.test(o.textContent ?? ''))).toEqual([]);
    });
});

// ---------------------------------------------------------------------------------------------------------------------
// The Justice section: Cases · Judgments, on the view's gate, shown while the mode is Tribunal or Court or while the
// viewer is in a case still open; hidden, never greyed; never a Client; never a stored section.
// ---------------------------------------------------------------------------------------------------------------------
const CASE_ID = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293';
const JUDGMENT_ID = '0f3c2a9e-1b2c-4d5e-8f90-1234567890ab';
const justiceCtx = (perms: string[], justice: NonNullable<NonNullable<ViewGateContext['government']>['justice']>, extra: Partial<ViewGateContext> = {}) =>
    ctxOf(perms, { ...extra, government: { ...(extra.government ?? {}), justice } });

describe('The Justice section', () => {
    it('shown while the mode is Tribunal or Court, with Cases and Judgments as its pages, before the Constitution', () => {
        for (const mode of ['tribunal', 'court'] as const) {
            const ctx = justiceCtx(['gov:view'], { mode });
            expect(keys(ctx), mode).toEqual(['overview', 'elections', 'legislation', 'motions', 'orders', 'justice', 'constitution']);
            expect(pagesOf(ctx, 'justice'), mode).toEqual(['Cases', 'Judgments']);
        }
    });

    it('hidden while the mode is Off, unread, or not known; shown again for a viewer still in an open case', () => {
        expect(keys(justiceCtx(['gov:view'], { mode: 'off' }))).not.toContain('justice');
        expect(keys(justiceCtx(['gov:view'], { mode: null }))).not.toContain('justice');
        expect(keys(ctxOf(['gov:view']))).not.toContain('justice');
        expect(keys(justiceCtx(['gov:view'], { mode: 'off', involvedOpen: false }))).not.toContain('justice');
        expect(keys(justiceCtx(['gov:view'], { mode: 'off', involvedOpen: null }))).not.toContain('justice');
        expect(keys(justiceCtx(['gov:view'], { mode: 'off', involvedOpen: true }))).toContain('justice');
        expect(keys(justiceCtx(['gov:view'], { mode: null, involvedOpen: true }))).toContain('justice');
    });

    it('never a Client (by the Client ROLE ID), never without gov:view, never with Government off', () => {
        const all = ['gov:view', 'gov:admin', 'gov:manage', 'gov:participate'];
        expect(keys(justiceCtx(all, { mode: 'court', involvedOpen: true }, { isClient: true }))).toEqual([]);
        expect(keys(justiceCtx(['gov:participate'], { mode: 'court', involvedOpen: true }))).toEqual([]);
        expect(keys(justiceCtx(all, { mode: 'court' }, { governmentsEnabled: false }))).toEqual([]);
    });

    it('never a stored section: a stored set neither hides it nor can name it', () => {
        expect((GOVERNMENT_SECTION_KEYS as readonly string[]).includes('justice')).toBe(false);
        expect(governmentTabsOf(['justice'])).toBeNull();
        expect(keys(justiceCtx(['gov:view'], { mode: 'court' }, { government: { tabs: ['overview'] } }))).toEqual(['overview', 'justice']);
    });

    it('⌘K lists Justice by its word, opening Cases; Refer a case only for a viewer mayRefer names, opening Cases then the flow', () => {
        const rows = moduleJumpRows(justiceCtx(['gov:view'], { mode: 'court', mayRefer: true })).filter((r) => r.module === 'Government');
        expect(rows.find((r) => r.label === 'Justice')?.address).toEqual({ view: 'government', government: 'cases' });
        expect(JUSTICE_REFER_BUILT).toBe(true);
        expect(rows.find((r) => r.label === 'Refer a case')?.address).toEqual({ view: 'government', government: 'cases', act: 'refer' });
        for (const mayRefer of [false, null] as const) {
            expect(moduleJumpRows(justiceCtx(['gov:view'], { mode: 'court', mayRefer })).map((r) => r.label), String(mayRefer)).not.toContain('Refer a case');
        }
        expect(moduleJumpRows(justiceCtx(['gov:view'], { mode: 'court', mayRefer: true }, { isClient: true })).map((r) => r.label)).not.toContain('Refer a case');
        expect(moduleJumpRows(justiceCtx(['gov:view'], { mode: 'off' })).map((r) => r.label)).not.toContain('Justice');
    });

    it('⌘K has Cases and Judgments rows of their own, on the section\'s gate: never with the mode Off, without gov:view, or for a Client', () => {
        const gov = (ctx: ViewGateContext) => moduleJumpRows(ctx).filter((r) => r.module === 'Government');
        const find = (ctx: ViewGateContext, q: string) => gov(ctx).filter((m) => m.label.toLowerCase().includes(q) || (m.keywords ?? []).some((k) => k.toLowerCase().includes(q)));
        for (const mode of ['tribunal', 'court'] as const) {
            const ctx = justiceCtx(['gov:view'], { mode });
            expect(find(ctx, 'judgment').map((r) => r.address), mode).toEqual([{ view: 'government', government: 'judgments' }]);
            expect(find(ctx, 'cases').map((r) => r.address), mode).toEqual([{ view: 'government', government: 'cases' }]);
        }
        expect(find(justiceCtx(['gov:view'], { mode: 'off', involvedOpen: true }), 'judgment').map((r) => r.label)).toEqual(['Judgments']);
        expect(gov(justiceCtx(['gov:view'], { mode: 'off' })).map((r) => r.label)).not.toContain('Judgments');
        expect(gov(justiceCtx(['gov:view'], { mode: 'off' })).map((r) => r.label)).not.toContain('Cases');
        expect(gov(justiceCtx(['gov:participate'], { mode: 'court', involvedOpen: true }))).toEqual([]);
        expect(gov(justiceCtx(['gov:view', 'gov:admin'], { mode: 'court', involvedOpen: true }, { isClient: true }))).toEqual([]);
    });
});

describe('The Justice pages and records in the shell', () => {
    it('Cases and Judgments are page tabs of Justice while the mode is on; each list opens its record', () => {
        h.config = { ...h.config, justiceMode: 'court' };
        mount('cases');
        expect(sectionLinks()).toContain('Justice');
        expect(pageTabs()).toEqual(['Cases', 'Judgments']);
        expect(screen.getByTestId('body-cases')).toBeInTheDocument();
        act(() => { screen.getByText('open-case').click(); });
        expect(where()).toBe(`government|cases|case=${CASE_ID}`);
        expect(screen.getByTestId('body-case')).toHaveAttribute('data-id', CASE_ID);
    });

    it('with the mode Off (and not in an open case) Cases is no page: the address lands on the Overview, replaced', async () => {
        h.config = { ...h.config, justiceMode: 'off' };
        mount('cases');
        await waitFor(() => expect(where()).toBe('government|overview|'));
        expect(screen.queryByTestId('body-cases')).toBeNull();
        expect(sectionLinks()).not.toContain('Justice');
    });

    it('A viewer still in an open case keeps the section after the mode goes Off', () => {
        h.config = { ...h.config, justiceMode: 'off' };
        h.justice = { involvedOpen: true, mayRefer: false };
        mount('judgments');
        expect(where()).toBe('government|judgments|');
        expect(screen.getByTestId('body-judgments')).toBeInTheDocument();
    });

    it('a case or a judgment opens on its own page whatever the section shows; its list crumb opens only while the list is shown', async () => {
        h.config = { ...h.config, justiceMode: 'off' };
        mount('judgments', { kind: 'judgment', id: JUDGMENT_ID });
        expect(screen.getByTestId('body-judgment')).toHaveAttribute('data-id', JUDGMENT_ID);
        expect(where()).toBe(`government|judgments|judgment=${JUDGMENT_ID}`);
        // Judgments is named but opens nothing (the section is hidden); Government is a way back.
        expect(screen.queryByRole('button', { name: 'Judgments' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Government' })).toBeInTheDocument();
        // No correction moved it.
        await act(async () => { await Promise.resolve(); });
        expect(where()).toBe(`government|judgments|judgment=${JUDGMENT_ID}`);
    });

    it('a case that is not there (its ONE 404) leaves for Cases with the notice, replaced', async () => {
        h.config = { ...h.config, justiceMode: 'tribunal' };
        h.goneRecords = new Set([`body-case:${CASE_ID}`]);
        mount('cases', { kind: 'case', id: CASE_ID });
        await waitFor(() => expect(where()).toBe('government|cases|'));
        expect(h.toast).toHaveBeenCalledWith('That case could not be opened', expect.anything(), '', expect.objectContaining({ variant: 'warning' }));
    });

    it('Cases\' one verb is Refer a case, only for a viewer mayRefer names; it opens the flow', () => {
        h.config = { ...h.config, justiceMode: 'court' };
        h.justice = { involvedOpen: null, mayRefer: false };
        const a = mount('cases');
        expect(screen.queryByTestId('government-verb')).toBeNull();
        expect(screen.queryByTestId('refer-dialog')).toBeNull();
        a.unmount();
        h.justice = { involvedOpen: null, mayRefer: true };
        mount('cases');
        expect(screen.getByTestId('government-verb')).toHaveTextContent('Refer a case');
        act(() => { screen.getByTestId('government-verb').click(); });
        expect(screen.getByTestId('refer-dialog')).toBeInTheDocument();
        // A page of its own: the address names the form, and the module header gives way to it.
        expect(formNow()).toBe('refer');
        expect(where()).toBe('government|cases|');
        expect(screen.queryByTestId('government-verb')).toBeNull();
        act(() => { screen.getByText('close-refer').click(); });
        expect(screen.queryByTestId('refer-dialog')).toBeNull();
        expect(formNow()).toBe('');
        expect(where()).toBe('government|cases|');
    });

    it("a draft bill's Edit and a case's Enter judgment are their record's own address (form=): the record page is told, and leaving takes the form off", () => {
        h.config = { ...h.config, justiceMode: 'court' };
        mount('bills', { kind: 'bill', id: '7' });
        expect(screen.getByTestId('body-bill')).toHaveAttribute('data-editing', 'false');
        act(() => { screen.getByText('edit-on').click(); });
        expect(formNow()).toBe('edit');
        expect(where()).toBe('government|bills|bill=7');
        expect(screen.getByTestId('body-bill')).toHaveAttribute('data-editing', 'true');
        act(() => { screen.getByText('edit-off').click(); });
        expect(formNow()).toBe('');
        expect(screen.getByTestId('body-bill')).toHaveAttribute('data-editing', 'false');
        cleanup();
        mount('cases', { kind: 'case', id: CASE_ID });
        act(() => { screen.getByText('judge-on').click(); });
        expect(formNow()).toBe('judgment');
        expect(where()).toBe(`government|cases|case=${CASE_ID}`);
        expect(screen.getByTestId('body-case')).toHaveAttribute('data-judging', 'true');
        act(() => { screen.getByText('judge-off').click(); });
        expect(formNow()).toBe('');
        expect(screen.getByTestId('body-case')).toHaveAttribute('data-judging', 'false');
    });

    it('an address naming Refer a case for a viewer it is not offered to opens Cases, the form taken off in place', async () => {
        h.config = { ...h.config, justiceMode: 'court' };
        h.justice = { involvedOpen: null, mayRefer: false };
        mount('cases', null, 'refer');
        await waitFor(() => expect(formNow()).toBe(''));
        expect(screen.queryByTestId('refer-dialog')).toBeNull();
        expect(where()).toBe('government|cases|');
    });

    it('⌘K\'s Refer a case opens Cases, then the flow; the act never rides the address', () => {
        h.config = { ...h.config, justiceMode: 'court' };
        h.justice = { involvedOpen: null, mayRefer: true };
        render(<NavigationProvider><SearchProvider><JumpTo /><Probe /><GovernmentView /></SearchProvider></NavigationProvider>);
        fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'refer' } });
        const row = screen.getAllByRole('option').find((o) => /Refer a case/.test(o.textContent ?? '')) as HTMLElement;
        fireEvent.click(row);
        expect(where()).toBe('government|cases|');
        expect(screen.getByTestId('refer-dialog')).toBeInTheDocument();
        expect(formNow()).toBe('refer');
        expect(window.location.search).not.toMatch(/act|refer/);
    });
});
