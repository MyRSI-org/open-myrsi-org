// Which orgs the Government clock may tick this time ("Orgs with Government off, or suspended,
// skipped; anything missed while off is flagged, never advanced").
//
// An org is ticked when ALL of these hold, read uncached for every tick (the switch by this job alone).
//   - its `settings.governmentsConfig.value.enabled` is exactly `true` (governmentEnabledOf — the
//     same rule the dispatcher's gate applies, but never through isGovernmentEnabled: that one is
//     cached for five minutes, so another replica's switch-off would still read "on", and it reports
//     a failed read as "off");
//   - it is not suspended (`organizations.suspended_at IS NULL`, and the vestigial
//     subscription_status 'suspended' / 'deleted' that lib/context.ts still treats as suspended);
//   - it is not locked over its member cap (evaluateOrgLock — the rule the dispatcher's write gate
//     reads through getOrgEnforcement; a locked org's members cannot vote, so the clock waits too).
//
// FAIL CLOSED, the whole read or nothing: any read error throws GovernmentGateUnreadable and the
// runner advances nothing this tick. An org whose facts cannot be judged (no tier row, no member
// count) is left out — it is not ticked, and whatever comes due meanwhile is flagged when it is.
//
// An org left out as SUSPENDED or LOCKED also has its watch line paused (best-effort; watch.ts
// pauseGovernmentClocks), the way the Government switch pauses it: its members could not act while
// it was out, so the first tick back must flag what came due meanwhile, not advance it — even when
// the spell was shorter than the watch row's gap.
//
// PostgREST's max-rows trims a page without an error, so the settings listing is keyset-paged on
// organization_id until a page comes back EMPTY — never "a short page means the end". The one exception is
// exact: a first page asked with `{ count: 'exact' }` that answers as many rows as its count holds the whole
// listing, so the empty page is not read (lib/db/keysetRead.ts firstPageWhole; 16.0.6 perf).

import { supabase, governmentEnabledOf } from '../common.js';
import { evaluateOrgLock } from '../organizations.js';
import { moduleOn } from '../../modules.js';
import { firstPageWhole } from '../keysetRead.js';
import { pauseGovernmentClocks } from './watch.js';
import { GovernmentGateUnreadable, GATE_MAX_PAGES, MODULE_ORG_PAGE, readOrgSnapshot, readTierCaps, type GateReadOptions, type OrgGateFacts } from './orgSnapshot.js';
import { log as baseLog } from '../../log.js';

export { GovernmentGateUnreadable, GATE_MAX_PAGES, MODULE_ORG_PAGE };

const log = baseLog.child({ module: 'db.sweeps.orgGate' });

/** Settings rows per keyset page (well under max-rows; a page the server shortens is not the end). */
export const GATE_PAGE_SIZE = 500;

type OrgFacts = Pick<OrgGateFacts, 'id' | 'suspended_at' | 'subscription_status' | 'member_count' | 'over_cap_grace_until' | 'pricing_tier'>;

/** Why an org with Government on is not ticked (for the structured log; never user-facing). */
export type GateExclusion = 'suspended' | 'locked' | 'no_tier' | 'no_member_count' | 'missing';

/**
 * PURE: is this org tickable, given its facts and its tier's cap? Exported so the rule is pinned
 * directly, not only through one fixture's path.
 */
export function gateVerdict(
    org: OrgFacts | undefined,
    tierMax: ReadonlyMap<string, number | null>,
    nowMs: number,
): { ok: true } | { ok: false; why: GateExclusion } {
    if (!org) return { ok: false, why: 'missing' };
    if (org.suspended_at != null || org.subscription_status === 'suspended' || org.subscription_status === 'deleted') {
        return { ok: false, why: 'suspended' };
    }
    const tier = org.pricing_tier || 'free';
    if (!tierMax.has(tier)) return { ok: false, why: 'no_tier' };
    if (typeof org.member_count !== 'number' || !Number.isFinite(org.member_count)) return { ok: false, why: 'no_member_count' };
    const lock = evaluateOrgLock({ memberCount: org.member_count, memberLimit: tierMax.get(tier) ?? null, graceUntil: org.over_cap_grace_until }, nowMs);
    if (lock.locked) return { ok: false, why: 'locked' };
    return { ok: true };
}

/** Every org id whose stored switch says Government is on (exactly `true`), in id order. */
async function listGovernmentOnOrgIds(): Promise<string[]> {
    const ids: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; ; page++) {
        if (page >= GATE_MAX_PAGES) throw new GovernmentGateUnreadable('the Government switch listing did not end');
        // The first page asks the count beside its rows: when it holds them all, it is the whole listing (firstPageWhole).
        let query = supabase.from('settings')
            .select('organization_id, enabled:value->enabled', page === 0 ? { count: 'exact' } : {})
            .eq('key', 'governmentsConfig')
            // Narrows the scan server-side; `->>` also matches the STRING "true", so the rows are
            // judged again below with the exact rule.
            .eq('value->>enabled', 'true')
            .not('organization_id', 'is', null);
        if (cursor !== null) query = query.gt('organization_id', cursor);
        const { data, error, count } = await query.order('organization_id', { ascending: true }).limit(GATE_PAGE_SIZE);
        if (error) throw new GovernmentGateUnreadable('could not read the Government switches', { cause: error });
        const rows = (data ?? []) as Array<{ organization_id: string | null; enabled: unknown }>;
        if (rows.length === 0) return ids;
        for (const row of rows) {
            if (typeof row.organization_id === 'string' && governmentEnabledOf({ enabled: row.enabled })) ids.push(row.organization_id);
        }
        if (page === 0 && firstPageWhole(rows.length, count)) return ids;
        const last = rows[rows.length - 1].organization_id;
        // The keyset must move forward, or the loop would read one page for ever.
        if (typeof last !== 'string' || (cursor !== null && last <= cursor)) {
            throw new GovernmentGateUnreadable('the Government switch listing did not advance');
        }
        cursor = last;
    }
}

