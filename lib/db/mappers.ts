
import {
    User, Rank, OrganizationalUnit, MemberUnit, Announcement,
    HydratedOperation, HydratedWarrant, HydratedIntelligenceReport, IntelBulletin,
    HydratedHRApplication, JobPosting, TransferRequest, PersonnelPosition,
    WikiPage, WikiPageDetail, WikiFact, HRInterviewTemplate, HydratedHRInterview,
    HydratedReputationHistoryEntry,
    UserRole,
    UnitPost,
    ServiceTypeConfig,
    HydratedServiceRequest,
    PlatformShip, UserShip, FleetGroup, ShipStatus, FleetGroupType,
    MarketplaceListing, MarketplaceCategory, MarketplaceContract, MarketplaceRating, MarketplaceConsideration,
    TreasuryAccount, LedgerEntry, LedgerCounterparty,
    QmCatalogItem, QmLocation, QmInventoryItem, QmIssuance, QmUserRef,
    QmPlatformItem, QmPlatformCategory,
    WarehousePlatformCommodity, WarehousePlatformCategory,
    PlatformLocation, PlatformLocationKind,
    SpecializationTag, Certification, Commendation,
    AnnouncementType, WarrantAction, WarrantStatus, IntelSubjectType, IntelThreatLevel,
    OperationStatus, OperationType, OperationLiveStatus, OperationOrderSection, ApplicationStatus, JobPostingStatus, TransferRequestStatus,
    UrgencyLevel, ThreatLevel, ServiceRequestStatus,
    ListingKind, ListingType, ListingVisibility, ListingStatus, PriceType,
    TreasuryAccountType, LedgerEntryType, LedgerEntryStatus,
    QmCatalogCategory, QmCatalogSource, QmLocationType, QmCondition, QmIssuanceStatus, QmOutcome,
    QmOwnUnitAsk, QmUnitAskBase, QmUnitAskLine, QmUnitAskStatus,
    LogisticsSupplyAsk, LogisticsSupplyOffer, LogisticsSupplyOfferStatus, LogisticsSupplyOwnOffer, LogisticsSupplyStore,
    ContractStatus,
    PlatformLocationAmenities, CommsPlanEntry, ConductRecordType,
    AcademyCourse, AcademyModule, AcademyLesson, AcademyOutcome, AcademySession,
    AcademyEnrollment, AcademyLessonProgress, AcademyOutcomeResult, AcademyUserRef, AcademyCourseReview, AcademyEnrollmentRequest, AcademyRequestStatus,
    AcademyCourseStatus, AcademyCourseAccess, AcademyCourseDelivery, AcademySessionStatus,
    AcademyEnrollmentStatus, AcademyEnrollmentSource, AcademyOutcomeVerdict,
    Blueprint, BlueprintRequest, BlueprintRequestStatus, CraftableItem,
    OrgBan, BanAppeal, BanAppealStatus,
    DutyShiftWire, DutyEndedReason,
    RequestDoor, QueuedReason,
    ReleaseNotice,
    CommsNetRecord, CommsNetAccessRecord, CommsNetScope, CommsCarrier, CommsAccessMode, CommsAccessPreset, CommsAccessRule,
    CommsMoveCard, CommsMoveOutcome, NetCallCard,
    RecordEvent, MemberChipData, OperationSeriesFacts
} from '../../types.js';
import type { Tables, NullToUndefined } from './rows.js';
import { parseHomeLayout } from '../homeLayout.js';
import { isStale } from '../certCurrency.js';
import { isWikiTemplate, isWikiDoctrineStatus } from '../wiki/vocab.js';
import { isNotificationLink } from '../notificationSpine.js';
import { MEMBER_WITHDRAWAL_NOTE, isLedgerCategory, isLedgerSource, isOwnMoneyRequest } from '../ledger.js';
import { isStatementReason, type TreasuryStatement } from '../treasuryStatements.js';
import { RELEASE_NOTICE_LINK_MAX } from '../releaseNotices.js';
import { resolvePermissions } from '../permissionResolver.js';
import { isCommsLogKind, type CommsLogLineView, type OpCommsRecordLine } from '../commsLogShapes.js';
import { closedSpansWire } from '../operations/seatTime.js';
import { isRecordEventSeat, isRecordEventField, isRecordEventSystemActor, type RecordEventKind, type MemberProfileRow } from '../memberProfile.js';

// ---------------------------------------------------------------------------
// Shared embed helpers
// ---------------------------------------------------------------------------

/**
 * A user row as it arrives from a hydrating PostgREST query: the flat users
 * Row plus the (optional) joined relations the toUser body reads. Joins may be
 * absent, so every embed field is optional. The shape mirrors exactly what the
 * mapper dereferences — nothing more.
 */
type UserRowWithEmbeds = NullToUndefined<Tables<'users'>> & {
    role?: (Tables<'roles'> & {
        role_permissions?: Array<Tables<'role_permissions'> & {
            permission?: Pick<Tables<'permissions'>, 'name'> | null;
        }> | null;
    }) | null;
    rank?: RankRow | null;
    // PostgREST may return the FK relation un-aliased as `units` or aliased as `unit`. Its id and name alone (MemberUnitRow).
    unit?: MemberUnitRow | null;
    units?: MemberUnitRow | null;
    // The member's holdings (lib/db/positionHoldings.ts HOLDINGS_EMBED), the open ones (each read filters the embed, OPEN_HOLDINGS_ONLY); toUser still keeps only
    // the open ones that name a position. users.position_id / secondary_position_id are never read.
    holdings?: HoldingEmbedRow[] | null;
    clearance_level?: User['clearanceLevel'];
    limiting_markers?: Array<{ marker?: string | null }> | null;
    specializations?: Array<{ specialization?: Tables<'specialization_tags'> | null }> | null;
    certifications?: Array<{
        certification?: (Omit<Tables<'certifications'>, 'refresh_months' | 'refresh_set_at'> & Partial<Pick<Tables<'certifications'>, 'refresh_months' | 'refresh_set_at'>>) | null;
        awarded_at?: string | null;
        reviewed_at?: string | null;
        awardedBy?: { id?: number; name?: string; deleted_at?: string | null } | null;
    }> | null;
    commendations?: Array<{
        commendation?: Tables<'commendations'> | null;
        reason?: string | null;
        awarded_at?: string | null;
        awardedBy?: { id?: number; name?: string; deleted_at?: string | null } | null;
    }> | null;
    conductRecord?: Array<{
        id?: number;
        type?: ConductRecordType;
        reason?: string;
        enteredBy?: { id: number; name: string } | null;
        created_at?: string;
        /** A withdrawn entry leaves every reader; its row stays. */
        withdrawn_at?: string | null;
    }> | null;
    // The member's callsign, through the users selects' `profile:member_profiles!member_profiles_user_id_fkey(callsign)` embed
    // (lib/db/users.ts). member_profiles.user_id is the key, so PostgREST sends one object or null; an array is normalised too.
    // Absent (a select without the embed) is "not read", never "none".
    profile?: { callsign?: string | null } | Array<{ callsign?: string | null }> | null;
};

/** The callsign off the profile embed: object or array, a blank reads as none. */
const callsignOf = (profile: UserRowWithEmbeds['profile']): string | null => {
    const row = Array.isArray(profile) ? profile[0] : profile;
    const callsign = row?.callsign;
    return typeof callsign === 'string' && callsign.trim() !== '' ? callsign : null;
};

// Rank rows can arrive either as a real ranks Row or the fallback {} the caller passes; keep
// the flat Row and let the body's `|| default` guards cover gaps. `abbreviation` is optional
// here; the boot bundle and the embeds do not select it (the console's `structure` subset
// does), and this mapper never reads it.
type RankRow = NullToUndefined<Omit<Tables<'ranks'>, 'abbreviation'>> & { abbreviation?: string };

type UnitRowWithEmbeds = NullToUndefined<Tables<'units'>> & {
    leader?: UserRowWithEmbeds | null;
};

/** A member's unit as every users read embeds it (lib/db/users.ts MEMBER_UNIT_EMBED): the id and the name. */
type MemberUnitRow = Partial<Pick<NullToUndefined<Tables<'units'>>, 'id' | 'name'>>;

// ---------------------------------------------------------------------------

/** The org's Discord bot link, as the signed route reads it (lib/commsBot/link.ts). publicKey is Discord's verify_key, public by Discord's design. */
export interface BotInteractionLink {
    enabled: boolean;
    applicationId: string;
    publicKey: string;
    guildId: string;
}
export const toBotInteractionLink = (db: Pick<Tables<'comms_discord_links'>, 'enabled' | 'application_id' | 'public_key' | 'guild_id'>): BotInteractionLink => ({
    enabled: db.enabled,
    applicationId: db.application_id,
    publicKey: db.public_key,
    guildId: db.guild_id,
});

/** An enabled link as the gateway supervisor reads it. The ids are Discord's; none leaves the server. */
export interface GatewayLink {
    organizationId: string;
    applicationId: string;
    guildId: string;
    state: string;
    lastHeartbeatAt: string | null;
    toldLostAt: string | null;
    updatedAt: string;
}

export const toGatewayLink = (db: Pick<Tables<'comms_discord_links'>, 'organization_id' | 'application_id' | 'guild_id' | 'state' | 'last_heartbeat_at' | 'told_lost_at' | 'updated_at'>): GatewayLink => ({
    organizationId: db.organization_id,
    applicationId: db.application_id,
    guildId: db.guild_id,
    state: db.state,
    lastHeartbeatAt: db.last_heartbeat_at,
    toldLostAt: db.told_lost_at,
    updatedAt: db.updated_at,
});

export const toSpecializationTag = (db: Tables<'specialization_tags'>): SpecializationTag => ({
    id: db?.id || 0,
    name: db?.name || 'Unknown',
    description: db?.description || undefined,
    icon: db?.icon || undefined,
    imageUrl: db?.image_url || undefined,
});

// The reads that feed this mapper select the v15 shape.
type CertificationV15Row = Omit<Tables<'certifications'>, 'refresh_months' | 'refresh_set_at'>;
export const toCertification = (db: CertificationV15Row): Certification => ({
    id: db?.id || 0,
    name: db?.name || 'Unknown',
    description: db?.description || undefined,
    icon: db?.icon || undefined,
    imageUrl: db?.image_url || undefined,
});

/**
 * The org's certificate list (the `main` reference read) carries the refresh interval's months, so Credentials' editor
 * shows the one set now; the set time stays the server's. Explicit columns, one shared const.
 */
export const CERTIFICATION_REF_SELECT = 'id, organization_id, name, description, icon, image_url, refresh_months';
export const toCertificationRef = (db: CertificationV15Row & { refresh_months?: number | null }): Certification => ({
    ...toCertification(db),
    refreshMonths: typeof db?.refresh_months === 'number' ? db.refresh_months : null,
});

// What every member's read may carry of a catalogue line: never the value.
export const toCommendation = (db: Pick<Tables<'commendations'>, 'id' | 'name' | 'description' | 'icon' | 'image_url'> & { catalogued?: boolean }): Commendation => ({
    id: db?.id || 0,
    name: db?.name || 'Unknown',
    description: db?.description || undefined,
    icon: db?.icon || undefined,
    imageUrl: db?.image_url || undefined,
    // False is THIS OP ONLY, which the catalogue pickers leave out. The value is never mapped here: this row reaches every member.
    ...(typeof db?.catalogued === 'boolean' ? { catalogued: db.catalogued } : {}),
});

// Fallback user object for missing relations
const unknownUser: User = {
    id: 0,
    discordId: '',
    name: 'Unknown Agent',
    avatarUrl: 'https://cdn.discordapp.com/embed/avatars/0.png',
    rsiHandle: 'Unknown',
    role: UserRole.Client,
    roleId: 1,
    reputation: 0,
    isDuty: false,
    permissions: [],
    createdAt: new Date().toISOString()
};

/**
 * Determine a user's role TIER (Client/Member/Dispatcher/Admin) from their
 * effective permissions. NOTHING ELSE. In particular, NOT from the role's name.
 *
 * THERE IS NO ROLE-NAME BOUNDARY. Two separate problems, and the second is the one
 * that made it indefensible.
 *
 *   1. Commander / Director / Officer / Recruit are NOT system roles. They were
 *      aliases for "common renames", so an org that invented a role with one of
 *      those perfectly ordinary Star Citizen names handed it a tier it had not
 *      been granted.
 *   2. The SYSTEM names were forgeable too. `updateRole` refuses to rename a
 *      system role, but `addRole` applies no reserved-name check at all — so an
 *      org could CREATE a second, permissionless role literally named "Admin" and
 *      every name-keyed check would treat its holders as administrators.
 *
 * Permissions are the only fact here. `admin:access` specifically, NOT an
 * `admin:*` prefix — admin:config:notices is a Dispatcher default.
 *
 * DEPLOY NOTE: because `admin:access` IS a Dispatcher default, a stock Dispatcher
 * now resolves to Admin TIER rather than Dispatcher. Accepted deliberately — orgs
 * are being advised to review their role permissions. No audience reads the tier any
 * more: a notice's reads permissions (lib/orgNotices.ts noticeAudiencesOf), a link's
 * names one permission (lib/toolAudience.ts). Tier is not an authorization boundary
 * anywhere; every real gate keys on a permission.
 *
 * Extracted from toUser so server-side guards needing the tier for a BATCH of
 * users ask the same question without hydrating a full User each time — and,
 * more importantly, cannot answer it differently.
 */
export const inferUserRoleTier = (permissions: readonly string[] = []): UserRole => {
    if (permissions.includes('admin:access')) return UserRole.Admin;
    if (permissions.includes('request:dispatch') || permissions.includes('request:triage')) return UserRole.Dispatcher;
    if (permissions.includes('request:accept') || permissions.includes('user:toggle_duty')) return UserRole.Member;
    return UserRole.Client;
};

/** One holding as the users selects embed it (lib/db/positionHoldings.ts HOLDINGS_EMBED). */
export type HoldingEmbedRow = {
    id?: number | null;
    started_at?: string | null;
    ended_at?: string | null;
    position?: NullToUndefined<Pick<Tables<'personnel_positions'>, 'id' | 'name' | 'description' | 'icon' | 'department'>> | null;
};

/**
 * The positions a member holds, from their holdings: the OPEN rows (no `ended_at`) that still name a position (a deleted
 * position's row is unlinked), each once, in the order taken up (start, then row id). Most members hold none.
 */
export function heldPositionsOf(holdings: readonly HoldingEmbedRow[] | null | undefined): PersonnelPosition[] {
    if (!Array.isArray(holdings)) return [];
    const open = holdings
        .filter((h) => h && (h.ended_at ?? null) === null && h.position && typeof h.position.id === 'number' && h.position.id > 0)
        .map((h) => ({ h, at: typeof h.started_at === 'string' ? Date.parse(h.started_at) : NaN }))
        .sort((a, b) => (Number.isFinite(a.at) ? a.at : 0) - (Number.isFinite(b.at) ? b.at : 0) || (a.h.id ?? 0) - (b.h.id ?? 0));
    const seen = new Set<number>();
    const out: PersonnelPosition[] = [];
    for (const { h } of open) {
        const p = toPersonnelPosition(h.position as Parameters<typeof toPersonnelPosition>[0]);
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        out.push(p);
    }
    return out;
}

/**
 * An award's signer as the roster carries it: an account since deleted is `former: true`, never its deletion time
 * (the record says "assessed by a former member"); none, or a row with no id, is "Unknown".
 */
const awardSigner = (p: { id?: number; name?: string; deleted_at?: string | null } | null | undefined): { id: number; name: string; former?: true } => {
    if (!p || !p.id) return { id: 0, name: 'Unknown' };
    const { deleted_at: deletedAt, ...rest } = p;
    return deletedAt ? { ...(rest as { id: number; name: string }), former: true } : rest as { id: number; name: string };
};

