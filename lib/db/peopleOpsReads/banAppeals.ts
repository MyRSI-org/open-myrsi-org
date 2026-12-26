// The core ban-appeal reads. `ban_appeals`: the console Bans page's list, newest first, keyset-paged; each appeal
// through caseAccess on its case, so a recused viewer's row is kept and withheld in place, and an appeal with no case
// yet is withheld too (fail closed: only its case can say who may read it). With the state facet on, a withheld appeal
// kept in place would answer its status, so then withheld appeals are left out and nothing counts them
// (readReadableOnly: no meta, `next` only when a further readable appeal exists). `ban_appeal?id=`: one appeal and its
// case in the same record shape as `people_case`, for the console while People Ops is off; a record the viewer reads
// withheld carries the appeal as the list's withheld row does (its age and a handle sealed for the viewer,
// lib/caseHandle.ts, never its id), never its ban or its decision, and only when `id=` was that handle. ONE null (the
// handler's 404) for an appeal that is missing, another org's, one the viewer may not see, or one they read withheld
// named by its raw id.

import { supabase } from '../common.js';
import { listMetaOf } from '../../listMeta.js';
import type { ListMeta } from '../../../types.js';
import { CASE_AUTH_SELECT, type CaseAuthRow } from '../caseAccess.js';
import { createdCursorOf, type BanAppealState, type CreatedCursor, type PeopleSubject } from '../../peopleOpsReads.js';
import { chunks, isId, oneOf, quotedInstant, readCaseNames, readReadableOnly, requireOrg, rowsOf, viewerOf, type CaseActor } from './common.js';
import { readCaseAccessMany } from './access.js';
import { sealCaseHandle, type CaseHandleViewer, type CaseNamedBy } from '../../caseHandle.js';
import { readPeopleCase, type PeopleCaseAnswer } from './case.js';

export const BAN_APPEALS_PAGE_MAX = 100;
const APPEAL_SELECT = 'id, ban_id, case_id, status, created_at, reviewed_at';

export interface BanAppealRow {
    id: number;
    withheld: false;
    banId: number;
    caseId: string;
    status: string;
    outcome: string | null;
    subject: PeopleSubject;
    createdAt: string;
    reviewedAt: string | null;
}
/** A withheld appeal: its age and a handle sealed for this viewer (kind `appeal`), never its id. */
export interface WithheldAppealRow { handle: string; withheld: true; createdAt: string }
export type BanAppealEntry = BanAppealRow | WithheldAppealRow;

interface AppealSource { id: number; ban_id: number; case_id: string | null; status: string; created_at: string; reviewed_at: string | null }

export interface BanAppealsQuery { state: BanAppealState | null; limit: number; before: CreatedCursor | null }

async function readCases(organizationId: string, ids: readonly string[]): Promise<Map<string, CaseAuthRow>> {
    const out = new Map<string, CaseAuthRow>();
    for (const chunk of chunks([...new Set(ids)])) {
        const rows = rowsOf<CaseAuthRow>(await supabase.from('hr_applications')
            .select(CASE_AUTH_SELECT)
            .eq('organization_id', organizationId)
            .eq('kind', 'ban_appeal')
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length), 'the appeals\' cases');
        for (const r of rows) out.set(r.id, r);
    }
    return out;
}

/** An appeal's case, embedded only when it is closed (the Pending facet's anti-join; `closed_case=is.null` keeps the rest). */
const CLOSED_CASE_EMBED = 'closed_case:hr_applications!organization_ban_appeals_case_fkey(outcome)';

/**
 * Up to `take` appeals, newest first, strictly before `before`. Pending is an appeal nobody has decided that can still be
 * decided: one whose case closed (its ban expired or was lifted outside the appeal) keeps status 'pending' and is left out.
 */
async function readAppealWindow(organizationId: string, state: BanAppealState | null, before: CreatedCursor | null, take: number): Promise<AppealSource[]> {
    let query = supabase.from('organization_ban_appeals').select(state === 'pending' ? `${APPEAL_SELECT}, ${CLOSED_CASE_EMBED}` : APPEAL_SELECT).eq('organization_id', organizationId);
    if (state) query = query.eq('status', state);
    if (state === 'pending') query = query.not('closed_case.outcome', 'is', null).is('closed_case', null);
    if (before) {
        if (!/^[1-9][0-9]{0,15}$/.test(before.id)) throw new Error('readBanAppealsPage: invalid cursor');
        const t = quotedInstant(before.at);
        query = query.or(`created_at.lt.${t},and(created_at.eq.${t},id.lt.${before.id})`);
    }
    return rowsOf<AppealSource>(await query.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(take), 'the ban appeals');
}

