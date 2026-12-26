// =============================================================================
// One org's Discord gateway socket
// =============================================================================
// Node's own WebSocket and fetch, no package: HELLO, a jittered heartbeat, a missed ACK closes and resumes, RESUME with the
// sequence, op 7 and op 9, a backoff of 1 to 60 s (jittered), a handshake not done in 30 s dialled again. Three intents and none privileged (1153: GUILDS, GUILD_VOICE_STATES,
// GUILD_MESSAGE_REACTIONS), so no message text can ever arrive; large_threshold 50; no compression.
//
// What it may never do:
//   - hold the token. It is read through the injected `readToken` (getOrgSecret) at each identify, each resume and each
//     /gateway/bot read, put into the one string sent, and dropped. No field of this object ever holds it.
//   - dial a host that is not Discord's gateway. /gateway/bot's url and READY's resume_gateway_url must be wss:// on
//     discord.gg; a resume host that is not is refused, and the next connect identifies afresh through /gateway/bot.
//   - spend the identify budget dry. /gateway/bot's session_start_limit is read before every identify, and under 100 left the
//     socket stops (`budget`): spending it ends the app's sessions and resets the org's token.
//   - retry a fatal close. 4004 and 4010 to 4014 stop it for good (`token_rejected`): a bad token costs that org alone.
//   - pass on another guild's event. GUILD_CREATE's and GUILD_DELETE's id and every other event's guild_id must be the link's guild.
//   - take the process. Every handler, timer and hook runs inside try/catch; a hook's rejection is caught too.
// It imports nothing from Express and nothing from the database, so the worker can move out of the web process later.

import { log as baseLog } from '../log.js';
import { admitDiscordCall, noteDiscordAnswer } from '../discordRestGuard.js';

const log = baseLog.child({ module: 'lib.discordGateway.socket' });

/**
 * What a log line may say about a thrown error here: its class name, never its message. A frame that is not JSON throws a SyntaxError
 * quoting the frame (which can hold an identify's token), a handler's error can quote a Discord id, and a failed open can quote a URL.
 */
const errName = (e: unknown): string => (e instanceof Error ? e.name : typeof e);

/** GUILDS (1 << 0), GUILD_VOICE_STATES (1 << 7), GUILD_MESSAGE_REACTIONS (1 << 10). None privileged; MESSAGE_CONTENT is never asked. */
export const GATEWAY_INTENTS = (1 << 0) | (1 << 7) | (1 << 10);
export const GATEWAY_LARGE_THRESHOLD = 50;
/** Under this many identifies left today, the socket stops rather than spend the rest. */
export const IDENTIFY_FLOOR = 100;
/** Authentication failed, invalid shard, sharding required, invalid API version, invalid intents, disallowed intents. */
export const FATAL_CLOSE_CODES: ReadonlySet<number> = new Set([4004, 4010, 4011, 4012, 4013, 4014]);
/** Invalid seq, session timed out: the session cannot be resumed. */
const NO_RESUME_CLOSE_CODES: ReadonlySet<number> = new Set([4007, 4009]);
/** Our own close that keeps the session resumable (1000 and 1001 end it at Discord). */
const RESUME_CLOSE = 4000;
const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 60_000;
/** A connection that has not reached READY or RESUMED by now (a half-open TCP, a HELLO that never came) is dropped and dialled again. */
export const HANDSHAKE_TIMEOUT_MS = 30_000;
const FETCH_TIMEOUT_MS = 10_000;
const API = 'https://discord.com/api/v10';
const QUERY = '/?v=10&encoding=json';

/** The events builder 2's handlers take, and nothing else. GUILD_DELETE: the bot removed from the guild, or the guild out. */
export type GatewayEventName = 'GUILD_CREATE' | 'GUILD_DELETE' | 'VOICE_STATE_UPDATE' | 'MESSAGE_REACTION_ADD';
const FORWARDED: ReadonlySet<string> = new Set<GatewayEventName>(['GUILD_CREATE', 'GUILD_DELETE', 'VOICE_STATE_UPDATE', 'MESSAGE_REACTION_ADD']);

