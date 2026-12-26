import { supabase, invalidateFeatureCache, broadcastToOrg, handleSupabaseError, getSystemRoles } from './common.js';
import { signalOrgCheck } from './commsCutSignal.js';
import { FEATURE_MODULE_KEYS, moduleSwitches, moduleOn, switchOn } from '../modules.js';
import { withdrawOffersOnSwitchOff } from './marketplace/notices.js';
import { SecurityDenial, RenderableDenial } from '../errors.js';
import { MARKETPLACE_WORDS } from '../marketplace.js';
import type { Tables } from './rows.js';
import type { Database } from '../database.types.js';
import { cache, TTL } from '../cache.js';
import { closeFinanceWork } from './ledgerSpine.js';
import { patchOffersSwitchedOff, patchDayReaches, PATCH_DAY_STORES } from './patchDay.js';
import { invalidatePublicOrgs, invalidatePublicPage } from './publicCaches.js';
import { log as baseLog } from '../log.js';
import { ORG_ENFORCEMENT_COLS, type OrgEnforcementRow } from './orgEnforcementCols.js';
import {
    enforcementVerdictOf, invalidateOrgEnforcementCache, orgEnforcementCacheKey, tierLimitsCacheKey, ORG_ENFORCEMENT_TTL_MS, type OrgEnforcement,
} from './orgEnforcementCache.js';

const log = baseLog.child({ module: 'db.organizations' });

/** The members could not be told from the Clients: the Client role cannot be placed. `liveUsers` is everyone in it, both. */
export class ClientRoleUnplaced extends Error {
    constructor(readonly liveUsers: number) {
        super('calculateMemberCount: the Client role cannot be placed');
        this.name = 'ClientRoleUnplaced';
    }
}

/**
 * Calculate member count for an organization
 * Only counts users whose role is NOT 'Client' (multi-tenant safe lookup by name)
 */
/**
 * Get member count for an organization.
 * Uses the cached member_count column by default (fast path).
 * Falls back to a live count query if forceRecalculate is true.
 */
export async function calculateMemberCount(orgId: string, forceRecalculate = false): Promise<number> {
    // Fast path: use the cached column (updated on every user add/remove/role change)
    if (!forceRecalculate) {
        const { data: org } = await supabase
            .from('organizations')
            .select('member_count')
            .eq('id', orgId)
            .single();
        if (org?.member_count != null) return org.member_count;
    }

    // Full recalculation: count non-Client, non-deleted users.
    // Use the is_system flag via getSystemRoles() — name-matching the
    // 'Client' role would silently miscount any org that renamed it.
    const { client } = await getSystemRoles(orgId);

    const people = supabase
        .from('users')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .is('deleted_at', null);

    const { count, error } = await (client ? people.neq('role_id', client.id) : people);

    // A recount the database refused is not 0 members: a 0 lets a downgrade through and reads "under the cap". Refuse as the unplaced Client does, so every caller keeps what it had.
    if (error || typeof count !== 'number') {
        log.error('member count calculation failed', { organizationId: orgId, code: error?.code });
        throw new Error('calculateMemberCount: the member count could not be read');
    }

    // A Client that cannot be placed is not "no Clients": the count would take every Client as a member and open the
    // over-cap clock. Refuse, so no recount writes it (every caller keeps the stored count). An organisation nobody is in
    // has no members whatever its roles are: one paid for at sign-up has none yet.
    if (!client && count > 0) throw new ClientRoleUnplaced(count);

    return count;
}

/**
 * Get tier limits for a given tier from the pricing_tiers table
 */
export async function getTierLimits(tier: string): Promise<{ min: number; max: number | null }> {
    const cacheKey = tierLimitsCacheKey(tier);
    const cached = cache.get<{ min: number; max: number | null }>(cacheKey);
    if (cached) return cached;

    const { data, error } = await supabase
        .from('pricing_tiers')
        .select('min_members, max_members')
        .eq('tier_name', tier)
        .eq('is_active', true)
        .single();

    if (error || !data) {
        log.warn('tier limits fetch failed, using fallback', { tier });
        const fallback: Record<string, { min: number; max: number | null }> = {
            free: { min: 1, max: 20 },
            starter: { min: 21, max: 100 },
            standard: { min: 101, max: 500 },
            plus: { min: 501, max: 1250 },
            pro: { min: 1251, max: 3000 },
            enterprise: { min: 3001, max: null },
        };
        return fallback[tier] || { min: 1, max: 20 };
    }

    const result = { min: data.min_members, max: data.max_members };
    cache.set(cacheKey, result, TTL.PRICING_TIERS);
    return result;
}

/**
 * Get pricing information for a tier
 */
export async function getTierPricing(tierName: string) {
    const { data, error } = await supabase
        .from('pricing_tiers')
        .select('id, tier_name, min_members, max_members, monthly_price_cents, annual_price_cents, currency, stripe_monthly_price_id, stripe_annual_price_id, is_active, display_order, created_at, updated_at')
        .eq('tier_name', tierName)
        .eq('is_active', true)
        .single();

    if (error) {
        log.error('tier pricing fetch failed', { err: error });
        return null;
    }

    return data;
}

/**
 * Recount an organisation's members and re-read its over-cap clock against the plan it is ON. A count never sets the plan:
 * what an org is on is its subscription's, the operator's (tier_override) or free, so a count that outgrows the plan opens
 * the grace window and then the lock, and never hands out a tier nobody pays for. The count and the clock are written
 * together, and only while the organisation is still on the plan they were judged for (a plan that ended meanwhile opened
 * a window this would have cleared): one that moved is judged again, once. Returns the new count and the plan.
 */
export async function updateOrgMemberCount(orgId: string): Promise<{
    memberCount: number;
    tier: string;
}> {
    const written = await recountOnce(orgId) ?? await recountOnce(orgId);
    if (!written) throw new Error('updateOrgMemberCount: the plan moved while the count was judged');
    return written;
}