/**
 * The orgs the Government clock may tick now, in id order. Throws GovernmentGateUnreadable on
 * any read error (the runner then advances nothing). Pauses the watch lines of the orgs it leaves
 * out as suspended or locked, best-effort (a failed pause is logged, never thrown).
 */
export async function listGovernmentClockOrgs(nowMs: number = Date.now()): Promise<string[]> {
    const onIds = await listGovernmentOnOrgIds();
    if (onIds.length === 0) return [];

    // The orgs' facts and the caps: shared with the sweeps that start together (orgSnapshot.ts, at most 15 s old); the switch
    // listing above is this job's own and fresh.
    const snapshot = await readOrgSnapshot();
    const facts = new Map<string, OrgFacts>();
    for (const id of onIds) {
        const f = snapshot.byId.get(id);
        if (f) facts.set(id, f);
    }
    const tierMax = facts.size > 0 ? await readTierCaps() : new Map<string, number | null>();

    const eligible: string[] = [];
    const shut: string[] = [];
    const excluded: Record<GateExclusion, number> = { suspended: 0, locked: 0, no_tier: 0, no_member_count: 0, missing: 0 };
    for (const id of onIds) {
        const verdict = gateVerdict(facts.get(id), tierMax, nowMs);
        if (verdict.ok) eligible.push(id);
        else {
            excluded[verdict.why] += 1;
            if (verdict.why === 'suspended' || verdict.why === 'locked') shut.push(id);
            if (verdict.why === 'no_tier' || verdict.why === 'no_member_count') {
                log.warn('government clock: org left out, its cap cannot be judged', { organizationId: id, why: verdict.why });
            }
        }
    }
    if (shut.length > 0) {
        const { paused, failedChunks } = await pauseGovernmentClocks(shut, new Date(nowMs).toISOString());
        if (failedChunks > 0) log.warn('government clock: could not pause the lines of suspended or locked orgs', { orgs: shut.length, failedChunks });
        else if (paused > 0) log.info('government clock: paused the lines of suspended or locked orgs', { paused });
    }
    log.debug('government clock: eligible orgs', { on: onIds.length, eligible: eligible.length, excluded });
    return eligible;
}

/**
 * The module ON by its stored switch, read uncached (lib/modules.ts moduleOn, the server gate's own rule), not suspended and
 * not locked over the member cap (gateVerdict). Keyset-paged on id until a page comes back EMPTY, or a first page holds as
 * many orgs as its exact count (firstPageWhole). FAIL CLOSED: any read error throws GovernmentGateUnreadable and the caller
 * advances nothing. `null` is a CORE module with no switch: every org, by suspension and the member cap alone. `fresh` (an
 * operator's press, never a sweep) reads for itself.
 */
export async function listModuleOrgs(moduleKey: string | null, nowMs: number = Date.now(), opts: GateReadOptions = {}): Promise<string[]> {
    return (await listModuleOrgSets([moduleKey], nowMs, opts))[0];
}

/**
 * listModuleOrgs for several keys from ONE read of the orgs and one of the member caps (the Marketplace clock's two
 * halves, perf 16.0.6): each answer, in the order of `moduleKeys`, is exactly what listModuleOrgs(key) answers. The same
 * fail-closed rule: any read error throws GovernmentGateUnreadable and the caller advances nothing.
 */
export async function listModuleOrgSets(moduleKeys: ReadonlyArray<string | null>, nowMs: number = Date.now(), opts: GateReadOptions = {}): Promise<string[][]> {
    // One read of the orgs (and of the caps) shared by the sweeps that start together (orgSnapshot.ts); the switch and the gate are
    // judged here, per caller, at its own instant.
    const { orgs } = await readOrgSnapshot(opts);
    const onFor = (moduleKey: string | null) => (moduleKey === null
        ? orgs
        : orgs.filter((f) => moduleOn((f.features && typeof f.features === 'object' ? f.features : {}) as Parameters<typeof moduleOn>[0], moduleKey)));
    const ons = moduleKeys.map(onFor);
    if (ons.every((on) => on.length === 0)) return ons.map(() => []);
    const tierMax = await readTierCaps(opts);
    return ons.map((on) => on.filter((f) => gateVerdict(f, tierMax, nowMs).ok).map((f) => f.id));
}
