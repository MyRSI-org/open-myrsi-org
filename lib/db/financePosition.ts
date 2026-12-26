// =============================================================================
// The reads behind the treasury screens.
// =============================================================================
// Server-internal, and NOT in the lib/db.ts barrel: only api/query.ts reaches it, through subsets that carry the
// Finances switch, the Client-role denial and (all but `finance_my`) a finance:* permission.
//
//   getFinancePosition   `finance_position` (finance:view) — held, committed, available, deposits waiting, where the
//                        money went over 30 days, the 30-day net and the 8-week comb. getLedgerPage `finance_ledger`
//                        (finance:view) — one page of the ledger, EVERY filter in SQL, with an exact total on the same
//                        filter, a keyset cursor, the reversal partners the page cut, a batch never split, and the
//                        balance after each entry in booking order (one account, booked, nothing else). getMyMoney
//                        `finance_my` (no permission: the caller's own money) — owed to me, paid in, waiting, my entries.
//                        While the Member set holds no finance:view "my" narrows for everyone without finance:view to the
//                        lines that are theirs and the claims they typed (mineOr); under Summary only the Member set also
//                        gets the org's totals and categories. getMemberMoney `finance_member` (finance:approve) — the
//                        same for another member; one 404 for the rest. getDeskForMember `finance_desk_member`
//                        (finance:approve) — what waits on the desk for one member, in SQL. getFinanceTreasurers
//                        `finance_treasurers` (any non-Client member) — who keeps the treasury, capped. getFinanceBooks
//                        `finance_books` (finance:manage) — who sees the money (the preset, the other sets, the holders).
//                        listReadyToSettle the `finances` bundle's ready list (finance:manage) — the op gate in SQL.
//
// THE RULES THEY KEEP.
//   - every ledger row returned passes lib/db/ledgerRedaction.ts for the READER (the desk exempt);
//   - no filter runs after a cap: a filter the viewer may not use (another member, an operation they cannot see) is
//     refused BEFORE any read, with the same answer whatever it would have matched, so a page's size never says what a
//     hidden row holds;
//   - every figure is a FinanceBlock: a read that failed, came back over its cap or changed mid-read is `unavailable`,
//     never a zero or an empty list; sums are SQL aggregates or exact reads (lib/db/exactReads.ts), so PostgREST's
//     1,000-row cut never trims one;
//   - held is EVERY account (archived ones included): an archive never drops money from the total.

import { supabase, getSystemRoles } from './common.js';
import { toLedgerEntry, toTreasuryAccount } from './mappers.js';
import { LEDGER_SELECT, ACCOUNT_COLS, MAX_PENDING_DESK, MAX_RECEIVABLES, entryNamesMember, listPendingLedgerEntries, listReceivables, readOrgSlug } from './finances.js';
import { readMemberSetReads, readServiceFeeAccount, readSummaryBooks, readsLedgerWhole } from './financeBooks.js';
import { listMetaOf } from '../listMeta.js';
import { readExactly, countExactly, chunksOf, IN_LIST_CHUNK } from './exactReads.js';
import { SEQUENCED } from './readPace.js';
import { redactLedgerForViewer, visibleOperationIds, isExemptViewer, type LedgerViewer } from './ledgerRedaction.js';
import { dropWithheldMatches, planLedgerSearch, searchedLedger, type LedgerSearch } from './ledgerSearch.js';
import { usersHoldingPermission } from './permissionHolders.js';
import { markerGateOf, unheldMarkerEmbed, applyMarkerGate } from './markerGate.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { CURSOR_TIMESTAMP_RE } from '../requestStates.js';
import {
    LEDGER_BOOKED_STATUSES, LEDGER_PAGE_MAX, MY_LEDGER_PAGE, parseLedgerSearch,
    isLedgerCategory, isLedgerSource, isLedgerEntryType, isLedgerStatusFilter, isLedgerCategoryFilter, isTreasuryAccountType,
} from '../ledger.js';
import { HAS_MONEY_SQL } from '../settlementPlan.js';
import { OP_MARKING_COLS, isClassifiedOpRow, type OpMarkingRow } from '../operations/classified.js';
import { log as baseLog } from '../log.js';
import { pgCodeOf, rowsOrThrow } from './search/text.js';
import type { Tables } from './rows.js';
import type {
    FinanceBlock, FinancePosition, FinanceCommitment, FinanceRollupLine, FinanceWeek, TreasuryHeldAccount, MoneyCount,
    LedgerEntry, LedgerEntryType, LedgerPage, LedgerCursor, LedgerStatusFilter, LedgerCategoryFilter, LedgerSearchFacts, LedgerSearchGap,
    FinanceMoney, FinanceMy, DepositTarget, FinanceBooks, FinanceBooksSummary, FinanceDeskForMember, FinanceReadingSet, FinanceTreasurers,
    ReadyToSettlePage, ReadyToSettleOp,
} from '../../types.js';

const log = baseLog.child({ module: 'db.financePosition' });

type LedgerRow = Parameters<typeof toLedgerEntry>[0];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/** An org keeps a handful of accounts; past this the held figure is unavailable, never a part. */
export const HELD_ACCOUNT_CAP = 500;
/** Rows a set-returning function may answer before PostgREST's 1,000-row cut could trim it: past it, unavailable. */
export const FUNCTION_ROW_CAP = 900;
/** A member's own rows summed exactly (owed, paid in, waiting); past it the figure is unavailable. */
export const MONEY_SUM_CAP = 5_000;
/** A settlement batch completing a page: at most this many rows past the page (2,000 crew + its costs), then it splits. */
export const BATCH_EXTENSION_MAX = 2_100;
const BATCH_EXTENSION_CHUNK = 200;
/** The ready-to-settle band (oldest first) and the other permission sets listed beside the preset. */
export const READY_OPS_CAP = 50;
export const READING_SETS_CAP = 50;
/** The comb's weeks: the current ISO week and the seven before it. */
export const COMB_WEEKS = 8;
/** "Where it went": the last 30 days. */
export const WHERE_IT_WENT_DAYS = 30;

const ok = <T>(data: T): FinanceBlock<T> => ({ state: 'ok', data });
const UNAVAILABLE: FinanceBlock<never> = Object.freeze({ state: 'unavailable' as const });

/** A figure read on its own: a throw is `unavailable` (and a warning), never a zero. */
async function block<T>(what: string, organizationId: string, read: () => Promise<T>): Promise<FinanceBlock<T>> {
    try {
        return ok(await read());
    } catch (err) {
        log.warn(`treasury read unavailable: ${what}`, { organizationId, err });
        return UNAVAILABLE;
    }
}

function assertScope(organizationId: string, viewer: LedgerViewer, fn: string): void {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    if (!viewer || typeof viewer.id !== 'number' || !Number.isSafeInteger(viewer.id)) throw new Error(`${fn}: the viewer is required`);
}

const num = (v: unknown, what: string): number => {
    const n = typeof v === 'string' ? Number(v) : v;
    if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(`${what}: not a number`);
    return n;
};

// ── Held, committed, rolled up ──────────────────────────────────────────────────────────────────────

async function readHeld(organizationId: string): Promise<{ total: number; accounts: TreasuryHeldAccount[] }> {
    const rows = await readExactly<Tables<'treasury_accounts'>>("the treasury's accounts", HELD_ACCOUNT_CAP,
        () => supabase.from('treasury_accounts').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => supabase.from('treasury_accounts').select(ACCOUNT_COLS).eq('organization_id', organizationId)
            .order('id', { ascending: true }).range(from, to));
    const accounts = rows.map(toTreasuryAccount).map((a): TreasuryHeldAccount => ({
        id: a.id, name: a.name, type: a.type, gameHandle: a.gameHandle, balance: a.balanceCached, isActive: a.isActive,
    }));
    return { total: accounts.reduce((t, a) => t + a.balance, 0), accounts };
}

/** The names of operations the caller already passed through the op gate. In-org; ids in chunks. */
async function readOperationNames(organizationId: string, ids: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const chunk of chunksOf(ids, IN_LIST_CHUNK)) {
        const { data, error } = await supabase.from('operations').select('id, name').eq('organization_id', organizationId).in('id', chunk)
            .order('id', { ascending: true }).limit(IN_LIST_CHUNK);
        if (error) throw error;
        for (const r of (data ?? []) as Array<{ id: string; name: string | null }>) if (typeof r.name === 'string') out.set(r.id, r.name);
    }
    return out;
}

type CommitmentRow = { entry_type: unknown; source: unknown; source_id: unknown; operation_uuid: unknown; entries: unknown; total: unknown; oldest: unknown };

async function readCommitmentRows(organizationId: string): Promise<CommitmentRow[]> {
    const { data, error } = await supabase.rpc('finance_commitments', { p_org: organizationId });
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error('finance_commitments: no rows');
    if (data.length > FUNCTION_ROW_CAP) throw new Error(`finance_commitments: ${data.length} groups, over ${FUNCTION_ROW_CAP}`);
    return data as CommitmentRow[];
}

