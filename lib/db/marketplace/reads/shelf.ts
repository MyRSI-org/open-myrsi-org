// =============================================================================
// `marketplace:shelf`
// =============================================================================
// The viewer's org's own listings, the listings of every org whose allied-trade grant to it is in force, and platform
// listings while its own Trade beyond is on, in ONE query: 036's marketplace_shelf_page, whose every filter and search run
// in SQL, with the keyset (at most 50) there too. Every foreign row re-reads its LISTING org there: Marketplace on, Trade
// beyond on for a platform row, org selling on for an org listing, not suspended, and not locked by the tier caps handed
// over here from the one source (lib/db/ organizations.ts getTierCapsStrict; tests/marketplaceShelfLockParity.test.ts).
// Hidden, paused, closed and expired rows never come back. The quick-row counts are 036's marketplace_shelf_counts over
// the same rows: exact.
//
// The SQL row names a seller id and an org id; neither of another org's leaves here: a foreign member is the guest
// label, a foreign org its face (./traders.ts). A row never names a stock, armoury, blueprint or account id (036: what
// backs it is one word). Strict: every read throws on failure, never a confident empty; the meta (listMetaOf) is honest
// because no row is dropped after the SQL.

import { supabase, handleSupabaseError } from '../../common.js';
import { getTierCapsStrict } from '../../organizations.js';
import { partnersWithTerm } from '../../alliances/terms.js';
import { orgTradeState } from '../sides.js';
import { requireUuid } from '../../../pgrest.js';
import { listMetaOf } from '../../../listMeta.js';
import { backedKind, SHELF_PAGE_MAX, SHELF_SCOPES, LISTING_BACKED, type ListingBacked, type ShelfScope } from '../../../marketplace.js';
import type { ShelfCounts, ShelfCursor, ShelfPage, ShelfQuery, ShelfRow } from '../../../marketplaceReads.js';
import { facesFor, faceKey, type TraderRef } from './traders.js';

/** A listing names at most this many part-trade goods (lib/db/marketplace.ts MAX_CONSIDERATIONS), so a page's barter
 *  read is never cut: SHELF_PAGE_MAX of them at most. */
const CONSIDERATIONS_PER_LISTING = 10;

/** 036's shelf row, as marketplace_shelf_page builds it. */
interface ShelfSqlRow {
    id: string;
    organization_id: string;
    scope: ShelfScope;
    by_org: boolean;
    seller_id: number | null;
    kind: string;
    listing_type: string;
    title: string;
    price_uec: number | null;
    price_type: string;
    quantity: number | null;
    category_id: number | null;
    platform_location_id: number | null;
    location: string | null;
    tags: string[];
    created_at: string;
    expires_at: string | null;
    backed: ListingBacked | null;
}

const unreadable = (): Error => new Error('The shelf could not be read');
const isStr = (v: unknown): v is string => typeof v === 'string';
const isWholeOrNull = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isSafeInteger(v));
const isNumOrNull = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v));
const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';

