// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

// =============================================================================
// Wave 5: one org-gate read shared by the sweeps that start together
// =============================================================================
// At a five-minute mark government_windows, intel_tick, academy_clock and fleet_clock start in the same second (at :00 and :30
// marketplace_clock and federation_pull too), and each read every org's gate facts and the member caps for itself: five or six
// reads of organizations and as many of pricing_tiers. Now one read of each (lib/db/sweeps/orgSnapshot.ts through
// lib/sharedRead.ts) serves every caller that asks while it is in flight or within ORG_SNAPSHOT_SHARE_MS (15 s) of the moment it
// was sent. Each caller still judges its own switch and the gate at its own instant; the Government switch listing stays the job's
// own; the pause of the Government lines runs once per Government listing. A failed read is never shared: everyone waiting on it
// fails closed (GovernmentGateUnreadable, nothing advances), and the next caller reads afresh.
// =============================================================================

const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.fake.supabase.from(t), rpc: async () => ({ data: null, error: { code: '42883', message: 'no' } }) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
const { listModuleOrgs, listModuleOrgSets, listGovernmentClockOrgs, GovernmentGateUnreadable } = await import('../lib/db/sweeps/orgGate');
const { ORG_SNAPSHOT_SHARE_MS } = await import('../lib/db/sweeps/orgSnapshot');
const { _resetSharedReads } = await import('../lib/sharedRead');
const { invalidatePricingTiers, TTL } = await import('../lib/cache');

const T0 = Date.parse('2026-12-16T10:00:00.000Z');
const orgId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const iso = (ms: number) => new Date(ms).toISOString();

/** Ten orgs: every module on, one suspended, one locked over its cap, one with Academy off, one on a tier with no active row. */
function seed() {
    const fake = makeFakePostgrest();
    const ids = Array.from({ length: 10 }, (_, i) => orgId(i + 1));
    fake.tables.organizations = ids.map((id) => ({
        id, features: { intel: { enabled: true }, academy: { enabled: true }, marketplace: { enabled: true }, fleet: { enabled: true } },
        suspended_at: null, subscription_status: 'active', member_count: 5, over_cap_grace_until: null, pricing_tier: 'free',
    }));
    const org = (n: number) => fake.tables.organizations[n - 1];
    org(2).suspended_at = iso(T0 - 60_000);
    Object.assign(org(3), { pricing_tier: 'small', member_count: 9 });
    org(4).features = { intel: { enabled: true }, academy: { enabled: false } };
    org(5).pricing_tier = 'retired';
    fake.tables.pricing_tiers = [
        { tier_name: 'free', max_members: null, is_active: true },
        { tier_name: 'small', max_members: 5, is_active: true },
        { tier_name: 'retired', max_members: 50, is_active: false },
    ];
    fake.tables.settings = ids.map((id) => ({ organization_id: id, key: 'governmentsConfig', 'value->>enabled': 'true', enabled: true }));
    fake.tables.government_clock = ids.map((id) => ({ organization_id: id, watching_since: iso(T0 - 3_600_000), updated_at: iso(T0 - 3_600_000) }));
    h.fake = fake;
    return { fake, ids };
}

/** What a :00 minute's org-gated jobs ask the gate, all at once (fleet_clock's cover listing is listModuleOrgs('fleet')). */
const atTheMark = () => Promise.all([
    listGovernmentClockOrgs(T0), // government_windows
    listModuleOrgs('intel', T0), // intel_tick
    listModuleOrgs('academy', T0), // academy_clock
    listModuleOrgs('fleet', T0), // fleet_clock
    listModuleOrgSets(['marketplace', null], T0), // marketplace_clock
    listModuleOrgs('intel', T0), // federation_pull
]);

const reads = (fake: FakePostgrest, table: string) => fake.calls.filter((c) => c.table === table && c.op === 'select').length;

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
});
afterEach(() => { vi.useRealTimers(); });

