// The live relay's hub: every open stream of this process, indexed by org, member, session and address, and the fan-out
// of each org signal to the streams that may hear it. One copy of the server runs in production, so the hub is
// in-process; a fan-out between copies is designed for, not built.
//
// What a stream hears is decided HERE, never in the browser: base signals to every stream of the org, staff signals only
// to a stream the admission judged staff (lib/liveWire.ts joinsStaffChannel), and a staff signal that names a member
// (STAFF_NAMED_EVENTS: responder_change) also to that member's own streams; the request board's news (REQUEST_BOARD_EVENTS:
// new_request) only to a stream the admission judged a reader of the whole request board, whatever its staff verdict; a
// request's own news (REQUEST_ADDRESSED_EVENTS: request_update, request_delete) only to the streams whose member reads that
// request (lib/db/requestScope.ts readsRequest, from the stream's verdicts and the request's rows read on the server);
// `notification_update` only to the streams of the members it names, each told only of itself. Payloads are as broadcastToOrg shaped them: id-only.
//
// Its timers start with the first stream and are unref'd, so a process that only imports it still exits. Fan-out never
// throws into the mutation path.

import { log as baseLog } from '../log.js';
import { ORG_TOPIC_PATTERN } from '../realtimeChannels.js';
import {
    ADDRESSED_EVENT,
    BOARD_EVENT,
    REQUEST_BOARD_EVENTS,
    REQUEST_ADDRESSED_EVENTS,
    HEARTBEAT_LINE,
    LIVE_BOARD_MAX_BYTES,
    LIVE_BACKPRESSURE_BYTES,
    LIVE_BLOCKED_CLOSE_MS,
    LIVE_BURST_PER_SECOND,
    LIVE_CAPS,
    LIVE_HEARTBEAT_MS,
    addresseesOf,
    namedMemberOf,
    encodeControl,
    encodeSignal,
    type LiveEndReason,
} from '../liveWire.js';
import { readsEveryRequest, readsRequest, type RequestReadFacts, type RequestReaderStanding } from '../db/requestScope.js';

const log = baseLog.child({ module: 'live.hub' });

/** What the hub writes to: the response, seen through the four things the hub needs of it. */
export interface LiveSink {
    /** The 200 and its headers, flushed at once. Called only when the open is admitted. */
    begin(): void;
    /** Write one chunk; false when the socket's buffer is full. */
    write(chunk: string): boolean;
    end(): void;
    /** Bytes waiting in the socket's buffer. */
    readonly writableLength: number;
    onDrain(cb: () => void): void;
    onClose(cb: () => void): void;
}

/** What the door hands the hub about an admitted member. */
export interface LiveStreamSpec {
    orgId: string;
    memberId: number;
    /** The member's session: the token's issue time, so two sign-ins are two sessions. */
    sessionIssuedAtMs: number;
    /** The token's expiry: the stream ends there. */
    expiresAtMs: number;
    /** The caller's address (CF-Connecting-IP, trusted behind the origin lock). */
    address: string;
    /** The admission's staff verdict. */
    staff: boolean;
    /**
     * The admission's request-board verdict (lib/db/requestScope.ts canReadRequestBoard): the stream hears the request board's
     * news (REQUEST_BOARD_EVENTS) only while it holds. Absent: false.
     */
    requestBoard?: boolean;
    /**
     * The admission's crew verdict (lib/db/requestScope.ts readsAsResponder): a crew seat opens a request to this member, so the
     * stream hears that request's own news (REQUEST_ADDRESSED_EVENTS) while they crew it. Never a Client (by the system Client
     * role id) and nobody while it cannot be placed. Absent: false.
     */
    requestCrew?: boolean;
    /** Whether the caller passes the maintenance window (the operator): a close keeps this stream. */
    passesWindow: boolean;
    /**
     * A board stream (GET /api/live/board/:operationId): the operation whose board deltas it carries, and nothing else (no
     * org signal). Absent on an org stream. It sits in the viewer's own org (a joint ally's in theirs) and is found by
     * operation id across every org.
     */
    operationId?: string;
    /**
     * A board stream opened on an admission a cut has passed: it carries no board delta until a judgement begun since keeps
     * it (`giveBoard`). Absent: the deltas from the open on.
     */
    boardQuiet?: boolean;
    /**
     * The judgement sequence the door took before its admission's reads (`beginJudgement`). A re-judging applies its
     * verdict only when its own sequence is newer, so a slow judgement never undoes a newer one. Absent: 0, any applies.
     */
    verdictSeq?: number;
    /**
     * The member's Discord identity (their Discord id), one person across every org they joined: LIVE_CAPS.perIdentity bounds
     * their streams in the whole process. Absent or null: the member caps alone.
     */
    identity?: string | null;
    /**
     * A member on the org's system Client role (by its id; a Client role that cannot be placed counts as one). Client streams
     * have a small share of the org and the process, and make way for a member's stream at a cap. Absent: not a Client.
     */
    client?: boolean;
}

