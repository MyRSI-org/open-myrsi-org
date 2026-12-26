import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActionButton, FigureCard, Money, MonoLabel, Pager, StatusChip, useCursorPages } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useOperations } from '../../../../contexts/OperationsContext';
import type { FinanceMoney, LedgerCursor, LedgerEntry } from '../../../../types';
import { MONEY_PANEL_WORDS, ledgerEntryTitle, type LedgerRegisterItem } from '../../../../lib/ledgerSourceLine';
import { BlockSkeleton, SkeletonBar, Unavailable } from '../shell/states';
import { GLYPH_TONE, entryMeta, itemKey, moneyStateOf } from '../ledger/ledgerWords';
import { useDeskActions } from '../desk/useDeskActions';
import RecordDepositDialog from '../claim/RecordDepositDialog';
import RequestWithdrawalDialog from '../claim/RequestWithdrawalDialog';
import TreasurersLine from '../firstRun/TreasurersLine';
import type { MoneyRead } from './useMoneyRead';
import {
    isOwedPayout, isWithdrawable, memberGlyph, moneyLines, moneyRowWord, okOf, onlyClaimReference, owedSub, paidInSub, rejectionReason,
    waitingFigure, waitingSub, withdrawnLine,
} from './moneyModel';

/**
 * What the org owes the member, signed and large, then what they paid in and what waits on an officer (1c's waiting block; the figure breathes while it waits),
 * then every entry with their name on it, newest first, a rejected claim's reason inline. It is a list of obligations with states, never a spendable balance. A
 * member with nothing at all gets one line and the way to start.
 *
 * `self`: My money (`finance_my`), with Record a deposit / Request a withdrawal for the holders of
 * those permissions (under Officers only this is the member's only way in) and Withdraw on each request of their own
 * still waiting; the visibility line leads the page (MoneyPage). Otherwise an approver's view of one member (`finance_member`): the same figures, "I've
 * paid it" on each payout still owed (one call each, as on the desk), and the desk one press away from the figures
 * that send the officer there.
 */
export interface MoneySectionProps {
    read: MoneyRead<FinanceMoney>;
    self: boolean;
    /** The member's name as the roster has it (the officer's words); empty while the record is still loading. */
    subjectName: string;
    /** The page's own line (My money's who-reads-these), on the actions' row; muted left, the buttons right. */
    lead?: React.ReactNode;
}

const firstName = (name: string): string => name.trim().split(/\s+/)[0] || name;

