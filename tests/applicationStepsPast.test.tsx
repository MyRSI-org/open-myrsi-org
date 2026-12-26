import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));

import ApplicationSteps, { type ApplicationStepsProps } from '../components/views/peopleOps/caseFile/ApplicationSteps';
import CaseFileView, { type ApplicationSupport, type CaseFileProps, type InterviewKit } from '../components/views/peopleOps/caseFile/CaseFileView';
import { landPeopleCase, type CaseRead } from '../components/views/peopleOps/caseFile/caseFileModel';
import type { InterviewSheetView, RecruitmentRowView } from '../components/views/peopleOps/peopleOpsClient';
import type { PeopleInterviewRow } from '../lib/peopleOpsReads';
import type { User } from '../types';

// =============================================================================
// A done stage of an application opens on its name or on its fold and shows what it held, read only (the background it was
// screened on; at the last conversation passed, the interview's result), then its notes. The fold says "N notes", or
// "Details" where it has none; both controls say whether it is open (aria-expanded); what it held is drawn only while open
// (so the background is not even read until then). A done stage with nothing to show opens nothing: no button, no fold.
// =============================================================================

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-000000000001';
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const ME = 10;
const APPLICANT = 9;

const STAGES = [
    { id: 's0', name: 'Review', stageType: 'review' },
    { id: 's1', name: 'Screening', stageType: 'screening' },
    { id: 's2', name: 'Interview', stageType: 'conversation' },
    { id: 's3', name: 'Decision', stageType: 'decision' },
].map((s, i) => ({ ...s, position: i, dueDays: null }));

const entry = (id: string, o: Record<string, unknown> = {}) => ({
    id, kind: 'note', internal: true, message: `Note ${id}`, authorId: ME, statementBy: null, named: null, link: null, action: 'entry', createdAt: ago(DAY), editedAt: null, ...o,
});

function raw(over: Record<string, unknown> = {}) {
    return {
        peopleCase: {
            view: 'full', canWrite: true,
            caseFile: {
                id: CASE_ID, kind: 'application', sensitivity: 'routine', subjectName: 'Wren Castell', subjectHandle: 'wren', subjectUserId: APPLICANT,
                applicantUserId: APPLICANT, complainantUserId: null, complainantWithheld: false, ownerId: ME, ladderStage: null,
                courtFromStage: null, outcome: null, outcomeReason: null, outcomeShown: null, decidedAt: null, decidedBy: null,
                allegation: null, createdAt: ago(10 * DAY), stageDueAt: null,
            },
            entries: [entry('e1', { createdAt: ago(9 * DAY) })], entriesNext: null,
            accessList: [{ userId: ME, canWrite: true, addedBy: ME, addedAt: ago(MIN), addedReason: null }],
            recused: [], recusedComplete: true, courtRef: null, appealId: null, decide: null, ...over,
        },
    };
}
const land = (r: unknown): CaseRead => landPeopleCase(r);

const toggle = (i: number) => screen.queryByTestId(`case-step-toggle-${i}`);
const fold = (i: number) => screen.queryByTestId(`case-step-fold-${i}`);
const past = (i: number) => screen.queryByTestId(`case-step-past-${i}`);

afterEach(cleanup);

// ── ApplicationSteps alone: the fold and the name, over any stage's past. ──

function steps(over: Partial<ApplicationStepsProps> = {}) {
    const read = land(raw());
    if (read.view !== 'full') throw new Error('not a full read');
    const props: ApplicationStepsProps = {
        file: read.file, stages: STAGES, at: 2, decided: false, held: false, internal: false, entries: [], complete: true, now: NOW,
        selfId: ME, decisions: [], onDecision: vi.fn(), acting: false, sending: new Set(), edit: vi.fn(async () => null), members: [],
        post: vi.fn(async () => null) as unknown as ApplicationStepsProps['post'], ...over,
    };
    return render(<ApplicationSteps {...props} />);
}

