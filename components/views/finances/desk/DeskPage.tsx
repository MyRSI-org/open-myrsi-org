import React, { useEffect, useMemo, useState } from 'react';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useFinances } from '../../../../contexts/FinancesContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useNow } from '../../../../hooks/useNow';
import { withViewTransition } from '../../../../lib/motion';
import type { LedgerEntry, LedgerEntryPage, ReadyToSettleOp } from '../../../../types';
import { buildDeskView, deskVerbs, ledgerEntryTitle } from '../../../../lib/ledgerSourceLine';
import { ActionButton, FilterBar, Money, MonoLabel, StatusChip, TabStrip, type TabItem } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import type { FinancePageProps } from '../registry/types';
import { financeQuery, useFinanceRead } from '../useFinanceRead';
import { landDeskMember, landMy } from '../shell/land';
import { isKnownComplete } from '../../../../lib/listMeta';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { FINANCE_BODY, FINANCE_FRAME_SIDES, FINANCE_RAIL, FINANCE_SPLIT } from '../shell/financePages';
import apiService from '../../../../services/apiService';
import { OWN_RECORD_PERMISSION } from '../../../../lib/ownRecord';
import DeclineDialog from './DeclineDialog';
import DeskRail from './DeskRail';
import { DESK_GRID, DESK_GRID_PAYOUT, PendingRow, READY_GRID, RECEIVABLE_GRID, ReadyRow, ReceivableRow, Tick } from './DeskRows';
import {
    DESK_BANDS, DESK_BAND_WORDS, ageingBuckets, bandAllowed, buildDeskModel, claimedReceivables, firstBusyBand, ifConfirmed, membersTold,
    payoutGroups, waitingWords, type DeskBand,
} from './deskModel';
import { rowName, useDeskActions } from './useDeskActions';

/**
 * It leads with what waits on the viewer, counted, the oldest named; the bands follow the work: Deposits to match,
 * Withdrawals and Payouts to pay (payouts one group per operation, 1j's officer side), Awaiting payment, and Ready to
 * settle for a finance:manage holder. Rows are oldest first. Several rows of one band are confirmed with one gesture
 * and one question, each still its own call (useDeskActions). The rail says what to check in game, what confirming
 * does to the treasury and how old the work is. Each control on its own permission: Write off and Ready to settle are
 * finance:manage's (hidden otherwise), and a band chosen before a permission went is dropped with it.
 *
 * Laid out on the page's own width (FINANCE_SPLIT, the Treasury's split): the rail sits beside the bands from 64rem,
 * where the bands keep their wide rows, and holds its place while the rows scroll on a screen tall enough to show it
 * whole; under 64rem the rail follows the bands (its blocks side by side from 48rem), and a selection's Confirm carries
 * the Held before/after with it (a sticky bar on a phone). Past the 1480 cap the frame draws its sides.
 *
 * A read still landing draws a skeleton, a failed one says so with a retry; neither is ever drawn as 0.
 */
type Verdict = { kind: 'reject' | 'writeoff'; entry: LedgerEntry } | null;

const HEAD = 'hidden items-center gap-x-4 border-b border-line-2 bg-ground px-4 py-2.5 font-mono text-[9.5px] font-semibold uppercase tracking-[0.14em] text-faint md:px-6 @2xl/desk:grid';
/**
 * Beside the bands, the rail holds its place while a long band scrolls, so what confirming does stays in view as rows are
 * ticked; only on a screen tall enough (50rem) to show the rail whole, so its last block is never out of reach.
 */
const DESK_RAIL_HOLD = '@5xl/fin:[@media(min-height:50rem)]:sticky top-0';
/** How long the live mark stays beside the count after realtime brought more work. */
const LIVE_MS = 8_000;

/** A band's tab when its count could not be read: a faint mark, named in words for a screen reader and on hover. */
const NOT_COUNTED = (
    <span title="Not counted" data-desk-not-counted="">
        <i className="fa-solid fa-circle-question text-[10px] text-faint" aria-hidden="true" />
        <span className="sr-only">not counted</span>
    </span>
);

/** Under md the band tabs stand in a two-column grid, each on its own rule, never a ragged second line. */
const BANDS_PHONE = 'max-md:grid max-md:basis-full max-md:grid-cols-2';

