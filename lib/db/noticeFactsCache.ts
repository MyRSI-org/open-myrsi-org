// =============================================================================
// One org's platform-notice facts, as lib/db/tenantNotices.ts readNoticeOrgFacts caches them
// =============================================================================
// A component notice (Discord, voice, the catalogue) reaches an org only when the org uses that part, judged
// from three settings paths and the module switches and cached 60 s per org. The org's own writes that change
// one of those facts drop the cache BEFORE their broadcast sends the org's tabs to re-read `main`: the module
// switches (lib/db/common.ts invalidateFeatureCache) and every settings write (lib/db/system.ts
// broadcastSettingsUpdate). Otherwise that `main` would be judged on the old facts, and since the heartbeat's
// notices stamp carries no facts, nothing would ask again.
//
// Each drop is also counted per org, so a facts read that was already in flight when the write landed keeps
// what it read to itself instead of putting the old facts back into the cache after the drop (the generation
// rule tenantNotices.ts's two global reads follow).
//
// Its own module, importing nothing but the cache: the writers reach it without importing the notices reader,
// and a test that stands in for lib/db/common.ts does not have to stand in for this too.

import { cache } from '../cache.js';

/** The cache key of one org's notice facts. */
export const noticeOrgFactsCacheKey = (organizationId: string): string => `platform_notices:facts:${organizationId}`;

/** How many times this process has dropped each org's facts (an org never dropped is absent: 0). */
const drops = new Map<string, number>();

/** One org's drop count: a facts read notes it before it reads and caches its answer only if it has not moved. */
export const noticeOrgFactsDrops = (organizationId: string): number => drops.get(organizationId) ?? 0;

/** Drop one org's notice facts: the next notice read judges a component notice on what the org has now. */
export function invalidateNoticeOrgFacts(organizationId: string | undefined): void {
    if (!organizationId) return;
    drops.set(organizationId, noticeOrgFactsDrops(organizationId) + 1);
    cache.invalidate(noticeOrgFactsCacheKey(organizationId));
}
