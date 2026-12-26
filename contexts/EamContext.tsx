// One provider owns everything a member's browser does with an EAM.
//
//   - WHAT IS LIVE. The boot bundle seeds it (`liveEams`, present only when the viewer has a live
//     EAM; `liveEamsUnavailable: true` when that read failed — never shown as calm). It is read
//     again (`eam_live`, the viewer's own recipient rows, Client-refused on the server) on the four
//     re-read paths: the `eam_update` relay, a refocus 15 s or more after the last read, a realtime
//     reconnect, and the service worker's message when a push lands or is clicked. Reads are free
//     of side effects; one is in flight at a time and the newest answer wins.
//   - WHAT THE SCREEN SHOWS. lib/eam.ts `eamSurfaceFor` per thread: the takeover (one at a time,
//     newest first), else the band, else nothing once the live window has run out (a clock here
//     re-checks at the next boundary, so a tab left open never shows a dead message).
//   - RECEIPTS. "delivered" once per EAM per tab after a read lands; "seen" only while the
//     takeover is drawn in a visible, focused tab. Both are upgrade-only on the server.
//   - ACKNOWLEDGING. Optimistic (the takeover closes and the tone stops at once), sent, retried
//     twice, and when it still has not landed the band says so with "Try again" — never dropped,
//     and retried again after the next good read.
//   - THE TONE (lib/eamTone.ts). Only when the org chose one, played ONCE at full volume, only
//     for a message first seen within 10 minutes of when it rang, and only when the screen
//     should ring: a new message the member has not acknowledged, or a stand-down of one they
//     had acknowledged. A merge never rings. One tone per browser: the tab that takes the
//     ring's Web Lock plays it, the others say what it is doing and never play it after;
//     without Web Locks every tab plays.
//   - TABS. A BroadcastChannel (ids and states only) carries acknowledgements and the tone's
//     state between this member's tabs of this org (each org is its own origin).
//
// A Client never gets here: the engine attaches only for a signed-in viewer who is not on the
// system Client role (by its ID, lib/clientTier.ts), so for a Client nothing listens, nothing is
// read and no surface renders. Nothing here sends or keeps message text anywhere but this tab's
// memory; every signal (realtime, service worker, tab channel) is ids only.

import React, { createContext, use, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import apiService from '../services/apiService';
import { EAM_RELAY_EVENT, REALTIME_RECONNECTED_EVENT, useDataCore } from './DataCoreContext';
import { useAuth } from './AuthContext';
import { useData } from './DataContext';
import { useNavActions } from './useNavActions';
import { useNotification } from './NotificationContext';
import { isClientTier } from '../lib/clientTier';
import { canOpenView, type ViewGateContext } from '../lib/viewGates';
import {
    EAM_ACTIONS, EAM_LIVE_MS, EAM_SEND_PERMISSION, EAM_STOOD_DOWN_SHOW_MS, EAM_SUBSETS, EAM_SW_MESSAGE,
    EAM_TONE_FRESH_MS,
    eamBodyParts, eamClock, eamSurfaceFor, isEamId, isEamLineKind, isEamTemplateKey, applyTemplate,
} from '../lib/eam';
import { eamToneSource, startEamTone, type EamToneHandle, type EamTonePlayState, type EamToneSource } from '../lib/eamTone';
import { EAM_VOICE_LOCK_PREFIX, eamNetVoiceText, eamSpeechOf, startEamNetVoice, type EamNetVoiceHandle } from '../lib/eamNetVoice';
import type { EamLine, EamPerson, LiveEam } from '../types';

// ── Constants ────────────────────────────────────────────────────────────────────────────────────

/** A tab coming back reads again when its last read is at least this old. */
export const EAM_REFOCUS_READ_MS = 15_000;
/** An acknowledgement that did not land is sent again after these waits, then said on the band. */
export const EAM_ACK_RETRY_DELAYS_MS: readonly number[] = [2_000, 5_000];
/** A failed read is tried again after these waits; the last repeats until a read lands. */
export const EAM_READ_RETRY_DELAYS_MS: readonly number[] = [5_000, 15_000, 30_000, 60_000];
/** The tab channel (one per member per org origin) and the tone's lock. */
export const EAM_TAB_CHANNEL_PREFIX = 'myrsi-eam:';
export const EAM_TONE_LOCK_PREFIX = 'myrsi-eam-tone:';

/** The person words the spine uses for someone the server could not name (lib/db/notifications.ts). */
const FORMER_MEMBER = 'A former member';

// ── The wire, checked ────────────────────────────────────────────────────────────────────────────
// The reads are our own server's answers, but a row that is not the shape the surfaces need must
// not take the dashboard down, and nothing a realtime or service-worker signal carries is trusted.

const isIsoTime = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));
const isPositiveInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1;
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

function pickPerson(raw: unknown): EamPerson {
    const p = (raw && typeof raw === 'object' ? raw : {}) as { id?: unknown; name?: unknown };
    const name = typeof p.name === 'string' && p.name.trim() !== '' ? p.name : FORMER_MEMBER;
    return { id: isPositiveInt(p.id) ? p.id : null, name };
}

function pickLine(raw: unknown): EamLine | null {
    if (!raw || typeof raw !== 'object') return null;
    const l = raw as Record<string, unknown>;
    if (!isEamId(l.id) || !isEamLineKind(l.kind) || !isPositiveInt(l.rev)) return null;
    if (typeof l.body !== 'string' || l.body.trim() === '' || !isIsoTime(l.at)) return null;
    return {
        id: l.id.toLowerCase(),
        kind: l.kind,
        rev: l.rev,
        body: l.body,
        templateKey: isEamTemplateKey(l.templateKey) ? l.templateKey : null,
        sender: pickPerson(l.sender),
        at: l.at,
    };
}

/** One `LiveEam` as the surfaces need it, or null. Lines that are not well formed are dropped. */
export function pickLiveEam(raw: unknown): LiveEam | null {
    if (!raw || typeof raw !== 'object') return null;
    const e = raw as Record<string, unknown>;
    if (!isEamId(e.id) || !isPositiveInt(e.rev) || !isIsoTime(e.sentAt) || !isIsoTime(e.updatedAt)) return null;
    if (typeof e.live !== 'boolean' || !Array.isArray(e.lines)) return null;
    const lines = e.lines.map(pickLine).filter((l): l is EamLine => l !== null);
    if (lines.length === 0) return null;
    const you = (e.you && typeof e.you === 'object' ? e.you : null) as { ackedRev?: unknown; sender?: unknown } | null;
    if (!you || typeof you.sender !== 'boolean') return null;
    const ackedRev = you.ackedRev === null ? null : isPositiveInt(you.ackedRev) ? you.ackedRev : undefined;
    if (ackedRev === undefined) return null;
    let stoodDown: LiveEam['stoodDown'] = null;
    if (e.stoodDown !== null) {
        const s = (e.stoodDown && typeof e.stoodDown === 'object' ? e.stoodDown : null) as { at?: unknown; by?: unknown; rev?: unknown } | null;
        if (!s || !isIsoTime(s.at) || !isPositiveInt(s.rev)) return null;
        stoodDown = { at: s.at, by: pickPerson(s.by), rev: s.rev };
    }
    let acks: LiveEam['acks'] = null;
    if (e.acks !== null && e.acks !== undefined) {
        const a = (typeof e.acks === 'object' ? e.acks : null) as { count?: unknown; of?: unknown } | null;
        if (a && isCount(a.count) && isCount(a.of)) acks = { count: a.count, of: a.of };
    }
    return {
        id: e.id.toLowerCase(),
        rev: e.rev,
        sentAt: e.sentAt,
        updatedAt: e.updatedAt,
        live: e.live,
        lines,
        stoodDown,
        you: { ackedRev, sender: you.sender },
        acks,
        // The composer's merge line only (a send merges only into its own reach); nothing draws it.
        ...(e.reach === 'wing' ? { reach: 'wing' as const } : {}),
        // A joint operation's thread read as its allied guest (never a target in this member's own composer).
        ...(e.guest === true ? { guest: true as const } : {}),
    };
}

