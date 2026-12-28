
import { supabase, handleSupabaseError, safeFetch, broadcastToOrg, getSystemRoles, heldClientRoleId, invalidateGovernmentEnabledCache, governmentEnabledOf, moduleSwitchOf } from './common.js';
import { signalOrgCheck, signalRoomCheck } from './commsCutSignal.js';
import { withShortLease } from './shortLease.js';
import { forgetLiveKitDoor } from '../livekitDoor.js';
import { roomForUnit } from '../commsNets.js';
import { isRetiredPermission } from '../retiredPermissions.js';
import { invalidateNoticeOrgFacts } from './noticeFactsCache.js';
import { pauseGovernmentClock, closeGovernmentNoticesOnSwitchOff } from './sweeps/watch.js';
import { notify } from './notifications.js';
import { markSubjectsStale } from './intelStandingStore.js';
import { forgetPlatformBans } from './platformBanList.js';
import { endSessionsOfDiscordId } from './platformBans.js';
import { TENANT_WRITABLE_DISCORD_KEYS, assertDiscordConfigIds, isDiscordId, keptDiscordValue, normaliseDiscordSnowflake, sameDiscordValue } from '../discordConfigKeys.js';
import { toUnitPost, toServiceTypeConfig } from './mappers.js';
import type { Tables } from './rows.js';
import { orgList, type OrgListsRead } from './orgLists.js';
import { cleanToolAudience, TOOL_AUDIENCE_EVERYONE, toolPermissionWords } from '../toolAudience.js';
import type { AIConfig, Announcement, BrandingConfig, Certification, Commendation, DiscordConfig, ExternalTool, ToolAudienceOption, GovernmentsFeatureConfig, HeroCardConfig, HRConfig, IntelSharingConfig, Location, OpenGraphConfig, PublicPageConfig, PublicPagePurpose, RadioChannel, RadioConfig, Rank, Role, ServiceTypeConfig, SetupState, SpecializationTag, StarCommsConfig, SystemConfig, ThemeConfig, UnitPost, WikiHomeConfig } from '../../types.js';
import { randomBytes, createHash } from 'node:crypto';
import { CLIENT_DEFAULT_PERMS } from '../clientRolePermissions.js';
import { clientUnplacedWords, placeClientRole, planSystemFlags, ROLE_READ_CAP, type SystemFlagPlan } from '../clientRolePlacement.js';
import { encryptConfigSecrets, decryptConfigSecrets, openConfigSecrets, encryptSecret, decryptSecret } from '../crypto.js';
import { WarrantStatus, PUBLIC_PAGE_PURPOSES, DEFAULT_PUBLIC_PAGE_PURPOSE } from '../../types.js';
import { sanitizeImageUrl } from '../imageUrl.js';
import { purgeOrgMediaPrefix } from '../storage.js';
import { cache } from '../cache.js';
import { normalizeHexColor } from '../color.js';
import { cleanDisplayName } from '../displayName.js';
import { stripHtml as sharedStripHtml, stripHtmlSingleLine } from '../textSanitize.js';
import { sanitizeRichHtml } from '../htmlSanitize.js';
import { assertTiptapWalkBudget, type TableBound } from '../tiptapValidate.js';
import { assertDocImageCap, normalizeDocMediaForStorage, sanitizeDocKeepingOwnMedia, bindDocMediaToSaver, WIKI_MEDIA } from '../orgMediaDocs.js';
import { sanitizePublicLinkUrl, isSamePlatformFeedHost } from '../linkUrl.js';
import { cleanNoticeKindAndAudience, NOTICE_BODY_MAX, NOTICE_TITLE_MAX } from '../orgNotices.js';
import { APP_URL_MAX, assertPublicShardUrl, assertPublicLiveKitUrl, trimEndSlashes } from '../ssrfGuard.js';
import { log as baseLog } from '../log.js';
import { serverKey, SET_ON_SERVER, withServerKeys } from '../installation.js';
import { isSupportedGeminiModel } from '../geminiModels.js';
import { quoteFilterValue } from '../pgrest.js';
import { ascending, descending, idKey, KeysetReadFailed, readKeyset } from './keysetRead.js';
import { isClaimableSubdomain, SUBDOMAIN_FORMAT } from '../subdomain.js';
import { RenderableDenial, SecurityDenial, isOpaqueServerError, PlatformRefusal, refusedDenial, ApiKeyLookupFailed, ACTOR_UNKNOWN_WORDS } from '../errors.js';
import { chamberLayoutsOf, chamberLayoutsToStore, type ChamberLayout } from '../governmentSwitch.js';
import { nextSettingsRev, onlyAtSettingsRev, settingsBlobOf, settingsRevCheckOf, SETTINGS_REV_SELECT } from './settingsRev.js';
import { MEMBER_VISIBLE_SETTING_KEYS } from '../settingsKeys.js';
import { afterBrandingWrite, writeSettingsBlobAtRev, PAGE_IDENTITY_KEYS } from './brandIdentity.js';
import { assertWroteRow, auditId, recordGoneDenial } from './recordGone.js';
import { throwIfNameTaken } from './nameTaken.js';
import { ACADEMY_WORDS } from '../academy.js';
import { BadRequest } from '../../api/actions/badRequest.js';
import { DUTY_MODES, MIN_DUTY_TIMEOUT_MINUTES, MAX_DUTY_TIMEOUT_MINUTES } from '../duty.js';
import { isEamToneChoice } from '../eamTone.js';
import { resolvePermissions } from '../permissionResolver.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { wikiHomeForReader, readableWikiPageIds } from './wikiLinks.js';
import { wikiPageIdOf, type WikiViewerCtx } from './wikiGate.js';
import { wikiUpdatePayload } from '../wikiRealtime.js';
import { isModuleOn } from './common.js';
import { createStandingNet, updateNet, deleteStandingNet, checkStartNet } from './comms.js';
import { isPttKey } from '../commsVoice.js';
import {
    MANUAL_FEED_SCOPE, decideRecord, ceilingOf, sendsEveryWord, reportsNamingOurPeople, subjectsNow, subjectWordsOf, advisoryPerson, bulletinPerson,
    type FeedScope, type FeedClient, type RecordDecision, type ReportPerson,
} from './feedScope.js';
import type { ShareLedgerEntry } from './alliances/ledger.js';
import { credentialProvenance } from './alliances/provenance.js';
import { intelRefusal } from './intelCommon.js';
import { FEED_LIMIT_WORDS, TRUSTED_FEEDS_PER_ORG_MAX } from '../intelFeedImport.js';
import type { ShareRecordKind } from '../alliances.js';
import type { IntelWord } from '../intelVocab.js';
import { tellCommended, recordChange } from './personnelChanges.js';
import { ancestorsOf } from '../unitTree.js';
import { citationOf } from '../commendations.js';
import { AWARD_WORDS, reputationValueOf, ribbonOf, type AwardRibbon, type CommendationValueInput, type CommendationValueRow } from '../awards.js';
import {
    addRankChecked, updateRankChecked, deleteRankChecked, deleteUnitChecked, deleteCertificationChecked, deleteSpecialisationChecked,
} from './structure.js';
import { readCertIntervals, renewHoldings, settleOwedAwards } from './certCurrency.js';
import { CERT_NOT_HELD_WORDS, REFRESH_MONTHS_WORDS, nextRefreshInterval, type RefreshInterval } from '../certCurrency.js';

const log = baseLog.child({ module: 'db.system' });

const defaultIconUrl = '/media/cross-swords.png';

// ---------------------------------------------------------------------------
//
// Every list read in this file is explicitly bounded AND deterministically
// ordered. A `.limit()` without an `.order()` returns an arbitrary slice, and an
// uncapped read lets any permitted caller force a full scan on the shared
// service-role pool — several of these are re-fetched on every realtime event.
// Sizing rule: pick ~10x the largest plausible real cardinality, so a cap can
// never truncate a live org's list. Anything append-only gets its own,
// purpose-sized cap with a note rather than sharing the generic one.
// ---------------------------------------------------------------------------

// Admin-curated per-org reference/config tables: `settings` keys, security
// clearances, limiting markers, service types, trusted feeds, API-key labels.
// Real-world cardinality is tens of rows (settings has ~16 known keys, the
// seeded clearance ladder is 6), so 500 is roughly 10-30x headroom.
const REF_LIST_LIMIT = 500;

// The GLOBAL permission catalogue (`permissions`) and the per-role grants that
// join to it. The catalogue is a fixed, code-defined list.
const PERMISSION_CATALOG_LIMIT = 1000;

// Platform moderation ban lists (`platform_banned_subdomains`,
// `platform_banned_discord_ids`). These are APPEND-ONLY — they grow with every
// moderation action and are never pruned — so they get their own, larger cap,
// read in pages (readKeyset). The answer is the rows alone: at this many, the
// pages say there may be more (LIST_CUT_AT, components/portal/admin/controls).
// Enforcement is unaffected by the cap: both ban checks (checkSlugAvailability /
// isDiscordIdBanned) are targeted `.eq()` lookups, not scans of these lists.
const BAN_LIST_LIMIT = 10_000;

const DEFAULT_PUBLIC_PAGE_CONFIG = {
    enabled: false,
    // The two switches and the front door's purpose — all off / the service default for a
    // new org. Two switches, two decisions: `listed` stands whether or not the page is on.
    listed: false,
    purpose: DEFAULT_PUBLIC_PAGE_PURPOSE as PublicPagePurpose,
    referral: false,
    tags: [] as string[],
    founded: null as number | null,
    motto: '',
    blurb: '',
    heroImageUrl: '',
    profileImageUrl: '',
    modules: { stats: false, testimonials: false, services: false, links: false },
    links: [] as Array<{ id: string; label: string; url: string; icon?: string }>,
    featuredTestimonialIds: [] as string[],
};

/**
 * The public projection's process-cache key, by org. api/public.ts caches `getPublicPageData` under it for
 * PUBLIC_PAGE_CACHE_TTL_MS; updatePublicPageConfig invalidates it on every save, so the switch takes effect on the
 * next request rather than after the TTL. The TTL still bounds staleness of what the projection COMPUTES (the duty
 * word, notices, stats). The key lives in publicCaches.ts (Our face's save drops it too, without importing this file);
 * `/orgs`' listing is dropped beside it.
 */
import { publicPageCacheKey, invalidatePublicOrgs, invalidatePublicPage } from './publicCaches.js';
import { assertPublicRungStep } from './alliances/profile.js';
export { publicPageCacheKey };
export const PUBLIC_PAGE_CACHE_TTL_MS = 60_000;

// ... existing settings functions ...

// ... existing settings functions ...

// Settings are stored one row per `key` and reduced into this typed blob by
// getAllSettings. The first ten keys are always present (seeded by `defaults`);
// the remainder are DB-row dependent. Deliberately NO catch-all index signature
// — getState() spreads this into the combined app state, and an index signature
// would collapse that state's property types to `unknown` (the reason an earlier
// narrowing attempt was reverted). The dynamic-key reduce uses a local cast.
// heroCard/openGraph/radio are Partial because their seeded default is `{}`.
export interface SettingsBlob {
    brandingConfig: BrandingConfig;
    discordConfig: DiscordConfig;
    heroCardConfig: Partial<HeroCardConfig>;
    openGraphConfig: Partial<OpenGraphConfig>;
    radioConfig: Partial<RadioConfig>;
    starCommsConfig?: Partial<StarCommsConfig>;
    aiConfig: AIConfig;
    systemConfig: SystemConfig;
    wikiHomeConfig: WikiHomeConfig;
    governmentsConfig: GovernmentsFeatureConfig;
    publicPageConfig: PublicPageConfig;
    hrConfig?: HRConfig;
    intelSharingConfig?: IntelSharingConfig;
    themeConfig?: Partial<ThemeConfig>;
    geminiKey?: string;
    admin_setup_code?: { code: string; created_at: string };
    /** Rides the settings blob to the client (no secret-ish keys). */
    setupState?: SetupState;
}

// Returns the typed settings blob. The ten always-present keys come from
// `defaults`; DB rows overlay them (including dynamic keys like admin_setup_code,
// captured via a local cast on the reduce). Decrypt/merge steps reintroduce
// secret-bearing supersets, so they carry localized `as` casts.
export async function getAllSettings(organizationId?: string, opts?: { decryptSecrets?: boolean }): Promise<SettingsBlob> {
    return readSettingsBlob(organizationId, { decryptSecrets: opts?.decryptSecrets !== false });
}

/**
 * The settings blob a MEMBER's answer is built from (the boot, `main`, `subset=settings`, getState's own read): the placed keys
 * alone (lib/settingsKeys.ts MEMBER_VISIBLE_SETTING_KEYS), sealed. Those answers keep only those keys (memberSettingsOf), and the
 * duty board and the wiki home read two of them, so the answer is getAllSettings' for every org; a server-only key (the Gemini
 * key's ciphertext, the setup code, the branding move, the recusal scope) is never read on a member's path at all.
 */
export async function getMemberSettings(
    organizationId?: string,
    opts?: { viewer?: TermsViewer | null; clientRoleId?: Promise<number | null>; withTerms?: boolean },
): Promise<SettingsBlob> {
    // The viewer decides whether the terms' text rides (termsRideWithSettings); with none named it stays behind.
    const withTerms = opts?.withTerms ?? (opts?.clientRoleId
        ? await termsRideWithSettingsBeside(organizationId, opts.viewer, opts.clientRoleId)
        : termsRideWithSettings(organizationId, opts?.viewer));
    return readSettingsBlob(organizationId, { decryptSecrets: false, keys: MEMBER_VISIBLE_SETTING_KEYS, ...(withTerms ? {} : { memberValue: true as const }) });
}

type TermsViewer = { roleId?: number | null; permissions?: string[] | null };

/**
 * Whether a viewer's settings read carries the Terms of Service text. The text rides for the two kinds of viewer that draw it
 * there: a Client (the send form's "Read them") and a holder of admin:config:branding (Branding › Clients, the terms' editor).
 * Everyone else's read selects 074's settings_member_value and leaves it behind. The Client is told by the system Client ROLE
 * ID: `clientRoleId` where the caller already holds or reads it (the boot's and main's strip context, no statement of its own),
 * else the roles cache, never a read here; where neither can tell, the text rides (bytes only, never a Client without its
 * terms). Not a gate: the terms are the org's published words for its clients.
 */
export function termsRideWithSettings(
    organizationId: string | undefined,
    viewer: TermsViewer | null | undefined,
    clientRoleId?: number | null,
): boolean {
    if (!organizationId || !viewer) return false;
    if (editsTermsOfService(viewer)) return true;
    const id = clientRoleId ?? heldClientRoleId(organizationId);
    return id === undefined || id === null || viewer.roleId === id;
}

/** Branding › Clients' holders, the terms' editor (its console page's gate). */
const editsTermsOfService = (viewer: { permissions?: string[] | null }): boolean =>
    permissionSatisfied(viewer.permissions ?? [], 'admin:config:branding');

/**
 * The boot's and main's form of termsRideWithSettings: where the roles cache cannot tell, the Client role id their strip context
 * reads anyway decides (a wait only while the cache is cold, never a statement of its own).
 */
export async function termsRideWithSettingsBeside(
    organizationId: string | undefined,
    viewer: TermsViewer | null | undefined,
    clientRoleId: Promise<number | null>,
): Promise<boolean> {
    if (!organizationId || !viewer) return false;
    if (editsTermsOfService(viewer)) return true;
    return termsRideWithSettings(organizationId, viewer, heldClientRoleId(organizationId) ?? await clientRoleId);
}

/** The keys the signed-out boots wear: the login screen's, the needs-setup page's, the org offline door's and the closed page's. */
export const BOOT_SETTING_KEYS: readonly string[] = Object.freeze(['brandingConfig', 'themeConfig', 'discordConfig']);

/**
 * The settings blob a signed-out, suspended, closed or needs-setup boot is built from: BOOT_SETTING_KEYS alone, sealed, each then
 * cut to its public fields by the boot's pickers (pickPublicBranding, pickPublicThemeConfig, publicDiscordConfig). Those boots read
 * nothing else of the blob.
 */
export async function getBootSettings(organizationId?: string): Promise<SettingsBlob> {
    return readSettingsBlob(organizationId, { decryptSecrets: false, keys: BOOT_SETTING_KEYS, memberValue: true });
}

/**
 * brandingConfig as a member's settings read and the signed-out boot take it: the Terms of Service text left behind and
 * `termsOfServiceSet` in its place (whether it holds anything but trim's whitespace), exactly what 074's settings_member_value
 * answers in the database (the PGlite proof holds the two equal on every row). Where it has, the field's answer is taken as it
 * is.
 */
export function brandingWithoutTerms(value: unknown): unknown {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const { termsOfService, termsOfServiceSet: _stored, ...rest } = value as Record<string, unknown>;
    void _stored;
    return { ...rest, termsOfServiceSet: typeof termsOfService === 'string' && termsOfService.trim() !== '' };
}

/** 074's computed field: the member's and the boot's read select it in place of the stored value. */
const MEMBER_VALUE_SELECT = 'key, value:settings_member_value';
/** The plain read for an hour, then the field again. */
const MEMBER_VALUE_MISSING_RETRY_MS = 60 * 60_000;
let memberValueMissingUntil = 0;
let memberValueMissingLogged = false;
const memberValueMissing = (code: string | undefined): boolean =>
    code === '42703' || code === '42883' || code === 'PGRST200' || code === 'PGRST202' || code === 'PGRST204';

/** Tests only: forget that 074's field was missing. */
export function _resetMemberValueForTests(): void {
    memberValueMissingUntil = 0;
    memberValueMissingLogged = false;
}

/** The keys the server's own settings give, over the saved ones. A secret is only said to be set, unless this read may hold secrets. */
function overlayServerKeys(blob: SettingsBlob, reveal: boolean, keys?: readonly string[]): void {
    const asked = (key: string): boolean => keys === undefined || keys.includes(key);
    if (asked('discordConfig')) blob.discordConfig = withServerKeys('discordConfig', blob.discordConfig, reveal);
    if (asked('radioConfig')) blob.radioConfig = withServerKeys('radioConfig', blob.radioConfig, reveal);
    if (asked('starCommsConfig')) blob.starCommsConfig = withServerKeys('starCommsConfig', blob.starCommsConfig ?? {}, reveal);
    const gemini = serverKey('GEMINI_API_KEY');
    if (gemini && asked('aiConfig')) blob.aiConfig = { ...blob.aiConfig, apiKey: reveal ? gemini : SET_ON_SERVER };
}

/** getAllSettings' read: every key, or `keys` alone (the defaults, the 42P01 fallback, the order and the bound alike). */
async function readSettingsBlob(organizationId: string | undefined, opts: { decryptSecrets: boolean; keys?: readonly string[]; memberValue?: true }): Promise<SettingsBlob> {
    // decryptSecrets defaults TRUE, preserving behaviour for the server-internal
    // + owner-portal callers that genuinely need plaintext secrets (Discord/
    // LiveKit token use; the portal's masked-hint view). Client/public READ paths
    // pass FALSE so live credentials are never decrypted into memory there —
    // stripSecrets then becomes a second line of defence, not the only boundary.
    const decryptSecrets = opts.decryptSecrets;
    const read = (select: string) => {
        let query = supabase.from('settings').select(select);
        if (opts.keys) query = query.in('key', [...opts.keys]);
        // Scope to the org, or to PLATFORM-LEVEL settings (organization_id IS NULL)
        // when no org is given.
        if (organizationId) query = query.eq('organization_id', organizationId);
        else query = query.is('organization_id', null);
        // One row per config key, so REF_LIST_LIMIT is ~30x the ~16 keys
        // SettingsBlob knows about.
        return query.order('key', { ascending: true }).limit(REF_LIST_LIMIT);
    };
    let computed = opts.memberValue === true && Date.now() >= memberValueMissingUntil;
    let { data, error } = await read(computed ? MEMBER_VALUE_SELECT : 'key, value');
    if (computed && error && memberValueMissing(error.code)) {
        computed = false;
        memberValueMissingUntil = Date.now() + MEMBER_VALUE_MISSING_RETRY_MS;
        if (!memberValueMissingLogged) {
            memberValueMissingLogged = true;
            log.warn('settings_member_value is not in the database yet (074): the member settings read takes the stored value and leaves the terms behind itself');
        }
        ({ data, error } = await read('key, value'));
    }
    if (error && error.code === '42P01') return { brandingConfig: { name: 'OPERATIONS', iconUrl: defaultIconUrl }, discordConfig: {}, heroCardConfig: {}, openGraphConfig: {}, radioConfig: {}, aiConfig: { enabled: false }, systemConfig: { appUrl: '' }, wikiHomeConfig: {}, governmentsConfig: { enabled: false }, publicPageConfig: DEFAULT_PUBLIC_PAGE_CONFIG };
    handleSupabaseError({ error, message: 'Failed to get settings' });
    const defaults: SettingsBlob = { discordConfig: {}, brandingConfig: { name: 'OPERATIONS', iconUrl: defaultIconUrl }, heroCardConfig: {}, openGraphConfig: {}, radioConfig: {}, aiConfig: { enabled: false }, systemConfig: { appUrl: '' }, wikiHomeConfig: {}, governmentsConfig: { enabled: false }, publicPageConfig: DEFAULT_PUBLIC_PAGE_CONFIG };
    const result = ((data || []) as unknown as Array<{ key: string; value: unknown }>).reduce((acc: SettingsBlob, curr) => {
        // The plain read of a member's or the boot's settings: the server leaves the terms behind itself.
        (acc as unknown as Record<string, unknown>)[curr.key] = opts.memberValue === true && !computed && curr.key === 'brandingConfig' ? brandingWithoutTerms(curr.value) : curr.value;
        return acc;
    }, defaults);
    // Decrypt sensitive fields after reading from DB — only on paths that need
    // plaintext secrets (see decryptSecrets note above).
    if (decryptSecrets) {
        result.discordConfig = decryptConfigSecrets('discordConfig', result.discordConfig) as DiscordConfig;
        result.radioConfig = decryptConfigSecrets('radioConfig', result.radioConfig) as Partial<RadioConfig>;
        if (result.starCommsConfig) result.starCommsConfig = decryptConfigSecrets('starCommsConfig', result.starCommsConfig) as Partial<StarCommsConfig>;
        // Merge separately-stored geminiKey back into aiConfig for frontend consumption
        if (result.geminiKey) {
            const decryptedGeminiKey = typeof result.geminiKey === 'string' ? decryptSecret(result.geminiKey) : result.geminiKey;
            result.aiConfig = { ...result.aiConfig, apiKey: decryptedGeminiKey };
        }
    }
    if (organizationId) overlayServerKeys(result, decryptSecrets, opts.keys);
    return result;
}

/**
 * The org's Terms of Service, read on their own: one statement when a page that draws them opens (Help's Terms for clients, for a
 * viewer whose settings read left them behind). A Client's and a branding editor's settings read carries them
 * (termsRideWithSettings); everyone else's leaves them behind (brandingWithoutTerms). '' when the org wrote none (no row, or no
 * text there); a failed read throws, never an empty.
 */
export async function readTermsOfService(organizationId: string): Promise<string> {
    if (!organizationId) throw new Error('readTermsOfService: organizationId is required');
    const { data, error } = await supabase.from('settings')
        .select('terms:value->termsOfService')
        .eq('organization_id', organizationId)
        .eq('key', 'brandingConfig')
        .limit(1)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the terms of service' });
    const terms = (data as { terms?: unknown } | null)?.terms;
    return typeof terms === 'string' ? terms : '';
}

/**
 * Non-decrypting, minimal settings reader for PUBLIC / unauthenticated paths
 * (the org public page + its testimonials feed). Selects ONLY the two non-secret
 * config blobs those paths consume and NEVER touches the encrypted Discord/radio/
 * Gemini secrets — unlike getAllSettings, which fetches every row and (by default)
 * decrypts live credentials. Keeps the anonymous surface free of secret material
 * by construction rather than relying on a downstream strip.
 */
export async function getPublicSettings(organizationId: string): Promise<{ publicPageConfig: PublicPageConfig; brandingConfig: BrandingConfig }> {
    const { data, error } = await supabase.from('settings')
        .select('key, value')
        .eq('organization_id', organizationId)
        .in('key', ['publicPageConfig', 'brandingConfig']);
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to get public settings' });
    const map = ((data || []) as Array<{ key: string; value: unknown }>)
        .reduce((acc, curr) => { acc[curr.key] = curr.value; return acc; }, {} as Record<string, unknown>);
    return {
        publicPageConfig: (map.publicPageConfig as PublicPageConfig) || DEFAULT_PUBLIC_PAGE_CONFIG,
        brandingConfig: (map.brandingConfig as BrandingConfig) || { name: 'OPERATIONS', iconUrl: defaultIconUrl },
    };
}

function broadcastSettingsUpdate(organizationId?: string) {
    // A settings write can change what a platform notice's reach reads (a Discord server bound, voice set up), and
    // this broadcast sends every tab to re-read `main` at once. Drop the org's notice facts first, so that read
    // judges a component notice on what the org now has.
    invalidateNoticeOrgFacts(organizationId);
    broadcastToOrg(organizationId, 'settings_update', {});
}

/**
 * Reference/config tables changed — ranks, units, roles, locations, radio
 * channels, service types, certifications, commendations, specialization tags,
 * security clearances and limiting markers.
 *
 * To every member: all of them draw rank names, certification icons and places. It names no row. Each reader fetches the `main` subset
 * again through its own permission checks, so the signal carries nothing a listener may not read. It is not `settings_update`, which
 * makes a tab read four subsets.
 */
function broadcastReferenceUpdate(organizationId?: string) {
    broadcastToOrg(organizationId, 'reference_update', {});
}

// ---------------------------------------------------------------------------
//
// Every one of these upserts `{ organization_id: organizationId, key, value }`.
// The param is optional for historical reasons, and settings is the ONE table
// whose organization_id IS NULL rows are read by an UNAUTHENTICATED caller:
// getAllSettings falls back to `.is('organization_id', null)` when no org is
// given, which is what the landing page, the SSR meta injection (api/index.ts)
// and the pre-login portal boot render. So a write that arrives with a falsy
// org does not merely orphan a row — it overwrites PLATFORM-level branding /
// OpenGraph / system config with one tenant's values for every visitor.
// (The upsert conflict target is the (organization_id, key) PK, so the write
// lands on exactly that row.) Each writer therefore starts with the canonical
// guard; the only deliberate NULL-org reader is getAllSettings' platform branch.
// ---------------------------------------------------------------------------

/**
 * Keys a TENANT admin may write through admin:update_discord_config.
 *
 * Everything else in discordConfig is a CREDENTIAL, not a setting: getOrgSecret
 * (lib/secrets.ts) resolves DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET /
 * DISCORD_BOT_TOKEN / DISCORD_GUILD_ID straight out of THIS blob, so a write here
 * is a write to the org's identity provider. Merging the caller's blob verbatim let
 * anyone holding admin:config:discord — an ordinary grantable permission, not an
 * owner-only one — repoint clientId/clientSecret at their own Discord app and take
 * over the tenant's only login path, or repoint guildId so getDiscordMember (and
 * therefore admin:sync_user_roles) reads THEIR guild's membership. The two actual
 * SECRETS are the hardest to spot afterwards: stripSecrets (api/query.ts) rebuilds
 * discordConfig without clientSecret or botToken, so on the tenant dashboard a swap is
 * completely invisible. Only the OWNER PORTAL shows anything, and only a maskSecret()
 * hint — `••••` plus the last four characters (lib/crypto.ts) — so it takes an owner
 * who already knows the right tail to notice. clientId and guildId are not in that
 * bracket at all: stripSecrets allowlists clientId through to any authed member, and
 * the portal shows the owner an unmasked guildId.
 *
 * The tenant Discord UI only ever sends the ids listed in TENANT_WRITABLE_DISCORD_KEYS
 * (lib/discordConfigKeys.ts), which now covers ping-role ids as well as channels. Mirrors
 * TENANT_WRITABLE_RADIO_KEYS below.
 */
// Derived from lib/discordConfigKeys.ts, which is also the source for stripSecrets
// (api/query.ts) and the org exporter. Those three had already drifted apart before
// that file existed; see its header.

export const updateDiscordSettings = async (
    config: Record<string, unknown>,
    organizationId?: string,
    /**
     * The tenant RPC (admin:update_discord_config) must never pass it — that is the
     * whole point of the allowlist above. Defaults to false so a new caller is
     * restricted unless it opts in deliberately.
     */
    opts: { allowCredentials?: boolean } = {},
) => {
    if (!organizationId) throw new Error('updateDiscordSettings: organizationId is required');
    // Fetch existing config to merge — prevents partial updates from wiping unrelated fields
    // (e.g. saving newRequestChannelId from tenant dashboard must not erase botToken/clientSecret set via portal)
    let existingQuery = supabase.from('settings').select('value').eq('key', 'discordConfig');
    if (organizationId) existingQuery = existingQuery.eq('organization_id', organizationId);
    const { data: existing, error: readError } = await existingQuery.maybeSingle();
    // Fail closed: a read that errors would merge onto {} — a REPLACE that drops the stored
    // botToken / clientSecret on a transient blip, with the save reporting success.
    handleSupabaseError({ error: readError, message: 'Failed to read Discord settings' });
    // Decrypt existing before merging so we don't double-encrypt
    const { opened: decryptedExisting, unopened } = openConfigSecrets('discordConfig', existing?.value);
    // Allowlist rebuild, never a spread of the client blob — unless the
    // owner-portal path explicitly opted in to writing the credentials.
    let safeConfig: Record<string, unknown>;
    if (opts.allowCredentials) {
        // The server id goes into every path the bot calls: a new one that is no Discord id is refused here, and each new one
        // is stored as an address takes it, as the tenant's half below stores its own.
        safeConfig = { ...config, ...assertDiscordConfigIds(config, decryptedExisting as Record<string, unknown>) };
    } else {
        safeConfig = {};
        for (const key of TENANT_WRITABLE_DISCORD_KEYS) {
            if (!Object.hasOwn(config, key)) continue;
            const incoming = config[key];
            // Validate only what actually CHANGES. These ids are interpolated straight
            // into Discord API paths, so a new junk value must be refused at the
            // boundary. But the settings tab posts EVERY field on each save, so
            // validating unconditionally would lock an org out of saving ANY Discord
            // setting because one unrelated field holds a legacy non-snowflake value.
            // An unchanged value (the same shape and the same id) is stored as an address takes it where it is one, and a
            // legacy one passes through untouched; a changed one is refused unless it is an id. A list or a number never
            // compares equal to a stored string, so it is judged as the change it is.
            const stored = (decryptedExisting as Record<string, unknown>)[key];
            safeConfig[key] = sameDiscordValue(incoming, stored) ? keptDiscordValue(incoming, key) : normaliseDiscordSnowflake(incoming, key);
        }
    }
    const mergedConfig = { ...decryptedExisting, ...safeConfig };
    // Encrypt sensitive fields before storing
    const encryptedConfig = { ...unopened, ...encryptConfigSecrets('discordConfig', mergedConfig) };

    const { error } = await supabase.from('settings').upsert({ organization_id: organizationId, key: 'discordConfig', value: encryptedConfig }, { onConflict: 'organization_id,key' });
    handleSupabaseError({ error, message: 'Failed to update Discord settings' });
    broadcastSettingsUpdate(organizationId);
};
export const updateHeroCardConfig = async (config: Record<string, unknown>, organizationId?: string) => {
    if (!organizationId) throw new Error('updateHeroCardConfig: organizationId is required');
    // Built from the known keys: a key the card does not have is never stored.
    const safeConfig = { ...knownTextKeys(config, HERO_TEXT_KEYS), backgroundImageUrl: sanitizeImageUrl(config?.backgroundImageUrl) || '', discordUrl: sanitizePublicLinkUrl(config?.discordUrl) || '', organizationUrl: sanitizePublicLinkUrl(config?.organizationUrl) || '' };
    const { error } = await supabase.from('settings').upsert({ organization_id: organizationId, key: 'heroCardConfig', value: safeConfig }, { onConflict: 'organization_id,key' });
    handleSupabaseError({ error, message: 'Failed to update hero card config' });
    // Clients' different invite: a Branding write like the others, never one partners hear.
    await afterBrandingWrite(organizationId, { partners: false });
};
/** The hero card's and the link preview's text keys (types.ts HeroCardConfig, OpenGraphConfig); every other key is dropped. */
const HERO_TEXT_KEYS = ['title', 'subtitle'] as const;
const OPEN_GRAPH_TEXT_KEYS = ['title', 'description', 'keywords', 'twitterCard'] as const;
/** The branding blob's plain text keys (types.ts BrandingConfig; pickPublicBranding reads them). Its other keys are judged one by one below. */
const BRANDING_TEXT_KEYS = ['loginTitle', 'loginSubtitle'] as const;
const CONFIG_TEXT_MAX = 2000;
/** Each named key the save carries as a string (cut at a bound); a key it does not name, or a value that is not a string, is left out. */
function knownTextKeys(config: Record<string, unknown> | null | undefined, keys: readonly string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const k of keys) {
        const v = config?.[k];
        if (typeof v === 'string') out[k] = v.slice(0, CONFIG_TEXT_MAX);
    }
    return out;
}
// Audio *Url fields in brandingConfig. Most are pushed to every member and played
// client-side via `new Audio(url).play()`; they must be validated at the write boundary
// like the image fields or the spread below persists them verbatim. notificationSoundUrl
// is declared-but-unplayed today — sanitized defensively so it can't become a live
// forced-fetch vector if a future feature starts playing it.
const BRANDING_SOUND_URL_FIELDS = ['bootSoundUrl', 'newRequestSoundUrl', 'assignmentSoundUrl', 'eamSoundUrl', 'radioMicCueUrl', 'radioSquelchUrl', 'notificationSoundUrl'] as const;

/** The organisation's name with nothing to be seen in it: refused in words where a person typed it. */
export const ORG_NAME_UNREADABLE_WORDS = 'Give the organisation a name people can read.';
export class OrgNameRefused extends Error {
    constructor() {
        super(ORG_NAME_UNREADABLE_WORDS);
        this.name = 'OrgNameRefused';
    }
}

/** The organisation's name as it is stored (cleanDisplayName); a name that cleans to nothing is refused before anything is written. */
export function orgNameToStore(raw: unknown): string {
    const name = cleanDisplayName(raw);
    if (name === '') throw new OrgNameRefused();
    return name;
}

/** Branding's name and logo are saved on Identity alone: a differing one sent here is refused, nothing written. */
export const BRANDING_NAME_LOGO_ELSEWHERE_WORDS = 'The name and logo are saved on Branding › Identity now. Reload the page and save again.';

/** A stored value as the stale-tab check compares it: absent, null, '' and an empty list are the same nothing. */
const sameStoredValue = (sent: unknown, stored: unknown): boolean => {
    const none = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
    if (none(sent) && none(stored)) return true;
    return JSON.stringify(sent) === JSON.stringify(stored);
};

/**
 * `admin:update_branding_config` (and the portal's org:update_setting): the sounds, Legal's terms, Modules › Duty's mode and
 * quiet time, the login words and the emergency tone. It MERGES the keys it is sent onto the stored blob by the revision
 * compare-and-set (lib/db/brandIdentity.ts writeSettingsBlobAtRev): an absent key keeps its stored value, so a save from one
 * page never drops another page's keys. It never writes the name or the logo (Identity's, admin:update_branding_identity): one
 * equal to stored is dropped, one that differs is REFUSED in words with nothing written, because Modules, Legal and Sounds send
 * `{ ...the bundle's brandingConfig, their change }` and a tab older than another admin's rename would otherwise undo it.
 */
export const updateBrandingConfig = async (config: Record<string, unknown>, organizationId?: string) => {
    if (!organizationId) throw new Error('updateBrandingConfig: organizationId is required');
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new BadRequest('Nothing to save.');
    // termsOfService persists author-supplied HTML and is later rendered via dangerouslySetInnerHTML — sanitize it at the
    // WRITE boundary (allowlist) so the app never relies solely on the render-side DOMPurify call. The change is built from
    // types.ts BrandingConfig's keys alone, each judged here or below (the sounds, the duty mode and quiet threshold, the
    // emergency tone); any other key sent is dropped.
    const change: Record<string, unknown> = {
        ...knownTextKeys(config, BRANDING_TEXT_KEYS),
        // Always coerce through the sanitizer when the key is present — a non-string
        // termsOfService (crafted object/array) would otherwise survive unsanitized;
        // sanitizeRichHtml returns '' for non-strings.
        ...('termsOfService' in config ? { termsOfService: sanitizeRichHtml(config.termsOfService) } : {}),
    };
    // themeColor is emitted into a <meta> tag (and a CSS var context for themes) — normalize to canonical #rrggbb at the
    // write boundary; an invalid value is dropped (the stored one kept).
    if ('themeColor' in config) {
        const colour = normalizeHexColor(config.themeColor);
        if (colour) change.themeColor = colour;
    }
    // Validate each present field as an https public link; sanitizePublicLinkUrl returns '' for anything else (non-https,
    // javascript:, junk), so an admin can never point every member's browser at an arbitrary http/private-host URL (forced
    // fetch + IP/User-Agent leak).
    for (const f of BRANDING_SOUND_URL_FIELDS) {
        if (f in config) change[f] = sanitizePublicLinkUrl(config[f]) || '';
    }
    // Duty. dutyMode: only the four modes (off, availability, elements, watches), exactly as spelled; anything else is
    // DROPPED (the stored mode kept), so an org whose admin never chose and an org that sent junk both read 'availability'
    // by omission (dutyModeOf). dutyTimeoutMinutes is the quiet threshold, clamped to the band lib/duty.ts reads; a
    // non-number is dropped rather than stored as NaN.
    if ('dutyMode' in config) {
        const mode = config.dutyMode;
        if (typeof mode === 'string' && (DUTY_MODES as readonly string[]).includes(mode)) change.dutyMode = mode;
    }
    // The emergency tone's choice: only none, builtin or file is kept. Anything else is DROPPED, so the stored key is
    // always one lib/eamTone.ts knows, and a missing one reads as the org's earlier state.
    if ('eamTone' in config && isEamToneChoice(config.eamTone)) change.eamTone = config.eamTone;
    if ('dutyTimeoutMinutes' in config) {
        const raw = config.dutyTimeoutMinutes;
        if (typeof raw === 'number' && Number.isFinite(raw)) {
            change.dutyTimeoutMinutes = Math.min(Math.max(Math.floor(raw), MIN_DUTY_TIMEOUT_MINUTES), MAX_DUTY_TIMEOUT_MINUTES);
        }
    }
    await writeSettingsBlobAtRev(organizationId, 'brandingConfig', (stored) => {
        for (const key of ['name', 'iconUrl'] as const) {
            if (key in config && !sameStoredValue(config[key], stored[key])) {
                throw refusedDenial(BRANDING_NAME_LOGO_ELSEWHERE_WORDS, {
                    auditEvent: 'public_face.write.refused', httpStatus: 409, clientCode: 'BRANDING_IDENTITY_ELSEWHERE', fields: { organizationId },
                });
            }
        }
        return { ...stored, ...change };
    });
    await afterBrandingWrite(organizationId, { partners: false });
};
export const updateOpenGraphConfig = async (config: Record<string, unknown>, organizationId?: string) => { if (!organizationId) throw new Error('updateOpenGraphConfig: organizationId is required'); const safeConfig = { ...knownTextKeys(config, OPEN_GRAPH_TEXT_KEYS), imageUrl: sanitizeImageUrl(config?.imageUrl) || '', faviconUrl: sanitizeImageUrl(config?.faviconUrl) || '', pwaIconUrl: sanitizeImageUrl(config?.pwaIconUrl) || '', themeColor: normalizeHexColor(config?.themeColor) ?? undefined }; const { error } = await supabase.from('settings').upsert({ organization_id: organizationId, key: 'openGraphConfig', value: safeConfig }, { onConflict: 'organization_id,key' }); handleSupabaseError({ error, message: 'Failed to update OpenGraph config' }); await afterBrandingWrite(organizationId, { partners: false }); };
export const updateThemeConfig = async (config: Record<string, unknown>, organizationId?: string) => {
    if (!organizationId) throw new Error('updateThemeConfig: organizationId is required');
    if (!config || typeof config !== 'object') throw new Error('Invalid theme config payload');
    // Mass-assignment defense: rebuild from an explicit allowlist — NEVER spread the payload.
    // Only { enabled, accent, surface } are persisted; accent is re-validated to canonical
    // #rrggbb (an invalid value is dropped, so it can never reach the CSS sink) and surface is
    // kept only when it is EXACTLY one of the two ground literals — it ends up in a CSS
    // attribute-selector context, so never the caller's string.
    const accent = normalizeHexColor((config as { accent?: unknown }).accent);
    const rawSurface = (config as { surface?: unknown }).surface;
    const value: { enabled: boolean; accent?: string; surface?: 'dark' | 'light' } = { enabled: (config as { enabled?: unknown }).enabled === true };
    if (accent) value.accent = accent;
    if (rawSurface === 'dark' || rawSurface === 'light') value.surface = rawSurface;
    const { error } = await supabase.from('settings').upsert({ organization_id: organizationId, key: 'themeConfig', value }, { onConflict: 'organization_id,key' });
    handleSupabaseError({ error, message: 'Failed to update theme config' });
    // The colour is no partner's business (nothing a partner reads changes): the caches and members only.
    await afterBrandingWrite(organizationId, { partners: false });
};
// ---------------------------------------------------------------------------
// FIRST-TIME SETUP STATE
// ---------------------------------------------------------------------------
// Written by auth:claim_org / org:claim through startSetupState (a FRESH row:
// startedAt, fresh) and by admin:complete_setup through updateSetupState (a merge:
// completedAt, completedBy, skipped). Read by the dashboard's setup-pending gate.
// Nothing in here is secret, so it rides the ordinary settings blob (stripSecrets
// passes it through; tests/setupState.test.ts pins that).

