import React, { useMemo, useState } from 'react';
import { ActionButton, Money, MonoLabel, StatusChip } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import type { FinanceBooks, TreasuryAccount } from '../../../../types';
import { formatAuec } from '../../../../lib/money';
import { prefersReducedMotion } from '../../../../lib/motion';
import type { FinancePageProps } from '../registry/types';
import { financeQuery, useFinanceRead } from '../useFinanceRead';
import { SkeletonBar, Unavailable } from '../shell/states';
import { FINANCE_BODY } from '../shell/financePages';
import { ACCOUNT_GLYPH, ACCOUNT_TYPE_WORD } from '../ledger/ledgerWords';
import { landBooks } from './accountsModel';
import { ARCHIVED_MONEY_WORDS, holdsArchivedMoney } from './archivedMoney';
import AccountDialog from './AccountDialog';
import AccountFields from './AccountFields';
import MoveFundsDialog from './MoveFundsDialog';
import AdjustmentDialog from './AdjustmentDialog';
import WhoSeesTheMoney from './WhoSeesTheMoney';
import Categories from './Categories';
import ServiceFees from './ServiceFees';
import RulePanel from './RulePanel';

/**
 * Accounts & rules (finance:manage; the shell gates the page) — archetype E, a settings page that leads with what it
 * governs: the accounts and their balances, first and large (the treasury's held figure over one row per account, its
 * alt and its share of what is held), then who sees the money (1m) and the nine categories (1f), each a headed panel.
 * The page's own controls: New account, Move funds (two active accounts or more), Record an adjustment (an active
 * account), and on each row Edit, Name the alt (an account with none) and Archive (refused in words while it holds
 * money or sits below zero: Move funds is offered instead, out of it or into it). An archived account that still holds
 * money (v15 data) is drawn above the Archived fold with its two ways out, Move the balance and Write it off, each one
 * signed ledger entry; an archived account at zero is kept under Archived.
 */
type Dialog =
    | { kind: 'new' }
    | { kind: 'move'; from?: number; to?: number }
    | { kind: 'adjust' }
    | { kind: 'moveArchived'; account: TreasuryAccount }
    | { kind: 'writeOff'; account: TreasuryAccount };

const words = (e: unknown): string => (e instanceof Error ? e.message : '').replace(/\s*\(ref: [^)]*\)\s*$/, '').trim() || 'Try again.';

/** How long an archived row takes to leave before the re-read moves it to the Archived group. */
const LEAVE_MS = 200;

