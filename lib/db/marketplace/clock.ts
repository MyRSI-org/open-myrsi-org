// =============================================================================
// The Marketplace clock (CRON_JOBS.marketplace_clock, every 15 minutes)
// =============================================================================
// Run under the scheduler's lease in server.ts, which FAILS OPEN, so two replicas can run one tick: every transition is
// claim-first (one conditional UPDATE ... RETURNING, the read and the claim the same rule), and only the rows THIS run
// changed are told or resolved.
//
// Per org with Marketplace on, not suspended, not locked (sweeps/orgGate.ts listModuleOrgs('marketplace')):
//   1. The expiry warning: an active listing whose expires_at is after now and at most a day ahead, not yet warned, is
//      claimed on expiry_warned_at and only the winner tells its owner side (notices.ts tellListingExpiring). A listing
//      past its expiry is never warned (never late); one more than a day out is not yet (never early).
//   2. Expiry: an active listing at or past expires_at goes to expired, claim-first; its open offers stop being owed
//      (resolveListingOffers 'expired': they stay proposed, as a closed listing's do).
//   2b. A ban ended: each member whose ban ended within the last day (lifted, or run out at its expires_at, which no act
//      marks) has what waited on them owed again (notices.ts oweAgainAfterBan: the offers on their active listings, the
//      confirmations they owe as the member buyer), each only when no open row of it is left, so every tick in the day
//      may look again and a missed tick loses nothing. Two ticks at once (the lease failing open) can owe one twice; the
//      resolve closes every copy.
// Per org, whatever its switches (listModuleOrgs(null): a suspended or locked org is frozen, as in every sweep):
//   3. Reach lost: an open offer on one of its listings from another org that the listing no longer reaches (the accept's
//      own test, sides.ts listingLiveFor and the proposing org still selling as itself) is withdrawn in
//      NO_LONGER_REACHES's words (notices.ts withdrawOffer, claim-first). An offer whose org is gone is withdrawn too.
//      Nothing that could not be read is withdrawn: both orgs' switches are read strictly (sides.ts SwitchRead), so a
//      features read that fails waits for a tick that can read it, never reads as "off".
//   4. An org that is frozen or has nobody waits. That holder is a stand-in, not an actor: nobody acted, so a desk
//      told of a payment to reject is told whole (unwind.ts, the clock's path). An org the tick passes that has
//      nobody to act through still has its desk told of a pending withdrawal it must reject (rejecting it needs no
//      trader: money.ts tellDeskOfWaitingPayment), once per contract on the contract's stamp (desk_told_at).
// Both org lists come from one read of the orgs (orgGate.ts listModuleOrgSets: each exactly listModuleOrgs(key)'s). The
// pre-reads (perf 16.0.6): per chunk of 100 org ids, one cross-org read per kind asks the rule the per-org read asks
// (clockRules.ts, ONE definition each: the listings due a warning or an expiry, the bans that ended, the open offers the walk
// could withdraw, the waiting stages of contracts cancelled from delivered), every row matched back to its org in code, and
// only the orgs it names are walked, by the unchanged per-org code above (the claims stay per org, claim-first). A pre-read
// that fails, fills its page, does not end or answers a row it cannot place walks its whole chunk, as before. Then, on the
// first tick of each hour: marketplace_drop_orphans(100), the backstop of the org-delete sweep (gone.ts), which drops an
// org's orphans itself the moment it deletes one. One sweep-log line per org that moved anything (outcome `advanced`, the
// count of records moved): never an id or a name. Never throws.

import { supabase } from '../common.js';
import { listModuleOrgSets } from '../sweeps/orgGate.js';
import { recordSweepActions } from '../sweeps/log.js';
import { chunksOf } from '../exactReads.js';
import { quoteFilterValue, requireUuid } from '../../pgrest.js';
import {
    banLiftedRule, banRanOutRule, CONTRACT_UNWINDING_RULE, expireDueRule, OFFER_OPEN_RULE, orOfRules, ruleColumns, ruleHolds,
    STAGE_WAITING_RULE, warnDueRule, withRule,
} from './clockRules.js';
import { listingLiveFor, orgSellingOn, type SwitchRead } from './sides.js';
import { bookOrgsOf, unwindCancelledStage } from './unwind.js';
import { tellDeskOfWaitingPayment } from './money.js';
import {
    NOTICE_CONTRACT_COLS, oweAgainAfterBan, proposerSide, resolveListingOffers, sellAsOrgHolders, tellListingExpiring, withdrawOffer,
    type NoticeContract,
} from './notices.js';
import { log as baseLog } from '../../log.js';
import type { SweepLogEntry } from '../../sweeps.js';

