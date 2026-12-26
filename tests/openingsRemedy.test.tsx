import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, within } from '@testing-library/react';
import OpeningsPage from '../components/views/peopleOps/openings/OpeningsPage';
import {
    REMEDY_UNAVAILABLE_WORDS, intakeDayWords, landOpenings, type MyApplicationsView, type Names, type OpeningsRead,
} from '../components/views/peopleOps/openings/openingsModel';
import { academyCourseLink } from '../lib/academyLinks';
import { NEEDS_REVIEW_WORDS } from '../lib/certCurrency';
import type { JobPosting } from '../types';
import type { RequirementGap } from '../lib/structure/requirements';

// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));

// =============================================================================
// Openings' certificate gap names its remedy from `people_openings`' `peopleOpeningsRemedies` (sent only while the
// Academy is on and the member holds academy:view); "Medic I · next intake Sat 19 Oct · Book the course", the link
// opening the course page. The band is its own: unread, the gap says so (never "no course"); a band not sent keeps
// the v15 words; a certificate no published course awards says so; a stale holding still needs review.
// =============================================================================

const NOW = Date.parse('2026-10-10T12:00:00Z');
const COURSE = '00000000-0000-4000-8000-0000000000c1';
const RUN = '00000000-0000-4000-8000-0000000000a1';
const STARTS = '2026-10-17T12:00:00Z';
const NAMES: Names = {
    units: new Map(), ranks: new Map(), specialisations: new Map(),
    certifications: new Map([[11, 'Field Medic I'], [12, 'Rescue Pilot'], [13, 'Flight Basics']]),
};
const opening = (gaps: RequirementGap[]): JobPosting => ({
    id: 'o1', title: 'Medevac lead', department: 'Rescue', description: '', requirements: [],
    status: 'Open' as JobPosting['status'], createdAt: '2026-10-01T00:00:00Z', mode: 'open', seats: 1, closesAt: null, commitment: null, readerLabel: null,
    inheritedRequirements: { state: 'ok', data: { unitId: null, minRankId: null, requirements: [
        { kind: 'certification', certificationId: 11 }, { kind: 'certification', certificationId: 12 }, { kind: 'certification', certificationId: 13 },
    ] } },
    viewerMatch: { met: 3 - gaps.length, of: 3, gaps },
});
const REMEDY = { certificationId: 11, courseId: COURSE, courseTitle: 'Medic I', nextIntake: { sessionId: RUN, title: 'Intake 4', startsAt: STARTS, endsAt: null, location: null, seatsLeft: 3 } };
const wire = (remedies?: unknown) => ({
    peopleOpenings: [opening([{ kind: 'certification', certificationId: 11 }, { kind: 'certification', certificationId: 12 }, { kind: 'certification', certificationId: 13, stale: true }])],
    peopleOpeningsMeta: null, peopleOpeningsAudience: 'member', peopleOpeningsPolicy: { general: false, named: true, sponsorship: 'not_required' },
    ...(remedies === undefined ? {} : { peopleOpeningsRemedies: remedies }),
});

const onOpenCourse = vi.fn();
const renderPage = (data: unknown, open: ((id: string) => void) | undefined = onOpenCourse) => {
    const read: OpeningsRead = landOpenings(data);
    const mine: MyApplicationsView = { rows: [], stages: new Map() };
    return render(
        <OpeningsPage load={async () => read} loadMine={async () => mine} act={vi.fn()} now={NOW} names={NAMES} can={() => false}
            onToast={vi.fn()} confirm={async () => true} onOpenCourse={open} />,
    );
};
const shortLine = async (label: string) => {
    const card = await screen.findByTestId('opening-card');
    const line = [...card.querySelectorAll('[data-requirement="short"]')].find((l) => l.textContent?.includes(label)) as HTMLElement;
    expect(line, label).toBeTruthy();
    return line;
};

beforeEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Openings: a certificate gap\'s course remedy', () => {
    it('names the course that awards it and its next intake, and Book the course opens the course page', async () => {
        renderPage(wire({ state: 'ok', data: { 11: REMEDY } }));
        const medic = await shortLine('Field Medic I');
        expect(within(medic).getByTestId('opening-remedy')).toHaveTextContent(`Medic I · next intake ${intakeDayWords(STARTS)} · Book the course`);
        expect(intakeDayWords(STARTS)).toBe('Sat 17 Oct');
        const book = within(medic).getByRole('link', { name: 'Book the course: Medic I' });
        expect(book).toHaveAttribute('href', academyCourseLink(COURSE));
        fireEvent.click(book);
        expect(onOpenCourse).toHaveBeenCalledWith(COURSE);
    });

    it('a certificate no published course awards says so, with no link; a stale holding still needs review', async () => {
        renderPage(wire({ state: 'ok', data: { 11: REMEDY } }));
        const pilot = await shortLine('Rescue Pilot');
        expect(pilot).toHaveTextContent('No course awards it yet.');
        expect(within(pilot).queryByRole('link')).toBeNull();
        const basics = await shortLine('Flight Basics');
        expect(basics).toHaveTextContent(`${NEEDS_REVIEW_WORDS}: an awarder can confirm you still hold it.`);
        expect(within(basics).queryByRole('link')).toBeNull();
    });

    it('an intake not yet dated, or none open, is said; the course is still booked from its page', async () => {
        renderPage(wire({ state: 'ok', data: { 11: { ...REMEDY, nextIntake: null } } }));
        const medic = await shortLine('Field Medic I');
        expect(medic).toHaveTextContent('Medic I · no intake open yet · Book the course');
    });

    it('a remedies band that could not be read says so on each certificate gap, never "no course"', async () => {
        renderPage(wire({ state: 'unavailable' }));
        expect(await shortLine('Field Medic I')).toHaveTextContent(REMEDY_UNAVAILABLE_WORDS);
        expect(await shortLine('Rescue Pilot')).toHaveTextContent(REMEDY_UNAVAILABLE_WORDS);
        expect(screen.queryByTestId('opening-book-course')).toBeNull();
        cleanup();
        // A band not in its shape is that band unavailable, never a guess.
        renderPage(wire({ state: 'ok', data: { 11: { ...REMEDY, certificationId: 99 } } }));
        expect(await shortLine('Field Medic I')).toHaveTextContent(REMEDY_UNAVAILABLE_WORDS);
    });

    it('no band sent (the Academy off, or no academy:view) keeps the v15 words and offers no course', async () => {
        renderPage(wire());
        expect(await shortLine('Field Medic I')).toHaveTextContent('Earned through the Academy.');
        expect(screen.queryByTestId('opening-book-course')).toBeNull();
    });
});
