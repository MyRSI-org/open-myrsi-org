// A row-store fake of the Supabase service client for the Intelligence WRITE tests. It stands in for
// `lib/supabaseServer.js`, so the REAL lib/db/intel*.ts writers run against it, the real broadcastToOrg and notify()
// included (their signals land in `emits`).
//
//   - intel_subjects.handle_key is GENERATED (lower(btrim(handle))) by the "database" here, never by the code under test;
//     UNIQUE (organization_id, kind, handle_key) answers 23505 to a plain insert and drives an upsert's ON CONFLICT;
//   - the other unique keys an upsert names (UNIQUES below) and the primary keys of the link tables;
//   - FK RESTRICT on platform_location_id (a key the catalogue does not hold is 23503), and the composite subject keys
//     (a subject of another org is 23503);
//   - PostgREST's response cap: at most `maxRows` (1,000) rows per response, whatever .limit() asks;
//   - select(cols) projects; a one-to-many child embed `child(col)` lists the child rows; a to-one embed
//     `alias:table!fkey(cols)` resolves through REL; `{ count: 'exact', head: true }` answers a count alone;
//   - filters: eq neq in is not(col,'is',null) lt lte gt gte ilike (PostgREST's `*` read as `%`) filter(col,'imatch',re)
//     or('a.op.v,and(...)'), order, range, limit,
//     single / maybeSingle; insert / update / delete / upsert with `.select()` returning the written rows.
// Every call lands in `calls`; `failNext` makes the next call on a table and verb answer an error; `beforeWrite` lets a
// test run code just before a write executes (a racing writer).

import { jsonPathOf, jsonPathValue } from '../helpers/fakePostgrest';
import { asSent, routeRealtimeSignals } from '../helpers/realtimeCapture';

export type Row = Record<string, unknown>;
type Op = 'eq' | 'neq' | 'in' | 'is' | 'isnot' | 'gt' | 'lt' | 'lte' | 'gte' | 'ilike' | 'imatch' | 'cs' | 'or' | 'and';
export interface Pred { op: Op; col: string; val: unknown }
export type Verb = 'select' | 'insert' | 'update' | 'delete' | 'upsert';
export interface Call { table: string; verb: Verb; columns: string | null; preds: Pred[]; patch: Row | null; rows: Row[] | null; onConflict: string | null; via?: string }
export interface Emit { channel: string; event: string; payload: Record<string, unknown> }
export interface PgError { code?: string; message: string }

/** Unique keys an insert or upsert can hit (beyond `id`), per table. */
const UNIQUES: Record<string, string[][]> = {
    intel_subjects: [['organization_id', 'kind', 'handle_key']],
    intel_standings: [['subject_id']],
    intel_source_tiers: [['organization_id', 'partner_organization_id'], ['organization_id', 'feed_id']],
    intel_report_limiting_markers: [['report_id', 'marker_id']],
    intel_bulletin_limiting_markers: [['bulletin_id', 'marker_id']],
    warrant_limiting_markers: [['warrant_id', 'marker_id']],
    intel_task_takers: [['task_id', 'user_id']],
    intel_watch: [['subject_id', 'user_id']],
};

/** One-to-many embeds: parent table → child table → the child's column naming the parent's id. */
const CHILDREN: Record<string, Record<string, string>> = {
    intel_reports: { intel_report_limiting_markers: 'report_id' },
    warrants: { warrant_limiting_markers: 'warrant_id' },
    intel_bulletins: { intel_bulletin_limiting_markers: 'bulletin_id' },
};

/** To-one embeds by FK name: fkey → [from column, target table]. */
const REL: Record<string, [string, string]> = {
    intel_report_questions_report_id_fkey: ['report_id', 'intel_reports'],
    intel_bulletins_created_by_id_fkey: ['created_by_id', 'users'],
    // The v15 record search (lib/db/intel.ts INTEL_REPORT_SELECT), for tests/intelBypassNarrowed.
    intel_reports_created_by_id_fkey: ['created_by_id', 'users'],
    // The v15 advisory readers' embeds (lib/db.ts WARRANT_SELECT), for the fence test.
    warrants_issued_by_fkey: ['issued_by', 'users'],
    warrants_claimed_by_fkey: ['claimed_by', 'users'],
};