export interface LiveStream extends LiveStreamSpec {
    readonly id: number;
    readonly sessionKey: string;
    readonly openedAtMs: number;
    readonly sink: LiveSink;
    /** When the socket's buffer passed the bound; null while it flows. */
    blockedSinceMs: number | null;
    burstWindowStartMs: number;
    burstCount: number;
    burstResyncQueued: boolean;
    ended: boolean;
    /** The sequence of the last verdict applied to this stream (the door's, then each re-judging's that was newer). */
    verdictSeq: number;
    /**
     * Re-judgings in a row that could not tell (lib/live/recheck.ts bounds them: a board stream is told to come back, an
     * org stream loses its staff signals).
     */
    holds: number;
    /** The newest sequence among the holds counted on this stream (0: none): a verdict no newer than it ends no hold run. */
    holdSeq: number;
    /**
     * The newest re-judging begun on this stream, landed or not (0: none): only a keep as new as it gives staff signals, or
     * a quiet board's deltas.
     */
    begunSeq: number;
    /** How many times the socket's buffer has passed the bound: the 30 s close belongs to the block that started it. */
    blocks: number;
}

export type LiveOpenRefusal = { ok: false; status: 503; reason: 'draining' | 'address' | 'org' | 'process' | 'clients' };
export type LiveOpenResult = { ok: true; stream: LiveStream } | LiveOpenRefusal;

type Ticker = { intervalMs: number; run: () => void; timer: ReturnType<typeof setInterval> | null };

const TOPIC_RE = new RegExp(ORG_TOPIC_PATTERN);

/**
 * How long a sign-out or revoke is remembered for a door still admitting (far past any admission's reads); older ones are
 * forgotten, so the record stays small.
 */
const LIVE_ADMISSION_MEMORY_MS = 10 * 60_000;

function addTo<K>(index: Map<K, Set<LiveStream>>, key: K, s: LiveStream): void {
    let set = index.get(key);
    if (!set) { set = new Set(); index.set(key, set); }
    set.add(s);
}

/**
 * The address cap's key: the address WITHIN its org, so members of different orgs behind one shared address (CGNAT, an office,
 * one IPv6 /56) never take each other's slots. The org and process caps still bound the whole.
 */
const addressKeyOf = (s: { orgId: string; address: string }): string => `${s.orgId} ${s.address}`;

/**
 * One address's streams across every org: anyone can join an org that takes members, so the cap within each org alone let one
 * address hold every stream of the process. Ten orgs' worth of the address cap, so a shared address (CGNAT, an office) carrying
 * many orgs' members still fits, and one address never holds more than a twentieth of the process.
 */
export const LIVE_ADDRESS_ACROSS_ORGS = 250;

function removeFrom<K>(index: Map<K, Set<LiveStream>>, key: K, s: LiveStream): void {
    const set = index.get(key);
    if (!set) return;
    set.delete(s);
    if (set.size === 0) index.delete(key);
}

function oldest(set: Set<LiveStream> | undefined, keep: (s: LiveStream) => boolean = () => true): LiveStream | undefined {
    let found: LiveStream | undefined;
    for (const s of set ?? []) {
        if (!keep(s)) continue;
        if (!found || s.openedAtMs < found.openedAtMs || (s.openedAtMs === found.openedAtMs && s.id < found.id)) found = s;
    }
    return found;
}

/** How often a full process is logged as an error at most (the door logs each refusal as a warning). */
const LIVE_PROCESS_CAP_LOG_MS = 60_000;

