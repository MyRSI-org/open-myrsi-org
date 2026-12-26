// It models what the settlement's correctness rests on.
//
//   - PostgREST's max-rows: every row-returning read is cut at `maxRows` (1000 by default) BELOW
//     whatever `limit`/`range` asked for, without an error. Head counts are exact.
//   - Unknown columns are REFUSED (42703), in a select, a filter, an order or a write — the column
//     lists are the schema's own (lib/db/exportColumns.ts, generated from lib/database.types.ts),
//     so a read of a column the table does not have fails here exactly as it fails in production
//     (the `time_left` class). A wildcard or an embed is refused too.
//   - The CAS claim on the op row with every expectation, the actor, the crew rows (ids, shares,
//     joined_at; timestamps compared to the MICROSECOND, as timestamptz does), the account, the cost
//     and payout lines, then one batch and the balance; all or none, NULL on any refusal. Arguments
//     are bound BY NAME (an unknown or missing argument is PGRST202, as PostgREST answers) and cross
//     the wire as JSON.
//   - The two settlement belts: one live payout per (op, member), one earnings deposit per op.
//   - `beforeRpc` runs as the function starts, so a test can land a racing write (a share change, a
//     second settle) exactly where production would race.
import { randomUUID } from 'node:crypto';
import { EXPORT_COLUMNS } from '../../lib/db/exportColumns';

export type Row = Record<string, unknown>;
export interface Pred { op: 'eq' | 'in' | 'is'; col: string; val: unknown }
export interface Call {
    table: string;
    verb: 'select' | 'insert' | 'update' | 'delete' | 'rpc';
    columns: string | null;
    head: boolean;
    preds: Pred[];
    patch: Row | null;
    rows: Row[] | null;
    range: [number, number] | null;
    limit: number | null;
    args: Row | null;
}
export interface DbError { code: string; message: string }

/** Tables the exporter does not cover: the columns these paths may name (a true subset of the schema's). */
const EXTRA_COLUMNS: Record<string, string> = {
    organizations: 'id, name, slug, features',
    operation_allied_orgs: 'accepted, accepted_at, id, invited_at, operation_id, organization_id',
    org_directory_profiles: 'organization_id, display_name, rsi_org_url',
};

const columnsOf = (table: string): Set<string> | null => {
    const list = EXPORT_COLUMNS[table] ?? EXTRA_COLUMNS[table];
    return list ? new Set(list.split(',').map((c) => c.trim())) : null;
};

/** `finance_settle_operation`'s argument names (lib/database.types.ts Functions). */
const SETTLE_ARGS = ['p_account', 'p_actor', 'p_costs', 'p_expect', 'p_operation', 'p_org', 'p_payouts'];

const isNullish = (v: unknown): v is null | undefined => v === null || v === undefined;

/**
 * A timestamptz as microseconds since the epoch, or null. Postgres keeps microseconds; a string that
 * went through `Date` keeps milliseconds, so the two compare unequal here exactly as they do there.
 */
export function instantMicros(v: unknown): bigint | null {
    if (typeof v !== 'string') return null;
    const m = /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:?\d{2})?$/.exec(v.trim());
    if (!m) return null;
    const zone = m[3] ?? 'Z';
    const whole = Date.parse(`${m[1].replace(' ', 'T')}${zone === 'Z' ? 'Z' : zone.length === 5 ? `${zone.slice(0, 3)}:${zone.slice(3)}` : zone}`);
    if (!Number.isFinite(whole)) return null;
    return BigInt(whole) * 1000n + BigInt((m[2] ?? '').padEnd(6, '0'));
}

const sameInstant = (a: unknown, b: unknown): boolean => {
    if (isNullish(a) || isNullish(b)) return isNullish(a) && isNullish(b);
    const x = instantMicros(a);
    const y = instantMicros(b);
    return x !== null && y !== null && x === y;
};

function compare(a: unknown, b: unknown): number {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a).localeCompare(String(b));
}

const matches = (r: Row, preds: Pred[]): boolean => preds.every((p) => {
    const v = r[p.col];
    if (p.op === 'eq') return !isNullish(v) && String(v) === String(p.val);
    if (p.op === 'in') return !isNullish(v) && (p.val as unknown[]).some((x) => String(x) === String(v));
    return p.val === null ? isNullish(v) : v === p.val;
});

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const keysAre = (v: unknown, keys: string): v is Row =>
    typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).sort().join(',') === keys;

