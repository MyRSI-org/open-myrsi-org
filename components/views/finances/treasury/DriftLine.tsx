import React from 'react';
import { Money } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useNow } from '../../../../hooks/useNow';
import { driftSummary, type FinanceChecks, type FinanceDriftAccount } from '../../../../lib/treasuryStatements';
import type { FinanceReadState } from '../useFinanceRead';
import { SkeletonBar, Unavailable } from '../shell/states';

/**
 * 1b's line under the accounts and 1l's internal drift: whether the balances still add up to the ledger, from the nightly
 * check's stamps. "No drift" and "4 of 4 accounts agree" are said only when every account was checked in the last 26
 * hours; otherwise how many were, or when the check last ran. An account in drift is a software fault and draws its card
 * (Cached, Computed, Delta): the repair is the operator's, so nothing here offers one.
 */
const LINE = 'flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[10px] uppercase leading-[1.5] tracking-[0.08em]';
const RULE = 'mt-3.5 border-t border-line-2 pt-2.5';

function DriftCard({ account }: { account: FinanceDriftAccount }) {
    const { cached, computed } = account;
    const row = 'flex items-baseline justify-between gap-3 font-mono text-[10.5px] uppercase tracking-[0.08em] text-mute';
    return (
        <section aria-label={`${account.name} in drift`} data-drift-card="" className="rounded-[10px] border border-risk/30 bg-risk/5 px-3.5 py-3">
            {/* A status head: the fault's own risk tone, under the module's accent rule for the states a head names. */}
            <h3 className="flex items-center gap-2 font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-risk">
                <i className="fa-solid fa-triangle-exclamation text-[10px]" aria-hidden="true" />
                <span className="min-w-0 break-words">{account.name}</span>
            </h3>
            <dl className="mt-2.5 flex flex-col gap-1.5">
                <div className={row}>
                    <dt>Cached</dt>
                    <dd>{cached === null ? 'Not recorded' : <Money amount={cached} size="inline" tone="ink" />}</dd>
                </div>
                <div className={row}>
                    <dt>Computed</dt>
                    <dd>{computed === null ? 'Not recorded' : <Money amount={computed} size="inline" tone="ink" />}</dd>
                </div>
                {cached !== null && computed !== null && (
                    <div className={cx(row, 'border-t border-risk/25 pt-1.5 font-bold text-risk')}>
                        <dt>Delta</dt>
                        <dd><Money amount={cached - computed} size="row" sign="signed" tone="risk" /></dd>
                    </div>
                )}
            </dl>
        </section>
    );
}

export default function DriftLine({ read, onRetry }: { read: FinanceReadState<FinanceChecks>; onRetry: () => Promise<void> }) {
    const fmt = useFormatDate();
    const now = useNow().getTime();
    if (read.status === 'loading') return <div className={RULE}><SkeletonBar className="h-3 w-56 max-w-full" /></div>;
    const block = read.status === 'ok' ? read.data.drift : null;
    if (!block || block.state !== 'ok') return <div className={RULE}><Unavailable what="the nightly check" onRetry={onRetry} /></div>;
    // The read's "agree" stands for 26 hours: a page left open judges it again from the stamps it holds, so a check that
    // has since stopped running never goes on saying "no drift".
    const s = block.data.verdict === 'agree' ? driftSummary(block.data.accounts, now) : block.data;
    if (s.verdict === 'drift') {
        const faults = s.accounts.filter((a) => a.seenAt !== null);
        return (
            <div className={RULE} data-drift-line="drift">
                <p className={cx(LINE, 'text-risk')}>
                    <i className="fa-solid fa-triangle-exclamation text-[10px]" aria-hidden="true" />
                    {`${faults.length} of ${s.total} accounts in drift`}
                </p>
                <div className="mt-2.5 flex flex-col gap-2.5">
                    {faults.map((a) => <DriftCard key={a.accountId} account={a} />)}
                </div>
                <p className="mt-2.5 text-[12px] leading-[1.5] text-mute">Someone with the Admin role puts it right in the Admin console, under Data &amp; maintenance.</p>
            </div>
        );
    }
    if (s.verdict === 'agree' && s.lastCheckedAt !== null) {
        return (
            <p className={cx(RULE, LINE, 'text-mute')} data-drift-line="agree">
                <i className="fa-solid fa-circle-check text-[10px] text-ok" aria-hidden="true" />
                <span>{`Reconciled ${fmt.time(s.lastCheckedAt)} · no drift ·`}</span>
                <span className="text-ok">{`${s.checked} of ${s.total} accounts agree`}</span>
            </p>
        );
    }
    const words = s.checked > 0
        ? `${s.checked} of ${s.total} checked`
        : s.lastCheckedAt !== null ? `Not checked since ${fmt.date(s.lastCheckedAt)}` : 'Not checked yet';
    return (
        <p className={cx(RULE, LINE, 'text-warn')} data-drift-line="unchecked">
            <i className="fa-solid fa-circle-question text-[10px]" aria-hidden="true" />
            {words}
        </p>
    );
}
