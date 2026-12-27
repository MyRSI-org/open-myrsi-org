import React, { useState } from 'react';
import type { LedgerEntry, ReadyToSettleOp } from '../../../../types';
import { ActionButton, MemberChip, Money, StatusChip } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import InlineAsk from '../../../shared/ui/surface/InlineAsk';
import { deskVerbs, describeLedgerSource, ledgerCategoryWord, ledgerEntryTitle, ledgerRowLabels, type LedgerSourceContext } from '../../../../lib/ledgerSourceLine';
import { ageDays, isMoneyIn, waitingWords } from './deskModel';
import MemberMoneyLink from '../money/MemberMoneyLink';
import { CLASSIFIED_MARK } from '../../../../lib/capture/marks';

/**
 * Below it the row stacks and its decisions sit under it at full touch height. The amount and the reference are the
 * two strongest things on a deposit row (the approver holds them against the game's transaction list).
 *
 * The head and the rows are separate grids, so every track but the free one is fixed: a head word sits over its
 * figure at any width. A payout row is the 1j officer list: tick, name, amount; its two decisions show on hover or
 * focus for a fine pointer and stay on touch.
 */
export const DESK_GRID = '@2xl/desk:grid-cols-[22px_minmax(0,112px)_minmax(0,1fr)_112px_216px] @3xl/desk:grid-cols-[22px_minmax(0,128px)_minmax(0,1fr)_112px_88px_216px] @2xl/desk:gap-x-3';
/** Payouts sit under their operation's head, which names the account: no reference column. */
export const DESK_GRID_PAYOUT = '@2xl/desk:grid-cols-[22px_minmax(0,1fr)_112px_216px] @3xl/desk:grid-cols-[22px_minmax(0,1fr)_112px_88px_216px] @2xl/desk:gap-x-3';
/** The ready-to-settle band: OPERATION · EARNED · COSTS · WAITING · Settle. */
export const READY_GRID = '@2xl/desk:grid-cols-[minmax(0,1fr)_128px_128px_96px_112px]';
/** Awaiting payment: WHAT · AMOUNT · WAITING · decision. */
export const RECEIVABLE_GRID = '@2xl/desk:grid-cols-[minmax(0,1fr)_128px_96px_216px]';
const CHECK = 'size-[18px] rounded-[5px] accent-accent cursor-pointer outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/** A row tick with a 44px touch target that does not grow the row. */
export function Tick({ checked, onChange, label, children, disabled }: {
    checked: boolean;
    onChange: (on: boolean) => void;
    label: string;
    children?: React.ReactNode;
    disabled?: boolean;
}) {
    return (
        <label className={cx('-my-[13px] inline-flex min-h-11 min-w-11 cursor-pointer items-center gap-2.5', children ? '-ml-[11px] pl-[11px] pr-2' : '-mx-[11px] justify-center')}>
            <input type="checkbox" className={CHECK} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} aria-label={label} />
            {children}
        </label>
    );
}

/** The entrance stagger rides a custom property only .sf-enter's entrance reads, so hover and selection never wait. */
const stagger = (index: number): React.CSSProperties => ({ ['--sf-stagger' as string]: `${Math.min(index, 10) * 30}ms` });

type Fmt = { date: (iso?: string | null) => string };

function Waiting({ at, now, fmt }: { at: string; now: number; fmt: Fmt }) {
    const days = ageDays(at, now);
    return (
        <span className="flex flex-col items-end @3xl/desk:items-start">
            <span className={cx('font-mono text-[12px] tabular-nums', days >= 7 ? 'font-semibold text-risk' : 'text-ink-2')}>{waitingWords(at, now)}</span>
            <span className="font-mono text-[10px] text-faint tabular-nums">{fmt.date(at)}</span>
        </span>
    );
}

