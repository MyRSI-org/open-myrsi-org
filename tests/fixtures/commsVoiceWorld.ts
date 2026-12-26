// Seeds tests/fixtures/commsVoiceDb.ts with members, units, nets, requests, operations, duty and LiveKit
// settings.
import { member, systemRoles, type FakeVoiceDb, type Row } from './commsVoiceDb';

export const ORG = 'aaaaaaaa-0000-4000-8000-0000000000a1';
export const OTHER = 'bbbbbbbb-0000-4000-8000-0000000000b2';
export const LK_URL = 'wss://livekit.example';

export const OP_LIVE = '11111111-1111-4111-8111-111111111111';
export const OP_SECRET = '22222222-2222-4222-8222-222222222222';
export const OP_DONE = '33333333-3333-4333-8333-333333333333';
export const OP_THEIRS = '44444444-4444-4444-8444-444444444444';

export const STAFF = ['user:manage:self', 'user:view:roster', 'operations:view', 'request:accept', 'user:toggle_duty'];
/** Dispatch's gate, nothing of comms: the board's `hear` scope. */
export const DISPATCH = [...STAFF, 'request:dispatch'];
/** The seeded Dispatcher's radio:manage — comms:manage's alias. */
export const RADIO = [...DISPATCH, 'radio:manage'];
/** comms:manage alone. */
export const COMMS = [...DISPATCH, 'comms:manage'];
export const CLIENT = ['user:manage:self', 'request:create'];

/** Role ids: ORG's system roles are 101 Client, 102 Member, 103 Dispatcher, 104 Admin; 150 is custom. */
export const R = { client: 101, member: 102, dispatcher: 103, admin: 104, custom: 150, otherMember: 202, otherDispatcher: 203 } as const;

/** The members, by the part they play. */
export const M = {
    dispatcher: 1,      // radio:manage (the Dispatcher default)
    onDuty: 2,          // unit 10, on duty, crew on
    client: 3,          // the Client on
    removed: 4,         // unit 10, soft-deleted
    offDuty: 5,         // unit 10, off duty
    banned: 6,          // unit 10, banned
    unit20: 7,          // unit 20
    lead: 8,            // leads unit 10 (and sits in it), request:dispatch, no comms:manage
    commsOnly: 9,       // comms:manage on a custom role, no radio:manage
    driftedClient: 11,  // the Client role with radio:manage + request:dispatch drifted on; leads unit 20
    adminAccess: 12,    // admin:access (a Dispatcher default) and nothing of comms
    noUnit: 13,         // staff, in no unit
    cleared: 14,        // staff, clearance 5 (sees OP_SECRET)
    otherMember: 50,    // the other org
    otherDispatcher: 51,
} as const;

export const isoIn = (ms: number) => new Date(Date.now() + ms).toISOString();