/** One recount; null when the organisation left the plan it was judged for, and then nothing was written. */
async function recountOnce(orgId: string): Promise<{ memberCount: number; tier: string } | null> {
    // Get current org data
    const { data: org, error: orgError } = await supabase
        .from('organizations')
        .select('pricing_tier')
        .eq('id', orgId)
        .single();

    if (orgError) {
        log.error('org fetch failed', { organizationId: orgId, err: orgError });
        throw orgError;
    }

    // Calculate current member count (always recalculate from actual users)
    const memberCount = await calculateMemberCount(orgId, true);
    const tier = org.pricing_tier || 'free';

    // Re-evaluate the over-cap grace window now that we have a fresh count. If a bulk
    // demote brought the org back under cap, this clears the grace timestamp;
    // if an admin add pushed an over-cap org further over, it preserves the
    // existing window (per evaluateOverCapGrace's preserve rule).
    const grace = await evaluateOverCapGrace(orgId, tier, memberCount);
    const updateData: Partial<Tables<'organizations'>> = {
        member_count: memberCount,
        member_count_last_updated: new Date().toISOString(),
        over_cap_grace_until: grace.graceUntil,
    };

    const write = supabase
        .from('organizations')
        .update(updateData)
        .eq('id', orgId);
    const { data: wrote, error: updateError } = await (org.pricing_tier === null ? write.is('pricing_tier', null) : write.eq('pricing_tier', org.pricing_tier)).select('id');

    if (updateError) {
        log.error('org member count update failed', { organizationId: orgId, err: updateError });
        throw updateError;
    }
    if ((wrote ?? []).length === 0) return null;
    // member_count / over_cap_grace_until are two of the four inputs to the
    // dispatcher's lock verdict (getOrgEnforcement). Drop the cached verdict so a
    // bulk demote that brings the org back under cap unlocks the very next request.
    invalidateOrgEnforcementCache(orgId);

    log.info('org member count updated', { organizationId: orgId, memberCount, tier });

    return { memberCount, tier };
}

/** The next tier up the ladder, for the cap's refusal (canAddMember and the capped promote). */
async function nextTierInfo(currentTier: string): Promise<{ name: string; price: number; limit: number | null } | undefined> {
    const tierOrder = ['free', 'starter', 'standard', 'plus', 'pro', 'enterprise'];
    const currentIdx = tierOrder.indexOf(currentTier);
    if (currentIdx < 0 || currentIdx >= tierOrder.length - 1) return undefined;
    const nextTierName = tierOrder[currentIdx + 1];
    const tierData = await getTierPricing(nextTierName);
    if (!tierData) return undefined;
    return {
        name: nextTierName.charAt(0).toUpperCase() + nextTierName.slice(1),
        price: tierData.monthly_price_cents / 100,
        limit: tierData.max_members,
    };
}

/**
 * A paid tier whose subscription is not usable adds no member, unless an operator set tier_override (canAddMember's
 * rule, shared with the capped promote). 'pending_deletion' is cancel-at-period-end (still paid); 'trialing' is a paid
 * plan.
 */
function subscriptionBarsMembers(org: { pricing_tier: string; subscription_status: string | null; tier_override: unknown }): boolean {
    const usable = org.subscription_status === 'active' || org.subscription_status === 'pending_deletion' || org.subscription_status === 'trialing';
    return org.pricing_tier !== 'free' && !usable && !org.tier_override;
}

/**
 * Check if organization can add more members
 * Returns detailed information about the check
 */
export async function canAddMember(orgId: string): Promise<{
    allowed: boolean;
    reason?: string;
    currentCount: number;
    limit: number | null;
    tier: string;
    subscriptionStatus?: string;
    nextTier?: { name: string; price: number; limit: number | null };
}> {
    const { data: org, error } = await supabase
        .from('organizations')
        .select('pricing_tier, member_count, subscription_status, tier_override')
        .eq('id', orgId)
        .single();

    if (error) {
        log.error('member limit check failed', { organizationId: orgId, err: error });
        throw error;
    }

    const limits = await getTierLimits(org.pricing_tier);
    const currentCount = await calculateMemberCount(orgId);
    const getNextTierInfo = nextTierInfo;

    // Free tier check
    if (org.pricing_tier === 'free' && limits.max !== null && currentCount >= limits.max) {
        return {
            allowed: false,
            reason: 'free_tier_limit',
            currentCount,
            limit: limits.max,
            tier: org.pricing_tier,
            subscriptionStatus: org.subscription_status,
            nextTier: await getNextTierInfo(org.pricing_tier),
        };
    }

    // Paid tier but subscription not active (skip for admin-overridden tiers)
    if (subscriptionBarsMembers(org)) {
        return {
            allowed: false,
            reason: 'subscription_inactive',
            currentCount,
            limit: limits.max,
            tier: org.pricing_tier,
            subscriptionStatus: org.subscription_status,
            nextTier: await getNextTierInfo(org.pricing_tier),
        };
    }

    // Check if at limit for current tier
    if (limits.max !== null && currentCount >= limits.max) {
        return {
            allowed: false,
            reason: 'tier_limit_reached',
            currentCount,
            limit: limits.max,
            tier: org.pricing_tier,
            subscriptionStatus: org.subscription_status,
            nextTier: await getNextTierInfo(org.pricing_tier),
        };
    }

    // All checks passed. The tier above rides every answer, so the manage page offers it as the org nears its cap.
    return {
        allowed: true,
        currentCount,
        limit: limits.max,
        tier: org.pricing_tier,
        subscriptionStatus: org.subscription_status,
        nextTier: await getNextTierInfo(org.pricing_tier),
    };
}

// ── The capped promote ──────────────────────────────────────────────────────────────────────────────
//
// canAddMember reads the CACHED member_count, so it is the read-side check (screens, the hire's early refusal). A write
// that moves a member off the Client role (a promote: it spends a seat) goes through org_promote_client_capped, which
// counts live and writes the role in one step under the org's member-cap lock: two promotes at limit-1 cannot both pass.

/** The refusal every capped promote throws: `MEMBER_CAP_EXCEEDED:` and canAddMember's JSON (the hire, the console and the
 *  case file read its `currentCount`, `limit`, `reason` and `nextTier`). */
export const MEMBER_CAP_EXCEEDED = 'MEMBER_CAP_EXCEEDED';

/** Said when the capped promote could not be run, so nobody was promoted. */
export const PROMOTE_UNSAVED_WORDS = 'The promotion was not saved: the member cap could not be checked. Try again.';

export const isMemberCapExceeded = (err: unknown): boolean => err instanceof Error && err.message.startsWith(MEMBER_CAP_EXCEEDED);

/** The cap a promote is judged against: the tier's limit (null is no limit), and the tier and status its refusal names. */
export interface PromoteCap { limit: number | null; tier: string; subscriptionStatus?: string | null }

export type CappedPromote = 'promoted' | 'already_member' | 'not_client' | 'not_found';

const CAPPED_PROMOTE_STATUSES: readonly string[] = ['promoted', 'already_member', 'not_client', 'not_found', 'at_capacity'];

/**
 * The cap a promote spends a seat against, judged as canAddMember judges it: the limit is getTierLimits' for the org's
 * pricing_tier, and a paid tier whose subscription is not usable refuses (MEMBER_CAP_EXCEEDED, `subscription_inactive`)
 * unless tier_override is set. The count is not judged here: the capped promote counts live. A read that fails throws.
 */