/** The `eam_live` list answer (`{ liveEams }`), or null when it is not one (a failure, never "nothing live"). */
export function pickLiveEams(raw: unknown): LiveEam[] | null {
    if (!raw || typeof raw !== 'object') return null;
    const list = (raw as { liveEams?: unknown }).liveEams;
    if (!Array.isArray(list)) return null;
    return list.map(pickLiveEam).filter((e): e is LiveEam => e !== null);
}

/** The service worker's message (api/sw.ts): `{ type: 'myrsi:eam', eamId }`, nothing else accepted. */
export function isEamSwMessage(data: unknown): data is { type: typeof EAM_SW_MESSAGE; eamId: string } {
    return !!data && typeof data === 'object'
        && (data as { type?: unknown }).type === EAM_SW_MESSAGE
        && isEamId((data as { eamId?: unknown }).eamId);
}

// ── What the surfaces read from a thread ─────────────────────────────────────────────────────────

/** The thread's first send (its identity: "the 20:14 message"); the oldest line we hold if it was cut. */
export function eamHeadLineOf(eam: LiveEam): EamLine {
    const head = eam.lines.find((l) => l.kind === 'send');
    return head ?? eam.lines[eam.lines.length - 1] ?? eam.lines[0];
}

/** The words the screen shows: the newest line that is not the stand-down (an update supersedes the send). */
export function eamLeadLineOf(eam: LiveEam): EamLine {
    return eam.lines.find((l) => l.kind !== 'stand_down') ?? eam.lines[0];
}

/** "Updated {HH:MM}": when the words shown came from a later line than the first send (never on a stood-down thread). */
export function eamUpdatedAtOf(eam: LiveEam): string | null {
    if (eam.stoodDown) return null;
    const lead = eamLeadLineOf(eam);
    return lead.kind === 'update' ? lead.at : null;
}

/** The "Updated" line a surface draws: when, and who wrote it when that is not the first send's sender. */
export interface EamUpdateNote { at: string; by: EamPerson | null }

/**
 * The "Updated" line, when the words on screen came from a later line than the first send. Any
 * holder may add to a thread inside its ten minutes, and every line is attributed to its own
 * sender ("always attributed, never anonymous"), so a line written by someone other than the first
 * sender NAMES them: the screen never shows a second holder's words under the first sender's name.
 * On a stood-down thread the line is drawn only when it has a writer to name (the stand-down's own
 * line says the rest, as before).
 */
export function eamUpdateOf(eam: LiveEam): EamUpdateNote | null {
    const lead = eamLeadLineOf(eam);
    if (lead.kind !== 'update') return null;
    const by = lead.sender.id === eamHeadLineOf(eam).sender.id ? null : lead.sender;
    if (eam.stoodDown && by === null) return null;
    return { at: lead.at, by };
}

/** "Updated {HH:MM}", or "Updated by {Name} at {HH:MM}" for a line the first sender did not write. */
export function eamUpdatedWords(note: EamUpdateNote, timezone?: string | null): string {
    const at = eamClock(note.at, timezone);
    return note.by ? `Updated by ${note.by.name} at ${at}` : `Updated ${at}`;
}

/**
 * Anything the stand-down said beyond the template's own "Stand down." (which the "Stood down by"
 * line already says). Null when it said nothing more, or the line is not in hand.
 */
export function eamStandDownWordsOf(eam: LiveEam): string | null {
    if (!eam.stoodDown) return null;
    const line = eam.lines.find((l) => l.kind === 'stand_down');
    if (!line) return null;
    const bare = applyTemplate('stand_down').trim();
    const said = line.body.trim();
    if (said === bare) return null;
    return said.startsWith(`${bare} `) ? said.slice(bare.length).trim() : said;
}

/**
 * The ring a thread asks for, keyed by the line that rang: the send (revision 1) or the stand-down.
 * A merge does not change it, so a merge never rings again.
 */
export function eamRingKeyOf(eam: LiveEam): string {
    return `${eam.id}:${eam.stoodDown ? eam.stoodDown.rev : 1}`;
}

/**
 * Should the takeover for this thread ring? A new message the member has not acknowledged (never
 * their own), or a stand-down of a message they HAD acknowledged at an earlier revision (someone
 * still looking at the original sees it switch, and the tone stops). Never for a message first
 * seen more than ten minutes after it rang.
 */
export function eamShouldRing(eam: LiveEam, firstSeenMs: number): boolean {
    const rangAt = Date.parse(eam.stoodDown ? eam.stoodDown.at : eam.sentAt);
    if (!Number.isFinite(rangAt) || firstSeenMs - rangAt > EAM_TONE_FRESH_MS) return false;
    if (eam.stoodDown) {
        const acked = eam.you.ackedRev;
        return acked !== null && acked < eam.stoodDown.rev;
    }
    return eam.you.ackedRev === null && !eam.you.sender;
}

/**
 * A time as the EAM surfaces say it; 24-hour, the viewer's timezone (`20:14`, or `20:14:02` with
 * seconds). '·' for nothing. It lives in lib/eam.ts, shared with the server's stand-down push and
 * OPERATE › Broadcasts.
 */
export { eamClock };

/** The headline and the rest of a line's words (lib/eam.ts eamBodyParts). */
export const eamWordsOf = (line: EamLine): { headline: string; rest: string } => eamBodyParts(line.body);

// ── The engine ───────────────────────────────────────────────────────────────────────────────────

/**
 * The tone as the screen says it:
 *   off       nothing is sounding for the current takeover (the org chose none, it is stale, or it played once);
 *   starting  asked to ring, the browser has not started (never said as "playing");
 *   playing   "Alert tone playing" — here, or in another of this member's tabs;
 *   blocked   "Your browser blocked the tone";
 *   failed    "The tone couldn't play." — no way to make a sound in this browser.
 */
export type EamToneState = 'off' | 'starting' | 'playing' | 'blocked' | 'failed';
const TONE_STATES: readonly EamToneState[] = ['off', 'starting', 'playing', 'blocked', 'failed'];

/** The takeover's words for the tone; null says nothing (nothing sounding, or not started yet). */
export const EAM_TONE_WORDS: Readonly<Record<EamToneState, string | null>> = {
    off: null,
    starting: null,
    playing: 'Alert tone playing',
    blocked: 'Your browser blocked the tone',
    failed: 'The tone couldn’t play.',
};

export type EamAckState = 'sending' | 'failed';

/** What a lookup by id found: live (in the viewer's live list), a record (not live, within 90 days), gone, or the read failed. */
export type EamLookup =
    | { kind: 'live'; eam: LiveEam }
    | { kind: 'record'; eam: LiveEam }
    | { kind: 'gone' }
    | { kind: 'failed' };

