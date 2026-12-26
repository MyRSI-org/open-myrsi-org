// The performance pass, the data lane: the Fleet's two whole reads, each held to the answer of the reader it replaced (kept
// below as it was) on rows with every reason to differ, over a PostgREST that applies filters, embeds, order, limit and its
// 1,000-row cut.
//   - readOrgHulls: keyset pages of 1,000 by id with the count on the first, where it counted and then paged 500 by OFFSET.
//   - the calendar's bookings: the window read once, where it read them a hundred hulls at a time, a count and a page each.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeFakePostgrest, type FakeCall } from './helpers/fakePostgrest';

const h = vi.hoisted(() => ({
    fake: null as unknown as import('./helpers/fakePostgrest').FakePostgrest,
    /** Called as the n-th statement of a table is built (1-based): a test can land a write between two pages. */
    before: (() => undefined) as (table: string, n: number) => void,
    built: {} as Record<string, number>,
}));

vi.mock('../lib/supabaseServer', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/supabaseServer')>()),
    supabase: {
        from: (t: string) => {
            h.built[t] = (h.built[t] ?? 0) + 1;
            h.before(t, h.built[t]);
            return h.fake.supabase.from(t);
        },
    },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    getSystemRoles: async () => ({ client: { id: CLIENT_ROLE, name: 'Client' }, member: { id: 2, name: 'Member' } }),
    isModuleOn: async () => true,
}));

const { supabase } = await import('../lib/supabaseServer');
const { readExactly, readExactlyAfter, chunksOf, ExactReadError } = await import('../lib/db/exactReads');
const { KEYSET_PAGE_SIZE } = await import('../lib/db/keysetRead');
const { readOrgHulls, HULL_SELECT, FLEET_READ_MAX } = await import('../lib/db/fleetFilters');
const { readWindowBookings, readEndedLoanHolds, BOOKING_READ_MAX } = await import('../lib/db/fleetReads');
const { readCalendar } = await import('../lib/db/fleetReadiness');

const ORG = '00000000-0000-4000-8000-00000000000a';
const OTHER = '00000000-0000-4000-8000-00000000000b';
const CLIENT_ROLE = 1;

type Row = Record<string, unknown>;
const reads = (table: string): FakeCall[] => h.fake.calls.filter((c) => c.table === table);
const uuid = (n: number, p = 'b00c'): string => `${p}0000-0000-4000-8000-${String(n).padStart(12, '0')}`;

beforeEach(() => {
    h.fake = makeFakePostgrest();
    h.fake.logic = true;
    h.before = () => undefined;
    h.built = {};
});

// ── The readers these replaced, as they were ─────────────────────────────────────────────────────────────────────────────

async function oldOrgHulls(organizationId: string, opts: { archived?: boolean } = {}): Promise<Row[]> {
    const count = () => {
        const q = supabase.from('user_ships').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId);
        return opts.archived ? q : q.is('archived_at', null).neq('status', 'Sold');
    };
    const page = (from: number, to: number) => (opts.archived
        ? supabase.from('user_ships').select(HULL_SELECT).eq('organization_id', organizationId)
            .order('id', { ascending: true }).range(from, to)
        : supabase.from('user_ships').select(HULL_SELECT).eq('organization_id', organizationId).is('archived_at', null).neq('status', 'Sold')
            .order('id', { ascending: true }).range(from, to));
    return readExactly<Row>("the org's hulls", FLEET_READ_MAX, count, page);
}

