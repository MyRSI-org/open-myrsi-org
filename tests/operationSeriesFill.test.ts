import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    BRIEF, ID, ORG, SERIES, STRANGER_ORG, driver, failSelect, hoursAhead, instanceId, instanceRow, instancesOf, opRow, resetWorld, seedGateRows, seriesPayload,
    seriesRow, seriesRows, theSeries, world,
} from './fixtures/opSeriesWorld';
import type { Row } from './fixtures/m02Fake';

// =============================================================================
// The fill of a repeating operation
// =============================================================================
// Over the REAL gate (listModuleOrgs), the REAL op writers and the row store. Claim first on next_make_at, keyed on (series, seq), keep 8
// ahead, build as Planning, every id asserted again, publish through the db mover, a refusal left a draft and counted, no Discord.

const h = vi.hoisted(() => ({
    discord: [] as string[],
    holdsThrows: false,
    afterPublish: null as null | ((operationId: string) => void),
    /** Once: the fill's publish is refused, after this has run (a hand move landing inside the build). */
    refusePublish: null as null | ((operationId: string) => void),
    createThrows: null as Error | null,
    beforeCreate: null as null | (() => void),
    afterHolds: null as null | (() => void),
    kicks: [] as Array<Promise<void>>,
}));

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/opAwardsWorld')).supabaseServerMock());
vi.mock('../lib/context', async () => { const w = await import('./fixtures/opAwardsWorld'); return { resolveContext: async () => w.world.ctx }; });
vi.mock('../lib/audit', async () => { const w = await import('./fixtures/opAwardsWorld'); return { securityAudit: (r: Record<string, unknown>) => { w.world.audits.push(r); }, auditLog: vi.fn() }; });
vi.mock('../lib/auth', async (io) => { const w = await import('./fixtures/opAwardsWorld'); return { ...(await io<typeof import('../lib/auth')>()), verifyToken: () => ({ userId: w.world.user?.id }), tokenIssuedAt: () => new Date(Date.now()) }; });
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined, sendPushToPermission: async () => undefined, sendPushToRoles: async () => undefined }));
vi.mock('../lib/db/notifications', async (io) => (await import('./fixtures/opAwardsWorld')).notificationsMock(await io<object>()));
vi.mock('../lib/db/users', async (io) => (await import('./fixtures/opAwardsWorld')).usersMock(await io<object>()));
vi.mock('../lib/db/common', async (io) => (await import('./fixtures/opAwardsWorld')).commonMock(await io<object>()));
vi.mock('../lib/db', async (io) => (await import('./fixtures/opAwardsWorld')).dbMock(await io<object>()));
vi.mock('../lib/db/permissionHolders', async (io) => {
    const w = await import('./fixtures/opAwardsWorld');
    return {
        ...(await io<object>()),
        userHoldsPermission: async (_org: string, id: number, perm: string) => {
            if (h.holdsThrows) throw new Error('the holder lookup could not be read');
            const u = w.world.users[id] as { permissions?: string[] } | undefined;
            const row = w.world.fake.tables.users.find((r) => r.id === id);
            const holds = !!u && !!row && !row.deleted_at && (u.permissions ?? []).includes(perm);
            h.afterHolds?.();
            return holds;
        },
    };
});
vi.mock('../lib/discord', async (io) => ({
    ...(await io<object>()),
    createGuildScheduledEvent: async () => { h.discord.push('create_event'); return { eventId: 'e1' }; },
    updateGuildScheduledEvent: async () => { h.discord.push('update_event'); return { ok: true }; },
    deleteGuildScheduledEvent: async () => { h.discord.push('delete_event'); return { ok: true }; },
    postOperationAnnouncementEmbed: async () => { h.discord.push('post_announcement'); return { messageId: 'm1' }; },
    editOperationAnnouncementEmbed: async () => { h.discord.push('edit_announcement'); return { ok: true }; },
    deleteDiscordChannelMessage: async () => { h.discord.push('delete_message'); return { ok: true }; },
}));
vi.mock('../lib/db/ops', async (io) => {
    const actual = await io<typeof import('../lib/db/ops')>();
    return {
        ...actual,
        createOperation: async (...a: Parameters<typeof actual.createOperation>) => {
            h.beforeCreate?.();
            if (h.createThrows) throw h.createThrows;
            return actual.createOperation(...a);
        },
        moveOperationStatus: async (...a: Parameters<typeof actual.moveOperationStatus>) => {
            if (h.refusePublish && a[0].to === 'Scheduled') {
                const hook = h.refusePublish;
                h.refusePublish = null;
                hook(a[0].operationId);
                throw new Error('the publish was refused');
            }
            const r = await actual.moveOperationStatus(...a);
            h.afterPublish?.(a[0].operationId);
            return r;
        },
    };
});

// A fill started after an answer runs on: each test waits for its own, so none of it lands in the next test's world.
vi.mock('../lib/db/sweeps/operationSeriesFill', async (io) => {
    const actual = await io<typeof import('../lib/db/sweeps/operationSeriesFill')>();
    return {
        ...actual,
        fillSeriesSoon: (...a: Parameters<typeof actual.fillSeriesSoon>) => {
            const run = actual.fillSeriesSoon(...a);
            h.kicks.push(run);
            return run;
        },
    };
});

const services = (await import('../api/services')).default;
const query = (await import('../api/query')).default;
const { perUserActionLimiter } = await import('../api/services');
const { cache } = await import('../lib/cache');
const { runOperationSeriesFill, fillSeriesSoon, SERIES_FILL_CAP } = await import('../lib/db/sweeps/operationSeriesFill');
const { CRON_JOBS } = await import('../lib/cronJobs');
const { withCronLease } = await import('../lib/cronLock');
const { SERIES_AHEAD, seriesOccurrence } = await import('../lib/opSeries');
const { as, read } = driver(services as never, query as never);
const markersOn = (id: unknown) => world.fake.tables.operation_limiting_markers.filter((m) => m.operation_id === id).map((m) => m.marker_id);

