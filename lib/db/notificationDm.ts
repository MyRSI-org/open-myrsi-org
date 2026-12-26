/**
 * A member's own Discord. Server only, inside the spine: notify() calls `messageMembersByDiscord` ONCE, after its push
 * decision, handing on the preference read the push made (no second read), deferred and fire-and-forget.
 *
 * A private message from the org's own bot to each recipient whose kind has Discord on (a stored switch, else the default:
 * off everywhere) and who has a Discord id. notify() calls it only for a notice on the `recipients` signal (a quiet signal
 * never reaches Discord: Discord would learn who is cleared), with a push (bell only stays bell only), in no voice (never
 * the emergency message) and never for Send a test. It is never held by quiet hours: it reads the choices, never the
 * push's list. The words are `roomPostOf(title, link)`, the notice's own title and an absolute https link or none, nothing
 * else: never the body, the metadata or words per recipient.
 *
 * Bounds: one message per member per source and kind an hour (the notice type when the call has no source), kept per process;
 * a queue per org bot, two in flight, at most DM_MAX_WAITING waiting (beyond that dropped and logged); a 429 retried once,
 * only when Discord's wait is at most DM_RETRY_MAX_MS. Discord's "cannot send messages to this user" (`closed`) stamps
 * `discord_failed_at` (Settings says so) and a member refused within the hour is not tried again in it; a message sent clears
 * it. A member under an active ban (for a time or for good) gets nothing, as a ban drops their push for the same reason (a
 * send the ban gate cannot reach); a ban read that fails sends nothing. A newly opened DM channel is cached in
 * `discord_dm_channel_id`. A Discord fault never throws into notify(), never delays the push and never loses a row. No Discord
 * id, channel id or token is ever logged or returned.
 *
 * Loaded by notify() on use: it reaches lib/discord.ts and lib/secrets.ts, which import the lib/db.ts barrel.
 */
import { supabase } from './common.js';
import { log as baseLog } from '../log.js';
import { sendDiscordDirectMessage } from '../discord.js';
import type { DirectMessageResult } from '../discord.js';
import { roomPostOf, absoluteNoticeLink, readOrgAppUrl, ROOM_THROTTLE_MS, roomThrottleKey } from './notificationRooms.js';
import type { RoomPost } from './notificationRooms.js';
import { discordOn, readOrgHasBot } from './notificationPrefs.js';
import type { StoredPrefs } from './notificationPrefs.js';
import { MUTABLE_CATEGORIES } from '../notificationPrefs.js';
import { DISCORD_SNOWFLAKE_RE } from '../discordConfigKeys.js';
import { isNotificationLink } from '../notificationSpine.js';
import { filterActivelyBanned } from './bans.js';
import { platformBanned } from './platformBanList.js';

const log = baseLog.child({ module: 'db.notificationDm' });

/** Messages in flight per org bot. */
export const DM_IN_FLIGHT = 2;
/** Messages waiting per org bot; past it a message is dropped (and logged). */
export const DM_MAX_WAITING = 2_000;
/** The longest wait a 429 is retried after (once); a longer wait is not retried. */
export const DM_RETRY_MAX_MS = 5_000;
/** Keys the per-member throttle keeps across EVERY org together (one per org, member, source and kind in the hour). */
export const DM_THROTTLE_MAX_KEYS = 20_000;
/** A member Discord refused within this long is not tried again until it passes. */
export const DM_REFUSED_PAUSE_MS = ROOM_THROTTLE_MS;
/** Members a chunk: postgrest serialises .in() into the request URI. */
const ID_CHUNK = 100;

// ── The queue (one per org bot) ───────────────────────────────────────────────────────────────────

interface OrgQueue { waiting: Array<() => Promise<void>>; inFlight: number }

/**
 * A queue per org: at most `inFlightMax` jobs running and `waitingMax` waiting. A job past the bound is refused (`null`),
 * never queued. A job never rejects its promise: its fault is its own to log. An org with nothing running or waiting is
 * forgotten, so the map holds only orgs with work.
 */
