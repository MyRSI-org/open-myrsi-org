import React, { useState } from 'react';
import {
    ActionButton, Banner, ChoiceCard, Field, FigureCard, MemberChip, Modal, Money, MonoLabel, Select, SignedLine, TextArea, TextInput, useMemberChipRoster,
} from '../../../shared/ui';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { formatAuec, formatSignedAuec, parseAuecInput } from '../../../../lib/money';
import {
    STATEMENT_CLOSE_NOTE_MAX, STATEMENT_NOTE_MAX, STATEMENT_REASONS, STATEMENT_REASON_WORDS,
    type FinanceCheckAlt, type StatementReason, type TreasuryStatement,
} from '../../../../lib/treasuryStatements';
import type { TreasuryAccount } from '../../../../types';
import { financeQuery, useFinanceRead } from '../useFinanceRead';
import { landAltEntries, landStatement } from '../shell/land';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { bookedEntriesWords, correctionAccounts, correctionFitsNowhere, lastStatementLine, refusedInWords, shareOfBalance } from './statementWords';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

/**
 * 1l — the typed statement. The ledger's figure, what the officer types the alt holds, and what is unexplained between
 * them. Agreeing files the row alone, whatever waits on the desk. A disagreement asks for one of the four reasons and
 * writes ONE signed correction of exactly the difference, so it waits while anything for the alt waits on the desk, and it
 * has to fit on one account. The server refuses in words and writes nothing; the figures are read again on a refusal. One
 * request id per opening, so a retry after a lost answer files once. A failure with no 4xx answer says nothing about the
 * commit: the sheet says it could not tell, and only a re-read that finds a new statement with the difference this press
 * asked for says it was filed.
 *
 * The review state (`statement=<uuid>`, the review's link and each alt's last statement) reads the row back: the figures
 * as they stood, the typed figure's signed line, the reason and, for finance:manage on an open disagreement, Close with a
 * note.
 */
const words = (e: unknown, fallback = 'Try again.'): string => (e instanceof Error ? e.message : '').replace(/\s*\(ref: [^)]*\)\s*$/, '').trim() || fallback;

const newRequestId = (): string => {
    const c = (globalThis as { crypto?: Crypto }).crypto;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    return '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (d) => (Number(d) ^ (Math.random() * 16) >> (Number(d) / 4)).toString(16));
};

const FIGURES = 'grid grid-cols-1 gap-3 @xl/sheet:grid-cols-3';
const BOX = 'rounded-[11px] border border-line bg-panel-2 px-4 py-3.5';

/** Unexplained, signed three ways (arrow, sign, word, with colour third), and its share of the balance. */
function UnexplainedCard({ difference, ledger }: { difference: number | null; ledger: number }) {
    if (difference === null) {
        return <FigureCard label="Unexplained" figure={<span className="block text-[13.5px] font-semibold leading-[26px] text-faint">Type what it holds</span>} data-testid="statement-unexplained" />;
    }
    if (difference === 0) {
        return <FigureCard tone="ok" label="Unexplained" figure={<Money amount={0} size="lg" tone="ok" unit={false} />} sub="Agrees with the ledger" data-testid="statement-unexplained" />;
    }
    const tone = difference < 0 ? 'risk' : 'warn';
    return (
        <FigureCard
            tone={tone}
            label="Unexplained"
            figure={<Money amount={difference} size="lg" sign="flow" tone={tone} unit={false} className="flex-wrap" />}
            sub={shareOfBalance(difference, ledger) ?? undefined}
            data-testid="statement-unexplained"
        />
    );
}

function WaitingLine({ alt }: { alt: FinanceCheckAlt }) {
    const { entries, moneyIn, moneyOut } = alt.waiting;
    if (entries <= 0) return null;
    return (
        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[12.5px] text-warn" data-testid="statement-waiting">
            <i className="fa-solid fa-hourglass-half text-[11px]" aria-hidden="true" />
            <span>{`${entries.toLocaleString('en-GB')} waiting on the desk:`}</span>
            {moneyIn > 0 && <Money amount={moneyIn} size="inline" sign="signed" tone="warn" />}
            {moneyIn > 0 && moneyOut > 0 && <span aria-hidden="true">/</span>}
            {moneyOut > 0 && <Money amount={-moneyOut} size="inline" sign="signed" tone="warn" />}
        </p>
    );
}

