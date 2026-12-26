// It models what those paths' correctness rests on.
//
//   - PostgREST's max-rows: every row-returning read is cut at `maxRows` (1000 by default) BELOW
//     whatever `limit`/`range` asked for, without an error — so a tally that reads unpaged is
//     short here exactly as it is in production. Head counts are exact.
//   - The filters the clock's conditional UPDATEs use: eq / neq / in / is / not(col,'is',null) /
//     lt / lte / gt / gte / or('a.is.null,a.gt."x"'), and or() as a logic tree (nested and()/or(), not., in.(…)), the
//     clock's due probe. Timestamps compare as instants
//     (`…Z` and `…+00:00` name the same time), everything else as values.
//   - An UPDATE applies to the matching rows and returns them (the CAS reads its row back).
//   - The unique indexes the code leans on: one runoff per parent, one candidacy per member, one
//     registry row per voter, one seat per winner per election.
//   - The 009 ballot trigger: a registry or vote insert is refused (P0001 'polls_closed') unless
//     the election is Voting with no voting_end or one still ahead.
//   - `beforeWrite` runs just before an UPDATE matches, so a test can land a racing write
//     (an extension, a certify) exactly where production would race.

export type Row = Record<string, unknown>;
export interface Pred { op: 'eq' | 'neq' | 'in' | 'is' | 'notnull' | 'lt' | 'lte' | 'gt' | 'gte' | 'or' | 'cs'; col: string; val?: unknown }
export interface Call {
    table: string;
    verb: 'select' | 'insert' | 'update' | 'delete' | 'rpc';
    columns: string | null;
    head: boolean;
    preds: Pred[];
    patch: Row | null;
    rows: Row[] | null;
    orders: string[];
    range: [number, number] | null;
    limit: number | null;
}
export interface DbError { code: string; message: string }

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const isNullish = (v: unknown) => v === null || v === undefined;

function compare(a: unknown, b: unknown): number {
    if (typeof a === 'string' && typeof b === 'string' && ISO_RE.test(a) && ISO_RE.test(b)) {
        return Date.parse(a) - Date.parse(b);
    }
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a).localeCompare(String(b));
}

