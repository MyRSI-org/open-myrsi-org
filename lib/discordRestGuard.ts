// The platform-wide Discord REST guard. Server only.
//
// Every org's Discord calls leave from the same address, and Discord bars an address from its API for about an hour once it
// has answered 10,000 invalid requests (401, 403, or a 429 outside the shared scope) in 10 minutes. One org's broken token, or
// its staff driving a broken one, must never cost every org its sign-in and its bot. `discordFetch` (lib/discord.ts) asks this
// file before each call and tells it each answer; nothing else keeps the state. A call is judged by its CALLER (the credential
// in its header, hashed) and its ORG (the scope the call names, else the org whose token lib/secrets.ts last resolved to that
// credential, `noteDiscordCredential`). In order:
//   1. A token Discord answered 401 is rejected: no call goes out with it again (24 h, or until a new token is saved, which is
//      a different token). The answer is a 401 of our own.
//   2. A caller (one token) that draws DISCORD_INVALID_PER_CALLER invalid answers in the window is held to the window's end:
//      its calls answer the status that tipped it (a guild that kicked the bot answers 403) without a call.
//   3. An org that draws DISCORD_INVALID_PER_ORG invalid answers in the window, across any number of tokens and secrets, is
//      held to the window's end: every call of that org answers a 429 of our own. A token rotated per call is still that org's.
//   4. Discord's own limits are honoured: a 429 holds its route (or, when Discord says global, the whole token) for its
//      Retry-After, and a bucket answered with X-RateLimit-Remaining 0 is held to its reset. A wait of at most
//      DISCORD_SHORT_WAIT_MS is waited out; a longer one answers a 429 of our own with the wait in it.
//   5. The platform ceiling: invalid answers across the process in the window. A caller is PROVEN when Discord answered it a
//      2xx in the last DISCORD_PROVEN_MS (a user's bearer token is proven by the exchange that minted it), an org when any of
//      its calls was. At DISCORD_INVALID_CEILING a caller or org that drew an invalid answer in the window is held, and so is a
//      credential neither proven nor named to an org (a fresh token goes out only for a clean org, once, until that org draws
//      one); the trip is logged as an error once. At DISCORD_INVALID_HARD_CEILING, half of Discord's limit, only proven, clean
//      callers pass: a known-good bot, a signed-in member's bearer token, and the OAuth exchange of a clean org that has signed
//      someone in. The ceiling is never a platform-wide stop for sign-in. At DISCORD_INVALID_LAST_RESORT every call is held:
//      past it Discord's own bar would stop the same calls for an hour.
// Every threshold counts the calls IN FLIGHT as well as the answers drawn: a call is admitted only while the invalid answers
// counted plus the calls still waiting on Discord stay under each threshold (the caller's, the org's, and the platform's), so a
// concurrent burst can never put more calls on the wire than the thresholds allow, whatever Discord answers them. A call holds
// its slot from admission (`admitDiscordCall`) until its answer is told or it fails (`DiscordCallSlot.release`).
// A held answer carries `x-myrsi-held: 1` and no Discord words. Nothing here logs a token, a hash of one or an address.
// One process serves this app, so the counts are per process.
import { createHash } from 'node:crypto';
import { log as baseLog } from './log.js';

const log = baseLog.child({ module: 'discordRestGuard' });

export const DISCORD_INVALID_WINDOW_MS = 10 * 60_000;
export const DISCORD_REJECTED_TOKEN_MS = 24 * 60 * 60_000;
export const DISCORD_INVALID_PER_CALLER = 50;
export const DISCORD_INVALID_PER_ORG = 100;
export const DISCORD_INVALID_CEILING = 2_000;
export const DISCORD_INVALID_HARD_CEILING = 5_000;
export const DISCORD_INVALID_LAST_RESORT = 9_000;
/** How long a 2xx vouches for a caller or an org at the ceiling. */
export const DISCORD_PROVEN_MS = 24 * 60 * 60_000;
export const DISCORD_SHORT_WAIT_MS = 2_000;
/** The longest any one Retry-After or reset is believed: a header past it is a bad header, not a reason to hold for a day. */
const LONGEST_HOLD_MS = 60 * 60_000;
/** The most callers and routes remembered; past it the oldest go first. */
const MAX_REMEMBERED = 10_000;
const BUCKET_MS = 60_000;

