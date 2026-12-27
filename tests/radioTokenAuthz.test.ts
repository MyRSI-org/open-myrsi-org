import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// LiveKit radio channel-level authorization on token issuance
// =============================================================================
//
// The server talks to Supabase with the SERVICE-ROLE key (RLS bypassed) and the
// radio token's `roomJoin` grant is the ONLY thing LiveKit checks before letting
// a client into a voice room. Before this fix, `generateRadioToken` stamped the
// fully caller-controlled `room` string straight into `at.addGrant({ room })`
// with NO authorization — any authed member (gated only by the `user:manage:self`
// pseudo-perm every member holds) could mint a join token for ANY staff / other-
// unit / restricted channel. The only access control was the CLIENT-SIDE
// disconnect in RadioWidget.tsx.
//
// These tests prove the server now RESOLVES + VALIDATES the requested channel
// against the org's channel set before granting, refuses unauthorized channels
// (no token minted), still mints for legitimately-visible channels, and never
// stamps the raw client string into the grant.
//
// Behaviour-true supabase stub: each case seeds the few rows the authz decision
// reads (the caller's user row + perms, the unit, the radio_channels row, the
// request + responders) and the stub applies the accumulated `.eq()` predicates
// as a WHERE. LiveKit is mocked so AccessToken records the granted room and a
// token is only "minted" when `toJwt()` is reached (i.e. authz passed).

interface SeededUser {
    id: number;
    organization_id: string;
    unit_id: number | null;
    roleName: string;
    /** users.role_id — isClientCaller compares it with the org's system Client role id. */
    role_id: number;
    perms: string[];
    /** Roster display name — the only value allowed into the token's `name` claim. */
    name?: string;
    /** The RSI handle: an op net on a joint operation names its caller by their guest label. */
    rsi_handle?: string;
    // Optional clearance context for the op-radio gate: toUser maps
    // clearance_level.level and limiting_markers[].marker.
    clearance?: number;
    markerIds?: number[];
}

const h = vi.hoisted(() => {
    const h_deleted = new Set<number>();
    const state = {
        deleted: h_deleted,
        suspended: new Set<string>(),
        banned: [] as Array<{ id: number; organization_id: string; user_id: number; expires_at: string | null; lifted_at: string | null; banned_at: string; reason: string }>,
        tokenTtls: [] as Array<string | undefined>,
        users: [] as SeededUser[],
        units: [] as Array<{ id: number; organization_id: string; has_radio_channel: boolean }>,
        radio_channels: [] as Array<{ id: string; organization_id: string }>,
        // `status` is what the request-net gate reads: only an OPEN request's net mints.
        service_requests: [] as Array<{ id: string; organization_id: string; client_id: number; status?: string }>,
        request_responders: [] as Array<{ request_id: string; user_id: number }>,
        // Op-radio gate tables. `limiting_markers` mirrors the embed alias the
        // generateOpRadioToken select uses, so the stub returns it verbatim.
        operations: [] as Array<{ id: string; organization_id: string; owner_id: number | null; status?: string; clearance_level: number; limiting_markers: Array<{ marker: { id: number } }> }>,
        operation_allied_orgs: [] as Array<{ id: number; operation_id: string; organization_id: string; accepted: boolean }>,
        // The org's system roles (getSystemRoles → isClientCaller, the Client ROLE-ID belt) and
        // its module switches (isModuleOn(host, 'operations') on the op-radio mint).
        roles: [] as Array<{ id: number; organization_id: string; name: string; is_system: boolean }>,
        organizations: [] as Array<{ id: string; features: Record<string, unknown>; slug?: string; name?: string }>,
        // First sight: every ensureRequestNet(organizationId, requestId) the minter made.
        sighted: [] as Array<[string, string]>,
        sightThrows: false,
        // The room actually stamped into the LiveKit grant (null until addGrant runs).
        grantedRoom: null as string | null,
        // The identity/name claims the token was minted WITH. `name` is what every
        // other participant renders, so it must be server-derived, never client input.
        grantedIdentity: null as string | null,
        grantedName: null as string | null,
        // The room createRoom() was called with (server-derived name).
        createdRoom: null as string | null,
        // True once toJwt() resolves — i.e. a token was minted.
        tokenMinted: false,
    };

    function rowsFor(table: string): Array<Record<string, unknown>> {
        switch (table) {
            case 'users':
                // Project the nested role/permission/unit join shape that getUserById's
                // USER_SELECT_QUERY returns and toUser maps. loadRadioCaller now derives
                // its caller context from that canonical mapped User (single source of
                // truth with the RadioWidget gate), so the stub must embed the same
                // `role` (name + permissions) and `unit` (id) shapes toUser dereferences.
                return state.users.map(u => ({
                    id: u.id,
                    organization_id: u.organization_id,
                    unit_id: u.unit_id,
                    role_id: u.role_id,
                    name: u.name ?? `Seeded ${u.id}`,
                    rsi_handle: u.rsi_handle ?? null,
                    deleted_at: state.deleted.has(u.id) ? '2026-09-01T00:00:00Z' : null,
                    role: {
                        id: 0,
                        name: u.roleName,
                        role_permissions: u.perms.map(p => ({ permission: { name: p } })),
                    },
                    // toUser reads `dbUser.unit?.id` for the unit-channel gate; embed it.
                    unit: u.unit_id != null ? { id: u.unit_id } : null,
                    // Clearance context for the op-radio gate — same embed shapes
                    // toUser maps (clearance_level.level / [].marker.id).
                    clearance_level: u.clearance != null ? { level: u.clearance } : null,
                    limiting_markers: (u.markerIds || []).map(id => ({ marker: { id } })),
                }));
            case 'units': return state.units as unknown as Array<Record<string, unknown>>;
            case 'radio_channels': return state.radio_channels as unknown as Array<Record<string, unknown>>;
            case 'service_requests': return state.service_requests as unknown as Array<Record<string, unknown>>;
            case 'request_responders': return state.request_responders as unknown as Array<Record<string, unknown>>;
            case 'operations': return state.operations as unknown as Array<Record<string, unknown>>;
            case 'operation_allied_orgs': return state.operation_allied_orgs as unknown as Array<Record<string, unknown>>;
            case 'roles': return state.roles as unknown as Array<Record<string, unknown>>;
            case 'organizations': return state.organizations as unknown as Array<Record<string, unknown>>;
            case 'organization_bans': return state.banned as unknown as Array<Record<string, unknown>>;
            default: return [];
        }
    }

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        const inPreds: Array<[string, string[]]> = [];
        const nullPreds: string[] = [];
        const settle = () =>
            rowsFor(table).filter(r => preds.every(([col, val]) => String(r[col]) === String(val)) && inPreds.every(([col, vals]) => vals.includes(String(r[col])))
                && nullPreds.every(col => r[col] === null || r[col] === undefined));
        const builder: any = {
            select: () => builder,
            eq: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            // The op net's guest label reads by id lists and caps each read.
            in: (col: string, vals: unknown[]) => { inPreds.push([col, vals.map(String)]); return builder; },
            // The floor loads a LIVE member and reads their ban (no ban row in this world unless a test adds one).
            is: (col: string, val: unknown) => { if (val === null) nullPreds.push(col); return builder; },
            or: () => builder,
            limit: () => builder,
            ilike: () => builder,
            // getSystemRoles orders its read; the seeded rows are already in id order.
            order: () => builder,
            maybeSingle: async () => ({ data: settle()[0] ?? null, error: null }),
            single: async () => ({ data: settle()[0] ?? null, error: null }),
            then: (resolve: (v: { data: Array<Record<string, unknown>> | null; error: null }) => unknown) =>
                resolve({ data: settle(), error: null }),
        };
        return builder;
    }

    const supabaseStub = { from: (table: string) => makeBuilder(table) };

    return { state, supabaseStub };
});