/** The one reader: the current row, or null when the org has never claimed (pre-v16 orgs). */
export async function getSetupState(organizationId?: string): Promise<SetupState | null> {
    if (!organizationId) throw new Error('getSetupState: organizationId is required');
    const { data } = await supabase.from('settings')
        .select('value')
        .eq('organization_id', organizationId)
        .eq('key', 'setupState')
        .maybeSingle();
    return normalizeSetupState(data?.value);
}

/** Allowlist rebuild of a stored/patched value — a stray key or a wrong type never persists. */
function normalizeSetupState(raw: unknown): SetupState | null {
    if (!raw || typeof raw !== 'object') return null;
    const v = raw as Record<string, unknown>;
    if (typeof v.startedAt !== 'string' || !v.startedAt) return null;
    const out: SetupState = { startedAt: v.startedAt };
    if (typeof v.completedAt === 'string' && v.completedAt) out.completedAt = v.completedAt;
    if (typeof v.completedBy === 'number' && Number.isFinite(v.completedBy)) out.completedBy = v.completedBy;
    if (typeof v.skipped === 'boolean') out.skipped = v.skipped;
    if (typeof v.fresh === 'boolean') out.fresh = v.fresh;
    return out;
}

/**
 * A successful claim STARTS setup: the row becomes exactly `{ startedAt: now, fresh }`,
 * whatever it held before. Not a merge — a re-claim of an org whose earlier admin had
 * already finished (or skipped) setup must re-open the wizard for the new founding
 * admin, who has just been told nobody administers the org. Merging the start over the
 * old completion left a row that "finished before it started" (completedAt older than
 * startedAt), so the setup-pending gate read it as done and `completedBy` named the
 * departed admin. tests/setupState.test.ts pins the re-open.
 */
export async function startSetupState(organizationId: string | undefined, fresh: boolean): Promise<SetupState> {
    if (!organizationId) throw new Error('startSetupState: organizationId is required');
    const next: SetupState = { startedAt: new Date().toISOString(), fresh: fresh === true };
    const { error } = await supabase.from('settings')
        .upsert({ organization_id: organizationId, key: 'setupState', value: next }, { onConflict: 'organization_id,key' });
    handleSupabaseError({ error, message: 'Failed to start setup state' });
    broadcastSettingsUpdate(organizationId);
    return next;
}

/**
 * Merge `patch` over the current row and persist — an ALLOWLIST rebuild, never a
 * spread of the caller's object. `startedAt` is required on the result: a
 * completion patch against an org that never claimed is refused, because
 * "completed" with no "started" is not a state the wizard has.
 */
export async function updateSetupState(organizationId: string | undefined, patch: Partial<SetupState>): Promise<SetupState> {
    if (!organizationId) throw new Error('updateSetupState: organizationId is required');
    if (!patch || typeof patch !== 'object') throw new Error('Invalid setup state payload');
    const current = await getSetupState(organizationId);
    const next = normalizeSetupState({ ...(current ?? {}), ...patch });
    if (!next) throw new Error('Setup has not been started for this organization.');
    const { error } = await supabase.from('settings')
        .upsert({ organization_id: organizationId, key: 'setupState', value: next }, { onConflict: 'organization_id,key' });
    handleSupabaseError({ error, message: 'Failed to update setup state' });
    broadcastSettingsUpdate(organizationId);
    return next;
}

/**
 * Keys a TENANT admin may write through admin:update_radio_config.
 *
 * The connection credentials (url / apiKey / apiSecret) are deliberately NOT here: they are
 * owner-only through the portal. Merging the caller's blob verbatim let a tenant admin swap in
 * their own LiveKit URL and signing key, after which the server minted join tokens against the
 * attacker's server and handed every member's client the attacker's socket — org-wide voice
 * interception, and the real credentials silently destroyed. The tenant Radio settings UI only ever
 * sends these fields. A `KeyboardEvent.code` (lib/commsVoice.ts PTT_KEY_RE) or nothing.
 */
const TENANT_WRITABLE_RADIO_KEYS = ['channelName', 'enabled', 'pttKey'] as const;

/** Said when an org's default push-to-talk key is not a key the dock can listen for. */
export const PTT_KEY_REFUSED_WORDS = 'That key can\'t be used for push-to-talk. Pick another.';

/**
 * admin:update_radio_config's `pttKey`, checked before it is stored: null or '' clears it (the dock then
 * uses DEFAULT_PTT_KEY); anything else must be a key code the dock can listen for, or the save is refused
 * and nothing is written. Returns the value to store, or undefined for "cleared".
 */
function checkPttKey(raw: unknown): string | undefined {
    if (raw === null || raw === '') return undefined;
    if (isPttKey(raw)) return raw;
    throw new Error(PTT_KEY_REFUSED_WORDS);
}

/** Said when the LiveKit project (its host) a save names is already another organisation's. */
export const LIVEKIT_PROJECT_TAKEN_WORDS = 'That LiveKit project is already used by another organisation. Create a project of its own for this one.';
/** Said when the other organisations' radio settings could not be read, so the project could not be checked. */
export const LIVEKIT_PROJECT_UNREAD_WORDS = 'The LiveKit project could not be checked just now, so nothing was saved. Try again.';
/** Said when the LiveKit API key a save sends is not text. */
export const LIVEKIT_KEY_NOT_TEXT_WORDS = 'The LiveKit API key must be text.';
/** Said when another save naming the same LiveKit host held the check past the wait. */
export const LIVEKIT_PROJECT_BUSY_WORDS = 'Another save of this LiveKit project is under way, so nothing was saved. Try again in a moment.';
const LIVEKIT_HOLDERS_PAGE = 1000;

/**
 * The hold one LiveKit host's check and write go under: two orgs saving the same new project at once each read the other orgs'
 * settings before either wrote, so both landed. Keyed by a hash of the host (never the host or the key in cron_locks; the `:`
 * keeps it off the operator's job strip), so saves naming one host take turns across servers.
 */
export const liveKitProjectHoldKey = (host: string): string => `livekit-project:${createHash('sha256').update(host).digest('hex').slice(0, 32)}`;

/**
 * The LiveKit project a URL names: its host name, which is the project's identity. Normalised so every spelling that reaches
 * one server compares equal: the scheme, port, path and any trailing dot play no part, the name is lower case and an
 * international name is in its ASCII (IDNA) form, as WHATWG URL parsing gives it. A URL with no scheme is read as `wss://`.
 * Null for none.
 */
export function liveKitHostOf(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const text = trimEndSlashes(raw.trim());
    if (text === '') return null;
    const hostnameOf = (candidate: string): string | null => {
        try {
            const name = new URL(candidate).hostname;
            return name === '' ? null : name;
        } catch {
            return null;
        }
    };
    const name = hostnameOf(text) ?? hostnameOf(`wss://${text}`) ?? text;
    const host = name.toLowerCase().replace(/\.+$/, '');
    return host === '' ? null : host;
}

/**
 * One LiveKit project per org (the host is the project): refuses (nothing written) when another organisation's stored radio settings name the same
 * LiveKit host with an API key, whichever key. A project's rooms are one namespace and standing rooms carry no org in their app names
 * (`radio-dispatch` in every org); on LiveKit every room carries its org's tag (lib/livekitRoomName.ts), which keeps two orgs on one server apart
 * even under two host names, and this check is the first line. `ownOrganizationId` is the org saving, left out of the comparison; null only for an
 * org that does not exist yet (the sign-up wizard), compared with every org. Server-side only: it answers nothing about the org it finds, never its
 * id or a value. Every org's radio settings are read in pages and their hosts normalised here (a SQL pre-filter on the URL's text would miss another
 * spelling of the same host); a stored key that cannot be decrypted is unread for its own org too (getOrgSecret answers null for it), so it holds
 * nothing. A read that failed refuses.
 */
export async function assertLiveKitProjectFree(ownOrganizationId: string | null, rawApiKey: unknown, rawUrl: unknown): Promise<void> {
    // A key that is not text would be stored unchecked, so it is refused; an absent or empty key names no project.
    if (rawApiKey !== undefined && rawApiKey !== null && typeof rawApiKey !== 'string') {
        throw new PlatformRefusal(LIVEKIT_KEY_NOT_TEXT_WORDS, { httpStatus: 400, clientCode: 'LIVEKIT_KEY_INVALID' });
    }
    const apiKey = typeof rawApiKey === 'string' ? rawApiKey.trim() : '';
    const host = liveKitHostOf(rawUrl);
    if (apiKey === '' || host === null) return;
    for (let from = 0; ; from += LIVEKIT_HOLDERS_PAGE) {
        const base = supabase.from('settings').select('organization_id, value').eq('key', 'radioConfig');
        // The sign-up wizard's org has no id yet: every org is another org.
        const scoped = ownOrganizationId === null ? base : base.neq('organization_id', ownOrganizationId);
        const { data, error } = await scoped.order('organization_id', { ascending: true }).range(from, from + LIVEKIT_HOLDERS_PAGE - 1);
        if (error) {
            log.warn('the LiveKit project check could not read the radio settings', { organizationId: ownOrganizationId, code: error.code });
            throw new PlatformRefusal(LIVEKIT_PROJECT_UNREAD_WORDS, { httpStatus: 503, clientCode: 'LIVEKIT_PROJECT_UNREAD' });
        }
        const rows = (data ?? []) as Array<{ organization_id: string | null; value: unknown }>;
        for (const row of rows) {
            const blob = row.value;
            if (!blob || typeof blob !== 'object' || liveKitHostOf((blob as Record<string, unknown>).url) !== host) continue;
            let theirs: unknown;
            try {
                theirs = decryptConfigSecrets('radioConfig', { apiKey: (blob as Record<string, unknown>).apiKey }).apiKey;
            } catch {
                continue;
            }
            if (typeof theirs === 'string' && theirs.trim() !== '') {
                throw new PlatformRefusal(LIVEKIT_PROJECT_TAKEN_WORDS, { httpStatus: 409, clientCode: 'LIVEKIT_PROJECT_TAKEN' });
            }
        }
        if (rows.length < LIVEKIT_HOLDERS_PAGE) return;
    }
}

export const updateRadioConfig = async (
    config: Record<string, unknown>,
    organizationId?: string,
    /**
     * The tenant RPC (admin:update_radio_config) must never pass it — that is
     * the whole point of the allowlist below. Defaults to false so a new caller
     * is restricted unless it opts in deliberately.
     */
    opts: { allowCredentials?: boolean } = {},
) => {
    if (!organizationId) throw new Error('updateRadioConfig: organizationId is required');
    // Fetch existing config to merge — prevents partial updates from wiping apiKey/apiSecret
    let existingQuery = supabase.from('settings').select('value').eq('key', 'radioConfig');
    if (organizationId) existingQuery = existingQuery.eq('organization_id', organizationId);
    const { data: existing, error: readError } = await existingQuery.maybeSingle();
    // Fail closed (see updateDiscordSettings): never merge onto {} because the read failed.
    handleSupabaseError({ error: readError, message: 'Failed to read radio config' });
    const { opened: decryptedExisting, unopened } = openConfigSecrets('radioConfig', existing?.value);
    // Allowlist rebuild, never a spread of the client blob — unless the
    // owner-portal path explicitly opted in to writing the credentials.
    let safeConfig: Record<string, unknown>;
    if (opts.allowCredentials) {
        // Validate the org-supplied LiveKit URL before it is stored. The stored value
        // is dialed server-side, so an unvalidated host is an SSRF primitive.
        //
        // Only when `url` is actually supplied: the merge below preserves the stored
        // value on a partial save, and validating an absent field would break every
        // save that only touches channelName.
        safeConfig = (config.url !== undefined && config.url !== '')
            ? { ...config, url: assertPublicLiveKitUrl(config.url) }
            : config;
    } else {
        safeConfig = {};
        for (const key of TENANT_WRITABLE_RADIO_KEYS) {
            if (Object.hasOwn(config, key)) safeConfig[key] = config[key];
        }
        // The net people start on is one of THIS org's usable nets, or none.
        if (Object.hasOwn(safeConfig, 'channelName')) {
            safeConfig.channelName = await checkStartNet(organizationId, safeConfig.channelName);
        }
        if (Object.hasOwn(safeConfig, 'pttKey')) safeConfig.pttKey = checkPttKey(safeConfig.pttKey);
    }
    const mergedConfig: Record<string, unknown> = { ...decryptedExisting, ...safeConfig };
    // A cleared push-to-talk key leaves the blob (the org default goes back to the dock's own).
    if (Object.hasOwn(safeConfig, 'pttKey') && safeConfig.pttKey === undefined) delete mergedConfig.pttKey;
    const encryptedConfig = { ...unopened, ...encryptConfigSecrets('radioConfig', mergedConfig) };
    const write = async (): Promise<void> => {
        try {
            const { error } = await supabase.from('settings').upsert({ organization_id: organizationId, key: 'radioConfig', value: encryptedConfig }, { onConflict: 'organization_id,key' });
            handleSupabaseError({ error, message: 'Failed to update radio config' });
        } finally {
            // The LiveKit door holds every org's LiveKit settings in memory: this org's next delivery reads them again, even after
            // an error, which may still have landed.
            forgetLiveKitDoor(organizationId);
        }
    };
    // A save that names the project (its API key or URL) is refused when another org holds the same one, before anything is written.
    // The check and the write take turns per host, so two orgs saving one new project at once cannot both land.
    const host = liveKitHostOf(mergedConfig.url);
    if (opts.allowCredentials && (Object.hasOwn(safeConfig, 'apiKey') || Object.hasOwn(safeConfig, 'url')) && host !== null) {
        const held = await withShortLease(liveKitProjectHoldKey(host), async () => {
            await assertLiveKitProjectFree(organizationId, mergedConfig.apiKey, mergedConfig.url);
            await write();
        }, { holdSeconds: 30, tries: 20, waitMs: 250 });
        if (!held.held) {
            throw held.why === 'busy'
                ? new PlatformRefusal(LIVEKIT_PROJECT_BUSY_WORDS, { httpStatus: 409, clientCode: 'LIVEKIT_PROJECT_BUSY' })
                : new PlatformRefusal(LIVEKIT_PROJECT_UNREAD_WORDS, { httpStatus: 503, clientCode: 'LIVEKIT_PROJECT_UNREAD' });
        }
    } else {
        await write();
    }
    broadcastSettingsUpdate(organizationId);
};
// Star Comms shard config (Owner API key + shard base URL). Owner-only write path
// (portal org:update_setting). Mirrors updateRadioConfig's merge-decrypt-encrypt
// so a partial save can't wipe the apiKey, and ADDS an SSRF validation of the
// org-supplied baseUrl (rejected unless a public https FQDN) — the key is fetched
// against this URL server-side, so an unvalidated host is an SSRF primitive.
export const updateStarCommsConfig = async (config: Record<string, unknown>, organizationId?: string) => {
    if (!organizationId) throw new Error('updateStarCommsConfig: organizationId is required');
    // Validate the base URL BEFORE persisting (re-validated again on every outbound
    // call in lib/ssrfGuard.safeShardFetch — DNS can change between save and use).
    if (config.baseUrl !== undefined && config.baseUrl !== '') {
        config = { ...config, baseUrl: assertPublicShardUrl(config.baseUrl) };
    }
    let existingQuery = supabase.from('settings').select('value').eq('key', 'starCommsConfig');
    if (organizationId) existingQuery = existingQuery.eq('organization_id', organizationId);
    const { data: existing, error: readError } = await existingQuery.maybeSingle();
    // Fail closed (see updateDiscordSettings): never merge onto {} because the read failed.
    handleSupabaseError({ error: readError, message: 'Failed to read Star Comms config' });
    const { opened: decryptedExisting, unopened } = openConfigSecrets('starCommsConfig', existing?.value);
    const mergedConfig = { ...decryptedExisting, ...config };
    const encryptedConfig = { ...unopened, ...encryptConfigSecrets('starCommsConfig', mergedConfig) };

    const { error } = await supabase.from('settings').upsert({ organization_id: organizationId, key: 'starCommsConfig', value: encryptedConfig }, { onConflict: 'organization_id,key' });
    handleSupabaseError({ error, message: 'Failed to update Star Comms config' });
    broadcastSettingsUpdate(organizationId);
};
/** Cap on featuredPageIds — the wiki home panel renders a short list, not a feed. */
const MAX_FEATURED_WIKI_PAGES = 24;

/** The home save names a page that is missing, another org's or one the saver may not read. */
export const WIKI_HOME_PAGE_GONE_WORDS = 'A page you chose for the wiki home is not available.';
/** Start here is an onboarding page (asked only of a page the saver may read). */
export const WIKI_START_HERE_TEMPLATE_WORDS = 'Start here must be an onboarding page.';
/** The home is the Wiki's; with the module off nothing of it is written. */
export const WIKI_OFF_WORDS = 'Wiki is not enabled for this organization.';

/**
 * Each page id the home save was sent, as this org's page the saver may read (the gate in SQL), else one refusal for
 * missing, another org's and unreadable alike (WIKI_HOME_PAGE_GONE_WORDS, before anything is written).
 */
async function assertWikiHomePagesReadable(organizationId: string, writer: WikiViewerCtx, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const readable = await readableWikiPageIds(organizationId, writer, ids);
    if (ids.some((id) => !readable.has(id))) {
        throw new SecurityDenial(WIKI_HOME_PAGE_GONE_WORDS, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: writer.id ?? undefined } });
    }
}

/** Bound on the caller-controlled key names the dropped-field warning may log. */
const MAX_LOGGED_DROPPED_KEYS = 10;

// The public page's About is saved on Identity (lib/db/brandIdentity.ts): 4,000 characters of plain text, its document at
// most ABOUT_DOC_MAX (lib/brandIdentity.ts).

/**
 * Structural equality by JSON serialisation — NOT canonicalised: key order is part of
 * the comparison. Used ONLY to recognise a value the client read from us and handed
 * straight back untouched (see updateWikiHomeConfig), where order IS preserved,
 * because the client re-serialises the object it parsed out of our own response. A
 * false negative merely routes the value through the normal sanitise path, so this
 * fails in the safe direction and does not need to be exhaustive.
 */
const isSameJson = (a: unknown, b: unknown): boolean => {
    try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
};

/**
 * Wiki home page config. welcomeContent is a Tiptap document authored by an admin
 * and fanned out to every member holding wiki:view (it rides the settings blob —
 * see the WIKI_GATED_SETTINGS entry in api/query.ts), so it MUST go through the
 * same sanitizer as wiki page bodies. Previously the whole client blob was
 * persisted verbatim: arbitrary nodes/marks and javascript:/data: URLs survived to
 * every reader, and unknown top-level keys were silently stored.
 *
 * NOTE — this now calls normalizeDocMediaForStorage, matching lib/db/wiki.ts and the
 * government writers, because the missing half finally exists: signWikiHomeMedia runs
 * on the read path in api/query.ts, immediately after projectBundleForViewer applies
 * the wiki:view gate. Until then the two halves were unpaired and normalising alone
 * would have stored keys nothing ever signed.
 *
 * What the pairing fixes: the wiki-home editor passes uploadFeature="wiki", which
 * lib/storage.ts puts in the PRIVATE bucket, and the editor inserts uploadOrgMedia's
 * SIGNED url. That url was persisted verbatim with a 30-minute TTL and nothing ever
 * re-signed it, so every image uploaded through this editor was permanently dead half
 * an hour later. Storing the durable KEY and signing on read is the same store-key /
 * sign-on-read contract wiki page bodies have always had.
 *
 * No backfill migration: classifyOrgMediaRef parses a signed URL structurally and does
 * not look at its expiry, so an already-stored EXPIRED url still resolves to its key —
 * the read signer mints a fresh url for it, and the next save rewrites the row to the
 * key. Old content heals on both paths without touching the database.
 *
 * NOTE 2 — an UNCHANGED welcomeContent is written back untouched, never re-run
 * through the sanitiser. None of the three client save paths edits one field: they
 * all POST `{...config, <the one field>}` (WikiHomePage.tsx — handleSaveWelcome,
 * handleSaveFeatured, and the hideRecentlyUpdated checkbox), so a
 * featured-page change or a checkbox tick hands us back the whole stored document.
 * Re-sanitising on those saves silently MUTATES content nobody touched. The original
 * example was a stored `youtu.be` embed, which the sanitiser DELETED because that host
 * is not on ALLOWED_IFRAME_HOSTS — ticking "Hide Recently Updated" would take the
 * org's welcome video with it, 200 OK and no error. normalizeEmbedSrc has since retired
 * that particular case (a share link is now canonicalised rather than dropped), but the
 * hazard is unchanged and now broader: the sanitiser is a node/URL POLICY, and every
 * policy it applies — a dropped unknown node from a pre-validation blob, a rewritten
 * embed src — is a mutation the user did not ask for. Same for assertDocImageCap: an
 * org over the 50-image cap could no longer save the OTHER two fields. Comparing against the stored value is how the server distinguishes "I
 * edited the doc" from "I ticked a checkbox". This weakens nothing — the passthrough
 * can only re-store bytes that are already stored and already being served; a real
 * edit takes the sanitise path below. Content written before this function gained a
 * sanitiser therefore stays as-is until someone genuinely edits it, which is exactly
 * where a write-side fix leaves it anyway.
 */
/**
 * `tables`: a table over the bound is refused at a member's save ('refuse', the default) and held at an import ('hold'), as a
 * page's is. Only server code sets it: the action passes three arguments.
 */
export const updateWikiHomeConfig = async (config: Partial<WikiHomeConfig>, organizationId?: string, writer?: WikiViewerCtx | null, opts: { tables?: TableBound } = {}) => {
    if (!organizationId) throw new Error('updateWikiHomeConfig: organizationId is required');
    if (!config || typeof config !== 'object') throw new Error('Invalid wiki home config payload');
    // Refused while the Wiki is off (the `admin:` action is outside the `wiki:` namespace's feature gate).
    if (!(await isModuleOn(organizationId, 'wiki'))) throw new Error(WIKI_OFF_WORDS);
    // The saver as the gate reads them; none reads as level 0 holding nothing (fail closed).
    const saver: WikiViewerCtx = writer ?? {};

    // The stored blob, so an untouched round-trip is recognisable (NOTE 2 above).
    // FAIL CLOSED on a read error rather than discarding it: a `stored` we could not
    // read makes every field look edited, which silently re-enables the exact
    // sanitise-what-nobody-touched data loss this read exists to prevent. Refusing the
    // save surfaces a retryable error instead of quietly rewriting the org's content.
    const { data: existingRow, error: existingError } = await supabase.from('settings')
        .select('value')
        .eq('organization_id', organizationId)
        .eq('key', 'wikiHomeConfig')
        .maybeSingle();
    handleSupabaseError({ error: existingError, message: 'Failed to read the current wiki home config' });
    const stored = (existingRow?.value ?? {}) as Partial<WikiHomeConfig>;

    // Allowlist REBUILD (not a spread), so an unknown key cannot be persisted. Unlike
    // updatePublicPageConfig this DROPS + logs rather than throwing: the wiki home
    // editor round-trips the whole stored blob on every save ({...config, welcomeContent}
    // — WikiHomePage.tsx handleSaveWelcome / handleSaveFeatured / the hideRecentlyUpdated
    // checkbox), so throwing on an unknown key would make an org
    // whose stored config has drifted permanently unable to save anything. The rebuild
    // below is what provides the security; the throw would only add a brick.
    const allowedKeys = new Set(['welcomeContent', 'featuredPageIds', 'hideRecentlyUpdated', 'startHerePageId']);
    const droppedKeys = Object.keys(config).filter((k) => !allowedKeys.has(k));
    if (droppedKeys.length > 0) {
        // BOUNDED. The key set is entirely caller-supplied, so logging the raw array
        // hands any authed holder of this permission an unbounded write into the log
        // sink. Count plus a short, length-capped sample is all an operator needs.
        log.warn('wikiHomeConfig: dropped unknown fields', {
            organizationId,
            droppedCount: droppedKeys.length,
            droppedSample: droppedKeys.slice(0, MAX_LOGGED_DROPPED_KEYS).map((k) => k.slice(0, 64)),
        });
    }

    const safeConfig: Partial<WikiHomeConfig> = {};

    // A save writes only the keys it sends; a key it leaves out stays as stored (the welcome words and the display option
    // here, the featured list and Start here below). A saver holding wiki:edit_page without wiki:view is sent no home config
    // at all, and the welcome now rides the home's own read, so a save of one field from a config that does not carry the
    // others never wipes them. null clears the welcome; undefined keeps it.
    if (config.welcomeContent === undefined && stored.welcomeContent !== undefined && stored.welcomeContent !== null) {
        safeConfig.welcomeContent = normalizeDocMediaForStorage(organizationId, stored.welcomeContent, WIKI_MEDIA);
    }
    if (config.hideRecentlyUpdated === undefined && stored.hideRecentlyUpdated !== undefined) {
        safeConfig.hideRecentlyUpdated = !!stored.hideRecentlyUpdated;
    }

    if (config.welcomeContent !== undefined && config.welcomeContent !== null) {
        const raw: unknown = config.welcomeContent;
        // BUDGET FIRST. The comparison below walks RAW client JSON through
        // normalizeDocMediaForStorage — plain recursion — and it has to run BEFORE
        // sanitizeTiptapJson, because sanitising first would call an untouched legacy
        // document "edited" (NOTE 2). So this is the one path in the tree where the
        // sanitiser's own depth/node budget cannot protect the walk, and any
        // `wiki:edit_page` holder could post a deeply nested document and get a
        // stack-overflow RangeError out of the data layer. Measure it iteratively
        // first; the check is the same two limits sanitizeNode enforces.
        assertTiptapWalkBudget(raw);
        // Compare NORMALISED docs, never raw bytes. The read path hands the client
        // freshly-signed URLs while the row holds durable KEYS, so a byte comparison
        // would call EVERY round-trip an edit and re-sanitise content nobody touched —
        // reintroducing the exact data loss NOTE 2 exists to prevent, as a side effect
        // of its own fix, and invisibly: a signed url differs from the stored key on
        // every single save. Normalising both sides collapses them to the same keys.
        const storedNormalized = stored.welcomeContent === undefined
            ? undefined
            : normalizeDocMediaForStorage(organizationId, stored.welcomeContent, WIKI_MEDIA);
        if (storedNormalized !== undefined && isSameJson(normalizeDocMediaForStorage(organizationId, raw, WIKI_MEDIA), storedNormalized)) {
            // Untouched round-trip (NOTE 2) — re-store what is already there. The
            // sanitiser and the image cap are both deliberately skipped: neither can
            // improve on a value we are writing back unchanged, and both would instead
            // damage or refuse a save that edits a DIFFERENT field.
            //
            // The NORMALISED form is written rather than the stored bytes: it is derived
            // solely from what is already persisted, so no client content can enter here,
            // and it lazily converts a legacy signed url into the durable key. That is
            // what removes the need for a backfill migration.
            safeConfig.welcomeContent = storedNormalized;
        } else {
            // sanitizeTiptapJson THROWS on an object whose type !== 'doc'. The stored
            // legacy blob no longer reaches here (an unchanged one takes the branch
            // above), but a non-doc still arrives on a FIRST save against an org with
            // nothing stored, and from any caller that is not the editor — the import
            // bundle, or a hand-rolled request. Coerce rather than throw: a non-doc
            // value was never renderable Tiptap, and a throw here fails a save whose
            // other two fields are perfectly valid. A plain string already coerces
            // inside sanitizeTiptapJson without throwing.
            const isDoc = typeof raw === 'object' && (raw as { type?: unknown }).type === 'doc';
            // 'wiki' mode — same allowlist the wiki page bodies this sits alongside use.
            // Sanitise first, THEN normalise: sanitizeTiptapJson decides which nodes and
            // URLs may exist at all, and normalizeDocMediaForStorage only rewrites the
            // image srcs that survived it (own-org private ref -> key, another org's ->
            // dropped, external -> untouched). An own-org bare key (an import bundle's) passes
            // the sanitiser as itself (sanitizeDocKeepingOwnMedia); it has no policy for any other.
            const cleaned = isDoc
                // The Wiki's folder only, and a picture new to the home only when the saver (or the importer) uploaded it.
                ? bindDocMediaToSaver(organizationId, normalizeDocMediaForStorage(organizationId, sanitizeDocKeepingOwnMedia(organizationId, raw, 'wiki', opts.tables ?? 'refuse', WIKI_MEDIA), WIKI_MEDIA), saver.id, stored.welcomeContent)
                : { type: 'doc', content: [] };
            assertDocImageCap(cleaned);
            safeConfig.welcomeContent = cleaned;
        }
    }

    if (config.featuredPageIds !== undefined) {
        // A reader is sent only the featured pages they may read (wikiHomeForReader), so the editor's list is measured
        // against THAT, and a page the writer was never shown is kept where an edit would otherwise drop it. The import
        // passes its importer as the writer; a caller with none is measured as level 0 holding nothing.
        const storedIds: unknown[] = Array.isArray(stored.featuredPageIds) ? stored.featuredPageIds : [];
        const shownToWriter = (await wikiHomeForReader(organizationId, saver, { featuredPageIds: storedIds })).featuredPageIds;
        const unseen = storedIds.filter((id): id is string => typeof id === 'string' && !shownToWriter.includes(wikiPageIdOf(id) ?? ''));
        const untouched = stored.featuredPageIds !== undefined && isSameJson(config.featuredPageIds, shownToWriter);
        if (untouched) {
            // Untouched round-trip — NOTE 2 applies to this field EXACTLY as it does to
            // welcomeContent, and for the same reason: the same three save paths carry
            // this array back on a save that never touched it. Clamping here would
            // silently DELETE entries 25+ from an org that accumulated them before the
            // cap existed — a lossy write, which is strictly worse than the refusal it
            // replaced. Only a genuine edit to the list is clamped.
            safeConfig.featuredPageIds = stored.featuredPageIds;
        } else {
            // CLAMP + log on a genuine edit, never throw for the cap. Throwing would block
            // the one action that fixes an over-cap list — removing an entry is itself an
            // edit, and it arrives still over the cap. Clamping always converges downward. A
            // repeat drops. The editor enforces the cap too (WikiHomePage.tsx), which is
            // where the user-visible message belongs; this is the server boundary behind it.
            // Every page the edit keeps is this org's and one the saver may read, else ONE
            // refusal for missing, foreign and unreadable alike; the client is only ever
            // sent readable ids, so only a hand-made list, or a page deleted or reclassified
            // since the editor read it, meets it.
            const rawIds = Array.isArray(config.featuredPageIds) ? config.featuredPageIds : [];
            const featuredPageIds: string[] = [];
            const seen = new Set<string>();
            let dropped = 0;
            for (const raw of rawIds) {
                const id = wikiPageIdOf(raw);
                if (!id) throw new SecurityDenial(WIKI_HOME_PAGE_GONE_WORDS, { auditEvent: 'authz.cross_org.denied', fields: { organizationId } });
                if (seen.has(id)) { dropped += 1; continue; }
                if (featuredPageIds.length >= MAX_FEATURED_WIKI_PAGES) { dropped += 1; continue; }
                seen.add(id);
                featuredPageIds.push(id);
            }
            await assertWikiHomePagesReadable(organizationId, saver, featuredPageIds);
            if (dropped > 0) log.warn('wikiHomeConfig: dropped featured page ids', { organizationId, kept: featuredPageIds.length, dropped });
            for (const id of unseen) if (!seen.has(wikiPageIdOf(id) ?? id)) featuredPageIds.push(id);
            safeConfig.featuredPageIds = featuredPageIds;
        }
    } else if (stored.featuredPageIds !== undefined) {
        // Left out, the list stays as stored (a save that names no featured page, as an import's home config may, never
        // drops one, least of all one its saver was never shown).
        safeConfig.featuredPageIds = stored.featuredPageIds;
    }

    if (config.hideRecentlyUpdated !== undefined) safeConfig.hideRecentlyUpdated = !!config.hideRecentlyUpdated;

    // Start here, one onboarding page. Left out, the stored one stays (a saver never shown it sends none: the reader's
    // copy leaves the key out, wikiHomeForReader). Sent back as stored by a saver who may read it, kept as it is (NOTE 2:
    // a save of another field is never refused for it). Cleared (null or empty) only when the saver may read the stored
    // one, so a page they were never shown is kept, as Featured keeps one. Any other value, the stored id sent by a saver
    // who may not read it among them (a guess of it answers as any other id), is a page this org holds and the saver may
    // read (one refusal for missing, foreign and unreadable, as above), and then an onboarding page (asked only then).
    const storedStart = wikiPageIdOf(stored.startHerePageId);
    const shownStart = storedStart !== null && config.startHerePageId !== undefined
        && (await readableWikiPageIds(organizationId, saver, [storedStart])).has(storedStart);
    if (config.startHerePageId === undefined || (shownStart && wikiPageIdOf(config.startHerePageId) === storedStart)) {
        if (storedStart !== null) safeConfig.startHerePageId = storedStart;
    } else if (config.startHerePageId === null || config.startHerePageId === '') {
        if (storedStart !== null && !shownStart) safeConfig.startHerePageId = storedStart;
    } else {
        const start = wikiPageIdOf(config.startHerePageId);
        if (!start) throw new SecurityDenial(WIKI_HOME_PAGE_GONE_WORDS, { auditEvent: 'authz.cross_org.denied', fields: { organizationId } });
        await assertWikiHomePagesReadable(organizationId, saver, [start]);
        const { data: startRow, error: startError } = await supabase.from('wiki_pages').select('template').eq('id', start).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error: startError, message: 'Failed to read the Start here page' });
        if (startRow?.template !== 'onboarding') throw new Error(WIKI_START_HERE_TEMPLATE_WORDS);
        safeConfig.startHerePageId = start;
    }

    const { error } = await supabase.from('settings').upsert({ organization_id: organizationId, key: 'wikiHomeConfig', value: safeConfig }, { onConflict: 'organization_id,key' });
    handleSupabaseError({ error, message: 'Failed to update wiki home config' });
    broadcastSettingsUpdate(organizationId);
    // The welcome rides the home's own read (`wiki_home`, signed there): an open home re-reads it on the home part.
    broadcastToOrg(organizationId, 'wiki_update', wikiUpdatePayload('home'));
};

const PUBLIC_LINK_URL_RE = /^(https:\/\/|discord:\/\/)/i;

// Local alias — behaves the same as the shared helper. Retained as a named
// import site so existing call-sites in this file don't move.
const stripHtml = sharedStripHtml;

/** The page's identity fields are saved on Identity alone: a differing one sent here is refused. */
export const PUBLIC_PAGE_IDENTITY_ELSEWHERE_WORDS = 'Name, logo, banner, tagline, About, tags, recruiting and links are saved on Branding › Identity now. Reload the page and save again.';

/**
 * `admin:update_public_page_config` (admin:config:branding): the page's OWN keys (`enabled`, `listed`, `purpose`, `referral`, `modules`, `featuredTestimonialIds`), merged onto
 * the stored blob by the revision compare-and-set; each one ABSENT keeps its stored value, so a save of one card never unpublishes the page. `enabled` and `listed` are two
 * decisions: neither moves the other. The identity keys are Identity's (admin:update_branding_identity): one equal to stored is dropped, one that differs is refused in words
 * with nothing written (an old tab's whole blob is judged, never thrown as unknown). `profileImageUrl` (retired), `aboutPlain` (the server's) and `rev` in a payload are
 * ignored.
 */
