//   - COLUMNS: a select, filter or body naming a column support_reports or support_report_events does not have resolves an
//     error (42703 / PGRST204), as supabase-js does; the lists are lib/db/exportColumns.ts (held to the schema by
//     exportColumnsDrift). A select may name `alias:col->a->>b` (a json path) and, on users, `alias:rel(...)` (the row carries
//     the embed under its alias).
//   - 046's CHECKs and keys on support_reports (kind, the shape by kind, words, screen, what_instead, the envelope, lane,
//     state, state words, fingerprint, witness count, the reporter in the org) refuse with 23514 / 23503 and write nothing;
//     the trail's act and actor CHECKs and its report key the same. A direct UPDATE or DELETE of an event is the trigger's
//     P0001; a report's delete cascades its events (a key's own action, which the trigger lets through). PGlite proves the
//     same rows.
//   - DEFAULTS as 046: id, state with_org, origin org, witness_count 1, blocking and credit_ok false, last_moved_at and
//     created_at the same instant (the clock is Date.now(), so vi.setSystemTime moves it). Like now() in transactions one
//     after another, each insert's instant is later than the last one's (a millisecond on, while the test's clock stands).
//   - `faults['table:verb']` injects an error for the next matching request; every request lands in `calls`.
//   - Any other table a test registers in `world.tables` (organizations, pricing_tiers, platform_users,
//     platform_audit_log) is a plain list, its inserts pushed as sent. `eq` takes a json path (`col->a->>b`, text at the
//     end) and `not(col, 'is', null)` is modelled; an or-tree takes `col.in.(a,b)` (mcb-1207).
//   - `support_threads` takes 046's defaults on insert (id, state with_platform, the counts, the instants) and its org_count is kept
//     after every write to support_reports, as 046's statement trigger keeps it. `rpc('support_decide_thread', …)` is the function:
//     its guards in words (P0001), then the thread and every report of it (merged reports followed) and one event per report that
//     moved, all or nothing; `faults['rpc:support_decide_thread']` fails it.
//   - 046's UNIQUE frame_path (23505), and the private bucket `org-media` as `world.objects` (key -> size and instant); list (a
//     folder's direct files and its sub-folders, `search` as a name prefix, paged), upload, remove, and signing (an object not
//     there signs nothing, as Storage). `world.storageFails` fails every storage call; each sign lands in `world.signed`.
//   - `security_clearances` and `user_limiting_markers` as plain lists that seedUser fills (a clearance gets its rung and
//     `clearance_level_id`, `markers` their rows), for getActorClearance.
//   - `support_voices` and `rpc('support_cast_voice' | 'support_withdraw_voice', …)` as 046 writes them; the member in the org,
//     the card votable, a fault reproduced, an ask considering or on the roadmap with a published card, one voice per member and
//     card, five a member a month (the first of the month, UTC, off Date.now()), each refusal 046's own words (P0001); the
//     thread's voice_orgs and voice_members kept after every voice write, as 046's statement trigger keeps them. A thread's
//     delete takes its voices with it (046's support_voices_thread_id_fkey ON DELETE CASCADE) and leaves its reports on no thread
//     (the reports' key ON DELETE SET NULL); a card's delete leaves its thread with no card (the thread's key ON DELETE SET
//     NULL). A delete with a select answers the rows it removed, as PostgREST's return=representation does. `world.voiceCeiling`
//     stands for the function's `v_used >= 5` (a mutant moves it). PGlite proves the real function.
import { randomUUID } from 'node:crypto';
import { EXPORT_COLUMNS } from '../../lib/db/exportColumns';

export type Row = Record<string, unknown>;
interface PgError { code: string; message: string }
type Verb = 'select' | 'insert' | 'update' | 'delete';
type Pred = (row: Row) => boolean;
export interface Call { table: string; verb: Verb; columns: string | null; patch: Row | null; rows: Row[] | null; filters: string[] }

export const ORG = 'a0000000-0000-4000-8000-00000000000a';
export const OTHER_ORG = 'b0000000-0000-4000-8000-00000000000b';
export const CLIENT_ROLE = 9;

export const world = {
    tables: { support_reports: [] as Row[], support_report_events: [] as Row[], users: [] as Row[], support_threads: [] as Row[], security_clearances: [] as Row[], user_limiting_markers: [] as Row[], support_voices: [] as Row[] } as Record<string, Row[]> & { support_reports: Row[]; support_report_events: Row[]; users: Row[]; support_threads: Row[]; support_voices: Row[] },
    /** 046's month ceiling (`v_used >= 5`). */
    voiceCeiling: 5,
    calls: [] as Call[],
    faults: {} as Record<string, PgError>,
    /** org -> the placed Client role id, or null when it cannot be placed. */
    clientRole: new Map<string, number | null>(),
    features: {} as Record<string, { enabled?: boolean; client_visible?: boolean }>,
    featuresFail: false,
    /** The last insert's instant (ms). */
    lastStamp: 0,
    /** The spine's rows as notify() would write them (lib/db/notifications is stood in for by noticeMocks()). */
    notes: [] as Note[],
    /** Each notify() call's type and how many it was sent to (the paging). */
    noticeCalls: [] as Array<{ organizationId: string; type: string; users: number }>,
    /** Org -> the members whose role holds support:triage (usersHoldingPermission is stood in for by holderMocks()). */
    holders: new Map<string, number[]>(),
    /** When true the holders stand-in ignores excludeClients (a drifted read), so only the writer's own belt is left. */
    holdersIgnoreClients: false,
    /** Runs as each request lands, before it is answered: a test's way to land a racing write first. */
    beforeRun: null as ((call: Call) => void) | null,
    /** The org-media bucket. */
    objects: new Map<string, { size: number; createdAt: string | null; body?: Buffer }>(),
    /** Runs as an upload lands, before it is answered: a test's way to land a racing upload first. */
    onUpload: null as ((key: string) => void) | null,
    storageFails: false,
    signed: [] as Array<{ key: string; ttl: number }>,
    removedObjects: [] as string[],
};