export default function AccountsPage({ shell }: FinancePageProps) {
    const { rpcAction } = useData();
    const { addToast, confirm } = useNotification();
    const { accounts, position, refresh, refreshKey } = shell;
    const books = useFinanceRead<FinanceBooks>(financeQuery('finance_books'), landBooks, refreshKey);
    const [dialog, setDialog] = useState<Dialog | null>(null);
    // Lane 7: the account open in its row for editing, and whether its alt takes the focus ("Name the alt").
    const [opened, setOpened] = useState<{ id: number; focusAlt: boolean } | null>(null);
    const edit = (a: TreasuryAccount) => (focusAlt: boolean) => setOpened({ id: a.id, focusAlt });
    const fields = (a: TreasuryAccount) => opened?.id === a.id && (
        <li className="animate-rise">
            <AccountFields account={a} focusAlt={opened.focusAlt} onSaved={() => { void refresh(); }} onClose={() => setOpened(null)} />
        </li>
    );
    const [archiving, setArchiving] = useState<number | null>(null);
    const [leaving, setLeaving] = useState<number | null>(null);

    const active = useMemo(() => accounts.filter((a) => a.isActive).sort((a, b) => b.balanceCached - a.balanceCached), [accounts]);
    const archived = useMemo(() => accounts.filter((a) => !a.isActive && a.balanceCached === 0), [accounts]);
    // Archived with money still on it (v15 data): drawn on its own, counted, with its two ways out.
    const archivedHolding = useMemo(() => accounts.filter((a) => holdsArchivedMoney({ isActive: a.isActive, balance: a.balanceCached })), [accounts]);
    const held = position.read.status === 'ok' && position.read.data.held.state === 'ok' ? position.read.data.held.data.total : null;
    // Each bar is the account's share of what is held; with held unknown (or nothing held) there is no bar to draw.
    const shareOf = (a: TreasuryAccount): number | null => (held !== null && held > 0 ? Math.min(1, Math.max(0, a.balanceCached) / held) : null);
    const done = () => { setDialog(null); void refresh(); };

    const archive = async (a: TreasuryAccount) => {
        if (archiving !== null) return;
        if (a.balanceCached !== 0) {
            // Refused before the call, in the server's words, with the way out offered when there is one: money moves
            // out of an account that holds some, and into one that sits below zero.
            const below = a.balanceCached < 0;
            if (active.length < 2) {
                addToast('Not archived', null, '', { variant: 'info', description: below ? 'Bring it back to zero first.' : 'Move its balance out first.' });
                return;
            }
            const figure = formatAuec(Math.abs(a.balanceCached)) ?? '';
            const move = await confirm({
                title: below ? `${a.name} is ${figure} aUEC below zero` : `${a.name} holds ${figure} aUEC`,
                message: below ? 'Move funds into it first.' : 'Move its balance out first.',
                confirmText: 'Move funds',
                variant: 'info',
            });
            if (move) setDialog(below ? { kind: 'move', to: a.id } : { kind: 'move', from: a.id });
            return;
        }
        const ok = await confirm({ title: `Archive ${a.name}?`, message: 'Its history stays on the ledger.', confirmText: 'Archive', variant: 'warning' });
        if (!ok) return;
        setArchiving(a.id);
        try {
            await rpcAction('finance:archive_account', { accountId: a.id });
            addToast('Archived', null, '', { variant: 'success', description: a.name });
            // The row fades out where it stood, then the re-read files it under Archived.
            setLeaving(a.id);
            if (prefersReducedMotion()) void refresh();
            else window.setTimeout(() => { void refresh(); }, LEAVE_MS);
        } catch (err) {
            addToast('Not archived', null, '', { variant: 'error', description: words(err) });
        } finally {
            setArchiving(null);
        }
    };

    return (
        <div className="@container/fin flex-1 min-h-0 overflow-y-auto overscroll-contain" data-finance-page="accounts">
            <div className={`flex flex-col gap-4 px-4 py-5 md:gap-5 md:px-6 md:py-7 ${FINANCE_BODY}`}>
                <RulePanel
                    id="accounts"
                    icon="fa-vault"
                    title="Accounts"
                    count={active.length}
                    rightClassName="max-sm:w-full"
                    right={(
                        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:justify-end">
                            <AccountActions active={active.length} onAdjust={() => setDialog({ kind: 'adjust' })} onNew={() => setDialog({ kind: 'new' })} onMove={() => setDialog({ kind: 'move' })} />
                        </div>
                    )}
                >
                    <div className="flex flex-wrap items-end gap-x-6 gap-y-4">
                        <div className="mr-auto min-w-0">
                            <MonoLabel as="p" size="xs" tone="faint" weight="semibold" className="tracking-[0.16em]">
                                {archivedHolding.length > 0 ? ARCHIVED_MONEY_WORDS.heldAcross(active.length, archivedHolding.length)
                                    : active.length === 0 ? 'Held' : active.length === 1 ? 'Held in one account' : `Held across ${active.length} accounts`}
                            </MonoLabel>
                            <div className="mt-2.5" data-testid="accounts-held">
                                {position.read.status === 'loading'
                                    ? <SkeletonBar className="h-12 w-64 max-w-full" />
                                    : held !== null
                                        ? <Money amount={held} size="hero" tone="ink" />
                                        : <Unavailable what="what the treasury holds" onRetry={position.retry} />}
                            </div>
                        </div>
                    </div>

                    <ul className="mt-6 overflow-hidden rounded-xl border border-line bg-panel-2 divide-y divide-line-2" data-testid="accounts-list">
                        {active.map((a, i) => (
                            <React.Fragment key={a.id}>
                            <AccountRow
                                account={a}
                                index={i}
                                share={shareOf(a)}
                                lead={i === 0}
                                leaving={leaving === a.id}
                                onEdit={edit(a)}
                                onArchive={() => { void archive(a); }}
                                archiving={archiving === a.id}
                            />
                            {fields(a)}
                            </React.Fragment>
                        ))}
                    </ul>

                    {archivedHolding.length > 0 && (
                        <section aria-labelledby="archived-holding-title" className="mt-5 overflow-hidden rounded-xl border border-warn/35 bg-warn/5 animate-rise" data-testid="accounts-archived-holding">
                            <header className="flex items-start gap-3 border-b border-warn/25 px-4 py-3.5">
                                <i className="fa-solid fa-box-archive mt-[3px] text-[13px] text-warn" aria-hidden="true" />
                                <div className="min-w-0">
                                    <h3 id="archived-holding-title" className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-warn">{ARCHIVED_MONEY_WORDS.panelTitle}</h3>
                                    <p className="mt-1 text-[12.5px] leading-[1.5] text-mute">{ARCHIVED_MONEY_WORDS.panelLead(archivedHolding.map((a) => a.balanceCached))}</p>
                                </div>
                            </header>
                            <ul className="divide-y divide-warn/20">
                                {archivedHolding.map((a, i) => (
                                    <React.Fragment key={a.id}>
                                    <ArchivedHoldingRow
                                        account={a}
                                        index={i}
                                        canMove={a.balanceCached > 0 && active.length > 0}
                                        onMove={() => setDialog({ kind: 'moveArchived', account: a })}
                                        onWriteOff={() => setDialog({ kind: 'writeOff', account: a })}
                                        onEdit={edit(a)}
                                    />
                                    {fields(a)}
                                    </React.Fragment>
                                ))}
                            </ul>
                        </section>
                    )}

                    {archived.length > 0 && (
                        <details className="group mt-4" data-testid="accounts-archived">
                            <summary className="inline-flex cursor-pointer list-none items-center gap-2 rounded-sm font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-mute outline-hidden hover:text-ink focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line max-md:min-h-11">
                                <i className="fa-solid fa-chevron-right text-[9px] transition-transform duration-150 group-open:rotate-90" aria-hidden="true" />
                                {`Archived · ${archived.length}`}
                            </summary>
                            <ul className="mt-2.5 overflow-hidden rounded-xl border border-line divide-y divide-line-2">
                                {archived.map((a, i) => (
                                    <React.Fragment key={a.id}>
                                        <AccountRow account={a} index={i} share={null} lead={false} leaving={false} onEdit={edit(a)} archiving={false} />
                                        {fields(a)}
                                    </React.Fragment>
                                ))}
                            </ul>
                        </details>
                    )}
                </RulePanel>

                <WhoSeesTheMoney books={books} onSaved={() => { void books.retry(); }} />

                <ServiceFees books={books} accounts={accounts} onSaved={() => { void books.retry(); }} />

                <Categories />
            </div>

            {dialog?.kind === 'new' && <AccountDialog onClose={() => setDialog(null)} onDone={done} />}
            {dialog?.kind === 'move' && <MoveFundsDialog accounts={active} from={dialog.from} to={dialog.to} held={held} onClose={() => setDialog(null)} onDone={done} />}
            {dialog?.kind === 'adjust' && <AdjustmentDialog accounts={active} onClose={() => setDialog(null)} onDone={done} />}
            {dialog?.kind === 'moveArchived' && <MoveFundsDialog accounts={active} archived={dialog.account} held={held} onClose={() => setDialog(null)} onDone={done} />}
            {dialog?.kind === 'writeOff' && <AdjustmentDialog accounts={[]} writeOff={dialog.account} held={held} onClose={() => setDialog(null)} onDone={done} />}
        </div>
    );
}

