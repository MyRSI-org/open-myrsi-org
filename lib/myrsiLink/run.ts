// When something goes to myrsi.org, and what becomes of the answer. One message at a time, whoever asks for it: the round every few
// minutes, or a person at the card.
import { createHash, randomUUID } from 'node:crypto';
import { getPlatformSettings } from '../db/platform.js';
import { log as baseLog } from '../log.js';
import { maintenancePhase } from '../maintenanceWindow.js';
import { LINK_LIMITS, type LinkAnswer } from '../selfHostLink.js';
import { supabase } from '../supabaseServer.js';
import { buildState } from './state.js';
import { changeConnection, forgetConnection, readConnection, readPair, type Connection } from './store.js';
import { endAllies } from '../myrsiAlly/leave.js';
import { linkIsOn, ownAddress, say } from './wire.js';
import type { Said } from './words.js';

const log = baseLog.child({ module: 'myrsiLink' });
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const kindOf = (e: unknown) => ({ kind: e instanceof Error ? e.name : typeof e, code: (e as { code?: unknown } | null)?.code ?? null });

// ── One at a time ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** The colon keeps it out of the list of jobs. Longer than one message takes. */
const LEASE = 'myrsi-link:send';
const LEASE_SECONDS = 90;

/** `work` while nobody else does the same (`lease`), or null. Unlike a job's lease it holds while the site is closed too, and a lease that cannot be read is not held. */
export async function alone<T>(work: () => Promise<T>, lease = LEASE): Promise<T | null> {
    const who = randomUUID();
    const { data, error } = await supabase.rpc('try_acquire_cron_lock', { p_job_name: lease, p_worker_id: who, p_hold_seconds: LEASE_SECONDS });
    if (error || data !== true) return null;
    try {
        return await work();
    } finally {
        // One that is not given back runs out on its own
        await Promise.resolve(supabase.rpc('release_cron_lock', { p_job_name: lease, p_worker_id: who })).catch(() => undefined);
    }
}

// ── When ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Every eight hours, at a time of day of this server's own, and never within an hour of now. */
export function nextSlot(id: string, now: number): number {
    const own = parseInt(id.slice(0, 12), 16) % LINK_LIMITS.everyMs;
    const from = now + HOUR;
    return from + ((own - from) % LINK_LIMITS.everyMs + LINK_LIMITS.everyMs) % LINK_LIMITS.everyMs;
}
/** The furthest away a next message can be. Later than that was written by a clock that was wrong. */
const FURTHEST = LINK_LIMITS.everyMs + HOUR;

const takesBack = (c: Connection): boolean => c.owed === 'off' || c.owed === 'leave';

/** Taking something back is tried every few minutes for a day, then every hour. Everything else waits an hour, or for the next slot. */
function tryAgainAt(c: Connection, what: Said, now: number): number {
    if (what === 'slow_down') return now + LINK_LIMITS.gapMs;
    if (takesBack(c) && now - (c.owedSince ?? now) < DAY) return now;
    return now + (!takesBack(c) && (what === 'update' || what === 'shape' || what === 'too_large') ? LINK_LIMITS.everyMs : HOUR);
}

/** Whether something is to go out by itself now: nothing from another address, and only what is taken back while the site is closed. */
export function isDue(c: Connection, now: number, closed: boolean): boolean {
    if (c.stopped || (c.nextAt > now && c.nextAt - now <= FURTHEST)) return false;
    return c.address === ownAddress() && (!closed || takesBack(c));
}

// ── What becomes of an answer ──────────────────────────────────────────────────────────────────────────────────────────

const UNKNOWN_MAX = 3;

/** The connection after an answer to the message sent with `sent`. */
export function afterAnswer(now: Connection, sent: { rev: number; time: number; id: string }, answer: LinkAnswer | null, atMs: number): Connection {
    if (answer?.ok) {
        const all = now.rev === sent.rev;
        return {
            ...now, okTime: Math.max(now.okTime, sent.time), said: { what: 'ok', at: atMs }, card: answer.card ?? null, reason: answer.reason ?? null, unknown: 0,
            back: all ? [] : now.back, owed: all ? null : now.owed, owedSince: all ? null : now.owedSince, nextAt: all ? nextSlot(sent.id, atMs) : atMs,
        };
    }
    const what: Said = answer?.code ?? 'unreachable';
    // Only their own word that they do not know this server counts. No answer at all leaves the count as it is.
    const unknown = what === 'unknown' ? now.unknown + 1 : what === 'unreachable' ? now.unknown : 0;
    const said = { what, at: atMs };
    // A leave is settled by its own answer alone
    if (unknown >= UNKNOWN_MAX && now.owed !== 'leave') return { ...now, said, unknown, stopped: true, back: [], owed: null, owedSince: null };
    return { ...now, said, unknown, nextAt: tryAgainAt(now, what, atMs) };
}