describe('a done stage opens on its name and its fold, to what it held', () => {
    it('what it held is drawn only while open; the name and the fold each open and close it, and both say so', () => {
        const pastContent = vi.fn((s: { name: string }, i: number) => <p data-held={i}>{`What ${s.name} held`}</p>);
        steps({ pastContent });
        expect(screen.getAllByRole('listitem').map((li) => li.getAttribute('data-step-state')).slice(0, 4)).toEqual(['done', 'done', 'now', 'last']);
        // Asked of the done stages only: never the one it is on, never one ahead.
        expect(new Set(pastContent.mock.calls.map((c) => c[1]))).toEqual(new Set([0, 1]));
        expect(document.querySelector('[data-held]')).toBeNull();
        const name = toggle(0) as HTMLElement;
        const f = fold(0) as HTMLElement;
        expect(name.tagName).toBe('BUTTON');
        expect(name).toHaveTextContent('Review');
        expect(name).toHaveAttribute('aria-expanded', 'false');
        expect(f).toHaveAttribute('aria-expanded', 'false');
        expect(name).toHaveAttribute('aria-controls', 'case-step-body-0');
        expect(f).toHaveAttribute('aria-controls', 'case-step-body-0');

        fireEvent.click(name);
        expect(past(0)).toHaveTextContent('What Review held');
        expect(document.getElementById('case-step-body-0')).toContainElement(past(0));
        expect(name).toHaveAttribute('aria-expanded', 'true');
        expect(f).toHaveAttribute('aria-expanded', 'true');
        // The other done stage stays as it was.
        expect(past(1)).toBeNull();
        expect(toggle(1)).toHaveAttribute('aria-expanded', 'false');

        fireEvent.click(f);
        expect(past(0)).toBeNull();
        expect(name).toHaveAttribute('aria-expanded', 'false');
        expect(f).toHaveAttribute('aria-expanded', 'false');

        fireEvent.click(f);
        expect(past(0)).not.toBeNull();
        fireEvent.click(name);
        expect(past(0)).toBeNull();
    });

    it('the fold reads "Details" where the stage has no notes, and its note count where it has; the chevron is not read', () => {
        const entries = [entry('n2', { createdAt: ago(2 * DAY) }), entry('n1', { createdAt: ago(3 * DAY) })];
        steps({ pastContent: (_s, i) => (i === 1 ? <p data-held={i}>held</p> : null), entries, at: 2 });
        // Every note on this file is filed at the first stage (no move on the log): Review has two, Screening none.
        expect(fold(0)).toHaveTextContent('2 notes');
        expect(fold(1)).toHaveTextContent('Details');
        expect(screen.getByRole('button', { name: 'Details' })).toBe(fold(1));
        expect((fold(1) as HTMLElement).textContent?.trim()).toBe('Details');
        expect(fold(1)?.querySelector('i')).toHaveAttribute('aria-hidden', 'true');
        // A stage with notes and no past still opens on its name, to its notes.
        fireEvent.click(toggle(0) as HTMLElement);
        expect(screen.getByTestId('case-step-log-0')).toHaveTextContent('Note n1');
        expect(past(0)).toBeNull();
        // The stage with no notes opens to what it held, and no log.
        fireEvent.click(fold(1) as HTMLElement);
        expect(past(1)).toHaveTextContent('held');
        expect(screen.queryByTestId('case-step-log-1')).toBeNull();
    });

    it('a done stage with nothing to show opens nothing: its name is words, and no fold', () => {
        steps({ pastContent: () => null, entries: [] });
        for (const i of [0, 1]) {
            expect(toggle(i)).toBeNull();
            expect(fold(i)).toBeNull();
            expect(screen.getByRole('heading', { name: STAGES[i].name })).toBeInTheDocument();
        }
        // The stage it is on still folds as before.
        expect(toggle(2)).toHaveAttribute('aria-expanded', 'true');
    });

    it('without pastContent a done stage with no notes opens nothing (as before the change)', () => {
        steps({ entries: [] });
        expect(toggle(0)).toBeNull();
        expect(fold(0)).toBeNull();
    });

    it('a stage skipped for a member moving is never asked for what it held', () => {
        const pastContent = vi.fn(() => <p>held</p>);
        steps({ pastContent, internal: true, at: 2 });
        expect(screen.getAllByRole('listitem').map((li) => li.getAttribute('data-step-state')).slice(0, 2)).toEqual(['done', 'skipped']);
        expect(new Set(pastContent.mock.calls.map((c) => (c as unknown[])[1]))).toEqual(new Set([0]));
        expect(toggle(1)).toBeNull();
        expect(fold(1)).toBeNull();
    });
});