const log = baseLog.child({ module: 'db.marketplace.clock' });

export const MARKETPLACE_CLOCK_JOB = 'marketplace_clock' as const;
/** Listings warned, or expired, per org per tick (the next tick takes the rest: a due listing stays due). */
export const MARKETPLACE_CLOCK_BATCH = 200;
/** The warning's window: a listing expiring within a day. */
export const EXPIRY_WARNING_MS = 86_400_000;
/** The orphan sweep's bound per tick. */
export const ORPHAN_BATCH = 100;
/**
 * The orphan backstop runs on the first tick of each hour: the tick whose minute is under this, the job's interval (lib/cronJobs.ts
 * marketplace_clock, every 15 minutes; tests/marketplaceExpiryClaimFirst.test.ts holds the two together).
 */
export const ORPHAN_SWEEP_FIRST_MINUTES = 15;

/** Whether the tick at `nowMs` is its hour's first, the one that runs the orphan backstop. */
export function orphanSweepDue(nowMs: number): boolean {
    return new Date(nowMs).getUTCMinutes() < ORPHAN_SWEEP_FIRST_MINUTES;
}
/** A ban that ended this recently is looked at by every tick (owing again is never twice, so a missed tick loses nothing). */
export const BAN_ENDED_WINDOW_MS = 86_400_000;
/** One page of contracts read (keyset by id). */
const CONTRACT_PAGE = 200;
/** A walk stops (logged) after this many pages: 10,000 contracts per org. */
const MAX_PAGES = 50;
/** Contracts whose stages are read in one .in() (each holds at most 12 stages: under the stage read's limit). */
const STAGE_READ_CONTRACTS = 40;
const STAGE_READ_MAX = 500;
const ACTS_READ_MAX = 200;

type ExpiringListing = { id: string; organization_id: string; by_org: boolean; seller_id: number | null };
const EXPIRING_COLS = 'id, organization_id, by_org, seller_id';

type ClockContract = Parameters<typeof bookOrgsOf>[0] & { id: string; desk_told_at: string | null };
const UNWIND_COLS = 'id, seller_org_id, buyer_org_id, seller_is_org, buyer_is_org, listing_org_id, warehouse_stock_id, qm_inventory_id, desk_told_at';

export interface MarketplaceClockResult {
    /** Orgs with Marketplace on that the tick judged, and orgs ticked whatever their switches. */
    orgs: number;
    allOrgs: number;
    warned: number;
    told: number;
    expired: number;
    offersResolved: number;
    /** Rows owed again to members whose ban ended. */
    owedAgain: number;
    withdrawn: number;
    unwound: number;
    orphans: number;
    logged: number;
    failed: boolean;
}

const emptyResult = (): MarketplaceClockResult => ({
    orgs: 0, allOrgs: 0, warned: 0, told: 0, expired: 0, offersResolved: 0, owedAgain: 0, withdrawn: 0, unwound: 0, orphans: 0, logged: 0, failed: false,
});

const kindOf = (e: unknown): string => (e instanceof Error ? e.name : typeof e);

// ── 1 and 2: the listings' own clock (Marketplace on) ──────────────────────────

/** The warning, claim-first on expiry_warned_at; only the listings this run claimed are told. Returns how many it claimed. */
async function warnExpiring(org: string, nowIso: string, dayIso: string, out: MarketplaceClockResult): Promise<number> {
    const rule = warnDueRule(nowIso, dayIso);
    const { data: due, error } = await withRule(supabase.from('marketplace_listings').select('id').eq('organization_id', org), rule)
        .order('expires_at', { ascending: true }).order('id', { ascending: true })
        .limit(MARKETPLACE_CLOCK_BATCH);
    if (error) { log.warn('marketplace clock: listings due a warning could not be read', { organizationId: org, code: error.code }); out.failed = true; return 0; }
    const ids = ((due ?? []) as Array<{ id: string }>).map((r) => r.id);
    if (ids.length === 0) return 0;
    const { data: won, error: claimErr } = await withRule(supabase.from('marketplace_listings')
        .update({ expiry_warned_at: nowIso })
        .eq('organization_id', org).in('id', ids), rule)
        .select(EXPIRING_COLS);
    if (claimErr) { log.warn('marketplace clock: a warning claim failed', { organizationId: org, code: claimErr.code }); out.failed = true; return 0; }
    let warned = 0;
    for (const l of (won ?? []) as ExpiringListing[]) {
        warned += 1;
        try {
            out.told += await tellListingExpiring(l);
        } catch (e) {
            // Claimed, so never told twice: the miss is logged.
            log.warn('marketplace clock: an expiring listing could not be told', { organizationId: org, listingId: l.id, kind: kindOf(e) });
            out.failed = true;
        }
    }
    out.warned += warned;
    return warned;
}

