/**
 * Detail/single-slice subset -> the parent load-subset that hydrates its slice.
 *
 * Shared by DataContext (the Phase-3 lazy loaded-gate and the patch fail-safe) and
 * DataCoreContext (the realtime patch cooldown, which keys on the BUNDLE so a flood
 * cannot claim one budget per HR/warehouse/QM slice).
 *
 * INVARIANT: every subset entityPatchTable can return MUST either appear as a key
 * here or itself be a branch of fetchDataSubset. An unmapped name falls through that
 * switch's final else to getInitialState() — a full boot-bundle download per
 * coalesced refetch, which is the amplification this map exists to avoid.
 */
export const DETAIL_SUBSET_PARENT: Record<string, string> = {
    warehouse_catalog: 'warehouse',
    warehouse_stock: 'warehouse',
    warehouse_requests: 'warehouse',
    // The v15 Alliances slices (org_alliances, diplomatic_notes, diplomatic_health, alliance_conversations) are retired
    // with their bundle; the Alliances pages read their own subsets.
    treasury_accounts: 'finances',
    treasury_ledger: 'finances',
    finances_overview: 'finances',
    finances_ready: 'finances',
    // QM catalog/locations + the overview/low-stock aggregates load with the
    // mount bundle; issuances + member-records load with the tab-lazy
    // 'qm_issuances' bundle — gate each on its TRUE load parent so a patch
    // never half-hydrates a slice the user hasn't loaded.
    qm_catalog: 'quartermaster',
    qm_location: 'quartermaster',
    qm_stock_health: 'quartermaster',
    qm_issuance: 'qm_issuances',
    qm_member_records: 'qm_issuances',
    // hr is likewise eager — entries route the patch fail-safe to the 'hr'
    // bundle branch (the detail subsets have no list branch of their own).
    hr_applications: 'hr',
    hr_interviews: 'hr',
    hr_jobs: 'hr',
    hr_transfers: 'hr',
    hr_templates: 'hr',
    hr_positions: 'hr',
    // The roster lives in the eager 'main' boot bundle — route the user-patch
    // fail-safe (and the loaded-gate) to 'main'.
    users: 'main',
    // fleet IS lazy — these also gate patches on the parent's loaded state.
    user_ships: 'fleet',
    fleet_groups: 'fleet',
};

/**
 * Two names for ONE subset.
 *
 * `fetchDataSubset` dispatches 'requests' and 'service_requests' to the same branch,
 * writing the same slice — but every guard in the system keys on the caller's raw
 * STRING: the generation guard, the 2s dedupe, the loaded-subsets set and DataCore's
 * 10s cooldown. So two fetches of identical data were treated as unrelated and raced
 * each other, in exactly the guard that exists to stop that. Both names are live and
 * reachable together: the reconnect resync and refreshRequests use 'requests' while
 * the realtime patch path derives 'service_requests' from the table name.
 *
 * Folded at the door instead of renamed at ~40 call sites, which would have been a
 * much larger diff with more places to miss one.
 */
export const SUBSET_ALIASES: Record<string, string> = {
    service_requests: 'requests',
};

/** The one true name for `subset` — collapses an alias, nothing else. */
export const canonicalSubset = (subset: string): string => SUBSET_ALIASES[subset] ?? subset;

/**
 * The bundle that actually re-hydrates `subset` — itself when it is already one.
 *
 * Folds the alias FIRST, so 'service_requests' resolves via 'requests'. Deliberately
 * distinct from canonicalSubset: a detail subset such as 'warehouse_catalog' keeps its
 * OWN dedupe and generation key (two different details of one parent must not collapse
 * into each other) while gating on the 'warehouse' parent's loaded state.
 */
export const parentSubset = (subset: string): string => {
    const c = canonicalSubset(subset);
    return DETAIL_SUBSET_PARENT[c] ?? c;
};
