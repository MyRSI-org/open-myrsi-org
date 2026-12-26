import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    BRIEF, ID, OP, ORG, SERIES, STRANGER_ORG, dataOf, driver, failSelect, hoursAhead, instanceId, instanceRow, instancesOf, opRow, participant, resetWorld,
    seedGateRows, seriesRow, seriesRows, theSeries, world,
} from './fixtures/opSeriesWorld';
import type { Row } from './fixtures/m02Fake';
import { THE_ORG_ID } from '../lib/installation';

// =============================================================================
// A repeating operation: make, edit, stop, detach, and who reads what
// =============================================================================
// Through the REAL dispatcher, write guard and op writers (tests/fixtures/opSeriesWorld.ts). A series edit reaches only future, unbroken
// instances, each through updateOperationDetails, never a bare UPDATE. A withheld series is simply absent from the reads.

const h = vi.hoisted(() => ({
    discord: [] as string[],
    opChannelDrops: [] as string[],
    renames: [] as Array<[string, boolean]>,
    failOn: new Map<string, Error>(),
    written: [] as Array<{ operationId: string; writerId: unknown }>,
    links: [] as Array<{ operationId: string; rows: unknown[] }>,
    planLinks: false,
    holdsThrows: false,
    beforeWrite: null as null | ((operationId: string) => void),
    beforeDelete: null as null | ((operationId: string) => void),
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
            return !!u && !!row && !row.deleted_at && (u.permissions ?? []).includes(perm);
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
vi.mock('../lib/commsBot/opChannels', async (io) => ({
    ...(await io<object>()),
    dropOpChannelBeforeRun: async (_org: string, operationId: string) => { h.opChannelDrops.push(operationId); },
    renameOpChannel: async (_org: string, operationId: string, access: boolean) => { h.renames.push([operationId, access]); return null; },
}));
// The writer stays real: this only records who it ran for, and refuses for an id a test names (a refusal no seed can produce on one instance alone).
vi.mock('../lib/db/ops', async (io) => {
    const actual = await io<typeof import('../lib/db/ops')>();
    return {
        ...actual,
        updateOperationDetails: async (...a: Parameters<typeof actual.updateOperationDetails>) => {
            h.beforeWrite?.(String(a[0]));
            const fail = h.failOn.get(String(a[0]));
            if (fail) throw fail;
            h.written.push({ operationId: String(a[0]), writerId: (a[4] as { id?: unknown } | null | undefined)?.id });
            return actual.updateOperationDetails(...a);
        },
        // A hook is "something else landed at this moment": a go-live or a hand edit, with the loop part way.
        deleteOperation: async (...a: Parameters<typeof actual.deleteOperation>) => {
            h.beforeDelete?.(String(a[0]));
            return actual.deleteOperation(...a);
        },
    };
});
// The Wiki's walk has its own suite (tests/opTextLinks.test.ts); here, that the writer asks for it and writes each instance's own rows.
vi.mock('../lib/db/opTextLinks', async (io) => {
    const actual = await io<typeof import('../lib/db/opTextLinks')>();
    return {
        ...actual,
        planOperationOrder: async (...a: Parameters<typeof actual.planOperationOrder>) => (h.planLinks
            ? { texts: a[3] as never, rows: [{ walkedFor: a[2], writerId: (a[1] as { id?: unknown } | null | undefined)?.id }] as never }
            : actual.planOperationOrder(...a)),
        writeOperationOrderLinks: async (...a: Parameters<typeof actual.writeOperationOrderLinks>) => {
            h.links.push({ operationId: a[1], rows: [...a[2]] });
            return h.planLinks ? undefined : actual.writeOperationOrderLinks(...a);
        },
        // An existing instance's order: its walked texts and its rows as one write.
        writeOperationOrder: async (...a: Parameters<typeof actual.writeOperationOrder>) => {
            h.links.push({ operationId: a[1], rows: [...a[3]] });
            return h.planLinks ? undefined : actual.writeOperationOrder(...a);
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
const { SERIES_WORDS } = await import('../lib/opSeries');
const { runOperationSeriesFill } = await import('../lib/db/sweeps/operationSeriesFill');
const { as, read } = driver(services as never, query as never);

const readOps = async (who: number): Promise<Row[]> => {
    const res = await read(who, { subset: 'operations' });
    const body = res.body as { operations?: Row[]; data?: { operations?: Row[] } };
    return body.operations ?? body.data?.operations ?? [];
};
const LIVE = () => ({ status: 'Active', active_start_time: new Date().toISOString() });
const markersOn = (id: string) => world.fake.tables.operation_limiting_markers.filter((m) => m.operation_id === id).map((m) => m.marker_id);

const signals = () => world.broadcasts.filter((b) => b.event === 'operation_update');
const auditsOf = (event: string) => world.audits.filter((a) => a.event === event);

/** The world's operations and the marker, unit and location rows an edit asserts. */
function seedRefs(): void {
    world.fake.tables.units = [{ id: 31, organization_id: ORG, name: 'Rescue' }, { id: 32, organization_id: STRANGER_ORG, name: 'Theirs' }];
    world.fake.tables.locations = [{ id: 41, organization_id: ORG, name: 'Base' }, { id: 42, organization_id: STRANGER_ORG, name: 'Their base' }];
    world.fake.tables.security_limiting_markers.push({ id: 8, organization_id: STRANGER_ORG, code: 'THR', name: 'THEIRS', sync_restricted: false });
}

/** A series with one of each: past, started, detached, a draft, and three the edit reaches. */
function seedMixed(): { reachable: string[]; untouched: string[] } {
    world.fake.tables.operation_series = [seriesRow({ made: 7, next_make_at: hoursAhead(100) })];
    world.fake.tables.operations.push(
        instanceRow(1, { name: 'past', scheduled_start: hoursAhead(-24), scheduled_end: hoursAhead(-22) }),
        instanceRow(2, { name: 'started', status: 'Active', active_start_time: hoursAhead(-1) }),
        instanceRow(3, { name: 'detached', series_detached_at: hoursAhead(-2) }),
        instanceRow(4, { name: 'draft', status: 'Planning' }),
        instanceRow(5),
        instanceRow(6),
        instanceRow(7),
        instanceRow(8, { name: 'started, its status behind', active_start_time: hoursAhead(-1) }),
    );
    return { reachable: [instanceId(5), instanceId(6), instanceId(7)], untouched: [instanceId(1), instanceId(2), instanceId(3), instanceId(4), instanceId(8)] };
}

const UPDATE = (over: Record<string, unknown> = {}) => ({ operationId: instanceId(5), rev: 1, updates: { description: 'A new mission line.' }, ...over });

beforeEach(() => {
    resetWorld();
    cache.clear();
    perUserActionLimiter._reset();
    world.fake.tables.operation_series = [];
    seedGateRows();
    seedRefs();
    h.discord = [];
    h.renames = [];
    h.failOn = new Map();
    h.written = [];
    h.links = [];
    h.planLinks = false;
    h.holdsThrows = false;
    h.beforeWrite = null;
    h.beforeDelete = null;
    h.kicks = [];
});

afterEach(async () => { await Promise.all(h.kicks); });

describe('operation:make_series', () => {
    /** A published operation of the commander's, with an order worth snapshotting. */
    const ORIGIN = instanceId(100);
    const seedOrigin = (over: Row = {}) => {
        world.fake.tables.operations.push(instanceRow(100, { series_id: null, series_seq: null, scheduled_start: hoursAhead(24), scheduled_end: hoursAhead(25.5), limiting_markers: [{ marker_id: 7 }], clearance_level: 1, ...over }));
        world.fake.tables.operation_limiting_markers.push({ operation_id: ORIGIN, marker_id: 7 });
    };
    const MAKE = (over: Record<string, unknown> = {}) => ({ operationId: ORIGIN, everyWeeks: 1, occurrences: 8, timeZone: 'Europe/London', ...over });
    const settle = async () => { await vi.waitFor(() => { expect(seriesRows()[0].next_make_at).not.toBeUndefined(); expect(Number(seriesRows()[0].made)).toBeGreaterThan(1); }); };

    it('a published operation becomes instance 1 of a new series: the rule from its own start, in the zone, the snapshot from the allowlist', async () => {
        seedOrigin({ commander_notes: 'Staff only.', join_code: 'NEVER', discord_announcement_channel_id: '999', discord_announcement_message_id: '111', discord_event_id: 'ev1' });
        const res = await as(ID.cmdr, 'operation:make_series', MAKE());
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const out = dataOf<{ seriesId: string; rev: number; made: number; occurrences: number }>(res);
        expect(out).toMatchObject({ rev: 1, made: 1, occurrences: 8 });
        const row = seriesRows()[0];
        expect(row).toMatchObject({ organization_id: ORG, every_weeks: 1, time_zone: 'Europe/London', occurrences: 8, created_by: ID.cmdr, rev: 1, duration_minutes: 90 });
        expect(row.stopped_at ?? null).toBeNull();
        expect(opRow(ORIGIN)).toMatchObject({ series_id: row.id, series_seq: 1, series_detached_at: null });
        const payload = row.payload as { brief: Record<string, unknown>; phases: unknown[]; firstDate: string };
        expect(Object.keys(payload.brief).sort()).toEqual([...Object.keys(BRIEF)].sort());
        expect(payload.brief).toMatchObject({ name: 'Medical drill', description: 'Drill the triage.', roe: 'Hold fire.', clearanceLevel: 1, markerIds: [7] });
        expect(Array.isArray(payload.phases)).toBe(true);
        // Nothing of the settings or of Discord: the fill has no channel to post to, and a code never repeats.
        const text = JSON.stringify(row.payload);
        for (const never of ['Staff only.', 'NEVER', '999', '111', 'ev1']) expect(text).not.toContain(never);
    });

    it('a draft, a joint operation and a PIN operation are refused in words, and nothing is made', async () => {
        seedOrigin({ status: 'Planning' });
        const draft = await as(ID.cmdr, 'operation:make_series', MAKE());
        expect(draft.statusCode).toBe(409);
        expect(draft.body?.message).toBe(SERIES_WORDS.draft);

        world.fake.tables.operations = world.fake.tables.operations.filter((o) => o.id !== ORIGIN);
        seedOrigin({ is_joint: true });
        cache.clear();
        const joint = await as(ID.cmdr, 'operation:make_series', MAKE());
        expect(joint.statusCode).toBe(409);
        expect(joint.body?.message).toBe(SERIES_WORDS.joint);

        // is_joint is only the create's flag: an ally invited later is a joint operation all the same.
        world.fake.tables.operations = world.fake.tables.operations.filter((o) => o.id !== ORIGIN);
        seedOrigin();
        cache.clear();
        world.fake.tables.operation_federated_orgs = [{ id: 9, organization_id: THE_ORG_ID, operation_id: ORIGIN, peer_id: STRANGER_ORG, accepted: false }];
        const invited = await as(ID.cmdr, 'operation:make_series', MAKE());
        expect(invited.statusCode).toBe(409);
        expect(invited.body?.message).toBe(SERIES_WORDS.joint);

        world.fake.tables.operation_federated_orgs = [];
        world.fake.tables.operations = world.fake.tables.operations.filter((o) => o.id !== ORIGIN);
        seedOrigin({ is_special: true, join_code: 'X9' });
        cache.clear();
        const pin = await as(ID.cmdr, 'operation:make_series', MAKE());
        expect(pin.statusCode).toBe(409);
        expect(pin.body?.message).toBe(SERIES_WORDS.pin);

        expect(seriesRows()).toEqual([]);
        expect(opRow(ORIGIN)?.series_id).toBeNull();
    });

    it('a net the create no longer takes is left behind, as a template leaves it: the fill makes the rest, and it is not what stops them', async () => {
        seedOrigin({ comms_plan: [{ label: 'Command' }, { label: 'Old net', provider: 'ventrilo' }] });
        const res = await as(ID.cmdr, 'operation:make_series', MAKE());
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect((seriesRows()[0].payload as { brief: { commsPlan: unknown[] } }).brief.commsPlan).toEqual([{ label: 'Command' }]);
        await settle();
        expect(instancesOf(String(seriesRows()[0].id)).length).toBeGreaterThan(1);
    });

    it('a split nobody could pick today starts from the default, so it cannot refuse every instance made from it', async () => {
        seedOrigin({ payout_mode: 'a split of long ago' });
        expect((await as(ID.cmdr, 'operation:make_series', MAKE())).statusCode).toBe(200);
        expect((seriesRows()[0].payload as { carried: { payoutMode: unknown } }).carried.payoutMode).toBeNull();
        await settle();
    });

    it('what is carried is taken once: a settable split, Room for and the training flag', async () => {
        seedOrigin({ payout_mode: 'weighted', max_participants: 12, is_training: true });
        expect((await as(ID.cmdr, 'operation:make_series', MAKE())).statusCode).toBe(200);
        expect((seriesRows()[0].payload as { carried: unknown }).carried).toEqual({ payoutMode: 'weighted', maxParticipants: 12, isTraining: true });
        await settle();
    });

    it('a rhythm, a count or a zone out of shape is refused in words (400)', async () => {
        seedOrigin();
        for (const [over, words] of [
            [{ everyWeeks: 3 }, SERIES_WORDS.everyWeeks],
            [{ occurrences: 1 }, SERIES_WORDS.occurrences],
            [{ occurrences: 53 }, SERIES_WORDS.occurrences],
            [{ timeZone: 'Mars/Olympus' }, SERIES_WORDS.timeZone],
            [{ timeZone: '+01:00' }, SERIES_WORDS.timeZone],
        ] as Array<[Record<string, unknown>, string]>) {
            const res = await as(ID.cmdr, 'operation:make_series', MAKE(over));
            expect(res.statusCode, words).toBe(400);
            expect(res.body?.message).toBe(words);
        }
        expect(seriesRows()).toEqual([]);
    });

    it('a start already passed is refused: nothing would be made ahead of it', async () => {
        seedOrigin({ scheduled_start: hoursAhead(-1), scheduled_end: hoursAhead(1) });
        const res = await as(ID.cmdr, 'operation:make_series', MAKE());
        expect(res.statusCode).toBe(409);
        expect(res.body?.message).toBe(SERIES_WORDS.startPassed);
        expect(seriesRows()).toEqual([]);
    });

    it('an instance is in one series: a second make is refused, and two racing presses leave one row', async () => {
        seedOrigin();
        expect((await as(ID.cmdr, 'operation:make_series', MAKE())).statusCode).toBe(200);
        await settle();
        const again = await as(ID.cmdr, 'operation:make_series', MAKE());
        expect(again.statusCode).toBe(409);
        expect(again.body?.message).toBe(SERIES_WORDS.already);
        expect(seriesRows()).toHaveLength(1);

        // The race: the guard read no series, and another press has joined the operation since.
        const other = instanceId(101);
        world.fake.tables.operations.push(instanceRow(101, { series_id: null, series_seq: null, scheduled_start: hoursAhead(30), scheduled_end: hoursAhead(31) }));
        const client = world.fake.client as unknown as { from: (t: string) => Record<string, unknown> };
        const real = client.from;
        client.from = (t: string) => {
            if (t === 'operation_series' && !opRow(other)?.series_id) {
                const q = real(t);
                const insert = (q.insert as (r: unknown) => unknown).bind(q);
                q.insert = (r: unknown) => { (opRow(other) as Row).series_id = 'ffffffff-0000-4000-8000-000000000000'; return insert(r); };
                return q;
            }
            return real(t);
        };
        const raced = await as(ID.cmdr, 'operation:make_series', MAKE({ operationId: other }));
        expect(raced.statusCode).toBe(409);
        expect(raced.body?.message).toBe(SERIES_WORDS.already);
        expect(seriesRows()).toHaveLength(1);
    });

    it('nothing forged lands: made, rev, the creator and the payload are the server\'s', async () => {
        seedOrigin();
        const res = await as(ID.cmdr, 'operation:make_series', MAKE({ made: 8, rev: 99, created_by: ID.member, createdBy: ID.member, payload: { brief: { name: 'Forged' } }, stopped_at: null }));
        expect(res.statusCode).toBe(200);
        const row = seriesRows()[0];
        expect(row.rev).toBe(1);
        expect(row.created_by).toBe(ID.cmdr);
        expect((row.payload as { brief: { name: string } }).brief.name).toBe('Medical drill');
    });

    it('who: a member and an ally\'s officer are refused, a Client by the role id, and an owner holding only the op, past the door, is too', async () => {
        seedOrigin();
        const member = await as(ID.member, 'operation:make_series', MAKE());
        expect(member.statusCode).toBe(403);
        expect(member.body?.message).toBe('Insufficient permissions');
        for (const who of [ID.client, ID.allyOfficer]) {
            const res = await as(who, 'operation:make_series', MAKE());
            expect(res.statusCode, String(who)).not.toBe(200);
        }
        // The dispatcher lets an operation's owner through an operations: gate. Owning an op makes no series.
        (opRow(ORIGIN) as Row).owner_id = ID.member;
        (opRow(ORIGIN) as Row).clearance_level = 0;
        (opRow(ORIGIN) as Row).limiting_markers = [];
        const owner = await as(ID.member, 'operation:make_series', MAKE());
        expect(owner.statusCode).toBe(403);
        expect(owner.body?.message).toBe('Insufficient permissions');
        expect(seriesRows()).toEqual([]);
    });

    it('the first fill runs straight after the answer: the instances show now, not within the hour', async () => {
        seedOrigin({ limiting_markers: [], clearance_level: 0 });
        world.fake.tables.operation_limiting_markers = world.fake.tables.operation_limiting_markers.filter((m) => m.operation_id !== ORIGIN);
        world.fake.tables.operation_ship_slots.push({ id: 900, operation_id: ORIGIN, parent_slot_id: null, label: 'Rescue 1', capacity: 1, sort_order: 0 });
        expect((await as(ID.cmdr, 'operation:make_series', MAKE())).statusCode).toBe(200);
        await vi.waitFor(() => { expect(instancesOf(String(seriesRows()[0].id))).toHaveLength(8); });
    });
});

describe('operation:update_series reaches only future, unbroken instances, each through the op\'s own writer', () => {
    it('it skips the past, the started, the detached and the draft; each of the rest takes the brief through the writer and logs it', async () => {
        const { reachable, untouched } = seedMixed();
        const before = untouched.map((id) => ({ ...opRow(id) }));
        const res = await as(ID.cmdr, 'operation:update_series', UPDATE());
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(dataOf(res)).toMatchObject({ rev: 2, reached: reachable, failed: [], takenOver: false });
        for (const id of reachable) expect(opRow(id)?.description, id).toBe('A new mission line.');
        expect(untouched.map((id) => opRow(id))).toEqual(before);
        expect(h.written.map((w) => w.operationId)).toEqual(reachable);
        for (const id of reachable) {
            expect(world.fake.tables.operation_log_entries.filter((l) => l.operation_id === id && l.entry_type === 'UPDATE'), id).toHaveLength(1);
        }
        const payload = theSeries().payload as { brief: { description: string; name: string } };
        expect(payload.brief.description).toBe('A new mission line.');
        expect(payload.brief.name).toBe('Medical drill');
        expect(theSeries().rev).toBe(2);
    });

    it('every one ahead, the soonest first: a slipped instance moved forward makes nine, and a raise leaves none of them out', async () => {
        world.fake.tables.operation_series = [seriesRow({ occurrences: 12, made: 9, next_make_at: hoursAhead(100) })];
        world.fake.tables.operations.push(...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => instanceRow(n)));
        const res = await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(1), rev: 1, updates: { clearanceLevel: 3 } });
        expect(res.statusCode).toBe(200);
        expect(dataOf(res)).toMatchObject({ reached: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(instanceId), failed: [] });
        expect(opRow(instanceId(9))?.clearance_level).toBe(3);
    });

    it('never a bare UPDATE: the writer strips the text, sanitises the comms plan, and refuses what it refuses, before the series is written', async () => {
        const { reachable } = seedMixed();
        const ok = await as(ID.cmdr, 'operation:update_series', UPDATE({ updates: { description: '<b>Bold</b> move', commsPlan: [{ label: 'Net', url: 'javascript:alert(1)', notes: '<i>x</i>' }] } }));
        expect(ok.statusCode, JSON.stringify(ok.body)).toBe(200);
        expect(opRow(reachable[0])?.description).toBe('Bold move');
        expect(opRow(reachable[0])?.comms_plan).toEqual([{ label: 'Net', notes: 'x' }]);

        for (const [updates, words] of [
            [{ commsPlan: [{ label: 'Net', provider: 'semaphore' }] }, 'carrier'],
            [{ description: 'x'.repeat(4001) }, '4,000'],
            [{ additionalLocationTexts: new Array(11).fill(0).map((_, i) => `Place ${i}`) }, 'more places'],
            [{ type: 'Heist' }, SERIES_WORDS.field],
            [{ clearanceLevel: -1 }, SERIES_WORDS.field],
            [{ markerIds: 'all' }, SERIES_WORDS.field],
        ] as Array<[Record<string, unknown>, string]>) {
            const res = await as(ID.cmdr, 'operation:update_series', UPDATE({ rev: 2, updates }));
            expect(res.statusCode, JSON.stringify(updates)).not.toBe(200);
            expect(String(res.body?.message), JSON.stringify(updates)).toContain(words);
            // A field out of shape is the client's fault: a 400 in words, never a 500 with an error log.
            if (words === SERIES_WORDS.field) expect(res.statusCode, JSON.stringify(updates)).toBe(400);
        }
        expect(theSeries().rev).toBe(2);
    });

    it('only the brief: a time, a PIN and a code in the same blob reach nothing', async () => {
        const { reachable } = seedMixed();
        const start = opRow(reachable[0])?.scheduled_start;
        const res = await as(ID.cmdr, 'operation:update_series', UPDATE({ updates: { description: 'New', scheduledStart: hoursAhead(1), scheduledEnd: hoursAhead(2), isSpecial: true, joinCode: 'X', commanderNotes: 'Mine', owner_id: ID.member } }));
        expect(res.statusCode).toBe(200);
        expect(opRow(reachable[0])).toMatchObject({ description: 'New', scheduled_start: start, is_special: false, join_code: null, commander_notes: null, owner_id: ID.cmdr });
        expect(Object.keys((theSeries().payload as { brief: object }).brief)).not.toContain('scheduledStart');
        expect(Object.keys((theSeries().payload as { brief: object }).brief)).not.toContain('joinCode');
    });

    it('nothing of the brief in the blob is refused, not an empty save', async () => {
        seedMixed();
        const res = await as(ID.cmdr, 'operation:update_series', UPDATE({ updates: { joinCode: 'X' } }));
        expect(res.statusCode).toBe(400);
        expect(res.body?.message).toBe(SERIES_WORDS.nothing);
        expect(theSeries().rev).toBe(1);
    });

    it('rev: a stale press is 409 in words, and nothing moves', async () => {
        const { reachable } = seedMixed();
        const res = await as(ID.cmdr, 'operation:update_series', UPDATE({ rev: 7 }));
        expect(res.statusCode).toBe(409);
        expect(res.body?.message).toBe(SERIES_WORDS.changed);
        expect(theSeries().rev).toBe(1);
        expect(opRow(reachable[0])?.description).toBe('Drill the triage.');
        expect(h.written).toEqual([]);
        for (const rev of [undefined, 'one', 0]) {
            expect((await as(ID.cmdr, 'operation:update_series', UPDATE({ rev }))).statusCode).toBe(409);
        }
    });

    it('rev: two editors at once. The write compares it, so the one who lost changes nothing', async () => {
        const { reachable } = seedMixed();
        const client = world.fake.client as unknown as { from: (t: string) => Record<string, unknown> };
        const real = client.from;
        client.from = (t: string) => {
            const q = real(t);
            if (t === 'operation_series') {
                const update = (q.update as (p: unknown) => unknown).bind(q);
                q.update = (p: unknown) => { theSeries().rev = 2; return update(p); };
            }
            return q;
        };
        const res = await as(ID.cmdr, 'operation:update_series', UPDATE());
        expect(res.statusCode).toBe(409);
        expect(res.body?.message).toBe(SERIES_WORDS.changed);
        expect(opRow(reachable[0])?.description).toBe('Drill the triage.');
    });

    it('a foreign marker, unit or location is refused on the series edit: the denial, one audit, nothing kept', async () => {
        const { reachable } = seedMixed();
        for (const [updates, table] of [
            [{ markerIds: [8] }, null],
            [{ unitId: 32 }, 'units'],
            [{ locationId: 42 }, 'locations'],
        ] as Array<[Record<string, unknown>, string | null]>) {
            world.audits = [];
            const res = await as(ID.cmdr, 'operation:update_series', UPDATE({ updates }));
            expect(res.statusCode, JSON.stringify(updates)).not.toBe(200);
            expect(auditsOf('authz.cross_org.denied'), JSON.stringify(updates)).toHaveLength(1);
            if (table) expect(auditsOf('authz.cross_org.denied')[0].table).toBe(table);
        }
        expect(theSeries().rev).toBe(1);
        expect(JSON.stringify(theSeries().payload)).not.toContain('"unitId":32');
        expect(h.written).toEqual([]);
        expect(opRow(reachable[0])?.unit_id).toBeNull();
        expect(world.fake.tables.operation_limiting_markers.filter((m) => m.marker_id === 8)).toEqual([]);
        // Its own are welcome, written through the writer.
        const ok = await as(ID.cmdr, 'operation:update_series', UPDATE({ updates: { unitId: 31, locationId: 41, markerIds: [7] } }));
        expect(ok.statusCode, JSON.stringify(ok.body)).toBe(200);
        expect(opRow(reachable[0])).toMatchObject({ unit_id: 31, location_id: 41 });
        expect(world.fake.tables.operation_limiting_markers.filter((m) => m.operation_id === reachable[0]).map((m) => m.marker_id)).toEqual([7]);
    });

    it('link rows are written on each instance, walked as the editor: the op\'s own source, not one copied row', async () => {
        const { reachable } = seedMixed();
        h.planLinks = true;
        const res = await as(ID.cmdr, 'operation:update_series', UPDATE({ updates: { description: 'See [[page:aaaaaaaa-0000-4000-8000-000000000001|the drill]].' } }));
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(h.links.map((l) => l.operationId)).toEqual(reachable);
        expect(h.links.map((l) => l.rows[0])).toEqual(reachable.map((id) => ({ walkedFor: id, writerId: ID.cmdr })));
        expect(h.written.map((w) => w.writerId)).toEqual([ID.cmdr, ID.cmdr, ID.cmdr]);
    });

    it('a failed instance is named, in words, and the rest stand. A raw error is never forwarded', async () => {
        const { reachable } = seedMixed();
        h.failOn.set(reachable[1], new Error('That one has a hull booked over the new time.'));
        const res = await as(ID.cmdr, 'operation:update_series', UPDATE());
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const out = dataOf<{ reached: string[]; failed: Array<Record<string, unknown>>; rev: number }>(res);
        expect(out.reached).toEqual([reachable[0], reachable[2]]);
        expect(out.failed).toEqual([{ operationId: reachable[1], seq: 6, scheduledStart: opRow(reachable[1])?.scheduled_start, words: 'That one has a hull booked over the new time.' }]);
        expect(opRow(reachable[0])?.description).toBe('A new mission line.');
        expect(opRow(reachable[1])?.description).toBe('Drill the triage.');
        expect(opRow(reachable[2])?.description).toBe('A new mission line.');
        expect(out.rev).toBe(2);

        const raw = Object.assign(new Error('duplicate key value violates unique constraint "operations_pkey"'), { code: '23505' });
        h.failOn.set(reachable[1], raw);
        const second = await as(ID.cmdr, 'operation:update_series', UPDATE({ rev: 2, updates: { description: 'Again' } }));
        expect(dataOf<{ failed: Array<{ words: string }> }>(second).failed[0].words).toBe(SERIES_WORDS.instance);
    });

    it('a clearance raise follows: every reached instance, and the next one made cannot undo it', async () => {
        const { reachable, untouched } = seedMixed();
        Object.assign(theSeries(), { next_make_at: hoursAhead(-1), made: 8, occurrences: 9 });
        const res = await as(ID.cmdr, 'operation:update_series', UPDATE({ updates: { clearanceLevel: 3 } }));
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        for (const id of reachable) expect(opRow(id)?.clearance_level, id).toBe(3);
        expect(opRow(untouched[2])?.clearance_level).toBe(0);
        expect((theSeries().payload as { brief: { clearanceLevel: number } }).brief.clearanceLevel).toBe(3);
        // Room for the fill: the horizon holds 8, and four of the seeded are behind it.
        await runOperationSeriesFill();
        const made = instancesOf().find((o) => o.series_seq === 9);
        expect(made?.clearance_level).toBe(3);
    });

    it('a clearance raise goes through the Discord mirror for every instance it reached, one reached for access only too (an op channel from Make is named op-xxxxxx)', async () => {
        const { reachable } = seedMixed();
        const res = await as(ID.cmdr, 'operation:update_series', UPDATE({ updates: { clearanceLevel: 3 } }));
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const renamed = new Set(h.renames.map(([id]) => id));
        for (const id of reachable) expect(renamed.has(id), id).toBe(true);
        // The draft follows and has not started: the raise reaches it for access only, and its channel is named again all the same.
        expect(opRow(instanceId(4))?.clearance_level).toBe(3);
        expect(renamed.has(instanceId(4))).toBe(true);
        expect(h.renames.every(([, access]) => access)).toBe(true);
        // What did not take the raise is not named again.
        expect(renamed.has(instanceId(2))).toBe(false);
    });

    it('one fyi to the union of the rosters, generic with a deep link, and one signal: not one per instance', async () => {
        const { reachable } = seedMixed();
        world.fake.tables.operation_participants.push(
            participant(reachable[0], ID.flew1), participant(reachable[1], ID.flew1), participant(reachable[1], ID.flew2),
            participant(reachable[2], ID.cmdr), { ...participant(reachable[2], ID.member), rsvp_status: 'Declined' },
        );
        const res = await as(ID.cmdr, 'operation:update_series', UPDATE());
        expect(res.statusCode).toBe(200);
        expect(world.notifies).toHaveLength(1);
        const notice = world.notifies[0] as Record<string, unknown>;
        expect(notice).toMatchObject({ organizationId: ORG, kind: 'fyi', category: 'ops_duty', source: 'operation', sourceId: reachable[0], type: 'operation_series_changed', push: false });
        expect((notice.to as { users: number[] }).users.sort()).toEqual([ID.flew1, ID.flew2].sort());
        expect(String(notice.link)).toContain(reachable[0]);
        expect(String(notice.title) + String(notice.body)).not.toContain('Medical drill');
        expect(signals()).toEqual([{ org: ORG, event: 'operation_update', payload: {} }]);
    });

    it('the union is paged past PostgREST\'s 1,000: nobody on a long roster is left out', async () => {
        const { reachable } = seedMixed();
        // Member rows the recipient read can place: the fake answers all of them in one page.
        const many = Array.from({ length: 1100 }, (_, i) => 5000 + i);
        world.fake.tables.operation_participants.push(...many.map((id) => participant(reachable[0], id)));
        world.fake.tables.users.push(...many.map((id) => ({ id, organization_id: ORG, role_id: 5, deleted_at: null, name: `Crew ${id}` })));
        const res = await as(ID.cmdr, 'operation:update_series', UPDATE());
        expect(res.statusCode).toBe(200);
        expect((world.notifies[0].to as { users: number[] }).users).toHaveLength(1100);
    });

    it('a raise that shuts a rostered member out does not tell them of an operation they can no longer open', async () => {
        const { reachable } = seedMixed();
        world.fake.tables.operation_participants.push(participant(reachable[0], ID.flew1), participant(reachable[0], ID.cleared));
        const res = await as(ID.cmdr, 'operation:update_series', UPDATE({ updates: { clearanceLevel: 3 } }));
        expect(res.statusCode).toBe(200);
        expect(world.notifies).toHaveLength(1);
        expect((world.notifies[0].to as { users: number[] }).users).toEqual([ID.cleared]);
    });

    it('a series that stopped, or an operation in none, says so', async () => {
        seedMixed();
        theSeries().stopped_at = hoursAhead(-1);
        const stopped = await as(ID.cmdr, 'operation:update_series', UPDATE());
        expect(stopped.statusCode).toBe(409);
        expect(stopped.body?.message).toBe(SERIES_WORDS.stopped);
        const none = await as(ID.cmdr, 'operation:update_series', UPDATE({ operationId: OP.draft }));
        expect(none.statusCode).toBe(409);
        expect(none.body?.message).toBe(SERIES_WORDS.none);
    });

    it('the instance it names must be in the plan class: a started one is refused', async () => {
        seedMixed();
        const res = await as(ID.cmdr, 'operation:update_series', UPDATE({ operationId: instanceId(2) }));
        expect(res.statusCode).toBe(409);
        expect((res.body as { code?: string }).code).toBe('OP_ORDER_FROZEN');
    });

    it('who: a member, an ally\'s officer and a Client are refused; an owner without the permission does not get their series back', async () => {
        const { reachable } = seedMixed();
        const member = await as(ID.member, 'operation:update_series', UPDATE());
        expect(member.statusCode).toBe(403);
        expect(member.body?.message).toBe('Insufficient permissions');
        for (const who of [ID.client, ID.allyOfficer]) {
            expect((await as(who, 'operation:update_series', UPDATE())).statusCode, String(who)).not.toBe(200);
        }
        (opRow(reachable[0]) as Row).owner_id = ID.member;
        const owner = await as(ID.member, 'operation:update_series', UPDATE());
        expect(owner.statusCode).toBe(403);
        expect(owner.body?.message).toBe('Insufficient permissions');
        expect(theSeries().rev).toBe(1);
    });

    it('a creator gone or demoted: someone with the permission takes it over by editing it, and the fill runs again', async () => {
        seedMixed();
        theSeries().created_by = ID.member;
        theSeries().next_make_at = null;
        const res = await as(ID.managerNoAward, 'operation:update_series', UPDATE());
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(dataOf(res)).toMatchObject({ takenOver: true });
        expect(theSeries().created_by).toBe(ID.managerNoAward);
    });

    it('a creator still in post keeps it: an edit is no take-over, and a clock that is running stays where it is', async () => {
        seedMixed();
        const clock = theSeries().next_make_at;
        const res = await as(ID.managerNoAward, 'operation:update_series', UPDATE());
        expect(res.statusCode).toBe(200);
        expect(dataOf(res)).toMatchObject({ takenOver: false, fillResumes: false });
        expect(theSeries().created_by).toBe(ID.cmdr);
        expect(theSeries().next_make_at).toBe(clock);
    });

    it('a creator who got the permission back keeps their series, and an edit starts its stopped fill again', async () => {
        seedMixed();
        theSeries().next_make_at = null;
        const res = await as(ID.managerNoAward, 'operation:update_series', UPDATE());
        expect(res.statusCode).toBe(200);
        expect(dataOf(res)).toMatchObject({ takenOver: false, fillResumes: true });
        expect(theSeries().created_by).toBe(ID.cmdr);
    });

    it('a series with everything made has no fill to start: its clock stays NULL', async () => {
        seedMixed();
        Object.assign(theSeries(), { made: 8, next_make_at: null, created_by: ID.member });
        const res = await as(ID.managerNoAward, 'operation:update_series', UPDATE());
        expect(res.statusCode).toBe(200);
        expect(dataOf(res)).toMatchObject({ takenOver: true, fillResumes: false });
        expect(theSeries().next_make_at).toBeNull();
    });

    it('a creator who cannot be judged keeps it: an unread lookup takes nothing from anyone', async () => {
        seedMixed();
        theSeries().next_make_at = null;
        h.holdsThrows = true;
        const res = await as(ID.managerNoAward, 'operation:update_series', UPDATE());
        expect(res.statusCode).toBe(200);
        expect(dataOf(res)).toMatchObject({ takenOver: false, fillResumes: false });
        expect(theSeries().created_by).toBe(ID.cmdr);
    });

    it('a text holding a link past the bound on what is kept: refused in its words, nothing kept and no instance touched, or the fill could make nothing after it', async () => {
        const { reachable } = seedMixed();
        const before = reachable.map((id) => opRow(id)?.description);
        const long = `${'x'.repeat(4100)} [[page:aaaaaaaa-0000-4000-8000-000000000001]]`;
        const res = await as(ID.cmdr, 'operation:update_series', UPDATE({ updates: { description: long } }));
        expect(res.statusCode).toBeGreaterThanOrEqual(400);
        expect(JSON.stringify(res.body)).toContain('The mission line is 4,000 characters at most.');
        expect((theSeries().payload as { brief: { description: string } }).brief.description).toBe('Drill the triage.');
        expect(theSeries().rev).toBe(1);
        expect(reachable.map((id) => opRow(id)?.description)).toEqual(before);
    });

    it('a title only the editor carries does not count against the series: what is kept is in bound, and each instance\'s writer says what it stores', async () => {
        const { reachable } = seedMixed();
        h.planLinks = true;
        const long = `${'x'.repeat(3950)} [[page:aaaaaaaa-0000-4000-8000-000000000001|the drill with a long title in the editor]]`;
        const res = await as(ID.cmdr, 'operation:update_series', UPDATE({ updates: { description: long } }));
        expect(res.statusCode, JSON.stringify(res.body).slice(0, 200)).toBe(200);
        const out = dataOf<{ reached: string[]; failed: Array<{ operationId: string; words: string }> }>(res);
        expect(out.reached).toEqual([]);
        expect(out.failed.map((f) => [f.operationId, f.words])).toEqual(reachable.map((id) => [id, 'The mission line is 4,000 characters at most.']));
    });

    it('the post the series started from stays true: its Discord mirrors, and nothing else has one', async () => {
        const { reachable } = seedMixed();
        Object.assign(opRow(reachable[0]) as Row, { discord_event_id: 'ev1', discord_announcement_channel_id: '999', discord_announcement_message_id: '111' });
        const res = await as(ID.cmdr, 'operation:update_series', UPDATE({ updates: { name: 'Better drill', description: 'New' } }));
        expect(res.statusCode).toBe(200);
        expect(h.discord.filter((c) => c === 'update_event')).toHaveLength(1);
    });
});

describe('a series edit reads its instances once: what changed since keeps what it has, and is named', () => {
    const seed = (over: Row = {}) => {
        world.fake.tables.operation_series = [seriesRow({ made: 3, next_make_at: hoursAhead(100) })];
        world.fake.tables.operations.push(instanceRow(1, over), instanceRow(2, over), instanceRow(3, over));
    };
    /** The row's own UPDATE of the nth instance: the writer's first read has passed by then. */
    const atRowWrite = (nth: number, then: () => void) => {
        const client = world.fake.client as unknown as { from: (t: string) => Record<string, unknown> };
        const real = client.from;
        let seen = 0;
        client.from = (t: string) => {
            const q = real(t);
            if (t === 'operations') {
                const update = (q.update as (p: Row) => unknown).bind(q);
                q.update = (p: Row) => {
                    seen += 1;
                    if (seen === nth) then();
                    return update(p);
                };
            }
            return q;
        };
    };

    it('an instance deleted by hand during the loop is named as gone, with no cross-org audit', async () => {
        seed();
        h.beforeWrite = (id) => { if (id === instanceId(1)) world.fake.tables.operations = world.fake.tables.operations.filter((o) => o.id !== instanceId(2)); };
        world.audits = [];
        const res = await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(1), rev: 1, updates: { name: 'Renamed by the series' } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const out = dataOf<{ reached: string[]; failed: Array<{ operationId: string; words: string }> }>(res);
        expect(out.reached).toEqual([instanceId(1), instanceId(3)]);
        expect(out.failed).toEqual([expect.objectContaining({ operationId: instanceId(2), words: SERIES_WORDS.gone })]);
        expect(world.audits.filter((a) => a.event === 'authz.cross_org.denied')).toEqual([]);
    });

    it('an instance that goes live during the loop takes nothing: its order froze at go-live', async () => {
        seed();
        h.beforeWrite = (id) => { if (id === instanceId(1)) Object.assign(opRow(instanceId(2)) as Row, LIVE()); };
        const res = await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(1), rev: 1, updates: { name: 'Renamed by the series' } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(opRow(instanceId(2))?.name).toBe('Medical drill');
        const out = dataOf<{ reached: string[]; failed: Array<{ operationId: string; words: string }> }>(res);
        expect(out.reached).toEqual([instanceId(1), instanceId(3)]);
        expect(out.failed).toEqual([expect.objectContaining({ operationId: instanceId(2), words: SERIES_WORDS.moved })]);
    });

    it('an instance raised by hand during the loop is not lowered by the series', async () => {
        seed({ clearance_level: 3 });
        (theSeries().payload as { brief: { clearanceLevel: number } }).brief.clearanceLevel = 3;
        h.beforeWrite = (id) => { if (id === instanceId(1)) Object.assign(opRow(instanceId(2)) as Row, { clearance_level: 9, series_detached_at: new Date().toISOString() }); };
        const res = await as(ID.cleared, 'operation:update_series', { operationId: instanceId(1), rev: 1, updates: { clearanceLevel: 0, markerIds: [] } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(opRow(instanceId(2))?.clearance_level).toBe(9);
        expect(dataOf<{ failed: Array<{ operationId: string }> }>(res).failed.map((f) => f.operationId)).toEqual([instanceId(2)]);
        expect(opRow(instanceId(3))?.clearance_level).toBe(0);
    });

    it('a markers-only edit stops at the first read too: changed by hand, started or unpublished during the loop, its markers stay', async () => {
        for (const change of [{ series_detached_at: new Date().toISOString() }, { active_start_time: new Date().toISOString() }, { status: 'Planning' }] as Row[]) {
            world.fake.tables.operations = world.fake.tables.operations.filter((o) => !o.series_id);
            world.fake.tables.operation_limiting_markers = [{ operation_id: instanceId(2), marker_id: 7 }];
            seed();
            h.beforeWrite = (id) => { if (id === instanceId(1)) Object.assign(opRow(instanceId(2)) as Row, change); };
            const res = await as(ID.cleared, 'operation:update_series', { operationId: instanceId(1), rev: Number(theSeries().rev), updates: { markerIds: [] } });
            expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
            expect(markersOn(instanceId(2)), JSON.stringify(change)).toEqual([7]);
            expect(dataOf<{ failed: Array<{ operationId: string }> }>(res).failed.map((f) => f.operationId), JSON.stringify(change)).toEqual([instanceId(2)]);
        }
    });

    it('the row write carries the same conditions: a go-live after the writer\'s first read writes nothing, and logs nothing', async () => {
        seed();
        atRowWrite(2, () => Object.assign(opRow(instanceId(2)) as Row, LIVE()));
        const res = await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(1), rev: 1, updates: { name: 'Renamed by the series' } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(opRow(instanceId(2))?.name).toBe('Medical drill');
        expect(dataOf<{ failed: Array<{ operationId: string; words: string }> }>(res).failed).toEqual([expect.objectContaining({ operationId: instanceId(2), words: SERIES_WORDS.moved })]);
        expect(world.fake.tables.operation_log_entries.filter((l) => l.operation_id === instanceId(2) && l.entry_type === 'UPDATE')).toEqual([]);
    });

    it('the markers wait for that write: a hand edit after the first read keeps its markers as well as its clearance, and the answer is true', async () => {
        seed({ clearance_level: 3 });
        world.fake.tables.operation_limiting_markers = [1, 2, 3].map((n) => ({ operation_id: instanceId(n), marker_id: 7 }));
        atRowWrite(2, () => Object.assign(opRow(instanceId(2)) as Row, { clearance_level: 9, series_detached_at: new Date().toISOString() }));
        const res = await as(ID.cleared, 'operation:update_series', { operationId: instanceId(1), rev: 1, updates: { clearanceLevel: 0, markerIds: [] } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(opRow(instanceId(2))?.clearance_level).toBe(9);
        expect(markersOn(instanceId(2))).toEqual([7]);
        const out = dataOf<{ reached: string[]; failed: Array<{ operationId: string; words: string }> }>(res);
        expect(out.failed).toEqual([expect.objectContaining({ operationId: instanceId(2), words: SERIES_WORDS.moved })]);
        expect(out.reached).toEqual([instanceId(1), instanceId(3)]);
        expect(markersOn(instanceId(3))).toEqual([]);
    });

    it('a markers-only edit touches the row, so the same write refuses: started or changed by hand after the first read, its markers stay and it is named', async () => {
        for (const change of [{ series_detached_at: new Date().toISOString() }, { active_start_time: new Date().toISOString() }] as Row[]) {
            world.fake.tables.operations = world.fake.tables.operations.filter((o) => !o.series_id);
            world.fake.tables.operation_limiting_markers = [1, 2].map((n) => ({ operation_id: instanceId(n), marker_id: 7 }));
            seed();
            const client = world.fake.client as unknown as { from: unknown };
            const real = client.from;
            atRowWrite(2, () => Object.assign(opRow(instanceId(2)) as Row, change));
            const res = await as(ID.cleared, 'operation:update_series', { operationId: instanceId(1), rev: Number(theSeries().rev), updates: { markerIds: [] } });
            client.from = real;
            expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
            expect(markersOn(instanceId(2)), JSON.stringify(change)).toEqual([7]);
            expect(markersOn(instanceId(1)), JSON.stringify(change)).toEqual([]);
            const out = dataOf<{ reached: string[]; failed: Array<{ operationId: string; words: string }> }>(res);
            expect(out.failed, JSON.stringify(change)).toEqual([expect.objectContaining({ operationId: instanceId(2), words: SERIES_WORDS.moved })]);
            expect(out.reached, JSON.stringify(change)).toEqual([instanceId(1), instanceId(3)]);
        }
    });

    it('and a stamp after the first read: the row write refuses, the hand edit stands', async () => {
        seed({ clearance_level: 3 });
        atRowWrite(2, () => Object.assign(opRow(instanceId(2)) as Row, { clearance_level: 9, series_detached_at: new Date().toISOString() }));
        const res = await as(ID.cleared, 'operation:update_series', { operationId: instanceId(1), rev: 1, updates: { clearanceLevel: 0 } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(opRow(instanceId(2))?.clearance_level).toBe(9);
    });

    it('and a start stamped with its status behind, after the first read: the write refuses', async () => {
        seed();
        atRowWrite(2, () => Object.assign(opRow(instanceId(2)) as Row, { active_start_time: new Date().toISOString() }));
        const res = await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(1), rev: 1, updates: { name: 'Renamed by the series' } });
        expect(opRow(instanceId(2))?.name).toBe('Medical drill');
        expect(dataOf<{ failed: Array<{ operationId: string }> }>(res).failed.map((f) => f.operationId)).toEqual([instanceId(2)]);
    });

    it('and a status moved after the first read: unpublished under it, the write refuses and names it', async () => {
        seed();
        atRowWrite(2, () => Object.assign(opRow(instanceId(2)) as Row, { status: 'Planning' }));
        const res = await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(1), rev: 1, updates: { name: 'Renamed by the series' } });
        expect(opRow(instanceId(2))?.name).toBe('Medical drill');
        expect(dataOf<{ failed: Array<{ operationId: string }> }>(res).failed.map((f) => f.operationId)).toEqual([instanceId(2)]);
    });

    it('an edit of one instance on its own is not held to any of it', async () => {
        seed();
        Object.assign(opRow(instanceId(1)) as Row, LIVE());
        const res = await as(ID.cmdr, 'operation:update', { operationId: instanceId(2), updates: { commanderNotes: 'Bring spares.' } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(opRow(instanceId(2))?.commander_notes).toBe('Bring spares.');
    });
});

describe('a raise reaches a draft, so publishing it never stands below the series', () => {
    const SEAT = (id: string) => ({ id: 900, operation_id: id, label: 'Medic', parent_slot_id: null, ship_id: null, capacity: 1, sort_order: 0 });
    const seed = (draft: Row = {}) => {
        world.fake.tables.operation_series = [seriesRow({ occurrences: 3, made: 2, next_make_at: null })];
        world.fake.tables.operations.push(instanceRow(1), instanceRow(2, { status: 'Planning', ...draft }));
        world.fake.tables.operation_ship_slots.push(SEAT(instanceId(2)));
    };

    it('a raise, then a hand publish of a held draft: a member below it does not read it, and it still follows', async () => {
        seed();
        const res = await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(1), rev: 1, updates: { clearanceLevel: 3 } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(dataOf(res)).toMatchObject({ reached: [instanceId(1)], failed: [] });
        expect(opRow(instanceId(2))).toMatchObject({ clearance_level: 3, series_detached_at: null, status: 'Planning' });
        const pub = await as(ID.cmdr, 'operation:update_status', { operationId: instanceId(2), status: 'Scheduled' });
        expect(pub.statusCode, JSON.stringify(pub.body)).toBe(200);
        expect((await readOps(ID.member)).find((o) => o.id === instanceId(2))).toBeUndefined();
    });

    it('an instance unpublished, then raised, then published again stands at the raise', async () => {
        world.fake.tables.operation_series = [seriesRow({ occurrences: 3, made: 2, next_make_at: null })];
        world.fake.tables.operations.push(instanceRow(1), instanceRow(2));
        world.fake.tables.operation_ship_slots.push(SEAT(instanceId(2)));
        expect((await as(ID.cmdr, 'operation:update_status', { operationId: instanceId(2), status: 'Planning' })).statusCode).toBe(200);
        await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(1), rev: 1, updates: { clearanceLevel: 3 } });
        expect((await as(ID.cmdr, 'operation:update_status', { operationId: instanceId(2), status: 'Scheduled' })).statusCode).toBe(200);
        expect(opRow(instanceId(2))?.clearance_level).toBe(3);
    });

    it('markers follow it too, and what else the edit says does not: a draft is otherwise fixed by hand', async () => {
        seed();
        const res = await as(ID.cleared, 'operation:update_series', { operationId: instanceId(1), rev: 1, updates: { name: 'Renamed', markerIds: [7] } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(markersOn(instanceId(2))).toEqual([7]);
        expect(opRow(instanceId(2))).toMatchObject({ name: 'Medical drill', series_detached_at: null });
        expect(opRow(instanceId(1))?.name).toBe('Renamed');
    });

    it('a draft whose date has passed still takes it: nothing stops a hand publish of one', async () => {
        seed({ scheduled_start: hoursAhead(-24), scheduled_end: hoursAhead(-22) });
        await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(1), rev: 1, updates: { clearanceLevel: 3 } });
        expect(opRow(instanceId(2))?.clearance_level).toBe(3);
    });

    it('a draft changed by hand no longer follows, and an edit with neither field writes nothing on a draft', async () => {
        seed({ series_detached_at: hoursAhead(-1) });
        const res = await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(1), rev: 1, updates: { clearanceLevel: 3 } });
        expect(opRow(instanceId(2))?.clearance_level).toBe(0);
        expect(dataOf(res)).toMatchObject({ failed: [] });
        Object.assign(opRow(instanceId(2)) as Row, { series_detached_at: null });
        h.written = [];
        await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(1), rev: 2, updates: { description: 'Next.' } });
        expect(h.written.map((w) => w.operationId)).toEqual([instanceId(1)]);
    });

    it('a draft it could not save is named: someone must know it stands below the series', async () => {
        seed();
        h.failOn.set(instanceId(2), new Error('That one could not be saved.'));
        const res = await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(1), rev: 1, updates: { clearanceLevel: 3 } });
        expect(dataOf(res)).toMatchObject({ reached: [instanceId(1)], failed: [expect.objectContaining({ operationId: instanceId(2), words: 'That one could not be saved.' })] });
    });
});

