// The accept of a joining member
//   1. opens their onboarding track STARTED (started_at the decision's time, started_by the accepter, ends_at the org's
//      probation length on), never claiming a probation that did not start (`notApplied: ['track']`, no end date);
//   2. carries the sponsor named on the application when hr:assign_sponsor's rules allow them (a live member, not a Client,
//      not the applicant) and the sponsorship stands (never one DECLINED, never one still ASKED), telling member and sponsor
//      through the assign's own path; otherwise the track is unsponsored and the answer says why;
//   3. places them (unit, rank, clearance), each part behind its own permission on top of hr:recruiter, judged WHOLE before
//      the decision is written (shape, kind, permission, each id in the org, the clearance clamp) and written after it through
//      the console's own writers (updateUser, updateUserClearance with the markers kept), each part answered;
//   4. and the Decide box reads exactly that (people_case's `decide`), for an hr:recruiter reader of an undecided application.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SecurityDenial } from '../lib/errors';

const P = vi.hoisted(() => ({
    updateUser: null as null | ((...a: unknown[]) => Promise<unknown>),
    updateUserClearance: null as null | ((...a: unknown[]) => Promise<unknown>),
    calls: { updateUser: [] as unknown[][], updateUserClearance: [] as unknown[][] },
}));

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/recruitmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/recruitmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/organizations', async (o) => (await import('./fixtures/recruitmentWorld')).mockOrganizations(await o()));
vi.mock('../lib/db/vacancies', async (o) => (await import('./fixtures/recruitmentWorld')).mockVacancies(await o()));
// The console's two writers are recorded (the accept must go through them, never write a unit, rank or clearance itself);
// the clearance clamp (assertCanGrantClearanceLevel) stays the real one.
vi.mock('../lib/db/users', async (o) => {
    const base = (await import('./fixtures/recruitmentWorld')).mockUsers(await o());
    return {
        ...base,
        updateUser: async (...a: unknown[]) => { P.calls.updateUser.push(a); return P.updateUser ? P.updateUser(...a) : undefined; },
        updateUserClearance: async (...a: unknown[]) => { P.calls.updateUserClearance.push(a); return P.updateUserClearance ? P.updateUserClearance(...a) : 'grant'; },
    };
});

const { W, ORG, U, A, resetRecruitment, application, theCase } = await import('./fixtures/recruitmentWorld');
const { OTHER_ORG, UNIT, refusal, writesSoFar } = await import('./fixtures/peopleOpsCaseWorld');
const { acceptApplication, RECRUITMENT_WORDS, ACCEPT_RANK_REASON, PLACEMENT_PERMISSIONS } = await import('../lib/db/hrRecruitment');
const { ONBOARDING_NOTICE_WORDS } = await import('../lib/db/hrOnboarding');
const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');
const { acceptNotAppliedWords, ACCEPT_FOLLOW_UP_WORDS, SPONSOR_NOT_CARRIED_WORDS } = await import('../lib/hireFollowUps');
const { RECORD_GONE_WORDS } = await import('../lib/db/recordGone');
const { hrActions } = await import('../api/actions/hr');
const { fullPermissionMap } = await import('../api/services');

const CASE = '00000000-0000-4000-8000-000000000901';
const DAY_MS = 86_400_000;
const RANK = { recruit: 500, foreign: 501 } as const;
const LEVEL = { one: 600, three: 601, five: 603, foreign: 602 } as const;
const FOREIGN_UNIT = 102;
const SPONSOR = U.worker;

const recruiter = (...extra: string[]) => ({ userId: U.owner, permissions: ['hr:recruiter', ...extra] });
const tracks = () => W.db.tables.hr_onboarding_tracks;
const sponsorNotices = () => W.notices.filter((n) => n.source === 'hr_onboarding');
const auditLines = () => W.db.tables.org_audit_log ?? [];
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

beforeEach(() => {
    resetRecruitment();
    P.updateUser = null;
    P.updateUserClearance = null;
    P.calls.updateUser = [];
    P.calls.updateUserClearance = [];
    const t = W.db.tables;
    t.hr_settings[0].probation_days = 45;
    t.units.push({ id: FOREIGN_UNIT, organization_id: OTHER_ORG, parent_unit_id: null, leader_id: null });
    t.ranks = [{ id: RANK.recruit, organization_id: ORG, name: 'Recruit' }, { id: RANK.foreign, organization_id: OTHER_ORG, name: 'Recruit' }];
    t.security_clearances = [
        { id: LEVEL.one, organization_id: ORG, level: 1, name: 'Restricted' },
        { id: LEVEL.three, organization_id: ORG, level: 3, name: 'Confidential' },
        { id: LEVEL.five, organization_id: ORG, level: 5, name: 'Top' },
        { id: LEVEL.foreign, organization_id: OTHER_ORG, level: 1, name: 'Restricted' },
    ];
    // The accepter reads level 3 (reviewed level 4+ only lapses: level 3 never does).
    Object.assign(t.users.find((u) => u.id === U.owner)!, { clearance_level_id: LEVEL.three, clearance_reviewed_at: null });
    t.org_audit_log = [];
    t.hr_onboarding_checklist_items = [
        { id: uuid(951), organization_id: ORG, label: 'Read the SOP', position: 2, archived_at: null },
        { id: uuid(950), organization_id: ORG, label: 'Join the Discord', position: 1, archived_at: null },
        { id: uuid(952), organization_id: ORG, label: 'An old item', position: 3, archived_at: '2026-10-01T00:00:00.000Z' },
        { id: uuid(953), organization_id: OTHER_ORG, label: 'Another org', position: 1, archived_at: null },
    ];
});

