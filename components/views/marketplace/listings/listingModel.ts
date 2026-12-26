import { SHELF_SCOPES } from '../../../../lib/marketplace';
import type { ListingBuildTerms, ListingView, TraderFace } from '../../../../lib/marketplaceReads';
import type { ListingKind, ListingType, ListingVisibility, PriceType } from '../../../../types';

/** What the listing page's edit (ListingEditSection) opens with: the owner's own member listing. */
export interface ListingFormRow {
    id: string;
    kind: ListingKind;
    listingType: ListingType;
    categoryId: number | null;
    title: string;
    description: string | null;
    quantity: number | null;
    priceUec: number | null;
    priceType: PriceType;
    location: string | null;
    /** Null: the read did not say (the org's own listing alone); its reach is then not offered. */
    visibility: ListingVisibility | null;
    warehouseStockId: number | null;
    considerations: Array<{ componentType: 'item' | 'commodity'; label: string; quantity: number; notes: string | null }>;
    /** When it comes off sale by itself (null: no end date); the edit's Ends sets a new one (an expired listing goes back on sale). */
    expiresAt: string | null;
    /** The org's own listing, edited through `update_org_listing`: no stock link or part-trade here, a catalogue place. */
    org: boolean;
    placeId: number | null;
    /** The org's own build to order alone: its terms, edited beside it (null: no build). */
    build: ListingBuildTerms | null;
}

const VISIBILITIES: readonly string[] = ['internal', 'allied', 'platform'];

/**
 * The owner's Edit, from the listing read alone (`get_listing` is retired): the read's own fields, and the two the form
 * needs that only the owner's block carries (its visibility, and a v15 stock link the form offers to keep or drop, so an
 * edit never drops one it was not shown). Null when the read sent no owner block (not the viewer's own member listing).
 */
export function editRowOf(l: ListingView): ListingFormRow | null {
    const own = l.ownerEdit;
    if (!own || l.seller.kind !== 'member' || !VISIBILITIES.includes(own.visibility)) return null;
    return {
        id: l.id,
        kind: l.kind as ListingKind,
        listingType: l.listingType as ListingType,
        categoryId: l.categoryId,
        title: l.title,
        description: l.description,
        quantity: l.quantity,
        priceUec: l.priceUec,
        priceType: l.priceType as PriceType,
        location: l.location,
        visibility: own.visibility as ListingVisibility,
        warehouseStockId: own.warehouseStockId ?? null,
        considerations: l.considerations.map((c) => ({
            componentType: c.componentType === 'commodity' ? 'commodity' : 'item', label: c.label, quantity: c.quantity, notes: c.notes,
        })),
        expiresAt: l.expiresAt,
        org: false,
        placeId: l.placeId,
        build: null,
    };
}

/** Our own org's listing (any state; another org's never reaches this page as ours). */
export const isOwnOrgListing = (l: Pick<ListingView, 'seller' | 'scope'>): boolean => l.scope === 'own' && l.seller.kind === 'org' && l.seller.own;

/**
 * The org's own listing as the org edit opens it, from the listing read alone; its title, words, category, place,
 * quantity, price and price type, who can see it, when it ends, and a build's terms. Null for any other listing.
 */
export function orgEditRowOf(l: ListingView): ListingFormRow | null {
    if (!isOwnOrgListing(l)) return null;
    const visibility = l.ownerEdit?.visibility;
    return {
        id: l.id,
        kind: l.kind as ListingKind,
        listingType: l.listingType as ListingType,
        categoryId: l.categoryId,
        title: l.title,
        description: l.description,
        quantity: l.quantity,
        priceUec: l.priceUec,
        priceType: l.priceType as PriceType,
        location: l.location,
        visibility: visibility !== undefined && VISIBILITIES.includes(visibility) ? visibility as ListingVisibility : null,
        warehouseStockId: null,
        considerations: [],
        expiresAt: l.expiresAt,
        org: true,
        placeId: l.placeId,
        build: l.build,
    };
}

/** The read's answer checked before it is drawn; anything else is a read that failed. */
export function landListing(raw: unknown): ListingView | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const ok = typeof r.id === 'string' && typeof r.title === 'string' && (SHELF_SCOPES as readonly unknown[]).includes(r.scope)
        && typeof r.status === 'string' && typeof r.kind === 'string' && typeof r.listingType === 'string' && typeof r.backed === 'string'
        && !!r.seller && typeof r.seller === 'object' && Array.isArray(r.considerations);
    return ok ? raw as ListingView : null;
}

/**
 * A listing (Marketplace 1c, "a listing that says what backs it"), the pure parts. The one thing a buyer cannot
 * otherwise tell is whether the seller has the goods, so what backs a listing is drawn two ways that never look alike:
 * a record (org stock, the armoury: the ok green panel with the badge and its figures) or somebody's word (a plain grey
 * panel saying the quantity is what they typed). What is ON HAND and HELD is our own org's only: the read sends it for
 * our own listing to a member who may read the line, and this model draws it only on our own listing whatever arrives
 * (`scope === 'own'`); everyone else reads the net free figure (`free`), null drawn as "Not counted".
 */

