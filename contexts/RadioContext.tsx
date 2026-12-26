import React, { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNow } from '../components/shared/ui/surface/useNow';
import type { DisconnectReason, LocalAudioTrack, Participant, RemoteParticipant, RemoteTrack, Room } from 'livekit-client';
import { useAuth } from './AuthContext';
import { useData } from './DataContext';
import { useHIDPTT } from './HIDPTTContext';
import { useNavActions } from './useNavActions';
import { useShellFlags } from './useShellFlags';
import { useEam, useEamNetVoice, type EamNetVoiceView } from './EamContext';
import { eamToneSource } from '../lib/eamTone';
import apiService from '../services/apiService';
import {
    OperationStatus, type CommsMoveAnswer, type CommsMoveCard, type NetCallCard, type RadioChannel, type VoiceInbox,
    type VoiceListen, type VoiceNets,
} from '../types';
import { playCachedSound } from '../lib/audioCache';
import { LiveKitLoadError, liveKit } from '../lib/audio/livekit';
import { attachMicLevelMeter, type MicLevelMeter } from '../lib/audio/micLevel';
import { createNetChain, disposeNetChain, loweredRooms, setNetDuck, setNetPan, setParam, volumeGain, type NetChain } from '../lib/audio/netMix';
import { RADIO_ROOM_PREFIX, discordChannelOfRoom, parseRoomRef } from '../lib/commsNets';
import {
    MOVE_UNDO_MS, VOICE_LEASE_RENEW_MS, isCanonicalRoom, isMoveAnswerable, listenOf, parseCommsAnswerMoveResult,
    parseVoiceInbox, parseVoiceLeaseResult, parseVoiceNets, type DockNet, type DockNetTarget, type VoicePan,
} from '../lib/commsVoice';
import {
    CALLS_SEEN_STORE, DOCK_STACK_STORE, DOCK_VOLUME_STORE, DOCK_WORDS, EMPTY_STACK, MIC_MUTE_STORE, PTT_PREFS_STORE, VOICE_ON_MESSAGE, VOICE_TAB_CHANNEL, addNet, carrierAlternative, chordDigit,
    dropNetAt, effectivePttKey, holds, isChordBlockedKey, isEmptyLeaseSet, isPrintableKey, isTypingTarget, joinForOrder,
    keyTargetFor, leaseSetKey, leaseSetOf, listenOfRoom, moveNet, nameOf, orgDefaultPttKey, panOf, parsePttPrefs,
    parseSeenCalls, parseStoredStack, placeNet, readStored, refusalText, removeNet, renameFrom, requestNetLost, writeStored,
    type CarrierAlternative, type DockStack, type PttMode, type PttPrefs,
} from '../lib/voiceDock';
import { isActiveStatus } from '../lib/requestStates';
import { permissionSatisfied } from '../lib/permissionImplications';
import { debugLog } from '../lib/debugLog';
import { buildMovedNow } from '../lib/buildMoved';
import { preloadWhenIdle } from '../lib/screenPreload';
import { createTrailingCooldown } from '../lib/realtimeCooldown';

/**
 * Hear several nets, talk on one.
 *
 * ONE voice client. Both are gone. What stands.
 *
 *   - A STORE KEYED BY ROOM: up to four LiveKit rooms at once, a token each, each with its own audio chain
 *     (lib/audio/netMix.ts: a bus that is lowered 12 dB while a net above it has someone talking — never muted
 *     — and a stereo placement). The order is priority (drag, or ▲▼ — one rule, lib/voiceDock.ts dropNetAt);
 *     one net is hot: push-to-talk reaches it, and PTT + a number answers another net without changing it.
 *   - THE CARRIER'S CODE loads on its own (lib/audio/livekit.ts), warmed before it is needed: a join or a microphone that
 *     comes first waits for it, a key press never does (a net that is joined has it), and a load that failed leaves no net,
 *     what this browser remembers as it was, and voice off again where the join had turned it on.
 *   - ONE MIC CAPTURE, asked for when voice is turned on; a clone of it is published into a room the first
 *     time that room is keyed and muted whenever it is not, so the mic opens on exactly the net keyed.
 *   - THE LEASE: the rooms the dock is in, reported with radio:lease on every change and every 30 s while it
 *     holds any; ended (radio:lease_end) when it holds none, when voice goes off, and on the way out of the tab
 *     (a beacon). One refused room refuses the whole set, so a net that closed (LiveKit deleted its room, its
 *     request closed, its operation left Active) or that the member can no longer hear (voice_nets stopped
 *     listing it) leaves the set on sight — before the next renewal, not after it.
 *   - ORDERS arrive in the member's own inbox (`voice_inbox`, re-read on the notification relay): a move
 *     switches the dock after a 3 s Undo; an ask and an invite never switch on their own. A move never touches
 *     the mic or the volume. Pinned all-stations calls ride the same read.
 *
 * Nothing here decides who may hear what: every token, lease and answer is authorised on the server (lib/radio.ts,
 * the minter's floor). The dock offers only what `voice_nets` lists — no role gate.
 *
 * `nets`, `talkRoom`, `listenTo`, `talkOn`, `stopListening`, `move`, `setPan`, `answerHold`, `isEnabled` /
 * `setIsEnabled`, `isTransmitting`. `currentChannel`, `setChannel`, `disconnect`, `isConnected` and
 * `activeSpeakers` stay for the screens that still read them (the header chip, OPERATE › Comms' last console, the
 * operation page) until their own slices land.
 */

/** Someone on a net, as LiveKit reports them. */
export interface NetPerson {
    identity: string;
    name: string;
    /** Their listening mark. Without a mark they are listed neither way. */
    listening: boolean;
    /** Talking right now. */
    speaking: boolean;
}

/** One held net's live state. */
export interface NetLive {
    status: 'joining' | 'joined';
    /** Everyone else on it; the member is not listed. */
    people: NetPerson[];
}

/** An order addressed to the member, as the dock shows it. */
export interface DockOrder extends CommsMoveCard {
    /** A move only: when this tab switches unless Undo is pressed (epoch ms); null when it will not by itself. */
    switchesAt: number | null;
}

/** A line the dock says once (a net it left on its own, a refusal); the member dismisses it. */
export interface DockNotice {
    id: number;
    tone: 'info' | 'warn' | 'risk';
    text: string;
    /** LiveKit's refusal hands over a net another carrier still has, when the member can join one. */
    alternative?: CarrierAlternative;
}

/** `idle` until the first answer; `failed` keeps what the last good read said. */
export type NetsReadState = 'idle' | 'ready' | 'failed';

export interface RadioContextType {
    // ── The contract ──────────────────────────────────────────────────────────────
    /** The nets in my radio, in priority order (drag / ▲▼); the hot one is `talkRoom`. */
    nets: DockNet[];
    /** The hot net's room (push-to-talk speaks there), or null when the radio holds no net. */
    talkRoom: string | null;
    /** Listen to a net (joining it as the hot net when the radio holds none). Turns voice on. */
    listenTo: (net: DockNetTarget) => Promise<void>;
    /** Make a net the hot one, joining it if needed; the old hot net is listened to. Turns voice on. */
    talkOn: (net: DockNetTarget) => Promise<void>;
    /** Leave one net. */
    stopListening: (room: string) => void;
    /** Raise (−1) or lower (+1) a net's priority. */
    move: (room: string, delta: -1 | 1) => void;
    /** Put a net at a place in the order — a drag, and the same move as `move`. */
    moveTo: (room: string, index: number) => void;
    /** Place a net left, centre or right. */
    setPan: (room: string, pan: VoicePan) => void;
    /** Hold to answer a listened net without changing the hot net. */
    answerHold: (room: string, on: boolean) => void;
    isEnabled: boolean;
    setIsEnabled: (enabled: boolean) => void;
    /** The mic is open on some net. */
    isTransmitting: boolean;

    // ── The dock ────────────────────────────────────────────────────────────────────────────────
    /** Turn voice on and rejoin this browser's nets (else the member's request's net, else the org's start net). */
    turnOn: () => Promise<void>;
    /** The net the mic is open on right now. */
    transmitRoom: string | null;
    /** Each held net's people and state. */
    live: Readonly<Record<string, NetLive>>;
    /** The nets this member can join (voice_nets); null before the first good read. */
    voiceNets: VoiceNets | null;
    netsRead: NetsReadState;
    refreshNets: () => Promise<VoiceNets | null>;
    /** Latch mode's open mic. */
    latched: boolean;
    closeMic: () => void;
    /**
     * The mic mute: while on, nothing keys the mic (the key, Hold to talk, latch, Hold to answer, a device), an open mic
     * closes at once, and the member still hears every net. This browser's, remembered.
     */
    micMuted: boolean;
    setMicMuted: (muted: boolean) => void;
    /** The on-screen push-to-talk: press and release (hold), or press to open and close (latch). */
    pttPress: () => void;
    pttRelease: () => void;
    /** The key in force; this browser's choice (null = the org's); the org's default. */
    pttKey: string;
    pttMode: PttMode;
    browserPttKey: string | null;
    orgPttKey: string;
    setPttPrefs: (prefs: PttPrefs) => void;
    /** Settings is waiting for a key: the push-to-talk key does nothing meanwhile. */
    setCapturingKey: (capturing: boolean) => void;
    volume: number;
    setVolume: (volume: number) => void;
    orders: DockOrder[];
    answerOrder: (id: string, answer: CommsMoveAnswer) => Promise<void>;
    calls: NetCallCard[];
    dismissCall: (id: string) => void;
    notices: DockNotice[];
    dismissNotice: (id: number) => void;
    /** The lease failed twice running: dispatch may not see the member on their nets. */
    leaseTrouble: boolean;
    /** The browser would not give the mic: the member can listen but not talk. */
    micBlocked: boolean;
    localAudioLevel: number;
    /** The emergency message said on this dock's net, while it is owed: the dock's band with Acknowledge. */
    eamVoice: (EamNetVoiceView & { timezone: string | null }) | null;