describe('1. probation starts at the accept', () => {
    it('opens the track STARTED by the accepter, ending the org\'s probation length after the decision; the answer says when', async () => {
        application(CASE, A.client);
        const r = await acceptApplication(ORG, recruiter(), { caseId: CASE });
        const decidedAt = String(theCase(CASE).decided_at);
        const endsAt = new Date(Date.parse(decidedAt) + 45 * DAY_MS).toISOString();
        expect(tracks()).toEqual([expect.objectContaining({
            user_id: A.client, case_id: CASE, accepted_at: decidedAt, started_at: decidedAt, started_by: U.owner, ends_at: endsAt,
        })]);
        expect(r).toMatchObject({ promoted: true, probationEndsAt: endsAt, notApplied: [], placed: [], sponsorUserId: null, sponsorNotCarried: null });
        expect(r.trackId).toBe(tracks()[0].id);
    });

    it('an org with no probation length set reads the default (30 days)', async () => {
        delete W.db.tables.hr_settings[0].probation_days;
        application(CASE, A.client);
        const r = await acceptApplication(ORG, recruiter(), { caseId: CASE });
        expect(Date.parse(String(r.probationEndsAt)) - Date.parse(String(theCase(CASE).decided_at))).toBe(30 * DAY_MS);
    });

    it('a track that could not be opened is said (`track`), never a probation that did not start; the decision stands', async () => {
        application(CASE, A.client, { sponsor_user_id: SPONSOR, sponsorship: 'referred' });
        W.db.fail = (call) => (call.table === 'hr_onboarding_tracks' && call.verb === 'insert' ? { code: '23505', message: 'one open' } : null);
        const r = await acceptApplication(ORG, recruiter(), { caseId: CASE });
        expect(r).toMatchObject({ trackId: null, probationEndsAt: null, sponsorUserId: null, sponsorNotCarried: 'no_track', notApplied: ['track'] });
        expect(theCase(CASE).outcome).toBe('accepted');
        expect(sponsorNotices()).toEqual([]);
        expect(acceptNotAppliedWords(r.notApplied)).toEqual([ACCEPT_FOLLOW_UP_WORDS.track]);
    });

    it('a failed read of the probation length refuses before anything is written', async () => {
        application(CASE, A.client);
        const before = writesSoFar();
        W.db.fail = (call) => (call.table === 'hr_settings' && call.verb === 'select' ? { code: '08006', message: 'down' } : null);
        await expect(acceptApplication(ORG, recruiter(), { caseId: CASE })).rejects.toThrow();
        expect(writesSoFar()).toBe(before);
        expect(theCase(CASE).outcome).toBeNull();
    });

    it('an internal move opens no track and starts no probation', async () => {
        application(CASE, A.member, { internal: true, vacancy_id: null });
        const r = await acceptApplication(ORG, recruiter(), { caseId: CASE });
        expect(r).toMatchObject({ trackId: null, probationEndsAt: null, notApplied: [] });
        expect(tracks()).toEqual([]);
    });
});

