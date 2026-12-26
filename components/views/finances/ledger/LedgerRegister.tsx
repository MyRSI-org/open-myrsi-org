import React, { ReactNode, useEffect, useRef } from 'react';
import { ActionButton, Chip, MemberChip, Money, MonoLabel, SignedLine, StatusChip } from '../../../shared/ui';
import MemberMoneyLink from '../money/MemberMoneyLink';
import { cx } from '../../../shared/ui/surface/cx';
import type { LedgerEntry, TreasuryAccount } from '../../../../types';
import {
    LEDGER_ENTRY_TYPE_WORDS, describeLedgerSource, ledgerCategoryWord, ledgerEntryReversible, ledgerEntryTitle, ledgerRowLabels,
    type LedgerRegisterItem, type LedgerSourceContext,
} from '../../../../lib/ledgerSourceLine';
import { MINUS, formatAuec } from '../../../../lib/money';
import { GLYPH_TONE, entryGlyph, itemKey, moneyStateOf, statusWord } from './ledgerWords';

/**
 * 1e — the register: one line per act. An entry alone; a reversal as ONE paired row with its ORIGINAL (struck) and
 * COMPENSATING lines under it, as drawn; a settlement folded into one batch row; a transfer's two legs as one row that
 * nets to zero. Every line opens in place (memo, reasons, who recorded and confirmed it, the signed line on an
 * adjustment, Reverse for finance:manage).
 *
 * Laid out on its own width (container queries): from 48rem the drawn columns WHEN · WHAT · CATEGORY · WHO · AMOUNT
 * (· BALANCE AFTER, only in booking order); below it each line is two: what and the figure, then when, category, who.
 *
 * Polish 5b (1e's density): a line is 52px, its widths as drawn (WHEN 104, CATEGORY 128, WHO 120, AMOUNT 126, BALANCE
 * 118), so WHAT keeps the width; WHEN is the reader's own date over their time (their format never spills over the
 * glyph); from 48rem the title and its reference share one line, and a reference that only repeats the title is not
 * said twice.
 */
export interface RegisterContext extends LedgerSourceContext {
    accounts: ReadonlyMap<number, TreasuryAccount>;
    format: (iso: string) => string;
    canReverse: boolean;
    onReverse: (entry: LedgerEntry) => void;
    onOpenEntry: (id: string) => void;
    balanceAfter?: Record<string, number>;
    showBalance: boolean;
    /** The search this page answered: where a row shows it (the reference, the title, the payee) it is marked. */
    mark?: string | null;
    /** The reader's own date and time words (useFormatDate's date and time): WHEN is the date over the time. */
    day?: (iso: string) => string;
    time?: (iso: string) => string;
}

/** Every case-insensitive run of `q` in the text, as the reader typed it. Only text the row shows is ever marked. */
export function Marked({ text, q }: { text: string | null | undefined; q?: string | null }): ReactNode {
    if (!text) return text ?? null;
    if (!q) return text;
    // Escaped to a literal (the syntax characters only: the `u` flag refuses any other escape).
    const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), 'giu');
    const parts: ReactNode[] = [];
    let last = 0;
    for (const m of text.matchAll(re)) {
        const at = m.index ?? 0;
        if (m[0].length === 0) continue;
        parts.push(text.slice(last, at));
        parts.push(<mark key={at} data-search-hit="" className="rounded-[3px] bg-accent-soft px-px text-inherit">{m[0]}</mark>);
        last = at + m[0].length;
    }
    if (parts.length === 0) return text;
    parts.push(text.slice(last));
    return <>{parts}</>;
}

/** Whether the shown text holds the search (case-insensitive). */
const holds = (text: string | null | undefined, q: string | null | undefined): boolean =>
    Boolean(text && q && text.toLocaleLowerCase().includes(q.toLocaleLowerCase()));