export const HELD_HEADER = 'x-myrsi-held';

/** Who is calling: a bot token, a user's bearer token, or no credential in a header (the OAuth exchange). Hashed, never kept raw. */
type CallerKey = string;
const ANON: CallerKey = 'anon';
/** The org key of the platform's own OAuth client (an exchange with no org). Org ids are UUIDs, so it names no tenant. */
export const DISCORD_PLATFORM_SCOPE = 'platform';

/** What a call says about itself beyond its header: the org it is made for, when the caller knows it. */
export interface DiscordCallScope {
    organizationId?: string | null;
}

interface CallerState {
    windowStart: number;
    invalid: number;
    heldUntil: number;
    heldStatus: 401 | 403 | 429;
}

interface OrgState {
    windowStart: number;
    invalid: number;
    heldUntil: number;
}

const rejected = new Map<CallerKey, number>();
const callers = new Map<CallerKey, CallerState>();
/** Each credential's org, as lib/secrets.ts last resolved it (or the exchange that minted it). */
const credentialOrgs = new Map<CallerKey, string>();
/** The last 2xx Discord gave a caller, and an org. Only an answer from Discord enters these, so a garbage token never does. */
const provenCallers = new Map<CallerKey, number>();
const provenOrgs = new Map<string, number>();
const orgs = new Map<string, OrgState>();
const routes = new Map<string, number>();
/** Invalid answers per minute, the last ten minutes' worth. */
const buckets = new Map<number, number>();
/** Calls admitted and not yet answered: per caller, per org, and in all. */
const inflightCallers = new Map<CallerKey, number>();
const inflightOrgs = new Map<string, number>();
let inflightTotal = 0;
let ceilingLogged = false;
let hardCeilingLogged = false;
let lastResortLogged = false;

function remember<V>(map: Map<string, V>, key: string, value: V): void {
    map.delete(key);
    map.set(key, value);
    while (map.size > MAX_REMEMBERED) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
    }
}

function authorizationOf(init: RequestInit | undefined): string | null {
    if (!init?.headers) return null;
    try {
        return new Headers(init.headers).get('authorization');
    } catch {
        return null;
    }
}

const digest = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 32);

function callerKeyOfAuthorization(auth: string | null): CallerKey {
    if (!auth) return ANON;
    const [scheme, ...rest] = auth.trim().split(/\s+/);
    const credential = rest.join(' ');
    if (!credential) return ANON;
    return `${scheme.toLowerCase()}:${digest(credential)}`;
}

const callerKeyOf = (init: RequestInit | undefined): CallerKey => callerKeyOfAuthorization(authorizationOf(init));

/**
 * A credential's org, told by whoever resolved it (lib/secrets.ts for a bot token, the OAuth exchange for the bearer token it
 * minted), so every call made with it counts toward that org whichever path makes it. `minted`: Discord itself just issued it
 * (the exchange's answer), so it is proven from the start. `authorization` is the header value (`Bot <token>`,
 * `Bearer <token>`); only its hash is kept.
 */
export function noteDiscordCredential(authorization: string, opts: { organizationId?: string | null; minted?: boolean } = {}): void {
    const caller = callerKeyOfAuthorization(authorization);
    if (caller === ANON) return;
    if (opts.organizationId) remember(credentialOrgs, caller, opts.organizationId);
    if (opts.minted) remember(provenCallers, caller, Date.now());
}

function orgOf(caller: CallerKey, scope: DiscordCallScope | undefined): string | null {
    if (scope?.organizationId) return scope.organizationId;
    if (caller === ANON) return null;
    return credentialOrgs.get(caller) ?? null;
}

const recent = (at: number | undefined, now: number): boolean => at !== undefined && now - at < DISCORD_PROVEN_MS;

