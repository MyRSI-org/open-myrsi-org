import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, fireEvent, act, cleanup } from '@testing-library/react';

// =============================================================================
// Intelligence on the module bar. INTEL_NAV left TAB_MODULE_NAV for an addressed module nav (lib/moduleNav.ts, as Finances,
// Fleet and Government): sections Index · Bulletins · Review queue · Collection · Sources, each on the gate its v15 screen
// had (hidden, never greyed; never a Client), offered only once its screen exists; the header's flows on the permission
// their flow is written on, each a ⌘K row. The shell (components/views/intel/shell/IntelView.tsx) draws the reader's
// classification marking ABOVE the kit ModuleHeader (never in its meta), mounts the pages (the advisories, Bulletins, the
// Review queue, Collection and Sources), opens the header's flows, and corrects in place: a page it cannot open, a filter it
// cannot see, a subject with no file yet.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    client: false,
    intelOn: true,
    nav: {
        intelPage: 'index' as string, intelSubject: null as string | null, intelSubjectTab: null as string | null,
        intelHas: null as string | null, intelAct: null as string | null, selectedDossierTarget: null as string | null,
        intelLanding: true as boolean, intelPlace: null as number | null, intelBulletinsTab: null as string | null,
    },
    bulletinsProps: null as null | { tab?: string | null; onTab?: (tab: 'advisories' | null, how: 'click' | 'key') => void },
    setSelectedDossierTarget: vi.fn(),
    config: null as unknown,
    getStateSubset: vi.fn(),
    subjectProps: null as null | { id: string; tab: string; canManage: boolean; canIssueAdvisory?: boolean; onTab?: (t: string) => void; onTabReplace?: (t: string) => void },
    openIntel: vi.fn(),
    replaceIntel: vi.fn(),
    clearIntelAct: vi.fn(),
    addToast: vi.fn(),
    queueCount: 3 as number | null,
    figures: { records: 41, hostile: 2, filedWeek: 6 } as Record<string, unknown> | null,
    figuresFail: false,
    intelReads: [] as string[],
    refreshers: new Set<() => void>(),
    fetching: {} as Record<string, boolean>,
    boardFacets: [] as Array<{ value: unknown; defaultValue?: unknown; onChange: (v: unknown) => void }>,
    indexFilter: null as null | { place: number | null },
    setIndexFilter: null as null | ((f: unknown) => void),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 3, roleId: h.client ? 1 : 2, clearanceLevel: { id: 4, level: 3, name: 'Confidential' }, limitingMarkers: [{ id: 1, code: 'SEC', name: 'Security' }, { id: 2, code: 'NOFORN', name: 'No foreign' }] },
        hasPermission: (p: string) => h.perms.has(p),
    }),
}));
// The page's Syncing flag is its own read (contexts/useIsFetching), apart from useData().
vi.mock('../contexts/useIsFetching', () => ({ useIsFetching: (subset: string) => h.fetching[subset] === true }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { clientRoleId: 1, features: { intel: { enabled: h.intelOn, ...(h.config as object | null) } } } }) }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: (q: string) => h.getStateSubset(q) } }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/IntelContext', () => ({
    ACTIVE_BULLETINS_UNREAD: [],
    useIntel: () => ({ activeBulletins: [] }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ ...h.nav, openIntel: h.openIntel, replaceIntel: h.replaceIntel, clearIntelAct: h.clearIntelAct, setSelectedDossierTarget: h.setSelectedDossierTarget }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
// The shell's two reads of its own: the queue's count (exact, or null when it could not be read) and the header's figures.
vi.mock('../components/views/intel/intelClient', () => ({
    readIntel: async (q: string) => {
        h.intelReads.push(q);
        if (q.startsWith('intel_queue_count')) return { intelQueueCount: h.queueCount };
        if (!q.startsWith('intel_index')) return {};
        if (h.figuresFail) throw new Error('down');
        return { intelIndex: [], intelIndexFigures: h.figures };
    },
    useIntelRefresh: (refresh: () => void) => { useEffect(() => { h.refreshers.add(refresh); return () => { h.refreshers.delete(refresh); }; }, [refresh]); },
}));
// The bodies are not under test here (tests/intelScreens.test.tsx draws them): a stand-in names which one the shell mounted.
vi.mock('../components/views/intel/IntelIndex', async () => {
    const { default: FacetMenu } = await import('../components/shared/ui/surface/FacetMenu');
    function IndexStub({ lead, verifier, filter, setFilter }: { lead?: React.ComponentProps<typeof FacetMenu> | null; verifier: boolean; filter: { place: number | null }; setFilter: (f: unknown) => void }) {
        useEffect(() => { h.indexFilter = filter; h.setIndexFilter = setFilter; });
        return <div data-testid="body-hub" data-verifier={String(verifier)}>{lead && <FacetMenu {...lead} />}</div>;
    }
    return { default: IndexStub };
});
vi.mock('../components/views/intel/WatchBoard', () => ({
    default: () => <div data-testid="body-watch" />,
}));
vi.mock('../components/views/intel/IntelPlaces', () => ({
    default: ({ onOpenPlace }: { onOpenPlace: (key: number) => void }) => <button type="button" data-testid="body-places" onClick={() => onOpenPlace(3)} />,
}));
vi.mock('../components/views/intel/SubjectFile', () => ({
    default: function SubjectStub(p: { id: string; tab: string; canManage: boolean; canIssueAdvisory?: boolean; onTab?: (t: string) => void; onTabReplace?: (t: string) => void }) {
        useEffect(() => { h.subjectProps = { id: p.id, tab: p.tab, canManage: p.canManage, canIssueAdvisory: p.canIssueAdvisory, onTab: p.onTab, onTabReplace: p.onTabReplace }; });
        return <div data-testid="body-subject" data-id={p.id} data-tab={p.tab} />;
    },
}));
// The filer's questions are drawn in tests/intelAnswerPath.test.tsx: a stand-in says whether the filer's page mounted them.
vi.mock('../components/views/intel/RecordQuestions', () => ({ FilerQuestions: () => <div data-testid="body-filer-questions" /> }));
// So are their own reports, in tests/intelFilerReportsScreen.test.tsx: the stand-in keeps how often the page asked for them again.
vi.mock('../components/views/intel/FilerReports', () => ({ default: ({ moved }: { moved: number }) => <div data-testid="body-filer-reports" data-moved={moved} /> }));
// A stand-in names which one the shell mounted.
vi.mock('../components/views/intel/bulletins/BulletinsPage', () => ({
    default: (p: { tab?: string | null; onTab?: (tab: 'advisories' | null, how: 'click' | 'key') => void }) => {
        h.bulletinsProps = p;
        return <div data-testid="body-bulletins" data-tab={p.tab ?? ''} />;
    },
}));
vi.mock('../components/views/intel/queue/ReviewQueuePage', () => ({ default: () => <div data-testid="body-queue" /> }));
vi.mock('../components/views/intel/collection/CollectionPage', () => ({ default: () => <div data-testid="body-collection" /> }));
vi.mock('../components/views/intel/sources/SourcesPage', () => ({ default: () => <div data-testid="body-sources" /> }));
vi.mock('../components/views/intel/advisories/AdvisoriesPage', () => ({
    default: ({ facets }: { facets?: Array<{ value: unknown; defaultValue?: unknown; onChange: (v: unknown) => void }> }) => {
        h.boardFacets = facets ?? [];
        return <div data-testid="body-advisories" data-facets={facets?.length ?? 0} />;
    },
}));
vi.mock('../components/views/intel/file/FileReportModal', () => ({ default: () => <div data-testid="dialog-file" /> }));
vi.mock('../components/views/intel/bulletins/RaiseBulletinModal', () => ({ default: () => <div data-testid="dialog-bulletin" /> }));
vi.mock('../components/views/intel/advisories/AdvisoryModal', () => ({ default: () => <div data-testid="dialog-advisory" /> }));
vi.mock('../components/views/intel/collection/PostTaskModal', () => ({ default: () => <div data-testid="dialog-task" /> }));
vi.mock('../components/views/intel/collection/LogSightingModal', () => ({ default: () => <div data-testid="dialog-sighting" /> }));

