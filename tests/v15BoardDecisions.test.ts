// (1) The mounted v15 board decides through hr:update_app_status; a decision already made stands. (2) An internal move
// accepted for someone who has since left or moved to the Client role is refused in words and moves nobody (never a rejoin).
// (3) The v15 delete closes the case's owed rows (the sponsor's ask too) before the case is gone.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/recruitmentWorld')).mockCommon(await o()));
const fault = vi.hoisted(() => ({ resolve: false }));
vi.mock('../lib/db/notifications', async () => {
    const m = (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications();
    // A resolve that fails as the real one does (handleSupabaseError throws), when a test says so.
    return {
        ...m,
        resolveNotifications: async (input: Record<string, unknown>) => {
            if (fault.resolve) throw new Error('Failed to resolve notifications');
            return m.resolveNotifications(input);
        },
    };
});
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/recruitmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/organizations', async (o) => (await import('./fixtures/recruitmentWorld')).mockOrganizations(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/recruitmentWorld')).mockUsers(await o()));
vi.mock('../lib/db/vacancies', async (o) => (await import('./fixtures/recruitmentWorld')).mockVacancies(await o()));

const { W, ORG, U, ROLE, A, R, resetRecruitment, application, theCase } = await import('./fixtures/recruitmentWorld');
const { refusal, writesSoFar } = await import('./fixtures/peopleOpsCaseWorld');
const { acceptApplication, applyToOrg, readMyApplication, SPONSOR_ASK_SOURCE } = await import('../lib/db/hrRecruitment');
const { CASE_REFERRAL_SOURCE, CASE_RESPONSE_SOURCE } = await import('../lib/db/hrCases');
const { INTERNAL_NOT_MEMBER_WORDS } = await import('../lib/db/hirePromote');
const { ONBOARDING_WORDS } = await import('../lib/db/hrOnboarding');
const { updateApplicationStatus, deleteHRApplication } = await import('../lib/db/hr');
const { ApplicationStatus } = await import('../types');
const { hrSelfApplicationLimiter } = await import('../lib/authRateLimit');

const CASE = '00000000-0000-4000-8000-000000000778';
const client = { userId: A.client, permissions: [] as string[] };
const recruiter = { userId: U.owner, permissions: ['hr:recruiter'] };

beforeEach(() => {
    resetRecruitment();
    hrSelfApplicationLimiter._reset();
    fault.resolve = false;
});

describe('the v15 board writes the outcome', () => {
    it('Rejected: declined, by whom and when; the card reads Declined with no queue place; the owed work closes', async () => {
        application(CASE, A.client);
        await updateApplicationStatus(CASE, ApplicationStatus.Rejected, 'not a fit', U.owner, ORG);
        expect(theCase(CASE)).toMatchObject({ status: 'Rejected', outcome: 'declined', decided_by: U.owner, outcome_shown: null, reapply_after: null });
        expect(theCase(CASE).decided_at).toEqual(expect.any(String));
        const mine = await readMyApplication(ORG, A.client);
        expect(mine).toMatchObject({ status: 'Declined', queuePlace: null });
        expect(W.resolves.filter((x) => x.sourceId === CASE).map((x) => x.source)).toEqual(expect.arrayContaining([SPONSOR_ASK_SOURCE]));
    });

    it('Rejected starts the org\'s cooldown, so applying again is refused with the date, never as "already open"', async () => {
        W.db.tables.hr_settings[0].decline_cooldown_days = 14;
        application(CASE, A.client);
        await updateApplicationStatus(CASE, ApplicationStatus.Rejected, '', U.owner, ORG);
        expect(theCase(CASE).reapply_after).toEqual(expect.any(String));
        expect((await refusal(applyToOrg(ORG, client, {}))).clientCode).toBe('APPLY_COOLDOWN');
    });

    it('with no cooldown the rejected Client may apply again at once (the card is no longer open)', async () => {
        application(CASE, A.client);
        await updateApplicationStatus(CASE, ApplicationStatus.Rejected, '', U.owner, ORG);
        await expect(applyToOrg(ORG, client, {})).resolves.toMatchObject({ caseId: expect.any(String) });
    });

    it('Withdrawn is withdrawn; On Hold holds and a status off hold clears it; a stage word writes no outcome', async () => {
        application(CASE, A.client);
        await updateApplicationStatus(CASE, ApplicationStatus.Screening, '', U.owner, ORG);
        expect(theCase(CASE).outcome).toBeNull();
        await updateApplicationStatus(CASE, ApplicationStatus.OnHold, '', U.owner, ORG);
        expect(theCase(CASE).outcome).toBe('on_hold');
        expect((await readMyApplication(ORG, A.client))?.status).toBe('On hold');
        await updateApplicationStatus(CASE, ApplicationStatus.Interviewing, '', U.owner, ORG);
        expect(theCase(CASE).outcome).toBeNull();
        await updateApplicationStatus(CASE, ApplicationStatus.Withdrawn, '', U.owner, ORG);
        expect(theCase(CASE)).toMatchObject({ outcome: 'withdrawn', decided_by: U.owner });
        expect((await readMyApplication(ORG, A.client))?.status).toBe('Withdrawn');
    });

    it('a decision already made stands: another decision over it is refused in words, neither word written', async () => {
        application(CASE, A.client, { outcome: 'declined', status: 'Rejected', decided_by: U.worker, decided_at: '2026-10-02T00:00:00.000Z' });
        expect((await refusal(updateApplicationStatus(CASE, ApplicationStatus.Withdrawn, '', U.owner, ORG))).clientCode).toBe('CASE_DECIDED');
        expect(theCase(CASE)).toMatchObject({ status: 'Rejected', outcome: 'declined', decided_by: U.worker });
    });

    it('another kind of case keeps v15\'s status-only write', async () => {
        application(CASE, A.client, { kind: 'vetting' });
        await updateApplicationStatus(CASE, ApplicationStatus.Rejected, '', U.owner, ORG);
        expect(theCase(CASE)).toMatchObject({ status: 'Rejected', outcome: null });
    });
});

