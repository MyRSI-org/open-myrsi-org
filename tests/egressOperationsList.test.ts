import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { FakePostgrest, FakeCall } from './helpers/fakePostgrest';
import { meterOf } from './helpers/egressMeter';

// =============================================================================
// The operations LIST select (OPS_LIST_SELECT, which is OPERATION_BY_ID_SELECT; the board's two legs and the joint leg, the
// realtime by-id row, the board's admission verdict, Past and Search) reads (a) its unit as `units(id, name)`, where it read
// the whole unit (its description, motto, crest and banner addresses, its
//       leader, radio set-up and restriction), and (b) each participant without `rsvp_at` and without the ship embed (`platform_ships(id, name, image_url)`). Nothing reads any of these off a
//       list row: HydratedOperation's `unit` is typed to its id and name (MissionSituation's commander line and the unit page's coming-up filter read those), and the full program (`npm run
//       typecheck`, tests included) compiles with participants' `rsvpAt` and `ship` removed from the type. The member's rank stays (an ally's or a leaver's chip on the debrief draws it from the
//       row), as do the pay columns and `live_status`. The comparison below is the answer, and the "not vacuous" check reads the old select's rows.
//
// Each reader is run for real on fakePostgrest in the meter's mode (`project` and `projectEmbeds`), 50 operations of 6 on each
// roster, and two things are asserted:
//   - the answer is unchanged: what each viewer kind is sent is deep-equal between the old select (kept below as a frozen
//     string) and the new, once the dropped keys are taken from the old answer, and nothing else differs (the JSON too);
//   - "reads N bytes, was M": N measured here, M measured by this same file on perf-w6/meter's tip (e95f90d plus the meter),
//     where every figure test fails (it reads M there), frozen in a comment beside each.
// =============================================================================

const HOST = 'a0000000-0000-4000-8000-00000000000a';
const ALLY = 'b0000000-0000-4000-8000-00000000000b';
const PAIR = 'e0000000-0000-4000-8000-00000000000e';
const T0 = Date.parse('2026-12-20T18:00:00.000Z');

const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest, old: false, oldOf: new Map<string, string>() }));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    // The old select stands in for the list's own when `h.old` is on.
    const from = (table: string) => {
        const b = h.fake.supabase.from(table) as Record<string, unknown>;
        const select = b.select as (c?: string, o?: unknown) => unknown;
        b.select = (cols?: string, opts?: unknown) => select((h.old && table === 'operations' ? h.oldOf.get(String(cols)) : undefined) ?? cols, opts);
        return b;
    };
    return { ...(await importOriginal<object>()), supabase: { from, rpc: async () => ({ data: null, error: null }) } };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const OLD_OPS_LIST_SELECT = vi.hoisted(() => `
    id, organization_id, name, type, description, status, active_start_time, active_end_time, closed_spans, is_special, join_code, tracks_uec, total_uec, unit_id, location_id, max_participants, clearance_level, is_training, owner_id, created_at, updated_at, scheduled_start, scheduled_end, is_joint, situation, roe, commander_notes, comms_plan, live_status, debrief_locks_at, aar_summary, aar_lessons_learned, aar_submitted_at, aar_submitted_by, aar_ai_generated_at, location_text, additional_location_texts, total_costs, payout_mode, settle_ready_at, settled_at, settled_by, discord_announcement_channel_id, discord_announcement_message_id, discord_start_notice, series_seq, series_detached_at,
    owner:users!operations_owner_id_fkey(id, name, avatar_url),
    participants:operation_participants(operation_id, user_id, role_requested, ship_utilized, attendance_status, is_ready, joined_at, ship_id, rsvp_status, rsvp_at, user_ship_id, live_status, payout_share_percent, payout_paid_at, payout_paid_by, user:users!operation_participants_user_id_fkey(id, name, avatar_url, role_id, organization_id, rank:ranks(name, icon_url)), ship:platform_ships!operation_participants_ship_id_fkey(id, name, image_url)),
    limiting_markers:operation_limiting_markers(marker:security_limiting_markers(id, name, code, description, sync_restricted)),
    unit:units(id, organization_id, name, parent_unit_id, sort_order, leader_id, logo_url, banner_url, motto, description, has_radio_channel, linked_channel_id, is_restricted),
    location:locations!operations_location_id_fkey(id, organization_id, name, type, parent_id),
    allied_orgs:operation_allied_orgs(id, operation_id, organization_id, accepted, invited_at, accepted_at),
    series:operation_series!operations_series_fkey(id, every_weeks, weekday, local_time, time_zone, occurrences, made, rev, next_make_at, stopped_at)
`);

