// `people_ops_search?q=` (hr:recruiter, the map's gate): the cases whose subject matches, as Search Centre's People Ops
// results. Full access only: a case the viewer reads as a row, withheld or not at all is never a result and never
// counted. The match runs in SQL over the cases a reader path opens to the viewer in full (readCaseSearchScope: never one
// about them, never one they could only see as its row or withheld), newest first, and the rows recusal lowers are left
// out uncounted (readReadableOnly). `cut` says the results were cut: a further case the viewer reads in full exists past
// those sent, or the windows ran out before that could be told; never how many, and never moved by a case the viewer
// cannot read.

import { supabase } from '../common.js';
import { containsForOr } from '../../pgrest.js';
import type { CaseListRow } from '../../peopleOpsReads.js';
import type { CaseAccess } from '../../caseAccess.js';
import {
    CASE_LIST_SELECT, chunks as idChunks, plainUuid, projectCasesAligned, quotedInstant, readCaseNames, readReadableOnly, requireOrg, rowsOf, scoped,
    toCaseListRow, type CaseActor, type CaseListSource, type CaseScope,
} from './common.js';
import { readCaseAccessMany, readCaseSearchScope } from './access.js';
import { readMyRequests, type MyRequestRow } from './myRequests.js';
import { SEQUENCED } from '../readPace.js';

/** The results sent, and each window of matches read to find them (readReadableOnly reads up to READABLE_SCAN_ROUNDS). */
export const PEOPLE_SEARCH_RESULTS = 25;
export const PEOPLE_SEARCH_SCAN = 100;
/** Each side match's ceiling (openings, protocols, interviewers): it widens the case match, it is never a scan of its own. */
export const PEOPLE_SEARCH_SIDE = 50;

export interface PeopleOpsSearch { rows: CaseListRow[]; cut: boolean }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidsOf = (rows: readonly Record<string, unknown>[], key: string): string[] =>
    [...new Set(rows.map((r) => r[key]).filter((x): x is string => typeof x === 'string' && UUID.test(x)))];
const idsOf = (rows: readonly Record<string, unknown>[]): number[] =>
    [...new Set(rows.map((r) => r.id).filter((x): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0))];

/**
 * The cases a search reaches besides by their subject, an opening whose title matches (the cases on it) and an interview
 * whose protocol or interviewer matches (its case). Each is org-scoped (an interview has no org of its own: its protocol
 * and interviewer are this org's, and the case read that uses the ids is org-scoped and scoped to the viewer); strict, so
 * a failed side read throws rather than narrow the answer.
 */
async function sideMatches(organizationId: string, v: string): Promise<{ vacancies: string[]; cases: string[] }> {
    const [postings, protocols, people] = await Promise.all([
        supabase.from('hr_job_postings').select('id').eq('organization_id', organizationId)
            .or(`title.imatch.${v}`).order('id', { ascending: true }).limit(PEOPLE_SEARCH_SIDE),
        supabase.from('hr_interview_templates').select('id').eq('organization_id', organizationId)
            .or(`name.imatch.${v}`).order('id', { ascending: true }).limit(PEOPLE_SEARCH_SIDE),
        supabase.from('users').select('id').eq('organization_id', organizationId)
            .or(`name.imatch.${v},display_name.imatch.${v}`).order('id', { ascending: true }).limit(PEOPLE_SEARCH_SIDE),
    ]);
    const vacancies = uuidsOf(rowsOf<Record<string, unknown>>(postings, 'the openings searched'), 'id');
    const templateIds = idsOf(rowsOf<Record<string, unknown>>(protocols, 'the protocols searched'));
    const interviewerIds = idsOf(rowsOf<Record<string, unknown>>(people, 'the interviewers searched'));
    const arms = [
        ...(templateIds.length > 0 ? [`template_id.in.(${templateIds.join(',')})`] : []),
        ...(interviewerIds.length > 0 ? [`interviewer_id.in.(${interviewerIds.join(',')})`] : []),
    ];
    if (arms.length === 0) return { vacancies, cases: [] };
    const interviews = rowsOf<Record<string, unknown>>(await supabase.from('hr_interviews').select('application_id')
        .or(arms.join(','))
        .order('scheduled_at', { ascending: false, nullsFirst: false })
        .order('id', { ascending: false })
        .limit(PEOPLE_SEARCH_SCAN), 'the interviews searched');
    return { vacancies, cases: uuidsOf(interviews, 'application_id') };
}

/** The newest-first keyset: strictly after the last row of the previous window. */
type CreatedKey = { at: string; id: string };
const afterKey = (after: CreatedKey | null): string | null => (after
    ? `created_at.lt.${quotedInstant(after.at)},and(created_at.eq.${quotedInstant(after.at)},id.lt.${plainUuid(after.id)})`
    : null);