/** One spine row, as the real notify() would write it for one recipient. */
export interface Note {
    id: number; organization_id: string; user_id: number; kind: string; category: string; type: string; source: string | null;
    source_id: string | null; title: string; body: string | null; link: string | null; resolved_at: string | null; resolved_by: string | null;
}

export function resetSupportWorld(): void {
    world.tables = { support_reports: [], support_report_events: [], users: [], support_threads: [], security_clearances: [], user_limiting_markers: [], support_voices: [] };
    world.voiceCeiling = 5;
    world.calls = [];
    world.faults = {};
    world.clientRole = new Map([[ORG, CLIENT_ROLE], [OTHER_ORG, CLIENT_ROLE + 100]]);
    world.features = {};
    world.featuresFail = false;
    world.lastStamp = 0;
    world.notes = [];
    world.noticeCalls = [];
    world.holders = new Map();
    world.holdersIgnoreClients = false;
    world.beforeRun = null;
    world.objects = new Map();
    world.onUpload = null;
    world.storageFails = false;
    world.signed = [];
    world.removedObjects = [];
}

/** A picture object in the private bucket. */
export function seedObject(key: string, size = 100_000, createdAt: string | null = new Date().toISOString()): string {
    world.objects.set(key, { size, createdAt });
    return key;
}

export function seedUser(u: {
    id: number; org?: string; roleName?: string; clearance?: { level: number; name: string } | null; onDuty?: boolean;
    roleId?: number; departedAt?: string | null; deletedAt?: string | null; markers?: number[];
    /** The row's own name (users.name), for a reader that names a member off their row; absent unless a test gives one. */
    name?: string;
}): void {
    const org = u.org ?? ORG;
    const rungId = u.clearance ? 1000 + u.clearance.level : null;
    if (u.clearance && !(world.tables.security_clearances ??= []).some((c) => c.id === rungId && c.organization_id === org)) {
        world.tables.security_clearances.push({ id: rungId, organization_id: org, level: u.clearance.level, name: u.clearance.name, description: null });
    }
    for (const m of u.markers ?? []) (world.tables.user_limiting_markers ??= []).push({ user_id: u.id, marker_id: m });
    world.tables.users.push({
        id: u.id, organization_id: org, is_duty: u.onDuty ?? false,
        role: { name: u.roleName ?? 'Responder' }, clearance_level: u.clearance ?? null, clearance_level_id: rungId, clearance_reviewed_at: null,
        role_id: u.roleId ?? (u.roleName === 'Client' ? (world.clientRole.get(u.org ?? ORG) ?? CLIENT_ROLE) : 2),
        departed_at: u.departedAt ?? null, deleted_at: u.deletedAt ?? null,
        ...(u.name !== undefined ? { name: u.name, display_name: null, avatar_url: null } : {}),
    });
}

const cols = (table: string): Set<string> | null => {
    const list = (EXPORT_COLUMNS as Record<string, string>)[table];
    return list ? new Set(list.split(',').map((c) => c.trim())) : null;
};
const err = (code: string, message: string) => ({ data: null, error: { code, message }, count: null });

/** Top-level comma split, respecting parentheses. */
function splitTop(s: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let cur = '';
    for (const ch of s) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
        cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}

interface Field { alias: string; col: string; path: string[]; embed: boolean }
function parseSelect(table: string, select: string): Field[] | PgError {
    const known = cols(table);
    const fields: Field[] = [];
    for (const tok of splitTop(select)) {
        if (tok.includes('*')) throw new Error(`supportDb: a wildcard select on ${table}`);
        const m = /^(?:([a-z_]+):)?([a-z_]+)(!inner)?(\((.*)\))?((?:->>?[a-z_]+)*)$/.exec(tok);
        if (!m) throw new Error(`supportDb: a select it does not model: ${tok}`);
        const [, alias, col, , embed, , pathRaw] = m;
        if (embed) {
            if (table !== 'users') throw new Error(`supportDb: an embed on ${table}`);
            fields.push({ alias: alias ?? col, col: alias ?? col, path: [], embed: true });
            continue;
        }
        if (known && !known.has(col)) return { code: '42703', message: `column ${table}.${col} does not exist` };
        const path = pathRaw ? pathRaw.split(/->>?/).filter(Boolean) : [];
        fields.push({ alias: alias ?? col, col, path, embed: false });
    }
    return fields;
}

