import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The week's `booking` in The org (lib/db/fleetReadiness.ts readWeekCalendarBookings): the window's held and requested bookings
// are read first, then only the hulls they name, so the read never walks the whole register (181 statements and 452 ms at 9,823
// hulls, a `failed` kind at 10,000). The calendar's visibility rule is unchanged: a booking on a hull this viewer may not see is
// neither drawn nor counted, and its operation is never looked up.
// =============================================================================

const h = vi.hoisted(() => ({
    fake: null as null | { client: { from: (t: string) => unknown } },
}));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/supabaseServer')>();
    return { ...actual, supabase: { from: (t: string) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.from(t); } } };
});
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    isClientCaller: async () => false,
    placedClientRoleId: async () => 1,
    moduleSwitchOf: async () => true,
}));

import { runWeek } from '../lib/db/week/run';
import { liveGateMaps } from '../api/actions/search';
import { _resetSearchSlots } from '../lib/db/search/limits';
import { ORG, WINDOW, NOW } from './fixtures/weekWorld';
import { bandBWorld, BANDB_VIEWERS, BK, HULL, BOOKINGS, booking as bkRow, hull as hullRow, type BandBWorldOpts } from './fixtures/weekBandBWorld';
import type { FakePostgrest } from './helpers/fakePostgrest';
import { timeBudget } from './helpers/timeBudget';

beforeEach(() => { _resetSearchSlots(); });

let world: FakePostgrest;
const readOrg = async (opts: BandBWorldOpts = {}, viewer: unknown = BANDB_VIEWERS.admin) => {
    world = bandBWorld(opts);
    h.fake = { client: world.supabase };
    return JSON.stringify(await runWeek({
        organizationId: ORG, viewer: viewer as never, scope: 'org', window: WINDOW, zoneSource: 'utc', kinds: ['booking'], also: [],
        maps: await liveGateMaps(), nowMs: NOW,
    }));
};
type Group = { kind: string; state: string; more: boolean; rows: Array<{ id: string }> };
const bookingGroup = (blob: string): Group | undefined => (JSON.parse(blob) as { groups: Group[] }).groups.find((g) => g.kind === 'booking');
const idsOf = (blob: string) => (bookingGroup(blob)?.rows ?? []).map((r) => r.id).sort();
const hullReads = () => world.calls.filter((c) => c.table === 'user_ships' && c.op === 'select');
const hullIdsRead = () => hullReads().flatMap((c) => (c.rows ?? []).map((r) => r.id as number));

/** The bookings the admin's calendar shows this week (the band b world's own answer). */
const ORG_SEES = [BK.op, BK.requested, BK.own, BK.hiddenOp, BK.crew, BK.span].sort();

describe("The org's bookings read the window's bookings first", () => {
    it('reads only the hulls the week\'s bookings name, never the register: 300 more shared hulls change no read and no row', async () => {
        const quiet = Array.from({ length: 300 }, (_, i) => hullRow(6000 + i, null, 'pledged', { custom_name: `Quiet ${i}` }));
        // One of them is booked next week only: outside the window, so its hull is never read either.
        const nextWeek = bkRow('0b0b9999-0000-4000-8000-000000000001', 6000, 'element', '2026-12-01T10:00:00.000Z', '2026-12-01T12:00:00.000Z');
        const blob = await readOrg({ hulls: quiet, bookings: [nextWeek] });
        expect(idsOf(blob)).toEqual(ORG_SEES);
        expect(bookingGroup(blob)?.state).toBe('server');
        // Every hull read is narrowed by id to the window's booked hulls, and reads no hull outside them.
        const booked = new Set(BOOKINGS.filter((b) => b.organization_id === ORG && b.state !== 'cancelled' && b.holder_kind !== 'loan'
            && b.ends_at > WINDOW.from && b.starts_at < WINDOW.to).map((b) => b.user_ship_id));
        expect(hullReads().length).toBeGreaterThan(0);
        for (const c of hullReads()) {
            const byId = c.filters.find((f) => f[0] === 'in' && f[1] === 'id');
            expect(byId, 'a hull read not narrowed by id').toBeDefined();
            for (const id of byId?.[2] as number[]) expect(booked.has(id)).toBe(true);
        }
        expect(hullIdsRead().every((id) => booked.has(id))).toBe(true);
        expect(hullIdsRead().length).toBeLessThanOrEqual(booked.size);
        // The bookings once (a count and a page), the hulls once (a short chunk checked by one count): never the register's pages.
        expect(world.calls.filter((c) => c.table === 'fleet_bookings').length).toBe(2);
        expect(hullReads().length).toBeLessThanOrEqual(2);
    });

    it('a week with no booking reads no hull at all', async () => {
        await readOrg({ base: false, hulls: [hullRow(HULL.albatross, 10, 'pledged')] });
        expect(hullReads()).toEqual([]);
    });

    it('the same rows for the officer whether the register holds 300 more hulls or not', async () => {
        const quiet = Array.from({ length: 300 }, (_, i) => hullRow(6000 + i, null, 'pledged'));
        expect(await readOrg({ hulls: quiet })).toBe(await readOrg());
    });
});

