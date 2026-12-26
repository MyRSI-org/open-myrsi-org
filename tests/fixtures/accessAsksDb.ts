// It models what lib/db/accessAsks.ts and the REAL lib/db/permissionHolders.ts, lib/db/common.ts getSystemRoles and
// lib/db/bans.ts filterActivelyBanned ask of PostgREST: explicit column lists (a `*` or an implicit select throws), eq / neq /
// in / is / gt / gte / lt / lte / not-is, the `or` logic tree (with `and(...)`, quoted values), order, limit, range,
// maybeSingle / single, a head count, insert / update / delete with `.select`, and ONE embed: `permission:permissions(name)`
// on role_permissions. 045's partial unique index access_asks_one_open holds on insert and update (23505, nothing written).
// `faults` fails a request by 'table:verb' ('table:count' for a head count); every request lands in `calls`.
export type Row = Record<string, unknown>;
export interface Call { table: string; verb: string; filters: string[]; columns: string | null; head: boolean }

export const db = { tables: {} as Record<string, Row[]>, faults: new Set<string>(), calls: [] as Call[], seq: 1000 };

export function resetDb(tables: Record<string, Row[]>): typeof db {
    db.tables = { access_asks: [], notifications: [], users: [], roles: [], permissions: [], role_permissions: [], organization_bans: [], ...tables };
    db.faults = new Set();
    db.calls = [];
    return db;
}

type Pred = (row: Row) => boolean;

const unquote = (v: string): string => (v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1).replace(/\\(.)/g, '$1') : v);

const coerce = (rowVal: unknown, v: string): unknown => {
    if (typeof rowVal === 'number') return Number(v);
    if (typeof rowVal === 'boolean') return v === 'true';
    if (v === 'null') return null;
    return v;
};

function cmp(op: string, rowVal: unknown, raw: unknown): boolean {
    const v = typeof raw === 'string' ? coerce(rowVal, raw) : raw;
    switch (op) {
        case 'eq': return rowVal === v;
        case 'neq': return rowVal !== v && rowVal !== null && rowVal !== undefined;
        case 'gt': return rowVal !== null && rowVal !== undefined && (rowVal as number) > (v as number);
        case 'gte': return rowVal !== null && rowVal !== undefined && (rowVal as number) >= (v as number);
        case 'lt': return rowVal !== null && rowVal !== undefined && (rowVal as number) < (v as number);
        case 'lte': return rowVal !== null && rowVal !== undefined && (rowVal as number) <= (v as number);
        case 'is': return v === null || v === 'null' ? rowVal === null || rowVal === undefined : rowVal === v;
        default: throw new Error(`accessAsksDb: op ${op}`);
    }
}

