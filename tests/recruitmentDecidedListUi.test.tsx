import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup, waitFor, fireEvent, screen, within } from '@testing-library/react';
import RecruitmentPage, { type RecruitmentPageProps } from '../components/views/peopleOps/recruitment/RecruitmentPage';
import { findApplicationCard, recruitmentQuery, type RecruitmentFilter, type RecruitmentRead, type RecruitmentRowView } from '../components/views/peopleOps/peopleOpsClient';
import { isDecided, listCaption, listEmptyWords, outcomeLabel } from '../components/views/peopleOps/recruitment/recruitmentModel';

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));

// (People Ops > Recruitment > List > Any). The List's Any is every application now: a decided one says its outcome where
// the stage is drawn, with no verb, and still opens its file. The State facet offers Open, On hold and Decided; the board
// draws the open applications alone, so On hold or Decided chosen on the board opens the List with it. Each state has its
// own empty words.

const S = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const C = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const STAGES = [
    { id: S(1), name: 'Applied', stageType: 'review', position: 0, dueDays: 7 },
    { id: S(2), name: 'Screening', stageType: 'screening', position: 1, dueDays: null },
];
const NOW = Date.parse('2026-12-08T12:00:00Z');
const row = (n: number, outcome: string | null): RecruitmentRowView => ({
    id: C(n), withheld: false, level: 'full', canWrite: true, kind: 'application', tier: 'routine',
    subject: { userId: null, name: `Applicant ${n}`, handle: `applicant_${n}` }, ladderStage: null, stageId: S(1), ownerId: null,
    outcome, createdAt: new Date(NOW - n * 86_400_000).toISOString(), stageDueAt: null, overdue: false,
    card: { source: 'discord' as never, vacancyId: null, matchMet: null, matchTotal: null, sponsorship: 'none', stageEnteredAt: null, priorBan: null },
});
const ROWS = [row(1, null), row(2, 'accepted'), row(3, 'declined'), row(4, 'withdrawn'), row(5, 'closed'), row(6, 'on_hold')];

/** The server's answer: the board the open and held ones whatever it is sent; the List every one, or its state's. */
function answer(f: RecruitmentFilter, rows: RecruitmentRowView[] = ROWS): RecruitmentRead {
    const pick = f.view === 'board' ? rows.filter((r) => r.outcome === null || r.outcome === 'on_hold')
        : f.state === 'open' ? rows.filter((r) => r.outcome === null)
            : f.state === 'held' ? rows.filter((r) => r.outcome === 'on_hold')
                : f.state === 'decided' ? rows.filter(isDecided)
                    : rows;
    return { rows: pick, next: null, stages: STAGES };
}

const load = vi.fn(async (f: RecruitmentFilter): Promise<RecruitmentRead> => answer(f));
const onOpen = vi.fn();

function page(over: Partial<RecruitmentPageProps> = {}) {
    const props: RecruitmentPageProps = {
        load, act: vi.fn(async () => ({})), now: NOW, timeZone: 'UTC', can: (p) => p === 'hr:recruiter', openings: [], positionsOf: () => [],
        memberCount: 10, memberLimit: 20, cooldownDays: 14, onOpen, onToast: vi.fn(), ...over,
    };
    return render(<RecruitmentPage {...props} />);
}
const pickState = async (from: string, to: string) => {
    fireEvent.click(screen.getByRole('button', { name: `State ${from}` }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: to }));
};
const rowOf = (name: string) => screen.getByText(name).closest('[role="row"]') as HTMLElement;
const toList = async () => {
    await waitFor(() => expect(load).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('radio', { name: 'List' }));
};

beforeEach(() => { cleanup(); load.mockClear(); load.mockImplementation(async (f) => answer(f)); onOpen.mockClear(); });

