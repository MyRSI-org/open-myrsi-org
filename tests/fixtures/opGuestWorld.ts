// A joint operation HOSTED by one org with an accepted ALLY on it, as the service client sees it. Rows are stored as
// PostgREST hands them back (each operation row carries its embeds already shaped: the owner, the roster with each
// member's user and rank, the log with its authors, the markers, the unit, the allied links), and the stub applies every
// filter the readers write (eq / neq / in / is / not / ilike, limit and range), so a read that forgets its scope reads the
// wrong rows here too. Leak markers: every member of the ally has a real name, an avatar and a rank the projection must
// never send to the host (and the host's to the ally): `LEAKS` lists them per person.

import { projectTopLevel, withJsonPathItems } from '../helpers/fakePostgrest';
import { payoutSharesModel } from './payoutSharesSql';
export type Row = Record<string, unknown>;

export const HOST = 'a0000000-0000-4000-8000-00000000000a';
export const ALLY = 'b0000000-0000-4000-8000-00000000000b';
export const OP = 'd0000000-0000-4000-8000-00000000000d';
export const U = { hana: 501, hugo: 502, alice: 610, bob: 611, cleo: 612 } as const;
export const ROLE = { hostClient: 100, hostMember: 101, allyClient: 200, allyMember: 201 } as const;
/** Each member's avatar file. */
const AVATAR: Record<number, string> = { 501: 'host-1', 502: 'host-2', 610: 'ally-10', 611: 'ally-11', 612: 'ally-12' };
const T0 = '2026-10-20T18:00:00.000Z';

/** What must never reach a reader of another org, per person. */
export const LEAKS: Record<number, string[]> = {
    [U.hana]: ['Hana Host', 'https://cdn.example/host-1.png', 'Commander', 'https://cdn.example/rank-cmdr.png'],
    [U.hugo]: ['Hugo Host', 'https://cdn.example/host-2.png'],
    [U.alice]: ['Alice Ally', 'https://cdn.example/ally-10.png', 'Wing Leader', 'https://cdn.example/rank-wl.png'],
    [U.bob]: ['Bob Ally', 'https://cdn.example/ally-11.png'],
};

/** Any key that names a member, holding this member's real id. */
export const idLeak = (id: number): RegExp =>
    new RegExp(`"(userId|id|ownerId|authorId|assigneeId|assignedUserId|assignedBy|doneBy|fulfilledByUserId|payoutPaidBy|aarSubmittedBy|settledBy)":${id}[,}]`);

const user = (id: number, org: string, name: string, roleId: number, extra: Row = {}): Row => ({
    id, organization_id: org, name, role_id: roleId, deleted_at: null, avatar_url: `https://cdn.example/${AVATAR[id]}.png`, ...extra,
});
const embedUser = (id: number): Row => {
    const u = (world.rows.users ?? []).find((r) => r.id === id) as Row;
    return { id, name: u.name, avatar_url: u.avatar_url, role_id: u.role_id, organization_id: u.organization_id };
};

const participant = (userId: number, rank: Row | null, extra: Row = {}): Row => ({
    operation_id: OP, user_id: userId, role_requested: null, ship_utilized: null, attendance_status: 'Registered', is_ready: true,
    joined_at: T0, ship_id: null, rsvp_status: 'Accepted', rsvp_at: T0, user_ship_id: null, live_status: null,
    payout_share_percent: 50, payout_paid_at: null, payout_paid_by: null, ship: null,
    user: { ...embedUser(userId), rank },
    ...extra,
});

