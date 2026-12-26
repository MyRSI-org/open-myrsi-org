import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup, waitFor, fireEvent, screen, within, act as rtlAct } from '@testing-library/react';
import InterviewsPage, { type InterviewsPageProps } from '../components/views/peopleOps/interviews/InterviewsPage';
import InterviewProtocol from '../components/views/peopleOps/interviews/InterviewProtocol';
import { landInterviews, type InterviewSheetView, type InterviewsRead } from '../components/views/peopleOps/peopleOpsClient';
import { panelLine } from '../components/views/peopleOps/interviews/interviewsModel';
import { parsePeopleOpsAddress } from '../lib/addressable';
import type { PeopleInterviewRow } from '../lib/peopleOpsReads';

// =============================================================================
// Interviews. One list (Mine / All), the protocol inline with per-question autosave through hr:save_interview_answer ("Saved
// 14 s ago"; a failed save says so with Try again; a stale one says the server's words with Reload; each later save carries
// the token the last one got), the parallel panel line, Score 1 to 5 (one write), the verdict through hr:complete_interview
// with the interview's token. The candidate is offered no protocol: no verb, no protocol name, no read. Schedule, Delete and
// All are hidden without their permissions.
// =============================================================================

const ME = 7;
const BRANDT = 9;
const KOVA = 11;
const NOW = Date.parse('2026-10-18T12:00:00Z');
const IV = (n: number) => `00000000-0000-4000-8000-0000000002${String(n).padStart(2, '0')}`;
const APP = '00000000-0000-4000-8000-000000000101';
const names: Record<number, string> = { [ME]: 'Pilot Seven', [BRANDT]: 'Brandt', [KOVA]: 'Kova Sen' };
const nameOf = (id: number) => names[id] ?? 'A member';

const iv = (n: number, over: Partial<PeopleInterviewRow> = {}): PeopleInterviewRow => ({
    id: IV(n), withheld: false, applicationId: APP, candidateName: `Candidate ${n}`, scheduledAt: '2026-10-18T20:30:00Z',
    completedAt: null, status: 'Scheduled', templateId: 3, interviewerId: ME, panelIds: [BRANDT], mayWrite: true, mayView: true, ...over,
});
const SHEET: InterviewSheetView = {
    id: IV(1), applicationId: APP, scheduledAt: '2026-10-18T20:30:00Z', completedAt: null, updatedAt: '2026-10-18T11:00:00.000Z', seat: 'lead',
    protocol: { id: 3, name: 'SAR Screening' },
    interviewerId: ME, panelIds: [BRANDT],
    questions: [{ id: 31, text: 'Describe a time you had to abandon a rescue.', order: 0 }, { id: 32, text: 'Who did you tell?', order: 1 }],
    answers: [],
    verdict: null,
};

let rows: InterviewsRead;
const load = vi.fn(async (..._a: unknown[]) => rows);
const loadSheet = vi.fn(async (_id: string) => SHEET);
const act = vi.fn(async (..._a: unknown[]): Promise<unknown> => ({}));

function page(over: Partial<InterviewsPageProps> = {}) {
    const props: InterviewsPageProps = {
        load, loadSheet, act, viewerId: ME, can: (p) => p === 'hr:recruiter', now: NOW, timeZone: 'UTC',
        protocolOf: () => ({ name: 'SAR Screening', questions: 2 }), nameOf, onSchedule: vi.fn(),
        onReschedule: vi.fn(), ...over,
    };
    return render(<InterviewsPage {...props} />);
}

beforeEach(() => {
    cleanup();
    load.mockClear();
    loadSheet.mockClear();
    act.mockReset();
    let n = 0;
    // The real reply: the dispatcher's envelope ({ success, data }) round the handler's { updatedAt } (api/services.ts).
    act.mockImplementation(async () => ({ success: true, data: { updatedAt: `2026-10-18T12:00:0${++n}.000Z` } }));
    rows = { rows: [iv(1)], next: null };
});

