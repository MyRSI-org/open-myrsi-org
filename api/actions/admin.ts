
import * as db from '../../lib/db.js';
import * as discord from '../../lib/discord.js';
import { assertIdArray } from '../../lib/pgrest.js';
import { SecurityDenial, refusedDenial } from '../../lib/errors.js';
import { permissionSatisfied } from '../../lib/permissionImplications.js';
import { MAX_IMPORT_BATCH_SIZE } from '../../lib/db/system.js';
import { sharingSaved } from '../../lib/link/index.js';
import { stripActorFields } from '../services.js';
import { createNetAction, updateNetAction, deleteNetAction } from './comms.js';
import { withdrawConductEntry } from '../../lib/db/conduct.js';
import { mayActOnOwnRecord } from '../../lib/ownRecord.js';
import { memberRolesSyncStatus, startMemberRolesSync, stopMemberRolesSync } from '../../lib/db/memberRolesSync.js';
import { liftClientRequestLock } from '../../lib/db/clientRequestLock.js';
import { answerMatchingSanctions, answerSanctionAction, assertSanctionAnswerable, noteDemotedFrom, rankHeldBy } from '../../lib/db/sanctions.js';
import { BadRequest } from './badRequest.js';
import { cleanDisplayName } from '../../lib/displayName.js';
import type {
    User,
    BrandingConfig,
    PublicPageConfig,
    DiscordConfig,
    HeroCardConfig,
    WikiHomeConfig,
    OpenGraphConfig,
    RadioConfig,
    AIConfig,
    HRConfig,
    ConductRecordType,
    OrganizationalUnit,
    Rank,
    Role,
    RadioChannel,
    ExternalTool,
    SpecializationTag,
    Certification,
    Commendation,
    ServiceTypeConfig,
    Announcement,
} from '../../types.js';
import type { CommendationValueInput } from '../../lib/awards.js';

/**
 * The member a single-member writer changes: a positive whole number, refused before anything is written. A string or a
 * fraction used to reach the write (Postgres matched "111" to member 111) and then fail after it, at the cut's signal.
 */
function requireTargetMember(targetUserId: unknown): asserts targetUserId is number {
    if (typeof targetUserId !== 'number' || !Number.isSafeInteger(targetUserId) || targetUserId <= 0) throw new BadRequest('Choose a member.');
}

// ---------------------------------------------------------------------------
// Payload shapes. Every handler receives the request body with the actor-id
// fields (organizationId, userId/user) injected server-side by services.ts.
// organizationId is a UUID string; user/role/unit/etc. ids are integers.
// Config-update handlers strip organizationId and forward a partial config
// tree, so those payloads extend the relevant *Config type as a Partial.
// ---------------------------------------------------------------------------

interface OrgScopedPayload {
    organizationId: string;
}

// Config-update handlers: spread `...rest` (everything except organizationId)
// into the matching db.update*Config call. rest is a partial config tree.
type DiscordConfigPayload = OrgScopedPayload & Partial<DiscordConfig>;
type HeroConfigPayload = OrgScopedPayload & Partial<HeroCardConfig>;
type BrandingConfigPayload = OrgScopedPayload & Partial<BrandingConfig>;
type PublicPageConfigPayload = OrgScopedPayload & Partial<PublicPageConfig>;
type OpenGraphConfigPayload = OrgScopedPayload & Partial<OpenGraphConfig>;
type AIConfigPayload = OrgScopedPayload & Partial<AIConfig>;
type RadioConfigPayload = OrgScopedPayload & Partial<RadioConfig>;
type WikiHomeConfigPayload = OrgScopedPayload & Partial<WikiHomeConfig> & { user?: User };

interface ListTestimonialCandidatesPayload extends OrgScopedPayload {
    search?: string;
    limit?: number;
    offset?: number;
    /** Dispatcher-injected authed user (api/services.ts sets payload.user). */
    user?: { permissions?: string[] | null };
}

interface UpdateSystemConfigPayload extends OrgScopedPayload {
    appUrl?: string;
}

interface IntelSharingConfigPayload extends OrgScopedPayload {
    config: Record<string, unknown>;
}

interface HRConfigPayload extends OrgScopedPayload {
    config: HRConfig;
}

interface UpdateFeaturesPayload extends OrgScopedPayload {
    patch: Record<string, unknown>;
    /** Dispatcher-forced: the admin who saved, never told of the offers their switch-off withdrew. */
    userId?: number;
}

/** `userId` is dispatcher-forced (ACTOR_ID_FIELDS) — completedBy is never the client's. */
interface CompleteSetupPayload extends OrgScopedPayload {
    userId: number;
    skipped?: unknown;
}

interface AddAnnouncementPayload extends OrgScopedPayload {
    noticeData: Partial<Announcement>;
    userId: number;
}

interface UpdateAnnouncementPayload extends OrgScopedPayload {
    noticeData: Partial<Announcement>;
}

interface DeleteAnnouncementPayload extends OrgScopedPayload {
    noticeId: string;
}

interface UpdateUserPayload extends OrgScopedPayload {
    targetUserId: number;
    user: User;
    [key: string]: unknown;
}

interface WriteOwedClearancePayload extends OrgScopedPayload {
    targetUserId: number;
    userId: number;
    /** The level the owed row showed (compared with the owed level; never written on its own say). */
    levelId?: unknown;
}

interface UpdateUserClearancePayload extends OrgScopedPayload {
    targetUserId: number;
    userId: number;
    /** Absent: the level is not changed (a marker edit). */
    levelId?: number | null;
    markerIds: number[];
    /** The granter's reason, the filed vetting case's decision line (optional; the held level with one is a renewal). */
    reason?: unknown;
}

interface BulkUpdateUserClearancesPayload extends OrgScopedPayload {
    targetUserIds: number[];
    userId: number;
    levelId: number | null;
    markerIds: number[];
    markerMode: 'replace' | 'add';
    reason?: unknown;
    check?: unknown;
}

interface BulkUsersWithActorPayload extends OrgScopedPayload {
    targetUserIds: number[];
    user: User;
}

interface BulkSetRolePayload extends BulkUsersWithActorPayload {
    roleId?: unknown;
    /** true: judge the send whole and write nothing (the dialog checks every send before the first write). */
    check?: unknown;
}

interface BulkSetFlagPayload extends OrgScopedPayload {
    targetUserIds: number[];
    value: boolean;
}

