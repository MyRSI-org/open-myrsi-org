import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { FakePostgrest, FakeCall } from './helpers/fakePostgrest';
import { meterOf } from './helpers/egressMeter';

// =============================================================================
// The operation DETAIL (getFullOperationDetails, operation:get_details) reads what its answer uses.
//   - its unit as `units(id, name)` (OP_LIST_UNIT_COLS, the list's own), where it read the whole unit (its description, motto,
//     crest and banner addresses, its leader, radio set-up and restriction);
//   - each participant as the list does (OP_LIST_PARTICIPANT_COLS): no `rsvp_at` and no ship embed (OP_PARTICIPANT_COLS is gone);
//   - each task's and command node's assigned unit as `(id, name)`.
// HydratedOperation's `unit`, the tasks' and nodes' `assignedUnit` are typed to the id and name, and the participants carry no
// `rsvpAt` or `ship`, so the full program (`npm run typecheck`, tests included) proves no reader reads more.
//
// Run for real on fakePostgrest in the meter's mode (`project` and `projectEmbeds`): one operation of 40 on the roster (half
// on a ship), 8 tasks and 6 command nodes, most with an assigned unit, and three things are asserted:
//   - the statements are the same, one for one (warm: 14 for a manager, 16 for a member; the same on 56f7ccb): the select
//     strings are all that changed;
//   - the answer is unchanged but for the keys dropped, and what is sent carries none of them.
//   - "reads N bytes, was M": N measured here, M read here through the old selects; 56f7ccb's own code reads exactly M.
// =============================================================================

const ORG = 'a0000000-0000-4000-8000-00000000000a';
const OP = 'd0000000-0000-4000-8000-000000000001';
const T0 = Date.parse('2026-12-20T18:00:00.000Z');

const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest, old: false }));

const FULL_UNIT = 'id, organization_id, name, parent_unit_id, sort_order, leader_id, logo_url, banner_url, motto, description, has_radio_channel, linked_channel_id, is_restricted';
const oldSelectOf = vi.hoisted(() => (table: string, cols: string): string => {
    const unit = 'id, organization_id, name, parent_unit_id, sort_order, leader_id, logo_url, banner_url, motto, description, has_radio_channel, linked_channel_id, is_restricted';
    if (table === 'operations' && cols.includes('log:operation_log_entries(')) {
        return cols
            .replace('payout_paid_by, user:users!operation_participants_user_id_fkey(id, name, avatar_url, role_id, organization_id, rank:ranks(name, icon_url)))',
                'payout_paid_by, rsvp_at, user:users!operation_participants_user_id_fkey(id, name, avatar_url, role_id, organization_id, rank:ranks(name, icon_url)), ship:platform_ships!operation_participants_ship_id_fkey(id, name, image_url))')
            .replace('unit:units(id, name)', `unit:units(${unit})`);
    }
    if (table === 'operation_tasks') return cols.replace('assigned_unit:units!operation_tasks_assigned_unit_id_fkey(id, name)', `assigned_unit:units!operation_tasks_assigned_unit_id_fkey(${unit})`);
    if (table === 'operation_command_nodes') return cols.replace('assigned_unit:units!operation_command_nodes_assigned_unit_id_fkey(id, name)', `assigned_unit:units!operation_command_nodes_assigned_unit_id_fkey(${unit})`);
    return cols;
});

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    const from = (table: string) => {
        const b = h.fake.supabase.from(table) as Record<string, unknown>;
        const select = b.select as (c?: string, o?: unknown) => unknown;
        b.select = (cols?: string, opts?: unknown) => select(h.old && typeof cols === 'string' ? oldSelectOf(table, cols) : cols, opts);
        return b;
    };
    return { ...(await importOriginal<object>()), supabase: { from, rpc: async () => ({ data: null, error: null }) } };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { getFullOperationDetails } = await import('../lib/db/ops');

