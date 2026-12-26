import React, { useState } from 'react';
import { ActionButton, Banner, ChoiceCard, Field, Modal, Money, Select, TextArea } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import type { DepositTarget, FinanceMy } from '../../../../types';
import { LEDGER_CATEGORIES_OUT, LEDGER_CATEGORY_WORDS, LEDGER_NOTE_MAX } from '../../../../lib/ledger';
import { formatAuec, parseAuecInput } from '../../../../lib/money';
import { financeQuery, useFinanceRead } from '../useFinanceRead';
import { landMy } from '../shell/land';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import BehalfPick from './BehalfPick';
import { BEHALF_ME, behalfIdOf, behalfProblem, type Behalf } from './behalf';

/**
 * 1c (the withdrawal side) — Request a withdrawal: a request, held pending with its reason until an officer sends the
 * aUEC in game and says "I've paid it". A reader of the treasury sees what the request would leave AVAILABLE, the
 * figure that already counts what is promised, and (v15 parity) each account's balance in the account list, warned when
 * the request is more than the chosen account holds. Anyone else never sees the treasury's figures.
 */
const titleCase = (w: string) => w.charAt(0) + w.slice(1).toLowerCase();

export default function RequestWithdrawalDialog({ available, balances = null, onClose, onDone }: {
    /** The treasury's available figure, for a reader who holds finance:view; null hides the line. */
    available: number | null;
    /** Each account's balance (the finances bundle, finance:view only); null shows none. */
    balances?: ReadonlyMap<number, number> | null;
    onClose: () => void;
    onDone: () => void;
}) {
    const discardQuestion = useDiscardQuestion();
    const { currentUser } = useAuth();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const my = useFinanceRead<FinanceMy>(financeQuery('finance_my'), landMy);
    const data = my.read.status === 'ok' ? my.read.data : null;
    const targets: DepositTarget[] | null = data?.depositTargets?.state === 'ok' ? data.depositTargets.data : null;

    const [amountText, setAmountText] = useState('');
    const [accountId, setAccountId] = useState<number | null>(null);
    const [reason, setReason] = useState('');
    const [category, setCategory] = useState<string | null>(null);
    const [behalf, setBehalf] = useState<Behalf>(BEHALF_ME);
    const [busy, setBusy] = useState(false);
    const [tried, setTried] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const amount = parseAuecInput(amountText);
    const target = targets ? (targets.find((t) => t.id === accountId) ?? targets[0] ?? null) : null;
    const selfId = currentUser?.id ?? null;
    const trimmed = reason.trim();
    const amountProblem = !amount || amount <= 0 ? 'Enter the amount, in whole aUEC.' : null;
    const reasonProblem = !trimmed ? 'Say what it is for.' : trimmed.length > LEDGER_NOTE_MAX ? `Keep it to ${LEDGER_NOTE_MAX} characters.` : null;
    const whoProblem = behalfProblem(behalf);
    const leaves = available !== null && amount ? available - amount : null;
    const balance = target && balances ? balances.get(target.id) ?? null : null;
    const overAccount = balance !== null && !!amount && amount > balance;
    const confirmers = data?.confirmers.state === 'ok' ? data.confirmers.data : null;

    const submit = async () => {
        setTried(true);
        if (busy || !target || amountProblem || reasonProblem || whoProblem) return;
        setBusy(true);
        setError(null);
        try {
            await rpcAction('finance:submit_withdrawal', {
                accountId: target.id,
                amount,
                reason: trimmed,
                category: category ?? undefined,
                counterpartyUserId: behalfIdOf(behalf),
            });
            addToast('Requested', null, '', { variant: 'success', description: 'An officer pays it in game and marks it paid.' });
            onDone();
        } catch (err) {
            setError(err instanceof Error ? err.message.replace(/\s*\(ref: [^)]*\)$/, '') : 'The request was not sent.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            size="standard"
            title="Request a withdrawal"
            dirty={amountText.length > 0 || reason.length > 0 || accountId !== null || category !== null || behalf.other}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            data-testid="request-withdrawal"
            footer={(
                <div className="flex w-full flex-wrap items-center gap-3">
                    {confirmers !== null && confirmers > 0 && <p className="mr-auto text-[12px] text-mute">{confirmers === 1 ? 'One person can pay this.' : `${confirmers} people can pay this.`}</p>}
                    <ActionButton variant="ghost" size="sm" onClick={onClose} className="ml-auto">Cancel</ActionButton>
                    {targets && targets.length > 0 && <ActionButton variant="primary" size="sm" type="submit" loading={busy}>Request it</ActionButton>}
                </div>
            )}
        >
            {my.read.status === 'loading' && <BlockSkeleton rows={4} label="Loading the accounts" />}
            {my.read.status === 'error' && <Unavailable what="the accounts" onRetry={my.retry} />}
            {data && (!targets ? (
                data.depositTargets === null ? <p className="text-[13px] text-ink-2">You can't request withdrawals.</p> : <Unavailable what="the accounts" onRetry={my.retry} />
            ) : targets.length === 0 || !target ? (
                <p className="text-[13px] text-ink-2">There is no open account to request from.</p>
            ) : (
                <div className="flex flex-col gap-5">
                    {error && <Banner tone="risk" variant="boxed" title="Not requested" role="alert">{error}</Banner>}
                    <div>
                        <p aria-hidden="true" className="mb-2 font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-faint">Amount</p>
                        <label className={cx('flex items-baseline gap-3 rounded-[10px] border bg-well px-4 py-3 transition-[border-color] duration-150 focus-within:border-accent-line', tried && amountProblem ? 'border-risk/45' : 'border-line')}>
                            <span className="sr-only">Amount in aUEC</span>
                            <input
                                data-display-control=""
                                inputMode="numeric"
                                autoComplete="off"
                                value={amountText}
                                onChange={(e) => {
                                    const digits = e.target.value.replace(/[^0-9]/g, '').slice(0, 13);
                                    setAmountText(digits ? (formatAuec(Number(digits)) ?? digits) : '');
                                }}
                                placeholder="0"
                                aria-invalid={tried && !!amountProblem}
                                className="min-w-0 flex-1 bg-transparent font-mono text-[22px] font-bold tabular-nums text-ink outline-hidden placeholder:text-mute"
                                data-testid="withdrawal-amount"
                            />
                            <span className="font-sans text-[12px] text-faint">aUEC</span>
                        </label>
                        {tried && amountProblem && <p className="mt-1.5 text-[12px] text-risk" role="alert">{amountProblem}</p>}
                        {leaves !== null && (
                            <p className={cx('mt-2 text-[12.5px]', leaves < 0 ? 'text-risk' : 'text-mute')} data-testid="withdrawal-leaves">
                                {leaves < 0
                                    ? <>That is <Money amount={-leaves} size="inline" unit tone="risk" /> more than is available.</>
                                    : <>Leaves <Money amount={leaves} size="inline" unit tone="ink" /> available.</>}
                            </p>
                        )}
                        {overAccount && balance !== null && target && (
                            <p className="mt-1.5 flex items-baseline gap-2 text-[12.5px] text-warn" role="status" data-testid="withdrawal-over-account">
                                <i className="fa-solid fa-triangle-exclamation text-[10px]" aria-hidden="true" />
                                <span>{target.name} holds <Money amount={balance} size="inline" unit tone="ink" />.</span>
                            </p>
                        )}
                    </div>
                    <Field label="What it is for" required error={tried && reasonProblem ? reasonProblem : undefined} hint={`${trimmed.length} / ${LEDGER_NOTE_MAX}`}>
                        <TextArea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Medical kit restock" />
                    </Field>
                    <ChoiceCard
                        name="withdrawal-category"
                        legend="Category"
                        legendStyle="label"
                        variant="chip"
                        value={category}
                        onChange={setCategory}
                        options={LEDGER_CATEGORIES_OUT.map((c) => ({ value: c, title: titleCase(LEDGER_CATEGORY_WORDS[c]) }))}
                    />
                    <Field label="Account">
                        <Select value={String(target.id)} onChange={(e) => setAccountId(Number(e.target.value))}>
                            {targets.map((t) => {
                                const b = balances?.get(t.id);
                                return <option key={t.id} value={t.id}>{b !== undefined ? `${t.name} · ${formatAuec(b) ?? ''} aUEC` : t.name}</option>;
                            })}
                        </Select>
                    </Field>
                    <BehalfPick selfId={selfId} selfName={currentUser?.name ?? 'you'} value={behalf} onChange={setBehalf} name="withdrawal" error={tried ? whoProblem : null} />
                </div>
            ))}
        </Modal>
    );
}
