// =============================================================================
// The scheduled pull (CRON_JOBS.federation_pull, every 30 minutes since 16.0.6)
// =============================================================================
// Run under the scheduler's lease in server.ts, which FAILS OPEN, so two replicas can run one tick: each feed is claim-first, one
// conditional UPDATE ... RETURNING, and only the run that won the claim pulls it.
//   - The orgs: Intelligence on (read uncached), not suspended, not locked over the member cap (orgGate.ts listModuleOrgs;
//     a failed listing pulls nothing).
//   - The feeds (16.0.6 perf): one listing per chunk of 100 orgs (listPullableFeeds: id, org and last_pull_at of every feed
//     holding a credential, keyset by id to an EMPTY page or a first page as long as its exact count, each row matched back to its org in code). Only the orgs it names
//     are pulled; an org with no feed costs no read. A listing that fails (any page) pulls nothing for that chunk and marks
//     the run broken, as a failed per-org feed read did.
//   - Per org, its feeds less those blocked by their tier (intel_source_tiers `blocked` on the feed, or on the partner
//     org the feed names). 16.0.6 perf: read once per chunk of pulling orgs (federationFacts.ts, readBlockedSourcesFor),
//     at most 60 s old at the org's turn; a set read that failed or came back full reads the org alone (reads/common.ts
//     readBlockedSources, strict: a failed read pulls nothing for that org).
//   - The pull is handed its chunk's facts (federationFacts.ts): an idle pull of a same-platform partner reads none of the
//     partner's lists and a feed with no sealed copy is sent no take-back, every gate of the serve still asked first.
//   - The claim: `UPDATE trusted_intel_feeds SET pull_claimed_at = now() WHERE organization_id = :org AND id = :feed AND
//     (pull_claimed_at IS NULL OR pull_claimed_at < now() - interval '10 minutes') RETURNING <FEED_SYNC_COLS>`, `now()` being the
//     instant of THAT claim (the wall clock as the feed is reached, never the tick's start: a feed claimed late in a run
//     would otherwise carry a claim already lapsed, and the next tick would pull it while this run still is). The claim is
//     never handed back: it lapses before the next tick, so a second replica in the same tick finds nothing to take.
//   - The claim outlives the pull: the winner calls syncTrustedFeed(organizationId, feedId, { deadlineMs }) (lib/db/intel.ts;
//     handed the row its claim returned, so the feed is not read again;
//     the SSRF guard on an outside feed, the shared serve path on a same-platform one) with a deadline PULL_DEADLINE_MARGIN_SECONDS
//     before its claim lapses, and the sync imports nothing past it (the cursor stays, the pull is `failed`, the next one
//     carries on). So the next tick, which may take the claim once it lapses, never imports beside a pull still importing.
//   - The winner records `last_pull_at` and `last_pull_outcome` (ok, failed, refused; a `held` pull as failed, 035's CHECK
//     holding three words), and the feed's cursor (`last_synced_at`) when the sync moved it (the instant before the partner's
//     records were read, or a cut pull's cut), in ONE write scoped by org and id AND by the stamp
//     it claimed with: a run whose claim lapsed and was taken (a round trip hung past the margin) records nothing over the
//     newer run, its cursor included (the next pull offers what it took again, a duplicate then), and is counted `lapsed`. No adminId: the pull takes no warrants (v15's Sync took them for the officer).
//   - A run stops claiming PULL_STOP_SECONDS before its lease runs out; a feed it did not reach waits for the next tick.
//   - Fair to every org: PULL_ORG_CONCURRENCY orgs are pulled at once, each with a share of the time left (`orgShareMs`:
//     the time left times the lanes over the orgs not yet started, never under PULL_ORG_MIN_SECONDS), past which it claims
//     nothing more (its rest `deferred`); its feeds the longest unpulled first (`last_pull_at`, never pulled first), so a
//     feed deferred goes ahead next tick. The run starts at the org the last run in this process did not reach
//     (`pullCursor`), else one tick further round; on a fresh process, at the tick's own place. An outside feed is fetched
//     within PULL_FETCH_BUDGET (shorter than an officer's Sync), and every outside fetch waits for a place among those in
//     flight (lib/feedFetchGate.ts, at most FEED_FETCH_PER_ORG of them one org's). So one org's slow feeds take its share,
//     never the run.
//   - Sweep log: one count line per org for the pulls that failed (`failed`) and for the feeds the run did not reach (`deferred`); never an id or
//     a name. A refused pull (the partner saying no: an unsigned agreement, a revoked key, a suspended partner) is the org's to act on, not a
//     fault: it is recorded on the feed (`last_pull_outcome`; an alliance feed's is shown on the partner's page in Alliances) and never logged, or
//     the operator's strip would show it red 48 times a day for as long as it lasted. A `held` pull is the org's to act on as well (it adds the
//     marker): counted apart, recorded on the feed, never logged as `failed`. A good pull is recorded on the feed itself.
// Never throws.

