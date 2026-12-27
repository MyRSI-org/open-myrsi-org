// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
// These steps are 16.0's for ever; the build's release line moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));
import { overCapClockV16Step, overCapClockCensus } from '../lib/db/uplift/steps/overCapClockV16';
import { guardDb } from '../lib/db/uplift/context';
import { runUplift } from '../lib/db/uplift/runner';
import { UpliftStepError } from '../lib/db/uplift/types';
import type { UpliftOrg } from '../lib/db/uplift/types';
import { evaluateOrgLock } from '../lib/db/organizations';
import { makeRowStore, orgRow } from './fixtures/upliftRowStore';
import type { Row } from './fixtures/upliftRowStore';

// =============================================================================
// Once, at release, the clock of every org under its cap is cleared; an org over its cap keeps its clock, a running clock is
// left, and an org that cannot be judged is left. Mutation-proved: the over-cap check removed (the over-cap org's clock
// cleared); the expiry check removed (the running clock cleared); the compare-and-set dropped (a clock re-opened between the
// read and the write is wiped).
// =============================================================================

const UNDER = '00000000-0000-4000-8000-0000000000d1';
const OVER = '00000000-0000-4000-8000-0000000000d2';
const RUNNING = '00000000-0000-4000-8000-0000000000d3';
const UNCAPPED = '00000000-0000-4000-8000-0000000000d4';
const UNCOUNTED = '00000000-0000-4000-8000-0000000000d5';

const EXPIRED = '2026-10-01T00:00:00+00:00';
const AHEAD = new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString();

const org = (id: string): UpliftOrg => ({ id, slug: id.slice(-2), name: 'Org', suspended: false });
const orgWith = (id: string, clock: string | null, memberCount: number | null, tier: string | null): Row =>
    ({ ...orgRow(id, `o${id.slice(-2)}`), over_cap_grace_until: clock, member_count: memberCount, pricing_tier: tier });

function world() {
    return makeRowStore({
        organizations: [
            orgWith(UNDER, EXPIRED, 15, 'free'),        // raised out of a lock: 15 of 20, the clock left behind
            orgWith(OVER, EXPIRED, 25, 'free'),
            orgWith(RUNNING, AHEAD, 10, null),          // a window still open (no plan: free)
            orgWith(UNCAPPED, EXPIRED, 4000, 'enterprise'),
            orgWith(UNCOUNTED, EXPIRED, null, 'free'),
        ],
        pricing_tiers: [
            { tier_name: 'free', max_members: 20, is_active: true },
            { tier_name: 'enterprise', max_members: null, is_active: true },
        ],
    });
}
const clockOf = (store: ReturnType<typeof world>, id: string) => store.tables.organizations.find((o) => o.id === id)?.over_cap_grace_until;
const read = (store: ReturnType<typeof world>) => guardDb(store.client, 'read', 'test');
const write = (store: ReturnType<typeof world>) => guardDb(store.client, 'step', 'test');
const applyTo = async (store: ReturnType<typeof world>, id: string) =>
    overCapClockV16Step.apply!({ org: org(id), db: read(store), write: write(store) }, await overCapClockV16Step.plan({ org: org(id), db: read(store) }));

describe('console.over_cap_clock', () => {
    it('plan says it would clear an under-cap org\'s expired clock and writes nothing (the dry run\'s count)', async () => {
        const store = world();
        const out = await overCapClockV16Step.plan({ org: org(UNDER), db: read(store) });
        expect(out.defaulted).toEqual([{ what: 'the expired over-cap clock of an org under its cap to clear', rule: 'D-48' }]);
        expect(out.notices).toEqual([]);
        expect(store.writes()).toEqual([]);
    });

    it('apply clears it, so a later plan lowered below the count opens a window instead of the lock; a re-run writes nothing', async () => {
        const store = world();
        // Before: lowered to a 10-seat plan, the expired clock locks at once.
        expect(evaluateOrgLock({ memberCount: 15, memberLimit: 10, graceUntil: clockOf(store, UNDER) as string }, Date.now()).locked).toBe(true);
        const out = await applyTo(store, UNDER);
        expect(clockOf(store, UNDER)).toBeNull();
        expect(out.defaulted).toEqual([{ what: 'the expired over-cap clock of an org under its cap cleared', rule: 'D-48' }]);
        const writes = store.writes().length;
        expect((await applyTo(store, UNDER)).defaulted).toEqual([]);
        expect(store.writes().length).toBe(writes);
    });

    it('an org over its cap keeps its expired clock, and a running clock is left', async () => {
        const store = world();
        await applyTo(store, OVER);
        await applyTo(store, RUNNING);
        expect(clockOf(store, OVER)).toBe(EXPIRED);
        expect(clockOf(store, RUNNING)).toBe(AHEAD);
        expect(store.writes()).toEqual([]);
    });

    it('a plan with no cap is under it: the clock is cleared', async () => {
        const store = world();
        await applyTo(store, UNCAPPED);
        expect(clockOf(store, UNCAPPED)).toBeNull();
    });

    it('a count never backfilled, or a plan with no active row, cannot be judged: left and counted unmatched', async () => {
        const store = world();
        const uncounted = await applyTo(store, UNCOUNTED);
        expect(uncounted.unmatched.count).toBe(1);
        store.tables.organizations.find((o) => o.id === UNDER)!.pricing_tier = 'retired';
        const unpriced = await applyTo(store, UNDER);
        expect(unpriced.unmatched.count).toBe(1);
        expect(clockOf(store, UNCOUNTED)).toBe(EXPIRED);
        expect(clockOf(store, UNDER)).toBe(EXPIRED);
        expect(store.writes()).toEqual([]);
    });

    it('the write is a compare-and-set on the clock, the count and the plan as read', async () => {
        const store = world();
        await applyTo(store, UNDER);
        const [w] = store.writes();
        expect(w.table).toBe('organizations');
        expect(w.preds).toEqual(expect.arrayContaining([
            { op: 'eq', col: 'id', val: UNDER },
            { op: 'eq', col: 'over_cap_grace_until', val: EXPIRED },
            { op: 'eq', col: 'member_count', val: 15 },
            { op: 'eq', col: 'pricing_tier', val: 'free' },
        ]));
    });

    it('a read that fails reports the org and writes nothing', async () => {
        const store = world();
        store.fail = (c) => (c.table === 'pricing_tiers' ? { code: '57014', message: 'canceling statement' } : null);
        await expect(overCapClockCensus(read(store), UNDER, Date.now())).rejects.toBeInstanceOf(UpliftStepError);
        expect(store.writes()).toEqual([]);
    });

    it('the runner: a dry run clears nothing; apply clears only the under-cap orgs\' expired clocks', async () => {
        const dry = world();
        await runUplift({ mode: 'dry-run', client: dry.client, notify: vi.fn(), now: () => new Date(0), steps: [overCapClockV16Step] });
        expect(dry.tables.organizations.map((o) => o.over_cap_grace_until)).toEqual([EXPIRED, EXPIRED, AHEAD, EXPIRED, EXPIRED]);
        const wet = world();
        await runUplift({ mode: 'apply', client: wet.client, notify: vi.fn(), now: () => new Date(0), steps: [overCapClockV16Step] });
        expect(wet.tables.organizations.map((o) => [o.id, o.over_cap_grace_until])).toEqual([
            [UNDER, null], [OVER, EXPIRED], [RUNNING, AHEAD], [UNCAPPED, null], [UNCOUNTED, EXPIRED],
        ]);
    });
});