export interface EamSnapshot {
    /** A signed-in member who is not a Client: everything below is about them. False ⇒ all empty. */
    active: boolean;
    /** The live threads the viewer holds a row on, newest first, with this tab's acknowledgements applied. */
    live: readonly LiveEam[];
    /** The thread the takeover shows (the newest one that asks for it), or null. */
    takeover: LiveEam | null;
    /** The last read failed (the boot read or a re-read): said on screen; the engine tries again. */
    unavailable: boolean;
    toneState: EamToneState;
    /** Acknowledgements this tab is still sending, or that did not land (said on the band). */
    ackState: Readonly<Record<string, EamAckState>>;
    /** The message card's thread (a message opened from a link that is not a takeover). */
    card: LiveEam | null;
    /** The clock every surface decision in this snapshot was taken at. */
    now: number;
}

export interface EamEngineDeps {
    /** `eam_live` — `{ liveEams }`. Throws on a failed read. */
    readList: () => Promise<unknown>;
    /** `eam_live?id=` — `{ eam }`, or null for the server's one 404. Throws on any other failed read. */
    readOne: (id: string) => Promise<unknown>;
    /** An RPC; resolves with the action's `data`, rejects with the server's error (`status` on it). */
    rpc: (action: string, payload: Record<string, unknown>) => Promise<unknown>;
    startTone: (opts: { source: EamToneSource }) => EamToneHandle;
    now: () => number;
}

/** The production wiring: the self-scoped subset through apiService, the RPC dispatcher, the real tone. */
export function defaultEamEngineDeps(): EamEngineDeps {
    return {
        readList: () => apiService.getStateSubset(EAM_SUBSETS.live),
        // The typed read: the server's one 404 is null, every other failure throws (never guessed).
        readOne: (id: string) => apiService.getEamMessage(id),
        rpc: async (action, payload) => {
            const res: unknown = await apiService.rpc(action, payload);
            return res && typeof res === 'object' ? (res as { data?: unknown }).data : undefined;
        },
        startTone: startEamTone,
        now: () => Date.now(),
    };
}

interface PendingAck { rev: number; status: EamAckState; attempt: number; timer: ReturnType<typeof setTimeout> | null }

type TabMessage =
    | { t: 'ack'; eamId: string; rev: number }
    | { t: 'tone'; key: string; state: EamToneState; ended: boolean }
    | { t: 'tone?'; key: string }
    | { t: 'voice'; key: string };

const RING_KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[1-9][0-9]{0,8}$/;

function pickTabMessage(raw: unknown): TabMessage | null {
    if (!raw || typeof raw !== 'object') return null;
    const m = raw as Record<string, unknown>;
    switch (m.t) {
        case 'ack':
            return isEamId(m.eamId) && isPositiveInt(m.rev) ? { t: 'ack', eamId: m.eamId.toLowerCase(), rev: m.rev } : null;
        case 'tone?':
            return typeof m.key === 'string' && RING_KEY_RE.test(m.key) ? { t: 'tone?', key: m.key } : null;
        case 'voice':
            return typeof m.key === 'string' && RING_KEY_RE.test(m.key) ? { t: 'voice', key: m.key } : null;
        case 'tone':
            return typeof m.key === 'string' && RING_KEY_RE.test(m.key)
                && typeof m.state === 'string' && (TONE_STATES as readonly string[]).includes(m.state)
                && typeof m.ended === 'boolean'
                ? { t: 'tone', key: m.key, state: m.state as EamToneState, ended: m.ended }
                : null;
        default:
            return null;
    }
}

const statusOf = (e: unknown): number | null => {
    const s = e && typeof e === 'object' ? (e as { status?: unknown }).status : undefined;
    return typeof s === 'number' ? s : null;
};

const newestFirst = (a: LiveEam, b: LiveEam) => Date.parse(b.sentAt) - Date.parse(a.sentAt) || (a.id < b.id ? 1 : -1);

/** The next instant any of these threads leaves its live window (strictly after `now`), or null. */
function nextBoundary(list: readonly LiveEam[], now: number): number | null {
    let next: number | null = null;
    for (const e of list) {
        const ends = e.stoodDown
            ? Date.parse(e.stoodDown.at) + EAM_STOOD_DOWN_SHOW_MS
            : Date.parse(e.updatedAt) + EAM_LIVE_MS;
        if (Number.isFinite(ends) && ends > now && (next === null || ends < next)) next = ends;
    }
    return next;
}

const EMPTY_SNAPSHOT: EamSnapshot = {
    active: false, live: [], takeover: null, unavailable: false, toneState: 'off', ackState: {}, card: null, now: 0,
};

/**
 * Everything above, without React: the provider renders its snapshot through
 * useSyncExternalStore, and the tests drive it directly. All methods are bound (stable identities).
 */
export class EamEngine {
    private readonly deps: EamEngineDeps;
    private readonly listeners = new Set<() => void>();
    private snapshot: EamSnapshot = EMPTY_SNAPSHOT;

    private userId: number | null = null;
    private lastUserId: number | null = null;
    /** Orders seeds against detaches: a seed newer than the last detach belongs to whoever attaches next. */
    private epoch = 0;
    private seedEpoch = 0;
    private detachEpoch = 0;
    private detachFns: Array<() => void> = [];
    private channel: BroadcastChannel | null = null;

    // What the server said.
    private serverList: LiveEam[] = [];
    private seededUnavailable = false;
    private unavailable = false;
    private lastAttemptAt = 0;
    private readInflight: Promise<boolean> | null = null;
    private readQueued = false;
    private retryTimer: ReturnType<typeof setTimeout> | null = null;
    private retryStep = 0;
    private clockTimer: ReturnType<typeof setTimeout> | null = null;

    // This tab's overlays on it.
    private readonly pending = new Map<string, PendingAck>();
    private readonly peerAcks = new Map<string, number>();
    private card: LiveEam | null = null;

    // Receipts, once per EAM per tab.
    private readonly deliveredSent = new Set<string>();
    private readonly deliveredInflight = new Set<string>();
    private readonly seenSent = new Set<string>();
    private readonly seenInflight = new Set<string>();
    private shownTakeover: string | null = null;

    // The tone.
    private toneSource: EamToneSource = { kind: 'none' };
    private ringKey: string | null = null;
    private readonly firstSeen = new Map<string, number>();
    /** Rings that played once (here or in another tab): never again. */
    private readonly endedRings = new Set<string>();
    private tone: { key: string; handle: EamToneHandle; unsub: () => void; done: () => void } | null = null;
    private toneState: EamToneState = 'off';
    /** The ring this tab asked the lock for; cleared when it moves on, so a late grant plays nothing. */
    private lockFor: string | null = null;
    /** This tab's dock has a net up, so a ring here is said on the net (useEamNetVoice), not rung by the takeover. */
    private onNet = false;
    /** Rings a dock in this browser said on a net (here or another tab): the takeover never also rings them. */
    private readonly voicedRings = new Set<string>();

    private updating = false;
    private dirty = false;

    constructor(deps: EamEngineDeps) {
        this.deps = deps;
    }

    // ── React glue ──
    subscribe = (cb: () => void): (() => void) => {
        this.listeners.add(cb);
        return () => { this.listeners.delete(cb); };
    };

    getSnapshot = (): EamSnapshot => this.snapshot;

    /** What the org chose to sound (lib/eamTone.ts eamToneSource over its branding); `none` rings nothing. */
    setToneSource = (source: EamToneSource): void => {
        this.toneSource = source;
    };