export const updatePublicPageConfig = async (config: Record<string, unknown>, organizationId?: string) => {
    if (!organizationId) throw new Error('updatePublicPageConfig: organizationId is required');
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid public page config payload');

    // Whitelist top-level keys to prevent silent field injection.
    const ownKeys = ['enabled', 'listed', 'purpose', 'referral', 'modules', 'featuredTestimonialIds'];
    const ignoredKeys = ['profileImageUrl', 'aboutPlain', 'rev'];
    const allowedKeys = new Set([...ownKeys, ...PAGE_IDENTITY_KEYS, ...ignoredKeys]);
    for (const k of Object.keys(config)) {
        if (!allowedKeys.has(k)) throw new Error(`Unknown public page config field: ${k}`);
    }

    // Each own key judged only when sent; an absent one keeps what is stored.
    const change: Record<string, unknown> = {};
    if ('enabled' in config) change.enabled = config.enabled === true;
    // An unknown purpose is refused, an empty one is the service default.
    if ('purpose' in config) change.purpose = validatePublicPagePurpose(config.purpose);
    // Off by default, always the org's call. Stored as given; the projection only shows it
    // where the purpose answers work, so switching purpose and back loses nothing.
    if ('referral' in config) change.referral = config.referral === true;
    if ('modules' in config) {
        const modulesIn = (config.modules && typeof config.modules === 'object' ? config.modules : {}) as Record<string, unknown>;
        change.modules = {
            stats: !!modulesIn.stats,
            testimonials: !!modulesIn.testimonials,
            services: !!modulesIn.services,
            links: !!modulesIn.links,
        };
    }
    if ('featuredTestimonialIds' in config) {
        const rawIds = Array.isArray(config.featuredTestimonialIds) ? config.featuredTestimonialIds : [];
        if (rawIds.length > 6) throw new Error('At most 6 featured testimonials are allowed');
        const featuredTestimonialIds: string[] = [];
        const seenIds = new Set<string>();
        for (const id of rawIds) {
            if (typeof id !== 'string' || !id) throw new Error('Invalid testimonial id');
            if (seenIds.has(id)) throw new Error('Featured testimonials must be unique');
            seenIds.add(id);
            featuredTestimonialIds.push(id);
        }
        // Defence-in-depth: confirm each featured id belongs to THIS org and is a rated request with feedback.
        // Protects against a crafted payload that adds another org's testimonial via id injection.
        if (featuredTestimonialIds.length > 0) {
            const { verifyFeaturedTestimonialIdsBelongToOrg } = await import('./public.js');
            const check = await verifyFeaturedTestimonialIdsBelongToOrg(organizationId, featuredTestimonialIds);
            if (!check.ok) {
                throw new Error(`Featured testimonial ids do not belong to your organization or are not rated with feedback: ${check.invalidIds.join(', ')}`);
            }
        }
        change.featuredTestimonialIds = featuredTestimonialIds;
    }

    await writeSettingsBlobAtRev(organizationId, 'publicPageConfig', async (stored) => {
        // A stale tab's identity keys: the same as stored is no change; another value is Identity's to save.
        for (const key of PAGE_IDENTITY_KEYS) {
            if (key in config && !sameStoredValue(config[key], stored[key])) {
                throw refusedDenial(PUBLIC_PAGE_IDENTITY_ELSEWHERE_WORDS, {
                    auditEvent: 'public_face.write.refused', httpStatus: 409, clientCode: 'BRANDING_IDENTITY_ELSEWHERE', fields: { organizationId },
                });
            }
        }
        const next: Record<string, unknown> = { ...stored, ...change };
        const enabled = next.enabled === true;
        next.enabled = enabled;
        // Two switches, two decisions: the page off leaves the listing as it is, and a listing with the page off points
        // strangers at the org's sign-in door. Judged exactly, never trusted.
        const listed = 'listed' in config ? config.listed === true : stored.listed === true;
        next.listed = listed;
        // `listed` is the public rung's switch, and stepping onto it needs the in-app rung (our card listed to other orgs)
        // under it while Alliances is on. Refused in words when this write turns it on over an unlisted card; a page already
        // listed keeps saving, and nothing here ever lists the card.
        await assertPublicRungStep(organizationId, listed);
        return next;
    });
    await afterBrandingWrite(organizationId, { partners: false });
};

/** One of the four purposes, the service default when absent, refused otherwise. */
function validatePublicPagePurpose(raw: unknown): PublicPagePurpose {
    if (raw === undefined || raw === null || raw === '') return DEFAULT_PUBLIC_PAGE_PURPOSE;
    if (typeof raw === 'string' && (PUBLIC_PAGE_PURPOSES as readonly string[]).includes(raw)) return raw as PublicPagePurpose;
    throw new Error('Unknown public page purpose');
}

/**
 * The non-secret aiConfig keys any caller may write (types.ts AIConfig minus the key). `enabled` is
 * the tenant's own switch (components/views/admin/console/connections/AiPage.tsx) and the gate
 * lib/ai.ts honours; `model` is the Gemini model it calls; `provider` is stamped by org provisioning
 * and read by nothing yet.
 */
const AI_CONFIG_WRITABLE_KEYS = ['enabled', 'model', 'provider'] as const;

export const updateAIConfig = async (
    config: Record<string, unknown>,
    organizationId?: string,
    /**
     * The tenant RPC (admin:update_ai_config) must never pass it — the tenant AI tab
     * tells admins the key "is managed via the Organization Portal", and this is what
     * makes that true. Mirrors updateDiscordSettings / updateRadioConfig.
     */
    opts: { allowCredentials?: boolean } = {},
) => {
    if (!organizationId) throw new Error('updateAIConfig: organizationId is required');
    const { apiKey, ...rest } = config;
    // Only a listed model is ever saved: the id goes into the address the assistant is called at.
    if (Object.hasOwn(rest, 'model') && !isSupportedGeminiModel(rest.model)) throw new BadRequest('Pick one of the listed models.');

    const { data: existing, error: readError } = await supabase.from('settings').select('value').eq('key', 'aiConfig').eq('organization_id', organizationId).maybeSingle();
    // Fail closed: a read that errors must not become a {} base — that is a replace again,
    // dropping the tenant's model on a transient blip with nothing surfaced.
    handleSupabaseError({ error: readError, message: 'Failed to read AI config' });
    const existingValue = existing?.value && typeof existing.value === 'object' && !Array.isArray(existing.value) ? (existing.value as Record<string, unknown>) : {};
    const safeConfig: Record<string, unknown> = {};
    for (const key of AI_CONFIG_WRITABLE_KEYS) {
        if (Object.hasOwn(rest, key)) safeConfig[key] = rest[key];
    }
    const mergedConfig = { ...existingValue, ...safeConfig };
    const { error } = await supabase.from('settings').upsert({ organization_id: organizationId, key: 'aiConfig', value: mergedConfig }, { onConflict: 'organization_id,key' });
    handleSupabaseError({ error, message: 'Failed to update AI config' });

    // The key lives in its own settings row, encrypted at rest.
    if (apiKey && opts.allowCredentials) {
        const encryptedKey = encryptSecret(apiKey as string);
        const { error: keyError } = await supabase.from('settings').upsert({ organization_id: organizationId, key: 'geminiKey', value: encryptedKey }, { onConflict: 'organization_id,key' });
        handleSupabaseError({ error: keyError, message: 'Failed to update Gemini API Key' });
    }

    broadcastSettingsUpdate(organizationId);
};

export const updateHRConfig = async (config: HRConfig, organizationId?: string) => {
    if (!organizationId) throw new Error('updateHRConfig: organizationId is required');
    const { error } = await supabase.from('settings').upsert({ organization_id: organizationId, key: 'hrConfig', value: config }, { onConflict: 'organization_id,key' });
    handleSupabaseError({ error, message: 'Failed to update HR config' });
    broadcastSettingsUpdate(organizationId);
};

/** The words a malformed Government switch is refused with (400, nothing read, paused or saved). */
export const GOVERNMENT_SWITCH_WORDS = 'Choose on or off for Government. Nothing was saved.';

/**
 * The stored governmentsConfig is BUILT from its known keys, never the client's blob as sent. Every reader
 * (governmentEnabledOf, the client's governmentsFeatureConfig, the release notices, the sweeps, 030's SQL) reads `enabled`
 * alone, so that is the whole value; any other key is dropped. `enabled` must be a boolean: anything else ("true", 1, a
 * missing key, a config that is not an object) is a 400 in words, never a quiet switch-off.
 */
export function governmentsConfigToStore(config: unknown): GovernmentsFeatureConfig {
    if (config === null || typeof config !== 'object' || Array.isArray(config)) throw new BadRequest(GOVERNMENT_SWITCH_WORDS);
    const enabled = (config as { enabled?: unknown }).enabled;
    if (typeof enabled !== 'boolean') throw new BadRequest(GOVERNMENT_SWITCH_WORDS);
    return { enabled };
}

/** The words a malformed chamber layout save is refused with (400, nothing read or saved). */
export const CHAMBER_LAYOUT_WORDS = 'Choose one of the four layouts for each chamber. Nothing was saved.';
/** The words a layout save is refused with when the switch moved under it, or Government is off (409, nothing saved). */
export const CHAMBER_LAYOUT_MOVED_WORDS = 'Government changed while you saved. Nothing was saved. Try again.';
/** The words a layout save is refused with when a chamber it names has been abolished (409, nothing saved). */
export const CHAMBER_ABOLISHED_WORDS = 'That chamber has been abolished. Nothing was saved.';

/** The words a switch save is refused with when the row could not be read (nothing paused or saved). */
export const GOVERNMENT_SWITCH_UNREAD_WORDS = "Couldn't load the Government settings. Nothing was saved. Try again.";
/** The words a switch save is refused with when another save landed between its read and its write twice (409). */
export const GOVERNMENT_SWITCH_CHANGED_WORDS = 'The Government settings changed while you saved. Nothing was saved. Try again.';

/** A save that sends the chamber layouts alone (no `enabled`): the switch is left exactly as it stands. */
const isLayoutsOnly = (sent: unknown): sent is { chamberLayouts: unknown } =>
    sent !== null && typeof sent === 'object' && !Array.isArray(sent) && 'chamberLayouts' in sent && !('enabled' in sent);

/**
 * The government chamber: each chamber's layout, saved into the same `governmentsConfig` row through the switch's own
 * action and gate (`gov:update_feature_config`, gov:admin), no migration. The map is judged strictly (a branch id to one of
 * four words, else 400 in words), every branch it names must be one of THIS org's live branches, and the switch is never
 * moved by it: the row is updated only while its `enabled` is still the one read, else 409 in words. The map sent holds the
 * chambers changed: it is laid over the layouts stored (those of chambers still standing), so a save of one chamber never
 * sends another's back. The write lands only over the row as read: a save that lost the row to another runs once more on
 * what that one wrote, and a second loss is the same 409 in words.
 */
async function saveChamberLayouts(raw: unknown, organizationId: string): Promise<{ chamberLayouts: Record<string, ChamberLayout> }> {
    const sent = chamberLayoutsToStore(raw);
    if (!sent) throw new BadRequest(CHAMBER_LAYOUT_WORDS);
    let layouts: Record<string, ChamberLayout> | null = null;
    for (let attempt = 0; attempt < 2 && layouts === null; attempt += 1) layouts = await saveChamberLayoutsOnce(sent, organizationId);
    if (layouts === null) {
        throw refusedDenial(CHAMBER_LAYOUT_MOVED_WORDS, { auditEvent: 'gov.chamber_layouts.refused', httpStatus: 409, clientCode: 'GOVERNMENT_MOVED', fields: { organizationId } });
    }
    // No settings_update: the layouts never ride the settings bundle (governmentsConfigOf reads `enabled` alone), so every
    // member's tab re-reading `main` would buy nothing. Every open bill page and console re-reads the government bundle on the
    // staff signal (lazy: system.ts sits under the barrel).
    try {
        const { broadcastGovernmentUpdate } = await import('./government/internal.js');
        broadcastGovernmentUpdate(organizationId, 'structure');
    } catch (err) {
        log.warn('chamber layouts: the government signal was not sent', { organizationId, err });
    }
    return { chamberLayouts: layouts };
}

/** One attempt at a layouts save: the layouts written, or null when another save moved the row since it was read. */
async function saveChamberLayoutsOnce(sent: Record<string, ChamberLayout>, organizationId: string): Promise<Record<string, ChamberLayout> | null> {
    const prior = await supabase.from('settings').select(SETTINGS_REV_SELECT)
        .eq('organization_id', organizationId).eq('key', 'governmentsConfig').maybeSingle();
    handleSupabaseError({ error: prior.error, message: 'Could not read the Government switch.' });
    if (!prior.data || !governmentEnabledOf(prior.data.value)) {
        throw refusedDenial(CHAMBER_LAYOUT_MOVED_WORDS, { auditEvent: 'gov.chamber_layouts.refused', httpStatus: 409, clientCode: 'GOVERNMENT_MOVED', fields: { organizationId } });
    }
    const stored = chamberLayoutsOf((prior.data.value as { chamberLayouts?: unknown } | null)?.chamberLayouts);
    const sentIds = Object.keys(sent).map(Number);
    const ids = [...new Set([...sentIds, ...Object.keys(stored).map(Number)])];
    const live = new Set<number>();
    if (ids.length > 0) {
        const { data: branches, error } = await supabase.from('government_branches').select('id')
            .eq('organization_id', organizationId).is('archived_at', null).in('id', ids).order('id').limit(ids.length);
        handleSupabaseError({ error, message: 'Could not read the chambers.' });
        for (const b of (branches ?? []) as Array<{ id: number }>) live.add(b.id);
    }
    const notLive = sentIds.filter((id) => !live.has(id));
    if (notLive.length > 0) {
        // A chamber of this org abolished since the page read it is a 409 in words with its own audit event; only a branch of
        // another org, or of none, is the cross-org denial.
        const { data: ours, error: oursError } = await supabase.from('government_branches').select('id')
            .eq('organization_id', organizationId).in('id', notLive).order('id').limit(notLive.length);
        handleSupabaseError({ error: oursError, message: 'Could not read the chambers.' });
        const abolished = new Set(((ours ?? []) as Array<{ id: number }>).map((b) => b.id));
        const foreign = notLive.filter((id) => !abolished.has(id));
        if (foreign.length > 0) {
            throw new SecurityDenial('That chamber is not in this government. Nothing was saved.', {
                auditEvent: 'authz.cross_org.denied', fields: { organizationId, branchIds: foreign.slice(0, 10) },
            });
        }
        throw refusedDenial(CHAMBER_ABOLISHED_WORDS, {
            auditEvent: 'gov.chamber_layouts.abolished', httpStatus: 409, clientCode: 'CHAMBER_ABOLISHED', fields: { organizationId, branchIds: notLive.slice(0, 10) },
        });
    }
    const layouts: Record<string, ChamberLayout> = {};
    for (const [id, layout] of Object.entries(stored)) if (live.has(Number(id))) layouts[id] = layout;
    Object.assign(layouts, sent);
    // Written only while the switch still reads on and no other save has landed since the read: a switch-off between the
    // read and this write is never undone by it, and another chamber's save is never sent back.
    const rev = settingsBlobOf(prior.data.value).rev;
    const value = { enabled: true, ...(Object.keys(layouts).length > 0 ? { chamberLayouts: layouts } : {}), rev: nextSettingsRev(rev) };
    const { data: wrote, error } = await onlyAtSettingsRev(supabase.from('settings').update({ value })
        .eq('organization_id', organizationId).eq('key', 'governmentsConfig').eq('value->>enabled', 'true'), settingsRevCheckOf(prior.data))
        .select('key');
    handleSupabaseError({ error, message: 'Failed to save the chamber layouts' });
    return wrote && wrote.length > 0 ? layouts : null;
}

/**
 * One attempt at a switch save: whether the switch moved, or null when another save moved the row since it was read
 * (nothing written). When the switch moves, the Government clock's line breaks HERE, before the new value is saved: the
 * next tick restarts it, so nothing that came due while the switch was the other way is advanced. A row that cannot be
 * read is refused in words before anything is paused or saved (a save never lands over a value it could not read, so the
 * chamber layouts beside it are never dropped). A failed pause throws before anything is saved.
 */
async function saveGovernmentSwitchOnce(config: GovernmentsFeatureConfig, organizationId: string): Promise<boolean | null> {
    const prior = await supabase.from('settings')
        .select(SETTINGS_REV_SELECT)
        .eq('organization_id', organizationId)
        .eq('key', 'governmentsConfig')
        .maybeSingle();
    if (prior.error) {
        log.warn('government switch: the settings row could not be read; nothing was saved', { organizationId, code: prior.error.code });
        throw new Error(GOVERNMENT_SWITCH_UNREAD_WORDS);
    }
    const moved = prior.data === null || governmentEnabledOf(prior.data.value) !== governmentEnabledOf(config);
    if (moved) {
        try {
            await pauseGovernmentClock(organizationId);
        } catch (err) {
            log.error('government switch: the clock could not be paused; nothing was saved', { organizationId, err });
            throw new Error('The Government switch was not saved. Try again.', { cause: err });
        }
    }
    // The chamber layouts ride the row beside the switch: a switch save keeps the ones stored.
    const stored = settingsBlobOf(prior.data?.value);
    const kept = chamberLayoutsOf(stored.chamberLayouts);
    const value = { ...config, ...(Object.keys(kept).length > 0 ? { chamberLayouts: kept } : {}), rev: nextSettingsRev(stored.rev) };
    const write = prior.data === null
        ? supabase.from('settings')
            .upsert({ organization_id: organizationId, key: 'governmentsConfig', value }, { onConflict: 'organization_id,key', ignoreDuplicates: true })
            .select('key')
        : onlyAtSettingsRev(supabase.from('settings').update({ value })
            .eq('organization_id', organizationId)
            .eq('key', 'governmentsConfig'), settingsRevCheckOf(prior.data))
            .select('key');
    const { data: wrote, error } = await write;
    handleSupabaseError({ error, message: 'Failed to update governments config' });
    return Array.isArray(wrote) && wrote.length > 0 ? moved : null;
}

export const updateGovernmentsConfig = async (sent: unknown, organizationId?: string) => {
    if (!organizationId) throw new Error('updateGovernmentsConfig: organizationId is required');
    if (isLayoutsOnly(sent)) return saveChamberLayouts(sent.chamberLayouts, organizationId);
    const config = governmentsConfigToStore(sent);
    const nowOn = governmentEnabledOf(config);
    // The write lands only over the row as read (its `rev`); a save that lost the row to another runs once more on what that
    // one wrote (the switch is moved again only if it still differs), and a second loss is a 409 in words.
    let moved: boolean | null = null;
    for (let attempt = 0; attempt < 2 && moved === null; attempt += 1) moved = await saveGovernmentSwitchOnce(config, organizationId);
    if (moved === null) {
        throw refusedDenial(GOVERNMENT_SWITCH_CHANGED_WORDS, { auditEvent: 'gov.switch.changed', httpStatus: 409, clientCode: 'SETTINGS_CHANGED', fields: { organizationId } });
    }
    // Keep the isGovernmentEnabled() cache honest so a just-flipped toggle takes
    // effect immediately for the dispatcher + query feature gates (mirrors
    // invalidateFeatureCache after an organizations.features write).
    invalidateGovernmentEnabledCache(organizationId);
    broadcastSettingsUpdate(organizationId);
    // Offices grant only while Government is on, so a move of the switch starts or stops every granting office's grants;
    // their holders' clients re-read themselves (by no id). Best-effort, never fails the save; lazy, as system.ts sits
    // under the barrel.
    if (moved) {
        try {
            const { tellOfficeGrantsOnGovernmentFlip } = await import('./officeGrants.js');
            await tellOfficeGrantsOnGovernmentFlip(organizationId, nowOn);
        } catch (err) {
            log.warn('government switch: office holders were not told', { organizationId, err });
        }
    }
    // Off: the open Government actions can no longer be done (every gov:* action 403s), so they
    // close as `system:closed`, and the elections and motions forget they were told — the first
    // tick after Government is back on tells the electoral officers again. Idempotent, and run on
    // every save that leaves Government off, so saving again finishes a switch-off that failed.
    if (!nowOn) {
        try {
            await closeGovernmentNoticesOnSwitchOff(organizationId);
        } catch (err) {
            log.error('government switch-off: open notices could not be closed', { organizationId, err });
            throw new Error('Government is off, but its open notices could not be cleared. Save again to retry.', { cause: err });
        }
        // The court pauses (every hearing and open appeal window stamped, AFTER the value is saved, so a case opened after
        // this sees Off and stamps itself) and its Government-side work closes. Fails the save in words; idempotent.
        const { justiceSwitchedOff } = await import('./government/justice/switch.js');
        await justiceSwitchedOff(organizationId);
    }
    // On again: the switch-off closed every owed vote, and a bill (no clock) or a motion (its clock only closes it) would
    // never ask again, so those still at the vote are owed again, without a push. Best-effort (never fails the save, logged
    // inside). Loaded lazily: system.ts sits under the barrel, and Government's notices reach far.
    if (nowOn && moved) {
        try {
            const { reopenOwedVotes } = await import('./government/notices.js');
            await reopenOwedVotes(organizationId);
        } catch (err) {
            log.warn('government switch-on: owed votes were not reopened', { organizationId, err });
        }
    }
    // On every save that leaves Government on, the court resumes (a failure fails the save in words: saving again
    // finishes it); when the switch moved or a case resumed, whoever holds the court's work now is told (best-effort).
    if (nowOn) {
        const { justiceSwitchedOn } = await import('./government/justice/switch.js');
        await justiceSwitchedOn(organizationId, moved);
    }
};

export const updateIntelSharingConfig = async (config: Record<string, unknown>, organizationId?: string) => {
    if (!organizationId) throw new Error('updateIntelSharingConfig: organizationId is required');
    // The blob is rebuilt from its one field, never stored as the client sent it.
    const n = config?.maxShareableClearance;
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw new Error('The ceiling is a clearance level.');
    // A raise never widens what a partner we read as Avoid receives. Their agreements are held at the ceiling before
    // it, FIRST; a failure throws and the raise is not written.
    const { holdAvoidBeforeRaise } = await import('./alliances/sharing.js');
    await holdAvoidBeforeRaise(organizationId, n);
    const { error } = await supabase.from('settings').upsert({ organization_id: organizationId, key: 'intelSharingConfig', value: { maxShareableClearance: n } }, { onConflict: 'organization_id,key' });
    handleSupabaseError({ error, message: 'Failed to update intel sharing config' });
    broadcastSettingsUpdate(organizationId);
};

export const getIntelSharingConfig = async (organizationId?: string, opts: { strict?: boolean } = {}) => {
    if (!organizationId) throw new Error('getIntelSharingConfig: organizationId is required');
    let query = supabase.from('settings').select('value').eq('key', 'intelSharingConfig');
    if (organizationId) query = query.eq('organization_id', organizationId);
    const { data, error } = await query.maybeSingle();
    // The Feeds and keys page and the partners read take it strict, so a failed read is never drawn as the 0 default. Read loose,
    // a failed read answers the 0 default: the one loose caller is the ally bulletin share (lib/db/intel.ts), where 0 pushes
    // nothing above level 0. The outbound feed does not read through here: getPublicFeedData reads the ceiling itself and fails
    // the feed when it cannot, never serving at a 0 it did not read.
    if (error && opts.strict) throw new Error('The sharing ceiling could not be read.');
    return data?.value || { maxShareableClearance: 0 };
};

export const updateSystemConfig = async (config: Record<string, unknown>, organizationId?: string) => {
    if (!organizationId) throw new Error('updateSystemConfig: organizationId is required');
    // `appUrl` is operator-supplied and was persisted after a trailing-slash strip
    // and nothing else — no parse, no scheme check, no host check. That is not a
    // sanitiser, and it is NOT only a cosmetic field:
    //
    //   * lib/db/alliances.ts:418-419 uses it as the FEED URL provisioned to a
    //     partner org, whose server then polls it. An unvalidated value there is an
    //     SSRF vector aimed at the partner (bounded at fetch time by safeShardFetch,
    //     but addTrustedFeed's own comment says to validate at SAVE time too).
    //   * lib/db.ts getOrgTenantUrl returns it as the org's canonical link base, so
    //     a javascript:/http: value is an in-org phishing primitive.
    //
    // Validated with assertPublicShardUrl — the SAME strong guard addTrustedFeed
    // uses for exactly this class of value — rather than a string-only check.
    //
    // NOTE for whoever reads the ESLint config next: the no-restricted-syntax rule
    // that requires *Url payload fields to be wrapped matches `config.someUrl` as a
    // MemberExpression, so hoisting the value into a local identifier (as the line
    // below does, and as the original did) silently escapes it. That blind spot is
    // documented for the wildcard-select rule and was not for this one.
    const rawAppUrl = typeof config.appUrl === 'string' ? config.appUrl.trim() : '';
    let sanitizedUrl = '';
    if (rawAppUrl) {
        if (rawAppUrl.length > APP_URL_MAX) throw new Error(`App URL must be ${APP_URL_MAX} characters or fewer.`);
        const stripped = trimEndSlashes(rawAppUrl);
        try {
            assertPublicShardUrl(stripped, { allowAnyHttpsPort: true });
        } catch {
            throw new Error('App URL must be a public https:// address (loopback, private and internal addresses are not allowed).');
        }
        sanitizedUrl = stripped;
    }
    const { error } = await supabase.from('settings').upsert({ organization_id: organizationId, key: 'systemConfig', value: { ...config, appUrl: sanitizedUrl } }, { onConflict: 'organization_id,key' });
    handleSupabaseError({ error, message: 'Failed to update system config' });
    broadcastSettingsUpdate(organizationId);
};

// ... roles/permissions ...

// getRoleDetails and updateRolePermissions moved to lib/db/rolesEditor.ts: both now read the
// org grant matrix, and the save is the one write path with the zero-holder rule.

// ... API Keys ...

/**
 * A key's fingerprint: the first six hex digits of its SHA-256, upper case, so two keys with the same label are told apart
 * on the console. It is a function of the key, so a partner can check theirs, and it is never enough of the key, or of the
 * stored hash, to use either. Null for anything that is not a hash.
 */
function keyFingerprint(hash: unknown): string | null {
    return typeof hash === 'string' && /^[0-9a-f]{64}$/i.test(hash) ? hash.slice(0, 6).toUpperCase() : null;
}

/** An id's shape before it is looked up (a uuid in the table; Postgres refuses any other text with 22P02, read the same). */
const API_KEY_ID_RE = /^[0-9A-Za-z_-]{1,64}$/;
/** The words for a key that is not this org's (a malformed id, another org's key, none at all): one answer for all three. */
export const API_KEY_NOT_HERE_WORDS = 'That key is not one of this org’s.';

/**
 * The key a revoke names is confirmed in the caller's org BEFORE the write, and a miss is a SecurityDenial (one audit
 * record), not the org-scoped UPDATE silently matching nothing. A malformed id is a BadRequest (no audit line).
 */
async function assertApiKeyInOrg(organizationId: string, id: unknown): Promise<string> {
    if (typeof id !== 'string' || !API_KEY_ID_RE.test(id)) throw new BadRequest(API_KEY_NOT_HERE_WORDS);
    const { data, error } = await supabase.from('api_keys').select('id').eq('id', id).eq('organization_id', organizationId).maybeSingle();
    if (error?.code === '22P02') throw new BadRequest(API_KEY_NOT_HERE_WORDS);
    if (error) {
        log.error('api key lookup failed', { organizationId, keyId: id, code: error.code });
        throw new Error('The key was not revoked. Try again.');
    }
    if (!data) {
        throw new SecurityDenial(API_KEY_NOT_HERE_WORDS, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, keyId: id } });
    }
    return id;
}

/** A key's name: the page's own field, 1 to 80 characters once trimmed. */
export const API_KEY_LABEL_MAX = 80;
export const API_KEY_LABEL_WORDS = 'Give the key a name of up to 80 characters.';

export async function createApiKey(rawLabel: unknown, organizationId?: string, creatorId?: number) {
    // Fail closed with a clear error rather than a bare 23502: a NULL-org api_keys
    // row would be a platform-wide federation key. (The column is NOT NULL, so the
    // DB already refuses it — this makes the refusal legible and explicit.)
    if (!organizationId) throw new Error('createApiKey: organizationId is required');
    // 066: every key records who made it, the dispatcher-forced caller; the database holds it to a member of this org.
    if (typeof creatorId !== 'number' || !Number.isSafeInteger(creatorId) || creatorId <= 0) throw new Error('createApiKey: the maker is required');
    // The label is checked here, in type and length, before any write (the page caps it at 80; a direct call is not the page).
    const label = typeof rawLabel === 'string' ? rawLabel.trim() : '';
    if (label === '' || label.length > API_KEY_LABEL_MAX) throw new BadRequest(API_KEY_LABEL_WORDS);
    // 256 bits, as the alliance minter (lib/db/alliances.ts): the same table, the same strength.
    const key = `sk_${randomBytes(32).toString('base64url')}`;
    const hash = createHash('sha256').update(key).digest('hex');
    const { data, error } = await supabase.from('api_keys').insert({ label, key_hash: hash, organization_id: organizationId, created_by: creatorId }).select('id, label, created_at, last_used_at').single();
    // A key that was not stored is never handed out (the page would show a key that opens nothing).
    if (error || !data) {
        log.error('api key create failed', { organizationId, code: error?.code });
        throw new Error('The key was not created. Try again.');
    }
    // Return the raw key ONCE — it cannot be recovered after this response.
    // Select excludes key_hash so the secret hash never spreads to the client.
    return { id: data.id, label: data.label, createdAt: data.created_at, lastUsedAt: data.last_used_at, fingerprint: keyFingerprint(hash), rawKey: key };
}

export async function listApiKeys(organizationId?: string) {
    if (!organizationId) throw new Error('listApiKeys: organizationId is required');
    // Revoked keys are RETAINED (soft delete) but must not be listed as live — an admin
    // who revokes a key and still sees it in the list reasonably concludes the revoke
    // failed. (The lifecycle migration has run: the pre-migration fallback is gone, sec-keys l.273.)
    // key_hash is read only to derive the six-digit fingerprint below; the hash itself never leaves this function.
    const query = supabase.from('api_keys').select('id, label, created_at, last_used_at, alliance_id, key_hash, scopes')
        .eq('organization_id', organizationId)
        .is('revoked_at', null)
        .order('created_at', { ascending: false })
        .limit(REF_LIST_LIMIT);

    // STRICT. The Feeds and keys page says "No keys" only when there are none, so a failed read throws (the page says it
    // could not read them) instead of falling back to an empty list. No key material, not even a prefix: a key is told
    // apart by its fingerprint (six digits of its hash), which opens nothing.
    type ApiKeyListRow = Pick<Tables<'api_keys'>, 'id' | 'label' | 'created_at' | 'last_used_at' | 'alliance_id' | 'key_hash' | 'scopes'>;
    const { data, error } = await query;
    if (error) {
        log.error('api key list failed', { organizationId, code: error.code });
        throw new Error('The keys could not be read.');
    }
    const rows = ((data ?? []) as ApiKeyListRow[]).filter((k) => !(k.scopes ?? []).includes('alliance'));
    // The alliance a key was minted for (its stamp, or our side's credential column), named by the partner's org name;
    // strict like the list (a key it could not place is never drawn as a manual one).
    const { keys: provenance } = await credentialProvenance(organizationId, { keys: rows.map((k) => ({ id: k.id, allianceId: k.alliance_id })) });
    return rows.map((k) => {
        const p = provenance.get(k.id);
        return { id: k.id, label: k.label, createdAt: k.created_at, lastUsedAt: k.last_used_at, fingerprint: keyFingerprint(k.key_hash), alliance: p ? { allianceId: p.allianceId, partnerName: p.partnerName } : null };
    });
}

/**
 * SOFT revoke. Withdrawing a key used to be a hard DELETE, which destroyed the record
 * of who held access and when it was withdrawn by the very act of withdrawing it — the
 * audit trail vanished exactly when it became interesting. The row is now retained with
 * revoked_at set, and verifyApiKey refuses it explicitly rather than by absence.
 *
 * A failed revoke throws (the lifecycle migration has run: the pre-migration hard-delete fallback is gone, sec-keys l.273).
 */
export async function revokeApiKey(rawId: string, organizationId?: string, revokedByUserId?: number) {
    if (!organizationId) throw new Error('revokeApiKey: organizationId is required');
    const id = await assertApiKeyInOrg(organizationId, rawId);
    const { error } = await supabase.from('api_keys')
        .update({ revoked_at: new Date().toISOString(), revoked_by: revokedByUserId ?? null })
        .eq('id', id)
        .eq('organization_id', organizationId)
        .is('revoked_at', null);
    if (!error) return;
    log.error('api key revoke failed', { organizationId, keyId: id, err: error });
    throw new Error('Failed to revoke API key');
}

/** api:delete_key's refusal of an alliance's key (409): it ends with the alliance or its sharing, in Alliances. */
export const ALLIANCE_KEY_REVOKE_WORDS = 'This key belongs to an alliance and ends when the alliance ends. To stop it sooner, withdraw the sharing in Alliances.';
/**
 * The same refusal while the org has Alliances switched off: the key already serves nothing (serveFeed refuses an
 * alliance key while Alliances is off), and the sharing can be withdrawn once Alliances is back on.
 */
export const ALLIANCE_KEY_REVOKE_OFF_WORDS = 'This key belongs to an alliance. While Alliances is switched off it serves nothing. To end it for good, switch Alliances on and withdraw the sharing.';

/**
 * The console's revoke (api:delete_key, Admin › Connections › Feeds and keys). The key is confirmed in the caller's org first
 * (the same denial as revokeApiKey), then refused 409 in words while a pair holds it as OUR side's credential
 * (`org_a_api_key_id` on org A's side, `org_b_api_key_id` on B's): revoked here it killed the partner's feed for good, and
 * re-signing never reissued it. The alliance's own teardown (withdrawAllianceCredentials, the provision rollback) calls
 * revokeApiKey and is never refused. A read that fails revokes nothing.
 */
export async function revokeConsoleApiKey(rawId: unknown, organizationId?: string, revokedByUserId?: number): Promise<void> {
    if (!organizationId) throw new Error('revokeConsoleApiKey: organizationId is required');
    const id = await assertApiKeyInOrg(organizationId, rawId);
    const { data: held, error: unread } = await supabase.from('api_keys').select('scopes').eq('id', id).eq('organization_id', organizationId).maybeSingle();
    if (unread || !held) {
        log.error('api key revoke: the key could not be read', { organizationId, keyId: id, code: unread?.code ?? null });
        throw new Error('The key was not revoked. Try again.');
    }
    if (((held as Pick<Tables<'api_keys'>, 'scopes'>).scopes ?? []).includes('alliance')) {
        throw refusedDenial('This key belongs to a partner. End the partnership in Alliances to revoke it.', {
            auditEvent: 'authz.alliance_key.refused', httpStatus: 409, clientCode: 'ALLIANCE_KEY', fields: { organizationId, keyId: id },
        });
    }
    const [a, b] = await Promise.all([
        supabase.from('org_alliances').select('id').eq('org_a_id', organizationId).eq('org_a_api_key_id', id).limit(1),
        supabase.from('org_alliances').select('id').eq('org_b_id', organizationId).eq('org_b_api_key_id', id).limit(1),
    ]);
    const err = a.error ?? b.error;
    if (err) {
        log.error('api key revoke: the alliances holding the key could not be read', { organizationId, keyId: id, code: err.code ?? null });
        throw new Error('The key was not revoked. Try again.');
    }
    if (((a.data ?? []) as unknown[]).length > 0 || ((b.data ?? []) as unknown[]).length > 0) {
        // Switched off, the refusal says the key is already quiet; a switch that cannot be read keeps the usual words.
        const alliancesOn = await moduleSwitchOf(organizationId, 'alliances').catch(() => null);
        throw refusedDenial(alliancesOn === false ? ALLIANCE_KEY_REVOKE_OFF_WORDS : ALLIANCE_KEY_REVOKE_WORDS, {
            auditEvent: 'authz.alliance_key.refused', httpStatus: 409, clientCode: 'ALLIANCE_KEY', fields: { organizationId, keyId: id },
        });
    }
    await revokeApiKey(id, organizationId, revokedByUserId);
}

// ... External Feeds ...
export async function getTrustedFeeds(organizationId?: string) {
    if (!organizationId) throw new Error('getTrustedFeeds: organizationId is required');
    // Explicit columns (no wildcard). api_key is read ONLY to derive the
    // hasApiKey presence flag below and is never returned to the client.
    const query = supabase.from('trusted_intel_feeds')
        .select('id, organization_id, label, url, api_key, last_synced_at, created_at, sync_reports, sync_warrants, sync_bulletins, inbound_max_clearance')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .limit(REF_LIST_LIMIT);
    // partner_organization_id and the pull's columns (035) are not read here.
    const rows = await safeFetch<Omit<Tables<'trusted_intel_feeds'>, 'partner_organization_id' | 'pull_claimed_at' | 'last_pull_at' | 'last_pull_outcome'>[]>(query, [], 'Failed to get feeds');
    // Never expose the partner API key to the client — the edit UI doesn't need
    // it back (the feed writers in lib/db/intelSources.ts change only sync flags). Surface a presence flag.
    return rows.map(({ api_key, ...rest }) => ({ ...rest, hasApiKey: !!api_key }));
}
export async function addTrustedFeed(label: string, url: string, apiKey: string, organizationId?: string, filterOptions?: { syncReports?: boolean; syncWarrants?: boolean; syncBulletins?: boolean; inboundMaxClearance?: number }) {
    // Fail closed — this row carries a partner API key and drives federation.
    if (!organizationId) throw new Error('addTrustedFeed: organizationId is required');
    // A feed comes with its key: one without is never pulled, and a blank key is how a retired feed reads (deleteFeed).
    if (typeof apiKey !== 'string' || apiKey.trim() === '') throw intelRefusal('A partner feed needs its key.', 'BAD_FEED', 400);
    // Validate the feed URL up front (fail fast). Same-platform feeds (resolved via a
    // direct DB query) are allowed; every external feed is fetched server-side with the
    // partner key, so validate it with the SAME strong SSRF guard the sync uses
    // (assertPublicShardUrl) rather than a string-only check — rejecting http://,
    // IP literals, loopback, private and metadata hosts at save time too.
    if (!isSamePlatformFeedHost(url)) {
        try { assertPublicShardUrl(url, { allowAnyHttpsPort: true }); }
        catch { throw new Error('Feed URL must be a public https:// endpoint (loopback / private / internal addresses are not allowed).'); }
    }
    // At most TRUSTED_FEEDS_PER_ORG_MAX live feeds an org (a retired one, its key blank, is kept for its intel's source and not
    // counted). A count that cannot be read adds nothing.
    const { count, error: countError } = await supabase.from('trusted_intel_feeds').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).neq('api_key', '');
    if (countError || typeof count !== 'number') {
        log.error('feed add: the feeds could not be counted', { organizationId, code: countError?.code ?? null });
        throw new Error('The feed was not added. Try again.');
    }
    if (count >= TRUSTED_FEEDS_PER_ORG_MAX) throw intelRefusal(FEED_LIMIT_WORDS, 'FEED_LIMIT', 409, { organizationId });
    // Encrypt the partner key at rest (AES-256-GCM, `enc:` prefix). decryptSecret passes legacy
    // plaintext through, so syncTrustedFeeds tolerates both during the opportunistic backfill. The
    // insert is checked; a feed that was not saved is never reported added.
    const { error } = await supabase.from('trusted_intel_feeds').insert({
        label, url, api_key: apiKey ? encryptSecret(apiKey) : apiKey, organization_id: organizationId,
        ...(filterOptions ? {
            sync_reports: filterOptions.syncReports ?? true,
            sync_warrants: filterOptions.syncWarrants ?? true,
            sync_bulletins: filterOptions.syncBulletins ?? true,
            inbound_max_clearance: filterOptions.inboundMaxClearance ?? 5
        } : {})
    });
    if (error) {
        log.error('feed add failed', { organizationId, code: error.code });
        throw new Error('The feed was not added. Try again.');
    }
}
/**
 * It is the console's delete (deleteOrRetireFeed, lib/db/intelSources.ts): a feed the database keeps is retired, a failed
 * write is refused, nothing matched is not available. Imported when called: intelSources' imports reach back into this file.
 */
