// `people_casework`: the casework register. Every filter runs in SQL over the cases the viewer may see at all
// (readCaseScope: never a case about them): the state, the kind partition, the owner and tier facets and the subject
// search. Open cases read overdue first, then the rest, each oldest first; decided cases newest first. The unfaceted
// register (the state partition, and the tier a withheld row already shows) projects every row through caseAccess and
// drops none, so its meta is honest: a withheld row is kept and counted in place with no payload, its handle in place of
// its id. Every `next` leaves sealed for its viewer (lib/caseHandle.ts), readable or not, and the handler takes back only
// a sealed one: a raw `band|at|id` is a 400, so no crafted cursor tests a held uuid against a withheld row's place by the
// keyset's (created_at, id) tie-break. Any other facet (kind, owner) or a search would answer a withheld row's hidden
// column by keeping it, so then withheld rows are left out and nothing counts them (readReadableOnly): the page carries
// no meta, its cursor is only ever a row the viewer was shown, and it says more only when a further readable row exists.

import { supabase } from '../common.js';
import { containsForOr } from '../../pgrest.js';
import { listMetaOf } from '../../listMeta.js';
import type { CaseKind, CaseTier } from '../../peopleOps.js';
import {
    caseworkCursorOf, type CaseRegisterEntry, type CaseworkBand, type CaseworkCursor, type CaseworkState, type OwnerFacet,
    type PeoplePage,
} from '../../peopleOpsReads.js';
import {
    CASE_LIST_SELECT, plainUuid, projectCases, projectCasesAligned, quotedInstant, readReadableOnly, requireOrg, rowsOf, scoped, viewerOf,
    type CaseActor, type CaseListSource, type CaseScope,
} from './common.js';
import { readCaseScope } from './access.js';
import { sealCaseHandle } from '../../caseHandle.js';

export interface CaseworkQuery {
    state: CaseworkState;
    kind: CaseKind | null;
    tier: CaseTier | null;
    owner: OwnerFacet | null;
    search: string | null;
    limit: number;
    after: CaseworkCursor | null;
}

/** A hard ceiling on one page (the kit's sizes are 25, 50 and 100). */
export const CASEWORK_PAGE_MAX = 100;

interface Placed { row: CaseListSource; band: CaseworkBand }

function readBand(organizationId: string, actor: CaseActor, scope: CaseScope, q: CaseworkQuery, band: CaseworkBand, after: { at: string; id: string } | null, take: number, asOfIso: string) {
    let query = supabase.from('hr_applications').select(CASE_LIST_SELECT).eq('organization_id', organizationId);
    query = scoped(query, scope);
    query = q.state === 'open'
        ? query.or('outcome.is.null,outcome.eq.referred_command')
        : query.not('outcome', 'is', null).neq('outcome', 'referred_command');
    if (q.kind) query = query.eq('kind', q.kind);
    if (q.tier) query = query.eq('sensitivity', q.tier);
    if (q.owner === 'me') query = query.eq('assigned_recruiter_id', actor.userId);
    else if (q.owner === 'none') query = query.is('assigned_recruiter_id', null);
    else if (typeof q.owner === 'number') query = query.eq('assigned_recruiter_id', q.owner);
    if (q.search) {
        // Escaped as a regex literal and quoted (lib/pgrest.ts containsForOr): nothing typed can change the filter.
        const v = containsForOr(q.search);
        query = query.or(`applicant_name.imatch.${v},rsi_handle.imatch.${v}`);
    }
    if (q.state === 'open') {
        query = band === 'o'
            ? query.lt('stage_due_at', asOfIso)
            : query.or(`stage_due_at.is.null,stage_due_at.gte.${quotedInstant(asOfIso)}`);
    }
    const asc = q.state === 'open';
    if (after) {
        const t = quotedInstant(after.at);
        const id = plainUuid(after.id);
        query = query.or(asc ? `created_at.gt.${t},and(created_at.eq.${t},id.gt.${id})` : `created_at.lt.${t},and(created_at.eq.${t},id.lt.${id})`);
    }
    return query.order('created_at', { ascending: asc }).order('id', { ascending: asc }).limit(take);
}

/** Up to `take` rows in the register's order, strictly after `after`, the bands split at the walk's first instant. */
async function readWindow(organizationId: string, actor: CaseActor, scope: CaseScope, q: CaseworkQuery, after: Omit<CaseworkCursor, 'asOf'> | null, take: number, asOfIso: string): Promise<Placed[]> {
    const out: Placed[] = [];
    const bands: CaseworkBand[] = q.state === 'open' ? ['o', 'r'] : ['r'];
    for (const band of bands) {
        if (after && bands.indexOf(band) < bands.indexOf(after.band)) continue;
        const from = after && after.band === band ? after : null;
        const rows = rowsOf<CaseListSource>(await readBand(organizationId, actor, scope, q, band, from, take - out.length, asOfIso), 'the casework register');
        for (const row of rows) out.push({ row, band });
        if (out.length >= take) break;
    }
    return out;
}

const cursorOfPlaced = (p: Placed): Omit<CaseworkCursor, 'asOf'> => ({ band: p.band, at: p.row.created_at, id: p.row.id });

export async function readCaseworkPage(organizationId: string, actor: CaseActor, q: CaseworkQuery, nowMs: number = Date.now()): Promise<PeoplePage<CaseRegisterEntry>> {
    requireOrg('readCaseworkPage', organizationId);
    const limit = Math.min(Math.max(Math.trunc(q.limit) || 25, 1), CASEWORK_PAGE_MAX);
    const scoping = await readCaseScope(organizationId, actor);
    if (!scoping) return { rows: [], meta: listMetaOf([], limit), next: null };
    const { scope, standing } = scoping;
    // The bands split at the walk's first instant: a first page's now, carried in every cursor after it.
    const asOfIso = q.after?.asOf ?? new Date(nowMs).toISOString();

    if (!q.search && !q.kind && !q.owner) {
        const placed = await readWindow(organizationId, actor, scope, q, q.after, limit + 1, asOfIso);
        const window = placed.slice(0, limit);
        const projected = await projectCases(organizationId, actor, window.map((p) => p.row), nowMs, standing);
        const more = placed.length > limit;
        const last = window[window.length - 1];
        const cursor = more && last ? caseworkCursorOf(last.band, { createdAt: last.row.created_at, id: last.row.id }, asOfIso) : null;
        return {
            rows: projected.rows,
            // Every row in place, none dropped: the meta counts what the viewer was shown (withheld rows included).
            meta: projected.dropped === 0 ? listMetaOf(projected.rows, limit) : null,
            // A cursor names its row: it leaves sealed, readable or not (lib/caseHandle.ts), never its id or age.
            next: cursor ? sealCaseHandle(viewerOf(organizationId, actor), 'casework-cursor', cursor) : null,
        };
    }

    // A kind or owner facet, or a search: readable rows only, uncounted.
    const page = await readReadableOnly<Placed, CaseRegisterEntry, Omit<CaseworkCursor, 'asOf'>>({
        limit,
        after: q.after,
        read: (after, take) => readWindow(organizationId, actor, scope, q, after, take, asOfIso),
        project: (placed) => projectCasesAligned(organizationId, actor, placed.map((p) => p.row), nowMs, standing),
        cursorOf: cursorOfPlaced,
    });
    return {
        rows: page.rows,
        meta: null,
        next: page.next ? sealCaseHandle(viewerOf(organizationId, actor), 'casework-cursor', caseworkCursorOf(page.next.band, { createdAt: page.next.at, id: page.next.id }, asOfIso)) : null,
        ...(page.unsure ? { unsure: true as const } : {}),
    };
}
