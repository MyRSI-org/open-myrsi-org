// =============================================================================
// The Discord gateway supervisor: `discord_gateway` in CRON_JOBS, every minute
// =============================================================================
// One process holds every org's socket, under a lease HELD for 90 s (lib/cronLock.ts holdCronLease, fails closed), or holds none:
//   - the close closes every socket and writes nothing, not even the lease.
//   - a lease lost or unreadable closes every socket, and so does a lease not renewed in time (the watchdog); these write nothing, and
//     the voice rows stay for the next holder's snapshot to replace (the board stops reading them 90 s after the last heartbeat);
//   - the platform switch `platform_settings.discord_gateway_enabled` (absent means on), read only from a FRESH settings read: a degraded
//     read serves defaults with no key, so it opens nothing new and keeps what is open (off stays off, on is not assumed). Off marks
//     every open org unseen (markGatewayUnseen) and then closes it, so the board says Unavailable, never an empty channel;
//   - otherwise each enabled link has a socket (token_rejected excepted, until Turn on writes the row afresh) and nothing else does;
//     a link that moved to another application or guild is closed and opened again. New sockets connect one a second.
// An org is SEEN while its socket is live and its hooks say the picture is whole (voiceState.ts: this session's snapshot written). The row is written
// live the moment it is seen (the hooks tell, or a live socket with hooks that do not track it), and again whenever the row says otherwise (Check
// again writes connecting over a live socket); the guild gone marks it unseen at once. Then one heartbeat statement a minute for every SEEN org; a
// reconnect count or close code only when it moved; a link not seen and with no heartbeat for 90 s marked unavailable with its voice rows deleted, and
// not sent again while it has nothing left to change (no state the mark moves, no voice write since it landed, sent again every 15 minutes whatever);
// a link not seen for 15 minutes told once (claim-first on told_lost_at), token_rejected and url_lost told at once; each link's application read every
// 6 h, staggered, for url_lost. Shutdown marks every open org unseen before it gives the lease back. Turn off closes that org's socket here at once
// (registry.ts). Every step runs in try/catch: nothing here can take the process. One org's link writes run one at a time, in order. The links are
// listed again every LINK_RELIST_MS, not every minute: sooner when this server wrote a link row (Turn on, Check again, Turn off, an org deleted:
// registry.ts pokeGatewayLinks), when this process wrote one itself, on taking the lease, after a failed listing and when the switch turns on. A link
// changed outside this server may wait up to LINK_RELIST_MS. The stale mark and the link-lost notice act only on a listing read in the same tick: a
// held one that would act is listed again first, so neither is ever sent from an old heartbeat. The heartbeat is still stamped every minute.

import { GatewaySocket, type FetchLike, type GatewayHooks, type GatewayStatus, type WebSocketFactory } from './socket.js';
import { setGatewayCloser, setGatewayLinksPoker } from './registry.js';
import { staleMarkMoves } from './linkStates.js';
import type { GatewayLink } from '../db/mappers.js';
import type { GatewayStatePatch, LinkLostReason } from '../db/commsDiscord.js';
import { maintenancePhase } from '../maintenanceWindow.js';
import { CRON_JOBS } from '../cronJobs.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'lib.discordGateway.supervisor' });

/**
 * What a log line may say about a thrown error: the store's own "fn: CODE" words (lib/db/commsDiscord.ts), else the class name only. A hook's
 * or Discord's error can quote a Discord id, a URL or a header.
 */
const errText = (e: unknown): string => (e instanceof Error ? (/^[A-Za-z]+: [A-Za-z0-9 ]{1,40}$/.test(e.message) ? e.message : e.name) : typeof e);

export const GATEWAY_JOB = 'discord_gateway' as const;
const HOLD_SECONDS = CRON_JOBS.discord_gateway.holdSeconds;
/**
 * How long a held lease is trusted, counted from when it was ASKED for: the lease runs to the ask's time plus HOLD_SECONDS, so an answer
 * that came late has less of it left. The watchdog closes every socket at the ask plus this, and an answer that lands past it is not held.
 */
export const LEASE_TRUST_MS = Math.max(1_000, HOLD_SECONDS * 1000 - 10_000);
/** A link with no heartbeat for this long reads unavailable whatever its rows say. */
export const STALE_MS = 90_000;
/**
 * How long a listing of the links is acted on. This server's own link writes poke a listing at the next tick (registry.ts), and so does
 * every write of this process's own.
 */
export const LINK_RELIST_MS = 5 * 60_000;
/** Down this long before its people are told: a deploy hands over well inside it, so it tells nobody. */
export const LINK_LOST_AFTER_MS = 15 * 60_000;
export const URL_CHECK_EVERY_MS = 6 * 60 * 60_000;
/**
 * A stale mark with nothing left to change is not sent again, but past this long it is, whatever: the backstop for a write of the rows this
 * process is never told of (another holder's write that lands late, a hand-made row), so a stale link's rows never stand for good.
 */
