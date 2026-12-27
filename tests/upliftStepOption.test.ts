// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
// These steps are 16.0's for ever; the build's release line moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));
import { runUplift } from '../lib/db/uplift/runner';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import { UpliftRefusal } from '../lib/db/uplift/types';
import type { StepOutcome, UpliftStep } from '../lib/db/uplift/types';
import { makeRowStore, makeFakeNotify, orgRow } from './fixtures/upliftRowStore';

// =============================================================================
// `--step <id>` runs exactly that step of the release line for each org. Re-running the whole 16.0 line would re-run
// steps that write against data orgs have changed since, so the move runs alone. An unknown id, or a step of another
// release line, refuses before anything is read; without `--step` the runner runs the whole line as before.
// =============================================================================

const ORG_A = '00000000-0000-4000-8000-0000000000e1';
const ORG_B = '00000000-0000-4000-8000-0000000000e2';
const NOW = () => new Date('2026-12-08T10:00:00.000Z');

const nothing = (): StepOutcome => ({ notices: [], carried: 0, defaulted: [], unmatched: { count: 0, ids: [] } });
function recordingStep(id: string, release: string, ran: string[]): UpliftStep {
    return { id, release, module: 'console', rule: 'D-1', owedSources: [], plan: async (ctx) => { ran.push(`${id}@${ctx.org.slug}`); return nothing(); } };
}
const world = () => makeRowStore({
    organizations: [orgRow(ORG_A, 'alpha'), orgRow(ORG_B, 'bravo')],
    settings: [], release_notices: [], users: [], notifications: [],
});
const run = (steps: UpliftStep[], stepFilter: string | null, version = '16.0') => {
    const store = world();
    return { store, promise: runUplift({ mode: 'dry-run', client: store.client, notify: makeFakeNotify(store).notify, now: NOW, steps, version, stepFilter }) };
};

describe('the runner: stepFilter', () => {
    it('runs exactly that step for each org; without it, the whole line as before', async () => {
        const ran: string[] = [];
        const steps = [recordingStep('one.first', '16.0', ran), recordingStep('two.second', '16.0', ran), recordingStep('three.later', '16.1', ran)];
        const only = await run(steps, 'two.second').promise;
        expect(ran.sort()).toEqual(['two.second@alpha', 'two.second@bravo']);
        expect(only.steps.map((s) => s.id)).toEqual(['two.second']);
        ran.length = 0;
        await run(steps, null).promise;
        expect(ran.sort()).toEqual(['one.first@alpha', 'one.first@bravo', 'two.second@alpha', 'two.second@bravo']);
    });

    it('an unknown id refuses before anything is read', async () => {
        const ran: string[] = [];
        const { store, promise } = run([recordingStep('one.first', '16.0', ran)], 'no.such_step');
        await expect(promise).rejects.toBeInstanceOf(UpliftRefusal);
        await expect(run([recordingStep('one.first', '16.0', ran)], 'no.such_step').promise).rejects.toThrow(/unknown step "no.such_step"/);
        expect(ran).toEqual([]);
        expect(store.calls).toEqual([]);
    });

    it('a step of another release line refuses before anything is read', async () => {
        const ran: string[] = [];
        const { store, promise } = run([recordingStep('one.first', '16.0', ran), recordingStep('three.later', '16.1', ran)], 'three.later', '16.0');
        await expect(promise).rejects.toThrow(/belongs to release 16.1, not 16.0/);
        expect(ran).toEqual([]);
        expect(store.calls).toEqual([]);
    });

    it('the real registry: console.branding_one_home is one step of 16.0, and --step picks it alone', async () => {
        const named = UPLIFT_STEPS.filter((s) => s.id === 'console.branding_one_home');
        expect(named).toHaveLength(1);
        expect(named[0].release).toBe('16.0');
        const store = world();
        const report = await runUplift({
            mode: 'dry-run', client: store.client, notify: makeFakeNotify(store).notify, now: NOW, stepFilter: 'console.branding_one_home',
        });
        expect(report.steps.map((s) => s.id)).toEqual(['console.branding_one_home']);
        expect(store.writes()).toEqual([]);
    });
});
