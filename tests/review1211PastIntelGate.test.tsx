import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { configure, render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));

import CaseFileView, { type ApplicationSupport, type CaseFileProps } from '../components/views/peopleOps/caseFile/CaseFileView';
import { landPeopleCase, type CaseRead } from '../components/views/peopleOps/caseFile/caseFileModel';
import type { RecruitmentRowView } from '../components/views/peopleOps/peopleOpsClient';
import type { User } from '../types';
import { timeBudget } from './helpers/timeBudget';

// waitFor's own second is a hang guard that coverage does not stretch: the interview's sheet is the last of four reads.
configure({ asyncUtilTimeout: timeBudget(4_000) });

// =============================================================================
// Review 12-11 probe. CaseFileView's `pastContent` (a done stage opens to what it held) draws the screening background again
// (one builder, `screeningBackground`, shared with `stageContent`), gate and all: the Intelligence panel only for an
// `intel:view` reader. The only other test of that panel (applicationCaseFileScreen.test.tsx, `case-background-intel`)
// renders the stage it is ON; tests/applicationStepsPast.test.tsx never passes `screening` nor asserts on the panel. This
// pins the past: a done Screening opened by a reader without `intel:view` draws no Intelligence panel (and never asks for
// it); with `intel:view` it does.
// =============================================================================

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-0000000000a1';
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const ME = 10;
const APPLICANT = 9;

const STAGES = [
    { id: 's0', name: 'Review', stageType: 'review' },
    { id: 's1', name: 'Screening', stageType: 'screening' },
    { id: 's2', name: 'Interview', stageType: 'conversation' },
    { id: 's3', name: 'Decision', stageType: 'decision' },
].map((s, i) => ({ ...s, position: i, dueDays: null }));

/** The case read as the server answers it (a fixture with its own log copies it). */
const RAW = {
    view: 'full', canWrite: true,
    caseFile: {
        id: CASE_ID, kind: 'application', sensitivity: 'routine', subjectName: 'Wren Castell', subjectHandle: 'wren', subjectUserId: APPLICANT,
        applicantUserId: APPLICANT, complainantUserId: null, complainantWithheld: false, ownerId: ME, ladderStage: null,
        courtFromStage: null, outcome: null, outcomeReason: null, outcomeShown: null, decidedAt: null, decidedBy: null,
        allegation: null, createdAt: ago(10 * DAY), stageDueAt: null,
    },
    entries: [], entriesNext: null,
    accessList: [{ userId: ME, canWrite: true, addedBy: ME, addedAt: ago(MIN), addedReason: null }],
    recused: [], recusedComplete: true, courtRef: null, appealId: null, decide: null,
};
const read: CaseRead = landPeopleCase({ peopleCase: RAW });
const row: RecruitmentRowView = {
    id: CASE_ID, withheld: false, level: 'full', canWrite: true, kind: 'application', tier: 'routine',
    subject: { name: 'Wren Castell', handle: 'wren', userId: APPLICANT } as RecruitmentRowView['subject'], ladderStage: null, stageId: 's3', ownerId: ME,
    outcome: null, createdAt: ago(10 * DAY), stageDueAt: null, overdue: false,
    card: { source: 'public_page', vacancyId: null, matchMet: null, matchTotal: null, sponsorship: null, stageEnteredAt: null, priorBan: null } as RecruitmentRowView['card'],
};
const support = (): ApplicationSupport => ({
    readPipeline: vi.fn(async () => ({ stages: STAGES, row })),
    loadInterviews: vi.fn(async () => []),
    loadDetail: vi.fn(async () => ({ id: APPLICANT, reputation: 3 } as unknown as User)),
    loadCasework: vi.fn(async () => []),
    positionsOf: () => [], memberCount: 5, memberLimit: 50, cooldownDays: 30,
});

