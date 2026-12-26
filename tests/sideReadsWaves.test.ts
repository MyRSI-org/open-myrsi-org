// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';

// =============================================================================
// Four readers start a read beside the one before it instead of after it. Every success answer is the one e28651d gave
// (its sha1, recorded there); the statements and waves are pinned as N, was M; and each failure path pins the
// statements it now spends (the wasted side reads) against what it spent then.
//
//   - Page 1's blocked sources and cleared count, and the place under a place filter, beside the Index's own call.
//   - The register's held bookings and retired count beside the hulls; the org-wide bookings read (hullIds null)
//     keyset on (starts_at, id) with its count on the first page.
//   - The Tasked and heartbeat reads beside the eligibility read, from the live ids before it, then kept to the
//     eligible.
// =============================================================================

type Client = { from: (t: string) => unknown; rpc: (fn: string, a: Record<string, unknown>) => unknown };
const h = vi.hoisted(() => ({ client: null as null | Client }));

vi.mock('../lib/supabaseServer.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    supabase: {
        from: (t: string) => (h.client as Client).from(t),
        rpc: (fn: string, a: Record<string, unknown>) => (h.client as Client).rpc(fn, a),
    },
}));

const { cache } = await import('../lib/cache');
const { heldFrom, inWaves } = await import('./helpers/statementWaves');
const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
const IF = await import('./fixtures/intelReadsFake');
const { intelReaderOf } = await import('../lib/intelReader');
const { readIntelIndex } = await import('../lib/db/intel/reads/index');
const { countClearedRecords } = await import('../lib/db/intel/reads/records');
const { encodeIndexCursor } = await import('../lib/intelReads');
const { readRegister, readBookings } = await import('../lib/db/fleetReads');
const { getDutyBoard } = await import('../lib/db/duty');
const { ACTIVE_REQUEST_STATUSES } = await import('../lib/requestStates');

const sha = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 10);
type Row = Record<string, unknown>;

/** Statements counted, the fake's `from` and `rpc` held a wave at a time. */
function install(inner: Client): void {
    h.client = {
        from: heldFrom(inner.from),
        rpc: (fn, a) => heldFrom(() => ({ then: (f: (x: unknown) => unknown, r?: (e: unknown) => unknown) => Promise.resolve(inner.rpc(fn, a)).then(f, r) }))(`rpc:${fn}`),
    };
}

/** The answer's sha1, its waves and statements. */
async function measure<T>(run: () => Promise<T>): Promise<{ sha: string; waves: number; statements: number }> {
    const { answer, waves } = await inWaves(run);
    return { sha: sha(answer), waves: waves.length, statements: waves.flat().length };
}

/** Let the reads a failure left running finish (nothing is held outside inWaves). */
const drain = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

/** Statements a failed read sends, the reads started beside it included. */
async function spentOnFailure(run: () => Promise<unknown>, sent: () => number): Promise<number> {
    const from = sent();
    await expect(run()).rejects.toThrow();
    await drain();
    return sent() - from;
}

// ── The Index ─────────────────────────────────────────────────────────────────────────────────────

const PARTNER = '0000aaaa-0000-4000-8000-000000000009';
const FEED = 'feed0000-0000-4000-8000-000000000001';
const SUBJECT = '5ab1ec70-0000-4000-8000-000000000101';
const rec = (n: number, over: Row) => IF.record(SUBJECT, { id: `4ec04d00-0000-4000-8000-${String(n).padStart(12, '0')}`, created_at: '2026-10-02T10:00:00.000Z', ...over });
const INTEL_TABLES: Record<string, Row[]> = {
    intel_reports: [
        rec(1, { classification_level: 0 }), rec(2, { classification_level: 4 }), rec(3, { classification_level: 4, created_by_id: 11 }),
        rec(4, { origin: 'ext', created_by_id: null, source_feed_id: FEED }),
    ],
    intel_report_limiting_markers: [],
    intel_source_tiers: [{ id: '0000bbbb-0000-4000-8000-000000000001', organization_id: IF.ORG, partner_organization_id: PARTNER, feed_id: null, tier: 'blocked' }],
    trusted_intel_feeds: [{ id: FEED, organization_id: IF.ORG, partner_organization_id: PARTNER }],
    platform_locations: [{ id: 3, name: 'Lorville', path: 'Stanton > Lorville', parent_id: null, kind: 'city' }],
};
const FIGURES = { hostile: 1, underWatch: 0, goingStale: 0, total: 1, awaiting: 0, oldestAwaitingAt: null, filedWeek: 1, filedWeekMembers: 1, filedWeekSources: 0 };
const INDEX_ROW = { id: SUBJECT, kind: 'person', handle: 'Pilot', word: 'caution', rank: 2, confidence: 'confirmed', clearsAll: true, records: 3, lastAt: '2026-10-10T10:00:00+00:00', openAdvisory: false, nextStepAt: null };
const NONE = { q: null, words: null, kind: null, tag: null, advisory: null, decaying: null, source: null, place: null };
const PAGE2 = encodeIndexCursor({ rank: 1, last: null, id: SUBJECT });

