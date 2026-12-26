import React, { useMemo, useState } from 'react';
import type { FleetAllyLentHull, FleetBerthsView, FleetBookingView, FleetHangarCan, FleetHangarView, FleetHull, FleetLoanView } from '../../../../types';
import type { HullCondition } from '../../../../lib/fleet/condition';
import { ActionButton, MemberChip, MonoLabel, PAGE_SIZES, Pager, Popover, StatusChip, TextInput, overdueWords, usePagedRows, usePageSize } from '../../../shared/ui';
import { ExtendDialog, NameBorrowerDialog, ReturnDialog } from '../loans/LoanDialogs';
import { useLoanActs, type LoanDialogKind, type LoanTendCan } from '../loans/useLoanActs';
import { KIT_FOCUS } from '../../../shared/ui/surface/filterKit';
import { withViewTransition } from '../../../../lib/motion';
import { BerthDialog, ClaimDialog, ConditionDialog, RetireDialog, type DialogProps } from '../hull/HullDialogs';
import { rowMenu, type MenuItem, type RowDialog } from './hangarRows';
import { RetireSeveralDialog, type RetireSeveralAnswer } from './RetireSeveral';
import { cx } from '../../../shared/ui/surface/cx';
import { useConfig } from '../../../../contexts/ConfigContext';
import { useFleetRead } from '../useFleetRead';
import { berthNames, landBerths, landHangar } from '../fleetReads';
import { daysUntil } from '../../../../lib/fleet/condition';
import { committedThisWeek, coverDate, hullTitle, hullTone, isoDay, modelLine, opLabel, RUNG, sortByNeed, conditionWord, type HullNext } from '../fleetModel';
import { useFleetTime } from '../fleetTime';
import { useFleetPaint } from '../useFleetPaint';
import { goneBookings, paintBookings, paintHulls } from '../hull/hullPaint';
import { useOpenOperation } from '../useOpenOperation';
import { BlockSkeleton, HullImage, SkeletonBar, Unavailable } from '../shell/states';
import ClaimLadder from '../ladder/ClaimLadder';
import type { FleetShellApi } from '../shell/FleetShell';
import { guestLabelText } from '../../../../lib/guestLabel';
import { nameMark } from '../../../../lib/capture/marks';

/**
 * My hangar, the member's landing; what they have promised this week, then what they own.
 *
 *   First "Out on loan" (their hulls out, each with the loan's own acts from the
 *                         read's per-row `can`: Record the return, Nudge, Extend the loan; a carried loan's Name them and It's back) and "Lent to
 *                         you" (the hulls they borrow, each opening its record, the borrower's only control here), both with the overdue flag;
 *                         then bookings and requests on their hulls in the next seven days (a request to answer always). Drawn only when it holds
 *                         something, or when a part could not be read (the line says so). YOUR HANGAR the count, flyable / need work / private,
 *                         and the soonest cover lapse (the absolute date first). The hulls each as a thing they own; the catalogue's picture, the
 *                         state dot, the name and star, the model, the berth (or Lent out), the condition, what the org may do, what comes next;
 *                         sorted by what needs them, private hulls dimmed with a lock, retired ones folded away; each row's controls are one step
 *                         away; "Org may" is a button opening the claim dialog, the condition chip opens the condition dialog and (wide) the
 *                         berth cell the berth dialog, each with a pen like Org may's; the row's menu holds its writes (condition, berth,
 *                         retire). A hull is lent from its record. The section head's "Find in the org's fleet" opens Hulls (fleet:view): one
 *                         search field on the page, the hangar's own. Every control comes from the read's per-row `can` (the record's own rule),
 *                         hidden without it, never greyed; the row itself still opens the hull's record. The section head's Retire several, drawn
 *                         only while two or more live hulls carry `can.retire`, opens one dialog: pick them, one reason, the count typed; the
 *                         answer is per hull.
 *
 * Every figure comes from the server's `fleet_hangar` read (the member's own hulls only); a block it could not read says
 * so and offers Try again, and Register a hull never depends on it. An empty hangar shows the org's count from the
 * berths read (private hulls counted, never named) before its one line. Nothing here is another member's.
 */
const NO_BOOKINGS: FleetBookingView[] = [];