/** The joint operation's row, embeds and all (OPS_SELECT's shape). */
function opRow(): Row {
    const author = (id: number) => ({ id, name: embedUser(id).name, avatar_url: embedUser(id).avatar_url });
    return {
        id: OP, organization_id: HOST, name: 'IRON TIDE', type: 'Combat', description: 'Hold the gate.', status: 'Active',
        active_start_time: T0, active_end_time: null, closed_spans: [], is_special: false, join_code: 'SECRET', tracks_uec: true,
        total_uec: 5000, unit_id: 3, location_id: null, max_participants: 12, clearance_level: 0, is_training: false, owner_id: U.hana,
        created_at: T0, updated_at: T0, scheduled_start: T0, scheduled_end: '2026-10-20T21:00:00.000Z', is_joint: true,
        situation: 'Pirates at Yela.', roe: 'Weapons tight.', commander_notes: 'Staff only.',
        comms_plan: [{ id: 'n1', label: 'Host command net', discordChannelId: '123456789012345678' }],
        live_status: null, debrief_locks_at: null, aar_summary: null, aar_lessons_learned: null, aar_submitted_at: null,
        aar_submitted_by: null, aar_ai_generated_at: null, location_text: 'Yela belt', additional_location_texts: [],
        total_costs: 100, payout_mode: 'custom', settle_ready_at: null, settled_at: null, settled_by: null,
        discord_announcement_channel_id: '999999999999999999', discord_announcement_message_id: null, discord_start_notice: false,
        owner: author(U.hana),
        participants: [
            participant(U.hana, { name: 'Commander', icon_url: 'https://cdn.example/rank-cmdr.png' }),
            participant(U.alice, { name: 'Wing Leader', icon_url: 'https://cdn.example/rank-wl.png' }, {
                role_requested: 'Medic', ship_utilized: 'Cutlass Red', ship_id: 5, user_ship_id: 900,
                ship: { id: 5, name: 'Cutlass Red', image_url: 'https://cdn.example/cutlass.png' },
            }),
        ],
        log: [
            { id: 1, operation_id: OP, entry_type: 'ORDER', section: 'mission', log_entry: 'Hold the gate.', author_id: U.hana, uec_amount: null, created_at: T0, cost_category: null, cost_description: null, author: author(U.hana) },
            { id: 2, operation_id: OP, entry_type: 'INFO', section: null, log_entry: 'Host aside.', author_id: U.hugo, uec_amount: null, created_at: T0, cost_category: null, cost_description: null, author: author(U.hugo) },
            { id: 3, operation_id: OP, entry_type: 'INFO', section: null, log_entry: 'Ally aside.', author_id: U.alice, uec_amount: null, created_at: T0, cost_category: null, cost_description: null, author: author(U.alice) },
            { id: 4, operation_id: OP, entry_type: 'UEC', section: null, log_entry: 'Bounty paid.', author_id: U.hana, uec_amount: 5000, created_at: T0, cost_category: null, cost_description: null, author: author(U.hana) },
        ],
        limiting_markers: [],
        unit: { id: 3, organization_id: HOST, name: 'Host Lancers', parent_unit_id: null, sort_order: 0, leader_id: U.hana, logo_url: null, banner_url: null, motto: 'Ever onward', description: null, has_radio_channel: false, linked_channel_id: '555555555555555555', is_restricted: false },
        location: null,
        allied_orgs: [{ id: 1, operation_id: OP, organization_id: ALLY, accepted: true, invited_at: T0, accepted_at: T0 }],
    };
}

