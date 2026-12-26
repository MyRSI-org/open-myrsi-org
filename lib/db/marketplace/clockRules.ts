// =============================================================================
// Perf 16.0.6: the Marketplace clock's due rules, ONE definition each
// =============================================================================
// Each rule is data: a list of terms that all hold. The clock's per-org read and its claim chain a rule's terms onto the
// statement (withRule), and the cross-org pre-read that decides which orgs have work at all asks the same terms inside one
// logic tree (orOfRules), so the two can never drift: tests/marketplaceClockPreRead.test.ts proves they are the same terms
// and that the pre-read names exactly the orgs the per-org walk would act in. ruleHolds sorts a pre-read's rows in code by
// the same terms. Pure: imports nothing but the filter quoting, so the parity test reads it alone.

import { quoteFilterValue } from '../../pgrest.js';

/** One term of a rule: a comparison with a value, or a null test. Values compared with gt / lte are timestamps. */
export type RuleTerm =
    | { col: string; op: 'eq' | 'gt' | 'lte'; val: string }
    | { col: string; op: 'null' | 'notNull' };
/** Every term holds. */
export type Rule = readonly RuleTerm[];

/** 1: an active listing not yet warned whose end is after now and at most a day ahead (never late, never early). */
export const warnDueRule = (nowIso: string, dayIso: string): Rule => [
    { col: 'status', op: 'eq', val: 'active' },
    { col: 'expiry_warned_at', op: 'null' },
    { col: 'expires_at', op: 'gt', val: nowIso },
    { col: 'expires_at', op: 'lte', val: dayIso },
];

/** 2: an active listing at or past its end. */
export const expireDueRule = (nowIso: string): Rule => [
    { col: 'status', op: 'eq', val: 'active' },
    { col: 'expires_at', op: 'lte', val: nowIso },
];

/** 2b: a ban lifted inside the window. */
export const banLiftedRule = (sinceIso: string, nowIso: string): Rule => [
    { col: 'lifted_at', op: 'gt', val: sinceIso },
    { col: 'lifted_at', op: 'lte', val: nowIso },
];

/** 2b: a ban never lifted that ran out at its expires_at inside the window (no act marks it). */
export const banRanOutRule = (sinceIso: string, nowIso: string): Rule => [
    { col: 'lifted_at', op: 'null' },
    { col: 'expires_at', op: 'gt', val: sinceIso },
    { col: 'expires_at', op: 'lte', val: nowIso },
];

/** 3: an open offer (a contract still proposed). */
export const OFFER_OPEN_RULE: Rule = [{ col: 'status', op: 'eq', val: 'proposed' }];

/** 4: a contract cancelled from delivered (unwind.ts isUnwinding). */
export const CONTRACT_UNWINDING_RULE: Rule = [
    { col: 'status', op: 'eq', val: 'cancelled' },
    { col: 'delivered_at', op: 'notNull' },
];

/** 4: a delivered stage not yet unwound. */
export const STAGE_WAITING_RULE: Rule = [
    { col: 'delivered_at', op: 'notNull' },
    { col: 'unwound_at', op: 'null' },
];

/** The filter half of a PostgREST builder, as far as a rule needs it (each call answers the builder again). */
export interface RuleFilterable {
    eq(column: string, value: string): RuleFilterable;
    gt(column: string, value: string): RuleFilterable;
    lte(column: string, value: string): RuleFilterable;
    is(column: string, value: null): RuleFilterable;
    not(column: string, operator: string, value: null): RuleFilterable;
}

/**
 * Chain every term of `rule` onto `q`, answering `q`'s own builder type. `prefix` names an embed's columns (`contract.` on a
 * `contract:...!inner` embed). Q is left unconstrained on purpose: matching PostgREST's builder generics against the
 * interface is too deep for the checker (and the 2560 MB build); each filter call answers the same builder.
 */
export function withRule<Q extends object>(q: Q, rule: Rule, prefix = ''): Q {
    let out = q as unknown as RuleFilterable;
    for (const t of rule) {
        const col = `${prefix}${t.col}`;
        switch (t.op) {
            case 'eq': out = out.eq(col, t.val); break;
            case 'gt': out = out.gt(col, t.val); break;
            case 'lte': out = out.lte(col, t.val); break;
            case 'null': out = out.is(col, null); break;
            case 'notNull': out = out.not(col, 'is', null); break;
        }
    }
    return out as unknown as Q;
}

/** One term inside a logic tree, its value double-quoted (quoteFilterValue): a value never closes its term. */
function termOf(t: RuleTerm): string {
    switch (t.op) {
        case 'null': return `${t.col}.is.null`;
        case 'notNull': return `${t.col}.not.is.null`;
        default: return `${t.col}.${t.op}.${quoteFilterValue(t.val)}`;
    }
}

/** The OR of these rules for `.or()`: each rule one `and(...)` of its terms. */
export function orOfRules(rules: readonly Rule[]): string {
    if (rules.length === 0) throw new Error('orOfRules: no rule');
    return rules.map((r) => {
        if (r.length === 0) throw new Error('orOfRules: an empty rule');
        return `and(${r.map(termOf).join(',')})`;
    }).join(',');
}

/** The columns a row needs for ruleHolds to judge these rules. */
export function ruleColumns(rules: readonly Rule[]): string[] {
    return [...new Set(rules.flatMap((r) => r.map((t) => t.col)))];
}

/** A stored time finer than a millisecond (Postgres keeps microseconds): a fraction with a non-zero digit past the third. */
const SUB_MS = /\.\d{3}\d*[1-9]/;

/**
 * Does `row` meet `rule`, judged in code as the SQL judges it? gt / lte compare instants (a stored timestamp is never in
 * toISOString's form, so text would compare wrongly). Null when a term cannot be told (a missing column, a time that does
 * not parse, or a stored time inside the same millisecond as the bound with microseconds Date.parse drops, which the SQL
 * sees as later and code would see as equal): the caller treats unknown as work, never as nothing due.
 */
export function ruleHolds(row: Readonly<Record<string, unknown>>, rule: Rule): boolean | null {
    let unknown = false;
    for (const t of rule) {
        if (!(t.col in row)) { unknown = true; continue; }
        const v = row[t.col];
        switch (t.op) {
            case 'null': if (v != null) return false; break;
            case 'notNull': if (v == null) return false; break;
            case 'eq': if (v == null || String(v) !== t.val) return false; break;
            case 'gt':
            case 'lte': {
                if (v == null) return false;
                const a = Date.parse(String(v));
                const b = Date.parse(t.val);
                if (!Number.isFinite(a) || !Number.isFinite(b)) { unknown = true; break; }
                if (a === b && SUB_MS.test(String(v))) { unknown = true; break; }
                if (t.op === 'gt' ? !(a > b) : !(a <= b)) return false;
                break;
            }
        }
    }
    return unknown ? null : true;
}