/** A stream's standing towards its org's requests, from its own verdicts (requestScope.ts readsRequest's input). */
function requestStandingOf(s: LiveStream): RequestReaderStanding {
    return { viewerId: s.memberId, board: s.requestBoard === true, crew: s.requestCrew === true };
}

/** The request a request signal names: `{ requestId }` as broadcastToOrg shaped it; null for any other payload. */
function namedRequestOf(payload: Record<string, unknown>): string | number | null {
    const id = payload.requestId;
    return (typeof id === 'string' && id.length > 0 && id.length <= 64) || (typeof id === 'number' && Number.isSafeInteger(id)) ? id : null;
}

/** The org and channel an org topic names; null for anything 042's policy would not admit. */
export function parseOrgTopic(topic: unknown): { orgId: string; channel: 'base' | 'staff' } | null {
    if (typeof topic !== 'string' || !TOPIC_RE.test(topic)) return null;
    if (topic.startsWith('db-staff-')) return { orgId: topic.slice('db-staff-'.length), channel: 'staff' };
    return { orgId: topic.slice('db-changes-'.length), channel: 'base' };
}

export class LiveHub {
    private nextId = 1;
    private draining = false;
    private readonly all = new Set<LiveStream>();
    private readonly byOrg = new Map<string, Set<LiveStream>>();
    private readonly byMember = new Map<number, Set<LiveStream>>();
    private readonly bySession = new Map<string, Set<LiveStream>>();
    private readonly byAddress = new Map<string, Set<LiveStream>>();
    /** By address alone, across orgs (LIVE_ADDRESS_ACROSS_ORGS). */
    private readonly byAddressAcrossOrgs = new Map<string, Set<LiveStream>>();
    private readonly byOperation = new Map<string, Set<LiveStream>>();
    /** By Discord identity, across orgs (LIVE_CAPS.perIdentity). */
    private readonly byIdentity = new Map<string, Set<LiveStream>>();
    /** Client streams: the process's and each org's (LIVE_CAPS.clientsPerProcess, clientsPerOrg). */
    private readonly clients = new Set<LiveStream>();
    private readonly clientsByOrg = new Map<string, Set<LiveStream>>();
    /** When a full process was last logged. */
    private processCapLoggedAtMs = -Infinity;
    private readonly tickers = new Map<string, Ticker>();
    private readonly now: () => number;
    /** The hub-wide judgement sequence: taken before every judgement's reads, the door's and each re-judging's. */
    private judgementSeq = 0;
    /** Per org, the sequence taken when its last cut signal (onCutOff, onOrgCheck) began. */
    private readonly lastCutByOrg = new Map<string, number>();
    /** The sequence taken when the last operation room check began (its board streams sit in any org). */
    private lastRoomCut = 0;
    /**
     * Per org and member, the last time their streams were ended for their session (a sign-out, a manager's revoke): a door
     * whose admission began before it ends the stream it opens. Kept for LIVE_ADMISSION_MEMORY_MS.
     */
    private readonly memberEnds = new Map<string, { seq: number; reason: LiveEndReason; atMs: number }>();
    /** The last force sign-out: its sequence and its watermark (a session issued before it is revoked). */
    private lastSignOutAll: { seq: number; beforeMs: number } | null = null;

    constructor(opts: { now?: () => number } = {}) {
        this.now = opts.now ?? Date.now;
        this.tickers.set('heartbeat', { intervalMs: LIVE_HEARTBEAT_MS, run: () => this.heartbeat(), timer: null });
    }

    /** Open count, for the door's tests and the log. */
    get size(): number { return this.all.size; }
    get isDraining(): boolean { return this.draining; }

