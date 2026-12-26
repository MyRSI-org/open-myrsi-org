import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within, act as rtlAct, configure } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// A vetting case on the case page. A caseworker the file in full is shown to gets the Vetting checks card (v15's four
// checks, a comment each), seeded from hr:get_application_data; a failed read says so with Try again and never draws
// defaults; Save progress waits on the read and sends only what changed, with base, through hr:update_application_data; a
// decided case shows the stored checks read-only; the card is classified. The rail gains Close, no further action
// (hr:close_case with a reason), in vetting's words.
// =============================================================================

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));

import CaseFileView, { type CaseFileProps } from '../components/views/peopleOps/caseFile/CaseFileView';
import { decisionsFor, landPeopleCase, type CaseRead } from '../components/views/peopleOps/caseFile/caseFileModel';
import { landVettingRecord, vettingAfterSave, vettingChanges } from '../components/views/peopleOps/caseFile/vettingChecksModel';
import { withdrawOffered, type MyRequestRow } from '../components/views/personnel/record/requestsModel';
import { PEOPLE_OPS_UPDATE_EVENT } from '../lib/peopleOpsRealtime';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-000000000009';
const STORED = { requestedClearanceId: 3, checks: { rsiProfile: 'clear', orgHistory: 'flagged' }, comments: { rsiProfile: 'Matches.' } };

function vettingRead(file: Record<string, unknown> = {}, canWrite = true): CaseRead {
    return landPeopleCase({
        peopleCase: {
            view: 'full', canWrite,
            caseFile: {
                id: CASE_ID, kind: 'vetting', sensitivity: 'restricted', subjectName: 'Ilya Brandt', subjectHandle: 'ibrandt', subjectUserId: 20,
                applicantUserId: 20, complainantUserId: null, complainantWithheld: false, ownerId: 10, ladderStage: 'references_out',
                courtFromStage: null, outcome: null, outcomeReason: null, outcomeShown: null, decidedAt: null,
                allegation: 'Asked for Secret.', createdAt: '2026-11-28T12:00:00Z', stageDueAt: null, ...file,
            },
            entries: [], entriesNext: null,
            accessList: [{ userId: 10, canWrite: true, addedBy: 10, addedAt: '2026-11-28T12:00:00Z', addedReason: null }],
            recused: [], recusedComplete: true, courtRef: null, appealId: null,
        },
    });
}

function show(read: CaseRead, held: string[], answer: (action: string, payload: Record<string, unknown>) => Promise<unknown>) {
    const act = vi.fn(answer);
    const onToast = vi.fn();
    const props: CaseFileProps = {
        caseId: CASE_ID, now: NOW, selfId: 10, can: (p) => held.includes(p), load: vi.fn(async () => read), act, onPeopleOps: vi.fn(), onCasework: vi.fn(),
        members: [], clearances: [{ id: 3, name: 'Secret', level: 3 }], ranks: [], units: [], finances: false, government: false, onToast,
    };
    render(<CaseFileView {...props} />);
    return { act, onToast };
}
// The act answers as the dispatcher does (peopleOpsAct hands back the whole body): { success: true, data }.
const sent = (data: unknown) => ({ success: true, data });
const stored = (record: unknown = STORED) => async (action: string) => sent(action === 'hr:get_application_data' ? record : null);
const card = () => screen.getByTestId('case-vetting-checks');
const row = (key: string) => card().querySelector(`[data-check="${key}"]`) as HTMLElement;

// Every card here waits on two reads in turn (the case, then the vetting record), each answered by a full redraw of the
// case page.
configure({ asyncUtilTimeout: timeBudget(4_000) });

afterEach(cleanup);

