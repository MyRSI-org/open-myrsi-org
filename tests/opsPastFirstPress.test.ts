import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// Past's first Older press. The first press reads `operations_past` from the newest, asking for every closed operation the
// board holds and a page more (centre/usePastOperations), so it reads again what the board already shows; a later press
// reads one page after the server's cursor. The pass asked whether the first press could read on from a cursor at the
// board's oldest held row instead, costing what a later press costs. It cannot, safely: the board's closed rows (pastRows
// over the `operations` list, getOperations) are NOT always the newest-first prefix of what Past reads for the same viewer,
// and every row Past would send that is newer than such a cursor and that the board does not hold would never be shown. Each
// case below is a world in which the board's rows and Past's differ, with the row a cursor at the board's oldest held row
// skips, and the press as built (from the newest) showing every operation exactly once.
//   - a tie on the close and the created time at the list's cut: the list's closed leg orders by neither the id (Postgres
//     breaks the tie as it likes), Past's by the id, so the list can hold the one Past puts second;
//   - the joint leg under the link cap: the list reads the joint operations of its newest 200 accepted links, Past every
//     accepted link's, so an ally's operation on an older link is Past's alone;
//   - the joint leg cut apart from our own: each leg keeps its newest 100, so the board can hold our own operations older
//     than an ally's operation it does not hold;
//   - a row read by id: a realtime patch or an act's own read puts an operation in the board's list wherever it closed,
//     however far past the list's window (lwwUpsert adds an unknown id), so the oldest held row can lie past a gap;
//   - a row closed after the board's read: Past's newest, which the board holds only once it reads again.
// No cursor can be taken from the board's rows alone for every viewer: how far each leg vouches depends on rows the viewer
// does not read (the cut lands on a withheld operation as readily as a shown one; windowFor tells no one but a manager, and
// never of the joint leg), and the link cap is not said at all. So the first press keeps reading from the newest.
//
// Nor would it have been cheaper where the owner waits. Measured here (tests/helpers/statementWaves.ts over
// tests/helpers/fakePostgrest.ts with the select projected; 300 of our own Concluded operations, 8 on each roster, the board
// holding the newest 100), the answer's JSON as sent:
//   page 25:  first press (125 rows) 18 statements in 7 waves, 1,456,029 B; a press from a cursor (25 rows) 24 in 12, 291,329 B
//   page 100: first press (200 rows) 24 statements in 8 waves, 2,329,554 B; a press from a cursor (100 rows) 30 in 13, 1,164,854 B
// A press from a cursor first reads the cursor's operation and projects it (the one 400 for a place the viewer is not shown,
// before anything after it is read), so it waits five round trips more than the first press; the first press's extra is
// bytes, the board's own rows read again. The first press's ceilings are pinned below.
// =============================================================================