const VIEW = 'id, user_ship_id, holder_kind, holder_id, starts_at, ends_at, state, requested_until, created_by';
async function oldWindowBookings(organizationId: string, hullIds: readonly number[], w: { startsAt: string; endsAt: string }): Promise<Row[]> {
    const out: Row[] = [];
    for (const chunk of chunksOf([...hullIds])) {
        if (chunk.length === 0) continue;
        out.push(...await readExactly<Row>('the fleet bookings', BOOKING_READ_MAX,
            () => supabase.from('fleet_bookings').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('state', ['held', 'requested']).gt('ends_at', w.startsAt).lt('starts_at', w.endsAt).in('user_ship_id', chunk),
            (from, to) => supabase.from('fleet_bookings').select(VIEW)
                .eq('organization_id', organizationId).in('state', ['held', 'requested']).gt('ends_at', w.startsAt).lt('starts_at', w.endsAt)
                .in('user_ship_id', chunk).order('starts_at', { ascending: true }).order('id', { ascending: true }).range(from, to)));
    }
    return out;
}
async function oldEndedLoanHolds(organizationId: string, hullIds: readonly number[], endedBy: string): Promise<Row[]> {
    const out: Row[] = [];
    for (const chunk of chunksOf([...hullIds])) {
        if (chunk.length === 0) continue;
        out.push(...await readExactly<Row>('the overdue loan holds', BOOKING_READ_MAX,
            () => supabase.from('fleet_bookings').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).eq('state', 'held').eq('holder_kind', 'loan').lte('ends_at', endedBy).in('user_ship_id', chunk),
            (from, to) => supabase.from('fleet_bookings').select(VIEW)
                .eq('organization_id', organizationId).eq('state', 'held').eq('holder_kind', 'loan').lte('ends_at', endedBy).in('user_ship_id', chunk)
                .order('ends_at', { ascending: true }).order('id', { ascending: true }).range(from, to)));
    }
    return out;
}

// ── The world ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const hull = (id: number, extra: Row = {}): Row => ({
    id, organization_id: ORG, user_id: 100 + (id % 40), ship_id: 1 + (id % 5), custom_name: id % 3 ? `Hull ${id}` : null, loadout_notes: 'notes',
    status: 'Active', is_primary: false, created_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-10-02T00:00:00.000Z', claim_level: ['visible', 'pledged', 'loanable'][id % 3],
    condition: 'flyable', berth_id: null, cover_until: null, cover_lti: false, cover_told: 0, org_owned: false, lent_out: false, in_storage: false,
    archived_at: null, archive_reason: null,
    ship: { id: 1 + (id % 5), name: `Model ${id % 5}`, manufacturer: 'Anvil', role: 'Cargo', career: 'Transport', size: 'large', crew_min: 1, crew_max: 4, cargo_capacity: 96, image_url: null },
    owner: { id: 100 + (id % 40), name: `Member ${id % 40}`, avatar_url: null, role_id: 2, deleted_at: null },
    ...extra,
});

/** `n` hulls of the org, every ninth not live (archived, Sold), every seventh private, another org's between them, out of id order. */
function fleet(n: number): Row[] {
    const rows: Row[] = [];
    for (let i = 1; i <= n; i++) {
        if (i % 18 === 0) rows.push(hull(i, { archived_at: '2026-09-01T00:00:00.000Z' }));
        else if (i % 9 === 0) rows.push(hull(i, { status: 'Sold' }));
        else if (i % 7 === 0) rows.push(hull(i, { claim_level: 'private' }));
        else if (i % 11 === 0) rows.push(hull(i, { org_owned: true, claim_level: 'loanable', user_id: 100 }));
        else if (i % 13 === 0) rows.push(hull(i, { organization_id: OTHER }));
        else rows.push(hull(i));
    }
    // Stored in another order than their ids (a stride prime to n), as a heap holds them.
    return rows.map((_, i) => rows[(i * 7919) % rows.length]);
}