// radio.ts imports the service-role client from lib/db/common.js, which re-exports
// from lib/supabaseServer.js. Mock the root so common.ts + db/system.ts
// (assertUnitAccess) all run against the seeded stub.
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: () => undefined,
}));

// Per-org LiveKit creds — return real-looking strings so the radio config check passes.
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: async (_org: string | undefined, key: string) => {
        if (key === 'LIVEKIT_API_KEY') return 'devkey';
        if (key === 'LIVEKIT_API_SECRET') return 'devsecret';
        if (key === 'LIVEKIT_URL') return 'wss://livekit.example';
        return null;
    },
}));

// LiveKit SDK: AccessToken records the granted room and "mints" only on toJwt(). The granted room on LiveKit is the host
// org's tagged name (lib/livekitRoomName.ts); every net here is on org-alpha's LiveKit (an operation's on its host's), so
// the grant is read back as the app's room only when it carries that org's tag.
vi.mock('livekit-server-sdk', async () => {
    const { appRoomOf } = await import('../lib/livekitRoomName');
    class AccessToken {
        constructor(_key: string, _secret: string, opts?: { identity?: string; name?: string; ttl?: string }) {
            h.state.grantedIdentity = opts?.identity ?? null;
            h.state.grantedName = opts?.name ?? null;
            h.state.tokenTtls.push(opts?.ttl);
        }
        addGrant(grant: { roomJoin?: boolean; room?: string }) {
            h.state.grantedRoom = grant.room === undefined ? null : (appRoomOf('org-alpha', grant.room) ?? `not-org-alpha:${grant.room}`);
        }
        async toJwt() {
            h.state.tokenMinted = true;
            return 'jwt.token.value';
        }
    }
    return { AccessToken };
});

// The RoomService calls no longer go through the SDK: lib/livekitRooms.ts speaks
// Twirp over safeShardFetch so the socket is pinned, redirects refused, and time and
// bytes bounded. Mocked here so these authz tests make no network attempt — without
// it every case waits on a real getaddrinfo for the reserved .example name.
// assertPublicLiveKitUrl stays REAL, so the seeded wss://livekit.example must still
// pass the string rules the write guard applies.
vi.mock('../lib/livekitRooms.js', () => ({
    createRoom: async (_u: string, _k: string, _s: string, opts: { name: string }) => { h.state.createdRoom = opts.name; },
    listRooms: async () => [],
    listParticipants: async () => [],
    deleteRoom: async () => undefined,
}));

// The floor refuses a suspended org. The org gate's own reads are tests/orgEnforcement*'s; here, its answer.
vi.mock('../lib/db/organizations.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations.js')>()),
    getOrgEnforcement: async (org: string) => ({
        suspended: h.state.suspended.has(org), suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null,
    }),
}));

// First sight: the minter calls lib/db/comms.ts ensureRequestNet after it issues a request-room
// token. Recorded here, so a test can say exactly when a request's net row is (and is not) written.
vi.mock('../lib/db/comms.js', () => ({
    ensureRequestNet: async (organizationId: string, requestId: string) => {
        h.state.sighted.push([organizationId, requestId]);
        if (h.state.sightThrows) throw new Error('comms_nets is not there yet');
    },
}));

// Here no org is withheld from another.
vi.mock('../lib/db/alliances/reads/partners.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/alliances/reads/partners.js')>()),
    orgsWithheldFrom: async () => new Set<string>(),
}));

import { generateRadioToken, generateOpRadioToken, resolveAndAuthorizeRadioRoom, RADIO_TOKEN_TTL, REQUEST_NET_CLOSED_WORDS, OP_NET_CLOSED_WORDS } from '../lib/radio';
import { radioTokenLimiter } from '../lib/authRateLimit';
import { opNetIdentityOf } from '../lib/db/opGuests';
import { cache } from '../lib/cache';
import { systemRoleRows } from './fixtures/upliftRowStore';
import { ServiceRequestStatus, OperationStatus } from '../types';

const ORG = 'org-alpha';
const OTHER_ORG = 'org-bravo';

// The system roles, in getSystemRoles' order (Client, Member, Dispatcher, Admin). A custom role
// is any other id: it is never "the Client role", whatever it holds.
const ROLE_IDS: Record<string, { client: number; member: number; custom: number }> = {
    [ORG]: { client: 101, member: 102, custom: 150 },
    [OTHER_ORG]: { client: 201, member: 202, custom: 250 },
};

// Permission tiers used by the channel-authz decision.
const STAFF_PERMS = ['user:manage:self', 'operations:view', 'request:accept', 'user:view:roster'];
const CLIENT_PERMS = ['request:create', 'request:cancel', 'request:rate', 'marketplace:view', 'marketplace:contract', 'user:manage:self'];
const MANAGER_PERMS = [...STAFF_PERMS, 'radio:manage', 'admin:access'];

function seedUser(u: Partial<SeededUser> & { id: number }) {
    const org = u.organization_id ?? ORG;
    const roleName = u.roleName ?? 'Member';
    const ids = ROLE_IDS[org];
    const defaultRoleId = roleName === 'Client' ? ids.client : roleName === 'Member' ? ids.member : ids.custom;
    h.state.users.push({
        id: u.id,
        organization_id: org,
        unit_id: u.unit_id ?? null,
        roleName,
        role_id: u.role_id ?? defaultRoleId,
        perms: u.perms ?? STAFF_PERMS,
        clearance: u.clearance,
        markerIds: u.markerIds,
        name: u.name,
        rsi_handle: u.rsi_handle,
    });
}

beforeEach(() => {
    h.state.users = [];
    h.state.units = [];
    h.state.radio_channels = [];
    h.state.service_requests = [];
    h.state.request_responders = [];
    h.state.operations = [];
    h.state.operation_allied_orgs = [];
    h.state.roles = [...systemRoleRows(ORG, 101), ...systemRoleRows(OTHER_ORG, 201)] as typeof h.state.roles;
    h.state.organizations = [{ id: ORG, features: {} }, { id: OTHER_ORG, features: {} }];
    h.state.sighted = [];
    h.state.sightThrows = false;
    h.state.grantedRoom = null;
    h.state.grantedIdentity = null;
    h.state.grantedName = null;
    h.state.createdRoom = null;
    h.state.tokenMinted = false;
    h.state.tokenTtls = [];
    h.state.deleted = new Set();
    h.state.suspended = new Set();
    h.state.banned = [];
    // The daily mint budget is process-global state; a test that spends it would
    // otherwise silently break every test after it.
    radioTokenLimiter._reset();
    // getSystemRoles and the module switches are memoised per org for minutes.
    cache.clear();
});

// -----------------------------------------------------------------------------
// REFUSALS — no token may be minted for an unauthorized channel.
// -----------------------------------------------------------------------------
// The operation net answers one set of words for every refusal (lib/radio.ts OP_NET_REFUSED_WORDS).
const OP_NET_REFUSED = "You are not authorized to join this operation's radio.";

