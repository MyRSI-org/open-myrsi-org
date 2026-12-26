// @vitest-environment node
// People Ops, recusal on the last writers: Schedule, Reschedule and Reassign name the seats, and every member named must be
// able to work the interview through the seat's gate (readCaseAccess per member, the seat standing in for the access list).
// A recused member, a party, the case's subject (an application's candidate), a Client by role id and someone who left are
// refused in words, nothing written and nothing signalled; an override held with its permission seats them.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/push', () => ({ sendPushToUsers: vi.fn(async () => undefined), sendPushToPermission: vi.fn(async () => undefined) }));

const { W, U, CASE, HELD, resetWorld, refusal } = await import('./fixtures/peopleOpsCaseWorld');
const { P, IV, APP, TPL, seedInterviews, theInterview } = await import('./fixtures/interviewWorld');
const { seatRefusalWords, INTERVIEW_WORDS } = await import('../lib/db/hrInterviews');
const hr = await import('../lib/db/hr');

const ORG = 'org-1';
const signals = () => W.broadcasts.filter((b) => b.event === 'hr_update');
const panelOf = (id: string) => W.db.tables.hr_interview_panel.filter((r) => r.interview_id === id).map((r) => r.user_id as number).sort();

beforeEach(() => { resetWorld(); seedInterviews(); });

describe('Reassign: the new lead must be able to work the interview', () => {
    it('a recused squad lead, the subject, the complainant, a Client and someone who left are refused in words', async () => {
        const cases: Array<[number, string]> = [
            [U.lead, seatRefusalWords('lead', 'recused')],
            [U.subject, seatRefusalWords('lead', 'subject')],
            [U.complainant, seatRefusalWords('lead', 'party')],
            [U.client, seatRefusalWords('lead', 'client')],
            [U.departed, seatRefusalWords('lead', 'departed')],
        ];
        for (const [who, words] of cases) {
            const r = await refusal(hr.updateInterviewInterviewer(IV.routine, who, U.worker, ORG));
            expect(r.httpStatus, `lead ${who}`).toBe(409);
            expect(r.message, `lead ${who}`).toBe(words);
            expect(r.clientCode).toBe('INTERVIEW_SEAT_REFUSED');
        }
        expect(theInterview(IV.routine).interviewer_id).toBe(U.worker);
        expect(signals()).toEqual([]);
    });

    it('the candidate cannot lead their own application\'s interview', async () => {
        const r = await refusal(hr.updateInterviewInterviewer(IV.app, P.candidate, U.worker, ORG));
        expect(r.message).toBe(seatRefusalWords('lead', 'subject'));
        expect(theInterview(IV.app).interviewer_id).toBe(U.worker);
    });

    it('a member free of the case is seated, and the change is signalled id-less', async () => {
        await hr.updateInterviewInterviewer(IV.routine, U.owner, U.worker, ORG);
        expect(theInterview(IV.routine).interviewer_id).toBe(U.owner);
        expect(signals().map((s) => s.payload)).toEqual([{ kind: 'interview' }]);
    });

    it('a recused member with an override is seated only while they hold hr:case:override_recusal', async () => {
        W.db.tables.hr_case_overrides = [{ id: 'ov-1', organization_id: ORG, case_id: CASE.routine, user_id: U.lead }];
        const held = HELD[U.lead];
        HELD[U.lead] = ['hr:recruiter'];
        try {
            const r = await refusal(hr.updateInterviewInterviewer(IV.routine, U.lead, U.worker, ORG));
            expect(r.message).toBe(seatRefusalWords('lead', 'recused'));
        } finally { HELD[U.lead] = held; }
        await hr.updateInterviewInterviewer(IV.routine, U.lead, U.worker, ORG);
        expect(theInterview(IV.routine).interviewer_id).toBe(U.lead);
    });
});