describe('readOrgHulls: keyset pages of 1,000 by id, the count on the first', () => {
    it.each([[0, false], [1, false], [300, false], [2350, false], [2350, true]] as const)('%i hulls (archived too: %s): exactly the old reader\'s answer, in fewer statements', async (n, archived) => {
        h.fake.tables.user_ships = fleet(n);
        h.fake.project = true;
        const old = await oldOrgHulls(ORG, { archived });
        const before = reads('user_ships').length;
        h.fake.calls.length = 0;
        const now = await readOrgHulls(ORG, { archived });
        expect(now).toEqual(old);
        expect(now.length).toBe(old.length);
        const pages = Math.max(1, Math.ceil(old.length / 1000));
        // One page carries its own count; more than one is counted again at the end.
        expect(reads('user_ships').length).toBe(pages + (pages > 1 ? 1 : 0));
        expect(before).toBe(1 + Math.ceil(old.length / 500) + (old.length > 500 ? 1 : 0));
        expect(reads('user_ships').length).toBeLessThanOrEqual(before);
    });

    it('reads no row by OFFSET, and each page starts past the last id read', async () => {
        h.fake.tables.user_ships = fleet(2350);
        await readOrgHulls(ORG, { archived: true });
        const pages = reads('user_ships').filter((c) => c.returned > 0);
        expect(pages.length).toBe(3);
        expect(pages.every((c) => c.range === null)).toBe(true);
        pages.slice(1).forEach((c, i) => {
            const last = (pages[i].rows ?? []).at(-1)?.id;
            expect(c.filters.find((f) => f[0] === 'gt')).toEqual(['gt', 'id', last]);
        });
    });

    it('a server that cuts a page lower is continued, never taken as the end', async () => {
        h.fake.tables.user_ships = fleet(700);
        const whole = await oldOrgHulls(ORG);
        h.fake.maxRows = 130;
        expect(await readOrgHulls(ORG)).toEqual(whole);
    });

    it.each([
        ['a hull taken away', () => { h.fake.tables.user_ships = h.fake.tables.user_ships.filter((r) => r.id !== 5); }],
        ['a hull added', () => { h.fake.tables.user_ships.push(hull(9001)); }],
        ['every hull past the first page taken away', () => { h.fake.tables.user_ships = h.fake.tables.user_ships.filter((r) => Number(r.id) < 1200); }],
    ] as const)('%s while it was read: refused, never a part', async (_w, change) => {
        h.fake.tables.user_ships = fleet(2350);
        h.before = (t, n) => { if (t === 'user_ships' && n === 2) change(); };
        await expect(readOrgHulls(ORG)).rejects.toMatchObject({ problem: 'changed' });
    });

    it('over its cap is refused at the first page; a failed page and an uncounted one are refused', async () => {
        h.fake.tables.user_ships = Array.from({ length: FLEET_READ_MAX + 1 }, (_, i) => hull(i + 1));
        await expect(readOrgHulls(ORG)).rejects.toMatchObject({ problem: 'over_cap' });
        expect(reads('user_ships').length).toBe(1);
        h.fake.tables.user_ships = fleet(2350);
        h.fake.failOn('user_ships', reads('user_ships').length + 2);
        await expect(readOrgHulls(ORG)).rejects.toBeInstanceOf(ExactReadError);
        await expect(readExactlyAfter<{ id: number }>('rows', 10, (r) => r.id, async () => ({ data: [{ id: 1 }], error: null, count: null }), async () => ({ count: 1, error: null })))
            .rejects.toMatchObject({ problem: 'count_failed' });
    });

    it('a page that answers a row it already answered is refused', async () => {
        const first = Array.from({ length: KEYSET_PAGE_SIZE }, (_, i) => ({ id: i + 1 }));
        await expect(readExactlyAfter<{ id: number }>('rows', 5000, (r) => r.id,
            async (after) => ({ data: after === null ? first : first.slice(0, 1), error: null, count: after === null ? 1001 : null }),
            async () => ({ count: 1001, error: null }))).rejects.toMatchObject({ problem: 'changed' });
    });
});

// ── The calendar ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const WEEK = { startsAt: '2026-11-23T00:00:00.000Z', endsAt: '2026-11-30T00:00:00.000Z' };
const from = (hours: number): string => new Date(Date.parse(WEEK.startsAt) + hours * 3_600_000).toISOString();
const booking = (n: number, hullId: number | null, startH: number, endH: number, extra: Row = {}): Row => ({
    id: uuid(n), organization_id: ORG, user_ship_id: hullId, holder_kind: 'operation', holder_id: uuid(n % 40, '0f0f'), starts_at: from(startH), ends_at: from(endH),
    state: 'held', requested_until: null, created_by: 100, ...extra,
});
/** Bookings carry their hull as PostgREST's inner embed answers it. */
const withHulls = (rows: Row[], hulls: readonly Row[]): Row[] => {
    const byId = new Map(hulls.map((x) => [x.id, x]));
    return rows.map((b) => ({ ...b, hull: b.user_ship_id === null ? null : byId.get(b.user_ship_id) ?? null }));
};
const VIEWED = ['id', 'user_ship_id', 'holder_kind', 'holder_id', 'starts_at', 'ends_at', 'state', 'requested_until', 'created_by'];
const viewed = (rows: ReadonlyArray<unknown>): Row[] => rows.map((r) => Object.fromEntries(VIEWED.map((k) => [k, (r as Row)[k]])));
const byId = (rows: ReadonlyArray<unknown>): Row[] => viewed(rows).sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
const perHull = (rows: ReadonlyArray<unknown>): Record<string, unknown[]> => {
    const out: Record<string, unknown[]> = {};
    for (const r of rows as Row[]) (out[String(r.user_ship_id)] ??= []).push(r.id);
    return out;
};

