// It stands in for `lib/supabaseServer.js`, so the REAL lib/db code runs against it: the side resolver's
// userHoldsPermission and getSystemRoles, getOrgEnforcement, hasFeature, the listing and contract writers.
//
// What it models, because the code under test depends on it:
//   - eq / neq / in / is filters, and or('a.op.v,and(b.op.v,c.op.v)') with eq inside (the alliance predicate), or
//     a keyset's lt / gt / lte / gte with quoted values, or ilike patterns.
//   - select(cols, { count, head }) answers a count; columns are NOT projected and embeds are not resolved: a test
//     seeds an embed it needs on the row itself (role_permissions carries `permission: { name }`);
//   - insert / update / delete, with `.select()` after a write returning the written rows; insert assigns an id when
//     the row has none; every write is logged in `writes` with its table, verb and the row or patch;
//   - gt / gte / lt / lte (keyset pages, the message fold's hour, the clock's due windows; numbers compare as
//     numbers, else as text), and not(col, 'is', null) (every other not() form is ignored).
//   - a `notifications` row inserted without a created_at is stamped now (the message fold reads it).
//   - limit, maybeSingle / single; rpc and channel are recorded and answer null, unless a test installs an rpc
//     handler (tests/fixtures/marketplaceStageSql.ts models 036's two stage functions) or an insert guard (the
//     ledger's 010 source indexes answering 23505).
//   - The cron lease (lib/cronLock.ts withCronClaim).
//   - a read that fails (a timed-out features read): `readErrors[table]`, given the columns and the eq filters,
//     answers a select with its error.
//   - filter(col, 'eq', json) on a jsonb column, compared as jsonb (the module switches' compare-and-set);
//   - perf 16.0.6 (the clock's pre-reads): inside or(), `col.is.null`, `col.not.is.null` and `col.in.(a,b)` with quoted
//     values; or(expr, { referencedTable }) asks the terms of that embed; and the to-one embeds in EMBEDS, resolved when a
//     select names `alias:table!inner(...)`: a filter on `alias.col` reads the embedded row, a row without one is dropped
//     (inner), and the row read carries the embed under its alias. Every other embed is still not resolved.
import { jsonbEquals } from '../helpers/jsonbEq';

export type Row = Record<string, unknown>;
type Pred = { op: 'eq' | 'neq' | 'in' | 'is' | 'notnull' | 'gt' | 'gte' | 'lt' | 'lte' | 'ilike' | 'or' | 'and' | 'jeq'; col: string; val: unknown };
export interface Write { table: string; verb: 'insert' | 'update' | 'delete'; row: Row }

export interface MarketplaceFakeDb {
    tables: Record<string, Row[]>;
    writes: Write[];
    rpcs: string[];
    client: unknown;
    /** Called once just before the next update on `table` is evaluated (a concurrent writer inside the window). */
    beforeUpdate: { table: string; run: () => void } | null;
    /** Every rpc call with its arguments, in order. */
    rpcCalls: Array<{ name: string; args: Row }>;
    /** An rpc's stand-in, by name; absent answers null. */
    rpcHandlers: Record<string, (args: Row) => { data: unknown; error: unknown }>;
    /** A per-table check run before each inserted row is stored; an error refuses the insert (nothing stored). */
    insertGuards: Record<string, (row: Row, store: Row[]) => { code: string; message: string } | null>;
    /** A per-table id maker for inserted rows without one (a uuid contract, a bigint stage); else `gen-<table>-<n>`. */
    idFor: Record<string, () => unknown>;
    /** A per-table read failure: given a select's columns and its eq filters, an error answers it (null reads as usual). */
    readErrors: Record<string, (cols: string, eq: Row) => { code: string; message: string } | null>;
    /** When set, a select honours its order() calls before its limit (off by default: older suites seed in order). */
    honourOrder: boolean;
    written(table: string, verb?: Write['verb']): Row[];
    reset(): void;
}

const isNullish = (v: unknown): boolean => v === null || v === undefined;

/** A filter's column: `alias.col` reads an embedded row (the select resolved it under its alias), else the row's own. */
function valueOf(row: Row, col: string): unknown {
    if (col in row) return row[col];
    const dot = col.indexOf('.');
    if (dot < 0) return undefined;
    const inner = row[col.slice(0, dot)];
    return inner && typeof inner === 'object' && !Array.isArray(inner) ? (inner as Row)[col.slice(dot + 1)] : undefined;
}

