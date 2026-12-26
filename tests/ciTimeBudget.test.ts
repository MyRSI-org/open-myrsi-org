// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import { availableParallelism } from 'node:os';
import { getHeapStatistics } from 'node:v8';
import { COVERAGE_BUDGET_SCALE, TIME_BUDGET_SCALE_ENV, budgetScaleFor, coverageRequested, timeBudget } from './helpers/timeBudget';

// =============================================================================
// v16 through CI under coverage without weakening a check. Under coverage every time budget scales by one factor (the
// config's defaults and each explicit budget through timeBudget), the worker count never exceeds the machine's cores,
// and a run without coverage keeps the budgets as written.
// =============================================================================

type TestOptions = { maxWorkers: number; testTimeout: number; hookTimeout: number; env: Record<string, string>; vmMemoryLimit: number };

/** The config vite.config.ts builds for a vitest command line. */
async function configFor(argv: string[]): Promise<TestOptions> {
    const factory = (await import('../vite.config')).default as unknown as (env: { command: string; mode: string }) => { test: TestOptions };
    const real = process.argv;
    process.argv = argv;
    try {
        return factory({ command: 'serve', mode: 'test' }).test;
    } finally {
        process.argv = real;
    }
}

const RUN = ['node', 'vitest.mjs', 'run'];
const savedScale = process.env[TIME_BUDGET_SCALE_ENV];
afterEach(() => {
    if (savedScale === undefined) delete process.env[TIME_BUDGET_SCALE_ENV];
    else process.env[TIME_BUDGET_SCALE_ENV] = savedScale;
});

describe('the command line decides the scale', () => {
    it('coverage on in any of its spellings scales; off, or not asked, does not', () => {
        for (const flag of ['--coverage', '--coverage.enabled', '--coverage=true', '--coverage.enabled=true']) {
            expect(coverageRequested([...RUN, flag]), flag).toBe(true);
            expect(budgetScaleFor([...RUN, flag]), flag).toBe(COVERAGE_BUDGET_SCALE);
        }
        for (const argv of [RUN, [...RUN, '--coverage=false'], [...RUN, '--coverage.enabled=false'], [...RUN, '--coverage.reporter=text']]) {
            expect(coverageRequested(argv), argv.join(' ')).toBe(false);
            expect(budgetScaleFor(argv), argv.join(' ')).toBe(1);
        }
        expect(COVERAGE_BUDGET_SCALE).toBeGreaterThan(1);
    });
});

describe('vite.config.ts scales the defaults and hands the scale to the workers', () => {
    it('under coverage: every default budget times the scale, and the scale in the workers\' environment', { timeout: timeBudget(30_000) }, async () => {
        const t = await configFor([...RUN, '--coverage', '--maxWorkers=4']);
        expect(t.testTimeout).toBe(5_000 * COVERAGE_BUDGET_SCALE);
        expect(t.hookTimeout).toBe(10_000 * COVERAGE_BUDGET_SCALE);
        expect(t.env[TIME_BUDGET_SCALE_ENV]).toBe(String(COVERAGE_BUDGET_SCALE));
    });

    it('without coverage: the budgets as written, scale 1', { timeout: timeBudget(30_000) }, async () => {
        const t = await configFor(RUN);
        expect(t.testTimeout).toBe(5_000);
        expect(t.hookTimeout).toBe(10_000);
        expect(t.env[TIME_BUDGET_SCALE_ENV]).toBe('1');
    });

    it('never more workers than six, and never more than the machine has', { timeout: timeBudget(30_000) }, async () => {
        const t = await configFor(RUN);
        expect(t.maxWorkers).toBe(Math.min(6, availableParallelism()));
    });

    it('a screen worker is recycled at half the heap a worker has, never left to fill it', { timeout: timeBudget(30_000) }, async () => {
        // Vitest's own limit (memory over workers, 4 GB on CI) sat above a worker's 2 GB heap: the worker died first.
        const heap = getHeapStatistics().heap_size_limit;
        for (const argv of [RUN, [...RUN, '--coverage']]) {
            const t = await configFor(argv);
            expect(t.vmMemoryLimit, argv.join(' ')).toBe(Math.floor(heap / 2));
            expect(t.vmMemoryLimit, argv.join(' ')).toBeGreaterThan(1);
        }
    });

    it('the scale the config chose reached this worker', () => {
        expect(savedScale).toMatch(/^[1-9][0-9]*$/);
        expect(timeBudget(1_000)).toBe(1_000 * Number(savedScale));
    });
});

describe('an explicit budget scales the same way', () => {
    it('times the scale in the environment; as written when there is none or it is not a scale', () => {
        process.env[TIME_BUDGET_SCALE_ENV] = String(COVERAGE_BUDGET_SCALE);
        expect(timeBudget(60_000)).toBe(60_000 * COVERAGE_BUDGET_SCALE);
        process.env[TIME_BUDGET_SCALE_ENV] = '1';
        expect(timeBudget(60_000)).toBe(60_000);
        delete process.env[TIME_BUDGET_SCALE_ENV];
        expect(timeBudget(60_000)).toBe(60_000);
        process.env[TIME_BUDGET_SCALE_ENV] = 'x';
        expect(timeBudget(60_000)).toBe(60_000);
    });
});