export async function promoteCapOf(orgId: string): Promise<PromoteCap> {
    if (!orgId) throw new Error('promoteCapOf: organizationId is required');
    const { data: org, error } = await supabase
        .from('organizations')
        .select('pricing_tier, subscription_status, tier_override')
        .eq('id', orgId)
        .single();
    if (error || !org) {
        log.error('member cap read failed', { organizationId: orgId, code: error?.code });
        throw new Error(PROMOTE_UNSAVED_WORDS, { cause: error ?? undefined });
    }
    const limits = await getTierLimits(org.pricing_tier);
    if (subscriptionBarsMembers(org)) {
        throw new Error(MEMBER_CAP_EXCEEDED + ':' + JSON.stringify({
            allowed: false, reason: 'subscription_inactive', currentCount: await calculateMemberCount(orgId), limit: limits.max,
            tier: org.pricing_tier, subscriptionStatus: org.subscription_status,
        }));
    }
    return { limit: limits.max, tier: org.pricing_tier, subscriptionStatus: org.subscription_status };
}

/**
 * Move `userId` from the Client role (`clientRoleId`) to `toRoleId` (a counted role of the org) through
 * org_promote_client_capped: under the org's member-cap lock the members are counted live, the move is refused at or over
 * `cap.limit` (MEMBER_CAP_EXCEEDED with canAddMember's JSON), the role is written only from the Client role, and
 * member_count is refreshed. Answers 'promoted', or why nothing moved: 'already_member' (on `toRoleId` already),
 * 'not_client' (on another role) or 'not_found' (not in this org). An rpc that fails, or answers anything else, refuses
 * (PROMOTE_UNSAVED_WORDS): it never promotes.
 */
export async function promoteClientCapped(
    orgId: string, userId: number, clientRoleId: number, toRoleId: number, cap: PromoteCap,
): Promise<{ status: CappedPromote; memberCount: number }> {
    if (!orgId) throw new Error('promoteClientCapped: organizationId is required');
    // The generated Args type every argument as non-null; NULL is this function's "no limit".
    const args = {
        p_org: orgId, p_user: userId, p_client_role: clientRoleId, p_member_role: toRoleId, p_limit: cap.limit,
        p_now: new Date().toISOString(),
    } as Database['public']['Functions']['org_promote_client_capped']['Args'];
    const { data, error } = await supabase.rpc('org_promote_client_capped', args);
    if (error) {
        log.error('capped promote failed', { organizationId: orgId, targetUserId: userId, code: error.code });
        throw new Error(PROMOTE_UNSAVED_WORDS, { cause: error });
    }
    const r = (data ?? null) as { status?: unknown; memberCount?: unknown } | null;
    const status = typeof r?.status === 'string' && CAPPED_PROMOTE_STATUSES.includes(r.status) ? r.status : null;
    const memberCount = typeof r?.memberCount === 'number' ? r.memberCount : null;
    if (status === null || memberCount === null) {
        log.error('capped promote answered an unknown shape', { organizationId: orgId, targetUserId: userId });
        throw new Error(PROMOTE_UNSAVED_WORDS);
    }
    if (status === 'at_capacity') {
        throw new Error(MEMBER_CAP_EXCEEDED + ':' + JSON.stringify({
            allowed: false, reason: cap.tier === 'free' ? 'free_tier_limit' : 'tier_limit_reached', currentCount: memberCount,
            limit: cap.limit, tier: cap.tier, subscriptionStatus: cap.subscriptionStatus ?? undefined,
            nextTier: await nextTierInfo(cap.tier),
        }));
    }
    // member_count changed in the rpc: the dispatcher's cached lock verdict reads it.
    if (status === 'promoted') invalidateOrgEnforcementCache(orgId);
    return { status: status as CappedPromote, memberCount };
}

/**
 * Live member-count + tier-limit + headroom snapshot. Forces a fresh
 * COUNT(*) query (forceRecalculate=true) so the bulk-promote modal shows
 * a current preview rather than trusting the cached `member_count`
 * column. Cheap: one count query plus two cached lookups.
 */
export async function getLiveMemberStats(organizationId: string): Promise<{
    memberCount: number;
    memberLimit: number | null;
    pricingTier: string;
    headroom: number | null;
}> {
    const { data: org } = await supabase
        .from('organizations')
        .select('pricing_tier')
        .eq('id', organizationId)
        .single();
    const tier = org?.pricing_tier || 'free';
    const limits = await getTierLimits(tier);
    const memberCount = await calculateMemberCount(organizationId, true);
    const headroom = limits.max == null ? null : Math.max(0, limits.max - memberCount);
    return { memberCount, memberLimit: limits.max, pricingTier: tier, headroom };
}

/**
 * Days of grace after a tier revert (failed payment / cancellation) where
 * the dashboard stays usable for over-cap orgs. After this window, the
 * existing OrgCapEnforcementOverlay hard-locks the dashboard.
 */
export const GRACE_DAYS = 14;

/**
 * Decide whether an over-cap grace timestamp should be set, preserved, or cleared
 * for an org transitioning to `nextTier`. Pure read + decision — the caller
 * folds the returned `graceUntil` into its own update payload, so we don't
 * issue an extra write.
 *
 * Preserve rule: an existing grace clock is NEVER reset while the org stays over
 * cap — running OR expired. Running: cycling paid → free → paid → free must not
 * refresh the window (the original fraud pattern). Expired: the org ran its grace
 * out and is LOCKED; re-issuing a fresh window on the next member-count rewrite —
 * a Discord sign-up, a role sync, a demote that leaves the org still over cap, a
 * cancellation reconcile — used to lift the lock for another 14 days under
 * perfectly ordinary traffic. Only two things move an expired deadline: the org
 * dropping to or under cap (the clock clears), and the operator's
 * platform:extend_grace. A fresh window is issued only when the org goes over cap
 * with NO clock on the row.
 *
 * A cap or a clock that could not be READ decides nothing: it throws, so the caller keeps what the row holds
 * (a failed read once looked like "no clock", which issued a fresh window, or like another cap, which cleared one).
 *
 * Pass `nextMemberCount` if the caller already has it (avoids a second
 * count query). Otherwise we recompute from scratch via `calculateMemberCount`
 * — which is cheap on the cached column for orgs that haven't moved. A Client role
 * that cannot be placed never holds up a plan (one that ended is not kept for ever,
 * one that was paid for is given): the stored count, which the lock reads, stands in.
 */
