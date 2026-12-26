import React, { useMemo, useState } from 'react';
import type { FleetBookingView, FleetCalendarView, FleetHull, FleetLoansView, FleetMaintenanceView } from '../../../../types';
import { FLEET_WINDOW_HOURS } from '../../../../lib/addressable';
import { ActionButton, AgeStain, Dial, Field, MemberChip, MonoLabel, Pager, Segmented, Select, StatusChip, TextInput, overdueWords, usePagedRows, type SegmentedOptions } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { KIT_FOCUS } from '../../../shared/ui/surface/filterKit';
import { prefersReducedMotion, withViewTransition } from '../../../../lib/motion';
import type { ReadinessFailure } from '../../../../lib/fleet/readiness';
import { fleetQuery, useFleetRead, type FleetRead } from '../useFleetRead';
import { landLoans, landMaintenance, landReadiness } from '../fleetReads';
import { usePersonName } from '../loans/loanModel';
import { useFleetTime } from '../fleetTime';
import { useFleetAct } from '../useFleetAct';
import { conditionWord, coverDate, hullTitle, isoDay, opLabel, shortName } from '../fleetModel';
import { useUpcomingOperations, type UpcomingOperation } from '../useUpcomingOperations';
import type { OperationsReadState } from '../../../../hooks/useOperationsRead';
import { BlockSkeleton, SkeletonBar, Unavailable } from '../shell/states';
import { OfficerEmpty } from '../shell/OfficerFrame';
import type { FleetShellApi } from '../shell/FleetShell';
import AskHullDialog from '../readiness/AskHullDialog';
import { mayEnd } from '../bookings/bookingsModel';
import { ageText, claimLeftWords, conditionCells, daysSince, lapseText, toldWords } from '../maintenance/maintenanceModel';
import { crewLine, crewWindowWords, FAILURE_ORDER, FAILURE_STATE, failuresOf, readinessHeadline, windowParams, windowReadable, windowWords, type ReadinessWindowChoice } from '../readiness/readinessModel';
import { needLines, needsYou, opTally, shortfallQuery, type NeedItem, type NeedKind } from './overviewModel';
import { FOCUS_TO_HEADING } from '../../../shared/focusHome';

/**
 * The officer's Overview (fleet:manage's landing); what needs them, what can fly, what is coming.
 *
 *   Needs you          one list in the order it is worked (overviewModel.needsYou): a request on the officer's own
 *                      hull with Approve and Decline; the requests still waiting on an owner, soonest to lapse first
 *                      (Withdraw where the dispatcher allows it); what needs work or is in repair, oldest first, with
 *                      Mark flyable where the server would allow it; cover lapsed and lapsing within 30 days, with who
 *                      has been told. A kind past a few shows its first three and "N more", which opens it in place
 *                      (an answer asked of the officer never folds); ten lines a page, the kit Pager under them. The
 *                      head counts what is to do, only while every part was read. Under it, the exact condition
 *                      counts (the maintenance read's), each that has hulls opening Hulls for that state.
 *   Ready to fly       the focal block: the DIAL and the headline in words for a window (the next three hours, an
 *                      operation coming up, a picked time), then each shortfall as a count that opens Hulls showing
 *                      just those, for the same window. What the test is folds under it.
 *   Operations coming  each with what it already holds this week, and Plan hulls (Hulls for its window).
 *   What you can do    plan hulls for an operation, find a hull, book one on the calendar, set up berths and groups,
 *                      ask owners to share a hull.
 *
 * Reads: the week ahead (`fleet_calendar`, the shell's one read), `fleet_maintenance` and `fleet_readiness`; each block
 * that could not be read says so with Try again, never a zero. Every control is on its own permission and is absent
 * without it.
 */
type Mode = 'next' | 'op' | 'time';
const PER = 10;
const LEAVE_MS = 160;
const DAY_MS = 86_400_000;
const grouped = (n: number) => n.toLocaleString('en-GB');
// The condition counts that open Hulls for their state (Flyable is the rest: it has no state of its own there).
const STATE_OF: Readonly<Record<string, string>> = { needs_work: 'needs_work', in_repair: 'in_repair', destroyed: 'destroyed' };
const DOT: Readonly<Record<string, string>> = { ok: 'bg-ok', warn: 'bg-warn', info: 'bg-info', risk: 'bg-risk' };
// "4 more needing work": what a folded kind holds, after its count.
const MORE_WORDS: Readonly<Record<NeedKind, string>> = {
    answer: 'to answer', waiting: 'requests waiting on an owner', loan: 'loans overdue', claim: 'insurance claims open',
    repair: 'needing work or in repair', lapsed: 'with cover lapsed', lapsing: 'with cover lapsing soon',
};