const ops = await import('../lib/db/ops');
const { readPastOperations } = await import('../lib/db/opsPast');
// The list's legs and the by-id head read the viewer's own run grant beside the row: the old select with the same embed.
h.oldOf = new Map([[ops.OPS_LIST_SELECT, OLD_OPS_LIST_SELECT], [ops.OPERATION_BY_ID_SELECT, `${OLD_OPS_LIST_SELECT},\n    my_run:operation_grants(operation_id)\n`]]);

type Row = Record<string, unknown>;
type Viewer = { id: number; roleId: number; organizationId: string; permissions: string[]; clearanceLevel: { level: number }; limitingMarkers: Array<{ id: number }>; rsiHandle: string; name: string };

const ROLE = { hostClient: 1, hostMember: 2, hostDispatcher: 3, hostAdmin: 4, allyClient: 11, allyMember: 12, allyDispatcher: 13, allyAdmin: 14 } as const;
const AVATAR = (id: number) => `https://cdn.discordapp.com/avatars/${310000000000000000n + BigInt(id)}/abcdef0123456789abcdef0123456789.png`;
const lorem = (n: number, seed: number) => `Unit ${seed}: `.padEnd(n, 'abcdefghij ');
const iso = (ms: number) => new Date(ms).toISOString();

/** A host member (100 + i) or an ally member (600 + i), as the participant and owner embeds hold them. */
const member = (id: number) => ({
    id, name: `Member Name ${id}`, avatar_url: AVATAR(id), role_id: id >= 600 ? ROLE.allyMember : ROLE.hostMember, organization_id: id >= 600 ? ALLY : HOST,
    rank: { id: id % 5, name: `Rank ${id % 5}`, icon_url: `https://cdn.example.com/ranks/${id % 5}.png`, sort_order: id % 5 },
});
const unit = (u: number) => ({
    id: u, organization_id: HOST, name: `Unit ${u}`, parent_unit_id: u > 1 ? 1 : null, sort_order: u, leader_id: 100 + u, logo_url: `https://cdn.example.com/u/${u}.png`,
    banner_url: `https://cdn.example.com/b/${u}.png`, motto: 'Per aspera ad astra', description: lorem(400, u), has_radio_channel: u % 2 === 0, linked_channel_id: u % 2 === 0 ? `5555555555555555${u}0` : null, is_restricted: u === 3,
});
const ship = (s: number) => ({ id: s, name: ['Gladius', 'Cutlass Black', 'Vanguard Warden', 'Carrack'][s % 4], image_url: `https://media.robertsspaceindustries.com/ships/${s}/store_large.jpg`, manufacturer: 'Aegis Dynamics', size: 'small' });

const STATUSES = ['Planning', 'Scheduled', 'Active', 'Concluded', 'Concluded'] as const;

