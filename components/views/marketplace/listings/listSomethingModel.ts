import type { MarketplaceCategory, MarketplaceConsiderationInput, QmInventoryItem, WarehouseStock } from '../../../../types';
import { BUILD_CAPACITY_MAX, BUILD_CAPACITY_MIN, BUILD_QUANTITY_MAX, BUYER_SUPPLIES_NOTE_MAX, LEAD_TIME_DAYS_MAX, LEAD_TIME_DAYS_MIN } from '../../../../lib/marketplace';

/**
 * List something (Marketplace 1d), the pure parts. Who is selling: Me, and the org only for a member who may sell for it
 * (`marketplace:sell_as_org`, never a Client by role id) while the org trades as itself. A member lists goods on their own
 * word or a service; the listing says which (the backed badge: His word, Service), and `create_listing` takes every key by
 * name. The org also lists from the warehouse, the armoury or something it builds, each only where its writer would take it
 * from this member (the store's own manage permission and the store switched on); the stock is picked with on hand, held
 * and free, a line with nothing free drawn Blocked with why; the account is the org's default unless the member may read
 * the treasury's accounts and picks another; the place is the catalogue's. Every source sells; goods and a service sell or
 * ask.
 */

export type SellerSide = 'me' | 'org';
export type WhatChoice = 'goods' | 'service' | 'stock' | 'armoury' | 'build';

export interface SellerGate {
    maySellAsOrg: boolean;
    /** The org trades as itself (lib/modules.ts switchOn: org selling, Finances included). */
    orgSelling: boolean;
    isClient: boolean;
}

/** Who may be named as the seller here. */
export function sellerChoices(gate: SellerGate): SellerSide[] {
    const org = gate.maySellAsOrg && gate.orgSelling && !gate.isClient;
    return org ? ['me', 'org'] : ['me'];
}

/** What each side may list: a member, goods on their word or a service; the org, its stock, the armoury, a build too. */
export function whatChoices(side: SellerSide): WhatChoice[] {
    return side === 'org' ? ['stock', 'armoury', 'build', 'service', 'goods'] : ['goods', 'service'];
}

/** What stands behind each source's writer for this member (lib/db/marketplace/orgListings.ts, sources.ts). */
export interface OrgSourceGate {
    /** warehouse:manage, with Warehouse on. */
    warehouse: boolean;
    /** qm:manage, with Quartermaster on. */
    armoury: boolean;
    /** blueprint:manage, with Blueprints on. */
    build: boolean;
}

/** The org's choices, each source only where its writer would take it; goods and a service always. */
export function orgWhatChoices(gate: OrgSourceGate): WhatChoice[] {
    return whatChoices('org').filter((w) => (w === 'stock' ? gate.warehouse : w === 'armoury' ? gate.armoury : w === 'build' ? gate.build : true));
}

/** A source sells from a record (the backed badge's record kinds); goods and a service are said in words. */
export const isSource = (w: WhatChoice): w is 'stock' | 'armoury' | 'build' => w === 'stock' || w === 'armoury' || w === 'build';
/** The badge the listing will wear for each choice. */
export const BACKED_OF: Readonly<Record<WhatChoice, 'stock' | 'armoury' | 'build' | 'service' | 'word'>> = Object.freeze({
    stock: 'stock', armoury: 'armoury', build: 'build', service: 'service', goods: 'word',
});
/** Goods-like for the category and the price kinds: everything but a service. */
export const goodsOrService = (w: WhatChoice): 'goods' | 'service' => (w === 'service' ? 'service' : 'goods');

export const WHAT_WORDS: Readonly<Record<WhatChoice, { title: string; icon: string }>> = Object.freeze({
    stock: { title: 'From the warehouse', icon: 'fa-warehouse' },
    armoury: { title: 'From the armoury', icon: 'fa-boxes-stacked' },
    build: { title: 'Something we build', icon: 'fa-hammer' },
    service: { title: 'A service', icon: 'fa-handshake' },
    goods: { title: 'Just describe it', icon: 'fa-pen' },
});