export default function MoneySection({ read, self, subjectName, lead }: MoneySectionProps) {
    const { hasPermission, currentUser } = useAuth();
    const fmt = useFormatDate();
    const { operations } = useOperations();
    const { openFinances } = useNavActions();
    const actions = useDeskActions(read.retry);
    const [dialog, setDialog] = useState<'deposit' | 'withdraw' | null>(null);
    // Counts the viewer's own Withdraws, so a later page they pressed it on is read again too.
    const [acted, setActed] = useState(0);
    const ctx = useMemo(() => {
        const names = new Map(operations.map((o) => [o.id, o.name] as const));
        return { operationName: (uuid: string) => names.get(uuid) ?? null };
    }, [operations]);

    const state = read.state;
    if (state.status === 'loading') {
        return (
            <div className="flex flex-col gap-5" data-money-section="loading">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    {['a', 'b', 'c'].map((k) => (
                        <div key={k} className="rounded-xl border border-line bg-panel-2 px-4 py-4"><SkeletonBar className="h-3 w-24" /><SkeletonBar className="mt-3 h-7 w-32" /></div>
                    ))}
                </div>
                <BlockSkeleton rows={4} label="Loading the entries" />
            </div>
        );
    }
    if (state.status !== 'ok') {
        return <div><Unavailable what="the money" onRetry={read.retry} /></div>;
    }

    const data = state.data;
    const date = (iso: string) => fmt.date(iso);
    // Before the record has named them, the officer's words fall back to "this member", never an empty gap.
    const who = subjectName.trim() ? firstName(subjectName) : 'this member';
    const owed = okOf(data.owedToMe);
    const paidIn = okOf(data.paidIn);
    const waiting = okOf(data.waiting);
    const entries = okOf(data.entries);
    // Page 1's rows (the figures' reference line reads them); the older pages are MoneyPages' own.
    const rows: readonly LedgerEntry[] = entries ? entries.rows : [];
    const wait = waiting ? waitingFigure(waiting) : null;
    const canDeposit = self && hasPermission('finance:deposit');
    const canWithdraw = self && hasPermission('finance:withdraw_request');
    const canPay = !self && hasPermission('finance:approve');
    const waitingCount = waiting ? waiting.claims.entries + waiting.requests.entries : 0;
    const emptyLine = self ? 'Nothing with your name on it yet.' : `Nothing names ${who} yet.`;

    // Nothing owed, paid in or waiting, and no entry: one line and the way to start, never three cards of 0.
    const nothing = owed !== null && paidIn !== null && waiting !== null && entries !== null
        && owed.amount === 0 && owed.entries === 0 && paidIn.amount === 0 && paidIn.entries === 0 && waitingCount === 0
        && rows.length === 0 && entries.total === 0;
    if (nothing) {
        return (
            <div className="flex flex-col gap-4">
                {lead}
                <div className="flex flex-wrap items-center gap-x-5 gap-y-3" data-money-section="empty">
                    <p className="mr-auto flex items-center gap-2.5 text-[13.5px] text-ink-2" data-testid="money-empty">
                        <i className="fa-solid fa-wallet text-[12px] text-faint" aria-hidden="true" />
                        {emptyLine}
                    </p>
                    {canWithdraw && (
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setDialog('withdraw')} icon={<i className="fa-solid fa-arrow-up text-[10px]" aria-hidden="true" />} data-testid="money-request-withdrawal">
                            Request a withdrawal
                        </ActionButton>
                    )}
                    {canDeposit && (
                        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" onClick={() => setDialog('deposit')} icon={<i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />} data-testid="money-record-deposit">
                            Record a deposit
                        </ActionButton>
                    )}
                    {dialog === 'deposit' && <RecordDepositDialog onClose={() => setDialog(null)} onDone={() => { setDialog(null); void read.retry(); }} />}
                    {dialog === 'withdraw' && <RequestWithdrawalDialog available={null} balances={null} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void read.retry(); }} />}
                </div>
                {/* A member's first money screen says who keeps the treasury; a treasurer needs no telling. */}
                {self && !hasPermission('finance:manage') && <TreasurersLine say="keeps" className="text-[12.5px] leading-[1.6] text-mute" />}
            </div>
        );
    }

    return (
        // One row for the page's line and the actions (the line muted left, the buttons right); on a phone the buttons
        // follow the figures, so the money is the first thing read.
        <div className="@container/money flex flex-wrap items-center gap-x-4 gap-y-5" data-money-section={self ? 'self' : 'member'}>
            {lead && <div className="min-w-0 flex-1 basis-64 max-sm:order-1 max-sm:basis-full">{lead}</div>}
            {(canDeposit || canWithdraw) && (
                <div className="ml-auto flex flex-wrap justify-end gap-2 max-sm:order-3 max-sm:ml-0 max-sm:basis-full max-sm:justify-start" data-money-actions="">
                    {canWithdraw && (
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setDialog('withdraw')} icon={<i className="fa-solid fa-arrow-up text-[10px]" aria-hidden="true" />} data-testid="money-request-withdrawal">
                            Request a withdrawal
                        </ActionButton>
                    )}
                    {canDeposit && (
                        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" onClick={() => setDialog('deposit')} icon={<i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />} data-testid="money-record-deposit">
                            Record a deposit
                        </ActionButton>
                    )}
                </div>
            )}

            <div className="grid min-w-0 basis-full grid-cols-1 gap-3 max-sm:order-2 @xl/money:grid-cols-2 @3xl/money:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)_minmax(0,1fr)]" data-money-figures="">
                <FigureCard
                    focal
                    tone={owed && owed.amount > 0 ? 'ok' : 'neutral'}
                    label={self ? MONEY_PANEL_WORDS.owedToMe : `The org owes ${who}`}
                    className="@xl/money:col-span-2 @3xl/money:col-span-1"
                    figure={owed ? <Money amount={owed.amount} size="hero" sign={owed.amount > 0 ? 'signed' : 'none'} tone={owed.amount > 0 ? 'ok' : 'ink'} data-testid="money-owed" /> : <Unavailable onRetry={read.retry} />}
                    sub={owed ? owedSub(owed, date) : undefined}
                    action={canPay && owed && owed.amount > 0 ? (
                        <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => openFinances('desk')} data-testid="money-pay-everyone">
                            Pay everyone owed
                        </ActionButton>
                    ) : undefined}
                    data-testid="money-owed-card"
                />
                <FigureCard
                    label={self ? MONEY_PANEL_WORDS.paidIn : `${who === 'this member' ? 'They have' : `${who} has`} paid in`}
                    figure={paidIn ? <Money amount={paidIn.amount} size="lg" data-testid="money-paid-in" /> : <Unavailable onRetry={read.retry} />}
                    sub={paidIn ? paidInSub(paidIn) : undefined}
                />
                <FigureCard
                    tone={waitingCount > 0 ? 'warn' : 'neutral'}
                    label={MONEY_PANEL_WORDS.waiting}
                    figure={waiting && wait
                        ? <Money amount={wait.amount} size="lg" state={wait.amount > 0 ? 'pending' : 'confirmed'} tone={wait.amount > 0 ? 'warn' : 'ink'} data-testid="money-waiting" data-waiting-kind={wait.kind} />
                        : <Unavailable onRetry={read.retry} />}
                    sub={waiting && wait ? (
                        <>
                            {waitingSub(waiting, date, onlyClaimReference(rows))}
                            {wait.other && (
                                <span className="mt-1 flex flex-wrap items-baseline gap-x-1.5" data-testid="money-waiting-requests">
                                    {`${wait.other.entries.toLocaleString('en-GB')} ${wait.other.entries === 1 ? 'request' : 'requests'} ·`}
                                    <Money amount={-wait.other.amount} size="inline" sign="signed" />
                                </span>
                            )}
                        </>
                    ) : undefined}
                    action={canPay && waitingCount > 0 ? (
                        <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => openFinances('desk')} data-testid="money-open-desk">
                            On the desk
                        </ActionButton>
                    ) : undefined}
                    data-testid="money-waiting-card"
                />
            </div>

            <section aria-labelledby="money-entries-title" className="min-w-0 basis-full max-sm:order-4">
                <MonoLabel as="h4" id="money-entries-title" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">
                    {self ? MONEY_PANEL_WORDS.entries : `Every entry naming ${who}`}
                </MonoLabel>
                {!entries ? (
                    <Unavailable what="the entries" onRetry={read.retry} className="mt-2" />
                ) : entries.rows.length === 0 ? (
                    <p className="mt-2.5 text-[13px] text-mute" data-testid="money-empty">{emptyLine}</p>
                ) : (
                    <MoneyPages
                        first={entries}
                        loadPage={read.loadPage}
                        acted={acted}
                        render={(rows) => moneyLines(rows).map((item, i) => {
                            const e = item.kind === 'entry' ? item.entry : null;
                            // Paid here and waiting on the re-read: the button goes at once, the row stays.
                            const payable = canPay && e !== null && isOwedPayout(e) && !actions.leaving.has(e.id);
                            return (
                                <MoneyLine
                                    key={itemKey(item)}
                                    item={item}
                                    index={i}
                                    date={date}
                                    ctx={ctx}
                                    self={self}
                                    withdraw={self && e !== null && isWithdrawable(e, currentUser?.id ?? null)
                                        ? () => { void actions.withdrawOwn(e).then(() => setActed((n) => n + 1)); }
                                        : undefined}
                                    pay={payable && e ? () => { void actions.approveOne(e); } : undefined}
                                    paying={e !== null && actions.busy.has(e.id)}
                                    refused={e !== null ? actions.refused.get(e.id) : undefined}
                                />
                            );
                        })}
                    />
                )}
            </section>

            {self && owed && owed.amount > 0 && (
                <p className="flex basis-full items-start gap-2.5 border-t border-line-2 pt-3.5 text-[12.5px] leading-[1.5] text-ink-2 max-sm:order-4" data-testid="money-owed-note">
                    <i className="fa-solid fa-circle-info mt-[3px] text-[11px] text-info" aria-hidden="true" />
                    {MONEY_PANEL_WORDS.owedNote}
                </p>
            )}

            {dialog === 'deposit' && <RecordDepositDialog onClose={() => setDialog(null)} onDone={() => { setDialog(null); void read.retry(); }} />}
            {dialog === 'withdraw' && <RequestWithdrawalDialog available={null} balances={null} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void read.retry(); }} />}
        </div>
    );
}

