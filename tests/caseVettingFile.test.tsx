import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within, act as rtlAct } from '@testing-library/react';

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));

import CaseFileView, { type ApplicationSupport, type CaseFileProps, type InterviewKit } from '../components/views/peopleOps/caseFile/CaseFileView';
import { decisionsFor, landPeopleCase, type CaseRead } from '../components/views/peopleOps/caseFile/caseFileModel';
import { checklistActs, fileEntries, procedureOf, settledStageMove, stepAhead, stepVerb } from '../components/views/peopleOps/caseFile/caseProcedure';
import type { RecruitmentRowView } from '../components/views/peopleOps/peopleOpsClient';
import type { PeopleInterviewRow } from '../lib/peopleOpsReads';
import { PEOPLE_OPS_UPDATE_EVENT } from '../lib/peopleOpsRealtime';

// =============================================================================
// The case file. (A) A vetting case reads top to bottom as its procedure: a done step folds to one row, the step it is at
// holds its checks as a compact checklist and every act under "What you can do" (the move on filled), the steps ahead are
// dim rows saying what happens there, Close under "Other ways it ends"; every act and gate as before, hidden from who may
// not use it. (B) A step that folds opens on its name as well as its count, in both layouts. A stage move is drawn at once
// from the server's answer, before the case's own re-read lands; a refused one changes nothing. The case's interviews are
// read once, though the list is drawn before the read lands. Before a conversation, the invitation is the one act that
// books the interview.
// =============================================================================

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-000000000011';
const ME = 10;
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const fromNow = (ms: number) => new Date(NOW + ms).toISOString();

const entry = (id: string, o: Record<string, unknown> = {}) => ({
    id, kind: 'note', internal: true, message: `Entry ${id}`, authorId: ME, statementBy: null, named: null, link: null,
    action: 'entry', createdAt: ago(DAY), editedAt: null, ...o,
});
const move = (id: string, words: string, days: number) => entry(id, { kind: 'stage', action: 'stage_moved', message: words, createdAt: ago(days * DAY) });
/** At Panel: the opening note, the move to References out, a note there, the move to Panel and a note there (newest first). */
const PANEL_LOG = [
    entry('n2', { createdAt: ago(DAY), message: 'Panel is me and Mara.' }),
    move('m2', 'Moved on to Panel by Pilot Ten.', 2),
    entry('n1', { createdAt: ago(4 * DAY) }),
    move('m1', 'Moved on to References out by Pilot Ten.', 6),
    entry('o', { action: 'opened', createdAt: ago(10 * DAY), message: 'Opened to consider Secret by Pilot Ten. Reason: supply routes.' }),
];

function raw(file: Record<string, unknown> = {}, over: Record<string, unknown> = {}) {
    return {
        peopleCase: {
            view: 'full', canWrite: true,
            caseFile: {
                id: CASE_ID, kind: 'vetting', sensitivity: 'restricted', subjectName: 'Vexa Moor', subjectHandle: 'vexa', subjectUserId: 20,
                applicantUserId: 20, complainantUserId: null, complainantWithheld: false, ownerId: ME, ladderStage: 'panel',
                courtFromStage: null, outcome: null, outcomeReason: null, outcomeShown: null, decidedAt: null,
                allegation: 'Opened to consider Secret by Pilot Ten. Reason: supply routes.', createdAt: ago(10 * DAY), stageDueAt: fromNow(3 * DAY), ...file,
            },
            entries: PANEL_LOG, entriesNext: null,
            accessList: [{ userId: ME, canWrite: true, addedBy: ME, addedAt: ago(MIN), addedReason: null }],
            recused: [], recusedComplete: true, courtRef: null, appealId: null, ...over,
        },
    };
}
const land = (r: unknown): CaseRead => landPeopleCase(r);
const STORED = {
    requestedClearanceId: 3,
    checks: { rsiProfile: 'clear', orgHistory: 'clear', internalRecord: 'flagged' },
    comments: { internalRecord: 'One Observation in March, closed.' },
};
const sent = (data: unknown) => ({ success: true, data });

type Answer = (action: string, payload: Record<string, unknown>) => Promise<unknown>;
const answering = (moveAnswer?: Answer): Answer => async (action, payload) => {
    if (action === 'hr:get_application_data') return sent(STORED);
    if (moveAnswer && (action === 'hr:move_case_stage' || action === 'hr:move_stage')) return moveAnswer(action, payload);
    return sent({});
};

