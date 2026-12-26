import React from 'react';
import { ActionButton } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useFormatDate } from '../../../../contexts/AuthContext';
import type { TreasuryAccount } from '../../../../types';
import type { FinanceCheckAlt, FinanceChecks } from '../../../../lib/treasuryStatements';
import type { FinanceReadState } from '../useFinanceRead';
import { SkeletonBar, Unavailable } from '../shell/states';
import { lastStatementLine } from './statementWords';
import SectionHead from '../../../shared/ui/surface/SectionHead';

/**
 * 1b's rail — where the aUEC actually sits: each in-game alt with what it holds against the ledger. The figures above are
 * records of what members and officers said happened in game; the alts are the money. Each alt shows its last statement
 * (one statement per alt), which anyone reading the Treasury may open, and File a statement for finance:manage only. An
 * account with no alt named says so: it cannot be stated until one is named (Accounts & rules).
 */
function LastStatement({ alt, onOpen }: { alt: FinanceCheckAlt; onOpen: (id: string) => void }) {
    const fmt = useFormatDate();
    const line = lastStatementLine(alt.last, (iso) => fmt.date(iso));
    const body = (
        <>
            <i
                className={cx('fa-solid fa-clipboard-check text-[11px]', line.tone === 'ok' ? 'text-ok' : line.tone === 'warn' ? 'text-warn' : 'text-faint')}
                aria-hidden="true"
            />
            <span className="min-w-0">
                <span className="block font-mono text-[10.5px] font-semibold uppercase leading-[1.2] tracking-[0.06em] text-ink-2 tabular-nums">{line.lead}</span>
                {line.state && (
                    <span className="mt-1 block font-mono text-[10px] uppercase leading-[1.3] tracking-[0.06em] text-mute tabular-nums">
                        {line.tone === 'ok' ? <>Agreed to the <span className="normal-case">aUEC</span></> : line.state}
                    </span>
                )}
            </span>
        </>
    );
    const box = 'flex w-full items-center gap-2.5 rounded-lg border border-line-strong px-[11px] py-2.5 text-left';
    if (!alt.last) return <div className={box} data-last-statement="">{body}</div>;
    const id = alt.last.id;
    return (
        <button
            type="button"
            onClick={() => onOpen(id)}
            aria-label={`${line.lead}${line.state ? `, ${line.state}` : ''}. Open the statement for ${alt.handle}`}
            data-last-statement=""
            className={cx(box, 'max-md:min-h-11 transition-[border-color,background-color] duration-150 hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line')}
        >
            {body}
        </button>
    );
}

function AltBlock({ alt, canFile, onFile, onOpenStatement }: {
    alt: FinanceCheckAlt;
    canFile: boolean;
    onFile: (alt: FinanceCheckAlt) => void;
    onOpenStatement: (id: string) => void;
}) {
    return (
        <li className="flex flex-col gap-2" data-real-account-alt={alt.handleKey}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <span className="min-w-0 break-all font-mono text-[12.5px] font-semibold tracking-[0.04em] text-accent select-all">{alt.handle}</span>
                <span className="min-w-0 text-[12px] text-mute">{alt.accounts.map((a) => a.name).join(' · ')}</span>
            </div>
            <LastStatement alt={alt} onOpen={onOpenStatement} />
            {canFile && (
                <ActionButton
                    variant="ghost"
                    size="sm"
                    className="self-start max-md:min-h-11"
                    onClick={() => onFile(alt)}
                    aria-label={`File a statement for ${alt.handle}`}
                    data-testid="file-statement"
                >
                    File a statement
                </ActionButton>
            )}
        </li>
    );
}

export default function RealAccount({ accounts, checks, onRetry, canFile, onFile, onOpenStatement }: {
    accounts: TreasuryAccount[];
    checks: FinanceReadState<FinanceChecks>;
    onRetry: () => Promise<void>;
    canFile: boolean;
    onFile: (alt: FinanceCheckAlt) => void;
    onOpenStatement: (id: string) => void;
}) {
    const active = accounts.filter((a) => a.isActive);
    const block = checks.status === 'ok' ? checks.data.alts : null;
    const alts = block?.state === 'ok' ? block.data : null;
    if (active.length === 0 && (!alts || alts.length === 0)) return null;
    const unnamed = active.filter((a) => !a.gameHandle);
    return (
        <div data-real-account="">
            <SectionHead title="The real account" />
            {alts && alts.length > 0 && (
                <p className="mt-2.5 text-[12px] leading-[1.55] text-mute">
                    Everything above is a record of claims about {alts.length === 1
                        ? <><span className="font-mono font-medium text-accent">{alts[0].handle}</span>, the org&apos;s in-game alt</>
                        : "the org's in-game alts"}. The app can&apos;t read the game, so the only test is an officer typing what the alt holds.
                </p>
            )}
            {alts ? (
                alts.length > 0 && (
                    <ul className="mt-3 flex flex-col gap-4">
                        {alts.map((alt) => <AltBlock key={alt.handleKey} alt={alt} canFile={canFile} onFile={onFile} onOpenStatement={onOpenStatement} />)}
                    </ul>
                )
            ) : (
                <>
                    {/* No figures yet: the accounts and their alts still say where the money sits. */}
                    <ul className="mt-3 flex flex-col gap-1.5">
                        {active.filter((a) => a.gameHandle).map((a) => (
                            <li key={a.id} className="flex items-baseline justify-between gap-3 text-[12.5px]">
                                <span className="truncate text-mute">{a.name}</span>
                                <span className="font-mono font-semibold tracking-[0.04em] text-accent select-all">{a.gameHandle}</span>
                            </li>
                        ))}
                    </ul>
                    {checks.status === 'loading'
                        ? <SkeletonBar className="mt-3 h-[52px] w-full" />
                        : <Unavailable what="the statements" onRetry={onRetry} className="mt-2" />}
                </>
            )}
            {unnamed.length > 0 && (
                <ul className="mt-3 flex flex-col gap-1.5">
                    {unnamed.map((a) => (
                        <li key={a.id} className="flex items-baseline justify-between gap-3 text-[12.5px]">
                            <span className="truncate text-mute">{a.name}</span>
                            <span className="font-mono text-[11px] uppercase tracking-[0.1em] text-faint">Not named</span>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