    /**
     * Admit a stream against the caps. A Client's stream past its share (LIVE_CAPS.clientsPerOrg in its org, clientsPerProcess in
     * the process) is refused. At the address (within its org, then across orgs), the org and the process caps a Client's stream is
     * refused; a member's (not a Client's) stream first makes room by ending the oldest Client stream that cap counts (`replaced`),
     * and is refused, evicting nobody, only when that cap holds no Client stream. Past the session's, the member's or the Discord
     * identity's cap the opener's OWN oldest stream ends (`replaced`).
     */
    open(spec: LiveStreamSpec, sink: LiveSink): LiveOpenResult {
        if (this.draining) return { ok: false, status: 503, reason: 'draining' };
        const client = spec.client === true;
        if (client && ((this.clientsByOrg.get(spec.orgId)?.size ?? 0) >= LIVE_CAPS.clientsPerOrg || this.clients.size >= LIVE_CAPS.clientsPerProcess)) {
            return { ok: false, status: 503, reason: 'clients' };
        }
        // Each refusing cap in turn: the Client streams a member's open would end are chosen first and ended only once every
        // cap is met, so a refused open ends nobody.
        const makeWay = new Set<LiveStream>();
        const caps: Array<[Set<LiveStream> | undefined, number, LiveOpenRefusal['reason']]> = [
            [this.byAddress.get(addressKeyOf(spec)), LIVE_CAPS.perAddress, 'address'],
            [this.byAddressAcrossOrgs.get(spec.address), LIVE_ADDRESS_ACROSS_ORGS, 'address'],
            [this.byOrg.get(spec.orgId), LIVE_CAPS.perOrg, 'org'],
            [this.all, LIVE_CAPS.perProcess, 'process'],
        ];
        for (const [set, limit, reason] of caps) {
            let held = 0;
            for (const s of makeWay) if (set?.has(s)) held++;
            if ((set?.size ?? 0) - held < limit) continue;
            const victim = client ? undefined : oldest(set, (s) => s.client === true && !s.ended && !makeWay.has(s));
            if (!victim) {
                if (reason === 'process') this.logProcessFull('refused');
                return { ok: false, status: 503, reason };
            }
            if (reason === 'process') this.logProcessFull('client_made_way');
            makeWay.add(victim);
        }
        for (const victim of makeWay) this.end(victim, 'replaced');

        const nowMs = this.now();
        const stream: LiveStream = {
            ...spec,
            id: this.nextId++,
            sessionKey: `${spec.memberId}:${spec.sessionIssuedAtMs}`,
            openedAtMs: nowMs,
            sink,
            blockedSinceMs: null,
            burstWindowStartMs: nowMs,
            burstCount: 0,
            burstResyncQueued: false,
            ended: false,
            verdictSeq: spec.verdictSeq ?? 0,
            holds: 0,
            holdSeq: 0,
            begunSeq: 0,
            blocks: 0,
        };
        sink.begin();
        this.all.add(stream);
        addTo(this.byOrg, stream.orgId, stream);
        addTo(this.byMember, stream.memberId, stream);
        addTo(this.bySession, stream.sessionKey, stream);
        addTo(this.byAddress, addressKeyOf(stream), stream);
        addTo(this.byAddressAcrossOrgs, stream.address, stream);
        if (stream.operationId) addTo(this.byOperation, stream.operationId, stream);
        if (stream.identity) addTo(this.byIdentity, stream.identity, stream);
        if (stream.client === true) {
            this.clients.add(stream);
            addTo(this.clientsByOrg, stream.orgId, stream);
        }
        sink.onClose(() => this.forget(stream));
        sink.onDrain(() => this.drained(stream));

        // A sign-out, revoke or force sign-out that landed while the door was admitting found no stream to end: this one
        // ends now, before it hears anything, and evicts nobody.
        const lost = spec.verdictSeq === undefined ? null : this.endedSince(spec.verdictSeq, stream);
        if (lost) {
            this.end(stream, lost);
            return { ok: true, stream };
        }

        while ((this.bySession.get(stream.sessionKey)?.size ?? 0) > LIVE_CAPS.perSession) {
            const old = oldest(this.bySession.get(stream.sessionKey));
            if (!old) break;
            this.end(old, 'replaced');
        }
        while ((this.byMember.get(stream.memberId)?.size ?? 0) > LIVE_CAPS.perMember) {
            const old = oldest(this.byMember.get(stream.memberId));
            if (!old) break;
            this.end(old, 'replaced');
        }
        // One Discord identity is one member row per org it joined: its streams across every org are bounded as one person's.
        while (stream.identity && (this.byIdentity.get(stream.identity)?.size ?? 0) > LIVE_CAPS.perIdentity) {
            const old = oldest(this.byIdentity.get(stream.identity));
            if (!old) break;
            this.end(old, 'replaced');
        }

        this.startTickers();
        this.write(stream, encodeControl('ready', { heartbeatMs: LIVE_HEARTBEAT_MS }));
        return { ok: true, stream };
    }

