// Kit History (`qm:list_issuances`) and Warehouse History (`warehouse:list_withdrawals`) searched and paged back. A page is
// newest first, keyset on (created_at, id) so a tie at one instant neither repeats nor skips a row; a member or item term
// is resolved to this org's member ids and line ids first, then filters the page in SQL, so the page's ListMeta is honest.
// A term that matches more than HISTORY_MATCH_MAX members or lines is refused in words rather than searched on a cut list.
// The term is never logged, audited or echoed.
import { supabase, handleSupabaseError } from './common.js';
import { refusedDenial } from '../errors.js';
import { escapeLikePattern, quoteFilterValue } from '../pgrest.js';

/** History's page sizes: the Pager's 25, 50 or 100; anything else is clamped into 1..100. */
export const HISTORY_PAGE_DEFAULT = 25;
export const HISTORY_PAGE_MAX = 100;
/** The most members, or lines, one term may match before it is refused (each id rides the page read's filter). */
export const HISTORY_MATCH_MAX = 200;
/** The longest term read (the FilterBar's field); a longer one is cut here. */
export const HISTORY_TERM_MAX = 100;

export const historyPageSize = (raw: unknown): number => {
    const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.trunc(raw) : HISTORY_PAGE_DEFAULT;
    return Math.min(Math.max(n, 1), HISTORY_PAGE_MAX);
};

const badPage = () => refusedDenial('That page is out of date. Start again from the top.', {
    auditEvent: 'logistics.history.cursor_refused', httpStatus: 400, clientCode: 'HISTORY_CURSOR',
});

/** The term as sent: none, or trimmed text up to HISTORY_TERM_MAX. Anything but text is refused (400). */
export function landHistoryTerm(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string') {
        throw refusedDenial('Search with words.', { auditEvent: 'logistics.history.term_refused', httpStatus: 400, clientCode: 'HISTORY_TERM' });
    }
    const term = raw.trim().slice(0, HISTORY_TERM_MAX).trim();
    return term === '' ? null : term;
}

const CURSOR_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A History cursor: the last row's created_at and id. Kit ids are numbers, withdrawal ids uuids. */
export interface HistoryCursor<I extends number | string> { before: string; beforeId: I }

/**
 * The cursor as sent: null for the first page; one that is not ours (a bad instant, an id of the wrong kind) is refused,
 * 400, never read as the first page (that would repeat page 1 under page 3's heading).
 */
export function landHistoryCursor(raw: unknown, idKind: 'number'): HistoryCursor<number> | null;
export function landHistoryCursor(raw: unknown, idKind: 'uuid'): HistoryCursor<string> | null;
export function landHistoryCursor(raw: unknown, idKind: 'number' | 'uuid'): HistoryCursor<number | string> | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'object' || Array.isArray(raw)) throw badPage();
    const { before, beforeId } = raw as Record<string, unknown>;
    if (typeof before !== 'string' || !CURSOR_TIME_RE.test(before) || !Number.isFinite(Date.parse(before))) throw badPage();
    if (idKind === 'number') {
        if (typeof beforeId !== 'number' || !Number.isSafeInteger(beforeId) || beforeId <= 0) throw badPage();
        return { before, beforeId };
    }
    if (typeof beforeId !== 'string' || !UUID_RE.test(beforeId)) throw badPage();
    return { before, beforeId: beforeId.toLowerCase() };
}

/** Rows strictly after the cursor in (created_at desc, id desc): older, or at the same instant with a lower id. */
export function afterHistoryCursor(cursor: HistoryCursor<number | string>): string {
    const at = quoteFilterValue(cursor.before);
    const id = quoteFilterValue(String(cursor.beforeId));
    return `created_at.lt.${at},and(created_at.eq.${at},id.lt.${id})`;
}

/** The page's `next`: the last row's key, only when a row was read past the page (the read asks for one more). */
export function nextHistoryCursor<I extends number | string>(read: ReadonlyArray<{ created_at: string; id: I }>, size: number): HistoryCursor<I> | null {
    if (read.length <= size) return null;
    const last = read[size - 1];
    return { before: last.created_at, beforeId: last.id };
}

const tooBroad = () => refusedDenial(`More than ${HISTORY_MATCH_MAX} members or items match that. Type more of the name.`, {
    auditEvent: 'logistics.history.search_too_broad', httpStatus: 400, clientCode: 'HISTORY_SEARCH_BROAD',
});

/** `%term%` with the LIKE characters escaped, for an `.ilike()` argument (parameterised, so never an `.or()` string). */
export const likeOf = (term: string): string => `%${escapeLikePattern(term)}%`;

type IdRead = PromiseLike<{ data: unknown; error: unknown }>;

/**
 * Each read's ids (each read asks for one past HISTORY_MATCH_MAX), refused when more than HISTORY_MATCH_MAX match in all: a
 * cut list would search part of the org.
 */
export async function idsMatching(reads: readonly IdRead[], message: string): Promise<number[]> {
    const answers = await Promise.all(reads);
    const ids = new Set<number>();
    for (const { data, error } of answers) {
        handleSupabaseError({ error: error as never, message });
        const rows = (data ?? []) as Array<{ id: unknown }>;
        for (const r of rows) if (typeof r.id === 'number' && Number.isSafeInteger(r.id)) ids.add(r.id);
    }
    if (ids.size > HISTORY_MATCH_MAX) throw tooBroad();
    return [...ids].sort((a, b) => a - b);
}

/** This org's members whose name or RSI handle holds the term (departed members too: their old rows are History). */
export function membersMatching(organizationId: string, term: string): Promise<number[]> {
    if (!organizationId) throw new Error('membersMatching: organizationId is required');
    const like = likeOf(term);
    const read = (col: 'name' | 'rsi_handle') => supabase.from('users').select('id')
        .eq('organization_id', organizationId).ilike(col, like).order('id', { ascending: true }).limit(HISTORY_MATCH_MAX + 1);
    return idsMatching([read('name'), read('rsi_handle')], 'Failed to search the members');
}

/** `col.in.(…)` arms for the page's `.or()`, one per non-empty id list; null when nothing matched at all. */
export function matchArms(arms: ReadonlyArray<readonly [string, readonly number[]]>): string | null {
    const live = arms.filter(([, ids]) => ids.length > 0).map(([col, ids]) => `${col}.in.(${ids.join(',')})`);
    return live.length === 0 ? null : live.join(',');
}