export async function deleteTrustedFeed(id: string, organizationId?: string): Promise<void> {
    if (!organizationId) throw new Error('deleteTrustedFeed: organizationId is required');
    const { deleteOrRetireFeed } = await import('./intelSources.js');
    await deleteOrRetireFeed(organizationId, id);
}

// ... Clearances ...
export async function getSecurityClearances(organizationId?: string, lists?: Promise<OrgListsRead | null>) {
    if (!organizationId) throw new Error('getSecurityClearances: organizationId is required');
    return safeFetch<Tables<'security_clearances'>[]>(orgList(organizationId, 'security_clearances', lists), [], 'Failed to get clearances');
}

export async function updateSecurityClearance(id: number, name: string, description: string, organizationId?: string) {
    if (!organizationId) throw new Error('updateSecurityClearance: organizationId is required');
    const { data: wrote, error } = await supabase.from('security_clearances').update({ name, description }).eq('id', id).eq('organization_id', organizationId).select('id');
    handleSupabaseError({ error, message: 'Failed to update clearance' });
    assertWroteRow(wrote, organizationId, { clearanceId: auditId(id) });

    await broadcastReferenceUpdate(organizationId);
}

export async function getLimitingMarkers(organizationId?: string, lists?: Promise<OrgListsRead | null>) {
    if (!organizationId) throw new Error('getLimitingMarkers: organizationId is required');
    return safeFetch<Tables<'security_limiting_markers'>[]>(orgList(organizationId, 'security_limiting_markers', lists), [], 'Failed to get markers');
}

export async function addLimitingMarker(name: string, code: string, description: string, syncRestricted: boolean, organizationId?: string) {
    if (!organizationId) throw new Error('addLimitingMarker: organizationId is required');
    const { data, error } = await supabase.from('security_limiting_markers').insert({ name, code, description, sync_restricted: syncRestricted, organization_id: organizationId }).select('id').maybeSingle();
    handleSupabaseError({ error, message: 'Failed to add marker' });

    await broadcastReferenceUpdate(organizationId);
    // Its id, so the page that made it draws it at once.
    return data ? { id: data.id } : null;
}

export async function updateLimitingMarker(id: number, name: string, code: string, description: string, syncRestricted: boolean, organizationId?: string) {
    if (!organizationId) throw new Error('updateLimitingMarker: organizationId is required');
    const { data: wrote, error } = await supabase.from('security_limiting_markers').update({ name, code, description, sync_restricted: syncRestricted }).eq('id', id).eq('organization_id', organizationId).select('id');
    handleSupabaseError({ error, message: 'Failed to update marker' });
    assertWroteRow(wrote, organizationId, { markerId: auditId(id) });

    await broadcastReferenceUpdate(organizationId);
}

export const MARKER_NOT_HERE_WORDS = 'That caveat was not found.';

/**
 * The delete returns what it removed. Zero rows (another org's id, or one already gone) is a SecurityDenial with one
 * audit record, and nothing is released or signalled: the AI reads and the broadcast follow only a real delete.
 */
export async function deleteLimitingMarker(id: number, organizationId?: string) {
    if (!organizationId) throw new Error('deleteLimitingMarker: organizationId is required');
    const { data, error } = await supabase.from('security_limiting_markers').delete().eq('id', id).eq('organization_id', organizationId).select('id');
    handleSupabaseError({ error, message: 'Failed to delete marker' });
    if (!Array.isArray(data) || data.length === 0) {
        throw new SecurityDenial(MARKER_NOT_HERE_WORDS, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, markerId: id } });
    }
    await releaseAiReadsOfMarker(organizationId, id);
    await staleStandingsOfMarker(organizationId, id);

    await broadcastReferenceUpdate(organizationId);
}

const AI_READS_PAGE = 100;
const STANDINGS_PAGE = 500;

/**
 * A deleted caveat leaves the standings that held it in their basis (`intel_standings.markers`): their subjects are marked
 * stale, so the tick recomputes them without it. Until then the confidence and pattern stay hidden from readers without
 * bypass (fails closed). Paged by subject id to an empty page; a failure is logged (the delete has happened).
 */
async function staleStandingsOfMarker(organizationId: string, markerId: number): Promise<void> {
    try {
        let after: string | null = null;
        for (;;) {
            let q = supabase.from('intel_standings').select('subject_id').eq('organization_id', organizationId).contains('markers', [markerId]);
            if (after !== null) q = q.gt('subject_id', after);
            const { data, error } = await q.order('subject_id', { ascending: true }).limit(STANDINGS_PAGE);
            if (error) throw error;
            const ids = ((data ?? []) as Array<{ subject_id: string }>).map((r) => r.subject_id);
            if (ids.length === 0) return;
            await markSubjectsStale(organizationId, ids);
            after = ids[ids.length - 1];
        }
    } catch (err) {
        log.error('the standings drawing on a deleted caveat were not marked stale', { organizationId, err });
    }
}

/**
 * Once a caveat is deleted no record carries it, so the subject files' AI reads written from records that did no longer
 * draw on it: it leaves their basis (`used_markers`), and a reader who clears those records clears the read again. A sealed
 * read (marker -1) is never touched. A failure is logged: the read then stays hidden from all but intel:manage, never wider.
 */
async function releaseAiReadsOfMarker(organizationId: string, markerId: number): Promise<void> {
    const seen = new Set<string>();
    for (;;) {
        const { data, error } = await supabase.from('intel_ai_reads').select('id, used_markers')
            .eq('organization_id', organizationId).contains('used_markers', [markerId]).limit(AI_READS_PAGE);
        if (error || !Array.isArray(data)) { log.error('the AI reads drawing on a deleted caveat were not released', { organizationId, err: error }); return; }
        for (const r of data as Array<{ id: string; used_markers: unknown }>) {
            if (seen.has(r.id)) return;
            seen.add(r.id);
            const held: unknown[] = Array.isArray(r.used_markers) ? r.used_markers : [];
            const { error: upErr } = await supabase.from('intel_ai_reads')
                .update({ used_markers: held.filter((m): m is number => typeof m === 'number' && m !== markerId) })
                .eq('id', r.id).eq('organization_id', organizationId).contains('used_markers', [markerId]);
            if (upErr) { log.error('an AI read drawing on a deleted caveat was not released', { organizationId, err: upErr }); return; }
        }
        if (data.length < AI_READS_PAGE) return;
    }
}

// ... Service Types ...
export async function getServiceTypes(organizationId?: string, lists?: Promise<OrgListsRead | null>): Promise<ServiceTypeConfig[]> {
    if (!organizationId) throw new Error('getServiceTypes: organizationId is required');
    const data = await safeFetch<Parameters<typeof toServiceTypeConfig>[0][]>(orgList(organizationId, 'service_types', lists), [], 'Failed to get service types');
    return (data || []).map(toServiceTypeConfig);
}

/** What an add answers: the new row's id alone, which the console draws its row from; null when none came back. */
const addedId = (row: unknown): { id: number } | null => {
    const id = (row as { id?: unknown } | null)?.id;
    return typeof id === 'number' ? { id } : null;
};

/** 066 (`service_types_org_name_key`): one service type a name in an org, one switched off included. */
const SERVICE_TYPE_NAME_RULE = 'Each service type needs its own name.';

export async function addServiceType(data: Partial<ServiceTypeConfig>, organizationId?: string) {
    if (!organizationId) throw new Error('addServiceType: organizationId is required');
    const payload: Record<string, unknown> = {
        name: data.name,
        icon: data.icon,
        color: data.color,
        description: data.description,
        is_active: data.isActive,
        organization_id: organizationId,
        discord_channel_id: data.discordChannelId || null,
    };
    let { data: added, error } = await supabase.from('service_types').insert(payload).select('id').single();
    // Soft-fail: if discord_channel_id column isn't present yet (pre-migration
    // instance), strip it and retry. Override is dropped silently — the global
    // fallback path still works.
    if (error) {
        const code = (error as { code?: string } | null)?.code;
        if ((code === '42703' || code === 'PGRST204') && payload.discord_channel_id !== undefined) {
            log.warn('service_types.discord_channel_id unavailable; retrying without field', { migration: true });
            delete payload.discord_channel_id;
            const retry = await supabase.from('service_types').insert(payload).select('id').single();
            added = retry.data;
            error = retry.error;
        }
    }
    throwIfNameTaken(error, organizationId, 'a service type', data.name, SERVICE_TYPE_NAME_RULE);
    handleSupabaseError({ error, message: 'Failed to add service type' });

    await broadcastReferenceUpdate(organizationId);
    return addedId(added);
}

export async function updateServiceType(data: Partial<ServiceTypeConfig>, organizationId?: string) {
    if (!organizationId) throw new Error('updateServiceType: organizationId is required');
    const payload: Record<string, unknown> = {
        name: data.name,
        icon: data.icon,
        color: data.color,
        description: data.description,
        is_active: data.isActive,
        discord_channel_id: data.discordChannelId || null,
    };
    let { data: wrote, error } = await supabase.from('service_types').update(payload).eq('id', data.id).eq('organization_id', organizationId).select('id');
    if (error) {
        const code = (error as { code?: string } | null)?.code;
        if ((code === '42703' || code === 'PGRST204') && payload.discord_channel_id !== undefined) {
            log.warn('service_types.discord_channel_id unavailable; retrying without field', { migration: true });
            delete payload.discord_channel_id;
            const retry = await supabase.from('service_types').update(payload).eq('id', data.id).eq('organization_id', organizationId).select('id');
            wrote = retry.data;
            error = retry.error;
        }
    }
    throwIfNameTaken(error, organizationId, 'a service type', data.name, SERVICE_TYPE_NAME_RULE);
    handleSupabaseError({ error, message: 'Failed to update service type' });
    assertWroteRow(wrote, organizationId, { serviceTypeId: auditId(data.id) });

    await broadcastReferenceUpdate(organizationId);
}

export async function deleteServiceType(id: number, organizationId?: string) {
    if (!organizationId) throw new Error('deleteServiceType: organizationId is required');
    const { data: gone, error } = await supabase.from('service_types').delete().eq('id', id).eq('organization_id', organizationId).select('id');
    handleSupabaseError({ error, message: 'Failed to delete service type' });
    assertWroteRow(gone, organizationId, { serviceTypeId: auditId(id) });

    await broadcastReferenceUpdate(organizationId);
}

// --- ANNOUNCEMENTS ---

/**
 * Announcements had a `postgres_changes` subscription that could never fire — this
 * socket authenticates to Supabase as `anon`, and every tenant policy resolves
 * through private.get_org_id(), which is NULL for anon, so it matched zero rows. It
 * was left in place when eleven siblings were removed for exactly that reason, with
 * no broadcast replacement, so an announcement reached nobody until they reloaded.
 *
 * Id-LESS on purpose: announcements have no by-id patch subset in entityPatchTable,
 * and the payload rides the public org channel, so this is a signal to re-read
 * through the permission-gated path — never row content.
 */
function broadcastAnnouncementUpdate(organizationId: string) {
    broadcastToOrg(organizationId, 'announcement_update', {});
}

/** Same reasoning as broadcastAnnouncementUpdate. Id-less signal. */
function broadcastExternalToolsUpdate(organizationId: string) {
    broadcastToOrg(organizationId, 'external_tools_update', {});
}

export async function addAnnouncement(data: Partial<Announcement>, userId: number, organizationId?: string) {
    // Fail closed: a NULL-org announcement surfaces on the unauthenticated landing/
    // public boot (settings reads scope to organization_id IS NULL there).
    if (!organizationId) throw new Error('addAnnouncement: organizationId is required');
    // A new notice needs a kind the card knows and a list of role words; both refused before anything is written.
    const checked = cleanNoticeKindAndAudience(data.type ?? null, data.audience ?? []);
    const { data: user } = await supabase.from('users').select('name').eq('id', userId).single();
    // A write the database refused is an error to the caller, never a quiet success (and no broadcast follows it).
    const { error } = await supabase.from('announcements').insert({
        title: stripHtmlSingleLine(data.title, NOTICE_TITLE_MAX),
        body: sharedStripHtml(data.body, NOTICE_BODY_MAX),
        type: checked.type,
        audience: checked.audience,
        expiry_date: data.expiryDate,
        author: user?.name || 'Unknown',
        organization_id: organizationId
    });
    handleSupabaseError({ error, message: 'Failed to post notice' });
    broadcastAnnouncementUpdate(organizationId);
}
export async function updateAnnouncement(data: Partial<Announcement>, organizationId?: string) {
    // Fail closed: a by-id update with no org predicate is a cross-tenant overwrite.
    if (!organizationId) throw new Error('updateAnnouncement: organizationId is required');
    const checked = cleanNoticeKindAndAudience(data.type, data.audience);
    const { data: wrote, error } = await supabase.from('announcements').update({
        title: stripHtmlSingleLine(data.title, NOTICE_TITLE_MAX),
        body: sharedStripHtml(data.body, NOTICE_BODY_MAX),
        type: checked.type,
        audience: checked.audience,
        expiry_date: data.expiryDate
    }).eq('id', data.id).eq('organization_id', organizationId).select('id');
    handleSupabaseError({ error, message: 'Failed to update notice' });
    assertWroteRow(wrote, organizationId, { noticeId: auditId(data.id) });
    broadcastAnnouncementUpdate(organizationId);
}
export async function deleteAnnouncement(id: string, organizationId?: string) {
    if (!organizationId) throw new Error('deleteAnnouncement: organizationId is required');
    const { data: gone, error } = await supabase.from('announcements').delete().eq('id', id).eq('organization_id', organizationId).select('id');
    handleSupabaseError({ error, message: 'Failed to delete notice' });
    assertWroteRow(gone, organizationId, { noticeId: auditId(id) });
    broadcastAnnouncementUpdate(organizationId);
}

// --- ORG MANAGEMENT ---

// Import seeder
import { seedNewOrganization } from './seeder.js';
import { subdomainRowRefuses, insertSubdomainRow, isSubdomainTaken, banOverHold, keptLiveHold, type SubdomainTaker } from './organizations.js';

/**
 * The one subdomain check every caller shares (org:create, org:update_slug, the support provision, platform:validate_slug,
 * the validate-slug query). A platform host name (RESERVED_SUBDOMAINS: admin, api, manage, www, ...) never reaches an
 * org lookup (lib/context.ts), so an org given one would vanish for its members: never available, whatever the table holds.
 * A name kept from new orgs (UNCLAIMABLE_SUBDOMAINS, its look-alikes, the brand) is never available either, except to the
 * operator's support provision (`opts.operator`).
 * A freed subdomain's 14-day hold (lib/db/organizations.ts subdomainRowRefuses) is taken for its holder alone (`taker`):
 * for everyone else it answers as taken, never saying whose.
 */
export async function checkSlugAvailability(slug: string, taker: SubdomainTaker = {}, opts: { operator?: boolean } = {}) {
    // A platform host name, and for anyone but the operator's support provision a name kept from new orgs or a look-alike
    // of one: refused before any read.
    if (!isClaimableSubdomain(slug, { operator: opts.operator === true })) return false;
    // Check against database banned list. A read that failed is neither "not banned" nor "free": the caller refuses.
    const { data: banned, error: bannedError } = await supabase
        .from('platform_banned_subdomains')
        .select('id, created_by, created_at')
        .eq('subdomain', slug.toLowerCase())
        .maybeSingle();
    if (bannedError) throw new Error(SLUG_UNCHECKED_WORDS, { cause: bannedError });

    if (banned && subdomainRowRefuses(banned, taker)) return false;

    const { data, error } = await supabase.from('organizations').select('id').eq('slug', slug).maybeSingle();
    if (error) throw new Error(SLUG_UNCHECKED_WORDS, { cause: error });
    return !data;
}

/** Said when a subdomain's ban list or its holder could not be read. */
const SLUG_UNCHECKED_WORDS = 'The subdomain could not be checked. Try again in a few minutes.';

/** The names no org can claim, by name (paged by id: the database and this process may order text differently). */
export async function getBannedSubdomains() {
    const read = await readKeyset({
        what: 'platform_banned_subdomains', cap: BAN_LIST_LIMIT, keyOf: (r: { id: number }) => idKey<number>(r), compare: ascending,
        page: (after, size, withCount) => {
            let q = supabase.from('platform_banned_subdomains')
                .select('id, subdomain, reason, created_by, created_at', withCount ? { count: 'exact' } : undefined);
            if (after !== null) q = q.gt('id', after);
            return q.order('id', { ascending: true }).limit(size);
        },
    }).catch((e: unknown) => banListUnread(e, 'Failed to get banned subdomains'));
    return read.rows.sort((a, b) => ascending(a.subdomain, b.subdomain));
}

/** A ban list that could not be read: our words to the caller, the code alone to the log. */
function banListUnread(e: unknown, message: string): never {
    log.error(message, { code: e instanceof KeysetReadFailed ? e.code ?? null : null });
    throw new Error(message, { cause: e });
}

/** Said when an operator bans a subdomain that is already banned. */
export const SUBDOMAIN_ALREADY_BANNED_WORDS = 'That subdomain is already banned.';

/** How many times a ban reads a hold again when the hold started again between its read and its write. */
const BAN_TAKE_HOLD_TRIES = 3;

/**
 * An operator's ban. A freed subdomain's hold on the name becomes the ban, in its one row (`subdomain` is unique), so the name
 * leaves the hold and refuses everyone, its holder included. The ban keeps the hold's holder and clock (banOverHold), so lifting
 * it gives a live hold back (deleteBannedSubdomain). A name already banned is said in words, never a failure.
 */
export async function addBannedSubdomain(subdomain: string, reason: string, createdBy?: string) {
    const name = subdomain.toLowerCase();
    const operator = createdBy ?? null;
    const ban = { reason, created_by: operator };
    // The hold is written over only as it was read (its holder and clock), so a hold started again meanwhile is read again.
    const takeHold = async (): Promise<boolean> => {
        for (let tries = 0; tries < BAN_TAKE_HOLD_TRIES; tries++) {
            const { data: hold, error: readError } = await supabase
                .from('platform_banned_subdomains')
                .select('id, created_by, created_at')
                .eq('subdomain', name)
                .like('created_by', 'hold:%')
                .maybeSingle();
            handleSupabaseError({ error: readError, message: 'Failed to add banned subdomain' });
            if (!hold) return false;
            let write = supabase
                .from('platform_banned_subdomains')
                .update({ reason, created_by: banOverHold(operator, hold), created_at: new Date().toISOString() })
                .eq('id', hold.id)
                .eq('created_by', hold.created_by ?? '');
            write = hold.created_at === null ? write.is('created_at', null) : write.eq('created_at', hold.created_at);
            const { data, error } = await write.select('id');
            handleSupabaseError({ error, message: 'Failed to add banned subdomain' });
            if ((data ?? []).length > 0) return true;
        }
        throw new Error('Failed to add banned subdomain');
    };
    if (await takeHold()) return;
    // An id clash (the sequence behind) is written again with the next id (insertSubdomainRow).
    const error = await insertSubdomainRow({ subdomain: name, ...ban });
    // A row for the name landed since: a hold (it becomes the ban) or a ban (said so).
    if (isSubdomainTaken(error)) {
        if (await takeHold()) return;
        throw new PlatformRefusal(SUBDOMAIN_ALREADY_BANNED_WORDS, { httpStatus: 409, clientCode: 'SUBDOMAIN_ALREADY_BANNED' });
    }
    handleSupabaseError({ error, message: 'Failed to add banned subdomain' });
}

/**
 * Lifts a ban, or removes a hold. A ban that took a hold still live gives the hold back as it was, its holder and its clock
 * (keptLiveHold), so lifting the ban never frees the name before its 14 days; one that lapsed meanwhile is freed. Written over
 * only as it was read.
 */
export async function deleteBannedSubdomain(id: number) {
    const { data: row, error: readError } = await supabase
        .from('platform_banned_subdomains')
        .select('id, created_by')
        .eq('id', id)
        .maybeSingle();
    handleSupabaseError({ error: readError, message: 'Failed to delete banned subdomain' });
    const kept = row ? keptLiveHold(row.created_by) : null;
    if (row && kept) {
        const { error } = await supabase
            .from('platform_banned_subdomains')
            .update(kept)
            .eq('id', id)
            .eq('created_by', row.created_by ?? '');
        handleSupabaseError({ error, message: 'Failed to delete banned subdomain' });
        return;
    }
    const { error } = await supabase
        .from('platform_banned_subdomains')
        .delete()
        .eq('id', id);
    handleSupabaseError({ error, message: 'Failed to delete banned subdomain' });
}

// --- Banned Discord ids (platform ban: block login/signup for a Discord id) ---
// Service-role-only table (deny_all + grant REVOKE). The ban check runs at every
// door (lib/db/platformBanList.ts) and in the Discord OAuth callback; the
// management actions run under isPlatformAdmin.
// Mirrors the banned-subdomain helpers above.
export async function getBannedDiscordIds() {
    // Newest bans first (the id is given in order), so the cap trims the oldest
    // tail of the admin view rather than an arbitrary slice.
    const read = await readKeyset({
        what: 'platform_banned_discord_ids', cap: BAN_LIST_LIMIT, keyOf: (r: { id: number }) => idKey<number>(r), compare: descending,
        page: (after, size, withCount) => {
            let q = supabase.from('platform_banned_discord_ids')
                .select('id, discord_id, reason, created_by, created_at', withCount ? { count: 'exact' } : undefined);
            if (after !== null) q = q.lt('id', after);
            return q.order('id', { ascending: false }).limit(size);
        },
    }).catch((e: unknown) => banListUnread(e, 'Failed to get banned Discord ids'));
    return read.rows;
}

/** The sign-in's question. A read that failed throws: the caller refuses it as a fault to try again, never "not banned". */
export async function isDiscordIdBanned(discordId: string): Promise<boolean> {
    if (!discordId) return false;
    return isDiscordIdBannedStrict(discordId);
}

/**
 * The row itself, read now (the sign-in, and the Discord bot: a command has no sign-in to fall back on): a read error throws, so the caller
 * refuses rather than reading a failure as "not banned". Every other door asks the held list (lib/db/platformBanList.ts).
 */
export async function isDiscordIdBannedStrict(discordId: string): Promise<boolean> {
    if (!discordId) throw new Error('isDiscordIdBannedStrict: discordId is required');
    const { data, error } = await supabase
        .from('platform_banned_discord_ids')
        .select('id')
        .eq('discord_id', String(discordId))
        .maybeSingle();
    if (error) throw new Error(`isDiscordIdBannedStrict: ${error.code ?? 'read failed'}`);
    return !!data;
}

export async function addBannedDiscordId(discordId: string, reason?: string, createdBy?: string) {
    const id = String(discordId || '').trim();
    // A Discord id as an address takes one (17 to 20 digits, the applicants' rule): a ban on any other number bans nobody. Nor
    // does a zero-padded one (a snowflake never starts with 0; the leading digit is the ban's own rule, isDiscordId unchanged).
    if (!isDiscordId(id) || !/^[1-9]/.test(id)) throw new Error('A valid Discord id (snowflake) is required.');
    const row = { reason: reason?.trim() || null, created_by: createdBy || null };
    const { error } = await supabase
        .from('platform_banned_discord_ids')
        .insert({ discord_id: id, ...row });
    // Banned already: what it ends is ended again, so a ban whose sessions could not be ended is finished by placing it again;
    // and it carries the reason (and who placed it) as sent this time, so the operator never shows a reason that was replaced.
    let reasonError: { code?: string } | null = null;
    if (error?.code === '23505') {
        const { error: updateError } = await supabase.from('platform_banned_discord_ids').update(row).eq('discord_id', id);
        reasonError = updateError;
    } else {
        handleSupabaseError({ error, message: 'Failed to ban Discord id' });
    }
    forgetPlatformBans({ placed: [id] });
    const ended = await endSessionsOfDiscordId(id);
    if (reasonError) {
        log.warn('a ban placed again: its reason could not be changed', { code: reasonError.code ?? null });
        throw new Error('The ban stands, but its reason could not be changed. Place it again.');
    }
    return ended;
}

export async function removeBannedDiscordId(id: number) {
    const { data, error } = await supabase
        .from('platform_banned_discord_ids')
        .delete()
        .eq('id', id)
        .select('discord_id');
    handleSupabaseError({ error, message: 'Failed to remove Discord ban' });
    forgetPlatformBans({ lifted: ((data ?? []) as Array<{ discord_id: unknown }>).map((r) => String(r.discord_id)) });
}

// Global Permissions List (Mirrored from schema-live-upgrade.sql)
const GLOBAL_PERMISSIONS = [
    { name: 'admin:access', description: 'Access the Admin Dashboard', category: 'System' },
    { name: 'admin:config:branding', description: 'Manage Branding & System Config', category: 'System' },
    { name: 'admin:config:theme', description: 'Manage Custom Theme', category: 'System' },
    // Gated by AppearanceTab's "Client Dashboard" sub-tab. Referenced by the UI since that
    // tab shipped but never catalogued, so no role could hold it — the sub-tab was reachable
    // only through hasPermission's Admin role-NAME short-circuit, which has now been removed.
    { name: 'admin:config:settings', description: 'Manage Client Dashboard Settings', category: 'System' },
    { name: 'admin:config:discord', description: 'Manage Discord Integration', category: 'System' },
    { name: 'admin:config:metadata', description: 'Manage SEO & Metadata', category: 'System' },
    { name: 'admin:config:ai', description: 'Manage AI Configuration', category: 'System' },
    { name: 'admin:config:api', description: 'Manage API Keys', category: 'System' },
    { name: 'admin:config:tools', description: 'Manage External Tools', category: 'System' },
    { name: 'admin:config:notices', description: 'Manage Announcements', category: 'System' },
    { name: 'admin:config:roles', description: 'Manage Roles & Permissions', category: 'System' },
    { name: 'admin:config:servicetypes', description: 'Manage Service Types', category: 'System' },
    // Admin › Modules (the org's module switches, admin:update_features / admin:get_features).
    // Same category as that migration's row.
    { name: 'admin:config:features', description: 'Toggle modules', category: 'System Config' },
    { name: 'admin:config:units', description: 'Manage Units', category: 'Organization' },
    { name: 'admin:config:ranks', description: 'Manage Ranks', category: 'Organization' },
    { name: 'admin:config:locations', description: 'Manage Locations', category: 'Organization' },
    // The org's places, outside the stores switch. repairDatabase rewrites descriptions and
    // categories from this array, so the two must stay identical. Every existing role reaches
    // them through the qm:* / warehouse:* ladder (lib/permissionImplications.ts).
    { name: 'org:places:view', description: 'View Places', category: 'Organization' },
    { name: 'org:places:manage', description: 'Manage Places', category: 'Organization' },
    { name: 'admin:config:clearance', description: 'Manage Security Clearances', category: 'Organization' },
    { name: 'admin:config:specializations', description: 'Manage Specializations', category: 'Organization' },
    { name: 'admin:config:certifications', description: 'Manage Certifications', category: 'Organization' },
    { name: 'admin:config:commendations', description: 'Manage Commendations', category: 'Organization' },
    { name: 'admin:view:roster', description: 'View Member Roster', category: 'User Management' },
    { name: 'admin:view:clients', description: 'View Client Registry', category: 'User Management' },
    { name: 'admin:user:update', description: 'Edit User Details', category: 'User Management' },
    { name: 'admin:user:update_role', description: 'Promote/Demote Users', category: 'User Management' },
    { name: 'admin:user:manage_clearance', description: 'Change User Clearance', category: 'User Management' },
    { name: 'admin:user:adjust_reputation', description: 'Adjust User Reputation', category: 'User Management' },
    { name: 'admin:user:view_history', description: 'View User History', category: 'User Management' },
    { name: 'admin:user:ban', description: 'Ban and Unban Members', category: 'User Management' },
    { name: 'user:manage:conduct_record', description: 'Add/Remove Conduct Entries', category: 'User Management' },
    // Sibling of conduct_record, and the perm lib/db/userFilters.ts already gates the
    // personnelNotes FIELD on — but it was never catalogued, so nobody could hold it and
    // the notes were readable only by self. The editor was reachable via the removed Admin
    // role-name bypass, which meant an admin edited an always-blank box and a save WIPED
    // the stored notes. Cataloguing it fixes the read and the write together.
    { name: 'user:manage:personnel_notes', description: 'View/Edit Personnel Notes', category: 'User Management' },
    // The NAME is a tier input (inferUserRoleTier, STAFF_VIEW_PERMS, the roster nav
    // gate) and is what the protected `duty:*` actions map to — only the words changed.
    { name: 'user:toggle_duty', description: 'Go on and off duty', category: 'User Management' },
    { name: 'admin:award:certification', description: 'Award Certification', category: 'User Management' },
    { name: 'admin:revoke:certification', description: 'Revoke Certification', category: 'User Management' },
    { name: 'admin:award:commendation', description: 'Award Commendation', category: 'User Management' },
    { name: 'admin:revoke:commendation', description: 'Revoke Commendation', category: 'User Management' },
    { name: 'user:view:roster', description: 'View Duty Roster', category: 'User Management' },
    { name: 'hr:view', description: 'View HR Dashboard', category: 'HR' },
    { name: 'hr:recruiter', description: 'Manage Recruitment Cases', category: 'HR' },
    { name: 'hr:manager', description: 'Manage HR Department', category: 'HR' },
    { name: 'hr:admin', description: 'Full HR Administration', category: 'HR' },
    { name: 'hr:manage:positions', description: 'Manage Job Roles', category: 'HR' },
    { name: 'admin:manage:documents', description: 'Manage Documents', category: 'HR' },
    { name: 'intel:view', description: 'View Intelligence Hub', category: 'Intelligence' },
    // Kept VISIBLE and still implying intel:view, relabelled so its name no longer suggests classified reads (classified
    // access is the clearance ladder's). No role changes. The clean-up can follow in 16.1.
    { name: 'intel:view:clearance', description: 'View Intelligence (legacy)', category: 'Intelligence' },
    { name: 'intel:create', description: 'Create Intelligence Reports', category: 'Intelligence' },
    { name: 'intel:manage', description: 'Manage/Delete Reports', category: 'Intelligence' },
    // Accepting and reviewing filed intel, the one new Intelligence permission. The seeder gives it to Dispatcher; Admin
    // gets every permission.
    { name: 'intel:verify', description: 'Accept and review intel', category: 'Intelligence' },
    // Caution notes are advisories in Intelligence. warrant:view is RETIRED (lib/retiredPermissions.ts: advisories are read
    // on intel:view); warrant:create and warrant:manage keep their names (the 09-19 annex), relabelled.
    { name: 'warrant:view', description: 'View Caution Notes', category: 'Intelligence' },
    { name: 'warrant:create', description: 'Issue advisories', category: 'Intelligence' },
    { name: 'warrant:manage', description: 'Amend and rescind advisories', category: 'Intelligence' },
    { name: 'operations:view', description: 'View Operations Center', category: 'Operations' },
    { name: 'operations:create', description: 'Create Operations', category: 'Operations' },
    { name: 'operations:manage', description: 'Manage Any Operation', category: 'Operations' },
    { name: 'request:create', description: 'Create Service Requests', category: 'Requests' },
    { name: 'request:create_adhoc', description: 'Log Ad-Hoc Requests', category: 'Requests' },
    { name: 'request:triage', description: 'Triage Incoming Requests', category: 'Requests' },
    { name: 'request:dispatch', description: 'Dispatch Units', category: 'Requests' },
    { name: 'request:accept', description: 'Accept Requests', category: 'Requests' },
    { name: 'request:start', description: 'Start Mission', category: 'Requests' },
    { name: 'request:complete', description: 'Complete Mission', category: 'Requests' },
    { name: 'request:cancel', description: 'Cancel Own Request', category: 'Requests' },
    { name: 'request:delete', description: 'Delete Request', category: 'Requests' },
    { name: 'request:manage_responders', description: 'Manage Responders', category: 'Requests' },
    { name: 'request:set_lead', description: 'Assign Lead Responder', category: 'Requests' },
    { name: 'request:update', description: 'Update Request Status', category: 'Requests' },
    { name: 'request:rate', description: 'Rate Completed Service', category: 'Requests' },
    { name: 'request:view:feedback', description: 'View Client Feedback', category: 'Requests' },
    { name: 'radio:manage', description: 'Manage Radio Frequencies', category: 'Communications' },
    // repairDatabase rewrites the labels from this array, so the three must stay identical. Every radio:manage
    // holder reaches it (the alias).
    { name: 'comms:manage', description: 'Manage comms', category: 'Communications' },
    { name: 'admin:broadcast:eam', description: 'Send an emergency message', category: 'Communications' },
    { name: 'user:manage:self', description: 'Manage Own Profile', category: 'User Management' },
    { name: 'user:receive:eam', description: 'Receive EAM Alerts', category: 'Communications' },
    { name: 'unit:manage:own', description: 'Manage Own Unit', category: 'Organization' },
    { name: 'units:view_all', description: 'View All Restricted Units', category: 'Organization' },
    { name: 'fleet:view', description: 'View Fleet Manager', category: 'Fleet' },
    { name: 'fleet:manage_own', description: 'Manage Own Ship Hangar', category: 'Fleet' },
    { name: 'fleet:manage', description: 'Manage Fleet Groups & Assignments', category: 'Fleet' },
    { name: 'alliance:view', description: 'See partners and what they show us', category: 'Alliance' },
    { name: 'alliance:manage', description: 'Keep our card and sync with partners', category: 'Alliance' },
    // repairDatabase rewrites the labels from this array.
    { name: 'alliance:sign', description: 'Sign for the org: pair with partners, change what we share, end a partnership', category: 'Alliance' },
    // repairDatabase rewrites the labels from this array. The Admin role gets it (every permission); no default set names it and
    // no office confers it (lib/officeGrants.ts).
    { name: 'marketplace:sell_as_org', description: 'Sell for the org: list org stock, armoury lines and builds, and answer the org\'s trades', category: 'Marketplace' },
    { name: 'wiki:view', description: 'View Org Wiki', category: 'Wiki' },
    { name: 'wiki:add_page', description: 'Create Wiki Pages', category: 'Wiki' },
    { name: 'wiki:edit_page', description: 'Edit Wiki Pages & Settings', category: 'Wiki' },
    { name: 'wiki:delete_page', description: 'Delete Wiki Pages', category: 'Wiki' },
    { name: 'gov:view', description: 'View Government', category: 'Government' },
    { name: 'gov:participate', description: 'Vote & Run for Office', category: 'Government' },
    { name: 'gov:elected_official', description: 'Propose/Vote on Legislation', category: 'Government' },
    { name: 'gov:electoral_officer', description: 'Manage Elections', category: 'Government' },
    { name: 'gov:manage', description: 'Manage Governance', category: 'Government' },
    { name: 'gov:admin', description: 'Configure Government Structure', category: 'Government' },
    // Deleting old records and the two module resets, split from admin:config:roles. Repair rewrites a
    // permission's labels from this array, so the two stay identical. The seeder gives Admin every
    // permission, this one included.
    { name: 'admin:data:purge', description: 'Delete old records', category: 'System' },
    // Starting or undoing an era. Never office-grantable (lib/officeGrants.ts). The seeder gives Admin every permission,
    // this one included.
    { name: 'admin:data:era', description: 'Start or undo an era', category: 'System' },
    // Break glass, the recusal override and the departure. Never office-grantable (lib/officeGrants.ts). The seeder gives
    // Admin every permission, these included.
    { name: 'hr:case:break_glass', description: 'Open sealed cases with a reason', category: 'HR' },
    { name: 'hr:case:override_recusal', description: 'Act on a case you are recused from, with a reason', category: 'HR' },
    { name: 'personnel:record_departure', description: 'Record a departure', category: 'User Management' },
    // repairDatabase rewrites the labels from this array. The Admin role gets it (every permission); no default set names it.
    { name: 'support:triage', description: 'Answer member reports for the org', category: 'Help' },
    // The seeder gives Admin every permission, this one included; repairDatabase syncs it onto Admin and rewrites the labels
    // from this array.
    { name: 'admin:audit:view', description: 'Read the audit log', category: 'System' },
    // The optional modules' rows, each as its own migration INSERTs it, so Repair puts back a module's permissions on a
    // database its migration never reached, and rewrites the labels to the same words
    // (tests/permissionCatalogueModules.test.ts holds the two together). Never a retired one (gov:issue_orders).
    { name: 'academy:view', description: 'Use the Academy (browse, enrol, learn)', category: 'Academy' },
    { name: 'academy:instruct', description: 'Instruct Courses & Run Sessions', category: 'Academy' },
    { name: 'academy:manage', description: 'Manage Academy (approve, certify, award)', category: 'Academy' },
    { name: 'blueprint:view', description: 'Browse Blueprint Registry', category: 'Blueprints' },
    { name: 'blueprint:register', description: 'Register & Manage Own Blueprints', category: 'Blueprints' },
    { name: 'blueprint:request', description: 'Raise Crafting Requests', category: 'Blueprints' },
    { name: 'blueprint:craft', description: 'Claim & Fulfil Crafting Requests', category: 'Blueprints' },
    { name: 'blueprint:manage', description: 'Moderate Org Blueprints', category: 'Blueprints' },
    { name: 'finance:view', description: 'View Org Finances', category: 'Finances' },
    { name: 'finance:deposit', description: 'Submit Deposit Claims', category: 'Finances' },
    { name: 'finance:withdraw_request', description: 'Request Withdrawals', category: 'Finances' },
    { name: 'finance:approve', description: 'Approve / Reject Pending Entries', category: 'Finances' },
    { name: 'finance:manage', description: 'Manage Accounts, Adjustments, Reversals', category: 'Finances' },
    { name: 'finance:admin', description: 'Configure Finances Module', category: 'Finances' },
    { name: 'marketplace:view', description: 'Browse Marketplace', category: 'Marketplace' },
    { name: 'marketplace:list', description: 'Create & Manage Own Listings', category: 'Marketplace' },
    { name: 'marketplace:contract', description: 'Propose & Accept Contracts', category: 'Marketplace' },
    { name: 'marketplace:admin', description: 'Moderate Org Marketplace', category: 'Marketplace' },
    { name: 'qm:view', description: 'View Org Armoury', category: 'Quartermaster' },
    { name: 'qm:request', description: 'Request Issuance of Items', category: 'Quartermaster' },
    { name: 'qm:manage', description: 'Manage Inventory & Issuances', category: 'Quartermaster' },
    { name: 'qm:admin', description: 'Configure Catalog, Locations, Module', category: 'Quartermaster' },
    { name: 'warehouse:view', description: 'View Org Warehouse', category: 'Warehouse' },
    { name: 'warehouse:request', description: 'Request Withdrawal of Bulk Stock', category: 'Warehouse' },
    { name: 'warehouse:manage', description: 'Manage Stock, Transfers & Withdrawals', category: 'Warehouse' },
    { name: 'warehouse:admin', description: 'Configure Commodity Catalog', category: 'Warehouse' },
];

