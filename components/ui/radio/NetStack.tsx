import React, { useState } from 'react';
import { useRadio, type NetLive, type NetPerson } from '../../../contexts/RadioContext';
import { useAuth } from '../../../contexts/AuthContext';
import { useMembers } from '../../../contexts/MembersContext';
import { ActionButton, Popover, Segmented } from '../../shared/ui';
import type { DockNet, DockNetTarget, VoicePan } from '../../../lib/commsVoice';
import { CARRIER_WORDS } from '../../../lib/commsNets';
import {
    DOCK_NETS_MAX, DOCK_WORDS, isChordBlockedKey, leadMayCall, leadMayMove, leadMovableOn, leadMoveTargets, pttKeyLabel, pttKeyShort,
} from '../../../lib/voiceDock';
import { DUCK_DB } from '../../../lib/audio/netMix';
import type { NetCallCard, VoiceNet, VoiceNets } from '../../../types';
import AllStationsComposer from '../../shared/comms/AllStationsComposer';
import { memberIdOf } from '../../views/tools/commsNetsModel';
import type { MoveLine } from '../../views/operations/dispatch/commsBoardModel';
import { useDockMoves, type DockMoves } from './useDockMoves';
import { safeExternalHref } from '../../../lib/linkUrl';
import CallPin from './CallPin';
import { rowTransitionName } from './motion';
import { withViewTransition } from '../../../lib/motion';

/**
 * Your nets: up to four, the hot one marked TALKING with its key, the rest listened to with their number. Order is
 * priority — drag a row, or ▲▼ beside its number — and a net with someone talking lowers every net below it 12 dB
 * ("Lowered", never muted). Each net sits left, centre or right. Hold to answer keys a listened net without
 * changing the hot net (PTT + its number does the same from the keyboard). The people on a net carry the listening
 * mark: nobody listens unseen.
 *
 * A wing lead's own tools: "Move to…" on the chip of anyone in a unit they lead — one order (comms:move, the board's list
 * form) onto a net they can hear — "Move everyone here (N) to…" on a net row, the same order for all of those people at once
 * (Dispatch's own control is behind request:dispatch), and "All stations…" on their own unit's net row when they can hear
 * it, the board's composer. Hidden, never greyed, for anyone else.
 */
const NetStack: React.FC<{ timezone?: string | null }> = ({ timezone }) => {
    const {
        nets, live, transmitRoom, pttKey, pttMode, move, moveTo, setPan, talkOn, stopListening, answerHold, calls, dismissCall,
        localAudioLevel, voiceNets, micMuted,
    } = useRadio();
    const [dragging, setDragging] = useState<string | null>(null);
    const [over, setOver] = useState<number | null>(null);
    // The units this member leads (voice_nets): without one, the lead's tools are never drawn.
    const leadNets: VoiceNets | null = voiceNets !== null && voiceNets.leadsUnitIds.length > 0 ? voiceNets : null;
    const [calling, setCalling] = useState<DockNetTarget | null>(null);
    // The hot row's mono line, as drawn ("HOLD · R-CTRL"), in the mode the key is in: latch is not held. Muted, it says so.
    const keyLabel = micMuted ? DOCK_WORDS.muted : `${pttMode === 'latch' ? DOCK_WORDS.latch : DOCK_WORDS.hold} · ${pttKeyShort(pttKey)}`;
    const callsOn = (room: string): NetCallCard[] => calls.filter((c) => c.room === room);

    // A drag and the ▲▼ buttons are one move (drag always has a click twin); both slide where they can.
    const drop = (index: number) => {
        const room = dragging;
        setDragging(null);
        setOver(null);
        if (room !== null) withViewTransition(() => moveTo(room, index));
    };

    const rows = (moves: DockMoves | null) => (
        <ol className="flex flex-col gap-[9px]">
            {nets.map((net, index) => (
                <NetRow
                    key={net.room}
                    net={net}
                    index={index}
                    last={index === nets.length - 1}
                    live={live[net.room]}
                    keyLabel={keyLabel}
                    transmitting={transmitRoom === net.room}
                    level={transmitRoom === net.room ? localAudioLevel : 0}
                    dropTarget={over === index && dragging !== null && dragging !== net.room}
                    calls={callsOn(net.room)}
                    timezone={timezone}
                    onDismissCall={dismissCall}
                    onMove={(delta) => withViewTransition(() => move(net.room, delta))}
                    onPan={(pan) => setPan(net.room, pan)}
                    onTalkHere={() => { void talkOn({ room: net.room, name: net.name }); }}
                    onAnswer={micMuted ? undefined : (on) => answerHold(net.room, on)}
                    onStop={() => stopListening(net.room)}
                    onDragStart={() => setDragging(net.room)}
                    onDragOver={() => setOver(index)}
                    onDrop={() => drop(index)}
                    onDragEnd={() => { setDragging(null); setOver(null); }}
                    leadNets={leadNets}
                    moves={moves}
                    onCall={leadMayCall(net.room, leadNets) ? () => setCalling({ room: net.room, name: net.name }) : undefined}
                />
            ))}
        </ol>
    );

    return (
        <section aria-label={DOCK_WORDS.yourNets} data-testid="net-stack">
            {leadNets !== null ? <LeadMoves live={live}>{rows}</LeadMoves> : rows(null)}
            {calling !== null && <AllStationsComposer net={calling} onClose={() => setCalling(null)} />}
        </section>
    );
};

