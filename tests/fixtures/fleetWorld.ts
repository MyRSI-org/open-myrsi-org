// Two orgs, their system roles, members (an owner, a peer, a fleet officer, an Admin, a Client, a member who left),
// four catalogue models, two sites, a berth each, ten hulls on every rung and state, three operations and a group
// with a shared and two private placements.
import type { FakeFleetDb, Row } from './fleetDb';

export const ORG = '11111111-1111-4111-8111-111111111111';
export const OTHER = '22222222-2222-4222-8222-222222222222';
export const OP = '33333333-3333-4333-8333-333333333333';
export const OP_SECRET = '44444444-4444-4444-8444-444444444444';
export const OP_DRAFT = '55555555-5555-4555-8555-555555555555';
export const OP_OTHER = '66666666-6666-4666-8666-666666666666';

export const M = { owner: 7, peer: 8, officer: 9, admin: 10, client: 12, gone: 13, other: 21 } as const;
export const HULL = { albatross: 1, ghost: 2, mercy: 3, workhorse: 4, sold: 5, leftover: 6, clientShip: 7, apollo: 8, foreign: 9, hidden: 10 } as const;
export const BERTH = { hangarA: 101, theirs: 201 } as const;
export const GROUP = 50;

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const isoIn = (ms: number) => new Date(Date.now() + ms).toISOString();
export const dayIn = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

const MEMBER_PERMS = ['fleet:view', 'fleet:manage_own', 'operations:view'];
const OFFICER_PERMS = [...MEMBER_PERMS, 'fleet:manage', 'operations:manage'];

export interface Actor { id: number; permissions: string[]; organizationId: string; clearanceLevel: { level: number }; limitingMarkers: Array<{ id: number }>; timezone: string; dateFormat: string | null }
const actor = (id: number, permissions: string[], org = ORG): Actor => ({ id, permissions, organizationId: org, clearanceLevel: { level: 0 }, limitingMarkers: [], timezone: 'UTC', dateFormat: null });
export const A = {
    owner: actor(M.owner, MEMBER_PERMS),
    peer: actor(M.peer, MEMBER_PERMS),
    officer: actor(M.officer, OFFICER_PERMS),
    admin: actor(M.admin, [...OFFICER_PERMS, 'admin:access', 'admin:config:roles']),
    other: actor(M.other, OFFICER_PERMS, OTHER),
};

const hull = (id: number, org: string, userId: number, shipId: number, extra: Row = {}): Row => ({
    id, organization_id: org, user_id: userId, ship_id: shipId, custom_name: null, loadout_notes: null, status: 'Active', is_primary: false,
    created_at: isoIn(-30 * DAY - id), updated_at: isoIn(-DAY - id), claim_level: 'visible', condition: 'flyable', berth_id: null, cover_until: null,
    cover_lti: false, cover_told: 0, org_owned: false, lent_out: false, in_storage: false, archived_at: null, archived_by: null, archive_reason: null,
    ...extra,
});

