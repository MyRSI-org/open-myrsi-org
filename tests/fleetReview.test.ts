// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Call, FakeFleetDb, Row } from './fixtures/fleetDb';

// =============================================================================
// The review's findings, each pinned by the behaviour that was wrong (tests/fleetServer.test.ts's fake and world; the
// same in-memory spine). Interleavings are staged by running a step BETWEEN two statements of the code under test
// (`between`), the way a second request would land there.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    notified: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    h.db = makeFleetDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/notifications.js', () => ({
    notify: async (input: Record<string, unknown>) => {
        h.notified.push(input);
        const to = input.to as { users?: number[] };
        const ids = to.users ?? [-1];
        for (const userId of ids) {
            h.db.tables.notifications.push({
                id: 90_000 + h.db.tables.notifications.length, organization_id: input.organizationId, user_id: userId, type: input.type, title: input.title,
                body: input.body ?? null, link: input.link ?? null, metadata: null, kind: input.kind, category: input.category, source: input.source ?? null,
                source_id: input.sourceId ?? null, voice: null, resolved_at: null, resolved_by: null, created_at: new Date().toISOString(), read: false,
            });
        }
        return { recipientIds: ids, notificationIds: [] };
    },
    resolveNotifications: async (input: { organizationId: string; source: string; sourceId?: string; resolvedBy: { by: string; userId?: number; reason?: string } }) => {
        let n = 0;
        for (const r of h.db.tables.notifications) {
            if (r.organization_id === input.organizationId && r.source === input.source && r.source_id === input.sourceId && r.kind === 'action' && r.resolved_at === null) {
                r.resolved_at = new Date().toISOString();
                r.resolved_by = input.resolvedBy.by === 'user' ? `user:${input.resolvedBy.userId}` : `system:${input.resolvedBy.reason}`;
                n++;
            }
        }
        return n;
    },
}));
vi.mock('../lib/db/opPhase.js', () => ({ memberSeesOperation: async () => true }));

const W = await import('./fixtures/fleetWorld');
const { ORG, OTHER, OP, M, HULL, BERTH, A, HOUR, DAY, isoIn, dayIn } = W;
const { cache } = await import('../lib/cache');
const { SecurityDenial } = await import('../lib/errors');
const reads = await import('../lib/db/fleetReads');
const reg = await import('../lib/db/fleetRegister');
const req = await import('../lib/db/fleetRequests');
const berths = await import('../lib/db/fleetBerths');
const bookings = await import('../lib/db/fleetBookings');
const opSeats = await import('../lib/db/opSeats');
const { runFleetClock, FLEET_CLOCK_BATCH } = await import('../lib/db/sweeps/fleet');
const { hullHistoryCursorOf } = await import('../lib/db/fleetHistory');

const rows = (t: string): Row[] => h.db.tables[t] ?? [];
const hullRow = (id: number) => rows('user_ships').find((r) => r.id === id) as Row;
const openActions = (bookingId: string) => rows('notifications').filter((r) => r.kind === 'action' && r.source_id === bookingId && r.resolved_at === null);
const openOn = (userShipId: number) => rows('fleet_bookings').filter((r) => r.user_ship_id === userShipId && (r.state === 'held' || r.state === 'requested'));

