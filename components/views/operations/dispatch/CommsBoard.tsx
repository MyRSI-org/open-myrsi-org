import React, { useState } from 'react';
import { formatUserTime, type FormatPrefs } from '../../../../lib/time';
import type { User } from '../../../../types';
import { useRadio } from '../../../../contexts/RadioContext';
import { CarrierUnavailable, Chip, Freshness, MemberChip, MonoLabel, Popover, Provenance, SkeletonRows } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { cx } from '../../../shared/ui/surface/cx';
import type { Hail } from './useHail';
import { toChipData } from '../../../../lib/memberChip';
import { listProvenance } from '../../../../lib/listMeta';
import { peopleOnTheNets } from '../../../../lib/occupancy';
import type { CommsBoardView } from '../../../../hooks/useCommsBoard';
import AllStationsComposer, { type AllStationsNet } from '../../../shared/comms/AllStationsComposer';
import StarCommsNetsPanel from '../../tools/StarCommsNetsPanel';
import {
    CUT_UNCONFIRMED_WORDS, busyNets, canCallNet, canMovePerson, discordPeopleCount, discordUnavailableSentence, hailableFor, isLiveEmpty, movableOnRow, notLinkedWords, rowCount,
    type BoardPerson, type BoardPowers, type BoardRow,
} from './commsBoardModel';

/*
 * The comms board, Dispatch's third column. Who is on which net, from LiveKit, beside the incidents and the units on
 * duty, so a dispatcher reads one screen.
 *
 *   - Groups, each with ONE freshness / provenance line: LiveKit — live, as of a time, or unavailable with LiveKit
 *     named; Discord, while the org's bot is on — live, as of a time, or unavailable with no count and no names;
 *     Star Comms — its own panel, as of its poll; Written down — MyRSI can't see inside them. A zero or "Nobody on
 *     it" only from a LIVE reading; anything else without a reading is a dash.
 *   - A row: the net's name and second line, its carrier by product name, who is on it, and two buttons —
 *     Listen / Talk here on a LiveKit net (they read Listening / Talking once the net is in my radio), Open /
 *     Copy where MyRSI carries nothing.
 *   - The move: a person on a row, like a unit card, is held by a click or dragged; while held, every LiveKit row
 *     but an operation's offers Move here. The click path and the drag path stage the same order. Hide, don't
 *     disable: a viewer who may not move somebody never sees them as holdable, and a row menu ("All stations…",
 *     "Move everyone here to…") is drawn only for what the viewer may do — comms:manage everything, a unit lead
 *     their own unit's net and members.
 */

/** No figure: a dash the screen reader hears as "not known". */
const NotKnown: React.FC = () => <span role="img" aria-label="not known">·</span>;

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const MINI = cx(
    'inline-flex items-center justify-center gap-1.5 h-7 max-sm:h-9 px-2.5 rounded-[5px] border font-mono text-[9.5px] font-semibold uppercase tracking-[0.1em] leading-none whitespace-nowrap',
    'transition-[color,background-color,border-color,transform] duration-150 motion-safe:active:scale-[0.97]',
    FOCUS,
);
const MINI_GHOST = 'border-line bg-ghost text-ink-2 hover:border-line-strong hover:text-ink';
const MINI_ON = 'border-transparent bg-accent text-on-accent hover:brightness-110';
const MINI_SOFT = 'border-accent-line bg-accent-soft text-accent hover:bg-accent-soft/70';

/** A person painted onto a row while their order is in its window or on its way. */
export interface PaintedPerson {
    userId: number;
    name: string;
}

