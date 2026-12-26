import React, { useState } from 'react';
import { ActionButton, Banner, MonoLabel, NumberedStep, SignedLine } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { FINANCE_BODY } from '../shell/financePages';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { TREASURY_ACCOUNT_NAME_MAX } from '../../../../lib/ledger';
import { formatAuec, parseAuecInput } from '../../../../lib/money';
import type { FinancePageProps } from '../registry/types';
import { altInput, nameProblem } from '../accounts/accountsModel';
import { YourMoney } from './TreasuryStates';
import TreasurersLine from './TreasurersLine';

/**
 * 1o — set up the treasury, the first run (no account yet). A treasurer (finance:manage) is walked through three steps: name the account, name the alt it sits in, and say what that alt holds right now, which becomes
 * the first ledger entry, an adjustment signed by them. OPEN THE TREASURY is `finance:open_treasury`, refused in words once another treasurer got there first, with where that run's opening balance stands and the way
 * to it (062). Everyone else is told the treasury is not set up and who sets it up, by name.
 *
 * Laid out on the page's width: the steps, and beside them from 56rem what opens up once it is done.
 */
const words = (e: unknown): string => (e instanceof Error ? e.message : '').replace(/\s*\(ref: [^)]*\)\s*$/, '').trim() || 'Try again.';

/**
 * What a failed open means: `open` another treasurer got there first (TREASURY_OPEN); `refused` the server turned the
 * input down before writing (a 4xx); `partial` anything else, which may have stopped part-way.
 */
type Refusal = 'open' | 'refused' | 'partial';
const REFUSAL_TITLE: Readonly<Record<Refusal, string>> = { open: 'Already set up', refused: 'Not set up', partial: 'Not finished' };
function refusalKind(err: unknown): Refusal {
    const { code, status } = (err ?? {}) as { code?: unknown; status?: unknown };
    if (code === 'TREASURY_OPEN') return 'open';
    if (typeof status === 'number' && status >= 400 && status < 500) return 'refused';
    return 'partial';
}

/**
 * Where the first run's opening balance stands, as a refused second run is told it (TREASURY_OPEN's `opening`, 062: the
 * account the first run made carries its mark): on the ledger, waiting on the desk, not found, or not read.
 */
type Opening = 'recorded' | 'waiting' | 'not_found' | 'unread';
function openingOf(err: unknown): Opening | null {
    const opening = (err as { body?: { opening?: unknown } } | null)?.body?.opening;
    return opening === 'recorded' || opening === 'waiting' || opening === 'not_found' || opening === 'unread' ? opening : null;
}

const NEXT: ReadonlyArray<{ icon: string; title: string; line: string }> = [
    { icon: 'fa-arrow-down', title: 'Members record deposits', line: 'Each with a reference to find it by.' },
    { icon: 'fa-bell-concierge', title: 'Officers confirm them', line: 'On the desk, against the alt in game.' },
    { icon: 'fa-sliders', title: 'Accounts & rules', line: 'Reserves, project pots, who sees the money.' },
];

export default function FirstRunPage({ shell }: FinancePageProps) {
    if (!shell.can.manage) {
        return (
            <div className="flex-1 min-h-0 overflow-y-auto" data-finance-page="first-run">
                <div className={FINANCE_BODY}><div className="animate-rise flex max-w-[620px] flex-col items-start px-4 py-14 sm:px-6">
                    <span aria-hidden="true" className="inline-flex size-12 items-center justify-center rounded-xl bg-accent-soft text-accent">
                        <i className="fa-solid fa-vault text-[18px]" />
                    </span>
                    <MonoLabel as="p" size="xs" tone="accent" className="mt-5">Finances</MonoLabel>
                    <h2 className="mt-2 font-serif text-[26px] leading-[1.25] text-ink">{"The treasury isn't set up yet."}</h2>
                    <TreasurersLine say="setsUp" className="mt-3 text-[14px] leading-[1.6] text-ink-2" />
                    {/* What still works before it opens: the member's own money (My money). */}
                    <div className="mt-5"><YourMoney /></div>
                </div></div>
            </div>
        );
    }
    return <SetUp shell={shell} />;
}

