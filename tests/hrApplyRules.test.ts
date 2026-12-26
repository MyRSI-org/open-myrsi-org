// Apply and the card's acts, run on the real writers over a row store. apply: one open application per opening (the general
// path its own); the openings model decides the paths; an opening by nomination takes no applications; a member's
// application is an Internal card; the sponsor named by exact handle under the org's mode, ONE answer for every miss,
// throttled; the door recorded; the score stored; throttled per applicant. the card: stage moves compare-and-set on the
// base stage, an internal card skips screening, an advance short of the bar writes the attributed line; hold and resume;
// the applicant withdraws their own, anyone else's is ONE 404; add_applicant (a recruiter's prospect; a member is refused)
// and nominate (a member put forward, unclaimed).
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

const { W, ORG, U, A, R, VAC, STAGE, resetRecruitment, application, theCase } = await import('./fixtures/recruitmentWorld');
const { refusal, writesSoFar, lines } = await import('./fixtures/peopleOpsCaseWorld');
const H = await import('../lib/db/hrRecruitment');
const { createHRApplication } = await import('../lib/db/hr');
const { hrSelfApplicationLimiter, hrSponsorLookupLimiter } = await import('../lib/authRateLimit');
const { CASE_WORDS } = await import('../lib/db/hrCases');

const client = { userId: A.client, permissions: [] as string[] };
const member = { userId: A.member, permissions: [] as string[] };
const owner = { userId: U.owner, permissions: ['hr:recruiter'] };
const made = () => W.db.tables.hr_applications.at(-1)!;
const settings = () => W.db.tables.hr_settings[0];
const CASE = '00000000-0000-4000-8000-000000001101';

beforeEach(() => {
    resetRecruitment();
    hrSelfApplicationLimiter._reset();
    hrSponsorLookupLimiter._reset();
});