/** A holding past its certificate's refresh interval at `nowMs` (only a read that carries the interval can say). */
const holdingNeedsReview = (
    c: { awarded_at?: string | null; reviewed_at?: string | null; certification?: { refresh_months?: number | null; refresh_set_at?: string | null } | null },
    nowMs: number,
): boolean => {
    const months = c.certification?.refresh_months ?? null;
    const setAt = c.certification?.refresh_set_at ?? null;
    if (months === null || setAt === null || !c.awarded_at) return false;
    return isStale({ awardedAt: c.awarded_at, reviewedAt: c.reviewed_at ?? null }, { refreshMonths: months, refreshSetAt: setAt }, new Date(nowMs));
};

export const toUser = (dbUser: UserRowWithEmbeds | null | undefined): User | undefined => {
    if (!dbUser || typeof dbUser !== 'object') return undefined;
    const nowMs = Date.now();

    // The ONE place a member's permissions are computed. `permissions` is the resolver's answer
    // (lib/permissionResolver.ts) over the ROLE's grants, in embed order, since role_permissions'
    // (role_id, permission_id) key leaves nothing to deduplicate. It stays synchronous and
    // role-only for every row it maps; the ACTING user's read alone adds their live office grants
    // on top (lib/db/officeGrants.ts resolveActingUser). Every gate reads it through
    // permissionSatisfied. The TIER is derived from the ROLE grants only, never the resolved set:
    // request:accept and user:toggle_duty are tier inputs no office denylist covers, so an office
    // must never move a member between tiers.
    const roleGrants: string[] = (dbUser.role?.role_permissions ?? [])
        .map((rp) => rp.permission?.name)
        .filter((name): name is string => typeof name === 'string' && name !== '');
    const permissions: string[] = resolvePermissions({ roleGrants });

    const role = inferUserRoleTier(roleGrants);

    // Handle both aliased 'unit' and unaliased 'units' returned by PostgREST
    const unitData = dbUser.unit || dbUser.units;
    const positions = heldPositionsOf(dbUser.holdings);

    // Effective name = user's custom display_name override if set, else the
    // Discord-sourced name. Centralizing here means the ~200 consumers that
    // read `user.name` pick up the override automatically.
    const discordName = dbUser.name || 'Unknown';
    const effectiveName = (dbUser.display_name && String(dbUser.display_name).trim())
        ? String(dbUser.display_name).trim()
        : discordName;

    return {
        id: dbUser.id || 0,
        discordId: dbUser.discord_id || '',
        name: effectiveName,
        displayName: dbUser.display_name ?? null,
        discordName,
        avatarUrl: dbUser.avatar_url || 'https://cdn.discordapp.com/embed/avatars/0.png',
        rsiHandle: dbUser.rsi_handle || '',
        roleId: dbUser.role_id || 0,
        role: role,
        rank: dbUser.rank ? toRank(dbUser.rank) : undefined,
        unit: unitData ? toMemberUnit(unitData) : undefined,
        // Every position held, in the order taken up; `position` is the first (the one-position surfaces: the chip).
        position: positions[0],
        positions,
        reputation: dbUser.reputation || 0,
        isDuty: dbUser.is_duty || false,
        isAffiliate: dbUser.is_affiliate || false,
        isVip: dbUser.is_vip || false,
        permissions: permissions,
        createdAt: dbUser.created_at || new Date().toISOString(),
        adminNotes: dbUser.admin_notes,
        personnelNotes: dbUser.personnel_notes,
        clearanceLevel: dbUser.clearance_level,
        clearanceReviewedAt: dbUser.clearance_reviewed_at ?? null,
        limitingMarkers: dbUser.limiting_markers?.map((m) => m.marker).filter(Boolean) as unknown as User['limitingMarkers'] || [],
        specializations: dbUser.specializations?.map((s) => s.specialization ? toSpecializationTag(s.specialization) : null).filter(Boolean) as SpecializationTag[] || [],
        certifications: dbUser.certifications?.map((c) => ({
            ...toCertification(c.certification as CertificationV15Row),
            awardedAt: c.awarded_at,
            awardedBy: awardSigner(c.awardedBy),
            // The detail read carries the interval; past it, the holding reads "Needs review".
            ...(holdingNeedsReview(c, nowMs) ? { needsReview: true as const } : {}),
        })) as Certification[] || [],
        commendations: dbUser.commendations?.map((c) => ({
            ...toCommendation(c.commendation as Tables<'commendations'>),
            reason: c.reason,
            awardedAt: c.awarded_at,
            awardedBy: awardSigner(c.awardedBy),
        })) as Commendation[] || [],
        conductRecord: dbUser.conductRecord?.filter((r) => !r.withdrawn_at).map((r) => ({
            id: r.id,
            type: r.type,
            reason: r.reason,
            enteredBy: r.enteredBy || { id: 0, name: 'Unknown' },
            createdAt: r.created_at
        })) as User['conductRecord'] || [],
        rsiHandlePending: dbUser.rsi_handle_pending,
        rsiVerificationCode: dbUser.rsi_verification_code,
        jobTitle: dbUser.job_title,
        voiceChannelName: dbUser.voice_channel_name,
        tokensValidFrom: dbUser.tokens_valid_from ?? null,
        departedAt: dbUser.departed_at ?? null,
        timezone: dbUser.timezone ?? null,
        dateFormat: (dbUser.date_format as User['dateFormat']) ?? null,
        // The stored arrangement, parsed once here so no consumer meets the raw jsonb. A row read
        // without the column (a select that omits it) reads as "no arrangement" — the default.
        homeLayout: dbUser.home_layout === undefined ? undefined : parseHomeLayout(dbUser.home_layout),
        // Shown with the name wherever it is set (no hide switch). A row read without the embed does
        // not claim "no callsign" (undefined); a member with no profile row is null.
        callsign: dbUser.profile === undefined ? undefined : callsignOf(dbUser.profile),
        organizationId: dbUser.organization_id,
        probationStart: dbUser.probation_start || undefined,
        probationEnd: dbUser.probation_end || undefined,
        tenureStartDate: dbUser.tenure_start_date ?? null,
    };
};

// Minimal user projection for embedding a user INSIDE another row (warrant issuer/claimer, intel/bulletin/wiki author,
// request client, op participant, etc.). Reuses toUser for public identity + professional fields, but hard-blanks
// private/security fields so that widening an embed's SELECT can never leak adminNotes / personnelNotes / conductRecord /
// clearance / limiting markers / permissions / discord id. Single source of truth for the "minimal/public" user projection —
// hard-blanks every sensitive HR/security column so a mini user can be embedded in payloads that go to recipients who aren't
// cleared to see the full profile. And no tier. The tier is derived from permissions (inferUserRoleTier), which a mini user
// never carries, so an embed read it as Client for everyone (an operation's Admins included), and a minified full record
// named its holder's permissions by their tier. No reader of an embedded person reads it (they read roleId), so the key is
// left off, not set to a guess (the User type still names it: the cast below is that one absence).
const blankSensitiveUserFields = (full: User): User => {
    const mini: Partial<User> = {
        ...full,
        discordId: '',
        permissions: [],
        adminNotes: undefined,
        personnelNotes: undefined,
        clearanceLevel: undefined,
        limitingMarkers: [],
        conductRecord: [],
        rsiHandlePending: undefined,
        rsiVerificationCode: undefined,
        // On nobody's wire (lib/db/userFilters.ts): no screen reads it.
        jobTitle: undefined,
        // The home arrangement is self-only (userFilters keeps it for self alone); the mini
        // projection agrees, so a getUserById → minifyUser of ANOTHER member never ships it.
        homeLayout: undefined,
    };
    delete mini.role;
    return mini as User;
};

export const toMiniUser = (dbUser: UserRowWithEmbeds | null | undefined): User | undefined => {
    const full = toUser(dbUser);
    if (!full) return undefined;
    return blankSensitiveUserFields(full);
};

// Minify an already-mapped User (e.g. the result of getUserById) to the same
// public projection as toMiniUser, without re-querying.
export const minifyUser = (full: User | null | undefined): User | undefined =>
    full ? blankSensitiveUserFields(full) : undefined;

export const toRank = (dbRank: RankRow | null | undefined): Rank => {
    if (!dbRank) return { id: 0, name: 'Unknown', iconUrl: '', sortOrder: 999 };
    return {
        id: dbRank.id || 0,
        name: dbRank.name || 'Unknown',
        iconUrl: dbRank.icon_url || '',
        sortOrder: dbRank.sort_order || 0
    };
};

/**
 * A member's unit, as every users read carries it (`unit:units!unit_id(id, name)`): the id and the name, with toUnit's own
 * fallbacks for them, and no default standing in for a column the read never named (toUnit would say a radio channel and a sort
 * order of 0). Every reader of User.unit reads those two (the type is MemberUnit, so a reader of more fails to compile).
 */
export const toMemberUnit = (dbUnit: MemberUnitRow): MemberUnit => ({ id: dbUnit.id || 0, name: dbUnit.name || 'Unknown' });

export const toUnit = (dbUnit: UnitRowWithEmbeds | null | undefined): OrganizationalUnit => {
    if (!dbUnit) return { id: 0, name: 'Unknown', sortOrder: 999 };
    return {
        id: dbUnit.id || 0,
        name: dbUnit.name || 'Unknown',
        parentUnitId: dbUnit.parent_unit_id,
        sortOrder: dbUnit.sort_order || 0,
        leaderId: dbUnit.leader_id,
        logoUrl: dbUnit.logo_url,
        bannerUrl: dbUnit.banner_url,
        motto: dbUnit.motto,
        description: dbUnit.description,
        hasRadioChannel: dbUnit.has_radio_channel ?? true,
        linkedChannelId: dbUnit.linked_channel_id || undefined,
        leader: dbUnit.leader ? toMiniUser(dbUnit.leader) : undefined,
        // is_restricted ships; pre-migration rows return undefined which the
        // UI treats as "not restricted".
        isRestricted: dbUnit.is_restricted || undefined,
    };
};

type UnitPostRowWithEmbeds = Tables<'unit_posts'> & {
    author?: UserRowWithEmbeds | null;
};

export const toUnitPost = (dbPost: UnitPostRowWithEmbeds): UnitPost => ({
    id: dbPost.id,
    unitId: dbPost.unit_id,
    authorId: dbPost.author_id as number,
    content: dbPost.content,
    createdAt: dbPost.created_at,
    pinned: dbPost.pinned as boolean,
    author: dbPost.author ? toMiniUser(dbPost.author) : undefined
});

// `unit_id` / `min_rank_id` are optional here; the HR bundle and the embeds do not select them (the console's
// `structure` subset does), and this mapper never reads them.
export const toPersonnelPosition = (dbPos: (NullToUndefined<Omit<Tables<'personnel_positions'>, 'unit_id' | 'min_rank_id' | 'want' | 'advertise'>> & { unit_id?: number; min_rank_id?: number }) | null | undefined): PersonnelPosition => {
    if (!dbPos) return { id: 0, name: 'Unknown' };
    return {
        id: dbPos.id || 0,
        name: dbPos.name || 'Unknown',
        description: dbPos.description,
        icon: dbPos.icon,
        department: dbPos.department,
        updatedAt: dbPos.updated_at
    };
};

export const toAnnouncement = (dbAnn: NullToUndefined<Tables<'announcements'>>): Announcement => ({
    id: dbAnn.id,
    title: dbAnn.title,
    body: dbAnn.body,
    author: dbAnn.author,
    type: dbAnn.type as unknown as AnnouncementType,
    audience: dbAnn.audience || [],
    publishDate: dbAnn.publish_date,
    expiryDate: dbAnn.expiry_date
});

type StatusHistoryEmbed = Tables<'status_history'> & {
    updated_by?: UserRowWithEmbeds | null;
};

type RequestResponderEmbed = {
    user_id?: number;
    user?: UserRowWithEmbeds | null;
    /** The element a responder was tasked with, and its callsign at the tasking. */
    element_id?: string | null;
    crew_callsign?: string | null;
};

/** The responders that came with an element, or undefined when none did, so a row without one is unchanged. */
const toResponderElements = (rows: RequestResponderEmbed[] | null | undefined): HydratedServiceRequest['responderElements'] => {
    const out = (rows ?? [])
        .filter((rr) => typeof rr.element_id === 'string' && typeof (rr.user?.id ?? rr.user_id) === 'number')
        .map((rr) => ({ userId: (rr.user?.id ?? rr.user_id) as number, elementId: rr.element_id as string, callsign: rr.crew_callsign ?? null }));
    return out.length > 0 ? out : undefined;
};

type ServiceRequestRowWithEmbeds = NullToUndefined<Tables<'service_requests'>> & {
    statusHistory?: StatusHistoryEmbed[] | null;
    status_history?: StatusHistoryEmbed[] | null;
    request_responders?: RequestResponderEmbed[] | null;
    client?: UserRowWithEmbeds | null;
};

export const toServiceRequest = (dbReq: ServiceRequestRowWithEmbeds): HydratedServiceRequest => {
    // Handle both aliased 'statusHistory' and raw 'status_history'
    const rawHistory = dbReq.statusHistory || dbReq.status_history || [];

    const mappedHistory = rawHistory.map((h) => ({
        status: h.status as unknown as ServiceRequestStatus,
        updatedAt: h.updated_at,
        updatedBy: h.updated_by ? toMiniUser(h.updated_by) : undefined,
        note: h.note,
        // The client's thread may show this row. Absent on a clone behind 003 ⇒ false (hide, never leak).
        clientVisible: h.client_visible === true,
    })).sort((a, b) => new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime());

    let leadResponder: User | undefined;
    if (dbReq.lead_responder_id && dbReq.request_responders) {
        const leadEntry = dbReq.request_responders.find((rr) => (rr.user?.id || rr.user_id) === dbReq.lead_responder_id);
        if (leadEntry && leadEntry.user) {
            leadResponder = toMiniUser(leadEntry.user);
        }
    }

    return {
        id: dbReq.id,
        clientId: dbReq.client_id,
        unregisteredClientRsiHandle: dbReq.unregistered_client_rsi_handle,
        serviceType: dbReq.service_type,
        location: dbReq.location,
        description: dbReq.description,
        status: dbReq.status as unknown as ServiceRequestStatus,
        urgency: dbReq.urgency as unknown as UrgencyLevel,
        threatLevel: dbReq.threat_level as unknown as ThreatLevel,
        leadResponderId: dbReq.lead_responder_id,
        createdAt: dbReq.created_at,
        updatedAt: dbReq.updated_at,
        uecEarned: dbReq.uec_earned,
        medigelConsumed: dbReq.medigel_consumed,
        clientRating: dbReq.client_rating,
        clientFeedback: dbReq.client_feedback,
        rated: dbReq.rated as boolean,
        partyInfo: dbReq.party_info,
        secondaryClientHandles: dbReq.secondary_client_handles,

        // The door, the queued facet, the stand-down reason, the operation link and the four
        // stamps. Every one is `?? null`: a row read on a clone behind the migration (or a
        // fixture without them) reads as "not set", never as undefined keys that JSON drops
        // and the client then cannot tell from null.
        door: (dbReq.door ?? null) as RequestDoor | null,
        queuedReason: (dbReq.queued_reason ?? null) as QueuedReason | null,
        stoodDownReason: dbReq.stood_down_reason ?? null,
        operationId: dbReq.operation_id ?? null,
        triagedAt: dbReq.triaged_at ?? null,
        acceptedAt: dbReq.accepted_at ?? null,
        closedAt: dbReq.closed_at ?? null,
        ratingDismissedAt: dbReq.rating_dismissed_at ?? null,

        // Hydrated Fields
        client: dbReq.client ? toMiniUser(dbReq.client) : undefined,
        assignedMemberIds: dbReq.request_responders?.map((rr) => (rr.user?.id || rr.user_id) as number) || [],
        assignedMembers: dbReq.request_responders?.map((rr) => rr.user ? toMiniUser(rr.user) : null).filter(Boolean) as User[] || [],
        responderElements: toResponderElements(dbReq.request_responders),
        leadResponder: leadResponder,

        // The history, once.
        statusHistory: mappedHistory,
    };
};

