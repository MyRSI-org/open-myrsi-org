import { describe, it, expect, vi, beforeEach } from 'vitest';
import { gzipSync } from 'node:zlib';

// =============================================================================
// A Concluded operation's detail in the waves an Active one takes. Opening a historic operation (operation:get_details,
// getFullOperationDetails) read, after the head and the children's wave, the debrief's seat log, then the comms record ("On
// the net"), then the split's settings (and, for By role weight, the seat log, the held seats and the seat roles, one after
// another), each waiting on the one before though none reads another's answer. They need only the head (its status, its times,
// its roster) and the viewer, so they now start in the children's wave; the split's own reads run beside its settings. Every
// gate is where it was: the verdict before any child, the comms record and the split for a reader in the host org alone, the
// split for an operation that tracks money alone; each part fails as it did.
//
// Measured (tests/helpers/statementWaves.ts over tests/helpers/fakePostgrest.ts with the select projected; 40 on the roster and
// 40 seats, 120 seat events, 12 lines on the net; By role weight adds the split's seat log, held seats and seat roles):
//   officer, Even:           18 statements in 7 waves -> 18 in 4 (an Active operation: 15 in 4)
//   member, Even:            21 statements in 9 waves -> 21 in 6 (an Active operation: 18 in 6)
//   officer, By role weight: 23 statements in 11 waves -> 23 in 4
// 16.1.0 reads who of the self-hosted allies is on it beside the children: one more statement each, in the same waves.
// The same statements, so the same bytes (48,554 B json for the officer's Even answer, before and after). The answer is
// the one the parts give read one after another, and each part failing alone fails as it did.
// Mutation-proved: the seat log, the comms record or the split's settings read after the children, or the split's seat
// roles after its settings, turns the wave counts red.
// The debrief's parts started beside the head, before the viewer's verdict, turns 'the verdict still comes first' red.
// =============================================================================

