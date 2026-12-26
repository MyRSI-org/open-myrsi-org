// `member_casework?id=` (hr:recruiter, the map's gate): the Manage block's by-subject read on another member's record.
// The cases about that member (as subject or applicant), newest first, keyset-paged, through caseAccess. A withheld row
// here would name its subject, the one fact Sealed withholds, and tell a recused lead of every case about the member they
// command. So a withheld case is left out and nothing counts it (readReadableOnly): no meta, and `next` only when a
// further readable case exists. `next` leaves sealed for its viewer (lib/caseHandle.ts) and the handler takes back only a
// sealed one: dropping withheld rows after the read makes the scan's rounds (and, past the scan's ceiling, its rows)
// depend on where a withheld row sits, so a crafted raw `at|id` would test a uuid held from elsewhere (a fine's ledger
// line) against it. ONE null (the handler's 404) for an id that is not a member of this org; a viewer asking about
// themselves reads nothing (a case about you is never yours to list).

import { supabase } from '../common.js';
import { createdCursorOf, type CaseListRow, type CreatedCursor, type PeoplePage } from '../../peopleOpsReads.js';
import { sealCaseHandle } from '../../caseHandle.js';
import {
    CASE_LIST_SELECT, isId, oneOf, plainUuid, projectCasesAligned, quotedInstant, readReadableOnly, requireOrg, rowsOf, scoped,
    viewerOf, type CaseActor, type CaseListSource,
} from './common.js';
import { readCaseScope } from './access.js';

export const MEMBER_CASEWORK_MAX = 100;

export interface MemberCaseworkQuery { limit: number; before: CreatedCursor | null }

export async function readMemberCasework(
    organizationId: string,
    actor: CaseActor,
    memberId: number,
    q: MemberCaseworkQuery,
    nowMs: number = Date.now(),
): Promise<PeoplePage<CaseListRow> | null> {
    requireOrg('readMemberCasework', organizationId);
    if (!isId(memberId)) return null;
    const member = oneOf<{ id: number }>(await supabase.from('users').select('id')
        .eq('organization_id', organizationId).eq('id', memberId).maybeSingle(), 'the member');
    if (!member) return null;
    if (memberId === actor.userId) return { rows: [], meta: null, next: null };
    const scoping = await readCaseScope(organizationId, actor);
    if (!scoping) return { rows: [], meta: null, next: null };
    const limit = Math.min(Math.max(Math.trunc(q.limit) || 25, 1), MEMBER_CASEWORK_MAX);
    const page = await readReadableOnly<CaseListSource, CaseListRow, CreatedCursor>({
        limit,
        after: q.before,
        read: async (before, take) => {
            let query = supabase.from('hr_applications').select(CASE_LIST_SELECT).eq('organization_id', organizationId);
            query = scoped(query, scoping.scope).or(`subject_user_id.eq.${memberId},linked_user_id.eq.${memberId}`);
            if (before) {
                const t = quotedInstant(before.at);
                const id = plainUuid(before.id);
                query = query.or(`created_at.lt.${t},and(created_at.eq.${t},id.lt.${id})`);
            }
            return rowsOf<CaseListSource>(await query
                .order('created_at', { ascending: false })
                .order('id', { ascending: false })
                .limit(take), 'the member\'s cases');
        },
        project: async (rows) => (await projectCasesAligned(organizationId, actor, rows, nowMs, scoping.standing))
            .map((r) => (r && !r.withheld ? r : null)),
        cursorOf: (r) => ({ at: r.created_at, id: r.id }),
    });
    const next = page.next ? sealCaseHandle(viewerOf(organizationId, actor), 'member-casework-cursor', createdCursorOf({ createdAt: page.next.at, id: page.next.id })) : null;
    return { rows: page.rows, meta: null, next, ...(page.unsure ? { unsure: true as const } : {}) };
}