const localValue = (ms: number) => {
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export default function OverviewPage({ shell, weekAhead }: { shell: FleetShellApi; weekAhead: FleetRead<FleetCalendarView> }) {
    const time = useFleetTime();
    const { act, busy } = useFleetAct();
    const [nowMs] = useState(() => Date.now());
    const upcoming = useUpcomingOperations();
    const ops = useMemo(() => upcoming.ops.filter((o) => windowReadable(Date.parse(o.scheduledStart as string), nowMs)), [upcoming.ops, nowMs]);
    const [ask, setAsk] = useState(false);
    const maintenance = useFleetRead('fleet_maintenance', landMaintenance);
    // The loans the Overview owes an eye to (the overdue ones), from the officers' own list.
    const loans = useFleetRead('fleet_loans', landLoans);
    const week = weekAhead.state.status === 'ok' ? weekAhead.state.data : null;
    const weekBookings = week && week.bookings.status === 'ok' ? week.bookings.rows : null;
    const sharedCount = week && week.hulls.status === 'ok' ? week.hulls.rows.length : null;

    return (
        <div className="px-4 py-5 md:px-6 md:py-6 grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px] items-start" data-testid="fleet-page-overview">
            <div className="flex min-w-0 flex-col gap-4">
                <NeedsYou shell={shell} weekAhead={weekAhead} maintenance={maintenance} loans={loans} nowMs={nowMs} time={time} act={act} busy={busy} />
                <ReadyToFly shell={shell} ops={ops} nowMs={nowMs} time={time} onAsk={() => setAsk(true)} />
            </div>
            <div className="flex min-w-0 flex-col gap-4">
                {/* A viewer sent no operations has no such block: none held is not "none coming up". */}
                {upcoming.state !== 'withheld' && <OpsComing ops={ops} read={upcoming.state} onRetry={upcoming.retry} bookings={weekBookings} window={week?.window ?? null} weekFailed={weekAhead.state.status === 'unavailable' || (week !== null && week.bookings.status !== 'ok')} nowMs={nowMs} time={time}
                    onPlan={(id) => shell.open('hulls', null, { op: id })} />}
                <WhatYouCanDo shell={shell} ops={ops} sharedCount={sharedCount} onAsk={() => setAsk(true)} />
            </div>
            {ask && (
                <AskHullDialog initial={null} busy={busy === 'ask-cap'} onClose={() => setAsk(false)}
                    onSend={(capability) => act('ask-cap', 'fleet:ask_claim', { capability }, (res: { sent?: number } | null) => `Asked ${res?.sent ?? 0} ${res?.sent === 1 ? 'owner' : 'owners'}.`).then((r) => r !== null)} />
            )}
        </div>
    );
}

type Time = ReturnType<typeof useFleetTime>;
type Act = ReturnType<typeof useFleetAct>['act'];

/** A block of the Overview: an icon and a sentence-case title, something on the right, then its body. */
function Block({ icon, title, right, children, testId, className }: { icon: string; title: string; right?: React.ReactNode; children: React.ReactNode; testId: string; className?: string }) {
    const id = `${testId}-title`;
    return (
        <section aria-labelledby={id} className={cx('sf-enter min-w-0 rounded-xl border border-line bg-panel overflow-hidden', className)} data-testid={testId}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line-2 px-4 py-3 md:px-5">
                <i aria-hidden="true" className={cx('fa-solid text-[12px] text-accent', icon)} />
                <h2 id={id} className="text-[14px] font-semibold text-ink">{title}</h2>
                {right != null && <div className="ml-auto flex min-w-0 items-center gap-2">{right}</div>}
            </div>
            {children}
        </section>
    );
}

// ── Needs you ────────────────────────────────────────────────────────────────────────────────────────────

function NeedsYou({ shell, weekAhead, maintenance, loans, nowMs, time, act, busy }: {
    shell: FleetShellApi; weekAhead: FleetRead<FleetCalendarView>; maintenance: FleetRead<FleetMaintenanceView>; loans: FleetRead<FleetLoansView>;
    nowMs: number; time: Time; act: Act; busy: string | null;
}) {
    const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set());
    const week = weekAhead.state.status === 'ok' ? weekAhead.state.data : null;
    const bookings = week && week.bookings.status === 'ok' ? week.bookings.rows : null;
    const hullsById = useMemo(() => new Map((week && week.hulls.status === 'ok' ? week.hulls.rows : []).map((h) => [h.id, h] as const)), [week]);
    const maint = maintenance.state.status === 'ok' ? maintenance.state.data : null;
    const loanView = loans.state.status === 'ok' ? loans.state.data : null;
    const loading = weekAhead.state.status === 'loading' || maintenance.state.status === 'loading' || loans.state.status === 'loading';
    const items = useMemo(() => needsYou(bookings, maint, nowMs, shell.has('fleet:manage_own'), loanView), [bookings, maint, nowMs, shell, loanView]);
    const [opened, setOpened] = useState<ReadonlySet<NeedKind>>(() => new Set());
    const lines = useMemo(() => needLines(items, opened), [items, opened]);
    const paged = usePagedRows(lines, PER);
    const todayIso = isoDay(nowMs);
    const weekFailed = weekAhead.state.status === 'unavailable' || (week !== null && week.bookings.status !== 'ok');
    const maintFailed = maintenance.state.status === 'unavailable' || (maint !== null && maint.claims?.status !== 'ok');
    const loansFailed = loans.state.status === 'unavailable' || (loanView !== null && loanView.open.status !== 'ok');
    const coverFacts = maint && maint.cover.status === 'ok'
        ? [maint.cover.lti > 0 ? `${maint.cover.lti} on LTI` : null, maint.cover.notRecorded > 0 ? `${maint.cover.notRecorded} with cover not recorded` : null].filter((x): x is string => !!x)
        : [];

    const leave = (key: string, then: () => void) => {
        setLeaving((s) => new Set(s).add(key));
        window.setTimeout(then, prefersReducedMotion() ? 0 : LEAVE_MS);
    };
    const answer = (b: FleetBookingView, approve: boolean) => {
        void act(`answer-${b.id}`, 'fleet:answer_booking', { bookingId: b.id, approve }, approve ? 'Approved.' : 'Declined.').then((r) => { if (r !== null) leave(`a-${b.id}`, weekAhead.reload); });
    };
    const withdraw = (b: FleetBookingView) => {
        void act(`end-${b.id}`, 'fleet:cancel_booking', { bookingId: b.id }, 'Request withdrawn.').then((r) => { if (r !== null) leave(`w-${b.id}`, weekAhead.reload); });
    };
    // A staff write goes through the dispatcher on fleet:manage_own and the handler on fleet:manage (or the owner).
    const canMark = (h: FleetHull) => shell.has('fleet:manage_own') && (shell.has('fleet:manage') || h.mine);
    const markFlyable = (h: FleetHull) => {
        void act(`fly-${h.id}`, 'fleet:set_condition', { userShipId: h.id, condition: 'flyable' }, `${hullTitle(h)} is flyable.`).then((r) => { if (r !== null) leave(`r-${h.id}`, maintenance.reload); });
    };
    const hullOf = (b: FleetBookingView) => (b.userShipId !== null ? hullsById.get(b.userShipId) ?? null : null);
    // The loan and claim acts, each on its row's server flag (a loan's also on fleet:manage_own, the act's key).
    const tends = shell.has('fleet:manage_own');
    const nudge = (loanId: string, name: string | null) => {
        void act(`nudge-${loanId}`, 'fleet:nudge_loan', { loanId }, name ? `${name} was nudged.` : 'Nudged.').then((r) => { if (r !== null) loans.reload(); });
    };
    const settle = (h: FleetHull) => {
        void act(`settle-${h.id}`, 'fleet:settle_claim', { userShipId: h.id }, `Claim settled. ${hullTitle(h)} is flyable.`).then((r) => { if (r !== null) leave(`c-${h.id}`, maintenance.reload); });
    };

    // The total is said once, here, and only while every part was read: a part that failed would make it a guess.
    const right = !loading && items.length > 0 && !weekFailed && !maintFailed && !loansFailed ? (
        <span className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-faint tabular-nums" data-testid="needs-you-count">
            {`${items.length} to do`}
        </span>
    ) : undefined;
    const conditions = maint ? conditionCells(maint.conditions) : null;

    return (
        <Block icon="fa-inbox" title="Needs you" right={right} testId="overview-needs-you">
            {loading ? <BlockSkeleton rows={5} label="Loading what needs you" className="p-5" /> : (
                <>
                    {(weekFailed || maintFailed || loansFailed) && (
                        <div className="flex flex-col gap-1 border-b border-line-2 px-4 py-2 md:px-5" data-testid="needs-you-unavailable">
                            {weekFailed && <Unavailable what="the requests" onRetry={weekAhead.reload} />}
                            {maintFailed && <Unavailable what="repairs, cover and claims" onRetry={maintenance.reload} />}
                            {loansFailed && <Unavailable what="the loans" onRetry={loans.reload} />}
                        </div>
                    )}
                    {items.length === 0 ? (
                        !weekFailed && !maintFailed && !loansFailed && (
                            <p className="flex items-center gap-3 px-4 py-5 md:px-5 text-[13.5px] text-ink-2" data-testid="needs-you-none">
                                <i className="fa-solid fa-circle-check text-[13px] text-ok" aria-hidden="true" />
                                Nothing needs you.
                            </p>
                        )
                    ) : (
                        <ul className="flex flex-col">
                            {paged.rows.map((it, i) => (it.kind === 'more' ? (
                                <li key={it.key} className="sf-enter border-t border-line-2 first:border-t-0" data-need-more={it.of}>
                                    <button type="button" onClick={() => withViewTransition(() => setOpened((s) => new Set(s).add(it.of)))}
                                        className={cx('flex w-full items-center gap-3.5 px-4 py-2.5 md:px-5 min-h-11 text-left text-[13px] text-ink-2 hover:bg-panel-2 transition-colors duration-150', KIT_FOCUS)}>
                                        <span aria-hidden="true" className={cx('inline-flex size-9 shrink-0 items-center justify-center rounded-[9px] border border-dashed border-line-strong', TILE[it.of].tone)}>
                                            <i className="fa-solid fa-ellipsis text-[13px]" />
                                        </span>
                                        <span className="min-w-0 flex-1">{`${it.n} more ${MORE_WORDS[it.of]}`}</span>
                                        <span className="shrink-0 font-medium text-accent">Show them</span>
                                    </button>
                                </li>
                            ) : (
                                <NeedRow key={it.key} item={it} index={i} leaving={leaving.has(it.key)} hull={'booking' in it ? hullOf(it.booking) : it.hull}
                                    time={time} nowMs={nowMs} todayIso={todayIso} busy={busy}
                                    canWithdraw={'booking' in it && mayEnd(it.booking, shell.meId, shell.has)}
                                    canMark={'hull' in it && it.kind === 'repair' && it.markFlyable && canMark(it.hull)}
                                    tends={tends}
                                    onOpen={(id) => shell.open(null, id)}
                                    onAnswer={answer} onWithdraw={withdraw} onMark={markFlyable} onNudge={nudge} onSettle={settle} />
                            )))}
                        </ul>
                    )}
                    {lines.length > PER && (
                        <Pager docked page={paged.page} pages={paged.pages} total={null} noun="lines" nounOne="line" onPage={(n) => withViewTransition(() => paged.setPage(n))} label="Needs you pages" />
                    )}
                    {conditions && (
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-2 border-t border-line-2 px-4 py-3 md:px-5" data-testid="needs-you-conditions">
                            <span className="mr-1 text-[12px] text-dim">Condition</span>
                            {maint && maint.conditions.status !== 'ok' ? <Unavailable what="the condition counts" onRetry={maintenance.reload} /> : conditions.map((c) => {
                                const state = STATE_OF[c.key];
                                const n = c.value ?? 0;
                                const inner = (
                                    <>
                                        <span className={cx('size-1.5 rounded-full', DOT[c.tone])} aria-hidden="true" />
                                        <span>{c.label}</span>
                                        <span className="tabular-nums font-semibold text-ink">{grouped(n)}</span>
                                    </>
                                );
                                return state && n > 0 ? (
                                    <button key={c.key} type="button" onClick={() => shell.open('hulls', null, { state })} data-condition={c.key}
                                        className={cx('inline-flex items-center gap-2 rounded-lg border border-line bg-panel px-2.5 min-h-8 max-md:min-h-11 text-[12px] text-ink-2 hover:border-line-strong transition-colors duration-150', KIT_FOCUS)}>
                                        {inner}
                                        <i className="fa-solid fa-arrow-right text-[9px] text-faint" aria-hidden="true" />
                                    </button>
                                ) : (
                                    <span key={c.key} className="inline-flex items-center gap-2 px-1 min-h-8 text-[12px] text-mute" data-condition={c.key}>{inner}</span>
                                );
                            })}
                        </div>
                    )}
                    {coverFacts.length > 0 && (
                        <p className="border-t border-line-2 px-4 py-2.5 md:px-5 text-[12px] text-dim" data-testid="needs-you-cover">
                            <i className="fa-solid fa-shield-halved mr-2 text-[10px] text-faint" aria-hidden="true" />
                            {`Cover: ${coverFacts.join(' · ')}.`}
                        </p>
                    )}
                </>
            )}
        </Block>
    );
}