function show(load: CaseFileProps['load'], held: string[], answer: Answer = answering(), over: Partial<CaseFileProps> = {}) {
    const act = vi.fn(answer);
    const loadFn = vi.fn(load);
    const props: CaseFileProps = {
        caseId: CASE_ID, now: NOW, selfId: ME, can: (p: string) => held.includes(p), load: loadFn, act, onPeopleOps: vi.fn(), onCasework: vi.fn(),
        members: [], clearances: [{ id: 3, name: 'Secret', level: 3 }], ranks: [], units: [], finances: false, government: false, onToast: vi.fn(), ...over,
    };
    render(<CaseFileView {...props} />);
    return { act, load: loadFn };
}
const once = (read: CaseRead): CaseFileProps['load'] => async () => read;
const states = () => Array.from(document.querySelectorAll('[data-step]')).map((li) => li.getAttribute('data-step-state'));
const acts = () => Array.from(document.querySelectorAll('[data-decision]')).map((b) => b.getAttribute('data-decision'));
const actsIn = (el: Element | null) => Array.from(el?.querySelectorAll('[data-decision]') ?? []).map((b) => b.getAttribute('data-decision'));
const step = (i: number) => document.getElementById(`case-step-${i}`) as HTMLElement;
const R = ['hr:recruiter'];

afterEach(cleanup);

// ── A. The vetting file. ─────────────────────────────────────────────────────────