/** Every hull, the live shared ones' ids, and bookings with every reason to be in or out of the week. */
function world(hullCount: number, perHullBookings: number): { hulls: Row[]; shared: number[]; bookings: Row[] } {
    const hulls = fleet(hullCount);
    const shared = hulls.filter((r) => r.organization_id === ORG && r.archived_at === null && r.status !== 'Sold' && (r.org_owned || r.claim_level !== 'private')).map((r) => r.id as number).sort((a, b) => a - b);
    const bookings: Row[] = [];
    let n = 0;
    for (const x of hulls) {
        for (let k = 0; k < perHullBookings; k++) {
            const startH = -60 + ((n * 37) % 260);
            bookings.push(booking(++n, x.id as number, startH, startH + 1 + (n % 5), {
                organization_id: x.organization_id, state: ['held', 'requested', 'held', 'released', 'cancelled'][n % 5],
                holder_kind: ['operation', 'loan', 'element', 'owner_reserved'][n % 4],
            }));
        }
    }
    // The window's own edges on a shared hull: one ending as it starts, one starting as it ends (both out), one across it whole.
    bookings.push(booking(++n, shared[0], -5, 0), booking(++n, shared[0], 168, 170), booking(++n, shared[0], -400, 400), booking(++n, null, 1, 2));
    // Another org's booking naming the same hull id: never this org's.
    bookings.push(booking(n + 1, shared[1], 5, 6, { organization_id: OTHER }));
    return { hulls, shared, bookings };
}