/** One row's collapse when it leaves (180 ms; the reduce rule zeroes it). */
function Leaving({ leaving, children }: { leaving: boolean; children: React.ReactNode }) {
    return (
        <div className={cx('grid transition-[grid-template-rows,opacity] duration-[180ms] ease-out', leaving ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100')} aria-hidden={leaving || undefined}>
            <div className="min-h-0 overflow-hidden">{children}</div>
        </div>
    );
}

export function PendingRow({ entry, accountName, selected, onSelect, busy, leaving, refused, onApprove, onReject, now, fmt, ctx, index }: {
    entry: LedgerEntry;
    accountName: string | null;
    selected: boolean;
    onSelect: (on: boolean) => void;
    busy: boolean;
    leaving: boolean;
    refused?: string;
    /** The write, once the row's question is answered Yes. */
    onApprove: () => Promise<void> | void;
    onReject: () => void;
    now: number;
    fmt: Fmt;
    ctx: LedgerSourceContext;
    index: number;
}) {
    const verbs = deskVerbs(entry);
    const [asking, setAsking] = useState(false);
    const answer = async () => {
        try { await onApprove(); } finally { setAsking(false); }
    };
    const { party, source } = ledgerRowLabels(entry, ctx);
    // The band's own predicate (deskModel.isMoneyIn): a row is drawn as the band it sits in.
    const deposit = isMoneyIn(entry);
    const payout = entry.entryType === 'payout';
    const magnitude = Math.abs(entry.amount).toLocaleString('en-GB');
    const rowLabel = `${party}, ${magnitude} aUEC`;
    const category = ledgerCategoryWord(entry);
    const title = ledgerEntryTitle(entry, ctx);
    const person = payout ? entry.counterparty ?? null : deposit ? entry.counterparty ?? (entry.source ? null : entry.createdBy ?? null) : null;
    const requester = !deposit && !payout ? entry.createdBy?.name ?? null : null;
    const meta = deposit
        ? [category, title !== party && title !== entry.memo ? title : null, source].filter(Boolean).join(' · ')
        : payout
            ? (entry.paidByHand ? 'Paid by hand before settling' : '')
            : [requester ? `Requested by ${requester}` : null, entry.counterparty && entry.counterparty.name !== requester ? `For ${entry.counterparty.name}` : null, category].filter(Boolean).join(' · ');
    // A payout's account is its group's (the group head names it); a withdrawal's is the alt it leaves from.
    const reference = deposit ? entry.memo?.trim() || null : payout ? null : accountName;
    const decision = 'max-md:min-h-11 max-md:flex-1 font-mono uppercase tracking-[0.1em] text-[10.5px]';
    return (
        <Leaving leaving={leaving}>
            <div
                className={cx(
                    'group/row sf-enter grid grid-cols-[22px_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-b border-line-2 px-4 py-3.5 md:px-6',
                    payout ? DESK_GRID_PAYOUT : DESK_GRID,
                    'hover:bg-ghost data-selected:bg-accent-soft',
                    busy && 'opacity-60',
                )}
                style={stagger(index)}
                aria-busy={busy || undefined}
                data-desk-row={entry.id}
                data-selected={selected || undefined}
            >
                <Tick checked={selected} onChange={onSelect} label={`Select ${rowLabel}`} disabled={busy} />
                <div className="min-w-0 @2xl/desk:contents">
                    {/* REFERENCE */}
                    {!payout && <span className={cx('block min-w-0 truncate font-mono', deposit ? 'text-[13px] font-semibold tracking-[0.04em] text-accent' : 'text-[11px] uppercase tracking-[0.08em] text-faint')}>
                        {reference ?? (deposit ? 'No reference' : '')}
                    </span>}
                    {/* WHO & WHAT FOR */}
                    <span className={cx("flex min-w-0 flex-col gap-0.5 @2xl/desk:mt-0", !payout && "mt-1")}>
                        {deposit || payout ? (
                            person ? (
                                <MemberChip userId={person.id} person={{ id: person.id, name: person.name, avatarUrl: person.avatarUrl }} density="inline" className="min-w-0 max-w-full" />
                            ) : (
                                <span className="inline-flex min-w-0 items-center gap-2">
                                    <span className="truncate text-[13.5px] font-semibold text-ink">{party}</span>
                                    {payout && entry.counterpartyText && <span className="rounded-[4px] border border-info/40 px-1.5 py-px font-mono text-[9px] font-semibold uppercase tracking-[0.1em] text-info">Guest</span>}
                                </span>
                            )
                        ) : (
                            <span className="truncate text-[13.5px] font-semibold text-ink">{title}</span>
                        )}
                        {meta && <span className="line-clamp-2 font-mono text-[10px] uppercase tracking-[0.1em] text-faint">{meta}</span>}
                        {/* The member's money is a Finances page (finance:approve), one press from the row that names them. */}
                        {person && <span className="self-start"><MemberMoneyLink id={person.id} name={person.name} quiet className="-my-1 max-md:min-h-11" /></span>}
                    </span>
                </div>
                {/* AMOUNT (and WAITING under it on a phone). A payout's direction is its group's word: Owed. */}
                <span className="flex flex-col items-end gap-1 @3xl/desk:contents">
                    <span className="@3xl/desk:text-right">
                        {payout ? <Money amount={Math.abs(entry.amount)} size="row" tone="ink" /> : <Money amount={entry.amount} size="row" sign="signed" />}
                    </span>
                    <span className="@3xl/desk:hidden"><Waiting at={entry.createdAt} now={now} fmt={fmt} /></span>
                    <span className="hidden @3xl/desk:block"><Waiting at={entry.createdAt} now={now} fmt={fmt} /></span>
                </span>
                {/* DECISION */}
                <div className={cx(
                    'col-span-3 flex flex-wrap items-center justify-end gap-2 @2xl/desk:col-span-1',
                    // A fine pointer reveals a payout's decisions on hover or focus (or once ticked); touch keeps them. The column is
                    // a fixed track, so nothing beside it moves.
                    payout && !refused && !asking && 'pointer-fine:hidden group-hover/row:flex group-focus-within/row:flex group-data-selected/row:flex',
                    asking && '@2xl/desk:col-span-full',
                )}>
                    {refused && !asking && <p role="alert" className="mr-auto basis-full text-[12px] text-risk @2xl/desk:text-right">{refused}</p>}
                    {asking ? (
                        <InlineAsk
                            className="basis-full"
                            tone="warn"
                            question={`${verbs.confirmTitle}?`}
                            consequence={verbs.confirmMessage}
                            confirmLabel={verbs.confirmText}
                            busy={busy}
                            onConfirm={() => { void answer(); }}
                            onKeep={() => setAsking(false)}
                        />
                    ) : (<>
                    <ActionButton variant="ghost" size="sm" onClick={onReject} disabled={busy} aria-label={`${verbs.reject}: ${rowLabel}`} className={decision}>
                        {verbs.reject}
                    </ActionButton>
                    <ActionButton
                        variant={deposit ? 'ok' : payout ? 'ghost' : 'danger'}
                        size="sm"
                        onClick={() => setAsking(true)}
                        loading={busy}
                        aria-label={`${verbs.approve}: ${rowLabel}`}
                        // A ticked deposit shows what the batch will do: MATCHED filled.
                        className={cx(decision, deposit && selected && 'border-ok! bg-ok! text-ground!', payout && 'text-ink!')}
                    >
                        {verbs.approve}
                    </ActionButton>
                    </>)}
                </div>
            </div>
        </Leaving>
    );
}

export function ReceivableRow({ entry, claimWaiting, busy, leaving, canWriteOff, onMarkPaid, onWriteOff, now, fmt, ctx, index }: {
    entry: LedgerEntry;
    /** A claim for it already waits under Deposits: nothing to do here but match that. */
    claimWaiting: boolean;
    busy: boolean;
    leaving: boolean;
    canWriteOff: boolean;
    onMarkPaid: () => void;
    onWriteOff: () => void;
    now: number;
    fmt: Fmt;
    ctx: LedgerSourceContext;
    index: number;
}) {
    const title = ledgerEntryTitle(entry, ctx);
    const from = describeLedgerSource(entry, ctx);
    const meta = [from, ledgerCategoryWord(entry), entry.counterparty?.name ?? entry.counterpartyText].filter(Boolean).join(' · ');
    return (
        <Leaving leaving={leaving}>
            <div
                className={cx('sf-enter grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-b border-line-2 px-4 py-3.5 md:px-6 hover:bg-ghost', RECEIVABLE_GRID, busy && 'opacity-60')}
                style={stagger(index)}
                aria-busy={busy || undefined}
                data-desk-receivable={entry.id}
            >
                <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-[13.5px] font-semibold text-ink">{title}</span>
                    {meta && <span className="line-clamp-2 font-mono text-[10px] uppercase tracking-[0.1em] text-faint">{meta}</span>}
                </span>
                <span className="flex flex-col items-end gap-1 @2xl/desk:contents">
                    <span className="@2xl/desk:text-right"><Money amount={entry.amount} size="row" sign="signed" state="pending" /></span>
                    <Waiting at={entry.createdAt} now={now} fmt={fmt} />
                </span>
                <div className="col-span-2 flex flex-wrap items-center justify-end gap-2 @2xl/desk:col-span-1">
                    {claimWaiting ? (
                        <span className="inline-flex items-center gap-2"><StatusChip word="Pending" size="sm" /><span className="text-[12px] text-mute">Under Deposits</span></span>
                    ) : (
                        <>
                            {canWriteOff && (
                                <ActionButton variant="ghost" size="sm" onClick={onWriteOff} disabled={busy} aria-label={`Write off: ${title}`} className="max-md:min-h-11 max-md:flex-1 font-mono uppercase tracking-[0.1em] text-[10.5px]">
                                    Write off
                                </ActionButton>
                            )}
                            <ActionButton variant="ok" size="sm" onClick={onMarkPaid} loading={busy} aria-label={`Mark paid: ${title}`} className="max-md:min-h-11 max-md:flex-1 font-mono uppercase tracking-[0.1em] text-[10.5px]">
                                Mark paid
                            </ActionButton>
                        </>
                    )}
                </div>
            </div>
        </Leaving>
    );
}

export function ReadyRow({ op, onSettle, onOpenOp, now, fmt, index }: {
    op: ReadyToSettleOp;
    onSettle: () => void;
    /** Opens the operation's debrief, when it is in the viewer's own op list. */
    onOpenOp?: () => void;
    now: number;
    fmt: Fmt;
    index: number;
}) {
    return (
        <div
            className={cx('sf-enter grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-b border-line-2 px-4 py-3.5 md:px-6 hover:bg-ghost', READY_GRID)}
            style={stagger(index)}
            data-desk-ready={op.id}
        >
            <span className="flex min-w-0 flex-col gap-0.5">
                {onOpenOp ? (
                    <button type="button" onClick={onOpenOp} {...(op.classified ? CLASSIFIED_MARK : {})} className="truncate text-left text-[13.5px] font-semibold text-ink hover:text-accent transition-colors duration-150 rounded-sm outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line">
                        {op.name}
                    </button>
                ) : (
                    <span className="truncate text-[13.5px] font-semibold text-ink" {...(op.classified ? CLASSIFIED_MARK : {})}>{op.name}</span>
                )}
                <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-faint">Closed {fmt.date(op.settleReadyAt)}</span>
            </span>
            <span className="flex flex-col items-end gap-0.5 @2xl/desk:contents">
                <span className="text-right">
                    {op.tracksUec && op.totalUec !== null ? <Money amount={op.totalUec} size="row" sign="signed" /> : <span className="font-mono text-[11px] text-faint">No aUEC tracked</span>}
                </span>
                <span className="text-right">{op.totalCosts > 0 && <Money amount={-op.totalCosts} size="row" sign="signed" />}</span>
                <span className="hidden @2xl/desk:block"><Waiting at={op.settleReadyAt} now={now} fmt={fmt} /></span>
            </span>
            <div className="col-span-2 flex justify-end @2xl/desk:col-span-1">
                <ActionButton variant="primary" size="sm" onClick={onSettle} aria-label={`Settle ${op.name}`} className="max-md:min-h-11 max-md:flex-1" icon={<i className="fa-solid fa-scale-balanced text-[10px]" aria-hidden="true" />}>
                    Settle
                </ActionButton>
            </div>
        </div>
    );
}