describe('a vetting case reads top to bottom as its procedure', () => {
    it('done steps fold to a row, the step it is at holds the checks and every act, the step ahead says what happens there', async () => {
        show(once(land(raw())), R);
        await waitFor(() => expect(within(step(2)).getByTestId('case-vetting-checks')).toBeInTheDocument());
        expect(screen.getByTestId('case-procedure')).toHaveAttribute('data-layout', 'checklist');
        expect(screen.getByRole('heading', { level: 2, name: 'The steps' })).toBeInTheDocument();
        expect(states()).toEqual(['done', 'done', 'now', 'next']);
        // The done rows: their name, Done, the first its opening day, each its entries behind a fold.
        expect(screen.getByTestId('case-step-tag-0')).toHaveTextContent('Done');
        expect(screen.getByTestId('case-step-summary-0')).toHaveTextContent('Opened 30 Nov');
        expect(screen.getByTestId('case-step-fold-1')).toHaveTextContent('2 entries');
        expect(screen.queryByTestId('case-step-log-1')).toBeNull();
        // The step it is at: Now, since the move into it, the checks as a checklist with their count, its log, its acts.
        expect(screen.getByTestId('case-step-tag-2')).toHaveTextContent('Now');
        expect(screen.getByTestId('case-step-since')).toHaveTextContent('Since 08 Dec');
        await waitFor(() => expect(screen.getByTestId('case-vetting-done')).toHaveTextContent('3 of 4 done'));
        expect(within(step(2)).getByText('One Observation in March, closed.')).toBeInTheDocument();
        expect(within(step(2)).getByTestId('case-step-log-2')).toHaveTextContent('Panel is me and Mara.');
        expect(within(step(2)).getByRole('heading', { name: 'What you can do' })).toBeInTheDocument();
        expect(actsIn(screen.getByTestId('case-step-acts-2'))).toEqual(['stage_next', 'stage_back']);
        // One act filled, the move on. Grant waits for Sign-off: nowhere on the file before it.
        expect(document.querySelector('[data-decision="stage_next"]')).toHaveAttribute('data-tone', 'primary');
        expect(document.querySelector('[data-decision="vetting_grant"]')).toBeNull();
        expect(document.querySelector('[data-decision="vetting_refuse"]')).toHaveAttribute('data-tone', 'risk');
        // The step ahead: a dim row, Last, saying what happens there, no act on it.
        expect(screen.getByTestId('case-step-tag-3')).toHaveTextContent('Last');
        expect(screen.getByTestId('case-step-ahead-3')).toHaveTextContent('Grant the clearance or refuse it.');
        expect(actsIn(step(3))).toEqual([]);
        // Refuse and Close, under Other ways it ends.
        expect(actsIn(screen.getByTestId('case-ends'))).toEqual(['vetting_refuse', 'close']);
        // Whose move, and the level asked (the checks' own read, named from the org's levels), in the dossier.
        expect(screen.getByTestId('case-now-move')).toHaveTextContent('Your move: finish the checks');
        expect(screen.getByTestId('case-asked-level')).toHaveTextContent('Secret');
        // The checks and every step are classified content.
        expect(screen.getByTestId('case-vetting-checks')).toHaveAttribute('data-capture', 'classified');
        for (const i of [0, 1, 2, 3]) expect(step(i).querySelector('article')).toHaveAttribute('data-capture', 'classified');
    });

    it('at Sign-off the grant is the filled act, the move back after it; Refuse stays under Other ways it ends, beside Close', async () => {
        show(once(land(raw({ ladderStage: 'sign_off' }, { entries: [] }))), R);
        await waitFor(() => expect(screen.getByTestId('case-step-acts-3')).toBeInTheDocument());
        expect(actsIn(screen.getByTestId('case-step-acts-3'))).toEqual(['vetting_grant', 'stage_back']);
        expect(document.querySelector('[data-decision="vetting_grant"]')).toHaveAttribute('data-tone', 'primary');
        expect(actsIn(screen.getByTestId('case-ends'))).toEqual(['vetting_refuse', 'close']);
        expect(screen.getByTestId('case-now-move')).toHaveTextContent('Your move: grant or refuse');
    });

    it('hidden, never greyed: no checks and no act for one who is not a caseworker; read-only checks and no act for one who may not write', async () => {
        const a = show(once(land(raw())), ['hr:case:break_glass']);
        await screen.findByTestId('case-procedure');
        expect(screen.queryByTestId('case-vetting-checks')).toBeNull();
        expect(acts()).toEqual([]);
        expect(a.act).not.toHaveBeenCalledWith('hr:get_application_data', expect.anything());
        expect(screen.queryByTestId('case-asked-level')).toBeNull();
        expect(states()).toEqual(['done', 'done', 'now', 'next']);
        cleanup();
        show(once(land(raw({}, { canWrite: false }))), R);
        await waitFor(() => expect(screen.getByTestId('case-vetting-done')).toBeInTheDocument());
        expect(within(screen.getByTestId('case-vetting-checks')).queryAllByRole('radio')).toHaveLength(0);
        expect(screen.queryByTestId('case-vetting-save')).toBeNull();
        expect(acts()).toEqual([]);
        expect(document.querySelector('[disabled][data-decision]')).toBeNull();
        // At Sign-off too: neither Grant on its step nor Refuse under the ends, and no ends drawn for nothing.
        cleanup();
        show(once(land(raw({ ladderStage: 'sign_off' }, { canWrite: false, entries: [] }))), R);
        await screen.findByTestId('case-procedure');
        expect(acts()).toEqual([]);
        expect(screen.queryByTestId('case-ends')).toBeNull();
        cleanup();
        show(once(land(raw({ ladderStage: 'sign_off' }, { entries: [] }))), ['hr:case:break_glass']);
        await screen.findByTestId('case-procedure');
        expect(acts()).toEqual([]);
        expect(screen.queryByTestId('case-ends')).toBeNull();
    });

    it('decided: the checks sit in its outcome, read-only, and nothing is offered', async () => {
        show(once(land(raw({ ladderStage: 'sign_off', outcome: 'granted', decidedAt: ago(DAY) }))), R);
        await waitFor(() => expect(within(step(3)).getByTestId('case-vetting-checks')).toBeInTheDocument());
        expect(states()).toEqual(['done', 'done', 'done', 'outcome']);
        expect(within(step(3)).getByTestId('case-decided')).toHaveTextContent('Granted');
        expect(within(screen.getByTestId('case-vetting-checks')).queryAllByRole('radio')).toHaveLength(0);
        expect(acts()).toEqual([]);
    });

    it('a phone: one column, the step strip first, and every control it adds stands 44px under md', async () => {
        show(once(land(raw())), R);
        await waitFor(() => expect(screen.getByTestId('case-vetting-save')).toBeInTheDocument());
        expect(screen.getByTestId('case-step-strip')).toHaveClass('md:hidden');
        for (const b of within(screen.getByTestId('case-step-strip')).getAllByRole('button')) expect(b).toHaveClass('min-h-11');
        for (const el of [
            screen.getByTestId('case-step-fold-1'), screen.getByTestId('case-step-toggle-1'), screen.getByTestId('case-vetting-save'),
            screen.getByTestId('case-vetting-note-interview'),
        ]) expect(el.className).toMatch(/max-md:min-h-11|(^|\s)min-h-11/);
        for (const b of acts()) expect(document.querySelector(`[data-decision="${b}"]`)).toHaveClass('min-h-11');
        expect(screen.getByTestId('case-step-acts-2')).toHaveClass('grid', 'sm:grid-cols-2');
    });
});

