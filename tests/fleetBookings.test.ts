import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore, type Row } from './fixtures/upliftRowStore';
import { SecurityDenial } from '../lib/errors';

// =============================================================================
// Hull bookings — lib/db/fleetBookings.ts, executed
// =============================================================================
// Every path runs against a row store. The store models the one thing only Postgres can do,
// 008's EXCLUDE: an insert of a `held` row whose hull and half-open window overlap another
// `held` row answers 23P01 (the org is NOT part of the key: one airframe, one window).
//
// What is pinned:
//   - who books: only the hull's OWNER, a hull of THIS org, not sold.
//   - what for: an operation of THIS org the actor can read (operations:view + the op's own
//     clearance/marker rule), not concluded, with Operations on; or an owner reservation;
//   - the window: parsed, ordered, not over, 30 days at most; 50 held bookings ahead at most;
//   - the refusal: 23P01 becomes a plain line that names the other operation only when the
//     actor could read it;
//   - who ends one: the owner, the creator or fleet:manage, as a compare-and-set on `held`;
//   - the hooks: an operation's conclude/delete and a hull's removal/owner leaving end exactly
//     their own held rows in their own org, with the reason the table's vocabulary names;
//   - every write emits fleet_update { userShipId }, one per hull, never bulk.

const h = vi.hoisted(() => ({
    store: null as unknown as { client: { from: (t: string) => unknown } },
    emits: [] as Array<{ org: unknown; event: string; payload: Record<string, unknown> }>,
    modulesOff: new Set<string>(),
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.store.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: (org: unknown, event: string, payload: Record<string, unknown> = {}) => {
        h.emits.push({ org, event, payload });
        return Promise.resolve();
    },
    isModuleOn: async (_org: string | undefined, key: string) => !h.modulesOff.has(key),
}));
// deleteUser's other best-effort siblings, out of the way (tests/deleteUserVacates.test.ts owns them).
vi.mock('../lib/db/duty', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/db/duty')>()), endShift: async () => undefined }));
vi.mock('../lib/db/blueprints', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/db/blueprints')>()), withdrawCraftingOffers: async () => undefined }));
vi.mock('../lib/db/organizations', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/db/organizations')>()), updateOrgMemberCount: async () => undefined }));
vi.mock('../lib/db/government/internal', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/db/government/internal')>()), vacateAllPositions: async () => 0 }));

const fb = await import('../lib/db/fleetBookings');
const { deleteUser } = await import('../lib/db/users');
const {
    createFleetBooking, cancelFleetBooking, releaseFleetBooking,
    releaseOperationBookings, cancelHullBookings, cancelOwnerHullBookings,
    FLEET_BOOKING_MAX_AHEAD_PER_HULL, OP_MARKER_CAP,
} = fb;

const ORG = 'org-a';
const OTHER = 'org-b';
const OWNER = 7;
const PEER = 8;
const OP = '11111111-1111-4111-8111-111111111111';
const OP_SECRET = '22222222-2222-4222-8222-222222222222';
const OP_DONE = '33333333-3333-4333-8333-333333333333';
const OP_FOREIGN = '44444444-4444-4444-8444-444444444444';
const OP_MARKED = '55555555-5555-4555-8555-555555555555';
const B1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const B2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const B3 = 'aaaaaaaa-0000-4000-8000-000000000003';
const B4 = 'aaaaaaaa-0000-4000-8000-000000000004';

const HOUR = 60 * 60 * 1000;
const at = (hoursFromNow: number) => new Date(Date.now() + hoursFromNow * HOUR).toISOString();

const member = (id: number, extra: Partial<{ permissions: string[]; clearance: number; markers: number[] }> = {}) => ({
    id,
    permissions: extra.permissions ?? ['operations:view', 'fleet:view', 'fleet:manage_own'],
    clearanceLevel: { level: extra.clearance ?? 0 },
    limitingMarkers: (extra.markers ?? []).map((m) => ({ id: m })),
    timezone: 'UTC',
    dateFormat: 'iso_24h',
});

const hull = (id: number, userId: number, org = ORG, status = 'Active'): Row => ({ id, user_id: userId, organization_id: org, status });
const op = (id: string, name: string, extra: Partial<Row> = {}): Row => ({
    id, name, organization_id: ORG, status: 'Scheduled', owner_id: 99, clearance_level: 0, ...extra,
});
const booking = (id: string, userShipId: number | null, holderKind: string, holderId: string, startsAt: string, endsAt: string, extra: Partial<Row> = {}): Row => ({
    id, organization_id: ORG, user_ship_id: userShipId, holder_kind: holderKind, holder_id: holderId,
    starts_at: startsAt, ends_at: endsAt, state: 'held', ended_at: null, ended_reason: null, ended_by: null,
    created_by: OWNER, created_at: at(-48), ...extra,
});

const predsMatch = (r: Row, preds: Array<{ op: string; col: string; val: unknown }>) => preds.every((p) => {
    if (p.op === 'eq') return String(r[p.col]) === String(p.val);
    if (p.op === 'in') return (p.val as unknown[]).map(String).includes(String(r[p.col]));
    throw new Error(`model: unmodelled predicate ${p.op}`);
});

/**
 * 008, modelled where only Postgres can answer:
 *   - the EXCLUDE: one hull, one held window at a time, across every org (23P01);
 *   - the hull FK is ON DELETE SET NULL, and `state <> 'held' OR user_ship_id IS NOT NULL` refuses
 *     the null on a HELD row, so a hull delete fails (23514) while a held booking points at it.
 */
function modelDatabase(store: RowStore) {
    store.fail = (call) => {
        if (call.table === 'fleet_bookings' && call.verb === 'insert') {
            for (const r of call.rows ?? []) {
                if (r.state !== 'held') continue;
                const clash = (store.tables.fleet_bookings ?? []).some((b) => b.state === 'held'
                    && b.user_ship_id === r.user_ship_id
                    && String(b.starts_at) < String(r.ends_at)
                    && String(r.starts_at) < String(b.ends_at));
                if (clash) return { code: '23P01', message: 'conflicting key value violates exclusion constraint "fleet_bookings_no_overlap"' };
            }
        }
        if (call.table === 'user_ships' && call.verb === 'delete') {
            const doomed = new Set((store.tables.user_ships ?? []).filter((r) => predsMatch(r, call.preds)).map((r) => r.id));
            const rows = store.tables.fleet_bookings ?? [];
            if (rows.some((b) => b.state === 'held' && doomed.has(b.user_ship_id))) {
                return { code: '23514', message: 'new row for relation "fleet_bookings" violates check constraint' };
            }
            for (const b of rows) if (doomed.has(b.user_ship_id)) b.user_ship_id = null;
        }
        return null;
    };
}

let store: RowStore;
function seed(tables: Record<string, Row[]>) {
    store = makeRowStore(tables);
    modelDatabase(store);
    h.store = store as unknown as typeof h.store;
}
const bookings = () => store.tables.fleet_bookings ?? [];
const bookingById = (id: string) => bookings().find((b) => b.id === id);

beforeEach(() => {
    h.emits = [];
    h.modulesOff = new Set();
    seed({
        user_ships: [hull(1, OWNER), hull(2, OWNER, ORG, 'Sold'), hull(3, PEER), hull(4, OWNER, OTHER), hull(5, OWNER)],
        operations: [
            op(OP, 'RUSTED CROWN'),
            op(OP_SECRET, 'BLACK LANTERN', { clearance_level: 3 }),
            op(OP_DONE, 'OLD NEWS', { status: 'Concluded' }),
            op(OP_FOREIGN, 'NOT OURS', { organization_id: OTHER }),
            op(OP_MARKED, 'SEALED', {}),
        ],
        operation_limiting_markers: [{ operation_id: OP_MARKED, marker_id: 40 }],
        fleet_bookings: [],
    });
});

const book = (over: Partial<Parameters<typeof createFleetBooking>[0]> = {}) => createFleetBooking({
    organizationId: ORG,
    userShipId: 1,
    holderKind: 'operation',
    operationId: OP,
    startsAt: at(2),
    endsAt: at(5),
    actor: member(OWNER),
    ...over,
});

describe('createFleetBooking: the owner books their own hull', () => {
    it('into a visible operation of this org: one held row, keyed on the stored op id, one hull emit', async () => {
        const b = await book();
        expect(b).toMatchObject({ userShipId: 1, holderKind: 'operation', holderId: OP, state: 'held', createdBy: OWNER });
        expect(bookings()).toHaveLength(1);
        expect(bookings()[0]).toMatchObject({ organization_id: ORG, user_ship_id: 1, holder_kind: 'operation', holder_id: OP, state: 'held', created_by: OWNER });
        expect(h.emits).toEqual([{ org: ORG, event: 'fleet_update', payload: { userShipId: 1 } }]);
    });

    it('as an owner reservation: the holder is the actor, never a payload field', async () => {
        const b = await book({ holderKind: 'owner_reserved', operationId: OP });
        expect(b).toMatchObject({ holderKind: 'owner_reserved', holderId: String(OWNER) });
    });

    it('back-to-back windows both land (the window is half-open)', async () => {
        await book({ startsAt: at(2), endsAt: at(5) });
        await book({ holderKind: 'owner_reserved', startsAt: at(5), endsAt: at(8) });
        expect(bookings()).toHaveLength(2);
    });
});

describe('createFleetBooking: who may book which hull', () => {
    it('a hull of another org reads as not found, and nothing is written', async () => {
        const p = book({ userShipId: 4 });
        await expect(p).rejects.toBeInstanceOf(SecurityDenial);
        await expect(book({ userShipId: 4 })).rejects.toThrow('Hull not found.');
        expect(bookings()).toHaveLength(0);
    });

    it("a peer's hull is refused, even for a fleet manager", async () => {
        await expect(book({ userShipId: 3 })).rejects.toThrow("Only the hull's owner can book it.");
        await expect(book({ userShipId: 3, actor: member(OWNER, { permissions: ['operations:view', 'fleet:manage', 'fleet:manage_own'] }) }))
            .rejects.toBeInstanceOf(SecurityDenial);
        expect(bookings()).toHaveLength(0);
    });

    it('a sold (retired) hull is refused', async () => {
        await expect(book({ userShipId: 2 })).rejects.toThrow("A retired ship can't be booked.");
        expect(bookings()).toHaveLength(0);
    });

    it('a malformed hull id reads as not found', async () => {
        await expect(book({ userShipId: 'one' })).rejects.toThrow('Hull not found.');
        await expect(book({ userShipId: -1 })).rejects.toThrow('Hull not found.');
    });
});

describe('createFleetBooking: the operation holder', () => {
    it("another org's operation reads as not found", async () => {
        await expect(book({ operationId: OP_FOREIGN })).rejects.toThrow('Operation not found.');
        expect(bookings()).toHaveLength(0);
    });

    it('an operation above the actor\'s clearance reads as not found; cleared, it books', async () => {
        await expect(book({ operationId: OP_SECRET })).rejects.toThrow('Operation not found.');
        expect(bookings()).toHaveLength(0);
        await expect(book({ operationId: OP_SECRET, actor: member(OWNER, { clearance: 3 }) })).resolves.toMatchObject({ holderId: OP_SECRET });
    });

    it('an operation carrying a marker the actor lacks reads as not found; holding it, it books', async () => {
        await expect(book({ operationId: OP_MARKED })).rejects.toThrow('Operation not found.');
        await expect(book({ operationId: OP_MARKED, actor: member(OWNER, { markers: [40] }) })).resolves.toMatchObject({ holderId: OP_MARKED });
    });

    it(`an operation with more than ${OP_MARKER_CAP} markers reads as not found, even to a booker holding every one`, async () => {
        const OP_CROWDED = '66666666-6666-4666-8666-666666666666';
        store.tables.operations.push(op(OP_CROWDED, 'CROWDED'));
        const ids = Array.from({ length: OP_MARKER_CAP + 1 }, (_, i) => 1000 + i);
        store.tables.operation_limiting_markers.push(...ids.map((marker_id) => ({ operation_id: OP_CROWDED, marker_id })));
        // Holds exactly what a capped read returns (the first 200), not the 201st.
        await expect(book({ operationId: OP_CROWDED, actor: member(OWNER, { markers: ids.slice(0, OP_MARKER_CAP) }) })).rejects.toThrow('Operation not found.');
        // Holds all 201: still refused, because the read cannot show the list is whole.
        await expect(book({ operationId: OP_CROWDED, actor: member(OWNER, { markers: ids }) })).rejects.toThrow('Operation not found.');
        expect(bookings()).toHaveLength(0);
        // At the cap exactly, a booker holding every marker books.
        store.tables.operation_limiting_markers = store.tables.operation_limiting_markers.filter((m) => m.marker_id !== ids[OP_MARKER_CAP]);
        await expect(book({ operationId: OP_CROWDED, actor: member(OWNER, { markers: ids }) })).resolves.toMatchObject({ holderId: OP_CROWDED });
    });

    it('an actor who cannot read operations at all is refused', async () => {
        await expect(book({ actor: member(OWNER, { permissions: ['fleet:view', 'fleet:manage_own'] }) })).rejects.toThrow('Operation not found.');
        expect(bookings()).toHaveLength(0);
    });

    it('a concluded operation is refused', async () => {
        await expect(book({ operationId: OP_DONE })).rejects.toThrow('That operation has concluded.');
    });

    it('with Operations switched off, an operation booking is refused and a reservation is not', async () => {
        h.modulesOff.add('operations');
        await expect(book()).rejects.toThrow('Operations is not enabled for this organization.');
        await expect(book({ holderKind: 'owner_reserved' })).resolves.toMatchObject({ holderKind: 'owner_reserved' });
    });

    it('a malformed operation id reads as not found', async () => {
        await expect(book({ operationId: 'x' })).rejects.toThrow('Operation not found.');
        await expect(book({ operationId: undefined })).rejects.toThrow('Operation not found.');
    });

    it('an unknown booking type is refused before anything is read', async () => {
        await expect(book({ holderKind: 'loan' })).rejects.toThrow('Unknown booking type.');
        expect(store.calls).toHaveLength(0);
    });
});

describe('Only its staff and its roster book for it or are told its id', () => {
    const OP_DRAFT = '77777777-7777-4777-8777-777777777777';
    beforeEach(() => {
        store.tables.operations.push(op(OP_DRAFT, 'QUIET PLAN', { status: 'Planning' }));
        store.tables.operation_participants = [];
    });

    it('a member who neither runs the draft nor is on its roster reads it as not found, and nothing is held', async () => {
        await expect(book({ operationId: OP_DRAFT })).rejects.toThrow('Operation not found.');
        expect(bookings()).toHaveLength(0);
    });

    it('on its roster, or an operations manager, the same booking holds', async () => {
        store.tables.operation_participants.push({ operation_id: OP_DRAFT, user_id: OWNER });
        await expect(book({ operationId: OP_DRAFT })).resolves.toMatchObject({ holderId: OP_DRAFT });
        store.tables.operation_participants = [];
        store.tables.fleet_bookings = [];
        await expect(book({ operationId: OP_DRAFT, actor: member(OWNER, { permissions: ['operations:manage', 'fleet:manage_own'] }) }))
            .resolves.toMatchObject({ holderId: OP_DRAFT });
    });

    it("the hull's owner ending a booking another made for the draft is answered without the operation's id", async () => {
        store.tables.fleet_bookings = [
            booking(B1, 1, 'operation', OP_DRAFT, at(2), at(6), { created_by: PEER }),
            booking(B2, 5, 'operation', OP, at(2), at(6), { created_by: PEER }),
        ];
        const hidden = await cancelFleetBooking({ organizationId: ORG, bookingId: B1, actor: member(OWNER) });
        expect(hidden).toMatchObject({ id: B1, state: 'cancelled', holderKind: 'operation', holderId: '' });
        expect(JSON.stringify(hidden)).not.toContain(OP_DRAFT);
        // An operation they may see keeps its id.
        await expect(cancelFleetBooking({ organizationId: ORG, bookingId: B2, actor: member(OWNER) })).resolves.toMatchObject({ holderId: OP });
    });
});

describe('createFleetBooking: the window', () => {
    it('refuses a window that is missing, backwards, over, or longer than 30 days', async () => {
        await expect(book({ startsAt: 'soon' })).rejects.toThrow('Select a start and end time.');
        await expect(book({ endsAt: undefined })).rejects.toThrow('Select a start and end time.');
        await expect(book({ startsAt: at(5), endsAt: at(2) })).rejects.toThrow('A booking must end after it starts.');
        // One clock reading for both ends: two at() calls a millisecond apart are a window that ends after it starts.
        const moment = at(5);
        await expect(book({ startsAt: moment, endsAt: moment })).rejects.toThrow('A booking must end after it starts.');
        await expect(book({ startsAt: at(-5), endsAt: at(-1) })).rejects.toThrow('That window has already ended.');
        await expect(book({ startsAt: at(1), endsAt: at(1 + 30 * 24 + 1) })).rejects.toThrow('A booking can run 30 days at most.');
        expect(bookings()).toHaveLength(0);
    });

    it('takes exactly 30 days, and a window already under way', async () => {
        // One clock reading for both ends: two at() calls a millisecond apart under load made the span 30 days and 1 ms.
        const start = Date.now() + HOUR;
        await expect(book({ startsAt: new Date(start).toISOString(), endsAt: new Date(start + 30 * 24 * HOUR).toISOString() })).resolves.toMatchObject({ state: 'held' });
        await expect(book({ userShipId: 5, holderKind: 'owner_reserved', startsAt: at(-1), endsAt: at(2) })).resolves.toMatchObject({ state: 'held' });
    });

    it(`caps a hull at ${FLEET_BOOKING_MAX_AHEAD_PER_HULL} held bookings ahead; ended and past ones do not count`, async () => {
        const rows: Row[] = [];
        for (let i = 0; i < FLEET_BOOKING_MAX_AHEAD_PER_HULL - 1; i++) {
            rows.push(booking(`bbbbbbbb-0000-4000-8000-${String(i).padStart(12, '0')}`, 1, 'owner_reserved', String(OWNER), at(100 + i * 2), at(101 + i * 2)));
        }
        rows.push(booking('cccccccc-0000-4000-8000-000000000001', 1, 'owner_reserved', String(OWNER), at(-10), at(-9)));
        rows.push(booking('cccccccc-0000-4000-8000-000000000002', 1, 'owner_reserved', String(OWNER), at(20), at(21), { state: 'cancelled', ended_at: at(-1), ended_reason: 'cancelled' }));
        store.tables.fleet_bookings = rows;
        await expect(book()).resolves.toMatchObject({ state: 'held' });
        await expect(book({ holderKind: 'owner_reserved', startsAt: at(10), endsAt: at(11) }))
            .rejects.toThrow(`That hull already has ${FLEET_BOOKING_MAX_AHEAD_PER_HULL} upcoming bookings, the maximum.`);
    });
});

describe('createFleetBooking: Postgres refuses an overlap (23P01)', () => {
    it('names the other operation, with its window in the actor\'s zone, when the actor can read it', async () => {
        store.tables.fleet_bookings = [booking(B1, 1, 'operation', OP, '2099-01-01T20:00:00.000Z', '2099-01-01T23:00:00.000Z')];
        await expect(book({ operationId: OP_MARKED, actor: member(OWNER, { markers: [40] }), startsAt: '2099-01-01T21:00:00.000Z', endsAt: '2099-01-01T22:00:00.000Z' }))
            .rejects.toThrow('That hull is booked 2099-01-01 20:00–23:00 UTC for RUSTED CROWN.');
        expect(bookings()).toHaveLength(1);
        expect(h.emits).toHaveLength(0);
    });

    it('says only that the hull is booked when the other operation is not the actor\'s to read', async () => {
        store.tables.fleet_bookings = [booking(B1, 1, 'operation', OP_SECRET, at(2), at(6))];
        const err = await book({ startsAt: at(3), endsAt: at(4) }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toBe('That hull is already booked then.');
        expect((err as Error).message).not.toContain('BLACK LANTERN');
    });

    it('says only that the hull is booked when the other holder is a reservation', async () => {
        store.tables.fleet_bookings = [booking(B1, 1, 'owner_reserved', String(OWNER), at(2), at(6))];
        await expect(book({ startsAt: at(3), endsAt: at(4) })).rejects.toThrow('That hull is already booked then.');
    });

    it('carries no Postgres code to the client (the dispatcher would blank the message)', async () => {
        store.tables.fleet_bookings = [booking(B1, 1, 'operation', OP, at(2), at(6))];
        const err = await book({ startsAt: at(3), endsAt: at(4) }).catch((e: unknown) => e);
        expect((err as { code?: unknown }).code).toBeUndefined();
    });
});

describe('cancel / release: the owner, the creator or fleet:manage', () => {
    beforeEach(() => {
        store.tables.fleet_bookings = [
            booking(B1, 1, 'operation', OP, at(2), at(6), { created_by: OWNER }),
            booking(B2, 3, 'operation', OP, at(2), at(6), { created_by: OWNER }),
            booking(B3, 3, 'owner_reserved', String(PEER), at(2), at(6), { created_by: PEER }),
            booking(B4, 1, 'owner_reserved', String(OWNER), at(8), at(9), { organization_id: OTHER }),
        ];
    });

    it('the owner cancels: state, reason, stamp and actor written, one hull emit', async () => {
        const b = await cancelFleetBooking({ organizationId: ORG, bookingId: B1, actor: member(OWNER) });
        expect(b).toMatchObject({ id: B1, state: 'cancelled', endedReason: 'cancelled' });
        expect(bookingById(B1)).toMatchObject({ state: 'cancelled', ended_reason: 'cancelled', ended_by: OWNER });
        expect(bookingById(B1)?.ended_at).toBeTruthy();
        expect(h.emits).toEqual([{ org: ORG, event: 'fleet_update', payload: { userShipId: 1 } }]);
    });

    it("the creator may end a booking on someone else's hull", async () => {
        await expect(releaseFleetBooking({ organizationId: ORG, bookingId: B2, actor: member(OWNER) }))
            .resolves.toMatchObject({ state: 'released', endedReason: 'released' });
    });

    it('a fleet manager may end any booking in the org', async () => {
        await expect(cancelFleetBooking({ organizationId: ORG, bookingId: B3, actor: member(OWNER, { permissions: ['fleet:manage'] }) }))
            .resolves.toMatchObject({ state: 'cancelled' });
    });

    it('anyone else is refused, and the booking is untouched', async () => {
        const p = cancelFleetBooking({ organizationId: ORG, bookingId: B3, actor: member(OWNER) });
        await expect(p).rejects.toBeInstanceOf(SecurityDenial);
        await expect(cancelFleetBooking({ organizationId: ORG, bookingId: B3, actor: member(OWNER) })).rejects.toThrow("You can't change this booking.");
        expect(bookingById(B3)).toMatchObject({ state: 'held', ended_at: null });
        expect(h.emits).toHaveLength(0);
    });

    it('a booking of another org, or a malformed id, reads as not found', async () => {
        await expect(cancelFleetBooking({ organizationId: ORG, bookingId: B4, actor: member(OWNER) })).rejects.toThrow('Booking not found.');
        await expect(cancelFleetBooking({ organizationId: ORG, bookingId: 'nope', actor: member(OWNER) })).rejects.toThrow('Booking not found.');
        expect(bookingById(B4)).toMatchObject({ state: 'held' });
    });

    it('an ended booking cannot be ended again', async () => {
        await cancelFleetBooking({ organizationId: ORG, bookingId: B1, actor: member(OWNER) });
        await expect(releaseFleetBooking({ organizationId: ORG, bookingId: B1, actor: member(OWNER) })).rejects.toThrow('That booking has already ended.');
        expect(bookingById(B1)).toMatchObject({ state: 'cancelled', ended_reason: 'cancelled' });
    });

    // 039: a loan's hold ends only with its loan (fleet_end_loan). Ended by id, the loan stays open and lent_out true
    // while an operation books the hull over the loan's window (review probe H).
    it("a loan's hold is refused in words to its creator, the hull's owner and fleet:manage, and still holds the hull", async () => {
        const B5 = 'aaaaaaaa-0000-4000-8000-000000000005';
        const LOAN = 'bbbbbbbb-0000-4000-8000-000000000001';
        store.tables.fleet_bookings.push(booking(B5, 5, 'loan', LOAN, at(-1), at(48), { created_by: OWNER }));
        const words = "Record the loan's return to end this booking.";
        await expect(cancelFleetBooking({ organizationId: ORG, bookingId: B5, actor: member(OWNER) })).rejects.toThrow(words);
        await expect(releaseFleetBooking({ organizationId: ORG, bookingId: B5, actor: member(OWNER) })).rejects.toThrow(words);
        await expect(releaseFleetBooking({ organizationId: ORG, bookingId: B5, actor: member(PEER, { permissions: ['fleet:manage'] }) })).rejects.toThrow(words);
        expect(bookingById(B5)).toMatchObject({ state: 'held', ended_at: null, ended_reason: null, ended_by: null });
        expect(store.writes().filter((c) => c.table === 'fleet_bookings')).toHaveLength(0);
        expect(h.emits).toHaveLength(0);
        await expect(book({ userShipId: 5 })).rejects.toThrow();
        expect(bookings().filter((b) => b.user_ship_id === 5 && b.state === 'held').map((b) => b.id)).toEqual([B5]);
    });
});

describe('the server-internal hooks', () => {
    beforeEach(() => {
        store.tables.fleet_bookings = [
            booking(B1, 1, 'operation', OP, at(2), at(6)),
            booking(B2, 5, 'operation', OP, at(2), at(6)),
            booking(B3, 1, 'operation', OP_SECRET, at(8), at(9)),
            // Same op id text in another org: never reached from this org.
            booking(B4, 4, 'operation', OP, at(2), at(6), { organization_id: OTHER }),
            booking('dddddddd-0000-4000-8000-000000000001', 5, 'operation', OP, at(-9), at(-8), { state: 'released', ended_at: at(-8), ended_reason: 'released' }),
            booking('dddddddd-0000-4000-8000-000000000002', 5, 'owner_reserved', String(OWNER), at(-9), at(-8)),
            booking('dddddddd-0000-4000-8000-000000000003', 3, 'owner_reserved', String(PEER), at(10), at(11)),
        ];
    });

    it('releaseOperationBookings(concluded) releases this org\'s held rows for that op, and only those', async () => {
        const n = await releaseOperationBookings(ORG, OP, 'operation_concluded', OWNER);
        expect(n).toBe(2);
        for (const id of [B1, B2]) expect(bookingById(id)).toMatchObject({ state: 'released', ended_reason: 'operation_concluded', ended_by: OWNER });
        expect(bookingById(B3)).toMatchObject({ state: 'held' });
        expect(bookingById(B4)).toMatchObject({ state: 'held' });
        expect(bookingById('dddddddd-0000-4000-8000-000000000001')).toMatchObject({ ended_reason: 'released' });
        expect(h.emits.map((e) => e.payload)).toEqual([{ userShipId: 1 }, { userShipId: 5 }]);
    });

    it('releaseOperationBookings(deleted) cancels them', async () => {
        await releaseOperationBookings(ORG, OP, 'operation_deleted', null);
        expect(bookingById(B1)).toMatchObject({ state: 'cancelled', ended_reason: 'operation_deleted', ended_by: null });
    });

    it('cancelHullBookings(hull_removed) ends every held row on those hulls, expired ones too', async () => {
        const n = await cancelHullBookings(ORG, [5], 'hull_removed', OWNER, { emit: false });
        expect(n).toBe(2);
        expect(bookingById(B2)).toMatchObject({ state: 'cancelled', ended_reason: 'hull_removed' });
        expect(bookingById('dddddddd-0000-4000-8000-000000000002')).toMatchObject({ state: 'cancelled', ended_reason: 'hull_removed' });
        expect(bookingById(B1)).toMatchObject({ state: 'held' });
        expect(h.emits).toHaveLength(0);
    });

    it('cancelHullBookings never reaches another org\'s bookings on a hull id', async () => {
        await cancelHullBookings(ORG, [4], 'hull_removed', OWNER);
        expect(bookingById(B4)).toMatchObject({ state: 'held' });
    });

    it('cancelOwnerHullBookings ends only the leaving member\'s bookings still ahead, as owner_left', async () => {
        const n = await cancelOwnerHullBookings(ORG, OWNER);
        expect(n).toBe(3);
        for (const id of [B1, B2, B3]) expect(bookingById(id)).toMatchObject({ state: 'cancelled', ended_reason: 'owner_left', ended_by: null });
        // Expired: history, left alone. A peer's hull and another org's hull: untouched.
        expect(bookingById('dddddddd-0000-4000-8000-000000000002')).toMatchObject({ state: 'held' });
        expect(bookingById('dddddddd-0000-4000-8000-000000000003')).toMatchObject({ state: 'held' });
        expect(bookingById(B4)).toMatchObject({ state: 'held' });
    });

    it('every hook refuses to run without an org', async () => {
        await expect(releaseOperationBookings('', OP, 'operation_concluded', 1)).rejects.toThrow(/organizationId is required/);
        await expect(cancelHullBookings('', [1], 'hull_removed', 1)).rejects.toThrow(/organizationId is required/);
        await expect(cancelOwnerHullBookings('', 1)).rejects.toThrow(/organizationId is required/);
        await expect(createFleetBooking({ organizationId: '', userShipId: 1, holderKind: 'owner_reserved', startsAt: at(1), endsAt: at(2), actor: member(OWNER) }))
            .rejects.toThrow(/organizationId is required/);
        await expect(cancelFleetBooking({ organizationId: '', bookingId: B1, actor: member(OWNER) })).rejects.toThrow(/organizationId is required/);
        expect(bookings().every((b) => b.state === 'held' || b.ended_reason === 'released')).toBe(true);
    });
});

// Removing and retiring a hull moved to lib/db/fleetRegister.ts (removeHulls — only a hull with no history and no
// booking ever; retireHull — its bookings and requests end FIRST, fail closed). tests/fleetServer.test.ts holds both.

describe('a member who leaves takes their hulls out of the bookings ahead (deleteUser)', () => {
    beforeEach(() => {
        store.tables.users = [{ id: OWNER, organization_id: ORG, name: 'Kell', deleted_at: null }, { id: PEER, organization_id: ORG, name: 'Ash', deleted_at: null }];
        store.tables.fleet_bookings = [
            booking(B1, 1, 'operation', OP, at(2), at(6)),
            booking(B2, 3, 'owner_reserved', String(PEER), at(2), at(6), { created_by: PEER }),
            booking(B3, 5, 'owner_reserved', String(OWNER), at(-9), at(-8)),
        ];
    });

    it('their held bookings still ahead end as owner_left; expired ones and a peer\'s stay', async () => {
        await deleteUser(OWNER, ORG);
        expect(store.tables.users.find((u) => u.id === OWNER)?.deleted_at).toBeTruthy();
        expect(bookingById(B1)).toMatchObject({ state: 'cancelled', ended_reason: 'owner_left', ended_by: null });
        expect(bookingById(B3)).toMatchObject({ state: 'held' });
        expect(bookingById(B2)).toMatchObject({ state: 'held' });
        // The hulls themselves stay: this is a soft delete.
        expect(store.tables.user_ships.map((r) => r.id)).toEqual(expect.arrayContaining([1, 5]));
    });

    it('a failed cancel never fails the removal', async () => {
        const model = store.fail;
        store.fail = (call) => (call.table === 'fleet_bookings' && call.verb === 'update' ? { code: '57014', message: 'statement timeout' } : model(call));
        await expect(deleteUser(OWNER, ORG)).resolves.toBeUndefined();
        expect(store.tables.users.find((u) => u.id === OWNER)?.deleted_at).toBeTruthy();
        expect(bookingById(B1)).toMatchObject({ state: 'held' });
    });
});
