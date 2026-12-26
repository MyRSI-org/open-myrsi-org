// The minute jobs' due definitions, and the one question a minute built from them.
//
// Four jobs tick every minute (op_reminders, duty_cleanup, comms_lapse, comms_log_mirror), and on most minutes every one of their
// scans reads an empty answer: a request, and a log line, each. So before its scans a minute job asks ONE question, shared by the
// four (single flight, keyed by the minute): which of a closed list of tables hold a row any scan would pick up, across every org?
// The routine (073's cron_minute_due) answers table NAMES only, never a row, an id or an org. A scan whose table is answered idle
// is not read; every other scan runs exactly as before.
//
// Each scan's due predicate is defined HERE, once (`MinuteDuePredicate`, a list of terms), and the scan applies the very same
// object to its read (`applyMinuteDue`) that the question sends to the routine as data (rendered there with %I and %L), so the
// two cannot drift (tests/minuteDueProbe.test.ts holds each definition to its scan's rows on fakePostgrest; the routine's
// rendering is proved on PGlite). The duty watch tick's rule stays `passRule` (lib/db/sweeps/dutyWatches.ts), converted term by
// term (`fromPassTerms`).
//
// The answer is read at the minute's one instant (`at`), and the jobs run their scans at that same instant, so a row the answer
// calls idle is one the scan would not have read either; a row written after it waits for the next minute, as one written after a
// scan does. A backstop's own table (the shift expiry's duty_shifts, the stale gaps' notifications) is asked only in a minute its
// backstop is due (the quiet sessions share comms_log_sessions with the mirror, so theirs is always asked), and a backstop answered
// idle is marked run (it ran and found nothing). A table not asked is never answered idle. No answer (any other error, a throw, an
// answer that is not a list of the tables asked) is never "nothing due": every scan runs.

import { supabase } from '../common.js';
import { quoteFilterValue } from '../../pgrest.js';
import { log as baseLog } from '../../log.js';

const log = baseLog.child({ module: 'db.sweeps.minuteDue' });

/** One filter of a minute due predicate. `any` is an OR of plain terms (one level), nested inside the predicate's AND. */
export type MinuteDueTerm =
    | { readonly col: string; readonly op: 'eq'; readonly val: string | boolean }
    /** Never sent to 073's routine alone (askMinuteDue refuses a check with one; every scan then runs). */
    | { readonly col: string; readonly op: 'neq'; readonly val: string }
    | { readonly col: string; readonly op: 'is_null' }
    | { readonly col: string; readonly op: 'not_null' }
    | { readonly col: string; readonly op: 'lt' | 'lte' | 'gt' | 'gte'; readonly val: string }
    | { readonly col: string; readonly op: 'like'; readonly val: string }
    | { readonly op: 'any'; readonly of: readonly MinuteDueTerm[] };

/** A scan's due predicate: every term holds (AND). No org scope: the minute jobs scan every org. */
export type MinuteDuePredicate = readonly MinuteDueTerm[];

/** The tables cron_minute_due reads: these eight and no other (073 holds the same list). */
export const MINUTE_DUE_TABLES = [
    'operation_reminders', 'operations', 'duty_watches', 'comms_moves', 'comms_voice_leases', 'comms_log_sessions', 'duty_shifts', 'notifications',
] as const;
export type MinuteDueTable = typeof MINUTE_DUE_TABLES[number];

export const FIVE_MINUTE_DUE_TABLES = [
    'fleet_bookings', 'user_ships', 'fleet_loans', 'notification_push_holds', 'access_asks', 'intel_bulletins', 'intel_subjects', 'academy_sessions',
] as const;
export type FiveMinuteDueTable = typeof FIVE_MINUTE_DUE_TABLES[number];

/** One table's question: is any row due for any of `predicates`? Answered by `key` when it has one (a second check on a table). */
export interface MinuteDueCheck {
    readonly table: MinuteDueTable | FiveMinuteDueTable;
    readonly key?: MinuteDueKey;
    readonly predicates: readonly MinuteDuePredicate[];
}

/** The names a check is answered by when a second check asks the same table (fleet_clock's operations ahead beside op_reminders'). */
export type MinuteDueKey = 'operations_ahead';

/** The name a check is answered by: its key, else its table. */
export const minuteDueNameOf = (check: MinuteDueCheck): string => check.key ?? check.table;

/** The routine's payload for the checks (a key only where a check has one). */
export const minuteDuePayload = (checks: readonly MinuteDueCheck[]) =>
    checks.map((c) => (c.key === undefined ? { table: c.table, predicates: c.predicates } : { table: c.table, key: c.key, predicates: c.predicates }));