type Row = Record<string, unknown>;
type Fake = { tables: Record<string, Row[]>; supabase: { from(t: string): unknown }; logic: boolean; project: boolean };
const h = vi.hoisted(() => ({ fake: null as null | Fake }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { heldFrom } = await import('./helpers/statementWaves');
    return {
        supabase: { from: heldFrom((t: string) => (h.fake as Fake).supabase.from(t)), rpc: async () => ({ data: null, error: null }) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, generation: () => 0, setIfCurrent: () => false, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
const { inWaves } = await import('./helpers/statementWaves');
const { getOperations, OPS_CLOSED_LIST_CAP } = await import('../lib/db/ops');
const { encodePastCursor, readPastOperations, OPS_PAST_PAGE } = await import('../lib/db/opsPast');
const { pastOrder, pastRows } = await import('../components/views/operations/centre/centreModel');
const { PAST_READ_MOST } = await import('../components/views/operations/centre/usePastOperations');
import type { HydratedOperation, User } from '../types';

const ORG = 'a0000000-0000-4000-8000-00000000000a';
const HOST = 'b0000000-0000-4000-8000-00000000000b';
const PAIR = 'e0000000-0000-4000-8000-00000000000e';
const ME = 501;
const opId = (n: number): string => `f0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.now();
const ago = (days: number, mins = 0): string => new Date(NOW - days * DAY - mins * 60_000).toISOString();
const ahead = (days: number): string => new Date(NOW + days * DAY).toISOString();

/** A roster of `n` as the list select embeds it (the bytes of a real row, not an empty one). */
const roster = (op: string, n: number): Row[] => Array.from({ length: n }, (_, i) => ({
    operation_id: op, user_id: 1000 + i, role_requested: 'Pilot', ship_utilized: 'Gladius', attendance_status: 'present', is_ready: true,
    joined_at: ago(400), ship_id: 12, rsvp_status: 'yes', rsvp_at: ago(401), user_ship_id: null, live_status: 'ok', payout_share_percent: null,
    payout_paid_at: null, payout_paid_by: null,
    user: { id: 1000 + i, name: `Member Name ${i}`, avatar_url: 'https://cdn.discordapp.com/avatars/123456789012345678/abcdefabcdefabcdefabcdefabcdef12.png', role_id: 2, organization_id: ORG, rank: { name: 'Lieutenant', icon_url: 'https://example.org/ranks/lt.png' } },
    ship: { id: 12, name: 'Gladius', image_url: 'https://example.org/ships/gladius.png' },
}));
const opRow = (id: string, org: string, extra: Row = {}): Row => ({
    id, organization_id: org, name: `Op ${id.slice(-4)}`, type: 'Combat', description: 'Clear the outpost and hold it for four hours.', status: 'Concluded', is_special: false,
    tracks_uec: false, total_uec: 0, total_costs: 0, clearance_level: 0, is_training: false, owner_id: 777, is_joint: false,
    created_at: ago(400), updated_at: ago(400), scheduled_start: ago(400), active_start_time: ago(400), active_end_time: ago(399),
    debrief_locks_at: ago(385), comms_plan: [], closed_spans: [], additional_location_texts: [], payout_mode: 'equal', owner: { id: 777, name: 'Owner', avatar_url: null },
    participants: [], limiting_markers: [], unit: null, location: null, allied_orgs: [], series: null, ...extra,
});
/** A joint operation HOST runs, ours on an accepted link invited `invitedDaysAgo` ago, its debrief open five days more. */
const jointRow = (id: string, invitedDaysAgo: number, extra: Row = {}): Row => {
    const l = { id: Number(id.slice(-6)), operation_id: id, organization_id: ORG, accepted: true, invited_at: ago(invitedDaysAgo), accepted_at: ago(invitedDaysAgo) };
    return opRow(id, HOST, { is_joint: true, owner_id: 888, owner: { id: 888, name: 'Theirs', avatar_url: null }, allied_orgs: [l], ally: [{ organization_id: ORG, accepted: true }], debrief_locks_at: ahead(5), ...extra });
};

const tables = (): Record<string, Row[]> => (h.fake as Fake).tables;
function world(project = false): void {
    h.fake = makeFakePostgrest() as unknown as Fake;
    (h.fake as Fake).logic = true;
    (h.fake as Fake).project = project;
    const t = tables();
    for (const k of ['operations', 'operation_allied_orgs', 'alliance_terms', 'operation_ship_slots', 'operation_slot_assignments', 'operation_intents', 'operation_grants', 'org_directory_profiles', 'member_profiles', 'intel_subjects', 'intel_source_tiers', 'operation_participants']) t[k] = [];
    t.org_alliances = [{ id: PAIR, org_a_id: ORG, org_b_id: HOST, type: 'Alliance', status: 'Active' }];
    t.organizations = [ORG, HOST].map((id, i) => ({ id, name: `Org ${i}`, slug: `org-${i}`, features: {} }));
    t.users = [
        { id: ME, organization_id: ORG, role_id: 2, rsi_handle: 'Me', name: 'Me' },
        { id: 777, organization_id: ORG, role_id: 2, rsi_handle: 'Owner', name: 'Owner' },
        { id: 888, organization_id: HOST, role_id: 12, rsi_handle: 'Theirs', name: 'Theirs' },
    ];
    t.roles = ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: i + 1, organization_id: ORG, name, is_system: true }));
}
const add = (...rows: Row[]): void => {
    for (const r of rows) {
        tables().operations.push(r);
        for (const l of (r.allied_orgs as Row[]) ?? []) tables().operation_allied_orgs.push(l);
    }
};
/** `n` of our own closed operations, the i-th closing i days (and `from` days) ago, newest first. */
const ownClosed = (n: number, from = 0, people = 0): string[] => Array.from({ length: n }, (_, k) => {
    const i = k + 1;
    const id = opId(i);
    add(opRow(id, ORG, { active_end_time: ago(from + i), created_at: ago(from + i, 60), participants: roster(id, people) }));
    return id;
});

const MEMBER = { id: ME, organizationId: ORG, roleId: 2, permissions: ['operations:view'], clearanceLevel: { level: 2 }, limitingMarkers: [] } as unknown as User;

/** The board's list as the client lands it, and Past's held rows as the centre takes them (pastRows, the board alone). */
async function boardHeld(extra: readonly HydratedOperation[] = []): Promise<HydratedOperation[]> {
    const list = (await getOperations(MEMBER)) as HydratedOperation[];
    // A row read by id lands in front of the list (DataContext lwwUpsert: an unknown id is added).
    return pastRows([...extra, ...list], []);
}

/** Every operation Past reads for this viewer, in its order: the server's own pages from the newest. */
async function pastAll(): Promise<string[]> {
    const out: string[] = [];
    let after: string | null = null;
    for (let i = 0; i < 100; i++) {
        const p = await readPastOperations(MEMBER, { limit: OPS_PAST_PAGE.most, after });
        if ('refused' in p) throw new Error('refused');
        out.push(...p.rows.map((r) => r.id));
        if (p.next === null) return out;
        after = p.next;
    }
    throw new Error('no end');
}

/** Pages after `after` to the end, as Older reads them. */
async function readOn(after: string | null, firstLimit: number, size: number): Promise<string[]> {
    const out: string[] = [];
    let limit = firstLimit;
    for (let i = 0; i < 100; i++) {
        const p = await readPastOperations(MEMBER, { limit, after });
        if ('refused' in p) throw new Error('refused');
        out.push(...p.rows.map((r) => r.id));
        if (p.next === null) return out;
        after = p.next;
        limit = size;
    }
    throw new Error('no end');
}

/** The press as built: from the newest, asking for what is held and a page more, then on from each cursor. */
const pressFromNewest = (held: readonly HydratedOperation[], size: number): Promise<string[]> => readOn(null, Math.min(PAST_READ_MOST, held.length + size), size);
/** The press the pass asked about: on from a cursor at the board's oldest held row (Past's order, the client's pastOrder). */
const pressFromBoard = (held: readonly HydratedOperation[], size: number): Promise<string[]> => {
    const oldest = [...held].sort(pastOrder).at(-1) as HydratedOperation;
    return readOn(encodePastCursor(ORG, oldest.id), size, size);
};

/** What Past shows once it has read to the end: the board's rows and every row read, each once (pastRows merges by id). */
function shown(held: readonly HydratedOperation[], read: readonly string[]): string[] {
    return [...new Set([...held.map((o) => o.id), ...read])];
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
});
afterEach(() => { vi.useRealTimers(); });

describe("the board's closed rows are not always Past's newest prefix, so the first press reads from the newest", () => {
    /** Each world: Past's every row, the board's held rows, and the row(s) a cursor at the board's oldest held row never shows. */
    async function verdict(held: HydratedOperation[], skipped: readonly string[]): Promise<void> {
        const all = await pastAll();
        // The press as built: every operation Past reads is shown, and each row read once.
        const asBuilt = await pressFromNewest(held, 25);
        expect(new Set(asBuilt).size, 'a row read twice').toBe(asBuilt.length);
        expect(new Set(shown(held, asBuilt))).toEqual(new Set([...all, ...held.map((o) => o.id)]));
        // The cursor at the board's oldest held row: those rows are never shown.
        const fromBoard = await pressFromBoard(held, 25);
        const seen = new Set(shown(held, fromBoard));
        const missing = all.filter((id) => !seen.has(id));
        expect(missing).toEqual(skipped);
    }

    it('in the plain world (our own alone, no tie at the cut) the board IS the prefix: the cursor would skip nothing', async () => {
        world();
        ownClosed(150);
        const held = await boardHeld();
        expect(held).toHaveLength(OPS_CLOSED_LIST_CAP);
        expect(held.map((o) => o.id)).toEqual((await pastAll()).slice(0, OPS_CLOSED_LIST_CAP));
        await verdict(held, []);
    });

    it('a tie on the close and the created time at the list\'s cut: the list holds the one Past puts second', async () => {
        world();
        ownClosed(99);
        // The 100th and the 101st close together, created together; the store answers the lower id first, and the list's
        // closed leg orders by neither id (Postgres breaks the tie as it likes). Past puts the higher id first.
        const tie = { active_end_time: ago(100), created_at: ago(100, 60) };
        add(opRow(opId(500), ORG, tie), opRow(opId(501), ORG, tie));
        const held = await boardHeld();
        expect(held.map((o) => o.id)).toContain(opId(500));
        expect(held.map((o) => o.id)).not.toContain(opId(501));
        const all = await pastAll();
        expect(all.indexOf(opId(501))).toBe(all.indexOf(opId(500)) - 1);
        await verdict(held, [opId(501)]);
    });

    it("the joint leg under the link cap: an ally's operation on an older link is Past's alone", async () => {
        world();
        ownClosed(30, 2);
        // 200 newer links to the ally's operations whose debriefs locked (withheld from us), then one older link to an
        // operation that closed yesterday with its debrief open: the list reads the newest 200 links only.
        for (let i = 0; i < 200; i++) add(jointRow(opId(10_000 + i), 1, { active_end_time: ago(200 + i), created_at: ago(210 + i), debrief_locks_at: ago(1) }));
        const kept = opId(20_000);
        add(jointRow(kept, 90, { active_end_time: ago(1), created_at: ago(3) }));
        const held = await boardHeld();
        expect(held.map((o) => o.id)).not.toContain(kept);
        expect((await pastAll())[0]).toBe(kept);
        await verdict(held, [kept]);
    });

    it('the joint leg cut apart from our own: the board holds our own older than an ally\'s operation it does not hold', async () => {
        world();
        // 101 of the ally's operations closed in the last days, each debrief open: the joint leg keeps the newest 100.
        for (let i = 0; i < 101; i++) add(jointRow(opId(30_000 + i), 20, { active_end_time: ago(0, 30 * (i + 1)), created_at: ago(4) }));
        ownClosed(10, 10);
        const held = await boardHeld();
        const cut = opId(30_100);
        expect(held.map((o) => o.id)).not.toContain(cut);
        expect(held.some((o) => o.organizationId === ORG)).toBe(true);
        await verdict(held, [cut]);
    }, timeBudget(20_000));

    it('a row read by id: the board holds an operation far past its window, and the cursor there skips the gap', async () => {
        world();
        const ids = ownClosed(150);
        // An act on the 150th (a debrief line, from Past) reads it by id; it lands in the board's list.
        const byId = (await readPastOperations(MEMBER, { limit: 1, after: encodePastCursor(ORG, ids[148]) }));
        if ('refused' in byId) throw new Error('refused');
        const held = await boardHeld(byId.rows);
        expect(held.map((o) => o.id)).toContain(ids[149]);
        await verdict(held, ids.slice(OPS_CLOSED_LIST_CAP, 149));
    });

    it("a row closed after the board's read: Past's newest, which the board holds only once it reads again", async () => {
        world();
        ownClosed(40, 1);
        const late = opId(900);
        add(opRow(late, ORG, { status: 'Active', active_end_time: null, created_at: ago(0, 120) }));
        const held = await boardHeld();
        const row = tables().operations.find((r) => r.id === late) as Row;
        row.status = 'Concluded';
        row.active_end_time = ago(0, 5);
        expect((await pastAll())[0]).toBe(late);
        await verdict(held, [late]);
    });
});

describe("the first press's cost, as built", () => {
    async function measure(run: () => Promise<unknown>) {
        await run();
        const { waves, answer } = await inWaves(run);
        const json = JSON.stringify(answer);
        return { waves, statements: waves.flat().length, json: json.length, gzip: gzipSync(json).length, rows: (answer as { rows: unknown[] }).rows.length };
    }

    it('300 of our own closed, the board holding 100: the first press reads what is held and a page, a later press a page', async () => {
        world(true);
        ownClosed(300, 0, 8);
        const held = await boardHeld();
        expect(held).toHaveLength(OPS_CLOSED_LIST_CAP);
        const out: Record<string, unknown> = {};
        for (const size of [25, 100]) {
            const first = await measure(() => readPastOperations(MEMBER, { limit: Math.min(PAST_READ_MOST, held.length + size), after: null }) as Promise<unknown>);
            const oldest = [...held].sort(pastOrder).at(-1) as HydratedOperation;
            const later = await measure(() => readPastOperations(MEMBER, { limit: size, after: encodePastCursor(ORG, oldest.id) }) as Promise<unknown>);
            out[`page ${size}`] = {
                first: { rows: first.rows, statements: first.statements, waves: first.waves.length, json: first.json, gzip: first.gzip },
                later: { rows: later.rows, statements: later.statements, waves: later.waves.length, json: later.json, gzip: later.gzip },
            };
            expect(first.rows).toBe(Math.min(PAST_READ_MOST, held.length + size));
            expect(later.rows).toBe(size);
            // The first press's ceilings as measured (the header).
            expect(first.statements).toBeLessThanOrEqual(size === 25 ? 18 : 24);
            expect(first.waves.length).toBeLessThanOrEqual(size === 25 ? 7 : 8);
            // Its extra is bytes (the board's own rows read again), not round trips: a press from a cursor waits longer. If
            // that ever turns, the trade the header weighs has changed: weigh it again (the prefix cases above still hold).
            expect(first.json).toBeGreaterThan(later.json * ((held.length + size) / size) * 0.8);
            expect(later.waves.length, JSON.stringify(out)).toBeGreaterThan(first.waves.length);
        }
    }, timeBudget(30_000));
});
