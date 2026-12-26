// Every sensitive column is populated with a marker string, so a test can scan the wire for the
// string rather than for a key it expects.

import { toUser } from '../../lib/db/mappers';
import { encodeWeek } from '../../lib/memberProfile';
import type { User } from '../../types';
import type { RecordDbState, Row } from './personnelRecordDb';

export const ORG = 'org-1';
export const OTHER_ORG = 'org-2';
export const CLIENT_ROLE = 1;
export const MEMBER_ROLE = 2;
export const HR_ROLE = 5;

export const SUBJECT = 20;
export const PEER = 30;
export const HR = 40;
export const CLIENT_SUBJECT = 50;
export const DEPARTED = 60;
export const FOREIGN = 70;
export const DISPATCHER = 80;

/** Strings that must never reach a viewer who is not entitled to them. */
export const SECRET = {
    adminNote: 'ADMIN-NOTE-7f3a',
    personnelNote: 'PERSONNEL-NOTE-2b9c',
    discordId: '998877665544332211',
    watermark: '2019-02-03T04:05:06.789Z',
    voice: 'radio-req-SR-secret',
    zone: 'Europe/London',
    rsiCode: 'RSI-CODE-9911',
    hiddenIntro: 'HIDDEN-INTRO-4d1e',
    reputation: 88,
};

export const MEMBER_PERMS = ['user:view:roster', 'user:toggle_duty', 'request:accept', 'hr:view', 'operations:view', 'intel:view'];

/** A users row as USER_SELECT_QUERY returns it (toUser's input), every sensitive column set. */
export function fullUserRow(id: number, over: Row = {}): Row {
    const perms = (over.__perms as string[] | undefined) ?? MEMBER_PERMS;
    const roleId = (over.role_id as number | undefined) ?? MEMBER_ROLE;
    const row: Row = {
        id,
        organization_id: ORG,
        created_at: '2021-07-14T10:00:00.000Z',
        discord_id: `${SECRET.discordId}-${id}`,
        name: `Discord ${id}`,
        display_name: null,
        avatar_url: `https://cdn.example/${id}.png`,
        rsi_handle: `Handle${id}`,
        reputation: SECRET.reputation,
        role_id: roleId,
        rank_id: 3,
        unit_id: 11,
        clearance_level_id: 2,
        job_title: 'Pilot',
        is_duty: false,
        admin_notes: `${SECRET.adminNote}-${id}`,
        personnel_notes: `${SECRET.personnelNote}-${id}`,
        voice_channel_name: SECRET.voice,
        deleted_at: null,
        rsi_handle_pending: null,
        rsi_verification_code: SECRET.rsiCode,
        probation_start: null,
        probation_end: '2026-10-01',
        timezone: SECRET.zone,
        date_format: 'iso_24h',
        is_affiliate: false,
        is_vip: false,
        tenure_start_date: null,
        tokens_valid_from: SECRET.watermark,
        home_layout: null,
        role: { id: roleId, name: 'Member', role_permissions: perms.map((name) => ({ permission: { name } })) },
        rank: { id: 3, name: 'Petty Officer', icon_url: 'https://cdn.example/rank3.png', sort_order: 3 },
        unit: { id: 11, name: 'Rescue 3', parent_unit_id: null, sort_order: 1, leader_id: HR, is_restricted: false },
        // 028 nulled the two slots; positions are the member's holdings (two open, one ended).
        holdings: [
            { id: 1, started_at: '2026-01-01T00:00:00.000Z', ended_at: null, position: { id: 21, name: 'Flight Lead', description: null, icon: null, department: null } },
            { id: 2, started_at: '2026-02-01T00:00:00.000Z', ended_at: null, position: { id: 22, name: 'Medic', description: null, icon: null, department: null } },
            { id: 3, started_at: '2025-01-01T00:00:00.000Z', ended_at: '2025-06-01T00:00:00.000Z', position: { id: 23, name: 'Gunner', description: null, icon: null, department: null } },
        ],
        clearance_level: { id: 2, level: 3, name: 'SECRET', description: null },
        limiting_markers: [{ marker: { id: 3, name: 'No foreign', code: 'NOFORN', description: 'x', sync_restricted: false } }],
        specializations: [{ specialization: { id: 6, name: 'Search', description: null, icon: 'fa-search', image_url: null } }],
        certifications: [
            { awarded_at: '2025-03-01T00:00:00.000Z', awardedBy: { id: HR, name: 'Discord 40', display_name: 'Vale', avatar_url: null }, certification: { id: 61, name: 'Basic Flight', description: null, icon: 'fa-plane', image_url: null } },
        ],
        commendations: [
            { id: 901, awarded_at: '2025-01-01T00:00:00.000Z', reason: 'Held the line.', awardedBy: { id: HR, name: 'Discord 40', display_name: 'Vale', avatar_url: null }, commendation: { id: 71, name: 'Rescue Star', description: null, icon: null, image_url: null } },
            { id: 902, awarded_at: '2026-02-01T00:00:00.000Z', reason: 'Brought them home.', awardedBy: { id: HR, name: 'Discord 40', display_name: 'Vale', avatar_url: null }, commendation: { id: 72, name: 'Long Haul', description: null, icon: null, image_url: null } },
        ],
        conductRecord: [
            { id: 5, type: 'Warning', reason: 'CONDUCT-REASON-1', created_at: '2025-05-01T00:00:00.000Z', enteredBy: { id: HR, name: 'Discord 40', display_name: 'Vale', avatar_url: null } },
        ],
        profile: { callsign: 'Kestrel' },
    };
    for (const [k, v] of Object.entries(over)) if (k !== '__perms') row[k] = v;
    if (over.__perms || over.role_id) {
        row.role = { id: roleId, name: 'Role', role_permissions: perms.map((name) => ({ permission: { name } })) };
    }
    return row;
}