export const TITLE_MIN = 3;
export const TITLE_MAX = 150;
export const DESCRIPTION_MAX = 4000;
export const LOCATION_MAX = 120;

export type Direction = 'out' | 'in';
export const DIRECTION_WORDS: Readonly<Record<'goods' | 'service', Record<Direction, string>>> = Object.freeze({
    goods: { out: 'Selling', in: 'Wanted' },
    service: { out: 'Offering', in: 'Wanted' },
});
export const listingTypeOf = (what: 'goods' | 'service', dir: Direction): 'sell' | 'buy' | 'offer' | 'request' =>
    (what === 'goods' ? (dir === 'out' ? 'sell' : 'buy') : (dir === 'out' ? 'offer' : 'request'));

export type PriceChoice = 'fixed' | 'per_unit' | 'hourly' | 'negotiable';
export const PRICE_WORDS: Readonly<Record<PriceChoice, string>> = Object.freeze({
    per_unit: 'Each', fixed: 'For the lot', hourly: 'An hour', negotiable: 'Negotiable',
});
/** The price kinds that make sense for what is listed: goods are priced each or for the lot, a service by the hour too. */
export const priceChoices = (what: 'goods' | 'service'): PriceChoice[] => (what === 'goods' ? ['per_unit', 'fixed', 'negotiable'] : ['fixed', 'hourly', 'negotiable']);

export type Reach = 'internal' | 'allied' | 'platform';
export const EXPIRY_DAYS = [7, 14, 30] as const;
export type ExpiryChoice = 'never' | `${typeof EXPIRY_DAYS[number]}`;
export const expiryWords = (c: ExpiryChoice): string => (c === 'never' ? 'No end date' : `In ${c} days`);
export const expiresAtOf = (c: ExpiryChoice, now: number): string | null => (c === 'never' ? null : new Date(now + Number(c) * 86_400_000).toISOString());
/** Every Ends choice, in the order drawn. */
export const EXPIRY_CHOICES: readonly ExpiryChoice[] = ['never', ...EXPIRY_DAYS.map((d) => `${d}` as ExpiryChoice)];

/** The categories a member may file this under: a child category for this kind of listing (v15's rule). */
export const categoriesFor = (all: readonly MarketplaceCategory[], what: 'goods' | 'service'): MarketplaceCategory[] =>
    all.filter((c) => c.parentId !== null && c.active !== false && (c.listingKind === 'both' || c.listingKind === (what === 'goods' ? 'item' : 'service')));

export interface MemberListingDraft {
    what: 'goods' | 'service';
    direction: Direction;
    title: string;
    categoryId: number | null;
    description: string;
    quantity: number;
    price: string;
    priceType: PriceChoice;
    location: string;
    reach: Reach;
    expiry: ExpiryChoice;
    legs: MarketplaceConsiderationInput[];
}

/** Why it cannot be published yet; null when it can. */
export function draftProblem(d: MemberListingDraft): string | null {
    if (d.title.trim().length < TITLE_MIN) return `Give it a title of at least ${TITLE_MIN} characters.`;
    if (d.categoryId === null) return 'Choose a category.';
    if (d.what === 'goods' && (!Number.isSafeInteger(d.quantity) || d.quantity < 1)) return 'List at least one.';
    if (d.price.trim() !== '') {
        const n = Number(d.price);
        if (!Number.isSafeInteger(n) || n < 0) return 'A price is a whole number of aUEC.';
    } else if (d.priceType !== 'negotiable') return 'Name a price, or make it negotiable.';
    return null;
}

