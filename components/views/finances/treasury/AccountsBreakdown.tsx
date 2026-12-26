import React from 'react';
import { Money, MonoLabel, StatusChip } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import type { FinancePosition, TreasuryAccount, TreasuryHeldAccount } from '../../../../types';
import type { FinanceReadState } from '../useFinanceRead';
import { SkeletonBar, Unavailable } from '../shell/states';
import { ACCOUNT_GLYPH } from '../ledger/ledgerWords';

/**
 * 1b — where the held figure sits: one row per account (glyph, name, balance, its share of held). Every account with
 * money is held, an archived one included and flagged; a reserve is flagged and stays inside available. An archived
 * account with nothing on it is left out (it holds nothing to show). The share bars draw only where the column has room
 * for them (300px), so a name is never broken mid-word to fit a bar.
 */
export default function AccountsBreakdown({ read, accounts, onRetry, onOpenAccount }: {
    read: FinanceReadState<FinancePosition>;
    accounts: TreasuryAccount[];
    onRetry: () => Promise<void>;
    onOpenAccount: (accountId: number) => void;
}) {
    if (read.status === 'loading') {
        return (
            <div role="status" aria-label="Loading the accounts" className="flex flex-col gap-3.5">
                <SkeletonBar className="h-3 w-40" />
                {['a', 'b', 'c'].map((k) => <SkeletonBar key={k} className="h-4 w-full" />)}
            </div>
        );
    }
    const held = read.status === 'ok' && read.data.held.state === 'ok' ? read.data.held.data : null;
    if (!held) {
        return (
            <div>
                <MonoLabel as="h2" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">Across the accounts</MonoLabel>
                <Unavailable what="the accounts" onRetry={onRetry} className="mt-3" />
            </div>
        );
    }
    const rows: TreasuryHeldAccount[] = held.accounts
        .filter((a) => a.isActive || a.balance !== 0)
        .sort((a, b) => Number(b.isActive) - Number(a.isActive) || b.balance - a.balance);
    const top = Math.max(1, ...rows.map((a) => Math.max(0, a.balance)));
    const description = new Map(accounts.map((a) => [a.id, a.description ?? null] as const));
    return (
        <div data-accounts-breakdown="" className="@container min-w-0">
            <MonoLabel as="h2" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">
                {rows.length === 1 ? 'In one account' : `Across ${rows.length} accounts`}
            </MonoLabel>
            <ul className="mt-3.5 flex flex-col">
                {rows.map((a, i) => (
                    <li key={a.id} className="sf-enter" style={{ transitionDelay: `${i * 40}ms` }}>
                        <button
                            type="button"
                            onClick={() => onOpenAccount(a.id)}
                            title={description.get(a.id) ?? undefined}
                            className="group grid w-full grid-cols-[18px_minmax(0,1fr)_auto] sm:@min-[300px]:grid-cols-[18px_minmax(0,1fr)_auto_56px] items-center gap-x-3 rounded-md px-1.5 -mx-1.5 py-[7px] text-left transition-colors duration-150 hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line max-md:min-h-11"
                            aria-label={`${a.name}, open its ledger`}
                        >
                            <i className={cx('fa-solid text-[12px] text-center', ACCOUNT_GLYPH[a.type], i === 0 && a.isActive ? 'text-accent' : 'text-faint')} aria-hidden="true" />
                            <span className="min-w-0 flex flex-col">
                                <span className="line-clamp-2 break-words text-[13.5px] leading-[1.3] font-semibold text-ink">{a.name}</span>
                                {(a.type === 'reserve' || !a.isActive) && (
                                    <span className="flex items-center gap-1.5">
                                        {a.type === 'reserve' && <MonoLabel size="xs" tone="dim">Reserve</MonoLabel>}
                                        {!a.isActive && <StatusChip word="Archived" size="sm" />}
                                    </span>
                                )}
                            </span>
                            <Money amount={a.balance} size="row" tone={a.balance < 0 ? 'risk' : 'ink'} />
                            <span aria-hidden="true" className="hidden sm:@min-[300px]:block h-[5px] overflow-hidden rounded-full bg-well">
                                <span
                                    className={cx('sf-dial-x block h-full rounded-full', i === 0 ? 'bg-accent' : 'bg-accent/45')}
                                    style={{ width: `${Math.max(2, Math.round((Math.max(0, a.balance) / top) * 100))}%`, animationDelay: `${120 + i * 60}ms` }}
                                />
                            </span>
                        </button>
                    </li>
                ))}
            </ul>
        </div>
    );
}
