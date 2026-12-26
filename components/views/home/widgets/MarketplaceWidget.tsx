import React, { useEffect, useState } from 'react';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import type { ContractRow, ShelfRow } from '../../../../lib/marketplaceReads';
import { BACKED_BADGE } from '../../../shared/ui/surface/marketplaceMeasure';
import { MonoLabel, SkeletonRows } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { listingGlyph, listingTypeWord, priceWords, uec } from '../../marketplace/shared/marketWords';
import { WidgetRow, WidgetEmpty, type WidgetTone } from '../widgetKit';
import type { HomeWidgetBodyProps } from '../widgetRegistry';
import { capRows, factChip, statusChip } from './rowHelpers';

/**
 * MARKETPLACE. The viewer's own contracts with work under way first: `marketplace:contracts` `{ scope: 'mine', band: 'live'
 * }` (accepted, in progress, delivered; an offer waiting on them is owed work on the bell, not a row here), which needs
 * `marketplace:contract`, one rung above the `marketplace:view` the registry gates on. Then, when the viewer has nothing
 * under way or may not read contracts, the newest listings on their shelf, `marketplace:shelf` (gated on `marketplace:view`,
 * the registry's own gate). The rows are a SNAPSHOT either way: the frame's header says FETCHED, and the body's first line
 * says when. A listing says what backs it, a record in ok and somebody's word quiet. A read that fails says so in words,
 * never an empty widget. A row opens its contract or its listing. "Nothing is listed." only on a shelf read that succeeded
 * empty.
 */

/** How many rows each read asks for: the body's own row cap; the server clamps its own. */
const ROW_LIMIT = 5;

type Load<T> = { state: 'loading' } | { state: 'ready'; rows: T[]; at: number } | { state: 'failed' };

const WORD: Readonly<Record<string, string>> = Object.freeze({
    proposed: 'Proposed', accepted: 'Accepted', in_progress: 'In progress', delivered: 'Delivered', completed: 'Completed', cancelled: 'Cancelled',
});

const rowsOf = <T,>(raw: unknown): T[] | null => {
    const rows = (raw as { rows?: unknown } | null)?.rows;
    return Array.isArray(rows) ? rows as T[] : null;
};

/** A contract's facts: which side the viewer stands on, the total, and how far through its stages. */
function contractMeta(c: ContractRow): string {
    const side = c.standing.side === 'seller' ? 'SELLING' : 'BUYING';
    const total = c.totalUec !== null ? ` · ${uec(c.totalUec)} AUEC` : '';
    const stages = c.rail.stages.total > 1 ? ` · STAGE ${Math.min(c.rail.stages.delivered + 1, c.rail.stages.total)} OF ${c.rail.stages.total}` : '';
    return `${side}${total}${stages}`;
}

const backedTone = (kind: ShelfRow['backed']): WidgetTone => {
    const tone = BACKED_BADGE[kind]?.tone;
    return tone === 'record' ? 'ok' : tone === 'build' ? 'accent' : 'mute';
};