/**
 * One window of a search over the cases the viewer may read in full: the scope, the full-access narrowing, each match's
 * `or` arm group, strictly after the previous window's last row, newest first, at most `take` rows. The order and the cap
 * live here, beside the read, so the list-cap sweep (tests/listQueryCaps.test.ts) sees the read is bounded.
 */
async function searchWindow<T>(
    organizationId: string, select: string, scope: CaseScope, full: string | null,
    matches: readonly string[], ids: readonly string[] | null, after: CreatedKey | null, take: number,
): Promise<T[]> {
    let query = supabase.from('hr_applications').select(select).eq('organization_id', organizationId);
    query = scoped(query, scope);
    if (full !== null) query = query.or(full);
    if (ids !== null) query = query.in('id', [...ids]);
    for (const m of matches) query = query.or(m);
    const key = afterKey(after);
    if (key) query = query.or(key);
    return rowsOf<T>(await query
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(take), 'the case search');
}

export async function readPeopleOpsSearch(organizationId: string, actor: CaseActor, search: string, nowMs: number = Date.now()): Promise<PeopleOpsSearch> {
    requireOrg('readPeopleOpsSearch', organizationId);
    if (typeof search !== 'string' || search.trim() === '') throw new Error('readPeopleOpsSearch: a search is required');
    const scoping = await readCaseSearchScope(organizationId, actor);
    if (!scoping) return { rows: [], cut: false };
    const v = containsForOr(search);
    const side = await sideMatches(organizationId, v);
    const arms = [
        `applicant_name.imatch.${v}`, `rsi_handle.imatch.${v}`,
        ...(side.vacancies.length > 0 ? [`vacancy_id.in.(${side.vacancies.join(',')})`] : []),
        ...(side.cases.length > 0 ? [`id.in.(${side.cases.join(',')})`] : []),
    ];
    // Full-access rows only, uncounted: a row recusal lowers is left out and takes no place, and `cut` is told by a further
    // full row (or windows that ran out), never by how many rows were scanned.
    const page = await readReadableOnly<CaseListSource, CaseListRow, CreatedKey>({
        limit: PEOPLE_SEARCH_RESULTS,
        window: PEOPLE_SEARCH_SCAN,
        after: null,
        read: (after, take) => searchWindow<CaseListSource>(
            organizationId, CASE_LIST_SELECT, scoping.scope, scoping.full, [arms.join(',')], null, after, take),
        project: async (rows) => (await projectCasesAligned(organizationId, actor, rows, nowMs, scoping.standing))
            .map((r) => (r !== null && !r.withheld && r.level === 'full' ? r : null)),
        cursorOf: (r) => ({ at: r.created_at, id: r.id }),
    });
    return { rows: page.rows, cut: page.next !== null || page.unsure };
}

// ── The cases a search finds ─────────────────────────────────────────────────────────────────────────────────────
// The Search page's `case` kind, at a search's pace (one statement at a time, SEQUENCED) and to its depth: the matches among
// the cases a reader path opens to the viewer in full (readCaseSearchScope, in SQL: never one about them, never one they
// could only see as its row or withheld) are read newest first in windows of PostgREST's ceiling, decided by caseAccess
// (readCaseAccessMany, sequenced) and kept at FULL access only: a case recusal lowers is never a result, never counted and
// takes no place. Matched on what the row shows: the subject's name, their handle and the opening's title. Notes, logs and
// interviews never. `cut` (the group's `recent`) when a further full case exists past the CASE_SEARCH_READ - 1 kept, or the
// windows ran out before that could be told; never a claim about the rest.

/** Each window of matches a search reads (PostgREST's ceiling); a search keeps at most one fewer, peeking for one more. */
export const CASE_SEARCH_READ = 1000;
/** The columns a case is matched on (the row shows each): the subject's name and handle, the opening's title. */
export const CASE_SEARCH_COLUMNS: readonly string[] = Object.freeze(['hr_applications.applicant_name', 'hr_applications.rsi_handle', 'hr_job_postings.title']);
/** What a search reads of a case: the list's columns and the opening it was filed against. */
const CASE_SEARCH_SELECT = `${CASE_LIST_SELECT}, vacancy_id`;

export interface CaseFound { row: CaseListRow; opening: string | null }

/** The openings whose title holds this word, in the org; strict; a read that fills the ceiling throws (never a short arm). */
async function openingsHolding(organizationId: string, word: string): Promise<string[]> {
    const rows = rowsOf<Record<string, unknown>>(await supabase.from('hr_job_postings').select('id').eq('organization_id', organizationId)
        .or(`title.imatch.${containsForOr(word)}`).order('id', { ascending: true }).limit(CASE_SEARCH_READ), 'the openings searched');
    if (rows.length >= CASE_SEARCH_READ) throw new Error('searchCases: more openings match than one read holds');
    return uuidsOf(rows, 'id');
}