/** `create_listing`'s payload for a member listing, every key by name. Never a stock link. */
export function memberListingPayload(d: MemberListingDraft, barterOn: boolean, now: number): Record<string, unknown> {
    const p: Record<string, unknown> = {
        kind: d.what === 'goods' ? 'item' : 'service',
        listingType: listingTypeOf(d.what, d.direction),
        categoryId: d.categoryId,
        title: d.title.trim(),
        description: d.description.trim() || null,
        quantity: d.what === 'goods' ? d.quantity : null,
        priceUec: d.price.trim() === '' ? null : Number(d.price),
        priceType: d.priceType,
        location: d.location.trim() || null,
        tags: [],
        visibility: d.reach,
        expiresAt: expiresAtOf(d.expiry, now),
    };
    if (barterOn && d.legs.length > 0) p.considerations = d.legs;
    return p;
}

// ── The org's listing ─────────────────────────────────────────────────

/** How many stock or armoury lines the picker reads (the most recently moved first); a full read says it was cut. */
export const PICK_LINES_MAX = 200;

/** One line the org could sell from, as the picker draws it: on hand, held, free, and why it is blocked when nothing is. */
export interface PickLine {
    id: number;
    name: string;
    place: string | null;
    onHand: number;
    held: number;
    /** What may be listed from it now; never below 0. */
    free: number;
    /** Why nothing may be listed from it (naming the level where the level stops it), else null. */
    blocked: string | null;
}

const grouped = (n: number): string => n.toLocaleString('en-GB');

/** What the picker reads of a warehouse line (types.ts WarehouseStock) and of an armoury line (QmInventoryItem). */
type WarehouseLineIn = Pick<WarehouseStock, 'id' | 'quantityOnHand' | 'quantityReserved' | 'minLevel'> & { catalog?: { name: string } | null; location?: { name: string } | null };
type ArmouryLineIn = Pick<QmInventoryItem, 'id' | 'quantityOnHand' | 'quantityHeld' | 'customName'> & { catalog?: { name: string } | null; location?: { name: string } | null };

/**
 * A warehouse line as the server bounds it (lib/db/stockLevels.ts assertListableAboveLevel): on hand less what is held for
 * open requests and buyers, less the line's level. Nothing free is Blocked, naming the level when the level stops it.
 */
export function warehouseLineOf(s: WarehouseLineIn): PickLine {
    const onHand = Number(s.quantityOnHand ?? 0);
    const held = Number(s.quantityReserved ?? 0);
    const level = s.minLevel ?? null;
    const spare = onHand - held;
    const free = Math.max(0, spare - (level ?? 0));
    const blocked = free > 0 ? null : level !== null && level > 0 && spare > 0 ? `Below the org's own level of ${grouped(level)}` : 'Nothing free to list';
    return { id: s.id, name: s.catalog?.name ?? 'Unnamed stock', place: s.location?.name ?? null, onHand, held, free, blocked };
}

/**
 * An armoury line: on hand less what is sold and held for buyers (036 quantity_held). The item's kit level at its place is
 * the server's to apply at Publish (BELOW_LEVEL names the place and the most, in words).
 */
export function armouryLineOf(i: ArmouryLineIn): PickLine {
    const onHand = Number(i.quantityOnHand ?? 0);
    const held = Number(i.quantityHeld ?? 0);
    const free = Math.max(0, onHand - held);
    const blocked = free > 0 ? null : held > 0 ? `All ${grouped(held)} held for buyers` : 'Nothing on hand';
    return { id: i.id, name: i.catalog?.name ?? i.customName ?? 'Unnamed kit', place: i.location?.name ?? null, onHand, held, free, blocked };
}

export interface OrgListingDraft {
    what: WhatChoice;
    /** A source always sells; goods and a service sell or ask. */
    direction: Direction;
    title: string;
    categoryId: number | null;
    description: string;
    quantity: number;
    price: string;
    priceType: PriceChoice;
    /** A catalogue place (platform_locations), or none. */
    placeId: number | null;
    reach: Reach;
    expiry: ExpiryChoice;
    legs: MarketplaceConsiderationInput[];
    /** The picked stock or armoury line and what is free on it. */
    line: Pick<PickLine, 'id' | 'free'> | null;
    blueprintId: number | null;
    leadTimeDays: string;
    buildCapacity: string;
    suppliesNote: string;
    /** The account named; null is the org's default (the server's own fallback). */
    accountId: number | null;
}