const MAJOR = new Set(['channels', 'guilds', 'webhooks']);
const SNOWFLAKE = /^[0-9]{17,20}$/;

/** The route as Discord's buckets see it: the method, the path with its major id kept and every other id (and an emoji) folded. */
function routeKeyOf(input: string, method: string): string {
    let path: string;
    try {
        path = new URL(input).pathname;
    } catch {
        path = input.split('?')[0];
    }
    const segs = path.replace(/^\/api\/v\d+/, '').split('/').filter(Boolean);
    const out: string[] = [];
    for (let i = 0; i < segs.length; i++) {
        const seg = segs[i];
        if (i === 1 && MAJOR.has(segs[0])) { out.push(seg); continue; }
        if (i === 2 && segs[0] === 'webhooks') { out.push(':token'); continue; }
        if (segs[i - 1] === 'reactions') { out.push(':emoji'); break; }
        out.push(SNOWFLAKE.test(seg) ? ':id' : seg);
    }
    return `${method.toUpperCase()} /${out.join('/')}`;
}

function invalidInWindow(now: number): number {
    const since = Math.floor((now - DISCORD_INVALID_WINDOW_MS) / BUCKET_MS);
    let total = 0;
    for (const [minute, count] of buckets) {
        if (minute <= since) buckets.delete(minute);
        else total += count;
    }
    return total;
}

/** A refusal of our own: the status, our wait for a 429, never Discord's words. */
function heldAnswer(status: number, waitMs: number | null): Response {
    const headers: Record<string, string> = { 'content-type': 'application/json', [HELD_HEADER]: '1' };
    const body: Record<string, unknown> = {};
    if (status === 429) {
        const seconds = Math.max(1, Math.ceil((waitMs ?? 1000) / 1000));
        headers['retry-after'] = String(seconds);
        body.retry_after = seconds;
        body.global = false;
    }
    return new Response(JSON.stringify(body), { status, headers });
}

/** Whether an answer is one of the guard's own (no call went out). */
export function isHeldAnswer(res: Response): boolean {
    return headerOf(res, HELD_HEADER) === '1';
}

/** The most a timer is believed to end short of Date.now(): the event loop's clock is cut to whole milliseconds (`pause`). */
const TIMER_SHORTFALL_MS = 5;

/**
 * Waits `ms` as the guard counts time, by Date.now(). A timer runs on the event loop's own clock (a monotonic one cut to whole
 * milliseconds), so it can end a millisecond or so before Date.now() has moved `ms`: re-judged then, a route waited out to its
 * reset would still be held and the call answered a 429 of our own. A shortfall of at most TIMER_SHORTFALL_MS is waited too;
 * a larger one (a wall clock set back, a clock that is not the timers') is not, and the call is judged as it stands.
 */
async function pause(ms: number): Promise<void> {
    const until = Date.now() + ms;
    await timer(ms);
    for (let left = until - Date.now(); left > 0 && left <= TIMER_SHORTFALL_MS; left = until - Date.now()) await timer(left);
}

const timer = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

const bump = <K>(map: Map<K, number>, key: K, by: number): void => {
    const next = (map.get(key) ?? 0) + by;
    if (next <= 0) map.delete(key);
    else map.set(key, next);
};

/** A call admitted: it holds its place in every count until it is released (once; a second release does nothing). */
export interface DiscordCallSlot {
    release(): void;
}

function reserve(caller: CallerKey, org: string | null): DiscordCallSlot {
    if (caller !== ANON) bump(inflightCallers, caller, 1);
    if (org !== null) bump(inflightOrgs, org, 1);
    inflightTotal += 1;
    let released = false;
    return {
        release() {
            if (released) return;
            released = true;
            if (caller !== ANON) bump(inflightCallers, caller, -1);
            if (org !== null) bump(inflightOrgs, org, -1);
            inflightTotal = Math.max(0, inflightTotal - 1);
        },
    };
}

/**
 * Before a call: the slot it holds while it is made, or the answer to give in its place. A route held for at most
 * DISCORD_SHORT_WAIT_MS is waited out here and the call judged again. The judgment and the reservation run with no wait
 * between them, so no two calls are admitted on the same count. The caller MUST release the slot once the answer is told
 * (`noteDiscordAnswer`) or the call fails.
 */
