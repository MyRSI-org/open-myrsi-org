// The Government clock's due predicates, and the one existence probe built from them.
//
// Each slice of `government_windows` scans its tables for work with a handful of org-scoped reads. On most ticks
// nothing is due, and every read is a request (and a log line) for an empty answer. So a slice first asks ONE
// question per table: is any row due for ANY of my steps? The question is the OR of the very predicates the step
// scans apply, built from the same definitions (a `DuePredicate` is a list of terms; `applyDue` puts them on a
// scan as filters, `dueLogic` writes them as one `and(...)` member of the probe's `or`), so the probe and the scans
// cannot drift apart (tests/govClockDueProbe.test.ts holds that).
//
// The probe only ever SKIPS work when it answered, for this org, that no row matches any step: a probe that fails
// (an error, a throw) answers `unknown` and the slice runs its scans exactly as before (fail toward work). It is
// read at the slice's own start, at the tick's one instant, so a row written after it waits for the next tick,
// exactly as a row written after a scan does. Org-scoped, fail closed (no org: throw), one row at most, `id` only.
//
// The tick's one question (072, 16.0.6): before its first org, the runner asks gov_clock_due ONCE (per 100 orgs) which of
// the clock's tables hold a due row for each org, sending every slice's checks (`DueCheck`: a table and the same predicates
// its probe sends, passed as data and rendered by the routine). An org the answer names is handed its table-by-table
// verdict (`GovTick.due`): a step whose every table is idle is not run, and a slice asks `askDue`, which reads the verdict
// in place of its own probe. The answer is read at the tick's start, so a row written between it and an org's slice waits
// for the next tick (at most one 5-minute tick). Where the routine is absent, errs, throws or answers anything but a row
// for an org asked, that org has no verdict and its slices probe as before.

import { supabase } from '../common.js';
import { quoteFilterValue } from '../../pgrest.js';
import { log as baseLog } from '../../log.js';
import type { GovTick } from '../../sweeps.js';

const log = baseLog.child({ module: 'db.government.dueProbe' });

/** One filter of a due predicate. `any` is an OR of plain terms (nested inside the predicate's AND). */
export type DueTerm =
    | { readonly col: string; readonly op: 'eq'; readonly val: string }
    | { readonly col: string; readonly op: 'in'; readonly val: readonly string[] }
    | { readonly col: string; readonly op: 'is_null' }
    | { readonly col: string; readonly op: 'not_null' }
    | { readonly col: string; readonly op: 'lte' | 'lt'; readonly val: string }
    | { readonly op: 'any'; readonly of: readonly DueTerm[] };

/** A step's due predicate: every term holds (AND). Org scope is never a term: the scan and the probe each add it. */
export type DuePredicate = readonly DueTerm[];

/** The filter methods a due predicate needs (a PostgREST filter builder has them all, each answering the builder). */
interface DueFilterable {
    eq(column: string, value: string): DueFilterable;
    in(column: string, values: readonly string[]): DueFilterable;
    is(column: string, value: null): DueFilterable;
    not(column: string, operator: 'is', value: null): DueFilterable;
    lte(column: string, value: string): DueFilterable;
    lt(column: string, value: string): DueFilterable;
    or(filters: string): DueFilterable;
}

/**
 * Put a due predicate on a scan, as plain filters. Each filter method answers the same builder, so the query comes
 * back as the type it went in (read structurally here: the builder's own generics are too deep to check through).
 */
export function applyDue<Q>(query: Q, predicate: DuePredicate): Q {
    let q = query as unknown as DueFilterable;
    for (const term of predicate) {
        switch (term.op) {
            case 'eq': q = q.eq(term.col, term.val); break;
            case 'in': q = q.in(term.col, term.val); break;
            case 'is_null': q = q.is(term.col, null); break;
            case 'not_null': q = q.not(term.col, 'is', null); break;
            case 'lte': q = q.lte(term.col, term.val); break;
            case 'lt': q = q.lt(term.col, term.val); break;
            case 'any': q = q.or(term.of.map(termLogic).join(',')); break;
        }
    }
    return q as unknown as Q;
}

/** One term in PostgREST's logic-tree syntax; every value quoted, so no value can close its term. */
function termLogic(term: DueTerm): string {
    switch (term.op) {
        case 'eq': return `${term.col}.eq.${quoteFilterValue(term.val)}`;
        case 'in': return `${term.col}.in.(${term.val.map(quoteFilterValue).join(',')})`;
        case 'is_null': return `${term.col}.is.null`;
        case 'not_null': return `${term.col}.not.is.null`;
        case 'lte': return `${term.col}.lte.${quoteFilterValue(term.val)}`;
        case 'lt': return `${term.col}.lt.${quoteFilterValue(term.val)}`;
        case 'any': return `or(${term.of.map(termLogic).join(',')})`;
    }
}

/** A due predicate as one `and(...)` member of an `or` list. */
export function dueLogic(predicate: DuePredicate): string {
    if (predicate.length === 0) throw new Error('dueLogic: an empty predicate matches every row');
    return `and(${predicate.map(termLogic).join(',')})`;
}

/** What the probe found: a row due for some step, none, or it could not tell (the scans then run as before). */
export type DueProbe = 'due' | 'idle' | 'unknown';

/**
 * Is any row of `table` in this org due for any of `predicates`? One read: `id`, limit 1. Never throws for a failed
 * read (that is `unknown`, and the caller works as if due); throws only for a missing org (fail closed).
 */