/** A lead's moves (`useDockMoves`), held only while the member leads a unit: nobody else reaches the comms writer. */
const LeadMoves: React.FC<{ live: Readonly<Record<string, NetLive>>; children: (moves: DockMoves) => React.ReactNode }> = ({ live, children }) => {
    const moves = useDockMoves(live);
    return <>{children(moves)}</>;
};

/**
 * How to answer a listened net: PTT + its number — or Hold to answer, when the key is Ctrl / Alt / Meta (browsers
 * keep those with a number) or latched (the key opens and closes the mic; PTT + n is a hold chord).
 */
export const AnswerHint: React.FC = () => {
    const { nets, talkRoom, pttKey, pttMode, micMuted } = useRadio();
    const hot = nets.find((n) => n.room === talkRoom) ?? null;
    // Muted, nothing answers a net: no hint to.
    if (hot === null || nets.length < 2 || micMuted) return null;
    const keyLabel = pttKeyLabel(pttKey);
    const words = pttMode === 'latch'
        ? DOCK_WORDS.answerHintLatch(hot.name)
        : isChordBlockedKey(pttKey) ? DOCK_WORDS.answerHintModifier(keyLabel) : DOCK_WORDS.answerHint(keyLabel, hot.name);
    return (
        <p data-testid="answer-hint" className="flex gap-[9px] items-start border-t border-line pt-[11px] text-[12px] leading-[1.5] text-mute">
            <i className="fa-solid fa-hand-pointer text-[10px] text-accent mt-[3px] w-3" aria-hidden="true" />
            <span>{words}</span>
        </p>
    );
};

interface NetRowProps {
    net: DockNet;
    index: number;
    last: boolean;
    live: NetLive | undefined;
    keyLabel: string;
    transmitting: boolean;
    level: number;
    dropTarget: boolean;
    calls: NetCallCard[];
    timezone?: string | null;
    onDismissCall: (id: string) => void;
    onMove: (delta: -1 | 1) => void;
    onPan: (pan: VoicePan) => void;
    onTalkHere: () => void;
    /** Absent while the mic is muted: Hold to answer is not drawn. */
    onAnswer?: (on: boolean) => void;
    onStop: () => void;
    onDragStart: () => void;
    onDragOver: () => void;
    onDrop: () => void;
    onDragEnd: () => void;
    /** The member's voice_nets when they lead a unit (the lead's tools); null otherwise. */
    leadNets: VoiceNets | null;
    /** The lead's moves (with `leadNets`): who is shown moving, and the answers said on this row. */
    moves: DockMoves | null;
    /** "All stations…" on this net: only on the lead's own unit's net they can hear. */
    onCall?: () => void;
}

const PAN_OPTIONS = [
    { value: 'left', label: DOCK_WORDS.pans.left },
    { value: 'centre', label: DOCK_WORDS.pans.centre },
    { value: 'right', label: DOCK_WORDS.pans.right },
] as const;

