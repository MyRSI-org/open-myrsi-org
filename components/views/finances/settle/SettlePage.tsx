import React, { useEffect, useRef, useState } from 'react';
import type { OperationPayoutMode, TreasuryAccount } from '../../../../types';
import { useData } from '../../../../contexts/DataContext';
import {
    ActionButton, Banner, CommitBar, MemberChip, MonoLabel, Money, PageBar, StatStrip, StatusChip,
} from '../../../shared/ui';
import ChoiceCard from '../../../shared/ui/surface/ChoiceCard';
import { cx } from '../../../shared/ui/surface/cx';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { BlockSkeleton } from '../shell/states';
import { SETTLEMENT_BLOCKER_WORDS, type SettlementPayoutLine, type SettlementPreview } from '../../../../lib/settlementPlan';
import { LEDGER_CATEGORY_WORDS, LEDGER_UNSORTED_WORD } from '../../../../lib/ledger';
import { compactAuec, formatAuec, wholePercents } from '../../../../lib/money';
import { hullPercentWords, weightWords } from '../../../../lib/operations/splitBasis';

/**
 * The op's Settle page; a page under the operation with its own address, opened from the debrief's Settle and the desk's
 * Ready to settle band. Drawn only for a `finance:manage` holder with Finances on while the op waits to be settled
 * (SettleRoute holds the debrief's own rule; the server gates both reads and the write).
 *
 * It leads with what settling pays out and each payee's share; the take and the costs follow as an equation, then the
 * batch it writes (each cost category its own entry, at its exact amount). The write is `finance:settle_operation` at
 * the previewed `planVersion`; ONE batch, a confirmed take deposit, confirmed cost withdrawals by category, one PENDING
 * payout per payee, no org-cut row. Nobody is paid until the desk marks each payout paid. The split is shown, never
 * chosen here (the op's staff set it on the debrief). A plan that moved since it was shown is refused (409
 * STALE_PREVIEW) and read again. A blocked plan leads with why, in the risk box, its figures drawn quiet, and offers no
 * Settle.
 *
 * Laid out on the sheet's own width: Pay from is a rail beside the figures from 56rem; under it Pay from follows the
 * focal figure, so the step that unlocks Settle is never below the payee list on a phone.
 */
const REREAD_ON: ReadonlySet<string> = new Set(['STALE_PREVIEW', 'ALREADY_SETTLED', 'SETTLE_BLOCKED']);

/** The split's word (the op's own setting, lib/operations/payouts.ts): shown, never chosen here. */
const SPLIT_WORD: Readonly<Record<OperationPayoutMode, string>> = { equal: 'Even split', weighted: 'By time on task', role: 'By role weight', custom: 'Custom shares' };

/** Below the page's 56rem the body's sections and Pay from are one column: Pay from right after the focal figure. */
const AFTER_PAY_FROM = '@max-4xl/sheet:order-2';

interface Landed<T> { key: string; value: T | null; error: string | null }

const refusal = (e: unknown, fallback = 'Try again.'): string => {
    const raw = e instanceof Error ? e.message : '';
    return raw.replace(/\s*\(ref: [^)]*\)\s*$/, '').trim() || fallback;
};

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

function payeeNotes(p: SettlementPayoutLine): string[] {
    return [
        ...(p.payee === 'departed' ? ['Has left · still owed'] : []),
        ...(p.declinedRsvp ? ['Declined the RSVP'] : []),
        // The server's word, given only when its seat log vouches (lib/settlementPlan.ts): a payee all the same.
        ...(p.noSeat === true ? ['No seat'] : []),
        ...(p.tickedBefore ? ['Marked paid before'] : []),
    ];
}

/**
 * 041: what a payee's line was split on, as the debrief's rows say it: By role weight's role and weight ("Pilot · ×1.5",
 * "No seat · ×1"; a seat with no role "No role") and the hull allowance inside the amount ("Hull +10% · 18,400").
 */
