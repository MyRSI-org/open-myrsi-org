import React, { useMemo, useRef, useState } from 'react';
import { OperationStatus, type HydratedOperation } from '../../../../types';
import { ActionButton, Banner, Chip, MemberChip, MonoLabel, Popover, SkeletonRows, TextInput } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { cx } from '../../../shared/ui/surface/cx';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useHangarHulls, type HangarHulls } from '../../fleet/useHangarHulls';
import { useNotification } from '../../../../contexts/NotificationContext';
import { moduleOn } from '../../../../lib/modules';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import { OPERATION_TEXT_LIMITS } from '../../../../lib/operations/phase';
import { usePendingAct } from '../../../shared/ui/surface/usePendingAct';
import { RowRefusal } from '../plan/inPlace';
import { holeWords, mayActFor, openCertificatesOf, paintSeats, rankFill, seatActorOf, seatBoardModel, type ElementCard, type FillRow, type SeatActor, type SeatAsk, type SeatBoardModel, type SeatCell, type SeatPaint } from './seatModel';
import AddPeople from '../roster/AddPeople';
import { jumpTo } from '../roster/jump';
import { sortieWords, useSeatSorties, type SeatSorties } from './useSeatSorties';
import SeatRoleField from './SeatRoleField';
import SeatCertificateField from './SeatCertificateField';
import { useSeatCertificates, type SeatCertificateOption } from './useSeatCertificates';
import { useSeatHoldings } from './useSeatHoldings';
import { SEAT_NEEDS_CERT } from '../../../../lib/operations/seatCertificate';
import { NEEDS_REVIEW_WORDS } from '../../../../lib/certCurrency';
import type { SeatRoleWeight } from '../../../../lib/operations/splitBasis';

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const MONO_LINE = 'font-mono text-[9px] font-bold uppercase tracking-[0.1em] leading-none';
/** How many of "In, no seat yet" the fill panel names before "+N more". */
const FILL_SHOWN = 6;
/** How many of them are asked about (the server's own cap): a roster past it ranks from these. */
const HOLDINGS_ASKED = 50;

/** The detail view listens for this and reads the operation again (DataCoreContext relays the same one). */
const DETAIL_REFRESH_EVENT = 'app:realtime:operation-detail-refresh';

export interface SeatBoardProps {
    /** The operation as the detail read returned it (its shipSlots, participants and viewer flags). */
    operation: HydratedOperation;
    /** Admin & Logistics (claim, move, leave; hulls) or a live screen's board (take a seat, seat a late arrival). */
    mode: 'plan' | 'live';
    /** The wall's drawer: a control beside a seat's holder. The caller decides who it is for. */
    holderAction?: (holder: { userId: number; name: string }) => React.ReactNode;
}

type Notice = { tone: 'risk' | 'ok'; text: string } | null;
type Rpc = (action: string, payload: Record<string, unknown>) => Promise<unknown>;

/**
 * The seat board. A seat is optional since the rework: members claim one themselves, move to another or give
 * theirs up; an "Ask first" seat is asked for and command answers. Command (the operation's staff, a live RUN
 * deputy, and an accepted ally's officer for their own org's members) seats and unseats, through the same "Seat
 * someone" picker that adds people. The staff and deputies add elements, seats and places while it runs (each
 * live change is logged); removing a seat stays the staff's, before go-live. Every control is absent, never
 * greyed, for a viewer without the right.
 *
 * Mounted on Admin & Logistics and on the live screens: `SeatBoard({ operation, mode })`.
 */
