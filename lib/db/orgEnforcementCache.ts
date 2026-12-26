// The enforcement verdict's cache, its pure lock rule and the verdict's shape, in one place for both of its writers:
// getOrgEnforcement (lib/db/organizations.ts), which reads the org row itself, and the org-by-slug lookup (lib/context.ts),
// which carries the verdict's columns beside its own and seeds the entry when it can judge it with no read. Imports the cache
// alone, so the lookup needs nothing else of the db layer (a test may replace lib/db/organizations.ts with a mock that names
// only what that test needs).

import { cache } from '../cache.js';
import type { OrgEnforcementRow } from './orgEnforcementCols.js';

export interface OrgEnforcement {
    suspended: boolean;
    suspendedAt: string | null;
    locked: boolean;
    /** The grace deadline the org ran past; null when locked with no grace window ever set, or when not locked. */
    lockedSince: string | null;
    memberCount: number;
    memberLimit: number | null;
    graceUntil: string | null;
}

export const ORG_ENFORCEMENT_TTL_MS = 15_000;
export const orgEnforcementCacheKey = (organizationId: string): string => `org_enforcement:${organizationId}`;
/** The tier's cap as getTierLimits and the enforcement's strict read hold it (lib/db/organizations.ts readTierCap). */
export const tierLimitsCacheKey = (tier: string): string => `tier_limits:${tier}`;

/** Drop the cached enforcement verdict for one org (member-count rewrites call this). It moves the key's generation, so a
 *  verdict judged from a row read before it (seedOrgEnforcement's mark) is never put back. */
export function invalidateOrgEnforcementCache(organizationId: string): void {
    if (!organizationId) return;
    cache.invalidate(orgEnforcementCacheKey(organizationId));
}

/**
 * PURE lock rule, exported so the test pins the rule itself and not just one
 * fixture's path through it. `nowMs` is injected for the same reason.
 */
export function evaluateOrgLock(
    input: { memberCount: number; memberLimit: number | null; graceUntil: string | null },
    nowMs: number,
): { locked: boolean; lockedSince: string | null } {
    const { memberCount, memberLimit, graceUntil } = input;
    if (memberLimit == null || memberCount <= memberLimit) return { locked: false, lockedSince: null };
    // An unparseable grace timestamp is treated as "no grace" — over cap with no
    // window is the locked state, so a malformed value cannot hold a lock open.
    const graceMs = graceUntil ? Date.parse(graceUntil) : NaN;
    const inGrace = Number.isFinite(graceMs) && graceMs > nowMs;
    if (inGrace) return { locked: false, lockedSince: null };
    return { locked: true, lockedSince: Number.isFinite(graceMs) ? graceUntil : null };
}

/** The verdict from the row, its member count and its tier's cap (the one shape both writers hold). */
export function enforcementVerdictOf(row: OrgEnforcementRow, memberCount: number, memberLimit: number | null, nowMs: number): OrgEnforcement {
    const graceUntil = row.over_cap_grace_until ?? null;
    const lock = evaluateOrgLock({ memberCount, memberLimit, graceUntil }, nowMs);
    return {
        suspended: row.suspended_at != null,
        suspendedAt: row.suspended_at ?? null,
        locked: lock.locked,
        lockedSince: lock.lockedSince,
        memberCount,
        memberLimit,
        graceUntil,
    };
}

/** Taken before a read that carries an org's enforcement columns and learns the org from its answer (seedOrgEnforcement). */
export function orgEnforcementSeedMark(): number {
    return cache.mark();
}

/**
 * The org-by-slug lookup reads the verdict's columns beside its own; when the verdict can be judged from them with NO read, it is
 * held exactly as getOrgEnforcement holds its own (ORG_ENFORCEMENT_TTL_MS), so the request's enforcement gate reads nothing more.
 * Only when nothing is held, only when the tier's cap is already cached (never a pricing_tiers read on the slug path, which
 * unauthenticated requests share) and the row carries its member count (never the live count), and never when an invalidate
 * (invalidateOrgEnforcementCache) came after `mark` (a row read before a write puts nothing back). Otherwise nothing is held and
 * getOrgEnforcement reads as it always did. True when it held the verdict.
 */
export function seedOrgEnforcement(organizationId: string, row: OrgEnforcementRow, mark: number, nowMs: number = Date.now()): boolean {
    if (!organizationId) return false;
    if (typeof row.member_count !== 'number') return false;
    const key = orgEnforcementCacheKey(organizationId);
    if (cache.get<OrgEnforcement>(key)) return false;
    const cap = cache.get<{ min: number; max: number | null }>(tierLimitsCacheKey(row.pricing_tier || 'free'));
    if (!cap) return false;
    return cache.setIfUnchangedSince(key, enforcementVerdictOf(row, row.member_count, cap.max, nowMs), ORG_ENFORCEMENT_TTL_MS, mark);
}