describe('the read asks for the state the facet holds', () => {
    it('Any sends no state; Open, On hold and Decided send theirs, on either view', () => {
        const f: RecruitmentFilter = { view: 'list', q: '', vacancyId: null, source: null, state: null };
        expect(recruitmentQuery(f, 25, null)).toBe('people_recruitment&view=list&limit=25');
        expect(recruitmentQuery({ ...f, state: 'open' }, 25, null)).toBe('people_recruitment&view=list&limit=25&state=open');
        expect(recruitmentQuery({ ...f, state: 'held' }, 25, null)).toBe('people_recruitment&view=list&limit=25&state=held');
        expect(recruitmentQuery({ ...f, state: 'decided' }, 25, null)).toBe('people_recruitment&view=list&limit=25&state=decided');
        expect(recruitmentQuery({ ...f, view: 'board', state: 'open' }, 25, null)).toBe('people_recruitment&view=board&state=open');
    });
});

describe('the State facet', () => {
    it('offers Any, Open, On hold and Decided, in that order', async () => {
        page();
        await waitFor(() => expect(load).toHaveBeenCalled());
        fireEvent.click(screen.getByRole('button', { name: 'State Any' }));
        const menu = await screen.findByRole('menu', { name: 'State' });
        expect(within(menu).getAllByRole('menuitemradio').map((o) => o.textContent?.trim())).toEqual(['Any', 'Open', 'On hold', 'Decided']);
    });

    it('Decided chosen on the board opens the List, read with the decided filter, showing the decided ones only', async () => {
        page();
        await waitFor(() => expect(screen.getByText('Applicant 1')).toBeInTheDocument());
        await pickState('Any', 'Decided');
        await waitFor(() => expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ view: 'list', state: 'decided' }), expect.any(Number), null));
        const table = await screen.findByRole('table', { name: 'Decided applications' });
        expect(screen.getByRole('radio', { name: 'List' })).toBeChecked();
        await waitFor(() => expect(within(table).getByText('Applicant 2')).toBeInTheDocument());
        expect(within(table).queryByText('Applicant 1')).toBeNull();
        expect(within(table).queryByText('Applicant 6')).toBeNull();
        expect(screen.getByRole('button', { name: 'State Decided' })).toBeInTheDocument();
    });

    it('Open chosen on the board keeps the board, drawing what it draws now', async () => {
        const { container } = page();
        await waitFor(() => expect(container.querySelector('[data-stage-outcome="on_hold"]')).not.toBeNull());
        await pickState('Any', 'Open');
        await waitFor(() => expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ view: 'board', state: 'open' }), 25, null));
        expect(screen.getByRole('radio', { name: 'Board' })).toBeChecked();
        expect(screen.getByText('Applicant 1')).toBeInTheDocument();
        expect(container.querySelector('[data-stage-outcome="on_hold"]')).toHaveTextContent('On hold 1');
        expect(screen.queryByText('Applicant 2')).toBeNull();
    });

    it('back on the board, a state it cannot draw gives way to Any', async () => {
        page();
        await toList();
        await pickState('Any', 'Decided');
        await screen.findByRole('table', { name: 'Decided applications' });
        fireEvent.click(screen.getByRole('radio', { name: 'Board' }));
        await waitFor(() => expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ view: 'board', state: null }), 25, null));
        expect(screen.getByRole('button', { name: 'State Any' })).toBeInTheDocument();
    });
});