export class DmQueues {
    private readonly queues = new Map<string, OrgQueue>();
    constructor(private readonly inFlightMax: number = DM_IN_FLIGHT, private readonly waitingMax: number = DM_MAX_WAITING) {}

    /** What one org's queue holds now (for its tests and the log). */
    stateOf(organizationId: string): { inFlight: number; waiting: number } {
        const q = this.queues.get(organizationId);
        return { inFlight: q?.inFlight ?? 0, waiting: q?.waiting.length ?? 0 };
    }

    /** The orgs with work. */
    get size(): number {
        return this.queues.size;
    }

    /** Queue a job; its promise settles when the job has run. `null`: the org's queue is full and the job is dropped. */
    enqueue(organizationId: string, run: () => Promise<void>): Promise<void> | null {
        let q = this.queues.get(organizationId);
        if (!q) {
            q = { waiting: [], inFlight: 0 };
            this.queues.set(organizationId, q);
        }
        if (q.inFlight >= this.inFlightMax && q.waiting.length >= this.waitingMax) return null;
        const queue = q;
        const done = new Promise<void>((resolve) => {
            queue.waiting.push(async () => {
                try {
                    await run();
                } catch (err) {
                    log.warn('a private message job failed', { organizationId, err: (err as { name?: string })?.name ?? 'error' });
                } finally {
                    resolve();
                }
            });
        });
        this.pump(organizationId, queue);
        return done;
    }

    private pump(organizationId: string, q: OrgQueue): void {
        while (q.inFlight < this.inFlightMax && q.waiting.length > 0) {
            const job = q.waiting.shift() as () => Promise<void>;
            q.inFlight += 1;
            void job().then(() => {
                q.inFlight -= 1;
                if (q.inFlight === 0 && q.waiting.length === 0) {
                    if (this.queues.get(organizationId) === q) this.queues.delete(organizationId);
                } else {
                    this.pump(organizationId, q);
                }
            });
        }
    }
}

const dmQueues = new DmQueues();

/**
 * The once-an-hour throttle: a map of keys per org, bounded by the keys held across EVERY org together (DM_THROTTLE_MAX_KEYS, the
 * old single map's 20,000). Past the bound, keys whose hour has run out go first (they throttle nothing), then the claiming org's
 * own oldest key, so the org that bursts pays for its burst; only an org claiming its first key takes the oldest key of the org
 * holding the most. An org is let go only when it holds no key, so there is no count of orgs to run out of. Every step is a
 * lookup, never a walk of the orgs: the claims are kept in the order made (the expiry pass reads only the keys that have run out,
 * from the oldest), and the orgs by how many keys each holds.
 */
export class DmThrottles {
    private readonly byOrg = new Map<string, Map<string, number>>();
    /** Every claim held, in the order made: the first is the oldest. */
    private readonly claims = new Map<string, { org: string; key: string; at: number }>();
    /** The orgs by the count of keys each holds, and the largest count held. */
    private readonly bySize = new Map<number, Set<string>>();
    private largest = 0;
    private held = 0;
    constructor(private readonly maxKeys: number = DM_THROTTLE_MAX_KEYS, private readonly windowMs: number = ROOM_THROTTLE_MS) {}

    /** Orgs held now (a test seam). */
    get orgs(): number {
        return this.byOrg.size;
    }

    /** Keys held now across every org (a test seam). */
    get size(): number {
        return this.held;
    }

    /** Keys one org holds now (a test seam). */
    heldBy(organizationId: string): number {
        return this.byOrg.get(organizationId)?.size ?? 0;
    }

    /** True when the key may be messaged now (and is claimed); false while its hour runs. */
    claim(organizationId: string, key: string, nowMs: number): boolean {
        const mine = this.byOrg.get(organizationId);
        const last = mine?.get(key);
        if (last !== undefined && nowMs - last < this.windowMs) return false;
        if (mine && last !== undefined) this.drop(organizationId, mine, key);
        if (this.held >= this.maxKeys) this.makeRoom(organizationId, nowMs);
        let keys = this.byOrg.get(organizationId);
        if (!keys) {
            keys = new Map();
            this.byOrg.set(organizationId, keys);
        }
        keys.set(key, nowMs);
        this.claims.set(claimId(organizationId, key), { org: organizationId, key, at: nowMs });
        this.held += 1;
        this.resized(organizationId, keys.size - 1, keys.size);
        return true;
    }