/**
 * The basis in its one shape (no other key), weights only and always under role and only for crew members (tenths 1-50, a
 * role of 1-40 characters or null), hulls only for paid members (counts 1-20) and EXACTLY what closed_hulls gives each
 * paid owner, none under Custom, per_hull exactly LEAST(floor(pool × percent / 100), floor(floor(pool / 2) / Σ count)) and
 * 0 with none counted.
 */
function basisAgrees(b: unknown, mode: unknown, crew: Set<unknown>, paid: Set<unknown>, closedHulls: unknown, pool: number): boolean {
    if (!keysAre(b, 'hulls,mode,per_hull,percent,v,weights') || b.v !== 1 || b.mode !== mode) return false;
    const pct = b.percent;
    const per = b.per_hull;
    if (!isInt(pct) || pct < 0 || pct > 20 || !isInt(per) || per < 0 || !Array.isArray(b.weights) || !Array.isArray(b.hulls)) return false;
    const weights = b.weights as unknown[];
    const hulls = b.hulls as unknown[];
    for (const w of weights) {
        if (!keysAre(w, 'role,tenths,user_id') || !isInt(w.user_id) || !isInt(w.tenths) || w.tenths < 1 || w.tenths > 50) return false;
        if (!(w.role === null || (typeof w.role === 'string' && [...w.role].length >= 1 && [...w.role].length <= 40))) return false;
    }
    for (const h of hulls) {
        if (!keysAre(h, 'count,user_id') || !isInt(h.user_id) || !isInt(h.count) || h.count < 1 || h.count > 20) return false;
    }
    const wIds = weights.map((w) => (w as Row).user_id);
    const hIds = hulls.map((h) => (h as Row).user_id);
    if (new Set(wIds).size !== wIds.length || wIds.some((id) => !crew.has(id))) return false;
    if (new Set(hIds).size !== hIds.length || hIds.some((id) => !paid.has(id))) return false;
    if ((mode === 'role') !== (weights.length > 0)) return false;
    if ((mode === 'custom' && pct > 0) || (pct === 0 && (per !== 0 || hulls.length > 0))) return false;
    if (pct > 0) {
        const recorded = new Map<unknown, number>();
        for (const c of Array.isArray(closedHulls) ? closedHulls as Row[] : []) {
            if (isInt(c.owner_id) && paid.has(c.owner_id)) recorded.set(c.owner_id, (recorded.get(c.owner_id) ?? 0) + 1);
        }
        if (recorded.size !== hulls.length || hulls.some((h) => recorded.get((h as Row).user_id) !== (h as Row).count)) return false;
    }
    const total = hulls.reduce((s: number, h) => s + Number((h as Row).count), 0);
    const want = hulls.length === 0 ? 0 : Math.min(Math.floor((pool * pct) / 100), Math.floor(Math.floor(pool / 2) / total));
    return per === want;
}

export interface SettlementDb {
    client: { from: (t: string) => unknown; rpc: (fn: string, args: Row) => Promise<{ data: unknown; error: DbError | null }> };
    tables: Record<string, Row[]>;
    calls: Call[];
    /** PostgREST max-rows; null = none. */
    maxRows: number | null;
    /** Inject an error for a call. */
    fail: (call: Call) => DbError | null;
    /** Runs as an RPC starts, before any of its checks (land a racing write here). */
    beforeRpc: (fn: string, args: Row) => void;
    /** The database's clock. */
    now: () => string;
    rpcCalls(fn?: string): Call[];
    /** Σ amount over the BOOKED rows (confirmed + reversed) of one account — what balance_cached must equal. */
    bookedSum(accountId: number): number;
}

