import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import React from 'react';
import { createTrailingCooldown, HERD_SPREAD_MS, herdSpreadMs } from '../lib/realtimeCooldown';
import { _resetRealtimeHealth } from '../lib/realtimeHealth';

// =============================================================================
// Realtime: forged broadcasts must not amplify
// =============================================================================
// Which is why it outranked its own severity rating.
//
// Both halves of the channel address were public: GET /api/query?target=config
// returned the anon key with no auth check, and the org UUID rides the
// unauthenticated boot payload. The channels were created without { config. So an
// unauthenticated stranger could join AND PUBLISH.
//
// The damage was not the forged payload — hosted's id-only + confirming-read
// discipline already contains that. It was the AMPLIFICATION: settings_update and
// features_update each awaited a 'main' fetch and then rebuilt BOTH channels; the
// rebuild's SUBSCRIBED handler saw wasDisconnected and fired four MORE subset
// fetches on separate dedupe keys. ~120 /api/query calls per minute per connected
// member, charged to each victim's own 100/min IP budget — plus a realtime
// BLACKOUT during every teardown, since genuine broadcasts in that window are lost.
//
// TWO FIXES, both here:
//   1. Remove the rebuild. The four optional-module handler blocks are attached
//      unconditionally and read their flag ref at EVENT time, so a module toggle
//      still takes effect without one. Nothing else depended on it —
//      registerTableHandler, the other documented reason, has zero callers.
//   2. A trailing-edge cooldown at the single choke point every handler routes
//      through, coalescing rather than dropping.
//
// This does NOT close the forgery vector — that needs private channels, which is
// a separate decision pending a Supabase key-mode answer. It removes the DoS.

describe('trailing cooldown: bounds the rate without losing an event', () => {
    const mk = () => {
        const timers: Array<{ fn: () => void; ms: number }> = [];
        const cd = createTrailingCooldown(
            10_000,
            (fn, ms) => { timers.push({ fn, ms }); return (timers.length - 1) as any; },
            () => {},
        );
        return { cd, timers, runAll: () => { const t = [...timers]; timers.length = 0; t.forEach(x => x.fn()); } };
    };

    it('admits the first call immediately', () => {
        const { cd } = mk();
        expect(cd.admit('main', 1000, () => {})).toBe(true);
    });

    it('suppresses a second call inside the window', () => {
        const { cd } = mk();
        cd.admit('main', 1000, () => {});
        expect(cd.admit('main', 1500, () => {})).toBe(false);
    });

    it('COALESCES rather than drops — the suppressed call is re-issued once', () => {
        // The property that makes this a rate limit and not a correctness bug.
        const { cd, timers, runAll } = mk();
        let ran = 0;
        cd.admit('main', 1000, () => { ran++; });
        cd.admit('main', 1200, () => { ran++; });
        cd.admit('main', 1400, () => { ran++; });
        expect(ran).toBe(0);          // none of the suppressed ones ran yet
        expect(timers).toHaveLength(1); // three suppressed calls, ONE trailing timer
        runAll();
        expect(ran).toBe(1);          // exactly one trailing invocation
    });

    it('the trailing call carries the MOST RECENT arguments, not the first', () => {
        // A burst of edits must settle on the latest state, not the stalest.
        const { cd, runAll } = mk();
        const seen: string[] = [];
        cd.admit('ops', 0, () => seen.push('first'));
        cd.admit('ops', 100, () => seen.push('second'));
        cd.admit('ops', 200, () => seen.push('third'));
        runAll();
        expect(seen).toEqual(['third']);
    });

    it('a sustained flood cannot exceed one call per window', () => {
        // The bound the whole thing exists for. 1000 forged events across 10s of
        // simulated time must not produce 1000 fetches.
        const { cd, runAll } = mk();
        let ran = 0;
        const run = () => { ran++; };
        expect(cd.admit('main', 0, run)).toBe(true);
        ran++; // the admitted call runs at the call site
        for (let t = 1; t < 1000; t++) cd.admit('main', t * 10, run);
        runAll();
        expect(ran).toBe(2); // one admitted + one trailing, from 1000 events
    });

    it('the TRAILING call itself opens a new window — a flood cannot ratchet through', () => {
        // Without stamping the trailing invocation, the window is measured from the
        // original admit forever: the flood then gets a free call every time it
        // re-arms, and the "one per window" bound quietly becomes "two".
        const { cd, runAll } = mk();
        let ran = 0;
        const run = () => { ran++; };
        cd.admit('k', 0, run);        // admitted
        cd.admit('k', 100, run);      // suppressed -> trailing armed for t=10_000
        runAll();                     // trailing fires, ran = 1
        expect(ran).toBe(1);
        // A call arriving just after the trailing must still be inside a window.
        expect(cd.admit('k', 10_100, run)).toBe(false);
    });

    it('keys are independent — one hot subset does not starve another', () => {
        const { cd } = mk();
        cd.admit('main', 1000, () => {});
        expect(cd.admit('main', 1100, () => {})).toBe(false);
        expect(cd.admit('operations', 1100, () => {})).toBe(true);
    });

    it('admits again once the window has passed', () => {
        const { cd } = mk();
        cd.admit('main', 1000, () => {});
        expect(cd.admit('main', 11_001, () => {})).toBe(true);
    });

    it('dispose cancels pending work', () => {
        const { cd } = mk();
        cd.admit('main', 1000, () => {});
        cd.admit('main', 1100, () => {});
        expect(cd.pending()).toEqual(['main']);
        cd.dispose();
        expect(cd.pending()).toEqual([]);
    });
});


// ---------------------------------------------------------------------------
// The rebuild must stay gone — asserted by RUNNING the provider
// ---------------------------------------------------------------------------
// This half of the file used to be a source scan: it brace-matched handler bodies
// out of DataCoreContext.tsx and grepped them for `notifyDbConnected`, for
// `if (staffChannel) {`, for `cooldownRef.current.admit`. Group A is the reason it
// is not one any more — the same style of assertion passed over a
// `broadcastReferenceUpdate` call that sat after `return`, and over a cooldown
// that the production call site did not use.
//
// The provider is now rendered against a fake realtime client, the handlers are
// fired, and what happens is observed: how many channels get built, which
// fetches are issued, and which are suppressed.

// DataCore's handlers ride one live stream (lib/liveClient.ts); the suite reads them through the live client's seam
// (tests/helpers/fakeLiveClient.ts). The old base/staff names both read that one stream.
type FakeChannel = import('./helpers/fakeLiveClient').FakeLiveStream;

const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));

vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), rt));

vi.mock('../services/apiService', () => ({
    default: {
        rpc: async () => ({ data: null }),
        getStateSubset: async () => ({}),
        getInitialState: async () => ({}),
    },
}));

const { DataCoreProvider, useDataCore, usePeopleOpsOpen, STAFF_JOIN_PERMS, notificationTargetsUser } = await import('../contexts/DataCoreContext');

const ORG = 'org-1';

/** Every channel built so far, in creation order. */
const built = () => rt.channels as FakeChannel[];
const baseChannel = () => built().filter(c => c.name === 'live').at(-1)!;
const staffChannel = () => built().filter(c => c.name === 'live').at(-1)!;

let core: ReturnType<typeof useDataCore>;
let fetched: Array<{ subset: string; force?: boolean; part?: string }>;

// Captured in an effect, not during render: assigning to an outer binding
// while rendering is a side effect (react-hooks/globals), and the value is only
// needed after the tree has mounted anyway.
const Probe: React.FC = () => {
    const value = useDataCore();
    React.useEffect(() => { core = value; }, [value]);
    return null;
};

/**
 * Render the provider, register a recording fetcher and the given flags, and
 * build the channels.
 */
async function boot(flags: Partial<Record<'warehouseEnabled' | 'governmentsEnabled' | 'financesEnabled' | 'quartermasterEnabled', boolean>> = {}) {
    render(<DataCoreProvider><Probe /></DataCoreProvider>);
    await act(async () => {
        core.registerFetchDataSubset(async (subset: string, options?: { force?: boolean; part?: string }) => {
            fetched.push({ subset, force: options?.force, ...(options?.part ? { part: options.part } : {}) });
        });
        core.registerViewPermissions([...STAFF_JOIN_PERMS], true, 1);
        core.registerFeatureFlags({
            warehouseEnabled: false, governmentsEnabled: false,
            financesEnabled: false, quartermasterEnabled: false, ...flags,
        });
        await core.notifyDbConnected(ORG);
    });
}