    // ── Kept for the screens that still read the one-net dock (gone when their slices land) ────
    isConnected: boolean;
    isConnecting: boolean;
    currentChannel: RadioChannel | null;
    setChannel: (channel: RadioChannel) => Promise<void>;
    /** Leave every net (voice stays as it is). */
    disconnect: () => void;
    activeSpeakers: string[];
    error: string | null;
}

const RadioContext = createContext<RadioContextType | null>(null);

/** One held room's machinery (never rendered; the rendered half is `live`). */
interface Slot {
    room: string;
    lk: Room | null;
    joined: boolean;
    chain: NetChain | null;
    tracks: Map<string, { el: HTMLMediaElement; source: AudioNode | null; track: RemoteTrack }>;
    /** This room's clone of the one mic capture, published the first time the room is keyed. */
    micReady: Promise<LocalAudioTrack | null> | null;
    mic: LocalAudioTrack | null;
    /** The listening mark the room's token, or its last radio:set_listen, gave it. */
    mark: VoiceListen;
    /** This tab left the room: its own Disconnected is not news. */
    leaving: boolean;
}

/** A change to the set is reported after this pause, so a burst of changes is one report (radio:lease is 6/min). */
export const LEASE_SETTLE_MS = 400;
/** The org's request updates and crew changes read voice_nets at most once in this, and once after. */
export const NETS_RELAY_COOLDOWN_MS = 10_000;
/** The colour a hot net is drawn in by the screens that still read `currentChannel`: the accent. */
const LEGACY_NET_COLOR = 'var(--sf-accent)';
const EMPTY_LEASE_KEY = leaseSetKey({ talk: null, monitors: [] });
const MIC_CAPTURE = { echoCancellation: true, noiseSuppression: true, autoGainControl: true } as const;
/** A capture let go because voice went off while the browser was asking: not the browser's refusal. */
const MIC_RELEASED = 'Voice went off before the microphone arrived.';

const readVolume = (): number => {
    const v = readStored(DOCK_VOLUME_STORE);
    return typeof v === 'number' && Number.isFinite(v) ? Math.min(Math.max(v, 0), 100) : 50;
};

const disconnectWords = (reason: unknown, net: string): { tone: DockNotice['tone']; text: string } => {
    // There was a room to leave, so its code is here.
    const why = liveKit.held()?.DisconnectReason;
    if (!why) return { tone: 'warn', text: DOCK_WORDS.netDropped(net) };
    if (reason === why.ROOM_DELETED) return { tone: 'info', text: DOCK_WORDS.netClosed(net) };
    if (reason === why.DUPLICATE_IDENTITY) return { tone: 'warn', text: DOCK_WORDS.netElsewhere(net) };
    // The cut: nothing else removes anyone. No reason given, and the net is out of the stack, so nothing rejoins it.
    if (reason === why.PARTICIPANT_REMOVED) return { tone: 'info', text: DOCK_WORDS.netNotYours(net) };
    return { tone: 'warn', text: DOCK_WORDS.netDropped(net) };
};

