// A protocol and its questions (plus another org's protocol's question), an interview on each of the world's cases, an
// internal application whose applicant sits on their own interview's panel, and two panellists who hold no People Ops
// permission at all (their seat is their reach). Call seedInterviews() after resetWorld().

import { W, ORG, OTHER_ORG, U, CASE, HELD } from './peopleOpsCaseWorld';
import type { Row } from './govClockDb';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Panellists without a People Ops permission, and an internal applicant (a member). */
export const P = { seat1: 80, seat2: 81, candidate: 82 } as const;
export const TPL = 70;
export const Q = { one: 701, two: 702, foreign: 709 } as const;
export const APP = uuid(601);
export const IV = {
    app: uuid(501), routine: uuid(502), restricted: uuid(503), sealed: uuid(504), foreign: uuid(509),
} as const;
export const STAMP = '2026-10-10T10:00:00.000Z';

const interview = (id: string, applicationId: string, over: Row = {}): Row => ({
    id, application_id: applicationId, template_id: TPL, interviewer_id: U.worker, scheduled_at: '2026-10-20T19:00:00.000Z',
    completed_at: null, overall_notes: null, final_score: null, status: 'Scheduled', is_recommended: null, updated_at: STAMP, ...over,
});

export function seedInterviews(): void {
    const t = W.db.tables;
    for (const id of [P.seat1, P.seat2, P.candidate]) {
        t.users.push({ id, organization_id: ORG, name: `Member ${id}`, display_name: null, role_id: 2, unit_id: null, departed_at: null, deleted_at: null, rsi_handle: `handle${id}` });
        HELD[id] = [];
    }
    t.hr_applications.push({
        id: APP, organization_id: ORG, kind: 'application', internal: true, sensitivity: 'routine', assigned_recruiter_id: U.owner,
        subject_user_id: null, linked_user_id: P.candidate, complainant_user_id: null, complainant_withheld: false, outcome: null,
        ladder_stage: null, court_from_stage: null, ban_id: null, stage_due_at: null, notes: 'Statement', applicant_name: 'Member 82',
        applicant_discord_id: '', rsi_handle: 'handle82', created_at: '2026-10-01T00:00:00.000Z',
    });
    t.hr_interview_templates = [
        { id: TPL, organization_id: ORG, name: 'Joining chat', description: null, updated_at: STAMP },
        { id: 79, organization_id: OTHER_ORG, name: 'Theirs', description: null, updated_at: STAMP },
    ];
    t.hr_interview_questions = [
        { id: Q.one, template_id: TPL, question_text: 'Why us?', order_index: 1 },
        { id: Q.two, template_id: TPL, question_text: 'What do you fly?', order_index: 2 },
        { id: Q.foreign, template_id: 79, question_text: 'Not ours', order_index: 1 },
    ];
    t.hr_interviews = [
        interview(IV.app, APP),
        interview(IV.routine, CASE.routine),
        interview(IV.restricted, CASE.restricted),
        interview(IV.sealed, CASE.sealed),
        interview(IV.foreign, CASE.foreign, { interviewer_id: P.seat1 }),
    ];
    t.hr_interview_panel = [
        { id: 1, interview_id: IV.app, user_id: P.seat1 },
        { id: 2, interview_id: IV.app, user_id: P.seat2 },
        // The candidate seated on their own interview: their seat never opens it.
        { id: 3, interview_id: IV.app, user_id: P.candidate },
    ];
    t.hr_interview_responses = [];
}

/** Seat a member on an interview's panel. */
export const seat = (interviewId: string, userId: number): void => {
    W.db.tables.hr_interview_panel.push({ id: 100 + W.db.tables.hr_interview_panel.length, interview_id: interviewId, user_id: userId });
};

export const answers = (interviewId: string): Row[] => (W.db.tables.hr_interview_responses ?? []).filter((r) => r.interview_id === interviewId);
export const theInterview = (id: string): Row => W.db.tables.hr_interviews.find((r) => r.id === id) as Row;
