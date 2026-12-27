import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));

import CaseFileView, { type ApplicationSupport, type CaseFileProps } from '../components/views/peopleOps/caseFile/CaseFileView';
import { landPeopleCase, type CaseEntryView, type CaseRead } from '../components/views/peopleOps/caseFile/caseFileModel';
import { fileEntries, foldWords, leadAnswersOf, nowOf, procedureOf, stepOfDecision } from '../components/views/peopleOps/caseFile/caseProcedure';
import type { RecruitmentRowView } from '../components/views/peopleOps/peopleOpsClient';

// =============================================================================
// The case file as its kind's procedure (direction B): the steps per kind, whose move it is for every reader, each act only
// for the viewer the server lets do it, an application's own acts on its file (the Recruitment row's, same actions), Post the
// move only once both leads have answered, the log filed under the step it was written in with done steps folded to a count,
// the decided case, and Give. The model is pure (caseProcedure.ts); the screen is driven over a landed `people_case`.
// =============================================================================

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NOW = Date.parse('2026-12-07T21:10:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-000000000001';
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const fromNow = (ms: number) => new Date(NOW + ms).toISOString();

const entry = (id: string, o: Record<string, unknown> = {}) => ({
    id, kind: 'note', internal: true, message: `Entry ${id}`, authorId: 10, statementBy: null, named: null, link: null,
    action: 'entry', createdAt: ago(2 * DAY), editedAt: null, ...o,
});
function raw(file: Record<string, unknown> = {}, over: Record<string, unknown> = {}) {
    return {
        peopleCase: {
            view: 'full', canWrite: true,
            caseFile: {
                id: CASE_ID, kind: 'conduct', sensitivity: 'restricted', subjectName: 'Dex Halloran', subjectHandle: 'dex', subjectUserId: 20,
                applicantUserId: null, complainantUserId: 21, complainantWithheld: false, ownerId: 10, ladderStage: 'reported',
                courtFromStage: null, outcome: null, outcomeReason: null, outcomeShown: null, decidedAt: null,
                allegation: 'Left a rescue mid-op.', createdAt: ago(6 * DAY), stageDueAt: fromNow(2 * DAY), ...file,
            },
            entries: [entry('e1')], entriesNext: null,
            accessList: [{ userId: 10, canWrite: true, addedBy: 10, addedAt: ago(MIN), addedReason: null }],
            recused: [], recusedComplete: true, courtRef: null, appealId: null, ...over,
        },
    };
}
const land = (r: unknown): CaseRead => landPeopleCase(r);

function show(read: CaseRead, held: string[], over: Partial<CaseFileProps> = {}) {
    const act = vi.fn(async () => ({}));
    const load = vi.fn(async () => read);
    const onToast = vi.fn();
    const props: CaseFileProps = {
        caseId: CASE_ID, now: NOW, selfId: 10, can: (p: string) => held.includes(p), load, act, onPeopleOps: vi.fn(), onCasework: vi.fn(),
        members: [], clearances: [], ranks: [], units: [], finances: false, government: false, onToast, ...over,
    };
    render(<CaseFileView {...props} />);
    return { act, load, onToast };
}
const acts = () => Array.from(document.querySelectorAll('[data-decision]')).map((b) => b.getAttribute('data-decision'));
const stepsOnScreen = () => Array.from(document.querySelectorAll('[data-step]')).map((li) => li.querySelector('h3')?.textContent);

afterEach(cleanup);

// ── The model ───────────────────────────────────────────────────────────────────────

const file = (over: Record<string, unknown> = {}) => (land(raw(over)) as Extract<CaseRead, { view: 'full' }>).file;
const e = (id: string, o: Partial<CaseEntryView> = {}): CaseEntryView => ({
    id, kind: 'note', internal: true, message: id, authorId: 10, statementBy: null, named: null, link: null, action: 'entry', createdAt: ago(DAY), editedAt: null, ...o,
});

describe('the steps per kind', () => {
    it('a conduct case has three (the court is a way out, not a step); a decided one has its last step current', () => {
        const open = procedureOf(file({ ladderStage: 'statement_taken' }), {});
        expect(open.steps.map((s) => s.label)).toEqual(['Reported', 'Statement taken', 'Finding']);
        expect(open.current).toBe(1);
        expect(procedureOf(file({ outcome: 'upheld', ladderStage: 'finding' }), {})).toMatchObject({ current: 2, decided: true });
        expect(procedureOf(file({ ladderStage: 'with_court', courtFromStage: 'finding' }), {})).toMatchObject({ court: true, current: 2 });
    });

    it("an application has the org's own stages, with a hold parked on its stage; without a read, one step only", () => {
        const stages = ['Review', 'Screening', 'Conversation', 'Decision'].map((name, i) => ({ id: `s${i}`, name }));
        const held = procedureOf(file({ kind: 'application', ladderStage: null, outcome: 'on_hold' }), { pipeline: { stages, stageId: 's0' } });
        expect(held.steps.map((s) => s.label)).toEqual(['Review', 'Screening', 'Conversation', 'Decision']);
        expect(held.current).toBe(0);
        expect(procedureOf(file({ kind: 'application', ladderStage: null }), { pipeline: null }).steps.map((s) => s.label)).toEqual(['Application']);
    });

    it("a transfer has four: requested, each lead's, then the post; both answers move it to the post", () => {
        const t = file({ kind: 'transfer', ladderStage: 'gaining_unit' });
        expect(procedureOf(t, { leads: { losing: true, gaining: false, declined: false } })).toMatchObject({ current: 2 });
        const both = procedureOf(t, { leads: { losing: true, gaining: true, declined: false } });
        expect(both.steps.map((s) => s.label)).toEqual(['Requested', 'Losing unit', 'Gaining unit', 'Posted']);
        expect(both.current).toBe(3);
    });
});

describe('the log filed under its steps', () => {
    it("a conduct case's entries go to the stage they were written in, oldest first, by the moves the log records", () => {
        const f = file({ ladderStage: 'statement_taken' });
        const proc = procedureOf(f, {});
        // Newest first, as the read sends them.
        const log = [e('c'), e('move', { action: 'stage_moved', kind: 'stage', message: 'Moved on to Statement taken by Quill Varga.' }), e('b'), e('a')];
        const filed = fileEntries(log, proc, 'conduct');
        expect((filed.get(0) ?? []).map((x) => x.id)).toEqual(['a', 'b']);
        expect((filed.get(1) ?? []).map((x) => x.id)).toEqual(['move', 'c']);
    });

    it('a move back files the same way, and a decision is the last step\'s', () => {
        const f = file({ ladderStage: 'reported' });
        const proc = procedureOf(f, {});
        const log = [e('d'), e('back', { action: 'stage_moved', kind: 'stage', message: 'Moved back to Reported by Quill Varga.' }), e('x'), e('dec', { kind: 'decision' })];
        const filed = fileEntries(log, proc, 'conduct');
        expect((filed.get(2) ?? []).map((x) => x.id)).toEqual([]);
        expect((filed.get(1) ?? []).map((x) => x.id)).toEqual(['dec', 'x']);
        expect((filed.get(0) ?? []).map((x) => x.id)).toEqual(['back', 'd']);
    });

    it("a transfer's lead answers go to their own steps", () => {
        const f = file({ kind: 'transfer', ladderStage: 'gaining_unit' });
        const log = [e('note'), e('lose', { action: 'transfer_losing', kind: 'stage' }), e('open', { action: 'opened', kind: 'system' })];
        const proc = procedureOf(f, { leads: leadAnswersOf(log) });
        const filed = fileEntries(log, proc, 'transfer');
        expect((filed.get(0) ?? []).map((x) => x.id)).toEqual(['open']);
        expect((filed.get(1) ?? []).map((x) => x.id)).toEqual(['lose']);
        expect((filed.get(2) ?? []).map((x) => x.id)).toEqual(['note']);
    });

    it('a count is a count only of a log all loaded: else it carries a plus, or says older entries', () => {
        expect(foldWords(2, true)).toBe('2 entries');
        expect(foldWords(1, true)).toBe('1 entry');
        expect(foldWords(2, false)).toBe('2+ entries');
        expect(foldWords(0, false)).toBe('Older entries');
    });
});

describe('whose move it is', () => {
    const base = (over: Record<string, unknown>, extra: Partial<Parameters<typeof nowOf>[0]> = {}) => {
        const f = file(over);
        const proc = procedureOf(f, {});
        return nowOf({ file: f, proc, response: 'none', leads: { losing: false, gaining: false, declined: false }, held: false, selfId: 99, now: NOW, courtRef: null, outcomeWords: 'Decided', ...extra });
    };
    it('waits on the subject once their response is asked, with the due date', () => {
        const n = base({}, { response: 'asked' });
        expect(n).toMatchObject({ prefix: 'Waiting on ', userId: 20, step: 'Now · step 1 of 3' });
        expect(n.due).toBe(`Response due ${'09 Dec'} · 2 days left`);
    });
    it("else it is the owner's, and \"Your turn\" to the owner", () => {
        expect(base({}, {})).toMatchObject({ userId: 10, suffix: "'s turn" });
        expect(base({}, { selfId: 10 })).toMatchObject({ prefix: 'Your turn', userId: null });
        expect(base({ ownerId: null }, {}).prefix).toBe('Unassigned');
    });
    it('a transfer waits on the lead whose stage it is, then the owner posts', () => {
        expect(base({ kind: 'transfer', ladderStage: 'gaining_unit' }, {}).prefix).toBe("Waiting on the gaining unit's lead");
        const f = file({ kind: 'transfer', ladderStage: 'gaining_unit' });
        const leads = { losing: true, gaining: true, declined: false };
        const n = nowOf({ file: f, proc: procedureOf(f, { leads }), response: 'none', leads, held: false, selfId: 99, now: NOW, courtRef: null, outcomeWords: 'Posted' });
        expect(n.userId).toBe(10);
    });
    it('every act lands on a step or in "Other ways it ends"', () => {
        const proc = procedureOf(file({ ladderStage: 'statement_taken' }), {});
        expect(stepOfDecision('stage_next', proc, 'conduct')).toBe(2);
        expect(stepOfDecision('finding', proc, 'conduct')).toBe(2);
        expect(stepOfDecision('close', proc, 'conduct')).toBeNull();
    });
});

// ── The screen ──────────────────────────────────────────────────────────────────────

describe('a conduct case on the screen', () => {
    it('draws its steps with the open one marked, and the Now line says whose move it is', async () => {
        show(land(raw({ ladderStage: 'statement_taken' })), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        expect(stepsOnScreen()).toEqual(['Reported', 'Statement taken', 'Finding']);
        expect(document.querySelector('[data-step-state="now"] h3')).toHaveTextContent('Statement taken');
        expect(screen.getByTestId('case-now-move')).toHaveTextContent('Your turn');
        expect(screen.getByTestId('case-now')).toHaveTextContent('Now · step 2 of 3');
        cleanup();
        show(land(raw({ ownerId: 31 })), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        expect(screen.getByTestId('case-now-move')).toHaveTextContent("·'s turn");
    });

    it('a reader who may not act still sees whose move it is, and no act, no composer', async () => {
        show(land(raw({}, { canWrite: false })), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        expect(screen.getByTestId('case-now-move')).toHaveTextContent(/turn/);
        expect(acts()).toEqual([]);
        expect(screen.queryByTestId('case-composer')).toBeNull();
        expect(screen.queryByTestId('case-ends')).toBeNull();
    });

    it('each act is hidden from a viewer the server would refuse it (a reader without hr:recruiter gets none; Give needs hr:manager)', async () => {
        const readOfficers = vi.fn(async () => [{ id: 31, name: 'Ada Kerr' }]);
        show(land(raw()), [], { readOfficers });
        await screen.findByTestId('case-header');
        expect(acts()).toEqual([]);
        expect(screen.queryByTestId('case-give-open')).toBeNull();
        cleanup();
        show(land(raw()), ['hr:recruiter'], { readOfficers });
        await screen.findByTestId('case-header');
        expect(acts()).toEqual(['stage_next', 'finding', 'refer_command', 'close']);
        expect(screen.queryByTestId('case-give-open')).toBeNull();
    });

    it('a done step folds to its count, and opens on a tap; the open step lists its own entries, oldest first', async () => {
        const entries = [
            entry('new', { createdAt: ago(MIN), message: 'Second at statement' }),
            entry('move', { action: 'stage_moved', kind: 'stage', createdAt: ago(2 * MIN), message: 'Moved on to Statement taken by Quill Varga.' }),
            entry('r2', { createdAt: ago(3 * MIN), message: 'Second at report' }),
            entry('r1', { createdAt: ago(4 * MIN), message: 'First at report' }),
        ];
        show(land(raw({ ladderStage: 'statement_taken' }, { entries })), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        const fold = screen.getByTestId('case-step-fold-0');
        expect(fold).toHaveTextContent('2 entries');
        expect(screen.queryByText('First at report')).toBeNull();
        const open = screen.getByTestId('case-step-log-1');
        expect(within(open).getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringContaining('Moved on to Statement taken'), expect.stringContaining('Second at statement')]);
        fireEvent.click(fold);
        const first = screen.getByTestId('case-step-log-0');
        expect(within(first).getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringContaining('First at report'), expect.stringContaining('Second at report')]);
    });

    it('a count over a log not all loaded carries a plus', async () => {
        show(land(raw({ ladderStage: 'statement_taken' }, { entries: [entry('a')], entriesNext: 'cursor' })), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        expect(screen.getByTestId('case-step-fold-0')).toHaveTextContent('Older entries');
        expect(screen.getByTestId('case-log-older')).toBeInTheDocument();
    });

    it('Give is the manager\'s, on an undecided case, and hr:reassign_case carries the pick', async () => {
        const readOfficers = vi.fn(async () => [{ id: 31, name: 'Ada Kerr' }]);
        const { act } = show(land(raw()), ['hr:recruiter', 'hr:manager'], { readOfficers });
        fireEvent.click(await screen.findByTestId('case-give-open'));
        fireEvent.change(await screen.findByTestId('case-give-to'), { target: { value: '31' } });
        fireEvent.click(screen.getByTestId('case-give-save'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:reassign_case', { caseId: CASE_ID, toUserId: 31 }));
        cleanup();
        show(land(raw({ outcome: 'not_upheld' })), ['hr:recruiter', 'hr:manager'], { readOfficers });
        await screen.findByTestId('case-header');
        expect(screen.queryByTestId('case-give-open')).toBeNull();
    });

    it('a decided case: the last step holds the outcome, every other step folds, and nothing else is offered', async () => {
        show(land(raw({ outcome: 'upheld', outcomeReason: 'Left the net.', ladderStage: 'finding' })), ['hr:recruiter', 'hr:manager'], { readOfficers: async () => [] });
        await screen.findByTestId('case-header');
        const states = Array.from(document.querySelectorAll('[data-step]')).map((li) => li.getAttribute('data-step-state'));
        expect(states).toEqual(['done', 'done', 'outcome']);
        expect(screen.getByTestId('case-decided')).toHaveTextContent('Upheld');
        expect(screen.getByTestId('case-decided')).toHaveTextContent('Decided: Left the net.');
        expect(screen.getByTestId('case-now-move')).toHaveTextContent('Upheld');
        expect(acts()).toEqual([]);
        expect(screen.queryByTestId('case-composer')).toBeNull();
        expect(screen.queryByTestId('case-ends')).toBeNull();
        expect(screen.queryByTestId('case-give-open')).toBeNull();
    });

    it('the Due acts: Last chased from the log, and Chase, Extend, Proceed without while the response is asked', async () => {
        const entries = [entry('ch', { action: 'chase', createdAt: ago(3 * DAY), message: 'Chased.' }), entry('ask', { action: 'response_asked', createdAt: ago(5 * DAY) })];
        const { act } = show(land(raw({}, { entries })), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        expect(screen.getByTestId('case-last-chased')).toHaveTextContent('Last reminder');
        expect(screen.getByTestId('case-now-move')).toHaveTextContent('Waiting on');
        fireEvent.click(screen.getByTestId('case-chase'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:chase', { caseId: CASE_ID }));
    });
});

describe('an application on its own file', () => {
    const STAGES = ['Review', 'Screening', 'Conversation', 'Decision'].map((name, i) => ({ id: `s${i}`, name, stageType: i === 1 ? 'screening' : 'review', position: i, dueDays: null }));
    const row = (stageId: string, over: Partial<RecruitmentRowView> = {}): RecruitmentRowView => ({
        id: CASE_ID, withheld: false, level: 'full', canWrite: true, kind: 'application', tier: 'routine',
        subject: { name: 'Wren Castell', handle: 'wrencastell', userId: null } as RecruitmentRowView['subject'], ladderStage: null, stageId, ownerId: 10,
        outcome: null, createdAt: ago(10 * DAY), stageDueAt: null, overdue: false, card: { source: 'public_page', vacancyId: null, matchMet: null, matchTotal: null, sponsorship: null, stageEnteredAt: null, priorBan: null },
        ...over,
    });
    const appRaw = (outcome: string | null) => raw({ kind: 'application', ladderStage: null, outcome, subjectUserId: null, applicantUserId: null, subjectName: 'Wren Castell', outcomeReason: outcome === 'on_hold' ? 'Waiting on Polaris.' : null, stageDueAt: null, complainantUserId: null, sensitivity: 'routine' });
    const support = (stageId: string, over: Partial<ApplicationSupport> = {}, rowOver: Partial<RecruitmentRowView> = {}): ApplicationSupport => ({
        readPipeline: vi.fn(async () => ({ stages: STAGES, row: row(stageId, rowOver) })),
        loadInterviews: vi.fn(async () => []),
        positionsOf: () => [], memberCount: 5, memberLimit: 50, cooldownDays: 30, ...over,
    });

    it("draws the org's stages as its steps, the hold on its stage, Resume and Decline there; Resume is hr:resume", async () => {
        const { act } = show(land(appRaw('on_hold')), ['hr:recruiter'], { application: support('s0') });
        await waitFor(() => expect(stepsOnScreen()).toEqual(['Review', 'Screening', 'Conversation', 'Decision']));
        expect(document.querySelector('[data-step-state="now"] h3')).toHaveTextContent('Review');
        expect(screen.getByTestId('case-step-tag-0')).toHaveTextContent('On hold');
        expect(screen.getByTestId('case-hold-reason')).toHaveTextContent('On hold: Waiting on Polaris.');
        expect(screen.getByTestId('case-now-move')).toHaveTextContent('Your turn: resume or decline');
        expect(acts()).toEqual(['application_resume', 'application_decline']);
        fireEvent.click(document.querySelector('[data-decision="application_resume"]') as HTMLElement);
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:resume', { caseId: CASE_ID }));
    });

    it('has no Internal switch on its log: nothing there reaches the applicant, and what is posted is staff only', async () => {
        const { act } = show(land(appRaw(null)), ['hr:recruiter'], { application: support('s0') });
        await screen.findByTestId('case-composer');
        expect(screen.queryByTestId('case-composer-internal')).toBeNull();
        expect(screen.queryByRole('group', { name: 'Show' })).toBeNull();
        fireEvent.change(screen.getByTestId('case-composer-message'), { target: { value: 'Spoke on Discord.' } });
        fireEvent.click(screen.getByTestId('case-composer-submit'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:add_entry', { caseId: CASE_ID, kind: 'note', message: 'Spoke on Discord.', internal: true }));
    });

    it('Decline opens its form in place under "Other ways it ends" (no dialog) and sends hr:decline_application with the stage it was seen at', async () => {
        const { act } = show(land(appRaw(null)), ['hr:recruiter'], { application: support('s0') });
        await waitFor(() => expect(acts()).toContain('application_decline'));
        fireEvent.click(document.querySelector('[data-decision="application_decline"]') as HTMLElement);
        const form = await screen.findByTestId('case-decline-form');
        expect(screen.getByTestId('case-ends')).toContainElement(form);
        expect(screen.queryByTestId('decline-dialog')).toBeNull();
        expect(screen.getByTestId('case-decline-submit')).toBeDisabled();
        fireEvent.change(screen.getByTestId('case-decline-reason'), { target: { value: 'Not a fit.' } });
        fireEvent.click(screen.getByTestId('case-decline-submit'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:decline_application', expect.objectContaining({ caseId: CASE_ID, reason: 'Not a fit.', baseStageId: 's0' })));
    });

    it('moves on a stage with hr:move_stage, and at the last stage the Decide box holds Accept (hr:accept_application) in its place', async () => {
        const { act } = show(land(appRaw(null)), ['hr:recruiter'], { application: support('s0') });
        await waitFor(() => expect(acts()).toContain('application_next'));
        // The internal-card skip is the Recruitment page's rule: a public-page card goes to Screening.
        fireEvent.click(document.querySelector('[data-decision="application_next"]') as HTMLElement);
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:move_stage', { caseId: CASE_ID, toStageId: 's1', baseStageId: 's0' }));
        cleanup();
        const second = show(land(appRaw(null)), ['hr:recruiter'], { application: support('s3') });
        await screen.findByTestId('case-decide');
        // The box holds both: no Accept card, no Decline card, nothing to move on to.
        expect(acts()).toEqual([]);
        fireEvent.click(screen.getByTestId('case-decide-choice-accept'));
        fireEvent.click(await screen.findByTestId('case-decide-accept'));
        await waitFor(() => expect(second.act).toHaveBeenCalledWith('hr:accept_application', expect.objectContaining({ caseId: CASE_ID, baseStageId: 's3' })));
    });

    it('hides every act from one who may not use it: no recruiter, or no write; Schedule only where the form can open', async () => {
        show(land(appRaw(null)), [], { application: support('s0') });
        await screen.findByTestId('case-header');
        expect(acts()).toEqual([]);
        cleanup();
        show(land(raw({ kind: 'application', ladderStage: null, subjectName: 'Wren' }, { canWrite: false })), ['hr:recruiter'], { application: support('s0') });
        await screen.findByTestId('case-header');
        expect(acts()).toEqual([]);
        expect(screen.getByTestId('case-now-move')).toBeInTheDocument();
        cleanup();
        show(land(appRaw(null)), ['hr:recruiter'], { application: support('s0', { onSchedule: vi.fn() }) });
        await waitFor(() => expect(acts()).toContain('application_schedule'));
        cleanup();
        show(land(appRaw(null)), ['hr:recruiter'], { application: support('s0') });
        await waitFor(() => expect(acts()).toContain('application_decline'));
        expect(acts()).not.toContain('application_schedule');
    });

    // 12-08: a decided application is opened from Recruitment's List (its Any is every application). Its file is drawn at its
    // outcome with no act, and never says its card could not be placed.
    it('a decided application, its card read, is drawn at its outcome: no "couldn\'t place" banner, no act', async () => {
        show(land(appRaw('declined')), ['hr:recruiter'], { application: support('s2', {}, { outcome: 'declined' }) });
        await waitFor(() => expect(stepsOnScreen()).toEqual(['Review', 'Screening', 'Conversation', 'Decision']));
        expect(screen.getByTestId('case-decided')).toHaveTextContent('Declined');
        expect(screen.queryByText(/Couldn't load the application stage/)).toBeNull();
        expect(acts()).toEqual([]);
    });

    it('a decided application whose card is not on the pages read says nothing of it (it offers no act that sends a stage)', async () => {
        const readPipeline = vi.fn(async () => ({ stages: STAGES, row: null }));
        show(land(appRaw('accepted')), ['hr:recruiter'], { application: support('s0', { readPipeline }) });
        await waitFor(() => expect(readPipeline).toHaveBeenCalled());
        await waitFor(() => expect(stepsOnScreen()).toEqual(['Review', 'Screening', 'Conversation', 'Decision']));
        expect(screen.queryByText(/Couldn't load the application stage/)).toBeNull();
        expect(acts()).toEqual([]);
    });

    it('an application with command, its card read, is offered no Move, Accept or Decline (the Recruitment writers refuse each as decided)', async () => {
        show(land(appRaw('referred_command')), ['hr:recruiter'], { application: support('s3', {}, { outcome: 'referred_command' }) });
        await waitFor(() => expect(stepsOnScreen()).toEqual(['Review', 'Screening', 'Conversation', 'Decision']));
        expect(screen.queryByText(/Couldn't load the application stage/)).toBeNull();
        for (const key of ['application_next', 'application_accept', 'application_decline', 'application_resume']) expect(acts(), key).not.toContain(key);
    });

    it("a stage read that fails says so with Try again, and Decline (which sends the card's stage) is not offered until it is read", async () => {
        const readPipeline = vi.fn().mockRejectedValueOnce(new Error('no')).mockResolvedValue({ stages: STAGES, row: row('s0') });
        show(land(appRaw(null)), ['hr:recruiter'], { application: support('s0', { readPipeline }) });
        expect(await screen.findByRole('button', { name: /Try again/ })).toBeInTheDocument();
        expect(acts()).toEqual([]);
        fireEvent.click(screen.getByRole('button', { name: /Try again/ }));
        await waitFor(() => expect(stepsOnScreen()).toEqual(['Review', 'Screening', 'Conversation', 'Decision']));
        expect(acts()).toContain('application_decline');
    });
});

describe('a transfer', () => {
    const lead = (action: string) => entry(action, { action, kind: 'stage', message: `${action} endorsed by Ash Kerrigan.` });
    it('hides Post move until both leads have answered; the manager is offered the answer (and Decline) before', async () => {
        show(land(raw({ kind: 'transfer', ladderStage: 'gaining_unit' }, { entries: [lead('transfer_losing')] })), ['hr:recruiter', 'hr:manager']);
        await screen.findByTestId('case-header');
        expect(stepsOnScreen()).toEqual(['Requested', 'Losing unit', 'Gaining unit', 'Posted']);
        expect(acts()).toEqual(['transfer_approve', 'transfer_decline', 'close']);
        expect(acts()).not.toContain('transfer_post');
        expect(screen.getByTestId('case-now-move')).toHaveTextContent("gaining unit's lead");
    });

    it('offers Post once both have answered, and no stage answer (the server answers one "waiting on People Ops")', async () => {
        const { act } = show(land(raw({ kind: 'transfer', ladderStage: 'gaining_unit' }, { entries: [lead('transfer_gaining'), lead('transfer_losing')] })), ['hr:recruiter', 'hr:manager']);
        await screen.findByTestId('case-header');
        expect(acts()).toEqual(['transfer_post', 'transfer_decline', 'close']);
        expect(document.querySelector('[data-step-state="now"] h3')).toHaveTextContent('Posted');
        fireEvent.click(document.querySelector('[data-decision="transfer_post"]') as HTMLElement);
        fireEvent.click(await screen.findByTestId('case-reason-transfer_post-submit'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:post_transfer', { caseId: CASE_ID }));
    });

    it('the losing lead\'s comments are read on the Losing unit step: its done fold opens on the endorsement line', async () => {
        const losing = entry('lose', { action: 'transfer_losing', kind: 'stage', createdAt: ago(DAY), message: 'Losing unit endorsed by Ash Kerrigan. Comments: Reliable wingman.' });
        const opened = entry('open', { action: 'opened', kind: 'system', createdAt: ago(2 * DAY), message: 'Opened.' });
        show(land(raw({ kind: 'transfer', ladderStage: 'gaining_unit' }, { entries: [losing, opened] })), ['hr:recruiter', 'hr:manager']);
        await screen.findByTestId('case-header');
        expect(screen.getByTestId('case-step-tag-1')).toHaveTextContent('Done');
        expect(screen.queryByText(/Comments: Reliable wingman/)).toBeNull();
        fireEvent.click(screen.getByTestId('case-step-fold-1'));
        expect(screen.getByTestId('case-step-log-1')).toHaveTextContent('Losing unit endorsed by Ash Kerrigan. Comments: Reliable wingman.');
    });

    it('draws no transfer act for a caseworker who is not a manager (Close only)', async () => {
        show(land(raw({ kind: 'transfer', ladderStage: 'gaining_unit' }, { entries: [lead('transfer_gaining'), lead('transfer_losing')] })), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        expect(acts()).toEqual(['close']);
    });

    // A lead's decline on the log of a case still open (its decline in flight, or its case write failed) is never posted over
    // and never answered; Decline move finishes that decline (lib/db/transfers.ts finishDecline).
    const declined = (action: string) => entry(`${action}-no`, { action, kind: 'decision', message: `${action} declined by Ash Kerrigan. Reason: No berth.` });
    it("offers no Post over a gaining lead's decline on the log: Decline (which finishes it) and Close", async () => {
        show(land(raw({ kind: 'transfer', ladderStage: 'gaining_unit' }, { entries: [declined('transfer_gaining'), lead('transfer_losing')] })), ['hr:recruiter', 'hr:manager']);
        await screen.findByTestId('case-header');
        expect(acts()).toEqual(['transfer_decline', 'close']);
    });

    it("offers no stage answer over a losing lead's decline on the log, and the Now box waits on no lead", async () => {
        show(land(raw({ kind: 'transfer', ladderStage: 'losing_unit' }, { entries: [declined('transfer_losing')] })), ['hr:recruiter', 'hr:manager']);
        await screen.findByTestId('case-header');
        expect(acts()).toEqual(['transfer_decline', 'close']);
        expect(screen.getByTestId('case-now-move')).not.toHaveTextContent("unit's lead");
    });

    it('a log not all loaded offers no Post once a decline is among what is loaded', async () => {
        show(land(raw({ kind: 'transfer', ladderStage: 'gaining_unit' }, { entries: [declined('transfer_gaining')], entriesNext: 'cursor' })), ['hr:recruiter', 'hr:manager']);
        await screen.findByTestId('case-header');
        expect(acts()).not.toContain('transfer_post');
        expect(acts()).toContain('transfer_decline');
    });
});

// ── The screen offers an act exactly when the server would take it ─────────────────────────────────

describe('The server\'s facts, not a log that may be short', () => {
    const lead = (action: string) => entry(action, { action, kind: 'stage', message: `${action} endorsed by Ash Kerrigan.` });
    const STAGES2 = ['Review', 'Screening', 'Conversation', 'Decision'].map((name, i) => ({ id: `s${i}`, name, stageType: 'review', position: i, dueDays: null }));
    const appRaw2 = (outcome: string | null) => raw({ kind: 'application', ladderStage: null, outcome, subjectUserId: null, applicantUserId: null, subjectName: 'Wren Castell', stageDueAt: null, complainantUserId: null, sensitivity: 'routine' });
    const sup = (row: unknown, over: Partial<ApplicationSupport> = {}): ApplicationSupport => ({ readPipeline: async () => ({ stages: STAGES2 as never, row: row as never }), loadInterviews: async () => [], positionsOf: () => [], memberCount: 1, memberLimit: 2, cooldownDays: 0, ...over });
    const cardRow = { id: CASE_ID, stageId: 's0', outcome: null, level: 'full', canWrite: true } as never;

    it('A transfer from a member with no unit (no losing answer ever) offers Post once the gaining lead has answered, and the Losing step is not drawn Done', async () => {
        show(land(raw({ kind: 'transfer', ladderStage: 'gaining_unit' }, { entries: [lead('transfer_gaining')] })), ['hr:recruiter', 'hr:manager']);
        await screen.findByTestId('case-header');
        expect(acts()).toEqual(['transfer_post', 'transfer_decline', 'close']);
        expect(screen.getByTestId('case-step-tag-1')).toHaveTextContent('Passed');
    });

    it('A gaining answer paged out of an incomplete log still leaves Post offered (the manager is never stuck)', async () => {
        show(land(raw({ kind: 'transfer', ladderStage: 'gaining_unit' }, { entries: [entry('x')], entriesNext: 'cursor' })), ['hr:recruiter', 'hr:manager']);
        await screen.findByTestId('case-header');
        expect(acts()).toContain('transfer_post');
    });

    it('Decline is not offered while the pipeline read failed, nor when the card was not found, and says why', async () => {
        show(land(appRaw2(null)), ['hr:recruiter'], { application: sup(null) });
        await screen.findByTestId('case-header');
        await waitFor(() => expect(screen.getByText(/Couldn't load the application stage/)).toBeInTheDocument());
        expect(acts()).not.toContain('application_decline');
        expect(acts()).not.toContain('application_next');
        cleanup();
        show(land(appRaw2(null)), ['hr:recruiter'], { application: sup(null, { readPipeline: async () => { throw new Error('no'); } }) });
        expect(await screen.findByRole('button', { name: /Try again/ })).toBeInTheDocument();
        expect(acts()).not.toContain('application_decline');
    });

    it('With the card read, Decline sends the card\'s real stage as its base', async () => {
        const { act } = show(land(appRaw2(null)), ['hr:recruiter'], { application: sup(cardRow) });
        await waitFor(() => expect(acts()).toContain('application_decline'));
        fireEvent.click(document.querySelector('[data-decision="application_decline"]') as HTMLElement);
        fireEvent.change(await screen.findByTestId('case-decline-reason'), { target: { value: 'No.' } });
        fireEvent.click(screen.getByTestId('case-decline-submit'));
        await waitFor(() => expect(act).toHaveBeenCalled());
        expect((act.mock.calls[0] as unknown[])[1]).toHaveProperty('baseStageId', 's0');
    });

    it('A card not found among known stages is not drawn as "step 1 of N"', async () => {
        show(land(appRaw2(null)), ['hr:recruiter'], { application: sup(null) });
        await waitFor(() => expect(screen.getByText(/Couldn't load the application stage/)).toBeInTheDocument());
        expect(screen.getByTestId('case-now')).not.toHaveTextContent(/step 1 of/);
        expect(stepsOnScreen()).toEqual(['Application']);
    });

    it('Give is not offered on a held application (the server refuses it), and is on an open one', async () => {
        show(land(appRaw2('on_hold')), ['hr:recruiter', 'hr:manager'], { readOfficers: async () => [{ id: 31, name: 'Ada' }], application: sup(cardRow) });
        await screen.findByTestId('case-header');
        expect(screen.queryByTestId('case-give-open')).toBeNull();
        cleanup();
        show(land(appRaw2(null)), ['hr:recruiter', 'hr:manager'], { readOfficers: async () => [{ id: 31, name: 'Ada' }], application: sup(cardRow) });
        await screen.findByTestId('case-give-open');
    });

    it('A typed composer draft survives a colleague moving the stage under it', async () => {
        let stage = 'reported';
        const load = vi.fn(async () => land(raw({ ladderStage: stage })));
        render(<CaseFileView caseId={CASE_ID} now={NOW} selfId={10} can={(p: string) => p === 'hr:recruiter'} load={load as never} act={vi.fn(async () => ({}))} onPeopleOps={vi.fn()} onCasework={vi.fn()} members={[]} clearances={[]} ranks={[]} units={[]} finances={false} government={false} />);
        fireEvent.change(await screen.findByTestId('case-composer-message'), { target: { value: 'half a note' } });
        stage = 'statement_taken';
        window.dispatchEvent(new CustomEvent('app:realtime:people-ops-update', { detail: { kind: 'case', id: CASE_ID } }));
        await waitFor(() => expect(document.querySelector('[data-step-state="now"] h3')).toHaveTextContent('Statement taken'));
        expect((screen.getByTestId('case-composer-message') as HTMLTextAreaElement).value).toBe('half a note');
    });

    it('LOW: a case closed at an earlier rung files its entries under that rung, and a refer-to-command entry where it was written', () => {
        const f = file({ ladderStage: 'statement_taken', outcome: 'closed' });
        const proc = procedureOf(f, {});
        const filed = fileEntries([e('after'), e('a')], proc, 'conduct');
        expect((filed.get(1) ?? []).map((x) => x.id)).toEqual(['a', 'after']);
        expect(filed.get(2) ?? []).toEqual([]);
        const open = procedureOf(file({ ladderStage: 'statement_taken' }), {});
        const referred = fileEntries([e('ref', { kind: 'decision', action: 'referred_command' })], open, 'conduct');
        expect((referred.get(1) ?? []).map((x) => x.id)).toEqual(['ref']);
    });

    it('LOW: the pipeline is read on its own inputs only, not again when the lent support object is rebuilt', async () => {
        const readPipeline = vi.fn(async () => ({ stages: STAGES2 as never, row: cardRow }));
        const base = { loadInterviews: async () => [], positionsOf: () => [], memberCount: 1, memberLimit: 2, cooldownDays: 0, readPipeline } as ApplicationSupport;
        const r = land(appRaw2(null));
        const load = vi.fn(async () => r);
        const mk = (n: number) => <CaseFileView caseId={CASE_ID} now={NOW} selfId={10} can={(p: string) => p === 'hr:recruiter'} load={load} act={vi.fn(async () => ({}))} onPeopleOps={vi.fn()} onCasework={vi.fn()} members={[]} clearances={[]} ranks={[]} units={[]} finances={false} government={false} application={{ ...base, memberCount: n }} />;
        const { rerender } = render(mk(1));
        await waitFor(() => expect(acts()).toContain('application_decline'));
        rerender(mk(2));
        rerender(mk(3));
        expect(readPipeline).toHaveBeenCalledTimes(1);
    });

    it('LOW: an interviews read that fails says so', async () => {
        show(land(appRaw2(null)), ['hr:recruiter'], { application: sup(cardRow, { loadInterviews: async () => { throw new Error('no'); } }) });
        expect(await screen.findByTestId('case-interviews-line')).toHaveTextContent("Couldn't load");
    });

    it('look 2, 3: no empty "Other ways it ends", and no "0 entries" on a step not reached', async () => {
        show(land(appRaw2('on_hold')), ['hr:recruiter'], { application: sup(cardRow) });
        await waitFor(() => expect(stepsOnScreen()).toHaveLength(4));
        // A held application's way out is Decline, the one card there.
        const ends = screen.getByTestId('case-ends');
        expect(Array.from(ends.querySelectorAll('[data-decision]')).map((b) => b.getAttribute('data-decision'))).toEqual(['application_decline']);
        cleanup();
        // One who may not decline sees no empty heading.
        show(land(appRaw2('on_hold')), [], { application: sup(cardRow) });
        await screen.findByTestId('case-header');
        expect(screen.queryByTestId('case-ends')).toBeNull();
        expect(screen.queryByTestId('case-step-fold-2')).toBeNull();
        expect(document.body.textContent).not.toMatch(/0 entries/);
    });

    it('look 4: the pipeline loading state is the kit skeleton, not bare words', async () => {
        show(land(appRaw2(null)), ['hr:recruiter'], { application: sup(cardRow, { readPipeline: () => new Promise(() => {}) }) });
        const el = await screen.findByTestId('case-pipeline-reading');
        expect(el).toHaveAttribute('aria-busy', 'true');
        expect(el.textContent).toBe('');
    });

    it('look 6: a held step shows "On hold: <reason>"', async () => {
        show(land(raw({ kind: 'application', ladderStage: null, outcome: 'on_hold', outcomeReason: 'Waiting on Polaris.', subjectUserId: null, applicantUserId: null, subjectName: 'Wren Castell', stageDueAt: null, complainantUserId: null, sensitivity: 'routine' })), ['hr:recruiter'], { application: sup(cardRow) });
        expect(await screen.findByTestId('case-hold-reason')).toHaveTextContent('On hold: Waiting on Polaris.');
    });

    it("look 1: the Now line's possessive joins the chip with no gap between them", async () => {
        show(land(raw()), ['hr:recruiter']);
        const move = await screen.findByTestId('case-now-move');
        expect(move.className.split(' ')).not.toContain('flex');
    });
});

describe('entries filed under a step not reached', () => {
    it('after a move back, the notes written at the later stage stay reachable through the fold of the step they sit under', async () => {
        const entries = [
            entry('back', { action: 'stage_moved', kind: 'stage', createdAt: ago(MIN), message: 'Moved back to Reported by Quill.' }),
            entry('x', { createdAt: ago(2 * MIN), message: 'Written at statement stage' }),
        ];
        show(land(raw({ ladderStage: 'reported' }, { entries })), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        if (!document.body.textContent?.includes('Written at statement stage')) {
            const folds = Array.from(document.querySelectorAll('[data-testid^="case-step-fold-"]'));
            expect(folds.length).toBeGreaterThan(0);
            for (const b of folds) if (b.getAttribute('aria-expanded') === 'false') fireEvent.click(b);
        }
        expect(document.body.textContent).toContain('Written at statement stage');
    });
});