/** One row, checked field by field. Anything else throws (the shelf is unreadable, never a row guessed at). */
function shelfRowOf(v: unknown): ShelfSqlRow {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw unreadable();
    const r = v as Record<string, unknown>;
    const tags = r.tags ?? [];
    const ok = isStr(r.id) && isStr(r.organization_id) && (SHELF_SCOPES as readonly unknown[]).includes(r.scope)
        && typeof r.by_org === 'boolean' && isWholeOrNull(r.seller_id ?? null) && isStr(r.kind) && isStr(r.listing_type)
        && isStr(r.title) && isNumOrNull(r.price_uec ?? null) && isStr(r.price_type) && isWholeOrNull(r.quantity ?? null)
        && isWholeOrNull(r.category_id ?? null) && isWholeOrNull(r.platform_location_id ?? null) && isStrOrNull(r.location ?? null)
        && Array.isArray(tags) && tags.every(isStr) && isStr(r.created_at) && isStrOrNull(r.expires_at ?? null)
        && (r.backed === null || r.backed === undefined || (LISTING_BACKED as readonly unknown[]).includes(r.backed));
    if (!ok) throw unreadable();
    return {
        id: r.id as string,
        organization_id: r.organization_id as string,
        scope: r.scope as ShelfScope,
        by_org: r.by_org as boolean,
        seller_id: (r.seller_id ?? null) as number | null,
        kind: r.kind as string,
        listing_type: r.listing_type as string,
        title: r.title as string,
        price_uec: (r.price_uec ?? null) as number | null,
        price_type: r.price_type as string,
        quantity: (r.quantity ?? null) as number | null,
        category_id: (r.category_id ?? null) as number | null,
        platform_location_id: (r.platform_location_id ?? null) as number | null,
        location: (r.location ?? null) as string | null,
        tags: tags as string[],
        created_at: r.created_at as string,
        expires_at: (r.expires_at ?? null) as string | null,
        backed: (r.backed ?? null) as ListingBacked | null,
    };
}

type SqlCounts = Omit<ShelfCounts, 'org' | 'members'>;

function sqlCountsOf(v: unknown): SqlCounts {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw unreadable();
    const r = v as Record<string, unknown>;
    const out = {} as Record<keyof SqlCounts, number>;
    for (const key of ['total', 'own', 'allied', 'platform', 'sell', 'buy', 'offer', 'request'] as const) {
        const n = r[key];
        if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw unreadable();
        out[key] = n;
    }
    return out;
}

/**
 * The quick rows' counts (1b: From the org and Members each counted): 036's counts over every filter but the chips, and
 * the org's own split out of `own` by a second count over the same rows narrowed to our org's org listings. The split is
 * exact or the shelf is unreadable (never a guessed 0).
 */
function countsOf(v: unknown, orgOnly: unknown): ShelfCounts {
    const all = sqlCountsOf(v);
    const org = sqlCountsOf(orgOnly).total;
    if (org > all.own) throw unreadable();
    return { ...all, org, members: all.own - org };
}

/** The next page's keyset, as the sort asked for it (045). */
function cursorOf(v: unknown, sort: ShelfQuery['sort']): ShelfCursor | null {
    if (v === null || v === undefined) return null;
    if (typeof v !== 'object' || Array.isArray(v)) throw unreadable();
    const r = v as Record<string, unknown>;
    if (!isStr(r.id)) throw unreadable();
    if (sort === 'ending') {
        if (!isStrOrNull(r.expires_at ?? null)) throw unreadable();
        return { expiresAt: (r.expires_at ?? null) as string | null, id: r.id };
    }
    if (!isStr(r.created_at)) throw unreadable();
    return { createdAt: r.created_at, id: r.id };
}

/** The keyset as 045's page reads it. */
function afterOf(after: ShelfCursor | undefined): Record<string, unknown> | null {
    if (!after) return null;
    return 'expiresAt' in after ? { expires_at: after.expiresAt, id: after.id } : { created_at: after.createdAt, id: after.id };
}

/** The listing's price times its quantity for a per-unit price, else its price. */
export function totalOf(priceUec: number | null, priceType: string, quantity: number | null): number | null {
    if (priceUec === null) return null;
    if (priceType === 'per_unit') return quantity === null ? null : priceUec * quantity;
    return priceUec;
}

/** 036's filters from the query (the seller chip is a scope, with the org-or-member split for our own). */
function filtersOf(query: ShelfQuery): Record<string, string | number | boolean> {
    const f: Record<string, string | number | boolean> = {};
    const q = query.q?.trim();
    if (q) f.q = q;
    if (query.kind) f.kind = query.kind;
    if (query.type) f.type = query.type;
    if (query.categoryId !== undefined) f.category = query.categoryId;
    if (query.placeId !== undefined) f.place = query.placeId;
    if (query.backed) f.backed = query.backed;
    if (query.barter !== undefined) f.barter = query.barter;
    if (query.sort === 'ending') f.sort = 'ending';
    if (query.seller === 'org') { f.scope = 'own'; f.by_org = true; }
    if (query.seller === 'members') { f.scope = 'own'; f.by_org = false; }
    if (query.seller === 'allied') f.scope = 'allied';
    if (query.seller === 'platform') f.scope = 'platform';
    return f;
}