export interface CommsBoardProps {
    view: CommsBoardView;
    refreshing: boolean;
    onRefresh: () => void;
    rows: { livekit: BoardRow[]; discord: BoardRow[]; written: BoardRow[] };
    /** "Not on this roster" is a claim only a roster known complete can make. */
    rosterComplete: boolean;
    powers: BoardPowers;
    showStarComms: boolean;
    prefs: FormatPrefs;
    /** The person held for a move (a unit card or a chip), or null. */
    heldUserId: number | null;
    /** While somebody is held: may the viewer move them (else the rows are not part of the gesture at all). */
    gesture: boolean;
    /** May a move of the held / dragged person land on this row (not their net already, not an operation's)? */
    isTarget: (row: BoardRow) => boolean;
    dropAllowed: (row: BoardRow) => boolean;
    onMoveHere: (row: BoardRow) => void;
    onDropOnRow: (e: React.DragEvent, row: BoardRow) => void;
    onPersonGrab: (user: User) => void;
    onPersonDragStart: (e: React.DragEvent, user: User) => void;
    /** The drag ended, dropped or not: the gesture forgets who was carried. */
    onPersonDragEnd: () => void;
    /** "Move everyone here to…": the members on `from` the viewer may move, as one order to `to`. */
    onMoveEveryone: (people: User[], to: BoardRow) => void;
    /** People painted onto each room (pending or in flight). */
    paintsByRoom: ReadonlyMap<string, readonly PaintedPerson[]>;
    /** Opens the comms log (`comms-log`); absent, the board offers no way there. */
    onOpenLog?: () => void;
    /** Get their attention (`useHail`, the screen's write); absent, no row offers it. */
    onHail?: Hail;
    /** The board's heading: Comms in Dispatch's third column; OPERATE › Comms, already titled Comms, names it the comms board. */
    title?: string;
}

export default function CommsBoard(props: CommsBoardProps) {
    const { view, refreshing, onRefresh, rows, showStarComms, onOpenLog, title = 'Comms' } = props;
    const [calling, setCalling] = useState<AllStationsNet | null>(null);
    const scope = view.kind === 'board' ? view.read.scope : null;

    return (
        <section aria-label={title} className="flex flex-col lg:min-h-0" data-testid="comms-board">
            <header className="h-11 shrink-0 border-b border-line-2 bg-chrome flex items-center gap-2.5 px-4" data-testid="comms-header">
                <i className="fa-solid fa-satellite-dish text-[11px] text-accent" aria-hidden="true" />
                <MonoLabel as="h3" size="sm" tone="accent">{title}</MonoLabel>
                {/* The rows are the nets this viewer can hear; a comms manager sees every net. */}
                {scope === 'hear' && <MonoLabel size="xs" tone="faint" data-testid="comms-scope">Nets you can hear</MonoLabel>}
                <span className="flex-1" />
                {/* The log of what happened on the nets. */}
                {view.kind !== 'hidden' && onOpenLog && (
                    <button
                        type="button"
                        onClick={onOpenLog}
                        data-testid="open-comms-log"
                        className={cx('inline-flex h-7 items-center gap-1.5 rounded-md px-2 font-mono text-[9.5px] font-semibold uppercase tracking-[0.1em] text-faint hover:text-accent focus-visible:text-accent transition-colors', FOCUS)}
                    >
                        <i className="fa-solid fa-list-ul text-[10px]" aria-hidden="true" />
                        Log
                    </button>
                )}
                {/* Never disabled while a poll runs (every 5 s): a click queues one more ask for when it settles. */}
                {view.kind !== 'hidden' && (
                    <button
                        type="button"
                        onClick={onRefresh}
                        aria-label="Refresh comms"
                        className={cx('size-7 inline-flex items-center justify-center rounded-md text-faint hover:text-accent focus-visible:text-accent transition-colors', FOCUS)}
                    >
                        <i className={cx('fa-solid text-[11px]', refreshing ? 'fa-circle-notch fa-spin' : 'fa-arrows-rotate')} aria-hidden="true" />
                    </button>
                )}
            </header>

            <div className="lg:flex-1 lg:min-h-0 lg:overflow-y-auto custom-scrollbar p-3 flex flex-col gap-4">
                {view.kind === 'hidden' ? (
                    <p className="text-[12px] leading-[1.55] text-mute px-1 py-2">The comms board is not yours to see.</p>
                ) : view.kind === 'loading' ? (
                    <SkeletonRows rows={2} bar="h-[92px] rounded-[11px]" label="Checking the nets" delay={SKELETON_DELAY_MS} data-testid="comms-loading" />
                ) : view.kind === 'failed' ? (
                    // Our own call failed or could not be read: one line in MyRSI's words, no rows, no counts.
                    <div data-testid="comms-freshness" className="px-1 min-h-[28px] flex items-center">
                        <CarrierUnavailable sentence={view.sentence} data-testid="comms-unavailable" />
                    </div>
                ) : (
                    <>
                        <LiveKitGroup {...props} onCall={setCalling} />
                        <DiscordGroup {...props} />
                        {showStarComms && <StarCommsNetsPanel />}
                        {rows.written.length > 0 && <WrittenGroup rows={rows.written} />}
                    </>
                )}
            </div>
            <AllStationsComposer net={calling} onClose={() => setCalling(null)} />
        </section>
    );
}