function splitLineWords(p: SettlementPayoutLine, pool: number): string | null {
    const parts: string[] = [];
    if (typeof p.tenths === 'number') parts.push(`${p.role ?? (p.noSeat === true ? 'No seat' : 'No role')} · ${weightWords(p.tenths)}`);
    const hull = hullPercentWords(p.allowance ?? 0, pool);
    if (hull) parts.push(`Hull ${hull} · ${formatAuec(p.allowance ?? 0) ?? ''}`);
    return parts.length > 0 ? parts.join(' · ') : null;
}

const categoryWord = (c: SettlementPreview['costs'][number]['category']) => (c ? LEDGER_CATEGORY_WORDS[c] : LEDGER_UNSORTED_WORD);

export interface SettlePageProps {
    operationId: string;
    operationName: string;
    /** A classified operation (lib/operations/classified.ts): its name is drawn out of a report's picture. */
    classified?: boolean;
    /** The op's split (its own setting: shown, never chosen here). */
    splitMode?: OperationPayoutMode | null;
    /** The first crumb: the Operations board. */
    onOperations: () => void;
    /** The second crumb: the operation, on its debrief. */
    onOperation: () => void;
    onSettled: () => void;
}

export default function SettlePage({ operationId, operationName, classified, splitMode, onOperations, onOperation, onSettled }: SettlePageProps) {
    const { rpcAction } = useData();
    // The reads key on what they read, never on the RPC function's identity (a provider that hands a new one per render
    // would read for ever).
    const rpcRef = useRef(rpcAction);
    useEffect(() => { rpcRef.current = rpcAction; });
    const [accountId, setAccountId] = useState<number | null>(null);
    const [nonce, setNonce] = useState(0);
    const [accountsNonce, setAccountsNonce] = useState(0);
    const [accounts, setAccounts] = useState<Landed<TreasuryAccount[]> | null>(null);
    const [preview, setPreview] = useState<Landed<SettlementPreview> | null>(null);
    const [settling, setSettling] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const accountsKey = `${operationId}|${accountsNonce}`;
    const previewKey = `${operationId}|${accountId ?? ''}|${nonce}`;

    useEffect(() => {
        let live = true;
        rpcRef.current('finance:list_accounts', {}).then(
            (list: unknown) => {
                if (!live) return;
                const active = (Array.isArray(list) ? list as TreasuryAccount[] : []).filter((a) => a.isActive);
                setAccounts({ key: accountsKey, value: active, error: null });
                setAccountId((prev) => prev ?? (active.length === 1 ? active[0].id : null));
            },
            (e: unknown) => { if (live) setAccounts({ key: accountsKey, value: null, error: refusal(e) }); },
        );
        return () => { live = false; };
    }, [accountsKey]);

    useEffect(() => {
        let live = true;
        rpcRef.current('finance:preview_settlement', { operationId, ...(accountId !== null ? { accountId } : {}) }).then(
            (p: unknown) => { if (live) setPreview({ key: previewKey, value: p as SettlementPreview, error: null }); },
            (e: unknown) => { if (live) setPreview({ key: previewKey, value: null, error: refusal(e) }); },
        );
        return () => { live = false; };
    }, [operationId, accountId, previewKey]);

    const accountsLoading = accounts?.key !== accountsKey;
    const previewLoading = preview?.key !== previewKey;
    // While a re-read is in flight the last figures stay on screen (no flash); Settle waits for the new ones.
    const shown = preview?.value ?? null;
    const blockers = shown?.blockers ?? [];
    const blocked = blockers.length > 0;
    const ready = !!shown && !blocked && accountId !== null && !previewLoading;
    const activeAccounts = accounts?.value ?? [];
    // "Choose" is said only once there is something to choose from.
    const canChoose = !accountsLoading && !accounts?.error && activeAccounts.length > 0;

    const submit = async () => {
        if (!ready || !shown || settling || accountId === null) return;
        setSettling(true);
        setError(null);
        try {
            await rpcAction('finance:settle_operation', { operationId, accountId, planVersion: shown.planVersion });
            onSettled();
        } catch (e) {
            setError(refusal(e));
            const code = (e as { code?: unknown })?.code;
            if (typeof code === 'string' && REREAD_ON.has(code)) setNonce((n) => n + 1);
            if (code === 'ACCOUNT_INACTIVE') {
                // Archived since the list was read: read the accounts again; the choice starts over.
                setAccountId(null);
                setAccountsNonce((n) => n + 1);
            }
        } finally {
            setSettling(false);
        }
    };

    // An unread basis lists nobody (lib/settlementPlan.ts), so the header names no count it cannot vouch for.
    const participants = shown && !blockers.includes('basis_unread') ? shown.payouts.length + shown.unpaid.length : null;
    const told = shown ? shown.payouts.filter((p) => p.payee === 'member').length : 0;
    const settleLabel = shown ? `Settle · write ${plural(shown.entryCount, 'entry', 'entries')}` : 'Settle';
    const consequence = !shown ? undefined : participants !== null ? `Debrief closed · ${plural(participants, 'participant', 'participants')}` : 'Debrief closed';
    const rail = 'min-w-0 bg-chrome/40 px-5 @4xl/sheet:col-start-2 @4xl/sheet:border-l @4xl/sheet:border-line-2';

    return (
        <div className="flex h-full min-h-0 flex-col bg-ground" data-testid="settle-page" data-capture-view={classified ? 'classified' : undefined}>
            <PageBar
                icon="fa-crosshairs"
                data-testid="settle-crumbs"
                crumbs={[
                    { label: 'Operations', onClick: onOperations, hideNarrow: true },
                    { label: operationName, onClick: onOperation, classified },
                    { label: 'Settle' },
                ]}
                meta={consequence}
            />
            <form
                noValidate
                aria-label="Settle"
                className="min-h-0 flex-1 overflow-y-auto"
                onSubmit={(e) => { e.preventDefault(); void submit(); }}
            >
                <div className="@container/sheet mx-auto w-full max-w-[1140px] md:my-6 md:overflow-hidden md:rounded-[14px] md:border md:border-line-2 md:bg-panel">
                    <div className="grid grid-cols-1 @4xl/sheet:grid-cols-[minmax(0,1fr)_300px] @4xl/sheet:grid-rows-[auto_1fr]">
                        <div className="min-w-0 @max-4xl/sheet:contents @4xl/sheet:row-span-2">
                            {preview?.error && !shown ? (
                                <div className="px-5 py-6"><Banner tone="risk" variant="boxed" title="Couldn't read the figures">{preview.error}</Banner></div>
                            ) : !shown ? (
                                <BlockSkeleton rows={5} label="Working out the figures" delay={SKELETON_DELAY_MS} className="px-5 py-8" />
                            ) : (
                                <SheetBody preview={shown} loading={previewLoading} blockers={blockers} splitMode={splitMode ?? null} />
                            )}
                        </div>
                        <section aria-labelledby="settle-pay-from" className={cx(rail, 'border-y border-line-2 py-5 @max-4xl/sheet:order-1 @4xl/sheet:row-start-1 @4xl/sheet:border-t-0')}>
                            {accountsLoading ? (
                                <>
                                    <MonoLabel as="h3" id="settle-pay-from" size="xs" weight="semibold" tone="accent" className="mb-2.5 tracking-[0.16em]">Pay from</MonoLabel>
                                    <BlockSkeleton rows={2} label="Reading the accounts" delay={SKELETON_DELAY_MS} />
                                </>
                            ) : accounts?.error ? (
                                <>
                                    <MonoLabel as="h3" id="settle-pay-from" size="xs" weight="semibold" tone="accent" className="mb-2.5 tracking-[0.16em]">Pay from</MonoLabel>
                                    <Banner tone="risk" variant="boxed" title="Couldn't read the accounts">{accounts.error}</Banner>
                                </>
                            ) : activeAccounts.length === 0 ? (
                                <>
                                    <MonoLabel as="h3" id="settle-pay-from" size="xs" weight="semibold" tone="accent" className="mb-2.5 tracking-[0.16em]">Pay from</MonoLabel>
                                    <Banner tone="warn" variant="boxed" title="No account to settle into">Add an active account under Finances first.</Banner>
                                </>
                            ) : (
                                <>
                                    <span id="settle-pay-from" className="sr-only">Pay from</span>
                                    <ChoiceCard
                                        name="settle-account"
                                        legend="Pay from"
                                        legendStyle="label"
                                        columns={1}
                                        options={activeAccounts.map((a) => ({
                                            value: String(a.id),
                                            title: a.name,
                                            sentence: typeof a.balanceCached === 'number' ? <span className="font-mono tabular-nums">{formatAuec(a.balanceCached)} held</span> : undefined,
                                        }))}
                                        value={accountId === null ? null : String(accountId)}
                                        onChange={(v) => { setAccountId(Number(v)); setError(null); }}
                                    />
                                </>
                            )}
                            {shown?.account && (
                                <p className="mt-2.5 text-[12.5px] leading-[1.5] text-mute" data-testid="settle-account">
                                    {shown.account.name} holds <span className="font-mono text-ink tabular-nums">{formatAuec(shown.account.heldBefore)}</span> now and{' '}
                                    <span className="font-mono text-ink tabular-nums">{formatAuec(shown.account.heldAfter)}</span> once settled.
                                </p>
                            )}
                            {shown?.account && shown.account.heldAfter < 0 && shown.account.heldAfter < shown.account.heldBefore && (
                                <Banner tone="warn" variant="boxed" className="mt-2.5" title={shown.account.heldBefore < 0 ? 'Settling takes this account further below zero' : 'Settling takes this account below zero'} data-testid="settle-below-zero">
                                    {[
                                        shown.costTotal > 0 && "The operation's costs are booked as already paid.",
                                        shown.payoutTotal > 0 && 'The payouts wait until the account holds enough to cover them.',
                                    ].filter(Boolean).join(' ')}
                                </Banner>
                            )}
                            {error && (
                                <p role="alert" className="mt-3 flex items-start gap-1.5 text-[12.5px] text-risk">
                                    <i className="fa-solid fa-circle-exclamation mt-[3px] text-[11px]" aria-hidden="true" />{error}
                                </p>
                            )}
                        </section>
                        <div className={cx(rail, AFTER_PAY_FROM, 'flex flex-col gap-3 py-5 @4xl/sheet:row-start-2')}>
                            <p className="text-[12.5px] leading-[1.5] text-mute">Settlement runs <span className="font-semibold text-ink">once</span>.</p>
                            {!blocked && shown && accountId === null && canChoose && <p className="text-[12.5px] text-mute" data-testid="settle-choose">Choose the account to pay from.</p>}
                            {!blocked && shown && accountId !== null && (
                                <ActionButton type="submit" loading={settling} disabled={!ready} className="w-full justify-center max-md:min-h-11" icon={<i className="fa-solid fa-scale-balanced" />}>
                                    {settleLabel}
                                </ActionButton>
                            )}
                            {shown && !blocked && told > 0 && (
                                <p className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-faint" data-testid="settle-told">
                                    {plural(told, 'member is', 'members are')} told their share
                                </p>
                            )}
                        </div>
                    </div>
                </div>
            </form>
        </div>
    );
}