    /**
     * One org signal from publishOrgSignal: to that org's streams on that channel. A topic 042's policy would not admit
     * (a malformed org id) reaches nobody. Never throws.
     */
    publish(topic: string, event: string, payload: Record<string, unknown> = {}, requestFacts: RequestReadFacts | null = null): void {
        try {
            const parsed = parseOrgTopic(topic);
            if (!parsed) return;
            const streams = this.byOrg.get(parsed.orgId);
            if (!streams || streams.size === 0) return;
            if (REQUEST_ADDRESSED_EVENTS.has(event)) {
                this.publishRequest(streams, event, payload, requestFacts);
                return;
            }
            if (event === ADDRESSED_EVENT) {
                const addressed = new Set(addresseesOf(payload));
                for (const s of streams) {
                    if (s.ended || s.operationId || !addressed.has(s.memberId)) continue;
                    this.deliver(s, encodeSignal(event, { targetUserIds: [s.memberId] }));
                }
                return;
            }
            const line = encodeSignal(event, payload);
            // The request board's news reaches the board's readers alone, on whichever topic it came: never a Client's stream,
            // never one that cannot read the requests it names, and a responder off staff keeps it.
            if (REQUEST_BOARD_EVENTS.has(event)) {
                for (const s of streams) {
                    if (s.ended || s.operationId || s.requestBoard !== true) continue;
                    this.deliver(s, line);
                }
                return;
            }
            // A staff signal that names a member (STAFF_NAMED_EVENTS: responder_change) also reaches that member's own streams.
            const named = parsed.channel === 'staff' ? namedMemberOf(event, payload) : null;
            for (const s of streams) {
                if (s.ended || s.operationId) continue;
                if (parsed.channel === 'staff' && !s.staff && s.memberId !== named) continue;
                this.deliver(s, line);
            }
        } catch (e) {
            log.warn('live fan-out failed', { event, reason: e instanceof Error ? e.name : 'unknown' });
        }
    }

    /**
     * Whether a request signal for this org needs the request's rows read: some open org stream there does not read every
     * request on its verdict alone (readsEveryRequest, the same rule publishRequest asks first). False: no read is made, and the
     * fan-out without the rows is the fan-out with them (tests/liveRequestAddressed.test.ts holds the two alike).
     */
    wantsRequestFacts(orgId: string): boolean {
        for (const s of this.byOrg.get(orgId) ?? []) {
            if (s.ended || s.operationId) continue;
            if (!readsEveryRequest(requestStandingOf(s))) return true;
        }
        return false;
    }

    /**
     * A request's own news (REQUEST_ADDRESSED_EVENTS): `{ requestId }` to each org stream whose member reads that request
     * (requestScope.ts readsRequest: the board on its verdict alone, else the requester, else a crew seat on a stream whose crew
     * verdict holds); nothing to any other. Rows that could not be read (null) leave every stream off the board hearing it
     * naming no request (`{}`), and a signal naming none (a purge) reaches every stream so. Only `{ requestId }` or `{}` is
     * ever written, whatever the payload held.
     */
    private publishRequest(streams: Set<LiveStream>, event: string, payload: Record<string, unknown>, facts: RequestReadFacts | null): void {
        const requestId = namedRequestOf(payload);
        const bare = encodeSignal(event, {});
        const named = requestId === null ? bare : encodeSignal(event, { requestId });
        for (const s of streams) {
            if (s.ended || s.operationId) continue;
            if (requestId === null) { this.deliver(s, bare); continue; }
            const standing = requestStandingOf(s);
            if (readsEveryRequest(standing)) this.deliver(s, named);
            else if (!facts) this.deliver(s, bare);
            else if (readsRequest(standing, facts)) this.deliver(s, named);
        }
    }