describe('the jobs that start together share one read of the orgs and one of the caps', () => {
    it('a :00 minute\'s six gated jobs cost 1 organizations + 1 pricing_tiers read, was 6 + 6', async () => {
        const { fake } = seed();
        await atTheMark();
        expect({ organizations: reads(fake, 'organizations'), pricing_tiers: reads(fake, 'pricing_tiers') }).toEqual({ organizations: 1, pricing_tiers: 1 });
        // The Government switch listing is the windows job's own, read fresh.
        expect(reads(fake, 'settings')).toBe(1);
    });

    it('each answer is exactly what that caller read alone answers: the switch and the gate are still judged per caller', async () => {
        const { ids } = seed();
        const shared = await atTheMark();
        const alone: unknown[] = [];
        for (const one of [
            () => listGovernmentClockOrgs(T0), () => listModuleOrgs('intel', T0), () => listModuleOrgs('academy', T0),
            () => listModuleOrgs('fleet', T0), () => listModuleOrgSets(['marketplace', null], T0), () => listModuleOrgs('intel', T0),
        ]) {
            _resetSharedReads();
            seed();
            alone.push(await one());
        }
        expect(shared).toEqual(alone);
        // Suspended (2), locked (3) and no active tier (5) are out everywhere; Academy off (4) is out of Academy alone.
        const intel = shared[1] as string[];
        expect(intel).toEqual(ids.filter((_, i) => ![1, 2, 4].includes(i)));
        expect(shared[2]).toEqual(intel.filter((id) => id !== ids[3]));
    });

    it('the gate is judged at each caller\'s own instant: a grace that ends between two callers sharing one read', async () => {
        const { fake, ids } = seed();
        Object.assign(fake.tables.organizations[2], { over_cap_grace_until: iso(T0 + 5_000) });
        const before = await listModuleOrgs('intel', T0);
        const after = await listModuleOrgs('intel', T0 + 10_000);
        expect(reads(fake, 'organizations')).toBe(1);
        expect(before).toContain(ids[2]);
        expect(after).not.toContain(ids[2]);
    });

    it('the Government lines of the orgs it leaves out are paused once per Government listing, not once per job', async () => {
        const { fake } = seed();
        await atTheMark();
        expect(fake.calls.filter((c) => c.table === 'government_clock' && c.op === 'update')).toHaveLength(1);
    });
});

describe('an operator\'s press reads for itself (patch day: listModuleOrgs(..., { fresh: true }))', () => {
    it('never takes the sweeps\' shared answer, and leaves it for them', async () => {
        const { fake, ids } = seed();
        await listModuleOrgs('intel', T0);
        fake.tables.organizations[0].suspended_at = iso(T0);
        expect(await listModuleOrgs('intel', T0, { fresh: true })).not.toContain(ids[0]);
        expect({ organizations: reads(fake, 'organizations'), pricing_tiers: reads(fake, 'pricing_tiers') }).toEqual({ organizations: 2, pricing_tiers: 2 });
        // The sweeps' answer is still the one shared (inside its 15 s).
        expect(await listModuleOrgs('intel', T0)).toContain(ids[0]);
        expect(reads(fake, 'organizations')).toBe(2);
    });
});

describe('bounded by age, never by the minute', () => {
    it(`a caller ${ORG_SNAPSHOT_SHARE_MS / 1000} s after the read was sent shares it; one a moment later reads afresh and sees what changed`, async () => {
        expect(ORG_SNAPSHOT_SHARE_MS).toBe(15_000);
        const { fake, ids } = seed();
        expect(await listModuleOrgs('intel', T0)).toContain(ids[0]);
        fake.tables.organizations[0].suspended_at = iso(T0 + 1_000);
        vi.setSystemTime(new Date(T0 + ORG_SNAPSHOT_SHARE_MS));
        // Shared: the suspension written meanwhile is not seen yet.
        expect(await listModuleOrgs('intel', T0 + ORG_SNAPSHOT_SHARE_MS)).toContain(ids[0]);
        expect(reads(fake, 'organizations')).toBe(1);
        vi.setSystemTime(new Date(T0 + ORG_SNAPSHOT_SHARE_MS + 1));
        expect(await listModuleOrgs('intel', T0 + ORG_SNAPSHOT_SHARE_MS + 1)).not.toContain(ids[0]);
        expect(reads(fake, 'organizations')).toBe(2);
        // The ladder is held longer.
        expect(reads(fake, 'pricing_tiers')).toBe(1);
    });

    it('a clock that went back never shares an answer that claims to be younger than it is', async () => {
        const { fake } = seed();
        await listModuleOrgs('intel', T0);
        vi.setSystemTime(new Date(T0 - 1_000));
        await listModuleOrgs('intel', T0 - 1_000);
        expect(reads(fake, 'organizations')).toBe(2);
    });
});