    /** Give a claim back (nothing was posted), only if it is still the claim made at `claimedAt`; an org left holding nothing is let go. */
    release(organizationId: string, key: string, claimedAt: number): void {
        const keys = this.byOrg.get(organizationId);
        if (keys && keys.get(key) === claimedAt) this.drop(organizationId, keys, key);
    }

    private drop(organizationId: string, keys: Map<string, number>, key: string): void {
        if (!keys.delete(key)) return;
        this.claims.delete(claimId(organizationId, key));
        this.held -= 1;
        this.resized(organizationId, keys.size + 1, keys.size);
        if (keys.size === 0) this.byOrg.delete(organizationId);
    }

    private resized(organizationId: string, from: number, to: number): void {
        const was = this.bySize.get(from);
        if (was) {
            was.delete(organizationId);
            if (was.size === 0) this.bySize.delete(from);
        }
        if (to > 0) {
            let now = this.bySize.get(to);
            if (!now) {
                now = new Set();
                this.bySize.set(to, now);
            }
            now.add(organizationId);
        }
        if (to > this.largest) this.largest = to;
        while (this.largest > 0 && !this.bySize.has(this.largest)) this.largest -= 1;
    }

    /** Below the bound again: the keys whose hour has run out, then the claiming org's oldest (else the fullest org's), until there is room. */
    private makeRoom(claimingOrg: string, nowMs: number): void {
        for (const c of this.claims.values()) {
            if (nowMs - c.at < this.windowMs) break;
            const keys = this.byOrg.get(c.org);
            if (keys) this.drop(c.org, keys, c.key);
        }
        while (this.held >= this.maxKeys) {
            const org = this.byOrg.has(claimingOrg) ? claimingOrg : this.bySize.get(this.largest)?.values().next().value;
            const keys = org === undefined ? undefined : this.byOrg.get(org);
            const oldest = keys?.keys().next();
            if (org === undefined || !keys || !oldest || oldest.done) break;
            this.drop(org, keys, oldest.value);
        }
    }
}

const claimId = (organizationId: string, key: string): string => `${organizationId}\u0000${key}`;

/** The process's throttle (exported for the tests). */
export const dmThrottles = new DmThrottles();

/** The throttle's key: the org, the kind and the source, and the member. */
export function dmThrottleKey(organizationId: string, category: string, source: string | null | undefined, type: string, memberId: number): string {
    return `${roomThrottleKey(organizationId, category, source, type)}|member:${memberId}`;
}

// ── The reads ─────────────────────────────────────────────────────────────────────────────────────

/** The live members' Discord ids, org-scoped, 100 a chunk; a member with none (or not a snowflake) is absent. Throws on a failed read. */
async function readDiscordIds(organizationId: string, memberIds: readonly number[]): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    for (let i = 0; i < memberIds.length; i += ID_CHUNK) {
        const chunk = memberIds.slice(i, i + ID_CHUNK);
        const { data, error } = await supabase.from('users')
            .select('id, discord_id')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .is('deleted_at', null)
            .limit(ID_CHUNK);
        if (error) throw new Error(`readDiscordIds: the members could not be read (${error.code ?? 'no code'})`);
        for (const row of (data ?? []) as Array<{ id: number; discord_id: unknown }>) {
            const id = typeof row.discord_id === 'string' ? row.discord_id.trim() : '';
            if (DISCORD_SNOWFLAKE_RE.test(id)) out.set(row.id, id);
        }
    }
    return out;
}