export default function MarketplaceWidget(_props: HomeWidgetBodyProps) {
    const { hasPermission } = useAuth();
    const fmt = useFormatDate();
    const { rpcAction } = useData();
    const { openMarketplace } = useNavActions();
    const canContract = hasPermission('marketplace:contract');

    const [contracts, setContracts] = useState<Load<ContractRow>>({ state: 'loading' });
    const [listings, setListings] = useState<Load<ShelfRow>>({ state: 'loading' });

    useEffect(() => {
        if (!canContract) return undefined;
        let cancelled = false;
        rpcAction('marketplace:contracts', { scope: 'mine', band: 'live', limit: ROW_LIMIT }).then((raw: unknown) => {
            if (cancelled) return;
            const rows = rowsOf<ContractRow>(raw);
            setContracts(rows ? { state: 'ready', rows, at: Date.now() } : { state: 'failed' });
        }).catch(() => {
            if (!cancelled) setContracts({ state: 'failed' });
        });
        return () => { cancelled = true; };
    }, [rpcAction, canContract]);

    // The listings are asked for only when the contracts cannot fill the widget: the viewer may not read contracts, or
    // their read landed with nothing under way. Never both reads for a member with work on the market.
    const wantListings = !canContract || (contracts.state === 'ready' && contracts.rows.length === 0);

    useEffect(() => {
        if (!wantListings) return undefined;
        let cancelled = false;
        rpcAction('marketplace:shelf', { limit: ROW_LIMIT }).then((raw: unknown) => {
            if (cancelled) return;
            const rows = rowsOf<ShelfRow>(raw);
            setListings(rows ? { state: 'ready', rows, at: Date.now() } : { state: 'failed' });
        }).catch(() => {
            if (!cancelled) setListings({ state: 'failed' });
        });
        return () => { cancelled = true; };
    }, [rpcAction, wantListings]);

    if (canContract) {
        if (contracts.state === 'loading') return <SkeletonRows rows={3} bar="h-9" label="Fetching your contracts" delay={SKELETON_DELAY_MS} className="px-[17px] py-4" />;
        if (contracts.state === 'failed') return <WidgetEmpty>Your contracts could not be fetched.</WidgetEmpty>;
        if (contracts.rows.length > 0) {
            const asOf = fmt.time(new Date(contracts.at).toISOString());
            const { shown } = capRows(contracts.rows);
            return (
                <div className="flex flex-col">
                    <MonoLabel as="p" size="xs" tone="faint" className="px-[17px] pt-[11px] pb-1" data-testid="marketplace-as-of">AS OF {asOf}</MonoLabel>
                    {shown.map((c) => {
                        const status = statusChip(WORD[c.status] ?? c.status);
                        return (
                            <WidgetRow
                                key={c.id}
                                data-testid="widget-row"
                                rail={status.tone}
                                icon="fa-file-signature"
                                iconTone="accent"
                                title={c.title}
                                meta={contractMeta(c)}
                                chips={[status]}
                                onOpen={() => openMarketplace(null, { record: { kind: 'contract', id: c.id } })}
                            />
                        );
                    })}
                </div>
            );
        }
    }

    if (listings.state === 'loading') return <SkeletonRows rows={3} bar="h-9" label="Fetching the listings" delay={SKELETON_DELAY_MS} className="px-[17px] py-4" />;
    if (listings.state === 'failed') return <WidgetEmpty>The listings could not be fetched.</WidgetEmpty>;

    const asOf = fmt.time(new Date(listings.at).toISOString());
    const { shown, total } = capRows(listings.rows);

    if (total === 0) {
        return (
            <WidgetEmpty>
                Nothing is listed. <MonoLabel size="xs" tone="faint" data-testid="marketplace-as-of">AS OF {asOf}</MonoLabel>
            </WidgetEmpty>
        );
    }

    return (
        <div className="flex flex-col">
            <MonoLabel as="p" size="xs" tone="faint" className="px-[17px] pt-[11px] pb-1" data-testid="marketplace-as-of">AS OF {asOf}</MonoLabel>
            {shown.map((l) => {
                const tone = backedTone(l.backed);
                const meta = [
                    listingTypeWord(l.listingType).toUpperCase(),
                    priceWords(l.priceUec, l.priceType, l.totalUec).unit.toUpperCase(),
                    l.location ? l.location.toUpperCase() : null,
                ].filter((part): part is string => part !== null).join(' · ');
                return (
                    <WidgetRow
                        key={l.id}
                        data-testid="widget-row"
                        rail={tone}
                        icon={listingGlyph(l.kind)}
                        iconTone="accent"
                        title={l.title}
                        meta={meta}
                        chips={[factChip(BACKED_BADGE[l.backed]?.word.toUpperCase() ?? 'LISTED', tone)]}
                        onOpen={() => openMarketplace(null, { record: { kind: 'listing', id: l.id } })}
                    />
                );
            })}
        </div>
    );
}