/** Split a logic list at its top-level commas (a quoted value and a nested group stay whole). */
function splitLogic(list: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let quoted = false;
    let cur = '';
    for (const c of list) {
        if (c === '"') quoted = !quoted;
        if (!quoted && c === '(') depth++;
        if (!quoted && c === ')') depth--;
        if (!quoted && c === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += c;
    }
    out.push(cur);
    return out.map((x) => x.trim()).filter(Boolean);
}

const unquote = (v: string) => v.replace(/^"(.*)"$/s, '$1');

/** One arm of a logic tree: a nested `and(...)` / `or(...)`, or `col.[not.]op.value` (eq, is, in, gt, gte, lt, lte). */
function logicArm(r: Row, arm: string): boolean {
    const group = /^(and|or)\((.*)\)$/s.exec(arm);
    if (group) {
        const arms = splitLogic(group[2]);
        return group[1] === 'and' ? arms.every((a) => logicArm(r, a)) : arms.some((a) => logicArm(r, a));
    }
    const m = /^([a-z_]+)\.(not\.)?(is|eq|in|gt|gte|lt|lte)\.(.+)$/s.exec(arm);
    if (!m) throw new Error(`electionDb: unmodelled or() arm ${arm}`);
    const [, col, not, op, rawVal] = m;
    const v = r[col];
    let hit: boolean;
    if (op === 'is') {
        const val = unquote(rawVal);
        hit = val === 'null' ? isNullish(v) : String(v) === val;
    } else if (op === 'in') {
        const list = splitLogic(rawVal.replace(/^\((.*)\)$/s, '$1')).map(unquote);
        hit = !isNullish(v) && list.some((x) => compare(v, x) === 0);
    } else if (isNullish(v)) {
        hit = false;
    } else {
        const c = compare(v, unquote(rawVal));
        hit = op === 'eq' ? c === 0 : op === 'gt' ? c > 0 : op === 'gte' ? c >= 0 : op === 'lt' ? c < 0 : c <= 0;
    }
    return not ? !hit : hit;
}

function orMatches(r: Row, expr: string): boolean {
    // The live-seat shape (`col.is.null,col.gt."<iso>"`) and the clock probe's tree (`and(...),and(...,or(...))`).
    return splitLogic(expr).some((arm) => logicArm(r, arm));
}

function matches(r: Row, preds: Pred[]): boolean {
    return preds.every((p) => {
        const v = r[p.col];
        switch (p.op) {
            case 'eq': return !isNullish(v) && compare(v, p.val) === 0;
            case 'neq': return !isNullish(v) && compare(v, p.val) !== 0;
            case 'in': return (p.val as unknown[]).some((x) => !isNullish(v) && compare(v, x) === 0);
            case 'is': return p.val === null ? isNullish(v) : v === p.val;
            case 'notnull': return !isNullish(v);
            case 'lt': return !isNullish(v) && compare(v, p.val) < 0;
            case 'lte': return !isNullish(v) && compare(v, p.val) <= 0;
            case 'gt': return !isNullish(v) && compare(v, p.val) > 0;
            case 'gte': return !isNullish(v) && compare(v, p.val) >= 0;
            case 'or': return orMatches(r, String(p.val));
            // Contains (an array column holding every listed value).
            case 'cs': return Array.isArray(v) && (p.val as unknown[]).every((x) => v.some((y) => compare(y, x) === 0));
            default: throw new Error(`electionDb: unmodelled predicate ${String(p.op)}`);
        }
    });
}

/** Top-level column names of a select string (embeds are not modelled — the election paths under test do not need them). */
function columnsOf(select: string | null): string[] | null {
    if (!select) return null;
    const out: string[] = [];
    let depth = 0;
    let cur = '';
    for (const ch of select) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
        cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out.filter((c) => !c.includes('(') && !c.includes(':'));
}

/** To-many embeds the election reads use: `alias:child_table(cols)` → the child's rows by this FK. */
const CHILD_FK: Record<string, string> = { government_election_candidates: 'election_id' };

function embedsOf(select: string | null): Array<{ alias: string; table: string; cols: string }> {
    if (!select) return [];
    const out: Array<{ alias: string; table: string; cols: string }> = [];
    const re = /([a-z_]+):([a-z_]+)(?:![a-z_]+)?\(/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(select)) !== null) {
        let depth = 1;
        let i = re.lastIndex;
        const start = i;
        while (i < select.length && depth > 0) { if (select[i] === '(') depth++; if (select[i] === ')') depth--; i++; }
        out.push({ alias: m[1], table: m[2], cols: select.slice(start, i - 1) });
        re.lastIndex = i;
    }
    return out;
}

let embedTables: Record<string, Row[]> = {};

const project = (row: Row, select: string | null): Row => {
    const cols = columnsOf(select);
    if (!cols) return { ...row };
    const out: Row = {};
    for (const c of cols) out[c] = row[c] ?? null;
    for (const e of embedsOf(select)) {
        const fk = CHILD_FK[e.table];
        out[e.alias] = fk ? (embedTables[e.table] ?? []).filter((c) => String(c[fk]) === String(row.id)).map((c) => project(c, e.cols)) : null;
    }
    return out;
};

/** Unique keys (partial where the predicate says so). */
const UNIQUE: Record<string, Array<{ cols: string[]; where?: (r: Row) => boolean }>> = {
    government_elections: [{ cols: ['parent_election_id'], where: (r) => !isNullish(r.parent_election_id) }],
    government_election_candidates: [{ cols: ['election_id', 'user_id'] }],
    government_election_voter_registry: [{ cols: ['election_id', 'user_id'] }],
    // One has-seen-the-count mark a voter an election (its primary key).
    government_election_count_seen: [{ cols: ['organization_id', 'election_id', 'user_id'] }],
    government_position_holders: [{ cols: ['election_id', 'user_id'], where: (r) => !isNullish(r.election_id) }],
};

