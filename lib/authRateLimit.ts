// Fixed-window per-key rate limiters used inside the API dispatchers.
//
// Two instances exist today:
//  - `authLimiter` (10/min/IP) shields the unauthenticated OAuth callback
//    surface in api/services.ts (auth:discord_callback, auth:finalize_setup)
//    from credential-stuffing-style probing that would otherwise ride only the
//    global 100 req/min/IP limit on /api. Attempts across all auth:* actions
//    share one bucket so an attacker can't alternate callbacks to evade it.
//  - `portalTransferLimiter` (5/min/key) throttles org-transfer
//    recipient lookups, keyed per-user AND per-IP, to make bulk
//    account-existence enumeration expensive and audit-visible.
//
// In-memory, single-instance. If we ever scale to multiple server replicas,
// the bucket state must move to Redis or another shared store — otherwise each
// replica enforces its own limit and the effective ceiling multiplies.

import { ipKeyGenerator } from 'express-rate-limit';

const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MAX_BUCKETS = 10_000;
/** At the bucket cap, expired buckets are swept at most this often. */
const CAP_PRUNE_EVERY_MS = 1_000;

/**
 * The key an IP-keyed limiter buckets on: an IPv6 address by its /56, an IPv4 (or v4-mapped) address whole, the same
 * subnet server.ts's global limiter uses. Keyed on the whole address, one /48 (256 /56s, 100 a minute each under the
 * global limit) sends 25,600 fresh keys a minute, fills the bucket cap, and the cap then refuses every new caller. A
 * blank or 'unknown' address passes through unchanged, so the limiters' fail-open on a missing IP holds.
 */
export const IP_LIMITER_IPV6_SUBNET = 56;
export function ipLimiterKey(ip: string): string {
    return ipKeyGenerator(ip, IP_LIMITER_IPV6_SUBNET);
}

interface Bucket {
    count: number;
    windowStart: number;
}

export interface RateLimitResult {
    ok: boolean;
    /** Seconds until the bucket resets. 0 when ok is true. */
    retryAfter: number;
}

export interface RateLimiter {
    /** Record a hit for `key` and decide if it should proceed. */
    check(key: string, now?: number): RateLimitResult;
    /** Drop expired buckets. Returns the number removed. */
    prune(now?: number): number;
    /** Test-only: clear all bucket state. */
    _reset(): void;
    /** Test-only: current tracked-bucket count. */
    _bucketCount(): number;
}

export interface RateLimiterOptions {
    windowMs?: number;
    max: number;
    maxBuckets?: number;
}

/**
 * Build an independent fixed-window rate limiter. Each instance owns its own
 * bucket Map, so multiple limiters in the same process don't share state.
 *
 * Fixed-window per key: the first hit opens a `windowMs` window; subsequent
 * hits in the same window increment the counter. At the boundary a caller can
 * briefly hit 2× `max` (last hit of window N + first of window N+1) — still far
 * below the global limiter, acceptable for a brute-force/enumeration shield.
 *
 * A blank key ('' or 'unknown') fails open — the upstream global limiter and IP
 * abuse tracker still cap the connection, and we don't want one missing signal
 * to collapse every caller into a single shared bucket.
 *
 * `now` defaults to Date.now() but is injectable for tests.
 */
