// Handed to `vi.mock('./lib/supabaseServer.js')`, so the REAL lib/db code runs against it.
//
// What it models, because the code under test depends on it:
//   - COLUMNS: every table knows its columns from lib/database.types.ts (the generated Row type). A
//     select list, an embed's columns, a filter, an insert key or an update key that the table does
//     not have is REFUSED with 42703 — a query that names a column the schema lacks fails here as it
//     fails in production (the `time_left` lesson).
//   - PostgREST's max-rows: every row-returning read is cut to `maxRows` (1000 by default) AFTER
//     limit/range, without an error. Head counts are exact.
//   - to-one user embeds `alias:users!<table>_<col>_fkey(cols)`, resolved through <col>.
//   - eq / neq / in / is / not(col,'is',null) / gt / gte / lt / lte / ilike / or(…) (imatch in it) with PostgREST's logic
//     tree inside it (`a.is.null,b.not.is.null,and(or(c.is.null,c.eq.0),d.eq.0)`), order (several),
//     limit, range, head counts, maybeSingle / single, returning writes.
//   - So a write the database would refuse is refused here.
//   - uq_treasury_ledger_finished_request (one entry a finished request id in an org, 23505) and
//     uq_treasury_accounts_first_run (one first-run account an org, 23505), and finance_approve_entry's refusal
//     of a withdrawal or a payout that would take its account below zero (P0001 `account_below_zero`, nothing
//     written).
//   - The SQL functions the TS calls; an operation payout approved marks the participant paid and reversed clears it; a claim's approval
//     collects its receivable, its reversal reopens it, a rejected claim leaves it, and approving a claim whose receivable no longer
//     waits (it was withdrawn) is REFUSED (P0001 `receivable_not_waiting`, nothing written); a reversal is filed as CORRECTION with the
//     original's op link and source pair; and reversing the correction of an operation payout or of a claim is REFUSED (P0001
//     `ledger_reversal_final`, nothing written). finance_transfer (010; both accounts in the org; a replay of the request id answered
//     BEFORE the active-account and live-actor checks; the same legs ⇒ the id, other legs ⇒ NULL. Migration 025: the BEFORE INSERT
//     refusal of a new pending, receivable or confirmed entry on an archived account (P0001 `account_archived`, finance_reverse_entry's
//     correction included), finance_archive_account (empty and nothing waiting, under the row lock), finance_clear_archived_balance (the
//     whole balance moved or written off in one call, a replay answered first) and finance_ledger_search (a query builder over the
//     ledger rows the viewer may match by text, which the caller filters, orders and pages as PostgREST does). Migration 041:
//     treasury_statements with its guard (only the close, once, from NULL; P0001 `statement_final`), the correction's finality
//     (finance_reverse_entry of a statement's correction: P0001 `statement_correction_final`, nothing written), finance_file_statement
//     in its order and finance_statement_heads; finance_drift_check (one page, the stamps, a new fault claimed once) and
//     finance_recompute_balance (on the two figures seen). Any other rpc answers PGRST202.
//   - `fail(call)` injects an error into any call; `beforeWrite(call)` runs just before a write
//     applies, so a test can land a racing write exactly where production would race.
//   - `filter(col, 'eq', json)` compares a jsonb column as jsonb (the module switches' compare-and-set).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { jsonbEquals } from '../helpers/jsonbEq';
import { asReadJson, jsonbText } from '../helpers/jsonbNumeric';

export type Row = Record<string, unknown>;
export type Verb = 'select' | 'insert' | 'update' | 'delete' | 'rpc';
export interface Pred { op: 'eq' | 'neq' | 'in' | 'is' | 'notnull' | 'gt' | 'gte' | 'lt' | 'lte' | 'ilike' | 'like' | 'or' | 'fn' | 'jeq'; col: string; val: unknown }

/**
 * A filter column, or a JSON path's text (`value->>rev`: the key as the database prints it, null when absent; a stored
 * JsonbNumeric its own text, tests/helpers/jsonbNumeric.ts).
 */
const filterValueAt = (r: Row, col: string): unknown => {
    const path = col.split('->>');
    if (path.length !== 2) return r[col];
    const base = r[path[0].trim()];
    const v = base && typeof base === 'object' && !Array.isArray(base) ? (base as Row)[path[1].trim()] : undefined;
    return jsonbText(v);
};
/** A select item `alias:column->>key`. */
const JSON_TEXT_ITEM = /^([A-Za-z_]\w*):([A-Za-z_]\w*)->>([A-Za-z_]\w*)$/;
export interface Call {
    table: string;
    verb: Verb;
    columns: string | null;
    head: boolean;
    count: boolean;
    preds: Pred[];
    orders: Array<{ col: string; ascending: boolean }>;
    limit: number | null;
    range: [number, number] | null;
    rows: Row[] | null;
    patch: Row | null;
    args: Row | null;
}
export interface DbError { code: string; message: string }

// ── the schema, read from the generated types ────────────────────────────────

const here = path.dirname(fileURLToPath(import.meta.url));
const TYPES_SRC = readFileSync(path.resolve(here, '../../lib/database.types.ts'), 'utf8').replace(/\r\n/g, '\n');

function rowColumns(table: string): Set<string> {
    const start = TYPES_SRC.indexOf(`\n      ${table}: {\n        Row: {\n`);
    if (start < 0) throw new Error(`treasuryLedgerDb: no Row type for ${table}`);
    const body = TYPES_SRC.slice(start).split('\n        Row: {\n')[1].split('\n        }')[0];
    const cols = new Set<string>();
    for (const line of body.split('\n')) {
        const m = /^ {10}([a-z_][a-z0-9_]*)\??:/.exec(line);
        if (m) cols.add(m[1]);
    }
    if (cols.size === 0) throw new Error(`treasuryLedgerDb: empty Row type for ${table}`);
    return cols;
}

const TABLES = [
    'organizations', 'users', 'operations', 'operation_participants', 'treasury_accounts', 'treasury_ledger_entries',
    // The counted cascade lines, the open debrief actions and the hulls held.
    'operation_slot_assignments', 'operation_aar_entries', 'operation_log_entries', 'fleet_bookings',
    // The ledger search names members by callsign.
    'member_profiles',
    'treasury_statements',
    // What the drift sweep's org gate reads (listModuleOrgs) and its log writes.
    'pricing_tiers', 'sweep_actions',
    // A completed request's fee (the status writer over these two, tests/requestFee.test.ts).
    'service_requests', 'status_history',
    // Summary only's switch is one settings key.
    'settings',
] as const;
export const COLUMNS: Record<string, Set<string>> = Object.fromEntries(TABLES.map((t) => [t, rowColumns(t)]));

// ── 010's vocabulary, restated here on purpose (the parity test holds lib/ledger.ts to the SQL) ──

const STATUSES = ['pending', 'confirmed', 'rejected', 'reversed', 'receivable', 'collected'];
const ENTRY_TYPES = ['deposit', 'withdrawal', 'transfer', 'payout', 'adjustment'];
const CAT_IN = ['op_earnings', 'cargo_sale', 'contract', 'dues_gifts', 'fine'];
const CAT_OUT = ['payout', 'repairs', 'insurance', 'kit_supply'];
const SOURCES = ['operation', 'fleet', 'logistics', 'blueprint', 'request', 'marketplace', 'government', 'hr_case'];
const SOURCE_ID_RE = /^[A-Za-z0-9:_.-]{1,128}$/;

const isNullish = (v: unknown) => v === null || v === undefined;