function project(row: Row, fields: Field[]): Row {
    const out: Row = {};
    for (const f of fields) {
        let v: unknown = row[f.col];
        for (const step of f.path) v = v && typeof v === 'object' ? (v as Row)[step] : null;
        if (f.path.length > 0) v = v === null || v === undefined ? null : typeof v === 'string' ? v : JSON.stringify(v);
        out[f.alias] = v === undefined ? null : structuredClone(v);
    }
    return out;
}

const cmp = (a: unknown, b: unknown): number => {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
};
const unquote = (v: string): string => (v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v);

/** A PostgREST logic tree: or(...), and(...), col.op.value. */
function parseTree(src: string): Pred {
    const s = src.trim();
    const group = /^(or|and)\((.*)\)$/s.exec(s);
    if (group) {
        const parts = splitTop(group[2]).map(parseTree);
        return group[1] === 'or' ? (r) => parts.some((p) => p(r)) : (r) => parts.every((p) => p(r));
    }
    // mcb-1207: `col.in.(a,b)` inside a tree (the customer timeline's account and owned-org branches).
    const inList = /^([a-z_]+)\.in\.\((.*)\)$/s.exec(s);
    if (inList) { const vs = splitTop(inList[2]).map(unquote); return (r) => vs.includes(String(r[inList[1]])); }
    const m = /^([a-z_]+)\.(eq|neq|lt|lte|gt|gte|is)\.(.*)$/s.exec(s);
    if (!m) throw new Error(`supportDb: a tree it does not model: ${s}`);
    const [, col, op, raw] = m;
    const v = unquote(raw);
    const at = (r: Row) => r[col];
    switch (op) {
        case 'eq': return (r) => String(at(r)) === v;
        case 'neq': return (r) => String(at(r)) !== v;
        case 'lt': return (r) => cmp(at(r), v) < 0;
        case 'lte': return (r) => cmp(at(r), v) <= 0;
        case 'gt': return (r) => cmp(at(r), v) > 0;
        case 'gte': return (r) => cmp(at(r), v) >= 0;
        default: return (r) => (v === 'null' ? at(r) === null || at(r) === undefined : String(at(r)) === v);
    }
}

const REPORT_STATES = ['with_org', 'with_platform', 'answered', 'reproduced', 'fixed', 'not_a_bug', 'cant_reproduce', 'considering', 'on_roadmap', 'shipped', 'not_planned', 'declined', 'by_email', 'closed'];
const WORDS_STATES = ['answered', 'not_a_bug', 'not_planned', 'declined', 'by_email'];
const ACTS = ['filed', 'witnessed', 'moved', 'merged', 'answered', 'escalated', 'endorsed', 'declined', 'valve_offered', 'went_direct', 'asked', 'replied', 'decided', 'published', 'shipped', 'frame_deleted', 'by_email'];
const len = (v: unknown) => (typeof v === 'string' ? Array.from(v).length : 0);

/** 046's CHECKs and keys on a report row, as a constraint name, or null. */
function reportViolation(r: Row): string | null {
    if (!['bug', 'ask', 'billing'].includes(r.kind as string)) return 'support_reports_kind_check';
    const billing = r.kind === 'billing';
    const shape = billing
        ? r.portal_user_id != null && r.reporter_id == null && r.billing_kind != null && r.lane == null && r.thread_id == null && r.merged_into == null
        : r.portal_user_id == null && r.billing_kind == null && r.lane != null && ((r.billing_invoices as unknown[] | undefined)?.length ?? 0) === 0 && r.checklist == null;
    if (!shape) return 'support_reports_kind_shape';
    if (r.screen != null && (typeof r.screen !== 'string' || len(r.screen) < 1 || len(r.screen) > 60)) return 'support_reports_screen_check';
    if (typeof r.words !== 'string' || r.words.trim() === '' || len(r.words) > 2000) return 'support_reports_words_check';
    if (r.what_instead != null && (r.kind !== 'ask' || len(r.what_instead) > 1000)) return 'support_reports_what_instead_check';
    if (r.envelope != null && (typeof r.envelope !== 'object' || Array.isArray(r.envelope) || Buffer.byteLength(JSON.stringify(r.envelope)) > 8192)) return 'support_reports_envelope_check';
    if (!billing && !['ours', 'app', 'ask'].includes(r.lane as string)) return 'support_reports_lane_check';
    if (!REPORT_STATES.includes(r.state as string)) return 'support_reports_state_check';
    if ((r.state_words != null && len(r.state_words) > 1000) || (WORDS_STATES.includes(r.state as string) && !String(r.state_words ?? '').trim())) return 'support_reports_state_words_check';
    if (r.fingerprint != null && (len(r.fingerprint) < 1 || len(r.fingerprint) > 128)) return 'support_reports_fingerprint_check';
    if (typeof r.witness_count !== 'number' || r.witness_count < 1) return 'support_reports_witness_count_check';
    if (r.merged_into != null && r.merged_into === r.id) return 'support_reports_not_merged_into_self';
    // 051: the reach is an object holding permissions (an array), clearance (a number) and markers (an array), or null.
    const reach = r.frame_reach as Row | null | undefined;
    if (reach != null && (typeof reach !== 'object' || Array.isArray(reach) || !Array.isArray(reach.permissions) || typeof reach.clearance !== 'number' || !Array.isArray(reach.markers))) return 'support_reports_frame_reach_shape';
    return null;
}

