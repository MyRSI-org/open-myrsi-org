import { createRateLimiter } from '../authRateLimit.js';
import { resolveFeedScope, resolveFeedScopeOfKey, FeedScopeUnavailable, type FeedClient, type FeedGateFacts, type FeedScope, type VerifiedFeedKey } from './feedScope.js';
import { appendShareLedger, type ShareLedgerEntry } from './alliances/ledger.js';
import { log as baseLog } from '../log.js';
import { moduleOn } from '../modules.js';

const log = baseLog.child({ module: 'db.feedGate' });

/** The words a feed is refused in while its org has the sharing it comes from switched off. */
export const MODULE_OFF_FEED_WORDS = 'This org has switched off the sharing this feed comes from.';
/**
 * Is this org allowed to serve its federation feed right now?
 *
 * Lives here rather than in api/query.ts because there are TWO entry points into
 * feed data and only one of them was going through the gate.
 *
 * `resolveContext` already refuses to render a suspended org's dashboards and
 * lib/db/public.ts refuses its public page. The HTTP feed handler was given the
 * same check for the reason written at its call site: "the feed derives its org
 * from the API KEY, not the host, so it never passed through that check and a
 * suspended org kept federating."
 *
 * But that check sat on the HTTP handler only — and every hosted tenant-to-tenant
 * feed URL is same-platform, so syncTrustedFeeds takes the direct-DB branch
 * (deliberately, to survive container DNS/TLS loopback problems) and never touches
 * the handler at all. The kill switch worked against the outside world and not
 * against the case it was actually written for.
 */
const FEED_BLOCKED_SUBSCRIPTION_STATUSES = ['suspended', 'deleted'];

export type FeedServableStatus = 'ok' | 'blocked' | 'unavailable';

/**
 * The narrow slice of the Supabase client this needs.
 *
 * Injected rather than imported because the two callers legitimately live at
 * different layers, and their existing suites mock accordingly: api/query.ts is
 * tested against a `lib/db` mock, lib/db/intel.ts against a `lib/db/common` mock.
 * Importing the client here would bind the helper to ONE of those and silently
 * hang the other — which is exactly what happened on the first cut of this change.
 */
// PromiseLike, not Promise: PostgrestBuilder is a thenable without catch/finally,
// so requiring a full Promise rejects the real client.
type OrgStatusRow = { subscription_status?: string | null; suspended_at?: string | null; features?: unknown } | null;

/** The source org's switches as the feed reads them (organizations.features), read once with its status. */
type FeedOrgFeatures = Record<string, { enabled?: boolean } | undefined>;

/** The source org's columns the gate reads (the serve's own read and the scheduled pull's set read name the same). */
export const FEED_ORG_COLS = 'subscription_status, suspended_at, features';

/** The org's servable status and, when it is servable, its module switches (one read, or the scheduled pull's fact). */
async function readFeedOrg(
    client: FeedGateClient,
    organizationId: string | undefined,
    facts?: FeedGateFacts,
): Promise<{ status: FeedServableStatus; features: FeedOrgFeatures }> {
    // Fail CLOSED on a missing org — a key row with no organization_id is
    // unresolvable, and an unscoped lookup here would be meaningless anyway.
    if (!organizationId) return { status: 'blocked', features: {} };
    // 16.0.6 perf: the scheduled pull's row, read for its chunk at most 60 s earlier; none held, the read.
    const held = facts ? await facts.org(organizationId) : undefined;
    return feedOrgVerdict(held ?? await client
        .from('organizations')
        .select(FEED_ORG_COLS)
        .eq('id', organizationId)
        .maybeSingle());
}

/** The pure decider: the org's servable status and switches from its row as a read answered it. */
export function feedOrgVerdict(res: { data: unknown; error: unknown }): { status: FeedServableStatus; features: FeedOrgFeatures } {
    const error = res.error;
    const data = res.data as OrgStatusRow;
    // A read failure is 'unavailable', NOT 'blocked': a transient database problem
    // must not look like a deliberate suspension, or a blip silently tears down
    // every federation relationship on the platform.
    if (error) return { status: 'unavailable', features: {} };
    if (!data) return { status: 'blocked', features: {} };
    // An operator-suspended org (organizations.suspended_at) federates nothing — the
    // same switch the legacy subscription_status values throw.
    if (data.suspended_at != null) return { status: 'blocked', features: {} };
    if (FEED_BLOCKED_SUBSCRIPTION_STATUSES.includes(data.subscription_status ?? '')) return { status: 'blocked', features: {} };
    const features = data.features && typeof data.features === 'object' && !Array.isArray(data.features) ? data.features as FeedOrgFeatures : {};
    return { status: 'ok', features };
}

/** The feed path's client (lib/db/feedScope.ts FeedClient): the org gate, the scope's reads and the ledger. */
export type FeedGateClient = FeedClient;

export async function feedOrgServableStatus(
    client: FeedGateClient,
    organizationId: string | undefined,
): Promise<FeedServableStatus> {
    return (await readFeedOrg(client, organizationId)).status;
}