// ── LiveKit ───────────────────────────────────────────────────────────────────────────────────────

function LiveKitGroup(props: CommsBoardProps & { onCall: (net: AllStationsNet) => void }) {
    const { view, rows, prefs } = props;
    if (view.kind !== 'board') return null;
    const lk = view.livekit;
    const meta = view.read.scope === 'all' ? listProvenance(view.read.netsMeta, { what: 'nets', remedy: '' }) : null;
    const busy = lk.kind === 'reading' ? busyNets(rows.livekit) : null;
    return (
        <div className="flex flex-col gap-2" data-testid="group-livekit">
            <div className="flex items-center gap-2 px-1">
                <MonoLabel as="h4" size="sm" tone="ink">LiveKit</MonoLabel>
                <span className="flex-1" />
                {/* Pass 1c's "4 NETS BUSY", beside the group its figure belongs to. */}
                {busy !== null && busy > 0 && (
                    <MonoLabel size="xs" tone="mute" data-testid="nets-busy">{`${busy} ${busy === 1 ? 'net' : 'nets'} busy`}</MonoLabel>
                )}
            </div>
            {/* The group's ONE freshness line, directly under its name: live, as of a time, or unavailable
                   with LiveKit named. It never carries a figure it does not have.  */}
            {lk.kind !== 'unconfigured' && (
                <div data-testid="comms-freshness" className="px-1 min-h-[28px] flex items-center min-w-0">
                    {lk.kind === 'reading' ? (
                        lk.freshness === 'live' ? (
                            <Freshness state="live" value={`${peopleOnTheNets(lk.read)} on the nets`} prefs={prefs} compact className="min-w-0" />
                        ) : (
                            <Freshness state="as-of" value={`${peopleOnTheNets(lk.read)} on the nets`} at={lk.receivedAt} prefs={prefs} compact className="min-w-0" />
                        )
                    ) : (
                        <CarrierUnavailable sentence={lk.sentence} data-testid="comms-unavailable" />
                    )}
                </div>
            )}
            {lk.kind === 'unavailable' && (
                <p data-testid="comms-cut-unconfirmed" className="text-[12px] leading-[1.55] text-mute px-1">{CUT_UNCONFIRMED_WORDS}</p>
            )}
            {lk.kind === 'unconfigured' ? (
                // Canon 01: without a voice server this is one line, never a promise the org cannot keep.
                <p className="text-[12px] leading-[1.55] text-mute px-1">No voice server. Nobody has set one up.</p>
            ) : rows.livekit.length === 0 ? (
                <p className="text-[12px] leading-[1.55] text-mute px-1">
                    {view.read.scope === 'hear' ? 'No nets you can hear right now.' : 'No LiveKit nets yet.'}
                </p>
            ) : (
                <ul className="flex flex-col gap-2" aria-label="LiveKit nets">
                    {rows.livekit.map((row) => <NetRow key={row.key} row={row} {...props} />)}
                </ul>
            )}
            {meta && <Provenance {...meta} className="px-1" />}
        </div>
    );
}

/** The dock's word for a net that is in my radio: the hot net (push-to-talk speaks there), or one only listened to. */
type Mine = 'talk' | 'monitor' | null;

