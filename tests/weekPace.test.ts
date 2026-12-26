import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The week: a LOWER LANE of Search's pool, never a rival for it.
//   - the week lane never holds the process's last statement, nor more than an org's 2 counted with Search's;
//   - a waiting search is granted before a waiting week kind, and a week kind that fits still waits behind a search it would pass;
//   - a week kind past its deadline is `failed`, its slot released only when its read settles;
//   - every adapter declares one statement.
// =============================================================================

vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    isClientCaller: async () => false,
    placedClientRoleId: async () => 1,
    moduleSwitchOf: async () => true,
}));

import {
    acquireSlots, runBounded, searchSlotsInUse, weekSlotsInUse, _resetSearchSlots,
    SEARCH_PROCESS_STATEMENTS, SEARCH_ORG_STATEMENTS, WEEK_PROCESS_STATEMENTS, WEEK_DEADLINE_MS, SEARCH_DEADLINE_MS,
} from '../lib/db/search/limits';
import { runWeek } from '../lib/db/week/run';
import { liveGateMaps } from '../api/actions/search';
import { WEEK_ADAPTERS, registeredWeekKinds } from '../lib/db/week/registry';
import { fixtureAdapter, registryOf, rowOf, VIEWERS, WINDOW, NOW, ORG } from './fixtures/weekWorld';

const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => { _resetSearchSlots(); });

describe('the lane\'s ceilings', () => {
    it('the figures: the week holds at most 2 of the process\'s 3, waits 4 s, and Search keeps its 2.5 s', () => {
        expect(SEARCH_PROCESS_STATEMENTS).toBe(3);
        expect(SEARCH_ORG_STATEMENTS).toBe(2);
        expect(WEEK_PROCESS_STATEMENTS).toBe(2);
        expect(WEEK_DEADLINE_MS).toBe(4_000);
        expect(SEARCH_DEADLINE_MS).toBe(2_500);
    });

    it('never the process\'s last statement: a third week kind gets no slot, a search still does', async () => {
        const a = await acquireSlots('org-a', 1, 0, 'week');
        const b = await acquireSlots('org-b', 1, 0, 'week');
        expect(a).not.toBeNull();
        expect(b).not.toBeNull();
        expect(await acquireSlots('org-c', 1, 0, 'week')).toBeNull();
        const s = await acquireSlots('org-c', 1, 0);
        expect(s).not.toBeNull();
        expect(searchSlotsInUse().process).toBe(3);
        expect(weekSlotsInUse().week).toBe(2);
        a?.(); b?.(); s?.();
        expect(searchSlotsInUse()).toEqual({ process: 0, byOrg: {}, waiting: 0 });
        expect(weekSlotsInUse()).toEqual({ week: 0, waiting: 0 });
    });

    it('never more than an org\'s 2, counted with Search\'s', async () => {
        const s = await acquireSlots(ORG, 1, 0);
        const w = await acquireSlots(ORG, 1, 0, 'week');
        expect(w).not.toBeNull();
        expect(await acquireSlots(ORG, 1, 0, 'week')).toBeNull();
        expect(await acquireSlots(ORG, 1, 0)).toBeNull();
        s?.(); w?.();
    });
});