describe('a raise reaches every instance that still follows and has not started, whatever its date', () => {
    const SLIPPED = { scheduled_start: hoursAhead(-2), scheduled_end: hoursAhead(-1) };
    const CLEARED = { scheduled_start: null, scheduled_end: null };
    const seed = (over: Row) => {
        world.fake.tables.operation_series = [seriesRow({ made: 3, next_make_at: hoursAhead(100) })];
        world.fake.tables.operations.push(instanceRow(1, over), instanceRow(2), instanceRow(3));
    };

    it('a Scheduled one whose date passed takes the raise: moved forward, the next series text on it stays out of reach of a member below the raise', async () => {
        seed(SLIPPED);
        const raise = await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(2), rev: 1, updates: { clearanceLevel: 3 } });
        expect(raise.statusCode, JSON.stringify(raise.body)).toBe(200);
        // Taken, not counted: the edit reached the two ahead.
        expect(dataOf(raise)).toMatchObject({ reached: [instanceId(2), instanceId(3)], failed: [] });
        expect(opRow(instanceId(1))).toMatchObject({ clearance_level: 3, series_detached_at: null });
        const move = await as(ID.cmdr, 'operation:update', { operationId: instanceId(1), updates: { scheduledStart: hoursAhead(24 * 70), scheduledEnd: hoursAhead(24 * 70 + 2) } });
        expect(move.statusCode, JSON.stringify(move.body)).toBe(200);
        expect(opRow(instanceId(1))).toMatchObject({ clearance_level: 3, series_detached_at: null });
        const text = await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(2), rev: 2, updates: { situation: 'Classified: the convoy leaves Orison at dusk.' } });
        expect(text.statusCode, JSON.stringify(text.body)).toBe(200);
        expect(opRow(instanceId(1))?.situation).toContain('Classified');
        expect((await readOps(ID.member)).filter((o) => String(o.situation ?? '').includes('Classified'))).toEqual([]);
    });

    it('so does one whose date was cleared, and markers follow it the same way', async () => {
        seed(CLEARED);
        const res = await as(ID.cleared, 'operation:update_series', { operationId: instanceId(2), rev: 1, updates: { clearanceLevel: 3, markerIds: [7] } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(opRow(instanceId(1))).toMatchObject({ clearance_level: 3, series_detached_at: null });
        expect(markersOn(instanceId(1))).toEqual([7]);
    });

    it('only clearance and markers: nothing else of the edit lands on it, and an edit with neither writes nothing on it', async () => {
        seed(SLIPPED);
        const res = await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(2), rev: 1, updates: { name: 'Renamed', clearanceLevel: 3 } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(opRow(instanceId(1))).toMatchObject({ name: 'Medical drill', clearance_level: 3 });
        h.written = [];
        await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(2), rev: 2, updates: { description: 'Next.' } });
        expect(h.written.map((w) => w.operationId)).toEqual([instanceId(2), instanceId(3)]);
    });

    it('one it could not save is named; one started, closed or changed by hand is passed by', async () => {
        seed(SLIPPED);
        h.failOn.set(instanceId(1), new Error('That one could not be saved.'));
        const named = await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(2), rev: 1, updates: { clearanceLevel: 3 } });
        expect(dataOf(named)).toMatchObject({ failed: [expect.objectContaining({ operationId: instanceId(1), words: 'That one could not be saved.' })] });
        h.failOn.clear();
        for (const over of [LIVE(), { status: 'Concluded' }, { series_detached_at: hoursAhead(-1) }] as Row[]) {
            world.fake.tables.operations = world.fake.tables.operations.filter((o) => !o.series_id);
            seed({ ...SLIPPED, ...over });
            const res = await as(ID.cmdr, 'operation:update_series', { operationId: instanceId(2), rev: 1, updates: { clearanceLevel: 3 } });
            expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
            expect(opRow(instanceId(1))?.clearance_level, JSON.stringify(over)).toBe(0);
            expect(dataOf(res), JSON.stringify(over)).toMatchObject({ failed: [] });
        }
    });
});