const COLS = 'grid-cols-[20px_minmax(0,1fr)_auto]';
// 1e's widths: WHEN 104 · glyph · WHAT · CATEGORY 128 · WHO 120 · AMOUNT 126 (· BALANCE AFTER 118) · the open mark.
// BALANCE AFTER takes its own column from 56rem, so WHAT is never squeezed to nothing; between 48 and 56rem it is the
// "After" line under the amount, as on a phone.
const COLS_WIDE = '@3xl/ledger:grid-cols-[104px_20px_minmax(0,1fr)_128px_120px_126px_16px]';
const COLS_WIDE_BAL = '@4xl/ledger:grid-cols-[104px_20px_minmax(0,1fr)_128px_120px_126px_118px_16px]';
const BALANCE_COL = 'hidden @4xl/ledger:block';
/** The line's reference words, unless they only repeat its title (a memo that is also the title is said once). */
const metaBeside = (meta: string | null, title: string): string | null =>
    meta && meta.trim().toLocaleLowerCase() !== title.trim().toLocaleLowerCase() ? meta : null;
const WIDE_ONLY = 'hidden @3xl/ledger:block';

function Glyph({ e }: { e: LedgerEntry }) {
    const g = entryGlyph(e);
    return (
        <span className={cx('text-center text-[12px]', GLYPH_TONE[g.tone])}>
            <i className={cx('fa-solid', g.icon)} aria-hidden="true" />
            <span className="sr-only">{g.label}</span>
        </span>
    );
}

function Who({ e, ctx }: { e: LedgerEntry; ctx: RegisterContext }) {
    if (e.counterparty) {
        const chip = <MemberChip person={{ id: e.counterparty.id, name: e.counterparty.name, avatarUrl: e.counterparty.avatarUrl }} density="inline" />;
        // The member the search named: the chip sits on the mark's wash, so the reader sees why the row matched.
        return holds(e.counterparty.name, ctx.mark)
            ? <span data-search-hit="" className="inline-flex max-w-full rounded-md bg-accent-soft px-1">{chip}</span>
            : chip;
    }
    const { party } = ledgerRowLabels(e, ctx);
    return <span className="truncate text-[12.5px] text-ink-2"><Marked text={party} q={ctx.mark} /></span>;
}

/**
 * One line of mono facts; a part may lead with a faint word ("Recorded", "From"). `dots` joins the parts with "·"
 * (short facts); without it the parts are spaced apart, so a wrapped line never ends on a dangling separator.
 */
function FactLine({ parts, testId, dots = true }: { parts: ReadonlyArray<ReactNode | null | false>; testId?: string; dots?: boolean }) {
    const shown = parts.filter((p): p is ReactNode => p !== null && p !== false && p !== undefined);
    if (shown.length === 0) return null;
    return (
        <p className={cx('flex flex-wrap items-center gap-y-1 font-mono text-[11.5px] leading-[1.5] text-ink-2', dots ? 'gap-x-2' : 'gap-x-5')} data-testid={testId}>
            {shown.map((p, i) => (
                // eslint-disable-next-line @eslint-react/no-array-index-key -- facts are positional, never reordered
                <React.Fragment key={i}>
                    {dots && i > 0 && <span aria-hidden="true" className="text-trace">·</span>}
                    <span className="min-w-0 break-words">{p}</span>
                </React.Fragment>
            ))}
        </p>
    );
}

const Lead = ({ children }: { children: ReactNode }) => (
    <span className="mr-1.5 text-[10px] uppercase tracking-[0.14em] text-faint">{children}</span>
);

/** Who recorded it and when, who confirmed or declined it and when; one the member took back names no officer. */
function WhoWhen({ e, ctx }: { e: LedgerEntry; ctx: RegisterContext }) {
    return (
        <FactLine
            testId="ledger-who-when"
            dots={false}
            parts={[
                <React.Fragment key="recorded"><Lead>Recorded</Lead>{`${e.createdBy?.name ?? 'Someone'} · ${ctx.format(e.createdAt)}`}</React.Fragment>,
                e.withdrawnByMember && e.approvedAt ? <React.Fragment key="withdrawn"><Lead>Withdrawn</Lead>{`By the member · ${ctx.format(e.approvedAt)}`}</React.Fragment>
                    : e.approvedAt ? <React.Fragment key="decided"><Lead>{e.status === 'rejected' ? 'Declined' : 'Confirmed'}</Lead>{`${e.approvedBy?.name ?? 'An officer'} · ${ctx.format(e.approvedAt)}`}</React.Fragment> : null,
            ]}
        />
    );
}