/** The member's own row, org-scoped: only the two columns the message keeps (the cached channel, the last refusal). */
async function stamp(organizationId: string, memberId: number, patch: { discord_dm_channel_id?: string | null; discord_failed_at?: string | null }): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    try {
        const { error } = await supabase.from('notification_preferences')
            .update(patch).eq('organization_id', organizationId).eq('user_id', memberId);
        if (error) log.warn('a private message\'s outcome could not be kept', { organizationId, userId: memberId, code: error.code });
    } catch (err) {
        log.warn('a private message\'s outcome could not be kept', { organizationId, userId: memberId, err: (err as { name?: string })?.name ?? 'error' });
    }
}

// ── The batch ─────────────────────────────────────────────────────────────────────────────────────

/** A notice as the private message may carry it: the title and link are the words; source and type key the throttle. */
export interface DmNotice {
    title: string;
    link: string | null;
    source: string | null;
    type: string;
    /** A Discord channel's own address (notify() checked its shape), carried in place of the org's link. */
    joinHref?: string | null;
}

export type DmOutcome = DirectMessageResult['outcome'] | 'dropped';

/** What one call did, by count (for its tests and the log; never a member's Discord id). */
export interface DmSummary {
    /** Members whose kind has Discord on. */
    wanted: number;
    /** Skipped: Discord refused them within the hour. */
    paused: number;
    /** Skipped: no Discord id. */
    noDiscordId: number;
    /** Skipped: an active ban (for a time or for good). */
    banned: number;
    /** Skipped: their hour for this source and kind is running. */
    throttled: number;
    /** By outcome, the messages tried (and those dropped past the queue's bound). */
    outcomes: Partial<Record<DmOutcome, number>>;
    /** Nothing tried: the org has no bot, or a read failed (the ban read too). */
    stopped?: 'no_bot' | 'read_failed';
}

const nothing = (wanted = 0): DmSummary => ({ wanted, paused: 0, noDiscordId: 0, banned: 0, throttled: 0, outcomes: {} });

/** Keep what Discord said: a channel opened, a refusal stamped, a message sent clearing the last refusal. */
async function keepOutcome(organizationId: string, memberId: number, stored: StoredPrefs | undefined, res: DirectMessageResult): Promise<void> {
    const patch: { discord_dm_channel_id?: string | null; discord_failed_at?: string | null } = {};
    const cached = stored?.discord_dm_channel_id ?? null;
    if (res.channelId !== null && res.channelId !== cached) patch.discord_dm_channel_id = res.channelId;
    // A channel Discord no longer knows, opened again and unknown too: the cached one is forgotten (the next opens afresh).
    if ('forget' in res && res.forget === true && cached !== null) patch.discord_dm_channel_id = null;
    if (res.outcome === 'closed') patch.discord_failed_at = new Date().toISOString();
    if (res.outcome === 'sent' && stored?.discord_failed_at) patch.discord_failed_at = null;
    await stamp(organizationId, memberId, patch);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    (timer as { unref?: () => void }).unref?.();
});

/** One member's message: sent, a 429 retried once when Discord's wait is short, and the outcome kept. */
async function messageOne(organizationId: string, memberId: number, discordId: string, stored: StoredPrefs | undefined, body: RoomPost): Promise<DmOutcome> {
    const cached = stored?.discord_dm_channel_id ?? null;
    let res = await sendDiscordDirectMessage(organizationId, discordId, cached, body);
    if (res.outcome === 'rate_limited') {
        if (res.retryAfterMs !== null && res.retryAfterMs <= DM_RETRY_MAX_MS) {
            await sleep(res.retryAfterMs);
            const again = await sendDiscordDirectMessage(organizationId, discordId, res.channelId ?? cached, body);
            res = again.outcome === 'rate_limited' ? { outcome: 'failed', channelId: again.channelId ?? res.channelId } : again;
        } else {
            res = { outcome: 'failed', channelId: res.channelId };
        }
        if (res.outcome === 'failed') log.warn('a private message was not sent: Discord is limiting the org\'s bot', { organizationId, userId: memberId });
    }
    await keepOutcome(organizationId, memberId, stored, res);
    return res.outcome === 'no_bot' ? 'failed' : res.outcome;
}