type Row = Record<string, unknown>;
const iso = (ms: number) => new Date(ms).toISOString();
const lorem = (n: number, seed: number) => `Unit ${seed}: `.padEnd(n, 'abcdefghij ');
const AVATAR = (id: number) => `https://cdn.discordapp.com/avatars/${310000000000000000n + BigInt(id)}/abcdef0123456789abcdef0123456789.png`;
const member = (id: number) => ({ id, name: `Member Name ${id}`, avatar_url: AVATAR(id), role_id: 2, organization_id: ORG, rank: { name: `Rank ${id % 5}`, icon_url: `https://cdn.example.com/ranks/${id % 5}.png` } });
const unit = (u: number) => ({
    id: u, organization_id: ORG, name: `Unit ${u}`, parent_unit_id: u > 1 ? 1 : null, sort_order: u, leader_id: 100 + u, logo_url: `https://cdn.example.com/u/${u}.png`,
    banner_url: `https://cdn.example.com/b/${u}.png`, motto: 'Per aspera ad astra', description: lorem(400, u), has_radio_channel: u % 2 === 0, linked_channel_id: u % 2 === 0 ? `5555555555555555${u}0` : null, is_restricted: u === 3,
});
const ship = (s: number) => ({ id: s, name: ['Gladius', 'Cutlass Black', 'Vanguard Warden', 'Carrack'][s % 4], image_url: `https://media.robertsspaceindustries.com/ships/${s}/store_large.jpg` });
const NP = 40;

function opRow(): Row {
    return {
        id: OP, organization_id: ORG, name: 'Operation Hammerfall', type: 'Combat', description: 'Clear the outpost and hold it for four hours.', status: 'Scheduled',
        active_start_time: null, active_end_time: null, closed_spans: [], is_special: false, join_code: 'JOIN42', tracks_uec: true, total_uec: 0, unit_id: 2, location_id: null,
        max_participants: 60, clearance_level: 0, is_training: false, owner_id: 100, created_at: iso(T0 - 5 * 86_400_000), updated_at: iso(T0 - 86_400_000),
        scheduled_start: iso(T0), scheduled_end: iso(T0 + 3 * 3_600_000), is_joint: false, situation: 'Pirate activity at the outpost. '.repeat(6), roe: 'Weapons tight. '.repeat(3),
        commander_notes: 'Staff only: watch the flank. '.repeat(4), comms_plan: [], live_status: null, debrief_locks_at: null, aar_summary: null, aar_lessons_learned: null,
        aar_submitted_at: null, aar_submitted_by: null, aar_ai_generated_at: null, location_text: 'Yela belt', additional_location_texts: [], total_costs: 0, payout_mode: 'equal',
        settle_ready_at: null, settled_at: null, settled_by: null, discord_announcement_channel_id: null, discord_announcement_message_id: null, discord_start_notice: false,
        series_seq: null, series_detached_at: null, closed_hulls: null, split_basis: null,
        owner: { id: 100, name: 'Member Name 100', avatar_url: AVATAR(100), role_id: 4 },
        participants: Array.from({ length: NP }, (_, k) => ({
            operation_id: OP, user_id: 100 + k, role_requested: k === 0 ? 'Lead' : 'Pilot', ship_utilized: k % 2 ? 'Gladius' : null, attendance_status: 'Registered', is_ready: k % 2 === 0,
            joined_at: iso(T0 - 86_400_000), ship_id: k % 2 ? 10 + (k % 4) : null, rsvp_status: 'Accepted', rsvp_at: iso(T0 - 2 * 86_400_000), user_ship_id: null, live_status: null,
            payout_share_percent: null, payout_paid_at: null, payout_paid_by: null, user: member(100 + k), ship: k % 2 ? ship(10 + (k % 4)) : null,
        })),
        log: Array.from({ length: 20 }, (_, i) => ({ id: i + 1, operation_id: OP, entry_type: 'STATUS_CHANGE', log_entry: `Member Name ${100 + i} set status to Ready`, author_id: 100 + i, uec_amount: null, created_at: iso(T0 - 3_600_000 + i * 60_000), cost_category: null, cost_description: null, section: 'command', author: { id: 100 + i, name: `Member Name ${100 + i}`, avatar_url: AVATAR(100 + i) } })),
        limiting_markers: [], unit: unit(2), location: null, allied_orgs: [], series: null,
    };
}

