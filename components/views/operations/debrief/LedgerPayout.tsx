import React, { useState } from 'react';
import { OperationStatus, type HydratedOperation, type OperationPayoutMode } from '../../../../types';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useNow } from '../../../../hooks/useNow';
import { moduleOn } from '../../../../lib/modules';
import { toChipData } from '../../../../lib/memberChip';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import Banner from '../../../shared/ui/surface/Banner';
import MonoLabel from '../../../shared/ui/surface/MonoLabel';
import StatusChip from '../../../shared/ui/surface/StatusChip';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import Pager from '../../../shared/ui/surface/Pager';
import RowTable, { type Column } from '../../../shared/ui/surface/RowTable';
import { TextInput } from '../../../shared/ui/surface/Field';
import { usePagedRows, usePageSize } from '../../../shared/ui/surface/usePagedRows';
import { cx } from '../../../shared/ui/surface/cx';
import { grouped } from '../../../shared/ui/surface/filterKit';
import { OPS_GLANCE } from '../opsLists';
import AddUecModal from '../../../modals/AddUecModal';
import AddCostModal from '../../../modals/AddCostModal';
import SplitPicker from '../SplitPicker';
import { isOperationPayoutMode, isSettablePayoutMode } from '../../../../lib/operations/payoutModes';
import { hullPercentWords } from '../../../../lib/operations/splitBasis';
import { evenShares } from '../../../../lib/operations/customShares';
import { QuietLine } from './debriefParts';
import {
    DEBRIEF_COPY,
    SPLIT_PICKS,
    SPLIT_WORDS,
    abilitiesOf,
    allowanceLine,
    auecWords,
    clockWords,
    ledgerOf,
    lockStateOf,
    payoutsOf,
    foldMarkedRows,
    handPaidCountOf,
    handPaidLineOf,
    markedOnPageOne,
    roleWeightWords,
    shareOf,
    sharesAddUp,
    splitBasisNeedOf,
    splitNoteOf,
    type PayoutLine,
    type SplitBasisNeed,
} from './debriefModel';
import { announceDetailChanged, refusalWords } from './debriefClient';

/** What a row's figure cell says when its split needs a basis this read does not carry. */
const NO_FIGURE: Readonly<Record<Exclude<SplitBasisNeed, 'ok'>, string>> = { unread: 'Unavailable', at_close: 'At close' };
/** A payout row grows with its member cell (the chip line wraps for Joined late, No seat and No show; the role and hull lines sit under it), never the house row's fixed 56px. */
const PAYOUT_ROW = 'h-auto min-h-14 py-2';

/**
 * The crew's money (the awards side is AwardsPanel, beside it in DebriefPhase): the take line by line, the costs by the six words, the net, the split model, each member's share, and — after the treasury
 * settles it — the paid state from the ledger's mirror. Nobody is paid automatically; closing proposes these numbers; the desk pays each payout. Exported on its own so the operation's shell can house it
 * wherever the old Ledger tab lived.
 *
 * Hide, never grey: recording take and cost and choosing the split are the host's staff's until the
 * debrief locks and never once settled; Settle is drawn only for the treasury.
 */
