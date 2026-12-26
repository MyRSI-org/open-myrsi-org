
import * as db from '../../lib/db.js';
import * as radio from '../../lib/radio.js';
import { canReceiveEam } from '../../lib/eam.js';
import { roleGrantsOf } from '../../lib/officeGrants.js';
import { checkRsiHandle, type RsiCheck } from '../../lib/rsi.js';
import { checkRsiProbeGate } from '../../lib/authRateLimit.js';
import type { EAMData, HeartbeatAnswer } from '../../types.js';

/** Actor-id fields the dispatcher injects on every payload. */
interface ActorPayload {
    userId: number;
    organizationId?: string;
}

interface HeartbeatPayload { userId: number; }
interface InitiateRsiUpdatePayload { userId: number; newHandle: string; organizationId?: string; }
interface VerifyRsiUpdatePayload { userId: number; organizationId?: string; }
interface CancelRsiUpdatePayload { userId: number; }
type CheckRsiUpdatePayload = ActorPayload;

/**
 * What the handle-change probe answers. `none` = nothing is pending for this member;
 * `throttled` = the gate held this read back and the client should simply
 * reschedule; the four RsiCheck states each carry `checkedAt`.
 */
export type RsiUpdateCheckResult =
    | { status: 'none' }
    | { status: 'throttled'; retryAfterMs: number }
    | (RsiCheck & { checkedAt: string });
type SyncRolesPayload = ActorPayload;
interface UpdateSpecializationsPayload { userId: number; specializationIds: unknown; organizationId?: string; }
interface UpdateDisplayNamePayload { userId: number; displayName?: string | null; }
interface UpdatePreferencesPayload {
    userId: number;
    timezone?: string | null;
    dateFormat?: 'compact_12h' | 'iso_24h' | 'us_12h' | null;
}
interface UpdateHomeLayoutPayload { userId: number; organizationId?: string; layout?: unknown; }
/** `version` is the release line the client was showing; compared, never stored. */
interface AckReleasePayload { userId: number; organizationId?: string; version?: unknown; }

interface SetRadioChannelPayload extends ActorPayload {
    channelName?: string | null;
}

/** Both dispatcher-forced: a member deletes their OWN account, never anyone else's. */
interface DeleteSelfPayload { userId: number; organizationId: string; }
/** Both dispatcher-forced: the dialog can only ask about the caller. */
interface CheckDeleteSelfPayload { userId: number; organizationId: string; }

/** The dispatcher's session member (toUser), as the two fetch-backs below read it. */
interface FetchBackUser {
    id?: number;
    roleId?: number | null;
    permissions?: string[];
    clearanceLevel?: { level?: number | null } | null;
    limitingMarkers?: Array<{ id: number }> | null;
}
/** Fetch-back payloads for the id-only alert signals (Phase 5a-1). The
 * dispatcher injects the populated `user` object on every authed payload. */
interface GetActiveEamPayload extends ActorPayload {
    user?: FetchBackUser;
}
// Carries `user` for the receive gate, same shape as GetActiveEamPayload.
interface GetSystemBroadcastPayload extends ActorPayload {
    user?: FetchBackUser;
}

/** Web Push subscription as sent by the client (PushSubscriptionJSON-shaped), plus the device's name (kept only in its closed shape). */
interface SubscribePushPayload {
    userId: number;
    endpoint: string;
    keys: { p256dh: string; auth: string };
    expirationTime?: number | null;
    label?: unknown;
}

/** `userId` dispatcher-forced; `pushEndpoint` is this browser's own endpoint, so signing out turns its push off. */
interface LogoutPayload { userId: number; organizationId?: string; pushEndpoint?: unknown }
/** The member's own devices. `currentEndpoint` marks this browser's row and is never echoed. */
interface ListPushDevicesPayload { userId: number; currentEndpoint?: unknown }
interface RemovePushDevicePayload { userId: number; deviceId?: unknown }