/** Each appeal through caseAccess on its case, aligned with `window`: its row, withheld, or null (not seen at all). */
async function projectAppeals(organizationId: string, actor: CaseActor, window: readonly AppealSource[]): Promise<Array<BanAppealEntry | null>> {
    const cases = await readCases(organizationId, window.map((a) => a.case_id).filter((id): id is string => typeof id === 'string'));
    const access = await readCaseAccessMany(organizationId, actor, [...cases.values()]);
    const visibleCaseIds = window.map((a) => a.case_id).filter((id): id is string => {
        const level = id ? access.get(id)?.level : undefined;
        return level === 'full' || level === 'row';
    });
    const names = visibleCaseIds.length > 0 ? await readCaseNames(organizationId, visibleCaseIds) : new Map();
    const viewer = viewerOf(organizationId, actor);
    return window.map((a): BanAppealEntry | null => {
        const c = a.case_id ? cases.get(a.case_id) : undefined;
        const level = c ? access.get(c.id)?.level : 'withheld';
        if (!c || level === 'withheld') return withheldAppeal(a, viewer);
        if (level !== 'full' && level !== 'row') return null;
        const name = names.get(c.id);
        return {
            id: a.id, withheld: false, banId: a.ban_id, caseId: c.id, status: a.status, outcome: c.outcome ?? null,
            subject: {
                userId: isId(c.subject_user_id) ? c.subject_user_id : null,
                name: name?.name ?? '',
                handle: name?.handle ?? null,
            },
            createdAt: a.created_at, reviewedAt: a.reviewed_at ?? null,
        };
    });
}

const appealCursorOf = (a: AppealSource): CreatedCursor => ({ at: a.created_at, id: String(a.id) });

/** A withheld appeal as it leaves: its age and a handle sealed for this viewer, never its id. */
const withheldAppeal = (a: { id: number; created_at: string }, viewer: CaseHandleViewer): WithheldAppealRow =>
    ({ handle: sealCaseHandle(viewer, 'appeal', String(a.id)), withheld: true, createdAt: a.created_at });

export async function readBanAppealsPage(organizationId: string, actor: CaseActor, q: BanAppealsQuery): Promise<{ rows: BanAppealEntry[]; meta: ListMeta | null; next: string | null; unsure?: true }> {
    requireOrg('readBanAppealsPage', organizationId);
    const limit = Math.min(Math.max(Math.trunc(q.limit) || 25, 1), BAN_APPEALS_PAGE_MAX);
    if (!q.state) {
        const read = await readAppealWindow(organizationId, null, q.before, limit + 1);
        const window = read.slice(0, limit);
        const aligned = await projectAppeals(organizationId, actor, window);
        const rows = aligned.filter((e): e is BanAppealEntry => e !== null);
        const last = window[window.length - 1];
        const cursor = read.length > limit && last ? createdCursorOf({ createdAt: last.created_at, id: last.id }) : null;
        return {
            rows,
            meta: rows.length === window.length ? listMetaOf(rows, limit, (r) => r.createdAt) : null,
            // A cursor names its appeal: it leaves sealed, readable or not (the handler takes back no raw one), never its id.
            next: cursor ? sealCaseHandle(viewerOf(organizationId, actor), 'appeals-cursor', cursor) : null,
        };
    }
    // The state facet: readable appeals only, uncounted.
    const page = await readReadableOnly<AppealSource, BanAppealEntry, CreatedCursor>({
        limit,
        after: q.before,
        read: (before, take) => readAppealWindow(organizationId, q.state, before, take),
        project: (window) => projectAppeals(organizationId, actor, window),
        cursorOf: appealCursorOf,
    });
    return {
        rows: page.rows,
        meta: null,
        next: page.next ? sealCaseHandle(viewerOf(organizationId, actor), 'appeals-cursor', createdCursorOf({ createdAt: page.next.at, id: page.next.id })) : null,
        ...(page.unsure ? { unsure: true as const } : {}),
    };
}

export interface BanAppealHead { id: number; withheld: false; banId: number; status: string; createdAt: string; reviewedAt: string | null }

export interface BanAppealRecord {
    /** The appeal as the list draws it: withheld (its id and age) whenever the case record is. */
    appeal: BanAppealHead | WithheldAppealRow;
    record: PeopleCaseAnswer;
}

/**
 * `by`: how the viewer named the appeal. Its case is read the same way, so an appeal read withheld answers only a handle
 * the viewer was given; by its raw id (a small integer anyone can count through) it is the ONE null.
 */
export async function readBanAppeal(organizationId: string, actor: CaseActor, appealId: number, by: CaseNamedBy = 'id'): Promise<BanAppealRecord | null> {
    requireOrg('readBanAppeal', organizationId);
    if (!isId(appealId)) return null;
    const a = oneOf<AppealSource>(await supabase.from('organization_ban_appeals').select(APPEAL_SELECT)
        .eq('organization_id', organizationId).eq('id', appealId).maybeSingle(), 'the appeal');
    if (!a || typeof a.case_id !== 'string') return null;
    const record = await readPeopleCase(organizationId, actor, a.case_id, null, Date.now(), by);
    // The lead view is a transfer's alone (an appeal's case never answers it): none here, as the subject's.
    if (!record || record.view === 'subject' || record.view === 'lead') return null;
    if (record.view === 'withheld') return { appeal: withheldAppeal(a, viewerOf(organizationId, actor)), record };
    return {
        appeal: { id: a.id, withheld: false, banId: a.ban_id, status: a.status, createdAt: a.created_at, reviewedAt: a.reviewed_at ?? null },
        record,
    };
}