/** What one line shows: its lead entry, the figure, the word, the meta, and a reason when it was turned down. */
function lineParts(item: LedgerRegisterItem, ctx: { operationName: (uuid: string) => string | null }, self: boolean) {
    switch (item.kind) {
        case 'entry': {
            const e = item.entry;
            return { lead: e, title: ledgerEntryTitle(e, ctx), meta: entryMeta(e, ctx, true), amount: Math.abs(e.amount), word: moneyRowWord(e), reason: rejectionReason(e), note: withdrawnLine(e, self), paired: false };
        }
        case 'reversal': {
            const lead = item.original ?? item.correction;
            const why = (item.correction.notes ?? '').split('\n').map((l) => l.trim()).find(Boolean)?.replace(/^\[reversal\]\s*/i, '') ?? null;
            return { lead, title: ledgerEntryTitle(lead, ctx), meta: lead.memo?.trim() || null, note: why ? why.charAt(0).toUpperCase() + why.slice(1) : null, amount: Math.abs(lead.amount), word: 'Reversed', reason: null, paired: false };
        }
        case 'batch': {
            const lead = item.entries[0];
            const sum = item.entries.reduce((t, e) => t + e.amount, 0);
            return { lead, title: ledgerEntryTitle(lead, ctx), meta: `${item.entries.length} entries · one settlement`, note: null, amount: Math.abs(sum), word: 'Settled', reason: null, paired: false };
        }
        case 'transfer': {
            const lead = item.legs[0];
            return { lead, title: 'Moved between accounts', meta: null, note: null, amount: 0, word: 'Confirmed', reason: null, paired: true };
        }
    }
}