function eventViolation(e: Row): string | null {
    if (!['member', 'platform', 'system'].includes(e.actor as string)) return 'support_report_events_actor_check';
    if (!ACTS.includes(e.act as string)) return 'support_report_events_act_check';
    if (e.words != null && len(e.words) > 2000) return 'support_report_events_words_check';
    return null;
}

/** A column, or a json path into one (`col->a->>b`): the last step by ->> reads as text, as PostgREST does. */
function valueAt(r: Row, c: string): unknown {
    if (!c.includes('->')) return r[c];
    const [col, ...steps] = c.split(/->>?/);
    let v: unknown = r[col];
    for (const step of steps) v = v && typeof v === 'object' ? (v as Row)[step] : undefined;
    if (v === undefined || v === null) return null;
    return c.includes('->>') && typeof v !== 'string' ? JSON.stringify(v) : v;
}

const userInOrg = (org: unknown, id: unknown) => world.tables.users.some((u) => u.organization_id === org && u.id === id);

class Query implements PromiseLike<{ data: unknown; error: PgError | null; count?: number | null }> {
    private verb: Verb = 'select';
    private columns: string | null = null;
    private countWanted = false;
    private head = false;
    private preds: Pred[] = [];
    private filterText: string[] = [];
    private orders: Array<{ col: string; asc: boolean }> = [];
    private cap: number | null = null;
    private skip = 0;
    private body: Row[] | null = null;
    private patch: Row | null = null;
    private returning = false;
    private one: 'single' | 'maybe' | null = null;
    private badColumn: PgError | null = null;

    constructor(private readonly table: string) {}

    private col(c: string): void {
        c = c.split('->')[0];
        const known = cols(this.table);
        if (known && !known.has(c) && !this.badColumn) this.badColumn = { code: '42703', message: `column ${this.table}.${c} does not exist` };
    }

    select(columns?: string, opts?: { count?: string; head?: boolean }) {
        if (columns === undefined || columns.trim() === '') throw new Error('supportDb: an argument-less select');
        if (this.verb === 'select') this.columns = columns; else { this.returning = true; this.columns = columns; }
        this.countWanted = opts?.count === 'exact';
        this.head = opts?.head === true;
        return this;
    }
    insert(rows: Row | Row[]) { this.verb = 'insert'; this.body = (Array.isArray(rows) ? rows : [rows]).map((r) => ({ ...r })); return this; }
    update(patch: Row) { this.verb = 'update'; this.patch = { ...patch }; return this; }
    delete(opts?: { count?: string }) { this.verb = 'delete'; this.countWanted = opts?.count === 'exact'; return this; }
    eq(c: string, v: unknown) { this.col(c); this.filterText.push(`${c}=eq.${String(v)}`); this.preds.push((r) => valueAt(r, c) === v); return this; }
    not(c: string, op: 'is', v: null) { this.col(c); this.filterText.push(`${c}=not.${op}.${String(v)}`); this.preds.push((r) => r[c] !== null && r[c] !== undefined); return this; }
    neq(c: string, v: unknown) { this.col(c); this.filterText.push(`${c}=neq.${String(v)}`); this.preds.push((r) => r[c] !== v); return this; }
    gt(c: string, v: unknown) { this.col(c); this.filterText.push(`${c}=gt.${String(v)}`); this.preds.push((r) => cmp(r[c], v) > 0); return this; }
    lte(c: string, v: unknown) { this.col(c); this.filterText.push(`${c}=lte.${String(v)}`); this.preds.push((r) => cmp(r[c], v) <= 0); return this; }
    gte(c: string, v: unknown) { this.col(c); this.filterText.push(`${c}=gte.${String(v)}`); this.preds.push((r) => cmp(r[c], v) >= 0); return this; }
    lt(c: string, v: unknown) { this.col(c); this.filterText.push(`${c}=lt.${String(v)}`); this.preds.push((r) => cmp(r[c], v) < 0); return this; }
    is(c: string, v: null) { this.col(c); this.filterText.push(`${c}=is.${String(v)}`); this.preds.push((r) => r[c] === null || r[c] === undefined); return this; }
    in(c: string, vs: readonly unknown[]) { this.col(c); this.filterText.push(`${c}=in.(${vs.join(',')})`); this.preds.push((r) => vs.includes(r[c])); return this; }
    or(tree: string) { this.filterText.push(`or=${tree}`); this.preds.push(parseTree(`or(${tree})`)); return this; }
    order(c: string, o?: { ascending?: boolean }) { this.col(c); this.orders.push({ col: c, asc: o?.ascending !== false }); return this; }
    limit(n: number) { this.cap = n; return this; }
    range(from: number, to: number) { this.skip = from; this.cap = to - from + 1; return this; }
    single() { this.one = 'single'; return this; }
    maybeSingle() { this.one = 'maybe'; return this; }

    then<A = { data: unknown; error: PgError | null; count?: number | null }, B = never>(
        ok?: ((v: { data: unknown; error: PgError | null; count?: number | null }) => A | PromiseLike<A>) | null,
        bad?: ((e: unknown) => B | PromiseLike<B>) | null,
    ): PromiseLike<A | B> {
        return Promise.resolve().then(() => this.run()).then(ok, bad);
    }

