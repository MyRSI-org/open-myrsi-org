// Wave 5: the org-gate facts the sweeps that start together share.
//
// Every org-gated sweep (orgGate.ts listGovernmentClockOrgs and listModuleOrgSets, and through them intel_tick, academy_clock,
// government_windows and government_terms, marketplace_clock, federation_pull, fleet_clock and the rest) judges an org from the same
// facts: its organizations row (the module switches, suspension, the member count and the over-cap clock, its tier) and its tier's
// member cap. At a five-minute mark four or five jobs start in the same second and each read them for itself. Now ONE read of the
// orgs (keyset to the end, firstPageWhole on its first page) is shared by the callers that ask while it is in flight or within
// ORG_SNAPSHOT_SHARE_MS of the moment it was sent (lib/sharedRead.ts: bounded by the answer's age, never by the minute). The active
// member caps (the price ladder) are held up to TTL.PRICING_TIERS under SWEEP_TIER_CAPS_KEY, which invalidatePricingTiers drops with
// the rest of the ladder (the portal's platform:update_pricing_tier, the one writer): a read begun before that drop puts nothing
// back, and a failed read is never held (lib/cache.ts getOrBuild).
//
// What each caller still does for itself: its module switch (moduleOn) and the gate (gateVerdict), judged at its own instant; the
// Government switch listing, read fresh each tick (orgGate.ts); the pause of the Government lines of orgs left out (once per
// listing). A failed read is never shared: every caller waiting on it throws GovernmentGateUnreadable (fail closed: it advances
// nothing, as it would had it read for itself and failed), and the next caller reads afresh. So a suspension, a switch-off or a
// member count is judged from facts at most ORG_SNAPSHOT_SHARE_MS old, plus the read's own time.

import { supabase } from '../common.js';
import { firstPageWhole } from '../keysetRead.js';
import { sharedRead } from '../../sharedRead.js';
import { cache, TTL, SWEEP_TIER_CAPS_KEY } from '../../cache.js';

/** The eligibility read failed. Nothing is ticked. */
export class GovernmentGateUnreadable extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = 'GovernmentGateUnreadable';
    }
}

/** How long a read of the orgs (or of the caps) is shared after it was sent. */
export const ORG_SNAPSHOT_SHARE_MS = 15_000;
/** Orgs read per page (a page the server shortens is not the end). */
export const MODULE_ORG_PAGE = 500;
/** Runaway backstop: 2,000 pages of 500 is a million orgs. Past it the tick advances nothing. */
export const GATE_MAX_PAGES = 2000;
/** Active tiers read at once: the pricing ladder is a handful of rows; a ladder past this cannot be judged whole (fail closed). */
export const TIER_LADDER_CAP = 500;

const ORG_FACTS_COLS = 'id, features, suspended_at, subscription_status, member_count, over_cap_grace_until, pricing_tier' as const;

/** One org as the gate judges it. */
export interface OrgGateFacts {
    id: string;
    features: unknown;
    suspended_at: string | null;
    subscription_status: string | null;
    member_count: number | null;
    over_cap_grace_until: string | null;
    pricing_tier: string | null;
}

/** Every org, in id order, frozen (the answer is shared: no caller may change it). */
export interface OrgSnapshot {
    orgs: ReadonlyArray<Readonly<OrgGateFacts>>;
    byId: ReadonlyMap<string, Readonly<OrgGateFacts>>;
}

/** Every org's gate facts, keyset by id to an empty page (or a first page as long as its exact count). Throws GovernmentGateUnreadable. */
async function readOrgFacts(): Promise<OrgSnapshot> {
    const orgs: OrgGateFacts[] = [];
    let cursor: string | null = null;
    for (let page = 0; ; page++) {
        if (page >= GATE_MAX_PAGES) throw new GovernmentGateUnreadable('the org listing did not end');
        let q = supabase.from('organizations').select(ORG_FACTS_COLS, page === 0 ? { count: 'exact' } : {});
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error, count } = await q.order('id', { ascending: true }).limit(MODULE_ORG_PAGE);
        if (error) throw new GovernmentGateUnreadable('could not read the orgs', { cause: error });
        const rows = (data ?? []) as OrgGateFacts[];
        if (rows.length === 0) break;
        orgs.push(...rows);
        // A first page holding every org (its count beside it) is the whole listing; anything else reads on to an empty page.
        if (page === 0 && firstPageWhole(rows.length, count)) break;
        const last = rows[rows.length - 1].id;
        // The keyset must move forward, or the loop would read one page for ever.
        if (typeof last !== 'string' || (cursor !== null && last <= cursor)) throw new GovernmentGateUnreadable('the org listing did not advance');
        cursor = last;
    }
    for (const o of orgs) Object.freeze(o);
    return Object.freeze({ orgs: Object.freeze(orgs), byId: new Map(orgs.map((o) => [o.id, o])) });
}

/** Every active tier's member cap (null: no cap). Throws GovernmentGateUnreadable on a failed read or a ladder it cannot hold whole. */
export async function readActiveTierCaps(): Promise<ReadonlyMap<string, number | null>> {
    const { data, error, count } = await supabase.from('pricing_tiers').select('tier_name, max_members', { count: 'exact' })
        .eq('is_active', true).order('tier_name', { ascending: true }).limit(TIER_LADDER_CAP);
    if (error) throw new GovernmentGateUnreadable('could not read the member caps', { cause: error });
    const rows = (data ?? []) as Array<{ tier_name: string; max_members: number | null }>;
    // The ladder is judged whole or not at all: a tier missing from a cut read would read as "no tier" for its orgs.
    if (!firstPageWhole(rows.length, count)) throw new GovernmentGateUnreadable('the member caps could not be read whole');
    const caps = new Map<string, number | null>();
    for (const row of rows) caps.set(row.tier_name, row.max_members);
    return caps;
}

const ORG_FACTS_KEY = 'sweeps:org_gate_facts';

/** Whether a caller takes the shared answer (a sweep) or reads for itself (an operator's press: never an answer read before it). */
export interface GateReadOptions { fresh?: boolean }

/** The orgs' gate facts, shared as above (single flight, at most ORG_SNAPSHOT_SHARE_MS old) unless `fresh`. Throws GovernmentGateUnreadable. */
export function readOrgSnapshot(opts: GateReadOptions = {}): Promise<OrgSnapshot> {
    return opts.fresh ? readOrgFacts() : sharedRead(ORG_FACTS_KEY, ORG_SNAPSHOT_SHARE_MS, readOrgFacts);
}

/**
 * The active member caps, held up to TTL.PRICING_TIERS and dropped by every tier edit (invalidatePricingTiers), unless `fresh`. Read
 * only by a caller that has an org to judge. A failed read throws GovernmentGateUnreadable to every caller waiting on it and is
 * never held, so it never becomes an empty ladder.
 */
export function readTierCaps(opts: GateReadOptions = {}): Promise<ReadonlyMap<string, number | null>> {
    return opts.fresh ? readActiveTierCaps() : cache.getOrBuild(SWEEP_TIER_CAPS_KEY, TTL.PRICING_TIERS, readActiveTierCaps);
}
