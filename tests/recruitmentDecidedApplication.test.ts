// Recruitment's leftovers (look-1127 LEFT, review LOW 3): the applicant's withdraw and a caseworker's close wrote the card's
// outcome but not the application file's `status`, so the file still offered "Hire candidate"; and `hr:update_app_status`
// Hired over an application already decided (or on hold) promoted its Client while the card stayed decided. Now the
// withdraw and the close write the file's word in the same org-scoped update, a decision over a decided outcome is refused
// in words before any promote (a hire over a held one as the v16 accept refuses it), every write there is a
// compare-and-set on the outcome it read, and a new application is filed with its first stage's word.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/recruitmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/recruitmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/organizations', async (o) => (await import('./fixtures/recruitmentWorld')).mockOrganizations(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/recruitmentWorld')).mockUsers(await o()));
vi.mock('../lib/db/vacancies', async (o) => (await import('./fixtures/recruitmentWorld')).mockVacancies(await o()));

const { W, ORG, U, ROLE, A, R, STAGE, VAC, resetRecruitment, application, theCase } = await import('./fixtures/recruitmentWorld');
const { refusal, writesSoFar } = await import('./fixtures/peopleOpsCaseWorld');
const { withdrawRequest, applyToOrg, addApplicant, nominate, RECRUITMENT_WORDS } = await import('../lib/db/hrRecruitment');
const { closeCase, CASE_WORDS } = await import('../lib/db/hrCases');
const { updateApplicationStatus } = await import('../lib/db/hr');
const { ApplicationStatus } = await import('../types');
const { hrSelfApplicationLimiter } = await import('../lib/authRateLimit');

const CASE = '00000000-0000-4000-8000-000000000961';
const owner = { userId: U.owner, permissions: ['hr:recruiter'] };
const applicant = { userId: A.client, permissions: [] as string[] };
const file = () => { const r = theCase(CASE); return { outcome: r.outcome, status: r.status }; };
const clientRole = () => W.db.tables.users.find((u) => u.id === A.client)?.role_id;

beforeEach(() => {
    resetRecruitment();
    hrSelfApplicationLimiter._reset();
});

describe('the withdraw and the close keep the application file in step', () => {
    it('the applicant withdraws an open application: the file reads Withdrawn', async () => {
        application(CASE, A.client, { status: 'Screening', stage_id: STAGE.read });
        await withdrawRequest(ORG, applicant, { caseId: CASE });
        expect(file()).toEqual({ outcome: 'withdrawn', status: 'Withdrawn' });
    });

    it('the applicant withdraws a held one: the file leaves On Hold for Withdrawn', async () => {
        application(CASE, A.client, { status: 'On Hold', outcome: 'on_hold' });
        await withdrawRequest(ORG, applicant, { caseId: CASE });
        expect(file()).toEqual({ outcome: 'withdrawn', status: 'Withdrawn' });
    });

    it('a withdraw whose write fails leaves both as they were', async () => {
        application(CASE, A.client, { status: 'Applied' });
        W.db.fail = (call) => (call.verb === 'update' && call.table === 'hr_applications' ? { code: '08006', message: 'connection lost' } : null);
        await expect(withdrawRequest(ORG, applicant, { caseId: CASE })).rejects.toThrow('withdrawRequest: 08006');
        expect(file()).toEqual({ outcome: null, status: 'Applied' });
    });

    it('a caseworker closes an application: the file reads its closed word (Rejected), never an open one', async () => {
        application(CASE, A.client, { status: 'Interviewing', stage_id: STAGE.chat });
        await closeCase(ORG, CASE, owner, 'Opened in error');
        expect(file()).toEqual({ outcome: 'closed', status: 'Rejected' });
    });

    it('a close of another kind of case writes no application word', async () => {
        application(CASE, null, { kind: 'conduct', status: null, stage_id: null, ladder_stage: 'reported' });
        await closeCase(ORG, CASE, owner, 'Resolved');
        expect(file()).toEqual({ outcome: 'closed', status: null });
    });
});