// ProbationTab (which read users.probation_end) is gone, and the Onboarding page reads tracks only, so the board's hire
// must open the same "accepted, not started" track the accept opens, or the member is in probation nowhere.
describe('the v15 board\'s Hired opens the onboarding track', () => {
    it('a Client hired on the board: promoted, and the track is open "accepted, not started" on this case', async () => {
        application(CASE, A.client);
        await updateApplicationStatus(CASE, ApplicationStatus.Hired, '', U.owner, ORG);
        expect(theCase(CASE).outcome).toBe('accepted');
        expect(R.promoted).toEqual([A.client]);
        expect(W.db.tables.hr_onboarding_tracks).toEqual([expect.objectContaining({ user_id: A.client, case_id: CASE })]);
        expect(W.db.tables.hr_onboarding_tracks[0].started_at ?? null).toBeNull();
    });

    // left-portal review (owner-money MEDIUM): the decision is written, so a failed resolve after it fails nothing that follows.
    it('a Client hired while the owed-work resolve fails: the hire answers, promoted, and the track is open', async () => {
        fault.resolve = true;
        application(CASE, A.client);
        await updateApplicationStatus(CASE, ApplicationStatus.Hired, '', U.owner, ORG);
        expect(theCase(CASE).outcome).toBe('accepted');
        expect(R.promoted).toEqual([A.client]);
        expect(W.db.tables.hr_onboarding_tracks).toEqual([expect.objectContaining({ user_id: A.client, case_id: CASE })]);
    });

    it('Probation has one source, the track: v15\'s hrConfig.probationDays stamps nothing on the member', async () => {
        const tables = W.db.tables as Record<string, Array<Record<string, unknown>>>;
        (tables.settings ??= []).push({ key: 'hrConfig', organization_id: ORG, value: { probationDays: 30 } });
        application(CASE, A.client);
        await updateApplicationStatus(CASE, ApplicationStatus.Hired, '', U.owner, ORG);
        expect(W.db.tables.hr_onboarding_tracks).toEqual([expect.objectContaining({ user_id: A.client, case_id: CASE })]);
        const hired = W.db.tables.users.find((u) => u.id === A.client) as Record<string, unknown> | undefined;
        expect(hired?.probation_start ?? null).toBeNull();
        expect(hired?.probation_end ?? null).toBeNull();
    });

    it('a second Hired on the decided card is refused and opens no second track (the decision already stands)', async () => {
        application(CASE, A.client);
        await updateApplicationStatus(CASE, ApplicationStatus.Hired, '', U.owner, ORG);
        expect((await refusal(updateApplicationStatus(CASE, ApplicationStatus.Hired, '', U.owner, ORG))).clientCode).toBe('CASE_DECIDED');
        expect(W.db.tables.hr_onboarding_tracks).toHaveLength(1);
    });

    it('an internal move hired on the board opens no track (the member is not joining)', async () => {
        application(CASE, A.member, { internal: true, vacancy_id: null });
        await updateApplicationStatus(CASE, ApplicationStatus.Hired, '', U.owner, ORG);
        expect(W.db.tables.hr_onboarding_tracks).toEqual([]);
    });

    // pops-1206 review: Hired on a member already here (no promote) opens their probation, so it is the hirer's only when
    // they sit above that member, as hr:open_track and the v16 accept judge it.
    it('a member already here hired by a hirer at or below them: refused in words before anything is written; above them opens', async () => {
        application(CASE, A.member);
        const before = writesSoFar();
        for (const who of [A.weakHirer, U.owner]) {
            const r = await refusal(updateApplicationStatus(CASE, ApplicationStatus.Hired, '', who, ORG));
            expect(r).toMatchObject({ httpStatus: 403, clientCode: 'ONBOARDING_TIER', message: ONBOARDING_WORDS.atOrAbove });
        }
        expect(writesSoFar()).toBe(before);
        expect(theCase(CASE).outcome).toBeNull();
        expect(W.db.tables.hr_onboarding_tracks).toEqual([]);
        W.db.tables.permissions.push({ id: 901, name: 'request:dispatch' });
        W.db.tables.role_permissions.push({ role_id: 80, permission_id: 901 });
        W.db.tables.users.find((u) => u.id === U.owner)!.role_id = 80;
        await updateApplicationStatus(CASE, ApplicationStatus.Hired, '', U.owner, ORG);
        expect(theCase(CASE).outcome).toBe('accepted');
        expect(W.db.tables.hr_onboarding_tracks).toEqual([expect.objectContaining({ user_id: A.member, case_id: CASE })]);
    });

    it('a hire whose promote is refused opens nothing', async () => {
        application(CASE, A.client);
        await refusal(updateApplicationStatus(CASE, ApplicationStatus.Hired, '', A.officeHirer, ORG));
        expect(W.db.tables.hr_onboarding_tracks).toEqual([]);
    });
});