// ── Through the real case file: what each done stage held. ──

const IV_DONE = '00000000-0000-4000-8000-000000000302';
const ivRow = (over: Partial<PeopleInterviewRow> = {}): PeopleInterviewRow => ({
    id: IV_DONE, withheld: false, applicationId: CASE_ID, candidateName: 'Wren Castell', scheduledAt: ago(5 * DAY), completedAt: '2026-12-06T20:00:00Z', status: 'Completed',
    templateId: 3, interviewerId: 8, panelIds: [8], mayWrite: true, mayView: true, ...over,
} as PeopleInterviewRow);
const SHEET_DONE: InterviewSheetView = {
    id: IV_DONE, applicationId: CASE_ID, scheduledAt: ago(5 * DAY), completedAt: '2026-12-06T20:00:00Z', updatedAt: '2026-12-06T20:00:00.000Z',
    seat: null, protocol: { id: 3, name: 'Joining chat' }, interviewerId: 8, panelIds: [ME],
    questions: [{ id: 31, text: 'Why us?', order: 0 }],
    answers: [
        { questionId: 31, scorerId: 8, text: 'Cargo.', score: 5, updatedAt: '2026-12-06T20:00:00Z' },
        { questionId: 31, scorerId: ME, text: 'Cargo.', score: 4, updatedAt: '2026-12-06T20:00:00Z' },
    ],
    verdict: { recommended: true, sentence: 'Steady hands.', finalScore: null },
};
const kit = (): InterviewKit => ({
    loadSheet: vi.fn(async () => SHEET_DONE),
    protocolOf: () => ({ name: 'Joining chat', questions: 1 }),
    nameOf: (id: number) => ({ 8: 'Lead Officer', [ME]: 'Pilot Ten' } as Record<number, string>)[id] ?? 'A member',
    loadInterviewers: vi.fn(async () => []),
    confirm: vi.fn(async () => true),
    onReschedule: vi.fn(),
    timeZone: 'UTC',
});
const row = (stageId: string): RecruitmentRowView => ({
    id: CASE_ID, withheld: false, level: 'full', canWrite: true, kind: 'application', tier: 'routine',
    subject: { name: 'Wren Castell', handle: 'wren', userId: APPLICANT } as RecruitmentRowView['subject'], ladderStage: null, stageId, ownerId: ME,
    outcome: null, createdAt: ago(10 * DAY), stageDueAt: null, overdue: false,
    card: { source: 'public_page', vacancyId: null, matchMet: null, matchTotal: null, sponsorship: null, stageEnteredAt: null, priorBan: null } as RecruitmentRowView['card'],
});
const support = (stageId: string, over: Partial<ApplicationSupport> = {}): ApplicationSupport => ({
    readPipeline: vi.fn(async () => ({ stages: STAGES, row: row(stageId) })),
    loadInterviews: vi.fn(async () => []),
    positionsOf: () => [], memberCount: 5, memberLimit: 50, cooldownDays: 30, ...over,
});

function show(read: CaseRead, held: string[], over: Partial<CaseFileProps> = {}) {
    const props: CaseFileProps = {
        caseId: CASE_ID, now: NOW, selfId: ME, can: (p: string) => held.includes(p), load: vi.fn(async () => read), act: vi.fn(async () => ({})),
        onPeopleOps: vi.fn(), onCasework: vi.fn(), members: [], clearances: [] as never, ranks: [] as never, units: [] as never,
        finances: false, government: false, onToast: vi.fn(), ...over,
    };
    render(<CaseFileView {...props} />);
}
const R = ['hr:recruiter'];