function intelWorld(rpcFails = false) {
    const fake = IF.makeIntelReadsFake(INTEL_TABLES);
    fake.state.rpc.intel_index_page = () => (rpcFails
        ? { data: null, error: { code: 'XX000', message: 'boom' } }
        : { data: { rows: [INDEX_ROW], next: null, counts: { caution: 1 }, figures: FIGURES, above: 1 }, error: null });
    install(fake.client);
    return { fake, sent: () => fake.state.requests.length + fake.state.rpcCalls.length };
}
const member = intelReaderOf({ id: 11, permissions: ['intel:view'], clearanceLevel: { level: 1 } });
const manager = intelReaderOf({ id: 11, permissions: ['intel:manage'], clearanceLevel: { level: 1 } });
type IntelCase = { reader: typeof member; place: number | null; after: string | null };
const INTEL_CASES: Record<string, IntelCase> = {
    'member, page 1': { reader: member, place: null, after: null },
    'member, page 1, a place': { reader: member, place: 3, after: null },
    'intel:manage, page 1': { reader: manager, place: null, after: null },
    'member, page 2': { reader: member, place: null, after: PAGE2 },
    'member, page 2, a place': { reader: member, place: 3, after: PAGE2 },
};
const INTEL_PINS: Record<string, { sha: string; now: [number, number]; was: [number, number] }> = {
    'member, page 1': { sha: '6d95a88702', now: [3, 5], was: [5, 5] },
    'member, page 1, a place': { sha: '87f468fafa', now: [3, 6], was: [6, 6] },
    'intel:manage, page 1': { sha: '2dc7eb6d1f', now: [3, 4], was: [4, 4] },
    'member, page 2': { sha: '7defd04916', now: [1, 1], was: [1, 1] },
    'member, page 2, a place': { sha: '871c78c8eb', now: [1, 2], was: [2, 2] },
};
const readIndex = (c: IntelCase) => readIntelIndex(IF.ORG, c.reader, { filters: { ...NONE, place: c.place }, limit: 25, after: c.after });

describe('the Index: page 1\'s side reads beside its call, the cleared count\'s legs together', () => {
    it.each(Object.keys(INTEL_CASES).map((k) => [k]))('%s: the answer as it was, waves and statements N, was M', async (key) => {
        intelWorld();
        const got = await measure(() => readIndex(INTEL_CASES[key]));
        expect([got.sha, got.waves, got.statements]).toEqual([INTEL_PINS[key].sha, ...INTEL_PINS[key].now]);
    });

    it('the cleared count alone: its two legs in one wave (2 statements, 1 wave; was 2 waves)', async () => {
        intelWorld();
        const blocked = { feedIds: [FEED], orgIds: [PARTNER] };
        const got = await inWaves(() => countClearedRecords(IF.ORG, member, blocked, {}));
        expect([got.answer, got.waves.length, got.waves.flat().length]).toEqual([2, 1, 2]);
    });

    // Here the blocked partner's feeds are one more read; with no blocked partner it is 4 and 3 on page 1.
    it('a failed Index call: what was started beside it is spent (page 1: 6 with a place, 5 without; page 2 with a place: 2; each was 1)', async () => {
        const w = intelWorld(true);
        expect(await spentOnFailure(() => readIndex(INTEL_CASES['member, page 1, a place']), w.sent)).toBe(6);
        expect(await spentOnFailure(() => readIndex(INTEL_CASES['member, page 1']), w.sent)).toBe(5);
        expect(await spentOnFailure(() => readIndex(INTEL_CASES['member, page 2, a place']), w.sent)).toBe(2);
        expect(await spentOnFailure(() => readIndex(INTEL_CASES['member, page 2']), w.sent)).toBe(1);
    });

    it('a failed blocked-sources read is still the failure, and the place read beside it is spent (3 statements, was 2)', async () => {
        const w = intelWorld();
        w.fake.state.faults.intel_source_tiers = { code: 'XX000', message: 'boom' };
        await expect(readIndex(INTEL_CASES['member, page 1, a place'])).rejects.toThrow(/blocked sources/);
        expect(await spentOnFailure(() => readIndex(INTEL_CASES['member, page 1, a place']), w.sent)).toBe(3);
    });
});