function NetRow(props: CommsBoardProps & { row: BoardRow; onCall: (net: AllStationsNet) => void }) {
    const { row, powers, rows, gesture, isTarget, dropAllowed, onMoveHere, onDropOnRow, onMoveEveryone, paintsByRoom, onCall, onHail } = props;
    const { nets, talkRoom, listenTo, talkOn, stopListening } = useRadio();
    const net = row.net;
    const room = net.room as string;
    const mine: Mine = talkRoom === room ? 'talk' : nets.some((n) => n.room === room && n.listen === 'monitor') ? 'monitor' : null;
    const target = gesture && isTarget(row);
    const blocked = gesture && !target;
    const count = rowCount(row.occupancy);
    const painted = paintsByRoom.get(room) ?? [];
    const dock = { room, name: net.name };

    // The row menu: drawn only with something in it the viewer may use (hide, don't disable).
    const callable = canCallNet(net, powers);
    const everyone = powers.manager ? movableOnRow(row, powers) : [];
    const moveTargets = everyone.length > 0 ? [...rows.livekit, ...rows.discord].filter((r) => r.takesMoves && r.key !== row.key) : [];
    const hailable = onHail ? hailableFor(row, rows, powers) : [];
    const hasMenu = callable || moveTargets.length > 0 || hailable.length > 0;

    return (
        <li
            data-testid="net-row"
            data-room={room}
            data-mine={mine ?? undefined}
            onDragOver={(e) => { if (dropAllowed(row)) e.preventDefault(); }}
            onDrop={(e) => onDropOnRow(e, row)}
            className={cx(
                'relative rounded-[11px] border px-3 py-2.5 flex flex-col gap-2 min-w-0 transition-[background-color,border-color,opacity] duration-200',
                target ? 'border-accent-line bg-accent-soft/40' : mine === 'talk' ? 'border-line bg-accent-soft/25' : 'border-line bg-panel',
                blocked && 'opacity-45',
            )}
        >
            <div className="flex items-start gap-2.5 min-w-0">
                <span
                    aria-hidden="true"
                    className={cx('mt-0.5 w-[3px] h-[26px] shrink-0 rounded-[2px]', mine === 'talk' ? 'bg-accent' : mine === 'monitor' ? 'bg-accent-line' : 'bg-line-strong')}
                />
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                        <span className="min-w-0 truncate text-[13px] font-semibold leading-tight text-ink" data-testid="net-name">{net.name}</span>
                        <Chip size="sm" className="shrink-0" data-testid="net-carrier">{row.carrierWord}</Chip>
                    </div>
                    <div className="mt-1 truncate font-mono text-[10px] leading-tight text-faint" data-testid="net-subline">{row.subline}</div>
                </div>
                <MonoLabel size="xs" tone="faint" className="mt-0.5 shrink-0 tabular-nums" data-testid="row-count">
                    {count === null ? <NotKnown /> : count}
                </MonoLabel>
                {hasMenu && !target && (
                    <RowMenu
                        net={net.name}
                        callable={callable}
                        onCall={() => onCall(dock)}
                        everyone={everyone}
                        targets={moveTargets}
                        onMoveEveryone={(to) => onMoveEveryone(everyone, to)}
                        hailable={hailable}
                        onHail={(user) => onHail?.(user, row)}
                    />
                )}
            </div>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-2 min-w-0 pl-[13px]">
                <People {...props} row={row} painted={painted} />
                <div className="ml-auto flex shrink-0 items-center gap-1.5">
                    {target ? (
                        <button
                            type="button"
                            onClick={() => onMoveHere(row)}
                            // Every target row has one: the net's name keeps them apart for a screen reader.
                            aria-label={`Move here: ${net.name}`}
                            data-testid="move-here"
                            className={cx(MINI, MINI_ON, 'motion-safe:animate-rise')}
                        >
                            <i className="fa-solid fa-arrow-right-to-bracket text-[9px]" aria-hidden="true" />
                            Move here
                        </button>
                    ) : (
                        <>
                            <button
                                type="button"
                                aria-pressed={mine === 'monitor'}
                                onClick={() => { if (mine === 'monitor') stopListening(room); else void listenTo(dock); }}
                                className={cx(MINI, mine === 'monitor' ? MINI_SOFT : MINI_GHOST)}
                                data-testid="net-listen"
                            >
                                {mine === 'monitor' && <i className="fa-solid fa-headphones text-[9px]" aria-hidden="true" />}
                                {mine === 'monitor' ? 'Listening' : 'Listen'}
                            </button>
                            <button
                                type="button"
                                aria-pressed={mine === 'talk'}
                                // Talking already: pressing it again keeps the net, as a listened one.
                                onClick={() => { if (mine === 'talk') void listenTo(dock); else void talkOn(dock); }}
                                className={cx(MINI, mine === 'talk' ? MINI_ON : MINI_GHOST)}
                                data-testid="net-talk"
                            >
                                {mine === 'talk' && <i className="fa-solid fa-microphone text-[9px]" aria-hidden="true" />}
                                {mine === 'talk' ? 'Talking' : 'Talk here'}
                            </button>
                        </>
                    )}
                </div>
            </div>
        </li>
    );
}