describe('2. the named sponsor is carried onto the track', () => {
    for (const sponsorship of ['referred', 'recommended', 'accepted']) {
        it(`carried (${sponsorship}): on the track, set by the accepter, member and sponsor told as the assign tells them`, async () => {
            application(CASE, A.client, { sponsor_user_id: SPONSOR, sponsorship });
            const r = await acceptApplication(ORG, recruiter(), { caseId: CASE });
            const t = tracks()[0];
            expect(t).toMatchObject({ sponsor_user_id: SPONSOR, sponsor_set_by: U.owner, sponsor_set_at: theCase(CASE).decided_at });
            expect(r).toMatchObject({ sponsorUserId: SPONSOR, sponsorNotCarried: null });
            expect(sponsorNotices().map((n) => [(n.to as { users: number[] }).users[0], n.title, n.sourceId])).toEqual([
                [A.client, ONBOARDING_NOTICE_WORDS.sponsorToMember.title, t.id],
                [SPONSOR, ONBOARDING_NOTICE_WORDS.sponsorToSponsor.title, t.id],
            ]);
            expect(sponsorNotices().every((n) => n.signal === 'none' && n.push === false)).toBe(true);
        });
    }

    const notCarried: Array<[string, Record<string, unknown>, string]> = [
        ['the sponsor declined', { sponsor_user_id: SPONSOR, sponsorship: 'declined' }, 'declined'],
        ['the sponsor has not agreed yet', { sponsor_user_id: SPONSOR, sponsorship: 'asked' }, 'not_agreed'],
        ['the sponsor has left', { sponsor_user_id: U.departed, sponsorship: 'referred' }, 'not_member'],
        ['the sponsor is a Client', { sponsor_user_id: A.client2, sponsorship: 'referred' }, 'not_member'],
        ['the sponsor was removed', { sponsor_user_id: A.deleted, sponsorship: 'referred' }, 'not_member'],
        ['the sponsor is the applicant', { sponsor_user_id: A.client, sponsorship: 'referred' }, 'self'],
    ];
    for (const [label, over, why] of notCarried) {
        it(`not carried when ${label}: the track opens started and unsponsored, nobody told of a sponsor, the answer says why`, async () => {
            application(CASE, A.client, over);
            const r = await acceptApplication(ORG, recruiter(), { caseId: CASE });
            expect(tracks()).toEqual([expect.objectContaining({ user_id: A.client, started_by: U.owner })]);
            expect(tracks()[0].sponsor_user_id ?? null).toBeNull();
            expect(r).toMatchObject({ sponsorUserId: null, sponsorNotCarried: why, notApplied: [] });
            expect(sponsorNotices()).toEqual([]);
            expect(SPONSOR_NOT_CARRIED_WORDS[why as keyof typeof SPONSOR_NOT_CARRIED_WORDS]).toBeTruthy();
        });
    }

    it('none named: unsponsored, nothing said about a sponsor', async () => {
        application(CASE, A.client);
        const r = await acceptApplication(ORG, recruiter(), { caseId: CASE });
        expect(r).toMatchObject({ sponsorUserId: null, sponsorNotCarried: null });
    });
});