/** To-one embeds named without an FK hint: "table.target" → [from column, target table]. */
const REL_BY_TABLE: Record<string, [string, string]> = {
    'warrants.trusted_intel_feeds': ['source_feed_id', 'trusted_intel_feeds'],
    'intel_reports.trusted_intel_feeds': ['source_feed_id', 'trusted_intel_feeds'],
};

/** Composite keys onto a subject of the SAME org (024): table → the subject column. */
const SUBJECT_KEYS: Record<string, string> = {
    intel_reports: 'subject_id', warrants: 'subject_id', intel_bulletins: 'subject_id', intel_collection_tasks: 'subject_id',
    intel_eyes_requests: 'subject_id', intel_watch: 'subject_id', intel_standings: 'subject_id', intel_standing_changes: 'subject_id',
};

const isNullish = (v: unknown) => v === null || v === undefined;
/** Postgres btrim() trims spaces only; lower() here is the fake database's, standing in for Postgres's. */
const handleKeyOf = (h: unknown): string => String(h ?? '').replace(/^ +| +$/g, '').toLowerCase();

function splitTop(s: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let cur = '';
    for (const c of s) {
        if (c === '(') depth++;
        if (c === ')') depth--;
        if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
        cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}

interface Embed { alias: string; table: string; fk: string | null; cols: string }
function parseSelect(columns: string | null): { cols: string[]; embeds: Embed[] } {
    const cols: string[] = [];
    const embeds: Embed[] = [];
    if (!columns) return { cols, embeds };
    for (const item of splitTop(columns.replace(/\s+/g, ' '))) {
        const m = /^(?:([A-Za-z_]\w*):)?([A-Za-z_]\w*)(?:!([A-Za-z_]\w*))?\((.*)\)$/.exec(item);
        if (m) embeds.push({ alias: m[1] || m[2], table: m[2], fk: m[3] ?? null, cols: m[4] });
        else {
            if (item === '*') throw new Error('fake db: a wildcard select (Rule 1)');
            cols.push(item);
        }
    }
    return { cols, embeds };
}

const ISO = /^\d{4}-\d{2}-\d{2}T/;
function cmp(a: unknown, b: unknown): number {
    if (typeof a === 'string' && typeof b === 'string' && ISO.test(a) && ISO.test(b)) return Date.parse(a) - Date.parse(b);
    const na = Number(a), nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb) && a !== '' && b !== '') return na - nb;
    return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

/**
 * PostgREST ILIKE on an escaped literal: case-insensitive, `%` / `_` wildcards unless escaped. PostgREST first turns every
 * `*` into `%`, an escaped one too (escapeLikePattern's `\*` reaches the database as a literal `%`).
 */