/** The ledger CHECKs (legacy + 010). A string names the one that failed. */
function ledgerCheck(r: Row): string | null {
    const amount = Number(r.amount);
    if (!STATUSES.includes(String(r.status))) return 'treasury_ledger_status_v16';
    if (!ENTRY_TYPES.includes(String(r.entry_type))) return 'entry_type';
    if (!Number.isFinite(amount) || amount === 0) return 'amount_nonzero';
    if (r.entry_type === 'deposit' && amount <= 0) return 'sign_matches_type';
    if (r.entry_type === 'withdrawal' && amount >= 0) return 'sign_matches_type';
    const cat = r.category;
    if (!isNullish(cat) && ![...CAT_IN, ...CAT_OUT, 'correction'].includes(String(cat))) return 'treasury_ledger_category_v16';
    if (!isNullish(r.source) && !SOURCES.includes(String(r.source))) return 'treasury_ledger_source_v16';
    if (isNullish(r.source) !== isNullish(r.source_id)) return 'treasury_ledger_source_pair_v16';
    if (!isNullish(r.source_id) && !SOURCE_ID_RE.test(String(r.source_id))) return 'treasury_ledger_source_pair_v16';
    if (CAT_IN.includes(String(cat)) && amount <= 0) return 'treasury_ledger_cat_sign_v16';
    if (CAT_OUT.includes(String(cat)) && amount >= 0) return 'treasury_ledger_cat_sign_v16';
    if (r.entry_type === 'transfer' && !isNullish(cat)) return 'treasury_ledger_transfer_v16';
    if (r.entry_type === 'adjustment' && !isNullish(cat) && cat !== 'correction') return 'treasury_ledger_adjustment_v16';
    if ((r.status === 'receivable' || r.status === 'collected') && !(r.entry_type === 'deposit' && amount > 0 && !isNullish(r.source))) {
        return 'treasury_ledger_receivable_v16';
    }
    return null;
}

interface UniqueIndex { name: string; where: (r: Row) => boolean; key: (r: Row) => string }
const LEDGER_UNIQUE: UniqueIndex[] = [
    { name: 'treasury_ledger_entries_pkey', where: () => true, key: (r) => String(r.id) },
    // 062: one entry a finished request id in an organisation.
    {
        name: 'uq_treasury_ledger_finished_request',
        where: (r) => !isNullish(r.finished_request_id),
        key: (r) => `${r.organization_id}|${r.finished_request_id}`,
    },
    {
        name: 'uq_treasury_ledger_pending_dedup',
        where: (r) => r.status === 'pending' && !isNullish(r.memo),
        key: (r) => `${r.account_id}|${r.memo}|${r.amount}`,
    },
    {
        name: 'uq_treasury_ledger_receivable_source',
        where: (r) => r.status === 'receivable' || r.status === 'collected',
        key: (r) => `${r.organization_id}|${r.source}|${r.source_id}`,
    },
    {
        name: 'uq_treasury_ledger_receivable_claim',
        where: (r) => r.entry_type === 'deposit' && !isNullish(r.related_entry_id) && (r.status === 'pending' || r.status === 'confirmed'),
        key: (r) => String(r.related_entry_id),
    },
    {
        name: 'uq_treasury_ledger_posted_out',
        where: (r) => !isNullish(r.source) && isNullish(r.transfer_group_id)
            && (r.entry_type === 'withdrawal' || r.entry_type === 'payout') && (r.status === 'pending' || r.status === 'confirmed'),
        key: (r) => `${r.organization_id}|${r.source}|${r.source_id}`,
    },
    {
        name: 'uq_treasury_ledger_transfer_leg',
        where: (r) => r.entry_type === 'transfer',
        key: (r) => `${r.organization_id}|${r.transfer_group_id}|${r.account_id}`,
    },
    {
        name: 'uq_treasury_ledger_transfer_debit',
        where: (r) => r.entry_type === 'transfer' && Number(r.amount) < 0,
        key: (r) => `${r.organization_id}|${r.transfer_group_id}`,
    },
    {
        name: 'uq_treasury_ledger_op_payout',
        where: (r) => r.entry_type === 'payout' && r.source === 'operation' && (r.status === 'pending' || r.status === 'confirmed')
            && !isNullish(r.operation_uuid) && !isNullish(r.counterparty_user_id),
        key: (r) => `${r.operation_uuid}|${r.counterparty_user_id}`,
    },
    {
        name: 'uq_treasury_ledger_op_earnings',
        where: (r) => r.entry_type === 'deposit' && r.source === 'operation' && r.category === 'op_earnings' && !isNullish(r.operation_uuid),
        key: (r) => String(r.operation_uuid),
    },
];

// ── the fake ─────────────────────────────────────────────────────────────────

export interface TreasuryDb {
    client: {
        from: (table: string) => unknown;
        /** A set-returning function (finance_ledger_search) answers a query builder, which is also awaitable. */
        rpc: (fn: string, args?: Row, opts?: { count?: string }) => Promise<{ data: unknown; error: DbError | null }>;
        channel: (name: string) => unknown;
        removeChannel: (c: unknown) => void;
    };
    tables: Record<string, Row[]>;
    calls: Call[];
    maxRows: number;
    fail: (call: Call) => DbError | null;
    beforeWrite: (call: Call) => void;
    writes(table?: string): Call[];
    reads(table?: string): Call[];
    rpcs(fn?: string): Call[];
    ledger(): Row[];
    account(id: number): Row | undefined;
}

let clockTick = 0;
/** A strictly increasing server clock, so `created_at` orders the way inserts happened. */
export const serverNow = (): string => new Date(Date.UTC(2026, 8, 24, 0, 0, 0) + (clockTick++) * 1000).toISOString();

function splitTop(s: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let cur = '';
    let quoted = false;
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        // Inside a double-quoted value PostgREST reads every character as text; a backslash escapes the next one.
        if (quoted) {
            cur += c;
            if (c === '\\') { cur += s[++i] ?? ''; continue; }
            if (c === '"') quoted = false;
            continue;
        }
        if (c === '"') { quoted = true; cur += c; continue; }
        if (c === '(') depth++;
        if (c === ')') depth--;
        if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
        cur += c;
    }
    if (quoted) throw new Error('treasuryLedgerDb: an unclosed quote in a logic tree');
    if (cur.trim()) out.push(cur.trim());
    return out;
}

/** A logic-tree value: a double-quoted one is unescaped (\\x is x); anything else is as written. */
function treeValue(raw: string): string {
    if (!raw.startsWith('"')) return raw;
    if (raw.length < 2 || !raw.endsWith('"')) throw new Error(`treasuryLedgerDb: a malformed quoted value ${raw}`);
    let out = '';
    for (let i = 1; i < raw.length - 1; i++) {
        const c = raw[i];
        if (c === '\\') { out += raw[++i] ?? ''; continue; }
        if (c === '"') throw new Error(`treasuryLedgerDb: a bare quote inside ${raw}`);
        out += c;
    }
    return out;
}

/**
 * ILIKE as Postgres runs it after PostgREST: `*` is rewritten to `%` first (PostgREST does that for like/ilike), then
 * `\\` escapes the next character, `%` is any run and `_` any one character, case-insensitive, anchored.
 */
export function ilikeMatches(value: unknown, pattern: string): boolean {
    if (isNullish(value)) return false;
    const pg = pattern.replace(/\*/g, '%');
    let re = '';
    for (let i = 0; i < pg.length; i++) {
        const c = pg[i];
        if (c === '\\') { const n = pg[++i] ?? ''; re += n.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'); continue; }
        if (c === '%') { re += '[\\s\\S]*'; continue; }
        if (c === '_') { re += '[\\s\\S]'; continue; }
        re += c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    }
    return new RegExp(`^${re}$`, 'iu').test(String(value));
}

/**
 * `~*` as Postgres runs it on a pattern (an ARE): a backslash before a character that is not a letter or digit is that
 * character; anything else is regex syntax, so a pattern that left one unescaped behaves (or fails) as it would there.
 * The one POSIX class the server sends, `[[:space:]]` (a display name of only spaces), is whitespace.
 */
export function imatchMatches(value: unknown, pattern: string): boolean {
    if (isNullish(value)) return false;
    let re = '';
    const SPACE_CLASS = '[[:space:]]';
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i];
        if (pattern.startsWith(SPACE_CLASS, i)) {
            re += '\\s';
            i += SPACE_CLASS.length - 1;
            continue;
        }
        if (c === '\\') {
            const n = pattern[++i] ?? '';
            if (/[A-Za-z0-9]/.test(n)) throw new Error(`treasuryLedgerDb: an unmodelled ARE escape \\${n}`);
            re += n.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
            continue;
        }
        re += c;
    }
    return new RegExp(re, 'i').test(String(value));
}