/** An id-less herd read waits out its spread (0 to HERD_SPREAD_MS) before it reaches the cooldown. */
async function outlastSpread() {
    await act(async () => { await vi.advanceTimersByTimeAsync(HERD_SPREAD_MS); });
}

/** Fire a broadcast handler as the realtime client would. */
async function fire(channel: FakeChannel, event: string, payload: Record<string, unknown> = {}) {
    const handler = channel.handlers.get(event);
    expect(handler, `no handler registered for ${event}`).toBeTypeOf('function');
    await act(async () => { await handler!({ payload }); });
}

beforeEach(() => {
    rt.channels = [];
    fetched = [];
    // The health beacon is once-per-load per channel+status, and that cap is module
    // state shared across this file — so without a reset the first test to fire a
    // given status silently consumes the slot for every test after it, and their
    // assertions pass or fail on suite ORDER rather than on behaviour.
    _resetRealtimeHealth();
    vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => { vi.useRealTimers(); cleanup(); });

describe('a forged broadcast cannot rebuild the channels', () => {
    it('opens exactly one stream on connect', async () => {
        await boot();
        expect(built().map(c => c.name)).toEqual(['live']);
        expect(built().every(c => c.starts === 1)).toBe(true);
    });

    for (const event of ['settings_update', 'features_update']) {
        it(`${event} refetches WITHOUT tearing the channels down`, async () => {
            // The amplification: each rebuild's SUBSCRIBED handler saw
            // wasDisconnected and fired four MORE subset fetches on separate dedupe
            // keys — ~120 /api/query calls per minute per connected member, charged
            // to each victim's own IP budget, plus a realtime blackout during every
            // teardown.
            await boot();
            const before = built().length;

            await fire(baseChannel(), event);
            await outlastSpread();

            expect(built().length).toBe(before);
            expect(built().some(c => c.stopped || c.starts !== 1)).toBe(false);
            // `main`'s config part (no roster, no lists).
            expect(fetched).toEqual([{ subset: 'main', force: undefined, part: 'config' }]);
        });
    }

    it('a forged burst is COALESCED, not multiplied', async () => {
        // Ten forged events inside the cooldown window cost one immediate fetch
        // plus one trailing re-issue — not ten, and not zero (a plain drop would
        // lose the last legitimate event of a burst).
        await boot();
        for (let i = 0; i < 10; i++) await fire(baseChannel(), 'settings_update');
        // The burst folds into ONE herd wait, which then reads once.
        expect(fetched).toHaveLength(0);
        await outlastSpread();
        expect(fetched).toHaveLength(1);
        for (let i = 0; i < 10; i++) await fire(baseChannel(), 'settings_update');
        await outlastSpread();
        expect(fetched).toHaveLength(1);

        await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
        expect(fetched).toHaveLength(2);
        expect(fetched.every(f => f.subset === 'main')).toBe(true);
    });

    it('the trailing re-issue settles — it does not re-arm itself forever', () => {
        // The regression this file was rewritten to find. The trailing callback
        // used to re-enter callFetcher, which consulted the cooldown again — and
        // the timer had just stamped lastRunAt as part of firing, so the re-issue
        // was suppressed and scheduled ANOTHER timer. The burst's last event was
        // never fetched (the exact drop the coalescing design exists to prevent)
        // and the timer re-armed every ten seconds for the life of the tab.
        //
        // Two windows of quiet must produce exactly one trailing fetch and then
        // nothing. The cooldown's own unit tests above pass either way: they
        // exercise the closure, and the closure was never the broken half.
        return (async () => {
            await boot();
            for (let i = 0; i < 5; i++) await fire(baseChannel(), 'settings_update');
            await outlastSpread();
            for (let i = 0; i < 5; i++) await fire(baseChannel(), 'settings_update');
            await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
            const afterFirstWindow = fetched.length;
            await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
            expect(fetched.length).toBe(afterFirstWindow);
            expect(afterFirstWindow).toBe(2);
        })();
    });

    it('the cooldown is per SUBSET, so one event does not mute another', async () => {
        // duty_update dispatches exactly the 'duty' board (Foundation 03) — the
        // permission-gated subset every member may read, never the roster.
        await boot();
        await fire(baseChannel(), 'settings_update');
        await outlastSpread();
        await fire(baseChannel(), 'duty_update');
        expect(fetched.map(f => f.subset)).toEqual(['main', 'duty']);
    });
});

describe('optional-module handlers are attached unconditionally and gated at EVENT time', () => {
    const OPTIONAL: Array<[string, string, string]> = [
        ['warehouse:catalog_update', 'warehouseEnabled', 'warehouse_catalog'],
        ['warehouse:stock_update', 'warehouseEnabled', 'warehouse_stock'],
        ['warehouse:request_update', 'warehouseEnabled', 'warehouse_requests'],
        ['government_update', 'governmentsEnabled', 'government'],
        ['finances:account_update', 'financesEnabled', 'finances'],
        ['finances:ledger_update', 'financesEnabled', 'finances'],
        ['qm:catalog_update', 'quartermasterEnabled', 'quartermaster'],
        ['qm:location_update', 'quartermasterEnabled', 'quartermaster'],
        ['qm:inventory_update', 'quartermasterEnabled', 'quartermaster'],
        ['qm:issuance_update', 'quartermasterEnabled', 'quartermaster'],
    ];

    it.each(OPTIONAL.map(([event]) => event))(
        '%s is REGISTERED even with every module off — build-time gating is what forced the rebuild',
        async (event) => {
            await boot();
            expect(staffChannel().handlers.has(event)).toBe(true);
        },
    );

    it.each(OPTIONAL)('%s does nothing while its module is off', async (event) => {
        await boot();
        await fire(staffChannel(), event, { id: 1 });
        expect(fetched).toEqual([]);
    });

    it.each(OPTIONAL)('%s refetches once its module is on', async (event, flag) => {
        await boot({ [flag]: true });
        await fire(staffChannel(), event, {});
        expect(fetched.length).toBeGreaterThan(0);
    });

    it('a module toggled ON mid-session takes effect with NO rebuild', async () => {
        // This is the property the rebuild used to provide, and the whole reason
        // removing it was safe. If it regresses, the amplification comes back with it.
        await boot();
        await fire(staffChannel(), 'government_update', {});
        expect(fetched).toEqual([]);

        const before = built().length;
        await act(async () => {
            core.registerFeatureFlags({
                warehouseEnabled: false, governmentsEnabled: true,
                financesEnabled: false, quartermasterEnabled: false,
            });
        });

        await fire(staffChannel(), 'government_update', {});
        expect(fetched.map(f => f.subset)).toEqual(['government']);
        expect(built().length).toBe(before);
    });
});

// ---------------------------------------------------------------------------
// A failing channel must be VISIBLE in production
// ---------------------------------------------------------------------------
// lib/realtimeHealth.ts has its own unit tests. This is the WIRING: that the two
// CHANNEL_ERROR branches in DataCoreContext actually call it, with the right
// channel kind and the org id. The unit tests pass whether or not the provider is
// wired to them at all — which is exactly the gap that let the group-A cooldown
// regression ship green.
describe('realtime failures are reported from the provider', () => {
    it('reports the org stream with its kind and org', async () => {
        await boot();
        const posts: unknown[] = [];
        vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
            if (url === '/api/realtime-health') posts.push(JSON.parse(init.body as string));
            return Promise.resolve({ ok: true } as Response);
        });

        await act(async () => { baseChannel().opts.onHealth?.('STREAM_ERROR'); });

        expect(posts).toEqual([{ channel: 'org', status: 'STREAM_ERROR', organizationId: ORG }]);
        vi.unstubAllGlobals();
    });

    it('reports a stall and a fall to degraded mode as separate signals', async () => {
        // A tab in degraded mode still renders, so nothing else in the app notices.
        await boot();
        const posts: unknown[] = [];
        vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
            if (url === '/api/realtime-health') posts.push(JSON.parse(init.body as string));
            return Promise.resolve({ ok: true } as Response);
        });

        await act(async () => { staffChannel().opts.onHealth?.('STREAM_STALLED'); staffChannel().opts.onHealth?.('DEGRADED'); });

        expect(posts).toEqual([
            { channel: 'org', status: 'STREAM_STALLED', organizationId: ORG },
            { channel: 'org', status: 'DEGRADED', organizationId: ORG },
        ]);
        vi.unstubAllGlobals();
    });

    it('a healthy open reports nothing', async () => {
        const posts: unknown[] = [];
        vi.stubGlobal('fetch', (url: string) => {
            if (url === '/api/realtime-health') posts.push(url);
            return Promise.resolve({ ok: true } as Response);
        });
        await boot();
        expect(posts).toEqual([]);
        vi.unstubAllGlobals();
    });
});

