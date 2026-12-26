import React from 'react';
import type { FinancePosition, LedgerEntry } from '../../../../types';
import { AgeingBars, BeforeAfter, Money, type AgeingBucket } from '../../../shared/ui';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { ifConfirmed, type DeskBand } from './deskModel';
import SectionHead from '../../../shared/ui/surface/SectionHead';
import { cx } from '../../../shared/ui/surface/cx';

/**
 * What to check in game for this band, what confirming the selection (or the whole band) does to the treasury, and
 * how old the waiting work is. With nothing to confirm, the rail shows the treasury as it stands rather than a block
 * that says nothing. A figure that could not be read says so.
 */

/**
 * Read on the page's width (`@container/fin`). Beside the bands (64rem) and on a phone its blocks stack; under the
 * bands from 48rem they stand side by side in one row, as the Treasury's rail blocks do there.
 */
const RAIL_LAYOUT = 'flex flex-col divide-y divide-line-2 @3xl/fin:grid @3xl/fin:grid-flow-col @3xl/fin:auto-cols-fr @3xl/fin:divide-y-0 @3xl/fin:divide-x @5xl/fin:flex @5xl/fin:divide-x-0 @5xl/fin:divide-y';
function Alt({ alts }: { alts: string[] }) {
    if (alts.length === 0) return <>{"the org's bank alt"}</>;
    return (
        <>
            {alts.map((a, i) => (
                <React.Fragment key={a}>
                    {i > 0 && (i === alts.length - 1 ? ' or ' : ', ')}
                    <span className="font-mono font-semibold text-accent">{a}</span>
                </React.Fragment>
            ))}
        </>
    );
}

interface Step { key: string; node: React.ReactNode }
const step = (key: string, node: React.ReactNode): Step => ({ key, node });

function steps(band: DeskBand, alts: string[], canWriteOff: boolean): Step[] {
    const alt = <Alt alts={alts} />;
    switch (band) {
        case 'deposits':
            return [
                step('s1', <>Open {alt} in game and read the transaction list.</>),
                step('s2', <>Find the reference. The amount must match <span className="font-semibold text-ink">exactly</span>.</>),
                step('s3', <>A different amount? Mark it not there and say why.</>),
            ];
        case 'withdrawals':
            return [
                step('s4', <>Send the amount from {alt} in game.</>),
                step('s5', <>Mark it paid once it has gone.</>),
                step('s6', <>{"Can't pay it? Decline and say why."}</>),
            ];
        case 'payouts':
            return [
                step('s7', <>Send each share from {alt} in game.</>),
                step('s8', <>Tick the people you paid and mark them paid.</>),
                step('s9', <>{"Can't pay someone? Decline and say why."}</>),
            ];
        case 'receivables':
            return [
                step('s10', <>Look for the payment on {alt} in game.</>),
                step('s11', <>Mark it paid. It then waits under Deposits.</>),
                ...(canWriteOff ? [step('w', <>Not coming? Write it off with a reason.</>)] : []),
            ];
        default:
            return [
                step('s12', <>Open the operation and check its take, costs and crew against the game.</>),
            ];
    }
}

export default function DeskRail({ band, alts, canWriteOff, scope, scopeAll, scopeCapped, position, positionLoading, onRetry, told, ageing, className }: {
    band: DeskBand;
    /** The page's own placement (the hold beside the bands). */
    className?: string;
    alts: string[];
    canWriteOff: boolean;
    /** The entries a confirm would act on: the selection, else the whole band (pending bands only). */
    scope: LedgerEntry[];
    /** No selection: the scope is the whole band. */
    scopeAll: boolean;
    /** The band was cut: the whole-band scope is only the rows shown. */
    scopeCapped: boolean;
    position: FinancePosition | null;
    /** The position read is still landing: a skeleton, never "couldn't load". */
    positionLoading: boolean;
    onRetry: () => Promise<void>;
    /** Members a confirm of the scope tells. */
    told: number;
    ageing: AgeingBucket[] | null;
}) {
    const pendingBand = band === 'deposits' || band === 'withdrawals' || band === 'payouts';
    const moved = pendingBand && scope.length > 0 ? ifConfirmed(scope, position) : null;
    const held = position?.held.state === 'ok' ? position.held.data.total : null;
    const available = position?.available.state === 'ok' ? position.available.data : null;
    return (
        <div className={cx(RAIL_LAYOUT, className)} data-desk-rail="">
            <section aria-labelledby="desk-check" className="px-5 py-5">
                <SectionHead id="desk-check" title="What to check" />
                <ol className="mt-3.5 flex flex-col gap-3 rounded-[12px] border border-line bg-panel-2 px-4 py-3.5" data-testid="desk-check">
                    {steps(band, alts, canWriteOff).map((s, i) => (
                        <li key={s.key} className="grid grid-cols-[14px_minmax(0,1fr)] gap-2.5 text-[12.5px] leading-[1.5] text-ink-2">
                            <span className="font-mono text-[11px] font-bold text-accent">{i + 1}</span>
                            <span>{s.node}</span>
                        </li>
                    ))}
                </ol>
            </section>

            {pendingBand && scope.length > 0 ? (
                <section aria-labelledby="desk-if" className="px-5 py-5" data-testid="desk-if">
                    <SectionHead id="desk-if" title={!scopeAll ? `If you confirm ${scope.length}` : scopeCapped ? `If you confirm the ${scope.length} shown` : `If you confirm all ${scope.length}`} />
                    {moved ? (
                        <div className="mt-3.5 flex flex-col gap-2.5">
                            <BeforeAfter label="Held" before={moved.heldBefore} after={moved.heldAfter} />
                            <BeforeAfter label="Available" before={moved.availableBefore} after={moved.availableAfter} />
                            {told > 0 && <p className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-faint">{told === 1 ? '1 member is told' : `${told} members are told`}</p>}
                        </div>
                    ) : (
                        positionLoading ? <BlockSkeleton rows={2} label="Loading the treasury's figures" className="mt-3.5" /> : <Unavailable what="the treasury's figures" onRetry={onRetry} className="mt-2" />
                    )}
                </section>
            ) : (
                <section aria-labelledby="desk-now" className="px-5 py-5" data-testid="desk-now">
                    <SectionHead id="desk-now" title="The treasury now" />
                    {held !== null && available !== null ? (
                        <dl className="mt-3.5 grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-2.5">
                            <dt className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-mute">Held</dt>
                            <dd className="text-right"><Money amount={held} size="row" tone="ink" /></dd>
                            <dt className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-mute">Available</dt>
                            <dd className="text-right"><Money amount={available} size="row" tone={available < 0 ? 'risk' : 'ok'} /></dd>
                        </dl>
                    ) : (
                        positionLoading ? <BlockSkeleton rows={2} label="Loading the treasury's figures" className="mt-3.5" /> : <Unavailable what="the treasury's figures" onRetry={onRetry} className="mt-2" />
                    )}
                </section>
            )}

            {ageing && ageing.some((b) => b.count > 0) && (
                <section aria-labelledby="desk-ageing" className="px-5 py-5">
                    <SectionHead id="desk-ageing" title="Ageing" />
                    <AgeingBars buckets={ageing} className="mt-3.5" aria-label="How long these have waited" />
                </section>
            )}
        </div>
    );
}