const TILE: Record<NeedItem['kind'], { icon: string; tone: string }> = {
    answer: { icon: 'fa-hand', tone: 'text-warn' },
    waiting: { icon: 'fa-hourglass-half', tone: 'text-accent' },
    loan: { icon: 'fa-right-left', tone: 'text-warn' },
    claim: { icon: 'fa-file-shield', tone: 'text-risk' },
    repair: { icon: 'fa-screwdriver-wrench', tone: 'text-warn' },
    lapsed: { icon: 'fa-shield-halved', tone: 'text-risk' },
    lapsing: { icon: 'fa-hourglass-half', tone: 'text-warn' },
};

function NeedRow({ item, index, leaving, hull, time, nowMs, todayIso, busy, canWithdraw, canMark, tends, onOpen, onAnswer, onWithdraw, onMark, onNudge, onSettle }: {
    item: NeedItem; index: number; leaving: boolean; hull: FleetHull | null; time: Time; nowMs: number; todayIso: string; busy: string | null;
    canWithdraw: boolean; canMark: boolean; tends: boolean;
    onOpen: (id: number) => void; onAnswer: (b: FleetBookingView, yes: boolean) => void; onWithdraw: (b: FleetBookingView) => void; onMark: (h: FleetHull) => void;
    onNudge: (loanId: string, name: string | null) => void; onSettle: (h: FleetHull) => void;
}) {
    const borrowerName = usePersonName(item.kind === 'loan' ? item.row.loan.borrowerId : null);
    const tile = TILE[item.kind];
    const name = hull ? hullTitle(hull) : 'A hull';
    let chip: string;
    let line: React.ReactNode;
    let actions: React.ReactNode = null;
    let age: number | null = null;
    if (item.kind === 'answer' || item.kind === 'waiting') {
        const b = item.booking;
        const soon = b.requestedUntil ? Date.parse(b.requestedUntil) - nowMs < DAY_MS : false;
        chip = 'Requested';
        line = (
            <>
                {`For ${opLabel(b)}, ${time.span(b.startsAt, b.endsAt)}`}
                {b.requestedUntil && <span className={soon ? 'text-warn' : undefined}>{` · ${item.kind === 'answer' ? 'answer by' : 'lapses'} ${time.short(b.requestedUntil)}`}</span>}
                {item.kind === 'answer' ? ' · asked of you, as its owner' : hull?.owner ? ` · ${shortName(hull.owner.name)} answers` : ''}
            </>
        );
        actions = item.kind === 'answer' ? (
            <>
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === `answer-${b.id}`} onClick={() => onAnswer(b, false)}>Decline</ActionButton>
                <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={busy === `answer-${b.id}`} onClick={() => onAnswer(b, true)} data-action="approve">Approve</ActionButton>
            </>
        ) : canWithdraw ? <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === `end-${b.id}`} onClick={() => onWithdraw(b)}>Withdraw</ActionButton> : null;
    } else if (item.kind === 'loan') {
        const { loan, can } = item.row;
        chip = 'Overdue';
        line = (
            <>
                <span className="text-warn">{overdueWords(loan.daysOverdue)}</span>
                {loan.borrowerId !== null && <> · held by <MemberChip userId={loan.borrowerId} density="inline" /></>}
                {loan.dueAt && ` · due back ${time.day(loan.dueAt)}`}
            </>
        );
        actions = tends && can.nudgeLoan ? (
            <ActionButton variant={index === 0 ? 'primary' : 'ghost'} size="sm" className="max-md:min-h-11" loading={busy === `nudge-${loan.id}`} onClick={() => onNudge(loan.id, borrowerName)} data-action="nudge">
                {borrowerName ? `Nudge ${borrowerName}` : 'Nudge the borrower'}
            </ActionButton>
        ) : null;
    } else if (item.kind === 'claim') {
        const c = item.claim;
        chip = 'Destroyed';
        line = `Insurance claim open${c.daysLeft !== null ? ` · ${claimLeftWords(c.daysLeft).toLowerCase()}` : ' · settled by hand'}`;
        actions = c.can.settle ? (
            <ActionButton variant={index === 0 ? 'primary' : 'ghost'} size="sm" className="max-md:min-h-11" loading={busy === `settle-${c.hull.id}`} onClick={() => onSettle(c.hull)} data-action="settle">Settle now</ActionButton>
        ) : null;
    } else if (item.kind === 'repair') {
        const h = item.hull;
        const days = item.mark ? daysSince(item.mark.at, nowMs) : null;
        age = days;
        chip = conditionWord(h.condition);
        line = item.mark ? (
            <>
                {`${conditionWord(h.condition)} since ${time.day(item.mark.at)}`}
                {item.mark.actorId !== null && <>, marked by <MemberChip userId={item.mark.actorId} density="inline" /></>}
                {days !== null && <span className={days >= 7 ? 'text-warn' : undefined}>{` · waiting ${ageText(days)}`}</span>}
            </>
        ) : item.unread ? <span data-mark-unread="">Date not read.</span> : 'No date on record.';
        actions = canMark ? <ActionButton variant={index === 0 ? 'primary' : 'ghost'} size="sm" className="max-md:min-h-11" loading={busy === `fly-${h.id}`} onClick={() => onMark(h)} data-action="mark-flyable">Mark flyable</ActionButton> : null;
    } else if (item.kind === 'lapsed') {
        chip = 'Cover lapsed';
        line = item.hull.coverUntil ? `Cover lapsed ${coverDate(item.hull.coverUntil, todayIso)}` : 'Cover lapsed';
    } else {
        chip = 'Expiring';
        line = <>{item.hull.coverUntil ? `Cover lapses ${lapseText(item.hull.coverUntil, todayIso)}` : 'Cover lapses soon'}{toldWords(item.told, item.hull.orgOwned) ? ` · ${toldWords(item.told, item.hull.orgOwned)}` : ''}</>;
    }
    const hullId = hull?.id ?? null;
    return (
        <li className={cx('sf-enter flex flex-wrap items-center gap-x-3.5 gap-y-2 border-t border-line-2 first:border-t-0 px-4 py-3 md:px-5', leaving && 'sf-leave')}
            style={{ '--sf-stagger': `${Math.min(index, 6) * 30}ms` } as React.CSSProperties} data-need={item.kind}>
            <span aria-hidden="true" className={cx('inline-flex size-9 shrink-0 items-center justify-center rounded-[9px] border border-line bg-well', tile.tone)}>
                <i className={cx('fa-solid text-[13px]', tile.icon)} />
            </span>
            <div className="min-w-0 flex-1 basis-56">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {hullId !== null
                        ? <button type="button" onClick={() => onOpen(hullId)} className={cx('text-left text-[14px] font-bold text-ink hover:text-accent transition-colors duration-150 rounded-sm', KIT_FOCUS)}>{name}</button>
                        : <span className="text-[14px] font-bold text-ink">{name}</span>}
                    <StatusChip word={chip} size="sm" />
                </p>
                <p className="mt-0.5 text-[12.5px] leading-[1.45] text-mute">{line}</p>
                {age !== null && <AgeStain days={age} className="mt-2 h-1.5 max-w-xs rounded-full" />}
            </div>
            {actions && <span className="ml-auto flex shrink-0 items-center gap-2">{actions}</span>}
        </li>
    );
}