describe('the Vetting checks card', () => {
    it('reads the stored record for this case and seeds the four checks from it; it is classified', async () => {
        const { act } = show(vettingRead(), ['hr:recruiter'], stored());
        await waitFor(() => expect(row('rsiProfile')).toHaveAttribute('data-check-state', 'clear'));
        expect(act).toHaveBeenCalledWith('hr:get_application_data', { applicationId: CASE_ID });
        expect(card()).toHaveAttribute('data-capture', 'classified');
        expect(row('orgHistory')).toHaveAttribute('data-check-state', 'flagged');
        expect(row('internalRecord')).toHaveAttribute('data-check-state', 'pending');
        // A checklist, one row a check, its stored note read on the row; the note is written behind the row's own toggle.
        expect(Array.from(card().querySelectorAll('[data-check-label]')).map((h) => h.textContent))
            .toEqual(['RSI profile validation', 'Organisation history check', 'Internal conduct record', 'Interview assessment']);
        expect(within(row('rsiProfile')).getByText('Matches.')).toBeInTheDocument();
        expect(screen.getByTestId('case-vetting-done')).toHaveTextContent('2 of 4 done');
        expect(within(card()).queryAllByRole('textbox')).toHaveLength(0);
        fireEvent.click(within(row('rsiProfile')).getByRole('button', { name: 'Edit note' }));
        expect(within(row('rsiProfile')).getByRole('textbox')).toHaveValue('Matches.');
    });

    it('Save progress appears only once the read answers, and sends only what changed, with the record as read', async () => {
        let answer: (v: unknown) => void = () => undefined;
        const { act, onToast } = show(vettingRead(), ['hr:recruiter'], (action) => (action === 'hr:get_application_data' ? new Promise((r) => { answer = r; }) : Promise.resolve(sent(null))));
        await screen.findByTestId('case-vetting-checks');
        expect(await within(card()).findByRole('status', { name: 'Reading the vetting record' })).toBeInTheDocument();
        expect(screen.queryByTestId('case-vetting-save')).toBeNull();
        answer(sent(STORED));
        const save = await screen.findByTestId('case-vetting-save');
        expect(save).toBeDisabled();
        fireEvent.click(within(row('interview')).getByRole('radio', { name: 'Clear' }));
        fireEvent.click(within(row('orgHistory')).getByRole('button', { name: 'Add a note' }));
        fireEvent.change(within(row('orgHistory')).getByRole('textbox'), { target: { value: 'Left a pirate org in 2953.' } });
        expect(save).toBeEnabled();
        fireEvent.click(save);
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:update_application_data', {
            id: CASE_ID,
            data: { checks: { interview: 'clear' }, comments: { orgHistory: 'Left a pirate org in 2953.' } },
            base: { checks: STORED.checks, comments: STORED.comments },
        }));
        await waitFor(() => expect(onToast).toHaveBeenCalledWith('Saved.', 'success'));
        // What was saved is now what was read: nothing left to save.
        expect(screen.getByTestId('case-vetting-save')).toBeDisabled();
    });

    it("a refused save shows the server's words and keeps what was typed", async () => {
        show(vettingRead(), ['hr:recruiter'], async (action) => {
            if (action === 'hr:get_application_data') return sent(STORED);
            if (action === 'hr:update_application_data') throw new Error('Someone else saved these checks after you opened the file. Open it again to see their changes.');
            return sent(null);
        });
        await waitFor(() => expect(row('interview')).toBeTruthy());
        fireEvent.click(within(row('interview')).getByRole('radio', { name: 'Flagged' }));
        fireEvent.click(screen.getByTestId('case-vetting-save'));
        expect(await screen.findByTestId('case-vetting-refusal')).toHaveTextContent('Someone else saved these checks after you opened the file.');
        expect(row('interview')).toHaveAttribute('data-check-state', 'flagged');
    });

    it('a failed read says so with Try again, draws no checks and offers no save; Try again reads it again', async () => {
        let fail = true;
        const { act } = show(vettingRead(), ['hr:recruiter'], async (action) => {
            if (action === 'hr:get_application_data') { if (fail) throw new Error('read failed'); return sent(STORED); }
            return sent(null);
        });
        // The case is read and drawn first; only then does the card read the vetting record (and fail).
        await screen.findByTestId('case-vetting-checks');
        const unread = await screen.findByTestId('case-vetting-unread');
        expect(card()).toContainElement(unread);
        expect(unread).toHaveTextContent("The vetting record couldn't be read.");
        expect(card().querySelector('[data-check]')).toBeNull();
        expect(screen.queryByTestId('case-vetting-save')).toBeNull();
        fail = false;
        fireEvent.click(within(unread).getByRole('button', { name: /Try again/ }));
        await waitFor(() => expect(row('rsiProfile')).toHaveAttribute('data-check-state', 'clear'));
        expect(act.mock.calls.filter(([a]) => a === 'hr:get_application_data')).toHaveLength(2);
    });

    it('a decided case shows the stored checks read-only: no controls, no save', async () => {
        show(vettingRead({ outcome: 'granted', decidedAt: '2026-11-30T12:00:00Z', ladderStage: 'sign_off' }), ['hr:recruiter'], stored());
        await waitFor(() => expect(row('rsiProfile')).toHaveAttribute('data-check-state', 'clear'));
        expect(within(card()).queryAllByRole('radio')).toHaveLength(0);
        expect(within(card()).queryAllByRole('textbox')).toHaveLength(0);
        expect(within(row('rsiProfile')).getByText('Clear')).toBeInTheDocument();
        expect(within(row('rsiProfile')).getByText('Matches.')).toBeInTheDocument();
        // A check with no note says nothing under its row (the checklist stays one line a check).
        expect(row('interview').querySelector('[data-check-note]')).toBeNull();
        expect(within(card()).queryByRole('button', { name: /note/ })).toBeNull();
        expect(screen.queryByTestId('case-vetting-save')).toBeNull();
    });

    it('a reader who may not write to the case reads the checks and saves nothing', async () => {
        show(vettingRead({}, false), ['hr:recruiter'], stored());
        await waitFor(() => expect(row('rsiProfile')).toHaveAttribute('data-check-state', 'clear'));
        expect(within(card()).queryAllByRole('radio')).toHaveLength(0);
        expect(screen.queryByTestId('case-vetting-save')).toBeNull();
    });

    it('once the case is decided under the card, it reads the record again and shows what is stored, never unsaved edits', async () => {
        let decided = false;
        let record: unknown = STORED;
        const load = vi.fn(async () => (decided ? vettingRead({ outcome: 'granted', decidedAt: '2026-12-01T12:00:00Z', ladderStage: 'sign_off' }) : vettingRead()));
        const act = vi.fn(async (action: string) => sent(action === 'hr:get_application_data' ? record : null));
        render(<CaseFileView caseId={CASE_ID} now={NOW} selfId={10} can={(p) => p === 'hr:recruiter'} load={load} act={act} onPeopleOps={vi.fn()} onCasework={vi.fn()}
            members={[]} clearances={[{ id: 3, name: 'Secret', level: 3 }]} ranks={[]} units={[]} finances={false} government={false} />);
        await waitFor(() => expect(row('interview')).toHaveAttribute('data-check-state', 'pending'));
        fireEvent.click(within(row('interview')).getByRole('radio', { name: 'Flagged' }));   // never saved
        fireEvent.click(within(row('orgHistory')).getByRole('button', { name: 'Add a note' }));
        fireEvent.change(within(row('orgHistory')).getByRole('textbox'), { target: { value: 'Typed, not saved.' } });
        // A colleague saved the RSI check as flagged and granted; the id-only relay re-reads the file.
        record = { ...STORED, checks: { ...STORED.checks, rsiProfile: 'flagged' } };
        decided = true;
        rtlAct(() => { window.dispatchEvent(new CustomEvent(PEOPLE_OPS_UPDATE_EVENT, { detail: { kind: 'case', id: CASE_ID } })); });
        await waitFor(() => expect(screen.getByTestId('case-outcome')).toBeInTheDocument());
        expect(screen.queryByTestId('case-vetting-save')).toBeNull();
        expect(row('interview')).toHaveAttribute('data-check-state', 'pending');
        expect(within(row('orgHistory')).queryByText('Typed, not saved.')).toBeNull();
        await waitFor(() => expect(row('rsiProfile')).toHaveAttribute('data-check-state', 'flagged'));
        expect(act.mock.calls.filter(([a]) => a === 'hr:get_application_data')).toHaveLength(2);
    });

    it('is not drawn, and nothing is read, for a viewer without hr:recruiter, or on a case that is not vetting', async () => {
        const a = show(vettingRead(), ['hr:case:break_glass'], stored());
        await screen.findByTestId('case-procedure');
        expect(screen.queryByTestId('case-vetting-checks')).toBeNull();
        expect(a.act).not.toHaveBeenCalledWith('hr:get_application_data', expect.anything());
        cleanup();
        const b = show(vettingRead({ kind: 'conduct', ladderStage: 'reported' }), ['hr:recruiter'], stored());
        await screen.findByTestId('case-procedure');
        expect(screen.queryByTestId('case-vetting-checks')).toBeNull();
        expect(b.act).not.toHaveBeenCalledWith('hr:get_application_data', expect.anything());
    });
});

