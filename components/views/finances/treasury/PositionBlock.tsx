import React from 'react';
import { Banner, CommitBar, Money, MonoLabel } from '../../../shared/ui';
import type { FinancePosition } from '../../../../types';
import type { FinanceReadState } from '../useFinanceRead';
import { SkeletonBar, Unavailable } from '../shell/states';
import { ARCHIVED_MONEY_WORDS, archivedHeldOf } from '../accounts/archivedMoney';

/**
 * 1b — the Treasury's focal point: what the org can spend right now (held − committed), drawn first and large, with
 * HELD and COMMITTED beside it and the committed hatch under it. COMMITTED opens the Committed page (a zero commitment
 * is plain text: there is nothing to open). A figure that could not be read says so; nothing here is ever a zero for
 * "could not tell". When available cannot be worked out but HELD was read, HELD keeps the focal place. While an
 * archived account still holds money (v15 data), a line under the figures says how much: it is counted in HELD until a
 * signed entry moves it or writes it off, and a treasurer is offered the way there.
 */
export default function PositionBlock({ read, onRetry, onOpenCommitted, onOpenAccounts }: {
    read: FinanceReadState<FinancePosition>;
    onRetry: () => Promise<void>;
    onOpenCommitted: () => void;
    /** Accounts & rules, where the archived money is moved or written off (finance:manage only; absent, no link). */
    onOpenAccounts?: () => void;
}) {
    if (read.status === 'loading') {
        return (
            <div role="status" aria-label="Loading the position" className="flex flex-col gap-4">
                <SkeletonBar className="h-3 w-32" />
                <SkeletonBar className="h-12 w-72 max-w-full" />
                <SkeletonBar className="h-3 w-56" />
                <SkeletonBar className="h-2 w-full" />
            </div>
        );
    }
    const p = read.status === 'ok' ? read.data : null;
    const available = p?.available.state === 'ok' ? p.available.data : null;
    const held = p?.held.state === 'ok' ? p.held.data.total : null;
    const committed = p?.committed.state === 'ok' ? p.committed.data.total : null;
    const archived = p?.held.state === 'ok' ? archivedHeldOf(p.held.data.accounts) : null;
    const archivedLine = archived && (
        // The sentence on its own line, the way there under it: the narrow column never squeezes the two together.
        <Banner tone="warn" variant="boxed" className="mt-3 animate-rise" data-testid="held-archived" role={undefined} icon={<i className="fa-solid fa-box-archive" />}
            title={ARCHIVED_MONEY_WORDS.treasuryLine(archived)}>
            {onOpenAccounts && (
                <button
                    type="button"
                    onClick={onOpenAccounts}
                    className="group inline-flex items-center gap-1.5 rounded-sm font-semibold text-accent outline-hidden transition-colors duration-150 hover:text-accent-hover focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line max-md:min-h-11"
                    data-testid="held-archived-open"
                >
                    {ARCHIVED_MONEY_WORDS.treasuryAction(archived)}
                    <i className="fa-solid fa-arrow-right text-[9px] transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden="true" />
                </button>
            )}
        </Banner>
    );
    if (held === null) {
        return (
            <div>
                <MonoLabel as="h2" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">Available to spend</MonoLabel>
                <Unavailable what="the position" onRetry={onRetry} className="mt-3" />
            </div>
        );
    }
    if (available === null || committed === null) {
        return (
            <div data-position="" className="min-w-0">
                <MonoLabel as="h2" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">Held</MonoLabel>
                <div className="mt-2.5">
                    <Money amount={held} size="hero" tone="ink" data-testid="held-figure" />
                </div>
                {archivedLine}
                <Unavailable what="what is available" onRetry={onRetry} className="mt-3" />
            </div>
        );
    }
    const over = available < 0;
    return (
        <div data-position="" className="min-w-0">
            <MonoLabel as="h2" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">Available to spend</MonoLabel>
            <div className="mt-2.5">
                <Money amount={available} size="hero" tone={over ? 'risk' : 'ink'} data-testid="available-figure" />
            </div>
            {/* Each part carries its separator in front, in a gutter the line clips at its left edge: the dot shows only
                between two parts on one line, never trailing a line when Committed wraps under Held. */}
            <p className="mt-2 -mx-1 overflow-hidden px-1 py-1 font-mono text-[11.5px] uppercase tracking-[0.1em]">
                <span className="-ml-6 flex flex-wrap items-baseline gap-y-1">
                    <span className={SEP_PART}>
                        <span className="text-faint">Held</span>
                        <Money amount={held} size="inline" tone="ink" />
                    </span>
                    <span className={SEP_PART}>
                        {committed > 0 ? (
                            <button
                                type="button"
                                onClick={onOpenCommitted}
                                className="group inline-flex items-baseline gap-2 rounded-sm uppercase tracking-[0.1em] text-accent outline-hidden transition-colors duration-150 hover:text-accent-hover focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line max-md:min-h-11"
                            >
                                <span>Committed</span>
                                <Money amount={committed} size="inline" tone="accent" />
                                <i className="fa-solid fa-arrow-right text-[9px] transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden="true" />
                            </button>
                        ) : (
                            <span className="inline-flex items-baseline gap-2" data-testid="committed-none">
                                <span className="text-faint">Committed</span>
                                <Money amount={0} size="inline" tone="ink" />
                            </span>
                        )}
                    </span>
                </span>
            </p>
            <CommitBar free={available} promised={committed} className="mt-3" />
            {over && <p className="mt-2.5 text-[12.5px] text-risk">More is promised than the treasury holds.</p>}
            {archivedLine}
        </div>
    );
}

/** A part of the held line, its separator dot centred in a 24px gutter in front; the line starts 24px early, so the first dot on each row is clipped. */
const SEP_PART = "inline-flex items-baseline gap-2 before:w-6 before:-mr-2 before:shrink-0 before:text-center before:text-trace before:content-['·']";