export function createRateLimiter({ windowMs = DEFAULT_WINDOW_MS, max, maxBuckets = DEFAULT_MAX_BUCKETS }: RateLimiterOptions): RateLimiter {
    const buckets = new Map<string, Bucket>();
    let lastCapPrune = Number.NEGATIVE_INFINITY;

    const pruneExpired = (now: number): number => {
        let removed = 0;
        for (const [key, bucket] of buckets.entries()) {
            if (now - bucket.windowStart >= windowMs) {
                buckets.delete(key);
                removed++;
            }
        }
        return removed;
    };

    return {
        check(key: string, now: number = Date.now()): RateLimitResult {
            if (!key || key === 'unknown') return { ok: true, retryAfter: 0 };

            const existing = buckets.get(key);
            if (!existing || now - existing.windowStart >= windowMs) {
                if (existing) {
                    // A window re-opens at the back of the Map, so insertion order stays window-start order and the
                    // first entry is always the oldest tracked window (the cap's answer below reads it, no scan).
                    buckets.delete(key);
                } else if (buckets.size >= maxBuckets) {
                    // Hard cap against memory growth from spray attacks. Room is made only by dropping buckets whose
                    // window has passed (at most once per CAP_PRUNE_EVERY_MS, so a spray cannot buy a full scan per
                    // request); with every tracked window still live the brand-new key is REFUSED, never let through
                    // untracked. Active buckets are never evicted. The refusal names the time until the oldest
                    // tracked window ends, the soonest room can open.
                    if (now - lastCapPrune >= CAP_PRUNE_EVERY_MS) {
                        lastCapPrune = now;
                        pruneExpired(now);
                    }
                    if (buckets.size >= maxBuckets) {
                        const oldest = buckets.values().next().value as Bucket;
                        return { ok: false, retryAfter: Math.max(1, Math.ceil((oldest.windowStart + windowMs - now) / 1000)) };
                    }
                }
                buckets.set(key, { count: 1, windowStart: now });
                return { ok: true, retryAfter: 0 };
            }

            existing.count += 1;
            if (existing.count > max) {
                const retryAfter = Math.max(1, Math.ceil((existing.windowStart + windowMs - now) / 1000));
                return { ok: false, retryAfter };
            }
            return { ok: true, retryAfter: 0 };
        },

        prune(now: number = Date.now()): number {
            return pruneExpired(now);
        },

        _reset(): void {
            buckets.clear();
            lastCapPrune = Number.NEGATIVE_INFINITY;
        },

        _bucketCount(): number {
            return buckets.size;
        },
    };
}

// --- Auth limiter: 10/min/IP across all auth:* actions (api/services.ts) ---
// 10 attempts/min/IP is well above any legitimate pace (OAuth callbacks fire
// once per login; finalize_setup is one-shot per org claim).
const authLimiter = createRateLimiter({ windowMs: 60_000, max: 10, maxBuckets: 10_000 });

export function checkAuthRateLimit(ip: string, now: number = Date.now()): RateLimitResult {
    return authLimiter.check(ipLimiterKey(ip), now);
}

/**
 * Periodic cleanup of expired auth buckets. Wire to a setInterval at server
 * startup; not invoked at import-time so tests don't accumulate timer handles.
 */
export function pruneAuthRateLimitBuckets(now: number = Date.now()): number {
    return authLimiter.prune(now);
}

/** Test-only: clear all auth bucket state. */
export function _resetAuthRateLimit(): void {
    authLimiter._reset();
}

/** Test-only: peek at current auth bucket count without mutating state. */
export function _authRateLimitBucketCount(): number {
    return authLimiter._bucketCount();
}

// --- RSI probe gate: ONE read of robertsspaceindustries.com per identity per 5 s --- The
// verification step has no button: the page watches the member's public RSI profile
// on its own cycle and moves on when the code appears. Each poll is a 10 s-bounded
// outbound fetch from the shared worker pool, and the pre-session probe
// (auth:check_rsi) is PUBLIC, so the read has to be bounded per IDENTITY rather than
// per IP — a whole org signing up from one venue shares an IP, and the auth:*
// 10/min/IP bucket would have thrown the second member's poll away as an attack.
//
// Keyed on the rsiCodeToken's nonce (pre-session) or the user id (a handle change),
// never on anything the client chooses. A gated call is not an error: the action
// answers `{ status: 'throttled', retryAfterMs }` and the client simply reschedules.
//
// A MIN-INTERVAL gate rather than a fixed window: "at most one read per 5 s" is the
// contract, and a 1-per-5s window would let the last hit of window N and the first
// of N+1 land 1 ms apart. Same in-memory, single-instance caveat as every limiter here.
export const RSI_PROBE_MIN_INTERVAL_MS = 5_000;

export interface ProbeGateResult {
    ok: boolean;
    /** Milliseconds until the next read is allowed. 0 when ok is true. */
    retryAfterMs: number;
}

export interface MinIntervalGate {
    /** Record a hit for `key` and decide if it should proceed. */
    check(key: string, now?: number): ProbeGateResult;
    /** Drop keys whose interval has elapsed. Returns the number removed. */
    prune(now?: number): number;
    /** Test-only: clear all state. */
    _reset(): void;
    /** Test-only: current tracked-key count. */
    _keyCount(): number;
}