import IntelView from '../components/views/intel/shell/IntelView';
import {
    INTEL_ACTS_BUILT, INTEL_NAV, INTEL_PAGES_BUILT, MODULE_NAV, TAB_MODULE_NAV, advisoriesOpen, intelPagePermitted, moduleJumpRows, visibleActions, visibleSections,
} from '../lib/moduleNav';
import { liveBulletinCount, primaryAct, readingMarking } from '../components/views/intel/shell/intelShellModel';
import { INTEL_PAGES } from '../lib/addressable';
import { permissionSatisfied } from '../lib/permissionImplications';
import type { ViewGateContext } from '../lib/navManifest';

const ctxOf = (perms: string[], extra: Partial<ViewGateContext> = {}): ViewGateContext => ({
    hasPermission: (p) => permissionSatisfied(perms, p), isClient: false, features: { intel: { enabled: true } }, governmentsEnabled: false, ...extra,
});
const subsets = (perms: readonly string[]): string[][] => Array.from({ length: 1 << perms.length }, (_, m) => perms.filter((_p, i) => m & (1 << i)));

beforeEach(() => {
    h.figures = { records: 41, hostile: 2, filedWeek: 6 };
    h.figuresFail = false;
    h.intelReads = [];
    h.perms = new Set(['intel:view', 'intel:create', 'warrant:view']);
    h.client = false;
    h.intelOn = true;
    h.nav = { intelPage: 'index', intelSubject: null, intelSubjectTab: null, intelHas: null, intelAct: null, selectedDossierTarget: null, intelLanding: true, intelPlace: null, intelBulletinsTab: null };
    h.bulletinsProps = null;
    h.indexFilter = null;
    h.setIndexFilter = null;
    h.config = null;
    h.subjectProps = null;
    h.getStateSubset.mockReset();
    h.setSelectedDossierTarget.mockReset();
    h.fetching = {};
    h.boardFacets = [];
    h.queueCount = 3;
    for (const f of [h.openIntel, h.replaceIntel, h.clearIntelAct, h.addToast]) f.mockReset();
});
afterEach(cleanup);