// =============================================================================
// The id-ful path is bounded too
// =============================================================================
// gatedPatch dispatched STRAIGHT to the registered entity patcher and never touched
// the trailing cooldown, so a forged loop with rotating ids produced roughly one
// server read per message per connected member. These drive the real provider, so
// they fail if the gate exists but nothing calls it — the tautology trap.
describe('the id-ful patch path is rate bounded', () => {
    /** Boot with a recording entity patcher as well as the fetcher. */
    async function bootWithPatcher(flags: Parameters<typeof boot>[0] = {}) {
        const patches: Array<{ subset: string; id: string | number }> = [];
        await boot(flags);
        await act(async () => {
            core.registerEntityPatcher(async (subset: string, id: string | number) => {
                patches.push({ subset, id });
            });
        });
        return patches;
    }

    it('a forged flood with ROTATING ids is capped at the per-bundle BURST', async () => {
        // The exact defeat of the old 250ms same-id dedupe: vary the id and every
        // message opened a fresh window. Asserted as an EXACT count, not "few" — the
        // global budget alone would also produce a small number, so a loose bound
        // cannot tell the two tiers apart and would survive removing this one.
        const patches = await bootWithPatcher();
        for (let i = 0; i < 60; i++) {
            await fire(baseChannel(), 'request_update', { requestId: `req-${i}` });
        }
        expect(patches.length, '60 forged messages must collapse to the burst allowance').toBe(4);
    });

    it('a flood spread ACROSS bundles is capped by the GLOBAL budget', async () => {
        // Per-bundle keys alone would let a flood rotating across domains open one
        // window per domain. This is the backstop that stops that.
        const patches = await bootWithPatcher({
            warehouseEnabled: true, financesEnabled: true, quartermasterEnabled: true,
        });
        const domains: Array<[() => FakeChannel, string, Record<string, unknown>]> = [
            [baseChannel, 'request_update', { requestId: 'r' }],
            [staffChannel, 'operation_update', { operationId: 'o' }],
            // warrant_update is retired and the intel events relay (they patch nothing), so the two id-ful domains
            // that stood here are two other bundles' patchers.
            [staffChannel, 'warehouse:stock_update', { stockId: 's' }],
            [staffChannel, 'finances:account_update', { accountId: 'a' }],
            [staffChannel, 'hr_update', { jobId: 'a' }],
            [staffChannel, 'fleet_update', { userShipId: 'u' }],
        ];
        for (let round = 0; round < 5; round++) {
            for (const [ch, event, base] of domains) {
                await fire(ch(), event, { ...base, ...Object.fromEntries(
                    Object.entries(base).map(([k, v]) => [k, `${v}-${round}`])) });
            }
        }
        expect(patches.length, '30 messages across 6 domains must not exceed the global budget').toBeLessThanOrEqual(8);
        expect(patches.length, 'and the budget must still admit real work').toBeGreaterThan(0);
    });

    it('the suppressed patches COALESCE into a bundle refetch, so nothing is lost', async () => {
        const patches = await bootWithPatcher();
        fetched = [];
        for (let i = 0; i < 30; i++) {
            await fire(baseChannel(), 'request_update', { requestId: `req-${i}` });
        }
        await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
        // 'requests', not 'service_requests'. Those are two names for ONE subset;
        // fetchDataSubset dispatches both to the same branch and writes the same
        // slice. The coalesced refetch therefore lands under the canonical name.
        // Assert BOTH are counted, so this stays honest if the alias is ever removed.
        const bundles = fetched.filter(f => f.subset === 'requests' || f.subset === 'service_requests');
        expect(bundles.length, 'exactly one coalesced refetch of the parent bundle').toBe(1);
        expect(patches.length + bundles.length, 'total work stays bounded').toBeLessThan(10);
    });

    it('an ordinary burst of real edits still patches immediately', async () => {
        // The bound must not make the app feel broken: a handful of genuine edits
        // inside one window are still applied as targeted patches.
        const patches = await bootWithPatcher();
        for (let i = 0; i < 3; i++) {
            await fire(baseChannel(), 'request_update', { requestId: `req-${i}` });
        }
        expect(patches).toHaveLength(3);
    });

    it('the coalesced refetch never forces — force would skip the lazy gate', async () => {
        await bootWithPatcher();
        fetched = [];
        for (let i = 0; i < 40; i++) {
            await fire(baseChannel(), 'request_update', { requestId: `req-${i}` });
        }
        await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
        expect(fetched.every(f => !f.force), 'no realtime-driven refetch may pass force').toBe(true);
    });

    it('a hot domain does not starve a quiet one', async () => {
        const patches = await bootWithPatcher();
        for (let i = 0; i < 5; i++) await fire(baseChannel(), 'request_update', { requestId: `req-${i}` });
        patches.length = 0;
        await fire(staffChannel(), 'operation_update', { operationId: 'op-1' });
        expect(patches.map(p => p.subset)).toContain('operations');
    });

    it('the no-patcher fallback refetches the parent BUNDLE, not the detail subset', async () => {
        // A detail subset has no branch in fetchDataSubset — it falls through to
        // getInitialState(), i.e. a full boot-bundle download. Uses an hr_* subset
        // because 'service_requests' IS already a bundle and cannot tell the two apart.
        await boot();
        fetched = [];
        await fire(staffChannel(), 'hr_update', { jobId: 'job-1' });
        expect(fetched.map(f => f.subset)).toContain('hr');
        expect(fetched.map(f => f.subset)).not.toContain('hr_jobs');
    });

    it('An interview is never patched by id (a stale or forged { interviewId } is the gated bundle refetch)', async () => {
        const patches = await bootWithPatcher();
        fetched = [];
        await fire(staffChannel(), 'hr_update', { interviewId: 'int-1' });
        expect(patches).toEqual([]);
        expect(fetched.map(f => f.subset)).toContain('hr');
        expect(fetched.map(f => f.subset)).not.toContain('hr_interviews');
    });

    it('An application is never patched by id (a stale or forged { applicationId } is the gated bundle refetch)', async () => {
        const patches = await bootWithPatcher();
        fetched = [];
        await fire(staffChannel(), 'hr_update', { applicationId: 'app-1' });
        expect(patches).toEqual([]);
        expect(fetched.map(f => f.subset)).toContain('hr');
    });
});

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// supabase-js drives a channel to CLOSED when WE ask it to leave, and invokes the
// subscribe callback with that status — so every intentional teardown took the
// failure branch and fired a production console.warn plus a health beacon.
// `cleanup()` runs on the idle-tab disconnect, on every channel rebuild and on every
// permission-flip rebuild, none of which is a fault. And because the beacon is
// once-per-load per channel+status, a routine rebuild CONSUMED the base:CLOSED slot
// that a genuine fault would need — the feature polluted the exact signal it exists
// to provide.
describe('the health beacon fires on faults, not on teardowns', () => {
    /** Record the beacons posted while `body` runs. */
    async function beaconsDuring(body: () => Promise<void>): Promise<unknown[]> {
        const posts: unknown[] = [];
        vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
            if (url === '/api/realtime-health') posts.push(JSON.parse(init.body as string));
            return Promise.resolve({ ok: true } as Response);
        });
        await body();
        vi.unstubAllGlobals();
        return posts;
    }

    it('a second notifyDbConnected (the old rebuild path) reports nothing and builds nothing', async () => {
        // The live client tells the beacon only of a failure (an open refused or thrown, a stall, degraded mode); a stop
        // or a restart is none (tests/liveClient.test.ts).
        await boot();
        const posts = await beaconsDuring(async () => {
            await act(async () => { await core.notifyDbConnected(ORG); });
        });
        expect(posts, 'a restart must not consume the once-per-load beacon slot').toEqual([]);
        expect(built()).toHaveLength(1);
    });

    it('a failure after a restart IS still reported', async () => {
        await boot();
        const posts = await beaconsDuring(async () => {
            await act(async () => { await core.notifyDbConnected(ORG); });
            await act(async () => { baseChannel().opts.onHealth?.('STREAM_ERROR'); });
        });
        expect(posts).toEqual([{ channel: 'org', status: 'STREAM_ERROR', organizationId: ORG }]);
    });
});

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// The consumer then answers with an unconditional read. The org channels are public
// topics anyone with the anon key and the org UUID can publish to, so a forged loop was
// 1:N amplification into a read across every connected member.
describe('forged relay floods are coalesced', () => {
    function recordRelays(names: string[]) {
        const seen: Array<{ name: string; detail: unknown }> = [];
        const handlers = names.map(name => {
            const h = (e: Event) => seen.push({ name, detail: (e as CustomEvent).detail });
            window.addEventListener(name, h);
            return () => window.removeEventListener(name, h);
        });
        return { seen, stop: () => handlers.forEach(off => off()) };
    }

    // The one shape an eam_update relays — a uuid and a positive revision (DataCoreContext
    // eamUpdateSignalOf). A forger can send it too, so the budget still bounds it.
    const EAM_SIGNAL = { eamId: '0f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f', rev: 1 };

    it('a forged eam_update flood — well formed, so it passes the shape check — emits a bounded number of window events', async () => {
        await boot();
        const { seen, stop } = recordRelays(['app:realtime:eam-update']);
        for (let i = 0; i < 40; i++) await fire(baseChannel(), 'eam_update', EAM_SIGNAL);
        // Exactly the burst allowance — not "some number less than 40", which would be
        // satisfied by a cooldown that admitted 39.
        expect(seen.length, 'the burst allowance is the whole bound').toBe(3);

        await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
        expect(seen.length, 'and the trailing re-issue lands exactly once').toBe(4);
        stop();
    });

    it('system_broadcast_update is bounded on its OWN key', async () => {
        // Separate keys, so a flood of one cannot silence the other.
        await boot();
        const { seen, stop } = recordRelays(['app:realtime:eam-update', 'app:realtime:system-broadcast']);
        for (let i = 0; i < 20; i++) await fire(baseChannel(), 'eam_update', EAM_SIGNAL);
        for (let i = 0; i < 20; i++) await fire(baseChannel(), 'system_broadcast_update', {});
        expect(seen.filter(s => s.name === 'app:realtime:eam-update').length).toBe(3);
        expect(seen.filter(s => s.name === 'app:realtime:system-broadcast').length).toBe(3);
        stop();
    });

    it('a genuine alert still arrives immediately — ids only, rebuilt from the two fields', async () => {
        // The bound must not make the app feel broken — an EAM is the one signal a
        // member is most entitled to see promptly. Nothing else on the public channel
        // rides through: the detail is rebuilt from `eamId` and `rev` (the id lower-cased).
        await boot();
        const { seen, stop } = recordRelays(['app:realtime:eam-update']);
        await fire(baseChannel(), 'eam_update', { eamId: EAM_SIGNAL.eamId.toUpperCase(), rev: 2, body: 'Break off and RTB.', timestamp: 'now' });
        expect(seen).toEqual([{ name: 'app:realtime:eam-update', detail: { eamId: EAM_SIGNAL.eamId, rev: 2 } }]);
        stop();
    });

    it('an id-less or malformed eam_update is not relayed at all, and costs no budget', async () => {
        // A stale server's `{ timestamp }`, a forgery with no id: nothing to re-read for, so
        // nothing is relayed — and the genuine signal after them still lands at once.
        await boot();
        const { seen, stop } = recordRelays(['app:realtime:eam-update']);
        const malformed = [{}, { timestamp: 'now' }, { eamId: 'not-a-uuid', rev: 1 }, { eamId: EAM_SIGNAL.eamId }, { eamId: EAM_SIGNAL.eamId, rev: 0 }, { eamId: EAM_SIGNAL.eamId, rev: '1' }, { eamId: EAM_SIGNAL.eamId, rev: 1.5 }];
        for (const bad of malformed) {
            for (let i = 0; i < 5; i++) await fire(baseChannel(), 'eam_update', bad);
        }
        expect(seen).toEqual([]);
        await fire(baseChannel(), 'eam_update', EAM_SIGNAL);
        expect(seen).toEqual([{ name: 'app:realtime:eam-update', detail: EAM_SIGNAL }]);
        stop();
    });

    // The four SIBLINGS. The cooldown's own comment states the rule that defines its
    // class — a relay that does nothing but window.dispatchEvent, whose consumer
    // answers with an unconditional RPC — and the first pass applied it to three of
    // the seven relays in the file that satisfy it. These four did too, and were left
    // on a bare dispatch:
    //
    //   * notification_update — BASE channel, so every member joins; the consumer's
    //     only filter WAS `targetUserId === me`, which the forger chooses. An
    //     addressed flood is bounded, an unaddressed one costs nothing.
    //   * operation_update's detail limb — its PATCH half was bounded in the same
    //     change; this limb fires `operation:get_details`, the heaviest read in the
    //     app, and was not.
    //   * operation_alert — no consumer-side filter whatsoever.
    //   * qm:inventory_update / qm:issuance_update — two events into one armoury re-pull, so one key for
    //     both.
    it.each([
        ['operation_update', 'app:realtime:operation-detail-refresh', staffChannel],
        ['qm:inventory_update', 'app:realtime:qm-armory-refresh', staffChannel],
        // The Fleet pages re-read their own subsets on this relay.
        ['fleet_update', 'app:realtime:fleet-update', staffChannel],
        // The open Government page re-reads its own slice on this relay.
        ['government_update', 'app:realtime:government-update', staffChannel],
    ] as const)('a forged %s flood is coalesced too', async (event, relay, channel) => {
        await boot({ quartermasterEnabled: true, governmentsEnabled: true });
        const { seen, stop } = recordRelays([relay]);
        for (let i = 0; i < 40; i++) await fire(channel(), event, {});
        expect(seen.length, `${event} relays the burst allowance and no more`).toBe(3);
        await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
        expect(seen.length, 'and exactly one trailing re-issue').toBe(4);
        stop();
    });

    // operation_alert coalesces nothing: each alert is its own message, so the last of a burst does not stand for the rest.
    // It keeps the same rate (three a window) and a queue that cannot grow.
    it('an operation_alert flood of rotating ids is three a window, and 20 waiting at most', async () => {
        await boot();
        const { seen, stop } = recordRelays(['app:realtime:operation-alert']);
        for (let i = 0; i < 60; i++) await fire(staffChannel(), 'operation_alert', { alertId: `a${i}`, message: 'forged' });
        expect(seen.length, 'the burst allowance and no more').toBe(3);
        await act(async () => { await vi.advanceTimersByTimeAsync(10_500); });
        expect(seen.length, 'three more the next window').toBe(6);
        await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
        expect(seen.length, 'the three at once and the 20 kept').toBe(23);
        expect(seen.at(-1)!.detail, 'the newest is always among them, by its id alone').toEqual({ alertId: 'a59' });
        stop();
    });

    it('an operation_alert that names no alert is not relayed, and spends nothing', async () => {
        await boot();
        const { seen, stop } = recordRelays(['app:realtime:operation-alert']);
        for (const bad of [{}, { alertId: 7 }, { alertId: '' }, { alertId: 'x'.repeat(65) }]) {
            for (let i = 0; i < 5; i++) await fire(staffChannel(), 'operation_alert', bad);
        }
        expect(seen).toEqual([]);
        await fire(staffChannel(), 'operation_alert', { alertId: 'a1' });
        expect(seen.map(s => s.detail)).toEqual([{ alertId: 'a1' }]);
        stop();
    });

    it('the two QM events share ONE armoury key, because they share one answer', async () => {
        // Separate keys here would let an attacker double the ceiling by rotating
        // between the events that produce the identical re-pull.
        await boot({ quartermasterEnabled: true });
        const { seen, stop } = recordRelays(['app:realtime:qm-armory-refresh']);
        for (let i = 0; i < 15; i++) {
            await fire(staffChannel(), 'qm:inventory_update', {});
            await fire(staffChannel(), 'qm:issuance_update', {});
        }
        expect(seen.length).toBe(3);
        stop();
    });

    it('each cooled relay is bounded on its OWN key, so one flood cannot silence another', async () => {
        await boot({ quartermasterEnabled: true });
        const { seen, stop } = recordRelays([
            'app:realtime:notification-update',
            'app:realtime:operation-alert',
            'app:realtime:qm-armory-refresh',
        ]);
        for (let i = 0; i < 20; i++) await fire(baseChannel(), 'notification_update', { targetUserIds: [1] });
        expect(seen.filter(x => x.name === 'app:realtime:operation-alert').length, 'still fully available').toBe(0);
        await fire(staffChannel(), 'operation_alert', { alertId: 'a1' });
        await fire(staffChannel(), 'qm:inventory_update', {});
        expect(seen.filter(x => x.name === 'app:realtime:operation-alert').length).toBe(1);
        expect(seen.filter(x => x.name === 'app:realtime:qm-armory-refresh').length).toBe(1);
        stop();
    });

    // -----------------------------------------------------------------------
    // The spine's one emit per notify() is `{ targetUserIds; number[] }`, chunked at
    // 200, and the SELF-FILTER now sits in the handler ABOVE the cooldown, the way
    // user_update's does. Two consequences, both pinned: the relay budget is spent
    // only on events this tab acts on (so a member in chunk 5 of a 900-recipient
    // fan-out is never dropped because chunks 1–4, which were not about them, ate
    // the burst), and a flood addressed to someone else — or to nobody — costs the
    // victim nothing at all.
    // -----------------------------------------------------------------------
    describe('notification_update is filtered to the signed-in user BEFORE the relay budget', () => {
        it('a flood addressed to me is bounded: the burst allowance, then one trailing re-issue', async () => {
            await boot();   // registers self as user 1
            const { seen, stop } = recordRelays(['app:realtime:notification-update']);
            for (let i = 0; i < 40; i++) await fire(baseChannel(), 'notification_update', { targetUserIds: [1] });
            expect(seen.length, 'the burst allowance is the whole bound').toBe(3);
            await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
            expect(seen.length, 'and the trailing re-issue lands exactly once').toBe(4);
            stop();
        });

        it('a flood addressed to someone else is not relayed at all', async () => {
            await boot();
            const { seen, stop } = recordRelays(['app:realtime:notification-update']);
            for (let i = 0; i < 40; i++) await fire(baseChannel(), 'notification_update', { targetUserIds: [2] });
            await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
            expect(seen).toEqual([]);
            stop();
        });

        it('an id-less or malformed payload is not relayed either — no emitter has ever sent one', async () => {
            // The old consumer dropped these too; the difference is that they no
            // longer cost the budget on the way to being dropped.
            await boot();
            const { seen, stop } = recordRelays(['app:realtime:notification-update']);
            await fire(baseChannel(), 'notification_update', {});
            await fire(baseChannel(), 'notification_update', { targetUserIds: 'not-an-array' });
            await fire(baseChannel(), 'notification_update', { targetUserIds: ['1'] });
            await fire(baseChannel(), 'notification_update', { targetUserId: '1' });
            expect(seen).toEqual([]);
            stop();
        });

        it("someone else's flood does not consume MY budget", async () => {
            // The reason the filter moved up. Before, 40 forged events for user 2
            // burned the 3-burst allowance on this tab and the genuine event for user
            // 1 that followed was coalesced into a trailing timer 10 s away.
            await boot();
            const { seen, stop } = recordRelays(['app:realtime:notification-update']);
            for (let i = 0; i < 40; i++) await fire(baseChannel(), 'notification_update', { targetUserIds: [2] });
            await fire(baseChannel(), 'notification_update', { targetUserIds: [1] });
            expect(seen.length, 'the genuine event lands immediately').toBe(1);
            stop();
        });

        it('a chunk that includes me among others relays, with its detail intact', async () => {
            // A 900-recipient fan-out arrives as five chunks; this tab must act on
            // the one that names it and the detail must pass through verbatim (the
            // consumer re-checks it).
            await boot();
            const { seen, stop } = recordRelays(['app:realtime:notification-update']);
            await fire(baseChannel(), 'notification_update', { targetUserIds: [7, 1, 9] });
            expect(seen).toEqual([{ name: 'app:realtime:notification-update', detail: { targetUserIds: [7, 1, 9] } }]);
            stop();
        });

        it('the legacy scalar `{ targetUserId }` still relays during a deploy', async () => {
            await boot();
            const { seen, stop } = recordRelays(['app:realtime:notification-update']);
            await fire(baseChannel(), 'notification_update', { notificationId: 'n-1', targetUserId: 1 });
            expect(seen).toEqual([{ name: 'app:realtime:notification-update', detail: { notificationId: 'n-1', targetUserId: 1 } }]);
            await fire(baseChannel(), 'notification_update', { targetUserId: 2 });
            expect(seen.length, 'and the scalar for someone else is dropped').toBe(1);
            stop();
        });

        it('the predicate the handler and the consumer share', () => {
            // Exported so PersistentNotificationsContext re-checks with the SAME rule
            // rather than a second, driftable copy.
            expect(notificationTargetsUser({ targetUserIds: [3, 1] }, 1)).toBe(true);
            expect(notificationTargetsUser({ targetUserIds: [3] }, 1)).toBe(false);
            expect(notificationTargetsUser({ targetUserId: 1 }, 1)).toBe(true);
            expect(notificationTargetsUser({ targetUserId: 2 }, 1)).toBe(false);
            expect(notificationTargetsUser({}, 1)).toBe(false);
            expect(notificationTargetsUser(undefined, 1)).toBe(false);
            expect(notificationTargetsUser('targetUserIds', 1)).toBe(false);
            // No registered self yet (the boot race) → nothing is for this tab; the
            // initial subset load covers what a dropped event would have said.
            expect(notificationTargetsUser({ targetUserIds: [1] }, null)).toBe(false);
        });
    });

    it('a user_update for SOMEONE ELSE is not relayed at all', async () => {
        // Emit-side filter. AuthContext only acts on this when it is about the
        // signed-in user, so relaying every roster edit to every tab was work nobody
        // needed — and it is what makes the coalescing lossless, because what survives
        // is only events this tab would have acted on.
        await boot();   // registers self as user 1
        const { seen, stop } = recordRelays(['app:realtime:user-update']);
        await fire(baseChannel(), 'user_update', { userId: 999 });
        expect(seen).toEqual([]);
        await fire(baseChannel(), 'user_update', { userId: 1 });
        expect(seen.length).toBe(1);
        stop();
    });
});

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// An EAM sent while the socket was down never reached this tab; the EamProvider re-reads its
// live list on `app:realtime:reconnected`. Once per reconnect, never on the first connect.
describe('the reconnect window event', () => {
    it('fires once per recovery and never on the first connect (the live client calls the recovery only after a drop)', async () => {
        let fired = 0;
        const onReconnect = () => { fired += 1; };
        window.addEventListener('app:realtime:reconnected', onReconnect);
        await boot();
        expect(fired, 'the first connect is not a reconnect').toBe(0);
        const ch = baseChannel();
        await act(async () => { ch.opts.onRecover(); });
        expect(fired).toBe(1);
        await act(async () => { ch.opts.onRecover(); });
        expect(fired, 'each recovery tells once').toBe(2);
        window.removeEventListener('app:realtime:reconnected', onReconnect);
    });
});

