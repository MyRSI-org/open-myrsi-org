// Is this error PostgREST/Postgres saying "that relation does not exist"?
//
// Deliberately its OWN module rather than a member of common.ts, for two reasons.
// It is a pure predicate with no dependencies, so importing it costs nothing and
// cannot pull the Supabase client into a module that only wanted the check. And
// common.ts is mocked wholesale by a great many tests (`vi.mock('../lib/db/common.js',
// () => ({ supabase }))`), which SHADOWS every export the mock does not restate —
// so living there made this helper silently undefined inside those suites, which is
// exactly how it first broke two of them.

/**
 * Does this error mean "the relation does not exist"?
 *
 * PostgREST answers an unknown relation out of its SCHEMA CACHE with PGRST205; raw
 * Postgres 42P01 essentially never reaches us through it. A guard that tests only
 * 42P01 therefore 500s the caller on a table whose migration has not run yet,
 * instead of degrading to empty — which is why the handful of sites listed in
 * tests/missingRelationGuard.test.ts accept both codes.
 *
 * ── READ THIS BEFORE ADOPTING IT ANYWHERE NEW ──────────────────────────────
 * PGRST205 does NOT only mean "table absent". PostgREST returns it for EVERY table
 * at once when its schema-cache reload fails against a perfectly healthy, fully
 * migrated database. Widening a guard to swallow it converts a loud, fleet-wide 500
 * into SILENT EMPTY DATA for every tenant simultaneously: blank branding, empty
 * rosters, defaulted feature flags, and no error anywhere. That is why this helper
 * is deliberately NOT adopted across the ~120 other 42P01 sites in this repo, and
 * why the drift test pins its adopters as a list that may only SHRINK.
 *
 * On a SECURITY-relevant read, do not use it bare — pair it with a "has this table
 * ever answered?" latch, the way readPlatformSettings does with
 * platformSettingsTableSeen. Once the table has responded once in this process, a
 * later PGRST205 is a cache fault rather than an absence and must NOT be swallowed.
 *
 * NEVER adopt it in isCustomerUnderSecurityHold (swallowing there would let an
 * irreversible customer delete run against an account under security hold) or in
 * recordAdminActionStrict (it would let that same delete run unaudited). Both carry
 * a comment saying so at the site.
 *
 * Distinct from safeFetch's own predicate below, which is deliberately broader: that
 * one covers the whole migration-lag family (missing COLUMN, ambiguous join), not
 * just a missing relation.
 */
const MISSING_RELATION_CODES = new Set(['42P01', 'PGRST205']);

export function isMissingRelationError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    // Accepts both shapes seen in this repo: the { data, error } tuple's `error`, and
    // a THROWN error that wraps one as `.error`.
    const e = err as { code?: unknown; error?: { code?: unknown } | null };
    const code = typeof e.code === 'string' ? e.code
        : typeof e.error?.code === 'string' ? e.error.code
        : '';
    return MISSING_RELATION_CODES.has(code);
}
