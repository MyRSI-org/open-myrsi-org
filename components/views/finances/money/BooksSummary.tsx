import React, { useMemo } from 'react';
import { FigureCard, Money, WithheldSummary } from '../../../shared/ui';
import type { FinanceBlock, FinanceBooksSummary } from '../../../../types';
import { Unavailable } from '../shell/states';
import WhereItWent from '../treasury/WhereItWent';
import ThirtyDayNet from '../treasury/ThirtyDayNet';
import type { FinanceReadState } from '../useFinanceRead';
import SectionHead from '../../../shared/ui/surface/SectionHead';

/**
 * What a member reads of the org's money under Summary only: how much it has (Available, Held, Committed), where it went
 * by category, the thirty-day net, and how many entries are not theirs, the count kept honest in the kit's Withheld
 * panel. Everything comes from `finance_my`'s `booksSummary`, which carries no entry, name, account or operation: the
 * amounts are never on the wire, so nothing here hides them. Beside their own money on My money; no control, no way into
 * a ledger this member cannot read.
 */
const okRead = <T,>(data: T): FinanceReadState<T> => ({ status: 'ok', data, refreshing: false });

export default function BooksSummary({ summary, ownEntries, onRetry }: {
    summary: FinanceBlock<FinanceBooksSummary>;
    /** The reader's own entries (the same read's exact total); null when it could not be read. */
    ownEntries: number | null;
    onRetry: () => Promise<void>;
}) {
    const data = summary.state === 'ok' ? summary.data : null;
    // The two reused blocks read one object; they refresh with the page's read, so these never go stale on their own.
    const read = useMemo(() => (data ? okRead(data) : null), [data]);
    if (!data || !read) {
        return (
            <section aria-label="The org's money" className="min-w-0" data-testid="books-summary">
                <SectionHead title="The org's money" />
                <Unavailable what="the org's totals" onRetry={onRetry} className="mt-3" />
            </section>
        );
    }
    const figure = (b: FinanceBlock<number>, what: string, testId: string, size: 'lg' | 'row') => (b.state === 'ok'
        ? <Money amount={b.data} size={size} tone={b.data < 0 ? 'risk' : 'ink'} data-testid={testId} />
        : <Unavailable what={what} onRetry={onRetry} />);
    const others = data.otherEntries;
    return (
        <section aria-label="The org's money" className="flex min-w-0 flex-col gap-5" data-testid="books-summary">
            <div className="flex flex-col gap-3">
                <SectionHead title="The org's money" />
                <FigureCard focal label="Available to spend" figure={figure(data.available, 'what is available', 'summary-available', 'lg')} />
                <div className="grid grid-cols-2 gap-3">
                    <FigureCard label="Held" figure={figure(data.held, 'what is held', 'summary-held', 'row')} />
                    <FigureCard label="Committed" figure={figure(data.committed, 'what is committed', 'summary-committed', 'row')} />
                </div>
            </div>
            <WhereItWent read={read} onRetry={onRetry} />
            <ThirtyDayNet read={read} onRetry={onRetry} />
            {others.state === 'ok' && ownEntries !== null
                ? (
                    <WithheldSummary
                        withheld={others.data}
                        total={others.data + ownEntries}
                        what="entries"
                        reasons={[{ count: others.data, mechanism: "Other people's amounts", how: 'This org shows members its totals, its categories and their own entries.' }]}
                    />
                )
                : <Unavailable what="how many entries are withheld" onRetry={onRetry} />}
        </section>
    );
}