/** A session that began with an identify (READY: Discord sends GUILD_CREATE snapshots) or carried on through a resume (RESUMED: Discord replays what was missed). */
export type GatewaySession = 'fresh' | 'resumed';

export interface GatewayDispatch {
    name: GatewayEventName;
    /** Discord's payload, already checked to be this link's guild. Untrusted otherwise: a handler checks every field it reads. */
    data: Readonly<Record<string, unknown>>;
    /** How the session carrying this event began. */
    session: GatewaySession;
    /** Replayed by a RESUME (sent between our RESUME and Discord's RESUMED): it happened while the socket was down, when is not known. */
    replayed?: boolean;
}

/**
 * The typed hook per org (builder 2: voiceState.ts, reactions.ts). Each runs inside the socket's try/catch, and a returned promise's rejection is
 * caught: a handler can never take the socket or the process. `onSession` fires on READY ('fresh') and RESUMED ('resumed'), with the bot's own
 * user id from READY (null if READY did not carry one), so a reaction can be checked against our own messages; `onDispatch` for each forwarded
 * event in this guild; `onDown` once when the socket stops for good (Turn off, the lease, the switch, the close, a fatal close, the budget), with
 * why, so the org's voice picture can be dropped. A drop that will resume is not `onDown`. `seeing`, where present (voiceState.ts), says whether
 * this session's picture of the guild is whole and written: the supervisor writes the row live, and stamps its heartbeat, only while it is.
 * Without it a live socket is enough. `rowsTouched`, where present, is the supervisor (never the socket) saying the org's voice rows were changed
 * by another writer (its stale mark, a row written afresh): the voice picture stops trusting what it last wrote and reads the table again.
 */
export interface GatewayHooks {
    onSession?(session: GatewaySession, botUserId: string | null): void | Promise<void>;
    onDispatch?(event: GatewayDispatch): void | Promise<void>;
    onDown?(why: GatewayStopReason): void | Promise<void>;
    seeing?(): boolean;
    rowsTouched?(): void;
}

/** The part of a WebSocket this uses: Node's global one, or a test's fake. */
export interface WebSocketLike {
    readonly readyState: number;
    send(data: string): void;
    close(code?: number, reason?: string): void;
    addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (event: { data?: unknown; code?: number }) => void): void;
}
export type WebSocketFactory = (url: string) => WebSocketLike;
export type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type GatewayPhase = 'idle' | 'connecting' | 'live' | 'waiting' | 'stopped';
/**
 * 'asked': this org's watch ends here (Turn off, the switch, shutdown, a moved link): its picture goes. 'released': the lease or the close
 * took the sockets from this process, which writes nothing more; the rows stay for the next holder's snapshot to replace (or its stale mark).
 */
export type GatewayStopReason = 'asked' | 'released' | 'token_rejected' | 'budget';

export interface GatewayStatus {
    phase: GatewayPhase;
    stoppedFor: GatewayStopReason | null;
    /** Reconnects this socket has scheduled since it started. */
    reconnects: number;
    lastCloseCode: number | null;
    /** For `budget`: when Discord says the identify budget resets (ms from the stop). */
    budgetResetMs: number | null;
}

export interface GatewaySocketOptions {
    organizationId: string;
    guildId: string;
    /** The org's bot token, read fresh each time (getOrgSecret). Null when it cannot be read: nothing is sent and the socket backs off. */
    readToken: () => Promise<string | null>;
    hooks?: GatewayHooks;
    /** Every change of phase, reconnect count or close code. The supervisor writes a fatal stop at once from here. */
    onStatus?: (status: GatewayStatus) => void;
    openSocket?: WebSocketFactory;
    fetch?: FetchLike;
    random?: () => number;
}

/** wss:// on discord.gg (gateway.discord.gg, or a regional resume host such as gateway-us-east1-b.discord.gg), no credentials, no port. */
export function isDiscordGatewayUrl(raw: unknown): raw is string {
    if (typeof raw !== 'string' || raw.length > 200) return false;
    let u: URL;
    try { u = new URL(raw); } catch { return false; }
    if (u.protocol !== 'wss:' || u.username !== '' || u.password !== '' || u.port !== '') return false;
    const host = u.hostname.toLowerCase();
    return host === 'gateway.discord.gg' || /^[a-z0-9-]+\.discord\.gg$/.test(host);
}