export default function HangarPage({ shell }: { shell: FleetShellApi }) {
    const hangar = useFleetRead('fleet_hangar', landHangar);
    const berths = useFleetRead('fleet_berths', landBerths);
    const { brandingConfig } = useConfig();
    const time = useFleetTime();
    // Every act paints at once and the hangar is read once after it (a berth's warning still a toast; the row has no line
    // for it); a refusal takes the paint back, its words on the row or in the open dialog.
    const fp = useFleetPaint(hangar.state, hangar.reload, 'toast');
    const openOp = useOpenOperation();
    const [ladder, setLadder] = useState(false);
    const [search, setSearch] = useState('');
    const [dialog, setDialog] = useState<{ kind: 'claim' | 'condition' | 'berth' | 'retire'; hull: FleetHull } | null>(null);
    const [loanDialog, setLoanDialog] = useState<{ kind: LoanDialogKind; hull: FleetHull; loan: FleetLoanView } | null>(null);
    const [several, setSeveral] = useState(false);
    // The day the page opened on: cover and "this week" are judged against it (a long-open page re-reads on any change).
    const [nowMs] = useState(() => Date.now());
    const todayIso = isoDay(nowMs);

    const view: FleetHangarView | null = hangar.state.status === 'ok' ? hangar.state.data : null;
    const berthsView = berths.state.status === 'ok' ? berths.state.data : null;
    const names = berths.state.status === 'loading' ? 'loading' : berthNames(berthsView);
    const aheadOk = !!view && view.ahead.status === 'ok';
    const aheadRead = view && view.ahead.status === 'ok' ? view.ahead.rows : NO_BOOKINGS;
    const hullsRead = view && view.hulls.status === 'ok' ? view.hulls.rows : null;
    // The read with the acts in flight painted over it: a condition, berth or claim level as chosen, a booking answered.
    const ahead = useMemo(() => paintBookings(aheadRead, fp.pending, 'keep'), [aheadRead, fp.pending]);
    const hulls = useMemo(() => (hullsRead ? paintHulls(hullsRead, fp.pending) : null), [hullsRead, fp.pending]);
    const busy = [...fp.pending.keys()].find((k) => k.startsWith('act:'))?.slice(4) ?? null;
    const outRows = view?.outOnLoan?.status === 'ok' ? view.outOnLoan.rows : null;
    const sorted = useMemo(
        () => (hulls ? sortByNeed(hulls, {
            todayIso, nowMs, ahead, aheadOk, when: time.short, day: time.date,
            loans: new Map((outRows ?? []).map((r) => [r.userShipId, r.loan] as const)),
        }) : null),
        // nowMs is read per render; the order only moves when the read does.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [hulls, ahead, aheadOk, outRows, todayIso, time],
    );

    const [pageSize, setPageSize] = usePageSize('fleet.hangar');
    const canRegister = shell.has('fleet:manage_own');
    const register = canRegister ? (
        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />} onClick={() => shell.open('register')} data-testid="register-hull-open">
            Register a hull
        </ActionButton>
    ) : null;

    if (hangar.state.status === 'loading') {
        return <div className="px-4 py-6 md:px-6"><BlockSkeleton rows={6} label="Loading your hangar" /></div>;
    }
    if (hangar.state.status !== 'ok' || !view) {
        return (
            <div className="px-4 py-10 md:px-6 flex flex-wrap items-center gap-x-6 gap-y-3" data-testid="hangar-unavailable">
                <Unavailable what="your hangar" onRetry={hangar.reload} />
                {register}
            </div>
        );
    }

    // A declined or cancelled booking leaves at once (the paint); a refusal brings it back with the server's words.
    const leaving = new Set([...goneBookings(fp.pending)].map((id) => `b-${id}`));
    // A row's claim level, condition or berth that did not change, in the server's words.
    const rowRefusal = (id: number): string | null => {
        for (const [field, what] of ROW_ACTS) { const w = fp.refusals.get(`hull:${id}:${field}`); if (w) return `${what} ${w}`; }
        return null;
    };

    const committed = committedThisWeek(ahead, nowMs);
    const byId = new Map((hulls ?? []).map((h) => [h.id, h] as const));
    // The promises with other people attached lead. A part the read could not fill is null (said so).
    const out: OutRow[] | null = view.outOnLoan?.status === 'unavailable' ? null
        : (view.outOnLoan?.status === 'ok' ? view.outOnLoan.rows : []).flatMap((r) => { const hull = byId.get(r.userShipId); return hull ? [{ hull, loan: r.loan, can: r.can }] : []; });
    const lentIn: InRow[] | null = view.lentToYou?.status === 'unavailable' ? null : (view.lentToYou?.status === 'ok' ? view.lentToYou.rows : []);
    // The hulls an ally lent the org that the viewer is named to fly, by model only.
    const allyIn: FleetAllyLentHull[] | null = view.lentByAllies?.status === 'unavailable' ? null : (view.lentByAllies?.status === 'ok' ? view.lentByAllies.rows : []);
    const lentAny = lentIn === null || lentIn.length > 0 || allyIn === null || allyIn.length > 0;
    const promised = !aheadOk || committed.length > 0 || out === null || out.length > 0 || lentAny;
    const live = sorted?.live ?? [];
    const term = search.trim().toLowerCase();
    const shown = term ? live.filter(({ hull }) => [hull.name, hull.ship?.name, hull.ship?.manufacturer].some((v) => (v ?? '').toLowerCase().includes(term))) : live;
    const canOf = (id: number): FleetHangarCan | null => (view.hulls.status === 'ok' ? view.hulls.can?.[String(id)] ?? null : null);
    // The bookings and requests that stand on a hull (the claim and retire dialogs say so); null when unread.
    const standingOf = (id: number) => (aheadOk ? ahead.filter((b) => b.userShipId === id).length : null);
    const closeDialog = () => { setDialog(null); setLoanDialog(null); setSeveral(false); fp.dialogClosed(); };
    // The row's Flyable and Private choices on the read's flags, as the record's (never over a live repair).
    const rowCan = dialog ? canOf(dialog.hull.id) : null;
    // The claim level, condition and berth paint the row and close at once (a refusal is said on the row); Retire waits.
    const dialogProps: DialogProps | null = dialog ? {
        hull: dialog.hull, standing: standingOf(dialog.hull.id), busy: busy !== null, onClose: closeDialog, can: { markFlyable: rowCan?.markFlyable, setPrivate: rowCan?.setPrivate },
        ...(dialog.kind === 'retire' ? { run: fp.run, refusal: fp.dialogRefusal } : { run: fp.paintNow, refusal: null }),
    } : null;
    const empty = hulls !== null && live.length === 0 && (sorted?.retired.length ?? 0) === 0;
    // The live hulls the read lets the viewer retire (its per-row flag); Retire several only for two or more.
    const retirable = live.map(({ hull }) => hull).filter((hull) => !hull.archived && canOf(hull.id)?.retire === true);
    // The dialog draws the answer row by row, so nothing is toasted.
    const sendSeveral = (payload: { userShipIds: number[]; reason: string; typedCount: string }) => fp.runValue<RetireSeveralAnswer>('fleet:retire_hulls', payload);
    const summary = view.summary.status === 'ok' ? view.summary : null;
    const ladderLink = (
        <button type="button" onClick={() => setLadder(true)} className="font-medium text-accent hover:underline rounded-sm outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line max-md:min-h-11">
            What each claim level means
        </button>
    );

    const committedCard = promised ? (
        <Committed
            rows={aheadOk ? committed : null}
            out={out}
            lentIn={lentIn}
            allyIn={allyIn}
            tends={canRegister}
            run={fp.bandRun}
            onLoanDialog={(kind, row) => setLoanDialog({ kind, hull: row.hull, loan: row.loan })}
            onOpenHull={(id) => shell.open(null, id)}
            byId={byId}
            time={time}
            busy={busy}
            leaving={leaving}
            onRetry={hangar.reload}
            onOpenOp={openOp}
            refusalOf={(id) => fp.refusals.get(`booking:${id}`) ?? null}
            onAnswer={(b, approve) => { void fp.paint('fleet:answer_booking', { bookingId: b.id, approve }); }}
            onCancel={(b) => { void fp.paint('fleet:cancel_booking', { bookingId: b.id }); }}
        />
    ) : null;

    return (
        <div className="px-4 py-5 md:px-6 md:py-6 flex flex-col gap-4" data-testid="hangar-page">
            {/* A member with no hull of their own still sees what is lent to them. */}
            {empty && lentAny && committedCard}
            {empty ? (
                <EmptyHangar register={register} org={orgOnPaper(berthsView, brandingConfig?.name, shell.has('fleet:view') ? () => shell.open('hulls') : null)} ladder={ladderLink} />
            ) : (
                <>
                    <div className={cx('grid gap-4', promised && 'lg:grid-cols-[2fr_1fr]')}>
                        {committedCard}
                        <YourHangar summary={summary} hulls={hulls ?? []} todayIso={todayIso} onRetry={hangar.reload} />
                    </div>

                    <section aria-labelledby="hulls-head" className="rounded-xl border border-line bg-panel overflow-hidden @container" data-testid="hangar-hulls">
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 md:px-5 border-b border-line-2">
                            <MonoLabel as="h2" id="hulls-head" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">Every hull you have registered</MonoLabel>
                            <span className="ml-auto hidden sm:inline font-mono text-[10px] uppercase tracking-[0.12em] text-faint">Sorted by what needs you</span>
                            {shell.has('fleet:view') && (
                                <ActionButton variant="ghost" size="sm" className="max-sm:ml-auto max-md:min-h-11" icon={<i className="fa-solid fa-rocket text-[10px]" aria-hidden="true" />}
                                    onClick={() => shell.open('hulls')} data-testid="hangar-org-find">
                                    {"Find in the org's fleet"}
                                </ActionButton>
                            )}
                            {retirable.length >= 2 && (
                                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-box-archive text-[10px]" aria-hidden="true" />}
                                    onClick={() => setSeveral(true)} data-testid="hangar-retire-several">
                                    Retire several
                                </ActionButton>
                            )}
                            {register}
                        </div>
                        {live.length >= 6 && (
                            <div className="px-4 pt-3 md:px-5">
                                <div className="relative max-w-sm">
                                    <i className="fa-solid fa-magnifying-glass pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[12px] text-faint" aria-hidden="true" />
                                    <TextInput type="search" aria-label="Search your hangar" placeholder="Search your hangar" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
                                </div>
                            </div>
                        )}
                        {hulls === null ? (
                            <Unavailable what="your hulls" onRetry={hangar.reload} className="px-5 py-4" />
                        ) : (
                            <>
                                <div aria-hidden="true" className={cx('hidden @4xl:grid gap-x-4 px-5 pt-3 pb-1 font-mono text-[9.5px] uppercase tracking-[0.14em] text-faint', ROW_COLS)}>
                                    <span className="pl-[64px]">Hull</span><span>Berth</span><span>Condition</span><span>Org may</span><span>Next</span><span />
                                </div>
                                <PagedHulls rows={shown} size={pageSize} onSize={setPageSize} resetKey={term}
                                    render={({ hull, next }, i) => (
                                        <HullRow key={hull.id} hull={hull} next={next} berth={berthWord(hull, names)} todayIso={todayIso} index={i} can={canOf(hull.id)} busy={busy} refusal={rowRefusal(hull.id)}
                                            onOpen={() => shell.open(null, hull.id)} onDialog={(kind) => setDialog({ kind, hull })} />
                                    )}
                                    empty={term && shown.length === 0 ? <li className="px-5 py-4 text-[13px] text-mute">No hull matches.</li> : null} />
                                {(sorted?.retired.length ?? 0) > 0 && <Retired hulls={sorted?.retired ?? []} onOpen={(id) => shell.open(null, id)} />}
                            </>
                        )}
                        <p className="flex items-center gap-x-1.5 px-5 py-3 border-t border-line-2 text-[12.5px]">
                            <i className="fa-solid fa-circle-info text-[11px] text-faint" aria-hidden="true" />
                            {ladderLink}
                        </p>
                    </section>
                </>
            )}
            <ClaimLadder open={ladder} onClose={() => setLadder(false)} />
            {several && <RetireSeveralDialog hulls={retirable} busy={busy !== null} onClose={closeDialog} send={sendSeveral} refusal={fp.dialogRefusal} />}
            {dialog && dialogProps && (
                dialog.kind === 'claim' ? <ClaimDialog {...dialogProps} />
                    : dialog.kind === 'condition' ? <ConditionDialog {...dialogProps} />
                        : dialog.kind === 'berth' ? <BerthDialog {...dialogProps} />
                            : <RetireDialog {...dialogProps} />
            )}
            {loanDialog?.kind === 'return' && <ReturnDialog loan={loanDialog.loan} hull={loanDialog.hull} busy={busy !== null} onClose={closeDialog} run={fp.run} refusal={fp.dialogRefusal} />}
            {loanDialog?.kind === 'extend' && <ExtendDialog loan={loanDialog.loan} hull={loanDialog.hull} busy={busy !== null} onClose={closeDialog} run={fp.run} refusal={fp.dialogRefusal} />}
            {loanDialog?.kind === 'name' && <NameBorrowerDialog loan={loanDialog.loan} hull={loanDialog.hull} busy={busy !== null} onClose={closeDialog} run={fp.run} refusal={fp.dialogRefusal} />}
        </div>
    );
}