// `userId` on the three bulk assigns is the dispatcher-forced caller: the actor on every
// member's record line for the move.
interface BulkAssignUnitPayload extends OrgScopedPayload {
    targetUserIds: number[];
    unitId: number | null;
    userId: number;
}

interface BulkAssignRankPayload extends OrgScopedPayload {
    targetUserIds: number[];
    rankId: number | null;
    /** 066: required when a member moves from one rank to another; judged by bulkAssignUsersRank. */
    rankReason?: unknown;
    userId: number;
    user?: { permissions?: string[] };
}

interface BulkAssignPositionPayload extends OrgScopedPayload {
    targetUserIds: number[];
    positionId: number | null;
    userId: number;
}

interface BulkGrantCertificationPayload extends OrgScopedPayload {
    targetUserIds: number[];
    certificationId: number;
    userId: number;
}

interface BulkGrantCommendationPayload extends OrgScopedPayload {
    targetUserIds: number[];
    commendationId: number;
    reason?: string;
    userId: number;
}

interface TargetUserPayload extends OrgScopedPayload {
    targetUserId: number;
}

/** The officer clearing another member's shift; `userId` is the dispatcher-forced actor. */
interface ClearDutyPayload extends TargetUserPayload {
    userId: number;
}

interface RepHistoryPayload extends OrgScopedPayload {
    targetUserId: number;
}

// 'admin:get_rating_history' REMOVED. It read `{ userId }`, which the dispatcher forces to the caller
// (ACTOR_ID_FIELDS), so it showed every member the ADMIN's own ratings; and a rating is a score about
// a member the record never renders. Its map entry went with it.

// add/update unit & rank & radio channel: the whole payload IS the entity
// data object, with organizationId read off it directly.
type UnitPayload = Partial<OrganizationalUnit> & OrgScopedPayload;
type RankPayload = Partial<Rank> & OrgScopedPayload;
type RadioChannelPayload = Partial<RadioChannel> & OrgScopedPayload & { userId?: number };

interface DeleteUnitPayload extends OrgScopedPayload {
    unitId: number;
}

interface DeleteRankPayload extends OrgScopedPayload {
    rankId: number;
}

interface AddSpecializationPayload extends OrgScopedPayload {
    tagData: Partial<SpecializationTag>;
}

interface UpdateSpecializationPayload extends OrgScopedPayload {
    tagData: Partial<SpecializationTag>;
}

interface DeleteSpecializationPayload extends OrgScopedPayload {
    tagId: number;
}

interface AddCertificationPayload extends OrgScopedPayload {
    certData: Partial<Certification>;
}

interface UpdateCertificationPayload extends OrgScopedPayload {
    certData: Partial<Certification>;
}

interface DeleteCertificationPayload extends OrgScopedPayload {
    certId: number;
}

interface AwardCertificationPayload extends OrgScopedPayload {
    targetUserId: number;
    certificationId: number;
    userId: number;
}

interface RevokeCertificationPayload extends OrgScopedPayload {
    targetUserId: number;
    certificationId: number;
    /** The officer (dispatcher-forced): the withdrawn line names them. */
    userId: number;
}

/** An awarder's "Still holds it". */
interface ReviewCertificationPayload extends OrgScopedPayload {
    targetUserId: number;
    certificationId: number;
    userId: number;
    user?: User;
}

interface AddCommendationPayload extends OrgScopedPayload {
    commendData: Partial<Commendation> & CommendationValueInput;
}

interface UpdateCommendationPayload extends OrgScopedPayload {
    commendData: Partial<Commendation> & CommendationValueInput;
}

interface DeleteCommendationPayload extends OrgScopedPayload {
    commendId: number;
}

interface AwardCommendationPayload extends OrgScopedPayload {
    targetUserId: number;
    commendationId: number;
    reason: string;
    userId: number;
}

/** `userId` is the dispatcher-forced caller (never told about their own withdrawal). */
interface RevokeCommendationPayload extends OrgScopedPayload {
    awardedCommendationId: number;
    userId: number;
}

interface AddConductEntryPayload extends OrgScopedPayload {
    targetUserId: number;
    type: ConductRecordType;
    reason: string;
    userId: number;
}

interface WithdrawConductEntryPayload extends OrgScopedPayload {
    userId: number;
    user?: { permissions?: string[] };
    entryId: unknown;
}

interface PreviewImportPayload extends OrgScopedPayload {
    items: unknown[];
}

interface BulkImportPayload extends OrgScopedPayload {
    items: unknown[];
    offset: number;
    limit: number;
}

interface SyncDiscordRolesPayload {
    organizationId?: string;
    userId?: number;
}

interface SyncUserRolesPayload extends OrgScopedPayload {
    targetUserId: number;
}

interface UpdateRankMappingPayload extends OrgScopedPayload {
    discordRoleId: string;
    rankId: number | string;
    roleId?: number | string;
    user: User;
}

interface AddRolePayload extends OrgScopedPayload {
    roleData: Partial<Role>;
}

interface UpdateRolePayload extends OrgScopedPayload {
    roleData: Partial<Role>;
}

interface DeleteRolePayload extends OrgScopedPayload {
    roleId: number;
}

interface GetRoleDetailsPayload extends OrgScopedPayload {
    roleId: number;
}

/** The dispatcher injects `user` (the authed actor); `baseVersion` is the one get_role_details returned. */
interface UpdateRolePermissionsPayload extends OrgScopedPayload {
    roleId: unknown;
    permissionNames: unknown;
    baseVersion: unknown;
    user: User;
}

interface PreviewRolePermissionsPayload extends OrgScopedPayload {
    roleId: unknown;
    permissionNames: unknown;
    user: User;
}

/** The org's office grant policy as proposed (the preview) or written (with the version the editor read). */
interface OfficeGrantPolicyPayload extends OrgScopedPayload {
    grantsEnabled: unknown;
    released: unknown;
    baseVersion?: unknown;
    user: User;
}

/** `targetUserId` — never `userId`, which the dispatcher forces to the actor (ACTOR_ID_FIELDS). */
interface TestRoleChangePayload extends OrgScopedPayload {
    roleId: unknown;
    permissionNames: unknown;
    targetUserId: unknown;
    permissions?: unknown;
}

type ServiceTypePayload = Partial<ServiceTypeConfig> & OrgScopedPayload;

