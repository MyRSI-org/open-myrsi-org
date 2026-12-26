/**
 * Test time budgets under coverage.
 *
 * v8 coverage gives every function in a worker block counters, the ESLint and TypeScript the source-text ratchets run
 * included, so CPU-bound work runs two to three times slower (two ratchets: 52 s plain, 122 s covered). A time budget
 * is a hang guard, never a speed claim: under coverage every budget scales by the same factor, the defaults in
 * vite.config.ts and each explicit one through `timeBudget`, and no verdict changes.
 */

/** How much longer every budget is when the run collects coverage. */
export const COVERAGE_BUDGET_SCALE = 4;

/** vite.config.ts hands the scale it chose to every worker under this name. */
export const TIME_BUDGET_SCALE_ENV = 'VITEST_TIME_BUDGET_SCALE';

/** True when the vitest command line turns coverage on. */
export function coverageRequested(argv: readonly string[]): boolean {
    return argv.some((a) => a === '--coverage' || a === '--coverage.enabled' || /^--coverage(\.enabled)?=true$/.test(a));
}

/** The scale for a run started with this command line: COVERAGE_BUDGET_SCALE under coverage, 1 otherwise. */
export function budgetScaleFor(argv: readonly string[]): number {
    return coverageRequested(argv) ? COVERAGE_BUDGET_SCALE : 1;
}

/** An explicit test, hook or file budget in ms, scaled the way vite.config.ts scales the defaults. */
export function timeBudget(ms: number): number {
    const scale = Number(process.env[TIME_BUDGET_SCALE_ENV]);
    return Number.isFinite(scale) && scale >= 1 ? ms * scale : ms;
}
