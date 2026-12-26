import React, { useEffect, useMemo, useRef, useState } from 'react';
import { OperationStatus, type HydratedOperation } from '../../../../types';
import { ActionButton, FacetMenu, MemberChip, Modal, MonoLabel, Popover, TextInput, type FacetOption } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useOperations } from '../../../../contexts/OperationsContext';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import { useEligiblePicks } from '../useEligiblePicks';
import EligibleStatus from '../EligibleStatus';
import { announceDetailChanged } from '../debrief/debriefClient';
import { mayActFor, paintSeats, seatActorOf, seatBoardModel, type SeatCell, type SeatPaint } from '../seats/seatModel';
import { usePendingAct } from '../../../shared/ui/surface/usePendingAct';

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
/**
 * The most rows drawn while nothing narrows the list (a big org's list is found by name, unit or rank, not scrolled). A name,
 * a unit or a rank draws every match; a row this picker has acted on never counts toward it, so it never hides the rest.
 */
export const ADD_PEOPLE_ROWS = 40;

// ── "Seat": the open seats, as a menu ───────────────────────────────────────────────────────────

/**
 * The open seats of the operation as a menu (the roster row's and the picker's "Seat"). Command seats a
 * member straight into an Ask-first seat too; the seat says it asks first so nobody is surprised.
 */
export function SeatMenu({ seats, label, text, busy, onPick, quiet = false }: {
    seats: readonly SeatCell[];
    /** The trigger's accessible name: "Seat Ida Merrow". */
    label: string;
    /** The trigger's word: Seat, or Move for someone already seated. */
    text: string;
    busy?: boolean;
    onPick: (cell: SeatCell) => void;
    /** A row's control: the roster's quiet mono word, beside Unseat and Mark. */
    quiet?: boolean;
}) {
    const [open, setOpen] = useState(false);
    return (
        <Popover
            open={open}
            onOpenChange={setOpen}
            label={label}
            role="menu"
            placement="bottom-end"
            className="w-72"
            trigger={(t) => (quiet ? (
                <button {...t} type="button" aria-label={label} aria-busy={busy || undefined}
                    className={cx('inline-flex items-center gap-1 rounded-sm px-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-accent hover:text-accent-hover', FOCUS)}>
                    {text}<i className="fa-solid fa-chevron-down text-[8px]" aria-hidden="true" />
                </button>
            ) : (
                <ActionButton {...t} variant="ghost" size="sm" loading={busy} aria-label={label}
                    trailing={<i className="fa-solid fa-chevron-down text-[9px]" aria-hidden="true" />}>
                    {text}
                </ActionButton>
            ))}
        >
            <ul className="flex max-h-72 flex-col overflow-y-auto">
                {seats.length === 0 && <li className="px-2 py-2 text-[12px] text-dim">No open seats.</li>}
                {seats.map((s) => (
                    <li key={s.slot.id}>
                        <button
                            type="button"
                            role="menuitem"
                            onClick={() => { setOpen(false); onPick(s); }}
                            className={cx('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] text-ink-2 hover:bg-panel-2', FOCUS)}
                        >
                            <i className="fa-solid fa-chair text-[10px] text-ok" aria-hidden="true" />
                            <span className="min-w-0 flex-1 truncate">{s.where}</span>
                            {s.askFirst && <i className="fa-solid fa-lock text-[9px] text-faint" aria-label="Ask first" />}
                            {s.capacity > 1 && <span className="shrink-0 font-mono text-[10px] text-dim">{s.open} open</span>}
                        </button>
                    </li>
                ))}
            </ul>
        </Popover>
    );
}

// ── "Add people": add, or add and seat, in one step ─────────────────────────────────────────────

/** What a row shows while its act is out: its outcome, and the seat it gives. */
interface RowPaint { word: string; seat?: SeatPaint }

interface Candidate {
    id: number;
    name: string;
    avatarUrl?: string;
    organizationId: string | null;
    onRoster: boolean;
    /** Their seat now, when they hold one. */
    seatWhere: string | null;
    /** Rank · unit, for the row and the search (the old picker found people by rank, unit and handle too). */
    standing: string | null;
    /** Lower-cased words a search matches: name, handle, rank, unit, specialisations. */
    find: string;
    /** Their unit and rank in the host org, for the Unit and Rank filters (null: none, or not the host's member). */
    unitId: number | null;
    rankId: number | null;
}

