import type {
    ContractCursor, ContractRow, ListingCursor, MarketplaceBlock, OrgListingRow, OrgOffer, OrgTradesBand,
} from '../../../../lib/marketplaceReads';
import { ORG_TRADES_BANDS } from '../../../../lib/marketplaceReads';
import { count, spanWords } from '../shared/marketWords';
import { REOPENABLE } from '../listings/listingModel';

/**
 * Org trades, the pure parts. The org's own desk for a member who may act for it (`marketplace:org_trades`, sell_as_org,
 * never the Client role): three queues, each the server's exact count, each opening its band: the offers the org is a side
 * of, OLDEST first, each with how long it has waited, whom it waits on and what accepting it would claim; the contracts in
 * flight with the rail; the org's listings in every state. One band is read at a time (minimal hydration); each band pages
 * on its own keyset.
 */

export const ORG_TRADES_SIZES: readonly number[] = Object.freeze([25, 50]);

export const BAND_WORDS: Readonly<Record<OrgTradesBand, { title: string; noun: string; nounOne: string; order: string }>> = Object.freeze({
    offers: { title: 'Offers waiting', noun: 'offers', nounOne: 'offer', order: 'Oldest first' },
    in_flight: { title: 'Contracts in flight', noun: 'contracts', nounOne: 'contract', order: 'Newest first' },
    listings: { title: "The org's listings", noun: 'listings', nounOne: 'listing', order: 'Newest first' },
});

export type OrgTradesCounts = MarketplaceBlock<{ listings: number; offers: number; inFlight: number }>;

/** A band's exact count, or null where it could not be read (the queue says Unavailable, never 0). */
export function bandCount(counts: OrgTradesCounts, band: OrgTradesBand): number | null {
    if (counts.state !== 'ok') return null;
    return band === 'offers' ? counts.data.offers : band === 'in_flight' ? counts.data.inFlight : counts.data.listings;
}

/** `org_trades` asked for one band, a page at a time. */
export function orgTradesPayload(band: OrgTradesBand, size: number, after: ContractCursor | ListingCursor | null): Record<string, unknown> {
    const p: Record<string, unknown> = { band, limit: size };
    if (after) p.after = after;
    return p;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
const BAND_KEY: Readonly<Record<OrgTradesBand, 'offers' | 'inFlight' | 'listings'>> = Object.freeze({ offers: 'offers', in_flight: 'inFlight', listings: 'listings' });

export interface LandedBand<R, C> {
    rows: R[];
    next: C | null;
    counts: OrgTradesCounts;
}

/** The read's answer for the band asked, checked before it is drawn; anything else is a read that failed. */
export function landOrgTrades(raw: unknown, band: 'offers'): LandedBand<OrgOffer, ContractCursor> | null;
export function landOrgTrades(raw: unknown, band: 'in_flight'): LandedBand<ContractRow, ContractCursor> | null;
export function landOrgTrades(raw: unknown, band: 'listings'): LandedBand<OrgListingRow, ListingCursor> | null;
export function landOrgTrades(raw: unknown, band: OrgTradesBand): LandedBand<unknown, unknown> | null {
    if (!isObj(raw) || !(ORG_TRADES_BANDS as readonly string[]).includes(band)) return null;
    const counts = raw.counts;
    if (!isObj(counts) || (counts.state !== 'ok' && counts.state !== 'unavailable')) return null;
    const part = raw[BAND_KEY[band]];
    if (!isObj(part) || !Array.isArray(part.rows) || !isObj(part.meta)) return null;
    if (!part.rows.every((r) => isObj(r) && typeof r.id === 'string')) return null;
    return { rows: part.rows, next: (part.next ?? null) as unknown, counts: counts as unknown as OrgTradesCounts };
}

/** Whole days an offer has waited (the stain's measure); never negative. */
export function daysWaiting(proposedAt: string, now: number): number {
    const t = Date.parse(proposedAt);
    return Number.isNaN(t) ? 0 : Math.max(0, Math.floor((now - t) / 86_400_000));
}

/** "Waited 3d", in the module's span words; nothing said for a date that could not be read. */
export function waitedWords(proposedAt: string, now: number): string | null {
    const t = Date.parse(proposedAt);
    return Number.isNaN(t) ? null : `Waited ${spanWords(now - t)}`;
}

/** Whom an offer waits on: us (ours to answer) or them (ours, made to them); unrecorded is said as no side at all. */
export const WAITING_ON_WORDS: Readonly<Record<'us' | 'them', string>> = Object.freeze({ us: 'On us to answer', them: 'On them to answer' });
export const waitingOnWords = (o: Pick<OrgOffer, 'waitingOn'>): string | null => (o.waitingOn ? WAITING_ON_WORDS[o.waitingOn] : null);

/** What accepting an offer would claim on its listing: the quantity, or that it claims no counted stock. */
export function blocksWords(o: Pick<OrgOffer, 'blocks' | 'kind'>): string {
    if (o.blocks.quantity !== null) return `Claims ${count(o.blocks.quantity)} if accepted`;
    return o.kind === 'service' ? 'A service, no stock claimed' : 'No quantity named';
}

/** "Oldest waiting 3d" for the offers queue, from the oldest offer the read gave (oldest first); null when none was read. */
export function oldestWords(oldestProposedAt: string | null, now: number): string | null {
    if (oldestProposedAt === null) return null;
    const t = Date.parse(oldestProposedAt);
    return Number.isNaN(t) ? null : `Oldest waiting ${spanWords(now - t)}`;
}

/** What an org listing still offers: "120 of 480", or why there is no figure. */
export function remainingWords(l: Pick<OrgListingRow, 'quantity' | 'remaining' | 'kind'>): string {
    if (l.quantity === null) return l.kind === 'service' ? 'Not counted' : 'Not stated';
    return `${count(l.remaining ?? 0)} of ${count(l.quantity)}`;
}

export type StateTone = 'ok' | 'warn' | 'risk' | 'mute';

/** The sale acts a row of the org's listings offers; a listing a moderator took down offers neither. */
export function rowSaleActs(r: Pick<OrgListingRow, 'status' | 'takenDown'>, orgSelling: boolean): { takeOff: boolean; putBack: boolean } {
    if (r.takenDown) return { takeOff: false, putBack: false };
    return { takeOff: r.status === 'active', putBack: orgSelling && REOPENABLE.includes(r.status) };
}

/** Where an org listing stands: taken down and under review first (a moderator's), then its own status. */
export function listingStateOf(l: Pick<OrgListingRow, 'status' | 'hidden' | 'takenDown'>): { word: string; tone: StateTone } {
    if (l.takenDown) return { word: 'Taken down', tone: 'risk' };
    if (l.hidden) return { word: 'Under review', tone: 'warn' };
    switch (l.status) {
        case 'active': return { word: 'On sale', tone: 'ok' };
        case 'draft': return { word: 'Draft', tone: 'mute' };
        case 'paused': return { word: 'Paused', tone: 'warn' };
        case 'expired': return { word: 'Expired', tone: 'mute' };
        case 'closed': return { word: 'Closed', tone: 'mute' };
        default: return { word: 'Not on sale', tone: 'mute' };
    }
}