// ---------------------------------------------------------------------------
// Kind and id, rebuilt, cooled on ONE key
// ---------------------------------------------------------------------------
// `government_update` still refetches the bundle, and now also tells the open Government page what moved, so it re-reads
// only its own slice. The detail is rebuilt from `kind` and `id` alone (lib/governmentRealtime.ts), never the payload; every
// kind shares ONE cooldown key (a flood that rotates kinds buys no more relays than one that does not), and the coalesced
// trailing relay carries no kind and no id; a viewer who cannot read the module and a module that is off hear nothing.
describe('the government relay', () => {
    function listen() {
        const seen: unknown[] = [];
        const h = (e: Event) => seen.push((e as CustomEvent).detail);
        window.addEventListener('app:realtime:government-update', h);
        return { seen, stop: () => window.removeEventListener('app:realtime:government-update', h) };
    }

    it('carries the kind and id when the payload has them, and nothing else the payload carried', async () => {
        await boot({ governmentsEnabled: true });
        const { seen, stop } = listen();
        const payloads: Record<string, unknown>[] = [
            { kind: 'election', id: 12, title: 'leak', holder: { name: 'x' } },
            { kind: 'order', id: '0B6C2D4E-1F3A-4B5C-8D7E-9F0A1B2C3D4E' },
            { kind: 'treasury', id: 3 },
            { kind: 'bill', id: '../7' },
            {},
        ];
        // One window each (the burst would otherwise coalesce the later ones, which is the next test's subject).
        for (const p of payloads) {
            await fire(staffChannel(), 'government_update', p);
            await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
        }
        expect(seen).toEqual([
            { kind: 'election', id: 12 },
            { kind: 'order', id: '0b6c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e' },
            {},
            { kind: 'bill' },
            {},
        ]);
        expect(fetched.filter((f) => f.subset === 'government').length).toBeGreaterThan(0);
        stop();
    });

    it('a flood that rotates kinds buys no more relays than one kind would: one key, then ONE id-less trailing relay', async () => {
        await boot({ governmentsEnabled: true });
        const { seen, stop } = listen();
        const kinds = ['structure', 'election', 'bill', 'motion', 'order'];
        for (let i = 0; i < 30; i++) await fire(staffChannel(), 'government_update', { kind: kinds[i % kinds.length], id: i + 1 });
        // The burst allowance (3), not 3 per kind (15).
        expect(seen).toEqual([{ kind: 'structure', id: 1 }, { kind: 'election', id: 2 }, { kind: 'bill', id: 3 }]);
        await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
        // The suppressed 27 coalesce into one trailing relay that names nothing: the page re-reads what it shows, and no
        // forged id rides it.
        expect(seen).toHaveLength(4);
        expect(seen[3]).toEqual({});
        stop();
    });

    it('nothing reaches the page while the module is off, or for a viewer who cannot read it', async () => {
        await boot({ governmentsEnabled: false });
        const off = listen();
        await fire(staffChannel(), 'government_update', { kind: 'election', id: 1 });
        expect(off.seen).toEqual([]);
        off.stop();
        cleanup();
        rt.channels = [];
        render(<DataCoreProvider><Probe /></DataCoreProvider>);
        await act(async () => {
            core.registerFetchDataSubset(async () => {});
            core.registerViewPermissions(['operations:view'], false, 1);
            core.registerFeatureFlags({ warehouseEnabled: false, governmentsEnabled: true, financesEnabled: false, quartermasterEnabled: false });
            await core.notifyDbConnected(ORG);
        });
        const noPerm = listen();
        await fire(staffChannel(), 'government_update', { kind: 'election', id: 1 });
        expect(noPerm.seen).toEqual([]);
        noPerm.stop();
    });
});