export interface ElectionDb {
    client: { from: (t: string) => unknown; rpc: (fn: string, args: Row) => Promise<{ data: unknown; error: DbError | null }> };
    tables: Record<string, Row[]>;
    calls: Call[];
    /** PostgREST max-rows; null = none. */
    maxRows: number | null;
    /** Inject an error for a call. */
    fail: (call: Call) => DbError | null;
    /** Runs before an UPDATE matches its rows (land a racing write here). */
    beforeWrite: (call: Call) => void;
    /** The fake's "now" for the ballot trigger and the certify function. */
    now: () => number;
    writes(table?: string): Call[];
}

export function makeElectionDb(seed: Record<string, Row[]> = {}): ElectionDb {
    const tables: Record<string, Row[]> = {};
    for (const [t, rows] of Object.entries(seed)) tables[t] = rows.map((r) => ({ ...r }));
    const calls: Call[] = [];
    const nextId: Record<string, number> = {};
    const idFor = (table: string): number => {
        const existing = (tables[table] ?? []).map((r) => Number(r.id)).filter(Number.isFinite);
        nextId[table] = Math.max(nextId[table] ?? 0, ...existing, 0) + 1;
        return nextId[table];
    };

    const db: ElectionDb = {
        client: undefined as unknown as ElectionDb['client'],
        tables,
        calls,
        maxRows: 1000,
        fail: () => null,
        beforeWrite: () => undefined,
        now: () => Date.now(),
        writes: (table?: string) => calls.filter((c) => c.verb !== 'select' && (!table || c.table === table)),
    };

    const clash = (table: string, r: Row, list: Row[]): boolean =>
        (UNIQUE[table] ?? []).some((u) => (!u.where || u.where(r))
            && list.some((x) => x !== r && (!u.where || u.where(x)) && u.cols.every((c) => String(x[c]) === String(r[c]))));

    const ballotTrigger = (table: string, r: Row): DbError | null => {
        if (table !== 'government_election_voter_registry' && table !== 'government_election_votes') return null;
        const e = (tables.government_elections ?? []).find((x) => String(x.id) === String(r.election_id) && x.organization_id === r.organization_id);
        const open = !!e && e.status === 'Voting' && (isNullish(e.voting_end) || Date.parse(String(e.voting_end)) > db.now());
        return open ? null : { code: 'P0001', message: 'polls_closed' };
    };

    const builder = (table: string) => {
        const call: Call = { table, verb: 'select', columns: null, head: false, preds: [], patch: null, rows: null, orders: [], range: null, limit: null };
        let returning = false;
        let ignoreDuplicates = false;
        const orderBy: Array<{ col: string; ascending: boolean; nullsFirst: boolean }> = [];

        const settle = (): { data: Row[] | null; count: number | null; error: DbError | null } => {
            calls.push(call);
            embedTables = tables;
            const injected = db.fail(call);
            if (injected) return { data: null, count: null, error: injected };
            const list = (tables[table] ||= []);
            if (call.verb === 'insert') {
                const created: Row[] = [];
                for (const r of call.rows ?? []) {
                    const trig = ballotTrigger(table, r);
                    if (trig) {
                        for (const c of created) list.splice(list.indexOf(c), 1);
                        return { data: null, count: null, error: trig };
                    }
                    const row: Row = { id: r.id ?? idFor(table), ...r };
                    list.push(row);
                    if (clash(table, row, list)) {
                        list.splice(list.indexOf(row), 1);
                        // upsert(…, { ignoreDuplicates: true }): INSERT … ON CONFLICT DO NOTHING.
                        if (ignoreDuplicates) continue;
                        for (const c of created) list.splice(list.indexOf(c), 1);
                        return { data: null, count: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
                    }
                    created.push(row);
                }
                return { data: returning ? created.map((r) => project(r, call.columns)) : null, count: null, error: null };
            }
            if (call.verb === 'update') db.beforeWrite(call);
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
                for (const { col, ascending, nullsFirst } of orderBy) {
                    const x = a[col];
                    const y = b[col];
                    if (isNullish(x) || isNullish(y)) {
                        if (isNullish(x) && isNullish(y)) continue;
                        const nullFirst = nullsFirst ? -1 : 1;
                        return isNullish(x) ? nullFirst : -nullFirst;
                    }
                    const c = compare(x, y);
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
            // Only the DO NOTHING form is modelled (an upsert that would update throws, so a test never trusts it).
            upsert: (rows: Row | Row[], opts?: { onConflict?: string; ignoreDuplicates?: boolean }) => {
                if (opts?.ignoreDuplicates !== true) throw new Error('electionDb: only upsert(…, { ignoreDuplicates: true }) is modelled');
                ignoreDuplicates = true;
                call.verb = 'insert';
                call.rows = (Array.isArray(rows) ? rows : [rows]).map((r) => ({ ...r }));
                return b;
            },
            update: (p: Row) => { call.verb = 'update'; call.patch = { ...p }; return b; },
            delete: () => { call.verb = 'delete'; return b; },
            eq: (col: string, val: unknown) => { call.preds.push({ op: 'eq', col, val }); return b; },
            neq: (col: string, val: unknown) => { call.preds.push({ op: 'neq', col, val }); return b; },
            in: (col: string, val: unknown[]) => { call.preds.push({ op: 'in', col, val }); return b; },
            is: (col: string, val: unknown) => { call.preds.push({ op: 'is', col, val }); return b; },
            not: (col: string, op: string, val: unknown) => {
                if (op !== 'is' || val !== null) throw new Error(`electionDb: unmodelled not(${op})`);
                call.preds.push({ op: 'notnull', col });
                return b;
            },
            lt: (col: string, val: unknown) => { call.preds.push({ op: 'lt', col, val }); return b; },
            lte: (col: string, val: unknown) => { call.preds.push({ op: 'lte', col, val }); return b; },
            gt: (col: string, val: unknown) => { call.preds.push({ op: 'gt', col, val }); return b; },
            gte: (col: string, val: unknown) => { call.preds.push({ op: 'gte', col, val }); return b; },
            or: (expr: string) => { call.preds.push({ op: 'or', col: '', val: expr }); return b; },
            contains: (col: string, val: unknown[]) => { call.preds.push({ op: 'cs', col, val }); return b; },
            order: (col: string, opts?: { ascending?: boolean; nullsFirst?: boolean }) => {
                call.orders.push(col);
                orderBy.push({ col, ascending: opts?.ascending ?? true, nullsFirst: opts?.nullsFirst ?? false });
                return b;
            },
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

    const certify = (args: Row): boolean => {
        const org = args.p_org;
        const snapshot = JSON.stringify(tables);
        const undo = () => { const back = JSON.parse(snapshot) as Record<string, Row[]>; for (const k of Object.keys(tables)) delete tables[k]; Object.assign(tables, back); };
        const now = new Date(db.now()).toISOString();
        const winners = (args.p_winner_user_ids as number[]) ?? [];
        const ends = (args.p_end_holder_ids as number[]) ?? [];
        const term = (args.p_term_ends_at as string | undefined) ?? null;
        if (winners.length === 0 || new Set(winners).size !== winners.length || new Set(ends).size !== ends.length) return false;
        if (term && Date.parse(term) <= db.now()) return false;
        const e = (tables.government_elections ?? []).find((x) => String(x.id) === String(args.p_election) && x.organization_id === org && x.status === 'Counted' && isNullish(x.certified_at));
        if (!e) return false;
        e.status = 'Concluded'; e.certified_by_id = args.p_actor; e.certified_at = now; e.concluded_at = now;
        const fail = () => { undo(); return false; };
        const actor = (tables.users ?? []).find((u) => u.id === args.p_actor && u.organization_id === org && isNullish(u.deleted_at));
        if (!actor) return fail();
        // Still standing, or a withdrawal written at or after the polls closed (it raced the close).
        const closedMs = isNullish(e.polls_closed_at) ? Number.NaN : Date.parse(String(e.polls_closed_at));
        if ((tables.government_election_candidates ?? []).some((c) => String(c.election_id) === String(e.id) && c.user_id === args.p_actor
            && (isNullish(c.withdrawn_at) || (Number.isFinite(closedMs) && Date.parse(String(c.withdrawn_at)) >= closedMs)))) return fail();
        const pos = (tables.government_positions ?? []).find((p) => String(p.id) === String(e.position_id) && p.organization_id === org);
        if (!pos) return fail();
        const permanentlyBanned = (userId: unknown) => (tables.organization_bans ?? []).some((b) =>
            b.organization_id === org && String(b.user_id) === String(userId) && isNullish(b.lifted_at) && isNullish(b.expires_at));
        const liveUsers = (tables.users ?? []).filter((u) => winners.includes(Number(u.id)) && u.organization_id === org && isNullish(u.deleted_at) && !permanentlyBanned(u.id));
        if (liveUsers.length !== winners.length) return fail();
        const holders = (tables.government_position_holders ||= []);
        const toEnd = holders.filter((h) => ends.includes(Number(h.id)) && h.organization_id === org && String(h.position_id) === String(e.position_id) && isNullish(h.ended_at));
        if (toEnd.length !== ends.length) return fail();
        for (const h of toEnd) { h.ended_at = !isNullish(h.term_ends_at) && Date.parse(String(h.term_ends_at)) < db.now() ? h.term_ends_at : now; h.end_reason = 'term_ended'; }
        for (const w of winners) {
            const row: Row = { id: idFor('government_position_holders'), organization_id: org, position_id: e.position_id, user_id: w, election_id: e.id, started_at: now, term_ends_at: term, appointed_by_id: null, ended_at: null, end_reason: null };
            holders.push(row);
            if (clash('government_position_holders', row, holders)) return fail();
        }
        const live = holders.filter((h) => h.organization_id === org && String(h.position_id) === String(e.position_id) && isNullish(h.ended_at) && (isNullish(h.term_ends_at) || Date.parse(String(h.term_ends_at)) > db.now()));
        for (const w of winners) if (live.filter((h) => h.user_id === w).length > 1) return fail();
        if (live.length > Number(pos.max_holders)) return fail();
        return true;
    };

    /**
     * Its own open-poll check, a live member, no has-seen-the-count mark, every choice a standing candidate of this election once and every rank once; the
     * registry row (its first voted_at kept, refused when sealed); the voter's earlier ballot rows replaced by pseudonym. All or none.
     */
    const castBallot = (args: Row): { data: unknown; error: DbError | null } => {
        const org = args.p_org;
        const refuse = (message: string) => ({ data: null, error: { code: 'P0001', message } });
        const e = (tables.government_elections ?? []).find((x) => String(x.id) === String(args.p_election) && x.organization_id === org);
        if (!e || e.status !== 'Voting' || (!isNullish(e.voting_end) && Date.parse(String(e.voting_end)) <= db.now())) return refuse('polls_closed');
        if (!(tables.users ?? []).some((u) => u.id === args.p_user && u.organization_id === org && isNullish(u.deleted_at))) return refuse('not_a_member');
        // 039: a voter holding a has-seen-the-count mark for this election, in this org, is refused.
        if ((tables.government_election_count_seen ?? []).some((m) => m.organization_id === org && String(m.election_id) === String(e.id) && m.user_id === args.p_user)) return refuse('count_seen');
        const choices = Array.isArray(args.p_choices) ? args.p_choices as Row[] : null;
        if (!choices || choices.length === 0 || choices.length > 100) return refuse('bad_ballot');
        const cands = choices.map((c) => Number(c.candidate_id));
        const ranks = choices.map((c) => c.rank_order).filter((r) => !isNullish(r));
        if (cands.some((c) => !Number.isSafeInteger(c) || c <= 0) || new Set(cands).size !== cands.length || new Set(ranks).size !== ranks.length) return refuse('bad_ballot');
        const standing = (tables.government_election_candidates ?? [])
            .filter((c) => String(c.election_id) === String(e.id) && c.organization_id === org && isNullish(c.withdrawn_at)).map((c) => Number(c.id));
        if (cands.some((c) => !standing.includes(c))) return refuse('bad_ballot');
        const registry = (tables.government_election_voter_registry ||= []);
        let row = registry.find((r) => String(r.election_id) === String(e.id) && r.user_id === args.p_user && r.organization_id === org);
        const first = !row;
        if (row && !isNullish(row.sealed_at)) return refuse('ballot_sealed');
        if (!row) {
            row = { id: idFor('government_election_voter_registry'), organization_id: org, election_id: e.id, user_id: args.p_user, voted_at: new Date(db.now()).toISOString(), sealed_at: null };
            registry.push(row);
        }
        const kept = (tables.government_election_votes ?? [])
            .filter((v) => !(String(v.election_id) === String(e.id) && v.organization_id === org && v.voter_hash === args.p_voter_hash));
        for (const c of choices) {
            kept.push({ id: `v${idFor('government_election_votes')}`, organization_id: org, election_id: e.id, voter_hash: args.p_voter_hash, candidate_id: Number(c.candidate_id), rank_order: isNullish(c.rank_order) ? null : c.rank_order });
        }
        tables.government_election_votes = kept;
        return { data: first ? 'cast' : 'changed', error: null };
    };

    db.client = {
        from: (t: string) => builder(t),
        rpc: async (fn: string, args: Row) => {
            const call: Call = { table: fn, verb: 'rpc', columns: null, head: false, preds: [], patch: args, rows: null, orders: [], range: null, limit: null };
            calls.push(call);
            const injected = db.fail(call);
            if (injected) return { data: null, error: injected };
            if (fn === 'gov_cast_ballot') return castBallot(args);
            if (fn !== 'gov_certify_election') return { data: null, error: { code: '42883', message: `function ${fn} does not exist` } };
            return { data: certify(args), error: null };
        },
    };
    return db;
}

/** A government_elections row with every column the election paths read. */
export function electionRow(over: Row = {}): Row {
    return {
        id: 42, organization_id: 'org-1', position_id: 7, title: 'Chancellor', description: null,
        election_type: 'SimpleMajority', status: 'Draft',
        candidacy_start: null, candidacy_end: null, voting_start: null, voting_end: null,
        min_candidates: 1, max_winners: 1, min_voter_turnout_pct: null, min_vote_threshold_pct: null,
        allow_runoff: false, runoff_top_n: 2, parent_election_id: null, is_by_election: false,
        remaining_term_days: null, created_by_id: 1, concluded_at: null, conclusion_reason: null,
        certified_by_id: null, certified_at: null, eligible_voter_count: null, total_votes_cast: null,
        candidacy_opened_at: null, candidacy_opened_by: null, nominations_closed_at: null, nominations_closed_by: null,
        voting_opened_at: null, voting_opened_by: null, polls_closed_at: null, polls_closed_by: null, counting_started_at: null, counted_at: null, count_outcome: null,
        ended_by: null, flag_reason: null, flagged_at: null, flag_told_at: null, certify_told_at: null,
        created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
        ...over,
    };
}

export const iso = (ms: number): string => new Date(ms).toISOString();