function test(row: Row, p: Pred): boolean {
    const v = valueOf(row, p.col);
    switch (p.op) {
        case 'eq': return !isNullish(v) && String(v) === String(p.val);
        case 'neq': return !isNullish(v) && String(v) !== String(p.val);
        case 'in': return (p.val as unknown[]).map(String).includes(String(v));
        case 'is': return p.val === null ? isNullish(v) : v === p.val;
        case 'gt': return !isNullish(v) && compare(v, p.val) > 0;
        case 'gte': return !isNullish(v) && compare(v, p.val) >= 0;
        case 'lt': return !isNullish(v) && compare(v, p.val) < 0;
        case 'lte': return !isNullish(v) && compare(v, p.val) <= 0;
        case 'notnull': return !isNullish(v);
        case 'ilike': return !isNullish(v) && likeRegex(String(p.val)).test(String(v));
        case 'or': return (p.val as Pred[]).some((q) => test(row, q));
        case 'and': return (p.val as Pred[]).every((q) => test(row, q));
        case 'jeq': return jsonbEquals(v, p.val);
    }
}

/** An ILIKE pattern as an anchored, case-insensitive regular expression: % and _ wild, a backslash escapes the next one. */
function likeRegex(pattern: string): RegExp {
    let out = '';
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i];
        if (c === '\\' && i + 1 < pattern.length) out += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        else if (c === '%') out += '.*';
        else if (c === '_') out += '.';
        else out += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${out}$`, 'is');
}

function compare(a: unknown, b: unknown): number {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    const x = String(a);
    const y = String(b);
    return x < y ? -1 : x > y ? 1 : 0;
}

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

const unquote = (raw: string): string => (/^".*"$/.test(raw) ? raw.slice(1, -1).replace(/\\(["\\])/g, '$1') : raw);

function parseOr(expr: string, prefix = ''): Pred[] {
    return splitTop(expr).map((part) => {
        const nested = /^and\((.*)\)$/.exec(part);
        if (nested) return { op: 'and', col: '', val: parseOr(nested[1], prefix) } as Pred;
        const [bare, op, ...rest] = part.split('.');
        const col = `${prefix}${bare}`;
        const raw = rest.join('.');
        // perf 16.0.6: the clock's pre-reads ask null tests and an id list inside a logic tree.
        if (op === 'is' && raw === 'null') return { op: 'is', col, val: null } as Pred;
        if (op === 'not' && raw === 'is.null') return { op: 'notnull', col, val: null } as Pred;
        if (op === 'in') {
            const list = /^\((.*)\)$/.exec(raw);
            if (!list) throw new Error(`fake db: malformed in() list ${raw}`);
            return { op: 'in', col, val: splitTop(list[1]).map(unquote) } as Pred;
        }
        // A keyset inside an or() (lt / gt / lte / gte), its values double-quoted (lib/pgrest.ts quoteFilterValue).
        if (!['eq', 'lt', 'gt', 'lte', 'gte', 'ilike'].includes(op)) throw new Error(`fake db: unmodelled or() operator ${op}`);
        return { op, col, val: unquote(raw) } as Pred;
    });
}

/** The to-one embeds the fake resolves (perf 16.0.6): by table, the alias's table and the foreign key on the row. */
const EMBEDS: Record<string, Record<string, { table: string; fk: string }>> = {
    marketplace_contract_milestones: { contract: { table: 'marketplace_contracts', fk: 'contract_id' } },
};

/** The `alias:table!inner(` embeds a select names that EMBEDS models for this table. */
function innerEmbedsOf(table: string, cols: string): Array<{ alias: string; table: string; fk: string }> {
    const known = EMBEDS[table];
    if (!known) return [];
    const out: Array<{ alias: string; table: string; fk: string }> = [];
    for (const m of cols.matchAll(/(\w+):(\w+)!inner\(/g)) {
        const e = known[m[1]];
        if (e && e.table === m[2]) out.push({ alias: m[1], ...e });
    }
    return out;
}

export function makeMarketplaceFakeDb(): MarketplaceFakeDb {
    let seq = 5000;
    const db: MarketplaceFakeDb = {
        tables: {},
        writes: [],
        rpcs: [],
        client: null,
        beforeUpdate: null,
        rpcCalls: [],
        rpcHandlers: {},
        insertGuards: {},
        idFor: {},
        readErrors: {},
        honourOrder: false,
        written(table, verb) { return this.writes.filter((w) => w.table === table && (!verb || w.verb === verb)).map((w) => w.row); },
        reset() { this.tables = {}; this.writes = []; this.rpcs = []; this.beforeUpdate = null; this.rpcCalls = []; this.rpcHandlers = {}; this.insertGuards = {}; this.idFor = {}; this.readErrors = {}; this.honourOrder = false; },
    };

    function builder(table: string) {
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let head = false;
        let wantCount = false;
        let returning = false;
        let limit: number | null = null;
        let cols = '';
        let patch: Row = {};
        let rows: Row[] = [];
        const preds: Pred[] = [];
        const orders: Array<{ col: string; asc: boolean }> = [];

        const run = (): { data: unknown; count?: number | null; error: unknown } => {
            const store = (db.tables[table] ||= []);
            if (verb === 'insert') {
                const guard = db.insertGuards[table];
                for (const r of rows) {
                    const refused = guard?.(r, store);
                    if (refused) return { data: null, error: refused };
                }
                const out = rows.map((r) => {
                    const stamp = table === 'notifications' && r.created_at === undefined ? { created_at: new Date().toISOString() } : {};
                    const row: Row = { id: r.id ?? (db.idFor[table] ? db.idFor[table]() : `gen-${table}-${++seq}`), ...stamp, ...r };
                    store.push(row);
                    db.writes.push({ table, verb: 'insert', row: { ...r } });
                    return { ...row };
                });
                return { data: returning ? out : null, error: null };
            }
            if (verb === 'update' && db.beforeUpdate && db.beforeUpdate.table === table) {
                const hook = db.beforeUpdate;
                db.beforeUpdate = null;
                hook.run();
            }
            const matched = store.filter((r) => preds.every((p) => test(r, p)));
            if (verb === 'update') {
                for (const r of matched) Object.assign(r, patch);
                db.writes.push({ table, verb, row: { ...patch } });
                return { data: returning ? matched.map((r) => ({ ...r })) : null, error: null };
            }
            if (verb === 'delete') {
                db.tables[table] = store.filter((r) => !matched.includes(r));
                for (const r of matched) db.writes.push({ table, verb, row: { ...r } });
                return { data: returning ? matched.map((r) => ({ ...r })) : null, error: null };
            }
            const failed = db.readErrors[table]?.(cols, Object.fromEntries(preds.filter((p) => p.op === 'eq').map((p) => [p.col, p.val]))) ?? null;
            if (failed) return { data: null, error: failed };
            const embeds = innerEmbedsOf(table, cols);
            if (embeds.length > 0) {
                // Each row with its embedded rows under their aliases; a row missing one is not read (inner).
                const viewed = store.map((r) => {
                    const v: Row = { ...r };
                    for (const e of embeds) {
                        const hit = (db.tables[e.table] ?? []).find((x) => String(x.id) === String(r[e.fk]));
                        if (!hit) return null;
                        v[e.alias] = { ...hit };
                    }
                    return v;
                }).filter((v): v is Row => v !== null);
                matched.splice(0, matched.length, ...viewed.filter((r) => preds.every((p) => test(r, p))));
            }
            const total = matched.length;
            if (db.honourOrder && orders.length > 0) {
                matched.sort((x, y) => { for (const o of orders) { const d = compare(x[o.col], y[o.col]); if (d !== 0) return o.asc ? d : -d; } return 0; });
            }
            const out = (limit === null ? matched : matched.slice(0, limit)).map((r) => ({ ...r }));
            if (head) return { data: null, count: total, error: null };
            return { data: out, count: wantCount ? total : null, error: null };
        };

        const b = {
            select(selected?: string, opts?: { count?: string; head?: boolean }) {
                if (verb === 'select') { head = !!opts?.head; wantCount = !!opts?.count; cols = selected ?? ''; } else returning = true;
                return b;
            },
            insert(r: Row | Row[]) { verb = 'insert'; rows = Array.isArray(r) ? r : [r]; return b; },
            upsert(r: Row | Row[]) { verb = 'insert'; rows = Array.isArray(r) ? r : [r]; return b; },
            update(p: Row) { verb = 'update'; patch = p; return b; },
            delete() { verb = 'delete'; return b; },
            eq(col: string, val: unknown) { preds.push({ op: 'eq', col, val }); return b; },
            neq(col: string, val: unknown) { preds.push({ op: 'neq', col, val }); return b; },
            in(col: string, val: unknown[]) { preds.push({ op: 'in', col, val }); return b; },
            is(col: string, val: unknown) { preds.push({ op: 'is', col, val }); return b; },
            filter(col: string, op: string, val: unknown) {
                if (op !== 'eq') throw new Error(`marketplaceFakeDb: filter ${op} not modelled`);
                preds.push({ op: 'jeq', col, val });
                return b;
            },
            gt(col: string, val: unknown) { preds.push({ op: 'gt', col, val }); return b; },
            gte(col: string, val: unknown) { preds.push({ op: 'gte', col, val }); return b; },
            or(expr: string, opts?: { referencedTable?: string }) { preds.push({ op: 'or', col: '', val: parseOr(expr, opts?.referencedTable ? `${opts.referencedTable}.` : '') }); return b; },
            lt(col: string, val: unknown) { preds.push({ op: 'lt', col, val }); return b; },
            lte(col: string, val: unknown) { preds.push({ op: 'lte', col, val }); return b; },
            not(col?: string, op?: string, val?: unknown) { if (op === 'is' && val === null && col) preds.push({ op: 'notnull', col, val: null }); return b; },
            ilike() { return b; },
            order(col: string, opts?: { ascending?: boolean }) { orders.push({ col, asc: opts?.ascending !== false }); return b; },
            range() { return b; },
            limit(n: number) { limit = n; return b; },
            async single() {
                const r = run();
                if (r.error) return { data: null, error: r.error };
                const data = Array.isArray(r.data) ? r.data : [];
                return data.length === 1 ? { data: data[0], error: null } : { data: null, error: { code: 'PGRST116', message: 'not exactly one row' } };
            },
            async maybeSingle() {
                const r = run();
                if (r.error) return { data: null, error: r.error };
                const data = Array.isArray(r.data) ? r.data : [];
                return { data: data[0] ?? null, error: null };
            },
            then<T>(resolve: (v: { data: unknown; count?: number | null; error: unknown }) => T, reject?: (e: unknown) => T) {
                try { return Promise.resolve(resolve(run())); } catch (e) { return reject ? Promise.resolve(reject(e)) : Promise.reject(e); }
            },
        };
        return b;
    }

    // Take the lease when there is no row or it has expired; release expires it for its holder only.
    const cronLease: Record<string, (args: Row) => { data: unknown; error: unknown }> = {
        try_acquire_cron_lock: (args) => {
            const locks = (db.tables.cron_locks ||= []);
            const now = Date.now();
            const until = now + Number(args.p_hold_seconds) * 1000;
            const row = locks.find((l) => l.job_name === args.p_job_name);
            if (!row) { locks.push({ job_name: args.p_job_name, worker_id: args.p_worker_id, locked_until: until }); return { data: true, error: null }; }
            if (Number(row.locked_until) >= now) return { data: null, error: null };
            Object.assign(row, { worker_id: args.p_worker_id, locked_until: until });
            return { data: true, error: null };
        },
        release_cron_lock: (args) => {
            const row = (db.tables.cron_locks ?? []).find((l) => l.job_name === args.p_job_name && l.worker_id === args.p_worker_id);
            if (row) row.locked_until = Date.now() - 1;
            return { data: null, error: null };
        },
    };

    // 045's marketplace_accept_line, guard for guard in its order. The free figure is the view's own row: installArmoury
    // computes the armoury's; a stock line reads a seeded v_warehouse_stock_with_qty row, else its movements less nothing
    // reserved.
    const refuseWord = (word: string, details: string | null = null) => ({ data: null, error: { code: 'P0001', message: word, details, hint: null } });
    const acceptLine = (a: Row): { data: unknown; error: unknown } => {
        const c = (db.tables.marketplace_contracts ?? []).find((r) => r.id === a.p_contract);
        if (!c) return refuseWord('CONTRACT_NOT_FOUND');
        if (c.listing_org_id !== a.p_org) return refuseWord('NOT_THE_LISTING_ORG');
        if (c.status !== 'proposed') return refuseWord('CONTRACT_NOT_PROPOSED');
        const l = (db.tables.marketplace_listings ?? []).find((r) => r.id === c.listing_id && r.organization_id === a.p_org);
        const linked = a.p_kind === 'armoury' ? l?.qm_inventory_id : l?.warehouse_stock_id;
        if (!l || c.quantity !== a.p_qty || linked !== a.p_line || (a.p_kind === 'armoury' && l.listing_type !== 'sell')) return refuseWord('CONTRACT_CHANGED');
        const lineTable = a.p_kind === 'armoury' ? 'quartermaster_inventory' : 'warehouse_stock';
        if (!(db.tables[lineTable] ?? []).some((r) => r.id === a.p_line && r.organization_id === a.p_org)) return refuseWord('CROSS_TENANT_STOCK');
        // Read after the lock: a concurrent accept landing here is what this figure must see.
        if (db.beforeUpdate && db.beforeUpdate.table === 'marketplace_contracts') { const hook = db.beforeUpdate; db.beforeUpdate = null; hook.run(); }
        if (c.status !== 'proposed') return refuseWord('CONTRACT_NOT_PROPOSED');
        const free = (() => {
            if (a.p_kind === 'armoury') {
                const v = (db.tables.v_qm_inventory_with_qty ?? []).find((r) => r.id === a.p_line);
                return v ? Number(v.quantity_on_hand ?? 0) - Number(v.quantity_held ?? 0) : 0;
            }
            const v = (db.tables.v_warehouse_stock_with_qty ?? []).find((r) => r.id === a.p_line);
            if (v) return Number(v.quantity_on_hand ?? 0) - Number(v.quantity_reserved ?? 0);
            return (db.tables.warehouse_movements ?? []).filter((m) => m.stock_id === a.p_line).reduce((n, m) => n + Number(m.delta), 0);
        })();
        if (l.listing_type === 'sell' && free < Number(a.p_qty)) return refuseWord('NOT_SPARE', String(Math.max(free, 0)));
        const stamps = a.p_stamps as Row;
        const patch: Row = {
            status: 'accepted', accepted_at: stamps.accepted_at, updated_at: stamps.updated_at,
            ...(a.p_kind === 'armoury' ? { qm_inventory_id: a.p_line } : { warehouse_stock_id: a.p_line }),
        };
        Object.assign(c, patch);
        db.writes.push({ table: 'marketplace_contracts', verb: 'update', row: { ...patch } });
        return { data: { contract_id: a.p_contract, status: 'accepted' }, error: null };
    };

    db.client = {
        from: (table: string) => builder(table),
        rpc: async (name: string, args: Row = {}) => {
            db.rpcs.push(name);
            db.rpcCalls.push({ name, args: { ...args } });
            const handler = db.rpcHandlers[name] ?? cronLease[name] ?? (name === 'marketplace_accept_line' ? acceptLine : undefined);
            return handler ? handler(args) : { data: null, error: null };
        },
        channel: () => ({
            httpSend: async () => ({ success: true }),
            send: async () => 'ok',
            subscribe: (cb?: (s: string) => void) => { cb?.('SUBSCRIBED'); return undefined; },
        }),
        removeChannel: () => undefined,
    };
    return db;
}

// ── An org world: two orgs, their system roles, holders and non-holders ─────────

export const ORG_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
export const ORG_B = 'bbbbbbbb-0000-4000-8000-00000000000b';
export const SELL = 'marketplace:sell_as_org';

/** Members of A: two holders, a member without the permission, the role-name traps, a Client with a custom grant, a
 *  departed holder. B: a member and a holder of B's own. */
export const A_HOLDER_1 = 11;
export const A_HOLDER_2 = 12;
export const A_MEMBER = 13;
export const A_NAMED_ADMIN = 14;
export const A_CLIENT = 15;
export const A_GONE = 16;
export const A_NAMED_MEMBER = 17;
export const B_MEMBER = 21;
export const B_HOLDER = 22;

export const ACCOUNT_A = 5;
export const ACCOUNT_A_ARCHIVED = 6;
export const ACCOUNT_B = 9;
export const L_ORG = 'ab000000-0000-4000-8000-000000000001';

export interface WorldOptions {
    aFeatures?: Row;
    bFeatures?: Row;
}

/** Seed the world. Every org trades (Marketplace on, Trade beyond on); A sells as itself (Finances on) with a default account. */
export function seedWorld(db: MarketplaceFakeDb, opts: WorldOptions = {}): void {
    const org = (id: string, name: string, features: Row): Row => ({
        id, name, slug: name.toLowerCase(), features, suspended_at: null, member_count: 10, pricing_tier: 'free', over_cap_grace_until: null,
    });
    db.tables.organizations = [
        org(ORG_A, 'Alpha Freight', opts.aFeatures ?? { marketplace: { enabled: true, org_selling: true, cross_org_visible: true, default_account_id: ACCOUNT_A }, finances: { enabled: true } }),
        org(ORG_B, 'Bravo Haulage', opts.bFeatures ?? { marketplace: { enabled: true, cross_org_visible: true } }),
    ];
    db.tables.pricing_tiers = [
        { tier_name: 'free', is_active: true, min_members: 0, max_members: null },
        { tier_name: 'small', is_active: true, min_members: 0, max_members: 5 },
    ];
    db.tables.roles = [
        // System roles in id order: Client, Member, Dispatcher, Admin (lib/db/common.ts getSystemRoles).
        { id: 101, organization_id: ORG_A, name: 'Client', is_system: true },
        { id: 102, organization_id: ORG_A, name: 'Member', is_system: true },
        { id: 103, organization_id: ORG_A, name: 'Dispatcher', is_system: true },
        { id: 104, organization_id: ORG_A, name: 'Admin', is_system: true },
        { id: 105, organization_id: ORG_A, name: 'Traders', is_system: false },
        { id: 106, organization_id: ORG_A, name: 'Admin', is_system: false },
        { id: 107, organization_id: ORG_A, name: 'Member', is_system: false },
        { id: 201, organization_id: ORG_B, name: 'Client', is_system: true },
        { id: 202, organization_id: ORG_B, name: 'Member', is_system: true },
        { id: 203, organization_id: ORG_B, name: 'Dispatcher', is_system: true },
        { id: 204, organization_id: ORG_B, name: 'Admin', is_system: true },
        { id: 205, organization_id: ORG_B, name: 'Traders', is_system: false },
    ];
    const grant = (roleId: number, name: string): Row => ({ role_id: roleId, permission_id: 900, permission: { name } });
    db.tables.role_permissions = [
        grant(105, SELL), grant(105, 'marketplace:contract'),
        grant(102, 'marketplace:contract'),
        grant(106, 'marketplace:contract'), grant(106, 'marketplace:admin'),
        grant(101, SELL),                       // a custom grant to the Client role: refused by role id all the same
        grant(107, SELL),                       // a custom role merely NAMED Member, holding it
        grant(202, 'marketplace:contract'),
        grant(205, SELL),
    ];
    const user = (id: number, organizationId: string, roleId: number, over: Row = {}): Row => ({
        id, organization_id: organizationId, role_id: roleId, deleted_at: null, name: `User ${id}`, ...over,
    });
    db.tables.users = [
        user(A_HOLDER_1, ORG_A, 105), user(A_HOLDER_2, ORG_A, 105), user(A_MEMBER, ORG_A, 102),
        user(A_NAMED_ADMIN, ORG_A, 106), user(A_CLIENT, ORG_A, 101), user(A_GONE, ORG_A, 105, { deleted_at: '2026-10-01T00:00:00Z' }),
        user(A_NAMED_MEMBER, ORG_A, 107),
        user(B_MEMBER, ORG_B, 202), user(B_HOLDER, ORG_B, 205),
    ];
    db.tables.treasury_accounts = [
        { id: ACCOUNT_A, organization_id: ORG_A, is_active: true },
        { id: ACCOUNT_A_ARCHIVED, organization_id: ORG_A, is_active: false },
        { id: ACCOUNT_B, organization_id: ORG_B, is_active: true },
    ];
    db.tables.platform_locations = [{ id: 700, name: 'Port Olisar' }];
    db.tables.org_alliances = [];
    db.tables.marketplace_listings = [orgListingRow()];
    db.tables.marketplace_contracts = [];
    db.tables.marketplace_contract_acts = [];
    db.tables.marketplace_contract_milestones = [];
    db.tables.marketplace_contract_considerations = [];
    db.tables.marketplace_listing_considerations = [];
    db.tables.marketplace_ratings = [];
    db.tables.marketplace_reports = [];
}

/** A's org listing: the org sells ten units, on the platform, paying into account 5. */
export function orgListingRow(over: Row = {}): Row {
    return {
        id: L_ORG, organization_id: ORG_A, seller_id: null, by_org: true, listed_by_id: A_HOLDER_1, account_id: ACCOUNT_A,
        kind: 'item', listing_type: 'sell', category_id: null, title: 'Refined quantanium', description: null,
        quantity: 10, quantity_claimed: 0, price_uec: 100, price_type: 'per_unit', location: null, platform_location_id: null,
        tags: [], visibility: 'platform', status: 'active', expires_at: null, warehouse_stock_id: null, qm_inventory_id: null,
        blueprint_id: null, moderation_closed_at: null, review_hidden_at: null, created_at: '2026-10-01T00:00:00Z',
        updated_at: '2026-10-01T00:00:00Z', considerations: [],
        ...over,
    };
}
