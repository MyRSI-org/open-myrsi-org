import React, { ReactNode } from 'react';
import { ActionButton, Money, StatusChip } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import type { LedgerEntry, TreasuryAccount } from '../../../../types';
import {
    LEDGER_ENTRY_TYPE_WORDS, buildLedgerRegister, describeLedgerSource, ledgerEntryTitle, ledgerRowLabels,
    type LedgerRegisterItem, type LedgerSourceContext,
} from '../../../../lib/ledgerSourceLine';
import { GLYPH_TONE, entryGlyph, entryMeta, itemIds, itemKey, moneyStateOf, statusWord } from '../ledger/ledgerWords';
import { Unavailable } from '../shell/states';
import SectionHead from '../../../shared/ui/surface/SectionHead';

/**
 * 1b · the recent entries (the newest ten rows the overview carries), read as the Ledger reads them: a reversal is ONE
 * paired line when both halves are among them, a transfer's two legs one line that nets to zero, a settlement one batch.
 * Each line opens itself on the Ledger. A pending line is tinted (it is not money yet); the figure is signed and coloured
 * by direction and dimmed while it waits. With nothing on the ledger the band says what will arrive here, naming the alt.
 * The block is titled "Recent entries", not "Last ten": the ten rows fold to fewer lines. A bundle that could not be read
 * says so.
 */
interface Line {
    id: string;
    glyph: { icon: string; tone: keyof typeof GLYPH_TONE; label: string };
    title: string;
    meta: string | null;
    who: string;
    amount: ReactNode;
    status: string;
    pending: boolean;
}

/** A person by their surname in the WHO column ("OKONKWO · WITHDRAWAL", as drawn); the ledger prints the full name. */
const surname = (name: string | null | undefined, fallback: string) => {
    const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : fallback;
};

function lineOf(item: LedgerRegisterItem, ctx: LedgerSourceContext, accounts: ReadonlyMap<number, TreasuryAccount>): Line {
    switch (item.kind) {
        case 'entry': {
            const e = item.entry;
            const party = e.counterparty ? surname(e.counterparty.name, ledgerRowLabels(e, ctx).party) : ledgerRowLabels(e, ctx).party;
            return {
                id: e.id,
                glyph: entryGlyph(e),
                title: ledgerEntryTitle(e, ctx),
                meta: entryMeta(e, ctx, true),
                who: `${party} · ${LEDGER_ENTRY_TYPE_WORDS[e.entryType]}`,
                amount: <Money amount={e.amount} sign="signed" state={moneyStateOf(e)} />,
                status: statusWord(e),
                pending: e.status === 'pending' || e.status === 'receivable',
            };
        }
        case 'reversal': {
            const c = item.correction;
            const o = item.original;
            return {
                id: c.id,
                glyph: { icon: 'fa-rotate-left', tone: 'mute', label: 'Reversal' },
                title: o ? `${ledgerEntryTitle(o, ctx)}, reversed` : 'Correction',
                meta: o ? 'Paired' : 'Correction',
                who: `${surname(c.createdBy?.name, 'An officer')} · Reversal`,
                amount: o ? <Money amount={0} paired /> : <Money amount={c.amount} sign="signed" />,
                status: 'Reversed',
                pending: false,
            };
        }
        case 'transfer': {
            const out = item.legs.find((l) => l.amount < 0) ?? item.legs[0];
            const inn = item.legs.find((l) => l.amount > 0) ?? item.legs[item.legs.length - 1];
            return {
                id: out.id,
                glyph: { icon: 'fa-right-left', tone: 'mute', label: 'Between accounts' },
                title: `${accounts.get(out.accountId)?.name ?? 'An account'} → ${accounts.get(inn.accountId)?.name ?? 'An account'}`,
                meta: 'Two legs',
                who: `${surname(out.createdBy?.name, 'An officer')} · Transfer`,
                amount: <Money amount={0} paired />,
                status: statusWord(out),
                pending: false,
            };
        }
        case 'batch': {
            const es = item.entries;
            const pending = es.some((e) => e.status === 'pending');
            const payouts = es.every((e) => e.entryType === 'payout');
            const op = describeLedgerSource(es[0], ctx) ?? 'An operation';
            return {
                id: es[0].id,
                glyph: { icon: 'fa-users', tone: pending ? 'warn' : 'mute', label: 'Settlement' },
                title: payouts ? `${op} · ${es.length} payouts` : `${op} · settlement`,
                meta: 'One batch',
                who: `${es.length} entries · ${payouts ? 'Payout' : 'Settlement'}`,
                amount: <Money amount={es.reduce((t, e) => t + e.amount, 0)} sign="signed" state={pending ? 'pending' : 'confirmed'} />,
                status: pending ? 'Pending' : 'Confirmed',
                pending,
            };
        }
    }
}

