// The record) and 045-proof (a category's subtree, barter, the tag and commodity search, the keyset following the sort); these
// mirror its predicates line for line so the TS reader around them is tested against the same rules.
//   - marketplace_shelf_rows: active, not hidden, not taken down, not expired; own by p_org; allied when the listing org
//     is in p_partners and its visibility allied or platform; platform when p_platform and visibility platform; every
//     foreign row only while its org has Marketplace on, Trade beyond on for a platform row, org selling on AND Finances
//     on for an org listing (038, proved by a separate proof: 038-proof), is not suspended and is not locked by p_caps (a
//     tier p_caps does not name, or an unknown member count, reads as locked);
//   - marketplace_shelf_page: newest first, keyset (created_at, id), or soonest to end first, keyset (expires_at, id), undated
//     last (045); 1 to 50, rows shaped as 036 builds them;
//   - marketplace_shelf_counts: total, by scope and by listing type, over the same rows;
//   - marketplace_trader_record: one member's or one org's contracts and ratings, never both.
import type { MarketplaceFakeDb, Row } from './marketplaceFakeDb';

const FILTER_KEYS = ['kind', 'type', 'category', 'place', 'scope', 'backed', 'by_org', 'q', 'barter', 'sort'];
const err = (code: string, message: string) => ({ data: null, error: { code, message } });
const on = (features: unknown, ...path: string[]): boolean => {
    let v: unknown = features;
    for (const k of path) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined;
    return v === true;
};

interface ShelfRowOut { id: string; scope: string; created_at: string; expires_at: string | null }

/** 045: a category and every category under it, a loop in the tree walked once. */
function categoryTree(db: MarketplaceFakeDb, root: unknown): Set<unknown> {
    const seen = new Set<unknown>([root]);
    for (let grew = true; grew;) {
        grew = false;
        for (const c of db.tables.marketplace_categories ?? []) {
            if (seen.has(c.parent_id) && !seen.has(c.id)) { seen.add(c.id); grew = true; }
        }
    }
    return seen;
}

/** 045's search: title, description, a tag, and the platform's name of the commodity the linked stock line holds. Never the org's own catalogue name, on any row: that is free text behind warehouse:view, and the SQL holds no viewer's permissions. */
function searchHits(db: MarketplaceFakeDb, l: Row, q: string): boolean {
    const has = (v: unknown) => String(v ?? '').toLowerCase().includes(q);
    if (has(l.title) || has(l.description)) return true;
    if (Array.isArray(l.tags) && l.tags.some(has)) return true;
    if (l.warehouse_stock_id == null) return false;
    const stock = (db.tables.warehouse_stock ?? []).find((s) => s.id === l.warehouse_stock_id && s.organization_id === l.organization_id);
    const line = stock && (db.tables.warehouse_catalog ?? []).find((w) => w.id === stock.catalog_id && w.organization_id === stock.organization_id);
    if (!line) return false;
    const commodity = (db.tables.warehouse_platform_commodities ?? []).find((p) => p.id === line.platform_commodity_id);
    return has(commodity?.name);
}