describe("the List's Any is every application", () => {
    it('a decided row says its outcome where the stage is drawn, in its tone, with no verb; an open and a held row keep theirs', async () => {
        page();
        await toList();
        await waitFor(() => expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ view: 'list', state: null }), expect.any(Number), null));
        const table = await screen.findByRole('table', { name: 'Applications' });
        await waitFor(() => expect(within(table).getByText('Applicant 2')).toBeInTheDocument());

        const words: Array<[number, string, string]> = [[2, 'Accepted', 'text-ok'], [3, 'Declined', 'text-risk'], [4, 'Withdrawn', 'text-mute'], [5, 'Closed', 'text-mute']];
        for (const [n, said, tone] of words) {
            const r = rowOf(`Applicant ${n}`);
            const label = r.querySelector('[data-row-outcome]') as HTMLElement;
            expect(label, said).toHaveTextContent(said);
            expect(label, said).toHaveClass(tone);
            expect(r.querySelector('[data-verb]'), said).toBeNull();
            expect(r.querySelector('[data-card-verbs]'), said).toBeNull();
            for (const verb of [/Move/, /^Accept$/, /^Decline$/, /^Hold$/, /^Resume$/]) expect(within(r).queryByRole('button', { name: verb }), `${said} ${verb}`).toBeNull();
            // Below md the Stage column is hidden: the sub-line says the outcome before the handle.
            expect(r.querySelector('[data-applicant-sub]'), said).toHaveTextContent(`${said} · @applicant_${n}`);
            expect(r).not.toHaveTextContent('Applied');
        }

        const open = rowOf('Applicant 1');
        expect(open.querySelector('[data-row-outcome]')).toBeNull();
        expect(open).toHaveTextContent('Applied');
        expect(open.querySelector('[data-verb="next"]')).not.toBeNull();
        expect(open.querySelector('[data-verb="decline"]')).not.toBeNull();
        expect(open.querySelector('[data-verb="hold"]')).not.toBeNull();

        const held = rowOf('Applicant 6');
        expect(held).toHaveTextContent('On hold');
        expect(held.querySelector('[data-verb="resume"]')).not.toBeNull();
        expect(held.querySelector('[data-verb="decline"]')).not.toBeNull();
    });

    it('a decided row still opens its case file', async () => {
        page();
        await toList();
        const table = await screen.findByRole('table', { name: 'Applications' });
        await waitFor(() => expect(within(table).getByText('Applicant 3')).toBeInTheDocument());
        fireEvent.click(rowOf('Applicant 3'));
        expect(onOpen).toHaveBeenCalledWith(C(3));
    });

    it('without hr:recruiter no row offers a verb, an open or held one included (hidden, not greyed)', async () => {
        page({ can: () => false });
        await toList();
        const table = await screen.findByRole('table', { name: 'Applications' });
        await waitFor(() => expect(within(table).getByText('Applicant 1')).toBeInTheDocument());
        for (const n of [1, 6]) {
            const r = rowOf(`Applicant ${n}`);
            expect(r.querySelector('[data-verb]'), `Applicant ${n}`).toBeNull();
            for (const verb of [/Move/, /^Accept$/, /^Decline$/, /^Hold$/, /^Resume$/]) expect(within(r).queryByRole('button', { name: verb }), `Applicant ${n} ${verb}`).toBeNull();
        }
        expect(table.querySelector('[data-verb]')).toBeNull();
    });

    it('a decided row never claimed leaves the Recruiter cell blank; an open one unclaimed still says Unclaimed', async () => {
        page();
        await toList();
        const table = await screen.findByRole('table', { name: 'Applications' });
        await waitFor(() => expect(within(table).getByText('Applicant 2')).toBeInTheDocument());
        for (const n of [2, 3, 4, 5]) expect(rowOf(`Applicant ${n}`), `Applicant ${n}`).not.toHaveTextContent('Unclaimed');
        expect(rowOf('Applicant 1')).toHaveTextContent('Unclaimed');
        expect(rowOf('Applicant 6')).toHaveTextContent('Unclaimed');
    });
});