export async function evaluateOverCapGrace(
    orgId: string,
    nextTier: string,
    nextMemberCount?: number,
): Promise<OverCapGrace> {
    const counted = nextMemberCount === undefined ? await countForTheClock(orgId) : { count: nextMemberCount, live: false };
    const memberCount = counted.count;
    // The live count it judged goes back with the clock, so the writer stores both together: the lock reads member_count,
    // and a clock judged on one count beside another stored would lock with no window (or hold one open).
    const judged = counted.live ? { memberCount } : {};
    // A tier with no active row (one retired under a paying org) still has getTierLimits' ladder.
    const { max } = await readTierCap(nextTier) ?? await getTierLimits(nextTier);
    const overCap = max != null && memberCount > max;

    if (!overCap) return { graceUntil: null, overCap: false, ...judged };

    const { data, error } = await supabase
        .from('organizations')
        .select('over_cap_grace_until')
        .eq('id', orgId)
        .single();
    if (error) {
        log.error('over-cap clock read failed', { organizationId: orgId, code: error.code });
        throw new Error('evaluateOverCapGrace: the clock could not be read', { cause: error });
    }
    const existing = data?.over_cap_grace_until;

    // Running or expired: keep it (see the preserve rule above). An unparseable
    // value is treated as absent so a corrupt row cannot hold either state open.
    if (existing && Number.isFinite(Date.parse(existing))) {
        return { graceUntil: existing, overCap: true, ...judged };
    }
    const fresh = new Date(Date.now() + GRACE_DAYS * 86400_000).toISOString();
    return { graceUntil: fresh, overCap: true, ...judged };
}

/**
 * The over-cap clock as judged, and `memberCount`: the live count it judged on, only where it took one itself (never where the
 * caller passed its own, nor where the stored count stood in for an unplaced Client role).
 */
export interface OverCapGrace { graceUntil: string | null; overCap: boolean; memberCount?: number }

/** The live count; the stored one while the Client role cannot be placed (everyone in it, where none was ever stored). */
async function countForTheClock(orgId: string): Promise<{ count: number; live: boolean }> {
    const counted = await calculateMemberCount(orgId, true).catch((e: unknown) => {
        if (e instanceof ClientRoleUnplaced) return e;
        throw e;
    });
    if (typeof counted === 'number') return { count: counted, live: true };
    const { data, error } = await supabase.from('organizations').select('member_count').eq('id', orgId).single();
    if (error) throw new Error('evaluateOverCapGrace: the stored count could not be read', { cause: error });
    return { count: data?.member_count ?? counted.liveUsers, live: false };
}

// =============================================================================
// ORG ENFORCEMENT — the two platform-imposed stops the tenant dispatcher gates on
// =============================================================================
// ONE org-row read answers both, so the dispatcher pays one cached lookup per request
// rather than two.
//
//   suspended  organizations.suspended_at IS NOT NULL. Set/cleared only by the
//              platform operator (platform:suspend_org / unsuspend_org). Distinct
//              from Stripe's subscription_status (the reconciler owns that column
//              and would overwrite anything written there) and from a customer
//              ACCOUNT suspension (platform_users.suspended_at).
//   locked     the tier has a member cap, member_count is over it, and the grace
//              window is absent or has ended — the rule types.ts OrgMeta.
//              gracePeriodEndsAt documents and the dashboard overlay used to
//              derive for itself. The server now derives it ONCE (here) and the
//              client reads `orgMeta.isLocked`, so the write gate and the screen
//              can never disagree about whether an org is locked.
//
// CACHE: 15s under `org_enforcement:<id>`. A suspend / unsuspend from the portal
// writes the column and takes effect on the tenant within that window — the portal
// process cannot reach this process's cache, so there is no invalidation path from
// that side and none is attempted. The lock side IS invalidated locally when
// updateOrgMemberCount rewrites member_count / over_cap_grace_until, so a bulk
// demote that brings the org back under cap unlocks the next request on this
// instance immediately rather than up to 15s later.
//
// FAIL CLOSED, NEVER AS A LOCK: a read error THROWS. The dispatcher turns that into
// a retryable 503 (ENFORCEMENT_CHECK_UNAVAILABLE), exactly as the ban gate does —
// resolving to "not suspended / not locked" on a failed read would let a query blip
// wave every write through a suspended org, and resolving to "locked" would label a
// healthy org as over cap on the strength of a failed query.
// The verdict's shape, its cache and the lock rule live in the import-free ./orgEnforcementCache.ts (the org-by-slug lookup
// seeds the verdict through it); re-exported here for the readers that name them through this module.
export {
    evaluateOrgLock, invalidateOrgEnforcementCache, ORG_ENFORCEMENT_TTL_MS, type OrgEnforcement,
} from './orgEnforcementCache.js';

/** The tier's member cap as its active row holds it; null when it has none. A failed read throws. Cached as getTierLimits. */
async function readTierCap(tier: string): Promise<{ max: number | null } | null> {
    const cacheKey = tierLimitsCacheKey(tier);
    const cached = cache.get<{ min: number; max: number | null }>(cacheKey);
    if (cached) return { max: cached.max };
    const { data, error } = await supabase
        .from('pricing_tiers')
        .select('min_members, max_members')
        .eq('tier_name', tier)
        .eq('is_active', true)
        .maybeSingle();
    if (error) {
        log.error('tier cap read failed', { tier, err: error });
        throw new Error('getOrgEnforcement: tier read failed');
    }
    if (!data) return null;
    cache.set(cacheKey, { min: data.min_members, max: data.max_members }, TTL.PRICING_TIERS);
    return { max: data.max_members };
}

/**
 * The tier's member cap for ENFORCEMENT: unlike getTierLimits it has no fallback
 * ladder. A pricing_tiers read error, or a tier name with no active row, THROWS so
 * the dispatcher answers 503 — getTierLimits' fallback would have turned either into
 * a 20-seat cap and, for any org past it with no grace, into a LOCK held for the
 * cache window. Cached under the same key/TTL as getTierLimits on success.
 */
async function getTierCapStrict(tier: string): Promise<{ max: number | null }> {
    const cap = await readTierCap(tier);
    if (!cap) throw new Error('getOrgEnforcement: tier not found');
    return cap;
}

/**
 * Every active tier's member cap, `{ tier_name: max_members }` (null: no cap), as `getTierCapStrict` reads one: the
 * caps the Marketplace shelf hands 036's `marketplace_shelf_page` (`p_caps`), so the shelf's lock and this file's
 * `evaluateOrgLock` are one rule over one source (`tests/marketplaceShelfLockParity.test.ts`). A tier missing from
 * the answer reads as locked there, as `getOrgEnforcement` refuses it here. A failed read throws, never `{}`.
 */