describe('a search goes first', () => {
    it('on a release, a waiting search is granted before a waiting week kind', async () => {
        const s1 = await acquireSlots('org-a', 1, 0);
        const s2 = await acquireSlots('org-b', 1, 0);
        const w1 = await acquireSlots('org-c', 1, 0, 'week');
        const order: string[] = [];
        const weekWaits = acquireSlots('org-d', 1, 1_000, 'week').then((r) => { order.push('week'); return r; });
        const searchWaits = acquireSlots('org-e', 1, 1_000).then((r) => { order.push('search'); return r; });
        await tick();
        expect(searchSlotsInUse().waiting).toBe(2);
        s1?.();
        const gotSearch = await searchWaits;
        expect(order).toEqual(['search']);
        s2?.();
        const gotWeek = await weekWaits;
        expect(order).toEqual(['search', 'week']);
        gotSearch?.(); gotWeek?.(); w1?.();
    });

    it('a week kind held back by a waiting search is granted in the same release, once the search is', async () => {
        const big = await acquireSlots('org-a', 2, 0);
        const w1 = await acquireSlots('org-c', 1, 0, 'week');
        let weekGot: (() => void) | null = null;
        const weekWaits = acquireSlots('org-d', 1, 1_000, 'week').then((r) => { weekGot = r; return r; });
        const searchWaits = acquireSlots('org-e', 1, 1_000);
        await tick();
        // Two statements come free at once: the search first, then the week kind it held back, without waiting for a timeout.
        big?.();
        const s = await searchWaits;
        await tick();
        expect(s).not.toBeNull();
        expect(weekGot).not.toBeNull();
        expect(weekSlotsInUse()).toEqual({ week: 2, waiting: 0 });
        s?.(); (await weekWaits)?.(); w1?.();
    });

    it('a week kind that fits still waits while a search in its org waits, and the search is granted first', async () => {
        const held = await acquireSlots(ORG, 1, 0);
        // A two-statement search waits on the org's 2 (one is held).
        const bigSearch = acquireSlots(ORG, 2, 1_000);
        await tick();
        // One week statement would fit the org and the process, but it would pass the waiting search: it waits, and gives up.
        expect(await acquireSlots(ORG, 1, 30, 'week')).toBeNull();
        held?.();
        const got = await bigSearch;
        expect(got).not.toBeNull();
        expect(searchSlotsInUse().byOrg[ORG]).toBe(2);
        got?.();
    });

    it('a search waiting on another org\'s own cap does not hold the week back', async () => {
        const a1 = await acquireSlots('org-a', 1, 0);
        const a2 = await acquireSlots('org-a', 1, 0);
        const waits = acquireSlots('org-a', 1, 1_000);
        await tick();
        const w = await acquireSlots('org-b', 1, 0, 'week');
        expect(w).not.toBeNull();
        a1?.();
        (await waits)?.();
        a2?.(); w?.();
    });
});

describe('the deadline', () => {
    it('a week kind past its deadline is late, and its slot is held until its read settles', async () => {
        let settle: () => void = () => undefined;
        const read = new Promise<string>((r) => { settle = () => r('done'); });
        const outcome = await runBounded(ORG, 1, 20, () => read, 'week');
        expect(outcome).toEqual({ ok: false, reason: 'late' });
        expect(weekSlotsInUse().week).toBe(1);
        settle();
        await tick();
        expect(weekSlotsInUse().week).toBe(0);
    });

    it('through runWeek: the late kind is failed, the other kind answers', async () => {
        let settle: () => void = () => undefined;
        const hold = new Promise<void>((r) => { settle = r; });
        const slow = fixtureAdapter('operation', { hold, rows: () => [rowOf('operation', 'late', '2026-11-24T10:00:00.000Z')] });
        const quick = fixtureAdapter('event', { rows: () => [rowOf('event', 'e1', '2026-11-24T10:00:00.000Z')] });
        const answer = await runWeek({
            organizationId: ORG, viewer: VIEWERS.member as never, scope: 'org', window: WINDOW, zoneSource: 'utc', kinds: null, also: [],
            maps: await liveGateMaps(), nowMs: NOW, deadlineMs: 40, adapters: registryOf({ operation: slow, event: quick }),
        });
        expect(answer.groups.map((g) => [g.kind, g.state, g.rows.length])).toEqual([['operation', 'failed', 0], ['event', 'server', 1]]);
        settle();
    });
});

describe('every adapter holds one statement', () => {
    it('each registered kind declares one (the type says the same)', () => {
        for (const k of registeredWeekKinds()) expect((WEEK_ADAPTERS[k] as unknown as { statements: number }).statements, k).toBe(1);
        // A fixture declaring more is refused by the type: `statements: 1` is a literal.
        const ok: 1 = fixtureAdapter('operation').statements;
        expect(ok).toBe(1);
    });
});

const hp = vi.hoisted(() => ({ fake: null as null | { from: (t: string) => unknown } }));
vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/supabaseServer')>();
    const real = actual.supabase as unknown as { from: (t: string) => unknown; rpc: (...a: unknown[]) => unknown };
    return { ...actual, supabase: { from: (t: string) => (hp.fake ? hp.fake.from(t) : real.from(t)), rpc: (...a: unknown[]) => real.rpc(...a) } };
});
import { dutyWorld, DUTY_VIEWERS } from './fixtures/weekDutyWorld';