export async function admitDiscordCall(
    input: string, init: RequestInit | undefined, scope?: DiscordCallScope,
): Promise<{ held: Response; slot?: undefined } | { held?: undefined; slot: DiscordCallSlot }> {
    const caller = callerKeyOf(init);
    const org = orgOf(caller, scope);
    for (let waited = false; ; waited = true) {
        const verdict = judgeCall(input, init, caller, org, Date.now());
        if (verdict instanceof Response) return { held: verdict };
        if (verdict === null) return { slot: reserve(caller, org) };
        if (waited) return { held: heldAnswer(429, verdict.waitMs) };
        await pause(verdict.waitMs);
    }
}

/**
 * Before a call, judged only (no slot is kept): null to make it, or the answer to give in its place. For a reader that only
 * asks; a call that is made goes through `admitDiscordCall`.
 */
export async function beforeDiscordCall(input: string, init: RequestInit | undefined, scope?: DiscordCallScope): Promise<Response | null> {
    const admitted = await admitDiscordCall(input, init, scope);
    if (admitted.held) return admitted.held;
    admitted.slot.release();
    return null;
}

/** The answer in a call's place, a short wait on its route, or null to make it. Synchronous: no count moves while it runs. */
function judgeCall(input: string, init: RequestInit | undefined, caller: CallerKey, org: string | null, now: number): Response | { waitMs: number } | null {
    const rejectedUntil = rejected.get(caller);
    if (rejectedUntil !== undefined) {
        if (rejectedUntil > now) return heldAnswer(401, null);
        rejected.delete(caller);
    }

    const state = callers.get(caller);
    if (state && state.heldUntil > now) return heldAnswer(state.heldStatus, state.heldUntil - now);

    const orgState = org === null ? undefined : orgs.get(org);
    if (orgState && orgState.heldUntil > now) return heldAnswer(429, orgState.heldUntil - now);

    // In flight counts as drawn: a caller or org with as many calls out as its threshold has room for waits for an answer before
    // it sends another. The wait is short: it ends when one of its own calls is answered.
    const callerInvalid = state !== undefined && now - state.windowStart < DISCORD_INVALID_WINDOW_MS ? state.invalid : 0;
    if (caller !== ANON && callerInvalid + (inflightCallers.get(caller) ?? 0) >= DISCORD_INVALID_PER_CALLER) return heldAnswer(429, 1000);
    const orgInvalid = orgState !== undefined && now - orgState.windowStart < DISCORD_INVALID_WINDOW_MS ? orgState.invalid : 0;
    if (org !== null && orgInvalid + (inflightOrgs.get(org) ?? 0) >= DISCORD_INVALID_PER_ORG) return heldAnswer(429, 1000);

    const invalid = invalidInWindow(now) + inflightTotal;
    if (invalid >= DISCORD_INVALID_CEILING) {
        const callerDirty = caller !== ANON && state !== undefined && state.invalid > 0 && now - state.windowStart < DISCORD_INVALID_WINDOW_MS;
        const orgDirty = orgState !== undefined && orgState.invalid > 0 && now - orgState.windowStart < DISCORD_INVALID_WINDOW_MS;
        const callerProven = caller !== ANON && recent(provenCallers.get(caller), now);
        const orgProven = org !== null && recent(provenOrgs.get(org), now);
        let passes: boolean;
        if (invalid >= DISCORD_INVALID_LAST_RESORT) {
            if (!lastResortLogged) {
                lastResortLogged = true;
                log.error('Discord invalid answers reached the last resort: every Discord call is held until the window drains', {
                    invalid, ceiling: DISCORD_INVALID_LAST_RESORT, windowMs: DISCORD_INVALID_WINDOW_MS,
                });
            }
            passes = false;
        } else if (invalid >= DISCORD_INVALID_HARD_CEILING) {
            if (!hardCeilingLogged) {
                hardCeilingLogged = true;
                log.error('Discord invalid answers reached the hard ceiling: only proven, clean callers pass until the window drains', {
                    invalid, ceiling: DISCORD_INVALID_HARD_CEILING, windowMs: DISCORD_INVALID_WINDOW_MS,
                });
            }
            passes = !callerDirty && !orgDirty && (caller === ANON ? orgProven : callerProven);
        } else {
            // A fresh credential goes out only for an org that has drawn no invalid answer in the window: a token rotated per
            // call costs Discord one answer per org, never one per token.
            passes = !callerDirty && !orgDirty && (caller === ANON ? org !== null : (callerProven || org !== null));
        }
        if (!passes) {
            const wait = callerDirty && state ? state.windowStart + DISCORD_INVALID_WINDOW_MS - now : BUCKET_MS;
            return heldAnswer(429, wait);
        }
    }

    const routeKey = `${caller} ${routeKeyOf(input, init?.method ?? 'GET')}`;
    const routeUntil = routes.get(routeKey);
    if (routeUntil !== undefined) {
        const wait = routeUntil - now;
        if (wait <= 0) routes.delete(routeKey);
        else if (wait <= DISCORD_SHORT_WAIT_MS) return { waitMs: wait };
        else return heldAnswer(429, wait);
    }
    return null;
}