/** organizationId is dispatcher-forced — the self-test's bell row is written in the caller's org. */
interface TestPushPayload { userId: number; organizationId: string; }

interface UnitFeedPayload extends ActorPayload {
    unitId: number;
}
interface CreateUnitPostPayload extends ActorPayload {
    unitId: number;
    content: string;
}
interface DeleteUnitPostPayload extends ActorPayload {
    postId: string;
    unitId?: number;
    // Dispatcher-injected populated user — used to derive moderation capability.
    user?: { permissions?: string[] };
}

/**
 * unit:update_details. `updates` is client-supplied and read ONLY for the four cosmetic fields
 * (db.unitDetailsPatchOf); `userId` + `user` are dispatcher-forced — the caller whose ownership of
 * the unit is asserted (its lead, a unit:manage:own holder in it, or admin:config:units).
 */
interface UpdateUnitDetailsPayload {
    unitId: number;
    /** Whatever the client sent; only name / motto / description / logoUrl are ever read from it. */
    updates?: Record<string, unknown> | null;
    organizationId: string;
    userId: number;
    user?: { permissions?: string[] };
}

/** `user:test_push` — what "Send a test" puts on this device and in the bell. */
export const TEST_ALERT_TITLE = 'Test alert';
export const TEST_ALERT_BODY = 'Alerts reach this device.';