type Row = Record<string, unknown>;
type Fake = { supabase: { from(t: string): unknown }; tables: Record<string, Row[]>; project: boolean; logic: boolean; failOn(table: string, n: number, code?: string): void };
const h = vi.hoisted(() => ({ fake: null as null | Fake, asked: [] as string[] }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { heldFrom } = await import('./helpers/statementWaves');
    return {
        supabase: { from: heldFrom((table: string) => { h.asked.push(table); return h.fake!.supabase.from(table); }), rpc: async () => ({ data: null, error: null }) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
const { inWaves, waveOf, lastWaveOf } = await import('./helpers/statementWaves');
import type { HydratedOperation } from '../types';
const { getFullOperationDetails } = await import('../lib/db/ops');
const { getOperationDebrief } = await import('../lib/db/opDebrief');
const { readOperationCommsRecord } = await import('../lib/db/commsLog');
const { readSplitBasis } = await import('../lib/db/splitBasis');

const ORG = 'a0000000-0000-4000-8000-00000000000a';
const OP = 'd0000000-0000-4000-8000-000000000001';
const OFFICER = { id: 5, roleId: 3, organizationId: ORG, permissions: ['operations:view', 'operations:manage', 'request:dispatch'], clearanceLevel: { level: 3 }, limitingMarkers: [], rsiHandle: 'Me', name: 'Me' };
const MEMBER = { id: 100, roleId: 2, organizationId: ORG, permissions: ['operations:view'], clearanceLevel: { level: 1 }, limitingMarkers: [], rsiHandle: 'Mem', name: 'Member Name 0' };
const NP = 40, NSLOTS = 40, NLINES = 12;
const T0 = Date.parse('2026-12-01T18:00:00.000Z');
const M = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const START = iso(T0), END = iso(T0 + 180 * M);
const LOCKS = '2099-01-01T00:00:00.000Z';
const user = (i: number) => ({ id: 100 + i, name: `Member Name ${i}`, avatar_url: null, role_id: 2, organization_id: ORG, rank: { name: 'Lieutenant', icon_url: null } });

const opRow = (payoutMode: string): Row => ({
    id: OP, organization_id: ORG, name: 'Operation Hammerfall', type: 'Combat', description: 'Clear the outpost.', status: 'Concluded', is_special: false, tracks_uec: true, total_uec: 1000, total_costs: 0, clearance_level: 0, is_training: false, owner_id: 5, is_joint: false,
    created_at: START, updated_at: END, scheduled_start: START, active_start_time: START, active_end_time: END, debrief_locks_at: LOCKS, settled_at: null, split_basis: null, closed_hulls: [],
    comms_plan: [], closed_spans: [], additional_location_texts: [], payout_mode: payoutMode, situation: 'x', roe: 'y', commander_notes: 'z',
    owner: { id: 5, name: 'Me', avatar_url: null }, limiting_markers: [], unit: null, location: null, allied_orgs: [], series: null,
    participants: Array.from({ length: NP }, (_, i) => ({ operation_id: OP, user_id: 100 + i, role_requested: 'Pilot', ship_utilized: null, attendance_status: 'Attended', is_ready: true, joined_at: START, ship_id: null, rsvp_status: 'yes', rsvp_at: START, user_ship_id: null, live_status: null, payout_share_percent: null, payout_paid_at: null, payout_paid_by: null, user: user(i), ship: null })),
    log: [],
});

function seed(payoutMode = 'equal') {
    const f = makeFakePostgrest() as unknown as Fake;
    f.project = true;
    f.logic = true;
    f.tables.roles = ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: i + 1, organization_id: ORG, name, is_system: true }));
    f.tables.organizations = [{ id: ORG, features: { operations: { enabled: true }, alliances: { enabled: true } } }];
    f.tables.operations = [opRow(payoutMode)];
    f.tables.users = Array.from({ length: NP }, (_, i) => ({ ...user(i), deleted_at: null }));
    f.tables.operation_ship_slots = Array.from({ length: NSLOTS }, (_, i) => ({ id: 1000 + i, operation_id: OP, label: `Seat ${i}`, sort_order: i, parent_slot_id: null, seat_role: i % 2 ? 'Gunner' : 'Pilot', fleet_booking_id: null }));
    f.tables.operation_slot_assignments = [];
    // Each member claims a seat at go-live, releases it at the close and claims nothing else: 80 events, then 40 late claims
    // and releases on the first twenty seats.
    let id = 1;
    const events: Row[] = [];
    for (let i = 0; i < NP; i++) events.push({ id: id++, organization_id: ORG, operation_id: OP, kind: 'claim', user_id: 100 + i, slot_id: 1000 + i, created_at: iso(T0 + i * 1000) });
    for (let i = 0; i < 20; i++) events.push({ id: id++, organization_id: ORG, operation_id: OP, kind: 'release', user_id: 100 + i, slot_id: 1000 + i, created_at: iso(T0 + 60 * M + i * 1000) });
    for (let i = 0; i < 20; i++) events.push({ id: id++, organization_id: ORG, operation_id: OP, kind: 'claim', user_id: 100 + i, slot_id: 1000 + 20 + i, created_at: iso(T0 + 61 * M + i * 1000) });
    for (let i = 0; i < NP; i++) events.push({ id: id++, organization_id: ORG, operation_id: OP, kind: 'release', user_id: 100 + i, slot_id: i < 20 ? 1020 + i : 1000 + i, created_at: iso(T0 + 180 * M) });
    f.tables.operation_seat_events = events;
    f.tables.operation_comms_record = Array.from({ length: NLINES }, (_, i) => ({
        organization_id: ORG, operation_id: OP, source_line_id: `e0000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, at: iso(T0 + i * M), kind: 'joined', net_name: 'Command', from_net_name: null, actor_id: 100 + i, subject_id: null, reached: null, words: null,
    }));
    f.tables.settings = [{ organization_id: ORG, key: 'operationsConfig', value: { seatRoles: [{ label: 'Pilot', tenths: 15 }, { label: 'Gunner', tenths: 10 }], hullAllowancePercent: 0 } }];
    for (const t of ['operation_participants', 'operation_grants', 'operation_intents', 'operation_allied_orgs', 'operation_limiting_markers', 'operation_series', 'operation_phases', 'operation_schedule_entries', 'operation_tasks', 'operation_command_nodes', 'operation_board_elements', 'operation_logistics', 'operation_aar_entries', 'operation_locations', 'org_alliances', 'alliance_terms', 'operation_deputies', 'operation_guests', 'wiki_pages', 'permissions', 'role_permissions', 'fleet_bookings']) f.tables[t] ??= [];
    h.fake = f;
}

beforeEach(() => { seed(); });

async function measure(viewer: Row | undefined) {
    const { waves, answer } = await inWaves(() => getFullOperationDetails(OP, ORG, viewer as never));
    const json = JSON.stringify(answer);
    return { answer: answer as unknown as HydratedOperation, waves, statements: waves.flat().length, json: json.length, gzip: gzipSync(json).length };
}

/** The debrief and the split as the old read built them: off the answer's own rows, one read after another. */
async function sequentialParts(op: HydratedOperation) {
    const raw = h.fake!.tables.operations[0] as { payout_mode?: string | null; split_basis?: unknown; closed_hulls?: unknown };
    const holds = (h.fake!.tables.operation_slot_assignments as Array<{ user_id: number; slot_id: number; status: string }>)
        .filter((a) => a.status === 'assigned').map((a) => ({ userId: a.user_id, slotId: a.slot_id }));
    const debrief = await getOperationDebrief(ORG, {
        id: op.id, status: op.status, activeStartTime: op.activeStartTime ?? null, activeEndTime: op.activeEndTime ?? null,
        closedSpans: op.closedSpans ?? [], debriefLocksAt: op.debriefLocksAt ?? null,
        participants: op.participants.map((p) => ({ userId: p.userId, timeJoined: p.timeJoined })),
        slots: (op.shipSlots ?? []).map((s) => ({ id: s.id, label: s.label, parentSlotId: s.parentSlotId })),
        phases: (op.phases ?? []).map((p) => ({ status: p.status })),
        holds,
    });
    const record = await readOperationCommsRecord(ORG, op.id);
    debrief.onTheNet = record.lines;
    const splitBasis = await readSplitBasis(ORG, {
        id: op.id, status: op.status ?? null, payoutMode: raw.payout_mode ?? null, settledAt: op.settledAt ?? null,
        splitBasis: raw.split_basis ?? null, closedHulls: raw.closed_hulls ?? null, activeStartTime: op.activeStartTime ?? null,
        activeEndTime: op.activeEndTime ?? null, closedSpans: op.closedSpans ?? [], debriefLocksAt: op.debriefLocksAt ?? null,
    }, op.participants.map((p) => p.userId));
    return { debrief, splitBasis };
}

describe('a Concluded operation opens in about the waves of an Active one', () => {
    for (const [who, viewer, waves, statements] of [['officer', OFFICER, 4, 18], ['member', MEMBER, 6, 21]] as const) {
        it(`${who}: the seat log, the comms record and the split's settings are read in the children's wave`, async () => {
            const read = await measure(viewer);
            const children = waveOf(read.waves, 'operation_phases');
            expect(children).toBe(1);
            expect(waveOf(read.waves, 'operation_seat_events')).toBe(children);
            expect(waveOf(read.waves, 'operation_comms_record')).toBe(children);
            expect(waveOf(read.waves, 'settings')).toBe(children);
            // The seat log's page after its count, beside nothing else of the debrief.
            expect(lastWaveOf(read.waves, 'operation_seat_events')).toBe(children + 1);
            expect(read.waves.length).toBe(waves);
            expect(read.statements).toBe(statements);
            expect(read.answer.debrief?.facts).not.toBeNull();
            expect(read.answer.debrief?.onTheNet).toHaveLength(NLINES);
            expect(read.answer.splitBasis?.state).toBe('live');
        });
    }

    it('officer, By role weight: the split\'s seat log, held seats and seat roles go beside its settings', async () => {
        seed('role');
        const read = await measure(OFFICER);
        const children = waveOf(read.waves, 'operation_phases');
        expect(waveOf(read.waves, 'settings')).toBe(children);
        // The split's seat roles (a count, then the page) and its own seat log beside the settings, not after them.
        expect(lastWaveOf(read.waves, 'operation_ship_slots')).toBe(children + 1);
        expect(lastWaveOf(read.waves, 'operation_seat_events')).toBe(children + 1);
        expect(read.waves.length).toBe(4);
        expect(read.statements).toBe(23);
        expect(read.answer.splitBasis?.state).toBe('live');
    });
});

describe('the verdict still comes first', () => {
    // An outsider: a member off the roster, of the host org. The debrief's parts start after the viewer's verdict, never beside
    // the head: a hidden operation and a PIN stub read none of them (nor any child).
    const OUTSIDER = { ...MEMBER, id: 999, rsiHandle: 'Out', name: 'Outsider' };
    for (const [what, patch, expectAnswer] of [
        ['hidden (over their clearance)', { clearance_level: 5 }, (a: unknown) => expect(a).toBeNull()],
        ['a PIN stub', { is_special: true }, (a: unknown) => expect(a).toMatchObject({ withheld: 'code' })],
    ] as const) {
        it(`${what}: no seat log, comms record or settings is read`, async () => {
            for (const mode of ['equal', 'role']) {
                seed(mode);
                Object.assign(h.fake!.tables.operations[0], patch);
                h.asked = [];
                // Every statement built is counted, sent or not (a read started beside the verdict and dropped is still a read).
                const read = await measure(OUTSIDER);
                expectAnswer(read.answer);
                await new Promise((r) => setImmediate(r));
                for (const t of ['operation_phases', 'operation_seat_events', 'operation_comms_record', 'settings', 'operation_ship_slots']) {
                    expect(h.asked).not.toContain(t);
                }
            }
        });
    }
});

describe('the answer is the sequential one', () => {
    for (const mode of ['equal', 'role', 'custom']) {
        it(`${mode}: the debrief, On the net and the split equal the parts read one after another`, async () => {
            seed(mode);
            const op = await getFullOperationDetails(OP, ORG) as HydratedOperation;
            const parts = await sequentialParts(op);
            expect(op.debrief).toEqual(parts.debrief);
            expect(op.splitBasis).toEqual(parts.splitBasis);
            expect(op.splitBasis?.state).toBe('live');
        });
    }
});

describe('each part fails as it did, alone', () => {
    const whole = async (viewer: Row | undefined) => (await measure(viewer)).answer;

    for (const [who, viewer] of [['officer', OFFICER], ['member', MEMBER], ['no viewer', undefined]] as const) {
        it(`${who}: a seat log that cannot be read withholds the facts; On the net and the split stand`, async () => {
            for (let n = 1; n <= 3; n++) h.fake!.failOn('operation_seat_events', n);
            const op = await whole(viewer);
            expect(op.debrief).toMatchObject({ logged: false, vouched: false, facts: null, whoFlew: [], neverSeated: [] });
            expect(op.debrief?.onTheNet).toHaveLength(NLINES);
            expect(op.splitBasis?.state).toBe('live');
        });

        it(`${who}: a comms record that cannot be read is null, never empty; the facts and the split stand`, async () => {
            h.fake!.failOn('operation_comms_record', 1);
            const op = await whole(viewer);
            expect(op.debrief?.onTheNet).toBeNull();
            expect(op.debrief?.facts).not.toBeNull();
            expect(op.splitBasis?.state).toBe('live');
        });

        it(`${who}: settings that cannot be read leave the split unread; the debrief stands`, async () => {
            h.fake!.failOn('settings', 1);
            const op = await whole(viewer);
            expect(op.splitBasis).toEqual({ state: 'unread' });
            expect(op.debrief?.facts).not.toBeNull();
            expect(op.debrief?.onTheNet).toHaveLength(NLINES);
        });
    }

    it('By role weight: a seat log that cannot be read leaves the facts withheld and the split unread, as before', async () => {
        seed('role');
        for (let n = 1; n <= 4; n++) h.fake!.failOn('operation_seat_events', n);
        const op = await whole(OFFICER);
        expect(op.debrief?.facts).toBeNull();
        expect(op.splitBasis).toEqual({ state: 'unread' });
        expect(op.debrief?.onTheNet).toHaveLength(NLINES);
    });

    it('By role weight: settings that cannot be read are unread though the seats were read beside them', async () => {
        seed('role');
        h.fake!.failOn('settings', 1);
        const op = await whole(OFFICER);
        expect(op.splitBasis).toEqual({ state: 'unread' });
        expect(op.debrief?.facts).not.toBeNull();
    });

    it('an operation that tracks no money reads no settings, and a settled one only its kept basis', async () => {
        h.fake!.tables.operations[0].tracks_uec = false;
        const untracked = await measure(OFFICER);
        expect(waveOf(untracked.waves, 'settings')).toBe(-1);
        expect(untracked.answer.splitBasis).toBeUndefined();
        seed('role');
        Object.assign(h.fake!.tables.operations[0], { settled_at: END, split_basis: null });
        const settled = await measure(OFFICER);
        expect(waveOf(settled.waves, 'settings')).toBe(-1);
        expect(settled.answer.splitBasis).toEqual({ state: 'none_before_041' });
    });
});
