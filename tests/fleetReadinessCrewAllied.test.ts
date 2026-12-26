// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Readiness test 4 over the REAL Operations read: allied crew by guest label, nothing of their Academy read
// =============================================================================
// tests/fleetReadinessCrew.test.ts stands a fixture in for Operations' read. A host hull is on the operation (its element
// holds it), with an ally's member seated on it. Test 4 names them by their guest label and reads no certificate table of
// anyone's, and none of the detail read's other children.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => {
    const w = await import('./fixtures/opGuestWorld');
    return { supabase: w.world.supabase, handleSupabaseError: w.handleSupabaseError };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, generation: () => 0, setIfCurrent: () => false, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined, clear: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { world, resetOpGuestWorld, HOST, OP, U, ROLE, VIEWER, LEAKS, idLeak } = await import('./fixtures/opGuestWorld');
const readiness = await import('../lib/db/fleetReadiness');
const { getFullOperationDetails } = await import('../lib/db/ops');
import type { User } from '../types';

const HOUR = 3_600_000;
const HULL_ID = 910;
const BOOKING = 'b1000000-0000-4000-8000-0000000000b1';
const ANOTHER_OP = 'd0000000-0000-4000-8000-0000000000d9';
const officer = { ...VIEWER.hostStaff, permissions: ['fleet:view', 'fleet:manage_own', 'fleet:manage', 'operations:view', 'operations:manage'], clearanceLevel: { level: 0 }, limitingMarkers: [] };
const CERTIFICATE_TABLES = /certif|academy|enrol|course/;
const DETAIL_ONLY_TABLES = ['operation_phases', 'operation_schedule_entries', 'operation_tasks', 'operation_command_nodes', 'operation_board_elements', 'operation_logistics', 'operation_aar_entries', 'operation_locations', 'operation_intents'];

let win: { startMs: number; endMs: number };

beforeEach(() => {
    resetOpGuestWorld();
    for (const o of world.rows.organizations) if (o.id === HOST) o.features = { academy: { enabled: true } };
    const now = Date.now();
    win = { startMs: now + HOUR, endMs: now + 4 * HOUR };
    const at = (ms: number) => new Date(ms).toISOString();
    world.rows.user_ships = [{
        id: HULL_ID, organization_id: HOST, user_id: U.hana, ship_id: 1, custom_name: 'LANCER', loadout_notes: null, status: 'Active', is_primary: false,
        created_at: at(now - 24 * HOUR), updated_at: at(now - 24 * HOUR), claim_level: 'visible', condition: 'flyable', berth_id: null,
        cover_until: null, cover_lti: true, cover_told: 0, org_owned: false, lent_out: false, in_storage: false, archived_at: null, archive_reason: null,
        ship: { id: 1, name: 'Cutlass Red', manufacturer: 'Drake', role: 'Medical', career: 'Support', size: 'small', crew_min: 1, crew_max: 2, cargo_capacity: 0, image_url: null },
        owner: { id: U.hana, name: 'Hana Host', avatar_url: null, role_id: ROLE.hostMember, deleted_at: null },
    }];
    // The element "Pilot" (two places, Alice's held, Bob's an ask) holds LANCER on the operation's own booking.
    world.rows.fleet_bookings = [{
        id: BOOKING, organization_id: HOST, user_ship_id: HULL_ID, holder_kind: 'operation', holder_id: OP, state: 'held',
        starts_at: at(win.startMs), ends_at: at(win.endMs), requested_until: null, created_by: U.hana,
    }];
    world.rows.operation_ship_slots[0].fleet_booking_id = BOOKING;
});

const rowOf = async () => {
    const out = await readiness.readReadiness(HOST, officer, win, Date.now(), OP);
    if (out.rows.status !== 'ok') throw new Error('readiness unavailable');
    return out.rows.rows.find((r) => r.hull.id === HULL_ID);
};