describe('3. the placement: each part behind its own permission, judged whole before the decision', () => {
    it('the accept stays on hr:recruiter at the map; each part asks for the console writer\'s own permission', () => {
        expect(fullPermissionMap['hr:accept_application']).toBe('hr:recruiter');
        expect(PLACEMENT_PERMISSIONS.unitRank).toBe(fullPermissionMap['admin:update_user']);
        expect(PLACEMENT_PERMISSIONS.clearance).toBe(fullPermissionMap['admin:update_user_clearance']);
    });

    it('unit and rank with admin:user:update: written after the decision through updateUser, an audit line filed', async () => {
        application(CASE, A.client);
        const r = await acceptApplication(ORG, recruiter('admin:user:update'), { caseId: CASE, unitId: UNIT.wing, rankId: RANK.recruit });
        expect(r).toMatchObject({ placed: ['unit', 'rank'], notApplied: [] });
        expect(P.calls.updateUser).toEqual([[A.client, { unitId: UNIT.wing, rankId: RANK.recruit, rankReason: ACCEPT_RANK_REASON }, ORG, { id: U.owner, permissions: ['hr:recruiter', 'admin:user:update'] }]]);
        expect(P.calls.updateUserClearance).toEqual([]);
        expect(auditLines()).toEqual([expect.objectContaining({ action: 'people.member.updated', actor_user_id: U.owner, target_kind: 'member', target_id: String(A.client) })]);
        // After the promote (the member's role first), and after the track.
        expect(tracks()).toHaveLength(1);
    });

    it('clearance with admin:user:manage_clearance: through updateUserClearance, the markers kept, an audit line filed', async () => {
        application(CASE, A.client);
        const r = await acceptApplication(ORG, recruiter('admin:user:manage_clearance'), { caseId: CASE, clearanceLevelId: LEVEL.one });
        expect(r).toMatchObject({ placed: ['clearance'], notApplied: [] });
        expect(P.calls.updateUserClearance).toEqual([[A.client, U.owner, LEVEL.one, [], ORG, '', { markers: 'keep' }]]);
        expect(P.calls.updateUser).toEqual([]);
        expect(auditLines()).toEqual([expect.objectContaining({ action: 'people.member.clearance_changed', target_id: String(A.client) })]);
    });

    it('a clearance at the accepter\'s own level passes the clamp', async () => {
        application(CASE, A.client);
        const r = await acceptApplication(ORG, recruiter('admin:user:manage_clearance'), { caseId: CASE, clearanceLevelId: LEVEL.three });
        expect(r.placed).toEqual(['clearance']);
    });

    const refusedWhole: Array<[string, () => Promise<unknown>, Record<string, unknown>]> = [
        ['a unit without admin:user:update', () => acceptApplication(ORG, recruiter(), { caseId: CASE, unitId: UNIT.wing }),
            { httpStatus: 403, clientCode: 'PLACEMENT_PERMISSION', message: RECRUITMENT_WORDS.placementUnitRank }],
        ['a rank without admin:user:update', () => acceptApplication(ORG, recruiter('admin:user:manage_clearance'), { caseId: CASE, rankId: RANK.recruit }),
            { httpStatus: 403, clientCode: 'PLACEMENT_PERMISSION', message: RECRUITMENT_WORDS.placementUnitRank }],
        ['a clearance without admin:user:manage_clearance', () => acceptApplication(ORG, recruiter('admin:user:update'), { caseId: CASE, unitId: UNIT.wing, clearanceLevelId: LEVEL.one }),
            { httpStatus: 403, clientCode: 'PLACEMENT_PERMISSION', message: RECRUITMENT_WORDS.placementClearance }],
        ["another org's unit", () => acceptApplication(ORG, recruiter('admin:user:update'), { caseId: CASE, unitId: FOREIGN_UNIT }),
            { httpStatus: 404, clientCode: 'RECORD_GONE', message: RECORD_GONE_WORDS }],
        ['a unit that does not exist', () => acceptApplication(ORG, recruiter('admin:user:update'), { caseId: CASE, unitId: 999 }),
            { httpStatus: 404, clientCode: 'RECORD_GONE', message: RECORD_GONE_WORDS }],
        ["another org's rank", () => acceptApplication(ORG, recruiter('admin:user:update'), { caseId: CASE, unitId: UNIT.wing, rankId: RANK.foreign }),
            { httpStatus: 404, clientCode: 'RECORD_GONE', message: RECORD_GONE_WORDS }],
        ["another org's clearance level", () => acceptApplication(ORG, recruiter('admin:user:manage_clearance'), { caseId: CASE, clearanceLevelId: LEVEL.foreign }),
            { httpStatus: 404, clientCode: 'RECORD_GONE', message: RECORD_GONE_WORDS }],
        ['a clearance above the accepter\'s own', () => acceptApplication(ORG, recruiter('admin:user:manage_clearance'), { caseId: CASE, clearanceLevelId: LEVEL.five }),
            { message: 'You cannot grant a clearance level above your own.' }],
        ['an id that is no id', () => acceptApplication(ORG, recruiter('admin:user:update'), { caseId: CASE, unitId: '100' }),
            { httpStatus: 400, clientCode: 'CASE_INVALID', message: RECRUITMENT_WORDS.placementShape }],
        ['an id past the column', () => acceptApplication(ORG, recruiter('admin:user:update'), { caseId: CASE, rankId: 2_147_483_648 }),
            { httpStatus: 400, clientCode: 'CASE_INVALID', message: RECRUITMENT_WORDS.placementShape }],
    ];
    for (const [label, run, expected] of refusedWhole) {
        it(`refuses ${label} in words, and NOTHING is written: no decision, no promote, no track`, async () => {
            application(CASE, A.client);
            const before = writesSoFar();
            const r = await refusal(run());
            expect(r).toMatchObject(expected);
            expect(r.raw).toBeInstanceOf(SecurityDenial);
            expect(writesSoFar()).toBe(before);
            expect(theCase(CASE).outcome).toBeNull();
            expect(W.db.tables.users.find((u) => u.id === A.client)!.role_id).toBe(1);
            expect(tracks()).toEqual([]);
            expect(P.calls.updateUser).toEqual([]);
            expect(P.calls.updateUserClearance).toEqual([]);
        });
    }

    it('an internal move with a placement is refused in words before anything is written (it keeps theirs)', async () => {
        application(CASE, A.member, { internal: true, vacancy_id: null });
        const before = writesSoFar();
        const r = await refusal(acceptApplication(ORG, recruiter('admin:user:update', 'admin:user:manage_clearance'), { caseId: CASE, unitId: UNIT.wing }));
        expect(r).toMatchObject({ httpStatus: 400, clientCode: 'PLACEMENT_INTERNAL', message: RECRUITMENT_WORDS.placementInternal });
        expect(writesSoFar()).toBe(before);
        expect(theCase(CASE).outcome).toBeNull();
    });

    it('an applicant with no account cannot be placed: refused in words before anything is written', async () => {
        application(CASE, null);
        const before = writesSoFar();
        const r = await refusal(acceptApplication(ORG, recruiter('admin:user:update'), { caseId: CASE, rankId: RANK.recruit }));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'PLACEMENT_NO_ACCOUNT', message: RECRUITMENT_WORDS.placementNoAccount });
        expect(writesSoFar()).toBe(before);
    });

    it('a part that fails after the decision is answered, never thrown: the decision, the track and the rest stand', async () => {
        application(CASE, A.client);
        P.updateUser = async () => { throw new Error('boom'); };
        const r = await acceptApplication(ORG, recruiter('admin:user:update', 'admin:user:manage_clearance'), {
            caseId: CASE, unitId: UNIT.wing, rankId: RANK.recruit, clearanceLevelId: LEVEL.one,
        });
        expect(r).toMatchObject({ placed: ['clearance'], notApplied: ['unit', 'rank'] });
        expect(theCase(CASE).outcome).toBe('accepted');
        expect(r.probationEndsAt).not.toBeNull();
        expect(acceptNotAppliedWords(r.notApplied)).toEqual(['Their unit and rank were not set.']);
        expect(auditLines().map((l) => l.action)).toEqual(['people.member.clearance_changed']);
    });

    it('the handler passes the placement through; the dispatcher forces nothing on it but the actor', async () => {
        application(CASE, A.client);
        const user = { id: U.owner, permissions: ['hr:recruiter', 'admin:user:update'] };
        const r = await hrActions['hr:accept_application']({ organizationId: ORG, user, caseId: CASE, unitId: UNIT.squad } as never) as { placed: string[] };
        expect(r.placed).toEqual(['unit']);
        expect(P.calls.updateUser[0][1]).toEqual({ unitId: UNIT.squad });
    });
});