/**
 * The pending money out (018 `finance_commitments`). A settlement's payouts are one line per operation; for a reader
 * who may not see that operation the line keeps its amount and count and loses its id (the redaction's rule, the same
 * helper). The desk is exempt and gets the id even of a deleted operation (its kept source id).
 */
async function readCommitted(organizationId: string, viewer: LedgerViewer): Promise<{ total: number; lines: FinanceCommitment[] }> {
    const rows = await readCommitmentRows(organizationId);
    const exempt = isExemptViewer(viewer);
    const opIds = rows.filter((r) => r.entry_type === 'payout' && r.source === 'operation' && typeof r.operation_uuid === 'string')
        .map((r) => r.operation_uuid as string);
    // The op gate for every reader, the desk included: the desk keeps the id (the redaction's exemption), but an
    // operation's NAME goes only to a reader who may see it.
    const visible = opIds.length === 0 ? new Set<string>() : await visibleOperationIds(organizationId, opIds, viewer);
    const names = await readOperationNames(organizationId, [...visible]);
    const nameOf = (id: string | null): string | null => (id !== null && visible.has(id) ? names.get(id) ?? null : null);
    const lines = rows.map((r): FinanceCommitment => {
        if (r.entry_type !== 'withdrawal' && r.entry_type !== 'payout') throw new Error('finance_commitments: an unknown entry type');
        if (typeof r.oldest !== 'string') throw new Error('finance_commitments: a group with no oldest row');
        const base = {
            entryType: r.entry_type as 'withdrawal' | 'payout',
            source: isLedgerSource(r.source) ? r.source : null,
            entries: num(r.entries, 'finance_commitments entries'),
            total: num(r.total, 'finance_commitments total'),
            oldest: r.oldest,
        };
        if (!(r.entry_type === 'payout' && r.source === 'operation')) {
            return { ...base, operationId: null, operationName: null, operationWithheld: false, operationDeleted: false };
        }
        const live = typeof r.operation_uuid === 'string' ? r.operation_uuid : null;
        if (exempt) {
            return { ...base, operationId: live ?? (typeof r.source_id === 'string' ? r.source_id : null), operationName: nameOf(live), operationWithheld: false, operationDeleted: live === null };
        }
        if (live !== null && visible.has(live)) return { ...base, operationId: live, operationName: nameOf(live), operationWithheld: false, operationDeleted: false };
        return { ...base, operationId: null, operationName: null, operationWithheld: true, operationDeleted: false };
    });
    return { total: lines.reduce((t, l) => t + l.total, 0), lines };
}

type RollupRow = { bucket: unknown; category: unknown; money_in: unknown; money_out: unknown; entries: unknown };

/** 018 `finance_rollup` over the booked set, from `since`, in one bucket or by ISO week. */
async function readRollup(organizationId: string, since: string, bucket: 'none' | 'week'): Promise<Array<{ bucket: string } & FinanceRollupLine>> {
    const { data, error } = await supabase.rpc('finance_rollup', { p_org: organizationId, p_since: since, p_bucket: bucket });
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error('finance_rollup: no rows');
    if (data.length > FUNCTION_ROW_CAP) throw new Error(`finance_rollup: ${data.length} lines, over ${FUNCTION_ROW_CAP}`);
    return (data as RollupRow[]).map((r) => {
        if (typeof r.bucket !== 'string') throw new Error('finance_rollup: a line with no bucket');
        if (r.category !== null && !isLedgerCategory(r.category)) throw new Error('finance_rollup: an unknown category');
        return {
            bucket: r.bucket,
            category: r.category === null ? 'unsorted' as const : r.category,
            moneyIn: num(r.money_in, 'finance_rollup money_in'),
            moneyOut: num(r.money_out, 'finance_rollup money_out'),
            entries: num(r.entries, 'finance_rollup entries'),
        };
    });
}

/** The Monday (UTC) of the ISO week `ms` falls in, as YYYY-MM-DD — the bucket 018's week roll-up names. */
export function isoWeekMonday(ms: number): string {
    const d = new Date(ms);
    const back = (d.getUTCDay() + 6) % 7;
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back)).toISOString().slice(0, 10);
}

/** The eight weeks of the comb, oldest first; a week the read found nothing in is zero (the read succeeded). */
export function combWeeks(rows: ReadonlyArray<{ bucket: string } & FinanceRollupLine>, now: number): FinanceWeek[] {
    const thisWeek = Date.parse(`${isoWeekMonday(now)}T00:00:00Z`);
    const weeks: FinanceWeek[] = [];
    for (let i = COMB_WEEKS - 1; i >= 0; i--) {
        const week = new Date(thisWeek - i * WEEK_MS).toISOString().slice(0, 10);
        const mine = rows.filter((r) => r.bucket === week);
        const moneyIn = mine.reduce((t, r) => t + r.moneyIn, 0);
        const moneyOut = mine.reduce((t, r) => t + r.moneyOut, 0);
        weeks.push({ week, moneyIn, moneyOut, net: moneyIn - moneyOut, entries: mine.reduce((t, r) => t + r.entries, 0) });
    }
    return weeks;
}

async function readDepositsWaiting(organizationId: string): Promise<MoneyCount & { oldest: string | null }> {
    const { data, error } = await supabase.rpc('finance_overview_stats', { p_org_id: organizationId });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] as Record<string, unknown> | undefined : undefined;
    if (!row) throw new Error('finance_overview_stats: no row');
    const entries = num(row.pending_deposits_count, 'pending deposits');
    const amount = num(row.pending_deposits_amount, 'pending deposits amount');
    if (entries === 0) return { amount, entries, oldest: null };
    const { data: first, error: e2 } = await supabase.from('treasury_ledger_entries')
        .select('created_at')
        .eq('organization_id', organizationId)
        .eq('status', 'pending')
        .eq('entry_type', 'deposit')
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(1);
    if (e2) throw e2;
    const oldest = (first ?? [])[0]?.created_at;
    if (typeof oldest !== 'string') throw new Error('pending deposits: the oldest could not be read');
    return { amount, entries, oldest };
}

/** Where the two roll-ups start: the thirty days of "where it went", and the Monday eight combs back. */
function rollupWindows(now: number): { since: string; combStart: string } {
    return {
        since: new Date(now - WHERE_IT_WENT_DAYS * DAY_MS).toISOString(),
        combStart: `${new Date(Date.parse(`${isoWeekMonday(now)}T00:00:00Z`) - (COMB_WEEKS - 1) * WEEK_MS).toISOString().slice(0, 10)}T00:00:00Z`,
    };
}

/** `finance_position` — the Treasury and Committed screens' figures, each its own block. */
export async function getFinancePosition(organizationId: string, viewer: LedgerViewer, now: number = Date.now()): Promise<FinancePosition> {
    assertScope(organizationId, viewer, 'getFinancePosition');
    const { since, combStart } = rollupWindows(now);
    const [held, committed, depositsWaiting, roll30, rollWeeks] = await Promise.all([
        block('held', organizationId, () => readHeld(organizationId)),
        block('committed', organizationId, () => readCommitted(organizationId, viewer)),
        block('deposits waiting', organizationId, () => readDepositsWaiting(organizationId)),
        block('30-day roll-up', organizationId, () => readRollup(organizationId, since, 'none')),
        block('8-week roll-up', organizationId, () => readRollup(organizationId, combStart, 'week')),
    ]);
    const available: FinanceBlock<number> = held.state === 'ok' && committed.state === 'ok' ? ok(held.data.total - committed.data.total) : UNAVAILABLE;
    return {
        held,
        committed,
        available,
        depositsWaiting,
        whereItWent: roll30.state === 'ok'
            ? ok({ since, lines: roll30.data.map(({ category, moneyIn, moneyOut, entries }) => ({ category, moneyIn, moneyOut, entries })) })
            : UNAVAILABLE,
        thirtyDayNet: roll30.state === 'ok' ? ok(roll30.data.reduce((t, r) => t + r.moneyIn - r.moneyOut, 0)) : UNAVAILABLE,
        comb: rollWeeks.state === 'ok' ? ok({ weeks: combWeeks(rollWeeks.data, now) }) : UNAVAILABLE,
    };
}

// ── The ledger, one page ────────────────────────────────────────────────────────────────────────────

/** A ledger read's filter, every field checked (parseLedgerQuery) before any reaches a query. */
export interface LedgerFilter {
    accountId?: number;
    entryType?: LedgerEntryType;
    status?: LedgerStatusFilter;
    category?: LedgerCategoryFilter;
    /** `me`, or a member id (the desk only). */
    who?: 'me' | number;
    operationId?: string;
    from?: string;
    to?: string;
    cursor?: LedgerCursor;
    limit: number;
    /** The search (parseLedgerSearch): reference, memo or member, matched within the viewer's redaction (lib/db/ledgerSearch.ts). */
    q?: string;
}