function shelfRows(db: MarketplaceFakeDb, args: Row): ShelfRowOut[] | { error: { code: string; message: string } } {
    const org = args.p_org as string | null;
    const partners = (args.p_partners as string[] | null) ?? [];
    const platform = args.p_platform as boolean | null;
    const caps = args.p_caps as Record<string, number | null> | null;
    const filters = (args.p_filters as Record<string, unknown> | null) ?? {};
    if (!org || platform === null || platform === undefined || !caps) return { error: { code: '22004', message: 'marketplace_shelf: an argument is missing' } };
    for (const k of Object.keys(filters)) if (!FILTER_KEYS.includes(k)) return { error: { code: '22023', message: `marketplace_shelf: unknown filter ${k}` } };
    const now = Date.now();
    const q = typeof filters.q === 'string' && filters.q.trim() ? filters.q.trim().toLowerCase() : null;
    if (filters.sort !== undefined && filters.sort !== 'newest' && filters.sort !== 'ending') return { error: { code: '22023', message: 'marketplace_shelf: a filter is out of range' } };
    const tree = filters.category !== undefined ? categoryTree(db, filters.category) : null;
    const out: ShelfRowOut[] = [];
    for (const l of db.tables.marketplace_listings ?? []) {
        if (l.status !== 'active' || l.review_hidden_at || l.moderation_closed_at) continue;
        if (l.expires_at && Date.parse(String(l.expires_at)) <= now) continue;
        if (filters.kind !== undefined && l.kind !== filters.kind) continue;
        if (filters.type !== undefined && l.listing_type !== filters.type) continue;
        if (tree && !tree.has(l.category_id)) continue;
        if (filters.place !== undefined && l.platform_location_id !== filters.place) continue;
        if (filters.by_org !== undefined && l.by_org !== filters.by_org) continue;
        if (filters.backed === 'stock' && l.warehouse_stock_id == null) continue;
        if (filters.backed === 'armoury' && l.qm_inventory_id == null) continue;
        if (filters.backed === 'build' && l.blueprint_id == null) continue;
        if (filters.barter !== undefined && filters.barter !== (db.tables.marketplace_listing_considerations ?? []).some((b) => b.listing_id === l.id)) continue;
        if (q && !searchHits(db, l, q)) continue;
        const scope = l.organization_id === org ? 'own'
            : partners.includes(String(l.organization_id)) && (l.visibility === 'allied' || l.visibility === 'platform') ? 'allied'
                : platform && l.visibility === 'platform' ? 'platform' : null;
        if (!scope) continue;
        if (filters.scope !== undefined && scope !== filters.scope) continue;
        if (scope !== 'own') {
            const o = (db.tables.organizations ?? []).find((x) => x.id === l.organization_id);
            if (!o) continue;
            if (!on(o.features, 'marketplace', 'enabled')) continue;
            if (scope === 'platform' && !on(o.features, 'marketplace', 'cross_org_visible')) continue;
            if (l.by_org && !(on(o.features, 'marketplace', 'org_selling') && on(o.features, 'finances', 'enabled'))) continue;
            if (o.suspended_at) continue;
            const tier = String(o.pricing_tier ?? 'free');
            if (!(tier in caps)) continue;
            const cap = caps[tier];
            if (cap !== null) {
                if (o.member_count === null || o.member_count === undefined) continue;
                const inGrace = !!o.over_cap_grace_until && Date.parse(String(o.over_cap_grace_until)) > now;
                if (!(Number(o.member_count) <= cap || inGrace)) continue;
            }
        }
        out.push({ id: String(l.id), scope, created_at: String(l.created_at), expires_at: l.expires_at ? String(l.expires_at) : null });
    }
    if (filters.sort === 'ending') {
        return out.sort((a, b) => (a.expires_at === b.expires_at ? (a.id < b.id ? 1 : -1) : a.expires_at === null ? 1 : b.expires_at === null ? -1 : a.expires_at < b.expires_at ? -1 : 1));
    }
    return out.sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? 1 : -1) : a.created_at < b.created_at ? 1 : -1));
}

