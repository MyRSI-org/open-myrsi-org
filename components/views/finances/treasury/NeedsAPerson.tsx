import React, { useId, useState } from 'react';
import { OwedRow } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import type { FinancePosition, LedgerEntryPage, ReadyToSettlePage } from '../../../../types';
import type { TreasuryStatement } from '../../../../lib/treasuryStatements';
import type { FinanceReadState } from '../useFinanceRead';
import { needsAPersonTiles, type Tile } from './needsAPersonTiles';
import { Unavailable } from '../shell/states';
import SectionHead from '../../../shared/ui/surface/SectionHead';

/**
 * 1b's rail — what waits on a person, each a count that opens the desk: deposits to confirm, withdrawals to pay, payouts
 * owed (per operation), money awaiting payment (finance:approve) and operations ready to settle (finance:manage). The open
 * statement reviews (finance:manage), which open the oldest. A line at zero is left out; with nothing waiting the band is
 * left out too (the page says nothing rather than draw "nothing"). A count that could not be read says so, never 0.
 */
export default function NeedsAPerson({ read, receivables, readyOps, reviews, can, openerFor, onRetry, onRetryReviews, layout = 'rail', className = '' }: {
    read: FinanceReadState<FinancePosition>;
    receivables: LedgerEntryPage | null;
    readyOps: ReadyToSettlePage | null;
    /** The open reviews, or null when they could not be read; undefined while they are on their way. */
    reviews?: { count: number; items: TreasuryStatement[] } | null;
    can: { approve: boolean; manage: boolean };
    /** Where a tile goes, or undefined when the viewer can open nothing for it (the tile is then not a control). */
    openerFor: (tile: Tile) => (() => void) | undefined;
    onRetry: () => Promise<void>;
    onRetryReviews?: () => Promise<void>;
    /** `rail` stacks the tiles (the 280px rail); `band` lays them out across the page (one column, under the position). */
    layout?: 'rail' | 'band';
    className?: string;
}) {
    const headId = useId();
    const [now] = useState(() => Date.now());
    if (!can.approve && !can.manage) return null;
    if (read.status === 'loading') return null;
    const p = read.status === 'ok' ? read.data : null;
    const { tiles, unavailable, reviewsUnavailable } = needsAPersonTiles(p, receivables, readyOps, can, now, reviews);
    if (tiles.length === 0 && !unavailable && !reviewsUnavailable) return null;
    const total = tiles.reduce((t, x) => t + x.count, 0);
    return (
        <section aria-labelledby={headId} className={cx('min-w-0', className)} data-needs-a-person="">
            <SectionHead
                id={headId}
                title={tiles.length ? `Needs a person · ${total}` : 'Needs a person'}
                chip={<i className="fa-solid fa-hand text-[11px] text-accent order-first" aria-hidden="true" />}
            />
            <ul className={cx('mt-3.5 gap-2.5', layout === 'band' ? 'grid grid-cols-1 @xl/fin:grid-cols-2 @3xl/fin:grid-cols-3' : 'flex flex-col')}>
                {tiles.map((t) => (
                    <li key={t.key}>
                        <OwedRow
                            kind="action"
                            variant="rail"
                            at={t.at}
                            title={t.title}
                            detail={t.detail}
                            tile={{ icon: 'fa-inbox', tone: t.tone, count: t.count }}
                            onOpen={openerFor(t)}
                            cta={{ label: 'Open', hot: t.hot, arrow: true }}
                            data-tile={t.key}
                            className={cx('sf-enter rounded-xl border transition-[border-color,transform] duration-150 hover:-translate-y-px', t.hot ? 'border-accent-line! bg-accent-soft' : 'border-line! bg-panel-2 hover:border-line-strong!')}
                        />
                    </li>
                ))}
            </ul>
            {unavailable && <Unavailable what="everything waiting on the desk" onRetry={onRetry} className="mt-2" />}
            {reviewsUnavailable && <Unavailable what="the statements to review" onRetry={onRetryReviews} className="mt-2" />}
        </section>
    );
}
