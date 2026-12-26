// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { capturedCutSignals, type CapturedCutSignal  } from './helpers/commsCutCapture';

// =============================================================================
// Every change that can take a net reaches the cut. What is checked for a row.
//   - the writer's write landed, and the signal names exactly who or what it should, with its reason;
//   - when the write does NOT land (the store refuses it) no signal goes: "after the org-scoped write matched";
//   - where a change takes nothing, no signal goes (a rename is not a cut).
// Below the table, the tripwire: a NEW writer of users.unit_id, users.role_id, users.tokens_valid_from, role_permissions or
// a seat's ended_at fails until it is classified here, as tests/realtimeBrowserChannels.test.ts does for a channel. The scan
// is the AST of the server program's source, so a comment or a string is never a site and a chain split over lines is.
// =============================================================================

const disc = vi.hoisted(() => ({ member: null as null | Record<string, unknown> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const base = (await import('./fixtures/departureWorld')).supabaseServerMock();
    return {
        ...base,
        supabase: {
            ...base.supabase,
            // A draft's roster removal releases a seat first (an RPC this row store does not hold): nobody holds one here.
            rpc: (fn: string, args: Record<string, unknown>) => (fn === 'operation_leave_seat' ? Promise.resolve({ data: null, error: null }) : base.supabase.rpc(fn, args)),
            // The row store projects plain columns: a read of these two through an embed gets the whole row, which
            // beforeEach seeds with what the embed would bring.
            from: (t: string) => {
                const b = base.supabase.from(t) as unknown as Record<string, (...a: unknown[]) => unknown>;
                if (t === 'role_permissions' || t === 'government_position_holders') {
                    const select = b.select;
                    b.select = (cols?: unknown, o?: unknown) => select(typeof cols === 'string' && cols.includes('(') ? undefined : cols, o);
                }
                return b;
            },
        },
    };
});
vi.mock('../lib/db/common', async (importOriginal) => {
    const w = await import('./fixtures/departureWorld');
    return {
        ...(await importOriginal<typeof import('../lib/db/common')>()),
        broadcastToOrg: (org: unknown, event: string, payload: unknown) => { w.world.broadcasts.push({ org, event, payload }); return Promise.resolve(); },
    };
});
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/departureWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/db/organizations', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations')>()),
    updateOrgMemberCount: async () => undefined,
    canAddMember: async () => ({ allowed: true, currentCount: 1, limit: 100, tier: 'pro' }),
    promoteCapOf: async () => ({ limit: 100, tier: 'pro' }),
}));
vi.mock('../lib/db/government/justice/lifecycle', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/government/justice/lifecycle')>()),
    onMemberGone: async () => undefined,
}));
vi.mock('../lib/db/hrCases', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/hrCases')>()),
    // postTransfer's own gate is tests/transferLeadStages.test.ts's: the case is open to this officer.
    authorizeCase: async () => ({ access: { level: 'full', canWrite: true } }),
}));
vi.mock('../lib/discord', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/discord')>()),
    getDiscordMember: async () => disc.member,
    pushDiscordRolesForUser: () => Promise.resolve(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: async () => undefined, loadRecipientProfiles: async () => new Map() }));
const { resetWorld, user, world } = await import('./fixtures/departureWorld');
const { ROLE, grantNames } = await import('./fixtures/rolesEditorOrg');
const Users = await import('../lib/db/users');
const { postTransfer } = await import('../lib/db/transfers');
const { updateRolePermissions, roleBaseVersion } = await import('../lib/db/rolesEditor');
const { repairDatabase, updateUnit } = await import('../lib/db/system');
const Gov = await import('../lib/db/government/internal');
const { resignOffice } = await import('../lib/db/government/abolish');
const { removePositionHolder } = await import('../lib/db/government/structure');
const { tickTerms } = await import('../lib/db/government/govClock');
const { recordDeparture } = await import('../lib/db/departure');
const { createBan } = await import('../lib/db/bans');
const { endSessionsOfDiscordId } = await import('../lib/db/platformBans');
const { userActions } = await import('../api/actions/user');
const { updateOperationDetails, leaveOperation } = await import('../lib/db/ops');
const { revokeRun } = await import('../lib/db/opGrants');
const { updateOrgFeatures } = await import('../lib/db/organizations');
const { removeResponderFromRequest, leaveRequestCrew, dispatchMembers } = await import('../lib/db/requests');
const { deleteUnitChecked } = await import('../lib/db/structure');
const { deleteStandingNet } = await import('../lib/db/comms');
const { cache } = await import('../lib/cache');
const { adminActions } = await import('../api/actions/admin');
const { BadRequest } = await import('../api/actions/badRequest');

const ADMIN = 133;
const MEMBER = 111;
const OTHER_MEMBER = 121;
const UNIT = 30;
const OLD_UNIT = 31;
const OP = '11111111-1111-4111-8111-111111111111';
const ALLY = 'dddddddd-0000-4000-8000-00000000000d';
const CASE = '22222222-2222-4222-8222-222222222222';
const LEVEL = 501;
const POSITION = 701;
const ROOM_OF_OP = `op-radio-${OP}`;
/** leaveOperation's seat release is an RPC this row store does not hold; a concluded operation's seat log stays, so it is skipped. */
const SEATLESS = 'Concluded';

let n = 0;
let ORG = '';
const actor = () => ({ id: ADMIN, roleId: ROLE.admin, permissions: ['admin:user:update', 'admin:user:update_role'] });