/** Expiry, claim-first on status: only the listings THIS run expired have their offers resolved. */
async function expireListings(org: string, nowIso: string, out: MarketplaceClockResult): Promise<number> {
    const rule = expireDueRule(nowIso);
    const { data: due, error } = await withRule(supabase.from('marketplace_listings').select('id').eq('organization_id', org), rule)
        .order('expires_at', { ascending: true }).order('id', { ascending: true })
        .limit(MARKETPLACE_CLOCK_BATCH);
    if (error) { log.warn('marketplace clock: expired listings could not be read', { organizationId: org, code: error.code }); out.failed = true; return 0; }
    const ids = ((due ?? []) as Array<{ id: string }>).map((r) => r.id);
    if (ids.length === 0) return 0;
    const { data: won, error: claimErr } = await withRule(supabase.from('marketplace_listings')
        .update({ status: 'expired', updated_at: nowIso })
        .eq('organization_id', org).in('id', ids), rule)
        .select('id');
    if (claimErr) { log.warn('marketplace clock: an expiry claim failed', { organizationId: org, code: claimErr.code }); out.failed = true; return 0; }
    let expired = 0;
    for (const l of (won ?? []) as Array<{ id: string }>) {
        expired += 1;
        try {
            out.offersResolved += await resolveListingOffers(org, l.id, 'expired');
        } catch (e) {
            log.warn("marketplace clock: an expired listing's offers could not be resolved", { organizationId: org, listingId: l.id, kind: kindOf(e) });
            out.failed = true;
        }
    }
    out.expired += expired;
    return expired;
}

/** 2b: each member whose ban ended within BAN_ENDED_WINDOW_MS (lifted, or run out at expires_at) is owed again what waited
 *  on them (notices.ts oweAgainAfterBan). Adds to out.owedAgain; a read that fails is logged and looked at next tick. */
async function oweAgainAfterBansEnded(org: string, nowMs: number, out: MarketplaceClockResult): Promise<void> {
    const nowIso = new Date(nowMs).toISOString();
    const sinceIso = new Date(nowMs - BAN_ENDED_WINDOW_MS).toISOString();
    const [lifted, ranOut] = await Promise.all([
        withRule(supabase.from('organization_bans').select('user_id').eq('organization_id', org), banLiftedRule(sinceIso, nowIso))
            .order('id', { ascending: true }).limit(MARKETPLACE_CLOCK_BATCH),
        withRule(supabase.from('organization_bans').select('user_id').eq('organization_id', org), banRanOutRule(sinceIso, nowIso))
            .order('id', { ascending: true }).limit(MARKETPLACE_CLOCK_BATCH),
    ]);
    const err = lifted.error ?? ranOut.error;
    if (err) { log.warn('marketplace clock: bans that ended could not be read', { organizationId: org, code: err.code }); out.failed = true; return; }
    const members = new Set<number>();
    for (const r of [...(lifted.data ?? []), ...(ranOut.data ?? [])] as Array<{ user_id: number | null }>) {
        if (typeof r.user_id === 'number' && Number.isSafeInteger(r.user_id) && r.user_id > 0) members.add(r.user_id);
    }
    for (const userId of members) out.owedAgain += await oweAgainAfterBan(org, userId);
}

// ── 3: reach lost ──────────────────────────────────────────────────────────────

/** Reach is judged on switches read strictly: one that could not be read throws (null here), never reads off. */
const STRICT: SwitchRead = { strict: true };

/** One tick's memo of the reads reach needs (a listing, an org's selling state), so a busy listing is judged once. */
interface ReachMemo { live: Map<string, Promise<'live' | 'selling_off' | 'gone' | null>>; selling: Map<string, Promise<boolean | null>> }

/**
 * The half of offerReaches that needs no read: true (an offer inside one org never loses reach) or null (it cannot be told:
 * no proposer recorded, no listing), neither of which withdraws anything; false (the proposing org is gone), which does;
 * or the proposer and listing to read. ONE definition for the per-org walk and the cross-org pre-read
 * (offersToJudgeIn): an org whose open offers all answer true or null here has nothing the walk could withdraw.
 */