describe('4. the Decide box reads what the accept will do, for an hr:recruiter reader of an undecided application', () => {
    const read = async (actor: { userId: number; permissions: string[] }, id = CASE) => {
        const a = await readPeopleCase(ORG, actor, id);
        if (!a || a.view !== 'full') throw new Error(`expected the full view, got ${a?.view ?? 'none'}`);
        if (a.decide === 'unreadable') throw new Error('expected the facts read');
        return a.decide;
    };

    it('a joining applicant: the track opens, the org\'s probation length, the live checklist in order, the sponsor and their carry', async () => {
        application(CASE, A.client, { sponsor_user_id: SPONSOR, sponsorship: 'referred' });
        expect(await read(recruiter())).toEqual({
            opensTrack: true, probationDays: 45, checklist: ['Join the Discord', 'Read the SOP'],
            sponsor: { userId: SPONSOR, name: `Member ${SPONSOR}`, carried: true, notCarried: null }, clearanceCeiling: null,
        });
    });

    it('a sponsor the accept would not carry is named with why', async () => {
        application(CASE, A.client, { sponsor_user_id: SPONSOR, sponsorship: 'asked' });
        expect((await read(recruiter()))?.sponsor).toEqual({ userId: SPONSOR, name: `Member ${SPONSOR}`, carried: false, notCarried: 'not_agreed' });
    });

    it('on hold reads it too; no sponsor named is null', async () => {
        application(CASE, A.client, { outcome: 'on_hold' });
        expect(await read(recruiter())).toMatchObject({ opensTrack: true, sponsor: null });
    });

    it('an applicant with no account: no track opens, so no length, no checklist, and the sponsor is not carried', async () => {
        application(CASE, null, { sponsor_user_id: SPONSOR, sponsorship: 'referred' });
        expect(await read(recruiter())).toEqual({
            opensTrack: false, probationDays: null, checklist: [],
            sponsor: { userId: SPONSOR, name: `Member ${SPONSOR}`, carried: false, notCarried: 'no_track' }, clearanceCeiling: null,
        });
    });

    it('an internal move: no track, nothing more read', async () => {
        application(CASE, A.member, { internal: true });
        expect(await read(recruiter())).toEqual({ opensTrack: false, probationDays: null, checklist: [], sponsor: null, clearanceCeiling: null });
    });

    it('a decided application reads none', async () => {
        for (const outcome of ['accepted', 'declined', 'withdrawn', 'closed']) {
            W.db.tables.hr_applications = W.db.tables.hr_applications.filter((r) => r.id !== CASE);
            application(CASE, A.client, { outcome, sponsor_user_id: SPONSOR, sponsorship: 'referred' });
            expect(await read(recruiter())).toBeNull();
        }
    });

    it('a reader in full WITHOUT hr:recruiter (on the access list) reads none', async () => {
        application(CASE, A.client, { sponsor_user_id: SPONSOR, sponsorship: 'referred' });
        W.db.tables.hr_case_access.push({ organization_id: ORG, case_id: CASE, user_id: U.glass, can_write: true, removed_at: null, added_by: U.owner, added_at: '2026-10-02T00:00:00.000Z', added_reason: null });
        expect(await read({ userId: U.glass, permissions: ['hr:case:break_glass'] })).toBeNull();
    });

    it('another kind of case reads none', async () => {
        const { CASE: CASES } = await import('./fixtures/peopleOpsCaseWorld');
        expect(await read(recruiter(), CASES.routine)).toBeNull();
    });

    // The facts are the box's, never the file's; one that cannot be read is said, and the file stands.
    it('facts that could not be read answer \'unreadable\'; the rest of the file is answered', async () => {
        application(CASE, A.client, { sponsor_user_id: SPONSOR, sponsorship: 'referred' });
        W.db.fail = (call) => (call.table === 'hr_settings' && call.verb === 'select' ? { code: '08006', message: 'down' } : null);
        const a = await readPeopleCase(ORG, recruiter(), CASE);
        if (!a || a.view !== 'full') throw new Error('expected the full view');
        expect(a.decide).toBe('unreadable');
        expect(a.caseFile.id).toBe(CASE);
        expect(Array.isArray(a.entries)).toBe(true);
    });

    it('an older page of the log reads none, and reads none of the facts again', async () => {
        application(CASE, A.client, { sponsor_user_id: SPONSOR, sponsorship: 'referred' });
        const from = W.db.calls.length;
        const a = await readPeopleCase(ORG, recruiter(), CASE, { at: '2026-12-01T00:00:00.000Z', id: uuid(1) });
        if (!a || a.view !== 'full') throw new Error('expected the full view');
        expect(a.decide).toBeNull();
        expect(W.db.calls.slice(from).filter((c) => c.table === 'hr_settings' || c.table === 'hr_onboarding_checklist_items')).toEqual([]);
    });
});

