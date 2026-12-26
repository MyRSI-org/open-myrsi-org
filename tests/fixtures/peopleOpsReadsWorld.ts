// The row store is govReadsDb's (the real query chain, logic trees and regex search included); each test file wires it
// with.
//
//   vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

import { makeGovReadsDb, type GovReadsDb, type Row } from './govReadsDb';

export const ORG = 'org-1';
export const OTHER_ORG = 'org-2';
export const ROLE = { client: 1, member: 2 } as const;
export const U = {
    owner: 10, worker: 11, subject: 20, complainant: 21, lead: 30, banReader: 40, client: 50, applicant: 60, panellist: 61,
    other: 62, foreign: 99,
} as const;
export const UNIT = { wing: 100, squad: 101 } as const;
export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const CASE = {
    overdue: uuid(1), restricted: uuid(2), sealed: uuid(3), application: uuid(4), aboutWorker: uuid(5), appeal: uuid(6),
    closed: uuid(7), restrictedApp: uuid(8), foreign: uuid(9),
} as const;
/** Words that must never leave in a withheld row, a refusal or a search. */
export const SECRET = 'The allegation nobody outside the case may read';
export const VETTING = 'background check: nobody reads this here';
export const SUBJECT_NAME = 'Member Twenty';

export const actor = (userId: number, permissions: string[]) => ({ userId, permissions });

const DAY = 86_400_000;
export const NOW = Date.parse('2026-10-16T12:00:00.000Z');
const at = (d: number) => new Date(NOW - d * DAY).toISOString();

const member = (id: number, over: Row = {}): Row => ({
    id, organization_id: ORG, name: `Member ${id}`, role_id: ROLE.member, unit_id: null, departed_at: null, deleted_at: null,
    discord_id: `10000000${id}`, ...over,
});

const conduct = (id: string, over: Row = {}): Row => ({
    id, organization_id: ORG, kind: 'conduct', sensitivity: 'routine', assigned_recruiter_id: U.owner, subject_user_id: U.subject,
    linked_user_id: null, complainant_user_id: U.complainant, complainant_withheld: true, outcome: null, ladder_stage: 'reported',
    court_from_stage: null, ban_id: null, stage_due_at: at(-5), stage_id: null, notes: SECRET, vetting_data: VETTING,
    applicant_name: SUBJECT_NAME, rsi_handle: 'handle20', applicant_discord_id: '1000000020', origin: 'staff', internal: false,
    created_at: at(20), decided_at: null, ...over,
});

export interface ReadsWorld { db: GovReadsDb }
export const W: ReadsWorld = { db: makeGovReadsDb() };