describe('operation:update on one instance', () => {
    const seedOne = () => { seedMixed(); return instanceId(5); };
    const stamp = (id: string) => opRow(id)?.series_detached_at;

    it('an order field that changes detaches it, and the next series edit passes it by', async () => {
        const id = seedOne();
        const res = await as(ID.cmdr, 'operation:update', { operationId: id, updates: { description: 'Only this one.' } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(stamp(id)).toBeTruthy();
        const edit = await as(ID.cmdr, 'operation:update_series', UPDATE({ operationId: instanceId(6) }));
        expect(edit.statusCode).toBe(200);
        expect(opRow(id)?.description).toBe('Only this one.');
        expect(dataOf<{ reached: string[] }>(edit).reached).toEqual([instanceId(6), instanceId(7)]);
    });

    it('a moved time does not', async () => {
        const id = seedOne();
        const res = await as(ID.cmdr, 'operation:update', { operationId: id, updates: { scheduledStart: hoursAhead(500), scheduledEnd: hoursAhead(502) } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(stamp(id)).toBeNull();
    });

    it('a dialog that sends its whole form with only the time changed does not: it compares what is stored', async () => {
        const id = seedOne();
        const row = opRow(id) as Row;
        const res = await as(ID.cmdr, 'operation:update', { operationId: id, updates: {
            name: row.name, type: row.type, description: ` ${String(row.description)} `, situation: row.situation, roe: row.roe, commsPlan: row.comms_plan,
            locationText: row.location_text, locationId: null, unitId: null, tracksUec: row.tracks_uec, additionalLocationTexts: [],
            clearanceLevel: 0, markerIds: [], scheduledStart: hoursAhead(500), scheduledEnd: hoursAhead(502),
        } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(stamp(id)).toBeNull();
    });

    it('Save on an unchanged text holding a live link does not: the title the editor puts on the link is not the order; another link is', async () => {
        const id = seedOne();
        const page = '5a6e0000-0000-4000-8000-0000000000aa';
        (opRow(id) as Row).description = `Read [[page:${page}]] first.`;
        // The stamp is written before the order (this world has no link tables, so the write itself is refused and takes its stamp back).
        const stamps = () => world.fake.calls.filter((c) => c.table === 'operations' && c.verb === 'update' && typeof c.patch?.series_detached_at === 'string').length;
        await as(ID.cmdr, 'operation:update', { operationId: id, updates: { description: `Read [[page:${page}|Ops handbook]] first.` } });
        expect(stamps()).toBe(0);
        await as(ID.cmdr, 'operation:update', { operationId: id, updates: { description: 'Read [[page:5a6e0000-0000-4000-8000-0000000000bb|Ops handbook]] first.' } });
        expect(stamps()).toBe(1);
    });

    it('a clearance or marker change detaches too, so the next series edit cannot lower it', async () => {
        const id = seedOne();
        expect((await as(ID.cmdr, 'operation:update', { operationId: id, updates: { clearanceLevel: 3, markerIds: [] } })).statusCode).toBe(200);
        expect(stamp(id)).toBeTruthy();
        const edit = await as(ID.cmdr, 'operation:update_series', UPDATE({ operationId: instanceId(6), updates: { clearanceLevel: 0 } }));
        expect(edit.statusCode).toBe(200);
        expect(opRow(id)?.clearance_level).toBe(3);

        const other = instanceId(7);
        expect((await as(ID.cmdr, 'operation:update', { operationId: other, updates: { markerIds: [7] } })).statusCode).toBe(200);
        expect(stamp(other)).toBeTruthy();
    });

    it('a setting the series does not keep does not, and what cannot be compared does: the safe way', async () => {
        const id = seedOne();
        expect((await as(ID.cmdr, 'operation:update', { operationId: id, updates: { commanderNotes: 'Mine.', maxParticipants: 4 } })).statusCode).toBe(200);
        expect(stamp(id)).toBeNull();
        failSelect('operations', (c) => c.startsWith('name, type, description'));
        expect((await as(ID.cmdr, 'operation:update', { operationId: id, updates: { name: 'Medical drill' } })).statusCode).toBe(200);
        expect(stamp(id)).toBeTruthy();
    });

    it('a refused edit takes the stamp back: nothing changed, so it still follows', async () => {
        const id = seedOne();
        const res = await as(ID.cmdr, 'operation:update', { operationId: id, updates: { unitId: 32 } });
        expect(res.statusCode).not.toBe(200);
        expect(stamp(id)).toBeNull();
    });

    it('an operation in no series is stamped by nothing', async () => {
        const res = await as(ID.cmdr, 'operation:update', { operationId: OP.draft, updates: { description: 'Changed.' } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(opRow(OP.draft)?.series_detached_at).toBeUndefined();
    });
});

describe('operation:stop_series', () => {
    it('stamps the row, and every future unbroken instance goes through the ONE delete path, its notices and its Discord with it', async () => {
        const { reachable, untouched } = seedMixed();
        // The draft goes too: it is future and unbroken. The past, the started and the detached stay.
        const removed = [instanceId(4), ...reachable];
        const stays = untouched.filter((id) => id !== instanceId(4));
        Object.assign(opRow(reachable[0]) as Row, { discord_event_id: 'ev1', discord_announcement_channel_id: '999', discord_announcement_message_id: '111' });
        world.fake.tables.operation_slot_assignments.push({ id: 71, operation_id: reachable[1], slot_id: 5, user_id: ID.flew1, status: 'applied' });
        world.fake.tables.fleet_bookings = [{ id: 'b0000000-0000-4000-8000-000000000001', organization_id: ORG, holder_kind: 'operation', holder_id: reachable[2], state: 'held', user_ship_id: 3, ended_at: null }];
        world.fake.tables.wiki_page_links = [{ id: 1, organization_id: ORG, from_kind: 'op_order', from_id: reachable[0] }];

        const res = await as(ID.cmdr, 'operation:stop_series', { operationId: reachable[0] });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(dataOf(res)).toMatchObject({ stopped: true, already: false, removed, failed: [] });
        expect(theSeries()).toMatchObject({ stopped_by: ID.cmdr, next_make_at: null });
        expect(theSeries().stopped_at).toBeTruthy();
        for (const id of removed) expect(opRow(id), id).toBeUndefined();
        for (const id of stays) expect(opRow(id), id).toBeTruthy();

        // The delete path's own work, none of which a bare DELETE would do.
        expect(h.discord).toEqual(expect.arrayContaining(['delete_event', 'delete_message']));
        const resolved = world.fake.tables.fleet_bookings[0];
        expect(resolved).toMatchObject({ state: 'cancelled', ended_reason: 'operation_deleted', ended_by: ID.cmdr });
        expect(world.fake.tables.wiki_page_links).toEqual([]);
        // Each delete tells its org the row is gone (`{}`, no read: nothing can open a deleted row), and the stop tells it once.
        expect(signals().filter((s) => JSON.stringify(s.payload) === '{}')).toHaveLength(removed.length + 1);
    });

    it('an instance that goes live during the stop stays, with its roster, and is named; its Discord post is not touched', async () => {
        world.fake.tables.operation_series = [seriesRow({ made: 3, next_make_at: hoursAhead(100) })];
        world.fake.tables.operations.push(instanceRow(1), instanceRow(2, { discord_event_id: 'ev2' }), instanceRow(3));
        h.beforeDelete = (id) => { if (id === instanceId(1)) Object.assign(opRow(instanceId(2)) as Row, LIVE()); };
        const res = await as(ID.cmdr, 'operation:stop_series', { operationId: instanceId(1) });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(opRow(instanceId(2))).toBeTruthy();
        expect(h.discord).toEqual([]);
        expect(dataOf(res)).toMatchObject({ removed: [instanceId(1), instanceId(3)], failed: [expect.objectContaining({ operationId: instanceId(2), words: SERIES_WORDS.moved })] });
    });

    it('the delete carries the conditions too: live, moved on or changed by hand at the last moment, 0 rows is named and never counted removed', async () => {
        for (const change of [LIVE(), { status: 'Concluded' }, { active_start_time: new Date().toISOString() }, { series_detached_at: new Date().toISOString() }] as Row[]) {
            world.fake.tables.operations = world.fake.tables.operations.filter((o) => !o.series_id);
            world.fake.tables.operation_series = [seriesRow({ made: 2, next_make_at: hoursAhead(100) })];
            world.fake.tables.operations.push(instanceRow(1), instanceRow(2));
            h.beforeDelete = (id) => { if (id === instanceId(2)) Object.assign(opRow(instanceId(2)) as Row, change); };
            const res = await as(ID.cmdr, 'operation:stop_series', { operationId: instanceId(1) });
            expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
            expect(opRow(instanceId(2)), JSON.stringify(change)).toBeTruthy();
            expect(dataOf(res), JSON.stringify(change)).toMatchObject({ removed: [instanceId(1)], failed: [expect.objectContaining({ operationId: instanceId(2), words: SERIES_WORDS.moved })] });
        }
    });

    it('operation:delete itself is not held to a series: staff still delete one changed by hand', async () => {
        world.fake.tables.operation_series = [seriesRow({ made: 2, next_make_at: hoursAhead(100) })];
        world.fake.tables.operations.push(instanceRow(1), instanceRow(2, { status: 'Planning', series_detached_at: hoursAhead(-1) }));
        expect((await as(ID.cmdr, 'operation:delete', { operationId: instanceId(2) })).statusCode).toBe(200);
        expect(opRow(instanceId(2))).toBeUndefined();
    });

    it('operation:delete takes the op\'s own Discord channel away first, while its row still names it', async () => {
        world.fake.tables.operation_series = [seriesRow({ made: 2, next_make_at: hoursAhead(100) })];
        world.fake.tables.operations.push(instanceRow(1), instanceRow(2));
        h.opChannelDrops.length = 0;
        h.beforeDelete = (id) => { expect(h.opChannelDrops).toEqual([id]); };
        expect((await as(ID.cmdr, 'operation:delete', { operationId: instanceId(2) })).statusCode).toBe(200);
        h.beforeDelete = null;
        expect(h.opChannelDrops).toEqual([instanceId(2)]);
        expect(opRow(instanceId(2))).toBeUndefined();
    });

    it('a failed read is said as one: nothing removed, never "changed by hand"', async () => {
        world.fake.tables.operation_series = [seriesRow({ made: 2, next_make_at: hoursAhead(100) })];
        world.fake.tables.operations.push(instanceRow(1), instanceRow(2));
        world.fake.faults['operations:column:discord_event_id'] = { code: '42703', message: 'column operations.discord_event_id does not exist' };
        const res = await as(ID.cmdr, 'operation:delete', { operationId: instanceId(2) });
        expect(res.statusCode).toBe(500);
        expect(JSON.stringify(res.body)).toContain('could not read this operation');
        expect(JSON.stringify(res.body)).not.toContain('42703');
        expect(opRow(instanceId(2))).toBeTruthy();
    });

    it('the fill makes nothing more once stopped', async () => {
        const { reachable } = seedMixed();
        theSeries().made = 7;
        expect((await as(ID.cmdr, 'operation:stop_series', { operationId: reachable[0] })).statusCode).toBe(200);
        const count = world.fake.tables.operations.length;
        await runOperationSeriesFill();
        expect(world.fake.tables.operations).toHaveLength(count);
        expect(theSeries().made).toBe(7);
    });

    it('a removal that fails is named and the rest go; a second press finishes it', async () => {
        const { reachable } = seedMixed();
        const client = world.fake.client as unknown as { from: (t: string) => Record<string, unknown> };
        const real = client.from;
        let failing = true;
        client.from = (t: string) => {
            const q = real(t);
            if (t === 'operations' && failing) {
                const del = (q.delete as () => Record<string, unknown>).bind(q);
                q.delete = () => {
                    const d = del();
                    const eq = (d.eq as (c: string, v: unknown) => unknown).bind(d);
                    d.eq = (c: string, v: unknown) => {
                        if (c === 'id' && v === reachable[1]) throw new Error('That one could not be removed.');
                        return eq(c, v);
                    };
                    return d;
                };
            }
            return q;
        };
        const res = await as(ID.cmdr, 'operation:stop_series', { operationId: reachable[0] });
        expect(res.statusCode).toBe(200);
        const out = dataOf<{ removed: string[]; failed: Array<{ operationId: string; words: string }> }>(res);
        expect(out.failed).toEqual([expect.objectContaining({ operationId: reachable[1], words: 'That one could not be removed.' })]);
        expect(out.removed).toEqual(expect.arrayContaining([reachable[0], reachable[2]]));
        expect(opRow(reachable[1])).toBeTruthy();

        failing = false;
        const again = await as(ID.cmdr, 'operation:stop_series', { operationId: reachable[1] });
        expect(again.statusCode).toBe(200);
        expect(dataOf(again)).toMatchObject({ already: true, removed: [reachable[1]], failed: [] });
        expect(opRow(reachable[1])).toBeUndefined();
    });

    it('who: a member, a Client, an ally\'s officer and an owner without the permission are refused, and nothing is stopped', async () => {
        const { reachable } = seedMixed();
        const member = await as(ID.member, 'operation:stop_series', { operationId: reachable[0] });
        expect(member.statusCode).toBe(403);
        expect(member.body?.message).toBe('Insufficient permissions');
        for (const who of [ID.client, ID.allyOfficer]) {
            expect((await as(who, 'operation:stop_series', { operationId: reachable[0] })).statusCode, String(who)).not.toBe(200);
        }
        (opRow(reachable[0]) as Row).owner_id = ID.member;
        expect((await as(ID.member, 'operation:stop_series', { operationId: reachable[0] })).statusCode).toBe(403);
        expect(theSeries().stopped_at).toBeNull();
        expect(opRow(reachable[0])).toBeTruthy();
    });

    it('the instance it names must be in the plan class: a started one is refused', async () => {
        seedMixed();
        const res = await as(ID.cmdr, 'operation:stop_series', { operationId: instanceId(2) });
        expect(res.statusCode).toBe(409);
        expect((res.body as { code?: string }).code).toBe('OP_ORDER_FROZEN');
        expect(theSeries().stopped_at).toBeNull();
    });

    it('an operation in no series says so', async () => {
        const res = await as(ID.cmdr, 'operation:stop_series', { operationId: OP.draft });
        expect(res.statusCode).toBe(409);
        expect(res.body?.message).toBe(SERIES_WORDS.none);
    });
});

describe('who reads a series: an explicit embed, in the projection\'s allowlist, so a withheld one is simply absent', () => {
    const EMBED = { id: SERIES, every_weeks: 1, weekday: 2, local_time: '20:00:00', time_zone: 'Europe/London', occurrences: 8, made: 3, rev: 4, next_make_at: hoursAhead(1), stopped_at: null };
    const ops = (res: { body: Record<string, unknown> | undefined }): Array<Record<string, unknown>> => (dataOf<{ operations?: Array<Record<string, unknown>> }>(res).operations ?? []);
    const readOps = async (who: number) => {
        const res = await read(who, { subset: 'operations' });
        expect(res.statusCode, JSON.stringify(res.body).slice(0, 300)).toBe(200);
        return (res.body as { operations?: Array<Record<string, unknown>> }).operations ?? ops(res);
    };
    const seedRead = (over: Row = {}) => {
        world.fake.tables.operation_series = [seriesRow()];
        world.fake.tables.operations.push(instanceRow(3, { series: EMBED, ...over }));
        return instanceId(3);
    };

    it('the list asks for the rule by name and never for the payload', async () => {
        seedRead();
        await readOps(ID.cmdr);
        const asked = world.fake.calls.filter((c) => c.table === 'operations' && c.verb === 'select' && String(c.columns).includes('participants:')).map((c) => String(c.columns));
        expect(asked.length).toBeGreaterThan(0);
        for (const cols of asked) {
            expect(cols).toContain('series:operation_series!operations_series_fkey(');
            expect(cols).not.toContain('payload');
        }
    });

    it('staff read the rule and its clock; a member reads the rule alone, rebuilt from the allowlist', async () => {
        const id = seedRead({ series_seq: 3, series_detached_at: hoursAhead(-1), participants: [] });
        const staff = (await readOps(ID.cmdr)).find((o) => o.id === id) as Record<string, unknown>;
        expect(staff.series).toEqual({
            id: SERIES, everyWeeks: 1, weekday: 2, localTime: '20:00', timeZone: 'Europe/London', occurrences: 8, stopped: false,
            rev: 4, made: 3, fillStopped: false, draftsHeld: 0,
        });
        expect(staff.seriesSeq).toBe(3);
        expect(staff.seriesDetachedAt).toBeTruthy();
        const member = (await readOps(ID.member)).find((o) => o.id === id) as Record<string, unknown>;
        expect(member.series).toEqual({ id: SERIES, everyWeeks: 1, weekday: 2, localTime: '20:00', timeZone: 'Europe/London', occurrences: 8, stopped: false });
    });

    it('the detail read carries it too, by name and never the payload: "3 of 8" on a record opened from a link has no list row under it', async () => {
        const id = seedRead({ series_seq: 3 });
        const res = await as(ID.cmdr, 'operation:get_details', { operationId: id });
        expect(res.statusCode, JSON.stringify(res.body).slice(0, 300)).toBe(200);
        const staff = dataOf<Record<string, unknown>>(res);
        expect(staff).toMatchObject({ seriesSeq: 3, series: { id: SERIES, rev: 4, made: 3, occurrences: 8 } });
        const asked = world.fake.calls.filter((c) => c.table === 'operations' && c.verb === 'select' && String(c.columns).includes('split_basis')).map((c) => String(c.columns));
        expect(asked.length).toBeGreaterThan(0);
        for (const cols of asked) {
            expect(cols).toContain('series:operation_series!operations_series_fkey(');
            expect(cols).not.toContain('payload');
        }
        const member = dataOf<Record<string, unknown>>(await as(ID.member, 'operation:get_details', { operationId: id }));
        expect(member.series).toEqual({ id: SERIES, everyWeeks: 1, weekday: 2, localTime: '20:00', timeZone: 'Europe/London', occurrences: 8, stopped: false });
    });

    it('a stopped fill says so to staff; a member is not told', async () => {
        const id = seedRead({ series: { ...EMBED, next_make_at: null } });
        const staff = (await readOps(ID.cmdr)).find((o) => o.id === id) as { series: Record<string, unknown> };
        expect(staff.series.fillStopped).toBe(true);
        const member = (await readOps(ID.member)).find((o) => o.id === id) as { series: Record<string, unknown> };
        expect('fillStopped' in member.series).toBe(false);
        // Spent is not stopped: the rule made everything it could.
        world.fake.tables.operations = world.fake.tables.operations.filter((o) => o.id !== id);
        const again = seedRead({ series: { ...EMBED, made: 8, next_make_at: null } });
        const staff2 = (await readOps(ID.cmdr)).find((o) => o.id === again) as { series: Record<string, unknown> };
        expect(staff2.series.fillStopped).toBe(false);
    });

    it('a series counts its drafts for staff; a read that fails says it could not tell, never 0', async () => {
        const id = seedRead();
        world.fake.tables.operations.push(instanceRow(4, { status: 'Planning', series: EMBED }), instanceRow(5, { status: 'Planning', series: EMBED }));
        const staff = (await readOps(ID.cmdr)).find((o) => o.id === id) as { series: Record<string, unknown> };
        expect(staff.series.draftsHeld).toBe(2);
        failSelect('operations', 'series_id');
        const blind = (await readOps(ID.cmdr)).find((o) => o.id === id) as { series: Record<string, unknown> };
        expect(blind.series.draftsHeld).toBeNull();
    });

    it('a PIN stub carries no series; a hidden instance is not there at all; a draft is not there for a member', async () => {
        const pin = seedRead({ is_special: true, join_code: 'X9' });
        const stub = (await readOps(ID.member)).find((o) => o.id === pin) as Record<string, unknown>;
        expect(stub.withheld).toBe('code');
        for (const key of ['series', 'seriesSeq', 'seriesDetachedAt']) expect(key in stub, key).toBe(false);

        world.fake.tables.operations = world.fake.tables.operations.filter((o) => o.id !== pin);
        const hidden = seedRead({ clearance_level: 3 });
        expect((await readOps(ID.member)).some((o) => o.id === hidden)).toBe(false);

        world.fake.tables.operations = world.fake.tables.operations.filter((o) => o.id !== hidden);
        const draft = seedRead({ status: 'Planning' });
        expect((await readOps(ID.member)).some((o) => o.id === draft)).toBe(false);
    });

    it('an ally reading the mirror of an instance they were invited to gets no series', async () => {
        const id = seedRead({ is_joint: true, allied_orgs: [{ id: 5, operation_id: instanceId(3), organization_id: 'bbbbbbbb-0000-4000-8000-000000000002', accepted: true }] });
        world.fake.tables.operation_allied_orgs.push({ id: 5, operation_id: id, organization_id: 'bbbbbbbb-0000-4000-8000-000000000002', accepted: true, invited_at: hoursAhead(-1) });
        const mirror = (await readOps(ID.allyOfficer)).find((o) => o.id === id) as Record<string, unknown>;
        expect(mirror?.mirror).toBe(true);
        for (const key of ['series', 'seriesSeq', 'seriesDetachedAt']) expect(key in mirror, key).toBe(false);
    });
});
