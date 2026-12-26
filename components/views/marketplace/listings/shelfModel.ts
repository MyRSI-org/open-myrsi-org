import { LISTING_BACKED, SHELF_PAGE_MAX, SHELF_QUERY_MAX, SHELF_SCOPES, type ListingBacked } from '../../../../lib/marketplace';
import type { ShelfCounts, ShelfCursor, ShelfPage, ShelfRow, ShelfSellerFilter, ShelfSort } from '../../../../lib/marketplaceReads';
import type { ListMeta, MarketplaceCategory } from '../../../../types';
import { LISTING_TYPE_WORDS } from '../shared/marketWords';

/**
 * Listings, the pure parts: what the bar asks `marketplace:shelf`, the quick row and the type facet with their counts, and
 * the total the Pager may say. A count is drawn only where the read vouches for it: the shelf counts each chip over every
 * filter BUT the seller and type chips, so the seller row is counted while no type is set, the type menu while no seller
 * is, and the Pager says a total only while at most one of the two is set (never a figure for a list it did not count).
 */

export type SellerChoice = 'all' | ShelfSellerFilter;
export const SELLER_CHOICES: readonly SellerChoice[] = ['all', 'org', 'members'];
export const SELLER_WORDS: Readonly<Record<SellerChoice, string>> = Object.freeze({
    all: 'All', org: 'From the org', members: 'Members', allied: 'Allied', platform: 'Platform',
});

export const LISTING_TYPES = ['sell', 'buy', 'offer', 'request'] as const;
export type ListingTypeChoice = typeof LISTING_TYPES[number];
export const isListingType = (v: unknown): v is ListingTypeChoice => typeof v === 'string' && (LISTING_TYPES as readonly string[]).includes(v);
export const isBacked = (v: unknown): v is ListingBacked => typeof v === 'string' && (LISTING_BACKED as readonly string[]).includes(v);
export const BACKED_FACET_WORDS: Readonly<Record<ListingBacked, string>> = Object.freeze({ stock: 'Org stock', armoury: 'The armoury', build: 'Built to order' });

export interface ShelfFilter {
    q: string;
    seller: SellerChoice;
    type: ListingTypeChoice | null;
    categoryId: number | null;
    backed: ListingBacked | null;
    /** Only the listings that name part-trade goods (offered while the org takes part-trade). */
    barter: boolean;
    /** A view of the same rows, not a filter: Clear all leaves it. */
    sort: ShelfSort;
}
export const NO_SHELF_FILTER: ShelfFilter = Object.freeze({ q: '', seller: 'all', type: null, categoryId: null, backed: null, barter: false, sort: 'newest' }) as ShelfFilter;

export const isShelfFiltered = (f: ShelfFilter): boolean =>
    f.q.trim() !== '' || f.seller !== 'all' || f.type !== null || f.categoryId !== null || f.backed !== null || f.barter;

/** The filter as the org lets it be asked: Accepts barter stands only while the org takes part-trade (the facet is hidden then). */
export const shelfFilterFor = (f: ShelfFilter, barterOn: boolean): ShelfFilter => (f.barter && !barterOn ? { ...f, barter: false } : f);

export const SHELF_SORT_OPTIONS = [{ value: 'newest', label: 'Newest' }, { value: 'ending', label: 'Ending soon' }] as const;
export const SHELF_SORT_ORDER_WORDS: Readonly<Record<ShelfSort, string>> = Object.freeze({ newest: 'Newest first', ending: 'Ending soonest first' });

/**
 * The Category facet: every live category, each top one followed by those under it. A top one reads its whole subtree (045),
 * so it can be picked; one under it says whose it is. The order is the read's (sort order, then name).
 */
export function shelfCategoryOptions(categories: readonly MarketplaceCategory[]): { value: number; label: string }[] {
    const live = categories.filter((c) => c.active !== false);
    const byId = new Map(live.map((c) => [c.id, c] as const));
    const top = live.filter((c) => c.parentId === null || !byId.has(c.parentId));
    return top.flatMap((t) => [
        { value: t.id, label: t.name },
        ...live.filter((c) => c.parentId === t.id).map((c) => ({ value: c.id, label: `${t.name} · ${c.name}` })),
    ]);
}