/** The account, the type, the reference, what produced it, the name typed for it. */
function WhereWhat({ e, ctx }: { e: LedgerEntry; ctx: RegisterContext }) {
    const account = ctx.accounts.get(e.accountId);
    const source = describeLedgerSource(e, ctx);
    return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <StatusChip word={statusWord(e)} size="sm" />
            <FactLine
                parts={[
                    account ? account.name : 'An account',
                    LEDGER_ENTRY_TYPE_WORDS[e.entryType],
                    e.memo ? <span key="memo" className="font-semibold tracking-[0.04em] text-accent select-all"><Marked text={e.memo} q={ctx.mark} /></span> : null,
                    source ? <React.Fragment key="from"><Lead>From</Lead>{source}</React.Fragment> : null,
                    e.counterpartyText && !e.counterparty ? <React.Fragment key="named"><Lead>Named</Lead><Marked text={e.counterpartyText} q={ctx.mark} /></React.Fragment> : null,
                ]}
            />
        </div>
    );
}

function EntryDetails({ e, ctx }: { e: LedgerEntry; ctx: RegisterContext }) {
    const reversible = ctx.canReverse && ledgerEntryReversible(e);
    return (
        <div className="flex flex-col gap-3">
            <WhereWhat e={e} ctx={ctx} />
            <WhoWhen e={e} ctx={ctx} />
            {/* The member this entry names, their money one press away (finance:approve; MemberMoneyLink gates). */}
            {e.counterparty && <div><MemberMoneyLink id={e.counterparty.id} name={e.counterparty.name} /></div>}
            {e.notes && (
                <div>
                    <MonoLabel as="div" size="xs" tone="faint">Note</MonoLabel>
                    <p className="mt-1 whitespace-pre-line text-[12.5px] leading-[1.55] text-ink-2"><Marked text={e.notes} q={ctx.mark} /></p>
                </div>
            )}
            {e.entryType === 'adjustment' && !e.relatedEntryId && (
                <SignedLine
                    name={e.createdBy ? <MemberChip person={{ id: e.createdBy.id, name: e.createdBy.name, avatarUrl: e.createdBy.avatarUrl }} density="inline" /> : 'an officer'}
                    when={(ctx.day ?? ctx.format)(e.createdAt)}
                    className="max-w-[420px]"
                />
            )}
            {(e.relatedEntryId || reversible) && (
                <div className="flex flex-wrap items-center gap-3">
                    {e.relatedEntryId && (
                        <ActionButton variant="link" size="sm" onClick={() => ctx.onOpenEntry(e.relatedEntryId as string)} className="max-md:min-h-11" trailing={<i className="fa-solid fa-arrow-right text-[9px]" aria-hidden="true" />}>
                            {e.entryType === 'adjustment' ? 'Open the entry it reverses' : 'Open the related entry'}
                        </ActionButton>
                    )}
                    {reversible && (
                        <ActionButton variant="danger" size="sm" onClick={() => ctx.onReverse(e)} aria-label={`Reverse: ${ledgerEntryTitle(e, ctx)}`} icon={<i className="fa-solid fa-rotate-left text-[10px]" aria-hidden="true" />}>
                            Reverse
                        </ActionButton>
                    )}
                </div>
            )}
        </div>
    );
}