// ── The Fleet register ──────────────────────────────────────────────────────────────────────────────────────

const FORG = '00000000-0000-4000-8000-0000000000f1';
const FNOW = Date.parse('2026-12-10T12:00:00.000Z');
const roles = (org: string): Row[] => ['Admin', 'Dispatcher', 'Member', 'Client'].map((name, i) => ({ id: 1 + i, organization_id: org, name, is_system: true }));
const hull = (id: number, userId: number, over: Row = {}): Row => ({
    id, organization_id: FORG, user_id: userId, ship_id: 7, custom_name: `Hull ${id}`, loadout_notes: null, status: 'Active', is_primary: false,
    created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', claim_level: 'visible', condition: 'flyable', berth_id: null,
    cover_until: null, cover_lti: false, cover_told: null, org_owned: false, lent_out: false, in_storage: false, archived_at: null, archive_reason: null,
    ship: { id: 7, name: 'Cutlass', manufacturer: 'Drake', role: 'Fighter', career: 'Combat', size: 'small', crew_min: 1, crew_max: 2, cargo_capacity: 46, image_url: null },
    owner: { id: userId, name: `Member ${userId}`, avatar_url: null, role_id: 3, deleted_at: null }, ...over,
});
const booking = (id: number, shipId: number, startsAt: string, endsAt: string): Row => ({
    id: `b0000000-0000-4000-8000-${String(id).padStart(12, '0')}`, organization_id: FORG, user_ship_id: shipId, holder_kind: 'operation', holder_id: 'op-1',
    starts_at: startsAt, ends_at: endsAt, state: 'held', requested_until: null, created_by: 21,
});
type FleetShape = { held?: boolean; hullsFail?: boolean; clientUnplaced?: boolean };

function fleetWorld(shape: FleetShape) {
    const fake = makeFakePostgrest();
    fake.logic = true;
    fake.tables = {
        roles: shape.clientUnplaced ? roles(FORG).slice(0, 3) : roles(FORG),
        user_ships: [hull(1, 21), hull(2, 22), hull(3, 22, { claim_level: 'private' }), hull(4, 23, { archived_at: '2026-02-01T00:00:00.000Z' }), hull(5, 24, { owner: { id: 24, name: 'C', avatar_url: null, role_id: 4, deleted_at: null } })],
        fleet_bookings: shape.held ? [booking(1, 1, '2026-12-10T10:00:00.000Z', '2026-12-10T14:00:00.000Z'), booking(2, 2, '2026-12-11T10:00:00.000Z', '2026-12-11T14:00:00.000Z')] : [],
    };
    install({ from: fake.supabase.from, rpc: async () => ({ data: null, error: null }) });
    return fake;
}
const officer = { id: 21, permissions: ['fleet:view', 'fleet:manage'] };
const readFleet = () => readRegister(FORG, officer, FNOW);

const FLEET_PINS: Record<string, { sha: string; now: [number, number]; was: [number, number] }> = {
    'nothing held': { sha: '8ae3dd17b9', now: [1, 3], was: [2, 3] },
    'a hull held now': { sha: '978ae7b5b4', now: [1, 3], was: [3, 4] },
};