describe('watch and shift: each read SEQUENCED, so the kind never weighs more than its one slot', () => {
    it('in every scope no two of their statements are ever in flight at once', async () => {
        const world = dutyWorld();
        let inFlight = 0;
        let most = 0;
        const wrap = (b: unknown): unknown => new Proxy(b as object, {
            get(target, prop) {
                const v = Reflect.get(target, prop);
                if (prop === 'then' && typeof v === 'function') {
                    return (res: (x: unknown) => unknown, rej: (e: unknown) => unknown) => {
                        inFlight++;
                        most = Math.max(most, inFlight);
                        return (v as (a: unknown, b: unknown) => unknown).call(target,
                            (x: unknown) => new Promise((r) => setTimeout(r, 2)).then(() => { inFlight--; return res(x); }),
                            (e: unknown) => { inFlight--; return rej(e); });
                    };
                }
                return typeof v === 'function' ? (...a: unknown[]) => wrap((v as (...x: unknown[]) => unknown).apply(target, a)) : v;
            },
        });
        for (const kind of ['watch', 'shift'] as const) {
            for (const scope of (kind === 'shift' ? ['mine'] : ['mine', 'unit', 'org']) as Array<'mine' | 'unit' | 'org'>) {
                most = 0;
                // The kind alone, after My unit is resolved: its own statements only.
                hp.fake = { from: (t: string) => wrap(world.supabase.from(t)) };
                const a = await runWeek({
                    organizationId: ORG, viewer: DUTY_VIEWERS.member as never, scope, window: WINDOW, zoneSource: 'utc', kinds: [kind], also: [],
                    maps: await liveGateMaps(), nowMs: NOW,
                });
                hp.fake = null;
                expect(a.groups.map((g) => [g.kind, g.state]), `${kind}/${scope}`).toEqual([[kind, 'server']]);
                expect(most, `${kind}/${scope}`).toBe(1);
            }
        }
    });
});

import { govWorld, GOV_VIEWERS } from './fixtures/weekGovWorld';

describe('government and era: each read SEQUENCED, so the kind never weighs more than its one slot', () => {
    it('in Mine and The org no two of their statements are ever in flight at once, the five Government reads among them', async () => {
        const world = govWorld();
        let inFlight = 0;
        let most = 0;
        let count = 0;
        const wrap = (b: unknown): unknown => new Proxy(b as object, {
            get(target, prop) {
                const v = Reflect.get(target, prop);
                if (prop === 'then' && typeof v === 'function') {
                    return (res: (x: unknown) => unknown, rej: (e: unknown) => unknown) => {
                        inFlight++;
                        count++;
                        most = Math.max(most, inFlight);
                        return (v as (a: unknown, b: unknown) => unknown).call(target,
                            (x: unknown) => new Promise((r) => setTimeout(r, 2)).then(() => { inFlight--; return res(x); }),
                            (e: unknown) => { inFlight--; return rej(e); });
                    };
                }
                return typeof v === 'function' ? (...a: unknown[]) => wrap((v as (...x: unknown[]) => unknown).apply(target, a)) : v;
            },
        });
        for (const kind of ['government', 'era'] as const) {
            for (const scope of ['mine', 'org'] as const) {
                most = 0;
                count = 0;
                hp.fake = { from: (t: string) => wrap(world.supabase.from(t)) };
                const a = await runWeek({
                    organizationId: ORG, viewer: GOV_VIEWERS.member as never, scope, window: WINDOW, zoneSource: 'utc', kinds: [kind], also: [],
                    maps: await liveGateMaps(), nowMs: NOW,
                });
                hp.fake = null;
                expect(a.groups.map((g) => [g.kind, g.state]), kind + '/' + scope).toEqual([[kind, 'server']]);
                expect(most, kind + '/' + scope).toBe(1);
                expect(count, kind + '/' + scope).toBe(kind === 'era' ? 1 : scope === 'mine' ? 5 : 4);
            }
        }
    });
});

import { bandBWorld, BANDB_VIEWERS } from './fixtures/weekBandBWorld';