/** A correction's note split: the reason (its first line, without the [reversal] marker the server writes) and the rest. */
function correctionNote(e: LedgerEntry, ctx: RegisterContext): { reason: string; rest: string | null } {
    const lines = (e.notes ?? '').split('\n').map((l) => l.trim());
    const at = lines.findIndex((l) => l.length > 0);
    if (at < 0) return { reason: ledgerEntryTitle(e, ctx), rest: null };
    const bare = lines[at].replace(/^\[reversal\]\s*/i, '');
    const rest = lines.slice(at + 1).join('\n').trim();
    return { reason: bare ? bare.charAt(0).toUpperCase() + bare.slice(1) : ledgerEntryTitle(e, ctx), rest: rest || null };
}

/**
 * One half of a reversal, a band under the row as drawn (1e): its own grid on the register's width, from the WHAT column
 * to the chevron, so the reason reads in full and the figures sit right. Below 48rem: the label and the figure, then the
 * reason.
 */
function SubLine({ e, ctx, label }: { e: LedgerEntry; ctx: RegisterContext; label: string }) {
    const words = label === 'Compensating' ? correctionNote(e, ctx).reason : ledgerEntryTitle(e, ctx);
    return (
        <li className={cx(
            'grid grid-cols-[minmax(0,1fr)_auto] @3xl/ledger:grid-cols-[110px_minmax(0,1fr)_104px_128px] items-center gap-x-3 gap-y-1 rounded-md border-l-2 bg-ghost px-3 py-2.5',
            label === 'Compensating' ? 'border-warn/60' : 'border-line-strong',
        )}>
            <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-faint">{label}</span>
            <span className={cx('min-w-0 break-words text-[12.5px] leading-[1.45] text-ink-2 col-span-2 @3xl/ledger:col-span-1 row-start-2 @3xl/ledger:row-start-auto', e.status === 'reversed' && 'line-through decoration-faint')}>
                {words}
            </span>
            <span className="hidden @3xl/ledger:flex justify-end"><StatusChip word={statusWord(e)} size="sm" /></span>
            <Money amount={e.amount} sign="signed" state={moneyStateOf(e)} tone="ink" className="justify-self-end row-start-1 col-start-2 @3xl/ledger:row-start-auto @3xl/ledger:col-start-auto" />
        </li>
    );
}

/** A reversal opened: only what its two bands lack (who and when for each, the account, the rest of the note). */
function PairDetails({ o, c, ctx }: { o: LedgerEntry | null; c: LedgerEntry; ctx: RegisterContext }) {
    const rest = correctionNote(c, ctx).rest;
    const half = (e: LedgerEntry, label: string) => (
        <div className="min-w-0 flex flex-col gap-2">
            <MonoLabel as="div" size="xs" tone="faint">{label}</MonoLabel>
            <FactLine parts={[ctx.accounts.get(e.accountId)?.name ?? 'An account', LEDGER_ENTRY_TYPE_WORDS[e.entryType], e.memo ? <span key="memo" className="font-semibold tracking-[0.04em] text-accent select-all">{e.memo}</span> : null]} />
            <WhoWhen e={e} ctx={ctx} />
        </div>
    );
    return (
        <div className="flex flex-col gap-4">
            <div className="grid grid-cols-1 gap-x-8 gap-y-4 @xl/ledger:grid-cols-2">
                {o && half(o, 'Original')}
                {half(c, 'Compensating')}
            </div>
            {rest && <p className="whitespace-pre-line text-[12.5px] leading-[1.55] text-ink-2">{rest}</p>}
        </div>
    );
}

interface Line {
    when: string;
    glyph: ReactNode;
    title: string;
    meta: string | null;
    category: string | null;
    who: ReactNode;
    whoText: string;
    amount: ReactNode;
    balanceId: string | null;
    nested?: ReactNode;
    details: ReactNode;
    pending: boolean;
}