const ICON_BTN = 'inline-flex items-center justify-center size-6 rounded-md text-faint hover:text-ink hover:bg-ghost transition-[color,background-color] duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent-line';
const MONO = 'font-mono text-[9.5px] uppercase tracking-[0.06em] whitespace-nowrap';

const NetRow: React.FC<NetRowProps> = ({
    net, index, last, live, keyLabel, transmitting, level, dropTarget, calls, timezone, onDismissCall, onMove, onPan,
    onTalkHere, onAnswer, onStop, onDragStart, onDragOver, onDrop, onDragEnd, leadNets, moves, onCall,
}) => {
    const hot = net.listen === 'talk';
    const people = live?.people ?? [];
    const speakers = people.filter((p) => p.speaking);
    const shown = [...speakers, ...people.filter((p) => !p.speaking)].slice(0, 4);
    const more = people.length - shown.length;
    const answer = moves?.answers.get(net.room);

    // ▲▼ sit beside the net's number: the number IS its place in the order.
    const order = (
        <span className="inline-flex items-center -mr-1">
            <button type="button" className={ICON_BTN} aria-label={`${DOCK_WORDS.moveUp}: ${net.name}`} title={DOCK_WORDS.moveUp} onClick={() => onMove(-1)} hidden={index === 0}>
                <i className="fa-solid fa-chevron-up text-[9px]" aria-hidden="true" />
            </button>
            <button type="button" className={ICON_BTN} aria-label={`${DOCK_WORDS.moveDown}: ${net.name}`} title={DOCK_WORDS.moveDown} onClick={() => onMove(1)} hidden={last}>
                <i className="fa-solid fa-chevron-down text-[9px]" aria-hidden="true" />
            </button>
        </span>
    );

    // Where the net sits, and leaving it: the end of the row's last line.
    const placeAndLeave = (
        <span className="ml-auto inline-flex items-center gap-1.5">
            <Segmented size="sm" label={DOCK_WORDS.placement(net.name)} value={net.pan} onChange={(v) => onPan(v as VoicePan)} options={PAN_OPTIONS} />
            <button type="button" className={`${ICON_BTN} size-7 border border-line`} aria-label={`${DOCK_WORDS.stopListening}: ${net.name}`} title={DOCK_WORDS.stopListening} onClick={onStop}>
                <i className="fa-solid fa-xmark text-[11px]" aria-hidden="true" />
            </button>
        </span>
    );

    const peopleLine = (
        <span className="inline-flex items-center gap-2 min-w-0 flex-wrap" data-testid="net-people">
            {net.joining ? (
                <span className={`${MONO} text-faint`}>{DOCK_WORDS.rowJoining}</span>
            ) : shown.length === 0 ? (
                <span className={`${MONO} text-faint`}>{DOCK_WORDS.nobodyElse}</span>
            ) : (
                <>
                    {speakers.length === 0 && <span className={`${MONO} text-faint`}>{DOCK_WORDS.quiet}</span>}
                    {shown.map((p) => {
                        const id = memberIdOf(p.identity);
                        const to = id === null || moves === null ? null : moves.movingTo(id);
                        if (to !== null) return <MovingTag key={p.identity} person={p} to={to} />;
                        return leadNets !== null && moves !== null
                            ? <LeadPerson key={p.identity} person={p} nets={leadNets} fromRoom={net.room} moves={moves} />
                            : <PersonTag key={p.identity} person={p} />;
                    })}
                    {more > 0 && <span className={`${MONO} text-faint`}>+{more}</span>}
                </>
            )}
        </span>
    );

    return (
        <li
            data-testid="net-row"
            data-room={net.room}
            data-listen={net.listen}
            data-lowered={net.lowered ? 'true' : 'false'}
            draggable
            onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                try { e.dataTransfer.setData('text/plain', net.room); } catch { /* some drags carry no data */ }
                onDragStart();
            }}
            onDragOver={(e) => { e.preventDefault(); onDragOver(); }}
            onDrop={(e) => { e.preventDefault(); onDrop(); }}
            onDragEnd={onDragEnd}
            style={{ viewTransitionName: rowTransitionName(net.room) }}
            className={[
                'radio-row relative rounded-[10px] border flex flex-col transition-[border-color,background-color,box-shadow] duration-150',
                hot ? 'border-accent bg-accent/8 p-3 gap-[9px]' : 'border-line-strong bg-panel-2 p-[11px] gap-2',
                transmitting ? 'radio-row-live' : '',
                dropTarget ? 'outline-solid outline-2 outline-offset-2 outline-accent-line' : '',
            ].join(' ')}
        >
            <div className="flex items-center gap-[9px] min-w-0">
                <span className="cursor-grab text-faint hover:text-mute -ml-0.5" aria-hidden="true" title="Drag to reorder">
                    <i className="fa-solid fa-grip-vertical text-[10px]" />
                </span>
                {hot ? (
                    <span className="rounded-[4px] bg-accent px-1.5 py-1 font-mono text-[8.5px] font-bold leading-none tracking-[0.1em] text-on-accent uppercase">{DOCK_WORDS.rowTalking}</span>
                ) : (
                    <i className="fa-solid fa-headphones text-[10px] text-mute" aria-hidden="true" />
                )}
                <span className={`min-w-0 truncate font-semibold ${hot ? 'text-[13px] text-ink' : 'text-[12px] text-ink-2'}`}>{net.name}</span>
                {!hot && <span className="sr-only">{DOCK_WORDS.rowListening}</span>}
                <span className="flex-1" />
                <span className={`${MONO} ${hot ? 'text-accent' : 'text-faint'}`}>
                    {DOCK_WORDS.key(index + 1)}{!hot && net.pan !== 'centre' ? ` · ${DOCK_WORDS.panNames[net.pan]}` : ''}
                </span>
                {order}
            </div>

            {hot && (
                <div className="flex items-end gap-[2px] h-[22px]" data-testid="tx-bars">
                    {Array.from({ length: 7 }, (_, i) => (
                        <span
                            key={i}
                            aria-hidden="true"
                            className={`radio-tx-bar w-[5px] h-full rounded-[1px] origin-bottom ${transmitting ? 'bg-risk' : i < 3 ? 'bg-accent' : i < 5 ? 'bg-accent/35' : 'bg-accent/18'}`}
                            style={transmitting ? { transform: `scaleY(${Math.min(1, 0.25 + level * (1.4 - i * 0.12))})` } : undefined}
                        />
                    ))}
                    <span className="flex-1" />
                    <span className={`${MONO} font-medium ${transmitting ? 'text-risk' : 'text-accent'}`}>
                        {transmitting ? DOCK_WORDS.talkingOn(net.name) : keyLabel}
                    </span>
                </div>
            )}

            <div className="flex items-center gap-2 min-w-0">
                {peopleLine}
                <span className="flex-1" />
                {net.lowered && (
                    <span data-testid="net-lowered" title={DOCK_WORDS.loweredSr} className={`${MONO} text-mute`}>
                        <span aria-hidden="true">{DOCK_WORDS.lowered} · {DUCK_DB} dB</span>
                        <span className="sr-only">{DOCK_WORDS.loweredSr}</span>
                    </span>
                )}
                {hot && placeAndLeave}
            </div>

            {answer && moves && <MoveAnswer lines={answer} onDismiss={() => moves.dismiss(net.room)} />}

            {hot && (onCall || (leadNets !== null && moves !== null)) && (
                <div className="flex flex-wrap items-center gap-1 empty:hidden">
                    {onCall && callButton(onCall)}
                    {leadNets !== null && moves !== null && <MoveEveryone people={people} nets={leadNets} net={net} moves={moves} />}
                </div>
            )}

            {calls.map((c) => <CallPin key={c.id} call={c} timezone={timezone} onGotIt={onDismissCall} />)}

            {!hot && (
                <div className="flex items-center gap-1 flex-wrap">
                    <ActionButton variant="ghost" size="sm" className="py-[7px] px-2" onClick={onTalkHere} disabled={net.joining}>
                        {DOCK_WORDS.talkHere}
                    </ActionButton>
                    {onAnswer && (
                        <button
                            type="button"
                            data-testid="hold-to-answer"
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-[7px] text-[11.5px] font-medium leading-none select-none touch-none transition-[color,background-color,border-color] duration-150 ${transmitting ? 'border-risk/60 bg-risk/12 text-risk' : 'border-line bg-ghost text-mute hover:text-ink hover:border-line-strong'}`}
                            onPointerDown={(e) => { e.preventDefault(); onAnswer(true); }}
                            onPointerUp={() => onAnswer(false)}
                            onPointerLeave={() => { if (transmitting) onAnswer(false); }}
                            onPointerCancel={() => onAnswer(false)}
                            onKeyDown={(e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); onAnswer(true); } }}
                            onKeyUp={(e) => { if (e.key === ' ' || e.key === 'Enter') onAnswer(false); }}
                            disabled={net.joining}
                        >
                            <i className="fa-solid fa-microphone text-[10px]" aria-hidden="true" />
                            {DOCK_WORDS.holdToAnswer}
                        </button>
                    )}
                    {onCall && callButton(onCall)}
                    {leadNets !== null && moves !== null && <MoveEveryone people={people} nets={leadNets} net={net} moves={moves} />}
                    {placeAndLeave}
                </div>
            )}
        </li>
    );
};

/** "All stations…" — the board's composer, on the lead's own unit's net. */
const callButton = (onCall: () => void) => (
    <ActionButton variant="ghost" size="sm" className="py-[7px] px-2" icon={<i className="fa-solid fa-bullhorn" />} onClick={onCall}>
        {DOCK_WORDS.allStations}
    </ActionButton>
);

/** One person on a net, as the dock names them: who is talking now, and who only listens. */
const PersonTag: React.FC<{ person: NetPerson }> = ({ person: p }) => (
    <span className={`inline-flex items-center gap-[5px] ${MONO} font-semibold ${p.speaking ? 'text-ok' : 'text-mute'}`}>
        {p.speaking && <span aria-hidden="true" className="size-[5px] rounded-full bg-ok animate-pulse-live" />}
        {p.name}
        {p.listening && (
            <>
                <i className="fa-solid fa-headphones text-[8px]" aria-hidden="true" />
                <span className="sr-only">{DOCK_WORDS.listeningSr}</span>
            </>
        )}
        {p.speaking && <span className="sr-only">{DOCK_WORDS.speakingSr}</span>}
    </span>
);

const ANSWER_TONE: Record<MoveLine['tone'], string> = { ok: 'text-ok', accent: 'text-accent', risk: 'text-risk' };

/** A person a move is out for: the net they are going to, from the press until the answer (or the reading after it). */
const MovingTag: React.FC<{ person: NetPerson; to: string }> = ({ person, to }) => (
    <span data-testid="person-moving" aria-busy="true" className="inline-flex items-center gap-1">
        <PersonTag person={person} />
        <span className={`${MONO} text-accent`}>
            <span aria-hidden="true">→ {to}</span>
            <span className="sr-only">{DOCK_WORDS.movingTo(to)}</span>
        </span>
    </span>
);

/**
 * A move's answer on the row it was made from, in the board's sentences (moved, asked, invited, refused; may or may not have
 * gone), until its reader dismisses it or makes the next move here. A refusal or a doubt is an alert.
 */
const MoveAnswer: React.FC<{ lines: readonly MoveLine[]; onDismiss: () => void }> = ({ lines, onDismiss }) => (
    <div
        data-testid="move-answer"
        role={lines.some((l) => l.tone === 'risk') ? 'alert' : 'status'}
        className="flex items-start gap-2 rounded-md border border-line bg-panel px-2 py-1.5"
    >
        <ul className="flex-1 min-w-0 flex flex-col gap-0.5 text-[11.5px] leading-[1.45]">
            {lines.map((l) => <li key={l.text} className={ANSWER_TONE[l.tone]}>{l.text}</li>)}
        </ul>
        <button type="button" className={ICON_BTN} aria-label={DOCK_WORDS.dismissAnswer} title={DOCK_WORDS.dismissAnswer} onClick={onDismiss}>
            <i className="fa-solid fa-xmark text-[10px]" aria-hidden="true" />
        </button>
    </div>
);

/**
 * "Move everyone here (N) to…": for a lead, everybody on this net in a unit they lead, never themselves and nobody already
 * being moved, as the board's order: one order per 25, painted on each person at once, its answer said on this row in the
 * board's sentences, with no "Check the board." (a wing lead may not open it). Hidden when there is nobody to move or
 * nowhere to move them.
 */
const MoveEveryone: React.FC<{ people: readonly NetPerson[]; nets: VoiceNets; net: DockNet; moves: DockMoves }> = ({ people, nets, net, moves }) => {
    const { currentUser } = useAuth();
    const { members } = useMembers();
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const memberOf = (identity: string) => {
        const id = memberIdOf(identity);
        return id === null ? undefined : members.find((m) => m.id === id);
    };
    const movable = leadMovableOn(people.map((p) => p.identity), memberOf, nets, currentUser?.id ?? null)
        .filter((m) => moves.movingTo(m.id) === null);
    const targets = leadMoveTargets(nets, net.room, movable);
    if (movable.length === 0 || targets.length === 0) return null;
    const moveAll = async (to: DockNetTarget) => {
        setOpen(false);
        setBusy(true);
        try {
            await moves.move(net.room, movable.map((m) => ({ id: m.id, name: m.name })), to);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Popover
            open={open}
            onOpenChange={setOpen}
            label={DOCK_WORDS.moveEveryoneMenu(net.name)}
            role="menu"
            placement="bottom-start"
            className="w-56"
            trigger={(t) => (
                <ActionButton {...t} variant="ghost" size="sm" className="py-[7px] px-2" loading={busy} icon={<i className="fa-solid fa-people-arrows" />} data-testid="lead-move-everyone">
                    {DOCK_WORDS.moveEveryone(movable.length)}
                </ActionButton>
            )}
        >
            <ul className="flex flex-col">
                {targets.map((t) => (
                    <li key={t.room}>
                        <button
                            type="button"
                            role="menuitem"
                            onClick={() => { void moveAll(t); }}
                            className="w-full rounded-md px-2 py-1.5 text-left text-[12.5px] text-ink-2 hover:bg-ghost hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                        >
                            {t.name}
                        </button>
                    </li>
                ))}
            </ul>
        </Popover>
    );
};

/**
 * A person on a net, for a member who leads a unit: someone in a unit they lead carries "Move to…" — the nets the lead
 * can hear, but the one they are on — and a pick is one order (comms:move through moveManyToNet), painted on them at once
 * and answered on this row in the board's sentences (moved, asked, invited, refused; may or may not have gone). Anyone
 * else is a plain tag.
 */
const LeadPerson: React.FC<{ person: NetPerson; nets: VoiceNets; fromRoom: string; moves: DockMoves }> = ({ person, nets, fromRoom, moves }) => {
    const { currentUser } = useAuth();
    const { members } = useMembers();
    const [open, setOpen] = useState(false);
    const id = memberIdOf(person.identity);
    const member = id === null ? undefined : members.find((m) => m.id === id);
    if (!member || !leadMayMove(member, nets, currentUser?.id ?? null)) return <PersonTag person={person} />;
    const targets = leadMoveTargets(nets, fromRoom, [member]);
    const moveTo = (to: DockNetTarget) => {
        setOpen(false);
        void moves.move(fromRoom, [{ id: member.id, name: member.name }], to);
    };
    return (
        <Popover
            open={open}
            onOpenChange={setOpen}
            label={DOCK_WORDS.moveToMenu(member.name)}
            role="menu"
            placement="bottom-start"
            className="w-56"
            trigger={(t) => (
                <button
                    {...t}
                    type="button"
                    aria-label={DOCK_WORDS.moveTo(member.name)}
                    data-testid="lead-person"
                    className="inline-flex items-center gap-1 rounded-sm hover:bg-ghost transition-[background-color] duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent-line"
                >
                    <PersonTag person={person} />
                    <i className="fa-solid fa-chevron-down text-[7px] text-faint" aria-hidden="true" />
                </button>
            )}
        >
            {targets.length === 0 ? (
                <p className="px-2 py-1.5 text-[12px] text-mute">{DOCK_WORDS.moveNowhere}</p>
            ) : (
                <ul className="flex flex-col">
                    {targets.map((t) => (
                        <li key={t.room}>
                            <button
                                type="button"
                                role="menuitem"
                                onClick={() => moveTo(t)}
                                className="w-full rounded-md px-2 py-1.5 text-left text-[12.5px] text-ink-2 hover:bg-ghost hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                            >
                                {t.name}
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </Popover>
    );
};

/**
 * The nets this member can join and does not hold (voice_nets): a LiveKit net offers Listen and Talk here; a net
 * another product carries says so and offers its link (the carrier is named). Full: the radio says why.
 */
export const AddNet: React.FC<{ onDone?: () => void; carriersOnly?: boolean }> = ({ onDone, carriersOnly = false }) => {
    const { voiceNets, nets, listenTo, talkOn, netsRead, refreshNets } = useRadio();
    const held = new Set(nets.map((n) => n.room));
    const full = nets.length >= DOCK_NETS_MAX;
    // Without LiveKit only the nets another product carries are offered: there is nothing for MyRSI to join.
    const options = (voiceNets?.nets ?? []).filter((n) => (n.room === null || !held.has(n.room)) && (!carriersOnly || n.room === null));

    if (netsRead === 'failed' && voiceNets === null) {
        return (
            <div className="flex items-center gap-3 text-[12px] text-warn-soft" role="alert">
                {DOCK_WORDS.netsUnreadable}
                <ActionButton variant="link" size="sm" onClick={() => { void refreshNets(); }}>{DOCK_WORDS.tryAgain}</ActionButton>
            </div>
        );
    }
    if (full) return <p data-testid="dock-full" className="text-[12px] leading-[1.5] text-mute">{DOCK_WORDS.full}</p>;
    if (voiceNets !== null && options.length === 0) {
        return nets.length === 0 ? <p className="text-[12px] text-mute">{DOCK_WORDS.noNets}</p> : null;
    }
    return (
        <ul data-testid="add-net-list" className="radio-card flex flex-col divide-y divide-line rounded-[10px] border border-dashed border-line-strong">
            {options.map((n) => <JoinableNet key={n.key ?? n.room ?? n.name} net={n} first={nets.length === 0} onListen={listenTo} onTalk={talkOn} onDone={onDone} />)}
        </ul>
    );
};

const scopeWords = (n: VoiceNet): string => {
    if (n.scope === 'unit') return n.legacyName ? `Unit net · was ${n.legacyName}` : 'Unit net';
    if (n.scope === 'request') return `Request ${n.requestId ?? ''}`.trim();
    return n.purpose ? `Standing · ${n.purpose}` : 'Standing';
};

const JoinableNet: React.FC<{
    net: VoiceNet;
    first: boolean;
    onListen: (n: { room: string; name: string }) => Promise<void>;
    onTalk: (n: { room: string; name: string }) => Promise<void>;
    onDone?: () => void;
}> = ({ net, first, onListen, onTalk, onDone }) => {
    const carrier = CARRIER_WORDS[net.carrier];
    const room = net.room;
    // A written carrier's link, guarded where it is drawn (never a javascript: or data: href).
    const href = safeExternalHref(net.url);
    return (
        <li data-testid="joinable-net" className="px-3 py-2.5 flex flex-col gap-1.5">
            <div className="flex items-center gap-2 min-w-0">
                <span className="min-w-0 truncate text-[12.5px] font-semibold text-ink">{net.name}</span>
                <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-faint whitespace-nowrap">{carrier}</span>
            </div>
            <span className="text-[11.5px] text-mute">{scopeWords(net)}</span>
            {room !== null ? (
                <div className="flex gap-2">
                    {!first && (
                        <ActionButton variant="ghost" size="sm" className="py-[7px]" onClick={() => { void onListen({ room, name: net.name }); onDone?.(); }}>
                            {DOCK_WORDS.listen}
                        </ActionButton>
                    )}
                    <ActionButton variant={first ? 'primary' : 'ghost'} size="sm" className="py-[7px]" onClick={() => { void onTalk({ room, name: net.name }); onDone?.(); }}>
                        {DOCK_WORDS.talkHere}
                    </ActionButton>
                </div>
            ) : (
                <div className="flex flex-col gap-1.5">
                    <span className="text-[11.5px] leading-[1.45] text-mute">{DOCK_WORDS.otherCarrier(carrier)}</span>
                    {href && (
                        <ActionButton variant="link" size="sm" href={href} target="_blank" rel="noopener noreferrer" trailing={<i className="fa-solid fa-arrow-up-right-from-square text-[9px]" aria-hidden="true" />}>
                            {DOCK_WORDS.open}
                        </ActionButton>
                    )}
                </div>
            )}
        </li>
    );
};

export default NetStack;