export async function probeDue(table: string, organizationId: string, predicates: readonly DuePredicate[]): Promise<DueProbe> {
    if (!organizationId) throw new Error('probeDue: organizationId is required');
    if (predicates.length === 0) throw new Error('probeDue: at least one predicate is required');
    try {
        const { data, error } = await supabase.from(table)
            .select('id')
            .eq('organization_id', organizationId)
            .or(predicates.map(dueLogic).join(','))
            .limit(1);
        if (error) {
            log.warn('government clock: the due probe could not be read; the slice scans as before', { table, organizationId, pgCode: error.code });
            return 'unknown';
        }
        // An answer that is not a list is no answer: never read it as "none", the scans run.
        if (!Array.isArray(data)) {
            log.warn('government clock: the due probe answered no list; the slice scans as before', { table, organizationId });
            return 'unknown';
        }
        return data.length > 0 ? 'due' : 'idle';
    } catch (err) {
        // The error itself, never its message: the logger keeps another service's words out of the line (lib/log.ts).
        log.warn('government clock: the due probe failed; the slice scans as before', { table, organizationId, err });
        return 'unknown';
    }
}

// ── The tick's one question (072) ────────────────────────────────────────────────────────────────

/** The tables the Government clock's windows slices scan for due work: the routine reads these six and no other. */
export const GOV_CLOCK_DUE_TABLES = [
    'government_elections', 'government_motions', 'government_legislation', 'government_orders', 'government_cases', 'sanction_actions',
] as const;
export type GovClockDueTable = typeof GOV_CLOCK_DUE_TABLES[number];

/** One table's due question: the OR of `predicates`, each exactly as the slice's own probe and scans apply it. */
export interface DueCheck {
    readonly table: GovClockDueTable;
    readonly predicates: readonly DuePredicate[];
}

/** A table-by-table verdict for one org: true due, false idle. A table not in it was not asked (the slice probes). */
export type DueVerdict = ReadonlyMap<string, boolean>;

/** Orgs per gov_clock_due call (the routine refuses more). */
export const CLOCK_DUE_CHUNK = 100;

const isMissingRoutine = (code: unknown): boolean => code === '42883' || code === 'PGRST202';
let missingSaid = false;

/**
 * Ask gov_clock_due which of `orgIds` hold a row due for each check, one call per CLOCK_DUE_CHUNK orgs. Answers a verdict for
 * every org the routine answered whole (one row, every table it names one of the checks'); an org it did not answer, a chunk
 * whose call failed, threw or came back as anything but a list, gets none (its slices probe as before). Never throws.
 */
export async function readClockDue(orgIds: readonly string[], checks: readonly DueCheck[]): Promise<Map<string, DueVerdict>> {
    const out = new Map<string, DueVerdict>();
    if (orgIds.length === 0 || checks.length === 0) return out;
    const asked = new Set<string>(checks.map((c) => c.table));
    for (const table of asked) {
        if (!(GOV_CLOCK_DUE_TABLES as readonly string[]).includes(table)) {
            log.warn('government clock: a check names a table the routine does not read; every org probes as before', { table });
            return out;
        }
    }
    const pChecks = checks.map((c) => ({ table: c.table, predicates: c.predicates }));
    for (let i = 0; i < orgIds.length; i += CLOCK_DUE_CHUNK) {
        const chunk = orgIds.slice(i, i + CLOCK_DUE_CHUNK);
        const inChunk = new Set(chunk);
        try {
            const { data, error } = await supabase.rpc('gov_clock_due', { p_orgs: chunk, p_checks: pChecks });
            if (error) {
                if (isMissingRoutine(error.code)) {
                    if (!missingSaid) log.info('government clock: gov_clock_due is not there yet (072); each org probes as before', { pgCode: error.code });
                    missingSaid = true;
                } else {
                    log.warn('government clock: the tick\'s due question could not be read; those orgs probe as before', { orgs: chunk.length, pgCode: error.code });
                }
                continue;
            }
            if (!Array.isArray(data)) {
                log.warn('government clock: the tick\'s due question answered no list; those orgs probe as before', { orgs: chunk.length });
                continue;
            }
            const seen = new Set<string>();
            const spoiled = new Set<string>();
            const verdicts = new Map<string, Map<string, boolean>>();
            for (const raw of data as unknown[]) {
                const row = raw as { due_org?: unknown; due_tables?: unknown } | null;
                const org = typeof row?.due_org === 'string' ? row.due_org : null;
                if (org === null || !inChunk.has(org)) continue;
                const tables = row?.due_tables;
                if (seen.has(org) || !Array.isArray(tables) || !tables.every((t) => typeof t === 'string' && asked.has(t))) {
                    spoiled.add(org);
                    continue;
                }
                seen.add(org);
                const due = new Set(tables as string[]);
                verdicts.set(org, new Map([...asked].map((t) => [t, due.has(t)] as const)));
            }
            for (const [org, v] of verdicts) if (!spoiled.has(org)) out.set(org, v);
            const unanswered = chunk.length - [...verdicts.keys()].filter((o) => !spoiled.has(o)).length;
            if (unanswered > 0) log.warn('government clock: the tick\'s due question left orgs unanswered; they probe as before', { unanswered });
        } catch (err) {
            log.warn('government clock: the tick\'s due question failed; those orgs probe as before', { orgs: chunk.length, err });
        }
    }
    return out;
}

/**
 * The slice's question for one table: the tick's verdict when the runner holds one for it, else the per-org probe. Only a
 * verdict or a probe that clearly answered none skips work.
 */
export async function askDue(t: Pick<GovTick, 'organizationId' | 'due'>, check: DueCheck): Promise<DueProbe> {
    const known = t.due?.get(check.table);
    if (known !== undefined) return known ? 'due' : 'idle';
    return probeDue(check.table, t.organizationId, check.predicates);
}

/** True only when the tick's verdict says this table is idle (no verdict: false, the slice reads). */
export const knownIdle = (t: Pick<GovTick, 'due'>, table: GovClockDueTable): boolean => t.due?.get(table) === false;