/**
 * A request as search's hit and the recents' row draw it (lib/db/search/kinds/request.ts), read through REQUEST_SEARCH_SELECT
 * (lib/db.ts); the matched columns, the status and the two stamps, the client's handle and who crews it. Every field is one
 * the window's projection (projectRequestForViewer) sends every reader of the row unchanged.
 */
export type RequestSearchRow = Pick<HydratedServiceRequest,
    'id' | 'clientId' | 'unregisteredClientRsiHandle' | 'serviceType' | 'location' | 'description' | 'status' | 'createdAt' | 'updatedAt' | 'assignedMemberIds'
> & { client?: { rsiHandle?: string } };

type RequestSearchRowRaw = Pick<NullToUndefined<Tables<'service_requests'>>,
    'id' | 'client_id' | 'unregistered_client_rsi_handle' | 'service_type' | 'location' | 'description' | 'status' | 'created_at' | 'updated_at'
> & {
    client?: { rsi_handle?: string | null } | null;
    request_responders?: Array<{ user_id?: number | null }> | null;
};

export const toRequestSearchRow = (row: RequestSearchRowRaw): RequestSearchRow => ({
    id: row.id,
    clientId: row.client_id,
    unregisteredClientRsiHandle: row.unregistered_client_rsi_handle,
    serviceType: row.service_type,
    location: row.location,
    description: row.description,
    status: row.status as unknown as ServiceRequestStatus,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    assignedMemberIds: (row.request_responders ?? []).map((rr) => rr.user_id).filter((id): id is number => typeof id === 'number'),
    // The handle alone: toMiniUser would add a name, a face and the clock's join date nobody reads here.
    client: row.client ? { rsiHandle: row.client.rsi_handle ?? undefined } : undefined,
});

// Sub-resource rows attached to an operation by getFullOperationDetails. Several
// columns are stored as plain text / json in Postgres but carry domain literal
// unions here, and the FK-joined user/unit/location relations the body reads are
// not on the flat Row — both are reflected below.
type OperationParticipantEmbed = Omit<Tables<'operation_participants'>, 'attendance_status' | 'rsvp_status' | 'live_status'> & {
    attendance_status?: string | null;
    rsvp_status?: string | null;
    live_status?: HydratedOperation['participants'][number]['liveStatus'] | null;
    user?: UserRowWithEmbeds | null;
};

type OperationLogEmbed = Tables<'operation_log_entries'> & {
    author?: UserRowWithEmbeds | null;
};

type OperationLocationEmbed = Omit<Tables<'operation_locations'>, 'location_id'> & {
    is_primary?: boolean | null;
    location?: HydratedOperation['location'] | null;
};

type OperationRowWithEmbeds = NullToUndefined<Omit<Tables<'operations'>, 'status' | 'type' | 'payout_mode' | 'comms_plan'>> & {
    status: OperationStatus;
    type: OperationType;
    payout_mode?: string | null;
    comms_plan?: CommsPlanEntry[] | null;
    // Not real columns on the operations Row — read defensively by the body
    // (always undefined unless a query aliases them in).
    discord_event_id?: string | null;
    template_id?: number | null;
    limiting_markers?: Array<{ marker?: string | null }> | null;
    owner?: UserRowWithEmbeds | null;
    unit?: MemberUnitRow | null;
    location?: HydratedOperation['location'];
    location_text?: string | null;
    operation_locations?: OperationLocationEmbed[] | null;
    allied_orgs?: OperationAlliedOrgRow[] | null;
    phases?: OperationPhaseRow[] | null;
    schedule_entries?: OperationScheduleEntryRow[] | null;
    tasks?: OperationTaskRow[] | null;
    command_nodes?: OperationCommandNodeRow[] | null;
    board_elements?: OperationBoardElementRow[] | null;
    logistics?: Tables<'operation_logistics'>[] | null;
    aar_entries?: OperationAAREntryRow[] | null;
    participants?: OperationParticipantEmbed[] | null;
    log?: OperationLogEmbed[] | null;
    ship_slots?: OperationShipSlotRow[] | null;
    /** The explicit embed of OPS_SELECT_BASE. Never the payload. */
    series?: OperationSeriesEmbed | null;
};

/** What OPS_SELECT_BASE embeds of an instance's series. */
export interface OperationSeriesEmbed {
    id: string;
    every_weeks: number;
    weekday: number;
    local_time: string;
    time_zone: string;
    occurrences: number;
    made: number;
    rev: number;
    next_make_at: string | null;
    stopped_at: string | null;
}

/** The fill has stopped when nothing is due, nobody stopped the series and it has more to make (its creator left or lost the permission). */
export const toOperationSeries = (row: OperationSeriesEmbed): OperationSeriesFacts => ({
    id: row.id,
    everyWeeks: row.every_weeks as OperationSeriesFacts['everyWeeks'],
    weekday: row.weekday,
    localTime: String(row.local_time).slice(0, 5),
    timeZone: row.time_zone,
    occurrences: row.occurrences,
    stopped: !!row.stopped_at,
    rev: row.rev,
    made: row.made,
    fillStopped: !row.stopped_at && !row.next_make_at && row.made < row.occurrences,
});

export const toHydratedOperation = (dbOp: OperationRowWithEmbeds): HydratedOperation => ({
    id: dbOp.id,
    name: dbOp.name,
    ownerId: dbOp.owner_id as number,
    // The host org (the projection holds the manage bypass to it).
    organizationId: dbOp.organization_id,
    status: dbOp.status,
    type: dbOp.type,
    description: dbOp.description as string,
    tracksUec: dbOp.tracks_uec as boolean,
    totalUec: dbOp.total_uec as number,
    totalCosts: dbOp.total_costs ?? 0,
    payoutMode: (dbOp.payout_mode as 'equal' | 'weighted' | 'custom') || 'equal',
    settleReadyAt: dbOp.settle_ready_at ?? null,
    settledAt: dbOp.settled_at ?? null,
    settledBy: dbOp.settled_by ?? null,
    createdAt: dbOp.created_at,
    updatedAt: dbOp.updated_at,
    activeStartTime: dbOp.active_start_time,
    activeEndTime: dbOp.active_end_time,
    closedSpans: closedSpansWire(dbOp.closed_spans),
    scheduledStart: dbOp.scheduled_start || undefined,
    scheduledEnd: dbOp.scheduled_end || undefined,
    isSpecial: dbOp.is_special as boolean,
    joinCode: dbOp.join_code,
    clearanceLevel: dbOp.clearance_level || 0,
    isTraining: dbOp.is_training || false,
    maxParticipants: dbOp.max_participants,
    unitId: dbOp.unit_id,
    discordEventId: dbOp.discord_event_id || undefined,
    discordAnnouncementChannelId: dbOp.discord_announcement_channel_id || undefined,
    discordStartNotice: !!dbOp.discord_start_notice,
    discordAnnouncementMessageId: dbOp.discord_announcement_message_id || undefined,
    // Template-of-origin link. NULL when no template was used or the op
    // pre-dates the template_id column migration.
    templateId: dbOp.template_id ?? undefined,
    limitingMarkers: (dbOp.limiting_markers || []).map((m) => m.marker).filter(Boolean) as unknown as HydratedOperation['limitingMarkers'],
    owner: toMiniUser(dbOp.owner) || unknownUser,
    // An operation's unit is its id and name on every read, the list's and the detail's (lib/db/ops.ts OP_LIST_UNIT_COLS).
    unit: dbOp.unit ? toMemberUnit(dbOp.unit) : undefined,
    location: dbOp.location,
    // operation_locations join: secondary locations attached to the op. The
    // primary still travels through `location` (fed by operations.location_id)
    // — read sites that just need "where is this happening" stay unchanged.
    additionalLocations: (dbOp.operation_locations || [])
        .filter((row) => row && !row.is_primary && row.location)
        .map((row) => row.location) as HydratedOperation['additionalLocations'],
    // Free-text platform-location strings (preferred over the joined org-table
    // rows above for new ops; legacy ops have null/empty here).
    locationText: dbOp.location_text || undefined,
    additionalLocationTexts: Array.isArray(dbOp.additional_location_texts) && dbOp.additional_location_texts.length > 0
        ? dbOp.additional_location_texts
        : undefined,
    // A series instance (none of it on any other operation).
    ...(dbOp.series ? { series: toOperationSeries(dbOp.series) } : {}),
    ...(typeof dbOp.series_seq === 'number' ? { seriesSeq: dbOp.series_seq } : {}),
    ...(dbOp.series_detached_at ? { seriesDetachedAt: dbOp.series_detached_at } : {}),
    // Joint operations fields
    isJoint: dbOp.is_joint || false,
    situation: dbOp.situation || undefined,
    roe: dbOp.roe || undefined,
    commanderNotes: dbOp.commander_notes || undefined,
    commsPlan: dbOp.comms_plan || [],
    liveStatus: (dbOp.live_status as HydratedOperation['liveStatus']) || undefined,
    debriefLocksAt: dbOp.debrief_locks_at ?? null,
    aarSummary: dbOp.aar_summary || undefined,
    aarLessonsLearned: dbOp.aar_lessons_learned || undefined,
    aarSubmittedAt: dbOp.aar_submitted_at || undefined,
    aarSubmittedBy: dbOp.aar_submitted_by || undefined,
    aarAiGeneratedAt: dbOp.aar_ai_generated_at || undefined,
    // Sub-resources (populated by getFullOperationDetails)
    alliedOrgs: (dbOp.allied_orgs || []).map(toOperationAlliedOrg) as HydratedOperation['alliedOrgs'],
    phases: (dbOp.phases || []).map(toOperationPhase) as HydratedOperation['phases'],
    scheduleEntries: (dbOp.schedule_entries || []).map(toOperationScheduleEntry) as HydratedOperation['scheduleEntries'],
    tasks: (dbOp.tasks || []).map(toOperationTask) as HydratedOperation['tasks'],
    commandNodes: (dbOp.command_nodes || []).map(toOperationCommandNode) as HydratedOperation['commandNodes'],
    shipSlots: (dbOp.ship_slots || []).map(toOperationShipSlot) as HydratedOperation['shipSlots'],
    boardElements: (dbOp.board_elements || []).map(toOperationBoardElement) as HydratedOperation['boardElements'],
    logistics: (dbOp.logistics || []).map(toOperationLogisticsItem) as HydratedOperation['logistics'],
    aarEntries: (dbOp.aar_entries || []).map(toAAREntry) as HydratedOperation['aarEntries'],
    participants: (dbOp.participants || []).map((p) => ({
        userId: p.user_id,
        timeJoined: p.joined_at,
        timeLeft: null,
        isReady: p.is_ready,
        roleRequested: p.role_requested,
        shipUtilized: p.ship_utilized,
        attendanceStatus: p.attendance_status,
        rsvpStatus: p.rsvp_status || undefined,
        shipId: p.ship_id || undefined,
        userShipId: p.user_ship_id || undefined,
        liveStatus: p.live_status || undefined,
        payoutSharePercent: p.payout_share_percent != null ? Number(p.payout_share_percent) : undefined,
        payoutPaidAt: p.payout_paid_at || undefined,
        payoutPaidBy: p.payout_paid_by || undefined,
        user: toMiniUser(p.user) || unknownUser
    })) as unknown as HydratedOperation['participants'],
    log: (dbOp.log || []).map((l) => ({
        id: l.id,
        operationId: l.operation_id,
        entryType: l.entry_type,
        logEntry: l.log_entry,
        authorId: l.author_id,
        createdAt: l.created_at,
        uecAmount: l.uec_amount,
        costCategory: l.cost_category || undefined,
        costDescription: l.cost_description || undefined,
        ...(l.section ? { section: l.section as OperationOrderSection } : {}),
        author: toMiniUser(l.author) || unknownUser
    })).sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()) as HydratedOperation['log']
});

/** A partner asked to an operation. Our own staff's name for it is the one drawn. */
type OperationAlliedOrgRow = Tables<'operation_federated_orgs'> & { partner?: { label: string } | null };

export const toOperationAlliedOrg = (row: OperationAlliedOrgRow) => ({
    id: row.id,
    operationId: row.operation_id,
    organizationId: row.peer_id,
    accepted: row.accepted,
    invitedAt: row.invited_at,
    acceptedAt: row.accepted_at || undefined,
    profile: row.partner ? { organizationId: row.peer_id, displayName: row.partner.label, memberCountDisplay: 0, focusAreas: [], recruitmentStatus: 'Closed', isListed: false } : undefined,
});

type OperationPhaseRow = Tables<'operation_phases'>;

export const toOperationPhase = (row: OperationPhaseRow) => ({
    id: row.id,
    operationId: row.operation_id,
    name: row.name,
    description: row.description || undefined,
    phaseType: row.phase_type || 'sequential',
    sortOrder: row.sort_order || 0,
    status: row.status || 'Pending',
    color: row.color || undefined,
    createdAt: row.created_at,
});

type OperationScheduleEntryRow = Tables<'operation_schedule_entries'>;

export const toOperationScheduleEntry = (row: OperationScheduleEntryRow) => ({
    id: row.id,
    operationId: row.operation_id,
    label: row.label,
    scheduledTime: row.scheduled_time,
    phaseId: row.phase_id || undefined,
    notes: row.notes || undefined,
    status: row.status || undefined,
    sortOrder: row.sort_order || 0,
    createdAt: row.created_at,
});

type OperationTaskRow = Tables<'operation_tasks'> & {
    assigned_user?: UserRowWithEmbeds | null;
    /** The unit's id and name (lib/db/ops.ts OP_LIST_UNIT_COLS). */
    assigned_unit?: MemberUnitRow | null;
};

export const toOperationTask = (row: OperationTaskRow) => ({
    id: row.id,
    operationId: row.operation_id,
    title: row.title,
    description: row.description || undefined,
    taskType: row.task_type || 'primary',
    assignedUnitId: row.assigned_unit_id || undefined,
    assignedUserId: row.assigned_user_id || undefined,
    assignedUser: row.assigned_user ? toMiniUser(row.assigned_user) : undefined,
    assignedUnit: row.assigned_unit ? toMemberUnit(row.assigned_unit) : undefined,
    phaseId: row.phase_id || undefined,
    status: row.status || 'Pending',
    priority: row.priority || 'Normal',
    sortOrder: row.sort_order || 0,
    createdAt: row.created_at,
});

type OperationCommandNodeRow = Tables<'operation_command_nodes'> & {
    assigned_user?: UserRowWithEmbeds | null;
    /** The unit's id and name (lib/db/ops.ts OP_LIST_UNIT_COLS). */
    assigned_unit?: MemberUnitRow | null;
};

export const toOperationCommandNode = (row: OperationCommandNodeRow) => ({
    id: row.id,
    operationId: row.operation_id,
    parentId: row.parent_id || undefined,
    label: row.label,
    nodeType: row.node_type || 'position',
    assignedUserId: row.assigned_user_id || undefined,
    assignedUnitId: row.assigned_unit_id || undefined,
    assignedUser: row.assigned_user ? toMiniUser(row.assigned_user) : undefined,
    assignedUnit: row.assigned_unit ? toMemberUnit(row.assigned_unit) : undefined,
    fleetGroupId: row.fleet_group_id || undefined,
    posX: row.pos_x || 0,
    posY: row.pos_y || 0,
    color: row.color || undefined,
    icon: row.icon || undefined,
    sortOrder: row.sort_order || 0,
    liveStatus: row.live_status || undefined,
    createdAt: row.created_at,
});

// Ship slots + seat assignments. Hand-written row types — the tables are new, so
// `Tables<'operation_ship_slots'>` isn't in the generated database.types until the
// next gen:types run; the service-role client is untyped so queries work.
interface OperationSlotAssignmentRow {
    id: number;
    operation_id: string;
    slot_id: number;
    user_id: number;
    status: string;
    user_ship_id: number | null;
    assigned_by: number | null;
    created_at: string;
    updated_at?: string | null;
    applicant?: UserRowWithEmbeds | null;
}

