import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, within, waitFor } from '@testing-library/react';

// =============================================================================
// The Academy shell's one count, without the v15 staff bundle (`academy`, retired: 410). A Learning Manager's Sign-off tab
// counts the courses in review from academy_courses' exact review partition, reads it again on each academy_update
// (DataCoreContext's relay), and draws no count when the read failed, never one it could not tell. An instructor, who draws
// no Sign-off, reads nothing. Driven through the real NavigationProvider and the shell; the pages are stand-ins.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    reads: [] as string[],
    answer: (() => null) as () => unknown,
}));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { id: 3, name: 'Pilot Three', roleId: 2 }, hasPermission: (p: string) => permissionSatisfied([...h.perms], p) }) };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { academy: { enabled: true } }, clientRoleId: 1 }, isFetching: {} }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../services/apiService', () => ({
    default: { getStateSubset: async (subset: string) => { h.reads.push(subset); return h.answer(); } },
}));
const body = (id: string) => () => <div data-testid={`body-${id}`} />;
for (const [path, id] of [
    ['learning/LearningPage', 'learning'], ['learning/CataloguePage', 'catalogue'], ['courses/CoursesPage', 'courses'],
    ['workspace/CourseWorkspace', 'workspace'], ['course/CoursePage', 'course'], ['player/EnrolmentPlayer', 'player'],
    ['runs/RunsPage', 'runs'], ['runs/RunRecord', 'run'], ['instruction/InstructionPage', 'instruction'],
    ['signoff/SignOffPage', 'signoff'], ['records/RecordsPage', 'records'], ['transcript/TrainingRecord', 'transcript'],
] as const) vi.doMock(`../components/views/academy/${path}`, () => ({ default: body(id) }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
const { ACADEMY_UPDATE_EVENT } = await import('../components/views/academy/shell/academyShellModel');
const AcademyView = (await import('../components/views/academy/shell/AcademyView')).default;

function Shell() {
    const nav = useNavigation();
    React.useEffect(() => { nav.openAcademy('signoff'); }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return nav.activeView === 'academy' ? <AcademyView /> : null;
}
const page = (review: number) => ({
    academyCourses: [], academyCoursesMeta: { cap: 1, returned: 0, saturated: false, oldestIncludedAt: null }, academyCoursesNext: null,
    academyCoursesCounts: { draft: 2, review, published: 4, running: 1, archived: 0 },
});
const signOffTab = () => within(screen.getByRole('tablist', { name: 'Oversight pages' })).getByRole('tab', { name: /Sign-off/ });
const COUNT_READ = 'academy_courses&limit=1';

beforeEach(() => {
    h.perms = new Set(['academy:view', 'academy:manage']);
    h.reads = [];
    h.answer = () => page(3);
    try { localStorage.clear(); } catch { /* jsdom without storage */ }
});

describe('the Sign-off count, off academy_courses', () => {
    it('a Learning Manager: the review partition, never the retired bundle', async () => {
        render(<NavigationProvider><Shell /></NavigationProvider>);
        await waitFor(() => expect(signOffTab()).toHaveTextContent('3'));
        expect(h.reads).toEqual([COUNT_READ]);
        expect(h.reads).not.toContain('academy');
    });

    it('reads again on each academy_update relay', async () => {
        render(<NavigationProvider><Shell /></NavigationProvider>);
        await waitFor(() => expect(signOffTab()).toHaveTextContent('3'));
        h.answer = () => page(5);
        await act(async () => { window.dispatchEvent(new CustomEvent(ACADEMY_UPDATE_EVENT, { detail: {} })); });
        await waitFor(() => expect(signOffTab()).toHaveTextContent('5'));
        expect(h.reads).toEqual([COUNT_READ, COUNT_READ]);
    });

    it('a failed read draws no count; the next good read draws it', async () => {
        h.answer = () => null;
        render(<NavigationProvider><Shell /></NavigationProvider>);
        await waitFor(() => expect(h.reads).toHaveLength(1));
        expect(signOffTab().textContent?.trim()).toBe('Sign-off');
        h.answer = () => page(2);
        await act(async () => { window.dispatchEvent(new CustomEvent(ACADEMY_UPDATE_EVENT, { detail: {} })); });
        await waitFor(() => expect(signOffTab()).toHaveTextContent('2'));
    });

    // Sweep: two reads in flight, the older answering last, never draws the older count.
    it('an older read that answers after a newer one is dropped: the newest count stands', async () => {
        let release: (v: unknown) => void = () => undefined;
        h.answer = () => new Promise((r) => { release = r; });
        render(<NavigationProvider><Shell /></NavigationProvider>);
        await waitFor(() => expect(h.reads).toHaveLength(1));
        const slow = release;
        h.answer = () => page(5);
        await act(async () => { window.dispatchEvent(new CustomEvent(ACADEMY_UPDATE_EVENT, { detail: {} })); });
        await waitFor(() => expect(signOffTab()).toHaveTextContent('5'));
        await act(async () => { slow(page(9)); });
        expect(signOffTab()).toHaveTextContent('5');
        expect(signOffTab()).not.toHaveTextContent('9');
    });

    it('an instructor draws no Sign-off and reads no count', async () => {
        h.perms = new Set(['academy:view', 'academy:instruct']);
        render(<NavigationProvider><Shell /></NavigationProvider>);
        await waitFor(() => expect(document.querySelector('[data-academy-page]')).not.toBeNull());
        await act(async () => { window.dispatchEvent(new CustomEvent(ACADEMY_UPDATE_EVENT, { detail: {} })); });
        expect(h.reads).toEqual([]);
    });
});