// =============================================================================
// The shared feed-SERVING path
// =============================================================================
// Two entry points reach federation data, and they were doing different things:
//
//   * the HTTP handler (api/query.ts handleFeed) — per-key throttle, org kill
//     switch, truncation detection, and an ALLOWLIST REBUILD of `_meta` down to
//     { maxShareableLevel, truncated, rowCap }, with the reason at its call site:
//     the withheld-volume counts "would tell a key-holding ally exactly how much
//     intel it is NOT cleared to see";
//   * syncTrustedFeeds' same-platform branch — which resolves by direct DB query
//     precisely so it does NOT go through that handler, and passed
//     `_meta: feedData._meta` through WHOLESALE. A partner admin therefore learned
//     the source org's totalReportsBeforeFilter, reportsExcludedByClearance and
//     reportsExcludedByMarker: exactly the org-scoped count leak the HTTP path
//     refuses to put on the wire, delivered to the same audience by the other door.
//     It also applied no throttle at all, so nothing bounded the SOURCE-side cost
//     per partner key on the platform's most expensive read.
//
// Both are now one function. The point is not deduplication for its own sake — it
// is that "what a feed response contains" must have ONE definition, or the next
// field added to _meta leaks by the same route.

/** Per-KEY cap on feed pulls, shared by BOTH entry points — see serveFeed. */
export const FEED_MAX_PULLS_PER_KEY = 20;

/** The row cap getPublicFeedData applies to EACH of the three collections. */
export const FEED_ROW_CAP = 500;

const feedKeyLimiter = createRateLimiter({ windowMs: 60_000, max: FEED_MAX_PULLS_PER_KEY, maxBuckets: 10_000 });

/** Wired into server.ts's cleanup interval via api/query.ts's wrapper. */
export function pruneFeedKeyBuckets(now: number = Date.now()): number {
    return feedKeyLimiter.prune(now);
}

/** Test-only: clear per-key limiter state so cases don't bleed into each other. */
export function _resetFeedKeyLimit(): void {
    feedKeyLimiter._reset();
}

/** What getPublicFeedData hands back, in the shape this module needs. */
export interface RawFeedData {
    reports: unknown[];
    warrants: unknown[];
    bulletins: unknown[];
    _meta?: {
        totalReportsBeforeFilter?: number;
        totalBulletinsBeforeFilter?: number;
        maxShareableLevel?: number;
        [k: string]: unknown;
    };
    /** For an alliance key, every record served AND withheld with its reason (the ledger's lines). */
    ledger?: ShareLedgerEntry[];
}

/** The wire `_meta`. Exactly three fields, and this type is what keeps it that way. */
export interface FeedWireMeta {
    maxShareableLevel?: number;
    truncated: boolean;
    rowCap: number;
}

export interface FeedPayload {
    countReports: number;
    countWarrants: number;
    countBulletins: number;
    reports: unknown[];
    warrants: unknown[];
    bulletins: unknown[];
    _meta: FeedWireMeta;
}

export type ServeFeedOutcome =
    | { ok: true; payload: FeedPayload; truncated: boolean }
    | { ok: false; reason: 'blocked' | 'unavailable' }
    // An alliance key with no live agreement (none, unsigned, withdrawn): 403 "No sharing agreement.", nothing served.
    | { ok: false; reason: 'no_agreement' }
    // The 16.0.6 review: the source org has switched Intelligence off (or, for an alliance key, Alliances): 403
    // MODULE_OFF_FEED_WORDS, nothing served. The module switch is the boundary on this door as on the dispatcher's.
    | { ok: false; reason: 'module_off'; module: 'intel' | 'alliances' }
    | { ok: false; reason: 'rate_limited'; retryAfter: number };

/**
 * Throttle, gate, fetch, and build the wire payload for one feed pull.
 *
 * The order is load-bearing: the per-key cap comes FIRST, so a throttled pull costs
 * neither the org lookup nor the three list queries behind getPublicFeedData.
 *
 * `getFeedData` is injected for the same reason FeedGateClient is — the two callers
 * live at different layers and their suites mock accordingly, so importing
 * lib/db/intel from here would bind this module to one of them.
 *
 * `key` is the key's id, or (both doors) the row verifyApiKey accepted on this serve: then the scope does not read the key
 * again (resolveFeedScopeOfKey); revocation, expiry and scopes were read by that verify, on every serve.
 */