// ── Ready to fly ─────────────────────────────────────────────────────────────────────────────────────────

const SOUND_RISK = new Set<ReadinessFailure>(['destroyed', 'cover_lapsed']);
const SOUND_WARN = new Set<ReadinessFailure>(['needs_work', 'in_repair']);
const SHORT_TONE = (f: ReadinessFailure) => (SOUND_RISK.has(f) ? 'border-risk/40 text-risk hover:bg-risk/10' : SOUND_WARN.has(f) ? 'border-warn/40 text-warn hover:bg-warn/10' : 'border-info/40 text-info hover:bg-info/10');

function ReadyToFly({ shell, ops, nowMs, time, onAsk }: { shell: FleetShellApi; ops: readonly UpcomingOperation[]; nowMs: number; time: Time; onAsk: () => void }) {
    const [mode, setMode] = useState<Mode>('next');
    const [win, setWin] = useState<ReadinessWindowChoice>({ kind: 'next' });
    const [pickAt, setPickAt] = useState(() => localValue(Math.ceil(nowMs / 3_600_000) * 3_600_000));
    const [pickHours, setPickHours] = useState('3');
    const query = fleetQuery('fleet_readiness', windowParams(win));
    const read = useFleetRead(query, landReadiness);
    const view = read.state.status === 'ok' ? read.state.data : null;
    const rows = view && view.rows.status === 'ok' ? view.rows : null;
    const windowText = windowWords(win, time.short);
    const counts = new Map<ReadinessFailure, number>();
    for (const r of rows?.rows ?? []) for (const f of new Set(failuresOf(r))) counts.set(f, (counts.get(f) ?? 0) + 1);

    const pick = (next: ReadinessWindowChoice) => withViewTransition(() => setWin(next));
    const applyTime = (at: string, hours: string) => {
        const ms = Date.parse(at);
        if (Number.isFinite(ms) && windowReadable(ms, Date.now())) pick({ kind: 'time', startsAt: new Date(ms).toISOString(), hours: Number(hours) || 3 });
    };
    const pickOp = (id: string) => {
        const o = ops.find((x) => x.id === id);
        if (o?.scheduledStart && o.scheduledEnd) pick({ kind: 'op', id: o.id, name: o.name, startsAt: o.scheduledStart, endsAt: o.scheduledEnd });
    };
    const onMode = (m: string) => {
        setMode(m as Mode);
        if (m === 'next') pick({ kind: 'next' });
        if (m === 'time') applyTime(pickAt, pickHours);
        if (m === 'op' && ops[0]) pickOp(ops[0].id);
    };
    const options: SegmentedOptions = ops.length > 0 || mode === 'op'
        ? [{ value: 'next', label: 'Next 3 hours' }, { value: 'op', label: 'An operation' }, { value: 'time', label: 'Pick a time' }]
        : [{ value: 'next', label: 'Next 3 hours' }, { value: 'time', label: 'Pick a time' }];
    const empty = rows !== null && rows.assessed === 0;

    return (
        <Block icon="fa-gauge-high" title="Ready to fly" testId="overview-ready"
            right={<Segmented size="sm" label="Window" value={mode} onChange={onMode} options={options} className="max-md:[&_[role=radio]]:min-h-11" />}>
            <div className="flex flex-col gap-4 bg-linear-to-br from-panel-2 to-panel p-4 md:p-5">
                {mode === 'op' && ops.length > 0 && (
                    <div className="max-w-md" data-testid="ready-op">
                        <Select aria-label="Operation" value={win.kind === 'op' ? win.id : ''} onChange={(e) => pickOp(e.target.value)}>
                            {ops.map((o) => <option key={o.id} value={o.id}>{`${o.name} · ${time.short(o.scheduledStart as string)}`}</option>)}
                        </Select>
                    </div>
                )}
                {mode === 'time' && (
                    <div className="grid max-w-md grid-cols-[minmax(0,1fr)_7rem] gap-3">
                        <Field label="From">
                            <TextInput type="datetime-local" value={pickAt} min={localValue(nowMs - DAY_MS + 60_000)} max={localValue(nowMs + 60 * DAY_MS)}
                                onChange={(e) => { setPickAt(e.target.value); applyTime(e.target.value, pickHours); }} />
                        </Field>
                        <Field label="For">
                            <Select value={pickHours} onChange={(e) => { setPickHours(e.target.value); applyTime(pickAt, e.target.value); }}>
                                {FLEET_WINDOW_HOURS.map((h) => <option key={h} value={String(h)}>{h === 1 ? '1 hour' : `${h} hours`}</option>)}
                            </Select>
                        </Field>
                    </div>
                )}
                {read.state.status === 'loading' ? (
                    <div className="flex items-center gap-5">
                        <span className="size-24 shrink-0 rounded-full border-8 border-well" aria-hidden="true" />
                        <span className="flex-1"><SkeletonBar className="h-6 w-3/4" /><SkeletonBar className="mt-3 h-4 w-1/2" /></span>
                    </div>
                ) : !rows ? (
                    <div data-testid="ready-unavailable"><Unavailable what="readiness" onRetry={read.reload} /></div>
                ) : empty ? (
                    <OfficerEmpty icon="fa-rocket" testId="ready-empty"
                        line={rows.privateCount > 0 ? `${rows.privateCount} ${rows.privateCount === 1 ? 'hull is' : 'hulls are'} kept private. None is shared yet.` : 'No hull is registered yet.'}
                        action={rows.privateCount > 0 ? { label: 'Ask owners to share one', onClick: onAsk }
                            : shell.has('fleet:manage_own') ? { label: 'Register a hull', onClick: () => shell.open('register') } : null} />
                ) : (
                    <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
                        <Dial key={query} value={rows.clear} max={rows.assessed} size={96} tone="accent" className="shrink-0 self-center"
                            label={`${rows.clear} of ${rows.assessed} shared hulls clear`} data-testid="ready-dial">
                            <span className="flex flex-col items-center">
                                <span>{rows.clear}</span>
                                <span className="mt-1 font-mono text-[9px] font-semibold uppercase tracking-[0.14em] text-faint">of {rows.assessed}</span>
                            </span>
                        </Dial>
                        <div className="min-w-0 flex-1">
                            <p className="text-[19px] md:text-[22px] font-bold leading-[1.3] tracking-[-0.01em] text-ink" data-testid="ready-headline">
                                {readinessHeadline(rows.clear, rows.assessed, windowText)}
                            </p>
                            <ul className="mt-3.5 flex flex-wrap gap-2" aria-label="What the rest are short of">
                                {FAILURE_ORDER.filter((f) => (counts.get(f) ?? 0) > 0).map((f) => (
                                    <li key={f}>
                                        <button type="button" onClick={() => shell.open('hulls', null, shortfallQuery(win, f))} data-shortfall={f}
                                            className={cx('inline-flex items-center gap-2 rounded-lg border bg-panel px-3 min-h-9 max-md:min-h-11 font-mono text-[10.5px] font-bold uppercase tracking-[0.12em] transition-[background-color,transform] duration-150 active:scale-[0.98]', SHORT_TONE(f), KIT_FOCUS)}>
                                            {FAILURE_STATE[f]}
                                            <span className="rounded-full bg-well px-1.5 py-0.5 text-[9.5px] tabular-nums text-ink-2">{counts.get(f)}</span>
                                            <i className="fa-solid fa-arrow-right text-[9px]" aria-hidden="true" />
                                        </button>
                                    </li>
                                ))}
                            </ul>
                            <p className="mt-3 text-[12px] text-faint" data-testid="ready-foot">
                                {rows.privateCount > 0 && `${rows.privateCount} private ${rows.privateCount === 1 ? 'hull is' : 'hulls are'} not assessed.`}
                                {win.kind === 'next' && view && ` Worked out at ${time.short(view.window.startsAt).split(', ').pop()}.`}
                                {` ${crewLine(rows.rows, crewWindowWords(win, time.short)) ?? ''}`}
                                {' '}
                                <button type="button" onClick={read.reload} className={cx('font-medium text-accent hover:underline rounded-sm max-md:min-h-11', KIT_FOCUS)}>Work it out again</button>
                            </p>
                        </div>
                    </div>
                )}
                {!empty && rows && <TestsExplainer crewAssessed={rows.rows.some((r) => r.crew?.state === 'assessed')} />}
            </div>
        </Block>
    );
}