export async function getTierCapsStrict(): Promise<Record<string, number | null>> {
    const { data, error } = await supabase
        .from('pricing_tiers')
        .select('tier_name, max_members')
        .eq('is_active', true)
        .limit(200);
    if (error) {
        log.error('tier caps read failed', { err: error });
        throw new Error('getTierCapsStrict: tier read failed');
    }
    const caps: Record<string, number | null> = {};
    for (const row of (data ?? []) as Array<{ tier_name: string; max_members: number | null }>) {
        caps[row.tier_name] = typeof row.max_members === 'number' ? row.max_members : null;
    }
    return caps;
}

// ORG_ENFORCEMENT_COLS and OrgEnforcementRow live in the import-free ./orgEnforcementCols.ts (lib/context.ts reads the
// constant at load); re-exported here for the readers that name them through this module.
export { ORG_ENFORCEMENT_COLS, type OrgEnforcementRow } from './orgEnforcementCols.js';

/**
 * The enforcement verdict from an org's row, as getOrgEnforcement judges it (the one definition both reads use): the tier's
 * cap read strictly (cached as getTierLimits; a failed read or an unknown tier throws), a counter never backfilled counted
 * live, and the lock rule at `nowMs`. Uncached: the caller holds the row it read.
 */
export async function orgEnforcementFromRow(organizationId: string, row: OrgEnforcementRow, nowMs: number = Date.now()): Promise<OrgEnforcement> {
    if (!organizationId) throw new Error('orgEnforcementFromRow: organizationId is required');
    const limits = await getTierCapStrict(row.pricing_tier || 'free');
    // A never-backfilled counter (null) is unknown, not zero — count the roster live
    // rather than let an org with no counter escape the cap.
    const memberCount = typeof row.member_count === 'number' ? row.member_count : await calculateMemberCount(organizationId, true);
    return enforcementVerdictOf(row, memberCount, limits.max, nowMs);
}

export async function getOrgEnforcement(organizationId: string): Promise<OrgEnforcement> {
    if (!organizationId) throw new Error('getOrgEnforcement: organizationId is required');
    const cacheKey = orgEnforcementCacheKey(organizationId);
    const cached = cache.get<OrgEnforcement>(cacheKey);
    if (cached) return cached;

    let { data, error } = await supabase
        .from('organizations')
        .select(ORG_ENFORCEMENT_COLS)
        .eq('id', organizationId)
        .maybeSingle();
    // DEPLOY-ORDER SAFETY NET (mirrors lib/context.ts lookupOrgBySlug). No org can be
    // suspended before the column exists, so re-reading without it and treating
    // suspended_at as null is the truth. The lock half is unaffected (its columns
    // predate this build). Logged as an error.
    if (error && error.code === '42703') {
        log.error('organizations.suspended_at is missing — run v16-upgrade.sql (org suspension is NOT enforced until then)', { organizationId });
        const legacy = await supabase
            .from('organizations')
            .select('over_cap_grace_until, member_count, pricing_tier')
            .eq('id', organizationId)
            .maybeSingle();
        data = legacy.data ? { ...legacy.data, suspended_at: null } : null;
        error = legacy.error;
    }
    if (error) {
        // Ids + the Postgrest error object go to the structured log; the thrown
        // message is generic so a caller that echoes it cannot leak schema detail.
        log.error('org enforcement read failed', { organizationId, err: error });
        throw new Error('getOrgEnforcement: read failed');
    }
    // No row for a caller-resolved org id is not "unenforced" — it is unresolvable,
    // and the dispatcher must refuse rather than assume.
    if (!data) throw new Error('getOrgEnforcement: organization not found');

    const result = await orgEnforcementFromRow(organizationId, data);
    cache.set(cacheKey, result, ORG_ENFORCEMENT_TTL_MS);
    return result;
}

/**
 * Get usage percentage for an organization
 */
/** A freed subdomain is held this long before another organisation may take it. */
export const SUBDOMAIN_HOLD_DAYS = 14;
const SUBDOMAIN_HOLD_MS = SUBDOMAIN_HOLD_DAYS * 24 * 60 * 60 * 1000;
// A hold is a platform_banned_subdomains row whose created_by names who freed it (an operator's ban names the operator):
// an org that renamed away from it, or the account whose org was deleted. Its clock is created_at.
const HOLD_BY_ORG = 'hold:org:';
const HOLD_BY_OWNER = 'hold:owner:';

/** Who is taking a subdomain: the org moving to it, and the account that owns (or will own) the org. */
export interface SubdomainTaker { orgId?: string | number | null; ownerId?: string | null }

/**
 * PURE: whether a platform_banned_subdomains row refuses `taker`. An operator's ban refuses everyone, always. A hold refuses
 * everyone but its holder until SUBDOMAIN_HOLD_DAYS after it was written: the org that renamed away may move back, the owner
 * of an org deleted with it may take it again. A hold whose clock cannot be read refuses.
 */
export function subdomainRowRefuses(row: { created_by: string | null; created_at: string | null }, taker: SubdomainTaker = {}, now: number = Date.now()): boolean {
    const by = row.created_by ?? '';
    const byOrg = by.startsWith(HOLD_BY_ORG);
    if (!byOrg && !by.startsWith(HOLD_BY_OWNER)) return true;
    const at = row.created_at ? Date.parse(row.created_at) : Number.NaN;
    if (!Number.isFinite(at)) return true;
    if (now - at >= SUBDOMAIN_HOLD_MS) return false;
    const holder = by.slice(byOrg ? HOLD_BY_ORG.length : HOLD_BY_OWNER.length);
    const own = byOrg ? taker.orgId : taker.ownerId;
    return !(own != null && String(own) !== '' && String(own) === holder);
}

/** A hold's words on the operator's list: the day it lapses. */
const holdReason = (atMs: number): string => `Held until ${new Date(atMs + SUBDOMAIN_HOLD_MS).toISOString().slice(0, 10)} after it was freed`;

// An operator's ban that takes a hold's row keeps the hold on it, after the operator: `<operator>|<hold's created_by>|<hold's
// created_at>` in created_by. It never starts `hold:`, so it refuses everyone as a ban does, and no hold's write or prune meets it.
const KEPT_HOLD_SEP = '|';
const isHoldBy = (by: string): boolean => by.startsWith(HOLD_BY_ORG) || by.startsWith(HOLD_BY_OWNER);

/** The created_by of an operator's ban over `hold` (a row a hold wrote): the operator, then the hold's holder and clock. */
export function banOverHold(operator: string | null, hold: { created_by: string | null; created_at: string | null }): string | null {
    const by = hold.created_by ?? '';
    if (!isHoldBy(by) || !hold.created_at || !Number.isFinite(Date.parse(hold.created_at))) return operator;
    return [operator ?? '', by, hold.created_at].join(KEPT_HOLD_SEP);
}