// ── B. A step that folds opens on its name ──────────────────────────────────────────

describe('a step that folds opens on its name as on its count', () => {
    it('the checklist (vetting): the name and the fold each open and close the same step', async () => {
        show(once(land(raw())), R);
        const name = await screen.findByTestId('case-step-toggle-1');
        expect(name).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(name);
        expect(screen.getByTestId('case-step-log-1')).toHaveTextContent('Moved on to References out by Pilot Ten.');
        expect(name).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByTestId('case-step-fold-1')).toHaveAttribute('aria-expanded', 'true');
        fireEvent.click(name);
        expect(screen.queryByTestId('case-step-log-1')).toBeNull();
        fireEvent.click(screen.getByTestId('case-step-fold-1'));
        expect(screen.getByTestId('case-step-log-1')).toBeInTheDocument();
        // The step it is at is always open; its name is no toggle.
        expect(screen.queryByTestId('case-step-toggle-2')).toBeNull();
    });

    it('the ladder (conduct): a done step opens on its name too', async () => {
        const log = [entry('c'), move('mv', 'Moved on to Statement taken by Pilot Ten.', 2), entry('b', { createdAt: ago(4 * DAY), message: 'Spoke to the crew.' })];
        show(once(land(raw({ kind: 'conduct', ladderStage: 'statement_taken', allegation: 'Left a rescue.' }, { entries: log }))), R);
        const name = await screen.findByTestId('case-step-toggle-0');
        expect(screen.getByTestId('case-procedure')).not.toHaveAttribute('data-layout');
        expect(screen.queryByTestId('case-step-log-0')).toBeNull();
        fireEvent.click(name);
        expect(screen.getByTestId('case-step-log-0')).toHaveTextContent('Spoke to the crew.');
        fireEvent.click(name);
        expect(screen.queryByTestId('case-step-log-0')).toBeNull();
    });
});

// ── A stage move settles on its own answer ──────────────────────────────────────

function deferred<T>() {
    let resolve: (v: T) => void = () => undefined;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
}