/**
 * Admin › Database Tools › Repair (`admin:db:repair`, admin:config:roles). The steps that change who holds which permissions (the
 * re-seed of the default sets, the Admin set's sync onto every permission, role-less members put on the Member set) run only for
 * an actor on the org's system Admin ROLE ID (read from the database in the org, never the actor object; a failed read is not an
 * Admin). Anyone else holding admin:config:roles gets the rest (the catalogue, the system flags, the Client set's strip) and the
 * answer says, in words, that some fixes were left for an Admin. Repair names no Admin: an org with nobody on the Admin role is
 * told its owner names one from the server settings.
 */
export async function repairDatabase(organizationId: string | undefined, actor: { id?: number | null }) {
    // The global permissions repair (steps 0) is system-wide by design and
    // can run without an org context. Every other step writes data scoped
    // to a single org and therefore requires `organizationId` — fail fast
    // here so we don't silently skip the repair and mislead the admin.
    if (!organizationId) {
        throw new Error('Organization ID is required for the database repair to ensure tenant isolation');
    }
    const actorId = actor?.id;
    if (typeof actorId !== 'number' || !Number.isSafeInteger(actorId) || actorId <= 0) {
        throw refusedDenial(ACTOR_UNKNOWN_WORDS, { auditEvent: 'authz.denied', fields: { organizationId } });
    }
    log.info('repair starting', { organizationId });
    const actorIsAdmin = await repairActorOnAdminRole(organizationId, actorId);
    // A privilege-moving step this actor could not run, though it had something to do: said in words.
    let leftForAdmin = false;

    // A step that failed is said in the answer (stepsFailed), never only logged.
    let stepsFailed = false;

    // 0. Repair Global Permissions (Unrestricted by Org, these are system-wide definitions)
    const { data: existingPerms } = await supabase.from('permissions')
        .select('name')
        .order('id', { ascending: true })
        .limit(PERMISSION_CATALOG_LIMIT);
    const existingPermNames = new Set((existingPerms || []).map((p: { name: string }) => p.name));

    // Find missing permissions
    const missingPerms = GLOBAL_PERMISSIONS.filter(p => !existingPermNames.has(p.name));

    if (missingPerms.length > 0) {
        log.info('repair adding missing permissions', { count: missingPerms.length });
        const { error } = await supabase.from('permissions').insert(missingPerms);
        if (error) { stepsFailed = true; log.error('failed to add missing permissions', { err: error }); }
        else log.info('repair added permissions', { count: missingPerms.length });
    } else {
        log.info('repair all global permissions present');
    }

    // Also update descriptions for existing permissions. One that did not go through is said (stepsFailed).
    for (const perm of GLOBAL_PERMISSIONS) {
        if (existingPermNames.has(perm.name)) {
            const { error: describeError } = await supabase.from('permissions')
                .update({ description: perm.description, category: perm.category })
                .eq('name', perm.name);
            if (describeError) { stepsFailed = true; log.error('repair could not update a permission description', { code: describeError.code }); }
        }
    }

    // 1. Fix Users with missing roles & Org specific seeds
    let clientUnplaced = '';
    let adminUnchecked = false;
    let noAdmin = false;
    let setsUnchecked = false;
    if (organizationId) {
        let triggerSeed = false;

        // Check if Roles exist. A count that failed is not zero: read as zero it re-seeded, and the seed gives back every
        // default the org took away. Nothing is re-seeded on it, and Repair says so.
        const { count: roleCount, error: roleCountError } = await supabase.from('roles').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId);
        if (roleCountError || typeof roleCount !== 'number') {
            setsUnchecked = true;
            log.error('repair could not count the roles; nothing re-seeded', { organizationId, err: roleCountError });
        } else if (roleCount < 4) {
            log.info('repair roles missing; flagging for re-seed', { roleCount });
            triggerSeed = true;
        } else {
            // Check if Admin Role has Permissions
            const sysRoles = await getSystemRoles(organizationId);
            if (sysRoles.admin) {
                // role_permissions has no `id` column — its key is (role_id, permission_id). A
                // failed count now re-seeds nothing: the sync still runs.
                const { count: adminPerms, error: adminPermsError } = await supabase.from('role_permissions')
                    .select('role_id', { count: 'exact', head: true })
                    .eq('role_id', sysRoles.admin.id);
                if (adminPermsError || typeof adminPerms !== 'number') {
                    setsUnchecked = true;
                    log.error('repair could not count the admin role permissions', { organizationId, err: adminPermsError });
                } else if (adminPerms < 5) { // Admin should have ~60+ perms
                    log.info('repair admin permissions missing; flagging for re-seed', { adminPerms });
                    triggerSeed = true;
                }
            } else {
                // No Admin set placed: whether its permissions are complete was not checked.
                setsUnchecked = true;
            }
        }

        if (triggerSeed && !actorIsAdmin) {
            // The re-seed gives the defaults back to every set; only the system Admin role runs it.
            leftForAdmin = true;
            triggerSeed = false;
            log.info('repair left the re-seed for an Admin', { organizationId });
        }
        if (triggerSeed) {
            log.info('repair triggering seed process');
            // Both stops below come after the seed has written, so each is `attempted` and the console files its
            // people.permission_sets.repair_failed line (lib/db/auditLog.ts), never nothing: every throw of the seed follows its
            // first wave's writes (and its permissions-read throw the roles insert), a refused roles write does not stop its
            // grants (the Member and Client defaults written again, the Admin set given every permission), and a refused
            // write's commit is not known (an answer lost after it landed).
            let grantsFailed: boolean;
            let rolesFailed: boolean;
            try {
                const result = await seedNewOrganization(organizationId);
                grantsFailed = result?.grantsFailed === true;
                rolesFailed = result?.rolesFailed === true;
                log.info('repair re-seed complete', { result });
            } catch (e) {
                // Our label and the code (an Error's name), never the words: a seed step's throw may carry the database's.
                const code = e !== null && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : null;
                log.error('repair re-seed failed', { organizationId, code, ...(e instanceof Error ? { name: e.name } : {}) });
                return { success: false, message: REPAIR_SEED_FAILED_WORDS, stepsFailed: true, attempted: true };
            }
            // The seeder logs a role grant that did not go in and returns (lib/db/seeder.ts), so its own answer says whether
            // the write of the roles' defaults was refused: that is the re-seed failing, said as a throw is, before anything
            // below (the members with no set among it) leans on a role re-created holding nothing. Never a read of the roles
            // for any grant: a re-seed runs over the slots that survived, and their grants from before would read as held.
            // A refused roles write is the same: a seeded role it needed is not there (and a later Repair re-seeds again).
            if (grantsFailed || rolesFailed) {
                log.error('repair re-seed could not write the seeded roles or their defaults', { organizationId, rolesFailed, grantsFailed });
                return { success: false, message: REPAIR_SEED_FAILED_WORDS, stepsFailed: true, attempted: true };
            }
        }

        // Sync Admin Role Permissions — ensure admin role has ALL permissions.
        // Catches newly-added permissions (e.g. gov:*) that weren't present at seed time. It runs after a re-seed too: the
        // seed grants only a slot that carries its own name, so a renamed Admin set gets every permission here.
        const syncRoles = await getSystemRoles(organizationId);
        // An Admin set the first read found and this one did not: the sync did not run, and Repair says so.
        if (!syncRoles.admin) setsUnchecked = true;
        if (syncRoles.admin) {
            // Read and counted for everyone; written only for the system Admin role. Every catalogue row except
            // a retired one (lib/retiredPermissions.ts): Repair never gives the Admin role a permission that
            // gates nothing, and never takes away one it already holds.
            const { data: allPerms, error: allPermsError } = await supabase.from('permissions')
                .select('id, name')
                .order('id', { ascending: true })
                .limit(PERMISSION_CATALOG_LIMIT);
            const { data: currentAdminPerms, error: currentAdminPermsError } = await supabase.from('role_permissions')
                .select('permission_id').eq('role_id', syncRoles.admin.id)
                .order('permission_id', { ascending: true })
                .limit(PERMISSION_CATALOG_LIMIT);

            if (allPermsError || currentAdminPermsError) {
                stepsFailed = true;
                log.error('repair could not read the admin role permissions; none synced', { organizationId, err: allPermsError ?? currentAdminPermsError });
            }
            const adminRoleId = syncRoles.admin.id;
            const currentPermIds = new Set((currentAdminPerms || []).map((rp: { permission_id: number }) => rp.permission_id));
            const missingRolePerms = (allPermsError || currentAdminPermsError ? [] : allPerms || [])
                .filter((p: { id: number; name: string }) => !currentPermIds.has(p.id) && !isRetiredPermission(p.name))
                .map((p: { id: number }) => ({ role_id: adminRoleId, permission_id: p.id }));

            if (missingRolePerms.length > 0 && !actorIsAdmin) {
                leftForAdmin = true;
                log.info('repair left the admin role sync for an Admin', { organizationId, count: missingRolePerms.length });
            } else if (missingRolePerms.length > 0) {
                log.info('repair adding missing permissions to admin role', { count: missingRolePerms.length });
                const { error: rpError } = await supabase.from('role_permissions')
                    .upsert(missingRolePerms, { ignoreDuplicates: true });
                if (rpError) { stepsFailed = true; log.error('repair failed to sync admin permissions', { err: rpError }); }
                else log.info('repair admin role now has all permissions', { count: (allPerms || []).length });
            }
        }

        // Ensure is_system is set on the 4 system roles, by name (handles orgs that predate the flag), by planSystemFlags
        // (lib/clientRolePlacement.ts) over every role of the org. A seeded name is flagged ONLY while no system role
        // carries it and no slot the system roles place holds it (trimmed, any case): a second system role named Client
        // leaves the runtime unable to place the Client, and every member, the Admin too, is then refused as one. The Client
        // by name is flagged only where the runtime already places that role (an org from before the flag) or, unplaced,
        // where every other role carries a seeded name: a role carrying any other name, flagged or not, may be the renamed
        // Client, and a custom set named Client would take its place and let the real Clients through every Client gate.
        // Then it stays unplaced (fail closed) and the answer says why, in words. A placed Client stays on its role. A
        // failed or over-long read flags nothing; a flag written is read at once (the cached placement dropped), never a TTL
        // later.
        let flagPlan: SystemFlagPlan | undefined;
        let rolesAfterFlags: Array<{ id: number; name: string; is_system: boolean | null }> | undefined;
        const { data: orgRoles, error: orgRolesErr } = await supabase.from('roles').select('id, name, is_system')
            .eq('organization_id', organizationId).order('id', { ascending: true }).limit(ROLE_READ_CAP + 1);
        if (orgRolesErr) {
            log.warn('repair could not read the roles; no role flagged', { organizationId, code: orgRolesErr.code });
        } else {
            const roles = orgRoles || [];
            flagPlan = planSystemFlags(roles.slice(0, ROLE_READ_CAP), roles.length <= ROLE_READ_CAP);
            let written = new Set<number>();
            if (flagPlan.flag.length > 0) {
                const { error: flagErr } = await supabase.from('roles').update({ is_system: true })
                    .eq('organization_id', organizationId).in('id', flagPlan.flag);
                if (flagErr) log.warn('repair could not flag the system roles', { organizationId, code: flagErr.code });
                else written = new Set(flagPlan.flag);
                cache.invalidate(`system_roles:${organizationId}`);
            }
            rolesAfterFlags = roles.map((r) => (written.has(r.id) ? { ...r, is_system: true } : r));
        }

        // Use getSystemRoles helper for all subsequent lookups (works with renamed roles)
        const repairedRoles = await getSystemRoles(organizationId);
        if (!repairedRoles.client) {
            clientUnplaced = (rolesAfterFlags && clientUnplacedWords(rolesAfterFlags, flagPlan)) || REPAIR_CLIENT_UNREAD_WORDS;
        }

        // Fix Client role: strip any permissions beyond the canonical defaults
        const ALLOWED_CLIENT_PERMS = CLIENT_DEFAULT_PERMS;
        const clientRole = repairedRoles.client;
        if (clientRole) {

            const { data: clientRolePerms, error: clientRolePermsError } = await supabase.from('role_permissions')
                .select('permission_id, permissions!inner(name)')
                .eq('role_id', clientRole.id)
                .order('permission_id', { ascending: true })
                .limit(PERMISSION_CATALOG_LIMIT);

            if (clientRolePermsError) {
                stepsFailed = true;
                log.error('repair could not read the client role permissions; none stripped', { organizationId, err: clientRolePermsError });
            }
            const excessPermIds = (clientRolePerms as Array<{ permission_id: number; permissions: { name: string } }> | null || [])
                .filter((rp) => !ALLOWED_CLIENT_PERMS.includes(rp.permissions.name))
                .map((rp) => rp.permission_id);

            if (excessPermIds.length > 0) {
                log.info('repair stripping excess permissions from client role', { count: excessPermIds.length, organizationId });
                const { error: stripError } = await supabase.from('role_permissions')
                    .delete()
                    .eq('role_id', clientRole.id)
                    .in('permission_id', excessPermIds);
                if (stripError) { stepsFailed = true; log.error('repair failed to strip the client role permissions', { organizationId, err: stripError }); }
                // What drifted onto the Client role can never have held a net, and now it holds none.
                signalOrgCheck(organizationId, 'role_permissions');
            }
        }

        // Fix Users with null roles in this org. Putting a member on the Member set gives them its permissions, so only the
        // system Admin role writes it; anyone else is told when there is someone to place.
        if (repairedRoles.member && actorIsAdmin) {
            const { error: userError } = await supabase.from('users').update({ role_id: repairedRoles.member.id }).eq('organization_id', organizationId).is('role_id', null);
            if (userError) { stepsFailed = true; log.error('repair failed for users', { err: userError }); }
        } else if (repairedRoles.member) {
            const { count: roleless, error: rolelessError } = await supabase.from('users').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).is('role_id', null);
            if (rolelessError || typeof roleless !== 'number') { stepsFailed = true; log.error('repair could not count the members with no set', { organizationId, code: rolelessError?.code }); }
            else if (roleless > 0) leftForAdmin = true;
        }

        // It made the org's earliest live non-Client member one when it counted none, for any admin:config:roles holder, outside
        // the roles editor's rule. Only the system Admin role may put a member on that role, and an org where its actor holds it
        // always has one, so the step is gone: an org with none is told, in words, that its owner names one from the server
        // settings (org:set_member_role). A count that failed is said as such.
        if (repairedRoles.admin) {
            const { count: adminCount, error: adminCountError } = await supabase.from('users').select('id', { count: 'exact', head: true })
                .eq('role_id', repairedRoles.admin.id).eq('organization_id', organizationId).is('deleted_at', null);
            if (adminCountError || typeof adminCount !== 'number') {
                adminUnchecked = true;
                log.error('repair could not count the admins', { organizationId, err: adminCountError });
            } else if (adminCount === 0) {
                noAdmin = true;
            }
        }
    }
    // NO GLOBAL FALLBACK. The removed branch picked the lowest-id system role
    // from WHICHEVER tenant happened to own it and stamped it onto every
    // null-role user across EVERY tenant — a cross-tenant role assignment, and
    // the roster embeds role:roles!inner(...), so org A's role row would render
    // on org B's members. It was already dead code; the guard at the top of this
    // function throws on a missing org.

    // The Client still unplaced: Repair did what it could and says, in words, what it could not place and why (the console
    // shows it as a warning). Every Client gate keeps failing closed until it is resolved.
    const left = [clientUnplaced, adminUnchecked ? REPAIR_ADMIN_UNREAD_WORDS : '', noAdmin ? REPAIR_NO_ADMIN_WORDS : '', setsUnchecked ? REPAIR_SETS_UNREAD_WORDS : '', leftForAdmin ? REPAIR_LEFT_FOR_ADMIN_WORDS : '', stepsFailed ? REPAIR_STEPS_FAILED_WORDS : ''].filter(Boolean).join(' ');
    if (left) {
        return {
            success: true,
            message: `Database repair complete. ${left}`,
            ...(leftForAdmin ? { leftForAdmin: true } : {}),
            ...(clientUnplaced ? { clientRoleUnplaced: true } : {}),
            ...(adminUnchecked ? { adminUnchecked: true } : {}),
            ...(noAdmin ? { noAdmin: true } : {}),
            ...(setsUnchecked ? { setsUnchecked: true } : {}),
            ...(stepsFailed ? { stepsFailed: true } : {}),
        };
    }
    return { success: true, message: "Database repair complete." };
}

/** Is the Repair's actor on the org's system Admin ROLE ID? Read in the org; a read that fails, or no row, is not. */
async function repairActorOnAdminRole(organizationId: string, actorId: number): Promise<boolean> {
    const { data, error } = await supabase.from('users').select('id, role_id')
        .eq('id', actorId).eq('organization_id', organizationId).is('deleted_at', null).maybeSingle();
    if (error) {
        log.warn('repair could not read its actor; the Admin steps are left', { organizationId, code: error.code });
        return false;
    }
    const sysRoles = await getSystemRoles(organizationId);
    const roleId = (data as { role_id: number | null } | null)?.role_id ?? null;
    return !!sysRoles.admin && roleId !== null && roleId === sysRoles.admin.id;
}

/** Repair's words when a fix that changes who holds which permissions was due and the actor is not on the Admin role. */
export const REPAIR_LEFT_FOR_ADMIN_WORDS = 'Some fixes change who holds which permissions, so they were left for an Admin to run Repair.';

/** Repair's words when it could not tell whether the org has an Admin. */
export const REPAIR_ADMIN_UNREAD_WORDS = "Repair couldn't check whether this org has an Admin. Run Repair again.";

/** Repair's words for an org with nobody on the Admin role. Repair names no Admin; the org's owner does, from the portal. */
export const REPAIR_NO_ADMIN_WORDS = "Nobody holds the Admin role. Whoever runs this server restarts it: a new setup code is in its log, and whoever enters it gets the Admin role.";

/** Repair's words when it could not count the org's sets or the Admin set's permissions: no default was put back on a guess. */
export const REPAIR_SETS_UNREAD_WORDS = "Repair couldn't check whether this org's permission sets are complete, so it put none of them back to the defaults. Run Repair again.";

/** Repair's words when a fix it tried could not be written (or what it needed could not be read): the rest went through. */
export const REPAIR_STEPS_FAILED_WORDS = "Repair couldn't finish every fix, so some records were left as they were. Run Repair again.";

/**
 * Repair's words when the default sets could not all be put back: it stopped there. Some may have gone back before it stopped
 * (the answer is `attempted`), so the words never say none did. The cause goes to the log only.
 */
export const REPAIR_SEED_FAILED_WORDS = "Repair couldn't finish putting this org's default permission sets back, so it stopped there. Run Repair again.";

/** Repair's words when it could not read the roles it needed to place the Client (clientUnplacedWords covers every read shape). */
const REPAIR_CLIENT_UNREAD_WORDS = "Repair could not identify this org's Client set: its permission sets could not be read. Until it is identified, every member is treated as a Client and kept out of what Clients cannot use. Run Repair again, or ask whoever runs this server.";

/**
 * The account row for a Supabase Auth user, keyed by its id. The email is written only once Supabase has confirmed it:
 * an org transfer finds its recipient by this email, so an unconfirmed address is never recorded as the account's.
 * With none confirmed nothing is written and the call is refused in words (/api/portal refuses that user first).
 */
export async function ensurePlatformUser(id: string, email: string | null | undefined, emailConfirmedAt: string | null | undefined) {
    const confirmed = typeof emailConfirmedAt === 'string' && emailConfirmedAt !== '' && typeof email === 'string' && email !== '';
    if (!confirmed) throw new Error('Sign in with a Discord account whose email address is verified.');
    const { error } = await supabase.from('platform_users').upsert({
        id,
        email
    }, { onConflict: 'id' });
    if (error) handleSupabaseError({ error, message: 'Failed to ensure platform user' });
}

export async function createOrganization(name: string, slug: string, ownerId: string, status: string = 'incomplete', opts: { operator?: boolean } = {}) {
    // The name as it reads, for both org:create doors and support's provision; nothing to be seen is refused before any write.
    const orgName = orgNameToStore(name);
    // Authoritative slug gate — runs for BOTH org:create entry points. Normalise + enforce
    // the format regex + the banned/reserved subdomain list (checkSlugAvailability) so a
    // direct caller can't register a banned/impersonation or route-breaking slug.
    const normalizedSlug = String(slug || '').trim().toLowerCase();
    if (!SUBDOMAIN_FORMAT.test(normalizedSlug)) {
        throw new Error("Invalid slug format. Must be 3-32 characters, lowercase alphanumeric and hyphens, no leading/trailing hyphens.");
    }
    const slugAvailable = await checkSlugAvailability(normalizedSlug, { ownerId }, opts);
    if (!slugAvailable) {
        throw new Error("This subdomain is not available. It may be reserved or already in use.");
    }
    slug = normalizedSlug;

    const { data, error } = await supabase.from('organizations').insert({
        name: orgName,
        slug,
        owner_id: ownerId,
        subscription_status: status
    }).select('id, slug, name, owner_id, subscription_status').single();
    if (error) handleSupabaseError({ error, message: 'Failed to create organization' });
    if (!data) throw new Error('Failed to create organization: no row returned');
    return data;
}

/** deleteOrganization's `ownerId` no longer owns the organisation (a transfer accepted meanwhile): nothing more was done to it. */
export class OrgOwnerMoved extends Error {
    constructor() {
        super('This organisation has moved to another owner, so it was not deleted.');
        this.name = 'OrgOwnerMoved';
    }
}

/** The organisation is still `ownerId`'s, read before each step that acts on it; a failed read throws, a moved one OrgOwnerMoved. */
async function assertStillOwnedBy(id: string, ownerId: string): Promise<void> {
    const { data, error } = await supabase.from('organizations').select('id').eq('id', id).eq('owner_id', ownerId).maybeSingle();
    if (error) handleSupabaseError({ error, message: 'Failed to read organization' });
    if (!data) throw new OrgOwnerMoved();
}

/**
 * Deletes an organisation. With `ownerId` (the account delete), every step that acts on it waits on a fresh read that it is
 * still that account's, and the final DELETE carries the owner too: a transfer the recipient accepted meanwhile leaves their
 * organisation whole (OrgOwnerMoved, thrown before the next step).
 */
/** Said when an unpaid sign-up being removed was paid for, set up or moved meanwhile: it is kept. */
export class SignUpNoLongerUnpaid extends Error {
    constructor() {
        super('This sign-up was paid for or moved meanwhile, so it was kept.');
        this.name = 'SignUpNoLongerUnpaid';
    }
}

/**
 * `onlyUnpaidSignUp`: the row goes only while it is still a sign-up never paid for (`incomplete`, no subscription, no
 * operator's plan), else SignUpNoLongerUnpaid and nothing of the row is deleted.
 */
export async function deleteOrganization(id: string, opts: { ownerId?: string; onlyUnpaidSignUp?: boolean } = {}) {
    const stillOwned = async () => { if (opts.ownerId) await assertStillOwnedBy(id, opts.ownerId); };
    // first, every subscription released from it (054) that no organisation holds and Stripe still bills ends: the cascade takes
    // 054's row and a cut-short transfer's request, so nothing would end the sender's after it. A failure throws in words and
    // the org stays.
    await stillOwned();
    // The partner sweep BEFORE the cascade (lib/db/alliances/gone.ts): every key and feed any pair provisioned, the
    // partners' included, withdrawn first (a failure throws and the org stays), then each partner's owed rows naming it
    // resolved and its sharing row ended. Loaded at the call: lib/db/alliances.ts imports this module.
    const { allianceOrgGone } = await import('./alliances/gone.js');
    await stillOwned();
    await allianceOrgGone(id);
    // The org's open offers with other orgs withdrawn, every owed row naming it there resolved. Never throws. After the
    // delete, the contracts whose two orgs are both gone are dropped (the clock is the backstop).
    const { marketplaceOrgGone } = await import('./marketplace/gone.js');
    await stillOwned();
    await marketplaceOrgGone(id);
    // Every hull lent to it stays open (the hull is still out) and each lending org's owners are told once
    // (lib/db/fleetGone.ts fleetOrgGone). Never throws.
    const { fleetOrgGone } = await import('./fleetGone.js');
    await stillOwned();
    await fleetOrgGone(id);
    // Rely on CASCADE delete for related data (users, settings, units, etc.)
    const deleteIt = () => {
        let doomed = supabase.from('organizations').delete().eq('id', id);
        if (opts.ownerId) doomed = doomed.eq('owner_id', opts.ownerId);
        if (opts.onlyUnpaidSignUp) doomed = doomed.eq('subscription_status', 'incomplete').is('stripe_subscription_id', null).eq('tier_override', false);
        return doomed.select('id');
    };
    let { data: gone, error } = await deleteIt();
    // The cascade locks its tables in an order of its own: against another act on the same rows the database may pick this one to give way.
    if (error?.code === '40P01') ({ data: gone, error } = await deleteIt());
    if (error) handleSupabaseError({ error, message: 'Failed to delete organization' });
    if (opts.onlyUnpaidSignUp && (gone ?? []).length === 0) throw new SignUpNoLongerUnpaid();
    if (opts.ownerId && (gone ?? []).length === 0) throw new OrgOwnerMoved();
    const { dropMarketplaceOrphans } = await import('./marketplace/clock.js');
    await dropMarketplaceOrphans();
    // Its Discord link went with the cascade: the gateway worker here lists the links at its next tick and closes the socket
    // (lib/discordGateway/registry.ts; import-free).
    const { pokeGatewayLinks } = await import('../discordGateway/registry.js');
    pokeGatewayLinks();
    // Its public page is gone with it, and so is its line on the open web.
    invalidatePublicPage(id);
    invalidatePublicOrgs();
    // Storage objects are NOT part of the FK cascade — purge the org's media prefixes
    // from both buckets so its uploads don't orphan forever after offboarding. Best-effort.
    await purgeOrgMediaPrefix(id);
    return { success: true };
}

// Reuses the 'user_update' realtime event (mapped to main subset in
// DataContext) to push reference-data + per-user-record changes to other
// clients. Postgres_changes for the units table is also mapped to main but
// has been observed to silently miss in some sessions; the explicit
// broadcast is the reliable path and matches the documented contract in
// DataContext's realtime handler.
//
// Pass `userId` when the change targets a specific user's heavy fields
// (certifications, commendations) so the recipient's AuthContext listener
// can re-hydrate currentUser. Omit it for broad reference-data changes
// (units) — the listener re-fetches conservatively for empty payloads too.
function broadcastReferenceDataUpdate(organizationId?: string, userId?: number) {
    if (organizationId) broadcastToOrg(organizationId, 'user_update', userId ? { userId } : {});
}

// Accepts both the admin payload (Partial<OrganizationalUnit>) and the
// per-unit detail payload, which sends nullable FK/text fields to clear them.
// Kept wider than OrganizationalUnit so callers can pass `null` to unset.
interface UnitInput {
    id?: number;
    name?: string;
    parentUnitId?: number | null;
    sortOrder?: number;
    leaderId?: number | null;
    motto?: string | null;
    description?: string | null;
    logoUrl?: string | null;
    hasRadioChannel?: boolean;
    linkedChannelId?: string | null;
    isRestricted?: boolean;
}

/** How many units one org's cycle walk reads (lib/db.ts ORG_CONFIG_CAP: the units list's own cap). */
export const UNIT_TREE_READ_CAP = 1_000;
/** How deep the walk goes before it stops trusting the tree (lib/unitTree.ts ancestorsOf's own cap). */
export const UNIT_TREE_DEPTH_MAX = 64;
export const UNIT_CYCLE_REFUSAL = 'That would put the unit inside itself.';
export const UNIT_TREE_UNREADABLE = "The unit tree couldn't be checked. Try again.";

/**
 * Refuse a move that would make `unitId` its own ancestor: walk up from the proposed parent through
 * this org's units and refuse if the walk meets the unit. FAILS CLOSED — a read error, a read at its
 * cap (more units than one read holds) or a walk that hits the depth cap refuses the move rather than
 * guess. A loop that already exists ABOVE the new parent (not through this unit) is not this edit's.
 */
async function assertNoUnitCycle(unitId: number, parentUnitId: number, organizationId: string): Promise<void> {
    if (!organizationId) throw new Error('assertNoUnitCycle: organizationId is required');
    if (parentUnitId === unitId) throw new Error('A unit cannot be its own parent.');
    const { data, error, count } = await supabase.from('units')
        .select('id, parent_unit_id', { count: 'exact' })
        .eq('organization_id', organizationId)
        .order('id', { ascending: true })
        .limit(UNIT_TREE_READ_CAP);
    if (error) {
        log.warn('unit cycle check: units read failed', { organizationId, code: error.code });
        throw new Error(UNIT_TREE_UNREADABLE);
    }
    const rows = (data ?? []) as Array<{ id: number; parent_unit_id: number | null }>;
    if (rows.length >= UNIT_TREE_READ_CAP || (typeof count === 'number' && count > rows.length)) {
        log.warn('unit cycle check: units read saturated', { organizationId, rows: rows.length, count });
        throw new Error(UNIT_TREE_UNREADABLE);
    }
    const links = rows.map((r) => ({ id: r.id, parentUnitId: r.parent_unit_id }));
    if (!links.some((l) => l.id === parentUnitId)) throw new Error(UNIT_TREE_UNREADABLE);
    const above = ancestorsOf(links, parentUnitId, UNIT_TREE_DEPTH_MAX);
    if (above.some((u) => u.id === unitId)) throw new Error(UNIT_CYCLE_REFUSAL);
    // The walk stopped at its cap with a parent still above it: the tree is too deep to prove safe.
    const top = above.length > 0 ? above[above.length - 1] : links.find((l) => l.id === parentUnitId);
    if (above.length >= UNIT_TREE_DEPTH_MAX && top && top.parentUnitId != null && top.parentUnitId !== 0) {
        throw new Error(UNIT_TREE_UNREADABLE);
    }
}

// Cross-org id-value guard: .eq('organization_id') scopes which ROW an update
// matches, not which foreign ids get STORED in it. With no RLS backstop, an
// unvalidated parent_unit_id/leader_id VALUE could graft a unit under another
// org's tree or point leadership at a foreign user. Both unit writes resolve the
// referenced ids inside the caller's org first (fail-closed).
/**
 * Does this save MOVE an existing unit to `parentUnitId`? Its stored parent, read in-org: the same
 * parent is no move. A unit this org does not hold reads as a move (the checks then run and the
 * org-scoped update matches nothing). A read error fails CLOSED.
 */
async function unitParentChanges(unitId: number, parentUnitId: number, organizationId: string): Promise<boolean> {
    const { data, error } = await supabase.from('units').select('parent_unit_id')
        .eq('id', unitId).eq('organization_id', organizationId).maybeSingle();
    if (error) {
        log.warn('unit write: stored parent read failed', { organizationId, unitId, code: error.code });
        throw new Error(UNIT_TREE_UNREADABLE);
    }
    if (!data) return true;
    return (data.parent_unit_id ?? null) !== parentUnitId;
}

async function assertUnitRefsInOrg(data: UnitInput, organizationId?: string) {
    if (!organizationId) throw new Error('unit write: organizationId is required');
    if (data.parentUnitId != null) {
        // A save that keeps the unit where it is (a rename, a reorder of siblings — UnitModal and the
        // sort both send the parent every time) moves nothing, so it is not walked: an org that
        // already holds a loop can still rename the units in it, and a reorder costs no tree read.
        const moves = data.id != null && await unitParentChanges(data.id, data.parentUnitId, organizationId);
        if (moves && data.parentUnitId === data.id) {
            throw new Error('A unit cannot be its own parent.');
        }
        const { data: parent } = await supabase.from('units').select('id')
            .eq('id', data.parentUnitId).eq('organization_id', organizationId).maybeSingle();
        if (!parent) {
            throw new SecurityDenial('Parent unit not found in this organization.', {
                auditEvent: 'authz.cross_org.denied',
                fields: { organizationId, unitId: data.id ?? null, parentUnitId: data.parentUnitId },
            });
        }
        // Moving an existing unit: refuse a parent that sits below it (A→B→A). Only self-parent
        // was refused, and buildUnitTree then lost both units from every tree.
        if (moves && data.id != null) await assertNoUnitCycle(data.id, data.parentUnitId, organizationId);
    }
    if (data.leaderId != null) {
        const { data: leader } = await supabase.from('users').select('id')
            .eq('id', data.leaderId).eq('organization_id', organizationId).maybeSingle();
        if (!leader) {
            throw new SecurityDenial('Leader not found in this organization.', {
                auditEvent: 'authz.cross_org.denied',
                fields: { organizationId, unitId: data.id ?? null, leaderId: data.leaderId },
            });
        }
    }
}

// is_restricted ships. Both add/update first try with the column included;
// on PG 42703 (column missing) they retry without so pre-migration tenants
// can still save other unit fields. Same pattern as template_id and
// external_tools.category.
export async function addUnit(data: UnitInput, organizationId?: string) {
    // Already fail-closed via assertUnitRefsInOrg's own throw; stated explicitly so
    // the guard survives a future refactor that makes the ref check conditional.
    if (!organizationId) throw new Error('addUnit: organizationId is required');
    await assertUnitRefsInOrg(data, organizationId);
    const payload: Record<string, unknown> = {
        name: data.name,
        parent_unit_id: data.parentUnitId,
        sort_order: data.sortOrder,
        leader_id: data.leaderId,
        motto: data.motto,
        description: data.description,
        logo_url: sanitizeImageUrl(data.logoUrl),
        has_radio_channel: data.hasRadioChannel ?? true,
        linked_channel_id: data.linkedChannelId || null,
        is_restricted: !!data.isRestricted,
        organization_id: organizationId
    };
    const UNIT_RETURN_COLS = 'id, organization_id, name, parent_unit_id, sort_order, leader_id, logo_url, banner_url, motto, description, has_radio_channel, linked_channel_id';
    let { data: newUnit, error } = await supabase.from('units').insert(payload).select(UNIT_RETURN_COLS).single();
    if (error?.code === '42703' && 'is_restricted' in payload) {
        log.warn('units.is_restricted column missing — retrying without; run v16-upgrade.sql', { migration: true });
        const { is_restricted, ...slim } = payload;
        ({ data: newUnit, error } = await supabase.from('units').insert(slim).select(UNIT_RETURN_COLS).single());
    }
    handleSupabaseError({ error, message: 'Failed to create unit' });
    // `broadcastReferenceDataUpdate(organizationId)` with no userId emitted an id-less
    // `user_update`, which the client answers with callFetcher('main') — the SAME
    // fetch `reference_update` below already triggers, on the same cooldown key. The
    // window opens for the first and queues the second as a trailing call, so one unit
    // edit cost every connected member an immediate 'main' fetch plus a duplicate ten
    // seconds later. Dropped; reference_update alone carries the signal.
    await broadcastReferenceUpdate(organizationId);
    return newUnit;
}

export async function updateUnit(data: UnitInput, organizationId?: string) {
    await assertUnitRefsInOrg(data, organizationId);
    // Patch only the fields actually provided. The old shape forced
    // has_radio_channel=true and linked_channel_id=null onto ANY partial update
    // (e.g. the leader cosmetic path), silently clobbering radio wiring.
    const payload: Record<string, unknown> = {};
    if (data.name !== undefined) payload.name = data.name;
    if (data.parentUnitId !== undefined) payload.parent_unit_id = data.parentUnitId;
    if (data.sortOrder !== undefined) payload.sort_order = data.sortOrder;
    if (data.leaderId !== undefined) payload.leader_id = data.leaderId;
    if (data.motto !== undefined) payload.motto = data.motto;
    if (data.description !== undefined) payload.description = data.description;
    if (data.logoUrl !== undefined) payload.logo_url = sanitizeImageUrl(data.logoUrl);
    if (data.hasRadioChannel !== undefined) payload.has_radio_channel = !!data.hasRadioChannel;
    if (data.linkedChannelId !== undefined) payload.linked_channel_id = data.linkedChannelId || null;
    if (data.isRestricted !== undefined) payload.is_restricted = !!data.isRestricted;
    if (Object.keys(payload).length === 0) throw new Error('updateUnit: no updatable fields provided');
    // Fail closed: org is mandatory and ALWAYS chained, matching deleteUnit. Unit
    // ids are enumerable integers, so a missing org filter on this by-id update
    // would be a cross-tenant overwrite primitive.
    if (!organizationId) throw new Error('updateUnit: organizationId is required');
    // The lead before the save: a lead changing re-raises the unit's open transfer stages to the new lead.
    let leadBefore: number | null | undefined;
    if (data.leaderId !== undefined) {
        const { data: before, error: beforeError } = await supabase.from('units').select('leader_id')
            .eq('id', data.id).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error: beforeError, message: 'Failed to update unit' });
        leadBefore = (before as { leader_id: number | null } | null)?.leader_id ?? null;
    }
    const runUpdate = async (patch: Record<string, unknown>) => {
        const q = supabase.from('units').update(patch).eq('id', data.id).eq('organization_id', organizationId);
        // Same always-present column set as createUnit (excludes the migration-gated
        // is_restricted so the pre-migration retry path also works).
        return q.select('id, organization_id, name, parent_unit_id, sort_order, leader_id, logo_url, banner_url, motto, description, has_radio_channel, linked_channel_id').maybeSingle();
    };
    let { data: updatedUnit, error } = await runUpdate(payload);
    if (error?.code === '42703' && 'is_restricted' in payload) {
        log.warn('units.is_restricted column missing — retrying without; run v16-upgrade.sql', { migration: true });
        const { is_restricted, ...slim } = payload;
        ({ data: updatedUnit, error } = await runUpdate(slim));
    }
    handleSupabaseError({ error, message: 'Failed to update unit' });
    if (!updatedUnit) throw recordGoneDenial(organizationId, { unitId: auditId(data.id) });
    // Switching a unit's radio off stops its members hearing it, at once. Seeing the room stays.
    if (updatedUnit && payload.has_radio_channel === false) signalRoomCheck(organizationId, roomForUnit(Number(data.id)), 'unit_radio_off');
    if (leadBefore !== undefined && typeof data.id === 'number' && (data.leaderId ?? null) !== leadBefore) {
        try {
            const { reraiseTransferStagesForUnit } = await import('./transfers.js');
            await reraiseTransferStagesForUnit(organizationId, data.id, leadBefore);
        } catch (err) {
            log.warn('a lead change did not re-raise its transfer stages', { organizationId, unitId: data.id, err });
        }
    }
    // `broadcastReferenceDataUpdate(organizationId)` with no userId emitted an id-less
    // `user_update`, which the client answers with callFetcher('main') — the SAME
    // fetch `reference_update` below already triggers, on the same cooldown key. The
    // window opens for the first and queues the second as a trailing call, so one unit
    // edit cost every connected member an immediate 'main' fetch plus a duplicate ten
    // seconds later. Dropped; reference_update alone carries the signal.
    await broadcastReferenceUpdate(organizationId);
    return updatedUnit;
}
// A unit with live members posted to it or units under it is refused IN WORDS before anything is deleted
// (lib/db/structure.ts deleteUnitChecked), the members who have left are unlinked first, and the delete's
// own error is read. It refused by a raw 23503 with generic words before. The emit is the checked delete's.
export async function deleteUnit(id: number, organizationId?: string) {
    if (!organizationId) throw new Error('deleteUnit: organizationId is required');
    await deleteUnitChecked(organizationId, id);
}

