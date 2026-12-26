import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));

import CaseFileView, { type CaseFileProps } from '../components/views/peopleOps/caseFile/CaseFileView';
import { landPeopleCase, type CaseRead } from '../components/views/peopleOps/caseFile/caseFileModel';
import type { RecruitmentRowView } from '../components/views/peopleOps/peopleOpsClient';
import type { User } from '../types';

// =============================================================================
// CaseFileView's `pastContent` draws `interviewRead.result` (the case's LATEST complete interview, whatever stage it was
// held at) at `lastConversation`, which is the last conversation stage before the one the case is ON (undecided) or before
// the pipeline's LAST stage (decided). With more than one conversation stage (the shipped "full" template has three:
// Interview, Panel, Debrief) that is not the stage that held the result: A. at a conversation stage whose own interview is
// complete, the conversation before it opens to THAT result (the one
//      the stage the case is on shows as "The result"), filed under a stage it was not held at;
//   B. a case closed at a conversation before the pipeline's last one: the conversation it closed at held the interview,
//      and it opens to nothing (no "Details"), since `lastConversation` points at a stage it never reached.
// Both were RED against the change (the finding). The fix draws the result only under the conversation that held it
// (applicationStages.ts interviewHeldAt: the card's since, else the log's moves; where nothing says, a pipeline's one
// conversation alone), so both hold it now; tests/review1211PastIntelGate.test.tsx pins the log's half and the "cannot say".
// =============================================================================

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-0000000000b1';
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const ME = 10;
const APPLICANT = 9;
const IV = '00000000-0000-4000-8000-0000000003b1';

const TWO_TALKS = [
    { id: 't0', name: 'Review', stageType: 'review' },
    { id: 't1', name: 'Chat', stageType: 'conversation' },
    { id: 't2', name: 'Interview', stageType: 'conversation' },
    { id: 't3', name: 'Decision', stageType: 'decision' },
].map((s, i) => ({ ...s, position: i, dueDays: null }));

const fileOf = (outcome: string | null): CaseRead => landPeopleCase({
    peopleCase: {
        view: 'full', canWrite: true,
        caseFile: {
            id: CASE_ID, kind: 'application', sensitivity: 'routine', subjectName: 'Wren Castell', subjectHandle: 'wren', subjectUserId: APPLICANT,
            applicantUserId: APPLICANT, complainantUserId: null, complainantWithheld: false, ownerId: ME, ladderStage: null,
            courtFromStage: null, outcome, outcomeReason: null, outcomeShown: null, decidedAt: outcome ? ago(DAY) : null, decidedBy: outcome ? ME : null,
            allegation: null, createdAt: ago(20 * DAY), stageDueAt: null,
        },
        entries: [], entriesNext: null,
        accessList: [{ userId: ME, canWrite: true, addedBy: ME, addedAt: ago(MIN), addedReason: null }],
        recused: [], recusedComplete: true, courtRef: null, appealId: null, decide: null,
    },
});
const rowAt = (stageId: string, outcome: string | null, enteredAt: string | null): RecruitmentRowView => ({
    id: CASE_ID, withheld: false, level: 'full', canWrite: true, kind: 'application', tier: 'routine',
    subject: { name: 'Wren Castell', handle: 'wren', userId: APPLICANT } as RecruitmentRowView['subject'], ladderStage: null, stageId, ownerId: ME,
    outcome, createdAt: ago(20 * DAY), stageDueAt: null, overdue: false,
    card: { source: 'public_page', vacancyId: null, matchMet: null, matchTotal: null, sponsorship: null, stageEnteredAt: enteredAt, priorBan: null } as RecruitmentRowView['card'],
});
const SHEET = {
    id: IV, applicationId: CASE_ID, scheduledAt: ago(5 * DAY), completedAt: ago(4 * DAY), updatedAt: ago(4 * DAY),
    seat: null, protocol: { id: 3, name: 'Joining chat' }, interviewerId: 8, panelIds: [ME],
    questions: [{ id: 31, text: 'Why us?', order: 0 }],
    answers: [{ questionId: 31, scorerId: 8, text: 'Cargo.', score: 5, updatedAt: ago(4 * DAY) }],
    verdict: { recommended: true, sentence: 'Steady hands.', finalScore: null },
};

function show(read: CaseRead, row: RecruitmentRowView) {
    const props: CaseFileProps = {
        caseId: CASE_ID, now: NOW, selfId: ME, can: (p: string) => p === 'hr:recruiter', load: vi.fn(async () => read), act: vi.fn(async () => ({})),
        onPeopleOps: vi.fn(), onCasework: vi.fn(), members: [], clearances: [] as never, ranks: [] as never, units: [] as never,
        finances: false, government: false, onToast: vi.fn(),
        application: {
            readPipeline: vi.fn(async () => ({ stages: TWO_TALKS, row })),
            loadInterviews: vi.fn(async () => [{
                id: IV, withheld: false, applicationId: CASE_ID, candidateName: 'Wren Castell', scheduledAt: ago(5 * DAY), completedAt: ago(4 * DAY),
                status: 'Completed', templateId: 3, interviewerId: 8, panelIds: [8], mayWrite: true, mayView: true,
            }] as never),
            loadDetail: vi.fn(async () => ({ id: APPLICANT, reputation: 3 } as unknown as User)),
            loadCasework: vi.fn(async () => []),
            positionsOf: () => [], memberCount: 5, memberLimit: 50, cooldownDays: 30,
            interviewKit: {
                loadSheet: vi.fn(async () => SHEET as never), protocolOf: () => ({ name: 'Joining chat', questions: 1 }), nameOf: () => 'A member',
                loadInterviewers: vi.fn(async () => []), confirm: vi.fn(async () => true), onReschedule: vi.fn(), timeZone: 'UTC',
            },
        },
    };
    render(<CaseFileView {...props} />);
}

afterEach(cleanup);

describe('A done conversation opens to the result IT held', () => {
    it('A. at Interview (entered 8 days ago), its own interview complete 4 days ago: Chat, passed before it, does not open to that result', async () => {
        show(fileOf(null), rowAt('t2', null, ago(8 * DAY)));
        // The stage the case is on shows its own result.
        await waitFor(() => expect(document.getElementById('case-step-2')).toHaveTextContent('Steady hands.'));
        // Chat has no notes and held no interview: nothing to open, and never the Interview's result under its name.
        const fold = screen.queryByTestId('case-step-fold-1');
        if (fold) fireEvent.click(fold);
        expect(document.getElementById('case-step-1')).not.toHaveTextContent('Steady hands.');
        expect(screen.queryByTestId('case-step-past-1')).toBeNull();
    });

    it('B. declined at Chat, where its one interview was held: Chat, the last conversation passed, opens to the result', async () => {
        show(fileOf('declined'), rowAt('t1', 'declined', ago(9 * DAY)));
        // The outcome carries the interview, so the result is read...
        await waitFor(() => expect(screen.getByTestId('case-decided-interview')).toHaveTextContent('Steady hands.'));
        // ...and the conversation it was held at, passed and closed at, opens to it.
        fireEvent.click(await screen.findByTestId('case-step-fold-1'));
        expect(screen.getByTestId('case-step-past-1')).toHaveTextContent('Steady hands.');
    });
});