export default function SeatBoard({ operation, mode, holderAction }: SeatBoardProps) {
    const { currentUser, hasPermission } = useAuth();
    const { rpcAction, orgMeta } = useData();
    const { claimSeat, releaseSeat, unassignSeat, bringHull, withdrawHull, operationsConfig } = useOperations();
    // The org's seat-role list for the role field (absent; unread, so nothing is offered or marked).
    const seatRoles = operationsConfig?.seatRoles ?? null;
    // The viewer's own hulls, read from their hangar when a Bring a hull menu opens (never the org's fleet).
    const { hulls: myHulls, load: loadMyHulls } = useHangarHulls();
    const { confirm } = useNotification();

    const me = currentUser?.id ?? null;
    // A seat's certificate is drawn, picked and ranked only while the Academy is on.
    const academyOn = moduleOn(orgMeta?.features as Record<string, { enabled?: boolean } | undefined> | undefined, 'academy');
    const certificates = useSeatCertificates();
    // The seats as the read holds them with the acts not yet read back painted over them.
    const certAskedRef = useRef(new Set<number>());
    // The server's words on a refusal (a RenderableDenial's sentence); a certificate's warning is noted for the confirm.
    const sendSeat: Rpc = async (action, payload) => {
        try {
            switch (action) {
                case 'operation:claim_seat': return await (payload.acceptUncertified
                    ? claimSeat(operation.id, Number(payload.slotId), undefined, { acceptUncertified: true })
                    : claimSeat(operation.id, Number(payload.slotId)));
                case 'operation:release_seat': return await releaseSeat(operation.id);
                case 'operation:remove_slot_assignment': return await unassignSeat(operation.id, Number(payload.targetUserId));
                default: return await rpcAction(action, payload);
            }
        } catch (e) {
            const r = opRefusalOf(e);
            if (action === 'operation:claim_seat' && r.code === SEAT_NEEDS_CERT) certAskedRef.current.add(Number(payload.slotId));
            throw Object.assign(new Error(r.message), r.code ? { code: r.code } : {});
        }
    };
    const seatPaint = usePendingAct<SeatPaint>({ slice: operation, send: sendSeat });
    const shownOperation = useMemo(() => paintSeats(operation, seatPaint.pending.values()), [operation, seatPaint.pending]);
    const model = useMemo(() => seatBoardModel(shownOperation, me, { academyOn }), [shownOperation, me, academyOn]);
    const flags = operation.viewer;
    const concluded = operation.status === OperationStatus.Concluded;
    const prelive = operation.status === OperationStatus.Planning || operation.status === OperationStatus.Scheduled;
    const actor = seatActorOf(operation, currentUser?.organizationId);
    // Command: seats, unseats and answers requests (an ally's officer for their own org's members only).
    const commands = !concluded && (actor.staff || actor.deputy || actor.allyOfficer);
    // Building: the staff and a live deputy add elements, seats and places, also while it runs (live class).
    const canBuild = !concluded && (actor.staff || actor.deputy);
    // Removing a seat stays the order's: the staff, before go-live (a seat that ran stays on the record).
    const canRemove = !!flags?.staff && prelive;
    // Command claims an Ask-first seat directly; a member asks for it.
    const claimsDirectly = !!flags?.staff || !!flags?.deputy;
    const canClaim = !concluded;
    // A hull is the HOST org's fleet booking: bring_hull / withdraw_hull are host-only on the server,
    // so an accepted ally's member never sees either (clicking would be a cross-org refusal).
    const hostMember = !!currentUser?.organizationId && operation.organizationId === currentUser.organizationId;
    const fleetOn = moduleOn(orgMeta?.features as Record<string, { enabled?: boolean } | undefined> | undefined, 'fleet');
    const canBringHulls = mode === 'plan' && !concluded && hostMember && fleetOn && hasPermission('fleet:manage_own');

    const [pending, setPending] = useState<string | null>(null);
    const [notice, setNotice] = useState<Notice>(null);
    const [seating, setSeating] = useState<SeatCell | null>(null);
    // The sorties of each member the fill panel suggests, read only by who can already assign the seat (the host's staff
    // or a live deputy; never an ally's officer, never a member). A guest (a negative key) is never asked about. Sorties
    // only, never a rate.
    const runStaff = !concluded && (actor.staff || actor.deputy);
    // Holders first, for whoever fills the seats; only while an open seat names a certificate (a guest is never asked about).
    const wanted = openCertificatesOf(model);
    const holdings = useSeatHoldings(operation.id, runStaff && wanted.length > 0 ? model.inNoSeat.map((p) => p.userId).filter((id) => id > 0).slice(0, HOLDINGS_ASKED) : [], wanted.map((c) => c.id));
    const fillRows = rankFill(model.inNoSeat, wanted, runStaff ? holdings : null);
    const suggested = runStaff ? fillRows.slice(0, FILL_SHOWN).map((p) => p.userId).filter((id) => id > 0) : [];
    const sorties = useSeatSorties(operation.id, suggested);

    const refreshDetail = () => {
        window.dispatchEvent(new CustomEvent(DETAIL_REFRESH_EVENT, { detail: { operationId: operation.id } }));
    };
    // Hulls still wait for the read (a booking is the Fleet's record, not drawn before it exists).
    const run = async (key: string, fn: () => Promise<unknown>) => {
        setPending(key);
        setNotice(null);
        try {
            await fn();
        } catch (e) {
            setNotice({ tone: 'risk', text: opRefusalOf(e).message });
        } finally {
            setPending(null);
            refreshDetail();
        }
    };

    // A seat act paints at once over the detail read and sends; the read after it takes the paint away. One act at a time per
    // person (or per seat, for its settings); a refusal takes the paint back and says why on the element the act was on (or
    // the requests panel), in the server's words.
    const [refused, setRefused] = useState<ReadonlyMap<string, string>>(() => new Map());
    // The words stand through the read the refusal asks for (it lands just after them) and go with the read after that: never
    // left under an element long after the board was read again.
    const [readOnce, setReadOnce] = useState<ReadonlySet<string>>(() => new Set());
    const [lastRead, setLastRead] = useState(operation);
    if (lastRead !== operation) {
        setLastRead(operation);
        if (refused.size > 0) {
            setRefused(new Map([...refused].filter(([where]) => !readOnce.has(where))));
            setReadOnce(new Set([...refused.keys()].filter((where) => !readOnce.has(where))));
        }
    }
    const forget = (where: string) => {
        setRefused((m) => { if (!m.has(where)) return m; const n = new Map(m); n.delete(where); return n; });
        setReadOnce((r) => { if (!r.has(where)) return r; const n = new Set(r); n.delete(where); return n; });
    };
    const paintAct = (where: string, key: string, paint: SeatPaint, action: string, payload: Record<string, unknown>) => {
        setNotice(null);
        forget(where);
        return seatPaint.act({ key, paint, action, payload: { operationId: operation.id, ...payload }, reconcile: refreshDetail });
    };
    const sayRefused = (where: string, words: string) => {
        forget(where);
        setRefused((m) => new Map(m).set(where, words));
    };
    const whereOf = (slot: { id: number; parentSlotId?: number }) => `element:${slot.parentSlotId ?? slot.id}`;
    const meAs = currentUser ? { name: currentUser.name, avatarUrl: currentUser.avatarUrl } : undefined;

    // A seat's certificate warns and never refuses: the server's words are the member's confirm, and yes takes the seat.
    const claim = async (cell: SeatCell) => {
        if (me == null) return;
        const where = whereOf(cell.slot);
        const take = (acceptUncertified: boolean) => paintAct(where, `who:${me}`, { kind: 'seat', userId: me, slotId: cell.slot.id, person: meAs },
            'operation:claim_seat', { slotId: cell.slot.id, ...(acceptUncertified ? { acceptUncertified: true } : {}) });
        const out = await take(false);
        if (out.ok) return;
        if (!certAskedRef.current.delete(cell.slot.id)) { sayRefused(where, out.words); return; }
        const ok = await confirm({ title: 'This seat needs a certificate', message: out.words, confirmText: 'Take the seat', variant: 'warning' });
        if (!ok) return;
        const again = await take(true);
        if (!again.ok) sayRefused(where, again.words);
    };
    const leave = async () => {
        const mine = model.mine;
        if (me == null || !mine) return;
        const live = operation.status === OperationStatus.Active;
        const ok = await confirm({
            title: 'Leave this seat?',
            message: live
                ? 'You stay on the operation; your seat time stops.'
                : 'You stay on the operation without a seat.',
            confirmText: 'Leave the seat',
            variant: 'warning',
        });
        if (!ok) return;
        const where = whereOf(mine.slot);
        const out = await paintAct(where, `who:${me}`, { kind: 'unseat', userId: me }, 'operation:release_seat', {});
        if (!out.ok) sayRefused(where, out.words);
    };
    const unseat = async (userId: number) => {
        const cell = model.elements.flatMap((e) => e.seats).find((c) => c.holders.some((x) => x.userId === userId));
        const where = cell ? whereOf(cell.slot) : 'board';
        const out = await paintAct(where, `who:${userId}`, { kind: 'unseat', userId }, 'operation:remove_slot_assignment', { targetUserId: userId });
        if (!out.ok) sayRefused(where, out.words);
    };
    const ask = async (cell: SeatCell) => {
        if (me == null) return;
        const where = whereOf(cell.slot);
        const out = await paintAct(where, `who:${me}`, { kind: 'ask', userId: me, slotId: cell.slot.id, person: meAs }, 'operation:request_seat', { slotId: cell.slot.id });
        if (!out.ok) sayRefused(where, out.words);
    };
    const withdrawAsk = async () => {
        if (me == null) return;
        const out = await paintAct('asks', `who:${me}`, { kind: 'withdraw', userId: me }, 'operation:withdraw_seat_request', {});
        if (!out.ok) sayRefused('asks', out.words);
    };
    const answer = async (a: SeatAsk, approve: boolean) => {
        const paint: SeatPaint = approve ? { kind: 'seat', userId: a.userId, slotId: a.slotId, person: { name: a.name, avatarUrl: a.avatarUrl } } : { kind: 'withdraw', userId: a.userId };
        const out = await paintAct('asks', `who:${a.userId}`, paint, 'operation:answer_seat_request', { askId: a.askId, approve });
        if (!out.ok) sayRefused('asks', out.words);
    };
    const slotAct = async (slot: { id: number; parentSlotId?: number }, paint: SeatPaint, data: Record<string, unknown>) => {
        const where = whereOf(slot);
        const out = await paintAct(where, `slot:${slot.id}`, paint, 'operation:update_ship_slot', { slotId: slot.id, data });
        if (!out.ok) sayRefused(where, out.words);
    };
    const setAskFirst = (cell: SeatCell) => slotAct(cell.slot, { kind: 'slot', slotId: cell.slot.id, askFirst: !cell.askFirst }, { askFirst: !cell.askFirst });
    const setCertificate = (cell: SeatCell, certificationId: number | null) => {
        const picked = certificationId === null ? null : (certificates?.find((c) => c.id === certificationId) ?? null);
        const paint: SeatPaint = certificationId === null || picked
            ? { kind: 'slot', slotId: cell.slot.id, certificate: picked ? { id: picked.id, name: picked.name } : null }
            : { kind: 'slot', slotId: cell.slot.id };
        return slotAct(cell.slot, paint, { requiredCertificationId: certificationId });
    };
    const setPlaces = (card: ElementCard, capacity: number) => slotAct(card.element, { kind: 'slot', slotId: card.element.id, capacity }, { capacity });

    // Seats the detail read could not load are said — never "No seats yet", never every seat Open with
    // a claim on it. Retry asks the shell to read the operation again.
    if (operation.seatsUnavailable) {
        return (
            <div className="@container" data-testid="seat-board" data-mode={mode}>
                <div className="flex flex-col gap-3">
                    <h3 className="text-[14px] font-semibold text-accent">Ships &amp; seats</h3>
                    <Banner tone="risk" variant="boxed" data-testid="seats-unavailable" icon={<i className="fa-solid fa-triangle-exclamation" />}
                        title={<>Couldn&apos;t read the seats.</>}
                        action={<ActionButton variant="link" size="sm" onClick={refreshDetail}>Try again</ActionButton>} />
                </div>
            </div>
        );
    }

    const live = mode === 'live';
    const shortLabel = model.total > 0 ? `${model.claimed} of ${model.total} claimed` : 'No seats yet';
    // The server sends an ally's officer their own org's requests only; the host's command sees all. The viewer's own
    // request is never theirs to answer (an ally's officer asks like a member): it is the panel's Withdraw.
    const commandAsks = commands ? model.asks.filter((a) => !a.mine && (actor.allyOfficer || mayActFor(actor, a))) : [];
    // A refusal whose element or requests panel is gone after the read is said on the board's line instead.
    const placed = new Set([...model.elements.map((c) => `element:${c.element.id}`), ...(model.myAsk || commandAsks.length > 0 ? ['asks'] : [])]);
    const stray = [...refused].find(([where]) => !placed.has(where))?.[1] ?? null;

    return (
        <div className="@container" data-testid="seat-board" data-mode={mode}>
            <div className="flex flex-col gap-4 @min-[56rem]:flex-row @min-[56rem]:items-start">
                <div className="flex-1 min-w-0 flex flex-col gap-3.5">
                    <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
                        <h3 className="text-[14px] font-semibold text-accent">Ships &amp; seats</h3>
                        <MonoLabel size="sm" tone="faint" className="tracking-[0.08em]" data-testid="seat-count">{shortLabel}</MonoLabel>
                        <span className="flex-1" aria-hidden="true" />
                        {canBuild && <AddElement operationId={operation.id} count={model.elements.length} rpc={rpcAction} onDone={refreshDetail} />}
                    </div>
                    {model.myAsk && (
                        <SeatAsks asks={[]} mine={model.myAsk} anchor={commandAsks.length === 0} refusal={commandAsks.length === 0 ? refused.get('asks') ?? null : null} onAnswer={() => undefined} onWithdraw={() => { void withdrawAsk(); }} />
                    )}
                    {commandAsks.length > 0 && (
                        <SeatAsks asks={commandAsks} mine={null} refusal={refused.get('asks') ?? null} onAnswer={(a, approve) => { void answer(a, approve); }} onWithdraw={() => undefined} />
                    )}
                    <p role="status" aria-live="polite" className={cx('text-[12.5px] empty:hidden', notice?.tone === 'risk' || !notice ? 'text-risk' : 'text-ok')} data-testid="seat-notice">
                        {(notice?.text ?? stray) && <span key={notice?.text ?? stray} className="inline-block motion-safe:transition-[opacity,translate] motion-safe:duration-200 motion-safe:starting:opacity-0 motion-safe:starting:-translate-y-1">{notice?.text ?? stray}</span>}
                    </p>
                    {model.elements.length === 0 ? (
                        <div className="rounded-[13px] border border-dashed border-line-strong px-5 py-8 text-center text-[13px] text-dim">
                            {canBuild ? 'No seats yet. Add an element to give members seats to claim.' : 'No seats on this operation. You can join without one.'}
                        </div>
                    ) : model.elements.map((card) => (
                        <ElementCardView
                            key={card.element.id}
                            card={card}
                            model={model}
                            actor={actor}
                            hole={!concluded && model.hole?.element.id === card.element.id}
                            viewerHasSeat={!!model.mine}
                            live={live}
                            concluded={concluded}
                            seatRoles={seatRoles}
                            certificates={certificates}
                            onCertificate={(cell, id) => { void setCertificate(cell, id); }}
                            pending={pending}
                            canClaim={canClaim}
                            claimsDirectly={claimsDirectly}
                            commands={commands}
                            canBuild={canBuild}
                            canRemove={canRemove}
                            // `hull: null` is a booking the read could not resolve: neither is offered on it.
                            canBringHull={canBringHulls && card.element.hull !== null && !card.element.hull?.held && !card.element.parentSlotId}
                            canWithdrawHull={!concluded && hostMember && !!card.element.hull?.held && (card.element.hull.ownerId === me || !!flags?.staff)}
                            roster={operation.participants ?? []}
                            myShips={myHulls}
                            onLoadShips={loadMyHulls}
                            onClaim={(cell) => { void claim(cell); }}
                            onAsk={(cell) => { void ask(cell); }}
                            onWithdrawAsk={() => { void withdrawAsk(); }}
                            onLeave={() => { void leave(); }}
                            onSeatSomeone={(cell) => setSeating(cell)}
                            onUnseat={(id) => { void unseat(id); }}
                            holderAction={holderAction}
                            onAskFirst={(cell) => { void setAskFirst(cell); }}
                            onPlaces={(n) => { void setPlaces(card, n); }}
                            onBringHull={(shipId) => { void run(`hull-${card.element.id}`, () => bringHull(operation.id, card.element.id, shipId)); }}
                            onWithdrawHull={() => { void run(`hull-${card.element.id}`, () => withdrawHull(operation.id, card.element.id)); }}
                            operationId={operation.id}
                            rpc={rpcAction}
                            onBuilt={refreshDetail}
                            onRefused={(text) => setNotice({ tone: 'risk', text })}
                            refusal={refused.get(`element:${card.element.id}`) ?? null}
                        />
                    ))}
                </div>

                <aside className="flex flex-col gap-3.5 @min-[56rem]:w-[280px] @min-[56rem]:shrink-0" aria-label="Fill">
                    <FillPanel model={model} rows={fillRows} concluded={concluded} sorties={runStaff ? sorties : null} />
                </aside>
            </div>
            {seating && <AddPeople operation={operation} seat={seating} onClose={() => setSeating(null)} />}
        </div>
    );
}