function MoneyLine({ item, index, date, ctx, self, withdraw, pay, paying, refused }: {
    item: LedgerRegisterItem;
    index: number;
    date: (iso: string) => string;
    ctx: { operationName: (uuid: string) => string | null };
    self: boolean;
    /** The viewer's own waiting request: they may take it back. */
    withdraw?: () => void;
    pay?: () => void;
    paying: boolean;
    /** A refused I've paid it, in the server's words (it would take the account below zero), said under the button. */
    refused?: string;
}) {
    const p = lineParts(item, ctx, self);
    const e = p.lead;
    const glyph = memberGlyph(item.kind === 'reversal' ? { ...e, status: 'reversed' } : e);
    const owed = item.kind === 'entry' && isOwedPayout(e);
    const state = item.kind === 'reversal' ? 'reversed' : moneyStateOf(e);
    const pending = item.kind === 'entry' && e.status === 'pending' && !owed;
    const when = date(e.createdAt);
    return (
        <li
            className={cx(
                'sf-enter grid grid-cols-[18px_minmax(0,1fr)_auto] items-start gap-x-3 px-4 py-3 transition-[background-color] duration-200 hover:bg-ghost/50',
                '@2xl/money:grid-cols-[76px_18px_minmax(0,1fr)_auto_112px] @2xl/money:items-center',
                pending && 'bg-warn/[0.05]',
            )}
            style={{ '--sf-stagger': `${Math.min(index, 8) * 35}ms` } as React.CSSProperties}
            data-money-line={item.kind}
            data-word={p.word}
        >
            <span className="hidden @2xl/money:block font-mono text-[11px] uppercase tracking-[0.08em] text-mute tabular-nums">{when}</span>
            <i className={cx('fa-solid mt-[3px] text-center text-[12px] @2xl/money:mt-0', glyph.icon, GLYPH_TONE[glyph.tone])} aria-label={glyph.label} role="img" />
            <div className="min-w-0">
                <p className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                    <span className="break-words text-[13.5px] font-semibold leading-[1.35] text-ink">{p.title}</span>
                    {p.meta && <span className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-dim break-words">{p.meta}</span>}
                </p>
                <p className="mt-0.5 font-mono text-[10.5px] uppercase tracking-[0.08em] text-mute @2xl/money:hidden">{when}</p>
                {p.note && <p className="mt-1 text-[12.5px] leading-[1.45] text-mute" data-testid="money-note">{p.note}</p>}
                {p.reason && (
                    <p className="mt-1.5 flex items-start gap-2 text-[12.5px] leading-[1.45] text-risk" data-testid="money-reason">
                        <i className="fa-solid fa-xmark mt-[3px] text-[10px]" aria-hidden="true" />
                        <span>{p.reason}</span>
                    </p>
                )}
                {pay && (
                    <ActionButton variant="ok" size="sm" className="mt-2 max-md:min-h-11" onClick={pay} loading={paying} data-testid="money-pay" icon={<i className="fa-solid fa-check text-[10px]" aria-hidden="true" />}>
                        {"I've paid it"}
                    </ActionButton>
                )}
                {withdraw && (
                    <ActionButton variant="ghost" size="sm" className="mt-2 max-md:min-h-11" onClick={withdraw} loading={paying} aria-label={`Withdraw: ${p.title}`} data-testid="money-withdraw">
                        Withdraw
                    </ActionButton>
                )}
                {pay && refused && <p role="alert" className="mt-1.5 text-[12px] leading-[1.45] text-risk" data-testid="money-pay-refused">{refused}</p>}
            </div>
            <div className="flex flex-col items-end gap-1.5 @2xl/money:contents">
                <Money amount={p.amount} size="row" paired={p.paired} state={state} tone={owed ? 'ok' : 'auto'} />
                <span className="@2xl/money:justify-self-end"><StatusChip word={p.word} size="sm" /></span>
            </div>
        </li>
    );
}

/**
 * A member's entries, a page at a time, on the kit Pager (Newer / Older, the server's 25 a page and its keyset cursor), as
 * the Ledger pages. Page 1 is the body's own first page, so it shows at once; Older reads the page after it. A re-read of
 * the body (a notice about the member, a payment) shows on page 1 in place; on a later page the page holds still, and page
 * 1 is read afresh when the reader comes back to it.
 */
function MoneyPages({ first, loadPage, acted, render }: {
    first: { rows: LedgerEntry[]; total: number; next: LedgerCursor | null };
    loadPage: (cursor: LedgerCursor) => Promise<{ rows: readonly LedgerEntry[]; next: LedgerCursor | null }>;
    /** Moves after the viewer's own act on a row: the page they are on is read again, whichever it is. */
    acted: number;
    render: (rows: readonly LedgerEntry[]) => React.ReactNode;
}) {
    const firstRef = useRef(first);
    useLayoutEffect(() => { firstRef.current = first; });
    const load = useCallback(
        (cursor: LedgerCursor | null) => (cursor === null ? Promise.resolve({ rows: firstRef.current.rows, next: firstRef.current.next }) : loadPage(cursor)),
        [loadPage],
    );
    const pages = useCursorPages<LedgerEntry, LedgerCursor>(load);
    const headRef = useRef<HTMLParagraphElement>(null);

    // A new body: page 1 takes its first page in place; an Older still out, or a later page, waits.
    const olderOut = pages.status === 'loading' && pages.rows.length > 0;
    const [seen, setSeen] = useState(first);
    const [asks, setAsks] = useState(0);
    if (seen !== first && pages.page === 1 && !olderOut) {
        setSeen(first);
        setAsks((n) => n + 1);
    }
    const refreshRef = useRef(pages.refresh);
    useLayoutEffect(() => { refreshRef.current = pages.refresh; });
    useEffect(() => { if (asks > 0) refreshRef.current(); }, [asks]);
    useEffect(() => { if (acted > 0) refreshRef.current(true); }, [acted]);

    // The first page is in hand from the body: never a blank list while the hook takes it.
    const rows = pages.page === 1 && pages.rows.length === 0 && pages.status === 'loading' ? first.rows : pages.rows;
    const olderFailed = pages.status === 'error' && pages.rows.length > 0;
    return (
        <div className="mt-3 overflow-hidden rounded-xl border border-line bg-panel-2">
            <p ref={headRef} tabIndex={-1} className="sr-only">{`Entries, page ${pages.page.toLocaleString('en-GB')}`}</p>
            {/* A new page rises in (keyed on the page; folded under reduced motion), so a move is seen. */}
            <ul key={pages.page} className="animate-rise divide-y divide-line-2" data-testid="money-entries" data-money-page={pages.page}>
                {render(rows)}
            </ul>
            {olderFailed && <div className="border-t border-line-2 px-4 py-3"><Unavailable what="older entries" onRetry={pages.retry} /></div>}
            <Pager docked
                page={pages.page}
                pages={null}
                hasNext={pages.page === 1 && pages.rows.length === 0 ? first.next !== null : pages.hasOlder}
                busy={pages.status === 'loading'}
                total={first.total}
                noun="entries"
                nounOne="entry"
                words="time"
                onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                focusRef={headRef}
                label="Entry pages"
            />
        </div>
    );
}