/**
 * The hold a ban kept (banOverHold), as the row it was, while it is live at `now`: lifting the ban gives it back with its
 * holder and clock, so the name is never freed before its SUBDOMAIN_HOLD_DAYS. Null when the ban kept none, or it has lapsed.
 */
export function keptLiveHold(createdBy: string | null, now: number = Date.now()): { created_by: string; created_at: string; reason: string } | null {
    const parts = (createdBy ?? '').split(KEPT_HOLD_SEP);
    if (parts.length < 3) return null;
    const at = parts[parts.length - 1];
    const by = parts[parts.length - 2];
    const atMs = Date.parse(at);
    if (!isHoldBy(by) || !Number.isFinite(atMs) || now - atMs >= SUBDOMAIN_HOLD_MS) return null;
    return { created_by: by, created_at: at, reason: holdReason(atMs) };
}

/** Whether a platform_banned_subdomains write met its primary key (the id sequence behind the table), not the name's key. */
function isBanRowIdClash(error: { code?: string; message?: string; details?: string } | null | undefined): boolean {
    return !!error && error.code === '23505' && (/_pkey/.test(error.message ?? '') || /Key \(id\)/.test(error.details ?? ''));
}

/**
 * Inserts one platform_banned_subdomains row (an operator's ban or a hold). A primary key clash is the id sequence behind the
 * table, never the name: written again with the next id after the highest (three tries, another writer may take that id). The
 * error the write ends with, else null; a 23505 left is the name's (a row for it landed) unless isBanRowIdClash says otherwise.
 */
export async function insertSubdomainRow(row: { subdomain: string; reason: string | null; created_by: string | null; created_at?: string }): Promise<{ code?: string; message?: string; details?: string } | null> {
    let { error } = await supabase.from('platform_banned_subdomains').insert(row);
    for (let tries = 0; tries < 3 && isBanRowIdClash(error); tries++) {
        const { data: top, error: topErr } = await supabase.from('platform_banned_subdomains')
            .select('id').order('id', { ascending: false }).limit(1).maybeSingle();
        if (topErr) break;
        ({ error } = await supabase.from('platform_banned_subdomains').insert({ id: Number(top?.id ?? 0) + 1, ...row }));
    }
    return error ?? null;
}

/** Whether an error insertSubdomainRow ended with is the name's own key: a row for that subdomain already stands. */
export function isSubdomainTaken(error: { code?: string; message?: string; details?: string } | null | undefined): boolean {
    return !!error && error.code === '23505' && !isBanRowIdClash(error);
}

/**
 * Removes the holds that have lapsed (platform_daily, lib/db/sweeps/retention.ts): a lapsed hold refuses nobody, and the account
 * a delete held it for may be gone. One conditional DELETE, so a hold started again meanwhile (a fresh clock) is never taken; an
 * operator's ban never matches. Quiet: the count only, to the structured log. Never throws.
 */
export async function pruneLapsedSubdomainHolds(nowMs: number = Date.now()): Promise<number> {
    try {
        const { count, error } = await supabase.from('platform_banned_subdomains')
            .delete({ count: 'exact' })
            .like('created_by', 'hold:%')
            .lt('created_at', new Date(nowMs - SUBDOMAIN_HOLD_MS).toISOString());
        if (error) {
            log.warn('lapsed subdomain holds not pruned', { code: error.code ?? null });
            return 0;
        }
        return typeof count === 'number' ? count : 0;
    } catch (e) {
        log.warn('lapsed subdomain holds not pruned', { err: e });
        return 0;
    }
}

/**
 * The shape a module's value may take in `organizations.features`. Everything the client sends is rebuilt
 * through this allowlist — the JSONB is schema-less, so without it any top-level key and any JSON value was
 * persisted (a bare `true`, a nested blob, a stowaway string) and every consumer of the blob (the gate maps,
 * the export header, every Client's `orgMeta.features`) had to defend against it. Sub-flags are the four
 * booleans the marketplace / blueprints rows carry plus Star Comms' provider word, and a switch the registry
 * declares inside a module's row (lib/modules.ts MODULE_SWITCHES: org_selling, on Marketplace alone) and
 * Marketplace's default account for org sales (an id or null).
 */
const FEATURE_BOOLEAN_FLAGS: ReadonlySet<string> = new Set(['enabled', 'client_visible', 'barter_enabled']);
const STARCOMMS_PROVIDERS: ReadonlySet<string> = new Set(['livekit', 'starcomms']);
/** Where Intelligence opens for the org, set on Admin › Modules' Intelligence card. */
const INTEL_LANDINGS: ReadonlySet<string> = new Set(['index', 'watch']);

export interface FeaturePatchValue {
    enabled?: boolean;
    client_visible?: boolean;
    barter_enabled?: boolean;
    provider?: 'livekit' | 'starcomms';
    defaultView?: 'index' | 'watch';
    org_selling?: boolean;
    default_account_id?: number | null;
}

const unknownModule = (organizationId: string) =>
    new SecurityDenial('Unknown module.', { auditEvent: 'authz.features.unknown_key', fields: { organizationId } });

/**
 * Rebuild a client `patch` through the allowlist: keys ∈ the registry's features-sourced
 * modules (lib/modules.ts FEATURE_MODULE_KEYS — Government is NOT one, its switch is
 * `gov:update_feature_config`), values ∈ FeaturePatchValue. Anything else is refused as a
 * SecurityDenial — the client-supplied key is deliberately NOT echoed into the audit fields
 * (data minimisation: organizationId and ids only). Exported for tests/modules.test.ts.
 */
export function assertFeaturesPatch(patch: unknown, organizationId: string): Record<string, FeaturePatchValue> {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw unknownModule(organizationId);
    const out: Record<string, FeaturePatchValue> = {};
    for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
        if (!FEATURE_MODULE_KEYS.includes(key)) throw unknownModule(organizationId);
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw unknownModule(organizationId);
        const shaped: FeaturePatchValue = {};
        for (const [flag, v] of Object.entries(value as Record<string, unknown>)) {
            if (flag === 'provider') {
                if (key !== 'starcomms' || typeof v !== 'string' || !STARCOMMS_PROVIDERS.has(v)) throw unknownModule(organizationId);
                shaped.provider = v as 'livekit' | 'starcomms';
                continue;
            }
            if (flag === 'defaultView') {
                if (key !== 'intel' || typeof v !== 'string' || !INTEL_LANDINGS.has(v)) throw unknownModule(organizationId);
                shaped.defaultView = v as 'index' | 'watch';
                continue;
            }
            if (flag === 'default_account_id') {
                if (key !== 'marketplace' || !(v === null || (typeof v === 'number' && Number.isSafeInteger(v) && v > 0))) throw unknownModule(organizationId);
                shaped.default_account_id = v as number | null;
                continue;
            }
            if (flag === 'org_selling') {
                if (!moduleSwitches(key).some(sw => sw.flag === flag) || typeof v !== 'boolean') throw unknownModule(organizationId);
                shaped.org_selling = v;
                continue;
            }
            if (!FEATURE_BOOLEAN_FLAGS.has(flag) || typeof v !== 'boolean') throw unknownModule(organizationId);
            shaped[flag as 'enabled' | 'client_visible' | 'barter_enabled'] = v;
        }
        out[key] = shaped;
    }
    return out;
}