/** The counts' filters: every filter but the chips they count (the seller and the type), so each chip says its own. A sort counts nothing. */
function countFiltersOf(filters: Record<string, string | number | boolean>): Record<string, string | number | boolean> {
    const { scope: _scope, by_org: _byOrg, type: _type, sort: _sort, ...rest } = filters;
    return rest;
}

/** Which of these listings name part-trade goods. Paged by the page itself (at most 50 ids, 10 goods each). */
async function barterOf(listingIds: string[]): Promise<Set<string>> {
    const out = new Set<string>();
    if (listingIds.length === 0) return out;
    const { data, error } = await supabase.from('marketplace_listing_considerations')
        .select('listing_id').in('listing_id', listingIds).limit(listingIds.length * CONSIDERATIONS_PER_LISTING);
    handleSupabaseError({ error, message: 'Failed to read the shelf' });
    for (const r of (data ?? []) as Array<{ listing_id: string }>) out.add(r.listing_id);
    return out;
}

/** `marketplace:shelf` for the viewer's org. Strict: any failed read throws. */
export async function readShelf(organizationId: string, query: ShelfQuery): Promise<ShelfPage> {
    if (!organizationId) throw new Error('readShelf: organizationId is required');
    const org = requireUuid(organizationId, 'organizationId');
    const limit = Math.min(Math.max(Math.trunc(query.limit ?? SHELF_PAGE_MAX), 1), SHELF_PAGE_MAX);
    const [viewer, partners, caps] = await Promise.all([
        orgTradeState(org, { strict: true }),
        partnersWithTerm(org, 'allied_trade', 'received'),
        getTierCapsStrict(),
    ]);
    const filters = filtersOf(query);
    const reach = { p_org: org, p_partners: partners, p_platform: viewer.tradeBeyond, p_caps: caps };
    const countFilters = countFiltersOf(filters);
    const [page, counted, orgCounted] = await Promise.all([
        supabase.rpc('marketplace_shelf_page', {
            ...reach,
            p_filters: filters,
            p_after: afterOf(query.after),
            p_limit: limit,
        }),
        supabase.rpc('marketplace_shelf_counts', { ...reach, p_filters: countFilters }),
        supabase.rpc('marketplace_shelf_counts', { ...reach, p_filters: { ...countFilters, scope: 'own', by_org: true } }),
    ]);
    handleSupabaseError({ error: page.error, message: 'Failed to read the shelf' });
    handleSupabaseError({ error: counted.error, message: 'Failed to read the shelf' });
    handleSupabaseError({ error: orgCounted.error, message: 'Failed to read the shelf' });
    const body = page.data as { rows?: unknown; next?: unknown } | null;
    if (!body || !Array.isArray(body.rows)) throw unreadable();
    const sqlRows = body.rows.map(shelfRowOf);
    const counts = countsOf(counted.data, orgCounted.data);

    const refs: TraderRef[] = sqlRows.map((r) => ({ orgId: r.organization_id, memberId: r.by_org ? null : r.seller_id, isOrg: r.by_org }));
    const [faces, barter] = await Promise.all([facesFor(org, refs), barterOf(sqlRows.map((r) => r.id))]);
    const rows: ShelfRow[] = sqlRows.map((r, i) => {
        const seller = faces.get(faceKey(refs[i]));
        if (!seller) throw unreadable();
        return {
            id: r.id,
            scope: r.scope,
            title: r.title,
            kind: r.kind,
            listingType: r.listing_type,
            seller,
            quantity: r.quantity,
            priceUec: r.price_uec,
            priceType: r.price_type,
            totalUec: totalOf(r.price_uec, r.price_type, r.quantity),
            categoryId: r.category_id,
            placeId: r.platform_location_id,
            location: r.location,
            tags: r.tags,
            backed: r.backed ?? backedKind({ kind: r.kind }),
            barter: barter.has(r.id),
            expiresAt: r.expires_at,
            createdAt: r.created_at,
        };
    });
    // Soonest to end is no recency order: its meta names no oldest row (lib/listMeta.ts).
    return { rows, next: cursorOf(body.next, query.sort), counts, meta: listMetaOf(rows, limit, query.sort === 'ending' ? undefined : (row) => row.createdAt) };
}