/** New account, Record an adjustment (an active account) and Move funds (two or more), in the panel's head (on a phone, a row of their own with the primary across it). */
function AccountActions({ active, onAdjust, onNew, onMove }: { active: number; onAdjust: () => void; onNew: () => void; onMove: () => void }) {
    return (
        <>
            {active > 0 && (
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={onAdjust} icon={<i className="fa-solid fa-scale-unbalanced text-[10px]" aria-hidden="true" />} data-testid="adjust-open">
                    Record an adjustment
                </ActionButton>
            )}
            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={onNew} icon={<i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />} data-testid="account-new">
                New account
            </ActionButton>
            {active > 1 && (
                <ActionButton variant="primary" size="sm" className="max-md:min-h-11 max-sm:order-first max-sm:col-span-2" onClick={onMove} icon={<i className="fa-solid fa-right-left text-[10px]" aria-hidden="true" />} data-testid="move-open">
                    Move funds
                </ActionButton>
            )}
        </>
    );
}

function ShareBar({ share, lead, index, className = '' }: { share: number; lead: boolean; index: number; className?: string }) {
    return (
        <span aria-hidden="true" className={cx('h-[5px] overflow-hidden rounded-full bg-well', className)} data-share={Math.round(share * 100)}>
            <span className={cx('sf-dial-x block h-full rounded-full', lead ? 'bg-accent' : 'bg-accent/45')} style={{ width: `${Math.max(2, Math.round(share * 100))}%`, animationDelay: `${120 + index * 60}ms` }} />
        </span>
    );
}