export const STALE_REMARK_EVERY_MS = 15 * 60_000;
const URL_RETRY_MS = 10 * 60_000;
const URL_CHECKS_PER_TICK = 3;
const CONNECT_EVERY_MS = 1_000;
const FATAL_HOLD_OFF_MS = 60 * 60_000;
/** The worker's own states; it never writes over token_rejected or url_lost. */
const WORKER_STATES: ReadonlySet<string> = new Set(['connecting', 'live', 'unavailable']);
/** States the board reads as seen while the heartbeat is fresh (lib/db/commsDiscord.ts readBoardDiscord). */
const SEEN_STATES: ReadonlySet<string> = new Set(['live', 'url_lost']);
/** How long a stop for good waits on a link write already out before it marks the org unseen. */
const WRITES_SETTLE_MS = 2_000;

/** `discord_gateway_enabled`: absent means on, and so does true; anything else is the operator's off. */
export function gatewaySwitchOn(settings: Record<string, unknown> | null | undefined): boolean {
    const v = settings?.discord_gateway_enabled;
    return v === undefined || v === null || v === true;
}

type ApplicationRead = { ok: true; value: { id: string; interactionsUrl: string | null } } | { ok: false; status: number | null };

export interface SupervisorDeps {
    holdLease(job: string, seconds: number): Promise<boolean>;
    releaseLease(job: string): Promise<void>;
    /** The platform settings, and whether they were read fresh (a degraded read serves defaults: `readGatewaySettings`). */
    readSettings(): Promise<{ settings: Record<string, unknown>; fresh: boolean }>;
    listLinks(): Promise<GatewayLink[]>;
    stampHeartbeats(organizationIds: readonly string[], atIso: string): Promise<void>;
    writeState(organizationId: string, patch: GatewayStatePatch, atIso: string): Promise<void>;
    enterFault(organizationId: string, state: 'token_rejected' | 'url_lost', atIso: string, closeCode?: number | null): Promise<boolean>;
    markStale(organizationIds: readonly string[]): Promise<void>;
    /** markGatewayUnseen: the board reads these orgs Unavailable at once. */
    markUnseen(organizationIds: readonly string[]): Promise<void>;
    claimLinkLost(organizationId: string, atIso: string): Promise<boolean>;
    notifyLinkLost(organizationId: string, reason: LinkLostReason): Promise<void>;
    /** getOrgSecret(org, 'DISCORD_BOT_TOKEN'), read at each use and held nowhere. */
    readToken(organizationId: string): Promise<string | null>;
    readApplication(botToken: string): Promise<ApplicationRead>;
    interactionsAddress(organizationId: string): string | null;
    /**
     * `onSight`: the hooks tell this when the org's picture turns whole (true) or the guild goes (false). `onRows`: they tell this after
     * every write to the org's voice rows (landed or not), so the stale mark is sent again.
     */
    hooksFor(organizationId: string, onSight: (seeing: boolean) => void, isUp?: () => boolean, onRows?: () => void): GatewayHooks | undefined;
    openSocket?: WebSocketFactory;
    fetch?: FetchLike;
    now(): number;
    random(): number;
}

interface Entry {
    socket: GatewaySocket;
    /** The hooks' `seeing`, or null when they do not track it (a live socket is then enough). */
    sight: (() => boolean) | null;
    applicationId: string;
    guildId: string;
    /** What this process last wrote for the org ('unseen': markGatewayUnseen); undefined until written, or when the row says otherwise. */
    writtenState: 'live' | 'unavailable' | 'unseen' | undefined;
    writtenReconnects: number;
    writtenCloseCode: number | null;
    openedAtMs: number;
    /** The org's link writes, one at a time and in order. */
    writes: Promise<void>;
    /** The hooks' `rowsTouched`: the org's voice rows were changed by a writer other than the hooks themselves. */
    touched: (() => void) | null;
}

export interface GatewaySupervisor {
    tick(): Promise<void>;
    /** Turn off, in this process: that org's socket closes now. */
    closeOrg(organizationId: string): void;
    /** gracefulShutdown: every socket closed, the lease given back. */
    shutdown(): Promise<void>;
    /** This server wrote a link row (registry.ts pokeGatewayLinks): the next tick lists the links again. */
    linksChanged(): void;
    /** For tests and the memory note: what this process holds. */
    snapshot(): { holding: boolean; sockets: Array<{ organizationId: string; status: GatewayStatus }>; queued: string[] };
}