// ── The listings a search finds ─────────────────────────────

/** What a listing search matches, for the contract and searchMatrix: 036's own `q`, the title and the description. */
export const LISTING_SEARCH_COLUMNS: readonly string[] = Object.freeze(['title', 'description']);

export interface SearchedListing extends ShelfSqlRow { description: string | null }

/** Throws with the code alone: a message can quote the filter, and with it the term. */
const codeOnly = (error: unknown, what: string): Error => {
    const e = new Error(`could not read ${what}`) as Error & { code?: string };
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === 'string' && /^[0-9A-Z]{2,8}$/.test(code) && code.length <= 8) e.code = code;
    return e;
};

/** With each row its description (the listing's own column), so the caller can hold every word on what the row shows. */
export async function searchOwnShelf(organizationId: string, word: string, limit: number): Promise<SearchedListing[]> {
    const org = requireUuid(organizationId, 'organizationId');
    const page = await supabase.rpc('marketplace_shelf_page', {
        p_org: org, p_partners: [], p_platform: false, p_caps: {},
        p_filters: { scope: 'own', q: word }, p_after: null, p_limit: Math.min(Math.max(Math.trunc(limit) || 1, 1), SHELF_PAGE_MAX),
    });
    if (page.error) throw codeOnly(page.error, 'the listings searched');
    const body = page.data as { rows?: unknown } | null;
    if (!body || !Array.isArray(body.rows)) throw unreadable();
    const rows = body.rows.map(shelfRowOf).filter((r) => r.scope === 'own' && r.organization_id === org);
    if (rows.length === 0) return [];
    const described = await supabase.from('marketplace_listings').select('id, description').eq('organization_id', org)
        .in('id', rows.map((r) => r.id)).limit(rows.length);
    if (described.error || !Array.isArray(described.data)) throw codeOnly(described.error, 'the listings searched');
    const text = new Map((described.data as Array<{ id: string; description: string | null }>).map((d) => [d.id, d.description ?? null]));
    return rows.map((r) => ({ ...r, description: text.get(r.id) ?? null }));
}

/** These listings, as the shelf reads them at scope own, for the recents' re-check: a live listing of ours, or absent. */
export async function readOwnListingsById(organizationId: string, ids: readonly string[]): Promise<Array<{ id: string; title: string; kind: string; listing_type: string }>> {
    const org = requireUuid(organizationId, 'organizationId');
    const wanted = ids.filter((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id));
    if (wanted.length === 0) return [];
    const { data, error } = await supabase.from('marketplace_listings').select('id, title, kind, listing_type, expires_at')
        .eq('organization_id', org).in('id', wanted).eq('status', 'active').is('review_hidden_at', null).is('moderation_closed_at', null)
        .limit(wanted.length);
    if (error || !Array.isArray(data)) throw codeOnly(error, 'the listings checked');
    const now = new Date().toISOString();
    return (data as Array<{ id: string; title: string; kind: string; listing_type: string; expires_at: string | null }>)
        .filter((r) => r.expires_at === null || r.expires_at > now);
}
