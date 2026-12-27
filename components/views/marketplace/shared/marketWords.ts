import type { TraderFace, TraderRecordSummary } from '../../../../lib/marketplaceReads';
import { guestLabelText } from '../../../../lib/guestLabel';

/**
 * The Marketplace screens' words, pure (no React), so each rule is tested on its own. British spelling, sentence
 * case, no em dash. A figure the read could not give is said in words, never 0; aUEC is whole numbers, tabular, the
 * unit price over the total (1o: "Unit price and total, together").
 */

/** What a listing does, as the shelf says it (1b: Selling, Wanted). A service is offered or asked for. */
export const LISTING_TYPE_WORDS: Readonly<Record<string, string>> = Object.freeze({
    sell: 'Selling', buy: 'Wanted', offer: 'Service offered', request: 'Service wanted',
});
export const listingTypeWord = (t: string): string => LISTING_TYPE_WORDS[t] ?? 'Listed';

export const KIND_WORDS: Readonly<Record<string, string>> = Object.freeze({ item: 'Goods', service: 'Service' });
export const kindWord = (k: string): string => KIND_WORDS[k] ?? 'Listing';

/** The listing's glyph: goods or a service. */
export const listingGlyph = (kind: string): string => (kind === 'service' ? 'fa-handshake' : 'fa-box-open');

/** Whole aUEC, grouped the British way ("42,240"). */
export const uec = (n: number): string => Math.round(n).toLocaleString('en-GB');

/** A count, grouped ("1,200"). */
export const count = (n: number): string => n.toLocaleString('en-GB');

export interface PriceWords {
    /** The line in the price's own figure ("88 each", "65,000", "Negotiable"). */
    unit: string;
    /** The line under it ("42,240 total", "For the lot"), or null where none is said. */
    under: string | null;
}

/**
 * The price as a row and a listing say it: the unit price over the total (1b). Per unit: "88 each" over "42,240 total"
 * (no total said while the quantity is not stated); fixed: the figure over "For the lot"; hourly: "120 an hour";
 * negotiable: "Negotiable" (with a guide figure under it when one is given). No price at all: "No price set".
 */
export function priceWords(priceUec: number | null, priceType: string, totalUec: number | null): PriceWords {
    if (priceType === 'negotiable') return { unit: 'Negotiable', under: priceUec !== null && priceUec > 0 ? `Guide ${uec(priceUec)}` : null };
    if (priceUec === null) return { unit: 'No price set', under: null };
    if (priceType === 'per_unit') return { unit: `${uec(priceUec)} each`, under: totalUec !== null ? `${uec(totalUec)} total` : null };
    if (priceType === 'hourly') return { unit: `${uec(priceUec)} per hour`, under: null };
    return { unit: uec(priceUec), under: 'Total' };
}

/**
 * The price on one line, for the compact row: the unit price in its column, the whole in its own ("88 each", "42,240"; a lot
 * is its figure in both). `total` is null where the listing names no whole: an hourly or negotiable price, no price, or a
 * price each while the quantity is not stated. A guide figure is said as a guide, never as the total.
 */
export function compactPriceWords(priceUec: number | null, priceType: string, totalUec: number | null): { price: string; total: string | null } {
    const { unit, under } = priceWords(priceUec, priceType, totalUec);
    if (priceType === 'negotiable') return { price: unit, total: under };
    if (priceUec === null || priceType === 'hourly') return { price: unit, total: null };
    if (priceType === 'per_unit') return { price: unit, total: totalUec !== null ? uec(totalUec) : null };
    return { price: unit, total: uec(priceUec) };
}

/** A quantity in a row: the figure, or why there is none. */
export const quantityWords = (quantity: number | null, kind: string): string =>
    (quantity !== null ? count(quantity) : kind === 'service' ? 'Not counted' : 'Not set');

/** A span in its largest whole unit: "12m", "5h", "2d". Never negative. */
export function spanWords(ms: number): string {
    const m = Math.max(0, Math.floor(ms / 60_000));
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    if (h < 48) return `${h}h`;
    return `${Math.floor(h / 24)}d`;
}

/** "Listed 2d ago". */
export const listedWords = (createdAt: string, now: number): string => {
    const t = Date.parse(createdAt);
    return Number.isNaN(t) ? 'Listed' : `Listed ${spanWords(now - t)} ago`;
};

/** "Expires in 5d", "Expired", or "No expiry". */
export function expiryWords(expiresAt: string | null, now: number): string {
    if (expiresAt === null) return 'No expiry';
    const t = Date.parse(expiresAt);
    if (Number.isNaN(t)) return 'No expiry';
    return t <= now ? 'Expired' : `Expires in ${spanWords(t - now)}`;
}

/** A trader face as one line of text (the screen draws a member through MemberChip; this is the words around it). */
export function faceText(face: TraderFace, ownOrgName: string): string {
    switch (face.kind) {
        case 'member': return 'Member';
        case 'org': return face.own ? ownOrgName : face.name;
        case 'guest': return guestLabelText(face.label);
        case 'gone': return face.name ?? 'Former org';
        default: return 'Unknown';
    }
}

/**
 * The record summary's facts (1c: delivered, typical reply; 1i: cancelled), each a figure over its label. A figure with
 * nothing behind it says so ("None yet"), never 0% or a made-up time. The share is floored, so 199 of 200 is never 100%.
 */
export function deliveredWords(rec: TraderRecordSummary): string {
    const { delivered, accepted } = rec.delivered;
    if (accepted === 0) return 'None';
    return `${Math.floor((delivered / accepted) * 100)}%`;
}

/** "Delivered, 30 of 31". */
export function deliveredDetail(rec: TraderRecordSummary): string {
    const { delivered, accepted } = rec.delivered;
    return accepted === 0 ? 'Delivered' : `Delivered, ${count(delivered)} of ${count(accepted)}`;
}

export function replyWords(rec: TraderRecordSummary): string {
    if (rec.reply.medianSeconds === null || rec.reply.count === 0) return 'None';
    return spanWords(rec.reply.medianSeconds * 1000);
}

/** Cancellations are a count, never a penalty. */
export const cancelledWords = (rec: TraderRecordSummary): string => count(rec.cancelled);

/** Why a report was filed: the server's seven reasons, as the reporter picks one and reads it back. */
export const REPORT_REASONS: readonly { value: string; label: string }[] = Object.freeze([
    { value: 'scam', label: 'Scam or fraud' },
    { value: 'misleading', label: 'Misleading or wrong' },
    { value: 'spam', label: 'Spam or duplicate' },
    { value: 'offensive', label: 'Offensive' },
    { value: 'price_manipulation', label: 'Price manipulation' },
    { value: 'rmt_violation', label: 'Real-money trading' },
    { value: 'other', label: 'Other' },
]);
export const reportReasonWord = (v: string): string => REPORT_REASONS.find((r) => r.value === v)?.label ?? 'Other';