function SheetBody({ preview, loading, blockers, splitMode }: {
    preview: SettlementPreview;
    loading: boolean;
    blockers: SettlementPreview['blockers'];
    splitMode: OperationPayoutMode | null;
}) {
    const p = preview;
    const blocked = blockers.length > 0;
    // 041: while the basis could not be read the plan carries no payout lines (lib/settlementPlan.ts), so what it pays,
    // who it pays and what the org keeps say Unavailable, never 0 or "pays nobody".
    const unread = blockers.includes('basis_unread');
    // The org's share is drawn only when it is one (an even split's rounding remainder is not a share).
    const keeps = !unread && p.pool > 0 && p.orgKeeps >= p.pool * 0.01;
    const keepShare = keeps ? wholePercents([Math.max(0, p.orgKeeps), Math.max(0, p.payoutTotal)])[0] : null;
    const costLine = p.costs.map((c) => `${categoryWord(c.category)} ${compactAuec(c.amount) ?? ''}`).join(' · ');
    const costCount = p.costs.length;
    // An unread plan lists no payout, so neither its payouts nor the batch has a count to name: the split word alone under
    // To pay, and Unavailable for the batch.
    const splitWord = splitMode ? SPLIT_WORD[splitMode] : null;
    const toPayLine = unread ? splitWord : `${plural(p.payouts.length, 'payout', 'payouts')}${splitWord ? ` · ${splitWord}` : ''}`;
    return (
        <div className={cx('contents', loading && '[&>*]:opacity-60')}>
            {blocked && (
                <div className="px-5 pt-5">
                    <Banner tone="risk" variant="boxed" title={blockers[0] === 'settled' ? 'Already settled' : "This can't be settled yet"} data-testid="settle-blocked">
                        {SETTLEMENT_BLOCKER_WORDS[blockers[0]]}
                    </Banner>
                </div>
            )}

            {/* The focal figure: what settling pays out, and what the org keeps. A blocked plan's figures are quiet. */}
            <section aria-label="To pay" className={cx('animate-rise grid grid-cols-1 gap-5 px-5 py-6', keeps && '@2xl/sheet:grid-cols-[minmax(0,1fr)_minmax(0,280px)] @2xl/sheet:items-end')} data-testid="settle-focal">
                <div className="min-w-0">
                    <MonoLabel as="div" size="xs" weight="bold" tone={blocked ? 'mute' : 'ink'} className="tracking-[0.14em]">To pay</MonoLabel>
                    {unread
                        ? <p className="mt-2 font-mono text-[15px] font-semibold uppercase tracking-[0.08em] text-mute" data-testid="settle-to-pay">Unavailable</p>
                        : <Money amount={p.payoutTotal} size="hero" tone={blocked ? 'mute' : 'accent'} className="mt-2" data-testid="settle-to-pay" />}
                    {toPayLine && <p className="mt-2 font-mono text-[11px] uppercase tracking-[0.1em] text-faint">{toPayLine}</p>}
                </div>
                {keeps && (
                    <div className="min-w-0">
                        <div className="flex items-baseline justify-between gap-3">
                            <MonoLabel size="xs" weight="semibold" tone="mute" className="tracking-[0.14em]">The org keeps</MonoLabel>
                            <span className="flex items-baseline gap-2">
                                {keepShare !== null && <span className={cx('font-mono text-[15px] font-bold tabular-nums', blocked ? 'text-mute' : 'text-accent')}>{keepShare}%</span>}
                                <Money amount={p.orgKeeps} size="row" tone={blocked ? 'mute' : 'ink'} data-testid="settle-keeps" />
                            </span>
                        </div>
                        {!blocked && <CommitBar free={Math.max(0, p.orgKeeps)} promised={p.payoutTotal} legend={false} className="mt-2.5" />}
                    </div>
                )}
            </section>

            {/* EARNED − COSTS = NET POOL, as drawn. */}
            <section aria-label="The pool" className={cx('px-5 py-5', AFTER_PAY_FROM)} data-testid="settle-figures">
                {/* A phone reads the equation as three lines; the strip from 36rem, as drawn. */}
                <dl className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-2.5 @xl/sheet:hidden">
                    <dt className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-mute">Earned</dt>
                    <dd className="text-right"><Money amount={p.earned} size="row" sign="signed" tone={blocked ? 'mute' : 'auto'} /></dd>
                    <dt className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-mute">Costs{costCount > 0 && <span className="mt-0.5 block normal-case tracking-normal text-faint">{costLine}</span>}</dt>
                    <dd className="text-right"><Money amount={-p.costTotal} size="row" sign={p.costTotal > 0 ? "signed" : "none"} tone={blocked ? 'mute' : p.costTotal > 0 ? "risk" : "ink"} /></dd>
                    <dt className="border-t border-line-2 pt-2.5 font-mono text-[10.5px] font-bold uppercase tracking-[0.12em] text-ink">Net pool</dt>
                    <dd className="border-t border-line-2 pt-2.5 text-right"><Money amount={p.pool} size="row" tone={blocked ? 'mute' : p.pool < 0 ? "risk" : "ink"} /></dd>
                </dl>
                <div className="hidden @xl/sheet:block">
                    <StatStrip
                        cells={[
                            { key: 'earned', label: 'Earned', value: <Money amount={p.earned} size="lg" sign="signed" tone={blocked ? 'mute' : 'auto'} unit={false} />, sub: 'Op earnings' },
                            {
                                key: 'costs', label: 'Costs', operator: '−',
                                value: <Money amount={-p.costTotal} size="lg" sign={p.costTotal > 0 ? 'signed' : 'none'} tone={blocked ? 'mute' : p.costTotal > 0 ? 'risk' : 'ink'} unit={false} />,
                                sub: costCount > 0 ? costLine : 'None recorded',
                            },
                            {
                                key: 'pool', label: 'Net pool', operator: '=',
                                value: <Money amount={p.pool} size="lg" tone={blocked ? 'mute' : p.pool < 0 ? 'risk' : 'ink'} unit={false} />,
                                sub: p.pool < 0 ? 'A loss · nobody is paid' : 'To split',
                            },
                        ]}
                    />
                </div>
            </section>

            {/* Each payee and their share. The state column carries the exceptions only. */}
            <section aria-labelledby="settle-payees-head" className={cx('min-w-0', AFTER_PAY_FROM)}>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-5 pt-5 pb-3">
                    <MonoLabel as="h3" id="settle-payees-head" size="xs" weight="semibold" tone="accent" className="tracking-[0.16em]">Payees</MonoLabel>
                    {splitMode && <span className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-mute" data-testid="settle-split">{SPLIT_WORD[splitMode]}</span>}
                </div>
                {unread ? (
                    <p className="px-5 pb-5 text-[13px] text-mute" data-testid="settle-payees-unread">Unavailable.</p>
                ) : p.payouts.length === 0 ? (
                    <p className="px-5 pb-5 text-[13px] text-mute">This split pays nobody.</p>
                ) : (
                    <div className="@container/payees">
                        <div aria-hidden="true" className={cx('hidden @xl/payees:grid gap-x-4 border-y border-line-2 bg-ground px-5 py-2.5 font-mono text-[9.5px] font-semibold uppercase tracking-[0.14em] text-faint', blocked ? PAYEE_GRID_BLOCKED : PAYEE_GRID)}>
                            <span>Member</span><span className="text-right">Share</span><span className="text-right">Amount</span>{!blocked && <span className="text-right">State</span>}
                        </div>
                        <ul data-testid="settle-payouts" className="@max-xl/payees:border-t @max-xl/payees:border-line-2">
                            {p.payouts.map((line, i) => <PayeeRow key={line.userId} line={line} index={i} blocked={blocked} pool={p.pool} />)}
                        </ul>
                    </div>
                )}
                {p.unpaid.length > 0 && !unread && (
                    <p className="px-5 py-3 text-[12px] text-mute">Their share rounds to nothing: {p.unpaid.map((u) => u.name).join(', ')}.</p>
                )}
            </section>

            {/* WHAT SETTLEMENT WRITES: each entry the batch holds, a cost per category at its exact amount. */}
            <section aria-labelledby="settle-writes-head" className={cx('px-5 py-5', AFTER_PAY_FROM)}>
                <MonoLabel as="h3" id="settle-writes-head" size="xs" weight="semibold" tone="accent" className="mb-3 tracking-[0.16em]">What settlement writes</MonoLabel>
                <ul className={cx('flex flex-col gap-2.5 rounded-[12px] border px-4 py-3.5', blocked ? 'border-line bg-panel-2' : 'border-accent-line bg-accent-soft')} data-testid="settle-writes">
                    {p.earned > 0 && <WriteLine count={1} word="deposit" detail="Op earnings, into the account" amount={p.earned} quiet={blocked} />}
                    {p.costs.map((c) => (
                        <WriteLine key={c.category ?? 'unsorted'} count={1} word="cost" detail={categoryWord(c.category)} amount={-c.amount} quiet={blocked} />
                    ))}
                    {p.payouts.length > 0 && <WriteLine count={p.payouts.length} word={p.payouts.length === 1 ? 'payout' : 'payouts'} detail="One per payee, owed until paid" amount={-p.payoutTotal} quiet={blocked} />}
                    <li className={cx('flex items-center gap-3 border-t pt-2.5 text-[12.5px] text-ink-2', blocked ? 'border-line' : 'border-accent-line')}>
                        <i className={cx('fa-solid fa-link w-5 text-center text-[11px]', blocked ? 'text-mute' : 'text-accent')} aria-hidden="true" />
                        <span data-testid="settle-batch">{unread ? 'Entries in one batch: Unavailable' : `${plural(p.entryCount, 'entry', 'entries')} in one batch`}</span>
                    </li>
                </ul>
            </section>
        </div>
    );
}

const PAYEE_GRID = 'grid-cols-[minmax(0,1fr)_72px_130px_92px]';
const PAYEE_GRID_BLOCKED = 'grid-cols-[minmax(0,1fr)_72px_130px]';
const PAYEE_ROW = '@xl/payees:grid-cols-[minmax(0,1fr)_72px_130px_92px]';
const PAYEE_ROW_BLOCKED = '@xl/payees:grid-cols-[minmax(0,1fr)_72px_130px]';

function WriteLine({ count, word, detail, amount, quiet }: { count: number; word: string; detail: string; amount: number; quiet: boolean }) {
    return (
        <li className="grid grid-cols-[20px_minmax(0,1fr)_auto] items-baseline gap-3 text-[12.5px]">
            <span className={cx('text-center font-mono font-bold tabular-nums', quiet ? 'text-mute' : 'text-accent')}>{count}</span>
            <span className="min-w-0 text-ink-2"><span className="font-semibold text-ink">{word}</span> · {detail}</span>
            <Money amount={amount} size="inline" sign="signed" tone={quiet ? 'mute' : 'auto'} />
        </li>
    );
}

function PayeeRow({ line, index, blocked, pool }: { line: SettlementPayoutLine; index: number; blocked: boolean; pool: number }) {
    const notes = payeeNotes(line);
    const guest = line.payee === 'guest';
    const split = splitLineWords(line, pool);
    const share = `${line.sharePercent.toFixed(2)}%`;
    return (
        <li
            className={cx('sf-enter grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 border-b border-line-2 px-5 py-3 hover:bg-ghost', blocked ? PAYEE_ROW_BLOCKED : PAYEE_ROW)}
            style={{ ['--sf-stagger' as string]: `${Math.min(index, 12) * 30}ms` }}
            data-payee={line.userId}
        >
            <div className="min-w-0">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                    {guest ? (
                        <span className="inline-flex min-w-0 items-center gap-2">
                            <span aria-hidden="true" className="inline-flex size-6 flex-none items-center justify-center rounded-full bg-info/15 text-info"><i className="fa-solid fa-user text-[10px]" /></span>
                            <span className="truncate text-[13px] font-semibold text-ink">{line.name}</span>
                            <span className="rounded-[4px] border border-info/40 px-1.5 py-px font-mono text-[9px] font-semibold uppercase tracking-[0.1em] text-info">Guest</span>
                        </span>
                    ) : (
                        <MemberChip userId={line.userId} person={{ id: line.userId, name: line.name }} density="inline" className="min-w-0 max-w-full" />
                    )}
                </div>
                {split && <p className="mt-0.5 font-mono text-[10.5px] text-mute tabular-nums" data-testid="settle-split-line">{split}</p>}
                {notes.length > 0 && <p className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.06em] text-faint">{notes.join(' · ')}</p>}
            </div>
            <span className="hidden text-right font-mono text-[12px] text-mute tabular-nums @xl/payees:block">{share}</span>
            <span className="text-right">
                <Money amount={line.amount} size="row" tone={blocked ? 'mute' : 'ink'} />
                <span className="block font-mono text-[10px] text-faint tabular-nums @xl/payees:hidden">{share}</span>
            </span>
            {!blocked && guest && (
                <span className="col-span-2 flex justify-start @xl/payees:col-span-1 @xl/payees:justify-end">
                    <StatusChip word="By hand" size="sm" />
                </span>
            )}
        </li>
    );
}
