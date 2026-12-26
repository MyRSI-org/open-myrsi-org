import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActionButton, Banner, ChoiceCard, CopyValue, Field, Modal, MonoLabel, Select, TextInput } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import type { DepositTarget, FinanceMy } from '../../../../types';
import { LEDGER_CATEGORIES_IN, LEDGER_CATEGORY_WORDS, LEDGER_COUNTERPARTY_TEXT_MAX } from '../../../../lib/ledger';
import { OWN_REFERENCE_MAX, depositReference, ownReferenceProblem } from '../../../../lib/depositReference';
import { formatAuec, parseAuecInput } from '../../../../lib/money';
import { financeQuery, useFinanceRead } from '../useFinanceRead';
import { landMy } from '../shell/land';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import BehalfPick from './BehalfPick';
import { BEHALF_ME, behalfIdOf, behalfProblem, type Behalf } from './behalf';

/**
 * 1c — Record a deposit: the member records a transfer they ALREADY made in game; nothing here moves money. Four
 * numbered steps: how much, where it went and under which reference, what it is for and, optionally, which account and
 * on whose behalf. The refusals speak in the dialog (1c states): a pending deposit with the same reference, a
 * reference already used, a reference typed in the generated form.
 *
 * The reference is minted here from the same pure function the server mints with (lib/depositReference.ts), with the
 * sequence the server handed over (`referenceSeq`), so the one the member pastes is the one stored. When the org's
 * slug could not be read the member types their own (never a guessed reference).
 */
const NOTE_MAX = LEDGER_COUNTERPARTY_TEXT_MAX;
const titleCase = (w: string) => w.charAt(0) + w.slice(1).toLowerCase();

function Step({ n, title, chip, optional, children }: { n: number; title: string; chip?: React.ReactNode; optional?: boolean; children: React.ReactNode }) {
    return (
        <section className="grid grid-cols-[26px_minmax(0,1fr)] gap-x-3.5">
            <span aria-hidden="true" className={cx('mt-px inline-flex size-[26px] items-center justify-center rounded-full font-mono text-[12px] font-bold', optional ? 'border border-line-strong text-mute' : 'bg-accent text-on-accent')}>{n}</span>
            <div className="min-w-0">
                <h3 className="flex flex-wrap items-center gap-2 text-[14px] font-semibold text-ink">
                    {title}
                    {optional && <MonoLabel size="xs" tone="dim">Optional</MonoLabel>}
                    {chip}
                </h3>
                <div className="mt-2.5">{children}</div>
            </div>
        </section>
    );
}

/** `reference`: the reference was the problem (a pending duplicate, or used before); it is drawn with the reference. */
type Refusal = { tone: 'warn' | 'risk'; title: string; body: string; reference: boolean };