/** The page sizes the reader may pick: the server's page is at most SHELF_PAGE_MAX. */
export const SHELF_SIZES: readonly number[] = Object.freeze([25, SHELF_PAGE_MAX]);

/** Why a typed search cannot be sent (the server refuses past its bound, never cuts it). */
export const shelfSearchProblem = (q: string): string | null =>
    (q.trim().length > SHELF_QUERY_MAX ? `Search for at most ${SHELF_QUERY_MAX} characters.` : null);

/** The payload `marketplace:shelf` takes, names only for what is set. */
export function shelfPayload(f: ShelfFilter, size: number, after: ShelfCursor | null): Record<string, unknown> {
    const p: Record<string, unknown> = { limit: Math.min(Math.max(size, 1), SHELF_PAGE_MAX) };
    const q = f.q.trim();
    if (q) p.q = q;
    if (f.seller !== 'all') p.seller = f.seller;
    if (f.type) p.type = f.type;
    if (f.categoryId !== null) p.categoryId = f.categoryId;
    if (f.backed) p.backed = f.backed;
    if (f.barter) p.barter = true;
    if (f.sort !== 'newest') p.sort = f.sort;
    if (after) p.after = after;
    return p;
}

/** The seller quick row. */
export function sellerOptions(counts: ShelfCounts | null, f: ShelfFilter): { key: SellerChoice; label: string; count: number | null }[] {
    const counted = counts !== null && f.type === null;
    const n = (c: SellerChoice): number | null => {
        if (!counted || counts === null) return null;
        if (c === 'all') return counts.total;
        return counts[c];
    };
    return SELLER_CHOICES.map((c) => ({ key: c, label: SELLER_WORDS[c], count: n(c) }));
}

/** The type facet's options, each counted while no seller is chosen. */
export function typeOptions(counts: ShelfCounts | null, f: ShelfFilter): { value: ListingTypeChoice; label: string; count?: number }[] {
    const counted = counts !== null && f.seller === 'all';
    return LISTING_TYPES.map((t) => (counted && counts ? { value: t, label: LISTING_TYPE_WORDS[t], count: counts[t] } : { value: t, label: LISTING_TYPE_WORDS[t] }));
}

/** How many listings the filters leave, where the read counted exactly that; else null (the Pager says no total). */
export function shelfTotal(counts: ShelfCounts | null, f: ShelfFilter): number | null {
    if (counts === null) return null;
    if (f.seller !== 'all' && f.type !== null) return null;
    if (f.type !== null) return counts[f.type];
    if (f.seller !== 'all') return counts[f.seller];
    return counts.total;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const COUNT_KEYS: readonly (keyof ShelfCounts)[] = ['total', 'own', 'org', 'members', 'allied', 'platform', 'sell', 'buy', 'offer', 'request'];

/** The shelf's answer, checked before it is drawn; anything else is a read that failed (null), never a guessed page. */
export function landShelfPage(raw: unknown): ShelfPage | null {
    if (!isObj(raw) || !Array.isArray(raw.rows) || !isObj(raw.counts) || !isObj(raw.meta)) return null;
    const counts = raw.counts;
    if (!COUNT_KEYS.every((k) => typeof counts[k] === 'number' && Number.isSafeInteger(counts[k] as number) && (counts[k] as number) >= 0)) return null;
    const rows = raw.rows as unknown[];
    const rowOk = (r: unknown): r is ShelfRow => isObj(r) && typeof r.id === 'string' && typeof r.title === 'string'
        && (SHELF_SCOPES as readonly unknown[]).includes(r.scope) && isObj(r.seller) && typeof r.kind === 'string'
        && typeof r.listingType === 'string' && typeof r.priceType === 'string' && typeof r.backed === 'string' && typeof r.createdAt === 'string';
    if (!rows.every(rowOk)) return null;
    const next = raw.next;
    const cursorOk = (c: unknown): boolean => isObj(c) && typeof c.id === 'string'
        && (typeof c.createdAt === 'string' || typeof c.expiresAt === 'string' || c.expiresAt === null);
    if (next !== null && !cursorOk(next)) return null;
    return { rows: rows as ShelfRow[], next: (next ?? null) as ShelfCursor | null, counts: counts as unknown as ShelfCounts, meta: raw.meta as unknown as ListMeta };
}