// ── Seat requests (Ask-first seats, 021) ─────────────────────────────────────────────────────────

/**
 * The open requests command may answer (approve seats them; decline drops the request), or the viewer's own
 * request with Withdraw. A request is owed work on the server: answering it here clears the bell.
 */
function SeatAsks({ asks, mine, anchor = true, refusal, onAnswer, onWithdraw }: {
    asks: readonly SeatAsk[];
    mine: SeatAsk | null;
    /** Carries the "seat-asks" home (the requests' jump target); the command list takes it when both show. */
    anchor?: boolean;
    /** The server's words for the last act here that was refused. */
    refusal: string | null;
    onAnswer: (a: SeatAsk, approve: boolean) => void;
    onWithdraw: () => void;
}) {
    if (mine) {
        return (
            <section id={anchor ? 'seat-asks' : undefined} data-op-home={anchor ? 'seat-asks' : undefined} aria-label="Your seat request" data-testid="seat-my-ask"
                className="scroll-mt-28 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[11px] border border-accent-line bg-accent-soft/40 px-4 py-3 motion-safe:animate-rise">
                <i className="fa-solid fa-hourglass-half text-[12px] text-accent" aria-hidden="true" />
                <p className="min-w-0 flex-1 text-[12.5px] text-ink">You asked for <span className="font-semibold">{mine.where}</span>. Waiting for an answer.</p>
                <ActionButton variant="ghost" size="sm" onClick={onWithdraw}>Withdraw</ActionButton>
                <RowRefusal words={refusal} className="basis-full" />
            </section>
        );
    }
    return (
        <section id="seat-asks" data-op-home="seat-asks" aria-labelledby="seat-asks-heading" data-testid="seat-asks"
            className="scroll-mt-28 rounded-[13px] border border-accent-line bg-accent-soft/40 px-4 py-3.5">
            <MonoLabel as="h4" id="seat-asks-heading" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">
                Seat requests · {asks.length}
            </MonoLabel>
            <ul className="mt-3 flex flex-col gap-2">
                {asks.map((a) => (
                    <li key={a.askId} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-line bg-panel px-3 py-2.5 motion-safe:animate-rise" data-testid="seat-ask">
                        <MemberChip userId={a.userId} person={{ id: a.userId, name: a.name, avatarUrl: a.avatarUrl }} density="row" className="min-w-0 flex-1 basis-[200px]"
                            meta={a.seatFull ? `${a.where} · full` : a.where} />
                        <span className="flex items-center gap-1.5">
                            {!a.seatFull && (
                                <ActionButton variant="ok" size="sm" onClick={() => onAnswer(a, true)} aria-label={`Approve ${a.name}: ${a.where}`}>Approve</ActionButton>
                            )}
                            <ActionButton variant="ghost" size="sm" onClick={() => onAnswer(a, false)} aria-label={`Decline ${a.name}: ${a.where}`}>Decline</ActionButton>
                        </span>
                    </li>
                ))}
            </ul>
            <RowRefusal words={refusal} className="mt-2.5" />
        </section>
    );
}