/** A fresh world: the host, the ally, the operation and everything its detail reads. */
export function resetOpGuestWorld(): void {
    world.rows = {};
    world.failTables = new Set();
    world.projectTables = new Set();
    world.reads = [];
    world.rows.organizations = [
        { id: HOST, name: 'Hostworks', slug: 'hostworks', features: {} },
        { id: ALLY, name: 'Allied Wing', slug: 'alliedwing', features: {} },
    ];
    world.rows.org_directory_profiles = [];
    world.rows.roles = [
        ...['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: ROLE.hostClient + i, organization_id: HOST, name, is_system: true })),
        ...['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: ROLE.allyClient + i, organization_id: ALLY, name, is_system: true })),
    ];
    world.rows.users = [
        user(U.hana, HOST, 'Hana Host', ROLE.hostMember, { rsi_handle: 'HanaRSI' }),
        user(U.hugo, HOST, 'Hugo Host', ROLE.hostMember, { rsi_handle: 'HugoRSI' }),
        user(U.alice, ALLY, 'Alice Ally', ROLE.allyMember, { rsi_handle: 'AliceRSI' }),
        user(U.bob, ALLY, 'Bob Ally', ROLE.allyMember, { rsi_handle: 'BobRSI' }),
        user(U.cleo, ALLY, 'Cleo Client', ROLE.allyClient, { rsi_handle: 'CleoRSI' }),
    ];
    world.rows.member_profiles = [{ user_id: U.alice, organization_id: ALLY, callsign: 'Sparrow' }];
    world.rows.operations = [opRow()];
    world.rows.operation_allied_orgs = [{ id: 1, operation_id: OP, organization_id: ALLY, accepted: true, invited_at: T0, accepted_at: T0 }];
    world.rows.operation_participants = [{ operation_id: OP, user_id: U.hana }, { operation_id: OP, user_id: U.alice }];
    world.rows.operation_ship_slots = [
        { id: 50, operation_id: OP, parent_slot_id: null, ship_id: null, label: 'Pilot', seat_role: null, capacity: 2, sort_order: 0, notes: null, created_at: T0, updated_at: T0, fleet_booking_id: null, live_status: null, ask_first: false, ship: null },
    ];
    world.rows.operation_slot_assignments = [
        { id: 60, operation_id: OP, slot_id: 50, user_id: U.alice, status: 'assigned', user_ship_id: 900, assigned_by: U.alice, created_at: T0, updated_at: T0, applicant: embedUser(U.alice) },
        { id: 61, operation_id: OP, slot_id: 50, user_id: U.bob, status: 'applied', user_ship_id: null, assigned_by: null, created_at: T0, updated_at: T0, applicant: embedUser(U.bob) },
    ];
    const unit = { id: 3, organization_id: HOST, name: 'Host Lancers', parent_unit_id: null, sort_order: 0, leader_id: U.hana, logo_url: null, banner_url: null, motto: 'Ever onward', description: null, has_radio_channel: false, linked_channel_id: '555555555555555555', is_restricted: false };
    world.rows.operation_tasks = [
        { id: 70, operation_id: OP, title: 'Escort the hauler', description: null, task_type: 'assignment', assigned_unit_id: 3, assigned_user_id: U.alice, phase_id: null, status: 'Pending', priority: 'Medium', sort_order: 0, created_at: T0, assigned_user: embedUser(U.alice), assigned_unit: unit },
    ];
    world.rows.operation_command_nodes = [
        { id: 80, operation_id: OP, parent_id: null, label: 'Wing 2 lead', node_type: 'position', assigned_user_id: U.alice, assigned_unit_id: 3, pos_x: 0, pos_y: 0, color: null, icon: null, sort_order: 0, created_at: T0, fleet_group_id: null, live_status: null, assigned_user: embedUser(U.alice), assigned_unit: unit },
    ];
    world.rows.operation_aar_entries = [
        { id: 90, operation_id: OP, author_id: U.alice, category: 'observation', content: 'Ally line.', upvotes: 0, created_at: T0, assignee_id: null, done_by: null, done_at: null, author: embedUser(U.alice), assignee: null },
        { id: 91, operation_id: OP, author_id: U.hugo, category: 'observation', content: 'Host line.', upvotes: 0, created_at: T0, assignee_id: null, done_by: null, done_at: null, author: embedUser(U.hugo), assignee: null },
        { id: 92, operation_id: OP, author_id: U.hana, category: 'action', content: 'Ally owes this.', upvotes: 0, created_at: T0, assignee_id: U.alice, done_by: null, done_at: null, author: embedUser(U.hana), assignee: embedUser(U.alice) },
    ];
    world.rows.operation_logistics = [
        { id: 95, operation_id: OP, item_name: 'Medpens', quantity_needed: 10, quantity_fulfilled: 5, fulfilled_by_org_id: ALLY, fulfilled_by_user_id: U.alice, category: 'medical', status: 'Partial', notes: null, created_at: T0 },
    ];
    world.rows.operation_intents = [
        { organization_id: HOST, operation_id: OP, user_id: U.bob, intent: 'maybe', member: { name: 'Bob Ally', avatar_url: 'https://cdn.example/ally-11.png' } },
    ];
    world.rows.operation_grants = [
        { id: 1, organization_id: HOST, operation_id: OP, user_id: U.hugo, scope: 'run', created_at: T0, user: { id: U.hugo, name: 'Hugo Host', avatar_url: 'https://cdn.example/host-2.png' } },
    ];
    // The host picked Field Medic and Turret Gunner for the ally; the ally shares Field Medic and Heavy Pilot; Alice
    // holds all three. Only Field Medic has both halves.
    world.rows.operation_guest_certifications = [
        { organization_id: HOST, operation_id: OP, ally_org_id: ALLY, certification_id: 70 },
        { organization_id: HOST, operation_id: OP, ally_org_id: ALLY, certification_id: 72 },
    ];
    world.rows.alliance_shared_certifications = [
        { organization_id: ALLY, certification_id: 70 },
        { organization_id: ALLY, certification_id: 71 },
    ];
    world.rows.user_certifications = [70, 71, 72].map((certification_id) => ({ user_id: U.alice, certification_id }));
    world.rows.certifications = [
        { id: 70, organization_id: ALLY, name: 'Field Medic' },
        { id: 71, organization_id: ALLY, name: 'Heavy Pilot' },
        { id: 72, organization_id: ALLY, name: 'Turret Gunner' },
    ];
}

/** The pair's id when HOST and ALLY are allied (liveAlliance). */
export const PAIR = 'e0000000-0000-4000-8000-00000000000e';

/** HOST and ALLY an Active Alliance with joint operations in force both ways (each org's own grant, as 035 backfilled). */
export function liveAlliance(): void {
    world.rows.org_alliances = [{ id: PAIR, org_a_id: HOST, org_b_id: ALLY, type: 'Alliance', status: 'Active', initiated_by: HOST }];
    world.rows.alliance_terms = [[HOST, ALLY], [ALLY, HOST]].map(([grantor, partner], i) => ({
        id: `f000000${i}-0000-4000-8000-00000000000f`, organization_id: grantor, partner_org_id: partner, alliance_id: PAIR,
        kind: 'joint_ops', state: 'in_force', inherited: true,
    }));
}

// ── The service client stub ───────────────────────────────────────────────────────────────────────────────────

type Pred = (r: Row) => boolean;

function likeRe(pattern: string): RegExp {
    return new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')}$`, 'i');
}

/** An operation row's embed the world builds from a child table on `operation_id` (the rows store the others already shaped). */
const BUILT_EMBEDS: Record<string, string> = { operation_grants: 'operation_id' };

function makeBuilder(table: string) {
    const preds: Pred[] = [];
    // A filter on `alias.col` filters that embed's rows, as PostgREST does (the parent row stays).
    const embedPreds = new Map<string, Pred[]>();
    let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let payload: Row | null = null;
    let inserts: Row[] = [];
    let head = false;
    let count = false;
    let cap: number | null = null;
    let window: [number, number] | null = null;
    let selectCols = '';

    const settle = (): { data: Row[] | null; error: { code: string; message: string } | null; count?: number } => {
        if (world.failTables.has(table)) return { data: null, error: { code: 'XX000', message: `${table} is down` } };
        world.reads.push(table);
        // An embed filter is modelled only on an embed the world builds (BUILT_EMBEDS) and a select names, never `!inner`: any
        // other throws rather than answer every parent row with the filter dropped.
        for (const alias of embedPreds.keys()) {
            const m = new RegExp(`(?:^|[\\s,(])${alias}:(\\w+)\\(`).exec(selectCols);
            if (verb !== 'select' || !m || !BUILT_EMBEDS[m[1]]) throw new Error(`opGuestWorld: unmodelled filter on the embed ${alias} of ${table}`);
        }
        const rows = world.rows[table] ?? (world.rows[table] = []);
        if (verb === 'insert') { rows.push(...inserts); return { data: inserts, error: null }; }
        const matched = rows.filter((r) => preds.every((p) => p(r)));
        if (verb === 'update') { matched.forEach((r) => Object.assign(r, payload)); return { data: matched, error: null }; }
        if (verb === 'delete') { world.rows[table] = rows.filter((r) => !matched.includes(r)); return { data: matched, error: null }; }
        let out = matched;
        if (window) out = out.slice(window[0], window[1] + 1);
        if (cap !== null) out = out.slice(0, cap);
        // A JSON path item of the select (`alias:value->field`) answers beside each row, as PostgREST names it.
        out = out.map((r) => withJsonPathItems(r, selectCols));
        for (const [, alias, child] of selectCols.matchAll(/(\w+):(\w+)\(/g)) {
            const fk = BUILT_EMBEDS[child];
            const keep = embedPreds.get(alias) ?? [];
            if (fk) out = out.map((r) => ({ ...r, [alias]: (world.rows[child] ?? []).filter((c) => String(c[fk]) === String(r.id) && keep.every((p) => p(c))) }));
        }
        // A world that asks it (`projectTables`): a row answers only the columns its select names, so a text the select leaves
        // off is not on the row. Off by default: the stored rows hold embeds (the log) the readers fetch by other statements.
        if (world.projectTables.has(table) && selectCols && selectCols.trim() !== '*') out = out.map((r) => projectTopLevel(r, selectCols));
        if (count) return { data: head ? null : out, error: null, count: matched.length };
        return { data: out, error: null };
    };

    const b: Record<string, unknown> = {
        select: (cols?: string, opts?: { count?: string; head?: boolean }) => { selectCols = cols ?? ''; if (opts?.count) count = true; if (opts?.head) head = true; return b; },
        insert: (rows: Row | Row[]) => { verb = 'insert'; inserts = Array.isArray(rows) ? rows : [rows]; return b; },
        upsert: (rows: Row | Row[]) => { verb = 'insert'; inserts = Array.isArray(rows) ? rows : [rows]; return b; },
        update: (vals: Row) => { verb = 'update'; payload = vals; return b; },
        delete: () => { verb = 'delete'; return b; },
        eq: (c: string, v: unknown) => {
            const [alias, col] = c.includes('.') ? c.split('.') : [null, c];
            const p: Pred = (r) => String(r[col]) === String(v);
            if (alias) embedPreds.set(alias, [...(embedPreds.get(alias) ?? []), p]);
            else preds.push(p);
            return b;
        },
        neq: (c: string, v: unknown) => { preds.push((r) => String(r[c]) !== String(v)); return b; },
        // ISO instants compare as strings (Fleet's booking windows).
        gt: (c: string, v: unknown) => { preds.push((r) => String(r[c]) > String(v)); return b; },
        lt: (c: string, v: unknown) => { preds.push((r) => String(r[c]) < String(v)); return b; },
        in: (c: string, vs: unknown[]) => { const set = new Set(vs.map(String)); preds.push((r) => set.has(String(r[c]))); return b; },
        is: (c: string, v: unknown) => { preds.push((r) => (v === null ? r[c] === null || r[c] === undefined : r[c] === v)); return b; },
        not: (c: string, op: string, v: unknown) => {
            if (op === 'is' && v === null) preds.push((r) => r[c] !== null && r[c] !== undefined);
            else throw new Error(`opGuestWorld: unmodelled not(${c}, ${op})`);
            return b;
        },
        ilike: (c: string, p: string) => { const re = likeRe(p); preds.push((r) => re.test(String(r[c] ?? ''))); return b; },
        // `col.ilike."words"` terms joined by commas, nothing else.
        or: (tree: string) => {
            const terms = tree.split(/,(?=\w+\.ilike\.)/).map((t) => {
                const m = /^(\w+)\.ilike\.(?:"((?:[^"\\]|\\.)*)"|(.*))$/.exec(t);
                if (!m) throw new Error(`opGuestWorld: unmodelled or(${tree})`);
                return { col: m[1], re: likeRe((m[2] ?? m[3]).replace(/\\(.)/g, '$1')) };
            });
            preds.push((r) => terms.some(({ col, re }) => re.test(String(r[col] ?? ''))));
            return b;
        },
        order: () => b,
        limit: (n: number, opts?: { referencedTable?: string }) => { if (!opts?.referencedTable) cap = n; return b; },
        range: (from: number, to: number) => { window = [from, to]; return b; },
        maybeSingle: async () => { const s = settle(); return { data: s.data?.[0] ?? null, error: s.error }; },
        single: async () => { const s = settle(); return { data: s.data?.[0] ?? null, error: s.error }; },
        then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(settle()).then(resolve, reject),
    };
    return new Proxy(b, {
        get(target, prop) {
            if (prop in target) return target[prop as string];
            if (typeof prop === 'symbol') return undefined;
            throw new Error(`opGuestWorld: unmodelled query method ${String(prop)} on ${table}`);
        },
    });
}

export const world = {
    rows: {} as Record<string, Row[]>,
    /** Tables whose every read answers an error. */
    failTables: new Set<string>(),
    /** Tables whose rows answer projected to their select's top level (reset to none). */
    projectTables: new Set<string>(),
    /** Every table read, in order. */
    reads: [] as string[],
    supabase: {
        from: (table: string) => makeBuilder(table),
        // 064's operation_set_payout_shares, modelled (tests/fixtures/payoutSharesSql.ts); every other function answers nothing.
        rpc: async (fn: string, args: Row = {}) => (fn === 'operation_set_payout_shares' ? payoutSharesModel(args, world.rows) : { data: null, error: null }),
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    },
};

/** The real handleSupabaseError's contract: an error throws (in words), else nothing. */
export const handleSupabaseError = ({ error, message }: { error: unknown; message: string }): void => {
    if (error) throw new Error(message);
};

/** The viewers: the host's officer (operations:manage), the ally's member, and the ally's Client. */
export interface WorldViewer { id: number; organizationId: string; roleId: number; permissions: string[]; name: string }
export const VIEWER: Record<'hostStaff' | 'allyMember' | 'allyClient', WorldViewer> = {
    hostStaff: { id: U.hana, organizationId: HOST, roleId: ROLE.hostMember, permissions: ['operations:view', 'operations:manage'], name: 'Hana Host' },
    allyMember: { id: U.alice, organizationId: ALLY, roleId: ROLE.allyMember, permissions: ['operations:view'], name: 'Alice Ally' },
    allyClient: { id: U.cleo, organizationId: ALLY, roleId: ROLE.allyClient, permissions: ['operations:view'], name: 'Cleo Client' },
};