function lineOf(item: LedgerRegisterItem, ctx: RegisterContext): Line {
    switch (item.kind) {
        case 'entry': {
            const e = item.entry;
            const { party } = ledgerRowLabels(e, ctx);
            const account = e.entryType === 'transfer' ? ctx.accounts.get(e.accountId) : undefined;
            return {
                when: e.createdAt,
                glyph: <Glyph e={e} />,
                title: ledgerEntryTitle(e, ctx),
                meta: e.memo ?? (account ? `${account.name} · one leg` : null),
                category: e.entryType === 'transfer' ? 'TRANSFER' : ledgerCategoryWord(e),
                who: <Who e={e} ctx={ctx} />,
                whoText: party,
                amount: <Money amount={e.amount} sign="signed" state={moneyStateOf(e)} />,
                balanceId: e.id,
                details: <EntryDetails e={e} ctx={ctx} />,
                pending: e.status === 'pending' || e.status === 'receivable',
            };
        }
        case 'reversal': {
            const c = item.correction;
            const o = item.original;
            const title = o ? `${ledgerEntryTitle(o, ctx)}, reversed` : ledgerEntryTitle(c, ctx);
            return {
                when: c.createdAt,
                glyph: <span className="text-center text-[12px] text-faint"><i className="fa-solid fa-link" aria-hidden="true" /><span className="sr-only">Reversal</span></span>,
                title,
                meta: o ? 'One act, two rows' : 'Correction',
                category: 'CORRECTION',
                who: <span className="truncate text-[12.5px] text-ink-2">{c.createdBy?.name ?? 'An officer'}</span>,
                whoText: c.createdBy?.name ?? 'An officer',
                amount: o ? <Money amount={0} paired /> : <Money amount={c.amount} sign="signed" state={moneyStateOf(c)} />,
                balanceId: c.id,
                nested: (
                    <ul className="flex flex-col gap-1.5" data-ledger-pair="">
                        {o && <SubLine e={o} ctx={ctx} label="Original" />}
                        <SubLine e={c} ctx={ctx} label="Compensating" />
                    </ul>
                ),
                details: <PairDetails o={o} c={c} ctx={ctx} />,
                pending: false,
            };
        }
        case 'batch': {
            const es = item.entries;
            const first = es[0];
            const sum = es.reduce((t, e) => t + e.amount, 0);
            const payouts = es.filter((e) => e.entryType === 'payout');
            const opName = describeLedgerSource(first, ctx) ?? 'An operation';
            const people = new Set(es.map((e) => e.counterparty?.id).filter((x): x is number => typeof x === 'number'));
            const anyPending = es.some((e) => e.status === 'pending');
            return {
                when: first.createdAt,
                glyph: <span className="text-center text-[12px] text-accent"><i className="fa-solid fa-users" aria-hidden="true" /><span className="sr-only">Settlement</span></span>,
                title: payouts.length === es.length ? `${opName} · ${es.length} payouts` : `${opName} · settlement`,
                meta: 'One batch',
                category: payouts.length === es.length ? 'PAYOUT' : null,
                who: <span className="truncate text-[12.5px] text-ink-2">{people.size === 1 ? 'One member' : `${people.size} members`}</span>,
                whoText: `${people.size} members`,
                amount: <Money amount={sum} sign="signed" state={anyPending ? 'pending' : 'confirmed'} />,
                balanceId: first.id,
                details: (
                    <ul className="flex flex-col divide-y divide-line-2 rounded-lg border border-line-2">
                        {es.map((e) => (
                            <li key={e.id} className="grid grid-cols-[minmax(0,1fr)_auto] @3xl/ledger:grid-cols-[minmax(0,1fr)_120px_110px_130px] items-center gap-x-3 gap-y-1 px-3 py-2.5">
                                <span className="min-w-0"><Who e={e} ctx={ctx} /></span>
                                <span className="hidden @3xl/ledger:block font-mono text-[10.5px] uppercase tracking-[0.1em] text-mute">{`${LEDGER_ENTRY_TYPE_WORDS[e.entryType]} · ${ledgerCategoryWord(e) ?? ''}`}</span>
                                <span className="hidden @3xl/ledger:flex justify-end"><StatusChip word={statusWord(e)} size="sm" /></span>
                                <Money amount={e.amount} sign="signed" state={moneyStateOf(e)} className="justify-self-end" />
                            </li>
                        ))}
                    </ul>
                ),
                pending: anyPending,
            };
        }
        case 'transfer': {
            const legs = item.legs;
            const out = legs.find((l) => l.amount < 0) ?? legs[0];
            const inn = legs.find((l) => l.amount > 0) ?? legs[legs.length - 1];
            const from = ctx.accounts.get(out.accountId)?.name ?? 'An account';
            const to = ctx.accounts.get(inn.accountId)?.name ?? 'An account';
            return {
                when: out.createdAt,
                glyph: <span className="text-center text-[12px] text-faint"><i className="fa-solid fa-right-left" aria-hidden="true" /><span className="sr-only">Between accounts</span></span>,
                title: `${from} → ${to}`,
                meta: 'Two legs',
                category: 'TRANSFER',
                who: <span className="truncate text-[12.5px] text-ink-2">{out.createdBy?.name ?? 'An officer'}</span>,
                whoText: out.createdBy?.name ?? 'An officer',
                amount: <Money amount={0} paired />,
                balanceId: legs[0].id,
                details: (
                    <div className="flex flex-col gap-3">
                        <ul className="flex flex-col gap-1.5">
                            {legs.map((l) => (
                                <li key={l.id} className="flex items-center justify-between gap-3 rounded-md bg-ghost px-3 py-2 text-[12.5px] text-ink-2">
                                    <span className="truncate">{ctx.accounts.get(l.accountId)?.name ?? 'An account'}</span>
                                    <Money amount={l.amount} sign="signed" />
                                </li>
                            ))}
                        </ul>
                        {out.notes && <p className="whitespace-pre-line text-[12.5px] text-ink-2">{out.notes}</p>}
                        <p className="text-[12px] text-mute">{`${out.createdBy?.name ?? 'An officer'} · ${ctx.format(out.createdAt)}`}</p>
                    </div>
                ),
                pending: false,
            };
        }
    }
}