export default function RecentEntries({ entries, ctx, accounts, altName, canConfirm = false, onOpenEntry, onOpenLedger, onRetry }: {
    /** null: the finances bundle could not be read. */
    entries: LedgerEntry[] | null;
    ctx: LedgerSourceContext;
    accounts: readonly TreasuryAccount[];
    altName: string | null;
    /** The viewer confirms deposits (finance:approve): the empty line says a recorded one comes to them. */
    canConfirm?: boolean;
    onOpenEntry: (id: string) => void;
    onOpenLedger: () => void;
    onRetry: () => Promise<void>;
}) {
    const byId = new Map(accounts.map((a) => [a.id, a] as const));
    const items = entries ? buildLedgerRegister(entries).slice(0, 10) : [];
    return (
        <div data-recent-entries="">
            <SectionHead
                title="Recent entries"
                right={<ActionButton variant="link" size="sm" onClick={onOpenLedger} className="uppercase tracking-[0.12em] font-mono text-[11px] max-md:min-h-11" trailing={<i className="fa-solid fa-arrow-right text-[9px]" aria-hidden="true" />}>Full ledger</ActionButton>}
            />
            {entries === null ? (
                <Unavailable what="the recent entries" onRetry={onRetry} className="mt-3" />
            ) : items.length === 0 ? (
                <p className="mt-3 max-w-[560px] text-[13px] leading-[1.55] text-ink-2">
                    {altName
                        ? canConfirm
                            ? <>Nothing recorded yet. When a member sends aUEC to <span className="font-mono font-semibold text-accent">{altName}</span> and records it here, it appears for you to confirm.</>
                            : <>Nothing recorded yet. Deposits go to <span className="font-mono font-semibold text-accent">{altName}</span>.</>
                        : 'Nothing recorded yet. When a member records a deposit, it appears here.'}
                </p>
            ) : (
                <ul className="mt-2">
                    {items.map((item, i) => {
                        const l = lineOf(item, ctx, byId);
                        const open = itemIds(item)[0] ?? l.id;
                        return (
                            <li key={itemKey(item)} className="sf-enter border-b border-line-2 last:border-b-0" style={{ transitionDelay: `${i * 30}ms` }}>
                                <button
                                    type="button"
                                    onClick={() => onOpenEntry(open)}
                                    className={cx(
                                        'group grid w-full grid-cols-[18px_minmax(0,1fr)_auto] md:grid-cols-[18px_minmax(0,1fr)_minmax(0,190px)_auto_96px] items-center gap-x-3 gap-y-1 rounded-md px-2 py-3 text-left transition-colors duration-150',
                                        'hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent-line',
                                        l.pending && 'bg-warn/[0.05]',
                                    )}
                                >
                                    <span className={cx('text-center text-[12px]', GLYPH_TONE[l.glyph.tone])}>
                                        <i className={cx('fa-solid', l.glyph.icon)} aria-hidden="true" />
                                        <span className="sr-only">{l.glyph.label}</span>
                                    </span>
                                    <span className="min-w-0 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                                        <span className="truncate text-[13.5px] font-semibold text-ink">{l.title}</span>
                                        {l.meta && <span className="truncate font-mono text-[10.5px] uppercase tracking-[0.1em] text-faint">{l.meta}</span>}
                                    </span>
                                    <span className="hidden md:block truncate font-mono text-[10.5px] uppercase tracking-[0.1em] text-mute">{l.who}</span>
                                    <span className="justify-self-end">{l.amount}</span>
                                    <span className="hidden md:flex justify-end"><StatusChip word={l.status} size="sm" dot /></span>
                                    <span className="col-start-2 md:hidden font-mono text-[10px] uppercase tracking-[0.1em] text-faint">{`${l.who} · ${l.status}`}</span>
                                </button>
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );
}