describe('no decision over an application already decided; no hire over a held one', () => {
    const decidedOutcomes = ['withdrawn', 'closed', 'declined', 'accepted'] as const;
    const decisions = [ApplicationStatus.Hired, ApplicationStatus.Rejected, ApplicationStatus.Withdrawn, ApplicationStatus.OnHold] as const;
    for (const outcome of decidedOutcomes) {
        for (const status of decisions) {
            it(`${status} over ${outcome}: refused in words, nothing written, the Client keeps the Client role`, async () => {
                application(CASE, A.client, { outcome, status: 'Withdrawn', decided_by: U.worker, decided_at: '2026-10-02T00:00:00.000Z' });
                const before = writesSoFar();
                const r = await refusal(updateApplicationStatus(CASE, status, 'decided', U.owner, ORG));
                expect(r).toMatchObject({ httpStatus: 409, clientCode: 'CASE_DECIDED', message: CASE_WORDS.decided });
                expect(writesSoFar()).toBe(before);
                expect(file()).toEqual({ outcome, status: 'Withdrawn' });
                expect(R.promoted).toEqual([]);
                expect(clientRole()).toBe(ROLE.client);
                expect(W.db.tables.hr_onboarding_tracks).toEqual([]);
            });
        }
    }

    it('Hired over a held application: refused as the v16 accept refuses it, nobody promoted', async () => {
        application(CASE, A.client, { outcome: 'on_hold', status: 'On Hold' });
        const before = writesSoFar();
        const r = await refusal(updateApplicationStatus(CASE, ApplicationStatus.Hired, '', U.owner, ORG));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'APPLICATION_ON_HOLD', message: RECRUITMENT_WORDS.onHold });
        expect(writesSoFar()).toBe(before);
        expect(file()).toEqual({ outcome: 'on_hold', status: 'On Hold' });
        expect(R.promoted).toEqual([]);
        expect(clientRole()).toBe(ROLE.client);
    });

    it('a held application may still be declined from the file (the v16 decline takes one from hold)', async () => {
        application(CASE, A.client, { outcome: 'on_hold', status: 'On Hold' });
        await updateApplicationStatus(CASE, ApplicationStatus.Rejected, '', U.owner, ORG);
        expect(file()).toEqual({ outcome: 'declined', status: 'Rejected' });
    });

    it('a withdraw landing between the read and the hire: the hire answers changed, nothing written, nobody promoted', async () => {
        application(CASE, A.client, { status: 'Interviewing', stage_id: STAGE.chat });
        W.db.fail = (call) => {
            if (call.verb === 'update' && call.table === 'hr_applications') Object.assign(theCase(CASE), { outcome: 'withdrawn', status: 'Withdrawn' });
            return null;
        };
        const r = await refusal(updateApplicationStatus(CASE, ApplicationStatus.Hired, '', U.owner, ORG));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'CASE_CHANGED' });
        expect(file()).toEqual({ outcome: 'withdrawn', status: 'Withdrawn' });
        expect(R.promoted).toEqual([]);
        expect(clientRole()).toBe(ROLE.client);
    });

    it('a word that decides nothing is a compare-and-set on the outcome too: a decision made meanwhile is never written over', async () => {
        application(CASE, A.client, { status: 'Applied' });
        W.db.fail = (call) => {
            if (call.verb === 'update' && call.table === 'hr_applications') Object.assign(theCase(CASE), { outcome: 'declined', status: 'Rejected' });
            return null;
        };
        expect((await refusal(updateApplicationStatus(CASE, ApplicationStatus.Screening, '', U.owner, ORG))).clientCode).toBe('CASE_CHANGED');
        expect(file()).toEqual({ outcome: 'declined', status: 'Rejected' });
    });

    it('an open application is still hired from the file: accepted, Hired, the Client promoted', async () => {
        application(CASE, A.client, { status: 'Interviewing', stage_id: STAGE.chat });
        await updateApplicationStatus(CASE, ApplicationStatus.Hired, '', U.owner, ORG);
        expect(file()).toEqual({ outcome: 'accepted', status: 'Hired' });
        expect(R.promoted).toEqual([A.client]);
    });

    it('review MEDIUM: withdrawn, then the override sets an open word: the hire is refused and nobody is promoted', async () => {
        application(CASE, A.client, { status: 'Screening', stage_id: STAGE.read, referral_source: 'WEBSITE_APPLICATION' });
        await withdrawRequest(ORG, applicant, { caseId: CASE });
        await updateApplicationStatus(CASE, ApplicationStatus.Interviewing, 'System Override: Status reset to Interviewing', U.owner, ORG);
        expect(file()).toEqual({ outcome: 'withdrawn', status: 'Interviewing' });
        const r = await refusal(updateApplicationStatus(CASE, ApplicationStatus.Hired, 'Decision: Approve', U.owner, ORG));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'CASE_DECIDED' });
        expect(R.promoted).toEqual([]);
        expect(clientRole()).toBe(ROLE.client);
    });
});