export default function LedgerRegister({ items, ctx, openKey, onToggle, headerless = false }: {
    items: readonly LedgerRegisterItem[];
    ctx: RegisterContext;
    openKey: string | null;
    onToggle: (key: string | null) => void;
    headerless?: boolean;
}) {
    const openRef = useRef<HTMLLIElement | null>(null);
    useEffect(() => {
        if (openKey && openRef.current && typeof openRef.current.scrollIntoView === 'function') {
            openRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
    }, [openKey]);
    const cols = cx(COLS, COLS_WIDE, ctx.showBalance && COLS_WIDE_BAL);
    return (
        <div className="@container/ledger min-w-0" data-ledger-register="">
            {!headerless && (
                <div aria-hidden="true" className={cx('hidden @3xl/ledger:grid items-center gap-x-3 border-b border-line-2 px-4 md:px-6 py-2.5 font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-faint', cols)}>
                    <span>When</span>
                    <span />
                    <span>What</span>
                    <span>Category</span>
                    <span>Who</span>
                    <span className="text-right">Amount</span>
                    {ctx.showBalance && <span className={cx(BALANCE_COL, 'text-right')}>Balance after</span>}
                    <span />
                </div>
            )}
            <ul>
                {items.map((item, i) => {
                    const key = itemKey(item);
                    const line = lineOf(item, ctx);
                    const open = openKey === key;
                    const regionId = `ledger-row-${key}`;
                    const balance = line.balanceId && ctx.balanceAfter ? ctx.balanceAfter[line.balanceId] : undefined;
                    const meta = metaBeside(line.meta, line.title);
                    return (
                        <li
                            key={key}
                            ref={open ? openRef : undefined}
                            data-ledger-item={item.kind}
                            data-key={key}
                            className={cx('sf-enter border-b border-line-2', line.pending && 'bg-warn/[0.04]', open && 'bg-panel-2')}
                            style={{ transitionDelay: `${Math.min(i, 12) * 18}ms` }}
                        >
                            <div
                                className={cx('group grid items-center gap-x-3 gap-y-1 px-4 md:px-6 py-2 min-h-[52px] cursor-pointer transition-colors duration-150 hover:bg-ghost', cols)}
                                onClick={(ev) => {
                                    if ((ev.target as HTMLElement).closest('a,button:not([data-row-toggle])')) return;
                                    onToggle(open ? null : key);
                                }}
                            >
                                <span className={cx(WIDE_ONLY, 'font-mono text-[10.5px] leading-[1.35] tabular-nums text-mute')} data-testid="ledger-when">
                                    {ctx.day && ctx.time ? (
                                        <>
                                            <span className="block whitespace-nowrap">{ctx.day(line.when)}</span>
                                            <span className="block whitespace-nowrap text-faint">{ctx.time(line.when)}</span>
                                        </>
                                    ) : ctx.format(line.when)}
                                </span>
                                {line.glyph}
                                <div className="min-w-0">
                                    <button
                                        type="button"
                                        data-row-toggle=""
                                        aria-expanded={open}
                                        aria-controls={open ? regionId : undefined}
                                        onClick={() => onToggle(open ? null : key)}
                                        className="flex max-w-full flex-wrap items-baseline gap-x-2.5 gap-y-0.5 rounded-sm text-left outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
                                    >
                                        {/* Beside the title when the pair fits (1e), under it when not: the reference is never squeezed to nothing. */}
                                        <span className="max-w-full truncate text-[13px] font-semibold text-ink" data-testid="ledger-title"><Marked text={line.title} q={ctx.mark} /></span>
                                        {meta && <span className="max-w-full truncate font-mono text-[10.5px] uppercase tracking-[0.1em] text-faint" data-testid="ledger-meta"><Marked text={meta} q={ctx.mark} /></span>}
                                    </button>
                                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 @3xl/ledger:hidden font-mono text-[10.5px] uppercase tracking-[0.08em] text-faint">
                                        <span>{ctx.format(line.when)}</span>
                                        {line.category && <><span aria-hidden="true">·</span><span>{line.category}</span></>}
                                        <span className="basis-full normal-case tracking-normal font-sans text-[11.5px] text-mute"><Marked text={line.whoText} q={ctx.mark} /></span>
                                    </div>
                                </div>
                                <span className={cx(WIDE_ONLY, 'min-w-0')}>{line.category && <Chip size="sm" className="max-w-full truncate">{line.category}</Chip>}</span>
                                <span className={cx(WIDE_ONLY, 'min-w-0 truncate')}>{line.who}</span>
                                <span className="flex flex-col items-end self-center">
                                    {line.amount}
                                    {ctx.showBalance && balance !== undefined && (
                                        <span className="@4xl/ledger:hidden mt-1 font-mono text-[10px] uppercase tracking-[0.08em] text-faint">{`After ${balance < 0 ? MINUS : ''}${formatAuec(balance) ?? ''}`}</span>
                                    )}
                                </span>
                                {ctx.showBalance && (
                                    <span className={cx(BALANCE_COL, 'text-right')}>
                                        {balance !== undefined ? <Money amount={balance} tone="ink" /> : <span className="sr-only">Not known</span>}
                                    </span>
                                )}
                                <span aria-hidden="true" className={cx(WIDE_ONLY, 'text-center text-[10px] text-faint transition-transform duration-200', open && 'rotate-180')}>
                                    <i className="fa-solid fa-chevron-down" />
                                </span>
                            </div>
                            {line.nested && (
                                <div className="pb-3 pl-[calc(1rem+20px+0.75rem)] pr-4 md:pl-[calc(1.5rem+20px+0.75rem)] md:pr-6 @3xl/ledger:pl-[calc(104px+20px+1.5rem+1.5rem)] @3xl/ledger:pr-[calc(16px+0.75rem+1.5rem)]">
                                    {line.nested}
                                </div>
                            )}
                            {open && (
                                <div id={regionId} className="animate-rise border-t border-line-2 bg-panel-2 px-4 md:px-6 py-4 @3xl/ledger:pl-[calc(104px+20px+1.5rem+1.5rem)]">
                                    {line.details}
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}
