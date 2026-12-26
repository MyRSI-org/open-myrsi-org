import type { BackedKind } from '../../../../lib/marketplace';

/**
 * The Marketplace kit parts' pure rules (Marketplace 1o): what each backed kind means and how it is drawn, and what the
 * rating dial may draw. No React, so each rule is tested on its own (tests/kitMarketplace.test.tsx).
 */

/** What stands behind a listing, a stage or a leg: lib/marketplace.ts BACKED_KINDS, and the two delivery words. */
export type BackedBadgeKind = BackedKind | 'tracked' | 'trust';
/** A record (green), a build (the accent), or somebody's word (plain grey). */
export type BackedTone = 'record' | 'build' | 'word';

export const BACKED_BADGE: Readonly<Record<BackedBadgeKind, { readonly word: string; readonly said: string; readonly icon: string | null; readonly tone: BackedTone }>> = Object.freeze({
    stock: { word: 'Stock', said: 'Backed by org stock', icon: 'fa-warehouse', tone: 'record' },
    armoury: { word: 'Armoury', said: 'Backed by the armoury', icon: 'fa-boxes-stacked', tone: 'record' },
    build: { word: 'Build', said: 'Built to order by the org', icon: 'fa-hammer', tone: 'build' },
    service: { word: 'Service', said: 'A service, on the seller\'s word', icon: null, tone: 'word' },
    word: { word: 'His word', said: 'On the seller\'s word, linked to no record', icon: null, tone: 'word' },
    tracked: { word: 'Tracked', said: 'Tracked in the app', icon: null, tone: 'record' },
    trust: { word: 'On trust', said: 'On trust: handed over in game, nothing in the app moves', icon: null, tone: 'word' },
});

/** The count's words: "1 rated contract", "31 rated contracts". */
export const ratedContractsWords = (n: number): string => `${n.toLocaleString('en-GB')} rated ${n === 1 ? 'contract' : 'contracts'}`;

export type RatingDialState =
    | { readonly kind: 'rated'; readonly mean: number; readonly count: number }
    | { readonly kind: 'none' }
    | { readonly kind: 'unknown' };

/** What the dial may draw: the mean and count, none rated, or not counted. A mean is never drawn without its count. */
export function ratingDialState(mean: unknown, count: unknown): RatingDialState {
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return { kind: 'unknown' };
    if (count === 0) return { kind: 'none' };
    if (typeof mean !== 'number' || !Number.isFinite(mean) || mean < 1 || mean > 5) return { kind: 'unknown' };
    return { kind: 'rated', mean: Math.round(mean * 10) / 10, count };
}