const iso = (ms: number) => new Date(ms).toISOString();

// ── The definitions, one per scan ──────────────────────────────────────────────────────────────────────────────────────────────

/** op_reminders: a reminder whose time has come and that was not sent (api/cron_reminders.ts sendDueOperationReminders). */
export const opReminderDue = (nowMs: number): MinuteDuePredicate => [
    { col: 'remind_at', op: 'lte', val: iso(nowMs) },
    { col: 'sent', op: 'eq', val: false },
];

/** How far ahead an operation's Discord "starting soon" notice goes out (api/cron_reminders.ts re-exports it). */
export const START_NOTICE_LEAD_MS = 15 * 60 * 1000;

/** op_reminders: a published operation asking for a start notice, not yet sent, starting within the lead (sendDueOperationStartNotices). */
export const opStartNoticeDue = (nowMs: number): MinuteDuePredicate => [
    { col: 'discord_start_notice', op: 'eq', val: true },
    { col: 'status', op: 'eq', val: 'Scheduled' },
    { col: 'discord_start_notice_sent_at', op: 'is_null' },
    { col: 'scheduled_start', op: 'gt', val: iso(nowMs) },
    { col: 'scheduled_start', op: 'lte', val: iso(nowMs + START_NOTICE_LEAD_MS) },
];

/** duty_cleanup's expiry backstop: a live shift whose clock ran out (lib/db/duty.ts expireShifts). */
export const shiftExpiryDue = (nowMs: number): MinuteDuePredicate => [
    { col: 'ended_at', op: 'is_null' },
    { col: 'ends_at', op: 'lte', val: iso(nowMs) },
];

/** duty_cleanup's stale gaps backstop: an open watch gap older than any slot it could name (dutyWatches.ts orgsWithStaleGaps). */
export const staleGapDue = (staleIso: string): MinuteDuePredicate => [
    { col: 'source', op: 'eq', val: 'duty_watch' },
    { col: 'type', op: 'eq', val: 'duty_watch_gap' },
    { col: 'kind', op: 'eq', val: 'action' },
    { col: 'resolved_at', op: 'is_null' },
    { col: 'created_at', op: 'lt', val: staleIso },
];

/** comms_lapse: an open order past its expiry (lib/db/sweeps/comms.ts lapseOrders). */
export const commsMoveLapseDue = (nowMs: number): MinuteDuePredicate => [
    { col: 'state', op: 'eq', val: 'open' },
    { col: 'expires_at', op: 'lte', val: iso(nowMs) },
];

/** comms_lapse: a voice lease nobody renewed (lib/db/sweeps/comms.ts deleteLapsedLeases). */
export const voiceLeaseLapseDue = (nowMs: number): MinuteDuePredicate => [
    { col: 'expires_at', op: 'lt', val: iso(nowMs) },
];

/**
 * comms_log_mirror: an unclaimed operation-net session with a line inside the mirror's window (commsLogMirror.ts mirrorSessions).
 * A stated SUPERSET of what the mirror posts: the scan then passes over a session already mirrored through its last line, of an
 * org with no mirror, or of an operation never mirrored, so this stays "due" for the window after any operation net was used.
 */
export const logMirrorDue = (nowMs: number, roomPrefix: string, windowMs: number): MinuteDuePredicate => [
    { col: 'net_key', op: 'like', val: `${roomPrefix}%` },
    { col: 'last_line_at', op: 'gte', val: iso(nowMs - windowMs) },
    { op: 'any', of: [{ col: 'mirror_claimed_until', op: 'is_null' }, { col: 'mirror_claimed_until', op: 'lt', val: iso(nowMs) }] },
];

/** comms_log_mirror's quiet sessions backstop: an open session with no line for the quiet time (commsLogMirror.ts closeQuietSessions). */
export const logQuietDue = (nowMs: number, quietMs: number): MinuteDuePredicate => [
    { col: 'closed_at', op: 'is_null' },
    { col: 'last_line_at', op: 'lt', val: iso(nowMs - quietMs) },
];

// ── Applying a definition to a scan, and writing it as a logic tree ──────────────────────────────────────────────────────────