/** The viewer as the handler holds it: getUserById → toUser. */
export function viewerOf(row: Row): User {
    const u = toUser(row as unknown as Parameters<typeof toUser>[0]);
    if (!u) throw new Error('fixture: toUser returned nothing');
    return u;
}

export const VIEWERS = {
    self: () => fullUserRow(SUBJECT),
    peer: () => fullUserRow(PEER, { clearance_level: { id: 1, level: 2, name: 'CONF', description: null } }),
    hr: () => fullUserRow(HR, {
        role_id: HR_ROLE,
        __perms: ['user:view:roster', 'hr:view', 'hr:recruiter', 'user:manage:conduct_record', 'admin:user:manage_clearance', 'operations:view', 'user:manage:personnel_notes', 'admin:user:update'],
    }),
    dispatcher: () => fullUserRow(DISPATCHER, {
        role_id: 3,
        __perms: ['user:view:roster', 'request:dispatch', 'operations:view', 'operations:manage'],
        clearance_level: null,
        limiting_markers: [],
    }),
    /** A staff role with nothing that re-adds a gated field: roster access only. */
    rosterOnly: () => fullUserRow(31, { role_id: 6, __perms: ['user:view:roster'], clearance_level: null, limiting_markers: [] }),
    /** A member role with no staff view permission at all. */
    noStaff: () => fullUserRow(32, { role_id: 7, __perms: ['request:create'] }),
    /** A Client whose role drifted a staff grant (the lock covers the tenant write path only). */
    client: () => fullUserRow(CLIENT_SUBJECT, { role_id: CLIENT_ROLE, __perms: ['user:view:roster', 'request:create'] }),
};

const op = (id: string, over: Row): Row => ({
    id, organization_id: ORG, name: `Op ${id}`, status: 'Concluded', created_at: '2026-01-01T00:00:00.000Z',
    owner_id: 1, clearance_level: 0, ...over,
});

