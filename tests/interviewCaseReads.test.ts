// @vitest-environment node
// The last v15 interview screens read v16. The case file's Interviews tab reads `people_interviews?case=`
// (readCaseInterviewRows: authorizeCase at full on the case, recusal computed), Reschedule opens on the sheet
// (`people_interviews?id=`, which now carries the lead and the panel), and the kept v15 writers send what the v16 ones send:
// `{ kind: 'interview' }`, never an id. A recused member, a party, the subject and the candidate get nothing on any path.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/push', () => ({ sendPushToUsers: vi.fn(async () => undefined), sendPushToPermission: vi.fn(async () => undefined) }));

const { W, U, CASE, HELD, resetWorld, refusal } = await import('./fixtures/peopleOpsCaseWorld');
const { P, IV, APP, seedInterviews } = await import('./fixtures/interviewWorld');
const { readCaseInterviewRows } = await import('../lib/db/peopleOpsReads/interviews');
const { readInterviewSheet } = await import('../lib/db/hrInterviews');
const hr = await import('../lib/db/hr');
const { CASE_WORDS } = await import('../lib/db/hrCases');

const ORG = 'org-1';
const as = (userId: number, permissions: string[] = HELD[userId] ?? []) => ({ userId, permissions });

beforeEach(() => { resetWorld(); seedInterviews(); });

describe('people_interviews?case=: the case file\'s interviews, through caseAccess on the case', () => {
    it('a caseworker reads the case\'s interviews, each with its lead and panel, newest slot first', async () => {
        const rows = await readCaseInterviewRows(ORG, as(U.worker), APP);
        expect(rows.map((r) => r.id)).toEqual([IV.app]);
        expect(rows[0]).toMatchObject({ applicationId: APP, interviewerId: U.worker, templateId: 70, withheld: false });
        expect(rows[0].panelIds.sort()).toEqual([P.seat1, P.seat2, P.candidate].sort());
        expect((await readCaseInterviewRows(ORG, as(U.worker), CASE.routine)).map((r) => r.id)).toEqual([IV.routine]);
    });

    it('a recused squad lead, the subject and the complainant (each holding hr:recruiter) get nothing of the hearing', async () => {
        for (const id of [U.lead, U.subject, U.complainant]) {
            const r = await refusal(readCaseInterviewRows(ORG, as(id), CASE.routine));
            expect(r.httpStatus, `reader ${id}`).toBeGreaterThanOrEqual(403);
            expect(r.message).not.toContain(IV.routine);
        }
    });

    it('the candidate, even holding hr:recruiter, reads nothing of their own application\'s interviews', async () => {
        const r = await refusal(readCaseInterviewRows(ORG, as(P.candidate, ['hr:recruiter']), APP));
        expect(r.httpStatus).toBeGreaterThanOrEqual(403);
    });

    it('a panellist with no casework permission is refused the case list (their seat reads the sheet only)', async () => {
        const r = await refusal(readCaseInterviewRows(ORG, as(P.seat1), APP));
        expect(r.httpStatus).toBe(403);
        expect(r.message).toBe(CASE_WORDS.noPermission);
    });

    it('a Sealed case off the reader\'s list and another org\'s case are the ONE 404, in the case\'s words', async () => {
        for (const caseId of [CASE.sealed, CASE.foreign]) {
            const r = await refusal(readCaseInterviewRows(ORG, as(U.worker), caseId));
            expect(r.httpStatus, caseId).toBe(404);
            expect(r.message).toBe(CASE_WORDS.notFound);
        }
    });

    it('a case read that fails throws, never an empty list', async () => {
        W.db.fail = (call) => (call.table === 'hr_interviews' ? { code: '57014', message: 'timeout' } : null);
        await expect(readCaseInterviewRows(ORG, as(U.worker), APP)).rejects.toThrow();
    });
});

describe('the sheet carries what Reschedule opens on, through the same gate', () => {
    it('the lead and the panel (the lead never twice) ride the sheet for a caseworker and a seat', async () => {
        for (const who of [as(U.worker), as(P.seat1)]) {
            const sheet = await readInterviewSheet(ORG, who, IV.app);
            expect(sheet.interviewerId).toBe(U.worker);
            expect(sheet.protocol?.id).toBe(70);
            expect([...sheet.panelIds].sort()).toEqual([P.seat1, P.seat2, P.candidate].sort());
        }
        W.db.tables.hr_interview_panel.push({ id: 99, interview_id: IV.routine, user_id: U.worker });
        expect((await readInterviewSheet(ORG, as(U.worker), IV.routine)).panelIds).toEqual([]);
    });

    it('a recused lead and the candidate seated on their own interview get no sheet, so no Reschedule', async () => {
        expect((await refusal(readInterviewSheet(ORG, as(U.lead), IV.routine))).httpStatus).toBeGreaterThanOrEqual(403);
        expect((await refusal(readInterviewSheet(ORG, as(P.candidate), IV.app))).httpStatus).toBeGreaterThanOrEqual(403);
    });
});

describe('the kept v15 writers send { kind: \'interview\' }, never an id', () => {
    const signals = () => W.broadcasts.filter((b) => b.event === 'hr_update').map((b) => b.payload);

    it('change, reassign, reopen and delete: each one id-less signal', async () => {
        await hr.updateHRInterview(IV.app, { scheduledAt: '2026-10-21T19:00:00.000Z' }, U.worker, ORG);
        await hr.updateInterviewInterviewer(IV.app, U.owner, U.worker, ORG);
        await hr.reopenHRInterview(IV.app, U.worker, ORG);
        await hr.deleteHRInterview(IV.app, U.worker, ORG);
        expect(signals()).toEqual([{ kind: 'interview' }, { kind: 'interview' }, { kind: 'interview' }, { kind: 'interview' }]);
        expect(JSON.stringify(signals())).not.toContain(IV.app);
    });
});
