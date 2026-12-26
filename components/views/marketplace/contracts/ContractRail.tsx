import React from 'react';
import { StepRail } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import type { ContractRail as Rail } from '../../../../lib/marketplaceReads';
import { railOf, type RailDates } from './contractModel';

/**
 * The contract's rail (1g, 1o "the five-state rail"): the kit StepRail's passage bar, Proposed · Accepted · In progress (n
 * of m stages) · Delivered · Complete, the step under way current. While the trade is in progress a dot beside it pulses,
 * the module's one loop (1o "Budget"), folded by both reduce rules. The same rail heads the contract and sits in each row
 * of My contracts; there (`compact`) the bar keeps no words under its steps, which a row's width cuts to nothing, and one
 * line under it says the step it stands at with its n of m.
 */
export default function ContractRail({ rail, dates, className, compact = false }: { rail: Rail; dates?: RailDates; className?: string; compact?: boolean }) {
    const view = railOf(rail, dates);
    if (compact) {
        return (
            <div className={cx('flex min-w-0 flex-col gap-1.5', className)} data-testid="contract-rail" data-rail-current={view.current || 'none'} data-pulse={view.pulse ? 'on' : 'off'}>
                <StepRail
                    variant="passage"
                    steps={view.steps}
                    current={view.current}
                    done={view.done}
                    label={view.words}
                    className="min-w-0 [&_[data-passage-words]]:hidden [&_[data-testid=passage-done-narrow]]:hidden!"
                />
                <span aria-hidden="true" className="flex min-w-0 items-center gap-2" data-testid="contract-rail-short">
                    {view.pulse && (
                        <span className="relative inline-flex size-2 shrink-0" data-testid="contract-pulse">
                            <span className="absolute inset-0 rounded-full bg-warn animate-pulse-live" />
                        </span>
                    )}
                    <span className="min-w-0 truncate font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-ink-2">{view.short}</span>
                </span>
            </div>
        );
    }
    return (
        <div className={cx('flex min-w-0 items-start gap-2.5', className)} data-testid="contract-rail" data-rail-current={view.current || 'none'} data-pulse={view.pulse ? 'on' : 'off'}>
            {view.pulse && (
                <span aria-hidden="true" className="relative mt-[-1px] inline-flex size-2.5 shrink-0" data-testid="contract-pulse">
                    <span className="absolute inset-0 rounded-full bg-warn animate-pulse-live" />
                </span>
            )}
            <StepRail
                variant="passage"
                steps={view.steps}
                current={view.current}
                done={view.done}
                label={view.words}
                className="min-w-0 flex-1 [&_[data-passage-words]>span>span]:min-w-0 [&_[data-passage-words]>span>span]:max-w-full [&_[data-passage-words]>span>span]:truncate"
            />
        </div>
    );
}