    private rows(): Row[] {
        const t = (world.tables as Record<string, Row[]>)[this.table];
        if (!t) throw new Error(`supportDb: a table it does not model: ${this.table}`);
        return t;
    }

    private finish(found: Row[], count: number | null) {
        let data: unknown = found;
        if (this.columns) {
            const fields = parseSelect(this.table, this.columns);
            if (!Array.isArray(fields)) return { data: null, error: fields, count: null };
            data = found.map((r) => project(r, fields));
        }
        if (this.head) data = null;
        if (this.one) {
            const list = data as Row[];
            if (list.length > 1) return err('PGRST116', 'more than one row');
            if (list.length === 0) return this.one === 'single' ? err('PGRST116', 'no rows') : { data: null, error: null, count };
            return { data: list[0], error: null, count };
        }
        return { data, error: null, count };
    }

    private run() {
        world.calls.push({ table: this.table, verb: this.verb, columns: this.columns, patch: this.patch, rows: this.body, filters: this.filterText });
        world.beforeRun?.(world.calls[world.calls.length - 1]);
        const fault = world.faults[`${this.table}:${this.verb}`];
        if (fault) { delete world.faults[`${this.table}:${this.verb}`]; return { data: null, error: fault, count: null }; }
        if (this.badColumn) return { data: null, error: this.badColumn, count: null };
        const t = this.rows();
        const known = cols(this.table);
        if (this.verb === 'insert') {
            world.lastStamp = Math.max(Date.now(), world.lastStamp + 1);
            const now = new Date(world.lastStamp).toISOString();
            const made: Row[] = [];
            for (const b of this.body ?? []) {
                if (known) for (const k of Object.keys(b)) if (!known.has(k)) return err('PGRST204', `column ${k} of ${this.table} not in the schema cache`);
                if (this.table === 'support_reports') {
                    const row: Row = {
                        id: randomUUID(), state: 'with_org', origin: 'org', witness_count: 1, blocking: false, credit_ok: false, frame_sent: false,
                        billing_invoices: [], last_moved_at: now, created_at: now, merged_into: null, closed_at: null, state_words: null, thread_id: null,
                        envelope: null, what_instead: null, screen: null, fingerprint: null, portal_user_id: null, billing_kind: null, checklist: null,
                        ...structuredClone(b),
                    };
                    const v = reportViolation(row);
                    if (v) return err('23514', `new row violates check constraint "${v}"`);
                    if (row.reporter_id != null && !userInOrg(row.organization_id, row.reporter_id)) return err('23503', 'support_reports_reporter_fkey');
                    if (row.frame_path != null && [...world.tables.support_reports, ...made].some((r) => r.frame_path === row.frame_path)) return err('23505', 'support_reports_frame_path_key');
                    made.push(row);
                } else if (this.table === 'support_report_events') {
                    const row: Row = { id: randomUUID(), at: now, words: null, actor_user_id: null, ...structuredClone(b) };
                    const v = eventViolation(row);
                    if (v) return err('23514', `new row violates check constraint "${v}"`);
                    if (!world.tables.support_reports.some((r) => r.organization_id === row.organization_id && r.id === row.report_id)) return err('23503', 'support_report_events_report_fkey');
                    if (row.actor_user_id != null && !userInOrg(row.organization_id, row.actor_user_id)) return err('23503', 'support_report_events_actor_fkey');
                    made.push(row);
                } else if (this.table === 'support_threads') {
                    made.push({
                        id: randomUUID(), state: 'with_platform', fingerprint: null, title: null, fixed_in_build: null, release_line: null,
                        roadmap_item_id: null, size: null, votable: false, blocking: false, org_count: 0, voice_orgs: 0, voice_members: 0,
                        help_answer_id: null, created_at: now, updated_at: now, ...structuredClone(b),
                    });
                } else if (this.table === 'platform_roadmap_items') {
                    // The card takes its table's defaults (id, origin platform, the instants).
                    made.push({ id: randomUUID(), origin: 'platform', created_at: now, updated_at: now, ...structuredClone(b) });
                } else if (!['support_reports', 'support_report_events', 'users'].includes(this.table)) {
                    made.push({ ...structuredClone(b) });
                } else throw new Error(`supportDb: an insert on ${this.table}`);
            }
            t.push(...made);
            if (this.table === 'support_reports') keepThreadCounts();
            return this.returning ? this.finish(made, null) : { data: null, error: null, count: null };
        }
        const matched = t.filter((r) => this.preds.every((p) => p(r)));
        if (this.verb === 'update') {
            if (this.table === 'support_report_events' && matched.length > 0) return err('P0001', 'support_report_events is append-only');
            if (known) for (const k of Object.keys(this.patch ?? {})) if (!known.has(k)) return err('PGRST204', `column ${k} not in the schema cache`);
            for (const r of matched) {
                const next = { ...r, ...structuredClone(this.patch) };
                const v = this.table === 'support_reports' ? reportViolation(next) : null;
                if (v) return err('23514', `new row violates check constraint "${v}"`);
            }
            for (const r of matched) Object.assign(r, structuredClone(this.patch));
            if (this.table === 'support_reports') keepThreadCounts();
            return this.returning ? this.finish(matched, null) : { data: null, error: null, count: null };
        }
        if (this.verb === 'delete') {
            if (this.table === 'support_report_events' && matched.length > 0) return err('P0001', 'support_report_events is append-only');
            (world.tables as Record<string, Row[]>)[this.table] = t.filter((r) => !matched.includes(r));
            if (this.table === 'support_reports') {
                world.tables.support_report_events = world.tables.support_report_events.filter((e) => !matched.some((r) => r.organization_id === e.organization_id && r.id === e.report_id));
                keepThreadCounts();
            }
            if (this.table === 'support_threads') {
                world.tables.support_voices = world.tables.support_voices.filter((v) => !matched.some((t) => t.id === v.thread_id));
                // 046's support_reports_thread_id_fkey is ON DELETE SET NULL: the reports are the members' and stay.
                for (const r of world.tables.support_reports) if (matched.some((t) => t.id === r.thread_id)) r.thread_id = null;
            }
            if (this.table === 'platform_roadmap_items') {
                // 046's support_threads_roadmap_item_id_fkey is ON DELETE SET NULL: the thread loses its link.
                for (const t of world.tables.support_threads) if (matched.some((c) => c.id === t.roadmap_item_id)) t.roadmap_item_id = null;
            }
            if (this.returning) return this.finish(matched, this.countWanted ? matched.length : null);
            return { data: null, error: null, count: this.countWanted ? matched.length : null };
        }
        let found = [...matched];
        for (const o of [...this.orders].reverse()) found.sort((a, b) => (o.asc ? 1 : -1) * cmp(a[o.col], b[o.col]));
        const count = this.countWanted ? found.length : null;
        if (this.skip > 0) found = found.slice(this.skip);
        if (this.cap !== null) found = found.slice(0, this.cap);
        return this.finish(found, count);
    }
}

