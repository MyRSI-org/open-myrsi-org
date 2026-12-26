// A decline takes a reason (staff-only), an optional line the applicant may be shown, and the cooldown date from the
// org's setting (none for 0 days: "whenever"). The applicant who applies again before that date is refused WITH the
// date, and on the date they may. The decline answers the application's owed work (the sponsor's ask too) and tells the
// applicant, generically, signalling nobody.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/recruitmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/recruitmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/organizations', async (o) => (await import('./fixtures/recruitmentWorld')).mockOrganizations(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/recruitmentWorld')).mockUsers(await o()));
vi.mock('../lib/db/vacancies', async (o) => (await import('./fixtures/recruitmentWorld')).mockVacancies(await o()));

const { W, ORG, U, A, resetRecruitment, application, theCase } = await import('./fixtures/recruitmentWorld');
const { refusal, writesSoFar } = await import('./fixtures/peopleOpsCaseWorld');
const { applyToOrg, declineApplication, RECRUITMENT_WORDS, reapplyWords, SPONSOR_ASK_SOURCE } = await import('../lib/db/hrRecruitment');
const { hrSelfApplicationLimiter } = await import('../lib/authRateLimit');

const CASE = '00000000-0000-4000-8000-000000000901';
const owner = { userId: U.owner, permissions: ['hr:recruiter'] };
const client = { userId: A.client, permissions: [] as string[] };

beforeEach(() => {
    resetRecruitment();
    hrSelfApplicationLimiter._reset();
    application(CASE, A.client);
});

describe('a decline carries a reason, a shown line and the date', () => {
    it('writes the reason, the shown line and the date from the org\'s cooldown; answers the owed work; tells the applicant', async () => {
        W.db.tables.hr_settings[0].decline_cooldown_days = 30;
        const t0 = Date.now();
        const r = await declineApplication(ORG, owner, { caseId: CASE, reason: '  Not a fit yet  ', shown: ' Try again after more flight hours. ' });
        const row = theCase(CASE);
        expect(row).toMatchObject({ outcome: 'declined', outcome_reason: 'Not a fit yet', outcome_shown: 'Try again after more flight hours.', decided_by: U.owner });
        const due = Date.parse(String(r.reapplyAfter));
        expect(due - t0).toBeGreaterThanOrEqual(30 * 86_400_000 - 1000);
        expect(due - t0).toBeLessThan(30 * 86_400_000 + 60_000);
        expect(row.reapply_after).toBe(r.reapplyAfter);
        expect(W.resolves.map((x) => x.source)).toContain(SPONSOR_ASK_SOURCE);
        expect(W.notices).toEqual([expect.objectContaining({ to: { users: [A.client] }, kind: 'fyi', signal: 'none', push: false, title: 'Your application was declined' })]);
        expect(JSON.stringify(W.notices)).not.toContain('Not a fit yet');
    });

    it('a reason is required; the shown line is at most 280 characters; nothing is written on a refusal', async () => {
        const before = writesSoFar();
        expect(await refusal(declineApplication(ORG, owner, { caseId: CASE, reason: '   ' }))).toMatchObject({ httpStatus: 400, message: RECRUITMENT_WORDS.reasonRequired });
        expect(await refusal(declineApplication(ORG, owner, { caseId: CASE, reason: 'r', shown: 'x'.repeat(281) }))).toMatchObject({ httpStatus: 400 });
        expect(writesSoFar()).toBe(before);
        expect(theCase(CASE).outcome).toBeNull();
    });

    it('0 days is "whenever": no date, and the applicant may apply again at once', async () => {
        const r = await declineApplication(ORG, owner, { caseId: CASE, reason: 'r' });
        expect(r.reapplyAfter).toBeNull();
        await expect(applyToOrg(ORG, client, {})).resolves.toMatchObject({ caseId: expect.any(String) });
    });

    it('inside the cooldown the applicant is refused WITH the date, nothing written; past it they may apply', async () => {
        W.db.tables.hr_settings[0].decline_cooldown_days = 14;
        const { reapplyAfter } = await declineApplication(ORG, owner, { caseId: CASE, reason: 'r' });
        const before = writesSoFar();
        const r = await refusal(applyToOrg(ORG, client, {}));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'APPLY_COOLDOWN', message: `You can apply again from ${reapplyWords(String(reapplyAfter))}.` });
        expect((r.raw as { clientData?: unknown }).clientData).toEqual({ reapplyAfter });
        expect(writesSoFar()).toBe(before);
        theCase(CASE).reapply_after = new Date(Date.now() - 1000).toISOString();
        await expect(applyToOrg(ORG, client, {})).resolves.toMatchObject({ caseId: expect.any(String) });
    });

    it('a decided application cannot be declined again', async () => {
        await declineApplication(ORG, owner, { caseId: CASE, reason: 'r' });
        expect(await refusal(declineApplication(ORG, owner, { caseId: CASE, reason: 'again' }))).toMatchObject({ httpStatus: 409, clientCode: 'CASE_DECIDED' });
    });
});
