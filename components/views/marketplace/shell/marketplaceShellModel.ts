import type { MarketplacePage, MarketplaceRecord } from '../../../../lib/addressable';
import { marketplaceLanding, marketplacePageOfDef, type VisibleSection } from '../../../../lib/moduleNav';

/**
 * The Marketplace shell's pure parts: where an address puts the viewer and which pages and records have their v16 screen.
 * No React, so each rule is tested on its own.
 *
 * The vision rule: no v15 tab loses its place before its v16 page exists. My contracts mounts v15's contracts and the Trading record its
 * profile until theirs land (the legacy map read backwards).
 */

/** The pages whose v16 screen has landed: every page (Listings, My contracts, the Trading record). */
export const MARKETPLACE_PAGES_BUILT: ReadonlySet<MarketplacePage> = new Set<MarketplacePage>(['listings', 'contracts', 'record', 'org', 'reports']);

/**
 * A record whose own page has landed (a listing beside Listings, a contract beside My contracts; the review: another
 * trader's Trading record, through a listing or a contract). A record whose page has not opens its kind's page.
 */
export const MARKETPLACE_RECORDS_BUILT: ReadonlySet<MarketplaceRecord['kind']> = new Set<MarketplaceRecord['kind']>(['listing', 'contract', 'seller', 'counterparty']);
export const marketplaceRecordBuilt = (record: MarketplaceRecord | null): boolean => record !== null && MARKETPLACE_RECORDS_BUILT.has(record.kind);

export interface MarketplacePlace {
    readonly page: MarketplacePage;
    readonly section: VisibleSection;
}

/** Where the shell is: the page named when the viewer may open it, else their landing. Null when nothing is drawn. */
export function resolveMarketplacePlace(sections: readonly VisibleSection[], page: MarketplacePage | null): MarketplacePlace | null {
    const holds = (s: VisibleSection, p: MarketplacePage) => s.pages.some((d) => marketplacePageOfDef(d) === p);
    const named = page !== null ? sections.find((s) => holds(s, page)) : undefined;
    if (named && page !== null) return { page, section: named };
    const landing = marketplaceLanding(sections);
    const section = landing !== null ? sections.find((s) => holds(s, landing)) : undefined;
    return landing !== null && section ? { page: landing, section } : null;
}
