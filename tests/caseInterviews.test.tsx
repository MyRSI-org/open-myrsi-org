import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup, waitFor, fireEvent, screen, within } from '@testing-library/react';
import CaseInterviews, { type CaseInterviewsProps } from '../components/views/peopleOps/interviews/CaseInterviews';
import type { InterviewSheetView } from '../components/views/peopleOps/peopleOpsClient';
import type { PeopleInterviewRow } from '../lib/peopleOpsReads';

// =============================================================================
// An application's case file › Interviews on `people_interviews?case=` and the kept writers. Every v15 control kept:
// Schedule and Reschedule (hr:recruiter), Reassign, Reopen and Delete (hr:manager, the last two confirmed), Conduct (the
// seat: the protocol inline, each answer through hr:save_interview_answer) and View (a caseworker). Each verb hidden without
// its permission; a read refused (a recused caseworker, a party) is said in the server's words, never an empty list.
// Reschedule's prefill comes from the sheet (readInterviewEdit, peopleOpsClient).
// =============================================================================

const h = vi.hoisted(() => ({ getStateSubset: vi.fn(async (_q: string): Promise<unknown> => ({})) }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: h.getStateSubset } }));
const { readInterviewEdit, readCaseInterviews } = await import('../components/views/peopleOps/peopleOpsClient');

const ME = 7;
const LEAD = 8;
const PANEL = 9;
const NEXT = 12;
const NOW = Date.parse('2026-10-18T12:00:00Z');
const CASE = '00000000-0000-4000-8000-000000000101';
const IV = (n: number) => `00000000-0000-4000-8000-0000000003${String(n).padStart(2, '0')}`;
const names: Record<number, string> = { [ME]: 'Pilot Seven', [LEAD]: 'Lead Officer', [PANEL]: 'Panel One', [NEXT]: 'Next Lead' };
const nameOf = (id: number) => names[id] ?? 'A member';

const row = (n: number, over: Partial<PeopleInterviewRow> = {}): PeopleInterviewRow => ({
    id: IV(n), withheld: false, applicationId: CASE, candidateName: 'Nils Aberg', scheduledAt: '2026-10-18T20:30:00Z',
    completedAt: null, status: 'Scheduled', templateId: 3, interviewerId: LEAD, panelIds: [PANEL], mayWrite: true, mayView: true, ...over,
});
const SHEET: InterviewSheetView = {
    id: IV(1), applicationId: CASE, scheduledAt: '2026-10-18T20:30:00Z', completedAt: null, updatedAt: '2026-10-18T11:00:00.000Z',
    seat: 'panel', protocol: { id: 3, name: 'Joining chat' }, interviewerId: LEAD, panelIds: [PANEL, ME],
    questions: [{ id: 31, text: 'Why us?', order: 0 }], answers: [], verdict: null,
};

let rows: PeopleInterviewRow[];
const load = vi.fn(async (_caseId: string) => rows);
const loadSheet = vi.fn(async (_id: string) => SHEET);
const act = vi.fn(async (..._a: unknown[]): Promise<unknown> => ({ updatedAt: '2026-10-18T12:00:01.000Z' }));
const confirm = vi.fn(async () => true);
const onReschedule = vi.fn();
const onRefused = vi.fn();
const loadInterviewers = vi.fn(async () => [{ id: LEAD, name: 'Lead Officer' }, { id: NEXT, name: 'Next Lead' }]);

const MANAGER = (p: string) => p === 'hr:recruiter' || p === 'hr:manager';
const RECRUITER = (p: string) => p === 'hr:recruiter';

