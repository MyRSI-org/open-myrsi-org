import React, { useState } from 'react';
import { ActionButton, Banner, BeforeAfter, Field, Modal, Money, Segmented, Select, SignedLine, TextArea } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import type { TreasuryAccount } from '../../../../types';
import { LEDGER_NOTE_MAX } from '../../../../lib/ledger';
import { formatAuec, formatSignedAuec, parseAuecInput } from '../../../../lib/money';
import { adjustmentFailure, alreadyRecorded, nearCap, newRequestId, type AdjustmentFailure } from './accountsModel';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

/**
 * Record an adjustment (finance:manage) — a figure an officer states with no in-game evidence behind it, booked at once and
 * signed by its author (1q, the signed line). Replaces v15's RecordAdjustmentModal: the account (with its balance), add or
 * take out, the amount, the reason (required), and what the account holds before and after. One request id per opening, kept
 * across every press of it: a retry after a lost answer is never a second adjustment, and one the server already recorded
 * closes the dialog as done, naming the entry.
 */

/** The banner a failed press shows: a lost answer may have landed (look first; the next press is the same request). */
function FailureBanner({ failure, refusedTitle }: { failure: AdjustmentFailure; refusedTitle: string }) {
    const title = failure.kind === 'lost' ? 'Not confirmed' : failure.kind === 'sent' ? 'Already sent' : refusedTitle;
    return (
        <Banner tone={failure.kind === 'refused' ? 'risk' : 'warn'} variant="boxed" title={title} role="alert" data-testid="adjust-failure" data-failure={failure.kind}>
            {failure.words}
        </Banner>
    );
}

/** The entry an earlier press of this opening recorded, as its toast names it: the account, the signed amount, the day. */
const entryLine = (account: string, amount: number, at: string | null, day: (s: string) => string): string =>
    [account, `${formatSignedAuec(amount) ?? ''} aUEC`, at ? day(at) : null].filter(Boolean).join(' · ');

export default function AdjustmentDialog({ accounts, writeOff, held, onClose, onDone }: {
    /** The active accounts. */
    accounts: TreasuryAccount[];
    /**
     * Write it off: an archived account that still holds money, brought to zero by one signed correction with a
     * reason. The account and the amount are fixed; the server books exactly that or nothing.
     */
    writeOff?: TreasuryAccount;
    /** What the treasury holds in all, when known (the write-off's footer: it changes it). */
    held?: number | null;
    onClose: () => void;
    onDone: () => void;
}) {
    if (writeOff) return <WriteOffDialog account={writeOff} held={held ?? null} onClose={onClose} onDone={onDone} />;
    return <AdjustDialog accounts={accounts} onClose={onClose} onDone={onDone} />;
}