// ---------------------------------------------------------------------------
// id-only, rebuilt, cooled on one key each, nothing without intel:view
// ---------------------------------------------------------------------------
// `intel_update { subjectId? }` and `bulletin_update { bulletinId?, kind? }` (lib/intelRealtime.ts). The detail a page hears
// is rebuilt from those fields alone (never a handle, an author, a title or a recipient list a payload carried); each event
// shares ONE cooldown key whatever the id, the coalesced trailing relay carries no id, and a viewer who cannot read
// Intelligence hears nothing and fetches nothing. `warrant_update` is retired: no handler.
describe('the intel relays', () => {
    const SUBJECT = '5AB1EC70-0000-4000-8000-000000000D01';
    const BULLETIN = 'b0000000-0000-4000-8000-000000000d02';
    function listen(name: string) {
        const seen: unknown[] = [];
        const h = (e: Event) => seen.push((e as CustomEvent).detail);
        window.addEventListener(name, h);
        return { seen, stop: () => window.removeEventListener(name, h) };
    }

    it('intel_update carries the subject id (lower-cased) and nothing else; a malformed id carries nothing', async () => {
        await boot();
        const { seen, stop } = listen('app:realtime:intel-update');
        for (const p of [{ subjectId: SUBJECT, handle: 'Kestrel', word: 'hostile', targetUserIds: [1, 2] }, { subjectId: 'Kestrel' }, {}]) {
            await fire(staffChannel(), 'intel_update', p);
            await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
        }
        expect(seen).toEqual([{ subjectId: SUBJECT.toLowerCase() }, {}, {}]);
        // No live-bulletins read on a record's signal (the `intel` slice is the live bulletins alone, and every bulletin
        // writer sends bulletin_update itself); the open screens re-read off the relay.
        expect(fetched).toEqual([]);
        // A bulletin's own signal still re-reads them.
        await fire(staffChannel(), 'bulletin_update', { bulletinId: BULLETIN, kind: 'raised' });
        expect(fetched.map((f) => f.subset)).toEqual(['intel']);
        stop();
    });

    it('bulletin_update carries the bulletin id and what happened (a v15 `type` read as its word), never the author or text', async () => {
        await boot();
        const { seen, stop } = listen('app:realtime:bulletin-update');
        for (const p of [
            { type: 'new_bulletin', authorId: 5, bulletinId: BULLETIN, title: 'Pirates at Yela', body: 'leak' },
            { kind: 'renewed', bulletinId: BULLETIN },
            { type: 'bulletin_deleted', bulletinId: BULLETIN, deleted: true },
            { kind: 'exploded', bulletinId: 'nope' },
        ]) {
            await fire(staffChannel(), 'bulletin_update', p);
            await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
        }
        expect(seen).toEqual([
            { bulletinId: BULLETIN, kind: 'raised' },
            { bulletinId: BULLETIN, kind: 'renewed' },
            { bulletinId: BULLETIN, kind: 'ended' },
            {},
        ]);
        stop();
    });

    it('a flood that rotates subjects buys no more relays than one subject: one key, then ONE id-less trailing relay', async () => {
        await boot();
        const { seen, stop } = listen('app:realtime:intel-update');
        for (let i = 0; i < 30; i++) await fire(staffChannel(), 'intel_update', { subjectId: `5ab1ec70-0000-4000-8000-${String(i).padStart(12, '0')}` });
        expect(seen).toHaveLength(3);
        await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
        expect(seen).toHaveLength(4);
        expect(seen[3]).toEqual({});
        stop();
    });

    it('a viewer who cannot read Intelligence hears nothing and fetches nothing', async () => {
        render(<DataCoreProvider><Probe /></DataCoreProvider>);
        await act(async () => {
            core.registerFetchDataSubset(async (subset: string, options?: { force?: boolean }) => { fetched.push({ subset, force: options?.force }); });
            core.registerViewPermissions(['operations:view'], false, 1);
            core.registerFeatureFlags({ warehouseEnabled: false, governmentsEnabled: false, financesEnabled: false, quartermasterEnabled: false });
            await core.notifyDbConnected(ORG);
        });
        const intel = listen('app:realtime:intel-update');
        const bulletins = listen('app:realtime:bulletin-update');
        await fire(staffChannel(), 'intel_update', { subjectId: SUBJECT });
        await fire(staffChannel(), 'bulletin_update', { bulletinId: BULLETIN, kind: 'raised' });
        expect(intel.seen).toEqual([]);
        expect(bulletins.seen).toEqual([]);
        expect(fetched).toEqual([]);
        intel.stop();
        bulletins.stop();
    });

    // The privileged-viewer flag is set from the derived Admin tier (admin:access, a seeded Dispatcher default), which
    // reads no Intelligence. The intel relays ask the permission set alone, never that shortcut.
    it('a privileged viewer (admin:access) without intel:view hears nothing and fetches nothing', async () => {
        render(<DataCoreProvider><Probe /></DataCoreProvider>);
        await act(async () => {
            core.registerFetchDataSubset(async (subset: string, options?: { force?: boolean }) => { fetched.push({ subset, force: options?.force }); });
            core.registerViewPermissions(['operations:view', 'admin:access'], true, 1);
            core.registerFeatureFlags({ warehouseEnabled: false, governmentsEnabled: false, financesEnabled: false, quartermasterEnabled: false });
            await core.notifyDbConnected(ORG);
        });
        const intel = listen('app:realtime:intel-update');
        const bulletins = listen('app:realtime:bulletin-update');
        fetched = [];
        await fire(staffChannel(), 'intel_update', { subjectId: SUBJECT });
        await fire(staffChannel(), 'bulletin_update', { bulletinId: BULLETIN, kind: 'raised' });
        expect({ intel: intel.seen, bulletins: bulletins.seen, fetched: fetched.map((f) => f.subset) }).toEqual({ intel: [], bulletins: [], fetched: [] });
        intel.stop();
        bulletins.stop();
    });

    // Verify round: the staff channel's reconnect resync asks the same rule. 'intel' is re-read for an
    // intel:view holder alone: never for the privileged viewer (admin:access) without it, never on the retired warrant:view.
    it('the staff reconnect re-reads Intelligence only for intel:view, never on the privileged shortcut or warrant:view', async () => {
        const reconnect = async (perms: string[], privileged: boolean): Promise<string[]> => {
            cleanup();
            rt.channels = [];
            render(<DataCoreProvider><Probe /></DataCoreProvider>);
            await act(async () => {
                core.registerFetchDataSubset(async (subset: string, options?: { force?: boolean }) => { fetched.push({ subset, force: options?.force }); });
                core.registerViewPermissions(perms, privileged, 1);
                core.registerFeatureFlags({ warehouseEnabled: false, governmentsEnabled: false, financesEnabled: false, quartermasterEnabled: false });
                await core.notifyDbConnected(ORG);
            });
            fetched = [];
            await act(async () => { staffChannel().opts.onRecover(); });
            return fetched.map((f) => f.subset);
        };
        const admin = await reconnect(['operations:view', 'admin:access'], true);
        expect(admin, 'the reconnect resync ran').toContain('operations');
        expect(admin).not.toContain('intel');
        expect(admin).not.toContain('warrants');
        const cautionsOnly = await reconnect(['operations:view', 'warrant:view'], false);
        expect(cautionsOnly).toContain('operations');
        expect(cautionsOnly).not.toContain('warrants');
        expect(cautionsOnly).not.toContain('intel');
        const reader = await reconnect(['operations:view', 'intel:view'], false);
        expect(reader).toEqual(expect.arrayContaining(['operations', 'intel']));
        expect(reader).not.toContain('warrants');
    });

    it('warrant_update is retired: no handler on either channel, and the staff join no longer asks for warrant:view', async () => {
        await boot();
        expect(staffChannel().handlers.has('warrant_update')).toBe(false);
        expect(baseChannel().handlers.has('warrant_update')).toBe(false);
        expect(STAFF_JOIN_PERMS).not.toContain('warrant:view');
        expect(STAFF_JOIN_PERMS).not.toContain('intel:view:clearance');
        expect(STAFF_JOIN_PERMS).toContain('intel:view');
    });
});