function FileSheet({ alt, onClose, onFiled, onReread, onOpenDesk, onOpenAccounts }: {
    alt: FinanceCheckAlt;
    onClose: () => void;
    onFiled: () => void;
    onReread: () => Promise<void>;
    onOpenDesk?: () => void;
    onOpenAccounts: () => void;
}) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const fmt = useFormatDate();
    const [requestId] = useState(newRequestId);
    const [noAnswer, setNoAnswer] = useState(false);
    // What the last press asked for, as it stood at the press. A figure worked out later is against a ledger that press moved.
    const [pressed, setPressed] = useState<{ over: string | null; difference: number } | null>(null);
    const [typedText, setTypedText] = useState('');
    const [reason, setReason] = useState<StatementReason | null>(null);
    const [note, setNote] = useState('');
    const landable = correctionAccounts(alt);
    const [accountChoice, setAccountChoice] = useState<number | null>(null);
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const entries = useFinanceRead(financeQuery('finance_alt_entries', { handle: alt.handle }), landAltEntries, alt.ledgerTotal);

    const typed = parseAuecInput(typedText);
    const difference = typed === null ? null : typed - alt.ledgerTotal;
    const disagrees = difference !== null && difference !== 0;
    const waits = alt.waiting.entries > 0;
    const blockedByDesk = disagrees && waits;
    const fitsNowhere = disagrees && !blockedByDesk && correctionFitsNowhere(landable, difference);
    // The answer was lost and the re-read shows a statement newer than the press, with the difference that press asked for.
    // Anything else is another officer's or nothing at all: it stays "could not tell", where pressing again files once.
    const filedAfterAll = noAnswer && pressed !== null && alt.last !== null && alt.last.id !== pressed.over && alt.last.difference === pressed.difference;
    const finish = filedAfterAll ? onFiled : onClose;
    const trimmed = note.trim();
    const noteTooLong = trimmed.length > STATEMENT_NOTE_MAX;
    const accountId = landable.some((a) => a.id === accountChoice) ? accountChoice : landable[0]?.id ?? null;
    const typedProblem = tried && typed === null ? 'Type what the alt holds as a whole number of aUEC.' : null;
    const reasonProblem = tried && disagrees && reason === null ? 'Pick why the alt holds something else.' : null;

    const submit = async () => {
        if (busy || filedAfterAll) return;
        setTried(true);
        if (typed === null || blockedByDesk || fitsNowhere || noteTooLong || (disagrees && reason === null)) return;
        setBusy(true);
        setRefusal(null);
        setNoAnswer(false);
        setPressed({ over: alt.last?.id ?? null, difference: typed - alt.ledgerTotal });
        try {
            await rpcAction('finance:file_statement', {
                handle: alt.handle,
                ledgerTotal: alt.ledgerTotal,
                typed,
                requestId,
                ...(disagrees ? {
                    reason,
                    ...(trimmed ? { note: trimmed } : {}),
                    ...(landable.length > 1 && accountId !== null ? { accountId } : {}),
                } : {}),
            });
            addToast('Statement filed', null, '', { variant: 'success', description: disagrees ? 'One correction is on the ledger.' : 'It agrees with the ledger.' });
            onFiled();
        } catch (e) {
            const refused = refusedInWords(e);
            if (refused) setRefusal(words(e));
            // Whatever it refused on (the ledger moved, a desk that filled, a repair under way), the sheet shows it as it is now.
            await onReread().catch(() => undefined);
            // Said once the re-read is in, so "could not tell" never flashes over a filing it has just found, and File answers at once.
            if (!refused) setNoAnswer(true);
        } finally {
            setBusy(false);
        }
    };

    const entryLine = entries.read.status === 'ok'
        ? bookedEntriesWords(entries.read.data.entries)
        : entries.read.status === 'error' ? 'Entries not counted' : undefined;

    return (
        <Modal
            open
            onClose={finish}
            size="wide"
            eyebrow={alt.handle}
            title="File a statement"
            consequence={filedAfterAll ? undefined : 'Open the alt in game and type what it holds.'}
            dirty={!filedAfterAll && (typedText.length > 0 || trimmed.length > 0 || reason !== null || accountChoice !== null)}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            data-testid="statement-sheet"
            footer={filedAfterAll ? <ActionButton size="sm" onClick={finish}>Done</ActionButton> : (
                <>
                    <ActionButton variant="ghost" size="sm" onClick={onClose} disabled={busy}>Cancel</ActionButton>
                    {!blockedByDesk && !fitsNowhere && <ActionButton type="submit" size="sm" loading={busy}>File the statement</ActionButton>}
                </>
            )}
        >
            {filedAfterAll ? (
                <Banner tone="ok" variant="boxed" title="Statement filed" data-testid="statement-filed-after-all">
                    {`The answer never reached this page, but the statement is on the record: ${lastStatementLine(alt.last, fmt.date).state ?? ''}.`}
                </Banner>
            ) : (
            <div className="@container/sheet flex flex-col gap-4">
                {!alt.last && (
                    <p className="text-[12.5px] leading-[1.5] text-mute" data-testid="statement-first">
                        First statement for this alt. It checks what the alt holds today; it can&apos;t tell what happened before.
                    </p>
                )}
                {refusal && <Banner tone="risk" variant="boxed" title="Not filed" data-testid="statement-refusal">{refusal}</Banner>}
                {noAnswer && (
                    <Banner tone="warn" variant="boxed" title="Couldn't tell if it was filed" data-testid="statement-no-answer">
                        The answer never came. Press File the statement again: it can only file once.
                    </Banner>
                )}
                <div className={FIGURES}>
                    <FigureCard
                        label="The ledger says"
                        figure={<Money amount={alt.ledgerTotal} size="lg" tone="ink" unit={false} data-testid="statement-ledger" />}
                        sub={entryLine}
                    />
                    <FigureCard
                        tone="accent"
                        label="The alt actually holds"
                        figure={(
                            <input
                                data-display-control=""
                                inputMode="numeric"
                                autoComplete="off"
                                aria-label="What the alt actually holds, in whole aUEC"
                                aria-invalid={typedProblem !== null}
                                value={typedText}
                                onChange={(e) => {
                                    const digits = e.target.value.replace(/[^0-9]/g, '').slice(0, 13);
                                    setTypedText(digits ? (formatAuec(Number(digits)) ?? digits) : '');
                                    setRefusal(null);
                                }}
                                placeholder="0"
                                className="w-full min-w-0 border-b border-accent-line bg-transparent pb-0.5 font-mono text-[26px] font-bold leading-none tracking-[-0.025em] tabular-nums text-ink outline-hidden placeholder:text-mute focus:border-accent"
                                data-testid="statement-typed"
                            />
                        )}
                        sub={typedProblem ? <span role="alert" className="text-risk">{typedProblem}</span> : <>Whole <span className="normal-case">aUEC</span></>}
                    />
                    <UnexplainedCard difference={difference} ledger={alt.ledgerTotal} />
                </div>
                <WaitingLine alt={alt} />
                {blockedByDesk && (
                    <Banner
                        tone="warn"
                        variant="boxed"
                        title="Clear what's waiting on the desk first."
                        data-testid="statement-desk-first"
                        action={onOpenDesk ? <ActionButton variant="link" size="sm" onClick={onOpenDesk}>Open the desk</ActionButton> : undefined}
                    />
                )}
                {fitsNowhere && (
                    <Banner
                        tone="warn"
                        variant="boxed"
                        title="Move the money into one account first."
                        data-testid="statement-fits-nowhere"
                        action={<ActionButton variant="link" size="sm" onClick={onOpenAccounts}>Open Accounts &amp; rules</ActionButton>}
                    >
                        The correction lands whole on one account, and this one would take each of them below zero.
                    </Banner>
                )}
                {disagrees && !blockedByDesk && !fitsNowhere && (
                    <>
                        <div className={BOX}>
                            <ChoiceCard
                                name="statement-reason"
                                legend="What it usually is · pick one"
                                legendStyle="label"
                                density="row"
                                columns={1}
                                options={STATEMENT_REASONS.map((r) => ({ value: r, title: STATEMENT_REASON_WORDS[r] }))}
                                value={reason}
                                onChange={(r) => { setReason(r); setRefusal(null); }}
                            />
                            {reasonProblem && <p role="alert" className="mt-2 text-[12.5px] text-risk">{reasonProblem}</p>}
                            <Field
                                label="A note"
                                className="mt-3"
                                hint={trimmed.length > 0 ? `${trimmed.length} / ${STATEMENT_NOTE_MAX}` : undefined}
                                error={noteTooLong ? `Keep the note to ${STATEMENT_NOTE_MAX} characters.` : undefined}
                            >
                                <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="Fuel bought straight from the alt during the Halo run" data-testid="statement-note" />
                            </Field>
                            {landable.length > 1 && (
                                <Field label="The account it lands on" className="mt-3">
                                    <Select value={accountId === null ? '' : String(accountId)} onChange={(e) => { setAccountChoice(Number(e.target.value)); setRefusal(null); }} data-testid="statement-account">
                                        {landable.map((a) => <option key={a.id} value={a.id}>{`${a.name} · ${formatAuec(a.balance) ?? ''}`}</option>)}
                                    </Select>
                                </Field>
                            )}
                        </div>
                        <p className="text-[12.5px] leading-[1.5] text-mute" data-testid="statement-writes">
                            Writes one <code className="font-mono text-[11.5px] font-medium text-accent">adjustment</code> of <Money amount={difference ?? 0} size="inline" sign="signed" tone="ink" /> in the <span className="font-semibold text-ink-2">correction</span> category, signed and dated, and files the statement.
                        </p>
                    </>
                )}
            </div>
            )}
        </Modal>
    );
}