describe("the calendar's bookings: the window read once", () => {
    it.each([[40, 3], [300, 2], [900, 3]] as const)('%i hulls, %i bookings each: the old reader\'s rows, each hull\'s in the same order, in one statement', async (hullCount, each) => {
        const w = world(hullCount, each);
        h.fake.tables.user_ships = w.hulls;
        h.fake.tables.fleet_bookings = withHulls(w.bookings, w.hulls);
        const old = await oldWindowBookings(ORG, w.shared, WEEK);
        const before = reads('fleet_bookings').length;
        h.fake.calls.length = 0;
        const now = await readWindowBookings(ORG, w.shared, WEEK);
        expect(old.length).toBeGreaterThan(20);
        expect(byId(now)).toEqual(byId(old));
        expect(perHull(now)).toEqual(perHull(old));
        // A hundred hulls or fewer was one read of each already: the very same list.
        if (w.shared.length <= 100) expect(viewed(now)).toEqual(viewed(old));
        expect(reads('fleet_bookings').length).toBe(1);
        expect(before).toBeGreaterThanOrEqual(2 * Math.ceil(w.shared.length / 100) - 1);
    });

    it('only the hulls asked: a narrower set reads what the old reader read of it', async () => {
        const w = world(300, 2);
        h.fake.tables.fleet_bookings = withHulls(w.bookings, w.hulls);
        const some = w.shared.filter((id) => id % 2 === 0);
        expect(byId(await readWindowBookings(ORG, some, WEEK))).toEqual(byId(await oldWindowBookings(ORG, some, WEEK)));
        h.fake.calls.length = 0;
        expect(await readWindowBookings(ORG, [], WEEK)).toEqual([]);
        expect(reads('fleet_bookings')).toEqual([]);
    });

    it('past 1,000 in the week it pages by (starts_at, id), ties included, and is whole', async () => {
        const hulls = Array.from({ length: 60 }, (_, i) => hull(i + 1, { claim_level: 'pledged' }));
        // Thirty a hull over twenty starts: ties across hulls at every instant, so a page boundary falls inside one.
        const rows = hulls.flatMap((x, i) => Array.from({ length: 45 }, (_, k) => booking(i * 100 + k + 1, x.id as number, (k % 20) * 4, (k % 20) * 4 + 2, { state: 'requested' })));
        h.fake.tables.fleet_bookings = withHulls(rows.map((_, i) => rows[(i * 1009) % rows.length]), hulls);
        const ids = hulls.map((x) => x.id as number);
        const old = await oldWindowBookings(ORG, ids, WEEK);
        h.fake.calls.length = 0;
        const now = await readWindowBookings(ORG, ids, WEEK);
        expect(now.length).toBe(2700);
        expect(viewed(now)).toEqual(viewed(old));
        expect(reads('fleet_bookings').length).toBe(4);
    });

    it('a booking on a private, archived, Sold or another org\'s hull is never read and never counted toward the cap', async () => {
        const live = [hull(1, { claim_level: 'pledged' }), hull(2, { org_owned: true, claim_level: 'loanable' })];
        const withheld = [
            ...Array.from({ length: 60 }, (_, i) => hull(1000 + i, { claim_level: 'private' })),
            ...Array.from({ length: 60 }, (_, i) => hull(2000 + i, { archived_at: '2026-09-01T00:00:00.000Z' })),
            ...Array.from({ length: 60 }, (_, i) => hull(3000 + i, { status: 'Sold' })),
        ];
        const theirs = withheld.flatMap((x, i) => Array.from({ length: 50 }, (_, k) => booking(100_000 + i * 100 + k, x.id as number, k * 2, k * 2 + 1)));
        const mine = [booking(1, 1, 4, 6), booking(2, 2, 8, 9, { holder_kind: 'loan' })];
        expect(theirs.length).toBeGreaterThan(BOOKING_READ_MAX);
        h.fake.tables.fleet_bookings = withHulls([...theirs, ...mine], [...live, ...withheld]);
        const now = await readWindowBookings(ORG, [1, 2], WEEK);
        expect(now.map((b) => b.id)).toEqual([uuid(1), uuid(2)]);
        // One statement, and no row of theirs came back in it: never the chunks, which a cap they reached would have sent.
        expect(reads('fleet_bookings').length).toBe(1);
        expect(reads('fleet_bookings')[0].returned).toBe(2);
    });

    it('a week over the cap still answers, a hundred hulls at a time, as it did', async () => {
        const hulls = Array.from({ length: 120 }, (_, i) => hull(i + 1, { claim_level: 'pledged' }));
        const rows = hulls.flatMap((x, i) => Array.from({ length: 45 }, (_, k) => booking(i * 100 + k + 1, x.id as number, k * 3, k * 3 + 2)));
        expect(rows.length).toBeGreaterThan(BOOKING_READ_MAX);
        h.fake.tables.fleet_bookings = withHulls(rows, hulls);
        const ids = hulls.map((x) => x.id as number);
        const old = await oldWindowBookings(ORG, ids, WEEK);
        expect(viewed(await readWindowBookings(ORG, ids, WEEK))).toEqual(viewed(old));
        expect(old.length).toBe(rows.length);
    });

    it('a failed read fails: it is never answered from the chunks, nor as no bookings', async () => {
        const w = world(300, 2);
        h.fake.tables.fleet_bookings = withHulls(w.bookings, w.hulls);
        h.fake.failOn('fleet_bookings', 1);
        await expect(readWindowBookings(ORG, w.shared, WEEK)).rejects.toMatchObject({ problem: 'read_failed' });
        expect(reads('fleet_bookings').length).toBe(1);
    });
});

describe("a lent hull's ended loan holds: read once", () => {
    it.each([60, 700])('%i lent hulls: the old reader\'s rows in one statement', async (n) => {
        const hulls = Array.from({ length: n }, (_, i) => hull(i + 1, { claim_level: 'loanable', lent_out: i % 2 === 0 }));
        const rows = hulls.flatMap((x, i) => [
            booking(i * 10 + 1, x.id as number, -200 - (i % 30), -100 + (i % 120), { holder_kind: 'loan', state: i % 3 === 0 ? 'released' : 'held' }),
            booking(i * 10 + 2, x.id as number, -50, -40, { holder_kind: 'operation' }),
            booking(i * 10 + 3, x.id as number, -60, 10, { holder_kind: 'loan', organization_id: OTHER }),
        ]);
        h.fake.tables.fleet_bookings = withHulls(rows, hulls);
        const lent = hulls.filter((x) => x.lent_out).map((x) => x.id as number);
        const old = await oldEndedLoanHolds(ORG, lent, WEEK.startsAt);
        const before = reads('fleet_bookings').length;
        h.fake.calls.length = 0;
        const now = await readEndedLoanHolds(ORG, lent, WEEK.startsAt);
        expect(old.length).toBeGreaterThan(5);
        expect(byId(now)).toEqual(byId(old));
        if (lent.length <= 100) expect(viewed(now)).toEqual(viewed(old));
        expect(reads('fleet_bookings').length).toBe(1);
        expect(before).toBeGreaterThan(1);
    });
});