    /**
     * The boot bundle's slice (registerSliceSetter). Set when the key is PRESENT, never cleared when
     * absent (a `main` refresh never carries it). Stored even before the member is known; it is
     * only acted on once a non-Client member attaches.
     */
    seed = (data: unknown): void => {
        if (!data || typeof data !== 'object') return;
        const d = data as { liveEams?: unknown; liveEamsUnavailable?: unknown };
        const list = Array.isArray(d.liveEams) ? pickLiveEams({ liveEams: d.liveEams }) : null;
        if (list === null && d.liveEamsUnavailable !== true) return;
        this.epoch += 1;
        this.seedEpoch = this.epoch;
        if (list !== null) {
            this.serverList = list;
            this.unavailable = false;
            this.seededUnavailable = false;
            this.lastAttemptAt = this.deps.now();
        }
        if (d.liveEamsUnavailable === true) {
            this.seededUnavailable = true;
            this.unavailable = true;
        }
        if (this.userId !== null) {
            if (this.seededUnavailable) void this.read();
            this.afterRead();
        }
    };

    /**
     * Start listening for this member. Returns the detach. Re-attaching the same member keeps what
     * the boot bundle seeded (StrictMode's mount → cleanup → mount); another member starts clean.
     */
    attach = (userId: number): (() => void) => {
        if (this.userId !== null) this.detach();
        if (this.lastUserId !== null && this.lastUserId !== userId) {
            // Another member: start clean, keeping only a boot seed that arrived after the last one left.
            const seed = this.seedEpoch > this.detachEpoch
                ? { list: this.serverList, unavailable: this.seededUnavailable }
                : null;
            this.reset();
            if (seed) {
                this.serverList = seed.list;
                this.seededUnavailable = seed.unavailable;
                this.unavailable = seed.unavailable;
            }
        }
        this.userId = userId;
        this.lastUserId = userId;

        const on = <K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void) => {
            window.addEventListener(type, fn);
            this.detachFns.push(() => window.removeEventListener(type, fn));
        };
        const onRelay = () => { void this.read(); };
        window.addEventListener(EAM_RELAY_EVENT, onRelay);
        window.addEventListener(REALTIME_RECONNECTED_EVENT, onRelay);
        this.detachFns.push(() => {
            window.removeEventListener(EAM_RELAY_EVENT, onRelay);
            window.removeEventListener(REALTIME_RECONNECTED_EVENT, onRelay);
        });
        on('focus', () => { this.onReturn(); });
        const onVisibility = () => { if (document.visibilityState === 'visible') this.onReturn(); };
        document.addEventListener('visibilitychange', onVisibility);
        this.detachFns.push(() => document.removeEventListener('visibilitychange', onVisibility));

        const sw = typeof navigator !== 'undefined'
            ? (navigator as Navigator & { serviceWorker?: ServiceWorkerContainer }).serviceWorker
            : undefined;
        if (sw && typeof sw.addEventListener === 'function') {
            const onSw = (e: MessageEvent) => { if (isEamSwMessage(e.data)) void this.read(); };
            sw.addEventListener('message', onSw);
            this.detachFns.push(() => sw.removeEventListener('message', onSw));
        }

        if (typeof BroadcastChannel === 'function') {
            try {
                const ch = new BroadcastChannel(`${EAM_TAB_CHANNEL_PREFIX}${userId}`);
                ch.onmessage = (e: MessageEvent) => { this.onTabMessage(e.data); };
                this.channel = ch;
            } catch {
                this.channel = null;
            }
        }