/** Operation n (0-49) of the host org: its row as PostgREST holds it, embeds and all. */
function opRow(n: number): Row {
    const id = `d0000000-0000-4000-8000-${String(n + 1).padStart(12, '0')}`;
    const status = STATUSES[n % STATUSES.length];
    const start = T0 + (n - 25) * 24 * 3_600_000;
    const joint = n % 10 === 4;
    const classified = n % 7 === 3;
    const roster = Array.from({ length: 6 }, (_, k) => (joint && k === 5 ? 600 + (n % 4) : 100 + ((n * 3 + k) % 30)));
    return {
        id, organization_id: HOST, name: `Operation ${n}`, type: n % 2 ? 'Combat' : 'Logistics', description: `Clear the outpost at grid ${n} and hold it for four hours.`, status,
        active_start_time: status === 'Planning' || status === 'Scheduled' ? null : iso(start), active_end_time: status === 'Concluded' ? iso(start + 3 * 3_600_000) : null,
        closed_spans: [], is_special: false, join_code: null, tracks_uec: true, total_uec: n * 1000, unit_id: n % 5 === 0 ? null : (n % 4) + 1, location_id: null,
        max_participants: 12, clearance_level: classified ? 3 : 0, is_training: false, owner_id: 100 + (n % 30), created_at: iso(T0 - (60 - n) * 86_400_000), updated_at: iso(T0 - 86_400_000),
        scheduled_start: iso(start), scheduled_end: iso(start + 3 * 3_600_000), is_joint: joint,
        situation: `Pirate activity at grid ${n}. `.repeat(6), roe: 'Weapons tight until fired upon. '.repeat(3), commander_notes: n % 3 === 0 ? 'Staff only: watch the flank. '.repeat(4) : null,
        comms_plan: [{ id: 'n1', label: 'Command', channel: 'ops-net-1' }], live_status: status === 'Active' ? 'Engaged' : null, debrief_locks_at: null,
        aar_summary: status === 'Concluded' ? 'The outpost was cleared with no losses. '.repeat(3) : null, aar_lessons_learned: status === 'Concluded' ? 'Bring more medics. '.repeat(3) : null,
        aar_submitted_at: null, aar_submitted_by: null, aar_ai_generated_at: null, location_text: 'Yela belt', additional_location_texts: [], total_costs: 0, payout_mode: 'equal',
        settle_ready_at: null, settled_at: null, settled_by: null, discord_announcement_channel_id: null, discord_announcement_message_id: null, discord_start_notice: false,
        series_seq: null, series_detached_at: null,
        owner: member(100 + (n % 30)),
        participants: roster.map((userId, k) => ({
            operation_id: id, user_id: userId, role_requested: k === 0 ? 'Lead' : 'Pilot', ship_utilized: k % 2 ? 'Gladius' : null, attendance_status: 'Registered', is_ready: k % 2 === 0,
            joined_at: iso(start - 86_400_000), ship_id: k % 2 ? 10 + k : null, rsvp_status: 'Accepted', rsvp_at: iso(start - 2 * 86_400_000), user_ship_id: null,
            live_status: status === 'Active' ? 'Engaged' : null, payout_share_percent: null, payout_paid_at: status === 'Concluded' && k < 2 ? iso(start + 4 * 3_600_000) : null,
            payout_paid_by: status === 'Concluded' && k < 2 ? 100 : null, user: member(userId), ship: k % 2 ? ship(10 + k) : null,
        })),
        limiting_markers: [],
        unit: n % 5 === 0 ? null : unit((n % 4) + 1),
        location: null,
        allied_orgs: joint ? [{ id: n, operation_id: id, organization_id: ALLY, accepted: true, invited_at: iso(T0 - 5 * 86_400_000), accepted_at: iso(T0 - 4 * 86_400_000) }] : [],
        series: null,
    };
}