interface OperationShipSlotRow {
    id: number;
    operation_id: string;
    parent_slot_id: number | null;
    ship_id: number | null;
    label: string;
    seat_role: string | null;
    capacity: number;
    sort_order: number;
    notes: string | null;
    created_at: string;
    updated_at?: string | null;
    /** Read by the detail read for the hull; never sent to the client as is. */
    fleet_booking_id?: string | null;
    live_status?: string | null;
    /** The rework (021): an Ask-first seat. */
    ask_first?: boolean | null;
    /** The certificate the seat asks for, embedded on the seat reads. */
    required_certification?: { id: number; name: string } | null;
    ship?: { id: number; name: string; image_url: string | null } | null;
    assignments?: OperationSlotAssignmentRow[];
}

export const toOperationSlotAssignment = (row: OperationSlotAssignmentRow) => ({
    id: row.id,
    operationId: row.operation_id,
    slotId: row.slot_id,
    userId: row.user_id,
    status: (row.status === 'applied' ? 'applied' : 'assigned') as 'applied' | 'assigned',
    userShipId: row.user_ship_id || undefined,
    assignedBy: row.assigned_by || undefined,
    applicant: row.applicant ? toMiniUser(row.applicant) : undefined,
    createdAt: row.created_at,
});

export const toOperationShipSlot = (row: OperationShipSlotRow) => ({
    id: row.id,
    operationId: row.operation_id,
    parentSlotId: row.parent_slot_id || undefined,
    shipId: row.ship_id || undefined,
    ship: row.ship ? { id: row.ship.id, name: row.ship.name, imageUrl: row.ship.image_url || undefined } : undefined,
    label: row.label,
    seatRole: row.seat_role || undefined,
    capacity: row.capacity ?? 1,
    sortOrder: row.sort_order || 0,
    notes: row.notes || undefined,
    assignments: (row.assignments || []).map(toOperationSlotAssignment),
    createdAt: row.created_at,
    ...(row.live_status ? { liveStatus: row.live_status as OperationLiveStatus } : {}),
    askFirst: row.ask_first === true,
    ...(row.required_certification ? { requiredCertification: { id: row.required_certification.id, name: row.required_certification.name } } : {}),
});

type OperationBoardElementRow = Tables<'operation_board_elements'>;

export const toOperationBoardElement = (row: OperationBoardElementRow) => ({
    id: row.id,
    operationId: row.operation_id,
    elementType: row.element_type || 'unit',
    label: row.label || undefined,
    posX: row.pos_x || 0,
    posY: row.pos_y || 0,
    width: row.width || undefined,
    height: row.height || undefined,
    rotation: row.rotation || 0,
    color: row.color || undefined,
    data: row.data || {},
    layer: row.layer || 0,
    sortOrder: row.sort_order || 0,
    createdAt: row.created_at,
});

export const toOperationLogisticsItem = (row: Tables<'operation_logistics'>) => ({
    id: row.id,
    operationId: row.operation_id,
    itemName: row.item_name,
    quantityNeeded: row.quantity_needed || 1,
    quantityFulfilled: row.quantity_fulfilled || 0,
    fulfilledByOrgId: row.fulfilled_by_org_id || undefined,
    fulfilledByUserId: row.fulfilled_by_user_id || undefined,
    category: row.category || 'general',
    status: row.status || 'Needed',
    notes: row.notes || undefined,
    createdAt: row.created_at,
});

type OperationAAREntryRow = Tables<'operation_aar_entries'> & {
    author?: UserRowWithEmbeds | null;
    assignee?: UserRowWithEmbeds | null;
};

export const toAAREntry = (row: OperationAAREntryRow) => ({
    id: row.id,
    operationId: row.operation_id,
    authorId: row.author_id,
    author: row.author ? toMiniUser(row.author) : undefined,
    category: row.category || 'observation',
    content: row.content,
    upvotes: row.upvotes || 0,
    createdAt: row.created_at,
    // An action item lands on a person, and is marked done by someone.
    ...(row.assignee_id ? { assigneeId: row.assignee_id } : {}),
    ...(row.assignee ? { assignee: toMiniUser(row.assignee) } : {}),
    ...(row.done_by ? { doneBy: row.done_by } : {}),
    ...(row.done_at ? { doneAt: row.done_at } : {}),
});

type WarrantRowWithEmbeds = NullToUndefined<Tables<'warrants'>> & {
    issuedBy?: UserRowWithEmbeds | null;
    claimedBy?: UserRowWithEmbeds | null;
    feed?: { label?: string } | null;
};

export const toHydratedWarrant = (dbWarrant: WarrantRowWithEmbeds): HydratedWarrant => ({
    id: dbWarrant.id,
    targetRsiHandle: dbWarrant.target_rsi_handle,
    reason: dbWarrant.reason,
    action: dbWarrant.action as unknown as WarrantAction,
    uecReward: dbWarrant.uec_reward,
    status: dbWarrant.status as unknown as WarrantStatus,
    issuedBy: dbWarrant.issued_by,
    claimedBy: dbWarrant.claimed_by,
    sourceFeedId: dbWarrant.source_feed_id,
    externalId: dbWarrant.external_id,
    notes: dbWarrant.notes,
    issuedAt: dbWarrant.created_at,
    updatedAt: dbWarrant.updated_at,
    issuedByUser: toMiniUser(dbWarrant.issuedBy) || unknownUser,
    claimedByUser: dbWarrant.claimedBy ? toMiniUser(dbWarrant.claimedBy) : undefined,
    sourceFeedLabel: dbWarrant.feed?.label
});

type IntelReportRowWithEmbeds = NullToUndefined<Tables<'intel_reports'>> & {
    createdBy?: UserRowWithEmbeds | null;
    feed?: { label?: string } | null;
    intel_report_limiting_markers?: Array<{ marker?: string | null }> | null;
};

export const toHydratedIntelReport = (dbReport: IntelReportRowWithEmbeds): HydratedIntelligenceReport => ({
    id: dbReport.id,
    targetId: dbReport.target_id,
    subjectType: dbReport.subject_type as unknown as IntelSubjectType,
    threatLevel: dbReport.threat_level as unknown as IntelThreatLevel,
    tags: dbReport.tags || [],
    summary: dbReport.summary,
    evidenceUrls: dbReport.evidence_urls || [],
    createdBy: dbReport.createdBy ? toMiniUser(dbReport.createdBy) : undefined,
    externalAuthor: dbReport.external_author,
    affiliatedOrg: dbReport.affiliated_org,
    sourceFeedLabel: dbReport.feed?.label,
    createdAt: dbReport.created_at,
    classificationLevel: dbReport.classification_level || 0,
    limitingMarkers: (dbReport.intel_report_limiting_markers || []).map((m) => m.marker).filter(Boolean) as unknown as HydratedIntelligenceReport['limitingMarkers']
});

type IntelBulletinV15Row = Omit<Tables<'intel_bulletins'>, 'subject_id' | 'subject_kind' | 'subject_handle' | 'filed_at' | 'renewals'
    | 'renewals_unsighted' | 'last_renewed_at' | 'last_renewed_by' | 'indefinite_flagged_at' | 'source_feed_id'>;
type IntelBulletinRowWithEmbeds = IntelBulletinV15Row & {
    createdBy?: UserRowWithEmbeds | null;
    intel_bulletin_limiting_markers?: Array<{ marker?: string | null }> | null;
};

export const toIntelBulletin = (dbBulletin: IntelBulletinRowWithEmbeds): IntelBulletin => ({
    id: dbBulletin.id,
    organizationId: dbBulletin.organization_id,
    title: dbBulletin.title,
    body: dbBulletin.body,
    threatLevel: dbBulletin.threat_level as unknown as IntelBulletin['threatLevel'],
    location: dbBulletin.location || null,
    durationMinutes: dbBulletin.duration_minutes as IntelBulletin['durationMinutes'],
    expiresAt: dbBulletin.expires_at,
    classificationLevel: dbBulletin.classification_level || 0,
    limitingMarkers: (dbBulletin.intel_bulletin_limiting_markers || []).map((m) => m.marker).filter(Boolean) as unknown as IntelBulletin['limitingMarkers'],
    createdById: dbBulletin.created_by_id as number,
    createdByUser: dbBulletin.createdBy ? toMiniUser(dbBulletin.createdBy) : undefined,
    createdAt: dbBulletin.created_at,
    sharedWithAllies: dbBulletin.shared_with_allies || false,
    sourceOrganizationId: dbBulletin.source_organization_id || null,
    sourceBulletinId: dbBulletin.source_bulletin_id || null,
    sourceOrganizationName: dbBulletin.source_organization_name || null,
});

type HRApplicationRowWithEmbeds = NullToUndefined<Tables<'hr_applications'>> & {
    assignedRecruiter?: UserRowWithEmbeds | null;
    interviews?: HRInterviewRowWithEmbeds[] | null;
};

export const toHydratedApplication = (dbApp: HRApplicationRowWithEmbeds): HydratedHRApplication => ({
    id: dbApp.id,
    applicantName: dbApp.applicant_name,
    applicantDiscordId: dbApp.applicant_discord_id,
    rsiHandle: dbApp.rsi_handle,
    status: dbApp.status as unknown as ApplicationStatus,
    referralSource: dbApp.referral_source,
    notes: dbApp.notes,
    assignedRecruiterId: dbApp.assigned_recruiter_id,
    assignedRecruiter: dbApp.assignedRecruiter ? toMiniUser(dbApp.assignedRecruiter) : undefined,
    linkedUserId: dbApp.linked_user_id,
    createdAt: dbApp.created_at,
    // LWW key for Phase 4 realtime patches (undefined when the select omits it).
    updatedAt: dbApp.updated_at,
    // The card's outcome (028), only where the select read it (the staff list does; the self list does not).
    ...('outcome' in dbApp ? { outcome: dbApp.outcome ?? null } : {}),
    // The case's kind (028), only where the select read it (the staff list does; the self list does not).
    ...('kind' in dbApp ? { kind: dbApp.kind ?? null } : {}),
    // Provide empty array if interviews not joined (optimization)
    interviews: (dbApp.interviews || []).map((i) => toHydratedInterview(i)),
    vettingData: dbApp.vetting_data,
    logs: []
});

type HRInterviewTemplateRowWithEmbeds = NullToUndefined<Tables<'hr_interview_templates'>> & {
    questions?: NullToUndefined<Tables<'hr_interview_questions'>>[] | null;
};

export const toHRInterviewTemplate = (dbTpl: HRInterviewTemplateRowWithEmbeds): HRInterviewTemplate => ({
    id: dbTpl.id,
    name: dbTpl.name,
    description: dbTpl.description as string,
    updatedAt: dbTpl.updated_at,
    questions: (dbTpl.questions || []).map((q) => ({
        id: q.id,
        templateId: q.template_id as number,
        questionText: q.question_text,
        orderIndex: q.order_index
    }))
});

type JobPostingRowWithEmbeds = NullToUndefined<Tables<'hr_job_postings'>> & {
    position?: NullToUndefined<Tables<'personnel_positions'>> | null;
};

export const toJobPosting = (dbJob: JobPostingRowWithEmbeds): JobPosting => ({
    id: dbJob.id,
    title: dbJob.title,
    department: dbJob.department,
    description: dbJob.description,
    requirements: dbJob.requirements,
    status: dbJob.status as unknown as JobPostingStatus,
    createdAt: dbJob.created_at,
    updatedAt: dbJob.updated_at,
    // The vacancy's own facts (028). A row read before the paste reads as an open vacancy with none set.
    mode: dbJob.mode === 'nomination' ? 'nomination' : 'open',
    seats: dbJob.seats ?? null,
    closesAt: dbJob.closes_at ?? null,
    commitment: dbJob.commitment ?? null,
    readerLabel: dbJob.reader_label ?? null,
    positionId: dbJob.position_id,
    position: dbJob.position ? toPersonnelPosition(dbJob.position) : undefined
});

type HRInterviewResponseEmbed = Pick<Tables<'hr_interview_responses'>, 'question_id' | 'response_body' | 'score'>;

type HRInterviewRowWithEmbeds = NullToUndefined<Tables<'hr_interviews'>> & {
    template?: HRInterviewTemplateRowWithEmbeds | null;
    interviewer?: UserRowWithEmbeds | null;
    panel?: Array<{ user?: UserRowWithEmbeds | null }> | null;
    responses?: HRInterviewResponseEmbed[] | null;
};

export const toHydratedInterview = (dbInt: HRInterviewRowWithEmbeds | null | undefined): HydratedHRInterview => {
    if (!dbInt || typeof dbInt !== 'object') return {
        id: '0',
        applicationId: '0',
        templateId: 0,
        template: { id: 0, name: 'Unknown', description: '', questions: [] },
        interviewerId: 0,
        interviewer: unknownUser,
        panelMembers: [],
        scheduledAt: new Date().toISOString(),
        status: 'Scheduled',
        responses: []
    };

    // Hydrate panel members from the junction table join
    // PostgREST returns: panel: [{ user: { id, name, ... } }, ...]
    const panelMembers = (dbInt.panel || [])
        .map((p) => p.user ? toMiniUser(p.user) : null)
        .filter(Boolean) as User[];

    return {
        id: dbInt.id,
        applicationId: dbInt.application_id as string,
        templateId: dbInt.template_id as number,
        // Robust handling if template not joined
        template: dbInt.template ? toHRInterviewTemplate(dbInt.template) : { id: 0, name: 'Unknown', description: '', questions: [] },
        interviewerId: dbInt.interviewer_id as number,
        interviewer: toMiniUser(dbInt.interviewer) || unknownUser,
        panelMembers,
        scheduledAt: dbInt.scheduled_at as string,
        completedAt: dbInt.completed_at,
        overallNotes: dbInt.overall_notes,
        finalScore: dbInt.final_score,
        status: dbInt.status as string,
        isRecommended: dbInt.is_recommended,
        updatedAt: dbInt.updated_at,
        responses: (dbInt.responses || []).map((r) => ({
            questionId: r.question_id as number,
            responseBody: r.response_body as string,
            score: r.score as number
        }))
    };
};

type TransferRequestRowWithEmbeds = NullToUndefined<Tables<'hr_transfer_requests'>> & {
    user?: UserRowWithEmbeds | null;
    targetUnit?: UnitRowWithEmbeds | null;
};

export const toTransferRequest = (dbTr: TransferRequestRowWithEmbeds): TransferRequest => ({
    id: dbTr.id,
    userId: dbTr.user_id as number,
    currentUnitId: dbTr.current_unit_id,
    targetUnitId: dbTr.target_unit_id as number,
    reason: dbTr.reason,
    status: dbTr.status as unknown as TransferRequestStatus,
    adminNotes: dbTr.admin_notes,
    createdAt: dbTr.created_at,
    updatedAt: dbTr.updated_at as string,
    user: dbTr.user ? toMiniUser(dbTr.user) : undefined,
    targetUnit: dbTr.targetUnit ? toUnit(dbTr.targetUnit) : undefined
});

/** A tree row as lib/db/wiki.ts WIKI_TREE_COLS reads it (no body, no slug, no people). */
export interface WikiTreeRow {
    id: string;
    parent_page_id: string | null;
    title: string;
    template: string | null;
    doctrine_status: string | null;
    summary: string | null;
    excerpt: string | null;
    classification_level: number | null;
    sort_order: number | null;
    menu_structure_locked: boolean | null;
    updated_at: string;
    stale_count: number | null;
    wiki_page_limiting_markers?: Array<{ marker?: { id: number; name: string; code: string } | null }> | null;
}