const defaultOpenSocket: WebSocketFactory = (url) => {
    const Ctor = (globalThis as { WebSocket?: new (url: string) => WebSocketLike }).WebSocket;
    if (!Ctor) throw new Error('this Node has no global WebSocket');
    return new Ctor(url);
};

interface Payload { op?: unknown; d?: unknown; s?: unknown; t?: unknown }

export class GatewaySocket {
    readonly organizationId: string;
    private readonly guildId: string;
    private readonly readToken: () => Promise<string | null>;
    private readonly hooks: GatewayHooks;
    private readonly onStatus: (status: GatewayStatus) => void;
    private readonly openSocket: WebSocketFactory;
    private readonly fetchImpl: FetchLike;
    private readonly random: () => number;

    private ws: WebSocketLike | null = null;
    /** Bumped on every open and every close we start, so a dead socket's late events are ignored. */
    private generation = 0;
    private phase: GatewayPhase = 'idle';
    private stoppedFor: GatewayStopReason | null = null;
    private reconnects = 0;
    private lastCloseCode: number | null = null;
    private budgetResetMs: number | null = null;
    private attempt = 0;

    private seq: number | null = null;
    private sessionId: string | null = null;
    private resumeUrl: string | null = null;
    /** What this connection will send after HELLO. */
    private resuming = false;
    private session: GatewaySession = 'fresh';
    /** READY's user.id: public, a snowflake, never a secret. */
    private botUserId: string | null = null;

    private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    private firstBeatTimer: ReturnType<typeof setTimeout> | null = null;
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
    private ackPending = false;

    constructor(opts: GatewaySocketOptions) {
        if (!opts.organizationId) throw new Error('GatewaySocket: organizationId is required');
        this.organizationId = opts.organizationId;
        this.guildId = opts.guildId;
        this.readToken = opts.readToken;
        this.hooks = opts.hooks ?? {};
        this.onStatus = opts.onStatus ?? (() => undefined);
        this.openSocket = opts.openSocket ?? defaultOpenSocket;
        this.fetchImpl = opts.fetch ?? ((input, init) => fetch(input, init));
        this.random = opts.random ?? Math.random;
    }

    status(): GatewayStatus {
        return { phase: this.phase, stoppedFor: this.stoppedFor, reconnects: this.reconnects, lastCloseCode: this.lastCloseCode, budgetResetMs: this.budgetResetMs };
    }

    /** Opens the socket. Once: a stopped socket is not restarted (the supervisor makes a new one). */
    start(): void {
        if (this.phase !== 'idle') return;
        void this.connect();
    }

    /** Closes for good: Turn off, the lease, the switch, the close, shutdown. The session ends at Discord (1000). */
    stop(reason: GatewayStopReason = 'asked'): void {
        if (this.phase === 'stopped') return;
        this.phase = 'stopped';
        this.stoppedFor = reason;
        this.clearTimers();
        this.drop(1000);
        this.sessionId = null;
        this.resumeUrl = null;
        this.seq = null;
        this.emit();
        this.callHook(() => this.hooks.onDown?.(reason));
    }

    // ── Connecting ────────────────────────────────────────────────────────────────────────────

    private async connect(): Promise<void> {
        try {
            if (this.phase === 'stopped') return;
            this.setPhase('connecting');
            this.resuming = this.sessionId !== null && this.resumeUrl !== null;
            let base: string;
            if (this.resuming) {
                base = this.resumeUrl as string;
            } else {
                const gateway = await this.readGatewayBot();
                // stop() may have run while the read was out.
                if (this.isStopped()) return;
                if (gateway.kind === 'rejected') return this.stopFatal(4004);
                if (gateway.kind === 'failed') return this.scheduleReconnect();
                if (gateway.remaining < IDENTIFY_FLOOR) {
                    this.budgetResetMs = gateway.resetAfterMs;
                    log.warn('identify budget nearly spent: the socket stops', { organizationId: this.organizationId, remaining: gateway.remaining });
                    return this.stop('budget');
                }
                base = gateway.url;
            }
            const gen = ++this.generation;
            const ws = this.openSocket(`${new URL(base).origin}${QUERY}`);
            this.ws = ws;
            ws.addEventListener('message', (ev) => this.onMessage(gen, ev.data));
            ws.addEventListener('close', (ev) => this.onClose(gen, typeof ev.code === 'number' ? ev.code : null));
            ws.addEventListener('error', () => { /* a close follows */ });
            this.armHandshake(gen);
        } catch (e) {
            log.warn('gateway connect failed', { organizationId: this.organizationId, err: errName(e) });
            this.scheduleReconnect();
        }
    }