/** Who is on a LiveKit row: from a reading only (without one nobody is named); "Nobody on it" only from a live one. */
function People(props: CommsBoardProps & { row: BoardRow; painted: readonly PaintedPerson[] }) {
    const { row, painted, rosterComplete, powers, heldUserId, onPersonGrab, onPersonDragStart, onPersonDragEnd } = props;
    const occ = row.occupancy;
    const paintedNew = painted.filter((p) => !(occ?.kind === 'reading' && occ.people.some((x) => x.user?.id === p.userId)));
    // People take the row's whole line and the buttons the line under it, on every row alike; a row with nobody to
    // draw keeps its buttons beside its one short line.
    const chips = (occ?.kind === 'reading' ? occ.people.length : 0) + paintedNew.length > 0;
    return (
        <div className={cx('flex min-w-0 flex-1 flex-wrap items-center gap-1.5', chips ? 'basis-full' : 'basis-[9rem]')} data-testid="net-people">
            {occ?.kind === 'reading' && occ.people.map((p) => (
                <Person
                    key={p.identity}
                    person={p}
                    rosterComplete={rosterComplete}
                    movable={canMovePerson(p.user, powers)}
                    held={p.user !== null && p.user.id === heldUserId}
                    onGrab={onPersonGrab}
                    onDragStart={onPersonDragStart}
                    onDragEnd={onPersonDragEnd}
                />
            ))}
            {paintedNew.map((p) => (
                <span
                    key={`paint-${p.userId}`}
                    data-testid="occupant-painted"
                    className="inline-flex items-center gap-1.5 rounded-[5px] border border-dashed border-accent-line bg-accent-soft/40 px-2 py-[5px] text-[10.5px] font-medium text-accent motion-safe:animate-rise"
                >
                    <i className="fa-solid fa-arrow-right-to-bracket text-[8px]" aria-hidden="true" />
                    <span className="truncate max-w-[110px]">{p.name}</span>
                    <span className="sr-only">, moving here</span>
                </span>
            ))}
            {/* Without a reading nobody is named here: the row's count is the dash that says "not known". */}
            {isLiveEmpty(occ) && paintedNew.length === 0 && (
                <MonoLabel size="xs" tone="faint" className="py-1" data-testid="nobody-on-it">Nobody on it</MonoLabel>
            )}
            {occ?.kind === 'reading' && occ.count > 0 && !occ.namesComplete && (
                <MonoLabel size="xs" tone="faint" className="py-1" data-testid="names-missing">Couldn&apos;t get the names from LiveKit</MonoLabel>
            )}
        </div>
    );
}

const ListeningMark: React.FC = () => (
    <span data-testid="listening-mark" className="inline-flex items-center text-info" title="Listening">
        <i className="fa-solid fa-headphones text-[9px]" aria-hidden="true" />
        <span className="sr-only">listening</span>
    </span>
);

/**
 * One person on a net. A roster member the viewer may move is a button: a click holds them (aria-pressed), a drag
 * carries them — the same order either way. Anyone else is the member chip (a link to their record when the viewer
 * may open it), or LiveKit's name for somebody this roster does not carry: dashed, "not on this roster", only when the
 * roster is known complete.
 */