describe('booking, loan and run: each read SEQUENCED, so the kind never weighs more than its one slot', () => {
    it("in Mine and The org no two of their statements are ever in flight at once, the operation's name and markers among them", async () => {
        let inFlight = 0;
        let most = 0;
        const tables = new Set<string>();
        const wrap = (b: unknown, table: string): unknown => new Proxy(b as object, {
            get(target, prop) {
                const v = Reflect.get(target, prop);
                if (prop === 'then' && typeof v === 'function') {
                    return (res: (x: unknown) => unknown, rej: (e: unknown) => unknown) => {
                        inFlight++;
                        tables.add(table);
                        most = Math.max(most, inFlight);
                        return (v as (a: unknown, b: unknown) => unknown).call(target,
                            (x: unknown) => new Promise((r) => setTimeout(r, 2)).then(() => { inFlight--; return res(x); }),
                            (e: unknown) => { inFlight--; return rej(e); });
                    };
                }
                return typeof v === 'function' ? (...a: unknown[]) => wrap((v as (...x: unknown[]) => unknown).apply(target, a), table) : v;
            },
        });
        const cases = [
            ['booking', 'mine', BANDB_VIEWERS.member], ['booking', 'org', BANDB_VIEWERS.admin],
            ['loan', 'mine', BANDB_VIEWERS.member], ['loan', 'org', BANDB_VIEWERS.admin],
            ['run', 'mine', BANDB_VIEWERS.sponsorProbation], ['run', 'mine', BANDB_VIEWERS.member], ['run', 'org', BANDB_VIEWERS.admin], ['run', 'org', BANDB_VIEWERS.member],
        ] as const;
        for (const [kind, scope, viewer] of cases) {
            const world = bandBWorld();
            most = 0;
            hp.fake = { from: (t: string) => wrap(world.supabase.from(t), t) };
            const a = await runWeek({
                organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds: [kind], also: [],
                maps: await liveGateMaps(), nowMs: NOW,
            });
            hp.fake = null;
            expect(a.groups.map((g) => [g.kind, g.state]), `${kind}/${scope}`).toEqual([[kind, 'server']]);
            expect(a.groups[0].rows.length, `${kind}/${scope}`).toBeGreaterThan(0);
            expect(most, `${kind}/${scope}`).toBe(1);
        }
        // The booking's operation was named through the gate's two reads, one after the other.
        expect(tables.has('operations') && tables.has('operation_limiting_markers')).toBe(true);
    });
});

describe('interview, onboarding and milestone: each read SEQUENCED, so the kind never weighs more than its one slot', () => {
    it('in Mine and The org no two of their statements are ever in flight at once, the seat gate and the opening among them', async () => {
        let inFlight = 0;
        let most = 0;
        const tables = new Set<string>();
        const wrap = (b: unknown, table: string): unknown => new Proxy(b as object, {
            get(target, prop) {
                const v = Reflect.get(target, prop);
                if (prop === 'then' && typeof v === 'function') {
                    return (res: (x: unknown) => unknown, rej: (e: unknown) => unknown) => {
                        inFlight++;
                        tables.add(table);
                        most = Math.max(most, inFlight);
                        return (v as (a: unknown, b: unknown) => unknown).call(target,
                            (x: unknown) => new Promise((r) => setTimeout(r, 2)).then(() => { inFlight--; return res(x); }),
                            (e: unknown) => { inFlight--; return rej(e); });
                    };
                }
                return typeof v === 'function' ? (...a: unknown[]) => wrap((v as (...x: unknown[]) => unknown).apply(target, a), table) : v;
            },
        });
        const cases = [
            ['interview', 'mine', BANDB_VIEWERS.member], ['interview', 'mine', BANDB_VIEWERS.sponsorProbation], ['interview', 'org', BANDB_VIEWERS.recruiter],
            ['onboarding', 'mine', BANDB_VIEWERS.member], ['onboarding', 'mine', BANDB_VIEWERS.sponsorProbation], ['onboarding', 'org', BANDB_VIEWERS.recruiter],
            ['milestone', 'mine', BANDB_VIEWERS.member], ['milestone', 'org', BANDB_VIEWERS.admin],
        ] as const;
        for (const [kind, scope, viewer] of cases) {
            const world = bandBWorld();
            most = 0;
            hp.fake = { from: (t: string) => wrap(world.supabase.from(t), t) };
            const a = await runWeek({
                organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds: [kind], also: [],
                maps: await liveGateMaps(), nowMs: NOW,
            });
            hp.fake = null;
            expect(a.groups.map((g) => [g.kind, g.state]), `${kind}/${scope}`).toEqual([[kind, 'server']]);
            expect(a.groups[0].rows.length, `${kind}/${scope}`).toBeGreaterThan(0);
            expect(most, `${kind}/${scope}`).toBe(1);
        }
        // The seats were read through the seat's gate (the access list and the statements) and the opening named.
        for (const t of ['hr_case_access', 'hr_application_logs', 'hr_job_postings', 'role_permissions']) expect(tables.has(t), t).toBe(true);
    });
});
