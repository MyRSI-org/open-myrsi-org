// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
    deletedHandlesStep, peopleOpsV16Step, invalidCaseOwners, clearInvalidOwners, peopleOpsNotices, firstReviewDue,
    countDeletedHandles, UNCLAIMED_LINE, RECRUITMENT_KEY, CASEWORK_KEY, PROBATION_KEY, TRANSFERS_KEY, BAN_APPEALS_KEY,
    CASE_PERMISSIONS_KEY, FORMER_MEMBER_KEY, CLEARANCE_KEY, type PeopleOpsCensus,
} from '../lib/db/uplift/steps/peopleOps';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import { guardDb } from '../lib/db/uplift/context';
import type { StepOutcome, UpliftOrg } from '../lib/db/uplift/types';
import { releaseNoticeDraftProblems, releaseNoticeTagReach } from '../lib/releaseNotices';
import { makeRowStore, orgRow, systemRoleRows, type Row } from './fixtures/upliftRowStore';
import { DELETED_ACCOUNT_CLEARS } from '../lib/peopleOps';

// =============================================================================
// People Ops' two uplift steps (lib/db/uplift/steps/peopleOps.ts)
// =============================================================================
//   personnel.deleted_handles  accounts deleted before v16 lose their handle, pending handle (and its code) and display
//                              name; counted in the dry run, which writes nothing.
//   people_ops.v16             clears every case owner who could not hold the case (the case's own subject or applicant;
//                              a member who left or is not in the org; the Client role; a role without the HR ladder,
//                              or for a ban appeal without admin:user:ban), guarded on the owner it read, one line on
//                              each; counts them in the dry run (writing nothing) and in the casework notice; eight
//                              notices, counts and a link, past tense, never a name. FYI only.

const ORG = '00000000-0000-4000-8000-0000000000e1';
const OTHER = '00000000-0000-4000-8000-0000000000e2';
const org: UpliftOrg = { id: ORG, slug: 'po', name: 'People Ops Org', suspended: false };
const PAST = '2026-09-01T00:00:00.000Z';
const RUN = Date.parse('2026-10-16T12:00:00.000Z');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// Roles: 1 Client, 2 Member, 3 Dispatcher, 4 Admin (system); 5 Recruiters (hr:manager, the ladder), 6 Ban desk.
const P = { recruiter: 101, manager: 102, admin: 103, ban: 104, glass: 105, override: 106 } as const;
const U = { recruiter: 10, admin: 11, member: 20, client: 21, departed: 22, banDesk: 23, subject: 30, applicant: 40, foreign: 99 } as const;
const user = (uid: number, roleId: number | null, over: Row = {}): Row => ({
    id: uid, organization_id: ORG, role_id: roleId, deleted_at: null, rsi_handle: `H${uid}`, rsi_handle_pending: null,
    rsi_verification_code: null, display_name: null, clearance_level_id: null, ...over,
});
const kase = (n: number, kind: string, owner: number | null, over: Row = {}): Row => ({
    id: id(n), organization_id: ORG, kind, assigned_recruiter_id: owner, claimed_at: owner === null ? null : PAST,
    subject_user_id: null, linked_user_id: null, outcome: null, updated_at: PAST, ...over,
});