// ── The unit's own four fields ──────────────────────────────────
// A leader's Edit used to save through admin:update_unit (admin:config:units) and 403; the cosmetic
// action built for them had no caller and no ownership check, so every Dispatcher (unit:manage:own
// is a Dispatcher default) could rename any unit, restricted ones included. `unit:manage:own` now
// means OWN: the unit's lead, a unit:manage:own holder IN the unit, or admin:config:units.

export const UNIT_NAME_MAX = 80;
export const UNIT_MOTTO_MAX = 120;
export const UNIT_DESCRIPTION_MAX = 2_000;
export const UNIT_DETAILS_DENIED = 'You can edit only your own unit.';

/** The caller as the dispatcher forces it: their id and their resolved permission set. */
export interface UnitDetailsCaller { id: number; permissions?: readonly string[] | null }

const isPositiveId = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0;

/**
 * May this caller edit the unit's name, motto, description and logo? Its lead, a unit:manage:own
 * holder whose own unit it is (users.unit_id), or an admin:config:units holder. Everything is read
 * in-org; a read error refuses (fail closed); a refusal is a SecurityDenial carrying ids only.
 * Never a role name: the permissions are the resolved set, read through permissionSatisfied.
 */
export async function assertUnitDetailsEditor(unitId: number, caller: UnitDetailsCaller, organizationId: string): Promise<void> {
    if (!organizationId) throw new Error('assertUnitDetailsEditor: organizationId is required');
    if (!isPositiveId(unitId)) throw new Error('Invalid unit.');
    if (!caller || !isPositiveId(caller.id)) {
        throw new SecurityDenial(UNIT_DETAILS_DENIED, { auditEvent: 'authz.unit_details.denied', fields: { organizationId, unitId } });
    }
    const { data: unit, error } = await supabase.from('units')
        .select('id, leader_id')
        .eq('id', unitId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) {
        log.warn('assertUnitDetailsEditor: unit read failed', { organizationId, unitId, code: error.code });
        throw new Error("This unit couldn't be checked. Try again.");
    }
    if (!unit) throw new SecurityDenial('unit does not belong to this organization', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, unitId } });

    const perms = [...(caller.permissions ?? [])];
    if (permissionSatisfied(perms, 'admin:config:units')) return;
    if (unit.leader_id === caller.id) return;
    if (permissionSatisfied(perms, 'unit:manage:own')) {
        const { data: me, error: meError } = await supabase.from('users')
            .select('unit_id')
            .eq('id', caller.id)
            .eq('organization_id', organizationId)
            .maybeSingle();
        if (meError) {
            log.warn('assertUnitDetailsEditor: caller read failed', { organizationId, unitId, code: meError.code });
            throw new Error("This unit couldn't be checked. Try again.");
        }
        if (me && me.unit_id === unitId) return;
    }
    throw new SecurityDenial(UNIT_DETAILS_DENIED, { auditEvent: 'authz.unit_details.denied', fields: { organizationId, userId: caller.id, unitId } });
}

/**
 * The unit's lead, read in THIS org: the dispatcher's leader bypass for unit:update_details. The lead
 * is read off the UNIT, not the caller's own `unit` (the unit a member sits in, which a lead need not).
 * Null when the id is not a positive integer, the unit is not this org's, or it has no lead. A read
 * error throws in words (the route answers an opaque 500, never a false 403). Ownership is still
 * decided by assertUnitDetailsEditor in the handler.
 */
export async function getUnitLeaderId(unitId: unknown, organizationId: string): Promise<number | null> {
    if (!organizationId) throw new Error('getUnitLeaderId: organizationId is required');
    if (!isPositiveId(unitId)) return null;
    const { data, error } = await supabase.from('units')
        .select('leader_id')
        .eq('id', unitId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) {
        log.warn('getUnitLeaderId: unit read failed', { organizationId, unitId, code: error.code });
        throw new Error("This unit couldn't be checked. Try again.");
    }
    const leaderId = (data as { leader_id?: unknown } | null)?.leader_id;
    return isPositiveId(leaderId) ? leaderId : null;
}

/** What a unit's editor may send: exactly four fields (the structural ones stay admin:update_unit's). */
export interface UnitDetailsPatch { name?: unknown; motto?: unknown; description?: unknown; logoUrl?: unknown }

/**
 * The four fields, bounded: name 1–80 (never blank), motto ≤ 120 and description ≤ 2,000 (blank
 * clears them), logo through sanitizeImageUrl (updateUnit). Over the cap is REFUSED, never
 * truncated. Only the keys sent are written. Throws on the first field out of bounds.
 */
export function unitDetailsPatchOf(updates: UnitDetailsPatch | null | undefined): UnitInput {
    const u = updates ?? {};
    const out: UnitInput = {};
    const oneLine = (v: unknown) => stripHtmlSingleLine(v, 100_000);
    if (u.name !== undefined) {
        const name = oneLine(u.name);
        if (name.length === 0) throw new Error('A unit needs a name.');
        if (Array.from(name).length > UNIT_NAME_MAX) throw new Error(`A unit name is at most ${UNIT_NAME_MAX} characters.`);
        out.name = name;
    }
    if (u.motto !== undefined) {
        const motto = oneLine(u.motto);
        if (Array.from(motto).length > UNIT_MOTTO_MAX) throw new Error(`A motto is at most ${UNIT_MOTTO_MAX} characters.`);
        out.motto = motto.length > 0 ? motto : null;
    }
    if (u.description !== undefined) {
        const description = sharedStripHtml(u.description, 100_000);
        if (Array.from(description).length > UNIT_DESCRIPTION_MAX) throw new Error(`A description is at most ${UNIT_DESCRIPTION_MAX.toLocaleString('en-GB')} characters.`);
        out.description = description.length > 0 ? description : null;
    }
    if (u.logoUrl !== undefined) {
        const blank = u.logoUrl === null || (typeof u.logoUrl === 'string' && u.logoUrl.trim().length === 0);
        const logoUrl = blank ? null : sanitizeImageUrl(u.logoUrl);
        if (!blank && logoUrl === null) throw new Error('The logo must be an https link to an image.');
        out.logoUrl = logoUrl;
    }
    return out;
}

/** unit:update_details — the ownership assert, then the bounded four fields. */
export async function updateUnitDetails(
    organizationId: string,
    unitId: number,
    updates: UnitDetailsPatch | null | undefined,
    caller: UnitDetailsCaller,
) {
    if (!organizationId) throw new Error('updateUnitDetails: organizationId is required');
    await assertUnitDetailsEditor(unitId, caller, organizationId);
    const patch = unitDetailsPatchOf(updates);
    return updateUnit({ id: unitId, name: patch.name, motto: patch.motto, description: patch.description, logoUrl: patch.logoUrl }, organizationId);
}

// These stamp `organization_id: organizationId` verbatim, so a falsy org writes an ORPHAN row that belongs to
// no tenant: it is invisible to every org-scoped list yet occupies the shared serial id space that the by-id
// BOLA asserts elsewhere resolve against. Same canonical guard as the update/delete siblings, which were fixed
// in the a5d0def sweep. The rank writers check their errors (a failed insert or update used to read as
// success), take the short name, refuse a rank of another org in words, and a delete is refused while live
// members hold the rank, a position names it as its minimum or a Discord role maps to it (lib/db/structure.ts).
export async function addRank(data: Partial<Rank> & { abbreviation?: unknown }, organizationId?: string) {
    if (!organizationId) throw new Error('addRank: organizationId is required');
    return addRankChecked(organizationId, data);
}
export async function updateRank(data: Partial<Rank> & { abbreviation?: unknown }, organizationId?: string) {
    // Fail closed + always org-scope this by-id update, matching deleteRank.
    if (!organizationId) throw new Error('updateRank: organizationId is required');
    await updateRankChecked(organizationId, data);
}
export async function deleteRank(id: number, organizationId?: string) {
    if (!organizationId) throw new Error('deleteRank: organizationId is required');
    await deleteRankChecked(organizationId, id);
}

// A refused insert or update is an error in words (both once ignored it and reported the save).
export async function addSpecializationTag(data: Partial<SpecializationTag>, organizationId?: string) {
    if (!organizationId) throw new Error('addSpecializationTag: organizationId is required');
    const { data: added, error } = await supabase.from('specialization_tags').insert({ name: data.name, description: data.description, icon: data.icon, image_url: sanitizeImageUrl(data.imageUrl), organization_id: organizationId }).select('id').single();
    handleSupabaseError({ error, message: 'The specialisation was not added.' });
    await broadcastReferenceUpdate(organizationId);
    return addedId(added);
}
export async function updateSpecializationTag(data: Partial<SpecializationTag>, organizationId?: string) {
    if (!organizationId) throw new Error('updateSpecializationTag: organizationId is required');
    const { data: wrote, error } = await supabase.from('specialization_tags').update({ name: data.name, description: data.description, icon: data.icon, image_url: sanitizeImageUrl(data.imageUrl) }).eq('id', data.id).eq('organization_id', organizationId).select('id');
    handleSupabaseError({ error, message: 'The specialisation was not saved.' });
    assertWroteRow(wrote, organizationId, { tagId: auditId(data.id) });

    await broadcastReferenceUpdate(organizationId);
}
// Refused in words while a live member has it or a position requires it (017's RESTRICT is the backstop); the
// delete's error is read (it was ignored, so a held tag "deleted" and stayed).
export async function deleteSpecializationTag(id: number, organizationId?: string) {
    if (!organizationId) throw new Error('deleteSpecializationTag: organizationId is required');
    await deleteSpecialisationChecked(organizationId, id);
}

export async function addCertification(data: Partial<Certification>, organizationId?: string) {
    if (!organizationId) throw new Error('addCertification: organizationId is required');
    const { data: added, error } = await supabase.from('certifications').insert({ name: data.name, description: data.description, icon: data.icon, image_url: sanitizeImageUrl(data.imageUrl), organization_id: organizationId }).select('id').single();
    handleSupabaseError({ error, message: 'The certificate was not added.' });
    await broadcastReferenceUpdate(organizationId);
    return addedId(added);
}
export async function updateCertification(data: Partial<Certification>, organizationId?: string) {
    if (!organizationId) throw new Error('updateCertification: organizationId is required');
    const patch: { name?: string; description?: string; icon?: string; image_url?: string | null; refresh_months?: number | null; refresh_set_at?: string | null } =
        { name: data.name, description: data.description, icon: data.icon, image_url: sanitizeImageUrl(data.imageUrl) };
    // The refresh interval, an explicit column. Only the months come from the client; the set time is the server's,
    // stamped when the months change (every holder counts from then) and kept when they do not.
    if (data.refreshMonths !== undefined) {
        const certId = data.id as number;
        // A certificate not of this org (missing, another org's, a malformed id) is the one 404, as the save without months
        // answers it; a read that failed is a fault, never that.
        if (!isPositiveId(certId)) throw recordGoneDenial(organizationId, { certificationId: auditId(data.id) });
        const { data: held, error: heldError } = await supabase.from('certifications').select('id').eq('id', certId).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error: heldError, message: 'The certificate was not saved.' });
        if (!held) throw recordGoneDenial(organizationId, { certificationId: certId });
        const prev: RefreshInterval = (await readCertIntervals(organizationId, [certId])).get(certId) ?? { refreshMonths: null, refreshSetAt: null };
        let next: RefreshInterval;
        try {
            next = nextRefreshInterval(prev, data.refreshMonths, new Date());
        } catch {
            throw new RenderableDenial(REFRESH_MONTHS_WORDS, {
                auditEvent: 'admin.certification.refresh_refused', outcome: 'refused', clientCode: 'REFRESH_MONTHS', httpStatus: 400,
                fields: { organizationId, certId },
            });
        }
        patch.refresh_months = next.refreshMonths;
        patch.refresh_set_at = next.refreshSetAt;
    }
    const { data: wrote, error } = await supabase.from('certifications').update(patch).eq('id', data.id as number).eq('organization_id', organizationId).select('id');
    handleSupabaseError({ error, message: 'The certificate was not saved.' });
    assertWroteRow(wrote, organizationId, { certificationId: auditId(data.id) });

    await broadcastReferenceUpdate(organizationId);
}
// Refused in words while a live member holds it or a position requires it (017's RESTRICT is the backstop); the
// delete's error is read (it was ignored, so a held certification "deleted" and stayed).
export async function deleteCertification(id: number, organizationId?: string) {
    if (!organizationId) throw new Error('deleteCertification: organizationId is required');
    await deleteCertificationChecked(organizationId, id);
}

// BOLA guards for single-user recognition writes — the bulk paths already do this,
// the single-user ones did not. targetUserId / certId / commendId are client-supplied
// and not dispatcher-forced; the service-role key bypasses RLS.
async function assertRecognitionTargetUserInOrg(userId: number, organizationId: string | undefined): Promise<void> {
    if (!organizationId) throw new Error('organizationId is required');
    const { data } = await supabase.from('users').select('id').eq('id', userId).eq('organization_id', organizationId).maybeSingle();
    if (!data) throw new SecurityDenial('Target user does not belong to this organization.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId } });
}
/** A certificate of this org, by a positive id (a malformed one is the same denial, its raw value never audited); its name. */
async function assertCertInOrg(certId: number, organizationId: string | undefined): Promise<{ name: string | null }> {
    if (!organizationId) throw new Error('organizationId is required');
    const deny = () => new SecurityDenial('Certification does not belong to this organization.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, certId: isPositiveId(certId) ? certId : null } });
    if (!isPositiveId(certId)) throw deny();
    const { data } = await supabase.from('certifications').select('id, name').eq('id', certId).eq('organization_id', organizationId).maybeSingle();
    if (!data) throw deny();
    return { name: typeof data.name === 'string' ? data.name : null };
}
/**
 * A catalogue commendation of this org, asserted, and the value an award of it stamps now (every award writer stamps through
 * this one helper, so a later catalogue edit never re-values the past). A failed read refuses: never a value of 0 for "could
 * not tell".
 */
async function commendationValueInOrg(commendId: number, organizationId: string | undefined): Promise<number> {
    if (!organizationId) throw new Error('organizationId is required');
    const { data, error } = await supabase.from('commendations').select('id, reputation_value').eq('id', commendId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'The commendation was not awarded.' });
    if (!data) throw new SecurityDenial('Commendation does not belong to this organization.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, commendId } });
    const value = (data as { reputation_value?: unknown }).reputation_value;
    return typeof value === 'number' ? value : 0;
}

/**
 * An award settles what its members were owed of that certificate (academy_award_owed resolved, then their NOT AWARDED
 * enrolments stamped). Best-effort, as a notice is: the award already stands, so a miss is logged. settleOwedAwards
 * stamps only an enrolment whose row resolved, so what missed stays NOT AWARDED with its row open, and the next award of
 * it, or the member gone, settles it.
 */
async function settleAfterAward(organizationId: string, certId: number, userIds: readonly number[], adminId: number): Promise<void> {
    if (userIds.length === 0) return;
    try {
        await settleOwedAwards(organizationId, certId, userIds, adminId);
    } catch (err) {
        log.warn('certificate award: the owed awards were not settled', { organizationId, certId, count: userIds.length, err });
    }
}

/** A member id that is not a positive whole number, on an award: refused in words (400), before anything is read. */
const AWARD_MEMBER_WORDS = 'Choose a member.';

/**
 * Nobody awards a certificate to themselves, on any award path (the record's single and bulk award, the Academy's certify
 * with the award and award_completed, which come through awardCertification): refused in words, 403, before anything is
 * written.
 */
function selfAwardRefused(organizationId: string, fields: Record<string, unknown>): RenderableDenial {
    return new RenderableDenial(ACADEMY_WORDS.SELF_AWARD.words, {
        auditEvent: 'recognition.self_award.refused', outcome: 'refused', clientCode: 'SELF_AWARD', httpStatus: ACADEMY_WORDS.SELF_AWARD.status,
        fields: { organizationId, ...fields },
    });
}

export async function awardCertification(userId: number, certId: number, adminId: number, organizationId?: string) {
    if (!organizationId) throw new Error('awardCertification: organizationId is required');
    // A whole number first: "20" matched member 20 at the write (PostgREST casts it) but not the compare below.
    if (!isPositiveId(userId)) throw new BadRequest(AWARD_MEMBER_WORDS);
    if (userId === adminId) throw selfAwardRefused(organizationId, { userId: adminId, certId });
    await assertRecognitionTargetUserInOrg(userId, organizationId);
    await assertCertInOrg(certId, organizationId);
    // UNIQUE(user_id, certification_id) + ON CONFLICT DO NOTHING RETURNING: a row back is a new award; none, the member
    // already holds it, and the award renews it.
    const { data: added, error } = await supabase.from('user_certifications')
        .upsert({ user_id: userId, certification_id: certId, awarded_by: adminId }, { onConflict: 'user_id,certification_id', ignoreDuplicates: true })
        .select('user_id');
    handleSupabaseError({ error, message: 'The certificate was not awarded.' });
    if (!added || added.length === 0) await renewHoldings(certId, [userId], adminId);
    await settleAfterAward(organizationId, certId, [userId], adminId);
    // user_certifications isn't in the postgres_changes map, so the bulk path
    // (bulkAwardCertification, below) was the only one that broadcast. Mirror it
    // here so single-user awards push to other clients too. Pass userId so the
    // recipient re-hydrates their heavy nested arrays (lite roster query omits certs).
    broadcastReferenceDataUpdate(organizationId, userId);
}

/**
 * The member and the certificate are asserted in-org; the name is read in-org before the delete; the line is written
 * only when a row went (nothing held: no line, nobody told; a racing second withdraw adds nothing).
 */
export async function revokeCertification(userId: number, certId: number, organizationId?: string, actorUserId?: number) {
    if (!organizationId) throw new Error('revokeCertification: organizationId is required');
    await assertRecognitionTargetUserInOrg(userId, organizationId);
    const { name } = await assertCertInOrg(certId, organizationId);
    const { data: gone, error } = await supabase.from('user_certifications').delete()
        .eq('user_id', userId).eq('certification_id', certId)
        .select('certification_id');
    handleSupabaseError({ error, message: 'The certificate was not withdrawn.' });
    if (!gone || gone.length === 0) return;
    await recordChange({
        organizationId, userId, kind: 'certification', fromLabel: name, toLabel: null,
        actorUserId: actorUserId ?? null, source: 'admin',
    });
    // After the line exists: an open record re-reads on this signal and must find it (revokeCommendation's order).
    broadcastReferenceDataUpdate(organizationId, userId);
}

/**
 * admin:review_certification, an awarder's "Still holds it". The member's holding is renewed (reviewed_at now, reviewed_by
 * the awarder), the date its refresh interval counts from again; a certificate that read "needs review" reads current. The
 * member and the certificate are asserted in-org (a foreign id is the cross-org denial); a member who does not hold it is
 * refused in words, 409, and nothing is written. An award of a held certificate is the same renewal, so your own is
 * someone else's to renew too (`refuseOwn`: the actor may not act on their own record, lib/ownRecord.ts), refused as
 * awarding it to yourself is.
 */
export async function reviewCertification(userId: number, certId: number, actorUserId: number, organizationId?: string, opts: { refuseOwn?: boolean } = {}): Promise<void> {
    if (!organizationId) throw new Error('reviewCertification: organizationId is required');
    if (!isPositiveId(userId)) throw new BadRequest(AWARD_MEMBER_WORDS);
    if (opts.refuseOwn !== false && userId === actorUserId) throw selfAwardRefused(organizationId, { userId: actorUserId, certId: isPositiveId(certId) ? certId : null });
    await assertRecognitionTargetUserInOrg(userId, organizationId);
    await assertCertInOrg(certId, organizationId);
    const renewed = await renewHoldings(certId, [userId], actorUserId);
    if (renewed.length === 0) {
        throw new RenderableDenial(CERT_NOT_HELD_WORDS, {
            auditEvent: 'admin.certification.review_refused', outcome: 'refused', clientCode: 'NOT_HELD', httpStatus: 409,
            fields: { organizationId, userId, certId },
        });
    }
    broadcastReferenceDataUpdate(organizationId, userId);
}

/** The most member ids a bulk `user_update` carries; over it the payload names nobody. */
export const BULK_USER_UPDATE_IDS_MAX = 100;

/**
 * The `user_update` payload after a bulk award. It carries the awarded ids (id-only, at most
 * BULK_USER_UPDATE_IDS_MAX) so a member's open record re-reads: an award is not on the lite
 * roster row, so the id-less bulk refetch alone would never show it there.
 */
export function bulkUserUpdate(awardedIds: readonly number[]): { bulk: true; count: number; userIds?: number[] } {
    const ids = awardedIds.filter((id) => Number.isSafeInteger(id) && id > 0);
    return ids.length > 0 && ids.length <= BULK_USER_UPDATE_IDS_MAX
        ? { bulk: true, count: awardedIds.length, userIds: [...ids] }
        : { bulk: true, count: awardedIds.length };
}

/**
 * Award a single certification to N users. Validates the cert belongs to the org
 * once at the top, then per-user BOLA-checks the target via the users table
 * before insert. A member who already holds it (the unique key answers 23505) has
 * the holding renewed, and every member awarded or renewed has their owed awards
 * of it settled (settleAfterAward). A repeated id is one member, awarded once.
 * Capped at 100 targets per call; client chunks at 25.
 */
export async function bulkAwardCertification(
    targetUserIds: number[],
    certificationId: number,
    adminId: number,
    organizationId: string,
): Promise<{ updated: number; total: number; skipped: number; renewed: number }> {
    if (!organizationId) throw new Error('bulkAwardCertification: organizationId is required');
    if (!Array.isArray(targetUserIds) || targetUserIds.length === 0) {
        return { updated: 0, total: 0, skipped: 0, renewed: 0 };
    }
    if (targetUserIds.length > 100) {
        throw new Error(`bulkAwardCertification: bulk action capped at 100 users per call (got ${targetUserIds.length}).`);
    }
    // Every member a whole number, or the batch is refused before the self check (a numeric string slipped past it).
    if (!targetUserIds.every(isPositiveId)) throw new BadRequest(AWARD_MEMBER_WORDS);
    // A repeated id is one member. Without this the second sight of them hit the unique key and was "renewed", counted
    // twice and named twice on the user_update.
    const members = [...new Set(targetUserIds)];
    // The awarder among the members refuses the whole batch, before anything is written (they take themselves out).
    if (members.includes(adminId)) throw selfAwardRefused(organizationId, { userId: adminId, certId: certificationId });

    // Security stage 1 (LOW 7): another org's certificate and a missing one are answered alike, the ONE 404.
    if (!isPositiveId(certificationId)) throw recordGoneDenial(organizationId, {});
    const { data: cert, error: certError } = await supabase
        .from('certifications')
        .select('id, organization_id')
        .eq('id', certificationId)
        .maybeSingle();
    handleSupabaseError({ error: certError, message: 'The certificate could not be checked. Nothing was awarded.' });
    if (!cert || (cert.organization_id && cert.organization_id !== organizationId)) {
        throw recordGoneDenial(organizationId, { certificationId });
    }

    let updated = 0;
    let skipped = 0;
    const awardedIds: number[] = [];
    // A member who already holds it (the unique key, 23505) is renewed, not skipped.
    const holders: number[] = [];
    for (const userId of members) {
        try {
            const { data: u } = await supabase
                .from('users')
                .select('id')
                .eq('id', userId)
                .eq('organization_id', organizationId)
                .maybeSingle();
            if (!u) { skipped++; continue; }
            const { error } = await supabase.from('user_certifications').insert({
                user_id: userId, certification_id: certificationId, awarded_by: adminId,
            });
            if (error?.code === '23505') { holders.push(userId); continue; }
            if (error) { skipped++; continue; }
            updated++;
            awardedIds.push(userId);
        } catch (err) {
            log.warn('bulkAwardCertification skipped user', { userId, err });
            skipped++;
        }
    }
    let renewed: number[] = [];
    if (holders.length > 0) {
        try {
            renewed = await renewHoldings(certificationId, holders, adminId);
        } catch (err) {
            log.warn('bulkAwardCertification: the renewals were not saved', { organizationId, certificationId, count: holders.length, err });
        }
    }
    skipped += holders.length - renewed.length;
    updated += renewed.length;
    awardedIds.push(...renewed);
    await settleAfterAward(organizationId, certificationId, awardedIds, adminId);
    await broadcastToOrg(organizationId, 'user_update', bulkUserUpdate(awardedIds));
    return { updated, total: members.length, skipped, renewed: renewed.length };
}

/** A catalogue line's value and ribbon, from the allowlist alone; an absent key keeps what is stored (or the column's default). */
function commendationValueFields(data: Partial<Commendation> & CommendationValueInput): { reputation_value?: number; ribbon?: string } {
    return {
        ...(data.reputationValue !== undefined ? { reputation_value: reputationValueOf(data.reputationValue) } : {}),
        ...(data.ribbon !== undefined ? { ribbon: ribbonOf(data.ribbon) } : {}),
    };
}
export async function addCommendation(data: Partial<Commendation> & CommendationValueInput, organizationId?: string) {
    if (!organizationId) throw new Error('addCommendation: organizationId is required');
    const value = commendationValueFields(data);
    const { data: added, error } = await supabase.from('commendations').insert({ name: data.name, description: data.description, icon: data.icon, image_url: sanitizeImageUrl(data.imageUrl), organization_id: organizationId, ...value }).select('id').single();
    handleSupabaseError({ error, message: 'The commendation was not added.' });
    await broadcastReferenceUpdate(organizationId);
    return addedId(added);
}
export async function updateCommendation(data: Partial<Commendation> & CommendationValueInput, organizationId?: string) {
    if (!organizationId) throw new Error('updateCommendation: organizationId is required');
    const value = commendationValueFields(data);
    const { data: wrote, error } = await supabase.from('commendations').update({ name: data.name, description: data.description, icon: data.icon, image_url: sanitizeImageUrl(data.imageUrl), ...value }).eq('id', data.id).eq('organization_id', organizationId).select('id');
    handleSupabaseError({ error, message: 'The commendation was not saved.' });
    assertWroteRow(wrote, organizationId, { commendationId: auditId(data.id) });

    await broadcastReferenceUpdate(organizationId);
}

/**
 * What each commendation is worth, for Admin's editor and nobody else. The one catalogue read that carries a value besides the
 * debrief's own (`operation:get_awards`): the bundle's read never does, or any member could add up a colleague's total from the
 * roster. Capped at PostgREST's ceiling.
 */
export async function listCommendationValues(organizationId: string): Promise<CommendationValueRow[]> {
    if (!organizationId) throw new Error('listCommendationValues: organizationId is required');
    const { data, error } = await supabase.from('commendations')
        .select('id, name, reputation_value, ribbon, catalogued')
        .eq('organization_id', organizationId)
        .order('name').order('id')
        .limit(1000);
    handleSupabaseError({ error, message: 'The commendations could not be read.' });
    return ((data ?? []) as Array<{ id: number; name: string; reputation_value: number; ribbon: string; catalogued: boolean }>)
        .map((r) => ({ id: r.id, name: r.name, reputationValue: r.reputation_value, ribbon: r.ribbon as AwardRibbon, catalogued: r.catalogued }));
}
/**
 * A commendation made in a debrief (lib/db/opAwards.ts commendationForMake). `catalogued` false is THIS OP ONLY, under the
 * award permission alone; the caller has asked for admin:config:commendations before a catalogue line. Answers its id, or null
 * when a key on (organization_id, name) holds the name: the caller reads that row and says what it means.
 */
export async function insertAwardCommendation(organizationId: string, row: { name: string; ribbon: AwardRibbon; reputationValue: number; catalogued: boolean }): Promise<number | null> {
    if (!organizationId) throw new Error('insertAwardCommendation: organizationId is required');
    const { data, error } = await supabase.from('commendations')
        .insert({ organization_id: organizationId, name: row.name, ribbon: row.ribbon, reputation_value: row.reputationValue, catalogued: row.catalogued })
        .select('id')
        .single();
    if (error?.code === '23505') return null;
    handleSupabaseError({ error, message: 'The commendations were not awarded.' });
    await broadcastReferenceUpdate(organizationId);
    return (data as { id: number }).id;
}

/** An awarded catalogue item is referenced by its awards (FK, no ON DELETE): 23503 to Postgres 17, 23001 from 18. */
const FK_RESTRICT_CODES: ReadonlySet<string> = new Set(['23503', '23001']);
export const COMMENDATION_AWARDED_REFUSAL = 'This commendation has been awarded. Withdraw the awards first.';

export async function deleteCommendation(id: number, organizationId?: string) {
    if (!organizationId) throw new Error('deleteCommendation: organizationId is required');
    // The delete is org-scoped and returns what it removed: another org's id and a missing one match nothing and get the one
    // 404 alike (no oracle, no success); an awarded one is refused by its awards' FK, in words.
    const { data: gone, error } = await supabase.from('commendations').delete().eq('id', id).eq('organization_id', organizationId).select('id');
    if (error && typeof error.code === 'string' && FK_RESTRICT_CODES.has(error.code)) throw new Error(COMMENDATION_AWARDED_REFUSAL);
    handleSupabaseError({ error, message: 'The commendation was not deleted.' });
    assertWroteRow(gone, organizationId, { commendationId: auditId(id) });

    await broadcastReferenceUpdate(organizationId);
}

// ── Citations ──────────────────────
// user_commendations.reason is NOT NULL: a blank citation used to reach the insert, fail there, and
// be counted as "skipped" (bulk) or vanish (single). It is refused, in words, before any write. The
// rule lives in lib/commendations.ts (pure) so the award forms count and refuse exactly as this does.

export { COMMENDATION_CITATION_MAX, CITATION_REQUIRED, CITATION_TOO_LONG, citationOf } from '../commendations.js';

/**
 * No award reaches the one pressing it, on any of the three doors (the debrief, a member's record, the bulk press): each stamps a
 * value, and a reputation only the member sees is raised by someone else.
 */
export const selfAwardDenial = (fields: Record<string, unknown>): RenderableDenial =>
    new RenderableDenial(AWARD_WORDS.self, { auditEvent: 'operations.award.refused', outcome: 'refused', clientCode: 'AWARD_SELF', httpStatus: 403, fields });

export async function awardCommendation(userId: number, commendId: number, reason: string, adminId: number, organizationId?: string) {
    if (!organizationId) throw new Error('awardCommendation: organizationId is required');
    // The client's value, and a string passes a strict compare: as the bulk door reads it.
    if (Number(userId) === adminId) throw selfAwardDenial({ organizationId, userId: adminId });
    const citation = citationOf(reason);
    await assertRecognitionTargetUserInOrg(userId, organizationId);
    const reputationValue = await commendationValueInOrg(commendId, organizationId);
    const { error } = await supabase.from('user_commendations').insert({ user_id: userId, commendation_id: commendId, reason: citation, awarded_by: adminId, reputation_value: reputationValue });
    handleSupabaseError({ error, message: 'The commendation was not awarded.' });
    broadcastReferenceDataUpdate(organizationId, userId);
    // The member is told (generic; the award carries its words and its author). Best-effort.
    await tellCommended(organizationId, { userIds: [userId], actorUserId: adminId });
}

/**
 * Withdraw an award. The award row is hard-deleted (the award leaves the record); the history keeps
 * "<award> withdrawn by <officer>" through recordChange (`kind: 'commendation'`, the award's name only:
 * never the citation or who gave it), and the member is told, bell only. `actorUserId` is the
 * dispatcher-forced caller (never told about their own act).
 */
export async function revokeCommendation(id: number, organizationId?: string, actorUserId?: number) {
    if (!organizationId) throw new Error('revokeCommendation: organizationId is required');
    // The award is read THROUGH its member's org (user_commendations has no organization_id): an inner embed filtered to
    // this org, so another org's award reads as missing, and both get the one 404. Only a positive id is looked up;
    // anything else is missing too.
    if (!isPositiveId(id)) throw recordGoneDenial(organizationId, {});
    const { data: row, error: readError } = await supabase.from('user_commendations')
        .select('user_id, commendation_id, member:users!user_commendations_user_id_fkey!inner(organization_id)')
        .eq('id', id).eq('member.organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: readError, message: 'The commendation was not withdrawn.' });
    if (!row) throw recordGoneDenial(organizationId, { awardId: id });
    // The award's name, for the history line: read in-org (a legacy award pointing at another org's
    // catalogue never lends that org's name) and BEFORE the delete (the delete unblocks a catalogue
    // delete). Best-effort: a failed or missing read leaves the line without a name, never the
    // withdrawal undone.
    const name = await commendationNameFor(row.commendation_id, organizationId);
    const { data: gone, error } = await supabase.from('user_commendations').delete()
        .eq('id', id).eq('user_id', row.user_id)
        .select('id');
    handleSupabaseError({ error, message: 'The commendation was not withdrawn.' });
    // A second withdraw racing this one deleted nothing: no second line, nobody told twice, and no success.
    assertWroteRow(gone, organizationId, { awardId: id });
    await recordChange({
        organizationId, userId: row.user_id, kind: 'commendation', fromLabel: name, toLabel: null,
        actorUserId: actorUserId ?? null, source: 'admin',
    });
    // After the line exists: an open record re-reads on this signal and must find it (updateUser's order).
    broadcastReferenceDataUpdate(organizationId, row.user_id ?? undefined);
    // The member whose record it left (the act names the award alone), so the console re-reads that member's own row.
    return { userId: row.user_id };
}

/** A catalogue commendation's name in THIS org; null (logged) on a miss or a read error. Never throws. */
async function commendationNameFor(commendationId: unknown, organizationId: string): Promise<string | null> {
    if (!isPositiveId(commendationId)) return null;
    try {
        const { data, error } = await supabase.from('commendations')
            .select('name')
            .eq('id', commendationId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        if (error || !data) {
            log.warn('revokeCommendation: award name not read; the line is written without it', { organizationId, code: error?.code ?? 'not_found' });
            return null;
        }
        return typeof data.name === 'string' ? data.name : null;
    } catch (err) {
        log.warn('revokeCommendation: award name not read; the line is written without it', { organizationId, err });
        return null;
    }
}

/**
 * Award a single commendation to N users with ONE shared citation (required — a blank one is refused
 * in words before anything is written). The commendation is asserted in-org once; the targets are
 * read in-org in one query (anyone else is `skipped`) and awarded in ONE insert, so a failed insert
 * writes nothing and says so. Awarding the same commendation again in a later call is allowed (no
 * UNIQUE); a duplicate id within one call is awarded once. The awarded members are told in ONE
 * notice call (a bulk call is one emit, not N).
 *
 * `{ operationUuid }`: the debrief's award. The targets are also held to that operation's roster and to live members (the
 * caller has refused a guest in words and asserted the operation), each award names the operation and a member already
 * holding this award from it is left alone, so a double press awards once (043's partial index, which PostgREST's on_conflict
 * cannot name: 42P10, so the rows are read first and a 23505 from a press racing this one drops to one row at a time).
 * `awardedIds` and `alreadyIds` ride only on this path.
 */
export async function bulkAwardCommendation(
    targetUserIds: number[],
    commendationId: number,
    reason: string | null,
    adminId: number,
    organizationId: string,
    opts: { operationUuid?: string } = {},
): Promise<{ updated: number; total: number; skipped: number; awardedIds?: number[]; alreadyIds?: number[] }> {
    if (!organizationId) throw new Error('bulkAwardCommendation: organizationId is required');
    if (Array.isArray(targetUserIds) && targetUserIds.some((v) => Number(v) === adminId)) throw selfAwardDenial({ organizationId, userId: adminId });
    const citation = citationOf(reason);
    if (!Array.isArray(targetUserIds) || targetUserIds.length === 0) {
        return { updated: 0, total: 0, skipped: 0 };
    }
    if (targetUserIds.length > 100) {
        throw new Error(`bulkAwardCommendation: bulk action capped at 100 users per call (got ${targetUserIds.length}).`);
    }
    const reputationValue = await commendationValueInOrg(commendationId, organizationId);
    const operationUuid = opts.operationUuid;

    const wanted = [...new Set(targetUserIds.map((v) => (typeof v === 'number' ? v : Number(v))))]
        .filter((v) => Number.isInteger(v) && v > 0);
    let awarded: number[] = [];
    let already: number[] = [];
    if (wanted.length > 0) {
        let memberRead = supabase.from('users')
            .select('id')
            .eq('organization_id', organizationId)
            .in('id', wanted);
        if (operationUuid) memberRead = memberRead.is('deleted_at', null);
        const { data: members, error: readError } = await memberRead
            .order('id', { ascending: true })
            .limit(wanted.length);
        handleSupabaseError({ error: readError, message: 'The commendations were not awarded.' });
        const found = new Set(((members ?? []) as Array<{ id: number }>).map((m) => m.id));
        let inOrg = wanted.filter((id) => found.has(id));
        if (operationUuid) {
            const placed = await awardsOnOperation(operationUuid, commendationId, inOrg);
            inOrg = placed.toAward;
            already = placed.already;
        }
        const rowOf = (uid: number) => ({
            user_id: uid, commendation_id: commendationId, reason: citation, awarded_by: adminId, reputation_value: reputationValue,
            ...(operationUuid ? { operation_uuid: operationUuid } : {}),
        });
        if (inOrg.length > 0) {
            const { error } = await supabase.from('user_commendations').insert(inOrg.map(rowOf));
            if (operationUuid && error?.code === '23505') {
                // A press racing this one landed some of them between the read and the insert (which wrote nothing): one at a time.
                for (const uid of inOrg) {
                    const one = await supabase.from('user_commendations').insert(rowOf(uid));
                    if (one.error?.code === '23505') { already.push(uid); continue; }
                    handleSupabaseError({ error: one.error, message: 'The commendations were not awarded.' });
                    awarded.push(uid);
                }
            } else {
                handleSupabaseError({ error, message: 'The commendations were not awarded.' });
                awarded = inOrg;
            }
        }
    }
    const updated = awarded.length;
    // A second press of the debrief's award wrote nothing: nothing to say.
    if (!operationUuid || updated > 0) await broadcastToOrg(organizationId, 'user_update', bulkUserUpdate(awarded));
    await tellCommended(organizationId, { userIds: awarded, actorUserId: adminId });
    return {
        updated, total: targetUserIds.length, skipped: targetUserIds.length - updated,
        ...(operationUuid ? { awardedIds: awarded, alreadyIds: already } : {}),
    };
}

/** Of these members, who is on the operation's roster and still lacks this award from it, and who already holds it. Throws on a failed read. */
async function awardsOnOperation(operationUuid: string, commendationId: number, memberIds: readonly number[]): Promise<{ toAward: number[]; already: number[] }> {
    if (memberIds.length === 0) return { toAward: [], already: [] };
    const { data: roster, error: rosterError } = await supabase.from('operation_participants')
        .select('user_id')
        .eq('operation_id', operationUuid)
        .in('user_id', [...memberIds])
        .limit(memberIds.length);
    handleSupabaseError({ error: rosterError, message: 'The commendations were not awarded.' });
    const onRoster = new Set(((roster ?? []) as Array<{ user_id: number }>).map((r) => r.user_id));
    const flew = memberIds.filter((id) => onRoster.has(id));
    if (flew.length === 0) return { toAward: [], already: [] };
    const { data: held, error: heldError } = await supabase.from('user_commendations')
        .select('user_id')
        .eq('operation_uuid', operationUuid)
        .eq('commendation_id', commendationId)
        .in('user_id', flew)
        .limit(flew.length);
    handleSupabaseError({ error: heldError, message: 'The commendations were not awarded.' });
    const holders = new Set(((held ?? []) as Array<{ user_id: number }>).map((r) => r.user_id));
    return { toAward: flew.filter((id) => !holders.has(id)), already: flew.filter((id) => holders.has(id)) };
}

// ---------------------------------------------------------------------------
// Achievement Catalog Import — preview + bulk upsert
//
// Used by the admin "Import" flow on each kind of Structure › Credentials. The
// envelope is per-type ({ schemaVersion, type, items: [...] }); items are
// matched by (organization_id, name). Existing names → update editable fields;
// missing names → insert. Never deletes anything the file omits.
//
// Bulk upserts are chunked client-side via offset/limit so a 5000-row import
// (catalog use today, bulk-award use later) doesn't tie up a single RPC call
// and the UI can show progress. Per-row try/catch keeps a single bad row from
// aborting the rest. Server clamps `limit` to MAX_IMPORT_BATCH_SIZE upstream.
// ---------------------------------------------------------------------------

export const MAX_IMPORT_BATCH_SIZE = 100;

export interface AchievementImportItem {
    name: string;
    description?: string | null;
    icon?: string | null;
    imageUrl?: string | null;
}

export interface AchievementImportPreview {
    newCount: number;
    updateCount: number;
    skipCount: number;
    conflicts: Array<{
        name: string;
        changes: Record<string, { from: unknown; to: unknown }>;
    }>;
    invalid: Array<{ index: number; name?: string; reason: string }>;
    total: number;
}

export interface AchievementImportProgress {
    processed: number;
    total: number;
    nextOffset: number | null;
    inserted: number;
    updated: number;
    errors: Array<{ index: number; name?: string; reason: string }>;
}

const ACHIEVEMENT_TABLES = {
    specializations: 'specialization_tags',
    certifications: 'certifications',
    commendations: 'commendations',
} as const;

type AchievementKind = keyof typeof ACHIEVEMENT_TABLES;

// Normalize an item before compare/persist. Trims strings; coerces undefined to
// null so name-match diff doesn't surface noise like `null → ''`.
function normalizeImportItem(rawInput: unknown): AchievementImportItem | null {
    if (!rawInput || typeof rawInput !== 'object') return null;
    const raw = rawInput as Record<string, unknown>;
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!name) return null;
    return {
        name,
        description: typeof raw.description === 'string' ? raw.description : (raw.description == null ? null : String(raw.description)),
        icon: typeof raw.icon === 'string' ? raw.icon : (raw.icon == null ? null : String(raw.icon)),
        imageUrl: typeof raw.imageUrl === 'string' ? raw.imageUrl : (raw.imageUrl == null ? null : String(raw.imageUrl)),
    };
}

// Shape of an existing achievement row as read back for import compare/persist.
// `id` is only selected in the upsert path, so it's optional here.
interface ExistingAchievementRow {
    id?: number;
    name: string;
    description?: string | null;
    icon?: string | null;
    image_url?: string | null;
}

function diffRow(existing: ExistingAchievementRow, incoming: AchievementImportItem) {
    const fields: Record<string, { from: unknown; to: unknown }> = {};
    if ((existing.description ?? null) !== (incoming.description ?? null)) {
        fields.description = { from: existing.description ?? null, to: incoming.description ?? null };
    }
    if ((existing.icon ?? null) !== (incoming.icon ?? null)) {
        fields.icon = { from: existing.icon ?? null, to: incoming.icon ?? null };
    }
    const sanitizedIncomingImage = sanitizeImageUrl(incoming.imageUrl) || null;
    if ((existing.image_url ?? null) !== sanitizedIncomingImage) {
        fields.imageUrl = { from: existing.image_url ?? null, to: sanitizedIncomingImage };
    }
    return fields;
}

export async function previewAchievementImport(
    kind: AchievementKind,
    items: unknown[],
    organizationId: string,
): Promise<AchievementImportPreview> {
    if (!organizationId) throw new Error('organizationId is required.');
    const table = ACHIEVEMENT_TABLES[kind];
    if (!table) throw new Error(`Unknown achievement kind: ${kind}`);
    if (!Array.isArray(items)) throw new Error('items must be an array.');

    const invalid: AchievementImportPreview['invalid'] = [];
    const valid: AchievementImportItem[] = [];
    const seenNames = new Set<string>();
    items.forEach((raw, i) => {
        const normalized = normalizeImportItem(raw);
        if (!normalized) {
            invalid.push({ index: i, name: typeof (raw as { name?: unknown })?.name === 'string' ? (raw as { name: string }).name : undefined, reason: 'Missing or invalid name.' });
            return;
        }
        const lc = normalized.name.toLowerCase();
        if (seenNames.has(lc)) {
            invalid.push({ index: i, name: normalized.name, reason: 'Duplicate name within import file.' });
            return;
        }
        seenNames.add(lc);
        valid.push(normalized);
    });

    if (valid.length === 0) {
        return { newCount: 0, updateCount: 0, skipCount: 0, conflicts: [], invalid, total: items.length };
    }

    const names = valid.map(v => v.name);
    const { data: existingRows, error } = await supabase
        .from(table)
        .select('name, description, icon, image_url')
        .eq('organization_id', organizationId)
        .in('name', names);
    handleSupabaseError({ error, message: `Failed to load existing ${kind} for import preview` });

    const existingByName = new Map<string, ExistingAchievementRow>();
    for (const row of existingRows || []) existingByName.set(String(row.name).toLowerCase(), row);

    let newCount = 0;
    let updateCount = 0;
    let skipCount = 0;
    const conflicts: AchievementImportPreview['conflicts'] = [];
    for (const item of valid) {
        const existing = existingByName.get(item.name.toLowerCase());
        if (!existing) {
            newCount += 1;
            continue;
        }
        const changes = diffRow(existing, item);
        if (Object.keys(changes).length === 0) {
            skipCount += 1;
        } else {
            updateCount += 1;
            conflicts.push({ name: item.name, changes });
        }
    }

    return { newCount, updateCount, skipCount, conflicts, invalid, total: items.length };
}

// A row the database refused is answered in fixed words and logged: its message is the upstream's own text (the 522 page in
// front of the project names its host, a constraint names our schema), and this list is drawn as it comes.
const IMPORT_ROW_NOT_SAVED = 'This row could not be saved.';

export async function bulkUpsertAchievements(
    kind: AchievementKind,
    items: unknown[],
    organizationId: string,
    offset: number,
    limit: number,
): Promise<AchievementImportProgress> {
    if (!organizationId) throw new Error('organizationId is required.');
    const table = ACHIEVEMENT_TABLES[kind];
    if (!table) throw new Error(`Unknown achievement kind: ${kind}`);
    if (!Array.isArray(items)) throw new Error('items must be an array.');

    const safeLimit = Math.max(1, Math.min(MAX_IMPORT_BATCH_SIZE, Math.floor(limit) || MAX_IMPORT_BATCH_SIZE));
    const safeOffset = Math.max(0, Math.floor(offset) || 0);
    const slice = items.slice(safeOffset, safeOffset + safeLimit);
    const errors: AchievementImportProgress['errors'] = [];
    let inserted = 0;
    let updated = 0;

    // Pre-fetch the existing rows in this slice by name to minimize round-trips.
    const sliceNames: string[] = [];
    const sliceIndex: { item: AchievementImportItem; index: number }[] = [];
    slice.forEach((raw, i) => {
        const normalized = normalizeImportItem(raw);
        const absoluteIndex = safeOffset + i;
        if (!normalized) {
            errors.push({ index: absoluteIndex, name: typeof (raw as { name?: unknown })?.name === 'string' ? (raw as { name: string }).name : undefined, reason: 'Missing or invalid name.' });
            return;
        }
        sliceNames.push(normalized.name);
        sliceIndex.push({ item: normalized, index: absoluteIndex });
    });

    const existingByName = new Map<string, ExistingAchievementRow>();
    if (sliceNames.length > 0) {
        const { data: existingRows, error } = await supabase
            .from(table)
            .select('id, name, description, icon, image_url')
            .eq('organization_id', organizationId)
            .in('name', sliceNames);
        if (error) {
            // If the lookup itself fails, every row in this batch fails — record
            // each individually so the client error panel matches the per-row UX.
            log.error('achievement import: the existing rows could not be read', { organizationId, kind, rows: sliceIndex.length, err: error });
            for (const { item, index } of sliceIndex) errors.push({ index, name: item.name, reason: IMPORT_ROW_NOT_SAVED });
            return {
                processed: slice.length,
                total: items.length,
                nextOffset: safeOffset + slice.length < items.length ? safeOffset + slice.length : null,
                inserted, updated, errors,
            };
        }
        for (const row of existingRows || []) existingByName.set(String(row.name).toLowerCase(), row);
    }

    for (const { item, index } of sliceIndex) {
        try {
            const existing = existingByName.get(item.name.toLowerCase());
            const sanitizedImage = sanitizeImageUrl(item.imageUrl) || null;
            if (!existing) {
                const { error } = await supabase.from(table).insert({
                    name: item.name,
                    description: item.description,
                    icon: item.icon,
                    image_url: sanitizedImage,
                    organization_id: organizationId,
                });
                if (error) {
                    log.error('achievement import: a row was not saved', { organizationId, kind, index, err: error });
                    errors.push({ index, name: item.name, reason: IMPORT_ROW_NOT_SAVED });
                } else {
                    inserted += 1;
                }
            } else {
                const changes = diffRow(existing, item);
                if (Object.keys(changes).length === 0) continue; // idempotent — skip silently
                const { error } = await supabase.from(table).update({
                    description: item.description,
                    icon: item.icon,
                    image_url: sanitizedImage,
                }).eq('id', existing.id);
                if (error) {
                    log.error('achievement import: a row was not saved', { organizationId, kind, index, err: error });
                    errors.push({ index, name: item.name, reason: IMPORT_ROW_NOT_SAVED });
                } else {
                    updated += 1;
                }
            }
        } catch (err) {
            log.error('achievement import: a row was not saved', { organizationId, kind, index, err });
            errors.push({ index, name: item.name, reason: (err instanceof Error && !isOpaqueServerError(err) && err.message) || IMPORT_ROW_NOT_SAVED });
        }
    }

    const processedThroughEnd = safeOffset + slice.length;
    return {
        processed: slice.length,
        total: items.length,
        nextOffset: processedThroughEnd < items.length ? processedThroughEnd : null,
        inserted,
        updated,
        errors,
    };
}

export async function addConductEntry(userId: number, type: string, reason: string, adminId: number, organizationId?: string) {
    // BOLA guard: derive the org from the trusted caller session, NOT from the
    // target user. Verify the target user belongs to the caller's org before
    // inserting, and scope the conduct record to the caller org — otherwise an
    // admin of org A could file a conduct record against a user in org B by
    // passing a foreign userId.
    if (!organizationId) throw new Error('addConductEntry: organizationId is required');
    const { data: user } = await supabase.from('users').select('id').eq('id', userId).eq('organization_id', organizationId).maybeSingle();
    if (!user) {
        throw new SecurityDenial('User not found in this organization', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, targetUserId: userId, adminId },
        });
    }
    await supabase.from('conduct_records').insert({ user_id: userId, type, reason, entered_by_id: adminId, organization_id: organizationId });
}
// A conduct entry is withdrawn, never deleted: lib/db/conduct.ts withdrawConductEntry.

// BOLA guard: rank_mappings.rank_id is a client-supplied FK persisted verbatim.
// ranks have global serial ids in a shared table (service-role bypasses RLS), so
// without this an admin could map a Discord role to ANOTHER org's rank; the next
// Discord sync then writes that foreign rank_id onto a local user and the roster
// embeds ranks(name, icon_url) by FK, leaking another org's rank. Resolve the rank
// inside the caller's org first (fail-closed). Mirrors assertUnitInOrg.
async function assertRankInOrg(rankId: number, organizationId: string | undefined): Promise<void> {
    if (!organizationId) throw new Error('assertRankInOrg: organizationId is required');
    const { data: rank } = await supabase.from('ranks').select('id')
        .eq('id', rankId).eq('organization_id', organizationId).maybeSingle();
    if (!rank) throw new SecurityDenial('rank does not belong to this organization', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, rankId } });
}