/** "Jim's Rescue has 47 hulls on paper": every live hull in the org from the berths read (private ones counted, never named). */
function orgOnPaper(view: FleetBerthsView | null, orgName: string | null | undefined, onOpen: (() => void) | null): React.ReactNode {
    if (!view || view.berths.status !== 'ok' || view.unplaced.status !== 'ok') return null;
    const n = view.berths.rows.reduce((sum, b) => sum + b.occupants, 0) + view.unplaced.count;
    if (n === 0) return null;
    const words = `${orgName || 'The org'} has ${n.toLocaleString('en-GB')} ${n === 1 ? 'hull' : 'hulls'} on paper`;
    return onOpen
        ? <button type="button" onClick={onOpen} data-testid="hangar-empty-org" className="font-medium text-ink-2 hover:text-accent hover:underline rounded-sm outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line max-md:min-h-11">{words}</button>
        : <span data-testid="hangar-empty-org">{words}</span>;
}

type BerthCell = { text: string; quiet: boolean; lent?: boolean; loading?: boolean };

function berthWord(h: FleetHull, names: Map<number, string> | null | 'loading'): BerthCell {
    if (h.lentOut) return { text: 'Lent out', quiet: false, lent: true };
    if (h.berthId === null) return { text: h.inStorage ? 'Somewhere else · stored' : 'Somewhere else', quiet: true };
    if (names === 'loading') return { text: '', quiet: true, loading: true };
    if (names === null) return { text: 'Berth not loaded', quiet: true };
    const name = names.get(h.berthId);
    return { text: `${name ?? 'A berth'}${h.inStorage ? ' · stored' : ''}`, quiet: false };
}