interface Embed { alias: string; table: string; fkCol: string; cols: string[] }
/** A to-many `!inner` embed: the parent row is kept only when a row of `table` names it through `fkCol`. */
interface Inner { alias: string; table: string; fkCol: string }
/** The reverse foreign keys a to-many embed may follow (child table → its column naming the parent). */
const REVERSE_FK: Record<string, Record<string, string>> = { operations: { treasury_ledger_entries: 'operation_uuid' } };
function parseSelect(table: string, columns: string | null): { cols: string[]; embeds: Embed[]; inners: Inner[]; bad: string | null } {
    const cols: string[] = [];
    const embeds: Embed[] = [];
    const inners: Inner[] = [];
    if (!columns) return { cols: [...(COLUMNS[table] ?? [])], embeds, inners, bad: null };
    for (const item of splitTop(columns.replace(/\s+/g, ' '))) {
        const many = /^(?:([A-Za-z_]\w*):)?([A-Za-z_]\w*)!inner\((.*)\)$/.exec(item);
        if (many) {
            const [, alias, target, inner] = many;
            const fkCol = REVERSE_FK[table]?.[target];
            if (!fkCol) return { cols, embeds, inners, bad: `${target} (no to-many key from ${table})` };
            for (const c of inner.split(',').map((x) => x.trim()).filter(Boolean)) if (!COLUMNS[target]?.has(c)) return { cols, embeds, inners, bad: `${target}.${c}` };
            inners.push({ alias: alias ?? target, table: target, fkCol });
            continue;
        }
        const m = /^(?:([A-Za-z_]\w*):)?([A-Za-z_]\w*)!([A-Za-z_]\w*)\((.*)\)$/.exec(item);
        if (m) {
            const [, alias, target, hint, inner] = m;
            const fkCol = hint.replace(`${table}_`, '').replace(/_fkey$/, '');
            if (!COLUMNS[table]?.has(fkCol)) return { cols, embeds, inners, bad: `${table}.${fkCol} (embed hint ${hint})` };
            const innerCols = inner.split(',').map((c) => c.trim()).filter(Boolean);
            for (const c of innerCols) if (!COLUMNS[target]?.has(c)) return { cols, embeds, inners, bad: `${target}.${c}` };
            embeds.push({ alias: alias ?? target, table: target, fkCol, cols: innerCols });
            continue;
        }
        const jsonText = JSON_TEXT_ITEM.exec(item);
        if (jsonText && COLUMNS[table]?.has(jsonText[2])) { cols.push(item); continue; }
        if (!COLUMNS[table]?.has(item)) return { cols, embeds, inners, bad: `${table}.${item}` };
        cols.push(item);
    }
    return { cols, embeds, inners, bad: null };
}

function compare(a: unknown, b: unknown): number {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    const x = String(a);
    const y = String(b);
    return x < y ? -1 : x > y ? 1 : 0;
}

/** One arm of a PostgREST logic tree: `col.[not.]is|eq.val`, or a nested `and(…)` / `or(…)`. */
function logicArm(r: Row, arm: string): boolean {
    const group = /^(and|or)\((.*)\)$/.exec(arm);
    if (group) {
        const arms = splitTop(group[2]);
        if (arms.length === 0) throw new Error(`treasuryLedgerDb: empty ${group[1]}() group`);
        return group[1] === 'and' ? arms.every((a) => logicArm(r, a)) : arms.some((a) => logicArm(r, a));
    }
    const m = /^([a-z_]+)\.(not\.)?(is|eq|neq|lt|lte|gt|gte|ilike|imatch|in)\.([\s\S]+)$/.exec(arm);
    if (!m) throw new Error(`treasuryLedgerDb: unmodelled or() arm ${arm}`);
    const [, col, not, op, rawVal] = m;
    const v = r[col];
    // SQL three-valued logic, as PostgREST sends it: `col.eq.v` (or a comparison) on NULL is not true, and
    // neither is its `not.`; `is` never yields NULL.
    if (op !== 'is' && isNullish(v)) return false;
    let hit: boolean;
    if (op === 'in') {
        const list = /^\((.*)\)$/.exec(rawVal);
        if (!list) throw new Error(`treasuryLedgerDb: a malformed in() list ${rawVal}`);
        hit = splitTop(list[1]).map(treeValue).includes(String(v));
        return not ? !hit : hit;
    }
    const val = treeValue(rawVal);
    if (op === 'is') hit = val === 'null' ? isNullish(v) : String(v) === val;
    else if (op === 'eq') hit = String(v) === val;
    else if (op === 'neq') hit = String(v) !== val;
    else if (op === 'ilike') hit = ilikeMatches(v, val);
    else if (op === 'imatch') hit = imatchMatches(v, val);
    else {
        const c = compare(v, val);
        hit = op === 'lt' ? c < 0 : op === 'lte' ? c <= 0 : op === 'gt' ? c > 0 : c >= 0;
    }
    return not ? !hit : hit;
}

function orMatches(r: Row, expr: string): boolean {
    return splitTop(expr).some((arm) => logicArm(r, arm));
}

function matches(r: Row, preds: Pred[]): boolean {
    return preds.every((p) => {
        if (p.op === 'or') return orMatches(r, String(p.val));
        if (p.op === 'fn') return (p.val as (row: Row) => boolean)(r);
        const v = filterValueAt(r, p.col);
        switch (p.op) {
            case 'eq': return !isNullish(v) && String(v) === String(p.val);
            case 'neq': return !isNullish(v) && String(v) !== String(p.val);
            case 'in': return !isNullish(v) && (p.val as unknown[]).map(String).includes(String(v));
            case 'is': return p.val === null ? isNullish(v) : v === p.val;
            case 'notnull': return !isNullish(v);
            case 'gt': return !isNullish(v) && compare(v, p.val) > 0;
            case 'gte': return !isNullish(v) && compare(v, p.val) >= 0;
            case 'lt': return !isNullish(v) && compare(v, p.val) < 0;
            case 'lte': return !isNullish(v) && compare(v, p.val) <= 0;
            case 'ilike': return ilikeMatches(v, String(p.val));
            case 'jeq': return jsonbEquals(v, p.val);
            case 'like': return !isNullish(v) && new RegExp(`^${String(p.val).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')}$`, 's').test(String(v));
        }
    });
}

/** Every column a logic tree names, nested groups included (each is refused if the table lacks it). */
const orColumns = (expr: string): string[] => splitTop(expr).flatMap((arm) => {
    const group = /^(?:and|or)\((.*)\)$/.exec(arm);
    return group ? orColumns(group[1]) : [arm.split('.')[0]];
});