// ---------------------------------------------------------------------------
// Kind and id, rebuilt, cooled on ONE key, only for its readers
// ---------------------------------------------------------------------------
// `hr_update { kind, id? }` keeps its v15 HR refetch and also tells the open People Ops pages what moved
// (lib/peopleOpsRealtime.ts). The detail is rebuilt from `kind` and `id` alone, every kind shares ONE cooldown key, the
// coalesced trailing relay names nothing, and a viewer who reads neither the casework (hr:recruiter) nor ban appeals
// (admin:user:ban) hears nothing, whatever their privileged flag.
describe('the people ops relay', () => {
    function listen() {
        const seen: unknown[] = [];
        const h = (e: Event) => seen.push((e as CustomEvent).detail);
        window.addEventListener('app:realtime:people-ops-update', h);
        return { seen, stop: () => window.removeEventListener('app:realtime:people-ops-update', h) };
    }
    async function bootAs(perms: string[], privileged = false) {
        render(<DataCoreProvider><Probe /></DataCoreProvider>);
        await act(async () => {
            core.registerFetchDataSubset(async (subset: string, options?: { force?: boolean }) => { fetched.push({ subset, force: options?.force }); });
            core.registerViewPermissions(perms, privileged, 1);
            core.registerFeatureFlags({ warehouseEnabled: false, governmentsEnabled: false, financesEnabled: false, quartermasterEnabled: false });
            await core.notifyDbConnected(ORG);
        });
    }

    it('carries the kind and id when the payload has them, and nothing else the payload carried', async () => {
        await bootAs(['hr:view', 'hr:recruiter']);
        const { seen, stop } = listen();
        const payloads: Record<string, unknown>[] = [
            { kind: 'case', id: '0B6C2D4E-1F3A-4B5C-8D7E-9F0A1B2C3D4E', subject: 'leak', allegation: 'x' },
            { kind: 'case' },
            { kind: 'vacancy', id: 12 },
            { kind: 'treasury', id: 3 },
            { kind: 'interview', id: '../7' },
            { applicationId: 'a1' },
        ];
        for (const p of payloads) {
            await fire(staffChannel(), 'hr_update', p);
            await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
        }
        expect(seen).toEqual([
            { kind: 'case', id: '0b6c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e' },
            { kind: 'case' },
            { kind: 'vacancy', id: 12 },
            {},
            { kind: 'interview' },
            {},
        ]);
        // The v15 HR refetch still runs beside it.
        expect(fetched.some((f) => f.subset === 'hr')).toBe(true);
        stop();
    });

    it('a flood that rotates kinds buys no more relays than one kind would: one key, then ONE id-less trailing relay', async () => {
        await bootAs(['hr:view', 'hr:manager']);
        const { seen, stop } = listen();
        const kinds = ['case', 'vacancy', 'interview', 'pipeline', 'onboarding'];
        for (let i = 0; i < 30; i++) await fire(staffChannel(), 'hr_update', { kind: kinds[i % kinds.length], id: i + 1 });
        expect(seen).toEqual([{ kind: 'case', id: 1 }, { kind: 'vacancy', id: 2 }, { kind: 'interview', id: 3 }]);
        await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
        expect(seen).toHaveLength(4);
        expect(seen[3]).toEqual({});
        stop();
    });

    it('a ban-appeal reader hears it; a viewer who reads neither hears nothing, privileged or not', async () => {
        await bootAs(['operations:view', 'admin:user:ban']);
        const reader = listen();
        await fire(staffChannel(), 'hr_update', { kind: 'case' });
        expect(reader.seen).toEqual([{ kind: 'case' }]);
        reader.stop();
        cleanup();
        rt.channels = [];
        await bootAs([...STAFF_JOIN_PERMS], true);
        const none = listen();
        await fire(staffChannel(), 'hr_update', { kind: 'case', id: 5 });
        expect(none.seen).toEqual([]);
        none.stop();
    });
});

