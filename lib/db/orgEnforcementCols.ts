/**
 * The organizations columns the enforcement verdict is judged from, read by getOrgEnforcement (lib/db/organizations.ts) and,
 * beside the context's own columns, by contextAndEnforcementForOrg (lib/context.ts: the live minute pass reads the org row
 * once). One list, so the two reads cannot drift (tests/liveMinutePassOrgRead.test.ts).
 *
 * Import-free on purpose: lib/context.ts builds its select from this at load, so it must not reach the constant through
 * lib/db/organizations.ts, which a test may replace with a mock that names only what that test needs.
 */
export const ORG_ENFORCEMENT_COLS = 'suspended_at, over_cap_grace_until, member_count, pricing_tier';

/** The enforcement columns of one organizations row, as ORG_ENFORCEMENT_COLS reads them. */
export interface OrgEnforcementRow {
    suspended_at: string | null;
    over_cap_grace_until: string | null;
    member_count: number | null;
    pricing_tier: string | null;
}