describe('readReadiness with op=, over the real Operations read', () => {
    it('the fixture is a live case: the full detail read DOES read the ally\'s certificates (the picks are made)', async () => {
        world.reads = [];
        await getFullOperationDetails(OP, HOST, officer as unknown as User);
        expect(world.reads.filter((t) => CERTIFICATE_TABLES.test(t))).toEqual(expect.arrayContaining(['operation_guest_certifications', 'alliance_shared_certifications', 'certifications', 'user_certifications']));
    });

    it('allied crew by guest label, not assessed; no certificate table is read, nor any child the seats do not need', async () => {
        world.reads = [];
        const row = await rowOf();
        expect(row?.crew).toEqual({
            state: 'assessed', met: false, seatless: false,
            open: [{ slotId: 50, label: 'Pilot', open: 1 }],
            lacking: [],
            allied: [{ slotId: 50, label: 'Pilot', handle: 'Sparrow', orgCode: 'ALLIEDWING' }],
        });
        // Its own booking for the operation is its commitment to the window: Crew short is what fails it, not Booked.
        expect(row?.failures).toEqual(['crew_short']);
        expect(row?.clash).toBeNull();
        expect(world.reads.filter((t) => CERTIFICATE_TABLES.test(t))).toEqual([]);
        for (const t of DETAIL_ONLY_TABLES) expect(world.reads, t).not.toContain(t);
        // Nothing of the ally's member but the label: no name, avatar, rank or id; the ask (Bob) is not read as a seat.
        const crew = JSON.stringify(row?.crew);
        for (const leak of LEAKS[U.alice]) expect(crew).not.toContain(leak);
        expect(crew).not.toMatch(idLeak(U.alice));
        expect(crew).not.toContain(String(U.bob));
    });

    it('Free does not change with the Academy\'s switch: the operation\'s own booking is no clash to a viewer who reads it in full', async () => {
        const deputy = { id: U.hugo, organizationId: HOST, roleId: ROLE.hostMember, name: 'Hugo Host', permissions: ['fleet:view', 'fleet:manage_own', 'fleet:manage', 'operations:view'], clearanceLevel: { level: 0 }, limitingMarkers: [] };
        const rostered = { ...deputy, id: 777, name: 'Rory Roster' };
        const op = world.rows.operations[0] as Record<string, unknown>;
        const check = async (viewer: unknown, academy: boolean) => {
            for (const o of world.rows.organizations) if (o.id === HOST) o.features = academy ? { academy: { enabled: true } } : {};
            world.reads = [];
            const out = await readiness.readReadiness(HOST, viewer as never, win, Date.now(), OP);
            const row = out.rows.status === 'ok' ? out.rows.rows.find((r) => r.hull.id === HULL_ID) : undefined;
            // With the Academy off the open seats are still counted, so the hull is still short of crew.
            expect(row?.failures, `academy ${academy}`).toEqual(['crew_short']);
            expect(row?.clash, `academy ${academy}`).toBeNull();
            if (!academy) expect(row?.crew).toMatchObject({ state: 'assessed', certificatesUnchecked: true });
        };
        // A visible operation, its staff.
        for (const academy of [true, false]) await check(officer, academy);
        // A PIN operation read as a deputy (Hugo holds a run grant): operationRefsFor calls it hidden, the seats read does not.
        op.is_special = true;
        for (const academy of [true, false]) await check(deputy, academy);
        // A draft read from its roster.
        op.is_special = false;
        op.status = 'Planning';
        op.participants = [...(op.participants as unknown[]), { operation_id: OP, user_id: 777, user: { id: 777, name: 'Rory Roster', avatar_url: null, role_id: ROLE.hostMember, organization_id: HOST, rank: null } }];
        world.rows.users.push({ id: 777, organization_id: HOST, name: 'Rory Roster', role_id: ROLE.hostMember, deleted_at: null, avatar_url: null });
        for (const academy of [true, false]) await check(rostered, academy);
    });

    it('no oracle by op=: a draft the viewer neither runs nor is on the roster of keeps its own booking Booked, its holder unsaid, and no seat is read', async () => {
        (world.rows.operations[0] as Record<string, unknown>).status = 'Planning';
        const outsider = { id: 778, organizationId: HOST, roleId: ROLE.hostMember, name: 'Otto', permissions: ['fleet:view', 'fleet:manage_own', 'fleet:manage', 'operations:view'], clearanceLevel: { level: 0 }, limitingMarkers: [] };
        for (const academy of [true, false]) {
            for (const o of world.rows.organizations) if (o.id === HOST) o.features = academy ? { academy: { enabled: true } } : {};
            world.reads = [];
            const out = await readiness.readReadiness(HOST, outsider as never, win, Date.now(), OP);
            const row = out.rows.status === 'ok' ? out.rows.rows.find((r) => r.hull.id === HULL_ID) : undefined;
            expect(row?.crew).toEqual({ state: 'not_assessed', reason: 'op_withheld' });
            expect(row?.failures, `academy ${academy}`).toEqual(['booked']);
            expect(row?.clash?.operation, `academy ${academy}`).toEqual({ visible: false });
            for (const t of ['operation_ship_slots', 'operation_slot_assignments']) expect(world.reads, t).not.toContain(t);
        }
    });

    it('a hull held for another operation reads its booking as Booked, and is not on this one', async () => {
        world.rows.operation_ship_slots[0].fleet_booking_id = null;
        world.rows.fleet_bookings[0].holder_id = ANOTHER_OP;
        const row = await rowOf();
        expect(row?.failures).toEqual(['booked']);
        expect(row?.crew).toEqual({ state: 'not_assessed', reason: 'not_on_operation' });
    });
});