/** 046's statement trigger: each thread's org_count is the distinct orgs of its reports. */
function keepThreadCounts(): void {
    for (const t of world.tables.support_threads) {
        t.org_count = new Set(world.tables.support_reports.filter((r) => r.thread_id === t.id).map((r) => r.organization_id)).size;
    }
}

const THREAD_STATES = ['with_platform', 'answered', 'reproduced', 'fixed', 'not_a_bug', 'cant_reproduce', 'considering', 'on_roadmap', 'shipped', 'not_planned', 'declined', 'closed'];
const CLOSING = ['answered', 'fixed', 'not_a_bug', 'shipped', 'not_planned', 'declined', 'by_email', 'closed'];

/** 046's support_decide_thread, all or nothing. */
function decideThread(a: { p_thread: string; p_state: string; p_words: string | null; p_build: string | null; p_line: string | null; p_actor: string }) {
    const fail = (message: string) => ({ data: null, error: { code: 'P0001', message }, count: null });
    if (!['platform', 'system'].includes(a.p_actor)) return fail('A thread is decided by the platform, never by a member.');
    if (!THREAD_STATES.includes(a.p_state)) return fail('That is not a state a thread can take.');
    if (['answered', 'not_a_bug', 'not_planned', 'declined', 'by_email'].includes(a.p_state) && !String(a.p_words ?? '').trim()) return fail('That decision needs its words.');
    if (a.p_words != null && len(a.p_words) > 1000) return fail('The words on a decision are at most 1000 characters.');
    if (a.p_state === 'fixed' && (!String(a.p_build ?? '').trim() || !String(a.p_line ?? '').trim())) return fail('A fixed thread names its build and its changelog line.');
    const thread = world.tables.support_threads.find((t) => t.id === a.p_thread);
    if (!thread) return fail('That thread is not there.');
    const kin: Row[] = world.tables.support_reports.filter((r) => r.thread_id === a.p_thread);
    for (let i = 0; i < kin.length; i++) {
        for (const c of world.tables.support_reports) if (c.merged_into === kin[i].id && c.organization_id === kin[i].organization_id && !kin.includes(c)) kin.push(c);
    }
    const closes = CLOSING.includes(a.p_state);
    const now = new Date(Math.max(Date.now(), world.lastStamp + 1));
    world.lastStamp = now.getTime();
    const moved = kin.filter((r) => r.state !== a.p_state || (r.state_words ?? null) !== (a.p_words ?? null));
    for (const r of moved) {
        const next = { ...r, state: a.p_state, state_words: a.p_words, last_moved_at: now.toISOString(), closed_at: closes ? (r.closed_at ?? now.toISOString()) : null };
        const v = reportViolation(next);
        if (v) return { data: null, error: { code: '23514', message: `new row violates check constraint "${v}"` }, count: null };
    }
    Object.assign(thread, {
        state: a.p_state, fixed_in_build: a.p_build ?? thread.fixed_in_build, release_line: a.p_line ?? thread.release_line,
        votable: thread.votable === true && !closes, updated_at: now.toISOString(),
    });
    for (const r of moved) {
        Object.assign(r, { state: a.p_state, state_words: a.p_words, last_moved_at: now.toISOString(), closed_at: closes ? (r.closed_at ?? now.toISOString()) : null });
        world.tables.support_report_events.push({
            id: randomUUID(), organization_id: r.organization_id, report_id: r.id, at: now.toISOString(), actor: a.p_actor, actor_user_id: null,
            act: a.p_state === 'shipped' ? 'shipped' : 'decided', words: a.p_words,
        });
    }
    return { data: moved.length, error: null, count: null };
}