describe('lib/moduleNav.ts: Intelligence is an addressed module now', () => {
    it('left TAB_MODULE_NAV and joined MODULE_NAV with the five sections names, in order', () => {
        expect(Object.keys(TAB_MODULE_NAV)).not.toContain('intel');
        expect(MODULE_NAV.intel).toBe(INTEL_NAV);
        expect(INTEL_NAV.sections.map((s) => s.label)).toEqual(['Index', 'Bulletins', 'Review queue', 'Collection', 'Sources']);
        expect(INTEL_NAV.sections.flatMap((s) => s.pages.map((p) => ('intel' in p.address ? p.address.intel : null)))).toEqual([...INTEL_PAGES]);
    });

    it('each page sits on the gate its screen had: the view\'s; the queue for an officer who accepts; Sources on intel:manage', () => {
        for (const perms of subsets(['intel:view', 'intel:create', 'intel:manage', 'intel:verify'])) {
            const ctx = ctxOf(perms);
            const has = (p: string) => permissionSatisfied(perms, p);
            const view = has('intel:view') || has('intel:create');
            expect(intelPagePermitted('index', ctx), perms.join()).toBe(view);
            expect(intelPagePermitted('watch', ctx), perms.join()).toBe(view && has('intel:view'));
            expect(intelPagePermitted('bulletins', ctx), perms.join()).toBe(view);
            expect(intelPagePermitted('collection', ctx), perms.join()).toBe(view);
            // The queue's read and acts are intel:verify's: intel:manage alone does not open it (tests/intelQueueGate.test.ts).
            expect(intelPagePermitted('queue', ctx), perms.join()).toBe(view && has('intel:verify'));
            expect(intelPagePermitted('sources', ctx), perms.join()).toBe(view && has('intel:manage'));
        }
    });

    it('a page is offered (a tab, a ⌘K row) only once its screen exists: hidden, never a dead page', () => {
        // Every section is offered now, each on its own gate.
        expect([...INTEL_PAGES_BUILT]).toEqual(['index', 'watch', 'places', 'bulletins', 'queue', 'collection', 'sources']);
        const officer = ctxOf(['intel:view', 'intel:create', 'intel:manage', 'intel:verify', 'warrant:create']);
        expect(visibleSections(INTEL_NAV, officer).map((s) => s.key)).toEqual(['index', 'bulletins', 'queue', 'collection', 'sources']);
        expect(visibleSections(INTEL_NAV, ctxOf(['intel:view', 'intel:create'])).map((s) => s.key)).toEqual(['index', 'bulletins', 'collection']);
        const rows = moduleJumpRows(officer).filter((r) => r.module === 'Intelligence').map((r) => r.id);
        expect(rows).toEqual(expect.arrayContaining([
            'intel:index', 'intel:bulletins', 'intel:queue', 'intel:collection', 'intel:sources',
            'intel:file', 'intel:bulletin', 'intel:advisory', 'intel:task', 'intel:sighting',
        ]));
    });

    it('⌘K\'s Advisories row opens the Index on its advisory filter, found by "Caution notes", only for a reader of advisories', () => {
        const reader = ctxOf(['intel:view']);
        const row = moduleJumpRows(reader).find((r) => r.id === 'intel:advisories')!;
        expect(row.label).toBe('Advisories');
        expect(row.address).toEqual({ view: 'intel', intel: 'index', has: 'advisory' });
        expect(row.keywords).toContain('Caution notes');
        // Not a tab and not a header act.
        expect(visibleSections(INTEL_NAV, reader).map((s) => s.key)).not.toContain('advisories');
        expect(visibleActions(INTEL_NAV, reader).map((a) => a.key)).not.toContain('advisories');
        // No advisory read (intel:view; warrant:view is retired and reads nothing), a Client, or the module off: no row.
        expect(moduleJumpRows(ctxOf(['intel:create'])).some((r) => r.id === 'intel:advisories')).toBe(false);
        expect(moduleJumpRows(ctxOf(['warrant:view'])).some((r) => r.id === 'intel:advisories')).toBe(false);
        expect(moduleJumpRows(ctxOf(['intel:view'], { isClient: true })).some((r) => r.id === 'intel:advisories')).toBe(false);
        expect(moduleJumpRows(ctxOf(['intel:view'], { features: { intel: { enabled: false } } })).some((r) => r.id === 'intel:advisories')).toBe(false);
    });

    it('advisoriesOpen (every link to the advisories asks it): the Index\'s gate AND the advisory read, never a Client or a module that is off', () => {
        for (const perms of subsets(['intel:view', 'intel:create', 'warrant:view'])) {
            const has = (p: string) => permissionSatisfied(perms, p);
            // The advisory read is intel:view; warrant:view is retired and reads nothing.
            const expected = has('intel:view');
            expect(advisoriesOpen(ctxOf(perms)), perms.join()).toBe(expected);
            expect(advisoriesOpen(ctxOf(perms, { isClient: true })), perms.join()).toBe(false);
            expect(advisoriesOpen(ctxOf(perms, { features: { intel: { enabled: false } } })), perms.join()).toBe(false);
        }
        // warrant:view alone no longer reaches them (a Diplomacy link would have bounced).
        expect(advisoriesOpen(ctxOf(['warrant:view']))).toBe(false);
    });

    it('the header\'s flows on the permission their flow is written on', () => {
        expect(INTEL_NAV.actions?.map((a) => a.label)).toEqual(['File report', 'New bulletin', 'Issue advisory', 'New task', 'Log sighting']);
        expect(visibleActions(INTEL_NAV, ctxOf(['intel:view'])).map((a) => a.key)).toEqual([]);
        expect(visibleActions(INTEL_NAV, ctxOf(['intel:view', 'intel:create'])).map((a) => a.key)).toEqual(['file', 'bulletin', 'sighting']);
        expect(visibleActions(INTEL_NAV, ctxOf(['intel:view', 'intel:verify'])).map((a) => a.key)).toEqual(['task']);
        expect(visibleActions(INTEL_NAV, ctxOf(['intel:view', 'warrant:create'])).map((a) => a.key)).toEqual(['advisory']);
        expect([...INTEL_ACTS_BUILT]).toEqual(['file', 'bulletin', 'advisory', 'task', 'sighting']);
        // Issue advisory is an Intelligence flow: warrant:create without Intelligence offers nothing.
        expect(visibleActions(INTEL_NAV, ctxOf(['warrant:create'])).map((a) => a.key)).toEqual([]);
    });

    it('a Client gets nothing, whatever they hold (by the Client ROLE ID); a module that is off offers nothing', () => {
        const all = ['intel:view', 'intel:create', 'intel:manage', 'intel:verify', 'warrant:create', 'warrant:view'];
        expect(visibleSections(INTEL_NAV, ctxOf(all, { isClient: true }))).toEqual([]);
        expect(visibleActions(INTEL_NAV, ctxOf(all, { isClient: true }))).toEqual([]);
        expect(moduleJumpRows(ctxOf(all, { isClient: true })).filter((r) => r.module === 'Intelligence')).toEqual([]);
        for (const p of INTEL_PAGES) expect(intelPagePermitted(p, ctxOf(all, { isClient: true })), p).toBe(false);
        expect(visibleSections(INTEL_NAV, ctxOf(all, { features: { intel: { enabled: false } } }))).toEqual([]);
    });

    it('every word is sentence case with no em dash', () => {
        for (const s of [...INTEL_NAV.sections, ...(INTEL_NAV.actions ?? [])]) {
            for (const w of [s.label, s.purpose]) {
                expect(w).not.toMatch(/—/);
                expect(w.split(' ').slice(1).filter((x) => /^[A-Z][a-z]/.test(x)), w).toEqual([]);
            }
        }
    });
});

const header = () => screen.getByRole('heading', { level: 1, name: 'Intelligence' }).closest('header, [data-module-header]') ?? screen.getByRole('heading', { level: 1 }).parentElement!;
const sectionRow = () => document.querySelector('[data-module-sections]') as HTMLElement | null;
const sectionNames = () => Array.from(sectionRow()?.querySelectorAll('button, a') ?? []).map((b) => b.querySelector('span:not([data-section-count])')?.textContent ?? '');

describe('the shell\'s rules (intelShellModel)', () => {
    it('the marking keeps the reader\'s markers whatever their level is called: a level that cleans to nothing reads Standard', () => {
        const markers = [{ id: 1, code: 'SEC', name: 'Security' }, { id: 2, code: 'NOFORN', name: 'No foreign' }];
        for (const name of ['/', '()', '  ', '(/)', null, undefined, 42]) {
            const user = { clearanceLevel: { id: 1, level: 1, name } as never, limitingMarkers: markers as never };
            expect(readingMarking(user), String(name)).toBe('STANDARD (NOFORN/SEC)');
        }
        expect(readingMarking({ clearanceLevel: { id: 1, level: 3, name: 'Confidential' } as never, limitingMarkers: markers as never })).toBe('CONFIDENTIAL (NOFORN/SEC)');
        expect(readingMarking(null)).toBe('STANDARD');
    });

    it('the primary flow: File report, except on the advisories or for a viewer who cannot file, where Issue advisory leads', () => {
        expect(primaryAct(['file', 'bulletin', 'advisory'], false)).toBe('file');
        expect(primaryAct(['file', 'bulletin', 'advisory'], true)).toBe('advisory');
        expect(primaryAct(['file', 'bulletin'], true)).toBe('file');
        expect(primaryAct(['advisory'], false)).toBe('advisory');
        expect(primaryAct([], true)).toBeNull();
    });

    it('live bulletins: not counted before they are read (null, never a confident 0)', () => {
        const user = { id: 3, clearanceLevel: { id: 1, level: 1, name: 'Standard' }, limitingMarkers: [] } as never;
        expect(liveBulletinCount(null, user)).toBeNull();
        expect(liveBulletinCount([], user)).toBe(0);
        expect(liveBulletinCount([{ classificationLevel: 0 }, { classificationLevel: 9 }], user)).toBe(1);
    });
});

