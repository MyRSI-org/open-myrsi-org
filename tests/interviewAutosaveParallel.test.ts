// @vitest-environment node
// The panel works in parallel, each panellist saving their OWN answer per question with a compare-and-set on the row's
// updated_at; completing writes the verdict, the panel's mean score and the sentence onto the case's log, compare-and-set
// on the interview's updated_at. The seat is the panellist's reach, and caseAccess on the interview's case still refuses
// the candidate, a party and a recused panellist: the candidate never reads the protocol.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { W, U, CASE, resetWorld, refusal, writesSoFar, lines } = await import('./fixtures/peopleOpsCaseWorld');
const { P, Q, IV, APP, STAMP, seedInterviews, seat, answers, theInterview } = await import('./fixtures/interviewWorld');
const I = await import('../lib/db/hrInterviews');
const { fullPermissionMap } = await import('../api/services');

const ORG = 'org-1';
const panellist = (userId: number) => ({ userId, permissions: [] as string[] });

beforeEach(() => { resetWorld(); seedInterviews(); });

describe('per-answer autosave, a parallel panel', () => {
    it('the map: any session, the seat checked in the writer', () => {
        expect(fullPermissionMap['hr:save_interview_answer']).toBe('user:manage:self');
        expect(fullPermissionMap['hr:complete_interview']).toBe('user:manage:self');
    });

    it('two panellists answer the same question at once: two rows, each their own, neither overwritten', async () => {
        const [a, b] = await Promise.all([
            I.saveInterviewAnswer(ORG, panellist(P.seat1), { interviewId: IV.app, questionId: Q.one, text: 'Good pilot', score: 4 }),
            I.saveInterviewAnswer(ORG, { userId: U.worker, permissions: ['hr:recruiter'] }, { interviewId: IV.app, questionId: Q.one, text: 'Quiet', score: 2 }),
        ]);
        expect(a.updatedAt).toEqual(expect.any(String));
        expect(b.updatedAt).toEqual(expect.any(String));
        const rows = answers(IV.app);
        expect(rows.map((r) => [r.scorer_id, r.response_body, r.score]).sort()).toEqual([[P.seat1, 'Good pilot', 4], [U.worker, 'Quiet', 2]].sort());
    });

    it('each save carries the token it was answered; a moved token is refused and nothing changes', async () => {
        const me = panellist(P.seat1);
        const first = await I.saveInterviewAnswer(ORG, me, { interviewId: IV.app, questionId: Q.one, text: 'Draft' });
        const second = await I.saveInterviewAnswer(ORG, me, { interviewId: IV.app, questionId: Q.one, text: 'Draft two', baseUpdatedAt: first.updatedAt });
        expect(second.updatedAt).not.toBe(first.updatedAt);
        const before = writesSoFar();
        // A second tab still holding the first token.
        const stale = await refusal(I.saveInterviewAnswer(ORG, me, { interviewId: IV.app, questionId: Q.one, text: 'Old tab', baseUpdatedAt: first.updatedAt }));
        expect(stale.httpStatus).toBe(409);
        expect(stale.clientCode).toBe('ANSWER_STALE');
        // A first save from a tab that never saw the row.
        const fresh = await refusal(I.saveInterviewAnswer(ORG, me, { interviewId: IV.app, questionId: Q.one, text: 'New tab' }));
        expect(fresh.clientCode).toBe('ANSWER_STALE');
        expect(writesSoFar()).toBe(before);
        expect(answers(IV.app).map((r) => r.response_body)).toEqual(['Draft two']);
    });

    it('only a question on this interview\'s protocol, a whole score from 0 to 5, words within the bound', async () => {
        const me = panellist(P.seat1);
        const before = writesSoFar();
        expect((await refusal(I.saveInterviewAnswer(ORG, me, { interviewId: IV.app, questionId: Q.foreign, text: 'x' }))).clientCode).toBe('INTERVIEW_QUESTION');
        expect((await refusal(I.saveInterviewAnswer(ORG, me, { interviewId: IV.app, questionId: Q.one, score: 6 }))).httpStatus).toBe(400);
        expect((await refusal(I.saveInterviewAnswer(ORG, me, { interviewId: IV.app, questionId: Q.one, score: 2.5 }))).httpStatus).toBe(400);
        expect((await refusal(I.saveInterviewAnswer(ORG, me, { interviewId: IV.app, questionId: Q.one, text: 'x'.repeat(4001) }))).httpStatus).toBe(400);
        expect(writesSoFar()).toBe(before);
    });
});