function BerthText({ berth, className }: { berth: BerthCell; className?: string }) {
    if (berth.loading) return <span className={cx('items-center', className)} data-berth="loading"><SkeletonBar className="h-3 w-24" /></span>;
    return (
        <span className={cx('items-center min-w-0', berth.quiet ? 'text-faint' : 'text-ink-2', className)} data-berth="">
            {berth.lent && <i className="fa-solid fa-right-left mr-1.5 text-[10px] text-warn" aria-hidden="true" />}
            <span className="truncate">{berth.text}</span>
        </span>
    );
}

const TONE_DOT: Record<ReturnType<typeof hullTone>, string> = { ok: 'bg-ok', warn: 'bg-warn', risk: 'bg-risk', mute: 'bg-line-strong' };
const NEXT_TONE: Record<HullNext['tone'], string> = { risk: 'text-risk', warn: 'text-warn', accent: 'text-accent', mute: 'text-mute', ink: 'text-ink-2' };

/** The wide layout's columns: hull, berth, condition, org may, next, the row's menu. */
const ROW_COLS = '@4xl:grid-cols-[minmax(0,2.3fr)_minmax(0,1.3fr)_8rem_8rem_minmax(0,1.7fr)_2.75rem]';

/** The hulls, 25 a page (the reader's size); the Pager only once there are more than fit the smallest page. */
function PagedHulls<T>({ rows, size, onSize, resetKey, render, empty }: {
    rows: readonly T[]; size: number; onSize: (n: number) => void; resetKey: unknown; render: (row: T, index: number) => React.ReactNode; empty: React.ReactNode;
}) {
    const paged = usePagedRows(rows, size, resetKey);
    const headRef = React.useRef<HTMLUListElement>(null);
    return (
        <>
            <ul ref={headRef} tabIndex={-1} className="flex flex-col outline-hidden" aria-label={paged.pages > 1 ? `Your hulls, page ${paged.page} of ${paged.pages}` : 'Your hulls'}>
                {paged.rows.map((r, i) => render(r, i))}
                {empty}
            </ul>
            {paged.total > PAGE_SIZES[0] && (
                <Pager docked page={paged.page} pages={paged.pages} total={paged.total} noun="hulls" nounOne="hull" onPage={(n) => withViewTransition(() => paged.setPage(n))}
                    size={size} onSize={onSize} focusRef={headRef} label="Hangar pages" className="border-t border-line-2" />
            )}
        </>
    );
}