export function resetWorld(): ReadsWorld {
    W.db = makeGovReadsDb({
        users: [
            member(U.owner), member(U.worker), member(U.subject, { unit_id: UNIT.squad }), member(U.complainant),
            member(U.lead, { unit_id: UNIT.wing }), member(U.banReader), member(U.client, { role_id: ROLE.client }),
            member(U.applicant), member(U.panellist), member(U.other), { ...member(U.foreign), organization_id: OTHER_ORG },
        ],
        units: [
            { id: UNIT.wing, organization_id: ORG, parent_unit_id: null, leader_id: null },
            { id: UNIT.squad, organization_id: ORG, parent_unit_id: UNIT.wing, leader_id: U.lead },
        ],
        hr_applications: [
            // Overdue (due five days ago), Routine, owned.
            conduct(CASE.overdue, { stage_due_at: at(5), created_at: at(30) }),
            conduct(CASE.restricted, { sensitivity: 'restricted', assigned_recruiter_id: null, created_at: at(25) }),
            conduct(CASE.sealed, { sensitivity: 'sealed', created_at: at(22) }),
            conduct(CASE.application, {
                kind: 'application', ladder_stage: null, subject_user_id: null, linked_user_id: U.applicant, complainant_user_id: null,
                complainant_withheld: false, assigned_recruiter_id: null, applicant_name: 'Applicant Sixty', rsi_handle: 'handle60',
                origin: 'self', source: 'member', stage_due_at: null, created_at: at(10),
            }),
            conduct(CASE.aboutWorker, { subject_user_id: U.worker, complainant_user_id: null, complainant_withheld: false,
                applicant_name: 'Member Eleven', rsi_handle: 'handle11', created_at: at(18) }),
            conduct(CASE.appeal, {
                kind: 'ban_appeal', sensitivity: 'restricted', ladder_stage: 'submitted', complainant_user_id: null, complainant_withheld: false,
                assigned_recruiter_id: null, ban_id: 7, origin: 'self', created_at: at(15),
            }),
            conduct(CASE.closed, { outcome: 'closed', decided_at: at(2), created_at: at(40) }),
            conduct(CASE.restrictedApp, {
                kind: 'application', sensitivity: 'restricted', ladder_stage: null, subject_user_id: null, linked_user_id: U.other,
                complainant_user_id: null, complainant_withheld: false, assigned_recruiter_id: null, applicant_name: 'Member Sixty Two',
                rsi_handle: 'handle62', origin: 'self', source: 'discord', stage_due_at: null, created_at: at(8),
            }),
            { ...conduct(CASE.foreign), organization_id: OTHER_ORG },
        ],
        hr_application_logs: [
            {
                id: 'aaaaaaaa-0000-4000-8000-000000000001', organization_id: ORG, application_id: CASE.overdue, user_id: U.complainant,
                action_type: 'entry', message: 'What I saw', entry_kind: 'statement', internal: false,
                statement_by_user_id: U.complainant, named_user_ids: [U.complainant, U.other], link_source: null, link_id: null,
                created_at: at(19), edited_at: null,
            },
            {
                id: 'aaaaaaaa-0000-4000-8000-000000000002', organization_id: ORG, application_id: CASE.overdue, user_id: U.owner,
                action_type: 'entry', message: 'INTERNAL: staff only', entry_kind: 'note', internal: true,
                statement_by_user_id: null, named_user_ids: null, link_source: null, link_id: null, created_at: at(18), edited_at: null,
            },
        ],
        hr_case_access: [],
        hr_case_glass: [],
        hr_case_overrides: [],
        organization_bans: [{ id: 7, organization_id: ORG, user_id: U.subject, banned_by: U.banReader }],
        organization_ban_appeals: [
            { id: 70, organization_id: ORG, ban_id: 7, case_id: CASE.appeal, status: 'pending', created_at: at(15), reviewed_at: null, statement: SECRET },
            { id: 71, organization_id: ORG, ban_id: 7, case_id: null, status: 'pending', created_at: at(1), reviewed_at: null, statement: SECRET },
        ],
        notifications: [],
        hr_interviews: [],
        hr_interview_panel: [],
        hr_job_postings: [],
        platform_banned_discord_ids: [],
    });
    return W;
}
resetWorld();

/** Add an owed row to the spine. */
export function owe(userId: number, source: string, over: Row = {}): void {
    const list = W.db.tables.notifications;
    list.push({
        id: list.length + 1, organization_id: ORG, user_id: userId, kind: 'action', resolved_at: null, source,
        source_id: 'x', type: `${source}_owed`, title: 'Something needs you', link: '?view=people-ops', created_at: at(1), ...over,
    });
}

/** Mark the subject's response asked on a case. */
export function askResponse(caseId: string): void {
    W.db.tables.hr_application_logs.push({
        id: 'aaaaaaaa-0000-4000-8000-000000000099', organization_id: ORG, application_id: caseId, user_id: U.owner,
        action_type: 'response_asked', message: 'Your response is asked.', entry_kind: 'system', internal: false,
        statement_by_user_id: null, named_user_ids: null, link_source: null, link_id: null, created_at: at(3), edited_at: null,
    });
}

export function mockCommon(actual: Record<string, unknown>) {
    return {
        ...actual,
        supabase: {
            from: (t: string) => W.db.client.from(t),
            rpc: (fn: string, args: Row) => W.db.client.rpc(fn, args),
        },
        getSystemRoles: async () => ({ client: { id: ROLE.client, name: 'Client' }, member: { id: ROLE.member, name: 'Member' } }),
        broadcastToOrg: () => Promise.resolve(),
    };
}