interface DeleteServiceTypePayload extends OrgScopedPayload {
    id: number;
}

interface UpdateClearancePayload extends OrgScopedPayload {
    id: number;
    name: string;
    description: string;
}

interface AddMarkerPayload extends OrgScopedPayload {
    name: string;
    code: string;
    description: string;
    syncRestricted: boolean;
}

interface UpdateMarkerPayload extends OrgScopedPayload {
    id: number;
    name: string;
    code: string;
    description: string;
    syncRestricted: boolean;
}

interface DeleteMarkerPayload extends OrgScopedPayload {
    id: number;
}

interface AddToolPayload extends OrgScopedPayload {
    toolData: Partial<ExternalTool>;
}

interface UpdateToolPayload extends OrgScopedPayload {
    toolData: Partial<ExternalTool>;
}

interface DeleteToolPayload extends OrgScopedPayload {
    toolId: number;
}

interface ReorderToolPayload extends OrgScopedPayload {
    toolId: number;
    sortOrder: number;
}

// The legacy channel payloads. `userId` is the dispatcher-forced caller.
interface UpdateRadioChannelPayload extends OrgScopedPayload {
    userId?: number;
    id: unknown;
    name: unknown;
    color?: unknown;
}

interface DeleteRadioChannelPayload extends OrgScopedPayload {
    channelId: unknown;
}

// Discord channel IDs are snowflakes — 17–19 digit numeric strings. Empty
// string normalises to null (clear override). Anything else is rejected so
// the modal surfaces an actionable error rather than silently storing junk.
const DISCORD_SNOWFLAKE_RE = /^\d{17,19}$/;
function validateDiscordChannelIdField(data: { discordChannelId?: string | null }): void {
    if (data == null || !('discordChannelId' in data)) return;
    const raw = data.discordChannelId;
    if (raw == null || raw === '') {
        data.discordChannelId = null;
        return;
    }
    const str = String(raw).trim();
    if (str === '') {
        data.discordChannelId = null;
        return;
    }
    if (!DISCORD_SNOWFLAKE_RE.test(str)) {
        throw new Error('Invalid Discord channel ID. Must be a 17–19 digit numeric snowflake (or empty to clear).');
    }
    data.discordChannelId = str;
}

