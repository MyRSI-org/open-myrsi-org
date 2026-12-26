// A withheld row tells the ONE viewer the override would lift the case's kind, stage and why, and every other viewer's answer is
// byte-identical to before. This matrix is the proof's one body: the same rows, viewers and reads were run on the tree before the
// change (61756caf6: 34e27a92d + the open-everywhere WIP) and their answers frozen in tests/fixtures/recusalProjectionBefore.json;
// tests/recusalWithheldProjection.test.ts runs them again now and compares. Every handle and sealed cursor (new on every read by
// design) is written as <handle>; nothing else is normalised.
//
// It runs on tests/fixtures/peopleOpsReadsWorld (the test file wires lib/db/common to it).

import { ORG, U, CASE, NOW, W, ROLE, uuid, actor } from './peopleOpsReadsWorld';

export const OVERRIDE = 'hr:case:override_recusal';
/** An application by the subject (a member in the lead's squad), Routine, owned: the lead is recused from it. */
export const SUBJECT_APP = uuid(11);
export const IV_SUBJECT = 'cccccccc-4444-4444-8444-000000000004';
export const IV_SEALED = 'cccccccc-5555-4555-8555-000000000005';
export const DEPARTED = 63;

/** The rows the matrix adds to the reads world: the subject's application, two interviews, a departed member. */
export function addProjectionRows(): void {
    W.db.tables.hr_applications.push({
        id: SUBJECT_APP, organization_id: ORG, kind: 'application', sensitivity: 'routine', assigned_recruiter_id: U.owner,
        subject_user_id: null, linked_user_id: U.subject, complainant_user_id: null, complainant_withheld: false, outcome: null,
        ladder_stage: null, court_from_stage: null, ban_id: null, stage_due_at: null, stage_id: null, notes: 'Why I want in',
        vetting_data: null, applicant_name: 'Member Twenty', rsi_handle: 'handle20', applicant_discord_id: '1000000020',
        origin: 'self', source: 'member', internal: false, created_at: '2026-10-04T12:00:00.000Z', decided_at: null,
    });
    W.db.tables.hr_interviews.push(
        { id: IV_SUBJECT, application_id: SUBJECT_APP, template_id: null, interviewer_id: U.owner, scheduled_at: '2026-10-20T10:00:00.000Z', completed_at: null, status: 'scheduled' },
        { id: IV_SEALED, application_id: CASE.sealed, template_id: null, interviewer_id: U.owner, scheduled_at: '2026-10-19T10:00:00.000Z', completed_at: null, status: 'scheduled' },
    );
    W.db.tables.users.push({
        id: DEPARTED, organization_id: ORG, name: `Member ${DEPARTED}`, role_id: ROLE.member, unit_id: null,
        departed_at: '2026-01-01T00:00:00.000Z', deleted_at: null, discord_id: `10000000${DEPARTED}`,
    });
}

/** Every viewer whose answer must not change by one byte (call 1's list). */
export const OTHER_VIEWERS: Record<string, { userId: number; permissions: string[] }> = {
    // Recused (the lead heads the subject's squad), without the override.
    withheldNoOverride: actor(U.lead, ['hr:recruiter']),
    // A party (the complainant on every conduct case), holding the override: it never lifts a party.
    party: actor(U.complainant, ['hr:recruiter', OVERRIDE]),
    // The subject (and the subject's application's applicant), holding everything.
    subject: actor(U.subject, ['hr:recruiter', OVERRIDE, 'hr:case:break_glass']),
    // A Client by role id, holding everything.
    client: actor(U.client, ['hr:admin', OVERRIDE, 'hr:case:break_glass', 'admin:user:ban']),
    // A departed member, holding everything.
    departed: actor(DEPARTED, ['hr:admin', OVERRIDE, 'hr:case:break_glass']),
    // Withheld by tier (the Sealed case), not by recusal, holding the override.
    tierWithheld: actor(U.worker, ['hr:recruiter', OVERRIDE]),
};

/** The cases each viewer's file read is asked for, by handle and by id. */
export const FILE_CASES: readonly string[] = [CASE.overdue, CASE.restricted, CASE.sealed, CASE.appeal, SUBJECT_APP];

const HANDLE = /h1_[A-Za-z0-9_-]+/g;
export const normalised = (v: unknown): unknown => (v === undefined ? null : JSON.parse(JSON.stringify(v).replace(HANDLE, '<handle>')));

export interface MatrixReads {
    readCaseworkPage: (org: string, a: { userId: number; permissions: string[] }, q: never, now: number) => Promise<unknown>;
    readAllInterviewRows: (org: string, a: { userId: number; permissions: string[] }, q: never) => Promise<unknown>;
    readPeopleCase: (org: string, a: { userId: number; permissions: string[] }, caseId: string, before: null, now: number, by: 'id' | 'handle') => Promise<unknown>;
}

const BASE = { state: 'open', kind: null, tier: null, owner: null, search: null, limit: 25, after: null };

/** One viewer's answers: the register (open and closed), all interviews, and the file of each case by handle and by id. */
export async function answersOf(viewer: { userId: number; permissions: string[] }, reads: MatrixReads): Promise<unknown> {
    const out: Record<string, unknown> = {};
    out.registerOpen = normalised(await reads.readCaseworkPage(ORG, viewer, BASE as never, NOW));
    out.registerClosed = normalised(await reads.readCaseworkPage(ORG, viewer, { ...BASE, state: 'closed' } as never, NOW));
    out.interviews = normalised(await reads.readAllInterviewRows(ORG, viewer, {} as never));
    for (const id of FILE_CASES) {
        for (const by of ['handle', 'id'] as const) {
            let answer: unknown;
            try { answer = normalised(await reads.readPeopleCase(ORG, viewer, id, null, NOW, by)); } catch (e) { answer = { threw: String((e as Error).message) }; }
            out[`file:${id}:${by}`] = answer;
        }
    }
    return out;
}