describe('the checks, pure', () => {
    it('lands unknown states as pending and non-string comments as empty, keeping base as stored', () => {
        const read = landVettingRecord({ checks: { rsiProfile: 'maybe', interview: 'clear' }, comments: { rsiProfile: 5 } });
        expect(read.shown.checks).toEqual({ rsiProfile: 'pending', orgHistory: 'pending', internalRecord: 'pending', interview: 'clear' });
        expect(read.shown.comments.rsiProfile).toBe('');
        expect(read.base).toEqual({ checks: { rsiProfile: 'maybe', interview: 'clear' }, comments: { rsiProfile: 5 } });
        expect(landVettingRecord(null).base).toEqual({ checks: {}, comments: {} });
    });

    it('a second save compares against what the first saved', () => {
        const read = landVettingRecord(STORED);
        const first = { ...read.shown, checks: { ...read.shown.checks, interview: 'clear' as const } };
        const sent = vettingChanges(read.shown, first);
        expect(sent).toEqual({ checks: { interview: 'clear' } });
        const after = vettingAfterSave(read, sent!);
        expect(vettingChanges(after.shown, first)).toBeNull();
        expect(after.base.checks).toEqual({ ...STORED.checks, interview: 'clear' });
    });
});

describe("the member's Withdraw on their own requests", () => {
    const req = (kind: MyRequestRow['kind'], outcome: string | null): MyRequestRow => ({
        id: 'r1', kind, ladderStage: null, stageId: null, outcome, outcomeShown: null, holderId: null, reapplyAfter: null, createdAt: '2026-11-28T12:00:00Z', decidedAt: null, title: null, interviewAt: null,
    });
    it('is offered on a clearance request still open, and not once it is with command or decided', () => {
        expect(withdrawOffered(req('vetting', null))).toBe(true);
        expect(withdrawOffered(req('vetting', 'referred_command'))).toBe(false);
        expect(withdrawOffered(req('vetting', 'on_hold'))).toBe(false);
        expect(withdrawOffered(req('vetting', 'refused'))).toBe(false);
    });
    it('stays as it was for the other kinds: an application or a transfer open or on hold; never an appeal', () => {
        expect(withdrawOffered(req('application', 'on_hold'))).toBe(true);
        expect(withdrawOffered(req('transfer', null))).toBe(true);
        expect(withdrawOffered(req('application', 'declined'))).toBe(false);
        expect(withdrawOffered(req('ban_appeal', null))).toBe(false);
    });
});