const POSITIVE_ID_RE = /^[1-9][0-9]{0,9}$/;
const BALANCE_RE = /^-?(?:0|[1-9][0-9]{0,15})$/;

const isCursorTime = (v: unknown): v is string => typeof v === 'string' && CURSOR_TIMESTAMP_RE.test(v) && !Number.isNaN(Date.parse(v));

/**
 * The query-string half: shape every value, or say which one is wrong (a 400). Every value that reaches a filter is
 * checked here; the time and id of a cursor travel VERBATIM (a Date round-trip drops microseconds and would skip a row
 * that ties at the boundary) through alphabets that admit no comma, paren or quote.
 */
export function parseLedgerQuery(q: Readonly<Record<string, unknown>>): { filter: LedgerFilter } | { problem: string; message?: string } {
    const s = (k: string): string | undefined => (typeof q[k] === 'string' ? q[k] as string : q[k] === undefined ? undefined : '\u0000');
    const filter: LedgerFilter = { limit: LEDGER_PAGE_MAX };
    // The search: refused in words past its bound or with a control character (never cut), dropped when empty.
    const search = parseLedgerSearch(q.q);
    if ('problem' in search) return search;
    if (search.q !== null) filter.q = search.q;
    const account = s('account');
    if (account !== undefined) {
        if (!POSITIVE_ID_RE.test(account)) return { problem: 'account' };
        filter.accountId = Number(account);
    }
    const type = s('type');
    if (type !== undefined) {
        if (!isLedgerEntryType(type)) return { problem: 'type' };
        filter.entryType = type;
    }
    const status = s('status');
    if (status !== undefined) {
        if (!isLedgerStatusFilter(status)) return { problem: 'status' };
        filter.status = status;
    }
    const category = s('category');
    if (category !== undefined) {
        if (!isLedgerCategoryFilter(category)) return { problem: 'category' };
        filter.category = category;
    }
    const who = s('who');
    if (who !== undefined) {
        if (who === 'me') filter.who = 'me';
        else if (POSITIVE_ID_RE.test(who)) filter.who = Number(who);
        else return { problem: 'who' };
    }
    const op = s('op');
    if (op !== undefined) {
        if (!UUID_RE.test(op)) return { problem: 'op' };
        filter.operationId = op.toLowerCase();
    }
    for (const k of ['from', 'to'] as const) {
        const v = s(k);
        if (v === undefined) continue;
        if (!isCursorTime(v)) return { problem: k };
        filter[k] = v;
    }
    const before = s('before');
    const beforeId = s('before_id');
    const balance = s('balance');
    if (before !== undefined || beforeId !== undefined || balance !== undefined) {
        if (!isCursorTime(before) || beforeId === undefined || !UUID_RE.test(beforeId)) return { problem: 'cursor' };
        filter.cursor = { before, beforeId: beforeId.toLowerCase() };
        if (balance !== undefined) {
            if (!BALANCE_RE.test(balance) || !Number.isSafeInteger(Number(balance))) return { problem: 'cursor' };
            filter.cursor.balance = Number(balance);
        }
    }
    const limit = s('limit');
    if (limit !== undefined) {
        if (!/^[1-9][0-9]{0,3}$/.test(limit)) return { problem: 'limit' };
        filter.limit = Math.min(Number(limit), LEDGER_PAGE_MAX);
    }
    return { filter };
}

/** The member reads' cursor (`before` + `before_id`, created order): both or neither, each in its alphabet. */
export function parseMoneyCursor(q: Readonly<Record<string, unknown>>): { cursor: { before: string; beforeId: string } | null } | { problem: string } {
    const before = q.before;
    const beforeId = q.before_id;
    if (before === undefined && beforeId === undefined) return { cursor: null };
    if (!isCursorTime(before) || typeof beforeId !== 'string' || !UUID_RE.test(beforeId)) return { problem: 'cursor' };
    return { cursor: { before, beforeId: beforeId.toLowerCase() } };
}

export type LedgerPageResult =
    | { kind: 'page'; page: LedgerPage }
    | { kind: 'refused'; code: 'LEDGER_FILTER_OWN_ONLY'; message: string }
    | { kind: 'not_found' }
    | { kind: 'stale' };

/** The words of the one refusal (the same as the dispatcher's assertLedgerFilterForViewer). */
export const LEDGER_FILTER_OWN_ONLY_WORDS = 'You can only filter the ledger to entries that name you.';

interface EffectiveFilter {
    accountId?: number;
    entryType?: LedgerEntryType;
    status?: LedgerStatusFilter;
    category?: LedgerCategoryFilter;
    whoId?: number;
    operationId?: string;
    from?: string;
    to?: string;
    booking: boolean;
    /** The search, planned for the viewer: its text match and the disjoint legs of rows they may match. */
    search?: LedgerSearch;
}

/** The plain ledger read: the shape both sources of rows are filtered, ordered and paged as. */
const plainLedger = (select: string, head: boolean, counted = false) => supabase.from('treasury_ledger_entries')
    .select(select, head ? { count: 'exact', head: true } : counted ? { count: 'exact' } : undefined);

/**
 * ONE builder for the count, the page, the batch's continuation: they cannot drift. Every filter in SQL. With a search,
 * the rows come from finance_ledger_search (lib/db/ledgerSearch.ts: the text and what the viewer may match, in SQL), and
 * the same filters, order and page apply to them; its count is the function's exact Content-Range over one row.
 */
function ledgerQuery(organizationId: string, f: EffectiveFilter, select: string, head: boolean, counted = false) {
    const timeCol = f.booking ? 'approved_at' : 'created_at';
    // The function returns ledger rows, so its builder takes every filter the plain read takes (same PostgREST class).
    let q = (f.search
        ? (searchedLedger(organizationId, f.search, select, head ? 'exact' : undefined) as unknown as ReturnType<typeof plainLedger>)
        : plainLedger(select, head, counted))
        .eq('organization_id', organizationId);
    if (f.search && head) q = q.limit(1);
    if (f.accountId !== undefined) q = q.eq('account_id', f.accountId);
    if (f.entryType !== undefined) q = q.eq('entry_type', f.entryType);
    if (f.status === 'booked') q = q.in('status', [...LEDGER_BOOKED_STATUSES]);
    else if (f.status !== undefined) q = q.eq('status', f.status);
    // Unsorted is "no category"; a transfer has none by construction and is not Unsorted.
    if (f.category === 'unsorted') q = q.is('category', null).neq('entry_type', 'transfer');
    else if (f.category !== undefined) q = q.eq('category', f.category);
    if (f.whoId !== undefined) q = q.eq('counterparty_user_id', f.whoId);
    // An operation's rows: its link, or — once a purge cleared the link — the source id that still names it.
    if (f.operationId !== undefined) q = q.or(`operation_uuid.eq.${f.operationId},and(source.eq.operation,source_id.eq.${f.operationId})`);
    if (f.booking) q = q.not('approved_at', 'is', null);
    if (f.from !== undefined) q = q.gte(timeCol, f.from);
    if (f.to !== undefined) q = q.lte(timeCol, f.to);
    return q;
}

/** Exactly how many rows the filter matches (searched or not): one exact count. */
async function countLedger(organizationId: string, f: EffectiveFilter): Promise<number> {
    return countExactly('the ledger entries the filter matches', () => ledgerQuery(organizationId, f, 'id', true));
}

/** Every row strictly after the cursor in the page's order. Built only from a checked cursor (parseLedgerQuery). */
function keysetAfter(booking: boolean, time: string, id: string): string {
    const col = booking ? 'approved_at' : 'created_at';
    if (!isCursorTime(time) || !UUID_RE.test(id)) throw new Error('ledger page: invalid cursor');
    return `${col}.lt.${time},and(${col}.eq.${time},id.lt.${id.toLowerCase()})`;
}

const rowTime = (r: LedgerRow, booking: boolean): string => {
    const t = booking ? r.approved_at : r.created_at;
    if (typeof t !== 'string') throw new Error('ledger page: a row with no time to page by');
    return t;
};

/**
 * One page of rows after the cursor. `counted` (a plain read's first page alone, `countsWithFirstPage`): the same statement
 * carries the exact count of every row the filter matches (no cursor narrows it), so the count and the page are one snapshot
 * and one round trip; a count that did not come back is a throw, never a total of the rows read.
 */
async function readLedgerRows(organizationId: string, f: EffectiveFilter, after: { time: string; id: string } | null, limit: number): Promise<LedgerRow[]>;
async function readLedgerRows(organizationId: string, f: EffectiveFilter, after: null, limit: number, counted: true): Promise<{ rows: LedgerRow[]; total: number }>;
async function readLedgerRows(organizationId: string, f: EffectiveFilter, after: { time: string; id: string } | null, limit: number, counted = false): Promise<LedgerRow[] | { rows: LedgerRow[]; total: number }> {
    const timeCol = f.booking ? 'approved_at' : 'created_at';
    let q = ledgerQuery(organizationId, f, LEDGER_SELECT, false, counted);
    if (after) {
        const past = keysetAfter(f.booking, after.time, after.id);
        // The bound on the time alone is where the index walk starts (061: a page costs its own rows however deep it is, not every
        // row newer than it); the logic tree cuts the ties at that instant. A search's statement is left as it was.
        q = (f.search ? q : q.lte(timeCol, after.time)).or(past);
    }
    const { data, error, count } = await q.order(timeCol, { ascending: false }).order('id', { ascending: false }).limit(limit);
    if (error) throw error;
    const rows = (data ?? []) as unknown as LedgerRow[];
    if (!counted) return rows;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) throw new Error('ledger page: the count did not come back');
    return { rows, total: count };
}