/** The four tests; the fourth is worked out only for an operation's window. Folded until asked for. */
const TESTS = [
    { word: 'Shared', line: 'Visible or better.' },
    { word: 'Sound', line: 'Flyable, and cover has not lapsed.' },
    { word: 'Free', line: 'Not booked, lent or in storage for the window.' },
    { word: 'Crewable', line: 'Every seat held, and the certificates each seat asks for. From the operation and the Academy.' },
] as const;

function TestsExplainer({ crewAssessed }: { crewAssessed: boolean }) {
    return (
        <details className="group/tests rounded-lg border border-line-2 bg-panel/60 px-4 py-2.5" data-testid="ready-tests">
            <summary className={cx('flex cursor-pointer list-none items-center justify-between gap-2 rounded-sm max-md:min-h-11 [&::-webkit-details-marker]:hidden', KIT_FOCUS)}>
                <MonoLabel as="span" size="xs" tone="faint" weight="semibold" className="tracking-[0.16em]">What the test is</MonoLabel>
                <i aria-hidden="true" className="fa-solid fa-chevron-down text-[10px] text-faint transition-transform duration-150 group-open/tests:rotate-180" />
            </summary>
            <ol className="mt-3 mb-1 grid gap-3 sm:grid-cols-2">
                {TESTS.map((t, i) => (
                    <li key={t.word} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-2.5">
                        <span aria-hidden="true" className={cx('mt-0.5 inline-flex size-5 items-center justify-center rounded-[5px] font-mono text-[10.5px] font-bold', i === 3 && !crewAssessed ? 'border border-dashed border-line-strong text-faint' : 'bg-accent text-on-accent')}>{i + 1}</span>
                        <span className="text-[12.5px] leading-[1.5] text-mute"><span className="font-semibold text-ink">{t.word}.</span> {t.line}</span>
                    </li>
                ))}
            </ol>
        </details>
    );
}