// =============================================================================
// The second review (12-10, fix 2): the Clearance list offers only what the accepter may grant (the facts carry the grant
// ceiling, the clamp's own rule); a clearance placement that writes nothing is said as unchanged, never as placed, and
// files no audit line; Recruitment's dialog reads the Decide facts alone, and the outcome reads the case's own track by id.
// =============================================================================

describe('5. the Decide facts carry the accepter\'s clearance ceiling, by the clamp\'s own rule', () => {
    const read = async (a: { userId: number; permissions: string[] }) => {
        const r = await readPeopleCase(ORG, a, CASE);
        if (!r || r.view !== 'full' || r.decide === null || r.decide === 'unreadable') throw new Error('expected the facts read');
        return r.decide;
    };
    const placer = () => recruiter('admin:user:manage_clearance');

    it('a holder of admin:user:manage_clearance reads their own level as it reads (3); without it, none', async () => {
        application(CASE, A.client);
        expect((await read(placer())).clearanceCeiling).toBe(3);
        expect((await read(recruiter())).clearanceCeiling).toBeNull();
    });

    it('an accepter with no clearance reads 0; one not in the org grants none', async () => {
        application(CASE, A.client);
        Object.assign(W.db.tables.users.find((u) => u.id === U.owner)!, { clearance_level_id: null });
        expect((await read(placer())).clearanceCeiling).toBe(0);
        const { clearanceGrantCeiling } = await import('../lib/db/clearanceGrant');
        expect(await clearanceGrantCeiling(ORG, U.foreign)).toBeNull();
    });

    it('no clearance is offered where none is placed: an applicant with no account, an internal move', async () => {
        application(CASE, null);
        expect((await read(placer())).clearanceCeiling).toBeNull();
        W.db.tables.hr_applications = [];
        application(CASE, A.member, { internal: true });
        expect((await read(placer())).clearanceCeiling).toBeNull();
    });

    it('every level the ceiling grants is one the accept\'s clamp passes, and every level above it one the clamp refuses', async () => {
        const { clearanceGrantable } = await import('../lib/hireFollowUps');
        const { assertCanGrantClearanceLevel } = await import('../lib/db/users');
        application(CASE, A.client);
        const ceiling = (await read(placer())).clearanceCeiling;
        const levels = W.db.tables.security_clearances.filter((c) => c.organization_id === ORG);
        expect(levels.length).toBeGreaterThan(1);
        for (const level of levels) {
            const passes = await assertCanGrantClearanceLevel(U.owner, level.id as number, ORG, 'test').then(() => true, () => false);
            expect([level.name, clearanceGrantable(level.level as number, ceiling)]).toEqual([level.name, passes]);
        }
    });

    it('a ceiling that cannot be read answers the facts \'unreadable\', never a guessed ceiling; the file stands', async () => {
        application(CASE, A.client);
        W.db.fail = (call) => (call.table === 'users' && call.verb === 'select' && String(call.columns ?? '').includes('clearance_level_id') ? { code: '08006', message: 'down' } : null);
        const r = await readPeopleCase(ORG, placer(), CASE);
        if (!r || r.view !== 'full') throw new Error('expected the full view');
        expect(r.decide).toBe('unreadable');
        expect(r.caseFile.id).toBe(CASE);
    });
});

describe('6. a clearance that changes nothing is said so, never as placed', () => {
    it('the writer answers none: unchanged, not placed, not missed, and NO audit line', async () => {
        application(CASE, A.client);
        P.updateUserClearance = async () => 'none';
        const r = await acceptApplication(ORG, recruiter('admin:user:manage_clearance'), { caseId: CASE, clearanceLevelId: LEVEL.one });
        expect(r).toMatchObject({ placed: [], unchanged: ['clearance'], notApplied: [] });
        expect(auditLines()).toEqual([]);
        const { acceptUnchangedWords } = await import('../lib/hireFollowUps');
        expect(acceptUnchangedWords(r.unchanged, { clearance: 'Restricted' })).toEqual(['They already read at Restricted, so their clearance was not changed.']);
    });

    it('the writer answers grant: placed, its audit line filed, nothing unchanged', async () => {
        application(CASE, A.client);
        P.updateUserClearance = async () => 'grant';
        const r = await acceptApplication(ORG, recruiter('admin:user:manage_clearance'), { caseId: CASE, clearanceLevelId: LEVEL.one });
        expect(r).toMatchObject({ placed: ['clearance'], unchanged: [], notApplied: [] });
        expect(auditLines().map((l) => l.action)).toEqual(['people.member.clearance_changed']);
    });

    it('beside a unit and rank that land, only the unit and rank are placed and audited', async () => {
        application(CASE, A.client);
        P.updateUserClearance = async () => 'none';
        const r = await acceptApplication(ORG, recruiter('admin:user:update', 'admin:user:manage_clearance'), {
            caseId: CASE, unitId: UNIT.wing, rankId: RANK.recruit, clearanceLevelId: LEVEL.one,
        });
        expect(r).toMatchObject({ placed: ['unit', 'rank'], unchanged: ['clearance'], notApplied: [] });
        expect(auditLines().map((l) => l.action)).toEqual(['people.member.updated']);
    });
});

