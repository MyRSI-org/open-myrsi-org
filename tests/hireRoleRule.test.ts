// The hire's promote, through the v16 accept. A Client is made a member ONLY when the hirer's ROLE holds the hire
// permission (an office grant never makes a member: officeGrantsRoleOnly kept, tests/officeGrantsRoleOnly.test.ts runs the
// v15 wire to the same rule) AND the hirer sits above the Client tier (the roles editor's tier rule, applied to people).
// Both refuse BEFORE anything is written. A departed member who came back as a Client is hired again as a rejoin (the hire
// clears the stamp, then promotes); a deleted account stays refused.
//
// Mutation-proved: dropping `{ source: 'role' }` from decideHirePromote lets the office hirer promote (test 2 goes red);
// dropping the assertCanChangeRoleOf call lets the Client-tier hirer promote (test 3); dropping `rejoin: true` refuses the
// departed member (test 5); dropping the stamp clear leaves `departed_at` set (test 5).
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
const { acceptApplication } = await import('../lib/db/hrRecruitment');
const { HIRE_NEEDS_ROLE_WORDS } = await import('../lib/db/hirePromote');
const { ONBOARDING_WORDS, startOnboarding, probationVerdict } = await import('../lib/db/hrOnboarding');
const { ROLE_CHANGE_TIER_WORDS, ROLE_CHANGE_DELETED_WORDS } = await import('../lib/db/users');
const { fullPermissionMap } = await import('../api/services');

const CASE = '00000000-0000-4000-8000-000000000501';
const recruiter = (userId: number) => ({ userId, permissions: ['hr:recruiter'] });
const user = (id: number) => W.db.tables.users.find((r) => r.id === id)!;

beforeEach(() => { resetRecruitment(); });