describe('an internal move of someone who is no longer a member', () => {
    for (const [label, who] of [['departed', A.departed], ['demoted to Client', A.client2]] as const) {
        it(`${label}: refused in words, nothing written, nobody promoted or rejoined`, async () => {
            application(CASE, who, { internal: true, vacancy_id: null });
            const before = writesSoFar();
            const r = await refusal(acceptApplication(ORG, recruiter, { caseId: CASE }));
            expect(r).toMatchObject({ httpStatus: 409, clientCode: 'INTERNAL_NOT_MEMBER', message: INTERNAL_NOT_MEMBER_WORDS });
            expect(writesSoFar()).toBe(before);
            expect(theCase(CASE).outcome).toBeNull();
            expect(R.promoted).toEqual([]);
            expect(W.db.tables.users.find((u) => u.id === who)?.role_id).toBe(ROLE.client);
        });
    }

    it('the v15 Hired on such a card is refused the same way', async () => {
        application(CASE, A.departed, { internal: true, vacancy_id: null });
        expect((await refusal(updateApplicationStatus(CASE, ApplicationStatus.Hired, '', U.owner, ORG))).clientCode).toBe('INTERNAL_NOT_MEMBER');
        expect(W.db.tables.users.find((u) => u.id === A.departed)?.departed_at).not.toBeNull();
    });
});

describe('the v15 delete', () => {
    it('closes the case\'s owed rows (the sponsor\'s ask and its own) before the case is gone', async () => {
        application(CASE, A.client, { sponsor_user_id: U.worker, sponsorship: 'asked' });
        await deleteHRApplication(CASE, ORG);
        expect(theCase(CASE)).toBeUndefined();
        const closed = W.resolves.filter((x) => x.sourceId === CASE).map((x) => x.source);
        expect(closed).toEqual(expect.arrayContaining([SPONSOR_ASK_SOURCE, CASE_REFERRAL_SOURCE, CASE_RESPONSE_SOURCE]));
    });
});
