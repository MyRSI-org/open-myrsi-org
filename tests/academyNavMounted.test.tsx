import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, within } from '@testing-library/react';

// =============================================================================
// The vision rule on the Academy's one navigation: every entry opens a mounted body, and every v15 tab without a v16 page
// stays reachable. One strip per page: no inner strip. Driven through the real NavigationProvider and the Academy shell; the
// bodies are stand-ins.
// =============================================================================

const { gate } = vi.hoisted(() => ({ gate: { perms: new Set<string>(), client: false } }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { id: 3, name: 'Pilot Three', roleId: gate.client ? 1 : 2 }, hasPermission: (p: string) => permissionSatisfied([...gate.perms], p) }) };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { academy: { enabled: true } }, clientRoleId: 1 }, isFetching: {} }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
const body = (id: string) => () => <div data-testid={`body-${id}`} />;
vi.mock('../components/views/academy/learning/LearningPage', () => ({ default: body('learning-page') }));
vi.mock('../components/views/academy/learning/CataloguePage', () => ({ default: body('catalogue-page') }));
vi.mock('../components/views/academy/courses/CoursesPage', () => ({ default: body('courses-page') }));
vi.mock('../components/views/academy/workspace/CourseWorkspace', () => ({ default: body('course-workspace') }));
vi.mock('../components/views/academy/course/CoursePage', () => ({ default: body('course-page') }));
vi.mock('../components/views/academy/player/EnrolmentPlayer', () => ({ default: body('enrolment-player') }));
vi.mock('../components/views/academy/runs/RunsPage', () => ({ default: body('runs-page') }));
vi.mock('../components/views/academy/runs/RunRecord', () => ({ default: body('run-record') }));
vi.mock('../components/views/academy/instruction/InstructionPage', () => ({ default: body('instruction-page') }));
vi.mock('../components/views/academy/signoff/SignOffPage', () => ({ default: body('signoff-page') }));
vi.mock('../components/views/academy/records/RecordsPage', () => ({ default: body('records-page') }));
vi.mock('../components/views/academy/transcript/TrainingRecord', () => ({ default: body('training-record') }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import { ACADEMY_PAGES, LEGACY_ACADEMY_TABS, type AcademyPage } from '../lib/addressable';
import { ACADEMY_V15_TABS, ACADEMY_PAGES_BUILT, academyRecordBuilt, interimTabsOf } from '../components/views/academy/shell/academyShellModel';

const AcademyView = (await import('../components/views/academy/shell/AcademyView')).default;
const REC = '0b8e6c1a-2f4d-4c7b-9a1e-5d3f2b1c0a99';

function Probe() {
    const nav = useNavigation();
    return (
        <div>
            {ACADEMY_PAGES.map((p) => <button key={p} type="button" onClick={() => nav.openAcademy(p)}>{`open-${p}`}</button>)}
            <button type="button" onClick={() => nav.openAcademy(null, { record: { kind: 'course', id: REC } })}>open-course</button>
            <button type="button" onClick={() => nav.openAcademy(null, { record: { kind: 'course', id: REC, phase: 'build' } })}>open-workspace</button>
            <button type="button" onClick={() => nav.openAcademy(null, { record: { kind: 'enrolment', id: REC } })}>open-enrolment</button>
            <button type="button" onClick={() => nav.openAcademy(null, { record: { kind: 'run', id: REC } })}>open-run</button>
            <button type="button" onClick={() => nav.openAcademy(null, { record: { kind: 'member', id: '42' } })}>open-member</button>
        </div>
    );
}
function Shell() {
    const { activeView } = useNavigation();
    return activeView === 'academy' ? <AcademyView /> : null;
}
function Boot() {
    const nav = useNavigation();
    React.useEffect(() => { nav.setActiveView('academy'); }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return null;
}
const mount = () => render(<NavigationProvider><Boot /><Probe /><Shell /></NavigationProvider>);
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };
const shownPage = () => document.querySelector('[data-academy-page]')?.getAttribute('data-academy-page');
const bodies = () => Array.from(document.querySelectorAll('[data-testid^="body-"]')).map((b) => b.getAttribute('data-testid')!.slice('body-'.length));
const sectionRow = () => document.querySelector('[data-module-sections]') as HTMLElement | null;
const pageTabs = (section: string) => within(screen.getByRole('tablist', { name: `${section} pages` })).getAllByRole('tab').map((t) => t.textContent?.trim());

beforeEach(() => {
    gate.perms = new Set(['academy:view']);
    gate.client = false;
    try { localStorage.clear(); } catch { /* jsdom without storage */ }
});

describe('the model: no page without a body, no v15 tab without a page', () => {
    it('every v15 tab reads as exactly one page: its v16 screen, or its body mounted there; every page draws a body', () => {
        for (const tab of ACADEMY_V15_TABS) {
            const page = LEGACY_ACADEMY_TABS[tab];
            expect(page, tab).toBeDefined();
            expect(ACADEMY_PAGES_BUILT.has(page) || interimTabsOf(page).includes(tab), tab).toBe(true);
        }
        for (const page of ACADEMY_PAGES) {
            expect(ACADEMY_PAGES_BUILT.has(page) || interimTabsOf(page).length > 0, page).toBe(true);
        }
    });

    it('Every page is its v16 page, so no v15 body is mounted and no page draws a second strip', () => {
        expect([...ACADEMY_PAGES_BUILT].sort()).toEqual(['catalogue', 'courses', 'instruction', 'learning', 'records', 'runs', 'signoff']);
        for (const page of ACADEMY_PAGES) expect(interimTabsOf(page), page).toEqual([]);
        // The v15 Reporting tab reads as Records, its v16 page.
        expect(LEGACY_ACADEMY_TABS.reporting).toBe('records');
    });
});

describe('every entry opens a mounted body', () => {
    it('for each hat, each page it may open draws its body, and a manager reaches every v15 tab', async () => {
        const seen = new Set<string>();
        for (const [perms, pages] of [
            [['academy:view'], ['learning', 'catalogue']],
            [['academy:view', 'academy:instruct'], ['learning', 'catalogue', 'instruction', 'courses', 'runs']],
            [['academy:view', 'academy:manage'], [...ACADEMY_PAGES]],
        ] as Array<[string[], AcademyPage[]]>) {
            gate.perms = new Set(perms);
            const r = mount();
            for (const page of pages) {
                await click(screen.getByText(`open-${page}`));
                expect(shownPage(), `${perms.join(',')} ${page}`).toBe(page);
                const drawn = bodies();
                expect(drawn, `${perms.join(',')} ${page}`).toEqual([ACADEMY_PAGES_BUILT.has(page) ? `${page}-page` : interimTabsOf(page)[0]]);
                drawn.forEach((b) => seen.add(b));
                // One strip on every page: its own page tabs (or none), never the hub's inner strip.
                expect(screen.queryAllByRole('tablist').length, `${perms.join(',')} ${page}`).toBeLessThanOrEqual(1);
            }
            r.unmount();
        }
        // Every v15 tab is reachable: its body, or the v16 page it reads as.
        const reached = ACADEMY_V15_TABS.filter((t) => seen.has(t) || seen.has(`${LEGACY_ACADEMY_TABS[t]}-page`));
        expect(reached.sort()).toEqual([...ACADEMY_V15_TABS].sort());
        expect(seen.has('learning-page') && seen.has('catalogue-page')).toBe(true);
    });

    it("a new page opens at the top of the shell's scroller; a re-render on the same page keeps the reader where they were", async () => {
        gate.perms = new Set(['academy:view']);
        mount();
        await click(screen.getByText('open-learning'));
        const scroller = document.querySelector('[data-shell-scroller]') as HTMLElement;
        scroller.scrollTop = 480;
        await click(screen.getByText('open-learning'));
        expect(scroller.scrollTop).toBe(480);
        await click(screen.getByText('open-catalogue'));
        expect(shownPage()).toBe('catalogue');
        expect(document.querySelector('[data-shell-scroller]')).toBe(scroller);
        expect(scroller.scrollTop).toBe(0);
        // The scroller carries the house gutter; inside it the body keeps to the one module cap.
        const capped = (document.querySelector('[data-shell-scroller]') as HTMLElement).firstElementChild as HTMLElement;
        expect(capped).toHaveAttribute('data-page-body', 'default');
        expect(capped).toHaveClass('mx-auto', 'max-w-[1480px]');
        expect(document.querySelector('[data-shell-scroller]')).toHaveClass('px-4', 'md:px-8');
    });

    it('a member: one section, so no section row, its two pages as page tabs; a page it may not open lands on Learning', async () => {
        mount();
        await act(async () => undefined);
        expect(screen.getByRole('heading', { level: 1, name: 'Academy' })).toBeInTheDocument();
        expect(sectionRow()).toBeNull();
        expect(pageTabs('Learning')).toEqual(['Learning', 'Catalogue']);
        await click(screen.getByText('open-signoff'));
        expect(shownPage()).toBe('learning');
        expect(bodies()).toEqual(['learning-page']);
    });

    it('a member: the one section names the page open beside the title, so Catalogue never reads as Learning', async () => {
        const here = () => document.querySelector('[data-module-here]')?.textContent ?? null;
        mount();
        await act(async () => undefined);
        expect(here()).toBe('Learning');
        await click(screen.getByText('open-catalogue'));
        expect(shownPage()).toBe('catalogue');
        expect(here()).toBe('Catalogue');
        expect(screen.getByRole('tab', { name: 'Catalogue' })).toHaveAttribute('aria-selected', 'true');
    });

    it('an instructor has a section row, so nothing is named beside the title and Learning stays the section\'s word', async () => {
        gate.perms = new Set(['academy:view', 'academy:instruct']);
        mount();
        await click(screen.getByText('open-catalogue'));
        expect(shownPage()).toBe('catalogue');
        expect(document.querySelector('[data-module-here]')).toBeNull();
        expect(sectionRow()?.querySelector('[aria-current="page"]')?.textContent).toContain('Learning');
    });

    it('a Learning Manager: Learning, Teaching, Oversight, nothing greyed; the landing is Sign-off', async () => {
        gate.perms = new Set(['academy:view', 'academy:manage']);
        mount();
        await act(async () => undefined);
        const names = Array.from(sectionRow()?.querySelectorAll('a, button') ?? []).map((b) => b.querySelector('span:not([data-section-count])')?.textContent ?? '');
        expect(names).toEqual(['Learning', 'Teaching', 'Oversight']);
        expect(sectionRow()!.querySelector('[disabled], [aria-disabled="true"]')).toBeNull();
        expect(shownPage()).toBe('signoff');
        expect(bodies()).toEqual(['signoff-page']);
    });

    it('The course page, the player, the course workspace, the run and the training record are records that mount their own screens', async () => {
        expect(academyRecordBuilt({ kind: 'course', id: REC })).toBe(true);
        expect(academyRecordBuilt({ kind: 'enrolment', id: REC })).toBe(true);
        expect(academyRecordBuilt({ kind: 'course', id: REC, phase: 'build' })).toBe(true);
        // A run is its own record page.
        expect(academyRecordBuilt({ kind: 'run', id: REC })).toBe(true);
        // A member's training record is its own record page.
        expect(academyRecordBuilt({ kind: 'member', id: '42' })).toBe(true);
        gate.perms = new Set(['academy:view', 'academy:instruct']);
        mount();
        await click(screen.getByRole('button', { name: 'open-course' }));
        expect(bodies()).toEqual(['course-page']);
        expect(document.querySelector('[data-academy-record]')?.getAttribute('data-academy-record')).toBe('course');
        await click(screen.getByRole('button', { name: 'open-enrolment' }));
        expect(bodies()).toEqual(['enrolment-player']);
        // A course with a phase is its workspace, a record page of its own, never the Courses list under it.
        await click(screen.getByRole('button', { name: 'open-workspace' }));
        expect(bodies()).toEqual(['course-workspace']);
        expect(document.querySelector('[data-academy-record]')?.getAttribute('data-academy-record')).toBe('course');
        expect(document.querySelector('[data-academy-page]')).toBeNull();
        // A run is its record page, the Runs list never under it.
        await click(screen.getByRole('button', { name: 'open-run' }));
        expect(bodies()).toEqual(['run-record']);
        expect(document.querySelector('[data-academy-record]')?.getAttribute('data-academy-record')).toBe('run');
        // A training record is its record page, never Records under it (the reader decides who reads it).
        await click(screen.getByRole('button', { name: 'open-member' }));
        expect(bodies()).toEqual(['training-record']);
        expect(document.querySelector('[data-academy-record]')?.getAttribute('data-academy-record')).toBe('member');
        expect(document.querySelector('[data-academy-page]')).toBeNull();
    });

    it('Courses carries New course, the header\'s one verb, only for whoever may start one', async () => {
        gate.perms = new Set(['academy:view', 'academy:instruct']);
        const r = mount();
        await click(screen.getByText('open-courses'));
        expect(shownPage()).toBe('courses');
        expect(screen.getByTestId('academy-new-course')).toHaveTextContent('New course');
        await click(screen.getByText('open-instruction'));
        expect(screen.queryByTestId('academy-new-course')).toBeNull();
        r.unmount();
        gate.perms = new Set(['academy:view']);
        mount();
        await click(screen.getByText('open-courses'));
        expect(shownPage()).toBe('learning');
        expect(screen.queryByTestId('academy-new-course')).toBeNull();
    });

    it('a Client is refused whatever it holds, and no body is mounted', async () => {
        gate.perms = new Set(['academy:view', 'academy:manage']);
        gate.client = true;
        mount();
        await act(async () => undefined);
        expect(screen.getByTestId('academy-refused')).toBeInTheDocument();
        expect(bodies()).toEqual([]);
    });
});