export function reachBeforeReads(c: NoticeContract): boolean | null | { side: 'seller' | 'buyer'; proposerOrg: string; listingId: string; listingOrg: string } {
    const side = proposerSide(c);
    if (!side || !c.listing_id || !c.listing_org_id) return null;
    const proposerOrg = (side === 'seller' ? c.seller_org_id : c.buyer_org_id) ?? null;
    if (proposerOrg === c.listing_org_id) return true;
    if (!proposerOrg) return false;
    return { side, proposerOrg, listingId: c.listing_id, listingOrg: c.listing_org_id };
}

/**
 * Does the offer's listing still reach the proposer's org? The accept's own test (lib/db/marketplace.ts
 * acceptMarketplaceContract: NO_LONGER_REACHES): `gone` from listingLiveFor, or an offer made for an org that no longer
 * sells as itself. True for an offer inside one org (reach is never lost there). Null when it could not be told (a read
 * failed, the listing's org stopped selling, no proposer recorded): nothing is withdrawn on null. Every switch is read
 * strictly: a features read that fails throws, and the throw is null, never `gone` or "not selling".
 */
async function offerReaches(c: NoticeContract, memo: ReachMemo): Promise<boolean | null> {
    const first = reachBeforeReads(c);
    if (typeof first !== 'object' || first === null) return first;
    const { side, proposerOrg, listingId, listingOrg } = first;
    const key = `${listingId}|${proposerOrg}`;
    let live = memo.live.get(key);
    if (!live) {
        live = (async () => {
            const { data, error } = await supabase.from('marketplace_listings')
                .select('id, organization_id, visibility, by_org')
                .eq('id', listingId).eq('organization_id', listingOrg).maybeSingle();
            if (error) return null;
            const row = data as { id: string; organization_id: string; visibility: string | null; by_org: boolean | null } | null;
            if (!row) return 'gone' as const;
            return listingLiveFor({ id: row.id, organization_id: row.organization_id, visibility: String(row.visibility ?? 'internal'), by_org: row.by_org === true }, proposerOrg, STRICT);
        })().catch(() => null);
        memo.live.set(key, live);
    }
    const verdict = await live;
    if (verdict === null || verdict === 'selling_off') return null;
    if (verdict === 'gone') return false;
    const proposerIsOrg = (side === 'seller' ? c.seller_is_org : c.buyer_is_org) === true;
    if (!proposerIsOrg) return true;
    let selling = memo.selling.get(proposerOrg);
    if (!selling) { selling = orgSellingOn(proposerOrg, STRICT).catch(() => null); memo.selling.set(proposerOrg, selling); }
    return selling;
}

/** The org's listings' open offers from other orgs that no longer reach, withdrawn. Returns how many this run withdrew. */
async function withdrawUnreachable(org: string, memo: ReachMemo, out: MarketplaceClockResult): Promise<number> {
    let withdrawn = 0;
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
        let q = withRule(supabase.from('marketplace_contracts').select(NOTICE_CONTRACT_COLS).eq('listing_org_id', org), OFFER_OPEN_RULE);
        if (after) q = q.gt('id', after);
        const { data, error } = await q.order('id', { ascending: true }).limit(CONTRACT_PAGE);
        if (error) { log.warn('marketplace clock: open offers could not be read', { organizationId: org, code: error.code }); out.failed = true; break; }
        const rows = (data ?? []) as unknown as NoticeContract[];
        for (const c of rows) {
            if ((await offerReaches(c, memo)) !== false) continue;
            try {
                if (await withdrawOffer(c, 'reach_lost')) withdrawn += 1;
            } catch (e) {
                log.warn('marketplace clock: an offer that no longer reaches was not withdrawn', { organizationId: org, contractId: c.id, kind: kindOf(e) });
                out.failed = true;
            }
        }
        if (rows.length < CONTRACT_PAGE) break;
        after = rows[rows.length - 1].id;
        if (page === MAX_PAGES - 1) log.warn('marketplace clock: the open offers were not all read', { organizationId: org });
    }
    out.withdrawn += withdrawn;
    return withdrawn;
}

// ── 4: unwinding retries ───────────────────────────────────────────────────────

/** Who acts for `org` on this contract: the member who last acted for it there while still a holder, else the lowest-id holder. */
async function actorOf(org: string, contractId: string, holdersOf: (org: string) => Promise<number[]>): Promise<number | null> {
    const holders = await holdersOf(org);
    if (holders.length === 0) return null;
    const held = new Set(holders);
    const { data, error } = await supabase.from('marketplace_contract_acts').select('actor_id')
        .eq('contract_id', contractId).eq('organization_id', org)
        .order('id', { ascending: false }).limit(ACTS_READ_MAX);
    if (!error) {
        for (const r of (data ?? []) as Array<{ actor_id: number | null }>) if (typeof r.actor_id === 'number' && held.has(r.actor_id)) return r.actor_id;
    }
    return Math.min(...holders);
}