describe('the Fleet register: the held bookings and retired count beside the hulls', () => {
    beforeEach(() => cache.clear());

    it.each([['nothing held', false], ['a hull held now', true]] as const)('%s, warm: the answer as it was, waves and statements N, was M', async (key, held) => {
        fleetWorld({ held });
        await readFleet(); // warm: the system roles are cached
        const got = await measure(readFleet);
        expect([got.sha, got.waves, got.statements]).toEqual([FLEET_PINS[key].sha, ...FLEET_PINS[key].now]);
    });

    it('a failed hulls read: everything unavailable, the two side reads spent (3 statements, was 1)', async () => {
        const fake = fleetWorld({ held: true });
        await readFleet();
        fake.failEmbed('user_ships', 'platform_ships'); // the hulls read alone embeds the model
        const from = fake.calls.length;
        const view = await readFleet();
        await drain();
        expect(view).toEqual({ hulls: { status: 'unavailable' }, funnel: { status: 'unavailable' }, privateByCapability: { status: 'unavailable' } });
        expect(fake.calls.length - from).toBe(3);
    });

    it('a Client role that cannot be placed: everything unavailable, the two side reads spent (5 statements, was 3)', async () => {
        const fake = fleetWorld({ held: true, clientUnplaced: true });
        const from = fake.calls.length;
        const view = await readFleet();
        await drain();
        expect(view).toEqual({ hulls: { status: 'unavailable' }, funnel: { status: 'unavailable' }, privateByCapability: { status: 'unavailable' } });
        expect(fake.calls.length - from).toBe(5);
    });

    it('the org-wide bookings read: one statement, its count on the first page (was a count then a page)', async () => {
        const fake = fleetWorld({ held: true });
        const from = fake.calls.length;
        const rows = await readBookings(FORG, { hullIds: null, states: ['held'], endsAfter: '2026-12-01T00:00:00.000Z' });
        expect(rows.map((r) => r.user_ship_id)).toEqual([1, 2]);
        expect(fake.calls.length - from).toBe(1);
    });
});

// ── The duty board ──────────────────────────────────────────────────────────────────────────────────────────

const DORG = '00000000-0000-4000-8000-0000000000d1';
const DNOW = Date.now();
const at = (ms: number) => new Date(DNOW + ms).toISOString();
const shift = (n: number, userId: number): Row => ({
    id: `5f000000-0000-4000-8000-${String(n).padStart(12, '0')}`, organization_id: DORG, user_id: userId, capability: 'combat', started_at: at(-3_600_000),
    ends_at: at(3_600_000 + n * 60_000), topped_up_at: null, ended_at: null, ended_reason: null, cleared_by: null,
});
const dutyUser = (id: number, roleId: number): Row => ({ id, organization_id: DORG, role_id: roleId, deleted_at: null });
type DutyShape = { holders: Array<[number, number]>; usersFail?: boolean };

function dutyWorld(shape: DutyShape) {
    const fake = makeFakePostgrest();
    fake.tables = {
        roles: roles(DORG).map((r) => ({ ...r, organization_id: DORG })),
        duty_shifts: shape.holders.map(([userId], i) => shift(i + 1, userId)),
        users: shape.holders.map(([userId, roleId]) => dutyUser(userId, roleId)),
        service_requests: [{ id: 'SR-0001', organization_id: DORG, status: ACTIVE_REQUEST_STATUSES[0], responders: shape.holders.filter((_, i) => i !== 1).map(([userId]) => ({ user_id: userId })) }],
        user_presence: shape.holders.map(([userId], i) => ({ organization_id: DORG, user_id: userId, last_active_at: at(i === 1 ? -7_200_000 : -60_000) })),
    };
    install({ from: fake.supabase.from, rpc: async () => ({ data: null, error: null }) });
    return fake;
}
const SETTINGS = { mode: 'availability' as const, timeoutMinutes: 15 };
const dispatcher = { id: 31, permissions: ['request:dispatch', 'user:toggle_duty'], roleId: 2 };
const dutyMember = { id: 32, permissions: ['user:toggle_duty'], roleId: 3 };
const board = (viewer: typeof dispatcher) => getDutyBoard(DORG, viewer, { clientRoleId: 4, settings: SETTINGS });
const stable = (b: Awaited<ReturnType<typeof board>>) => ({ ...b, shifts: b.shifts.map((s) => ({ ...s, startedAt: 'x', endsAt: 'x' })) });