/** Whether a page's count rides on its rows (one statement): a plain read's first page. A search's count stays its own read. */
const countsWithFirstPage = (f: EffectiveFilter, after: { time: string; id: string } | null): boolean => after === null && f.search === undefined;

/**
 * What was booked on the account after `to` (a closed window's end): the balance at the window's end is the balance now
 * less this. Exact, or null when it cannot be (too many rows, a failed read), never a partial sum.
 */
async function bookedAfter(organizationId: string, accountId: number, to: string): Promise<number | null> {
    try {
        const rows = await readExactly<{ amount: number }>('the entries booked after the window', MONEY_SUM_CAP,
            () => supabase.from('treasury_ledger_entries').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId)
                .eq('account_id', accountId).in('status', [...LEDGER_BOOKED_STATUSES]).gt('approved_at', to),
            (from, upto) => supabase.from('treasury_ledger_entries').select('id, amount').eq('organization_id', organizationId)
                .eq('account_id', accountId).in('status', [...LEDGER_BOOKED_STATUSES]).gt('approved_at', to)
                .order('id', { ascending: true }).range(from, upto));
        return rows.reduce((t, r) => t + Number(r.amount), 0);
    } catch (err) {
        log.warn('ledger page: what was booked after the window could not be summed; no balance walk', { organizationId, accountId, err });
        return null;
    }
}

/** The account's balance and when it last changed (the touch trigger stamps every write) — the walk's anchor. */
async function readAccountMark(organizationId: string, accountId: number): Promise<{ balance: number; updatedAt: string } | null> {
    const { data, error } = await supabase.from('treasury_accounts')
        .select('id, balance_cached, updated_at')
        .eq('id', accountId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return { balance: num(data.balance_cached, 'balance_cached'), updatedAt: String(data.updated_at) };
}

/** The reversal partners a page cut in two: the original of a correction on the page, the correction of an original. */
async function readPartners(organizationId: string, rows: readonly LedgerRow[]): Promise<LedgerRow[]> {
    const onPage = new Set(rows.map((r) => r.id));
    const originals = [...new Set(rows.filter((r) => r.entry_type === 'adjustment' && typeof r.related_entry_id === 'string' && !onPage.has(r.related_entry_id))
        .map((r) => r.related_entry_id as string))];
    const reversed = rows.filter((r) => r.status === 'reversed').map((r) => r.id);
    const out = new Map<string, LedgerRow>();
    for (const chunk of chunksOf(originals, IN_LIST_CHUNK)) {
        const { data, error } = await supabase.from('treasury_ledger_entries').select(LEDGER_SELECT)
            .eq('organization_id', organizationId).in('id', chunk).order('id', { ascending: true }).limit(chunk.length);
        if (error) throw error;
        for (const r of (data ?? []) as unknown as LedgerRow[]) out.set(r.id, r);
    }
    for (const chunk of chunksOf(reversed, IN_LIST_CHUNK)) {
        // One correction per reversed original (finance_reverse_entry flips the original once).
        const { data, error } = await supabase.from('treasury_ledger_entries').select(LEDGER_SELECT)
            .eq('organization_id', organizationId).eq('entry_type', 'adjustment').in('related_entry_id', chunk)
            .order('id', { ascending: true }).limit(chunk.length * 2);
        if (error) throw error;
        for (const r of (data ?? []) as unknown as LedgerRow[]) if (!onPage.has(r.id)) out.set(r.id, r);
    }
    return [...out.values()];
}

/**
 * `finance_ledger` — one page. The refusals come BEFORE any read: another member's entries outside the desk (403, the
 * dispatcher's words), an operation the reader may not see (one 404, as for an operation that does not exist), an
 * account that is not the org's (the same 404). The page is the newest `limit` rows after the cursor; a settlement batch
 * or a transfer at its end is completed (up to BATCH_EXTENSION_MAX more rows), so a fold is never split.
 */
export async function getLedgerPage(organizationId: string, viewer: LedgerViewer, filter: LedgerFilter): Promise<LedgerPageResult> {
    assertScope(organizationId, viewer, 'getLedgerPage');
    const exempt = isExemptViewer(viewer);
    const whoId = filter.who === 'me' ? viewer.id : filter.who;
    if (whoId !== undefined && whoId !== viewer.id && !exempt) {
        return { kind: 'refused', code: 'LEDGER_FILTER_OWN_ONLY', message: LEDGER_FILTER_OWN_ONLY_WORDS };
    }
    if (filter.operationId !== undefined && !exempt) {
        const seen = await visibleOperationIds(organizationId, [filter.operationId], viewer);
        if (!seen.has(filter.operationId)) return { kind: 'not_found' };
    }
    let firstMark: { balance: number; updatedAt: string } | null = null;
    if (filter.accountId !== undefined) {
        firstMark = await readAccountMark(organizationId, filter.accountId);
        if (!firstMark) return { kind: 'not_found' };
    }
    const limit = Math.min(Math.max(Math.trunc(filter.limit) || LEDGER_PAGE_MAX, 1), LEDGER_PAGE_MAX);

    // Booking order: one account, booked entries, nothing else that would skip a row the walk must subtract — and
    // only when every booked row on the account has a booking time (else the walk could not place it). A date window
    // keeps it: in booking order BOTH ends filter the booking time, and a window that ends before now walks from the
    // balance less what was booked after its end.
    let booking = filter.accountId !== undefined && filter.status === 'booked' && filter.entryType === undefined
        && filter.category === undefined && whoId === undefined && filter.operationId === undefined && filter.q === undefined;
    if (booking) {
        const undated = await countExactly('booked entries with no booking time', () => supabase.from('treasury_ledger_entries')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .eq('account_id', filter.accountId as number)
            .in('status', [...LEDGER_BOOKED_STATUSES])
            .is('approved_at', null));
        booking = undated === 0;
    }
    // A cursor that carries a balance belongs to a booking-order page; on any other it would page the wrong order.
    if (filter.cursor?.balance !== undefined && !booking) return { kind: 'stale' };

    // The search, planned for this reader: only the rows they may match by text are in its legs (lib/db/ledgerSearch.ts).
    const search = filter.q !== undefined ? await planLedgerSearch(organizationId, viewer, filter.q) : undefined;
    const f: EffectiveFilter = {
        accountId: filter.accountId, entryType: filter.entryType, status: filter.status, category: filter.category,
        whoId, operationId: filter.operationId, from: filter.from, to: filter.to, booking, search,
    };
    const after = filter.cursor ? { time: filter.cursor.before, id: filter.cursor.beforeId } : null;

    // The page, and (booking order, first page) the account read on both sides of it: the walk is anchored only on a
    // balance no write moved while the page was read. Three tries, then the page goes out without the walk.
    let rows: LedgerRow[] = [];
    // The total: on the rows' own statement for a plain first page (the last try's, the one that goes out), else its own count.
    const withCount = countsWithFirstPage(f, after);
    let counted: number | null = null;
    let anchor: number | null = filter.cursor?.balance ?? null;
    const tries = booking && !filter.cursor ? 3 : 1;
    for (let attempt = 0; attempt < tries; attempt++) {
        const before = attempt === 0 ? firstMark : booking && !filter.cursor ? await readAccountMark(organizationId, filter.accountId as number) : null;
        if (withCount) {
            const read = await readLedgerRows(organizationId, f, null, limit + 1, true);
            rows = read.rows;
            counted = read.total;
        } else {
            rows = await readLedgerRows(organizationId, f, after, limit + 1);
        }
        if (!booking || filter.cursor) break;
        const later = f.to === undefined ? 0 : await bookedAfter(organizationId, filter.accountId as number, f.to);
        const afterMark = await readAccountMark(organizationId, filter.accountId as number);
        if (later === null) break; // could not be summed exactly: the page goes out in booking order, without the walk
        if (before && afterMark && before.balance === afterMark.balance && before.updatedAt === afterMark.updatedAt) {
            anchor = before.balance - later;
            break;
        }
        if (attempt === tries - 1) log.warn('ledger page: the account moved while it was read; no balance walk', { organizationId, accountId: filter.accountId });
    }

    // The cut, completed to the end of a batch (a settlement or a transfer shares one group id).
    let cut = Math.min(limit, rows.length);
    let more = rows.length > limit;
    const group = cut > 0 ? rows[cut - 1].transfer_group_id : null;
    if (more && group) {
        while (cut < rows.length && rows[cut].transfer_group_id === group) cut++;
        while (cut === rows.length && cut < limit + BATCH_EXTENSION_MAX) {
            const tail = rows[cut - 1];
            const got = await readLedgerRows(organizationId, f, { time: rowTime(tail, booking), id: tail.id }, BATCH_EXTENSION_CHUNK + 1);
            if (got.length === 0) break;
            rows = rows.concat(got);
            while (cut < rows.length && rows[cut].transfer_group_id === group) cut++;
        }
        more = rows.length > cut;
    }
    const pageRows = rows.slice(0, cut);

    // A searched page is redacted on the search's own visibility decision (one decision per request), and the belt drops
    // any matched row that still came back withheld from a viewer who is not its payee (lib/db/ledgerSearch.ts). The page's
    // redaction goes beside the count and the partners' read: it needs only the page.
    const decided = search?.decision ?? null;
    const [total, partnerRows, redacted] = await Promise.all([
        counted !== null ? Promise.resolve(counted) : countLedger(organizationId, f),
        readPartners(organizationId, pageRows),
        redactLedgerForViewer(organizationId, pageRows.map(toLedgerEntry), viewer, { counterpartyFiltered: whoId !== undefined, decided }),
    ]);

    let balanceAfter: Record<string, number> | undefined;
    let carried: number | undefined;
    if (booking && anchor !== null) {
        balanceAfter = {};
        let running = anchor;
        for (const r of pageRows) {
            balanceAfter[r.id] = running;
            running -= Number(r.amount);
        }
        carried = running;
    }
    const last = pageRows[pageRows.length - 1];
    const next: LedgerCursor | null = more && last
        ? { before: rowTime(last, booking), beforeId: last.id, ...(carried !== undefined ? { balance: carried } : {}) }
        : null;

    const belt = search ? dropWithheldMatches(organizationId, redacted, viewer.id) : { entries: redacted, dropped: 0 };
    const entries = belt.entries;
    const partners = await redactLedgerForViewer(organizationId, partnerRows.map(toLedgerEntry), viewer, { decided });
    const gaps: LedgerSearchGap[] = search ? [...search.gaps] : [];
    if (belt.dropped > 0 && !gaps.includes('reads')) gaps.push('reads');
    return {
        kind: 'page',
        page: {
            entries,
            total: Math.max(total - belt.dropped, entries.length),
            next,
            partners,
            order: booking ? 'booking' : 'created',
            ...(balanceAfter ? { balanceAfter } : {}),
            ...(search ? { search: searchFacts(search.q, gaps, isExemptViewer(viewer)) } : {}),
        },
    };
}

/** What the page says about its search: `gaps` only when it was partial. */
function searchFacts(q: string, gaps: readonly LedgerSearchGap[], everything: boolean): LedgerSearchFacts {
    return gaps.length > 0 ? { q, partial: true, everything, gaps: [...gaps].sort() } : { q, partial: false, everything };
}

// ── One member's money ──────────────────────────────────────────────────────────────────────────────

/**
 * Whose lines "mine" reads. Normally a line naming the member or written by them. `narrow` (Summary only or Officers only
 * reaches the reader, or the preset could not be told): a line that is theirs (entryNamesMember), and a hand claim they typed whoever
 * it names, because they recorded it, wait on it and are told to read its decline. So a former officer's own adjustments
 * stay, and a payout they once settled for another member does not: only a deposit or a withdrawal with no source is typed
 * by hand. The desk's filter keeps entryNamesMember: there a claim is its party's.
 */
const mineOr = (subjectId: number, narrow = false): string => (narrow
    ? `${entryNamesMember(subjectId)},and(created_by_user_id.eq.${subjectId},source.is.null,entry_type.in.(deposit,withdrawal))`
    : `counterparty_user_id.eq.${subjectId},created_by_user_id.eq.${subjectId}`);

/** The member's own rows read exactly (a head count, pages checked against it), oldest first; summed by the caller. */
async function sumExactly(what: string, build: (head: boolean) => ReturnType<typeof moneyQuery>): Promise<Array<{ entry_type: string; amount: number; created_at: string }>> {
    return readExactly<{ entry_type: string; amount: number; created_at: string }>(what, MONEY_SUM_CAP,
        () => build(true),
        (from, to) => build(false).order('created_at', { ascending: true }).order('id', { ascending: true }).range(from, to));
}

function moneyQuery(organizationId: string, head: boolean) {
    return supabase.from('treasury_ledger_entries')
        .select(head ? 'id' : 'id, entry_type, amount, created_at', head ? { count: 'exact', head: true } : undefined)
        .eq('organization_id', organizationId);
}

const magnitude = (rows: ReadonlyArray<{ amount: number }>): number => rows.reduce((t, r) => t + Math.abs(Number(r.amount)), 0);

async function readMyEntries(organizationId: string, subjectId: number, viewer: LedgerViewer, cursor: { before: string; beforeId: string } | null, narrow: boolean): Promise<{ rows: LedgerEntry[]; total: number; next: LedgerCursor | null }> {
    let q = supabase.from('treasury_ledger_entries').select(LEDGER_SELECT).eq('organization_id', organizationId).or(mineOr(subjectId, narrow));
    if (cursor) {
        const past = keysetAfter(false, cursor.before, cursor.beforeId);
        // The index walk starts at the cursor (061), as readLedgerRows'.
        q = q.lte('created_at', cursor.before).or(past);
    }
    const [{ data, error }, total] = await Promise.all([
        q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(MY_LEDGER_PAGE + 1),
        countExactly("the member's ledger entries", () => supabase.from('treasury_ledger_entries')
            .select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).or(mineOr(subjectId, narrow))),
    ]);
    if (error) throw error;
    const raw = (data ?? []) as unknown as LedgerRow[];
    const page = raw.slice(0, MY_LEDGER_PAGE);
    const last = page[page.length - 1];
    const next = raw.length > MY_LEDGER_PAGE && last ? { before: rowTime(last, false), beforeId: last.id } : null;
    // The member's own rows are never dropped for them (the redaction keeps a row naming its viewer); a row the desk
    // reads is exempt. Not counterpartyFiltered: the filter names the subject, and the subject's rows stay.
    const rows = await redactLedgerForViewer(organizationId, page.map(toLedgerEntry), viewer);
    return { rows, total: Math.max(total, rows.length), next };
}