import { supabase } from '../common.js';
import { chunksOf } from '../exactReads.js';
import { firstPageWhole } from '../keysetRead.js';
import { listModuleOrgs } from './orgGate.js';
import { recordSweepActions } from './log.js';
import { readBlockedSources } from '../intel/reads/common.js';
import { syncTrustedFeed, FEED_SYNC_COLS, type FeedFetchBudget, type FeedPullFacts, type FeedPullOutcome, type FeedSyncRow } from '../intel.js';
import { FederationRunFacts, type OrgPullFacts } from './federationFacts.js';
import { TRUSTED_FEEDS_PER_ORG_MAX } from '../../intelFeedImport.js';
import { CRON_JOBS } from '../../cronJobs.js';
import { requireUuid, quoteFilterValue } from '../../pgrest.js';
import { log as baseLog } from '../../log.js';
import type { SweepLogEntry } from '../../sweeps.js';

const log = baseLog.child({ module: 'db.sweeps.federation' });

export const FEDERATION_PULL_JOB = 'federation_pull' as const;
/** A claim older than this is free again. */
export const PULL_CLAIM_MINUTES = 10;
/** Feeds read per org per tick (the most an org may hold, TRUSTED_FEEDS_PER_ORG_MAX); past it the rest wait, logged `deferred`. */
export const PULL_FEEDS_PER_ORG = TRUSTED_FEEDS_PER_ORG_MAX;
/** Orgs pulled at once: one org's slow feeds hold one lane, never the run. */
export const PULL_ORG_CONCURRENCY = 3;
/** The least share of the run an org is given, however many orgs wait. */
export const PULL_ORG_MIN_SECONDS = 30;
/** An outside feed's fetch in the scheduled pull: shorter than an officer's Sync (FEED_FETCH_BUDGET). */
export const PULL_FETCH_BUDGET: FeedFetchBudget = { idleMs: 10_000, totalMs: 15_000 };
/** A run stops claiming this long before its lease runs out. */
export const PULL_STOP_SECONDS = 60;
/** A pull stops importing this long before its claim lapses (the margin covers the round trip in flight at the deadline). */
export const PULL_DEADLINE_MARGIN_SECONDS = 120;

/** Feeds read per page of the cross-org listing (keyset by id; a page the server shortens is not the end). */
export const PULL_FEED_LIST_PAGE = 500;

/**
 * A feed that may be pulled: it holds a credential. A blank key is a retired feed (an ended alliance's, kept for its intel's
 * source): never pulled. ONE definition, applied by the cross-org listing and by the claim alike
 * (`.neq(column, blank)`), so the read that says which orgs have feeds and the claim cannot drift apart. A blank is not a
 * secret, so it may be filtered.
 */
export const PULLABLE_FEED = Object.freeze({ column: 'api_key', blank: '' } as const);