export function installShelfFunctions(db: MarketplaceFakeDb): void {
    db.rpcHandlers.marketplace_shelf_page = (args) => {
        const rows = shelfRows(db, args);
        if (!Array.isArray(rows)) return { data: null, error: rows.error };
        const limit = Math.min(Math.max(Number(args.p_limit ?? 50), 1), 50);
        const ending = (args.p_filters as Row | null)?.sort === 'ending';
        const after = args.p_after as { created_at?: string; expires_at?: string | null; id: string } | null;
        if (after && (ending ? !('expires_at' in after) : after.created_at == null)) return err('22023', 'marketplace_shelf_page: after names its sort\'s time and an id');
        const beyond = (r: ShelfRowOut): boolean => {
            if (!after) return true;
            if (!ending) return r.created_at < String(after.created_at) || (r.created_at === after.created_at && r.id < after.id);
            if (after.expires_at == null) return r.expires_at === null && r.id < after.id;
            return r.expires_at === null || r.expires_at > after.expires_at || (r.expires_at === after.expires_at && r.id < after.id);
        };
        const after2 = rows.filter(beyond);
        const page = after2.slice(0, limit + 1);
        const shown = page.slice(0, limit).map((x) => {
            const l = (db.tables.marketplace_listings ?? []).find((r) => r.id === x.id) as Row;
            return {
                id: l.id, organization_id: l.organization_id, scope: x.scope, by_org: l.by_org, seller_id: l.seller_id ?? null,
                kind: l.kind, listing_type: l.listing_type, title: l.title, price_uec: l.price_uec ?? null, price_type: l.price_type,
                quantity: l.quantity ?? null, category_id: l.category_id ?? null, visibility: l.visibility,
                platform_location_id: l.platform_location_id ?? null, location: l.location ?? null, tags: l.tags ?? [],
                created_at: l.created_at, expires_at: l.expires_at ?? null,
                backed: l.warehouse_stock_id != null ? 'stock' : l.qm_inventory_id != null ? 'armoury' : l.blueprint_id != null ? 'build' : null,
            };
        });
        const last = shown[shown.length - 1];
        const next = page.length > limit && last ? (ending ? { expires_at: last.expires_at, id: last.id } : { created_at: last.created_at, id: last.id }) : null;
        return { data: { rows: shown, next }, error: null };
    };
    db.rpcHandlers.marketplace_shelf_counts = (args) => {
        const rows = shelfRows(db, args);
        if (!Array.isArray(rows)) return { data: null, error: rows.error };
        const type = (id: string) => (db.tables.marketplace_listings ?? []).find((r) => r.id === id)?.listing_type;
        return {
            data: {
                total: rows.length,
                own: rows.filter((r) => r.scope === 'own').length,
                allied: rows.filter((r) => r.scope === 'allied').length,
                platform: rows.filter((r) => r.scope === 'platform').length,
                sell: rows.filter((r) => type(r.id) === 'sell').length,
                buy: rows.filter((r) => type(r.id) === 'buy').length,
                offer: rows.filter((r) => type(r.id) === 'offer').length,
                request: rows.filter((r) => type(r.id) === 'request').length,
            },
            error: null,
        };
    };
    db.rpcHandlers.marketplace_trader_record = (args) => {
        const member = args.p_member as number | null;
        const org = args.p_org as string | null;
        if ((member === null || member === undefined) === (org === null || org === undefined)) return err('22023', 'marketplace_trader_record: one member or one org, never both');
        const mine = (db.tables.marketplace_contracts ?? []).filter((c) => member != null
            ? (!c.seller_is_org && c.seller_id === member) || (!c.buyer_is_org && c.buyer_id === member)
            : (c.seller_is_org && c.seller_org_id === org) || (c.buyer_is_org && c.buyer_org_id === org));
        const asSeller = (c: Row) => (member != null ? !c.seller_is_org && c.seller_id === member : c.seller_is_org && c.seller_org_id === org);
        const rated = (db.tables.marketplace_ratings ?? []).filter((g) => (member != null ? g.ratee_id === member : g.ratee_org_id === org)).map((g) => Number(g.stars));
        const mean = rated.length ? Math.round((rated.reduce((a, b) => a + b, 0) / rated.length) * 100) / 100 : null;
        // The reply (036: from the acts) is seeded on a contract as `reply_seconds` where the trader answered the offer.
        const replies = mine.filter((c) => c.reply_seconds != null && asSeller(c)).map((c) => Number(c.reply_seconds));
        const sorted = [...replies].sort((a, b) => a - b);
        const median = sorted.length ? (sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2) : null;
        return {
            data: {
                ratings: rated.length,
                mean_stars: mean,
                completed: mine.filter((c) => c.status === 'completed').length,
                accepted_as_seller: mine.filter((c) => asSeller(c) && c.accepted_at).length,
                delivered_as_seller: mine.filter((c) => asSeller(c) && c.accepted_at && c.delivered_at).length,
                cancelled: mine.filter((c) => c.status === 'cancelled').length,
                replies: replies.length,
                median_reply_seconds: median,
            },
            error: null,
        };
    };
}
