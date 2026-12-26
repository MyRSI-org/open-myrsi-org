// It replaces `lib/supabaseServer.js`, so the REAL lib/db/fleet*.ts modules, lib/db/sweeps/fleet.ts, the uplift steps
// and the real broadcastToOrg (whose emits land in `emits`) run against it.
//
// It models what that code relies on, and refuses what Postgres / PostgREST would:
//   - a column selected, filtered, ordered, inserted or updated that is not the table's → 42703; an unknown table → 42P01;
//   - Every user_ships / fleet_berths / fleet_hull_events / fleet_bookings CHECK → 23514; the berth's composite key (a
//     berth of the hull's own org) → 23503; one berth name per site whatever its case → 23505; 008's EXCLUDE (two HELD
//     bookings of one hull whose half-open windows overlap) → 23P01, on insert AND update.
//   - the deletes' foreign keys: a hull delete nulls its bookings' hull (an open one refuses, 23514 — has_hull_v2) and
//     takes its history and its group placements with it; a berth delete clears its hulls' berth_id (SET NULL (berth_id));
//   - the user_ships updated_at trigger (every update moves it), so a compare-and-set on it is real;
//   - a statement is atomic: a multi-row write lands whole or not at all;
//   - selects: plain columns and to-one embeds `alias:table!fkey(cols)` / `alias:table(cols)`; an `!inner` one drops a row it
//     finds nothing for, and `alias.col` filters (and an or() with referencedTable) narrow what it finds;
//   - eq / neq / in / is / gt / gte / lt / lte / or(…, with `and(…)` and `not.is.null`) / order / limit / range /
//     maybeSingle / single / `{ count: 'exact', head: true }`;
//   - max-rows: every row-returning read is cut at `maxRows` (1,000) with no error;
//   - an injected failure per (table, verb) via `failNext`, whose message must never reach a caller.

import { jsonPathOf, jsonPathValue } from '../helpers/fakePostgrest';
import { asSent, routeRealtimeSignals } from '../helpers/realtimeCapture';

export type Row = Record<string, unknown>;
export type Verb = 'select' | 'insert' | 'update' | 'delete';
export interface Call { table: string; verb: Verb; columns: string | null; filters: Array<[string, string, unknown]>; patch: Row | null; head: boolean }
export interface Emit { channel: string; event: string; payload: Record<string, unknown> }
export interface DbError { code: string; message: string }

export const DB_SECRET_TEXT = 'relation internal_fleet_table violates <<DB-TEXT>>';

const PLATFORM_SHIP_COLS = ['id', 'external_uuid', 'external_api_id', 'name', 'manufacturer', 'manufacturer_code', 'role', 'career', 'size',
    'crew_min', 'crew_max', 'cargo_capacity', 'length', 'beam', 'height', 'mass', 'scm_speed', 'max_speed', 'health', 'shield_hp', 'image_url',
    'wiki_url', 'pledge_url', 'msrp', 'description', 'production_status'];

const COLUMNS: Record<string, ReadonlySet<string>> = {
    organizations: new Set(['id', 'features', 'suspended_at', 'subscription_status', 'member_count', 'over_cap_grace_until', 'pricing_tier']),
    pricing_tiers: new Set(['tier_name', 'max_members', 'is_active']),
    roles: new Set(['id', 'organization_id', 'name', 'is_system']),
    users: new Set(['id', 'organization_id', 'name', 'avatar_url', 'role_id', 'deleted_at', 'rsi_handle', 'departed_at']),
    platform_ships: new Set(PLATFORM_SHIP_COLS),
    platform_locations: new Set(['id', 'name', 'path', 'is_internal', 'is_hidden']),
    user_ships: new Set(['id', 'organization_id', 'user_id', 'ship_id', 'custom_name', 'loadout_notes', 'status', 'is_primary', 'created_at', 'updated_at',
        'claim_level', 'condition', 'berth_id', 'cover_until', 'cover_lti', 'cover_told', 'org_owned', 'lent_out', 'in_storage', 'archived_at', 'archived_by', 'archive_reason',
        // 039: the insurance claim.
        'insurance_opened_at', 'insurance_due_at']),
    fleet_berths: new Set(['id', 'organization_id', 'platform_location_id', 'name', 'max_size', 'capacity', 'storage_only', 'sort_order', 'created_by', 'created_at', 'updated_at']),
    fleet_hull_events: new Set(['id', 'organization_id', 'user_ship_id', 'kind', 'from_label', 'to_label', 'actor_id', 'operation_id', 'created_at']),
    fleet_bookings: new Set(['id', 'organization_id', 'user_ship_id', 'holder_kind', 'holder_id', 'starts_at', 'ends_at', 'state', 'ended_at', 'ended_reason',
        'ended_by', 'created_by', 'created_at', 'requested_until', 'approved_at', 'approved_by']),
    fleet_groups: new Set(['id', 'organization_id', 'name', 'type', 'parent_id', 'commander_id', 'description', 'icon', 'sort_order', 'updated_at', 'created_at']),
    fleet_group_ships: new Set(['id', 'fleet_group_id', 'user_ship_id', 'sort_order', 'assigned_at']),
    // active_start_time (go-live) and closed_hulls (the close's record, 041's guard writes it; a test sets it as the guard would).
    operations: new Set(['id', 'organization_id', 'name', 'status', 'owner_id', 'clearance_level', 'is_special', 'type', 'scheduled_start', 'scheduled_end', 'active_start_time', 'closed_hulls']),
    operation_limiting_markers: new Set(['operation_id', 'marker_id']),
    operation_ship_slots: new Set(['id', 'operation_id', 'parent_slot_id', 'ship_id', 'fleet_booking_id', 'updated_at']),
    notifications: new Set(['id', 'organization_id', 'user_id', 'type', 'title', 'body', 'link', 'metadata', 'kind', 'category', 'source',
        'source_id', 'voice', 'resolved_at', 'resolved_by', 'created_at', 'read']),
    sweep_actions: new Set(['id', 'organization_id', 'job', 'subject', 'record_id', 'outcome', 'count', 'created_at']),
    // 039: loans and repairs; the suspension register and the org settings the loan writers read.
    fleet_loans: new Set(['id', 'organization_id', 'user_ship_id', 'source', 'borrower_user_id', 'borrower_org_id', 'borrower_guest_user_id', 'borrower_label',
        'alliance_term_id', 'issued_by', 'issued_at', 'due_at', 'condition_out', 'handover_note', 'extended_count', 'nudged_at', 'nudge_count', 'overdue_told',
        'returned_at', 'returned_by', 'return_outcome', 'condition_back', 'created_at']),
    fleet_repairs: new Set(['id', 'organization_id', 'user_ship_id', 'loan_id', 'operation_id', 'raised_by', 'raised_at', 'report', 'names_user_id', 'state',
        'assignee_user_id', 'assigned_by', 'assigned_at', 'fault', 'estimate', 'cost', 'ready_by', 'account_id', 'parts_request_id', 'closed_at', 'closed_by',
        'charge_posted_at', 'version']),
    member_suspensions: new Set(['id', 'organization_id', 'user_id', 'privilege', 'starts_at', 'ends_at', 'lifted_at']),
    settings: new Set(['organization_id', 'key', 'value']),
    // 039: the diagrams.
    fleet_diagrams: new Set(['id', 'organization_id', 'name', 'kind', 'is_template', 'from_template', 'operation_id', 'created_by', 'updated_by', 'archived_by',
        'created_at', 'updated_at', 'archived_at', 'unachievable_told_at']),
    fleet_diagram_elements: new Set(['id', 'organization_id', 'diagram_id', 'name', 'purpose', 'col', 'row', 'cols', 'rows', 'sort_order', 'fleet_group_id']),
    fleet_diagram_nodes: new Set(['id', 'organization_id', 'diagram_id', 'element_id', 'user_ship_id', 'want_capability', 'want_size', 'col', 'row', 'sort_order']),
    fleet_diagram_editors: new Set(['organization_id', 'diagram_id', 'user_id', 'seen_at']),
    // The eras list's columns (lib/db/eras.ts ERA_LIST_COLS), read beside open claims.
    org_eras: new Set(['id', 'organization_id', 'number', 'name', 'started_at', 'reversed_at']),
};

