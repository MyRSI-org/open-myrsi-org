// Accepting a Client makes a member, and at the member cap the org cannot add one. The accept says so with its numbers
// (the screen says it before the click from the same refusal's data) and holds it at the decision: refused BEFORE
// anything is written, and a cap reached between the check and the promote puts the decision back (outcome null again),
// so an accepted application never stands for a Client the cap kept out. A hire that adds nobody (a member's internal
// move) never reads the cap, and Clients stay unlimited.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/recruitmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/recruitmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/organizations', async (o) => (await import('./fixtures/recruitmentWorld')).mockOrganizations(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/recruitmentWorld')).mockUsers(await o()));
vi.mock('../lib/db/vacancies', async (o) => (await import('./fixtures/recruitmentWorld')).mockVacancies(await o()));

const { W, ORG, U, ROLE, A, R, resetRecruitment, application, theCase } = await import('./fixtures/recruitmentWorld');
const { refusal, writesSoFar } = await import('./fixtures/peopleOpsCaseWorld');
const { acceptApplication, RECRUITMENT_WORDS } = await import('../lib/db/hrRecruitment');

const CASE = '00000000-0000-4000-8000-000000000601';
const owner = { userId: U.owner, permissions: ['hr:recruiter'] };

beforeEach(() => { resetRecruitment(); });

describe('the member cap is said and held at the decision', () => {
    it('at the cap: refused in words with the numbers, nothing written', async () => {
        application(CASE, A.client);
        R.cap = { allowed: false, currentCount: 50, limit: 50, tier: 'free', reason: 'free_tier_limit' };
        const before = writesSoFar();
        const r = await refusal(acceptApplication(ORG, owner, { caseId: CASE }));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'HIRE_AT_CAP', message: RECRUITMENT_WORDS.atCap(50, 50) });
        expect((r.raw as { clientData?: unknown }).clientData).toMatchObject({ currentCount: 50, limit: 50 });
        expect(writesSoFar()).toBe(before);
        expect(theCase(CASE).outcome).toBeNull();
        expect(R.promoted).toEqual([]);
    });

    it('the cap reached between the check and the promote: the decision is put back, refused with the numbers', async () => {
        application(CASE, A.client);
        R.promoteThrows = new Error('MEMBER_CAP_EXCEEDED:{"allowed":false,"currentCount":50,"limit":50,"tier":"free"}');
        const r = await refusal(acceptApplication(ORG, owner, { caseId: CASE }));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'HIRE_AT_CAP', message: RECRUITMENT_WORDS.atCap(50, 50) });
        expect(theCase(CASE)).toMatchObject({ outcome: null, decided_by: null, decided_at: null });
        expect(W.db.tables.users.find((u) => u.id === A.client)?.role_id).toBe(ROLE.client);
        expect(W.db.tables.hr_onboarding_tracks).toEqual([]);
        expect(W.notices).toEqual([]);
    });

    it('a cap that cannot be read refuses (503), nothing written', async () => {
        application(CASE, A.client);
        R.capThrows = new Error('tier read failed');
        const before = writesSoFar();
        const r = await refusal(acceptApplication(ORG, owner, { caseId: CASE }));
        expect(r).toMatchObject({ httpStatus: 503, clientCode: 'HIRE_CAP_UNREADABLE' });
        expect(writesSoFar()).toBe(before);
        expect(theCase(CASE).outcome).toBeNull();
    });

    it('a hire that adds nobody never reads the cap: a member\'s internal move at the cap still stands', async () => {
        application(CASE, A.member, { internal: true });
        R.cap = { allowed: false, currentCount: 50, limit: 50, tier: 'free' };
        const r = await acceptApplication(ORG, owner, { caseId: CASE });
        expect(r.promoted).toBe(false);
        expect(theCase(CASE).outcome).toBe('accepted');
    });
});