describe('apply', () => {
    it('a member applies to an opening as an Internal card from the door `member`; the score is the one stored at filing', async () => {
        R.match = { match_met: 2, match_total: 3 };
        await H.applyToOrg(ORG, member, { vacancyId: VAC.internalOnly, statement: ' I fly medevac ' });
        expect(made()).toMatchObject({
            kind: 'application', internal: true, source: 'member', origin: 'self', vacancy_id: VAC.internalOnly,
            match_met: 2, match_total: 3, notes: 'I fly medevac', stage_id: STAGE.applied, sensitivity: 'routine',
        });
        expect(W.notices[0]).toMatchObject({ to: { permission: 'hr:recruiter' }, signal: 'audience', signalAudience: { permission: 'hr:recruiter' } });
        expect(JSON.stringify(W.notices[0])).not.toContain('medevac');
    });

    it('one open application per opening, the general path its own; a decided one does not count', async () => {
        await H.applyToOrg(ORG, client, { vacancyId: VAC.open });
        expect(await refusal(H.applyToOrg(ORG, client, { vacancyId: VAC.open }))).toMatchObject({ httpStatus: 409, clientCode: 'APPLICATION_OPEN' });
        await H.applyToOrg(ORG, client, {});
        expect(await refusal(H.applyToOrg(ORG, client, {}))).toMatchObject({ httpStatus: 409, clientCode: 'APPLICATION_OPEN' });
        made().outcome = 'withdrawn';
        await expect(H.applyToOrg(ORG, client, {})).resolves.toBeDefined();
    });

    it('the openings model decides the paths; a nomination opening takes none; a member has no general path', async () => {
        settings().openings_model = 'named';
        expect(await refusal(H.applyToOrg(ORG, client, {}))).toMatchObject({ httpStatus: 400, message: H.RECRUITMENT_WORDS.namedOnly });
        settings().openings_model = 'general';
        expect(await refusal(H.applyToOrg(ORG, client, { vacancyId: VAC.open }))).toMatchObject({ httpStatus: 400, message: H.RECRUITMENT_WORDS.generalOnly });
        settings().openings_model = 'named_and_general';
        expect(await refusal(H.applyToOrg(ORG, member, { vacancyId: VAC.nomination }))).toMatchObject({ httpStatus: 409, message: H.RECRUITMENT_WORDS.nominationOnly });
        expect(await refusal(H.applyToOrg(ORG, member, {}))).toMatchObject({ httpStatus: 409, message: H.RECRUITMENT_WORDS.alreadyMember });
    });

    // The writer was wider than the read. A member's apply took a vacancy whose position is advertised nowhere, which
    // people_openings never shows them.
    it('only an opening the applicant reads: one advertised nowhere is gone to all; a legacy one (no position) is a member\'s', async () => {
        const HIDDEN = '00000000-0000-4000-8000-000000000391';
        const LEGACY = '00000000-0000-4000-8000-000000000392';
        W.db.tables.personnel_positions.push({ id: 409, organization_id: ORG, name: 'Quiet desk', advertise: 'none' });
        const opening = { organization_id: ORG, title: 'An opening', status: 'Open', mode: 'open', closes_at: null };
        W.db.tables.hr_job_postings.push({ id: HIDDEN, ...opening, position_id: 409 }, { id: LEGACY, ...opening, position_id: null });
        expect(await refusal(H.applyToOrg(ORG, member, { vacancyId: HIDDEN }))).toMatchObject({ httpStatus: 404, clientCode: 'OPENING_GONE' });
        expect(await refusal(H.applyToOrg(ORG, client, { vacancyId: HIDDEN }))).toMatchObject({ httpStatus: 404, clientCode: 'OPENING_GONE' });
        expect(await refusal(H.applyToOrg(ORG, client, { vacancyId: LEGACY }))).toMatchObject({ httpStatus: 404, clientCode: 'OPENING_GONE' });
        await H.applyToOrg(ORG, member, { vacancyId: LEGACY });
        expect(made()).toMatchObject({ vacancy_id: LEGACY, internal: true });
    });

    it('the door a self filer names is recorded; one they may not name is refused', async () => {
        await H.applyToOrg(ORG, client, { source: 'public_page' });
        expect(made().source).toBe('public_page');
        expect(await refusal(H.applyToOrg(ORG, { userId: A.client2, permissions: [] }, { source: 'walk_in' }))).toMatchObject({ httpStatus: 400 });
    });

    it('a self filer is throttled (five an hour), and a refusal before the write spends nothing', async () => {
        for (let i = 0; i < 5; i++) {
            await H.applyToOrg(ORG, client, {});
            made().outcome = 'withdrawn';
        }
        const before = writesSoFar();
        expect(await refusal(H.applyToOrg(ORG, client, {}))).toMatchObject({ httpStatus: 429, message: H.RECRUITMENT_WORDS.throttled });
        expect(writesSoFar()).toBe(before);
        hrSelfApplicationLimiter._reset();
        await H.applyToOrg(ORG, client, {});
        for (let i = 0; i < 6; i++) await refusal(H.applyToOrg(ORG, client, {}));
        made().outcome = 'withdrawn';
        await expect(H.applyToOrg(ORG, client, {})).resolves.toBeDefined();
    });
});

describe('the sponsor', () => {
    it('referral: the member named by exact handle (case aside) is recorded and told, nothing asked of them', async () => {
        settings().sponsorship_mode = 'referral';
        await H.applyToOrg(ORG, client, { sponsorHandle: ` HANDLE${U.worker} ` });
        expect(made()).toMatchObject({ sponsor_user_id: U.worker, sponsorship: 'referred' });
        expect(W.notices).toContainEqual(expect.objectContaining({ to: { users: [U.worker] }, kind: 'fyi', signal: 'none', push: false, title: H.APPLICANT_NOTICE_WORDS.referred.title }));
    });

    it('not required: a handle sent is ignored; required: a handle is needed and the sponsorship is asked', async () => {
        await H.applyToOrg(ORG, client, { sponsorHandle: `handle${U.worker}` });
        expect(made()).toMatchObject({ sponsor_user_id: null, sponsorship: 'none' });
        made().outcome = 'withdrawn';
        settings().sponsorship_mode = 'required';
        expect(await refusal(H.applyToOrg(ORG, client, {}))).toMatchObject({ httpStatus: 400, message: H.RECRUITMENT_WORDS.sponsorRequired });
        await H.applyToOrg(ORG, client, { sponsorHandle: `handle${U.worker}` });
        expect(made()).toMatchObject({ sponsor_user_id: U.worker, sponsorship: 'asked' });
    });

    it('ONE answer for every miss: no such handle, a Client, someone who left, the applicant themselves, a malformed one', async () => {
        settings().sponsorship_mode = 'recommended';
        const answers = await Promise.all(['nobody-here', `handle${A.client2}`, `handle${A.departed}`, `handle${A.client}`, 'bad handle!'].map(async (h) =>
            refusal(H.applyToOrg(ORG, client, { sponsorHandle: h }))));
        for (const a of answers) expect({ status: a.httpStatus, code: a.clientCode, message: a.message }).toEqual({ status: 404, code: 'SPONSOR_UNKNOWN', message: H.RECRUITMENT_WORDS.sponsorUnknown });
    });

    it('the look-ups are throttled per applicant (ten an hour)', async () => {
        settings().sponsorship_mode = 'recommended';
        for (let i = 0; i < 10; i++) await refusal(H.applyToOrg(ORG, client, { sponsorHandle: `nobody${i}` }));
        expect(await refusal(H.applyToOrg(ORG, client, { sponsorHandle: `handle${U.worker}` }))).toMatchObject({ httpStatus: 429, clientCode: 'SPONSOR_THROTTLED' });
    });
});

