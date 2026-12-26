// =============================================================================
// The ledger search. Server-internal, outside the lib/db.ts barrel: getLedgerPage and exportLedgerCsv are its two
// callers.
// =============================================================================
// The search is the `q` beside the ledger's other filters. It matches an entry's reference (the deposit reference is
// the `memo` column), its memo in the reader's words (the `notes`, whose first line is the row's title), a payee typed
// as text, and the member it names (by display name or callsign, through the org's roster: live members only, never a
// departed one or another org's user). The screen marks the match where the row shows it (the title, the reference,
// the payee, the note when opened).
//
// THE BAR (lib/db/ledgerRedaction.ts, assertLedgerFilterForViewer's oracle argument): a page's rows, its size, hasMore,
// the cursor and the exact total must never depend on text the viewer may not see. A withheld row (an operation the
// viewer may not see) has its memo, notes and payee removed for them, so a match on any of those would say what the
// removed text held. So the match runs IN SQL, before the cap and the keyset, over the rows the viewer may match.
//
//   - The desk (finance:approve, isExemptViewer) sees every row whole, and searches every column of every row (scope
//     `desk`).
//   - The manage bypass sees every operation (scope `every`): every linked row, a row with no link, and its own.
//   - Anyone else (scope `some`) searches a row's text only where that row is NOT withheld for them: no operation link
//     at all, their own row for its own counterparty (the redaction leaves them that row's memo and payee), or a row of
//     an operation they may see. A withheld row never matches, on any word, so the answer is the same whoever it names.
//   - The visible operations are decided THE SAME WAY the redaction decides them (visibleOperationIds, the one rule;
//     no copy of it in SQL) over the LEDGER_SEARCH_OPERATIONS_CAP most recent operations the ledger names (a heavy
//     search slowed the shared database), read once without the search text, and handed to the function as one array
//     (no URL bound, no in-list legs). Past the cap the answer says so (the gap `operations`, "Searched the latest
//     500 operations."): an older operation's rows are not searched by their withheld columns. It fails closed: an
//     operation whose read failed, came back over its cap or changed mid-read is not passed (its rows are
//     unsearchable by withheld columns) and the answer says the search was PARTIAL instead of a confident "no
//     matches". A partial answer never depends on the search text either.
//   - ONE DECISION per request: the plan hands what it decided (`decision`) to the redaction, which uses it for
//     every operation the plan asked about instead of reading visibility a second time. A second read could
//     disagree (a clearance raised between the two, a marker read that fails the second time) and hand back a row
//     that matched on its memo with the memo removed: the row's presence would say what the memo held. As a belt,
//     a searched page drops any row the redaction still withheld from a viewer who is not its payee, and says
//     partial.
//   - A row whose operation was purged (the link cleared, the source id still naming it) is withheld for everyone but
//     the desk and its payee, and so matches only for them.
//
// The text is sent as a regex literal (lib/pgrest.ts escapeRegexLiteral: every ASCII punctuation character escaped, so
// %, _, *, a comma, a parenthesis, a dot, a quote or a backslash is itself) and matched with `~*`, the operator
// PostgREST's imatch runs; it rides the request body as an argument, never inside a filter string. Its length and
// alphabet are checked before (lib/ledger.ts parseLedgerSearch: refused past 80, never cut).

import { supabase } from './common.js';
import { isExemptViewer, viewerReadsOperations, visibleOperationIds, type LedgerViewer, type LedgerVisibilityDecision } from './ledgerRedaction.js';
import { viewerCanSeeOperation } from '../opVisibility.js';
import { containsForOr, escapeRegexLiteral } from '../pgrest.js';
import { log as baseLog } from '../log.js';
import { pgCodeOf } from './search/text.js';
import type { ReadPace } from './readPace.js';
import type { LedgerSearchGap } from '../../types.js';
import { LEDGER_SEARCH_OPERATIONS_CAP } from '../ledger.js';

const log = baseLog.child({ module: 'db.ledgerSearch' });

/** The members a search may name (by name or callsign). Past it, the answer is partial. */
export const NAMED_MEMBER_CAP = 50;

/** Which rows the viewer may match (finance_ledger_search's p_scope). */
export type LedgerSearchScope = 'desk' | 'every' | 'some';