/**
 * The org's cancelled-from-delivered contracts with a stage still waiting, each such stage retried once per tick
 * (`done` holds the stages another org's slice already took). `eligible`: the orgs this tick may act for.
 */
async function retryUnwinding(org: string, eligible: ReadonlySet<string>, done: Set<number>, holdersOf: (org: string) => Promise<number[]>, out: MarketplaceClockResult): Promise<number> {
    let unwound = 0;
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
        let q = withRule(supabase.from('marketplace_contracts').select(UNWIND_COLS), CONTRACT_UNWINDING_RULE)
            .or(`seller_org_id.eq.${org},buyer_org_id.eq.${org}`);
        if (after) q = q.gt('id', after);
        const { data, error } = await q.order('id', { ascending: true }).limit(CONTRACT_PAGE);
        if (error) { log.warn('marketplace clock: unwinding contracts could not be read', { organizationId: org, code: error.code }); out.failed = true; return unwound; }
        const contracts = (data ?? []) as unknown as ClockContract[];
        for (let i = 0; i < contracts.length; i += STAGE_READ_CONTRACTS) {
            const chunk = contracts.slice(i, i + STAGE_READ_CONTRACTS);
            const { data: stageRows, error: stageErr } = await withRule(supabase.from('marketplace_contract_milestones')
                .select('id, contract_id')
                .in('contract_id', chunk.map((c) => c.id)), STAGE_WAITING_RULE)
                .order('id', { ascending: true }).limit(STAGE_READ_MAX);
            if (stageErr) { log.warn('marketplace clock: waiting stages could not be read', { organizationId: org, code: stageErr.code }); out.failed = true; continue; }
            const waiting = ((stageRows ?? []) as Array<{ id: number; contract_id: string }>).filter((s) => !done.has(s.id));
            for (const c of chunk) {
                const stages = waiting.filter((s) => s.contract_id === c.id);
                if (stages.length === 0) continue;
                const actors = new Map<string, number | null>();
                for (const bookOrg of bookOrgsOf(c)) actors.set(bookOrg, eligible.has(bookOrg) ? await actorOf(bookOrg, c.id, holdersOf) : null);
                // Nobody to act through in an org the tick passes: its books wait, but its desk is still told.
                if (!c.desk_told_at) {
                    for (const [bookOrg, actor] of actors) {
                        if (actor == null && eligible.has(bookOrg)) out.told += await tellDeskOfWaitingPayment(bookOrg, c.id, stages.map((s) => s.id));
                    }
                }
                for (const s of stages) {
                    done.add(s.id);
                    try {
                        const r = await unwindCancelledStage(org, c.id, s.id, (o) => actors.get(o) ?? null);
                        if (r.state === 'unwound') unwound += 1;
                    } catch (e) {
                        log.warn('marketplace clock: a stage could not be unwound', { organizationId: org, contractId: c.id, stageId: s.id, kind: kindOf(e) });
                        out.failed = true;
                    }
                }
            }
        }
        if (contracts.length < CONTRACT_PAGE) break;
        after = contracts[contracts.length - 1].id;
    }
    out.unwound += unwound;
    return unwound;
}

// ── The run ────────────────────────────────────────────────────────────────────

/** The orphan backstop: contracts whose two orgs are both gone (036 marketplace_drop_orphans). Never throws. */
export async function dropMarketplaceOrphans(limit: number = ORPHAN_BATCH): Promise<number> {
    try {
        const { data, error } = await supabase.rpc('marketplace_drop_orphans', { p_limit: limit });
        if (error) { log.warn('marketplace: orphaned contracts could not be dropped', { code: (error as { code?: string }).code }); return 0; }
        return typeof data === 'number' ? data : 0;
    } catch (e) {
        log.warn('marketplace: the orphan sweep threw', { kind: kindOf(e) });
        return 0;
    }
}

// ── The pre-reads: which orgs have anything due at all (perf 16.0.6) ───────────
// An idle org used to cost its six reads a tick (the warning, the expiry, the two ban reads, the open offers, the unwinding
// contracts) whether anything was due or not. Now one cross-org read per chunk of org ids asks each rule the per-org read
// asks (clockRules.ts, one definition), and only the orgs it names are walked, by the unchanged per-org code: the claims
// stay per org and claim-first. Every row is matched back to its org in code. A pre-read that fails, comes back full, does
// not end, or answers a row it cannot place walks its whole chunk org by org, as before: unknown is work, never "nothing due".