const task = (i: number): Row => ({
    id: i + 1, operation_id: OP, title: `Task ${i}`, description: `Hold grid ${i}.`, task_type: i === 0 ? 'primary' : 'secondary', assigned_unit_id: i % 4 === 3 ? null : (i % 3) + 1,
    assigned_user_id: i % 2 ? 100 + i : null, phase_id: null, status: 'Pending', priority: 'Normal', sort_order: i, created_at: iso(T0 - 86_400_000),
    assigned_user: i % 2 ? { id: 100 + i, name: `Member Name ${100 + i}`, avatar_url: AVATAR(100 + i), role_id: 2 } : null, assigned_unit: i % 4 === 3 ? null : unit((i % 3) + 1),
});
const node = (i: number): Row => ({
    id: i + 1, operation_id: OP, parent_id: i === 0 ? null : 1, label: i === 0 ? 'Command' : `Wing ${i}`, node_type: i === 0 ? 'command' : 'unit', assigned_user_id: i === 0 ? 100 : null,
    assigned_unit_id: i === 0 ? null : (i % 3) + 1, pos_x: i * 10, pos_y: i * 20, color: null, icon: null, sort_order: i, created_at: iso(T0 - 86_400_000), fleet_group_id: null, live_status: null,
    assigned_user: i === 0 ? { id: 100, name: 'Member Name 100', avatar_url: AVATAR(100), role_id: 4 } : null, assigned_unit: i === 0 ? null : unit((i % 3) + 1),
});

function seed(): void {
    h.fake.reset();
    h.fake.project = true;
    h.fake.projectEmbeds = true;
    h.old = false;
    h.fake.tables = {
        roles: ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: i + 1, organization_id: ORG, name, is_system: true })),
        organizations: [{ id: ORG, name: 'Hostworks', slug: 'hostworks', features: { operations: { enabled: true }, alliances: { enabled: true } } }],
        operations: [opRow()],
        operation_tasks: Array.from({ length: 8 }, (_, i) => task(i)),
        operation_command_nodes: Array.from({ length: 6 }, (_, i) => node(i)),
    };
    for (const t of ['operation_participants', 'operation_grants', 'operation_ship_slots', 'operation_slot_assignments', 'operation_intents', 'operation_allied_orgs', 'operation_limiting_markers', 'operation_series', 'operation_phases', 'operation_schedule_entries', 'operation_board_elements', 'operation_logistics', 'operation_aar_entries', 'operation_locations', 'org_alliances', 'alliance_terms', 'operation_deputies', 'operation_guests', 'org_directory_profiles', 'wiki_pages', 'settings', 'users', 'permissions', 'role_permissions']) h.fake.tables[t] ??= [];
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: T0 - 3 * 86_400_000 });
    seed();
});
afterEach(() => { vi.useRealTimers(); });

type Viewer = { id: number; roleId: number; organizationId: string; permissions: string[]; clearanceLevel: { level: number }; limitingMarkers: unknown[]; rsiHandle: string; name: string };
const viewer = (id: number, roleId: number, permissions: string[]): Viewer => ({ id, roleId, organizationId: ORG, permissions, clearanceLevel: { level: 5 }, limitingMarkers: [], rsiHandle: `handle_${id}`, name: `Member Name ${id}` });
/** Each viewer kind with its warm statements (N, was the same on 56f7ccb). */
const VIEWERS: Array<[string, Viewer, number]> = [
    ['an operations manager (the join code and the commander\'s notes)', viewer(100, 4, ['operations:view', 'operations:manage', 'request:dispatch']), 14],
    ['a member on the roster', viewer(103, 2, ['operations:view']), 16],
];