describe('the seat is the reach, caseAccess still binds', () => {
    it('a member with no seat is ONE 404, the same as another org\'s interview or none', async () => {
        for (const [who, id] of [[U.other, IV.app], [P.seat1, IV.foreign], [P.seat1, '00000000-0000-4000-8000-000000000999']] as const) {
            const r = await refusal(I.saveInterviewAnswer(ORG, panellist(who), { interviewId: id, questionId: Q.one, text: 'x' }));
            expect(r.httpStatus).toBe(404);
            expect(r.message).toBe(I.INTERVIEW_WORDS.notFound);
        }
        expect(answers(IV.app)).toEqual([]);
    });

    it('the candidate, even seated on their own panel, never reads the protocol nor writes an answer', async () => {
        const read = await refusal(I.readInterviewSheet(ORG, panellist(P.candidate), IV.app));
        expect(read.httpStatus).toBe(404);
        expect(JSON.stringify(read)).not.toContain('Why us?');
        expect((await refusal(I.saveInterviewAnswer(ORG, panellist(P.candidate), { interviewId: IV.app, questionId: Q.one, text: 'Me' }))).httpStatus).toBe(404);
        expect(answers(IV.app)).toEqual([]);
    });

    it('a recused panellist and a party are refused in words, nothing written', async () => {
        seat(IV.routine, U.lead);
        seat(IV.routine, U.complainant);
        const recused = await refusal(I.saveInterviewAnswer(ORG, panellist(U.lead), { interviewId: IV.routine, questionId: Q.one, text: 'x' }));
        expect(recused.httpStatus).toBe(403);
        expect(recused.message).toBe('You are recused from this case.');
        const party = await refusal(I.readInterviewSheet(ORG, panellist(U.complainant), IV.routine));
        expect(party.httpStatus).toBe(403);
        expect(answers(IV.routine)).toEqual([]);
    });

    it('a panellist reads the protocol and their own answers, never another panellist\'s before the verdict', async () => {
        await I.saveInterviewAnswer(ORG, panellist(P.seat2), { interviewId: IV.app, questionId: Q.one, text: 'Theirs', score: 5 });
        await I.saveInterviewAnswer(ORG, panellist(P.seat1), { interviewId: IV.app, questionId: Q.one, text: 'Mine', score: 3 });
        const sheet = await I.readInterviewSheet(ORG, panellist(P.seat1), IV.app);
        expect(sheet.seat).toBe('panel');
        expect(sheet.questions.map((q) => q.text)).toEqual(['Why us?', 'What do you fly?']);
        expect(sheet.answers.map((a) => a.text)).toEqual(['Mine']);
        expect(sheet.verdict).toBeNull();
    });
});

describe('complete with the verdict', () => {
    it('writes the verdict, the panel\'s mean score and one internal line with the sentence; then refuses another save', async () => {
        await I.saveInterviewAnswer(ORG, panellist(P.seat1), { interviewId: IV.app, questionId: Q.one, score: 4 });
        await I.saveInterviewAnswer(ORG, panellist(P.seat2), { interviewId: IV.app, questionId: Q.one, score: 5 });
        await I.saveInterviewAnswer(ORG, panellist(P.seat2), { interviewId: IV.app, questionId: Q.two, score: 0 });
        const done = await I.completeInterview(ORG, panellist(P.seat2), { interviewId: IV.app, recommended: true, sentence: 'Steady under pressure.', baseUpdatedAt: STAMP });
        const iv = theInterview(IV.app);
        expect(iv.completed_at).toEqual(expect.any(String));
        expect(iv.is_recommended).toBe(true);
        expect(iv.final_score).toBe(5); // (4 + 5) / 2 rounded; the 0 is unscored
        expect(done.updatedAt).toBe(iv.updated_at);
        const line = lines(APP).find((l) => l.action_type === I.INTERVIEW_LINE.completed);
        expect(line).toMatchObject({ internal: true, message: 'Interview complete: recommended. Steady under pressure.', user_id: P.seat2 });
        const after = await refusal(I.saveInterviewAnswer(ORG, panellist(P.seat1), { interviewId: IV.app, questionId: Q.two, score: 3 }));
        expect(after.clientCode).toBe('INTERVIEW_COMPLETE');
        // Complete, every answer reads, with the verdict.
        const sheet = await I.readInterviewSheet(ORG, panellist(P.seat1), IV.app);
        expect(sheet.answers).toHaveLength(3);
        expect(sheet.verdict).toMatchObject({ recommended: true, sentence: 'Steady under pressure.', finalScore: 5 });
        // No interview's change names it on the channel (its case may be withheld from a recused reader).
        expect(W.broadcasts.at(-1)).toEqual({ org: ORG, event: 'hr_update', payload: { kind: 'interview' } });
    });

    it('a moved interview is refused (CAS on updated_at); the verdict and the sentence are required', async () => {
        const me = panellist(P.seat1);
        const before = writesSoFar();
        expect((await refusal(I.completeInterview(ORG, me, { interviewId: IV.app, recommended: true, sentence: 'Fine.', baseUpdatedAt: '2026-10-09T00:00:00.000Z' }))).clientCode).toBe('INTERVIEW_CHANGED');
        expect((await refusal(I.completeInterview(ORG, me, { interviewId: IV.app, recommended: 'yes', sentence: 'Fine.', baseUpdatedAt: STAMP }))).httpStatus).toBe(400);
        expect((await refusal(I.completeInterview(ORG, me, { interviewId: IV.app, recommended: false, sentence: ' ', baseUpdatedAt: STAMP }))).httpStatus).toBe(400);
        expect(writesSoFar()).toBe(before);
        expect(theInterview(IV.app).completed_at).toBeNull();
    });

    it('a Restricted case\'s interview signals no id', async () => {
        seat(IV.restricted, P.seat1);
        await I.completeInterview(ORG, panellist(P.seat1), { interviewId: IV.restricted, recommended: false, sentence: 'Not yet.', baseUpdatedAt: STAMP });
        expect(W.broadcasts.at(-1)?.payload).toEqual({ kind: 'interview' });
        expect(CASE.restricted).toBeTruthy();
    });
});