/** One archived account to zero: what it holds, the reason, the signed line, what it writes and what held becomes. */
function WriteOffDialog({ account, held, onClose, onDone }: { account: TreasuryAccount; held: number | null; onClose: () => void; onDone: () => void }) {
    const discardQuestion = useDiscardQuestion();
    const { currentUser } = useAuth();
    const fmt = useFormatDate();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [tried, setTried] = useState(false);
    const [failure, setFailure] = useState<AdjustmentFailure | null>(null);
    const [today] = useState(() => new Date().toISOString());
    const [requestId] = useState(newRequestId);
    const signed = -account.balanceCached;
    const reasonProblem = !reason.trim() ? 'Reason required.' : reason.trim().length > LEDGER_NOTE_MAX ? `${LEDGER_NOTE_MAX} characters max.` : null;

    const submit = async () => {
        setTried(true);
        if (busy || reasonProblem || signed === 0) return;
        setBusy(true);
        setFailure(null);
        try {
            const answer = await rpcAction('finance:record_adjustment', { accountId: account.id, amount: signed, reason: reason.trim(), requestId });
            const before = alreadyRecorded(answer);
            if (before) addToast('Already written off', null, '', { variant: 'success', description: entryLine(account.name, before.amount ?? signed, before.at, fmt.date) });
            else addToast('Written off', null, '', { variant: 'success', description: `${account.name} is at zero.` });
            onDone();
        } catch (err) {
            setFailure(adjustmentFailure(err));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title={`Write off ${account.name}`}
            dirty={reason.length > 0}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            footer={(
                <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-2.5">
                    {/* The one clearing that changes what is held: the total, before and after (on a phone, its own line). */}
                    {held !== null && (
                        <p className="mr-auto flex flex-wrap items-baseline gap-x-2 font-mono text-[10.5px] uppercase tracking-[0.12em] text-mute max-sm:w-full" data-testid="write-off-held">
                            <span>Total held</span>
                            <Money amount={held} size="inline" sign={held < 0 ? 'signed' : 'none'} tone="mute" />
                            <i className="fa-solid fa-arrow-right self-center text-[9px] text-faint" aria-hidden="true" />
                            <span className="sr-only">to</span>
                            <Money amount={held + signed} size="inline" sign={held + signed < 0 ? 'signed' : 'none'} tone={signed > 0 ? 'ok' : 'risk'} />
                        </p>
                    )}
                    <ActionButton variant="ghost" className="ml-auto max-md:min-h-11" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="danger" type="submit" loading={busy} className="max-md:min-h-11" data-testid="write-off-submit">Write off</ActionButton>
                </div>
            )}
            data-testid="write-off-dialog"
        >
            <div className="flex flex-col gap-5">
                {failure && <FailureBanner failure={failure} refusedTitle="Write-off failed" />}
                <p className="text-[13px] leading-[1.55] text-ink-2">
                    {account.balanceCached < 0
                        ? 'Records one correction in your name that brings this archived account up to zero.'
                        : 'Records one correction in your name that brings this archived account to zero. Its balance no longer counts toward the treasury.'}
                </p>
                <div className="flex items-baseline gap-3 rounded-[10px] border border-line bg-well px-4 py-3" data-testid="write-off-amount">
                    <span className="sr-only">Amount in aUEC</span>
                    <Money amount={signed} size="row" sign="signed" />
                    <span className="font-sans text-[12px] text-faint">aUEC</span>
                    <span className="ml-auto font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-mute">Correction</span>
                </div>
                <BeforeAfter label="Balance" before={account.balanceCached} after={0} />
                <Field label="Why" required error={tried && reasonProblem ? reasonProblem : undefined} hint={nearCap(reason.trim().length, LEDGER_NOTE_MAX)}>
                    <TextArea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder="The alt was sold" data-testid="write-off-reason" />
                </Field>
                <SignedLine name={currentUser?.name ?? 'you'} when={fmt.date(today)} variant="framed" />
            </div>
        </Modal>
    );
}

function AdjustDialog({ accounts, onClose, onDone }: {
    accounts: TreasuryAccount[];
    onClose: () => void;
    onDone: () => void;
}) {
    const discardQuestion = useDiscardQuestion();
    const { currentUser } = useAuth();
    const fmt = useFormatDate();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [accountId, setAccountId] = useState<number>(accounts[0]?.id ?? 0);
    const [direction, setDirection] = useState<'add' | 'take'>('add');
    const [amountText, setAmountText] = useState('');
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [tried, setTried] = useState(false);
    const [failure, setFailure] = useState<AdjustmentFailure | null>(null);
    const [today] = useState(() => new Date().toISOString());
    const [requestId] = useState(newRequestId);

    const account = accounts.find((a) => a.id === accountId) ?? null;
    const amount = parseAuecInput(amountText);
    const signed = amount && amount > 0 ? (direction === 'add' ? amount : -amount) : 0;
    const amountProblem = !amount || amount <= 0 ? 'Enter an amount in whole aUEC.' : null;
    const reasonProblem = !reason.trim() ? 'Reason required.' : reason.trim().length > LEDGER_NOTE_MAX ? `${LEDGER_NOTE_MAX} characters max.` : null;

    const submit = async () => {
        setTried(true);
        if (busy || !account || amountProblem || reasonProblem) return;
        setBusy(true);
        setFailure(null);
        try {
            const answer = await rpcAction('finance:record_adjustment', { accountId: account.id, amount: signed, reason: reason.trim(), requestId });
            const before = alreadyRecorded(answer);
            if (before) addToast('Already recorded', null, '', { variant: 'success', description: entryLine(account.name, before.amount ?? signed, before.at, fmt.date) });
            else addToast('Adjustment recorded', null, '', { variant: 'success', description: account.name });
            onDone();
        } catch (err) {
            setFailure(adjustmentFailure(err));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title="Record adjustment"
            dirty={amountText.length > 0 || reason.length > 0 || accountId !== (accounts[0]?.id ?? 0) || direction !== 'add'}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            footer={(
                <div className="flex w-full flex-wrap items-center justify-end gap-2">
                    <ActionButton variant="ghost" className="max-md:min-h-11" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={busy} className="max-md:min-h-11" data-testid="adjust-submit">Record adjustment</ActionButton>
                </div>
            )}
            data-testid="adjust-dialog"
        >
            <div className="flex flex-col gap-5">
                {failure && <FailureBanner failure={failure} refusedTitle="Adjustment not recorded" />}
                <Field label="Account">
                    {/* A lost answer stays said while the account changes: the press it was about may still have landed. */}
                    <Select value={String(accountId)} onChange={(e) => { setAccountId(Number(e.target.value)); if (failure?.kind !== 'lost') setFailure(null); }} data-testid="adjust-account">
                        {accounts.map((a) => <option key={a.id} value={a.id}>{`${a.name} · ${formatAuec(a.balanceCached) ?? ''} aUEC`}</option>)}
                    </Select>
                </Field>
                <div className="flex flex-wrap items-center gap-3">
                    <Segmented
                        label="Direction"
                        value={direction}
                        onChange={(v) => setDirection(v === 'take' ? 'take' : 'add')}
                        options={[{ value: 'add', label: 'Add' }, { value: 'take', label: 'Take out' }]}
                    />
                </div>
                <div>
                    <label className={cx('flex items-baseline gap-3 rounded-[10px] border bg-well px-4 py-3 transition-[border-color] duration-150 focus-within:border-accent-line', tried && amountProblem ? 'border-risk/45' : 'border-line')}>
                        <span className="sr-only">Amount in aUEC</span>
                        <span aria-hidden="true" className={cx('font-mono text-[22px] font-bold', direction === 'add' ? 'text-ok' : 'text-risk')}>{direction === 'add' ? '+' : '−'}</span>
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
                            data-testid="adjust-amount"
                        />
                        <span className="font-sans text-[12px] text-faint">aUEC</span>
                    </label>
                    {tried && amountProblem && <p className="mt-1.5 text-[12px] text-risk" role="alert">{amountProblem}</p>}
                </div>
                {account && <BeforeAfter label={account.name} before={account.balanceCached} after={account.balanceCached + signed} />}
                <Field label="Why" required error={tried && reasonProblem ? reasonProblem : undefined} hint={nearCap(reason.trim().length, LEDGER_NOTE_MAX)}>
                    <TextArea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} data-testid="adjust-reason" />
                </Field>
                <SignedLine name={currentUser?.name ?? 'you'} when={fmt.date(today)} variant="framed" />
            </div>
        </Modal>
    );
}