        if (this.seededUnavailable || this.unavailable) void this.read();
        this.afterRead();
        return () => { if (this.userId === userId) this.detach(); };
    };

    /** Stop everything this tab is doing for the member (listeners, timers, tone, channel). */
    detach = (): void => {
        for (const fn of this.detachFns.splice(0)) {
            try { fn(); } catch { /* a listener that is already gone */ }
        }
        this.channel?.close();
        this.channel = null;
        this.stopToneLocal();
        this.ringKey = null;
        this.toneState = 'off';
        if (this.retryTimer !== null) clearTimeout(this.retryTimer);
        if (this.clockTimer !== null) clearTimeout(this.clockTimer);
        this.retryTimer = null;
        this.clockTimer = null;
        for (const p of this.pending.values()) {
            if (p.timer !== null) clearTimeout(p.timer);
            p.timer = null;
            // A send cut off by the detach goes again on the next read after re-attaching.
            if (p.status === 'sending') p.status = 'failed';
        }
        this.userId = null;
        this.epoch += 1;
        this.detachEpoch = this.epoch;
        this.update();
    };

    /** The provider unmounted. */
    dispose = (): void => {
        this.detach();
        this.listeners.clear();
    };

    private reset(): void {
        this.serverList = [];
        this.seededUnavailable = false;
        this.unavailable = false;
        this.pending.clear();
        this.peerAcks.clear();
        this.card = null;
        this.deliveredSent.clear();
        this.seenSent.clear();
        this.firstSeen.clear();
        this.endedRings.clear();
        this.voicedRings.clear();
        this.retryStep = 0;
        this.lastAttemptAt = 0;
    }

    // ── Reading ──

    /** Re-read the live threads now (coalesced: one in flight, one queued behind it). */
    refresh = async (): Promise<void> => {
        await this.read();
    };

    private read(): Promise<boolean> {
        if (this.userId === null) return Promise.resolve(false);
        if (this.readInflight) {
            this.readQueued = true;
            return this.readInflight;
        }
        const run = async (): Promise<boolean> => {
            let ok: boolean;
            do {
                this.readQueued = false;
                ok = await this.readOnce();
            } while (this.readQueued && this.userId !== null);
            return ok;
        };
        const p = run().finally(() => { this.readInflight = null; });
        this.readInflight = p;
        return p;
    }

    private async readOnce(): Promise<boolean> {
        const uid = this.userId;
        this.lastAttemptAt = this.deps.now();
        let raw: unknown;
        try {
            raw = await this.deps.readList();
        } catch {
            raw = undefined;
        }
        if (uid === null || uid !== this.userId) return false;
        const list = pickLiveEams(raw);
        if (list === null) {
            this.markUnavailable();
            return false;
        }
        this.serverList = list;
        this.unavailable = false;
        this.seededUnavailable = false;
        this.retryStep = 0;
        if (this.retryTimer !== null) clearTimeout(this.retryTimer);
        this.retryTimer = null;
        // An acknowledgement the server now holds needs no overlay; one that failed goes again.
        for (const [id, p] of [...this.pending]) {
            const row = list.find((e) => e.id === id);
            if (row && row.you.ackedRev !== null && row.you.ackedRev >= p.rev) {
                if (p.timer !== null) clearTimeout(p.timer);
                this.pending.delete(id);
            } else if (p.status === 'failed') {
                p.status = 'sending';
                p.attempt = 0;
                void this.sendAck(id);
            }
        }
        for (const [id, rev] of [...this.peerAcks]) {
            const row = list.find((e) => e.id === id);
            if (!row || (row.you.ackedRev !== null && row.you.ackedRev >= rev)) this.peerAcks.delete(id);
        }
        this.afterRead();
        return true;
    }

    private markUnavailable(): void {
        this.unavailable = true;
        if (this.retryTimer !== null) clearTimeout(this.retryTimer);
        const delays = EAM_READ_RETRY_DELAYS_MS;
        const wait = delays[Math.min(this.retryStep, delays.length - 1)];
        this.retryStep += 1;
        this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            void this.read();
        }, wait);
        this.update();
    }

    private onReturn(): void {
        if (this.userId === null) return;
        if (this.deps.now() - this.lastAttemptAt >= EAM_REFOCUS_READ_MS) void this.read();
        this.trySeen();
    }

    /** After the list changed: say "delivered" for what arrived, and redraw. */
    private afterRead(): void {
        this.sendDelivered();
        this.update();
    }

    /**
     * Find one thread for a link (useOpenEam). A fresh read of the live list first; a thread in it is
     * `live`. Otherwise, when asked, the by-id read (90 days): `record`, or `gone` ONLY for the
     * server's one 404 (missing, foreign, not yours, pruned — the typed read answers it as null). A
     * read that failed, an answer that is not the message asked for, a list that did not answer, or
     * nobody attached to read for: `failed`, never "no longer available".
     */
    lookup = async (id: string, opts: { record: boolean }): Promise<EamLookup> => {
        if (!isEamId(id)) return { kind: 'gone' };
        if (this.userId === null) return { kind: 'failed' };
        const want = id.toLowerCase();
        const ok = await this.read();
        if (!ok) return { kind: 'failed' };
        const row = this.serverList.find((e) => e.id === want);
        if (row) return { kind: 'live', eam: this.withLocalAcks(row) };
        if (!opts.record) return { kind: 'gone' };
        let raw: unknown;
        try {
            raw = await this.deps.readOne(want);
        } catch {
            return { kind: 'failed' };
        }
        if (raw === null) return { kind: 'gone' };
        const eam = pickLiveEam(raw && typeof raw === 'object' ? (raw as { eam?: unknown }).eam : undefined);
        return eam && eam.id === want ? { kind: 'record', eam } : { kind: 'failed' };
    };

    // ── Receipts ──

    private sendDelivered(): void {
        if (this.userId === null) return;
        for (const e of this.serverList) {
            if (e.you.sender || this.deliveredSent.has(e.id) || this.deliveredInflight.has(e.id)) continue;
            this.deliveredInflight.add(e.id);
            this.deps.rpc(EAM_ACTIONS.receipt, { eamId: e.id, state: 'delivered' }).then(
                () => { this.deliveredSent.add(e.id); },
                () => { /* tried again after the next read */ },
            ).finally(() => { this.deliveredInflight.delete(e.id); });
        }
    }

    /**
     * The takeover component says which thread it is drawing (null when closed). The tone waits
     * for this: a takeover nobody can see (the setup wizard, the handle change or the maintenance
     * screen is up instead) never rings, and "first seen" is measured from here.
     */
    noteTakeover = (eamId: string | null): void => {
        if (this.shownTakeover === eamId) return;
        this.shownTakeover = eamId;
        this.update();
    };

    private trySeen(): void {
        const id = this.shownTakeover;
        if (id === null || this.userId === null || this.seenSent.has(id) || this.seenInflight.has(id)) return;
        if (this.snapshot.takeover?.id !== id) return;
        if (typeof document === 'undefined' || document.visibilityState !== 'visible' || !document.hasFocus()) return;
        this.seenInflight.add(id);
        this.deps.rpc(EAM_ACTIONS.receipt, { eamId: id, state: 'seen' }).then(
            () => { this.seenSent.add(id); },
            () => { /* the next focus tries again */ },
        ).finally(() => { this.seenInflight.delete(id); });
    }

    // ── Acknowledging ──

    /** Acknowledge a thread at a revision. Optimistic; sent, retried, and a failure is said. */
    ack = async (eamId: string, rev: number): Promise<void> => {
        if (!isEamId(eamId) || !isPositiveInt(rev) || this.userId === null) return;
        const id = eamId.toLowerCase();
        const prev = this.pending.get(id);
        if (prev?.timer) clearTimeout(prev.timer);
        this.pending.set(id, { rev: Math.max(rev, prev?.rev ?? 0), status: 'sending', attempt: 0, timer: null });
        this.post({ t: 'ack', eamId: id, rev });
        this.update();
        await this.sendAck(id);
    };

    /** "Try again" on the band. */
    retryAck = (eamId: string): void => {
        const p = this.pending.get(eamId);
        if (!p || p.status !== 'failed') return;
        p.status = 'sending';
        p.attempt = 0;
        this.update();
        void this.sendAck(eamId);
    };

    private async sendAck(id: string): Promise<void> {
        const p = this.pending.get(id);
        if (!p || this.userId === null) return;
        const rev = p.rev;
        try {
            const data = await this.deps.rpc(EAM_ACTIONS.ack, { eamId: id, rev });
            const cur = this.pending.get(id);
            if (cur && cur.rev <= rev) {
                if (cur.timer !== null) clearTimeout(cur.timer);
                this.pending.delete(id);
            }
            this.applyAckResult(id, rev, data);
            this.update();
        } catch (e) {
            const status = statusOf(e);
            const cur = this.pending.get(id);
            if (!cur) return;
            if (status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429) {
                // Refused: the thread is gone, or not this member's (the one 404). The overlay goes,
                // and the list is read again so the screen says what the server says.
                if (cur.timer !== null) clearTimeout(cur.timer);
                this.pending.delete(id);
                this.update();
                void this.read();
                return;
            }
            cur.attempt += 1;
            const wait = EAM_ACK_RETRY_DELAYS_MS[cur.attempt - 1];
            if (wait !== undefined) {
                cur.status = 'sending';
                cur.timer = setTimeout(() => { cur.timer = null; void this.sendAck(id); }, wait);
            } else {
                cur.status = 'failed';
            }
            this.update();
        }
    }

    private applyAckResult(id: string, rev: number, data: unknown): void {
        const r = (data && typeof data === 'object' ? data : {}) as { ackedRev?: unknown; acks?: unknown };
        const ackedRev = isPositiveInt(r.ackedRev) ? r.ackedRev : rev;
        const a = (r.acks && typeof r.acks === 'object' ? r.acks : null) as { count?: unknown; of?: unknown } | null;
        const acks = a && isCount(a.count) && isCount(a.of) ? { count: a.count, of: a.of } : undefined;
        this.serverList = this.serverList.map((e) => (e.id !== id ? e : {
            ...e,
            you: { ...e.you, ackedRev: Math.max(e.you.ackedRev ?? 0, ackedRev) },
            acks: acks ?? e.acks,
        }));
    }

    private withLocalAcks(e: LiveEam): LiveEam {
        const local = Math.max(this.pending.get(e.id)?.rev ?? 0, this.peerAcks.get(e.id) ?? 0);
        if (local === 0 || (e.you.ackedRev !== null && e.you.ackedRev >= local)) return e;
        return { ...e, you: { ...e.you, ackedRev: local } };
    }

    // ── The message card ──

    openCard = (eam: LiveEam): void => {
        this.card = eam;
        this.update();
    };

    closeCard = (): void => {
        this.card = null;
        this.update();
    };

    // ── The tone ──

    private syncRing(takeover: LiveEam | null, now: number): void {
        // Only a takeover the screen is DRAWING rings (EamTakeover reports it through noteTakeover):
        // a tone with nothing on screen to acknowledge it is never played.
        const drawn = takeover !== null && this.shownTakeover === takeover.id ? takeover : null;
        const key = drawn ? eamRingKeyOf(drawn) : null;
        if (key !== null && !this.firstSeen.has(key)) this.firstSeen.set(key, now);
        if (key === this.ringKey) return;
        // The thread (or the line that rang) changed: whatever rang for the old one stops.
        this.stopToneLocal();
        this.ringKey = key;
        if (key === null || drawn === null) { this.toneState = 'off'; return; }
        // The org chose no tone (the default), it already played once, or it is stale: nothing sounds. On a net the dock
        // says it instead, so the takeover here does not also ring, nor anywhere once a dock in this browser said it.
        if (this.toneSource.kind === 'none' || this.endedRings.has(key) || this.onNet || this.voicedRings.has(key)
            || !eamShouldRing(drawn, this.firstSeen.get(key) ?? now)) {
            this.toneState = 'off';
            return;
        }
        this.toneState = 'starting';
        this.requestRing(key);
    }

    private requestRing(key: string): void {
        const locks = typeof navigator !== 'undefined'
            ? (navigator as Navigator & { locks?: LockManager }).locks
            : undefined;
        if (!locks || typeof locks.request !== 'function' || this.userId === null) {
            // No Web Locks: this tab rings (every tab of the member does; accepted).
            void this.ring(key);
            return;
        }
        this.lockFor = key;
        // Whoever holds the tone says what it is doing, so this tab can say it too.
        this.post({ t: 'tone?', key });
        // One lock per ring, taken only if free: the tab that gets it plays the ring once; a tab that does not never
        // waits for it (a queued tab would play it a second time once the first let go).
        locks.request(`${EAM_TONE_LOCK_PREFIX}${this.userId}:${key}`, { ifAvailable: true }, (lock) => {
            if (this.lockFor !== key || this.ringKey !== key || this.endedRings.has(key)) return undefined;
            this.lockFor = null;
            if (lock === null) {
                // Another tab has it: it says what the tone is doing ('tone' below); until then, nothing to say.
                if (this.toneState === 'starting') {
                    this.toneState = 'off';
                    this.update();
                }
                return undefined;
            }
            return this.ring(key);
        }).catch(() => undefined);
    }

    /** Ring once for `key`; resolves when the tone stops (which releases the lock, when held). */
    private ring(key: string): Promise<void> {
        return new Promise<void>((resolve) => {
            if (this.ringKey !== key) { resolve(); return; }
            const handle = this.deps.startTone({ source: this.toneSource });
            let settled = false;
            const done = () => { if (!settled) { settled = true; resolve(); } };
            const onState = (s: EamTonePlayState) => {
                if (this.tone?.handle !== handle) return;
                const final = s === 'blocked' || s === 'failed' || s === 'ended' || s === 'stopped';
                // Played once (or the browser said no, or it could not play): this ring is over in every tab.
                if (s !== 'stopped' && final) this.endedRings.add(key);
                const mapped: EamToneState =
                    s === 'starting' ? 'starting'
                        : s === 'playing' ? 'playing'
                            : s === 'blocked' ? 'blocked'
                                : s === 'failed' ? 'failed'
                                    : 'off';
                this.toneState = mapped;
                this.post({ t: 'tone', key, state: mapped, ended: s !== 'stopped' && final });
                if (final) {
                    const t = this.tone;
                    this.tone = null;
                    if (t) t.unsub();
                    done();
                }
                this.update();
            };
            const unsub = handle.onChange(onState);
            this.tone = { key, handle, unsub, done };
            onState(handle.state());
        });
    }

    /** Stop the tone this tab is making (if any) and give up a lock request still on its way for it. */
    private stopToneLocal(): void {
        this.lockFor = null;
        const t = this.tone;
        this.tone = null;
        if (t) {
            t.unsub();
            t.handle.stop();
            t.done();
        }
    }

    // ── On a net ──

    /** This tab's dock has a net up (true) or not: while it has, a new ring here is said on the net, not rung. */
    setOnNet = (on: boolean): void => {
        if (this.onNet === on) return;
        this.onNet = on;
        this.update();
    };

    /**
     * The dock is about to say this ring on its net. False when a dock in this browser already said it (or nobody is
     * attached); true otherwise, and then the takeover's tone for it stops here and in every other tab of this member.
     */
    claimVoice = (key: string): boolean => {
        if (this.userId === null || !RING_KEY_RE.test(key) || this.voicedRings.has(key)) return false;
        this.voicedRings.add(key);
        this.post({ t: 'voice', key });
        this.silence(key);
        return true;
    };

    private silence(key: string): void {
        if (this.tone?.key !== key && this.ringKey !== key) return;
        this.stopToneLocal();
        this.toneState = 'off';
        this.update();
    }

    // ── Tabs ──

    private post(msg: TabMessage): void {
        try { this.channel?.postMessage(msg); } catch { /* a closed channel */ }
    }

    private onTabMessage(raw: unknown): void {
        const m = pickTabMessage(raw);
        if (!m || this.userId === null) return;
        switch (m.t) {
            case 'ack': {
                this.peerAcks.set(m.eamId, Math.max(m.rev, this.peerAcks.get(m.eamId) ?? 0));
                this.update();
                return;
            }
            case 'tone?': {
                if (this.tone?.key === m.key) {
                    this.post({ t: 'tone', key: m.key, state: this.toneState, ended: false });
                }
                return;
            }
            case 'tone': {
                if (this.tone?.key === m.key) return;
                // A ring another tab played through is over here too, even before this tab draws it.
                if (m.ended) this.endedRings.add(m.key);
                if (this.ringKey !== m.key) return;
                // Another tab holds the tone: say what it says.
                this.toneState = m.state;
                this.update();
                return;
            }
            case 'voice': {
                // A dock in another tab is saying this ring on its net: the takeover here does not also ring it.
                this.voicedRings.add(m.key);
                this.silence(m.key);
                return;
            }
        }
    }

    // ── The snapshot ──

    private update(): void {
        if (this.updating) { this.dirty = true; return; }
        this.updating = true;
        try {
            do {
                this.dirty = false;
                this.rebuild();
            } while (this.dirty);
        } finally {
            this.updating = false;
        }
        for (const cb of [...this.listeners]) cb();
    }

    private rebuild(): void {
        const now = this.deps.now();
        const active = this.userId !== null;
        const effective = this.serverList.map((e) => this.withLocalAcks(e));
        const live = active
            ? effective.filter((e) => eamSurfaceFor(e, now) !== 'none').sort(newestFirst)
            : [];
        const takeover = live.find((e) => eamSurfaceFor(e, now) === 'takeover') ?? null;
        if (active) this.syncRing(takeover, now);
        const ackState: Record<string, EamAckState> = {};
        for (const [id, p] of this.pending) ackState[id] = p.status;
        this.snapshot = {
            active,
            live,
            takeover,
            unavailable: active && this.unavailable,
            toneState: active ? this.toneState : 'off',
            ackState,
            card: active ? this.card : null,
            now,
        };
        // Re-check at the next live-window boundary, so a message leaves the screen on time.
        if (this.clockTimer !== null) clearTimeout(this.clockTimer);
        this.clockTimer = null;
        const next = active ? nextBoundary(effective, now) : null;
        if (next !== null) {
            this.clockTimer = setTimeout(() => {
                this.clockTimer = null;
                this.update();
            }, Math.max(0, next - now) + 25);
        }
        if (active) this.trySeen();
    }
}