function splitTop(s: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let quoted = false;
    let cur = '';
    for (const ch of s) {
        if (ch === '"') quoted = !quoted;
        if (!quoted && ch === '(') depth++;
        if (!quoted && ch === ')') depth--;
        if (!quoted && ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
        cur += ch;
    }
    if (cur) out.push(cur);
    return out;
}

function termPred(term: string): Pred {
    if (term.startsWith('and(') && term.endsWith(')')) {
        const parts = splitTop(term.slice(4, -1)).map(termPred);
        return (r) => parts.every((p) => p(r));
    }
    const m = /^([a-z_]+)\.(eq|neq|gt|gte|lt|lte|is)\.(.*)$/.exec(term);
    if (!m) throw new Error(`accessAsksDb: or term not modelled: ${term}`);
    const [, col, op, val] = m;
    return (r) => cmp(op, r[col], unquote(val));
}

/** 045's access_asks_one_open: one open ask per (org, member, key). */
function brokenIndex(table: string, rows: Row[]): string | null {
    if (table !== 'access_asks') return null;
    const seen = new Set<string>();
    for (const r of rows) {
        if (r.status !== 'open') continue;
        const k = `${String(r.organization_id)}|${String(r.member_id)}|${String(r.ask_key)}`;
        if (seen.has(k)) return 'access_asks_one_open';
        seen.add(k);
    }
    return null;
}

const PERMISSION_EMBED = /,?\s*permission:permissions\(name\)/;

class Query implements PromiseLike<{ data: unknown; error: { code: string; message: string } | null; count?: number | null }> {
    private preds: Pred[] = [];
    private filterLog: string[] = [];
    private orders: Array<{ col: string; asc: boolean }> = [];
    private lim: number | null = null;
    private from = 0;
    private mode: 'many' | 'maybe' | 'single' = 'many';
    private columns: string | null = null;
    private head = false;
    private count = false;
    private returning = false;
    private embedPermission = false;

    constructor(private table: string, private verb: 'select' | 'insert' | 'update' | 'delete', private body: Row | Row[] | null = null) {}

    select(cols?: string, opts?: { count?: string; head?: boolean }) {
        if (cols === undefined || cols.includes('*')) throw new Error('accessAsksDb: a wildcard or implicit select (Rule 1)');
        this.embedPermission = PERMISSION_EMBED.test(cols);
        this.columns = cols.replace(PERMISSION_EMBED, '');
        if (this.verb !== 'select') this.returning = true;
        if (opts?.count === 'exact') this.count = true;
        if (opts?.head) this.head = true;
        return this;
    }
    private add(p: Pred, desc: string) { this.filterLog.push(desc); this.preds.push(p); return this; }
    eq(col: string, v: unknown) { return this.add((r) => cmp('eq', r[col], v), `${col}=eq.${String(v)}`); }
    neq(col: string, v: unknown) { return this.add((r) => cmp('neq', r[col], v), `${col}=neq.${String(v)}`); }
    gt(col: string, v: unknown) { return this.add((r) => cmp('gt', r[col], v), `${col}=gt.${String(v)}`); }
    gte(col: string, v: unknown) { return this.add((r) => cmp('gte', r[col], v), `${col}=gte.${String(v)}`); }
    lt(col: string, v: unknown) { return this.add((r) => cmp('lt', r[col], v), `${col}=lt.${String(v)}`); }
    lte(col: string, v: unknown) { return this.add((r) => cmp('lte', r[col], v), `${col}=lte.${String(v)}`); }
    is(col: string, v: unknown) { return this.add((r) => cmp('is', r[col], v), `${col}=is.${String(v)}`); }
    in(col: string, vs: readonly unknown[]) { return this.add((r) => vs.some((v) => cmp('eq', r[col], v)), `${col}=in.(${vs.join(',')})`); }
    not(col: string, op: string, v: unknown) {
        if (op !== 'is') throw new Error('accessAsksDb: not() only with is');
        return this.add((r) => !cmp('is', r[col], v), `${col}=not.is.${String(v)}`);
    }
    or(expr: string) {
        const terms = splitTop(expr).map(termPred);
        return this.add((r) => terms.some((t) => t(r)), `or=(${expr})`);
    }
    order(col: string, opts?: { ascending?: boolean }) { this.orders.push({ col, asc: opts?.ascending !== false }); return this; }
    limit(n: number) { this.lim = n; return this; }
    range(a: number, b: number) { this.from = a; this.lim = b - a + 1; return this; }
    maybeSingle() { this.mode = 'maybe'; return this; }
    single() { this.mode = 'single'; return this; }

    private project(r: Row): Row {
        const out: Row = {};
        for (const c of (this.columns ?? '').split(',').map((s) => s.trim()).filter(Boolean)) out[c] = r[c] ?? null;
        if (this.embedPermission) {
            const p = (db.tables.permissions ?? []).find((x) => x.id === r.permission_id);
            out.permission = p ? { name: p.name } : null;
        }
        return out;
    }

    private run(): { data: unknown; error: { code: string; message: string } | null; count?: number | null } {
        db.calls.push({ table: this.table, verb: this.verb, filters: this.filterLog, columns: this.columns, head: this.head });
        const key = `${this.table}:${this.count && this.head ? 'count' : this.verb}`;
        if (db.faults.has(key) || db.faults.has(`${this.table}:*`)) return { data: null, error: { code: 'XX000', message: `fault ${key}` }, count: null };
        const rows = (db.tables[this.table] ??= []);
        if (this.verb === 'insert') {
            const list = (Array.isArray(this.body) ? this.body : [this.body]) as Row[];
            const made = list.map((b) => {
                const id = b.id ?? (this.table === 'access_asks'
                    ? `00000000-0000-4000-8000-${String(++db.seq).padStart(12, '0')}`
                    : ++db.seq);
                const base: Row = this.table === 'access_asks'
                    ? { status: 'open', decline_words: null, decided_by: null, created_at: new Date(Date.now() + db.seq).toISOString(), closed_at: null }
                    : this.table === 'notifications' ? { resolved_at: null, resolved_by: null, created_at: new Date().toISOString() } : {};
                return { ...base, ...b, id };
            });
            const broken = brokenIndex(this.table, [...rows, ...made]);
            if (broken) return { data: null, error: { code: '23505', message: `duplicate key value violates unique constraint "${broken}"` } };
            rows.push(...made);
            const out = made.map((r) => this.project(r));
            if (this.mode === 'single' || this.mode === 'maybe') return { data: out[0] ?? null, error: null };
            return { data: this.returning ? out : null, error: null };
        }
        const matched = rows.filter((r) => this.preds.every((p) => p(r)));
        if (this.verb === 'update') {
            const after = rows.map((r) => (matched.includes(r) ? { ...r, ...this.body } : r));
            const broken = brokenIndex(this.table, after);
            if (broken) return { data: null, error: { code: '23505', message: `duplicate key value violates unique constraint "${broken}"` } };
            for (const r of matched) Object.assign(r, this.body);
            const out = this.returning ? matched.map((r) => this.project(r)) : null;
            if (out && this.mode === 'maybe') return { data: out[0] ?? null, error: null };
            return { data: out, error: null };
        }
        if (this.verb === 'delete') {
            db.tables[this.table] = rows.filter((r) => !matched.includes(r));
            return { data: this.returning ? matched.map((r) => this.project(r)) : null, error: null };
        }
        let out = [...matched];
        for (const o of [...this.orders].reverse()) {
            out.sort((a, b) => {
                const x = a[o.col] as string | number; const y = b[o.col] as string | number;
                if (x === y) return 0;
                if (x === null || x === undefined) return 1;
                if (y === null || y === undefined) return -1;
                return (x < y ? -1 : 1) * (o.asc ? 1 : -1);
            });
        }
        const total = out.length;
        out = out.slice(this.from, this.lim !== null ? this.from + this.lim : undefined);
        if (this.head) return { data: null, error: null, count: this.count ? total : null };
        const data = out.map((r) => this.project(r));
        if (this.mode === 'maybe') return { data: data[0] ?? null, error: null };
        if (this.mode === 'single') return data[0] ? { data: data[0], error: null } : { data: null, error: { code: 'PGRST116', message: 'no rows' } };
        return { data, error: null, count: this.count ? total : null };
    }

    then<A, B>(ok?: ((v: { data: unknown; error: { code: string; message: string } | null; count?: number | null }) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
        return Promise.resolve().then(() => this.run()).then(ok, bad);
    }
}

export const fakeSupabase = {
    from: (table: string) => ({
        select: (cols?: string, opts?: { count?: string; head?: boolean }) => new Query(table, 'select').select(cols, opts),
        insert: (body: Row | Row[]) => new Query(table, 'insert', body),
        update: (patch: Row) => new Query(table, 'update', patch),
        delete: () => new Query(table, 'delete'),
    }),
    rpc: () => Promise.resolve({ data: null, error: { code: 'XX000', message: 'rpc not modelled' } }),
};

export const supabaseServerMock = () => ({
    supabase: fakeSupabase,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    serverKeyFormat: () => 'unknown',
});

// ── The org ──────────────────────────────────────────────────────────────────────────────

export const PERMS = ['admin:config:roles', 'hr:view', 'gov:view', 'gov:admin', 'operations:view', 'request:triage', 'request:dispatch', 'request:manage_responders', 'intel:view', 'marketplace:view', 'academy:view'];

/** Roles: 1 Client, 2 Member, 3 Dispatcher, 4 Admin (system, by id; it holds NOTHING here, so it gives by its id alone). */
export const ROLE = { client: 1, member: 2, dispatcher: 3, admin: 4, managersHr: 5, managersOnly: 6, hr: 7, managersGovAdmin: 8 } as const;

/**
 * Members: 10 Admin; 11 a manager holding hr:view exactly; 12 a manager without hr:view; 13 an hr:view holder (no manager);
 * 14 a manager holding gov:admin (gov:view by the ladder only); 20, 21 members (the askers); 30 a Client; 15 a banned manager
 * holding hr:view.
 */
export function seedOrg(org: string): void {
    const permissions = PERMS.map((name, i) => ({ id: 100 + i, name }));
    const pid = (n: string) => permissions.find((p) => p.name === n)!.id;
    const roles = [
        { id: ROLE.client, organization_id: org, name: 'Client', is_system: true },
        { id: ROLE.member, organization_id: org, name: 'Member', is_system: true },
        { id: ROLE.dispatcher, organization_id: org, name: 'Dispatcher', is_system: true },
        { id: ROLE.admin, organization_id: org, name: 'Admin', is_system: true },
        { id: ROLE.managersHr, organization_id: org, name: 'People managers', is_system: false },
        { id: ROLE.managersOnly, organization_id: org, name: 'Role managers', is_system: false },
        { id: ROLE.hr, organization_id: org, name: 'People Ops', is_system: false },
        { id: ROLE.managersGovAdmin, organization_id: org, name: 'Gov managers', is_system: false },
    ];
    const grant = (role: number, name: string) => ({ role_id: role, permission_id: pid(name) });
    const role_permissions = [
        grant(ROLE.managersHr, 'admin:config:roles'), grant(ROLE.managersHr, 'hr:view'),
        grant(ROLE.managersOnly, 'admin:config:roles'),
        grant(ROLE.hr, 'hr:view'),
        grant(ROLE.managersGovAdmin, 'admin:config:roles'), grant(ROLE.managersGovAdmin, 'gov:admin'),
    ];
    const member = (id: number, role: number) => ({ id, organization_id: org, role_id: role, name: `Member ${id}`, avatar_url: null, deleted_at: null, departed_at: null });
    const users = [member(10, ROLE.admin), member(11, ROLE.managersHr), member(12, ROLE.managersOnly), member(13, ROLE.hr), member(14, ROLE.managersGovAdmin),
        member(15, ROLE.managersHr), member(20, ROLE.member), member(21, ROLE.member), member(30, ROLE.client)];
    resetDb({
        permissions, roles, role_permissions, users,
        organization_bans: [{ id: 1, organization_id: org, user_id: 15, lifted_at: null, expires_at: null }],
    });
}
