import React, { useMemo, useState } from 'react';
import { ActionButton, Banner, BeforeAfter, Field, Modal, Money, Select, StatusChip, TextInput } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import type { TreasuryAccount } from '../../../../types';
import { LEDGER_NOTE_MAX } from '../../../../lib/ledger';
import { formatAuec, parseAuecInput } from '../../../../lib/money';
import { ACCOUNT_GLYPH } from '../ledger/ledgerWords';
import { newRequestId } from './accountsModel';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

/**
 * 1h — Move funds (finance:manage, `finance:transfer`): from one of the org's accounts to another. Both legs are
 * confirmed on write, so the dialog shows exactly what it writes, the two accounts before and after, and that the
 * total held does not move. Two accounts naming different alts get a warning: the aUEC has to move in game too. One
 * request id per opening, so a retry after a lost answer never moves the money twice (the server says so).
 */
const words = (e: unknown): string => (e instanceof Error ? e.message : '').replace(/\s*\(ref: [^)]*\)\s*$/, '').trim() || 'Try again.';

export default function MoveFundsDialog({ accounts, from: initialFrom, to: initialTo, archived, held, onClose, onDone }: {
    /** The active accounts. */
    accounts: TreasuryAccount[];
    /**
     * Move the balance: an archived account that still holds money, moved out whole into one of the active accounts. The
     * source and the amount are fixed: the server moves all of it or nothing.
     */
    archived?: TreasuryAccount;
    /** The account to move from, when the dialog is opened from one (an archive refused for its balance). */
    from?: number;
    /** The account to move into (an archive refused for a balance below zero: it is filled, never drawn from). */
    to?: number;
    /** What the treasury holds in all, when known. */
    held: number | null;
    onClose: () => void;
    onDone: () => void;
}) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [requestId] = useState(newRequestId);
    const firstFrom = archived ?? accounts.find((a) => a.id === initialFrom)
        ?? [...accounts].filter((a) => a.id !== initialTo).sort((a, b) => b.balanceCached - a.balanceCached)[0];
    const [fromId, setFromId] = useState<number>(firstFrom?.id ?? 0);
    const [toId, setToId] = useState<number>(
        accounts.find((a) => a.id === initialTo && a.id !== (firstFrom?.id ?? 0))?.id
        ?? accounts.find((a) => a.id !== (firstFrom?.id ?? 0))?.id
        ?? 0,
    );
    const [amountText, setAmountText] = useState(() => (archived ? (formatAuec(archived.balanceCached) ?? '') : ''));
    // What the dialog opened with, for the discard question.
    const [opened] = useState(() => ({ fromId, toId }));
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [tried, setTried] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const from = archived ?? accounts.find((a) => a.id === fromId) ?? null;
    const to = accounts.find((a) => a.id === toId) ?? null;
    const amount = parseAuecInput(amountText);
    const moving = amount && amount > 0 ? amount : 0;
    const amountProblem = !amount || amount <= 0
        ? 'Enter the amount, in whole aUEC.'
        : from && amount > from.balanceCached ? `${from.name} holds ${formatAuec(from.balanceCached) ?? ''} aUEC.` : null;
    const reasonProblem = !reason.trim() ? 'Say why.' : reason.trim().length > LEDGER_NOTE_MAX ? `Keep it to ${LEDGER_NOTE_MAX} characters.` : null;
    const sameProblem = fromId === toId ? 'Pick two different accounts.' : null;
    const altsDiffer = !!from?.gameHandle && !!to?.gameHandle && from.gameHandle.toLowerCase() !== to.gameHandle.toLowerCase();
    const toChoices = useMemo(() => accounts.filter((a) => a.id !== fromId), [accounts, fromId]);

    const pickFrom = (id: number) => {
        setFromId(id);
        if (id === toId) setToId(accounts.find((a) => a.id !== id)?.id ?? 0);
        setError(null);
    };

    const submit = async () => {
        setTried(true);
        if (busy || !from || !to || amountProblem || reasonProblem || sameProblem) return;
        setBusy(true);
        setError(null);
        try {
            await rpcAction('finance:transfer', { fromAccountId: from.id, toAccountId: to.id, amount, reason: reason.trim(), requestId });
            addToast('Moved', null, '', { variant: 'success', description: `${formatAuec(moving) ?? ''} aUEC from ${from.name} to ${to.name}.` });
            onDone();
        } catch (err) {
            setError(words(err));
        } finally {
            setBusy(false);
        }
    };

    const side = (label: string, account: TreasuryAccount | null, choices: TreasuryAccount[], onPick: (id: number) => void, delta: number) => (
        <div className="min-w-0 rounded-xl border border-line bg-panel-2 px-4 py-3.5">
            {archived && account?.id === archived.id ? (
                // Moving an archived account's balance: the source is fixed (it is not one of the active choices).
                <div>
                    <p className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-mute">{label}</p>
                    <p className="mt-2 flex flex-wrap items-center gap-2" data-testid="move-archived-from">
                        <span className="text-[14px] font-semibold text-ink">{archived.name}</span>
                        <StatusChip word="Archived" size="sm" />
                    </p>
                </div>
            ) : (
                <Field label={label}>
                    <Select value={account ? String(account.id) : ''} onChange={(e) => onPick(Number(e.target.value))} data-testid={`move-${label.toLowerCase()}`}>
                        {choices.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </Select>
                </Field>
            )}
            {account && (
                <div className="mt-2.5 flex items-center gap-2.5">
                    <i className={cx('fa-solid text-[12px] text-accent', ACCOUNT_GLYPH[account.type])} aria-hidden="true" />
                    {/* The fixed archived source is named once, above; its figure line says Balance. */}
                    <BeforeAfter label={archived && account.id === archived.id ? 'Balance' : account.name} before={account.balanceCached} after={account.balanceCached + delta} className="min-w-0 flex-1" />
                </div>
            )}
        </div>
    );

    return (
        <Modal
            open
            onClose={onClose}
            size="wide"
            title={archived ? `Move the balance of ${archived.name}` : 'Move funds'}
            dirty={(!archived && amountText.length > 0) || reason.length > 0 || fromId !== opened.fromId || toId !== opened.toId}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            footer={(
                <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-2.5">
                    {/* On a phone the total takes its own line; Cancel and Move it stay together at the right. */}
                    {held !== null && (
                        <p className="mr-auto font-mono text-[10.5px] uppercase tracking-[0.12em] text-mute max-sm:w-full" data-testid="move-held">
                            {'Total held stays '}<Money amount={held} size="inline" tone="ink" />
                        </p>
                    )}
                    <ActionButton variant="ghost" onClick={onClose} className="ml-auto max-md:min-h-11">Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={busy} className="max-md:min-h-11" data-testid="move-submit">Move it</ActionButton>
                </div>
            )}
            data-testid="move-funds"
        >
            <div className="flex flex-col gap-5">
                {error && <Banner tone="risk" variant="boxed" title="Not moved" role="alert">{error}</Banner>}
                <div className="grid grid-cols-1 items-stretch gap-3 sm:grid-cols-[minmax(0,1fr)_24px_minmax(0,1fr)]">
                    {side('From', from, accounts, pickFrom, -moving)}
                    <span aria-hidden="true" className="flex items-center justify-center text-accent max-sm:rotate-90"><i className="fa-solid fa-arrow-right text-[13px]" /></span>
                    {side('To', to, toChoices, (id) => { setToId(id); setError(null); }, moving)}
                </div>
                {tried && sameProblem && <p className="-mt-2 text-[12px] text-risk" role="alert">{sameProblem}</p>}

                {archived ? (
                    // The amount is fixed (the whole balance): said as a figure, never drawn as a box to type in.
                    <p className="flex items-baseline gap-3 px-1" data-testid="move-amount-fixed">
                        <span className="sr-only">Amount in aUEC</span>
                        <Money amount={archived.balanceCached} size="lg" unit />
                        <span className="ml-auto font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-mute" data-testid="move-all-fixed">All of it</span>
                    </p>
                ) : (
                    <div>
                        <div className={cx('flex items-center gap-3 rounded-[10px] border bg-well px-4 py-2.5 transition-[border-color] duration-150 focus-within:border-accent-line', tried && amountProblem ? 'border-risk/45' : 'border-line')}>
                            <label className="flex min-w-0 flex-1 items-baseline gap-3">
                                <span className="sr-only">Amount in aUEC</span>
                                <input
                                    data-display-control=""
                                    inputMode="numeric"
                                    autoComplete="off"
                                    value={amountText}
                                    onChange={(e) => {
                                        const digits = e.target.value.replace(/[^0-9]/g, '').slice(0, 13);
                                        setAmountText(digits ? (formatAuec(Number(digits)) ?? digits) : '');
                                        setError(null);
                                    }}
                                    placeholder="0"
                                    aria-invalid={tried && !!amountProblem}
                                    className="min-w-0 flex-1 bg-transparent font-mono text-[22px] font-bold tabular-nums text-ink outline-hidden placeholder:text-mute"
                                    data-testid="move-amount"
                                />
                                <span className="font-sans text-[12px] text-faint">aUEC</span>
                            </label>
                            {from && from.balanceCached > 0 && (
                                <ActionButton variant="ghost" size="sm" className="ml-auto max-md:min-h-11" onClick={() => setAmountText(formatAuec(from.balanceCached) ?? '')} data-testid="move-all">All of it</ActionButton>
                            )}
                        </div>
                        {tried && amountProblem && <p className="mt-1.5 text-[12px] text-risk" role="alert">{amountProblem}</p>}
                    </div>
                )}

                <Field label="Why" required error={tried && reasonProblem ? reasonProblem : undefined}>
                    <TextInput value={reason} onChange={(e) => setReason(e.target.value)} placeholder={archived ? 'Closing out the old float' : 'Topping up cover before the contract'} data-testid="move-reason" />
                </Field>

                {from && to && moving > 0 && !sameProblem && (
                    <div className="animate-rise rounded-[10px] border border-accent-line bg-accent-soft/40 px-4 py-3.5" data-testid="move-writes">
                        <p className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-accent">What it writes</p>
                        <dl className="mt-2.5 grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-4 gap-y-1.5 text-[12.5px]">
                            <dt className="truncate font-mono uppercase tracking-[0.08em] text-ink-2">{from.name}</dt>
                            <dd><Money amount={-moving} size="row" sign="signed" /></dd>
                            <dd className="font-mono text-[10.5px] text-dim">Transfer</dd>
                            <dt className="truncate font-mono uppercase tracking-[0.08em] text-ink-2">{to.name}</dt>
                            <dd><Money amount={moving} size="row" sign="signed" /></dd>
                            <dd className="font-mono text-[10.5px] text-dim">Transfer</dd>
                            <dt className="border-t border-accent-line pt-1.5 font-mono uppercase tracking-[0.08em] text-mute">Net</dt>
                            <dd className="border-t border-accent-line pt-1.5"><Money amount={0} size="row" tone="ink" /></dd>
                            <dd className="border-t border-accent-line pt-1.5 font-mono text-[10.5px] text-dim">One move</dd>
                        </dl>
                    </div>
                )}

                {altsDiffer && from && to && (
                    <Banner tone="warn" variant="boxed" title="Two different alts" data-testid="move-alts">
                        {`${from.name} sits on ${from.gameHandle} and ${to.name} on ${to.gameHandle}. Send the aUEC between them in game too.`}
                    </Banner>
                )}
            </div>
        </Modal>
    );
}
