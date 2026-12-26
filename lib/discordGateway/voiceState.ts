// =============================================================================
// Who is in Discord voice: the gateway's voice states into a per-org memory map, and rows for bound channels only
// =============================================================================
// GUILD_CREATE's `voice_states` replace the org's map (a snapshot); VOICE_STATE_UPDATE moves one person (a null channel is a leave). Bots are
// never kept, our own bot included. The socket already dropped every other guild's event; a field that is not a snowflake is dropped here.
// The map holds the whole guild's voice (user to channel), because a bind can come later; `comms_discord_voice` holds ONLY the people in a
// channel bound to a net (`readBindings`, read again every minute, so a new bind or an unbind lands within a minute). A linked member is
// written with their member id, anyone else with user_id NULL (the board shows them as a count). Writes are coalesced per org per second and
// run one at a time. Nothing is written until this session holds a snapshot (a fresh session starts with none; a resume keeps the one it had
// and writes it whole again, since the rows may have been deleted while it was down). The hooks' `seeing` is true once that snapshot's write
// landed, and the supervisor is told the moment it turns (`onSight`), so the row says live only over rows that are this session's. The guild
// gone (GUILD_DELETE, or an outage's GUILD_CREATE) drops the map, deletes the rows and tells the supervisor at once: the board says
// Unavailable, never an empty channel. Going down for good drops the map; 'asked' (Turn off, the switch, shutdown, a moved link, a fatal
// close) deletes the rows too, 'released' (the lease or the close took the socket) leaves them for the next holder's snapshot or its stale
// mark. A stale link's rows are deleted by the supervisor (markGatewayStale). Nothing here logs a Discord id. A pass reads only what can
// change its set: with nobody in the guild's voice at all the set is empty whatever is bound, so neither the bindings nor Discord's sight is
// read; and a set equal to what this process last made the table, with nothing else having touched the table since (a session, a resume, the
// guild gone, a failed write, the supervisor's `rowsTouched`), writes and reads nothing, but the table is read and made the set again at
// least every TABLE_CHECK_EVERY_MS whatever.

import type { GatewayDispatch, GatewayHooks, GatewaySession, GatewayStopReason } from './socket.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'lib.discordGateway.voiceState' });

const SNOWFLAKE = /^[0-9]{17,20}$/;
const isSnowflake = (v: unknown): v is string => typeof v === 'string' && SNOWFLAKE.test(v);
const errName = (e: unknown): string => (e instanceof Error ? e.name : typeof e);

/** Writes for one org at most once a second. */
export const VOICE_FLUSH_MS = 1_000;
/** The bound channels (and who is linked) read again this often, and the rows written afresh with them. */
export const BINDINGS_EVERY_MS = 60_000;
/**
 * A set unchanged since this process last made the table that set is not read or written again, but past this long it is, whatever
 * changed: the backstop for a writer the tracker is never told of.
 */
export const TABLE_CHECK_EVERY_MS = 5 * 60_000;
/** A guild's snapshot is read up to this many voice states; past it the rest are not kept (a guild that size is not ours to watch whole). */
export const VOICE_STATES_MAX = 25_000;

/** One person in a bound channel, as `comms_discord_voice` holds them. */
export interface VoiceRow {
    discordUserId: string;
    channelId: string;
    netId: string;
    userId: number | null;
}

export interface VoiceStateDeps {
    /** The org's Discord voice nets: channel id to net id. A failed read throws. */
    readBindings(organizationId: string): Promise<ReadonlyMap<string, string>>;
    /** Discord ids to member ids, linked, active members of THIS org only. A failed read throws. */
    resolveMembers(organizationId: string, discordUserIds: readonly string[]): Promise<ReadonlyMap<string, number>>;
    /**
     * The org's rows become exactly these. `logFrom` is this process's last picture written (a log line is a change from it), null when it
     * wrote none (then from the table); `joined` false for a session's first picture, which writes every `left` and no `joined`
     * (lib/db/commsDiscord.ts writeVoiceRows).
     */
    writeRows(
        organizationId: string,
        rows: readonly VoiceRow[],
        logFrom: ReadonlyMap<string, { channelId: string; userId: number | null }> | null,
        joined: boolean,
    ): Promise<void>;
    /** The org's rows, all of them, gone. */
    clearRows(organizationId: string): Promise<void>;
}