/**
 * The permission set a Discord role hands out on a sync (its `rank_mappings.role_id`), or null when it hands out
 * none. `admin:update_rank_mapping` reads it before a write that carries no set — updateRankMapping writes both
 * columns every time, so a rank change or a clear would null the stored set — and refuses that write to anyone who
 * may not take a set away (admin:user:update_role). Fails closed: a read that errors throws, never "no set".
 */
export async function rankMappingSetOf(discordRoleId: string, organizationId?: string): Promise<number | null> {
    if (!organizationId) throw new Error('rankMappingSetOf: organizationId is required');
    const { data, error } = await supabase.from('rank_mappings').select('role_id')
        .eq('organization_id', organizationId)
        .eq('discord_role_id', String(discordRoleId))
        .maybeSingle();
    if (error) throw new Error('This Discord role’s mapping couldn’t be checked. Try again.');
    const roleId = (data as { role_id?: number | null } | null)?.role_id;
    return typeof roleId === 'number' ? roleId : null;
}

/**
 * Save or clear one Discord role's mapping. A saved row records who wrote it (`written_by`, 071): the Discord sync judges every
 * role move it would make as that member's own act, so a write with no writer is refused before anything is written. A clear
 * writes no writer (the row is gone).
 */
export async function updateRankMapping(discordRoleId: string, rankId: number | string, organizationId?: string, roleId?: number | string | null, writtenBy?: number | null) {
    // Fail CLOSED. discord_role_id is a Discord snowflake, so two tenants sharing
    // a guild share the value — an unscoped delete wiped the OTHER tenant's rank
    // mapping.
    if (!organizationId) throw new Error('updateRankMapping: organizationId is required');
    // A write that failed is said: the console's Discord page reports a refusal on the card, and a swallowed error
    // read there as a saved mapping that then snapped back on the refresh.
    if (!rankId && !roleId) {
        const { error } = await supabase.from('rank_mappings').delete()
            .eq('discord_role_id', discordRoleId)
            .eq('organization_id', organizationId);
        handleSupabaseError({ error, message: 'The mapping was not removed. Try again.' });
    } else {
        // The id is placed in paths the org's bot calls (PUT and DELETE .../roles/<id>): a Discord id or nothing is
        // stored. A row from before the rule can still be taken away above.
        const discordRole = normaliseDiscordSnowflake(discordRoleId, 'the Discord role');
        if (discordRole === null) throw new Error('Choose a Discord role to map.');
        if (typeof writtenBy !== 'number' || !Number.isSafeInteger(writtenBy) || writtenBy <= 0) {
            throw refusedDenial(ACTOR_UNKNOWN_WORDS, { auditEvent: 'authz.denied', fields: { organizationId } });
        }
        const numericRankId = rankId ? parseInt(rankId.toString()) : null;
        if (numericRankId != null && Number.isFinite(numericRankId)) await assertRankInOrg(numericRankId, organizationId);
        const { error } = await supabase.from('rank_mappings').upsert({
            discord_role_id: discordRole,
            rank_id: numericRankId,
            role_id: roleId ? parseInt(roleId.toString()) : null,
            organization_id: organizationId,
            written_by: writtenBy,
        }, { onConflict: 'organization_id,discord_role_id' });
        handleSupabaseError({ error, message: 'The mapping was not saved. Try again.' });
    }
}

// --- UNIT FEED ---

// Per-unit RPCs are gated by is_restricted in assertUnitAccess (below): UNIT_RESTRICTED when the
// viewer is neither a member, the unit's lead, nor a units:view_all holder. A failed read refuses.
// Confirm a unit belongs to the caller's org before any unit-scoped read/write.
// units have GLOBAL serial ids in a shared table and unit_posts carries no
// organization_id, so this app-level check is the only cross-tenant boundary
// (service-role bypasses RLS). Uses only always-present columns so it can never
// be skipped by a pre-migration soft-fail.
async function assertUnitInOrg(unitId: number, organizationId: string | undefined): Promise<void> {
    if (!organizationId) throw new Error('assertUnitInOrg: organizationId is required');
    const { data: unit, error } = await supabase.from('units').select('id')
        .eq('id', unitId).eq('organization_id', organizationId).maybeSingle();
    // A failed read is not a cross-org probe: words, never a false SecurityDenial and its audit record.
    if (error) {
        log.warn('assertUnitInOrg: unit read failed', { organizationId, unitId, code: error.code });
        throw new Error(UNIT_UNCHECKED);
    }
    if (!unit) throw new SecurityDenial('unit does not belong to this organization', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, unitId } });
}

/** A unit read that failed (never a denial). */
export const UNIT_UNCHECKED = "This unit couldn't be checked. Try again.";
/** The feed read failed: said, never an empty feed ("No posts yet."). */
export const UNIT_FEED_UNREADABLE = "Couldn't load posts. Try again.";
export const UNIT_POST_NOT_DELETED = "This post couldn't be deleted. Try again.";

/**
 * How a viewer stands with a unit — the ONE rule the unit's feed actions (assertUnitAccess) and the unit page
 * (lib/db/unitPage.ts) read: 'lead' — the unit's lead, whether or not they sit in it; 'member' — the viewer sits in it
 * (users.unit_id); 'overseer' — holds units:view_all (the resolved set, read in the unit's org); 'open' — none of
 * those, and the unit is not restricted; 'outsider' — none of those, and the unit is restricted: a count, no names, no
 * feed. Without `full`, an unrestricted unit answers 'open' at once (the feed's gate needs no more). A missing or
 * other-org unit is a SecurityDenial; a read error throws in words (never a false "restricted").
 */
export type UnitAccess = 'lead' | 'member' | 'overseer' | 'open' | 'outsider';
export interface UnitAccessVerdict { access: UnitAccess; restricted: boolean; leaderId: number | null }

export async function resolveUnitAccess(unitId: number, viewerUserId: number, organizationId: string, opts?: { full?: boolean }): Promise<UnitAccessVerdict> {
    if (!organizationId) throw new Error('resolveUnitAccess: organizationId is required');
    if (!Number.isInteger(unitId) || unitId <= 0) throw new Error('Invalid unit.');
    if (!Number.isInteger(viewerUserId) || viewerUserId <= 0) throw new Error('resolveUnitAccess: viewerUserId is required');

    // Org boundary FIRST, and the restriction tier and the lead in the same org-scoped read.
    const { data: unit, error } = await supabase
        .from('units')
        .select('id, is_restricted, leader_id')
        .eq('id', unitId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) {
        log.warn('resolveUnitAccess: unit read failed', { organizationId, unitId, code: error.code });
        throw new Error("This unit couldn't be checked. Try again.");
    }
    if (!unit) throw new SecurityDenial('unit does not belong to this organization', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, unitId } });
    const restricted = !!unit.is_restricted;
    const leaderId = typeof unit.leader_id === 'number' ? unit.leader_id : null;
    if (!restricted && !opts?.full) return { access: 'open', restricted, leaderId };
    // The unit's lead reads, posts and moderates there even when they sit in another unit: an
    // admin chose them, so nobody new gets in. The unit radio net stays membership-only.
    if (leaderId === viewerUserId) return { access: 'lead', restricted, leaderId };

    // The viewer is read in the unit's org (an out-of-org viewer holds nothing here), and the permission is answered
    // from the RESOLVED set through the gate's own rule. A read error refuses in words.
    const { data: viewerData, error: viewerError } = await supabase
        .from('users')
        .select('unit_id, role:roles(role_permissions(permission:permissions(name)))')
        .eq('id', viewerUserId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (viewerError) {
        log.warn('resolveUnitAccess: viewer read failed', { organizationId, unitId, code: viewerError.code });
        throw new Error("This unit couldn't be checked. Try again.");
    }
    // Nested PostgREST join shape isn't captured by the generated row types;
    // describe exactly the fields dereferenced below.
    const viewer = viewerData as unknown as {
        unit_id?: number | null;
        role?: { role_permissions?: Array<{ permission?: { name?: string | null } | null }> | null } | null;
    } | null;
    if (viewer?.unit_id === unitId) return { access: 'member', restricted, leaderId };
    const perms = resolvePermissions({ roleGrants: (viewer?.role?.role_permissions || []).map((rp) => rp.permission?.name) });
    if (permissionSatisfied(perms, 'units:view_all')) return { access: 'overseer', restricted, leaderId };
    return { access: restricted ? 'outsider' : 'open', restricted, leaderId };
}

export async function assertUnitAccess(unitId: number, viewerUserId: number, organizationId?: string): Promise<void> {
    // A missing unit or viewer id used to return early; a read error now refuses instead of
    // admitting.
    if (!organizationId) throw new Error('assertUnitAccess: organizationId is required');
    if (!Number.isInteger(unitId) || unitId <= 0) throw new Error('Invalid unit.');
    if (!Number.isInteger(viewerUserId) || viewerUserId <= 0) throw new Error('assertUnitAccess: viewerUserId is required');
    // Restricted: the viewer must be its member, its lead or a units:view_all holder (resolveUnitAccess, the one rule).
    const { access } = await resolveUnitAccess(unitId, viewerUserId, organizationId);
    if (access !== 'outsider') return;
    const err = new Error('This unit is restricted to its members.') as Error & { code?: string };
    err.code = 'UNIT_RESTRICTED';
    throw err;
}

export async function getUnitFeed(unitId: number, organizationId?: string): Promise<UnitPost[]> {
    // Self-contained org boundary: unit_posts has no organization_id, so confirm the
    // unit is in the caller's org before reading any post (incl. the author PII embed).
    await assertUnitInOrg(unitId, organizationId);
    const { data, error } = await supabase.from('unit_posts')
        .select('id, unit_id, author_id, content, created_at, pinned, author:users(id, name, avatar_url, role_id, rank_id, rsi_handle)')
        .eq('unit_id', unitId)
        .order('created_at', { ascending: false })
        .limit(50);
    if (error) {
        log.warn('getUnitFeed: read failed', { organizationId, unitId, code: error.code });
        throw new Error(UNIT_FEED_UNREADABLE);
    }
    return ((data ?? []) as unknown as Parameters<typeof toUnitPost>[0][]).map(toUnitPost);
}

/** A unit post is 1–2,000 characters after trimming (refused, never truncated). */
export const UNIT_POST_MAX = 2_000;
export const UNIT_POST_BOUNDS = 'A post is 1 to 2,000 characters.';

export async function createUnitPost(unitId: number, userId: number, content: string, organizationId?: string): Promise<UnitPost> {
    // The body was unbounded (any size, any blank). Trimmed; empty or over the cap is refused.
    const body = typeof content === 'string' ? content.trim() : '';
    if (body.length === 0 || Array.from(body).length > UNIT_POST_MAX || body.includes(String.fromCharCode(0))) {
        throw new Error(UNIT_POST_BOUNDS);
    }
    // Self-contained org boundary: never write a post into another tenant's unit.
    await assertUnitInOrg(unitId, organizationId);
    const { data, error } = await supabase.from('unit_posts').insert({
        unit_id: unitId,
        author_id: userId,
        content: body,
    }).select('id, unit_id, author_id, content, created_at, pinned, author:users(id, name, avatar_url, role_id, rank_id, rsi_handle)').single();
    handleSupabaseError({ error, message: 'Failed to post' });
    return toUnitPost(data as unknown as Parameters<typeof toUnitPost>[0]);
}

const POST_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function deleteUnitPost(postId: string, organizationId?: string, callerUserId?: number, canModerate?: boolean) {
    // unit_posts carries no organization_id, so verify the post's unit belongs to
    // the caller's org before deleting. Fail-closed: the handler's membership gate
    // (assertUnitAccess) is skipped for legacy callers that omit unitId, and the
    // service-role key bypasses RLS — this is the real cross-tenant boundary here.
    if (!organizationId) throw new Error('deleteUnitPost: organizationId is required');
    // Read THROUGH the post's unit in this org (an inner embed filtered to the org): another org's post and a missing one read
    // alike and get the one 404. A value that is not a uuid is missing too, never sent to the database.
    if (typeof postId !== 'string' || !POST_ID_SHAPE.test(postId)) throw recordGoneDenial(organizationId, {});
    const { data: post, error: postError } = await supabase.from('unit_posts')
        .select('unit_id, author_id, unit:units!unit_posts_unit_id_fkey!inner(id, leader_id, organization_id)')
        .eq('id', postId).eq('unit.organization_id', organizationId)
        .maybeSingle();
    // A failed read is said in words; it never reports a delete that did nothing.
    if (postError) {
        log.warn('deleteUnitPost: post read failed', { organizationId, code: postError.code });
        throw new Error(UNIT_POST_NOT_DELETED);
    }
    if (!post) throw recordGoneDenial(organizationId, { postId });
    const unit = (post as unknown as { unit: { id: string; leader_id: number | null } }).unit;
    // Intra-org authorization: only the post's author, the unit's leader, or a
    // unit-moderation capability (units:view_all / admin) may delete a post —
    // otherwise any roster-viewer could delete anyone's unit-feed post.
    const isAuthor = callerUserId != null && post.author_id === callerUserId;
    const isLeader = callerUserId != null && unit.leader_id === callerUserId;
    if (!isAuthor && !isLeader && !canModerate) {
        throw new SecurityDenial('You are not allowed to delete this unit post.', { auditEvent: 'authz.denied', fields: { organizationId, postId } });
    }
    const { data: gone, error } = await supabase.from('unit_posts').delete()
        .eq('id', postId).eq('unit_id', post.unit_id).select('id');
    handleSupabaseError({ error, message: 'Failed to delete post' });
    assertWroteRow(gone, organizationId, { postId });
}

// --- TOOLS & LOCATIONS --- ... existing tools/location/comms functions ... We
// try writing them on create/update and fall back without those fields if
// the column doesn't exist yet (PG error 42703 = undefined column).
async function insertExternalToolWithRetry(payload: Record<string, unknown>) {
    let { error } = await supabase.from('external_tools').insert(payload);
    if (error?.code === '42703' && ('category' in payload || 'sort_order' in payload)) {
        log.warn('external_tools.category/sort_order missing — retrying without; run v16-upgrade.sql', { migration: true });
        const { category, sort_order, ...slim } = payload;
        ({ error } = await supabase.from('external_tools').insert(slim));
    }
    if (error) throw error;
}
async function updateExternalToolWithRetry(id: number, patch: Record<string, unknown>, organizationId: string) {
    let { data: wrote, error } = await supabase.from('external_tools').update(patch).eq('id', id).eq('organization_id', organizationId).select('id');
    if (error?.code === '42703' && ('category' in patch || 'sort_order' in patch)) {
        log.warn('external_tools.category/sort_order missing — retrying without; run v16-upgrade.sql', { migration: true });
        const { category, sort_order, ...slim } = patch;
        ({ data: wrote, error } = await supabase.from('external_tools').update(slim).eq('id', id).eq('organization_id', organizationId).select('id'));
    }
    if (error) throw error;
    // Only a link of this org is changed and signalled: another org's id and a missing one get the one 404 alike.
    assertWroteRow(wrote, organizationId, { toolId: auditId(id) });
}

/**
 * The one value a link's audience stores (lib/toolAudience.ts): `everyone`, or a permission that is a row in the catalogue
 * and not retired. Anything else is refused in words; a tier word no longer passes.
 */
async function toolAudienceForWrite(input: unknown): Promise<string[]> {
    const clean = cleanToolAudience(input);
    if (!clean.ok) throw new Error(clean.refusal);
    if (clean.audience[0] === TOOL_AUDIENCE_EVERYONE) return clean.audience;
    const { data, error } = await supabase.from('permissions').select('name').eq('name', clean.audience[0]).maybeSingle();
    if (error) throw error;
    if (!data) throw new Error(`${clean.audience[0]} is no longer a permission and can't be a link's audience. Choose who sees it.`);
    return clean.audience;
}

/** What Console › Links offers as an audience: the catalogue in its words, the retired names left out (admin:list_tool_audiences). */
export async function listToolAudiences(): Promise<ToolAudienceOption[]> {
    const { data, error } = await supabase.from('permissions').select('name, description, category').order('category').order('name').limit(1000);
    if (error) throw error;
    return ((data ?? []) as Array<{ name: string; description: string | null; category: string | null }>)
        .filter((p) => !isRetiredPermission(p.name))
        .map((p) => ({ name: p.name, words: toolPermissionWords(p.name, p.description), category: p.category?.trim() || 'Other' }));
}

export async function addExternalTool(data: Partial<ExternalTool>, organizationId?: string) {
    if (!organizationId) throw new Error('addExternalTool: organizationId is required');
    const url = sanitizePublicLinkUrl(data.url);
    if (data.url && !url) throw new Error('External tool URL must be a public https:// link or a discord:// URI');
    const audience = await toolAudienceForWrite(data.audience);
    await insertExternalToolWithRetry({
        title: data.title,
        description: data.description,
        url,
        icon: data.icon,
        audience,
        category: data.category?.trim() || null,
        sort_order: typeof data.sortOrder === 'number' ? data.sortOrder : 0,
        organization_id: organizationId,
    });
    broadcastExternalToolsUpdate(organizationId);
}
export async function updateExternalTool(data: Partial<ExternalTool>, organizationId?: string) {
    if (!organizationId) throw new Error('updateExternalTool: organizationId is required');
    const url = sanitizePublicLinkUrl(data.url);
    if (data.url && !url) throw new Error('External tool URL must be a public https:// link or a discord:// URI');
    // A save that does not name an audience leaves it alone; one that does is held to the same rule as a new link.
    const audience = data.audience === undefined ? undefined : await toolAudienceForWrite(data.audience);
    await updateExternalToolWithRetry(data.id as number, {
        title: data.title,
        description: data.description,
        url,
        icon: data.icon,
        ...(audience ? { audience } : {}),
        category: data.category?.trim() || null,
        sort_order: typeof data.sortOrder === 'number' ? data.sortOrder : 0,
    }, organizationId);
    broadcastExternalToolsUpdate(organizationId);
}
// Targeted reorder helper — used by the admin tab's up/down arrows so we
// don't have to round-trip every field on every nudge.
export async function reorderExternalTool(id: number, sortOrder: number, organizationId?: string) {
    if (!organizationId) throw new Error('reorderExternalTool: organizationId is required');
    await updateExternalToolWithRetry(id, { sort_order: sortOrder }, organizationId);
    broadcastExternalToolsUpdate(organizationId);
}
export async function deleteExternalTool(id: number, organizationId?: string) {
    if (!organizationId) throw new Error('deleteExternalTool: organizationId is required');
    // The delete's error is read (it was ignored) and it returns what it removed: a refused or unmatched delete is never a success.
    const { data: gone, error } = await supabase.from('external_tools').delete().eq('id', id).eq('organization_id', organizationId).select('id');
    handleSupabaseError({ error, message: 'The link was not deleted.' });
    assertWroteRow(gone, organizationId, { toolId: auditId(id) });
    broadcastExternalToolsUpdate(organizationId);
}

// The console's permission sets: every refusal below is said on that page in its words, so they say "permission set",
// and a write that failed says so — the add and the update used to ignore their errors, so a refused write toasted
// "Permission set created" over nothing. The seeder's four names. A permission set an admin adds or renames never
// takes one (trimmed, any case): Repair flags these names is_system, and a second system role named Client leaves the
// Client unplaceable.
const SEEDED_ROLE_NAMES = ['Client', 'Member', 'Dispatcher', 'Admin'];
const isSeededRoleName = (name: string): boolean => SEEDED_ROLE_NAMES.some((n) => n.toLowerCase() === name.trim().toLowerCase());
const SEEDED_NAME_REFUSAL = 'That name belongs to a built-in permission set.';
const BUILT_IN_KEEPS_NAME = 'A built-in permission set keeps its name.';

/**
 * Before a set is added or renamed in an org from before the flag (no role carries is_system) whose Client the runtime places
 * by name (every set carries a seeded name), flag the sets Repair would flag (planSystemFlags while the Client is placed, so
 * the Client among them). Beside a set without a seeded name the name is no authority (placeClientRole), and a set made or
 * renamed a moment ago cannot be the seeded Client renamed: without the flag first, the add would leave the Client unplaced
 * and every member, the Admin included, refused as a Client. Returns the ids it flagged. A failed read or flag refuses the
 * write that would have unplaced the Client.
 */
async function flagPlacedSlotsBeforeRoleChange(organizationId: string, failure: string): Promise<Set<number>> {
    const { data, error } = await supabase.from('roles').select('id, name, is_system')
        .eq('organization_id', organizationId).order('id', { ascending: true }).limit(ROLE_READ_CAP + 1);
    handleSupabaseError({ error, message: failure });
    const roles = data || [];
    if (roles.length > ROLE_READ_CAP || roles.some((r) => r.is_system === true)) return new Set();
    if (!('placed' in placeClientRole(roles))) return new Set();
    const { flag } = planSystemFlags(roles);
    if (flag.length === 0) return new Set();
    const { error: flagErr } = await supabase.from('roles').update({ is_system: true }).eq('organization_id', organizationId).in('id', flag);
    handleSupabaseError({ error: flagErr, message: failure });
    cache.invalidate(`system_roles:${organizationId}`);
    return new Set(flag);
}

/**
 * A set's rename, held to one rule on every door: a built-in set keeps its name, a set never moves onto a seeded name (a
 * legacy one keeps the one it has), and in an org from before the flag the placed sets are flagged first, one of which is
 * then built in and keeps its name. `existing` is the set's row as read in this org; `name` is the trimmed new name. The
 * same name passes untouched.
 */
export async function assertRoleRenameKeepsClientPlaced(
    organizationId: string, id: number, existing: { name: string; is_system: boolean | null }, name: string, failure: string,
): Promise<void> {
    if (!organizationId) throw new Error('assertRoleRenameKeepsClientPlaced: organizationId is required');
    if (name === existing.name) return;
    if (existing.is_system) throw new Error(BUILT_IN_KEEPS_NAME);
    if (isSeededRoleName(name)) throw new Error(SEEDED_NAME_REFUSAL);
    if ((await flagPlacedSlotsBeforeRoleChange(organizationId, failure)).has(id)) throw new Error(BUILT_IN_KEEPS_NAME);
}

export async function addRole(data: Partial<Role>, organizationId?: string) {
    if (!organizationId) throw new Error('addRole: organizationId is required');
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    if (!name) throw new Error('A permission set needs a name.');
    if (isSeededRoleName(name)) throw new Error(SEEDED_NAME_REFUSAL);
    await flagPlacedSlotsBeforeRoleChange(organizationId, 'Could not create the permission set.');
    const { data: added, error } = await supabase.from('roles').insert({ name, description: data.description, organization_id: organizationId }).select('id').single();
    handleSupabaseError({ error, message: 'Could not create the permission set.' });
    await broadcastReferenceUpdate(organizationId);
    return addedId(added);
}
export async function updateRole(data: Partial<Role>, organizationId?: string) {
    if (!organizationId) throw new Error('updateRole: organizationId is required');
    const id = data.id as number;
    const { data: existing, error: readError } = await supabase.from('roles').select('name, is_system').eq('id', id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: readError, message: 'Could not save the permission set.' });
    if (!existing) throw recordGoneDenial(organizationId, { roleId: auditId(id) });
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    if (!name) throw new Error('A permission set needs a name.');
    await assertRoleRenameKeepsClientPlaced(organizationId, id, existing, name, 'Could not save the permission set.');
    const { data: wrote, error } = await supabase.from('roles').update({ name, description: data.description }).eq('id', id).eq('organization_id', organizationId).select('id');
    handleSupabaseError({ error, message: 'Could not save the permission set.' });
    assertWroteRow(wrote, organizationId, { roleId: auditId(id) });

    await broadcastReferenceUpdate(organizationId);
}
export async function deleteRole(id: number, organizationId?: string) {
    if (!organizationId) throw new Error('deleteRole: organizationId is required');
    const { data: role, error: roleError } = await supabase.from('roles').select('is_system').eq('id', id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: roleError, message: 'Could not load the permission set.' });
    if (!role) throw recordGoneDenial(organizationId, { roleId: auditId(id) });
    if (role.is_system) throw new Error('A built-in permission set can’t be deleted.');

    // A dependency-blocked delete is one of the only refusals left in Admin, and it is the
    // SERVER's now — the roles tab's own check counts a roster it may not hold whole. A live
    // member on the role (banned included: they are still on it) blocks the delete. A count
    // that cannot be read refuses rather than deletes.
    const { count: onRole, error: countError } = await supabase.from('users')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('role_id', id)
        .is('deleted_at', null);
    handleSupabaseError({ error: countError, message: 'Could not check who holds this permission set.' });
    if (typeof onRole !== 'number') throw new Error('Could not check who holds this permission set.');
    if (onRole > 0) throw new Error(`Move its ${onRole} ${onRole === 1 ? 'member' : 'members'} to another permission set first.`);

    const { data: gone, error } = await supabase.from('roles').delete().eq('id', id).eq('organization_id', organizationId).select('id');
    if (error) {
        // The constraint name stays in the log; the refusal says what blocks the delete.
        log.error('role delete failed', { organizationId, roleId: id, err: error });
        if (error.code !== '23503') throw new Error('Could not delete the permission set.');
        // 23503: something still points at the role. deleteUser keeps role_id on a departed
        // member's row, so the likeliest holder is somebody who left — the live count above
        // was 0 and the roster shows nobody on it. Say which, when that is it.
        const { count: departed, error: departedError } = await supabase.from('users')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .eq('role_id', id)
            .not('deleted_at', 'is', null);
        if (departedError) log.error('role delete: departed-member count failed', { organizationId, roleId: id, err: departedError });
        throw new Error(!departedError && typeof departed === 'number' && departed > 0
            ? 'Members who left are still on this permission set.'
            : 'This permission set is still in use.');
    }
    assertWroteRow(gone, organizationId, { roleId: auditId(id) });

    await broadcastReferenceUpdate(organizationId);
}

