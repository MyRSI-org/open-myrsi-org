import React from 'react';
import { Money, TrendComb } from '../../../shared/ui';
import type { FinancePosition } from '../../../../types';
import type { FinanceReadState } from '../useFinanceRead';
import { formatSignedAuec } from '../../../../lib/money';
import { SkeletonBar, Unavailable } from '../shell/states';
import SectionHead from '../../../shared/ui/surface/SectionHead';

/**
 * 1b's rail — in minus out over the last thirty days of booked entries, and the last eight weeks as a comb (money
 * arrives in lumps; a line would draw a trend that is not there). The current week is the accent tooth.
 */
const WEEK = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

export default function ThirtyDayNet({ read, onRetry }: { read: FinanceReadState<Pick<FinancePosition, 'thirtyDayNet' | 'comb'>>; onRetry: () => Promise<void> }) {
    const head = <SectionHead title="Thirty-day net" />;
    if (read.status === 'loading') return <div>{head}<SkeletonBar className="mt-3 h-7 w-40" /><SkeletonBar className="mt-4 h-14 w-full" /></div>;
    const p = read.status === 'ok' ? read.data : null;
    const net = p?.thirtyDayNet.state === 'ok' ? p.thirtyDayNet.data : null;
    // The comb's own block: failed is said; read fine with no weeks draws no comb (an empty read is not a failure).
    const combFailed = p?.comb.state !== 'ok';
    const weeks = p?.comb.state === 'ok' ? p.comb.data.weeks : [];
    if (net === null) return <div>{head}<Unavailable what="the thirty-day net" onRetry={onRetry} className="mt-3" /></div>;
    return (
        <div data-thirty-day-net="">
            {head}
            <div className="mt-2.5">
                <Money amount={net} size="lg" sign="signed" tone={net === 0 ? 'ink' : 'auto'} unit={false} />
            </div>
            {combFailed ? (
                <Unavailable what="the weekly comb" onRetry={onRetry} className="mt-3" />
            ) : weeks.length > 0 && (
                <TrendComb
                    className="mt-4"
                    height={52}
                    caption="Net per week, last eight weeks"
                    format={(v) => `${formatSignedAuec(v) ?? ''} aUEC`}
                    bars={weeks.map((w) => ({ key: w.week, label: `Week of ${WEEK.format(new Date(w.week))}`, value: w.net }))}
                />
            )}
            <p className="mt-3 font-mono text-[10.5px] uppercase tracking-[0.12em] text-faint">Booked entries only</p>
        </div>
    );
}