/** A member on the row: their chip while the roster holds them; one deleted since cleared the column, one gone has no name here. */
function Who({ id }: { id: number | null }) {
    const roster = useMemberChipRoster();
    return id !== null && roster.byId.has(id) ? <MemberChip userId={id} density="inline" /> : <>a former member</>;
}

function ReviewBody({ s, accounts, onOpenEntry }: { s: TreasuryStatement; accounts: readonly TreasuryAccount[]; onOpenEntry: (id: string) => void }) {
    const fmt = useFormatDate();
    const landed = s.correctionAccountId === null ? null : accounts.find((a) => a.id === s.correctionAccountId)?.name ?? null;
    return (
        <div className="@container/sheet flex flex-col gap-4">
            <div className={FIGURES}>
                <FigureCard
                    label="The ledger said"
                    figure={<Money amount={s.ledgerTotal} size="lg" tone="ink" unit={false} />}
                    sub={bookedEntriesWords(s.entryCount)}
                />
                <FigureCard
                    tone="accent"
                    label="The alt actually held"
                    figure={(
                        <>
                            <Money amount={s.typedTotal} size="lg" tone="ink" unit={false} />
                            <SignedLine verb="Typed by" name={<Who id={s.filedBy} />} when={fmt.date(s.filedAt)} className="mt-2.5 text-[12.5px]" data-testid="statement-typed-by" />
                        </>
                    )}
                />
                <UnexplainedCard difference={s.difference} ledger={s.ledgerTotal} />
            </div>
            {s.difference !== 0 && (
                <div className={BOX}>
                    <MonoLabel as="h3" size="xs" tone="accent" weight="semibold" className="tracking-[0.14em]">Why</MonoLabel>
                    <p className="mt-1.5 text-[13px] leading-[1.5] text-ink" data-testid="statement-reason-read">{s.reason ? STATEMENT_REASON_WORDS[s.reason] : 'Not recorded'}</p>
                    <div className="mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-1">
                        {landed && <span className="text-[12.5px] text-mute">{`Landed on ${landed}`}</span>}
                        {s.correctionEntryId && (
                            <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => onOpenEntry(s.correctionEntryId as string)} trailing={<i className="fa-solid fa-arrow-right text-[9px]" aria-hidden="true" />}>
                                Open the correction
                            </ActionButton>
                        )}
                    </div>
                </div>
            )}
            {s.closedAt !== null && (
                <div className={BOX} data-testid="statement-closed">
                    <SignedLine verb="Closed by" name={<Who id={s.closedBy} />} when={fmt.date(s.closedAt)} />
                    {s.closeNote && <p className="mt-1.5 whitespace-pre-line text-[12.5px] leading-[1.55] text-ink-2">{s.closeNote}</p>}
                </div>
            )}
        </div>
    );
}