export interface LedgerSearch {
    /** As typed, trimmed (parseLedgerSearch). */
    readonly q: string;
    /** The text as a regex literal, matched with `~*` against the memo, the notes and a payee typed as text. */
    readonly pattern: string;
    /** The org's live members the text names: their rows match too. */
    readonly memberIds: readonly number[];
    /** Who is searching (their own row is theirs to match). */
    readonly viewerId: number;
    readonly scope: LedgerSearchScope;
    /** `some`: the operations the viewer may see, by the one rule; empty otherwise. */
    readonly visibleOps: readonly string[];
    /** Some rows could not be searched by their withheld columns (a read failed, too many members named, or past the operations cap). */
    readonly partial: boolean;
    /** Why, when partial: too many members named, a read that failed, more operations than the cap. Never the text's doing. */
    readonly gaps: readonly LedgerSearchGap[];
    /**
     * The visibility the plan decided, for the redaction of the same request (null: the plan read none, as for the desk
     * or the manage bypass, and the redaction reads as it always does).
     */
    readonly decision: LedgerVisibilityDecision | null;
}

/** The arguments finance_ledger_search takes for this search (exported for its tests). */
export function ledgerSearchArgs(organizationId: string, search: LedgerSearch) {
    return {
        p_org: organizationId,
        p_viewer: search.viewerId,
        p_scope: search.scope,
        p_ops: [...search.visibleOps],
        p_pattern: search.pattern,
        p_members: [...search.memberIds],
    };
}

/**
 * The rows a search may match, as a query the caller filters, orders and pages exactly as it does the ledger (the
 * function returns ledger rows, so every column, embed and filter of the plain read applies). `count` asks PostgREST
 * for the exact total of the filtered rows (Content-Range); the arguments ride the POST body, never the URL.
 */
export function searchedLedger(organizationId: string, search: LedgerSearch, select: string, count?: 'exact') {
    if (!organizationId) throw new Error('searchedLedger: organizationId is required');
    return supabase.rpc('finance_ledger_search', ledgerSearchArgs(organizationId, search), count ? { count } : undefined).select(select);
}

/** Whether this viewer sees even the most restricted operation: only the manage bypass does (the predicate decides). */
function seesEveryOperation(viewer: LedgerViewer): boolean {
    return viewerReadsOperations(viewer)
        && viewerCanSeeOperation({ clearanceLevel: Number.MAX_SAFE_INTEGER, limitingMarkers: [{ id: -1 }] }, viewer);
}

/** A display name the app does not show: none, or only spaces (toUser shows the Discord name for both). */
const NO_DISPLAY_NAME = 'or(display_name.is.null,display_name.imatch."^[[:space:]]*$")';

/**
 * The org's live members the text names, by display name (or the Discord name when none is set: the name the app
 * shows) or callsign. Ids only; they never leave the server. `cut` when more matched than NAMED_MEMBER_CAP.
 */
async function namedMembers(organizationId: string, q: string): Promise<{ ids: number[]; cut: boolean }> {
    const value = containsForOr(q);
    const byName = await supabase.from('users')
        .select('id')
        .eq('organization_id', organizationId)
        .is('deleted_at', null)
        .or(`display_name.imatch.${value},and(${NO_DISPLAY_NAME},name.imatch.${value})`)
        .order('id', { ascending: true })
        .limit(NAMED_MEMBER_CAP + 1);
    if (byName.error) throw byName.error;
    const bySign = await supabase.from('member_profiles')
        .select('user_id')
        .eq('organization_id', organizationId)
        .or(`callsign.imatch.${value}`)
        .order('user_id', { ascending: true })
        .limit(NAMED_MEMBER_CAP + 1);
    if (bySign.error) throw bySign.error;
    const ids = new Set<number>((byName.data ?? []).map((r) => (r as { id: number }).id));
    const signIds = (bySign.data ?? []).map((r) => (r as { user_id: number }).user_id).filter((id) => !ids.has(id));
    if (signIds.length > 0) {
        // A callsign names a member only while they are a live member of this org.
        const live = await supabase.from('users')
            .select('id')
            .eq('organization_id', organizationId)
            .is('deleted_at', null)
            .in('id', signIds.slice(0, NAMED_MEMBER_CAP + 1))
            .order('id', { ascending: true })
            .limit(NAMED_MEMBER_CAP + 1);
        if (live.error) throw live.error;
        for (const r of live.data ?? []) ids.add((r as { id: number }).id);
    }
    const sorted = [...ids].filter((id) => Number.isSafeInteger(id)).sort((a, b) => a - b);
    const cut = sorted.length > NAMED_MEMBER_CAP || (byName.data?.length ?? 0) > NAMED_MEMBER_CAP || (bySign.data?.length ?? 0) > NAMED_MEMBER_CAP;
    return { ids: sorted.slice(0, NAMED_MEMBER_CAP), cut };
}

/**
 * The LEDGER_SEARCH_OPERATIONS_CAP most recent operations of the org the ledger names (a link on at least one row), newest
 * created first, in one read of one more than the cap (under PostgREST's max-rows), and whether there were more (`cut`).
 * Read without the search text, so what it reads never depends on it. A read that fails throws: the caller fails closed.
 */
