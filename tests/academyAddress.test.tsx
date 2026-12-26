import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';

// =============================================================================
// The Academy's addresses: `?view=academy&page=<page>`, a record by its own params and no page (`course=` with `phase=` for
// its workspace, `run=` with `tab=grid`, `enrolment=`, `member=`), your own training record `?view=me&tab=learning`.
// lib/academyLinks.ts writes exactly what lib/addressable.ts reads (the bytes are held equal). The v15 hub's tab ids, in
// `tab=` or `page=`, and its stored `academy_active_tab` read as their new page and the entry is REPLACED, never history.
// Driven through the real NavigationProvider, AddressableRecords and the Academy shell; the v15 bodies are stand-ins.
// =============================================================================

const { addToast, gate, fmt } = vi.hoisted(() => ({
    addToast: vi.fn(),
    gate: { perms: new Set<string>(), on: true, client: false },
    fmt: Object.assign((s: string) => s, { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn(), getOperation: vi.fn(), getStateSubset: vi.fn(async () => null) } }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return {
        useAuth: () => ({ currentUser: { id: 3, name: 'Pilot Three', role: 'Member', roleId: gate.client ? 1 : 2 }, hasPermission: (p: string) => permissionSatisfied([...gate.perms], p) }),
        useFormatDate: () => fmt,
    };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { academy: { enabled: gate.on } }, clientRoleId: 1 }, isFetching: {} }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));