/** The detail read's row (WIKI_DETAIL_COLS): the tree's columns and the page's own. */
export interface WikiDetailRow extends WikiTreeRow {
    content: unknown;
    cover_image_url: string | null;
    facts: unknown;
    reading_minutes: number | null;
    checked_at: string | null;
    checked_by_id: number | null;
    word_count: number | null;
    helped_count: number | null;
    /** The house rule's three fields (046). Absent on an older read: not shown in Help. */
    show_in_help?: boolean | null;
    help_screen?: string | null;
    help_answers?: string[] | null;
    created_by_id: number | null;
    updated_by_id: number | null;
    created_at: string;
}

const wikiLevelOf = (v: unknown): number => Math.max(0, Math.floor(Number(v) || 0));

/** A tree row (lib/db/wiki.ts getWikiPages). Field by field: the slug and the body never ride. */
export const toWikiTreePage = (row: WikiTreeRow): WikiPage => ({
    id: row.id,
    parentPageId: row.parent_page_id || null,
    title: row.title,
    template: isWikiTemplate(row.template) ? row.template : 'plain',
    doctrineStatus: isWikiDoctrineStatus(row.doctrine_status) ? row.doctrine_status : null,
    summary: row.summary ?? null,
    excerpt: row.excerpt ?? '',
    classificationLevel: wikiLevelOf(row.classification_level),
    sortOrder: row.sort_order || 0,
    limitingMarkers: (row.wiki_page_limiting_markers || [])
        .map((m) => m?.marker)
        .filter((m): m is { id: number; name: string; code: string } => !!m && typeof m.id === 'number')
        .map((m) => ({ id: m.id, name: m.name, code: m.code })),
    menuStructureLocked: row.menu_structure_locked || undefined,
    updatedAt: row.updated_at,
    flagged: (row.stale_count ?? 0) > 0,
});

/** The infobox's pairs as stored (034 holds the array to 12; the save rebuilds each pair): strings only, else dropped. */
const wikiFactsOf = (raw: unknown): WikiFact[] => (Array.isArray(raw) ? raw : [])
    .filter((f): f is { label: string; value: string } => !!f && typeof f === 'object' && typeof (f as { label?: unknown }).label === 'string' && typeof (f as { value?: unknown }).value === 'string')
    .slice(0, 12)
    .map((f) => ({ label: f.label, value: f.value }));

/** The tree row without its order: a page's order is the tree's alone (the reader's place among the siblings they see). */
const withoutOrder = (p: WikiPage): Omit<WikiPage, 'sortOrder'> => {
    const out: Partial<WikiPage> = { ...p };
    delete out.sortOrder;
    return out as Omit<WikiPage, 'sortOrder'>;
};

/** The page as one reader may read it (lib/db/wiki.ts getWikiPageDetail; the body already projected). */
export const toWikiPageDetail = (row: WikiDetailRow, extra: {
    content: unknown; contributorIds: number[]; contributorCount: number; myMarks: { helped: boolean; stale: boolean };
}): WikiPageDetail => ({
    ...withoutOrder(toWikiTreePage(row)),
    content: extra.content,
    coverImageUrl: row.cover_image_url ?? null,
    facts: wikiFactsOf(row.facts),
    readingMinutes: row.reading_minutes ?? null,
    showInHelp: row.show_in_help === true,
    helpScreen: row.help_screen ?? null,
    helpAnswers: Array.isArray(row.help_answers) ? row.help_answers : [],
    checkedAt: row.checked_at ?? null,
    checkedById: row.checked_by_id ?? null,
    wordCount: row.word_count ?? 0,
    createdAt: row.created_at,
    startedById: row.created_by_id ?? null,
    lastEditorId: row.updated_by_id ?? null,
    contributorIds: extra.contributorIds,
    contributorCount: extra.contributorCount,
    helpedCount: row.helped_count ?? 0,
    staleCount: row.stale_count ?? 0,
    myMarks: extra.myMarks,
});

type ReputationHistoryRowWithEmbeds = Tables<'reputation_history'> & {
    adminUser?: UserRowWithEmbeds | null;
};

export const toReputationHistoryEntry = (dbEntry: ReputationHistoryRowWithEmbeds): HydratedReputationHistoryEntry => ({
    id: dbEntry.id,
    userId: dbEntry.user_id as number,
    adminUserId: dbEntry.admin_user_id,
    adminUser: toMiniUser(dbEntry.adminUser) || unknownUser,
    changeDate: dbEntry.change_date,
    oldReputation: dbEntry.old_reputation,
    newReputation: dbEntry.new_reputation,
    reason: dbEntry.reason
});

export const toServiceTypeConfig = (dbType: NullToUndefined<Tables<'service_types'>>): ServiceTypeConfig => ({
    id: dbType.id,
    name: dbType.name,
    icon: dbType.icon as string,
    color: dbType.color as string,
    description: dbType.description,
    isActive: dbType.is_active as boolean,
    discordChannelId: dbType.discord_channel_id || undefined,
});

// --- Duty (Foundation 03) ---

/** The duty_shifts columns the wire row is built from (DUTY_SHIFT_SELECT in lib/db/duty.ts, less organization_id). */
type DutyShiftRowForWire = Pick<
    Tables<'duty_shifts'>,
    'id' | 'user_id' | 'capability' | 'started_at' | 'ends_at' | 'topped_up_at' | 'ended_at' | 'ended_reason' | 'cleared_by'
>;

/**
 * Row → wire, WITHOUT `state` / `presence`: those are computed by lib/db/duty.ts from the
 * clock, the tasked set and the heartbeat bucket, and the heartbeat itself never rides.
 */
export const toDutyShift = (row: DutyShiftRowForWire): Omit<DutyShiftWire, 'state' | 'presence'> => ({
    id: row.id,
    userId: row.user_id,
    capability: row.capability,
    startedAt: row.started_at,
    endsAt: row.ends_at,
    toppedUpAt: row.topped_up_at,
    endedAt: row.ended_at,
    endedReason: (row.ended_reason as DutyEndedReason | null) ?? null,
    clearedBy: row.cleared_by,
});

// --- Fleet Manager Mappers ---

type PlatformShipRow = Tables<'platform_ships'> & {
    length?: number | string | null;
    beam?: number | string | null;
    height?: number | string | null;
    msrp?: number | string | null;
};

export const toPlatformShip = (db: PlatformShipRow): PlatformShip => ({
    id: db.id,
    externalUuid: db.external_uuid || undefined,
    externalApiId: db.external_api_id || undefined,
    name: db.name,
    manufacturer: db.manufacturer,
    manufacturerCode: db.manufacturer_code || undefined,
    role: db.role || undefined,
    career: db.career || undefined,
    size: db.size || undefined,
    crewMin: db.crew_min || 1,
    crewMax: db.crew_max || 1,
    cargoCapacity: db.cargo_capacity || 0,
    length: db.length ? parseFloat(String(db.length)) : undefined,
    beam: db.beam ? parseFloat(String(db.beam)) : undefined,
    height: db.height ? parseFloat(String(db.height)) : undefined,
    mass: db.mass || undefined,
    scmSpeed: db.scm_speed || undefined,
    maxSpeed: db.max_speed || undefined,
    health: db.health || undefined,
    shieldHp: db.shield_hp || undefined,
    imageUrl: db.image_url || undefined,
    wikiUrl: db.wiki_url || undefined,
    pledgeUrl: db.pledge_url || undefined,
    msrp: db.msrp ? parseFloat(String(db.msrp)) : undefined,
    description: db.description || undefined,
    productionStatus: db.production_status || undefined
});

type UserShipRowWithEmbeds = Tables<'user_ships'> & {
    user?: UserRowWithEmbeds | null;
    ship?: PlatformShipRow | null;
    __assignment_id?: number;
};

export const toUserShip = (db: UserShipRowWithEmbeds): UserShip => ({
    id: db.id,
    userId: db.user_id,
    user: db.user ? toMiniUser(db.user) : undefined,
    shipId: db.ship_id,
    ship: db.ship ? toPlatformShip(db.ship) : undefined,
    customName: db.custom_name || undefined,
    loadoutNotes: db.loadout_notes || undefined,
    status: db.status as unknown as ShipStatus || ShipStatus.Active,
    isPrimary: db.is_primary || false,
    createdAt: db.created_at as string,
    // LWW key for Phase 4 realtime patches.
    updatedAt: db.updated_at,
    // Populated by getFleetGroups when hydrating from the junction join.
    assignmentId: db.__assignment_id,
});

type FleetGroupRowWithEmbeds = Tables<'fleet_groups'> & {
    commander?: UserRowWithEmbeds | null;
};

export const toFleetGroup = (db: FleetGroupRowWithEmbeds): FleetGroup => ({
    id: db.id,
    name: db.name,
    type: db.type as FleetGroupType || FleetGroupType.Custom,
    parentId: db.parent_id || undefined,
    commanderId: db.commander_id || undefined,
    commander: db.commander ? toMiniUser(db.commander) : undefined,
    description: db.description || undefined,
    icon: db.icon || undefined,
    sortOrder: db.sort_order || 0,
    // LWW key for Phase 4 realtime patches.
    updatedAt: db.updated_at,
    // Both default to [] so consumers never have to null-check. getFleetGroups
    // overwrites assignedShips with the hydrated junction-row data; children
    // stays empty here (the chart walks the flat list via parentId rather than
    // a nested .children tree).
    children: [],
    assignedShips: []
});

// ============================================================================
// MARKETPLACE MAPPERS
// ============================================================================

export const toMarketplaceCategory = (db: Pick<Tables<'marketplace_categories'>, 'id' | 'slug' | 'name' | 'parent_id' | 'listing_kind' | 'icon' | 'sort_order' | 'active'>): MarketplaceCategory => ({
    id: db.id,
    slug: db.slug,
    name: db.name,
    parentId: db.parent_id || null,
    listingKind: (db.listing_kind as MarketplaceCategory['listingKind']) || 'item',
    icon: db.icon || null,
    sortOrder: db.sort_order || 0,
    active: db.active !== false,
});

// One non-cash barter leg. Listing- and contract-side rows are structurally
// identical for the mapped fields, so one mapper + one row type serves both.
type MarketplaceConsiderationRowWithEmbeds =
    Pick<Tables<'marketplace_listing_considerations'>, 'id' | 'component_type' | 'label' | 'qm_catalog_id' | 'commodity_id' | 'quantity' | 'notes' | 'sort_order'> & {
        qm_catalog?: { id: number; name: string } | null;
        commodity?: { id: number; name: string } | null;
    };

export const toMarketplaceConsideration = (db: MarketplaceConsiderationRowWithEmbeds): MarketplaceConsideration => ({
    id: db.id,
    componentType: db.component_type as MarketplaceConsideration['componentType'],
    label: db.label,
    qmCatalogId: db.qm_catalog_id ?? null,
    commodityId: db.commodity_id ?? null,
    quantity: db.quantity,
    notes: db.notes ?? null,
    sortOrder: db.sort_order || 0,
    // Prefer the resolved platform-catalog name (from whichever embed is present).
    catalogName: db.qm_catalog?.name ?? db.commodity?.name ?? null,
});

// The seller is rebuilt field by field below, so a column added to the embed by mistake still
// does not ride.
type MarketplaceListingSellerEmbed = {
    id: number;
    name: string;
    avatar_url: string;
    rsi_handle: string;
};

type MarketplaceListingRowWithEmbeds = Tables<'marketplace_listings'> & {
    seller?: MarketplaceListingSellerEmbed | null;
    organization?: { id: string; slug: string } | null;
    category?: Pick<Tables<'marketplace_categories'>, 'id' | 'slug' | 'name' | 'icon' | 'listing_kind'> | null;
    considerations?: MarketplaceConsiderationRowWithEmbeds[] | null;
};

export const toMarketplaceListing = (db: MarketplaceListingRowWithEmbeds): MarketplaceListing => ({
    id: db.id,
    organizationId: db.organization_id,
    sellerId: db.seller_id,
    seller: db.seller ? {
        id: db.seller.id,
        name: db.seller.name,
        avatarUrl: db.seller.avatar_url,
        rsiHandle: db.seller.rsi_handle,
    } : undefined,
    organization: db.organization ? { id: db.organization.id, slug: db.organization.slug } : undefined,
    kind: db.kind as ListingKind,
    listingType: db.listing_type as ListingType,
    categoryId: db.category_id ?? null,
    category: db.category ? {
        id: db.category.id,
        slug: db.category.slug,
        name: db.category.name,
        icon: db.category.icon,
        listingKind: db.category.listing_kind as MarketplaceCategory['listingKind'],
    } : undefined,
    title: db.title,
    description: db.description ?? null,
    quantity: db.quantity ?? null,
    quantityClaimed: db.quantity_claimed || 0,
    priceUec: db.price_uec ?? null,
    priceType: (db.price_type as PriceType) || 'fixed',
    location: db.location ?? null,
    tags: db.tags || [],
    visibility: (db.visibility as ListingVisibility) || 'internal',
    status: (db.status as ListingStatus) || 'active',
    expiresAt: db.expires_at ?? null,
    warehouseStockId: db.warehouse_stock_id ?? null,
    createdAt: db.created_at,
    updatedAt: db.updated_at,
    considerations: db.considerations
        ? [...db.considerations].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)).map(toMarketplaceConsideration)
        : undefined,
});

type MarketplaceContractPartyEmbed = {
    id: number;
    name: string;
    avatar_url: string;
    rsi_handle: string;
};

type MarketplaceContractRowWithEmbeds = Tables<'marketplace_contracts'> & {
    seller?: MarketplaceContractPartyEmbed | null;
    buyer?: MarketplaceContractPartyEmbed | null;
    considerations?: MarketplaceConsiderationRowWithEmbeds[] | null;
};

export const toMarketplaceContract = (db: MarketplaceContractRowWithEmbeds): MarketplaceContract => ({
    id: db.id,
    listingId: db.listing_id ?? null,
    sellerId: db.seller_id,
    sellerOrgId: db.seller_org_id,
    buyerId: db.buyer_id,
    buyerOrgId: db.buyer_org_id,
    proposedById: db.proposed_by_id ?? null,
    kind: db.kind as ListingKind,
    title: db.title,
    quantity: db.quantity ?? null,
    agreedPriceUec: db.agreed_price_uec ?? null,
    termsNote: db.terms_note ?? null,
    status: db.status as ContractStatus,
    proposedAt: db.proposed_at,
    acceptedAt: db.accepted_at ?? null,
    deliveredAt: db.delivered_at ?? null,
    completedAt: db.completed_at ?? null,
    cancelledAt: db.cancelled_at ?? null,
    cancelReason: db.cancel_reason ?? null,
    warehouseStockId: db.warehouse_stock_id ?? null,
    createdAt: db.created_at,
    updatedAt: db.updated_at,
    seller: db.seller ? {
        id: db.seller.id,
        name: db.seller.name,
        avatarUrl: db.seller.avatar_url,
        rsiHandle: db.seller.rsi_handle,
    } : undefined,
    buyer: db.buyer ? {
        id: db.buyer.id,
        name: db.buyer.name,
        avatarUrl: db.buyer.avatar_url,
        rsiHandle: db.buyer.rsi_handle,
    } : undefined,
    considerations: db.considerations
        ? [...db.considerations].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)).map(toMarketplaceConsideration)
        : undefined,
});

export const toMarketplaceRating = (
    db: Pick<Tables<'marketplace_ratings'>, 'id' | 'contract_id' | 'rater_id' | 'ratee_id' | 'rater_role' | 'stars' | 'feedback' | 'created_at'>,
): MarketplaceRating => ({
    id: db.id,
    contractId: db.contract_id,
    raterId: db.rater_id,
    rateeId: db.ratee_id,
    raterRole: db.rater_role as MarketplaceRating['raterRole'],
    stars: db.stars as MarketplaceRating['stars'],
    feedback: db.feedback ?? null,
    createdAt: db.created_at,
});

// ---------------------------------------------------------------------------
// Finances — treasury accounts + ledger entries
// ---------------------------------------------------------------------------