// ── the rail ─────────────────────────────────────────────────────────────────────────────────────────────

function OpsComing({ ops, read, onRetry, bookings, window, weekFailed, nowMs, time, onPlan }: {
    ops: readonly UpcomingOperation[]; read: OperationsReadState; onRetry: () => void; bookings: readonly FleetBookingView[] | null; window: { startsAt: string; endsAt: string } | null; weekFailed: boolean;
    nowMs: number; time: Time; onPlan: (id: string) => void;
}) {
    const shown = ops.slice(0, 5);
    return (
        <Block icon="fa-crosshairs" title="Operations coming up" testId="overview-ops">
            {read === 'unavailable' && shown.length === 0 ? <Unavailable what="the operations" onRetry={onRetry} className="px-4 py-4 md:px-5" />
                : shown.length === 0 && read === 'loading' ? <BlockSkeleton rows={2} label="Loading the operations" className="px-4 py-4 md:px-5" />
                : shown.length === 0 ? <p className="px-4 py-4 md:px-5 text-[13px] text-mute">No operation is coming up.</p> : (
                <ul className="flex flex-col">
                    {shown.map((o) => {
                        const tally = opTally(bookings, window, o, nowMs);
                        const words = tally ? [`${tally.booked} booked`, tally.asked > 0 ? `${tally.asked} asked` : 'none asked'].join(' · ') : null;
                        return (
                            <li key={o.id} className="flex items-center gap-3 border-t border-line-2 first:border-t-0 px-4 py-3 md:px-5" data-op={o.id}>
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-[14px] font-bold text-ink">{`Op ${o.name}`}</span>
                                    <span className="block text-[12.5px] text-mute">{[time.short(o.scheduledStart as string), words].filter(Boolean).join(' · ')}</span>
                                </span>
                                <ActionButton variant="ghost" size="sm" className="shrink-0 max-md:min-h-11" onClick={() => onPlan(o.id)} data-action="plan-hulls">Plan hulls</ActionButton>
                            </li>
                        );
                    })}
                </ul>
            )}
            {/* A refresh that failed over a list on hand keeps the list and says so. */}
            {read === 'unavailable' && shown.length > 0 && (
                <div ref={FOCUS_TO_HEADING} role="status" className="flex flex-wrap items-center gap-x-3 border-t border-line-2 px-4 py-1.5 md:px-5" data-testid="ops-refresh-failed">
                    <span className="text-[12px] text-warn">{"Couldn't refresh."}</span>
                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={onRetry}>Try again</ActionButton>
                </div>
            )}
            {read !== 'unavailable' && shown.length > 0 && weekFailed && <p className="border-t border-line-2 px-4 py-2 md:px-5 text-[12px] text-warn" data-testid="ops-tally-unavailable">{"Couldn't read what each one holds."}</p>}
        </Block>
    );
}