/** One member's money: what the org owes them, what they paid in, what they wait on, and their entries. */
async function readMoney(organizationId: string, subjectId: number, viewer: LedgerViewer, cursor: { before: string; beforeId: string } | null, narrow = false): Promise<FinanceMoney> {
    const [owedToMe, paidIn, waiting, entries] = await Promise.all([
        block('owed to the member', organizationId, async () => {
            const rows = await sumExactly('the payouts owed to the member', (head) => moneyQuery(organizationId, head)
                .eq('entry_type', 'payout').eq('status', 'pending').eq('counterparty_user_id', subjectId));
            const latestAt = rows.reduce<string | null>((m, r) => (m === null || r.created_at > m ? r.created_at : m), null);
            return { amount: magnitude(rows), entries: rows.length, latestAt };
        }),
        block('paid in by the member', organizationId, async () => {
            const rows = await sumExactly('the deposits naming the member', (head) => moneyQuery(organizationId, head)
                .eq('entry_type', 'deposit').eq('status', 'confirmed').eq('counterparty_user_id', subjectId));
            return { amount: magnitude(rows), entries: rows.length };
        }),
        block('waiting on an officer', organizationId, async () => {
            const rows = await sumExactly("the member's pending claims and requests", (head) => moneyQuery(organizationId, head)
                .eq('status', 'pending').in('entry_type', ['deposit', 'withdrawal']).or(mineOr(subjectId, narrow)));
            const claims = rows.filter((r) => r.entry_type === 'deposit');
            const requests = rows.filter((r) => r.entry_type === 'withdrawal');
            return {
                claims: { amount: magnitude(claims), entries: claims.length },
                requests: { amount: magnitude(requests), entries: requests.length },
                oldest: rows.length > 0 ? rows[0].created_at : null,
            };
        }),
        block('the member\'s entries', organizationId, () => readMyEntries(organizationId, subjectId, viewer, cursor, narrow)),
    ]);
    return { owedToMe, paidIn, waiting, entries };
}