export interface VoiceTracker {
    /**
     * `onSight`: told true when this session's picture is first written, false when the guild is gone (the supervisor's own socket's).
     * `onRows`: told after every write of the org's rows, landed or not (the supervisor sends its stale mark again).
     */
    hooks(
        organizationId: string,
        onSight?: (seeing: boolean) => void,
        isUp?: () => boolean,
        onRows?: () => void,
    ): Required<Pick<GatewayHooks, 'onSession' | 'onDispatch' | 'onDown' | 'seeing' | 'rowsTouched'>>;
    /** For tests: one org's map as it stands, and runs any write that is due now. */
    peek(organizationId: string): ReadonlyMap<string, string> | null;
    flushNow(organizationId: string): Promise<void>;
}

interface OrgVoice {
    /** Discord user to voice channel, the whole guild. */
    where: Map<string, string>;
    botUserId: string | null;
    bindings: ReadonlyMap<string, string> | null;
    bindingsAtMs: number;
    /** Who is linked, read with the bindings and kept until the next read of them. */
    members: Map<string, number | null>;
    flushTimer: ReturnType<typeof setTimeout> | null;
    minuteTimer: ReturnType<typeof setInterval> | null;
    /** A write is running; `again` runs one more after it. */
    writing: Promise<void> | null;
    again: boolean;
    /** Bumped when the org goes down, a fresh session starts or the guild is gone, so a write already running writes nothing after it. */
    generation: number;
    /** This session holds a snapshot of the guild's voice (GUILD_CREATE). Until it does, nothing is written. */
    snapshot: boolean;
    /** That snapshot's rows were written: the picture is whole. */
    seeing: boolean;
    /**
     * The picture this process last wrote for the org, by Discord id; null until its first write lands. A fresh session, a resume and the
     * guild back all keep it: it is still what the table was made from, so whoever left in the gap gets their `left`.
     */
    logged: Map<string, { channelId: string; userId: number | null }> | null;
    /** This session's first picture is still to land: it writes no `joined`. */
    firstPicture: boolean;
    /** The guild went: the org's rows are to be deleted by the next write. */
    clearPending: boolean;
    /** The current socket's supervisor, told when `seeing` turns. */
    onSight: ((seeing: boolean) => void) | null;
    /** Whether the current socket is live. Between a drop and its resume the minute writes nothing. */
    isUp: (() => boolean) | null;
    /**
     * What the table holds for the org as this process last made it, by Discord id with the net; null when it may hold anything else:
     * before this session's first write, after a failed write, and once anything else may have changed it (a fresh session, a resume,
     * the guild gone, the supervisor's stale mark or a row written afresh: `rowsTouched`). While set, a pass with the same set is skipped.
     */
    tableHolds: Map<string, { channelId: string; netId: string; userId: number | null }> | null;
    /** Bumped each time `tableHolds` is dropped, so a write already out then cannot set it again. */
    tableEpoch: number;
    /** When a write last read the table and made it the set. */
    tableCheckedAtMs: number;
    /** The supervisor's, told after every write of the rows. Kept past `onDown`, for a write still out. */
    onRows: (() => void) | null;
}

/** A Discord user object's own bot flag, read only where it is a boolean. */
const isBotUser = (member: unknown): boolean => {
    const user = (member as { user?: { bot?: unknown } } | null | undefined)?.user;
    return user?.bot === true;
};