function seed(): void {
    h.fake.reset();
    h.fake.project = true;
    h.fake.projectEmbeds = true;
    h.old = false;
    // Past's joint keys embed the links (`ally:operation_allied_orgs!inner`): built from the links' table, as the server joins.
    h.fake.children = { operations: 'operation_id' };
    const operations = Array.from({ length: 50 }, (_, n) => opRow(n));
    const roles = [
        ...['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: i + 1, organization_id: HOST, name, is_system: true })),
        ...['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: i + 11, organization_id: ALLY, name, is_system: true })),
    ];
    h.fake.tables = {
        roles,
        organizations: [HOST, ALLY].map((id) => ({ id, name: id === HOST ? 'Hostworks' : 'Allied Wing', slug: id === HOST ? 'hostworks' : 'alliedwing', features: { operations: { enabled: true }, alliances: { enabled: true } } })),
        operations,
        operation_allied_orgs: operations.flatMap((o) => o.allied_orgs as Row[]),
        org_alliances: [{ id: PAIR, org_a_id: HOST, org_b_id: ALLY, type: 'Alliance', status: 'Active', initiated_by: HOST }],
        alliance_terms: [[HOST, ALLY], [ALLY, HOST]].map(([grantor, partner], i) => ({
            id: `f000000${i}-0000-4000-8000-00000000000f`, organization_id: grantor, partner_org_id: partner, alliance_id: PAIR, kind: 'joint_ops', state: 'in_force', inherited: true,
        })),
    };
    for (const t of ['operation_participants', 'operation_grants', 'operation_ship_slots', 'operation_slot_assignments', 'operation_intents', 'operation_limiting_markers', 'operation_series', 'operation_deputies', 'operation_guests', 'org_directory_profiles', 'wiki_pages', 'settings', 'users', 'permissions', 'role_permissions', 'intel_reports', 'intel_subjects']) h.fake.tables[t] ??= [];
}

beforeEach(() => {
    // One clock for both reads: a member row the embed reads without its join date maps it to now (toUser), so a moving clock
    // would differ between the old read and the new for nothing either select does.
    vi.useFakeTimers({ toFake: ['Date'], now: T0 - 3 * 86_400_000 });
    seed();
});
afterEach(() => { vi.useRealTimers(); });

const viewer = (id: number, organizationId: string, roleId: number, permissions: string[], level: number): Viewer =>
    ({ id, roleId, organizationId, permissions, clearanceLevel: { level }, limitingMarkers: [], rsiHandle: `handle_${id}`, name: `Member Name ${id}` });

/** The viewer kinds the list answers differently. */
const VIEWERS: Array<[string, Viewer]> = [
    ['a host operations manager (every operation, the commander\'s notes)', viewer(100, HOST, ROLE.hostAdmin, ['operations:view', 'operations:manage', 'request:dispatch'], 5)],
    ['a host member below the classified operations\' clearance, on some rosters', viewer(101, HOST, ROLE.hostMember, ['operations:view'], 0)],
    ['a host member cleared for them', viewer(117, HOST, ROLE.hostMember, ['operations:view'], 3)],
    ['an ally\'s member on a joint operation (the guests\' mirror)', viewer(600, ALLY, ROLE.allyMember, ['operations:view'], 0)],
    ['an ally\'s operations manager', viewer(650, ALLY, ROLE.allyAdmin, ['operations:view', 'operations:manage'], 5)],
];

/** The order's and the debrief's long texts, the detail's alone now. */
const DETAIL_TEXTS = ['roe', 'commanderNotes', 'aarSummary', 'aarLessonsLearned'] as const;

/** The unit to its id and name, each participant's ship and rsvpAt. */
function withoutDropped<T>(answer: T): T {
    const copy = JSON.parse(JSON.stringify(answer ?? null)) as unknown;
    const strip = (op: unknown) => {
        if (!op || typeof op !== 'object') return;
        const o = op as Record<string, unknown> & { unit?: { id: number; name: string }; participants?: Array<Record<string, unknown>>; textLinks?: Record<string, unknown> };
        if (o.unit) o.unit = { id: o.unit.id, name: o.unit.name };
        for (const p of o.participants ?? []) { delete p.ship; delete p.rsvpAt; }
        for (const k of DETAIL_TEXTS) delete o[k];
        if (o.textLinks) { delete o.textLinks.roe; delete o.textLinks.aarSummary; if (Object.keys(o.textLinks).length === 0) delete o.textLinks; }
    };
    if (Array.isArray(copy)) copy.forEach(strip);
    else if (copy && typeof copy === 'object' && Array.isArray((copy as { rows?: unknown[] }).rows)) (copy as { rows: unknown[] }).rows.forEach(strip);
    else strip(copy);
    return copy as T;
}

/** Run a reader on the old select, then on the new; both answers, and what each read of `operations`. */
async function oldAndNew<T>(read: () => Promise<T>) {
    const at = (old: boolean) => async () => {
        h.old = old;
        const mark = h.fake.calls.length;
        try {
            const answer = await read();
            // The list select's reads (Past also reads ids alone first, which neither select touches).
            const calls = h.fake.calls.slice(mark).filter((c) => c.table === 'operations' && (h.oldOf.has(String(c.select)) || [...h.oldOf.values()].includes(String(c.select))));
            return { answer, calls };
        } finally {
            h.old = false;
        }
    };
    const before = await at(true)();
    const after = await at(false)();
    expect(before.calls.length).toBeGreaterThan(0);
    const newOf = new Map([...h.oldOf].map(([n, o]) => [o, n]));
    expect(before.calls.every((c) => newOf.has(String(c.select)))).toBe(true);
    expect(after.calls.map((c) => c.select)).toEqual(before.calls.map((c) => newOf.get(String(c.select))));
    return { before: before.answer, after: after.answer, beforeCalls: before.calls, afterCalls: after.calls };
}

const operationsBytes = (calls: FakeCall[]) => { const m = meterOf({ calls }); return { calls: m.total.calls, body: m.total.body, gzip: m.total.gzip }; };
type ListOp = { id: string; unit?: Record<string, unknown>; participants?: Array<Record<string, unknown>>; viewer?: unknown };
const full = (list: unknown) => (list as ListOp[]).filter((o) => Array.isArray(o.participants));

describe('The list reads its unit\'s id and name, and no participant ship or answer time', () => {
    it.each(VIEWERS)('getOperations: the answer is deep-equal to the old select\'s for %s', async (_name, v) => {
        const { before, after } = await oldAndNew(() => ops.getOperations(v as never));
        expect((after as unknown[]).length).toBeGreaterThan(0);
        expect(after).toEqual(withoutDropped(before));
        expect(JSON.stringify(after)).toBe(JSON.stringify(withoutDropped(before)));
        // Every unit the list sends is its id and name alone; no participant carries a ship or an answer time (on the wire).
        for (const op of full(JSON.parse(JSON.stringify(after)))) {
            if (op.unit) expect(Object.keys(op.unit).sort()).toEqual(['id', 'name']);
            for (const p of op.participants ?? []) { expect(p).not.toHaveProperty('ship'); expect(p).not.toHaveProperty('rsvpAt'); }
        }
    });

    it('the old answer did carry what is dropped (the comparison is not vacuous), and the rank stays', async () => {
        const [, staff] = VIEWERS[0];
        const { before, after, beforeCalls } = await oldAndNew(() => ops.getOperations(staff as never));
        // What the old select read: the whole unit, each participant's ship and answer time (the mapper reads none of it).
        const oldRows = beforeCalls.flatMap((c) => (c.rows ?? []) as ListOp[]);
        expect(oldRows.some((o) => o.unit && 'motto' in o.unit)).toBe(true);
        expect(oldRows.some((o) => (o.participants ?? []).some((p) => p.ship && p.rsvp_at))).toBe(true);
        const ranks = (list: unknown) => full(list).flatMap((o) => (o.participants ?? []).map((p) => (p.user as { rank?: unknown } | undefined)?.rank));
        expect(ranks(after).filter(Boolean).length).toBeGreaterThan(0);
        expect(ranks(after)).toEqual(ranks(before));
        // The old answer carried each of the four texts somewhere; the new sends none of them.
        const sent = full(JSON.parse(JSON.stringify(after))) as Array<Record<string, unknown>>;
        for (const k of DETAIL_TEXTS) {
            expect(full(before).some((o) => typeof (o as Record<string, unknown>)[k] === 'string'), k).toBe(true);
            expect(sent.some((o) => k in o), k).toBe(false);
        }
    });

    it('the ally reads the joint operations as the guests\' mirror, the same before and after', async () => {
        const [, ally] = VIEWERS[3];
        const { before, after } = await oldAndNew(() => ops.getOperations(ally as never));
        // The joint operations the ally may read (the classified one is not among them), each a mirror with its roster.
        expect(full(after).map((o) => o.id)).toEqual(full(before).map((o) => o.id));
        expect(full(after).length).toBeGreaterThan(0);
        for (const op of full(after)) expect(op.unit).toBeUndefined();
    });

    it.each(VIEWERS)('getOperationById and the board\'s verdict: deep-equal to the old select\'s for %s', async (_name, v) => {
        for (const n of [0, 3, 4, 14, 22]) {
            const id = `d0000000-0000-4000-8000-${String(n + 1).padStart(12, '0')}`;
            const byId = await oldAndNew(() => ops.getOperationById(id, v as never));
            expect(byId.after).toEqual(withoutDropped(byId.before));
            expect(JSON.stringify(byId.after)).toBe(JSON.stringify(withoutDropped(byId.before)));
            const verdict = await oldAndNew(() => ops.operationBoardVerdict(id, v as never));
            expect(verdict.after).toBe(verdict.before);
        }
    });

    it.each(VIEWERS)('Past: deep-equal to the old select\'s for %s', async (_name, v) => {
        const { before, after } = await oldAndNew(() => readPastOperations(v as never, { limit: 25, after: null }));
        expect(after).toEqual(withoutDropped(before));
        expect(JSON.stringify(after)).toBe(JSON.stringify(withoutDropped(before)));
    });

    it('reads N bytes, was M: a host operations manager\'s list of 50 operations, 6 on each roster', async () => {
        const [, staff] = VIEWERS[0];
        const { beforeCalls, afterCalls } = await oldAndNew(() => ops.getOperations(staff as never));
        // M, measured by this file on perf-w6/meter (e95f90d plus the meter): { calls: 2, body: 351726, gzip: 13167 }. N, about 17%
        // less: no unit but its id and name, no participant ship or answer time.
        expect(operationsBytes(afterCalls)).toEqual({ calls: 2, body: 278563, gzip: 10351 });
        // The old select, read here through the same reader, reads exactly M plus the same 600 B of `my_run` (the frozen string is
        // the base's select, sent with the grant embed the legs now read).
        expect(operationsBytes(beforeCalls)).toEqual({ calls: 2, body: 352326, gzip: 13190 });
    });

    it('reads N bytes, was M: one operation_update\'s by-id row and the board\'s verdict', async () => {
        const [, staff] = VIEWERS[0];
        const id = `d0000000-0000-4000-8000-${String(3).padStart(12, '0')}`;
        const byId = await oldAndNew(() => ops.getOperationById(id, staff as never));
        const verdict = await oldAndNew(() => ops.operationBoardVerdict(id, staff as never));
        // M, measured by this file on perf-w6/meter: each { calls: 1, body: 7049, gzip: 1325 } (the third operation's row: its unit and
        // a roster of six, three with a ship). N, about 19% less.
        const was = { calls: 1, body: 7061, gzip: 1333 };
        expect({ byId: operationsBytes(byId.afterCalls), verdict: operationsBytes(verdict.afterCalls) }).toEqual({ byId: { calls: 1, body: 5563, gzip: 1067 }, verdict: { calls: 1, body: 5563, gzip: 1067 } });
        expect({ byId: operationsBytes(byId.beforeCalls), verdict: operationsBytes(verdict.beforeCalls) }).toEqual({ byId: was, verdict: was });
    });
});