beforeEach(() => {
    ORG = `aaaaaaaa-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    const store = resetWorld(ORG);
    cache.clear();
    const t = store.tables;
    user(MEMBER).unit_id = OLD_UNIT;
    t.organizations = [{ id: ORG, name: 'Org', slug: 'org', features: {}, suspended_at: null, pricing_tier: 'free' }];
    t.units = [
        { id: UNIT, organization_id: ORG, name: 'New unit', has_radio_channel: true, linked_channel_id: null, leader_id: null, parent_unit_id: null, is_restricted: false },
        { id: OLD_UNIT, organization_id: ORG, name: 'Old unit', has_radio_channel: true, linked_channel_id: null, leader_id: null, parent_unit_id: null, is_restricted: false },
    ];
    t.hr_transfer_requests = [
        { id: 't-2', organization_id: ORG, user_id: MEMBER, current_unit_id: OLD_UNIT, target_unit_id: UNIT, reason: 'r', status: 'Pending', case_id: CASE, losing_answer: 'approved', gaining_answer: 'approved' },
    ];
    t.hr_applications = [{ id: CASE, organization_id: ORG, kind: 'transfer', origin: 'staff', origin_id: String(ADMIN), outcome: null, subject_user_id: MEMBER, sensitivity: 'standard' }];
    t.rank_mappings = [{ id: 1, organization_id: ORG, discord_role_id: 'r-dispatch', rank_id: null, role_id: ROLE.dispatcher, written_by: ADMIN }];
    t.user_presence = [];
    t.member_record_events = [];
    t.security_clearances = [{ id: LEVEL, organization_id: ORG, level: 2, name: 'L2', description: null }];
    // Each holds one marker, so a replace with nothing has a row to take.
    t.user_limiting_markers = [{ user_id: MEMBER, marker_id: 800 }, { user_id: OTHER_MEMBER, marker_id: 800 }];
    t.security_limiting_markers = [{ id: 800, organization_id: ORG, name: 'Kept', code: 'K' }, { id: 801, organization_id: ORG, name: 'New', code: 'N' }, { id: 802, organization_id: ORG, name: 'Gone', code: 'G' }];
    t.clearance_history = [];
    t.government_position_holders = [{ id: 1, organization_id: ORG, user_id: MEMBER, position_id: POSITION, ended_at: null, term_ends_at: null, started_at: '2026-01-01T00:00:00Z', position: { organization_id: ORG, archived_at: null, permissions_granted: ['comms:manage'], is_head_of_state: false } }];
    t.government_positions = [{ id: POSITION, organization_id: ORG, archived_at: null, permissions_granted: ['comms:manage'], name: 'Office' }];
    t.operations = [{ id: OP, organization_id: ORG, name: 'Op', status: 'Active', is_joint: false, scheduled_start: null, scheduled_end: null, description: null, situation: null, roe: null, clearance_level: 0 }];
    t.operation_limiting_markers = [];
    t.operation_allied_orgs = [{ id: 1, operation_id: OP, organization_id: ALLY, accepted: true }];
    t.operation_participants = [{ operation_id: OP, user_id: MEMBER, rsvp_status: 'Accepted', attendance_status: null }];
    t.operation_log = [];
    t.service_requests = [{ id: 'SR-1', organization_id: ORG, status: 'Accepted', client_id: 101, lead_responder_id: MEMBER, created_at: '2026-01-01T00:00:00Z' }];
    t.request_responders = [{ request_id: 'SR-1', user_id: MEMBER }, { request_id: 'SR-1', user_id: OTHER_MEMBER }];
    t.radio_channels = [{ id: 'ops', organization_id: ORG, name: 'Ops' }];
    t.settings = [];
    t.organization_bans = [];
    const nameOf = new Map(t.permissions.map((p) => [p.id, p.name]));
    for (const rp of t.role_permissions) {
        rp.permissions = { name: nameOf.get(rp.permission_id) };
        rp.permission = { name: nameOf.get(rp.permission_id) };
    }
    disc.member = { roles: ['r-dispatch'], nick: 'Nick', user: { id: '1', username: 'u', global_name: 'G', avatar: null } };
});

/** What the terms clock is handed by its runner: the whole of a GovTick, with an hour to run. */
const govTick = () => ({
    organizationId: ORG, job: 'government_terms' as const, nowIso: new Date().toISOString(),
    watchingSince: '2026-01-01T00:00:00.000Z', firstWatchedAt: '2026-01-01T00:00:00.000Z', deadlineMs: Date.now() + 3_600_000, log: () => undefined,
});

const cut = (ids: number[], reason: string): CapturedCutSignal => ({ kind: 'cut', org: ORG, ids, reason });
const room = (name: string, reason: string): CapturedCutSignal => ({ kind: 'room', org: ORG, room: name, reason });
const wholeOrg = (reason: string): CapturedCutSignal => ({ kind: 'org', org: ORG, reason });
const sessionEnded = (ids: number[]): CapturedCutSignal => ({ kind: 'session', org: ORG, ids });

/** The signals of a run, member lists joined per reason (a bulk writer may send one a member). */
function signalsSent(): CapturedCutSignal[] {
    const out: CapturedCutSignal[] = [];
    for (const s of capturedCutSignals()) {
        const same = s.kind === 'cut' ? out.find((o) => o.kind === 'cut' && o.reason === s.reason) : undefined;
        if (s.kind === 'cut' && same?.kind === 'cut') same.ids = [...new Set([...same.ids, ...s.ids])].sort((a, b) => a - b);
        else out.push(s.kind === 'cut' ? { ...s, ids: [...s.ids].sort((a, b) => a - b) } : s);
    }
    return out;
}

interface SiteRow {
    change: string;
    writer: string;
    drive: () => Promise<unknown> | unknown;
    want: () => CapturedCutSignal;
    /** The write that must land first. A failure of it sends nothing. Absent: a fan-out, which is told after its own write. */
    write?: { table: string; verb: 'update' | 'delete' | 'insert' | 'upsert' };
    /** What the row's write left, so "it landed" is asserted, not assumed. */
    landed?: () => void;
}

const ROWS: SiteRow[] = [
    {
        change: 'unit move, single', writer: 'updateUser',
        drive: () => Users.updateUser(MEMBER, { unitId: UNIT }, ORG, actor()),
        want: () => cut([MEMBER], 'unit_move'), write: { table: 'users', verb: 'update' },
        landed: () => expect(user(MEMBER).unit_id).toBe(UNIT),
    },
    {
        change: 'unit move, bulk, per member moved', writer: 'bulkAssignUsersUnit',
        drive: () => Users.bulkAssignUsersUnit([MEMBER, OTHER_MEMBER], UNIT, ORG, ADMIN),
        want: () => cut([MEMBER, OTHER_MEMBER], 'unit_move'),
        landed: () => expect(user(OTHER_MEMBER).unit_id).toBe(UNIT),
    },
    {
        change: 'unit transfer, the case', writer: 'postTransfer',
        drive: () => postTransfer(ORG, { userId: ADMIN, permissions: ['hr:manager'] }, CASE),
        want: () => cut([MEMBER], 'unit_move'), write: { table: 'users', verb: 'update' },
        landed: () => expect(user(MEMBER).unit_id).toBe(UNIT),
    },
    {
        change: 'role change, the editor', writer: 'updateUser',
        drive: () => Users.updateUser(MEMBER, { roleId: ROLE.empty }, ORG, actor()),
        want: () => cut([MEMBER], 'role_change'), write: { table: 'users', verb: 'update' },
        landed: () => expect(user(MEMBER).role_id).toBe(ROLE.empty),
    },
    {
        change: 'role change, the Discord sync', writer: 'syncUserRoles',
        drive: () => Users.syncUserRoles(MEMBER, ORG, { bypassCooldown: true }),
        want: () => cut([MEMBER], 'role_change'), write: { table: 'users', verb: 'update' },
        landed: () => expect(user(MEMBER).role_id).toBe(ROLE.dispatcher),
    },
    {
        change: 'made a Client, the editor', writer: 'updateUser',
        drive: () => Users.updateUser(MEMBER, { roleId: ROLE.client }, ORG, actor()),
        want: () => cut([MEMBER], 'role_change'), write: { table: 'users', verb: 'update' },
        landed: () => expect(user(MEMBER).role_id).toBe(ROLE.client),
    },
    {
        change: 'made a Client, the bulk demote, per member', writer: 'bulkDemoteUsersToClient',
        drive: () => Users.bulkDemoteUsersToClient([MEMBER, OTHER_MEMBER], ORG, actor()),
        want: () => cut([MEMBER, OTHER_MEMBER], 'role_change'),
        landed: () => expect(user(OTHER_MEMBER).role_id).toBe(ROLE.client),
    },
    {
        change: 'role change, the bulk set change, per member', writer: 'bulkSetUsersRole',
        drive: () => Users.bulkSetUsersRole([MEMBER, OTHER_MEMBER], ROLE.empty, ORG, actor()),
        want: () => cut([MEMBER, OTHER_MEMBER], 'role_change'),
        landed: () => expect(user(OTHER_MEMBER).role_id).toBe(ROLE.empty),
    },
    {
        change: "role's permissions edited, per affected", writer: 'updateRolePermissions',
        drive: () => updateRolePermissions(ROLE.recruiters, ['hr:recruiter', 'academy:instruct', 'blueprint:craft', 'fleet:view'].filter((p) => p !== 'blueprint:craft'), ORG, { actor: { id: 999, roleId: ROLE.admin }, baseVersion: roleBaseVersion(grantNames(world.store, ROLE.recruiters)) }),
        want: () => cut([201, 202], 'role_permissions'), write: { table: 'role_permissions', verb: 'insert' },
    },
    {
        change: 'Client role repair, the console', writer: 'repairDatabase',
        drive: () => repairDatabase(ORG, { id: ADMIN }),
        want: () => wholeOrg('role_permissions'),
        landed: () => expect(grantNames(world.store, ROLE.client)).not.toContain('blueprint:craft'),
    },
    {
        change: 'office grant ends: the fan-out every seat writer funnels into', writer: 'fanOutUserUpdates',
        drive: () => Gov.fanOutUserUpdates(ORG, [OTHER_MEMBER, MEMBER, MEMBER]),
        want: () => cut([MEMBER, OTHER_MEMBER], 'office_grant'),
    },
    {
        change: 'office grant ends: a seat that ended', writer: 'fanOutSeatChanges',
        drive: () => Gov.fanOutSeatChanges(ORG, [{ userId: MEMBER, positionId: POSITION }]),
        want: () => cut([MEMBER], 'office_grant'),
    },
    {
        change: 'office grant ends: an office changed or abolished', writer: 'fanOutOfficeHolders',
        drive: () => Gov.fanOutOfficeHolders(ORG, [POSITION]),
        want: () => cut([MEMBER], 'office_grant'),
    },
    {
        change: 'office grant ends: a seat writer, through the real fan-out', writer: 'vacateAllPositions',
        drive: () => Gov.vacateAllPositions(MEMBER, ORG, 'org_left'),
        want: () => cut([MEMBER], 'office_grant'),
    },
    {
        change: 'office grant ends: a resignation', writer: 'resignOffice',
        drive: () => resignOffice(ORG, { id: MEMBER, organizationId: ORG } as never, POSITION),
        want: () => cut([MEMBER], 'office_grant'), write: { table: 'government_position_holders', verb: 'update' },
    },
    {
        change: 'office grant ends: an officer removes the holder', writer: 'removePositionHolder',
        drive: () => removePositionHolder(1, 'removed', ORG, { id: ADMIN, roleId: ROLE.admin, permissions: ['gov:admin'] } as never),
        want: () => cut([MEMBER], 'office_grant'), write: { table: 'government_position_holders', verb: 'update' },
    },
    {
        change: 'office grant ends: a term recorded as run out', writer: 'recordLapses',
        drive: () => {
            world.store.tables.government_position_holders[0].term_ends_at = '2026-02-01T00:00:00.000Z';
            return tickTerms(govTick());
        },
        want: () => cut([MEMBER], 'office_grant'),
        landed: () => expect(world.store.tables.government_position_holders[0].end_reason).toBe('term_ended'),
    },
    {
        change: 'office grant ends: a departed holder\'s seat closed', writer: 'closeDepartedSeats',
        drive: () => {
            user(MEMBER).deleted_at = '2026-10-01T00:00:00.000Z';
            return tickTerms(govTick());
        },
        want: () => cut([MEMBER], 'office_grant'),
    },
    {
        change: 'office grant policy, Government off', writer: 'fanOutEveryone',
        drive: () => Gov.fanOutEveryone(ORG),
        want: () => wholeOrg('office_grant'),
    },
    {
        change: 'office grant policy moved under a live seat', writer: 'fanOutGrantChange',
        drive: () => Gov.fanOutGrantChange(ORG, () => ['comms:manage'], () => []),
        want: () => wholeOrg('office_grant'),
    },
    {
        change: 'departure', writer: 'recordDeparture',
        drive: () => recordDeparture(ORG, MEMBER, ADMIN),
        want: () => cut([MEMBER], 'departure'), write: { table: 'users', verb: 'update' },
        landed: () => expect(user(MEMBER).role_id).toBe(ROLE.client),
    },
    {
        change: 'removed', writer: 'deleteUser',
        drive: () => Users.deleteUser(MEMBER, ORG),
        want: () => cut([MEMBER], 'removed'), write: { table: 'users', verb: 'update' },
        landed: () => expect(user(MEMBER).deleted_at).toBeTruthy(),
    },
    {
        change: 'sessions revoked by a manager', writer: 'revokeUserSessions',
        drive: () => adminActions['admin:revoke_user_sessions']({ targetUserId: MEMBER, organizationId: ORG, userId: ADMIN } as never),
        want: () => sessionEnded([MEMBER]), write: { table: 'users', verb: 'update' },
        landed: () => expect(user(MEMBER).tokens_valid_from).toBeTruthy(),
    },
    {
        change: 'signed out, every session', writer: 'revokeUserSessions',
        drive: () => userActions['user:logout']({ userId: MEMBER, organizationId: ORG } as never),
        want: () => sessionEnded([MEMBER]), write: { table: 'users', verb: 'update' },
        landed: () => expect(user(MEMBER).tokens_valid_from).toBeTruthy(),
    },
    {
        change: 'a platform ban ends every session', writer: 'endSessionsOfDiscordId',
        drive: () => endSessionsOfDiscordId(String(user(MEMBER).discord_id)),
        want: () => cut([MEMBER], 'banned'), write: { table: 'users', verb: 'update' },
        landed: () => expect(user(MEMBER).tokens_valid_from).toBeTruthy(),
    },
    {
        change: 'org bans a member', writer: 'createBan',
        drive: () => createBan(ORG, { userId: MEMBER, reason: 'Conduct' }, ADMIN),
        want: () => cut([MEMBER], 'banned'), write: { table: 'organization_bans', verb: 'insert' },
    },
    {
        change: 'clearance, single', writer: 'updateUserClearance',
        drive: () => Users.updateUserClearance(MEMBER, ADMIN, null, [], ORG),
        want: () => cut([MEMBER], 'clearance'), write: { table: 'user_limiting_markers', verb: 'delete' },
    },
    {
        change: 'clearance, bulk', writer: 'bulkUpdateUserClearances',
        drive: () => Users.bulkUpdateUserClearances([MEMBER, OTHER_MEMBER], ADMIN, null, [], 'replace', ORG),
        want: () => cut([MEMBER, OTHER_MEMBER], 'clearance'), write: { table: 'user_limiting_markers', verb: 'delete' },
    },
    {
        change: 'clearance, a vetting case', writer: 'writeVettedClearance',
        drive: () => Users.writeVettedClearance(ORG, MEMBER, LEVEL, ADMIN),
        want: () => cut([MEMBER], 'clearance'), write: { table: 'users', verb: 'update' },
    },
    {
        change: "an operation's clearance", writer: 'updateOperationDetails',
        drive: () => updateOperationDetails(OP, { clearanceLevel: 3 }, ADMIN, ORG),
        want: () => room(ROOM_OF_OP, 'op_access'), write: { table: 'operations', verb: 'update' },
        landed: () => expect(world.store.tables.operations[0].clearance_level).toBe(3),
    },
    {
        change: "an operation's markers", writer: 'updateOperationDetails',
        drive: () => updateOperationDetails(OP, { markerIds: [] }, ADMIN, ORG),
        want: () => room(ROOM_OF_OP, 'op_access'),
    },
    {
        change: 'an operation made PIN', writer: 'updateOperationDetails',
        drive: () => updateOperationDetails(OP, { isSpecial: true }, ADMIN, ORG),
        want: () => room(ROOM_OF_OP, 'op_access'), write: { table: 'operations', verb: 'update' },
        landed: () => expect(world.store.tables.operations[0].is_special).toBe(true),
    },
    {
        change: "a member off a PIN operation's roster", writer: 'leaveOperation',
        drive: () => { Object.assign(world.store.tables.operations[0], { is_special: true, status: SEATLESS }); return leaveOperation(OP, MEMBER, ORG, 'officer', ADMIN); },
        want: () => room(ROOM_OF_OP, 'op_access'), write: { table: 'operation_participants', verb: 'delete' },
        landed: () => expect(world.store.tables.operation_participants.filter((p) => p.user_id === MEMBER)).toEqual([]),
    },
    {
        // Security stage 3 LOW 3: a draft is its roster's too, so its board streams are judged at once.
        change: "a member off a draft's roster", writer: 'leaveOperation',
        drive: () => { Object.assign(world.store.tables.operations[0], { is_special: false, status: 'Planning' }); return leaveOperation(OP, MEMBER, ORG, 'officer', ADMIN); },
        want: () => room(ROOM_OF_OP, 'op_access'), write: { table: 'operation_participants', verb: 'delete' },
        landed: () => expect(world.store.tables.operation_participants.filter((p) => p.user_id === MEMBER)).toEqual([]),
    },
    {
        change: "a deputy's run grant taken back", writer: 'revokeRun',
        drive: () => { world.store.tables.operation_grants = [{ id: 1, organization_id: ORG, operation_id: OP, user_id: MEMBER, scope: 'run' }]; return revokeRun(ORG, OP, MEMBER); },
        want: () => room(ROOM_OF_OP, 'op_access'), write: { table: 'operation_grants', verb: 'delete' },
        landed: () => expect(world.store.tables.operation_grants).toEqual([]),
    },
    {
        change: 'Operations switched off', writer: 'updateOrgFeatures',
        drive: () => updateOrgFeatures({ operations: { enabled: false } }, ORG, ADMIN),
        want: () => wholeOrg('module_off'), write: { table: 'organizations', verb: 'update' },
    },
    {
        change: 'a responder off a request', writer: 'removeResponderFromRequest',
        drive: () => removeResponderFromRequest('SR-1', MEMBER, ORG),
        want: () => cut([MEMBER], 'responder_removed'), write: { table: 'request_responders', verb: 'delete' },
    },
    {
        change: 'a responder leaves the crew', writer: 'leaveRequestCrew',
        drive: () => leaveRequestCrew('SR-1', MEMBER, ORG),
        want: () => cut([MEMBER], 'responder_removed'), write: { table: 'request_responders', verb: 'delete' },
    },
    {
        change: 'a re-dispatch drops a responder', writer: 'dispatchMembers',
        drive: () => dispatchMembers('SR-1', [OTHER_MEMBER], ADMIN, ORG),
        want: () => cut([MEMBER], 'responder_removed'), write: { table: 'request_responders', verb: 'delete' },
    },
    {
        change: 'a dispatch cleared', writer: 'dispatchMembers',
        drive: () => dispatchMembers('SR-1', [], ADMIN, ORG),
        want: () => cut([MEMBER, OTHER_MEMBER], 'responder_removed'), write: { table: 'request_responders', verb: 'delete' },
    },
    {
        change: 'unit radio off', writer: 'updateUnit',
        drive: () => updateUnit({ id: UNIT, hasRadioChannel: false }, ORG),
        want: () => room(`radio-unit-${UNIT}`, 'unit_radio_off'), write: { table: 'units', verb: 'update' },
    },
    {
        change: 'unit deleted', writer: 'deleteUnitChecked',
        drive: () => deleteUnitChecked(ORG, UNIT),
        want: () => room(`radio-unit-${UNIT}`, 'unit_deleted'), write: { table: 'units', verb: 'delete' },
    },
    {
        change: 'a standing net deleted', writer: 'deleteStandingNet',
        drive: () => deleteStandingNet(ORG, 'channel:ops'),
        want: () => room('radio-ops', 'net_deleted'), write: { table: 'radio_channels', verb: 'delete' },
    },
];

/**
 * The tripwire below ties only the scanned writers to ROWS; a fan-out, a room or an org row has no scanned site, so this
 * list is what makes deleting one red.
 */
const PLAN_ROWS: readonly string[] = [
    'unit move, single (updateUser)',
    'unit move, bulk, per member moved (bulkAssignUsersUnit)',
    'unit transfer, the case (postTransfer)',
    'role change, the editor (updateUser)',
    'role change, the Discord sync (syncUserRoles)',
    'made a Client, the editor (updateUser)',
    'made a Client, the bulk demote, per member (bulkDemoteUsersToClient)',
    'role change, the bulk set change, per member (bulkSetUsersRole)',
    "role's permissions edited, per affected (updateRolePermissions)",
    'Client role repair, the console (repairDatabase)',
    'office grant ends: the fan-out every seat writer funnels into (fanOutUserUpdates)',
    'office grant ends: a seat that ended (fanOutSeatChanges)',
    'office grant ends: an office changed or abolished (fanOutOfficeHolders)',
    'office grant ends: a seat writer, through the real fan-out (vacateAllPositions)',
    'office grant ends: a resignation (resignOffice)',
    'office grant ends: an officer removes the holder (removePositionHolder)',
    'office grant ends: a term recorded as run out (recordLapses)',
    "office grant ends: a departed holder's seat closed (closeDepartedSeats)",
    'office grant policy, Government off (fanOutEveryone)',
    'office grant policy moved under a live seat (fanOutGrantChange)',
    'departure (recordDeparture)',
    'removed (deleteUser)',
    'sessions revoked by a manager (revokeUserSessions)',
    'signed out, every session (revokeUserSessions)',
    'a platform ban ends every session (endSessionsOfDiscordId)',
    'org bans a member (createBan)',
    'clearance, single (updateUserClearance)',
    'clearance, bulk (bulkUpdateUserClearances)',
    'clearance, a vetting case (writeVettedClearance)',
    "an operation's clearance (updateOperationDetails)",
    "an operation's markers (updateOperationDetails)",
    "an operation made PIN (updateOperationDetails)",
    "a member off a PIN operation's roster (leaveOperation)",
    "a member off a draft's roster (leaveOperation)",
    "a deputy's run grant taken back (revokeRun)",
    'Operations switched off (updateOrgFeatures)',
    'a responder off a request (removeResponderFromRequest)',
    'a responder leaves the crew (leaveRequestCrew)',
    'a re-dispatch drops a responder (dispatchMembers)',
    'a dispatch cleared (dispatchMembers)',
    'unit radio off (updateUnit)',
    'unit deleted (deleteUnitChecked)',
    'a standing net deleted (deleteStandingNet)',
];

describe('every change reaches the cut', () => {
    it('Delete a row and this goes red', () => {
        expect(ROWS.map((r) => `${r.change} (${r.writer})`)).toEqual(PLAN_ROWS);
    });

    for (const row of ROWS) {
        it(`${row.change} (${row.writer})`, async () => {
            await row.drive();
            row.landed?.();
            expect(signalsSent()).toContainEqual(row.want());
        });
    }

    it('a ban placed by Discord id alone finds the member by it', async () => {
        await createBan(ORG, { discordId: String(user(MEMBER).discord_id), reason: 'Conduct' }, ADMIN);
        await vi.waitFor(() => { expect(signalsSent()).toContainEqual(cut([MEMBER], 'banned')); });
    });

    it('a ban on a Discord id with no member here signals nobody, and the ban stands', async () => {
        await createBan(ORG, { discordId: '555555555555', reason: 'Conduct' }, ADMIN);
        await new Promise((r) => setTimeout(r, 10));
        expect(signalsSent()).toEqual([]);
        expect(world.store.tables.organization_bans).toHaveLength(1);
    });

    it('a role save whose undo failed: the grants are live, so its holders are told too', async () => {
        let deletes = 0;
        world.store.fail = (c) => (c.table === 'role_permissions' && c.verb === 'delete' && ++deletes >= 1 ? { code: 'XX000', message: 'no' } : null);
        await expect(updateRolePermissions(ROLE.recruiters, ['hr:recruiter', 'fleet:view'], ORG, {
            actor: { id: 999, roleId: ROLE.admin }, baseVersion: roleBaseVersion(grantNames(world.store, ROLE.recruiters)),
        })).rejects.toThrow();
        expect(signalsSent()).toContainEqual(cut([201, 202], 'role_permissions'));
    });
});

describe('after the org-scoped write matched: a write refused sends nothing', () => {
    for (const row of ROWS.filter((r) => r.write)) {
        it(`${row.change} (${row.write!.verb} ${row.write!.table} refused)`, async () => {
            const { table, verb } = row.write!;
            world.store.fail = (c) => (c.table === table && c.verb === verb ? { code: 'XX000', message: 'refused' } : null);
            await Promise.resolve(row.drive()).catch(() => undefined);
            expect(world.store.calls.some((c) => c.table === table && c.verb === verb), `${verb} ${table} was tried`).toBe(true);
            expect(signalsSent()).toEqual([]);
        });
    }
});

describe('a row the write keeps is never off its table, not for a moment: a renewal or a cut may read in between', () => {
    /** At each write to the table: were the kept rows there as it began? The store asks `fail` before it writes. */
    const watch = (table: string, keptRows: () => number): number[] => {
        const seen: number[] = [];
        world.store.fail = (c) => {
            if (c.table === table && c.verb !== 'select') seen.push(keptRows());
            return null;
        };
        return seen;
    };

    it('a re-dispatch: the one it keeps, through the delete and the insert', async () => {
        const kept = () => world.store.tables.request_responders.filter((r) => r.user_id === MEMBER).length;
        const seen = watch('request_responders', kept);
        await dispatchMembers('SR-1', [MEMBER, ADMIN], ADMIN, ORG);
        expect(seen).toEqual([1, 1]);
        expect(world.store.tables.request_responders.map((r) => r.user_id).sort()).toEqual([MEMBER, ADMIN].sort());
    });

    it('a re-dispatch that cannot read the crew changes nothing: the diff would read as nobody on it', async () => {
        const before = [...world.store.tables.request_responders];
        world.store.fail = (c) => (c.table === 'request_responders' && c.verb === 'select' ? { code: 'XX000', message: 'no' } : null);
        await expect(dispatchMembers('SR-1', [MEMBER, ADMIN], ADMIN, ORG)).rejects.toThrow(/load the crew/);
        expect(world.store.tables.request_responders).toEqual(before);
    });

    const markersOf = (id: number) => world.store.tables.user_limiting_markers.filter((r) => r.user_id === id).map((r) => r.marker_id).sort();
    const seedMarkers = () => {
        // The member holds 800 (kept) and 802 (dropped); the granter holds all that is given.
        world.store.tables.user_limiting_markers = [
            { user_id: MEMBER, marker_id: 800 }, { user_id: MEMBER, marker_id: 802 },
            { user_id: OTHER_MEMBER, marker_id: 800 }, { user_id: OTHER_MEMBER, marker_id: 802 },
            { user_id: ADMIN, marker_id: 800 }, { user_id: ADMIN, marker_id: 801 },
        ];
    };

    it('a member\'s markers: the one they keep', async () => {
        seedMarkers();
        const kept = () => world.store.tables.user_limiting_markers.filter((r) => r.user_id === MEMBER && r.marker_id === 800).length;
        const seen = watch('user_limiting_markers', kept);
        await Users.updateUserClearance(MEMBER, ADMIN, null, [800, 801], ORG);
        expect(seen).toEqual([1, 1]);
        expect(markersOf(MEMBER)).toEqual([800, 801]);
        expect(markersOf(OTHER_MEMBER), 'nobody else\'s').toEqual([800, 802]);
    });

    it('the bulk replace: the one each keeps, and a failed read skips the member with nothing taken', async () => {
        seedMarkers();
        const kept = () => world.store.tables.user_limiting_markers.filter((r) => (r.user_id === MEMBER || r.user_id === OTHER_MEMBER) && r.marker_id === 800).length;
        const seen = watch('user_limiting_markers', kept);
        await Users.bulkUpdateUserClearances([MEMBER, OTHER_MEMBER], ADMIN, null, [800, 801], 'replace', ORG);
        expect(seen).toEqual([2, 2, 2, 2]);
        expect(markersOf(MEMBER)).toEqual([800, 801]);
        expect(markersOf(OTHER_MEMBER)).toEqual([800, 801]);

        seedMarkers();
        world.store.fail = (c) => (c.table === 'user_limiting_markers' && c.verb === 'select' && c.preds.some((p) => p.col === 'user_id' && p.val === MEMBER) ? { code: 'XX000', message: 'no' } : null);
        const out = await Users.bulkUpdateUserClearances([MEMBER, OTHER_MEMBER], ADMIN, null, [800, 801], 'replace', ORG);
        expect(out.updated).toBe(1);
        expect(markersOf(MEMBER)).toEqual([800, 802]);
        expect(markersOf(OTHER_MEMBER)).toEqual([800, 801]);
    });
});

describe('sweep: a single-member writer refuses a raw id before it writes', () => {
    // "111" used to reach the write (Postgres matched member 111) and then fail after it, at the cut's door: a 500 on a change
    // that had saved. Now it is refused first, nothing written and nothing signalled.
    for (const action of ['admin:update_user', 'admin:update_user_clearance'] as const) {
        it(`${action}: a string, a fraction, 0 and null are refused before any write`, async () => {
            for (const bad of [String(MEMBER), 1.5, 0, null]) {
                const writes = () => world.store.calls.filter((c) => c.verb !== 'select').length;
                const before = writes();
                await expect(adminActions[action]({ targetUserId: bad, organizationId: ORG, user: actor(), userId: ADMIN, unitId: UNIT, levelId: LEVEL, markerIds: [] } as never)).rejects.toBeInstanceOf(BadRequest);
                expect(writes(), `${String(bad)} wrote nothing`).toBe(before);
            }
            expect(user(MEMBER).unit_id).toBe(OLD_UNIT);
            expect(signalsSent()).toEqual([]);
        });
    }
});

describe('a change that takes nothing sends nothing', () => {
    it('a rename, a rank, a job title on the editor', async () => {
        await Users.updateUser(MEMBER, { name: 'New name' }, ORG, actor());
        expect(signalsSent()).toEqual([]);
    });

    it('moved to the unit they are in; given the role they hold', async () => {
        await Users.updateUser(MEMBER, { unitId: OLD_UNIT }, ORG, actor());
        await Users.bulkAssignUsersUnit([MEMBER], OLD_UNIT, ORG, ADMIN);
        expect(signalsSent()).toEqual([]);
    });

    it('a re-dispatch that drops nobody', async () => {
        await dispatchMembers('SR-1', [MEMBER, OTHER_MEMBER], ADMIN, ORG);
        expect(signalsSent()).toEqual([]);
    });

    it('an operation edit touching neither clearance nor markers', async () => {
        await updateOperationDetails(OP, { name: 'Renamed' }, ADMIN, ORG);
        expect(signalsSent()).toEqual([]);
    });

    it("a member off an open operation's roster: its net was never the roster's", async () => {
        world.store.tables.operations[0].status = SEATLESS;
        await leaveOperation(OP, MEMBER, ORG, 'officer', ADMIN);
        expect(world.store.tables.operation_participants.filter((p) => p.user_id === MEMBER)).toEqual([]);
        expect(signalsSent()).toEqual([]);
    });

    it('a unit edit that leaves the radio on, and switching it on', async () => {
        await updateUnit({ id: UNIT, name: 'Renamed' }, ORG);
        await updateUnit({ id: UNIT, hasRadioChannel: true }, ORG);
        expect(signalsSent()).toEqual([]);
    });

    it('Operations switched on, and another module off', async () => {
        await updateOrgFeatures({ operations: { enabled: true } }, ORG, ADMIN);
        await updateOrgFeatures({ wiki: { enabled: false } }, ORG, ADMIN);
        expect(signalsSent()).toEqual([]);
    });

    it('a written-carrier net deleted: no room, so no check', async () => {
        world.store.tables.comms_nets = [{ id: 'c0c0c0c0-0000-4000-8000-000000000002', organization_id: ORG, scope: 'standing', carrier: 'teamspeak', name: 'TS' }];
        await deleteStandingNet(ORG, 'net:c0c0c0c0-0000-4000-8000-000000000002').catch(() => undefined);
        expect(signalsSent()).toEqual([]);
    });
});

// ── The tripwire ─────────────────────────────────────────────────────────────────────────────────────────────────────

const ROOT = process.cwd();

type Classified = 'signals' | 'gain' | 'no net' | 'gone with it';
/**
 * Every writer of users.unit_id, users.role_id, users.tokens_valid_from, role_permissions or a seat's ended_at, by `file#function` (nested functions
 * and arrow handlers by the name they are held under). `signals` must appear in ROWS (a site deleted from the table fails);
 * anything else says why it cuts nobody. A NEW site fails until it is classified here: decide it, then add its row.
 */
const WRITERS: Record<string, { is: Classified; why?: string }> = {
    // users.unit_id / users.role_id
    'lib/db/users.ts#updateUser': { is: 'signals' },
    'lib/db/users.ts#bulkAssignUsersScalar': { is: 'signals', why: 'bulkAssignUsersUnit is the unit half; the rank half moves no net' },
    'lib/db/users.ts#bulkDemoteUsersToClient': { is: 'signals' },
    'lib/db/users.ts#bulkSetUsersRole': { is: 'signals' },
    'lib/db/users.ts#deleteUser': { is: 'signals', why: 'its tokens_valid_from stamp too: a removed member holds no net (the floor)' },
    'lib/db/users.ts#revokeUserSessions': { is: 'signals', why: 'the session-ended cut: every seat and every room, whatever their right' },
    'lib/db/platformBans.ts#endSessionsOfDiscordId': { is: 'signals', why: 'a platform ban is a ban to the floor: every net goes' },
    'lib/db/users.ts#syncUserRoles': { is: 'signals' },
    'lib/db/users.ts#updateUserClearance': { is: 'signals', why: 'its patch is the level and the stamp, and that takes op nets' },
    'lib/db/users.ts#bulkUpdateUserClearances': { is: 'signals', why: 'as updateUserClearance' },
    'lib/db/transfers.ts#postTransfer': { is: 'signals' },
    'lib/db/departure.ts#recordDeparture': { is: 'signals' },
    // role_permissions
    'lib/db/rolesEditor.ts#updateRolePermissions': { is: 'signals' },
    'lib/db/rolesEditor.ts#undoInsertedGrants': { is: 'signals', why: 'at fanOutUserUpdate, with who the save touched' },
    'lib/db/system.ts#repairDatabase': { is: 'signals', why: 'the Client role strip signals; the Admin sync and the null-role fill only add' },
    // seats
    'lib/db/government/internal.ts#vacateAllPositions': { is: 'signals', why: 'funnels into fanOutSeatChanges' },
    'lib/db/government/abolish.ts#resignOffice': { is: 'signals', why: 'funnels into fanOutSeatChanges' },
    'lib/db/government/structure.ts#removePositionHolder': { is: 'signals', why: 'funnels into fanOutSeatChanges' },
    'lib/db/government/govClock.ts#recordLapses': { is: 'signals', why: 'tickTerms funnels its seats into fanOutSeatChanges' },
    'lib/db/government/govClock.ts#closeDepartedSeats': { is: 'signals', why: 'tickTerms funnels its seats into fanOutSeatChanges' },
};

/** Writers that can take no net, each with its reason. */
const NOT_A_CUT: Record<string, string> = {
    'lib/db/hirePromote.ts#restoreStamp': 'puts a departure stamp back after a failed promote: the member stayed on the Client role',
    'lib/db/users.ts#reactivateUser': 'a gain: a former member comes back',
    'lib/db/users.ts#bulkSetUsersClientFlag': 'the VIP and affiliate flags: no floor reads them',
    'lib/db/users.ts#_toggleClientFlag': 'the VIP and affiliate flags: no floor reads them',
    'lib/db/users.ts#updateUserPreferences': "the member's own preferences: its patch never holds a unit or a role",
    'api/actions/auth.ts#org:claim': 'a gain: the first admin of an org nobody runs yet',
    'lib/db/structure.ts#unlinkNonMembers': 'Clients and removed members off a unit being deleted: neither holds its net, and the unit delete checks the room',
    'lib/db/seeder.ts#seedNewOrganization': 'a new org: nobody is on a net',
    'lib/setup/adminRights.ts#giveAdminNewRights': 'a gain: the rights a newer version added, before the app opens',
    'lib/db/rolesEditor.ts#restoreBareAdminRole': 'a gain, and nothing here calls it',
    'lib/db/uplift/steps/government.ts#endDepartedSeats': 'the one-time uplift: members who left before v16 hold no lease',
    'lib/db/uplift/steps/helpV16.ts#apply': 'a gain: the uplift adds a grant',
    'lib/db/uplift/steps/marketplaceV16.ts#grantSellAsOrg': 'a gain: the uplift adds a grant',
    'lib/db/uplift/steps/peopleOps.ts#clearDeletedHandles': 'the one-time uplift, on removed accounts: its patch holds no unit or role',
    'lib/db/uplift/steps/roles.ts#stripClientGrants': 'the one-time uplift, from the Client role only: a Client holds no net (refused by the Client ROLE ID)',
};

const SERVER_DIRS = ['lib', 'api'];

function sourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(path.join(ROOT, dir))) {
        const rel = `${dir}/${name}`;
        if (statSync(path.join(ROOT, rel)).isDirectory()) out.push(...sourceFiles(rel));
        else if (name.endsWith('.ts') && !name.endsWith('.d.ts') && name !== 'database.types.ts') out.push(rel);
    }
    return out;
}