const signals = () => world.broadcasts.filter((b) => b.event === 'operation_update');
const sweepLines = () => (world.fake.tables.sweep_actions ?? []) as Row[];

/** A series whose first instance is seeded, due now. Tomorrow's date, so every made instance is ahead. */
function seedDue(over: Row = {}): void {
    world.fake.tables.operation_series = [seriesRow(over)];
    world.fake.tables.operations.push(instanceRow(1, { scheduled_start: hoursAhead(24), scheduled_end: hoursAhead(26), series_seq: 1 }));
}

beforeEach(() => {
    resetWorld();
    cache.clear();
    perUserActionLimiter._reset();
    seedGateRows();
    world.fake.tables.operation_series = [];
    world.fake.tables.sweep_actions = [];
    h.discord = [];
    h.holdsThrows = false;
    h.afterPublish = null;
    h.refusePublish = null;
    h.createThrows = null;
    h.beforeCreate = null;
    h.afterHolds = null;
    h.kicks = [];
});

afterEach(async () => { await Promise.all(h.kicks); });

describe('keep 8 ahead', () => {
    it('it fills the horizon through the op\'s own writers: published, owned by the creator, the rule\'s times, its phases and seats', async () => {
        seedDue();
        const r = await runOperationSeriesFill();
        expect(r).toMatchObject({ orgs: expect.any(Number), series: 1, made: 7, drafted: 0, halted: 0, failed: false });
        const all = instancesOf();
        expect(all).toHaveLength(SERIES_AHEAD);
        expect(all.map((o) => o.series_seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
        const made = all[1];
        expect(made).toMatchObject({
            organization_id: ORG, status: 'Scheduled', owner_id: ID.cmdr, name: 'Medical drill', type: 'PvE', description: 'Drill the triage.', situation: 'A quiet week.',
            roe: 'Hold fire.', location_text: 'Area18', clearance_level: 0, is_special: false, max_participants: 12, series_id: SERIES,
        });
        const payload = theSeries().payload as { firstDate: string };
        const rule = { everyWeeks: 1 as const, weekday: 0, localTime: '20:00', timeZone: 'UTC', durationMinutes: 120, occurrences: 8, firstDate: payload.firstDate };
        expect(made.scheduled_start).toBe(seriesOccurrence(rule, 2)?.startIso);
        expect(made.scheduled_end).toBe(seriesOccurrence(rule, 2)?.endIso);
        // Its own roster row, its phases and tasks, its elements and seats, its reminders: not copied rows.
        expect(world.fake.tables.operation_participants.filter((p) => p.operation_id === made.id).map((p) => p.user_id)).toEqual([ID.cmdr]);
        expect(world.fake.tables.operation_phases.filter((p) => p.operation_id === made.id).map((p) => p.name)).toEqual(['Muster']);
        expect(world.fake.tables.operation_ship_slots.filter((s) => s.operation_id === made.id).map((s) => s.label)).toEqual(['Rescue 1', 'Medic']);
        expect((world.fake.tables.operation_reminders ?? []).some((x) => x.operation_id === made.id)).toBe(true);
        expect(theSeries()).toMatchObject({ made: 8, next_make_at: null });
    });

    it('it stops at the horizon, and picks up again when one passes', async () => {
        seedDue({ occurrences: 12 });
        await runOperationSeriesFill();
        expect(instancesOf()).toHaveLength(8);
        expect(theSeries().made).toBe(8);
        // The clock is the soonest instance's start: when the horizon next opens.
        expect(theSeries().next_make_at).toBe(new Date(Date.parse(String(instancesOf()[0].scheduled_start))).toISOString());
        // The first one starts: one more is made.
        const first = instancesOf()[0];
        first.status = 'Active';
        first.active_start_time = hoursAhead(-1);
        theSeries().next_make_at = hoursAhead(-1);
        const r = await runOperationSeriesFill();
        expect(r.made).toBe(1);
        expect(instancesOf().map((o) => o.series_seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    });

    it('a detached instance is still ahead; a deleted one is not made again', async () => {
        seedDue({ occurrences: 12, made: 8 });
        for (const n of [2, 3, 4, 5, 6, 7, 8]) world.fake.tables.operations.push(instanceRow(n, { series_detached_at: n === 2 ? hoursAhead(-1) : null }));
        // Instance 3 is deleted by hand: the fill keeps 8 ahead with the next seq, and 3 stays gone.
        world.fake.tables.operations = world.fake.tables.operations.filter((o) => o.id !== instanceId(3));
        const r = await runOperationSeriesFill();
        expect(r.made).toBe(1);
        expect(instancesOf().map((o) => o.series_seq)).toEqual([1, 2, 4, 5, 6, 7, 8, 9]);
    });

    it('a date that passed while the fill stood still is gone: nothing is made in the past', async () => {
        const firstDate = new Date(Date.now() - 21 * 86_400_000).toISOString().slice(0, 10);
        world.fake.tables.operation_series = [seriesRow({ made: 1, occurrences: 6, payload: seriesPayload({ firstDate }) })];
        const r = await runOperationSeriesFill();
        expect(r.failed).toBe(false);
        const now = Date.now();
        for (const o of instancesOf()) expect(Date.parse(String(o.scheduled_start)), String(o.series_seq)).toBeGreaterThan(now);
        expect(instancesOf().length).toBeGreaterThanOrEqual(1);
        expect(theSeries().made).toBe(6);
    });

    it('a stopped series, a spent one and one not yet due are left alone', async () => {
        world.fake.tables.operation_series = [
            seriesRow({ id: 'ee000000-0000-4000-8000-0000000000a1', stopped_at: hoursAhead(-1) }),
            seriesRow({ id: 'ee000000-0000-4000-8000-0000000000a2', next_make_at: null, made: 8 }),
            seriesRow({ id: 'ee000000-0000-4000-8000-0000000000a3', next_make_at: hoursAhead(5) }),
        ];
        const r = await runOperationSeriesFill();
        expect(r.series).toBe(0);
        expect(world.fake.tables.operations.filter((o) => o.series_id)).toEqual([]);
    });

    it('at most 50 series a tick: the rest wait for the next', async () => {
        const total = SERIES_FILL_CAP + 3;
        world.fake.tables.operation_series = Array.from({ length: total }, (_, i) => seriesRow({
            id: `ee000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, occurrences: 2, made: 1, next_make_at: hoursAhead(-(i + 1)),
            payload: seriesPayload({ elements: [], phases: [] }),
        }));
        const r = await runOperationSeriesFill();
        expect(r.series).toBe(SERIES_FILL_CAP);
        expect(seriesRows().filter((s) => s.made === 2)).toHaveLength(SERIES_FILL_CAP);
        const again = await runOperationSeriesFill();
        expect(again.series).toBe(3);
    }, 60_000);
});

describe('idempotent: claimed first, keyed on (series, seq)', () => {
    it('a re-run makes nothing: the clock moved', async () => {
        seedDue();
        await runOperationSeriesFill();
        const after = instancesOf().length;
        const r = await runOperationSeriesFill();
        expect(r.made).toBe(0);
        expect(r.series).toBe(0);
        expect(instancesOf()).toHaveLength(after);
    });

    it('a run that died part way: the key that exists is passed over, never made twice, and the rest are made', async () => {
        seedDue();
        // A run made seq 2 and 3 and never wrote its clock.
        world.fake.tables.operations.push(instanceRow(2), instanceRow(3));
        theSeries().next_make_at = hoursAhead(-1);
        const r = await runOperationSeriesFill();
        expect(r.failed).toBe(false);
        expect(instancesOf().map((o) => o.series_seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
        expect(new Set(instancesOf().map((o) => `${String(o.series_seq)}`)).size).toBe(8);
        // A key the horizon read did not see (a draft moved outside it) is met at the insert: the 23505 passes it over.
        theSeries().made = 1;
        theSeries().next_make_at = hoursAhead(-1);
        for (const o of instancesOf()) o.status = 'Concluded';
        const again = await runOperationSeriesFill();
        expect(again.failed).toBe(false);
        expect(instancesOf()).toHaveLength(8);
        expect(theSeries().made).toBe(8);
    });

    it('the lease fails open, so two replicas run one tick: each series is built by one of them', async () => {
        seedDue();
        const [a, b] = await Promise.all([runOperationSeriesFill(), runOperationSeriesFill()]);
        expect(a.made + b.made).toBe(7);
        expect(a.series + b.series).toBe(1);
        expect(instancesOf()).toHaveLength(8);
    });

    it('a series\' own first fill and the tick racing it make one set', async () => {
        seedDue();
        await Promise.all([fillSeriesSoon(ORG, SERIES), runOperationSeriesFill()]);
        expect(instancesOf()).toHaveLength(8);
    });

    it('the first fill of a series not due, or already stopped, does nothing', async () => {
        seedDue({ next_make_at: hoursAhead(5) });
        await fillSeriesSoon(ORG, SERIES);
        expect(instancesOf()).toHaveLength(1);
        Object.assign(theSeries(), { next_make_at: hoursAhead(-1), stopped_at: hoursAhead(-1) });
        await fillSeriesSoon(ORG, SERIES);
        expect(instancesOf()).toHaveLength(1);
    });

    it('it runs under its lease: another holder means no run', async () => {
        seedDue();
        world.fake.client.rpc = (async (fn: string) => ({ data: fn === 'try_acquire_cron_lock' ? false : null, error: null })) as never;
        let ran = false;
        await withCronLease('operation_series_fill', CRON_JOBS.operation_series_fill.holdSeconds, async () => { ran = true; await runOperationSeriesFill(); });
        expect(ran).toBe(false);
        expect(instancesOf()).toHaveLength(1);
    });

    it('a claim it could not make builds nothing', async () => {
        seedDue();
        world.fake.faults['operation_series:update'] = { code: 'XX000', message: 'no' };
        await runOperationSeriesFill();
        expect(instancesOf()).toHaveLength(1);
    });
});

describe('who it skips', () => {
    it('an org with Operations off', async () => {
        seedDue();
        (world.fake.tables.organizations.find((o) => o.id === ORG) as Row).features = { operations: { enabled: false } };
        const r = await runOperationSeriesFill();
        expect(r.series).toBe(0);
        expect(instancesOf()).toHaveLength(1);
        expect(typeof theSeries().next_make_at).toBe('string');
    });

    it('an org locked over its member cap, and a suspended one', async () => {
        seedDue();
        const org = world.fake.tables.organizations.find((o) => o.id === ORG) as Row;
        org.member_count = 500;
        org.over_cap_grace_until = hoursAhead(-1);
        expect((await runOperationSeriesFill()).series).toBe(0);
        org.member_count = 3;
        org.suspended_at = hoursAhead(-1);
        expect((await runOperationSeriesFill()).series).toBe(0);
        expect(instancesOf()).toHaveLength(1);
    });

    it('nothing at all when the orgs cannot be judged', async () => {
        seedDue();
        world.fake.faults['organizations:select'] = { code: 'XX000', message: 'no' };
        const r = await runOperationSeriesFill();
        expect(r).toMatchObject({ failed: true, series: 0 });
        expect(instancesOf()).toHaveLength(1);
    });

    it('it stops starting work before its hold runs out: an org not reached says so in the log', async () => {
        seedDue();
        const r = await runOperationSeriesFill({ stopAtMs: Date.now() - 1 });
        expect(r.deferred).toBe(true);
        expect(instancesOf()).toHaveLength(1);
        expect(sweepLines().map((l) => [l.organization_id, l.outcome])).toContainEqual([ORG, 'deferred']);
    });

    it('and between series, not only between orgs: the hold running out mid-org starts no more of them', async () => {
        const second = 'ee000000-0000-4000-8000-0000000000c2';
        world.fake.tables.operation_series = [
            seriesRow({ occurrences: 2, next_make_at: hoursAhead(-2) }),
            seriesRow({ id: second, occurrences: 2, next_make_at: hoursAhead(-1) }),
        ];
        const real = Date.now.bind(Date);
        const spy = vi.spyOn(Date, 'now');
        h.afterPublish = () => { spy.mockImplementation(() => real() + 3_600_000); };
        try {
            const r = await runOperationSeriesFill({ stopAtMs: real() + 60_000 });
            expect(r).toMatchObject({ series: 1, deferred: true });
            expect(instancesOf(SERIES)).toHaveLength(1);
            expect(instancesOf(second)).toHaveLength(0);
        } finally {
            spy.mockRestore();
        }
    });

    it('another org\'s series is built in that org', async () => {
        world.fake.tables.operation_series = [seriesRow({ id: 'ee000000-0000-4000-8000-0000000000b1', organization_id: STRANGER_ORG, created_by: ID.stranger, occurrences: 2 })];
        (world.users[ID.stranger].permissions as string[]).push('operations:manage');
        await runOperationSeriesFill();
        const made = instancesOf('ee000000-0000-4000-8000-0000000000b1');
        expect(made.length).toBeGreaterThan(0);
        for (const o of made) expect(o.organization_id).toBe(STRANGER_ORG);
    });
});

describe('a refusal leaves a draft, counted', () => {
    it('a refused publish stays a draft, is counted on the series and in the, and is not tried again', async () => {
        seedDue({ payload: seriesPayload({ brief: { ...BRIEF, commsPlan: [] } }) });
        const r = await runOperationSeriesFill();
        expect(r).toMatchObject({ made: 0, drafted: 7, failed: false });
        const drafts = instancesOf().filter((o) => o.series_seq !== 1);
        expect(drafts).toHaveLength(7);
        for (const o of drafts) expect(o.status).toBe('Planning');
        expect(sweepLines()).toEqual([expect.objectContaining({ organization_id: ORG, job: 'operation_series_fill', subject: 'operation_series_draft', outcome: 'flagged', count: 7 })]);
        // The series counts them on its read to staff: the live count of drafts (tests/operationSeries).
        expect(theSeries().made).toBe(8);
        const again = await runOperationSeriesFill();
        expect(again.drafted).toBe(0);
    });

    it('a marker since deleted leaves the instance a draft: never published with fewer markers than the series asked', async () => {
        seedDue({ payload: seriesPayload({ brief: { ...BRIEF, markerIds: [999] } }) });
        const r = await runOperationSeriesFill();
        expect(r).toMatchObject({ made: 0, drafted: 7 });
        const made = instancesOf().filter((o) => o.series_seq !== 1);
        for (const o of made) expect(o.status).toBe('Planning');
        expect(world.fake.tables.operation_limiting_markers.filter((m) => m.marker_id === 999)).toEqual([]);
    });

    it('a unit since gone: the draft still holds the series\' markers, so a hand publish keeps them', async () => {
        world.fake.tables.units = [];
        seedDue({ occurrences: 2, payload: seriesPayload({ brief: { ...BRIEF, unitId: 777, markerIds: [7] } }) });
        const r = await runOperationSeriesFill();
        expect(r).toMatchObject({ made: 0, drafted: 1 });
        const made = instancesOf()[1];
        expect(made.status).toBe('Planning');
        expect(markersOn(made.id)).toEqual([7]);

        const pub = await as(ID.cmdr, 'operation:update_status', { operationId: made.id, status: 'Scheduled' });
        expect(pub.statusCode, JSON.stringify(pub.body)).toBe(200);
        // The row store does not nest: this is what the read's embed gets from the marker table.
        made.limiting_markers = markersOn(made.id).map((id) => ({ marker: { id } }));
        const res = await read(ID.member, { subset: 'operations' });
        const body = res.body as { operations?: Row[]; data?: { operations?: Row[] } };
        expect((body.operations ?? body.data?.operations ?? []).find((o) => o.id === made.id)).toBeUndefined();
    });

    it('one marker gone beside a live one: the live one is on the held draft', async () => {
        seedDue({ occurrences: 2, payload: seriesPayload({ brief: { ...BRIEF, markerIds: [7, 999] } }) });
        const r = await runOperationSeriesFill();
        expect(r).toMatchObject({ made: 0, drafted: 1 });
        const made = instancesOf()[1];
        expect(made.status).toBe('Planning');
        expect(markersOn(made.id)).toEqual([7]);
    });

    it('a marker that could not be written holds no draft without it: nothing stays and the next tick makes it', async () => {
        seedDue({ occurrences: 2, payload: seriesPayload({ brief: { ...BRIEF, markerIds: [7] } }) });
        world.fake.faults['operation_limiting_markers:insert'] = { code: 'XX000', message: 'the marker write failed' };
        const r = await runOperationSeriesFill();
        expect(r).toMatchObject({ made: 0, drafted: 0, failed: true });
        expect(instancesOf().map((o) => o.series_seq)).toEqual([1]);
        expect(theSeries().made).toBe(1);

        delete world.fake.faults['operation_limiting_markers:insert'];
        theSeries().next_make_at = hoursAhead(-1);
        const next = await runOperationSeriesFill();
        expect(next.made).toBe(1);
        expect(markersOn(instancesOf()[1].id)).toEqual([7]);
    });

    it('markers that could not be read make nothing: "none left" is never guessed', async () => {
        seedDue({ occurrences: 2, payload: seriesPayload({ brief: { ...BRIEF, markerIds: [7] } }) });
        world.fake.faults['security_limiting_markers:select'] = { code: 'XX000', message: 'the marker read failed' };
        const r = await runOperationSeriesFill();
        expect(r).toMatchObject({ made: 0, drafted: 0, failed: true });
        expect(instancesOf().map((o) => o.series_seq)).toEqual([1]);
        expect(theSeries().made).toBe(1);
    });

    it('a foreign marker, unit or location in a payload is asserted again: refused and left a draft', async () => {
        world.fake.tables.units = [{ id: 32, organization_id: STRANGER_ORG, name: 'Theirs' }];
        world.fake.tables.locations = [{ id: 42, organization_id: STRANGER_ORG, name: 'Their base' }];
        for (const brief of [{ unitId: 32 }, { locationId: 42 }]) {
            world.fake.tables.operation_series = [seriesRow({ occurrences: 2, payload: seriesPayload({ brief: { ...BRIEF, ...brief } }) })];
            world.fake.tables.operations = world.fake.tables.operations.filter((o) => !o.series_id);
            const r = await runOperationSeriesFill();
            expect(r.drafted, JSON.stringify(brief)).toBe(1);
            const [made] = instancesOf();
            expect(made.status).toBe('Planning');
            expect(made.unit_id ?? null).toBeNull();
            expect(made.location_id ?? null).toBeNull();
        }
    });

    it('its own markers land, published; a clearance is set from the first write, never after the publish', async () => {
        const levels: unknown[] = [];
        h.afterPublish = (id) => { levels.push(opRow(id)?.clearance_level); };
        seedDue({ occurrences: 2, payload: seriesPayload({ brief: { ...BRIEF, markerIds: [7], clearanceLevel: 2 } }) });
        const r = await runOperationSeriesFill();
        expect(r.made).toBe(1);
        const made = instancesOf()[1];
        expect(made).toMatchObject({ status: 'Scheduled', clearance_level: 2 });
        expect(world.fake.tables.operation_limiting_markers.filter((m) => m.operation_id === made.id).map((m) => m.marker_id)).toEqual([7]);
        expect(levels).toEqual([2]);
        expect(signals()).toEqual([{ org: ORG, event: 'operation_update', payload: {} }]);
    });

    it('a phase tree that could not be seeded is never published short: the draft goes, nothing is consumed, and the next tick makes it whole', async () => {
        seedDue({ occurrences: 2, payload: seriesPayload({ phases: [{ name: 'Muster', tasks: [{ title: 'Check kits' }] }] }) });
        world.fake.faults['operation_phases:insert'] = { code: 'XX000', message: 'phase insert failed' };
        const r = await runOperationSeriesFill();
        expect(r).toMatchObject({ made: 0, drafted: 0, halted: 0, failed: true });
        expect(instancesOf().map((o) => o.series_seq)).toEqual([1]);
        expect(theSeries().made).toBe(1);

        delete world.fake.faults['operation_phases:insert'];
        theSeries().next_make_at = hoursAhead(-1);
        const next = await runOperationSeriesFill();
        expect(next.made).toBe(1);
        const made = instancesOf()[1];
        expect(made.status).toBe('Scheduled');
        expect((world.fake.tables.operation_phases ?? []).filter((p) => p.operation_id === made.id)).toHaveLength(1);
    });

    it('an instance that could not be made at all is not consumed: the next tick makes it', async () => {
        seedDue({ occurrences: 3 });
        // A plain Error in words, as handleSupabaseError's rethrow of a failed query is: never read as a refusal.
        h.createThrows = new Error('Failed to create operation');
        const r = await runOperationSeriesFill();
        expect(r).toMatchObject({ made: 0, halted: 0, failed: true });
        expect(theSeries().made).toBe(1);
        expect(sweepLines()).toEqual([expect.objectContaining({ subject: 'operation_series', outcome: 'failed' })]);
        expect(Date.parse(String(theSeries().next_make_at))).toBeGreaterThan(Date.now());
        h.createThrows = null;
        theSeries().next_make_at = hoursAhead(-1);
        const next = await runOperationSeriesFill();
        expect(next.made).toBe(2);
        expect(theSeries().made).toBe(3);
    });

    it('a payload out of shape makes nothing, counted, and never throws', async () => {
        seedDue({ payload: { nope: true } });
        const r = await runOperationSeriesFill();
        expect(r).toMatchObject({ failed: true, made: 0 });
        expect(instancesOf()).toHaveLength(1);
    });
});

describe('a payload the create refuses before any row: refused on every tick, so it stops and says so', () => {
    const REFUSED_PLAN = { brief: { ...BRIEF, commsPlan: [{ label: 'Old net', provider: 'ventrilo' }] } };
    const staffRead = async () => {
        (opRow(instanceId(1)) as Row).series = { ...theSeries() };
        const body = (await read(ID.cmdr, { subset: 'operations' })).body as { operations?: Row[]; data?: { operations?: Row[] } };
        return (body.operations ?? body.data?.operations ?? []).find((o) => o.id === instanceId(1)) as { series: { fillStopped: boolean } };
    };

    it('a stored net it no longer takes: nothing made, the clock NULL, the series not stopped, one line, one signal, and the read says it', async () => {
        seedDue({ payload: seriesPayload(REFUSED_PLAN) });
        const r = await runOperationSeriesFill();
        expect(r).toMatchObject({ made: 0, drafted: 0, halted: 1, failed: false });
        expect(instancesOf()).toHaveLength(1);
        expect(theSeries()).toMatchObject({ next_make_at: null, stopped_at: null, made: 1 });
        expect(sweepLines()).toEqual([expect.objectContaining({ subject: 'operation_series_stopped', outcome: 'flagged', count: 1 })]);
        expect(signals()).toHaveLength(1);
        expect((await staffRead()).series.fillStopped).toBe(true);
        // Nothing due: the next tick does not try it again.
        expect((await runOperationSeriesFill()).series).toBe(0);
    });

    it('a text past its bound stops it too, a link or no', async () => {
        for (const description of ['x'.repeat(4001), `${'x'.repeat(4100)} [[page:00000000-0000-4000-8000-000000000abc]]`]) {
            world.fake.tables.operations = world.fake.tables.operations.filter((o) => !o.series_id);
            seedDue({ payload: seriesPayload({ brief: { ...BRIEF, description } }) });
            expect(await runOperationSeriesFill(), description.slice(-20)).toMatchObject({ made: 0, halted: 1, failed: false });
            expect(theSeries().next_make_at).toBeNull();
        }
    });

    it('what it made before the refusal stays counted', async () => {
        seedDue({ occurrences: 4, payload: seriesPayload(REFUSED_PLAN) });
        // The first date passed while the fill stood still: the count moves on, and the halt writes it.
        theSeries().payload = seriesPayload({ ...REFUSED_PLAN, firstDate: hoursAhead(-24 * 7 - 24).slice(0, 10) });
        await runOperationSeriesFill();
        expect(theSeries().next_make_at).toBeNull();
        expect(Number(theSeries().made)).toBeGreaterThan(1);
    });

    it('an edit starts it again, and the next one is made from the new order', async () => {
        seedDue({ payload: seriesPayload(REFUSED_PLAN) });
        await runOperationSeriesFill();
        const res = await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(1), rev: 1, updates: { commsPlan: [{ label: 'Command' }] } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        await vi.waitFor(() => { expect(instancesOf()).toHaveLength(8); });
        expect((await staffRead()).series.fillStopped).toBe(false);
    });

    it('an edit that lands during the build is not stopped by what the run read: the next tick tries the new order', async () => {
        seedDue({ payload: seriesPayload(REFUSED_PLAN) });
        h.beforeCreate = () => { Object.assign(theSeries(), { rev: 2, payload: seriesPayload() }); };
        const r = await runOperationSeriesFill();
        expect(r).toMatchObject({ made: 0, halted: 0, failed: true });
        expect(Date.parse(String(theSeries().next_make_at))).toBeGreaterThan(Date.now());
        h.beforeCreate = null;
        theSeries().next_make_at = hoursAhead(-1);
        expect((await runOperationSeriesFill()).made).toBe(7);
    });
});

describe('the creator owns what is made', () => {
    it('a creator departed stops it: nothing made, the clock NULL, the series not stopped, and one line', async () => {
        seedDue();
        (world.fake.tables.users.find((u) => u.id === ID.cmdr) as Row).deleted_at = hoursAhead(-1);
        const r = await runOperationSeriesFill();
        expect(r).toMatchObject({ made: 0, halted: 1 });
        expect(instancesOf()).toHaveLength(1);
        expect(theSeries().next_make_at).toBeNull();
        expect(theSeries().stopped_at).toBeNull();
        expect(sweepLines()).toEqual([expect.objectContaining({ subject: 'operation_series_stopped', outcome: 'flagged', count: 1 })]);
    });

    it('a creator demoted stops it too; a creator the row lost (member gone) as well', async () => {
        seedDue();
        world.users[ID.cmdr].permissions = ['operations:view'];
        expect((await runOperationSeriesFill()).halted).toBe(1);
        expect(theSeries().next_make_at).toBeNull();

        theSeries().next_make_at = hoursAhead(-1);
        theSeries().created_by = null;
        expect((await runOperationSeriesFill()).halted).toBe(1);
        expect(instancesOf()).toHaveLength(1);
    });

    it('a read that cannot tell stops nothing: the next tick looks again', async () => {
        seedDue();
        h.holdsThrows = true;
        const r = await runOperationSeriesFill();
        expect(r).toMatchObject({ halted: 0, failed: true, made: 0 });
        expect(typeof theSeries().next_make_at).toBe('string');
        expect(Date.parse(String(theSeries().next_make_at))).toBeGreaterThan(Date.now());
    });

    it('a take-over landing after the creator was judged keeps its clock: the halt is only for the order the run read', async () => {
        seedDue();
        world.users[ID.cmdr].permissions = ['operations:view'];
        const theirs = hoursAhead(2);
        h.afterHolds = () => { h.afterHolds = null; Object.assign(theSeries(), { rev: 2, created_by: ID.managerNoAward, next_make_at: theirs }); };
        const r = await runOperationSeriesFill();
        expect(r).toMatchObject({ made: 0, halted: 0 });
        expect(theSeries()).toMatchObject({ rev: 2, created_by: ID.managerNoAward, next_make_at: theirs, stopped_at: null });
        expect(sweepLines()).toEqual([]);
    });

    it('someone with the permission takes it over by editing it, and the fill runs again as them', async () => {
        seedDue();
        world.users[ID.cmdr].permissions = ['operations:view'];
        await runOperationSeriesFill();
        expect(theSeries().next_make_at).toBeNull();
        // Instance 1 is in the plan class: the next one's order is what an edit opens.
        const res = await as(ID.managerNoAward, 'operation:update_series', { operationId: instanceId(1), rev: 1, updates: { description: 'Under new command.' } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(theSeries().created_by).toBe(ID.managerNoAward);
        await vi.waitFor(() => { expect(instancesOf()).toHaveLength(8); });
        const made = instancesOf()[1];
        expect(made).toMatchObject({ owner_id: ID.managerNoAward, description: 'Under new command.', status: 'Scheduled' });
    });
});

describe('quiet, and no Discord', () => {
    it('a made instance posts nothing and makes no scheduled event, whatever the op it started from had', async () => {
        seedDue({ payload: seriesPayload({ discord_announcement_channel_id: '999', postDiscordAnnouncement: true }) });
        (opRow(instanceId(1)) as Row).discord_announcement_channel_id = '999';
        const r = await runOperationSeriesFill();
        expect(r.made).toBe(7);
        expect(h.discord).toEqual([]);
        for (const o of instancesOf().filter((x) => x.series_seq !== 1)) {
            expect(o.discord_announcement_channel_id ?? null, String(o.series_seq)).toBeNull();
            expect(o.discord_announcement_message_id ?? null).toBeNull();
            expect(o.discord_start_notice).toBe(false);
        }
    });

    it('one signal a series a tick: id-less, so every list re-reads, and none per instance', async () => {
        seedDue();
        await runOperationSeriesFill();
        expect(signals()).toEqual([{ org: ORG, event: 'operation_update', payload: {} }]);
    });

    it('nobody is told: its own reminders are its notice', async () => {
        seedDue();
        await runOperationSeriesFill();
        expect(world.notifies).toEqual([]);
    });
});

describe('a series edit or a stop during a build', () => {
    it('a stop that lands during the build takes the new instance back through the delete path, and the series makes no more', async () => {
        seedDue();
        let once = true;
        h.afterPublish = () => {
            if (!once) return;
            once = false;
            theSeries().stopped_at = hoursAhead(0);
        };
        const r = await runOperationSeriesFill();
        expect(instancesOf().map((o) => o.series_seq)).toEqual([1]);
        expect(r.made).toBe(0);
    });

    it('an edit that lands during the build reaches the instance through the writer: the next one is at the raised clearance', async () => {
        seedDue();
        let once = true;
        h.afterPublish = () => {
            if (!once) return;
            once = false;
            Object.assign(theSeries(), { rev: 2, payload: seriesPayload({ brief: { ...BRIEF, clearanceLevel: 4, description: 'Raised.' } }) });
        };
        await runOperationSeriesFill();
        const first = instancesOf()[1];
        expect(first).toMatchObject({ clearance_level: 4, description: 'Raised.', status: 'Scheduled' });
    });

    it('a hand raise on the instance just made is never lowered by an edit landing in the same build: it keeps its clearance, published', async () => {
        seedDue({ occurrences: 2 });
        let once = true;
        h.afterPublish = (operationId) => {
            if (!once) return;
            once = false;
            Object.assign(world.fake.tables.operations.find((o) => o.id === operationId) as Row, { clearance_level: 3, series_detached_at: hoursAhead(0) });
            Object.assign(theSeries(), { rev: 2, payload: seriesPayload({ brief: { ...BRIEF, clearanceLevel: 0, description: 'Lowered.' } }) });
        };
        await runOperationSeriesFill();
        expect(instancesOf()[1]).toMatchObject({ clearance_level: 3, status: 'Scheduled' });
        expect(instancesOf()[1].series_detached_at).toBeTruthy();
        expect(instancesOf()[1].description).not.toBe('Lowered.');
    });

    it('an edit the instance cannot take sends it back to a draft: never left published below a raised clearance', async () => {
        seedDue({ occurrences: 2 });
        let once = true;
        h.afterPublish = () => {
            if (!once) return;
            once = false;
            Object.assign(theSeries(), { rev: 2, payload: seriesPayload({ brief: { ...BRIEF, clearanceLevel: 4, markerIds: [999] } }) });
        };
        const r = await runOperationSeriesFill();
        // The clearance first, then the draft: a hand publish of it later is never below the series.
        expect(instancesOf()[1]).toMatchObject({ status: 'Planning', clearance_level: 4 });
        expect(r).toMatchObject({ made: 0, drafted: 1 });
    });

    // A unit or a marker gone since refuses the whole brief; what keeps members out still reaches the instance alone.
    it('a draft built while a raise lands takes the raise even when the unit of the series has gone, and still follows', async () => {
        seedDue({ occurrences: 2, payload: seriesPayload({ brief: { ...BRIEF, unitId: 999 } }) });
        let once = true;
        h.beforeCreate = () => {
            if (!once) return;
            once = false;
            Object.assign(theSeries(), { rev: 2, payload: seriesPayload({ brief: { ...BRIEF, unitId: 999, clearanceLevel: 4, description: 'Raised.' } }) });
        };
        await runOperationSeriesFill();
        const made = instancesOf()[1];
        expect(made).toMatchObject({ status: 'Planning', clearance_level: 4 });
        expect(made.series_detached_at ?? null).toBeNull();
        // Only what keeps members out: the rest of a held draft is fixed by hand.
        expect(made.description).not.toBe('Raised.');
    });

    it('a published instance that cannot take the whole edit takes the raise first, then goes back to a draft', async () => {
        seedDue({ occurrences: 2 });
        let once = true;
        h.afterPublish = () => {
            if (!once) return;
            once = false;
            Object.assign(theSeries(), { rev: 2, payload: seriesPayload({ brief: { ...BRIEF, unitId: 999, clearanceLevel: 4 } }) });
        };
        const r = await runOperationSeriesFill();
        expect(instancesOf()[1]).toMatchObject({ status: 'Planning', clearance_level: 4 });
        expect(instancesOf()[1].series_detached_at ?? null).toBeNull();
        expect(r).toMatchObject({ made: 0, drafted: 1 });
    });

    it('a series holding a deleted marker: a clearance-only raise still reaches the draft, with the markers left', async () => {
        seedDue({ occurrences: 2, payload: seriesPayload({ brief: { ...BRIEF, markerIds: [7, 999] } }) });
        let once = true;
        h.beforeCreate = () => {
            if (!once) return;
            once = false;
            Object.assign(theSeries(), { rev: 2, payload: seriesPayload({ brief: { ...BRIEF, markerIds: [7, 999], clearanceLevel: 4 } }) });
        };
        await runOperationSeriesFill();
        const made = instancesOf()[1];
        expect(made).toMatchObject({ status: 'Planning', clearance_level: 4 });
        expect(markersOn(made.id)).toEqual([7]);
        expect(made.series_detached_at ?? null).toBeNull();
    });

    it('markers that cannot be read for the reach: the clearance alone, and a published one goes back to a draft', async () => {
        seedDue({ occurrences: 2 });
        let once = true;
        h.afterPublish = () => {
            if (!once) return;
            once = false;
            Object.assign(theSeries(), { rev: 2, payload: seriesPayload({ brief: { ...BRIEF, markerIds: [7], clearanceLevel: 4 } }) });
            world.fake.faults['security_limiting_markers:select'] = { code: 'XX000', message: 'the marker read failed' };
        };
        await runOperationSeriesFill();
        delete world.fake.faults['security_limiting_markers:select'];
        expect(instancesOf()[1]).toMatchObject({ status: 'Planning', clearance_level: 4 });
    });

    // A status moved by hand is not a detach: the instance still follows, so the raise reaches it at the status it has now.
    const raiseTo4 = (over: Row = {}) => Object.assign(theSeries(), { rev: 2, payload: seriesPayload({ brief: { ...BRIEF, clearanceLevel: 4, description: 'Raised.', ...over } }) });
    const handMove = (operationId: string, status: string) => Object.assign(world.fake.tables.operations.find((o) => o.id === operationId) as Row, { status });

    it('a held draft published by hand while a raise lands is never left published below the series: it takes the raise, published', async () => {
        seedDue({ occurrences: 2 });
        h.refusePublish = (operationId) => { handMove(operationId, 'Scheduled'); raiseTo4(); };
        await runOperationSeriesFill();
        const made = instancesOf()[1];
        expect(made).toMatchObject({ status: 'Scheduled', clearance_level: 4 });
        expect(made.series_detached_at ?? null).toBeNull();
        // Only what keeps members out: the rest of the edit is not written over a hand move.
        expect(made.description).not.toBe('Raised.');
    });

    it('a published instance taken back to a draft by hand while a raise lands takes the raise as a draft, so a hand publish keeps it', async () => {
        seedDue({ occurrences: 2 });
        let once = true;
        h.afterPublish = (operationId) => {
            if (!once) return;
            once = false;
            handMove(operationId, 'Planning');
            raiseTo4();
        };
        await runOperationSeriesFill();
        expect(instancesOf()[1]).toMatchObject({ status: 'Planning', clearance_level: 4 });
        expect(instancesOf()[1].series_detached_at ?? null).toBeNull();
    });

    it('one published by hand that cannot take the raise goes back to a draft', async () => {
        seedDue({ occurrences: 2 });
        h.refusePublish = (operationId) => { handMove(operationId, 'Scheduled'); raiseTo4({ markerIds: [999] }); };
        await runOperationSeriesFill();
        expect(instancesOf()[1]).toMatchObject({ status: 'Planning', clearance_level: 4 });
    });

    it('one taken back to a draft by hand while a raise lands on a series holding a deleted marker still takes the raise', async () => {
        seedDue({ occurrences: 2 });
        let once = true;
        h.afterPublish = (operationId) => {
            if (!once) return;
            once = false;
            handMove(operationId, 'Planning');
            raiseTo4({ markerIds: [7, 999] });
        };
        await runOperationSeriesFill();
        const made = instancesOf()[1];
        expect(made).toMatchObject({ status: 'Planning', clearance_level: 4 });
        expect(markersOn(made.id)).toEqual([7]);
        expect(made.series_detached_at ?? null).toBeNull();
    });

    it('one moved by hand whose state then cannot be read goes back to a draft rather than guess', async () => {
        seedDue({ occurrences: 2 });
        h.refusePublish = (operationId) => {
            handMove(operationId, 'Scheduled');
            raiseTo4();
            failSelect('operations', 'status, active_start_time, series_detached_at');
        };
        await runOperationSeriesFill();
        expect(instancesOf()[1]).toMatchObject({ status: 'Planning', clearance_level: 0 });
    });
});

describe('the clock of its zone, through the fill', () => {
    it('Tuesday 20:00 in London across the autumn change: 19:00 UTC, then 20:00 UTC', async () => {
        const nowMs = Date.parse('2026-10-20T12:00:00.000Z');
        world.fake.tables.operation_series = [seriesRow({
            time_zone: 'Europe/London', every_weeks: 1, weekday: 2, local_time: '20:00:00', occurrences: 3, made: 0, next_make_at: '2026-10-20T00:00:00.000Z',
            payload: seriesPayload({ firstDate: '2026-10-20', elements: [{ label: 'Rescue 1' }] }),
        })];
        const r = await runOperationSeriesFill({ nowMs, stopAtMs: Date.now() + 60_000 });
        expect(r.failed).toBe(false);
        expect(instancesOf().map((o) => [o.series_seq, o.scheduled_start, o.scheduled_end])).toEqual([
            [1, '2026-10-20T19:00:00.000Z', '2026-10-20T21:00:00.000Z'],
            [2, '2026-10-27T20:00:00.000Z', '2026-10-27T22:00:00.000Z'],
            [3, '2026-11-03T20:00:00.000Z', '2026-11-03T22:00:00.000Z'],
        ]);
    });
});

describe('a failed horizon read', () => {
    it('makes nothing rather than overfilling', async () => {
        seedDue();
        failSelect('operations', 'id, scheduled_start');
        const r = await runOperationSeriesFill();
        expect(r).toMatchObject({ made: 0, failed: true });
        expect(instancesOf()).toHaveLength(1);
    });
});