export function makeTreasuryDb(seed: Partial<Record<(typeof TABLES)[number], Row[]>> = {}, opts: { maxRows?: number } = {}): TreasuryDb {
    const tables: Record<string, Row[]> = {};
    for (const t of TABLES) tables[t] = (seed[t] ?? []).map((r) => ({ ...r }));
    const calls: Call[] = [];
    let nextId = 1000;

    const db: TreasuryDb = {
        client: undefined as unknown as TreasuryDb['client'],
        tables,
        calls,
        maxRows: opts.maxRows ?? 1000,
        fail: () => null,
        beforeWrite: () => {},
        writes: (table) => calls.filter((c) => c.verb !== 'select' && c.verb !== 'rpc' && (table === undefined || c.table === table)),
        reads: (table) => calls.filter((c) => c.verb === 'select' && (table === undefined || c.table === table)),
        rpcs: (fn) => calls.filter((c) => c.verb === 'rpc' && (fn === undefined || c.table === fn)),
        ledger: () => tables.treasury_ledger_entries,
        account: (id) => tables.treasury_accounts.find((a) => Number(a.id) === Number(id)),
    };

    const refuseColumn = (what: string): DbError => ({ code: '42703', message: `column ${what} does not exist` });

    /** Every ledger CHECK and unique index over the table as it would stand after the write. */
    const ledgerViolation = (after: Row[], touched: Row[]): DbError | null => {
        for (const r of touched) {
            const failed = ledgerCheck(r);
            if (failed) return { code: '23514', message: `new row violates check constraint "${failed}"` };
            if (!tables.treasury_accounts.some((a) => String(a.id) === String(r.account_id))) {
                return { code: '23503', message: 'violates foreign key constraint "treasury_ledger_entries_account_id_fkey"' };
            }
        }
        for (const idx of LEDGER_UNIQUE) {
            const seen = new Set<string>();
            for (const r of after) {
                if (!idx.where(r)) continue;
                const k = idx.key(r);
                if (seen.has(k)) return { code: '23505', message: `duplicate key value violates unique constraint "${idx.name}"` };
                seen.add(k);
            }
        }
        return null;
    };

    const defaults = (table: string, r: Row): Row => {
        const full: Row = {};
        for (const c of COLUMNS[table]) full[c] = null;
        if (table === 'treasury_ledger_entries') {
            const now = serverNow();
            Object.assign(full, { id: randomUUID(), status: 'pending', created_at: now, updated_at: now });
        } else if (table === 'treasury_statements') {
            Object.assign(full, { id: randomUUID(), filed_at: serverNow() });
        } else if (COLUMNS[table].has('id')) {
            full.id = nextId++;
        }
        return Object.assign(full, r);
    };

    const embedFor = (row: Row, e: Embed): Row | null => {
        const target = tables[e.table]?.find((u) => !isNullish(row[e.fkCol]) && String(u.id) === String(row[e.fkCol]));
        if (!target) return null;
        const out: Row = {};
        for (const c of e.cols) out[c] = target[c] ?? null;
        return out;
    };

    const project = (table: string, row: Row, columns: string | null): Row => {
        const { cols, embeds } = parseSelect(table, columns);
        const out: Row = {};
        for (const c of cols) {
            const jsonText = JSON_TEXT_ITEM.exec(c);
            if (jsonText) out[jsonText[1]] = filterValueAt(row, `${jsonText[2]}->>${jsonText[3]}`);
            else out[c] = asReadJson(row[c] ?? null);
        }
        for (const e of embeds) out[e.alias] = embedFor(row, e);
        return out;
    };

    const builder = (table: string, init: { preds?: Pred[]; count?: boolean } = {}) => {
        const call: Call = { table, verb: 'select', columns: null, head: false, count: init.count ?? false, preds: [...(init.preds ?? [])], orders: [], limit: null, range: null, rows: null, patch: null, args: null };
        let returning = false;
        let upsertOn: string[] | null = null;
        let ignoreDuplicates = false;

        const settle = (): { data: Row[] | null; count: number | null; error: DbError | null } => {
            calls.push(call);
            if (!COLUMNS[table]) return { data: null, count: null, error: { code: '42P01', message: `relation ${table} does not exist` } };
            const injected = db.fail(call);
            if (injected) return { data: null, count: null, error: injected };
            // Refuse a column the table does not have — in the select, the filters, the write.
            if (call.columns !== null || call.verb === 'select') {
                const { bad } = parseSelect(table, call.columns);
                if (bad) return { data: null, count: null, error: refuseColumn(bad) };
            }
            for (const p of call.preds) {
                if (p.op === 'fn') continue;
                const cs = p.op === 'or' ? orColumns(String(p.val)) : [p.col];
                for (const c of cs) if (!COLUMNS[table].has(c.split('->')[0].trim())) return { data: null, count: null, error: refuseColumn(`${table}.${c}`) };
            }
            for (const o of call.orders) if (!COLUMNS[table].has(o.col)) return { data: null, count: null, error: refuseColumn(`${table}.${o.col}`) };
            for (const r of [...(call.rows ?? []), ...(call.patch ? [call.patch] : [])]) {
                for (const k of Object.keys(r)) if (!COLUMNS[table].has(k)) return { data: null, count: null, error: { code: 'PGRST204', message: `Could not find the '${k}' column of '${table}'` } };
            }
            const list = tables[table];

            if (call.verb === 'insert' && upsertOn) {
                db.beforeWrite(call);
                const keys = upsertOn;
                const out = (call.rows ?? []).flatMap((r) => {
                    const at = list.find((x) => keys.every((k) => String(x[k]) === String(r[k])));
                    // `ignoreDuplicates` leaves a row already there alone and returns nothing for it.
                    if (at) return ignoreDuplicates ? [] : [Object.assign(at, r)];
                    const row = defaults(table, r);
                    list.push(row);
                    return [row];
                });
                return { data: returning ? out.map((r) => project(table, r, call.columns)) : null, count: null, error: null };
            }
            if (call.verb === 'insert') {
                db.beforeWrite(call);
                const created = (call.rows ?? []).map((r) => defaults(table, r));
                if (table === 'treasury_ledger_entries') {
                    const archived = created.find(onArchivedAccount);
                    if (archived) return { data: null, count: null, error: { code: 'P0001', message: 'account_archived' } };
                    const v = ledgerViolation([...list, ...created], created);
                    if (v) return { data: null, count: null, error: v };
                }
                // 062: uq_treasury_accounts_first_run, one first-run account an organisation.
                if (table === 'treasury_accounts') {
                    const seen = new Set<string>();
                    for (const r of [...list, ...created]) {
                        if (r.first_run !== true) continue;
                        if (seen.has(String(r.organization_id))) return { data: null, count: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "uq_treasury_accounts_first_run"' } };
                        seen.add(String(r.organization_id));
                    }
                }
                list.push(...created);
                return { data: returning ? created.map((r) => project(table, r, call.columns)) : null, count: null, error: null };
            }
            if (call.verb === 'update') {
                db.beforeWrite(call);
                const hit = list.filter((r) => matches(r, call.preds));
                const next = hit.map((r) => ({ ...r, ...call.patch }));
                if (table === 'treasury_ledger_entries') {
                    const after = list.map((r) => next[hit.indexOf(r)] ?? r);
                    const v = ledgerViolation(after, next);
                    if (v) return { data: null, count: null, error: v };
                }
                if (table === 'treasury_statements') {
                    const refused = hit.map((r, i) => statementGuard(r, next[i])).find((e) => e !== null);
                    if (refused) return { data: null, count: null, error: refused };
                }
                hit.forEach((r, i) => Object.assign(r, next[i]));
                return { data: returning ? hit.map((r) => project(table, r, call.columns)) : null, count: call.count ? hit.length : null, error: null };
            }
            if (call.verb === 'delete') {
                db.beforeWrite(call);
                const gone = new Set(list.filter((r) => matches(r, call.preds)));
                // ON DELETE RESTRICT is checked per row and is not deferrable: a ledger row still named by
                // any row's related_entry_id — even one deleted by the SAME statement — refuses the whole
                // delete (proven on Postgres 17 and 18); so does an account a ledger row still names.
                if (table === 'treasury_ledger_entries') {
                    const goneIds = new Set([...gone].map((r) => String(r.id)));
                    if (list.some((r) => !isNullish(r.related_entry_id) && goneIds.has(String(r.related_entry_id)))) {
                        return { data: null, count: null, error: { code: '23503', message: 'update or delete on table "treasury_ledger_entries" violates foreign key constraint "treasury_ledger_entries_related_entry_id_fkey"' } };
                    }
                }
                if (table === 'treasury_accounts') {
                    const goneIds = new Set([...gone].map((r) => String(r.id)));
                    if (tables.treasury_ledger_entries.some((r) => goneIds.has(String(r.account_id)))) {
                        return { data: null, count: null, error: { code: '23503', message: 'update or delete on table "treasury_accounts" violates foreign key constraint "treasury_ledger_entries_account_id_fkey"' } };
                    }
                }
                tables[table] = list.filter((r) => !gone.has(r));
                return { data: returning ? [...gone].map((r) => project(table, r, call.columns)) : null, count: call.count ? gone.size : null, error: null };
            }
            const { inners } = parseSelect(table, call.columns);
            const hit = list.filter((r) => matches(r, call.preds)
                && inners.every((j) => (tables[j.table] ?? []).some((c) => !isNullish(c[j.fkCol]) && String(c[j.fkCol]) === String(r.id))));
            if (call.head) return { data: null, count: hit.length, error: null };
            const sorted = [...hit].sort((a, b) => {
                for (const { col, ascending } of call.orders) {
                    const x = a[col];
                    const y = b[col];
                    if (isNullish(x) && isNullish(y)) continue;
                    if (isNullish(x)) return ascending ? 1 : -1;
                    if (isNullish(y)) return ascending ? -1 : 1;
                    const c = compare(x, y);
                    if (c !== 0) return ascending ? c : -c;
                }
                return 0;
            });
            let page = sorted;
            if (call.range) page = page.slice(call.range[0], call.range[1] + 1);
            if (call.limit !== null) page = page.slice(0, call.limit);
            page = page.slice(0, db.maxRows);
            return { data: page.map((r) => project(table, r, call.columns)), count: call.count ? hit.length : null, error: null };
        };

        const b: Record<string, unknown> = {
            select: (cols?: string, o?: { head?: boolean; count?: string }) => {
                if (call.verb === 'select') {
                    call.columns = cols ?? null;
                    call.head = o?.head === true;
                    call.count = call.count || o?.count === 'exact';
                } else {
                    returning = true;
                    call.columns = cols ?? null;
                }
                return b;
            },
            insert: (rows: Row | Row[]) => { call.verb = 'insert'; call.rows = Array.isArray(rows) ? rows : [rows]; return b; },
            // The settings blob's writers upsert on (organization_id, key); a row already there takes the new values.
            upsert: (rows: Row | Row[], o?: { onConflict?: string; ignoreDuplicates?: boolean }) => { call.verb = 'insert'; call.rows = Array.isArray(rows) ? rows : [rows]; upsertOn = o?.onConflict ? o.onConflict.split(',').map((c) => c.trim()) : null; ignoreDuplicates = o?.ignoreDuplicates === true; return b; },
            update: (patch: Row, o?: { count?: string }) => { call.verb = 'update'; call.patch = patch; call.count = o?.count === 'exact'; return b; },
            delete: (o?: { count?: string }) => { call.verb = 'delete'; call.count = o?.count === 'exact'; return b; },
            eq: (col: string, val: unknown) => { call.preds.push({ op: 'eq', col, val }); return b; },
            neq: (col: string, val: unknown) => { call.preds.push({ op: 'neq', col, val }); return b; },
            gt: (col: string, val: unknown) => { call.preds.push({ op: 'gt', col, val }); return b; },
            gte: (col: string, val: unknown) => { call.preds.push({ op: 'gte', col, val }); return b; },
            lt: (col: string, val: unknown) => { call.preds.push({ op: 'lt', col, val }); return b; },
            lte: (col: string, val: unknown) => { call.preds.push({ op: 'lte', col, val }); return b; },
            in: (col: string, val: unknown[]) => { call.preds.push({ op: 'in', col, val }); return b; },
            is: (col: string, val: unknown) => { call.preds.push({ op: 'is', col, val }); return b; },
            filter: (col: string, op: string, val: unknown) => {
                if (op !== 'eq') throw new Error(`treasuryLedgerDb: unmodelled filter(${col}, ${op})`);
                call.preds.push({ op: 'jeq', col, val });
                return b;
            },
            ilike: (col: string, val: unknown) => { call.preds.push({ op: 'ilike', col, val }); return b; },
            like: (col: string, val: unknown) => { call.preds.push({ op: 'like', col, val }); return b; },
            not: (col: string, op: string, val: unknown) => {
                if (op !== 'is' || val !== null) throw new Error(`treasuryLedgerDb: unmodelled not(${col}, ${op})`);
                call.preds.push({ op: 'notnull', col, val: null });
                return b;
            },
            or: (expr: string) => { call.preds.push({ op: 'or', col: '', val: expr }); return b; },
            order: (col: string, o?: { ascending?: boolean }) => { call.orders.push({ col, ascending: o?.ascending ?? true }); return b; },
            // A limit on an embed (`{ referencedTable }`) bounds that embed's rows only; the top-level cut is unchanged.
            limit: (n: number, o?: { referencedTable?: string; foreignTable?: string }) => { if (!o?.referencedTable && !o?.foreignTable) call.limit = n; return b; },
            range: (from: number, to: number) => { call.range = [from, to]; return b; },
            maybeSingle: () => {
                const s = settle();
                if (s.error) return Promise.resolve({ data: null, error: s.error });
                if ((s.data?.length ?? 0) > 1) return Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'more than one row' } });
                return Promise.resolve({ data: s.data?.[0] ?? null, error: null });
            },
            single: () => {
                const s = settle();
                if (s.error) return Promise.resolve({ data: null, error: s.error });
                if ((s.data?.length ?? 0) !== 1) return Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'not exactly one row' } });
                return Promise.resolve({ data: s.data?.[0] ?? null, error: null });
            },
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(settle()).then(resolve, reject),
        };
        return b;
    };

    // ── the SQL functions ────────────────────────────────────────────────────

    /** 025's BEFORE INSERT trigger: a new pending, receivable or confirmed entry on an archived account of its org. */
    const onArchivedAccount = (r: Row): boolean => ['pending', 'receivable', 'confirmed'].includes(String(r.status))
        && tables.treasury_accounts.some((a) => String(a.id) === String(r.account_id) && a.organization_id === r.organization_id && a.is_active === false);

    /** 025's finance_ledger_search: the org's rows the viewer may match by text (`~*` on an escaped literal, or a member named). */
    const searchable = (a: Row) => (r: Row): boolean => {
        if (isNullish(a.p_org) || r.organization_id !== a.p_org) return false;
        const pattern = typeof a.p_pattern === 'string' ? a.p_pattern : '';
        if (pattern === '') return false;
        const members = Array.isArray(a.p_members) ? (a.p_members as unknown[]).map(String) : [];
        const text = imatchMatches(r.memo, pattern) || imatchMatches(r.notes, pattern) || imatchMatches(r.counterparty_text, pattern)
            || (!isNullish(r.counterparty_user_id) && members.includes(String(r.counterparty_user_id)));
        if (!text) return false;
        const noLink = isNullish(r.operation_uuid) && (isNullish(r.source) || r.source !== 'operation' || isNullish(r.source_id));
        const own = !isNullish(r.counterparty_user_id) && !isNullish(a.p_viewer) && String(r.counterparty_user_id) === String(a.p_viewer);
        const ops = Array.isArray(a.p_ops) ? (a.p_ops as unknown[]).map(String) : [];
        switch (a.p_scope) {
            case 'desk': return true;
            case 'every': return !isNullish(r.operation_uuid) || noLink || own;
            case 'some': return noLink || own || (!isNullish(r.operation_uuid) && ops.includes(String(r.operation_uuid)));
            default: return false;
        }
    };

    const L = () => tables.treasury_ledger_entries;
    /** An account's booked sum: its confirmed and reversed entries. */
    const booked = (accountId: unknown): number => L().filter((e) => Number(e.account_id) === Number(accountId) && ['confirmed', 'reversed'].includes(String(e.status)))
        .reduce((t, e) => t + Number(e.amount), 0);

    /** 041's private.treasury_statement_guard (BEFORE UPDATE): only the close, once, from NULL, with its note and closer. */
    const statementGuard = (o: Row, n: Row): DbError | null => {
        const final = { code: 'P0001', message: 'statement_final' };
        const free = new Set(['filed_by', 'closed_by', 'closed_at', 'close_note']);
        for (const k of Object.keys(n)) if (!free.has(k) && JSON.stringify(n[k] ?? null) !== JSON.stringify(o[k] ?? null)) return final;
        if (isNullish(o.closed_at) && !isNullish(n.closed_at)) {
            if (isNullish(n.close_note) || isNullish(n.closed_by) || !isNullish(o.closed_by) || !isNullish(o.close_note)) return final;
            const len = String(n.close_note).length;
            if (len < 1 || len > 500) return { code: '23514', message: 'new row violates check constraint "treasury_statements_close_note_check"' };
            return null;
        }
        if (String(n.closed_at ?? '') !== String(o.closed_at ?? '') || String(n.close_note ?? '') !== String(o.close_note ?? '')) return final;
        return null;
    };
    const moveBalance = (accountId: unknown, delta: number) => {
        const a = db.account(Number(accountId));
        if (a) a.balance_cached = Number(a.balance_cached) + delta;
    };

    /** 010's refusal arm of private.finance_ledger_after_status: the correction of an operation payout
     *  or of a receivable's payment claim cannot be reversed (its original found by id, in any org). */
    const reversalRefusal = (row: Row): DbError | null => {
        if (row.entry_type !== 'adjustment' || isNullish(row.related_entry_id)) return null;
        const orig = L().find((x) => x.id === row.related_entry_id);
        if (!orig) return null;
        const final = (orig.entry_type === 'payout' && orig.source === 'operation')
            || (orig.entry_type === 'deposit' && !isNullish(orig.related_entry_id));
        return final ? { code: 'P0001', message: 'ledger_reversal_final' } : null;
    };

    /** 010's collect arm of private.finance_ledger_after_status, as a check: a payment claim is approved
     *  only while its receivable (in the claim's org) still waits; otherwise the whole approve is refused. */
    const approvalRefusal = (row: Row): DbError | null => {
        if (row.entry_type !== 'deposit' || isNullish(row.related_entry_id)) return null;
        const r = L().find((x) => x.id === row.related_entry_id && x.organization_id === row.organization_id);
        return r?.status === 'receivable' ? null : { code: 'P0001', message: 'receivable_not_waiting' };
    };

    /** 010's private.finance_ledger_after_status: the paid mirror, collect and reopen (org-scoped). */
    const afterStatus = (row: Row, from: unknown, to: unknown) => {
        if (row.entry_type === 'payout' && row.source === 'operation' && !isNullish(row.operation_uuid) && !isNullish(row.counterparty_user_id)) {
            const opInOrg = tables.operations.some((o) => o.id === row.operation_uuid && o.organization_id === row.organization_id);
            const p = opInOrg ? tables.operation_participants.find((x) => x.operation_id === row.operation_uuid && Number(x.user_id) === Number(row.counterparty_user_id)) : undefined;
            if (p && from === 'pending' && to === 'confirmed') Object.assign(p, { payout_paid_at: row.approved_at, payout_paid_by: row.approved_by_user_id });
            if (p && from === 'confirmed' && to === 'reversed') Object.assign(p, { payout_paid_at: null, payout_paid_by: null });
        } else if (row.entry_type === 'deposit' && !isNullish(row.related_entry_id)) {
            const r = L().find((x) => x.id === row.related_entry_id && x.organization_id === row.organization_id);
            if (r && from === 'pending' && to === 'confirmed' && r.status === 'receivable') r.status = 'collected';
            if (r && from === 'confirmed' && to === 'reversed' && r.status === 'collected') r.status = 'receivable';
        }
    };

    const rpcImpl: Record<string, (a: Row, call: Call) => { data: unknown; error: DbError | null }> = {
        finance_approve_entry: (a, call) => {
            const row = L().find((r) => r.id === a.p_entry_id);
            if (!row) return { data: 0, error: null };
            db.beforeWrite(call);
            if (row.status !== 'pending') return { data: 0, error: null };
            // The trigger's refusal rolls the whole call back: nothing below is written.
            const refused = approvalRefusal(row);
            if (refused) return { data: null, error: refused };
            // 062: a withdrawal or a payout never takes its account below zero (the balance under the account's lock).
            const amount = Number(row.amount);
            if ((row.entry_type === 'withdrawal' || row.entry_type === 'payout') && amount < 0
                && Number(db.account(Number(row.account_id))?.balance_cached ?? 0) + amount < 0) {
                return { data: null, error: { code: 'P0001', message: 'account_below_zero' } };
            }
            row.status = 'confirmed';
            row.approved_by_user_id = a.p_approver_id;
            row.approved_at = serverNow();
            moveBalance(row.account_id, Number(row.amount));
            afterStatus(row, 'pending', 'confirmed');
            return { data: 1, error: null };
        },
        finance_reject_entry: (a, call) => {
            const row = L().find((r) => r.id === a.p_entry_id);
            db.beforeWrite(call);
            if (!row || row.status !== 'pending') return { data: 0, error: null };
            row.status = 'rejected';
            row.approved_by_user_id = a.p_approver_id;
            row.approved_at = serverNow();
            row.notes = `${row.notes ?? ''}${a.p_reason ? `\n[rejected] ${a.p_reason}` : ''}`;
            return { data: 1, error: null };
        },
        // The flip fires the after-status trigger (the refusal rolls the whole call back), and the
        // compensating row is filed by the before-insert trigger.
        finance_reverse_entry: (a, call) => {
            const orig = L().find((r) => r.id === a.p_entry_id);
            if (!orig) return { data: null, error: { code: 'P0001', message: `Entry ${String(a.p_entry_id)} not found` } };
            if (orig.status !== 'confirmed') return { data: null, error: { code: 'P0001', message: `Only confirmed entries may be reversed (status=${String(orig.status)})` } };
            db.beforeWrite(call);
            if (orig.status !== 'confirmed') return { data: null, error: { code: 'P0001', message: `Entry ${String(a.p_entry_id)} was no longer in confirmed state` } };
            // 041's treasury_statement_correction_final: a statement's correction is never reversed.
            if (orig.entry_type === 'adjustment' && tables.treasury_statements.some((st) => st.organization_id === orig.organization_id && st.correction_entry_id === orig.id)) {
                return { data: null, error: { code: 'P0001', message: 'statement_correction_final' } };
            }
            const refused = reversalRefusal(orig);
            if (refused) return { data: null, error: refused };
            const reason = typeof a.p_reason === 'string' && a.p_reason !== '' ? `[reversal] ${a.p_reason}` : '[reversal]';
            // The compensating row is written in the original's org, so the before-insert trigger
            // always finds the original and copies its op link and source pair.
            const correction = defaults('treasury_ledger_entries', {
                organization_id: orig.organization_id, account_id: orig.account_id, entry_type: 'adjustment',
                amount: -Number(orig.amount), status: 'confirmed', memo: orig.memo,
                counterparty_user_id: orig.counterparty_user_id, counterparty_text: orig.counterparty_text,
                operation_id: orig.operation_id, related_inventory_id: orig.related_inventory_id, related_entry_id: orig.id,
                created_by_user_id: a.p_actor_id, approved_by_user_id: a.p_actor_id, approved_at: serverNow(), notes: reason,
                category: 'correction', operation_uuid: orig.operation_uuid, source: orig.source, source_id: orig.source_id,
            });
            const archivedAt = tables.treasury_accounts.find((x) => String(x.id) === String(orig.account_id) && x.organization_id === orig.organization_id);
            if (archivedAt?.is_active === false) return { data: null, error: { code: 'P0001', message: 'account_archived' } };
            const flipped = { ...orig, status: 'reversed' };
            const v = ledgerViolation([...L().map((r) => (r === orig ? flipped : r)), correction], [flipped, correction]);
            if (v) return { data: null, error: v };
            orig.status = 'reversed';
            orig.updated_at = serverNow();
            afterStatus(orig, 'confirmed', 'reversed');
            L().push(correction);
            moveBalance(orig.account_id, -Number(orig.amount));
            return { data: correction.id, error: null };
        },
        // 025's finance_archive_account: under the row lock, archived only when it holds nothing and nothing waits on it.
        finance_archive_account: (a, call) => {
            const acct = tables.treasury_accounts.find((x) => Number(x.id) === Number(a.p_account) && x.organization_id === a.p_org);
            if (!acct) return { data: 'missing', error: null };
            if (acct.is_active === false) return { data: 'archived', error: null };
            if (Number(acct.balance_cached) !== 0) return { data: 'balance', error: null };
            if (L().some((r) => r.organization_id === a.p_org && Number(r.account_id) === Number(acct.id) && ['pending', 'receivable'].includes(String(r.status)))) return { data: 'open', error: null };
            db.beforeWrite(call);
            acct.is_active = false;
            acct.updated_at = serverNow();
            return { data: 'archived', error: null };
        },
        // 025's finance_clear_archived_balance, in its order: the arguments; a replay of a move answered first; then
        // archived, the balance the caller previewed (not zero; a move: above zero), nothing waiting, an active target in
        // the org, a live actor; then the legs or the correction, and the account archived at zero. Rows: { outcome, entry_id }.
        finance_clear_archived_balance: (a, call) => {
            const answer = (outcome: string, entryId: string | null = null) => ({ data: [{ outcome, entry_id: entryId }], error: null });
            const org = a.p_org;
            const from = Number(a.p_account);
            const to = isNullish(a.p_to) ? null : Number(a.p_to);
            const balance = Number(a.p_balance);
            const reason = typeof a.p_reason === 'string' ? a.p_reason.trim() : '';
            if (isNullish(org) || isNullish(a.p_actor) || !Number.isFinite(balance) || (to !== null && isNullish(a.p_request)) || to === from) return answer('refused');
            if (reason.length < 1 || reason.length > 500) return answer('refused');
            if (to !== null) {
                const legs = L().filter((r) => r.organization_id === org && r.transfer_group_id === a.p_request);
                if (legs.length > 0) {
                    const same = legs.length === 2
                        && legs.some((r) => r.entry_type === 'transfer' && Number(r.account_id) === from && Number(r.amount) === -balance)
                        && legs.some((r) => r.entry_type === 'transfer' && Number(r.account_id) === to && Number(r.amount) === balance);
                    return answer(same ? 'moved' : 'refused');
                }
            }
            const acct = tables.treasury_accounts.find((x) => Number(x.id) === from && x.organization_id === org);
            if (!acct) return answer('missing');
            if (acct.is_active !== false) return answer('not_archived');
            const held = Number(acct.balance_cached);
            if (held !== balance || held === 0 || (to !== null && held < 0)) return answer('changed');
            if (L().some((r) => r.organization_id === org && Number(r.account_id) === from && ['pending', 'receivable'].includes(String(r.status)))) return answer('waiting');
            if (to !== null && !tables.treasury_accounts.some((x) => Number(x.id) === to && x.organization_id === org && x.is_active === true)) return answer('refused');
            if (!tables.users.some((u) => Number(u.id) === Number(a.p_actor) && u.organization_id === org && isNullish(u.deleted_at))) return answer('refused');
            db.beforeWrite(call);
            const now = serverNow();
            const rows = to !== null
                ? [
                    defaults('treasury_ledger_entries', { organization_id: org, account_id: from, entry_type: 'transfer', amount: -balance, status: 'confirmed', category: null, notes: reason, transfer_group_id: a.p_request, created_by_user_id: a.p_actor, approved_by_user_id: a.p_actor, approved_at: now }),
                    defaults('treasury_ledger_entries', { organization_id: org, account_id: to, entry_type: 'transfer', amount: balance, status: 'confirmed', category: null, notes: reason, transfer_group_id: a.p_request, created_by_user_id: a.p_actor, approved_by_user_id: a.p_actor, approved_at: now }),
                ]
                : [defaults('treasury_ledger_entries', { organization_id: org, account_id: from, entry_type: 'adjustment', amount: -balance, status: 'confirmed', category: 'correction', notes: reason, counterparty_text: a.p_counterparty ?? null, created_by_user_id: a.p_actor, approved_by_user_id: a.p_actor, approved_at: now })];
            if (ledgerViolation([...L(), ...rows], rows)) return answer('refused');
            L().push(...rows);
            if (to !== null) moveBalance(to, balance);
            acct.balance_cached = 0;
            acct.is_active = false;
            acct.updated_at = now;
            return to !== null ? answer('moved') : answer('written_off', String(rows[0].id));
        },
        // 041's finance_file_statement, in its order: the shapes; a retry of the request id answered first; the alt's
        // counted accounts (active, or archived still holding money) none `missing`, any not its booked sum `drift`, their
        // sum not the figure seen `changed`; a live actor; agreeing: the row (no reason); disagreeing: `waiting` while any
        // entry on an account naming the alt is pending or receivable, a reason, `no_account` when none is active, an
        // active account of that alt kept at or above zero (`short`), then ONE confirmed CORRECTION and the row.
        finance_file_statement: (a, call) => {
            const answer = (outcome: string, sid: unknown = null, eid: unknown = null) => ({ data: [{ outcome, statement_id: sid, entry_id: eid }], error: null });
            const REASONS = ['unrecorded_spend', 'deposit_never_arrived', 'game_reset', 'unknown'];
            const org = a.p_org;
            if ([a.p_org, a.p_actor, a.p_handle, a.p_ledger_total, a.p_typed, a.p_request].some(isNullish)
                || !/^[A-Za-z0-9_-]{1,60}$/.test(String(a.p_handle)) || Number(a.p_typed) < 0
                || (!isNullish(a.p_reason) && !REASONS.includes(String(a.p_reason)))
                || (!isNullish(a.p_notes) && (String(a.p_notes).length < 1 || String(a.p_notes).length > 500))) return answer('refused');
            const key = String(a.p_handle).toLowerCase();
            const S = tables.treasury_statements;
            const prior = S.find((st) => st.organization_id === org && st.request_id === a.p_request);
            if (prior) {
                const same = String(prior.game_handle).toLowerCase() === key && Number(prior.ledger_total) === Number(a.p_ledger_total)
                    && Number(prior.typed_total) === Number(a.p_typed) && (prior.reason ?? null) === (a.p_reason ?? null);
                return same ? answer(Number(prior.difference) === 0 ? 'agreed' : 'corrected', prior.id, prior.correction_entry_id ?? null) : answer('refused');
            }
            const named = tables.treasury_accounts.filter((x) => x.organization_id === org && typeof x.game_handle === 'string' && x.game_handle.toLowerCase() === key);
            const counted = named.filter((x) => x.is_active !== false || Number(x.balance_cached) !== 0).sort((x, y) => Number(x.id) - Number(y.id));
            if (counted.length === 0) return answer('missing');
            const bookedSum = (id: unknown) => L().filter((e) => Number(e.account_id) === Number(id) && ['confirmed', 'reversed'].includes(String(e.status)))
                .reduce((t, e) => t + Number(e.amount), 0);
            if (counted.some((x) => Number(x.balance_cached) !== bookedSum(x.id))) return answer('drift');
            const ledger = counted.reduce((t, x) => t + Number(x.balance_cached), 0);
            if (ledger !== Number(a.p_ledger_total)) return answer('changed');
            if (!tables.users.some((u) => Number(u.id) === Number(a.p_actor) && u.organization_id === org && isNullish(u.deleted_at))) return answer('refused');
            const ids = counted.map((x) => Number(x.id));
            const entryCount = L().filter((e) => e.organization_id === org && ['confirmed', 'reversed'].includes(String(e.status)) && ids.includes(Number(e.account_id))).length;
            const accounts = counted.map((x) => ({ id: Number(x.id), balance: Number(x.balance_cached) }));
            const diff = Number(a.p_typed) - ledger;
            const base = { organization_id: org, request_id: a.p_request, game_handle: a.p_handle, accounts, entry_count: entryCount, ledger_total: ledger, typed_total: Number(a.p_typed), difference: diff, filed_by: a.p_actor };
            if (diff === 0) {
                if (!isNullish(a.p_reason)) return answer('refused');
                db.beforeWrite(call);
                const row = defaults('treasury_statements', base);
                S.push(row);
                return answer('agreed', row.id);
            }
            if (L().some((e) => e.organization_id === org && ['pending', 'receivable'].includes(String(e.status)) && named.some((x) => Number(x.id) === Number(e.account_id)))) return answer('waiting');
            if (isNullish(a.p_reason)) return answer('refused');
            if (!named.some((x) => x.is_active !== false)) return answer('no_account');
            if (isNullish(a.p_account)) return answer('refused');
            const target = named.find((x) => Number(x.id) === Number(a.p_account) && x.is_active !== false);
            if (!target) return answer('refused');
            if (Number(target.balance_cached) + diff < 0) return answer('short');
            db.beforeWrite(call);
            const now = serverNow();
            const entry = defaults('treasury_ledger_entries', {
                organization_id: org, account_id: target.id, entry_type: 'adjustment', amount: diff, status: 'confirmed', category: 'correction',
                notes: a.p_notes ?? null, created_by_user_id: a.p_actor, approved_by_user_id: a.p_actor, approved_at: now,
            });
            if (ledgerViolation([...L(), entry], [entry])) return answer('refused');
            L().push(entry);
            target.balance_cached = Number(target.balance_cached) + diff;
            target.updated_at = now;
            const row = defaults('treasury_statements', { ...base, reason: a.p_reason, correction_account_id: target.id, correction_entry_id: entry.id, filed_at: now });
            S.push(row);
            return answer('corrected', row.id, entry.id);
        },
        // 041's finance_statement_heads: each named alt's last statement (filed_at, then id), at most 500 alts.
        finance_statement_heads: (a) => {
            const hs = Array.isArray(a.p_handles) ? (a.p_handles as unknown[]).map((x) => String(x).toLowerCase()) : null;
            if (isNullish(a.p_org) || !hs || hs.length > 500) return { data: null, error: { code: '22023', message: 'finance_statement_heads takes an org and at most 500 alts' } };
            const best = new Map<string, Row>();
            for (const st of tables.treasury_statements) {
                const k = String(st.game_handle).toLowerCase();
                if (st.organization_id !== a.p_org || !hs.includes(k)) continue;
                const b = best.get(k);
                if (!b || String(st.filed_at) > String(b.filed_at) || (st.filed_at === b.filed_at && String(st.id) > String(b.id))) best.set(k, st);
            }
            return { data: [...best.entries()].map(([k, st]) => ({ handle_key: k, id: st.id, filed_at: st.filed_at, difference: st.difference, closed_at: st.closed_at ?? null })), error: null };
        },
        // 041's finance_drift_check: one page of the org's accounts after p_after (p_limit clamped to 1-500), in id order,
        // each against its booked sum: a new fault claimed (seen now, newly_seen once), a standing one refreshed, an agreeing
        // one cleared, every one stamped checked (updated_at kept).
        finance_drift_check: (a, call) => {
            if (isNullish(a.p_org)) return { data: null, error: null };
            const limit = Math.min(Math.max(isNullish(a.p_limit) ? 500 : Number(a.p_limit), 1), 500);
            const page = tables.treasury_accounts
                .filter((x) => x.organization_id === a.p_org && (isNullish(a.p_after) || Number(x.id) > Number(a.p_after)))
                .sort((x, y) => Number(x.id) - Number(y.id)).slice(0, limit);
            if (page.length === 0) return { data: { last_id: null, checked: 0, faults: [], cleared: [] }, error: null };
            db.beforeWrite(call);
            const now = serverNow();
            const faults: Row[] = [];
            const cleared: number[] = [];
            for (const x of page) {
                const cached = Number(x.balance_cached);
                const computed = booked(x.id);
                const wasSeen = !isNullish(x.drift_seen_at);
                x.drift_checked_at = now;
                if (cached === computed) {
                    Object.assign(x, { drift_seen_at: null, drift_cached: null, drift_computed: null });
                    if (wasSeen) cleared.push(Number(x.id));
                } else {
                    Object.assign(x, { drift_seen_at: wasSeen ? x.drift_seen_at : now, drift_cached: cached, drift_computed: computed });
                    faults.push({ account_id: Number(x.id), cached, computed, newly_seen: !wasSeen });
                }
            }
            return { data: { last_id: Number(page[page.length - 1].id), checked: page.length, faults, cleared }, error: null };
        },
        // 041's finance_recompute_balance: the account in the org, its stored balance and booked sum the two figures the
        // operator saw (else `changed`), then the stored balance set to the booked sum and the stamps cleared (`recomputed`),
        // or, already agreeing, a stale fault cleared (`agrees`). The ledger is not written.
        finance_recompute_balance: (a, call) => {
            if ([a.p_org, a.p_account, a.p_cached, a.p_computed].some(isNullish)) return { data: 'refused', error: null };
            const x = tables.treasury_accounts.find((r) => Number(r.id) === Number(a.p_account) && r.organization_id === a.p_org);
            if (!x) return { data: 'missing', error: null };
            const cached = Number(x.balance_cached);
            const computed = booked(x.id);
            if (cached !== Number(a.p_cached) || computed !== Number(a.p_computed)) return { data: 'changed', error: null };
            db.beforeWrite(call);
            if (cached === computed) {
                if (!isNullish(x.drift_seen_at)) Object.assign(x, { drift_seen_at: null, drift_cached: null, drift_computed: null });
                return { data: 'agrees', error: null };
            }
            const now = serverNow();
            Object.assign(x, { balance_cached: computed, updated_at: now, drift_checked_at: now, drift_seen_at: null, drift_cached: null, drift_computed: null });
            return { data: 'recomputed', error: null };
        },
        // 010's finance_transfer, in its order: the arguments; both accounts of the org (locked, active
        // or not); a replay of the request answered BEFORE anything that may have changed since (an
        // account archived, the actor gone); then active accounts, a live actor, no overdraw.
        finance_transfer: (a, call) => {
            const org = String(a.p_org);
            const from = Number(a.p_from);
            const to = Number(a.p_to);
            const amount = Number(a.p_amount);
            const reason = typeof a.p_reason === 'string' ? a.p_reason.trim() : '';
            const request = String(a.p_request);
            if (!org || from === to || !(amount > 0) || reason.length < 1 || reason.length > 500) return { data: null, error: null };
            const accounts = tables.treasury_accounts.filter((x) => (Number(x.id) === from || Number(x.id) === to) && x.organization_id === org);
            if (accounts.length !== 2) return { data: null, error: null };
            const legs = L().filter((r) => r.organization_id === org && r.transfer_group_id === request);
            if (legs.length > 0) {
                const exact = legs.length === 2
                    && legs.some((r) => r.entry_type === 'transfer' && Number(r.account_id) === from && Number(r.amount) === -amount)
                    && legs.some((r) => r.entry_type === 'transfer' && Number(r.account_id) === to && Number(r.amount) === amount);
                return { data: exact ? request : null, error: null };
            }
            if (accounts.some((x) => x.is_active === false)) return { data: null, error: null };
            const actor = tables.users.find((u) => Number(u.id) === Number(a.p_actor) && u.organization_id === org && isNullish(u.deleted_at));
            if (!actor) return { data: null, error: null };
            const src = db.account(from);
            if (!src || Number(src.balance_cached) < amount) return { data: null, error: null };
            db.beforeWrite(call);
            const now = serverNow();
            const leg = (account: number, signed: number): Row => defaults('treasury_ledger_entries', {
                organization_id: org, account_id: account, entry_type: 'transfer', amount: signed, status: 'confirmed',
                category: null, notes: reason, approved_by_user_id: a.p_actor, approved_at: now,
                created_by_user_id: a.p_actor, transfer_group_id: request,
            });
            const pair = [leg(from, -amount), leg(to, amount)];
            const v = ledgerViolation([...L(), ...pair], pair);
            if (v) return { data: null, error: null };
            L().push(...pair);
            moveBalance(from, -amount);
            moveBalance(to, amount);
            return { data: request, error: null };
        },
    };

    db.client = {
        from: (table: string) => builder(table),
        rpc: (fn: string, args: Row = {}, opts: { count?: string } = {}) => {
            const call: Call = { table: fn, verb: 'rpc', columns: null, head: false, count: opts.count === 'exact', preds: [], orders: [], limit: null, range: null, rows: null, patch: null, args };
            calls.push(call);
            // A set-returning function: PostgREST filters, orders and pages its rows like a table's.
            if (fn === 'finance_ledger_search') {
                return builder('treasury_ledger_entries', { preds: [{ op: 'fn', col: '', val: searchable(args) }], count: opts.count === 'exact' }) as unknown as Promise<{ data: unknown; error: DbError | null }>;
            }
            const injected = db.fail(call);
            if (injected) return Promise.resolve({ data: null, error: injected });
            const impl = rpcImpl[fn];
            if (!impl) return Promise.resolve({ data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fn}` } });
            return Promise.resolve(impl(args, call));
        },
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => {},
    };
    return db;
}

/** A ledger row as the database would hold it (every column present). */
export function ledgerRow(r: Row): Row {
    const full: Row = {};
    for (const c of COLUMNS.treasury_ledger_entries) full[c] = null;
    const now = serverNow();
    return Object.assign(full, { id: randomUUID(), status: 'pending', created_at: now, updated_at: now }, r);
}