function band(over: Partial<CaseInterviewsProps> = {}) {
    const props: CaseInterviewsProps = {
        caseId: CASE, load, loadSheet, act, viewerId: ME, can: MANAGER, now: NOW, timeZone: 'UTC',
        protocolOf: () => ({ name: 'Joining chat', questions: 1 }), nameOf, loadInterviewers, confirm,
        onSchedule: vi.fn(), onReschedule, onRefused, ...over,
    };
    return render(<CaseInterviews {...props} />);
}
const rowEl = (n: number) => document.querySelector(`[data-case-interview="${IV(n)}"]`) as HTMLElement;
const verb = (n: number, v: string) => rowEl(n).querySelector(`[data-verb="${v}"]`) as HTMLElement | null;

beforeEach(() => {
    cleanup();
    for (const f of [load, loadSheet, act, confirm, onReschedule, onRefused, loadInterviewers, h.getStateSubset]) f.mockClear();
    confirm.mockImplementation(async () => true);
    rows = [row(1), row(2, { completedAt: '2026-10-10T20:00:00Z', status: 'Completed' })];
});

describe('the case file reads its interviews on people_interviews?case=', () => {
    it('the read names the case; the rows draw the protocol and who sits, the complete one marked', async () => {
        band();
        await waitFor(() => expect(rowEl(1)).not.toBeNull());
        expect(load).toHaveBeenCalledWith(CASE);
        expect(rowEl(1)).toHaveTextContent('Joining chat');
        expect(rowEl(1)).toHaveTextContent('Lead Officer');
        expect(within(rowEl(2)).getByText('Complete')).toBeInTheDocument();
    });

    it('readCaseInterviews asks for the case and lands only rows; a refusal carries the server\'s words', async () => {
        h.getStateSubset.mockImplementationOnce(async () => ({ peopleCaseInterviews: [row(1), { withheld: true, handle: 'x' }] }));
        expect((await readCaseInterviews(CASE)).map((r) => r.id)).toEqual([IV(1)]);
        expect(h.getStateSubset).toHaveBeenLastCalledWith(`people_interviews&case=${CASE}`);
    });

    it('a recused caseworker is told the server\'s words in place, never "No interviews yet"', async () => {
        load.mockImplementationOnce(async () => { throw new Error('You are recused from this case.'); });
        band();
        await waitFor(() => expect(screen.getByText(/You are recused from this case\./)).toBeInTheDocument());
        expect(screen.queryByText('No interviews yet.')).toBeNull();
        expect(document.querySelector('[data-case-interview]')).toBeNull();
    });
});

describe('a decided application', () => {
    it('offers no Reschedule and no Reassign on its open interview (v15 hid Edit on a decided case)', async () => {
        band({ decided: true });
        await waitFor(() => expect(rowEl(1)).not.toBeNull());
        expect(verb(1, 'reschedule')).toBeNull();
        expect(verb(1, 'reassign')).toBeNull();
    });

    it('an undecided one still offers both', async () => {
        band({ decided: false });
        await waitFor(() => expect(rowEl(1)).not.toBeNull());
        expect(verb(1, 'reschedule')).not.toBeNull();
        expect(verb(1, 'reassign')).not.toBeNull();
    });
});