/** The name a node's enclosing function goes by: a declaration's, or the variable or property holding an arrow. */
function functionNameOf(node: ts.Node): string {
    for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
        if (ts.isFunctionDeclaration(at) && at.name) return at.name.text;
        if (ts.isMethodDeclaration(at) && at.name) return at.name.getText();
        if ((ts.isArrowFunction(at) || ts.isFunctionExpression(at)) && at.parent) {
            const p = at.parent;
            if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
            if (ts.isPropertyAssignment(p)) return ts.isStringLiteralLike(p.name) ? p.name.text : p.name.getText();
        }
    }
    return '(module)';
}

/** The table a write chain names: walks down the receiver to `.from('x')`. */
function tableOfChain(call: ts.CallExpression): string | null {
    let at: ts.Expression = call.expression;
    while (true) {
        if (ts.isPropertyAccessExpression(at)) { at = at.expression; continue; }
        if (ts.isCallExpression(at)) {
            const callee = at.expression;
            if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'from' && at.arguments.length >= 1 && ts.isStringLiteralLike(at.arguments[0])) {
                return at.arguments[0].text;
            }
            at = callee;
            continue;
        }
        return null;
    }
}

const WATCHED_COLUMNS: Record<string, readonly string[]> = { users: ['unit_id', 'role_id', 'tokens_valid_from'], government_position_holders: ['ended_at'] };