describe('Close, no further action on a vetting case', () => {
    const input = (over: Partial<Parameters<typeof decisionsFor>[0]> = {}) => ({ kind: 'vetting' as const, outcome: null, ladderStage: 'references_out', canWrite: true, can: (p: string) => p === 'hr:recruiter', ...over });

    it('the caseworker is offered it beside Grant and Refuse, saying their clearance stays and they may ask again', () => {
        const close = decisionsFor(input()).find((d) => d.key === 'close');
        expect(decisionsFor(input()).map((d) => d.key)).toEqual(['vetting_grant', 'vetting_refuse', 'stage_next', 'stage_back', 'close']);
        expect(close).toMatchObject({ label: 'Close, no further action', tone: 'default', consequence: 'Needs a reason. Their clearance stays as it is, and they may ask again.' });
    });

    it('nobody else is, nor on a decided case or one the viewer may not write', () => {
        expect(decisionsFor(input({ can: () => false }))).toEqual([]);
        expect(decisionsFor(input({ outcome: 'refused' }))).toEqual([]);
        expect(decisionsFor(input({ canWrite: false }))).toEqual([]);
    });

    it('it closes on hr:close_case with the reason, in vetting\'s words', async () => {
        const { act } = show(vettingRead(), ['hr:recruiter'], stored());
        fireEvent.click(await screen.findByRole('button', { name: /Close, no further action/ }));
        const dialog = await screen.findByRole('dialog');
        expect(dialog).toHaveTextContent('Their clearance stays as it is, and they may ask again.');
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Asked for the wrong level.' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Close the case' }));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:close_case', { caseId: CASE_ID, reason: 'Asked for the wrong level.' }));
    });
});
