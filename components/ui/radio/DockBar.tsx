import React from 'react';
import { useRadio } from '../../../contexts/RadioContext';
import { useEam } from '../../../contexts/EamContext';
import { DOCK_WORDS, pttKeyLabel, pttKeyShort } from '../../../lib/voiceDock';
import { EAM_NET_VOICE_WORDS } from '../../../lib/eamNetVoice';
import EamBand from '../../eam/EamBand';

/**
 * The dock in one line.
 *
 *   - OFF ("set up, switched off"): Voice off · {n} nets you can join · Turn on. Voice never starts itself.
 *   - ON: the hot net and its carrier, how many more are heard and which, and push-to-talk — the key, and an
 *     on-screen Hold to talk for a pointer or a touch.
 *   - SPEAKING: Talking on {net} — the net the key reached, which is not the hot net when answering.
 *
 * `expand` opens the stack; without it the bar is the whole dock (the phone's bar over the page).
 */
export interface DockBarProps {
    /** Show the stack; absent where the bar has no stack to open. */
    onExpand?: () => void;
    /** Pressed when the bar is tapped to open the dock (the phone's bar). */
    onOpen?: () => void;
    /** The control that opens (or expands) the dock, so the phone's bar can give it focus back when the sheet closes. */
    openRef?: React.Ref<HTMLButtonElement>;
    className?: string;
}

const noop = () => undefined;