export type Backing =
    /** Org stock or the armoury. `line` is our own org's on hand, held and bay; null: the net free figure only. */
    | { kind: 'record'; source: 'stock' | 'armoury'; free: number | null; line: { onHand: number; held: number; free: number; bay: string | null } | null }
    /** Built to order by the org (1e): its terms. */
    | { kind: 'build'; leadTimeDays: number | null; buildCapacity: number | null; buyerSuppliesNote: string | null }
    /** Goods on somebody's word: the quantity they typed (null when none). */
    | { kind: 'word'; wanted: boolean; quantity: number | null; left: number | null }
    /** A service, on the seller's word. */
    | { kind: 'service'; wanted: boolean };

const isWanted = (t: string): boolean => t === 'buy' || t === 'request';

export function backingOf(l: ListingView): Backing {
    if (l.backed === 'stock' || l.backed === 'armoury') {
        const line = l.scope === 'own' && l.stock !== null
            ? { onHand: l.stock.onHand, held: l.stock.held, free: Math.max(0, l.stock.onHand - l.stock.held), bay: l.stock.bay?.name ?? null }
            : null;
        return { kind: 'record', source: l.backed, free: l.free, line };
    }
    if (l.backed === 'build') {
        return { kind: 'build', leadTimeDays: l.build?.leadTimeDays ?? null, buildCapacity: l.build?.buildCapacity ?? null, buyerSuppliesNote: l.build?.buyerSuppliesNote ?? null };
    }
    if (l.backed === 'service' || l.kind === 'service') return { kind: 'service', wanted: isWanted(l.listingType) };
    return { kind: 'word', wanted: isWanted(l.listingType), quantity: l.quantity, left: l.free };
}

/** The share of a line's on hand that is free (solid) and held (hatched), each clamped, for the bar. */
export function lineShares(line: { onHand: number; held: number }): { free: number; held: number } {
    if (line.onHand <= 0) return { free: 0, held: 0 };
    const held = Math.min(1, Math.max(0, line.held / line.onHand));
    return { free: 1 - held, held };
}

/** Is this our own member's listing (the viewer's own, as a member)? */
export const isMine = (seller: TraderFace, scope: string, viewerId: number | null): boolean =>
    scope === 'own' && seller.kind === 'member' && viewerId !== null && seller.memberId === viewerId;

export interface ListingActs {
    /** Make an offer and Ask a question (both the offer form). */
    offer: boolean;
    report: boolean;
    /** The owner's own member listing: edit it and delete it, each with `marketplace:list`; the org's own: edit it. */
    edit: boolean;
    remove: boolean;
    /** Take it off sale (on sale now) and Put it back on sale (closed, expired or paused): the owner's, or the org's. */
    takeOff: boolean;
    putBack: boolean;
    /** Which writer the edit and the sale acts send: `update_listing` (the owner's) or `update_org_listing` (the org's). */
    via: 'member' | 'org' | null;
}

/** A listing off sale that its owner (or the org) may put back on sale; the server re-checks every gate. */
export const REOPENABLE: readonly string[] = ['closed', 'expired', 'paused'];

export interface ListingViewer {
    id: number | null;
    mayContract: boolean;
    mayList: boolean;
    /** `marketplace:sell_as_org` on the viewer's role, never the system Client role (by id). */
    mayActForOrg?: boolean;
    /** The org trades as itself now (`org_selling`, Finances included): only then is an org listing put back on sale. */
    orgSelling?: boolean;
}

/**
 * What the viewer may do here, each hidden never greyed: an offer needs `marketplace:contract` and a listing on sale that is
 * not their own; Report anyone who can see it but its owner; the owner edits, deletes, takes off sale and puts back on sale
 * their own member listing, each only with `marketplace:list` (`update_listing` and `delete_listing` are both mapped to it).
 * The org's own listing is edited and taken off sale by a member who may act for the org, even while the org is not trading
 * as itself; it goes back on sale only while it is. Nobody deletes an org listing here. A listing a moderator took down goes
 * back on sale by neither writer, so Put back is never offered on it.
 */
export function listingActs(l: ListingView, viewer: ListingViewer): ListingActs {
    const mine = isMine(l.seller, l.scope, viewer.id);
    const owner = mine && viewer.mayList;
    const org = !mine && isOwnOrgListing(l) && viewer.mayActForOrg === true;
    const reopenable = REOPENABLE.includes(l.status) && !l.takenDown;
    return {
        offer: !mine && viewer.mayContract && l.status === 'active',
        report: !mine,
        edit: owner || org,
        remove: owner,
        takeOff: (owner || org) && l.status === 'active',
        putBack: (owner && reopenable) || (org && reopenable && viewer.orgSelling === true),
        via: owner ? 'member' : org ? 'org' : null,
    };
}

/** The status word of a listing not on sale (our own listing in any state); null while it is active. */
export const STATUS_WORDS: Readonly<Record<string, string>> = Object.freeze({
    draft: 'Draft', paused: 'Paused', closed: 'Closed', expired: 'Expired',
});
export const statusWord = (status: string): string | null => (status === 'active' ? null : STATUS_WORDS[status] ?? 'Not on sale');

/**
 * A new end date on an expired listing puts it back on sale, through the server's own Put back on sale checks
 * (`expiredListingRelistsOn`); the screen says so under Ends only where this viewer is offered Put back on sale (hidden, never
 * greyed, for anyone else).
 */
export function endsHintOf(status: string, putBack: boolean): string | null {
    return status === 'expired' && putBack ? 'A new end date puts it back on sale.' : null;
}
