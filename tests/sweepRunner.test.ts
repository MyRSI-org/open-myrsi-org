// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The Government clock's runner (lib/db/sweeps/government.ts), its org gate (orgGate.ts) and its
// watch row (watch.ts), driven against a row-store fake that models PostgREST's max-rows. The
// slices are STUBBED: this file proves the loop, not the transitions.
//
// What must hold.
//   - eligibility is read fresh, pages past 1,000 orgs to an EMPTY page, and any read error
//     advances NOTHING (no slice, no watch row, no log line);
//   - off / suspended / locked orgs are never ticked;
//   - one org's throw never stops the next, one slice's throw never stops the org's next slice;
//   - the soft deadline (start + (hold − 30) s) stops new orgs and new slices, and says so;
//   - the watch row: first sight, within the gap, after the gap, paused — and a pause that lands
//     between the tick's read and its write is never written over;
//   - government_terms reads the watch row, never writes it, and skips an org with none;
//   - one government_update per org that changed.
// =============================================================================

import type { Call, FakeDb, Row } from './fixtures/sweepFakeDb';

const h = vi.hoisted(() => {
    const logger: Record<string, unknown> = {};
    for (const k of ['debug', 'info', 'warn', 'error']) logger[k] = vi.fn();
    logger.child = () => logger;
    return { db: null as unknown as FakeDb, logger };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (h.db.client as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/log.js', () => ({ log: h.logger }));

import { makeFakeDb } from './fixtures/sweepFakeDb';
import { runGovernmentJob, rotateForTick, leastRecentlyTouchedFirst, type GovTickStep } from '../lib/db/sweeps/government';
import { listGovernmentClockOrgs, gateVerdict, GovernmentGateUnreadable } from '../lib/db/sweeps/orgGate';
import { planWatchTouch, touchGovernmentClock, pauseGovernmentClocks, type WatchRow } from '../lib/db/sweeps/watch';
import { CRON_JOBS } from '../lib/cronJobs';
import { _resetSharedReads } from '../lib/sharedRead';
import { GOV_CLOCK_GAP_SECONDS } from '../lib/governmentClock';
import type { GovTick, GovTickResult } from '../lib/sweeps';

const orgId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = Date.parse('2026-09-23T12:00:00.000Z');
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

interface OrgSpec {
    n: number;
    gov?: unknown;          // the stored governmentsConfig value (undefined = { enabled: true })
    noSetting?: boolean;
    suspended?: boolean;
    status?: string;
    members?: number | null;
    tier?: string | null;
    grace?: string | null;
}

function seed(specs: OrgSpec[], extra: Record<string, Row[]> = {}): FakeDb {
    const settings: Row[] = [];
    const organizations: Row[] = [];
    for (const s of specs) {
        const id = orgId(s.n);
        if (!s.noSetting) settings.push({ organization_id: id, key: 'governmentsConfig', value: s.gov === undefined ? { enabled: true } : s.gov });
        // Noise: another key per org, which the gate must not read as a switch.
        settings.push({ organization_id: id, key: 'brandingConfig', value: { enabled: true } });
        organizations.push({
            id,
            suspended_at: s.suspended ? iso(T0 - MIN) : null,
            subscription_status: s.status ?? 'active',
            member_count: s.members === undefined ? 5 : s.members,
            over_cap_grace_until: s.grace ?? null,
            pricing_tier: s.tier === undefined ? 'free' : s.tier,
        });
    }
    // A platform-level row with no org must never enter the listing.
    settings.push({ organization_id: null, key: 'governmentsConfig', value: { enabled: true } });
    return makeFakeDb({
        settings,
        organizations,
        pricing_tiers: [
            { tier_name: 'free', max_members: 20, is_active: true },
            { tier_name: 'pro', max_members: null, is_active: true },
            { tier_name: 'retired', max_members: 50, is_active: false },
        ],
        government_clock: [],
        sweep_actions: [],
        ...extra,
    });
}

/** A stub slice that records every tick it is handed. */
function recordingStep(subject: string, behave: (t: GovTick) => GovTickResult | Promise<GovTickResult> = () => ({ changed: false })) {
    const ticks: GovTick[] = [];
    const step: GovTickStep = { subject, run: async (t) => { ticks.push(t); return behave(t); } };
    return { step, ticks };
}

const lines = () => (h.db.tables.sweep_actions ?? []) as Array<Record<string, unknown>>;

beforeEach(() => {
    for (const k of ['debug', 'info', 'warn', 'error']) (h.logger[k] as ReturnType<typeof vi.fn>).mockClear();
});

describe('the org gate — who the Government clock may tick', () => {
    it('pages the switch listing past 1,000 orgs to an EMPTY page, whatever the server row cap', async () => {
        const specs: OrgSpec[] = [];
        for (let n = 1; n <= 1250; n++) specs.push({ n });
        for (let n = 2001; n <= 2300; n++) specs.push({ n, gov: { enabled: false } });
        for (const cap of [1000, 200]) {
            h.db = seed(specs);
            h.db.maxRows = cap;
            const ids = await listGovernmentClockOrgs(T0);
            expect(ids, `server cap ${cap}`).toHaveLength(1250);
            expect(ids).toEqual(specs.filter((s) => s.n <= 1250).map((s) => orgId(s.n)));
            const pages = h.db.reads('settings');
            // Keyset, not offset: every page after the first starts after the last id seen …
            expect(pages.slice(1).every((c) => c.preds.some((p) => p.op === 'gt' && p.col === 'organization_id'))).toBe(true);
            expect(pages.every((c) => c.range === null)).toBe(true);
            // … and the loop ended on a page that came back empty.
            expect(pages.length).toBe(Math.ceil(1250 / Math.min(500, cap)) + 1);
        }
    });

    it('ticks only an org whose switch is exactly true, not suspended and not locked over its cap', async () => {
        h.db = seed([
            { n: 1 },                                               // on
            { n: 2, gov: { enabled: false } },                      // off
            { n: 3, gov: { enabled: 'true' } },                     // a string is not true
            { n: 4, noSetting: true },                              // never switched on
            { n: 5, suspended: true },                              // suspended
            { n: 6, status: 'deleted' },                            // the vestigial status context.ts still refuses
            { n: 7, members: 25 },                                  // over the free cap (20), no grace: locked
            { n: 8, members: 25, grace: iso(T0 + 60 * MIN) },       // over cap, still in grace: ticked
            { n: 9, members: 25, grace: iso(T0 - 60 * MIN) },       // grace ran out: locked
            { n: 10, tier: 'retired' },                             // no active tier row: cannot judge the cap
            { n: 11, members: null },                               // no member count: cannot judge the cap
            { n: 12, tier: null, members: 3 },                      // no tier = free (getOrgEnforcement's rule)
            { n: 13, tier: 'pro', members: 5000 },                  // uncapped tier
        ]);
        await expect(listGovernmentClockOrgs(T0)).resolves.toEqual([orgId(1), orgId(8), orgId(12), orgId(13)]);
    });

    it('reads the switch fresh on every tick — a switch-off lands on the very next one (no 5-minute cache)', async () => {
        h.db = seed([{ n: 1 }, { n: 2 }]);
        await expect(listGovernmentClockOrgs(T0)).resolves.toEqual([orgId(1), orgId(2)]);
        const row = h.db.tables.settings.find((r) => r.organization_id === orgId(2) && r.key === 'governmentsConfig') as Row;
        row.value = { enabled: false };
        await expect(listGovernmentClockOrgs(T0)).resolves.toEqual([orgId(1)]);
    });

    it.each(['settings', 'organizations', 'pricing_tiers'])('a failed %s read throws — never "nobody is on", never a partial list', async (table) => {
        h.db = seed([{ n: 1 }, { n: 2 }]);
        h.db.fail = (c) => (c.table === table ? { code: 'PGRST000', message: 'connection refused' } : null);
        await expect(listGovernmentClockOrgs(T0)).rejects.toBeInstanceOf(GovernmentGateUnreadable);
    });

    it('gateVerdict: the lock rule is getOrgEnforcement\'s (evaluateOrgLock), judged at the tick\'s instant', () => {
        const tiers = new Map<string, number | null>([['free', 20]]);
        const org = { id: orgId(1), suspended_at: null, subscription_status: 'active', member_count: 21, over_cap_grace_until: iso(T0 + 1000), pricing_tier: 'free' };
        expect(gateVerdict(org, tiers, T0)).toEqual({ ok: true });
        expect(gateVerdict(org, tiers, T0 + 2000)).toEqual({ ok: false, why: 'locked' });
        expect(gateVerdict({ ...org, member_count: 20 }, tiers, T0 + 2000)).toEqual({ ok: true });
        expect(gateVerdict(undefined, tiers, T0)).toEqual({ ok: false, why: 'missing' });
    });
});

describe('the runner — eligibility fails closed', () => {
    it.each(['settings', 'organizations', 'pricing_tiers'])('a failed %s read advances NOTHING: no slice, no watch row, no log line', async (table) => {
        h.db = seed([{ n: 1 }, { n: 2 }]);
        h.db.fail = (c) => (c.table === table ? { code: 'PGRST000', message: 'connection refused' } : null);
        const a = recordingStep('government_election');
        const broadcast = vi.fn(async () => {});
        const s = await runGovernmentJob('government_windows', { steps: [a.step], now: new Date(T0), clock: () => T0, broadcast });
        expect(s.ran).toBe(false);
        expect(a.ticks).toEqual([]);
        expect(h.db.writes()).toEqual([]);
        expect(broadcast).not.toHaveBeenCalled();
        expect(h.logger.error).toHaveBeenCalledWith('government clock: eligibility could not be read; nothing was advanced', expect.objectContaining({ job: 'government_windows' }));
    });

    it('off, suspended and locked orgs are never handed to a slice', async () => {
        h.db = seed([{ n: 1 }, { n: 2, gov: { enabled: false } }, { n: 3, suspended: true }, { n: 4, members: 99 }]);
        const a = recordingStep('government_election');
        await runGovernmentJob('government_windows', { steps: [a.step], now: new Date(T0), clock: () => T0 });
        expect(a.ticks.map((t) => t.organizationId)).toEqual([orgId(1)]);
        expect((h.db.tables.government_clock ?? []).map((r) => r.organization_id)).toEqual([orgId(1)]);
    });
});

describe('the runner — isolation', () => {
    it('one org\'s throw never stops the next, and one slice\'s throw never stops the org\'s next slice', async () => {
        h.db = seed([{ n: 1 }, { n: 2 }, { n: 3 }]);
        const elections = recordingStep('government_election', (t) => {
            if (t.organizationId === orgId(2)) throw new Error('boom');
            return { changed: false };
        });
        const motions = recordingStep('government_motion');
        const s = await runGovernmentJob('government_windows', { steps: [elections.step, motions.step], now: new Date(T0), clock: () => T0, broadcast: async () => {} });
        expect(new Set(elections.ticks.map((t) => t.organizationId))).toEqual(new Set([orgId(1), orgId(2), orgId(3)]));
        expect(new Set(motions.ticks.map((t) => t.organizationId))).toEqual(new Set([orgId(1), orgId(2), orgId(3)]));
        expect(s).toMatchObject({ ran: true, eligible: 3, ticked: 3, failed: 1 });
        expect(lines()).toEqual([expect.objectContaining({ organization_id: orgId(2), job: 'government_windows', subject: 'government_election', record_id: null, outcome: 'failed', count: 1 })]);
    });

    it('a watch row that cannot be read or written skips THAT org (no slice runs) and the next org still runs', async () => {
        const down = { code: '42P01', message: 'relation does not exist' };
        const namesOrg1 = (c: Call) => c.preds.some((p) => p.val === orgId(1)) || (c.rows ?? []).some((r) => r.organization_id === orgId(1));
        // The up-front read holds (the touch writes from its row, and that write fails), or it fails too (each touch reads its own).
        for (const upFrontFails of [false, true]) {
            h.db = seed([{ n: 1 }, { n: 2 }]);
            h.db.fail = (c) => {
                if (c.table !== 'government_clock') return null;
                if (c.preds.some((p) => p.op === 'in')) return upFrontFails ? down : null;
                return namesOrg1(c) ? down : null;
            };
            const a = recordingStep('government_election');
            const s = await runGovernmentJob('government_windows', { steps: [a.step], now: new Date(T0), clock: () => T0 });
            expect(a.ticks.map((t) => t.organizationId), `up front fails: ${upFrontFails}`).toEqual([orgId(2)]);
            expect(s.failed).toBe(1);
            expect(lines()).toEqual([expect.objectContaining({ organization_id: orgId(1), subject: 'government_clock', outcome: 'failed' })]);
        }
    });

    it('broadcasts ONE government_update per org that changed, none for an org that did not', async () => {
        h.db = seed([{ n: 1 }, { n: 2 }]);
        const changedFor1 = (t: GovTick) => ({ changed: t.organizationId === orgId(1) });
        const a = recordingStep('government_election', changedFor1);
        const b = recordingStep('government_motion', changedFor1);
        const broadcast = vi.fn(async () => {});
        const s = await runGovernmentJob('government_windows', { steps: [a.step, b.step], now: new Date(T0), clock: () => T0, broadcast });
        expect(broadcast.mock.calls).toEqual([[orgId(1)]]);
        expect(s.changed).toBe(1);
    });

    it('the default broadcast is the id-free government_update on the org\'s staff channel', async () => {
        h.db = seed([{ n: 1 }]);
        const a = recordingStep('government_election', () => ({ changed: true }));
        await runGovernmentJob('government_windows', { steps: [a.step], now: new Date(T0), clock: () => T0 });
        expect(h.db.broadcasts).toEqual([{ channel: `db-staff-${orgId(1)}`, event: 'government_update', payload: {} }]);
    });

    it('a slice\'s log lines land with the org and job filled in; a malformed line is dropped, the rest are written', async () => {
        h.db = seed([{ n: 1 }]);
        const a = recordingStep('government_election', (t) => {
            t.log({ subject: 'government_election', recordId: 'election:5', outcome: 'flagged' });
            t.log({ subject: 'government_election', recordId: 'a name, not an id', outcome: 'flagged' });
            // A slice cannot write a line for another org.
            t.log({ organizationId: orgId(9), job: 'platform_daily', subject: 'government_election', recordId: 'election:6', outcome: 'advanced' } as unknown as Parameters<GovTick['log']>[0]);
            return { changed: true };
        });
        const s = await runGovernmentJob('government_windows', { steps: [a.step], now: new Date(T0), clock: () => T0, broadcast: async () => {} });
        expect(lines()).toEqual([
            expect.objectContaining({ organization_id: orgId(1), job: 'government_windows', subject: 'government_election', record_id: 'election:5', outcome: 'flagged', count: 1 }),
            expect.objectContaining({ organization_id: orgId(1), job: 'government_windows', subject: 'government_election', record_id: 'election:6', outcome: 'advanced', count: 1 }),
        ]);
        expect(s.log).toEqual({ written: 2, dropped: 1, lost: 0 });
    });
});

describe('the runner — the soft deadline', () => {
    const HOLD = CRON_JOBS.government_windows.holdSeconds;

    it('no org is started at or past start + (hold − 30) s; the rest are logged deferred and never touched', async () => {
        h.db = seed([{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }, { n: 5 }]);
        let wall = T0;
        // Each org's slice takes 100 s: orgs start at 0, 100, 200 — the fourth would start at 300 s,
        // past the 240 s deadline.
        const a = recordingStep('government_election', () => { wall += 100_000; return { changed: false }; });
        const s = await runGovernmentJob('government_windows', { steps: [a.step], now: new Date(T0), clock: () => wall });
        expect(HOLD - 30).toBe(240);
        // No org has a watch row yet: all are equally "least recently touched", the id breaks the tie.
        const order = [1, 2, 3, 4, 5].map(orgId);
        expect(a.ticks.map((t) => t.organizationId)).toEqual(order.slice(0, 3));
        expect(s).toMatchObject({ ticked: 3, deferred: 2 });
        expect(lines().map((l) => [l.organization_id, l.outcome])).toEqual(order.slice(3).map((id) => [id, 'deferred']));
        // A deferred org's watch row is not touched: it was not watched this tick.
        expect((h.db.tables.government_clock ?? []).map((r) => r.organization_id).sort()).toEqual(order.slice(0, 3).sort());
        // Every tick carries the deadline.
        expect(a.ticks.every((t) => t.deadlineMs === T0 + 240_000)).toBe(true);
    });

    it('a slice is not started past the deadline either — it is logged deferred with its subject', async () => {
        h.db = seed([{ n: 1 }]);
        let wall = T0;
        const a = recordingStep('government_election', () => { wall += 250_000; return { changed: false }; });
        const b = recordingStep('government_motion');
        const s = await runGovernmentJob('government_windows', { steps: [a.step, b.step], now: new Date(T0), clock: () => wall });
        expect(a.ticks).toHaveLength(1);
        expect(b.ticks).toHaveLength(0);
        expect(s.deferred).toBe(1);
        expect(lines()).toEqual([expect.objectContaining({ organization_id: orgId(1), subject: 'government_motion', outcome: 'deferred' })]);
    });
});

describe('the watch row — since when the clock has watched without a break', () => {
    const tickAt = async (ms: number) => {
        const a = recordingStep('government_election');
        await runGovernmentJob('government_windows', { steps: [a.step], now: new Date(ms), clock: () => ms });
        return a.ticks[0];
    };
    const row = () => h.db.tables.government_clock.find((r) => r.organization_id === orgId(1)) as Row;

    it('first sight starts the line; within the gap it holds; after the gap or a pause it restarts; first_watched_at never moves', async () => {
        h.db = seed([{ n: 1 }]);
        const first = await tickAt(T0);
        expect(first).toMatchObject({ nowIso: iso(T0), watchingSince: iso(T0), firstWatchedAt: iso(T0) });
        expect(row()).toMatchObject({ first_watched_at: iso(T0), watching_since: iso(T0), last_tick_at: iso(T0) });

        const second = await tickAt(T0 + 5 * MIN);
        expect(second).toMatchObject({ watchingSince: iso(T0), firstWatchedAt: iso(T0) });
        expect(row()).toMatchObject({ watching_since: iso(T0), last_tick_at: iso(T0 + 5 * MIN) });

        // Exactly the gap after the last touch: still one line.
        const edge = await tickAt(T0 + 5 * MIN + GOV_CLOCK_GAP_SECONDS * 1000);
        expect(edge.watchingSince).toBe(iso(T0));

        // Longer than the gap: the clock was not watching — a new line starts now.
        const gapAt = T0 + 5 * MIN + GOV_CLOCK_GAP_SECONDS * 1000 + GOV_CLOCK_GAP_SECONDS * 1000 + 1;
        const third = await tickAt(gapAt);
        expect(third).toMatchObject({ watchingSince: iso(gapAt), firstWatchedAt: iso(T0) });

        // Paused by the switch: restarts on the next tick even inside the gap.
        row().watching_since = null;
        const pausedAt = gapAt + 5 * MIN;
        const fourth = await tickAt(pausedAt);
        expect(fourth).toMatchObject({ watchingSince: iso(pausedAt), firstWatchedAt: iso(T0) });
        expect(row()).toMatchObject({ first_watched_at: iso(T0), watching_since: iso(pausedAt), last_tick_at: iso(pausedAt) });
    });

    it('a pause that lands between the tick\'s read and its write is never written over', async () => {
        h.db = seed([{ n: 1 }], { government_clock: [{ organization_id: orgId(1), first_watched_at: iso(T0), watching_since: iso(T0), last_tick_at: iso(T0), updated_at: iso(T0) }] });
        let raced = false;
        h.db.beforeWrite = (c) => {
            if (!raced && c.table === 'government_clock' && c.verb === 'update') {
                raced = true;
                row().watching_since = null;   // updateGovernmentsConfig's pause, mid-tick
            }
        };
        const t = await tickAt(T0 + 5 * MIN);
        expect(raced).toBe(true);
        // The old line would have advanced what came due while the switch moved; the tick restarted instead.
        expect(t.watchingSince).toBe(iso(T0 + 5 * MIN));
        expect(row().watching_since).toBe(iso(T0 + 5 * MIN));
    });

    it('two replicas racing to start the line: the loser reads the winner\'s row', async () => {
        h.db = seed([{ n: 1 }]);
        h.db.beforeWrite = (c) => {
            if (c.table === 'government_clock' && c.verb === 'insert' && h.db.tables.government_clock.length === 0) {
                h.db.tables.government_clock.push({ organization_id: orgId(1), first_watched_at: iso(T0 - 1000), watching_since: iso(T0 - 1000), last_tick_at: iso(T0 - 1000), updated_at: iso(T0 - 1000) });
            }
        };
        const line = await touchGovernmentClock(orgId(1), iso(T0));
        expect(line).toEqual({ watchingSince: iso(T0 - 1000), firstWatchedAt: iso(T0 - 1000), restarted: false });
        expect(h.db.tables.government_clock).toHaveLength(1);
    });

    it('planWatchTouch: a broken or missing line restarts; only an unbroken one continues', () => {
        const r = (watching: string | null, last: string) => ({ organization_id: orgId(1), first_watched_at: iso(T0), watching_since: watching, last_tick_at: last });
        expect(planWatchTouch(null, T0)).toBe('insert');
        expect(planWatchTouch(r(null, iso(T0)), T0)).toBe('restart');
        expect(planWatchTouch(r(iso(T0), iso(T0 - GOV_CLOCK_GAP_SECONDS * 1000)), T0)).toBe('continue');
        expect(planWatchTouch(r(iso(T0), iso(T0 - GOV_CLOCK_GAP_SECONDS * 1000 - 1)), T0)).toBe('restart');
        expect(planWatchTouch(r(iso(T0), 'not a date'), T0)).toBe('restart');
        expect(planWatchTouch(r('garbage', iso(T0)), T0)).toBe('restart');
    });
});

describe('government_terms — reads the watch row, never writes it', () => {
    it('ticks an org the clock watches; an org with no row, or a paused one, waits', async () => {
        h.db = seed([{ n: 1 }, { n: 2 }, { n: 3 }], {
            government_clock: [
                { organization_id: orgId(1), first_watched_at: iso(T0 - 60 * MIN), watching_since: iso(T0 - 30 * MIN), last_tick_at: iso(T0 - MIN), updated_at: iso(T0 - MIN) },
                { organization_id: orgId(3), first_watched_at: iso(T0 - 60 * MIN), watching_since: null, last_tick_at: iso(T0 - MIN), updated_at: iso(T0 - MIN) },
            ],
        });
        const terms = recordingStep('government_holder');
        const s = await runGovernmentJob('government_terms', { steps: [terms.step], now: new Date(T0), clock: () => T0, broadcast: async () => {} });
        expect(terms.ticks).toHaveLength(1);
        expect(terms.ticks[0]).toMatchObject({ organizationId: orgId(1), job: 'government_terms', watchingSince: iso(T0 - 30 * MIN), firstWatchedAt: iso(T0 - 60 * MIN) });
        expect(s).toMatchObject({ ticked: 1, waiting: 2 });
        expect(h.db.writes('government_clock')).toEqual([]);
    });

    it('a watch-row read that fails leaves those orgs unticked, each with a failed line', async () => {
        h.db = seed([{ n: 1 }, { n: 2 }]);
        h.db.fail = (c) => (c.table === 'government_clock' ? { code: 'PGRST000', message: 'down' } : null);
        const terms = recordingStep('government_holder');
        const s = await runGovernmentJob('government_terms', { steps: [terms.step], now: new Date(T0), clock: () => T0 });
        expect(terms.ticks).toEqual([]);
        expect(s.failed).toBe(2);
        expect(lines().map((l) => [l.organization_id, l.subject, l.outcome]).sort()).toEqual([
            [orgId(1), 'government_clock', 'failed'],
            [orgId(2), 'government_clock', 'failed'],
        ]);
    });

    // The terms step's pre-read is asked once, about the orgs with a live line; "none" skips the org, no answer walks it.
    it('the pre-read: asked once with every live line; an org answered false is ticked unwalked, one not answered is walked', async () => {
        const live = (n: number) => ({ organization_id: orgId(n), first_watched_at: iso(T0 - (60 + n) * MIN), watching_since: iso(T0 - 30 * MIN), last_tick_at: iso(T0 - MIN), updated_at: iso(T0 - MIN) });
        h.db = seed([{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }], { government_clock: [live(1), live(2), live(3), { ...live(4), watching_since: null }] });
        const terms = recordingStep('government_holder');
        const asked: unknown[] = [];
        terms.step.dueOrgs = async (lines, nowIso) => { asked.push([lines, nowIso]); return new Map([[orgId(1), true], [orgId(2), false]]); };
        const s = await runGovernmentJob('government_terms', { steps: [terms.step], now: new Date(T0), clock: () => T0 });
        expect(asked).toEqual([[[1, 2, 3].map((n) => ({ organizationId: orgId(n), firstWatchedAt: iso(T0 - (60 + n) * MIN) })), iso(T0)]]);
        expect(terms.ticks.map((t) => t.organizationId).sort()).toEqual([orgId(1), orgId(3)]);
        expect(s).toMatchObject({ ticked: 3, waiting: 1, failed: 0 });

        // No live line: not asked. The windows job never asks.
        h.db = seed([{ n: 1 }], { government_clock: [{ ...live(1), watching_since: null }] });
        asked.length = 0;
        await runGovernmentJob('government_terms', { steps: [terms.step], now: new Date(T0), clock: () => T0 });
        h.db = seed([{ n: 1 }], { government_clock: [live(1)] });
        await runGovernmentJob('government_windows', { steps: [terms.step], now: new Date(T0), clock: () => T0 });
        expect(asked).toEqual([]);
    });
});

const watchRow = (n: number, lastTickAt: string | null, over: Row = {}): Row => ({
    organization_id: orgId(n), first_watched_at: iso(T0 - 60 * MIN), watching_since: iso(T0 - 60 * MIN), last_tick_at: lastTickAt, updated_at: iso(T0 - 60 * MIN), ...over,
});
const clockOf = (n: number) => (h.db.tables.government_clock ?? []).find((r) => r.organization_id === orgId(n));

// A sliding rotation served each org K ticks running, then skipped it n − K ticks running, so past K
// + 3 orgs whole orgs went more than the gap without a touch and the clock flagged everything that
// fell due for them. Least recently touched first touches every org every ceil(n / K) ticks.
describe('the windows job serves the least recently touched orgs first', () => {
    it('leastRecentlyTouchedFirst: never watched and unreadable first, then the oldest touch, ids break ties', () => {
        const rows = new Map([
            ['b', { last_tick_at: iso(T0 - 10 * MIN) }],
            ['c', { last_tick_at: iso(T0 - 20 * MIN) }],
            ['d', { last_tick_at: 'not a date' }],
            ['e', { last_tick_at: iso(T0 - 20 * MIN) }],
        ]);
        expect(leastRecentlyTouchedFirst(['e', 'd', 'c', 'b', 'a'], rows)).toEqual(['a', 'd', 'c', 'e', 'b']);
        expect(leastRecentlyTouchedFirst([], rows)).toEqual([]);
    });

    it('a tick that reaches only some orgs reaches the ones touched longest ago', async () => {
        h.db = seed([{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }, { n: 5 }], {
            // Org 4 has never been watched.
            government_clock: [watchRow(1, iso(T0 - 5 * MIN)), watchRow(2, iso(T0 - 10 * MIN)), watchRow(3, iso(T0 - 5 * MIN)), watchRow(5, iso(T0 - 10 * MIN))],
        });
        let wall = T0;
        const a = recordingStep('government_election', () => { wall += 100_000; return { changed: false }; });
        await runGovernmentJob('government_windows', { steps: [a.step], now: new Date(T0), clock: () => wall });
        expect(a.ticks.map((t) => t.organizationId)).toEqual([orgId(4), orgId(2), orgId(5)]);
        expect(lines().map((l) => [l.organization_id, l.outcome])).toEqual([[orgId(1), 'deferred'], [orgId(3), 'deferred']]);
    });

    it('over 30 ticks with 8 orgs and room for 3 per tick, no org\'s line ever breaks for want of a touch', async () => {
        h.db = seed(Array.from({ length: 8 }, (_, i) => ({ n: i + 1 })));
        const interval = CRON_JOBS.government_windows.intervalSeconds * 1000;
        const firstLine = new Map<string, string>();
        for (let k = 0; k < 30; k++) {
            const start = T0 + k * interval;
            let wall = start;
            const a = recordingStep('government_election', () => { wall += 100_000; return { changed: false }; });
            await runGovernmentJob('government_windows', { steps: [a.step], now: new Date(start), clock: () => wall });
            expect(a.ticks).toHaveLength(3);
            for (const t of a.ticks) {
                const seen = firstLine.get(t.organizationId);
                if (seen === undefined) firstLine.set(t.organizationId, t.watchingSince);
                else expect(t.watchingSince, `${t.organizationId}'s line restarted at tick ${k}`).toBe(seen);
            }
        }
        expect(firstLine.size).toBe(8);
    });

    it('when the watch rows cannot be read up front it falls back to the rotation and still ticks every org', async () => {
        h.db = seed([{ n: 1 }, { n: 2 }, { n: 3 }], {
            government_clock: [watchRow(1, iso(T0 - MIN)), watchRow(2, iso(T0 - 2 * MIN)), watchRow(3, iso(T0 - 3 * MIN))],
        });
        // Only the up-front read (an `in` list) fails; each org's own touch still reads its row.
        h.db.fail = (c) => (c.table === 'government_clock' && c.verb === 'select' && c.preds.some((p) => p.op === 'in') ? { code: 'PGRST000', message: 'down' } : null);
        const a = recordingStep('government_election');
        const s = await runGovernmentJob('government_windows', { steps: [a.step], now: new Date(T0), clock: () => T0 });
        expect(a.ticks.map((t) => t.organizationId)).toEqual(rotateForTick([1, 2, 3].map(orgId), T0, CRON_JOBS.government_windows.intervalSeconds));
        expect(s).toMatchObject({ ran: true, ticked: 3, failed: 0 });
        expect(h.logger.warn).toHaveBeenCalledWith('government clock: watch rows unreadable up front; serving orgs in rotation', expect.objectContaining({ job: 'government_windows' }));
    });
});

// The gate only LEFT a suspended or locked org out; a spell shorter than the gap kept the old line,
// so the first tick back closed polls and counted a vote members could not use for its end.
describe('the gate pauses the lines of orgs it leaves out as suspended or locked', () => {
    it('pauses a suspended or locked org\'s line; an off, unjudgeable or eligible org\'s line is left alone', async () => {
        h.db = seed(
            [{ n: 1 }, { n: 2, suspended: true }, { n: 3, members: 99 }, { n: 4, gov: { enabled: false } }, { n: 5, tier: 'retired' }],
            { government_clock: [1, 2, 3, 4, 5].map((n) => watchRow(n, iso(T0 - 5 * MIN), { watching_since: iso(T0 - 30 * MIN) })) },
        );
        await expect(listGovernmentClockOrgs(T0)).resolves.toEqual([orgId(1)]);
        expect(clockOf(2)?.watching_since).toBeNull();
        expect(clockOf(3)?.watching_since).toBeNull();
        for (const n of [1, 4, 5]) expect(clockOf(n)?.watching_since, `org ${n}`).toBe(iso(T0 - 30 * MIN));
    });

    it('a suspension shorter than the gap still breaks the line: the first tick back restarts it', async () => {
        h.db = seed([{ n: 1 }], { government_clock: [watchRow(1, iso(T0))] });
        const org = h.db.tables.organizations.find((r) => r.id === orgId(1)) as Row;
        org.suspended_at = iso(T0 + 2 * MIN);
        const out = recordingStep('government_election');
        await runGovernmentJob('government_windows', { steps: [out.step], now: new Date(T0 + 5 * MIN), clock: () => T0 + 5 * MIN });
        expect(out.ticks).toEqual([]);
        // Lifted, and the next tick is 10 minutes after the last touch: inside the 15-minute gap.
        org.suspended_at = null;
        // The next tick comes five minutes later: the org gate's shared read (at most 15 s old, lib/sharedRead.ts) is long gone.
        _resetSharedReads();
        const back = recordingStep('government_election');
        await runGovernmentJob('government_windows', { steps: [back.step], now: new Date(T0 + 10 * MIN), clock: () => T0 + 10 * MIN });
        // Everything that came due while it was out now reads as missed (flagged), never advanced.
        expect(back.ticks.map((t) => t.watchingSince)).toEqual([iso(T0 + 10 * MIN)]);
    });

    it('a pause that cannot be written never stops the gate', async () => {
        h.db = seed([{ n: 1 }, { n: 2, suspended: true }], { government_clock: [watchRow(2, iso(T0 - MIN))] });
        h.db.fail = (c) => (c.table === 'government_clock' && c.verb === 'update' ? { code: 'PGRST000', message: 'down' } : null);
        await expect(listGovernmentClockOrgs(T0)).resolves.toEqual([orgId(1)]);
        expect(h.logger.warn).toHaveBeenCalledWith('government clock: could not pause the lines of suspended or locked orgs', expect.objectContaining({ failedChunks: 1 }));
    });

    it('pauseGovernmentClocks writes at most 100 ids per statement and only lines that are watching', async () => {
        const ids = Array.from({ length: 250 }, (_, i) => i + 1);
        h.db = seed([], { government_clock: ids.map((n) => watchRow(n, iso(T0), n === 7 ? { watching_since: null, updated_at: 'untouched' } : {})) });
        await expect(pauseGovernmentClocks(ids.map(orgId), iso(T0))).resolves.toEqual({ paused: 249, failedChunks: 0 });
        const writes = h.db.writes('government_clock');
        expect(writes).toHaveLength(3);
        for (const w of writes) expect((w.preds.find((p) => p.op === 'in')?.val as unknown[]).length).toBeLessThanOrEqual(100);
        expect(h.db.tables.government_clock.every((r) => r.watching_since === null)).toBe(true);
        expect(clockOf(7)?.updated_at).toBe('untouched');
    });
});

// The switch pauses the line BEFORE it saves the value. A tick that listed the org before the
// switch moved found the row paused, restarted it, and ran the slices on an org that is now off —
// writing owed-action rows after the switch-off had closed them.
describe('a switch-off that lands while a tick runs is not undone by it', () => {
    const paused = (n: number) => watchRow(n, iso(T0 - 5 * MIN), { watching_since: null });
    const setting = (n: number) => h.db.tables.settings.find((r) => r.organization_id === orgId(n) && r.key === 'governmentsConfig') as Row;

    it('the tick listed the org, then the switch paused it and saved off: the pause is put back and no slice runs', async () => {
        h.db = seed([{ n: 1 }, { n: 2 }], { government_clock: [paused(1), paused(2)] });
        const listed = [orgId(1), orgId(2)];     // the gate read both while they were on …
        setting(1).value = { enabled: false };  // … then org 1's switch-off landed
        const a = recordingStep('government_election', () => ({ changed: true }));
        const broadcast = vi.fn(async () => {});
        const s = await runGovernmentJob('government_windows', { steps: [a.step], now: new Date(T0), clock: () => T0, broadcast, listOrgs: async () => listed });
        expect(a.ticks.map((t) => t.organizationId)).toEqual([orgId(2)]);
        expect(clockOf(1)?.watching_since).toBeNull();
        expect(clockOf(2)?.watching_since).toBe(iso(T0));
        expect(broadcast.mock.calls).toEqual([[orgId(2)]]);
        expect(s).toMatchObject({ ticked: 1, waiting: 1, failed: 0 });
    });

    it('a switch that cannot be re-read: the pause is put back, the org is not ticked, the failure is logged', async () => {
        h.db = seed([{ n: 1 }], { government_clock: [paused(1)] });
        h.db.fail = (c) => (c.table === 'settings' && c.preds.some((p) => p.op === 'eq' && p.col === 'organization_id') ? { code: 'PGRST000', message: 'down' } : null);
        const a = recordingStep('government_election');
        const s = await runGovernmentJob('government_windows', { steps: [a.step], now: new Date(T0), clock: () => T0, listOrgs: async () => [orgId(1)] });
        expect(a.ticks).toEqual([]);
        expect(clockOf(1)?.watching_since).toBeNull();
        expect(s.failed).toBe(1);
        expect(lines()).toEqual([expect.objectContaining({ organization_id: orgId(1), subject: 'government_clock', outcome: 'failed' })]);
    });

    it('touchGovernmentClock: null for a paused line whose switch is off; an unbroken line never pays for the re-read', async () => {
        h.db = seed([{ n: 1, gov: { enabled: false } }], { government_clock: [paused(1)] });
        await expect(touchGovernmentClock(orgId(1), iso(T0))).resolves.toBeNull();
        expect(clockOf(1)?.watching_since).toBeNull();

        h.db = seed([{ n: 1 }], { government_clock: [watchRow(1, iso(T0 - 5 * MIN), { watching_since: iso(T0 - 30 * MIN) })] });
        await expect(touchGovernmentClock(orgId(1), iso(T0))).resolves.toEqual({ watchingSince: iso(T0 - 30 * MIN), firstWatchedAt: iso(T0 - 60 * MIN), restarted: false });
        expect(h.db.reads('settings')).toEqual([]);
    });
});

// 16.0.6: the windows job hands each org's touch the row it read up front, so a touch is one write,
// not a read and a write. The row may be minutes old by the org's turn: the write is guarded on both
// instants it was judged on, and a row that moved is read afresh, never written over.
describe('the touch takes the up-front row in place of its own first read', () => {
    const fresh = (n: number, over: Row = {}) => watchRow(n, iso(T0 - 5 * MIN), { watching_since: iso(T0 - 30 * MIN), ...over });
    const asRow = (r: Row) => r as unknown as WatchRow;

    it('an idle tick over N watched orgs reads government_clock once (was 1 + N): one write per org', async () => {
        const n = 6;
        h.db = seed(Array.from({ length: n }, (_, i) => ({ n: i + 1 })), { government_clock: Array.from({ length: n }, (_, i) => fresh(i + 1)) });
        const a = recordingStep('government_election');
        const s = await runGovernmentJob('government_windows', { steps: [a.step], now: new Date(T0), clock: () => T0 });
        expect(s).toMatchObject({ ticked: n, failed: 0 });
        // After: the up-front `in` read alone. Before this change every touch read its own row too (1 + N).
        expect(h.db.reads('government_clock')).toHaveLength(1);
        expect(h.db.reads('government_clock')[0].preds.some((p) => p.op === 'in')).toBe(true);
        expect(h.db.writes('government_clock').map((w) => w.verb)).toEqual(Array(n).fill('update'));
        // Each line is what a fresh read would have given: unbroken, nothing restarted.
        expect(a.ticks.every((t) => t.watchingSince === iso(T0 - 30 * MIN))).toBe(true);

        // The same org touched without its row (the fallback when the up-front read fails) pays a read and a write.
        h.db = seed([{ n: 1 }], { government_clock: [fresh(1)] });
        await touchGovernmentClock(orgId(1), iso(T0));
        expect([h.db.reads('government_clock').length, h.db.writes('government_clock').length]).toEqual([1, 1]);
    });

    it('a stale up-front row another replica has touched since is not written over: read afresh, the line continues', async () => {
        // Up front the last touch was 20 minutes ago (past the gap: a restart); by the org's turn another replica touched it.
        const stale = fresh(1, { last_tick_at: iso(T0 - 20 * MIN) });
        h.db = seed([{ n: 1 }], { government_clock: [fresh(1, { last_tick_at: iso(T0 - MIN) })] });
        const line = await touchGovernmentClock(orgId(1), iso(T0), { row: asRow(stale) });
        expect(line).toEqual({ watchingSince: iso(T0 - 30 * MIN), firstWatchedAt: iso(T0 - 60 * MIN), restarted: false });
        expect(clockOf(1)).toMatchObject({ watching_since: iso(T0 - 30 * MIN), last_tick_at: iso(T0) });
        // The guarded write missed (both instants named), then one fresh read and one write.
        const updates = h.db.writes('government_clock');
        expect(updates).toHaveLength(2);
        expect(updates[0].preds).toEqual(expect.arrayContaining([
            expect.objectContaining({ op: 'eq', col: 'watching_since', val: iso(T0 - 30 * MIN) }),
            expect.objectContaining({ op: 'eq', col: 'last_tick_at', val: iso(T0 - 20 * MIN) }),
        ]));
        expect(updates[1].preds.some((p) => p.col === 'last_tick_at')).toBe(false);
        expect(h.db.reads('government_clock')).toHaveLength(1);
    });

    it('a line paused since the up-front read restarts (and re-reads the switch), never continues', async () => {
        h.db = seed([{ n: 1 }], { government_clock: [fresh(1, { watching_since: null })] });
        const line = await touchGovernmentClock(orgId(1), iso(T0), { row: asRow(fresh(1)) });
        expect(line).toEqual({ watchingSince: iso(T0), firstWatchedAt: iso(T0 - 60 * MIN), restarted: true });
        expect(h.db.reads('settings')).toHaveLength(1);

        // Paused and switched off since: the pause is put back and the org is not ticked.
        h.db = seed([{ n: 1, gov: { enabled: false } }], { government_clock: [fresh(1, { watching_since: null })] });
        await expect(touchGovernmentClock(orgId(1), iso(T0), { row: asRow(fresh(1)) })).resolves.toBeNull();
        expect(clockOf(1)?.watching_since).toBeNull();
    });

    it('no row up front but another replica started the line since: the insert meets the key and reads theirs', async () => {
        h.db = seed([{ n: 1 }], { government_clock: [fresh(1)] });
        const line = await touchGovernmentClock(orgId(1), iso(T0), { row: null });
        expect(line).toEqual({ watchingSince: iso(T0 - 30 * MIN), firstWatchedAt: iso(T0 - 60 * MIN), restarted: false });
        expect(h.db.tables.government_clock).toHaveLength(1);
    });

    it('a stale row costs none of the three fresh attempts: a row that keeps moving is given up after them', async () => {
        h.db = seed([{ n: 1 }], { government_clock: [fresh(1)] });
        let k = 0;
        h.db.beforeWrite = (c) => {
            if (c.table === 'government_clock' && c.verb === 'update') {
                const r = clockOf(1) as Row;
                k += 1;
                r.watching_since = iso(T0 - 2 * MIN + k);   // another replica's restart, every time
                r.last_tick_at = iso(T0 - 2 * MIN + k);
            }
        };
        await expect(touchGovernmentClock(orgId(1), iso(T0), { row: asRow(fresh(1)) })).rejects.toThrow('kept changing');
        expect(h.db.reads('government_clock')).toHaveLength(0 + 3);
        expect(h.db.writes('government_clock')).toHaveLength(1 + 3);
    });

    it('in a tick: a row that moved after the up-front read (a mid-tick pause of the next org) restarts that org\'s line', async () => {
        h.db = seed([{ n: 1 }, { n: 2 }], { government_clock: [fresh(1, { last_tick_at: iso(T0 - 10 * MIN) }), fresh(2)] });
        // Org 1 (touched longest ago) goes first; while it runs, org 2's switch is flipped off and on (a pause).
        const a = recordingStep('government_election', (t) => {
            if (t.organizationId === orgId(1)) (clockOf(2) as Row).watching_since = null;
            return { changed: false };
        });
        await runGovernmentJob('government_windows', { steps: [a.step], now: new Date(T0), clock: () => T0 });
        expect(a.ticks.map((t) => [t.organizationId, t.watchingSince])).toEqual([
            [orgId(1), iso(T0 - 30 * MIN)],
            [orgId(2), iso(T0)],   // restarted: what fell due while it was paused is flagged, not advanced
        ]);
        expect(clockOf(2)?.watching_since).toBe(iso(T0));
    });
});

// 16.0.6: an org the tick's one question found idle in every step, whose up-front row continues its line, is touched
// with the others by one guarded statement per 100 that share a last touch. Only the orgs it returns count as touched;
// every other org takes its own touch, so a pause or another replica's touch landing before the bulk write is never
// written over, and a restart is never done in bulk.
describe('the bulk touch of idle orgs', () => {
    const fresh = (n: number, over: Row = {}) => watchRow(n, iso(T0 - 5 * MIN), { watching_since: iso(T0 - 30 * MIN), ...over });
    /** A step that asks the tick's question about one table (the runner reads only `table`). */
    const askingStep = (subject: string, table: string) => {
        const r = recordingStep(subject);
        r.step.due = () => [{ table, predicates: [] }] as never;
        return r;
    };
    /** The verdict: these orgs idle in both tables, these due in the first; any other org unanswered. */
    const verdictOf = (idle: number[], due: number[] = []) => async () => new Map([
        ...idle.map((n) => [orgId(n), new Map([['government_orders', false], ['government_cases', false]])] as const),
        ...due.map((n) => [orgId(n), new Map([['government_orders', true], ['government_cases', false]])] as const),
    ]);
    const tick = async (orgs: number[], readDue: () => Promise<Map<string, Map<string, boolean>>>, clock: () => number = () => T0) => {
        const a = askingStep('government_order', 'government_orders');
        const b = askingStep('government_case', 'government_cases');
        const s = await runGovernmentJob('government_windows', { steps: [a.step, b.step], now: new Date(T0), clock, listOrgs: async () => orgs.map(orgId), readDue });
        return { s, ran: [...a.ticks.map((t) => `${t.organizationId.slice(-1)}:order`), ...b.ticks.map((t) => `${t.organizationId.slice(-1)}:case`)] };
    };
    const bulkWrites = () => h.db.writes('government_clock').filter((w) => w.preds.some((p) => p.op === 'in'));

    it('every org idle: ONE statement touches them all (was one per org), guarded on the last touch and a live line', async () => {
        const n = 23;
        h.db = seed(Array.from({ length: n }, (_, i) => ({ n: i + 1 })), { government_clock: Array.from({ length: n }, (_, i) => fresh(i + 1)) });
        const { s, ran } = await tick(Array.from({ length: n }, (_, i) => i + 1), verdictOf(Array.from({ length: n }, (_, i) => i + 1)));
        expect(s).toMatchObject({ ran: true, eligible: n, ticked: n, failed: 0, deferred: 0, answered: n });
        expect(ran).toEqual([]);
        expect(h.db.reads('government_clock')).toHaveLength(1);
        expect(h.db.writes('government_clock')).toHaveLength(1);
        const [w] = h.db.writes('government_clock');
        expect(w.patch).toEqual({ last_tick_at: iso(T0), updated_at: iso(T0) });
        expect(w.preds).toEqual(expect.arrayContaining([
            expect.objectContaining({ op: 'in', col: 'organization_id' }),
            expect.objectContaining({ op: 'eq', col: 'last_tick_at', val: iso(T0 - 5 * MIN) }),
            expect.objectContaining({ op: 'notnull', col: 'watching_since' }),
        ]));
        // Every line continued: last touch now, the line's start unmoved.
        expect(h.db.tables.government_clock.every((r) => r.last_tick_at === iso(T0) && r.watching_since === iso(T0 - 30 * MIN))).toBe(true);
        expect(lines()).toEqual([]);
    });

    it('a pause that lands before the bulk write is never written over: that org restarts on its own touch', async () => {
        h.db = seed([{ n: 1 }, { n: 2 }, { n: 3 }], { government_clock: [fresh(1), fresh(2), fresh(3)] });
        let raced = false;
        h.db.beforeWrite = (c) => {
            if (!raced && c.table === 'government_clock' && c.verb === 'update' && c.preds.some((p) => p.op === 'in')) {
                raced = true;
                (clockOf(2) as Row).watching_since = null;   // the switch's pause, between the up-front read and the bulk write
            }
        };
        const { s } = await tick([1, 2, 3], verdictOf([1, 2, 3]));
        expect(raced).toBe(true);
        expect(s).toMatchObject({ ticked: 3, failed: 0 });
        expect(clockOf(1)).toMatchObject({ watching_since: iso(T0 - 30 * MIN), last_tick_at: iso(T0) });
        expect(clockOf(3)).toMatchObject({ watching_since: iso(T0 - 30 * MIN), last_tick_at: iso(T0) });
        // Org 2: the bulk statement passed it by; its own touch missed its guard, read afresh, restarted and re-read the switch.
        expect(clockOf(2)).toMatchObject({ watching_since: iso(T0), last_tick_at: iso(T0) });
        expect(h.db.reads('settings').filter((c) => c.preds.some((p) => p.op === 'eq' && p.col === 'organization_id' && p.val === orgId(2)))).toHaveLength(1);
        expect(bulkWrites()).toHaveLength(1);
    });

    it('another replica touched an org since the up-front read: not counted by the bulk, its own touch reads afresh and continues', async () => {
        h.db = seed([{ n: 1 }, { n: 2 }], { government_clock: [fresh(1), fresh(2)] });
        let raced = false;
        h.db.beforeWrite = (c) => {
            if (!raced && c.table === 'government_clock' && c.verb === 'update' && c.preds.some((p) => p.op === 'in')) {
                raced = true;
                (clockOf(2) as Row).last_tick_at = iso(T0 - 1000);   // another replica's touch of the same line
            }
        };
        const { s } = await tick([1, 2], verdictOf([1, 2]));
        expect(s).toMatchObject({ ticked: 2, failed: 0 });
        expect(clockOf(2)).toMatchObject({ watching_since: iso(T0 - 30 * MIN), last_tick_at: iso(T0) });
        // The bulk write, then org 2's guarded write (missed), its fresh read and its write.
        expect(h.db.writes('government_clock')).toHaveLength(3);
        expect(h.db.reads('government_clock')).toHaveLength(2);
    });

    it('a mixed tick: only idle, continuing lines go in bulk; a due org, a gap, a pause, a first sight and an unanswered org each take their own touch', async () => {
        h.db = seed([1, 2, 3, 4, 5, 6, 7].map((n) => ({ n })), {
            government_clock: [
                fresh(1),                                                     // idle, continuing: bulk
                fresh(2),                                                     // idle, continuing: bulk
                fresh(3),                                                     // due: its own touch, its steps run
                fresh(4, { last_tick_at: iso(T0 - 30 * MIN) }),               // idle, past the gap: a restart, never in bulk
                fresh(5, { watching_since: null }),                           // idle, paused: a restart, never in bulk
                // 6: no row yet (idle): an insert, never in bulk
                fresh(7),                                                     // no verdict: every step, its own touch
            ],
        });
        h.db.unique.government_clock = ['organization_id'];
        const { s, ran } = await tick([1, 2, 3, 4, 5, 6, 7], verdictOf([1, 2, 4, 5, 6], [3]));
        expect(s).toMatchObject({ ticked: 7, failed: 0, answered: 6 });
        expect(bulkWrites()).toHaveLength(1);
        expect((bulkWrites()[0].preds.find((p) => p.op === 'in')?.val as string[]).sort()).toEqual([orgId(1), orgId(2)]);
        expect(ran.sort()).toEqual(['3:order', '7:case', '7:order']);
        for (const n of [4, 5, 6]) expect(clockOf(n), `org ${n}`).toMatchObject({ watching_since: iso(T0), last_tick_at: iso(T0) });
        for (const n of [1, 2, 3, 7]) expect(clockOf(n), `org ${n}`).toMatchObject({ watching_since: iso(T0 - 30 * MIN), last_tick_at: iso(T0) });
    });

    it('one statement per 100 orgs that share a last touch; a failed statement leaves its orgs to their own touches', async () => {
        const n = 205;
        const rows = Array.from({ length: n }, (_, i) => fresh(i + 1, i >= 200 ? { last_tick_at: iso(T0 - 10 * MIN) } : {}));
        h.db = seed(Array.from({ length: n }, (_, i) => ({ n: i + 1 })), { government_clock: rows });
        let k = 0;
        h.db.fail = (c) => (c.table === 'government_clock' && c.verb === 'update' && c.preds.some((p) => p.op === 'in') && ++k === 2 ? { code: 'PGRST000', message: 'down' } : null);
        const ids = Array.from({ length: n }, (_, i) => i + 1);
        const { s, ran } = await tick(ids, verdictOf(ids));
        expect(s).toMatchObject({ ticked: n, failed: 0 });
        expect(ran).toEqual([]);
        // Three bulk statements (100 + 100 at one last touch, 5 at another), the second failed: its 100 orgs touched one by one.
        expect(bulkWrites().map((w) => (w.preds.find((p) => p.op === 'in')?.val as string[]).length)).toEqual([100, 100, 5]);
        expect(h.db.writes('government_clock')).toHaveLength(3 + 100);
        expect(h.db.tables.government_clock.every((r) => r.last_tick_at === iso(T0) && r.watching_since === iso(T0 - 30 * MIN))).toBe(true);
    });

    it('no verdict, no up-front rows, or a step without checks: nothing in bulk, every org its own touch', async () => {
        h.db = seed([{ n: 1 }, { n: 2 }], { government_clock: [fresh(1), fresh(2)] });
        await tick([1, 2], async () => new Map());
        expect(bulkWrites()).toHaveLength(0);
        expect(h.db.writes('government_clock')).toHaveLength(2);

        h.db = seed([{ n: 1 }, { n: 2 }], { government_clock: [fresh(1), fresh(2)] });
        h.db.fail = (c) => (c.table === 'government_clock' && c.verb === 'select' && c.preds.some((p) => p.op === 'in') ? { code: 'PGRST000', message: 'down' } : null);
        await tick([1, 2], verdictOf([1, 2]));
        expect(bulkWrites()).toHaveLength(0);
        expect(h.db.writes('government_clock')).toHaveLength(2);

        h.db = seed([{ n: 1 }, { n: 2 }], { government_clock: [fresh(1), fresh(2)] });
        const always = recordingStep('government_election');
        const order = askingStep('government_order', 'government_orders');
        await runGovernmentJob('government_windows', { steps: [always.step, order.step], now: new Date(T0), clock: () => T0, listOrgs: async () => [orgId(1), orgId(2)], readDue: verdictOf([1, 2]) });
        expect(bulkWrites()).toHaveLength(0);
        expect(always.ticks).toHaveLength(2);
    });

    it('past the soft deadline: a bulk-touched org is ticked, never deferred; the rest are deferred as before', async () => {
        h.db = seed([{ n: 1 }, { n: 2 }, { n: 3 }], { government_clock: [fresh(1), fresh(2), fresh(3, { last_tick_at: iso(T0 - 6 * MIN) })] });
        const deadline = T0 + (CRON_JOBS.government_windows.holdSeconds - 30) * 1000;
        let calls = 0;
        // Before the loop's first org the clock passes the deadline (the bulk statement has been sent by then).
        const clock = () => (++calls > 2 ? deadline : T0);
        const { s } = await tick([1, 2, 3], verdictOf([1, 2], [3]), clock);
        expect(s).toMatchObject({ ticked: 2, deferred: 1 });
        expect(lines()).toEqual([expect.objectContaining({ organization_id: orgId(3), outcome: 'deferred' })]);
        expect(clockOf(3)?.last_tick_at).toBe(iso(T0 - 6 * MIN));
    });
});

describe('rotateForTick', () => {
    it('starts one org further on each tick and still visits every org once', () => {
        const ids = ['a', 'b', 'c'];
        const step = 300;
        expect(rotateForTick(ids, 0, step)).toEqual(['a', 'b', 'c']);
        expect(rotateForTick(ids, 300_000, step)).toEqual(['b', 'c', 'a']);
        expect(rotateForTick(ids, 600_000, step)).toEqual(['c', 'a', 'b']);
        expect(rotateForTick(ids, 900_000, step)).toEqual(['a', 'b', 'c']);
        expect(rotateForTick([], 900_000, step)).toEqual([]);
    });
});