function ReviewSheet({ statementId, canClose, accounts, refreshKey, onClose, onClosed, onOpenEntry }: {
    statementId: string;
    canClose: boolean;
    accounts: readonly TreasuryAccount[];
    /** The checks revision: a filing, a close or a repair elsewhere reads the row again. */
    refreshKey: unknown;
    onClose: () => void;
    onClosed: () => void;
    onOpenEntry: (id: string) => void;
}) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const statement = useFinanceRead(financeQuery('finance_statement_detail', { id: statementId }), landStatement, refreshKey);
    const [note, setNote] = useState('');
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [noAnswer, setNoAnswer] = useState(false);
    const s = statement.read.status === 'ok' ? statement.read.data : null;
    const closable = canClose && s !== null && s.difference !== 0 && s.closedAt === null;
    // The answer was lost and the re-read shows the review closed.
    const closedAfterAll = noAnswer && s !== null && s.closedAt !== null;
    const finish = closedAfterAll ? onClosed : onClose;
    const trimmed = note.trim();
    const tooLong = trimmed.length > STATEMENT_CLOSE_NOTE_MAX;
    const noteProblem = tooLong ? `Keep the note to ${STATEMENT_CLOSE_NOTE_MAX} characters.` : tried && !trimmed ? 'Say what was found.' : undefined;

    const submit = async () => {
        if (busy || !closable) return;
        setTried(true);
        if (!trimmed || tooLong) return;
        setBusy(true);
        setRefusal(null);
        setNoAnswer(false);
        try {
            await rpcAction('finance:close_statement', { statementId, note: trimmed });
            addToast('Review closed', null, '', { variant: 'success' });
            onClosed();
        } catch (e) {
            const refused = refusedInWords(e);
            if (refused) setRefusal(words(e));
            await statement.retry();
            if (!refused) setNoAnswer(true);
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={finish}
            size="wide"
            eyebrow={s?.gameHandle ?? 'Treasury'}
            title={s ? (s.difference === 0 ? 'Statement · agreed' : `Statement · corrected ${formatSignedAuec(s.difference) ?? ''}`) : 'Statement'}
            dirty={!closedAfterAll && trimmed.length > 0}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            data-testid="statement-review"
            footer={(
                <>
                    <ActionButton variant="ghost" size="sm" onClick={finish} disabled={busy}>{closable ? 'Cancel' : 'Done'}</ActionButton>
                    {closable && <ActionButton type="submit" size="sm" loading={busy}>Close the review</ActionButton>}
                </>
            )}
        >
            {statement.read.status === 'loading' ? (
                <BlockSkeleton rows={3} label="Loading the statement" />
            ) : !s ? (
                <Unavailable what="this statement" onRetry={statement.retry} />
            ) : (
                <div className="flex flex-col gap-4">
                    {refusal && <Banner tone="risk" variant="boxed" title={s.closedAt === null ? 'Not closed' : 'Already closed'}>{refusal}</Banner>}
                    {noAnswer && (s.closedAt === null ? (
                        <Banner tone="warn" variant="boxed" title="Couldn't tell if it closed" data-testid="statement-close-no-answer">
                            The answer never came. Press Close the review again if it still reads open.
                        </Banner>
                    ) : (
                        <Banner tone="ok" variant="boxed" title="Review closed" data-testid="statement-closed-after-all">
                            The answer never reached this page, but the review is closed.
                        </Banner>
                    ))}
                    <ReviewBody s={s} accounts={accounts} onOpenEntry={onOpenEntry} />
                    {closable && (
                        <Field label="What was found" hint={trimmed.length > 0 ? `${trimmed.length} / ${STATEMENT_CLOSE_NOTE_MAX}` : undefined} error={noteProblem}>
                            <TextArea rows={2} value={note} onChange={(e) => { setNote(e.target.value); setRefusal(null); }} data-testid="statement-close-note" />
                        </Field>
                    )}
                </div>
            )}
        </Modal>
    );
}

export type StatementSheetProps =
    | ({ mode: 'file' } & React.ComponentProps<typeof FileSheet>)
    | ({ mode: 'review' } & React.ComponentProps<typeof ReviewSheet>);

export default function StatementSheet(props: StatementSheetProps) {
    if (props.mode === 'file') {
        const { mode: _file, ...rest } = props;
        return <FileSheet {...rest} />;
    }
    const { mode: _review, ...rest } = props;
    return <ReviewSheet {...rest} />;
}
