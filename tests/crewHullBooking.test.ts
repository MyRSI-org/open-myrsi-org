// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { FakeDutyDb } from './fixtures/dutyDb';

// =============================================================================
// The hull an element flies (lib/db/dutyCrews.ts setElementHull → lib/db/fleetBookings.ts bookElementHull),
// against 008's EXCLUDE and 031's releases (tests/fixtures/dutyDb.ts).
//   - holder kind `element` for a solo and a crew, one uuid; the window runs to the element's stand-down time;
//   - a solo's own hull; a crew member's own hull set by its owner; an org hull only by a fleet:manage holder in it;
//   - an overlap is refused by the constraint, in words; Fleet off refuses the write and hides the hull on the board;
//   - the owner's leave or end releases their own hull (`released`); a stand-down releases the booking (`stood_down`);
//   - every writer that ends a shift or a membership emits `fleet_update { userShipId }` for each hull it released;
//   - a top-up moves the booking to the new end, never shorter.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeDutyDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeDutyDb } = await import('./fixtures/dutyDb');
    h.db = makeDutyDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: async () => ({ recipientIds: [], notificationIds: [] }),
    resolveNotifications: async () => 0,
}));

const W = await import('./fixtures/dutyDb');
const { ORG, M, HULL, PERMS, HOUR, isoIn, viewer } = W;
const { cache } = await import('../lib/cache');
const { SecurityDenial } = await import('../lib/errors');
const crews = await import('../lib/db/dutyCrews');
const duty = await import('../lib/db/duty');
const { CREW_WORDS } = await import('../lib/dutyCrew');

const rows = (t: string) => h.db.tables[t] ?? [];
const live = (userId: number) => h.db.liveShift(userId);
const actor = (id: number, permissions = PERMS.member) => ({ id, permissions, timezone: 'UTC', dateFormat: null });
const bookingsOf = (hullId: number) => rows('fleet_bookings').filter((b) => b.user_ship_id === hullId);
const fleetSignals = () => h.db.emits.filter((e) => e.event === 'fleet_update').map((e) => e.payload);

async function crew(): Promise<string> {
    h.db.startShift(M.lead, { ends_at: isoIn(2 * HOUR) });
    h.db.startShift(M.mate, { ends_at: isoIn(3 * HOUR) });
    const { elementId } = await crews.formCrew({ organizationId: ORG, userId: M.lead, callsign: 'Rescue 1' });
    await crews.joinCrew({ organizationId: ORG, userId: M.mate, elementId });
    return elementId;
}

beforeEach(() => {
    W.seedDutyWorld(h.db, { mode: 'elements' });
    cache.clear();
});