/** Seed the org: the subject, the other people, their history, profile, requests and operations. */
export function seedRecordOrg(state: RecordDbState, fullUserSelect: string): void {
    state.fullUserSelect = fullUserSelect;
    state.fullUserRows = [
        fullUserRow(SUBJECT),
        VIEWERS.peer(), VIEWERS.hr(), VIEWERS.dispatcher(), VIEWERS.rosterOnly(), VIEWERS.noStaff(),
        fullUserRow(CLIENT_SUBJECT, { role_id: CLIENT_ROLE, __perms: ['request:create'] }),
        fullUserRow(DEPARTED, { deleted_at: '2026-05-01T00:00:00.000Z' }),
        fullUserRow(FOREIGN, { organization_id: OTHER_ORG }),
    ];
    // Plain users rows: the embeds' people (actors) and the profile writer's member read.
    state.tables.users = state.fullUserRows.map((r) => ({
        id: r.id, organization_id: r.organization_id, role_id: r.role_id, deleted_at: r.deleted_at,
        name: r.name, display_name: r.id === HR ? 'Vale' : r.display_name, avatar_url: r.avatar_url, timezone: r.timezone,
    }));
    state.tables.users.push({ id: 99, organization_id: OTHER_ORG, role_id: 2, deleted_at: null, name: 'Outsider', display_name: null, avatar_url: null, timezone: null });
    // The four system roles, seed order (getSystemRoles reads is_system + id order): Client first.
    state.tables.roles = [
        { id: CLIENT_ROLE, organization_id: ORG, name: 'Client', is_system: true },
        { id: MEMBER_ROLE, organization_id: ORG, name: 'Member', is_system: true },
        { id: 3, organization_id: ORG, name: 'Dispatcher', is_system: true },
        { id: 4, organization_id: ORG, name: 'Admin', is_system: true },
        { id: HR_ROLE, organization_id: ORG, name: 'HR', is_system: false },
        // The viewers' own roles (rosterOnly, noStaff): every member's role row exists (users.role_id's foreign key), which the
        // history page's subject read joins (`role:roles!inner`).
        { id: 6, organization_id: ORG, name: 'Roster', is_system: false },
        { id: 7, organization_id: ORG, name: 'Recruit', is_system: false },
    ];
    state.tables.organizations = [{ id: ORG, features: {} }, { id: OTHER_ORG, features: {} }];

    state.tables.member_record_events = [
        { id: 'e1', organization_id: ORG, user_id: SUBJECT, kind: 'rank', seat: null, field: null, from_label: 'Crewman', to_label: 'Petty Officer', actor_user_id: HR, actor_system: null, source: 'admin', created_at: '2026-09-26T10:00:00.000Z' },
        { id: 'e2', organization_id: ORG, user_id: SUBJECT, kind: 'unit', seat: null, field: null, from_label: 'Logistics 2', to_label: 'Rescue 3', actor_user_id: null, actor_system: 'hr_transfer', source: 'hr_transfer', created_at: '2026-09-26T11:00:00.000Z' },
        { id: 'e3', organization_id: ORG, user_id: SUBJECT, kind: 'profile', seat: null, field: 'intro', from_label: null, to_label: null, actor_user_id: 99, actor_system: null, source: 'profile_clear', created_at: '2026-09-26T12:00:00.000Z' },
        { id: 'e9', organization_id: OTHER_ORG, user_id: SUBJECT, kind: 'rank', seat: null, field: null, from_label: 'X', to_label: 'Y', actor_user_id: 99, actor_system: null, source: 'admin', created_at: '2026-09-26T13:00:00.000Z' },
        { id: 'e5', organization_id: ORG, user_id: PEER, kind: 'rank', seat: null, field: null, from_label: 'A', to_label: 'B', actor_user_id: HR, actor_system: null, source: 'admin', created_at: '2026-09-26T14:00:00.000Z' },
    ];
    // The HR half of the record's history is the holdings themselves (the view drops an unlinked one); the view carries
    // the Government half only.
    state.tables.user_hr_position_history = [
        { id: 1, organization_id: ORG, user_id: SUBJECT, position_id: 21, position_label: 'Flight Lead', started_at: '2026-01-01T00:00:00.000Z', ended_at: null, end_reason: null, assigned_by: HR, reason: null, created_at: '2026-01-01T00:00:00.000Z' },
    ];
    state.tables.user_position_history_unified = [];
    state.tables.member_profiles = [
        {
            user_id: SUBJECT, organization_id: ORG, callsign: 'Kestrel',
            intro: SECRET.hiddenIntro, intro_shown: false,
            week_days: encodeWeek([1, 1, 0, 0, 2, 1, 1]), week_note: 'Evenings', week_shown: true,
            tz_shown: true, updated_at: '2026-09-01T00:00:00.000Z', updated_by: SUBJECT,
        },
    ];
    // The record counts and lists a COMPLETED request with a close time: r1 and r2 are, r3 (still
    // Accepted) is not, and rx is another org's.
    state.tables.service_requests = [
        { id: 'r1', organization_id: ORG, service_type: 'Rescue', status: 'Success', updated_at: '2026-09-01T00:00:00.000Z', closed_at: '2026-09-01T00:00:00.000Z', location: 'LOC-SECRET', client_id: 50, client_rating: 5 },
        { id: 'r2', organization_id: ORG, service_type: 'Refuel', status: 'Failed', updated_at: '2026-09-02T00:00:00.000Z', closed_at: '2026-09-02T00:00:00.000Z', location: 'LOC-SECRET', client_id: 50, client_rating: 1 },
        { id: 'r3', organization_id: ORG, service_type: 'Escort', status: 'Accepted', updated_at: '2026-09-03T00:00:00.000Z', location: 'LOC-SECRET', client_id: 50, client_rating: null },
        { id: 'rx', organization_id: OTHER_ORG, service_type: 'Rescue', status: 'Success', updated_at: '2026-09-04T00:00:00.000Z', closed_at: '2026-09-04T00:00:00.000Z', location: 'LOC-SECRET', client_id: 99, client_rating: 4 },
    ];
    state.tables.request_responders = [
        { request_id: 'r1', user_id: SUBJECT, created_at: '2026-08-01T00:00:00.000Z' },
        { request_id: 'r2', user_id: SUBJECT, created_at: '2026-08-02T00:00:00.000Z' },
        { request_id: 'r3', user_id: SUBJECT, created_at: '2026-08-03T00:00:00.000Z' },
        { request_id: 'rx', user_id: SUBJECT, created_at: '2026-08-04T00:00:00.000Z' },
        { request_id: 'r1', user_id: PEER, created_at: '2026-08-05T00:00:00.000Z' },
    ];
    // Operations the subject joined (A–E), one they did not (F), one in another org (G).
    // The peer viewer holds clearance 2 and marker 3; they own E.
    state.tables.operations = [
        op('A', { created_at: '2026-01-01T00:00:00.000Z' }),
        op('B', { created_at: '2026-02-01T00:00:00.000Z', clearance_level: 5 }),
        op('C', { created_at: '2026-03-01T00:00:00.000Z' }),
        op('D', { created_at: '2026-04-01T00:00:00.000Z' }),
        op('E', { created_at: '2026-05-01T00:00:00.000Z', clearance_level: 5, owner_id: PEER }),
        op('F', { created_at: '2026-06-01T00:00:00.000Z' }),
        op('G', { created_at: '2026-07-01T00:00:00.000Z', organization_id: OTHER_ORG }),
        op('H', { created_at: '2026-08-01T00:00:00.000Z', clearance_level: null }),
        // Owned by the peer AND visible to them anyway: the owned leg and the gated leg must not both count it.
        op('I', { created_at: '2026-08-15T00:00:00.000Z', owner_id: PEER }),
    ];
    // Every subject row counts under the took-part rule (Registered, no RSVP answer): the rule's own
    // cases are tests/personnelRecordHistory.test.ts.
    state.tables.operation_participants = ['A', 'B', 'C', 'D', 'E', 'G', 'H', 'I'].map((id): Row => ({ operation_id: id, user_id: SUBJECT, role_requested: id === 'A' ? 'Pilot' : null, attendance_status: 'Registered' }))
        .concat([{ operation_id: 'F', user_id: PEER, role_requested: null, attendance_status: null }]);
    state.tables.operation_limiting_markers = [
        { operation_id: 'C', marker_id: 9 },
        { operation_id: 'D', marker_id: 3 },
    ];
    state.tables.security_clearances = [
        { id: 1, organization_id: ORG, level: 1, name: 'Official' },
        { id: 2, organization_id: ORG, level: 3, name: 'SECRET' },
    ];
    state.tables.clearance_history = [
        { id: 1, organization_id: ORG, user_id: SUBJECT, admin_id: HR, old_level_id: 1, new_level_id: 2, changes_description: 'Updated', created_at: '2026-03-01T00:00:00.000Z' },
        { id: 2, organization_id: OTHER_ORG, user_id: SUBJECT, admin_id: 99, old_level_id: 1, new_level_id: 2, changes_description: 'OTHER-ORG-ROW', created_at: '2026-03-02T00:00:00.000Z' },
    ];
    state.tables.release_notices = [
        { id: 'n1', organization_id: ORG, version: '16.0', module: 'personnel', key: 'records_and_profiles', created_at: '2026-09-26T09:00:00.000Z', title: 't', body: 'b', priority: 50 },
        { id: 'n2', organization_id: OTHER_ORG, version: '16.0', module: 'personnel', key: 'records_and_profiles', created_at: '2020-01-01T00:00:00.000Z', title: 't', body: 'b', priority: 50 },
    ];
}