describe('generateRadioToken refuses unauthorized channels (no token minted)', () => {
    it('refuses a CLIENT requesting a base/staff channel', async () => {
        seedUser({ id: 1, roleName: 'Client', perms: CLIENT_PERMS });
        h.state.radio_channels.push({ id: 'dispatch', organization_id: ORG });

        await expect(
            generateRadioToken('1', 'radio-dispatch', ORG),
        ).rejects.toThrow(/not authorized/i);
        expect(h.state.tokenMinted).toBe(false);
        expect(h.state.grantedRoom).toBeNull();
    });

    it('refuses a CUSTOM client-tier role (e.g. "Guest") a base/staff channel — no fail-open', async () => {
        // REGRESSION (HIGH): a tenant admin can mint a NON-system custom role whose
        // name is neither '' nor 'client' but which carries ONLY client-default perms.
        // The old gate (`!hasStaffPerm && (roleName === '' || roleName === 'client')`)
        // computed isClient=FALSE for such a role and FAILED OPEN, letting the user
        // mint a base/staff channel token. The parity-correct gate keys purely off the
        // staff-tier perms, so a perms-poor custom role is correctly treated as a Client
        // and DENIED. Revert isClient to the roleName-based form and this goes RED.
        seedUser({ id: 7, roleName: 'Guest', perms: CLIENT_PERMS });
        h.state.radio_channels.push({ id: 'dispatch', organization_id: ORG });

        await expect(
            generateRadioToken('7', 'radio-dispatch', ORG),
        ).rejects.toThrow(/not authorized/i);
        expect(h.state.tokenMinted).toBe(false);
        expect(h.state.grantedRoom).toBeNull();
    });

    it("refuses a member requesting ANOTHER unit's squad channel", async () => {
        seedUser({ id: 2, unit_id: 10, perms: STAFF_PERMS });
        // unit 20 exists in the org but the caller is in unit 10.
        h.state.units.push({ id: 20, organization_id: ORG, has_radio_channel: true });

        await expect(
            generateRadioToken('2', 'radio-unit-20', ORG),
        ).rejects.toThrow(/not authorized/i);
        expect(h.state.tokenMinted).toBe(false);
        expect(h.state.grantedRoom).toBeNull();
    });

    it('refuses a member requesting a request/mission channel they are not a party to', async () => {
        seedUser({ id: 3, perms: STAFF_PERMS });
        // Request belongs to org but client is user 99 and there are no responders.
        h.state.service_requests.push({ id: 'REQ-1', organization_id: ORG, client_id: 99, status: 'Accepted' });

        await expect(
            generateRadioToken('3', 'radio-req-REQ-1', ORG),
        ).rejects.toThrow(/not authorized/i);
        expect(h.state.tokenMinted).toBe(false);
    });

    it('refuses a base channel that does not exist in the caller org (cross-org / forged id)', async () => {
        seedUser({ id: 4, perms: STAFF_PERMS });
        // The channel exists only in OTHER_ORG.
        h.state.radio_channels.push({ id: 'secret-staff', organization_id: OTHER_ORG });

        await expect(
            generateRadioToken('4', 'radio-secret-staff', ORG),
        ).rejects.toThrow(/not authorized/i);
        expect(h.state.tokenMinted).toBe(false);
    });

    it('refuses a malformed room string that does not match the radio- contract', async () => {
        seedUser({ id: 5, perms: STAFF_PERMS });
        await expect(
            generateRadioToken('5', 'arbitrary-room-name', ORG),
        ).rejects.toThrow(/not authorized/i);
        expect(h.state.tokenMinted).toBe(false);
        // Critically: the raw client string was NEVER granted.
        expect(h.state.grantedRoom).not.toBe('arbitrary-room-name');
        expect(h.state.grantedRoom).toBeNull();
    });

    it('refuses a caller not present in the org (resolved server-side, not trusted)', async () => {
        // No user seeded for id 6 in ORG.
        h.state.radio_channels.push({ id: 'dispatch', organization_id: ORG });
        await expect(
            generateRadioToken('6', 'radio-dispatch', ORG),
        ).rejects.toThrow();
        expect(h.state.tokenMinted).toBe(false);
    });
});

// -----------------------------------------------------------------------------
// ALLOWED — legitimately-visible channels still mint, with a server-derived room.
// -----------------------------------------------------------------------------
describe('generateRadioToken mints for legitimately-visible channels', () => {
    it('mints a staff base channel for a non-Client member, granting the server-derived room', async () => {
        seedUser({ id: 10, perms: STAFF_PERMS });
        h.state.radio_channels.push({ id: 'dispatch', organization_id: ORG });

        const result = await generateRadioToken('10', 'radio-dispatch', ORG);
        expect(result.livekitToken).toBe('jwt.token.value');
        expect(h.state.tokenMinted).toBe(true);
        // The granted room is the SERVER-DERIVED name, not blindly the raw input.
        expect(h.state.grantedRoom).toBe('radio-dispatch');
        expect(h.state.createdRoom).toBe('radio-dispatch');
    });

    it('mints a staff base channel for a CUSTOM-named Member-tier role (has request:accept)', async () => {
        // Parity the other direction: a NON-system custom role name ("Trainee") that
        // nonetheless carries a staff-tier perm (request:accept — the Member marker in
        // the mapper) is NOT a Client and may mint a base/staff channel. This pins the
        // gate to the perm set, not the role name, so the regression fix doesn't over-
        // close legitimate Member-tier custom roles.
        seedUser({ id: 15, roleName: 'Trainee', perms: ['user:manage:self', 'request:accept'] });
        h.state.radio_channels.push({ id: 'tac-net', organization_id: ORG });

        const result = await generateRadioToken('15', 'radio-tac-net', ORG);
        expect(result.livekitToken).toBe('jwt.token.value');
        expect(h.state.tokenMinted).toBe(true);
        expect(h.state.grantedRoom).toBe('radio-tac-net');
    });

    it('mints a base channel for a staff-NAMED role stripped of request:accept/user:toggle_duty (over-restriction regression)', async () => {
        // OVER-RESTRICTION REGRESSION (the round-3 fix): a tenant admin can keep a
        // staff-NAMED role ("Member") but customize it to DROP request:accept +
        // user:toggle_duty while keeping other staff perms (operations:view). The
        // mapper's toUser classifies this by the role NAME branch → UserRole.Member,
        // so the client RadioWidget renders base channels to them. The OLD radio gate
        // recomputed isClient from the 5-perm staff set ALONE (ignoring the name
        // branch) → isClient=true → it DENIED this legit staff member their own base
        // channel (base_channel_client). Deriving isClient from the canonical mapped
        // user.role (=== Member here) fixes it. Revert loadRadioCaller to the
        // perm-set-only isClient and this case goes RED (rejects /not authorized/).
        seedUser({ id: 16, roleName: 'Member', perms: ['user:manage:self', 'operations:view'] });
        h.state.radio_channels.push({ id: 'ops-net', organization_id: ORG });

        const result = await generateRadioToken('16', 'radio-ops-net', ORG);
        expect(result.livekitToken).toBe('jwt.token.value');
        expect(h.state.tokenMinted).toBe(true);
        expect(h.state.grantedRoom).toBe('radio-ops-net');
    });

    it("mints a member's OWN unit squad channel", async () => {
        seedUser({ id: 11, unit_id: 10, perms: STAFF_PERMS });
        h.state.units.push({ id: 10, organization_id: ORG, has_radio_channel: true });

        const result = await generateRadioToken('11', 'radio-unit-10', ORG);
        expect(result.livekitToken).toBe('jwt.token.value');
        expect(h.state.grantedRoom).toBe('radio-unit-10');
    });

    it('mints a mission channel for the request owner (client)', async () => {
        seedUser({ id: 12, roleName: 'Client', perms: CLIENT_PERMS });
        h.state.service_requests.push({ id: 'REQ-9', organization_id: ORG, client_id: 12, status: 'Accepted' });

        const result = await generateRadioToken('12', 'radio-req-REQ-9', ORG);
        expect(result.livekitToken).toBe('jwt.token.value');
        expect(h.state.grantedRoom).toBe('radio-req-REQ-9');
    });

    it('mints a mission channel for an assigned responder', async () => {
        seedUser({ id: 13, perms: STAFF_PERMS });
        h.state.service_requests.push({ id: 'REQ-7', organization_id: ORG, client_id: 99, status: 'In-Progress' });
        h.state.request_responders.push({ request_id: 'REQ-7', user_id: 13 });

        const result = await generateRadioToken('13', 'radio-req-REQ-7', ORG);
        expect(result.livekitToken).toBe('jwt.token.value');
        expect(h.state.grantedRoom).toBe('radio-req-REQ-7');
    });

    it('lets a radio:manage holder bypass the channel-type gate for any in-org channel', async () => {
        seedUser({ id: 14, perms: MANAGER_PERMS });
        // Manager is in NO unit, yet can mint another unit's squad channel.
        h.state.units.push({ id: 50, organization_id: ORG, has_radio_channel: true });

        const result = await generateRadioToken('14', 'radio-unit-50', ORG);
        expect(result.livekitToken).toBe('jwt.token.value');
        expect(h.state.grantedRoom).toBe('radio-unit-50');
    });
});

