
import { AccessToken } from 'livekit-server-sdk';
// The RoomService calls go through our OWN transport, not the SDK's: livekit-server-sdk
// owns its fetch and offers no hook for SSRF pinning, redirect refusal or byte bounds,
// and it puts the upstream response BODY into the error it throws.
import * as livekitRooms from './livekitRooms.js';
import { liveKitRoomName } from './livekitRoomName.js';
import { noteLiveKitLive } from './liveKitLastLive.js';
import { assertPublicLiveKitUrl } from './ssrfGuard.js';
import { getOrgSecrets } from './secrets.js';
import { supabase, isClientCaller, isModuleOn, moduleSwitchOf, placedClientRoleId } from './db/common.js';
import { opNetIdentitiesForReader, opNetIdentityOf, opNetPresenceFor, opNetSharing } from './db/opGuests.js';
import { getLiveMemberStrict, getUserById, setVoiceChannel } from './db/users.js';
import { grantingPolicyMemo, resolveActingUser, type GrantingPolicyMemo } from './db/officeGrants.js';
import { findActiveBan } from './db/bans.js';
import { platformBanned } from './db/platformBanList.js';
import { getOrgEnforcement } from './db/organizations.js';
import { signalCutOff } from './db/commsCutSignal.js';
import { ensureRequestNet } from './db/comms.js';
import { viewerCanSeeOperation } from './db/ops.js';
import { pinOpsOpenTo } from './db/opSorties.js';
import { isOperationStaff } from './operations/projection.js';
import type { OpViewer } from './opVisibility.js';
import { assertUnitAccess } from './db/system.js';
import { SecurityDenial, RenderableDenial, refusedDenial } from './errors.js';
import { securityAudit } from './audit.js';
import { log as baseLog } from './log.js';
import { hasAnyStaffViewPerm } from './staffPerms.js';
import { permissionSatisfied } from './permissionImplications.js';
import { isActiveStatus } from './requestStates.js';
import {
    RADIO_ROOM_PREFIX, REQUEST_ROOM_TAG, UNIT_ROOM_TAG,
    discordChannelOfRoom, parseRoomRef, roomForChannel, roomForDiscord, roomForOperation, roomForRequest, roomForUnit, type RoomRef,
} from './commsNets.js';
import {
    RADIO_TOKENS_PER_DAY, radioTokenLimiter, commsMoveLimiter, commsCallLimiter, commsReachLimiter, voiceListenLimiter,
    voiceLeaseLimiter,
} from './authRateLimit.js';
import {
    carrierConfigOfRow, readCarrierConfig, readKeysetPages, noteCarrierState, redactCarrierError, isCarrierFailure,
    type KeysetPage, type ListedCarrierRow,
} from './carrierConfig.js';
import { chunksOf, IN_LIST_CHUNK } from './db/exactReads.js';
import { EAM_BODY_REFUSALS } from './eam.js';
import {
    RADIO_LINK, VOICE_LEASE_TTL_MS, isCanonicalRoom, isMoveRoom, isVoiceListen, listenAttributes, normaliseCallBody,
    normaliseMoveReason, sameLeaseSet, type VoiceLeaseSet,
} from './commsVoice.js';
import * as voiceDb from './db/commsVoice.js';
import { ledUnitIds, netNameOfRoom, parseMoveTargets } from './db/commsHear.js';
import { logComms, logPresence, presenceOfSet } from './db/commsLog.js';
import { notify } from './db/notifications.js';
import { OperationStatus } from '../types.js';
import type { CommsCallDiscordPost } from './commsBot/shapes.js';
import type {
    ActiveRoom, CarrierFailure, CommsCallReach, CommsCallResult, CommsMoveResult, RadioStatusRead, ServiceRequestStatus, User,
    VoiceLeaseResult, VoiceListen,
} from '../types.js';

const log = baseLog.child({ module: 'lib.radio' });

/** Every standing, unit and request room starts with this. */
const ROOM_PREFIX = RADIO_ROOM_PREFIX;

/**
 * A voice token's life, on both minters. Expiry only bars a NEW connection; LiveKit refreshes a connected client's token
 * itself, and the dock connects the moment it is minted, so a member on a net never notices. It is how long a minted token
 * someone saved (a log, a HAR file) can walk in unused: 2 minutes. A refreshed one still lasts LiveKit's 10 minutes. Two
 * minutes plus LiveKit's own minute of leeway covers clock drift on a self-hosted LiveKit.
 */
export const RADIO_TOKEN_TTL = '2m';

/**
 * A read the floor needed could not be made. NOT a SecurityDenial, so isFloorRefusal leaves it a fault: a mint still refuses,
 * in these words, and a re-check (judgeRoom) answers `unreadable` and cuts nobody. "Could not read" is never "refused".
 */
export class VoiceFloorUnreadable extends Error {
    constructor() {
        super(voiceDb.VOICE_UNREADABLE_WORDS);
        this.name = 'VoiceFloorUnreadable';
    }
}

/**
 * Caller security context resolved server-side from a verified userId + the
 * dispatcher-forced organizationId. Derived from the SAME canonical mapped
 * `User` (`db.getUserById` → `toUser`) the rest of Phase 1 and the client
 * RadioWidget consume — so radio's Client gate cannot diverge from the role
 * tier the UI renders against.
 */
interface RadioCaller {
    /** The member's `users.id`: the verified caller, or the TARGET of a move. */
    id: number;
    /**
     * "Holds at least one staff read capability" — the discriminator that decides
     * whether this caller may mint a token for a base/staff channel. NOT a role
     * tier: see loadRadioCaller.
     */
    isStaff: boolean;
    /**
     * In the org's system Client ROLE (isClientCaller: the role id, never a name, never a
     * permission). A Client is held to the nets of the requests they are a party to, whatever
     * permission has drifted onto their role and whichever unit they were put in. A Client never
     * gets the manager bypass.
     */
    isClient: boolean;
    perms: string[];
    unitId: number | null;
    /** Canonical roster display name — the ONLY value allowed into a token's `name` claim. */
    name: string;
}

/** Why a member holds no net whatever the net, or null. */
type StandingBar = 'banned' | 'org_suspended';