/** Run `step` once, right after the first statement `match` names settles (a second request landing between two writes). */
function between(match: (c: Call) => boolean, step: () => void): void {
    type Then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => unknown;
    const client = h.db.client as unknown as { from: (t: string) => { then: Then } };
    const real = client.from;
    let fired = false;
    client.from = (t: string) => {
        const b = real(t);
        const then = b.then.bind(b);
        b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => then((v: unknown) => {
            const last = h.db.calls[h.db.calls.length - 1];
            if (!fired && last && match(last)) { fired = true; step(); }
            return res(v);
        }, rej);
        return b;
    };
}
let bookingSeq = 0;
const heldRow = (userShipId: number, extra: Row = {}): Row => ({
    id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(++bookingSeq).padStart(12, '0')}`, organization_id: ORG, user_ship_id: userShipId, holder_kind: 'operation', holder_id: OP,
    starts_at: isoIn(2 * DAY), ends_at: isoIn(2 * DAY + HOUR), state: 'held', ended_at: null, ended_reason: null, ended_by: null, created_by: M.admin,
    created_at: isoIn(-HOUR), requested_until: null, approved_at: null, approved_by: null, ...extra,
});

let realFrom: unknown;
beforeEach(() => {
    if (realFrom) (h.db.client as { from: unknown }).from = realFrom;
    realFrom = (h.db.client as { from: unknown }).from;
    W.seedWorld(h.db);
    cache.clear();
    h.notified = [];
});

describe('The hull record is the owner\'s or a fleet viewer\'s', () => {
    const ownOnly = { ...A.peer, permissions: ['fleet:manage_own'] };
    it('fleet:manage_own alone opens the viewer\'s own hull, and no one else\'s Visible, Pledge, Loan out or org-owned hull', async () => {
        expect(await reads.readHullRecord(ORG, ownOnly, HULL.workhorse, null)).not.toBeNull();
        for (const id of [HULL.albatross, HULL.mercy, HULL.apollo]) expect(await reads.readHullRecord(ORG, ownOnly, id, null), `hull ${id}`).toBeNull();
    });
    it('a flag never offers a write the dispatcher refuses: fleet:manage without fleet:manage_own gets no owner-gated control', async () => {
        const staffOnly = { ...A.officer, permissions: ['fleet:view', 'fleet:manage'] };
        // APOLLO is org-owned: with fleet:manage_own the officer edits, retires and books it (the control below).
        expect((await reads.readHullRecord(ORG, A.officer, HULL.apollo, null))?.can).toMatchObject({ edit: true, reportOrMove: true, retire: true, book: true });
        expect((await reads.readHullRecord(ORG, staffOnly, HULL.apollo, null))?.can).toMatchObject({ setClaim: false, edit: false, reportOrMove: false, retire: false, book: false });
        // The staff-gated asks stay on fleet:manage alone (the dispatcher gates them there).
        const shared = (await reads.readHullRecord(ORG, staffOnly, HULL.albatross, null))?.can;
        expect(shared?.reportOrMove).toBe(false);
        expect(shared?.askClaim || shared?.requestBooking).toBe(true);
    });
    it('a fleet viewer still opens a shared hull (the control)', async () => {
        expect((await reads.readHullRecord(ORG, A.peer, HULL.albatross, null))?.hull.id).toBe(HULL.albatross);
        expect((await reads.readHullRecord(ORG, { ...A.peer, permissions: ['fleet:manage'] }, HULL.albatross, null))?.hull.id).toBe(HULL.albatross);
    });
});

describe('The berth warning never counts a private hull', () => {
    it('a move to a berth whose only other hull is private gives no over-capacity warning; the same hull shared does', async () => {
        // Hangar A (capacity 2) holds ALBATROSS (shared) and GHOST (private): the view says 1 occupant.
        const view = await berths.readBerths(ORG);
        expect(view.berths.status === 'ok' && view.berths.rows.find((b) => b.id === BERTH.hangarA)?.occupants).toBe(1);
        const out = await reg.moveBerth({ organizationId: ORG, actor: A.officer, userShipId: HULL.workhorse, berthId: BERTH.hangarA });
        expect(out.warnings).toEqual([]);
        // The control: GHOST shared → it counts, and the next move over capacity warns.
        hullRow(HULL.ghost).claim_level = 'visible';
        const out2 = await reg.moveBerth({ organizationId: ORG, actor: A.officer, userShipId: HULL.apollo, berthId: BERTH.hangarA });
        expect(out2.warnings).toEqual([{ kind: 'over_capacity', berthName: 'Hangar A' }]);
    });
    it('a departed member\'s and a Client\'s hull do not count either', async () => {
        Object.assign(hullRow(HULL.leftover), { berth_id: BERTH.hangarA });
        Object.assign(hullRow(HULL.clientShip), { berth_id: BERTH.hangarA });
        const out = await reg.moveBerth({ organizationId: ORG, actor: A.officer, userShipId: HULL.workhorse, berthId: BERTH.hangarA });
        expect(out.warnings).toEqual([]);
    });
});

describe('The cover sweep', () => {
    it(`${FLEET_CLOCK_BATCH} due rows of a Fleet-off org ahead of one eligible hull do not stall it`, async () => {
        h.db.tables.organizations[1].features = { fleet: { enabled: false } };
        for (let i = 0; i < FLEET_CLOCK_BATCH; i++) {
            rows('user_ships').push({ ...hullRow(HULL.foreign), id: 1000 + i, cover_until: '2000-01-01', cover_told: 0 });
        }
        Object.assign(hullRow(HULL.albatross), { cover_until: dayIn(0) });
        const r = await runFleetClock();
        expect(hullRow(HULL.albatross).cover_told).toBe(2);
        expect(r.coverTold).toBe(1);
        expect(rows('user_ships').filter((x) => x.organization_id === OTHER && x.cover_told !== 0)).toEqual([]);
    });
    it('an org whose Client role cannot be placed: nothing of its claimed, told on the tick that can place it', async () => {
        Object.assign(hullRow(HULL.albatross), { cover_until: dayIn(3) });
        // No role of the org can be read: getSystemRoles places no Client role.
        const orgRoles = rows('roles').filter((x) => x.organization_id === ORG);
        h.db.tables.roles = rows('roles').filter((x) => x.organization_id !== ORG);
        const r = await runFleetClock();
        expect(r.failed).toBe(true);
        expect(hullRow(HULL.albatross).cover_told).toBe(0);
        expect(h.notified.filter((n) => n.type === 'fleet_cover')).toEqual([]);
        h.db.tables.roles.push(...orgRoles);
        cache.clear();
        await runFleetClock();
        expect(hullRow(HULL.albatross).cover_told).toBe(1);
        expect(h.notified.filter((n) => n.type === 'fleet_cover')).toHaveLength(1);
    });
});

describe('A request\'s owed row is never left open', () => {
    it('settled between its insert and its notice (the operation concluded there): the row is resolved', async () => {
        between((c) => c.table === 'fleet_bookings' && c.verb === 'insert', () => {
            for (const b of rows('fleet_bookings')) if (b.state === 'requested') Object.assign(b, { state: 'cancelled', ended_reason: 'operation_concluded', ended_at: isoIn(0) });
        });
        const b = await req.requestBooking({ organizationId: ORG, userShipId: HULL.mercy, operationId: OP, actor: A.officer });
        expect(rows('notifications').some((r) => r.kind === 'action' && r.source_id === b.id)).toBe(true);
        expect(openActions(b.id)).toEqual([]);
        expect(rows('notifications').find((r) => r.source_id === b.id)?.resolved_by).toBe('system:cancelled');
    });
    it('A request that ended without its resolve (a failed one)', async () => {
        const b = await req.requestBooking({ organizationId: ORG, userShipId: HULL.mercy, operationId: OP, actor: A.officer });
        Object.assign(rows('fleet_bookings').find((x) => x.id === b.id) as Row, { state: 'lapsed', ended_reason: 'lapsed' });
        expect(openActions(b.id)).toHaveLength(1);
        await expect(req.answerBooking({ organizationId: ORG, bookingId: b.id, approve: true, actor: A.owner })).rejects.toThrow('That request has already been answered or has lapsed.');
        expect(openActions(b.id)).toEqual([]);
    });
});

describe('A retired hull holds nothing', () => {
    it('a booking written between retire\'s cancel and its archive is ended too', async () => {
        let n = 0;
        between((c) => c.table === 'fleet_bookings' && c.verb === 'update' && ++n === 2, () => { rows('fleet_bookings').push(heldRow(HULL.apollo)); });
        await reg.retireHull({ organizationId: ORG, actor: A.officer, userShipId: HULL.apollo, reason: 'sold', confirmName: 'APOLLO' });
        expect(hullRow(HULL.apollo).archived_at).not.toBeNull();
        expect(openOn(HULL.apollo)).toEqual([]);
    });
    it('a booking whose hull was retired while it was written is ended and refused', async () => {
        between((c) => c.table === 'fleet_bookings' && c.verb === 'insert', () => { Object.assign(hullRow(HULL.apollo), { archived_at: isoIn(0), status: 'Sold' }); });
        await expect(bookings.createFleetBooking({ organizationId: ORG, userShipId: HULL.apollo, holderKind: 'operation', operationId: OP, startsAt: isoIn(2 * DAY), endsAt: isoIn(2 * DAY + HOUR), actor: A.officer }))
            .rejects.toThrow("A retired ship can't be booked.");
        expect(openOn(HULL.apollo)).toEqual([]);
    });
    it('the owner cannot approve a request on a retired hull: refused, the request ended, its row resolved', async () => {
        const b = await req.requestBooking({ organizationId: ORG, userShipId: HULL.mercy, operationId: OP, actor: A.officer });
        Object.assign(hullRow(HULL.mercy), { archived_at: isoIn(0), status: 'Sold' });
        await expect(req.answerBooking({ organizationId: ORG, bookingId: b.id, approve: true, actor: A.owner })).rejects.toThrow("A retired ship can't be booked.");
        expect(openOn(HULL.mercy)).toEqual([]);
        expect(openActions(b.id)).toEqual([]);
    });
});

describe('Requests end before holds, so an approve between the two cannot outlive the operation or the hull', () => {
    const approveNow = () => {
        for (const b of rows('fleet_bookings')) if (b.state === 'requested') Object.assign(b, { state: 'held', approved_by: M.owner, approved_at: isoIn(0) });
    };
    it('releaseOperationBookings (concluded)', async () => {
        await req.requestBooking({ organizationId: ORG, userShipId: HULL.mercy, operationId: OP, actor: A.officer });
        between((c) => c.table === 'fleet_bookings' && c.verb === 'update', approveNow);
        await bookings.releaseOperationBookings(ORG, OP, 'operation_concluded', M.officer);
        expect(openOn(HULL.mercy)).toEqual([]);
    });
    it('releaseBookingsOfDeletedOperations (the purge)', async () => {
        await req.requestBooking({ organizationId: ORG, userShipId: HULL.mercy, operationId: OP, actor: A.officer });
        between((c) => c.table === 'fleet_bookings' && c.verb === 'update', approveNow);
        await bookings.releaseBookingsOfDeletedOperations(ORG, [OP], M.officer);
        expect(openOn(HULL.mercy)).toEqual([]);
    });
    it('cancelHullBookings (the hull leaving)', async () => {
        await req.requestBooking({ organizationId: ORG, userShipId: HULL.mercy, operationId: OP, actor: A.officer });
        between((c) => c.table === 'fleet_bookings' && c.verb === 'update', approveNow);
        await bookings.cancelHullBookings(ORG, [HULL.mercy], 'hull_removed', M.owner);
        expect(openOn(HULL.mercy)).toEqual([]);
    });
});

describe('withdraw_hull — the officer who registered an org-owned hull is not its owner', () => {
    const slot = (id: number, bookingId: string): Row => ({ id, operation_id: OP, parent_slot_id: null, ship_id: 1, fleet_booking_id: bookingId, updated_at: isoIn(-HOUR) });
    const demoted = { ...A.officer, permissions: ['fleet:view', 'fleet:manage_own', 'operations:view'] };
    it('refused once the registering officer lacks fleet:manage; the booking stays held', async () => {
        const b = heldRow(HULL.apollo);
        rows('fleet_bookings').push(b);
        h.db.tables.operation_ship_slots = [slot(700, String(b.id))];
        await expect(opSeats.withdrawHull({ hostOrgId: ORG, operationId: OP, slotId: 700, actor: demoted, staff: false })).rejects.toBeInstanceOf(SecurityDenial);
        expect((rows('fleet_bookings').find((x) => x.id === b.id) as Row).state).toBe('held');
    });
    it('a member\'s own hull: its owner may withdraw it (the control)', async () => {
        const b = heldRow(HULL.mercy);
        rows('fleet_bookings').push(b);
        h.db.tables.operation_ship_slots = [slot(701, String(b.id))];
        expect(await opSeats.withdrawHull({ hostOrgId: ORG, operationId: OP, slotId: 701, actor: A.owner, staff: false })).toEqual({ ended: true });
    });
});

describe('The history cursor keeps microseconds', () => {
    it('the fraction survives to six digits, in UTC; a seventh digit is refused', () => {
        expect(hullHistoryCursorOf('2026-10-04T10:00:00.123456+00:00', '71')).toEqual({ before: '2026-10-04T10:00:00.123456Z', beforeId: 71 });
        expect(hullHistoryCursorOf('2026-10-04T12:00:00.000071+02:00', 71)?.before).toBe('2026-10-04T10:00:00.000071Z');
        expect(hullHistoryCursorOf('2026-10-04T10:00:00Z', '1')?.before).toBe('2026-10-04T10:00:00.000000Z');
        expect(hullHistoryCursorOf('2026-10-04T10:00:00.1234567Z', '1')).toBeNull();
    });
});

describe('A berth that could not be read', () => {
    it('is `unavailable` on the record, never null ("Somewhere else")', async () => {
        h.db.failNext.push({ table: 'fleet_berths', verb: 'select' });
        const rec = await reads.readHullRecord(ORG, A.owner, HULL.albatross, null);
        expect(rec?.berth).toEqual({ status: 'unavailable' });
        const ok = await reads.readHullRecord(ORG, A.owner, HULL.albatross, null);
        expect(ok?.berth).toEqual({ status: 'ok', berth: { id: BERTH.hangarA, name: 'Hangar A', site: { name: 'Area18', path: 'Stanton > ArcCorp > Area18' } } });
        expect((await reads.readHullRecord(ORG, A.owner, HULL.mercy, null))?.berth).toEqual({ status: 'ok', berth: null });
    });
});

describe('Deleting a berth leaves a line and tells the owner', () => {
    it('each counted hull gets "Hangar A → Somewhere else" and its owner the berth notice; the private hull stays silent', async () => {
        await berths.deleteBerth({ organizationId: ORG, actorId: M.officer, berthId: BERTH.hangarA, expectedHulls: 1 });
        await new Promise((r) => setTimeout(r, 0));
        const lines = rows('fleet_hull_events').filter((e) => e.kind === 'berth');
        expect(lines).toEqual([expect.objectContaining({ user_ship_id: HULL.albatross, from_label: 'Hangar A', to_label: 'Somewhere else', actor_id: M.officer })]);
        const told = h.notified.filter((n) => n.type === 'fleet_hull_changed');
        expect(told).toEqual([expect.objectContaining({ sourceId: String(HULL.albatross), to: { users: [M.owner] } })]);
    });
});

describe('"Lent out" is one rule', () => {
    it('a carried hull (condition set) with a stray v15 Lent status reads not lent on the card AND in the funnel', async () => {
        Object.assign(hullRow(HULL.mercy), { status: 'Lent', condition: 'flyable', lent_out: false });
        const view = await reads.readRegister(ORG, A.officer);
        const mercy = view.hulls.status === 'ok' ? view.hulls.rows.find((r) => r.id === HULL.mercy) : null;
        expect(mercy?.lentOut).toBe(false);
        expect(view.funnel.status === 'ok' && view.funnel.lent).toBe(0);
    });
    it('a hull never carried (condition NULL) reads its v15 Lent status, on the card and in the funnel alike', async () => {
        Object.assign(hullRow(HULL.mercy), { status: 'Lent', condition: null, lent_out: false });
        const view = await reads.readRegister(ORG, A.officer);
        const mercy = view.hulls.status === 'ok' ? view.hulls.rows.find((r) => r.id === HULL.mercy) : null;
        expect(mercy?.lentOut).toBe(true);
        expect(view.funnel.status === 'ok' && view.funnel.lent).toBe(1);
    });
});