function Person({ person, rosterComplete, movable, held, onGrab, onDragStart, onDragEnd }: {
    person: BoardPerson;
    rosterComplete: boolean;
    movable: boolean;
    held: boolean;
    onGrab: (user: User) => void;
    onDragStart: (e: React.DragEvent, user: User) => void;
    onDragEnd: () => void;
}) {
    const { user } = person;
    if (user === null) {
        return (
            <span
                data-testid="occupant-other"
                title={rosterComplete ? `${person.name}, not on this roster` : person.name}
                className={cx(
                    'inline-flex items-center gap-1.5 min-w-0 max-w-[140px] rounded-[5px] border px-2 py-[5px] text-[10.5px] font-medium text-mute',
                    rosterComplete ? 'border-dashed border-line-strong' : 'border-line bg-panel-2',
                )}
            >
                {person.listening && <ListeningMark />}
                <span className="truncate">{person.name}</span>
                {person.client && <MonoLabel size="xs" tone="info">Client</MonoLabel>}
                {rosterComplete && <span className="sr-only">, not on this roster</span>}
            </span>
        );
    }
    const chip = (
        <MemberChip
            userId={user.id}
            person={toChipData(user)}
            density="inline"
            link={movable ? 'none' : 'record'}
            peek={!movable}
            mark={person.client ? 'Client' : undefined}
            className="min-w-0"
        />
    );
    if (!movable) {
        return (
            <span data-testid="occupant" className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-[5px] border border-line bg-panel-2 py-[3px] pl-[3px] pr-2">
                {chip}
                {person.listening && <ListeningMark />}
            </span>
        );
    }
    return (
        <button
            type="button"
            draggable
            aria-pressed={held}
            onClick={() => onGrab(user)}
            onDragStart={(e) => onDragStart(e, user)}
            onDragEnd={onDragEnd}
            data-testid="occupant-pill"
            className={cx(
                'inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-[5px] border py-[3px] pl-[3px] pr-2 cursor-grab active:cursor-grabbing transition-[border-color,background-color,transform] duration-150',
                held ? 'border-accent-line bg-accent-soft motion-safe:-translate-y-px' : 'border-line bg-panel-2 hover:border-line-strong',
                FOCUS,
            )}
        >
            {chip}
            {person.listening && <ListeningMark />}
        </button>
    );
}

/** The row menu (comms:manage, or a lead on their own unit's net): All stations…, Move everyone here to…, Get their attention. */
function RowMenu({ net, callable, onCall, everyone, targets, onMoveEveryone, hailable, onHail }: {
    net: string;
    callable: boolean;
    onCall: () => void;
    everyone: User[];
    targets: BoardRow[];
    onMoveEveryone: (to: BoardRow) => void;
    hailable: User[];
    onHail: (user: User) => void;
}) {
    const [open, setOpen] = useState(false);
    const item = cx('w-full rounded-md px-2.5 py-2 text-left text-[12.5px] text-ink-2 hover:bg-ghost hover:text-ink', FOCUS);
    return (
        <Popover
            role="menu"
            label={`${net} actions`}
            open={open}
            onOpenChange={setOpen}
            placement="bottom-end"
            className="w-60 max-h-80 overflow-y-auto"
            trigger={(p) => (
                <button
                    type="button"
                    {...p}
                    aria-label={`More for ${net}`}
                    data-testid="net-menu"
                    className={cx('size-7 shrink-0 inline-flex items-center justify-center rounded-md text-dim hover:text-ink hover:bg-ghost', FOCUS)}
                >
                    <i className="fa-solid fa-ellipsis text-[12px]" aria-hidden="true" />
                </button>
            )}
        >
            {callable && (
                <button type="button" role="menuitem" className={item} onClick={() => { setOpen(false); onCall(); }} data-testid="menu-all-stations">
                    <i className="fa-solid fa-bullhorn mr-2 text-[11px] text-accent" aria-hidden="true" />All stations…
                </button>
            )}
            {targets.length > 0 && (
                <div role="group" aria-label={`Move everyone here to`} data-testid="menu-move-everyone">
                    <MonoLabel as="p" size="xs" tone="faint" className="px-2.5 pt-2 pb-1">
                        {`Move everyone here (${everyone.length}) to…`}
                    </MonoLabel>
                    {targets.map((t) => (
                        <button key={t.key} type="button" role="menuitem" className={item} onClick={() => { setOpen(false); onMoveEveryone(t); }}>
                            {t.net.name}
                        </button>
                    ))}
                </div>
            )}
            {hailable.length > 0 && (
                // 1j "one person": its reach stated before it is sent; the person picked is the only one told.
                <div role="group" aria-label="Get their attention" data-testid="menu-hail">
                    <MonoLabel as="p" size="xs" tone="faint" className="px-2.5 pt-2">Get their attention</MonoLabel>
                    <p className="px-2.5 pb-1 text-[11px] leading-[1.45] text-mute" data-testid="hail-reach">{`Only the one you pick is told, with your name and ${net}.`}</p>
                    {hailable.map((u) => (
                        <button key={u.id} type="button" role="menuitem" className={item} onClick={() => { setOpen(false); onHail(u); }} data-hail={u.id}>
                            <MemberChip userId={u.id} person={toChipData(u)} density="inline" link="none" className="min-w-0" />
                        </button>
                    ))}
                </div>
            )}
        </Popover>
    );
}