describe('a stage move is drawn at once from the server\'s answer (the steps lagged the toast)', () => {
    it('vetting: the step it moved to is Now before the re-read lands, its move on the log; the read then replaces it; typed checks stay', async () => {
        const reread = deferred<CaseRead>();
        let reads = 0;
        const { act, load } = show(
            async () => { reads += 1; return reads === 1 ? land(raw()) : reread.promise; }, R,
            answering(async () => sent({ caseId: CASE_ID, stage: 'sign_off', dueAt: fromNow(14 * DAY) })),
        );
        await waitFor(() => expect(screen.getByTestId('case-vetting-save')).toBeInTheDocument());
        // Typed, not saved, before the move.
        fireEvent.click(within(document.querySelector('[data-check="interview"]') as HTMLElement).getByRole('radio', { name: 'Flagged' }));
        fireEvent.click(screen.getByRole('button', { name: /^Move to Sign-off/ }));
        fireEvent.click(await screen.findByTestId('case-reason-stage_next-submit'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:move_case_stage', { caseId: CASE_ID, from: 'panel', to: 'sign_off' }));
        // Drawn at once: the re-read was asked for and has not landed.
        await waitFor(() => expect(states()).toEqual(['done', 'done', 'done', 'now']));
        expect(load).toHaveBeenCalledTimes(2);
        expect(within(step(3)).getByTestId('case-step-log-3')).toHaveTextContent('Moved on to Sign-off.');
        expect(screen.getByTestId('case-step-fold-2')).toHaveTextContent('2 entries');
        expect(actsIn(screen.getByTestId('case-step-acts-3'))).toEqual(['vetting_grant', 'stage_back']);
        expect(actsIn(screen.getByTestId('case-ends'))).toEqual(['vetting_refuse', 'close']);
        // The checks moved with the step and kept what was typed; the record was not read again.
        expect(within(step(3)).getByTestId('case-vetting-checks')).toBeInTheDocument();
        expect(document.querySelector('[data-check="interview"]')).toHaveAttribute('data-check-state', 'flagged');
        expect(act.mock.calls.filter(([a]) => a === 'hr:get_application_data')).toHaveLength(1);
        // The case's own read lands: its line, never the drawn one beside it.
        reread.resolve(land(raw({ ladderStage: 'sign_off' }, { entries: [move('m3', 'Moved on to Sign-off by Pilot Ten.', 0), ...PANEL_LOG] })));
        await waitFor(() => expect(screen.getByTestId('case-step-log-3')).toHaveTextContent('Moved on to Sign-off by Pilot Ten.'));
        expect(screen.queryByText('Moved on to Sign-off.')).toBeNull();
        expect(states()).toEqual(['done', 'done', 'done', 'now']);
    });

    it('a read that moved on under the open dialog is never drawn back to the move pressed', async () => {
        let stage = 'references_out';
        const reread = deferred<CaseRead>();
        let reads = 0;
        show(async () => {
            reads += 1;
            if (reads <= 2) return land(raw({ ladderStage: stage }, { entries: [] }));
            return reread.promise;
        }, R);
        await waitFor(() => expect(screen.getByTestId('case-step-acts-1')).toBeInTheDocument());
        fireEvent.click(screen.getByRole('button', { name: /^Move to Panel/ }));
        await screen.findByTestId('case-reason-stage_next-submit');
        // A colleague takes it to Sign-off; the relay's read lands under the dialog.
        stage = 'sign_off';
        rtlAct(() => { window.dispatchEvent(new CustomEvent(PEOPLE_OPS_UPDATE_EVENT, { detail: { kind: 'case', id: CASE_ID } })); });
        await waitFor(() => expect(states()).toEqual(['done', 'done', 'done', 'now']));
        fireEvent.click(screen.getByTestId('case-reason-stage_next-submit'));
        await waitFor(() => expect(reads).toBe(3));
        // Still where the read says, never back at the Panel the dialog was opened for.
        expect(states()).toEqual(['done', 'done', 'done', 'now']);
        expect(screen.queryByText('Moved on to Panel.')).toBeNull();
    });

    it('a refused move changes nothing: the step stays, the dialog says the server\'s words', async () => {
        show(once(land(raw())), R, answering(async () => { throw new Error('The case moved since you opened it. Open it again.'); }));
        await waitFor(() => expect(screen.getByTestId('case-step-acts-2')).toBeInTheDocument());
        fireEvent.click(screen.getByRole('button', { name: /^Move to Sign-off/ }));
        fireEvent.click(await screen.findByTestId('case-reason-stage_next-submit'));
        expect(await screen.findByText('The case moved since you opened it. Open it again.')).toBeInTheDocument();
        expect(states()).toEqual(['done', 'done', 'now', 'next']);
        expect(screen.queryByText('Moved on to Sign-off.')).toBeNull();
    });

    it('an application: the card is at the stage the server answered at once, before the case and the card are read again', async () => {
        const STAGES = [
            { id: 's0', name: 'Review', stageType: 'review' }, { id: 's1', name: 'Screening', stageType: 'screening' },
            { id: 's2', name: 'Interview', stageType: 'conversation' }, { id: 's3', name: 'Decision', stageType: 'decision' },
        ].map((s, i) => ({ ...s, position: i, dueDays: null }));
        const row = (stageId: string): RecruitmentRowView => ({
            id: CASE_ID, withheld: false, level: 'full', canWrite: true, kind: 'application', tier: 'routine',
            subject: { name: 'Wren Castell', handle: 'wren', userId: 9 } as RecruitmentRowView['subject'], ladderStage: null, stageId, ownerId: ME,
            outcome: null, createdAt: ago(10 * DAY), stageDueAt: null, overdue: false,
            card: { source: 'public_page', vacancyId: null, matchMet: null, matchTotal: null, sponsorship: null, stageEnteredAt: null, priorBan: null } as RecruitmentRowView['card'],
        });
        const app = land(raw({ kind: 'application', ladderStage: null, subjectName: 'Wren Castell', subjectUserId: 9, applicantUserId: 9, sensitivity: 'routine', stageDueAt: null, allegation: null }, { entries: [], decide: null }));
        const reread = deferred<CaseRead>();
        let reads = 0;
        const readPipeline = vi.fn(async () => ({ stages: STAGES, row: row('s1') }));
        const { act } = show(
            async () => { reads += 1; return reads === 1 ? app : reread.promise; }, R,
            answering(async () => sent({ caseId: CASE_ID, stageId: 's2' })),
            { application: { readPipeline, loadInterviews: vi.fn(async () => []), positionsOf: () => [], memberCount: 5, memberLimit: 50, cooldownDays: 30 } },
        );
        await waitFor(() => expect(states()).toEqual(['done', 'now', 'next', 'last']));
        fireEvent.click(document.querySelector('[data-decision="application_next"]') as HTMLElement);
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:move_stage', { caseId: CASE_ID, toStageId: 's2', baseStageId: 's1' }));
        await waitFor(() => expect(states()).toEqual(['done', 'done', 'now', 'last']));
        // Nothing read the card again yet: the case's own read has not landed.
        expect(readPipeline).toHaveBeenCalledTimes(1);
        // The next act sends the stage the server answered.
        expect(acts()).toContain('application_next');
    });
});

// ── The case's interviews read once ─────────────────────────────────────────────

describe('the case\'s interviews are read once for one screen', () => {
    it('the list drawn before the read lands waits on that read rather than reading again', async () => {
        const STAGES = [
            { id: 's0', name: 'Review', stageType: 'review' }, { id: 's1', name: 'Interview', stageType: 'conversation' }, { id: 's2', name: 'Decision', stageType: 'decision' },
        ].map((s, i) => ({ ...s, position: i, dueDays: null }));
        const row = { id: CASE_ID, withheld: false, level: 'full', canWrite: true, kind: 'application', tier: 'routine', subject: { name: 'Wren Castell', handle: 'wren', userId: 9 }, ladderStage: null, stageId: 's1', ownerId: ME, outcome: null, createdAt: ago(10 * DAY), stageDueAt: null, overdue: false, card: { source: 'public_page', vacancyId: null, matchMet: null, matchTotal: null, sponsorship: null, stageEnteredAt: null, priorBan: null } } as unknown as RecruitmentRowView;
        const interviews = deferred<PeopleInterviewRow[]>();
        const loadInterviews = vi.fn(() => interviews.promise);
        const kit: InterviewKit = {
            loadSheet: vi.fn(async () => { throw new Error('no sheet'); }), protocolOf: () => null, nameOf: () => 'A member',
            loadInterviewers: vi.fn(async () => []), confirm: vi.fn(async () => true), onReschedule: vi.fn(), timeZone: 'UTC',
        };
        const support: ApplicationSupport = { readPipeline: vi.fn(async () => ({ stages: STAGES, row })), loadInterviews, interviewKit: kit, positionsOf: () => [], memberCount: 5, memberLimit: 50, cooldownDays: 30 };
        const app = land(raw({ kind: 'application', ladderStage: null, subjectName: 'Wren Castell', subjectUserId: 9, applicantUserId: 9, sensitivity: 'routine', stageDueAt: null, allegation: null }, { entries: [], decide: null }));
        show(once(app), R, answering(), { application: support });
        // The pipeline lands first: the conversation stage draws its interviews' list while their read is still out.
        await waitFor(() => expect(document.querySelector('[data-case-interviews]')).not.toBeNull());
        interviews.resolve([]);
        await waitFor(() => expect(document.querySelector('[data-case-interviews]')?.textContent ?? '').not.toBe(''));
        expect(loadInterviews).toHaveBeenCalledTimes(1);
    });
});

// ── The pure parts ──────────────────────────────────────────────────────────────────

describe('the checklist\'s model', () => {
    const vetting = (rung: string) => (land(raw({ ladderStage: rung })) as Extract<CaseRead, { view: 'full' }>).file;
    const offered = (rung: string) => decisionsFor({ kind: 'vetting', outcome: null, ladderStage: rung, canWrite: true, can: (p) => p === 'hr:recruiter' });

    it('every act on the step it is at, one filled (the move on, else the kind\'s own), the rest under the ends', () => {
        const at = (rung: string) => checklistActs(offered(rung), procedureOf(vetting(rung), {}), 'vetting');
        expect(at('panel').now.map((d) => `${d.key}:${d.tone}`)).toEqual(['stage_next:primary', 'stage_back:default']);
        expect(at('sign_off').now.map((d) => `${d.key}:${d.tone}`)).toEqual(['vetting_grant:primary', 'stage_back:default']);
        expect(at('requested').now.map((d) => d.key)).toEqual(['stage_next']);
        // Grant on Sign-off alone: before it, nowhere at all.
        for (const rung of ['requested', 'references_out', 'panel']) {
            expect([...at(rung).now, ...at(rung).ends].map((d) => d.key), rung).not.toContain('vetting_grant');
        }
        // Refuse under Other ways it ends at every step, beside Close.
        for (const rung of ['requested', 'references_out', 'panel', 'sign_off']) {
            expect(at(rung).ends.map((d) => `${d.key}:${d.tone}`), rung).toEqual(['vetting_refuse:risk', 'close:default']);
        }
        // The acts themselves are decisionsFor's: same keys, labels and consequences.
        const drawn = (rung: string) => [...at(rung).now, ...at(rung).ends].map((d) => `${d.key}|${d.label}|${d.consequence}`).sort();
        expect(drawn('sign_off')).toEqual(offered('sign_off').map((d) => `${d.key}|${d.label}|${d.consequence}`).sort());
        expect(drawn('panel')).toEqual(offered('panel').filter((d) => d.key !== 'vetting_grant').map((d) => `${d.key}|${d.label}|${d.consequence}`).sort());
        // A viewer offered nothing is drawn nothing; other kinds keep their acts where they were.
        expect(checklistActs([], procedureOf(vetting('sign_off'), {}), 'vetting')).toEqual({ now: [], ends: [] });
    });

    it('a vetting step ahead says what happens there; the Now line names the move; other kinds say neither', () => {
        expect(stepAhead('vetting', 'sign_off')).toBe('Grant the clearance or refuse it.');
        expect(stepAhead('conduct', 'finding')).toBeNull();
        expect(stepVerb('vetting', 'panel')).toBe('finish the checks');
        expect(stepVerb('conduct', 'reported')).toBeNull();
        expect(stepVerb('vetting', null)).toBeNull();
    });

    it("a settled move is the server's line in its shape: internal, a stage line, filed under the step it moved to", () => {
        const s = settledStageMove({ to: 'sign_off', back: false, dueAt: null, selfId: ME, at: new Date(NOW).toISOString(), kind: 'vetting' });
        expect(s.patch).toEqual({ ladderStage: 'sign_off', stageDueAt: null });
        expect(s.entry).toMatchObject({ kind: 'stage', internal: true, action: 'stage_moved', message: 'Moved on to Sign-off.', authorId: ME });
        const f = { ...vetting('panel'), ...s.patch };
        const filed = fileEntries([s.entry, ...(land(raw()) as Extract<CaseRead, { view: 'full' }>).entries], procedureOf(f, {}), 'vetting');
        expect((filed.get(3) ?? []).map((e) => e.id)).toEqual([s.entry.id]);
        expect((filed.get(2) ?? []).map((e) => e.id)).toEqual(['m2', 'n2']);
        expect(settledStageMove({ to: 'references_out', back: true, dueAt: null, selfId: ME, at: 'x', kind: 'vetting' }).entry.message).toBe('Moved back to References out.');
    });
});

describe('Before a conversation, one act books the interview', () => {
    const app = (next: { id: string; name: string; stageType: string }, over: Record<string, unknown> = {}) => decisionsFor({
        kind: 'application', outcome: null, ladderStage: null, canWrite: true, can: (p) => p === 'hr:recruiter', canSchedule: true,
        application: { next, final: false, nextFinal: false }, ...over,
    }).map((d) => d.key);

    it('the invitation alone, never Schedule beside it; Schedule stays where no invitation is offered', () => {
        expect(app({ id: 's2', name: 'Interview', stageType: 'conversation' })).toEqual(['application_next', 'application_decline']);
        expect(app({ id: 's1', name: 'Screening', stageType: 'screening' })).toEqual(['application_next', 'application_decline', 'application_schedule']);
        expect(app({ id: 's2', name: 'Interview', stageType: 'conversation' }, { outcome: 'on_hold' })).toEqual(['application_resume', 'application_decline', 'application_schedule']);
        expect(app({ id: 's2', name: 'Interview', stageType: 'conversation' }, { canSchedule: false })).toEqual(['application_next', 'application_decline']);
    });
});