    /**
     * One board delta to that operation's admitted board streams, in whatever org each sits (joint operations), less any
     * quiet one (its admission was passed by a cut). Serialised once per fan-out; a message over LIVE_BOARD_MAX_BYTES goes as
     * a `resync` instead (the board re-reads). Never throws.
     */
    publishBoard(operationId: string, payload: Record<string, unknown>): void {
        try {
            const streams = this.byOperation.get(operationId);
            if (!streams || streams.size === 0) return;
            const signal = encodeSignal(BOARD_EVENT, payload);
            const line = Buffer.byteLength(signal, 'utf8') > LIVE_BOARD_MAX_BYTES ? encodeControl('resync') : signal;
            for (const s of [...streams]) {
                if (!s.ended && !s.boardQuiet) this.deliver(s, line);
            }
        } catch (e) {
            log.warn('live board fan-out failed', { reason: e instanceof Error ? e.name : 'unknown' });
        }
    }

    /** The operation's open board streams in every org, a snapshot (the board's re-judging walks it). */
    boardStreamsOf(operationId: string): LiveStream[] {
        return [...(this.byOperation.get(operationId) ?? [])].filter(s => !s.ended);
    }

    /** End every stream this member holds in this org (a sign-out, a manager's revoke). Answers how many ended. */
    endMemberStreams(orgId: string, memberId: number, reason: LiveEndReason): number {
        this.remember(`${orgId}:${memberId}`, reason);
        const mine = this.streamsOfMember(memberId).filter(s => s.orgId === orgId);
        for (const s of mine) this.end(s, reason);
        return mine.length;
    }

    /** End a stream with `end` and its reason. */
    end(stream: LiveStream, reason: LiveEndReason): void {
        this.finish(stream, encodeControl('end', { reason }));
    }

    /** End a stream with `closed` (the window closed) and the closed answer. */
    close(stream: LiveStream, answer: Record<string, unknown>): void {
        this.finish(stream, encodeControl('closed', answer));
    }

    /** A new judgement's sequence, taken BEFORE its reads (the door's admission, each re-judging of an org). */
    beginJudgement(): number {
        return ++this.judgementSeq;
    }

    /**
     * Claim a verdict for a stream: true (and recorded) only when `seq` is newer than the last verdict applied to it, so a
     * judgement that read before a newer one applied never undoes it.
     */
    claimVerdict(stream: LiveStream, seq: number): boolean {
        if (seq <= stream.verdictSeq) return false;
        stream.verdictSeq = seq;
        return true;
    }

    /** A cut signal for this org is starting its reads (or, with no org, an operation room check: any org's boards). */
    noteCut(orgId: string | null): void {
        const seq = this.beginJudgement();
        if (orgId === null) this.lastRoomCut = seq;
        else this.lastCutByOrg.set(orgId, seq);
    }

    /**
     * Whether a cut that the door's admission (taken at `seq`) may have missed began since: one for the org, or for a
     * board stream a room check. The door then re-judges the stream it just opened.
     */
    cutSince(seq: number, orgId: string, board: boolean): boolean {
        return (this.lastCutByOrg.get(orgId) ?? 0) > seq || (board && this.lastRoomCut > seq);
    }

    /**
     * The force-logout writer's watermark: a door whose admission began before this ends a stream whose session was issued
     * before it (the open streams are ended by lib/live/recheck.ts endStreamsSignedBefore).
     */
    noteSignedOutBefore(beforeMs: number): void {
        if (!Number.isFinite(beforeMs)) return;
        // The latest watermark covers every earlier one (each is the moment it was written).
        this.lastSignOutAll = { seq: this.beginJudgement(), beforeMs };
    }

    /** End a stream with `reconnect`: the browser comes back through the door and is judged afresh. */
    reconnect(stream: LiveStream): void {
        this.finish(stream, encodeControl('reconnect'));
    }

    /** Change a stream's staff verdict; a stream that gains staff signals gets one `resync`. */
    setStaff(stream: LiveStream, staff: boolean): void {
        this.setVerdict(stream, staff, stream.requestBoard === true);
    }

