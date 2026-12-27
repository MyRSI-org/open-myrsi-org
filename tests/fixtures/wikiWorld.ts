// A PostgREST-shaped fake of the Supabase service client for the Wiki's reads (lib/db/wiki.ts, wikiLinks.ts,
// wikiClassify.ts, intelSubjects.ts subjectsReadableBy). It EVALUATES each query over the world's rows, so a test asserts
// what the database would answer, and records every request so a test can assert what was read and what was NOT.
//
//   - SELECT: the column list is parsed (embeds nested). A plain column the table does not have resolves 42703 (the
//     lists are lib/db/exportColumns.ts's, kept equal to the schema, plus EXTRA_COLUMNS below); a wildcard resolves an
//     error. Embeds follow RELATIONS (to-many link tables, to-one rows); an alias names the embed.
//   - EMBEDDED FILTERS: `.not('<alias>.marker_id', 'in', '(…)')` filters only that alias's rows; `.is('<alias>', null)`
//     keeps a parent row only when that filtered embed is EMPTY (PostgREST's anti-join, lib/db/markerGate.ts).
//     `.eq/.neq/.is('<alias>.<col>', …)` on a TO-ONE embed selected `!inner` keeps a parent row only when its embedded row
//     exists and passes (PostgREST's inner embed); on an embed not selected `!inner` it resolves an error (unmodelled).
//   - `.or()` strings are parsed and evaluated: eq, neq, lt, lte, gt, gte, is.null, not.is.null, in.(…), not.in.(…),
//     nested and(…) / or(…). An unknown operator resolves an error.
//   - ilike with % (and the backslash escapes), order (several), limit, range, head counts, maybeSingle; every response
//     cut at `maxRows` (1,000), PostgREST's max-rows.
//   - WRITES: update, insert, upsert (onConflict) and delete over the rows; `failOn(table, verb)`.
//   - rpc('wiki_write_page'); `beforeRpc` runs first, so a test can move the page between the check and the write.
//     rpc('intel_index_page'); its rows only (intelIndexPageModel below). rpc('wiki_wanted'); 034's Wanted, modelled
//     step for step (wikiWantedModel below); rpc('wiki_search') and rpc('wiki_writers');
//     tests/fixtures/wikiSearchModel.ts. rpc('wiki_write_text_source'); 052's one write of a plain-text source's text
//     and rows, all or nothing (tests/fixtures/wikiWriteTextSource.ts). Any other function answers PGRST202.
//   - A filter on a TO-MANY embed's column (`.eq('<alias>.<col>', ...)`) filters that embed's rows, and a to-many embed
//     selected `!inner` keeps a parent only when its filtered rows are not empty (PostgREST's inner embed, counts
//     included); a write followed by `.select(cols)` answers the rows it wrote (RETURNING); a logic-tree value may be
//     double-quoted (an instant); a write to wiki_page_marks keeps the pages' two counts (034's trigger).
import { EXPORT_COLUMNS } from '../../lib/db/exportColumns';
import { wikiWritePageModel } from './wikiWritePage';
import { wikiWriteTextSourceModel } from './wikiWriteTextSource';
import { wikiSearchModel, wikiWritersModel } from './wikiSearchModel';

export type Row = Record<string, unknown>;
export interface PgError { code: string; message: string }
export interface Req {
    table: string;
    select: string;
    head: boolean;
    calls: Array<[string, ...unknown[]]>;
    returned: number;
}
export interface World {
    tables: Record<string, Row[]>;
    requests: Req[];
    maxRows: number;
    failOn: (table: string, verb?: 'select' | 'update' | 'insert' | 'upsert' | 'delete') => PgError | null;
    reads(table?: string): Req[];
    /** Every rpc call, in order. */
    rpcs: Array<{ fn: string; args: Record<string, unknown> }>;
    /** Runs before an rpc is evaluated (a reclassification between the check and the write). */
    beforeRpc: ((fn: string, args: Record<string, unknown>) => void) | null;
    /** The model's clock: each write a second later. */
    tick: number;
}