describe('the card\'s acts', () => {
    beforeEach(() => { application(CASE, A.client, { match_met: 1, match_total: 3 }); });

    it('a move is a compare-and-set on the base stage: a stale base is refused, nothing written', async () => {
        const before = writesSoFar();
        expect(await refusal(H.moveStage(ORG, owner, { caseId: CASE, toStageId: STAGE.chat, baseStageId: STAGE.read }))).toMatchObject({ httpStatus: 409, message: CASE_WORDS.changed });
        expect(await refusal(H.moveStage(ORG, owner, { caseId: CASE, toStageId: STAGE.chat }))).toMatchObject({ httpStatus: 400 });
        expect(writesSoFar()).toBe(before);
        W.db.after = (call) => { if (call.table === 'hr_applications' && call.verb === 'select') theCase(CASE).stage_id = STAGE.read; };
        expect(await refusal(H.moveStage(ORG, owner, { caseId: CASE, toStageId: STAGE.chat, baseStageId: STAGE.applied }))).toMatchObject({ httpStatus: 409 });
        expect(theCase(CASE).stage_id).toBe(STAGE.read);
    });

    it('an advance short of the bar is allowed and its line says who advanced them past it; a move back is plain', async () => {
        await H.moveStage(ORG, owner, { caseId: CASE, toStageId: STAGE.chat, baseStageId: STAGE.applied });
        expect(theCase(CASE)).toMatchObject({ stage_id: STAGE.chat });
        expect(lines(CASE).at(-1)).toMatchObject({ action_type: 'stage_past_shortfall', user_id: U.owner, message: "Moved to Chat by Member 10, short of the opening's bar: meets 1 of 3." });
        await H.moveStage(ORG, owner, { caseId: CASE, toStageId: STAGE.read, baseStageId: STAGE.chat });
        expect(lines(CASE).at(-1)).toMatchObject({ action_type: 'stage', message: 'Moved to Read by Member 10.' });
        expect(W.notices.at(-1)).toMatchObject({ to: { users: [A.client] }, signal: 'none', push: false, link: 'account' });
    });

    it('an internal card skips screening', async () => {
        theCase(CASE).internal = true;
        expect(await refusal(H.moveStage(ORG, owner, { caseId: CASE, toStageId: STAGE.read, baseStageId: STAGE.applied }))).toMatchObject({ httpStatus: 409, message: H.RECRUITMENT_WORDS.internalScreening });
    });

    it('hold and resume: a held card moves nowhere and is decided from hold only by decline', async () => {
        await H.holdApplication(ORG, owner, { caseId: CASE, reason: 'Away a month' });
        expect(theCase(CASE)).toMatchObject({ outcome: 'on_hold', outcome_reason: 'Away a month' });
        expect(await refusal(H.moveStage(ORG, owner, { caseId: CASE, toStageId: STAGE.chat, baseStageId: STAGE.applied }))).toMatchObject({ message: H.RECRUITMENT_WORDS.onHold });
        expect(await refusal(H.acceptApplication(ORG, owner, { caseId: CASE }))).toMatchObject({ message: H.RECRUITMENT_WORDS.onHold });
        await H.resumeApplication(ORG, owner, { caseId: CASE });
        expect(theCase(CASE)).toMatchObject({ outcome: null, outcome_reason: null });
        expect(await refusal(H.resumeApplication(ORG, owner, { caseId: CASE }))).toMatchObject({ message: H.RECRUITMENT_WORDS.notOnHold });
    });

    it('the applicant cannot act on their own card, and withdraws it at any stage; anyone else\'s is ONE 404', async () => {
        expect(await refusal(H.moveStage(ORG, { userId: A.client, permissions: ['hr:recruiter'] }, { caseId: CASE, toStageId: STAGE.chat, baseStageId: STAGE.applied }))).toMatchObject({ httpStatus: 404 });
        expect(await refusal(H.withdrawRequest(ORG, member, { caseId: CASE }))).toMatchObject({ httpStatus: 404, message: CASE_WORDS.notFound });
        await H.withdrawRequest(ORG, client, { caseId: CASE });
        expect(theCase(CASE)).toMatchObject({ outcome: 'withdrawn', decided_by: A.client });
        expect(W.resolves.map((r) => r.source)).toContain(H.SPONSOR_ASK_SOURCE);
    });
});