describe('each state has its own empty words', () => {
    beforeEach(() => { load.mockImplementation(async (f) => answer(f, [])); });

    it('the List: Any, Open, On hold and Decided', async () => {
        page();
        await toList();
        expect(await screen.findByText('No applications.')).toBeInTheDocument();
        await pickState('Any', 'Open');
        expect(await screen.findByText('No open applications.')).toBeInTheDocument();
        expect(screen.getByRole('table', { name: 'Open applications' })).toBeInTheDocument();
        await pickState('Open', 'On hold');
        expect(await screen.findByText('No applications on hold.')).toBeInTheDocument();
        expect(screen.getByRole('table', { name: 'Applications on hold' })).toBeInTheDocument();
        await pickState('On hold', 'Decided');
        expect(await screen.findByText('No decided applications.')).toBeInTheDocument();
        expect(screen.getByRole('table', { name: 'Decided applications' })).toBeInTheDocument();
    });

    it('the board says "No open applications." on Any and on Open', async () => {
        const { container } = page();
        await waitFor(() => expect(container.querySelector('[data-board-empty]')).toHaveTextContent('No open applications.'));
        await pickState('Any', 'Open');
        await waitFor(() => expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ view: 'board', state: 'open' }), 25, null));
        expect(container.querySelector('[data-board-empty]')).toHaveTextContent('No open applications.');
    });

    it('a search, Opening or Source narrowing a state keeps its match words', () => {
        expect(listEmptyWords(null, false)).toBe('No applications.');
        expect(listEmptyWords('open', false)).toBe('No open applications.');
        expect(listEmptyWords('held', false)).toBe('No applications on hold.');
        expect(listEmptyWords('decided', false)).toBe('No decided applications.');
        expect(listEmptyWords(null, true)).toBe('No applications match.');
        expect(listEmptyWords('open', true)).toBe('No open applications match.');
        expect(listEmptyWords('held', true)).toBe('No applications on hold match.');
        expect(listEmptyWords('decided', true)).toBe('No decided applications match.');
    });
});

describe("an application's own file finds its card on the List's Any", () => {
    it('every page read asks for no state, so a decided card is found (here on the second page)', async () => {
        const decided = row(3, 'declined');
        const read = vi.fn(async (_f: RecruitmentFilter, _limit: number, before: string | null): Promise<RecruitmentRead> => (
            before === null ? { rows: [row(1, null)], next: 'page-2', stages: STAGES } : { rows: [decided], next: null, stages: STAGES }
        ));
        const got = await findApplicationCard({ id: decided.id, subjectName: 'Applicant 3', subjectHandle: 'applicant_3' }, read);
        expect(got.row?.id).toBe(decided.id);
        expect(got.stages).toEqual(STAGES);
        expect(read).toHaveBeenCalledTimes(2);
        for (const [f] of read.mock.calls) expect(f).toEqual({ view: 'list', q: 'Applicant 3', vacancyId: null, source: null, state: null });
        expect(read.mock.calls.map(([, , before]) => before)).toEqual([null, 'page-2']);
        // The query it sends carries no state.
        expect(recruitmentQuery(read.mock.calls[0][0], 100, null)).toBe('people_recruitment&view=list&limit=100&q=Applicant%203');
    });
});

describe("a decided application's words", () => {
    it('the case file outcome words, each with its tone; an outcome with no word reads Decided', () => {
        expect(outcomeLabel('accepted')).toEqual({ words: 'Accepted', tone: 'ok' });
        expect(outcomeLabel('declined')).toEqual({ words: 'Declined', tone: 'risk' });
        expect(outcomeLabel('withdrawn')).toEqual({ words: 'Withdrawn', tone: 'mute' });
        expect(outcomeLabel('closed')).toEqual({ words: 'Closed', tone: 'mute' });
        expect(outcomeLabel('something_new')).toEqual({ words: 'Decided', tone: 'mute' });
    });

    it('decided is any outcome but on hold; the List is named by its state', () => {
        expect(isDecided({ outcome: null })).toBe(false);
        expect(isDecided({ outcome: 'on_hold' })).toBe(false);
        for (const o of ['accepted', 'declined', 'withdrawn', 'closed', 'referred_command']) expect(isDecided({ outcome: o }), o).toBe(true);
        expect(outcomeLabel('referred_command')).toEqual({ words: 'Referred to command', tone: 'mute' });
        expect([null, 'open', 'held', 'decided'].map((s) => listCaption(s as never))).toEqual(['Applications', 'Open applications', 'Applications on hold', 'Decided applications']);
    });
});
