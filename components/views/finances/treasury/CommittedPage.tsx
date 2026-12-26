import React from 'react';
import { ActionButton, CommitBar, Money, StatusChip } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import type { FinanceCommitment, FinancePosition } from '../../../../types';
import type { FinancePageProps } from '../registry/types';
import { BlockSkeleton, SkeletonBar, Unavailable } from '../shell/states';
import { FINANCE_BODY } from '../shell/financePages';
import SectionHead from '../../../shared/ui/surface/SectionHead';

/**
 * 1i — Committed (archetype A): every line is a row that already exists elsewhere. Withdrawal requests and settled
 * payouts not yet paid are APPROVED / OWED and come off available, always; v16.0 has no LIKELY or POSSIBLE source, so
 * those lines and their cards are absent until one exists. An operation the reader may not see keeps its amount and
 * count as "A restricted operation".
 *
 * THE SUM leads at every width, as the phone draws it: held, less what is owed, equals AVAILABLE (the focal figure),
 * with the committed hatch under it; the lines follow. The firmness card and the reserve sentence explained the page
 * rather than stated anything, so they are gone (the reserve is still inside HELD and flagged on the Treasury).
 */
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function lineWords(l: FinanceCommitment): { from: string; title: string; meta: string; state: string } {
    if (l.entryType === 'withdrawal') {
        return { from: 'Finances', title: plural(l.entries, 'withdrawal request', 'withdrawal requests'), meta: 'Waiting to be paid', state: 'Requested' };
    }
    const op = l.operationName ?? (l.operationWithheld ? 'A restricted operation' : l.operationDeleted ? 'An operation since deleted' : 'An operation');
    return { from: 'Operations', title: `${op} · ${plural(l.entries, 'payout', 'payouts')} owed`, meta: 'Settled · unpaid', state: 'Owed' };
}

function TheSum({ position }: { position: FinancePageProps['shell']['position'] }) {
    const read = position.read;
    if (read.status === 'loading') {
        return (
            <div role="status" aria-label="Loading the sum" className="mt-4 flex flex-col gap-3">
                <SkeletonBar className="h-12 w-72 max-w-full" />
                <SkeletonBar className="h-2 w-full" />
            </div>
        );
    }
    const p: FinancePosition | null = read.status === 'ok' ? read.data : null;
    const held = p?.held.state === 'ok' ? p.held.data.total : null;
    const committed = p?.committed.state === 'ok' ? p.committed.data.total : null;
    const available = p?.available.state === 'ok' ? p.available.data : null;
    if (held === null || committed === null || available === null) return <Unavailable what="the sum" onRetry={position.retry} className="mt-3" />;
    const over = available < 0;
    return (
        <>
            <dl className="mt-4 grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-2.5 @2xl/fin:grid-cols-[auto_auto_minmax(0,1fr)] @2xl/fin:items-end @2xl/fin:gap-x-10" data-the-sum="">
                <div className="contents @2xl/fin:flex @2xl/fin:flex-col @2xl/fin:gap-1.5">
                    <dt className="font-mono text-[11.5px] uppercase tracking-[0.12em] text-mute">Held</dt>
                    <dd className="justify-self-end"><Money amount={held} size="lg" tone="ink" unit={false} /></dd>
                </div>
                <div className="contents @2xl/fin:flex @2xl/fin:flex-col @2xl/fin:gap-1.5">
                    <dt className={cx('font-mono text-[11.5px] uppercase tracking-[0.12em]', committed > 0 ? 'text-risk' : 'text-mute')}>Approved / owed</dt>
                    <dd className="justify-self-end"><Money amount={-committed} size="lg" sign={committed > 0 ? 'signed' : 'none'} tone={committed > 0 ? 'risk' : 'ink'} unit={false} /></dd>
                </div>
                <div className="col-span-2 mt-1.5 flex flex-col gap-1.5 border-t border-line-2 pt-4 @2xl/fin:col-span-1 @2xl/fin:mt-0 @2xl/fin:border-t-0 @2xl/fin:border-l @2xl/fin:pt-0 @2xl/fin:pl-10">
                    <dt className="font-mono text-[11.5px] font-bold uppercase tracking-[0.14em] text-ink">Available</dt>
                    <dd><Money amount={available} size="hero" tone={over ? 'risk' : 'ok'} data-testid="committed-available" /></dd>
                </div>
            </dl>
            <CommitBar free={available} promised={committed} className="mt-5" />
            {over && <p className="mt-2.5 text-[12.5px] text-risk">More is promised than the treasury holds.</p>}
        </>
    );
}