/** A module save whose read of the stored switches failed (or found no org): nothing is written. */
export const FEATURES_UNREAD_WORDS = 'The module switches could not be read, so nothing was saved. Try again.';
/** A module save that lost every compare-and-set to other saves landing at once: nothing is written. */
export const FEATURES_MOVED_WORDS = 'The module switches were being changed at the same time, so nothing was saved. Try again.';
/** Reads and compare-and-sets one module save makes before it gives up (FEATURES_MOVED_WORDS). */
const FEATURES_SAVE_TRIES = 3;

/**
 * The `features` column exactly as stored, for a save: never the cache and never {} for a failed read. A failed read refuses in
 * words and logs the code only; no org row refuses too.
 */
async function readFeaturesForSave(organizationId: string): Promise<unknown> {
    const { data, error } = await supabase.from('organizations').select('features').eq('id', organizationId).maybeSingle();
    if (error) {
        log.error('module switches: the stored switches could not be read for a save', { organizationId, code: error.code });
        throw new Error(FEATURES_UNREAD_WORDS);
    }
    if (!data) {
        log.error('module switches: no organization row to save the switches on', { organizationId });
        throw new Error(FEATURES_UNREAD_WORDS);
    }
    return (data as { features: unknown }).features;
}

/**
 * Merge-update an org's feature flags. `patch` is allowlist-rebuilt (assertFeaturesPatch) and
 * then deep-merged into the existing features JSONB so callers can update a single sub-flag
 * without wiping siblings (e.g. toggling marketplace.client_visible must not drop
 * marketplace.enabled). An unknown key or a malformed value refuses the WHOLE patch — nothing
 * is written. An empty patch is a no-op (no write, no broadcast, no answer). Answers the merged tree as stored, which is what
 * every member's `orgMeta.features` carries, so the console draws the switch from the answer.
 * The stored switches are read strictly (readFeaturesForSave: a failed read writes nothing) and the write is a compare-and-set
 * on the whole column as read, so two saves at once never lose one: a save that finds the column moved reads it again and
 * merges onto it (FEATURES_SAVE_TRIES goes, then FEATURES_MOVED_WORDS with nothing written). The switches hold no secret, so
 * the value as read rides in the filter (the settings precedent, lib/db/secretRotation.ts).
 */
export async function updateOrgFeatures(patch: Record<string, unknown>, organizationId?: string, actorUserId?: number): Promise<Record<string, unknown> | undefined> {
    if (!organizationId) throw new Error('updateOrgFeatures: organizationId is required');

    const shaped = assertFeaturesPatch(patch, organizationId);
    if (Object.keys(shaped).length === 0) return undefined;

    let merged: Record<string, unknown> | null = null;
    let before: Record<string, unknown> = {};
    for (let go = 0; go < FEATURES_SAVE_TRIES && merged === null; go += 1) {
        const stored = await readFeaturesForSave(organizationId);
        const existing = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored as Record<string, unknown> : {};
        before = existing;
        const next = deepMergeFeatures(existing, shaped);
        await assertOrgSellingSave(organizationId, shaped, next);

        // Only onto the column as read: a save that landed in between matches no row, and the next go reads it again.
        const write = supabase
            .from('organizations')
            .update({ features: next })
            .eq('id', organizationId);
        // The column is NOT NULL: a stored jsonb null rides in the filter as 'null' like any other value.
        const { data: wrote, error } = await write.filter('features', 'eq', JSON.stringify(stored)).select('id');
        handleSupabaseError({ error, message: 'Failed to update org features' });
        if (((wrote ?? []) as unknown[]).length > 0) merged = next;
    }
    if (merged === null) {
        log.warn('module switches: a save lost every compare-and-set to saves at the same time', { organizationId });
        throw new Error(FEATURES_MOVED_WORDS);
    }

    invalidateFeatureCache(organizationId);
    // Broadcast so other tabs/users see the toggle flip in realtime. Payload is a
    // bare signal — the client handler re-fetches 'main' and never reads it — so we
    // don't ship the org's feature map over a (name-scoped) broadcast channel.
    broadcastToOrg(organizationId, 'features_update', { flagsUpdated: true });

    // Alliances on or off moves the org into or out of other orgs' Directory, and decides whether the open web
    // needs its card listed; the /orgs snapshot drops at once and our Alliances screens re-read.
    const alliancesWas = moduleOn(before as Record<string, { enabled?: boolean } | undefined>, 'alliances');
    const alliancesNow = moduleOn(merged as Record<string, { enabled?: boolean } | undefined>, 'alliances');
    if (alliancesWas !== alliancesNow) {
        invalidatePublicOrgs();
        broadcastToOrg(organizationId, 'alliance_update', { kind: 'profile' });
    }

    // Operations off takes every operation's net, at once (the host's own, and an ally's on its operations). v16 Events EA:
    // and the cached public page drops, so its events leave the door at once.
    if (shaped.operations && !moduleOn(merged as Record<string, { enabled?: boolean } | undefined>, 'operations')) {
        signalOrgCheck(organizationId, 'module_off');
        invalidatePublicPage(organizationId);
    }

    // v16 Events EA, patch day: Logistics off, or its last store off, withdraws the org's open patch offer (system:switched_off),
    // on every save touching them that leaves no store on (patchDayReaches), so a later save finishes one that failed. Never
    // fails the save (patchOffersSwitchedOff logs).
    if ((shaped.logistics || PATCH_DAY_STORES.some((key) => shaped[key] !== undefined))
        && !patchDayReaches(merged as Record<string, { enabled?: boolean } | undefined>)) {
        await patchOffersSwitchedOff(organizationId);
    }

    // Marketplace off withdraws every open offer the org is on either side of; org selling off (or read off, Finances being
    // off) withdraws the open offers the org itself is a side of, both ways, in fixed words, their owed rows closed. After
    // the write, on every save touching either module that leaves it off, so a later save finishes a withdrawal that failed
    // half-way. Live contracts are never touched; it never fails the save.
    if (shaped.marketplace || shaped.finances) {
        const blob = merged as Record<string, { enabled?: boolean } | undefined>;
        const what = !moduleOn(blob, 'marketplace') ? 'marketplace' : !switchOn(blob, 'marketplace', 'org_selling') ? 'org_selling' : null;
        if (what) {
            try {
                await withdrawOffersOnSwitchOff(organizationId, what, actorUserId);
            } catch (err) {
                log.error('marketplace switch-off: open offers not withdrawn', { organizationId, what, err });
            }
        }
    }

    // Finances OFF closes the treasury's owed work. Their resolvers are finance:* actions, which
    // 403 while the module is off, so left open they would be badge items nobody can clear. After
    // the write, so a failed save never closes work that is still live; on EVERY save that leaves
    // it off, so saving again finishes a close that failed half-way. The pending rows themselves
    // stay on the desk for when the module is switched back on.
    if (shaped.finances?.enabled === false) {
        try {
            await closeFinanceWork(organizationId);
        } catch (err) {
            log.error('finances switch-off: open review items not cleared', { organizationId, err });
            throw new Error('Finances was switched off, but its open review items could not be cleared.', { cause: err });
        }
    }
    return merged;
}