/** Seed the world. Returns nothing; every table is replaced. */
export function seedWorld(db: FakeVoiceDb): void {
    db.reset();
    db.tables.organizations = [org(ORG), org(OTHER)];
    db.tables.pricing_tiers = [{ tier_name: 'free', min_members: 0, max_members: null, is_active: true }];
    db.tables.office_grant_policy = [];
    db.tables.roles = [
        ...systemRoles(ORG, 101),
        { id: R.custom, organization_id: ORG, name: 'Wing Lead', is_system: false },
        ...systemRoles(OTHER, 201),
    ];
    db.tables.users = [
        member(db, { id: M.dispatcher, org: ORG, roleId: R.dispatcher, perms: RADIO, name: 'Kael' }),
        member(db, { id: M.onDuty, org: ORG, roleId: R.member, perms: STAFF, unitId: 10, name: 'Chen' }),
        member(db, { id: M.client, org: ORG, roleId: R.client, perms: CLIENT, name: 'Vessa' }),
        member(db, { id: M.removed, org: ORG, roleId: R.member, perms: STAFF, unitId: 10, deleted: true }),
        member(db, { id: M.offDuty, org: ORG, roleId: R.member, perms: STAFF, unitId: 10, name: 'Ada' }),
        member(db, { id: M.banned, org: ORG, roleId: R.member, perms: STAFF, unitId: 10 }),
        member(db, { id: M.unit20, org: ORG, roleId: R.member, perms: STAFF, unitId: 20, name: 'Ilse' }),
        member(db, { id: M.lead, org: ORG, roleId: R.custom, perms: DISPATCH, unitId: 10, name: 'Wren' }),
        member(db, { id: M.commsOnly, org: ORG, roleId: R.custom, perms: COMMS, name: 'Sol' }),
        member(db, { id: M.driftedClient, org: ORG, roleId: R.client, perms: [...CLIENT, 'radio:manage', 'comms:manage', 'request:dispatch'], unitId: 20 }),
        member(db, { id: M.adminAccess, org: ORG, roleId: R.custom, perms: [...DISPATCH, 'admin:access'] }),
        member(db, { id: M.noUnit, org: ORG, roleId: R.member, perms: STAFF, name: 'Tam' }),
        member(db, { id: M.cleared, org: ORG, roleId: R.member, perms: STAFF, clearance: 5, name: 'Rho' }),
        member(db, { id: M.otherMember, org: OTHER, roleId: R.otherMember, perms: STAFF, name: 'Outsider' }),
        member(db, { id: M.otherDispatcher, org: OTHER, roleId: R.otherDispatcher, perms: RADIO, name: 'Outsider Lead' }),
    ];
    db.tables.units = [
        { id: 10, organization_id: ORG, name: 'Rescue 1', sort_order: 1, has_radio_channel: true, linked_channel_id: null, is_restricted: false, leader_id: M.lead },
        { id: 20, organization_id: ORG, name: '2nd Recovery', sort_order: 2, has_radio_channel: true, linked_channel_id: null, is_restricted: false, leader_id: M.driftedClient },
        { id: 30, organization_id: ORG, name: 'Logistics', sort_order: 3, has_radio_channel: false, linked_channel_id: null, is_restricted: false, leader_id: null },
        { id: 40, organization_id: ORG, name: 'Linked Wing', sort_order: 4, has_radio_channel: true, linked_channel_id: 'ops', is_restricted: false, leader_id: null },
        { id: 90, organization_id: OTHER, name: 'Their Squad', sort_order: 1, has_radio_channel: true, linked_channel_id: null, is_restricted: false, leader_id: M.otherDispatcher },
    ];
    db.tables.radio_channels = [
        { id: 'dispatch', organization_id: ORG, name: 'Dispatch', sort_order: 10 },
        { id: 'ops', organization_id: ORG, name: 'Ops', sort_order: 20 },
        { id: 'unit-1', organization_id: ORG, name: 'Unit 1 (legacy)', sort_order: 30 },
        { id: 'dispatch', organization_id: OTHER, name: 'Their Dispatch', sort_order: 10 },
    ];
    db.tables.comms_nets = [
        overlay({ id: 'c0c0c0c0-0000-4000-8000-000000000001', organization_id: ORG, scope: 'standing', carrier: 'livekit', channel_slug: 'dispatch', purpose: 'Main net' }),
        overlay({ id: 'c0c0c0c0-0000-4000-8000-000000000002', organization_id: ORG, scope: 'standing', carrier: 'teamspeak', name: 'Ops TS', address: 'ts.example.com', port: 9987, sort_order: 15 }),
        overlay({ id: 'c0c0c0c0-0000-4000-8000-000000000003', organization_id: ORG, scope: 'unit', carrier: 'livekit', unit_id: 10, purpose: 'Squad chatter' }),
        overlay({ id: 'c0c0c0c0-0000-4000-8000-000000000004', organization_id: ORG, scope: 'request', carrier: 'livekit', request_id: 'SR-OPEN01', name: 'Request SR-OPEN01', legacy_name: 'OPS-OPEN01' }),
        overlay({ id: 'c0c0c0c0-0000-4000-8000-000000000005', organization_id: OTHER, scope: 'standing', carrier: 'mumble', name: 'Their Mumble' }),
    ];
    db.tables.service_requests = [
        { id: 'SR-OPEN01', organization_id: ORG, client_id: M.client, status: 'Accepted', created_at: isoIn(-3_600_000) },
        { id: 'SR-OPEN02', organization_id: ORG, client_id: M.noUnit, status: 'Submitted', created_at: isoIn(-1_800_000) },
        { id: 'SR-SHUT01', organization_id: ORG, client_id: M.client, status: 'Success', created_at: isoIn(-7_200_000) },
        { id: 'SR-THEIRS', organization_id: OTHER, client_id: M.otherMember, status: 'Accepted', created_at: isoIn(-600_000) },
    ];
    db.tables.request_responders = [{ request_id: 'SR-OPEN01', user_id: M.onDuty, created_at: isoIn(-3_000_000) }];
    db.tables.operations = [
        { id: OP_LIVE, organization_id: ORG, name: 'Op Nightfall', status: 'Active', owner_id: null, clearance_level: 0 },
        { id: OP_SECRET, organization_id: ORG, name: 'Op Blackbox', status: 'Active', owner_id: null, clearance_level: 5 },
        { id: OP_DONE, organization_id: ORG, name: 'Op Sunrise', status: 'Concluded', owner_id: null, clearance_level: 0 },
        { id: OP_THEIRS, organization_id: OTHER, name: 'Their Op', status: 'Active', owner_id: null, clearance_level: 0 },
    ];
    db.tables.operation_limiting_markers = [];
    db.tables.operation_allied_orgs = [];
    db.tables.operation_participants = [];
    db.tables.operation_grants = [];
    db.tables.organization_bans = [
        { id: 1, organization_id: ORG, user_id: M.banned, discord_id: null, reason: 'x', expires_at: null, banned_at: '2026-09-01T00:00:00Z', lifted_at: null },
    ];
    db.tables.duty_shifts = [{ id: 'd1', organization_id: ORG, user_id: M.onDuty, ended_at: null, ends_at: isoIn(3_600_000) }];
    db.tables.settings = [
        { organization_id: ORG, key: 'brandingConfig', value: { dutyMode: 'availability' } },
        { organization_id: ORG, key: 'radioConfig', value: { channelName: 'dispatch', url: LK_URL, apiKey: 'org-key', apiSecret: 'org-secret' } },
        { organization_id: OTHER, key: 'radioConfig', value: { channelName: 'dispatch', url: 'wss://other-livekit.example', apiKey: 'their-key', apiSecret: 'their-secret' } },
    ];
    db.tables.comms_voice_leases = [];
    db.tables.comms_moves = [];
    db.tables.comms_net_calls = [];
    db.tables.notifications = [];
    db.tables.sweep_actions = [];
}

/** An organizations row, as getOrgFeatures and getOrgEnforcement read it. */
export function org(id: string, over: Row = {}): Row {
    return { id, features: {}, suspended_at: null, over_cap_grace_until: null, member_count: 5, pricing_tier: 'free', ...over };
}

export function overlay(over: Row): Row {
    return {
        channel_slug: null, unit_id: null, operation_id: null, request_id: null, name: null, legacy_name: null, purpose: null,
        frequency: null, callsign: null, address: null, port: null, url: null, discord_channel_id: null, sort_order: 0, ...over,
    };
}

/** A member's live lease rows (talk + monitors), expiring `inMs` from now. */
export function seedLease(db: FakeVoiceDb, userId: number, org: string, set: { talk?: string; monitors?: string[] }, inMs = 60_000): void {
    const rows = db.tables.comms_voice_leases ||= [];
    if (set.talk) rows.push({ user_id: userId, organization_id: org, room: set.talk, listen: 'talk', expires_at: isoIn(inMs) });
    for (const room of set.monitors ?? []) rows.push({ user_id: userId, organization_id: org, room, listen: 'monitor', expires_at: isoIn(inMs) });
}