const seed = (): Record<string, Row[]> => ({
    organizations: [orgRow(ORG, 'po'), orgRow(OTHER, 'other')],
    roles: [...systemRoleRows(ORG, 1),
        { id: 5, organization_id: ORG, name: 'Recruiters', is_system: false }, { id: 6, organization_id: ORG, name: 'Ban desk', is_system: false },
        ...systemRoleRows(OTHER, 11)],
    permissions: [
        { id: P.recruiter, name: 'hr:recruiter' }, { id: P.manager, name: 'hr:manager' }, { id: P.admin, name: 'hr:admin' },
        { id: P.ban, name: 'admin:user:ban' }, { id: P.glass, name: 'hr:case:break_glass' }, { id: P.override, name: 'hr:case:override_recusal' },
    ],
    role_permissions: [
        { role_id: 1, permission_id: P.recruiter },                                            // a Client role that holds it anyway
        { role_id: 4, permission_id: P.admin }, { role_id: 4, permission_id: P.ban },
        { role_id: 4, permission_id: P.glass }, { role_id: 4, permission_id: P.override },
        { role_id: 5, permission_id: P.manager },
        { role_id: 6, permission_id: P.ban },
        { role_id: 14, permission_id: P.admin },                                                 // another org's
    ],
    users: [
        user(U.recruiter, 5, { clearance_level_id: 2 }), user(U.admin, 4), user(U.member, 2), user(U.client, 1),
        user(U.departed, 5, { deleted_at: PAST, rsi_handle: '', clearance_level_id: 3 }), user(U.banDesk, 6), user(U.subject, 5), user(U.applicant, 2),
        { ...user(U.foreign, 15), organization_id: OTHER },
        // Deleted accounts: one still holding a handle and a display name, one clear, one with a handle change in flight.
        user(50, 2, { deleted_at: PAST, rsi_handle: 'Kestrel', display_name: 'Kes' }),
        user(51, 2, { deleted_at: PAST, rsi_handle: '' }),
        user(52, 2, { deleted_at: PAST, rsi_handle: '', rsi_handle_pending: 'Newname', rsi_verification_code: 'abc123' }),
        user(53, 2, { rsi_handle: 'Live', display_name: 'Still here' }),
        { ...user(60, 12, { deleted_at: PAST, rsi_handle: 'Elsewhere' }), organization_id: OTHER },
    ],
    hr_applications: [
        kase(1, 'application', U.recruiter, { linked_user_id: U.applicant }),            // valid
        kase(2, 'conduct', U.subject, { subject_user_id: U.subject }),                   // own case
        kase(3, 'application', U.applicant, { linked_user_id: U.applicant }),            // own case (self-filed)
        kase(4, 'vetting', U.member),                                                    // no HR permission
        kase(5, 'transfer', U.client),                                                   // the Client role
        kase(6, 'conduct', U.departed, { outcome: 'closed' }),                           // left (closed cases too)
        kase(7, 'application', U.foreign),                                               // not in the org
        kase(8, 'ban_appeal', U.banDesk),                                                // valid: admin:user:ban on an appeal
        kase(9, 'conduct', U.banDesk),                                                   // admin:user:ban is not casework
        kase(10, 'application', U.admin),                                                // valid: hr:admin through the ladder
        kase(11, 'application', null),                                                   // unowned, open
        kase(12, 'ban_appeal', null, { outcome: 'appeal_declined' }),
        { ...kase(13, 'conduct', U.member), organization_id: OTHER },                    // another org's: never touched
    ],
    hr_application_logs: [],
    hr_onboarding_tracks: [
        { id: id(201), organization_id: ORG, verdict: null }, { id: id(202), organization_id: ORG, verdict: null },
        { id: id(203), organization_id: ORG, verdict: 'confirm' }, { id: id(204), organization_id: OTHER, verdict: null },
    ],
    security_clearances: [
        { id: 1, organization_id: ORG, level: 2 }, { id: 2, organization_id: ORG, level: 4 }, { id: 3, organization_id: ORG, level: 5 },
        { id: 4, organization_id: OTHER, level: 9 },
    ],
});

const INVALID = [id(2), id(3), id(4), id(5), id(6), id(7), id(9)];
const read = (store: ReturnType<typeof makeRowStore>) => guardDb(store.client, 'read', 't');
const write = (store: ReturnType<typeof makeRowStore>) => guardDb(store.client, 'step', 't');
const ownerOf = (store: ReturnType<typeof makeRowStore>, n: number) => store.tables.hr_applications.find((r) => r.id === id(n))!.assigned_recruiter_id;
const noPlan: StepOutcome = { notices: [], carried: 0, defaulted: [], unmatched: { count: 0, ids: [] } };

describe('the two steps are registered for 16.0, owing nothing', () => {
    it('both are in the registry, in order, on registered tags', () => {
        const ids = UPLIFT_STEPS.map((s) => s.id);
        expect(ids).toContain('personnel.deleted_handles');
        expect(ids.indexOf('people_ops.v16')).toBeGreaterThan(ids.indexOf('personnel.deleted_handles'));
        for (const s of [deletedHandlesStep, peopleOpsV16Step]) expect(s).toMatchObject({ release: '16.0', owedSources: [] });
        expect(releaseNoticeTagReach('hr')).toEqual({ kind: 'module', moduleKey: 'hr' });
        expect(releaseNoticeTagReach('roles')).toEqual({ kind: 'always' });
    });
});