export function createMinIntervalGate({ minIntervalMs, maxKeys = DEFAULT_MAX_BUCKETS }: { minIntervalMs: number; maxKeys?: number }): MinIntervalGate {
    const lastHit = new Map<string, number>();
    return {
        check(key: string, now: number = Date.now()): ProbeGateResult {
            // A blank key fails open for the same reason the fixed-window limiter does:
            // one missing signal must not collapse every caller into one shared bucket.
            if (!key || key === 'unknown') return { ok: true, retryAfterMs: 0 };
            const last = lastHit.get(key);
            if (last !== undefined && now - last < minIntervalMs) {
                return { ok: false, retryAfterMs: Math.max(1, minIntervalMs - (now - last)) };
            }
            if (last === undefined && lastHit.size >= maxKeys) {
                // Hard cap against a spray of fresh keys: shed the newcomer rather than
                // evicting an active one. The already-tracked identities stay gated.
                return { ok: true, retryAfterMs: 0 };
            }
            lastHit.set(key, now);
            return { ok: true, retryAfterMs: 0 };
        },
        prune(now: number = Date.now()): number {
            let removed = 0;
            for (const [key, at] of lastHit.entries()) {
                if (now - at >= minIntervalMs) { lastHit.delete(key); removed++; }
            }
            return removed;
        },
        _reset(): void { lastHit.clear(); },
        _keyCount(): number { return lastHit.size; },
    };
}

const rsiProbeGate = createMinIntervalGate({ minIntervalMs: RSI_PROBE_MIN_INTERVAL_MS, maxKeys: 50_000 });

/** `key` is a namespaced identity: `nonce:<rsiCodeToken nonce>` or `user:<id>`. */
export function checkRsiProbeGate(key: string, now: number = Date.now()): ProbeGateResult {
    return rsiProbeGate.check(key, now);
}

/** Periodic cleanup of elapsed RSI probe keys. */
export function pruneRsiProbeGate(now: number = Date.now()): number {
    return rsiProbeGate.prune(now);
}

/** Test-only: clear the RSI probe gate. */
export function _resetRsiProbeGate(): void {
    rsiProbeGate._reset();
}

// --- Portal transfer limiter: 5/min/key, keyed per-user AND per-IP ---
// Org-transfer recipient lookup reveals whether an email has a paying account
// (a feature requirement — transfers can only target an existing account). The
// message stays; this limiter + an audit event make bulk enumeration expensive
// and visible instead of removing the legitimate signal.
export const portalTransferLimiter = createRateLimiter({ windowMs: 60_000, max: 5, maxBuckets: 10_000 });

/** Periodic cleanup of expired portal-transfer buckets. */
export function prunePortalTransferBuckets(now: number = Date.now()): number {
    return portalTransferLimiter.prune(now);
}

// --- AI summary limiter: 5/min/ORG for Gemini-backed generation ------------
// intel:generate_summary and operation:generate_aar_summary call the org's BYO
// Gemini key (real cost + provider quota). They are permission-gated but were
// otherwise unbounded, so an authorized member could spam them to burn the org's
// Gemini quota / rack up cost. Keyed per-ORGANIZATION (not per-user) so the cap
// bounds total spend regardless of how many members an attacker controls; 5/min
// is well above the human "regenerate this draft" cadence. (Trade-off: one user
// can briefly exhaust the org's AI budget, but it self-resets each minute — the
// alternative, per-user keying, leaves total cost unbounded by member count.)
export const aiSummaryLimiter = createRateLimiter({ windowMs: 60_000, max: 5, maxBuckets: 10_000 });

/** Periodic cleanup of expired AI-summary buckets. */
export function pruneAiSummaryBuckets(now: number = Date.now()): number {
    return aiSummaryLimiter.prune(now);
}

// --- Star Comms write limiters: per-ORG, on top of the shard's own limits ------
// Star Comms control actions issue outbound writes to the org's external shard
// with the privileged scok_ key. They're radio:manage-gated, but an authorized
// manager could still spam them. Keyed per-ORG (bounds total regardless of how
// many managers an attacker controls). ACARS broadcasts to every operator overlay
// (the abuse/spam vector — Star Comms also "heavily rate-limits" it) so it gets a
// tight cap; assign/operation are operational so a looser cap just stops runaways.
export const starCommsAcarsLimiter = createRateLimiter({ windowMs: 60_000, max: 6, maxBuckets: 10_000 });
export const starCommsWriteLimiter = createRateLimiter({ windowMs: 60_000, max: 40, maxBuckets: 10_000 });

/** Periodic cleanup of expired Star Comms buckets. */
export function pruneStarCommsBuckets(now: number = Date.now()): number {
    return starCommsAcarsLimiter.prune(now) + starCommsWriteLimiter.prune(now);
}