// BOLA guard: locations.parent_id is a client-supplied FK persisted verbatim.
// updateLocation scopes the PRIMARY row by id+organization_id, but neither path
// validates the parent_id VALUE, so an admin could graft a location under another
// org's tree (service-role bypasses RLS). Resolve the parent inside the caller's
// org first (fail-closed). Mirrors assertUnitRefsInOrg's parentUnitId check.
async function assertLocationInOrg(parentId: number, organizationId: string | undefined): Promise<void> {
    if (!organizationId) throw new Error('assertLocationInOrg: organizationId is required');
    const { data: parent } = await supabase.from('locations').select('id')
        .eq('id', parentId).eq('organization_id', organizationId).maybeSingle();
    if (!parent) throw new SecurityDenial('location does not belong to this organization', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, parentId } });
}
export async function addLocation(data: Partial<Location>, organizationId?: string) { if (!organizationId) throw new Error('addLocation: organizationId is required'); if (data.parent_id != null) await assertLocationInOrg(data.parent_id, organizationId); const { error } = await supabase.from('locations').insert({ name: data.name, type: data.type, parent_id: data.parent_id, organization_id: organizationId }); handleSupabaseError({ error, message: 'Failed to add location' });  await broadcastReferenceUpdate(organizationId); }
export async function updateLocation(data: Partial<Location>, organizationId?: string) {
    if (!organizationId) throw new Error('updateLocation: organizationId is required');
    if (data.parent_id != null) await assertLocationInOrg(data.parent_id, organizationId);
    // An edit that names no field changes nothing: the row is read, so one of this org's answers success and only a missing
    // one the 404 (PostgREST answers an empty patch with no rows, which read as missing).
    if (data.name === undefined && data.type === undefined && data.parent_id === undefined) {
        const { data: held, error: heldError } = await supabase.from('locations').select('id').eq('id', data.id).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error: heldError, message: 'Failed to update location' });
        if (!held) throw recordGoneDenial(organizationId, { locationId: auditId(data.id) });
        return;
    }
    const { data: wrote, error } = await supabase.from('locations').update({ name: data.name, type: data.type, parent_id: data.parent_id }).eq('id', data.id).eq('organization_id', organizationId).select('id');
    handleSupabaseError({ error, message: 'Failed to update location' });
    assertWroteRow(wrote, organizationId, { locationId: auditId(data.id) });

    await broadcastReferenceUpdate(organizationId);
}
export async function deleteLocation(id: number, organizationId?: string) {
    if (!organizationId) throw new Error('deleteLocation: organizationId is required');
    const { data: gone, error } = await supabase.from('locations').delete().eq('id', id).eq('organization_id', organizationId).select('id');
    handleSupabaseError({ error, message: 'Failed to delete location' });
    assertWroteRow(gone, organizationId, { locationId: auditId(id) });

    await broadcastReferenceUpdate(organizationId);
}

// The emergency action message moved to lib/db/eam.ts. The ping resolver moved with it, unchanged in
// what it admits; nothing writes `settings.active_eam` any more (old rows are left, and api/query.ts
// stripSecrets still drops them).

/** The system broadcast's bell row and push: generic words, the message stays on the settings fetch-back. */
export const SYSTEM_BROADCAST_TITLE = 'System Broadcast';
export const SYSTEM_BROADCAST_BODY = 'A system broadcast has been issued. Open the dashboard to view.';

/**
 *   - the save is checked.
 *   - its bell row is `org_business` with NO voice: `voice: 'org'` / `emergency` are the EAM's
 *     alone.
 * The body stays GENERIC: the raw message rides the settings fetch-back (user:get_system_broadcast),
 * never a row or a device. A spine or audience failure is logged, never thrown: the broadcast is
 * already saved and signalled.
 */
export async function broadcastSystemAlert(message: string, organizationId?: string) {
    // Fail closed. Without an org this would upsert the PLATFORM-level (organization_id IS NULL)
    // settings row the unauthenticated boot reads, and fan one tenant's text out unscoped. Not
    // reachable today (broadcast:* is a PROTECTED_PREFIX, so the dispatcher 403s before the org can
    // be missing), but the guard is what makes that a defence-in-depth rather than the only one.
    if (!organizationId) throw new Error('broadcastSystemAlert: organizationId is required');
    const value = { message, id: Date.now().toString() };
    // Conflict target = the (organization_id, key) primary key, matching every other settings writer
    // in this file.
    const { error } = await supabase.from('settings').upsert({ organization_id: organizationId, key: 'system_broadcast', value }, { onConflict: 'organization_id,key' });
    handleSupabaseError({ error, message: 'Failed to save the broadcast' });
    // Phase 5a-1: id-only signal → the toast layer fetches the body back via user:get_system_broadcast.
    await broadcastToOrg(organizationId, 'system_broadcast_update', { id: value.id });
    try {
        // Imported when used, as ./public.js is above: ./eam.js reaches lib/secrets.ts → lib/db.ts (the
        // barrel) → this file, and a static edge closes that cycle at load time — a test that mocks this
        // module over importOriginal then waits on itself for ever.
        const { eamAudienceRoles } = await import('./eam.js');
        const roleIds = await eamAudienceRoles(organizationId);
        if (roleIds.length > 0) {
            await notify({
                organizationId,
                to: { roles: roleIds },
                kind: 'fyi',
                category: 'org_business',
                source: 'broadcast',
                sourceId: value.id,
                type: 'broadcast',
                title: SYSTEM_BROADCAST_TITLE,
                body: SYSTEM_BROADCAST_BODY,
                link: 'dashboard',
                push: { tag: 'broadcast' },
            });
        }
    } catch (err) {
        log.error('system broadcast notification failed', { organizationId, err });
    }
}

/** Fetch-back for the id-only system_broadcast_update signal. System broadcasts
 * are org-wide announcements by design — any authenticated member may read. */
export async function getSystemBroadcast(organizationId?: string): Promise<{ message: string; id?: string } | null> {
    if (!organizationId) throw new Error('getSystemBroadcast: organizationId is required');
    const { data } = await supabase.from('settings')
        .select('value')
        .eq('organization_id', organizationId)
        .eq('key', 'system_broadcast')
        .maybeSingle();
    const v = data?.value as { message?: string; id?: string } | null;
    return v?.message ? { message: v.message, id: v.id } : null;
}

// The three legacy channel writers are ALIASES onto the net writers (lib/db/comms.ts) for 16.0, and go
// in 16.1. "None is written directly again": the slug is minted by the server from the name (a
// caller's `id` is ignored), a colour is no longer written, `sort_order` belongs to
// comms:reorder_nets, and a delete is refused while the net is the start net or a unit links to it
// (409 NET_IN_USE). The net writers emit reference_update.
export async function addRadioChannel(data: Partial<RadioChannel> & { sort_order?: number }, organizationId?: string): Promise<{ id: string | null }> {
    if (!organizationId) throw new Error('addRadioChannel: organizationId is required');
    const created = await createStandingNet(organizationId, null, { name: data.name, carrier: 'livekit' });
    return { id: created.channelSlug };
}
export async function updateRadioChannel(id: string, name: string, _color?: string, _sortOrder?: number, organizationId?: string): Promise<void> {
    if (!organizationId) throw new Error('updateRadioChannel: organizationId is required');
    await updateNet(organizationId, null, `channel:${id}`, { name });
}
export async function deleteRadioChannel(id: string, organizationId?: string): Promise<void> {
    if (!organizationId) throw new Error('deleteRadioChannel: organizationId is required');
    await deleteStandingNet(organizationId, `channel:${id}`);
}

/** What a key may open. Every key made so far carries `feed` (the column's default); a door names the scope it needs. */
export type ApiKeyScope = 'feed';

/**
 * A partner key, checked for the door that asks: the key's row (its alliance stamp, `alliance_id`, with it) when it is accepted, null when it is refused (unknown, revoked,
 * expired, or not scoped for `scope`; a row whose scopes cannot be read is scoped for nothing). A lookup that could not be done THROWS ApiKeyLookupFailed: a fault is never
 * read as a refusal, so the feed door answers 503 and the scheduled pull records `failed` (a refusal is the partner saying no, never logged as a failure).
 */
export async function verifyApiKey(key: string, scope: ApiKeyScope): Promise<{ id: string; organization_id: string; scopes: string[]; alliance_id: string | null } | null> {
    // All keys (manual + alliance) are stored as SHA-256 hashes. The on-the-fly
    // raw-key migration fallback was removed after the key_hash backfill was
    // confirmed complete in prod — raw keys are no longer accepted, so a never-
    // migrated key must be regenerated rather than silently re-hashed on use.
    const hash = createHash('sha256').update(key).digest('hex');
    // 16.0.6 perf: the check and the last-used stamp are ONE conditional write. The key is accepted only when the write lands
    // on it: its hash, not revoked, not expired at this instant, scoped for this door (`scopes` holds it); the row comes back
    // with the write. Nothing landed (unknown, revoked, expired, unscoped, or a race) or the write failed: the check below
    // reads the row as it always did and says why, and a write that failed stamps nothing (best effort, as touchApiKey). Two
    // rows under one hash are the lookup's fault, as the read's maybeSingle makes them.
    const nowIso = new Date().toISOString();
    const { data: stamped, error: stampError } = await supabase.from('api_keys')
        .update({ last_used_at: nowIso })
        .eq('key_hash', hash)
        .is('revoked_at', null)
        .or(`expires_at.is.null,expires_at.gt.${quoteFilterValue(nowIso)}`)
        .contains('scopes', [scope])
        .select('id, organization_id, scopes, alliance_id');
    if (stampError) {
        log.warn('api key check-and-stamp failed; checking without the stamp', { code: stampError.code ?? null });
    } else {
        const rows = (stamped ?? []) as Array<{ id: string; organization_id: string; scopes: unknown; alliance_id: string | null }>;
        if (rows.length > 1) {
            log.error('api key lookup failed', { code: 'PGRST116' });
            throw new ApiKeyLookupFailed();
        }
        const row = rows[0];
        if (row) {
            const rowScopes = Array.isArray(row.scopes) ? row.scopes.filter((s): s is string => typeof s === 'string') : [];
            // The write's own filters already held the scope; this is the read's rule kept beside it, so a row the write
            // matched by another reading of the column is still judged as the read judges it.
            if (rowScopes.includes(scope)) return { id: row.id, organization_id: row.organization_id, scopes: rowScopes, alliance_id: row.alliance_id ?? null };
        }
    }
    const { data, error } = await supabase.from('api_keys')
        .select('id, organization_id, expires_at, revoked_at, scopes, alliance_id')
        .eq('key_hash', hash)
        .maybeSingle();

    if (error) {
        // Fail CLOSED on every error, a missing column included: the pre-migration fallback authenticated without
        // reading revocation, and the lifecycle migration has run (sec-keys l.273). Closed as a FAULT, not a refusal: the
        // code only in the log (never the key, its hash or the database's words).
        log.error('api key lookup failed', { code: error.code ?? null });
        throw new ApiKeyLookupFailed();
    }

    if (!data) return null;

    // Revoked is permanent and takes precedence: the row is RETAINED after revocation
    // (soft delete) precisely so the trail survives, so it must be refused explicitly
    // rather than by absence.
    if (data.revoked_at) {
        log.warn('api key refused: revoked', { organizationId: data.organization_id, keyId: data.id });
        return null;
    }
    if (data.expires_at && new Date(data.expires_at).getTime() <= Date.now()) {
        log.warn('api key refused: expired', { organizationId: data.organization_id, keyId: data.id });
        return null;
    }
    // The scopes the key carries, checked here so no door can forget them: a key not scoped for this door opens nothing.
    const scopes = Array.isArray(data.scopes) ? data.scopes.filter((s): s is string => typeof s === 'string') : [];
    if (!scopes.includes(scope)) {
        log.warn('api key refused: not scoped for this door', { organizationId: data.organization_id, keyId: data.id, scope });
        return null;
    }

    await touchApiKey(data.id);
    // The alliance stamp travels with the accepted row, so the feed's scope reads no key again (resolveFeedScopeOfKey). It is
    // the key's own stored stamp, returned and written nowhere.
    const stamp: string | null = data.alliance_id ?? null;
    return { id: data.id, organization_id: data.organization_id, scopes, alliance_id: stamp };
}

/** Best-effort last-used stamp; never blocks or fails authentication. */
async function touchApiKey(id: string): Promise<void> {
    const { error } = await supabase.from('api_keys').update({ last_used_at: new Date().toISOString() }).eq('id', id);
    if (error) log.warn('api key last_used_at update failed', { err: error });
}

/**
 * PostgREST serialises `.in()` into the request URL, so passing the feed's full 500-row
 * id cap in one filter builds a ~19KB GET that a proxy or gateway can reject (414/400).
 * Chunk the lookup, and THROW on any error so the feed 500s instead of over-sharing.
 */
const MARKER_ASSOC_CHUNK = 100;

/** One batch's caveats are at most this many rows; a full one fails the feed closed (never a truncated caveat set). */
const CAVEAT_READ_CAP = 1000;

async function fetchMarkerAssociations<T>(
    ids: string[],
    run: (batch: string[]) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
    const rows: T[] = [];
    for (let i = 0; i < ids.length; i += MARKER_ASSOC_CHUNK) {
        const { data, error } = await run(ids.slice(i, i + MARKER_ASSOC_CHUNK));
        // Opaque to the caller (a partner org) — the cause is logged, not returned.
        if (error) {
            log.error('feed marker-association lookup failed', { err: error });
            throw new Error('Feed temporarily unavailable');
        }
        if ((data?.length ?? 0) >= CAVEAT_READ_CAP) {
            log.error('feed marker-association lookup hit the cap');
            throw new Error('Feed temporarily unavailable');
        }
        for (const row of (data || [])) rows.push(row);
    }
    return rows;
}

/** One filter of a federable list, as a builder method and its arguments (applied by `applyFilters`). */
type FederableFilter = readonly [method: 'eq' | 'is' | 'in' | 'or' | 'gt', ...args: readonly unknown[]];

/** The filters, in order, onto any PostgREST builder (the serve's own, or the scheduled pull's probe), its type kept. */
function applyFilters<Q>(query: Q, filters: readonly FederableFilter[]): Q {
    let q = query;
    for (const [method, ...args] of filters) q = (q as unknown as Record<string, (...a: readonly unknown[]) => Q>)[method](...args);
    return q;
}

/**
 * What federates, ONE definition per list: getPublicFeedData's three reads and the scheduled pull's "anything newer?"
 * probes (lib/db/sweeps/federationFacts.ts) apply the same filters, so a probe can never be narrower than the serve it
 * stands in for (tests/federableFilterParity.test.ts). The org and the cursor are each caller's own.
 *   - A report: not an import (an import is feed-sourced AND authorless; a local report a content match linked to a feed
 *     keeps its author), an ACCEPTED report (never an unverified filing, an encounter, a decision record, a dossier record),
 *     and no request's.
 *   - An advisory: an open caution (Active or Standing, not closed), ours (no feed), unclassified, and never a notice.
 *   - A bulletin: raised with "Share with allies" (fixed when it is raised, so a cursor never passes one that is shared later),
 *     unexpired at `nowIso`, authored here (neither an ally's push nor a feed's import). One not shared is no part of a feed:
 *     it is not counted as withheld and has no line in the ledger.
 */
export const FEDERABLE_REPORT_FILTERS: readonly FederableFilter[] = Object.freeze([
    ['or', 'source_feed_id.is.null,created_by_id.not.is.null'],
    ['or', 'external_id.is.null,created_by_id.not.is.null'],
    ['or', 'origin.neq.ext,created_by_id.not.is.null'],
    ['eq', 'record_kind', 'report'],
    ['eq', 'review_state', 'accepted'],
    ['is', 'request_id', null],
] as const);
export const FEDERABLE_WARRANT_FILTERS: readonly FederableFilter[] = Object.freeze([
    ['in', 'status', [WarrantStatus.Active, WarrantStatus.Standing]],
    ['is', 'source_feed_id', null],
    ['is', 'external_id', null],
    ['is', 'source_label', null],
    ['is', 'closed_at', null],
    ['eq', 'classification_level', 0],
    ['or', 'severity.is.null,severity.neq.notice'],
] as const);
export const federableBulletinFilters = (nowIso: string): readonly FederableFilter[] => [
    ['eq', 'shared_with_allies', true],
    ['gt', 'expires_at', nowIso],
    ['is', 'source_bulletin_id', null],
    ['is', 'source_organization_name', null],
];
export const applyFederableReports = <Q>(query: Q): Q => applyFilters(query, FEDERABLE_REPORT_FILTERS);
export const applyFederableWarrants = <Q>(query: Q): Q => applyFilters(query, FEDERABLE_WARRANT_FILTERS);
export const applyFederableBulletins = <Q>(query: Q, nowIso: string): Q => applyFilters(query, federableBulletinFilters(nowIso));

/** The org's own ceiling on what leaves (Admin, External feeds). */
async function feedCeiling(organizationId: string): Promise<number> {
    // Get configurable clearance threshold (default: 0 = only unclassified; no row stored is the default). A ceiling that could
    // not be read is never level 0. Read as 0, every classified record in the window was withheld, the pull recorded `ok` and
    // its cursor moved past them for good, and an alliance key's ledger wrote withheld-at-ceiling lines that were not so. The
    // feed fails instead, as the list reads below do: the HTTP door answers 500, the pull is recorded `failed` with its cursor
    // kept, and nothing is ledgered. Logged with the org id and the code alone.
    let maxShareableLevel = 0;
    const { data: setting, error: settingError } = await supabase.from('settings').select('value').eq('key', 'intelSharingConfig').eq('organization_id', organizationId).maybeSingle();
    if (settingError) {
        log.error('feed sharing ceiling read failed', { organizationId, code: settingError.code ?? null });
        throw new Error('Feed temporarily unavailable');
    }
    if (setting?.value?.maxShareableClearance !== undefined) {
        maxShareableLevel = setting.value.maxShareableClearance;
    }
    return maxShareableLevel;
}

interface FeedMarkers { map: ReadonlyMap<string, { code: string }>; restricted: ReadonlySet<string> }
async function feedMarkers(organizationId: string): Promise<FeedMarkers> {
    // Get all limiting markers for the org with sync_restricted status.
    //    FAIL CLOSED on error. This read drives `restrictedMarkerIds`, and an empty set
    //    means "nothing is restricted" — so swallowing the error would federate exactly
    //    the rows a sync_restricted marker exists to withhold, silently and with a 200.
    //    Deliberately NOT safeFetch(): returning the fallback IS the fail-open.
    //    The cap is deliberately the generous REF_LIST_LIMIT and NOT a page size:
    //    a marker dropped by truncation is a marker missing from restrictedMarkerIds,
    //    i.e. the same fail-open this block exists to prevent. 500 is ~25x the number
    //    of caveat codes an org actually defines.
    const { data: allMarkers, error: markersError } = await supabase.from('security_limiting_markers').select('id, code, sync_restricted')
        .eq('organization_id', organizationId)
        .order('id', { ascending: true })
        .limit(REF_LIST_LIMIT);
    if (markersError) {
        // Log the cause; do NOT put the Postgrest message in the thrown text. This error
        // surfaces to an API-key holder — another org — and on the same-platform feed path
        // it is rendered into their admin UI, so a raw message would leak schema detail.
        log.error('feed marker lookup failed', { organizationId, err: markersError });
        throw new Error('Feed temporarily unavailable');
    }

    type MarkerRow = { id: string; code: string; sync_restricted: boolean | null };
    const markerRows = (allMarkers || []) as MarkerRow[];
    if (markerRows.length >= REF_LIST_LIMIT) {
        // SATURATED ⇒ FAIL CLOSED. A cap on this particular read is not a paging
        // concern: a sync_restricted marker we did not fetch is a marker that cannot
        // exclude its rows, so truncation here degrades into exactly the silent
        // over-share the error branch above refuses. We cannot prove we saw the whole
        // policy, so we do not federate against part of it. (Unreachable in practice —
        // the cap is ~25x the caveat codes an org defines — which is why throwing is
        // safe rather than a denial-of-service on a legitimate org.)
        log.error('feed marker lookup hit the cap; refusing to federate against a partial marker set', { organizationId, cap: REF_LIST_LIMIT });
        throw new Error('Feed temporarily unavailable');
    }
    return {
        map: new Map(markerRows.map((m) => [m.id, m] as const)),
        restricted: new Set(markerRows.filter((m) => m.sync_restricted).map((m) => m.id)),
    };
}

interface FeedReportRow { id: string; target_id: string; subject_id: string | null; subject_type: string; classification_level: number }
interface FeedWarrantRow { id: string; target_rsi_handle: string }
interface FeedBulletinRow { id: string; location: string | null; classification_level: number; subject_id: string | null; subject_kind: string | null; subject_handle: string | null }
/** A record with its outcome under the scope, its level and the codes of the caveats it carries. */
interface JudgedRow<T> { row: T; d: RecordDecision; level: number; codes: string[] }

/** Every record's outcome, for a pull (getPublicFeedData) and for the list of what an ally may have (listSharedRecords) alike. */
async function judgeFeedRows<R extends FeedReportRow, W extends FeedWarrantRow, B extends FeedBulletinRow>(
    organizationId: string, scope: FeedScope, maxShareableLevel: number, markers: FeedMarkers, rows: { reports: R[]; warrants: W[]; bulletins: B[] },
): Promise<{ reports: Array<JudgedRow<R>>; warrants: Array<JudgedRow<W>>; bulletins: Array<JudgedRow<B>>; restricted: { reports: number; bulletins: number } }> {
    const { reports, warrants, bulletins } = rows;
    // Marker associations for all fetched reports
    const reportIds = reports.map((r) => r.id);
    const excludedReportIds = new Set<string>();
    const reportMarkersMap = new Map<string, string[]>();

    if (reportIds.length > 0) {
        const associations = await fetchMarkerAssociations<{ report_id: string; marker_id: string }>(
            reportIds,
            batch => supabase.from('intel_report_limiting_markers').select('report_id, marker_id').in('report_id', batch)
                .order('report_id', { ascending: true }).limit(CAVEAT_READ_CAP),
        );

        for (const { report_id, marker_id } of associations) {
            const marker = markers.map.get(marker_id);
            if (!marker) continue;

            // Reports with sync_restricted markers are excluded from the feed entirely
            if (markers.restricted.has(marker_id)) {
                excludedReportIds.add(report_id);
            } else {
                if (!reportMarkersMap.has(report_id)) reportMarkersMap.set(report_id, []);
                reportMarkersMap.get(report_id)!.push(marker.code);
            }
        }
    }

    // Marker associations for bulletins and filter restricted ones
    const bulletinIds = bulletins.map((b) => b.id);
    const excludedBulletinIds = new Set<string>();
    const bulletinMarkersMap = new Map<string, string[]>();

    if (bulletinIds.length > 0) {
        const bAssociations = await fetchMarkerAssociations<{ bulletin_id: string; marker_id: string }>(
            bulletinIds,
            batch => supabase.from('intel_bulletin_limiting_markers').select('bulletin_id, marker_id').in('bulletin_id', batch)
                .order('bulletin_id', { ascending: true }).limit(CAVEAT_READ_CAP),
        );

        for (const { bulletin_id, marker_id } of bAssociations) {
            const marker = markers.map.get(marker_id);
            if (!marker) continue;

            if (markers.restricted.has(marker_id)) {
                excludedBulletinIds.add(bulletin_id);
            } else {
                if (!bulletinMarkersMap.has(bulletin_id)) bulletinMarkersMap.set(bulletin_id, []);
                bulletinMarkersMap.get(bulletin_id)!.push(marker.code);
            }
        }
    }

    // Every record's outcome under the key's scope (lib/db/feedScope.ts decideRecord): a sync-restricted caveat and the
    // ceiling on every key; on an alliance key its agreement's kinds, report words and places too; and on EVERY key, a
    // manual one included, never a record about our live member or Client (a report's subject, an advisory's target
    // handle, a bulletin's subject). An alliance key's pull also returns each record's line, served AND withheld with its
    // reason, for the ledger serveFeed writes. The reads behind the rules are strict: a failure is the feed's one opaque
    // error, never a partial scope.
    const feedClient = supabase as unknown as FeedClient;
    const now = new Date().toISOString();
    let reportRows: R[] = reports;
    let ourPeople: Map<string, 'member' | 'client'>;
    let ourAdvisoryPeople: Map<string, 'member' | 'client'>;
    let ourBulletinPeople: Map<string, 'member' | 'client'>;
    let words: Map<string, IntelWord> | null = null;
    try {
        const clientRoleId = async () => {
            const id = (await getSystemRoles(organizationId))?.client?.id;
            return typeof id === 'number' ? id : null;
        };
        // A report leaves under the subject it is on now, never the handle as filed (an officer may have moved it to the right
        // one), and that subject is the one judged against our own people.
        const subjects = await subjectsNow(feedClient, organizationId, reportRows.map((r) => r.subject_id));
        const people: ReportPerson[] = [];
        reportRows = reportRows.map((r) => {
            const on = r.subject_id ? subjects.get(r.subject_id) : undefined;
            people.push(on ? { id: r.id, subject_type: on.kind === 'person' ? 'Person' : null, target_id: on.handle } : r);
            return on ? { ...r, target_id: on.handle } : r;
        });
        ourPeople = await reportsNamingOurPeople(feedClient, organizationId, people, clientRoleId);
        ourAdvisoryPeople = await reportsNamingOurPeople(feedClient, organizationId,
            warrants.map(advisoryPerson), clientRoleId);
        ourBulletinPeople = await reportsNamingOurPeople(feedClient, organizationId, bulletins.map(bulletinPerson), clientRoleId);
        if (scope.kind === 'alliance' && scope.agreement.sendReports && !sendsEveryWord(scope.agreement.reportWords)) {
            words = await subjectWordsOf(feedClient, organizationId, reportRows.map((r) => r.subject_id ?? '').filter((x) => x !== ''), now);
        }
    } catch (err) {
        log.error('feed scope reads failed', { organizationId, err });
        throw new Error('Feed temporarily unavailable', { cause: err });
    }

    const judgedReports = reportRows.map((r): JudgedRow<R> => {
        const level = r.classification_level || 0;
        const d = decideRecord({
            kind: 'report', level, caveat: excludedReportIds.has(r.id), caveated: excludedReportIds.has(r.id) || reportMarkersMap.has(r.id),
            ourPerson: ourPeople.get(r.id) ?? null,
            word: words && r.subject_id ? (words.get(r.subject_id) ?? null) : null,
        }, scope, maxShareableLevel);
        return { row: r, d, level, codes: reportMarkersMap.get(r.id) || [] };
    });
    const judgedBulletins = bulletins.map((b): JudgedRow<B> => {
        const level = b.classification_level || 0;
        const hasPlace = typeof b.location === 'string' && b.location.trim() !== '';
        const d = decideRecord({
            kind: 'bulletin', level, caveat: excludedBulletinIds.has(b.id), caveated: excludedBulletinIds.has(b.id) || bulletinMarkersMap.has(b.id),
            hasPlace, ourPerson: ourBulletinPeople.get(b.id) ?? null,
        }, scope, maxShareableLevel);
        return { row: b, d, level, codes: bulletinMarkersMap.get(b.id) || [] };
    });

    // A caveated advisory never federates (its caveat is our label: no partner can honour it on the v15 shape).
    const caveatedWarrantIds = new Set<string>();
    if (warrants.length > 0) {
        const wAssociations = await fetchMarkerAssociations<{ warrant_id: string }>(
            warrants.map((w) => w.id),
            batch => supabase.from('warrant_limiting_markers').select('warrant_id').in('warrant_id', batch)
                .order('warrant_id', { ascending: true }).limit(CAVEAT_READ_CAP),
        );
        for (const { warrant_id } of wAssociations) caveatedWarrantIds.add(warrant_id);
    }
    // Every advisory the query returns is level 0 (classification_level = 0 in SQL).
    const judgedWarrants = warrants.map((w): JudgedRow<W> => ({
        row: w, level: 0, codes: [],
        d: decideRecord({ kind: 'advisory', level: 0, caveat: caveatedWarrantIds.has(w.id), ourPerson: ourAdvisoryPeople.get(w.id) ?? null }, scope, maxShareableLevel),
    }));
    return { reports: judgedReports, warrants: judgedWarrants, bulletins: judgedBulletins, restricted: { reports: excludedReportIds.size, bulletins: excludedBulletinIds.size } };
}

export async function getPublicFeedData(since?: string, organizationId?: string, scope: FeedScope = MANUAL_FEED_SCOPE) {
    // FAIL CLOSED: the feed is always org-scoped. Refuse to run unscoped — a missing
    // organizationId would otherwise skip every `.eq('organization_id', …)` filter
    // below and return EVERY org's intel (the cross-tenant class behind the original
    // warrant-leak incident). All callers pass a key-derived org; this guards the rest.
    if (!organizationId) {
        throw new Error('getPublicFeedData: organizationId is required (refusing to return cross-org intel)');
    }

    // 0 and 1. The org's ceiling and its markers: a failed read fails the feed.
    const maxShareableLevel = await feedCeiling(organizationId);
    const markers = await feedMarkers(organizationId);

    // 2. Query reports, warrants, and active bulletins
    // DON'T RE-FEDERATE WHAT WE RECEIVED. Re-exporting an imported row hands org A's
    // intel to org C, a party A never shared with — and the importing org's own marker
    // policy cannot restrain it, because markers are the SOURCE org's labels.
    //
    // source_feed_id ALONE is the wrong test: until the import stopped doing it (lib/db/intel.ts syncOneFeed), a content
    // match stamped it on an org's OWN report, so older rows may still carry it beside their real author. Filtering on it
    // alone would de-federate the org's own intel. An IMPORTED row is the one that is feed-sourced AND authorless: the
    // import inserts created_by_id: null. An unverified filing, an encounter (member movements stay home), a decision
    // record (the request board's alone), a bulletin's dossier record and a request-linked record never leave the org.
    let reportsQuery = applyFederableReports(supabase.from('intel_reports').select('id, target_id, subject_id, subject_type, threat_level, tags, summary, created_at, affiliated_org, classification_level'));
    // Only federate live, actionable caution notes. Cancelled (revoked) notes must never reach a partner org — sharing a
    // withdrawn caution could get someone acted on after it was pulled. Claimed notes are handled by the issuing org.
    // Matches the shareable set used in intel.ts (warrantsOnly). Warrants get the same no-re-federation rule. An advisory
    // can be classified and caveated now (intel:issue_advisory). The v15 wire shape has no gate for either, so only an
    // open, unclassified, uncaveated caution leaves (a caveated one is dropped below); a NOTICE is not a caution and never
    // federates as one.
    let warrantsQuery = applyFederableWarrants(supabase.from('warrants').select('id, target_rsi_handle, reason, action, uec_reward, status, created_at'));
    // source_bulletin_id covers ally-PUSHED rows; source_organization_name additionally
    // covers feed-IMPORTED ones (syncTrustedFeeds stamps it with the feed label, since
    // source_bulletin_id FKs a local bulletin id the remote row does not have). Both
    // together mean "authored here", which is the only thing we federate onward.
    let bulletinsQuery = applyFederableBulletins(supabase.from('intel_bulletins').select('id, title, body, threat_level, location, expires_at, classification_level, created_at, subject_id, subject_kind, subject_handle'), new Date().toISOString());

    reportsQuery = reportsQuery.eq('organization_id', organizationId);
    warrantsQuery = warrantsQuery.eq('organization_id', organizationId);
    bulletinsQuery = bulletinsQuery.eq('organization_id', organizationId);
    if (since) {
        reportsQuery = reportsQuery.gt('created_at', since);
        warrantsQuery = warrantsQuery.gt('created_at', since);
        bulletinsQuery = bulletinsQuery.gt('created_at', since);
    }

    // Bound the federation payload — each query returns at most the 500 newest rows
    // so a single API-key call can't pull an unbounded corpus (memory/payload DoS).
    // Partners page older history incrementally via the `since` cursor above.
    const [reportsResult, warrantsResult, bulletinsResult] = await Promise.all([
        reportsQuery.order('created_at', { ascending: false }).limit(500),
        warrantsQuery.order('created_at', { ascending: false }).limit(500),
        bulletinsQuery.order('created_at', { ascending: false }).limit(500),
    ]);
    // A list that could not be read is never an empty window. Served empty, the partner's cursor (and the scheduled pull's)
    // moved past every record in it, for good. The feed fails instead, in the words the reads above use: the HTTP door answers
    // 500, the sync records the pull `failed` and its cursor stays.
    for (const [list, read] of [['reports', reportsResult], ['advisories', warrantsResult], ['bulletins', bulletinsResult]] as const) {
        if (read.error) {
            log.error('feed list read failed', { organizationId, list, code: read.error.code ?? null });
            throw new Error('Feed temporarily unavailable');
        }
    }
    const reports = reportsResult.data || [];
    const bulletins = bulletinsResult.data || [];

    // 3. Every record's outcome.
    const judged = await judgeFeedRows(organizationId, scope, maxShareableLevel, markers, { reports, warrants: warrantsResult.data || [], bulletins });

    // 4. The answer, and an alliance key's lines for the ledger serveFeed writes.
    const ledger: ShareLedgerEntry[] = [];
    const line = (kind: ShareRecordKind, recordId: string, level: number, d: RecordDecision) => {
        ledger.push({ kind, recordId, level: Math.max(0, Math.trunc(level)), outcome: d.outcome, reason: d.reason });
    };

    const enrichedReports: Array<Record<string, unknown>> = [];
    for (const { row: r, d, level, codes } of judged.reports) {
        line('report', r.id, level, d);
        if (d.outcome !== 'sent') continue;
        // The wire's v15 shape: the subject's internal id stays home.
        const { subject_id: _subjectId, ...wire } = r;
        enrichedReports.push({ ...wire, limiting_markers: codes });
    }

    const enrichedBulletins: Array<Record<string, unknown>> = [];
    for (const { row: b, d, level, codes } of judged.bulletins) {
        line('bulletin', b.id, level, d);
        if (d.outcome !== 'sent') continue;
        // The wire's v15 shape: the subject stays home.
        const { subject_id: _sid, subject_kind: _skind, subject_handle: _shandle, ...wire } = b;
        enrichedBulletins.push({
            ...wire,
            ...(d.reason === 'places_stripped' ? { location: null } : {}),
            limiting_markers: codes,
        });
    }

    const sentWarrants: Array<{ id: string }> = [];
    for (const { row: w, d } of judged.warrants) {
        line('advisory', w.id, 0, d);
        if (d.outcome === 'sent') sentWarrants.push(w);
    }

    const reportsWithheld = reports.length - enrichedReports.length;
    return {
        reports: enrichedReports,
        warrants: sentWarrants,
        bulletins: enrichedBulletins,
        _meta: {
            maxShareableLevel: ceilingOf(scope, maxShareableLevel),
            totalReportsBeforeFilter: reports.length,
            totalBulletinsBeforeFilter: bulletins.length,
            reportsExcludedByMarker: judged.restricted.reports,
            reportsExcludedByClearance: Math.max(0, reportsWithheld - judged.restricted.reports),
            bulletinsExcludedByMarker: judged.restricted.bulletins,
            bulletinsExcludedByClearance: Math.max(0, bulletins.length - judged.restricted.bulletins - enrichedBulletins.length),
        },
        ...(scope.kind === 'alliance' ? { ledger } : {}),
    };
}

// ... Database Maintenance ...

/**
 * One line of the database check (Admin Console › Home › Health check — `admin:db:check`, admin:config:roles).
 * `UNKNOWN` is a check that could not run because its read failed: it carries no count, and the console words it
 * "Couldn't check" — never "Healthy", never a 0.
 */
export type HealthCheckStatus = 'OK' | 'WARNING' | 'UNKNOWN';
export interface HealthCheckRow { check: string; status: HealthCheckStatus; count: number | null; action?: 'Repairable' }

export async function runDatabaseHealthCheck(organizationId?: string): Promise<HealthCheckRow[]> {
    // CRITICAL: All counts MUST be scoped to organizationId. Without this
    // guard a tenant admin would see total counts spanning every org on
    // the platform — both a privacy leak (rough sizing of competitor
    // orgs) and a confusing UX (admin sees "47,000 service requests" when
    // their org has 30).
    if (!organizationId) {
        throw new Error('Organization ID is required for the database health check to ensure tenant isolation');
    }

    // Every count reads its error. Before, a failed read came back as `count: null` beside "OK" — "Healthy" with
    // nothing behind it — and a failed role check as "User Role Integrity" with 0 missing. A count that could not be
    // read is null here, and its row says the check did not run.
    const counted = async (check: string, query: PromiseLike<{ count: number | null; error: unknown }>): Promise<number | null> => {
        try {
            const { count, error } = await query;
            if (!error && typeof count === 'number') return count;
            log.warn('health check: a count could not be read', { organizationId, check, code: (error as { code?: unknown } | null)?.code ?? null });
        } catch (err) {
            log.warn('health check: a count could not be read', { organizationId, check, err });
        }
        return null;
    };
    const [requests, intel, missingRole, ops, apps] = await Promise.all([
        counted('service requests', supabase.from('service_requests').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId)),
        counted('intel reports', supabase.from('intel_reports').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId)),
        counted('users missing a role', supabase.from('users').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).is('role_id', null).is('deleted_at', null)),
        counted('operations', supabase.from('operations').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId)),
        counted('hr applications', supabase.from('hr_applications').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId)),
    ]);
    const total = (check: string, count: number | null): HealthCheckRow => (count === null ? { check, status: 'UNKNOWN', count: null } : { check, status: 'OK', count });

    return [
        total('Total Service Requests', requests),
        total('Total Intel Reports', intel),
        missingRole === null
            ? { check: 'User Role Integrity', status: 'UNKNOWN', count: null }
            : missingRole > 0
                ? { check: 'Users Missing Role', status: 'WARNING', count: missingRole, action: 'Repairable' }
                : { check: 'User Role Integrity', status: 'OK', count: 0 },
        total('Total Operations Logged', ops),
        total('HR Case Files', apps),
    ];
}

// The old prune (`admin:db:prune`) is RETIRED. It took `retentionDays` unchecked (0 or a negative number deleted
// every listed kind), deleted OPEN requests with the closed ones, counted nothing first, dropped a failed delete's
// key and read as success, and filed no audit line. Deleting old records is now lib/db/purge.ts on
// admin:data:purge: a fixed window, closed requests only, the count shown, the count typed back, a re-count, an
// audit line and a notice. Its filters moved there with it.

// ---------------------------------------------------------------------------
// Per-feature data reset — wipes ALL rows for the feature within a single org back to a clean slate. Used by
// the Admin Console "Reset" buttons.
// ---------------------------------------------------------------------------

// resetFinancesData is RETIRED with admin:db:reset_finances. The treasury ledger is append-only — "nothing is ever
// deleted" is now true — so a wrong test treasury is archived, not wiped.

// resetQuartermasterData is retired — it deleted the issuance and movement ledgers an era keeps. An era start zeroes
// the stores with signed entries instead.