/** `finance_my` — the caller's own money. No finance:view needed: it is theirs (it works under Officers only). */
export async function getMyMoney(organizationId: string, viewer: LedgerViewer, cursor: { before: string; beforeId: string } | null = null): Promise<FinanceMy> {
    assertScope(organizationId, viewer, 'getMyMoney');
    const perms = viewer.permissions ?? [];
    const mayRecord = permissionSatisfied(perms, 'finance:deposit') || permissionSatisfied(perms, 'finance:withdraw_request');
    // One decision for this read: every block below goes by it. "Could not tell" narrows too (fail closed) and says so.
    // A finance:view holder's decision is known before the preset is read (booksPlanBeforeRead, the rule readBooksFor
    // answers them by whatever its reads do), so their reads start beside it (16.0.6); anyone else's wait for it.
    const booksRead = readBooksFor(organizationId, viewer);
    booksRead.catch(() => undefined); // awaited below: a holder's reads must not leave it unhandled meanwhile
    const plan: BooksPlan = booksPlanBeforeRead(viewer) ?? await booksRead;
    const [money, depositTargets, confirmers, referenceSlug, booksSummary] = await Promise.all([
        readMoney(organizationId, viewer.id, viewer, cursor, plan.narrow),
        mayRecord ? block('deposit targets', organizationId, () => readDepositTargets(organizationId, viewer.id)) : Promise.resolve(null),
        block('confirmers', organizationId, async () => {
            const holders = await usersHoldingPermission(organizationId, 'finance:approve', { countOnly: true });
            if (holders.saturated) throw new Error('the finance:approve holders could not all be counted');
            return holders.count;
        }),
        // The slug the deposit reference is minted from, so the dialog shows the member the reference the server will
        // store BEFORE they pay (lib/depositReference.ts is pure and shared). The org's subdomain, public already;
        // only for a member who may record. Null when it could not be read: the dialog then offers only the member's
        // own reference, never a guessed one.
        mayRecord ? readOrgSlug(organizationId).catch((err: unknown) => { log.warn('reference slug read failed', { organizationId, err }); return null; }) : Promise.resolve(null),
        // Summary only's figures on the first page alone: an older page of the same read only wants its entries.
        cursor !== null || plan.summary === 'no' ? Promise.resolve(null)
            : plan.summary === 'unknown' ? Promise.resolve(UNAVAILABLE)
                : block('the books summary', organizationId, () => readBooksSummary(organizationId, viewer.id)),
    ]);
    const books = await booksRead;
    return { ...money, depositTargets, confirmers, ledgerOpenToMembers: books.ledgerOpen, referenceSlug, booksSummary };
}

/** What the preset does to one reader's "mine" (`narrow`) and whether Summary only's figures are theirs (`summary`). */
export interface BooksPlan { narrow: boolean; summary: 'yes' | 'no' | 'unknown' }

/** A finance:view holder's plan, whatever the preset reads answer: never narrowed, never the summary. */
const HOLDER_PLAN: Readonly<BooksPlan> = Object.freeze({ narrow: false, summary: 'no' as const });

/**
 * The plan when it is known before the preset is read: a finance:view holder's (`readsLedgerWhole`, the ONE rule
 * othersMoneyWithheldFrom and readBooksFor go by), else null (it waits for the read). readBooksFor answers a holder with
 * this same plan on every path (`tests/financeReadWaves.test.ts` holds the two together).
 */
export function booksPlanBeforeRead(viewer: LedgerViewer): Readonly<BooksPlan> | null {
    return readsLedgerWhole(viewer) ? HOLDER_PLAN : null;
}

/**
 * What the preset does to this reader. A finance:view holder, through any set or office, reads what they read today and needs
 * neither read, and Open books leaves "mine" as it is. While the Member set holds no finance:view, everyone else's "mine"
 * narrows (`narrow`), on any set and whatever the switch says: Summary only and Officers only both withhold other people's
 * amounts from a member, so the stricter preset never reads wider, and a set of their own is no way round it. The summary
 * (`summary`) is the switch's, and the system Member set's alone, BY ROLE ID. A read that failed narrows, and the summary
 * says `unknown` to anyone it could reach. Exported for its parity test.
 */
export async function readBooksFor(organizationId: string, viewer: LedgerViewer): Promise<{ ledgerOpen: FinanceBlock<boolean> } & BooksPlan> {
    const known = booksPlanBeforeRead(viewer);
    let sets: Awaited<ReturnType<typeof readMemberSetReads>>;
    try {
        sets = await readMemberSetReads(organizationId);
    } catch (err) {
        log.warn('treasury read unavailable: the Member set', { organizationId, err });
        return { ledgerOpen: UNAVAILABLE, ...(known ?? { narrow: true, summary: 'unknown' as const }) };
    }
    const ledgerOpen = ok(sets.reads);
    if (known) return { ledgerOpen, ...known };
    if (sets.reads) return { ledgerOpen, narrow: false, summary: 'no' };
    const onMemberSet = viewer.roleId === sets.memberRoleId;
    try {
        const on = await readSummaryBooks(organizationId);
        return { ledgerOpen, narrow: true, summary: on && onMemberSet ? 'yes' : 'no' };
    } catch (err) {
        log.warn('treasury read unavailable: the books switch', { organizationId, err });
        return { ledgerOpen, narrow: true, summary: onMemberSet ? 'unknown' : 'no' };
    }
}

/**
 * Summary only's one read of the org's money: the org's figures and the category roll-up, each exact or
 * unavailable. No row, name, account or operation is read into it, so none can leave.
 */
async function readBooksSummary(organizationId: string, viewerId: number, now: number = Date.now()): Promise<FinanceBooksSummary> {
    const { since, combStart } = rollupWindows(now);
    const [heldTotal, committedTotal, roll30, rollWeeks, otherEntries] = await Promise.all([
        block('held', organizationId, async () => (await readHeld(organizationId)).total),
        block('committed', organizationId, async () => (await readCommitmentRows(organizationId)).reduce((t, r) => t + num(r.total, 'finance_commitments total'), 0)),
        block('30-day roll-up', organizationId, () => readRollup(organizationId, since, 'none')),
        block('8-week roll-up', organizationId, () => readRollup(organizationId, combStart, 'week')),
        block('other entries', organizationId, async () => {
            const count = (mine: boolean) => countExactly(mine ? 'the member\'s own entries' : 'the org\'s entries', () => {
                const q = supabase.from('treasury_ledger_entries').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId);
                return mine ? q.or(mineOr(viewerId, true)) : q;
            });
            const [all, mine] = await Promise.all([count(false), count(true)]);
            return Math.max(0, all - mine);
        }),
    ]);
    return {
        held: heldTotal,
        committed: committedTotal,
        available: heldTotal.state === 'ok' && committedTotal.state === 'ok' ? ok(heldTotal.data - committedTotal.data) : UNAVAILABLE,
        whereItWent: roll30.state === 'ok'
            ? ok({ since, lines: roll30.data.map(({ category, moneyIn, moneyOut, entries }) => ({ category, moneyIn, moneyOut, entries })) })
            : UNAVAILABLE,
        thirtyDayNet: roll30.state === 'ok' ? ok(roll30.data.reduce((t, r) => t + r.moneyIn - r.moneyOut, 0)) : UNAVAILABLE,
        comb: rollWeeks.state === 'ok' ? ok({ weeks: combWeeks(rollWeeks.data, now) }) : UNAVAILABLE,
        otherEntries,
    };
}

// ── The desk, one member ──────────────────────────────────────────────────────────────────

/**
 * What waits on the desk for one member: the filter in SQL on the count and the rows alike (never over a fetched page), so
 * the meta is honest. The rows are oldest first, so a full window is cut at its newest end and names no oldest stamp.
 * Someone not of this org is one null (the handler's 404). The gate is finance:approve, whom the redaction exempts, so no
 * row is dropped after the cap.
 */
export async function getDeskForMember(organizationId: string, viewer: LedgerViewer, memberId: number): Promise<FinanceDeskForMember | null> {
    assertScope(organizationId, viewer, 'getDeskForMember');
    if (!Number.isSafeInteger(memberId) || memberId <= 0) return null;
    const { data, error } = await supabase.from('users').select('id').eq('id', memberId).eq('organization_id', organizationId).maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const [pending, receivables] = await Promise.all([listPendingLedgerEntries(organizationId, memberId), listReceivables(organizationId, memberId)]);
    const [pendingRows, receivableRows] = await Promise.all([
        redactLedgerForViewer(organizationId, pending.entries, viewer),
        redactLedgerForViewer(organizationId, receivables.entries, viewer),
    ]);
    return {
        deskPending: { entries: pendingRows, total: pending.total },
        deskPendingMeta: listMetaOf(pending.entries, MAX_PENDING_DESK),
        deskReceivables: { entries: receivableRows, total: receivables.total },
        deskReceivablesMeta: listMetaOf(receivables.entries, MAX_RECEIVABLES),
    };
}

// ── Who keeps the treasury ────────────────────────────────────────────────────────────────

/** The most treasurers a member's screen names. */
export const TREASURERS_NAMED = 4;

/**
 * `finance_treasurers`: the finance:manage holders a member's first money screen names, the gate's answer through
 * usersHoldingPermission (the Client role out by id, banned members out), at most TREASURERS_NAMED. `more` says there may be
 * others; a failed read is unavailable, and an empty list with `more` is "could not tell", never "nobody". The subset is
 * Client-denied by role id and Finances-gated (api/query.ts).
 */