/** The whole chunk: the pre-read could not tell, so every org in it is walked as before. The pre-reads are exported so
 *  tests/marketplaceClockPreRead.test.ts pins each one directly (its rule, its paging, its fallback). */
export const EVERY = 'every' as const;
export type OrgsWithWork = ReadonlySet<string> | typeof EVERY;
const hasWork = (w: OrgsWithWork, org: string): boolean => w === EVERY || w.has(org);

/** A single-read pre-read's page: a page this full is saturated (the chunk is walked). Under PostgREST's max-rows. */
export const PRE_READ_CAP = 500;
/** A keyset pre-read stops (the chunk is walked) after this many pages; it otherwise reads until a page comes back EMPTY. */
const PRE_READ_MAX_PAGES = MAX_PAGES;
/** The unwinding pre-read names each org twice (seller or buyer): 50 orgs keep it to 100 ids a statement. */
export const UNWIND_PRE_READ_ORGS = 50;
/** The waiting stages with their contract's sides, the contract's own rule asked in the !inner embed. */
const STAGE_PRE_READ_COLS = 'id, contract:marketplace_contracts!inner(seller_org_id, buyer_org_id)';

const orgIdOf = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/** 1 and 2: the orgs with a listing due a warning, and those with one due to expire, from one read of both rules. */
export async function listingsDueIn(chunk: readonly string[], nowIso: string, dayIso: string): Promise<{ warn: OrgsWithWork; expire: OrgsWithWork }> {
    const every = { warn: EVERY, expire: EVERY };
    const warn = warnDueRule(nowIso, dayIso);
    const expire = expireDueRule(nowIso);
    try {
        const cols = ['id', 'organization_id', ...ruleColumns([warn, expire])].join(', ');
        const { data, error } = await supabase.from('marketplace_listings').select(cols)
            .in('organization_id', [...chunk]).or(orOfRules([warn, expire]))
            .order('organization_id', { ascending: true }).order('id', { ascending: true })
            .limit(PRE_READ_CAP);
        if (error) { log.warn('marketplace clock: the listings due could not be pre-read; the orgs are walked one by one', { orgs: chunk.length, code: error.code }); return every; }
        const rows = (data ?? []) as unknown as Array<Record<string, unknown>>;
        if (rows.length >= PRE_READ_CAP) { log.info('marketplace clock: the listings due filled the pre-read; the orgs are walked one by one', { orgs: chunk.length }); return every; }
        const inChunk = new Set(chunk);
        const warnOrgs = new Set<string>();
        const expireOrgs = new Set<string>();
        for (const r of rows) {
            const org = orgIdOf(r.organization_id);
            if (!org || !inChunk.has(org)) return every;
            const w = ruleHolds(r, warn);
            const x = ruleHolds(r, expire);
            // The SQL said one of the two holds: a row the code reads as neither is both, never nothing.
            if (w !== false || x === false) warnOrgs.add(org);
            if (x !== false || w === false) expireOrgs.add(org);
        }
        return { warn: warnOrgs, expire: expireOrgs };
    } catch (e) {
        log.warn('marketplace clock: the listings pre-read threw; the orgs are walked one by one', { orgs: chunk.length, kind: kindOf(e) });
        return every;
    }
}

/** 2b: the orgs with a ban that ended in the window (lifted, or run out), from one read of both rules. */
export async function bansEndedIn(chunk: readonly string[], nowMs: number): Promise<OrgsWithWork> {
    const nowIso = new Date(nowMs).toISOString();
    const sinceIso = new Date(nowMs - BAN_ENDED_WINDOW_MS).toISOString();
    try {
        const { data, error } = await supabase.from('organization_bans').select('organization_id')
            .in('organization_id', [...chunk]).or(orOfRules([banLiftedRule(sinceIso, nowIso), banRanOutRule(sinceIso, nowIso)]))
            .order('organization_id', { ascending: true }).order('id', { ascending: true })
            .limit(PRE_READ_CAP);
        if (error) { log.warn('marketplace clock: the bans that ended could not be pre-read; the orgs are walked one by one', { orgs: chunk.length, code: error.code }); return EVERY; }
        const rows = (data ?? []) as Array<{ organization_id: unknown }>;
        if (rows.length >= PRE_READ_CAP) { log.info('marketplace clock: the bans that ended filled the pre-read; the orgs are walked one by one', { orgs: chunk.length }); return EVERY; }
        const inChunk = new Set(chunk);
        const orgs = new Set<string>();
        for (const r of rows) {
            const org = orgIdOf(r.organization_id);
            if (!org || !inChunk.has(org)) return EVERY;
            orgs.add(org);
        }
        return orgs;
    } catch (e) {
        log.warn('marketplace clock: the bans pre-read threw; the orgs are walked one by one', { orgs: chunk.length, kind: kindOf(e) });
        return EVERY;
    }
}