export const userActions = {
    // Going on and off duty moved to the protected `duty:` namespace: under `user:` it was reachable by
    // any authenticated session, Clients included. The heartbeat stays here — it is the freshness input
    // the duty board reads, not duty. Its answer (types.ts HeartbeatAnswer) carries the force-logout
    // watermark, the live platform notices' stamp (a tab whose stamp moved re-reads its own
    // `platform_notices`) and the maintenance window's stamp (a tab whose stamp moved re-reads
    // /api/status). In a close it is refused to a held caller like everything else: it writes, and the
    // closed page polls instead.
    'user:heartbeat': ({ userId }: HeartbeatPayload): Promise<HeartbeatAnswer> => db.updateUserHeartbeat(userId),
    // Server-side tenant logout: stamp the caller's per-user revocation watermark (tokens_valid_from) so the
    // just-abandoned token can't be replayed for the rest of its 7-day life. userId is force-set to the authed
    // user by the dispatcher and organizationId is injected from the tenant ctx, so this can only ever revoke the
    // CALLER's own sessions (no BOLA). "Sign out everywhere" semantics, matching the portal's
    // platform:revoke_my_sessions. This device's push goes with the session (dropPushEndpointOnSignOut never
    // throws: the sign-out stands).
    'user:logout': async ({ userId, organizationId, pushEndpoint }: LogoutPayload) => {
        const [answer] = await Promise.all([
            db.revokeUserSessions(userId, organizationId, 'signed_out'),
            pushEndpoint === undefined ? undefined : db.dropPushEndpointOnSignOut(userId, pushEndpoint),
        ]);
        return answer;
    },
    // The 16.0 shim for a tab loaded before the deploy, removed in 16.1. The old fetch-back for
    // `eam_update` read one overwritten settings row; an EAM is now a thread (lib/db/eam.ts). This
    // answers, in the OLD `{ message, timestamp }` shape, the viewer's newest LIVE thread they have
    // not acknowledged (its newest line, its first send's time) — read through getLiveEamsFor, so
    // only a member holding a recipient row gets anything (no row, no EAM). A Client is refused by
    // the system Client ROLE ID before any read (`user:` is not a Client-denied namespace, so the
    // refusal lives here). Never gated on `user.role`.
    'user:get_active_eam': async ({ organizationId, userId, user }: GetActiveEamPayload): Promise<EAMData | null> => {
        if (!organizationId || typeof userId !== 'number') return null;
        if (await db.isClientCaller(organizationId, { roleId: user?.roleId ?? null, permissions: user?.permissions ?? [] })) return null;
        const live = await db.getLiveEamsFor(organizationId, {
            id: userId,
            roleId: user?.roleId ?? null,
            permissions: user?.permissions ?? [],
            clearanceLevel: user?.clearanceLevel ?? null,
            limitingMarkers: user?.limitingMarkers ?? null,
        });
        const owed = live.find((e) => e.you.ackedRev === null && !e.you.sender);
        if (!owed) return null;
        return { message: owed.lines[0]?.body ?? '', timestamp: owed.sentAt };
    },
    // Fetch-back for system_broadcast_update. Was "org-wide by design, any member", which
    // handed org operational tasking ("Requesting armed assistance to Pyro…") to CLIENTS —
    // external customers who happen to be authenticated org members. The receive set is the
    // emergency message's (lib/eam.ts canReceiveEam. The bundle copy that rode the settings
    // blob is dropped in api/query.ts stripSecrets, so this is the other half of one boundary
    // rather than a second, drifting one.
    'user:get_system_broadcast': async ({ organizationId, user }: GetSystemBroadcastPayload) => {
        // Receipt is decided by ROLE grants (eam_send selects by role ids); an office's grants never add a recipient,
        // so the staff view permission an office gives does not reach the broadcast either.
        if (!canReceiveEam(roleGrantsOf(user))) return null;
        if (await db.isClientCaller(organizationId, { roleId: user?.roleId ?? null, permissions: user?.permissions ?? [] })) return null;
        return db.getSystemBroadcast(organizationId);
    },
    'user:initiate_rsi_update': ({ userId, newHandle, organizationId }: InitiateRsiUpdatePayload) => db.initiateRsiHandleUpdate(userId, newHandle, organizationId),
    'user:verify_rsi_update': ({ userId, organizationId }: VerifyRsiUpdatePayload) => db.verifyRsiUpdate(userId, organizationId),
    'user:cancel_rsi_update': ({ userId }: CancelRsiUpdatePayload) => db.cancelRsiUpdate(userId),
    // The NON-COMMITTING probe behind the handle-change page's status strip. Reads
    // the caller's own pending handle + stored code (self-only, org-scoped), asks RSI
    // once, and reports one of the four honest states. It never promotes the handle
    // (user:verify_rsi_update is still the commit) and never writes an audit row on a
    // miss — a poll every 8 s must not turn the security trail into a heartbeat.
    // Gated to one read per member per 5 s; a gated call answers `throttled` rather
    // than 429.
    'user:check_rsi_update': async ({ userId, organizationId }: CheckRsiUpdatePayload): Promise<RsiUpdateCheckResult> => {
        const pending = await db.getRsiPendingVerification(userId, organizationId);
        if (!pending) return { status: 'none' };
        const gate = checkRsiProbeGate(`user:${userId}`);
        if (!gate.ok) return { status: 'throttled', retryAfterMs: gate.retryAfterMs };
        const check = await checkRsiHandle(pending.handle, pending.code);
        return { ...check, checkedAt: new Date().toISOString() };
    },
    'user:sync_roles': ({ userId, organizationId }: SyncRolesPayload) => db.syncUserRoles(userId, organizationId),
    'user:update_specializations': ({ userId, specializationIds, organizationId }: UpdateSpecializationsPayload) => db.updateUserSpecializations(userId, specializationIds, organizationId),
    'user:update_display_name': ({ userId, displayName }: UpdateDisplayNamePayload) => db.updateUserDisplayName(userId, displayName),
    // Only the keys the payload holds: the writer clears a key it is handed as undefined, and a save carries its own key alone.
    'user:update_preferences': (payload: UpdatePreferencesPayload) => {
        const patch: Pick<UpdatePreferencesPayload, 'timezone' | 'dateFormat'> = {};
        if (Object.prototype.hasOwnProperty.call(payload, 'timezone')) patch.timezone = payload.timezone;
        if (Object.prototype.hasOwnProperty.call(payload, 'dateFormat')) patch.dateFormat = payload.dateFormat;
        return db.updateUserPreferences(payload.userId, patch);
    },
    // The member home's arrangement. Self only: userId is the actor. `layout` is validated
    // through the one parser server-side; null resets to the default.
    'user:update_home_layout': ({ userId, organizationId, layout }: UpdateHomeLayoutPayload) => db.updateUserHomeLayout(userId, organizationId, layout ?? null),
    // The member has read this release's briefing (per member per release line, on
    // users.release_seen_version, never the settings blob). Self only: userId + organizationId are
    // dispatcher-forced. The server writes ITS release line; a client `version` from another line
    // writes nothing. No broadcast, and it resolves no owed work (dismissing news is not doing it).
    // `user:` is unprotected (authed, not permission-gated) and lock-exempt, like the rest.
    'user:ack_release': ({ userId, organizationId, version }: AckReleasePayload) => db.ackRelease(userId, organizationId, version),
    // 'user:get_clearance_history' and 'user:get_position_history' REMOVED: the member record (the
    // `personnel_record` subset, api/query.ts) carries both, each gated on the server, and their only
    // callers (MyClearancesTab, the DataContext history methods) went with them. The clearance one
    // read by user id alone, with no org scope. The member's OWN dock only — `userId` is
    // dispatcher-forced to the caller, so this can never move anyone else (a manager's move is
    // comms:move). null clears; anything else must be a net the minter would let this member join,
    // and the stored value is the server's room.
    'user:set_radio_channel': ({ userId, channelName, organizationId }: SetRadioChannelPayload) =>
        radio.reportOwnVoiceChannel(organizationId, userId, channelName),
    // deleteSelf is never refused, the last person who can manage roles included, and reads no holder
    // list. deleteUser clears the name, display name, picture and RSI handle and deletes the profile
    // row; the Discord id stays as the relink key.
    'user:delete_self': ({ userId, organizationId }: DeleteSelfPayload) => db.deleteSelf(organizationId, userId),
    // Fold 3: what the delete dialog warns about before the member confirms — 'last' / 'not_last' /
    // 'unknown' for admin:config:roles. Advice, never a gate. Self only (both ids are
    // dispatcher-forced); `user:` is authed-not-permission-gated and lock-exempt, like delete_self.
    'user:check_delete_self': ({ userId, organizationId }: CheckDeleteSelfPayload) => db.checkDeleteSelf(organizationId, userId),
    // Destructured at the boundary, not forwarded. `payload` is the
    // dispatcher-MUTATED object — it carries `user` (the full personnel record) and
    // `organizationId` — and passing it through meant every device registration
    // persisted all of that into push_subscriptions.subscription as JSONB.
    'user:subscribe_push': ({ userId, endpoint, keys, expirationTime, label }: SubscribePushPayload) =>
        db.savePushSubscription(userId, { endpoint, keys, expirationTime }, label),
    // The caller's own devices and removing one. Self only (`userId` is forced), authed and not permission-gated like the
    // rest of `user:`; ids are the rows' opaque uuids, never an endpoint.
    'user:list_push_devices': ({ userId, currentEndpoint }: ListPushDevicesPayload) => db.listOwnPushDevices(userId, currentEndpoint),
    'user:remove_push_device': ({ userId, deviceId }: RemovePushDevicePayload) => db.removeOwnPushDevice(userId, deviceId),
    'user:test_push': async ({ userId, organizationId }: TestPushPayload) => {
        // The bell is ALWAYS a transport, so a self-test writes a bell row as well as sending the push. `about_me`
        // with no subject: a test is about nobody's work. The words are the Settings tab's (the Alerts card's "Send
        // a test"). Straight through notify() with `selfTest` (the caller alone), so it skips the member's
        // preferences and quiet hours: About me switched off, or inside quiet hours, the test still reaches the
        // device. Never while a device of theirs is stored on a host that is not a push service's (refused in
        // words).
        await db.assertOwnPushDevicesOnService(userId);
        await db.notify({
            organizationId,
            to: { users: [userId] },
            kind: 'fyi',
            category: 'about_me',
            type: db.SELF_TEST_TYPE,
            title: TEST_ALERT_TITLE,
            body: TEST_ALERT_BODY,
            push: { tag: db.SELF_TEST_TYPE },
            selfTest: { callerId: userId },
        });
        return { success: true };
    },

    // --- user:submit_application is retired, and user:apply_job; both answer People Ops' words (api/services.ts
    // RETIRED_ACTION_WORDS); hr:apply files an application under People Ops' gates.

    // --- UNIT ACTIONS --- Each per-unit RPC asserts access against is_restricted: a member of the unit
    // or a units:view_all holder. assertUnitAccess FAILS CLOSED: a missing id or a read error
    // refuses; the old pre-migration soft-fail is gone. `unit:` is Client-denied (api/services.ts).
    'unit:get_feed': async ({ unitId, userId, organizationId }: UnitFeedPayload) => {
        await db.assertUnitAccess(unitId, userId, organizationId);
        return db.getUnitFeed(unitId, organizationId);
    },
    'unit:create_post': async ({ unitId, userId, content, organizationId }: CreateUnitPostPayload) => {
        await db.assertUnitAccess(unitId, userId, organizationId);
        // The body is 1–2,000 characters (createUnitPost refuses anything else, in words).
        return db.createUnitPost(unitId, userId, content, organizationId);
    },
    'unit:delete_post': async ({ postId, unitId, userId, organizationId, user }: DeleteUnitPostPayload) => {
        // unitId is sent alongside postId so the membership gate can apply; a legacy
        // caller that omits it skips only that gate. deleteUnitPost itself now
        // org-scopes via the post's unit (the service-role key bypasses RLS, so the
        // old "RLS covers it" fallback was a cross-tenant hole) AND enforces intra-org
        // authorship/leader/moderation so a roster-viewer can't delete others' posts.
        if (unitId) await db.assertUnitAccess(unitId, userId, organizationId);
        // NO ROLE-NAME BYPASS: the moderation capability used to also pass on
        // `user?.role === 'Admin'`, and `role` is inferred from the role row's
        // NAME (inferUserRoleTier, lib/db/mappers.ts) — so a role merely named
        // "Commander"/"Director" could delete any member's unit post without
        // holding units:view_all. units:view_all is in GLOBAL_PERMISSIONS and
        // seedNewOrganization/repairDatabase sync every permission onto the Admin
        // role, so a genuine admin still moderates. Dispatcher never held it
        // (it is absent from DISPATCHER_DEFAULT_PERMS), so nothing narrows there.
        const canModerate = !!user?.permissions?.includes('units:view_all');
        return db.deleteUnitPost(postId, organizationId, userId, canModerate);
    },
    'unit:update_details': ({ unitId, updates, organizationId, userId, user }: UpdateUnitDetailsPayload) => {
        // COSMETIC allow-list: this action is reachable by unit leaders (dispatcher
        // isUnitLeader bypass) and unit:manage:own holders. STRUCTURAL fields —
        // parentUnitId/leaderId (org-tree + leadership), isRestricted (visibility),
        // sortOrder, hasRadioChannel/linkedChannelId (radio wiring) — stay
        // admin:config:units territory via admin:update_unit. Without this, a leader could
        // mass-assign them through the bypass. The caller must own the unit (lead / in it
        // with unit:manage:own / admin:config:units), and the four fields are bounded
        // (refused, never truncated).
        const { name, motto, description, logoUrl } = updates ?? {};
        return db.updateUnitDetails(organizationId, unitId, { name, motto, description, logoUrl }, { id: userId, permissions: user?.permissions ?? [] });
    },
};