/**
 * The private messages for one notice (notify()'s one call, after its push decision, with its preference read). Never
 * throws past its org check; resolves when every message it queued has run (notify() does not wait for it).
 */
export async function messageMembersByDiscord(
    organizationId: string,
    category: string,
    notice: DmNotice,
    memberIds: readonly number[],
    prefs: ReadonlyMap<number, StoredPrefs>,
): Promise<DmSummary> {
    if (!organizationId) throw new Error('messageMembersByDiscord: organizationId is required');
    const kind = MUTABLE_CATEGORIES.find((c) => c === category);
    if (kind === undefined) return nothing();
    const nowMs = Date.now();
    const members = [...new Set(memberIds)].filter((id) => Number.isSafeInteger(id) && id > 0 && discordOn(prefs.get(id), kind));
    if (members.length === 0) return nothing();
    const summary = nothing(members.length);
    const ready = members.filter((id) => {
        const at = Date.parse(prefs.get(id)?.discord_failed_at ?? '');
        const paused = Number.isFinite(at) && nowMs - at >= 0 && nowMs - at < DM_REFUSED_PAUSE_MS;
        if (paused) summary.paused += 1;
        return !paused;
    });
    if (ready.length === 0) return summary;
    try {
        const hasBot = await readOrgHasBot(organizationId);
        if (hasBot !== true) {
            summary.stopped = hasBot === null ? 'read_failed' : 'no_bot';
            return summary;
        }
        const ids = await readDiscordIds(organizationId, ready);
        // An active ban sends nothing, checked before the hour is claimed. A failed ban read throws (BanCheckUnavailable) and
        // the catch below sends nothing at all (quieter, never louder).
        const banned = await filterActivelyBanned(organizationId, [...ids.keys()]);
        // The platform's own ban is on the account the message would go to (lib/db/platformBanList.ts).
        for (const [memberId, discordId] of ids) if (await platformBanned(discordId)) banned.add(memberId);
        const url = typeof notice.joinHref === 'string' && notice.joinHref !== ''
            ? notice.joinHref
            : isNotificationLink(notice.link) ? absoluteNoticeLink(await readOrgAppUrl(organizationId), notice.link) : null;
        const body = roomPostOf(notice.title, url);
        const runs: Array<Promise<void>> = [];
        let dropped = 0;
        for (const memberId of ready) {
            const discordId = ids.get(memberId);
            if (discordId === undefined) { summary.noDiscordId += 1; continue; }
            if (banned.has(memberId)) { summary.banned += 1; continue; }
            const key = dmThrottleKey(organizationId, kind, notice.source, notice.type, memberId);
            const at = Date.now();
            if (!dmThrottles.claim(organizationId, key, at)) { summary.throttled += 1; continue; }
            const run = dmQueues.enqueue(organizationId, async () => {
                const outcome = await messageOne(organizationId, memberId, discordId, prefs.get(memberId), body);
                // Given back only when nothing reached the member; `unconfirmed` keeps the hour (it may have), `closed` too
                // (Discord refused: not asked again in the hour).
                if (outcome === 'failed') dmThrottles.release(organizationId, key, at);
                summary.outcomes[outcome] = (summary.outcomes[outcome] ?? 0) + 1;
            });
            if (run === null) {
                dmThrottles.release(organizationId, key, at);
                dropped += 1;
                continue;
            }
            runs.push(run);
        }
        if (dropped > 0) {
            summary.outcomes.dropped = dropped;
            log.warn('private messages dropped: the org\'s queue is full', { organizationId, dropped, waiting: DM_MAX_WAITING });
        }
        await Promise.all(runs);
        return summary;
    } catch (err) {
        log.warn('no private messages sent: a read failed (the rows stand)', { organizationId, err: (err as { message?: string })?.message ?? 'error' });
        summary.stopped = 'read_failed';
        return summary;
    }
}

/** Test seam: what an org's queue holds now. */
export function dmQueueStateOf(organizationId: string): { inFlight: number; waiting: number } {
    return dmQueues.stateOf(organizationId);
}