// ── The fill panel ───────────────────────────────────────────────────────────────────────────────

/**
 * "The hole that matters" and "Fill by element". `sorties` is run staff's alone: each named member's count beside them,
 * none where it was not read.
 */
function FillPanel({ model, rows, concluded, sorties }: { model: ReturnType<typeof seatBoardModel>; rows: readonly FillRow[]; concluded: boolean; sorties: SeatSorties | null }) {
    const hole = holeWords(model.hole);
    return (
        <>
            {/* Once the operation has concluded there is nothing left to fill: the hole is not asked for. */}
            {!concluded && (
            <section className="rounded-[13px] border border-accent-line bg-accent-soft/50 px-[17px] py-4" data-testid="seat-hole">
                <MonoLabel as="h4" size="sm" tone="accent" weight="bold" className="tracking-[0.18em]">The hole that matters</MonoLabel>
                <p className="mt-3 text-[13px] leading-relaxed text-ink">
                    {hole ? `${hole}.` : model.total > 0 ? 'Every seat is taken.' : 'No seats yet.'}
                </p>
                {model.inNoSeat.length > 0 && (
                    <>
                        <div className="h-px bg-accent-line my-3.5" aria-hidden="true" />
                        <MonoLabel as="div" size="xs" tone="faint" weight="bold">In, no seat yet: {model.inNoSeat.length}</MonoLabel>
                        <ul className="mt-2.5 flex flex-col gap-2">
                            {rows.slice(0, FILL_SHOWN).map((p) => {
                                const count = sorties?.get(p.userId);
                                const held = [...p.holds, ...p.review.map((name) => `${name} · ${NEEDS_REVIEW_WORDS}`)];
                                return (
                                    <li key={p.userId} className="flex min-w-0 flex-col gap-1" data-testid="seat-fill-row">
                                        <MemberChip userId={p.userId} person={{ id: p.userId, name: p.name, avatarUrl: p.avatarUrl }} density="inline" className="min-w-0" />
                                        {/* The pass's second line (9px mono): the sorties first, then what they hold. */}
                                        {(count !== undefined || held.length > 0) && (
                                            <span className="flex min-w-0 items-center gap-2" data-testid="seat-fill-line">
                                                {count !== undefined && <span className={cx(MONO_LINE, 'shrink-0 text-mute tabular-nums')} data-testid="seat-sorties">{sortieWords(count)}</span>}
                                                {held.length > 0 && <span className={cx(MONO_LINE, 'min-w-0 truncate', p.holds.length > 0 ? 'text-ok' : 'text-warn')} data-testid="seat-fill-holds">{held.join(', ')}</span>}
                                            </span>
                                        )}
                                    </li>
                                );
                            })}
                            {model.inNoSeat.length > FILL_SHOWN && <li className="font-mono text-[10px] text-dim">+{model.inNoSeat.length - FILL_SHOWN} more</li>}
                        </ul>
                    </>
                )}
            </section>
            )}
            {model.elements.length > 0 && (
                <section className="rounded-[13px] border border-line bg-panel px-[17px] py-4">
                    <MonoLabel as="h4" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">Fill by element</MonoLabel>
                    <ul className="mt-3.5 flex flex-col gap-3">
                        {model.elements.map((e) => {
                            const pct = e.total > 0 ? Math.round((e.claimed / e.total) * 100) : 0;
                            const tone = e.short === 0 ? 'bg-ok text-ok' : !concluded && model.hole?.element.id === e.element.id ? 'bg-risk text-risk' : 'bg-accent text-accent';
                            return (
                                <li key={e.element.id}>
                                    <div className="flex items-center gap-2">
                                        <span className="flex-1 min-w-0 truncate text-[11.5px] font-medium text-ink-2">{e.element.label}</span>
                                        <span className={cx('font-mono text-[10.5px]', tone.split(' ')[1])}>{e.claimed}/{e.total}</span>
                                    </div>
                                    <span className="block mt-2 h-1 rounded-full bg-well overflow-hidden" aria-hidden="true">
                                        <span className={cx('block h-full rounded-full transition-[width] duration-300', tone.split(' ')[0])} style={{ width: `${pct}%` }} />
                                    </span>
                                </li>
                            );
                        })}
                    </ul>
                </section>
            )}
        </>
    );
}