describe('a booking on a hull the viewer may not see is neither drawn nor counted', () => {
    const OP_UNSEEN = '0f0f0f0f-0000-4000-8000-0000000000aa';
    const EARLY = '2026-11-23T00:00:00.000Z';
    const minute = (i: number) => new Date(Date.parse('2026-11-25T13:00:00.000Z') + i * 60_000).toISOString();
    const id = (prefix: string, i: number) => `${prefix}-0000-4000-8000-${String(i).padStart(12, '0')}`;
    // A member's private hull, the officer's own private hull, a departed owner's, a Client's, an archived and a v15-Sold hull.
    const unseenHulls = [
        hullRow(HULL.hidden, 10, 'private'), hullRow(HULL.adminPrivate, 12, 'private'), hullRow(HULL.departed, 22, 'pledged'),
        hullRow(HULL.client, 23, 'pledged'), hullRow(HULL.retired, 10, 'pledged', { archived_at: '2026-11-01T00:00:00.000Z' }),
        hullRow(7001, 20, 'pledged', { status: 'Sold' }),
    ];
    const unseen = unseenHulls.flatMap((x, j) => Array.from({ length: 5 }, (_, i) => bkRow(id('0b0b7777', j * 100 + i), x.id as number, 'operation', EARLY,
        '2026-11-23T00:30:00.000Z', { holder_id: OP_UNSEEN })));

    it('none is drawn, and the operation it is held for is never looked up', async () => {
        const blob = await readOrg({ base: false, hulls: [hullRow(HULL.albatross, 10, 'pledged'), ...unseenHulls], bookings: [...unseen, bkRow(BK.crew, HULL.albatross, 'element', minute(1), minute(2))] });
        expect(idsOf(blob)).toEqual([BK.crew]);
        const asked = world.calls.filter((c) => c.table === 'operations').flatMap((c) => c.filters.filter((f) => f[0] === 'in').flatMap((f) => f[2] as string[]));
        expect(asked).not.toContain(OP_UNSEEN);
    });

    it('at the cap, first in order: the answer is byte-identical with and without them, server, no more', async () => {
        const hulls = [hullRow(HULL.albatross, 10, 'pledged'), ...unseenHulls];
        const full = Array.from({ length: 200 }, (_, i) => bkRow(id('0b0b8888', i), HULL.albatross, 'element', minute(i), minute(i + 1)));
        const withThem = await readOrg({ base: false, hulls, bookings: [...unseen, ...full] });
        expect(await readOrg({ base: false, hulls, bookings: full })).toBe(withThem);
        const g = bookingGroup(withThem);
        expect([g?.state, g?.more, g?.rows.length]).toEqual(['server', false, 200]);
    });
});

describe("bookings on hulls no officer may see never reach the window read's cap", () => {
    // One member with fleet:manage_own can hold 50 bookings ahead on each of their hulls (FLEET_BOOKING_MAX_AHEAD_PER_HULL),
    // private ones included, and keep up to 1,000 hulls: 101 x 50 = 5,050 bookings in the week, over BOOKING_READ_MAX, on hulls
    // the calendar never shows. Each kind of withheld hull alone is past the cap, so the rule's every part is in the SQL.
    const at = (k: number) => new Date(Date.parse('2026-11-23T06:00:00.000Z') + k * 2 * 3600_000).toISOString();
    const withheld = {
        private: (id: number) => hullRow(id, 10, 'private'),
        archived: (id: number) => hullRow(id, 10, 'pledged', { archived_at: '2026-11-01T00:00:00.000Z' }),
        sold: (id: number) => hullRow(id, 10, 'pledged', { status: 'Sold' }),
    };
    it.each(Object.keys(withheld) as Array<keyof typeof withheld>)('%s hulls: 5,050 bookings leave The org byte-identical, server', async (kind) => {
        const hulls = Array.from({ length: 101 }, (_, j) => withheld[kind](8000 + j));
        const theirs = hulls.flatMap((x, j) => Array.from({ length: 50 }, (_, k) =>
            bkRow(`0b0b6666-0000-4000-8000-${String(j * 100 + k).padStart(12, '0')}`, x.id as number, 'owner_reserved', at(k), at(k + 1), { holder_id: '10', created_by: 10 })));
        const visible = [hullRow(HULL.albatross, 10, 'pledged')];
        const one = [bkRow(BK.crew, HULL.albatross, 'element', '2026-11-25T13:00:00.000Z', '2026-11-25T14:00:00.000Z')];
        const without = await readOrg({ base: false, hulls: [...visible, ...hulls], bookings: one });
        const withThem = await readOrg({ base: false, hulls: [...visible, ...hulls], bookings: [...theirs, ...one] });
        expect(bookingGroup(without)?.state).toBe('server');
        expect(idsOf(without)).toEqual([BK.crew]);
        expect(withThem).toBe(without);
        // Never read: the window read's count and page saw only the one booking on the shared hull.
        expect(world.calls.filter((c) => c.table === 'fleet_bookings' && c.op === 'select').flatMap((c) => c.rows ?? []).map((r) => r.id)).toEqual([BK.crew]);
    }, timeBudget(60_000));

    it("the org's own hull marked private is still the calendar's, and drawn", async () => {
        const blob = await readOrg({ base: false, hulls: [hullRow(9100, null, 'private')], bookings: [bkRow(BK.crew, 9100, 'element', '2026-11-25T13:00:00.000Z', '2026-11-25T14:00:00.000Z')] });
        expect(idsOf(blob)).toEqual([BK.crew]);
    });
});