describe('every v15 control has its home here, each reaching its writer with the right payload', () => {
    it('Reschedule hands the row on (its sheet is read next); none on a complete interview', async () => {
        band();
        await waitFor(() => expect(rowEl(1)).not.toBeNull());
        fireEvent.click(verb(1, 'reschedule')!);
        expect(onReschedule).toHaveBeenCalledWith(rows[0]);
        expect(verb(2, 'reschedule')).toBeNull();
    });

    it('Reassign: the lead chosen from who may lead (the current lead left out), sent to hr:update_interview_interviewer', async () => {
        band();
        await waitFor(() => expect(rowEl(1)).not.toBeNull());
        fireEvent.click(verb(1, 'reassign')!);
        const select = await within(rowEl(1)).findByLabelText(/New lead/);
        expect([...(select as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['Choose the lead', 'Next Lead']);
        fireEvent.change(select, { target: { value: String(NEXT) } });
        fireEvent.click(rowEl(1).querySelector('[data-verb="reassign-save"]') as HTMLElement);
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:update_interview_interviewer', { interviewId: IV(1), newInterviewerId: NEXT }));
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    });

    it('Reopen (a complete interview only), confirmed, to hr:reopen_interview', async () => {
        band();
        await waitFor(() => expect(rowEl(2)).not.toBeNull());
        expect(verb(1, 'reopen')).toBeNull();
        fireEvent.click(verb(2, 'reopen')!);
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:reopen_interview', { interviewId: IV(2) }));
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('Delete, confirmed, to hr:delete_interview; a declined confirm sends nothing', async () => {
        band();
        await waitFor(() => expect(rowEl(1)).not.toBeNull());
        confirm.mockImplementationOnce(async () => false);
        fireEvent.click(verb(1, 'delete')!);
        await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        expect(act).not.toHaveBeenCalled();
        fireEvent.click(verb(1, 'delete')!);
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:delete_interview', { interviewId: IV(1) }));
    });

    it('a refused write is said in the server\'s words (the caller\'s toast)', async () => {
        act.mockImplementationOnce(async () => { throw new Error('That interview wasn\'t found.'); });
        band();
        await waitFor(() => expect(rowEl(1)).not.toBeNull());
        fireEvent.click(verb(1, 'delete')!);
        await waitFor(() => expect(onRefused).toHaveBeenCalledWith(expect.objectContaining({ message: 'That interview wasn\'t found.' }), expect.any(String)));
    });

    it('Conduct (seated, open): the protocol inline, each answer to hr:save_interview_answer', async () => {
        rows = [row(1, { panelIds: [PANEL, ME] })];
        band();
        await waitFor(() => expect(verb(1, 'conduct')).not.toBeNull());
        fireEvent.click(verb(1, 'conduct')!);
        const answer = await screen.findByTestId('interview-answer');
        fireEvent.change(answer, { target: { value: 'Flies cargo.' } });
        fireEvent.blur(answer);
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:save_interview_answer', { interviewId: IV(1), questionId: 31, text: 'Flies cargo.' }));
        expect(loadSheet).toHaveBeenCalledWith(IV(1));
    });

    it('View (a caseworker off the panel) reads the combined sheet; no Conduct', async () => {
        band();
        await waitFor(() => expect(rowEl(1)).not.toBeNull());
        expect(verb(1, 'conduct')).toBeNull();
        fireEvent.click(verb(1, 'view')!);
        await waitFor(() => expect(loadSheet).toHaveBeenCalledWith(IV(1)));
    });
});

describe('each verb hidden without its permission', () => {
    it('A manager on rows they may not write (full, read-only) gets no Reschedule, Reassign, Reopen or Delete', async () => {
        rows = [row(1, { mayWrite: false }), row(2, { completedAt: '2026-10-10T20:00:00Z', status: 'Completed', mayWrite: false })];
        band();
        await waitFor(() => expect(rowEl(1)).not.toBeNull());
        for (const v of ['reschedule', 'reassign', 'delete']) expect(verb(1, v), v).toBeNull();
        for (const v of ['reopen', 'delete']) expect(verb(2, v), v).toBeNull();
        expect(verb(1, 'view')).not.toBeNull();
    });

    it('The lander takes mayWrite only as a true boolean (absent or anything else', async () => {
        h.getStateSubset.mockImplementationOnce(async () => ({ peopleCaseInterviews: [{ ...row(1), mayWrite: undefined }, { ...row(2), mayWrite: 'yes' }, row(3)] }));
        expect((await readCaseInterviews(CASE)).map((r) => r.mayWrite)).toEqual([false, false, true]);
    });

    it('the lander takes mayView only as a true boolean too (absent or anything else: no View offered)', async () => {
        h.getStateSubset.mockImplementationOnce(async () => ({ peopleCaseInterviews: [{ ...row(1), mayView: undefined }, { ...row(2), mayView: 1 }, row(3)] }));
        expect((await readCaseInterviews(CASE)).map((r) => r.mayView)).toEqual([false, false, true]);
    });

    it('a recruiter: Schedule, Reschedule and View; no Reassign, Reopen or Delete', async () => {
        band({ can: RECRUITER });
        await waitFor(() => expect(rowEl(1)).not.toBeNull());
        expect(verb(1, 'reschedule')).not.toBeNull();
        for (const v of ['reassign', 'delete']) expect(verb(1, v), v).toBeNull();
        expect(verb(2, 'reopen')).toBeNull();
        expect(verb(2, 'delete')).toBeNull();
        expect(document.querySelector('[data-verb="schedule"]')).not.toBeNull();
    });

    it('no Schedule when the caller offers none (a decided case, or no hr:recruiter)', async () => {
        band({ onSchedule: undefined });
        await waitFor(() => expect(rowEl(1)).not.toBeNull());
        expect(document.querySelector('[data-verb="schedule"]')).toBeNull();
    });

    it('a decided application: an open interview offers no Reschedule or Reassign; Delete and View stay', async () => {
        band({ onSchedule: undefined, decided: true });
        await waitFor(() => expect(rowEl(1)).not.toBeNull());
        for (const v of ['reschedule', 'reassign']) expect(verb(1, v), v).toBeNull();
        expect(verb(1, 'delete')).not.toBeNull();
        expect(verb(1, 'view')).not.toBeNull();
        expect(verb(2, 'reopen')).not.toBeNull();
    });

    it('the band marks itself classified for the report\'s picture', async () => {
        band();
        await waitFor(() => expect(rowEl(1)).not.toBeNull());
        expect(document.querySelector('[data-case-interviews]')?.getAttribute('data-capture-view')).toBe('classified');
    });
});

describe('Reschedule\'s prefill is the sheet\'s', () => {
    it('protocol, lead, panel and slot from people_interviews?id=, the candidate from the row', async () => {
        h.getStateSubset.mockImplementationOnce(async () => ({ peopleInterview: { ...SHEET, id: IV(1) } }));
        expect(await readInterviewEdit(IV(1), 'Nils Aberg')).toEqual({
            id: IV(1), candidateName: 'Nils Aberg', templateId: 3, interviewerId: LEAD, panelIds: [PANEL, ME], scheduledAt: SHEET.scheduledAt,
        });
        expect(h.getStateSubset).toHaveBeenLastCalledWith(`people_interviews&id=${IV(1)}`);
    });

    it('a refused sheet read (a recused member) throws its words, so no dialog opens on nothing', async () => {
        h.getStateSubset.mockImplementationOnce(async () => { throw new Error('You are recused from this case.'); });
        await expect(readInterviewEdit(IV(1), 'Nils Aberg')).rejects.toThrow('You are recused from this case.');
    });
});

describe('a seat recusal now refuses', () => {
    const line = () => rowEl(1).querySelector('[data-interview-seat-off]');
    it('the case file names who can no longer sit, never why, and points a writer at Reschedule, the act already on the row', async () => {
        rows = [row(1, { recusedSeats: [PANEL] }), row(2, { completedAt: '2026-10-10T20:00:00Z', status: 'Completed' })];
        band();
        await waitFor(() => expect(rowEl(1)).not.toBeNull());
        expect(line()?.textContent).toBe('Panel One can no longer sit on this interview. Reschedule to change who sits on it.');
        expect(verb(1, 'reschedule')).not.toBeNull();
    });
    it('a reader who cannot change the seats reads the fact alone; a row with every seat free draws no line', async () => {
        rows = [row(1, { recusedSeats: [LEAD, PANEL] }), row(3)];
        band({ can: () => false });
        await waitFor(() => expect(rowEl(1)).not.toBeNull());
        expect(line()?.textContent).toBe('Lead Officer and Panel One can no longer sit on this interview.');
        expect(rowEl(3).querySelector('[data-interview-seat-off]')).toBeNull();
    });
});