/**
 * Whether a write's patch can carry a watched column: a literal naming one, or a shape this scan cannot read (a variable, a
 * spread, a computed key). `users` writes through a literal naming neither are not sites, so a write of `is_duty` is no noise.
 */
function patchCanCarry(arg: ts.Expression | undefined, columns: readonly string[]): boolean {
    if (!arg) return true;
    if (!ts.isObjectLiteralExpression(arg)) return true;
    return arg.properties.some((p) => {
        if (ts.isSpreadAssignment(p)) return true;
        const name = p.name;
        if (!name) return true;
        if (ts.isComputedPropertyName(name)) return true;
        return columns.includes(name.getText().replace(/['"]/g, ''));
    });
}

function writerSites(): Map<string, Set<string>> {
    const sites = new Map<string, Set<string>>();
    for (const file of SERVER_DIRS.flatMap(sourceFiles)) {
        const text = readFileSync(path.join(ROOT, file), 'utf8');
        if (!/role_permissions|\.from\('users'\)|government_position_holders/.test(text)) continue;
        const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
        const visit = (n: ts.Node): void => {
            if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
                const verb = n.expression.name.text;
                if (verb === 'update' || verb === 'upsert' || verb === 'insert' || verb === 'delete') {
                    const table = tableOfChain(n);
                    const site = `${file}#${functionNameOf(n)}`;
                    const add = (what: string) => sites.set(site, (sites.get(site) ?? new Set()).add(what));
                    if (table === 'role_permissions') add(`role_permissions ${verb}`);
                    else if (table && WATCHED_COLUMNS[table] && verb !== 'delete' && verb !== 'insert' && patchCanCarry(n.arguments[0], WATCHED_COLUMNS[table])) add(`${table} ${verb}`);
                }
            }
            ts.forEachChild(n, visit);
        };
        visit(source);
    }
    return sites;
}

describe('the tripwire: a new writer fails until it is classified', () => {
    const sites = writerSites();

    it('every writer found is classified (decide it: a row above, or a reason in NOT_A_CUT)', () => {
        const unclassified = [...sites.keys()].filter((s) => !WRITERS[s] && !NOT_A_CUT[s]);
        expect(unclassified, `new writers, each could take a net: ${unclassified.map((s) => `${s} (${[...(sites.get(s) ?? [])].join(', ')})`).join('; ')}`).toEqual([]);
    });

    it('nothing is classified that no longer exists', () => {
        const stale = [...Object.keys(WRITERS), ...Object.keys(NOT_A_CUT)].filter((s) => !sites.has(s));
        expect(stale).toEqual([]);
    });

    it('it is not vacuous: the scan reads the writers it should', () => {
        expect(sites.has('lib/db/users.ts#updateUser')).toBe(true);
        expect(sites.has('lib/db/rolesEditor.ts#updateRolePermissions')).toBe(true);
        expect(sites.has('lib/db/government/internal.ts#vacateAllPositions')).toBe(true);
        expect(sites.has('lib/db/users.ts#revokeUserSessions')).toBe(true);
    });

    it('every signalling writer drives a row of the table above; delete a row and this goes red', () => {
        const driven = new Set(ROWS.map((r) => r.writer));
        // Each driven through the function that holds it.
        const alias: Record<string, string> = {
            bulkAssignUsersScalar: 'bulkAssignUsersUnit',
            undoInsertedGrants: 'updateRolePermissions',
        };
        const missing = Object.entries(WRITERS)
            .filter(([, c]) => c.is === 'signals')
            .map(([site]) => site.slice(site.indexOf('#') + 1))
            .filter((fn) => !driven.has(alias[fn] ?? fn));
        expect(missing).toEqual([]);
    });
});