/** The filter methods a minute due predicate needs (a PostgREST filter builder has them all, each answering the builder). */
interface MinuteDueFilterable {
    eq(column: string, value: string | boolean): MinuteDueFilterable;
    neq(column: string, value: string): MinuteDueFilterable;
    is(column: string, value: null): MinuteDueFilterable;
    not(column: string, operator: 'is', value: null): MinuteDueFilterable;
    lt(column: string, value: string): MinuteDueFilterable;
    lte(column: string, value: string): MinuteDueFilterable;
    gt(column: string, value: string): MinuteDueFilterable;
    gte(column: string, value: string): MinuteDueFilterable;
    like(column: string, pattern: string): MinuteDueFilterable;
    or(filters: string): MinuteDueFilterable;
}

/**
 * Put a minute due predicate on a scan, as plain filters (a boolean `eq` stays a boolean, so the request is the one the scan sent
 * before). Each filter method answers the same builder, so the query comes back as the type it went in.
 */
export function applyMinuteDue<Q>(query: Q, predicate: MinuteDuePredicate): Q {
    let q = query as unknown as MinuteDueFilterable;
    for (const term of predicate) {
        switch (term.op) {
            case 'eq': q = q.eq(term.col, term.val); break;
            case 'neq': q = q.neq(term.col, term.val); break;
            case 'is_null': q = q.is(term.col, null); break;
            case 'not_null': q = q.not(term.col, 'is', null); break;
            case 'lt': q = q.lt(term.col, term.val); break;
            case 'lte': q = q.lte(term.col, term.val); break;
            case 'gt': q = q.gt(term.col, term.val); break;
            case 'gte': q = q.gte(term.col, term.val); break;
            case 'like': q = q.like(term.col, term.val); break;
            case 'any': q = q.or(term.of.map(termLogic).join(',')); break;
        }
    }
    return q as unknown as Q;
}

/** One term in PostgREST's logic-tree syntax; every text value quoted, so no value can close its term. */
function termLogic(term: MinuteDueTerm): string {
    switch (term.op) {
        case 'eq': return `${term.col}.eq.${typeof term.val === 'boolean' ? String(term.val) : quoteFilterValue(term.val)}`;
        case 'neq': return `${term.col}.neq.${quoteFilterValue(term.val)}`;
        case 'is_null': return `${term.col}.is.null`;
        case 'not_null': return `${term.col}.not.is.null`;
        case 'lt': case 'lte': case 'gt': case 'gte': case 'like': return `${term.col}.${term.op}.${quoteFilterValue(term.val)}`;
        case 'any': return `or(${term.of.map(termLogic).join(',')})`;
    }
}

/** Predicates as one PostgREST `or` list (each an `and(...)`): the question as a read, for the parity tests. */
export function minuteDueLogic(predicates: readonly MinuteDuePredicate[]): string {
    if (predicates.some((p) => p.length === 0)) throw new Error('minuteDueLogic: an empty predicate matches every row');
    return predicates.map((p) => `and(${p.map(termLogic).join(',')})`).join(',');
}

/** A duty watch pass's terms (dutyWatches.ts PassTerm) in this grammar, term for term. */
export function fromPassTerms(terms: ReadonlyArray<{ column: string; op: 'is' | 'not.is' | 'gt' | 'lte'; value: string | null }>): MinuteDuePredicate {
    return terms.map((t): MinuteDueTerm => {
        if (t.op === 'is' && t.value === null) return { col: t.column, op: 'is_null' };
        if (t.op === 'not.is' && t.value === null) return { col: t.column, op: 'not_null' };
        if ((t.op === 'gt' || t.op === 'lte') && t.value !== null) return { col: t.column, op: t.op, val: t.value };
        throw new Error(`fromPassTerms: a term this grammar cannot write (${t.column} ${t.op})`);
    });
}

// ── The question ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What a minute job reads: the minute's instant, and whether a table may hold due work (false only when answered idle). */
export interface MinuteDueAnswer {
    /** The instant the question was asked at: the jobs scan at this same instant. */
    readonly at: number;
    /** False only when the routine answered and this name (a table, or a check's key) was asked and named idle; true otherwise. */
    mayHave(name: MinuteDueTable | FiveMinuteDueTable | MinuteDueKey): boolean;
    /** Whether the routine answered at all (false: every scan runs). */
    readonly answered: boolean;
}

export const unknownMinuteDue = (at: number): MinuteDueAnswer => ({ at, answered: false, mayHave: () => true });

const isMissingRoutine = (code: unknown): boolean => code === '42883' || code === 'PGRST202';
let missingSaid = false;
export const MINUTE_DUE_MISSING_RETRY_MS = 60 * 60_000;
let missingUntil = -Infinity;