// ── An element ───────────────────────────────────────────────────────────────────────────────────

interface ElementCardViewProps {
    card: ElementCard;
    model: SeatBoardModel;
    actor: SeatActor;
    hole: boolean;
    viewerHasSeat: boolean;
    live: boolean;
    /** The operation has concluded (its hulls were released at close). */
    concluded: boolean;
    /** The org's seat-role list for Add seat's role field; null while unread. */
    seatRoles: readonly SeatRoleWeight[] | null;
    /** What a seat may ask for; null (the Academy off, no certificates): no picker is drawn. */
    certificates: readonly SeatCertificateOption[] | null;
    onCertificate: (cell: SeatCell, certificationId: number | null) => void;
    pending: string | null;
    canClaim: boolean;
    /** The staff and deputies take an Ask-first seat directly. */
    claimsDirectly: boolean;
    /** Seats, unseats and answers (staff, deputies, an ally's officer for their own). */
    commands: boolean;
    /** Adds elements, seats and places, and sets Ask first. */
    canBuild: boolean;
    /** Removes an empty seat or element (the staff, before go-live). */
    canRemove: boolean;
    canBringHull: boolean;
    canWithdrawHull: boolean;
    roster: HydratedOperation['participants'];
    myShips: HangarHulls;
    onLoadShips: () => void;
    onClaim: (cell: SeatCell) => void;
    onAsk: (cell: SeatCell) => void;
    onWithdrawAsk: () => void;
    onLeave: () => void;
    onSeatSomeone: (cell: SeatCell) => void;
    onUnseat: (userId: number, name: string) => void;
    holderAction?: SeatBoardProps['holderAction'];
    onAskFirst: (cell: SeatCell) => void;
    onPlaces: (capacity: number) => void;
    onBringHull: (userShipId: number) => void;
    onWithdrawHull: () => void;
    operationId: string;
    rpc: Rpc;
    onBuilt: () => void;
    onRefused: (text: string) => void;
    /** The server's words for the last seat act on this element that was refused (said where it was made). */
    refusal?: string | null;
}

function ElementCardView(props: ElementCardViewProps) {
    const { card, hole, live, canBuild, canRemove, canBringHull, canWithdrawHull, pending } = props;
    const { element } = card;
    const full = card.short === 0 && card.total > 0;
    // `undefined`: no booking. `null`: a booking the detail read could not resolve — said, never "No hull yet".
    const hull = element.hull;
    const hullUnknown = hull === null;
    // A booking that is no longer held: a lent hull returned to its owner, withdrawn before the end, or released at the close.
    const hullGone = !!hull && !hull.held ? (hull.returned ? 'Hull returned' : props.concluded ? 'Hull released' : 'Hull withdrawn') : null;
    const model = hull?.model ?? element.ship?.name ?? null;
    const status = full
        ? <Chip tone="ok" size="sm" data-testid="element-full">Full · {card.claimed}/{card.total}</Chip>
        : hole
            ? <Chip tone="risk" size="sm">{card.short} seat{card.short === 1 ? '' : 's'} short</Chip>
            // Nothing is claimable once the operation has concluded: the chip says what was held.
            : props.concluded
                ? <Chip size="sm">{card.claimed}/{card.total} held</Chip>
                : <Chip tone="accent" size="sm">Claimable now</Chip>;

    return (
        <article
            data-testid="seat-element"
            data-element={element.id}
            className={cx(
                'rounded-[13px] border bg-panel overflow-hidden transition-colors duration-300',
                full ? 'border-ok/30' : hole ? 'border-risk/30' : 'border-line',
            )}
        >
            <header className={cx('flex flex-wrap items-center gap-x-3 gap-y-2 px-[17px] py-3.5 border-b border-line-2', full && 'bg-ok/5', hole && 'bg-risk/4')}>
                <i className={cx('fa-solid', card.isGroup ? 'fa-users' : 'fa-rocket', 'text-[14px]', full ? 'text-ok' : hole ? 'text-risk' : 'text-mute')} aria-hidden="true" />
                <div className="min-w-0 flex-1 basis-[200px]">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                        <h4 className="text-[14px] font-bold uppercase leading-tight text-ink">{element.label}</h4>
                        {model && <span className="font-mono text-[10px] uppercase text-faint">{model}</span>}
                        {live && element.liveStatus && <Chip tone="info" size="sm">{element.liveStatus}</Chip>}
                    </div>
                    <div className="mt-2 font-mono text-[9.5px] uppercase leading-snug text-dim">
                        {[
                            hull?.held && hull.name.toLowerCase() !== element.label.toLowerCase() ? `Hull: ${hull.name}` : null,
                            hull?.held ? `Owner: ${ownerOf(props.roster, hull.ownerId)?.name ?? 'a member'}` : null,
                            hull === undefined && !card.isGroup ? 'No hull yet' : null,
                            `${card.total} seat${card.total === 1 ? '' : 's'}`,
                        ].filter(Boolean).join(' · ')}
                        {hullGone && <span className="text-warn"> · {hullGone}</span>}
                        {hullUnknown && <span className="text-warn" data-testid="hull-unknown"> · Couldn&apos;t read the hull</span>}
                    </div>
                </div>
                {status}
                {canBringHull && (
                    <BringHull ships={props.myShips} onOpen={props.onLoadShips} onPick={props.onBringHull} busy={pending === `hull-${element.id}`} label={element.label} />
                )}
                {canWithdrawHull && (
                    <ActionButton variant="ghost" size="sm" loading={pending === `hull-${element.id}`} onClick={props.onWithdrawHull}>Withdraw hull</ActionButton>
                )}
                {(canBuild || canRemove) && <ElementTools {...props} />}
            </header>
            <div className={cx('grid', card.isGroup ? 'grid-cols-1' : 'grid-cols-[repeat(auto-fit,minmax(150px,1fr))]')}>
                {card.seats.map((cell) => <SeatCellView key={cell.slot.id} {...props} cell={cell} />)}
            </div>
            <RowRefusal words={props.refusal} className="px-[17px] py-2.5" />
        </article>
    );
}

/** The hull owner as the roster carries them (a chip never fetches by id). */
const ownerOf = (roster: HydratedOperation['participants'], id: number) => {
    const p = roster.find((x) => x.userId === id);
    return p?.user ? { id, name: p.user.name, avatarUrl: p.user.avatarUrl } : null;
};