// ── React ──────────────────────────────────────────────────────────────────────────────────────────

export interface EamContextValue extends EamSnapshot {
    refresh: () => Promise<void>;
    ack: (eamId: string, rev: number) => Promise<void>;
    retryAck: (eamId: string) => void;
    noteTakeover: (eamId: string | null) => void;
    openCard: (eam: LiveEam) => void;
    closeCard: () => void;
    lookup: (id: string, opts: { record: boolean }) => Promise<EamLookup>;
    /** This tab's dock has a net up (useEamNetVoice). */
    setOnNet: (on: boolean) => void;
    /** The dock is about to say this ring on its net (false: a dock in this browser already did). */
    claimVoice: (key: string) => boolean;
}

const EamContext = createContext<EamContextValue | null>(null);

const INERT: EamContextValue = {
    ...EMPTY_SNAPSHOT,
    refresh: async () => undefined,
    ack: async () => undefined,
    retryAck: () => undefined,
    noteTakeover: () => undefined,
    openCard: () => undefined,
    closeCard: () => undefined,
    lookup: async () => ({ kind: 'failed' }),
    setOnNet: () => undefined,
    claimVoice: () => false,
};

/**
 * The provider. Mounted for every viewer in the tree (it registers the boot slice before the boot
 * read lands), it ATTACHES only for a signed-in member who is not on the system Client role: for
 * a Client there are no listeners, no reads, no receipts, no tone and no channel.
 */