export function seedWorld(db: FakeFleetDb): void {
    db.reset();
    db.tables.organizations = [
        { id: ORG, features: {}, suspended_at: null, subscription_status: 'active', member_count: 10, over_cap_grace_until: null, pricing_tier: 'free' },
        { id: OTHER, features: {}, suspended_at: null, subscription_status: 'active', member_count: 3, over_cap_grace_until: null, pricing_tier: 'free' },
    ];
    db.tables.pricing_tiers = [{ tier_name: 'free', max_members: 100, is_active: true }];
    db.tables.roles = [
        ...['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: 1 + i, organization_id: ORG, name, is_system: true })),
        ...['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: 11 + i, organization_id: OTHER, name, is_system: true })),
    ];
    db.tables.users = [
        { id: M.owner, organization_id: ORG, name: 'Mira Sovik', avatar_url: null, role_id: 2, deleted_at: null, rsi_handle: 'mira' },
        { id: M.peer, organization_id: ORG, name: 'Tom Halloran', avatar_url: null, role_id: 2, deleted_at: null, rsi_handle: 'tom' },
        { id: M.officer, organization_id: ORG, name: 'Jo Vance', avatar_url: null, role_id: 3, deleted_at: null, rsi_handle: 'jo' },
        { id: M.admin, organization_id: ORG, name: 'Ada Min', avatar_url: null, role_id: 4, deleted_at: null, rsi_handle: 'ada' },
        { id: M.client, organization_id: ORG, name: 'Cal Client', avatar_url: null, role_id: 1, deleted_at: null, rsi_handle: 'cal' },
        { id: M.gone, organization_id: ORG, name: 'Gone Member', avatar_url: null, role_id: 2, deleted_at: isoIn(-DAY), rsi_handle: 'gone' },
        { id: M.other, organization_id: OTHER, name: 'Kai Other', avatar_url: null, role_id: 13, deleted_at: null, rsi_handle: 'kai' },
    ];
    db.tables.platform_ships = [
        { id: 1, name: 'Carrack', manufacturer: 'RSI', role: 'Expedition', career: 'Exploration', size: 'large', crew_min: 4, crew_max: 6, cargo_capacity: 456, image_url: null },
        { id: 2, name: 'Cutlass Red', manufacturer: 'Drake', role: 'Medical', career: 'Support', size: 'small', crew_min: 1, crew_max: 2, cargo_capacity: 0, image_url: null },
        { id: 3, name: 'Aurora MR', manufacturer: 'RSI', role: 'Starter', career: 'Starter', size: 'snub', crew_min: 1, crew_max: 1, cargo_capacity: 3, image_url: null },
        { id: 4, name: 'Idris-P', manufacturer: 'Aegis', role: 'Frigate', career: 'Combat', size: 'capital', crew_min: 8, crew_max: 28, cargo_capacity: 995, image_url: null },
    ];
    db.tables.platform_locations = [
        { id: 1, name: 'Area18', path: 'Stanton > ArcCorp > Area18', is_internal: false, is_hidden: false },
        { id: 2, name: 'Staging', is_internal: true, is_hidden: false },
    ];
    db.tables.fleet_berths = [
        { id: BERTH.hangarA, organization_id: ORG, platform_location_id: 1, name: 'Hangar A', max_size: 'large', capacity: 2, storage_only: false, sort_order: 10, created_by: M.officer, created_at: isoIn(-DAY), updated_at: isoIn(-DAY) },
        { id: BERTH.theirs, organization_id: OTHER, platform_location_id: null, name: 'Their pad', max_size: 'small', capacity: 1, storage_only: false, sort_order: 10, created_by: M.other, created_at: isoIn(-DAY), updated_at: isoIn(-DAY) },
    ];
    db.tables.user_ships = [
        hull(HULL.albatross, ORG, M.owner, 1, { custom_name: 'ALBATROSS', loadout_notes: 'albatross notes', berth_id: BERTH.hangarA }),
        hull(HULL.ghost, ORG, M.owner, 2, { custom_name: 'GHOST', loadout_notes: 'ghost notes', claim_level: 'private', berth_id: BERTH.hangarA }),
        hull(HULL.mercy, ORG, M.owner, 2, { custom_name: 'MERCY', loadout_notes: 'mercy notes', claim_level: 'pledged' }),
        hull(HULL.workhorse, ORG, M.peer, 3, { custom_name: 'WORKHORSE', loadout_notes: 'workhorse notes', claim_level: 'loanable' }),
        hull(HULL.sold, ORG, M.peer, 3, { custom_name: 'SOLDOUT', status: 'Sold', archived_at: isoIn(-2 * DAY), archive_reason: 'sold', archived_by: M.peer }),
        hull(HULL.leftover, ORG, M.gone, 3, { custom_name: 'LEFTOVER' }),
        hull(HULL.clientShip, ORG, M.client, 3, { custom_name: 'CLIENTSHIP' }),
        hull(HULL.apollo, ORG, M.officer, 1, { custom_name: 'APOLLO', loadout_notes: 'apollo notes', claim_level: 'loanable', org_owned: true }),
        hull(HULL.foreign, OTHER, M.other, 1, { custom_name: 'FOREIGNER', claim_level: 'pledged' }),
        hull(HULL.hidden, ORG, M.peer, 2, { custom_name: 'HIDDEN', loadout_notes: 'hidden notes', claim_level: 'private' }),
    ];
    db.tables.fleet_hull_events = [];
    db.tables.fleet_bookings = [];
    db.tables.fleet_groups = [{ id: GROUP, organization_id: ORG, name: 'Medical', type: 'Wing', parent_id: null, commander_id: M.officer, description: null, icon: null, sort_order: 10, updated_at: isoIn(-DAY), created_at: isoIn(-DAY) }];
    db.tables.fleet_group_ships = [
        { id: 501, fleet_group_id: GROUP, user_ship_id: HULL.mercy, sort_order: 10, assigned_at: isoIn(-DAY) },
        { id: 502, fleet_group_id: GROUP, user_ship_id: HULL.ghost, sort_order: 20, assigned_at: isoIn(-DAY) },
        { id: 503, fleet_group_id: GROUP, user_ship_id: HULL.hidden, sort_order: 30, assigned_at: isoIn(-DAY) },
    ];
    db.tables.operations = [
        { id: OP, organization_id: ORG, name: 'RUSTED CROWN', status: 'Scheduled', owner_id: M.officer, clearance_level: 0, is_special: false, type: 'Rescue', scheduled_start: isoIn(2 * DAY), scheduled_end: isoIn(2 * DAY + 3 * HOUR) },
        { id: OP_SECRET, organization_id: ORG, name: 'BLACK LANTERN', status: 'Scheduled', owner_id: M.admin, clearance_level: 5, is_special: false, type: 'Rescue', scheduled_start: isoIn(3 * DAY), scheduled_end: isoIn(3 * DAY + HOUR) },
        { id: OP_DRAFT, organization_id: ORG, name: 'DRAFTY', status: 'Planning', owner_id: M.admin, clearance_level: 0, is_special: false, type: 'Rescue', scheduled_start: isoIn(4 * DAY), scheduled_end: isoIn(4 * DAY + HOUR) },
        { id: OP_OTHER, organization_id: OTHER, name: 'NOT OURS', status: 'Scheduled', owner_id: M.other, clearance_level: 0, is_special: false, type: 'Rescue', scheduled_start: isoIn(2 * DAY), scheduled_end: isoIn(2 * DAY + HOUR) },
    ];
    db.tables.operation_limiting_markers = [];
    // Nobody is on a roster: a draft is seen by its staff (operations:manage) alone (operationIdsReaderMaySee reads it).
    db.tables.operation_participants = [];
    db.tables.notifications = [];
    db.tables.sweep_actions = [];
}

export const PRIVATE_WORDS = ['GHOST', 'HIDDEN', 'ghost notes', 'hidden notes'];