function HullRow({ hull, next, berth, todayIso, index, can, busy, refusal, onOpen, onDialog }: {
    hull: FleetHull; next: HullNext; berth: BerthCell; todayIso: string; index: number;
    /** What the owner may do to it (the read's per-row flags); null: nothing is offered. */
    can: FleetHangarCan | null;
    busy: string | null;
    /** What did not change on this row, in the server's words (its paint is back as the read has it). */
    refusal: string | null;
    onOpen: () => void;
    onDialog: (kind: RowDialog) => void;
}) {
    const title = hullTitle(hull);
    const priv = hull.claimLevel === 'private';
    const tone = hullTone(hull, todayIso);
    const orgMay = RUNG[hull.claimLevel].orgMay;
    const menu = rowMenu(hull, can);
    return (
        <li className={cx('group/hull relative sf-enter border-t border-line-2 first:border-t-0 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-4 md:px-5 py-2.5 min-h-14 hover:bg-panel-2', ROW_COLS)}
            style={{ '--sf-stagger': `${Math.min(index, 12) * 25}ms` } as React.CSSProperties} data-hull-row={hull.id} data-private={priv || undefined}>
            {/* The hull: its picture, the state dot, the name and star, the model. The name is the row's link to its record. */}
            <span className="contents @4xl:flex @4xl:items-center @4xl:gap-4 @4xl:min-w-0">
                <span className="shrink-0 self-start mt-1 @4xl:mt-0 @4xl:self-center">
                    <HullImage src={hull.ship?.imageUrl} alt="" className={cx('w-12 h-7 rounded-md', priv && 'opacity-60')} />
                </span>
                <span className="min-w-0">
                    <button type="button" onClick={onOpen} data-row-open=""
                        aria-label={`${title}, ${modelLine(hull.ship)}. ${conditionWord(hull.condition)}. ${next.text}. Open its record`}
                        className={cx('flex max-w-full items-center gap-1.5 text-left text-[14.5px] font-bold tracking-[-0.005em] outline-hidden',
                            "after:absolute after:inset-0 after:content-[''] focus-visible:after:outline-solid focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent-line",
                            priv ? 'text-mute' : 'text-ink')}>
                        <span aria-hidden="true" className={cx('size-2 shrink-0 rounded-full', TONE_DOT[tone])} />
                        <span className="truncate">{title}</span>
                        {hull.isPrimary && <i className="fa-solid fa-star text-[11px] text-accent" aria-label="Primary" />}
                        {priv && <i className="fa-solid fa-lock text-[10px] text-faint" aria-label="Private" />}
                    </button>
                    <span className="block truncate text-[12px] text-dim">
                        <span className="@md:hidden">{modelLine(hull.ship, { role: false })}</span>
                        <span className="hidden @md:inline">{modelLine(hull.ship)}</span>
                    </span>
                    {/* Below the wide layout the berth folds into the hull's line. */}
                    <BerthText berth={berth} className="@4xl:hidden flex text-[12px]" />
                </span>
            </span>
            {can?.reportOrMove && !hull.lentOut && !hull.archived ? (
                <button type="button" onClick={() => onDialog('berth')} data-action="berth" aria-label={`Berth: ${berth.text || 'loading'}. Move ${title}`}
                    className={cx('relative z-base hidden @4xl:inline-flex min-w-0 max-w-full items-center gap-1.5 justify-self-start rounded-md border border-transparent px-1.5 -mx-1.5 min-h-8 text-left transition-[color,border-color] duration-150 hover:border-line hover:text-accent group/berth', KIT_FOCUS)}>
                    <BerthText berth={berth} className="flex text-[13px]" />
                    <i className="fa-solid fa-pen shrink-0 text-[9px] text-faint opacity-60 group-hover/berth:text-accent" aria-hidden="true" />
                </button>
            ) : <BerthText berth={berth} className="hidden @4xl:flex text-[13px]" />}
            <span className="justify-self-end @4xl:justify-self-start">
                {can?.reportOrMove && !hull.archived ? (
                    <button type="button" onClick={() => onDialog('condition')} data-action="condition" aria-label={`Condition: ${conditionWord(hull.condition)}. ${hull.condition === 'flyable' ? 'Report damage on' : 'Set the condition of'} ${title}`}
                        className={cx('relative z-base inline-flex items-center gap-1.5 rounded-md min-h-8 max-md:min-h-11 transition-transform duration-150 active:scale-[0.97] group/cond', KIT_FOCUS)}>
                        <StatusChip word={conditionWord(hull.condition)} />
                        <i className="fa-solid fa-pen text-[9px] text-faint opacity-60 group-hover/cond:text-accent group-hover/cond:opacity-100" aria-hidden="true" />
                    </button>
                ) : <StatusChip word={conditionWord(hull.condition)} />}
            </span>
            {/* Under the wide layout: what the org may do, what comes next and the menu share the row's second line. */}
            <span className="col-span-3 flex min-w-0 items-center gap-x-3 @4xl:contents">
                {can?.setClaim ? (
                    <button type="button" onClick={() => onDialog('claim')} data-action="claim" aria-label={`Org may: ${orgMay}. Change the claim level of ${title}`}
                        className={cx('relative z-base inline-flex shrink-0 items-center gap-1.5 justify-self-start rounded-md border px-2 min-h-8 max-md:min-h-11 font-mono text-[11.5px] font-semibold transition-[color,border-color,transform] duration-150 active:scale-[0.97]',
                            priv ? 'border-line text-faint hover:text-ink-2' : 'border-line text-ink-2 hover:border-accent-line hover:text-accent', KIT_FOCUS)}>
                        <span className="@4xl:hidden font-normal uppercase tracking-[0.1em] text-[10px] text-faint">Org may</span>
                        {orgMay}
                        <i className="fa-solid fa-pen text-[9px] opacity-60" aria-hidden="true" />
                    </button>
                ) : (
                    <span className={cx('shrink-0 font-mono text-[11.5px] font-semibold', priv ? 'text-faint' : 'text-ink-2')}>
                        <span className="@4xl:hidden font-normal uppercase tracking-[0.1em] text-[10px] text-faint mr-1.5">Org may</span>{orgMay}
                    </span>
                )}
                <span className={cx('min-w-0 flex-1 line-clamp-3 @4xl:line-clamp-2 text-[12.5px] leading-[1.4]', NEXT_TONE[next.tone])} data-next="">{next.text}</span>
                {menu.length > 0 ? <RowMenu title={title} items={menu} busy={busy !== null} onDialog={onDialog} /> : <span className="hidden @4xl:block" aria-hidden="true" />}
            </span>
            {refusal && <span className="col-span-full"><Refusal words={refusal} testId="row-refusal" /></span>}
        </li>
    );
}

/** A row's painted acts and what a refusal of each says before the server's words. */
const ROW_ACTS: ReadonlyArray<readonly [string, string]> = [
    ['claim', 'The claim level did not change.'], ['condition', 'The condition did not change.'], ['berth', 'It did not move.'],
];

/** The server's words where the act was made: the paint is back, and this says why. */
function Refusal({ words, testId }: { words: string; testId: string }) {
    return (
        <p role="alert" className="basis-full flex items-start gap-1.5 text-[12.5px] text-risk" data-testid={testId}>
            <i className="fa-solid fa-circle-exclamation mt-[3px] text-[11px]" aria-hidden="true" />
            <span className="min-w-0 wrap-break-word">{words}</span>
        </p>
    );
}