export function createVoiceTracker(deps: VoiceStateDeps, now: () => number = () => Date.now()): VoiceTracker {
    const orgs = new Map<string, OrgVoice>();

    const stateOf = (organizationId: string): OrgVoice => {
        let s = orgs.get(organizationId);
        if (!s) {
            s = {
                where: new Map(), botUserId: null, bindings: null, bindingsAtMs: 0, members: new Map(), flushTimer: null, minuteTimer: null, writing: null, again: false,
                generation: 0, snapshot: false, seeing: false, logged: null, firstPicture: true, clearPending: false, onSight: null, isUp: null,
                tableHolds: null, tableEpoch: 0, tableCheckedAtMs: 0, onRows: null,
            };
            orgs.set(organizationId, s);
        }
        return s;
    };

    async function refreshBindings(organizationId: string, s: OrgVoice): Promise<boolean> {
        try {
            s.bindings = await deps.readBindings(organizationId);
            s.bindingsAtMs = now();
            s.members.clear();
            return true;
        } catch (e) {
            // The last bindings stand until a read can say otherwise; with none, nothing is written.
            log.warn('the bound Discord channels could not be read', { organizationId, err: errName(e) });
            return s.bindings !== null;
        }
    }

    const tell = (s: OrgVoice, seeing: boolean): void => {
        try { s.onSight?.(seeing); } catch (e) { log.warn('the gateway could not be told what voice can see', { err: errName(e) }); }
    };

    /** The table may hold something else now: the next pass reads it and makes it the set. */
    const dropTable = (s: OrgVoice): void => {
        s.tableHolds = null;
        s.tableEpoch++;
    };

    const tellRows = (s: OrgVoice): void => {
        try { s.onRows?.(); } catch (e) { log.warn('the gateway could not be told the voice rows were written', { err: errName(e) }); }
    };

    /** The set equals what the table holds: the same people, each in the same channel and net, linked to the same member. */
    const sameSet = (holds: ReadonlyMap<string, { channelId: string; netId: string; userId: number | null }>, rows: readonly VoiceRow[]): boolean =>
        holds.size === rows.length && rows.every((r) => {
            const h = holds.get(r.discordUserId);
            return h !== undefined && h.channelId === r.channelId && h.netId === r.netId && h.userId === r.userId;
        });

    async function writeOnce(organizationId: string, s: OrgVoice): Promise<void> {
        const generation = s.generation;
        if (!s.snapshot) {
            // Nothing of a session with no snapshot is written; a guild gone deletes what was.
            if (!s.clearPending) return;
            s.clearPending = false;
            try {
                await deps.clearRows(organizationId);
            } catch (e) {
                s.clearPending = true;
                log.warn('the Discord voice rows could not be deleted', { organizationId, err: errName(e) });
            }
            return;
        }
        let rows: VoiceRow[];
        if (s.where.size === 0 && s.bindings !== null) {
            // Nobody in the guild's voice at all: the set is empty whatever is bound, so the bindings, who is linked and Discord's sight
            // are not read. A first read of the bindings is still made before anything is written, as below.
            rows = [];
        } else {
            if (s.bindings === null || now() - s.bindingsAtMs >= BINDINGS_EVERY_MS) {
                if (!await refreshBindings(organizationId, s)) return;
            }
            const bindings = s.bindings;
            if (bindings === null) return;
            const present: Array<[string, string, string]> = [];
            for (const [discordUserId, channelId] of s.where) {
                const netId = bindings.get(channelId);
                if (netId !== undefined) present.push([discordUserId, channelId, netId]);
            }
            const unknown = present.map(([id]) => id).filter((id) => !s.members.has(id));
            if (unknown.length > 0) {
                const found = await deps.resolveMembers(organizationId, unknown);
                for (const id of unknown) s.members.set(id, found.get(id) ?? null);
            }
            rows = present.map(([discordUserId, channelId, netId]) => ({ discordUserId, channelId, netId, userId: s.members.get(discordUserId) ?? null }));
        }
        if (generation !== s.generation) return;
        // The same set this process last made the table, and nothing else has touched it since: nothing to read or write. The picture
        // is whole already (`seeing`), so nobody is waiting on this write; past TABLE_CHECK_EVERY_MS it is made again whatever.
        if (s.tableHolds !== null && !s.firstPicture && s.seeing && now() - s.tableCheckedAtMs < TABLE_CHECK_EVERY_MS && sameSet(s.tableHolds, rows)) return;
        const epoch = s.tableEpoch;
        const checkedAt = now();
        try {
            await deps.writeRows(organizationId, rows, s.logged, !s.firstPicture);
        } catch (e) {
            // Part of it may have landed: what the table holds is not known until a write reads it again.
            dropTable(s);
            throw e;
        } finally {
            tellRows(s);
        }
        // The table now holds these, and their lines were written: the next write counts from them, whichever session asks it.
        s.logged = new Map(rows.map((r) => [r.discordUserId, { channelId: r.channelId, userId: r.userId }]));
        if (epoch === s.tableEpoch) {
            s.tableHolds = new Map(rows.map((r) => [r.discordUserId, { channelId: r.channelId, netId: r.netId, userId: r.userId }]));
            s.tableCheckedAtMs = checkedAt;
        }
        // A guild gone while this write ran owes its delete still; the next pass of the loop makes it.
        if (generation !== s.generation) return;
        s.firstPicture = false;
        // The whole set replaced every row, so a delete still owed is done.
        s.clearPending = false;
        if (s.snapshot && !s.seeing) {
            s.seeing = true;
            tell(s, true);
        }
    }

    /** One write at a time per org; a change during one asks for one more after it. */
    function flush(organizationId: string): Promise<void> {
        const s = orgs.get(organizationId);
        if (!s) return Promise.resolve();
        if (s.flushTimer) { clearTimeout(s.flushTimer); s.flushTimer = null; }
        if (s.writing) { s.again = true; return s.writing; }
        const run = (async () => {
            do {
                s.again = false;
                try {
                    await writeOnce(organizationId, s);
                } catch (e) {
                    // The next change or the minute writes the whole set again.
                    log.warn('who is in Discord voice could not be written', { organizationId, err: errName(e) });
                }
            } while (s.again && orgs.get(organizationId) === s);
        })().finally(() => { s.writing = null; });
        s.writing = run;
        return run;
    }

    function scheduleFlush(organizationId: string, s: OrgVoice): void {
        if (s.flushTimer) return;
        s.flushTimer = setTimeout(() => { s.flushTimer = null; void flush(organizationId); }, VOICE_FLUSH_MS);
        (s.flushTimer as { unref?: () => void }).unref?.();
    }

    function startMinute(organizationId: string, s: OrgVoice): void {
        if (s.minuteTimer) return;
        s.minuteTimer = setInterval(() => {
            // A socket that dropped holds a frozen map. The resume writes it whole again.
            if (s.isUp !== null && !s.isUp()) return;
            // Read the bindings afresh, and who is linked with them, then write the whole set: an unbind, a new bind or a newly linked member lands.
            s.bindingsAtMs = 0;
            void flush(organizationId);
        }, BINDINGS_EVERY_MS);
        (s.minuteTimer as { unref?: () => void }).unref?.();
    }

    /**
     * The guild is gone from this session (GUILD_DELETE: the bot removed, or an outage; or an outage's GUILD_CREATE). Nothing it showed
     * stands: the map goes, the rows are deleted by the next write, and the supervisor is told at once, so the board reads Unavailable.
     * A GUILD_CREATE with its voice brings it back.
     */
    function lose(organizationId: string, s: OrgVoice): void {
        s.generation++;
        dropTable(s);
        s.snapshot = false;
        s.seeing = false;
        s.firstPicture = true;
        s.where = new Map();
        s.clearPending = true;
        if (s.flushTimer) { clearTimeout(s.flushTimer); s.flushTimer = null; }
        void flush(organizationId);
        tell(s, false);
    }

    function onGuildCreate(s: OrgVoice, data: Readonly<Record<string, unknown>>): boolean {
        const states = data.voice_states;
        if (!Array.isArray(states)) return false;
        const bots = new Set<string>();
        if (Array.isArray(data.members)) {
            for (const m of data.members as unknown[]) {
                const id = (m as { user?: { id?: unknown } } | null)?.user?.id;
                if (isSnowflake(id) && isBotUser(m)) bots.add(id);
            }
        }
        const next = new Map<string, string>();
        for (const raw of states.slice(0, VOICE_STATES_MAX) as unknown[]) {
            const v = raw as { user_id?: unknown; channel_id?: unknown; member?: unknown } | null;
            if (!v || !isSnowflake(v.user_id) || !isSnowflake(v.channel_id)) continue;
            if (bots.has(v.user_id) || isBotUser(v.member) || v.user_id === s.botUserId) continue;
            next.set(v.user_id, v.channel_id);
        }
        s.where = next;
        s.snapshot = true;
        return true;
    }

    function onVoiceStateUpdate(s: OrgVoice, data: Readonly<Record<string, unknown>>): boolean {
        const userId = data.user_id;
        if (!isSnowflake(userId)) return false;
        if (isBotUser(data.member) || userId === s.botUserId) return s.where.delete(userId);
        const channelId = data.channel_id;
        if (channelId === null || channelId === undefined) return s.where.delete(userId);
        if (!isSnowflake(channelId)) return false;
        if (s.where.get(userId) === channelId) return false;
        s.where.set(userId, channelId);
        return true;
    }

    function down(organizationId: string, why: GatewayStopReason | undefined): Promise<void> {
        const s = orgs.get(organizationId);
        orgs.delete(organizationId);
        if (s) {
            s.generation++;
            dropTable(s);
            s.where.clear();
            s.snapshot = false;
            s.seeing = false;
            s.onSight = null;
            s.isUp = null;
            if (s.flushTimer) clearTimeout(s.flushTimer);
            if (s.minuteTimer) clearInterval(s.minuteTimer);
            s.flushTimer = null;
            s.minuteTimer = null;
        }
        // The lease or the close took the socket: this process writes nothing more, and the next holder's snapshot replaces the rows.
        if (why === 'released') return Promise.resolve();
        // After any write still running, so it cannot land after the delete.
        const wait = s?.writing ?? Promise.resolve();
        return wait.then(() => deps.clearRows(organizationId)).catch((e) => {
            log.warn('the Discord voice rows could not be deleted', { organizationId, err: errName(e) });
        });
    }

    return {
        hooks(organizationId: string, onSight?: (seeing: boolean) => void, isUp?: () => boolean, onRows?: () => void) {
            /** This socket's supervisor hears this org's sight, and no earlier socket's does. */
            const own = (s: OrgVoice): OrgVoice => {
                if (onSight) s.onSight = onSight;
                if (isUp) s.isUp = isUp;
                if (onRows) s.onRows = onRows;
                return s;
            };
            return {
                onSession(session: GatewaySession, botUserId: string | null) {
                    const s = own(stateOf(organizationId));
                    // A new session or a resume: the rows may have been deleted while it was down (markGatewayStale), so the next
                    // write reads the table whole.
                    dropTable(s);
                    if (session === 'fresh') {
                        // A new session: the old map is no picture of it, and nothing is written until its own snapshot arrives.
                        s.generation++;
                        s.snapshot = false;
                        s.seeing = false;
                        s.firstPicture = true;
                        s.where = new Map();
                        if (s.flushTimer) { clearTimeout(s.flushTimer); s.flushTimer = null; }
                    } else if (s.snapshot) {
                        // A resume keeps its snapshot (Discord replays what was missed), but the rows may have gone while it was down
                        // (markGatewayStale): written whole again, with the bindings read afresh, before the row says live.
                        s.seeing = false;
                        s.bindingsAtMs = 0;
                        void flush(organizationId);
                    }
                    if (isSnowflake(botUserId)) {
                        s.botUserId = botUserId;
                        s.where.delete(botUserId);
                    }
                    startMinute(organizationId, s);
                },
                onDispatch(event: GatewayDispatch) {
                    if (event.name !== 'GUILD_CREATE' && event.name !== 'GUILD_DELETE' && event.name !== 'VOICE_STATE_UPDATE') return;
                    const s = own(stateOf(organizationId));
                    startMinute(organizationId, s);
                    if (event.name === 'GUILD_DELETE' || (event.name === 'GUILD_CREATE' && event.data.unavailable === true)) {
                        lose(organizationId, s);
                        return;
                    }
                    const changed = event.name === 'GUILD_CREATE' ? onGuildCreate(s, event.data) : onVoiceStateUpdate(s, event.data);
                    if (changed) scheduleFlush(organizationId, s);
                },
                onDown(why?: GatewayStopReason) {
                    return down(organizationId, why);
                },
                seeing() {
                    const s = orgs.get(organizationId);
                    return s !== undefined && s.snapshot && s.seeing;
                },
                rowsTouched() {
                    const s = orgs.get(organizationId);
                    if (!s) return;
                    dropTable(s);
                    // Made the set again now, as the minute would a minute later, but only over a socket known to be live: never a
                    // frozen map between a drop and its resume (the resume writes it whole).
                    if (s.snapshot && s.isUp !== null && s.isUp()) scheduleFlush(organizationId, s);
                },
            };
        },
        peek(organizationId: string) {
            return orgs.get(organizationId)?.where ?? null;
        },
        flushNow(organizationId: string) {
            return flush(organizationId);
        },
    };
}
