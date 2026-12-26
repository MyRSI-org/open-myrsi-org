// The features cache's key and its entry, in one place for both of its writers: getOrgFeatures and hasFeature (lib/db/common.ts),
// which read the `features` column themselves, and the org-by-slug lookup (lib/context.ts), which carries the column beside its
// own and seeds the entry. Imports the cache alone, so the lookup needs nothing else of the db layer.

import { cache, TTL } from '../cache.js';
import type { OrgFeatures } from './common.js';

/** The features cache's key for an org (invalidateFeatureCache drops it). */
export const orgFeaturesKey = (organizationId: string): string => `org_features:${organizationId}`;

/** The entry held for an org's `features` column, as every writer of the cache holds it (a null column is no switch set). */
export function orgFeaturesOf(column: unknown): OrgFeatures {
    return (column || {}) as OrgFeatures;
}

/** Taken before a read that carries an org's `features` column and learns the org from its answer (seedOrgFeatures). */
export function orgFeaturesSeedMark(): number {
    return cache.mark();
}

/**
 * The org-by-slug lookup reads the org's `features` column beside its own, so a cold request reads the row once: held exactly as
 * getOrgFeatures holds its own read (orgFeaturesOf, TTL.SYSTEM_ROLES), only when nothing is held, and never when a switch's
 * invalidate (invalidateFeatureCache) came after `mark` (a read begun before a write puts nothing back).
 */
export function seedOrgFeatures(organizationId: string, column: unknown, mark: number): void {
    if (!organizationId) return;
    const key = orgFeaturesKey(organizationId);
    if (cache.get<OrgFeatures>(key)) return;
    cache.setIfUnchangedSince(key, orgFeaturesOf(column), TTL.SYSTEM_ROLES, mark);
}