async function referencedOperations(organizationId: string): Promise<{ ids: string[]; cut: boolean }> {
    const { data, error } = await supabase.from('operations')
        .select('id, ledger_ref:treasury_ledger_entries!inner(id)')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(1, { referencedTable: 'ledger_ref' })
        .limit(LEDGER_SEARCH_OPERATIONS_CAP + 1);
    if (error) throw error;
    const ids = (data ?? []).map((r) => (r as { id: string }).id).filter((id) => typeof id === 'string');
    return { ids: ids.slice(0, LEDGER_SEARCH_OPERATIONS_CAP), cut: ids.length > LEDGER_SEARCH_OPERATIONS_CAP };
}

/**
 * The search for this viewer: the text, the members it names, the rows they may match, and the visibility it decided
 * (handed to the redaction of the same request). Never throws on a read that could not be made: it narrows (fail
 * closed) and says partial.
 */
export async function planLedgerSearch(organizationId: string, viewer: LedgerViewer, q: string, pace?: ReadPace): Promise<LedgerSearch> {
    if (!organizationId) throw new Error('planLedgerSearch: organizationId is required');
    if (!viewer || !Number.isSafeInteger(viewer.id)) throw new Error('planLedgerSearch: the viewer is required');
    const gaps = new Set<LedgerSearchGap>();
    let memberIds: number[] = [];
    try {
        const named = await namedMembers(organizationId, q);
        memberIds = named.ids;
        if (named.cut) gaps.add('names');
    } catch (err) {
        gaps.add('reads');
        log.warn('ledger search: the members it names could not be read; searched without them', { organizationId, code: pgCodeOf(err) });
    }
    const done = (scope: LedgerSearchScope, visibleOps: readonly string[], decision: LedgerVisibilityDecision | null): LedgerSearch => ({
        q, pattern: escapeRegexLiteral(q), memberIds, viewerId: viewer.id, scope, visibleOps,
        partial: gaps.size > 0, gaps: [...gaps].sort(), decision,
    });

    if (isExemptViewer(viewer)) return done('desk', [], null);
    if (!viewerReadsOperations(viewer)) return done('some', [], null);
    if (seesEveryOperation(viewer)) return done('every', [], null);

    // Fail closed: anything not decided visible is not passed, and the redaction withholds it without a second read.
    const asked = new Set<string>();
    const visible = new Set<string>();
    let order: string[];
    try {
        const referenced = await referencedOperations(organizationId);
        const named = referenced.ids;
        if (referenced.cut) gaps.add('operations');
        for (const id of named) asked.add(id);
        const undecided = new Set<string>();
        const seen = await visibleOperationIds(organizationId, named, viewer, undecided, pace);
        if (undecided.size > 0) gaps.add('reads');
        order = named.filter((id) => seen.has(id) && !undecided.has(id));
        for (const id of order) visible.add(id);
    } catch (err) {
        gaps.add('reads');
        asked.clear();
        visible.clear();
        order = [];
        log.warn('ledger search: the operations the ledger names could not be read; their rows were not searched', { organizationId, code: pgCodeOf(err) });
    }
    return done('some', order, { asked, visible });
}

/**
 * The belt behind the one decision: a searched answer never carries a row withheld from a viewer who is not its payee
 * (it could only have matched on text the viewer may not see). Such rows are dropped and the answer is partial.
 */
export function dropWithheldMatches<E extends { operationWithheld?: boolean; counterpartyUserId?: number | null }>(
    organizationId: string,
    entries: readonly E[],
    viewerId: number,
): { entries: E[]; dropped: number } {
    const kept = entries.filter((e) => !(e.operationWithheld === true && e.counterpartyUserId !== viewerId));
    const dropped = entries.length - kept.length;
    if (dropped > 0) log.warn('ledger search: a matched row came back withheld; dropped and said partial', { organizationId, userId: viewerId, dropped });
    return { entries: kept, dropped };
}

/** A row's place in the page's order, newest first: its time (to the microsecond) and then its id. */
export function compareNewestFirst(a: { time: string; id: string }, b: { time: string; id: string }): number {
    const ka = timeKey(a.time);
    const kb = timeKey(b.time);
    if (ka.ms !== kb.ms) return kb.ms - ka.ms;
    if (ka.micro !== kb.micro) return kb.micro - ka.micro;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** A timestamptz as PostgREST writes it: the instant (milliseconds) and the fraction's last three digits. */
function timeKey(t: string): { ms: number; micro: number } {
    const ms = Date.parse(t);
    const frac = /\.(\d+)/.exec(t)?.[1] ?? '';
    const micro = Number(frac.padEnd(6, '0').slice(3, 6)) || 0;
    return { ms: Number.isFinite(ms) ? ms : 0, micro };
}