describe('the shell', () => {
    it('the module header (Intelligence the h1), the sections this viewer may open, the module\'s facts', () => {
        render(<IntelView />);
        expect(screen.getByRole('heading', { level: 1, name: 'Intelligence' })).toBeInTheDocument();
        expect(sectionNames()).toEqual(['Index', 'Bulletins', 'Collection']);
        expect(screen.getByTestId('body-hub')).toBeInTheDocument();
    });

    const facts = () => Array.from(document.querySelectorAll('[data-meta-facts] [data-fact]')).map((f) => f.textContent);
    const settled = () => act(async () => { await Promise.resolve(); });

    it('the header carries two facts (records, hostile subjects) and Syncing leads them while a read runs, so it is never the one cut', async () => {
        const { unmount } = render(<IntelView />);
        await settled();
        expect(facts()).toEqual(['41 records', '2 hostile']);
        unmount();
        h.fetching = { intel: true };
        render(<IntelView />);
        await settled();
        expect(facts()).toEqual(['Syncing', '41 records', '2 hostile']);
    });

    it('the figures are read when Intelligence opens, once, and again as it changes; none is claimed before an answer', async () => {
        render(<IntelView />);
        expect(facts()).toEqual([]);
        await settled();
        const reads = () => h.intelReads.filter((q) => q.startsWith('intel_index'));
        expect(reads()).toEqual(['intel_index&word=hostile,caution,watch&limit=25']);
        h.figures = { records: 42, hostile: 0, filedWeek: 6 };
        await act(async () => { h.refreshers.forEach((again) => again()); });
        expect(reads()).toHaveLength(2);
        expect(facts()).toEqual(['42 records']);
    });

    it('a figures read that failed claims nothing, and takes back what an earlier one said', async () => {
        h.figuresFail = true;
        const { unmount } = render(<IntelView />);
        await settled();
        expect(facts()).toEqual([]);
        unmount();
        h.figuresFail = false;
        render(<IntelView />);
        await settled();
        h.figuresFail = true;
        expect(facts()).toEqual(['41 records', '2 hostile']);
        await act(async () => { h.refreshers.forEach((again) => again()); });
        expect(facts()).toEqual([]);
    });

    it('a filer who may not read the Index asks for no figures', async () => {
        h.perms = new Set(['intel:create']);
        render(<IntelView />);
        await settled();
        expect(h.intelReads.filter((q) => q.startsWith('intel_index'))).toEqual([]);
    });

    it('the classification marking sits ABOVE the header, never in its meta', () => {
        render(<IntelView />);
        const marking = screen.getByRole('note', { name: 'Your clearance' });
        expect(marking).toHaveTextContent('Reading at · CONFIDENTIAL (NOFORN/SEC)');
        const h1 = screen.getByRole('heading', { level: 1, name: 'Intelligence' });
        expect(marking.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(marking.contains(h1)).toBe(false);
        expect(header().textContent).not.toMatch(/CONFIDENTIAL|Reading at/);
    });

    it('File report is the primary; the others open their own flow, each on its gate', () => {
        h.perms = new Set(['intel:view', 'intel:create', 'warrant:view', 'warrant:create']);
        render(<IntelView />);
        fireEvent.click(screen.getByTestId('intel-act-file'));
        expect(screen.getByTestId('dialog-file')).toBeInTheDocument();
        fireEvent.click(screen.getAllByTestId('intel-act-bulletin')[0]);
        expect(screen.getByTestId('dialog-bulletin')).toBeInTheDocument();
        fireEvent.click(screen.getAllByTestId('intel-act-advisory')[0]);
        expect(screen.getByTestId('dialog-advisory')).toBeInTheDocument();
        fireEvent.click(screen.getAllByTestId('intel-act-sighting')[0]);
        expect(screen.getByTestId('dialog-sighting')).toBeInTheDocument();
        // Post a task is an officer's (intel:verify): not offered here.
        expect(screen.queryAllByTestId('intel-act-task')).toHaveLength(0);
    });

    it('on the advisories Issue advisory leads and opens its own flow; File report stays among the others', () => {
        h.perms = new Set(['intel:view', 'intel:create', 'warrant:view', 'warrant:create', 'warrant:manage']);
        h.nav.intelHas = 'advisory';
        render(<IntelView />);
        const primary = document.querySelector('[data-module-actions]')!.lastElementChild as HTMLElement;
        expect(primary).toHaveAttribute('data-testid', 'intel-act-advisory');
        expect(primary).toHaveTextContent('Issue advisory');
        fireEvent.click(primary);
        expect(screen.getByTestId('dialog-advisory')).toBeInTheDocument();
        // File report is still offered, among the others.
        expect(screen.queryAllByTestId('intel-act-file').length).toBeGreaterThan(0);
    });

    it('a viewer who may issue advisories but not file gets Issue advisory as the primary, and no File report', () => {
        h.perms = new Set(['intel:view', 'warrant:view', 'warrant:create']);
        render(<IntelView />);
        expect(screen.queryAllByTestId('intel-act-file')).toHaveLength(0);
        const primary = document.querySelector('[data-module-actions]')!.lastElementChild as HTMLElement;
        expect(primary).toHaveAttribute('data-testid', 'intel-act-advisory');
        fireEvent.click(primary);
        expect(screen.getByTestId('dialog-advisory')).toBeInTheDocument();
    });

    it('a filer (intel:create without intel:view) gets a page that offers File report, never the Index or the watch board whose reads need intel:view', () => {
        h.perms = new Set(['intel:create']);
        const { unmount } = render(<IntelView />);
        expect(screen.queryByTestId('body-hub')).toBeNull();
        // The officers' questions on the filer's own reports are answered here (the owed row's link lands on this page).
        expect(within(screen.getByTestId('intel-filer')).getByTestId('body-filer-questions')).toBeInTheDocument();
        // Under them their own reports, where a decision's link lands; read again when Intelligence signals.
        expect(within(screen.getByTestId('intel-filer')).getByTestId('body-filer-reports')).toHaveAttribute('data-moved', '0');
        act(() => { for (const again of h.refreshers) again(); });
        expect(screen.getByTestId('body-filer-reports')).toHaveAttribute('data-moved', '1');
        fireEvent.click(screen.getByTestId('intel-filer-file'));
        expect(screen.getByTestId('dialog-file')).toBeInTheDocument();
        unmount();
        h.config = { defaultView: 'watch' };
        render(<IntelView />);
        expect(screen.queryByTestId('body-watch')).toBeNull();
        expect(screen.getByTestId('intel-filer')).toBeInTheDocument();
    });

    it('a reader with intel:view alone gets no flow at all (hidden, never greyed)', () => {
        h.perms = new Set(['intel:view']);
        render(<IntelView />);
        expect(screen.queryByTestId('intel-act-file')).toBeNull();
        expect(screen.queryAllByTestId('intel-act-bulletin')).toHaveLength(0);
        expect(screen.queryAllByTestId('intel-act-advisory')).toHaveLength(0);
        expect(document.querySelectorAll('button:disabled, [aria-disabled="true"]')).toHaveLength(0);
    });

    it('the Index has ONE filter row: the Show pill leads the Index\'s own bar (no bar of its own), for a reader of advisories only', async () => {
        const { unmount } = render(<IntelView />);
        const hub = screen.getByTestId('body-hub');
        // No second bar and no phone Filters button: one pill, handed to the hub's row.
        expect(screen.queryByRole('search')).toBeNull();
        expect(screen.queryByRole('button', { name: /^Filters/ })).toBeNull();
        const pill = within(hub).getByRole('button', { name: /Show/ });
        expect(pill).toHaveTextContent('Reports');
        fireEvent.click(pill);
        fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Advisories (formerly caution notes)' }));
        expect(h.replaceIntel).toHaveBeenCalledWith('index', { has: 'advisory' });
        unmount();
        // A filer (no intel:view) reads no advisories and gets no Index at all: the filer's page, and no Show pill anywhere.
        h.perms = new Set(['intel:create']);
        render(<IntelView />);
        expect(screen.getByTestId('intel-filer')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Show/ })).toBeNull();
    });

    it('on the advisories the board\'s Show pill rests there (its Clear all never leaves), and Reports goes back', () => {
        h.nav.intelHas = 'advisory';
        render(<IntelView />);
        expect(h.boardFacets).toHaveLength(1);
        const [show] = h.boardFacets;
        expect(show.value).toBe(show.defaultValue);
        act(() => { show.onChange(null); });
        expect(h.replaceIntel).toHaveBeenCalledWith('index', { has: null });
    });

    it('the advisory filter mounts the standing advisories (led by the Show pill); Bulletins the bulletins page', () => {
        h.nav.intelHas = 'advisory';
        const { unmount } = render(<IntelView />);
        const board = screen.getByTestId('body-advisories');

        expect(board).toHaveAttribute('data-facets', '1');
        expect(screen.queryByTestId('body-hub')).toBeNull();
        unmount();
        h.nav.intelHas = null;
        h.nav.intelPage = 'bulletins';
        render(<IntelView />);
        expect(screen.getByTestId('body-bulletins')).toBeInTheDocument();
        expect(screen.getByTestId('intel-view')).toHaveAttribute('data-intel-page', 'bulletins');
    });

    it('the advisory filter for a viewer who cannot read advisories (no intel:view) is dropped in place (replaced)', () => {
        h.perms = new Set(['intel:create']);
        h.nav.intelHas = 'advisory';
        render(<IntelView />);
        expect(screen.queryByTestId('body-advisories')).toBeNull();
        expect(h.replaceIntel).toHaveBeenCalledWith('index', { has: null });
    });

    it("The Bulletins page's tab is the address's; a click on a tab is a history step, the arrow keys replace", () => {
        h.nav.intelPage = 'bulletins';
        h.nav.intelBulletinsTab = 'advisories';
        render(<IntelView />);
        expect(screen.getByTestId('body-bulletins')).toHaveAttribute('data-tab', 'advisories');
        expect(h.replaceIntel).not.toHaveBeenCalled();
        act(() => { h.bulletinsProps!.onTab!(null, 'click'); });
        expect(h.openIntel).toHaveBeenCalledWith('bulletins', { bulletinsTab: null });
        expect(h.replaceIntel).not.toHaveBeenCalled();
        act(() => { h.bulletinsProps!.onTab!('advisories', 'key'); });
        expect(h.replaceIntel).toHaveBeenCalledWith('bulletins', { bulletinsTab: 'advisories' });
    });

    it('The Advisories tab in the address for a viewer who cannot read advisories is dropped in place (replaced)', () => {
        h.perms = new Set(['intel:create']);
        h.nav.intelPage = 'bulletins';
        h.nav.intelBulletinsTab = 'advisories';
        render(<IntelView />);
        expect(screen.getByTestId('body-bulletins')).toBeInTheDocument();
        expect(h.replaceIntel).toHaveBeenCalledWith('bulletins', { has: null });
    });

    it('a page this viewer cannot open lands on their first page, replaced', () => {
        h.perms = new Set(['intel:view']);
        h.nav.intelPage = 'sources';
        render(<IntelView />);
        expect(h.replaceIntel).toHaveBeenCalledWith('index', { has: null });
        expect(screen.getByTestId('body-hub')).toBeInTheDocument();
    });

    it('the queue, Collection and Sources mount on their gates', () => {
        h.perms = new Set(['intel:view', 'intel:create', 'intel:verify', 'intel:manage']);
        for (const [pg, id] of [['queue', 'body-queue'], ['collection', 'body-collection'], ['sources', 'body-sources']] as const) {
            h.nav.intelPage = pg;
            const { unmount } = render(<IntelView />);
            expect(screen.getByTestId(id)).toBeInTheDocument();
            expect(screen.getByTestId('intel-view')).toHaveAttribute('data-intel-page', pg);
            unmount();
        }
    });

    it('a holder of intel:manage without intel:verify: no queue section, no Awaiting acceptance into it, no count read', async () => {
        h.perms = new Set(['intel:view', 'intel:create', 'intel:manage']);
        const { unmount } = render(<IntelView />);
        await act(async () => undefined);
        expect(within(sectionRow()!).queryByRole('link', { name: /^Review queue/ })).toBeNull();
        expect(screen.getByTestId('body-hub')).toHaveAttribute('data-verifier', 'false');
        expect(h.intelReads.some((q) => q.startsWith('intel_queue'))).toBe(false);
        unmount();
        // An address to the queue lands on the Index, replaced: never the page's load error.
        h.nav.intelPage = 'queue';
        render(<IntelView />);
        expect(screen.queryByTestId('body-queue')).toBeNull();
        expect(h.replaceIntel).toHaveBeenCalledWith('index', { has: null });
    });

    it('the queue\'s count rides its section, urgent, only once read: no figure when it could not be read', async () => {
        h.perms = new Set(['intel:view', 'intel:verify']);
        const { unmount } = render(<IntelView />);
        await act(async () => undefined);
        const queue = within(sectionRow()!).getByRole('link', { name: /^Review queue/ });
        expect(queue).toHaveTextContent('3');
        expect(queue.querySelector('[data-section-count]')).toHaveAttribute('data-urgent');
        unmount();
        h.queueCount = null;
        render(<IntelView />);
        await act(async () => undefined);
        expect(within(sectionRow()!).getByRole('link', { name: /^Review queue/ }).querySelector('[data-section-count]')).toBeNull();
    });

    it('a subject\'s address opens its file: a record page (the module header goes, the marking stays), by its id and tab', () => {
        const SUBJECT = '3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
        h.nav.intelSubject = SUBJECT;
        h.nav.intelSubjectTab = 'record';
        render(<IntelView />);
        const file = screen.getByTestId('body-subject');
        expect(file).toHaveAttribute('data-id', SUBJECT);
        expect(file).toHaveAttribute('data-tab', 'record');
        expect(screen.queryByRole('heading', { level: 1, name: 'Intelligence' })).toBeNull();
        expect(screen.getByRole('note', { name: 'Your clearance' })).toBeInTheDocument();
        expect(screen.queryByTestId('body-hub')).toBeNull();
        // No notice and no correction: the file is a page of its own now.
        expect(h.addToast).not.toHaveBeenCalled();
        expect(h.replaceIntel).not.toHaveBeenCalled();
        // The record tools are intel:manage's alone.
        expect(h.subjectProps?.canManage).toBe(false);
    });

    it('The file\'s AI summary tab is an address of its own, and a tab switch is a history step; an arrow key replaces', () => {
        const SUBJECT = '3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
        h.nav.intelSubject = SUBJECT;
        h.nav.intelSubjectTab = 'ai';
        render(<IntelView />);
        // Built: the shell keeps the address (the file itself judges whether this reader has the tab).
        expect(screen.getByTestId('body-subject')).toHaveAttribute('data-tab', 'ai');
        expect(h.replaceIntel).not.toHaveBeenCalled();
        act(() => h.subjectProps?.onTab?.('record'));
        expect(h.openIntel).toHaveBeenCalledWith('index', { subject: SUBJECT, tab: 'record' });
        expect(h.replaceIntel).not.toHaveBeenCalled();
        act(() => h.subjectProps?.onTab?.('assessment'));
        expect(h.openIntel).toHaveBeenLastCalledWith('index', { subject: SUBJECT, tab: null });
        act(() => h.subjectProps?.onTabReplace?.('ai'));
        expect(h.replaceIntel).toHaveBeenCalledWith('index', { subject: SUBJECT, tab: 'ai' });
    });

    it('Associates is a built tab: its address keeps it, nothing replaced', () => {
        const SUBJECT = '3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
        h.nav.intelSubject = SUBJECT;
        h.nav.intelSubjectTab = 'associates';
        render(<IntelView />);
        expect(screen.getByTestId('body-subject')).toHaveAttribute('data-tab', 'associates');
        expect(h.replaceIntel).not.toHaveBeenCalled();
    });

    it('a file tab not built yet lands on the assessment, replaced; a filer who reads no files is sent to the Index', () => {
        const SUBJECT = '3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
        h.nav.intelSubject = SUBJECT;
        h.nav.intelSubjectTab = 'sources';
        const { unmount } = render(<IntelView />);
        expect(screen.getByTestId('body-subject')).toHaveAttribute('data-tab', 'assessment');
        expect(h.replaceIntel).toHaveBeenCalledWith('index', { subject: SUBJECT });
        unmount();
        h.replaceIntel.mockReset();
        h.perms = new Set(['intel:create']);
        h.nav.intelSubjectTab = null;
        render(<IntelView />);
        expect(screen.queryByTestId('body-subject')).toBeNull();
        expect(h.replaceIntel).toHaveBeenCalledWith('index');
    });

    it('the landing: the Index, or the watch board when the org set it (features.intel.defaultView, Admin › Modules), replaced once on arrival', () => {
        const { unmount } = render(<IntelView />);
        expect(screen.getByTestId('body-hub')).toBeInTheDocument();
        expect(screen.getByTestId('intel-view')).toHaveAttribute('data-intel-index-view', 'index');
        expect(h.replaceIntel).not.toHaveBeenCalledWith('watch');
        unmount();
        h.config = { defaultView: 'watch' };
        const second = render(<IntelView />);
        expect(screen.getByTestId('body-watch')).toBeInTheDocument();
        expect(h.replaceIntel).toHaveBeenCalledWith('watch');
        second.unmount();
        // An address that names a page keeps it: the landing is the bare address's alone.
        h.replaceIntel.mockReset();
        h.nav.intelPage = 'bulletins';
        const third = render(<IntelView />);
        expect(screen.getByTestId('body-bulletins')).toBeInTheDocument();
        expect(h.replaceIntel).not.toHaveBeenCalledWith('watch');
        third.unmount();
        // Anything else the org stored lands on the Index.
        h.nav.intelPage = 'index';
        h.config = { defaultView: 'map' };
        render(<IntelView />);
        expect(screen.getByTestId('body-hub')).toBeInTheDocument();
    });

    it('the landing is the address that names no page, once: after it the Index tab opens the Index in the same mount', () => {
        h.config = { defaultView: 'watch' };
        const r = render(<IntelView />);
        expect(screen.getByTestId('body-watch')).toBeInTheDocument();
        // The replace lands: the address names the board (lib/addressable.ts), so it is no landing any more.
        h.nav.intelPage = 'watch';
        h.nav.intelLanding = false;
        r.rerender(<IntelView />);
        expect(screen.getByTestId('body-watch')).toBeInTheDocument();
        // The reader picks the Index tab: a named Index (`page=index`), same mount.
        h.nav.intelPage = 'index';
        r.rerender(<IntelView />);
        expect(screen.getByTestId('body-hub')).toBeInTheDocument();
        expect(h.replaceIntel.mock.calls.filter((c) => c[0] === 'watch')).toHaveLength(1);
    });

    it('a chosen Index stays the Index when the shell mounts again on it (a refresh, Back from another view): never the landing', () => {
        h.config = { defaultView: 'watch' };
        h.nav.intelLanding = false;
        render(<IntelView />);
        expect(screen.getByTestId('body-hub')).toBeInTheDocument();
        expect(screen.getByTestId('intel-view')).toHaveAttribute('data-intel-index-view', 'index');
        expect(h.replaceIntel).not.toHaveBeenCalledWith('watch');
    });

    it('The Index and the watch board share ONE switch, the page tabs above both, and a switch is a history step', () => {
        const { unmount } = render(<IntelView />);
        const tabs = screen.getByTestId('intel-board-tabs');
        expect(within(tabs).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Index', 'Watch board', 'Locations']);
        expect(within(tabs).getByRole('tab', { name: 'Index' })).toHaveAttribute('aria-selected', 'true');
        // Neither body draws a switch of its own: the strip is the shell's, outside both.
        expect(within(screen.getByTestId('body-hub')).queryByRole('tab')).toBeNull();
        fireEvent.click(within(tabs).getByRole('tab', { name: 'Watch board' }));
        expect(h.openIntel).toHaveBeenCalledWith('watch');
        unmount();
        // On the watch board: the same strip, in the same place (the first child of the body), the board's tab selected.
        h.nav.intelPage = 'watch';
        render(<IntelView />);
        expect(screen.getByTestId('body-watch')).toBeInTheDocument();
        const again = screen.getByTestId('intel-board-tabs');
        expect(screen.getByTestId('intel-view').querySelector('[data-intel-body] > div > div')).toContainElement(again);
        expect(within(again).getByRole('tab', { name: 'Watch board' })).toHaveAttribute('aria-selected', 'true');
        expect(screen.getByTestId('intel-view')).toHaveAttribute('data-intel-page', 'watch');
        fireEvent.click(within(again).getByRole('tab', { name: 'Index' }));
        expect(h.openIntel).toHaveBeenCalledWith('index');
        // The watch board is a reader's page: a filer who reads no files has no tabs and no board.
        cleanup();
        h.perms = new Set(['intel:create']);
        h.nav.intelPage = 'index';
        render(<IntelView />);
        expect(screen.queryByTestId('intel-board-tabs')).toBeNull();
    });

    it('By place is the third page of the section: its tab opens it, a place opens the Index on it, and the place rides the address', () => {
        const { unmount } = render(<IntelView />);
        fireEvent.click(within(screen.getByTestId('intel-board-tabs')).getByRole('tab', { name: 'Locations' }));
        expect(h.openIntel).toHaveBeenCalledWith('places');
        unmount();
        h.nav.intelPage = 'places';
        h.nav.intelLanding = false;
        const second = render(<IntelView />);
        expect(within(screen.getByTestId('intel-board-tabs')).getByRole('tab', { name: 'Locations' })).toHaveAttribute('aria-selected', 'true');
        fireEvent.click(screen.getByTestId('body-places'));
        expect(h.openIntel).toHaveBeenCalledWith('index', { place: 3 });
        second.unmount();
        // On the Index, the filter's place is the address's; a new place replaces the entry, as a filter change does.
        h.nav.intelPage = 'index';
        h.nav.intelPlace = 3;
        render(<IntelView />);
        expect(h.indexFilter?.place).toBe(3);
        act(() => { h.setIndexFilter?.((f: { place: number | null }) => ({ ...f, place: 5 })); });
        expect(h.replaceIntel).toHaveBeenCalledWith('index', { place: 5 });
        // By place reads on intel:view, as the Index does: a filer who reads no files has no page tabs at all.
        cleanup();
        h.perms = new Set(['intel:create']);
        render(<IntelView />);
        expect(screen.queryByTestId('intel-board-tabs')).toBeNull();
    });

    it('The Index\'s advisory filter keeps the page tabs in the same place, the Index selected, the advisories below them', () => {
        h.nav.intelHas = 'advisory';
        render(<IntelView />);
        const view = screen.getByTestId('intel-view');
        expect(view).toHaveAttribute('data-intel-page', 'index');
        const tabs = screen.getByTestId('intel-board-tabs');
        // The same spot as on the Index and the board: the first child of the body's section column.
        expect(view.querySelector('[data-intel-body] > div > div')).toContainElement(tabs);
        expect(within(tabs).getByRole('tab', { name: 'Index' })).toHaveAttribute('aria-selected', 'true');
        const advisories = screen.getByTestId('body-advisories');
        // The advisories sit under the strip, in the same column (never a scroller of their own above it).
        expect(view.querySelector('[data-intel-body] > div')).toContainElement(advisories);
        expect(tabs.compareDocumentPosition(advisories) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(screen.queryByTestId('body-hub')).toBeNull();
        fireEvent.click(within(tabs).getByRole('tab', { name: 'Watch board' }));
        expect(h.openIntel).toHaveBeenCalledWith('watch');
    });

    it('a v15 way in by handle opens the file BY ITS ID (the handle never reaches the address), or searches the Index for it', async () => {
        const ID = '9c2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
        h.getStateSubset.mockResolvedValue({ intelIndex: [{ id: 'f00a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', kind: 'person', handle: 'DeadeyeDraytonII' }, { id: ID, kind: 'person', handle: 'DeadeyeDrayton' }], intelIndexFigures: {}, intelIndexAbove: 0 });
        h.nav.selectedDossierTarget = 'deadeyedrayton';
        const { unmount } = render(<IntelView />);
        await act(async () => undefined);
        expect(h.setSelectedDossierTarget).toHaveBeenCalledWith(null);
        expect(String(h.getStateSubset.mock.calls[0][0])).toContain('q=deadeyedrayton');
        expect(h.replaceIntel).toHaveBeenCalledWith('index', { subject: ID });
        unmount();
        // No file on the handle: the Index is searched for it, and nothing claims the file is gone.
        h.replaceIntel.mockReset();
        h.getStateSubset.mockResolvedValue({ intelIndex: [], intelIndexFigures: {}, intelIndexAbove: 0 });
        h.nav.selectedDossierTarget = 'Nobody';
        render(<IntelView />);
        await act(async () => undefined);
        expect(h.replaceIntel).not.toHaveBeenCalledWith('index', expect.objectContaining({ subject: expect.anything() }));
        expect(h.addToast.mock.calls.at(-1)?.[0]).toBe('No file for that handle');
    });

    it('a flow ⌘K named opens once, where the header would offer it, and is cleared', () => {
        h.nav.intelAct = 'bulletin';
        const { unmount } = render(<IntelView />);
        expect(screen.getByTestId('dialog-bulletin')).toBeInTheDocument();
        expect(h.clearIntelAct).toHaveBeenCalled();
        unmount();
        // Not this viewer's flow: cleared, never run.
        h.clearIntelAct.mockReset();
        h.nav.intelAct = 'advisory';
        render(<IntelView />);
        expect(screen.queryByTestId('dialog-advisory')).toBeNull();
        expect(h.clearIntelAct).toHaveBeenCalled();
    });

    it('7 Dec: the file offers Issue advisory where the header would (warrant:create); a Client holding every advisory permission opens no file at all', () => {
        const SUBJECT = '3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
        h.nav.intelSubject = SUBJECT;
        const { unmount } = render(<IntelView />);
        expect(h.subjectProps?.canIssueAdvisory).toBe(false);
        unmount();
        h.perms = new Set(['intel:view', 'warrant:create', 'warrant:manage']);
        const second = render(<IntelView />);
        expect(h.subjectProps?.canIssueAdvisory).toBe(true);
        second.unmount();
        h.subjectProps = null;
        h.client = true;
        render(<IntelView />);
        expect(screen.getByTestId('intel-refused')).toBeInTheDocument();
        expect(screen.queryByTestId('body-subject')).toBeNull();
        expect(h.subjectProps).toBeNull();
        expect(screen.queryByTestId('dialog-advisory')).toBeNull();
    });

    it('a Client is refused, whatever they hold', () => {
        h.client = true;
        h.perms = new Set(['intel:view', 'intel:create', 'warrant:view']);
        render(<IntelView />);
        expect(screen.getByTestId('intel-refused')).toHaveTextContent("You don't have access to Intelligence.");
        expect(screen.queryByTestId('body-hub')).toBeNull();
        expect(screen.queryByRole('note')).toBeNull();
    });

    it('a section is a real link to its address, and picks open the page', () => {
        render(<IntelView />);
        const bulletins = within(sectionRow()!).getByRole('link', { name: /^Bulletins/ });
        expect(bulletins.getAttribute('href')).toBe('/?view=intel&page=bulletins');
        fireEvent.click(bulletins);
        expect(h.openIntel).toHaveBeenCalledWith('bulletins');
    });
});

describe('one shell across every Intelligence page (x6: the owner\'s "minor inconsistencies around the shell")', () => {
    const OFFICER = ['intel:view', 'intel:create', 'intel:verify', 'intel:manage', 'warrant:create', 'warrant:manage'];
    const shellOf = () => {
        const view = screen.getByTestId('intel-view');
        const marking = view.firstElementChild as HTMLElement;
        return { view, marking, header: marking.nextElementSibling as HTMLElement | null, body: view.querySelector('[data-intel-page-body]') as HTMLElement | null };
    };
    const PAGES: Array<{ page: string; has?: string; section: 'index' | 'other' }> = [
        { page: 'index', section: 'index' }, { page: 'watch', section: 'index' }, { page: 'places', section: 'index' }, { page: 'index', has: 'advisory', section: 'index' },
        { page: 'bulletins', section: 'other' }, { page: 'queue', section: 'other' }, { page: 'collection', section: 'other' }, { page: 'sources', section: 'other' },
    ];

    it('every page: the marking first, the ONE module header under it (its one h1), one rise into the page, and the same frame under the header', () => {
        h.perms = new Set(OFFICER);
        for (const { page, has, section } of PAGES) {
            const name = `${page}${has ? `&has=${has}` : ''}`;
            h.nav = { ...h.nav, intelPage: page, intelHas: has ?? null, intelLanding: false, intelSubject: null };
            render(<IntelView />);
            const { marking, header, body } = shellOf();
            expect(marking, name).toHaveAttribute('data-intel-marking');
            expect(header, name).toHaveAttribute('data-module-header');
            expect(screen.getAllByRole('heading', { level: 1 }).map((e) => e.textContent), name).toEqual(['Intelligence']);
            expect(within(header as HTMLElement).getByRole('navigation', { name: 'Intelligence' }), name).toBeInTheDocument();
            expect(body, name).toHaveClass('animate-rise');
            const tabs = document.querySelector('[data-intel-page-tabs]');
            if (section === 'index') {
                // The page tabs sit where every module's do: 20px under the header, the page 20px under them.
                expect(tabs, name).toHaveClass('pt-5');
                expect((header as HTMLElement).compareDocumentPosition(tabs as Element) & Node.DOCUMENT_POSITION_FOLLOWING, name).toBeTruthy();
                expect((tabs as Element).compareDocumentPosition(body as Element) & Node.DOCUMENT_POSITION_FOLLOWING, name).toBeTruthy();
            } else {
                expect(tabs, name).toBeNull();
            }
            // The frame every Intelligence page's body takes (the Index section's own pages draw it themselves; their bodies are
            // stand-ins here, so the frame is held where they render: tests/intelHub.test.tsx, tests/intelPlacesScreen.test.tsx).
            const frame = section === 'other' ? body : has ? (body as HTMLElement).querySelector('[data-page-body]') : null;
            if (frame) expect(frame, name).toHaveClass('pt-5', 'pb-14');
            cleanup();
        }
    });

    it('a subject\'s file: the same marking first, and the file\'s own bar in place of the module header (a record page)', () => {
        h.perms = new Set(OFFICER);
        h.nav = { ...h.nav, intelPage: 'index', intelSubject: '3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', intelLanding: false };
        render(<IntelView />);
        const { view, marking } = shellOf();
        expect(marking).toHaveAttribute('data-intel-marking');
        expect(view.querySelector('[data-module-header]')).toBeNull();
        expect(screen.getByTestId('body-subject')).toBeInTheDocument();
        expect(document.querySelector('[data-intel-page-tabs]')).toBeNull();
    });
});