/** One feed as the listing reads it: enough to order an org's pulls and to probe its partner, nothing of its key. */
export interface ListedFeed { id: string; organization_id: string; last_pull_at: string | null; partner_organization_id?: string | null; last_synced_at?: string | null }
/** The listing's columns. */
export const LISTED_FEED_COLS = 'id, organization_id, last_pull_at, partner_organization_id, last_synced_at';

/** An org's pulls in order: the longest unpulled first (a feed never pulled before any), then by id. */
export function pullOrder(a: ListedFeed, b: ListedFeed): number {
    if (a.last_pull_at !== b.last_pull_at) {
        if (a.last_pull_at === null) return -1;
        if (b.last_pull_at === null) return 1;
        const d = Date.parse(a.last_pull_at) - Date.parse(b.last_pull_at);
        if (d !== 0 && Number.isFinite(d)) return d;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Every pullable feed of one chunk of orgs (at most IN_LIST_CHUNK), keyset by id to an EMPTY page (or a first page holding
 * as many feeds as its exact count: firstPageWhole), each row matched back
 * to an org of the chunk in code; per org in pull order. Throws on a failed or stalled page (the caller pulls nothing for the
 * chunk). An org with no feed is absent.
 */
export async function listPullableFeeds(chunk: readonly string[]): Promise<Map<string, ListedFeed[]>> {
    const asked = new Set(chunk);
    const out = new Map<string, ListedFeed[]>();
    if (asked.size === 0) return out;
    let cursor: string | null = null;
    for (let page = 0; ; page++) {
        let q = supabase.from('trusted_intel_feeds').select(LISTED_FEED_COLS, page === 0 ? { count: 'exact' } : {})
            .in('organization_id', [...asked])
            .neq(PULLABLE_FEED.column, PULLABLE_FEED.blank);
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error, count } = await q.order('id', { ascending: true }).limit(PULL_FEED_LIST_PAGE);
        if (error) {
            log.warn('federation pull: the feeds could not be listed', { orgs: asked.size, code: error.code });
            throw new Error('The feeds could not be listed.');
        }
        const rows = (data ?? []) as ListedFeed[];
        if (rows.length === 0) break;
        for (const r of rows) {
            if (!asked.has(r.organization_id)) continue;
            const list = out.get(r.organization_id);
            if (list) list.push(r); else out.set(r.organization_id, [r]);
        }
        // A first page holding as many feeds as its exact count is the whole listing (firstPageWhole); else on to an empty page.
        if (page === 0 && firstPageWhole(rows.length, count)) break;
        const last = rows[rows.length - 1].id;
        if (cursor !== null && last <= cursor) throw new Error('The feed listing did not advance.');
        cursor = last;
    }
    for (const list of out.values()) list.sort(pullOrder);
    return out;
}

/**
 * One feed's pull: the extracted sync, injected so the claim can be proved without a partner. It imports nothing past
 * `deadlineMs`. `feed` is the row the claim returned (FEED_SYNC_COLS). `cursor`, when present, is the instant the feed's
 * cursor moves to, written in the claim-guarded record (absent: the cursor stays).
 */
export type PullOne = (organizationId: string, feedId: string, opts: { deadlineMs: number; feed?: FeedSyncRow; facts?: FeedPullFacts }) => Promise<{ outcome: FeedPullOutcome; cursor?: string }>;

/** The org the next run in this process starts at: the first the last run did not reach, else the one after its start. */
let pullCursor: string | null = null;
/** Tests: forget the cursor (a fresh process). */
export function _resetFederationPullCursor(): void { pullCursor = null; }

/** The orgs (in id order) from the cursor round, or on a fresh process from the tick's own place. */
function rotatedOrgs(orgs: string[], nowMs: number): string[] {
    if (orgs.length === 0) return orgs;
    let start: number;
    if (pullCursor !== null) {
        const cursor = pullCursor;
        start = orgs.findIndex((o) => o >= cursor);
        if (start < 0) start = 0;
    } else {
        start = Math.floor(nowMs / (CRON_JOBS.federation_pull.intervalSeconds * 1000)) % orgs.length;
    }
    return [...orgs.slice(start), ...orgs.slice(0, start)];
}

/** An org's share of the run: the time left times the lanes over the orgs not yet started, at least PULL_ORG_MIN_SECONDS. */
export function orgShareMs(leftMs: number, orgsLeft: number, lanes: number = PULL_ORG_CONCURRENCY): number {
    return Math.max(PULL_ORG_MIN_SECONDS * 1000, Math.floor((Math.max(0, leftMs) * lanes) / Math.max(1, orgsLeft)));
}

export interface FederationOrgTick {
    /** Feeds this run claimed (and pulled). */
    claimed: number;
    ok: number;
    failed: number;
    refused: number;
    /** Pulls held back by a caveat rule alone (a code with no marker of ours): the org's to act on, never logged. */
    held: number;
    /** Feeds left out because their tier blocks them. */
    blocked: number;
    /** Feeds the run did not reach (out of time, or past the per-org read). */
    deferred: number;
    /** Pulls whose claim lapsed and was taken by a newer run before they ended: their outcome is not recorded. */
    lapsed: number;
    /** A read or a record this run could not do. */
    broken: boolean;
}

export interface FederationPullResult extends FederationOrgTick {
    orgs: number;
    logged: number;
}

const empty = (): FederationOrgTick => ({ claimed: 0, ok: 0, failed: 0, refused: 0, held: 0, blocked: 0, deferred: 0, lapsed: 0, broken: false });

/**
 * One org's pulls (see the file comment). `organizationId` is required (fail closed): every read, claim and record is
 * scoped to it. `listed`: this org's feeds as the run's listing read them (listPullableFeeds); absent, they are listed here
 * for this org alone. Pushes this org's count lines into `lines`. Throws on a missing org id or an unreadable block list (the
 * runner logs it and pulls nothing for the org).
 */
export async function federationPullForOrg(
    organizationId: string,
    nowMs: number,
    stopAtMs: number,
    pull: PullOne,
    lines: SweepLogEntry[],
    listed?: readonly ListedFeed[],
    facts?: OrgPullFacts,
): Promise<FederationOrgTick> {
    if (!organizationId) throw new Error('federationPullForOrg: organizationId is required');
    const org = requireUuid(organizationId, 'organizationId');
    const out = empty();
    // The chunk's set read when it holds this org (at most 60 s old), else this org's own strict read.
    const blocked = new Set((await facts?.blockedFeedIds()) ?? (await readBlockedSources(org)).feedIds);

    // A feed with no credential is retired, never pulled: ending an alliance keeps a feed whose intel came in, for that
    // intel's source, with its key blanked (lib/db/alliances.ts, "BLANKED, NOT NULLED"), as the release's credential sweeps
    // did. Pulled, it was refused every tick and logged as a failure forever (PULLABLE_FEED, in the listing and the claim).
    // The longest unpulled first (a feed never pulled before any), so a feed deferred one tick goes ahead the next.
    let mine: readonly ListedFeed[];
    if (listed !== undefined) {
        mine = listed.filter((f) => f.organization_id === org);
    } else {
        try {
            mine = (await listPullableFeeds([org])).get(org) ?? [];
        } catch {
            log.warn('federation pull: the feeds could not be read; nothing pulled', { organizationId: org });
            out.broken = true;
            return out;
        }
    }
    const feeds = [...mine].sort(pullOrder).map((f) => f.id);
    if (feeds.length > PULL_FEEDS_PER_ORG) {
        out.deferred += feeds.length - PULL_FEEDS_PER_ORG;
        feeds.length = PULL_FEEDS_PER_ORG;
    }
    const nowIso = new Date(nowMs).toISOString();

    for (const feedId of feeds) {
        if (blocked.has(feedId)) { out.blocked += 1; continue; }
        // The claim's stamp and its stale bound are both this instant (see the file comment).
        const claimMs = Date.now();
        if (claimMs >= stopAtMs) { out.deferred += 1; continue; }
        const staleIso = new Date(claimMs - PULL_CLAIM_MINUTES * 60_000).toISOString();
        const claimIso = new Date(claimMs).toISOString();
        const { data: won, error: claimErr } = await supabase.from('trusted_intel_feeds')
            .update({ pull_claimed_at: claimIso })
            .eq('organization_id', org).eq('id', feedId)
            .neq(PULLABLE_FEED.column, PULLABLE_FEED.blank) // retired since the list was read: never pulled
            .or(`pull_claimed_at.is.null,pull_claimed_at.lt.${quoteFilterValue(staleIso)}`)
            // The feed as the sync reads it, so the winner's sync does not read it again.
            .select(FEED_SYNC_COLS);
        if (claimErr) {
            log.warn('federation pull: a claim failed', { organizationId: org, code: claimErr.code });
            out.broken = true;
            continue;
        }
        const claimed = ((won ?? []) as unknown as FeedSyncRow[])[0];
        if (!claimed) continue; // another run holds it
        out.claimed += 1;

        // The import stops before the claim lapses, so no later run imports beside it.
        const deadlineMs = claimMs + PULL_CLAIM_MINUTES * 60_000 - PULL_DEADLINE_MARGIN_SECONDS * 1000;
        let outcome: FeedPullOutcome;
        let cursor: string | undefined;
        try {
            const pulled = await pull(org, feedId, facts ? { deadlineMs, feed: claimed, facts: facts.pull } : { deadlineMs, feed: claimed });
            outcome = pulled.outcome;
            cursor = typeof pulled.cursor === 'string' ? pulled.cursor : undefined;
        } catch (e) {
            log.warn('federation pull: a pull threw', { organizationId: org, kind: e instanceof Error ? e.name : typeof e });
            outcome = 'failed';
        }
        out[outcome] += 1;
        // Only while this run still holds the claim: a lapsed one taken by a newer run never records over it, its cursor
        // included. The cursor rides in the same write (one request, never a second unguarded one).
        const record: { last_pull_at: string; last_pull_outcome: 'ok' | 'failed' | 'refused'; last_synced_at?: string } = {
            last_pull_at: nowIso, last_pull_outcome: outcome === 'held' ? 'failed' : outcome,
        };
        if (cursor !== undefined) record.last_synced_at = cursor;
        const { data: recorded, error: recordErr } = await supabase.from('trusted_intel_feeds')
            .update(record)
            .eq('organization_id', org).eq('id', feedId).eq('pull_claimed_at', claimIso)
            .select('id');
        if (recordErr) {
            log.warn('federation pull: a pull\'s outcome could not be recorded', { organizationId: org, code: recordErr.code });
            out.broken = true;
        } else if (((recorded ?? []) as unknown[]).length === 0) {
            out.lapsed += 1;
            log.warn('federation pull: a pull ended after its claim lapsed and was taken; its outcome is not recorded', { organizationId: org });
        }
    }
    // Only a pull that failed is logged; a refused or held one is on the feed alone (see the file comment).
    if (out.failed > 0) lines.push({ organizationId: org, job: FEDERATION_PULL_JOB, subject: 'trusted_intel_feeds', recordId: null, outcome: 'failed', count: out.failed });
    if (out.deferred > 0) lines.push({ organizationId: org, job: FEDERATION_PULL_JOB, subject: 'trusted_intel_feeds', recordId: null, outcome: 'deferred', count: out.deferred });
    return out;
}

/** The federation_pull cron body (see the file comment). Never throws. */
export async function runFederationPull(
    nowMs: number = Date.now(),
    opts: { pull?: PullOne; holdSeconds?: number } = {},
): Promise<FederationPullResult> {
    const result: FederationPullResult = { ...empty(), orgs: 0, logged: 0 };
    const pull: PullOne = opts.pull ?? ((org, feedId, o) => syncTrustedFeed(org, feedId, {
        deadlineMs: o.deadlineMs, fetch: PULL_FETCH_BUDGET, feed: o.feed, cursorToCaller: true, facts: o.facts,
    }));
    const holdSeconds = opts.holdSeconds ?? CRON_JOBS.federation_pull.holdSeconds;
    // The lease is wall-clock time from now, whatever instant the tick stamps its claims with.
    const stopAtMs = Date.now() + (holdSeconds - PULL_STOP_SECONDS) * 1000;
    let orgs: string[];
    try {
        orgs = await listModuleOrgs('intel', nowMs);
    } catch (e) {
        log.warn('federation pull: the orgs could not be judged; nothing pulled', { kind: e instanceof Error ? e.name : typeof e });
        return { ...result, broken: true };
    }
    result.orgs = orgs.length;
    // The feeds, one listing per chunk of orgs: only an org holding one is pulled. A chunk whose listing failed pulls nothing
    // (never "no feeds": the run is broken, as a failed per-org feed read made it).
    const listed = new Map<string, ListedFeed[]>();
    for (const chunk of chunksOf(orgs)) {
        try {
            for (const [org, feeds] of await listPullableFeeds(chunk)) listed.set(org, feeds);
        } catch (e) {
            result.broken = true;
            log.warn('federation pull: nothing pulled for a chunk of orgs whose feeds could not be listed', { orgs: chunk.length, kind: e instanceof Error ? e.name : typeof e });
        }
    }
    const lines: SweepLogEntry[] = [];
    const queue = rotatedOrgs(orgs.filter((o) => listed.has(o)), nowMs);
    // The facts the pulls share, per chunk of the orgs in the order they are pulled (each read when first asked).
    const facts = new FederationRunFacts(queue, listed);
    let next = 0;
    /** The orgs started with the run's time already spent: every feed of theirs deferred. */
    const untouched = new Set<string>();
    // The lanes take the orgs in turn; each org's share is judged as it starts, from the time left then.
    const lane = async (): Promise<void> => {
        while (next < queue.length) {
            const org = queue[next];
            next += 1;
            const now = Date.now();
            if (now >= stopAtMs) untouched.add(org);
            const orgStopAtMs = Math.min(stopAtMs, now + orgShareMs(stopAtMs - now, queue.length - next + 1));
            await pullOrg(org, orgStopAtMs);
        }
    };
    const pullOrg = async (org: string, orgStopAtMs: number): Promise<void> => {
        try {
            const t = await federationPullForOrg(org, nowMs, orgStopAtMs, pull, lines, listed.get(org) ?? [], facts.forOrg(org));
            result.claimed += t.claimed;
            result.ok += t.ok;
            result.failed += t.failed;
            result.refused += t.refused;
            result.held += t.held;
            result.blocked += t.blocked;
            result.deferred += t.deferred;
            result.lapsed += t.lapsed;
            if (t.broken) result.broken = true;
        } catch (e) {
            result.broken = true;
            log.warn('federation pull: an org\'s pulls threw; nothing pulled for it', { organizationId: org, kind: e instanceof Error ? e.name : typeof e });
        }
    };
    await Promise.all(Array.from({ length: Math.min(PULL_ORG_CONCURRENCY, queue.length) }, lane));
    // The next run in this process starts at the first org this one reached with no time left to claim (all its feeds
    // deferred), else one further round than this one did.
    const unreached = queue.find((org) => untouched.has(org));
    pullCursor = unreached ?? (queue.length > 1 ? queue[1] : null);
    try { result.logged = (await recordSweepActions(lines)).written; } catch { result.broken = true; }
    return result;
}