// -----------------------------------------------------------------------------
// The resolver itself returns a server-derived name (never the raw client string)
// and refuses cross-org / malformed input.
// -----------------------------------------------------------------------------
describe('resolveAndAuthorizeRadioRoom is server-authoritative', () => {
    it('returns the re-derived room name for a legit base channel', async () => {
        seedUser({ id: 20, perms: STAFF_PERMS });
        h.state.radio_channels.push({ id: 'tac-1', organization_id: ORG });
        const { room } = await resolveAndAuthorizeRadioRoom(20, ORG, 'radio-tac-1');
        expect(room).toBe('radio-tac-1');
    });

    it('also returns the caller\'s canonical roster name for the token minters', async () => {
        seedUser({ id: 22, perms: STAFF_PERMS, name: 'Rosterlisted Rachel' });
        h.state.radio_channels.push({ id: 'tac-1', organization_id: ORG });
        const { callerName } = await resolveAndAuthorizeRadioRoom(22, ORG, 'radio-tac-1');
        expect(callerName).toBe('Rosterlisted Rachel');
    });

    it('throws (not silently passes through) for an unauthorized channel', async () => {
        seedUser({ id: 21, roleName: 'Client', perms: CLIENT_PERMS });
        h.state.radio_channels.push({ id: 'tac-1', organization_id: ORG });
        await expect(resolveAndAuthorizeRadioRoom(21, ORG, 'radio-tac-1')).rejects.toThrow(/not authorized/i);
    });

    it('refuses without an organization context', async () => {
        await expect(resolveAndAuthorizeRadioRoom(1, '', 'radio-dispatch')).rejects.toThrow();
    });
});

// -----------------------------------------------------------------------------
// IDENTITY — the `name` claim is what every other participant and the radio:manage
// console render (getRadioStatus → participantNames). Both minters now resolve it
// from the caller's roster row; neither accepts a name argument, so these tests are
// also a signature guard against reintroducing one.
// -----------------------------------------------------------------------------
describe('token identity claims are server-derived, not client-supplied', () => {
    const IDENT_OP = 'op-identity-1';

    it('stamps the roster name — not any caller-provided string — on a base channel', async () => {
        seedUser({ id: 40, perms: STAFF_PERMS, name: 'Ordinary Owen' });
        h.state.radio_channels.push({ id: 'dispatch', organization_id: ORG });

        await generateRadioToken('40', 'radio-dispatch', ORG);

        expect(h.state.tokenMinted).toBe(true);
        expect(h.state.grantedName).toBe('Ordinary Owen');
        expect(h.state.grantedIdentity).toBe('40');
        // generateRadioToken takes (userId, room, organizationId, listen) — a name argument would land in
        // the `room` slot and fail authorization outright, and the fourth is the listening mark, which
        // refuses anything but talk / monitor: a name there mints nothing.
        expect(generateRadioToken.length).toBe(4);
        h.state.tokenMinted = false;
        await expect(generateRadioToken('40', 'radio-dispatch', ORG, 'Mallory' as never)).rejects.toThrow(/Select talk or listen/);
        expect(h.state.tokenMinted).toBe(false);
    });

    it('names every caller on a JOINT op net by their guest label, never their roster name', async () => {
        // The ally leg is the higher-value surface: this caller is legitimately admitted
        // from ANOTHER organization, so a client-chosen name would let them present
        // themselves to the host org's operators as anyone at all.
        seedUser({ id: 41, organization_id: OTHER_ORG, perms: STAFF_PERMS, name: 'Allied Ada', rsi_handle: 'AdaFlies' });
        h.state.organizations = [{ id: ORG, features: {}, slug: 'alpha', name: 'Alpha' }, { id: OTHER_ORG, features: {}, slug: 'bravo', name: 'Bravo' }];
        h.state.operations.push({ id: IDENT_OP, organization_id: ORG, owner_id: null, status: 'Active', clearance_level: 0, limiting_markers: [] });
        h.state.operation_allied_orgs.push({ id: 1, operation_id: IDENT_OP, organization_id: OTHER_ORG, accepted: true });

        await generateOpRadioToken('41', IDENT_OP, OTHER_ORG);

        expect(h.state.tokenMinted).toBe(true);
        // The room is shared with the host org: the label (RSI handle, no callsign on record, and the org's code), not the name.
        expect(h.state.grantedName).toBe('AdaFlies · BRAVO');
        // And known by an identity nobody in the room reads a user id out of.
        expect(h.state.grantedIdentity).toBe(opNetIdentityOf(IDENT_OP, 41));
        expect(h.state.grantedIdentity).toMatch(/^g-[0-9a-f]{32}$/);
        expect(generateOpRadioToken.length).toBe(4);
    });

    it('takes the name through the canonical mapper, so a nameless row yields its fallback', async () => {
        // Proves the claim is sourced from toUser (which resolves display_name override →
        // Discord name → 'Unknown') and not from anything the caller could influence.
        seedUser({ id: 42, perms: STAFF_PERMS, name: '' });
        h.state.radio_channels.push({ id: 'dispatch', organization_id: ORG });

        await generateRadioToken('42', 'radio-dispatch', ORG);

        expect(h.state.grantedName).toBe('Unknown');
    });
});