    /** /gateway/bot: the url, and the identify budget read before every identify. The token goes in the header and nowhere else. */
    private async readGatewayBot(): Promise<{ kind: 'ok'; url: string; remaining: number; resetAfterMs: number | null } | { kind: 'rejected' } | { kind: 'failed' }> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
        (timer as { unref?: () => void }).unref?.();
        try {
            const token = await this.readToken();
            if (!token) return { kind: 'failed' };
            // The REST guard judges this read as every other: a token it already rejected is not sent, and this answer counts
            // toward the platform's invalid answers and the org's.
            const address = `${API}/gateway/bot`;
            const headers = { Authorization: `Bot ${token}` };
            const init: RequestInit = { method: 'GET', headers };
            const scope = { organizationId: this.organizationId };
            const admitted = await admitDiscordCall(address, init, scope);
            if (admitted.held) return admitted.held.status === 401 ? { kind: 'rejected' } : { kind: 'failed' };
            let res: Awaited<ReturnType<FetchLike>>;
            try {
                res = await this.fetchImpl(address, { method: 'GET', headers, signal: controller.signal });
                noteDiscordAnswer(address, init, res, scope);
            } finally {
                admitted.slot.release();
            }
            if (res.status === 401) return { kind: 'rejected' };
            if (!res.ok) return { kind: 'failed' };
            const body = (await res.json()) as { url?: unknown; session_start_limit?: { remaining?: unknown; reset_after?: unknown } } | null;
            const remaining = body?.session_start_limit?.remaining;
            if (!isDiscordGatewayUrl(body?.url) || typeof remaining !== 'number' || !Number.isFinite(remaining)) return { kind: 'failed' };
            const resetAfter = body?.session_start_limit?.reset_after;
            return { kind: 'ok', url: body.url as string, remaining, resetAfterMs: typeof resetAfter === 'number' && Number.isFinite(resetAfter) ? resetAfter : null };
        } catch {
            // Fixed words only: a thrown fetch error can carry the request.
            log.warn('gateway/bot could not be read', { organizationId: this.organizationId });
            return { kind: 'failed' };
        } finally {
            clearTimeout(timer);
        }
    }

    private async identifyOrResume(gen: number): Promise<void> {
        const token = await this.readToken();
        if (gen !== this.generation || this.phase === 'stopped') return;
        if (!token) {
            this.drop(RESUME_CLOSE);
            return this.scheduleReconnect();
        }
        if (this.resuming && this.sessionId !== null) {
            this.send(JSON.stringify({ op: 6, d: { token, session_id: this.sessionId, seq: this.seq } }));
        } else {
            this.send(JSON.stringify({
                op: 2,
                d: {
                    token,
                    intents: GATEWAY_INTENTS,
                    properties: { os: 'linux', browser: 'myrsi', device: 'myrsi' },
                    large_threshold: GATEWAY_LARGE_THRESHOLD,
                    compress: false,
                },
            }));
        }
    }

    // ── Receiving ─────────────────────────────────────────────────────────────────────────────

    private onMessage(gen: number, raw: unknown): void {
        try {
            if (gen !== this.generation || this.phase === 'stopped' || typeof raw !== 'string') return;
            const p = JSON.parse(raw) as Payload;
            if (typeof p.s === 'number' && Number.isFinite(p.s)) this.seq = p.s;
            switch (p.op) {
                case 10: {
                    const interval = (p.d as { heartbeat_interval?: unknown } | null)?.heartbeat_interval;
                    if (typeof interval !== 'number' || !Number.isFinite(interval) || interval < 1_000 || interval > 600_000) {
                        this.drop(RESUME_CLOSE);
                        return this.scheduleReconnect();
                    }
                    this.startHeartbeat(gen, interval);
                    void this.identifyOrResume(gen).catch((e) => log.warn('identify failed', { organizationId: this.organizationId, err: errName(e) }));
                    return;
                }
                case 11:
                    this.ackPending = false;
                    return;
                case 1:
                    this.sendHeartbeat();
                    return;
                case 7:
                    this.drop(RESUME_CLOSE);
                    return this.scheduleReconnect();
                case 9: {
                    if (p.d !== true) this.forgetSession();
                    this.drop(RESUME_CLOSE);
                    // Discord asks for a pause of 1 to 5 s before the next identify.
                    return this.scheduleReconnect(1_000 + Math.floor(this.random() * 4_000));
                }
                case 0:
                    return this.onDispatch(typeof p.t === 'string' ? p.t : '', p.d);
                default:
                    return;
            }
        } catch (e) {
            log.warn('a gateway message could not be handled', { organizationId: this.organizationId, err: errName(e) });
        }
    }

    private onDispatch(name: string, data: unknown): void {
        if (!data || typeof data !== 'object') return;
        const d = data as Record<string, unknown>;
        if (name === 'READY') {
            this.sessionId = typeof d.session_id === 'string' && d.session_id.length > 0 && d.session_id.length <= 128 ? d.session_id : null;
            // A resume host that is not Discord's gateway is refused: the next connect identifies afresh through /gateway/bot.
            this.resumeUrl = isDiscordGatewayUrl(d.resume_gateway_url) ? d.resume_gateway_url : null;
            if (this.resumeUrl === null && d.resume_gateway_url !== undefined) log.warn('a resume host that is not Discord was refused', { organizationId: this.organizationId });
            const user = d.user as { id?: unknown } | null | undefined;
            this.botUserId = typeof user?.id === 'string' && /^[0-9]{17,20}$/.test(user.id) ? user.id : null;
            this.session = 'fresh';
            this.markLive();
            this.callHook(() => this.hooks.onSession?.('fresh', this.botUserId));
            return;
        }
        if (name === 'RESUMED') {
            this.session = 'resumed';
            this.markLive();
            this.callHook(() => this.hooks.onSession?.('resumed', this.botUserId));
            return;
        }
        if (!FORWARDED.has(name)) return;
        // Another guild's event never reaches a handler.
        const guild = name === 'GUILD_CREATE' || name === 'GUILD_DELETE' ? d.id : d.guild_id;
        if (guild !== this.guildId) return;
        // Between our RESUME and Discord's RESUMED every event is a replay of what was missed (Discord's order), never a live one.
        const replayed = this.resuming && this.phase !== 'live';
        const event: GatewayDispatch = { name: name as GatewayEventName, data: d, session: this.session, ...(replayed ? { replayed: true } : {}) };
        this.callHook(() => this.hooks.onDispatch?.(event));
    }

    private onClose(gen: number, code: number | null): void {
        try {
            if (gen !== this.generation) return;
            this.ws = null;
            this.clearHeartbeat();
            this.lastCloseCode = code;
            if (this.phase === 'stopped') return;
            if (code !== null && FATAL_CLOSE_CODES.has(code)) return this.stopFatal(code);
            if (code !== null && NO_RESUME_CLOSE_CODES.has(code)) this.forgetSession();
            this.scheduleReconnect();
        } catch (e) {
            log.warn('a gateway close could not be handled', { organizationId: this.organizationId, err: errName(e) });
        }
    }

    // ── Heartbeat ─────────────────────────────────────────────────────────────────────────────

    private startHeartbeat(gen: number, interval: number): void {
        this.clearHeartbeat();
        this.ackPending = false;
        const beat = (): void => {
            try {
                if (gen !== this.generation) return;
                if (this.ackPending) {
                    // No ACK since the last beat: a zombie connection. Close it and resume.
                    log.info('heartbeat not acknowledged: resuming', { organizationId: this.organizationId });
                    this.drop(RESUME_CLOSE);
                    this.scheduleReconnect();
                    return;
                }
                this.sendHeartbeat();
            } catch (e) {
                log.warn('heartbeat failed', { organizationId: this.organizationId, err: errName(e) });
            }
        };
        // The first beat at interval × jitter, so a fleet of sockets never beats together.
        this.firstBeatTimer = setTimeout(() => {
            this.firstBeatTimer = null;
            beat();
            if (gen === this.generation && this.ws) this.heartbeatTimer = setInterval(beat, interval);
        }, Math.floor(interval * this.random()));
    }

    private sendHeartbeat(): void {
        this.ackPending = true;
        this.send(JSON.stringify({ op: 1, d: this.seq }));
    }

    // ── Plumbing ──────────────────────────────────────────────────────────────────────────────

    private send(data: string): void {
        const ws = this.ws;
        if (!ws || ws.readyState !== 1) return;
        try { ws.send(data); } catch (e) { log.warn('gateway send failed', { organizationId: this.organizationId, err: errName(e) }); }
    }

    /** Closes the current socket ourselves. Its own close event is ignored (the generation moved). */
    private drop(code: number): void {
        this.clearHeartbeat();
        const ws = this.ws;
        this.ws = null;
        this.generation++;
        if (!ws) return;
        try { ws.close(code); } catch { /* already closed */ }
    }

    /** No READY or RESUMED within HANDSHAKE_TIMEOUT_MS of dialling: this connection is dropped and dialled again (the session kept). */
    private armHandshake(gen: number): void {
        this.clearHandshake();
        this.handshakeTimer = setTimeout(() => {
            this.handshakeTimer = null;
            try {
                if (gen !== this.generation || this.phase !== 'connecting') return;
                log.info('the gateway did not finish its handshake in time: dialling again', { organizationId: this.organizationId });
                this.drop(RESUME_CLOSE);
                this.scheduleReconnect();
            } catch (e) {
                log.warn('a handshake timeout could not be handled', { organizationId: this.organizationId, err: errName(e) });
            }
        }, HANDSHAKE_TIMEOUT_MS);
    }

    private clearHandshake(): void {
        if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
        this.handshakeTimer = null;
    }

    private scheduleReconnect(extraDelayMs = 0): void {
        if (this.phase === 'stopped') return;
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        // Jittered by a quarter either way, so a fleet of sockets dropped together never dials back together.
        const base = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** this.attempt);
        const delay = Math.min(BACKOFF_MAX_MS, Math.round(base * (0.75 + this.random() * 0.5)) + extraDelayMs);
        this.attempt = Math.min(this.attempt + 1, 10);
        this.reconnects++;
        this.phase = 'waiting';
        this.emit();
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            void this.connect();
        }, delay);
    }

    private stopFatal(code: number): void {
        this.lastCloseCode = code;
        log.warn('Discord refused the bot: the socket stops for good', { organizationId: this.organizationId, code });
        this.stop('token_rejected');
    }

    private isStopped(): boolean {
        return this.phase === 'stopped';
    }

    private markLive(): void {
        this.clearHandshake();
        this.attempt = 0;
        this.setPhase('live');
    }

    private forgetSession(): void {
        this.sessionId = null;
        this.resumeUrl = null;
        this.seq = null;
    }

    private setPhase(phase: GatewayPhase): void {
        if (this.phase === 'stopped') return;
        this.phase = phase;
        this.emit();
    }

    private emit(): void {
        try { this.onStatus(this.status()); } catch (e) { log.warn('gateway status listener failed', { organizationId: this.organizationId, err: errName(e) }); }
    }

    private callHook(run: () => void | Promise<void> | undefined): void {
        try {
            const out = run();
            if (out && typeof (out as Promise<void>).catch === 'function') {
                (out as Promise<void>).catch((e) => log.warn('a gateway handler failed', { organizationId: this.organizationId, err: errName(e) }));
            }
        } catch (e) {
            log.warn('a gateway handler failed', { organizationId: this.organizationId, err: errName(e) });
        }
    }

    private clearHeartbeat(): void {
        if (this.firstBeatTimer) clearTimeout(this.firstBeatTimer);
        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        this.firstBeatTimer = null;
        this.heartbeatTimer = null;
        this.ackPending = false;
    }

    private clearTimers(): void {
        this.clearHeartbeat();
        this.clearHandshake();
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
    }
}