/** To-one relationships an embed may name: `${from}.${target}` (or `${from}.${target}!${fk}`) → the local key column. */
const RELS: Record<string, string> = {
    'user_ships.platform_ships': 'ship_id',
    'user_ships.platform_ships!user_ships_ship_id_fkey': 'ship_id',
    'user_ships.users!user_ships_user_id_fkey': 'user_id',
    'user_ships.users!user_ships_archived_by_fkey': 'archived_by',
    'fleet_bookings.user_ships!fleet_bookings_user_ship_id_fkey': 'user_ship_id',
    'fleet_groups.users!fleet_groups_commander_id_fkey': 'commander_id',
    'fleet_berths.platform_locations!fleet_berths_platform_location_id_fkey': 'platform_location_id',
};

const UUID_COLS = new Set(['organization_id', 'fleet_bookings.id', 'operations.id', 'operation_limiting_markers.operation_id', 'fleet_hull_events.operation_id',
    'fleet_loans.id', 'fleet_repairs.id', 'fleet_repairs.loan_id',
    'fleet_diagrams.id', 'fleet_diagrams.operation_id', 'fleet_diagram_elements.id', 'fleet_diagram_nodes.id', 'diagram_id', 'element_id']);
const TIME_COLS = new Set(['created_at', 'updated_at', 'starts_at', 'ends_at', 'requested_until', 'ended_at', 'archived_at', 'approved_at', 'deleted_at',
    'resolved_at', 'suspended_at', 'scheduled_start', 'scheduled_end', 'over_cap_grace_until', 'assigned_at',
    'insurance_opened_at', 'insurance_due_at', 'issued_at', 'due_at', 'nudged_at', 'returned_at', 'raised_at', 'closed_at', 'lifted_at', 'departed_at',
    'unachievable_told_at', 'seen_at', 'active_start_time']);

const nil = (v: unknown): boolean => v === null || v === undefined;
const len = (v: unknown): number => Array.from(String(v)).length;
const inList = (v: unknown, list: readonly string[]) => typeof v === 'string' && list.includes(v);

const isUuidCol = (table: string, col: string) => UUID_COLS.has(col) || UUID_COLS.has(`${table}.${col}`);
function norm(table: string, col: string, v: unknown): string | number {
    if (TIME_COLS.has(col) && typeof v === 'string') { const t = Date.parse(v); if (Number.isFinite(t)) return t; }
    if (typeof v === 'number') return v;
    if (typeof v === 'boolean') return String(v);
    return isUuidCol(table, col) ? String(v).toLowerCase() : String(v);
}
function cmp(table: string, col: string, a: unknown, b: unknown): number {
    const x = norm(table, col, a); const y = norm(table, col, b);
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    if (typeof x === 'number' && !Number.isNaN(Number(y))) return x - Number(y);
    if (typeof y === 'number' && !Number.isNaN(Number(x))) return Number(x) - y;
    const s = String(x); const t = String(y);
    return s < t ? -1 : s > t ? 1 : 0;
}