/** The connection as it stands, changed by what came of a message; nothing when another one took its place meanwhile. */
const settle = (from: Connection, change: (now: Connection) => Connection): Promise<Connection | null> =>
    changeConnection((now) => (now.connectedAt === from.connectedAt ? change(now) : null));

/**
 * One message, if `may` still says so once nobody else is sending. The time is taken before anything is read, so what is said is never
 * older than the time it is said under. False when another was sending.
 */
export async function sendOne(may: (c: Connection, now: number) => boolean): Promise<boolean> {
    const done = await alone(async () => {
        const clock = Date.now();
        const c = await readConnection();
        if (!c || !linkIsOn() || c.stopped || !may(c, clock)) return true;
        const pair = await readPair(c);
        if (typeof pair === 'string') {
            // The card says so, and offers a new code
            await settle(c, (now) => ({ ...now, nextAt: clock + HOUR }));
            return true;
        }
        const time = Math.max(clock, c.okTime + 1);

        if (c.owed === 'leave') {
            const answer = await say('leave', pair, time);
            // Not known there: it is gone already
            if (answer?.ok || answer?.code === 'unknown') { await endAllies(); await forgetConnection(); return true; }
            const what: Said = answer?.code ?? 'unreachable';
            await settle(c, (now) => ({ ...now, said: { what, at: Date.now() }, nextAt: tryAgainAt(now, what, Date.now()) }));
            return true;
        }
        // The first message after a connect has none before it to keep a minute from. They count the minute from when they wrote the last
        // one down, which can be seconds after its own time: from when its answer came, it is over there too
        const wait = c.card === null ? 0 : Math.max(c.okTime, c.said?.what === 'ok' ? c.said.at : 0) + LINK_LIMITS.gapMs + 1_000 - clock;
        if (wait > 0 && wait <= LINK_LIMITS.gapMs + LINK_LIMITS.clockMs) {
            await settle(c, (now) => ({ ...now, nextAt: clock + wait }));
            sendSoon(wait);
            return true;
        }
        const body = await buildState(c.switches).then((s) => s.body, (e: unknown) => {
            log.warn('the message for myrsi.org could not be put together; nothing was sent', kindOf(e));
            return null;
        });
        const answer = body === null ? null : await say('state', pair, time, body);
        const after = await settle(c, (now) => (body === null
            ? { ...now, said: { what: 'unread', at: Date.now() }, nextAt: tryAgainAt(now, 'unread', Date.now()) }
            : afterAnswer(now, { rev: c.rev, time, id: pair.id }, answer, Date.now())));
        if (body !== null && !answer?.ok) log.info('a message to myrsi.org was not taken', { said: after?.said?.what ?? null, stopped: after?.stopped ?? null });
        // Too soon after the last one: once more when the minute is over. Pressed while this one was on its way: that is next
        if (after !== null && after.owed !== null && after.said?.what === 'slow_down') sendSoon(LINK_LIMITS.gapMs + 1_000);
        else if (after !== null && after.rev !== c.rev) sendSoon(1_000);
        return true;
    });
    return done === true;
}

// ── The round ──────────────────────────────────────────────────────────────────────────────────────────────────────────

let soon: ReturnType<typeof setTimeout> | null = null;
/** What somebody pressed and had to wait goes by itself, on a closed site too. The round finds it as well, if this process ends first. */
function sendSoon(ms: number): void {
    if (soon) clearTimeout(soon);
    soon = setTimeout(() => { soon = null; void quietly(() => sendOne((c) => c.owed !== null)); }, ms);
    soon.unref();
}

/** Nobody waits for it: what goes wrong is written down. */
const quietly = (work: () => Promise<unknown>): Promise<void> => work().then(() => undefined, (e: unknown) => { log.error('the round for myrsi.org failed', kindOf(e)); });

async function round(now: number): Promise<void> {
    const c = await readConnection();
    if (!c) return;
    const closed = maintenancePhase(await getPlatformSettings(), now) === 'closed';
    if (isDue(c, now, closed)) await sendOne((still, at) => isDue(still, at, closed));
}

const EVERY_MINUTES = 5;
/** Called every minute, also while the site is closed; looks on every fifth, a different one on every server. Switched off, it reads nothing. */
export async function linkMinute(now = Date.now()): Promise<void> {
    if (!linkIsOn()) return;
    const own = createHash('sha256').update(process.env.APP_URL ?? '').digest()[0] % EVERY_MINUTES;
    if (Math.floor(now / MINUTE) % EVERY_MINUTES === own) await quietly(() => round(now));
}