/** Tables the export map does not carry (platform and server-only ones), with their columns. */
const EXTRA_COLUMNS: Record<string, string> = {
    wiki_page_marks: 'organization_id, page_id, user_id, kind, reason, note, created_at',
    organizations: 'id, name, slug, features, owner_id',
    intel_source_tiers: 'id, organization_id, partner_organization_id, feed_id, tier',
    platform_ships: 'id, name, manufacturer, role, career, size, crew_min, crew_max, cargo_capacity, image_url',
    // The three private tables (034), never exported.
    wiki_path_progress: 'organization_id, user_id, path_page_id, step_page_id, completed_at',
    wiki_page_drafts: 'id, organization_id, user_id, page_id, parent_page_id, title, template, content, base_updated_at, seen_level, seen_caveats, saved_at',
    wiki_page_edit_claims: 'organization_id, page_id, user_id, heartbeat_at',
    // The pair, the term and its page scope (035), cross-org and never exported.
    org_alliances: 'id, org_a_id, org_b_id, type, status, initiated_by, sent_by_user_id, message, nudged_at, expires_at, closed_at, closed_reason, decline_line, org_a_api_key_id, org_b_api_key_id, org_a_feed_id, org_b_feed_id, created_at, updated_at',
    alliance_terms: 'id, organization_id, alliance_id, partner_org_id, kind, body, ceiling, state, inherited, proposed_by, proposed_at, decided_at, dropped_by_org, dropped_at',
    alliance_term_pages: 'organization_id, term_id, page_id, created_at',
};
/** A column's database default on insert (034's gen_random_uuid(), as a counter so two worlds mint alike). */
const minted = new WeakMap<World, number>();
const INSERT_DEFAULTS: Record<string, (world: World) => Row> = {
    wiki_page_drafts: (world) => {
        const n = (minted.get(world) ?? 0) + 1;
        minted.set(world, n);
        return { id: `dd000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}` };
    },
    // An identity on insert (a lesson's id, a link row's id), past any seeded row's.
    academy_lessons: (world) => ({ id: Math.max(5000, ...(world.tables.academy_lessons ?? []).map((r) => Number(r.id) || 0)) + 1 }),
    wiki_page_links: (world) => ({ id: Math.max(5000, ...(world.tables.wiki_page_links ?? []).map((r) => Number(r.id) || 0)) + 1 }),
};

/** relation name (as embedded from `table`) -> how its rows are found. */
type Rel = { table: string; many: true; fk: string } | { table: string; many: false; local: string };
const RELATIONS: Record<string, Record<string, Rel>> = {
    wiki_pages: {
        wiki_page_limiting_markers: { table: 'wiki_page_limiting_markers', many: true, fk: 'page_id' },
        // A page's own link rows (the org pair key onto wiki_pages), Linked from's inner embed.
        wiki_page_links: { table: 'wiki_page_links', many: true, fk: 'from_page_id' },
    },
    wiki_page_limiting_markers: { security_limiting_markers: { table: 'security_limiting_markers', many: false, local: 'marker_id' } },
    operations: { operation_limiting_markers: { table: 'operation_limiting_markers', many: true, fk: 'operation_id' } },
    intel_reports: { intel_report_limiting_markers: { table: 'intel_report_limiting_markers', many: true, fk: 'report_id' } },
    warrants: { warrant_limiting_markers: { table: 'warrant_limiting_markers', many: true, fk: 'warrant_id' } },
    user_ships: {
        platform_ships: { table: 'platform_ships', many: false, local: 'ship_id' },
        users: { table: 'users', many: false, local: 'user_id' },
    },
    // Security stage 1: a child row with no organization_id read through its parent's org (an inner embed).
    user_commendations: { users: { table: 'users', many: false, local: 'user_id' } },
    unit_posts: { units: { table: 'units', many: false, local: 'unit_id' } },
    // A seat read with its office (removePositionHolder's lookup).
    government_position_holders: { government_positions: { table: 'government_positions', many: false, local: 'position_id' } },
};

const columnsOf = (table: string): Set<string> | null => {
    const list = EXPORT_COLUMNS[table] ?? EXTRA_COLUMNS[table];
    return list ? new Set(list.split(',').map((c) => c.trim())) : null;
};

/** Split on commas at depth 0 (parentheses). */
function splitTop(s: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let cur = '';
    for (const ch of s) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
        cur += ch;
    }
    if (cur.trim() !== '') out.push(cur);
    return out.map((x) => x.trim()).filter(Boolean);
}

interface SelItem { kind: 'col'; name: string; alias: string }
interface SelEmbed { kind: 'embed'; rel: string; alias: string; items: Sel[] }
type Sel = SelItem | SelEmbed;