/** Each opening's title, org-scoped; strict. */
async function openingTitles(organizationId: string, ids: readonly string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const chunk of idChunks([...new Set(ids)])) {
        const rows = rowsOf<{ id: string; title: string | null }>(await supabase.from('hr_job_postings').select('id, title')
            .eq('organization_id', organizationId).in('id', chunk).order('id', { ascending: true }).limit(chunk.length), 'the openings\' titles');
        for (const r of rows) if (typeof r.title === 'string' && r.title.trim() !== '') out.set(r.id, r.title.trim());
    }
    return out;
}

/**
 * The cases this viewer reads in full that hold every word (in the subject's name or handle, or the opening's title), or the
 * ones among `ids` (the recents' re-check), newest first. One statement at a time. Strict.
 */
export async function searchCases(
    organizationId: string, actor: CaseActor, by: { words: readonly string[] } | { ids: readonly string[] }, nowMs: number = Date.now(),
): Promise<{ rows: CaseFound[]; cut: boolean }> {
    requireOrg('searchCases', organizationId);
    const scoping = await readCaseSearchScope(organizationId, actor, SEQUENCED);
    if (!scoping) return { rows: [], cut: false };
    const matches: string[] = [];
    let ids: string[] | null = null;
    if ('ids' in by) {
        ids = by.ids.filter((id) => UUID.test(id));
        if (ids.length === 0) return { rows: [], cut: false };
    } else {
        if (by.words.length === 0) throw new Error('searchCases: a word is required');
        for (const w of by.words) {
            const openings = await openingsHolding(organizationId, w);
            const v = containsForOr(w);
            matches.push([`applicant_name.imatch.${v}`, `rsi_handle.imatch.${v}`, ...(openings.length > 0 ? [`vacancy_id.in.(${openings.join(',')})`] : [])].join(','));
        }
    }
    type Source = CaseListSource & { vacancy_id: string | null };
    type Kept = { withheld: false; source: Source; access: CaseAccess };
    const page = await readReadableOnly<Source, Kept, CreatedKey>({
        limit: CASE_SEARCH_READ - 1,
        window: CASE_SEARCH_READ,
        after: null,
        read: (after, take) => searchWindow<Source>(
            organizationId, CASE_SEARCH_SELECT, scoping.scope, scoping.full, matches, ids, after, take),
        project: async (rows) => {
            const access = await readCaseAccessMany(organizationId, actor, rows, scoping.standing, SEQUENCED);
            return rows.map((r): Kept | null => {
                const a = access.get(r.id);
                return a && a.level === 'full' ? { withheld: false, source: r, access: a } : null;
            });
        },
        cursorOf: (r) => ({ at: r.created_at, id: r.id }),
    });
    const full = page.rows;
    const names = full.length > 0 ? await readCaseNames(organizationId, full.map((k) => k.source.id)) : new Map<string, { name: string; handle: string | null }>();
    const vacancies = full.map((k) => k.source.vacancy_id).filter((v): v is string => typeof v === 'string' && UUID.test(v));
    const titles = vacancies.length > 0 ? await openingTitles(organizationId, vacancies) : new Map<string, string>();
    const rows = full.map(({ source: r, access }): CaseFound => ({
        row: toCaseListRow(r, access, names.get(r.id), nowMs),
        opening: r.vacancy_id ? titles.get(r.vacancy_id) ?? null : null,
    }));
    return { rows, cut: page.next !== null || page.unsure };
}

/**
 * The viewer's own requests a search finds (the "else self" of the \`case\` kind: \`people_my_requests\`, the self rule, at a
 * search's pace): what they asked (\`title\`) holding every word, or the ones among \`ids\`. \`saturated\`: a list of theirs
 * was cut at its own cap, so the words were applied to its newest rows only. Strict.
 */
export async function searchOwnRequests(
    organizationId: string, userId: number, by: { words: readonly string[] } | { ids: readonly string[] }, nowMs: number = Date.now(),
): Promise<{ rows: MyRequestRow[]; saturated: boolean }> {
    requireOrg('searchOwnRequests', organizationId);
    const mine = await readMyRequests(organizationId, userId, nowMs, SEQUENCED);
    const all = [...mine.open, ...mine.closed];
    const rows = 'ids' in by
        ? all.filter((r) => by.ids.includes(r.id))
        : all.filter((r) => r.title !== null && by.words.every((w) => (r.title as string).toLowerCase().includes(w.toLowerCase())));
    return { rows, saturated: mine.openMeta.saturated || mine.closedMeta.saturated };
}