export function createGatewaySupervisor(deps: SupervisorDeps): GatewaySupervisor {
    const entries = new Map<string, Entry>();
    /** Fatal and budget stops wait here, unless Turn on writes the row afresh (its updated_at moves). */
    const holdOff = new Map<string, { untilMs: number; updatedAt: string }>();
    const urlCheckAt = new Map<string, number>();
    /** Each org's updated_at as last read, so a hold-off ends when Turn on or Check again writes the row afresh. */
    const lastUpdatedAt = new Map<string, string>();
    const queue: string[] = [];
    const pending = new Map<string, GatewayLink>();
    let holding = false;
    /** When this process began holding the lease: nobody is told a link is down until this process itself could not reach it for 15 minutes. */
    let holdingSince: number | null = null;
    let watchdog: ReturnType<typeof setTimeout> | null = null;
    let drainTimer: ReturnType<typeof setTimeout> | null = null;
    let running = false;
    /** shutdown() ran: no tick runs again, and a tick already out stops at its next step. */
    let stopped = false;
    /** The tick may go on writing: this process still holds the lease and has not been shut down. */
    const still = (): boolean => holding && !stopped;
    /** The operator's switch as the last FRESH settings read said; null until one has. */
    let lastSwitch: boolean | null = null;
    /** Per org, how many times this process opened a socket or wrote its voice rows: a stale mark that landed is good until it moves. */
    const voiceWrites = new Map<string, number>();
    /**
     * Per org, `voiceWrites` when its stale mark last landed, and when it was sent. While it still matches, the link is in no state the
     * mark moves and STALE_REMARK_EVERY_MS has not passed, the mark has nothing left to change (the state stays, the rows are gone) and is
     * not sent. A takeover forgets every one.
     */
    const staleSwept = new Map<string, { writes: number; atMs: number }>();
    /** Each org's updated_at as the last list read it, to tell a row written afresh (Turn on, Check again, Turn off and on elsewhere). */
    const rowWrittenAt = new Map<string, string>();
    /** The links as last listed, and when (LINK_RELIST_MS); null until listed, and after a failed listing. */
    let listed: { links: GatewayLink[]; atMs: number } | null = null;
    /** List again at the next tick: a link row was written by this server or this process since the listing held. */
    let relist = true;
    /** Whether the switch read on at the last tick (it turning on lists again). */
    let lastOn: boolean | null = null;

    /**
     * This process's writes of link rows: each makes the held listing old for that org, so the next tick lists again (set once the write
     * has settled, landed or not, so the listing that follows sees it).
     */
    const rowWrite = <A extends unknown[], R>(write: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
        try {
            return await write(...args);
        } finally {
            relist = true;
        }
    };
    const writeState = rowWrite((...a: Parameters<SupervisorDeps['writeState']>) => deps.writeState(...a));
    const enterFault = rowWrite((...a: Parameters<SupervisorDeps['enterFault']>) => deps.enterFault(...a));
    const markStale = rowWrite((...a: Parameters<SupervisorDeps['markStale']>) => deps.markStale(...a));
    const markUnseen = rowWrite((...a: Parameters<SupervisorDeps['markUnseen']>) => deps.markUnseen(...a));
    const claimLinkLost = rowWrite((...a: Parameters<SupervisorDeps['claimLinkLost']>) => deps.claimLinkLost(...a));

    const iso = (ms: number) => new Date(ms).toISOString();

    const touchVoice = (organizationId: string): void => {
        voiceWrites.set(organizationId, (voiceWrites.get(organizationId) ?? 0) + 1);
    };

    /** Someone else changed the org's voice rows: the socket's tracker no longer knows what the table holds, and reads it again. */
    const tellRowsTouched = (organizationId: string): void => {
        const touched = entries.get(organizationId)?.touched;
        if (!touched) return;
        try { touched(); } catch (e) { log.warn('the voice tracker could not be told its rows changed', { organizationId, err: errText(e) }); }
    };

    const background = (what: string, organizationId: string, run: () => Promise<unknown>): void => {
        void run().catch((e) => log.warn(`${what} failed`, { organizationId, err: errText(e) }));
    };

    /** Seen: the socket live and, where the hooks track it, this session's picture written. */
    const sees = (entry: Entry): boolean => entry.socket.status().phase === 'live' && (entry.sight === null || entry.sight());
    const isSeen = (organizationId: string): boolean => {
        const entry = entries.get(organizationId);
        return entry !== undefined && sees(entry);
    };

    /** One org's link write, after any already out, and only while this process still holds that socket and the lease. */
    function serial(organizationId: string, entry: Entry, write: () => Promise<void>): Promise<void> {
        const run = entry.writes.then(async () => {
            if (!holding || entries.get(organizationId) !== entry) return;
            await write();
        });
        entry.writes = run.catch((e) => log.warn('a gateway state could not be written', { organizationId, err: errText(e) }));
        return entry.writes;
    }

    /** Live as soon as it is seen: the board need not wait for the minute, and a takeover is back at once. */
    function writeLive(organizationId: string, entry: Entry): void {
        void serial(organizationId, entry, async () => {
            if (!sees(entry)) return;
            await writeState(organizationId, { state: 'live' }, iso(deps.now()));
            entry.writtenState = 'live';
        });
    }

    /** The guild gone from a live socket: Unavailable at once, never the empty channel the deleted rows would draw. */
    function writeUnseen(organizationId: string, entry: Entry): void {
        void serial(organizationId, entry, async () => {
            if (sees(entry)) return;
            await markUnseen([organizationId]);
            entry.writtenState = 'unseen';
        });
    }

    function stopSocket(organizationId: string, entry: Entry, why: 'asked' | 'released'): void {
        try { entry.socket.stop(why); } catch (e) { log.warn('a socket did not stop cleanly', { organizationId, err: errText(e) }); }
    }

    function closeOrg(organizationId: string, why: 'asked' | 'released' = 'asked'): void {
        pending.delete(organizationId);
        const at = queue.indexOf(organizationId);
        if (at >= 0) queue.splice(at, 1);
        const entry = entries.get(organizationId);
        if (!entry) return;
        entries.delete(organizationId);
        stopSocket(organizationId, entry, why);
    }

    function dropQueue(): void {
        queue.length = 0;
        pending.clear();
        if (drainTimer) clearTimeout(drainTimer);
        drainTimer = null;
    }

    /** The lease, the close or an unread setting took the sockets: nothing is written, the rows stay for the next holder. */
    function closeAll(why: string): void {
        if (entries.size > 0) log.info('every gateway socket closes', { why, sockets: entries.size });
        for (const organizationId of [...entries.keys()]) closeOrg(organizationId, 'released');
        dropQueue();
    }

    /**
     * A stop for good while this process still holds the lease (the switch off, shutdown): every open org is marked unseen FIRST, so the
     * board says Unavailable rather than the empty channel the deleted rows would draw; then the sockets stop and the rows go.
     */
    async function closeAllUnseen(why: string): Promise<void> {
        const leaving = [...entries];
        // Out of the map first: no write of theirs starts after this.
        entries.clear();
        dropQueue();
        if (leaving.length === 0) return;
        log.info('every gateway socket closes', { why, sockets: leaving.length });
        let settle: ReturnType<typeof setTimeout> | null = null;
        await Promise.race([
            Promise.all(leaving.map(([, entry]) => entry.writes)),
            new Promise<void>((resolve) => { settle = setTimeout(resolve, WRITES_SETTLE_MS); (settle as { unref?: () => void }).unref?.(); }),
        ]);
        if (settle) clearTimeout(settle);
        let marked = true;
        try {
            await markUnseen(leaving.map(([organizationId]) => organizationId));
        } catch (e) {
            marked = false;
            log.warn('the gateway links could not be marked unseen', { sockets: leaving.length, err: errText(e) });
        }
        // Unmarked, the rows read live for up to 90 s: deleting them would draw a live "Nobody on it".
        for (const [organizationId, entry] of leaving) stopSocket(organizationId, entry, marked ? 'asked' : 'released');
    }

    function setHolding(held: boolean, askedAtMs: number = deps.now()): void {
        // A takeover: another holder may have written any org's voice rows meanwhile, so every stale mark is sent again once, and the
        // links are listed again.
        if (held && !holding) staleSwept.clear();
        if (held && !holding) relist = true;
        if (held && !holding) holdingSince = deps.now();
        if (!held) holdingSince = null;
        holding = held;
        if (watchdog) clearTimeout(watchdog);
        watchdog = null;
        if (!held) return;
        // A tick that comes late must not leave sockets open past the lease another process may now take: counted from the ask, which
        // is when the lease's own clock started, never from the answer.
        watchdog = setTimeout(() => {
            watchdog = null;
            log.warn('the gateway lease was not renewed in time: every socket closes');
            holding = false;
            holdingSince = null;
            closeAll('lease expired');
        }, Math.max(0, askedAtMs + LEASE_TRUST_MS - deps.now()));
        (watchdog as { unref?: () => void }).unref?.();
    }

    function onSight(organizationId: string, socket: GatewaySocket, seeing: boolean): void {
        const entry = entries.get(organizationId);
        if (!entry || entry.socket !== socket) return;
        if (seeing) writeLive(organizationId, entry);
        else writeUnseen(organizationId, entry);
    }

    function onSocketStatus(organizationId: string, socket: GatewaySocket, status: GatewayStatus): void {
        const entry = entries.get(organizationId);
        // A stop this supervisor asked for removed the entry first.
        if (!entry || entry.socket !== socket) return;
        // Hooks that do not track the picture: the socket going live is the org seen.
        if (status.phase === 'live' && entry.sight === null) writeLive(organizationId, entry);
        if (status.phase !== 'stopped') return;
        entries.delete(organizationId);
        const updatedAt = lastUpdatedAt.get(organizationId) ?? '';
        const now = deps.now();
        if (status.stoppedFor === 'token_rejected') {
            holdOff.set(organizationId, { untilMs: now + FATAL_HOLD_OFF_MS, updatedAt });
            if (!holding) return;
            background('token_rejected', organizationId, async () => {
                if (await enterFault(organizationId, 'token_rejected', iso(now), status.lastCloseCode)) await deps.notifyLinkLost(organizationId, 'token_rejected');
            });
        } else if (status.stoppedFor === 'budget') {
            const wait = Math.min(Math.max(status.budgetResetMs ?? FATAL_HOLD_OFF_MS, 60_000), 24 * 60 * 60_000);
            holdOff.set(organizationId, { untilMs: now + wait, updatedAt });
            if (!holding) return;
            background('budget stop', organizationId, () => writeState(organizationId, { state: 'unavailable' }, iso(now)));
        }
    }

    function openSocket(link: GatewayLink): void {
        const organizationId = link.organizationId;
        let socket: GatewaySocket | null = null;
        // A socket here may write the org's voice rows from now on: its stale mark is sent again when it is due.
        touchVoice(organizationId);
        const hooks = deps.hooksFor(
            organizationId,
            (seeing) => { if (socket) onSight(organizationId, socket, seeing); },
            () => socket !== null && socket.status().phase === 'live',
            () => touchVoice(organizationId),
        );
        const seeing = hooks?.seeing;
        const rowsTouched = hooks?.rowsTouched;
        socket = new GatewaySocket({
            organizationId,
            guildId: link.guildId,
            readToken: () => deps.readToken(organizationId),
            hooks,
            onStatus: (status) => { if (socket) onSocketStatus(organizationId, socket, status); },
            openSocket: deps.openSocket,
            fetch: deps.fetch,
            random: deps.random,
        });
        entries.set(organizationId, {
            socket,
            sight: typeof seeing === 'function' ? () => seeing.call(hooks) : null,
            applicationId: link.applicationId,
            guildId: link.guildId,
            writtenState: undefined,
            writtenReconnects: 0,
            writtenCloseCode: null,
            openedAtMs: deps.now(),
            writes: Promise.resolve(),
            touched: typeof rowsTouched === 'function' ? () => rowsTouched.call(hooks) : null,
        });
        socket.start();
    }

    /** One connect a second, so a boot with many orgs never opens them together. */
    function drain(): void {
        drainTimer = null;
        try {
            const organizationId = queue.shift();
            if (organizationId === undefined) return;
            const link = pending.get(organizationId);
            pending.delete(organizationId);
            if (holding && link && !entries.has(organizationId)) openSocket(link);
        } catch (e) {
            log.warn('a gateway connect could not start', { err: errText(e) });
        }
        if (queue.length > 0) {
            drainTimer = setTimeout(drain, CONNECT_EVERY_MS);
            (drainTimer as { unref?: () => void }).unref?.();
        }
    }

    function enqueue(link: GatewayLink): void {
        pending.set(link.organizationId, link);
        if (queue.includes(link.organizationId)) return;
        queue.push(link.organizationId);
        if (!drainTimer) {
            drainTimer = setTimeout(drain, queue.length === 1 && entries.size === 0 ? 0 : CONNECT_EVERY_MS);
            (drainTimer as { unref?: () => void }).unref?.();
        }
    }

    function reconcile(links: GatewayLink[], now: number): void {
        const wanted = new Map<string, GatewayLink>();
        for (const link of links) {
            lastUpdatedAt.set(link.organizationId, link.updatedAt);
            if (link.state !== 'token_rejected') wanted.set(link.organizationId, link);
        }
        for (const [organizationId, entry] of [...entries]) {
            const link = wanted.get(organizationId);
            if (!link || link.applicationId !== entry.applicationId || link.guildId !== entry.guildId) closeOrg(organizationId);
        }
        for (const organizationId of [...pending.keys()]) if (!wanted.has(organizationId)) closeOrg(organizationId);
        for (const [organizationId, link] of wanted) {
            if (entries.has(organizationId)) continue;
            const held = holdOff.get(organizationId);
            if (held && held.untilMs > now && held.updatedAt === link.updatedAt) continue;
            holdOff.delete(organizationId);
            enqueue(link);
        }
    }

    async function writeHeartbeats(links: GatewayLink[] | null, now: number): Promise<void> {
        const rowState = new Map((links ?? []).map((l) => [l.organizationId, l.state]));
        for (const [organizationId, entry] of [...entries]) {
            await serial(organizationId, entry, async () => {
                const status = entry.socket.status();
                // The row says it is not seen though this process wrote live (Check again writes connecting over a live socket, or a
                // stale mark landed): written again, not trusted from memory.
                const said = rowState.get(organizationId);
                if (entry.writtenState === 'live' && said !== undefined && !SEEN_STATES.has(said)) entry.writtenState = undefined;
                if (status.phase !== 'live' && entry.writtenState === 'live') entry.writtenState = undefined;
                const patch: GatewayStatePatch = {};
                if (sees(entry) && entry.writtenState !== 'live') patch.state = 'live';
                if (status.reconnects !== entry.writtenReconnects) patch.reconnects = status.reconnects;
                if (status.lastCloseCode !== entry.writtenCloseCode) patch.lastCloseCode = status.lastCloseCode;
                if (Object.keys(patch).length === 0) return;
                await writeState(organizationId, patch, iso(now));
                if (patch.state) entry.writtenState = patch.state;
                entry.writtenReconnects = status.reconnects;
                entry.writtenCloseCode = status.lastCloseCode;
            });
        }
        // The heartbeat is the board's word that the org is seen: never for a socket whose picture is not whole.
        const seen = [...entries].filter(([, entry]) => sees(entry)).map(([organizationId]) => organizationId);
        if (seen.length === 0) return;
        try {
            await deps.stampHeartbeats(seen, iso(now));
        } catch (e) {
            log.warn('the gateway heartbeat could not be written', { sockets: seen.length, err: errText(e) });
        }
    }

    /** The link's last sign of life: its heartbeat or a Turn on / Check again (the row written afresh), whichever came later. */
    const lastSign = (link: GatewayLink): number => {
        const beat = link.lastHeartbeatAt === null ? Number.NaN : Date.parse(link.lastHeartbeatAt);
        const written = Date.parse(link.updatedAt);
        return Math.max(Number.isFinite(beat) ? beat : Number.NEGATIVE_INFINITY, Number.isFinite(written) ? written : Number.NEGATIVE_INFINITY);
    };

    /** A socket this process is still opening is given the same 90 s: a takeover does not mark every link stale before it connects. */
    const opening = (organizationId: string, now: number): boolean => {
        const entry = entries.get(organizationId);
        return pending.has(organizationId) || (entry !== undefined && now - entry.openedAtMs < STALE_MS);
    };

    /**
     * The mark has nothing left to change: no state it moves (linkStates.ts), and no voice write, open or takeover since it last landed,
     * inside STALE_REMARK_EVERY_MS of its sending.
     */
    const staleMarkDone = (link: GatewayLink, now: number): boolean => {
        if (staleMarkMoves(link.state)) return false;
        const swept = staleSwept.get(link.organizationId);
        return swept !== undefined && swept.writes === (voiceWrites.get(link.organizationId) ?? 0) && now - swept.atMs < STALE_REMARK_EVERY_MS;
    };

    /** The links the stale mark would be sent for, judged on `links`. */
    const staleOf = (links: GatewayLink[], now: number): string[] => links
        .filter((l) => !isSeen(l.organizationId) && !opening(l.organizationId, now))
        .filter((l) => {
            const beat = l.lastHeartbeatAt === null ? Number.NEGATIVE_INFINITY : Date.parse(l.lastHeartbeatAt);
            return !(beat >= now - STALE_MS) && !(Date.parse(l.updatedAt) >= now - STALE_MS);
        })
        .filter((l) => !staleMarkDone(l, now))
        .map((l) => l.organizationId);

    async function sweepStale(links: GatewayLink[], now: number): Promise<void> {
        const stale = staleOf(links, now);
        if (stale.length === 0) return;
        // Counted before the mark is sent: a voice write that lands while it is out sends it again next minute.
        const writesAt = new Map(stale.map((organizationId) => [organizationId, voiceWrites.get(organizationId) ?? 0]));
        try {
            await markStale(stale);
            for (const [organizationId, n] of writesAt) if ((voiceWrites.get(organizationId) ?? 0) === n) staleSwept.set(organizationId, { writes: n, atMs: now });
        } catch (e) {
            log.warn('stale gateway links could not be marked', { links: stale.length, err: errText(e) });
        } finally {
            // Landed or not, the rows may be gone under a socket this process still holds.
            for (const organizationId of stale) tellRowsTouched(organizationId);
        }
    }

    /** A row written afresh (its updated_at moved: Turn on, Check again, or Turn off and on in another process, which deletes the rows). */
    function noteRowsWritten(links: GatewayLink[]): void {
        for (const link of links) {
            const before = rowWrittenAt.get(link.organizationId);
            rowWrittenAt.set(link.organizationId, link.updatedAt);
            if (before !== undefined && before !== link.updatedAt) tellRowsTouched(link.organizationId);
        }
    }

    /** Down since its last sign of life, but never before this process took the lease: a deploy or a takeover tells nobody. */
    const lostDue = (link: GatewayLink, now: number): boolean => {
        if (link.toldLostAt !== null || !WORKER_STATES.has(link.state) || isSeen(link.organizationId) || opening(link.organizationId, now)) return false;
        const since = Math.max(lastSign(link), holdingSince ?? now);
        return since < now - LINK_LOST_AFTER_MS;
    };

    async function tellLost(links: GatewayLink[], now: number): Promise<void> {
        for (const link of links) {
            if (!lostDue(link, now)) continue;
            try {
                if (await claimLinkLost(link.organizationId, iso(now))) await deps.notifyLinkLost(link.organizationId, 'down');
            } catch (e) {
                log.warn('a link lost claim failed', { organizationId: link.organizationId, err: errText(e) });
            }
        }
    }

    async function checkUrls(links: GatewayLink[], now: number): Promise<void> {
        let checks = 0;
        for (const link of links) {
            const organizationId = link.organizationId;
            if (link.state === 'token_rejected' || link.state === 'url_lost') continue;
            const due = urlCheckAt.get(organizationId);
            if (due === undefined) {
                // Staggered across the first six hours, so the orgs are never read together.
                urlCheckAt.set(organizationId, now + Math.floor(deps.random() * URL_CHECK_EVERY_MS));
                continue;
            }
            if (due > now || checks >= URL_CHECKS_PER_TICK) continue;
            checks++;
            try {
                const ours = deps.interactionsAddress(organizationId);
                const token = await deps.readToken(organizationId);
                if (!ours || !token) { urlCheckAt.set(organizationId, now + URL_RETRY_MS); continue; }
                const app = await deps.readApplication(token);
                if (!app.ok) { urlCheckAt.set(organizationId, now + URL_RETRY_MS); continue; }
                urlCheckAt.set(organizationId, now + URL_CHECK_EVERY_MS);
                if (app.value.id !== link.applicationId || app.value.interactionsUrl === ours) continue;
                log.warn('Discord no longer sends this org its commands', { organizationId });
                if (await enterFault(organizationId, 'url_lost', iso(now))) await deps.notifyLinkLost(organizationId, 'url_lost');
            } catch (e) {
                urlCheckAt.set(organizationId, now + URL_RETRY_MS);
                log.warn('the application check failed', { organizationId, err: errText(e) });
            }
        }
    }

    async function tickInner(): Promise<void> {
        const now = deps.now();
        let settings: Record<string, unknown>;
        let fresh: boolean;
        try {
            ({ settings, fresh } = await deps.readSettings());
        } catch (e) {
            log.warn('platform settings could not be read: every socket closes', { err: errText(e) });
            setHolding(false);
            closeAll('settings unread');
            return;
        }
        // The close holds every sweep, and taking the lease is a write: every socket closes and nothing is written.
        if (maintenancePhase(settings, now) === 'closed') {
            setHolding(false);
            closeAll('maintenance close');
            return;
        }
        const askedAt = deps.now();
        const held = await deps.holdLease(GATEWAY_JOB, HOLD_SECONDS).catch(() => false);
        if (stopped) {
            // Shut down while the lease was asked: nothing opens, and a lease just taken is given back.
            if (held) await deps.releaseLease(GATEWAY_JOB).catch(() => undefined);
            return;
        }
        // An answer that came past the trust window holds nothing: the lease it renewed is nearly out, and another worker may take it.
        if (!held || deps.now() - askedAt >= LEASE_TRUST_MS) {
            if (held) log.warn('the gateway lease was answered too late to trust: every socket closes');
            setHolding(false);
            closeAll(held ? 'lease answered late' : 'lease not held');
            return;
        }
        setHolding(true, askedAt);

        // The operator's switch from a fresh read only: a degraded read serves the defaults, which have no key and would read as on. Off
        // stays off; anything else is not known, so nothing new opens and what is open stays (as on a failed read of the links).
        if (fresh) lastSwitch = gatewaySwitchOn(settings);
        const on: boolean | null = fresh || lastSwitch === false ? lastSwitch : null;
        // The switch turning on reconciles from a listing of now, never one held from while it was off.
        if (on === true && lastOn !== true) relist = true;
        lastOn = on;

        // The links: listed again every LINK_RELIST_MS, or at once when a row was written since (this server's writes poke it, this
        // process's own set it), on taking the lease and after a failed listing.
        let listedNow = false;
        const listAgain = async (): Promise<GatewayLink[] | null> => {
            relist = false;
            try {
                const read = await deps.listLinks();
                listed = { links: read, atMs: deps.now() };
                listedNow = true;
                noteRowsWritten(read);
                return read;
            } catch (e) {
                // Nothing new starts on a read that failed; what is open stays until a read can say otherwise.
                listed = null;
                relist = true;
                log.warn('the bot links could not be read', { err: errText(e) });
                return null;
            }
        };
        let links: GatewayLink[] | null = relist || listed === null || !(now - listed.atMs < LINK_RELIST_MS) || now < listed.atMs
            ? await listAgain()
            : listed.links;
        // The watchdog or a shutdown may have taken the lease while the read was out: nothing below opens or writes.
        if (!still()) return;
        if (on === false) await closeAllUnseen('platform switch off');
        else if (on === null) log.warn('platform settings were not read fresh: no gateway socket opens or closes this minute');
        else if (links) reconcile(links, now);

        if (!still()) return;
        await writeHeartbeats(links, now);
        if (!links || !still()) return;
        // The stale mark and the link-lost notice act only on a listing of this tick: a held one that would send either is listed again
        // first (its heartbeats are as old as the listing), and what it then says is what is sent.
        const tellsLost = on === true && links.some((l) => lostDue(l, now));
        if (!listedNow && (staleOf(links, now).length > 0 || tellsLost)) {
            links = await listAgain();
            if (!links || !still()) return;
        }
        await sweepStale(links, now);
        // The operator's switch off is not an org's link lost, and an unknown switch may be off: nobody is told, nothing is checked.
        if (on !== true || !still()) return;
        await tellLost(links, now);
        if (!still()) return;
        await checkUrls(links, now);
    }

    return {
        async tick(): Promise<void> {
            if (running || stopped) return;
            running = true;
            try {
                await tickInner();
            } catch (e) {
                log.error('the gateway tick failed', { err: errText(e) });
            } finally {
                running = false;
            }
        },
        closeOrg,
        linksChanged(): void {
            relist = true;
        },
        async shutdown(): Promise<void> {
            stopped = true;
            const held = holding;
            setHolding(false);
            // Still under the lease: the board says Unavailable until the next holder's snapshot, never an empty channel. Without it,
            // nothing is written.
            if (held) await closeAllUnseen('shutdown');
            else closeAll('shutdown');
            if (held) await deps.releaseLease(GATEWAY_JOB).catch(() => undefined);
        },
        snapshot() {
            return {
                holding,
                sockets: [...entries].map(([organizationId, entry]) => ({ organizationId, status: entry.socket.status() })),
                queued: [...queue],
            };
        },
    };
}