export async function getFinanceTreasurers(organizationId: string): Promise<FinanceTreasurers> {
    if (!organizationId) throw new Error('getFinanceTreasurers: organizationId is required');
    const treasurers = await block('the treasurers', organizationId, async () => {
        const { ids, saturated } = await usersHoldingPermission(organizationId, 'finance:manage', { excludeBanned: true, cap: TREASURERS_NAMED });
        if (ids.length === 0) return { people: [], more: saturated };
        const { data, error } = await supabase.from('users').select('id, name, avatar_url')
            .eq('organization_id', organizationId).is('deleted_at', null).in('id', ids)
            .order('id', { ascending: true }).limit(ids.length);
        if (error) throw error;
        const rows = (data ?? []) as Array<{ id: number; name: string | null; avatar_url: string | null }>;
        return { people: rows.map((r) => ({ id: r.id, name: r.name ?? '', avatarUrl: r.avatar_url })), more: saturated || rows.length < ids.length };
    });
    return { treasurers };
}

async function readDepositTargets(organizationId: string, viewerId: number): Promise<DepositTarget[]> {
    // The deposit reference's sequence per account: the viewer's booked deposits there, read exactly.
    const booked = await readExactly<{ account_id: number }>("the member's booked deposits", MONEY_SUM_CAP,
        () => supabase.from('treasury_ledger_entries').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId)
            .eq('created_by_user_id', viewerId).eq('entry_type', 'deposit').in('status', [...LEDGER_BOOKED_STATUSES]),
        (from, to) => supabase.from('treasury_ledger_entries').select('id, account_id').eq('organization_id', organizationId)
            .eq('created_by_user_id', viewerId).eq('entry_type', 'deposit').in('status', [...LEDGER_BOOKED_STATUSES])
            .order('id', { ascending: true }).range(from, to));
    const seqOf = new Map<number, number>();
    for (const b of booked) seqOf.set(b.account_id, (seqOf.get(b.account_id) ?? 0) + 1);
    const rows = await readExactly<{ id: number; name: string; type: string; game_handle: string | null }>("the treasury's active accounts", HELD_ACCOUNT_CAP,
        () => supabase.from('treasury_accounts').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('is_active', true),
        (from, to) => supabase.from('treasury_accounts').select('id, name, type, game_handle').eq('organization_id', organizationId).eq('is_active', true)
            .order('id', { ascending: true }).range(from, to));
    return rows.map((r) => ({
        id: r.id,
        name: r.name,
        type: isTreasuryAccountType(r.type) ? r.type : 'general',
        gameHandle: r.game_handle ?? null,
        referenceSeq: seqOf.get(r.id) ?? 0,
    }));
}

/**
 * `finance_member?id=` (finance:approve) — another member's money for the desk. A missing, foreign, departed or Client
 * subject (the system Client ROLE ID) is ONE null (the handler's 404), so "not yours" and "not there" read the same.
 */
