import React from 'react';
import type { ShelfRow } from '../../../../lib/marketplaceReads';
import { BackedBadge, type Column } from '../../../shared/ui';
import { TraderMark } from '../shared/marketParts';
import { compactPriceWords, expiryWords, listingTypeWord, quantityWords } from '../shared/marketWords';

/**
 * Listings, Compact: one line a listing, for a reader going down many. What the detailed row stacks under the title and the
 * price has its own column here (the type, the total), and nothing the row says about trust is dropped: the seller and what
 * backs it stand at every width. The type rides after the title until its column is drawn (lg); quantity, total and where
 * step aside below xl, as the detailed row's do. On a phone the pair is the title with its type, over the price, the seller
 * and what backs it. While the list reads ending soon,
 * when it ends takes Where's place (on a phone it follows the type). The category is left to the listing's own page.
 */
/** The type beside a title, where the row has little room: Backed by says Service already. */
const shortTypeWord = (t: string): string => (t === 'offer' ? 'Offered' : t === 'request' ? 'Wanted' : listingTypeWord(t));

export function compactColumns({ ownOrgName, ending }: { ownOrgName: string; ending: boolean }): Column<ShelfRow>[] {
    const quiet = (words: string) => <span className="text-note text-dim">{words}</span>;
    return [
        {
            key: 'what', header: 'Listing', width: 'minmax(0,1.6fr)', phone: true, inRegion: false,
            render: (r) => (
                <span className="flex min-w-0 items-baseline gap-2.5">
                    <span className="min-w-0 truncate font-semibold text-ink" data-testid="listing-row-title">{r.title}</span>
                    <span className="shrink-0 text-note text-dim lg:hidden" data-testid="listing-row-type">{shortTypeWord(r.listingType)}</span>
                    {ending && <span className="shrink-0 text-note text-dim sm:hidden">{expiryWords(r.expiresAt, Date.now())}</span>}
                </span>
            ),
        },
        { key: 'type', header: 'Type', width: '108px', hideBelow: 'lg', inRegion: false, render: (r) => <span className="text-note text-mute">{listingTypeWord(r.listingType)}</span> },
        { key: 'seller', header: 'Seller', width: 'minmax(0,1.15fr)', inRegion: false, render: (r) => <TraderMark face={r.seller} ownOrgName={ownOrgName} link="none" className="max-w-full" /> },
        {
            key: 'quantity', header: 'Quantity', width: '88px', numeric: true, hideBelow: 'xl', inRegion: false,
            render: (r) => (r.quantity === null ? quiet(quantityWords(r.quantity, r.kind)) : <span className="text-ink-2">{quantityWords(r.quantity, r.kind)}</span>),
        },
        {
            key: 'price', header: 'Price', width: '124px', numeric: true, phone: true, inRegion: false,
            render: (r) => (
                <span className="flex min-w-0 items-center gap-3 sm:justify-end">
                    <span className="font-semibold text-ink" data-testid="listing-row-price">{compactPriceWords(r.priceUec, r.priceType, r.totalUec).price}</span>
                    {/* On a phone the Seller and Backed by columns are not drawn: both ride here instead. */}
                    <span className="flex min-w-0 flex-1 items-center justify-between gap-3 font-sans sm:hidden" data-testid="listing-row-seller">
                        <TraderMark face={r.seller} ownOrgName={ownOrgName} link="none" className="min-w-0" />
                        <BackedBadge kind={r.backed} />
                    </span>
                </span>
            ),
        },
        {
            key: 'total', header: 'Total', width: '88px', numeric: true, hideBelow: 'xl', inRegion: false,
            render: (r) => {
                const { total } = compactPriceWords(r.priceUec, r.priceType, r.totalUec);
                // A guide is no total: it stands in the quiet words' type, and fits the column at any figure.
                return total === null || r.priceType === 'negotiable'
                    ? <span className="font-sans">{quiet(total ?? 'Not set')}</span>
                    : <span className="text-ink-2" data-testid="listing-row-total">{total}</span>;
            },
        },
        // Read ending soon, when a listing ends is what the reader is comparing: it takes Where's place, and shows from sm.
        ending
            ? { key: 'ends', header: 'Ends', width: '92px', inRegion: false, render: (r) => quiet(expiryWords(r.expiresAt, Date.now())) }
            : { key: 'where', header: 'Location', width: 'minmax(0,0.65fr)', hideBelow: 'xl', inRegion: false, render: (r) => (r.location ? <span className="text-note text-mute">{r.location}</span> : quiet('Not set')) },
        { key: 'backed', header: 'Source', width: '84px', align: 'end', inRegion: false, render: (r) => <BackedBadge kind={r.backed} /> },
    ];
}