// -----------------------------------------------------------------------------
// Op-radio token clearance/marker gate
// -----------------------------------------------------------------------------
// Before the fix, generateOpRadioToken checked only host-org-OR-accepted-ally at
// the ORG level and then minted — any member of the host org, or of ANY accepted
// allied org, could join a compartmented op's voice net. The gate now mirrors
// the in-app read (viewerCanSeeOperation): operations:manage / owner bypass,
// clearance cap, AND-all limiting markers — for host AND allied callers alike.
describe('generateOpRadioToken enforces op clearance/markers', () => {
    const OP = 'op-1';
    function seedOp(over: Partial<(typeof h.state.operations)[number]> = {}) {
        h.state.operations.push({
            id: OP, organization_id: ORG, owner_id: null, status: 'Active',
            clearance_level: 0, limiting_markers: [], ...over,
        });
    }

    it('refuses a host-org member below the op clearance (no token minted)', async () => {
        seedUser({ id: 30, perms: STAFF_PERMS, clearance: 0 });
        seedOp({ clearance_level: 2 });
        await expect(
            generateOpRadioToken('30', OP, ORG),
        ).rejects.toThrow(/not authorized/i);
        expect(h.state.tokenMinted).toBe(false);
        expect(h.state.grantedRoom).toBeNull();
    });

    it('refuses a host-org member missing a limiting marker', async () => {
        seedUser({ id: 31, perms: STAFF_PERMS, clearance: 3, markerIds: [] });
        seedOp({ limiting_markers: [{ marker: { id: 5 } }] });
        await expect(
            generateOpRadioToken('31', OP, ORG),
        ).rejects.toThrow(/not authorized/i);
        expect(h.state.tokenMinted).toBe(false);
    });

    it('refuses an ACCEPTED ALLIED member on a marked op (allied callers are clearance-gated too)', async () => {
        // The pre-fix behaviour handed HOST-org LiveKit creds to every member of
        // every accepted allied org with zero per-user check — the worst variant.
        seedUser({ id: 32, organization_id: OTHER_ORG, perms: STAFF_PERMS, clearance: 3 });
        seedOp({ limiting_markers: [{ marker: { id: 5 } }] });
        h.state.operation_allied_orgs.push({ id: 1, operation_id: OP, organization_id: OTHER_ORG, accepted: true });
        await expect(
            generateOpRadioToken('32', OP, OTHER_ORG),
        ).rejects.toThrow(/not authorized/i);
        expect(h.state.tokenMinted).toBe(false);
    });

    it('refuses a NON-allied foreign-org caller before any clearance logic', async () => {
        seedUser({ id: 33, organization_id: OTHER_ORG, perms: STAFF_PERMS, clearance: 3 });
        seedOp();
        // Another org's operation reads as a missing one, words and class alike; the floor's one refusal.
        const foreign = await generateOpRadioToken('33', OP, OTHER_ORG).catch((e: unknown) => e);
        const missing = await generateOpRadioToken('33', '9f1c2d3e-0000-4000-8000-00000000dead', OTHER_ORG).catch((e: unknown) => e);
        expect(foreign).toBeInstanceOf(Error);
        expect((foreign as Error).message).toBe(OP_NET_REFUSED);
        expect((foreign as Error).message).toBe((missing as Error).message);
        expect((foreign as Error).constructor).toBe((missing as Error).constructor);
        expect(h.state.tokenMinted).toBe(false);
    });

    it('fails closed when the caller org context is missing', async () => {
        seedUser({ id: 34, perms: STAFF_PERMS });
        seedOp();
        await expect(
            generateOpRadioToken('34', OP, undefined),
        ).rejects.toThrow(OP_NET_REFUSED);
        expect(h.state.tokenMinted).toBe(false);
    });

    it('refuses a caller id not resolvable in the caller org', async () => {
        // user 35 exists only in OTHER_ORG but claims ORG context.
        seedUser({ id: 35, organization_id: OTHER_ORG, perms: STAFF_PERMS });
        seedOp();
        await expect(
            generateOpRadioToken('35', OP, ORG),
        ).rejects.toThrow(OP_NET_REFUSED);
        expect(h.state.tokenMinted).toBe(false);
    });

    it('mints for a host-org member on an unrestricted op (server-derived room)', async () => {
        seedUser({ id: 36, perms: STAFF_PERMS, clearance: 0 });
        seedOp();
        const result = await generateOpRadioToken('36', OP, ORG);
        expect(result.livekitToken).toBe('jwt.token.value');
        expect(h.state.grantedRoom).toBe(`op-radio-${OP}`);
    });

    it('mints for a cleared+marked host-org member on a marked op', async () => {
        seedUser({ id: 37, perms: STAFF_PERMS, clearance: 2, markerIds: [5] });
        seedOp({ clearance_level: 2, limiting_markers: [{ marker: { id: 5 } }] });
        const result = await generateOpRadioToken('37', OP, ORG);
        expect(result.livekitToken).toBe('jwt.token.value');
        expect(h.state.grantedRoom).toBe(`op-radio-${OP}`);
    });

    it('mints for an operations:manage holder regardless of markers (bypass parity with the in-app read)', async () => {
        seedUser({ id: 38, perms: [...STAFF_PERMS, 'operations:manage'], clearance: 0 });
        seedOp({ clearance_level: 3, limiting_markers: [{ marker: { id: 9 } }] });
        const result = await generateOpRadioToken('38', OP, ORG);
        expect(result.livekitToken).toBe('jwt.token.value');
    });

    it("refuses an accepted ALLY's operations:manage holder on the host's classified or marked op", async () => {
        // The manage bypass of viewerCanSeeOperation holds only inside the operation's HOST org; the
        // in-app read already refuses an ally's manager the host's classified op, so its voice net
        // must too.
        seedUser({ id: 40, organization_id: OTHER_ORG, perms: [...STAFF_PERMS, 'operations:manage'], clearance: 0 });
        seedOp({ clearance_level: 3, limiting_markers: [{ marker: { id: 9 } }] });
        h.state.operation_allied_orgs.push({ id: 3, operation_id: OP, organization_id: OTHER_ORG, accepted: true });
        await expect(generateOpRadioToken('40', OP, OTHER_ORG)).rejects.toThrow(/not authorized/i);
        expect(h.state.tokenMinted).toBe(false);
        expect(h.state.grantedRoom).toBeNull();
        // …while the HOST's own manager keeps the bypass (parity with the in-app read).
        seedUser({ id: 41, perms: [...STAFF_PERMS, 'operations:manage'], clearance: 0 });
        await expect(generateOpRadioToken('41', OP, ORG)).resolves.toMatchObject({ livekitToken: 'jwt.token.value' });
    });

    it('mints for an accepted allied member on an UNRESTRICTED op (joint-op voice still works)', async () => {
        seedUser({ id: 39, organization_id: OTHER_ORG, perms: STAFF_PERMS, clearance: 0 });
        seedOp();
        h.state.operation_allied_orgs.push({ id: 2, operation_id: OP, organization_id: OTHER_ORG, accepted: true });
        const result = await generateOpRadioToken('39', OP, OTHER_ORG);
        expect(result.livekitToken).toBe('jwt.token.value');
        expect(h.state.grantedRoom).toBe(`op-radio-${OP}`);
    });
});