type LedgerCounterpartyEmbed = {
    id: number;
    name?: string | null;
    avatar_url?: string | null;
    rsi_handle?: string | null;
};

const toLedgerCounterparty = (db: LedgerCounterpartyEmbed | null | undefined): LedgerCounterparty | undefined => (
    db ? {
        id: db.id,
        name: db.name || 'Unknown',
        avatarUrl: db.avatar_url || 'https://cdn.discordapp.com/embed/avatars/0.png',
        rsiHandle: db.rsi_handle || '',
    } : undefined
);

/** The columns toTreasuryAccount reads (lib/db/finances.ts ACCOUNT_COLS); 041's drift stamps are the drift check's, not the account's. */
type TreasuryAccountMapperRow = Pick<Tables<'treasury_accounts'>,
    'id' | 'organization_id' | 'name' | 'type' | 'description' | 'game_handle' | 'balance_cached' | 'is_active' | 'created_at' | 'updated_at'>;

export const toTreasuryAccount = (db: TreasuryAccountMapperRow): TreasuryAccount => ({
    id: db.id,
    organizationId: db.organization_id,
    name: db.name,
    type: (db.type as TreasuryAccountType) || 'general',
    description: db.description ?? null,
    gameHandle: db.game_handle ?? null,
    balanceCached: Number(db.balance_cached ?? 0),
    isActive: db.is_active !== false,
    createdAt: db.created_at,
    updatedAt: db.updated_at,
});

/** The columns toTreasuryStatement reads (lib/db/financeStatements.ts STATEMENT_COLS): every column but the org. */
type TreasuryStatementMapperRow = Omit<Tables<'treasury_statements'>, 'organization_id'>;

/** A statement row on the wire (041). Its account figures as read under the locks; a malformed element is dropped. */
export const toTreasuryStatement = (db: TreasuryStatementMapperRow): TreasuryStatement => ({
    id: db.id,
    requestId: db.request_id,
    gameHandle: db.game_handle,
    accounts: (Array.isArray(db.accounts) ? db.accounts : []).flatMap((a) => {
        const o = a && typeof a === 'object' && !Array.isArray(a) ? a as Record<string, unknown> : null;
        const id = Number(o?.id);
        const balance = Number(o?.balance);
        return Number.isSafeInteger(id) && Number.isSafeInteger(balance) ? [{ id, balance }] : [];
    }),
    entryCount: Number(db.entry_count),
    ledgerTotal: Number(db.ledger_total),
    typedTotal: Number(db.typed_total),
    difference: Number(db.difference),
    reason: isStatementReason(db.reason) ? db.reason : null,
    correctionAccountId: db.correction_account_id === null ? null : Number(db.correction_account_id),
    correctionEntryId: db.correction_entry_id ?? null,
    filedBy: db.filed_by ?? null,
    filedAt: db.filed_at,
    closedAt: db.closed_at ?? null,
    closedBy: db.closed_by ?? null,
    closeNote: db.close_note ?? null,
});

// ---------------------------------------------------------------------------
// Academy (LMS) — base row mappers. Nested collections (modules/lessons/
// outcomes/instructors) start empty and are assembled by lib/db/academy.ts.
// ---------------------------------------------------------------------------
type AcademyUserRefEmbed = { id: number; name: string | null; avatar_url: string | null; rsi_handle: string | null } | null;

export const toAcademyUserRef = (db: AcademyUserRefEmbed): AcademyUserRef | null =>
    db ? { id: db.id, name: db.name ?? '', avatarUrl: db.avatar_url ?? '', rsiHandle: db.rsi_handle ?? '' } : null;

type AcademyCourseV15Row = Omit<Tables<'academy_courses'>, 'unit_id' | 'min_rank_id'>;
type AcademySessionV15Row = Omit<Tables<'academy_sessions'>, 'reminded_at' | 'nudged_at'>;
type AcademyOutcomeResultV15Row = Omit<Tables<'academy_outcome_results'>, 'note'>;
type AcademyEnrollmentV15Row = Omit<Tables<'academy_enrollments'>, 'rsvp' | 'rsvp_at' | 'attendance' | 'present_minutes'
    | 'attendance_by' | 'attendance_at' | 'awarded_at' | 'awarded_by'>;

export const toAcademyLesson = (db: Tables<'academy_lessons'>): AcademyLesson => ({
    id: db.id,
    moduleId: db.module_id,
    title: db.title,
    content: db.content ?? null,
    videoUrl: db.video_url ?? null,
    sortOrder: db.sort_order,
    estimatedMinutes: db.estimated_minutes ?? null,
});

export const toAcademyModule = (db: Tables<'academy_modules'>): AcademyModule => ({
    id: db.id,
    courseId: db.course_id,
    title: db.title,
    description: db.description ?? null,
    sortOrder: db.sort_order,
    lessons: [],
});

export const toAcademyOutcome = (db: Tables<'academy_outcomes'>): AcademyOutcome => ({
    id: db.id,
    courseId: db.course_id,
    title: db.title,
    description: db.description ?? null,
    sortOrder: db.sort_order,
    required: db.required !== false,
});

export const toAcademyCourse = (db: AcademyCourseV15Row): AcademyCourse => ({
    id: db.id,
    organizationId: db.organization_id,
    title: db.title,
    description: db.description ?? null,
    icon: db.icon ?? null,
    imageUrl: db.image_url ?? null,
    status: db.status as AcademyCourseStatus,
    access: db.access as AcademyCourseAccess,
    delivery: (db.delivery as AcademyCourseDelivery) || 'cohort',
    certificationId: db.certification_id ?? null,
    certification: null,
    createdBy: db.created_by,
    approvedBy: db.approved_by ?? null,
    publishedAt: db.published_at ?? null,
    sortOrder: db.sort_order,
    createdAt: db.created_at,
    updatedAt: db.updated_at,
    instructors: [],
    modules: [],
    outcomes: [],
});

export const toAcademySession = (db: AcademySessionV15Row): AcademySession => ({
    id: db.id,
    organizationId: db.organization_id,
    courseId: db.course_id,
    courseTitle: null,
    title: db.title,
    status: db.status as AcademySessionStatus,
    startsAt: db.starts_at ?? null,
    endsAt: db.ends_at ?? null,
    location: db.location ?? null,
    capacity: db.capacity ?? null,
    enrollmentOpen: db.enrollment_open !== false,
    isImplicit: db.is_implicit === true,
    createdBy: db.created_by,
    createdAt: db.created_at,
    updatedAt: db.updated_at,
    instructors: [],
    enrollmentCount: 0,
});

export const toAcademyLessonProgress = (db: Tables<'academy_lesson_progress'>): AcademyLessonProgress => ({
    id: db.id,
    enrollmentId: db.enrollment_id,
    lessonId: db.lesson_id,
    completedBy: db.completed_by,
    completedAt: db.completed_at,
});

export const toAcademyOutcomeResult = (db: AcademyOutcomeResultV15Row): AcademyOutcomeResult => ({
    id: db.id,
    enrollmentId: db.enrollment_id,
    outcomeId: db.outcome_id,
    verdict: db.verdict as AcademyOutcomeVerdict,
    assessedBy: db.assessed_by,
    assessedAt: db.assessed_at,
});

/** A verdict with what it was based on (033's note), for the enrolment's own readers. */
export const toAcademyOutcomeResultNoted = (db: Tables<'academy_outcome_results'>): AcademyOutcomeResult => ({
    ...toAcademyOutcomeResult(db),
    note: db.note ?? null,
});

/**
 * This run's answer and attendance beside an enrolment (033), for the run's readers only. `attendance_by` is not sent:
 * who marked it is the run's own business.
 */
export const toAcademyRunFacts = (
    db: Pick<Tables<'academy_enrollments'>, 'rsvp' | 'rsvp_at' | 'attendance' | 'present_minutes' | 'attendance_at'>,
): Pick<AcademyEnrollment, 'rsvp' | 'rsvpAt' | 'attendance' | 'presentMinutes' | 'attendanceAt'> => ({
    rsvp: (db.rsvp ?? null) as AcademyEnrollment['rsvp'],
    rsvpAt: db.rsvp_at ?? null,
    attendance: (db.attendance ?? null) as AcademyEnrollment['attendance'],
    presentMinutes: db.present_minutes ?? null,
    attendanceAt: db.attendance_at ?? null,
});

// Narrower than the full row on purpose: REVIEW_COLS omits organization_id (the
// query is already org-scoped, and the id is of no use to a client).
export const toAcademyCourseReview = (
    db: Pick<Tables<'academy_course_reviews'>, 'id' | 'course_id' | 'decision' | 'note' | 'reviewed_by' | 'created_at'>,
): AcademyCourseReview => ({
    id: db.id,
    courseId: db.course_id,
    decision: db.decision as 'approved' | 'rejected',
    note: db.note ?? null,
    reviewedBy: db.reviewed_by,
    reviewer: null, // hydrated by the caller via fetchUserRefs
    createdAt: db.created_at,
});

export const toAcademyEnrollmentRequest = (
    db: Pick<Tables<'academy_enrollment_requests'>, 'id' | 'organization_id' | 'session_id' | 'student_id' | 'status' | 'message' | 'decided_by' | 'decision_reason' | 'decided_at' | 'created_at'>,
): AcademyEnrollmentRequest => ({
    id: db.id,
    organizationId: db.organization_id,
    sessionId: db.session_id,
    studentId: db.student_id,
    student: null,       // hydrated by the caller via fetchUserRefs
    status: db.status as AcademyRequestStatus,
    message: db.message ?? null,
    decidedBy: db.decided_by ?? null,
    decidedByName: null, // hydrated by the caller
    decisionReason: db.decision_reason ?? null,
    decidedAt: db.decided_at ?? null,
    createdAt: db.created_at,
});

export const toAcademyEnrollment = (db: AcademyEnrollmentV15Row): AcademyEnrollment => ({
    id: db.id,
    organizationId: db.organization_id,
    sessionId: db.session_id,
    studentId: db.student_id,
    student: null,
    source: db.source as AcademyEnrollmentSource,
    status: db.status as AcademyEnrollmentStatus,
    assignedBy: db.assigned_by ?? null,
    recommendedBy: db.recommended_by ?? null,
    recommendedAt: db.recommended_at ?? null,
    certifiedBy: db.certified_by ?? null,
    completedAt: db.completed_at ?? null,
    enrolledAt: db.enrolled_at,
    lessonProgress: [],
    outcomeResults: [],
});

// ---------------------------------------------------------------------------
// Quartermaster — catalog, locations, inventory, issuances
// ---------------------------------------------------------------------------

type QmUserRefEmbed = {
    id: number;
    name?: string | null;
    avatar_url?: string | null;
    rsi_handle?: string | null;
};

const toQmUserRef = (db: QmUserRefEmbed | null | undefined): QmUserRef | undefined => (
    db ? {
        id: db.id,
        name: db.name || 'Unknown',
        avatarUrl: db.avatar_url || 'https://cdn.discordapp.com/embed/avatars/0.png',
        rsiHandle: db.rsi_handle || '',
    } : undefined
);

export const toQmCatalogItem = (db: Pick<Tables<'quartermaster_catalog'>, 'id' | 'organization_id' | 'slug' | 'name' | 'category' | 'subcategory' | 'attributes' | 'source' | 'thumbnail_url' | 'wiki_url' | 'size_label' | 'company_name' | 'quality' | 'is_vehicle_item' | 'game_version' | 'color' | 'created_at' | 'updated_at'>): QmCatalogItem => ({
    id: db.id,
    organizationId: db.organization_id ?? null,
    slug: db.slug,
    name: db.name,
    category: db.category as QmCatalogCategory,
    subcategory: db.subcategory ?? null,
    attributes: (db.attributes as QmCatalogItem['attributes']) || {},
    source: (db.source as QmCatalogSource) || 'custom',
    thumbnailUrl: db.thumbnail_url ?? null,
    wikiUrl: db.wiki_url ?? null,
    sizeLabel: db.size_label ?? null,
    companyName: db.company_name ?? null,
    quality: typeof db.quality === 'number' ? db.quality : null,
    isVehicleItem: !!db.is_vehicle_item,
    gameVersion: db.game_version ?? null,
    color: db.color ?? null,
    createdAt: db.created_at,
    updatedAt: db.updated_at,
});

export const toQmPlatformItem = (db: Pick<Tables<'quartermaster_catalog'>, 'id' | 'slug' | 'name' | 'category' | 'subcategory' | 'attributes' | 'thumbnail_url' | 'wiki_url' | 'external_uuid' | 'external_id' | 'is_vehicle_item' | 'is_commodity' | 'is_harvestable' | 'screenshot_url' | 'store_url' | 'company_name' | 'vehicle_name' | 'quality' | 'size_label' | 'color' | 'color2' | 'game_version' | 'platform_category_id' | 'last_synced_at' | 'created_at' | 'updated_at'>): QmPlatformItem => ({
    id: db.id,
    organizationId: null,
    slug: db.slug,
    name: db.name,
    category: db.category as QmCatalogCategory,
    subcategory: db.subcategory ?? null,
    attributes: (db.attributes as QmPlatformItem['attributes']) || {},
    source: 'platform',
    thumbnailUrl: db.thumbnail_url ?? null,
    wikiUrl: db.wiki_url ?? null,
    externalUuid: db.external_uuid ?? null,
    externalId: db.external_id ?? null,
    isVehicleItem: !!db.is_vehicle_item,
    isCommodity: !!db.is_commodity,
    isHarvestable: !!db.is_harvestable,
    screenshotUrl: db.screenshot_url ?? null,
    storeUrl: db.store_url ?? null,
    companyName: db.company_name ?? null,
    vehicleName: db.vehicle_name ?? null,
    quality: typeof db.quality === 'number' ? db.quality : null,
    sizeLabel: db.size_label ?? null,
    color: db.color ?? null,
    color2: db.color2 ?? null,
    gameVersion: db.game_version ?? null,
    platformCategoryId: db.platform_category_id ?? null,
    lastSyncedAt: db.last_synced_at ?? null,
    createdAt: db.created_at,
    updatedAt: db.updated_at,
});

export const toQmPlatformCategory = (db: Pick<Tables<'quartermaster_platform_categories'>, 'id' | 'uex_category_id' | 'uex_category_name' | 'uex_section' | 'display_name' | 'sort_order' | 'is_hidden' | 'created_at' | 'updated_at'>): QmPlatformCategory => ({
    id: db.id,
    uexCategoryId: db.uex_category_id,
    uexCategoryName: db.uex_category_name,
    uexSection: db.uex_section ?? null,
    displayName: db.display_name,
    sortOrder: db.sort_order || 0,
    isHidden: !!db.is_hidden,
    createdAt: db.created_at,
    updatedAt: db.updated_at,
});

export const toWarehousePlatformCommodity = (db: Tables<'warehouse_platform_commodities'>): WarehousePlatformCommodity => {
    const b = (v: boolean | null | undefined): boolean | null => (v === null || v === undefined ? null : !!v);
    const n = (v: number | null | undefined): number | null => (typeof v === 'number' ? v : v === null || v === undefined ? null : Number(v));
    return {
        id: db.id,
        externalId: db.external_id,
        externalUuid: db.external_uuid ?? null,
        slug: db.slug,
        name: db.name,
        code: db.code ?? null,
        kind: db.kind ?? null,
        weightScu: n(db.weight_scu),
        priceBuy: n(db.price_buy),
        priceSell: n(db.price_sell),
        isAvailable: b(db.is_available),
        isAvailableLive: b(db.is_available_live),
        isVisible: b(db.is_visible),
        isExtractable: b(db.is_extractable),
        isMineral: b(db.is_mineral),
        isRaw: b(db.is_raw),
        isPure: b(db.is_pure),
        isRefined: b(db.is_refined),
        isRefinable: b(db.is_refinable),
        isHarvestable: b(db.is_harvestable),
        isBuyable: b(db.is_buyable),
        isSellable: b(db.is_sellable),
        isTemporary: b(db.is_temporary),
        isIllegal: b(db.is_illegal),
        isVolatileQt: b(db.is_volatile_qt),
        isVolatileTime: b(db.is_volatile_time),
        isInert: b(db.is_inert),
        isExplosive: b(db.is_explosive),
        isBuggy: b(db.is_buggy),
        isFuel: b(db.is_fuel),
        wikiUrl: db.wiki_url ?? null,
        platformCategoryId: db.platform_category_id ?? null,
        uexDateAdded: typeof db.uex_date_added === 'number' ? db.uex_date_added : null,
        uexDateModified: typeof db.uex_date_modified === 'number' ? db.uex_date_modified : null,
        lastSyncedAt: db.last_synced_at ?? null,
        createdAt: db.created_at,
        updatedAt: db.updated_at,
    };
};