function show(held: string[], screening: CaseFileProps['screening']) {
    const props: CaseFileProps = {
        caseId: CASE_ID, now: NOW, selfId: ME, can: (p: string) => held.includes(p), load: vi.fn(async () => read), act: vi.fn(async () => ({})),
        onPeopleOps: vi.fn(), onCasework: vi.fn(), members: [], clearances: [] as never, ranks: [] as never, units: [] as never,
        finances: false, government: false, onToast: vi.fn(), application: support(), screening,
    };
    render(<CaseFileView {...props} />);
}

afterEach(cleanup);

// The other condition in the same copy: the interview's result is drawn under the conversation that HELD it, never another's.
// Every CaseFileView fixture in tests/applicationStepsPast.test.tsx has one conversation stage; with two, the log's moves say
// which held it, and where nothing says, neither opens to it.
const TWO_TALKS = [
    { id: 't0', name: 'Review', stageType: 'review' },
    { id: 't1', name: 'Chat', stageType: 'conversation' },
    { id: 't2', name: 'Interview', stageType: 'conversation' },
    { id: 't3', name: 'Decision', stageType: 'decision' },
].map((s, i) => ({ ...s, position: i, dueDays: null }));
const IV = '00000000-0000-4000-8000-0000000003a1';
const SHEET = {
    id: IV, applicationId: CASE_ID, scheduledAt: ago(5 * DAY), completedAt: '2026-12-06T20:00:00Z', updatedAt: '2026-12-06T20:00:00.000Z',
    seat: null, protocol: { id: 3, name: 'Joining chat' }, interviewerId: 8, panelIds: [ME],
    questions: [{ id: 31, text: 'Why us?', order: 0 }],
    answers: [{ questionId: 31, scorerId: 8, text: 'Cargo.', score: 5, updatedAt: '2026-12-06T20:00:00Z' }],
    verdict: { recommended: true, sentence: 'Steady hands.', finalScore: null },
};

const moved = (id: string, to: string, at: string) => ({
    id, kind: 'stage', internal: true, message: `Moved to ${to} by Ada Kerr.`, authorId: ME, statementBy: null, named: null, link: null,
    action: 'stage', createdAt: at, editedAt: null,
});
/** At Decision (t3), its one interview complete on 06 Dec; `entries` the log as read (newest first), complete. */
function showTwoTalks(entries: unknown[]) {
    const logged: CaseRead = landPeopleCase({ peopleCase: { ...(JSON.parse(JSON.stringify(RAW)) as Record<string, unknown>), entries } });
    const props: CaseFileProps = {
        caseId: CASE_ID, now: NOW, selfId: ME, can: (p: string) => p === 'hr:recruiter', load: vi.fn(async () => logged), act: vi.fn(async () => ({})),
        onPeopleOps: vi.fn(), onCasework: vi.fn(), members: [], clearances: [] as never, ranks: [] as never, units: [] as never,
        finances: false, government: false, onToast: vi.fn(),
        application: {
            ...support(),
            readPipeline: vi.fn(async () => ({ stages: TWO_TALKS, row: { ...row, stageId: 't3' } })),
            loadInterviews: vi.fn(async () => [{
                id: IV, withheld: false, applicationId: CASE_ID, candidateName: 'Wren Castell', scheduledAt: ago(5 * DAY), completedAt: '2026-12-06T20:00:00Z',
                status: 'Completed', templateId: 3, interviewerId: 8, panelIds: [8], mayWrite: true, mayView: true,
            }] as never),
            interviewKit: {
                loadSheet: vi.fn(async () => SHEET as never), protocolOf: () => ({ name: 'Joining chat', questions: 1 }), nameOf: () => 'A member',
                loadInterviewers: vi.fn(async () => []), confirm: vi.fn(async () => true), onReschedule: vi.fn(), timeZone: 'UTC',
            },
        },
    };
    render(<CaseFileView {...props} />);
}