const without = <T,>(rec: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> => {
    if (!(key in rec)) return rec;
    const copy = { ...rec };
    delete copy[key];
    return copy;
};

export const RadioProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { currentUser } = useAuth();
    const { brandingConfig, radioConfig, rpcAction, hydratedServiceRequests, operations } = useData();
    const { isPTTActive } = useHIDPTT();
    // The dock's flag and its mover, never the place (a route change does not re-render the radio's provider).
    const { isRadioOpen } = useShellFlags();
    const { setIsRadioOpen } = useNavActions();

    // ── State ────────────────────────────────────────────────────────────────────────────────────
    const [enabled, setEnabled] = useState(false);
    const [stack, setStack] = useState<DockStack>(EMPTY_STACK);
    const [status, setStatus] = useState<Readonly<Record<string, NetLive['status']>>>({});
    const [people, setPeople] = useState<Readonly<Record<string, Omit<NetPerson, 'speaking'>[]>>>({});
    const [speaking, setSpeaking] = useState<Readonly<Record<string, string[]>>>({});
    const [transmitRoom, setTransmitRoom] = useState<string | null>(null);
    const [latched, setLatched] = useState(false);
    const [micMuted, setMicMuted] = useState<boolean>(() => readStored(MIC_MUTE_STORE) === true);
    const [voiceNets, setVoiceNets] = useState<VoiceNets | null>(null);
    const [netsRead, setNetsRead] = useState<NetsReadState>('idle');
    const [inbox, setInbox] = useState<VoiceInbox | null>(null);
    const [seenCalls, setSeenCalls] = useState<string[]>(() => parseSeenCalls(readStored(CALLS_SEEN_STORE)));
    const [switchesAt, setSwitchesAt] = useState<Readonly<Record<string, number>>>({});
    const [answeredOrders, setAnsweredOrders] = useState<ReadonlySet<string>>(() => new Set());
    const [notices, setNotices] = useState<DockNotice[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [leaseTrouble, setLeaseTrouble] = useState(false);
    const [micBlocked, setMicBlocked] = useState(false);
    const [pttPrefs, setPttPrefs] = useState<PttPrefs>(() => parsePttPrefs(readStored(PTT_PREFS_STORE)));
    const [volume, setVolume] = useState<number>(readVolume);
    const [localAudioLevel, setLocalAudioLevel] = useState(0);

    // ── Refs: the authoritative copies async work reads ─────────────────────────────────────────
    const stackRef = useRef<DockStack>(EMPTY_STACK);
    const enabledRef = useRef(false);
    const slotsRef = useRef<Map<string, Slot>>(new Map());
    const keyedRef = useRef<string | null>(null);
    const latchedRef = useRef(false);
    /** The mute, read by the one place a mic opens (keyRoom) and by latch, so no path keys past it. */
    const mutedRef = useRef(micMuted);
    const audioCtxRef = useRef<AudioContext | null>(null);
    const masterRef = useRef<GainNode | null>(null);
    const micRef = useRef<LocalAudioTrack | null>(null);
    const micPromiseRef = useRef<Promise<LocalAudioTrack> | null>(null);
    /** Moves on every release: a capture the browser hands over after it belongs to nobody. */
    const micGenRef = useRef(0);
    const meterRef = useRef<MicLevelMeter | null>(null);
    const meterRafRef = useRef<number | null>(null);
    const capturingRef = useRef(false);
    const noticeSeqRef = useRef(0);
    const inboxRef = useRef<VoiceInbox | null>(null);
    const answeredRef = useRef<Set<string>>(new Set());
    const switchTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
    const brandingRef = useRef(brandingConfig);
    useEffect(() => { brandingRef.current = brandingConfig; }, [brandingConfig]);
    /** The last good voice_nets read, for work that runs between renders (a refusal's alternative). */
    const voiceNetsRef = useRef<VoiceNets | null>(null);
    /** The nets changed before the carrier's code was here: they are remembered when it is. */
    const unsavedRef = useRef(false);
    /** Voice came on for a join, and the carrier's code has not been here since. */
    const onForJoinRef = useRef(false);
    const volumeRef = useRef(volume);
    useEffect(() => { volumeRef.current = volume; }, [volume]);

    const say = useCallback((tone: DockNotice['tone'], text: string, alternative?: CarrierAlternative | null) => {
        const id = ++noticeSeqRef.current;
        const notice: DockNotice = alternative ? { id, tone, text, alternative } : { id, tone, text };
        setNotices((prev) => [...prev.filter((n) => n.text !== text), notice].slice(-4));
    }, []);
    const dismissNotice = useCallback((id: number) => setNotices((prev) => prev.filter((n) => n.id !== id)), []);

    const commitStack = useCallback((next: DockStack) => {
        stackRef.current = next;
        setStack(next);
        // This browser remembers its nets while voice is on (turning voice off keeps the last set). Not before the carrier's
        // code is here: a join that code never came for changes nothing remembered, and the reload it asks for finds it all.
        unsavedRef.current = enabledRef.current && liveKit.held() === null;
        if (enabledRef.current && !unsavedRef.current) writeStored(DOCK_STACK_STORE, next);
    }, []);

    /** The carrier's code is here: what changed while it was on its way is remembered (voice going off forgets it). */
    const rememberNets = useCallback(() => {
        if (unsavedRef.current) writeStored(DOCK_STACK_STORE, stackRef.current);
        unsavedRef.current = false;
    }, []);

    const sound = useCallback((url: string | undefined) => {
        if (!url) return;
        if (audioCtxRef.current?.state === 'suspended') void audioCtxRef.current.resume().catch(() => undefined);
        playCachedSound(url, volumeRef.current);
    }, []);

    // ── Audio: one context, one master gain (the volume), a chain per net ───────────────────────
    useEffect(() => {
        const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctx) return;
        let ctx: AudioContext;
        try {
            ctx = new Ctx();
        } catch {
            return;
        }
        const master = ctx.createGain();
        master.gain.value = volumeGain(volumeRef.current);
        master.connect(ctx.destination);
        audioCtxRef.current = ctx;
        masterRef.current = master;
        return () => {
            audioCtxRef.current = null;
            masterRef.current = null;
            void ctx.close().catch(() => undefined);
        };
    }, []);

    const resumeAudio = useCallback(() => {
        const ctx = audioCtxRef.current;
        if (ctx && ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    }, []);

    useEffect(() => {
        const master = masterRef.current;
        if (master) setParam(master.gain, volumeGain(volume), audioCtxRef.current);
        writeStored(DOCK_VOLUME_STORE, volume);
    }, [volume]);

    // ── The mic: one capture; a clone per keyed room ─────────────────────────────────────────────
    const stopMeter = useCallback(() => {
        if (meterRafRef.current !== null) {
            cancelAnimationFrame(meterRafRef.current);
            meterRafRef.current = null;
        }
        meterRef.current?.dispose();
        meterRef.current = null;
        setLocalAudioLevel(0);
    }, []);

    const startMeter = useCallback((track: LocalAudioTrack) => {
        stopMeter();
        const meter = attachMicLevelMeter(track);
        if (!meter) return;
        meterRef.current = meter;
        let flip = false;
        const tick = () => {
            if (!meterRef.current) return;
            flip = !flip;
            if (flip) setLocalAudioLevel(meterRef.current.getLevel());
            meterRafRef.current = requestAnimationFrame(tick);
        };
        meterRafRef.current = requestAnimationFrame(tick);
    }, [stopMeter]);

    const ensureMic = useCallback((): Promise<LocalAudioTrack> => {
        if (micRef.current) return Promise.resolve(micRef.current);
        if (!micPromiseRef.current) {
            const gen = micGenRef.current;
            // Here already (warmed, or a net is joined): the browser is asked in this very press, with nothing to wait for.
            const kit = liveKit.held();
            const capture = kit ? kit.createLocalAudioTrack(MIC_CAPTURE) : liveKit.load().then((loaded) => {
                // Voice went off while it loaded: the browser is never asked.
                if (gen !== micGenRef.current) throw new Error(MIC_RELEASED);
                return loaded.createLocalAudioTrack(MIC_CAPTURE);
            });
            micPromiseRef.current = capture.then((track) => {
                if (gen !== micGenRef.current) {
                    // Voice went off while the browser was asking: the capture it hands over now is let go at once,
                    // or the device would stay open with nothing on.
                    try { track.stop(); } catch { /* already stopped */ }
                    throw new Error(MIC_RELEASED);
                }
                micRef.current = track;
                setMicBlocked(false);
                return track;
            }, (e: unknown) => {
                if (gen === micGenRef.current) {
                    micPromiseRef.current = null;
                    // Code that did not load is not the browser's refusal: the next key asks again.
                    if (!(e instanceof LiveKitLoadError)) setMicBlocked(true);
                }
                throw e;
            });
        }
        return micPromiseRef.current;
    }, []);

    const releaseMic = useCallback(() => {
        micGenRef.current += 1;
        const mic = micRef.current;
        micRef.current = null;
        micPromiseRef.current = null;
        try { mic?.stop(); } catch { /* already stopped */ }
    }, []);

    /** Close the mic wherever it is open (hold released, latch closed, the net left). */
    const unkey = useCallback(() => {
        const room = keyedRef.current;
        if (room === null) return;
        keyedRef.current = null;
        setTransmitRoom(null);
        stopMeter();
        const mic = slotsRef.current.get(room)?.mic;
        if (mic) void mic.mute().catch(() => undefined);
        sound(brandingRef.current.radioSquelchUrl);
    }, [sound, stopMeter]);

    /** Open the mic on `room` — a held, joined net — and nowhere else. Never while muted. */
    const keyRoom = useCallback(async (room: string) => {
        if (mutedRef.current) return;
        const slot = slotsRef.current.get(room);
        const kit = liveKit.held();
        if (!kit || !slot?.lk || !slot.joined || keyedRef.current === room) return;
        if (keyedRef.current !== null) unkey();
        keyedRef.current = room;
        setTransmitRoom(room);
        resumeAudio();
        /** Nothing opened: no open mic is claimed, latch included. */
        const notKeyed = () => {
            if (keyedRef.current === room) {
                keyedRef.current = null;
                setTransmitRoom(null);
            }
            if (latchedRef.current && keyedRef.current === null) {
                latchedRef.current = false;
                setLatched(false);
            }
        };
        let master: LocalAudioTrack;
        try {
            master = await ensureMic();
        } catch (e) {
            debugLog('[Radio] key failed: no microphone', e);
            notKeyed();
            // The browser's refusal is said; a capture let go because voice went off is nobody's refusal.
            if (enabledRef.current && !(e instanceof Error && e.message === MIC_RELEASED)) say('warn', DOCK_WORDS.micRefused);
            return;
        }
        if (keyedRef.current !== room || slotsRef.current.get(room) !== slot || !slot.lk) return;
        if (!slot.micReady) {
            const clone = new kit.LocalAudioTrack(master.mediaStreamTrack.clone(), undefined, true);
            slot.micReady = slot.lk.localParticipant
                .publishTrack(clone, { source: kit.Track.Source.Microphone })
                .then(() => {
                    if (slot.leaving) {
                        // LiveKit answered after the net was left.
                        try { clone.stop(); } catch { /* gone */ }
                        return null;
                    }
                    slot.mic = clone;
                    return clone;
                }, () => {
                    try { clone.stop(); } catch { /* gone */ }
                    slot.micReady = null;
                    return null;
                });
        }
        const mic = await slot.micReady;
        if (!mic) {
            // Not published (refused, or the net went meanwhile): nothing opened, and the browser is not blamed.
            notKeyed();
            return;
        }
        try {
            if (keyedRef.current !== room) {
                // Released while the mic was being published: it closes again at once.
                await mic.mute();
                return;
            }
            await mic.unmute();
            if (keyedRef.current !== room) {
                await mic.mute();
                return;
            }
        } catch (e) {
            debugLog('[Radio] key failed', e);
            notKeyed();
            return;
        }
        sound(brandingRef.current.radioMicCueUrl);
        startMeter(master);
    }, [ensureMic, resumeAudio, say, sound, startMeter, unkey]);

    // ── Rooms ────────────────────────────────────────────────────────────────────────────────────
    const readPeople = useCallback((room: string) => {
        const lk = slotsRef.current.get(room)?.lk;
        if (!lk) return;
        const remotes: RemoteParticipant[] = lk.remoteParticipants ? Array.from(lk.remoteParticipants.values()) : [];
        const list = remotes
            .map((p) => ({ identity: p.identity, name: p.name || p.identity, listening: listenOf(p.attributes) === 'monitor' }))
            .sort((a, b) => a.name.localeCompare(b.name));
        setPeople((prev) => ({ ...prev, [room]: list }));
    }, []);

    /** Take a room's machinery apart: its LiveKit room left, its audio unplugged. The stack is the caller's. */
    const teardown = useCallback((slot: Slot) => {
        slot.leaving = true;
        if (slotsRef.current.get(slot.room) === slot) slotsRef.current.delete(slot.room);
        if (keyedRef.current === slot.room) {
            unkey();
            // A latch open on this net ends with it: its mic never moves to another net by itself (a move never
            // touches the mic), and nothing may go on saying the mic is open.
            if (latchedRef.current) {
                latchedRef.current = false;
                setLatched(false);
            }
        }
        for (const { el, source, track } of slot.tracks.values()) {
            try { source?.disconnect(); } catch { /* gone */ }
            try { track.detach(el); } catch { /* gone */ }
            el.remove();
        }
        slot.tracks.clear();
        if (slot.chain) disposeNetChain(slot.chain);
        try { slot.mic?.stop(); } catch { /* gone */ }
        try { slot.lk?.disconnect(); } catch { /* gone */ }
        setStatus((prev) => without(prev, slot.room));
        setPeople((prev) => without(prev, slot.room));
        setSpeaking((prev) => without(prev, slot.room));
    }, [unkey]);

    /** Tell LiveKit (through the server) that this tab now talks or listens on a joined room. */
    const mark = useCallback((room: string, listen: VoiceListen) => {
        const slot = slotsRef.current.get(room);
        if (!slot?.joined || slot.mark === listen) return;
        slot.mark = listen;
        void rpcAction('radio:set_listen', { roomName: room, listen }).catch(() => undefined);
    }, [rpcAction]);

    /** Leave a held net: out of the stack (a hot net hands over to the highest net left), out of LiveKit. */
    const leaveNet = useCallback((room: string) => {
        const before = stackRef.current;
        const after = removeNet(before, room);
        if (after !== before) commitStack(after);
        const slot = slotsRef.current.get(room);
        if (slot) teardown(slot);
        if (before.talkRoom === room && after.talkRoom !== null) mark(after.talkRoom, 'talk');
        if (latchedRef.current && keyedRef.current === null) {
            latchedRef.current = false;
            setLatched(false);
        }
    }, [commitStack, mark, teardown]);

    /** A room this tab did not leave went away: out of the stack, and the dock says why. */
    const onRoomGone = useCallback((room: string, lk: Room, reason: unknown) => {
        const slot = slotsRef.current.get(room);
        if (!slot || slot.lk !== lk || slot.leaving) return;
        const net = nameOf(stackRef.current, room);
        leaveNet(room);
        const words = disconnectWords(reason, net);
        say(words.tone, words.text);
    }, [leaveNet, say]);

    const attachTrack = useCallback((slot: Slot, track: RemoteTrack) => {
        if (!track.sid || track.kind !== liveKit.held()?.Track.Kind.Audio || slot.tracks.has(track.sid)) return;
        const el = track.attach();
        el.volume = 1;
        el.setAttribute('data-radio-net', slot.room);
        document.body.appendChild(el);
        let source: AudioNode | null = null;
        const ctx = audioCtxRef.current;
        if (ctx && slot.chain) {
            try {
                source = ctx.createMediaElementSource(el);
                source.connect(slot.chain.input);
            } catch (e) {
                // The element still plays on its own: heard, just not lowered or placed.
                debugLog('[Radio] mix chain failed', e);
                source = null;
            }
        }
        slot.tracks.set(track.sid, { el, source, track });
    }, []);

    const detachTrack = useCallback((slot: Slot, track: RemoteTrack) => {
        if (!track.sid) return;
        const held = slot.tracks.get(track.sid);
        if (!held) return;
        slot.tracks.delete(track.sid);
        try { held.source?.disconnect(); } catch { /* gone */ }
        try { track.detach(held.el); } catch { /* gone */ }
        held.el.remove();
    }, []);

    // ── Voice on and off ────────────────────────────────────────────────────────────────────────
    /** This browser's voice-tab channel: turning voice on here tells the other tabs. */
    const voiceTabRef = useRef<BroadcastChannel | null>(null);
    /** Turn voice on; true when this is what turned it on. */
    const enable = useCallback((): boolean => {
        if (enabledRef.current) return false;
        enabledRef.current = true;
        setEnabled(true);
        try { voiceTabRef.current?.postMessage({ kind: VOICE_ON_MESSAGE }); } catch { /* a closed channel: this tab alone */ }
        resumeAudio();
        // Pass 1E: turning voice on asks for the microphone once. A refusal still lets the member listen.
        void ensureMic().catch(() => undefined);
        return true;
    }, [ensureMic, resumeAudio]);

    const leaveAll = useCallback(() => {
        latchedRef.current = false;
        setLatched(false);
        unkey();
        for (const slot of Array.from(slotsRef.current.values())) teardown(slot);
        stackRef.current = EMPTY_STACK;
        setStack(EMPTY_STACK);
    }, [teardown, unkey]);

    /** Every move's pending switch stops: a move never turns voice back on by itself (the card stays to answer). */
    const clearSwitches = useCallback(() => {
        for (const t of switchTimersRef.current.values()) clearTimeout(t);
        switchTimersRef.current.clear();
        setSwitchesAt({});
    }, []);

    const disable = useCallback(() => {
        clearSwitches();
        leaveAll();
        enabledRef.current = false;
        unsavedRef.current = false;
        onForJoinRef.current = false;
        setEnabled(false);
        setError(null);
        releaseMic();
    }, [clearSwitches, leaveAll, releaseMic]);

    const setIsEnabled = useCallback((on: boolean) => {
        if (on) enable();
        else disable();
    }, [enable, disable]);

    // ── Joining ─────────────────────────────────────────────────────────────────────────────────
    /** Mint a token for a room (the server's floor decides) and join it. Resolves true once joined, false when given up. */
    const joinRoom = useCallback(async (room: string, listen: VoiceListen): Promise<boolean> => {
        if (slotsRef.current.has(room)) return slotsRef.current.get(room)?.joined === true;
        const ctx = audioCtxRef.current;
        const master = masterRef.current;
        const slot: Slot = {
            room, lk: null, joined: false,
            chain: ctx && master ? createNetChain(ctx, master, panOf(stackRef.current, room)) : null,
            tracks: new Map(), micReady: null, mic: null, mark: listen, leaving: false,
        };
        slotsRef.current.set(room, slot);
        setStatus((prev) => ({ ...prev, [room]: 'joining' }));

        const giveUp = (text: string) => {
            if (slotsRef.current.get(room) !== slot) return;
            const net = nameOf(stackRef.current, room);
            teardown(slot);
            const before = stackRef.current;
            const after = removeNet(before, room);
            if (after !== before) commitStack(after);
            if (before.talkRoom === room && after.talkRoom !== null) mark(after.talkRoom, 'talk');
            // No code, so no net is on in this tab: voice a join turned on goes off with the last, and Turn on is the way back.
            if (liveKit.held() === null && onForJoinRef.current && after.order.length === 0) disable();
            setError(text);
            // LiveKit's refusal is named as LiveKit's and hands over a net another carrier holds; its absence too.
            if (text === DOCK_WORDS.livekitRefused || text === DOCK_WORDS.livekitUnavailable) say('risk', text, carrierAlternative(voiceNetsRef.current));
            // The build moved: the page's to reload, no carrier's fault and no net's.
            else if (text === DOCK_WORDS.newVersion) say('warn', text);
            else say('risk', `${net}: ${text}`);
        };

        // The carrier's code before anything is asked for: a load that fails spends no token and leaves no room.
        let kit = liveKit.held();
        if (!kit) {
            try {
                kit = await liveKit.load();
            } catch (e) {
                debugLog('[Radio] the voice code did not load', e);
                const moved = await buildMovedNow();
                // A press meanwhile asked again, and it is here.
                kit = liveKit.held();
                if (!kit) {
                    giveUp(moved ? DOCK_WORDS.newVersion : DOCK_WORDS.livekitUnavailable);
                    return false;
                }
            }
            rememberNets();
            if (slotsRef.current.get(room) !== slot || slot.leaving) return false;
        }
        const { Room: CarrierRoom, RoomEvent } = kit;

        let token: string;
        let url: string;
        try {
            const ref = parseRoomRef(room);
            const minted: unknown = ref?.kind === 'operation'
                ? await rpcAction('radio:op_auth', { operationId: ref.id, listen })
                : await rpcAction('radio:auth', { roomName: room, listen });
            const m = (minted ?? {}) as { livekitToken?: unknown; url?: unknown };
            if (typeof m.livekitToken !== 'string' || typeof m.url !== 'string') throw new Error('The radio did not answer with a way in.');
            token = m.livekitToken;
            url = m.url;
        } catch (e) {
            // The server's own words: the floor, the daily budget, "not set up".
            giveUp(refusalText(e, DOCK_WORDS.livekitRefused));
            return false;
        }
        if (slotsRef.current.get(room) !== slot || slot.leaving) return false;

        const lk = new CarrierRoom({ adaptiveStream: true, dynacast: true });
        slot.lk = lk;
        lk.on(RoomEvent.Disconnected, (reason?: DisconnectReason) => onRoomGone(room, lk, reason));
        lk.on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
            if (slotsRef.current.get(room) !== slot) return;
            const names = speakers.filter((p) => !p.isLocal).map((p) => p.name || p.identity);
            setSpeaking((prev) => ({ ...prev, [room]: names }));
        });
        const onPeople = () => { if (slotsRef.current.get(room) === slot) readPeople(room); };
        lk.on(RoomEvent.ParticipantConnected, onPeople);
        lk.on(RoomEvent.ParticipantDisconnected, onPeople);
        lk.on(RoomEvent.ParticipantAttributesChanged, onPeople);
        lk.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => { if (slotsRef.current.get(room) === slot) attachTrack(slot, track); });
        lk.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => detachTrack(slot, track));

        try {
            await lk.connect(url, token);
        } catch (e) {
            debugLog('[Radio] LiveKit connect failed', e);
            giveUp(DOCK_WORDS.livekitRefused);
            return false;
        }
        if (slotsRef.current.get(room) !== slot || slot.leaving) {
            try { lk.disconnect(); } catch { /* gone */ }
            return false;
        }
        slot.joined = true;
        setStatus((prev) => ({ ...prev, [room]: 'joined' }));
        readPeople(room);
        // The token's mark was the net's place when the join began; a swap since then is said now.
        mark(room, listenOfRoom(stackRef.current, room));
        return true;
    }, [attachTrack, commitStack, detachTrack, disable, mark, onRoomGone, readPeople, rememberNets, rpcAction, say, teardown]);

    // ── The contract's verbs ────────────────────────────────────────────────────────────────────
    /** Add a net as `as` and join it; a hot swap is said on both sides (radio:set_listen twice). */
    const take = useCallback(async (net: DockNetTarget, as: VoiceListen, cameOn = false): Promise<void> => {
        if (!isCanonicalRoom(net.room)) return;
        if (enable() || cameOn) onForJoinRef.current = true;
        setError(null);
        const before = stackRef.current;
        const added = addNet(before, net, as);
        if (!added.ok) {
            setError(DOCK_WORDS.full);
            say('warn', DOCK_WORDS.full);
            return;
        }
        const after = added.stack;
        if (after === before) return;
        commitStack(after);
        if (before.talkRoom !== null && before.talkRoom !== after.talkRoom) mark(before.talkRoom, 'monitor');
        if (after.talkRoom !== null && after.talkRoom !== before.talkRoom) mark(after.talkRoom, 'talk');
        if (!slotsRef.current.has(net.room)) await joinRoom(net.room, listenOfRoom(after, net.room));
    }, [commitStack, enable, joinRoom, mark, say]);

    const listenTo = useCallback((net: DockNetTarget) => take(net, 'monitor'), [take]);
    const talkOn = useCallback((net: DockNetTarget) => take(net, 'talk'), [take]);
    const stopListening = useCallback((room: string) => leaveNet(room), [leaveNet]);

    const move = useCallback((room: string, delta: -1 | 1) => {
        const next = moveNet(stackRef.current, room, delta);
        if (next !== stackRef.current) commitStack(next);
    }, [commitStack]);

    const moveTo = useCallback((room: string, index: number) => {
        const next = dropNetAt(stackRef.current, room, index);
        if (next !== stackRef.current) commitStack(next);
    }, [commitStack]);

    const setPan = useCallback((room: string, pan: VoicePan) => {
        const next = placeNet(stackRef.current, room, pan);
        if (next !== stackRef.current) commitStack(next);
    }, [commitStack]);

    // ── Push-to-talk ─────────────────────────────────────────────────────────────────────────────
    const pttKey = effectivePttKey(pttPrefs, radioConfig?.pttKey);
    const orgPttKey = orgDefaultPttKey(radioConfig?.pttKey);
    const pttModeRef = useRef<PttMode>(pttPrefs.mode);
    useEffect(() => { pttModeRef.current = pttPrefs.mode; }, [pttPrefs.mode]);

    /** Key the hot net — or, with a number, the nth net — leaving the hot net as it is. */
    const keyTarget = useCallback((digit: number | null) => {
        liveKit.warm();
        const room = keyTargetFor(stackRef.current, digit);
        if (room !== null && slotsRef.current.get(room)?.joined) void keyRoom(room);
        // PTT + a number names one net. While that net cannot be keyed (still joining, or no such net) the mic is
        // closed: the member's words never go to the hot net while they believe they are answering another.
        else if (digit !== null) unkey();
    }, [keyRoom, unkey]);

    const toggleLatch = useCallback(() => {
        if (latchedRef.current) {
            latchedRef.current = false;
            setLatched(false);
            unkey();
            return;
        }
        liveKit.warm();
        const room = stackRef.current.talkRoom;
        // Muted: a latch would claim an open mic that sends nothing.
        if (mutedRef.current || room === null || !slotsRef.current.get(room)?.joined) return;
        latchedRef.current = true;
        setLatched(true);
        void keyRoom(room);
    }, [keyRoom, unkey]);

    const closeMic = useCallback(() => {
        latchedRef.current = false;
        setLatched(false);
        unkey();
    }, [unkey]);

    /** Mute closes whatever mic is open, latch included, at once; unmute only lets the key work again. */
    const chooseMicMuted = useCallback((muted: boolean) => {
        mutedRef.current = muted;
        setMicMuted(muted);
        writeStored(MIC_MUTE_STORE, muted);
        if (muted) closeMic();
    }, [closeMic]);

    // The mute is the browser's, so another tab's press is this tab's too: muted there, this tab's mic closes and its key
    // sends nothing. The storage event reaches only the OTHER tabs; this one wrote it above.
    useEffect(() => {
        const onStorage = (e: StorageEvent) => {
            if (e.key !== MIC_MUTE_STORE) return;
            let muted = false;
            try { muted = e.newValue !== null && JSON.parse(e.newValue) === true; } catch { /* not ours: unmuted, as at mount */ }
            mutedRef.current = muted;
            setMicMuted(muted);
            if (muted) closeMic();
        };
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
    }, [closeMic]);

    const pttPress = useCallback(() => {
        if (pttModeRef.current === 'latch') toggleLatch();
        else keyTarget(null);
    }, [keyTarget, toggleLatch]);
    const pttRelease = useCallback(() => {
        if (pttModeRef.current === 'hold') unkey();
    }, [unkey]);

    /** Where a latched mic goes back to when Hold to answer is let go. */
    const answerResumeRef = useRef<string | null>(null);
    const answerHold = useCallback((room: string, on: boolean) => {
        if (on) {
            if (!stackRef.current.order.includes(room)) return;
            answerResumeRef.current = latchedRef.current ? keyedRef.current : null;
            void keyRoom(room);
        } else if (keyedRef.current === room) {
            const back = answerResumeRef.current;
            answerResumeRef.current = null;
            unkey();
            if (!latchedRef.current) return;
            // Latched: "release and you're back" — the mic is open again where it was before the answer. If that
            // net is gone, the latch ends rather than claim an open mic.
            if (back !== null && back !== room && slotsRef.current.get(back)?.joined) {
                void keyRoom(back);
            } else {
                latchedRef.current = false;
                setLatched(false);
            }
        }
    }, [keyRoom, unkey]);

    // The keyboard: the member's key, held or latched; PTT + n answers.
    const pttDownRef = useRef(false);
    const digitRef = useRef<number | null>(null);
    useEffect(() => {
        if (!enabled) return;
        const chordOn = !isChordBlockedKey(pttKey);
        const onDown = (e: KeyboardEvent) => {
            if (capturingRef.current) return;
            if (e.code === pttKey) {
                if (isTypingTarget(e.target) && isPrintableKey(e.code)) return;
                e.preventDefault();
                if (e.repeat || pttDownRef.current) return;
                pttDownRef.current = true;
                if (pttModeRef.current === 'latch') toggleLatch();
                else keyTarget(null);
                return;
            }
            if (!chordOn || !pttDownRef.current || pttModeRef.current !== 'hold') return;
            const digit = chordDigit(e.code);
            if (digit === null) return;
            e.preventDefault();
            if (e.repeat || digitRef.current === digit) return;
            digitRef.current = digit;
            keyTarget(digit);
        };
        const onUp = (e: KeyboardEvent) => {
            if (e.code === pttKey) {
                if (!pttDownRef.current) return;
                pttDownRef.current = false;
                digitRef.current = null;
                if (pttModeRef.current === 'hold') unkey();
                return;
            }
            const digit = chordDigit(e.code);
            if (digit !== null && digitRef.current === digit) {
                digitRef.current = null;
                // The key still held: back to the hot net.
                if (pttDownRef.current && pttModeRef.current === 'hold') keyTarget(null);
            }
        };
        // A held key whose release the page never hears (alt-tab, a hidden tab) must not leave the mic open.
        const onLost = () => {
            if (!pttDownRef.current) return;
            pttDownRef.current = false;
            digitRef.current = null;
            if (pttModeRef.current === 'hold') unkey();
        };
        const onVisibility = () => { if (document.visibilityState === 'hidden') onLost(); };
        window.addEventListener('keydown', onDown);
        window.addEventListener('keyup', onUp);
        window.addEventListener('blur', onLost);
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            window.removeEventListener('keydown', onDown);
            window.removeEventListener('keyup', onUp);
            window.removeEventListener('blur', onLost);
            document.removeEventListener('visibilitychange', onVisibility);
            onLost();
        };
    }, [enabled, keyTarget, pttKey, toggleLatch, unkey]);

    // A device push-to-talk (WebHID or a controller): its edges, in the key's mode.
    const prevDeviceRef = useRef(false);
    useEffect(() => {
        if (isPTTActive === prevDeviceRef.current) return;
        prevDeviceRef.current = isPTTActive;
        if (!enabledRef.current) return;
        // Outside the effect body: keying sets state (react-hooks/set-state-in-effect).
        void (async () => {
            if (pttModeRef.current === 'latch') {
                if (isPTTActive) toggleLatch();
            } else if (isPTTActive) {
                keyTarget(null);
            } else {
                unkey();
            }
        })();
    }, [isPTTActive, keyTarget, toggleLatch, unkey]);

    const choosePttPrefs = useCallback((prefs: PttPrefs) => {
        const next = parsePttPrefs(prefs);
        setPttPrefs(next);
        writeStored(PTT_PREFS_STORE, next);
        if (next.mode === 'hold' && latchedRef.current) closeMic();
    }, [closeMic]);
    const setCapturingKey = useCallback((on: boolean) => { capturingRef.current = on; }, []);

    // ── Lowering and placement ──────────────────────────────────────────────────────────────────
    const speakingRooms = useMemo(
        () => new Set(Object.entries(speaking).filter(([, names]) => names.length > 0).map(([room]) => room)),
        [speaking],
    );
    const lowered = useMemo(() => loweredRooms(stack.order, speakingRooms), [stack.order, speakingRooms]);
    // An emergency message said on the net lowers EVERY net 12 dB while it plays (lowered, never muted).
    const eam = useEam();
    const netUp = enabled && stack.order.some((r) => status[r] === 'joined');
    const eamTone = brandingConfig?.eamTone;
    const eamSoundUrl = brandingConfig?.eamSoundUrl;
    const audioCtxOf = useCallback(() => audioCtxRef.current, []);
    const voiceUserId = currentUser?.id ?? null;
    const eamVoiceOpts = useMemo(() => ({
        netUp, toneChosen: eamToneSource({ eamTone, eamSoundUrl }).kind !== 'none', audioCtx: audioCtxOf, userId: voiceUserId,
    }), [netUp, eamTone, eamSoundUrl, audioCtxOf, voiceUserId]);
    const { attention, band: eamBand } = useEamNetVoice(eam, eamVoiceOpts);
    const voiceTimezone = currentUser?.timezone ?? null;
    const eamVoice = useMemo(() => (eamBand ? { ...eamBand, timezone: voiceTimezone } : null), [eamBand, voiceTimezone]);
    useEffect(() => {
        for (const room of stack.order) {
            const chain = slotsRef.current.get(room)?.chain;
            if (chain) setNetDuck(chain, attention || lowered.has(room), audioCtxRef.current);
        }
    }, [lowered, attention, stack.order, status]);
    useEffect(() => {
        for (const room of stack.order) {
            const chain = slotsRef.current.get(room)?.chain;
            if (chain) setNetPan(chain, panOf(stack, room), audioCtxRef.current);
        }
    }, [stack, status]);

    // The squelch when the last remote voice stops (debounced over breath pauses, as before).
    const remoteTalking = speakingRooms.size > 0;
    const squelchRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const wasTalkingRef = useRef(false);
    useEffect(() => {
        if (squelchRef.current) clearTimeout(squelchRef.current);
        if (wasTalkingRef.current && !remoteTalking) {
            squelchRef.current = setTimeout(() => sound(brandingRef.current.radioSquelchUrl), 1000);
        }
        wasTalkingRef.current = remoteTalking;
    }, [remoteTalking, sound]);

    // ── The lease ─────────────────────────────────────────────────────────────────
    const joinedRooms = useMemo(() => new Set(stack.order.filter((r) => status[r] === 'joined')), [stack.order, status]);
    const desired = useMemo(
        () => (enabled ? leaseSetOf(stack, joinedRooms) : { talk: null, monitors: [] }),
        [enabled, stack, joinedRooms],
    );
    const desiredRef = useRef(desired);
    useEffect(() => { desiredRef.current = desired; }, [desired]);
    const desiredKey = leaseSetKey(desired);
    const holdsAny = !isEmptyLeaseSet(desired);

    const leaseRef = useRef({ inflight: false, again: false, lastSent: EMPTY_LEASE_KEY, failures: 0 });
    const reconcileRef = useRef<() => Promise<void>>(async () => undefined);

    /** The rooms a renewal says this member lost (any kind of net, an op net too): leave each with the one line. */
    const dropLost = useCallback((lost: readonly string[]) => {
        for (const room of lost) {
            if (!holds(stackRef.current, room)) continue;
            const net = nameOf(stackRef.current, room);
            leaveNet(room);
            say('info', DOCK_WORDS.netNotYours(net));
        }
    }, [leaveNet, say]);

    const sendLease = useCallback(async () => {
        const s = leaseRef.current;
        if (s.inflight) {
            s.again = true;
            return;
        }
        s.inflight = true;
        try {
            for (;;) {
                s.again = false;
                const set = desiredRef.current;
                const key = leaseSetKey(set);
                try {
                    if (isEmptyLeaseSet(set)) {
                        if (s.lastSent !== key) await rpcAction('radio:lease_end', {});
                    } else {
                        const answer = parseVoiceLeaseResult(await rpcAction('radio:lease', { talk: set.talk, monitors: set.monitors }));
                        dropLost(answer?.lost ?? []);
                    }
                    s.lastSent = key;
                    if (s.failures > 0) setLeaseTrouble(false);
                    s.failures = 0;
                } catch (e) {
                    debugLog('[Radio] lease refused', e);
                    s.failures += 1;
                    if (s.failures >= 2) setLeaseTrouble(true);
                    void reconcileRef.current();
                    break;
                }
                if (!s.again) break;
            }
        } finally {
            s.inflight = false;
        }
    }, [dropLost, rpcAction]);

    const leaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const scheduleLease = useCallback(() => {
        if (leaseTimerRef.current) clearTimeout(leaseTimerRef.current);
        leaseTimerRef.current = setTimeout(() => {
            leaseTimerRef.current = null;
            void sendLease();
        }, LEASE_SETTLE_MS);
    }, [sendLease]);

    // Every change to the set is reported (after a short settle) …
    useEffect(() => {
        if (desiredKey === leaseRef.current.lastSent && !leaseRef.current.inflight) return;
        scheduleLease();
    }, [desiredKey, scheduleLease]);
    // … and the set is renewed every 30 s while it holds any net.
    useEffect(() => {
        if (!holdsAny) return;
        const t = setInterval(() => { void sendLease(); }, VOICE_LEASE_RENEW_MS);
        return () => clearInterval(t);
    }, [holdsAny, sendLease]);
    useEffect(() => () => { if (leaseTimerRef.current) clearTimeout(leaseTimerRef.current); }, []);

    // The way out of the tab: every room is left and the lease ends now (a beacon outlives the page).
    useEffect(() => {
        const out = () => {
            for (const slot of slotsRef.current.values()) {
                slot.leaving = true;
                try { slot.lk?.disconnect(); } catch { /* gone */ }
            }
            if (leaseRef.current.lastSent === EMPTY_LEASE_KEY) return;
            leaseRef.current.lastSent = EMPTY_LEASE_KEY;
            try {
                navigator.sendBeacon('/api/services', new Blob([JSON.stringify({ action: 'radio:lease_end', payload: {} })], { type: 'application/json' }));
            } catch { /* best effort: the lease lapses on its own within 75 s */ }
        };
        // A page the browser kept (the back-forward cache; iOS Safari keeps them readily) comes back with every room
        // already left and its lease ended above; it comes back with voice OFF, or its renewals would put the member
        // back on nets they are not on. This browser's nets stay remembered for Turn on.
        const back = (e: PageTransitionEvent) => {
            if (e.persisted && enabledRef.current) disable();
        };
        window.addEventListener('pagehide', out);
        window.addEventListener('beforeunload', out);
        window.addEventListener('pageshow', back);
        return () => {
            window.removeEventListener('pagehide', out);
            window.removeEventListener('beforeunload', out);
            window.removeEventListener('pageshow', back);
        };
    }, [disable]);

    // One tab of this browser holds voice. Another tab turning it on takes it: this one goes off with one line and ends no lease (the other's
    // radio:lease replaces the member's set; a lease_end from here would wipe the other's rows). Turn on takes it back.
    useEffect(() => {
        if (typeof BroadcastChannel !== 'function') return undefined;
        let channel: BroadcastChannel;
        try { channel = new BroadcastChannel(VOICE_TAB_CHANNEL); } catch { return undefined; }
        voiceTabRef.current = channel;
        channel.onmessage = (e: MessageEvent) => {
            if ((e.data as { kind?: unknown } | null)?.kind !== VOICE_ON_MESSAGE || !enabledRef.current) return;
            if (leaseTimerRef.current) { clearTimeout(leaseTimerRef.current); leaseTimerRef.current = null; }
            leaseRef.current.lastSent = EMPTY_LEASE_KEY;
            disable();
            say('info', DOCK_WORDS.voiceElsewhere);
        };
        return () => {
            if (voiceTabRef.current === channel) voiceTabRef.current = null;
            channel.onmessage = null;
            try { channel.close(); } catch { /* gone */ }
        };
    }, [disable, say]);

    // Signed out: voice off.
    useEffect(() => {
        if (currentUser || !enabledRef.current) return;
        void (async () => { disable(); })();
    }, [currentUser, disable]);

    // The carrier's code, started before a join needs it: after a deploy the old build's file is gone from the server, so a tab
    // that had not loaded it could not join. In an idle moment for whoever has voice on here, and at once when the dock opens.
    const voiceOn = currentUser != null && radioConfig?.configured === true;
    useEffect(() => (voiceOn ? preloadWhenIdle(liveKit.warm) : undefined), [voiceOn]);
    useEffect(() => { if (voiceOn && isRadioOpen) liveKit.warm(); }, [voiceOn, isRadioOpen]);

    // ── What the member can join (voice_nets) and what is addressed to them (voice_inbox) ──────
    const netsSeqRef = useRef(0);
    const readNets = useCallback(async (): Promise<VoiceNets | null> => {
        const seq = ++netsSeqRef.current;
        try {
            const data: unknown = await apiService.getStateSubset('voice_nets');
            const parsed = parseVoiceNets((data as { voiceNets?: unknown } | null)?.voiceNets);
            if (!parsed) throw new Error('voice_nets: not a nets list');
            if (seq === netsSeqRef.current) {
                voiceNetsRef.current = parsed;
                setVoiceNets(parsed);
                setNetsRead('ready');
            }
            return parsed;
        } catch (e) {
            debugLog('[Radio] voice_nets read failed', e);
            if (seq === netsSeqRef.current) setNetsRead('failed');
            return null;
        }
    }, []);

    // One read at a time: every call made while one is out shares ONE read after it, so a burst of relays (each
    // request update in the org relays to every member with voice on) costs two reads, not one each, and every
    // caller still gets an answer read after it asked.
    const netsQueueRef = useRef<{ running: Promise<VoiceNets | null> | null; queued: Promise<VoiceNets | null> | null }>({ running: null, queued: null });
    const refreshNets = useCallback((): Promise<VoiceNets | null> => {
        const q = netsQueueRef.current;
        const start = (): Promise<VoiceNets | null> => {
            const run: Promise<VoiceNets | null> = readNets().finally(() => {
                if (q.running === run) q.running = null;
            });
            q.running = run;
            return run;
        };
        if (q.running === null) return start();
        q.queued ??= q.running.then(() => {
            q.queued = null;
            return start();
        });
        return q.queued;
    }, [readNets]);

    /** Undo or any other answer first stops a pending switch. */
    const stopSwitch = useCallback((id: string) => {
        const t = switchTimersRef.current.get(id);
        if (t) clearTimeout(t);
        switchTimersRef.current.delete(id);
        setSwitchesAt((prev) => without(prev, id));
    }, []);

    const answerRef = useRef<(id: string, ans: CommsMoveAnswer) => Promise<void>>(async () => undefined);
    const seenAsksRef = useRef<Set<string>>(new Set());
    const seenMovesRef = useRef<Set<string>>(new Set());
    // Read through a ref: the inbox reader must not change identity (and re-subscribe) with the opener.
    const openDockRef = useRef(setIsRadioOpen);
    useEffect(() => { openDockRef.current = setIsRadioOpen; }, [setIsRadioOpen]);

    /**
     * A move arrives: the dock opens (the member sees who moved them) and switches after the Undo window — only
     * when voice is on as it lands. One that lands with voice off waits for the member (Turn on and join, or
     * Undo), and stays theirs to answer however voice is turned on afterwards: it never arms on a later read.
     */
    const armOrders = useCallback((box: VoiceInbox) => {
        let open = false;
        for (const card of box.moves) {
            if (answeredRef.current.has(card.id)) continue;
            const firstSight = !seenMovesRef.current.has(card.id);
            seenMovesRef.current.add(card.id);
            if (card.outcome === 'moved' && firstSight && enabledRef.current) {
                const at = Date.now() + MOVE_UNDO_MS;
                switchTimersRef.current.set(card.id, setTimeout(() => {
                    switchTimersRef.current.delete(card.id);
                    void answerRef.current(card.id, 'accept');
                }, MOVE_UNDO_MS));
                setSwitchesAt((prev) => ({ ...prev, [card.id]: at }));
                // Pass 1F: "a cue in the ear and a card" — the org's assignment sound, at the dock's volume.
                sound(brandingRef.current.assignmentSoundUrl);
                open = true;
            }
            // An ask is owed work and the member is on voice: the dock opens for it too. An invite waits for the bell.
            if (card.outcome === 'asked' && !seenAsksRef.current.has(card.id)) {
                seenAsksRef.current.add(card.id);
                open = true;
            }
        }
        if (open) openDockRef.current(true);
    }, [sound]);

    const inboxSeqRef = useRef(0);
    const refreshInbox = useCallback(async () => {
        const seq = ++inboxSeqRef.current;
        try {
            const data: unknown = await apiService.getStateSubset('voice_inbox');
            const parsed = parseVoiceInbox((data as { voiceInbox?: unknown } | null)?.voiceInbox);
            if (seq !== inboxSeqRef.current || !parsed) return;
            inboxRef.current = parsed;
            setInbox(parsed);
            // An order the server no longer lists is forgotten here too.
            const open = new Set(parsed.moves.map((m) => m.id));
            const before = answeredRef.current.size;
            for (const id of [...answeredRef.current]) if (!open.has(id)) answeredRef.current.delete(id);
            if (answeredRef.current.size !== before) setAnsweredOrders(new Set(answeredRef.current));
            armOrders(parsed);
        } catch (e) {
            debugLog('[Radio] voice_inbox read failed', e);
        }
    }, [armOrders]);

    const wantReads = enabled || isRadioOpen;
    useEffect(() => {
        if (!wantReads || !currentUser) return;
        const nets = () => { void refreshNets(); };
        const box = () => { void refreshInbox(); };
        const both = () => { nets(); box(); };
        both();
        // Every request update and crew change in the org reaches every tab with voice on, and nearly none moves this member's
        // nets: one read a window, and one trailing. A crew change naming the member is their own net, read at once.
        const cooled = createTrailingCooldown(NETS_RELAY_COOLDOWN_MS);
        const requestMoved = () => { if (cooled.admit('nets', Date.now(), nets)) nets(); };
        const me = currentUser.id;
        const crewMoved = (e: Event) => {
            if (((e as CustomEvent).detail as { userId?: unknown } | null | undefined)?.userId === me) nets();
            else requestMoved();
        };
        window.addEventListener('app:realtime:request-update', requestMoved);
        window.addEventListener('app:realtime:responder-change', crewMoved);
        window.addEventListener('app:realtime:user-update', nets);
        window.addEventListener('app:realtime:reference-update', nets);
        window.addEventListener('app:realtime:notification-update', box);
        window.addEventListener('app:realtime:reconnected', both);
        return () => {
            cooled.dispose();
            window.removeEventListener('app:realtime:request-update', requestMoved);
            window.removeEventListener('app:realtime:responder-change', crewMoved);
            window.removeEventListener('app:realtime:user-update', nets);
            window.removeEventListener('app:realtime:reference-update', nets);
            window.removeEventListener('app:realtime:notification-update', box);
            window.removeEventListener('app:realtime:reconnected', both);
        };
    }, [wantReads, currentUser, refreshNets, refreshInbox]);

    // A changed set may hold a net with a call pinned on it: the inbox is read again once the set is reported.
    useEffect(() => {
        if (!holdsAny) return;
        const t = setTimeout(() => { void refreshInbox(); }, LEASE_SETTLE_MS * 3);
        return () => clearTimeout(t);
    }, [desiredKey, holdsAny, refreshInbox]);

    // ── A net that closed, or that is no longer the member's, leaves the set on sight ──
    const requestsRef = useRef(hydratedServiceRequests);
    useEffect(() => { requestsRef.current = hydratedServiceRequests; }, [hydratedServiceRequests]);
    const operationsRef = useRef(operations);
    useEffect(() => { operationsRef.current = operations; }, [operations]);
    // Whether the minter lets this member on any open request's net (lib/radio.ts isCommsManager). Only ever used to
    // KEEP a net the dock would otherwise leave; the server decides every join and every lease.
    const commsManagerRef = useRef(false);
    useEffect(() => { commsManagerRef.current = permissionSatisfied(currentUser?.permissions, 'comms:manage'); }, [currentUser]);

    /**
     * Leave every held net the member can no longer hold: a standing or unit net voice_nets no longer lists, a
     * request's net whose request closed, an operation's net whose operation left Active. Returns how many left.
     */
    const dropStale = useCallback((nets: VoiceNets | null): number => {
        let dropped = 0;
        for (const room of [...stackRef.current.order]) {
            const ref = parseRoomRef(room);
            if (!ref) continue;
            const net = nameOf(stackRef.current, room);
            let gone: string | null = null;
            if (ref.kind === 'channel' || ref.kind === 'unit') {
                if (nets && !nets.nets.some((n) => n.room === room)) gone = DOCK_WORDS.netNotYours(net);
            } else if (ref.kind === 'request') {
                const req = (requestsRef.current ?? []).find((r) => r.id === ref.id);
                if (req && !isActiveStatus(req.status)) gone = DOCK_WORDS.netClosed(net);
                else if (nets && requestNetLost(nets, room, commsManagerRef.current)) gone = DOCK_WORDS.netNotYours(net);
            } else {
                const op = (operationsRef.current ?? []).find((o) => typeof o.id === 'string' && o.id.toLowerCase() === ref.id);
                if (op && op.status !== OperationStatus.Active) gone = DOCK_WORDS.netClosed(net);
            }
            if (gone !== null) {
                leaveNet(room);
                say('info', gone);
                dropped += 1;
            }
        }
        return dropped;
    }, [leaveNet, say]);

    useEffect(() => {
        if (!enabled) return;
        // Outside the effect body: leaving sets state (react-hooks/set-state-in-effect).
        void (async () => { if (dropStale(voiceNets) > 0) scheduleLease(); })();
    }, [enabled, voiceNets, hydratedServiceRequests, operations, dropStale, scheduleLease]);

    // A net a manager renamed is called by its new name once voice_nets says it (the hot net is always stated).
    useEffect(() => {
        if (!voiceNets) return;
        void (async () => {
            const next = renameFrom(stackRef.current, voiceNets);
            if (next !== stackRef.current) commitStack(next);
        })();
    }, [voiceNets, commitStack]);

    // A refused lease: read the nets again, drop what can no longer be held, and report at once if anything went.
    useEffect(() => {
        reconcileRef.current = async () => {
            const nets = await refreshNets();
            if (dropStale(nets) > 0) void sendLease();
        };
    }, [dropStale, refreshNets, sendLease]);

    // ── Turn on: this browser's nets, else the member's open request's net, else the org's start net ─────
    const turnOn = useCallback(async () => {
        const cameOn = enable();
        const nets = await refreshNets();
        if (!enabledRef.current) return;
        const listed = new Map((nets?.nets ?? []).flatMap((n) => (n.room !== null ? [[n.room, n.name] as const] : [])));
        const remembered = parseStoredStack(readStored(DOCK_STACK_STORE));
        // An operation's net is judged by its own gate when it is minted; every other net must still be listed.
        const keep = (remembered?.order ?? []).filter((room) => parseRoomRef(room)?.kind === 'operation' || listed.has(room));
        if (remembered && keep.length > 0) {
            const hot = remembered.talkRoom !== null && keep.includes(remembered.talkRoom) ? remembered.talkRoom : keep[0];
            if (cameOn) onForJoinRef.current = true;
            commitStack({
                order: keep,
                talkRoom: hot,
                names: Object.fromEntries(keep.map((r) => [r, listed.get(r) ?? nameOf(remembered, r)])),
                pans: Object.fromEntries(keep.map((r) => [r, panOf(remembered, r)])),
            });
            await Promise.all(keep.map((r) => joinRoom(r, r === hot ? 'talk' : 'monitor')));
            return;
        }
        const pick = nets?.nets.find((n) => n.scope === 'request' && n.room !== null)
            ?? nets?.nets.find((n) => n.room !== null && n.room === nets.startRoom)
            ?? null;
        if (pick?.room) await take({ room: pick.room, name: pick.name }, 'talk', cameOn);
    }, [commitStack, enable, joinRoom, refreshNets, take]);

    // ── Orders ────────────────────────────────────────────────────────────────────────
    /**
     * An order's net becomes the hot one; the old hot net is listened to, or left when the radio is full. True when
     * the member is on the net afterwards — a join the server or LiveKit refused is not an accepted order.
     */
    const joinOrdered = useCallback(async (card: CommsMoveCard): Promise<boolean> => {
        if (enable()) onForJoinRef.current = true;
        const before = stackRef.current;
        const oldHot = before.talkRoom;
        const { stack: after, left } = joinForOrder(before, { room: card.room, name: card.netName });
        if (after === before) return slotsRef.current.get(card.room)?.joined === true;
        commitStack(after);
        if (left !== null) {
            const slot = slotsRef.current.get(left);
            if (slot) teardown(slot);
        }
        if (oldHot !== null && oldHot !== left && oldHot !== after.talkRoom) mark(oldHot, 'monitor');
        let joined: boolean;
        if (slotsRef.current.has(card.room)) {
            mark(card.room, 'talk');
            joined = slotsRef.current.get(card.room)?.joined === true;
        } else {
            joined = await joinRoom(card.room, 'talk');
        }
        if (!joined) return false;
        if (left !== null) say('info', DOCK_WORDS.movedLeft(card.netName, nameOf(before, left)));
        else say('info', DOCK_WORDS.movedOn(card.netName, oldHot !== null && oldHot !== card.room ? nameOf(before, oldHot) : null));
        return true;
    }, [commitStack, enable, joinRoom, mark, say, teardown]);

    const answerOrder = useCallback(async (id: string, ans: CommsMoveAnswer) => {
        const card = (inboxRef.current?.moves ?? []).find((m) => m.id === id);
        if (!card || answeredRef.current.has(id)) return;
        stopSwitch(id);
        answeredRef.current.add(id);
        setAnsweredOrders(new Set(answeredRef.current));
        // An order onto a Discord net is carried out by the bot, never joined here.
        const onDiscord = discordChannelOfRoom(card.room) !== null;
        if (ans === 'accept' && !onDiscord && !(await joinOrdered(card))) {
            // Not on the net: the order is not accepted. It stays the member's to answer (or to lapse); the dock
            // has already said why the join failed.
            answeredRef.current.delete(id);
            setAnsweredOrders(new Set(answeredRef.current));
            return;
        }
        try {
            const res: unknown = await rpcAction('radio:answer_move', { moveId: id, answer: ans });
            const answered = parseCommsAnswerMoveResult(res);
            if (answered === null) debugLog('[Radio] answer_move answered oddly', res);
            else if (answered.movedInDiscord) say('info', DOCK_WORDS.movedInDiscord(card.netName));
            else if (answered.joinHref) say('info', DOCK_WORDS.joinInDiscord(card.netName), { name: card.netName, carrier: 'Discord', href: answered.joinHref });
        } catch (e) {
            say('warn', refusalText(e, DOCK_WORDS.netDropped(card.netName)));
            // Refused: the ask is still the member's to answer while it stays open (the inbox read below drops one that closed).
            answeredRef.current.delete(id);
            setAnsweredOrders(new Set(answeredRef.current));
        }
        void refreshInbox();
    }, [joinOrdered, refreshInbox, rpcAction, say, stopSwitch]);
    useEffect(() => { answerRef.current = answerOrder; }, [answerOrder]);

    useEffect(() => {
        const timers = switchTimersRef.current;
        return () => {
            for (const t of timers.values()) clearTimeout(t);
            timers.clear();
        };
    }, []);

    // The order cards' expiry: the shared 5 s clock, joined only while there are any.
    const now = useNow(5_000, (inbox?.moves.length ?? 0) > 0);
    const orders = useMemo<DockOrder[]>(() => (inbox?.moves ?? [])
        .filter((m) => !answeredOrders.has(m.id) && isMoveAnswerable({ state: 'open', expiresAt: m.expiresAt }, now))
        .map((m) => ({ ...m, switchesAt: switchesAt[m.id] ?? null })),
    [inbox, answeredOrders, switchesAt, now]);

    // ── Pinned calls: on a net the member holds, until "Got it" in this browser ──────
    const calls = useMemo(() => (inbox?.calls ?? []).filter((c) => !seenCalls.includes(c.id)), [inbox, seenCalls]);
    const dismissCall = useCallback((id: string) => {
        setSeenCalls((prev) => {
            const next = [...prev.filter((x) => x !== id), id].slice(-100);
            writeStored(CALLS_SEEN_STORE, next);
            return next;
        });
    }, []);

    // ── The read side ───────────────────────────────────────────────────────────────────────────
    const nets = useMemo<DockNet[]>(() => stack.order.map((room) => ({
        room,
        name: nameOf(stack, room),
        listen: listenOfRoom(stack, room),
        pan: panOf(stack, room),
        lowered: lowered.has(room),
        joining: status[room] !== 'joined',
    })), [stack, lowered, status]);

    const live = useMemo<Readonly<Record<string, NetLive>>>(() => Object.fromEntries(stack.order.map((room) => {
        const talking = new Set(speaking[room] ?? []);
        const list = (people[room] ?? []).map((p) => ({ ...p, speaking: talking.has(p.name) }));
        return [room, { status: status[room] === 'joined' ? 'joined' : 'joining', people: list }];
    })), [stack.order, people, speaking, status]);

    const activeSpeakers = useMemo(() => [...new Set(Object.values(speaking).flat())], [speaking]);
    const isConnected = joinedRooms.size > 0;
    const isConnecting = stack.order.some((r) => status[r] !== 'joined');
    const currentChannel = useMemo<RadioChannel | null>(() => {
        const room = stack.talkRoom;
        if (room === null) return null;
        const id = room.startsWith(RADIO_ROOM_PREFIX) ? room.slice(RADIO_ROOM_PREFIX.length) : room;
        return { id, name: nameOf(stack, room), color: LEGACY_NET_COLOR };
    }, [stack]);
    const setChannel = useCallback((channel: RadioChannel) => talkOn({ room: `${RADIO_ROOM_PREFIX}${channel.id}`, name: channel.name }), [talkOn]);

    const value = useMemo<RadioContextType>(() => ({
        nets, talkRoom: stack.talkRoom, listenTo, talkOn, stopListening, move, moveTo, setPan, answerHold,
        isEnabled: enabled, setIsEnabled, isTransmitting: transmitRoom !== null,
        turnOn, transmitRoom, live, voiceNets, netsRead, refreshNets, latched, closeMic, micMuted, setMicMuted: chooseMicMuted, pttPress, pttRelease,
        pttKey, pttMode: pttPrefs.mode, browserPttKey: pttPrefs.key, orgPttKey, setPttPrefs: choosePttPrefs, setCapturingKey,
        volume, setVolume, orders, answerOrder, calls, dismissCall, notices, dismissNotice,
        leaseTrouble, micBlocked, localAudioLevel, eamVoice,
        isConnected, isConnecting, currentChannel, setChannel, disconnect: leaveAll, activeSpeakers, error,
    }), [
        nets, stack.talkRoom, listenTo, talkOn, stopListening, move, moveTo, setPan, answerHold, enabled, setIsEnabled,
        transmitRoom, turnOn, live, voiceNets, netsRead, refreshNets, latched, closeMic, micMuted, chooseMicMuted, pttPress,
        pttRelease, pttKey, pttPrefs, orgPttKey, choosePttPrefs, setCapturingKey, volume, orders, answerOrder, calls, dismissCall, notices,
        dismissNotice, leaseTrouble, micBlocked, localAudioLevel, eamVoice, isConnected, isConnecting, currentChannel, setChannel,
        leaveAll, activeSpeakers, error,
    ]);

    return <RadioContext value={value}>{children}</RadioContext>;
};

export const useRadio = () => {
    const context = use(RadioContext);
    if (!context) throw new Error('useRadio must be used within RadioProvider');
    return context;
};
