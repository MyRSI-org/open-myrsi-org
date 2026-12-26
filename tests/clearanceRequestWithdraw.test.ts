// hr:withdraw_request takes a member's own clearance request (a vetting case they filed, origin self) while it is still
// open. It writes outcome 'withdrawn' by them (compare-and-set on the open outcome), one line shown to them, resolves the
// case's owed work through its resolve path (the referral and the asked response), and sends no decided notice. One with
// command, or decided, is refused 409 in words; someone else's, or one staff filed, is ONE 404.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/recruitmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/recruitmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/organizations', async (o) => (await import('./fixtures/recruitmentWorld')).mockOrganizations(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/recruitmentWorld')).mockUsers(await o()));
vi.mock('../lib/db/vacancies', async (o) => (await import('./fixtures/recruitmentWorld')).mockVacancies(await o()));
vi.mock('../lib/push', () => ({ sendPushToUsers: async () => undefined, sendPushToPermission: async () => undefined }));

const { W, ORG, U, A, resetRecruitment, theCase } = await import('./fixtures/recruitmentWorld');
const { refusal, lines } = await import('./fixtures/peopleOpsCaseWorld');
const H = await import('../lib/db/hrRecruitment');
const { CASE_WORDS, CASE_REFERRAL_SOURCE, CASE_RESPONSE_SOURCE } = await import('../lib/db/hrCases');
const { CLEARANCE_DECIDED_NOTICE } = await import('../lib/db/vetting');

const member = { userId: A.member, permissions: [] as string[] };
const other = { userId: U.owner, permissions: ['hr:recruiter'] };
const VET = '00000000-0000-4000-8000-000000002201';

function vettingCase(over: Record<string, unknown> = {}) {
    W.db.tables.hr_applications.push({
        id: VET, organization_id: ORG, kind: 'vetting', origin: 'self', origin_id: String(A.member), subject_user_id: A.member, linked_user_id: A.member,
        outcome: null, sensitivity: 'restricted', ladder_stage: 'references_out', status: null, decided_by: null, decided_at: null,
        vetting_data: { requestedClearanceId: 3 }, created_at: '2026-11-28T12:00:00.000Z', updated_at: '2026-11-28T12:00:00.000Z', ...over,
    });
}

beforeEach(() => { resetRecruitment(); });

describe("a member withdraws their own clearance request", () => {
    it('while open: withdrawn by them, one line shown to them, the owed work resolved, and no decided notice', async () => {
        vettingCase();
        await expect(H.withdrawRequest(ORG, member, { caseId: VET })).resolves.toEqual({ caseId: VET });
        expect(theCase(VET)).toMatchObject({ outcome: 'withdrawn', decided_by: A.member, status: null, vetting_data: { requestedClearanceId: 3 } });
        expect(lines(VET).map((l) => ({ action: l.action_type, internal: l.internal, message: l.message })))
            .toContainEqual({ action: H.RECRUITMENT_LINE.withdrawn, internal: false, message: 'Withdrawn by the member.' });
        expect(W.resolves.filter((r) => r.sourceId === VET).map((r) => r.source).sort()).toEqual([CASE_REFERRAL_SOURCE, CASE_RESPONSE_SOURCE].sort());
        expect(W.resolves.every((r) => (r.resolvedBy as { userId?: number }).userId === A.member)).toBe(true);
        expect(W.notices.filter((n) => n.type === CLEARANCE_DECIDED_NOTICE.type)).toEqual([]);
    });

    it('one with command, or decided, is refused in words and left as it is', async () => {
        vettingCase({ outcome: 'referred_command' });
        expect(await refusal(H.withdrawRequest(ORG, member, { caseId: VET }))).toMatchObject({ httpStatus: 409, message: H.RECRUITMENT_WORDS.withdrawWithCommand });
        expect(theCase(VET)).toMatchObject({ outcome: 'referred_command', decided_by: null });
        theCase(VET).outcome = 'granted';
        expect(await refusal(H.withdrawRequest(ORG, member, { caseId: VET }))).toMatchObject({ httpStatus: 409, message: CASE_WORDS.decided });
        expect(theCase(VET)).toMatchObject({ outcome: 'granted' });
        expect(W.resolves).toEqual([]);
    });

    it('the race: a grant lands between its read and its write; the compare-and-set refuses it and the grant stands', async () => {
        vettingCase();
        W.db.fail = (call) => {
            if (call.table === 'hr_applications' && call.verb === 'update') theCase(VET).outcome = 'granted';
            return null;
        };
        const r = await refusal(H.withdrawRequest(ORG, member, { caseId: VET }));
        W.db.fail = () => null;
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'CASE_CHANGED', message: CASE_WORDS.changed });
        expect(theCase(VET)).toMatchObject({ outcome: 'granted', decided_by: null, decided_at: null });
        expect(lines(VET)).toEqual([]);
        expect(W.resolves).toEqual([]);
    });

    it("someone else's request, or a case staff filed about them, is ONE 404", async () => {
        vettingCase();
        expect(await refusal(H.withdrawRequest(ORG, other, { caseId: VET }))).toMatchObject({ httpStatus: 404, message: CASE_WORDS.notFound });
        theCase(VET).origin = 'staff';
        expect(await refusal(H.withdrawRequest(ORG, member, { caseId: VET }))).toMatchObject({ httpStatus: 404, message: CASE_WORDS.notFound });
        expect(theCase(VET)).toMatchObject({ outcome: null });
    });

    it('a request in another org is ONE 404 and untouched', async () => {
        vettingCase({ organization_id: '00000000-0000-4000-8000-00000000ffff' });
        expect(await refusal(H.withdrawRequest(ORG, member, { caseId: VET }))).toMatchObject({ httpStatus: 404, message: CASE_WORDS.notFound });
        expect(W.db.tables.hr_applications.find((r) => r.id === VET)).toMatchObject({ outcome: null });
    });
});