export default function LedgerPayout({ operation, readOnly = false }: { operation: HydratedOperation; readOnly?: boolean }) {
    const { currentUser, hasPermission } = useAuth();
    const { orgMeta } = useData();
    const { setOperationPayoutMode, setOperationPayoutSplits, setPayoutPaid } = useOperations();
    const { memberById } = useMembers();
    const { addToast } = useNotification();
    const { openSettle } = useNavActions();
    const fmt = useFormatDate();
    const now = useNow(60_000).getTime();

    const lock = lockStateOf(operation, now);
    // Seat time exists once it has run: before go-live (A's ledger) the column would be a row of blanks.
    const showTime = operation.status !== OperationStatus.Planning && operation.status !== OperationStatus.Scheduled;
    const abilities = abilitiesOf(operation, {
        id: currentUser?.id ?? null,
        organizationId: currentUser?.organizationId ?? null,
        financeManage: hasPermission('finance:manage'),
        financesOn: moduleOn(orgMeta?.features, 'finances'),
    }, lock, readOnly);
    const ledger = ledgerOf(operation);
    const payouts = payoutsOf(operation, now);
    const mode: OperationPayoutMode = isOperationPayoutMode(operation.payoutMode) ? operation.payoutMode : 'equal';
    const settled = abilities.settled;
    // Never over a narrowed read: its other members' shares are not in it, so an editor would seed and save guesses.
    const editingShares = abilities.editMoney && mode === 'custom' && !operation.crewPay;
    // 041: whether this read carries what the split is worked out on (a settled op its stored basis), and the allowance
    // it takes. A row that needs a basis this read lacks says so, never 0; the HULL column only while one is taken.
    const need = splitBasisNeedOf({ payoutMode: mode, splitBasis: operation.splitBasis, status: operation.status });
    const allowance = need === 'ok' ? allowanceLine({ payoutMode: mode, splitBasis: operation.splitBasis }) : null;
    const showHull = allowance !== null;

    const [open, setOpen] = useState<'take' | 'cost' | null>(null);
    const [savingMode, setSavingMode] = useState(false);
    const [ticking, setTicking] = useState<number | null>(null);

    // The custom shares as typed (previous-value sync during render). Seeded from the shares the roster
    // has saved, and seeded again whenever those change — another officer saved, someone joined — so an
    // untouched editor never shows (or would save back) shares that are no longer the operation's. Typing
    // here that is not saved yet is never clobbered by a refetch; a new operation or mode starts afresh.
    const shareScope = `${operation.id}|${mode}`;
    const savedShares = operation.participants.map((p) => `${p.userId}=${typeof p.payoutSharePercent === 'number' ? p.payoutSharePercent : ''}`).join(',');
    const [seed, setSeed] = useState<{ scope: string; saved: string; dirty: boolean } | null>(null);
    const [shares, setShares] = useState<Record<number, string>>({});
    const [savingShares, setSavingShares] = useState(false);
    if (!seed || seed.scope !== shareScope || (seed.saved !== savedShares && !seed.dirty)) {
        setSeed({ scope: shareScope, saved: savedShares, dirty: false });
        const even = evenShares(operation.participants.length);
        setShares(Object.fromEntries(operation.participants.map((p, i) => [p.userId, (typeof p.payoutSharePercent === 'number' ? p.payoutSharePercent : even[i] ?? 0).toFixed(2)])));
    }
    const typeShares = (next: (s: Record<number, string>) => Record<number, string>) => {
        setShares(next);
        setSeed((s) => (s ? { ...s, dirty: true } : s));
    };
    const typed = operation.participants.map((p) => shareOf(shares[p.userId] ?? ''));
    const sharesValid = typed.every((v): v is number => v !== null) && sharesAddUp(typed as number[]);
    const shareSum = typed.reduce<number>((s, v) => s + (v ?? 0), 0);

    const fail = (title: string) => (e: unknown) => addToast(title, null, '', { variant: 'error', description: refusalWords(e) });

    const changeMode = async (next: string) => {
        if (!isSettablePayoutMode(next) || next === mode || savingMode) return;
        setSavingMode(true);
        try {
            await setOperationPayoutMode(operation.id, next);
            announceDetailChanged(operation.id);
        } catch (e) {
            fail('Split not changed')(e);
        } finally {
            setSavingMode(false);
        }
    };

    const saveShares = async () => {
        if (!sharesValid || savingShares) return;
        setSavingShares(true);
        try {
            await setOperationPayoutSplits(operation.id, operation.participants.map((p) => ({ userId: p.userId, percent: shareOf(shares[p.userId] ?? '') ?? 0 })));
            // Saved: the next read of the roster's shares is the truth again.
            setSeed((s) => (s ? { ...s, dirty: false } : s));
            announceDetailChanged(operation.id);
        } catch (e) {
            fail('Shares not saved')(e);
        } finally {
            setSavingShares(false);
        }
    };

    // The paid mark by hand: one line at a time, the read after it the truth.
    const tick = async (r: PayoutLine, paid: boolean) => {
        if (ticking !== null) return;
        setTicking(r.userId);
        try {
            await setPayoutPaid(operation.id, r.userId, paid);
            announceDetailChanged(operation.id);
        } catch (e) {
            fail(paid ? 'Not marked paid' : 'Paid mark not removed')(e);
        } finally {
            setTicking(null);
        }
    };

    const resetEven = () => {
        const even = evenShares(operation.participants.length);
        typeShares(() => Object.fromEntries(operation.participants.map((p, i) => [p.userId, (even[i] ?? 0).toFixed(2)])));
    };

    const showPaid = settled || abilities.handPaid || payouts.rows.some((r) => r.paid.word === 'Paid');
    // None while no line is owed anything (a loss): "0 of 0 paid" says nothing.
    const counted = abilities.handPaid ? handPaidCountOf(payouts, need === 'ok') : null;
    const handCount = counted && counted.of > 0 ? counted : null;
    // A line's paid cell: the ledger's mirror, or under the mark by hand the tick (staff) or the word (everyone else).
    const paidCell = (r: PayoutLine): React.ReactNode => {
        const paidDate = r.paid.at ? fmt.date(r.paid.at) : null;
        if (!abilities.handPaid) return <PaidState row={r} paidDate={paidDate} paidBy={nameOf(r.paid.by)} />;
        const line = handPaidLineOf(r, need === 'ok');
        if (line === 'guest') return <PaidWord word="Allied guest" />;
        if (line === 'nothing') return <PaidWord word="Nothing owed" />;
        if (!abilities.markPaid) return <PaidState row={r} paidDate={paidDate} paidBy={nameOf(r.paid.by)} />;
        return <PaidTick row={r} paidDate={paidDate} busy={ticking !== null} onTick={(paid) => { void tick(r, paid); }} />;
    };
    // Counted only from figures this read can vouch for; otherwise the button names no count.
    const payableCount = need === 'ok' ? payouts.rows.filter((r) => (r.amount ?? 0) > 0).length : 0;
    // The table pages with the kit Pager: its footer says the whole ("Page 1 of 3 · 61 participants"), and page 1 holds
    // the late and the never-seated by the drawn fold's rule, in the table's order, however long the roster. While
    // there is nothing to split (no take yet, or a loss) the table is the drawn fold, six rows and "+ N more
    // participants", which opens the pages. Every row while shares are typed: each one counts to 100%, so none is on
    // another page then.
    const [pageSize, setPageSize] = usePageSize('ops.payouts');
    const [unfolded, setUnfolded] = useState(false);
    const ordered = markedOnPageOne(payouts.rows, pageSize);
    const paged = usePagedRows(ordered, pageSize);
    const fold = foldMarkedRows(payouts.rows, OPS_GLANCE);
    const folded = !editingShares && !unfolded && payouts.pool === 0 && fold.more > 0;
    const visibleRows = editingShares ? payouts.rows : folded ? fold.visible : paged.rows;
    const settledByName = typeof operation.settledBy === 'number' ? memberById.get(operation.settledBy)?.name ?? null : null;
    const nameOf = (id: number | undefined): string | null => (typeof id === 'number' ? memberById.get(id)?.name ?? null : null);
    // The roster's own row when the member is on it; the operation's embed for an ally or a leaver.
    const chipPerson = (r: PayoutLine) => {
        const known = memberById.get(r.userId);
        if (known) return toChipData(known);
        return r.participant.user ? toChipData(r.participant.user) : null;
    };

    return (
        <div className="@container flex flex-col gap-4" data-testid="ledger-payout">
            {/* The take and the costs, then the net. */}
            <section aria-label="Ledger" className="rounded-[12px] border border-line bg-panel px-[18px] py-[17px]">
                {ledger.lines.length > 0 ? (
                    <ul className="flex flex-col gap-2.5" data-testid="ledger-lines">
                        {ledger.lines.map((l) => (
                            <li key={l.key} className="flex items-center gap-[11px]">
                                <i className={cx('fa-solid w-[14px] flex-none text-center text-[11px]', l.icon, l.kind === 'take' ? 'text-ok' : 'text-dim')} aria-hidden="true" />
                                <span className={cx('min-w-0 flex-1 truncate text-[12.5px] font-medium', l.kind === 'take' ? 'text-ink-2' : 'text-mute')}>{l.label}</span>
                                <span className={cx('flex-none font-mono text-[12.5px] tabular-nums', l.kind === 'take' ? 'font-semibold text-ok' : 'text-alert')}>
                                    {l.kind === 'take' ? '+' : '−'}{auecWords(l.amount)}
                                </span>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <QuietLine>{abilities.locked ? 'No take or costs recorded.' : 'No take or costs recorded yet.'}</QuietLine>
                )}
                <div className="my-[14px] h-px bg-line-2" aria-hidden="true" />
                <div className="flex flex-wrap items-baseline gap-x-[11px] gap-y-1">
                    <MonoLabel size="xs" weight="bold" tone="dim" className="flex-1 min-w-[120px]">{ledger.net < 0 ? 'Net' : 'Net to distribute'}</MonoLabel>
                    <span className={cx('font-mono text-[24px] font-bold leading-none tabular-nums', ledger.net < 0 ? 'text-alert' : 'text-accent')} data-testid="ledger-net">{auecWords(ledger.net)}</span>
                    <MonoLabel size="xs" tone="faint" className="tracking-normal normal-case">aUEC</MonoLabel>
                </div>
                {ledger.net < 0 && <p className="mt-2 text-[12px] text-mute">{DEBRIEF_COPY.lossSplitsNothing}</p>}
            </section>

            {/* No money on it and none can come (the debrief is locked): said once, under the ledger it reads from. */}
            {abilities.nothingToPay && (
                <Banner tone="ok" variant="boxed" data-testid="op-nothing-to-pay" className="animate-rise" icon={<i className="fa-solid fa-circle-check" />}
                    title={DEBRIEF_COPY.nothingToPay} />
            )}

            {/* The split model (four, in the pass's order), its note, and the allowance while one is taken. */}
            <div>
                <MonoLabel as="h3" size="xs" weight="bold" tone="dim" className="tracking-[0.16em]">Split model</MonoLabel>
                <div className="mt-[11px]">
                    {abilities.editMoney ? (
                        <SplitPicker label="Split model" options={SPLIT_PICKS} value={mode} onChange={(v) => { void changeMode(v); }} busy={savingMode} />
                    ) : (
                        <span data-testid="payout-mode" className="inline-flex rounded-[7px] border border-line px-[11px] py-[9px] font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-2">
                            {SPLIT_WORDS[mode].label}
                        </span>
                    )}
                </div>
                <p className="mt-[11px] text-[11.5px] leading-[1.5] text-faint" data-testid="payout-mode-note">{splitNoteOf(mode, settled)}</p>
                {allowance && <p className="mt-1 text-[11.5px] leading-[1.5] text-faint" data-testid="payout-allowance">{allowance}</p>}
            </div>

            {/* Each member's share. The kit
                   Pager at its foot; every row while shares are typed. */}
            <div className="overflow-hidden rounded-[12px] border border-line bg-panel">
                {payouts.rows.length === 0 ? (
                    <QuietLine className="px-[15px] py-4">Nobody is on the roster.</QuietLine>
                ) : (
                    <RowTable
                        frame="flush"
                        caption={settled ? 'Payouts' : 'Estimated payouts'}
                        columns={payoutColumns({
                            showPaid, showTime, showHull, need, pool: payouts.pool, showMarks: abilities.staff, editingShares, settled,
                            shareOf: (r) => shares[r.userId] ?? '',
                            onShare: (r, v) => typeShares((typed) => ({ ...typed, [r.userId]: v })),
                            personOf: chipPerson,
                            paidCell,
                        })}
                        rows={visibleRows}
                        rowKey={(r) => String(r.userId)}
                        rowTestId={(r) => `op-payout-row-${r.userId}`}
                        rowClassName={(r) => (r.neverSeated ? `${PAYOUT_ROW} bg-alert/4` : PAYOUT_ROW)}
                        data-testid="payout-table"
                    />
                )}
                {folded && (
                    <button
                        type="button"
                        onClick={() => setUnfolded(true)}
                        data-testid="payout-more"
                        className="block w-full border-t border-line-2 px-[15px] py-3 text-left font-mono text-[10.5px] uppercase tracking-[0.06em] text-faint hover:text-ink-2 motion-safe:transition-colors duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line"
                    >
                        {`+ ${grouped(fold.more)} more ${fold.more === 1 ? 'participant' : 'participants'}`}
                    </button>
                )}
                {!editingShares && !folded && payouts.rows.length > 0 && (
                    <Pager docked
                        page={paged.page}
                        pages={paged.pages}
                        total={paged.total}
                        noun="participants"
                        nounOne="participant"
                        onPage={paged.setPage}
                        size={pageSize}
                        onSize={setPageSize}
                        label="Payout pages"
                        className="-mt-px border-line-2"
                    />
                )}
                {editingShares && payouts.rows.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 border-t border-line-2 px-[15px] py-3">
                        <span className={cx('font-mono text-[11px] tabular-nums', sharesValid ? 'text-ok' : 'text-warn')} role="status">
                            Shares add up to {shareSum.toFixed(2)}%{sharesValid ? '' : '. They must make 100%.'}
                        </span>
                        <div className="flex-1" />
                        <ActionButton variant="ghost" size="sm" onClick={resetEven}>Reset to even</ActionButton>
                        <ActionButton size="sm" onClick={() => { void saveShares(); }} loading={savingShares} disabled={!sharesValid}>Save shares</ActionButton>
                    </div>
                )}
            </div>

            {/* Record, then settle. */}
            {(abilities.editMoney || abilities.settle || settled || abilities.handPaid) && (
                <div className="flex flex-wrap items-center gap-[11px]">
                    {abilities.editMoney && (
                        <>
                            <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-plus" />} onClick={() => setOpen('take')}>Record take</ActionButton>
                            <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-minus" />} onClick={() => setOpen('cost')}>Record cost</ActionButton>
                        </>
                    )}
                    <div className="min-w-3 flex-1" />
                    {/* None on a narrowed read: beside the stamps a count would name who was owed nothing. */}
                    {((settled && !payouts.countWithheld) || handCount) && (
                        <MonoLabel size="sm" tone="dim" className="tabular-nums" data-testid="paid-count">
                            {handCount ? `${handCount.paid} of ${handCount.of} paid`
                                : payouts.owed === null || payouts.paidCount === null ? 'Paid: Unavailable' : `${payouts.paidCount} of ${payouts.owed} paid`}
                        </MonoLabel>
                    )}
                    {abilities.settle && (
                        <ActionButton icon={<i className="fa-solid fa-scale-balanced" />} onClick={() => openSettle(operation)} data-testid="settle-open">
                            {payableCount === 1 ? 'Settle 1 payout…' : payableCount > 1 ? `Settle ${payableCount} payouts…` : 'Settle…'}
                        </ActionButton>
                    )}
                </div>
            )}

            {settled && operation.settledAt && (
                <p data-testid="op-settled" role="status" className="flex items-start gap-2.5 rounded-[11px] border border-line bg-panel px-4 py-3 text-[12.5px] leading-[1.5] text-ink-2">
                    <i className="fa-solid fa-scale-balanced mt-[3px] text-[12px] text-dim" aria-hidden="true" />
                    <span>{settledByName ? DEBRIEF_COPY.settled(fmt.date(operation.settledAt), settledByName) : `Settled ${fmt.date(operation.settledAt)}. The payouts wait on the treasury desk.`}</span>
                </p>
            )}
            {!settled && abilities.concluded && abilities.hasMoney && operation.settleReadyAt && !abilities.settle && !abilities.handPaid && (
                <QuietLine icon="fa-scale-balanced">{DEBRIEF_COPY.readyToSettle}</QuietLine>
            )}
            {abilities.closedBeforeV16 && <QuietLine icon="fa-clock-rotate-left">{DEBRIEF_COPY.closedBeforeV16}</QuietLine>}

            {/* Each one only while its right holds: a read that lands the op settled (another treasurer) or
                locked takes the dialog away with the control that opened it. */}
            {open === 'take' && abilities.editMoney && <AddUecModal isOpen onClose={() => setOpen(null)} operation={operation} />}
            {open === 'cost' && abilities.editMoney && <AddCostModal isOpen onClose={() => setOpen(null)} operation={operation} />}
        </div>
    );
}

interface PayoutColumnsOf {
    showPaid: boolean;
    showTime: boolean;
    /** The split takes a hull allowance: the HULL column ("+10%" and the amount, else a dash). */
    showHull: boolean;
    /** Whether the rows' figures can be worked out from this read (splitBasisNeedOf). */
    need: SplitBasisNeed;
    pool: number;
    /** The staff read a No show mark here (marks are theirs); the split still pays the row until shares say otherwise. */
    showMarks: boolean;
    editingShares: boolean;
    settled: boolean;
    shareOf: (row: PayoutLine) => string;
    onShare: (row: PayoutLine, value: string) => void;
    personOf: (row: PayoutLine) => ReturnType<typeof toChipData> | null;
    /** The row's paid cell (the ledger's mirror, or the mark by hand while Finances is off). */
    paidCell: (row: PayoutLine) => React.ReactNode;
}

/** A row's paid state from the ledger's mirror: the Paid chip and its date, Not paid, or the word the read leaves. */
function PaidState({ row, paidDate, paidBy }: { row: PayoutLine; paidDate: string | null; paidBy: string | null }) {
    if (row.paid.word === 'Paid') {
        return (
            <span className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap">
                <StatusChip word="Paid" size="sm" />
                {/* A space for the reader; the flex gap draws it. */}
                {paidDate && <>{' '}<span className="font-mono text-[10px] text-faint">{paidDate}</span></>}
                {paidBy && <span className="sr-only"> by {paidBy}</span>}
            </span>
        );
    }
    if (row.paid.word === 'Not paid') return <StatusChip word="Not paid" size="sm" />;
    return <PaidWord word={row.paid.word} />;
}

/** A paid cell's quiet word (Paid by hand, Allied guest, Nothing owed, Unavailable, Withheld). */
function PaidWord({ word }: { word: string }) {
    return <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-faint">{word}</span>;
}

/** The paid mark by hand (Finances off): a tick on the line, its date once marked. */
function PaidTick({ row, paidDate, busy, onTick }: { row: PayoutLine; paidDate: string | null; busy: boolean; onTick: (paid: boolean) => void }) {
    const checked = row.paid.word === 'Paid';
    return (
        <label className="inline-flex cursor-pointer items-center justify-end gap-1.5 whitespace-nowrap">
            <input type="checkbox" className="h-4 w-4 accent-accent" checked={checked} disabled={busy} onChange={() => onTick(!checked)}
                aria-label={`${row.name} paid`} data-testid="payout-paid-tick" />
            <MonoLabel size="md" tone="ink" aria-hidden="true">Paid</MonoLabel>
            {checked && paidDate && <span className="font-mono text-[10px] text-faint">{paidDate}</span>}
        </label>
    );
}

/**
 * Each member's share on the kit RowTable. From md up: the member, time, share, the HULL column while an allowance is
 * taken, the figure and the paid state. On a phone the row is two lines, the member over the figure (over the share
 * box while shares are typed), and the hull and the paid state ride under the name.
 */
function payoutColumns(o: PayoutColumnsOf): Column<PayoutLine>[] {
    const { need } = o;
    const known = need === 'ok';
    // Another member's line to a reader the books preset narrows: no figure of theirs is in the read.
    const withheldOf = (r: PayoutLine) => r.withheld || r.amount === null;
    const hullOf = (r: PayoutLine) => (known && !withheldOf(r) ? hullPercentWords(r.allowance ?? 0, o.pool) : null);
    const columns: Column<PayoutLine>[] = [{
        key: 'member',
        header: 'Member',
        // A real floor: where the card is narrower than the row, the table scrolls sideways and the name keeps 11rem.
        width: 'minmax(11rem,1fr)',
        phone: true,
        render: (r) => {
            const roleWords = known ? roleWeightWords(r) : null;
            const hullPercent = o.showHull ? hullOf(r) : null;
            return (
                <div className="min-w-0 whitespace-normal">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                        <MemberChip userId={r.userId} person={o.personOf(r)} density="inline" className="min-w-0 max-w-full" />
                        {r.late && <MonoLabel size="xs" tone="warn" className="flex-none tracking-[0.06em]">Joined late</MonoLabel>}
                        {r.neverSeated && <MonoLabel size="xs" tone="alert" className="flex-none tracking-[0.06em]">{DEBRIEF_COPY.noSeat}</MonoLabel>}
                        {o.showMarks && r.noShow && <MonoLabel size="xs" tone="alert" className="flex-none tracking-[0.06em]" data-testid="payout-no-show">{DEBRIEF_COPY.noShow}</MonoLabel>}
                    </div>
                    {/* Wraps, never cut: the weight at its end is what explains the payout. */}
                    {roleWords && <span className="mt-1 block break-words font-mono text-[10.5px] text-faint" data-testid="payout-role">{roleWords}</span>}
                    {/* Under md there is no HULL column: the row's allowance under its name. */}
                    {hullPercent && (
                        <span className="mt-1 block font-mono text-[10.5px] text-faint md:hidden">{`Hull ${hullPercent} · ${auecWords(r.allowance ?? 0)}`}</span>
                    )}
                    {/* A phone row is the member over the figure: the paid state under the name. */}
                    {o.showPaid && <span className="mt-1 block sm:hidden">{o.paidCell(r)}</span>}
                </div>
            );
        },
    }];
    if (o.showTime) {
        columns.push({
            key: 'time', header: 'Time', width: '72px', numeric: true, hideBelow: 'md',
            render: (r) => <span className="text-[11px] text-mute">{clockWords(r.minutes)}</span>,
        });
    }
    columns.push({
        key: 'share', header: 'Share', width: o.editingShares ? '96px' : '72px', numeric: true,
        ...(o.editingShares ? { phone: true } : { hideBelow: 'md' as const }),
        render: (r) => {
            const withheld = withheldOf(r);
            if (o.editingShares) {
                return (
                    <div className="ml-auto w-[80px]">
                        <TextInput inputMode="decimal" autoComplete="off" value={o.shareOf(r)} onChange={(e) => o.onShare(r, e.target.value)}
                            aria-label={`Share for ${r.name}, percent`} className="text-right font-mono tabular-nums" />
                    </div>
                );
            }
            if (known && !withheld) return <span className="text-[11px] text-mute">{(r.sharePercent ?? 0).toFixed(1)}%</span>;
            return withheld
                ? <span className="text-[11px] text-faint" data-testid="payout-share-withheld"><span aria-hidden="true">·</span><span className="sr-only">Withheld</span></span>
                : <span className="text-[11px] text-faint" data-testid="payout-share-unknown"><span aria-hidden="true">·</span><span className="sr-only">Not known</span></span>;
        },
    });
    if (o.showHull) {
        columns.push({
            key: 'hull', header: 'Hull', width: '136px', numeric: true, hideBelow: 'md',
            render: (r) => {
                const hullPercent = hullOf(r);
                return (
                    <span data-testid="payout-hull">
                        {hullPercent ? (
                            <span className="inline-flex items-baseline justify-end gap-1.5 whitespace-nowrap">
                                <span className="text-[11px] font-semibold text-info">{hullPercent}</span>
                                {/* A space for the reader; the flex gap draws it. */}
                                {' '}<span className="text-[10.5px] text-faint">{auecWords(r.allowance ?? 0)}</span>
                            </span>
                        ) : (
                            <span className="text-[11px] text-faint"><span aria-hidden="true">–</span><span className="sr-only">{withheldOf(r) ? 'Withheld' : 'None'}</span></span>
                        )}
                    </span>
                );
            },
        });
    }
    columns.push({
        key: 'amount', header: o.settled ? 'Payout' : 'Estimate', width: '128px', numeric: true,
        ...(o.editingShares ? {} : { phone: true }),
        render: (r) => {
            const withheld = withheldOf(r);
            const nothing = !known || withheld || (r.amount ?? 0) <= 0;
            return (
                <span data-testid="payout-amount" className={cx('text-[12px] font-semibold', nothing ? 'text-dim' : 'text-accent')}>
                    {need !== 'ok' ? <span className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-faint">{NO_FIGURE[need]}</span>
                        : withheld ? <span className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-faint" data-testid="payout-withheld">Withheld</span>
                            : auecWords(r.amount ?? 0)}
                </span>
            );
        },
    });
    if (o.showPaid) {
        columns.push({
            key: 'paid', header: <span className="sr-only">Paid</span>, width: '168px', align: 'end',
            render: (r) => <span data-testid="op-payout-state">{o.paidCell(r)}</span>,
        });
    }
    return columns;
}
