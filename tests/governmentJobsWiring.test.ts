// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The two Government jobs as server.ts schedules them (lib/db/sweeps/governmentJobs.ts):
// government_windows runs elections, then motions, bills and orders; government_terms runs the
// terms slice only. The slice modules (lanes E and T) are stubbed; the loop and the fake database
// are real, so this proves the wiring end to end through the eligibility read and the watch row.
// =============================================================================

import type { FakeDb } from './fixtures/sweepFakeDb';

const h = vi.hoisted(() => {
    const logger: Record<string, unknown> = {};
    for (const k of ['debug', 'info', 'warn', 'error']) logger[k] = vi.fn();
    logger.child = () => logger;
    const calls: Array<[string, string]> = [];
    const slice = (name: string) => vi.fn(async (t: { organizationId: string }) => { calls.push([name, t.organizationId]); return { changed: false }; });
    return {
        db: null as unknown as FakeDb,
        logger,
        calls,
        tickElections: slice('elections'),
        tickMotions: slice('motions'),
        tickBills: slice('bills'),
        tickOrders: slice('orders'),
        tickTerms: slice('terms'),
    };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (h.db.client as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/log.js', () => ({ log: h.logger }));
vi.mock('../lib/db/government/electionClock.js', () => ({ tickElections: h.tickElections }));
vi.mock('../lib/db/government/govClock.js', () => ({ tickMotions: h.tickMotions, tickBills: h.tickBills, tickOrders: h.tickOrders, tickTerms: h.tickTerms }));

import { makeFakeDb } from './fixtures/sweepFakeDb';
import { GOVERNMENT_JOB_STEPS, runGovernmentWindows, runGovernmentTerms } from '../lib/db/sweeps/governmentJobs';

const ORG = '00000000-0000-4000-8000-000000000001';
const T0 = Date.parse('2026-09-23T12:00:00.000Z');

beforeEach(() => {
    h.calls.length = 0;
    h.db = makeFakeDb({
        settings: [{ organization_id: ORG, key: 'governmentsConfig', value: { enabled: true } }],
        organizations: [{ id: ORG, suspended_at: null, subscription_status: 'active', member_count: 3, over_cap_grace_until: null, pricing_tier: 'free' }],
        pricing_tiers: [{ tier_name: 'free', max_members: 20, is_active: true }],
        government_clock: [],
        sweep_actions: [],
    });
});

describe('the Government jobs, wired', () => {
    it('government_windows: elections, then motions, bills and orders — each handed the same tick', async () => {
        const s = await runGovernmentWindows(new Date(T0));
        expect(s).toMatchObject({ job: 'government_windows', ran: true, ticked: 1 });
        expect(h.calls).toEqual([['elections', ORG], ['motions', ORG], ['bills', ORG], ['orders', ORG]]);
        const tick = h.tickElections.mock.calls[0][0] as unknown as Record<string, unknown>;
        expect(tick).toMatchObject({ organizationId: ORG, job: 'government_windows', nowIso: new Date(T0).toISOString(), watchingSince: new Date(T0).toISOString() });
        expect(h.tickMotions.mock.calls[0][0]).toBe(tick);
        expect(h.tickTerms).not.toHaveBeenCalled();
    });

    it('government_terms: the terms slice only, once the clock has watched the org', async () => {
        await runGovernmentWindows(new Date(T0));
        h.calls.length = 0;
        const s = await runGovernmentTerms(new Date(T0 + 20 * 60_000));
        expect(s).toMatchObject({ job: 'government_terms', ran: true, ticked: 1 });
        expect(h.calls).toEqual([['terms', ORG]]);
    });

    it('the step table names each slice by the record kind it logs', () => {
        expect(GOVERNMENT_JOB_STEPS.government_windows.map((s) => s.subject)).toEqual(['government_election', 'government_motion', 'government_bill', 'government_order', 'government_case']);
        expect(GOVERNMENT_JOB_STEPS.government_terms.map((s) => s.subject)).toEqual(['government_holder']);
        // The terms step names its pre-read; this file's stubbed module has none, so it throws and every org is walked (above).
        expect(GOVERNMENT_JOB_STEPS.government_terms[0].dueOrgs).toBeTypeOf('function');
    });
});