// ── The process's one supervisor ─────────────────────────────────────────────────────────────

type HooksFactory = (organizationId: string, onSight: (seeing: boolean) => void, isUp?: () => boolean, onRows?: () => void) => GatewayHooks | undefined;
let hooksFactory: HooksFactory | null = null;

/** Builder 2's seam: one typed hook per org (voiceState.ts, reactions.ts). Set before the first tick; a socket takes the hooks it opened with. */
export function setGatewayHooks(factory: HooksFactory | null): void {
    hooksFactory = factory;
}

/**
 * The settings the supervisor acts on, and whether they were read fresh. getPlatformSettings never throws: on a failed or slow read it
 * serves the defaults, which carry no discord_gateway_enabled, so the origin is what tells the switch from its absence.
 */
export async function readGatewaySettings(): Promise<{ settings: Record<string, unknown>; fresh: boolean }> {
    const { getPlatformSettingsWithOrigin } = await import('../db/platform.js');
    const { settings, origin } = await getPlatformSettingsWithOrigin();
    return { settings, fresh: origin === 'fresh' };
}

let instance: GatewaySupervisor | null = null;

/** The supervisor server.ts schedules, built on first use from the real database, secrets and Discord. Turn off reaches it through registry.ts. */
export async function gatewaySupervisor(): Promise<GatewaySupervisor> {
    if (instance) return instance;
    const [cronLock, store, secrets, discord, link, carry] = await Promise.all([
        import('../cronLock.js'),
        import('../db/commsDiscord.js'),
        import('../secrets.js'),
        import('../discord.js'),
        import('../commsBot/link.js'),
        import('./carry.js'),
    ]);
    // What the sockets carry (voiceState.ts, reactions.ts), unless setGatewayHooks set others first.
    const carried = hooksFactory ? null : await carry.realGatewayHooks();
    if (instance) return instance;
    instance = createGatewaySupervisor({
        holdLease: (job, seconds) => cronLock.holdCronLease(job, seconds),
        releaseLease: (job) => cronLock.releaseCronLease(job),
        readSettings: () => readGatewaySettings(),
        listLinks: () => store.listEnabledGatewayLinks(),
        stampHeartbeats: (ids, at) => store.stampGatewayHeartbeats(ids, at),
        writeState: (org, patch, at) => store.writeGatewayState(org, patch, at),
        enterFault: (org, state, at, code) => store.enterGatewayFault(org, state, at, code ?? null),
        markStale: (ids) => store.markGatewayStale(ids),
        markUnseen: (ids) => store.markGatewayUnseen(ids),
        claimLinkLost: (org, at) => store.claimLinkLost(org, at),
        notifyLinkLost: (org, reason) => store.notifyLinkLost(org, reason),
        readToken: (org) => secrets.getOrgSecret(org, 'DISCORD_BOT_TOKEN'),
        readApplication: (token) => discord.readBotApplication(token),
        interactionsAddress: (org) => link.interactionsAddress(org),
        hooksFor: (org, onSight, isUp, onRows) => (hooksFactory ? hooksFactory(org, onSight, isUp, onRows) : carried?.(org, onSight, isUp, onRows)),
        now: () => Date.now(),
        random: () => Math.random(),
    });
    const supervisor = instance;
    setGatewayCloser((org) => supervisor.closeOrg(org));
    setGatewayLinksPoker(() => supervisor.linksChanged());
    return instance;
}