describe("the staff list carries the card's outcome to the file", () => {
    it('an outcome the select read lands (null when open); a select without it lands none', async () => {
        const { toHydratedApplication } = await import('../lib/db/mappers');
        const row = { id: 'a', applicant_name: 'N', applicant_discord_id: 'd', rsi_handle: 'n', status: 'Interviewing', created_at: '2026-09-01T00:00:00Z' };
        type Row = Parameters<typeof toHydratedApplication>[0];
        expect(toHydratedApplication({ ...row, outcome: 'withdrawn' } as unknown as Row).outcome).toBe('withdrawn');
        expect(toHydratedApplication({ ...row, outcome: null } as unknown as Row).outcome).toBeNull();
        expect('outcome' in toHydratedApplication(row as unknown as Row)).toBe(false);
    });
});

describe("the file's hire spends the member cap only after checking it, before anything is written", () => {
    it('at the cap: refused in words with the numbers the cap dialog shows; nothing written, nobody promoted', async () => {
        application(CASE, A.client, { status: 'Interviewing', stage_id: STAGE.chat });
        R.cap = { allowed: false, currentCount: 50, limit: 50, tier: 'squadron', reason: 'tier_limit_reached' };
        const before = writesSoFar();
        const r = await refusal(updateApplicationStatus(CASE, ApplicationStatus.Hired, '', U.owner, ORG));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'HIRE_AT_CAP', message: RECRUITMENT_WORDS.atCap(50, 50) });
        expect((r.raw as { clientData?: unknown }).clientData).toMatchObject({ currentCount: 50, limit: 50, reason: 'tier_limit_reached', tier: 'squadron' });
        expect(writesSoFar()).toBe(before);
        expect(file()).toEqual({ outcome: null, status: 'Interviewing' });
        expect(R.promoted).toEqual([]);
        expect(clientRole()).toBe(ROLE.client);
    });

    it('a cap that cannot be read refuses in words; nothing written', async () => {
        application(CASE, A.client, { status: 'Interviewing', stage_id: STAGE.chat });
        R.capThrows = new Error('organizations unreadable');
        const before = writesSoFar();
        const r = await refusal(updateApplicationStatus(CASE, ApplicationStatus.Hired, '', U.owner, ORG));
        expect(r).toMatchObject({ httpStatus: 503, clientCode: 'HIRE_CAP_UNREADABLE', message: RECRUITMENT_WORDS.unreadable });
        expect(writesSoFar()).toBe(before);
        expect(R.promoted).toEqual([]);
    });

    it('a hire that promotes nobody (already a member) does not ask the cap', async () => {
        application(CASE, A.member, { status: 'Interviewing', stage_id: STAGE.chat });
        // The hirer sits above the member (a hire that opens a member's probation is an accepter's above them).
        W.db.tables.permissions.push({ id: 901, name: 'request:dispatch' });
        W.db.tables.role_permissions.push({ role_id: 80, permission_id: 901 });
        W.db.tables.users.find((u) => u.id === U.owner)!.role_id = 80;
        R.cap = { allowed: false, currentCount: 50, limit: 50, tier: 'squadron', reason: 'tier_limit_reached' };
        await updateApplicationStatus(CASE, ApplicationStatus.Hired, '', U.owner, ORG);
        expect(file()).toEqual({ outcome: 'accepted', status: 'Hired' });
        expect(R.promoted).toEqual([]);
    });
});

describe('a new application is filed with its first stage\'s word', () => {
    const newest = () => W.db.tables.hr_applications[W.db.tables.hr_applications.length - 1];
    it('apply, add an applicant and nominate each file Applied (the first stage is a review), never none', async () => {
        await applyToOrg(ORG, applicant, {});
        expect(newest()).toMatchObject({ linked_user_id: A.client, origin: 'self', status: 'Applied' });
        await addApplicant(ORG, owner, { name: 'Vex', rsiHandle: 'NewPilot', source: 'walk_in' });
        expect(newest()).toMatchObject({ rsi_handle: 'NewPilot', status: 'Applied' });
        await nominate(ORG, owner, { vacancyId: VAC.nomination, memberId: A.member });
        expect(newest()).toMatchObject({ source: 'nomination', status: 'Applied' });
    });

    it('a pipeline that opens on screening files Screening', async () => {
        const first = W.db.tables.hr_pipeline_stages.find((s) => s.id === STAGE.applied);
        if (first) first.stage_type = 'screening';
        await applyToOrg(ORG, applicant, {});
        expect(newest()).toMatchObject({ linked_user_id: A.client, status: 'Screening' });
    });
});
