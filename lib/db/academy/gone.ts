// =============================================================================
// A member leaving closes their Academy work
// =============================================================================
// Called from every way a member leaves: the departure (lib/db/departure.ts recordDeparture), the deletion
// (lib/db/users.ts deleteUser), a permanent ban (lib/db/bans.ts createBan) and both wires that move a member to the
// Client ROLE ID (updateUser's role move and bulkDemoteUsersToClient). It
//   1. withdraws their active enrolments (enrolled, in progress), claim-first on that status, and resolves each one's
//      owed recommendation;
//   2. closes their pending asks for a place (`closed`, claim-first on `pending`) and resolves what is owed about them,
//      telling nobody (they left);
//   3. resolves every award still owed about them (an enrolment completed NOT AWARDED);
//   4. deletes their watches ("Tell me when it opens", "Remind me"): a permanent ban leaves the users row as it was, so
//      an intake opening must find no watch of theirs to tell.
// Every owed row ends `system:closed`. Completed enrolments and certificates stay: they are history. Each step runs even
// if one before it failed; any failure is thrown at the end so the caller logs it (every call site is best-effort).

import { supabase, handleSupabaseError } from '../common.js';
import { chunksOf } from '../exactReads.js';
import { runChunked, REORDER_CONCURRENCY } from '../reorder.js';
import { ACADEMY_CLOSED, closePendingAsks, resolveAwardOwed, resolveRecommended } from './notices.js';
import { signalAcademy } from './signal.js';

const PAGE = 500;
const MAX_PAGES = 40;
const ACTIVE = ['enrolled', 'in_progress'] as const;

export interface AcademyGoneResult { withdrawn: number; asksClosed: number; awardsResolved: number }

/** The member's active enrolments, keyset-paged on id to an EMPTY page. Throws on a failed read. */
async function activeEnrolmentIds(organizationId: string, memberId: number): Promise<string[]> {
    const ids: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) throw new Error('academyMemberGone: the enrolment listing did not end');
        let q = supabase.from('academy_enrollments').select('id')
            .eq('organization_id', organizationId).eq('student_id', memberId).in('status', [...ACTIVE]);
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error } = await q.order('id', { ascending: true }).limit(PAGE);
        handleSupabaseError({ error, message: 'Failed to read the member\'s enrolments' });
        const rows = (data ?? []) as Array<{ id: string }>;
        if (rows.length === 0) return ids;
        ids.push(...rows.map((r) => r.id));
        cursor = rows[rows.length - 1].id;
    }
}

/** Withdraw them (claim-first on the active statuses); the rows THIS call withdrew. */
async function withdrawActive(organizationId: string, memberId: number): Promise<Array<{ id: string; session_id: string }>> {
    const withdrawn: Array<{ id: string; session_id: string }> = [];
    for (const chunk of chunksOf(await activeEnrolmentIds(organizationId, memberId))) {
        const { data, error } = await supabase.from('academy_enrollments')
            .update({ status: 'withdrawn' })
            .eq('organization_id', organizationId).eq('student_id', memberId).in('id', chunk).in('status', [...ACTIVE])
            .select('id, session_id');
        handleSupabaseError({ error, message: 'Failed to withdraw the member\'s enrolments' });
        withdrawn.push(...((data ?? []) as Array<{ id: string; session_id: string }>));
    }
    return withdrawn;
}

/**
 * Close a leaving member's Academy work (see the file comment). `organizationId` is required (fail closed). Throws after
 * every step has run when any of them failed, so the caller's best-effort wrapper logs it.
 */
export async function academyMemberGone(organizationId: string, memberId: number): Promise<AcademyGoneResult> {
    if (!organizationId) throw new Error('academyMemberGone: organizationId is required');
    if (!Number.isSafeInteger(memberId) || memberId <= 0) throw new Error('academyMemberGone: a member id is required');
    const result: AcademyGoneResult = { withdrawn: 0, asksClosed: 0, awardsResolved: 0 };
    const failures: unknown[] = [];

    try {
        const withdrawn = await withdrawActive(organizationId, memberId);
        result.withdrawn = withdrawn.length;
        await runChunked(withdrawn, REORDER_CONCURRENCY, (e) => resolveRecommended(organizationId, e.id, ACADEMY_CLOSED));
        for (const sessionId of new Set(withdrawn.map((e) => e.session_id))) signalAcademy(organizationId, { kind: 'run', sessionId });
    } catch (err) { failures.push(err); }

    try {
        result.asksClosed = await closePendingAsks(organizationId, { studentId: memberId }, false);
    } catch (err) { failures.push(err); }

    try {
        result.awardsResolved = await resolveAwardOwed(organizationId, { memberId }, ACADEMY_CLOSED);
    } catch (err) { failures.push(err); }

    try {
        const { error } = await supabase.from('academy_course_watches').delete()
            .eq('organization_id', organizationId).eq('user_id', memberId);
        handleSupabaseError({ error, message: 'Failed to remove the member\'s watches' });
    } catch (err) { failures.push(err); }

    if (failures.length > 0) throw new Error(`academyMemberGone: ${failures.length} step(s) failed`, { cause: failures[0] });
    return result;
}