/** A facet's choices: each unit or rank somebody in `pool` holds (or the one set), counted, in the order given. */
function facetChoices<T extends { id: number; name: string }>(items: readonly T[], pool: readonly Candidate[], of: (c: Candidate) => number | null, set: number | null): FacetOption<number>[] {
    const counts = new Map<number, number>();
    for (const c of pool) {
        const id = of(c);
        if (id !== null) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return items.filter((i) => counts.has(i.id) || i.id === set).map((i) => ({ value: i.id, label: i.name, count: counts.get(i.id) ?? 0 }));
}

/**
 * One picker for putting people on the operation: each row ADDS (the roster, no seat:
 * operation:add_participant) or SEATS from a menu of the open seats (operation:assign_slot, which puts someone
 * off the roster on it as it seats them). Opened from a seat ("Seat someone"), every row seats there.
 *
 * Who is offered is the SERVER's answer (operation:get_eligible_members' `seat`, asked as it opens): the staff
 * and a live deputy get the host's members and the allies' members already on the roster; an accepted ally's
 * officer gets their own org's members only. Anyone else is not offered (hidden, never greyed); an answer that
 * failed offers nobody and says so. It stays open, so several people are added one after another; a name, a Unit or a Rank
 * narrows it, and "Add all N shown" adds every row it shows that only adds (one operation:add_participant each, in turn, each
 * row with its own outcome), ending "N of M added." A seat stays a row's own act.
 */
export default function AddPeople({ operation, seat = null, onClose }: {
    operation: HydratedOperation;
    /** Opened from a seat: every row seats here. */
    seat?: SeatCell | null;
    onClose: () => void;
}) {
    const { currentUser } = useAuth();
    const { rpcAction } = useData();
    const { members, rosterState, units, ranks } = useMembers();
    const { addOperationParticipant, assignSeat } = useOperations();
    const eligible = useEligiblePicks(rpcAction, 'operation:get_eligible_members', operation.id, 'seat', { askNow: true });
    const allowed = eligible.view.state === 'ready' ? eligible.view.ids : null;
    const actor = seatActorOf(operation, currentUser?.organizationId);
    const searchRef = useRef<HTMLInputElement>(null);
    // Each row keeps the place it first had: a row never jumps under the pointer as the operation reads again.
    const [placeOf] = useState(() => new Map<number, number>());
    const [term, setTerm] = useState('');
    const [done, setDone] = useState<Record<number, string>>({});
    const [refused, setRefused] = useState<Record<number, string>>({});
    const [unitId, setUnitId] = useState<number | null>(null);
    const [rankId, setRankId] = useState<number | null>(null);
    // "Add all N shown": how far it got. Closing the picker stops it (nothing more is sent once the picker is gone).
    const [batch, setBatch] = useState<{ running: boolean; sent: number; added: number; of: number } | null>(null);
    const aliveRef = useRef(true);
    useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);
    // Add all goes as it is pressed: the focus takes the line that says how far it got (and keeps it when it ends).
    const batchRef = useRef<HTMLSpanElement>(null);
    const focusBatchRef = useRef(false);
    useEffect(() => {
        if (batch && focusBatchRef.current) { focusBatchRef.current = false; batchRef.current?.focus(); }
    }, [batch]);

    // Each add or seat shows its outcome on the row at once and sends; the detail is read again after each, and the paint
    // goes with that read. A refusal takes it back and says why on the row.
    const send = async (action: string, payload: Record<string, unknown>): Promise<unknown> => {
        try {
            return action === 'operation:assign_slot'
                ? await assignSeat(operation.id, Number(payload.slotId), Number(payload.targetUserId))
                : await addOperationParticipant(operation.id, Number(payload.userId));
        } catch (e) {
            throw new Error(opRefusalOf(e).message, { cause: e });
        }
    };
    const paint = usePendingAct<RowPaint>({ slice: operation, send });
    const shownOperation = useMemo(() => paintSeats(operation, [...paint.pending.values()].flatMap((p) => (p.seat ? [p.seat] : []))), [operation, paint.pending]);
    const outcomeOf = (id: number): string | undefined => paint.pending.get(`who:${id}`)?.word ?? done[id];

    const model = useMemo(() => seatBoardModel(shownOperation, currentUser?.id ?? null), [shownOperation, currentUser?.id]);
    // Opened from a seat: that seat as it stands now (it fills while the picker is open).
    const here = seat ? (model.elements.flatMap((e) => e.seats).find((c) => c.slot.id === seat.slot.id) ?? seat) : null;
    // No seat is taken after the close (the seats are the record): the picker only adds then.
    const seatsOpen = model.openSeats.length > 0 && operation.status !== OperationStatus.Concluded;
    const candidates = useMemo<Candidate[]>(() => {
        if (allowed === null) return [];
        const seatOf = new Map<number, string>();
        for (const e of model.elements) for (const s of e.seats) for (const h of s.holders) seatOf.set(h.userId, s.where);
        const memberOf = new Map(members.map((m) => [m.id, m]));
        const described = (id: number, name: string) => {
            const m = memberOf.get(id);
            const standing = [m?.rank?.name, m?.unit?.name].filter(Boolean).join(' · ') || null;
            const find = [name, m?.rsiHandle, m?.rank?.name, m?.unit?.name, ...(m?.specializations ?? []).map((x) => x.name)]
                .filter(Boolean).join(' ').toLowerCase();
            return { standing, find, unitId: m?.unit?.id ?? null, rankId: m?.rank?.id ?? null };
        };
        const byId = new Map<number, Candidate>();
        for (const p of operation.participants ?? []) {
            if (p.timeLeft || !p.user) continue;
            byId.set(p.userId, { id: p.userId, name: p.user.name, avatarUrl: p.user.avatarUrl, organizationId: p.user.organizationId ?? null, onRoster: true, seatWhere: seatOf.get(p.userId) ?? null, ...described(p.userId, p.user.name) });
        }
        for (const m of members) {
            if (!byId.has(m.id)) byId.set(m.id, { id: m.id, name: m.name, avatarUrl: m.avatarUrl, organizationId: m.organizationId ?? currentUser?.organizationId ?? null, onRoster: false, seatWhere: null, ...described(m.id, m.name) });
        }
        return [...byId.values()]
            .filter((c) => allowed.has(c.id) && mayActFor(actor, c))
            // Adding: someone seated is done here (their row moves them), and someone already on it only when there is a
            // seat to give them. Seating: not who already sits there.
            // A row this picker just acted on stays where it was, with its outcome, as the operation reads again.
            .filter((c) => done[c.id] !== undefined || paint.pending.has(`who:${c.id}`) || (here ? !here.holders.some((h) => h.userId === c.id) : !c.seatWhere && (!c.onRoster || seatsOpen)))
            .sort((a, b) => Number(b.onRoster && !b.seatWhere) - Number(a.onRoster && !a.seatWhere) || a.name.localeCompare(b.name))
            .map((c) => {
                if (!placeOf.has(c.id)) placeOf.set(c.id, placeOf.size);
                return c;
            })
            .sort((a, b) => (placeOf.get(a.id) ?? 0) - (placeOf.get(b.id) ?? 0));
    }, [allowed, model, operation.participants, members, actor, here, seatsOpen, done, paint.pending, placeOf, currentUser?.organizationId]);

    const t = term.trim().toLowerCase();
    const byTerm = (c: Candidate) => !t || c.find.includes(t);
    const inUnit = (c: Candidate) => unitId === null || c.unitId === unitId;
    const ofRank = (c: Candidate) => rankId === null || c.rankId === rankId;
    const matchesFilter = (c: Candidate) => byTerm(c) && inUnit(c) && ofRank(c);
    const matching = candidates.filter(matchesFilter);
    const narrowed = t !== '' || unitId !== null || rankId !== null;
    // Unit and Rank: the org's units and ranks somebody on offer holds, each counted under the search and the other filter.
    const unitPool = candidates.filter((c) => byTerm(c) && ofRank(c));
    const rankPool = candidates.filter((c) => byTerm(c) && inUnit(c));
    const unitChoices = facetChoices([...(units ?? [])].sort((a, b) => a.name.localeCompare(b.name)), unitPool, (c) => c.unitId, unitId);
    const rankChoices = facetChoices([...(ranks ?? [])].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)), rankPool, (c) => c.rankId, rankId);
    // The cap holds only while nothing narrows the list, and a row this picker acted on never counts toward it. A row acted on
    // stays in sight with its outcome whatever the filter says since.
    const actedOn = (c: Candidate) => outcomeOf(c.id) !== undefined || refused[c.id] !== undefined;
    const shown: Candidate[] = [];
    let room = ADD_PEOPLE_ROWS;
    for (const c of candidates) {
        if (actedOn(c)) shown.push(c);
        else if (!matchesFilter(c)) continue;
        else if (narrowed) shown.push(c);
        else if (room > 0) { shown.push(c); room -= 1; }
    }
    const unshown = matching.filter((c) => !shown.includes(c)).length;
    // Add all reads these as it goes: the filter and the outcomes as they stand now, not as they stood when it was pressed.
    const liveRef = useRef({ matchesFilter, outcomeOf });
    useEffect(() => { liveRef.current = { matchesFilter, outcomeOf }; });

    const act = async (c: Candidate, row: RowPaint, action: string, payload: Record<string, unknown>): Promise<boolean> => {
        setRefused((r) => { const next = { ...r }; delete next[c.id]; return next; });
        const out = await paint.act({ key: `who:${c.id}`, paint: row, action, payload, reconcile: () => announceDetailChanged(operation.id) });
        if (out.ok) setDone((d) => ({ ...d, [c.id]: row.word }));
        else setRefused((r) => ({ ...r, [c.id]: out.words }));
        return out.ok;
    };
    const add = (c: Candidate) => act(c, { word: 'Added' }, 'operation:add_participant', { userId: c.id });
    // "Add all N shown": the rows the filter shows that only add (off the roster, nothing done on them yet), one add each, in
    // turn. A row the filter has hidden since, or one given an outcome meanwhile (added by hand), is not sent.
    const addable = here ? [] : shown.filter((c) => matchesFilter(c) && !c.onRoster && outcomeOf(c.id) === undefined);
    const addAll = async (list: readonly Candidate[]) => {
        let sent = 0;
        let added = 0;
        let of = list.length;
        setBatch({ running: true, sent, added, of });
        for (const c of list) {
            if (!aliveRef.current) return;
            const now = liveRef.current;
            if (!now.matchesFilter(c) || now.outcomeOf(c.id) !== undefined) of -= 1;
            else {
                if (await add(c)) added += 1;
                sent += 1;
            }
            if (aliveRef.current) setBatch({ running: sent < of, sent, added, of });
        }
    };
    const seatIn = (c: Candidate, cell: SeatCell) => act(c, { word: `Seated: ${cell.where}`, seat: { kind: 'seat', userId: c.id, slotId: cell.slot.id, person: { name: c.name, avatarUrl: c.avatarUrl } } },
        'operation:assign_slot', { slotId: cell.slot.id, targetUserId: c.id });

    // 'Seat someone: Seat 2 · Scanner on Nightjar' (a seat of its own is named by its element).
    const elementLabel = here && here.where !== here.label ? here.where.slice(0, here.where.length - here.label.length - 3) : null;
    const title = here ? `Seat someone: ${elementLabel ? `${here.label} on ${elementLabel}` : here.where}` : 'Add people';
    const full = !!here && here.open === 0;
    const doneCount = new Set([...Object.keys(done), ...[...paint.pending.keys()].map((k) => k.slice(4))]).size;
    // The org's roster could not be read: nobody to offer is not "everyone is on it".
    const membersUnread = rosterState === 'missing' && members.length === 0;
    return (
        <Modal
            open
            onClose={onClose}
            size="wide"
            eyebrow={operation.name}
            title={title}
            initialFocusRef={searchRef}
            footer={<ActionButton onClick={onClose}>Done</ActionButton>}
        >
            <div className="flex min-h-0 flex-col gap-3" data-testid="add-people" data-seat={here?.slot.id}>
                <TextInput ref={searchRef} type="search" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Name, rank or unit"
                    aria-label="Find a member" autoComplete="off" />
                {(unitChoices.length > 0 || rankChoices.length > 0 || (narrowed && addable.length > 1) || batch) && (
                    <div className="flex flex-wrap items-center gap-2" data-testid="add-people-filters">
                        {unitChoices.length > 0 && (
                            <FacetMenu<number> name="Unit" icon="fa-sitemap" value={unitId} onChange={setUnitId} options={unitChoices} anyCount={unitPool.length} />
                        )}
                        {rankChoices.length > 0 && (
                            <FacetMenu<number> name="Rank" icon="fa-chevron-up" value={rankId} onChange={setRankId} options={rankChoices} anyCount={rankPool.length} />
                        )}
                        <span className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
                            {batch && (
                                <span ref={batchRef} tabIndex={-1} role="status" className="text-[12px] font-semibold text-ink-2" data-testid="add-people-batch">
                                    {batch.running ? `Adding ${batch.sent + 1} of ${batch.of}…` : `${batch.added} of ${batch.of} added.`}
                                </span>
                            )}
                            {narrowed && addable.length > 1 && !batch?.running && (
                                <ActionButton size="sm" icon={<i className="fa-solid fa-user-plus" />} onClick={() => { focusBatchRef.current = true; void addAll(addable); }}>
                                    {`Add all ${addable.length} shown`}
                                </ActionButton>
                            )}
                        </span>
                    </div>
                )}
                <ul className="flex max-h-[min(56dvh,460px)] flex-col overflow-y-auto overscroll-contain rounded-[11px] border border-line bg-ground" aria-label="Members">
                    <EligibleStatus view={eligible.view} onRetry={eligible.ask}
                        checking={seat ? 'Checking who can sit here' : 'Checking who can join'}
                        failed={seat ? "Couldn't check who can sit here." : "Couldn't check who can join."} />
                    {full && <li className="px-3 py-3 text-[12.5px] font-semibold text-ink-2" role="status" data-testid="add-people-full">This seat is full.</li>}
                    {allowed !== null && shown.length === 0 && !full && (
                        <li className="px-3 py-3 text-[12.5px] text-dim">
                            {narrowed ? 'Nobody matches.' : membersUnread ? "Couldn't read the members." : here ? 'Nobody else can sit here.' : 'Everyone who can join is on it.'}
                        </li>
                    )}
                    {/* A row this picker just seated stays with its outcome when that filled the seat. */}
                    {shown.filter((c) => !full || outcomeOf(c.id) !== undefined).map((c) => {
                        const outcome = outcomeOf(c.id);
                        // Just added (on it, no seat yet): the seat stays one click away on the same row.
                        const seatAfter = outcome === 'Added' && seatsOpen;
                        const meta = c.onRoster ? (c.seatWhere ?? 'On it, no seat') : c.standing;
                        return (
                            <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line-2 px-3 py-2.5 last:border-b-0" data-testid="add-people-row">
                                <MemberChip userId={c.id} person={{ id: c.id, name: c.name, avatarUrl: c.avatarUrl }} density="row" link="none" meta={meta ?? undefined} className="min-w-0 flex-1 basis-[180px]" />
                                {outcome ? (
                                    <span className="flex items-center gap-2">
                                        <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-ok motion-safe:animate-rise" role="status">
                                            <i className="fa-solid fa-check text-[10px]" aria-hidden="true" />{outcome}
                                        </span>
                                        {seatAfter && <SeatMenu seats={model.openSeats} label={`Seat ${c.name}`} text="Seat" onPick={(cell) => { void seatIn(c, cell); }} />}
                                    </span>
                                ) : here ? (
                                    <ActionButton size="sm" onClick={() => { void seatIn(c, here); }} aria-label={`${c.seatWhere ? 'Move' : 'Seat'} ${c.name} here`}>
                                        {c.seatWhere ? 'Move here' : 'Seat here'}
                                    </ActionButton>
                                ) : (
                                    <span className="flex items-center gap-1.5">
                                        {!c.onRoster && (
                                            <ActionButton variant="ghost" size="sm" onClick={() => { void add(c); }} aria-label={`Add ${c.name}`}
                                                icon={<i className="fa-solid fa-user-plus" />}>
                                                Add
                                            </ActionButton>
                                        )}
                                        {seatsOpen && <SeatMenu seats={model.openSeats} label={`Seat ${c.name}`} text={c.onRoster ? 'Seat' : 'Add to a seat'} onPick={(cell) => { void seatIn(c, cell); }} />}
                                    </span>
                                )}
                                {refused[c.id] && <p role="alert" className="basis-full text-[12px] text-risk">{refused[c.id]}</p>}
                            </li>
                        );
                    })}
                    {!full && unshown > 0 && (
                        <li className="px-3 py-2.5 text-[12px] text-faint">{unshown} more. Find them by name, unit or rank.</li>
                    )}
                </ul>
                {doneCount > 0 && (
                    <MonoLabel size="xs" tone="faint" role="status">{doneCount} done</MonoLabel>
                )}
            </div>
        </Modal>
    );
}