export const toWarehousePlatformCategory = (db: Tables<'warehouse_platform_categories'>): WarehousePlatformCategory => ({
    id: db.id,
    slug: db.slug,
    uexKind: db.uex_kind,
    displayName: db.display_name,
    sortOrder: db.sort_order || 0,
    isHidden: !!db.is_hidden,
    createdAt: db.created_at,
    updatedAt: db.updated_at,
});

export const toPlatformLocation = (db: Tables<'platform_locations'>): PlatformLocation => {
    const b = (v: boolean | null | undefined): boolean | null => (v === null || v === undefined ? null : !!v);
    return {
        id: db.id,
        kind: db.kind as PlatformLocationKind,
        externalId: db.external_id,
        parentId: db.parent_id ?? null,
        starSystemId: db.star_system_id ?? null,
        name: db.name,
        nickname: db.nickname ?? null,
        code: db.code ?? null,
        path: db.path ?? null,
        isAvailableLive: b(db.is_available_live),
        isVisible: b(db.is_visible),
        isLandable: b(db.is_landable),
        isArmistice: b(db.is_armistice),
        isDecommissioned: b(db.is_decommissioned),
        isInternal: !!db.is_internal,
        isHidden: !!db.is_hidden,
        padTypes: db.pad_types ?? null,
        amenities: (db.amenities && typeof db.amenities === 'object' ? db.amenities : {}) as PlatformLocationAmenities,
        factionName: db.faction_name ?? null,
        jurisdictionName: db.jurisdiction_name ?? null,
        wikiUrl: db.wiki_url ?? null,
        uexDateAdded: typeof db.uex_date_added === 'number' ? db.uex_date_added : null,
        uexDateModified: typeof db.uex_date_modified === 'number' ? db.uex_date_modified : null,
        lastSyncedAt: db.last_synced_at ?? null,
        createdAt: db.created_at,
        updatedAt: db.updated_at,
    };
};

export const toQmLocation = (db: Pick<Tables<'quartermaster_locations'>, 'id' | 'organization_id' | 'name' | 'type' | 'parent_id' | 'description' | 'sort_order' | 'created_at' | 'updated_at'>): QmLocation => ({
    id: db.id,
    organizationId: db.organization_id,
    name: db.name,
    type: (db.type as QmLocationType) || 'custom',
    parentId: db.parent_id ?? null,
    description: db.description ?? null,
    sortOrder: db.sort_order || 0,
    createdAt: db.created_at,
    updatedAt: db.updated_at,
});

// Inventory rows arrive with computed quantity columns (server-side aggregate)
// plus the joined catalog/location relations the body reads.
export type QmInventoryRowWithEmbeds = Tables<'quartermaster_inventory'> & {
    quantity_on_hand?: number | null;
    quantity_on_issue?: number | null;
    catalog?: Pick<Tables<'quartermaster_catalog'>, 'id' | 'slug' | 'name' | 'category' | 'subcategory' | 'thumbnail_url' | 'size_label' | 'company_name' | 'is_vehicle_item' | 'quality' | 'attributes'> | null;
    location?: Pick<Tables<'quartermaster_locations'>, 'id' | 'name' | 'type'> | null;
};

export const toQmInventoryItem = (db: QmInventoryRowWithEmbeds): QmInventoryItem => ({
    id: db.id,
    organizationId: db.organization_id,
    catalogId: db.catalog_id ?? null,
    catalog: db.catalog ? {
        id: db.catalog.id,
        slug: db.catalog.slug,
        name: db.catalog.name,
        category: db.catalog.category as QmCatalogCategory,
        subcategory: db.catalog.subcategory,
        thumbnailUrl: db.catalog.thumbnail_url ?? null,
        sizeLabel: db.catalog.size_label ?? null,
        companyName: db.catalog.company_name ?? null,
        isVehicleItem: !!db.catalog.is_vehicle_item,
        quality: typeof db.catalog.quality === 'number' ? db.catalog.quality : null,
        attributes: (db.catalog.attributes as QmCatalogItem['attributes']) || {},
    } : undefined,
    customName: db.custom_name ?? null,
    locationId: db.location_id ?? null,
    location: db.location ? {
        id: db.location.id,
        name: db.location.name,
        type: db.location.type as QmLocationType,
    } : undefined,
    condition: (db.condition as QmCondition) || 'pristine',
    acquiredAt: db.acquired_at,
    notes: db.notes ?? null,
    isArchived: db.is_archived === true,
    quantityOnHand: Number(db.quantity_on_hand ?? 0),
    quantityOnIssue: Number(db.quantity_on_issue ?? 0),
    createdAt: db.created_at,
    updatedAt: db.updated_at,
});

/** One line of a unit's ask, its item named as an issuance's is. */
export type QmUnitAskLineRow = Pick<Tables<'qm_unit_ask_lines'>, 'ask_id' | 'inventory_id' | 'quantity_each'> & {
    inventory?: (Pick<Tables<'quartermaster_inventory'>, 'id' | 'custom_name'> & {
        catalog?: Pick<Tables<'quartermaster_catalog'>, 'name'> | null;
    }) | null;
};
export const toQmUnitAskLine = (db: QmUnitAskLineRow): QmUnitAskLine => ({
    inventoryId: Number(db.inventory_id),
    name: db.inventory?.catalog?.name ?? db.inventory?.custom_name ?? 'Item',
    quantityEach: Number(db.quantity_each),
});
/** A unit's ask, the fields every read of it carries. */
export type QmUnitAskRowWithEmbeds = Tables<'qm_unit_asks'> & {
    unit?: Pick<Tables<'units'>, 'id' | 'name'> | null;
    requested_by?: QmUserRefEmbed | null;
};
export const toQmUnitAskBase = (db: QmUnitAskRowWithEmbeds): QmUnitAskBase => ({
    id: db.id,
    unitId: Number(db.unit_id),
    unitName: db.unit?.name ?? null,
    reason: db.reason,
    operationId: db.operation_uuid ?? null,
    dueBackAt: db.due_back_at ?? null,
    createdAt: db.created_at,
});
export const toQmOwnUnitAsk = (db: QmUnitAskRowWithEmbeds, lines: readonly QmUnitAskLine[]): QmOwnUnitAsk => ({
    ...toQmUnitAskBase(db),
    status: db.status as QmUnitAskStatus,
    declineReason: db.decline_reason ?? null,
    decidedAt: db.decided_at ?? null,
    lines: [...lines],
});
export const toQmUnitAskRequester = (db: QmUnitAskRowWithEmbeds): QmUserRef | undefined => toQmUserRef(db.requested_by);

/** A supply ask with what names its line; a catalogue item at a place, or a stock line. */
type SupplyPlaceEmbed = Pick<Tables<'quartermaster_locations'>, 'id' | 'name'>;
export type LogisticsSupplyAskRowWithEmbeds = Pick<Tables<'logistics_supply_asks'>, 'id' | 'store' | 'qm_catalog_id' | 'location_id' | 'warehouse_stock_id' | 'quantity_wanted' | 'created_at'> & {
    catalog?: Pick<Tables<'quartermaster_catalog'>, 'id' | 'name'> | null;
    location?: SupplyPlaceEmbed | null;
    stock?: (Pick<Tables<'warehouse_stock'>, 'id'> & {
        catalog?: Pick<Tables<'warehouse_catalog'>, 'id' | 'name' | 'unit'> | null;
        location?: SupplyPlaceEmbed | null;
    }) | null;
};
/** Both stores' line in one shape. A row whose embed did not come back says "Item", never another row's name. */
const supplyLineOf = (db: LogisticsSupplyAskRowWithEmbeds) => {
    const kit = db.store === 'kit';
    const place = kit ? db.location : db.stock?.location;
    return {
        itemName: (kit ? db.catalog?.name : db.stock?.catalog?.name) ?? 'Item',
        placeId: kit ? (db.location_id ?? null) : (place?.id ?? null),
        placeName: place?.name ?? null,
        unit: kit ? null : (db.stock?.catalog?.unit ?? null),
    };
};
export const toLogisticsSupplyAsk = (
    db: LogisticsSupplyAskRowWithEmbeds,
    myOffer: LogisticsSupplyAsk['myOffer'],
): LogisticsSupplyAsk => ({
    id: db.id,
    store: db.store as LogisticsSupplyStore,
    catalogId: db.qm_catalog_id === null || db.qm_catalog_id === undefined ? null : Number(db.qm_catalog_id),
    stockId: db.warehouse_stock_id === null || db.warehouse_stock_id === undefined ? null : Number(db.warehouse_stock_id),
    ...supplyLineOf(db),
    quantityWanted: Number(db.quantity_wanted),
    createdAt: db.created_at,
    myOffer,
});
export type LogisticsSupplyOfferRowWithMember = Pick<Tables<'logistics_supply_offers'>, 'id' | 'ask_id' | 'member_id' | 'quantity' | 'created_at'> & {
    member?: QmUserRefEmbed | null;
};
export const toLogisticsSupplyOffer = (db: LogisticsSupplyOfferRowWithMember): LogisticsSupplyOffer => ({
    id: db.id,
    askId: db.ask_id,
    memberId: db.member_id ?? null,
    member: toQmUserRef(db.member),
    quantity: Number(db.quantity),
    createdAt: db.created_at,
});
export type LogisticsSupplyOwnOfferRow = Pick<Tables<'logistics_supply_offers'>, 'id' | 'ask_id' | 'quantity' | 'status' | 'decline_reason' | 'created_at' | 'updated_at'>;
export const toLogisticsSupplyOwnOffer = (db: LogisticsSupplyOwnOfferRow, ask: LogisticsSupplyAskRowWithEmbeds): LogisticsSupplyOwnOffer => {
    const { itemName, placeName, unit } = supplyLineOf(ask);
    return {
        id: db.id,
        askId: db.ask_id,
        itemName,
        placeName,
        unit,
        quantity: Number(db.quantity),
        status: db.status as LogisticsSupplyOfferStatus,
        declineReason: db.decline_reason ?? null,
        createdAt: db.created_at,
        updatedAt: db.updated_at,
    };
};

/** One withdrawal, for its load. An approval's figure stands over the ask (a part approval moves only what it approved). */
export type WithdrawalHaulRowEmbed = Pick<Tables<'warehouse_requests'>, 'id' | 'requested_quantity' | 'approved_quantity'> & {
    stock?: { catalog?: Pick<Tables<'warehouse_catalog'>, 'unit'> | null } | null;
};
export const toWithdrawalHaulLine = (db: WithdrawalHaulRowEmbed): { requestId: string; quantity: number; unit: string | null } => ({
    requestId: db.id,
    quantity: Number(db.approved_quantity ?? db.requested_quantity),
    unit: db.stock?.catalog?.unit ?? null,
});

export type QmIssuanceRowWithEmbeds = Tables<'quartermaster_issuances'> & {
    inventory?: (Pick<Tables<'quartermaster_inventory'>, 'id' | 'custom_name'> & {
        catalog?: Pick<Tables<'quartermaster_catalog'>, 'name' | 'category'> | null;
    }) | null;
    issued_to?: QmUserRefEmbed | null;
    requested_by?: QmUserRefEmbed | null;
    issued_by?: QmUserRefEmbed | null;
    closed_by?: QmUserRefEmbed | null;
};

export const toQmIssuance = (db: QmIssuanceRowWithEmbeds): QmIssuance => {
    const dueBack = db.due_back_at ?? null;
    const isOverdue = db.status === 'active' && dueBack !== null && new Date(dueBack).getTime() < Date.now();
    return {
        id: db.id,
        organizationId: db.organization_id,
        inventoryId: db.inventory_id,
        inventory: db.inventory ? {
            id: db.inventory.id,
            customName: db.inventory.custom_name ?? null,
            catalog: db.inventory.catalog ? {
                name: db.inventory.catalog.name,
                category: db.inventory.catalog.category as QmCatalogCategory,
            } : undefined,
        } : undefined,
        issuedToUserId: db.issued_to_user_id,
        issuedTo: toQmUserRef(db.issued_to),
        quantity: db.quantity,
        status: db.status as QmIssuanceStatus,
        requestedAt: db.requested_at ?? null,
        issuedAt: db.issued_at ?? null,
        dueBackAt: dueBack,
        returnedAt: db.returned_at ?? null,
        returnedQuantity: db.returned_quantity ?? null,
        outcome: (db.outcome as QmOutcome) ?? null,
        requestedByUserId: db.requested_by_user_id ?? null,
        requestedBy: toQmUserRef(db.requested_by),
        issuedByUserId: db.issued_by_user_id ?? null,
        issuedBy: toQmUserRef(db.issued_by),
        closedByUserId: db.closed_by_user_id ?? null,
        closedBy: toQmUserRef(db.closed_by),
        notes: db.notes ?? null,
        // The operation is the uuid column; the bigint operation_id is dead (dropped in 16.1).
        operationId: db.operation_uuid ?? null,
        declineReason: db.decline_reason ?? null,
        declinedAt: db.declined_at ?? null,
        wipedEraId: db.wiped_era_id ?? null,
        lastChasedAt: db.last_chased_at ?? null,
        chaseCount: Number(db.chase_count ?? 0),
        isOverdue,
        createdAt: db.created_at,
        updatedAt: db.updated_at,
    };
};

type LedgerEntryRowWithEmbeds = Tables<'treasury_ledger_entries'> & {
    counterparty?: LedgerCounterpartyEmbed | null;
    created_by?: LedgerCounterpartyEmbed | null;
    approved_by?: LedgerCounterpartyEmbed | null;
};

const ledgerEntryOf = (db: LedgerEntryRowWithEmbeds): LedgerEntry => ({
    id: db.id,
    organizationId: db.organization_id,
    accountId: db.account_id,
    entryType: db.entry_type as LedgerEntryType,
    amount: Number(db.amount),
    status: db.status as LedgerEntryStatus,
    memo: db.memo ?? null,
    counterpartyUserId: db.counterparty_user_id ?? null,
    counterparty: toLedgerCounterparty(db.counterparty),
    counterpartyText: db.counterparty_text ?? null,
    category: isLedgerCategory(db.category) ? db.category : null,
    source: isLedgerSource(db.source) ? db.source : null,
    sourceId: db.source_id ?? null,
    operationUuid: db.operation_uuid ?? null,
    relatedInventoryId: db.related_inventory_id ?? null,
    relatedEntryId: db.related_entry_id ?? null,
    transferGroupId: db.transfer_group_id ?? null,
    createdByUserId: db.created_by_user_id,
    createdBy: toLedgerCounterparty(db.created_by),
    approvedByUserId: db.approved_by_user_id ?? null,
    approvedBy: toLedgerCounterparty(db.approved_by),
    approvedAt: db.approved_at ?? null,
    notes: db.notes ?? null,
    createdAt: db.created_at,
    updatedAt: db.updated_at,
});

const REJECTED_MARK = '\n[rejected] ';

/**
 * A request its own member took back (finance:withdraw_entry), told by the row's facts and never by its text: rejected by
 * the member who made it, on their own hand-made request. The SQL's fixed line is dropped, and a reason such a member
 * once gave on the desk keeps its words under [withdrawn].
 */