// --- Radio-token limiter: per user per org, per DAY --------------------------
// Every join mints a LiveKit AccessToken, and LiveKit bills by participant minutes
// against the ORG's own credentials (getOrgSecret). Nothing bounded how many a member
// could mint: radio:token is a member-tier action, the authorization check that precedes
// it is per-room rather than per-rate, and each token is valid for 6h — so a script on a
// valid session could mint tokens in a loop and run up an unbounded bill on the org's
// LiveKit account, or park hundreds of concurrent participants in a room. Sized far above
// human use: joining a channel twenty times a day, ten days' worth, is 200. The refusal
// names the number (lib/radio.ts).
export const RADIO_TOKENS_PER_DAY = 200;
export const radioTokenLimiter = createRateLimiter({ windowMs: 24 * 60 * 60_000, max: RADIO_TOKENS_PER_DAY, maxBuckets: 50_000 });

/** Periodic cleanup of expired radio-token buckets. */
export function pruneRadioTokenBuckets(now: number = Date.now()): number {
    return radioTokenLimiter.prune(now);
}

// --- Comms limiters: per member per org, per MINUTE ----------
// Each bounds one member who scripts a voice action against the shared pool, the org's LiveKit account
// or everyone's bell, and sits far above what a person does by hand:
//   comms:move        an order names up to 25 members, each read against the floor and told: 30 orders;
//   comms:call        an all-stations call rings everyone on a net: 10;
//   comms:call_reach  the composer asks on open and as the sender types (the EAM reach's bound): 20;
//   radio:set_listen  one LiveKit UpdateParticipant each, and a hot swap is two: 30;
//   radio:lease       the dock renews every 30 s and on each change to its set: 6.
export const commsMoveLimiter = createRateLimiter({ windowMs: 60_000, max: 30, maxBuckets: 50_000 });
export const commsCallLimiter = createRateLimiter({ windowMs: 60_000, max: 10, maxBuckets: 50_000 });
export const commsReachLimiter = createRateLimiter({ windowMs: 60_000, max: 20, maxBuckets: 50_000 });
export const voiceListenLimiter = createRateLimiter({ windowMs: 60_000, max: 30, maxBuckets: 50_000 });
export const voiceLeaseLimiter = createRateLimiter({ windowMs: 60_000, max: 6, maxBuckets: 50_000 });
// A manager's "sign out everywhere" (admin:revoke_user_sessions) ends a member's sessions once a minute at most, per
// manager per member per org; a held loop would keep them signed out of the console that could answer it, and one manager's
// revoke must not hold another's for the minute.
export const sessionRevokeLimiter = createRateLimiter({ windowMs: 60_000, max: 1, maxBuckets: 50_000 });
// The Discord bot: 10 commands or buttons a minute per member; a member typing into an autocomplete asks once a keystroke, on its own bucket.
export const botCommandLimiter = createRateLimiter({ windowMs: 60_000, max: 10, maxBuckets: 50_000 });
export const botAutocompleteLimiter = createRateLimiter({ windowMs: 60_000, max: 120, maxBuckets: 50_000 });

/** Periodic cleanup of the comms limiters' expired buckets. */
export function pruneCommsVoiceBuckets(now: number = Date.now()): number {
    return commsMoveLimiter.prune(now) + commsCallLimiter.prune(now) + commsReachLimiter.prune(now)
        + voiceListenLimiter.prune(now) + voiceLeaseLimiter.prune(now)
        + botCommandLimiter.prune(now) + botAutocompleteLimiter.prune(now);
}

// --- HR self-service submission limiter: 5/HOUR per user per org -------------
// hr:create_application is gated on user:manage:self — "any valid session" — and
// each self filing writes an hr_applications row, an application log entry AND a push
// notification to every HR staffer in the org. Unbounded, one member could bury
// the recruiting queue and spam every recruiter's device. The RECRUITER entry
// points (a recruiter filing for someone else) are deliberately exempt: filing
// twenty case files in an afternoon is the job.
export const hrSelfApplicationLimiter = createRateLimiter({ windowMs: 60 * 60_000, max: 5, maxBuckets: 50_000 });