    /**
     * A stream's verdicts at once: its staff signals, the request board's news and the crew's (a request it crews). Any gained
     * brings one `resync` (the signals it missed); losing one is silent. The crew verdict, not given, stays as it is.
     */
    setVerdict(stream: LiveStream, staff: boolean, requestBoard: boolean, requestCrew: boolean = stream.requestCrew === true): void {
        if (stream.ended) return;
        const gained = (staff && !stream.staff) || (requestBoard && stream.requestBoard !== true) || (requestCrew && stream.requestCrew !== true);
        stream.staff = staff;
        stream.requestBoard = requestBoard;
        stream.requestCrew = requestCrew;
        if (gained) this.write(stream, encodeControl('resync'));
    }

    /** A quiet board stream hears its operation's deltas from here on, with one `resync` for those it missed. */
    giveBoard(stream: LiveStream): void {
        if (stream.ended || !stream.boardQuiet) return;
        stream.boardQuiet = false;
        this.write(stream, encodeControl('resync'));
    }

    /** Every open stream, a snapshot (re-judging walks it). */
    streams(filter?: (s: LiveStream) => boolean): LiveStream[] {
        const out: LiveStream[] = [];
        for (const s of this.all) if (!s.ended && (!filter || filter(s))) out.push(s);
        return out;
    }

    /** The org's open streams, a snapshot. */
    streamsOfOrg(orgId: string): LiveStream[] {
        return [...(this.byOrg.get(orgId) ?? [])].filter(s => !s.ended);
    }

    /** The member's open streams in every org, a snapshot. */
    streamsOfMember(memberId: number): LiveStream[] {
        return [...(this.byMember.get(memberId) ?? [])].filter(s => !s.ended);
    }

    /** The orgs with an open stream (the minute pass reads per org, never per stream). */
    orgsWithStreams(): string[] {
        return [...this.byOrg.keys()];
    }

    /**
     * A timer that runs while any stream is open (the minute pass, the phase tick): started with the first stream,
     * stopped with the last, unref'd. Registering one starts no timer by itself.
     */
    registerTicker(name: string, intervalMs: number, run: () => void): void {
        const existing = this.tickers.get(name);
        if (existing?.timer) clearInterval(existing.timer);
        const t: Ticker = { intervalMs, run, timer: null };
        this.tickers.set(name, t);
        if (this.all.size > 0) this.startTicker(t);
    }

    /** SIGTERM step 1: a new open answers 503 draining from here on. */
    beginDrain(): void {
        this.draining = true;
    }

    /** SIGTERM step 3: every stream is told to come back after a random 0 to 10 s, then ended. */
    reconnectAll(): number {
        const streams = [...this.all];
        for (const s of streams) this.finish(s, encodeControl('reconnect'));
        return streams.length;
    }

    /** Tests only: forget every stream and timer and leave the drain. */
    resetForTests(): void {
        for (const s of [...this.all]) this.forget(s);
        this.stopTickers();
        this.draining = false;
        this.lastCutByOrg.clear();
        this.lastRoomCut = 0;
        this.memberEnds.clear();
        this.lastSignOutAll = null;
        this.processCapLoggedAtMs = -Infinity;
    }

    // ---- internals ----

    /** Record a member's session end (newest last), forgetting those older than any admission runs. */
    private remember(key: string, reason: LiveEndReason): void {
        const nowMs = this.now();
        this.memberEnds.delete(key);
        this.memberEnds.set(key, { seq: this.beginJudgement(), reason, atMs: nowMs });
        for (const [k, v] of this.memberEnds) {
            if (v.atMs >= nowMs - LIVE_ADMISSION_MEMORY_MS) break;
            this.memberEnds.delete(k);
        }
    }

    /** Whether the stream's session was ended after the door's admission began (its sequence), and why. */
    private endedSince(doorSeq: number, s: LiveStream): LiveEndReason | null {
        const mine = this.memberEnds.get(`${s.orgId}:${s.memberId}`);
        if (mine && mine.seq > doorSeq) return mine.reason;
        const all = this.lastSignOutAll;
        if (all && all.seq > doorSeq && s.sessionIssuedAtMs < all.beforeMs) return 'revoked';
        return null;
    }

