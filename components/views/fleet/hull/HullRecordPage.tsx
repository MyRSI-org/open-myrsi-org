import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FleetBerthsView, FleetBookingView, FleetHull, FleetHullEventView, FleetHullRecordView, FleetLoanView } from '../../../../types';
import { coverDateOf, coverStateOn } from '../../../../lib/fleet/condition';
import { ActionButton, Chip, MemberChip, MonoLabel, PageBar, Popover, StatusChip, type PageCrumb } from '../../../shared/ui';
import CursorPager from '../../../shared/CursorPager';
import PageTop from '../../../shared/PageTop';
import { cursorPaged, useRecordPages } from '../../../shared/recordPages';
import { cx } from '../../../shared/ui/surface/cx';
import AutoField from '../../../shared/ui/surface/AutoField';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import apiService from '../../../../services/apiService';
import { fleetQuery, useFleetRead } from '../useFleetRead';
import { berthLabel, landBerths, landHull } from '../fleetReads';
import { ageWords, conditionWord, coverDate, eventSentence, hullTitle, isoDay, modelLine, opLabel, RUNG } from '../fleetModel';
import { useFleetTime } from '../fleetTime';
import { useFleetPaint } from '../useFleetPaint';
import { paintRecord } from './hullPaint';
import { useOpenOperation } from '../useOpenOperation';
import { BlockSkeleton, HullImage, Unavailable } from '../shell/states';
import ClaimLadder from '../ladder/ClaimLadder';
import {
    AskDialog, BerthDialog, BookDialog, ClaimDialog, ConditionDialog, RaiseRepairDialog, RequestDialog, ReserveDialog, RetireDialog,
    type DialogProps, type HullDialogKind,
} from './HullDialogs';
import type { FleetShellApi } from '../shell/FleetShell';
import { FLEET_BODY } from '../shell/fleetPages';
import { ExtendDialog, LendDialog, NameBorrowerDialog, ReturnDialog } from '../loans/LoanDialogs';
import { AboardBand, ClaimBand, LoanBand } from './HullBands';
import HeldRepair from './HeldRepair';
import { withdrawQuestion } from '../maintenance/repairModel';
import { holdDrawnRelation, liveTargetsOf } from '../../../../lib/support/drawnRelation';
import SectionHead from '../../../shared/ui/surface/SectionHead';

/** The history's keyset: the page after the line created at `before` (and `beforeId` on a tie). */
type HistoryCursor = { before: string; beforeId: number };

/**
 * A hull's record, `?view=fleet&hull=<id>`; one airframe, one history.
 *
 * The ship is the hero: its catalogue picture, its name and star, its condition and claim level, the model's specs and
 * its owner, then where it is (berth), its cover, how many operations it flew. Below: what stands against it now
 * (COMMITTED), its loadout notes, and the signed history, newest first.
 *
 * The rail ("What you can do") holds only what the server's `can` says this viewer may do (hidden, never greyed): the owner
 * changes the claim level, the condition, the berth, the cover, the markers, the name and notes, reserves it, retires it;
 * fleet staff request a booking or ask to pledge, report damage and move the berth (the owner is told). Lend it (Loan out
 * or org-owned, where `can.lend` says) and Record the return (an issued loan) join the rail; the loan band (HullBands.tsx)
 * draws the open loan as the read sends it (in full to the owner, the borrower and staff, else "On loan"), with Nudge and
 * Extend the loan on their flags, and a carried loan's one question, "Who has this, and when is it due?", with Name them
 * and It's back; the claim band a destroyed hull's open claim with Settle now. A borrower holds no owner's flag and no loan
 * flag, so they see the record with no control of the owner's. The history reads the loan, repair and claim lines in words.
 * The Lent out switch is gone: Lend it replaces it. The repair band (HullBands.tsx) draws the live repair to anyone who may
 * open the hull; the rail gains Report damage (the owner, the open loan's borrower) or Raise a repair (fleet staff), on
 * `can.raiseRepair`; the member who holds the job works it there (HeldRepair.tsx, on the read's `repairJob`); Set the
 * condition offers Flyable and the claim dialog the Private rung only on `can.markFlyable` and `can.setPrivate` (never over
 * a live repair: REPAIR_OPEN). The weighty ones are cards with their consequence from data in hand (the bookings that
 * stand, the berth's count); the small ones are a compact list under them. Under 1100px the lead actions sit under the
 * header, the rest in More. The name and the star in the header, the berth and the cover as picks in the header's facts,
 * the loadout notes in their band, each saving itself and sending only its own column. Every act paints at once
 * (useFleetPaint over the kit's usePendingAct) and the record is read once after it; a refusal takes the paint back and
 * says the server's words where it was made (the header, the booking's row, the open dialog). No success toast: the record
 * is the answer. Retire, a loan's return and a repair stay questions in their dialogs. A bookings read that failed is never
 * "nothing stands": Remove is withheld and the words say so.
 *
 * One 404 for a hull that is missing, another org's, private and not yours, or retired and not yours: the read says
 * null for each, and the page says the same line for each.
 */
