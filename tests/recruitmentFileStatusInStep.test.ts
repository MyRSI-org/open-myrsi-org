// Recruitment's card acts wrote the card's outcome and stage but not the row's `status`, which the hr subset hands the
// application file (the page the case page sends accept, decline and interviews to). Resume read "Applied" on the list and
// "On Hold" on the file. Each act now writes the file's word in the same update as its own columns, so after every act the
// two agree, and a write that fails leaves both as they were.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/recruitmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/recruitmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/organizations', async (o) => (await import('./fixtures/recruitmentWorld')).mockOrganizations(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/recruitmentWorld')).mockUsers(await o()));
vi.mock('../lib/db/vacancies', async (o) => (await import('./fixtures/recruitmentWorld')).mockVacancies(await o()));

const { W, ORG, U, A, R, STAGE, resetRecruitment, application, theCase } = await import('./fixtures/recruitmentWorld');
const { refusal } = await import('./fixtures/peopleOpsCaseWorld');
const { moveStage, holdApplication, resumeApplication, declineApplication, acceptApplication, applicationFileStatus } = await import('../lib/db/hrRecruitment');

const CASE = '00000000-0000-4000-8000-000000000951';
const owner = { userId: U.owner, permissions: ['hr:recruiter'] };
/** The card and the application file's word, as the list and the hr subset read them off the one row. */
const both = () => { const r = theCase(CASE); return { outcome: r.outcome, stage: r.stage_id, status: r.status }; };

beforeEach(() => {
    resetRecruitment();
    application(CASE, A.client, { status: 'Applied' });
});

describe("each of Recruitment's card acts keeps the application file's status in step", () => {
    it('Move to next stage: each stage reads its word on the file (Screening, Interviewing, and Interviewing on decision)', async () => {
        await moveStage(ORG, owner, { caseId: CASE, toStageId: STAGE.read, baseStageId: STAGE.applied });
        expect(both()).toEqual({ outcome: null, stage: STAGE.read, status: 'Screening' });
        await moveStage(ORG, owner, { caseId: CASE, toStageId: STAGE.chat, baseStageId: STAGE.read });
        expect(both()).toEqual({ outcome: null, stage: STAGE.chat, status: 'Interviewing' });
        // The applicant reads this word on My applications: the decision stage is not an offer.
        await moveStage(ORG, owner, { caseId: CASE, toStageId: STAGE.decided, baseStageId: STAGE.chat });
        expect(both()).toEqual({ outcome: null, stage: STAGE.decided, status: 'Interviewing' });
        await moveStage(ORG, owner, { caseId: CASE, toStageId: STAGE.applied, baseStageId: STAGE.decided });
        expect(both()).toEqual({ outcome: null, stage: STAGE.applied, status: 'Applied' });
    });

    it('Hold: the file reads On Hold', async () => {
        await holdApplication(ORG, owner, { caseId: CASE });
        expect(both()).toEqual({ outcome: 'on_hold', stage: STAGE.applied, status: 'On Hold' });
    });

    it("Resume: the file leaves On Hold for the word of the stage the card goes back to (the look's repro)", async () => {
        await holdApplication(ORG, owner, { caseId: CASE });
        await resumeApplication(ORG, owner, { caseId: CASE });
        expect(both()).toEqual({ outcome: null, stage: STAGE.applied, status: 'Applied' });

        theCase(CASE).stage_id = STAGE.chat;
        await holdApplication(ORG, owner, { caseId: CASE });
        await resumeApplication(ORG, owner, { caseId: CASE });
        expect(both()).toEqual({ outcome: null, stage: STAGE.chat, status: 'Interviewing' });
    });

    it('Decline: the file reads Rejected, from an open stage and from on hold', async () => {
        await declineApplication(ORG, owner, { caseId: CASE, reason: 'Not yet' });
        expect(both()).toEqual({ outcome: 'declined', stage: STAGE.applied, status: 'Rejected' });

        resetRecruitment();
        application(CASE, A.client, { status: 'Applied' });
        await holdApplication(ORG, owner, { caseId: CASE });
        await declineApplication(ORG, owner, { caseId: CASE, reason: 'Not yet' });
        expect(both()).toEqual({ outcome: 'declined', stage: STAGE.applied, status: 'Rejected' });
    });

    it('Accept: the file reads Hired', async () => {
        await acceptApplication(ORG, owner, { caseId: CASE });
        expect(both()).toEqual({ outcome: 'accepted', stage: STAGE.applied, status: 'Hired' });
    });
});

describe('no open card tells its applicant they were offered anything', () => {
    it('every stage type, and no stage, reads a word that claims no offer', () => {
        const open = ['review', 'screening', 'conversation', 'trial', 'decision', 'unknown', null].map((t) => applicationFileStatus(null, t));
        expect(open).toEqual(['Applied', 'Screening', 'Interviewing', 'Interviewing', 'Interviewing', 'Applied', 'Applied']);
        expect(open).not.toContain('Offered');
    });
});

describe('a write that fails leaves both as they were', () => {
    it('a refused or failed write changes neither the card nor the file', async () => {
        W.db.fail = (call) => (call.verb === 'update' && call.table === 'hr_applications' ? { code: '08006', message: 'connection lost' } : null);
        await expect(resumeApplication(ORG, owner, { caseId: CASE })).rejects.toBeTruthy();
        await expect(holdApplication(ORG, owner, { caseId: CASE })).rejects.toThrow('holdApplication: 08006');
        await expect(moveStage(ORG, owner, { caseId: CASE, toStageId: STAGE.read, baseStageId: STAGE.applied })).rejects.toThrow('moveStage: 08006');
        expect(both()).toEqual({ outcome: null, stage: STAGE.applied, status: 'Applied' });
    });

    it('a resume whose stage cannot be read is refused before anything is written', async () => {
        await holdApplication(ORG, owner, { caseId: CASE });
        W.db.fail = (call) => (call.verb === 'select' && call.table === 'hr_pipeline_stages' ? { code: '08006', message: 'connection lost' } : null);
        await expect(resumeApplication(ORG, owner, { caseId: CASE })).rejects.toBeTruthy();
        expect(both()).toEqual({ outcome: 'on_hold', stage: STAGE.applied, status: 'On Hold' });
    });

    it('a resume over a pipeline changed meanwhile answers changed and writes nothing', async () => {
        await holdApplication(ORG, owner, { caseId: CASE });
        const read = W.db.fail;
        // The stage is taken out (ON DELETE SET NULL) between the read and the write.
        W.db.fail = (call) => {
            if (call.verb === 'update' && call.table === 'hr_applications') theCase(CASE).stage_id = null;
            return read(call);
        };
        expect(await refusal(resumeApplication(ORG, owner, { caseId: CASE }))).toMatchObject({ httpStatus: 409, clientCode: 'CASE_CHANGED' });
        expect(both()).toEqual({ outcome: 'on_hold', stage: null, status: 'On Hold' });
    });

    it('an accept whose promote fails puts the file back with the decision', async () => {
        R.promoteThrows = new Error('promote failed');
        await moveStage(ORG, owner, { caseId: CASE, toStageId: STAGE.chat, baseStageId: STAGE.applied });
        await expect(acceptApplication(ORG, owner, { caseId: CASE })).rejects.toThrow('promote failed');
        expect(both()).toEqual({ outcome: null, stage: STAGE.chat, status: 'Interviewing' });
    });
});