describe('A done conversation opens to the interview result only where it was held', () => {
    it('two conversation stages and nothing that says which held it: neither opens to the result, neither says it was held', async () => {
        showTwoTalks([]);
        // The result is read (the sheet), yet no done conversation claims it.
        await waitFor(() => expect(screen.getByTestId('case-step-summary-2')).toBeInTheDocument());
        await new Promise((r) => setTimeout(r, 0));
        expect(screen.getByTestId('case-step-summary-2')).not.toHaveTextContent('Interview held');
        expect(screen.getByTestId('case-step-summary-1')).not.toHaveTextContent('Interview held');
        expect(screen.queryByTestId('case-step-fold-1')).toBeNull();
        expect(screen.queryByTestId('case-step-fold-2')).toBeNull();
        expect(screen.queryByTestId('case-step-past-1')).toBeNull();
        expect(screen.queryByTestId('case-step-past-2')).toBeNull();
    });

    it('the log says the later held it (moved to Interview before it completed): Interview opens to it, Chat does not', async () => {
        showTwoTalks([
            moved('m3', 'Decision', '2026-12-08T09:00:00.000Z'), moved('m2', 'Interview', '2026-12-05T09:00:00.000Z'),
            moved('m1', 'Chat', '2026-12-02T09:00:00.000Z'),
        ]);
        await waitFor(() => expect(screen.getByTestId('case-step-summary-2')).toHaveTextContent('Interview held 06 Dec'));
        expect(screen.getByTestId('case-step-summary-1')).not.toHaveTextContent('Interview held');
        fireEvent.click(screen.getByTestId('case-step-fold-2'));
        expect(screen.getByTestId('case-step-past-2')).toHaveTextContent('Steady hands.');
        fireEvent.click(screen.getByTestId('case-step-fold-1'));
        expect(document.getElementById('case-step-1')).not.toHaveTextContent('Steady hands.');
    });

    it('the log says the earlier held it (still at Chat when it completed): Chat opens to it, Interview does not', async () => {
        showTwoTalks([
            moved('m3', 'Decision', '2026-12-08T09:00:00.000Z'), moved('m2', 'Interview', '2026-12-07T09:00:00.000Z'),
            moved('m1', 'Chat', '2026-12-02T09:00:00.000Z'),
        ]);
        await waitFor(() => expect(screen.getByTestId('case-step-summary-1')).toHaveTextContent('Interview held 06 Dec'));
        expect(screen.getByTestId('case-step-summary-2')).not.toHaveTextContent('Interview held');
        fireEvent.click(screen.getByTestId('case-step-fold-1'));
        expect(screen.getByTestId('case-step-past-1')).toHaveTextContent('Steady hands.');
        fireEvent.click(screen.getByTestId('case-step-fold-2'));
        expect(document.getElementById('case-step-2')).not.toHaveTextContent('Steady hands.');
    });
});

describe('A done Screening opened keeps the Intelligence panel behind intel:view', () => {
    it('without intel:view: the background opens with no Intelligence panel, and the panel is never asked for', async () => {
        const screening = vi.fn(() => <span>Intel standing</span>);
        show(['hr:recruiter'], screening);
        await waitFor(() => expect(screen.getByTestId('case-step-toggle-1')).toBeInTheDocument());
        fireEvent.click(screen.getByTestId('case-step-toggle-1'));
        await waitFor(() => expect(screen.getByTestId('case-step-past-1')).toBeInTheDocument());
        await waitFor(() => expect(screen.getByTestId('case-background-reputation')).toBeInTheDocument());
        expect(screen.queryByTestId('case-background-intel')).toBeNull();
        expect(screen.queryByText('Intel standing')).toBeNull();
        expect(screening).not.toHaveBeenCalled();
    });

    it('with intel:view: the same done Screening draws the panel inside what it held', async () => {
        show(['hr:recruiter', 'intel:view'], () => <span>Intel standing</span>);
        await waitFor(() => expect(screen.getByTestId('case-step-toggle-1')).toBeInTheDocument());
        fireEvent.click(screen.getByTestId('case-step-toggle-1'));
        expect(await screen.findByTestId('case-background-intel')).toHaveTextContent('Intel standing');
        expect(screen.getByTestId('case-step-past-1')).toContainElement(screen.getByTestId('case-background-intel'));
    });
});