function SetUp({ shell }: FinancePageProps) {
    const { currentUser } = useAuth();
    const fmt = useFormatDate();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [name, setName] = useState('General');
    const [alt, setAlt] = useState('');
    const [amountText, setAmountText] = useState('');
    const [busy, setBusy] = useState(false);
    const [tried, setTried] = useState(false);
    const [refusal, setRefusal] = useState<{ kind: Refusal; message: string; opening: Opening | null } | null>(null);
    const [today] = useState(() => new Date().toISOString());

    const nameIssue = nameProblem(name);
    const altParsed = altInput(alt);
    const amount = amountText === '' ? 0 : parseAuecInput(amountText);
    const amountIssue = amount === null || amount < 0 ? 'Enter what it holds, in whole aUEC.' : null;

    const submit = async () => {
        setTried(true);
        if (busy || nameIssue || altParsed.problem || amountIssue) return;
        setBusy(true);
        setRefusal(null);
        try {
            await rpcAction('finance:open_treasury', { name: name.trim(), gameHandle: altParsed.value ?? undefined, openingBalance: amount ?? 0 });
            addToast('The treasury is open', null, '', { variant: 'success', description: name.trim() });
            await shell.refresh();
        } catch (err) {
            const kind = refusalKind(err);
            setRefusal({ kind, message: words(err), opening: kind === 'open' ? openingOf(err) : null });
            // Anything but a plain refusal may have stopped part-way (the account made, its opening balance not): read
            // the treasury again, and keep the server's words where they are seen whichever page that lands on.
            if (kind === 'partial') {
                addToast('Check the treasury', null, '', { variant: 'error', description: words(err) });
                void shell.refresh();
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="@container/fin flex-1 min-h-0 overflow-y-auto overscroll-contain" data-finance-page="first-run">
            <div className={`${FINANCE_BODY} grid grid-cols-1 gap-8 px-4 py-8 md:px-6 md:py-10 @4xl/fin:grid-cols-[minmax(0,1fr)_320px] @4xl/fin:gap-10`}>
                <form
                    className="animate-rise min-w-0"
                    onSubmit={(e) => { e.preventDefault(); void submit(); }}
                    noValidate
                    aria-labelledby="first-run-title"
                >
                    <div className="flex items-start gap-4">
                        <span aria-hidden="true" className="sf-enter inline-flex size-12 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent shadow-[inset_0_0_0_1px_var(--sf-accent-line)]">
                            <i className="fa-solid fa-vault text-[18px]" />
                        </span>
                        <div className="min-w-0">
                            <MonoLabel as="p" size="xs" tone="accent">First run</MonoLabel>
                            <h2 id="first-run-title" className="mt-1.5 text-[22px] font-semibold leading-[1.25] text-ink">Set up the treasury</h2>
                        </div>
                    </div>
                    <p className="mt-5 max-w-[60ch] font-serif text-[17px] leading-[1.6] text-ink-2">
                        {"This tracks the aUEC in your org's bank alt. Members record what they send, and officers confirm it arrived."}
                    </p>

                    <div className="mt-7 flex flex-col gap-7 rounded-2xl border border-line bg-panel px-4 py-6 sm:px-6 md:px-7">
                        {refusal && (
                            <Banner tone={refusal.kind === 'refused' ? 'risk' : refusal.opening === 'recorded' ? 'info' : 'warn'} variant="boxed" title={REFUSAL_TITLE[refusal.kind]} role="alert" data-testid="first-run-refusal"
                                data-opening={refusal.opening ?? undefined}
                                action={refusal.kind === 'refused' ? undefined : (
                                    // Where the opening balance stands says where to look: waiting, the desk (for who applies it); else the ledger.
                                    refusal.opening === 'waiting' && shell.can.approve
                                        ? <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => { shell.open('desk'); void shell.refresh(); }}>Open the desk</ActionButton>
                                        : refusal.opening
                                            ? <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => { shell.open('ledger'); void shell.refresh(); }}>Open the ledger</ActionButton>
                                            : <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => { void shell.refresh(); }}>Reload</ActionButton>
                                )}>
                                {refusal.message}
                            </Banner>
                        )}
                        <NumberedStep n={1} title="Name the account" done={tried && !nameIssue} hint="One is enough to start.">
                            <label className={cx('flex items-center gap-3 rounded-[10px] border bg-well px-4 py-3 transition-[border-color] duration-150 focus-within:border-accent-line', tried && nameIssue ? 'border-risk/45' : 'border-line')}>
                                <span className="sr-only">Account name</span>
                                <i className="fa-solid fa-vault text-[12px] text-accent" aria-hidden="true" />
                                <input value={name} onChange={(e) => setName(e.target.value)} maxLength={TREASURY_ACCOUNT_NAME_MAX + 10} aria-invalid={tried && !!nameIssue} className="min-w-0 flex-1 bg-transparent text-[14px] font-semibold text-ink outline-hidden" data-testid="first-run-name" />
                                <span className="hidden font-mono text-[10px] uppercase tracking-[0.12em] text-faint sm:inline">Type · General</span>
                            </label>
                            {tried && nameIssue && <p className="mt-1.5 text-[12px] text-risk" role="alert">{nameIssue}</p>}
                        </NumberedStep>

                        <NumberedStep n={2} title="Which alt is it?" done={tried && !altParsed.problem} hint="Members see it when they record a deposit.">
                            <label className={cx('flex items-center gap-3 rounded-[10px] border bg-well px-4 py-3 transition-[border-color] duration-150 focus-within:border-accent-line', tried && altParsed.problem ? 'border-risk/45' : 'border-line')}>
                                <span className="sr-only">The alt</span>
                                <i className="fa-solid fa-user-astronaut text-[12px] text-faint" aria-hidden="true" />
                                <input value={alt} onChange={(e) => setAlt(e.target.value)} placeholder="ORG_BANK" autoComplete="off" spellCheck={false} aria-invalid={tried && !!altParsed.problem} className="min-w-0 flex-1 bg-transparent font-mono text-[14px] font-semibold text-ink outline-hidden placeholder:text-mute" data-testid="first-run-alt" />
                            </label>
                            {tried && altParsed.problem && <p className="mt-1.5 text-[12px] text-risk" role="alert">{altParsed.problem}</p>}
                        </NumberedStep>

                        <NumberedStep n={3} title="What does it hold right now?" done={tried && !amountIssue}>
                            <label className={cx('flex items-baseline gap-3 rounded-[10px] border px-4 py-3.5 transition-[border-color,background-color] duration-150 focus-within:border-accent-line', amount && amount > 0 ? 'border-accent-line bg-accent-soft/40' : 'border-line bg-well', tried && amountIssue && 'border-risk/45')}>
                                <span className="sr-only">What the alt holds, in aUEC</span>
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
                                    aria-invalid={tried && !!amountIssue}
                                    className="min-w-0 flex-1 bg-transparent font-mono text-[26px] font-bold tabular-nums text-ink outline-hidden placeholder:text-mute"
                                    data-testid="first-run-amount"
                                />
                                <span className="font-sans text-[12px] text-faint">aUEC</span>
                            </label>
                            {tried && amountIssue && <p className="mt-1.5 text-[12px] text-risk" role="alert">{amountIssue}</p>}
                            {amount !== null && amount > 0 ? (
                                <div className="animate-rise mt-3.5 flex flex-col gap-2.5" data-testid="first-run-opening">
                                    <p className="text-[12.5px] leading-[1.5] text-ink-2">It becomes the first ledger entry, an adjustment with your name on it.</p>
                                    <SignedLine name={currentUser?.name ?? 'you'} when={fmt.date(today)} variant="framed" className="max-w-[440px]" />
                                </div>
                            ) : (
                                <p className="mt-2 text-[12px] leading-[1.5] text-mute">Leave it at 0 if the alt is empty.</p>
                            )}
                        </NumberedStep>

                        <div className="flex flex-wrap items-center justify-end gap-x-5 gap-y-3 border-t border-line-2 pt-5">
                            <ActionButton variant="primary" size="md" type="submit" loading={busy} className="max-md:w-full max-md:min-h-11" icon={<i className="fa-solid fa-vault text-[11px]" aria-hidden="true" />} data-testid="first-run-open">
                                Open the treasury
                            </ActionButton>
                        </div>
                    </div>
                </form>

                <aside aria-label="Once it is open" className="animate-rise min-w-0 self-start [animation-delay:90ms] @4xl/fin:sticky @4xl/fin:top-6 @4xl/fin:border-l @4xl/fin:border-line-2 @4xl/fin:pl-7">
                    <MonoLabel as="h2" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">Once it is open</MonoLabel>
                    {/* A quiet list (what opens up), never cards that look pressable. */}
                    <ol className="mt-3 flex flex-col divide-y divide-line-2">
                        {NEXT.map((n, i) => (
                            <li key={n.title} className="sf-enter flex items-start gap-3 py-3" style={{ '--sf-stagger': `${120 + i * 60}ms` } as React.CSSProperties}>
                                <i aria-hidden="true" className={cx('fa-solid mt-[3px] w-4 shrink-0 text-center text-[12px] text-dim', n.icon)} />
                                <span className="min-w-0">
                                    <span className="block text-[13px] font-semibold text-ink">{n.title}</span>
                                    <span className="mt-0.5 block text-[12px] leading-[1.45] text-mute">{n.line}</span>
                                </span>
                            </li>
                        ))}
                    </ol>
                </aside>
            </div>
        </div>
    );
}