/** One detail read, warm (the org's roles read once before, as on every warm request), from the given select set: its answer, its calls, and their bytes. */
async function readDetail(v: Viewer, old: boolean) {
    await getFullOperationDetails(OP, ORG, v as never);
    h.old = old;
    const mark = h.fake.calls.length;
    try {
        const answer = await getFullOperationDetails(OP, ORG, v as never);
        const calls: FakeCall[] = h.fake.calls.slice(mark);
        const m = meterOf({ calls });
        return { answer, calls, body: m.total.body, gzip: m.total.gzip };
    } finally {
        h.old = false;
    }
}

type DetailOp = { unit?: Row; participants?: Row[]; tasks?: Array<{ assignedUnit?: Row }>; commandNodes?: Array<{ assignedUnit?: Row }> };

describe('The operation detail reads its units\' id and name, and no participant ship or answer time', () => {
    it.each(VIEWERS)('the same statements, and the answer unchanged but for the keys dropped, for %s', async (_name, v, statements) => {
        const before = await readDetail(v, true);
        const after = await readDetail(v, false);
        expect(before.calls.map((c) => c.table)).toEqual(after.calls.map((c) => c.table));
        const changed = before.calls.filter((c, i) => c.select !== after.calls[i].select).map((c) => c.table);
        expect(changed.sort()).toEqual(['operation_command_nodes', 'operation_tasks', 'operations']);
        expect(before.calls.find((c) => c.table === 'operations' && c.select?.includes('log:operation_log_entries('))?.select).toContain(`unit:units(${FULL_UNIT})`);
        // The statements, warm: 14 for the manager and 16 for the member, each was the same on 56f7ccb.
        expect(after.calls).toHaveLength(statements);
        expect(JSON.stringify(after.answer)).toBe(JSON.stringify(before.answer));
        const sent = JSON.parse(JSON.stringify(after.answer)) as DetailOp;
        expect(sent.unit).toEqual({ id: 2, name: 'Unit 2' });
        expect(sent.participants).toHaveLength(NP);
        for (const p of sent.participants ?? []) { expect(p).not.toHaveProperty('ship'); expect(p).not.toHaveProperty('rsvpAt'); }
        const assigned = [...(sent.tasks ?? []), ...(sent.commandNodes ?? [])].map((t) => t.assignedUnit).filter(Boolean);
        expect(assigned.length).toBe(11);
        for (const u of assigned) expect(Object.keys(u as Row).sort()).toEqual(['id', 'name']);
        // The old rows did carry what is dropped (the comparison is not vacuous).
        const oldOp = before.calls.find((c) => c.table === 'operations' && c.select?.includes('log:operation_log_entries('))!.rows![0] as DetailOp;
        expect(oldOp.unit).toHaveProperty('motto');
        expect((oldOp.participants ?? []).some((p) => p.ship && p.rsvp_at)).toBe(true);
    });

    it('reads N bytes, was M: an operations manager\'s detail at 40 on the roster, 8 tasks and 6 command nodes', async () => {
        const [, staff] = VIEWERS[0];
        const before = await readDetail(staff, true);
        const after = await readDetail(staff, false);
        const of = (r: Awaited<ReturnType<typeof readDetail>>, table: string) => meterOf({ calls: r.calls.filter((c) => c.table === table) }).total;
        // M is read here through the old selects; 56f7ccb's own code reads exactly M (each figure below, the same file run there).
        const per = (r: Awaited<ReturnType<typeof readDetail>>) => ({ all: [r.body, r.gzip], operations: of(r, 'operations').body, tasks: of(r, 'operation_tasks').body, nodes: of(r, 'operation_command_nodes').body });
        // N: 42,181 B body (3,384 gzip), was M: 54,949 B (4,157 gzip). The operation row 36,486, was 41,280 (its unit and 40
        // participants' answer times and 20 ships); the tasks 3,357, was 7,705; the command nodes 2,316, was 5,942. The body the
        // same, gzip 2 B less in each (3,384 and 4,157 on e28651d).
        expect({ now: per(after), was: per(before) }).toEqual({
            now: { all: [42181, 3382], operations: 36486, tasks: 3357, nodes: 2316 },
            was: { all: [54949, 4155], operations: 41280, tasks: 7705, nodes: 5942 },
        });
    });
});