/** The private bucket as Storage answers (lib/storage.ts reads it through list, upload, remove and signing). */
const storageFail = { data: null, error: { message: 'storage is down', statusCode: '500' } };
function bucketOf(bucket: string) {
    const own = bucket === 'org-media';
    const keys = () => (own ? [...world.objects.keys()] : []);
    return {
        list: async (prefix: string, o: { limit?: number; offset?: number; search?: string } = {}) => {
            if (world.storageFails) return storageFail;
            const base = `${prefix}/`;
            const files = new Map<string, Row>();
            const folders = new Set<string>();
            for (const k of keys()) {
                if (!k.startsWith(base)) continue;
                const rest = k.slice(base.length);
                const slash = rest.indexOf('/');
                if (slash !== -1) { folders.add(rest.slice(0, slash)); continue; }
                const obj = world.objects.get(k) as { size: number; createdAt: string | null };
                files.set(rest, { name: rest, id: `obj-${rest}`, created_at: obj.createdAt, metadata: { size: obj.size } });
            }
            let out: Row[] = [...[...folders].sort().map((name) => ({ name, id: null, metadata: null })), ...[...files.keys()].sort().map((n) => files.get(n) as Row)];
            if (o.search) out = out.filter((e) => String(e.name).startsWith(o.search as string));
            const from = o.offset ?? 0;
            return { data: out.slice(from, from + (o.limit ?? 100)), error: null };
        },
        upload: async (key: string, body: Buffer) => {
            if (world.storageFails) return storageFail;
            if (!own) throw new Error(`supportDb: an upload to ${bucket}`);
            world.onUpload?.(key);
            world.objects.set(key, { size: body.length, createdAt: new Date().toISOString(), body });
            return { data: { path: key }, error: null };
        },
        remove: async (ks: string[]) => {
            if (world.storageFails) return storageFail;
            for (const k of ks) { if (world.objects.delete(k)) world.removedObjects.push(k); }
            return { data: ks.map((name) => ({ name })), error: null };
        },
        createSignedUrl: async (key: string, ttl: number) => {
            if (world.storageFails || !own || !world.objects.has(key)) return { data: null, error: { message: 'Object not found' } };
            world.signed.push({ key, ttl });
            return { data: { signedUrl: `https://store.test/sign/${key}?ttl=${ttl}` }, error: null };
        },
        createSignedUrls: async (ks: string[], ttl: number) => {
            if (world.storageFails) return storageFail;
            return {
                data: ks.map((k) => {
                    if (!own || !world.objects.has(k)) return { path: k, signedUrl: null, error: 'Object not found' };
                    world.signed.push({ key: k, ttl });
                    return { path: k, signedUrl: `https://store.test/sign/${k}?ttl=${ttl}`, error: null };
                }),
                error: null,
            };
        },
    };
}

/** 046's statement trigger on support_voices: each thread's distinct orgs and members behind it. */
function keepVoiceCounts(): void {
    for (const t of world.tables.support_threads) {
        const on = world.tables.support_voices.filter((v) => v.thread_id === t.id);
        t.voice_orgs = new Set(on.map((v) => v.organization_id)).size;
        t.voice_members = on.length;
    }
}

const voiceMonth = (): string => {
    const d = new Date(Date.now());
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
};

/** 046's support_cast_voice and support_withdraw_voice, in their own words. */
function voiceRpc(fn: 'support_cast_voice' | 'support_withdraw_voice', a: { p_org: string; p_user: number; p_thread: string }) {
    const fail = (message: string) => ({ data: null, error: { code: 'P0001', message }, count: null });
    const month = voiceMonth();
    const used = () => world.tables.support_voices.filter((v) => v.organization_id === a.p_org && v.user_id === a.p_user && v.month === month).length;
    const t = world.tables.support_threads.find((x) => x.id === a.p_thread);
    const has = world.tables.support_voices.some((v) => v.thread_id === a.p_thread && v.organization_id === a.p_org && v.user_id === a.p_user);
    if (fn === 'support_withdraw_voice') {
        if (has) {
            if (t?.votable !== true) return fail('That card has moved on, so your voice stays on its history.');
            world.tables.support_voices = world.tables.support_voices.filter((v) => !(v.thread_id === a.p_thread && v.organization_id === a.p_org && v.user_id === a.p_user));
            keepVoiceCounts();
        }
        return { data: Math.max(5 - used(), 0), error: null, count: null };
    }
    if (!userInOrg(a.p_org, a.p_user)) return fail('That member is not in this organisation.');
    if (!t || t.votable !== true) return fail('That card is not open to voices.');
    if (t.kind === 'fault') {
        if (t.state !== 'reproduced') return fail('A fault takes voices only once the platform has confirmed it.');
    } else if (t.kind === 'ask') {
        const card = (world.tables.platform_roadmap_items ?? []).find((c) => c.id === t.roadmap_item_id);
        if (!['considering', 'on_roadmap'].includes(t.state as string) || card?.publish_status !== 'published') return fail('An ask takes voices only once the platform has published it.');
    } else return fail('That kind of thread takes no voices.');
    if (has) return fail('Your voice is already on this card.');
    const n = used();
    if (n >= world.voiceCeiling) return fail('You have used your five voices this month. They come back on the first.');
    world.tables.support_voices.push({ organization_id: a.p_org, user_id: a.p_user, thread_id: a.p_thread, month, created_at: new Date().toISOString() });
    keepVoiceCounts();
    return { data: 5 - n - 1, error: null, count: null };
}