describe('7. the Decide facts alone (Recruitment\'s Accept dialog): the case\'s gates, no log, no access list', () => {
    it('a reader in full holding hr:recruiter reads the facts and nothing of the file\'s log, access list or rail', async () => {
        const { readPeopleCaseDecide } = await import('../lib/db/peopleOpsReads/case');
        const { readCaseAccess } = await import('../lib/db/caseAccess');
        application(CASE, A.client, { sponsor_user_id: SPONSOR, sponsorship: 'referred' });
        const reader = recruiter('admin:user:manage_clearance');
        // What the gate itself reads (the recusal's log columns, the viewer's own access row) is the case's gate, read alike.
        const sig = (c: { table: string; columns: string | null }) => `${c.table}|${c.columns}`;
        const gateFrom = W.db.calls.length;
        await readCaseAccess(ORG, CASE, reader);
        const gate = new Set(W.db.calls.slice(gateFrom).map(sig));
        const beyondGate = async (run: () => Promise<unknown>) => {
            const from = W.db.calls.length;
            const out = await run();
            return { out, tables: new Set(W.db.calls.slice(from).filter((c) => !gate.has(sig(c))).map((c) => c.table)) };
        };
        const decide = await beyondGate(() => readPeopleCaseDecide(ORG, reader, CASE));
        expect(decide.out).toEqual({ decide: {
            opensTrack: true, probationDays: 45, checklist: ['Join the Discord', 'Read the SOP'],
            sponsor: { userId: SPONSOR, name: `Member ${SPONSOR}`, carried: true, notCarried: null }, clearanceCeiling: 3,
        } });
        const full = await beyondGate(() => readPeopleCase(ORG, reader, CASE));
        // The full read pages the log and reads the access list; the facts alone read neither.
        for (const t of ['hr_application_logs', 'hr_case_access']) {
            expect([t, full.tables.has(t)]).toEqual([t, true]);
            expect([t, decide.tables.has(t)]).toEqual([t, false]);
        }
        expect(decide.tables.has('hr_case_glass')).toBe(false);
    });

    it('the same facts the full read carries', async () => {
        const { readPeopleCaseDecide } = await import('../lib/db/peopleOpsReads/case');
        application(CASE, A.client, { sponsor_user_id: SPONSOR, sponsorship: 'asked' });
        const full = await readPeopleCase(ORG, recruiter('admin:user:manage_clearance'), CASE);
        if (!full || full.view !== 'full') throw new Error('expected the full view');
        expect(await readPeopleCaseDecide(ORG, recruiter('admin:user:manage_clearance'), CASE)).toEqual({ decide: full.decide });
    });

    it('the same gate: a reader in full without hr:recruiter reads none; a decided one none; anyone not in full is the ONE null', async () => {
        const { readPeopleCaseDecide } = await import('../lib/db/peopleOpsReads/case');
        application(CASE, A.client);
        W.db.tables.hr_case_access.push({ organization_id: ORG, case_id: CASE, user_id: U.glass, can_write: true, removed_at: null, added_by: U.owner, added_at: '2026-10-02T00:00:00.000Z', added_reason: null });
        expect(await readPeopleCaseDecide(ORG, { userId: U.glass, permissions: ['hr:case:break_glass'] }, CASE)).toEqual({ decide: null });
        expect(await readPeopleCaseDecide(ORG, recruiter(), uuid(999))).toBeNull();
        expect(await readPeopleCaseDecide(ORG, { userId: U.other, permissions: [] }, CASE)).toBeNull();
        W.db.tables.hr_applications = [];
        application(CASE, A.client, { sensitivity: 'restricted', assigned_recruiter_id: U.owner });
        const rowReader = { userId: U.worker, permissions: ['hr:recruiter'] };
        expect((await readPeopleCase(ORG, rowReader, CASE))?.view).toBe('row');
        expect(await readPeopleCaseDecide(ORG, rowReader, CASE)).toBeNull();
        W.db.tables.hr_applications = [];
        application(CASE, A.client, { outcome: 'accepted' });
        expect(await readPeopleCaseDecide(ORG, recruiter(), CASE)).toEqual({ decide: null });
    });

    it('facts that cannot be read answer \'unreadable\'', async () => {
        const { readPeopleCaseDecide } = await import('../lib/db/peopleOpsReads/case');
        application(CASE, A.client);
        W.db.fail = (call) => (call.table === 'hr_settings' && call.verb === 'select' ? { code: '08006', message: 'down' } : null);
        expect(await readPeopleCaseDecide(ORG, recruiter(), CASE)).toEqual({ decide: 'unreadable' });
    });

    it('its columns are the file\'s own (CASE_DECIDE_SELECT within CASE_FILE_SELECT): both reads decide alike', async () => {
        const { CASE_DECIDE_SELECT, CASE_FILE_SELECT } = await import('../lib/db/peopleOpsReads/case');
        const cols = (sel: string) => sel.split(',').map((c) => c.trim()).filter(Boolean);
        const file = new Set(cols(CASE_FILE_SELECT));
        expect(cols(CASE_DECIDE_SELECT).filter((c) => !file.has(c))).toEqual([]);
    });
});