// 020's (and 008's) CHECKs, written out independently of lib/fleet/*.ts, as 031 widens them (the element holder
// and 'stood_down').
const RUNGS = ['private', 'visible', 'pledged', 'loanable'];
const CONDITIONS = ['flyable', 'needs_work', 'in_repair', 'destroyed'];
const SIZES = ['vehicle', 'snub', 'small', 'medium', 'large', 'capital'];
const KINDS = ['registered', 'claim', 'condition', 'berth', 'cover', 'lent', 'storage', 'name', 'booked', 'released', 'flown', 'retired', 'loan', 'repair', 'insurance'];
const STATES = ['requested', 'held', 'cancelled', 'released', 'declined', 'lapsed'];
const REASONS = ['cancelled', 'released', 'operation_concluded', 'operation_deleted', 'hull_removed', 'owner_left', 'declined', 'lapsed', 'withdrawn', 'hull_retired', 'stood_down'];

function failedCheck(table: string, r: Row): string | null {
    if (table === 'user_ships') {
        if (!inList(r.claim_level, RUNGS)) return 'user_ships_claim_level_check';
        if (!nil(r.condition) && !inList(r.condition, CONDITIONS)) return 'user_ships_condition_check';
        if (r.cover_lti === true && !nil(r.cover_until)) return 'user_ships_cover_shape';
        if (!(typeof r.cover_told === 'number' && r.cover_told >= 0 && r.cover_told <= 2)) return 'user_ships_cover_told_range';
        if (r.org_owned === true && r.claim_level !== 'loanable') return 'user_ships_org_owned_loanable';
        if (!nil(r.archive_reason) && !inList(r.archive_reason, ['sold', 'destroyed'])) return 'user_ships_archive_reason_check';
        if (nil(r.archived_at) !== nil(r.archive_reason)) return 'user_ships_archive_pair';
        if (!nil(r.archived_by) && nil(r.archived_at)) return 'user_ships_archived_by_only_when_archived';
        if (!inList(r.status, ['Active', 'Stored', 'Damaged', 'Lent', 'Sold'])) return 'user_ships_status_enum';
        // 039: a claim's due date only with its opening, an opening only on a destroyed hull.
        if ((!nil(r.insurance_due_at) && nil(r.insurance_opened_at)) || (!nil(r.insurance_opened_at) && r.condition !== 'destroyed')) return 'user_ships_insurance_shape';
    }
    if (table === 'fleet_loans') {
        if (!inList(r.source, ['issued', 'unrecorded'])) return 'fleet_loans_source_check';
        if (r.source === 'issued' && (nil(r.issued_at) || nil(r.due_at) || nil(r.condition_out))) return 'fleet_loans_issued_shape';
        if (nil(r.returned_at) !== nil(r.return_outcome)) return 'fleet_loans_returned_pair';
        if (!nil(r.borrower_user_id) && !nil(r.borrower_org_id)) return 'fleet_loans_one_borrower';
        if (nil(r.borrower_org_id) !== nil(r.borrower_label)) return 'fleet_loans_org_label_pair';
    }
    if (table === 'fleet_repairs') {
        if (!inList(r.state, ['open', 'in_hand', 'closed', 'withdrawn'])) return 'fleet_repairs_state_check';
        if (!(len(r.report ?? '') >= 1 && len(r.report) <= 500)) return 'fleet_repairs_report_check';
    }
    // 039's diagram CHECKs, written out here (a witness of lib/fleet/diagrams.ts, never a copy of it).
    const int = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
    if (table === 'fleet_diagrams') {
        if (!(len(r.name ?? '') >= 1 && len(r.name) <= 60)) return 'fleet_diagrams_name_check';
        if (!inList(r.kind, ['formation', 'task'])) return 'fleet_diagrams_kind_check';
        if (!nil(r.from_template) && !(len(r.from_template) >= 1 && len(r.from_template) <= 40)) return 'fleet_diagrams_template_key_check';
        if (!nil(r.archived_by) && nil(r.archived_at)) return 'fleet_diagrams_archived_pair';
    }
    if (table === 'fleet_diagram_elements') {
        if (!(len(r.name ?? '') >= 1 && len(r.name) <= 40)) return 'fleet_diagram_elements_name_check';
        if (!(len(r.purpose ?? '') <= 40)) return 'fleet_diagram_elements_purpose_check';
        if (!int(r.col, 0, 47) || !int(r.row, 0, 47)) return 'fleet_diagram_elements_cell_check';
        if (!int(r.cols, 1, 24) || !int(r.rows, 1, 24)) return 'fleet_diagram_elements_area_check';
        if ((r.col as number) + (r.cols as number) > 48 || (r.row as number) + (r.rows as number) > 48) return 'fleet_diagram_elements_inside_check';
    }
    if (table === 'fleet_diagram_nodes') {
        if (!nil(r.want_capability) && !inList(r.want_capability, ['medical', 'search_recovery', 'transport_salvage', 'escort', 'industrial', 'other'])) return 'fleet_diagram_nodes_want_capability_check';
        if (!inList(r.want_size, SIZES)) return 'fleet_diagram_nodes_want_size_check';
        if (!int(r.col, 0, 47) || !int(r.row, 0, 47)) return 'fleet_diagram_nodes_cell_check';
    }
    if (table === 'fleet_berths') {
        const n = String(r.name ?? '');
        if (len(n) < 1 || len(n) > 60 || n !== n.trim()) return 'fleet_berths_name_shape';
        if (!inList(r.max_size, SIZES)) return 'fleet_berths_max_size_check';
        if (!(typeof r.capacity === 'number' && r.capacity >= 1 && r.capacity <= 500)) return 'fleet_berths_capacity_range';
    }
    if (table === 'fleet_hull_events') {
        if (!inList(r.kind, KINDS)) return 'fleet_hull_events_kind_check';
        if ((!nil(r.from_label) && len(r.from_label) > 80) || (!nil(r.to_label) && len(r.to_label) > 80)) return 'fleet_hull_events_label_length';
    }
    if (table === 'fleet_bookings') {
        if (!(Date.parse(String(r.ends_at)) > Date.parse(String(r.starts_at)))) return 'fleet_bookings_window';
        if (!inList(r.state, STATES)) return 'fleet_bookings_state_v2';
        const open = r.state === 'requested' || r.state === 'held';
        if (open !== nil(r.ended_at)) return 'fleet_bookings_open_v2';
        if (nil(r.ended_at) !== nil(r.ended_reason)) return 'fleet_bookings_ended_pair';
        if (!nil(r.ended_reason) && !inList(r.ended_reason, REASONS)) return 'fleet_bookings_ended_reason_v2';
        if (open && nil(r.user_ship_id)) return 'fleet_bookings_has_hull_v2';
        if (r.state === 'requested' && nil(r.requested_until)) return 'fleet_bookings_requested_until_v2';
        if (r.state === 'requested' && r.holder_kind !== 'operation') return 'fleet_bookings_request_holder_v2';
        if (!nil(r.approved_by) && nil(r.approved_at)) return 'fleet_bookings_approved_pair';
        if (!nil(r.ended_by) && nil(r.ended_at)) return 'fleet_bookings_ended_by_only_when_ended';
        if (!inList(r.holder_kind, ['operation', 'owner_reserved', 'element', 'loan'])) return 'fleet_bookings_holder_kind_check';
    }
    return null;
}