/** A page less the rows just acted on: they leave at once, and their count with them, until the next read agrees. */
function withoutDone(page: LedgerEntryPage | null, done: ReadonlySet<string>): LedgerEntryPage | null {
    if (!page || done.size === 0) return page;
    const entries = page.entries.filter((e) => !done.has(e.id));
    return { ...page, entries, total: Math.max(entries.length, page.total - (page.entries.length - entries.length)) };
}

export default function DeskPage({ shell }: FinancePageProps) {
    const { treasuryPending, treasuryLedger, treasuryReceivables, treasuryReadyOps } = useFinances();
    const { currentUser, hasPermission } = useAuth();
    const { addToast } = useNotification();
    const fmt = useFormatDate();
    const now = useNow(60_000).getTime();
    const { operations } = useOperations();
    const { viewOperationDetails, openSettle } = useNavActions();
    const { members } = useMembers();
    const { can, accounts, operationName } = shell;
    const gate = useMemo(() => ({ approve: can.approve, manage: can.manage }), [can.approve, can.manage]);
    const actions = useDeskActions(shell.refresh);
    const { done } = actions;
    const ctx = useMemo(() => ({ operationName }), [operationName]);
    const my = useFinanceRead('finance_my', landMy, shell.refreshKey);
    const confirmers = my.read.status === 'ok' && my.read.data.confirmers.state === 'ok' ? my.read.data.confirmers.data : null;

    const position = shell.position.read.status === 'ok' ? shell.position.read.data : null;
    const positionLoading = shell.position.read.status === 'loading';
    const whole = useMemo(() => {
        const v = buildDeskView(treasuryPending, treasuryLedger);
        return done.size ? { ...v, entries: v.entries.filter((e) => !done.has(e.id)) } : v;
    }, [treasuryPending, treasuryLedger, done]);
    // A receivable written off leaves at once, and its count with it, until the next read agrees.
    const wholeReceivables = useMemo(() => withoutDone(treasuryReceivables, done), [treasuryReceivables, done]);
    // The focal count is always what waits on this viewer; the filter narrows the bands under it, never that.
    const wholeModel = useMemo(() => buildDeskModel(whole, position, wholeReceivables, treasuryReadyOps, gate), [whole, position, wholeReceivables, treasuryReadyOps, gate]);

    // The filter by member: its own read, filtered in SQL with its exact totals and meta (`finance_desk_member`), never
    // over the page above. Re-read whenever the bundle moves; a filter change is not a history entry.
    const [who, setWho] = useState<number | null>(null);
    const narrowed = who !== null;
    const forMember = useFinanceRead(narrowed ? financeQuery('finance_desk_member', { id: String(who) }) : null, landDeskMember, shell.refreshKey);
    const memberData = narrowed && forMember.read.status === 'ok' ? forMember.read.data : null;
    const whoName = narrowed ? members.find((m) => m.id === who)?.name ?? 'this member' : null;
    const view = useMemo(() => {
        if (!memberData) return whole;
        const v = buildDeskView(memberData.deskPending, []);
        return done.size ? { ...v, entries: v.entries.filter((e) => !done.has(e.id)) } : v;
    }, [memberData, whole, done]);
    const receivables = useMemo(() => (memberData ? withoutDone(memberData.deskReceivables, done) : wholeReceivables), [memberData, wholeReceivables, done]);
    // The position's sums are the whole desk's, so a cut member read counts its pending bands from nothing it holds: not counted.
    const model = useMemo(
        () => (memberData ? buildDeskModel(view, null, receivables, treasuryReadyOps, gate) : wholeModel),
        [memberData, view, receivables, treasuryReadyOps, gate, wholeModel],
    );
    // The page renders once the bundle settled (FinancesView), so a missing pending page with nothing else to go on is
    // a failed read, never "nothing waits".
    const pendingFailed = treasuryPending === null && whole.entries.length === 0;
    // Nothing waits anywhere: the focal line and the treasury under it say it all; no band, no rail.
    const clear = !pendingFailed && wholeModel.waiting === 0;

    // Realtime brought more work: a live mark beside the count for a few seconds (the count itself says how many).
    const [seen, setSeen] = useState<number | null>(wholeModel.waiting);
    const [arrival, setArrival] = useState(0);
    const [expired, setExpired] = useState(0);
    if (wholeModel.waiting !== seen) {
        if (wholeModel.waiting !== null && seen !== null && wholeModel.waiting > seen) setArrival((a) => a + 1);
        setSeen(wholeModel.waiting);
    }
    useEffect(() => {
        if (arrival === 0) return undefined;
        const t = window.setTimeout(() => setExpired(arrival), LIVE_MS);
        return () => window.clearTimeout(t);
    }, [arrival]);
    const live = arrival > expired;

    const [chosen, setChosen] = useState<DeskBand | null>(null);
    // Ready to settle is per operation, not per member: under the filter it is not a band.
    const bandShown = (b: DeskBand) => bandAllowed(b, gate) && !(narrowed && b === 'settle');
    // A band chosen earlier counts only while the viewer may still work it.
    const band: DeskBand = chosen && bandShown(chosen) ? chosen : firstBusyBand(model, narrowed ? { ...gate, manage: false } : gate);
    const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
    const pick = (b: DeskBand) => withViewTransition(() => { setChosen(b); setSelected(new Set()); });
    // A new filter opens on that member's first busy band, with nothing ticked from the rows it hid.
    const narrow = (id: number | null) => { setWho(id); setChosen(null); setSelected(new Set()); };
    const people = useMemo(() => [...members].sort((a, b) => a.name.localeCompare(b.name)).map((m) => ({ value: m.id, label: m.name })), [members]);
    const [verdict, setVerdict] = useState<Verdict>(null);

    const accountName = (id: number) => accounts.find((a) => a.id === id)?.name ?? null;
    const pendingBand = band === 'deposits' || band === 'withdrawals' || band === 'payouts';
    const bandEntries = pendingBand ? model.entries[band] : [];
    const chosenRows = bandEntries.filter((e) => selected.has(e.id));
    const scope = chosenRows.length > 0 ? chosenRows : bandEntries;
    const scopeAccounts = new Set(scope.map((e) => e.accountId));
    const handles = (only: boolean) => [...new Set(accounts.filter((a) => a.isActive && a.gameHandle && (!only || scopeAccounts.has(a.id))).map((a) => a.gameHandle as string))];
    const alts = handles(true).length > 0 ? handles(true) : handles(false);
    const claimFor = claimedReceivables(view.entries);
    // While a batch runs (or any chosen row is being written) Confirm waits: one press, one run.
    const confirmBusy = actions.running || chosenRows.some((e) => actions.busy.has(e.id));
    const carried = chosenRows.length > 0 ? ifConfirmed(chosenRows, position) : null;

    const select = (ids: string[], on: boolean) => setSelected((prev) => {
        const next = new Set(prev);
        for (const id of ids) if (on) next.add(id); else next.delete(id);
        return next;
    });
    const confirmSelected = async () => {
        if (confirmBusy) return;
        const refusedIds = await actions.approveMany(chosenRows);
        setSelected(new Set(refusedIds));
    };

    const stamps = band === 'receivables'
        ? (receivables?.entries ?? []).map((e) => e.createdAt)
        : band === 'settle' ? (treasuryReadyOps?.ops ?? []).map((o) => o.settleReadyAt) : bandEntries.map((e) => e.createdAt);
    // A band's count rides its tab while work waits there (amber: the work is the viewer's); none at zero. A count that
    // could not be read is a faint question mark named "not counted" (never a 0 for "could not tell"), so an empty band
    // and an unread one never look the same; the band itself says why when opened.
    const bandTabs: TabItem[] = DESK_BANDS.filter(bandShown).map((b) => {
        // While the member's read lands (or failed) a count would be the whole desk's: none is drawn.
        if (narrowed && !memberData) return { key: b, label: DESK_BAND_WORDS[b] };
        const n = model.counts[b];
        if (n === null || n === undefined) return { key: b, label: DESK_BAND_WORDS[b], badge: NOT_COUNTED };
        return n > 0 ? { key: b, label: DESK_BAND_WORDS[b], badge: n, tone: 'warn' as const } : { key: b, label: DESK_BAND_WORDS[b] };
    });
    const confirmLabel = `Confirm selected · ${chosenRows.length}`;
    const opOf = (id: string) => operations.find((o) => o.id === id);
    // Lane 7: Settle is the operation's own page (`?view=operation-settle`). The op as the board lists it, else read through
    // the operation's own gate (the same read its address uses); one that cannot be opened says so here.
    const openSettlePage = async (op: ReadyToSettleOp) => {
        const listed = opOf(op.id);
        if (listed) { openSettle(listed); return; }
        try {
            const row: unknown = await apiService.getOperation(op.id);
            if (row && typeof row === 'object' && (row as { id?: unknown }).id === op.id) { openSettle(row as Parameters<typeof openSettle>[0]); return; }
            addToast('That operation could not be opened', null, '', { variant: 'error', description: 'It may no longer exist, or it is outside what you can see.' });
        } catch {
            addToast('That operation could not be opened', null, '', { variant: 'error', description: 'The server did not answer. Try again.' });
        }
    };

    const row = (e: LedgerEntry, i: number) => (
        <PendingRow
            key={e.id}
            entry={e}
            index={i}
            accountName={accountName(e.accountId)}
            selected={selected.has(e.id)}
            onSelect={(on) => select([e.id], on)}
            busy={actions.busy.has(e.id)}
            leaving={actions.leaving.has(e.id)}
            refused={actions.refused.get(e.id)}
            onApprove={() => actions.approveOne(e)}
            onReject={() => setVerdict({ kind: 'reject', entry: e })}
            now={now}
            fmt={fmt}
            ctx={ctx}
        />
    );
    const allOf = (ids: string[]) => ids.length > 0 && ids.every((id) => selected.has(id));
    const cappedLine = (shown: number) => model.capped[band] && model.counts[band] !== null && (
        <p className="px-4 py-3 font-mono text-[11px] text-mute md:px-6" data-testid="desk-capped">
            Showing {shown.toLocaleString('en-GB')} of {(model.counts[band] as number).toLocaleString('en-GB')}.
        </p>
    );
    // The filtered read's own meta. A window that came back full, or a meta that did not land, is never "that's everything".
    const memberMeta = memberData ? (band === 'receivables' ? memberData.deskReceivablesMeta : memberData.deskPendingMeta) : null;
    const memberPage = memberData ? (band === 'receivables' ? memberData.deskReceivables : memberData.deskPending) : null;
    const memberLine = memberData && memberPage && !isKnownComplete(memberMeta) && (
        <p className="px-4 py-3 font-mono text-[11px] text-mute md:px-6" data-testid="desk-member-partial">
            {memberMeta && memberPage.total > memberMeta.returned
                ? `Showing the oldest ${memberMeta.returned.toLocaleString('en-GB')} of ${memberPage.total.toLocaleString('en-GB')} for ${whoName}.`
                : `There may be more for ${whoName}.`}
        </p>
    );
    const empty = (line: string) => <p className="px-4 py-8 text-[14px] font-semibold text-ink md:px-6" data-testid="desk-band-empty">{narrowed ? line.replace(/\.$/, ` for ${whoName}.`) : line}</p>;
    const failed = (what: string) => <div className="px-4 py-6 md:px-6"><Unavailable what={what} onRetry={shell.refresh} /></div>;
    // What the selection does to Held, beside its Confirm whenever the rail is not beside the bands.
    const heldMove = carried && (
        <span className="inline-flex items-baseline gap-1.5 font-mono text-[11px] text-mute @5xl/fin:hidden" data-testid="desk-held-move">
            Held <Money amount={carried.heldBefore} size="inline" tone="mute" unit={false} />
            <span aria-hidden="true">→</span><span className="sr-only">to</span>
            <Money amount={carried.heldAfter} size="inline" tone="ink" unit={false} />
        </span>
    );
    const whoConfirms = confirmers !== null && confirmers > 0
        ? (confirmers === 1 ? '1 person can confirm' : `${confirmers.toLocaleString('en-GB')} people can confirm`)
        : null;

    return (
        <div className="@container/fin flex-1 min-h-0 overflow-y-auto overscroll-contain" data-finance-page="desk">
            <div className={cx("grid min-h-full grid-cols-1", FINANCE_BODY, FINANCE_FRAME_SIDES, !clear && FINANCE_SPLIT)} data-finance-frame="">
                <div className="@container/desk min-w-0 flex flex-col" data-finance-main="">
                    {/* The focal point: what waits on this viewer, counted, the oldest named. */}
                    <section aria-label="Waiting on you" className="animate-rise flex flex-wrap items-end gap-x-8 gap-y-3 border-b border-line-2 px-4 py-6 md:px-6" data-testid="desk-focal">
                        {wholeModel.waiting === null ? (
                            positionLoading
                                ? <BlockSkeleton rows={2} label="Loading the desk" className="w-64" />
                                : <Unavailable what="everything waiting on the desk" onRetry={shell.refresh} />
                        ) : clear ? (
                            <div className="min-w-0">
                                <p className="text-[20px] font-semibold text-ink" data-testid="desk-clear">Nothing is waiting on you.</p>
                                <p className="mt-2 flex flex-wrap items-baseline gap-x-5 gap-y-1 text-[12.5px] text-mute">
                                    {position?.held.state === 'ok' && position.available.state === 'ok' && (
                                        <>
                                            <span className="inline-flex items-baseline gap-2">Held <Money amount={position.held.data.total} size="row" tone="ink" /></span>
                                            <span className="inline-flex items-baseline gap-2">Available <Money amount={position.available.data} size="row" tone="ok" /></span>
                                        </>
                                    )}
                                    {whoConfirms && <span className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-faint" data-testid="desk-confirmers">{whoConfirms}</span>}
                                </p>
                                <ActionButton
                                    variant="link"
                                    onClick={() => shell.open('ledger')}
                                    className="mt-4 font-mono text-[11px] uppercase tracking-[0.12em] max-md:min-h-11"
                                    trailing={<i className="fa-solid fa-arrow-right text-[9px]" aria-hidden="true" />}
                                    data-testid="desk-to-ledger"
                                >
                                    Ledger
                                </ActionButton>
                            </div>
                        ) : (
                            <div className="min-w-0">
                                <MonoLabel as="div" size="xs" weight="bold" tone="ink" className="tracking-[0.14em]">Waiting on you</MonoLabel>
                                <div className="mt-1.5 flex flex-wrap items-baseline gap-x-4 gap-y-1">
                                    <span className="font-mono text-[44px] font-bold leading-none tracking-[-0.03em] text-accent tabular-nums sm:text-[52px]" data-testid="desk-waiting">{wholeModel.waiting.toLocaleString('en-GB')}</span>
                                    {live && <StatusChip word="Live" dot live size="sm" className="self-center" data-testid="desk-live" />}
                                    {wholeModel.oldest && (
                                        <span className="text-[13px] text-mute" data-testid="desk-oldest">
                                            Oldest {fmt.date(wholeModel.oldest)} · <span className={cx('font-semibold', Date.parse(wholeModel.oldest) < now - 7 * 86_400_000 ? 'text-risk' : 'text-warn')}>{waitingWords(wholeModel.oldest, now)}</span>
                                        </span>
                                    )}
                                </div>
                            </div>
                        )}
                        {!clear && whoConfirms && (
                            <p className="ml-auto font-mono text-[10.5px] uppercase tracking-[0.12em] text-faint" data-testid="desk-confirmers">{whoConfirms}</p>
                        )}
                    </section>

                    {/* The bands are the desk's page tabs: each counted while work waits there, the one you are on
                           underlined; on a phone they stand two to a row, each on its own rule, and never scroll. The selection's one
                           gesture stays in this header.  */}
                    {!clear && (
                        <div className="flex flex-wrap items-end gap-x-3 gap-y-2 border-b border-line-2 px-4 pt-2 md:px-6" data-desk-bands="">
                            <TabStrip aria-label="Desk bands" ruled={false} className={cx('min-w-0 flex-1', BANDS_PHONE)} items={bandTabs} value={band} onChange={(k) => pick(k as DeskBand)} />
                            {chosenRows.length > 0 && (
                                <div className="hidden basis-full flex-wrap items-center justify-end gap-x-4 gap-y-2 pb-2 @2xl/desk:flex @3xl/desk:basis-auto">
                                    {heldMove}
                                    <ActionButton variant="primary" size="sm" onClick={() => { void confirmSelected(); }} loading={confirmBusy} icon={<i className="fa-solid fa-check-double text-[10px]" aria-hidden="true" />} data-testid="desk-confirm-selected">
                                        {confirmLabel}
                                    </ActionButton>
                                </div>
                            )}
                        </div>
                    )}

                    {!clear && (
                        <div className="border-b border-line-2 px-4 py-2.5 md:px-6" data-testid="desk-filter">
                            <FilterBar
                                label="Filter the desk"
                                facets={[{ key: 'who', name: 'Who', icon: 'fa-user', anyLabel: 'Anyone', value: who, options: people, onChange: (v) => narrow(typeof v === 'number' ? v : null) }]}
                                onClearAll={() => narrow(null)}
                            />
                        </div>
                    )}

                    <section aria-label={DESK_BAND_WORDS[band]} className="flex-1" data-desk-band={band}>
                        {clear ? null : narrowed && forMember.read.status === 'loading' ? (
                            <div className="px-4 py-6 md:px-6"><BlockSkeleton rows={3} label={`Loading what waits for ${whoName}`} /></div>
                        ) : narrowed && forMember.read.status === 'error' ? (
                            <div className="px-4 py-6 md:px-6"><Unavailable what={`what waits for ${whoName}`} onRetry={forMember.retry} /></div>
                        ) : pendingBand ? (
                            pendingFailed && !memberData ? failed('the entries waiting on the desk') : bandEntries.length === 0 ? empty(band === 'deposits' ? 'No deposits to match.' : band === 'withdrawals' ? 'No withdrawals to pay.' : 'No payouts to send.') : (
                                <>
                                    <div aria-hidden={band === 'payouts' || undefined} className={cx(HEAD, band === 'payouts' ? DESK_GRID_PAYOUT : DESK_GRID)}>
                                        {band === 'payouts' ? <span /> : (
                                            <Tick checked={allOf(bandEntries.map((e) => e.id))} onChange={(on) => select(bandEntries.map((e) => e.id), on)} label={`Select every ${DESK_BAND_WORDS[band].toLowerCase()} row`} />
                                        )}
                                        {band !== 'payouts' && <span>{band === 'deposits' ? 'Reference' : 'Account'}</span>}
                                        <span>{band === 'payouts' ? 'Who' : 'Who & what for'}</span>
                                        <span className="text-right">Amount</span>
                                        <span className="hidden @3xl/desk:block">Waiting</span>
                                        <span className="text-right">Decision</span>
                                    </div>
                                    {band === 'payouts' ? (
                                        payoutGroups(bandEntries, position, operationName).map((grp) => ({ ...grp, account: accountName(grp.entries[0].accountId) })).map((g) => {
                                            const ids = g.entries.map((e) => e.id);
                                            return (
                                                <div key={g.key} data-payout-group={g.key}>
                                                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line-2 bg-panel-2 px-4 py-2.5 md:px-6">
                                                        <Tick checked={allOf(ids)} onChange={(on) => select(ids, on)} label={`Select every payout for ${g.name}`}>
                                                            <span aria-hidden="true" className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-mute">Select all</span>
                                                        </Tick>
                                                        <span className="min-w-40 flex-1 truncate text-[13px] font-semibold text-ink">{g.name}{g.account && <span className="ml-2 font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-faint">From {g.account}</span>}</span>
                                                        <MonoLabel size="xs" tone="mute" className="tracking-[0.12em]">Owed · {g.entries.length === 1 ? '1 person' : `${g.entries.length} people`}</MonoLabel>
                                                        <Money amount={g.total} size="row" tone="ink" />
                                                    </div>
                                                    {g.entries.map(row)}
                                                </div>
                                            );
                                        })
                                    ) : bandEntries.map(row)}
                                    {cappedLine(bandEntries.length)}
                                    {memberLine}
                                </>
                            )
                        ) : band === 'receivables' ? (
                            receivables === null ? failed('what is awaiting payment')
                                : receivables.entries.length === 0 ? empty('Nothing is awaiting payment.') : (
                                    <>
                                        <div aria-hidden="true" className={cx(HEAD, RECEIVABLE_GRID)}>
                                            <span>What for</span><span className="text-right">Amount</span><span>Waiting</span><span className="text-right">Decision</span>
                                        </div>
                                        {receivables.entries.map((e, i) => (
                                            <ReceivableRow
                                                key={e.id}
                                                entry={e}
                                                index={i}
                                                claimWaiting={claimFor.has(e.id)}
                                                busy={actions.busy.has(e.id)}
                                                leaving={actions.leaving.has(e.id)}
                                                canWriteOff={can.manage && (e.category !== 'fine' || e.counterpartyUserId !== (currentUser?.id ?? null) || hasPermission(OWN_RECORD_PERMISSION))}
                                                onMarkPaid={() => { void actions.markReceivablePaid(e); }}
                                                onWriteOff={() => setVerdict({ kind: 'writeoff', entry: e })}
                                                now={now}
                                                fmt={fmt}
                                                ctx={ctx}
                                            />
                                        ))}
                                        {cappedLine(receivables.entries.length)}
                                        {memberLine}
                                    </>
                                )
                        ) : treasuryReadyOps === null ? failed('the operations ready to settle')
                            : treasuryReadyOps.ops.length === 0 ? empty('No operations to settle.') : (
                                <>
                                    <div aria-hidden="true" className={cx(HEAD, READY_GRID)}>
                                        <span>Operation</span><span className="text-right">Earned</span><span className="text-right">Costs</span><span>Waiting</span><span />
                                    </div>
                                    {treasuryReadyOps.ops.map((op, i) => {
                                        const listed = opOf(op.id);
                                        return (
                                            <ReadyRow
                                                key={op.id}
                                                op={op}
                                                index={i}
                                                onSettle={() => { void openSettlePage(op); }}
                                                onOpenOp={listed ? () => viewOperationDetails(listed, 'debrief') : undefined}
                                                now={now}
                                                fmt={fmt}
                                            />
                                        );
                                    })}
                                    {cappedLine(treasuryReadyOps.ops.length)}
                                </>
                            )}
                    </section>

                    {chosenRows.length > 0 && (
                        <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line bg-chrome/95 px-4 py-3 pb-[max(0.75rem,var(--bar-inset-bottom))] backdrop-blur-sm @2xl/desk:hidden" data-testid="desk-confirm-bar">
                            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <span className="font-mono text-[11px] uppercase tracking-[0.1em] text-mute">{chosenRows.length} selected</span>
                                {heldMove}
                            </span>
                            <ActionButton variant="primary" className="min-h-11" onClick={() => { void confirmSelected(); }} loading={confirmBusy} icon={<i className="fa-solid fa-check-double text-[10px]" aria-hidden="true" />}>
                                {confirmLabel}
                            </ActionButton>
                        </div>
                    )}
                </div>

                {!clear && (
                    <aside aria-label="Desk rail" className={FINANCE_RAIL}>
                        <DeskRail
                            className={DESK_RAIL_HOLD}
                            band={band}
                            alts={alts}
                            canWriteOff={can.manage}
                            scope={scope}
                            scopeAll={chosenRows.length === 0}
                            scopeCapped={model.capped[band]}
                            position={position}
                            positionLoading={positionLoading}
                            onRetry={shell.position.retry}
                            told={membersTold(scope, currentUser?.id ?? null)}
                            ageing={stamps.length > 0 ? ageingBuckets(stamps, now) : null}
                        />
                    </aside>
                )}
            </div>

            {verdict?.kind === 'reject' && (() => {
                const e = verdict.entry;
                const verbs = deskVerbs(e);
                return (
                    <DeclineDialog
                        key={e.id}
                        title={verbs.declineTitle}
                        subtitle={rowName(e).replace(/ \(.*\)$/, '')}
                        amount={Math.abs(e.amount)}
                        placeholder={verbs.declinePlaceholder}
                        action={verbs.reject}
                        onClose={() => setVerdict(null)}
                        onSubmit={(reason) => actions.reject(e, reason)}
                    />
                );
            })()}
            {verdict?.kind === 'writeoff' && can.manage && (
                <DeclineDialog
                    key={verdict.entry.id}
                    title="Write off"
                    subtitle={ledgerEntryTitle(verdict.entry, ctx)}
                    amount={Math.abs(verdict.entry.amount)}
                    placeholder="Why it is not coming"
                    action="Write off"
                    required
                    onClose={() => setVerdict(null)}
                    onSubmit={(reason) => actions.writeOff(verdict.entry, reason)}
                />
            )}
        </div>
    );
}