export const EamProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { registerSliceSetter } = useDataCore();
    const { currentUser } = useAuth();
    const { orgMeta, brandingConfig } = useData();
    const [engine] = useState(() => new EamEngine(defaultEamEngineDeps()));

    useEffect(() => registerSliceSetter('liveEams', engine.seed), [registerSliceSetter, engine]);

    const userId = currentUser?.id ?? null;
    const isClient = isClientTier(currentUser, orgMeta);
    useEffect(() => {
        if (userId === null || isClient) return undefined;
        return engine.attach(userId);
    }, [engine, userId, isClient]);

    // What the org chose (Admin Console › Public face › Identity): nothing by default, the built-in cycle or its file.
    const eamTone = brandingConfig?.eamTone;
    const eamSoundUrl = brandingConfig?.eamSoundUrl;
    const toneSource = useMemo(() => eamToneSource({ eamTone, eamSoundUrl }), [eamTone, eamSoundUrl]);
    useEffect(() => { engine.setToneSource(toneSource); }, [engine, toneSource]);

    const snapshot = useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
    const value = useMemo<EamContextValue>(() => ({
        ...snapshot,
        refresh: engine.refresh,
        ack: engine.ack,
        retryAck: engine.retryAck,
        noteTakeover: engine.noteTakeover,
        openCard: engine.openCard,
        closeCard: engine.closeCard,
        lookup: engine.lookup,
        setOnNet: engine.setOnNet,
        claimVoice: engine.claimVoice,
    }), [snapshot, engine]);

    return <EamContext value={value}>{children}</EamContext>;
};

/**
 * The EAM as this member's browser holds it: `{ live, unavailable, refresh, ack, toneState }`
 * and the rest of the snapshot. Outside the provider (a Client's tree has none attached, a component
 * test) it is inert: nothing live, every action a no-op.
 */
export function useEam(): EamContextValue {
    return use(EamContext) ?? INERT;
}

/**
 * OPERATE › Broadcasts on one message: the navigation's `viewEam`, shape-checked. It writes no
 * address of its own. BroadcastsView reads `viewingEamId`, never `?eam=`, so the address bar
 * (components/layout/AddressableRecords.tsx) stays the ONE writer: a pick is one new history
 * entry, and a link being followed or a Back rewrites its own entry instead of adding one.
 */
export function useViewEam(): (eamId: string) => void {
    const { viewEam } = useNavActions();
    return useCallback((eamId: string) => {
        if (isEamId(eamId)) viewEam(eamId);
    }, [viewEam]);
}

/** Where a link to one EAM landed (useOpenEam). */
export type EamOpenOutcome = 'takeover' | 'broadcasts' | 'card' | 'gone' | 'failed' | 'refused';

export const EAM_GONE_WORDS = 'That message is no longer available.';
export const EAM_OPEN_FAILED_WORDS = 'That message could not be opened';
export const EAM_OPEN_FAILED_DETAIL = 'The server did not answer. Try the link again.';
export const EAM_REFUSED_WORDS = 'That page could not be opened';
export const EAM_REFUSED_DETAIL = 'It is outside what you can see.';

/**
 * Open one EAM from a link (`?eam=<id>`, lib/eam.ts eamAddress — every EAM bell row and push url):
 *   - a live message this member has not acknowledged → the takeover (it is already up);
 *   - a holder of `admin:broadcast:eam` who may open Broadcasts → that view on the message;
 *   - anyone else → the message card, live or not (90 days);
 *   - the server's one 404 → "That message is no longer available."; a read that failed says so.
 * A Client is refused before anything is read. `stillWanted` is asked after the read (a late
 * answer to a link the viewer has moved on from is dropped); `beforeNavigate` runs just before
 * the view changes (the address bar uses it to replace rather than push).
 */
export function useOpenEam(): (id: string, gate: ViewGateContext, opts?: { stillWanted?: () => boolean; beforeNavigate?: () => void }) => Promise<EamOpenOutcome> {
    const { lookup, openCard } = useEam();
    const viewEam = useViewEam();
    const { addToast } = useNotification();
    return useCallback(async (id, gate, opts) => {
        const say = (title: string, description?: string) => addToast(
            title,
            <i className="fa-solid fa-link-slash" aria-hidden="true"></i>,
            '',
            description ? { variant: 'warning', description } : { variant: 'warning' },
        );
        if (gate.isClient || !isEamId(id)) {
            say(EAM_REFUSED_WORDS, EAM_REFUSED_DETAIL);
            return 'refused';
        }
        const holder = gate.hasPermission(EAM_SEND_PERMISSION) && canOpenView('broadcasts', gate);
        const found = await lookup(id.toLowerCase(), { record: !holder });
        if (opts?.stillWanted && !opts.stillWanted()) return found.kind === 'failed' ? 'failed' : 'gone';
        if (found.kind === 'live' && eamSurfaceFor(found.eam, Date.now()) === 'takeover') return 'takeover';
        if (holder) {
            opts?.beforeNavigate?.();
            viewEam(id.toLowerCase());
            return 'broadcasts';
        }
        if (found.kind === 'live' || found.kind === 'record') {
            openCard(found.eam);
            return 'card';
        }
        if (found.kind === 'gone') {
            say(EAM_GONE_WORDS);
            return 'gone';
        }
        say(EAM_OPEN_FAILED_WORDS, EAM_OPEN_FAILED_DETAIL);
        return 'failed';
    }, [lookup, openCard, viewEam, addToast]);
}

// ── Heard on a net ──────────────────────────────────────────────────────────────

/** The dock's band: the thread said on this dock's net while it is still owed, and whether this browser could speak. */
export interface EamNetVoiceView { eam: LiveEam; noSpeech: boolean }

export interface EamNetVoiceOpts {
    /** This tab's dock has voice on and a net joined. */
    netUp: boolean;
    /** The org chose a tone (lib/eamTone.ts eamToneSource is not `none`): the 1.2 s built-in steps play first. */
    toneChosen: boolean;
    /** The dock's audio context, read when a ring starts. */
    audioCtx: () => BaseAudioContext | null;
    /** The member (the voice lock is theirs). */
    userId: number | null;
}

