// The Operations rework's server tests: one world for tests/opIntent, tests/opSeatAsk and tests/opAllyOfficer, over
// tests/fixtures/m02Fake.ts and 015's seat functions (tests/fixtures/m02Seats.ts). Each test file mocks the session, the
// realtime emit, the module switch, the Client check, the member lookup, the permission holders and the notices exactly
// as tests/opM02Dispatch.test.ts does, and drives the REAL dispatcher (api/services.ts): every payload below tries to
// forge the actor and the org, and loses.
import type { Row } from './m02Fake';

export const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
export const ALLY = 'bbbbbbbb-0000-4000-8000-000000000002';
export const THIRD = 'cccccccc-0000-4000-8000-000000000003';
export const CLIENT_ROLE = 99;

export const OP = {
    sched: '10000000-0000-4000-8000-000000000001', // Scheduled, joint with ALLY (accepted)
    active: '10000000-0000-4000-8000-000000000003', // Active, joint with ALLY (accepted)
    done: '10000000-0000-4000-8000-000000000004', // Concluded
    draft: '10000000-0000-4000-8000-000000000002', // Planning
    pin: '10000000-0000-4000-8000-000000000006', // PIN (is_special)
    full: '10000000-0000-4000-8000-000000000008', // Room for 1, one on it
};

export const SEAT = { open: 501, ask: 502, askB: 503, liveOpen: 541, liveAsk: 542, draft: 531 };

const MANAGE = ['operations:view', 'operations:manage', 'operations:create'];
const VIEW = ['operations:view'];
export const USERS: Record<number, Row> = {
    1: { id: 1, name: 'Cmdr', organizationId: ORG, roleId: 2, permissions: MANAGE },
    2: { id: 2, name: 'Member', organizationId: ORG, roleId: 3, permissions: VIEW },
    3: { id: 3, name: 'Member Two', organizationId: ORG, roleId: 3, permissions: VIEW },
    4: { id: 4, name: 'Ally officer', organizationId: ALLY, roleId: 12, permissions: MANAGE },
    5: { id: 5, name: 'Client', organizationId: ORG, roleId: CLIENT_ROLE, permissions: [...MANAGE] },
    6: { id: 6, name: 'Deputy', organizationId: ORG, roleId: 3, permissions: VIEW },
    9: { id: 9, name: 'Ally member', organizationId: ALLY, roleId: 13, permissions: VIEW },
    10: { id: 10, name: 'Third-org officer', organizationId: THIRD, roleId: 22, permissions: MANAGE },
};
/** Who holds operations:view in their own org (the gate's answer the seat and roster pickers ask). */
export const VIEWERS = [1, 2, 3, 4, 6, 9, 10];
/** Who holds operations:manage, by org (the seat request's owed-work audience). */
export const MANAGERS: Record<string, number[]> = { [ORG]: [1], [ALLY]: [4], [THIRD]: [10] };

const HOUR = 3600_000;
export const iso = (h: number) => new Date(Date.now() + h * HOUR).toISOString();
export const participant = (op: string, userId: number, extra: Row = {}): Row => ({
    operation_id: op, user_id: userId, attendance_status: 'Registered', is_ready: false, rsvp_status: 'Accepted', joined_at: iso(-48), ...extra,
});
export function opRow(id: string, extra: Row = {}): Row {
    return {
        id, organization_id: ORG, owner_id: 1, name: `Op ${id.slice(-2)}`, type: 'PvE', status: 'Scheduled',
        description: 'Take the outpost.', comms_plan: [{ id: 'n1', label: 'Command' }], is_special: false, join_code: 'SECRET',
        commander_notes: 'Staff only.', clearance_level: 0, is_joint: false, payout_mode: 'equal', max_participants: null,
        scheduled_start: iso(24), scheduled_end: iso(27), active_start_time: null, active_end_time: null,
        debrief_locks_at: null, settled_at: null, created_at: iso(-72), updated_at: iso(-72), total_uec: 0, total_costs: 0,
        limiting_markers: [], allied_orgs: [], participants: [], owner: { id: 1, name: 'Cmdr' }, log: [],
        ...extra,
    };
}
const slot = (id: number, op: string, label: string, capacity: number, askFirst = false): Row => ({
    id, operation_id: op, parent_slot_id: null, ship_id: null, fleet_booking_id: null, label, capacity, ask_first: askFirst,
});