// The pages are not under test: a stand-in per page names which one the shell drew.
const body = (id: string) => () => <div data-testid={`body-${id}`} />;
vi.mock('../components/views/academy/learning/LearningPage', () => ({ default: body('learning-page') }));
vi.mock('../components/views/academy/learning/CataloguePage', () => ({ default: body('catalogue-page') }));
vi.mock('../components/views/academy/courses/CoursesPage', () => ({
    default: ({ creating }: { creating?: boolean }) => <div data-testid="body-courses" data-creating={creating ? 'yes' : 'no'} />,
}));
vi.mock('../components/views/academy/workspace/CourseWorkspace', () => ({ default: body('course-workspace') }));
vi.mock('../components/views/academy/runs/RunsPage', () => ({ default: body('runs-page') }));
vi.mock('../components/views/academy/instruction/InstructionPage', () => ({ default: body('instruction-page') }));
vi.mock('../components/views/academy/signoff/SignOffPage', () => ({ default: body('signoff-page') }));
vi.mock('../components/views/academy/runs/RunRecord', () => ({ default: ({ tab }: { tab?: string }) => <div data-testid="body-run-record" data-tab={tab ?? 'roster'} /> }));
vi.mock('../components/views/academy/records/RecordsPage', () => ({ default: body('records-page') }));
vi.mock('../components/views/academy/transcript/TrainingRecord', () => ({ default: ({ id }: { id: string }) => <div data-testid="body-training-record" data-member={id} /> }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import { useOpenNotificationLink } from '../hooks/useOpenNotificationLink';
import { ACADEMY_PAGES, LEGACY_ACADEMY_TABS, formatAddress, linkTargetView, parseAddress, type AcademyRecord } from '../lib/addressable';
import {
    OWN_TRAINING_RECORD_LINK, academyCourseLink, academyEnrolmentLink, academyPageLink, academyRunLink, trainingRecordLink,
} from '../lib/academyLinks';

const AcademyView = (await import('../components/views/academy/shell/AcademyView')).default;

const U = '0b8e6c1a-2f4d-4c7b-9a1e-5d3f2b1c0a99';
const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);
const MEMBER = ['academy:view'];
const INSTRUCTOR = ['academy:view', 'academy:instruct'];
const MANAGER = ['academy:view', 'academy:manage'];

function Probe() {
    const nav = useNavigation();
    const openLink = useOpenNotificationLink();
    return (
        <div>
            <span data-testid="where">{`${nav.activeView}:${nav.academyPage ?? ''}:${nav.academyRecord?.kind ?? ''}`}</span>
            <button type="button" onClick={() => nav.setActiveView('academy')}>go-academy</button>
            <button type="button" onClick={() => nav.setActiveView('dashboard')}>go-dashboard</button>
            <button type="button" onClick={() => nav.openAcademy('courses', { act: 'course' })}>act-course</button>
            <button type="button" onClick={() => openLink('?view=academy&page=catalogue')}>link-catalogue</button>
            <button type="button" onClick={() => openLink('?view=academy&tab=reporting')}>link-old-reporting</button>
        </div>
    );
}
function Shell() {
    const { activeView } = useNavigation();
    return activeView === 'academy' ? <AcademyView /> : null;
}
const mount = () => render(<NavigationProvider><AddressableRecords /><Probe /><Shell /></NavigationProvider>);
const where = () => screen.getByTestId('where').textContent;
const click = async (label: string) => { await act(async () => { screen.getByText(label).click(); }); };
const back = async () => { await act(async () => { window.history.back(); }); };

beforeEach(() => {
    addToast.mockReset();
    sessionStorage.clear();
    try { localStorage.clear(); } catch { /* jsdom without storage */ }
    setUrl('/');
    gate.perms = new Set(MEMBER);
    gate.on = true;
    gate.client = false;
});

describe('lib/addressable: the Academy\'s pages and records', () => {
    it('every page round-trips; the bare view names no page (the landing)', () => {
        for (const page of ACADEMY_PAGES) {
            const written = formatAddress('/', { view: 'academy', academyPage: page });
            expect(written).toBe(`/?view=academy&page=${page}`);
            const read = parseAddress(written.slice(1));
            expect([read.view, read.academyPage, read.academyLegacy]).toEqual(['academy', page, undefined]);
        }
        expect(formatAddress('/', { view: 'academy' })).toBe('/?view=academy');
        expect(parseAddress('?view=academy').academyPage).toBeUndefined();
    });

    it('each record round-trips by its own params, on its kind\'s page, and names no page', () => {
        const cases: Array<[AcademyRecord, string, string]> = [
            [{ kind: 'course', id: U }, `?view=academy&course=${U}`, 'catalogue'],
            [{ kind: 'course', id: U, phase: 'build' }, `?view=academy&course=${U}&phase=build`, 'courses'],
            [{ kind: 'course', id: U, phase: 'run' }, `?view=academy&course=${U}&phase=run`, 'courses'],
            [{ kind: 'course', id: U, phase: 'record' }, `?view=academy&course=${U}&phase=record`, 'courses'],
            [{ kind: 'run', id: U }, `?view=academy&run=${U}`, 'runs'],
            [{ kind: 'run', id: U, tab: 'grid' }, `?view=academy&run=${U}&tab=grid`, 'runs'],
            [{ kind: 'enrolment', id: U }, `?view=academy&enrolment=${U}`, 'learning'],
            [{ kind: 'member', id: '42' }, '?view=academy&member=42', 'records'],
        ];
        for (const [record, link, page] of cases) {
            expect(formatAddress('', { view: 'academy', academyPage: 'signoff', academyRecord: record }), link).toBe(link);
            const read = parseAddress(link);
            expect(read.academyRecord, link).toEqual(record);
            expect(read.academyPage, link).toBe(page);
            expect(read.academyLegacy, link).toBeUndefined();
            // A training record on an Academy address is the Academy's record, never the member entity (another view).
            expect(read.entity, link).toBeUndefined();
            expect(linkTargetView(link, 3)).toBe('academy');
        }
        // Ids are a shape: a uuid is written lower case; anything else is dropped and the page named stands.
        expect(parseAddress(`?view=academy&run=${U.toUpperCase()}`).academyRecord).toEqual({ kind: 'run', id: U });
        expect(parseAddress('?view=academy&page=runs&run=../x').academyRecord).toBeUndefined();
        expect(parseAddress('?view=academy&page=runs&run=../x').academyPage).toBe('runs');
        expect(parseAddress('?view=academy&member=0').academyRecord).toBeUndefined();
        expect(parseAddress(`?view=academy&member=${U}`).academyRecord).toBeUndefined();
        expect(parseAddress('?view=academy&course=12').academyRecord).toBeUndefined();
    });

    it('the v15 hub\'s tab ids, in `tab=` or `page=`, read as their new page and are marked to be replaced', () => {
        expect(LEGACY_ACADEMY_TABS).toEqual({
            'my-learning': 'learning', catalog: 'catalogue', 'my-schedule': 'learning', courses: 'courses', schedule: 'runs',
            requests: 'instruction', signoff: 'signoff', reporting: 'records', sessions: 'runs', approvals: 'signoff', certify: 'signoff',
        });
        for (const [word, page] of Object.entries(LEGACY_ACADEMY_TABS)) {
            expect(parseAddress(`?view=academy&tab=${word}`), word).toMatchObject({ view: 'academy', academyPage: page, academyLegacy: true });
            const asPage = parseAddress(`?view=academy&page=${word}`);
            expect(asPage.academyPage, word).toBe(page);
            // `courses` and `signoff` were tab ids and are pages now: named as a page they are no correction.
            expect(asPage.academyLegacy, word).toBe(word === 'courses' || word === 'signoff' ? undefined : true);
            expect(formatAddress('/', { view: 'academy', academyPage: page })).toBe(`/?view=academy&page=${page}`);
        }
        // An old word riding beside a page, or a tab on anything but a run, is dropped from the address (written back without it).
        expect(parseAddress('?view=academy&page=runs&tab=schedule')).toMatchObject({ academyPage: 'runs', academyLegacy: true });
        expect(parseAddress(`?view=academy&enrolment=${U}&tab=grid`).academyLegacy).toBe(true);
        expect(parseAddress(`?view=academy&run=${U}&tab=roster`).academyLegacy).toBeUndefined();
        expect(parseAddress('?view=academy&page=nowhere')).toMatchObject({ view: 'academy', academyLegacy: true });
        expect(parseAddress('?view=academy&page=nowhere').academyPage).toBeUndefined();
    });
});

describe('lib/academyLinks: the one builder writes exactly what the parser reads', () => {
    it('every link round-trips, byte for byte', () => {
        const links = [
            ...ACADEMY_PAGES.map((p) => academyPageLink(p)),
            academyCourseLink(U), academyCourseLink(U, 'build'), academyCourseLink(U, 'run'), academyCourseLink(U, 'record'),
            academyRunLink(U), academyRunLink(U, 'roster'), academyRunLink(U, 'grid'), academyEnrolmentLink(U), trainingRecordLink(42), trainingRecordLink('42', 7),
        ];
        for (const link of links) {
            const read = parseAddress(link);
            expect(read.view, link).toBe('academy');
            expect(read.academyLegacy, link).toBeUndefined();
            expect(formatAddress('', read), link).toBe(link);
        }
        expect(academyRunLink(U, 'roster')).toBe(academyRunLink(U));
        expect(academyCourseLink(U.toUpperCase())).toBe(`?view=academy&course=${U}`);
    });

    it('your own training record is your record\'s Learning tab; a bad id is the bare view (the landing)', () => {
        expect(trainingRecordLink(7, 7)).toBe(OWN_TRAINING_RECORD_LINK);
        expect(parseAddress(OWN_TRAINING_RECORD_LINK)).toMatchObject({ view: 'me', tab: 'learning' });
        expect(trainingRecordLink(42, 7)).toBe('?view=academy&member=42');
        expect(academyCourseLink('12')).toBe('academy');
        expect(academyRunLink('not-a-run')).toBe('academy');
        expect(academyEnrolmentLink('')).toBe('academy');
        expect(trainingRecordLink(-1)).toBe('academy');
        expect(trainingRecordLink(1.5)).toBe('academy');
    });
});

describe('the boot and the shell', () => {
    it('`?view=academy&tab=catalog` lands on the Catalogue and the entry is REPLACED, never a new one', async () => {
        setUrl('/?view=academy&tab=catalog');
        const before = window.history.length;
        mount();
        await waitFor(() => expect(here()).toBe('/?view=academy&page=catalogue'));
        expect(screen.getByTestId('body-catalogue-page')).toBeInTheDocument();
        expect(window.history.length).toBe(before);
    });

    it('The address wins over the v15 hub\'s stored tab: a stored Schedule never steers Learning, and Learning draws one strip', async () => {
        localStorage.setItem('academy_active_tab', 'my-schedule');
        setUrl('/?view=academy&page=catalogue');
        mount();
        await waitFor(() => expect(screen.getByTestId('body-catalogue-page')).toBeInTheDocument());
        expect(here()).toBe('/?view=academy&page=catalogue');
        await act(async () => { screen.getByRole('tab', { name: 'Learning' }).click(); });
        await waitFor(() => expect(here()).toBe('/?view=academy&page=learning'));
        expect(screen.getByTestId('body-learning-page')).toBeInTheDocument();
        expect(screen.queryByTestId('body-my-schedule')).toBeNull();
        expect(screen.getAllByRole('tablist')).toHaveLength(1);
    });

    it('the bare view lands each hat on its page, written in place (no extra entry)', async () => {
        for (const [perms, page, bodyId] of [[MEMBER, 'learning', 'learning-page'], [INSTRUCTOR, 'instruction', 'instruction-page'], [MANAGER, 'signoff', 'signoff-page']] as const) {
            gate.perms = new Set(perms);
            setUrl('/?view=academy');
            const before = window.history.length;
            const r = mount();
            await waitFor(() => expect(here(), page).toBe(`/?view=academy&page=${page}`));
            expect(screen.getByTestId(`body-${bodyId}`)).toBeInTheDocument();
            expect(window.history.length).toBe(before);
            r.unmount();
        }
    });

    it('a page the viewer cannot open is corrected to their landing in place', async () => {
        setUrl('/?view=academy&page=records');
        mount();
        await waitFor(() => expect(here()).toBe('/?view=academy&page=learning'));
        expect(screen.queryByTestId('body-records-page')).toBeNull();
    });

    it('A training record is its own record page; the address stands, and the reader decides who reads it', async () => {
        // An instructor too: the reader admits one of a run the member is on, so the shell never corrects it away.
        for (const perms of [MANAGER, INSTRUCTOR]) {
            gate.perms = new Set(perms);
            setUrl('/?view=academy&member=42');
            const r = mount();
            await waitFor(() => expect(screen.getByTestId('body-training-record')).toHaveAttribute('data-member', '42'));
            expect(here()).toBe('/?view=academy&member=42');
            expect(where()).toBe('academy:records:member');
            expect(screen.queryByTestId('body-records-page')).toBeNull();
            r.unmount();
        }
    });

    it('A run is its own record page, on its roster or (tab=grid) its grid; the address stands', async () => {
        gate.perms = new Set(INSTRUCTOR);
        setUrl(`/?view=academy&run=${U}&tab=grid`);
        mount();
        await waitFor(() => expect(screen.getByTestId('body-run-record')).toHaveAttribute('data-tab', 'grid'));
        expect(here()).toBe(`/?view=academy&run=${U}&tab=grid`);
        expect(screen.queryByTestId('body-runs-page')).toBeNull();
    });

    it('a Client is refused by the Client ROLE ID, whatever it holds; so is a viewer with the Academy off', async () => {
        gate.perms = new Set(MANAGER);
        gate.client = true;
        const a = mount();
        await click('link-catalogue');
        expect(addToast).toHaveBeenCalled();
        expect(screen.queryByTestId('body-catalogue-page')).toBeNull();
        a.unmount();
        addToast.mockReset();
        gate.client = false;
        gate.on = false;
        mount();
        await click('link-catalogue');
        expect(addToast).toHaveBeenCalled();
    });
});

describe('moving, Back and the old ways in', () => {
    it('walking in is ONE entry at the landing; Back leaves the Academy', async () => {
        mount();
        await click('go-dashboard');
        const before = window.history.length;
        await click('go-academy');
        await waitFor(() => expect(here()).toBe('/?view=academy&page=learning'));
        expect(window.history.length).toBe(before + 1);
        // Walking in again on the landing is no entry at all: the bare view is never written.
        await click('go-academy');
        await waitFor(() => expect(where()).toBe('academy:learning:'));
        expect(window.history.length).toBe(before + 1);
        await back();
        await waitFor(() => expect(where()?.startsWith('dashboard')).toBe(true));
    });

    it('a bell row naming a page opens it; one naming an old tab opens its new page', async () => {
        gate.perms = new Set(MANAGER);
        mount();
        await click('link-catalogue');
        await waitFor(() => expect(here()).toBe('/?view=academy&page=catalogue'));
        await click('link-old-reporting');
        await waitFor(() => expect(here()).toBe('/?view=academy&page=records'));
        expect(screen.getByTestId('body-records-page')).toBeInTheDocument();
    });

    it('⌘K\'s New course opens Courses, then the form, once; the address never carries it', async () => {
        gate.perms = new Set(INSTRUCTOR);
        mount();
        await click('act-course');
        await waitFor(() => expect(screen.getByTestId('body-courses')).toHaveAttribute('data-creating', 'yes'));
        expect(here()).toBe('/?view=academy&page=courses');
    });

    it('a member is never handed the form: the flow is an instructor\'s, and Courses is not theirs to open', async () => {
        mount();
        await click('act-course');
        await waitFor(() => expect(here()).toBe('/?view=academy&page=learning'));
        expect(screen.queryByTestId('body-courses')).toBeNull();
    });

    it('the v15 hub\'s stored tab is read once as its page, then removed: the next walk-in is the landing', async () => {
        gate.perms = new Set(MANAGER);
        localStorage.setItem('academy_active_tab', 'reporting');
        setUrl('/?view=academy');
        mount();
        await waitFor(() => expect(here()).toBe('/?view=academy&page=records'));
        expect(localStorage.getItem('academy_active_tab')).toBeNull();
        await click('go-academy');
        await waitFor(() => expect(here()).toBe('/?view=academy&page=signoff'));
    });
});