// --- People Ops sponsor look-up limiter: 10/HOUR per applicant per org ---------------
// hr:apply names a sponsor by exact handle, and any session (a Client included) reaches it. The answer is one for every
// miss, but a look-up that lands still says a member holds that handle, so the look-ups are bounded per applicant: ten an
// hour is far above anyone typing a sponsor's handle and far below an enumeration of the roster.
export const hrSponsorLookupLimiter = createRateLimiter({ windowMs: 60 * 60_000, max: 10, maxBuckets: 50_000 });

/** Periodic cleanup of expired HR-submission and sponsor look-up buckets. */
export function pruneHrApplicationBuckets(now: number = Date.now()): number {
    return hrSelfApplicationLimiter.prune(now) + hrSponsorLookupLimiter.prune(now);
}

// --- EAM reach limiter: 20/min per member per org ------------------
// broadcast:eam_reach runs the receive-set role walk, one counting function over the org's members
// (with a push-subscription join), a LiveKit room read (cached 15 s per org) and a Discord channel
// list (cached 60 s). The composer asks on open and as the sender pauses; twenty a minute is far
// above that and still bounds a holder who scripts it against the shared pool.
export const eamReachLimiter = createRateLimiter({ windowMs: 60_000, max: 20, maxBuckets: 50_000 });

/** Periodic cleanup of expired EAM-reach buckets. */
export function pruneEamReachBuckets(now: number = Date.now()): number {
    return eamReachLimiter.prune(now);
}

// --- Ledger search limiter: 40/min per member per org -----------
// A searched ledger page (`finance_ledger?q=`) or a searched export reads the names it matches, the
// visibility of up to 900 operations, and one regex scan of the org's ledger per leg (a leg per 100
// visible operations) with an exact count each: about ten times an unsearched page. The field sends a
// search once typing pauses, and paging re-reads; forty a minute is far above a person at the keys and
// still bounds a finance:view holder who scripts it against the shared pool.
export const LEDGER_SEARCHES_PER_MINUTE = 40;
export const ledgerSearchLimiter = createRateLimiter({ windowMs: 60_000, max: LEDGER_SEARCHES_PER_MINUTE, maxBuckets: 50_000 });

/** Periodic cleanup of expired ledger-search buckets. */
export function pruneLedgerSearchBuckets(now: number = Date.now()): number {
    return ledgerSearchLimiter.prune(now);
}

// --- Search limiter: 60/min per member per org -----------------
// `search:global` reads every searched kind (SEARCH_KINDS) through their own gates, each a read or two on the shared service-role pool.
// The page makes three calls a search and debounces 600 ms, so sixty a minute is twenty searches: far above a person at the keys, and a
// scripted member burns only their own bucket.
export const SEARCHES_PER_MINUTE = 60;
export const searchLimiter = createRateLimiter({ windowMs: 60_000, max: SEARCHES_PER_MINUTE, maxBuckets: 50_000 });

/** Periodic cleanup of expired search buckets. */
export function pruneSearchBuckets(now: number = Date.now()): number {
    return searchLimiter.prune(now);
}

// --- The week's limiter: 60/min per member per org -------------------------------------------
// `week:read` reads each asked kind through its own gate in the week's lane of the search pool. Sized to the page's own
// arithmetic: a first read of a week or scope is 2 calls (two bands), signal-driven re-reads at most one call per tab per
// 10 s (6 a minute), a week stepped back to within a minute is redrawn with no call; two tabs spend at most 12 a minute
// automatically, leaving 48 for stepping and Try again.
export const WEEK_READS_PER_MINUTE = 60;
export const weekLimiter = createRateLimiter({ windowMs: 60_000, max: WEEK_READS_PER_MINUTE, maxBuckets: 50_000 });

/** Periodic cleanup of expired week buckets. */
export function pruneWeekBuckets(now: number = Date.now()): number {
    return weekLimiter.prune(now);
}

// --- Election projection limiter: 20/min per member per org -----
// `gov_election_projection` counts the election's ballots exactly: up to 200 pages of the ballots table on the
// shared service-role pool, plus the registry's head count, on every call. An officer's booth reads it on open and
// on a refresh; twenty a minute is far above that and still bounds an officer who scripts it. Every call counts,
// the ONE 404 included, so the limit says nothing about the election.
export const GOV_PROJECTIONS_PER_MINUTE = 20;
export const govProjectionLimiter = createRateLimiter({ windowMs: 60_000, max: GOV_PROJECTIONS_PER_MINUTE, maxBuckets: 50_000 });