export async function getMemberMoney(organizationId: string, viewer: LedgerViewer, subjectId: number, cursor: { before: string; beforeId: string } | null = null): Promise<FinanceMoney | null> {
    assertScope(organizationId, viewer, 'getMemberMoney');
    if (!Number.isSafeInteger(subjectId) || subjectId <= 0) return null;
    const { data, error } = await supabase.from('users')
        .select('id, role_id, deleted_at')
        .eq('id', subjectId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw error;
    if (!data || data.deleted_at !== null) return null;
    const sys = await getSystemRoles(organizationId);
    if (!sys.client) throw new Error('getMemberMoney: the Client role could not be placed');
    if (data.role_id === sys.client.id) return null;
    return readMoney(organizationId, subjectId, viewer, cursor);
}

// ── Who sees the money (1m) ─────────────────────────────────────────────────────────────────────────

async function holderCount(organizationId: string, permission: 'finance:view' | 'finance:deposit' | 'finance:approve' | 'finance:manage'): Promise<number> {
    const h = await usersHoldingPermission(organizationId, permission, { countOnly: true });
    if (h.saturated) throw new Error(`the ${permission} holders could not all be counted`);
    return h.count;
}

/** `finance_books` (finance:manage) — the preset, every other set that reads the ledger, and the four head counts. */
export async function getFinanceBooks(organizationId: string, viewer: LedgerViewer): Promise<FinanceBooks> {
    assertScope(organizationId, viewer, 'getFinanceBooks');
    // The head counts and the fee account need nothing from the preset: they start beside its two reads (16.0.6).
    const counts = Promise.all([
        block('view holders', organizationId, () => holderCount(organizationId, 'finance:view')),
        block('deposit holders', organizationId, () => holderCount(organizationId, 'finance:deposit')),
        block('approve holders', organizationId, () => holderCount(organizationId, 'finance:approve')),
        block('manage holders', organizationId, () => holderCount(organizationId, 'finance:manage')),
        block('service fee account', organizationId, () => readServiceFeeAccount(organizationId)),
    ]);
    let sets: Awaited<ReturnType<typeof readMemberSetReads>> | null = null;
    let summaryOn = false;
    try {
        // The preset is the two facts together: one that failed leaves it unavailable, never a guess.
        [sets, summaryOn] = await Promise.all([readMemberSetReads(organizationId), readSummaryBooks(organizationId)]);
    } catch (err) {
        sets = null;
        log.warn('treasury read unavailable: the Member set', { organizationId, err });
    }
    const [otherReadingSets, [view, deposit, approve, manage, serviceFeeAccount]] = await Promise.all([
        sets === null ? Promise.resolve(UNAVAILABLE) : block('other reading sets', organizationId, async (): Promise<FinanceReadingSet[]> => {
            const others = (sets as NonNullable<typeof sets>).holding.filter((id) => id !== (sets as NonNullable<typeof sets>).memberRoleId);
            if (others.length > READING_SETS_CAP) throw new Error(`more than ${READING_SETS_CAP} sets read the ledger`);
            if (others.length === 0) return [];
            const { data, error } = await supabase.from('roles').select('id, name')
                .eq('organization_id', organizationId).in('id', others).order('id', { ascending: true }).limit(others.length);
            if (error) throw error;
            const named = (data ?? []) as Array<{ id: number; name: string }>;
            if (named.length !== others.length) throw new Error('a set changed while it was read');
            return Promise.all(named.map(async (r) => ({
                roleId: r.id,
                name: r.name,
                members: await countExactly(`the members of set ${r.id}`, () => supabase.from('users')
                    .select('id', { count: 'exact', head: true })
                    .eq('organization_id', organizationId).eq('role_id', r.id).is('deleted_at', null)),
            })));
        }),
        counts,
    ]);
    return {
        memberSet: sets === null ? UNAVAILABLE : ok({ roleId: sets.memberRoleId, preset: sets.reads ? 'open_books' as const : summaryOn ? 'summary_only' as const : 'officers_only' as const }),
        otherReadingSets,
        holders: { view, deposit, approve, manage },
        mayChange: permissionSatisfied(viewer.permissions ?? [], 'admin:config:roles'),
        serviceFeeAccount,
    };
}

// ── Ready to settle (the bundle, finance:manage) ────────────────────────────────────────────────────

/** With its marking: the desk draws a classified operation's name out of a report's picture. */
const READY_SELECT = `id, name, status, settle_ready_at, tracks_uec, total_uec, total_costs, ${OP_MARKING_COLS}`;

/** The org's operations, as the member record builds its op query (lib/db/memberRecord.ts): the base the gate applies to. */
function opsQuery(organizationId: string, select: string, head: boolean) {
    return supabase.from('operations')
        .select(select, head ? { count: 'exact', head: true } : undefined)
        .eq('organization_id', organizationId);
}
type OpsQuery = ReturnType<typeof opsQuery>;

/**
 * An op that tracked no aUEC, or recorded no take and no costs, is never listed or counted). Applied after the
 * gate, to every leg.
 */
const ready = (q: OpsQuery): OpsQuery => q.not('settle_ready_at', 'is', null).is('settled_at', null)
    .eq('tracks_uec', HAS_MONEY_SQL.tracksUec).or(HAS_MONEY_SQL.moneyOr);

function readyQuery(organizationId: string, select: string, head: boolean): OpsQuery {
    return ready(opsQuery(organizationId, select, head));
}
type ReadyQuery = OpsQuery;

/**
 * The legs whose union is exactly the org's ready operations the viewer may open — viewerCanSeeOperation in SQL, as
 * the member record runs it: operations:manage sees every one (one leg); otherwise the ones within their clearance
 * whose every marker they hold that they do not own, and the ones they own.
 */
function readyLegs(organizationId: string, viewer: LedgerViewer): Array<(head: boolean) => ReadyQuery> {
    const perms = viewer.permissions ?? [];
    if (permissionSatisfied(perms, 'operations:manage')) return [(head) => readyQuery(organizationId, head ? 'id' : READY_SELECT, head)];
    const rawLevel = Number(viewer.clearanceLevel?.level ?? 0);
    const level = Number.isSafeInteger(rawLevel) && rawLevel > 0 ? rawLevel : 0;
    const gate = markerGateOf(false, viewer.limitingMarkers);
    const gated = (head: boolean): ReadyQuery => ready(applyMarkerGate(
        opsQuery(organizationId, `${head ? 'id' : READY_SELECT}, ${unheldMarkerEmbed('operation_limiting_markers')}`, head)
            .or(`clearance_level.is.null,clearance_level.lte.${level}`)
            .or(`owner_id.is.null,owner_id.neq.${viewer.id}`),
        gate,
    ));
    const owned = (head: boolean) => readyQuery(organizationId, head ? 'id' : READY_SELECT, head).eq('owner_id', viewer.id);
    return [gated, owned];
}

type ReadyRow = OpMarkingRow & { id: unknown; name: unknown; settle_ready_at: unknown; tracks_uec: unknown; total_uec: unknown; total_costs: unknown };

/**
 * The operations ready to settle that THIS viewer may open (a settlement refuses any other), oldest first, capped, with
 * the exact count — never a name the op gate would hide. A viewer without operations:view gets none: they cannot
 * settle one. Callers check the Operations switch (a settlement needs it on).
 */
export async function listReadyToSettle(organizationId: string, viewer: LedgerViewer): Promise<ReadyToSettlePage> {
    assertScope(organizationId, viewer, 'listReadyToSettle');
    const perms = viewer.permissions ?? [];
    if (!permissionSatisfied(perms, 'operations:view') && !permissionSatisfied(perms, 'operations:manage')) return { ops: [], total: 0 };
    const legs = readyLegs(organizationId, viewer);
    const [counts, pages] = await Promise.all([
        Promise.all(legs.map((leg, i) => countExactly(`the ready operations (${i})`, () => leg(true)))),
        Promise.all(legs.map(async (leg) => {
            const { data, error } = await leg(false).order('settle_ready_at', { ascending: true }).order('id', { ascending: true }).limit(READY_OPS_CAP);
            if (error) throw error;
            return (data ?? []) as unknown as ReadyRow[];
        })),
    ]);
    const seen = new Set<string>();
    const ops: ReadyToSettleOp[] = pages.flat().map((r) => {
        if (typeof r.id !== 'string' || typeof r.settle_ready_at !== 'string') throw new Error('ready operations: a row with no id or ready time');
        return {
            id: r.id,
            name: typeof r.name === 'string' ? r.name : '',
            settleReadyAt: r.settle_ready_at,
            tracksUec: r.tracks_uec === true,
            totalUec: r.total_uec === null || r.total_uec === undefined ? null : num(r.total_uec, 'total_uec'),
            totalCosts: num(r.total_costs ?? 0, 'total_costs'),
            ...(isClassifiedOpRow(r) ? { classified: true as const } : {}),
        };
    })
        // The legs are disjoint; the dedupe is a belt.
        .filter((o) => (seen.has(o.id) ? false : (seen.add(o.id), true)))
        .sort((a, b) => (a.settleReadyAt < b.settleReadyAt ? -1 : a.settleReadyAt > b.settleReadyAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .slice(0, READY_OPS_CAP);
    const total = counts.reduce((t, n) => t + n, 0);
    return { ops, total: Math.max(total, ops.length) };
}

// ── The search's leg (lib/db/search/kinds/ledger.ts) ────────────────────────────────────────────────────────

/** A payee as the app shows them: the display name (the Discord name when none is set) and their callsign. */
export interface LedgerPayee {
    name: string;
    callsign: string | null;
}

/** What the global search reads of the ledger: the rows kept, redacted for this viewer, and whether its plan was partial. */
export interface LedgerSearchRows {
    entries: LedgerEntry[];
    /** Each member a kept line names, by id, as the app shows them (the ledger search matches these, not the embed's name). */
    payees: ReadonlyMap<number, LedgerPayee>;
    /** The plan's read (or the cut's proof) was cut short: some rows could not be searched by their withheld columns. */
    partial: boolean;
    /** The searched function was cut at `take` (a further row matched it). */
    cut: boolean;
}

/**
 * `search:global`'s ledger, in two phases: the ledger search planned for this viewer (lib/db/ledgerSearch.ts: the text and
 * the rows they may match, in SQL, before the cut), its ids newest first to `take`, then the ledger's own select for those
 * rows, the redaction on the plan's one decision, and the belt. No count is read. Throws with a code alone: the term is
 * never in an error (lib/db/search/text.ts rowsOrThrow).
 */
export async function searchLedgerRows(organizationId: string, viewer: LedgerViewer, q: { text: string; take: number }): Promise<LedgerSearchRows> {
    assertScope(organizationId, viewer, 'searchLedgerRows');
    const take = Math.min(Math.max(Math.trunc(q.take) || 1, 1), LEDGER_PAGE_MAX + 1);
    // A search's slot holds one statement at a time.
    const plan = await planLedgerSearch(organizationId, viewer, q.text, SEQUENCED);
    const found = rowsOrThrow<{ id: string }>(await searchedLedger(organizationId, plan, 'id, created_at')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(take), 'the ledger searched');
    const ids = found.map((r) => r.id).filter((id) => typeof id === 'string' && UUID_RE.test(id));
    const rows = ids.length === 0 ? [] : rowsOrThrow<LedgerRow>(await supabase.from('treasury_ledger_entries')
        .select(LEDGER_SELECT)
        .eq('organization_id', organizationId)
        .in('id', ids)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(ids.length), 'the ledger lines searched');
    const redacted = await redactLedgerForViewer(organizationId, rows.map(toLedgerEntry), viewer, { decided: plan.decision, pace: SEQUENCED });
    const belt = dropWithheldMatches(organizationId, redacted, viewer.id);
    // A line found by its payee's name is kept only on the name the row shows: unread, those lines cannot be shown, so
    // the search is not complete.
    const named = await ledgerPayeesOrNull(organizationId, belt.entries);
    return { entries: belt.entries, payees: named ?? new Map(), partial: plan.partial || belt.dropped > 0 || named === null, cut: found.length >= take };
}

/**
 * The members these lines name (a payee the redaction kept), as the app shows them: the display name, or the Discord name
 * when none is set (the rule lib/db/ledgerSearch.ts matches by), and the callsign it also matches. Ids only in; null when a
 * read failed (its code logged, never the term).
 */
async function ledgerPayeesOrNull(organizationId: string, entries: readonly LedgerEntry[]): Promise<Map<number, LedgerPayee> | null> {
    const ids = [...new Set(entries.flatMap((e) => (e.counterparty && typeof e.counterpartyUserId === 'number' ? [e.counterpartyUserId] : [])))];
    const out = new Map<number, LedgerPayee>();
    if (ids.length === 0) return out;
    try {
        const people = rowsOrThrow<{ id: number; name: string | null; display_name: string | null }>(await supabase.from('users')
            .select('id, name, display_name')
            .eq('organization_id', organizationId)
            .in('id', ids)
            .order('id', { ascending: true })
            .limit(ids.length), 'the payees named');
        const signs = rowsOrThrow<{ user_id: number; callsign: string | null }>(await supabase.from('member_profiles')
            .select('user_id, callsign')
            .eq('organization_id', organizationId)
            .in('user_id', ids)
            .order('user_id', { ascending: true })
            .limit(ids.length), 'the callsigns named');
        const signOf = new Map(signs.map((r) => [r.user_id, typeof r.callsign === 'string' && r.callsign.trim() !== '' ? r.callsign.trim() : null]));
        for (const r of people) {
            const shown = typeof r.display_name === 'string' && r.display_name.trim() !== '' ? r.display_name.trim() : (r.name ?? '').trim();
            if (shown !== '') out.set(r.id, { name: shown, callsign: signOf.get(r.id) ?? null });
        }
        return out;
    } catch (err) {
        log.warn('ledger search: the payees could not be read', { organizationId, code: pgCodeOf(err) });
        return null;
    }
}

/** The recents' re-check: these lines as the ledger shows them to this viewer (a withheld one with its memo removed). */
export async function readLedgerRowsById(organizationId: string, viewer: LedgerViewer, ids: readonly string[]): Promise<{ entries: LedgerEntry[]; payees: ReadonlyMap<number, LedgerPayee> }> {
    assertScope(organizationId, viewer, 'readLedgerRowsById');
    const wanted = [...new Set(ids.filter((id) => UUID_RE.test(id)).map((id) => id.toLowerCase()))];
    if (wanted.length === 0) return { entries: [], payees: new Map() };
    const rows = rowsOrThrow<LedgerRow>(await supabase.from('treasury_ledger_entries')
        .select(LEDGER_SELECT)
        .eq('organization_id', organizationId)
        .in('id', wanted)
        .order('id', { ascending: true })
        .limit(wanted.length), 'the ledger lines re-checked');
    const entries = await redactLedgerForViewer(organizationId, rows.map(toLedgerEntry), viewer, { pace: SEQUENCED });
    // As the search drew them; a failed read draws the payee by the embed's name.
    return { entries, payees: (await ledgerPayeesOrNull(organizationId, entries)) ?? new Map() };
}