function parseSelect(s: string): Sel[] {
    return splitTop(s.replace(/\s+/g, ' ')).map((part) => {
        const open = part.indexOf('(');
        if (open === -1) {
            const [a, b] = part.includes(':') ? part.split(':').map((x) => x.trim()) : [part, part];
            return { kind: 'col', name: b, alias: a } as SelItem;
        }
        const head = part.slice(0, open).trim();
        const inner = part.slice(open + 1, part.lastIndexOf(')'));
        const [alias, relRaw] = head.includes(':') ? head.split(':').map((x) => x.trim()) : [head.split('!')[0], head];
        const rel = relRaw.split('!')[0].trim();
        return { kind: 'embed', rel, alias: alias.split('!')[0].trim(), items: parseSelect(inner) } as SelEmbed;
    });
}

const isNullish = (v: unknown) => v === null || v === undefined;
const cmp = (a: unknown, b: unknown): number => {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    if (typeof a === 'number' && typeof b === 'string' && b !== '' && !Number.isNaN(Number(b))) return a - Number(b);
    const x = String(a);
    const y = String(b);
    return x < y ? -1 : x > y ? 1 : 0;
};
const eqv = (v: unknown, val: unknown): boolean => !isNullish(v) && String(v) === String(val);
const listOf = (raw: string): string[] => raw.replace(/^\(/, '').replace(/\)$/, '').split(',').map((x) => x.trim().replace(/^"(.*)"$/, '$1')).filter((x) => x !== '');