/**
 * 3: the orgs whose listings hold an open offer the walk could withdraw (reachBeforeReads: one not inside one org with a
 * proposer recorded, or one whose proposing org is gone), keyset by id until a page comes back empty.
 */
export async function offersToJudgeIn(chunk: readonly string[]): Promise<OrgsWithWork> {
    try {
        const inChunk = new Set(chunk);
        const orgs = new Set<string>();
        let after: string | null = null;
        for (let page = 0; page < PRE_READ_MAX_PAGES; page++) {
            let q = withRule(supabase.from('marketplace_contracts').select(NOTICE_CONTRACT_COLS).in('listing_org_id', [...chunk]), OFFER_OPEN_RULE);
            if (after !== null) q = q.gt('id', after);
            const { data, error } = await q.order('id', { ascending: true }).limit(CONTRACT_PAGE);
            if (error) { log.warn('marketplace clock: the open offers could not be pre-read; the orgs are walked one by one', { orgs: chunk.length, code: error.code }); return EVERY; }
            const rows = (data ?? []) as unknown as NoticeContract[];
            if (rows.length === 0) return orgs;
            for (const c of rows) {
                const org = orgIdOf(c.listing_org_id);
                if (!org || !inChunk.has(org)) return EVERY;
                if (orgs.has(org)) continue;
                const first = reachBeforeReads(c);
                if (first === false || (typeof first === 'object' && first !== null)) orgs.add(org);
            }
            const last = rows[rows.length - 1].id;
            // The keyset must move forward, or the loop would read one page for ever.
            if (typeof last !== 'string' || (after !== null && last <= after)) return EVERY;
            after = last;
        }
        log.warn('marketplace clock: the open offers pre-read did not end; the orgs are walked one by one', { orgs: chunk.length });
        return EVERY;
    } catch (e) {
        log.warn('marketplace clock: the open offers pre-read threw; the orgs are walked one by one', { orgs: chunk.length, kind: kindOf(e) });
        return EVERY;
    }
}

/**
 * 4: the orgs a side of a contract cancelled from delivered with a delivered stage not yet unwound. The stage's rule on the
 * stage, the contract's rule (cancelled, the contract's own delivered_at set) in the !inner embed, and a side in the chunk,
 * keyset by stage id until a page comes back empty. Both sides in the chunk are named, as both their walks visit it today.
 */
export async function stagesWaitingIn(chunk: readonly string[]): Promise<OrgsWithWork> {
    try {
        const orgs = new Set<string>();
        for (const part of chunksOf(chunk, UNWIND_PRE_READ_ORGS)) {
            const inPart = new Set(part);
            const list = part.map(quoteFilterValue).join(',');
            let after: number | null = null;
            let ended = false;
            for (let page = 0; page < PRE_READ_MAX_PAGES; page++) {
                let q = withRule(withRule(supabase.from('marketplace_contract_milestones').select(STAGE_PRE_READ_COLS), STAGE_WAITING_RULE), CONTRACT_UNWINDING_RULE, 'contract.')
                    .or(`seller_org_id.in.(${list}),buyer_org_id.in.(${list})`, { referencedTable: 'contract' });
                if (after !== null) q = q.gt('id', after);
                const { data, error } = await q.order('id', { ascending: true }).limit(CONTRACT_PAGE);
                if (error) { log.warn('marketplace clock: the waiting stages could not be pre-read; the orgs are walked one by one', { orgs: chunk.length, code: error.code }); return EVERY; }
                const rows = (data ?? []) as unknown as Array<{ id: unknown; contract: unknown }>;
                if (rows.length === 0) { ended = true; break; }
                for (const s of rows) {
                    const c = (s.contract && typeof s.contract === 'object' && !Array.isArray(s.contract) ? s.contract : null) as { seller_org_id?: unknown; buyer_org_id?: unknown } | null;
                    const sides = c ? [orgIdOf(c.seller_org_id), orgIdOf(c.buyer_org_id)].filter((o): o is string => o !== null && inPart.has(o)) : [];
                    if (sides.length === 0) return EVERY;
                    for (const o of sides) orgs.add(o);
                }
                const last = rows[rows.length - 1].id;
                if (typeof last !== 'number' || !Number.isSafeInteger(last) || (after !== null && last <= after)) return EVERY;
                after = last;
            }
            if (!ended) { log.warn('marketplace clock: the waiting stages pre-read did not end; the orgs are walked one by one', { orgs: chunk.length }); return EVERY; }
        }
        return orgs;
    } catch (e) {
        log.warn('marketplace clock: the waiting stages pre-read threw; the orgs are walked one by one', { orgs: chunk.length, kind: kindOf(e) });
        return EVERY;
    }
}