function RowMenu({ title, items, busy, onDialog }: { title: string; items: MenuItem[]; busy: boolean; onDialog: (k: RowDialog) => void }) {
    const [open, setOpen] = useState(false);
    const item = 'w-full flex items-center rounded-md px-2.5 min-h-10 max-md:min-h-11 text-left text-[13px] hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line';
    return (
        <span className="relative z-base ml-auto shrink-0 @4xl:ml-0 @4xl:justify-self-end">
            <Popover role="menu" label={`More for ${title}`} placement="bottom-end" open={open} onOpenChange={setOpen} className="w-56"
                trigger={(p) => (
                    <button type="button" {...p} aria-label={`More for ${title}`} aria-busy={busy || undefined} data-row-menu=""
                        className={cx('inline-flex size-9 max-md:size-11 items-center justify-center rounded-lg border border-transparent text-mute transition-[color,border-color,background-color,transform] duration-150 hover:border-line hover:bg-panel hover:text-ink active:scale-95', open && 'border-line bg-panel text-ink', KIT_FOCUS)}>
                        <i className="fa-solid fa-ellipsis text-[13px]" aria-hidden="true" />
                    </button>
                )}>
                {items.map((m) => (
                    <button key={m.key} type="button" role="menuitem" data-action={m.key}
                        onClick={() => { setOpen(false); onDialog(m.key); }}
                        className={cx(item, m.risk ? 'text-risk' : 'text-ink-2')}>
                        {m.label}
                    </button>
                ))}
            </Popover>
        </span>
    );
}

type OutRow = { hull: FleetHull; loan: FleetLoanView; can: LoanTendCan };
type InRow = { hull: FleetHull; loan: FleetLoanView };
type Run = (action: string, payload: Record<string, unknown>, done: string) => Promise<boolean>;