export interface EamNetVoiceState {
    /** Every net is lowered for the message (contexts/RadioContext.tsx joins it to the duck). */
    attention: boolean;
    band: EamNetVoiceView | null;
}

/**
 * Does the dock say this thread on its net? What rings (eamShouldRing), or a stand-down of a thread this dock read out
 * (`voicedIds`) that the member has not acknowledged at the stand-down's revision: whoever heard the order on the net,
 * even half of it with no acknowledgement yet, hears it stood down. The stand-down's writer acknowledged it as they
 * wrote it, so never them; never stale past ten minutes.
 */
export function eamNetShouldSay(eam: LiveEam, firstSeenMs: number, voicedIds: ReadonlySet<string>): boolean {
    if (eamShouldRing(eam, firstSeenMs)) return true;
    if (!eam.stoodDown || !voicedIds.has(eam.id)) return false;
    const rangAt = Date.parse(eam.stoodDown.at);
    if (!Number.isFinite(rangAt) || firstSeenMs - rangAt > EAM_TONE_FRESH_MS) return false;
    const acked = eam.you.ackedRev;
    return acked === null || acked < eam.stoodDown.rev;
}

/**
 * The emergency message said on this dock's net (lib/eamNetVoice.ts), called inside RadioProvider with useEam().
 * Only a thread the dock says (eamNetShouldSay: new and owed, a stand-down of one acknowledged or of one this dock read
 * out; never the member's own, never stale past ten minutes), only with a net up, once per ring key (a merge keeps its
 * key, so it is silent), one voice per browser by Web Lock, and a thread first seen with no net up is never said later.
 * One message at a time: the newest is said and every other one due in the same read is passed over for good (reading
 * 6); only a stand-down of the thread being said cuts it, and one of another thread waits until that voice ends. Being spoken to acknowledges nothing: Acknowledge (or acknowledging anywhere) stops the voice. A Client's provider
 * never attaches, so `active` is false and nothing plays.
 */
export function useEamNetVoice(eam: EamContextValue, opts: EamNetVoiceOpts): EamNetVoiceState {
    const { active, live, now, setOnNet, claimVoice } = eam;
    const netUp = active && opts.netUp;
    const [attention, setAttention] = useState(false);
    const [said, setSaid] = useState<{ id: string; noSpeech: boolean } | null>(null);
    const firstSeenRef = useRef(new Map<string, number>());
    const handledRef = useRef(new Set<string>());
    /** Thread ids this dock read out: a stand-down of one is said whatever the acknowledgement. */
    const voicedRef = useRef(new Set<string>());
    const currentRef = useRef<{ key: string; id: string; handle: EamNetVoiceHandle } | null>(null);
    /** The ring chosen to be said here, from the choice until its voice ends or this tab does not say it. */
    const sayingRef = useRef<{ key: string; id: string } | null>(null);
    /** Bumped as a chosen ring settles, so a stand-down held behind it is said next. */
    const [settled, setSettled] = useState(0);
    const optsRef = useRef(opts);
    useEffect(() => { optsRef.current = opts; }, [opts]);
    const userId = opts.userId;

    useEffect(() => {
        setOnNet(netUp);
    }, [setOnNet, netUp]);
    useEffect(() => () => { setOnNet(false); }, [setOnNet]);

    const stop = useCallback(() => {
        const cur = currentRef.current;
        currentRef.current = null;
        cur?.handle.stop();
    }, []);
    useEffect(() => () => { stop(); }, [stop]);

    useEffect(() => {
        if (!active) { stop(); return; }
        const at = Date.now();
        for (const e of live) {
            const key = eamRingKeyOf(e);
            if (firstSeenRef.current.has(key)) continue;
            firstSeenRef.current.set(key, at);
            // First seen with no net up: the takeover rang it; a net joined later never says it.
            if (!netUp) handledRef.current.add(key);
        }
        // Acknowledged (here, in another tab, on the phone), gone, or a newer line rang: this voice stops.
        const cur = currentRef.current;
        if (cur) {
            const thread = live.find((e) => e.id === cur.id);
            if (!netUp || !thread || eamRingKeyOf(thread) !== cur.key || eamSurfaceFor(thread, at) !== 'takeover') stop();
        }
        if (!netUp) return;
        // Newest first (the engine's order): the first is said and every other send in this read is passed over for good,
        // so an engine update handing the same threads back never starts an older one over it, nor does an older send
        // first read while a newer one is chosen or being said. While a ring is chosen or being said, only a stand-down of
        // that thread replaces it. Any other stand-down is held, unhandled, and said once that voice ends (a newer send
        // still goes first, by the order), whether it came beside the voice or in the very read that chose it.
        const saying = sayingRef.current;
        const sayingAt = saying === null ? Number.NaN : Date.parse(live.find((e) => e.id === saying.id)?.sentAt ?? '');
        const due = live.filter((e) => {
            const key = eamRingKeyOf(e);
            if (handledRef.current.has(key) || (saying !== null && e.stoodDown && e.id !== saying.id)) return false;
            return eamNetShouldSay(e, firstSeenRef.current.get(key) ?? at, voicedRef.current);
        });
        const next = due.find((e) => e.id === saying?.id || !(Date.parse(e.sentAt) < sayingAt));
        for (const e of due) if (e === next || !e.stoodDown) handledRef.current.add(eamRingKeyOf(e));
        if (!next) return;
        const key = eamRingKeyOf(next);
        sayingRef.current = { key, id: next.id };
        const settle = () => {
            if (sayingRef.current?.key === key) sayingRef.current = null;
            setSettled((n) => n + 1);
        };
        const run = (): Promise<void> => new Promise<void>((resolve) => {
            if (!claimVoice(key)) { settle(); resolve(); return; }
            voicedRef.current.add(next.id);
            stop();
            const o = optsRef.current;
            let handle: EamNetVoiceHandle | null = null;
            handle = startEamNetVoice({
                text: eamNetVoiceText(next),
                tone: o.toneChosen,
                ctx: o.audioCtx(),
                speech: eamSpeechOf(),
                duck: (on) => { setAttention(on); },
                onEnd: () => {
                    if (handle !== null && currentRef.current?.handle === handle) currentRef.current = null;
                    settle();
                    resolve();
                },
            });
            if (!handle.done()) currentRef.current = { key, id: next.id, handle };
            setSaid({ id: next.id, noSpeech: handle.noSpeech });
        });
        const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
        if (!locks || typeof locks.request !== 'function' || userId === null) {
            // No Web Locks: this tab says it (a second dock in this browser hears claimVoice's word and does not).
            void Promise.resolve().then(run);
            return;
        }
        // One voice per browser: the tab that takes this ring's lock says it, holding the lock until the nets come back.
        locks.request(`${EAM_VOICE_LOCK_PREFIX}${userId}:${key}`, { ifAvailable: true }, (lock) => {
            if (lock === null) { settle(); return undefined; }
            return run();
        }).catch(() => { settle(); });
    }, [active, live, netUp, claimVoice, stop, userId, settled]);

    const band = useMemo<EamNetVoiceView | null>(() => {
        const thread = said !== null && netUp ? live.find((e) => e.id === said.id) : undefined;
        return thread !== undefined && said !== null && eamSurfaceFor(thread, now) === 'takeover' ? { eam: thread, noSpeech: said.noSpeech } : null;
    }, [said, netUp, live, now]);
    return { attention: netUp && attention, band };
}