    private deliver(s: LiveStream, line: string): void {
        if (s.blockedSinceMs !== null) return;
        const nowMs = this.now();
        if (nowMs - s.burstWindowStartMs >= 1_000) {
            s.burstWindowStartMs = nowMs;
            s.burstCount = 0;
        }
        s.burstCount++;
        if (s.burstCount > LIVE_BURST_PER_SECOND) {
            if (!s.burstResyncQueued) {
                s.burstResyncQueued = true;
                const wait = Math.max(0, s.burstWindowStartMs + 1_000 - nowMs);
                const t = setTimeout(() => {
                    s.burstResyncQueued = false;
                    if (!s.ended && s.blockedSinceMs === null) this.write(s, encodeControl('resync'));
                }, wait);
                t.unref?.();
            }
            return;
        }
        this.write(s, line);
    }

    private write(s: LiveStream, chunk: string): void {
        if (s.ended) return;
        let flowing: boolean;
        try {
            flowing = s.sink.write(chunk);
        } catch {
            this.forget(s);
            return;
        }
        if (!flowing || s.sink.writableLength > LIVE_BACKPRESSURE_BYTES) this.block(s);
    }

    private block(s: LiveStream): void {
        if (s.blockedSinceMs !== null) return;
        s.blockedSinceMs = this.now();
        const block = ++s.blocks;
        const t = setTimeout(() => {
            // Only the block that started this timer: one that drained and blocked again has its own 30 s.
            if (!s.ended && s.blockedSinceMs !== null && s.blocks === block) this.finish(s);
        }, LIVE_BLOCKED_CLOSE_MS);
        t.unref?.();
    }

    private drained(s: LiveStream): void {
        if (s.ended || s.blockedSinceMs === null) return;
        s.blockedSinceMs = null;
        this.write(s, encodeControl('resync'));
    }

    private heartbeat(): void {
        const nowMs = this.now();
        for (const s of [...this.all]) {
            if (s.ended) continue;
            if (s.expiresAtMs <= nowMs) { this.end(s, 'expired'); continue; }
            if (s.blockedSinceMs === null) this.write(s, HEARTBEAT_LINE);
        }
    }

    private finish(s: LiveStream, lastFrame?: string): void {
        if (s.ended) return;
        if (lastFrame && s.blockedSinceMs === null) {
            try { s.sink.write(lastFrame); } catch { /* the socket is gone */ }
        }
        this.forget(s);
        try { s.sink.end(); } catch { /* the socket is gone */ }
    }

    private forget(s: LiveStream): void {
        if (!this.all.has(s)) { s.ended = true; return; }
        s.ended = true;
        this.all.delete(s);
        removeFrom(this.byOrg, s.orgId, s);
        removeFrom(this.byMember, s.memberId, s);
        removeFrom(this.bySession, s.sessionKey, s);
        removeFrom(this.byAddress, addressKeyOf(s), s);
        removeFrom(this.byAddressAcrossOrgs, s.address, s);
        if (s.operationId) removeFrom(this.byOperation, s.operationId, s);
        if (s.identity) removeFrom(this.byIdentity, s.identity, s);
        if (s.client === true) {
            this.clients.delete(s);
            removeFrom(this.clientsByOrg, s.orgId, s);
        }
        if (this.all.size === 0) this.stopTickers();
    }

    /** The process cap reached: an error line at most once a minute, counts only (an alert for the operator). */
    private logProcessFull(outcome: 'refused' | 'client_made_way'): void {
        const nowMs = this.now();
        if (nowMs - this.processCapLoggedAtMs < LIVE_PROCESS_CAP_LOG_MS) return;
        this.processCapLoggedAtMs = nowMs;
        log.error('live relay at its process cap', {
            outcome, streams: this.all.size, clientStreams: this.clients.size, cap: LIVE_CAPS.perProcess, orgs: this.byOrg.size,
        });
    }

    private startTickers(): void {
        for (const t of this.tickers.values()) this.startTicker(t);
    }

    private startTicker(t: Ticker): void {
        if (t.timer) return;
        t.timer = setInterval(() => {
            try { t.run(); } catch (e) { log.warn('live ticker failed', { reason: e instanceof Error ? e.name : 'unknown' }); }
        }, t.intervalMs);
        t.timer.unref?.();
    }

    private stopTickers(): void {
        for (const t of this.tickers.values()) {
            if (t.timer) clearInterval(t.timer);
            t.timer = null;
        }
    }
}

/** The process's hub. */
export const liveHub = new LiveHub();