// ── A seat ───────────────────────────────────────────────────────────────────────────────────────

function SeatCellView({ cell, card, model, actor, viewerHasSeat, live, concluded, pending, canClaim, claimsDirectly, commands, canBuild, canRemove, certificates, onCertificate,
    onClaim, onAsk, onWithdrawAsk, onLeave, onSeatSomeone, onUnseat, holderAction, onAskFirst, operationId, rpc, onBuilt, onRefused }:
    ElementCardViewProps & { cell: SeatCell }) {
    const where = card.isGroup ? card.element.label : `${cell.label} on ${card.element.label}`;
    const eyebrow = card.isGroup ? `${cell.label} · ${cell.holders.length}/${cell.capacity}` : cell.label;
    const base = 'flex flex-col gap-3 px-3.5 py-[15px] min-h-[96px] border-r border-b border-line-2 text-left transition-colors duration-200';
    const askTag = cell.askFirst && (
        <span className="shrink-0 text-accent" title="Ask first" data-testid="seat-ask-first">
            <i className="fa-solid fa-lock text-[10px]" aria-hidden="true" /><span className="sr-only">Ask first</span>
        </span>
    );

    // What the seat asks for. A chip, never a lock: it warns and ranks, and the claim is still theirs to make.
    const certChip = cell.certificate && (
        <Chip tone="warn" size="sm" className="self-start max-w-full min-w-0" title={`Needs ${cell.certificate.name}`} data-testid="seat-certificate"><span className="truncate">Needs {cell.certificate.name}</span></Chip>
    );

    // The viewer's own named seat: one button, and it leaves the seat (until the close: then it is the record).
    if (cell.mine && !card.isGroup && !concluded) {
        return (
            <button
                type="button"
                onClick={onLeave}
                aria-label={`Your seat: ${where}. Leave this seat`}
                data-testid="seat-mine"
                className={cx(base, 'bg-accent-soft hover:bg-accent-soft/80 motion-safe:animate-rise', FOCUS)}
            >
                <span className={cx(MONO_LINE, 'text-accent')}>{eyebrow}</span>
                {certChip}
                <span className="flex items-center gap-2 text-[12.5px] font-semibold text-ink">
                    <i className="fa-solid fa-chair text-[11px] text-accent" aria-hidden="true" /> You
                </span>
                <span className={cx(MONO_LINE, 'text-accent')}>Leave this seat</span>
            </button>
        );
    }

    // After the close an empty seat is history, not an offer.
    const open = cell.open > 0 && !concluded;
    const empty = cell.open > 0 && concluded && cell.holders.length === 0;
    // An Ask-first seat is asked for by a member (one request at a time); command takes it directly.
    const asks = cell.askFirst && !claimsDirectly;
    const takeable = open && canClaim && !cell.mine;
    const claimable = takeable && !asks;
    const askable = takeable && asks && !cell.myAsk && !model.myAsk;
    const verb = asks
        ? (viewerHasSeat ? 'Ask to move here' : 'Ask for this seat')
        : viewerHasSeat ? 'Move here' : live ? 'Take this seat' : 'Claim';
    const onTake = asks ? onAsk : onClaim;
    // Command answers requests in the panel above; the seat says how many wait on it.
    const waiting = commands ? cell.asks.filter((a) => !a.mine).length : 0;

    // An open seat a member may take, with nothing else in it: the whole cell is the button (1h's CLAIM cell).
    if ((claimable || askable) && cell.holders.length === 0 && !commands && !canBuild) {
        return (
            <button
                type="button"
                onClick={() => onTake(cell)}
                aria-label={`${verb}: ${where}`}
                data-testid="seat-open"
                className={cx(base, asks ? 'bg-accent-soft/30 hover:bg-accent-soft/60' : 'bg-ok/4 hover:bg-ok/10', FOCUS)}
            >
                <span className={cx(MONO_LINE, asks ? 'text-accent' : 'text-ok')}>{eyebrow}</span>
                {certChip}
                <span className={cx('flex items-center gap-2 text-[12.5px] font-semibold', asks ? 'text-accent' : 'text-ok')}>
                    <i className={cx('fa-solid text-[11px]', asks ? 'fa-lock' : 'fa-chair')} aria-hidden="true" /> {asks ? 'Ask first' : 'Open'}
                </span>
                <span className={cx(MONO_LINE, asks ? 'text-accent' : 'text-ok')}>{verb}</span>
            </button>
        );
    }

    return (
        <div className={cx(base, open && 'bg-ok/4', cell.myAsk && 'bg-accent-soft/40')} data-testid={open ? 'seat-open' : 'seat-taken'} data-seat={cell.slot.id}>
            <span className="flex min-w-0 items-center gap-x-2">
                <span className={cx(MONO_LINE, 'min-w-0 truncate', open ? 'text-ok' : 'text-faint')}>{eyebrow}</span>
                <span className="flex-1" aria-hidden="true" />
                {!canBuild && askTag}
            </span>
            {certChip}
            {cell.holders.length > 0 && (
                <ul className="flex flex-col gap-2">
                    {cell.holders.map((h) => (
                        <li key={h.userId} className="flex items-center gap-2 min-w-0">
                            <MemberChip userId={h.userId} person={{ id: h.userId, name: h.name, avatarUrl: h.avatarUrl }} density="inline" className="min-w-0" />
                            {card.isGroup && holderAction && <span className="ml-auto shrink-0">{holderAction(h)}</span>}
                            {/* A shared seat's holders each carry their own unseat; a named seat's sits in its footer. */}
                            {commands && card.isGroup && mayActFor(actor, h) && (
                                <button
                                    type="button"
                                    onClick={() => onUnseat(h.userId, h.name)}
                                    aria-label={`Unseat ${h.name}`}
                                    data-testid="seat-unseat"
                                    className={cx('ml-auto shrink-0 size-6 rounded-md text-dim hover:text-risk hover:bg-ghost', FOCUS)}
                                >
                                    <i className="fa-solid fa-xmark text-[10px]" aria-hidden="true" />
                                </button>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {open && cell.holders.length === 0 && (
                <span className="flex items-center gap-2 text-[12.5px] font-semibold text-ok">
                    <i className="fa-solid fa-chair text-[11px]" aria-hidden="true" /> Open
                </span>
            )}
            {empty && <span className="text-[12.5px] text-faint" data-testid="seat-empty">Empty</span>}
            {waiting > 0 && (
                <button type="button" onClick={() => jumpTo('seat-asks')} className={cx(MONO_LINE, 'self-start text-accent hover:text-accent-hover rounded-sm', FOCUS)} data-testid="seat-waiting">
                    {waiting} asking
                </button>
            )}
            <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1.5">
                {cell.mine && !concluded && (
                    <button type="button" onClick={onLeave} className={cx(MONO_LINE, 'text-accent hover:text-accent-hover rounded-sm', FOCUS)} data-testid="seat-mine">
                        Yours · leave this seat
                    </button>
                )}
                {cell.myAsk && (
                    <button type="button" onClick={onWithdrawAsk} className={cx(MONO_LINE, 'text-accent hover:text-accent-hover rounded-sm', FOCUS)} data-testid="seat-asked"
                        aria-label={`You asked for ${where}. Withdraw the request`}>
                        Asked · withdraw
                    </button>
                )}
                {(claimable || askable) && (
                    <button type="button" onClick={() => onTake(cell)} aria-label={`${verb}: ${where}`} className={cx(MONO_LINE, asks ? 'text-accent hover:text-ink' : 'text-ok hover:text-ink', 'rounded-sm', FOCUS)}>
                        {verb}
                    </button>
                )}
                {!open && !cell.mine && !empty && <span className={cx(MONO_LINE, 'text-faint')}>Taken</span>}
                {!card.isGroup && holderAction && cell.holders.map((h) => <React.Fragment key={`action-${h.userId}`}>{holderAction(h)}</React.Fragment>)}
                {commands && !card.isGroup && cell.holders.filter((h) => mayActFor(actor, h)).map((h) => (
                    <button
                        key={h.userId}
                        type="button"
                        onClick={() => onUnseat(h.userId, h.name)}
                        aria-label={`Unseat ${h.name}`}
                        data-testid="seat-unseat"
                        className={cx(MONO_LINE, 'text-dim hover:text-risk rounded-sm', FOCUS)}
                    >
                        Unseat
                    </button>
                ))}
                {commands && open && (
                    <button type="button" onClick={() => onSeatSomeone(cell)} aria-haspopup="dialog" aria-label={`Seat someone: ${where}`} className={cx(MONO_LINE, 'text-accent hover:text-accent-hover rounded-sm', FOCUS)}>
                        Seat someone
                    </button>
                )}
                {canRemove && !card.isGroup && cell.holders.length === 0 && cell.asks.length === 0 && (
                    <RemoveSlot label={cell.label} slotId={cell.slot.id} operationId={operationId} rpc={rpc} onDone={onBuilt} onRefused={onRefused} />
                )}
                {canBuild && (
                    <span className="-my-1.5 -mr-1 ml-auto flex items-center">
                        {certificates && <SeatCertificateControl cell={cell} where={where} options={certificates} onPick={onCertificate} />}
                        <button type="button" onClick={() => onAskFirst(cell)} aria-pressed={cell.askFirst} aria-label={`Ask first: ${where}`} data-testid="seat-ask-toggle"
                            title={cell.askFirst ? 'Asks first' : 'Ask first'}
                            className={cx('grid size-6 place-items-center rounded-md hover:bg-ghost', cell.askFirst ? 'text-accent hover:text-accent-hover' : 'text-faint hover:text-ink', FOCUS)}>
                            <i className={cx('fa-solid text-[10px]', cell.askFirst ? 'fa-lock' : 'fa-lock-open')} aria-hidden="true" />
                        </button>
                    </span>
                )}
            </div>
        </div>
    );
}

/** A seat's Needs a certificate, for whoever builds the board: a pick in a popover, kept out of the seat's way until asked for. */
function SeatCertificateControl({ cell, where, options, onPick }: { cell: SeatCell; where: string; options: readonly SeatCertificateOption[]; onPick: ElementCardViewProps['onCertificate'] }) {
    const [open, setOpen] = useState(false);
    return (
        <Popover
            open={open}
            onOpenChange={setOpen}
            label={`Needs a certificate: ${where}`}
            role="dialog"
            placement="bottom-end"
            className="w-64"
            trigger={(t) => (
                <button {...t} type="button" aria-label={`Needs a certificate: ${where}`} title="Needs a certificate" data-testid="seat-certificate-control"
                    className={cx('grid size-6 place-items-center rounded-md hover:bg-ghost', cell.certificate ? 'text-warn' : 'text-faint hover:text-ink', FOCUS)}>
                    <i className="fa-solid fa-certificate text-[10px]" aria-hidden="true" />
                </button>
            )}
        >
            <div className="p-1">
                <SeatCertificateField value={cell.certificate?.id} options={options} seat={where} onChange={(id) => { setOpen(false); onPick(cell, id); }} />
            </div>
        </Popover>
    );
}

// ── Hulls (no free-text hull — a hull is a fleet booking) ──────────────────────────────────

function BringHull({ ships, onOpen, onPick, busy, label }: { ships: HangarHulls; onOpen: () => void; onPick: (userShipId: number) => void; busy: boolean; label: string }) {
    const [open, setOpen] = useState(false);
    return (
        <Popover
            open={open}
            onOpenChange={(o) => { setOpen(o); if (o) onOpen(); }}
            label={`Bring a hull to ${label}`}
            role="menu"
            placement="bottom-end"
            className="w-64"
            trigger={(t) => (
                <ActionButton {...t} variant="ghost" size="sm" loading={busy} icon={<i className="fa-solid fa-rocket" />}>Bring a hull</ActionButton>
            )}
        >
            <ul className="flex flex-col">
                {/* The menu holds its bars' height (py-2 round three 28px rows) from its first frame: it never opens as an empty box that grows. */}
                {(ships.status === 'idle' || ships.status === 'loading') && <li className="min-h-31"><SkeletonRows rows={3} bar="h-7" label="Loading your hangar" delay={SKELETON_DELAY_MS} className="px-2 py-2" /></li>}
                {ships.status === 'unavailable' && <li className="px-2 py-2 text-[12px] text-dim" role="status">Couldn&apos;t read your hangar.</li>}
                {ships.status === 'ok' && ships.rows.length === 0 && !ships.lentUnread && <li className="px-2 py-2 text-[12px] text-dim">You have no hull to bring.</li>}
                {ships.status === 'ok' && ships.rows.map((s) => (
                    <li key={s.id}>
                        <button
                            type="button"
                            role="menuitem"
                            onClick={() => { setOpen(false); onPick(s.id); }}
                            className={cx('w-full rounded-md px-2 py-1.5 text-left text-[12.5px] text-ink-2 hover:bg-panel-2', FOCUS)}
                        >
                            Bring {s.name || s.ship?.name || 'this hull'}
                            {s.name && s.ship?.name && <span className="ml-1.5 font-mono text-[10px] uppercase text-faint">{s.ship.name}</span>}
                            {s.condition !== 'flyable' && <span className="ml-1.5 font-mono text-[10px] uppercase text-warn">{s.condition === 'needs_work' ? 'Needs work' : s.condition === 'in_repair' ? 'In repair' : 'Destroyed'}</span>}
                            {/* A hull lent to the viewer, brought on its loan (only inside it, the server's rule). */}
                            {s.lent && <span className="ml-1.5 font-mono text-[10px] uppercase text-info" data-lent-to-you="">Lent to you</span>}
                        </button>
                    </li>
                ))}
                {/* A borrower's loans unread are said so, never drawn as "no hull". */}
                {ships.status === 'ok' && ships.lentUnread && <li className="px-2 py-2 text-[12px] text-dim" role="status" data-lent-unread="">Couldn&apos;t read the hulls lent to you.</li>}
            </ul>
        </Popover>
    );
}

// ── Building the elements (the staff and deputies, also while it runs; removing is the staff's, before go-live) ────────────────────────────────────────────

function AddElement({ operationId, count, rpc, onDone }: { operationId: string; count: number; rpc: ElementCardViewProps['rpc']; onDone: () => void }) {
    const [open, setOpen] = useState(false);
    const [label, setLabel] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    if (count >= OPERATION_TEXT_LIMITS.elements) return null;
    const add = async () => {
        const name = label.trim();
        if (!name) { setError('Name the element.'); return; }
        setBusy(true);
        setError(null);
        try {
            await rpc('operation:add_ship_slot', { operationId, data: { label: name, capacity: 1, sortOrder: count } });
            setLabel('');
            setOpen(false);
            onDone();
        } catch (e) {
            setError(opRefusalOf(e).message);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Popover
            open={open}
            onOpenChange={setOpen}
            label="Add an element"
            role="dialog"
            placement="bottom-end"
            className="w-64"
            trigger={(t) => <ActionButton {...t} variant="ghost" size="sm" icon={<i className="fa-solid fa-plus" />}>Add element</ActionButton>}
        >
            <form className="flex flex-col gap-2 p-1" onSubmit={(e) => { e.preventDefault(); void add(); }}>
                <TextInput value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Nightjar, Escort, Medical…" maxLength={60} aria-label="Element name" autoComplete="off" />
                {error && <p role="alert" className="text-[12px] text-risk">{error}</p>}
                <ActionButton type="submit" size="sm" loading={busy}>Add</ActionButton>
            </form>
        </Popover>
    );
}

function ElementTools({ card, operationId, rpc, onBuilt, onRefused, canBuild, canRemove, pending, onPlaces, concluded, seatRoles, certificates }: ElementCardViewProps) {
    const [open, setOpen] = useState(false);
    const [label, setLabel] = useState('');
    const [role, setRole] = useState('');
    const [certificate, setCertificate] = useState<number | null>(null);
    const [busy, setBusy] = useState(false);
    const seats = card.isGroup ? 0 : card.seats.length;
    // An element members hold as one seat cannot take named seats: the server refuses ("Remove assigned
    // members from this ship before adding seats."), so the tool is not offered there.
    const canAddSeat = canBuild && seats < OPERATION_TEXT_LIMITS.seatsPerElement && !(card.isGroup && card.claimed > 0);
    // A seat of its own ("Solo fighters × 10") grows and shrinks by places; never below who holds one.
    const group = card.isGroup ? card.seats[0] : null;
    const addSeat = async () => {
        const name = label.trim() || `Seat ${seats + 1}`;
        setBusy(true);
        try {
            await rpc('operation:add_ship_slot', { operationId, data: { label: name, seatRole: role.trim() || undefined, parentSlotId: card.element.id, capacity: 1, sortOrder: seats, ...(certificate ? { requiredCertificationId: certificate } : {}) } });
            setLabel('');
            setRole('');
            setCertificate(null);
            setOpen(false);
            onBuilt();
        } catch (e) {
            onRefused(opRefusalOf(e).message);
        } finally {
            setBusy(false);
        }
    };
    return (
        <span className="flex items-center gap-1.5">
            {canAddSeat && (
                <Popover
                    open={open}
                    onOpenChange={setOpen}
                    label={`Add a seat to ${card.element.label}`}
                    role="dialog"
                    placement="bottom-end"
                    className="w-64"
                    trigger={(t) => <ActionButton {...t} variant="ghost" size="sm" icon={<i className="fa-solid fa-chair" />}>Add seat</ActionButton>}
                >
                    <form className="flex flex-col gap-2 p-1" onSubmit={(e) => { e.preventDefault(); void addSeat(); }}>
                        <TextInput value={label} onChange={(e) => setLabel(e.target.value)} placeholder={`Seat ${seats + 1}`} maxLength={60} aria-label="Seat name" autoComplete="off" />
                        <SeatRoleField value={role} onChange={setRole} roles={seatRoles} closed={concluded} placeholder="Role (pilot, medic…)" aria-label="Seat role" />
                        {certificates && <SeatCertificateField value={certificate} onChange={setCertificate} options={certificates} seat={label.trim() || `Seat ${seats + 1}`} />}
                        <ActionButton type="submit" size="sm" loading={busy}>Add seat</ActionButton>
                    </form>
                </Popover>
            )}
            {canBuild && group && group.capacity < 500 && (
                <ActionButton variant="ghost" size="sm" onClick={() => onPlaces(group.capacity + 1)}
                    aria-label={`Add a place to ${card.element.label}`} icon={<i className="fa-solid fa-plus" />}>
                    Place
                </ActionButton>
            )}
            {canBuild && group && group.open > 0 && group.capacity > 1 && (
                <ActionButton variant="ghost" size="sm" onClick={() => onPlaces(group.capacity - 1)} aria-label={`Take a place off ${card.element.label}`}
                    icon={<i className="fa-solid fa-minus" />} />
            )}
            {canRemove && card.claimed === 0 && card.seats.every((c) => c.asks.length === 0) && (
                <RemoveSlot label={card.element.label} slotId={card.element.id} operationId={operationId} rpc={rpc} onDone={onBuilt} onRefused={onRefused} element />
            )}
        </span>
    );
}

function RemoveSlot({ label, slotId, operationId, rpc, onDone, onRefused, element = false }: {
    label: string; slotId: number; operationId: string; rpc: ElementCardViewProps['rpc']; onDone: () => void; onRefused: (text: string) => void; element?: boolean;
}) {
    const { confirm } = useNotification();
    const [busy, setBusy] = useState(false);
    const remove = async () => {
        const ok = await confirm({
            title: element ? `Remove ${label}?` : `Remove the seat ${label}?`,
            message: element ? 'The element and its seats go from the plan.' : 'The seat goes from the plan.',
            confirmText: 'Remove',
            variant: 'danger',
        });
        if (!ok) return;
        setBusy(true);
        try {
            await rpc('operation:delete_ship_slot', { operationId, slotId });
            onDone();
        } catch (e) {
            onRefused(opRefusalOf(e).message);
        } finally {
            setBusy(false);
        }
    };
    return element ? (
        <ActionButton variant="ghost" size="sm" loading={busy} onClick={() => { void remove(); }} aria-label={`Remove ${label}`} icon={<i className="fa-solid fa-trash-can" />}>
            Remove
        </ActionButton>
    ) : (
        <button type="button" onClick={() => { void remove(); }} aria-label={`Remove the seat ${label}`} className={cx(MONO_LINE, 'text-dim hover:text-risk rounded-sm', FOCUS)}>
            {busy ? 'Removing…' : 'Remove'}
        </button>
    );
}