export default function RecordDepositDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
    const discardQuestion = useDiscardQuestion();
    const { currentUser } = useAuth();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const my = useFinanceRead<FinanceMy>(financeQuery('finance_my'), landMy);
    const data = my.read.status === 'ok' ? my.read.data : null;
    const targets: DepositTarget[] | null = data?.depositTargets?.state === 'ok' ? data.depositTargets.data : null;

    const [amountText, setAmountText] = useState('');
    const [accountId, setAccountId] = useState<number | null>(null);
    const [own, setOwn] = useState(false);
    const [ownRef, setOwnRef] = useState('');
    const [purpose, setPurpose] = useState<string | null>(null);
    const [note, setNote] = useState('');
    const [behalf, setBehalf] = useState<Behalf>(BEHALF_ME);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<Refusal | null>(null);
    const [tried, setTried] = useState(false);
    const refusalRef = useRef<HTMLDivElement | null>(null);
    // A refusal lands at the top of the steps: bring it into view (the member pressed Record it at the foot).
    useEffect(() => {
        if (refusal && refusalRef.current && typeof refusalRef.current.scrollIntoView === 'function') refusalRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, [refusal]);

    const amount = parseAuecInput(amountText);
    const target = targets ? (targets.find((t) => t.id === accountId) ?? targets[0] ?? null) : null;
    const slug = data?.referenceSlug ?? null;
    const selfId = currentUser?.id ?? null;
    const generated = useMemo(() => {
        if (!slug || !target || !selfId || !amount || amount <= 0) return null;
        try {
            return depositReference(slug, selfId, target.id, amount, target.referenceSeq);
        } catch {
            return null;
        }
    }, [slug, target, selfId, amount]);
    const useOwn = own || !slug;
    const ownProblem = useOwn ? ownReferenceProblem(ownRef) : null;
    const confirmers = data?.confirmers.state === 'ok' ? data.confirmers.data : null;
    const amountProblem = !amount || amount <= 0 ? 'Enter the amount you sent, in whole aUEC.' : null;
    const whoProblem = behalfProblem(behalf);
    const noteProblem = note.trim().length > NOTE_MAX ? `Keep it to ${NOTE_MAX} characters.` : null;

    const submit = async () => {
        setTried(true);
        if (busy || !target || amountProblem || noteProblem || whoProblem || (useOwn && ownProblem) || (!useOwn && !generated)) return;
        setBusy(true);
        setRefusal(null);
        try {
            await rpcAction('finance:submit_deposit', {
                accountId: target.id,
                amount,
                reference: useOwn ? 'own' : 'generated',
                referenceSeq: useOwn ? undefined : target.referenceSeq,
                memo: useOwn ? ownRef.trim() : undefined,
                notes: note.trim() || undefined,
                category: purpose ?? undefined,
                counterpartyUserId: behalfIdOf(behalf),
            });
            addToast('Recorded', null, '', { variant: 'success', description: `An officer will match it against ${target.gameHandle ?? target.name}.` });
            onDone();
        } catch (err) {
            const code = (err as { code?: string })?.code;
            const message = err instanceof Error ? err.message.replace(/\s*\(ref: [^)]*\)$/, '') : 'The deposit was not recorded.';
            if (code === 'DEPOSIT_PENDING') setRefusal({ tone: 'warn', title: 'Already submitted', body: message, reference: true });
            else if (code === 'REFERENCE_USED') setRefusal({ tone: 'warn', title: 'That reference was used before', body: message, reference: true });
            else setRefusal({ tone: 'risk', title: 'Not recorded', body: message, reference: false });
        } finally {
            setBusy(false);
        }
    };

    const footer = (
        <div className="flex w-full flex-wrap items-center gap-3">
            {confirmers !== null && confirmers > 0 && (
                <p className="mr-auto text-[12px] text-mute">{confirmers === 1 ? 'One person can confirm this.' : `${confirmers} people can confirm this.`}</p>
            )}
            <ActionButton variant="ghost" size="sm" onClick={onClose} className="ml-auto">Cancel</ActionButton>
            {targets && targets.length > 0 && <ActionButton variant="primary" size="sm" type="submit" loading={busy}>Record it</ActionButton>}
        </div>
    );

    return (
        <Modal
            open
            onClose={onClose}
            size="wide"
            title="Record a deposit"
            dirty={amountText.length > 0 || note.length > 0 || ownRef.length > 0 || accountId !== null || own || purpose !== null || behalf.other}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            footer={footer}
            data-testid="record-deposit"
        >
            {my.read.status === 'loading' && <BlockSkeleton rows={5} label="Loading the accounts" />}
            {my.read.status === 'error' && <Unavailable what="the accounts" onRetry={my.retry} />}
            {data && (!targets ? (
                data.depositTargets === null
                    ? <p className="text-[13px] text-ink-2">You can't record deposits.</p>
                    : <Unavailable what="the accounts" onRetry={my.retry} />
            ) : targets.length === 0 || !target ? (
                <p className="text-[13px] text-ink-2">There is no open account to record a deposit into.</p>
            ) : (
                <div className="flex flex-col gap-6">
                    {/* A refusal takes the banner's place: one box at the top, and a reference refusal sits with step 2. */}
                    {!refusal && (
                        <Banner
                            tone="info"
                            variant="boxed"
                            icon={<i className="fa-solid fa-circle-info text-accent" aria-hidden="true" />}
                            title={<>You are recording a transfer you have <strong className="font-bold">already made</strong> in game.</>}
                        >
                            Nothing here moves money. An officer checks the org account and confirms it.
                        </Banner>
                    )}

                    {refusal && !refusal.reference && (
                        <div ref={refusalRef}><Banner tone={refusal.tone} variant="boxed" title={refusal.title} role="alert" data-testid="deposit-refusal">
                            {refusal.body}
                        </Banner></div>
                    )}

                    <Step n={1} title="How much did you send?">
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
                                    setRefusal(null);
                                }}
                                placeholder="0"
                                aria-invalid={tried && !!amountProblem}
                                className="min-w-0 flex-1 bg-transparent font-mono text-[22px] font-bold tabular-nums text-ink outline-hidden placeholder:text-mute"
                                data-testid="deposit-amount"
                            />
                            <span className="font-sans text-[12px] text-faint">aUEC</span>
                            <span className="hidden sm:inline ml-auto font-mono text-[10px] uppercase tracking-[0.12em] text-faint">Whole numbers only</span>
                        </label>
                        {tried && amountProblem && <p className="mt-1.5 text-[12px] text-risk" role="alert">{amountProblem}</p>}
                    </Step>

                    <Step
                        n={2}
                        title={useOwn ? 'Send it to this account, with your reference' : 'Send it to this account, with this reference'}
                        chip={!useOwn ? <span className="rounded-full border border-info/45 px-2 py-0.5 font-mono text-[9.5px] font-semibold uppercase tracking-[0.12em] text-info">Generated</span> : undefined}
                    >
                        <div className="overflow-hidden rounded-[10px] border border-accent-line divide-y divide-accent-line">
                            {target.gameHandle
                                ? <CopyValue label="To" value={target.gameHandle} />
                                : <div className="flex min-h-[52px] items-center gap-4 bg-well px-4 py-2.5"><span className="w-[84px] flex-none font-mono text-[10.5px] uppercase tracking-[0.14em] text-faint">To</span><span className="text-[13px] text-ink-2">{`${target.name}. No alt is named yet: ask a treasurer which alt to send to.`}</span></div>}
                            {!useOwn && (generated
                                ? <CopyValue label="Reference" value={generated} tone="accent" data-testid="deposit-reference" />
                                : <div className="flex min-h-[52px] items-center gap-4 bg-accent-soft px-4 py-2.5"><span className="w-[84px] flex-none font-mono text-[10.5px] uppercase tracking-[0.14em] text-faint">Reference</span><span className="text-[13px] text-mute">Enter the amount to see it.</span></div>)}
                        </div>
                        {useOwn ? (
                            <Field label="Your reference" className="mt-3" hint="The note you put on the transfer in game." error={tried && ownProblem ? ownProblem : undefined}>
                                <TextInput value={ownRef} maxLength={OWN_REFERENCE_MAX + 20} onChange={(e) => { setOwnRef(e.target.value); setRefusal(null); }} className="font-mono" data-testid="deposit-own-reference" />
                            </Field>
                        ) : (
                            <p className="mt-2.5 text-[12px] leading-[1.5] text-mute">Paste it into the transfer note in game.</p>
                        )}
                        {refusal?.reference && (
                            <div ref={refusalRef} role="alert" data-testid="deposit-refusal" className="animate-rise mt-3 rounded-[10px] border border-warn/40 bg-warn/[0.07] px-4 py-3.5">
                                <p className="flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-warn">
                                    <i className="fa-solid fa-clone text-[11px]" aria-hidden="true" />
                                    {refusal.title}
                                </p>
                                <p className="mt-1.5 text-[13px] leading-[1.5] text-ink">{refusal.body}</p>
                                {slug && !own && (
                                    <ActionButton variant="ghost" size="sm" className="mt-3 max-md:min-h-11" onClick={() => { setOwn(true); setRefusal(null); }} data-testid="deposit-use-own">
                                        Use my own reference
                                    </ActionButton>
                                )}
                            </div>
                        )}
                        {slug && !refusal?.reference && (
                            <ActionButton variant="link" size="sm" onClick={() => { setOwn((o) => !o); setRefusal(null); }} className="mt-1.5 max-md:min-h-11">
                                {own ? 'Use the generated reference' : 'I used my own reference'}
                            </ActionButton>
                        )}
                    </Step>

                    <Step n={3} title="What is it for?">
                        <ChoiceCard
                            name="deposit-purpose"
                            legend="What is it for?"
                            hideLegend
                            variant="chip"
                            value={purpose}
                            onChange={setPurpose}
                            options={LEDGER_CATEGORIES_IN.map((c) => ({ value: c, title: titleCase(LEDGER_CATEGORY_WORDS[c]) }))}
                        />
                        {purpose === 'op_earnings' && (
                            <p className="mt-2.5 text-[12px] leading-[1.5] text-mute" data-testid="op-earnings-note">Only for a run outside MyRSI.</p>
                        )}
                        <Field label="A note" className="mt-3" error={noteProblem ?? undefined} hint={`${note.trim().length} / ${NOTE_MAX}`}>
                            <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="Salvage run, Tuesday" />
                        </Field>
                    </Step>

                    <Step n={4} title="Which account, and on whose behalf" optional>
                        <div className="flex flex-col gap-3">
                            <Field label="Account">
                                <Select value={String(target.id)} onChange={(e) => { setAccountId(Number(e.target.value)); setRefusal(null); }}>
                                    {targets.map((t) => <option key={t.id} value={t.id}>{t.gameHandle ? `${t.name} · ${t.gameHandle}` : t.name}</option>)}
                                </Select>
                            </Field>
                            <BehalfPick selfId={selfId} selfName={currentUser?.name ?? 'you'} value={behalf} onChange={setBehalf} name="deposit" error={tried ? whoProblem : null} />
                        </div>
                    </Step>
                </div>
            ))}
        </Modal>
    );
}