export default function HullRecordPage({ hullId, shell }: { hullId: number; shell: FleetShellApi }) {
    const read = useFleetRead(fleetQuery('fleet_hull', { id: hullId }), landHull);
    const [dialog, setDialog] = useState<HullDialogKind | null>(null);
    const [loanDialog, setLoanDialog] = useState<'lend' | 'return' | 'extend' | 'name' | null>(null);
    const [ladder, setLadder] = useState(false);
    const [nowMs] = useState(() => Date.now());
    const todayIso = isoDay(nowMs);
    const readRecord = read.state.status === 'ok' ? read.state.data : null;
    // The history pages on the kit Pager: page 1 is the record's own, an older page reads the record again past the last
    // line shown (the server's keyset). The pages are anchored to the first-page row they were read under: a reload that
    // moves page 1 starts again from it (a new event shifts the boundary, so the old pages would skip a row).
    const firstHistory = readRecord && readRecord.history.status === 'ok' ? readRecord.history : null;
    const historyAnchor = firstHistory ? firstHistory.rows[0]?.id ?? null : undefined;
    const history = useRecordPages<FleetHullEventView, HistoryCursor>(firstHistory, async (cursor) => {
        const page = landHull(await apiService.getStateSubset(fleetQuery('fleet_hull', { id: hullId, before: cursor.before, beforeId: cursor.beforeId })));
        if (!page || page.history.status !== 'ok') throw new Error('fleet_hull: the older history was not read');
        return page.history;
    }, historyAnchor);
    const historyHeadRef = useRef<HTMLHeadingElement>(null);
    // The berths read, only when this viewer may move the hull (the rail says how full its berth is; the pick counts each).
    const berths = useFleetRead(readRecord?.can.reportOrMove ? 'fleet_berths' : null, landBerths);
    // A move (the pick, the berth dialog, a return to a berth) changes two berths' counts: they are read again once it lands.
    const reloadBerths = berths.reload;
    const landed = useCallback((action: string) => { if (BERTH_ACTS.has(action)) reloadBerths(); }, [reloadBerths]);
    const fp = useFleetPaint(read.state, read.reload, 'return', landed);
    const { rpcAction } = useData();
    const { confirm } = useNotification();
    const [berthWarning, setBerthWarning] = useState<string | null>(null);
    const berthPickId = useId();
    const time = useFleetTime();
    const openOp = useOpenOperation();

    // The record as drawn: the read with the acts in flight painted over it, until the read after them lands.
    const record = useMemo(() => (readRecord ? paintRecord(readRecord, fp.pending) : null), [readRecord, fp.pending]);
    const hull = record?.hull ?? null;
    // The relation this page is drawn with, held while it is on screen for a picture's filing (only ever narrowing): its
    // rung on the claim ladder as drawn, whether the loan block named a partner org, and the operations it named.
    const drawnHull = useMemo((): string | null => {
        if (!record) return null;
        const fullLoan = record.loan?.status === 'ok' && record.loan.loan && 'id' in record.loan.loan ? record.loan.loan : null;
        const manage = shell.has('fleet:manage');
        const own = record.hull.mine || (record.hull.orgOwned && manage);
        const tie = own ? 'owner' : fullLoan && !manage ? 'borrower' : record.hull.loadoutNotes !== undefined ? 'notes' : 'listed';
        const named = [
            ...(record.committed.status === 'ok' ? record.committed.rows.map((b) => b.operation) : []),
            ...(record.history.status === 'ok' ? record.history.rows.map((r) => r.operation) : []),
            ...history.readRows.map((r) => r.operation),
        ];
        const reads = liveTargetsOf(named.flatMap((o) => (o && o.visible ? [{ kind: 'operation', id: o.id }] : [])));
        return `${tie}|${fullLoan?.borrowerLabel != null ? 'partner' : ''}|${reads.join(' ')}`;
    }, [record, history.readRows, shell]);
    useEffect(() => {
        if (drawnHull === null) return undefined;
        const [tie, partner, reads] = drawnHull.split('|');
        return holdDrawnRelation('hull', hullId, { tie, ...(partner === 'partner' ? { partner: true } : {}), reads: reads === '' ? [] : reads.split(' ') });
    }, [hullId, drawnHull]);
    const title = hull ? hullTitle(hull) : null;
    // The owner who came from My hangar (or by a link to their own hull) reads Fleet › My hangar › NAME. The crumb
    // back is the page the record was opened from, as the header names it.
    const viaHangar = !!hull?.mine && shell.has('fleet:manage_own') && (shell.from === 'hangar' || !shell.from || !shell.has('fleet:view'));
    const crumbs: PageCrumb[] = viaHangar
        ? [{ label: 'Fleet', onClick: () => shell.open(null) }, { label: 'My hangar', onClick: () => shell.open('hangar') }, { label: title ?? 'Hull' }]
        : shell.has('fleet:view')
            ? [{ label: 'Fleet', onClick: () => shell.open(null) }, { label: 'Hulls', onClick: () => shell.open('hulls') }, { label: title ?? 'Hull' }]
            : [{ label: 'Fleet', onClick: () => shell.open(null) }, { label: title ?? 'Hull' }];

    // The hull number rides the bar's right, so it stays on the crumb row at phone width. Once the record draws its own
    // title (the h1 below), the bar names no heading; while it loads, is missing or cannot be read, or while its title is
    // the owner's name field, the bar's last crumb is the page's one h1.
    const barWith = (heading: boolean) => <PageBar icon="fa-rocket" crumbs={crumbs} heading={heading} actions={<span className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-faint"><span className="max-sm:hidden">Hull </span>#{hullId}</span>} />;
    const bar = barWith(true);

    if (read.state.status === 'loading') {
        return <>{bar}<div className={`px-4 py-6 md:px-6 ${FLEET_BODY}`}><BlockSkeleton rows={7} label="Loading the hull" /></div></>;
    }
    if (read.state.status === 'missing') {
        return (
            <>{bar}
                <div className={`px-4 py-14 md:px-6 ${FLEET_BODY}`} data-testid="hull-missing">
                    <p className="text-[16px] font-semibold text-ink">That hull could not be opened.</p>
                    <ActionButton variant="ghost" size="sm" className="mt-5 max-md:min-h-11" onClick={() => shell.open(null)}>Back to Fleet</ActionButton>
                </div>
            </>
        );
    }
    if (!record || !hull) {
        return <>{bar}<div className={`px-4 py-10 md:px-6 ${FLEET_BODY}`}><Unavailable what="this hull" onRetry={read.reload} /></div></>;
    }

    const can = record.can;
    const committed = record.committed.status === 'ok' ? record.committed.rows : [];
    // Null: the bookings could not be read, so nothing is claimed about them.
    const standing = record.committed.status === 'ok' ? committed.length : null;
    const historyRows = record.history.status === 'ok' ? history.rows : [];

    // The act that paints nothing and is in flight (its button spins): a loan's, a claim's settlement, a dialog's.
    const busy = [...fp.pending.keys()].find((k) => k.startsWith('act:'))?.slice(4) ?? null;
    const update = (updates: Record<string, unknown>) => rpcAction('fleet:update_hull', { userShipId: hull.id, updates }).then(() => { read.reload(); });
    const moveBerth = (berthId: number | null, rows: FleetBerthsView['berths']) => {
        const row = berthId === null || rows.status !== 'ok' ? null : rows.rows.find((b) => b.id === berthId) ?? null;
        setBerthWarning(null);
        void fp.paint('fleet:move_berth', { userShipId: hull.id, berthId }, row ? { id: row.id, name: row.name, site: row.site ?? null } : null)
            .then((res) => setBerthWarning(res.ok ? res.warning ?? null : null));
    };
    const headRefusals = HEAD_ACTS.flatMap(([field, what]) => { const w = fp.refusals.get(`hull:${hull.id}:${field}`); return w ? [`${what} ${w}`] : []; });
    const remove = async () => {
        const ok = await confirm({ title: `Remove ${title}`, message: 'It leaves the register as if it was never added.', confirmText: 'Remove', variant: 'danger' });
        if (!ok) return;
        if (await fp.bandRun('fleet:remove_ship', { userShipId: hull.id }, 'Removed.')) shell.open(shell.has('fleet:manage_own') ? 'hangar' : null);
    };

    const withdrawRepair = async (repairId: string) => {
        if (await confirm(withdrawQuestion(hull))) await fp.bandRun('fleet:withdraw_repair', { repairId }, 'Repair withdrawn.');
    };

    // The open loan as this viewer reads it in full (the owner, its borrower, fleet staff); "On loan" alone carries no acts.
    const loan: FleetLoanView | null = record.loan?.status === 'ok' && record.loan.loan && 'id' in record.loan.loan ? record.loan.loan : null;
    // Raise a repair is fleet staff's word for it; the owner and the open loan's borrower report damage.
    const staffRaise = shell.has('fleet:manage') && !hull.mine && !(loan !== null && loan.borrowerId !== null && loan.borrowerId === shell.meId);
    const berthsView = berths.state.status === 'ok' ? berths.state.data : null;
    const berthRows = can.reportOrMove && berthsView && berthsView.berths.status === 'ok' && record.berth.status === 'ok' ? berthsView.berths : null;
    const actions = railActions(record, standing, berthsView, (k) => setDialog(k), {
        raiseLabel: staffRaise ? 'Raise a repair' : 'Report damage',
        // Move berth is the header's pick; with the berths unread, its dialog reads them itself.
        moveBerth: () => { const pick = document.getElementById(berthPickId); if (pick) { pick.scrollIntoView?.({ block: 'center', behavior: 'smooth' }); pick.focus(); } else setDialog('berth'); },
        toggleStorage: () => { void fp.paint('fleet:set_markers', { userShipId: hull.id, inStorage: !hull.inStorage }); },
        lend: () => setLoanDialog('lend'),
        recordReturn: loan && loan.source === 'issued' ? () => setLoanDialog('return') : null,
    });
    // Removable only while its whole history is the one line it was added with (page 1, nothing older).
    const removable = can.edit && hull.mine && record.history.status === 'ok' && record.history.rows.length <= 1 && record.history.next === null && standing === 0;
    const cards = actions.filter((a) => !a.compact);
    const quick = actions.filter((a) => a.compact);
    const closeDialog = () => { setDialog(null); setLoanDialog(null); fp.dialogClosed(); };
    const dialogProps: DialogProps = { hull, standing, busy: busy !== null, onClose: closeDialog, run: fp.run, refusal: fp.dialogRefusal, can: { markFlyable: can.markFlyable, setPrivate: can.setPrivate } };
    // The claim level, the condition and a berth moved by its dialog paint and close at once; a refusal is said in the
    // header, where the paint was.
    const paintingProps: DialogProps = { ...dialogProps, run: fp.paintNow, refusal: null };

    return (
        <>
            {barWith(can.edit)}
            <div className="flex-1 min-h-0 overflow-y-auto" data-testid="hull-record" data-hull={hull.id}>
                <div className={`grid min-[1100px]:grid-cols-[minmax(0,1fr)_300px] min-h-full ${FLEET_BODY}`} data-fleet-body="">
                    <div className="min-w-0 flex flex-col">
                        <Header record={record} todayIso={todayIso} time={time} onLadder={() => setLadder(true)}
                            name={can.edit ? (
                                <AutoField label="Name" record={hull.id} value={hull.name ?? ''} maxLength={60} placeholder={hull.ship?.name ?? 'Your ship'} send={(v) => update({ customName: v.trim() || null })}
                                    className={NAME_FIELD} />
                            ) : null}
                            star={can.edit ? (
                                <button type="button" role="switch" aria-checked={hull.isPrimary} aria-label="Your primary hull" data-testid="hull-primary"
                                    onClick={() => { void fp.paint('fleet:update_hull', { userShipId: hull.id, updates: { isPrimary: !hull.isPrimary } }); }}
                                    className="grid size-8 place-items-center rounded-md text-accent transition-colors duration-150 hover:bg-ghost max-md:size-11 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line">
                                    <i className={cx(hull.isPrimary ? 'fa-solid' : 'fa-regular', 'fa-star text-[16px]')} aria-hidden="true" />
                                </button>
                            ) : null}
                            berth={berthRows && berthRows.status === 'ok' ? (
                                <FactSelect id={berthPickId} label="Berthed" value={hull.berthId === null ? 'none' : String(hull.berthId)} testId="hull-berth-pick"
                                    onChange={(v) => moveBerth(v === 'none' ? null : Number(v), berthRows)}
                                    options={[...berthRows.rows.map((b) => ({ value: String(b.id), label: `${berthLabel(b)} · ${b.occupants} of ${b.capacity}` })), { value: 'none', label: 'Somewhere else' }]} />
                            ) : null}
                            cover={can.edit ? <CoverPick key={hull.id} hull={hull} onPick={(lti, coverUntil) => fp.paint('fleet:set_cover', { userShipId: hull.id, lti, coverUntil }).then((res) => res.ok)} /> : null}
                            lines={(headRefusals.length > 0 || berthWarning) ? (
                                <div className="mt-3 flex flex-col gap-1.5">
                                    {headRefusals.map((w) => (
                                        <p key={w} role="alert" className="flex items-start gap-1.5 text-[12.5px] text-risk" data-testid="hull-refusal">
                                            <i className="fa-solid fa-circle-exclamation mt-[3px] text-[11px]" aria-hidden="true" />
                                            <span className="min-w-0 wrap-break-word">{w}</span>
                                        </p>
                                    ))}
                                    {berthWarning && <p role="status" className="text-[12.5px] text-warn" data-testid="hull-berth-warning">{berthWarning}</p>}
                                </div>
                            ) : null} />
                        {(actions.length > 0 || can.retire) && (
                            <div className="min-[1100px]:hidden px-4 md:px-6 py-3 border-b border-line-2">
                                <ActionRow actions={actions} retire={can.retire ? () => setDialog('retire') : null} remove={removable ? () => { void remove(); } : null} />
                            </div>
                        )}
                        <LoanBand record={record} tends={shell.has('fleet:manage_own')} busy={busy} run={fp.bandRun} onDialog={setLoanDialog} onRetry={read.reload} />
                        <HeldRepair record={record} shell={shell} nowMs={nowMs} busy={busy === 'fleet:withdraw_repair'} onReload={read.reload} onWithdraw={(id) => { void withdrawRepair(id); }} />
                        <AboardBand record={record} onRetry={read.reload} />
                        <ClaimBand record={record} nowMs={nowMs} busy={busy === 'fleet:settle_claim'} onRetry={read.reload}
                            onSettle={() => { void fp.bandRun('fleet:settle_claim', { userShipId: hull.id }, `Claim settled. ${title} is flyable.`); }} />
                        <Committed record={record} rows={committed} time={time} onOpenOp={openOp} refusalOf={(id) => fp.refusals.get(`booking:${id}`) ?? null}
                            onAnswer={(b, approve) => { void fp.paint('fleet:answer_booking', { bookingId: b.id, approve }); }}
                            onCancel={(b) => { void fp.paint('fleet:cancel_booking', { bookingId: b.id }); }}
                            onRetry={read.reload} />
                        {hull.loadoutNotes !== undefined && (
                            <section className="px-4 md:px-6 py-5 border-b border-line-2" aria-labelledby="loadout-head" data-testid="hull-loadout">
                                <SectionHead rule title="Loadout" id="loadout-head" />
                                {can.edit ? (
                                    <AutoField kind="area" label="Loadout notes" record={hull.id} value={hull.loadoutNotes ?? ''} rows={3} maxLength={2000}
                                        send={(v) => update({ loadoutNotes: v.trim() || null })} className="mt-3 [&>label]:sr-only" />
                                ) : hull.loadoutNotes
                                    ? <p className="mt-3 whitespace-pre-wrap rounded-lg border border-line bg-panel-2 px-4 py-3 text-[13.5px] leading-[1.55] text-ink-2">{hull.loadoutNotes}</p>
                                    : <p className="mt-3 text-[13px] text-mute">No notes.</p>}
                            </section>
                        )}
                        <section className="px-4 md:px-6 py-5" aria-labelledby="history-head" data-testid="hull-history">
                            <SectionHead rule title="History" id="history-head" />
                            {record.history.status === 'ok' && <PageTop headRef={historyHeadRef} shown={cursorPaged(history)}>{`History, page ${history.page}`}</PageTop>}
                            {record.history.status !== 'ok' ? <Unavailable what="its history" onRetry={read.reload} className="mt-3" /> : (
                                <ol key={history.page} className="mt-2">
                                    {historyRows.map((e, i) => (
                                        <li key={e.id} className="sf-enter grid grid-cols-[minmax(0,6.5rem)_1rem_minmax(0,1fr)] sm:grid-cols-[8.5rem_1.25rem_minmax(0,1fr)] gap-x-3 items-baseline py-2.5 border-b border-line-2 last:border-b-0" style={{ transitionDelay: `${Math.min(i, 10) * 25}ms` }}>
                                            <time dateTime={e.createdAt} title={time.date(e.createdAt)} className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-faint">{ageWords(e.createdAt, nowMs)}</time>
                                            <i aria-hidden="true" className={cx('fa-solid text-[11px] text-center', EVENT_ICON[e.kind] ?? 'fa-circle', WARN_LINE(e) ? 'text-warn' : e.kind === 'condition' ? 'text-ok' : 'text-mute')} />
                                            <span className="text-[13.5px] text-ink-2">
                                                {eventSentence(e)}
                                                {e.actorId !== null && <> <span className="text-faint">·</span> <MemberChip userId={e.actorId} density="inline" /></>}
                                            </span>
                                        </li>
                                    ))}
                                </ol>
                            )}
                            {record.history.status === 'ok' && history.status === 'error' && <Unavailable what="the older history" onRetry={history.retry} className="mt-3" />}
                            {record.history.status === 'ok' && <CursorPager pages={history} noun="lines" nounOne="line" label="History pages" focusRef={historyHeadRef} className="mt-2" />}
                        </section>
                    </div>
                    {(actions.length > 0 || can.retire) && (
                        <aside aria-label="What you can do" className="hidden min-[1100px]:flex flex-col border-l border-line-2 bg-panel/40">
                            <div className="sticky top-0 flex flex-col">
                                <div className="px-5 pt-5 pb-3">
                                    <MonoLabel as="h2" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">What you can do</MonoLabel>
                                </div>
                                <ul className="flex flex-col gap-2.5 px-5 pb-4">
                                    {cards.map((a) => (
                                        <li key={a.key}>
                                            <button type="button" onClick={a.onClick} data-action={a.key}
                                                className={cx('group/act w-full rounded-xl border px-4 py-3 text-left transition-[border-color,background-color,transform] duration-150 active:scale-[0.99]',
                                                    'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line',
                                                    a.lead ? 'border-accent-line bg-accent-soft hover:border-accent' : 'border-line bg-panel-2 hover:border-line-strong')}>
                                                <span className="block text-[13.5px] font-semibold text-ink">{a.label}</span>
                                                {a.line && <span className="mt-1 block text-[12px] leading-[1.45] text-mute">{a.line}</span>}
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                                {quick.length > 0 && (
                                    <ul className="mx-5 mb-5 flex flex-col rounded-xl border border-line-2 divide-y divide-line-2 overflow-hidden" aria-label="More">
                                        {quick.map((a) => (
                                            <li key={a.key}>
                                                <button type="button" onClick={a.onClick} data-action={a.key}
                                                    className="group/q w-full flex items-center justify-between gap-3 px-4 min-h-10 text-left text-[13px] font-medium text-ink-2 transition-colors duration-150 hover:bg-panel-2 hover:text-ink active:bg-panel-2 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line">
                                                    {a.label}
                                                    <span aria-hidden="true" className="text-trace transition-transform duration-150 group-hover/q:translate-x-0.5"><i className="fa-solid fa-chevron-right text-[9px]" /></span>
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                                {(can.retire || removable) && (
                                    <div className="border-t border-line-2 px-5 py-5">
                                        <MonoLabel as="h3" size="xs" tone="risk" weight="semibold" className="tracking-[0.16em]">Irreversible</MonoLabel>
                                        {can.retire && (
                                            <button type="button" onClick={() => setDialog('retire')} data-action="retire"
                                                className="mt-3 w-full rounded-xl border border-risk/40 bg-risk/5 px-4 py-3 text-left transition-colors duration-150 hover:border-risk/70 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line">
                                                <span className="block text-[13.5px] font-semibold text-risk">Retire from the register</span>
                                                <span className="mt-1 block text-[12px] leading-[1.45] text-mute">
                                                    Sold or destroyed.{standing === null ? ' Cancels any booking on it.' : standing > 0 ? ` Cancels ${standing === 1 ? '1 booking' : `${standing} bookings`}.` : ''}
                                                </span>
                                            </button>
                                        )}
                                        {removable && (
                                            <ActionButton variant="link" size="sm" className="mt-2" onClick={() => { void remove(); }} data-action="remove">Remove it instead</ActionButton>
                                        )}
                                    </div>
                                )}
                            </div>
                        </aside>
                    )}
                </div>
            </div>
            {dialog === 'claim' && <ClaimDialog {...paintingProps} />}
            {dialog === 'condition' && <ConditionDialog {...paintingProps} />}
            {dialog === 'berth' && <BerthDialog {...paintingProps} />}
            {dialog === 'reserve' && <ReserveDialog {...dialogProps} />}
            {dialog === 'request' && <RequestDialog {...dialogProps} />}
            {dialog === 'book' && <BookDialog {...dialogProps} />}
            {dialog === 'ask' && <AskDialog {...dialogProps} />}
            {dialog === 'retire' && <RetireDialog {...dialogProps} />}
            {dialog === 'repair' && can.raiseRepair && <RaiseRepairDialog {...dialogProps} staff={staffRaise} />}
            {loanDialog === 'lend' && can.lend && <LendDialog hull={hull} aboard={record.aboard} onRetryAboard={read.reload} busy={busy !== null} onClose={closeDialog} run={fp.run} refusal={fp.dialogRefusal} />}
            {loanDialog === 'return' && loan && <ReturnDialog loan={loan} hull={hull} busy={busy !== null} onClose={closeDialog} run={fp.run} refusal={fp.dialogRefusal} />}
            {loanDialog === 'extend' && loan && <ExtendDialog loan={loan} hull={hull} busy={busy !== null} onClose={closeDialog} run={fp.run} refusal={fp.dialogRefusal} />}
            {loanDialog === 'name' && loan && <NameBorrowerDialog loan={loan} hull={hull} busy={busy !== null} onClose={closeDialog} run={fp.run} refusal={fp.dialogRefusal} />}
            <ClaimLadder open={ladder} onClose={() => setLadder(false)} current={hull.orgOwned ? null : hull.claimLevel} />
        </>
    );
}

/** The acts that change how many hulls a berth holds. */
const BERTH_ACTS = new Set(['fleet:move_berth', 'fleet:return_loan']);

/** The header's painted facts and what a refusal of each says before the server's words. */
const HEAD_ACTS: ReadonlyArray<readonly [string, string]> = [
    ['claim', 'The claim level did not change.'], ['condition', 'The condition did not change.'], ['berth', 'It did not move.'],
    ['cover', 'The cover did not change.'], ['storage', 'The storage mark did not change.'], ['primary', 'Your primary hull did not change.'],
];

/** The name field set as the record's title: no box until it is pointed at or typed in; its label is for a screen reader. */
const NAME_FIELD = 'min-w-0 flex-1 basis-56 [&>label]:sr-only [&_input]:-mx-2 [&_input]:w-[calc(100%+1rem)] [&_input]:border-transparent [&_input]:bg-transparent [&_input]:px-2 [&_input]:py-0.5 '
    + '[&_input]:text-[24px] [&_input]:font-bold [&_input]:leading-[1.15] [&_input]:tracking-[-0.02em] [&_input]:hover:border-line sm:[&_input]:text-[28px] md:[&_input]:text-[32px]';

const FACT_PICK = 'w-full max-w-full appearance-none truncate rounded-md border border-transparent bg-transparent py-0.5 pl-0 pr-5 text-left text-[14px] font-semibold transition-colors duration-150 hover:border-line hover:pl-1.5 focus-visible:pl-1.5 '
    + 'outline-hidden focus-visible:border-accent-line focus-visible:ring-3 focus-visible:ring-accent-soft cursor-pointer';

/** The keys that step a closed native select to the next option, firing its change (Chromium on Windows). */
const STEP_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);
const stepsPick = (e: React.KeyboardEvent): boolean => !e.altKey && !e.ctrlKey && !e.metaKey && (STEP_KEYS.has(e.key) || (e.key.length === 1 && e.key !== ' '));

/**
 * A fact of the header that is also its pick: it reads as the value and saves as it is chosen. A pointer pick saves at once.
 * A key that steps the closed pick (an arrow, Home, End, a page key, a typed letter) fires a change for every option it
 * passes, so that value is held, shown in the pick, and saved once: on Enter, on leaving the pick or on unmounting (the save
 * model's hold and flush). Escape puts the record's value back.
 */
function FactSelect({ id, label, value, options, onChange, testId }: { id?: string; label: string; value: string; options: Array<{ value: string; label: string }>; onChange: (v: string) => void; testId?: string }) {
    const [held, setHeld] = useState<string | null>(null);
    const heldRef = useRef<string | null>(null);
    const steppedRef = useRef(false);
    const latestRef = useRef({ value, onChange });
    useLayoutEffect(() => { latestRef.current = { value, onChange }; });
    const keep = (v: string | null) => { heldRef.current = v; setHeld(v); };
    const send = (v: string | null) => {
        keep(null);
        if (v !== null && v !== latestRef.current.value) latestRef.current.onChange(v);
    };
    useEffect(() => () => {
        const v = heldRef.current;
        heldRef.current = null;
        if (v !== null && v !== latestRef.current.value) latestRef.current.onChange(v);
    }, []);
    return (
        <span className="relative block">
            <select id={id} aria-label={label} value={held ?? value} className={FACT_PICK} data-testid={testId}
                onPointerDown={() => { steppedRef.current = false; }}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') { if (heldRef.current !== null) { e.preventDefault(); send(heldRef.current); } return; }
                    if (e.key === 'Escape') { keep(null); return; }
                    steppedRef.current = stepsPick(e);
                }}
                onChange={(e) => { if (steppedRef.current) keep(e.target.value); else send(e.target.value); }}
                onBlur={() => send(heldRef.current)}>
                {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <i className="fa-solid fa-chevron-down pointer-events-none absolute right-1 top-1/2 -translate-y-1/2 text-[9px] text-faint" aria-hidden="true" />
        </span>
    );
}

/**
 * The cover as its pick: LTI and Not recorded save as chosen. Until a date opens the date box, which holds what is typed (a
 * date input reports each year digit as a whole date) and saves it on leaving the box, Enter or unmounting, only once it is a
 * real date from 2000 to 2199 (`coverDateOf`, the server's rule). The box stays open while Until a date is chosen, so a
 * refusal taking the paint back never closes it under the cursor. Left with nothing chosen (the box left empty or cleared, or
 * the pick left before the box was used), the pick and the box say what the record holds again: nothing is sent.
 */
function CoverPick({ hull, onPick }: { hull: FleetHull; onPick: (lti: boolean, coverUntil: string | null) => Promise<boolean> }) {
    const readMode = hull.coverLti ? 'lti' : hull.coverUntil ? 'date' : 'none';
    const [choosing, setChoosing] = useState(false);
    // What the box holds while it is typed in; null: it shows the record's date.
    const [draft, setDraft] = useState<string | null>(null);
    // Left with a date the server would refuse: said under the box until the next keystroke.
    const [outOfRange, setOutOfRange] = useState(false);
    const mode = choosing ? 'date' : readMode;
    const pendingRef = useRef<{ draft: string | null; save: (d: string) => void }>({ draft: null, save: () => undefined });
    const save = (d: string) => {
        setDraft(null);
        if (d === hull.coverUntil && !hull.coverLti) return;
        void onPick(false, d).then((ok) => { if (ok) setChoosing(false); else { setDraft(d); setChoosing(true); } });
    };
    useLayoutEffect(() => { pendingRef.current = { draft, save }; });
    // Unmounting sends what waits (the save model): a whole date typed is never lost by leaving the record.
    useEffect(() => () => { const d = coverDateOf(pendingRef.current.draft); if (d) pendingRef.current.save(d); }, []);
    const nothingTyped = draft === null || draft === '';
    const putBack = () => { setDraft(null); setChoosing(false); setOutOfRange(false); };
    const leave = () => {
        if (nothingTyped) { putBack(); return; }
        const d = coverDateOf(draft);
        if (d) save(d); else setOutOfRange(true);
    };
    return (
        <span className="flex flex-col gap-1"
            onBlur={(e) => { if (nothingTyped && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) putBack(); }}>
            <FactSelect label="Cover" value={mode} testId="hull-cover-pick"
                onChange={(m) => { setDraft(null); setOutOfRange(false); if (m === 'date') { setChoosing(true); return; } setChoosing(false); void onPick(m === 'lti', null); }}
                options={[{ value: 'date', label: 'Until a date' }, { value: 'lti', label: 'LTI' }, { value: 'none', label: 'Not recorded' }]} />
            {mode === 'date' && (
                <input type="date" aria-label="Cover runs to" value={draft ?? hull.coverUntil ?? ''} min="2000-01-01" max="2199-12-31" data-testid="hull-cover-date"
                    aria-invalid={outOfRange || undefined} aria-describedby={outOfRange ? `cover-range-${hull.id}` : undefined}
                    onChange={(e) => { setDraft(e.target.value); setOutOfRange(false); }}
                    onBlur={leave} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); leave(); } }}
                    className="w-full rounded-md border border-line bg-well px-1.5 py-0.5 text-[13px] text-ink outline-hidden focus:border-accent-line focus:ring-3 focus:ring-accent-soft aria-invalid:border-risk" />
            )}
            {mode === 'date' && outOfRange && <span id={`cover-range-${hull.id}`} role="alert" className="text-[12px] text-risk" data-testid="hull-cover-range">Pick a date from 2000 to 2199.</span>}
        </span>
    );
}

const EVENT_ICON: Partial<Record<FleetHullEventView['kind'], string>> = {
    registered: 'fa-plus', claim: 'fa-handshake', condition: 'fa-triangle-exclamation', berth: 'fa-warehouse', cover: 'fa-shield-halved',
    lent: 'fa-right-left', storage: 'fa-box-archive', name: 'fa-pen', booked: 'fa-calendar-check', released: 'fa-calendar-xmark', flown: 'fa-rocket', retired: 'fa-flag-checkered',
    loan: 'fa-right-left', repair: 'fa-screwdriver-wrench', insurance: 'fa-file-shield',
};

/** A line worth the eye: a retirement, a condition off Flyable, a loan that came back hurt or not at all, a claim opened. */
const WARN_LINE = (e: FleetHullEventView): boolean => e.kind === 'retired' || (e.kind === 'condition' && e.toLabel !== 'Flyable')
    || (e.kind === 'loan' && (e.toLabel === 'Not returned' || e.toLabel === 'Returned · needs work')) || (e.kind === 'insurance' && e.toLabel === 'Claim open');

interface RailAction { key: string; label: string; line?: string; lead?: boolean; compact?: boolean; onClick: () => void }

/** "Hangar A is at 6 of 8": the hull's berth from the berths read; with no berth, how many berths have room. */
function berthLine(record: FleetHullRecordView, berths: FleetBerthsView | null): string | undefined {
    if (!berths || berths.berths.status !== 'ok' || record.berth.status !== 'ok') return undefined;
    const here = record.berth.berth;
    if (here) {
        const b = berths.berths.rows.find((r) => r.id === here.id);
        return b ? `${berthLabel(b)} is at ${b.occupants} of ${b.capacity}.` : undefined;
    }
    const room = berths.berths.rows.filter((r) => r.occupants < r.capacity).length;
    return room === 0 ? 'Every berth is full.' : `${room} ${room === 1 ? 'berth has' : 'berths have'} room.`;
}

/** What a claim change leaves standing; with the bookings unread, no count is claimed. */
function claimLine(standing: number | null): string {
    if (standing === null) return 'Any booking on it stands.';
    if (standing === 0) return 'Nothing is booked on it.';
    return standing === 1 ? '1 booking stands on it and survives the change.' : `${standing} bookings stand on it and survive the change.`;
}

function railActions(record: FleetHullRecordView, standing: number | null, berths: FleetBerthsView | null, open: (k: HullDialogKind) => void,
    marks: { raiseLabel: string; moveBerth: () => void; toggleStorage: () => void; lend: () => void; recordReturn: (() => void) | null }): RailAction[] {
    const { hull, can } = record;
    const out: RailAction[] = [];
    // The loan's two acts lead while they apply (the server's flags; the return only for an issued loan).
    if (can.returnLoan && marks.recordReturn) out.push({ key: 'return', label: 'Record the return', lead: true, onClick: marks.recordReturn });
    if (can.lend) out.push({ key: 'lend', label: 'Lend it', lead: true, onClick: marks.lend });
    if (can.setClaim) out.push({ key: 'claim', label: 'Change claim level', line: claimLine(standing), lead: true, onClick: () => open('claim') });
    if (can.requestBooking) out.push({ key: 'request', label: 'Request a booking', lead: true, onClick: () => open('request') });
    if (can.book && hull.orgOwned) out.push({ key: 'book', label: 'Book for an operation', lead: true, onClick: () => open('book') });
    // Damage is reported as a repair job (the owner, the open loan's borrower, fleet staff), never over a live one.
    if (can.raiseRepair) out.push({ key: 'repair', label: marks.raiseLabel, onClick: () => open('repair') });
    if (can.reportOrMove) {
        out.push({
            key: 'condition', label: 'Set the condition', onClick: () => open('condition'),
            line: hull.condition === 'flyable' ? 'Readiness names it at once.' : can.markFlyable ? 'Flyable puts it back in every count.'
                : record.repair?.status === 'ok' && record.repair.repair ? 'Closing its repair makes it flyable.' : undefined,
        });
        out.push({ key: 'berth', label: 'Move berth', line: berthLine(record, berths), onClick: marks.moveBerth });
    }
    if (can.book && hull.mine) out.push({ key: 'reserve', label: 'Reserve it for yourself', line: 'Blocks the dates on its calendar.', onClick: () => open('reserve') });
    if (can.askClaim) out.push({ key: 'ask', label: 'Ask to pledge', compact: true, onClick: () => open('ask') });
    // The name, notes, star and cover are edited where they show; the storage mark stays a one-press act.
    if (can.edit) out.push({ key: 'storage', label: hull.inStorage ? 'Take it out of storage' : 'Put it in storage', compact: true, onClick: marks.toggleStorage });
    return out;
}

/** Under 1100px: the lead actions as buttons under the header, everything else in More. */
function ActionRow({ actions, retire, remove }: { actions: RailAction[]; retire: (() => void) | null; remove: (() => void) | null }) {
    const lead = actions.filter((a) => a.lead);
    const rest = actions.filter((a) => !a.lead);
    return (
        <div className="flex flex-wrap items-center gap-2" data-testid="hull-action-row">
            {lead.map((a, i) => (
                <ActionButton key={a.key} variant={i === 0 ? 'primary' : 'ghost'} size="sm" className="max-md:min-h-11" onClick={a.onClick} data-action={a.key}>{a.label}</ActionButton>
            ))}
            {(rest.length > 0 || retire || remove) && <ActionsMenu actions={rest} retire={retire} remove={remove} />}
        </div>
    );
}

function ActionsMenu({ actions, retire, remove }: { actions: RailAction[]; retire: (() => void) | null; remove: (() => void) | null }) {
    const [open, setOpen] = useState(false);
    const item = 'w-full flex items-center rounded-md px-2.5 min-h-11 text-left text-[13px] hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line';
    return (
        <Popover role="menu" label="What you can do" placement="bottom-start" open={open} onOpenChange={setOpen} className="w-64"
            trigger={(p) => <ActionButton {...p} variant="ghost" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-ellipsis text-[11px]" aria-hidden="true" />}>More</ActionButton>}>
            {actions.map((a) => (
                <button key={a.key} type="button" role="menuitem" onClick={() => { setOpen(false); a.onClick(); }} className={cx(item, 'text-ink-2')}>{a.label}</button>
            ))}
            {retire && <button type="button" role="menuitem" onClick={() => { setOpen(false); retire(); }} className={cx(item, 'text-risk')}>Retire from the register</button>}
            {remove && <button type="button" role="menuitem" onClick={() => { setOpen(false); remove(); }} className={cx(item, 'text-mute')}>Remove it instead</button>}
        </Popover>
    );
}

/**
 * The record's head. For a viewer who may edit them, the name is its title field, the star its switch, and the berth and
 * cover facts their picks (the slots); everyone else reads them as text. `lines` is what an act made here said back: a
 * refusal in the server's words, a berth's warning.
 */
function Header({ record, todayIso, time, onLadder, name, star, berth, cover: coverPick, lines }: {
    record: FleetHullRecordView; todayIso: string; time: ReturnType<typeof useFleetTime>; onLadder: () => void;
    name: React.ReactNode; star: React.ReactNode; berth: React.ReactNode; cover: React.ReactNode; lines: React.ReactNode;
}) {
    const { hull } = record;
    const title = hullTitle(hull);
    const cover = coverStateOn({ coverUntil: hull.coverUntil, coverLti: hull.coverLti }, todayIso);
    const rungTone = hull.claimLevel === 'pledged' || hull.claimLevel === 'loanable' ? 'accent' : 'neutral';
    const facts: Array<{ k: string; label: string; value: React.ReactNode; tone?: string }> = [
        { k: 'berth', label: 'Berthed', value: berth ?? (record.berth.status === 'ok' ? (record.berth.berth ? berthLabel(record.berth.berth) : 'Somewhere else') : 'Not loaded') },
        {
            k: 'cover', label: cover === 'lapsed' ? 'Cover lapsed' : 'Cover until',
            value: coverPick ?? (cover === 'lti' ? 'LTI' : hull.coverUntil ? coverDate(hull.coverUntil, todayIso) : 'Not recorded'),
            tone: cover === 'lapsed' ? 'text-risk' : cover === 'not_recorded' ? 'text-mute' : undefined,
        },
        { k: 'flown', label: 'Flown on', value: record.flownOn.status === 'ok' ? `${record.flownOn.count} ${record.flownOn.count === 1 ? 'operation' : 'operations'}` : 'Not loaded' },
        ...(hull.createdAt ? [{ k: 'since', label: 'Registered', value: time.date(hull.createdAt) }] : []),
    ];
    return (
        <header className="px-4 md:px-6 py-5 sm:py-6 border-b border-line-2 flex items-start gap-4 sm:gap-6" data-testid="hull-header">
            <HullImage src={hull.ship?.imageUrl} alt={hull.ship ? `${hull.ship.manufacturer} ${hull.ship.name}` : 'No catalogue image'} large
                className="sf-enter w-24 h-[60px] sm:w-[240px] sm:h-[150px] shrink-0" />
            <div className="min-w-0 flex-1 @container">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    {name ?? <h1 className="text-[24px] sm:text-[26px] font-bold leading-tight tracking-[-0.01em] text-ink break-words" data-testid="hull-title">{title}</h1>}
                    {star ?? (hull.isPrimary && <i className="fa-solid fa-star text-[16px] text-accent" aria-label="Primary" />)}
                    <StatusChip word={conditionWord(hull.condition)} />
                    {hull.orgOwned ? <Chip tone="info">Org-owned</Chip> : (
                        <button type="button" onClick={onLadder} className="rounded-[5px] outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line" aria-label={`Claim level ${RUNG[hull.claimLevel].label}. What each claim level means`}>
                            <Chip tone={rungTone}>{RUNG[hull.claimLevel].label}</Chip>
                        </button>
                    )}
                    {hull.lentOut && <StatusChip word="Lent" />}
                    {hull.inStorage && <StatusChip word="In storage" />}
                    {hull.archived && <StatusChip word="Archived" />}
                </div>
                <p className="mt-2 text-[14px] text-ink-2">
                    {modelLine(hull.ship, { size: true, cargo: true })}
                    {hull.owner && !hull.mine && <> · <span className="whitespace-nowrap">owned by <MemberChip userId={hull.owner.id} person={{ id: hull.owner.id, name: hull.owner.name, avatarUrl: hull.owner.avatarUrl }} density="inline" /></span></>}
                    {hull.mine && <> · <span className="text-mute">yours</span></>}
                </p>
                <dl className="mt-4 grid grid-cols-2 @[520px]:grid-cols-4 gap-x-6 gap-y-3">
                    {facts.map((f) => (
                        <div key={f.k}>
                            <dt className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-faint">{f.label}</dt>
                            <dd className={cx('mt-1 text-[14px] font-semibold text-ink', f.tone)}>{f.value}</dd>
                        </div>
                    ))}
                </dl>
                {lines}
                {hull.archived && hull.archived.at && (
                    <p className="mt-3 text-[12.5px] text-mute">Retired {time.date(hull.archived.at)}, {hull.archived.reason === 'destroyed' ? 'destroyed' : 'sold'}.</p>
                )}
            </div>
        </header>
    );
}

function Committed({ record, rows, time, refusalOf, onOpenOp, onAnswer, onCancel, onRetry }: {
    record: FleetHullRecordView;
    rows: FleetBookingView[];
    time: ReturnType<typeof useFleetTime>;
    /** The server's words for a booking whose answer or cancel was refused (the row is back as it was). */
    refusalOf: (bookingId: string) => string | null;
    onOpenOp: (id: string) => void;
    onAnswer: (b: FleetBookingView, approve: boolean) => void;
    onCancel: (b: FleetBookingView) => void;
    onRetry: () => void;
}) {
    const sorted = useMemo(() => [...rows].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt)), [rows]);
    if (record.committed.status !== 'ok') {
        return (
            <section className="px-4 md:px-6 py-5 border-b border-line-2">
                <SectionHead rule title="Committed" />
                <Unavailable what="its bookings" onRetry={onRetry} className="mt-3" />
            </section>
        );
    }
    if (sorted.length === 0) return null;
    return (
        <section className="px-4 md:px-6 py-5 border-b border-line-2" aria-labelledby="committed-head" data-testid="hull-committed">
            <SectionHead rule title="Committed" id="committed-head" />
            <ul className="mt-3 flex flex-col gap-2.5">
                {sorted.map((b) => {
                    const op = b.operation && b.operation.visible ? b.operation : null;
                    const ask = b.state === 'requested' && b.mineToAnswer;
                    const reserved = b.holderKind === 'owner_reserved';
                    const refused = refusalOf(b.id);
                    return (
                        <li key={b.id} className={cx('sf-enter flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border px-4 py-3', b.state === 'held' ? 'border-accent-line bg-accent-soft' : 'border-dashed border-accent-line bg-panel')}>
                            <i aria-hidden="true" className={cx('fa-solid text-[14px]', ask ? 'fa-hand text-warn' : reserved ? 'fa-lock text-mute' : 'fa-calendar-check text-accent')} />
                            <div className="min-w-0 flex-1 basis-40">
                                <p className="text-[14px] font-semibold text-ink">{reserved ? 'Reserved by its owner' : opLabel(b)} <span className="font-normal text-ink-2">· {time.span(b.startsAt, b.endsAt)}</span></p>
                                <p className="mt-0.5 text-[12.5px] text-mute">
                                    {b.state === 'requested' ? 'Requested' : 'Booked'}
                                    {b.createdBy !== null && !reserved && <> by <MemberChip userId={b.createdBy} density="inline" /></>}
                                    {b.state === 'requested' && b.requestedUntil && <> · answer by {time.short(b.requestedUntil)}</>}
                                </p>
                            </div>
                            <div className="ml-auto flex shrink-0 items-center gap-2">
                                {ask && (
                                    <>
                                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => onAnswer(b, false)}>Decline</ActionButton>
                                        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" onClick={() => onAnswer(b, true)}>Approve</ActionButton>
                                    </>
                                )}
                                {reserved && record.hull.mine && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => onCancel(b)}>Cancel</ActionButton>}
                                {op && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => onOpenOp(op.id)}>Open op</ActionButton>}
                            </div>
                            {refused && (
                                <p role="alert" className="basis-full flex items-start gap-1.5 text-[12.5px] text-risk" data-testid="booking-refusal">
                                    <i className="fa-solid fa-circle-exclamation mt-[3px] text-[11px]" aria-hidden="true" />
                                    <span className="min-w-0 wrap-break-word">{refused}</span>
                                </p>
                            )}
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}