function countInvalid(caller: CallerKey, org: string | null, status: 401 | 403 | 429, now: number): void {
    const minute = Math.floor(now / BUCKET_MS);
    buckets.set(minute, (buckets.get(minute) ?? 0) + 1);
    const invalid = invalidInWindow(now);
    if (invalid >= DISCORD_INVALID_CEILING && !ceilingLogged) {
        ceilingLogged = true;
        log.error('Discord invalid answers reached the platform ceiling: callers that drew one, and unproven ones, are held', {
            invalid, ceiling: DISCORD_INVALID_CEILING, windowMs: DISCORD_INVALID_WINDOW_MS,
        });
    } else if (invalid < DISCORD_INVALID_CEILING / 2) {
        ceilingLogged = false;
        hardCeilingLogged = false;
        lastResortLogged = false;
    }
    if (org !== null) {
        let o = orgs.get(org);
        if (!o || now - o.windowStart >= DISCORD_INVALID_WINDOW_MS) o = { windowStart: now, invalid: 0, heldUntil: 0 };
        o.invalid += 1;
        if (o.invalid >= DISCORD_INVALID_PER_ORG && o.heldUntil <= now) {
            o.heldUntil = o.windowStart + DISCORD_INVALID_WINDOW_MS;
            log.warn('an org\'s Discord calls drew too many invalid answers: the org is held to the window\'s end', {
                organizationId: org === DISCORD_PLATFORM_SCOPE ? null : org, status, invalid: o.invalid, heldMs: o.heldUntil - now,
            });
        }
        remember(orgs, org, o);
    }
    // The OAuth exchange carries no credential in a header: it is every sign-in's, never held as one caller (its org's
    // invalid_client is held by the exchange itself, lib/discord.ts, and its org's count above).
    if (caller === ANON) return;
    let state = callers.get(caller);
    if (!state || now - state.windowStart >= DISCORD_INVALID_WINDOW_MS) {
        state = { windowStart: now, invalid: 0, heldUntil: 0, heldStatus: status };
    }
    state.invalid += 1;
    if (state.invalid >= DISCORD_INVALID_PER_CALLER && state.heldUntil <= now) {
        state.heldUntil = state.windowStart + DISCORD_INVALID_WINDOW_MS;
        state.heldStatus = status;
        log.warn('a Discord caller drew too many invalid answers: it is held to the window\'s end', {
            status, invalid: state.invalid, heldMs: state.heldUntil - now,
        });
    }
    remember(callers, caller, state);
}

/** What the guard reads of an answer: its status and, where present, its headers (the gateway's fetch may carry none). */
export interface DiscordAnswerLike {
    status: number;
    headers?: unknown;
}

