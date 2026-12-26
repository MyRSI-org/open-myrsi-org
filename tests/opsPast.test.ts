import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The centre's Past: `operations_past`, the REAL reader (lib/db/opsPast.ts) over a PostgREST evaluator (logic trees,
// `!inner` embeds, the 1,000-row ceiling).
//   - every Concluded operation the viewer reads, newest close first, paged on a cursor the server makes, whole and once;
//   - each row the list's own row for that operation (getOperations, the same projection);
//   - NO ORACLE: with and without each kind of operation the viewer may not read (classified, a marker, a PIN stub, an
//     ally's closed operation past its debrief, an ally no longer allied, a pending invite, another org's), every answer is
//     byte for byte the same: the rows, the cursor and whether more follow;
//   - the cursor: only one it made, of this org, naming an operation the viewer is shown now; its time is never in it;
//   - org scope fails closed; every read stays under the ceiling; a failed read throws; past the scan's bound it says so,
//     and that bound is the one the contract states (a density, not a run; the answer then counts what is withheld);
//   - a window is projected a part at a time, and the rows sent are filled as one batch of the page and its peek alone;
//   - no statement carries more than IN_LIST_CHUNK ids.
// =============================================================================

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
    fake: null as null | { tables: Record<string, Row[]>; supabase: { from(t: string): unknown }; failOn(t: string, n: number): void; logic: boolean; calls: Array<{ table: string; filters: Array<[string, ...unknown[]]>; limit: number | null; returned: number }> },
    /** Told of every statement begun, before it is sent. */
    onFrom: null as null | ((table: string) => void),
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => { h.onFrom?.(t); return (h.fake as NonNullable<typeof h.fake>).supabase.from(t); }, rpc: async () => ({ data: null, error: null }) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, generation: () => 0, setIfCurrent: () => false, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

import { makeFakePostgrest } from './helpers/fakePostgrest';
import { getOperations } from '../lib/db/ops';
import { OPS_PAST_PAGE, OPS_PAST_WINDOW, decodePastCursor, encodePastCursor, pastPageSizeOf, readPastOperations, type PastOperationsPage } from '../lib/db/opsPast';
import { IN_LIST_CHUNK } from '../lib/db/exactReads';
import type { HydratedOperation, User } from '../types';