// -----------------------------------------------------------------------------
// DAILY MINT BUDGET
// -----------------------------------------------------------------------------
// The authorization above answers "may this member join THIS room" and says
// nothing about how often. Each token is a 6h LiveKit credential billed in
// participant minutes against the ORG's own LiveKit account (getOrgSecret), and
// radio:token is a member-tier action — so an unbounded mint loop is a bill the
// org never agreed to, and enough parked participants to degrade the net for the
// people actually using it.
//
// The cap is deliberately far above human use: joining a channel twenty times a
// day, for ten days, is 200.
describe('token minting is bounded per member per day', () => {
    const DAILY_MAX = 200;

    function seedStaffChannel(id: number) {
        seedUser({ id, perms: STAFF_PERMS });
        h.state.radio_channels.push({ id: 'dispatch', organization_id: ORG });
    }

    it('mints freely below the ceiling', async () => {
        seedStaffChannel(20);
        for (let i = 0; i < 5; i++) {
            await expect(generateRadioToken('20', 'radio-dispatch', ORG)).resolves.toBeDefined();
        }
    });

    it('REFUSES past the ceiling, and mints no token', async () => {
        seedStaffChannel(21);
        for (let i = 0; i < DAILY_MAX; i++) await generateRadioToken('21', 'radio-dispatch', ORG);

        h.state.tokenMinted = false;
        await expect(generateRadioToken('21', 'radio-dispatch', ORG))
            .rejects.toThrow("You've joined nets 200 times today. You can join again in 24 hours.");
        expect(h.state.tokenMinted).toBe(false);
    });

    it('is keyed per member — one member\'s spree does not silence the org', async () => {
        seedUser({ id: 22, perms: STAFF_PERMS });
        seedUser({ id: 23, perms: STAFF_PERMS });
        h.state.radio_channels.push({ id: 'dispatch', organization_id: ORG });

        for (let i = 0; i < DAILY_MAX; i++) await generateRadioToken('22', 'radio-dispatch', ORG);
        await expect(generateRadioToken('22', 'radio-dispatch', ORG)).rejects.toThrow();
        await expect(generateRadioToken('23', 'radio-dispatch', ORG)).resolves.toBeDefined();
    });

    it('is keyed per ORG as well as per member', async () => {
        // User ids are per-tenant integers, so keying on the id alone would collide
        // id 24 in every org on the platform into one bucket.
        seedUser({ id: 24, perms: STAFF_PERMS });
        seedUser({ id: 24, organization_id: OTHER_ORG, perms: STAFF_PERMS });
        h.state.radio_channels.push({ id: 'dispatch', organization_id: ORG });
        h.state.radio_channels.push({ id: 'dispatch-b', organization_id: OTHER_ORG });

        for (let i = 0; i < DAILY_MAX; i++) await generateRadioToken('24', 'radio-dispatch', ORG);
        await expect(generateRadioToken('24', 'radio-dispatch', ORG)).rejects.toThrow();
        await expect(generateRadioToken('24', 'radio-dispatch-b', OTHER_ORG)).resolves.toBeDefined();
    });

    it('the budget is spent AFTER authorization, so a refused room costs the SAME caller nothing', async () => {
        // Otherwise probing for channels you cannot join burns the budget for the
        // channels you can — and the probe is free to the attacker either way, so
        // the only party a budget-first check penalises is the legitimate user.
        //
        // The same member throughout: an earlier version of this test spent the
        // budget as one user and then checked a DIFFERENT one, which passes whether
        // the check runs before or after authorization.
        seedUser({ id: 25, perms: STAFF_PERMS });
        h.state.radio_channels.push({ id: 'dispatch', organization_id: ORG });

        for (let i = 0; i < DAILY_MAX + 50; i++) {
            await expect(generateRadioToken('25', 'radio-not-a-channel', ORG)).rejects.toThrow();
        }
        await expect(generateRadioToken('25', 'radio-dispatch', ORG)).resolves.toBeDefined();
    });

    it('bounds the OP-radio path too — the same mint on a different door', async () => {
        // generateOpRadioToken is a second entry point to the same LiveKit billing,
        // reachable by allied orgs on a joint operation. A ceiling on one of the two
        // is not a ceiling.
        seedUser({ id: 27, perms: STAFF_PERMS, clearance: 5 });
        h.state.operations.push({
            id: 'OP-1', organization_id: ORG, owner_id: 27, status: 'Active', clearance_level: 0, limiting_markers: [],
        });

        for (let i = 0; i < DAILY_MAX; i++) {
            await expect(generateOpRadioToken('27', 'OP-1', ORG)).resolves.toBeDefined();
        }
        h.state.tokenMinted = false;
        await expect(generateOpRadioToken('27', 'OP-1', ORG)).rejects.toThrow("You've joined nets 200 times today. You can join again in 24 hours.");
        expect(h.state.tokenMinted).toBe(false);
    });

    it('the base and op paths share ONE budget per member', async () => {
        // Two limiters, or two keys, would be twice the ceiling.
        seedUser({ id: 28, perms: STAFF_PERMS, clearance: 5 });
        h.state.radio_channels.push({ id: 'dispatch', organization_id: ORG });
        h.state.operations.push({
            id: 'OP-2', organization_id: ORG, owner_id: 28, status: 'Active', clearance_level: 0, limiting_markers: [],
        });

        for (let i = 0; i < DAILY_MAX; i++) await generateRadioToken('28', 'radio-dispatch', ORG);
        await expect(generateOpRadioToken('28', 'OP-2', ORG)).rejects.toThrow("You've joined nets 200 times today. You can join again in 24 hours.");
    });
});
// =============================================================================
// The manager bypass, a request net's life, the Client belt, an operation net's
// own gate, and first sight.
// =============================================================================

const OPEN_REQUEST = [ServiceRequestStatus.Submitted, ServiceRequestStatus.Triaged, ServiceRequestStatus.Accepted, ServiceRequestStatus.InProgress];
const CLOSED_REQUEST = [
    ServiceRequestStatus.Success, ServiceRequestStatus.Failed, ServiceRequestStatus.Cancelled,
    ServiceRequestStatus.Refused, ServiceRequestStatus.Aborted, ServiceRequestStatus.GameError,
];

describe('a request net mints only for a request in this org that is open', () => {
    it("refuses a radio:manage holder a request that is not this org's: no more any-string rooms", async () => {
        seedUser({ id: 50, perms: MANAGER_PERMS });
        h.state.service_requests.push({ id: 'SR-FOREIGN', organization_id: OTHER_ORG, client_id: 99, status: 'Accepted' });

        await expect(generateRadioToken('50', 'radio-req-SR-NOSUCH', ORG)).rejects.toThrow(/not authorized/i);
        await expect(generateRadioToken('50', 'radio-req-SR-FOREIGN', ORG)).rejects.toThrow(/not authorized/i);
        expect(h.state.tokenMinted).toBe(false);
        expect(h.state.createdRoom).toBeNull();
        expect(h.state.sighted).toEqual([]);
    });

    it.each(CLOSED_REQUEST)('refuses the client, a responder and a manager once the request is %s', async (status) => {
        seedUser({ id: 51, roleName: 'Client', perms: CLIENT_PERMS });
        seedUser({ id: 52, perms: STAFF_PERMS });
        seedUser({ id: 53, perms: MANAGER_PERMS });
        h.state.service_requests.push({ id: 'SR-CLOSED', organization_id: ORG, client_id: 51, status });
        h.state.request_responders.push({ request_id: 'SR-CLOSED', user_id: 52 });

        for (const id of ['51', '52', '53']) {
            await expect(generateRadioToken(id, 'radio-req-SR-CLOSED', ORG)).rejects.toThrow(REQUEST_NET_CLOSED_WORDS);
        }
        expect(h.state.tokenMinted).toBe(false);
        expect(h.state.sighted).toEqual([]);
    });

    it.each(OPEN_REQUEST)('mints for the client, a responder and a manager while the request is %s', async (status) => {
        seedUser({ id: 51, roleName: 'Client', perms: CLIENT_PERMS });
        seedUser({ id: 52, perms: STAFF_PERMS });
        seedUser({ id: 53, perms: MANAGER_PERMS });
        h.state.service_requests.push({ id: 'SR-OPEN', organization_id: ORG, client_id: 51, status });
        h.state.request_responders.push({ request_id: 'SR-OPEN', user_id: 52 });

        for (const id of ['51', '52', '53']) {
            h.state.tokenMinted = false;
            h.state.grantedRoom = null;
            await generateRadioToken(id, 'radio-req-SR-OPEN', ORG);
            expect(h.state.tokenMinted).toBe(true);
            expect(h.state.grantedRoom).toBe('radio-req-SR-OPEN');
        }
    });

    it('refuses an unknown status and a missing one: the open list is an allowlist', async () => {
        seedUser({ id: 54, roleName: 'Client', perms: CLIENT_PERMS });
        h.state.service_requests.push({ id: 'SR-ODD', organization_id: ORG, client_id: 54, status: 'Paused' });
        h.state.service_requests.push({ id: 'SR-BARE', organization_id: ORG, client_id: 54 });

        await expect(generateRadioToken('54', 'radio-req-SR-ODD', ORG)).rejects.toThrow(REQUEST_NET_CLOSED_WORDS);
        await expect(generateRadioToken('54', 'radio-req-SR-BARE', ORG)).rejects.toThrow(REQUEST_NET_CLOSED_WORDS);
        expect(h.state.tokenMinted).toBe(false);
    });

    it('tells a non-party nothing about the request: the generic refusal, never "closed"', async () => {
        seedUser({ id: 55, perms: STAFF_PERMS });
        h.state.service_requests.push({ id: 'SR-SHUT', organization_id: ORG, client_id: 99, status: 'Success' });

        await expect(generateRadioToken('55', 'radio-req-SR-SHUT', ORG)).rejects.toThrow('You are not authorized to join this radio channel.');
    });
});

describe('the manager bypass is radio:manage and nothing else', () => {
    it('admin:access without radio:manage bypasses nothing', async () => {
        seedUser({ id: 60, perms: [...STAFF_PERMS, 'admin:access'] });
        h.state.units.push({ id: 70, organization_id: ORG, has_radio_channel: true });
        h.state.service_requests.push({ id: 'SR-60', organization_id: ORG, client_id: 99, status: 'Accepted' });

        await expect(generateRadioToken('60', 'radio-unit-70', ORG)).rejects.toThrow(/not authorized/i);
        await expect(generateRadioToken('60', 'radio-req-SR-60', ORG)).rejects.toThrow(/not authorized/i);
        expect(h.state.tokenMinted).toBe(false);
    });

    it('radio:manage without admin:access keeps it', async () => {
        seedUser({ id: 61, perms: [...STAFF_PERMS, 'radio:manage'] });
        h.state.units.push({ id: 71, organization_id: ORG, has_radio_channel: true });
        h.state.service_requests.push({ id: 'SR-61', organization_id: ORG, client_id: 99, status: 'Triaged' });

        await generateRadioToken('61', 'radio-unit-71', ORG);
        expect(h.state.grantedRoom).toBe('radio-unit-71');
        await generateRadioToken('61', 'radio-req-SR-61', ORG);
        expect(h.state.grantedRoom).toBe('radio-req-SR-61');
    });
});