function ilike(v: unknown, raw: string): boolean {
    if (isNullish(v)) return false;
    const pattern = raw.replace(/\*/g, '%');
    let re = '';
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i];
        if (c === '\\' && i + 1 < pattern.length) { re += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); continue; }
        if (c === '%' || c === '*') re += '.*';
        else if (c === '_') re += '.';
        else re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${re}$`, 'is').test(String(v));
}

function test(row: Row, p: Pred): boolean {
    const v = row[p.col];
    switch (p.op) {
        case 'eq': return !isNullish(v) && String(v) === String(p.val);
        case 'neq': return !isNullish(v) && String(v) !== String(p.val);
        case 'in': return !isNullish(v) && (p.val as unknown[]).map(String).includes(String(v));
        case 'is': return p.val === null ? isNullish(v) : v === p.val;
        case 'isnot': return p.val === null ? !isNullish(v) : v !== p.val;
        case 'gt': return !isNullish(v) && cmp(v, p.val) > 0;
        case 'lt': return !isNullish(v) && cmp(v, p.val) < 0;
        case 'lte': return !isNullish(v) && cmp(v, p.val) <= 0;
        case 'gte': return !isNullish(v) && cmp(v, p.val) >= 0;
        case 'ilike': return ilike(v, String(p.val));
        case 'imatch': return typeof v === 'string' && new RegExp(String(p.val), 'i').test(v);
        case 'cs': return Array.isArray(v) && (p.val as unknown[]).every((x) => (v as unknown[]).map(String).includes(String(x)));
        case 'or': return (p.val as Pred[]).some((q) => test(row, q));
        case 'and': return (p.val as Pred[]).every((q) => test(row, q));
    }
}

function parseOr(expr: string): Pred[] {
    return splitTop(expr).map((part) => {
        const nested = /^and\((.*)\)$/.exec(part);
        if (nested) return { op: 'and', col: '', val: parseOr(nested[1]) } as Pred;
        const m = /^([a-z_]+)\.(not\.)?([a-z]+)\.(.*)$/.exec(part);
        if (!m) throw new Error(`fake db: unmodelled or() term ${part}`);
        const [, col, not, op, rawVal] = m;
        if (op === 'in') {
            const vals = rawVal.replace(/^\(|\)$/g, '').split(',').filter(Boolean);
            return { op: 'in', col, val: vals } as Pred;
        }
        if (op === 'cs') return { op: 'cs', col, val: rawVal.replace(/^{|}$/g, '').split(',').filter(Boolean) } as Pred;
        // PostgREST's quoted value (lib/pgrest.ts quoteFilterValue): the quotes go, each backslash escape is its character.
        const quoted = /^"(.*)"$/s.exec(rawVal);
        const val = quoted ? quoted[1].replace(/\\(.)/g, '$1') : rawVal === 'null' ? null : rawVal === 'true' ? true : rawVal === 'false' ? false : rawVal;
        if (op === 'is') return { op: not ? 'isnot' : 'is', col, val } as Pred;
        if (['eq', 'neq', 'gt', 'lt', 'lte', 'gte', 'ilike'].includes(op)) return { op, col, val } as Pred;
        throw new Error(`fake db: unmodelled or() operator ${op}`);
    });
}

export interface IntelWriteDb {
    tables: Record<string, Row[]>;
    calls: Call[];
    emits: Emit[];
    maxRows: number;
    failNext: Array<{ table: string; verb: Verb; error: PgError }>;
    /** Runs just before the matching write executes (once): a racing writer. */
    beforeWrite: Array<{ table: string; verb: Verb; run: () => void }>;
    /** Every rpc call (the 026 functions modelled below; any other answers { data: null }). */
    rpcs: Array<{ fn: string; args: Row }>;
    client: unknown;
    rows(table: string): Row[];
    writes(table?: string): Call[];
    reset(): void;
}

let uuidSeq = 0;
const nextUuid = (): string => {
    uuidSeq += 1;
    const n = uuidSeq.toString(16).padStart(12, '0');
    return `00000000-0000-4000-8000-${n}`;
};

export function makeIntelWriteDb(): IntelWriteDb {
    const db: IntelWriteDb = {
        tables: {},
        calls: [],
        emits: [],
        maxRows: 1000,
        failNext: [],
        beforeWrite: [],
        rpcs: [],
        client: null,
        rows(table: string) { return (this.tables[table] ||= []); },
        writes(table?: string) { return this.calls.filter((c) => c.verb !== 'select' && (!table || c.table === table)); },
        reset() {
            this.tables = {};
            this.calls = [];
            this.emits = [];
            this.maxRows = 1000;
            this.failNext = [];
            this.beforeWrite = [];
            this.rpcs = [];
        },
    };
    let serial = 5000;

    const conflictKey = (table: string, row: Row, cols: string[]): string | null =>
        cols.some((c) => isNullish(row[c])) ? null : cols.map((c) => String(row[c])).join('|');

    /** The constraints a written row must pass. Returns a Postgres error, or null. */
    function violates(table: string, row: Row, self: Row | null): PgError | null {
        const store = db.rows(table);
        for (const cols of [['id'], ...(UNIQUES[table] ?? [])]) {
            const key = conflictKey(table, row, cols);
            if (key === null) continue;
            if (store.some((r) => r !== self && conflictKey(table, r, cols) === key)) return { code: '23505', message: `duplicate key on ${table}(${cols.join(',')})` };
        }
        if ('platform_location_id' in row && !isNullish(row.platform_location_id)) {
            if (!db.rows('platform_locations').some((p) => String(p.id) === String(row.platform_location_id))) return { code: '23503', message: 'platform_location_id is not in platform_locations' };
        }
        const subjectCol = SUBJECT_KEYS[table];
        if (subjectCol && !isNullish(row[subjectCol])) {
            const ok = db.rows('intel_subjects').some((s) => String(s.id) === String(row[subjectCol]) && String(s.organization_id) === String(row.organization_id));
            if (!ok) return { code: '23503', message: `${table}.${subjectCol} is not a subject of this org` };
        }
        return null;
    }

    function stamp(table: string, row: Row): Row {
        const out: Row = { ...row };
        if (isNullish(out.id) && table !== 'intel_standings' && !['intel_report_limiting_markers', 'intel_bulletin_limiting_markers', 'warrant_limiting_markers', 'intel_task_takers', 'intel_watch'].includes(table)) {
            out.id = table === 'intel_report_questions' || table === 'intel_standing_changes' || table === 'notifications' ? (serial += 1) : nextUuid();
        }
        const now = new Date().toISOString();
        if (['intel_subjects', 'intel_reports', 'warrants', 'intel_bulletins', 'intel_eyes_requests', 'notifications'].includes(table) && isNullish(out.created_at)) out.created_at = now;
        if (table === 'intel_subjects') {
            out.standing_rev ??= 0;
            out.request_only ??= false;
            out.stale_at ??= null;
            out.handle_key = handleKeyOf(out.handle);
        }
        if (table === 'intel_reports') {
            out.review_state ??= 'unverified';
            out.origin ??= 'local';
            out.weightless ??= false;
            out.record_kind ??= 'report';
        }
        if (table === 'intel_bulletins') { out.renewals ??= 0; out.renewals_unsighted ??= 0; out.filed_at ??= null; }
        if (table === 'warrants') { out.closed_at ??= null; out.classification_level ??= 0; out.updated_at ??= now; }
        return out;
    }

    function embedRow(table: string, row: Row, embeds: Embed[]): Row {
        const out: Row = { ...row };
        for (const e of embeds) {
            const childCol = CHILDREN[table]?.[e.table];
            if (childCol) {
                const kids = db.rows(e.table).filter((k) => String(k[childCol]) === String(row.id));
                const inner = parseSelect(e.cols).cols;
                out[e.alias] = kids.map((k) => Object.fromEntries(inner.map((c) => [c, k[c] ?? null])));
                continue;
            }
            const rel = e.fk ? REL[e.fk] : REL_BY_TABLE[`${table}.${e.table}`];
            if (!rel) throw new Error(`fake db: no relationship ${table} -> ${e.table}`);
            const target = db.rows(rel[1]).find((t) => String(t.id) === String(row[rel[0]]));
            const inner = parseSelect(e.cols).cols;
            out[e.alias] = target ? Object.fromEntries(inner.map((c) => [c, target[c] ?? null])) : null;
        }
        return out;
    }

    function builder(table: string) {
        let verb: Verb = 'select';
        let columns: string | null = null;
        let head = false;
        let wantCount = false;
        const preds: Pred[] = [];
        const orders: Array<{ col: string; asc: boolean; nullsFirst: boolean | undefined }> = [];
        let range: [number, number] | null = null;
        let limit: number | null = null;
        let patch: Row | null = null;
        let rowsIn: Row[] = [];
        let returning = false;
        let onConflict: string | null = null;
        let ignoreDuplicates = false;

        const project = (row: Row): Row => {
            const { cols, embeds } = parseSelect(columns);
            const withEmbeds = embedRow(table, row, embeds);
            const out: Row = {};
            for (const c of cols) {
                // A JSON path (`alias:value->field`) answers as PostgREST does, under its own name.
                if (c.includes('->')) { const path = jsonPathOf(c); out[path.name] = jsonPathValue(withEmbeds[path.column], path); continue; }
                out[c] = withEmbeds[c] ?? null;
            }
            for (const e of embeds) out[e.alias] = withEmbeds[e.alias];
            return out;
        };

        const run = (): { data: unknown; count?: number | null; error: PgError | null } => {
            db.calls.push({ table, verb, columns, preds: [...preds], patch, rows: verb === 'insert' || verb === 'upsert' ? rowsIn : null, onConflict });
            const fi = db.failNext.findIndex((f) => f.table === table && f.verb === verb);
            if (fi >= 0) {
                const [f] = db.failNext.splice(fi, 1);
                return { data: null, count: null, error: f.error };
            }
            if (verb !== 'select') {
                const bi = db.beforeWrite.findIndex((w) => w.table === table && w.verb === verb);
                if (bi >= 0) { const [w] = db.beforeWrite.splice(bi, 1); w.run(); }
            }
            const store = db.rows(table);
            if (verb === 'insert' || verb === 'upsert') {
                const written: Row[] = [];
                const staged: Row[] = [];
                for (const r of rowsIn) {
                    if ('handle_key' in r) return { data: null, error: { code: '428C9', message: 'cannot insert a non-DEFAULT value into column "handle_key" (generated)' } };
                    const row = stamp(table, r);
                    if (verb === 'upsert') {
                        const target = (onConflict ?? 'id').split(',').map((c) => c.trim());
                        const key = conflictKey(table, row, target);
                        const existing = key === null ? undefined : store.find((x) => conflictKey(table, x, target) === key);
                        if (existing) {
                            if (ignoreDuplicates) continue;
                            const merged = { ...existing, ...r };
                            if (table === 'intel_subjects') merged.handle_key = handleKeyOf(merged.handle);
                            const err = violates(table, merged, existing);
                            if (err) return { data: null, error: err };
                            Object.assign(existing, merged);
                            written.push(existing);
                            continue;
                        }
                    }
                    const err = violates(table, row, null) ?? (staged.some((s) => s.id === row.id) ? { code: '23505', message: 'dup in batch' } : null);
                    if (err) return { data: null, error: err };
                    staged.push(row);
                }
                for (const row of staged) { store.push(row); written.push(row); }
                return { data: returning ? written.map(project) : null, error: null };
            }
            const matched = store.filter((r) => preds.every((p) => test(r, p)));
            if (verb === 'update') {
                for (const r of matched) {
                    const merged = { ...r, ...patch };
                    if (table === 'intel_subjects') merged.handle_key = handleKeyOf(merged.handle);
                    const err = violates(table, merged, r);
                    if (err) return { data: null, error: err };
                }
                for (const r of matched) {
                    Object.assign(r, patch);
                    if (table === 'intel_subjects') r.handle_key = handleKeyOf(r.handle);
                }
                return { data: returning ? matched.map(project) : null, error: null };
            }
            if (verb === 'delete') {
                db.tables[table] = store.filter((r) => !matched.includes(r));
                // ON DELETE CASCADE / SET NULL the writers rely on.
                for (const d of matched) {
                    if (table === 'intel_reports') {
                        db.tables.intel_report_limiting_markers = db.rows('intel_report_limiting_markers').filter((m) => m.report_id !== d.id);
                        db.tables.intel_report_questions = db.rows('intel_report_questions').filter((q) => q.report_id !== d.id);
                    }
                    if (table === 'warrants') {
                        db.tables.warrant_limiting_markers = db.rows('warrant_limiting_markers').filter((m) => m.warrant_id !== d.id);
                        db.tables.warrant_notes = db.rows('warrant_notes').filter((n) => n.warrant_id !== d.id);
                    }
                    if (table === 'intel_bulletins') {
                        db.tables.intel_bulletin_limiting_markers = db.rows('intel_bulletin_limiting_markers').filter((m) => m.bulletin_id !== d.id);
                        for (const r of db.rows('intel_reports')) if (r.bulletin_id === d.id) r.bulletin_id = null;
                    }
                }
                return { data: returning ? matched.map(project) : null, count: matched.length, error: null };
            }
            let rows = matched;
            for (const o of [...orders].reverse()) {
                rows = [...rows].sort((a, b) => {
                    const va = a[o.col]; const vb = b[o.col];
                    const nullsFirst = o.nullsFirst ?? !o.asc;
                    if (isNullish(va) && isNullish(vb)) return 0;
                    if (isNullish(va)) return nullsFirst ? -1 : 1;
                    if (isNullish(vb)) return nullsFirst ? 1 : -1;
                    return o.asc ? cmp(va, vb) : -cmp(va, vb);
                });
            }
            const total = rows.length;
            if (head) return { data: null, count: total, error: null };
            if (range) rows = rows.slice(range[0], range[1] + 1);
            if (limit !== null) rows = rows.slice(0, limit);
            rows = rows.slice(0, db.maxRows);
            return { data: rows.map(project), count: wantCount ? total : null, error: null };
        };

        const b = {
            select(cols?: string, opts?: { count?: string; head?: boolean }) {
                if (verb === 'select') { columns = cols ?? null; head = !!opts?.head; wantCount = !!opts?.count; } else { returning = true; columns = cols ?? null; }
                if (cols === undefined && verb === 'select') throw new Error('fake db: an argument-less select (Rule 1)');
                return b;
            },
            insert(r: Row | Row[]) { verb = 'insert'; rowsIn = Array.isArray(r) ? r : [r]; return b; },
            upsert(r: Row | Row[], opts?: { onConflict?: string; ignoreDuplicates?: boolean }) {
                verb = 'upsert'; rowsIn = Array.isArray(r) ? r : [r]; onConflict = opts?.onConflict ?? null; ignoreDuplicates = !!opts?.ignoreDuplicates; return b;
            },
            update(p: Row) { verb = 'update'; patch = p; return b; },
            delete() { verb = 'delete'; return b; },
            eq(col: string, val: unknown) { preds.push({ op: 'eq', col, val }); return b; },
            neq(col: string, val: unknown) { preds.push({ op: 'neq', col, val }); return b; },
            gt(col: string, val: unknown) { preds.push({ op: 'gt', col, val }); return b; },
            lt(col: string, val: unknown) { preds.push({ op: 'lt', col, val }); return b; },
            lte(col: string, val: unknown) { preds.push({ op: 'lte', col, val }); return b; },
            gte(col: string, val: unknown) { preds.push({ op: 'gte', col, val }); return b; },
            in(col: string, val: unknown[]) { preds.push({ op: 'in', col, val }); return b; },
            is(col: string, val: unknown) { preds.push({ op: 'is', col, val }); return b; },
            ilike(col: string, val: string) { preds.push({ op: 'ilike', col, val }); return b; },
            filter(col: string, op: string, val: string) {
                if (op !== 'imatch') throw new Error(`fake db: unmodelled filter(${col}, ${op})`);
                preds.push({ op: 'imatch', col, val }); return b;
            },
            contains(col: string, val: unknown[]) { preds.push({ op: 'cs', col, val }); return b; },
            not(col: string, op: string, val: unknown) {
                if (op === 'eq') { preds.push({ op: 'neq', col, val }); return b; }
                if (op !== 'is') throw new Error(`fake db: unmodelled not(${op})`);
                preds.push({ op: 'isnot', col, val });
                return b;
            },
            or(expr: string) { preds.push({ op: 'or', col: '', val: parseOr(expr) }); return b; },
            order(col: string, opts?: { ascending?: boolean; nullsFirst?: boolean }) { orders.push({ col, asc: opts?.ascending !== false, nullsFirst: opts?.nullsFirst }); return b; },
            range(from: number, to: number) { range = [from, to]; return b; },
            limit(n: number) { limit = n; return b; },
            async single() {
                const r = run();
                if (r.error) return r;
                const rows = Array.isArray(r.data) ? r.data : [];
                if (rows.length !== 1) return { data: null, error: { code: 'PGRST116', message: 'not exactly one row' } };
                return { data: rows[0], error: null };
            },
            async maybeSingle() {
                const r = run();
                if (r.error) return r;
                const rows = Array.isArray(r.data) ? r.data : [];
                if (rows.length > 1) return { data: null, error: { code: 'PGRST116', message: 'more than one row' } };
                return { data: rows[0] ?? null, error: null };
            },
            then<T>(resolve: (v: { data: unknown; count?: number | null; error: unknown }) => T, reject?: (e: unknown) => T) {
                try { return Promise.resolve(resolve(run())); } catch (e) { return reject ? Promise.resolve(reject(e)) : Promise.reject(e); }
            },
        };
        return b;
    }


    // ── The 026 classification functions, modelled (the SQL itself is proved on PGlite by a separate proof: 026-proof) ──
    // One call is one transaction: any beforeWrite hook on a table the function writes runs FIRST (a crossing writer that
    // committed before the row lock was taken), then the compare-and-set, then every write or none. Each write it makes is
    // recorded in `calls` with `via` naming the function; `rpcs` records every call, refused ones too.
    const raise = (message: string, code = 'P0001') => ({ data: null, error: { code, message } as PgError });
    const idSet = (xs: unknown): number[] => [...new Set(((xs ?? []) as unknown[]).filter((x) => !isNullish(x)).map(Number))].sort((a, b) => a - b);
    const sameSet = (a: number[], b: number[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
    const fireHooks = (pairs: Array<[string, Verb]>): void => {
        for (const [table, verb] of pairs) {
            for (let i = db.beforeWrite.findIndex((w) => w.table === table && w.verb === verb); i >= 0; i = db.beforeWrite.findIndex((w) => w.table === table && w.verb === verb)) {
                const [w] = db.beforeWrite.splice(i, 1);
                w.run();
            }
        }
    };
    const markersInOrgOf = (org: unknown, ids: number[]): boolean =>
        ids.every((m) => db.rows('security_limiting_markers').some((s) => Number(s.id) === m && String(s.organization_id) === String(org)));
    const record = (via: string, table: string, verb: Verb, patch: Row | null, rows: Row[] | null): void => {
        db.calls.push({ table, verb, columns: null, preds: [], patch, rows, onConflict: null, via });
    };
    const REPORT_FIELDS = ['summary', 'sureness', 'platform_location_id', 'place_text', 'occurred_at', 'tags', 'evidence_urls', 'affiliated_org', 'suggested_level', 'subject_id', 'subject_type'];
    const ADVISORY_FIELDS = ['severity', 'action', 'reason', 'instruction', 'review_due_at', 'review_flagged_at'];
    const RPCS: Record<string, (a: Row) => { data: unknown; error: PgError | null }> = {
        intel_report_reclassify(a) {
            const via = 'intel_report_reclassify';
            fireHooks([['intel_reports', 'update'], ['intel_report_limiting_markers', 'upsert'], ['intel_report_limiting_markers', 'delete']]);
            const mode = String(a.p_mode);
            if (!['author', 'officer', 'accept'].includes(mode)) return raise('intel_report_reclassify: unknown mode', '22023');
            const fields = (a.p_fields ?? {}) as Row;
            if (Object.keys(fields).some((k) => !REPORT_FIELDS.includes(k))) return raise('intel_report_reclassify: not a field it writes', '22023');
            const row = db.rows('intel_reports').find((r) => String(r.id) === String(a.p_report) && String(r.organization_id) === String(a.p_org));
            if (!row) return raise('report_gone');
            const now = idSet(db.rows('intel_report_limiting_markers').filter((m) => String(m.report_id) === String(row.id)).map((m) => m.marker_id));
            if ((mode === 'author' || mode === 'accept') && row.review_state !== 'unverified') return raise('report_decided');
            if (row.review_state !== a.p_seen_state || Number(row.classification_level) !== Number(a.p_seen_level) || !sameSet(now, idSet(a.p_seen_markers))) return raise('report_moved');
            const next = idSet(a.p_markers);
            if (!markersInOrgOf(a.p_org, next)) return raise('marker_not_in_org');
            const merged: Row = { ...row, ...fields, classification_level: a.p_level };
            if (mode === 'accept') Object.assign(merged, { review_state: 'accepted', accepted_at: a.p_now ?? new Date().toISOString(), accepted_by: a.p_actor });
            const err = violates('intel_reports', merged, row);
            if (err) return { data: null, error: err };
            const add = next.filter((m) => !now.includes(m));
            const drop = now.filter((m) => !next.includes(m));
            if (add.length > 0) {
                const rows = add.map((marker_id) => ({ report_id: row.id, marker_id }));
                db.rows('intel_report_limiting_markers').push(...rows);
                record(via, 'intel_report_limiting_markers', 'upsert', null, rows);
            }
            if (drop.length > 0) {
                db.tables.intel_report_limiting_markers = db.rows('intel_report_limiting_markers').filter((m) => !(String(m.report_id) === String(row.id) && drop.includes(Number(m.marker_id))));
                record(via, 'intel_report_limiting_markers', 'delete', null, null);
            }
            const patch: Row = Object.fromEntries(Object.keys(merged).filter((k) => merged[k] !== row[k]).map((k) => [k, merged[k]]));
            Object.assign(row, merged);
            record(via, 'intel_reports', 'update', patch, null);
            return { data: row.id, error: null };
        },
        intel_advisory_reclassify(a) {
            const via = 'intel_advisory_reclassify';
            fireHooks([['warrants', 'update'], ['warrant_limiting_markers', 'upsert'], ['warrant_limiting_markers', 'delete']]);
            const fields = (a.p_fields ?? {}) as Row;
            if (Object.keys(fields).some((k) => !ADVISORY_FIELDS.includes(k))) return raise('intel_advisory_reclassify: not a field it writes', '22023');
            const row = db.rows('warrants').find((r) => String(r.id) === String(a.p_advisory) && String(r.organization_id) === String(a.p_org));
            if (!row) return raise('advisory_gone');
            if (!isNullish(row.source_feed_id)) return raise('advisory_foreign');
            if (!isNullish(row.closed_at)) return raise('advisory_closed');
            const now = idSet(db.rows('warrant_limiting_markers').filter((m) => String(m.warrant_id) === String(row.id)).map((m) => m.marker_id));
            if (Number(row.classification_level) !== Number(a.p_seen_level) || !sameSet(now, idSet(a.p_seen_markers))) return raise('advisory_moved');
            const next = idSet(a.p_markers);
            if (!markersInOrgOf(a.p_org, next)) return raise('marker_not_in_org');
            const add = next.filter((m) => !now.includes(m));
            const drop = now.filter((m) => !next.includes(m));
            if (add.length > 0) {
                const rows = add.map((marker_id) => ({ warrant_id: row.id, marker_id, organization_id: a.p_org }));
                db.rows('warrant_limiting_markers').push(...rows);
                record(via, 'warrant_limiting_markers', 'upsert', null, rows);
            }
            if (drop.length > 0) {
                db.tables.warrant_limiting_markers = db.rows('warrant_limiting_markers').filter((m) => !(String(m.warrant_id) === String(row.id) && drop.includes(Number(m.marker_id))));
                record(via, 'warrant_limiting_markers', 'delete', null, null);
            }
            const patch: Row = { ...fields, classification_level: a.p_level, updated_at: new Date().toISOString() };
            Object.assign(row, patch);
            record(via, 'warrants', 'update', patch, null);
            return { data: row.id, error: null };
        },
    };

    db.client = {
        from: (table: string) => builder(table),
        rpc: async (fn: string, args: Row = {}) => {
            db.rpcs.push({ fn, args });
            const run = RPCS[fn];
            return run ? run(args) : { data: null, error: null };
        },
        channel: (name: string) => ({
            httpSend: async (event: string, payload: Record<string, unknown>) => { db.emits.push({ channel: name, event, payload }); return { success: true }; },
            send: async (msg: { event: string; payload: Record<string, unknown> }) => { db.emits.push({ channel: name, event: msg.event, payload: msg.payload }); return 'ok'; },
            subscribe: () => undefined,
        }),
        removeChannel: () => undefined,
    };
    // An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not this channel; the fake built last records it.
    routeRealtimeSignals((s) => { db.emits.push(asSent(s)); });
    return db;
}
