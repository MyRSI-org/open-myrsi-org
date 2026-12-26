// @vitest-environment node
// The org's four sponsorship modes, and a required sponsorship's owed ask. Not required: nothing is asked and a handle is
// ignored. Referral and recommended: the named member is told (fyi), nothing owed. Required: a handle is needed, and the
// sponsor owes an answer (`hr_sponsor`, action, bell, signalling nobody), written together with every path that resolves it:
// the sponsor's answer, the applicant withdrawing, a decline, and the case closed.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/recruitmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/recruitmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/organizations', async (o) => (await import('./fixtures/recruitmentWorld')).mockOrganizations(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/recruitmentWorld')).mockUsers(await o()));
vi.mock('../lib/db/vacancies', async (o) => (await import('./fixtures/recruitmentWorld')).mockVacancies(await o()));

const { W, ORG, U, A, resetRecruitment, application } = await import('./fixtures/recruitmentWorld');
const { refusal, writesSoFar, lines } = await import('./fixtures/peopleOpsCaseWorld');
const R = await import('../lib/db/hrRecruitment');
const C = await import('../lib/db/hrCases');
const { hrSelfApplicationLimiter, hrSponsorLookupLimiter } = await import('../lib/authRateLimit');
const { fullPermissionMap } = await import('../api/services');

const SPONSOR = U.worker; // a live member, handle11
const applicant = { userId: A.client, permissions: ['user:manage:self'] };
const setMode = (mode: string) => { W.db.tables.hr_settings[0].sponsorship_mode = mode; };
const asks = () => W.notices.filter((n) => n.source === 'hr_sponsor');
const sponsorResolves = (caseId: string) => W.resolves.filter((r) => r.source === 'hr_sponsor' && r.sourceId === caseId);

beforeEach(() => {
    resetRecruitment();
    hrSelfApplicationLimiter._reset();
    hrSponsorLookupLimiter._reset();
});

/** The store numbers an inserted row; a seeded case keeps a real uuid for the acts that follow. */
const theCase = (id: string) => W.db.tables.hr_applications.find((r) => String(r.id) === id) as Record<string, unknown>;
const ASKED = '00000000-0000-4000-8000-000000000611';
function askedCase(): string {
    setMode('required');
    application(ASKED, A.client, { sponsorship: 'asked', sponsor_user_id: SPONSOR, assigned_recruiter_id: U.owner });
    return ASKED;
}

describe('the four modes', () => {
    it('not required: nothing asked, a handle sent is ignored', async () => {
        setMode('not_required');
        const { caseId } = await R.applyToOrg(ORG, applicant, { sponsorHandle: 'handle11' });
        expect(theCase(caseId)).toMatchObject({ sponsorship: 'none', sponsor_user_id: null });
        expect(W.notices.filter((n) => (n.to as { users?: number[] }).users?.includes(SPONSOR))).toEqual([]);
    });

    for (const [mode, state] of [['referral', 'referred'], ['recommended', 'recommended']] as const) {
        it(`${mode}: the named member is told (fyi), nothing owed`, async () => {
            setMode(mode);
            const { caseId } = await R.applyToOrg(ORG, applicant, { sponsorHandle: 'handle11' });
            expect(theCase(caseId)).toMatchObject({ sponsorship: state, sponsor_user_id: SPONSOR });
            expect(W.notices.find((n) => (n.to as { users?: number[] }).users?.includes(SPONSOR))).toMatchObject({ kind: 'fyi', signal: 'none' });
            expect(asks()).toEqual([]);
        });
    }

    it('required: no handle is refused with nothing written; a handle asks the sponsor, owed, bell only, no signal', async () => {
        setMode('required');
        const before = writesSoFar();
        expect((await refusal(R.applyToOrg(ORG, applicant, {}))).clientCode).toBe('SPONSOR_REQUIRED');
        expect(writesSoFar()).toBe(before);
        const { caseId } = await R.applyToOrg(ORG, applicant, { sponsorHandle: 'handle11' });
        expect(theCase(caseId)).toMatchObject({ sponsorship: 'asked', sponsor_user_id: SPONSOR });
        expect(asks()).toEqual([expect.objectContaining({
            to: { users: [SPONSOR] }, kind: 'action', category: 'work', sourceId: caseId, push: false, signal: 'none',
        })]);
        expect(JSON.stringify(asks()[0])).not.toContain('Member');
    });
});

describe('the ask and every path that resolves it', () => {
    it('the map: any session, the named sponsor checked in the writer', () => {
        expect(fullPermissionMap['hr:answer_sponsorship']).toBe('user:manage:self');
    });

    it('the sponsor answers once: the state moves, one internal line, the ask resolved', async () => {
        const caseId = askedCase();
        const done = await R.answerSponsorship(ORG, { userId: SPONSOR, permissions: [] }, { caseId, answer: 'accept' });
        expect(done).toEqual({ caseId, sponsorship: 'accepted' });
        expect(theCase(caseId).sponsorship).toBe('accepted');
        expect(lines(caseId).find((l) => l.action_type === 'sponsor_answered')).toMatchObject({ internal: true, message: 'The sponsor accepted.' });
        expect(sponsorResolves(caseId)).toEqual([expect.objectContaining({ resolvedBy: { by: 'user', userId: SPONSOR }, signal: 'none' })]);
        expect((await refusal(R.answerSponsorship(ORG, { userId: SPONSOR, permissions: [] }, { caseId, answer: 'decline' }))).httpStatus).toBe(409);
    });

    it('anyone but the named sponsor is ONE 404 with nothing written, whatever they hold', async () => {
        const caseId = askedCase();
        const before = writesSoFar();
        for (const who of [U.owner, A.client, U.other]) {
            const r = await refusal(R.answerSponsorship(ORG, { userId: who, permissions: ['hr:admin'] }, { caseId, answer: 'accept' }));
            expect(r).toMatchObject({ httpStatus: 404, message: R.SPONSOR_ASK_WORDS.notAsked });
        }
        expect(writesSoFar()).toBe(before);
        expect(sponsorResolves(caseId)).toEqual([]);
    });

    it('the applicant withdrawing resolves it', async () => {
        const caseId = askedCase();
        await R.withdrawRequest(ORG, applicant, { caseId });
        expect(sponsorResolves(caseId)).toHaveLength(1);
    });

    it('a decline resolves it', async () => {
        const caseId = askedCase();
        await R.declineApplication(ORG, { userId: U.owner, permissions: ['hr:recruiter'] }, { caseId, reason: 'Not now' });
        expect(sponsorResolves(caseId)).toHaveLength(1);
    });

    it('the case closed resolves it', async () => {
        const caseId = askedCase();
        await C.closeCase(ORG, caseId, { userId: U.owner, permissions: ['hr:recruiter'] }, 'Opened in error');
        expect(sponsorResolves(caseId)).toHaveLength(1);
    });
});