describe('a Client is held to the nets of their own open requests (the role-id belt)', () => {
    // A Client whose role drifted onto staff permissions (radio:manage included) and who was put
    // in a unit. Every permission test answers "staff"; only the role id says "Client".
    const DRIFTED = [...CLIENT_PERMS, 'operations:view', 'request:accept', 'radio:manage'];

    it("refuses a standing net, their own unit's net and another client's request net", async () => {
        seedUser({ id: 80, roleName: 'Client', perms: DRIFTED, unit_id: 90 });
        h.state.radio_channels.push({ id: 'dispatch', organization_id: ORG });
        h.state.units.push({ id: 90, organization_id: ORG, has_radio_channel: true });
        h.state.service_requests.push({ id: 'SR-OTHER', organization_id: ORG, client_id: 99, status: 'Accepted' });

        for (const room of ['radio-dispatch', 'radio-unit-90', 'radio-req-SR-OTHER']) {
            await expect(generateRadioToken('80', room, ORG)).rejects.toThrow(/not authorized/i);
        }
        expect(h.state.tokenMinted).toBe(false);
    });

    it('still mints the net of their own open request', async () => {
        seedUser({ id: 81, roleName: 'Client', perms: DRIFTED });
        h.state.service_requests.push({ id: 'SR-MINE', organization_id: ORG, client_id: 81, status: 'In-Progress' });

        await generateRadioToken('81', 'radio-req-SR-MINE', ORG);
        expect(h.state.grantedRoom).toBe('radio-req-SR-MINE');
    });

    it('holds on the shared resolver too (the self-report and a move run it)', async () => {
        seedUser({ id: 82, roleName: 'Client', perms: DRIFTED });
        h.state.radio_channels.push({ id: 'dispatch', organization_id: ORG });

        await expect(resolveAndAuthorizeRadioRoom(82, ORG, 'radio-dispatch')).rejects.toThrow(/not authorized/i);
    });

    it('a custom role holding the same permissions is not the Client role, so the staff rules apply', async () => {
        seedUser({ id: 83, roleName: 'Recruit', perms: DRIFTED });
        h.state.radio_channels.push({ id: 'dispatch', organization_id: ORG });

        await generateRadioToken('83', 'radio-dispatch', ORG);
        expect(h.state.grantedRoom).toBe('radio-dispatch');
    });
});

describe("an operation's net answers to Operations' own gate, and only while the op is Active", () => {
    const OP = 'op-7';
    const seedOp = (over: Partial<(typeof h.state.operations)[number]> = {}) => {
        h.state.operations.push({ id: OP, organization_id: ORG, owner_id: null, status: 'Active', clearance_level: 0, limiting_markers: [], ...over });
    };

    it.each([OperationStatus.Planning, OperationStatus.Scheduled, OperationStatus.Concluded])(
        'refuses the owner and an operations:manage holder while the op is %s',
        async (status) => {
            seedUser({ id: 90, perms: STAFF_PERMS });
            seedUser({ id: 91, perms: [...STAFF_PERMS, 'operations:manage'] });
            seedOp({ status, owner_id: 90 });

            await expect(generateOpRadioToken('90', OP, ORG)).rejects.toThrow(OP_NET_CLOSED_WORDS);
            await expect(generateOpRadioToken('91', OP, ORG)).rejects.toThrow(OP_NET_CLOSED_WORDS);
            expect(h.state.tokenMinted).toBe(false);
        },
    );

    it('refuses a member without operations:view, on an op with no clearance and no markers', async () => {
        seedUser({ id: 92, perms: ['user:manage:self', 'request:accept'] });
        seedOp();

        await expect(generateOpRadioToken('92', OP, ORG)).rejects.toThrow(/not authorized/i);
        expect(h.state.tokenMinted).toBe(false);
    });

    it('refuses a Client, even one whose role was granted operations:view', async () => {
        seedUser({ id: 93, roleName: 'Client', perms: [...CLIENT_PERMS, 'operations:view'] });
        seedOp();

        await expect(generateOpRadioToken('93', OP, ORG)).rejects.toThrow(/not authorized/i);
        expect(h.state.tokenMinted).toBe(false);
    });

    it("refuses everyone, the owner included, while the host's Operations switch is off", async () => {
        seedUser({ id: 94, perms: [...STAFF_PERMS, 'operations:manage'] });
        seedOp({ owner_id: 94 });
        h.state.organizations = [{ id: ORG, features: { operations: { enabled: false } } }, { id: OTHER_ORG, features: {} }];

        await expect(generateOpRadioToken('94', OP, ORG)).rejects.toThrow(/not authorized/i);
        expect(h.state.tokenMinted).toBe(false);
    });

    it("refuses an allied member while the HOST's switch is off, though their own is on", async () => {
        seedUser({ id: 96, organization_id: OTHER_ORG, perms: STAFF_PERMS });
        seedOp();
        h.state.operation_allied_orgs.push({ id: 9, operation_id: OP, organization_id: OTHER_ORG, accepted: true });
        h.state.organizations = [{ id: ORG, features: { operations: { enabled: false } } }, { id: OTHER_ORG, features: {} }];

        await expect(generateOpRadioToken('96', OP, OTHER_ORG)).rejects.toThrow(/not authorized/i);
        expect(h.state.tokenMinted).toBe(false);
    });

    it("refuses an allied member while THEIR OWN org's switch is off, though the host's is on", async () => {
        seedUser({ id: 98, organization_id: OTHER_ORG, perms: STAFF_PERMS });
        seedOp();
        h.state.operation_allied_orgs.push({ id: 10, operation_id: OP, organization_id: OTHER_ORG, accepted: true });
        h.state.organizations = [{ id: ORG, features: {} }, { id: OTHER_ORG, features: { operations: { enabled: false } } }];

        await expect(generateOpRadioToken('98', OP, OTHER_ORG)).rejects.toThrow(/not authorized/i);
        expect(h.state.tokenMinted).toBe(false);

        // Both switches on: the same member mints (the refusal above was the switch, nothing else).
        h.state.organizations = [{ id: ORG, features: {} }, { id: OTHER_ORG, features: {} }];
        cache.clear();
        await generateOpRadioToken('98', OP, OTHER_ORG);
        expect(h.state.grantedRoom).toBe(`op-radio-${OP}`);
    });

    it("a host-org member is held to the host's switch alone (their org IS the host)", async () => {
        seedUser({ id: 99, perms: STAFF_PERMS });
        seedOp();
        h.state.organizations = [{ id: ORG, features: {} }, { id: OTHER_ORG, features: { operations: { enabled: false } } }];

        await generateOpRadioToken('99', OP, ORG);
        expect(h.state.grantedRoom).toBe(`op-radio-${OP}`);
    });

    it('mints with all of it in place: Active, operations:view, the switch on, not a Client', async () => {
        seedUser({ id: 95, perms: STAFF_PERMS });
        seedOp();

        await generateOpRadioToken('95', OP, ORG);
        expect(h.state.grantedRoom).toBe(`op-radio-${OP}`);
    });

    it('every refusal comes before the budget: refused mints spend nothing', async () => {
        seedUser({ id: 97, perms: STAFF_PERMS });
        seedOp({ status: OperationStatus.Concluded });
        h.state.operations.push({ id: 'op-live', organization_id: ORG, owner_id: null, status: 'Active', clearance_level: 0, limiting_markers: [] });

        for (let i = 0; i < 250; i++) await expect(generateOpRadioToken('97', OP, ORG)).rejects.toThrow(OP_NET_CLOSED_WORDS);
        await expect(generateOpRadioToken('97', 'op-live', ORG)).resolves.toBeDefined();
    });
});