describe('the case file: what each done stage held', () => {
    it('at Decision: Screening opens to the background it was screened on, read only when opened; Interview to its result', async () => {
        const loadDetail = vi.fn(async () => ({ id: APPLICANT, name: 'Wren Castell', reputation: 42, createdAt: '2026-03-01T00:00:00Z', certifications: [], commendations: [] } as unknown as User));
        const loadCasework = vi.fn(async () => []);
        show(land(raw()), R, { application: support('s3', { loadDetail, loadCasework, interviewKit: kit(), loadInterviews: vi.fn(async () => [ivRow()]) }) });
        await waitFor(() => expect(toggle(1)).not.toBeNull());
        expect(Array.from(document.querySelectorAll('[data-step]')).map((li) => li.getAttribute('data-step-state'))).toEqual(['done', 'done', 'done', 'now']);

        // Screening: "Details" (no notes there), closed, its background not read until it opens.
        expect(fold(1)).toHaveTextContent('Details');
        expect(toggle(1)).toHaveAttribute('aria-expanded', 'false');
        expect(past(1)).toBeNull();
        expect(loadDetail).not.toHaveBeenCalled();
        expect(loadCasework).not.toHaveBeenCalled();
        fireEvent.click(toggle(1) as HTMLElement);
        expect(fold(1)).toHaveAttribute('aria-expanded', 'true');
        await waitFor(() => expect(screen.getByTestId('case-background-reputation')).toHaveTextContent('42'));
        expect(past(1)).toContainElement(screen.getByTestId('case-background-reputation'));
        expect(loadDetail).toHaveBeenCalledWith(APPLICANT);
        expect(past(1)?.closest('[data-capture="classified"]')).not.toBeNull();
        fireEvent.click(fold(1) as HTMLElement);
        expect(past(1)).toBeNull();
        expect(screen.queryByTestId('case-background-reputation')).toBeNull();

        // Interview, the last conversation passed: its result, behind "Details", the line already saying how it went.
        await waitFor(() => expect(screen.getByTestId('case-step-summary-2')).toHaveTextContent('Interview held 06 Dec · Recommended · 4.5 of 5'));
        expect(fold(2)).toHaveTextContent('Details');
        expect(past(2)).toBeNull();
        fireEvent.click(fold(2) as HTMLElement);
        const held = past(2) as HTMLElement;
        expect(within(held).getByTestId('case-interview-verdict')).toHaveTextContent('Recommended · 4.5 of 5');
        expect(within(held).getByTestId('case-interview-sentence')).toHaveTextContent('"Steady hands."');
        // Read only: the interviews' list and its acts are not drawn in what a done stage held.
        expect(held.querySelector('[data-case-interviews]')).toBeNull();
        expect(within(held).queryByRole('button', { name: /Conduct|Reschedule|Reassign|Reopen|Delete|Schedule/ })).toBeNull();
        expect(toggle(2)).toHaveAttribute('aria-expanded', 'true');

        // Review held nothing of its own: its name and fold open its notes only.
        expect(fold(0)).toHaveTextContent('1 note');
        fireEvent.click(toggle(0) as HTMLElement);
        expect(past(0)).toBeNull();
        expect(screen.getByTestId('case-step-log-0')).toHaveTextContent('Note e1');
    });

    it('an interview stage with no result held: no past, and with no notes nothing to open', async () => {
        show(land(raw()), R, { application: support('s3', { interviewKit: kit(), loadInterviews: vi.fn(async () => []) }) });
        await waitFor(() => expect(toggle(1)).not.toBeNull());
        await screen.findByTestId('case-step-summary-2');
        expect(toggle(2)).toBeNull();
        expect(fold(2)).toBeNull();
        expect(past(2)).toBeNull();
    });

    it('the stage it is on keeps its own content, unchanged: Screening now shows the background open, with no fold', async () => {
        const loadDetail = vi.fn(async () => ({ id: APPLICANT, reputation: 7 } as unknown as User));
        show(land(raw()), R, { application: support('s1', { loadDetail }) });
        await waitFor(() => expect(screen.getByTestId('case-background-reputation')).toHaveTextContent('7'));
        expect(past(1)).toBeNull();
        expect(fold(1)).toBeNull();
        expect(toggle(1)).toHaveAttribute('aria-expanded', 'true');
    });
});
