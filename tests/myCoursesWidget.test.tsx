import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';

// =============================================================================
// Home's My courses widget on `academy_learning`: the resume line (the course and the lesson by name, both tracks in
// words) opening the enrolment, and the next date you are on with your answer, opening Learning. A band that could not be
// read says so in its row and a read that failed whole is one row with Try again: never a 0, never a missing line read as
// "nothing". It reads academy_learning, never the v15 academy_my.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => iso, { date: (iso: string) => iso.slice(0, 10), time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } }),
    learning: null as unknown,
    fail: false,
    reads: [] as string[],
    openAcademy: vi.fn(),
    relay: null as null | (() => void),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            if (h.fail) throw Object.assign(new Error('down'), { status: 500 });
            return structuredClone({ academyLearning: h.learning });
        },
    },
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: h.openAcademy }) }));
vi.mock('../hooks/useAcademyMemberRelay', () => ({ useAcademyMemberRelay: (f: () => void) => { h.relay = f; } }));
vi.mock('../contexts/AuthContext', () => ({
    useFormatDate: () => h.fmt,
}));

import MyCoursesWidget from '../components/views/home/widgets/MyCoursesWidget';

const NOW = Date.parse('2026-10-21T12:00:00Z');
const E = '00000000-0000-4000-8000-0000000000e1';
const ok = <T,>(data: T) => ({ state: 'ok', data });
const resume = {
    enrollmentId: E, courseId: 'c', courseTitle: 'Field Medicine', lesson: { id: 1, title: 'Splints', minutes: 12 },
    lessonsDone: 9, lessonsTotal: 14, judged: { done: 1, total: 3 }, instructors: { people: [], more: false },
};
const run = { sessionId: 's', enrollmentId: E, courseId: 'c', courseTitle: 'Field Medicine', runTitle: 'Night lift', startsAt: '2026-10-21T19:30:00.000Z', endsAt: null, location: null, status: 'scheduled', answer: null };
const learning = (more: Record<string, unknown> = {}) => ({
    resume: ok(resume), dates: ok({ runs: [run], watches: [] }), asks: ok({ rows: [], meta: { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null } }),
    held: ok([]), counts: ok({ finished: 0, withdrawn: 0 }), ...more,
});
const rows = () => screen.queryAllByTestId('widget-row');
const mount = async () => {
    const r = render(<MyCoursesWidget size="S" now={NOW} />);
    // The wait is the kit's skeleton (bars, no words): the read has landed once the body draws words and the wait is gone.
    await waitFor(() => {
        expect(r.container.querySelector('[data-skeleton-rows]')).toBeNull();
        expect(r.container.textContent).not.toBe('');
    });
    return r;
};

beforeEach(() => {
    h.learning = learning();
    h.fail = false;
    h.reads = [];
    h.openAcademy.mockReset();
});

describe("Home's My courses widget", () => {
    it('reads academy_learning: the resume line names the lesson and both tracks, and opens the enrolment', async () => {
        await mount();
        expect(h.reads).toEqual(['academy_learning']);
        const [stopped, next] = rows();
        expect(stopped).toHaveTextContent('Field Medicine · Splints');
        expect(stopped).toHaveTextContent('9 OF 14 LESSONS TICKED · 1 OF 3 COMPETENCIES JUDGED');
        await act(async () => { stopped.click(); });
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'enrolment', id: E } });
        expect(next).toHaveTextContent('Field Medicine · Night lift');
        expect(next).toHaveTextContent('TODAY · 19:30 · NOT ANSWERED YET');
        await act(async () => { next.click(); });
        expect(h.openAcademy).toHaveBeenCalledWith('learning');
    });

    it('a band that could not be read says so in its row, never a 0 or a missing line; the other band still reads', async () => {
        h.learning = learning({ resume: { state: 'unavailable' } });
        await mount();
        expect(rows()[0]).toHaveTextContent('Where you stopped is unavailable. Try again.');
        expect(rows()[1]).toHaveTextContent('Night lift');
        expect(document.body.textContent).not.toMatch(/\b0 OF\b/);
    });

    it('a read that failed whole is one row, Unavailable in words; Try again reads again', async () => {
        h.fail = true;
        await mount();
        expect(rows()).toHaveLength(1);
        expect(rows()[0]).toHaveTextContent('Your courses are unavailable. Try again.');
        h.fail = false;
        await act(async () => { rows()[0].click(); });
        await waitFor(() => expect(rows()).toHaveLength(2));
        expect(h.reads).toEqual(['academy_learning', 'academy_learning']);
    });

    it('a read again that fails behind the rows keeps them and says so in a row, never silently', async () => {
        await mount();
        const before = rows().length;
        h.fail = true;
        await act(async () => { h.relay?.(); });
        await waitFor(() => expect(rows()[0]).toHaveTextContent("Your courses couldn't be read again. Try again."));
        expect(rows()).toHaveLength(before + 1);
    });

    it('nothing on, read and true: one line and nothing else', async () => {
        h.learning = learning({ resume: ok(null), dates: ok({ runs: [], watches: [] }) });
        const { container } = await mount();
        expect(rows()).toHaveLength(0);
        expect(container.children).toHaveLength(1);
        expect(container.firstElementChild?.tagName).toBe('P');
        expect(container.textContent).toBe("You're not on a course.");
    });
});
