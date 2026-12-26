import React, { useMemo, useState } from 'react';
import { useFinances } from '../../../../contexts/FinancesContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useOperations } from '../../../../contexts/OperationsContext';
import type { Tile } from './needsAPersonTiles';
import type { FinancePageProps } from '../registry/types';
import PositionBlock from './PositionBlock';
import AccountsBreakdown from './AccountsBreakdown';
import WhereItWent from './WhereItWent';
import RecentEntries from './RecentEntries';
import NeedsAPerson from './NeedsAPerson';
import ThirtyDayNet from './ThirtyDayNet';
import RealAccount from './RealAccount';
import DriftLine from './DriftLine';
import StatementSheet from './StatementSheet';
import { useFinanceChecks } from './useFinanceChecks';
import { newestEntries } from './newestEntries';
import type { FinanceCheckAlt } from '../../../../lib/treasuryStatements';
import { isLedgerCategoryFilter } from '../../../../lib/ledger';
import { FINANCE_BODY, FINANCE_FRAME_SIDES, FINANCE_RAIL, FINANCE_SPLIT } from '../shell/financePages';
import { cx } from '../../../shared/ui/surface/cx';

/**
 * 1b — the Treasury (archetype C): the position first and large (what the org can spend right now), where it sits, where
 * it went, the last ten entries; the rail holds what waits on a person, the thirty-day net and the real account. The
 * checks read (useFinanceChecks) feeds the drift line under the accounts, each alt's last statement and the open reviews;
 * a statement opens over the page, filed from an alt or read from the address (`statement=`).
 *
 * Laid out on the page's own width (container queries, FINANCE_SPLIT): the rail sits beside the main column from 64rem;
 * below it the owed tiles come straight after the position and the rail's two blocks share a row under the entries. The
 * position and the accounts sit side by side from 42rem (a laptop's 736px page), so the owed tiles stay above the fold
 * there; with the rail beside, the main column keeps 724px or more, so they never squeeze. Past the 1480 cap the frame
 * draws its sides.
 */