/** What the floor asks about a member's standing: whether they are banned, whether their org is suspended. */
async function readStanding(organizationId: string, user: User): Promise<StandingBar | null> {
    let ban: Awaited<ReturnType<typeof findActiveBan>> | true;
    try {
        ban = (await platformBanned(user.discordId)) || await findActiveBan(organizationId, { userId: user.id, discordId: user.discordId || null });
    } catch (e) {
        log.warn('radio floor: the ban could not be read', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        throw new VoiceFloorUnreadable();
    }
    if (ban) return 'banned';
    return (await orgSuspended(organizationId)) ? 'org_suspended' : null;
}

/** Whether this org is suspended by the platform. A read that fails is a fault, never either answer. */
async function orgSuspended(organizationId: string): Promise<boolean> {
    try {
        return (await getOrgEnforcement(organizationId)).suspended;
    } catch (e) {
        log.warn('radio floor: the org gate could not be read', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        throw new VoiceFloorUnreadable();
    }
}

/**
 * The questions the floor asks that a mint and a re-check must answer differently. A mint folds a read that failed into the
 * refusal (fail closed, and the member can try again). A re-check must not: every one throws instead (strictReads).
 */
interface FloorReads {
    /** The member as the floor reads them: live in this org, their office grants on; null when they are not. */
    member(userId: number, organizationId: string): Promise<User | null>;
    /** Banned, or their org suspended: they hold no net, whatever the net. Over the member cap is no bar. */
    standing(organizationId: string, user: User): Promise<StandingBar | null>;
    /** On this org's system Client ROLE ID (a role that cannot be placed: a mint reads a Client, a re-check cannot tell). */
    isClient(organizationId: string, user: { roleId?: number | null }): Promise<boolean>;
    moduleOn(organizationId: string, key: string): Promise<boolean>;
}

/** The mint's reads, and those of every gate that runs for someone acting now. */
const MINT_READS: FloorReads = {
    member: async (userId, organizationId) => {
        let user: User | null;
        try {
            user = (await getUserById(userId, organizationId, false)) ?? null;
        } catch (e) {
            if (e instanceof SecurityDenial) throw e;
            log.warn('radio floor: the member could not be read', { organizationId, kind: e instanceof Error ? e.name : typeof e });
            throw new VoiceFloorUnreadable();
        }
        // The member AS the gate sees them, their live office grants included (resolveActingUser); the dock's net list
        // (voice_nets) reads the resolved set, so a role-only minter here refused nets the dock offered.
        return resolveActingUser(user);
    },
    standing: readStanding,
    isClient: (organizationId, user) => isClientCaller(organizationId, user),
    moduleOn: (organizationId, key) => isModuleOn(organizationId, key),
};

/** One walk's reads of the re-check: a fresh one per pass or renewal, dropped with it, never kept across requests. */
export interface JudgeMemo {
    clientRoles: Map<string, Promise<number | null>>;
    members: Map<string, Promise<User | null>>;
    standings: Map<string, Promise<StandingBar | null>>;
    grantingPolicy: GrantingPolicyMemo;
}
export const judgeMemo = (): JudgeMemo => ({ clientRoles: new Map(), members: new Map(), standings: new Map(), grantingPolicy: grantingPolicyMemo() });

function memoised<V>(memo: Map<string, Promise<V>>, key: string, read: () => Promise<V>): Promise<V> {
    let held = memo.get(key);
    if (!held) {
        held = read();
        memo.set(key, held);
    }
    return held;
}

/** The re-check's reads: any that fails throws, so a blip reads as `unreadable` and cuts nobody. */
function strictReads(memo: JudgeMemo): FloorReads {
    return {
        member: (userId, organizationId) => memoised(memo.members, `${organizationId}:${userId}`, async () =>
            resolveActingUser(await getLiveMemberStrict(userId, organizationId), { strict: true, grantingPolicy: memo.grantingPolicy })),
        standing: (organizationId, user) => memoised(memo.standings, `${organizationId}:${user.id}`, () => readStanding(organizationId, user)),
        isClient: async (organizationId, user) => {
            const clientRoleId = await memoised(memo.clientRoles, organizationId, () => placedClientRoleId(organizationId));
            if (clientRoleId === null) throw new VoiceFloorUnreadable();
            return user.roleId === clientRoleId;
        },
        moduleOn: async (organizationId, key) => {
            const on = await moduleSwitchOf(organizationId, key);
            if (on === null) throw new VoiceFloorUnreadable();
            return on;
        },
    };
}

/** A loaded in-org member, as the room gate reads them. */
async function radioCallerOf(user: User, userId: number, organizationId: string, reads: FloorReads = MINT_READS): Promise<RadioCaller> {
    const perms = user.permissions || [];
    return {
        id: userId,
        isStaff: hasAnyStaffViewPerm(perms),
        isClient: await reads.isClient(organizationId, user),
        perms,
        unitId: user.unit?.id ?? null,
        // toUser guarantees a non-empty name (display_name override, else the
        // Discord-sourced name, else 'Unknown'), so no fallback is needed here.
        name: user.name,
    };
}

/**
 * The comms manager bypass: `comms:manage` through the ladder — `radio:manage` is its alias
 * (lib/permissionImplications.ts), so every role that held the old bypass still holds this one — and
 * nothing else. A Client never gets it, whatever their role holds.
 */
function isCommsManager(caller: RadioCaller): boolean {
    return !caller.isClient && permissionSatisfied(caller.perms, 'comms:manage');
}

async function loadRadioCaller(userId: number, organizationId: string, reads: FloorReads = MINT_READS): Promise<RadioCaller> {
    // Gated on PERMISSIONS, via the shared STAFF_VIEW_PERMS set. This is the only
    // check standing between a caller and a LiveKit join token for the org's staff
    // voice nets, and `radio:auth` is mapped to the `user:manage:self` pseudo-perm
    // (i.e. any authenticated session), so it carries the whole boundary.
    //
    // `addRole` has no reserved-name check, so this was self-service.
    //
    // The history matters for the other direction too, because it is why the name
    // branch was introduced: an earlier gate recomputed "is a client" from a
    // 5-permission staff set alone and DENIED legitimate staff — a role customised
    // to drop request:accept/user:toggle_duty while keeping operations:view — their
    // own base channel. STAFF_VIEW_PERMS is the fix for both: it is broad enough to
    // include that operations:view holder, and it cannot be spoofed with a name.
    const user = await reads.member(userId, organizationId);
    if (!user) {
        // Fail-closed: a caller we cannot load as a live in-org member is denied (a removed member reads as none).
        throw refusedDenial('Radio access denied: caller not found in organization.', {
            auditEvent: 'authz.radio.denied', fields: { organizationId, reason: 'caller_not_found' },
        });
    }
    const bar = await reads.standing(organizationId, user);
    if (bar) {
        throw refusedDenial('You are not authorized to join this radio channel.', {
            auditEvent: 'authz.radio.denied', fields: { organizationId, reason: bar },
        });
    }
    return radioCallerOf(user, userId, organizationId, reads);
}

function denyRadio(organizationId: string, channelId: string, reason: string): never {
    throw refusedDenial('You are not authorized to join this radio channel.', {
        auditEvent: 'authz.radio.denied', fields: { organizationId, channelId, reason },
    });
}

/** What a request party is told when their request has closed (they are a legitimate party, so it is said plainly). */
export const REQUEST_NET_CLOSED_WORDS = 'This request is closed, so its net is closed.';
/** What someone cleared for an operation is told once it has left Active. */
export const OP_NET_CLOSED_WORDS = 'This operation isn\'t active, so its net is closed.';
/**
 * The operation net's ONE refusal, byte-identical for an id that is malformed, missing, another org's (not an accepted ally),
 * hidden from the caller (clearance, markers, a draft they are not on) or refused for who they are (a Client, no
 * operations:view, Operations off, their standing), so the floor never tells anyone whether an operation exists. Only a
 * caller who passes every gate is told the status words (OP_NET_CLOSED_WORDS).
 */
export const OP_NET_REFUSED_WORDS = 'You are not authorized to join this operation\'s radio.';

/**
 * A request's net is open while the REQUEST is open: an ALLOWLIST (isActiveStatus: Submitted,
 * Triaged, Accepted, In-Progress), so an unknown or future status fails closed.
 */
const isOpenRequestStatus = (status: unknown): boolean =>
    typeof status === 'string' && isActiveStatus(status as ServiceRequestStatus);

/** A room the gate granted: its SERVER-DERIVED name, what it is, and a request room's request. */
type AuthorizedRoom =
    | { kind: 'channel' | 'unit'; room: string }
    | { kind: 'request'; room: string; requestId: string };

/** `radio-<channelId>`, or a refusal. Checked before any caller is loaded. */
function radioChannelIdOf(organizationId: string, room: unknown): string {
    if (typeof room !== 'string' || !room.startsWith(ROOM_PREFIX)) {
        denyRadio(organizationId, String(room), 'malformed_room');
    }
    const channelId = room.slice(ROOM_PREFIX.length);
    if (!channelId) denyRadio(organizationId, room, 'empty_channel');
    return channelId;
}

/**
 * THE enforced floor (stored hear / speak rules advise and never refuse): may `caller` join
 * `radio-<channelId>`? One answer for the token minter, the lease, a move (where the caller is the
 * TARGET), a call and set_listen. It spends no budget and writes nothing. Throws SecurityDenial.
 * lib/db/commsHear.ts hearableNets is this rule in bulk (tests/commsHearParity.test.ts holds them equal).
 */
async function authorizeChannelFor(caller: RadioCaller, organizationId: string, channelId: string): Promise<AuthorizedRoom> {
    const isManager = isCommsManager(caller);

    // --- Unit (squad) channel: radio-unit-<unitId> ---
    if (channelId.startsWith(UNIT_ROOM_TAG)) {
        if (caller.isClient) denyRadio(organizationId, channelId, 'client_request_only');
        const unitIdRaw = channelId.slice(UNIT_ROOM_TAG.length);
        const unitId = Number(unitIdRaw);
        if (!Number.isInteger(unitId) || unitId <= 0) denyRadio(organizationId, channelId, 'bad_unit_id');
        // Confirm the unit is in the caller's org and has its radio channel enabled.
        const { data: unit, error: unitError } = await supabase
            .from('units')
            .select('id, has_radio_channel')
            .eq('id', unitId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        if (unitError) throw new VoiceFloorUnreadable();
        if (!unit) denyRadio(organizationId, channelId, 'unit_not_in_org');
        if (unit.has_radio_channel === false) denyRadio(organizationId, channelId, 'unit_radio_disabled');
        if (!isManager) {
            // assertUnitAccess throws (UNIT_RESTRICTED/UNIT_NOT_FOUND) unless the
            // caller is in the unit or holds units:view_all. For the radio squad
            // net, membership is the gate even on non-restricted units, so check
            // it explicitly: a non-manager may only join their OWN unit's squad.
            if (caller.unitId !== unitId) denyRadio(organizationId, channelId, 'not_own_unit');
            await assertUnitAccess(unitId, caller.id, organizationId);
        }
        return { kind: 'unit', room: roomForUnit(unitId) };
    }

    // --- Mission (request) channel: radio-req-<requestId> ---
    if (channelId.startsWith(REQUEST_ROOM_TAG)) {
        const requestId = channelId.slice(REQUEST_ROOM_TAG.length);
        if (!requestId) denyRadio(organizationId, channelId, 'bad_request_id');
        // ALWAYS read in this org, managers included.
        const { data: req, error: reqError } = await supabase
            .from('service_requests')
            .select('id, client_id, status')
            .eq('id', requestId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        if (reqError) throw new VoiceFloorUnreadable();
        if (!req) denyRadio(organizationId, channelId, 'request_not_in_org');
        // The party check comes BEFORE the status, so a non-party learns nothing about a request
        // from the refusal's wording.
        if (!isManager) {
            const isOwnRequest = req.client_id === caller.id;
            let isResponder = false;
            // A Client only ever their OWN request's net: a responder row outlives a demotion, so it never counts for
            // a Client (lib/db/commsHear.ts the same, tests/commsHearParity.test.ts holds them equal).
            if (!isOwnRequest && !caller.isClient) {
                const { data: resp, error: respError } = await supabase
                    .from('request_responders')
                    .select('user_id')
                    .eq('request_id', requestId)
                    .eq('user_id', caller.id)
                    .maybeSingle();
                if (respError) throw new VoiceFloorUnreadable();
                isResponder = Boolean(resp);
            }
            if (!isOwnRequest && !isResponder) denyRadio(organizationId, channelId, 'not_request_party');
        }
        if (!isOpenRequestStatus(req.status)) {
            throw new SecurityDenial(REQUEST_NET_CLOSED_WORDS, {
                auditEvent: 'authz.radio.denied', fields: { organizationId, channelId, reason: 'request_closed' },
            });
        }
        const id = String(req.id);
        return { kind: 'request', room: roomForRequest(id), requestId: id };
    }

    // --- Base / staff channel: a radio_channels row in the caller's org --- A
    // Client never joins one, whatever their role has been granted.
    if (caller.isClient) denyRadio(organizationId, channelId, 'client_request_only');
    const { data: channel, error: channelError } = await supabase
        .from('radio_channels')
        .select('id')
        .eq('id', channelId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (channelError) throw new VoiceFloorUnreadable();
    if (!channel) denyRadio(organizationId, channelId, 'channel_not_in_org');
    // Base channels are staff-only (the UI hides them from Clients). A caller with no
    // staff capability may never mint a base/staff channel token, even one their unit
    // happens to link. Requires a staff PERMISSION — holding a staff-sounding role
    // name grants nothing here.
    if (!isManager && !caller.isStaff) denyRadio(organizationId, channelId, 'base_channel_client');
    return { kind: 'channel', room: roomForChannel(channel.id) };
}

/** The verified caller, authorised onto `room`, plus their canonical name. */
async function resolveRoomForCaller(
    userId: number,
    organizationId: string,
    room: unknown,
): Promise<AuthorizedRoom & { callerName: string }> {
    if (!organizationId) {
        throw new SecurityDenial('Radio access denied: missing organization context.', {
            auditEvent: 'authz.radio.denied', fields: { reason: 'missing_org' },
        });
    }
    const channelId = radioChannelIdOf(organizationId, room);
    const caller = await loadRadioCaller(userId, organizationId);
    const authorized = await authorizeChannelFor(caller, organizationId, channelId);
    return { ...authorized, callerName: caller.name };
}

/**
 * Resolve the caller-supplied `room` to a SERVER-VALIDATED room name, or refuse.
 *
 * The client constructs `radio-<channelId>` where `<channelId>` is one of:
 *   - a `radio_channels.id` (base/staff channel, incl. unit-linked channels) —
 *     joinable by any staff member who is not a Client (UI hides these from Clients);
 *   - `unit-<unitId>` (a unit's auto squad channel) — joinable only by that
 *     unit's own members (reuses `assertUnitAccess`, the same guard restricted
 *     unit rosters/feeds use), never by a Client;
 *   - `req-<requestId>` (a mission channel) — joinable only by the request's
 *     client or an assigned responder, and only while the request is OPEN. The request
 *     is always read in the caller's org.
 *
 * `comms:manage` holders (through the ladder — `radio:manage` is its alias; never `admin:access`,
 * never a Client) bypass the unit-membership and request-party gates and the staff floor — not the
 * org, the unit's radio switch, or the request's status. The returned room name is
 * RE-DERIVED from the validated row — the raw client string is never trusted into
 * the grant. Throws `SecurityDenial` on refusal.
 *
 * Also returns the caller's CANONICAL roster name. The caller row is already loaded
 * here to answer the authorization question, so the token minters get the display
 * name for free and never need to accept one from the client.
 */
export async function resolveAndAuthorizeRadioRoom(
    userId: number,
    organizationId: string,
    room: string,
): Promise<{ room: string; callerName: string }> {
    const { room: validated, callerName } = await resolveRoomForCaller(userId, organizationId, room);
    return { room: validated, callerName };
}

/**
 * The words a member reads when the daily join budget is spent: the limit and when it comes back,
 * never a bare "try again later". `retryAfterSeconds` is the limiter's own answer.
 */
export function radioBudgetWords(retryAfterSeconds: number): string {
    const hours = Math.max(1, Math.ceil(retryAfterSeconds / 3600));
    return `You've joined nets ${RADIO_TOKENS_PER_DAY} times today. You can join again in ${hours} ${hours === 1 ? 'hour' : 'hours'}.`;
}

/**
 * Daily ceiling on token minting, per member per org.
 *
 * The room authorization above answers "may this member join THIS room" and says
 * nothing about how often. Each token is a LiveKit credential billed in
 * participant minutes against the ORG's own LiveKit account, so an unbounded mint
 * loop is a bill the org did not agree to — and enough parked participants to
 * degrade the net for everyone actually using it.
 *
 * Refused as a plain Error, not a SecurityDenial: hitting a generous daily cap is
 * a usage limit, not an authorization failure, and it should not land in the
 * security-audit trail alongside real denials.
 */
function assertRadioTokenBudget(userId: string, organizationId: string): void {
    const { ok, retryAfter } = radioTokenLimiter.check(`${organizationId}:${userId}`);
    if (!ok) {
        log.warn('radio token budget exhausted', { userId, organizationId, retryAfter });
        throw new Error(radioBudgetWords(retryAfter));
    }
}

/**
 * Re-validate the stored LiveKit URL before every dial.
 *
 * Write-time validation is not sufficient on its own; this one exists so the failure
 * is a clear, org-scoped refusal at the top of the handler rather than a transport
 * error three layers down, and so the URL handed to the BROWSER is checked too.
 */
function safeRadioUrl(rawUrl: string): string {
    return assertPublicLiveKitUrl(rawUrl);
}

/**
 * What may be logged about an upstream failure: a shape and a status, never a body,
 * a header or a status text. The SDK's error message WAS the response body, and
 * logging it would move the read primitive from the HTTP response into our log sink.
 */
function redactUpstreamError(e: unknown): { kind: string; status?: number } {
    const status = typeof (e as { status?: unknown })?.status === 'number' ? (e as { status: number }).status : undefined;
    const kind = e instanceof Error ? (e.constructor?.name ?? e.name) : typeof e;
    return { status, kind };
}

/** Said when a voice action names a listen mark that is neither talking nor listening. */
export const LISTEN_REFUSED_WORDS = 'Say whether you are talking or listening on that net.';

/** The mark a token carries: `talk` unless the caller asked to listen. Anything else is refused. */
function listenOrTalk(listen: unknown): VoiceListen {
    if (listen === undefined || listen === null) return 'talk';
    if (isVoiceListen(listen)) return listen;
    throw new Error(LISTEN_REFUSED_WORDS);
}

export async function generateRadioToken(userId: string, room: string, organizationId?: string, listen?: VoiceListen) {
    // Authorization FIRST: resolve the caller-supplied `room` to a server-validated
    // room name against the org's channel set. NEVER stamp the raw client string
    // into the grant — that let any member mint a join token for any staff/unit/
    // restricted channel. Throws SecurityDenial if unauthorized.
    if (!organizationId) throw new Error('Radio configuration missing');
    const mark = listenOrTalk(listen);
    const authorized = await resolveRoomForCaller(Number(userId), organizationId, room);
    const { room: validatedRoom, callerName } = authorized;
    assertRadioTokenBudget(userId, organizationId);

    const { LIVEKIT_API_KEY: apiKey, LIVEKIT_API_SECRET: apiSecret, LIVEKIT_URL: wsUrl } = await getOrgSecrets(organizationId, ['LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'LIVEKIT_URL']);

    if (!apiKey || !apiSecret || !wsUrl) throw new Error("Radio configuration missing");

    let safeUrl: string;
    try {
        safeUrl = safeRadioUrl(wsUrl);
    } catch (e) {
        log.error('radio url rejected by ssrf guard', { organizationId, err: redactUpstreamError(e) });
        throw new Error('Radio is not configured correctly. Someone with the Admin role can check it in the Admin console, under Connections › Radio.', { cause: e });
    }

    // Best-effort: set auto-cleanup timeouts on the room. LiveKit auto-creates rooms
    // on first join, so this failing should not block token generation.
    try {
        await livekitRooms.createRoom(safeUrl, apiKey, apiSecret, {
            name: validatedRoom,
            hostOrgId: organizationId,
            emptyTimeout: 300,      // Close room 5 min after last participant leaves
            departureTimeout: 30,   // 30s grace period for reconnects
        });
    } catch (e) {
        log.warn('room pre-create failed', { room: validatedRoom, err: redactUpstreamError(e) });
    }

    // `name` is the SERVER-resolved roster name, never a client-supplied string. This claim is
    // what every other participant and the comms board render (getRadioStatus →
    // participantNames), so accepting it from the request body let any member present themselves
    // in a voice net as somebody else. `attributes`: the listening mark, set HERE by the server —
    // the token never grants canUpdateOwnMetadata, so a participant cannot change it, and no
    // token is ever `hidden`, so nobody listens unseen. radio:set_listen changes it through
    // LiveKit's admin API.
    const at = new AccessToken(apiKey, apiSecret, {
        identity: userId,
        name: callerName,
        ttl: RADIO_TOKEN_TTL,
        attributes: listenAttributes(mark),
    });
    // Grant ONLY the server-validated room — never the raw client `room`. The room on LiveKit is the org's tagged name
    // (lib/livekitRoomName.ts), never one another org's token could name.
    at.addGrant({ roomJoin: true, room: liveKitRoomName(organizationId, validatedRoom) });

    // Named livekitToken, not token: the dispatcher's session-cookie writer once
    // keyed on a result field called `token`, and a voice join overwrote the member's
    // session cookie with this room JWT. The writer is allowlisted by action now;
    // this keeps the two credentials from ever sharing a name again.
    const livekitToken = await at.toJwt();

    // First sight: a request's net gets its row the first time a token is ISSUED for its room.
    // Only here — never in the shared gate, which the lease, a move and a call also run — and
    // only after the gate, the budget and the token, so a refused mint writes nothing.
    if (authorized.kind === 'request') await recordRequestNetSighted(organizationId, authorized.requestId);

    return { livekitToken, url: wsUrl };
}

/**
 * Best-effort: the net row is a record, not a gate, so a failure to write it never costs the
 * member their join. ensureRequestNet (lib/db/comms.ts) never throws; this catches anyway.
 */
async function recordRequestNetSighted(organizationId: string, requestId: string): Promise<void> {
    try {
        await ensureRequestNet(organizationId, requestId);
    } catch (e) {
        log.warn('request net first sight failed', { organizationId, requestId, err: redactUpstreamError(e) });
    }
}

// --- radio:status-------------------------------------------------------------------
//
// "We should probably be honest and show 'service unavailable - livekit/starcomms may be down or
// experiencing issues right now'." Nothing is remembered between reads.

/** Each RoomService call a status read makes gets this long, so a read never outlives Dispatch's 5 s poll. */
export const RADIO_STATUS_TIMEOUT_MS = 4_000;
/** Participant lists read at once. */
const PARTICIPANT_READ_CONCURRENCY = 6;
/** The most participant lists one status read fetches. A room past it keeps its count, not its names. */
export const MAX_PARTICIPANT_READS = 50;
/** How long the participant fan-out may run, from the room list's answer. */
const PARTICIPANT_READ_BUDGET_MS = 4_000;
/** A participant read is not started with less than this left of the budget. */
const MIN_PARTICIPANT_READ_MS = 250;
/**
 * More candidate room names than this and the list is not matched: one org never holds this many open
 * nets (ORG_CONFIG_CAP is 1,000 channels), and matching them would be a query storm on the shared pool.
 * The answer is `over_limit`: MyRSI's own bound, never reported as LiveKit failing.
 */
export const MAX_STATUS_ROOMS = 1_000;

type RoomTable = 'radio_channels' | 'units' | 'service_requests' | 'operations';

/**
 * The rows of this org's `table` whose id is in `ids`: `.in()` chunks of IN_LIST_CHUNK, each read to
 * the end with readKeysetPages (a max-rows below the chunk cannot silently drop a room). Null on any
 * failure — the caller fails the whole read rather than show part of it.
 */
async function readOrgRowsById<R extends { id: string | number }>(
    organizationId: string,
    table: RoomTable,
    columns: string,
    ids: ReadonlyArray<string | number>,
): Promise<R[] | null> {
    if (!organizationId) throw new Error('readOrgRowsById: organizationId is required');
    const out: R[] = [];
    for (const chunk of chunksOf(ids, IN_LIST_CHUNK)) {
        const rows = await readKeysetPages<R>((last) => {
            let q = supabase.from(table).select(columns, { count: 'exact' })
                .eq('organization_id', organizationId)
                .in('id', chunk);
            if (last) q = q.gt('id', last.id);
            return q.order('id').limit(chunk.length) as unknown as PromiseLike<KeysetPage<R>>;
        }, chunk.length + 1);
        if (!rows) return null;
        out.push(...rows);
    }
    return out;
}

/** Thrown when the org's own records behind the room filter cannot be read. A fixed message. */
class RoomMatchUnavailable extends Error {
    constructor() {
        super('MyRSI could not check the LiveKit rooms. Try again.');
        this.name = 'RoomMatchUnavailable';
    }
}

/**
 * The rooms this viewer may see, at the response boundary (trap 2):
 *   - a channel, unit or request room whose row is in THIS org. A unit's room shows whether or not its
 *     radio channel is switched on: switching it off evicts nobody, and the people still in the room
 *     are this org's to see and move (the switch is the minter's rule for JOINING, not for seeing);
 *   - an operation's room only when the operation is this org's AND the operation's own net floor would
 *     let this viewer join it (judgeRoom, the re-check of authorizeOpRoom: never a Client,
 *     operations:view, the Operations switch, clearance and every marker, the draft rule, a PIN
 *     operation's roster, Active). One rule, the one a mint runs, so status never shows a net, or who is
 *     on it, that Operations refuses this viewer; a read that fails hides nothing and shows nothing: the
 *     whole read fails.
 * A room whose channel, unit or request row was deleted (a "ghost") stays hidden: nothing ties it to this org
 * any more, and channel ids repeat across orgs (every org is seeded a `dispatch` channel), so on a shared
 * LiveKit project the same name can be another org's room. Foreign and unparseable rooms are dropped,
 * never counted. Throws RoomMatchUnavailable if a lookup fails.
 *
 * The switch stops a member HEARING a net too (the cut, lib/commsCut.ts); seeing the room stays as above.
 */
async function roomsVisibleTo(
    organizationId: string,
    viewer: OpViewer,
    candidates: ReadonlyArray<{ room: livekitRooms.LiveKitRoom; ref: RoomRef }>,
): Promise<livekitRooms.LiveKitRoom[]> {
    const idsOf = <K extends RoomRef['kind']>(kind: K) => [
        ...new Set(candidates.flatMap(c => (c.ref.kind === kind ? [c.ref.id] : []))),
    ];
    const [channels, units, requests, ops] = await Promise.all([
        readOrgRowsById<{ id: string }>(organizationId, 'radio_channels', 'id', idsOf('channel')),
        readOrgRowsById<{ id: number }>(organizationId, 'units', 'id', idsOf('unit')),
        readOrgRowsById<{ id: string }>(organizationId, 'service_requests', 'id', idsOf('request')),
        readOrgRowsById<{ id: string }>(organizationId, 'operations', 'id', idsOf('operation')),
    ]);
    if (!channels || !units || !requests || !ops) throw new RoomMatchUnavailable();

    const opens = await opRoomsOpenTo(organizationId, viewer, ops.map(op => String(op.id).toLowerCase()));
    const allowed = {
        channel: new Set<string | number>(channels.map(r => r.id)),
        unit: new Set<string | number>(units.map(u => u.id)),
        request: new Set<string | number>(requests.map(r => r.id)),
        operation: new Set<string | number>(opens),
    };
    return candidates.filter(c => allowed[c.ref.kind].has(c.ref.id)).map(c => c.room);
}

/**
 * Of this org's operations, those whose net the viewer may join: judgeRoom on each one's room, the operation net's floor with
 * every read strict, through one memo. `lost` hides it, `unreadable` throws RoomMatchUnavailable (never a guess either way). A
 * viewer with no id joins none.
 */
async function opRoomsOpenTo(organizationId: string, viewer: OpViewer, operationIds: readonly string[]): Promise<string[]> {
    if (operationIds.length === 0 || typeof viewer.id !== 'number') return [];
    const memo = judgeMemo();
    const out: string[] = [];
    for (const id of operationIds) {
        const verdict = await judgeRoom(organizationId, viewer.id, roomForOperation(id), memo);
        if (verdict === 'unreadable') throw new RoomMatchUnavailable();
        if (verdict === 'holds') out.push(id);
    }
    return out;
}

/**
 * Each visible room with its participants. Bounded: PARTICIPANT_READ_CONCURRENCY at a time, at most
 * MAX_PARTICIPANT_READS lists, none started once PARTICIPANT_READ_BUDGET_MS has run. Every room is listed,
 * whatever its count says: a count can be stale, unknown or misread, and the cut's minute pass judges only
 * the people a list names. A list that fails, or is not read, leaves the room with `participantsComplete:
 * false` and LiveKit's own count (0 when it gave none, which a reader draws as no number), and no `listening`
 * (nobody is named either way). A 404 means the room closed after the room list was read: it is gone, so it
 * is left out. A complete room names who is only LISTENING: the participants whose token carries
 * `myrsi.listen` = `monitor`; a participant with no mark is in neither list's guess.
 *
 * `busyFirst` (the status and the board, never the cut): the rooms LiveKit counts above zero, or gives no count
 * for, take the lists first, and the rooms it counts empty (kept open for the empty timeout) the time and bound
 * left, so a busy room past the fiftieth is named rather than an empty one. The answer keeps the rooms' order.
 * `joinTimes` (the cut's rawOccupancy, never the status or the board): a complete room carries `joinedAtMs`.
 */
async function withParticipants(
    hostOrgId: string,
    safeUrl: string,
    apiKey: string,
    apiSecret: string,
    rooms: ReadonlyArray<livekitRooms.LiveKitRoom>,
    busyFirst = false,
    joinTimes = false,
): Promise<RawActiveRoom[]> {
    const deadline = Date.now() + PARTICIPANT_READ_BUDGET_MS;
    const out: Array<RawActiveRoom | null> = rooms.map(() => null);
    const countedEmpty = (room: livekitRooms.LiveKitRoom) => room.numParticipants === 0;
    const order = rooms.map((_, i) => i);
    if (busyFirst) order.sort((a, b) => Number(countedEmpty(rooms[a])) - Number(countedEmpty(rooms[b])));
    let next = 0;
    let started = 0;
    const partial = (room: livekitRooms.LiveKitRoom): ActiveRoom => ({
        roomName: room.name, participantCount: room.numParticipants ?? 0,
        participants: [], participantNames: [], participantsComplete: false,
    });
    const worker = async (): Promise<void> => {
        while (next < order.length) {
            const i = order[next++];
            const room = rooms[i];
            const left = deadline - Date.now();
            if (started >= MAX_PARTICIPANT_READS || left < MIN_PARTICIPANT_READ_MS) {
                out[i] = partial(room);
                continue;
            }
            started++;
            try {
                const people = await livekitRooms.listParticipants(
                    safeUrl, apiKey, apiSecret, room.name,
                    { hostOrgId, timeoutMs: Math.min(RADIO_STATUS_TIMEOUT_MS, left) },
                );
                out[i] = {
                    roomName: room.name,
                    participantCount: people.length,
                    participants: people.map(p => p.identity),
                    participantNames: people.map(p => p.name ?? ''),
                    participantsComplete: true,
                    listening: [...new Set(people.filter(p => p.listen === 'monitor').map(p => p.identity))],
                    ...(joinTimes ? { joinedAtMs: people.map(p => p.joinedAtMs ?? null) } : {}),
                };
            } catch (e) {
                // Matched on the HTTP STATUS, never on a message (the message used to be the upstream body).
                out[i] = (e as { status?: unknown } | null)?.status === 404 ? null : partial(room);
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(PARTICIPANT_READ_CONCURRENCY, rooms.length) }, worker));
    return out.filter((r): r is RawActiveRoom => r !== null);
}

/**
 * A room as the cut reads it (rawOccupancy): `joinedAtMs[i]` is when LiveKit says `participants[i]` joined (ms, null when it gave
 * no time), for the platform sign-out's watermark (lib/commsCut.ts endEveryVoice). Absent on a room whose list was not read.
 */
export interface RawActiveRoom extends ActiveRoom { joinedAtMs?: Array<number | null> }

/** `detail` is for the log only: codes, counts and redactCarrierError shapes, never upstream text. */
function radioUnavailable(organizationId: string, reason: CarrierFailure, detail?: Record<string, unknown>): { configured: true; source: 'unavailable'; checkedAt: string; reason: CarrierFailure } {
    noteCarrierState('livekit', 'rooms', organizationId, reason, detail);
    return { configured: true, source: 'unavailable', checkedAt: new Date().toISOString(), reason };
}

/**
 * One read of the org's LiveKit rooms, shared by radio:status and the comms board
 * (lib/db/commsBoard.ts). A live answer keeps only the rooms the minters make (parseRoomRef, the one
 * room parser) and carries `occupancy`, which reads the participants of the rooms its caller has
 * decided this viewer may see, on the same credentials. Server-internal: never serialised.
 */
export type LiveKitRoomsRead =
    | { configured: false }
    | { configured: true; source: 'unavailable'; checkedAt: string; reason: CarrierFailure }
    | {
        configured: true; source: 'live'; asOf: string;
        rooms: livekitRooms.LiveKitRoom[];
        occupancy: (rooms: ReadonlyArray<livekitRooms.LiveKitRoom>) => Promise<ActiveRoom[]>;
        /** The same read, with the identities as LiveKit holds them (lib/commsCut.ts): never serialised, never shown. */
        rawOccupancy: (rooms: ReadonlyArray<livekitRooms.LiveKitRoom>) => Promise<RawActiveRoom[]>;
    };

export async function readLiveKitRooms(organizationId: string, listedRow?: ListedCarrierRow): Promise<LiveKitRoomsRead> {
    // Fail-closed on a missing org: this enumerates rooms, so an undefined org must never reach a
    // credential read.
    if (!organizationId) throw new Error('readLiveKitRooms: organizationId is required');
    // The comms minute pass hands in this org's row as its one listing read it (lib/commsCut.ts runNetChecks): judged by the same
    // lines as the read (carrierConfigOfRow), decrypted here at this org's turn. A row listed for any other org is never used.
    const config = listedRow !== undefined && listedRow.organizationId === organizationId
        ? carrierConfigOfRow('livekit', listedRow.row)
        : await readCarrierConfig(organizationId, 'livekit');
    if (config.state === 'unconfigured') {
        noteCarrierState('livekit', 'rooms', organizationId, 'unconfigured');
        return { configured: false };
    }
    if (config.state === 'unreadable') {
        noteCarrierState('livekit', 'rooms', organizationId, 'settings_unreadable', { why: config.why });
        return { configured: true, source: 'unavailable', checkedAt: new Date().toISOString(), reason: 'settings_unreadable' };
    }

    let safeUrl: string;
    try {
        safeUrl = safeRadioUrl(config.url);
    } catch (e) {
        return radioUnavailable(organizationId, 'address_refused', { err: redactCarrierError(e) });
    }

    let listed: livekitRooms.LiveKitRoom[];
    try {
        listed = await livekitRooms.listRooms(safeUrl, config.apiKey, config.apiSecret, { hostOrgId: organizationId, timeoutMs: RADIO_STATUS_TIMEOUT_MS });
    } catch (e) {
        const failure = (e as { failure?: unknown } | null)?.failure;
        return radioUnavailable(organizationId, isCarrierFailure(failure) ? failure : 'unreachable', { err: redactCarrierError(e) });
    }
    const asOf = new Date().toISOString();
    const rooms = listed.filter(room => parseRoomRef(room.name) !== null);
    if (rooms.length > MAX_STATUS_ROOMS) {
        return radioUnavailable(organizationId, 'over_limit', { rooms: rooms.length, cap: MAX_STATUS_ROOMS });
    }
    // The status page's FROZEN time is the time of the numbers this read gives the board (lib/liveKitLastLive.ts).
    noteLiveKitLive(organizationId, asOf);
    const { apiKey, apiSecret } = config;
    return {
        configured: true, source: 'live', asOf, rooms,
        occupancy: async (visible) => opNetsAsReadBy(organizationId, await withParticipants(organizationId, safeUrl, apiKey, apiSecret, visible, true)),
        rawOccupancy: (visible) => withParticipants(organizationId, safeUrl, apiKey, apiSecret, visible, false, true),
    };
}

/**
 * Of `rooms`, those whose channel, unit, request or operation row is in THIS org. Channel ids repeat across orgs, so a pass
 * that judged a room by its name alone would evict another org's members. Throws RoomMatchUnavailable when a lookup fails:
 * never a guess about whose room it is.
 */
export async function roomsOfOrg(
    organizationId: string,
    rooms: ReadonlyArray<livekitRooms.LiveKitRoom>,
): Promise<livekitRooms.LiveKitRoom[]> {
    if (!organizationId) throw new Error('roomsOfOrg: organizationId is required');
    const refs = rooms.flatMap((room) => {
        const ref = parseRoomRef(room.name);
        return ref ? [{ room, ref }] : [];
    });
    const idsOf = <K extends RoomRef['kind']>(kind: K) => [...new Set(refs.flatMap((r) => (r.ref.kind === kind ? [r.ref.id] : [])))];
    const [channels, units, requests, ops] = await Promise.all([
        readOrgRowsById<{ id: string }>(organizationId, 'radio_channels', 'id', idsOf('channel')),
        readOrgRowsById<{ id: number }>(organizationId, 'units', 'id', idsOf('unit')),
        readOrgRowsById<{ id: string }>(organizationId, 'service_requests', 'id', idsOf('request')),
        readOrgRowsById<{ id: string }>(organizationId, 'operations', 'id', idsOf('operation')),
    ]);
    if (!channels || !units || !requests || !ops) throw new RoomMatchUnavailable();
    const ours = {
        channel: new Set<string | number>(channels.map((r) => r.id)),
        unit: new Set<string | number>(units.map((r) => r.id)),
        request: new Set<string | number>(requests.map((r) => r.id)),
        operation: new Set<string | number>(ops.map((r) => String(r.id).toLowerCase())),
    };
    return refs.filter((r) => ours[r.ref.kind].has(r.ref.id)).map((r) => r.room);
}

/**
 * An operation net's people as the org reading this LiveKit reads them. A shared net names every caller by an identity
 * nobody in the room reads an id out of (opNetIdentityOf): read back here, a member of this org is their user id again
 * (the board finds them on its roster) and anyone else their guest key on that operation, never their user id.
 */
async function opNetsAsReadBy(organizationId: string, rooms: ActiveRoom[]): Promise<ActiveRoom[]> {
    const opRooms = rooms.flatMap((room, at) => {
        const ref = parseRoomRef(room.roomName);
        return ref?.kind === 'operation' && (room.participants.length > 0 || (room.listening ?? []).length > 0)
            ? [{ at, operationId: String(ref.id), room }] : [];
    });
    if (opRooms.length === 0) return rooms;
    const read = await opNetIdentitiesForReader(organizationId, opRooms.flatMap((r) => [
        { operationId: r.operationId, identities: r.room.participants },
        { operationId: r.operationId, identities: r.room.listening ?? [] },
    ]));
    const out = [...rooms];
    opRooms.forEach((r, n) => {
        out[r.at] = { ...r.room, participants: read[2 * n], ...(r.room.listening ? { listening: read[2 * n + 1] } : {}) };
    });
    return out;
}

/**
 * radio:status — LiveKit occupancy for a `comms:manage` holder, as `RadioStatusRead`. Kept for a
 * stale 16.0 tab (the comms board, comms:board, replaces it; removed in 16.1):
 *   - `{ configured: false }` only when the org has not set LiveKit up;
 *   - `unavailable` + a reason code + `checkedAt` when the settings cannot be read, the address is
 *     refused, LiveKit does not answer usefully, or it lists more rooms than one read checks
 *     (`over_limit`, MyRSI's own bound) — no room list, so nothing reads as zero;
 *   - `live` + `asOf` (when LiveKit answered) + the rooms THIS viewer may see (roomsVisibleTo), each
 *     with `participantsComplete`.
 * Every response is a literal built here: no upstream text, no credential, no internal field.
 */
export async function getRadioStatus(organizationId: string | undefined, viewer: OpViewer): Promise<RadioStatusRead> {
    // Fail-closed on a missing org: this enumerates rooms and participant names, so an undefined org
    // must never reach a credential read. The dispatcher gates the action to `comms:manage` as well.
    if (!organizationId) throw new Error('getRadioStatus: organizationId is required');
    if (!viewer) {
        throw new SecurityDenial('You are not authorized to read radio status.', {
            auditEvent: 'authz.radio.denied', fields: { organizationId, reason: 'missing_viewer' },
        });
    }

    const read = await readLiveKitRooms(organizationId);
    if (!read.configured) return { configured: false };
    if (read.source === 'unavailable') return { configured: true, source: 'unavailable', checkedAt: read.checkedAt, reason: read.reason };

    const candidates = read.rooms.flatMap(room => {
        const ref = parseRoomRef(room.name);
        return ref ? [{ room, ref }] : [];
    });

    let visible: livekitRooms.LiveKitRoom[];
    try {
        visible = await roomsVisibleTo(organizationId, viewer, candidates);
    } catch (e) {
        log.error('radio status room match failed', { organizationId, err: redactCarrierError(e) });
        throw new RoomMatchUnavailable();
    }
    const activeChannels = await read.occupancy(visible);
    noteCarrierState('livekit', 'rooms', organizationId, 'live');
    return { configured: true, source: 'live', asOf: read.asOf, activeChannels };
}

// --- An operation's net (radio:op_auth, and a lease, a call or set_listen on op-radio-) ---------------

const OPERATION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An operation id for an audit line: a uuid, lower case, or null. Ids only, never a client's text. */
function auditOperationId(v: unknown): string | null {
    return typeof v === 'string' && OPERATION_ID_RE.test(v) ? v.toLowerCase() : null;
}

/** What the operation gate granted: the room on the HOST's LiveKit, the host org, the caller's roster name. */
interface OpRoomGrant {
    room: string;
    hostOrgId: string;
    operationId: string;
    callerName: string;
    /** The operation's name, as a net name for an all-stations call on it (the caller can see it). */
    operationName: string;
}

/**
 * THE operation net's floor: may `userId` of `callerOrgId` join `op-radio-<operationId>`? The op's host org, an accepted
 * ally, never a Client, `operations:view`, Operations on in the host's org AND the caller's, viewerCanSeeOperation, a PIN
 * operation's roster only, and Active. No comms manager bypass: an operation's net is the operation's. The room is spelled
 * as Postgres prints the op's uuid (lower case), whatever the caller sent, so one operation never has two rooms. A removed
 * member, an active ban and a suspended org, the caller's own or the host's, hold no op net. Throws SecurityDenial, or
 * VoiceFloorUnreadable when a read failed.
 */
async function authorizeOpRoom(callerOrgId: string | undefined, userId: number, operationId: unknown, reads: FloorReads = MINT_READS): Promise<OpRoomGrant> {
    // Fail-closed on a missing caller org: without it the ally boundary below
    // cannot be evaluated (the old guard silently SKIPPED it when callerOrgId
    // was absent).
    if (!callerOrgId) {
        throw refusedDenial(OP_NET_REFUSED_WORDS, {
            auditEvent: 'authz.radio.denied', fields: { operationId: auditOperationId(operationId), reason: 'missing_org' },
        });
    }
    // No row is a REFUSAL and a failed read a fault: an operation deleted or an ally taken off cuts its people, and a blip
    // cuts nobody. The words are the ones these always were. The audit line carries the id only when it is one (a uuid, as
    // Postgres prints it): whatever else a client sent is never written into it.
    const refuseMissing = (reason: string): never => {
        throw refusedDenial(OP_NET_REFUSED_WORDS, {
            auditEvent: 'authz.radio.denied',
            fields: { organizationId: callerOrgId, operationId: auditOperationId(operationId), reason },
        });
    };
    // Stage 3 LOW 3: a missing operation and a hidden one get one refusal, so they take the same reads before it: the caller's
    // own floor reads (member, standing, Client, the switch) run before a missing one is refused, as they run before a hidden
    // one is, and a failure among them changes nothing. Only the refusal's timing is the point; their answers are not read.
    const noOperation = async (reason: string): Promise<never> => {
        try {
            const caller = await reads.member(userId, callerOrgId);
            if (caller) {
                await reads.standing(callerOrgId, caller);
                await reads.isClient(callerOrgId, caller);
                await reads.moduleOn(callerOrgId, 'operations');
            }
        } catch {
            // The refusal below stands whatever these did.
        }
        return refuseMissing(reason);
    };
    if (typeof operationId !== 'string' || operationId === '') return refuseMissing('malformed_operation');

    // Fetch the operation's host org + the visibility gate fields (owner /
    // clearance / limiting markers) + its status. Gate fields drive the predicate
    // only and never reach the client.
    const { data: op, error: opErr } = await supabase
        .from('operations')
        .select('id, name, organization_id, owner_id, status, is_special, clearance_level, limiting_markers:operation_limiting_markers(marker:security_limiting_markers(id))')
        .eq('id', operationId)
        .maybeSingle();
    // 22P02: not a uuid, so no such row. Any other failure is a fault.
    if (opErr && opErr.code !== '22P02') throw new VoiceFloorUnreadable();
    if (!op) return noOperation('operation_not_found');
    const hostOrgId = op.organization_id;

    // If caller is from a different org, validate allied access
    if (callerOrgId !== hostOrgId) {
        const { data: ally, error: allyErr } = await supabase
            .from('operation_allied_orgs')
            .select('id')
            .eq('operation_id', operationId)
            .eq('organization_id', callerOrgId)
            .eq('accepted', true)
            .maybeSingle();
        if (allyErr) throw new VoiceFloorUnreadable();
        // Security stage 1 (LOW 7): another org's operation this org is no ally of reads as a missing one (the audit's reason tells them apart).
        if (!ally) return noOperation('not_an_accepted_ally');
    }

    // CLEARANCE/MARKER GATE: the org/ally boundary alone let ANY member of the
    // host org — or of ANY accepted allied org — mint a LiveKit token for a
    // compartmented op's voice net and eavesdrop/transmit. Mirror
    // operation:get_participant_ships: resolve the caller as an org-scoped user
    // and require viewerCanSeeOperation (operations:manage / owner bypass,
    // clearance cap, AND-all markers — fail-closed). Allied members are gated
    // against the HOST op's clearance/markers exactly like the in-app joint-op
    // read; a marked op is deliberately invisible (and inaudible) to them.
    const caller = await reads.member(userId, callerOrgId);
    if (!caller) {
        throw refusedDenial(OP_NET_REFUSED_WORDS, {
            auditEvent: 'authz.radio.denied', fields: { organizationId: callerOrgId, operationId, reason: 'caller_not_found' },
        });
    }
    // Operations' OWN gate. viewerCanSeeOperation answers true for ANY viewer on an op with no
    // clearance and no markers, and radio:op_auth is `user:manage:self` (any session), so without
    // these an in-org Client — or a member Operations was withheld from — holding an op's uuid could
    // hear and speak on its net. A Client (the system Client ROLE of the caller's own org) never; the
    // caller needs operations:view; the HOST's Operations switch must be on, and an allied caller's
    // OWN org's too (their org turned Operations off for its members, so an ally's joint op must not
    // bring its radio back).
    function denyOp(reason: string): never {
        throw refusedDenial(OP_NET_REFUSED_WORDS, {
            auditEvent: 'authz.radio.denied', fields: { organizationId: callerOrgId, operationId, reason },
        });
    }
    // The member's own standing on any net, and the host's suspension on its net: without this a suspended org's
    // people, and its allies', would hold the net through the check that is meant to cut them.
    const bar = await reads.standing(callerOrgId, caller);
    if (bar) denyOp(bar);
    if (callerOrgId !== hostOrgId && await orgSuspended(hostOrgId)) denyOp('host_suspended');
    // A guest org's Client never reaches the host's net, by that org's system Client ROLE ID, failing closed when it
    // cannot be placed (a re-check says it cannot tell). The op net is the only net a guest reaches (every other room is
    // authorised in the caller's own org), and only while Active (below).
    if (await reads.isClient(callerOrgId, caller)) denyOp(callerOrgId === hostOrgId ? 'client_op_radio' : 'guest_is_client');
    if (!permissionSatisfied(caller.permissions, 'operations:view')) denyOp('no_operations_view');
    if (!(await reads.moduleOn(hostOrgId, 'operations'))) denyOp('operations_off');
    if (callerOrgId !== hostOrgId && !(await reads.moduleOn(callerOrgId, 'operations'))) denyOp('caller_operations_off');
    // PostgREST may type the to-one marker embed as an array — normalize both.
    const limitingMarkers = ((op.limiting_markers || []) as Array<{ marker: { id: number } | { id: number }[] | null }>)
        .flatMap(j => (Array.isArray(j.marker) ? j.marker : (j.marker ? [j.marker] : [])))
        .map(m => ({ id: m.id }));
    // BOTH orgs are named, so the operations:manage bypass holds only inside the operation's HOST
    // org. An accepted ally's manager is held to the host op's clearance and markers like any member,
    // exactly as the in-app read holds them (lib/opVisibility.ts).
    const visible = viewerCanSeeOperation(
        { ownerId: op.owner_id ?? undefined, organizationId: hostOrgId, clearanceLevel: op.clearance_level, limitingMarkers },
        { ...caller, organizationId: callerOrgId },
    );
    if (!visible) denyOp('op_not_visible');
    // A draft is hidden from everyone but its staff (host-org operations:manage, its owner) and its roster (a run grant is live
    // only once Scheduled), so a hidden draft is refused in the words a missing operation gets, never told it "isn't active". A
    // roster read that failed is a fault, never a refusal.
    if (op.status === OperationStatus.Planning && !isOperationStaff({ organizationId: hostOrgId, ownerId: op.owner_id ?? undefined }, { ...caller, organizationId: callerOrgId })) {
        const { data: seat, error: seatErr } = await supabase.from('operation_participants')
            .select('user_id')
            .eq('operation_id', op.id)
            .eq('user_id', userId)
            .limit(1);
        if (seatErr) throw new VoiceFloorUnreadable();
        if (((seat ?? []) as unknown[]).length === 0) denyOp('draft_not_on_roster');
    }
    // A PIN operation (is_special): roster only. A read that failed is a fault, never a refusal: a re-check then cuts nobody.
    if ((op as { is_special?: unknown }).is_special === true) {
        let open: { pin: Set<string>; open: Set<string> };
        try {
            open = await pinOpsOpenTo(hostOrgId, { ...caller, organizationId: callerOrgId }, [op]);
        } catch (e) {
            log.warn('radio floor: a PIN operation\'s roster could not be read', { organizationId: callerOrgId, kind: e instanceof Error ? e.name : typeof e });
            throw new VoiceFloorUnreadable();
        }
        if (!open.open.has(String(op.id).toLowerCase())) denyOp('pin_not_on_roster');
    }
    // An operation's net is open while the operation is Active, which is when the one caller
    // (OperationDetailView) offers it; it disconnects when the op leaves Active. Checked after the
    // visibility gate, so the wording tells only someone cleared for the op what state it is in.
    if (op.status !== OperationStatus.Active) {
        throw refusedDenial(OP_NET_CLOSED_WORDS, {
            auditEvent: 'authz.radio.denied', fields: { organizationId: callerOrgId, operationId, reason: 'op_not_active' },
        });
    }
    // The room, as the database spells the id (a uuid prints lower case): `OP-…` and `op-…` are ONE net.
    const id = String((op as { id?: unknown }).id ?? operationId).toLowerCase();
    const name = (op as { name?: unknown }).name;
    return {
        room: roomForOperation(id),
        hostOrgId,
        operationId: id,
        callerName: caller.name,
        operationName: typeof name === 'string' && name.trim() !== '' ? name : 'Operation',
    };
}

export async function generateOpRadioToken(userId: string, operationId: string, callerOrgId?: string, listen?: VoiceListen) {
    const mark = listenOrTalk(listen);
    const grant = await authorizeOpRoom(callerOrgId, Number(userId), operationId);
    const hostOrgId = grant.hostOrgId;

    // Budgeted against the CALLER's own org, not the host's: a joint operation is
    // reachable by an allied org's members, and the ceiling exists to bound one
    // member's minting rather than to ration a host org's room.
    assertRadioTokenBudget(userId, callerOrgId as string);

    // Use HOST org's LiveKit keys
    const { LIVEKIT_API_KEY: apiKey, LIVEKIT_API_SECRET: apiSecret, LIVEKIT_URL: wsUrl } = await getOrgSecrets(hostOrgId, ['LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'LIVEKIT_URL']);
    if (!apiKey || !apiSecret || !wsUrl) throw new Error('Host org radio configuration missing');

    const roomName = grant.room;

    let safeUrl: string;
    try {
        safeUrl = safeRadioUrl(wsUrl);
    } catch (e) {
        log.error('radio url rejected by ssrf guard', { organizationId: hostOrgId, operationId, err: redactUpstreamError(e) });
        throw new Error('Host organization radio is not configured correctly.', { cause: e });
    }

    // Best-effort: set auto-cleanup timeouts on the room
    try {
        await livekitRooms.createRoom(safeUrl, apiKey, apiSecret, {
            name: roomName,
            hostOrgId,
            emptyTimeout: 300,      // Close room 5 min after last participant leaves
            departureTimeout: 30,   // 30s grace period for reconnects
        });
    } catch (e) {
        log.warn('room pre-create failed', { room: roomName, err: redactUpstreamError(e) });
    }

    // SERVER-resolved name (see generateRadioToken). The caller is the org-scoped user the gate loaded for the
    // clearance/marker check, so this costs nothing extra. Joint ops make this the higher-value surface: members of an
    // accepted ALLY org are legitimately admitted here, so a client-supplied name would let someone from another
    // organization appear to the host's operators under any name they chose. The listening mark as generateRadioToken. On
    // a joint operation the room is shared with another org, so every caller is named by their label and known by an
    // identity that is never their user id (opNetPresenceFor).
    const shownAs = await opNetPresenceFor(grant.operationId, hostOrgId, callerOrgId as string, Number(userId), grant.callerName);
    const at = new AccessToken(apiKey, apiSecret, {
        identity: shownAs.identity,
        name: shownAs.name,
        ttl: RADIO_TOKEN_TTL,
        attributes: listenAttributes(mark),
    });
    at.addGrant({ roomJoin: true, room: liveKitRoomName(hostOrgId, roomName) });

    // Named livekitToken, never token — see generateRadioToken above.
    return { livekitToken: await at.toJwt(), url: wsUrl, roomName };
}

// --- A room, authorised as a member: the lease, a call, set_listen -------------------------------

/** A room the floor granted a member, and whose LiveKit it lives on (the host's, for an operation's net). */
export interface VoiceRoomGrant {
    room: string;
    hostOrgId: string;
    ref: RoomRef;
    /** An operation's name (a call's net name); absent on a `radio-` room. */
    operationName?: string;
}

/**
 * authorizeRoomForUser — the floor for EVERY room of a lease, a call and set_listen, as `userId`: a
 * `radio-` room through authorizeChannelFor (the comms manager bypass included), an `op-radio-` room
 * through the operation gate (no bypass). The room must be spelled canonically (lib/commsVoice.ts
 * isCanonicalRoom: what the minters make); the grant's room is server-derived and equal to it. A
 * refusal throws (SecurityDenial, or the unit guard's coded Error); nothing is written. The caller is
 * loaded once for every `radio-` room (`callerCache`).
 */
export async function authorizeRoomForUser(organizationId: string, userId: number, room: unknown): Promise<VoiceRoomGrant> {
    const [grant] = await authorizeRoomsForUser(organizationId, userId, [room]);
    return grant;
}

async function authorizeRoomsForUser(organizationId: string, userId: number, rooms: readonly unknown[], reads: FloorReads = MINT_READS): Promise<VoiceRoomGrant[]> {
    if (!organizationId) throw new Error('authorizeRoomForUser: organizationId is required');
    let caller: RadioCaller | null = null;
    const out: VoiceRoomGrant[] = [];
    for (const room of rooms) {
        if (!isCanonicalRoom(room)) denyRadio(organizationId, String(room), 'malformed_room');
        const ref = parseRoomRef(room) as RoomRef;
        if (ref.kind === 'operation') {
            const g = await authorizeOpRoom(organizationId, userId, ref.id, reads);
            out.push({ room: g.room, hostOrgId: g.hostOrgId, ref, operationName: g.operationName });
            continue;
        }
        caller ??= await loadRadioCaller(userId, organizationId, reads);
        const authorized = await authorizeChannelFor(caller, organizationId, room.slice(ROOM_PREFIX.length));
        out.push({ room: authorized.room, hostOrgId: organizationId, ref });
    }
    return out;
}

/** What a re-check answers for one member on one room: they hold it, they lost it, or nobody could tell. */
export type RoomVerdict = 'holds' | 'lost' | 'unreadable';

/**
 * THE re-check: does `userId` of this org still hold `room`? The floor itself, the same one a mint runs, with every read
 * strict: the Client role is placed first (it cannot be: `unreadable`, for this and every room of the org, so a role that
 * cannot be placed never makes everyone a Client and cuts a whole org), a failed grant, clearance, ban, org gate, switch or
 * row read is `unreadable`, and only a refusal the floor actually reached is `lost`. A member who is a guest on an
 * operation's net is judged in THEIR org. Never throws. A blip cuts nobody.
 */
export async function judgeRoom(organizationId: string, userId: number, room: unknown, memo: JudgeMemo = judgeMemo()): Promise<RoomVerdict> {
    try {
        if (await memoised(memo.clientRoles, organizationId, () => placedClientRoleId(organizationId)) === null) return 'unreadable';
        await authorizeRoomsForUser(organizationId, userId, [room], strictReads(memo));
        return 'holds';
    } catch (e) {
        if (isFloorRefusal(e)) return 'lost';
        log.warn('radio floor: a re-check could not tell', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        return 'unreadable';
    }
}

/** Said when one member sends voice actions faster than any dock does. */
export const VOICE_TOO_FAST_WORDS = 'That was a lot of radio changes at once. Wait a moment and try again.';

const isPositiveInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** A member id the dispatcher forced, or a refusal (a payload off the dispatcher). */
function requireMember(organizationId: string, userId: unknown, fn: string): number {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    if (!isPositiveInt(userId)) throw new Error(`${fn}: a member id is required`);
    return userId;
}

// --- Leases: who is on which nets right now (radio:lease, radio:lease_end) -------------

/**
 * radio:lease — the dock's room set (lib/commsVoice.ts voiceLeaseSetOf, already parsed), renewed every
 * 30 s while connected and sent on every change.
 *   - the SAME set as the member's live rows (sameLeaseSet over the stored rows, both ways) ⇒ the renewal
 *     RE-CHECKS it room by room (a term running out or a clearance review lapsing has no write behind it,
 *     so this is what catches it). All hold: one UPDATE of their expiry. Some lost: the rest renew, the
 *     answer names the lost rooms (`lost`, rooms the member sent, so no oracle) and the cut runs behind it,
 *     taking those rows. Any unreadable: nothing changes and it says so (the rows lapse by themselves at 75
 *     s).
 *   - a changed set ⇒ EVERY room authorised as the caller first (any refusal refuses the write and
 *     nothing is written, and the cut runs too, so rows left from before go), then their rows replaced;
 *   - an empty set ⇒ the lease ends (radio:lease_end).
 * The talk room is written through to `users.voice_channel_name` (a `radio-` room, else null) WITHOUT a
 * realtime signal: it is kept for a rollback only, and nothing in v16 reads it.
 */
export async function leaseVoice(organizationId: string, userId: number, set: VoiceLeaseSet, nowMs: number = Date.now()): Promise<VoiceLeaseResult> {
    const member = requireMember(organizationId, userId, 'leaseVoice');
    if (!voiceLeaseLimiter.check(`${organizationId}:${member}`).ok) throw new Error(VOICE_TOO_FAST_WORDS);
    const expiresAt = new Date(nowMs + VOICE_LEASE_TTL_MS).toISOString();
    if (set.talk === null && set.monitors.length === 0) {
        await endVoiceLease(organizationId, member);
        return { expiresAt };
    }
    const stored = await voiceDb.readLiveLeaseSet(organizationId, member, nowMs);
    const rooms = [...(set.talk === null ? [] : [set.talk]), ...set.monitors];
    const memo = judgeMemo();
    if (stored !== null && sameLeaseSet(stored, set)) {
        // A renewal. Judged whole, before anything is written: one room nobody could read changes nothing at all.
        const lost: string[] = [];
        for (const room of rooms) {
            const verdict = await judgeRoom(organizationId, member, room, memo);
            if (verdict === 'unreadable') throw new Error(voiceDb.VOICE_UNREADABLE_WORDS);
            if (verdict === 'lost') lost.push(room);
        }
        if (lost.length > 0) {
            const held = rooms.filter((room) => !lost.includes(room));
            if (held.length > 0) await voiceDb.renewLeases(organizationId, member, expiresAt, nowMs, held);
            // Not renewed, so a row the cut could not take lapses by itself. It also clears the write-through.
            signalCutOff(organizationId, member, 'renewal');
            return { expiresAt, lost };
        }
        const renewed = await voiceDb.renewLeases(organizationId, member, expiresAt, nowMs);
        if (renewed > 0) return { expiresAt };
        // They lapsed between the read and the write: authorise afresh below.
    }
    try {
        await authorizeRoomsForUser(organizationId, member, rooms, strictReads(memo));
    } catch (e) {
        if (!isFloorRefusal(e)) throw new Error(voiceDb.VOICE_UNREADABLE_WORDS, { cause: e });
        // The whole set stays refused (the contract); rows left over from a set they no longer hold go now.
        signalCutOff(organizationId, member, 'renewal');
        // Nothing lists an op net (voice_nets corrects the dock's every other kind), and the cut took its row first, so this
        // is no renewal: unanswered, a dock LiveKit could not reach loops on this refusal and stays on the net. Nothing is written.
        const lost = await lostOpRooms(organizationId, member, rooms, memo);
        if (lost.length > 0) {
            // Answered rather than thrown, so the dispatcher never sees the denial: its one audit line is written here.
            if (e instanceof SecurityDenial) {
                securityAudit({ event: e.auditEvent, outcome: e.outcome, action: 'radio:lease', actorUserId: member, organizationId, ...e.auditFields });
            }
            return { expiresAt, lost };
        }
        throw e;
    }
    await voiceDb.replaceLeases(organizationId, member, set, expiresAt);
    await writeThroughVoiceChannel(organizationId, member, set.talk !== null && set.talk.startsWith(ROOM_PREFIX) ? set.talk : null);
    // A changed set is the log's joined and left lines (a renewal returned above with none). Never fails the lease.
    await logPresence(organizationId, member, presenceOfSet(stored), presenceOfSet(set), 'left', nowMs);
    return { expiresAt };
}

/** The op nets of a refused set this member has lost. A room nobody could read is not one of them. */
async function lostOpRooms(organizationId: string, member: number, rooms: readonly string[], memo: JudgeMemo): Promise<string[]> {
    const lost: string[] = [];
    for (const room of rooms) {
        if (parseRoomRef(room)?.kind === 'operation' && await judgeRoom(organizationId, member, room, memo) === 'lost') lost.push(room);
    }
    return lost;
}

/** radio:lease_end — the member's lease ends now (the dock's disconnect, and its tab-close beacon). Idempotent. */
export async function endVoiceLease(organizationId: string, userId: number): Promise<{ ended: true }> {
    const member = requireMember(organizationId, userId, 'endVoiceLease');
    // The rooms it held, for their `left` lines. A failed read writes no line and never stops the end.
    let held: Map<string, VoiceListen> | null;
    try {
        held = new Map((await voiceDb.readLeaseRowsOf(organizationId, member)).map((r) => [r.room, r.listen]));
    } catch {
        held = null;
    }
    await voiceDb.endLeases(organizationId, member);
    await writeThroughVoiceChannel(organizationId, member, null);
    if (held !== null && held.size > 0) await logPresence(organizationId, member, held, new Map());
    return { ended: true };
}

/** Best-effort: the write-through is for a rollback, never a reason to fail the lease. */
async function writeThroughVoiceChannel(organizationId: string, userId: number, room: string | null): Promise<void> {
    try {
        await setVoiceChannel(organizationId, userId, room);
    } catch (e) {
        log.warn('voice channel write-through failed', { organizationId, userId, err: redactUpstreamError(e) });
    }
}

/**
 * The identity a member was minted under on a room, and the one other thing LiveKit may know them by. On a shared operation
 * net their identity is never their user id (opNetPresenceFor). A host member's token minted before the answer to "shared"
 * changed on a live operation (an ally invited, removed or declining; only an accept closes the room) carries the other
 * identity, to be tried once when LiveKit has not this one. An allied caller only ever has the shared one.
 */
export async function liveKitIdentitiesOf(
    organizationId: string, member: number, ref: RoomRef, hostOrgId: string,
): Promise<{ identity: string; other: string | null }> {
    const opId = ref.kind === 'operation' ? String(ref.id) : null;
    const shared = opId !== null && (await opNetSharing(opId, hostOrgId, organizationId)).shared;
    const identity = shared && opId !== null ? opNetIdentityOf(opId, member) : String(member);
    const other = opId !== null && organizationId === hostOrgId ? (shared ? String(member) : opNetIdentityOf(opId, member)) : null;
    return { identity, other };
}

// --- The listening mark -----------------------------------------------------------

/** Said when the member is not in that LiveKit room (yet, or any more). */
export const NOT_ON_NET_WORDS = 'You\'re not on that net right now.';
/** Said when LiveKit could not change the mark (never its text). */
export const LISTEN_UNCHANGED_WORDS = 'LiveKit didn\'t change that. Try again.';

/**
 * radio:set_listen — mark the CALLER talking or listening on a room they are on: the floor as the
 * caller (an op room through the operation gate), then LiveKit UpdateParticipant on the room's own
 * LiveKit (the HOST's keys for an operation's net) for identity = the caller's own id, never a payload
 * value. Nothing is stored here (the dock's lease follows with radio:lease).
 */
export async function setListen(organizationId: string, userId: number, roomName: unknown, listen: unknown): Promise<{ listen: VoiceListen }> {
    const member = requireMember(organizationId, userId, 'setListen');
    if (!isVoiceListen(listen)) throw new Error(LISTEN_REFUSED_WORDS);
    if (!voiceListenLimiter.check(`${organizationId}:${member}`).ok) throw new Error(VOICE_TOO_FAST_WORDS);
    const grant = await authorizeRoomForUser(organizationId, member, roomName);
    const config = await readCarrierConfig(grant.hostOrgId, 'livekit');
    if (config.state !== 'configured') throw new Error('Radio is not set up for this net.');
    let safeUrl: string;
    try {
        safeUrl = safeRadioUrl(config.url);
    } catch (e) {
        log.error('radio url rejected by ssrf guard', { organizationId: grant.hostOrgId, err: redactUpstreamError(e) });
        throw new Error('Radio is not configured correctly. Someone with the Admin role can check it in the Admin console, under Connections › Radio.', { cause: e });
    }
    try {
        const { identity, other } = await liveKitIdentitiesOf(organizationId, member, grant.ref, grant.hostOrgId);
        const update = (who: string) => livekitRooms.updateParticipant(safeUrl, config.apiKey, config.apiSecret, grant.room, who, {
            attributes: listenAttributes(listen),
        }, { hostOrgId: grant.hostOrgId, timeoutMs: RADIO_STATUS_TIMEOUT_MS });
        try {
            await update(identity);
        } catch (e) {
            if (other === null || (e as { status?: unknown } | null)?.status !== 404) throw e;
            await update(other);
        }
    } catch (e) {
        log.warn('radio set_listen failed', { organizationId, err: redactUpstreamError(e) });
        if ((e as { status?: unknown } | null)?.status === 404) throw new Error(NOT_ON_NET_WORDS, { cause: e });
        throw new Error(LISTEN_UNCHANGED_WORDS, { cause: e });
    }
    return { listen };
}

// --- Directives: one attributed order for 1–25 members ----------------------------

/** What an actor is told when a move is refused for anything about the target or the net. One sentence for every reason, so it is no oracle. */
export const MOVE_REFUSED_WORDS = 'They can\'t join that net, so they were not moved.';
/** An operation's net is joined from the operation (radio:op_auth); it is never a move target in 16.0. */
export const MOVE_OP_NET_WORDS = 'Members join an operation\'s net from the operation, so they were not moved.';
/** An actor who neither manages comms nor leads a unit, a Client, or a member outside the org. */
export const MOVE_NOT_AUTHORIZED_WORDS = 'You are not authorized to move members between nets.';
/** A unit lead naming someone outside every unit they lead. */
export const MOVE_NOT_YOUR_UNIT_WORDS = 'You can move only the members of a unit you lead.';
/** A unit lead naming a net they could not join themselves. */
export const MOVE_ACTOR_CANNOT_HEAR_WORDS = 'You can move people only onto a net you can join.';

/** A refusal of the whole order for its net. */
function refuseOrder(organizationId: string, actorId: number, reason: string, words: string = MOVE_REFUSED_WORDS): never {
    throw new RenderableDenial(words, {
        auditEvent: 'authz.radio.move.denied',
        clientCode: 'MOVE_REFUSED',
        httpStatus: 409,
        fields: { organizationId, actorUserId: isPositiveInt(actorId) ? actorId : null, reason },
    });
}

/** The floor's refusals for a member: a denial, or the restricted-unit guard's coded Error. Anything else is a fault (VoiceFloorUnreadable). */
function isFloorRefusal(e: unknown): boolean {
    return e instanceof SecurityDenial || (e as { code?: unknown } | null)?.code === 'UNIT_RESTRICTED';
}

/**
 * comms:move — one attributed order. Now an order is a `comms_moves` row per member and the member's
 * dock acts on it.
 *   1. the actor is re-checked here (in org, not removed, never a Client); they hold
 *      `comms:manage` (`radio:manage` its alias), or they LEAD the unit of every member named and
 *      could join the net themselves.
 *   2. the net is a canonical `radio-` room; an operation's is refused for the whole order.
 *   3. never the actor, and each member is authorised onto the net AS THAT MEMBER (the minter's own floor,
 *      which refuses a removed member and an active ban) — a member who could not join it is `refused`, in
 *      one sentence for every reason;
 *   4. the order is written (lib/db/commsVoice.ts createMoves): per member the honest outcome — on
 *      voice and on duty ⇒ moved, on voice off duty ⇒ asked (owed work), not on voice ⇒ invited — a
 *      newer order withdraws an older open one, and each member is told (notify(), generic, link
 *      `radio`).
 * Returns one result per member, in the order named. Nothing is written for a refused member, and a
 * refused order writes nothing at all.
 */
export async function moveMembers(
    organizationId: string,
    actorId: number,
    input: { targetUserIds: unknown; roomName: unknown; reason: unknown },
): Promise<CommsMoveResult[]> {
    if (!organizationId) throw new Error('moveMembers: organizationId is required');
    function notAuthorized(reason: string, words: string = MOVE_NOT_AUTHORIZED_WORDS): never {
        throw new SecurityDenial(words, {
            auditEvent: 'authz.radio.move.denied',
            fields: { organizationId, actorUserId: isPositiveInt(actorId) ? actorId : null, reason },
        });
    }

    // 1. The actor: this org's, not removed, never a Client.
    const actor = isPositiveInt(actorId) ? await resolveActingUser(await getUserById(actorId, organizationId, false)) : null;
    if (!actor) notAuthorized('actor_not_found');
    if (await isClientCaller(organizationId, actor)) notAuthorized('actor_client');
    if (!commsMoveLimiter.check(`${organizationId}:${actorId}`).ok) throw new Error(VOICE_TOO_FAST_WORDS);
    const manager = permissionSatisfied(actor.permissions, 'comms:manage');

    // 2. The order's shape, before anything about a member is read.
    const targets = parseMoveTargets({ targetUserIds: input.targetUserIds });
    if (targets === null) throw new Error('Pick 1 to 25 members to move.');
    const roomName = input.roomName;
    // A Discord voice net's room (`discord-voice-<channel>`), carried by the bot, not LiveKit.
    const discordChannel = discordChannelOfRoom(roomName);
    if (discordChannel === null) {
        if (parseRoomRef(roomName)?.kind === 'operation') refuseOrder(organizationId, actorId, 'op_room', MOVE_OP_NET_WORDS);
        if (!isMoveRoom(roomName)) refuseOrder(organizationId, actorId, 'malformed_room');
    }
    const reason = normaliseMoveReason(input.reason);
    if (!reason.ok) throw new Error(EAM_BODY_REFUSALS[reason.refusal]);
    if (discordChannel !== null) return moveOntoDiscord(organizationId, actorId, manager, targets, discordChannel, reason.reason, notAuthorized);
    if (!isMoveRoom(roomName)) refuseOrder(organizationId, actorId, 'malformed_room');

    // 1b. A unit lead who does not manage comms: every member named sits in a unit they lead, and the
    //     net is one they could join themselves (the dispatcher's door is only the first half).
    if (!manager) {
        const led = new Set(await ledUnitIds(organizationId, actorId));
        if (led.size === 0) notAuthorized('not_comms_manager');
        const unitOf = await voiceDb.unitsOfMembers(organizationId, targets);
        if (targets.some(t => !led.has(unitOf.get(t) ?? -1))) notAuthorized('target_outside_led_units', MOVE_NOT_YOUR_UNIT_WORDS);
        try {
            const asActor = await radioCallerOf(actor, actorId, organizationId);
            await authorizeChannelFor(asActor, organizationId, roomName.slice(ROOM_PREFIX.length));
        } catch (e) {
            if (isFloorRefusal(e)) notAuthorized('actor_cannot_hear', MOVE_ACTOR_CANNOT_HEAR_WORDS);
            throw e;
        }
    }

    // 3. Each member, AS THAT MEMBER.
    const accepted: number[] = [];
    let room: string | null = null;
    for (const targetUserId of targets) {
        if (targetUserId === actorId) continue;
        try {
            // AS the target: what the minter will let them join, their own office grants included.
            const asTarget = await loadRadioCaller(targetUserId, organizationId);
            const authorized = await authorizeChannelFor(asTarget, organizationId, roomName.slice(ROOM_PREFIX.length));
            room = authorized.room;
            accepted.push(targetUserId);
        } catch (e) {
            if (isFloorRefusal(e)) continue;
            throw e;
        }
    }

    // 4. The order.
    const written = accepted.length > 0 && room !== null
        ? await voiceDb.createMoves(organizationId, {
            actorId,
            room,
            netName: await netNameOfRoom(organizationId, room),
            reason: reason.reason,
            targetUserIds: accepted,
        })
        : new Map<number, voiceDb.CreatedMove>();
    log.info('comms move', { organizationId, actorUserId: actorId, targets: targets.length, written: written.size });
    return targets.map((targetUserId): CommsMoveResult => {
        const w = written.get(targetUserId);
        return w ? { targetUserId, outcome: w.outcome, moveId: w.moveId, expiresAt: w.expiresAt } : { targetUserId, outcome: 'refused' };
    });
}

/**
 * comms:move onto a Discord voice net: the same order, the same door, each target judged as themselves against their own
 * hearableNets, the worker's reading for who is on voice, and the bot moving a `moved` member at once. The worker not seeing the
 * guild refuses before anything is written. Loaded on use: the bot's half reaches lib/discord.ts.
 */
async function moveOntoDiscord(
    organizationId: string,
    actorId: number,
    manager: boolean,
    targets: readonly number[],
    channelId: string,
    reason: string | null,
    notAuthorized: (reason: string, words?: string) => never,
): Promise<CommsMoveResult[]> {
    const bot = await import('./commsBot/moves.js');
    const net = await bot.resolveDiscordNet(organizationId, channelId);
    if (net === null) refuseOrder(organizationId, actorId, 'malformed_room');
    if (net.scope !== 'standing') refuseOrder(organizationId, actorId, 'op_room', MOVE_OP_NET_WORDS);
    if (!manager) {
        const led = new Set(await ledUnitIds(organizationId, actorId));
        if (led.size === 0) notAuthorized('not_comms_manager');
        const unitOf = await voiceDb.unitsOfMembers(organizationId, targets);
        if (targets.some(t => !led.has(unitOf.get(t) ?? -1))) notAuthorized('target_outside_led_units', MOVE_NOT_YOUR_UNIT_WORDS);
        if (!(await bot.hearsDiscordNet(organizationId, actorId, net.key))) notAuthorized('actor_cannot_hear', MOVE_ACTOR_CANNOT_HEAR_WORDS);
    }
    const sight = await bot.discordMoveSight(organizationId);
    if (!sight.seen || sight.guildId === null) refuseOrder(organizationId, actorId, 'discord_unseen', bot.DISCORD_MOVE_WORDS.unseen);
    const accepted: number[] = [];
    for (const targetUserId of targets) {
        if (targetUserId === actorId) continue;
        // AS the target: the nets the dock would list for them. A failed read throws (a fault), never a refusal.
        if (await bot.hearsDiscordNet(organizationId, targetUserId, net.key)) accepted.push(targetUserId);
    }
    const written = accepted.length > 0
        ? await voiceDb.createMoves(organizationId, {
            actorId,
            room: roomForDiscord(channelId),
            netName: net.name,
            reason,
            targetUserIds: accepted,
            carrier: 'discord',
            deliver: bot.discordDeliver(organizationId, sight.guildId, channelId),
            // An invite's private message carries the channel's own address.
            joinHref: `https://discord.com/channels/${sight.guildId}/${channelId}`,
        })
        : new Map<number, voiceDb.CreatedMove>();
    log.info('comms move onto a Discord net', { organizationId, actorUserId: actorId, targets: targets.length, written: written.size });
    return targets.map((targetUserId): CommsMoveResult => {
        const w = written.get(targetUserId);
        return w ? { targetUserId, outcome: w.outcome, moveId: w.moveId, expiresAt: w.expiresAt } : { targetUserId, outcome: 'refused' };
    });
}

// --- All-stations calls: the one-net reach (comms:call_reach, comms:call) ----------------------

/** Said to a sender who neither manages comms nor leads the unit whose net it is. */
export const CALL_NOT_AUTHORIZED_WORDS = 'You can\'t call all stations on that net.';

/**
 * Who may call all stations on `roomName`: this org's member, not removed, never a Client, who holds
 * `comms:manage` or LEADS the unit whose net it is — and who could join the net themselves (the floor as
 * the sender; an operation's net through the operation gate). Returns the net's grant.
 */
async function authorizeCaller(organizationId: string, senderId: number, roomName: unknown): Promise<VoiceRoomGrant> {
    function notAuthorized(reason: string): never {
        throw new SecurityDenial(CALL_NOT_AUTHORIZED_WORDS, {
            auditEvent: 'authz.radio.call.denied',
            fields: { organizationId, actorUserId: isPositiveInt(senderId) ? senderId : null, reason },
        });
    }
    const sender = isPositiveInt(senderId) ? await resolveActingUser(await getUserById(senderId, organizationId, false)) : null;
    if (!sender) notAuthorized('sender_not_found');
    if (await isClientCaller(organizationId, sender)) notAuthorized('sender_client');
    if (!isCanonicalRoom(roomName)) notAuthorized('malformed_room');
    if (!permissionSatisfied(sender.permissions, 'comms:manage')) {
        const ref = parseRoomRef(roomName);
        const led = ref?.kind === 'unit' ? await ledUnitIds(organizationId, senderId) : [];
        if (ref?.kind !== 'unit' || !led.includes(ref.id)) notAuthorized('not_comms_manager');
    }
    try {
        return await authorizeRoomForUser(organizationId, senderId, roomName);
    } catch (e) {
        if (isFloorRefusal(e)) notAuthorized('sender_cannot_hear');
        throw e;
    }
}

/**
 * comms:call_reach — how many of THIS org's members are on the net now (a live lease, talking or
 * listening), the sender left out: kit Reach's total before sending. A count, never a list.
 */
export async function callReach(organizationId: string, senderId: number, roomName: unknown, nowMs: number = Date.now()): Promise<CommsCallReach> {
    if (!organizationId) throw new Error('callReach: organizationId is required');
    const grant = await authorizeCaller(organizationId, senderId, roomName);
    if (!commsReachLimiter.check(`${organizationId}:${senderId}`).ok) throw new Error(VOICE_TOO_FAST_WORDS);
    return { onNet: await voiceDb.countOnNet(organizationId, grant.room, senderId, nowMs) };
}

/**
 * comms:call — an all-stations call: the EAM composer's text rule (140 whole, no hidden character),
 * pinned on the net for two hours, a bell row (generic, link `radio`) to every member of THIS org on
 * the net when it is sent, the sender left out; `reached` is that number, frozen. An allied guest on a
 * joint operation's net is not reached: their lease sits in their own org.
 */
export async function callNet(organizationId: string, senderId: number, roomName: unknown, body: unknown, nowMs: number = Date.now()): Promise<CommsCallResult & CommsCallDiscordPost> {
    if (!organizationId) throw new Error('callNet: organizationId is required');
    const text = normaliseCallBody(body);
    if (!text.ok) throw new Error(EAM_BODY_REFUSALS[text.refusal]);
    const grant = await authorizeCaller(organizationId, senderId, roomName);
    if (!commsCallLimiter.check(`${organizationId}:${senderId}`).ok) throw new Error(VOICE_TOO_FAST_WORDS);
    const netName = grant.ref.kind === 'operation' ? (grant.operationName ?? 'Operation') : await netNameOfRoom(organizationId, grant.room);
    const call = await voiceDb.createNetCall(organizationId, { senderId, room: grant.room, netName, body: text.body }, nowMs);
    // The call is a line, its words and how many it reached. Never fails the call.
    await logComms(organizationId, { kind: 'all_stations', room: grant.room, netName, actorId: senderId, reached: call.reached, words: text.body }, nowMs);
    // A net bound to a Discord channel also gets the call there, mentioning nobody. Never fails the call.
    const bindings = await import('./commsBot/bindings.js');
    const discordChannelId = await bindings.postCallToBoundChannel(organizationId, grant.room, text.body);
    const discordChannelName = discordChannelId === null ? null : await bindings.boundChannelName(organizationId, discordChannelId);
    return { ...call, discordChannelId, discordChannelName };
}

// --- Get their attention: one person, one net ---------------------

/** One sentence for every refusal about the member or the net, so it is no oracle (as a move's). */
export const HAIL_REFUSED_WORDS = 'They can\'t join that net, so nobody was told.';
/** The notice's subject words. */
export const COMMS_HAIL_SOURCE = 'comms_hail';

/**
 * comms:hail — "get their attention": ONE member, told that this actor wants them on this net, and nobody else. The door is a move's:
 * `comms:manage`, or the lead of the member's unit who can join the net (the dispatcher's door is only the first half); never a
 * Client, never themselves. The net is a standing, unit or request net's LiveKit room or a standing Discord voice net's
 * (`discord-voice-<channel>`); an operation's net is joined from the operation. The member is judged AS THEMSELVES: one who could not
 * join it is refused in one sentence, nothing written. Told through notify() alone: the sender and the net are named to that one
 * recipient (the rule against names to a group allows it), and no id is in any word. One `hailed` line. Answers its reach: one
 * person.
 */
export async function hailMember(
    organizationId: string,
    actorId: number,
    input: { targetUserId: unknown; roomName: unknown },
): Promise<{ reached: 1 }> {
    if (!organizationId) throw new Error('hailMember: organizationId is required');
    function refused(reason: string, words: string = HAIL_REFUSED_WORDS): never {
        throw new SecurityDenial(words, {
            auditEvent: 'authz.radio.hail.denied',
            fields: { organizationId, actorUserId: isPositiveInt(actorId) ? actorId : null, reason },
        });
    }
    const actor = isPositiveInt(actorId) ? await resolveActingUser(await getUserById(actorId, organizationId, false)) : null;
    if (!actor) refused('actor_not_found', MOVE_NOT_AUTHORIZED_WORDS);
    if (await isClientCaller(organizationId, actor)) refused('actor_client', MOVE_NOT_AUTHORIZED_WORDS);
    if (!commsMoveLimiter.check(`${organizationId}:${actorId}`).ok) throw new Error(VOICE_TOO_FAST_WORDS);
    const target = input.targetUserId;
    if (!isPositiveInt(target)) throw new Error('Pick the member to call.');
    if (target === actorId) refused('self');
    const roomName = input.roomName;
    const discordChannel = discordChannelOfRoom(roomName);
    if (discordChannel === null && parseRoomRef(roomName)?.kind === 'operation') refuseOrder(organizationId, actorId, 'op_room', MOVE_OP_NET_WORDS);
    if (discordChannel === null && !isMoveRoom(roomName)) refused('malformed_room');
    const manager = permissionSatisfied(actor.permissions, 'comms:manage');
    if (!manager) {
        const led = new Set(await ledUnitIds(organizationId, actorId));
        if (led.size === 0) refused('not_comms_manager', MOVE_NOT_AUTHORIZED_WORDS);
        const unitOf = await voiceDb.unitsOfMembers(organizationId, [target]);
        if (!led.has(unitOf.get(target) ?? -1)) refused('target_outside_led_units', MOVE_NOT_YOUR_UNIT_WORDS);
    }
    let room: string;
    let netName: string;
    if (discordChannel !== null) {
        const bot = await import('./commsBot/moves.js');
        const net = await bot.resolveDiscordNet(organizationId, discordChannel);
        if (net === null || net.scope !== 'standing') refused('discord_net');
        if (!manager && !(await bot.hearsDiscordNet(organizationId, actorId, net.key))) refused('actor_cannot_hear', MOVE_ACTOR_CANNOT_HEAR_WORDS);
        if (!(await bot.hearsDiscordNet(organizationId, target, net.key))) refused('target_cannot_hear');
        room = roomForDiscord(discordChannel);
        netName = net.name;
    } else {
        const channelId = (roomName as string).slice(ROOM_PREFIX.length);
        if (!manager) {
            try {
                await authorizeChannelFor(await radioCallerOf(actor, actorId, organizationId), organizationId, channelId);
            } catch (e) {
                if (isFloorRefusal(e)) refused('actor_cannot_hear', MOVE_ACTOR_CANNOT_HEAR_WORDS);
                throw e;
            }
        }
        try {
            room = (await authorizeChannelFor(await loadRadioCaller(target, organizationId), organizationId, channelId)).room;
        } catch (e) {
            if (isFloorRefusal(e)) refused('target_cannot_hear');
            throw e;
        }
        netName = await netNameOfRoom(organizationId, room);
    }
    const sender = (actor.displayName && actor.displayName.trim()) || actor.name || 'Someone';
    await notify({
        organizationId,
        to: { users: [target] },
        kind: 'fyi',
        category: 'ops_duty',
        source: COMMS_HAIL_SOURCE,
        type: COMMS_HAIL_SOURCE,
        title: `${sender} wants you on ${netName}`,
        body: 'Open the radio.',
        link: RADIO_LINK,
        push: { tag: `comms-hail-${organizationId}-${target}` },
    });
    await logComms(organizationId, { kind: 'hailed', room, netName, actorId, subjectId: target });
    log.info('comms hail', { organizationId, actorUserId: actorId });
    return { reached: 1 };
}

// --- user:set_radio_channel (kept for a stale 16.0 tab; removed in 16.1) ---------------------------------

/**
 * user:set_radio_channel — the member's OWN dock says which net it is on (`userId` is
 * dispatcher-forced to the caller). `null`, `undefined` or `''` clears it (the dock's disconnect
 * and its tab-close beacon). Anything else must be a room the minter would grant this member — the
 * same gate, run BEFORE the dock's radio:auth — and the stored value is the server-derived room.
 * The 16.0 dock reports radio:lease instead; this stays for a tab that has not reloaded, and
 * writes the column with no realtime signal.
 */
export async function reportOwnVoiceChannel(
    organizationId: string | undefined,
    userId: number,
    channelName: unknown,
): Promise<void> {
    if (!organizationId) throw new Error('reportOwnVoiceChannel: organizationId is required');
    if (channelName === null || channelName === undefined || channelName === '') {
        await setVoiceChannel(organizationId, userId, null);
        return;
    }
    const { room } = await resolveRoomForCaller(userId, organizationId, channelName);
    await setVoiceChannel(organizationId, userId, room);
}

export async function rebootRadioNetwork(organizationId?: string) {
    // Fail closed, matching getRadioStatus above — and for a strictly worse reason:
    // getOrgSecret(undefined, 'LIVEKIT_*') skips the per-org lookup entirely and
    // returns the PLATFORM env credentials, after which listRooms/deleteRoom below
    // destroy EVERY room on that LiveKit deployment — every tenant's live voice
    // nets, not just the caller's. This is the whole-network kill switch, so the
    // org must be resolved before a single credential is read.
    if (!organizationId) throw new Error('rebootRadioNetwork: organizationId is required');

    const { LIVEKIT_API_KEY: apiKey, LIVEKIT_API_SECRET: apiSecret, LIVEKIT_URL: wsUrl } = await getOrgSecrets(organizationId, ['LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'LIVEKIT_URL']);

    if (!apiKey || !apiSecret || !wsUrl) throw new Error("Radio configuration missing");

    let safeUrl: string;
    try {
        safeUrl = safeRadioUrl(wsUrl);
    } catch (e) {
        log.error('radio url rejected by ssrf guard', { organizationId, err: redactUpstreamError(e) });
        throw new Error('Radio is not configured correctly. Someone with the Admin role can check it in the Admin console, under Connections › Radio.', { cause: e });
    }

    try {
        // Only this org's own rooms: a room whose name is not one of its nets (another org's on a shared project, or
        // anything MyRSI did not make) is left alone. A lookup that fails throws, and nothing is deleted.
        const rooms = await roomsOfOrg(organizationId, await livekitRooms.listRooms(safeUrl, apiKey, apiSecret, { hostOrgId: organizationId }));
        const promises = rooms.map(room => livekitRooms.deleteRoom(safeUrl, apiKey, apiSecret, room.name, { hostOrgId: organizationId }));
        await Promise.allSettled(promises);
        return { success: true, count: rooms.length };
    } catch (e) {
        // Was `throw e` — which handed the SDK's error, whose message was the upstream
        // response BODY, straight to the dispatcher. isOpaqueServerError does not match
        // it, so that body was returned to the caller.
        log.error('radio network reboot failed', { organizationId, err: redactUpstreamError(e) });
        throw new Error('Radio network reboot failed. Please try again.', { cause: e });
    }
}