/** Ask cron_minute_due once. Never throws: anything but a clean list of tables asked is no answer. */
export async function askMinuteDue(at: number, checks: readonly MinuteDueCheck[]): Promise<MinuteDueAnswer> {
    if (checks.length === 0) return unknownMinuteDue(at);
    // Found missing within the hour: no answer, no request.
    if (at < missingUntil && at >= missingUntil - MINUTE_DUE_MISSING_RETRY_MS) return unknownMinuteDue(at);
    const asked = new Set<string>(checks.map((c) => c.table));
    if ([...asked].some((t) => !(MINUTE_DUE_TABLES as readonly string[]).includes(t)) || checks.some((c) => c.key !== undefined || c.predicates.some((p) => p.some((t) => t.op === 'neq')))) {
        log.warn('minute jobs: a check names a table the routine does not read; every scan runs');
        return unknownMinuteDue(at);
    }
    try {
        const { data, error } = await supabase.rpc('cron_minute_due', { p_checks: minuteDuePayload(checks) });
        if (error) {
            if (isMissingRoutine(error.code)) {
                if (!missingSaid) log.info('minute jobs: cron_minute_due is not there yet (073); every scan runs, and it is asked again hourly', { pgCode: error.code });
                missingSaid = true;
                missingUntil = at + MINUTE_DUE_MISSING_RETRY_MS;
            } else {
                log.warn('minute jobs: the minute\'s due question could not be read; every scan runs', { pgCode: error.code });
            }
            return unknownMinuteDue(at);
        }
        return minuteDueAnswerOf(at, checks, data);
    } catch (err) {
        log.warn('minute jobs: the minute\'s due question failed; every scan runs', { err });
        return unknownMinuteDue(at);
    }
}

/**
 * The routine's answer to `checks` as the jobs read it: a list holding only names asked is an answer (a table asked and not named is
 * idle); anything else is no answer, logged (every scan runs). Shared by the question asked alone and the scheduler's one call
 * (074's cron_minute_hold, lib/cronLock.ts), so both read an answer alike.
 */
export function minuteDueAnswerOf(at: number, checks: readonly MinuteDueCheck[], data: unknown): MinuteDueAnswer {
    const asked = new Set<string>(checks.map(minuteDueNameOf));
    if (asked.size === 0 || !Array.isArray(data) || !data.every((t) => typeof t === 'string' && asked.has(t))) {
        log.warn('minute jobs: the minute\'s due question answered no list of the tables asked; every scan runs');
        return unknownMinuteDue(at);
    }
    const due = new Set<string>(data as string[]);
    return { at, answered: true, mayHave: (name) => !asked.has(name) || due.has(name) };
}

let shared: { minute: number; answer: Promise<MinuteDueAnswer> } | null = null;

/**
 * The scheduler's minute asked the question in its lease call (074): that answer, or no answer when the call failed, is the minute's,
 * read by every job that starts in it as if the first of them had asked (they scan at its instant). A minute already asked keeps its
 * own answer.
 */
export function seedMinuteDue(answer: MinuteDueAnswer): void {
    const minute = Math.floor(answer.at / 60_000);
    if (shared && shared.minute === minute) return;
    shared = { minute, answer: Promise.resolve(answer) };
}

/** The one the minute already holds (the scheduler's lease call asked it with the sweep's checks, 074), else no answer. Never throws. */
export function minuteDueHeld(nowMs: number): Promise<MinuteDueAnswer> {
    const minute = Math.floor(nowMs / 60_000);
    return shared && shared.minute === minute ? shared.answer : Promise.resolve(unknownMinuteDue(nowMs));
}

/**
 * The minute's one question, shared by the minute jobs that start in it (single flight, keyed by the UTC minute of `nowMs`): the
 * first asks, at its instant, with the checks `checksAt` builds for that instant; the rest read the same answer. Never throws.
 */
export function readMinuteDue(nowMs: number, checksAt: (atMs: number) => readonly MinuteDueCheck[]): Promise<MinuteDueAnswer> {
    const minute = Math.floor(nowMs / 60_000);
    if (shared && shared.minute === minute) return shared.answer;
    let checks: readonly MinuteDueCheck[];
    try {
        checks = checksAt(nowMs);
    } catch (err) {
        log.warn('minute jobs: the minute\'s checks could not be built; every scan runs', { err });
        checks = [];
    }
    const answer = askMinuteDue(nowMs, checks);
    shared = { minute, answer };
    return answer;
}

/** Tests only: forget the minute's shared answer and the missing routine (its log line and its hour). */
export function _resetMinuteDueForTests(): void {
    shared = null;
    missingSaid = false;
    missingUntil = -Infinity;
}