export const adminActions = {
    // --- SETTINGS & CONFIG ---
    'admin:update_discord_config': async (payload: DiscordConfigPayload) => { const { organizationId, ...rest } = payload; await db.updateDiscordSettings(stripActorFields(rest), organizationId); },
    'admin:update_hero_config': async (payload: HeroConfigPayload) => { const { organizationId, ...rest } = payload; await db.updateHeroCardConfig(stripActorFields(rest), organizationId); },
    'admin:update_branding_config': async (payload: BrandingConfigPayload) => {
        const { organizationId, ...rest } = payload;
        await db.updateBrandingConfig(stripActorFields(rest), organizationId);
        // The duty mode lives in this blob; a flip re-derives the legacy flag so nothing still
        // reading is_duty claims anyone is up while the org is off. And reconciles crews and
        // watches to the mode now set (reconcileDutyMode: below Elements the crews stand down
        // and element hulls are released; below Watches the gaps resolve; live shifts kept on
        // every path).
        if ('dutyMode' in rest) await db.reconcileDutyMode(organizationId);
    },
    // The identity, saved on Admin console › Branding › Identity alone (lib/db/brandIdentity.ts). The payload is
    // judged by its allowlist there (other keys ignored); the move's Undo and Done are this org's alone.
    'admin:update_branding_identity': async (payload: { organizationId: string } & Record<string, unknown>) => {
        const { organizationId, ...rest } = payload;
        return db.saveBrandIdentity(organizationId, stripActorFields(rest));
    },
    'admin:undo_branding_move': async (payload: { organizationId: string; field?: unknown }) =>
        db.undoBrandingMove(payload.organizationId, payload.field),
    'admin:dismiss_branding_move': async (payload: { organizationId: string }) =>
        db.dismissBrandingMove(payload.organizationId),
    'admin:update_theme_config': async (payload: { organizationId?: string; enabled?: boolean; accent?: string; surface?: 'dark' | 'light' }) => { const { organizationId, ...rest } = payload; await db.updateThemeConfig(stripActorFields(rest), organizationId); },
    'admin:update_public_page_config': async (payload: PublicPageConfigPayload) => { const { organizationId, ...rest } = payload; await db.updatePublicPageConfig(stripActorFields(rest), organizationId); },
    // Curating public testimonials is a branding job, but the candidate list is a
    // searchable dump of the SAME free-text client_feedback column that lib/db.ts gates
    // on request:view:feedback — so admin:config:branding alone would be a route around
    // that boundary for a bespoke "marketing" role. Require BOTH. (The Admin role holds
    // both, so no default tier is affected.)
    'admin:list_testimonial_candidates': async ({ organizationId, search, limit, offset, user }: ListTestimonialCandidatesPayload) => {
        if (!user?.permissions?.includes('request:view:feedback')) {
            throw new SecurityDenial('You do not have permission to read client feedback.', {
                auditEvent: 'authz.feedback.denied', fields: { organizationId },
            });
        }
        return db.getTestimonialCandidates(organizationId, { search, limit, offset });
    },
    'admin:update_system_config': async ({ appUrl, organizationId }: UpdateSystemConfigPayload) => { await db.updateSystemConfig({ appUrl }, organizationId); },
    'admin:update_intel_sharing_config': async ({ config, organizationId }: IntelSharingConfigPayload) => { await db.updateIntelSharingConfig(config, organizationId); await sharingSaved(); },
    'admin:update_hr_config': async ({ config, organizationId }: HRConfigPayload) => { await db.updateHRConfig(config, organizationId); },
    'admin:get_intel_sharing_config': async ({ organizationId }: OrgScopedPayload) => { return db.getIntelSharingConfig(organizationId, { strict: true }); },
    'admin:update_opengraph_config': async (payload: OpenGraphConfigPayload) => { const { organizationId, ...rest } = payload; await db.updateOpenGraphConfig(stripActorFields(rest), organizationId); },
    'admin:update_ai_config': async (payload: AIConfigPayload) => { const { organizationId, ...rest } = payload; await db.updateAIConfig(stripActorFields(rest), organizationId); },
    'admin:update_radio_config': async (payload: RadioConfigPayload) => { const { organizationId, ...rest } = payload; await db.updateRadioConfig(stripActorFields(rest), organizationId); },
    'admin:update_wiki_home_config': async (payload: WikiHomeConfigPayload) => { const { organizationId, ...rest } = payload; await db.updateWikiHomeConfig(stripActorFields(rest), organizationId, payload.user); },

    // --- FEATURE FLAGS ---
    // patch is a partial feature tree; sibling flags are preserved by updateOrgFeatures.
    'admin:update_features': ({ patch, organizationId, userId }: UpdateFeaturesPayload) => db.updateOrgFeatures(patch, organizationId, userId),
    // The debrief window, 7-60 days; 041: the seat roles and the hull allowance. Any of the three, the others kept;
    // refused, not clamped, outside their shape. A save that moves the split takes the paid marks set by hand on the
    // unsettled operations it moves, the saver the log lines' author.
    'admin:update_operations_config': async ({ debriefLockDays, seatRoles, hullAllowancePercent, organizationId, userId }: { debriefLockDays?: unknown; seatRoles?: unknown; hullAllowancePercent?: unknown; organizationId: string; userId: number }) =>
        db.updateOperationsConfig(organizationId, { debriefLockDays, seatRoles, hullAllowancePercent }, userId),
    'admin:get_features': async ({ organizationId }: OrgScopedPayload) => db.getOrgFeatures(organizationId),

    // --- FIRST-TIME SETUP --- FINISH SETUP (skipped: false) or "Finish later in Admin"
    // (skipped: true). Both end the wizard's routing; nothing else is written here —
    // each step saved as it went (one card, one save). Refuses when setup was never
    // started (updateSetupState).
    'admin:complete_setup': async ({ userId, organizationId, skipped }: CompleteSetupPayload) =>
        db.updateSetupState(organizationId, { completedAt: new Date().toISOString(), completedBy: userId, skipped: skipped === true }),

    // --- ANNOUNCEMENTS ---
    'admin:add_announcement': ({ noticeData, userId, organizationId }: AddAnnouncementPayload) => db.addAnnouncement(noticeData, userId, organizationId),
    'admin:update_announcement': ({ noticeData, organizationId }: UpdateAnnouncementPayload) => db.updateAnnouncement(noticeData, organizationId),
    'admin:delete_announcement': ({ noticeId, organizationId }: DeleteAnnouncementPayload) => db.deleteAnnouncement(noticeId, organizationId),

    // --- admin:adjust_rep is retired; a client's reputation moves only with their requests.
    'admin:update_user': async (payload: UpdateUserPayload) => {
        const { targetUserId, organizationId, user, sanctionId, ...rest } = payload;
        requireTargetMember(targetUserId);
        // Pass the authenticated actor (injected by services.ts) so updateUser
        // can enforce the role-escalation guard when `details.roleId` is set.
        const safe = stripActorFields(rest);
        // Defense-in-depth: clearance is NOT settable through admin:update_user (which
        // requires only the weaker admin:user:update perm). Drop clearanceLevelId so it
        // can only ever change via the manage_clearance-gated, audited update_clearance
        // path. updateUser also ignores the field; this strips it at the boundary too.
        delete (safe as Record<string, unknown>).clearanceLevelId;
        // Same treatment for rsiHandle, and for the same reason. It is an identity
        // claim proven through initiateRsiHandleUpdate -> verifyRsiUpdate (a code the
        // owner must publish in their RSI bio), not a profile field an admin:user:update
        // holder may retype. updateUser ignores the field; this strips it at the
        // boundary too, so a future re-add there cannot quietly reopen the path.
        delete (safe as Record<string, unknown>).rsiHandle;
        // And voiceChannelName: it is presence — the net a member's dock is on — not a profile
        // field. Moving a member is comms:move (radio:manage), which loads the target in the org and
        // refuses a room the TARGET could not join; this path checked neither and took any string.
        delete (safe as Record<string, unknown>).voiceChannelName;
        // The rank writer answers an owed rank demotion: the row is asserted first (in the org, open, a demotion about this
        // member to this rank, not about the actor), so the save never runs on a row it would not answer; without one, a
        // rank change answers any open demotion of this member to that rank.
        const rankId = (safe as { rankId?: unknown }).rankId;
        const owed = sanctionId === undefined ? null : await assertSanctionAnswerable(organizationId, sanctionId, user?.id, {
            kinds: ['rank_demotion', 'rank_restore'], targetUserId, toRankId: typeof rankId === 'number' ? rankId : null,
        });
        // The sweep: the rank held before the save, kept on the demotion it answers, so an undo owes it back by name.
        const fromRankId = typeof rankId === 'number' ? await rankHeldBy(organizationId, targetUserId) : null;
        const result = await db.updateUser(targetUserId, safe, organizationId, user);
        if (owed) {
            await answerSanctionAction(organizationId, owed.id, user.id, 'done');
            if (owed.kind === 'rank_demotion') await noteDemotedFrom(organizationId, owed, fromRankId);
        } else if (typeof rankId === 'number') {
            await answerMatchingSanctions(organizationId, user?.id, { kind: 'rank_demotion', targetUserId, toRankId: rankId, fromRankId });
            // A rank owed back by a replacing appeal (a rank_restore) is answered by the rank change too.
            await answerMatchingSanctions(organizationId, user?.id, { kind: 'rank_restore', targetUserId, toRankId: rankId });
        }
        return result;
    },
    // Every grant files a vetting case decided in the same act and stamps the review (lib/db/users.ts).
    'admin:update_user_clearance': async ({ targetUserId, userId, levelId, markerIds, organizationId, reason }: UpdateUserClearancePayload) => {
        requireTargetMember(targetUserId);
        // What the writer wrote is the accept's to read (lib/db/hrRecruitment.ts); the console's answer stays as it was.
        await db.updateUserClearance(targetUserId, userId, levelId, markerIds, organizationId, reason);
    },
    // The owed grant's row: set exactly the level a granted vetting owes, the markers kept (lib/db/users.ts).
    'admin:write_owed_clearance': ({ targetUserId, userId, levelId, organizationId }: WriteOwedClearancePayload) => {
        requireTargetMember(targetUserId);
        return db.writeOwedClearance(organizationId, userId, targetUserId, levelId);
    },
    // #17: bulk version. Loops the same per-user contract; returns { updated, total } so the UI
    // can toast partial-success counts. With check: true every whole-send refusal is judged and
    // nothing is written.
    'admin:bulk_update_user_clearances': ({ targetUserIds, userId, levelId, markerIds, markerMode, organizationId, reason, check }: BulkUpdateUserClearancesPayload) => {
        assertIdArray(targetUserIds, MAX_IMPORT_BATCH_SIZE, 'targetUserIds');
        if (check !== undefined && typeof check !== 'boolean') throw new BadRequest('check is true or false.');
        return db.bulkUpdateUserClearances(targetUserIds, userId, levelId, markerIds, markerMode, organizationId, reason, { check: check === true });
    },
    // Bulk demote N users to the org's Client system role. Wraps updateUser
    // per-target so assertCanAssignRole's privilege guard applies; tier
    // hierarchy permits demote-down. Used by the over-cap grace banner's
    // bulk-demote tool to bring an org back under its tier's member cap.
    'admin:bulk_demote_to_client': ({ targetUserIds, organizationId, user }: BulkUsersWithActorPayload) => {
        assertIdArray(targetUserIds, MAX_IMPORT_BATCH_SIZE, 'targetUserIds');
        return db.bulkDemoteUsersToClient(targetUserIds, organizationId, user);
    },
    // Bulk promote N Client/lower-tier users to Member, respecting the
    // tier member cap. Users beyond headroom are reported as capExceeded.
    'admin:bulk_promote_users': ({ targetUserIds, organizationId, user }: BulkUsersWithActorPayload) => {
        assertIdArray(targetUserIds, MAX_IMPORT_BATCH_SIZE, 'targetUserIds');
        return db.bulkPromoteUsersToMember(targetUserIds, organizationId, user);
    },
    // Many members to another member permission set (never onto or off the Client set; that is the demote and the
    // promote above). Judged and refused whole in bulkSetUsersRole before anything is written; with check: true judged
    // only, nothing written.
    'admin:bulk_set_role': ({ targetUserIds, roleId, check, organizationId, user }: BulkSetRolePayload) => {
        assertIdArray(targetUserIds, MAX_IMPORT_BATCH_SIZE, 'targetUserIds');
        if (typeof roleId !== 'number' || !Number.isSafeInteger(roleId) || roleId <= 0) throw new BadRequest('Choose a permission set.');
        if (check !== undefined && typeof check !== 'boolean') throw new BadRequest('check is true or false.');
        return db.bulkSetUsersRole(targetUserIds, roleId, organizationId, user, { check: check === true });
    },
    // Bulk explicit setters for the is_affiliate / is_vip flags. Bulk action takes a value
    // (true/false) rather than toggling, since toggling mixed-state selections produces
    // confusing outcomes.
    'admin:bulk_set_affiliate': ({ targetUserIds, value, organizationId }: BulkSetFlagPayload) => {
        assertIdArray(targetUserIds, MAX_IMPORT_BATCH_SIZE, 'targetUserIds');
        return db.bulkSetUsersAffiliate(targetUserIds, !!value, organizationId);
    },
    'admin:bulk_set_vip': ({ targetUserIds, value, organizationId }: BulkSetFlagPayload) => {
        assertIdArray(targetUserIds, MAX_IMPORT_BATCH_SIZE, 'targetUserIds');
        return db.bulkSetUsersVip(targetUserIds, !!value, organizationId);
    },
    // Bulk scalar field assignments — unit, rank, primary position. Pass
    // null to clear the field. These don't touch tier so no member-count
    // recompute is performed inside the loop.
    'admin:bulk_assign_unit': ({ targetUserIds, unitId, organizationId, userId }: BulkAssignUnitPayload) => {
        assertIdArray(targetUserIds, MAX_IMPORT_BATCH_SIZE, 'targetUserIds');
        return db.bulkAssignUsersUnit(targetUserIds, unitId ?? null, organizationId, userId);
    },
    'admin:bulk_assign_rank': ({ targetUserIds, rankId, rankReason, organizationId, userId, user }: BulkAssignRankPayload) => {
        assertIdArray(targetUserIds, MAX_IMPORT_BATCH_SIZE, 'targetUserIds');
        return db.bulkAssignUsersRank(targetUserIds, rankId ?? null, organizationId, userId, rankReason, { refuseOwn: !mayActOnOwnRecord(user?.permissions) });
    },
    'admin:bulk_assign_position': ({ targetUserIds, positionId, organizationId, userId }: BulkAssignPositionPayload) => {
        assertIdArray(targetUserIds, MAX_IMPORT_BATCH_SIZE, 'targetUserIds');
        return db.bulkAssignUsersPosition(targetUserIds, positionId ?? null, organizationId, userId);
    },
    // Bulk grant a single cert/commendation to N users. Allows duplicates — matches the single-user semantics.
    // userId is the awardedBy actor. A commendation's citation is REQUIRED (bulkAwardCommendation refuses a blank
    // one in words, before anything is written); the awarded members are told in one notice call. Every member a
    // whole number: a numeric string matched the member at the write but slipped past the self-award refusal's
    // compare.
    'admin:bulk_grant_certification': ({ targetUserIds, certificationId, userId, organizationId }: BulkGrantCertificationPayload) => {
        assertIdArray(targetUserIds, MAX_IMPORT_BATCH_SIZE, 'targetUserIds');
        for (const id of targetUserIds as unknown[]) requireTargetMember(id);
        return db.bulkAwardCertification(targetUserIds, certificationId, userId, organizationId);
    },
    'admin:bulk_grant_commendation': ({ targetUserIds, commendationId, reason, userId, organizationId }: BulkGrantCommendationPayload) => {
        assertIdArray(targetUserIds, MAX_IMPORT_BATCH_SIZE, 'targetUserIds');
        return db.bulkAwardCommendation(targetUserIds, commendationId, reason ?? null, userId, organizationId);
    },
    // Live member-count snapshot for the bulk-promote modal preflight.
    // Forces forceRecalculate=true so admins don't see stale cached counts.
    'org:get_live_member_stats': ({ organizationId }: OrgScopedPayload) =>
        db.getLiveMemberStats(organizationId),
    // Client → Member, gated by admin:user:update_role in the permission map. The guard is on the TARGET, inside
    // promoteUserToMember: only a Client moves, a Member is already done, and anyone else is refused, so this can never
    // demote staff. The promoter must sit above the Client tier (the system Admin by role id excepted), as the hire's
    // promote must. The Member set it gives is judged as the bulk promote's is (assertCanAssignRole, the not_held rule with
    // it).
    'admin:promote_user': async ({ targetUserId, organizationId, user }: TargetUserPayload & { user?: Partial<User> }) => {
        await db.assertCanChangeRoleOf(user, targetUserId, organizationId);
        await db.assertCanGiveMemberSet(user, organizationId);
        return db.promoteUserToMember(targetUserId, organizationId);
    },
    'admin:get_rep_history': ({ targetUserId, organizationId }: RepHistoryPayload) => db.getReputationHistoryForUser(targetUserId, organizationId),
    // Nobody may SET another member's duty. The force-toggle (both directions,
    // unattributed) is gone; an officer may only CLEAR a live shift, and the act is
    // attributed on the row (cleared_by) and told to the member. targetUserId is not
    // dispatcher-forced — clearShift asserts it is in the caller's org (BOLA).
    'admin:clear_duty': ({ targetUserId, organizationId, userId }: ClearDutyPayload) => db.clearShift({ organizationId, targetUserId, clearedBy: userId }),
    // The officer's crew stand-down, on request:dispatch as the clear is. Any live crew of this org (the id from the
    // wire asserted in-org first), attributed (stood_down_by) and told; nobody's shift is touched.
    'duty:stand_down_crew': ({ elementId, organizationId, userId }: { elementId?: unknown; organizationId: string; userId: number }) =>
        db.standDownCrewByOfficer({ organizationId, elementId, actorId: userId }),
    // The dispatcher brings another member on duty, on request:dispatch as the clear is. targetUserId is not
    // dispatcher-forced (bringOnShift coerces it and asserts a live member of this org); the actor is the forced caller,
    // named in the one audit record, never on the shift.
    'duty:bring_on': ({ targetUserId, capability, organizationId, userId }: { targetUserId?: unknown; capability?: unknown; organizationId: string; userId: number }) =>
        db.bringOnShift({ organizationId, targetUserId, actorId: userId, capability }),
    'admin:toggle_affiliate': ({ targetUserId, organizationId }: TargetUserPayload) => db.toggleUserAffiliateStatus(targetUserId, organizationId),
    'admin:toggle_vip': ({ targetUserId, organizationId }: TargetUserPayload) => db.toggleUserVipStatus(targetUserId, organizationId),
    // The audited key to a client's request lock. targetUserId is not dispatcher-forced (the writer asserts a locked client
    // of this org); the actor is the forced caller.
    'admin:lift_request_lock': ({ targetUserId, reason, organizationId, userId }: { targetUserId?: unknown; reason?: unknown; organizationId: string; userId: number }) =>
        liftClientRequestLock({ organizationId, actorId: userId, targetUserId, reason }),
    'admin:revoke_user_sessions': ({ targetUserId, organizationId, userId }: TargetUserPayload & { userId: number }) =>
        db.revokeSessionsAsManager({ organizationId, actorId: userId, targetUserId }),

    // --- UNITS & RANKS ---
    'admin:add_unit': (unitData: UnitPayload) => db.addUnit(unitData, unitData.organizationId),
    'admin:update_unit': (unitData: UnitPayload) => db.updateUnit(unitData, unitData.organizationId),
    'admin:delete_unit': ({ unitId, organizationId }: DeleteUnitPayload) => db.deleteUnit(unitId, organizationId),
    'admin:add_rank': (rankData: RankPayload) => db.addRank(rankData, rankData.organizationId),
    'admin:update_rank': (rankData: RankPayload) => db.updateRank(rankData, rankData.organizationId),
    'admin:delete_rank': ({ rankId, organizationId }: DeleteRankPayload) => db.deleteRank(rankId, organizationId),

    // --- SPECIALIZATIONS & CERTS ---
    'admin:add_specialization': ({ tagData, organizationId }: AddSpecializationPayload) => db.addSpecializationTag(tagData, organizationId),
    'admin:update_specialization': ({ tagData, organizationId }: UpdateSpecializationPayload) => db.updateSpecializationTag(tagData, organizationId),
    'admin:delete_specialization': ({ tagId, organizationId }: DeleteSpecializationPayload) => db.deleteSpecializationTag(tagId, organizationId),
    'admin:add_certification': ({ certData, organizationId }: AddCertificationPayload) => db.addCertification(certData, organizationId),
    'admin:update_certification': ({ certData, organizationId }: UpdateCertificationPayload) => db.updateCertification(certData, organizationId),
    'admin:delete_certification': ({ certId, organizationId }: DeleteCertificationPayload) => db.deleteCertification(certId, organizationId),
    'admin:award_certification': ({ targetUserId, certificationId, userId, organizationId }: AwardCertificationPayload) => {
        requireTargetMember(targetUserId);
        return db.awardCertification(targetUserId, certificationId, userId, organizationId);
    },
    'admin:revoke_certification': ({ targetUserId, certificationId, organizationId, userId }: RevokeCertificationPayload) => db.revokeCertification(targetUserId, certificationId, organizationId, userId),
    // Renews the member's holding (reviewed_at / reviewed_by); both ids asserted in-org. Your own is someone else's to
    // renew, an admin's excepted (lib/ownRecord.ts).
    'admin:review_certification': ({ targetUserId, certificationId, userId, organizationId, user }: ReviewCertificationPayload) =>
        db.reviewCertification(targetUserId, certificationId, userId, organizationId, { refuseOwn: !mayActOnOwnRecord(user?.permissions) }),

    // --- COMMENDATIONS & CONDUCT ---
    'admin:list_commendation_values': ({ organizationId }: OrgScopedPayload) => db.listCommendationValues(organizationId as string),
    'admin:add_commendation': ({ commendData, organizationId }: AddCommendationPayload) => db.addCommendation(commendData, organizationId),
    'admin:update_commendation': ({ commendData, organizationId }: UpdateCommendationPayload) => db.updateCommendation(commendData, organizationId),
    'admin:delete_commendation': ({ commendId, organizationId }: DeleteCommendationPayload) => db.deleteCommendation(commendId, organizationId),
    'admin:award_commendation': ({ targetUserId, commendationId, reason, userId, organizationId }: AwardCommendationPayload) => db.awardCommendation(targetUserId, commendationId, reason, userId, organizationId),
    'admin:revoke_commendation': ({ awardedCommendationId, organizationId, userId }: RevokeCommendationPayload) => db.revokeCommendation(awardedCommendationId, organizationId, userId),
    'admin:add_conduct_entry': ({ targetUserId, type, reason, userId, organizationId }: AddConductEntryPayload) => db.addConductEntry(targetUserId, type, reason, userId, organizationId),
    // withdrawn, never deleted (admin:delete_conduct_entry is retired into it); a judgment's entry is refused in words, 409 (only its appeal withdraws it,
    // withdrawConductByJudgment), and so is one on the actor's own record, 403 (an admin's excepted, lib/ownRecord.ts).
    'admin:withdraw_conduct_entry': ({ entryId, organizationId, userId, user }: WithdrawConductEntryPayload) =>
        withdrawConductEntry(organizationId, userId, entryId, { refuseOwn: !mayActOnOwnRecord(user?.permissions) }),

    // --- ACHIEVEMENT CATALOG IMPORT (specializations / certifications / commendations) ---
    // Preview: pure read; computes "X new, Y will update, Z will skip" + diff
    // for the confirm step. Bulk: client-driven offset/limit chunks; server
    // clamps `limit` to MAX_IMPORT_BATCH_SIZE so misuse can't pin the request.
    'admin:preview_specializations_import': ({ items, organizationId }: PreviewImportPayload) => db.previewAchievementImport('specializations', items, organizationId),
    'admin:preview_certifications_import': ({ items, organizationId }: PreviewImportPayload) => db.previewAchievementImport('certifications', items, organizationId),
    'admin:preview_commendations_import': ({ items, organizationId }: PreviewImportPayload) => db.previewAchievementImport('commendations', items, organizationId),
    'admin:bulk_import_specializations': ({ items, organizationId, offset, limit }: BulkImportPayload) => db.bulkUpsertAchievements('specializations', items, organizationId, offset, limit),
    'admin:bulk_import_certifications': ({ items, organizationId, offset, limit }: BulkImportPayload) => db.bulkUpsertAchievements('certifications', items, organizationId, offset, limit),
    'admin:bulk_import_commendations': ({ items, organizationId, offset, limit }: BulkImportPayload) => db.bulkUpsertAchievements('commendations', items, organizationId, offset, limit),

    // --- DISCORD & ROLES ---
    'admin:sync_discord_roles': async ({ organizationId, userId }: SyncDiscordRolesPayload) => {
        if (!organizationId && userId) {
            const user = await db.getUserById(userId);
            organizationId = user?.organizationId || user?.organization_id;
        }
        if (!organizationId) throw new Error("Organization ID could not be determined for role sync.");
        return discord.syncDiscordRoles(organizationId);
    },
    // A server run, one per org under its lease, answered at once; the dialog reads its counts (lib/db/memberRolesSync.ts).
    'admin:sync_all_member_roles': ({ organizationId }: OrgScopedPayload) => startMemberRolesSync(organizationId as string),
    'admin:member_sync_status': async ({ organizationId }: OrgScopedPayload) => memberRolesSyncStatus(organizationId as string),
    'admin:stop_member_sync': async ({ organizationId }: OrgScopedPayload) => stopMemberRolesSync(organizationId as string),
    'admin:sync_user_roles': ({ targetUserId, organizationId }: SyncUserRolesPayload) => db.syncUserRoles(targetUserId, organizationId, { bypassCooldown: true }),
    'admin:update_rank_mapping': async ({ discordRoleId: sentRoleId, rankId, organizationId, roleId, user }: UpdateRankMappingPayload) => {
        // One form of the id for the check and the write: the writer trims it, so one sent with spaces would be looked up as
        // a role with no mapping and then written over the one that has.
        const discordRoleId = typeof sentRoleId === 'string' ? sentRoleId.trim() : sentRoleId;
        // When a roleId is being written, gate by assertCanAssignRole — a
        // Discord-role → platform-role mapping is an indirect role-write path
        // (the next sync escalates anyone holding the Discord role).
        if (roleId) {
            await db.assertCanAssignRole(user, parseInt(roleId.toString()), organizationId);
        } else if (!permissionSatisfied(user?.permissions, 'admin:user:update_role')
            && (await db.rankMappingSetOf(discordRoleId, organizationId)) !== null) {
            // A write without a set nulls the stored one (updateRankMapping writes both columns), so a rank change or a
            // clear on a role that hands out a permission set is taking that set away — the set-mapper's to do, never a
            // rank-only editor's (a stale Discord-page card, or a request posted without roleId).
            throw refusedDenial('This Discord role hands out a permission set, so changing it needs admin:user:update_role.', {
                auditEvent: 'authz.denied',
                fields: { actorUserId: user?.id, organizationId },
            });
        }
        // The writer goes on the row: the Discord sync moves nobody's role through it that this member could not move
        // themselves, nor this member at all (lib/db/users.ts judgeMappedRoleMove).
        return db.updateRankMapping(discordRoleId, rankId, organizationId, roleId, user?.id);
    },
    'admin:add_role': ({ roleData, organizationId }: AddRolePayload) => db.addRole(roleData, organizationId),
    'admin:update_role': ({ roleData, organizationId }: UpdateRolePayload) => db.updateRole(roleData, organizationId),
    // deleteRole refuses a system role and a role any live member still holds.
    'admin:delete_role': ({ roleId, organizationId }: DeleteRolePayload) => db.deleteRole(roleId, organizationId),
    // The roles editor (lib/db/rolesEditor.ts). Every one is admin:config:roles; the reads name
    // members by display name only and never name a Client.
    'admin:get_role_details': ({ roleId, organizationId }: GetRoleDetailsPayload) => db.getRoleDetails(roleId, organizationId),
    'admin:get_roles_overview': ({ organizationId }: OrgScopedPayload) => db.getRolesOverview(organizationId),
    'admin:preview_role_permissions': ({ roleId, permissionNames, organizationId, user }: PreviewRolePermissionsPayload) =>
        db.previewRolePermissions({ organizationId, roleId, permissionNames, actor: user }),
    'admin:test_role_change': ({ roleId, permissionNames, targetUserId, permissions, organizationId }: TestRoleChangePayload) =>
        db.testRoleChange({ organizationId, roleId, permissionNames, targetUserId, permissions }),
    // The one write path: the Client lock (audited), unknown names, the escalation guard, a stale
    // editor (409 STALE_PREVIEW) and the zero-holder rule (409 ZERO_HOLDER) are all enforced
    // inside, in that order, against a freshly read matrix.
    'admin:update_role_permissions': ({ roleId, permissionNames, baseVersion, organizationId, user }: UpdateRolePermissionsPayload) =>
        db.updateRolePermissions(roleId, permissionNames, organizationId, { actor: user, baseVersion }),
    // The org's office grant policy (lib/db/officeGrantPolicy.ts): both on admin:config:roles (never office-grantable),
    // refused to a Client by the system Client ROLE ID (CLIENT_DENIED_ACTIONS). The read is the `office_grant_policy`
    // subset. The preview names who would gain or lose which permission through which office; the write is validated
    // the same way, a compare-and-set on baseVersion (409 STALE_PREVIEW), one audit, the fan-out.
    'admin:preview_office_grant_policy': ({ grantsEnabled, released, organizationId, user }: OfficeGrantPolicyPayload) =>
        db.previewOfficeGrantPolicy({ organizationId, grantsEnabled, released, actor: user }),
    'admin:update_office_grant_policy': ({ grantsEnabled, released, baseVersion, organizationId, user }: OfficeGrantPolicyPayload) =>
        db.updateOfficeGrantPolicy({ organizationId, grantsEnabled, released, baseVersion, actor: user }),

    // --- OTHER CONFIG ---
    // A type's name is cleaned and bound to what the filing door accepts (lib/db/requests.ts offeredServiceTypeOf: 200), so a
    // type the form offers can always be filed. An update that names no name keeps the one it has.
    'admin:add_service_type': (data: ServiceTypePayload) => {
        validateDiscordChannelIdField(data);
        const name = cleanDisplayName(data.name, 4096);
        if (!name) throw new BadRequest('A service type needs a name.');
        if (name.length > 200) throw new BadRequest('A service type name is 200 characters at most.');
        return db.addServiceType({ ...data, name }, data.organizationId);
    },
    'admin:update_service_type': (data: ServiceTypePayload) => {
        validateDiscordChannelIdField(data);
        if (data.name === undefined) return db.updateServiceType(data, data.organizationId);
        const name = cleanDisplayName(data.name, 4096);
        if (!name) throw new BadRequest('A service type needs a name.');
        if (name.length > 200) throw new BadRequest('A service type name is 200 characters at most.');
        return db.updateServiceType({ ...data, name }, data.organizationId);
    },
    'admin:delete_service_type': ({ id, organizationId }: DeleteServiceTypePayload) => db.deleteServiceType(id, organizationId),

    'admin:update_clearance': ({ id, name, description, organizationId }: UpdateClearancePayload) => db.updateSecurityClearance(id, name, description, organizationId),
    'admin:add_marker': ({ name, code, description, syncRestricted, organizationId }: AddMarkerPayload) => db.addLimitingMarker(name, code, description, syncRestricted, organizationId),
    'admin:update_marker': ({ id, name, code, description, syncRestricted, organizationId }: UpdateMarkerPayload) => db.updateLimitingMarker(id, name, code, description, syncRestricted, organizationId),
    'admin:delete_marker': ({ id, organizationId }: DeleteMarkerPayload) => db.deleteLimitingMarker(id, organizationId),

    'admin:list_tool_audiences': () => db.listToolAudiences(),
    'admin:add_tool': ({ toolData, organizationId }: AddToolPayload) => db.addExternalTool(toolData, organizationId),
    'admin:update_tool': ({ toolData, organizationId }: UpdateToolPayload) => db.updateExternalTool(toolData, organizationId),
    'admin:delete_tool': ({ toolId, organizationId }: DeleteToolPayload) => db.deleteExternalTool(toolId, organizationId),
    'admin:reorder_tool': ({ toolId, sortOrder, organizationId }: ReorderToolPayload) => db.reorderExternalTool(toolId, sortOrder, organizationId),

    // ALIASES onto the net writers (api/actions/comms.ts) for 16.0, removed in 16.1, so a client cached
    // across the deploy keeps working. The server mints the slug from the name (the sent `id` is ignored),
    // `color` and `sort_order` are no longer written (no per-net hue; comms:reorder_nets owns the order),
    // and a delete is refused while the net is the start net or a unit links to it. Client-refused like
    // the namespace they alias (CLIENT_DENIED_ACTIONS, api/services.ts).
    'admin:add_radio_channel': async ({ organizationId, userId, name }: RadioChannelPayload) => {
        const created = await createNetAction({ organizationId, userId, name, carrier: 'livekit' });
        return { id: created.channelSlug, key: created.key };
    },
    'admin:update_radio_channel': ({ organizationId, userId, id, name }: UpdateRadioChannelPayload) =>
        updateNetAction({ organizationId, userId, key: typeof id === 'string' ? `channel:${id}` : undefined, patch: { name } }),
    'admin:delete_radio_channel': ({ organizationId, channelId }: DeleteRadioChannelPayload) =>
        deleteNetAction({ organizationId, key: typeof channelId === 'string' ? `channel:${channelId}` : undefined }),

    // --- DB MAINTENANCE ---
    // All four actions below are scoped to the caller's organization.
    // organizationId is FORCED onto the payload by the dispatcher in api/services.ts
    // (the "Inject Context into Payload" write plus the PAYLOAD INJECTION block) from
    // the server-resolved request context, overwriting any client-supplied value; and
    // because `admin:` is a PROTECTED_PREFIXES namespace a non-TENANT context is
    // denied before dispatch, so the value here is always the subdomain-resolved
    // tenant org — the DB function will throw if it's missing (defense in depth
    // against any caller that forgets to pass it).
    'admin:db:check': ({ organizationId }: OrgScopedPayload) => db.runDatabaseHealthCheck(organizationId),
    // The steps that change who holds which permissions run only for the system Admin role (the forced actor).
    'admin:db:repair': ({ organizationId, userId }: OrgScopedPayload & { userId: number }) => db.repairDatabase(organizationId, { id: userId }),
    // `admin:db:prune` is RETIRED. Deleting old records is admin:data_purge (api/actions/console.ts).
};