export function seed(): Record<string, Row[]> {
    return {
        operations: [
            opRow(OP.sched, { is_joint: true }),
            opRow(OP.active, { status: 'Active', is_joint: true, active_start_time: iso(-2) }),
            opRow(OP.done, { status: 'Concluded', active_start_time: iso(-30), active_end_time: iso(-26), debrief_locks_at: iso(24 * 10) }),
            opRow(OP.draft, { status: 'Planning' }),
            opRow(OP.pin, { is_special: true, join_code: 'X1' }),
            opRow(OP.full, { max_participants: 1 }),
        ],
        operation_allied_orgs: [
            { id: 1, operation_id: OP.sched, organization_id: ALLY, accepted: true },
            { id: 2, operation_id: OP.active, organization_id: ALLY, accepted: true },
        ],
        operation_participants: [
            participant(OP.sched, 1),
            participant(OP.active, 2),
            participant(OP.done, 2),
            participant(OP.full, 1),
        ],
        operation_intents: [
            { operation_id: OP.sched, organization_id: ORG, user_id: 3, intent: 'maybe', updated_at: iso(-1), member: { name: 'Member Two', avatar_url: null } },
        ],
        operation_ship_slots: [
            slot(SEAT.open, OP.sched, 'Open seat', 2),
            slot(SEAT.ask, OP.sched, 'Ask seat', 1, true),
            slot(SEAT.askB, OP.sched, 'Second ask seat', 2, true),
            slot(SEAT.liveOpen, OP.active, 'Live seat', 2),
            slot(SEAT.liveAsk, OP.active, 'Live ask seat', 1, true),
            slot(SEAT.draft, OP.draft, 'Draft seat', 2),
        ],
        operation_slot_assignments: [],
        operation_grants: [
            { id: 1, organization_id: ORG, operation_id: OP.sched, user_id: 6, scope: 'run' },
            { id: 2, organization_id: ORG, operation_id: OP.active, user_id: 6, scope: 'run' },
            { id: 3, organization_id: ORG, operation_id: OP.draft, user_id: 6, scope: 'run' },
        ],
        operation_seat_events: [],
        operation_log_entries: [],
        operation_phases: [],
        operation_aar_entries: [],
        operation_reminders: [],
        operation_board_elements: [],
        fleet_bookings: [],
        settings: [],
        users: Object.values(USERS).map((u) => ({ id: u.id, organization_id: u.organizationId, role_id: u.roleId, deleted_at: null, name: u.name })),
        operation_limiting_markers: [],
        // The operation notices' read gate (operations:view), for the roles the seed's members sit in.
        permissions: [{ id: 1, name: 'operations:view' }],
        role_permissions: [2, 3, 12, 13, 22].map((role_id) => ({ role_id, permission_id: 1 })),
    };
}

export function mockRes() {
    const res: Record<string, unknown> & { statusCode: number; body: Record<string, unknown> | undefined } = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: Record<string, unknown>) => { res.body = b; return res; };
    res.setHeader = () => res;
    res.getHeader = () => undefined;
    return res;
}

/** The session for `userId` (the dispatcher's user and context), as the harness's `h` holds them. */
export function sessionOf(userId: number): { user: Record<string, unknown>; ctx: Record<string, unknown> } {
    const u = USERS[userId];
    return {
        user: { ...u, auth_user_id: `auth-${userId}`, role: u.roleId === CLIENT_ROLE ? 'Client' : 'Member', tokensValidFrom: null },
        ctx: { type: 'TENANT', organizationId: u.organizationId, ownerId: 'portal-owner', slug: 'org' },
    };
}