/** The ids in order, each checked a uuid; one that is not is logged and fails the tick, as its walk always did. */
function checkedOrgIds(raw: readonly string[], what: string, out: MarketplaceClockResult): string[] {
    const ids: string[] = [];
    for (const r of raw) {
        try { ids.push(requireUuid(r, 'organizationId')); } catch (e) {
            out.failed = true;
            log.warn(what, { organizationId: r, kind: kindOf(e) });
        }
    }
    return ids;
}

/** The marketplace_clock cron body (see the file comment). Never throws. */
export async function runMarketplaceClock(nowMs: number = Date.now()): Promise<MarketplaceClockResult> {
    const result = emptyResult();
    let on: string[];
    let every: string[];
    try {
        // One read of the orgs for both halves: each list is exactly listModuleOrgs(key)'s.
        [on, every] = await listModuleOrgSets(['marketplace', null], nowMs);
    } catch (e) {
        log.warn('marketplace clock: the orgs could not be judged; nothing claimed', { kind: kindOf(e) });
        return { ...result, failed: true };
    }
    result.orgs = on.length;
    result.allOrgs = every.length;
    const nowIso = new Date(nowMs).toISOString();
    const dayIso = new Date(nowMs + EXPIRY_WARNING_MS).toISOString();
    const moved = new Map<string, number>();
    const add = (org: string, n: number) => { if (n > 0) moved.set(org, (moved.get(org) ?? 0) + n); };

    const listingsThrew = "marketplace clock: an org's listings tick threw";
    for (const chunk of chunksOf(checkedOrgIds(on, listingsThrew, result))) {
        const [due, bans] = await Promise.all([listingsDueIn(chunk, nowIso, dayIso), bansEndedIn(chunk, nowMs)]);
        for (const org of chunk) {
            try {
                if (hasWork(due.warn, org)) add(org, await warnExpiring(org, nowIso, dayIso, result));
                if (hasWork(due.expire, org)) add(org, await expireListings(org, nowIso, result));
                if (hasWork(bans, org)) await oweAgainAfterBansEnded(org, nowMs, result);
            } catch (e) {
                result.failed = true;
                log.warn(listingsThrew, { organizationId: org, kind: kindOf(e) });
            }
        }
    }

    const eligible = new Set(every);
    const memo: ReachMemo = { live: new Map(), selling: new Map() };
    const holders = new Map<string, Promise<number[]>>();
    const holdersOf = (org: string): Promise<number[]> => {
        let p = holders.get(org);
        if (!p) { p = sellAsOrgHolders(org); holders.set(org, p); }
        return p;
    };
    const done = new Set<number>();
    const contractsThrew = "marketplace clock: an org's contracts tick threw";
    for (const chunk of chunksOf(checkedOrgIds(every, contractsThrew, result))) {
        const [offers, stages] = await Promise.all([offersToJudgeIn(chunk), stagesWaitingIn(chunk)]);
        for (const org of chunk) {
            try {
                if (hasWork(offers, org)) add(org, await withdrawUnreachable(org, memo, result));
                if (hasWork(stages, org)) add(org, await retryUnwinding(org, eligible, done, holdersOf, result));
            } catch (e) {
                result.failed = true;
                log.warn(contractsThrew, { organizationId: org, kind: kindOf(e) });
            }
        }
    }

    if (orphanSweepDue(nowMs)) result.orphans = await dropMarketplaceOrphans(ORPHAN_BATCH);

    const lines: SweepLogEntry[] = [...moved].map(([organizationId, count]) => ({
        organizationId, job: MARKETPLACE_CLOCK_JOB, subject: null, recordId: null, outcome: 'advanced', count,
    }));
    try { result.logged = (await recordSweepActions(lines)).written; } catch { result.failed = true; }
    return result;
}