describe('Interviews: the protocol inline, saved as it is written', () => {
    it('each answer saves once on its own, the first with no token and the next with the token the first got; the line says Saved', async () => {
        page();
        const row = await screen.findByText('Candidate 1');
        fireEvent.click(within(row.closest('[data-interview-row]') as HTMLElement).getByRole('button', { name: 'Conduct' }));
        const answer = await screen.findByTestId('interview-answer');
        fireEvent.change(answer, { target: { value: 'Called it at 40% hull.' } });
        fireEvent.blur(answer);
        await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
        expect(act).toHaveBeenLastCalledWith('hr:save_interview_answer', { interviewId: IV(1), questionId: 31, text: 'Called it at 40% hull.' });
        await waitFor(() => expect(document.querySelector('[data-save-state="saved"]')).toHaveTextContent('Saved just now'));
        fireEvent.click(screen.getByRole('button', { name: '4' }));
        await waitFor(() => expect(act).toHaveBeenCalledTimes(2));
        expect(act).toHaveBeenLastCalledWith('hr:save_interview_answer', { interviewId: IV(1), questionId: 31, score: 4, baseUpdatedAt: '2026-10-18T12:00:01.000Z' });
        expect(screen.getByRole('button', { name: '4' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('"Saved 14 s ago" moves on with the clock', async () => {
        let clock = NOW;
        render(<InterviewProtocol interviewId={IV(1)} viewerId={ME} load={loadSheet} act={act} nameOf={nameOf} panel={null} onCompleted={vi.fn()} clock={() => clock} />);
        fireEvent.click(await screen.findByRole('button', { name: '3' }));
        await waitFor(() => expect(document.querySelector('[data-save-state="saved"]')).toHaveTextContent('Saved just now'));
        clock = NOW + 14_000;
        await rtlAct(async () => { await new Promise((r) => setTimeout(r, 1100)); });
        expect(document.querySelector('[data-save-state="saved"]')).toHaveTextContent('Saved 14 s ago');
    });

    it('a failed save says so, keeps the answer, and Try again saves it', async () => {
        act.mockImplementationOnce(async () => { throw new Error('Network down'); });
        render(<InterviewProtocol interviewId={IV(1)} viewerId={ME} load={loadSheet} act={act} nameOf={nameOf} panel={null} onCompleted={vi.fn()} />);
        const answer = await screen.findByTestId('interview-answer');
        fireEvent.change(answer, { target: { value: 'Draft' } });
        fireEvent.blur(answer);
        await waitFor(() => expect(document.querySelector('[data-save-state="failed"]')).toHaveTextContent('Not saved. Network down'));
        expect(answer).toHaveValue('Draft');
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(document.querySelector('[data-save-state="saved"]')).not.toBeNull());
        expect(act).toHaveBeenLastCalledWith('hr:save_interview_answer', { interviewId: IV(1), questionId: 31, text: 'Draft' });
    });

    it('a stale save says the server\'s words, and Reload reads the sheet again', async () => {
        act.mockImplementationOnce(async () => { throw Object.assign(new Error('Your answer was saved somewhere else. Reload to see it.'), { code: 'ANSWER_STALE' }); });
        render(<InterviewProtocol interviewId={IV(1)} viewerId={ME} load={loadSheet} act={act} nameOf={nameOf} panel={null} onCompleted={vi.fn()} />);
        fireEvent.click(await screen.findByRole('button', { name: '2' }));
        await waitFor(() => expect(document.querySelector('[data-save-state="stale"]')).toHaveTextContent('Your answer was saved somewhere else. Reload to see it.'));
        expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
        await waitFor(() => expect(loadSheet).toHaveBeenCalledTimes(2));
    });

    it('the verdict and its sentence complete it with the interview\'s token', async () => {
        const onCompleted = vi.fn();
        render(<InterviewProtocol interviewId={IV(1)} viewerId={ME} load={loadSheet} act={act} nameOf={nameOf} panel={null} onCompleted={onCompleted} />);
        fireEvent.click(await screen.findByTestId('interview-next'));
        fireEvent.click(screen.getByTestId('interview-next'));
        fireEvent.click(screen.getByRole('radio', { name: 'Recommend' }));
        fireEvent.change(screen.getByTestId('interview-sentence'), { target: { value: 'Calm under pressure.' } });
        fireEvent.click(screen.getByTestId('interview-complete'));
        await waitFor(() => expect(onCompleted).toHaveBeenCalledTimes(1));
        expect(act).toHaveBeenCalledWith('hr:complete_interview', { interviewId: IV(1), recommended: true, sentence: 'Calm under pressure.', baseUpdatedAt: SHEET.updatedAt });
    });
});

// An answer that did not save never drops out of the sheet unsaid.
describe('Interviews: the verdict waits for every answer', () => {
    const toVerdict = () => {
        fireEvent.click(screen.getByTestId('interview-next'));
        fireEvent.click(screen.getByTestId('interview-next'));
    };
    const verdict = () => {
        fireEvent.click(screen.getByRole('radio', { name: 'Recommend' }));
        fireEvent.change(screen.getByTestId('interview-sentence'), { target: { value: 'Strong.' } });
    };
    const completes = () => act.mock.calls.filter((c) => c[0] === 'hr:complete_interview').length;

    it('a failed save is listed at the verdict with Try again, and Complete is held until it saves', async () => {
        act.mockImplementationOnce(async () => { throw new Error('Failed to fetch'); });
        render(<InterviewProtocol interviewId={IV(1)} viewerId={ME} load={loadSheet} act={act} nameOf={nameOf} panel={null} onCompleted={vi.fn()} />);
        fireEvent.click(await screen.findByRole('button', { name: '4' }));
        await waitFor(() => expect(document.querySelector('[data-save-state="failed"]')).not.toBeNull());
        toVerdict();
        verdict();
        const row = document.querySelector('[data-unsaved-answers] [data-question="31"]') as HTMLElement;
        expect(row).toHaveTextContent('Question 1');
        expect(row).toHaveTextContent('Not saved. Check your connection and try again.');
        expect(screen.getByTestId('interview-complete')).toBeDisabled();
        fireEvent.click(screen.getByTestId('interview-complete'));
        expect(completes()).toBe(0);
        fireEvent.click(within(row).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(document.querySelector('[data-unsaved-answers]')).toBeNull());
        expect(act).toHaveBeenCalledWith('hr:save_interview_answer', { interviewId: IV(1), questionId: 31, text: '', score: 4 });
        fireEvent.click(screen.getByTestId('interview-complete'));
        await waitFor(() => expect(completes()).toBe(1));
    });

    it('Complete waits for an answer still saving, and sends only once it has landed', async () => {
        let land: (v: unknown) => void = () => undefined;
        act.mockImplementationOnce(() => new Promise((r) => { land = r; }));
        const onCompleted = vi.fn();
        render(<InterviewProtocol interviewId={IV(1)} viewerId={ME} load={loadSheet} act={act} nameOf={nameOf} panel={null} onCompleted={onCompleted} />);
        fireEvent.click(await screen.findByRole('button', { name: '5' }));
        toVerdict();
        verdict();
        await waitFor(() => expect(document.querySelector('[data-unsaved-answers] [data-save-state="saving"]')).not.toBeNull());
        fireEvent.click(screen.getByTestId('interview-complete'));
        await rtlAct(async () => { await new Promise((r) => setTimeout(r, 20)); });
        expect(completes()).toBe(0);
        await rtlAct(async () => { land({ success: true, data: { updatedAt: '2026-10-18T12:00:09.000Z' } }); });
        await waitFor(() => expect(onCompleted).toHaveBeenCalledTimes(1));
        const order = act.mock.calls.map((c) => c[0]);
        expect(order.indexOf('hr:complete_interview')).toBeGreaterThan(order.indexOf('hr:save_interview_answer'));
    });
});

describe('Interviews: the panel line, and the candidate sees no protocol', () => {
    it('the parallel panel line names who else is scoring', async () => {
        expect(panelLine(iv(1), ME, nameOf)).toBe('Brandt is scoring the same protocol in parallel. You will both see the combined sheet at the end.');
        expect(panelLine(iv(1, { panelIds: [BRANDT, KOVA] }), ME, nameOf)).toBe('Brandt and Kova Sen are scoring the same protocol in parallel. You will all see the combined sheet at the end.');
        expect(panelLine(iv(1, { panelIds: [] }), ME, nameOf)).toBeNull();
        page();
        fireEvent.click(await screen.findByRole('button', { name: 'Conduct' }));
        await waitFor(() => expect(document.querySelector('[data-panel-line]')).toHaveTextContent('Brandt is scoring the same protocol in parallel.'));
    });

    it('a row the viewer is not seated on, without hr:recruiter: no verb, no protocol name, no read of the sheet', async () => {
        rows = { rows: [iv(2, { interviewerId: BRANDT, panelIds: [KOVA] })], next: null };
        page({ can: () => false });
        const name = await screen.findByText('Candidate 2');
        const row = name.closest('[data-interview-row]') as HTMLElement;
        expect(within(row).queryByRole('button', { name: /Conduct|View/ })).toBeNull();
        expect(row).not.toHaveTextContent('SAR Screening');
        expect(loadSheet).not.toHaveBeenCalled();
    });

    it('the Tonight band holds today\'s evening interviews', async () => {
        rows = { rows: [iv(1), iv(3, { scheduledAt: '2026-10-21T19:00:00Z' })], next: null };
        page();
        await screen.findByText('Candidate 1');
        expect(document.querySelector('[data-interview-band="tonight"]')).toHaveTextContent('Tonight');
        expect(document.querySelector('[data-interview-band="tonight"]')).toHaveTextContent('Candidate 1');
        expect(document.querySelector('[data-interview-band="upcoming"]')).toHaveTextContent('Candidate 3');
    });
});

describe('Interviews: every verb hidden without its permission', () => {
    it('without hr:recruiter: no All, no Schedule, no Reschedule; without hr:manager: no Delete', async () => {
        page({ can: () => false, onSchedule: undefined });
        await screen.findByText('Candidate 1');
        expect(screen.queryByRole('radio', { name: 'All' })).toBeNull();
        expect(document.querySelector('[data-verb="schedule"]')).toBeNull();
        expect(document.querySelector('[data-verb="reschedule"]')).toBeNull();
        expect(document.querySelector('[data-verb="delete"]')).toBeNull();
        // Seated, so the protocol is still theirs to work.
        expect(document.querySelector('[data-verb="conduct"]')).not.toBeNull();
    });

    it('Reschedule on an open row hands the row itself (its sheet is read next); a complete row has none', async () => {
        const onReschedule = vi.fn();
        page({ onReschedule });
        await screen.findByText('Candidate 1');
        const verbs = [...document.querySelectorAll('[data-verb="reschedule"]')];
        expect(verbs.length).toBeGreaterThan(0);
        fireEvent.click(verbs[0] as HTMLElement);
        expect(onReschedule).toHaveBeenCalledWith(rows.rows[0]);
        const done = rows.rows.filter((r) => !r.withheld && r.completedAt).map((r) => (r as { id: string }).id);
        for (const id of done) expect(document.querySelector(`[data-interview-row="${id}"] [data-verb="reschedule"]`)).toBeNull();
    });

    it('A row its reader may not write (read at row; a Restricted case off their list) offers no Reschedule and no Delete', async () => {
        rows = { rows: [iv(1, { mayWrite: false }), iv(2, { interviewerId: BRANDT, panelIds: [KOVA] })], next: null };
        page({ onDelete: vi.fn(async () => true) });
        await screen.findByText('Candidate 1');
        const rowOf = (n: number) => document.querySelector(`[data-interview-row="${IV(n)}"]`) as HTMLElement;
        for (const v of ['reschedule', 'delete']) expect(rowOf(1).querySelector(`[data-verb="${v}"]`), v).toBeNull();
        for (const v of ['reschedule', 'delete']) expect(rowOf(2).querySelector(`[data-verb="${v}"]`), v).not.toBeNull();
    });

    it("a row its reader does not open (read at row, not their seat) offers no View; their own seat's row still does", async () => {
        rows = { rows: [iv(1, { interviewerId: BRANDT, panelIds: [KOVA], mayView: false }), iv(2, { interviewerId: BRANDT, panelIds: [KOVA] }), iv(3, { mayView: false })], next: null };
        page({});
        await screen.findByText('Candidate 1');
        const rowOf = (n: number) => document.querySelector(`[data-interview-row="${IV(n)}"]`) as HTMLElement;
        expect(rowOf(1).querySelector('[data-verb="view"]')).toBeNull();
        expect(rowOf(2).querySelector('[data-verb="view"]')).not.toBeNull();
        expect(rowOf(3).querySelector('[data-verb="conduct"]')).not.toBeNull();
    });

    it('with them: All reads the org\'s interviews, and Delete and Schedule are there', async () => {
        const onDelete = vi.fn(async () => true);
        page({ onDelete });
        await screen.findByText('Candidate 1');
        expect(document.querySelector('[data-verb="schedule"]')).not.toBeNull();
        fireEvent.click(document.querySelector('[data-verb="delete"]') as HTMLElement);
        await waitFor(() => expect(onDelete).toHaveBeenCalledWith(IV(1)));
        fireEvent.click(screen.getByRole('radio', { name: 'All' }));
        await waitFor(() => expect(load).toHaveBeenLastCalledWith('all', expect.any(Number), null));
    });

    it('a withheld slot sits as the rows around it: its time, then a quiet line where the candidate would be; why only for the covered viewer', async () => {
        const HANDLE = (n: number) => `h1_${String(n).repeat(48)}`;
        // As a careless server might send it: a stray name and id, never landed or drawn.
        rows = landInterviews({ peopleInterviews: [
            iv(1),
            { handle: HANDLE(2), withheld: true, scheduledAt: '2026-10-19T19:00:00Z', candidateName: 'Hidden Candidate', id: IV(2), recusal: { why: ['chain', 'junk', 'they_lead_your_unit'] } },
            { handle: HANDLE(3), withheld: true, scheduledAt: '2026-10-19T19:00:00Z', candidateName: 'Hidden Candidate', recusal: { why: [] } },
        ], peopleInterviewsNext: null });
        expect(rows.rows[1]).toEqual({ handle: HANDLE(2), withheld: true, scheduledAt: '2026-10-19T19:00:00Z', recusal: { why: ['chain'] } });
        expect(Object.keys(rows.rows[2]).sort()).toEqual(['handle', 'scheduledAt', 'withheld']);
        page();
        await screen.findByText('Candidate 1');
        const slots = Array.from(document.querySelectorAll('[data-interview-withheld]'));
        expect(slots).toHaveLength(2);
        const [covered, plain] = slots as HTMLElement[];
        // The row's grid and its time cell, as a readable row draws them.
        const readable = document.querySelector('[data-interview-row] > div') as HTMLElement;
        expect((covered.firstElementChild as HTMLElement).className).toBe(readable.className);
        expect(covered.textContent).toContain('19:00');
        expect(within(covered).getByText("Hidden while you're recused")).toBeInTheDocument();
        const why = covered.querySelector('[data-interview-why]') as HTMLElement;
        expect(why.textContent).toBe("You're recused: you're in their chain of command");
        expect(why).toHaveAttribute('data-capture', 'classified');
        expect(within(plain).getByText("An interview you can't read")).toBeInTheDocument();
        expect(plain.querySelector('[data-interview-why]')).toBeNull();
        for (const slot of slots) {
            expect(slot.textContent).not.toMatch(/Hidden Candidate/);
            expect(within(slot as HTMLElement).queryByRole('button')).toBeNull();
        }
        expect(document.body.innerHTML).not.toContain(IV(2));
        expect(document.body.innerHTML).not.toContain(HANDLE(2));
    });

    it('an old My interviews address opens Interviews', () => {
        expect(parsePeopleOpsAddress(new URLSearchParams('page=recruitment&tab=my-interviews'))).toEqual({ peopleOpsPage: 'recruitment', peopleOpsTab: 'interviews' });
    });
});