function AccountRow({ account: a, index, share, lead, leaving, onEdit, onArchive, archiving }: {
    account: TreasuryAccount;
    index: number;
    /** Its share of what is held, 0 to 1; null draws no bar (held unknown, or an archived row). */
    share: number | null;
    lead: boolean;
    leaving: boolean;
    onEdit: (focusAlt: boolean) => void;
    onArchive?: () => void;
    archiving: boolean;
}) {
    return (
        <li
            className={cx(
                'sf-enter group/acct grid grid-cols-[36px_minmax(0,1fr)_auto] items-start gap-x-3.5 px-4 py-4 transition-[background-color,opacity,transform] duration-200 hover:bg-ghost/60',
                '@3xl/fin:grid-cols-[36px_minmax(0,1.3fr)_minmax(0,1fr)_auto_112px_auto] @3xl/fin:items-center @3xl/fin:gap-x-5',
                !a.isActive && 'opacity-80',
                leaving && 'pointer-events-none -translate-y-1 opacity-0',
            )}
            style={{ '--sf-stagger': `${Math.min(index, 8) * 40}ms` } as React.CSSProperties}
            data-account={a.id}
            data-leaving={leaving || undefined}
        >
            <span aria-hidden="true" className={cx('inline-flex size-9 items-center justify-center rounded-[10px]', lead ? 'bg-accent-soft text-accent' : 'bg-well text-mute')}>
                <i className={cx('fa-solid text-[13px]', ACCOUNT_GLYPH[a.type])} />
            </span>
            <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <span className="break-words text-[15px] font-semibold leading-[1.3] text-ink">{a.name}</span>
                    <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-dim">{ACCOUNT_TYPE_WORD[a.type]}</span>
                    {!a.isActive && <StatusChip word="Archived" size="sm" />}
                </p>
                {a.description && <p className="mt-1 line-clamp-2 text-[12.5px] leading-[1.45] text-mute">{a.description}</p>}
                <div className="mt-1.5 @3xl/fin:hidden"><Alt account={a} onName={() => onEdit(true)} /></div>
            </div>
            <div className="hidden min-w-0 @3xl/fin:block"><Alt account={a} onName={() => onEdit(true)} wide /></div>
            <div className="flex flex-col items-end gap-1.5 @3xl/fin:contents">
                <Money amount={a.balanceCached} size="row" tone={a.balanceCached < 0 ? 'risk' : 'ink'} className="@3xl/fin:justify-self-end" />
                {share !== null
                    ? (
                        <>
                            {/* Under the figure while the row is narrow (from a tablet up), in its own column once it is wide. */}
                            <ShareBar share={share} lead={lead} index={index} className="hidden w-[88px] @md/fin:block @3xl/fin:hidden" />
                            <ShareBar share={share} lead={lead} index={index} className="hidden w-full @3xl/fin:block" />
                        </>
                    )
                    : <span aria-hidden="true" className="hidden @3xl/fin:block" />}
                <span className="mt-0.5 flex flex-wrap justify-end gap-x-4 transition-opacity duration-150 @3xl/fin:mt-0 @3xl/fin:justify-self-end @3xl/fin:pointer-fine:opacity-0 @3xl/fin:pointer-fine:group-hover/acct:opacity-100 @3xl/fin:pointer-fine:group-focus-within/acct:opacity-100">
                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => onEdit(false)} aria-label={`Edit ${a.name}`} data-testid="account-edit">Edit</ActionButton>
                    {onArchive && a.isActive && (
                        // Archive is the row's quiet action: muted, the risk colour only under the pointer or focus.
                        <ActionButton variant="link" size="sm" className="max-md:min-h-11 font-medium text-mute! hover:text-risk! focus-visible:text-risk!" onClick={onArchive} loading={archiving} aria-label={`Archive ${a.name}`} data-testid="account-archive">Archive</ActionButton>
                    )}
                </span>
            </div>
        </li>
    );
}