export async function serveFeed(
    key: string | VerifiedFeedKey,
    organizationId: string | undefined,
    since: string | undefined,
    deps: {
        client: FeedGateClient;
        /** Handed the key's scope, which it applies (getPublicFeedData: the never-member rule on every key). */
        getFeedData: (since: string | undefined, organizationId: string, scope: FeedScope) => Promise<RawFeedData>;
        onTruncated?: (info: { organizationId: string | undefined; rowCap: number }) => void;
        /**
         * 16.0.6 perf: the scheduled pull's facts (the source org's row, its agreement, its reading), read for a chunk of feeds
         * at most 60 s earlier. The HTTP door passes none: every fact read on the serve. Either way the rows go through the
         * same deciders (feedOrgVerdict, feedScope's), so the two doors cannot judge one row two ways.
         */
        facts?: FeedGateFacts;
    },
): Promise<ServeFeedOutcome> {
    // (1) Per-key throttle. Shared bucket by design: an HTTP partner polling one of
    // our orgs and our own sync pulling that same partner are the same key doing the
    // same expensive read, and the cost we are bounding is the SOURCE side's.
    const keyId = typeof key === 'string' ? key : key.id;
    const keyCheck = feedKeyLimiter.check(`feed-key:${keyId}`);
    if (!keyCheck.ok) return { ok: false, reason: 'rate_limited', retryAfter: keyCheck.retryAfter ?? 60 };

    // (2) The org kill switch, and the source org's switches read with it.
    const org = await readFeedOrg(deps.client, organizationId, deps.facts);
    if (org.status !== 'ok') return { ok: false, reason: org.status };
    // (2b) The 16.0.6 review: Intelligence switched off serves nothing on any key, as every member read and write of it is
    // refused (OPTIONAL_FEATURE_NAMESPACES, SUBSET_REQUIRED_FEATURE). Asked before the scope, so a switched-off org's
    // agreements and ledger are not read either.
    if (!moduleOn(org.features, 'intel')) return { ok: false, reason: 'module_off', module: 'intel' };

    // The key's scope (lib/db/feedScope.ts). An alliance key serves only under its org's live agreement with that
    // partner; none, unsigned or withdrawn serves nothing. A scope that cannot be read is unavailable, never manual.
    let scope: FeedScope;
    try {
        const verdict = typeof key === 'string'
            ? await resolveFeedScope(deps.client, keyId, organizationId, deps.facts)
            : await resolveFeedScopeOfKey(deps.client, key, organizationId, deps.facts);
        if (verdict.kind === 'refused') return { ok: false, reason: 'no_agreement' };
        // An alliance key shares under the Alliances module: switched off, it serves nothing, whatever the agreement.
        if (verdict.kind === 'alliance' && !moduleOn(org.features, 'alliances')) return { ok: false, reason: 'module_off', module: 'alliances' };
        scope = verdict;
    } catch (err) {
        if (!(err instanceof FeedScopeUnavailable)) throw err;
        log.error('feed scope could not be read; serving nothing', { organizationId, keyId, what: err.message });
        return { ok: false, reason: 'unavailable' };
    }

    const feedData = await deps.getFeedData(since, organizationId as string, scope);

    // (3b) TRUNCATION IS A DATA-LOSS EVENT, NOT A PAGE BOUNDARY. Each collection is
    // capped at the FEED_ROW_CAP *newest* rows, and the cap is applied BEFORE the
    // marker/clearance filter — so on saturation the rows that fall off are the OLDEST
    // in the window, while the importer advances its cursor to "now" on a success.
    // Those rows are then never requested again.
    const meta = feedData._meta;
    const truncated = (meta?.totalReportsBeforeFilter ?? feedData.reports.length) >= FEED_ROW_CAP
        || feedData.warrants.length >= FEED_ROW_CAP
        || (meta?.totalBulletinsBeforeFilter ?? feedData.bulletins.length) >= FEED_ROW_CAP;
    if (truncated) deps.onTruncated?.({ organizationId, rowCap: FEED_ROW_CAP });

    const payload: FeedPayload = {
        countReports: feedData.reports.length,
        countWarrants: feedData.warrants.length,
        countBulletins: feedData.bulletins.length,
        reports: feedData.reports,
        warrants: feedData.warrants,
        bulletins: feedData.bulletins,
        // ALLOWLIST REBUILD, never a spread. Only the caller's own clearance cap
        // and the truncation flag go on the wire: the withheld-volume counts
        // (total*BeforeFilter / *ExcludedBy*) would tell a key-holding ally
        // exactly how much intel it is NOT cleared to see. Building the object
        // field by field here is what makes that true for BOTH entry points —
        // the direct-DB one used to spread `feedData._meta` wholesale.
        _meta: { maxShareableLevel: meta?.maxShareableLevel, truncated, rowCap: FEED_ROW_CAP },
    };

    // An alliance key's pull is ledgered AFTER the response is built and before it is handed back, each record once per
    // outcome and reason (037). No lines (a reader that did not scope) or a failed write fails the pull closed: nothing
    // is served that the ledger does not hold.
    if (scope.kind === 'alliance') {
        if (!Array.isArray(feedData.ledger)) {
        log.error('an alliance key\'s feed came back without its ledger lines; serving nothing', { organizationId, keyId });
        return { ok: false, reason: 'unavailable' };
        }
        try {
        await appendShareLedger(deps.client, {
            organizationId: organizationId as string, partnerOrgId: scope.partnerOrgId, allianceId: scope.allianceId, keyId,
        }, feedData.ledger);
        } catch (err) {
        log.error('the share ledger could not be written; serving nothing', { organizationId, keyId, err });
        return { ok: false, reason: 'unavailable' };
        }
    }

    return { ok: true, truncated, payload };
}