export function makeSettlementDb(seed: Record<string, Row[]> = {}): SettlementDb {
    const tables: Record<string, Row[]> = {};
    for (const [t, rows] of Object.entries(seed)) tables[t] = rows.map((r) => ({ ...r }));
    const calls: Call[] = [];
    let nextLogId = 10_000;

    const db: SettlementDb = {
        client: undefined as unknown as SettlementDb['client'],
        tables,
        calls,
        maxRows: 1000,
        fail: () => null,
        beforeRpc: () => undefined,
        now: () => '2026-09-24T12:00:00.000000+00:00',
        rpcCalls: (fn?: string) => calls.filter((c) => c.verb === 'rpc' && (!fn || c.table === fn)),
        bookedSum: (accountId: number) => (tables.treasury_ledger_entries ?? [])
            .filter((e) => e.account_id === accountId && (e.status === 'confirmed' || e.status === 'reversed'))
            .reduce((s, e) => s + Number(e.amount), 0),
    };

    const unknownColumn = (table: string, col: string): DbError =>
        ({ code: '42703', message: `column ${table}.${col} does not exist` });

    /** Every column a call names that the table does not have, or null. */
    const badColumn = (call: Call): DbError | null => {
        const known = columnsOf(call.table);
        if (!known) return { code: '42P01', message: `relation ${call.table} is not modelled` };
        const named: string[] = [];
        if (call.columns !== null) {
            for (const raw of call.columns.split(',')) {
                const c = raw.trim();
                if (c === '*' || c.includes('(') || c.includes(':')) return { code: 'FAKE', message: `wildcard or embed refused: ${c}` };
                if (c) named.push(c);
            }
        }
        for (const p of call.preds) named.push(p.col);
        for (const r of call.rows ?? []) named.push(...Object.keys(r));
        if (call.patch) named.push(...Object.keys(call.patch));
        const bad = named.find((c) => !known.has(c));
        return bad ? unknownColumn(call.table, bad) : null;
    };

    const project = (row: Row, select: string | null): Row => {
        if (!select) return { ...row };
        const out: Row = {};
        for (const raw of select.split(',')) { const c = raw.trim(); if (c) out[c] = row[c] ?? null; }
        return out;
    };

    const builder = (table: string) => {
        const call: Call = { table, verb: 'select', columns: null, head: false, preds: [], patch: null, rows: null, range: null, limit: null, args: null };
        const orderBy: Array<{ col: string; ascending: boolean }> = [];
        let returning = false;

        const settle = (): { data: Row[] | null; count: number | null; error: DbError | null } => {
            calls.push(call);
            const injected = db.fail(call);
            if (injected) return { data: null, count: null, error: injected };
            const bad = badColumn(call) ?? (orderBy.find((o) => !columnsOf(table)?.has(o.col)) ? unknownColumn(table, orderBy.find((o) => !columnsOf(table)?.has(o.col))?.col ?? '') : null);
            if (bad) return { data: null, count: null, error: bad };
            const list = (tables[table] ||= []);
            if (call.verb === 'insert') {
                const created = (call.rows ?? []).map((r) => ({ ...r }));
                list.push(...created);
                return { data: returning ? created.map((r) => project(r, call.columns)) : null, count: null, error: null };
            }
            const matched = list.filter((r) => matches(r, call.preds));
            if (call.verb === 'update') {
                for (const r of matched) Object.assign(r, call.patch);
                return { data: returning ? matched.map((r) => project(r, call.columns)) : null, count: null, error: null };
            }
            if (call.verb === 'delete') {
                tables[table] = list.filter((r) => !matched.includes(r));
                return { data: returning ? matched.map((r) => project(r, call.columns)) : null, count: null, error: null };
            }
            if (call.head) return { data: null, count: matched.length, error: null };
            const sorted = [...matched].sort((a, b) => {
                for (const { col, ascending } of orderBy) {
                    const c = compare(a[col], b[col]);
                    if (c !== 0) return ascending ? c : -c;
                }
                return 0;
            });
            let page = sorted;
            if (call.range) page = page.slice(call.range[0], call.range[1] + 1);
            if (call.limit !== null) page = page.slice(0, call.limit);
            if (db.maxRows !== null) page = page.slice(0, db.maxRows);
            return { data: page.map((r) => project(r, call.columns)), count: null, error: null };
        };

        const b = {
            select: (cols?: string, opts?: { head?: boolean; count?: string }) => {
                if (call.verb === 'select') {
                    call.columns = cols ?? null;
                    call.head = opts?.head === true;
                } else {
                    returning = true;
                    call.columns = cols ?? null;
                }
                return b;
            },
            insert: (rows: Row | Row[]) => { call.verb = 'insert'; call.rows = (Array.isArray(rows) ? rows : [rows]).map((r) => ({ ...r })); return b; },
            update: (p: Row) => { call.verb = 'update'; call.patch = { ...p }; return b; },
            delete: () => { call.verb = 'delete'; return b; },
            eq: (col: string, val: unknown) => { call.preds.push({ op: 'eq', col, val }); return b; },
            in: (col: string, val: unknown[]) => { call.preds.push({ op: 'in', col, val }); return b; },
            is: (col: string, val: unknown) => { call.preds.push({ op: 'is', col, val }); return b; },
            order: (col: string, opts?: { ascending?: boolean }) => { orderBy.push({ col, ascending: opts?.ascending ?? true }); return b; },
            limit: (n: number) => { call.limit = n; return b; },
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

    /** All or none, NULL on any refusal. */
    const settleOperation = (a: Row): string | null => {
        const snapshot = JSON.stringify(tables);
        const refuse = (): null => {
            const back = JSON.parse(snapshot) as Record<string, Row[]>;
            for (const k of Object.keys(tables)) delete tables[k];
            Object.assign(tables, back);
            return null;
        };
        const now = db.now();
        const org = a.p_org;
        const opId = a.p_operation;
        const actor = a.p_actor;
        const accountId = a.p_account;
        const exp = a.p_expect as Row | null;
        const costs = a.p_costs;
        const payouts = a.p_payouts;
        if (!exp || typeof exp !== 'object' || !Array.isArray(costs) || !Array.isArray(payouts)) return null;
        const uec = exp.uec;
        const costTotal = exp.costs;
        // The argument shapes 010 checks before it reads anything (mode and ready_at are strings; a
        // negative take is refused).
        if (typeof uec !== 'number' || typeof costTotal !== 'number' || typeof exp.mode !== 'string' || typeof exp.ready_at !== 'string') return null;
        if (uec < 0) return null;

        // (a) the CAS claim — every expectation in the WHERE; no row, no settlement.
        const op = (tables.operations ?? []).find((o) => o.id === opId && o.organization_id === org
            && o.status === 'Concluded' && !isNullish(o.settle_ready_at) && isNullish(o.settled_at) && o.tracks_uec === true
            && Number(o.total_uec ?? 0) === uec && Number(o.total_costs ?? 0) === costTotal
            && (o.payout_mode ?? null) === (exp.mode ?? null)
            && sameInstant(o.active_start_time, exp.start) && sameInstant(o.active_end_time, exp.end)
            && sameInstant(o.settle_ready_at, exp.ready_at));
        if (!op) return refuse();
        op.settled_at = now;
        op.settled_by = actor;
        // 041: the claim keeps the basis (absent: NULL, the deploy window).
        const basis = isNullish(exp.basis) ? null : exp.basis;
        op.split_basis = basis === null ? null : JSON.parse(JSON.stringify(basis));

        // (b) the actor is a live member of the org.
        if (!(tables.users ?? []).some((u) => u.id === actor && u.organization_id === org && isNullish(u.deleted_at))) return refuse();

        // (c) the crew rows, locked in user order, equal the expectation exactly.
        const crew = (tables.operation_participants ?? []).filter((p) => p.operation_id === opId).sort((x, y) => Number(x.user_id) - Number(y.user_id));
        const members = exp.members;
        if (!Array.isArray(members) || members.length !== crew.length) return refuse();
        for (let i = 0; i < crew.length; i++) {
            const m = members[i] as Row;
            const share = crew[i].payout_share_percent;
            if (m.user_id !== crew[i].user_id) return refuse();
            if (!(isNullish(share) ? isNullish(m.share) : Number(share) === m.share)) return refuse();
            if (!sameInstant(crew[i].joined_at, m.joined_at)) return refuse();
        }
        const memberIds = new Set(crew.map((p) => p.user_id));

        // (d) the account: in the org, active.
        const account = (tables.treasury_accounts ?? []).find((x) => x.id === accountId && x.organization_id === org && x.is_active === true);
        if (!account) return refuse();

        // (e) the cost lines: the three categories or Unsorted, each once, positive, summing to the column.
        const seen = new Set<unknown>();
        let costSum = 0;
        for (const raw of costs) {
            const c = raw as Row;
            const cat = c.category ?? null;
            if (!['kit_supply', 'repairs', 'payout', null].includes(cat as string | null) || seen.has(cat)) return refuse();
            if (typeof c.amount !== 'number' || !Number.isSafeInteger(c.amount) || c.amount <= 0) return refuse();
            seen.add(cat);
            costSum += c.amount;
        }
        if (costSum !== costTotal) return refuse();

        // (f) the payouts: crew members, distinct, positive, within the pool.
        const paid = new Set<unknown>();
        let payoutSum = 0;
        for (const raw of payouts) {
            const p = raw as Row;
            if (!memberIds.has(p.user_id) || paid.has(p.user_id)) return refuse();
            if (typeof p.amount !== 'number' || !Number.isSafeInteger(p.amount) || p.amount <= 0) return refuse();
            paid.add(p.user_id);
            payoutSum += p.amount;
        }
        if (payoutSum > Math.max(uec - costTotal, 0)) return refuse();

        if (basis === null) {
            if (exp.mode === 'role') return refuse();
        } else if (!basisAgrees(basis, exp.mode, memberIds, paid, op.closed_hulls, Math.max(uec - costTotal, 0))) {
            return refuse();
        }

        // (g) at least one row.
        if (!(uec > 0 || costs.length > 0 || payouts.length > 0)) return refuse();

        // (h) the batch.
        const ledger = (tables.treasury_ledger_entries ||= []);
        const group = randomUUID();
        const base = {
            organization_id: org, account_id: accountId, memo: null, notes: null, operation_id: null,
            related_entry_id: null, related_inventory_id: null, source: 'operation', source_id: String(opId),
            operation_uuid: opId, transfer_group_id: group, created_by_user_id: actor, created_at: now, updated_at: now,
        };
        const rows: Row[] = [];
        if (uec > 0) {
            rows.push({ ...base, id: randomUUID(), entry_type: 'deposit', amount: uec, status: 'confirmed', category: 'op_earnings',
                counterparty_user_id: null, counterparty_text: null, approved_by_user_id: actor, approved_at: now });
        }
        for (const raw of costs) {
            const c = raw as Row;
            rows.push({ ...base, id: randomUUID(), entry_type: 'withdrawal', amount: -Number(c.amount), status: 'confirmed', category: c.category ?? null,
                counterparty_user_id: null, counterparty_text: null, approved_by_user_id: actor, approved_at: now });
        }
        for (const raw of payouts) {
            const p = raw as Row;
            const u = (tables.users ?? []).find((x) => x.id === p.user_id);
            if (!u) return refuse();   // 010 joins users: a payee with no user row writes nothing
            const inOrg = u.organization_id === org;
            // 045: a non-member payee reads as the label the caller built, never their name; without one, nothing is written.
            const label = typeof p.guest_label === 'string' ? p.guest_label : '';
            if (!inOrg && label.trim() === '') return refuse();
            rows.push({ ...base, id: randomUUID(), entry_type: 'payout', amount: -Number(p.amount), status: 'pending', category: 'payout',
                counterparty_user_id: inOrg ? p.user_id : null,
                counterparty_text: inOrg ? null : label.slice(0, 80),
                approved_by_user_id: null, approved_at: null });
        }
        for (const r of rows) {
            // uq_treasury_ledger_op_payout / uq_treasury_ledger_op_earnings
            const clash = ledger.some((x) => x.operation_uuid === r.operation_uuid && x.source === 'operation' && (
                (r.entry_type === 'payout' && x.entry_type === 'payout' && !isNullish(r.counterparty_user_id)
                    && x.counterparty_user_id === r.counterparty_user_id && ['pending', 'confirmed'].includes(String(x.status)))
                || (r.entry_type === 'deposit' && x.entry_type === 'deposit' && x.category === 'op_earnings')));
            if (clash) return refuse();
            ledger.push(r);
        }

        // (i) the balance moves by what the batch booked.
        account.balance_cached = Number(account.balance_cached) + uec - costTotal;

        // (j) one generic line in the op log.
        (tables.operation_log_entries ||= []).push({ id: nextLogId++, operation_id: opId, entry_type: 'SETTLEMENT', log_entry: 'Settled to the treasury',
            author_id: actor, uec_amount: null, created_at: now, cost_category: null, cost_description: null });
        return group;
    };

    db.client = {
        from: (t: string) => builder(t),
        rpc: async (fn: string, rawArgs: Row) => {
            // Across the wire as JSON, bound by name.
            const args = JSON.parse(JSON.stringify(rawArgs)) as Row;
            const call: Call = { table: fn, verb: 'rpc', columns: null, head: false, preds: [], patch: null, rows: null, range: null, limit: null, args };
            calls.push(call);
            const injected = db.fail(call);
            if (injected) return { data: null, error: injected };
            if (fn !== 'finance_settle_operation') return { data: null, error: { code: '42883', message: `function ${fn} does not exist` } };
            const names = Object.keys(args).sort();
            if (names.join(',') !== SETTLE_ARGS.join(',')) return { data: null, error: { code: 'PGRST202', message: `no function ${fn}(${names.join(', ')})` } };
            db.beforeRpc(fn, args);
            return { data: settleOperation(args), error: null };
        },
    };
    return db;
}