/** A new org's starting switches could not be written (the claim logs it and goes on). */
const FEATURES_SEED_FAILED_WORDS = 'The starting module switches could not be written.';

/**
 * A new org's starting switches (the claim's seed, 17f), written as a compare-and-set onto the column's default `{}` with no read
 * first, so a failed read can never skip them. No row matched: switches were saved already, and nothing is written. Whether it
 * wrote. A failed write throws in our words and logs the code only.
 */
export async function seedFreshOrgFeatures(seed: Record<string, unknown>, organizationId: string): Promise<boolean> {
    if (!organizationId) throw new Error('seedFreshOrgFeatures: organizationId is required');
    const shaped = assertFeaturesPatch(seed, organizationId);
    if (Object.keys(shaped).length === 0) return false;
    const { data, error } = await supabase.from('organizations')
        .update({ features: shaped })
        .eq('id', organizationId)
        .filter('features', 'eq', '{}')
        .select('id');
    if (error) {
        log.error('module switches: a new org\'s starting switches could not be written', { organizationId, code: error.code });
        throw new Error(FEATURES_SEED_FAILED_WORDS);
    }
    if (((data ?? []) as unknown[]).length === 0) return false;
    invalidateFeatureCache(organizationId);
    return true;
}

const sellingRefusal = (organizationId: string, code: 'SELLING_NEEDS_FINANCES' | 'SELLING_NEEDS_ACCOUNT', accountId: number | null) =>
    new RenderableDenial(MARKETPLACE_WORDS[code].words, {
        auditEvent: 'marketplace.write.refused', outcome: 'refused', clientCode: code, httpStatus: MARKETPLACE_WORDS[code].status,
        fields: { organizationId, accountId },
    });

/** The default account for org sales: an account of THIS org and active. */
async function assertSellingAccount(organizationId: string, accountId: number): Promise<void> {
    const { data, error } = await supabase.from('treasury_accounts')
        .select('id, is_active')
        .eq('id', accountId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to validate the account' });
    const account = data as { id: number; is_active: boolean | null } | null;
    if (!account) {
        throw new SecurityDenial('Treasury account does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, accountId },
        });
    }
    if (account.is_active === false) throw sellingRefusal(organizationId, 'SELLING_NEEDS_ACCOUNT', accountId);
}

/**
 * A save that names Marketplace's default account checks it in the org and active; a save that touches org selling or
 * the account and leaves the org selling needs Finances on and a default account. Judged on the merged row, so turning
 * Finances and org selling on in one save passes. A save that turns Finances off is never refused for it: org selling
 * then reads off (lib/modules.ts switchOn) and its flag is kept.
 */
async function assertOrgSellingSave(organizationId: string, shaped: Record<string, FeaturePatchValue>, merged: Record<string, unknown>): Promise<void> {
    const patch = shaped.marketplace;
    if (!patch || (patch.org_selling === undefined && patch.default_account_id === undefined)) return;
    const row = (merged.marketplace ?? {}) as { org_selling?: unknown; default_account_id?: unknown };
    const accountId = typeof row.default_account_id === 'number' ? row.default_account_id : null;
    if (typeof patch.default_account_id === 'number') await assertSellingAccount(organizationId, patch.default_account_id);
    if (row.org_selling !== true) return;
    if (!moduleOn(merged as Record<string, { enabled?: boolean } | undefined>, 'finances')) throw sellingRefusal(organizationId, 'SELLING_NEEDS_FINANCES', accountId);
    if (accountId === null) throw sellingRefusal(organizationId, 'SELLING_NEEDS_ACCOUNT', null);
    if (typeof patch.default_account_id !== 'number') await assertSellingAccount(organizationId, accountId);
}

/** One-level-deep merge: top-level objects merge their children; everything else replaces. */
function deepMergeFeatures(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = { ...base };
    for (const [k, v] of Object.entries(patch)) {
        if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object') {
            out[k] = { ...out[k], ...v };
        } else {
            out[k] = v;
        }
    }
    return out;
}

// ── Account facts (server settings `org:account_facts`) ────────────────────────────
// The per-org facts the portal overview shows that the client's direct `organizations`
// read must NOT grow to carry. Every field is a COUNT or a BOOLEAN derived here on the
// server — never a settings value, never a credential, never a member row. Mirror of the
// client contract.

export interface OrgFacts {
    orgId: string;
    /** Users on the org's system Client role (not deleted). Clients are never billed. */
    clientCount: number;
    /** Keys of `organizations.features` whose `enabled` is true — the optional modules. */
    modules: string[];
    /** `settings.discordConfig` carries a non-empty clientId AND botToken. Presence only. */
    discordConfigured: boolean;
    /** `settings.publicPageConfig.enabled === true`. */
    publicPageEnabled: boolean;
    /** No unclaimed `admin_setup_code` row remains — someone holds Admin inside the org. */
    adminClaimed: boolean;
    /**
     * `organizations.billing_interval` (reconciler-written); null for free, never-subscribed
     * and tier_override orgs — the same rule org:get_billing_summary applies, so the two
     * reads never disagree about a Managed org.
     */
    billingInterval: 'month' | 'year' | null;
    /** `organizations.current_period_end` (ISO), the renewal date; same provenance. */
    currentPeriodEnd: string | null;
    /** Org-level suspension by the platform; the OWNER may see when and why. */
    suspendedAt: string | null;
    suspensionReason: string | null;
}