/** One `.or()` term (or a nested and/or) evaluated on a row. */
function evalTerm(row: Row, term: string): boolean {
    const t = term.trim();
    if (t.startsWith('and(') && t.endsWith(')')) return splitTop(t.slice(4, -1)).every((x) => evalTerm(row, x));
    if (t.startsWith('or(') && t.endsWith(')')) return splitTop(t.slice(3, -1)).some((x) => evalTerm(row, x));
    const dot = t.indexOf('.');
    const col = t.slice(0, dot);
    const rest = t.slice(dot + 1);
    const v = row[col];
    if (rest === 'is.null') return isNullish(v);
    if (rest === 'not.is.null') return !isNullish(v);
    const m = /^(not\.)?(eq|neq|lt|lte|gt|gte|in|ilike|imatch)\.(.*)$/.exec(rest);
    if (!m) throw new Error(`wikiWorld: unmodelled or() term ${t}`);
    const [, not, op, rawVal] = m;
    const val = op === 'in' ? rawVal : rawVal.replace(/^"(.*)"$/, '$1');
    let r: boolean;
    switch (op) {
        // A quoted ILIKE value (quoteFilterValue) unescapes its quote and backslash before the pattern is read.
        case 'ilike': r = !isNullish(v) && likeRe(/^".*"$/.test(rawVal) ? val.replace(/\\([\\"])/g, '$1') : val).test(String(v)); break;
        case 'imatch': r = !isNullish(v) && new RegExp(val.replace(/\\([\\"])/g, '$1'), 'i').test(String(v)); break;
        case 'eq': r = eqv(v, val); break;
        case 'neq': r = !isNullish(v) && !eqv(v, val); break;
        case 'lt': r = !isNullish(v) && cmp(v, val) < 0; break;
        case 'lte': r = !isNullish(v) && cmp(v, val) <= 0; break;
        case 'gt': r = !isNullish(v) && cmp(v, val) > 0; break;
        case 'gte': r = !isNullish(v) && cmp(v, val) >= 0; break;
        default: r = !isNullish(v) && listOf(val).includes(String(v));
    }
    if (not) return isNullish(v) ? false : !r;
    return r;
}

const likeRe = (pattern: string): RegExp => {
    let re = '';
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i];
        if (c === '\\' && i + 1 < pattern.length) { re += pattern[i + 1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); i++; continue; }
        if (c === '%' || c === '*') re += '.*';
        else if (c === '_') re += '.';
        else re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${re}$`, 'is');
};

/**
 * A wiki page deleted directly: 034's BEFORE DELETE trigger (private.wiki_pages_before_delete, depth 1) turns the inbound
 * page links red under the last title (level 0, no caveat) or removed (no label, no id); then the page's own rows cascade.
 * This is its model for the save-path tests.
 */
function deletePageModel(world: World, page: Row): void {
    const t = world.tables;
    const open = Number(page.classification_level ?? 0) <= 0 && !(t.wiki_page_limiting_markers ?? []).some((m) => m.page_id === page.id);
    const label = typeof page.title === 'string' && page.title ? Array.from(page.title).slice(0, 200).join('') : null;
    for (const l of t.wiki_page_links ?? []) {
        if (l.organization_id !== page.organization_id || l.to_kind !== 'page' || l.to_id !== page.id || l.from_page_id === page.id) continue;
        Object.assign(l, open && label ? { to_id: null, label } : { to_id: null, label: null, removed: true });
    }
    t.wiki_page_links = (t.wiki_page_links ?? []).filter((l) => l.from_page_id !== page.id);
    for (const table of ['wiki_page_limiting_markers', 'wiki_page_sections', 'wiki_page_contributors', 'wiki_page_marks']) {
        if (t[table]) t[table] = t[table].filter((r) => r.page_id !== page.id);
    }
}

/**
 * intel_index_page (024/026), its rows only: the subjects of p_org whose handle holds p_q that the reader may open, on
 * Intelligence's listing rule as readListedSubjects reads it (the SQL is Intelligence's and proved there; this models what
 * the Wiki's picker reads of it), by id, at most p_limit.
 */
async function intelIndexPageModel(world: World, a: Record<string, unknown>) {
    const { readListedSubjects } = await import('../../lib/db/intel/reads/subject');
    const { readBlockedSources } = await import('../../lib/db/intel/reads/common');
    const org = String(a.p_org);
    const q = String(a.p_q ?? '').trim().toLowerCase();
    const subjects = (world.tables.intel_subjects ?? []).filter((s) => s.organization_id === org && String(s.handle_key ?? s.handle ?? '').toLowerCase().includes(q));
    const reader = {
        id: typeof a.p_viewer === 'number' ? a.p_viewer : null, level: Number(a.p_level) || 0, held: (a.p_markers ?? []) as number[],
        bypass: a.p_bypass === true, board: a.p_board === true,
    };
    const listed = await readListedSubjects(org, reader, await readBlockedSources(org), subjects.map((s) => String(s.id)));
    const rows = subjects.filter((s) => listed.has(String(s.id))).sort((x, y) => cmp(x.id, y.id)).slice(0, Number(a.p_limit) || 25)
        .map((s) => ({ id: s.id, kind: s.kind, handle: s.handle, word: null, confidence: null, clearsAll: false, records: 0, lastAt: null, openAdvisory: false, nextStepAt: null }));
    return { data: { rows, next: null, counts: {}, above: 0 }, error: null };
}

/** 034's wiki_page_marks_counts trigger: each page's helped and stale counts, from its marks. */
function countMarks(world: World): void {
    const marks = world.tables.wiki_page_marks ?? [];
    for (const p of world.tables.wiki_pages ?? []) {
        const mine = marks.filter((m) => m.page_id === p.id && m.organization_id === p.organization_id);
        p.helped_count = mine.filter((m) => m.kind === 'helped').length;
        p.stale_count = mine.filter((m) => m.kind === 'stale').length;
    }
}

/**
 * 034's public.wiki_wanted, step for step: the red rows of source pages the reader may read (private.wiki_page_readable:
 * the level within theirs, every caveat held), one per (words case-blind, source page) keeping the least words; grouped by
 * the words case-blind: the least words, the count of distinct sources and up to three of them (most recently updated
 * first, then id); keyset on (count desc, words); at most p_limit (1 to 50) + 1 rows.
 */
function wikiWantedModel(world: World, a: Record<string, unknown>): { data: unknown; error: PgError | null } {
    const org = String(a.p_org);
    const level = Math.max(Number(a.p_level ?? 0) || 0, 0);
    const held = (Array.isArray(a.p_held) ? a.p_held : []).filter((x) => x !== null && x !== undefined).map(Number);
    const caveats = world.tables.wiki_page_limiting_markers ?? [];
    const readable = (p: Row) => (Number(p.classification_level ?? 0) || 0) <= level && !caveats.some((m) => m.page_id === p.id && !held.includes(Number(m.marker_id)));
    const red = new Map<string, { k: string; words: string; from: string; updated: string }>();
    for (const l of world.tables.wiki_page_links ?? []) {
        if (l.organization_id !== org || l.from_kind !== 'page' || l.to_kind !== 'page' || !isNullish(l.to_id) || l.removed === true || isNullish(l.label)) continue;
        const p = (world.tables.wiki_pages ?? []).find((x) => x.id === l.from_page_id && x.organization_id === org);
        if (!p || !readable(p)) continue;
        const k = String(l.label).toLowerCase();
        const key = `${k}|${String(p.id)}`;
        const prev = red.get(key);
        if (!prev || String(l.label) < prev.words) red.set(key, { k, words: String(l.label), from: String(p.id), updated: String(p.updated_at) });
    }
    const groups = new Map<string, Array<{ words: string; from: string; updated: string }>>();
    for (const r of red.values()) groups.set(r.k, [...(groups.get(r.k) ?? []), r]);
    const afterCount = a.p_after_count === null || a.p_after_count === undefined ? null : Number(a.p_after_count);
    const afterLabel = String(a.p_after_label ?? '').toLowerCase();
    const newestFirst = (x: { updated: string; from: string }, y: { updated: string; from: string }) =>
        (x.updated < y.updated ? 1 : x.updated > y.updated ? -1 : x.from < y.from ? -1 : x.from > y.from ? 1 : 0);
    const rows = [...groups.entries()].map(([k, rs]) => ({ k, words: rs.map((r) => r.words).sort()[0], n: rs.length, ids: [...rs].sort(newestFirst).slice(0, 3).map((r) => r.from) }))
        .filter((g) => afterCount === null || g.n < afterCount || (g.n === afterCount && g.k > afterLabel))
        .sort((x, y) => y.n - x.n || (x.k < y.k ? -1 : x.k > y.k ? 1 : 0))
        .slice(0, Math.min(Math.max(Number(a.p_limit ?? 20) || 20, 1), 50) + 1);
    return { data: rows.map((g) => ({ label: g.words, page_count: g.n, source_ids: g.ids })), error: null };
}

export function makeWorld(seed: Record<string, Row[]> = {}): World {
    const world: World = {
        tables: Object.fromEntries(Object.entries(seed).map(([t, rows]) => [t, rows.map((r) => ({ ...r }))])),
        requests: [],
        maxRows: 1000,
        failOn: () => null,
        reads: (table) => world.requests.filter((r) => table === undefined || r.table === table),
        rpcs: [],
        beforeRpc: null,
        tick: 0,
    };
    return world;
}

/** The fake client: `supabase` for vi.mock('../lib/supabaseServer.js'). */
export function clientOf(world: World) {
    const relRows = (table: string, rel: string, row: Row): Row[] | Row | null => {
        const r = RELATIONS[table]?.[rel];
        if (!r) throw Object.assign(new Error(`wikiWorld: no relation ${table} -> ${rel}`), { code: 'PGRST200' });
        const rows = world.tables[r.table] ?? [];
        if (r.many) return rows.filter((x) => eqv(x[r.fk], row.id));
        return rows.find((x) => eqv(x.id, row[r.local])) ?? null;
    };
    const project = (table: string, row: Row, sel: Sel[], embedded: Map<string, Row[]> | null): Row => {
        const out: Row = {};
        const cols = columnsOf(table);
        for (const item of sel) {
            if (item.kind === 'col') {
                if (item.name === '*') throw Object.assign(new Error('wildcard'), { code: 'WILDCARD' });
                if (cols && !cols.has(item.name)) throw Object.assign(new Error(`column ${table}.${item.name} does not exist`), { code: '42703' });
                out[item.alias] = row[item.name] ?? null;
                continue;
            }
            const rel = RELATIONS[table]?.[item.rel];
            const target = rel?.table ?? item.rel;
            const pre = embedded?.get(item.alias);
            const got = pre ?? relRows(table, item.rel, row);
            if (Array.isArray(got)) out[item.alias] = got.map((x) => project(target, x, item.items, null));
            else out[item.alias] = got ? project(target, got, item.items, null) : null;
        }
        return out;
    };

    const builder = (table: string) => {
        const req: Req = { table, select: '', head: false, calls: [], returned: 0 };
        let count = false;
        const preds: Array<(row: Row, emb: Map<string, Row[]>) => boolean> = [];
        const embedFilters: Array<{ alias: string; keep: (r: Row) => boolean }> = [];
        /** Filters on a to-one embed's columns (`alias.col`): the embed must be selected `!inner`. */
        const oneFilters: Array<{ alias: string; test: (x: Row) => boolean }> = [];
        const onOne = (c: string, test: (v: unknown) => boolean): boolean => {
            if (!c.includes('.')) return false;
            const [alias, col] = c.split('.');
            oneFilters.push({ alias, test: (x) => test(x[col]) });
            return true;
        };
        const orders: Array<{ col: string; asc: boolean; nullsFirst: boolean }> = [];
        let limit: number | null = null;
        let range: [number, number] | null = null;
        let patch: Row | null = null;
        let verb: 'select' | 'update' | 'insert' | 'upsert' | 'delete' = 'select';
        let written: Row[] = [];
        let onConflict: string[] = [];

        const settle = (): { data: unknown; error: PgError | null; count?: number | null } => {
            world.requests.push(req);
            const failed = world.failOn(table, verb);
            if (failed) return { data: null, error: failed };
            const returning = (rows: Row[]): { data: unknown; error: PgError | null } => {
                if (!req.select) return { data: null, error: null };
                try { return { data: rows.map((row) => project(table, row, parseSelect(req.select), null)), error: null }; } catch (e) {
                    return { data: null, error: { code: (e as { code?: string }).code ?? 'PGRST000', message: (e as Error).message } };
                }
            };
            if (verb === 'update' && patch !== null) {
                const hit = (world.tables[table] ?? []).filter((row) => preds.every((pr) => pr(row, new Map())));
                for (const row of hit) Object.assign(row, patch);
                if (table === 'wiki_page_marks') countMarks(world);
                return returning(hit);
            }
            if (verb === 'delete') {
                const rows = world.tables[table] ?? [];
                const gone = rows.filter((row) => preds.every((pr) => pr(row, new Map())));
                world.tables[table] = rows.filter((row) => !gone.includes(row));
                if (table === 'wiki_pages') for (const p of gone) deletePageModel(world, p);
                if (table === 'wiki_page_marks') countMarks(world);
                return returning(gone);
            }
            if (verb === 'insert' || verb === 'upsert') {
                const rows = (world.tables[table] ??= []);
                const out: Row[] = [];
                for (const w of written) {
                    const same = verb === 'upsert' ? rows.find((r) => onConflict.every((c) => eqv(r[c], w[c]))) : undefined;
                    if (same) Object.assign(same, w);
                    else rows.push({ ...(INSERT_DEFAULTS[table]?.(world) ?? {}), ...w });
                    out.push(same ?? rows[rows.length - 1]);
                }
                if (table === 'wiki_page_marks') countMarks(world);
                return returning(out);
            }
            let sel: Sel[];
            try { sel = parseSelect(req.select); } catch { return { data: null, error: { code: 'PGRST100', message: 'bad select' } }; }
            const embedAliases = new Set(sel.filter((s): s is SelEmbed => s.kind === 'embed').map((s) => s.alias));
            for (const f of embedFilters) {
                if (!embedAliases.has(f.alias)) return { data: null, error: { code: 'PGRST108', message: `${f.alias} is not an embedded resource` } };
            }
            const oneRel = new Map<string, string>();
            const innerOf = (alias: string) => new RegExp(`(^|[\\s,])${alias}:[^(,]*!inner\\s*\\(`).test(req.select);
            // A filter on a to-many embed's column filters that embed's rows.
            const manyFilters = oneFilters.filter((f) => {
                const s = sel.find((x): x is SelEmbed => x.kind === 'embed' && x.alias === f.alias);
                return !!s && RELATIONS[table]?.[s.rel]?.many === true;
            });
            const innerMany = sel.filter((x): x is SelEmbed => x.kind === 'embed' && RELATIONS[table]?.[x.rel]?.many === true && innerOf(x.alias)).map((x) => x.alias);
            for (const f of oneFilters) {
                if (manyFilters.includes(f)) continue;
                const s = sel.find((x): x is SelEmbed => x.kind === 'embed' && x.alias === f.alias);
                const inner = new RegExp(`(^|[\\s,])${f.alias}:[^(,]*!inner\\s*\\(`).test(req.select);
                if (!s || RELATIONS[table]?.[s.rel]?.many !== false || !inner) {
                    return { data: null, error: { code: 'PGRST108', message: `wikiWorld: a filter on ${f.alias} needs a to-one embed selected !inner` } };
                }
                oneRel.set(f.alias, s.rel);
            }
            const oneOk = (row: Row): boolean => oneFilters.every((f) => {
                if (manyFilters.includes(f)) return true;
                const got = relRows(table, oneRel.get(f.alias)!, row);
                return !!got && !Array.isArray(got) && f.test(got);
            });
            const all = world.tables[table] ?? [];
            const matched: Array<{ row: Row; emb: Map<string, Row[]> }> = [];
            try {
                for (const row of all) {
                    const emb = new Map<string, Row[]>();
                    for (const s of sel) {
                        if (s.kind !== 'embed') continue;
                        const got = relRows(table, s.rel, row);
                        if (Array.isArray(got)) {
                            emb.set(s.alias, got.filter((x) => embedFilters.every((f) => f.alias !== s.alias || f.keep(x))
                                && manyFilters.every((f) => f.alias !== s.alias || f.test(x))));
                        }
                    }
                    if (innerMany.some((al) => (emb.get(al) ?? []).length === 0)) continue;
                    if (preds.every((p) => p(row, emb)) && oneOk(row)) matched.push({ row, emb });
                }
            } catch (e) {
                return { data: null, error: { code: (e as { code?: string }).code ?? 'PGRST000', message: (e as Error).message } };
            }
            if (req.head) { req.returned = 0; return { data: null, error: null, count: matched.length }; }
            const sorted = [...matched].sort((a, b) => {
                for (const { col, asc, nullsFirst } of orders) {
                    const x = a.row[col]; const y = b.row[col];
                    if (isNullish(x) && isNullish(y)) continue;
                    if (isNullish(x)) return nullsFirst ? -1 : 1;
                    if (isNullish(y)) return nullsFirst ? 1 : -1;
                    const c = cmp(x, y);
                    if (c !== 0) return asc ? c : -c;
                }
                return cmp(a.row.id, b.row.id);
            });
            let page = sorted;
            if (range) page = page.slice(range[0], range[1] + 1);
            if (limit !== null) page = page.slice(0, limit);
            page = page.slice(0, world.maxRows);
            try {
                const data = page.map(({ row, emb }) => project(table, row, sel, emb));
                req.returned = data.length;
                return { data, error: null, count: count ? matched.length : null };
            } catch (e) {
                return { data: null, error: { code: (e as { code?: string }).code ?? 'PGRST000', message: (e as Error).message } };
            }
        };

        const b: Record<string, unknown> = {
            update: (p: Row) => { req.calls.push(['update', p]); verb = 'update'; patch = { ...p }; return b; },
            insert: (r: Row | Row[]) => { req.calls.push(['insert', r]); verb = 'insert'; written = (Array.isArray(r) ? r : [r]).map((x) => ({ ...x })); return b; },
            upsert: (r: Row | Row[], o?: { onConflict?: string }) => {
                req.calls.push(['upsert', r, o]); verb = 'upsert'; written = (Array.isArray(r) ? r : [r]).map((x) => ({ ...x }));
                onConflict = (o?.onConflict ?? 'id').split(',').map((c) => c.trim()); return b;
            },
            delete: () => { req.calls.push(['delete']); verb = 'delete'; return b; },
            select: (cols: string, o?: { count?: string; head?: boolean }) => { req.select = cols; req.head = o?.head === true; count = o?.count === 'exact'; return b; },
            eq: (c: string, v: unknown) => { req.calls.push(['eq', c, v]); if (!onOne(c, (x) => eqv(x, v))) preds.push((r) => eqv(r[c], v)); return b; },
            neq: (c: string, v: unknown) => {
                req.calls.push(['neq', c, v]);
                if (!onOne(c, (x) => !isNullish(x) && !eqv(x, v))) preds.push((r) => !isNullish(r[c]) && !eqv(r[c], v));
                return b;
            },
            gt: (c: string, v: unknown) => { req.calls.push(['gt', c, v]); preds.push((r) => !isNullish(r[c]) && cmp(r[c], v) > 0); return b; },
            gte: (c: string, v: unknown) => { req.calls.push(['gte', c, v]); preds.push((r) => !isNullish(r[c]) && cmp(r[c], v) >= 0); return b; },
            lt: (c: string, v: unknown) => { req.calls.push(['lt', c, v]); preds.push((r) => !isNullish(r[c]) && cmp(r[c], v) < 0); return b; },
            lte: (c: string, v: unknown) => { req.calls.push(['lte', c, v]); preds.push((r) => !isNullish(r[c]) && cmp(r[c], v) <= 0); return b; },
            in: (c: string, vs: readonly unknown[]) => {
                req.calls.push(['in', c, vs]);
                // `.in('<alias>.<col>', …)` filters that embed's rows (the outsider rule's anti-join, wikiLinks.ts).
                const held = vs.map(String);
                if (!onOne(c, (x) => !isNullish(x) && held.includes(String(x)))) preds.push((r) => !isNullish(r[c]) && held.includes(String(r[c])));
                return b;
            },
            ilike: (c: string, p: string) => { req.calls.push(['ilike', c, p]); const re = likeRe(p); preds.push((r) => !isNullish(r[c]) && re.test(String(r[c]))); return b; },
            is: (c: string, v: unknown) => {
                req.calls.push(['is', c, v]);
                if (onOne(c, (x) => (v === null ? isNullish(x) : x === v))) return b;
                if (!c.includes('.') && v === null && (c === 'unheld' || /^[a-z_]+$/.test(c))) {
                    preds.push((r, emb) => (emb.has(c) ? (emb.get(c) ?? []).length === 0 : isNullish(r[c])));
                } else preds.push((r) => (v === null ? isNullish(r[c]) : r[c] === v));
                return b;
            },
            not: (c: string, op: string, v: unknown) => {
                req.calls.push(['not', c, op, v]);
                if (c.includes('.')) {
                    const [alias, col] = c.split('.');
                    if (op !== 'in') throw new Error(`wikiWorld: unmodelled embedded not ${op}`);
                    const held = listOf(String(v));
                    embedFilters.push({ alias, keep: (x) => !held.includes(String(x[col])) });
                    return b;
                }
                if (op === 'is' && v === null) preds.push((r, emb) => (emb.has(c) ? (emb.get(c) ?? []).length > 0 : !isNullish(r[c])));
                else if (op === 'in') { const l = listOf(String(v)); preds.push((r) => !isNullish(r[c]) && !l.includes(String(r[c]))); }
                else throw new Error(`wikiWorld: unmodelled not(${c}, ${op})`);
                return b;
            },
            or: (expr: string) => { req.calls.push(['or', expr]); preds.push((r) => splitTop(expr).some((t) => evalTerm(r, t))); return b; },
            order: (c: string, o?: { ascending?: boolean; nullsFirst?: boolean }) => {
                req.calls.push(['order', c]);
                // Postgres: NULLS LAST ascending, NULLS FIRST descending, unless told.
                orders.push({ col: c, asc: o?.ascending ?? true, nullsFirst: o?.nullsFirst ?? !(o?.ascending ?? true) });
                return b;
            },
            limit: (n: number) => { req.calls.push(['limit', n]); limit = n; return b; },
            range: (f: number, t: number) => { range = [f, t]; return b; },
            maybeSingle: () => {
                const s = settle();
                if (s.error) return Promise.resolve({ data: null, error: s.error });
                const d = s.data as Row[];
                if (d.length > 1) return Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'more than one row' } });
                return Promise.resolve({ data: d[0] ?? null, error: null });
            },
            single: () => {
                const s = settle();
                if (s.error) return Promise.resolve({ data: null, error: s.error });
                const d = s.data as Row[];
                if (d.length !== 1) return Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'not one row' } });
                return Promise.resolve({ data: d[0], error: null });
            },
            then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(settle()).then(res, rej),
        };
        return b;
    };
    return {
        from: (table: string) => builder(table),
        rpc: (fn: string, args: Record<string, unknown> = {}) => {
            world.rpcs.push({ fn, args });
            world.beforeRpc?.(fn, args);
            // A function made to fail (`failOn('rpc:<name>')`).
            const failed = world.failOn(`rpc:${fn}`);
            if (failed) return Promise.resolve({ data: null, error: failed });
            if (fn === 'wiki_write_page') return Promise.resolve(wikiWritePageModel(world, args));
            if (fn === 'wiki_write_text_source') return Promise.resolve(wikiWriteTextSourceModel(world, args));
            if (fn === 'intel_index_page') return intelIndexPageModel(world, args);
            if (fn === 'wiki_wanted') return Promise.resolve(wikiWantedModel(world, args));
            if (fn === 'wiki_search') return Promise.resolve(wikiSearchModel(world.tables, args));
            if (fn === 'wiki_writers') return Promise.resolve(wikiWritersModel(world.tables, args));
            return Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'no rpc in wikiWorld' } });
        },
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => {},
    };
}