// ── Discord ───────────────────────────────────────────────────────────────────────────────────────

/**
 * The Discord nets while the org's bot is on. Open stays either way. A standing Discord voice net takes a move while the worker is seen,
 * else offers none.
 */
function DiscordGroup(props: CommsBoardProps) {
    const { view, rows, prefs } = props;
    if (view.kind !== 'board' || view.discord.kind === 'off' || rows.discord.length === 0) return null;
    const d = view.discord;
    const total = d.kind === 'reading' ? discordPeopleCount(rows.discord) : null;
    return (
        <div className="flex flex-col gap-2" data-testid="group-discord">
            <MonoLabel as="h4" size="sm" tone="ink" className="px-1">Discord</MonoLabel>
            <div data-testid="discord-freshness" className="px-1 min-h-[28px] flex items-center min-w-0">
                {d.kind === 'reading' && total !== null ? (
                    d.freshness === 'live' ? (
                        <Freshness state="live" value={`${total} on the nets`} prefs={prefs} compact className="min-w-0" />
                    ) : (
                        <Freshness state="as-of" value={`${total} on the nets`} at={d.receivedAt} prefs={prefs} compact className="min-w-0" />
                    )
                ) : d.kind === 'unavailable' ? (
                    <CarrierUnavailable sentence={discordUnavailableSentence(d.reason, formatUserTime(d.checkedAt, prefs))} data-testid="discord-unavailable" />
                ) : null}
            </div>
            <ul className="flex flex-col gap-2" aria-label="Discord nets">
                {rows.discord.map((row) => <DiscordRow key={row.key} row={row} {...props} />)}
            </ul>
        </div>
    );
}

function DiscordRow(props: CommsBoardProps & { row: BoardRow }) {
    const { row, gesture, isTarget, dropAllowed, onMoveHere, onDropOnRow } = props;
    const occ = row.discord;
    const reading = occ?.kind === 'reading' ? occ : null;
    // As LiveKit's rows: a zero and "Nobody on it" only from a LIVE reading; as of its time, a dash.
    const count = rowCount(occ);
    // A held member lands here as on a LiveKit row (the same gesture, the same order, the same outcome strip).
    const target = gesture && row.takesMoves && isTarget(row);
    const blocked = gesture && !target;
    return (
        <li
            data-testid="net-row"
            data-discord=""
            data-room={row.takesMoves ? row.net.room ?? undefined : undefined}
            onDragOver={(e) => { if (row.takesMoves && dropAllowed(row)) e.preventDefault(); }}
            onDrop={(e) => { if (row.takesMoves) onDropOnRow(e, row); }}
            className={cx(
                'rounded-[11px] border px-3 py-2.5 flex flex-col gap-2 min-w-0 transition-[background-color,border-color,opacity] duration-200',
                target ? 'border-accent-line bg-accent-soft/40' : 'border-line bg-panel',
                blocked && 'opacity-45',
            )}
        >
            <div className="flex items-start gap-2.5 min-w-0">
                <span aria-hidden="true" className="mt-0.5 w-[3px] h-[26px] shrink-0 rounded-[2px] bg-line-strong" />
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                        <span className="min-w-0 truncate text-[13px] font-semibold leading-tight text-ink" data-testid="net-name">{row.net.name}</span>
                        <Chip size="sm" className="shrink-0" data-testid="net-carrier">{row.carrierWord}</Chip>
                    </div>
                    <div className="mt-1 truncate font-mono text-[10px] leading-tight text-faint" data-testid="net-subline">{row.subline}</div>
                </div>
                <MonoLabel size="xs" tone="faint" className="mt-0.5 shrink-0 tabular-nums" data-testid="row-count">
                    {count === null ? <NotKnown /> : count}
                </MonoLabel>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-2 min-w-0 pl-[13px]">
                <div className={cx('flex min-w-0 flex-1 flex-wrap items-center gap-1.5', reading !== null && reading.people.length > 0 ? 'basis-full' : 'basis-[9rem]')} data-testid="net-people">
                    {reading?.people.map((user) => (
                        <span key={user.id} data-testid="occupant" className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-[5px] border border-line bg-panel-2 py-[3px] pl-[3px] pr-2">
                            <MemberChip userId={user.id} person={toChipData(user)} density="inline" link="record" peek className="min-w-0" />
                        </span>
                    ))}
                    {reading !== null && reading.unseenMembers > 0 && (
                        <MonoLabel size="xs" tone="faint" className="py-1" data-testid="discord-unseen">
                            {`${reading.unseenMembers} more`}
                        </MonoLabel>
                    )}
                    {reading !== null && reading.notLinked > 0 && (
                        <MonoLabel size="xs" tone="faint" className="py-1" data-testid="discord-not-linked">{notLinkedWords(reading.notLinked)}</MonoLabel>
                    )}
                    {isLiveEmpty(occ) && (
                        <MonoLabel size="xs" tone="faint" className="py-1" data-testid="nobody-on-it">Nobody on it</MonoLabel>
                    )}
                </div>
                {target ? (
                    <div className="ml-auto flex shrink-0 items-center gap-1.5">
                        <button
                            type="button"
                            onClick={() => onMoveHere(row)}
                            aria-label={`Move here: ${row.net.name}`}
                            data-testid="move-here"
                            className={cx(MINI, MINI_ON, 'motion-safe:animate-rise')}
                        >
                            <i className="fa-solid fa-arrow-right-to-bracket text-[9px]" aria-hidden="true" />
                            Move here
                        </button>
                    </div>
                ) : row.openHref !== null && (
                    <div className="ml-auto flex shrink-0 items-center gap-1.5">
                        <a href={row.openHref} target="_blank" rel="noopener noreferrer" className={cx(MINI, MINI_GHOST)} data-testid="net-open">
                            Open
                        </a>
                    </div>
                )}
            </div>
        </li>
    );
}