// A case, interview, onboarding or pipeline `hr_update` moves the casework and a member's own applications, interviews and
// transfers. A member's tab (no hr:recruiter, no admin:user:ban) re-reads `hr` on one only while a People Ops page is open
// (usePeopleOpsOpen); People Ops reads `hr` when it opens, and the boot and a reopen's recovery are the backstop. Caseworkers,
// the bare purge signal and the id-ful patches read as before. Measured: a member's tab with no People Ops open reads hr 0
// times on the four kinds, was 4 (one each). Mutation-proved: the watch ignored (the member reads), the caseworker test
// dropped (a recruiter reads nothing).
describe('A member re-reads hr on casework kinds only with People Ops open', () => {
    const KINDS = ['case', 'interview', 'onboarding', 'pipeline'];
    const PeopleOpsPage: React.FC = () => { usePeopleOpsOpen(); return null; };
    // The record page's transfer under review.
    const RecordPage: React.FC<{ held: boolean }> = ({ held }) => { usePeopleOpsOpen(held); return null; };
    async function bootAs(perms: string[], open: boolean | 'record' | 'record-unheld' = false) {
        const page = open === 'record' ? <RecordPage held /> : open === 'record-unheld' ? <RecordPage held={false} /> : open ? <PeopleOpsPage /> : null;
        const ui = render(<DataCoreProvider><Probe />{page}</DataCoreProvider>);
        await act(async () => {
            core.registerFetchDataSubset(async (subset: string) => { fetched.push({ subset }); });
            core.registerViewPermissions(perms, false, 1);
            await core.notifyDbConnected(ORG);
        });
        fetched = [];
        return ui;
    }
    async function hrReadsOn(payloads: Record<string, unknown>[]) {
        for (const p of payloads) {
            await fire(staffChannel(), 'hr_update', p);
            await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
        }
        return fetched.filter((f) => f.subset === 'hr').length;
    }

    it('a member with no People Ops page open: 0 hr reads on the four kinds, was 4', async () => {
        await bootAs(['hr:view']);
        expect(await hrReadsOn(KINDS.map((kind) => ({ kind })))).toBe(0);
        // The bare purge signal and an unnamed kind read as before.
        expect(await hrReadsOn([{}, { kind: 'vacancy' }])).toBe(2);
    });

    it('a member with People Ops open: one read each, as before; closing it stops them', async () => {
        const ui = await bootAs(['hr:view'], true);
        expect(await hrReadsOn(KINDS.map((kind) => ({ kind })))).toBe(4);
        fetched = [];
        ui.rerender(<DataCoreProvider><Probe /></DataCoreProvider>);
        expect(await hrReadsOn([{ kind: 'case' }])).toBe(0);
    });

    it('a member on their record page: one read each while it draws the transfer under review, none while it cannot', async () => {
        const ui = await bootAs(['hr:view'], 'record');
        expect(await hrReadsOn(KINDS.map((kind) => ({ kind })))).toBe(4);
        ui.unmount();
        await bootAs(['hr:view'], 'record-unheld');
        expect(await hrReadsOn(KINDS.map((kind) => ({ kind })))).toBe(0);
    });

    it.each([['a recruiter', 'hr:recruiter'], ['a manager', 'hr:manager'], ['a ban-appeal reader', 'admin:user:ban']])('%s reads on every kind, People Ops open or not', async (_who, perm) => {
        await bootAs(['hr:view', perm]);
        expect(await hrReadsOn(KINDS.map((kind) => ({ kind })))).toBe(4);
    });
});