describe('the calendar itself', () => {
    const officer = { id: 100, organizationId: ORG, permissions: ['fleet:manage', 'operations:manage'], clearanceLevel: 0, limitingMarkers: [] };

    it('draws the same bookings as the old reads did, on one hull page and one bookings statement', async () => {
        const w = world(900, 2);
        // A departed owner's and a Client's shared hull: their bookings are read on no list.
        const departed = w.shared[3];
        const client = w.shared[4];
        for (const r of w.hulls) {
            if (r.id === departed) r.owner = { ...(r.owner as Row), deleted_at: '2026-10-01T00:00:00.000Z' };
            if (r.id === client) r.owner = { ...(r.owner as Row), role_id: CLIENT_ROLE };
            if (r.id === w.shared[0]) r.lent_out = true;
        }
        w.bookings.push(booking(90_001, w.shared[0], -300, -290, { holder_kind: 'loan' }), booking(90_002, departed, 5, 6), booking(90_003, client, 5, 6));
        h.fake.tables.user_ships = w.hulls;
        h.fake.tables.fleet_bookings = withHulls(w.bookings, w.hulls);
        h.fake.tables.operations = Array.from({ length: 40 }, (_, i) => ({ id: uuid(i, '0f0f'), organization_id: ORG, name: `Operation ${i}`, status: 'Scheduled', owner_id: 5, clearance_level: null, is_special: i % 7 === 0 }));
        h.fake.tables.operation_limiting_markers = [];
        const cal = await readCalendar(ORG, officer as never, { startMs: Date.parse(WEEK.startsAt), endMs: Date.parse(WEEK.endsAt) });
        if (cal.hulls.status !== 'ok' || cal.bookings.status !== 'ok') throw new Error('unavailable');
        expect(reads('user_ships').length).toBe(1);
        expect(reads('fleet_bookings').length).toBe(2); // the window's bookings, and the lent hulls' ended holds
        const ids = cal.hulls.rows.map((x) => x.id);
        expect(ids).not.toContain(departed);
        expect(ids).not.toContain(client);
        const old = [...await oldWindowBookings(ORG, ids, WEEK), ...await oldEndedLoanHolds(ORG, [w.shared[0]], WEEK.startsAt)];
        const sent = cal.bookings.rows.map((b) => ({ id: b.id, userShipId: b.userShipId, startsAt: b.startsAt, endsAt: b.endsAt, state: b.state, holderKind: b.holderKind, createdBy: b.createdBy }));
        const want = old.map((b) => ({ id: b.id, userShipId: b.user_ship_id, startsAt: b.starts_at, endsAt: b.ends_at, state: b.state, holderKind: b.holder_kind, createdBy: b.created_by }));
        const sorted = <T extends { id: unknown }>(xs: T[]) => [...xs].sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
        expect(sorted(sent)).toEqual(sorted(want));
        expect(sent.map((b) => b.id)).toContain(uuid(90_001));
        expect(sent.map((b) => b.id)).not.toContain(uuid(90_002));
        expect(sent.map((b) => b.id)).not.toContain(uuid(90_003));
    });

    it('a bookings read that fails is unavailable beside the hulls it did read', async () => {
        const w = world(40, 2);
        h.fake.tables.user_ships = w.hulls;
        h.fake.tables.fleet_bookings = withHulls(w.bookings, w.hulls);
        h.fake.failOn('fleet_bookings', 1);
        const cal = await readCalendar(ORG, officer as never, { startMs: Date.parse(WEEK.startsAt), endMs: Date.parse(WEEK.endsAt) });
        expect(cal.hulls.status).toBe('ok');
        expect(cal.bookings.status).toBe('unavailable');
    });
});
