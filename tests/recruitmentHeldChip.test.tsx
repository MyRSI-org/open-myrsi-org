import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup, waitFor, fireEvent, screen } from '@testing-library/react';
import RecruitmentPage, { type RecruitmentPageProps } from '../components/views/peopleOps/recruitment/RecruitmentPage';
import type { RecruitmentFilter, RecruitmentRead, RecruitmentRowView } from '../components/views/peopleOps/peopleOpsClient';
import { recruitmentQuery } from '../components/views/peopleOps/peopleOpsClient';

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));

// The Recruitment board's ON HOLD outcome counted the held applicants and led nowhere. The chip now opens the List filtered
// to held (a held filter read in SQL, `state=held`), and the page's FilterBar carries the same held facet.

const S = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const C = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const STAGES = [
    { id: S(1), name: 'Applied', stageType: 'review', position: 0, dueDays: 7 },
    { id: S(2), name: 'Screening', stageType: 'screening', position: 1, dueDays: null },
];
const NOW = Date.parse('2026-10-18T12:00:00Z');
const row = (n: number, over: Partial<RecruitmentRowView> = {}): RecruitmentRowView => ({
    id: C(n), withheld: false, level: 'full', canWrite: true, kind: 'application', tier: 'routine',
    subject: { userId: null, name: `Applicant ${n}`, handle: `applicant_${n}` }, ladderStage: null, stageId: S(1), ownerId: null,
    outcome: null, createdAt: new Date(NOW - 86_400_000).toISOString(), stageDueAt: null, overdue: false,
    card: { source: 'discord' as never, vacancyId: null, matchMet: null, matchTotal: null, sponsorship: 'none', stageEnteredAt: null, priorBan: null },
    ...over,
});

const load = vi.fn(async (f: RecruitmentFilter): Promise<RecruitmentRead> => ({
    rows: f.state === 'held' ? [row(2, { outcome: 'on_hold' })] : [row(1), row(2, { outcome: 'on_hold' })], next: null, stages: STAGES,
}));

function page() {
    const props: RecruitmentPageProps = {
        load, act: vi.fn(async () => ({})), now: NOW, timeZone: 'UTC', can: (p) => p === 'hr:recruiter', openings: [], positionsOf: () => [],
        memberCount: 10, memberLimit: 20, cooldownDays: 14, onOpen: vi.fn(), onToast: vi.fn(),
    };
    return render(<RecruitmentPage {...props} />);
}

beforeEach(() => { cleanup(); load.mockClear(); });

describe("the board's ON HOLD outcome opens the held applicants", () => {
    it('the chip is a control: it opens the List, read with the held filter, showing the held applicant only', async () => {
        const { container } = page();
        const chip = await waitFor(() => {
            const el = container.querySelector('[data-stage-outcome="on_hold"]') as HTMLButtonElement | null;
            expect(el).not.toBeNull();
            return el as HTMLButtonElement;
        });
        expect(chip.tagName).toBe('BUTTON');
        expect(chip).toHaveTextContent('On hold 1');
        fireEvent.click(chip);
        await waitFor(() => expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ view: 'list', state: 'held' }), expect.any(Number), null));
        await waitFor(() => expect(screen.getByRole('table', { name: 'Applications on hold' })).toBeInTheDocument());
        expect(screen.getByText('Applicant 2')).toBeInTheDocument();
        expect(screen.queryByText('Applicant 1')).toBeNull();
        expect(screen.getByRole('button', { name: 'State On hold' })).toBeInTheDocument();
    });

    it("the FilterBar's State facet sets and clears the held filter (the board draws no held card, so On hold opens the List)", async () => {
        page();
        await waitFor(() => expect(load).toHaveBeenCalled());
        fireEvent.click(screen.getByRole('button', { name: 'State Any' }));
        fireEvent.click(await screen.findByRole('menuitemradio', { name: 'On hold' }));
        await waitFor(() => expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ view: 'list', state: 'held' }), expect.any(Number), null));
        expect(screen.getByRole('radio', { name: 'List' })).toBeChecked();
        fireEvent.click(screen.getByRole('button', { name: 'State On hold' }));
        fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Any' }));
        await waitFor(() => expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ view: 'list', state: null }), expect.any(Number), null));
    });

    it("A card's interview line wears the kit's info tint (bg-info/10, as the info Chip), never the class nothing makes", async () => {
        const loadInterviews = vi.fn(async () => ({
            rows: [{ id: 'iv-1', withheld: false as const, applicationId: C(1), candidateName: 'Applicant 1', scheduledAt: '2026-10-19T18:00:00Z', completedAt: null, status: null, templateId: null, interviewerId: null, panelIds: [], mayWrite: true, mayView: true }],
            next: null,
        }));
        const props: RecruitmentPageProps = {
            load, loadInterviews, act: vi.fn(async () => ({})), now: NOW, timeZone: 'UTC', can: (p) => p === 'hr:recruiter', openings: [], positionsOf: () => [],
            memberCount: 10, memberLimit: 20, cooldownDays: 14, onOpen: vi.fn(), onToast: vi.fn(),
        };
        const { container } = render(<RecruitmentPage {...props} />);
        const line = await waitFor(() => {
            const el = container.querySelector('[data-card-interview]');
            expect(el).not.toBeNull();
            return el as HTMLElement;
        });
        expect(line).toHaveClass('bg-info/10', 'text-info');
        expect(line).not.toHaveClass('bg-info-soft');
    });

    it('the read asks the server for state=held only when the filter is on', () => {
        const f: RecruitmentFilter = { view: 'list', q: '', vacancyId: null, source: null, state: 'held' };
        expect(recruitmentQuery(f, 25, null)).toBe('people_recruitment&view=list&limit=25&state=held');
        expect(recruitmentQuery({ ...f, state: null }, 25, null)).toBe('people_recruitment&view=list&limit=25');
    });
});