describe('people_ops.v16: the owners who could not hold their case', () => {
    it('finds exactly them, with the reason, in this org only', async () => {
        const store = makeRowStore(seed());
        const found = await invalidCaseOwners(read(store), ORG);
        expect(found.map((f) => f.caseId).sort()).toEqual(INVALID);
        const why = Object.fromEntries(found.map((f) => [f.caseId, f.why]));
        expect(why).toEqual({
            [id(2)]: 'own_case', [id(3)]: 'own_case', [id(4)]: 'no_permission', [id(5)]: 'no_permission', [id(9)]: 'no_permission',
            [id(6)]: 'gone', [id(7)]: 'gone',
        });
    });

    it('the dry run counts them and writes nothing', async () => {
        const store = makeRowStore(seed());
        const out = await peopleOpsV16Step.plan({ org, db: read(store) });
        expect(store.writes()).toEqual([]);
        expect(out.carried).toBe(7);
        expect(out.defaulted.map((d) => d.what)).toEqual([
            "2 case owners were the case's own subject or applicant: to be left Unclaimed; in a dry run nothing is cleared",
            '3 case owners held no HR permission: to be left Unclaimed; in a dry run nothing is cleared',
            '2 case owners had left or were not members: to be left Unclaimed; in a dry run nothing is cleared',
        ]);
        expect(out.notices.find((n) => n.key === CASEWORK_KEY)!.body).toContain("7 cases whose owner wasn't allowed to keep them were left Unclaimed.");
        for (const n of INVALID) expect(store.tables.hr_applications.find((r) => r.id === n)!.assigned_recruiter_id).not.toBeNull();
    });

    it('apply clears each one (one line on the case), keeps the rest and another org\'s, and counts what it cleared', async () => {
        const store = makeRowStore(seed());
        const out = await peopleOpsV16Step.apply!({ org, db: read(store), write: write(store) }, noPlan);
        expect(out.carried).toBe(7);
        for (const n of [2, 3, 4, 5, 6, 7, 9]) {
            expect(ownerOf(store, n), `case ${n}`).toBeNull();
            expect(store.tables.hr_application_logs.filter((l) => l.application_id === id(n))).toEqual([
                expect.objectContaining({ organization_id: ORG, user_id: null, entry_kind: 'system', internal: true, message: UNCLAIMED_LINE }),
            ]);
        }
        expect([ownerOf(store, 1), ownerOf(store, 8), ownerOf(store, 10), ownerOf(store, 13)]).toEqual([U.recruiter, U.banDesk, U.admin, U.member]);
        expect(store.tables.hr_application_logs).toHaveLength(7);
        expect(out.notices.find((n) => n.key === CASEWORK_KEY)!.body).toContain("7 cases whose owner wasn't allowed to keep them were left Unclaimed.");
        // A re-run finds nothing more to clear.
        const again = await peopleOpsV16Step.apply!({ org, db: read(store), write: write(store) }, out);
        expect(again.carried).toBe(0);
        expect(again.notices.find((n) => n.key === CASEWORK_KEY)!.body).not.toContain('Unclaimed');
    });

    it('a case claimed since the read is left as it is: the clear is guarded on the owner read', async () => {
        const store = makeRowStore(seed());
        const found = await invalidCaseOwners(read(store), ORG);
        store.tables.hr_applications.find((r) => r.id === id(4))!.assigned_recruiter_id = U.recruiter;
        expect(await clearInvalidOwners(write(store), ORG, found, new Date(RUN).toISOString())).toBe(6);
        expect(ownerOf(store, 4)).toBe(U.recruiter);
    });

    it('throws on a missing org before touching the database', async () => {
        const store = makeRowStore(seed());
        await expect(invalidCaseOwners(read(store), '')).rejects.toThrow(/organizationId is required/);
        await expect(clearInvalidOwners(write(store), '', [], '')).rejects.toThrow(/organizationId is required/);
        expect(store.calls).toEqual([]);
    });
});

describe('personnel.deleted_handles', () => {
    it('the dry run counts the deleted accounts still holding a handle, a handle change or a display name, and writes nothing', async () => {
        const store = makeRowStore(seed());
        const out = await deletedHandlesStep.plan({ org, db: read(store) });
        expect(out.carried).toBe(2);
        expect(out.notices).toEqual([]);
        expect(store.writes()).toEqual([]);
    });

    it('apply clears them, never a live member or another org\'s, and a re-run clears nothing', async () => {
        const store = makeRowStore(seed());
        const out = await deletedHandlesStep.apply!({ org, db: read(store), write: write(store) }, noPlan);
        expect(out.carried).toBe(2);
        const u = (uid: number) => store.tables.users.find((r) => r.id === uid)!;
        expect(u(50)).toMatchObject({ rsi_handle: '', display_name: null, rsi_handle_pending: null, rsi_verification_code: null });
        expect(u(52)).toMatchObject({ rsi_handle: '', rsi_handle_pending: null, rsi_verification_code: null });
        expect(u(53)).toMatchObject({ rsi_handle: 'Live', display_name: 'Still here' });
        expect(u(60)).toMatchObject({ rsi_handle: 'Elsewhere' });
        expect(await countDeletedHandles(read(store), ORG)).toBe(0);
        expect((await deletedHandlesStep.apply!({ org, db: read(store), write: write(store) }, out)).carried).toBe(0);
    });

    it('it clears exactly the set v16\'s deleteUser clears going forward (DELETED_ACCOUNT_CLEARS), never the Discord id', async () => {
        const store = makeRowStore(seed());
        await deletedHandlesStep.apply!({ org, db: read(store), write: write(store) }, noPlan);
        const patches = store.writes().filter((c) => c.table === 'users' && c.verb === 'update').map((c) => c.rows?.[0]);
        expect(patches).toEqual([{ ...DELETED_ACCOUNT_CLEARS }]);
        expect(Object.keys(DELETED_ACCOUNT_CLEARS)).not.toContain('discord_id');
    });
});