describe('the price ladder is held up to 10 minutes, dropped by any tier edit', () => {
    it('one ladder read for every listing inside TTL.PRICING_TIERS; the next caller past it reads again', async () => {
        expect(TTL.PRICING_TIERS).toBe(10 * 60_000);
        const { fake, ids } = seed();
        await listModuleOrgs('intel', T0);
        // A cap that changes in the table is not seen while the ladder is held: org 1 (5 members) on a tier capped at 4.
        fake.tables.pricing_tiers[0].max_members = 4;
        vi.setSystemTime(new Date(T0 + TTL.PRICING_TIERS));
        expect(await listModuleOrgs('intel', T0 + TTL.PRICING_TIERS)).toContain(ids[0]);
        expect({ organizations: reads(fake, 'organizations'), pricing_tiers: reads(fake, 'pricing_tiers') }).toEqual({ organizations: 2, pricing_tiers: 1 });
        vi.setSystemTime(new Date(T0 + TTL.PRICING_TIERS + 1));
        expect(await listModuleOrgs('intel', T0 + TTL.PRICING_TIERS + 1)).not.toContain(ids[0]);
        expect(reads(fake, 'pricing_tiers')).toBe(2);
    });

    it('a tier edit (invalidatePricingTiers, the portal\'s one writer) is judged by the next caller', async () => {
        const { fake, ids } = seed();
        expect(await listModuleOrgs('intel', T0)).toContain(ids[0]);
        fake.tables.pricing_tiers[0].max_members = 4;
        invalidatePricingTiers();
        _resetSharedReads();
        expect(await listModuleOrgs('intel', T0)).not.toContain(ids[0]);
        expect(reads(fake, 'pricing_tiers')).toBe(2);
    });

    it('a ladder read begun before the edit puts nothing back', async () => {
        const { fake, ids } = seed();
        const before = listModuleOrgs('intel', T0);
        // The edit lands while the first read is out.
        fake.tables.pricing_tiers[0].max_members = 4;
        invalidatePricingTiers();
        await before;
        _resetSharedReads();
        expect(await listModuleOrgs('intel', T0)).not.toContain(ids[0]);
    });

    it('an operator\'s press reads the ladder for itself, and a failed ladder read is never held (fail closed, never empty)', async () => {
        const { fake } = seed();
        await listModuleOrgs('intel', T0);
        await listModuleOrgs('intel', T0, { fresh: true });
        expect(reads(fake, 'pricing_tiers')).toBe(2);
        invalidatePricingTiers();
        _resetSharedReads();
        // The third read of the ladder fails (failOn counts the table's reads from the start).
        fake.failOn('pricing_tiers', 3);
        await expect(listModuleOrgs('intel', T0)).rejects.toBeInstanceOf(GovernmentGateUnreadable);
        expect((await listModuleOrgs('intel', T0)).length).toBeGreaterThan(0);
        expect(reads(fake, 'pricing_tiers')).toBe(4);
    });
});

describe('a failed read is never shared', () => {
    it('every caller waiting on a failed org read fails closed; the next caller reads afresh and is answered', async () => {
        const { fake, ids } = seed();
        fake.failOn('organizations', 1);
        const outcomes = await Promise.allSettled([listModuleOrgs('intel', T0), listModuleOrgs('academy', T0), listGovernmentClockOrgs(T0)]);
        for (const o of outcomes) {
            expect(o.status).toBe('rejected');
            expect((o as PromiseRejectedResult).reason).toBeInstanceOf(GovernmentGateUnreadable);
        }
        expect(reads(fake, 'organizations')).toBe(1);
        // Nothing was advanced on it: no Government line paused.
        expect(fake.calls.filter((c) => c.table === 'government_clock')).toHaveLength(0);
        // Within the 15 s: still read afresh (the failure was not kept), and answered.
        expect(await listModuleOrgs('intel', T0)).toContain(ids[0]);
        expect(reads(fake, 'organizations')).toBe(2);
    });

    it('a failed read of the caps fails every caller waiting on it closed; the orgs\' read stays shared, the caps are read again', async () => {
        const { fake } = seed();
        fake.failOn('pricing_tiers', 1);
        const outcomes = await Promise.allSettled([listModuleOrgs('intel', T0), listModuleOrgs('fleet', T0)]);
        expect(outcomes.map((o) => o.status)).toEqual(['rejected', 'rejected']);
        expect((outcomes[0] as PromiseRejectedResult).reason).toBeInstanceOf(GovernmentGateUnreadable);
        expect((await listModuleOrgs('intel', T0)).length).toBeGreaterThan(0);
        expect({ organizations: reads(fake, 'organizations'), pricing_tiers: reads(fake, 'pricing_tiers') }).toEqual({ organizations: 1, pricing_tiers: 2 });
    });

    it('a ladder it cannot read whole (rows fewer than its count) is no ladder: the callers fail closed', async () => {
        const { fake } = seed();
        fake.maxRows = 1;
        fake.tables.organizations = fake.tables.organizations.slice(0, 1);
        await expect(listModuleOrgs('intel', T0)).rejects.toBeInstanceOf(GovernmentGateUnreadable);
    });
});

describe('the fleet cover\'s listing is the gate\'s own', () => {
    it('a server max-rows under the page reads every org on to an empty page, never stopping at a short page', async () => {
        const { fake, ids } = seed();
        fake.maxRows = 3;
        fake.tables.pricing_tiers = fake.tables.pricing_tiers.filter((t) => t.tier_name === 'free');
        for (const o of fake.tables.organizations) Object.assign(o, { suspended_at: null, pricing_tier: 'free', member_count: 5 });
        expect(await listModuleOrgs('fleet', T0)).toEqual(ids);
        expect(reads(fake, 'organizations')).toBe(5); // 3 + 3 + 3 + 1, then the empty page
    });
});