const wholeIn = (raw: string, min: number, max: number): number | null => {
    const n = Number(raw);
    return raw.trim() !== '' && Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
};

/** Why the org's listing cannot be published yet; null when it can. Asked before anything is sent, as its writer asks. */
export function orgDraftProblem(d: OrgListingDraft): string | null {
    if (d.title.trim().length < TITLE_MIN) return `Give it a title of at least ${TITLE_MIN} characters.`;
    if (d.categoryId === null) return 'Choose a category.';
    if (d.what === 'stock' || d.what === 'armoury') {
        if (d.line === null) return 'Pick the stock.';
        if (!Number.isSafeInteger(d.quantity) || d.quantity < 1) return 'List at least one.';
        if (d.quantity > d.line.free) return `At most ${grouped(d.line.free)} can be listed from that line.`;
    } else if (d.what === 'build') {
        if (d.blueprintId === null) return 'Pick what we build.';
        if (!Number.isSafeInteger(d.quantity) || d.quantity < 1 || d.quantity > BUILD_QUANTITY_MAX) return `A build is 1 to ${grouped(BUILD_QUANTITY_MAX)}.`;
        if (wholeIn(d.leadTimeDays, LEAD_TIME_DAYS_MIN, LEAD_TIME_DAYS_MAX) === null) return `The lead time is ${LEAD_TIME_DAYS_MIN} to ${LEAD_TIME_DAYS_MAX} days.`;
        if (wholeIn(d.buildCapacity, BUILD_CAPACITY_MIN, BUILD_CAPACITY_MAX) === null) return `Open builds at a time is ${BUILD_CAPACITY_MIN} to ${BUILD_CAPACITY_MAX}.`;
        if (d.suppliesNote.trim().length > BUYER_SUPPLIES_NOTE_MAX) return `What the buyer supplies is at most ${BUYER_SUPPLIES_NOTE_MAX} characters.`;
    } else if (d.what === 'goods' && (!Number.isSafeInteger(d.quantity) || d.quantity < 1)) {
        return 'List at least one.';
    }
    if (d.price.trim() !== '') {
        const n = Number(d.price);
        if (!Number.isSafeInteger(n) || n < 0) return 'A price is a whole number of aUEC.';
    } else if (d.priceType !== 'negotiable') return 'Name a price, or make it negotiable.';
    return null;
}

/** `create_org_listing`'s payload, every key by name; one source at most, a build's terms only beside its blueprint. */
export function orgListingPayload(d: OrgListingDraft, barterOn: boolean, now: number): Record<string, unknown> {
    const service = d.what === 'service';
    const p: Record<string, unknown> = {
        kind: service ? 'service' : 'item',
        listingType: isSource(d.what) ? 'sell' : listingTypeOf(goodsOrService(d.what), d.direction),
        categoryId: d.categoryId,
        title: d.title.trim(),
        description: d.description.trim() || null,
        quantity: service ? null : d.quantity,
        priceUec: d.price.trim() === '' ? null : Number(d.price),
        priceType: d.priceType,
        tags: [],
        visibility: d.reach,
        expiresAt: expiresAtOf(d.expiry, now),
    };
    if (d.placeId !== null) p.placeId = d.placeId;
    if (d.accountId !== null) p.accountId = d.accountId;
    if (d.what === 'stock' && d.line) p.warehouseStockId = d.line.id;
    if (d.what === 'armoury' && d.line) p.qmInventoryId = d.line.id;
    if (d.what === 'build' && d.blueprintId !== null) {
        p.blueprintId = d.blueprintId;
        p.leadTimeDays = Number(d.leadTimeDays);
        p.buildCapacity = Number(d.buildCapacity);
        p.buyerSuppliesNote = d.suppliesNote.trim() || null;
    }
    if (barterOn && d.legs.length > 0) p.considerations = d.legs;
    return p;
}