const withdrawnNotes = (notes: string | null): string | null => {
    const at = notes?.lastIndexOf(REJECTED_MARK) ?? -1;
    if (!notes || at < 0) return notes;
    const own = notes.slice(0, at);
    const why = notes.slice(at + REJECTED_MARK.length);
    return why === MEMBER_WITHDRAWAL_NOTE ? own || null : `${own}\n[withdrawn] ${why}`;
};

export const toLedgerEntry = (db: LedgerEntryRowWithEmbeds): LedgerEntry => {
    const entry = ledgerEntryOf(db);
    const withdrawn = entry.status === 'rejected' && entry.approvedByUserId === entry.createdByUserId
        && isOwnMoneyRequest({ ...entry, source: db.source });
    if (!withdrawn) return entry;
    return { ...entry, withdrawnByMember: true, approvedByUserId: null, approvedBy: undefined, notes: withdrawnNotes(entry.notes) };
};

// ---------------------------------------------------------------------------
// Blueprint Manager
// ---------------------------------------------------------------------------
// Hand-written row types — the tables are new, so `Tables<'blueprints'>` isn't in
// the generated database.types until the next gen:types run; the service-role
// client is untyped so queries work. Same convention as the ship-slot rows above.
//
// NOTE the owner/party embeds are OPTIONAL on the row types and simply absent
// from the Client-facing queries, which never select owner_id at all. Keep it
// that way: the boundary is "the column was never fetched", not "the mapper
// dropped it".

interface BlueprintPartyEmbed {
    id: number;
    name: string;
    avatar_url: string;
    rsi_handle: string;
}

interface BlueprintRow {
    id: number;
    owner_id: number;
    qm_catalog_id: number | null;
    item_name: string;
    category: string | null;
    notes: string | null;
    offers_crafting: boolean;
    created_at: string;
    updated_at: string;
    owner?: BlueprintPartyEmbed | null;
}

interface BlueprintRequestRow {
    id: number;
    requester_id: number;
    crafter_id: number | null;
    blueprint_id: number | null;
    qm_catalog_id: number | null;
    item_name: string;
    quantity: number;
    materials_note: string | null;
    offer_price_uec: number | string | null;
    status: string;
    claimed_at: string | null;
    ready_at: string | null;
    delivered_at: string | null;
    completed_at: string | null;
    cancelled_at: string | null;
    cancel_reason: string | null;
    created_at: string;
    updated_at: string;
    requester?: BlueprintPartyEmbed | null;
    crafter?: BlueprintPartyEmbed | null;
}

const toBlueprintParty = (p: BlueprintPartyEmbed | null | undefined) => p ? {
    id: p.id,
    name: p.name,
    avatarUrl: p.avatar_url,
    rsiHandle: p.rsi_handle,
} : undefined;

export const toBlueprint = (row: BlueprintRow): Blueprint => ({
    id: row.id,
    ownerId: row.owner_id,
    qmCatalogId: row.qm_catalog_id ?? null,
    itemName: row.item_name,
    category: row.category ?? null,
    notes: row.notes ?? null,
    offersCrafting: row.offers_crafting === true,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    owner: toBlueprintParty(row.owner),
});

/**
 * The Client-facing projection. Takes ONLY the three item-identity columns, so a
 * row that somehow arrived carrying owner_id cannot leak it through this mapper.
 *
 * `flags` is computed by listCraftableItems from WHICH of its two reads a row came
 * back on, never from a column — neither read fetches owner_id (see the header of
 * lib/db/blueprints.ts). The defaults describe the no-viewer case (an internal
 * caller): every item requestable, none flagged as the caller's own.
 */
export const toCraftableItem = (
    row: { qm_catalog_id: number | null; item_name: string; category: string | null },
    flags: { requestable: boolean; offeredByYou: boolean } = { requestable: true, offeredByYou: false },
): CraftableItem => ({
    qmCatalogId: row.qm_catalog_id ?? null,
    itemName: row.item_name,
    category: row.category ?? null,
    requestable: flags.requestable,
    offeredByYou: flags.offeredByYou,
});

export const toBlueprintRequest = (row: BlueprintRequestRow): BlueprintRequest => ({
    id: row.id,
    requesterId: row.requester_id,
    crafterId: row.crafter_id ?? null,
    blueprintId: row.blueprint_id ?? null,
    qmCatalogId: row.qm_catalog_id ?? null,
    itemName: row.item_name,
    quantity: row.quantity ?? 1,
    materialsNote: row.materials_note ?? null,
    // bigint arrives as a string over PostgREST once it exceeds the JS-safe range.
    offerPriceUec: row.offer_price_uec == null ? null : Number(row.offer_price_uec),
    status: row.status as BlueprintRequestStatus,
    claimedAt: row.claimed_at ?? null,
    readyAt: row.ready_at ?? null,
    deliveredAt: row.delivered_at ?? null,
    completedAt: row.completed_at ?? null,
    cancelledAt: row.cancelled_at ?? null,
    cancelReason: row.cancel_reason ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    requester: toBlueprintParty(row.requester),
    crafter: toBlueprintParty(row.crafter),
});

// ── Org bans ────────────────────────────────────────────────────────────────
// discord_id is absent from BOTH mappers on purpose: it is the durable anchor
// the enforcement read keys on, never something a client renders. Keeping it out
// of the mapper means a later `select` widening cannot leak it by accident.

export const toBanAppeal = (row: Tables<'organization_ban_appeals'>): BanAppeal => ({
    id: row.id,
    banId: row.ban_id,
    statement: row.statement,
    status: row.status as BanAppealStatus,
    reviewedById: row.reviewed_by ?? null,
    reviewedAt: row.reviewed_at ?? null,
    reviewNote: row.review_note ?? null,
    createdAt: row.created_at,
});

// A ban carries no appeal. The appeal is a case, read through caseAccess (the core ban_appeals reads).
export const toOrgBan = (row: Omit<Tables<'organization_bans'>, 'discord_id' | 'organization_id'>): OrgBan => {
    return {
        id: row.id,
        userId: row.user_id ?? null,
        reason: row.reason,
        expiresAt: row.expires_at ?? null,
        bannedAt: row.banned_at,
        bannedById: row.banned_by ?? null,
        liftedAt: row.lifted_at ?? null,
        liftedById: row.lifted_by ?? null,
        liftReason: row.lift_reason ?? null,
    };
};

// ── Release notices ──────────────────────────────────────────────────
// The wire shape is ReleaseNotice and NOTHING else: the audience permission, the key, the
// priority and the org id are read by the reader (lib/db/releaseNotices.ts) to filter and order,
// and are absent from this mapper's input so a later select widening cannot put them on the wire.

type ReleaseNoticeRow = Pick<
    Tables<'release_notices'>,
    'id' | 'module' | 'title' | 'body' | 'link' | 'link_label' | 'action_source' | 'action_id' | 'created_at'
>;

/**
 * A stored link that is not a view key or a 1c address is dropped with its label; the notice
 * itself is kept — a bad link is not a reason to hide the change. This is the read side of the
 * same rule. `owed` and `subject` travel together: the pair is the spine action's subject as
 * WRITTEN (both-or-neither by CHECK) — not a claim that this reader holds an open action for it
 * (see ReleaseNotice.owed in types.ts).
 */
export const toReleaseNotice = (row: ReleaseNoticeRow): ReleaseNotice => {
    const link = typeof row.link === 'string' && row.link.length <= RELEASE_NOTICE_LINK_MAX && isNotificationLink(row.link)
        ? row.link
        : null;
    const linkLabel = link !== null && typeof row.link_label === 'string' && row.link_label.trim() !== ''
        ? row.link_label
        : null;
    const subject = row.action_source !== null && row.action_id !== null
        ? { source: row.action_source, sourceId: row.action_id }
        : null;
    return {
        id: row.id,
        module: row.module,
        title: row.title,
        body: row.body,
        link,
        linkLabel,
        owed: subject !== null,
        subject,
        writtenAt: row.created_at,
    };
};

// ── Comms nets ───────────────────────────────────────────────────────
// The stored OVERLAY only: a standing LiveKit net's name and order live in radio_channels and a unit
// net's name in units, so those columns arrive NULL here, and the nets reader (lib/db/comms.ts)
// composes the editor's CommsNet from this record plus the legacy store. organization_id, created_by
// and the timestamps are absent from the input on purpose: nothing downstream reads them, and a later
// select widening cannot carry them out through this mapper.

type CommsNetRow = Pick<
    Tables<'comms_nets'>,
    | 'id' | 'scope' | 'carrier' | 'channel_slug' | 'unit_id' | 'operation_id' | 'request_id'
    | 'name' | 'legacy_name' | 'purpose' | 'frequency' | 'callsign' | 'address' | 'port' | 'url'
    | 'discord_channel_id' | 'sort_order'
>;

export const toCommsNet = (row: CommsNetRow): CommsNetRecord => ({
    id: row.id,
    scope: row.scope as CommsNetScope,
    carrier: row.carrier as CommsCarrier,
    channelSlug: row.channel_slug ?? null,
    unitId: row.unit_id ?? null,
    operationId: row.operation_id ?? null,
    requestId: row.request_id ?? null,
    name: row.name ?? null,
    legacyName: row.legacy_name ?? null,
    purpose: row.purpose ?? null,
    frequency: row.frequency ?? null,
    callsign: row.callsign ?? null,
    address: row.address ?? null,
    port: row.port ?? null,
    url: row.url ?? null,
    discordChannelId: row.discord_channel_id ?? null,
    sortOrder: row.sort_order,
});

type CommsNetAccessRow = Pick<
    Tables<'comms_net_access'>,
    'id' | 'net_id' | 'mode' | 'preset' | 'unit_id' | 'permission' | 'role_id'
>;

/** The rule carries only its own preset's field (011's shape CHECK), rebuilt literally. ADVISORY. */
const toCommsAccessRule = (row: CommsNetAccessRow): CommsAccessRule => {
    const preset = row.preset as CommsAccessPreset;
    if (preset === 'unit' && row.unit_id !== null) return { preset, unitId: row.unit_id };
    if (preset === 'permission' && row.permission !== null) return { preset, permission: row.permission };
    if (preset === 'role' && row.role_id !== null) return { preset, roleId: row.role_id };
    return { preset };
};

export const toCommsNetAccess = (row: CommsNetAccessRow): CommsNetAccessRecord => ({
    id: row.id,
    netId: row.net_id,
    mode: row.mode as CommsAccessMode,
    rule: toCommsAccessRule(row),
});

// ── Voice: an order's card and a pinned call ──────────────────────────────
// The dock's inbox rows (subset `voice_inbox`). Exactly the columns each card shows; the actor's and the
// sender's names are read when shown and passed in, never stored. 016's CHECKs hold `outcome` to its
// list and the rooms to the minters' shapes, so they are cast on that basis.

type CommsMoveCardRow = Pick<
    Tables<'comms_moves'>,
    'id' | 'outcome' | 'room' | 'net_name' | 'from_room' | 'reason' | 'created_at' | 'expires_at'
>;

export const toCommsMoveCard = (row: CommsMoveCardRow, actorName: string): CommsMoveCard => ({
    id: row.id,
    outcome: row.outcome as CommsMoveOutcome,
    room: row.room,
    netName: row.net_name,
    actorName,
    fromRoom: row.from_room ?? null,
    reason: row.reason ?? null,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
});

type NetCallCardRow = Pick<Tables<'comms_net_calls'>, 'id' | 'room' | 'net_name' | 'body' | 'created_at' | 'expires_at'>;

export const toNetCallCard = (row: NetCallCardRow, senderName: string): NetCallCard => ({
    id: row.id,
    room: row.room,
    netName: row.net_name,
    senderName,
    body: row.body,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
});

// ── Personnel core ────────────────────────────────────────────────────
// The record's history line and the profile row the projector reads (lib/memberProfile.ts). Both take
// exactly the columns they rebuild; organization_id, user_id and actor_user_id are absent on purpose
// (the reader resolves the actor to a chip itself and passes it in as `by`). 012's CHECKs hold kind /
// seat / field / actor_system to their lists; kind is cast on that basis, and a seat, field or system
// actor outside its list is dropped here rather than shipped.

type MemberRecordEventRow = Pick<
    Tables<'member_record_events'>,
    'id' | 'kind' | 'seat' | 'field' | 'from_label' | 'to_label' | 'actor_system' | 'created_at'
> & Partial<Pick<Tables<'member_record_events'>, 'reason'>>;

export const toMemberRecordEvent = (row: MemberRecordEventRow, by: MemberChipData | null): RecordEvent => {
    const kind = row.kind as RecordEventKind;
    const event: RecordEvent = {
        id: row.id,
        kind,
        fromLabel: row.from_label ?? null,
        toLabel: row.to_label ?? null,
        by,
        at: row.created_at,
    };
    if (kind === 'position' && isRecordEventSeat(row.seat)) event.seat = row.seat;
    if (kind === 'profile' && isRecordEventField(row.field)) event.field = row.field;
    if (isRecordEventSystemActor(row.actor_system)) event.bySystem = row.actor_system;
    // 066: a rank line's reason, shown in the history; never on another kind.
    if (kind === 'rank' && typeof row.reason === 'string' && row.reason.length > 0) event.reason = row.reason;
    return event;
};

type MemberProfileSelectRow = Pick<
    Tables<'member_profiles'>,
    'callsign' | 'intro' | 'intro_shown' | 'week_days' | 'week_note' | 'week_shown' | 'tz_shown'
> & Partial<Pick<Tables<'member_profiles'>, 'languages' | 'languages_shown' | 'craft' | 'craft_shown'>>;

export const toMemberProfileRow = (row: MemberProfileSelectRow): MemberProfileRow => ({
    callsign: row.callsign ?? null,
    intro: row.intro ?? null,
    intro_shown: row.intro_shown === true,
    week_days: row.week_days ?? null,
    week_note: row.week_note ?? null,
    week_shown: row.week_shown === true,
    tz_shown: row.tz_shown === true,
    // Languages and craft, each behind its own switch.
    languages: Array.isArray(row.languages) ? row.languages.filter((v): v is string => typeof v === 'string') : null,
    languages_shown: row.languages_shown === true,
    craft: row.craft ?? null,
    craft_shown: row.craft_shown === true,
});

// A comms log line and an operation's record line, by their own columns (no names; chips render the ids).
type CommsLogRow = Pick<Tables<'comms_log'>, 'id' | 'at' | 'kind' | 'net_key' | 'net_name' | 'from_net_name' | 'carrier' | 'listen' | 'actor_id' | 'subject_id' | 'reached' | 'words' | 'request_id' | 'operation_id'>;

export const toCommsLogLine = (row: CommsLogRow): CommsLogLineView | null => {
    if (!isCommsLogKind(row.kind)) return null;
    return {
        id: String(row.id),
        at: row.at,
        kind: row.kind,
        netKey: row.net_key,
        netName: row.net_name,
        fromNetName: row.from_net_name ?? null,
        carrier: row.carrier ?? null,
        listen: row.listen === 'talk' || row.listen === 'monitor' ? row.listen : null,
        actorId: row.actor_id ?? null,
        subjectId: row.subject_id ?? null,
        reached: row.reached ?? null,
        words: row.words ?? null,
        requestId: row.request_id ?? null,
        operationId: row.operation_id ?? null,
    };
};

type OpCommsRecordRow = Pick<Tables<'operation_comms_record'>, 'at' | 'kind' | 'net_name' | 'from_net_name' | 'actor_id' | 'subject_id' | 'reached' | 'words'>;

export const toOpCommsRecordLine = (row: OpCommsRecordRow): OpCommsRecordLine | null => {
    if (!isCommsLogKind(row.kind)) return null;
    return {
        at: row.at,
        kind: row.kind,
        netName: row.net_name,
        fromNetName: row.from_net_name ?? null,
        actorId: row.actor_id ?? null,
        subjectId: row.subject_id ?? null,
        reached: row.reached ?? null,
        words: row.words ?? null,
    };
};