export default function CommittedPage({ shell }: FinancePageProps) {
    const { position, can } = shell;
    const read = position.read;
    const committed = read.status === 'ok' && read.data.committed.state === 'ok' ? read.data.committed.data : null;

    return (
        <div className="@container/fin flex-1 min-h-0 overflow-y-auto overscroll-contain" data-finance-page="committed">
            <div className={FINANCE_BODY}>
            <section aria-label="The sum" className="animate-rise border-b border-line-2 px-4 py-6 md:px-6 md:py-7">
                <SectionHead title="The sum" />
                <TheSum position={position} />
            </section>
            <section aria-label="What is committed" className="animate-rise [animation-delay:60ms]">
                {read.status === 'loading' && <div className="px-4 py-6 md:px-6"><BlockSkeleton rows={4} label="Loading what is committed" /></div>}
                {read.status !== 'loading' && !committed && <div className="px-4 py-6 md:px-6"><Unavailable what="what is committed" onRetry={position.retry} /></div>}
                {committed && (committed.lines.length === 0 ? (
                    <p className="px-4 py-8 text-[14px] font-semibold text-ink md:px-6" data-testid="committed-none">Nothing is promised out.</p>
                ) : (
                    <div className="@container/ctab">
                        <div aria-hidden="true" className="hidden @2xl/ctab:grid grid-cols-[120px_minmax(0,1fr)_130px_100px_110px] gap-x-4 border-b border-line-2 px-4 py-2.5 font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-faint md:px-6">
                            <span>Where from</span><span>What</span><span className="text-right">Amount</span><span>State</span><span className="text-right">Action</span>
                        </div>
                        <ul>
                            {committed.lines.map((l, i) => {
                                const w = lineWords(l);
                                return (
                                    <li
                                        key={`${l.entryType}-${l.operationId ?? i}`}
                                        className={cx(
                                            'sf-enter grid grid-cols-[minmax(0,1fr)_auto] @2xl/ctab:grid-cols-[120px_minmax(0,1fr)_130px_100px_110px] items-center gap-x-4 gap-y-1.5 border-b border-line-2 px-4 py-3.5 min-h-16 md:px-6',
                                            'transition-colors duration-150 hover:bg-ghost',
                                        )}
                                        style={{ transitionDelay: `${i * 40}ms` }}
                                    >
                                        <span className="order-3 @2xl/ctab:order-none"><span className="inline-flex rounded-[5px] border border-line-strong px-2 py-[3px] font-mono text-[9.5px] font-semibold uppercase tracking-[0.12em] text-ink-2">{w.from}</span></span>
                                        <span className="min-w-0 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                                            <span className="text-[13.5px] font-semibold text-ink">{w.title}</span>
                                            <span className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-faint">{w.meta}</span>
                                        </span>
                                        <span className="justify-self-end"><Money amount={l.total} tone="ink" /></span>
                                        <span className="order-4 @2xl/ctab:order-none"><StatusChip word={w.state} size="sm" /></span>
                                        <span className="order-5 col-span-2 @2xl/ctab:col-span-1 @2xl/ctab:order-none text-right">
                                            {can.approve && (
                                                <ActionButton variant="link" size="sm" onClick={() => shell.open('desk')} className="max-md:min-h-11 uppercase font-mono tracking-[0.12em] text-[11px]" trailing={<i className="fa-solid fa-arrow-right text-[9px]" aria-hidden="true" />}>
                                                    The desk
                                                </ActionButton>
                                            )}
                                        </span>
                                    </li>
                                );
                            })}
                        </ul>
                    </div>
                ))}
            </section>
            </div>
        </div>
    );
}