// =============================================================================
// 16.0.6: the finances signals read what moved and nothing more. An id-ful ledger or account signal patches its row alone
// (the overview was read again after each: the Treasury's recent entries are the patched ledger's newest, its figures the
// position read FinancesView re-reads once a burst settles); a ready-to-settle signal reads the ready list alone, never the
// whole bundle (~600 KB for a treasurer before).
describe('the finances signals read only what moved', () => {
    async function bootFinances() {
        const patches: Array<{ subset: string; id: string | number }> = [];
        await boot({ financesEnabled: true });
        await act(async () => {
            core.registerEntityPatcher(async (subset: string, id: string | number) => {
                patches.push({ subset, id });
            });
        });
        fetched = [];
        return patches;
    }

    it('a write\'s two signals (its entry, its account) patch two rows and read nothing else', async () => {
        const patches = await bootFinances();
        await fire(staffChannel(), 'finances:ledger_update', { entryId: 'e-1' });
        await fire(staffChannel(), 'finances:account_update', { accountId: 3 });
        await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
        expect(patches).toEqual([{ subset: 'treasury_ledger', id: 'e-1' }, { subset: 'treasury_accounts', id: 3 }]);
        // Before: two `finances_overview` reads besides (one per signal, the 2 s dedupe aside).
        expect(fetched).toEqual([]);
    });

    it('an id-less ledger or account signal still reads the bundle', async () => {
        await bootFinances();
        await fire(staffChannel(), 'finances:ledger_update', {});
        expect(fetched.map((f) => f.subset)).toEqual(['finances']);
    });

    it('finances:ready_update reads the ready list alone (finances_ready), never the bundle', async () => {
        await bootFinances();
        await fire(staffChannel(), 'finances:ready_update', {});
        expect(fetched.map((f) => f.subset)).toEqual(['finances_ready']);
    });
});

// =============================================================================
// An id-less `main` re-read waits a random 0 to 2 s, one wait per key
// =============================================================================
// One settings save at 200 tabs used to be 200 whole `main`s (roster included) inside one second (realtime-herd, mainHerd).
// Each tab now waits its own spread before the read (herdSpreadMs), and a settings or module-switch signal reads `main`'s
// config part alone. A member's own save, a forced read, a resync and an id-ful read stay immediate; nothing is dropped.
describe('perf the org-wide herd', () => {
    afterEach(() => { vi.restoreAllMocks(); });

    it('a herd read waits its own spread: nothing before it, exactly one read at it', async () => {
        vi.spyOn(Math, 'random').mockReturnValue(0.75);
        await boot();
        await fire(baseChannel(), 'settings_update');
        await act(async () => { await vi.advanceTimersByTimeAsync(1_499); });
        expect(fetched).toEqual([]);
        await act(async () => { await vi.advanceTimersByTimeAsync(1); });
        expect(fetched).toEqual([{ subset: 'main', force: undefined, part: 'config' }]);
        await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
        expect(fetched).toHaveLength(1);
    });

    it('measured: 200 tabs hearing one signal read over 2 s, never all in one second', () => {
        // Before: every tab read at once (0 ms). After: each its own herdSpreadMs. A fixed sequence stands for 200 tabs' Math.random.
        let seed = 7;
        const lcg = () => { seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31; return seed / 2 ** 31; };
        const waits = Array.from({ length: 200 }, () => herdSpreadMs(lcg));
        const before = Array.from({ length: 200 }, () => 0);
        const busiestSecond = (ms: number[]) => Math.max(...[0, 500, 1000].map((from) => ms.filter((t) => t >= from && t < from + 1000).length));
        expect(busiestSecond(before)).toBe(200);
        expect(Math.max(...waits)).toBeLessThan(HERD_SPREAD_MS);
        expect(Math.min(...waits)).toBeGreaterThanOrEqual(0);
        expect(busiestSecond(waits)).toBeLessThanOrEqual(130);
        // And the bound holds at both ends of Math.random.
        expect(herdSpreadMs(() => 0)).toBe(0);
        expect(herdSpreadMs(() => 1)).toBeLessThan(HERD_SPREAD_MS);
    });

    for (const [event, payload] of [['reference_update', {}], ['user_update', { bulk: true }], ['user_update', {}]] as const) {
        it(`${event} ${JSON.stringify(payload)} reads the WHOLE main after the spread (a roster embed or a list moved)`, async () => {
            await boot();
            await fire(baseChannel(), event, payload);
            const atOnce = fetched.filter((f) => f.subset === 'main');
            expect(atOnce).toEqual([]);
            await outlastSpread();
            expect(fetched.filter((f) => f.subset === 'main')).toEqual([{ subset: 'main', force: undefined }]);
        });
    }

    it('a roster signal heard while a config wait is out makes that one wait read the whole', async () => {
        await boot();
        await fire(baseChannel(), 'settings_update');
        await fire(baseChannel(), 'user_update', { bulk: true });
        await fire(baseChannel(), 'features_update');
        await outlastSpread();
        expect(fetched).toEqual([{ subset: 'main', force: undefined }]);
    });

    it('in the cooldown window the whole wins: a config part folded in after a roster signal never stands for it', async () => {
        await boot();
        await fire(baseChannel(), 'settings_update');
        await outlastSpread();
        expect(fetched).toEqual([{ subset: 'main', force: undefined, part: 'config' }]);
        // Inside the window: a roster signal, then a settings signal last. The trailing call is the last one's, made whole.
        await fire(baseChannel(), 'user_update', { bulk: true });
        await outlastSpread();
        await fire(baseChannel(), 'settings_update');
        await outlastSpread();
        expect(fetched).toHaveLength(1);
        await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
        expect(fetched).toEqual([{ subset: 'main', force: undefined, part: 'config' }, { subset: 'main', force: undefined }]);
    });

    it('a resync is immediate and answers the wait: one read, not two', async () => {
        await boot();
        await fire(baseChannel(), 'settings_update');
        await act(async () => { baseChannel().opts.onRecover(); });
        expect(fetched.filter((f) => f.subset === 'main')).toEqual([{ subset: 'main', force: undefined }]);
        await outlastSpread();
        await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
        expect(fetched.filter((f) => f.subset === 'main')).toHaveLength(1);
    });

    it('an unforced read outside the herd stays immediate (realtimeRefetch), and a config read never answers a whole wait', async () => {
        await boot();
        await fire(baseChannel(), 'user_update', { bulk: true });
        await act(async () => { core.realtimeRefetch('main'); });
        // realtimeRefetch reads the whole now and answers the whole wait.
        expect(fetched).toEqual([{ subset: 'main', force: undefined }]);
        await outlastSpread();
        await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
        expect(fetched).toHaveLength(1);
    });

    it('an id-ful user_update stays immediate (the by-id patch), with no herd wait', async () => {
        const patches: Array<{ subset: string; id: string | number }> = [];
        await boot();
        await act(async () => { core.registerEntityPatcher(async (subset: string, id: string | number) => { patches.push({ subset, id }); }); });
        await fire(baseChannel(), 'user_update', { userId: 9 });
        expect(patches).toEqual([{ subset: 'users', id: 9 }]);
        await outlastSpread();
        expect(fetched).toEqual([]);
    });

    it('a tab torn down while a read waits reads nothing after', async () => {
        await boot();
        await fire(baseChannel(), 'settings_update');
        cleanup();
        await outlastSpread();
        expect(fetched).toEqual([]);
    });
});