describe('the holder is the element, solo and crew alike', () => {
    it("a solo books its own hull: holder_kind element, the solo's id, to the shift's end", async () => {
        h.db.startShift(M.lead, { ends_at: isoIn(2 * HOUR) });
        const solo = h.db.elementOf(live(M.lead)!.id as string)!;
        await crews.setElementHull({ organizationId: ORG, userId: M.lead, userShipId: HULL.leads, actor: actor(M.lead) });
        expect(bookingsOf(HULL.leads)).toEqual([expect.objectContaining({
            holder_kind: 'element', holder_id: solo.id, state: 'held', ends_at: live(M.lead)!.ends_at, created_by: M.lead,
        })]);
    });

    it("a crew member's own hull, set by its owner, is held by the crew to the latest member end", async () => {
        const elementId = await crew();
        await crews.setElementHull({ organizationId: ORG, userId: M.mate, userShipId: HULL.mates, actor: actor(M.mate) });
        expect(bookingsOf(HULL.mates)).toEqual([expect.objectContaining({ holder_kind: 'element', holder_id: elementId, ends_at: live(M.mate)!.ends_at })]);
    });

    it("another member's hull is refused (only its owner sets it); nothing is held", async () => {
        await crew();
        await expect(crews.setElementHull({ organizationId: ORG, userId: M.lead, userShipId: HULL.mates, actor: actor(M.lead) })).rejects.toBeInstanceOf(SecurityDenial);
        expect(bookingsOf(HULL.mates)).toEqual([]);
    });

    it('an org hull: only a fleet:manage holder in the crew sets it', async () => {
        const elementId = await crew();
        await expect(crews.setElementHull({ organizationId: ORG, userId: M.lead, userShipId: HULL.orgShip, actor: actor(M.lead) })).rejects.toBeInstanceOf(SecurityDenial);
        await crews.setElementHull({ organizationId: ORG, userId: M.lead, userShipId: HULL.orgShip, actor: actor(M.lead, PERMS.fleetOfficer) });
        expect(bookingsOf(HULL.orgShip)).toEqual([expect.objectContaining({ holder_id: elementId, state: 'held' })]);
    });

    it("another org's hull id is a SecurityDenial (authz.cross_org.denied)", async () => {
        await crew();
        const e = await crews.setElementHull({ organizationId: ORG, userId: M.lead, userShipId: HULL.foreign, actor: actor(M.lead) }).catch((x) => x);
        expect(e).toBeInstanceOf(SecurityDenial);
        expect((e as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.cross_org.denied');
    });

    it('an overlap is refused by the constraint, in words, and writes nothing', async () => {
        await crew();
        rows('fleet_bookings').push({ id: 'b0000000-0000-4000-8000-000000000001', organization_id: ORG, user_ship_id: HULL.mates, holder_kind: 'owner_reserved', holder_id: String(M.mate), starts_at: isoIn(HOUR), ends_at: isoIn(5 * HOUR), state: 'held', ended_at: null, ended_reason: null, ended_by: null, created_by: M.mate, created_at: isoIn(-HOUR), requested_until: null, approved_at: null, approved_by: null });
        await expect(crews.setElementHull({ organizationId: ORG, userId: M.mate, userShipId: HULL.mates, actor: actor(M.mate) })).rejects.toThrow('That hull is already booked then.');
        expect(bookingsOf(HULL.mates)).toHaveLength(1);
    });

    it('Fleet off: the write is refused in words and the board carries no hull at all', async () => {
        W.seedDutyWorld(h.db, { mode: 'elements', features: { fleet: { enabled: false } } });
        h.db.startShift(M.lead);
        await expect(crews.setElementHull({ organizationId: ORG, userId: M.lead, userShipId: HULL.leads, actor: actor(M.lead) })).rejects.toThrow(CREW_WORDS.fleetOff);
        const board = await duty.getDutyBoard(ORG, viewer(M.lead, PERMS.member), { clientRoleId: W.ROLE.client });
        expect(board.elements).toHaveLength(1);
        expect(board.elements![0]).not.toHaveProperty('hull');
    });
});

describe('a swap: the new hull is checked with the old one still held', () => {
    const SPARE = 5;     // a second hull the mate owns
    const RETIRED = 6;   // a hull the mate owns, sold
    const addMateHull = (id: number, over: Record<string, unknown> = {}) => {
        rows('user_ships').push({ ...rows('user_ships').find((s) => s.id === HULL.mates)!, id, ...over });
    };
    async function crewFlyingMates(): Promise<string> {
        const elementId = await crew();
        await crews.setElementHull({ organizationId: ORG, userId: M.mate, userShipId: HULL.mates, actor: actor(M.mate) });
        expect(bookingsOf(HULL.mates)).toEqual([expect.objectContaining({ holder_id: elementId, state: 'held' })]);
        h.db.emits = [];
        return elementId;
    }
    const keepsMates = (elementId: string) => {
        expect(bookingsOf(HULL.mates)).toEqual([expect.objectContaining({ holder_id: elementId, state: 'held', ended_at: null, ended_reason: null, ended_by: null })]);
    };
    const swap = (userShipId: unknown) => crews.setElementHull({ organizationId: ORG, userId: M.mate, userShipId, actor: actor(M.mate) });

    it("another org's hull id: a SecurityDenial, and the crew keeps its hull (nothing released, nothing signalled)", async () => {
        const elementId = await crewFlyingMates();
        await expect(swap(HULL.foreign)).rejects.toBeInstanceOf(SecurityDenial);
        keepsMates(elementId);
        expect(fleetSignals()).toEqual([]);
    });

    it("a hull the setter does not own: refused, and the crew keeps its hull", async () => {
        const elementId = await crewFlyingMates();
        await expect(swap(HULL.leads)).rejects.toBeInstanceOf(SecurityDenial);
        keepsMates(elementId);
        expect(bookingsOf(HULL.leads)).toEqual([]);
        expect(fleetSignals()).toEqual([]);
    });

    it('a retired hull: refused, and the crew keeps its hull', async () => {
        const elementId = await crewFlyingMates();
        addMateHull(RETIRED, { archived_at: isoIn(-HOUR), archived_by: M.mate, archive_reason: 'sold' });
        await expect(swap(RETIRED)).rejects.toThrow();
        keepsMates(elementId);
        expect(bookingsOf(RETIRED)).toEqual([]);
        expect(fleetSignals()).toEqual([]);
    });

    it('a hull already booked then: refused in the clash words, and the crew keeps its hull', async () => {
        const elementId = await crewFlyingMates();
        addMateHull(SPARE);
        rows('fleet_bookings').push({ id: 'b0000000-0000-4000-8000-000000000002', organization_id: ORG, user_ship_id: SPARE, holder_kind: 'owner_reserved', holder_id: String(M.mate), starts_at: isoIn(HOUR), ends_at: isoIn(5 * HOUR), state: 'held', ended_at: null, ended_reason: null, ended_by: null, created_by: M.mate, created_at: isoIn(-HOUR), requested_until: null, approved_at: null, approved_by: null });
        await expect(swap(SPARE)).rejects.toThrow('That hull is already booked then.');
        keepsMates(elementId);
        expect(fleetSignals()).toEqual([]);
    });

    it("the new hull's write refusing after the release (a race): the old booking is held again, the failure's text never reaches the caller", async () => {
        const elementId = await crewFlyingMates();
        addMateHull(SPARE);
        h.db.failNext.push({ table: 'fleet_bookings', verb: 'insert' });
        await expect(swap(SPARE)).rejects.toThrow('Failed to book the hull');
        keepsMates(elementId);
        expect(bookingsOf(SPARE)).toEqual([]);
    });

    it('a swap that passes releases the old hull and holds the new one', async () => {
        const elementId = await crewFlyingMates();
        addMateHull(SPARE);
        await swap(SPARE);
        expect(bookingsOf(HULL.mates)[0]).toMatchObject({ state: 'released', ended_reason: 'released', ended_by: M.mate });
        expect(bookingsOf(SPARE)).toEqual([expect.objectContaining({ holder_id: elementId, state: 'held' })]);
    });
});

// No index says "one hull per element" (031), so the write is read back: of two holds the earliest made stands and every
// other is given back, and a hold whose setter is no longer in the element is given back; both refused in words.
describe('a hold that does not stand is given back', () => {
    const onInsert = (then: () => void) => {
        const list = rows('fleet_bookings');
        const push = list.push.bind(list);
        list.push = (...r) => { const n = push(...r); list.push = push; then(); return n; };
    };
    const other = (elementId: string, over: Record<string, unknown> = {}) => ({ id: 'b0000000-0000-4000-8000-0000000000aa', organization_id: ORG, user_ship_id: HULL.orgShip, holder_kind: 'element', holder_id: elementId, starts_at: isoIn(-HOUR), ends_at: isoIn(HOUR), state: 'held', ended_at: null, ended_reason: null, ended_by: null, created_by: M.lead, created_at: isoIn(-1000), requested_until: null, approved_at: null, approved_by: null, ...over });

    it('two members set a ship at once: the second to land is refused, and the crew holds one hull', async () => {
        const elementId = await crew();
        onInsert(() => { rows('fleet_bookings').push(other(elementId)); });
        await expect(crews.setElementHull({ organizationId: ORG, userId: M.mate, userShipId: HULL.mates, actor: actor(M.mate) })).rejects.toThrow(CREW_WORDS.hullOvertaken);
        expect(rows('fleet_bookings').filter((b) => b.state === 'held').map((b) => b.user_ship_id)).toEqual([HULL.orgShip]);
        expect(bookingsOf(HULL.mates)).toEqual([expect.objectContaining({ state: 'released', ended_by: M.mate })]);
    });

    it("a hold made later than this one is given back, its owner's or not, and signalled; this one stands", async () => {
        const elementId = await crew();
        // The other's insert began later and was committed first, so its own read-back saw it alone.
        onInsert(() => { rows('fleet_bookings').push(other(elementId, { created_at: isoIn(HOUR) })); });
        await crews.setElementHull({ organizationId: ORG, userId: M.mate, userShipId: HULL.mates, actor: actor(M.mate) });
        expect(bookingsOf(HULL.mates)).toEqual([expect.objectContaining({ state: 'held' })]);
        expect(bookingsOf(HULL.orgShip)).toEqual([expect.objectContaining({ state: 'released', ended_reason: 'released' })]);
        expect(fleetSignals()).toContainEqual({ userShipId: HULL.orgShip });
    });

    describe('a swap', () => {
        const SPARE = 5;
        const swap = () => crews.setElementHull({ organizationId: ORG, userId: M.mate, userShipId: SPARE, actor: actor(M.mate) });
        const heldHulls = () => rows('fleet_bookings').filter((b) => b.state === 'held').map((b) => b.user_ship_id);
        async function flyingMates(): Promise<string> {
            const elementId = await crew();
            rows('user_ships').push({ ...rows('user_ships').find((s) => s.id === HULL.mates)!, id: SPARE });
            await crews.setElementHull({ organizationId: ORG, userId: M.mate, userShipId: HULL.mates, actor: actor(M.mate) });
            return elementId;
        }

        it.each(['duty_shifts', 'duty_element_members', 'fleet_bookings'])('a read-back of %s that fails keeps the new ship: the crew is never left with none', async (table) => {
            await flyingMates();
            onInsert(() => { h.db.failNext.push({ table, verb: 'select' }); });
            await expect(swap()).resolves.toMatchObject({ bookingId: expect.any(String) });
            expect(h.db.failNext).toEqual([]);
            expect(heldHulls()).toEqual([SPARE]);
        });

        it('a ship another member set at the same moment stands alone, and the old one is not held beside it', async () => {
            const elementId = await flyingMates();
            onInsert(() => { rows('fleet_bookings').push(other(elementId)); });
            await expect(swap()).rejects.toThrow(CREW_WORDS.hullOvertaken);
            expect(heldHulls()).toEqual([HULL.orgShip]);
        });

        it("the new ship's write refusing while another member's stands: theirs stays, the old one is not held again", async () => {
            const elementId = await flyingMates();
            rows('fleet_bookings').push(other(elementId, { ends_at: isoIn(4 * HOUR), created_at: isoIn(HOUR) }));
            h.db.failNext.push({ table: 'fleet_bookings', verb: 'insert' });
            await expect(swap()).rejects.toThrow('Failed to book the hull');
            expect(heldHulls()).toEqual([HULL.orgShip]);
        });

        it('going off duty meanwhile gives the new one back', async () => {
            await flyingMates();
            onInsert(() => { live(M.mate)!.ends_at = isoIn(-1000); });
            await expect(swap()).rejects.toThrow(CREW_WORDS.hullOvertaken);
            expect(heldHulls()).toEqual([]);
        });

        // Every statement of every caller waits its turn and the turns are dealt at random (seeded), with each hold's
        // created_at one of two instants (ties, and an insert that began first and landed last), rows that tie read back in
        // either order, and in half the runs one insert that fails.
        it.each([
            ['two callers, no ship yet', 2, false],
            ['two callers swapping', 2, true],
            ['three callers swapping', 3, true],
        ])('%s: exactly one hull is left in every order', async (_l, callers, flying) => {
            const who = new AsyncLocalStorage<number>();
            const users = [M.lead, M.mate, M.third];
            const client = h.db.client as unknown as { from: (t: string) => { then: (...a: unknown[]) => unknown } };
            const from = client.from;
            const ends = new Set<string>();
            try {
                for (let run = 0; run < 400; run += 1) {
                    let seed = run * 7919 + 1;
                    const pick = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
                    W.seedDutyWorld(h.db, { mode: 'elements' });
                    cache.clear();
                    h.db.calls.length = 0;
                    const elementId = await crew();
                    if (callers === 3) {
                        h.db.startShift(M.third, { ends_at: isoIn(2 * HOUR) });
                        await crews.joinCrew({ organizationId: ORG, userId: M.third, elementId });
                    }
                    const org = rows('user_ships').find((s) => s.id === HULL.orgShip)!;
                    rows('user_ships').push({ ...org, id: SPARE }, { ...org, id: 6 }, { ...org, id: 7 });
                    const set = (userId: number, userShipId: number) => crews.setElementHull({ organizationId: ORG, userId, userShipId, actor: actor(userId, PERMS.fleetOfficer) });
                    if (flying) await set(M.lead, SPARE);
                    const times = [isoIn(1000), isoIn(2000)];
                    const list = rows('fleet_bookings');
                    const push = list.push.bind(list);
                    list.push = (...r) => { for (const b of r) b.created_at = times[pick(2)]; return push(...r); };
                    const turns: Array<() => void> = [];
                    client.from = (t) => {
                        const b = from(t);
                        if (who.getStore() === undefined) return b;
                        const then = b.then.bind(b);
                        b.then = (res, rej) => new Promise<void>((go) => { turns.push(go); }).then(() => then(res, rej));
                        return b;
                    };
                    let settled = 0;
                    if (pick(2) === 1) h.db.failNext.push({ table: 'fleet_bookings', verb: 'insert' });
                    // Two of the ships, or the same one twice: a refused write takes its old hull back.
                    const all = Promise.allSettled(users.slice(0, callers).map((u, i) => who.run(i, () => set(u, [HULL.orgShip, 6, 7][pick(3)]).finally(() => { settled += 1; }))));
                    while (settled < callers || turns.length > 0) {
                        await new Promise((r) => { setImmediate(r); });
                        if (pick(2) === 1) list.reverse();
                        if (turns.length > 0) turns.splice(pick(turns.length), 1)[0]();
                    }
                    const results = await all;
                    client.from = from;
                    const held = list.filter((b) => b.state === 'held' && b.holder_id === elementId);
                    expect(held, `run ${run}`).toHaveLength(1);
                    for (const r of results) if (r.status === 'rejected') expect([CREW_WORDS.hullOvertaken, 'That hull is already booked then.', 'Failed to book the hull']).toContain((r.reason as Error).message);
                    ends.add(`${results.map((r) => r.status[0]).join('')}:${held[0].user_ship_id}`);
                }
            } finally { client.from = from; }
            // The orders really crossed: more than one of the ways it can end was met.
            expect(ends.size).toBeGreaterThan(3);
        });
    });

    it('the crew stands down while the ship is being set: nothing stays booked for a crew that is gone', async () => {
        const elementId = await crew();
        // The stand-down ran before the hold was written, so 031's trigger released nothing of it.
        onInsert(() => {
            for (const m of rows('duty_element_members')) if (m.element_id === elementId && m.shift_id === live(M.mate)!.id) m.element_id = 'e0e0e0e0-0000-4000-8000-00000000ffff';
        });
        await expect(crews.setElementHull({ organizationId: ORG, userId: M.mate, userShipId: HULL.mates, actor: actor(M.mate) })).rejects.toThrow(CREW_WORDS.hullOvertaken);
        expect(bookingsOf(HULL.mates)).toEqual([expect.objectContaining({ state: 'released' })]);
    });

    it("another crew's or another org's hold is not this crew's", async () => {
        const elementId = await crew();
        rows('fleet_bookings').push(other(elementId, { organization_id: W.OTHER, user_ship_id: HULL.foreign }), other('e0e0e0e0-0000-4000-8000-00000000eeee', { id: 'b0000000-0000-4000-8000-0000000000ab' }));
        await crews.setElementHull({ organizationId: ORG, userId: M.mate, userShipId: HULL.mates, actor: actor(M.mate) });
        expect(bookingsOf(HULL.mates)).toEqual([expect.objectContaining({ state: 'held' })]);
    });
});

describe('the releases, and their signals', () => {
    // Drop the solo branch from leaveCrewOnDemote and the Client keeps the hull held to their shift's end.
    it("a move to the Client role releases a solo's hull (released) and signals it; the shift stays, nobody else's booking touched", async () => {
        h.db.startShift(M.lead, { ends_at: isoIn(2 * HOUR) });
        h.db.startShift(M.mate, { ends_at: isoIn(2 * HOUR) });
        await crews.setElementHull({ organizationId: ORG, userId: M.lead, userShipId: HULL.leads, actor: actor(M.lead) });
        await crews.setElementHull({ organizationId: ORG, userId: M.mate, userShipId: HULL.mates, actor: actor(M.mate) });
        const solo = h.db.elementOf(live(M.lead)!.id as string)!;
        rows('fleet_bookings').push({ ...bookingsOf(HULL.leads)[0], id: 'ffffffff-0000-4000-8000-000000000001', organization_id: W.OTHER, user_ship_id: HULL.foreign });
        h.db.emits = [];
        await expect(crews.leaveCrewOnDemote(ORG, M.lead)).resolves.toBe(true);
        expect(bookingsOf(HULL.leads)).toEqual([expect.objectContaining({ holder_id: solo.id, state: 'released', ended_reason: 'released' })]);
        expect(bookingsOf(HULL.foreign)[0]).toMatchObject({ state: 'held' });
        expect(bookingsOf(HULL.mates)[0]).toMatchObject({ state: 'held' });
        expect(fleetSignals()).toEqual([{ userShipId: HULL.leads }]);
        expect(live(M.lead)).toBeDefined();
        // Nothing left to release: a second move ends nothing.
        await expect(crews.leaveCrewOnDemote(ORG, M.lead)).resolves.toBe(false);
    });

    it("the owner's leave releases their own hull (released) and signals it; the crew carries on", async () => {
        const elementId = await crew();
        await crews.setElementHull({ organizationId: ORG, userId: M.mate, userShipId: HULL.mates, actor: actor(M.mate) });
        h.db.emits = [];
        await crews.leaveCrew({ organizationId: ORG, userId: M.mate });
        expect(bookingsOf(HULL.mates)[0]).toMatchObject({ state: 'released', ended_reason: 'released' });
        expect(fleetSignals()).toEqual([{ userShipId: HULL.mates }]);
        expect(rows('duty_elements').find((e) => e.id === elementId)!.stood_down_at).toBeNull();
    });

    it("the owner's end releases their own hull and the end signals it", async () => {
        await crew();
        await crews.setElementHull({ organizationId: ORG, userId: M.mate, userShipId: HULL.mates, actor: actor(M.mate) });
        h.db.emits = [];
        await duty.endShift({ organizationId: ORG, userId: M.mate });
        expect(bookingsOf(HULL.mates)[0]).toMatchObject({ state: 'released', ended_reason: 'released' });
        expect(fleetSignals()).toEqual([{ userShipId: HULL.mates }]);
    });

    it("the officer's clear and the sweep's expiry signal what they release too", async () => {
        await crew();
        await crews.setElementHull({ organizationId: ORG, userId: M.mate, userShipId: HULL.mates, actor: actor(M.mate) });
        h.db.emits = [];
        await duty.clearShift({ organizationId: ORG, targetUserId: M.mate, clearedBy: M.officer });
        expect(fleetSignals()).toEqual([{ userShipId: HULL.mates }]);
        await crews.setElementHull({ organizationId: ORG, userId: M.lead, userShipId: HULL.orgShip, actor: actor(M.lead, PERMS.fleetOfficer) });
        h.db.emits = [];
        live(M.lead)!.ends_at = isoIn(-60_000);
        await duty.expireShifts();
        // The last end stood the crew down empty, and its booking went with it (stood_down). A release a moment
        // earlier may be signalled again: a duplicate is a refetch, never harm.
        expect(bookingsOf(HULL.orgShip)[0]).toMatchObject({ state: 'released', ended_reason: 'stood_down' });
        expect(fleetSignals()).toContainEqual({ userShipId: HULL.orgShip });
        for (const p of fleetSignals()) expect(Object.keys(p)).toEqual(['userShipId']);
    });

    it("a stand-down releases the crew's booking (stood_down) and signals it", async () => {
        const elementId = await crew();
        await crews.setElementHull({ organizationId: ORG, userId: M.mate, userShipId: HULL.mates, actor: actor(M.mate) });
        h.db.emits = [];
        await crews.standDownCrewByOfficer({ organizationId: ORG, elementId, actorId: M.officer });
        expect(bookingsOf(HULL.mates)[0]).toMatchObject({ state: 'released', ended_reason: 'stood_down' });
        expect(fleetSignals()).toEqual([{ userShipId: HULL.mates }]);
    });

    it('a top-up moves the booking to the new stand-down time, never shorter', async () => {
        h.db.startShift(M.lead, { ends_at: isoIn(HOUR) });
        await crews.setElementHull({ organizationId: ORG, userId: M.lead, userShipId: HULL.leads, actor: actor(M.lead) });
        await duty.topUpShift({ organizationId: ORG, userId: M.lead });
        expect(Date.parse(String(bookingsOf(HULL.leads)[0].ends_at))).toBe(Date.parse(String(live(M.lead)!.ends_at)));
        expect(Date.parse(String(bookingsOf(HULL.leads)[0].ends_at))).toBeGreaterThan(Date.now() + 2.5 * HOUR);
    });
});