describe('a recruiter adds and nominates', () => {
    it('add_applicant files a prospect owned by the recruiter, linked by exact handle when they have an account; a member is refused', async () => {
        await H.addApplicant(ORG, owner, { name: 'Vex', rsiHandle: 'NewPilot', source: 'walk_in' });
        expect(made()).toMatchObject({ origin: 'staff', source: 'walk_in', assigned_recruiter_id: U.owner, linked_user_id: null, rsi_handle: 'NewPilot' });
        await H.addApplicant(ORG, owner, { name: 'C', rsiHandle: `handle${A.client2}`, source: 'discord' });
        expect(made()).toMatchObject({ linked_user_id: A.client2 });
        // The typed name is stored as it reads; one nobody could see is no name.
        await H.addApplicant(ORG, owner, { name: ` Ve${String.fromCodePoint(0x202E, 0x200B)}x `, rsiHandle: 'OtherPilot', source: 'walk_in' });
        expect(made()).toMatchObject({ applicant_name: 'Vex' });
        expect(await refusal(H.addApplicant(ORG, owner, { name: String.fromCodePoint(0x200B, 0x2060), rsiHandle: 'ThirdPilot', source: 'walk_in' })))
            .toMatchObject({ httpStatus: 400, message: H.RECRUITMENT_WORDS.applicantName });
        expect(await refusal(H.addApplicant(ORG, owner, { name: 'M', rsiHandle: `handle${A.member}`, source: 'discord' }))).toMatchObject({ httpStatus: 409, message: H.RECRUITMENT_WORDS.isMember });
        expect(await refusal(H.addApplicant(ORG, owner, { name: 'X', rsiHandle: 'NewPilot', source: 'nomination' }))).toMatchObject({ httpStatus: 400 });
    });

    it('add_applicant keeps a Discord id only when it is one: a typo or a member number is refused in words and writes nothing', async () => {
        for (const discordId of ['12345', '1234567890123456', '123456789012345678901', '12345678901234567x', 123456789012345]) {
            const before = writesSoFar();
            expect(await refusal(H.addApplicant(ORG, owner, { name: 'Vex', rsiHandle: 'NewPilot', source: 'discord', discordId })), String(discordId))
                .toMatchObject({ httpStatus: 400, message: 'A Discord id is 17 to 20 digits.' });
            expect(writesSoFar(), String(discordId)).toBe(before);
        }
        await H.addApplicant(ORG, owner, { name: 'Vex', rsiHandle: 'NewPilot', source: 'discord', discordId: ' 123456789012345678 ' });
        expect(made()).toMatchObject({ rsi_handle: 'NewPilot', applicant_discord_id: '123456789012345678' });
        // None given files as before.
        for (const [i, discordId] of [undefined, null, '', '  '].entries()) {
            await H.addApplicant(ORG, owner, { name: 'Vex', rsiHandle: `Pilot${i}`, source: 'walk_in', discordId });
            expect(made()).toMatchObject({ rsi_handle: `Pilot${i}`, applicant_discord_id: '' });
        }
    });

    it('an ad hoc interview (hr:create_application) files a typed name as add_applicant does: as it reads, refused when nobody could see it, the handle when none was typed', async () => {
        const adHoc = (name: unknown, rsiHandle: string) => createHRApplication({
            name, rsiHandle, referral: 'Ad-hoc Interview', notes: 'n', userId: U.owner, user: { id: U.owner, rsiHandle: 'owner', permissions: ['hr:recruiter'] },
        } as never, ORG);
        await adHoc(` ${String.fromCodePoint(0x202E)}Mag${String.fromCodePoint(0x200B, 0x2065)}pie${String.fromCodePoint(0x0007)} `, 'NobodyHere');
        expect(made()).toMatchObject({ applicant_name: 'Magpie', rsi_handle: 'NobodyHere', origin: 'staff' });
        const filed = W.db.tables.hr_applications.length;
        for (const bad of [String.fromCodePoint(0x200B, 0x2060), String.fromCodePoint(0xFFF0), 'x'.repeat(101), { a: 1 }, 7]) {
            expect(await refusal(adHoc(bad, 'NobodyElse'))).toMatchObject({ httpStatus: 400, message: H.RECRUITMENT_WORDS.applicantName });
        }
        expect(W.db.tables.hr_applications).toHaveLength(filed);
        for (const none of ['', '   ', undefined, null]) {
            await adHoc(none, 'WalkInPilot');
            expect(made()).toMatchObject({ applicant_name: 'WalkInPilot' });
        }
        // An account's handle: the name on their own row, whatever was typed.
        await adHoc(String.fromCodePoint(0x200B), `handle${A.client2}`);
        expect(made()).toMatchObject({ linked_user_id: A.client2 });
        expect(made().applicant_name).toBe(W.db.tables.users.find((u) => u.id === A.client2)!.name);
    });

    it('nominate puts a live member forward as an Internal card from `nomination`, unclaimed; a Client or the nominator is refused', async () => {
        await H.nominate(ORG, owner, { vacancyId: VAC.nomination, memberId: A.member });
        expect(made()).toMatchObject({ internal: true, source: 'nomination', origin: 'staff', linked_user_id: A.member });
        expect(made().assigned_recruiter_id ?? null).toBeNull();
        expect(await refusal(H.nominate(ORG, owner, { vacancyId: VAC.open, memberId: A.client }))).toMatchObject({ httpStatus: 409, message: H.RECRUITMENT_WORDS.notMember });
        expect(await refusal(H.nominate(ORG, owner, { vacancyId: VAC.open, memberId: U.owner }))).toMatchObject({ httpStatus: 400 });
        expect(await refusal(H.nominate(ORG, { userId: A.member, permissions: [] }, { vacancyId: VAC.open, memberId: U.worker }))).toMatchObject({ httpStatus: 403 });
    });
});

