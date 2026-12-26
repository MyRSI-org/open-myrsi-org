// The server half of tests/clientApplyModuleGate.test.tsx. A Client's application is behind the People Ops switch on EVERY wire: hr:apply (the dispatcher's hr: gate, and the writer again) and the v15 hr:create_application.
// And a Client's filing writes an APPLICATION only: the v15 referral never makes it a conduct, transfer or vetting case; a self filer asking for a conduct case is refused before anything is written.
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

const { W, ORG, A, R, VAC, STAGE, resetRecruitment } = await import('./fixtures/recruitmentWorld');
const { refusal, writesSoFar } = await import('./fixtures/peopleOpsCaseWorld');
const { applyToOrg, RECRUITMENT_WORDS } = await import('../lib/db/hrRecruitment');
const { createHRApplication, SELF_CONDUCT_REFUSED_WORDS } = await import('../lib/db/hr');
const { hrSelfApplicationLimiter } = await import('../lib/authRateLimit');

const client = { userId: A.client, permissions: [] as string[] };
const v15Client = (referral: string) => ({
    name: 'Me', rsiHandle: `handle${A.client}`, referral, notes: 'hello', userId: A.client,
    user: { id: A.client, rsiHandle: `handle${A.client}`, permissions: ['user:manage:self'] },
});
const made = () => W.db.tables.hr_applications.at(-1)!;

beforeEach(() => {
    resetRecruitment();
    hrSelfApplicationLimiter._reset();
});

describe('People Ops off refuses a Client\'s application on every wire', () => {
    it('hr:apply\'s writer refuses in words, nothing written', async () => {
        R.hrOn = false;
        const before = writesSoFar();
        expect(await refusal(applyToOrg(ORG, client, {}))).toMatchObject({ httpStatus: 403, clientCode: 'PEOPLE_OPS_OFF', message: RECRUITMENT_WORDS.moduleOff });
        expect(writesSoFar()).toBe(before);
    });

    it('the v15 wire (createHRApplication) refuses a Client too, nothing written', async () => {
        R.hrOn = false;
        const n = W.db.tables.hr_applications.length;
        expect(await refusal(createHRApplication(v15Client('WEBSITE_APPLICATION') as never, ORG))).toMatchObject({ httpStatus: 403, clientCode: 'PEOPLE_OPS_OFF' });
        expect(W.db.tables.hr_applications).toHaveLength(n);
    });

    it('with People Ops on, both wires file the Client\'s application on the first stage', async () => {
        await applyToOrg(ORG, client, {});
        expect(made()).toMatchObject({ kind: 'application', internal: false, origin: 'self', linked_user_id: A.client, stage_id: STAGE.applied });
        await createHRApplication(v15Client('WEBSITE_APPLICATION') as never, ORG);
        expect(made()).toMatchObject({ kind: 'application', origin: 'self', stage_id: STAGE.applied, referral_source: 'WEBSITE_APPLICATION' });
    });
});

describe('a Client\'s filing writes an application, nothing else', () => {
    it('a self filer asking for a conduct case is refused before anything is written', async () => {
        const n = W.db.tables.hr_applications.length;
        const before = writesSoFar();
        expect(await refusal(createHRApplication(v15Client('INTERNAL_CASE') as never, ORG))).toMatchObject({ httpStatus: 403, message: SELF_CONDUCT_REFUSED_WORDS });
        expect(W.db.tables.hr_applications).toHaveLength(n);
        expect(writesSoFar()).toBe(before);
    });

    it.each(['SECURITY_VETTING', 'INTERNAL_TRANSFER'])('a Client\'s %s filing is written as an application', async (referral) => {
        await createHRApplication(v15Client(referral) as never, ORG);
        expect(made()).toMatchObject({ kind: 'application', internal: false, ladder_stage: null, subject_user_id: null, referral_source: 'WEBSITE_APPLICATION' });
    });

    it('a Client reaches only an externally advertised opening: an internal one is the same answer as none', async () => {
        const internalOnly = await refusal(applyToOrg(ORG, client, { vacancyId: VAC.internalOnly }));
        const missing = await refusal(applyToOrg(ORG, client, { vacancyId: VAC.closed }));
        expect(internalOnly).toMatchObject({ httpStatus: 404, message: RECRUITMENT_WORDS.openingGone });
        expect(missing).toMatchObject({ httpStatus: 404, message: RECRUITMENT_WORDS.openingGone });
        await applyToOrg(ORG, client, { vacancyId: VAC.open });
        expect(made()).toMatchObject({ vacancy_id: VAC.open, internal: false });
    });
});