const ORG = 'a0000000-0000-4000-8000-00000000000a';
const HOST = 'b0000000-0000-4000-8000-00000000000b';
const DEAD = 'c0000000-0000-4000-8000-00000000000c';
const STRANGER = 'd0000000-0000-4000-8000-00000000000d';
const PAIR = 'e0000000-0000-4000-8000-00000000000e';
const ME = 501;
const opId = (n: number): string => `f0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const ago = (days: number, mins = 0): string => new Date(NOW - days * DAY - mins * 60_000).toISOString();

const opRow = (id: string, org: string, extra: Row = {}): Row => ({
    id, organization_id: org, name: `Op ${id.slice(-4)}`, type: 'Combat', description: 'Hold.', status: 'Concluded', is_special: false,
    tracks_uec: false, total_uec: 0, total_costs: 0, clearance_level: 0, is_training: false, owner_id: 777, is_joint: false,
    created_at: ago(400), updated_at: ago(400), scheduled_start: ago(400), active_start_time: ago(400), active_end_time: ago(399),
    debrief_locks_at: ago(385), comms_plan: [], closed_spans: [], additional_location_texts: [], payout_mode: 'equal', owner: { id: 777, name: 'Owner', avatar_url: null },
    participants: [], limiting_markers: [], unit: null, location: null, allied_orgs: [], series: null, ...extra,
});
const link = (n: number, op: string, accepted: boolean): Row => ({ id: n, operation_id: op, organization_id: ORG, accepted, invited_at: ago(30), accepted_at: accepted ? ago(29) : null });
/** A joint operation another org hosts: its link to us, under the list's alias and the past read's. */
const jointRow = (id: string, host: string, accepted: boolean, extra: Row = {}): Row => {
    const l = link(Number(id.slice(-4)), id, accepted);
    return opRow(id, host, { is_joint: true, owner_id: 888, owner: { id: 888, name: 'Theirs', avatar_url: null }, allied_orgs: [l], ally: [{ organization_id: ORG, accepted }], ...extra });
};

/** The base world: the people, the orgs, an Active Alliance with HOST (none with DEAD). */
function world(): void {
    const t = (h.fake as NonNullable<typeof h.fake>).tables;
    t.operations = [];
    t.operation_allied_orgs = [];
    t.org_alliances = [{ id: PAIR, org_a_id: ORG, org_b_id: HOST, type: 'Alliance', status: 'Active' }];
    t.alliance_terms = [];
    t.operation_ship_slots = [];
    t.operation_slot_assignments = [];
    t.operation_intents = [];
    t.operation_grants = [];
    t.organizations = [ORG, HOST, DEAD, STRANGER].map((id, i) => ({ id, name: `Org ${i}`, slug: `org-${i}`, features: {} }));
    t.org_directory_profiles = [];
    t.users = [
        { id: ME, organization_id: ORG, role_id: 2, rsi_handle: 'Me', name: 'Me' },
        { id: 777, organization_id: ORG, role_id: 2, rsi_handle: 'Owner', name: 'Owner' },
        { id: 888, organization_id: HOST, role_id: 12, rsi_handle: 'Theirs', name: 'Theirs' },
    ];
    t.member_profiles = [];
    t.roles = ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: i + 1, organization_id: ORG, name, is_system: true }));
    t.intel_subjects = [];
    t.intel_source_tiers = [];
}
const add = (...rows: Row[]): void => {
    const t = (h.fake as NonNullable<typeof h.fake>).tables;
    for (const r of rows) {
        t.operations.push(r);
        for (const l of (r.allied_orgs as Row[]) ?? []) t.operation_allied_orgs.push(l);
    }
};

/** Readable operations of ours: closes `days` ago, newest first by index. Two share an end and a created time (the id decides); one never ended. */
function readable(count: number): string[] {
    const ids: string[] = [];
    for (let i = 1; i <= count; i++) {
        const id = opId(i);
        ids.push(id);
        add(opRow(id, ORG, { active_end_time: ago(i * 2), created_at: ago(i * 2 + 1), debrief_locks_at: ago(i * 2 - 14) }));
    }
    // A tie on both keys, and one with no end at all (an operation closed before the end was kept): last of all.
    add(opRow(opId(90001), ORG, { active_end_time: ago(5), created_at: ago(6) }), opRow(opId(90002), ORG, { active_end_time: ago(5), created_at: ago(6) }));
    add(opRow(opId(90003), ORG, { active_end_time: null, created_at: ago(900) }));
    // An ally's closed operation whose debrief is still open: the list keeps it, so Past does.
    add(jointRow(opId(90004), HOST, true, { active_end_time: ago(3, 30), created_at: ago(10), debrief_locks_at: new Date(NOW + 5 * DAY).toISOString() }));
    // Not Past at all: still running, a draft.
    add(opRow(opId(90005), ORG, { status: 'Active', active_end_time: null }), opRow(opId(90006), ORG, { status: 'Planning', active_end_time: null }));
    return ids;
}

/** One of each kind the viewer may not read, each closing between readable ones (so a page boundary can fall on it). */
const WITHHELD: Record<string, (i: number) => Row> = {
    classified: (i) => opRow(opId(80000 + i), ORG, { clearance_level: 5, active_end_time: ago(i * 2 + 1), created_at: ago(i * 2 + 2) }),
    marked: (i) => opRow(opId(81000 + i), ORG, { limiting_markers: [{ marker: { id: 7, code: 'BLK', name: 'BLACK' } }], active_end_time: ago(i * 2 + 1, 5), created_at: ago(i * 2 + 2) }),
    pinStub: (i) => opRow(opId(82000 + i), ORG, { is_special: true, join_code: 'X1', active_end_time: ago(i * 2 + 1, 10), created_at: ago(i * 2 + 2) }),
    allyLocked: (i) => jointRow(opId(83000 + i), HOST, true, { active_end_time: ago(i * 2 + 1, 15), created_at: ago(i * 2 + 2), debrief_locks_at: ago(1) }),
    allyNoLongerAllied: (i) => jointRow(opId(84000 + i), DEAD, true, { active_end_time: ago(i * 2 + 1, 20), created_at: ago(i * 2 + 2), debrief_locks_at: new Date(NOW + 5 * DAY).toISOString() }),
    pendingInvite: (i) => jointRow(opId(85000 + i), HOST, false, { active_end_time: ago(i * 2 + 1, 25), created_at: ago(i * 2 + 2), debrief_locks_at: new Date(NOW + 5 * DAY).toISOString() }),
    anotherOrgs: (i) => opRow(opId(86000 + i), STRANGER, { active_end_time: ago(i * 2 + 1, 30), created_at: ago(i * 2 + 2) }),
    unstampedLocked: (i) => jointRow(opId(87000 + i), HOST, true, { active_end_time: ago(20 + i), created_at: ago(30 + i), debrief_locks_at: null }),
};

const MEMBER = { id: ME, organizationId: ORG, roleId: 2, permissions: ['operations:view'], clearanceLevel: { level: 2 }, limitingMarkers: [] } as unknown as User;

/** Every page from the newest, `limit` at a time, as the answers came (JSON, so "the same" is byte for byte). */
async function allPages(limit: number, viewer: User = MEMBER): Promise<string[]> {
    const out: string[] = [];
    let after: string | null = null;
    for (let i = 0; i < 200; i++) {
        const page = await readPastOperations(viewer, { limit, after });
        if ('refused' in page) throw new Error('refused');
        out.push(JSON.stringify(page));
        if (page.next === null) return out;
        after = page.next;
    }
    throw new Error('no end');
}
const idsOf = (pages: readonly string[]): string[] => pages.flatMap((p) => (JSON.parse(p) as PastOperationsPage).rows.map((r) => r.id));
const page = async (limit: number, after: string | null, viewer: User = MEMBER): Promise<PastOperationsPage> => {
    const p = await readPastOperations(viewer, { limit, after });
    if ('refused' in p) throw new Error('refused');
    return p;
};

/** The operations each statement that reads operations by id named, in the order they were sent (one per batch here). */
const idReads = (): string[][] => (h.fake as NonNullable<typeof h.fake>).calls
    .filter((c) => c.table === 'operations')
    .flatMap((c) => c.filters.filter(([op, col]) => op === 'in' && col === 'id').map(([, , ids]) => (ids as string[]).slice()));

beforeEach(() => {
    // The clock stands still, so two reads of the same world can be compared byte for byte (a mapper stamps "now").
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    h.onFrom = null;
    h.fake = makeFakePostgrest() as unknown as typeof h.fake;
    (h.fake as NonNullable<typeof h.fake>).logic = true;
    world();
});

afterEach(() => {
    vi.useRealTimers();
});

describe('every Concluded operation the viewer reads, newest close first, a page at a time', () => {
    it('pages whole and once, in the closed leg\'s order (an end tie by created then id; no end last)', async () => {
        const ids = readable(9);
        const expected = [ids[0], opId(90004), ids[1], opId(90002), opId(90001), ...ids.slice(2), opId(90003)];
        for (const limit of [1, 2, 3, 4, 7, 25]) {
            const pages = await allPages(limit);
            expect(idsOf(pages), `limit ${limit}`).toEqual(expected);
            const last = JSON.parse(pages[pages.length - 1]) as PastOperationsPage;
            expect(last.next).toBeNull();
            expect(last.unsure).toBe(false);
            // A cursor only where a further readable operation exists: never an empty last page.
            expect(last.rows.length).toBeGreaterThan(0);
        }
    });

    it("each row is the list's own row for that operation (getOperations, the same projection)", async () => {
        readable(6);
        const listed = new Map((await getOperations(MEMBER)).map((o) => [o.id, o]));
        const past = await page(OPS_PAST_PAGE.most, null);
        expect(past.rows.length).toBe(10);
        for (const row of past.rows) expect(row, row.id).toEqual(listed.get(row.id));
        // The ally's still-open operation is the ally's mirror, as the list sends it.
        expect(past.rows.some((r) => r.id === opId(90004) && r.organizationId === HOST)).toBe(true);
    });

    it('nothing but Concluded, nothing of another org\'s that is not an accepted joint operation, no stub', async () => {
        readable(3);
        add(...Object.values(WITHHELD).map((make) => make(1)));
        const all = idsOf(await allPages(25));
        expect(all).not.toContain(opId(90005));
        expect(all).not.toContain(opId(90006));
        for (const make of Object.values(WITHHELD)) expect(all).not.toContain(make(1).id);
        expect((await page(25, null)).rows.every((r: HydratedOperation) => r.status === 'Concluded' && (r as { withheld?: unknown }).withheld === undefined)).toBe(true);
    });
});

describe('no oracle: the answers are the same with and without what the viewer may not read', () => {
    const answersWith = async (kinds: readonly string[], limits: readonly number[]): Promise<string[][]> => {
        h.fake = makeFakePostgrest() as unknown as typeof h.fake;
        (h.fake as NonNullable<typeof h.fake>).logic = true;
        world();
        readable(8);
        for (const k of kinds) for (let i = 0; i <= 9; i++) add(WITHHELD[k](i));
        const out: string[][] = [];
        for (const limit of limits) out.push(await allPages(limit));
        return out;
    };
    const LIMITS = [1, 2, 3, 5, 25];

    it.each(Object.keys(WITHHELD))('%s: every page, its cursor and its end, byte for byte', async (kind) => {
        const without = await answersWith([], LIMITS);
        const withIt = await answersWith([kind], LIMITS);
        expect(withIt).toEqual(without);
    }, timeBudget(30_000));

    it('every kind at once', async () => {
        expect(await answersWith(Object.keys(WITHHELD), LIMITS)).toEqual(await answersWith([], LIMITS));
    }, timeBudget(30_000));

    it('the cursor names the operation and the org, never a time', async () => {
        readable(4);
        const first = await page(1, null);
        expect(first.next).not.toBeNull();
        const decoded = JSON.parse(Buffer.from(first.next as string, 'base64url').toString('utf8'));
        expect(decoded).toEqual(['op-past', ORG, first.rows[0].id]);
    });

    it('past four windows of operations the viewer may not read it says it could not tell, with no cursor', async () => {
        readable(3);
        for (let i = 0; i < OPS_PAST_WINDOW * 4; i++) add(opRow(opId(100000 + i), ORG, { clearance_level: 5, active_end_time: ago(0, i + 1), created_at: ago(1) }));
        const p = await page(25, null);
        expect(p).toEqual({ rows: [], next: null, unsure: true });
        // One window fewer and the scan reaches them: the same rows a world without them reads.
        const t = (h.fake as NonNullable<typeof h.fake>).tables;
        t.operations = t.operations.filter((r) => {
            const n = Number(String(r.id).slice(-6));
            return !(n >= 100000 + OPS_PAST_WINDOW * 3 && n < 100000 + OPS_PAST_WINDOW * 4);
        });
        const reached = await page(25, null);
        expect(reached.unsure).toBe(false);
        expect(reached.rows.length).toBe(7);
    }, timeBudget(60_000));

    // The bound is how dense the withheld operations are in the four windows, never how long a run of them is, and an
    // answer at the bound counts them (the windows less the rows sent).
    describe('the scan\'s bound, as the contract states it', () => {
        const READABLE = 200;
        /** 200 readable operations, each followed by four the viewer may not read when `withheld` (runs of four, four in five). */
        const spread = (withheld: boolean): void => {
            h.fake = makeFakePostgrest() as unknown as typeof h.fake;
            (h.fake as NonNullable<typeof h.fake>).logic = true;
            world();
            for (let p = 1; p <= READABLE * 5; p++) {
                const readableOne = p % 5 === 1;
                if (!readableOne && !withheld) continue;
                add(opRow(opId(200000 + p), ORG, { clearance_level: readableOne ? 0 : 5, active_end_time: ago(1, p), created_at: ago(2) }));
            }
        };

        it('four in five withheld, in runs of four, is "could not tell" at a page of 199: the rows found, no cursor, the withheld counted', async () => {
            spread(false);
            const without = await page(199, null);
            expect(without.rows).toHaveLength(199);
            expect(without.next).not.toBeNull();
            spread(true);
            const at = await page(199, null);
            expect(at.unsure).toBe(true);
            expect(at.next).toBeNull();
            // Every readable operation in the four windows (800 operations, one in five readable) is sent ...
            expect(at.rows.map((r) => r.id)).toEqual(Array.from({ length: 160 }, (_, i) => opId(200000 + i * 5 + 1)));
            // ... so the answer says how many of those 800 this viewer does not read.
            expect(4 * OPS_PAST_WINDOW - at.rows.length).toBe(640);
        }, timeBudget(60_000));

        it('short of the bound (a page of 25 there) every page is byte for byte the same with and without them', async () => {
            spread(false);
            const without = await allPages(25);
            spread(true);
            expect(await allPages(25)).toEqual(without);
        }, timeBudget(60_000));
    });
});

describe('the cursor', () => {
    it('is refused malformed, another tag, another org\'s, or naming an operation the viewer is not shown in Past now', async () => {
        readable(3);
        add(WITHHELD.classified(1), WITHHELD.pinStub(1), WITHHELD.allyLocked(1), WITHHELD.anotherOrgs(1));
        const enc = (v: unknown) => Buffer.from(JSON.stringify(v), 'utf8').toString('base64url');
        for (const raw of ['', 'not a cursor', '%%%', enc(['op-past', ORG]), enc(['other', ORG, opId(1)]), enc(['op-past', ORG, 'x']), enc(['op-past', STRANGER, opId(1)])]) {
            expect(decodePastCursor(raw, ORG), raw).toBeNull();
            expect(await readPastOperations(MEMBER, { limit: 5, after: raw === '' ? 'x' : raw }), raw).toEqual({ refused: true });
        }
        for (const id of [WITHHELD.classified(1).id, WITHHELD.pinStub(1).id, WITHHELD.allyLocked(1).id, WITHHELD.anotherOrgs(1).id, opId(90005), opId(99999)]) {
            expect(await readPastOperations(MEMBER, { limit: 5, after: encodePastCursor(ORG, id as string) }), String(id)).toEqual({ refused: true });
        }
    });

    it('naming an operation the viewer was shown, it reads on from there', async () => {
        const ids = readable(5);
        const p = await page(2, encodePastCursor(ORG, ids[3]));
        expect(p.rows.map((r) => r.id)).toEqual([ids[4], opId(90003)]);
        expect(p.next).toBeNull();
    });
});

describe('a part of a window at a time, and the rows sent filled as one batch of their own', () => {
    /** Our own operations alone, so each batch is one statement (another org's are read in a statement of their own). */
    const ownOnly = (): void => {
        const t = (h.fake as NonNullable<typeof h.fake>).tables;
        t.operations = t.operations.filter((r) => r.organization_id === ORG);
    };

    it('a page with nothing withheld projects the page and its peek once, and from a cursor the cursor\'s operation besides', async () => {
        const ids = readable(60);
        ownOnly();
        const first = await page(25, null);
        expect(idReads()).toHaveLength(1);
        expect(idReads()[0]).toHaveLength(26);
        (h.fake as NonNullable<typeof h.fake>).calls.length = 0;
        const second = await page(25, first.next);
        expect(second.rows).toHaveLength(25);
        expect(idReads().map((r) => r.length)).toEqual([1, 26]);
        expect(idReads()[0]).toEqual([ids[22]]);
    });

    it('with withheld operations between, the rows sent are read again as exactly the page and its peek, and none withheld', async () => {
        readable(8);
        for (let i = 0; i <= 9; i++) add(WITHHELD.classified(i), WITHHELD.marked(i));
        ownOnly();
        const p = await page(3, null);
        const reads = idReads();
        // The scan took more than one part (withheld ones in them), then the fill: the page and the next one read.
        expect(reads.length).toBeGreaterThan(1);
        const peek = (await page(1, p.next)).rows[0].id;
        expect(new Set(reads[reads.length - 1])).toEqual(new Set([...p.rows.map((r) => r.id), peek]));
    });

    it('an operation the scan showed and the fill does not (changed meanwhile) fails the read, never a short page', async () => {
        const seed = () => {
            h.fake = makeFakePostgrest() as unknown as typeof h.fake;
            (h.fake as NonNullable<typeof h.fake>).logic = true;
            world();
            readable(8);
            for (let i = 0; i <= 9; i++) add(WITHHELD.classified(i));
            ownOnly();
        };
        seed();
        let reads = 0;
        h.onFrom = (t) => { if (t === 'operations') reads += 1; };
        await page(3, null);
        // The fill is the last statement on operations: reclassify the first row just before it is sent.
        const fillAt = reads;
        seed();
        reads = 0;
        h.onFrom = (t) => {
            if (t !== 'operations' || ++reads !== fillAt) return;
            const row = (h.fake as NonNullable<typeof h.fake>).tables.operations.find((r) => r.id === opId(1)) as Row;
            row.clearance_level = 5;
        };
        await expect(readPastOperations(MEMBER, { limit: 3, after: null })).rejects.toThrow('changed while they were read');
    });

    it('no statement names more than IN_LIST_CHUNK operations by id, at the largest page', async () => {
        readable(260);
        const p = await page(OPS_PAST_PAGE.most, null);
        expect(p.rows).toHaveLength(OPS_PAST_PAGE.most);
        const reads = idReads();
        expect(reads.length).toBeGreaterThan(2);
        for (const ids of reads) expect(ids.length).toBeLessThanOrEqual(IN_LIST_CHUNK);
        expect(new Set(reads.flat()).size).toBe(OPS_PAST_PAGE.most + 1);
    }, timeBudget(30_000));
});

describe('scope, the ceiling and failure', () => {
    it('an org-less viewer is refused before anything is read', async () => {
        readable(2);
        await expect(readPastOperations({ ...MEMBER, organizationId: undefined } as unknown as User, { limit: 5, after: null })).rejects.toThrow('organizationId is required');
        expect((h.fake as NonNullable<typeof h.fake>).calls).toEqual([]);
    });

    it("every read of an operation names this org: its own leg by the org, the joint legs by the org's accepted link, the rows by those ids", async () => {
        readable(4);
        add(...Object.values(WITHHELD).map((make, i) => make(i + 1)));
        await allPages(2);
        const reads = (h.fake as NonNullable<typeof h.fake>).calls.filter((c) => c.table === 'operations');
        expect(reads.length).toBeGreaterThan(0);
        for (const c of reads) {
            const names = c.filters.some(([op, col, v]) => (op === 'eq' || op === 'neq') && (col === 'organization_id' || col === 'ally.organization_id') && v === ORG);
            expect(names, JSON.stringify(c.filters)).toBe(true);
        }
    });

    it('no read asks for or answers more than 1,000 rows, and the page size is clamped on the server', async () => {
        readable(4);
        await page(OPS_PAST_PAGE.most, null);
        for (const c of (h.fake as NonNullable<typeof h.fake>).calls) {
            expect(c.limit === null || c.limit <= 1000).toBe(true);
            expect(c.returned).toBeLessThanOrEqual(1000);
        }
        expect(pastPageSizeOf(undefined)).toBe(25);
        expect(pastPageSizeOf('')).toBe(25);
        expect(pastPageSizeOf('40')).toBe(40);
        expect(pastPageSizeOf('0')).toBe(1);
        expect(pastPageSizeOf('99999')).toBe(250);
        for (const bad of ['-1', '1.5', 'ten', ['1'], '1234567']) expect(pastPageSizeOf(bad)).toBeNull();
        const p = await readPastOperations(MEMBER, { limit: 5000, after: null });
        expect('refused' in p ? null : p.rows.length).toBe(8);
    });

    it('a failed read throws: never an empty page', async () => {
        readable(2);
        (h.fake as NonNullable<typeof h.fake>).failOn('operations', 1);
        await expect(readPastOperations(MEMBER, { limit: 5, after: null })).rejects.toThrow('Failed to read past operations');
    });
});