/** Periodic cleanup of expired election-projection buckets. */
export function pruneGovProjectionBuckets(now: number = Date.now()): number {
    return govProjectionLimiter.prune(now);
}

// /api/portal is mounted with NO route-specific middleware (server.ts), so every
// action in the portal dispatcher inherits only the global 100/min/IP apiLimiter —
// while each of its neighbours got tighter treatment (/api/portal/upload 20/min,
// auth:* 10/min, /api/public 30/min).
//
// Keyed `${action}:${actorUid}` so one wedged screen cannot spend another action's
// budget, and so a non-admin probing these endpoints only ever burns its own bucket.
//
// THREE buckets because the workloads are not comparable:
//  * platformSweepLimiter — a full pass over every tenant (scan/repair client roles,
//    recompute member counts) or a full external catalogue pull. 5 per 10 minutes is
//    far above "run it, look at the result, run it again".
//  * platformChunkSweepLimiter; THE TRAP. platform:sync_item_catalog and
//    sync_item_attributes are CHUNKED by UEX category.
//  * platformHeavyReadLimiter — interactive god-view reads that fan out per tenant
//    (5,000 customer rows + a GoTrue user-list join, one query per org for the Discord
//    view). Per-minute, because a human refreshing a screen is the normal caller.
//
// Same in-memory, single-instance caveat as every limiter in this file: with multiple
// replicas each enforces its own copy and the effective ceiling multiplies.
export const platformSweepLimiter = createRateLimiter({ windowMs: 10 * 60_000, max: 5, maxBuckets: 1_000 });
export const platformChunkSweepLimiter = createRateLimiter({ windowMs: 10 * 60_000, max: 150, maxBuckets: 1_000 });
export const platformHeavyReadLimiter = createRateLimiter({ windowMs: 60_000, max: 20, maxBuckets: 1_000 });

/**
 * The CUSTOMER-facing half of the portal dispatcher's per-action bounds: cheap org:*
 * mutations that any signed-in owner can call in a loop against their own org.
 *
 * These are not expensive to serve — that is the point. Each one is a small write, but
 * each one ALSO appends a permanent row to platform_audit_log through the dispatcher's
 * backstop, and that table is the durable forensic record read by the Audit Logs screen.
 * Unbounded, a single owner with a script could inflate it indefinitely. Note the two
 * halves of the fix: this caps the BURST, and PRUNABLE_AUDIT_ACTIONS (lib/db/platform.ts)
 * caps the accumulation for the low-value action types. Neither alone is enough.
 *
 * maxBuckets is sized for owners, not for the single platform admin — the key is
 * per-actor, so the bucket count tracks the customer base.
 *
 * 20/minute is far above any human cadence: the org settings form saves FOUR settings in
 * one burst, and a role-change spree is single digits.
 */
export const portalOrgMutationLimiter = createRateLimiter({ windowMs: 60_000, max: 20, maxBuckets: 10_000 });

/**
 * The portal's 30 s re-read (org:portal_poll), per actor: a visible tab asks twice a minute and once on each return to view, so
 * 60 a minute holds an owner with a score of tabs open and still stops a script looping it. Sized for owners, as above.
 */
export const portalPollLimiter = createRateLimiter({ windowMs: 60_000, max: 60, maxBuckets: 10_000 });

/** Periodic cleanup of expired platform-action buckets (all five). */
export function prunePlatformActionBuckets(now: number = Date.now()): number {
    return platformSweepLimiter.prune(now) + platformChunkSweepLimiter.prune(now)
        + platformHeavyReadLimiter.prune(now) + portalOrgMutationLimiter.prune(now) + portalPollLimiter.prune(now);
}

// --- Org-create limiter: 5/HOUR, keyed per-user AND per-IP -------------------
// New-org creation is the highest-cost signup-funnel action: it seeds a full org
// (plus a SETUP claim code) on the free tier and mints a Stripe Checkout Session on
// paid tiers. /api/ is carved out of the domain managed-challenge, so a script on a
// valid session could otherwise loop it. Keyed per-owner AND per-IP so neither one
// account nor one IP can mass-create; 5/hour is far above the human "create my org"
// cadence (including payment retries / resume).
export const orgCreateLimiter = createRateLimiter({ windowMs: 60 * 60_000, max: 5, maxBuckets: 10_000 });

/** Periodic cleanup of expired org-create buckets. */
export function pruneOrgCreateBuckets(now: number = Date.now()): number {
    return orgCreateLimiter.prune(now);
}