/** One header of an answer; null when it has none (or no headers at all: a stand-in answer in a test, or a broken one). */
function headerOf(res: DiscordAnswerLike, name: string): string | null {
    const headers = res.headers as { get?: (n: string) => string | null } | undefined;
    if (!headers || typeof headers.get !== 'function') return null;
    try {
        return headers.get(name) ?? null;
    } catch {
        return null;
    }
}

function secondsHeader(res: DiscordAnswerLike, name: string): number | null {
    const raw = headerOf(res, name);
    if (raw === null || raw.trim() === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : null;
}

/** After an answer from Discord: its limits and, for an invalid one, the counts. Never reads the body. */
export function noteDiscordAnswer(input: string, init: RequestInit | undefined, res: DiscordAnswerLike, scope?: DiscordCallScope): void {
    const now = Date.now();
    const caller = callerKeyOf(init);
    const org = orgOf(caller, scope);
    const status = res.status;
    if (status >= 200 && status < 300) {
        if (caller !== ANON) remember(provenCallers, caller, now);
        if (org !== null) remember(provenOrgs, org, now);
    }
    const routeKey = `${caller} ${routeKeyOf(input, init?.method ?? 'GET')}`;
    const resetAfter = secondsHeader(res, 'x-ratelimit-reset-after');

    if (status === 429) {
        const retry = secondsHeader(res, 'retry-after') ?? resetAfter ?? 1;
        const holdMs = Math.min(Math.max(Math.ceil(retry * 1000), 1), LONGEST_HOLD_MS);
        const rateScope = headerOf(res, 'x-ratelimit-scope');
        const isGlobal = headerOf(res, 'x-ratelimit-global') === 'true' || rateScope === 'global';
        if (isGlobal && caller !== ANON) {
            const state = callers.get(caller) ?? { windowStart: now, invalid: 0, heldUntil: 0, heldStatus: 429 as const };
            state.heldUntil = Math.max(state.heldUntil, now + holdMs);
            state.heldStatus = 429;
            remember(callers, caller, state);
        } else {
            remember(routes, routeKey, now + holdMs);
        }
        if (rateScope !== 'shared') countInvalid(caller, org, 429, now);
        return;
    }

    if (headerOf(res, 'x-ratelimit-remaining') === '0' && resetAfter !== null && resetAfter > 0) {
        remember(routes, routeKey, now + Math.min(Math.ceil(resetAfter * 1000), LONGEST_HOLD_MS));
    }

    if (status === 401) {
        if (caller !== ANON) {
            remember(rejected, caller, now + DISCORD_REJECTED_TOKEN_MS);
            log.warn('Discord rejected a token: no call goes out with it until a new one is saved');
        }
        countInvalid(caller, org, 401, now);
    } else if (status === 403) {
        countInvalid(caller, org, 403, now);
    }
}

/** What the guard holds now, counts only: for a test and for a status line. */
export function discordRestGuardState(): { invalidInWindow: number; inFlight: number; rejectedTokens: number; heldCallers: number; heldOrgs: number; heldRoutes: number } {
    const now = Date.now();
    let heldCallers = 0;
    for (const s of callers.values()) if (s.heldUntil > now) heldCallers++;
    let heldOrgs = 0;
    for (const o of orgs.values()) if (o.heldUntil > now) heldOrgs++;
    let heldRoutes = 0;
    for (const until of routes.values()) if (until > now) heldRoutes++;
    let rejectedTokens = 0;
    for (const until of rejected.values()) if (until > now) rejectedTokens++;
    return { invalidInWindow: invalidInWindow(now), inFlight: inflightTotal, rejectedTokens, heldCallers, heldOrgs, heldRoutes };
}

/** Test seam: the guard starts empty. */
export function _resetDiscordRestGuard(): void {
    rejected.clear();
    callers.clear();
    credentialOrgs.clear();
    provenCallers.clear();
    provenOrgs.clear();
    orgs.clear();
    routes.clear();
    buckets.clear();
    inflightCallers.clear();
    inflightOrgs.clear();
    inflightTotal = 0;
    ceilingLogged = false;
    hardCeilingLogged = false;
    lastResortLogged = false;
}