export default function TreasuryPage({ shell }: FinancePageProps) {
    const { financesOverview, treasuryLedger, treasuryReceivables, treasuryReadyOps } = useFinances();
    // The bundle's newest entries (16.0.6): what its overview carried, kept live by the ledger's patches. The overview
    // still marks the bundle landed: null until it has, and null when it could not be read.
    const recent = useMemo(() => (financesOverview ? newestEntries(treasuryLedger) : null), [financesOverview, treasuryLedger]);
    const { position, accounts, can, operationName } = shell;
    const ctx = useMemo(() => ({ operationName }), [operationName]);
    const firstAlt = accounts.find((a) => a.isActive && a.gameHandle)?.gameHandle ?? null;
    const { operations } = useOperations();
    const { viewOperationDetails } = useNavActions();
    const checks = useFinanceChecks(shell.refreshKey);
    const checksData = checks.read.status === 'ok' ? checks.read.data : null;
    const alts = checksData?.alts.state === 'ok' ? checksData.alts.data : null;
    // Kept as it opened, and followed through every re-read: a re-read that fails never takes the officer's typing with it.
    const [filing, setFiling] = useState<FinanceCheckAlt | null>(null);
    const filingAlt = filing ? alts?.find((a) => a.handleKey === filing.handleKey) ?? filing : null;
    const reviews = checks.read.status === 'loading'
        ? undefined
        : checksData?.reviews.state === 'ok' ? checksData.reviews.data : null;
    // The desk is finance:approve's; an operation to settle opens on its debrief (where Settle lives) for a treasurer
    // who cannot open the desk, when it is in their own op list; otherwise the tile is not a control.
    const openerFor = (t: Tile): (() => void) | undefined => {
        if (t.key === 'reviews') {
            const id = t.statementId;
            return id ? () => shell.openStatement(id) : undefined;
        }
        if (t.key === 'settle') {
            const op = t.opId ? operations.find((o) => o.id === t.opId) : undefined;
            if (op) return () => viewOperationDetails(op, 'debrief');
            return can.approve ? () => shell.open('desk') : undefined;
        }
        return can.approve ? () => shell.open('desk') : undefined;
    };
    const needs = (layout: 'rail' | 'band', className: string) => (
        <NeedsAPerson
            read={position.read}
            receivables={treasuryReceivables}
            readyOps={treasuryReadyOps}
            reviews={reviews}
            can={{ approve: can.approve, manage: can.manage }}
            openerFor={openerFor}
            onRetry={position.retry}
            onRetryReviews={checks.retry}
            layout={layout}
            className={className}
        />
    );
    return (
        <div className="@container/fin flex-1 min-h-0 overflow-y-auto overscroll-contain" data-finance-page="treasury">
            <div className={cx('grid min-h-full grid-cols-1', FINANCE_BODY, FINANCE_FRAME_SIDES, FINANCE_SPLIT)} data-finance-frame="">
                <div className="min-w-0 divide-y divide-line-2" data-finance-main="">
                    <section aria-label="Position" className="animate-rise grid grid-cols-1 gap-8 px-4 py-6 md:px-6 md:py-7 @2xl/fin:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] @2xl/fin:gap-0">
                        <div className="min-w-0 @2xl/fin:pr-7 @6xl/fin:pr-8">
                            <PositionBlock
                                read={position.read}
                                onRetry={position.retry}
                                onOpenCommitted={() => shell.open('committed')}
                                onOpenAccounts={can.manage ? () => shell.open('accounts') : undefined}
                            />
                        </div>
                        <div className="min-w-0 @2xl/fin:border-l @2xl/fin:border-line-2 @2xl/fin:pl-7 @6xl/fin:pl-8">
                            <AccountsBreakdown
                                read={position.read}
                                accounts={accounts}
                                onRetry={position.retry}
                                onOpenAccount={(id) => shell.openLedger({ account: String(id) })}
                            />
                            <DriftLine read={checks.read} onRetry={checks.retry} />
                        </div>
                    </section>
                    {needs('band', 'px-4 py-5 md:px-6 @5xl/fin:hidden')}
                    <section aria-label="Where it went" className="animate-rise px-4 py-6 md:px-6 [animation-delay:60ms]">
                        <WhereItWent
                            read={position.read}
                            onRetry={position.retry}
                            onOpenCategory={(c) => { if (isLedgerCategoryFilter(c)) shell.openLedger({ category: c }); }}
                        />
                    </section>
                    <section aria-label="Recent entries" className="animate-rise px-4 py-6 md:px-6 [animation-delay:120ms]">
                        <RecentEntries
                            entries={recent}
                            ctx={ctx}
                            accounts={accounts}
                            altName={firstAlt}
                            canConfirm={shell.can.approve}
                            onOpenEntry={(id) => shell.open('ledger', id)}
                            onOpenLedger={() => shell.open('ledger')}
                            onRetry={shell.refresh}
                        />
                    </section>
                </div>
                <aside aria-label="Treasury rail" className={FINANCE_RAIL}>
                    {needs('rail', 'hidden border-b border-line-2 px-5 py-5 @5xl/fin:block')}
                    <div className="grid grid-cols-1 divide-y divide-line-2 @2xl/fin:grid-cols-2 @2xl/fin:divide-y-0 @2xl/fin:divide-x @5xl/fin:grid-cols-1 @5xl/fin:divide-x-0 @5xl/fin:divide-y" data-treasury-rail-blocks="">
                        <div className="px-4 py-5 md:px-5"><ThirtyDayNet read={position.read} onRetry={position.retry} /></div>
                        <div className="px-4 py-5 md:px-5">
                            <RealAccount
                                accounts={accounts}
                                checks={checks.read}
                                onRetry={checks.retry}
                                canFile={can.manage}
                                onFile={setFiling}
                                onOpenStatement={shell.openStatement}
                            />
                        </div>
                    </div>
                </aside>
            </div>
            {can.manage && filingAlt && (
                <StatementSheet
                    mode="file"
                    alt={filingAlt}
                    onClose={() => setFiling(null)}
                    onFiled={() => { setFiling(null); void shell.refresh(); void checks.retry(); }}
                    onReread={checks.retry}
                    onOpenDesk={can.approve ? () => { setFiling(null); shell.open('desk'); } : undefined}
                    onOpenAccounts={() => { setFiling(null); shell.open('accounts'); }}
                />
            )}
            {shell.statement !== null && (
                <StatementSheet
                    key={shell.statement}
                    mode="review"
                    statementId={shell.statement}
                    canClose={can.manage}
                    accounts={accounts}
                    refreshKey={checks.revision}
                    onClose={() => shell.openStatement(null)}
                    onClosed={() => { shell.openStatement(null); void checks.retry(); }}
                    onOpenEntry={(id) => shell.open('ledger', id)}
                />
            )}
        </div>
    );
}