describe('A saved token stops working, and the floor refuses who the session gate used to', () => {
    const OP_ID = 'op-b10';
    const seedOpen = (id: number, more: Partial<SeededUser> = {}) => {
        seedUser({ id, perms: STAFF_PERMS, unit_id: 7, ...more });
        h.state.radio_channels.push({ id: 'dispatch', organization_id: ORG });
        h.state.units.push({ id: 7, organization_id: ORG, has_radio_channel: true });
    };
    const seedOp = () => h.state.operations.push({ id: OP_ID, organization_id: ORG, owner_id: null, status: OperationStatus.Active, clearance_level: 0, limiting_markers: [] });

    it('both minters give a token of 2 minutes, and the one constant says so (a saved, unused token lives no longer)', async () => {
        expect(RADIO_TOKEN_TTL).toBe('2m');
        seedOpen(300);
        seedOp();
        await generateRadioToken('300', 'radio-dispatch', ORG);
        await generateOpRadioToken('300', OP_ID, ORG);
        expect(h.state.tokenTtls).toEqual(['2m', '2m']);
    });

    it('a removed member is refused on every net, on both minters', async () => {
        seedOpen(301);
        seedOp();
        h.state.deleted.add(301);
        await expect(generateRadioToken('301', 'radio-dispatch', ORG)).rejects.toThrow(/not found/);
        await expect(generateOpRadioToken('301', OP_ID, ORG)).rejects.toThrow(OP_NET_REFUSED);
        expect(h.state.tokenMinted).toBe(false);
    });

    it('a member under an active ban is refused; a lifted or run-out one is not', async () => {
        seedOpen(302);
        seedOp();
        const ban = { id: 1, organization_id: ORG, user_id: 302, reason: 'x', banned_at: '2026-01-01T00:00:00Z', lifted_at: null as string | null, expires_at: null as string | null };
        h.state.banned = [ban];
        await expect(generateRadioToken('302', 'radio-dispatch', ORG)).rejects.toThrow(/not authorized/);
        await expect(generateOpRadioToken('302', OP_ID, ORG)).rejects.toThrow(/not authorized/);
        expect(h.state.tokenMinted).toBe(false);
        ban.expires_at = '2020-01-01T00:00:00Z';
        await expect(generateRadioToken('302', 'radio-dispatch', ORG)).resolves.toBeTruthy();
    });

    it("a suspended org's member is refused; a guest on a suspended host's net is too", async () => {
        seedOpen(303);
        seedOp();
        h.state.suspended.add(ORG);
        await expect(generateRadioToken('303', 'radio-dispatch', ORG)).rejects.toThrow(/not authorized/);
        h.state.operation_allied_orgs.push({ id: 1, operation_id: OP_ID, organization_id: OTHER_ORG, accepted: true });
        seedUser({ id: 304, perms: STAFF_PERMS, organization_id: OTHER_ORG });
        await expect(generateOpRadioToken('304', OP_ID, OTHER_ORG)).rejects.toThrow(/not authorized/);
        expect(h.state.tokenMinted).toBe(false);
    });

    it('a Client on a responder list is refused their old request, and keeps their own', async () => {
        seedUser({ id: 305, perms: CLIENT_PERMS, roleName: 'Client' });
        h.state.service_requests.push(
            { id: 'SR-CREW', organization_id: ORG, client_id: 999, status: ServiceRequestStatus.Accepted },
            { id: 'SR-MINE', organization_id: ORG, client_id: 305, status: ServiceRequestStatus.Accepted },
        );
        h.state.request_responders.push({ request_id: 'SR-CREW', user_id: 305 });
        await expect(generateRadioToken('305', 'radio-req-SR-CREW', ORG)).rejects.toThrow(/not authorized/);
        await expect(generateRadioToken('305', 'radio-req-SR-MINE', ORG)).resolves.toBeTruthy();
    });
});

describe('first sight: a request net gets its row when a token is issued for it', () => {
    it('records the request once per issued request-room token', async () => {
        seedUser({ id: 100, roleName: 'Client', perms: CLIENT_PERMS });
        h.state.service_requests.push({ id: 'SR-SEEN', organization_id: ORG, client_id: 100, status: 'Submitted' });

        await generateRadioToken('100', 'radio-req-SR-SEEN', ORG);
        expect(h.state.sighted).toEqual([[ORG, 'SR-SEEN']]);
    });

    it('records nothing for a standing or a unit net', async () => {
        seedUser({ id: 101, unit_id: 10, perms: STAFF_PERMS });
        h.state.radio_channels.push({ id: 'dispatch', organization_id: ORG });
        h.state.units.push({ id: 10, organization_id: ORG, has_radio_channel: true });

        await generateRadioToken('101', 'radio-dispatch', ORG);
        await generateRadioToken('101', 'radio-unit-10', ORG);
        expect(h.state.tokenMinted).toBe(true);
        expect(h.state.sighted).toEqual([]);
    });

    it('records nothing on a refused mint: a non-party, a closed request, a spent budget', async () => {
        seedUser({ id: 102, perms: STAFF_PERMS });
        seedUser({ id: 103, roleName: 'Client', perms: CLIENT_PERMS });
        h.state.service_requests.push({ id: 'SR-THEIRS', organization_id: ORG, client_id: 99, status: 'Accepted' });
        h.state.service_requests.push({ id: 'SR-DONE', organization_id: ORG, client_id: 103, status: 'Success' });
        h.state.service_requests.push({ id: 'SR-LATE', organization_id: ORG, client_id: 103, status: 'Accepted' });

        await expect(generateRadioToken('102', 'radio-req-SR-THEIRS', ORG)).rejects.toThrow();
        await expect(generateRadioToken('103', 'radio-req-SR-DONE', ORG)).rejects.toThrow();
        expect(h.state.sighted).toEqual([]);
        // Member 103 spends the day on their own open request's net; the next mint passes the gate
        // and is refused by the budget before any token, so nothing is recorded for it.
        for (let i = 0; i < 200; i++) await generateRadioToken('103', 'radio-req-SR-LATE', ORG);
        h.state.sighted = [];
        await expect(generateRadioToken('103', 'radio-req-SR-LATE', ORG)).rejects.toThrow("You've joined nets 200 times today. You can join again in 24 hours.");
        expect(h.state.sighted).toEqual([]);
    });

    it('the resolver alone records nothing (the self-report and a move run it, and mint nothing)', async () => {
        seedUser({ id: 104, roleName: 'Client', perms: CLIENT_PERMS });
        h.state.service_requests.push({ id: 'SR-PEEK', organization_id: ORG, client_id: 104, status: 'Accepted' });

        await expect(resolveAndAuthorizeRadioRoom(104, ORG, 'radio-req-SR-PEEK')).resolves.toMatchObject({ room: 'radio-req-SR-PEEK' });
        expect(h.state.sighted).toEqual([]);
    });

    it('a failed write never costs the member their join', async () => {
        seedUser({ id: 105, roleName: 'Client', perms: CLIENT_PERMS });
        h.state.service_requests.push({ id: 'SR-WOBBLE', organization_id: ORG, client_id: 105, status: 'Accepted' });
        h.state.sightThrows = true;

        await expect(generateRadioToken('105', 'radio-req-SR-WOBBLE', ORG)).resolves.toMatchObject({ livekitToken: 'jwt.token.value' });
        expect(h.state.sighted).toEqual([[ORG, 'SR-WOBBLE']]);
    });
});