describe('the hire makes a member only through the ROLE-held rule and the tier rule', () => {
    it('the accept is gated on the hire permission at the dispatcher (the resolved set), the promote on the role', () => {
        expect(fullPermissionMap['hr:accept_application']).toBe('hr:recruiter');
    });

    // Probation starts at the accept (tests/acceptStartsProbation.test.ts holds the dates).
    it('1. a recruiter by role accepts a Client: decided, promoted, onboarding opened STARTED by the accepter', async () => {
        application(CASE, A.client);
        const r = await acceptApplication(ORG, recruiter(U.owner), { caseId: CASE });
        expect(r).toMatchObject({ promoted: true, rejoined: false, backfill: null, notApplied: [] });
        expect(theCase(CASE)).toMatchObject({ outcome: 'accepted', decided_by: U.owner });
        expect(R.promoted).toEqual([A.client]);
        expect(W.db.tables.hr_onboarding_tracks).toEqual([expect.objectContaining({ user_id: A.client, case_id: CASE, started_by: U.owner })]);
        expect(W.db.tables.hr_onboarding_tracks[0].started_at).toBe(theCase(CASE).decided_at);
    });

    // pops-1206 verify: the hire judged the tier (Member above Client), so the Member-tier People Ops manager who hired them
    // starts and extends the probation the hire opened, though the member is now their peer. The accept starts its own track
    // now; a track "accepted, not started" (the v15 board's Hired, one opened before 16.0.5) is still started by hand.
    it('1b. the Member-tier hirer starts and extends the probation their hire opened', async () => {
        application(CASE, A.client);
        const actor = { userId: U.owner, permissions: ['hr:recruiter', 'hr:manager'] };
        expect((await acceptApplication(ORG, actor, { caseId: CASE })).promoted).toBe(true);
        expect(user(U.owner).role_id).toBe(ROLE.member);
        user(A.client).role_id = ROLE.member; // the world's promote is a double; the real one sets the Member role
        const t = W.db.tables.hr_onboarding_tracks.find((r) => r.user_id === A.client)!;
        t.id = '00000000-0000-4000-8000-000000000777';
        Object.assign(t, { started_at: null, started_by: null, ends_at: null });
        W.db.tables.hr_settings[0].probation_days = 30;
        const started = await startOnboarding(ORG, actor, { trackId: String(t.id) });
        expect(t).toMatchObject({ started_by: U.owner, ends_at: started.endsAt });
        const extended = await probationVerdict(ORG, actor, { trackId: String(t.id), verdict: 'extend', reason: 'Missed two ops' });
        expect(t).toMatchObject({ extended_by: U.owner, ends_at: extended.endsAt });
    });

    it('2. a recruiter only through an office is refused in words (403), and NOTHING is written', async () => {
        application(CASE, A.client);
        const before = writesSoFar();
        const r = await refusal(acceptApplication(ORG, recruiter(A.officeHirer), { caseId: CASE }));
        expect(r).toMatchObject({ httpStatus: 403, clientCode: 'HIRE_NEEDS_ROLE', message: HIRE_NEEDS_ROLE_WORDS });
        expect(writesSoFar()).toBe(before);
        expect(theCase(CASE).outcome).toBeNull();
        expect(R.promoted).toEqual([]);
    });

    it('2b. the same office recruiter still accepts what moves nobody between tiers: a member\'s internal move', async () => {
        application(CASE, A.member, { internal: true, vacancy_id: null });
        const r = await acceptApplication(ORG, recruiter(A.officeHirer), { caseId: CASE });
        expect(r.promoted).toBe(false);
        expect(theCase(CASE).outcome).toBe('accepted');
    });

    it('3. A hirer whose role holds the permission but sits at the Client tier is refused, nothing written', async () => {
        application(CASE, A.client);
        const before = writesSoFar();
        const r = await refusal(acceptApplication(ORG, recruiter(A.weakHirer), { caseId: CASE }));
        expect(r).toMatchObject({ httpStatus: 403, clientCode: 'ROLE_CHANGE_TIER', message: ROLE_CHANGE_TIER_WORDS });
        expect(writesSoFar()).toBe(before);
        expect(R.promoted).toEqual([]);
    });

    // pops-1206 review: an accept that opens a member's probation (a member already here, so no promote) is the
    // accepter's only when they sit above that member, as hr:open_track judges it.
    it('3b. A member already here is not put on probation by an accepter at or below them', async () => {
        application(CASE, A.member);
        const before = writesSoFar();
        for (const who of [A.weakHirer, U.owner]) {
            const r = await refusal(acceptApplication(ORG, recruiter(who), { caseId: CASE }));
            expect(r).toMatchObject({ httpStatus: 403, clientCode: 'ONBOARDING_TIER', message: ONBOARDING_WORDS.atOrAbove });
        }
        expect(writesSoFar()).toBe(before);
        expect(theCase(CASE).outcome).toBeNull();
        expect(W.db.tables.hr_onboarding_tracks).toEqual([]);
        // An accepter above them accepts, and the track opens as before.
        W.db.tables.permissions.push({ id: 901, name: 'request:dispatch' });
        W.db.tables.role_permissions.push({ role_id: 80, permission_id: 901 });
        user(U.owner).role_id = 80;
        await acceptApplication(ORG, recruiter(U.owner), { caseId: CASE });
        expect(W.db.tables.hr_onboarding_tracks).toEqual([expect.objectContaining({ user_id: A.member, case_id: CASE })]);
    });

    it('4. a deleted account is refused in its words (409), nothing written', async () => {
        application(CASE, A.deleted);
        const before = writesSoFar();
        const r = await refusal(acceptApplication(ORG, recruiter(U.owner), { caseId: CASE }));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'ROLE_CHANGE_DELETED', message: ROLE_CHANGE_DELETED_WORDS });
        expect(writesSoFar()).toBe(before);
    });

    it('5. a departed member back as a Client is hired again: the stamp cleared, promoted, one rejoin line', async () => {
        application(CASE, A.departed);
        const r = await acceptApplication(ORG, recruiter(U.owner), { caseId: CASE });
        expect(r).toMatchObject({ promoted: true, rejoined: true });
        expect(user(A.departed)).toMatchObject({ role_id: ROLE.member, departed_at: null, departed_by_id: null, departed_reason: null });
        expect(W.db.tables.member_record_events.filter((e) => e.user_id === A.departed).map((e) => e.kind)).toEqual(['rejoin']);
    });

    it('5b. a promote that fails after a rejoin cleared the stamp puts the stamp and the decision back', async () => {
        application(CASE, A.departed);
        R.promoteThrows = new Error('boom');
        await expect(acceptApplication(ORG, recruiter(U.owner), { caseId: CASE })).rejects.toThrow('boom');
        expect(user(A.departed)).toMatchObject({ role_id: ROLE.client, departed_at: '2026-09-01T00:00:00.000Z', departed_by_id: U.owner, departed_reason: 'Left' });
        expect(theCase(CASE).outcome).toBeNull();
        expect(W.db.tables.member_record_events).toEqual([]);
    });
});