describe('Reschedule: the lead and every panellist it names', () => {
    it('a recused member on the panel is refused, the panel and the time unchanged', async () => {
        const before = panelOf(IV.routine);
        const r = await refusal(hr.updateHRInterview(IV.routine, {
            scheduledAt: '2026-10-22T19:00:00.000Z', interviewerId: U.worker, panelMemberIds: [P.seat1, U.lead],
        }, U.worker, ORG));
        expect(r.httpStatus).toBe(409);
        expect(r.message).toBe(seatRefusalWords('panel', 'recused'));
        expect(panelOf(IV.routine)).toEqual(before);
        expect(theInterview(IV.routine).scheduled_at).toBe('2026-10-20T19:00:00.000Z');
        expect(signals()).toEqual([]);
    });

    it('the candidate kept on their own panel is refused; dropping them saves', async () => {
        const r = await refusal(hr.updateHRInterview(IV.app, { interviewerId: U.worker, panelMemberIds: [P.seat1, P.seat2, P.candidate] }, U.worker, ORG));
        expect(r.message).toBe(seatRefusalWords('panel', 'subject'));
        await hr.updateHRInterview(IV.app, { interviewerId: U.worker, panelMemberIds: [P.seat1, P.seat2] }, U.worker, ORG);
        expect(panelOf(IV.app)).toEqual([P.seat1, P.seat2].sort());
    });

    it('a new lead who is the subject is refused; a time-only change names no seat and saves', async () => {
        const r = await refusal(hr.updateHRInterview(IV.routine, { interviewerId: U.subject }, U.worker, ORG));
        expect(r.message).toBe(seatRefusalWords('lead', 'subject'));
        await hr.updateHRInterview(IV.routine, { scheduledAt: '2026-10-23T19:00:00.000Z' }, U.worker, ORG);
        expect(theInterview(IV.routine).scheduled_at).toBe('2026-10-23T19:00:00.000Z');
    });
});

describe('Schedule: the same rule before the row is written', () => {
    it('a party as lead or a Client on the panel writes no interview', async () => {
        const count = () => W.db.tables.hr_interviews.length;
        const before = count();
        const base = { organizationId: ORG, applicationId: CASE.routine, templateId: TPL, scheduledAt: '2026-10-25T19:00:00.000Z', userId: U.worker };
        const a = await refusal(hr.createHRInterview({ ...base, interviewerId: U.complainant }));
        expect(a.message).toBe(seatRefusalWords('lead', 'party'));
        const b = await refusal(hr.createHRInterview({ ...base, interviewerId: U.owner, panelMemberIds: [U.client] }));
        expect(b.message).toBe(seatRefusalWords('panel', 'client'));
        expect(count()).toBe(before);
        await hr.createHRInterview({ ...base, interviewerId: U.owner, panelMemberIds: [U.worker] });
        expect(count()).toBe(before + 1);
    });
});

describe('a panel past its ceiling (100) is refused in words before any member is read or judged', () => {
    // 101 members of the org, free of the case: without the ceiling every one is judged and seated, and the interview could
    // never be opened again (readInterviewSheet throws past 100).
    const many = Array.from({ length: 101 }, (_, i) => 5000 + i);
    const seed = () => {
        for (const id of many) {
            W.db.tables.users.push({
                id, organization_id: ORG, name: `Member ${id}`, display_name: null, role_id: 2, unit_id: null,
                departed_at: null, deleted_at: null, rsi_handle: `handle${id}`,
            });
        }
    };

    it('Schedule writes no interview and reads no member', async () => {
        seed();
        const before = W.db.tables.hr_interviews.length;
        const calls = W.db.calls.length;
        const r = await refusal(hr.createHRInterview({
            organizationId: ORG, applicationId: CASE.routine, templateId: TPL, scheduledAt: '2026-10-25T19:00:00.000Z', userId: U.worker,
            interviewerId: U.owner, panelMemberIds: many,
        }));
        expect(r.httpStatus).toBe(400);
        expect(r.message).toBe(INTERVIEW_WORDS.panelMax);
        expect(W.db.tables.hr_interviews.length).toBe(before);
        expect(W.db.calls.slice(calls).filter((c) => c.table === 'users')).toEqual([]);
        expect(signals()).toEqual([]);
        // 100 is the ceiling, not past it.
        await hr.createHRInterview({
            organizationId: ORG, applicationId: CASE.routine, templateId: TPL, scheduledAt: '2026-10-25T19:00:00.000Z', userId: U.worker,
            interviewerId: U.owner, panelMemberIds: many.slice(0, 100),
        });
        expect(W.db.tables.hr_interviews.length).toBe(before + 1);
    });

    it('Reschedule keeps the panel and the time', async () => {
        seed();
        const before = panelOf(IV.routine);
        const calls = W.db.calls.length;
        const r = await refusal(hr.updateHRInterview(IV.routine, {
            scheduledAt: '2026-10-22T19:00:00.000Z', interviewerId: U.worker, panelMemberIds: many,
        }, U.worker, ORG));
        expect(r.httpStatus).toBe(400);
        expect(W.db.calls.slice(calls).filter((c) => c.table === 'users')).toEqual([]);
        expect(r.message).toBe(INTERVIEW_WORDS.panelMax);
        expect(panelOf(IV.routine)).toEqual(before);
        expect(theInterview(IV.routine).scheduled_at).toBe('2026-10-20T19:00:00.000Z');
        expect(signals()).toEqual([]);
    });
});