// A handle is one LIVE member's, so a member who left and came back on a new account shares it with their departed row.
// The by-handle lookups (memberByRsiHandle) take the live one; only two live members are ambiguous; a departed row alone
// answers as before (a sponsor who left is the one 404; a departed Client is linked by add_applicant).
describe('a handle a departed row shares with a live member', () => {
    const user = (id: number) => W.db.tables.users.find((u) => u.id === id)!;

    it('the sponsor named is the live member, not the departed row beside them', async () => {
        settings().sponsorship_mode = 'referral';
        user(A.departed).rsi_handle = `HANDLE${U.worker}`;
        await H.applyToOrg(ORG, client, { sponsorHandle: `handle${U.worker}` });
        expect(made()).toMatchObject({ sponsor_user_id: U.worker, sponsorship: 'referred' });
    });

    it('add_applicant links the live Client, not the departed row beside them', async () => {
        user(A.departed).rsi_handle = `handle${A.client2}`;
        await H.addApplicant(ORG, owner, { name: 'C', rsiHandle: `HANDLE${A.client2}`, source: 'discord' });
        expect(made()).toMatchObject({ linked_user_id: A.client2 });
    });

    it('two live members are ambiguous: add_applicant refuses in words that ask nobody to change a handle; the sponsor is the one 404', async () => {
        user(A.client).rsi_handle = `handle${A.client2}`;
        const before = writesSoFar();
        const r = await refusal(H.addApplicant(ORG, owner, { name: 'C', rsiHandle: `handle${A.client2}`, source: 'discord' }));
        expect(r).toMatchObject({ httpStatus: 409, message: H.RECRUITMENT_WORDS.handleTaken });
        expect(H.RECRUITMENT_WORDS.handleTaken).not.toMatch(/change/i);
        expect(writesSoFar()).toBe(before);
        settings().sponsorship_mode = 'recommended';
        expect(await refusal(H.applyToOrg(ORG, client, { sponsorHandle: `handle${A.client2}` })))
            .toMatchObject({ httpStatus: 404, message: H.RECRUITMENT_WORDS.sponsorUnknown });
    });

    it('a departed row alone answers as before: add_applicant links that departed Client', async () => {
        await H.addApplicant(ORG, owner, { name: 'D', rsiHandle: `handle${A.departed}`, source: 'discord' });
        expect(made()).toMatchObject({ linked_user_id: A.departed });
    });
});
