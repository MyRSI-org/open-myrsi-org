/**
 * The ONE builder of a Marketplace deep link (a notice's link, a row that opens a record elsewhere).
 *
 * Server-safe and pure: no React, no DOM, and nothing from lib/addressable.ts (the client's address module pulls the whole
 * console registry with it). It writes EXACTLY the address lib/addressable.ts reads (`parseMarketplaceAddress` /
 * `writeMarketplaceAddress`): `?view=marketplace&page=<page>` for a page, a record by its own param and no page
 * (`listing=<uuid>`, `contract=<uuid>`). tests/marketplaceAddress.test.tsx round-trips every one through the parser and holds
 * the bytes equal to the writer's. Every Marketplace notice links through them (lib/db/marketplace/notices.ts
 * marketplaceNoticeLink; tests/marketplaceNoticeLinks.test.ts).
 */

export const MARKETPLACE_VIEW_LINK = 'marketplace';

/** The five pages (lib/addressable.ts MARKETPLACE_PAGES). */
export type MarketplaceLinkPage = 'listings' | 'contracts' | 'record' | 'org' | 'reports';
const PAGES: ReadonlySet<string> = new Set<MarketplaceLinkPage>(['listings', 'contracts', 'record', 'org', 'reports']);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidOf = (id: unknown): string | null => (typeof id === 'string' && UUID_RE.test(id) ? id.toLowerCase() : null);

/** A page of the Marketplace; anything else is the bare view (the viewer's landing). */
export function marketplacePageLink(page: MarketplaceLinkPage): string {
    return PAGES.has(page) ? `?view=marketplace&page=${page}` : MARKETPLACE_VIEW_LINK;
}

/** A listing, on Listings. */
export function marketplaceListingLink(id: string): string {
    const rid = uuidOf(id);
    return rid === null ? MARKETPLACE_VIEW_LINK : `?view=marketplace&listing=${rid}`;
}

/** A contract, on My contracts. */
export function marketplaceContractLink(id: string): string {
    const rid = uuidOf(id);
    return rid === null ? MARKETPLACE_VIEW_LINK : `?view=marketplace&contract=${rid}`;
}