const DUTY_PINS: Record<string, { sha: string; now: [number, number]; was: [number, number] }> = {
    'dispatch, two on duty': { sha: '0a448a1d57', now: [3, 6], was: [4, 6] },
    'a member, two on duty': { sha: '5aa10daefb', now: [3, 5], was: [4, 5] },
    'dispatch, nobody on duty': { sha: '6e14a43d11', now: [1, 2], was: [1, 2] },
};
const DUTY_CASES: Record<string, [typeof dispatcher, DutyShape]> = {
    'dispatch, two on duty': [dispatcher, { holders: [[41, 3], [42, 3], [43, 4]] }],
    'a member, two on duty': [dutyMember, { holders: [[41, 3], [42, 3], [43, 4]] }],
    'dispatch, nobody on duty': [dispatcher, { holders: [] }],
};

describe('the duty board: Tasked and the heartbeat beside the eligibility read', () => {
    beforeEach(() => cache.clear());

    it.each(Object.keys(DUTY_CASES).map((k) => [k]))('%s, warm: the answer as it was, waves and statements N, was M', async (key) => {
        const [viewer, shape] = DUTY_CASES[key];
        dutyWorld(shape);
        await board(viewer); // warm: the system roles are cached
        const { answer, waves } = await inWaves(() => board(viewer));
        expect([sha(stable(answer)), waves.length, waves.flat().length]).toEqual([DUTY_PINS[key].sha, ...DUTY_PINS[key].now]);
    });

    it('every live holder ineligible: the board is empty, and the two side reads are spent (6 statements, was 4)', async () => {
        const fake = dutyWorld({ holders: [[43, 4]] });
        await board(dispatcher);
        const from = fake.calls.length;
        const b = await board(dispatcher);
        expect([b.onDutyCount, b.shifts, b.unknown]).toEqual([0, [], undefined]);
        expect(fake.calls.length - from).toBe(6);
    });

    // A side read is judged only when an eligible live holder needs it, so its failure is the board's only where e28651d's
    // read (of the eligible alone) would have been sent; a wider read that fails is asked again of the eligible, and that
    // read decides as e28651d's one read did (there, with that one read failed, the board said unknown).
    const failTasked = (fake: ReturnType<typeof dutyWorld>, times: number) => {
        const n = fake.calls.filter((c) => c.table === 'service_requests').length;
        for (let i = 1; i <= times; i++) fake.failOn('service_requests', n + i);
    };
    const failedBoard = async (shape: DutyShape, times: number) => {
        const fake = dutyWorld(shape);
        await board(dispatcher);
        failTasked(fake, times);
        const from = fake.calls.length;
        const b = await board(dispatcher);
        await drain();
        return { b, statements: fake.calls.length - from };
    };

    it('every live holder ineligible and the Tasked read failing: the board stands (6 statements, was 4)', async () => {
        const { b, statements } = await failedBoard({ holders: [[43, 4]] }, 1);
        expect([b.onDutyCount, b.shifts, b.unknown, statements]).toEqual([0, [], undefined, 6]);
    });

    it('a holder dropped and the wider Tasked read failing: Tasked asked again of the eligible, which decides (7 statements, was 6)', async () => {
        const { b, statements } = await failedBoard(DUTY_CASES['dispatch, two on duty'][1], 1);
        expect([sha(stable(b)), statements]).toEqual([DUTY_PINS['dispatch, two on duty'].sha, 7]);
    });

    it('a holder dropped and both Tasked reads failing: unknown (7 statements, was 6)', async () => {
        const { b, statements } = await failedBoard(DUTY_CASES['dispatch, two on duty'][1], 2);
        expect([b.unknown, statements]).toEqual([true, 7]);
    });

    it('no holder dropped and the Tasked read failing: unknown, as it was (5 statements, was 5)', async () => {
        const { b, statements } = await failedBoard({ holders: [[41, 3], [42, 3]] }, 1);
        expect([b.unknown, statements]).toEqual([true, 5]);
    });

    it('a failed eligibility read: the board says unknown, and the two side reads are spent (5 statements, was 3)', async () => {
        const fake = dutyWorld({ holders: [[41, 3]] });
        await board(dispatcher);
        fake.failOn('users', fake.calls.filter((c) => c.table === 'users').length + 1);
        const from = fake.calls.length;
        const b = await board(dispatcher);
        await drain();
        expect(b.unknown).toBe(true);
        expect(fake.calls.length - from).toBe(5);
    });
});