function Committed({ rows, out, lentIn, allyIn, tends, run, onLoanDialog, onOpenHull, byId, time, busy, leaving, refusalOf, onRetry, onOpenOp, onAnswer, onCancel }: {
    /** Null: the bookings could not be read. */
    rows: FleetBookingView[] | null;
    /** The viewer's hulls out on loan, and the hulls lent to them; null: that part could not be read. */
    out: OutRow[] | null;
    lentIn: InRow[] | null;
    /** Hulls an ally lent the org that the viewer is named to fly; null: that part could not be read. */
    allyIn: FleetAllyLentHull[] | null;
    tends: boolean;
    run: Run;
    onLoanDialog: (kind: LoanDialogKind, row: OutRow) => void;
    onOpenHull: (id: number) => void;
    byId: Map<number, FleetHull>;
    time: ReturnType<typeof useFleetTime>;
    busy: string | null;
    leaving: ReadonlySet<string>;
    /** The server's words for a booking whose answer or cancel was refused (the row is back). */
    refusalOf: (bookingId: string) => string | null;
    onRetry: () => void;
    onOpenOp: (id: string) => void;
    onAnswer: (b: FleetBookingView, approve: boolean) => void;
    onCancel: (b: FleetBookingView) => void;
}) {
    const ok = rows !== null && out !== null && lentIn !== null && allyIn !== null;
    const loans = (out?.length ?? 0) + (lentIn?.length ?? 0) + (allyIn?.length ?? 0) > 0 || out === null || lentIn === null || allyIn === null;
    return (
        <section aria-labelledby="committed-head" data-testid="hangar-committed"
            className={cx('sf-enter rounded-xl border p-5', ok ? 'border-accent-line bg-linear-to-br from-accent-soft to-panel' : 'border-line bg-panel')}>
            <MonoLabel as="h2" id="committed-head" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">Committed this week</MonoLabel>
            {out === null && <Unavailable what="your hulls out on loan" onRetry={onRetry} className="mt-3" />}
            {out && out.length > 0 && (
                <PromiseGroup label="Out on loan" testId="hangar-out-on-loan">
                    {out.map((r) => <OutLoanLine key={r.loan.id} row={r} time={time} busy={busy} tends={tends} run={run} onDialog={(k) => onLoanDialog(k, r)} onOpen={() => onOpenHull(r.hull.id)} />)}
                </PromiseGroup>
            )}
            {lentIn === null && <Unavailable what="the hulls lent to you" onRetry={onRetry} className="mt-3" />}
            {allyIn === null && <Unavailable what="the hulls an ally lent you" onRetry={onRetry} className="mt-3" />}
            {((lentIn?.length ?? 0) > 0 || (allyIn?.length ?? 0) > 0) && (
                <PromiseGroup label="Lent to you" testId="hangar-lent-to-you">
                    {(lentIn ?? []).map((r) => <LentInLine key={r.loan.id} row={r} time={time} onOpen={() => onOpenHull(r.hull.id)} />)}
                    {(allyIn ?? []).map((r) => <AllyLentLine key={r.loanId} row={r} time={time} />)}
                </PromiseGroup>
            )}
            {rows === null && <Unavailable what="your bookings" onRetry={onRetry} className="mt-3" />}
            {loans && (rows?.length ?? 0) > 0 && <MonoLabel as="h3" size="xs" tone="dim" className="mt-4 tracking-[0.14em]">This week</MonoLabel>}
            <ul className="mt-3 flex flex-col divide-y divide-line-2 empty:hidden">
                {(rows ?? []).map((b) => {
                    const hull = b.userShipId !== null ? byId.get(b.userShipId) : undefined;
                    const name = hull ? hullTitle(hull) : 'A hull';
                    const op = b.operation && b.operation.visible ? b.operation : null;
                    const ask = b.state === 'requested' && b.mineToAnswer;
                    const reserved = b.holderKind === 'owner_reserved';
                    const refused = refusalOf(b.id);
                    return (
                        <li key={b.id} className={cx('sf-enter flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0', leaving.has(`b-${b.id}`) && 'sf-leave')} data-booking={b.id}>
                            <i aria-hidden="true" className={cx('fa-solid text-[15px] w-5 text-center', ask ? 'fa-hand text-warn' : reserved ? 'fa-lock text-mute' : 'fa-calendar-check text-accent')} />
                            <div className="min-w-0 flex-1 basis-40">
                                <p className="text-[14.5px] text-ink">
                                    <span className="font-bold">{name}</span>
                                    <span className="text-ink-2"> · {reserved ? 'Reserved for yourself' : opLabel(b)}</span>
                                </p>
                                <p className="mt-0.5 text-[12.5px] text-mute">
                                    {time.span(b.startsAt, b.endsAt)}
                                    {ask && b.requestedUntil && <> · <span className="text-warn">answer by {time.short(b.requestedUntil)}</span></>}
                                    {!ask && !reserved && b.state === 'held' && b.createdBy !== null && (
                                        <> · booked by <MemberChip userId={b.createdBy} density="inline" /></>
                                    )}
                                </p>
                            </div>
                            <div className="ml-auto flex shrink-0 items-center gap-2">
                                {ask && (
                                    <>
                                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => onAnswer(b, false)}>Decline</ActionButton>
                                        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" onClick={() => onAnswer(b, true)}>Approve</ActionButton>
                                    </>
                                )}
                                {reserved && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => onCancel(b)}>Cancel</ActionButton>}
                                {!ask && op && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => onOpenOp(op.id)}>Open op</ActionButton>}
                            </div>
                            {refused && <Refusal words={refused} testId="booking-refusal" />}
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}

/** A group of the promises ("Out on loan", "Lent to you"), headed in the mono label the card's head wears. */
function PromiseGroup({ label, testId, children }: { label: string; testId: string; children: React.ReactNode }) {
    return (
        <div className="mt-3" data-testid={testId}>
            <MonoLabel as="h3" size="xs" tone="dim" className="tracking-[0.14em]">{label}</MonoLabel>
            <ul className="mt-2 flex flex-col divide-y divide-line-2" aria-label={label}>{children}</ul>
        </div>
    );
}

/** How a hull went out, in the line's words ("went out flyable"). */
const WENT_OUT: Readonly<Record<HullCondition, string>> = { flyable: 'flyable', needs_work: 'needing work', in_repair: 'in repair', destroyed: 'destroyed' };

/** One of the viewer's hulls out on loan: who has it, when it is due, the overdue flag, and the loan's own acts. */
function OutLoanLine({ row, time, busy, tends, run, onDialog, onOpen }: {
    row: OutRow; time: ReturnType<typeof useFleetTime>; busy: string | null; tends: boolean; run: Run; onDialog: (k: LoanDialogKind) => void; onOpen: () => void;
}) {
    const { hull, loan } = row;
    const acts = useLoanActs({ hull, loan, can: row.can, tends, busy, run, onDialog });
    const overdue = loan.state === 'overdue';
    const carried = loan.source === 'unrecorded' && loan.borrowerId === null && loan.borrowerLabel === null;
    return (
        <li className="sf-enter flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-1 last:pb-0" data-out-loan={hull.id} data-overdue={overdue || undefined}>
            <i aria-hidden="true" className={cx('fa-solid fa-right-left text-[15px] w-5 text-center', overdue ? 'text-warn' : 'text-accent')} />
            <div className="min-w-0 flex-1 basis-48">
                <p className="text-[14.5px] text-ink">
                    <button type="button" onClick={onOpen} className={cx('font-bold hover:underline underline-offset-2 rounded-sm', KIT_FOCUS)}>{hullTitle(hull)}</button>
                    <span className="text-ink-2"> · {carried ? 'lent out, nobody recorded' : loan.borrowerId !== null
                        ? <>on loan to <MemberChip userId={loan.borrowerId} density="inline" /></> : loan.guest ? <>on loan to <span {...nameMark()}>{guestLabelText(loan.guest)}</span></> : `on loan to ${loan.borrowerLabel ?? 'another org'}`}</span>
                </p>
                <p className="mt-0.5 text-[12.5px] text-mute">
                    {loan.dueAt ? `Due back ${time.date(loan.dueAt)}` : 'No due date recorded'}
                    {overdue && <> · <span className="font-semibold text-warn" data-loan-overdue="">{overdueWords(loan.daysOverdue)}</span></>}
                    {loan.conditionOut && ` · went out ${WENT_OUT[loan.conditionOut]}`}
                </p>
            </div>
            {acts.length > 0 && (
                <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
                    {acts.map((a) => (
                        <ActionButton key={a.key} variant={a.primary ? 'primary' : 'ghost'} size="sm" className="max-md:min-h-11" loading={a.loading} onClick={a.onClick} data-loan-act={a.key}>{a.label}</ActionButton>
                    ))}
                </div>
            )}
        </li>
    );
}

/** A hull lent to the viewer: whose it is, when it is due back, the overdue flag. Its name opens the record (the borrower's view). */
function LentInLine({ row, time, onOpen }: { row: InRow; time: ReturnType<typeof useFleetTime>; onOpen: () => void }) {
    const { hull, loan } = row;
    const overdue = loan.state === 'overdue';
    return (
        <li className="sf-enter flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-1 last:pb-0" data-lent-to-you={hull.id} data-overdue={overdue || undefined}>
            <i aria-hidden="true" className={cx('fa-solid fa-hand-holding text-[15px] w-5 text-center', overdue ? 'text-warn' : 'text-accent')} />
            <div className="min-w-0 flex-1 basis-48">
                <p className="text-[14.5px] text-ink">
                    <button type="button" onClick={onOpen} className={cx('font-bold hover:underline underline-offset-2 rounded-sm', KIT_FOCUS)}>{hullTitle(hull)}</button>
                    <span className="text-ink-2"> · lent to you{hull.owner ? <> by <MemberChip userId={hull.owner.id} person={{ id: hull.owner.id, name: hull.owner.name, avatarUrl: hull.owner.avatarUrl }} density="inline" /></> : hull.orgOwned ? ' by the org' : ''}</span>
                </p>
                <p className="mt-0.5 text-[12.5px] text-mute">
                    {loan.dueAt ? `Due back ${time.date(loan.dueAt)}` : 'No due date recorded'}
                    {overdue && <> · <span className="font-semibold text-warn" data-loan-overdue="">{overdueWords(loan.daysOverdue)}</span></>}
                </p>
            </div>
        </li>
    );
}

/** A hull an ally lent the org that the viewer is named to fly: its model and when it is due back, never its name or lender. */
function AllyLentLine({ row, time }: { row: FleetAllyLentHull; time: ReturnType<typeof useFleetTime> }) {
    return (
        <li className="sf-enter flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-1 last:pb-0" data-ally-lent={row.loanId} data-overdue={row.overdue || undefined}>
            <i aria-hidden="true" className={cx('fa-solid fa-handshake text-[15px] w-5 text-center', row.overdue ? 'text-warn' : 'text-accent')} />
            <div className="min-w-0 flex-1 basis-48">
                <p className="text-[14.5px] text-ink">
                    <span className="font-bold">{row.model}</span>
                    <span className="text-ink-2"> · lent by an allied org, for you to fly</span>
                </p>
                <p className="mt-0.5 text-[12.5px] text-mute">
                    {row.dueAt ? `Due back ${time.date(row.dueAt)}` : 'No due date recorded'}
                    {row.overdue && <> · <span className="font-semibold text-warn" data-loan-overdue="">{overdueWords(row.daysOverdue)}</span></>}
                </p>
            </div>
        </li>
    );
}

function YourHangar({ summary, hulls, todayIso, onRetry }: { summary: Extract<FleetHangarView['summary'], { status: 'ok' }> | null; hulls: FleetHull[]; todayIso: string; onRetry: () => void }) {
    if (!summary) {
        return (
            <section className="rounded-xl border border-line bg-panel p-5">
                <MonoLabel as="h2" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">Your hangar</MonoLabel>
                <Unavailable what="your totals" onRetry={onRetry} className="mt-3" />
            </section>
        );
    }
    const lapse = summary.soonestCoverLapse;
    const lapseHull = lapse ? hulls.find((h) => h.id === lapse.userShipId) : undefined;
    const days = lapse ? daysUntil(lapse.coverUntil, todayIso) : null;
    const dots: Array<{ key: string; n: number; words: string; hue: string }> = [
        { key: 'flyable', n: summary.flyable, words: 'flyable', hue: 'bg-ok' },
        { key: 'work', n: summary.needsWork, words: summary.needsWork === 1 ? 'needs work' : 'need work', hue: 'bg-warn' },
        { key: 'private', n: summary.private, words: 'you keep private', hue: 'bg-line-strong' },
    ];
    return (
        <section aria-labelledby="your-hangar-head" data-testid="hangar-summary" className="sf-enter rounded-xl border border-line bg-panel p-5 flex flex-col">
            <MonoLabel as="h2" id="your-hangar-head" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">Your hangar</MonoLabel>
            <p className="mt-3 flex items-baseline gap-2.5">
                {/* Keyed on the figure: a changed count settles in (the kit's entrance), once. */}
                <span key={summary.registered} className="sf-enter inline-block text-[44px] font-bold leading-none tracking-[-0.03em] text-ink tabular-nums" data-testid="hangar-count">{summary.registered}</span>
                <span className="text-[14px] text-ink-2">{summary.registered === 1 ? 'hull registered' : 'hulls registered'}</span>
            </p>
            <ul className="mt-3.5 flex flex-col gap-1.5">
                {dots.filter((d) => d.n > 0 || d.key === 'flyable').map((d) => (
                    <li key={d.key} className="flex items-center gap-2.5 text-[13px] text-ink-2">
                        <span aria-hidden="true" className={cx('size-2 rounded-[2px]', d.hue)} />
                        <span className="tabular-nums">{d.n}</span> {d.words}
                    </li>
                ))}
            </ul>
            {lapse && (
                <p className="mt-4 pt-3.5 border-t border-line-2 text-[12.5px] leading-[1.5] text-mute">
                    Cover on <span className="font-semibold text-ink">{lapseHull ? hullTitle(lapseHull) : 'a hull'}</span> lapses on {coverDate(lapse.coverUntil, todayIso)}
                    {days !== null && days >= 0 && <span className={days <= 14 ? 'text-warn' : undefined}>, in {days === 0 ? 'under a day' : `${days} ${days === 1 ? 'day' : 'days'}`}</span>}.
                </p>
            )}
        </section>
    );
}

function Retired({ hulls, onOpen }: { hulls: FleetHull[]; onOpen: (id: number) => void }) {
    return (
        <details className="group/ret border-t border-line-2">
            <summary className="flex cursor-pointer list-none items-center gap-2 px-5 py-3 font-mono text-[10.5px] uppercase tracking-[0.14em] text-faint hover:text-ink-2 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line max-md:min-h-11">
                <i className="fa-solid fa-chevron-right text-[9px] transition-transform duration-150 group-open/ret:rotate-90" aria-hidden="true" />
                Retired · {hulls.length}
            </summary>
            <ul className="pb-2">
                {hulls.map((h) => (
                    <li key={h.id}>
                        <button type="button" onClick={() => onOpen(h.id)} className="w-full flex items-center gap-3 px-5 py-2 text-left hover:bg-panel-2 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line max-md:min-h-11">
                            <span className="min-w-0 flex-1 truncate text-[13px] text-mute">{hullTitle(h)} <span className="text-faint">· {modelLine(h.ship)}</span></span>
                            <StatusChip word="Archived" size="sm" />
                            <span className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-faint">{h.archived?.reason === 'destroyed' ? 'Destroyed' : 'Sold'}</span>
                        </button>
                    </li>
                ))}
            </ul>
        </details>
    );
}

function EmptyHangar({ register, org, ladder }: { register: React.ReactNode; org: React.ReactNode; ladder: React.ReactNode }) {
    return (
        <section data-testid="hangar-empty" className="sf-enter relative overflow-clip rounded-xl border border-line bg-linear-to-br from-panel-2 to-panel px-6 py-12 md:px-10 md:py-16">
            <i aria-hidden="true" className="fa-solid fa-rocket absolute -right-6 -bottom-8 text-[180px] text-accent/[0.06] -rotate-12" />
            <MonoLabel size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">Your hangar</MonoLabel>
            <h2 className="mt-3 text-[26px] md:text-[30px] font-bold tracking-[-0.02em] text-ink">No hulls yet.</h2>
            {register && <div className="mt-6">{register}</div>}
            <p className="relative mt-5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-mute">
                {org}
                {org && <span aria-hidden="true" className="text-faint">·</span>}
                {ladder}
            </p>
        </section>
    );
}