/**
 * An archived account that still holds money: what it holds, its two ways out (each one signed ledger entry), and what
 * any archived row offers (Edit, Name the alt), so nothing the Archived fold gave it is lost while it is drawn here.
 */
function ArchivedHoldingRow({ account: a, index, canMove, onMove, onWriteOff, onEdit }: {
    account: TreasuryAccount;
    index: number;
    /** Money out into an active account: only a positive balance, and only with an active account to take it. */
    canMove: boolean;
    onMove: () => void;
    onWriteOff: () => void;
    onEdit: (focusAlt: boolean) => void;
}) {
    return (
        <li
            className="sf-enter grid grid-cols-[36px_minmax(0,1fr)] items-center gap-x-3.5 gap-y-3 px-4 py-4 @3xl/fin:grid-cols-[36px_minmax(0,1fr)_auto_auto] @3xl/fin:gap-x-5"
            style={{ '--sf-stagger': `${Math.min(index, 8) * 40}ms` } as React.CSSProperties}
            data-account={a.id}
            data-testid="archived-holding-row"
        >
            <span aria-hidden="true" className="inline-flex size-9 items-center justify-center rounded-[10px] bg-warn/12 text-warn">
                <i className={cx('fa-solid text-[13px]', ACCOUNT_GLYPH[a.type])} />
            </span>
            <div className="min-w-0">
                <p className="break-words text-[15px] font-semibold leading-[1.3] text-ink">{a.name}</p>
                <div className="mt-1.5"><Alt account={a} onName={() => onEdit(true)} /></div>
            </div>
            <Money amount={a.balanceCached} size="row" tone={a.balanceCached < 0 ? 'risk' : 'ink'} className="col-start-2 @3xl/fin:col-start-auto @3xl/fin:justify-self-end" />
            <span className="col-span-2 flex flex-wrap items-center justify-end gap-x-4 gap-y-2 @3xl/fin:col-span-1">
                <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => onEdit(false)} aria-label={`Edit ${a.name}`} data-testid="account-edit">Edit</ActionButton>
                {canMove && (
                    <ActionButton variant="primary" size="sm" className="max-md:min-h-11" onClick={onMove} icon={<i className="fa-solid fa-right-left text-[10px]" aria-hidden="true" />} aria-label={`${ARCHIVED_MONEY_WORDS.move} of ${a.name}`} data-testid="archived-move">
                        {ARCHIVED_MONEY_WORDS.move}
                    </ActionButton>
                )}
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={onWriteOff} icon={<i className="fa-solid fa-eraser text-[10px]" aria-hidden="true" />} aria-label={`${ARCHIVED_MONEY_WORDS.writeOff}: ${a.name}`} data-testid="archived-write-off">
                    {ARCHIVED_MONEY_WORDS.writeOff}
                </ActionButton>
            </span>
        </li>
    );
}

function Alt({ account, onName, wide = false }: { account: TreasuryAccount; onName: () => void; wide?: boolean }) {
    if (account.gameHandle) {
        return (
            <span className="inline-flex min-w-0 items-center gap-2 font-mono text-[12px] text-ink-2" data-testid={wide ? 'account-alt-name-wide' : 'account-alt-name'}>
                <i className="fa-solid fa-user-astronaut text-[11px] text-faint" aria-hidden="true" />
                <span className="truncate">{account.gameHandle}</span>
            </span>
        );
    }
    if (!account.isActive) return <span className="font-mono text-[11px] uppercase tracking-[0.1em] text-dim">No alt named</span>;
    return (
        <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={onName} icon={<i className="fa-solid fa-user-astronaut text-[10px]" aria-hidden="true" />} data-testid={wide ? 'account-name-alt-wide' : 'account-name-alt'}>
            Name the alt
        </ActionButton>
    );
}