export const fakeSupabase = {
    from: (table: string) => new Query(table),
    storage: { from: (bucket: string) => bucketOf(bucket) },
    rpc: async (fn: string, args: Record<string, unknown>) => {
        world.calls.push({ table: `rpc:${fn}`, verb: 'select', columns: null, patch: args as Row, rows: null, filters: [] });
        const fault = world.faults[`rpc:${fn}`];
        if (fault) { delete world.faults[`rpc:${fn}`]; return { data: null, error: fault, count: null }; }
        if (fn === 'support_cast_voice' || fn === 'support_withdraw_voice') return voiceRpc(fn, args as never);
        if (fn !== 'support_decide_thread') throw new Error(`supportDb: an rpc it does not model: ${fn}`);
        return decideThread(args as never);
    },
};

export function supabaseServerMock() {
    // As lib/supabaseServer.ts: only an error throws (its message alone), so a reader that checks a clean read passes on.
    return { supabase: fakeSupabase, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
}

/** lib/db/common's Client, switch and Government readers, from the world. */
export function commonOverrides() {
    return {
        supabase: fakeSupabase,
        placedClientRoleId: async (org: string | undefined) => (org ? world.clientRole.get(org) ?? null : null),
        isClientCaller: async (org: string | undefined, u: { roleId?: number | null } | null | undefined) => {
            const id = org ? world.clientRole.get(org) ?? null : null;
            return !u || id === null || u.roleId === id;
        },
        getOrgFeatures: async () => (world.featuresFail ? null : world.features),
        isGovernmentEnabled: async () => false,
    };
}

/** lib/db/notifications: notify() writes one row per live recipient of the org; resolveNotifications() closes a subject's open actions. */
export function noticeMocks() {
    let nextId = 1;
    return {
        notify: async (input: { organizationId: string; to: { users?: number[] }; kind: string; category: string; type: string; source?: string; sourceId?: string; title: string; body?: string; link?: string | null }) => {
            if (!input.to.users) throw new Error('supportDb: the stand-in notify() takes { users } only');
            world.noticeCalls.push({ organizationId: input.organizationId, type: input.type, users: input.to.users.length });
            const live = input.to.users.filter((id) => world.tables.users.some((u) => u.organization_id === input.organizationId && u.id === id && !u.deleted_at));
            const ids: number[] = [];
            for (const user_id of live) {
                const id = nextId++;
                ids.push(id);
                world.notes.push({
                    id, organization_id: input.organizationId, user_id, kind: input.kind, category: input.category, type: input.type,
                    source: input.source ?? null, source_id: input.sourceId ?? null, title: input.title, body: input.body ?? null,
                    link: input.link ?? null, resolved_at: null, resolved_by: null,
                });
            }
            return { recipientIds: live, notificationIds: ids };
        },
        resolveNotifications: async (input: { organizationId: string; source: string; sourceId?: string; resolvedBy: { by: string; userId?: number; reason?: string }; scope: string }) => {
            if (input.scope !== 'group' || !input.sourceId) throw new Error('supportDb: the stand-in resolve takes a group subject');
            let n = 0;
            for (const row of world.notes) {
                if (row.organization_id === input.organizationId && row.source === input.source && row.source_id === input.sourceId && row.kind === 'action' && row.resolved_at === null) {
                    row.resolved_at = new Date().toISOString();
                    row.resolved_by = input.resolvedBy.by === 'user' ? `user:${input.resolvedBy.userId}` : `system:${input.resolvedBy.reason}`;
                    n++;
                }
            }
            return n;
        },
    };
}

/** lib/db/permissionHolders: the org's holders less the Client role id (unless a drifted read is asked for) and the excluded. */
export function holderMocks() {
    return {
        usersHoldingPermission: async (org: string, permission: string, opts: { excludeClients?: boolean; excludeUserIds?: readonly number[] } = {}) => {
            if (permission !== 'support:triage') throw new Error(`supportDb: holders of ${permission}`);
            const client = world.clientRole.get(org) ?? null;
            const skipClients = opts.excludeClients !== false && !world.holdersIgnoreClients;
            const ids = (world.holders.get(org) ?? []).filter((id) => {
                const u = world.tables.users.find((x) => x.organization_id === org && x.id === id);
                if (!u || u.deleted_at) return false;
                return !(skipClients && u.role_id === client);
            }).filter((id) => !(opts.excludeUserIds ?? []).includes(id));
            return { ids, saturated: false };
        },
    };
}

/** The open owed rows of a report, by recipient. */
export const owedOpen = (reportId: string) => world.notes.filter((n) => n.type === 'support_report_owed' && n.source_id === reportId && n.resolved_at === null).map((n) => n.user_id).sort((a, b) => a - b);

export const reports = () => world.tables.support_reports;
export const events = () => world.tables.support_report_events;