describe('8. the outcome reads the case\'s own track by its id, no scan of the open tracks', () => {
    const TRACK = uuid(960);
    const track = (over: Record<string, unknown> = {}) => ({
        id: TRACK, organization_id: ORG, user_id: A.client, case_id: CASE, accepted_at: '2026-12-01T00:00:00.000Z', started_at: '2026-12-01T00:00:00.000Z',
        ends_at: '2026-12-31T00:00:00.000Z', sponsor_user_id: null, extended_at: null, extension_reason: null, verdict: null, ...over,
    });
    const full = async (a: { userId: number; permissions: string[] }, before: { at: string; id: string } | null = null) => {
        const r = await readPeopleCase(ORG, a, CASE, before);
        if (!r || r.view !== 'full') throw new Error('expected the full view');
        return r;
    };

    it('an accepted application carries its open track\'s id for an hr:recruiter reader', async () => {
        application(CASE, A.client, { outcome: 'accepted' });
        W.db.tables.hr_onboarding_tracks.push(track());
        expect((await full(recruiter())).trackId).toBe(TRACK);
    });

    it('none: a track with its verdict, no track, an undecided one, a reader without hr:recruiter, an older page (not read)', async () => {
        application(CASE, A.client, { outcome: 'accepted' });
        W.db.tables.hr_onboarding_tracks.push(track({ verdict: 'passed' }));
        expect((await full(recruiter())).trackId).toBeNull();
        W.db.tables.hr_onboarding_tracks = [];
        expect((await full(recruiter())).trackId).toBeNull();
        W.db.tables.hr_onboarding_tracks.push(track());
        W.db.tables.hr_case_access.push({ organization_id: ORG, case_id: CASE, user_id: U.glass, can_write: true, removed_at: null, added_by: U.owner, added_at: '2026-10-02T00:00:00.000Z', added_reason: null });
        expect((await full({ userId: U.glass, permissions: ['hr:case:break_glass'] })).trackId).toBeNull();
        const from = W.db.calls.length;
        expect((await full(recruiter(), { at: '2026-12-01T00:00:00.000Z', id: uuid(1) })).trackId).toBeNull();
        expect(W.db.calls.slice(from).filter((c) => c.table === 'hr_onboarding_tracks')).toEqual([]);
        W.db.tables.hr_applications = [];
        application(CASE, A.client);
        expect((await full(recruiter())).trackId).toBeNull();
    });

    it('a track that cannot be read answers \'unreadable\'; the file stands', async () => {
        application(CASE, A.client, { outcome: 'accepted' });
        W.db.fail = (call) => (call.table === 'hr_onboarding_tracks' && call.verb === 'select' ? { code: '08006', message: 'down' } : null);
        const r = await full(recruiter());
        expect(r.trackId).toBe('unreadable');
        expect(r.caseFile.id).toBe(CASE);
    });

    it('people_onboarding?id= reads that one OPEN track as the list projects it, with the checklist; else none, and no checklist', async () => {
        const { readOnboardingTrack, readOnboarding } = await import('../lib/db/peopleOpsReads/onboarding');
        application(CASE, A.client, { outcome: 'accepted' });
        W.db.tables.hr_onboarding_tracks.push(track());
        const one = await readOnboardingTrack(ORG, recruiter(), TRACK);
        const list = await readOnboarding(ORG, recruiter(), { limit: 25, after: null });
        expect(one?.track).toEqual(list.tracks.find((t) => t.id === TRACK));
        expect(one?.track.caseId).toBe(CASE);
        expect(one?.checklist.map((i) => i.label)).toEqual(['Join the Discord', 'Read the SOP']);
        W.db.tables.hr_onboarding_tracks = [track({ verdict: 'passed' })];
        expect(await readOnboardingTrack(ORG, recruiter(), TRACK)).toBeNull();
        W.db.tables.hr_onboarding_tracks = [track({ organization_id: OTHER_ORG })];
        const from = W.db.calls.length;
        expect(await readOnboardingTrack(ORG, recruiter(), TRACK)).toBeNull();
        expect(W.db.calls.slice(from).filter((c) => c.table === 'hr_onboarding_checklist_items')).toEqual([]);
    });
});