describe('the notices', () => {
    it('every draft is one the runner accepts, on its tag and audience, counts and a link, never a name or an em dash', async () => {
        const store = makeRowStore(seed());
        const out = await peopleOpsV16Step.plan({ org, db: read(store) });
        expect(out.notices.map((d) => [d.module, d.key, d.audiencePermission])).toEqual([
            ['hr', RECRUITMENT_KEY, 'hr:admin'],
            ['hr', CASEWORK_KEY, 'hr:recruiter'],
            ['hr', PROBATION_KEY, 'hr:manager'],
            ['hr', TRANSFERS_KEY, 'hr:manager'],
            ['roles', BAN_APPEALS_KEY, 'admin:user:ban'],
            ['roles', CASE_PERMISSIONS_KEY, 'admin:config:roles'],
            ['roles', FORMER_MEMBER_KEY, 'admin:access'],
            ['hr', CLEARANCE_KEY, 'admin:user:manage_clearance'],
        ]);
        for (const d of out.notices) {
            expect(releaseNoticeDraftProblems(d), d.key).toEqual([]);
            expect(d.body.startsWith('When v16 arrived'), d.key).toBe(true);
            expect(`${d.title} ${d.body}`).not.toMatch(/—|Kestrel|Recruiters|Ban desk/);
            expect(d.action ?? null).toBeNull();
        }
        const body = (key: string) => out.notices.find((d) => d.key === key)!.body;
        expect(body(RECRUITMENT_KEY)).toContain("5 open applications were placed on a pipeline named after v15's statuses.");
        expect(body(PROBATION_KEY)).toContain('2 members on probation were carried over. None had a sponsor yet.');
        expect(body(TRANSFERS_KEY)).toBe('When v16 arrived, 1 open transfer began waiting on its unit leads.');
        expect(body(BAN_APPEALS_KEY)).toContain('2 ban appeals became cases.');
        // Admin holds both new permissions (another org's grant is not counted).
        expect(body(CASE_PERMISSIONS_KEY)).toBe('When v16 arrived, opening sealed cases and acting on a case you are recused from became permissions of their own, and using either asks for a reason. They went to 1 permission set. Change them in Admin console › People › Permission sets.');
        // One live member holds a level 4+ clearance (the departed holder of level 5 is not counted).
        expect(body(CLEARANCE_KEY)).toMatch(/The first falls due on \d{1,2} [A-Z][a-z]+ \d{4}\.$/);
    });

    it('the conditional notices are written only when there is something to count', () => {
        const none: PeopleOpsCensus = {
            openApplications: 0, anyCase: false, unclaimed: 0, probation: 0, openTransfers: 0, banAppeals: 0,
            newPermissionSets: 0, hrAdminSets: 0, reviewedClearanceHolders: 0,
        };
        const drafts = peopleOpsNotices(none, RUN);
        expect(drafts.map((d) => d.key)).toEqual([RECRUITMENT_KEY, CASE_PERMISSIONS_KEY, FORMER_MEMBER_KEY]);
        expect(drafts[0].body).toBe('When v16 arrived, recruitment moved onto a pipeline of stages. The stages are yours to rename, add or remove.');
        expect(drafts[1].body).toContain('They went to no permission set. Change them in');
        expect(peopleOpsNotices({ ...none, anyCase: true }, RUN).find((d) => d.key === CASEWORK_KEY)!.body)
            .toBe('When v16 arrived, every case was kept Routine, and sensitivity and recusal applied from then on.');
        expect(peopleOpsNotices({ ...none, anyCase: true, unclaimed: 1 }, RUN).find((d) => d.key === CASEWORK_KEY)!.body)
            .toContain("1 case whose owner wasn't allowed to keep it was left Unclaimed.");
    });

    it('the first yearly review falls due on the run day, a year on', () => {
        expect(firstReviewDue(RUN)).toBe('16 October 2027');
        expect(firstReviewDue(Date.parse('2026-01-31T23:00:00.000Z'))).toBe('31 January 2027');
    });
});