export interface FakeFleetDb {
    tables: Record<string, Row[]>;
    calls: Call[];
    emits: Emit[];
    maxRows: number;
    failNext: Array<{ table: string; verb: Verb; error?: DbError }>;
    client: unknown;
    writes(table?: string): Call[];
    reset(): void;
}

let uuidCounter = 0;
export function fakeUuid(prefix = 'b00c'): string {
    uuidCounter += 1;
    return `${prefix}0000-0000-4000-8000-${uuidCounter.toString(16).padStart(12, '0')}`;
}

/** Split `a,b(c,d),e` at top-level commas. */
function splitTop(s: string): string[] {
    const out: string[] = []; let depth = 0; let cur = '';
    for (const c of s) {
        if (c === '(') depth++;
        if (c === ')') depth--;
        if (c === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += c;
    }
    if (cur.trim()) out.push(cur);
    return out.map((x) => x.trim()).filter(Boolean);
}

type Pred = (r: Row) => boolean;

/**
 * More tables on the same constraint-true spine: their columns, embeds, time and uuid columns, insert defaults, the
 * uniques they carry, AFTER triggers, the functions `rpc` reaches, and a query an extension answers itself (a
 * to-many `!inner` embed this fake does not model). Without one, nothing changes.
 */
export interface FakeDbExtension {
    columns?: Record<string, readonly string[]>;
    rels?: Record<string, string>;
    timeCols?: readonly string[];
    uuidCols?: readonly string[];
    defaults?: Record<string, Row>;
    newId?: (table: string) => unknown;
    violation?: (table: string, row: Row, others: Row[]) => DbError | null;
    after?: (table: string, verb: 'insert' | 'update', rows: Array<{ before: Row | null; after: Row }>) => void;
    rpc?: Record<string, (args: Record<string, unknown>) => { data: unknown; error: DbError | null }>;
    intercept?: (call: { table: string; verb: Verb; columns: string | null; filters: Array<[string, string, unknown]> }) => { data: unknown; error: DbError | null } | null;
}

export function makeFleetDb(ext: FakeDbExtension = {}): FakeFleetDb {
    for (const [t, cols] of Object.entries(ext.columns ?? {})) COLUMNS[t] = new Set([...(COLUMNS[t] ?? []), ...cols]);
    Object.assign(RELS, ext.rels ?? {});
    for (const c of ext.timeCols ?? []) TIME_COLS.add(c);
    for (const c of ext.uuidCols ?? []) UUID_COLS.add(c);
    const db: FakeFleetDb = {
        tables: {}, calls: [], emits: [], maxRows: 1000, failNext: [], client: null,
        writes(table?: string) { return this.calls.filter((c) => c.verb !== 'select' && (!table || c.table === table)); },
        reset() { this.tables = {}; this.calls = []; this.emits = []; this.maxRows = 1000; this.failNext = []; },
    };
    let serial = 5000;
    let tick = 0;
    const store = (t: string): Row[] => (db.tables[t] ||= []);
    const err = (code: string, message: string): DbError => ({ code, message });

    function checkColumns(table: string, cols: Iterable<string>): DbError | null {
        const known = COLUMNS[table];
        if (!known) return err('42P01', `relation "${table}" does not exist`);
        for (const c of cols) if (!known.has(c)) return err('42703', `column ${table}.${c} does not exist`);
        return null;
    }

    /** Uniques, the composite berth key and the EXCLUDE — against the rows the statement leaves. */
    function violation(table: string, row: Row, others: Row[]): DbError | null {
        const check = failedCheck(table, row);
        if (check) return err('23514', `new row violates check constraint "${check}"`);
        const extra = ext.violation?.(table, row, others) ?? null;
        if (extra) return extra;
        if (table === 'fleet_berths') {
            const key = (r: Row) => `${String(r.organization_id).toLowerCase()}|${nil(r.platform_location_id) ? 0 : r.platform_location_id}|${String(r.name).toLowerCase()}`;
            if (others.some((o) => key(o) === key(row))) return err('23505', 'duplicate key value violates unique constraint "uq_fleet_berths_site_name"');
        }
        if (table === 'user_ships' && !nil(row.berth_id)) {
            const ok = store('fleet_berths').some((b) => b.id === row.berth_id && String(b.organization_id).toLowerCase() === String(row.organization_id).toLowerCase());
            if (!ok) return err('23503', 'insert or update on table "user_ships" violates foreign key constraint "user_ships_berth_fkey"');
        }
        // 039: one open loan a hull; one live repair a hull.
        if (table === 'fleet_loans' && nil(row.returned_at) && others.some((o) => o.user_ship_id === row.user_ship_id && nil(o.returned_at))) {
            return err('23505', 'duplicate key value violates unique constraint "fleet_loans_one_open"');
        }
        if (table === 'fleet_repairs' && inList(row.state, ['open', 'in_hand']) && others.some((o) => o.user_ship_id === row.user_ship_id && inList(o.state, ['open', 'in_hand']))) {
            return err('23505', 'duplicate key value violates unique constraint "fleet_repairs_one_open"');
        }
        // 039: the diagrams' org-pair keys (an element of THIS diagram only) and their uniques.
        const sameOrg = (o: Row) => String(o.organization_id).toLowerCase() === String(row.organization_id).toLowerCase();
        const fk = (name: string) => err('23503', `insert or update on table "${table}" violates foreign key constraint "${name}"`);
        if (table === 'fleet_diagrams') {
            if (!nil(row.operation_id) && !store('operations').some((o) => sameOrg(o) && String(o.id).toLowerCase() === String(row.operation_id).toLowerCase())) return fk('fleet_diagrams_operation_fkey');
            if (!nil(row.operation_id) && nil(row.archived_at) && others.some((o) => nil(o.archived_at) && String(o.operation_id).toLowerCase() === String(row.operation_id).toLowerCase())) {
                return err('23505', 'duplicate key value violates unique constraint "fleet_diagrams_one_per_operation"');
            }
        }
        if (table === 'fleet_diagram_elements' || table === 'fleet_diagram_nodes') {
            if (!store('fleet_diagrams').some((d) => sameOrg(d) && d.id === row.diagram_id)) return fk(`${table}_diagram_fkey`);
        }
        if (table === 'fleet_diagram_elements' && !nil(row.fleet_group_id) && !store('fleet_groups').some((g) => sameOrg(g) && g.id === row.fleet_group_id)) {
            return fk('fleet_diagram_elements_group_fkey');
        }
        if (table === 'fleet_diagram_nodes') {
            if (!nil(row.element_id) && !store('fleet_diagram_elements').some((e) => sameOrg(e) && e.diagram_id === row.diagram_id && e.id === row.element_id)) return fk('fleet_diagram_nodes_element_fkey');
            if (!nil(row.user_ship_id) && !store('user_ships').some((s) => sameOrg(s) && s.id === row.user_ship_id)) return fk('fleet_diagram_nodes_hull_fkey');
            if (others.some((o) => o.diagram_id === row.diagram_id && o.col === row.col && o.row === row.row)) {
                return err('23505', 'duplicate key value violates unique constraint "fleet_diagram_nodes_cell_key"');
            }
            if (!nil(row.user_ship_id) && others.some((o) => o.diagram_id === row.diagram_id && o.user_ship_id === row.user_ship_id)) {
                return err('23505', 'duplicate key value violates unique constraint "fleet_diagram_nodes_one_hull"');
            }
        }
        if (table === 'fleet_bookings' && row.state === 'held') {
            const s = Date.parse(String(row.starts_at)); const e = Date.parse(String(row.ends_at));
            const clash = others.some((o) => o.state === 'held' && o.user_ship_id === row.user_ship_id
                && Date.parse(String(o.starts_at)) < e && s < Date.parse(String(o.ends_at)));
            if (clash) return err('23P01', 'conflicting key value violates exclusion constraint "fleet_bookings_no_overlap"');
        }
        return null;
    }

    /** One embed of a select: alias, table, key, whether `!inner`, its columns. */
    const EMBED = /^(?:([a-z_]+):)?([a-z_]+)(?:!(?!inner\()([a-z_]+))?(!inner)?\((.*)\)$/s;

    /** The `!inner` to-one embeds of a select, by alias: the table and the local key they follow. */
    function innersOf(table: string, columns: string | null): Map<string, { target: string; key: string }> {
        const out = new Map<string, { target: string; key: string }>();
        for (const raw of columns === null ? [] : splitTop(columns)) {
            const m = EMBED.exec(raw);
            const key = m?.[4] ? RELS[`${table}.${m[2]}${m[3] ? `!${m[3]}` : ''}`] : undefined;
            if (m && key) out.set(m[1] ?? m[2], { target: m[2], key });
        }
        return out;
    }

    function project(table: string, row: Row, columns: string | null): Row | DbError {
        if (columns === null) return { ...row };
        const out: Row = {};
        const plain: string[] = [];
        for (const raw of splitTop(columns)) {
            const embed = EMBED.exec(raw);
            if (embed) {
                const [, alias, target, fk, , inner] = embed;
                const key = RELS[`${table}.${target}${fk ? `!${fk}` : ''}`];
                if (!key) return err('PGRST200', `unmodelled embed ${table} → ${raw}`);
                const fkVal = row[key];
                const hit = nil(fkVal) ? null : store(target).find((t) => t.id === fkVal) ?? null;
                if (hit === null) { out[alias ?? target] = null; continue; }
                const p = project(target, hit, inner);
                if ('code' in p && 'message' in p && Object.keys(p).length === 2) return p;
                out[alias ?? target] = p;
                continue;
            }
            if (raw.includes('->')) {
                // A JSON path (`alias:value->field`) answers as PostgREST does, under its own name; its column must be the table's.
                const path = jsonPathOf(raw);
                const badPath = checkColumns(table, [path.column]);
                if (badPath) return badPath;
                out[path.name] = jsonPathValue(row[path.column], path);
                continue;
            }
            if (!/^[a-z_]+$/.test(raw)) return err('PGRST100', `unmodelled select "${raw}"`);
            plain.push(raw);
        }
        const bad = checkColumns(table, plain);
        if (bad) return bad;
        for (const c of plain) out[c] = row[c] ?? null;
        return out;
    }

    function parseOr(table: string, s: string): Pred {
        const terms = splitTop(s).map((t): Pred => {
            const and = /^and\((.*)\)$/s.exec(t);
            if (and) { const parts = splitTop(and[1]).map((x) => parseOr(table, x)); return (r) => parts.every((p) => p(r)); }
            const m = /^([a-z_]+)\.(not\.)?(eq|neq|lt|lte|gt|gte|is)\.(.+)$/.exec(t);
            if (!m) throw new Error(`fake: unmodelled or() member ${t}`);
            const [, col, not, op, quoted] = m;
            const val = quoted.replace(/^"(.*)"$/s, '$1');
            const base = (r: Row): boolean => {
                const x = r[col];
                if (op === 'is') return val === 'null' ? nil(x) : String(x) === val;
                if (nil(x)) return false;
                const c = cmp(table, col, x, val);
                switch (op) { case 'eq': return c === 0; case 'neq': return c !== 0; case 'lt': return c < 0; case 'lte': return c <= 0; case 'gt': return c > 0; default: return c >= 0; }
            };
            return not ? (r) => !base(r) : base;
        });
        return (r) => terms.some((p) => p(r));
    }

    function builder(table: string) {
        let verb: Verb = 'select';
        let columns: string | null = null;
        let head = false;
        let wantCount = false;
        let returning = false;
        let single: 'one' | 'maybe' | null = null;
        const filters: Array<[string, string, unknown]> = [];
        const preds: Pred[] = [];
        const orders: Array<{ col: string; asc: boolean }> = [];
        let limit: number | null = null;
        let range: [number, number] | null = null;
        let patch: Row | null = null;
        let rows: Row[] = [];
        let upsertKey: string | null = null;

        const hitOf = (t: string, r: Row, [op, col, v]: [string, string, unknown]): boolean => {
            const x = r[col];
            switch (op) {
                case 'eq': return !nil(x) && cmp(t, col, x, v) === 0;
                case 'neq': return !nil(x) && cmp(t, col, x, v) !== 0;
                case 'in': return !nil(x) && (v as unknown[]).some((e) => cmp(t, col, x, e) === 0);
                case 'is': return v === null ? nil(x) : x === v;
                case 'gt': return !nil(x) && cmp(t, col, x, v) > 0;
                case 'gte': return !nil(x) && cmp(t, col, x, v) >= 0;
                case 'lt': return !nil(x) && cmp(t, col, x, v) < 0;
                case 'lte': return !nil(x) && cmp(t, col, x, v) <= 0;
                default: throw new Error(`fake: unmodelled filter ${op}`);
            }
        };
        const hit = (r: Row, f: [string, string, unknown]): boolean => hitOf(table, r, f);
        /** Filters on an embed (`alias.col`, an or() with referencedTable), by alias. */
        const embedFilters: Array<{ alias: string; filter: [string, string, unknown] }> = [];
        const embedPreds: Array<{ alias: string; pred: (table: string) => Pred }> = [];
        const matchesInner = (r: Row): boolean => {
            for (const [alias, { target, key }] of innersOf(table, columns)) {
                const found = nil(r[key]) ? undefined : store(target).find((t) => t.id === r[key]);
                if (!found || !embedFilters.every((f) => f.alias !== alias || hitOf(target, found, f.filter))
                    || !embedPreds.every((p) => p.alias !== alias || p.pred(target)(found))) return false;
            }
            return true;
        };
        const matches = (r: Row) => filters.every((f) => hit(r, f)) && preds.every((p) => p(r)) && matchesInner(r);
        /** A filter, on the row or on the embed its column names. */
        const addFilter = (op: string, col: string, v: unknown) => {
            const dot = col.indexOf('.');
            if (dot < 0) filters.push([op, col, v]); else embedFilters.push({ alias: col.slice(0, dot), filter: [op, col.slice(dot + 1), v] });
        };

        const cascadeHullDelete = (doomed: Row[]): DbError | null => {
            const ids = new Set(doomed.map((r) => r.id));
            for (const b of store('fleet_bookings')) {
                if (ids.has(b.user_ship_id) && (b.state === 'held' || b.state === 'requested')) {
                    return err('23514', 'new row for relation "fleet_bookings" violates check constraint "fleet_bookings_has_hull_v2"');
                }
            }
            for (const b of store('fleet_bookings')) if (ids.has(b.user_ship_id)) b.user_ship_id = null;
            db.tables.fleet_hull_events = store('fleet_hull_events').filter((e) => !ids.has(e.user_ship_id));
            db.tables.fleet_group_ships = store('fleet_group_ships').filter((g) => !ids.has(g.user_ship_id));
            // 039: a slot keeps its want when its hull goes (SET NULL (user_ship_id)).
            for (const n of store('fleet_diagram_nodes')) if (ids.has(n.user_ship_id)) n.user_ship_id = null;
            return null;
        };

        const run = (): { data: unknown; count?: number | null; error: DbError | null } => {
            // Every filter as sent, an embed's under its `alias.col`.
            const asked: Array<[string, string, unknown]> = [...filters, ...embedFilters.map((f): [string, string, unknown] => [f.filter[0], `${f.alias}.${f.filter[1]}`, f.filter[2]])];
            db.calls.push({ table, verb, columns, filters: asked, patch, head });
            const fi = db.failNext.findIndex((f) => f.table === table && f.verb === verb);
            if (fi >= 0) { const [f] = db.failNext.splice(fi, 1); return { data: null, count: null, error: f.error ?? err('XX000', DB_SECRET_TEXT) }; }
            const answered = ext.intercept?.({ table, verb, columns, filters: asked }) ?? null;
            if (answered) return answered;
            const colErr = checkColumns(table, [...filters.map((f) => f[1]), ...orders.map((o) => o.col)]);
            if (colErr) return { data: null, error: colErr };
            for (const f of embedFilters) {
                const target = innersOf(table, columns).get(f.alias)?.target;
                if (!target) return { data: null, error: err('PGRST108', `no embedded resource ${f.alias} in this request`) };
                const bad = checkColumns(target, [f.filter[1]]);
                if (bad) return { data: null, error: bad };
            }
            const all = store(table);
            const shape = (list: Row[]): { data: Row[] | null; error: DbError | null } => {
                const out: Row[] = [];
                for (const r of list) {
                    const p = project(table, r, columns);
                    if ('code' in p && 'message' in p && Object.keys(p).length === 2) return { data: null, error: p as unknown as DbError };
                    out.push(p as Row);
                }
                return { data: out, error: null };
            };
            const nowIso = () => new Date(Date.now() + (tick++)).toISOString();

            if (verb === 'insert') {
                for (const r of rows) { const e = checkColumns(table, Object.keys(r)); if (e) return { data: null, error: e }; }
                // An upsert whose key is already there merges into that row (the extension's tables only).
                if (upsertKey !== null) {
                    const out: Row[] = [];
                    for (const r of rows) {
                        // A composite key (`organization_id,key`) matches on every column it names.
                        const keys = (upsertKey as string).split(',').map((k) => k.trim());
                        const hit = all.find((x) => keys.every((k) => String(x[k]) === String(r[k])));
                        if (hit) { Object.assign(hit, r); out.push(hit); } else { const next: Row = {}; for (const c of COLUMNS[table] ?? []) next[c] = null; Object.assign(next, r); all.push(next); out.push(next); }
                    }
                    return returning ? shape(out) : { data: null, error: null };
                }
                const staged = [...all];
                const written: Row[] = [];
                for (const r of rows) {
                    const next: Row = {};
                    for (const c of COLUMNS[table] ?? []) next[c] = null;
                    if (table === 'user_ships') Object.assign(next, { claim_level: 'visible', cover_lti: false, cover_told: 0, org_owned: false, lent_out: false, in_storage: false, status: 'Active', is_primary: false });
                    if (table === 'fleet_bookings') next.state = 'held';
                    if (table === 'fleet_berths') Object.assign(next, { storage_only: false, sort_order: 0 });
                    if (table === 'notifications') next.read = false;
                    if (table === 'fleet_diagrams') next.is_template = false;
                    if (table === 'fleet_diagram_elements') Object.assign(next, { purpose: '', sort_order: 0 });
                    if (table === 'fleet_diagram_nodes') next.sort_order = 0;
                    Object.assign(next, ext.defaults?.[table] ?? {});
                    Object.assign(next, r);
                    if (table === 'fleet_repairs') Object.assign(next, { version: 0, raised_at: nowIso() }, r);
                    if (nil(next.id)) next.id = table === 'fleet_bookings' || table === 'fleet_loans' || table === 'fleet_repairs' || table.startsWith('fleet_diagram') ? fakeUuid() : (ext.newId?.(table) ?? ++serial);
                    if (COLUMNS[table]?.has('created_at') && nil(next.created_at)) next.created_at = nowIso();
                    if (COLUMNS[table]?.has('updated_at') && nil(next.updated_at)) next.updated_at = nowIso();
                    const v = violation(table, next, staged);
                    if (v) return { data: null, error: v };
                    staged.push(next);
                    written.push(next);
                }
                all.push(...written);
                const insertedShape = returning ? shape(written) : { data: null, error: null };
                ext.after?.(table, 'insert', written.map((w) => ({ before: null, after: w })));
                return insertedShape;
            }

            const matched = all.filter(matches);
            if (verb === 'update') {
                const e = checkColumns(table, Object.keys(patch ?? {}));
                if (e) return { data: null, error: e };
                const nexts = matched.map((r) => {
                    const next = { ...r, ...(patch ?? {}) };
                    if (table === 'user_ships') next.updated_at = nowIso();
                    return { r, next };
                });
                for (const { r, next } of nexts) {
                    const others = all.filter((o) => o !== r && !matched.includes(o)).concat(nexts.filter((n) => n.r !== r).map((n) => n.next));
                    const v = violation(table, next, others);
                    if (v) return { data: null, error: v };
                }
                const befores = nexts.map(({ r }) => ({ ...r }));
                for (const { r, next } of nexts) Object.assign(r, next);
                const updatedShape = returning ? shape(matched) : { data: null, error: null };
                ext.after?.(table, 'update', nexts.map(({ r }, i) => ({ before: befores[i], after: r })));
                return updatedShape;
            }
            if (verb === 'delete') {
                if (table === 'user_ships') { const v = cascadeHullDelete(matched); if (v) return { data: null, error: v }; }
                if (table === 'fleet_berths') {
                    const ids = new Set(matched.map((b) => b.id));
                    for (const h of store('user_ships')) if (ids.has(h.berth_id)) { h.berth_id = null; h.updated_at = nowIso(); }
                }
                // 039: a diagram's groups, slots and presence go with it (CASCADE); a group's slots stay, loose (SET NULL).
                if (table === 'fleet_diagrams') {
                    const ids = new Set(matched.map((d) => d.id));
                    for (const t of ['fleet_diagram_elements', 'fleet_diagram_nodes', 'fleet_diagram_editors']) db.tables[t] = store(t).filter((r) => !ids.has(r.diagram_id));
                }
                if (table === 'fleet_diagram_elements') {
                    const ids = new Set(matched.map((e) => e.id));
                    for (const n of store('fleet_diagram_nodes')) if (ids.has(n.element_id)) n.element_id = null;
                }
                db.tables[table] = all.filter((r) => !matched.includes(r));
                return returning ? shape(matched) : { data: null, count: matched.length, error: null };
            }

            let out = [...matched];
            for (const o of [...orders].reverse()) {
                out = out.sort((a, b) => {
                    const x = a[o.col]; const y = b[o.col];
                    if (nil(x) && nil(y)) return 0;
                    if (nil(x)) return 1;
                    if (nil(y)) return -1;
                    const c = cmp(table, o.col, x, y);
                    return o.asc ? c : -c;
                });
            }
            const total = out.length;
            if (head) return { data: null, count: total, error: null };
            if (range !== null) out = out.slice(range[0], range[1] + 1);
            if (limit !== null) out = out.slice(0, limit);
            out = out.slice(0, db.maxRows);
            const shaped = shape(out);
            return shaped.error ? shaped : { data: shaped.data, count: wantCount ? total : null, error: null };
        };

        const settle = () => {
            const r = run();
            if (single === null || r.error) return single === null ? r : { data: null, error: r.error };
            const list = Array.isArray(r.data) ? r.data : [];
            if (single === 'one' && list.length !== 1) return { data: null, error: err('PGRST116', 'not exactly one row') };
            if (single === 'maybe' && list.length > 1) return { data: null, error: err('PGRST116', 'more than one row') };
            return { data: list[0] ?? null, error: null };
        };

        const b = {
            select(cols?: string, opts?: { count?: string; head?: boolean }) {
                if (verb === 'select') { columns = cols ?? null; head = !!opts?.head; wantCount = !!opts?.count; } else { returning = true; columns = cols ?? null; }
                return b;
            },
            insert(r: Row | Row[]) { verb = 'insert'; rows = (Array.isArray(r) ? r : [r]).map((x) => ({ ...x })); return b; },
            upsert(r: Row | Row[], opts?: { onConflict?: string }) { verb = 'insert'; upsertKey = opts?.onConflict ?? 'id'; rows = (Array.isArray(r) ? r : [r]).map((x) => ({ ...x })); return b; },
            update(p: Row) { verb = 'update'; patch = { ...p }; return b; },
            delete() { verb = 'delete'; return b; },
            eq(col: string, v: unknown) { addFilter('eq', col, v); return b; },
            neq(col: string, v: unknown) { addFilter('neq', col, v); return b; },
            in(col: string, v: unknown[]) { addFilter('in', col, v); return b; },
            is(col: string, v: unknown) { addFilter('is', col, v); return b; },
            gt(col: string, v: unknown) { addFilter('gt', col, v); return b; },
            gte(col: string, v: unknown) { addFilter('gte', col, v); return b; },
            lt(col: string, v: unknown) { addFilter('lt', col, v); return b; },
            lte(col: string, v: unknown) { addFilter('lte', col, v); return b; },
            or(s: string, opts?: { referencedTable?: string }) {
                if (opts?.referencedTable) embedPreds.push({ alias: opts.referencedTable, pred: (t) => parseOr(t, s) });
                else preds.push(parseOr(table, s));
                return b;
            },
            // `not(col, 'in', '(a,b)')` and `not(col, 'is', null)`, PostgREST's spelling.
            not(col: string, op: string, v: unknown) {
                if (op === 'in') { const list = String(v).replace(/^\(|\)$/g, '').split(',').filter(Boolean); preds.push((r) => !nil(r[col]) && !list.some((e) => cmp(table, col, r[col], e) === 0)); }
                else if (op === 'is') preds.push((r) => (v === null ? !nil(r[col]) : r[col] !== v));
                else throw new Error(`fake: unmodelled not.${op}`);
                return b;
            },
            order(col: string, opts?: { ascending?: boolean }) { orders.push({ col, asc: opts?.ascending !== false }); return b; },
            limit(n: number) { limit = n; return b; },
            range(from: number, to: number) { range = [from, to]; return b; },
            single() { single = 'one'; return b; },
            maybeSingle() { single = 'maybe'; return b; },
            then<T>(resolve: (v: { data: unknown; count?: number | null; error: DbError | null }) => T, reject?: (e: unknown) => T) {
                try { return Promise.resolve(resolve(settle())); } catch (e) { return reject ? Promise.resolve(reject(e)) : Promise.reject(e); }
            },
        };
        return b;
    }

    db.client = {
        from: (table: string) => builder(table),
        rpc: (fn: string, args: Record<string, unknown>) => {
            db.calls.push({ table: `rpc:${fn}`, verb: 'update', columns: null, filters: [], patch: args, head: false });
            const impl = ext.rpc?.[fn];
            const out = impl ? impl(args) : { data: null, error: err('42883', `function ${fn} does not exist`) };
            return Promise.resolve(out);
        },
        channel: (name: string) => ({
            httpSend: async (event: string, payload: Record<string, unknown>) => { db.emits.push({ channel: name, event, payload }); return { success: true }; },
            send: async (msg: { event: string; payload: Record<string, unknown> }) => { db.emits.push({ channel: name, event: msg.event, payload: msg.payload }); return 'ok'; },
        }),
        removeChannel: () => undefined,
    };
    // An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not this channel; the fake built last records it.
    routeRealtimeSignals((s) => { db.emits.push(asSent(s)); });
    return db;
}