const DockBar: React.FC<DockBarProps> = ({ onExpand, onOpen, openRef, className = '' }) => {
    const {
        isEnabled, nets, talkRoom, transmitRoom, pttKey, pttMode, latched, pttPress, pttRelease, turnOn, voiceNets, micMuted, setMicMuted,
        eamVoice,
    } = useRadio();
    const { ack, retryAck, ackState, now: eamNow } = useEam();
    const hot = nets.find((n) => n.room === talkRoom) ?? null;
    const others = nets.filter((n) => n.room !== talkRoom);
    const sending = transmitRoom !== null ? nets.find((n) => n.room === transmitRoom) ?? null : null;
    const joinable = (voiceNets?.nets ?? []).filter((n) => n.room !== null).length;

    if (!isEnabled) {
        return (
            <div data-testid="dock-bar" data-state="off" className={`radio-card w-[268px] max-w-full rounded-xl border border-line-strong bg-panel-2 px-3 py-[11px] flex items-center gap-2.5 shadow-lift ${className}`}>
                <i className="fa-solid fa-power-off text-[11px] text-mute" aria-hidden="true" />
                <div className="flex-1 min-w-0">
                    <p className="text-[12px] font-semibold leading-tight text-ink-2">{DOCK_WORDS.voiceOff}</p>
                    {voiceNets !== null && <p className="font-mono text-[10px] leading-snug text-mute">{DOCK_WORDS.netsYouCanJoin(joinable)}</p>}
                </div>
                <button
                    type="button"
                    onClick={() => { void turnOn(); }}
                    className="rounded-[5px] border border-line-strong px-2 py-[6px] font-mono text-[9.5px] font-bold uppercase leading-none tracking-[0.08em] text-ink-2 hover:text-ink hover:border-accent-line transition-[color,border-color] duration-150"
                >
                    {DOCK_WORDS.turnOn}
                </button>
            </div>
        );
    }

    const talkingWords = sending !== null ? DOCK_WORDS.talkingOn(sending.name) : null;
    const opens = onOpen ?? onExpand;
    const nameLine = talkingWords !== null ? (
        <span className="truncate text-[12px] font-semibold text-risk" role="status">{talkingWords}</span>
    ) : hot !== null ? (
        <>
            <span className="truncate text-[12px] font-semibold text-ink">{hot.joining ? DOCK_WORDS.joining(hot.name) : hot.name}</span>
            <span className="font-mono text-[9.5px] text-faint whitespace-nowrap">· LiveKit</span>
        </>
    ) : (
        <span className="truncate text-[12px] text-mute">{DOCK_WORDS.pickANet}</span>
    );
    return (
        <div
            data-testid="dock-bar"
            data-state={sending !== null ? 'speaking' : 'on'}
            className={`radio-card w-[268px] max-w-full rounded-xl border bg-panel-2 shadow-lift overflow-hidden transition-[border-color,box-shadow] duration-150 ${sending !== null ? 'border-risk radio-bar-live' : 'border-accent-line'} ${className}`}
        >
            {eamVoice !== null && (
                // The message said on this net, with Acknowledge, for as long as it is owed. Being spoken to
                // acknowledges nothing.
                <div data-testid="dock-eam">
                    <EamBand
                        eam={eamVoice.eam}
                        now={eamNow}
                        timezone={eamVoice.timezone}
                        holder={false}
                        ackState={ackState[eamVoice.eam.id]}
                        onAcknowledge={() => { void ack(eamVoice.eam.id, eamVoice.eam.rev); }}
                        onRetryAck={() => retryAck(eamVoice.eam.id)}
                        onWhoDidntGetIt={noop}
                        onStandDown={noop}
                        onHide={noop}
                        note={eamVoice.noSpeech ? EAM_NET_VOICE_WORDS.noSpeech : null}
                    />
                </div>
            )}
            <div className="px-3 py-[11px] flex items-center gap-[9px] border-b border-line">
                <span aria-hidden="true" className={`size-[7px] rounded-full ${sending !== null ? 'bg-risk animate-pulse-live' : 'bg-accent animate-pulse-live'}`} />
                {opens ? (
                    <button
                        ref={openRef}
                        type="button"
                        onClick={opens}
                        className="flex-1 min-w-0 text-left flex items-baseline gap-1.5 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line rounded-sm"
                        aria-label={hot !== null ? DOCK_WORDS.onHot(hot.name) : DOCK_WORDS.pickANet}
                    >
                        {nameLine}
                    </button>
                ) : (
                    // In the phone's sheet the bar opens nothing: its name is a line, not a button that does nothing.
                    <div className="flex-1 min-w-0 flex items-baseline gap-1.5">{nameLine}</div>
                )}
                {onExpand && (
                    <button type="button" onClick={onExpand} aria-label={DOCK_WORDS.expand} title={DOCK_WORDS.expand} className="text-mute hover:text-ink size-6 inline-flex items-center justify-center rounded-md">
                        <i className="fa-solid fa-chevron-up text-[9px]" aria-hidden="true" />
                    </button>
                )}
            </div>
            <div className="px-3 py-[11px] flex flex-col gap-2">
                {others.length > 0 && (
                    <div className="flex items-center gap-[7px] min-w-0">
                        <i className="fa-solid fa-headphones text-[9px] text-mute" aria-hidden="true" />
                        <span className="truncate font-mono text-[10px] text-ink-2">{DOCK_WORDS.more(others.map((n) => n.name))}</span>
                    </div>
                )}
                {hot !== null && micMuted && (
                    // Muted: nothing keys the mic, so no push-to-talk is offered; the dock says so, and Unmute is beside it.
                    <div className="flex items-center gap-2">
                        <span data-testid="dock-muted" role="status" className="inline-flex items-center gap-1.5 font-mono text-[9.5px] font-bold uppercase leading-none tracking-[0.06em] text-warn">
                            <i className="fa-solid fa-microphone-slash text-[10px]" aria-hidden="true" />
                            {DOCK_WORDS.muted}
                        </span>
                        <MuteToggle muted onToggle={() => setMicMuted(false)} className="ml-auto -my-3 -mr-2" />
                    </div>
                )}
                {hot !== null && !micMuted && (
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            data-testid="dock-ptt"
                            aria-pressed={pttMode === 'latch' ? latched : sending !== null}
                            className={`select-none touch-none rounded-[4px] px-[7px] py-[5px] font-mono text-[9px] font-bold uppercase leading-none tracking-[0.06em] transition-[background-color,color] duration-150 ${sending !== null ? 'bg-risk text-ground' : 'bg-accent text-on-accent hover:brightness-110'}`}
                            onPointerDown={(e) => { e.preventDefault(); pttPress(); }}
                            onPointerUp={() => pttRelease()}
                            onPointerLeave={() => { if (pttMode === 'hold' && sending !== null) pttRelease(); }}
                            onPointerCancel={() => pttRelease()}
                            onKeyDown={(e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); pttPress(); } }}
                            onKeyUp={(e) => { if (e.key === ' ' || e.key === 'Enter') pttRelease(); }}
                        >
                            {pttMode === 'latch' ? (latched ? DOCK_WORDS.closeMic : DOCK_WORDS.openMic) : DOCK_WORDS.tapToTalk}
                        </button>
                        <span aria-hidden="true" className="font-mono text-[9.5px] uppercase tracking-[0.06em] text-mute">{pttKeyShort(pttKey)}</span>
                        <span className="sr-only">
                            {pttMode === 'latch' ? DOCK_WORDS.latchToTalk(pttKeyLabel(pttKey)) : DOCK_WORDS.holdToTalk(pttKeyLabel(pttKey))}
                        </span>
                        <MuteToggle muted={false} onToggle={() => setMicMuted(true)} className="ml-auto -my-3 -mr-2" />
                    </div>
                )}
            </div>
        </div>
    );
};

/**
 * Mute or unmute the mic: a 44 px target. On the bar it sits at the row's end, its reach spilling into the row's padding
 * so the bar keeps its height; in the expanded dock it sits in the header. A toggle: one name, Mute, pressed while muted
 * (a name that flipped as well would read "Unmute, pressed"); the tooltip says what a press does.
 */
export const MuteToggle: React.FC<{ muted: boolean; onToggle: () => void; className?: string }> = ({ muted, onToggle, className = '' }) => (
    <button
        type="button"
        data-testid="dock-mute"
        aria-pressed={muted}
        aria-label={DOCK_WORDS.mute}
        title={muted ? DOCK_WORDS.unmute : DOCK_WORDS.mute}
        onClick={onToggle}
        className={`size-11 shrink-0 inline-flex items-center justify-center rounded-lg transition-[color,background-color] duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line ${muted ? 'text-warn hover:bg-warn/10' : 'text-mute hover:text-ink hover:bg-ghost'} ${className}`}
    >
        <i className={`fa-solid ${muted ? 'fa-microphone-slash' : 'fa-microphone'} text-[12px]`} aria-hidden="true" />
    </button>
);

export default DockBar;