// ── Written down ──────────────────────────────────────────────────────────────────────────────────

function WrittenGroup({ rows }: { rows: BoardRow[] }) {
    return (
        <div className="flex flex-col gap-2" data-testid="group-written">
            <MonoLabel as="h4" size="sm" tone="ink" className="px-1">Written down</MonoLabel>
            {/* The group's one line: MyRSI carries none of these, so it says what it can't see. */}
            <div className="px-1 min-h-[28px] flex items-center min-w-0" data-testid="written-freshness">
                <Freshness state="unknown" reason="MyRSI can't see who's on these nets" compact className="min-w-0" />
            </div>
            <ul className="flex flex-col gap-2" aria-label="Written-down nets">
                {rows.map((row) => <WrittenRow key={row.key} row={row} />)}
            </ul>
        </div>
    );
}

function WrittenRow({ row }: { row: BoardRow }) {
    const [copied, setCopied] = useState(false);
    const copy = async () => {
        if (row.copyText === null) return;
        try {
            await navigator.clipboard.writeText(row.copyText);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
        } catch {
            // Blocked clipboard: the second line already shows the same words to type.
        }
    };
    return (
        <li data-testid="net-row" data-written="" className="rounded-[11px] border border-line bg-panel px-3 py-2.5 flex items-start gap-2.5 min-w-0">
            <span aria-hidden="true" className="mt-0.5 w-[3px] h-[26px] shrink-0 rounded-[2px] bg-line" />
            <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 min-w-0">
                    <span className="min-w-0 truncate text-[13px] font-semibold leading-tight text-ink-2" data-testid="net-name">{row.net.name}</span>
                    <Chip size="sm" className="shrink-0" data-testid="net-carrier">{row.carrierWord}</Chip>
                </div>
                <div className="mt-1 truncate font-mono text-[10px] leading-tight text-faint" data-testid="net-subline">{row.subline}</div>
            </div>
            {(row.openHref !== null || row.copyText !== null) && (
                <div className="flex shrink-0 items-center gap-1.5">
                    {row.openHref !== null && (
                        <a href={row.openHref} target="_blank" rel="noopener noreferrer" className={cx(MINI, MINI_GHOST)} data-testid="net-open">
                            Open
                        </a>
                    )}
                    {row.copyText !== null && (
                        <button type="button" onClick={() => { void copy(); }} className={cx(MINI, copied ? MINI_SOFT : MINI_GHOST)} data-testid="net-copy">
                            {copied ? 'Copied' : 'Copy'}
                        </button>
                    )}
                </div>
            )}
        </li>
    );
}