function WhatYouCanDo({ shell, ops, sharedCount, onAsk }: { shell: FleetShellApi; ops: readonly UpcomingOperation[]; sharedCount: number | null; onAsk: () => void }) {
    const cards: Array<{ key: string; icon: string; label: string; line: string; onClick: () => void; lead?: boolean }> = [];
    if (ops[0]) cards.push({ key: 'plan', icon: 'fa-crosshairs', label: 'Plan hulls for an operation', line: 'See what is clear in its window, and ask owners', onClick: () => shell.open('hulls', null, { op: ops[0].id }), lead: true });
    cards.push({ key: 'find', icon: 'fa-magnifying-glass', label: 'Find a hull', line: sharedCount !== null ? `Search all ${sharedCount.toLocaleString('en-GB')} shared hulls` : 'Search every hull you can see', onClick: () => shell.open('hulls') });
    if (shell.has('fleet:manage')) {
        cards.push({ key: 'book', icon: 'fa-calendar-days', label: 'Book a hull on the calendar', line: 'The week, hull by hull', onClick: () => shell.open('bookings') });
        cards.push({ key: 'setup', icon: 'fa-warehouse', label: 'Set up berths', line: 'Where hulls live, and how many each place holds', onClick: () => shell.open('setup') });
        if (shell.has('fleet:view')) cards.push({ key: 'groups', icon: 'fa-sitemap', label: 'Arrange command groups', line: 'Who leads which hulls', onClick: () => shell.open('setup', null, { tab: 'groups' }) });
        cards.push({ key: 'ask', icon: 'fa-hand', label: 'Ask owners to share a hull', line: 'Owners of one capability are asked to pledge', onClick: onAsk });
    }
    return (
        <Block icon="fa-bolt" title="What you can do" testId="overview-can-do">
            <ul className="flex flex-col gap-2 p-3">
                {cards.map((c) => (
                    <li key={c.key}>
                        <button type="button" onClick={c.onClick} data-action={c.key}
                            className={cx('group/act flex w-full items-center gap-3 rounded-xl border px-3.5 py-3 text-left transition-[border-color,background-color,transform] duration-150 active:scale-[0.99]', KIT_FOCUS,
                                c.lead ? 'border-accent-line bg-accent-soft hover:border-accent' : 'border-line bg-panel-2 hover:border-line-strong')}>
                            <i aria-hidden="true" className={cx('fa-solid w-5 text-center text-[14px] text-accent', c.icon)} />
                            <span className="min-w-0 flex-1">
                                <span className="block text-[13.5px] font-semibold text-ink">{c.label}</span>
                                <span className="mt-0.5 block text-[12px] leading-[1.4] text-mute">{c.line}</span>
                            </span>
                            <i aria-hidden="true" className="fa-solid fa-chevron-right text-[9px] text-trace transition-transform duration-150 group-hover/act:translate-x-0.5" />
                        </button>
                    </li>
                ))}
            </ul>
        </Block>
    );
}
