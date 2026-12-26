import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The operations list waits for what it needs, not in a row
// =============================================================================
// The REAL getOperations (lib/db/ops.ts) over a PostgREST evaluator whose every statement waits at a gate: all that is in
// flight is answered together, a wave at a time, so a wave is one round trip.
//   - the own legs beside the joint links; the joint rows and the invites once the links are in, whatever our own legs do; the seats, the series, the
//     viewer's answers and who the guests are together, and the partner set read once.
//   - the list holds at most eight statements at once here (nine with a closed operation's hosts), whatever its length;
//   - the rows are right when the chunks answer together (a seat in the last chunk, a chunk over one page);
//   - Read by read: the legs, the links and the invites throw; the seats and the answers are unknown; the
//     series count says so.

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
    fake: null as null | { tables: Record<string, Array<Record<string, unknown>>>; supabase: { from(t: string): unknown }; failOn(t: string, n: number): void; maxRows: number; logic: boolean },
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { heldFrom } = await import('./helpers/statementWaves');
    return {
        supabase: { from: heldFrom((t) => (h.fake as NonNullable<typeof h.fake>).supabase.from(t)), rpc: async () => ({ data: null, error: null }) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, generation: () => 0, setIfCurrent: () => false, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

import { makeFakePostgrest } from './helpers/fakePostgrest';
import { countOf as count, inWaves, lastWaveOf, waveOf } from './helpers/statementWaves';
import { getOperations } from '../lib/db/ops';
import { facesOf } from '../lib/db/alliances/reads/partners';
import { readDoor } from '../lib/db/readPace';
import type { HydratedOperation, OperationInvite, User } from '../types';

const ORG = 'a0000000-0000-4000-8000-00000000000a';
const HOST = 'b0000000-0000-4000-8000-00000000000b';
const HOST2 = '10000000-0000-4000-8000-000000000001';
const PAIR = 'e0000000-0000-4000-8000-00000000000e';
const opId = (n: number): string => `d0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const JOINT = opId(900001);
const INVITE = opId(900002);
const ME = 501;

const opRow = (id: string, org: string, extra: Row = {}): Row => ({
    id, organization_id: org, name: `Op ${id.slice(-4)}`, type: 'Combat', description: 'Hold.', status: 'Scheduled', is_special: false,
    tracks_uec: false, total_uec: 0, total_costs: 0, clearance_level: 0, is_training: false, owner_id: 777, is_joint: false,
    created_at: `2026-10-20T18:00:00.${id.slice(-3)}Z`, updated_at: '2026-10-20T18:00:00.000Z', scheduled_start: '2026-12-01T18:00:00.000Z',
    comms_plan: [], closed_spans: [], additional_location_texts: [], payout_mode: 'equal', owner: null, participants: [], limiting_markers: [],
    unit: null, location: null, allied_orgs: [], series: null, ...extra,
});
const SERIES = { id: 's1', every_weeks: 1, weekday: 2, local_time: '20:00', time_zone: 'UTC', occurrences: 4, made: 2, rev: 1, stopped_at: null };
const link = (n: number, op: string, accepted: boolean): Row => ({ id: n, operation_id: op, organization_id: ORG, accepted, invited_at: `2026-11-0${n}T00:00:00.000Z` });

/** `own` operations of ours, one joint operation we are on and one invite from HOST, with terms in force both ways. */
function seed(own: number): void {
    const t = (h.fake as NonNullable<typeof h.fake>).tables;
    t.operations = [
        ...Array.from({ length: own }, (_, i) => opRow(opId(i + 1), ORG)),
        opRow(JOINT, HOST, { is_joint: true, owner_id: 888, owner: { id: 888, name: 'Theirs' }, allied_orgs: [link(1, JOINT, true)] }),
        opRow(INVITE, HOST, { is_joint: true, allied_orgs: [link(2, INVITE, false)] }),
    ];
    t.operation_allied_orgs = [link(1, JOINT, true), link(2, INVITE, false)];
    t.org_alliances = [{ id: PAIR, org_a_id: ORG, org_b_id: HOST, type: 'Alliance', status: 'Active' }];
    t.alliance_terms = [[ORG, HOST], [HOST, ORG]].map(([g, r], i) => ({ id: `t${i}`, organization_id: g, partner_org_id: r, alliance_id: PAIR, kind: 'joint_ops', state: 'in_force' }));
    t.operation_ship_slots = [];
    t.operation_slot_assignments = [];
    t.operation_intents = [];
    t.operation_grants = [];
    t.organizations = [ORG, HOST].map((id, i) => ({ id, name: `Org ${i}`, slug: `org-${i}`, features: {} }));
    t.org_directory_profiles = [];
    t.users = [{ id: ME, organization_id: ORG, role_id: 2, rsi_handle: 'Me', name: 'Me' }, { id: 777, organization_id: ORG, role_id: 2, rsi_handle: 'Owner', name: 'Owner' }, { id: 888, organization_id: HOST, role_id: 12, rsi_handle: 'Theirs', name: 'Theirs' }];
    t.member_profiles = [];
    t.roles = ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: i + 1, organization_id: ORG, name, is_system: true }));
    t.intel_subjects = [];
    t.intel_source_tiers = [];
}

/** A seat on an operation, held by `user` (unheld when null). */
function seat(op: string, id: number, user: number | null): void {
    const t = (h.fake as NonNullable<typeof h.fake>).tables;
    t.operation_ship_slots.push({ id, operation_id: op, parent_slot_id: null, label: `Seat ${id}`, capacity: 1 });
    if (user !== null) t.operation_slot_assignments.push({ id, operation_id: op, slot_id: id, user_id: user, status: 'assigned' });
}

const STAFF = { id: ME, organizationId: ORG, roleId: 2, permissions: ['operations:view', 'operations:manage'], clearanceLevel: { level: 5 }, limitingMarkers: [] } as unknown as User;
const MEMBER = { ...STAFF, permissions: ['operations:view', 'finance:view'] } as unknown as User;

const full = (rows: Awaited<ReturnType<typeof getOperations>>, id: string): HydratedOperation => rows.find((o) => o.id === id) as HydratedOperation;

beforeEach(() => {
    h.fake = makeFakePostgrest() as unknown as typeof h.fake;
    (h.fake as NonNullable<typeof h.fake>).logic = true;
    // The viewer's run grant (`my_run`) is built from operation_grants on each row, filtered as the server filters it.
    (h.fake as unknown as { children: Record<string, string> }).children = { operations: 'operation_id' };
});

describe('what is read together', () => {
    it('the own legs beside the joint links; the joint rows beside the invites, the grants on the rows', async () => {
        seed(2);
        const { answer, waves } = await inWaves(() => getOperations(STAFF));
        expect(waves[0]).toEqual(['operation_allied_orgs', 'operations', 'operations']);
        // The viewer's run grants ride the legs (no operation_grants statement), was beside the joint rows on e28651d.
        expect(waves[1]).toEqual(['operations', 'operations', 'org_alliances']);
        expect(count(waves, 'operation_grants')).toBe(0);
        expect(answer.map((o) => o.id).sort()).toEqual([opId(1), opId(2), JOINT, INVITE].sort());
        expect((answer.find((o) => o.id === INVITE) as OperationInvite).alliedOrgs).toEqual([{ id: 2, operationId: INVITE, organizationId: ORG, accepted: false, invitedAt: '2026-11-02T00:00:00.000Z' }]);
    });

    it('what the links name waits for the links alone: the joint rows and the invites are out while our own legs are not in', async () => {
        seed(2);
        const { answer, waves } = await inWaves(() => getOperations(STAFF), (w) => w.table === 'operations' && w.n <= 2);
        expect(waves.slice(0, 2)).toEqual([['operation_allied_orgs'], ['operations', 'operations', 'org_alliances']]);
        expect(answer.map((o) => o.id).sort()).toEqual([opId(1), opId(2), JOINT, INVITE].sort());
        // A link not accepted is an invite, never the operation: its brief and its roster are not read.
        expect(answer.find((o) => o.id === INVITE)).toMatchObject({ participants: [], log: [] });
        expect(answer.find((o) => o.id === INVITE)).not.toHaveProperty('description');
        expect((h.fake as unknown as { calls: Array<{ filters: Array<[string, ...unknown[]]> }> }).calls.flatMap((c) => c.filters)
            .filter(([op, col, ids]) => op === 'in' && col === 'id' && JSON.stringify(ids) === JSON.stringify([JOINT]))).toHaveLength(2);
    });

    it('our own legs failing beside them throws, and nothing read beside them is left unhandled', async () => {
        const unhandled: unknown[] = [];
        const heard = (e: unknown) => { unhandled.push(e); };
        process.on('unhandledRejection', heard);
        try {
            seed(2);
            for (const n of [1, 2, 3]) (h.fake as NonNullable<typeof h.fake>).failOn('operations', n);
            (h.fake as NonNullable<typeof h.fake>).failOn('org_alliances', 1);
            await expect(getOperations(STAFF)).rejects.toThrow('Failed to');
            for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
        } finally {
            process.off('unhandledRejection', heard);
        }
        expect(unhandled).toEqual([]);
    });

    it('a link naming our own operation takes no place of the joint read\'s: it is read again without, and no row comes twice', async () => {
        seed(2);
        (h.fake as NonNullable<typeof h.fake>).tables.operation_allied_orgs.push(link(3, opId(1), true));
        const { answer, waves } = await inWaves(() => getOperations(STAFF));
        expect(answer.map((o) => o.id).sort()).toEqual([opId(1), opId(2), JOINT, INVITE].sort());
        // Two own legs, two joint, two again, and the invites.
        expect(count(waves, 'operations')).toBe(7);
        (h.fake as NonNullable<typeof h.fake>).tables.operation_allied_orgs = [link(3, opId(1), true)];
        expect((await getOperations(STAFF)).map((o) => o.id).sort()).toEqual([opId(1), opId(2)].sort());
    });

    it('the seats, the series, the viewer\'s answers and who the guests are start together', async () => {
        seed(2);
        const ops = (h.fake as NonNullable<typeof h.fake>).tables.operations;
        ops[0].series_id = 's1';
        ops[0].series = SERIES;
        const { waves } = await inWaves(() => getOperations(STAFF));
        const at = waveOf(waves, 'operation_ship_slots');
        expect(at).toBe(2);
        expect(waves[at]).toEqual(expect.arrayContaining(['operation_ship_slots', 'operation_slot_assignments', 'operation_intents', 'operations']));
        // The Client gate of another org's operation, the guests' first read; their people are placed in the next.
        expect(waves[at]).toContain('roles');
        expect(waveOf(waves, 'users')).toBe(at + 1);
    });

    it('the partner set is read once: the pairs to their empty page, then the two directions together', async () => {
        seed(1);
        const { waves } = await inWaves(() => getOperations(STAFF));
        expect(count(waves, 'org_alliances')).toBe(2);
        expect(count(waves, 'alliance_terms')).toBe(2);
        expect(waves[waveOf(waves, 'alliance_terms')].filter((t) => t === 'alliance_terms')).toHaveLength(2);
    });

    it('360 operations, a linked text, a series and an invite: at most eight statements at once, and few waves', async () => {
        seed(200);
        const t = (h.fake as NonNullable<typeof h.fake>).tables;
        t.operations.push(...Array.from({ length: 100 }, (_, i) => opRow(opId(1001 + i), ORG, { status: 'Concluded', active_end_time: '2026-11-20T18:00:00.000Z' })));
        for (let i = 0; i < 59; i++) {
            t.operations.push(opRow(opId(2001 + i), HOST, { is_joint: true }));
            t.operation_allied_orgs.push({ ...link(1, opId(2001 + i), true), id: 100 + i });
        }
        t.operations[0].description = 'See [[page:c0000000-0000-4000-8000-00000000000c#abcdef12]].';
        Object.assign(t.operations[1], { series_id: 's1', series: SERIES });
        const { answer, waves } = await inWaves(() => getOperations(STAFF));
        expect(answer).toHaveLength(361);
        expect(Math.max(...waves.map((w) => w.length))).toBeLessThanOrEqual(8);
        // Everything the rows wait for is in the door's six places: the texts in one, the invites in one (here the partner pairs'
        // last page; the terms, both ways, follow in that place). The guests' first read here is no statement of the door's (the
        // Client gate's roles, cached outside this file).
        expect(waves[waveOf(waves, 'operation_ship_slots')].filter((x) => x !== 'roles')).toHaveLength(6);
        // Theirs wait their turn at the list's own door, behind the chunks that were there first.
        expect(waveOf(waves, 'users')).toBeGreaterThan(waveOf(waves, 'operation_ship_slots') + 1);
        expect(waves[waveOf(waves, 'operation_ship_slots')]).toEqual(expect.arrayContaining(['org_alliances', 'wiki_page_links']));
        expect(waves[waveOf(waves, 'alliance_terms')].filter((x) => x === 'alliance_terms')).toHaveLength(2);
        // The run grants ride the legs. 11 waves and no grant statement, was 12 waves and 2 (its own 200 open, by 100) on e28651d.
        expect([waves.length, count(waves, 'operation_grants')]).toEqual([11, 0]);
        // 360 in chunks of 50 (slots and holds) and of 100 (answers): 8 + 8 + 4.
        expect(['operation_ship_slots', 'operation_slot_assignments', 'operation_intents'].map((x) => count(waves, x))).toEqual([8, 8, 4]);
        expect(waveOf(waves, 'wiki_page_links')).toBe(waveOf(waves, 'operation_ship_slots'));
        expect(waves.filter((w) => w.some((x) => x === 'operation_ship_slots' || x === 'operation_slot_assignments' || x === 'operation_intents')).length).toBeLessThanOrEqual(5);
    });
});

// The guests' shared-RSI probe (facesOf, lib/db/alliances/reads/partners.ts) goes through the list's door, in one of its places,
// so the door's count holds with a guest org that names an RSI organisation.
describe('a guest org with an RSI url', () => {
    function big(): void {
        seed(200);
        const t = (h.fake as NonNullable<typeof h.fake>).tables;
        t.operations.push(...Array.from({ length: 100 }, (_, i) => opRow(opId(1001 + i), ORG, { status: 'Concluded', active_end_time: '2026-11-20T18:00:00.000Z' })));
        for (let i = 0; i < 59; i++) {
            t.operations.push(opRow(opId(2001 + i), HOST, { is_joint: true }));
            t.operation_allied_orgs.push({ ...link(1, opId(2001 + i), true), id: 100 + i });
        }
        t.operations[0].description = 'See [[page:c0000000-0000-4000-8000-00000000000c#abcdef12]].';
        Object.assign(t.operations[1], { series_id: 's1', series: SERIES });
        t.org_directory_profiles = [{ organization_id: HOST, display_name: 'Host Wing', rsi_org_url: 'https://robertsspaceindustries.com/orgs/HOSTW' }];
    }

    it('the list with every read held open: at most nine statements in flight, the probe among them', async () => {
        big();
        const { answer, waves } = await inWaves(() => getOperations(STAFF));
        expect(answer).toHaveLength(361);
        expect(count(waves, 'org_directory_profiles')).toBeGreaterThanOrEqual(2);
        expect(Math.max(...waves.map((w) => w.length))).toBeLessThanOrEqual(9);
    });

    it('the probe takes a place at the door it is given: beside other reads at a door of two, never three in flight; the code as before', async () => {
        seed(1);
        (h.fake as NonNullable<typeof h.fake>).tables.org_directory_profiles = [{ organization_id: HOST, display_name: 'Host Wing', rsi_org_url: 'https://robertsspaceindustries.com/orgs/HOSTW' }];
        const { supabase } = await import('../lib/supabaseServer.js');
        const door = readDoor(2);
        const { answer, waves } = await inWaves(async () => {
            const faces = facesOf([HOST], door);
            const others = Array.from({ length: 4 }, () => door(async () => supabase.from('users').select('id').limit(1)));
            const [read] = await Promise.all([faces, ...others]);
            return read;
        });
        expect(Math.max(...waves.map((w) => w.length))).toBeLessThanOrEqual(2);
        expect(count(waves, 'org_directory_profiles')).toBe(2);
        expect(answer.get(HOST)).toEqual({ name: 'Host Wing', code: 'HOSTW' });
    });
});

describe('the rows, the chunks answering together', () => {
    it('each operation carries its own seats, the viewer\'s seat and their own answer, the last chunk\'s included', async () => {
        seed(120);
        for (const n of [1, 60, 120]) { seat(opId(n), n * 10, n === 60 ? ME : 900); seat(opId(n), n * 10 + 1, null); }
        const t = (h.fake as NonNullable<typeof h.fake>).tables;
        t.operation_intents.push({ operation_id: opId(2), user_id: ME, intent: 'maybe' }, { operation_id: opId(119), user_id: ME, intent: 'cant' }, { operation_id: opId(3), user_id: 900, intent: 'cant' });
        const rows = await getOperations(MEMBER);
        for (const n of [1, 60, 120]) {
            expect(full(rows, opId(n)).seatSummary, String(n)).toEqual({ total: 2, claimed: 1, mine: n === 60 ? { slotId: 600, label: 'Seat 600', element: null } : null });
        }
        expect(full(rows, opId(5)).seatSummary).toEqual({ total: 0, claimed: 0, mine: null });
        expect([2, 119, 3].map((n) => full(rows, opId(n)).myIntent)).toEqual(['maybe', 'cant', null]);
    });

    it('a chunk whose slots fill a page reads its next page, in series', async () => {
        seed(60);
        for (let i = 0; i < 1005; i++) seat(opId(1), 5000 + i, null);
        seat(opId(60), 9000, ME);
        const { answer, waves } = await inWaves(() => getOperations(MEMBER));
        expect(full(answer, opId(1)).seatSummary?.total).toBe(1005);
        expect(full(answer, opId(60)).seatSummary).toEqual({ total: 1, claimed: 1, mine: { slotId: 9000, label: 'Seat 9000', element: null } });
        expect(lastWaveOf(waves, 'operation_ship_slots')).toBe(waveOf(waves, 'operation_ship_slots') + 1);
    });

    it('a deputy of an operation of ours is one on it, read on its row: no grant statement', async () => {
        seed(2);
        const t = (h.fake as NonNullable<typeof h.fake>).tables;
        t.operations[1].status = 'Planning';
        t.operation_grants.push({ organization_id: ORG, operation_id: opId(1), user_id: ME, scope: 'run' });
        const { answer, waves } = await inWaves(() => getOperations(MEMBER));
        expect(full(answer, opId(1)).viewer?.deputy).toBe(true);
        expect(answer.some((o) => o.id === opId(2))).toBe(false);
        expect(count(waves, 'operation_grants')).toBe(0);
    });

    it('an accepted link naming an operation of our own the legs left out still finds its grant, on the joint read\'s row', async () => {
        seed(201);
        const t = (h.fake as NonNullable<typeof h.fake>).tables;
        t.operations[0].scheduled_start = '2099-01-01T00:00:00.000Z';
        t.operation_allied_orgs.push(link(3, opId(1), true));
        t.operation_grants.push({ organization_id: ORG, operation_id: opId(1), user_id: ME, scope: 'run' });
        const rows = await getOperations(MEMBER);
        expect(full(rows, opId(1)).viewer?.deputy).toBe(true);
    });
});

describe('a failed read says what it said in a row', () => {
    it('several reads failing at once throw once, and none is left unhandled', async () => {
        const unhandled: unknown[] = [];
        const heard = (e: unknown) => { unhandled.push(e); };
        process.on('unhandledRejection', heard);
        try {
            // The grants ride the legs, so a failing legs read stands for them.
            for (const tables of [['operations', 'operation_allied_orgs'], ['operations', 'org_alliances'], ['operation_ship_slots', 'operation_slot_assignments', 'operation_intents', 'operation_allied_orgs', 'alliance_terms']]) {
                h.fake = Object.assign(makeFakePostgrest(), { logic: true }) as unknown as typeof h.fake;
                seed(120);
                for (const t of tables) for (const n of [1, 2, 3]) (h.fake as NonNullable<typeof h.fake>).failOn(t, n);
                await expect(getOperations(STAFF), tables.join(' ')).rejects.toThrow('Failed to');
                for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
            }
        } finally {
            process.off('unhandledRejection', heard);
        }
        expect(unhandled).toEqual([]);
    });

    const fails = (table: string, n = 1) => (h.fake as NonNullable<typeof h.fake>).failOn(table, n);

    it.each([
        ['the open leg', 'operations', 1], ['the closed leg', 'operations', 2], ['the joint open leg', 'operations', 3], ['the joint closed leg', 'operations', 4],
        ['the links', 'operation_allied_orgs', 1],
    ] as const)('%s: the whole read throws', async (_what, table, n) => {
        seed(2);
        fails(table, n);
        await expect(getOperations(STAFF)).rejects.toThrow('Failed to');
    });

    // What only the invites wait for costs the invites alone: our own operations and the joint one stand.
    it.each([
        ['the pairs', 'org_alliances', 1], ['the pairs\' last page', 'org_alliances', 2],
        ['the terms we give', 'alliance_terms', 1], ['the terms we are given', 'alliance_terms', 2], ['the invites', 'operations', 5],
    ] as const)('%s: the list stands without its invites', async (_what, table, n) => {
        seed(2);
        fails(table, n);
        const rows = await getOperations(STAFF);
        expect(rows.map((o) => o.id)).toEqual(expect.arrayContaining([opId(1), opId(2), JOINT]));
        expect(rows.some((o) => o.id === INVITE)).toBe(false);
    });

    it.each([['operation_ship_slots', 1], ['operation_ship_slots', 3], ['operation_slot_assignments', 2]] as const)(
        'a chunk of %s (read %i): no operation has a count, and everything else is right', async (table, n) => {
            seed(120);
            seat(opId(1), 10, ME);
            (h.fake as NonNullable<typeof h.fake>).tables.operation_intents.push({ operation_id: opId(2), user_id: ME, intent: 'maybe' });
            fails(table, n);
            const rows = (await getOperations(MEMBER)).filter((o) => (o as HydratedOperation).organizationId === ORG) as HydratedOperation[];
            expect(rows).toHaveLength(120);
            expect(rows.every((o) => o.seatSummary === null)).toBe(true);
            expect(full(rows, opId(2)).myIntent).toBe('maybe');
        });

    it('a chunk of the viewer\'s answers: every answer is unknown, and the counts are right', async () => {
        seed(120);
        seat(opId(1), 10, ME);
        (h.fake as NonNullable<typeof h.fake>).tables.operation_intents.push({ operation_id: opId(2), user_id: ME, intent: 'maybe' });
        fails('operation_intents', 2);
        const rows = (await getOperations(MEMBER)) as HydratedOperation[];
        expect(rows.every((o) => o.myIntent === undefined)).toBe(true);
        expect(full(rows, opId(1)).seatSummary).toMatchObject({ total: 1, claimed: 1 });
    });

    it('the series\' drafts: the count says it could not be read, and the rest is right', async () => {
        seed(2);
        const t = (h.fake as NonNullable<typeof h.fake>).tables;
        t.operations[0].series_id = 's1';
        t.operations[0].series = SERIES;
        seat(opId(1), 10, ME);
        // Reads of `operations`: two own legs, two joint legs, then the series' drafts or the invites, whichever is sent first.
        const { waves } = await inWaves(() => getOperations(STAFF));
        expect(count(waves, 'operations')).toBe(6);
        fails('operations', 5 + 6);
        const rows = await getOperations(STAFF);
        expect(full(rows, opId(1)).series?.draftsHeld).toBeNull();
        expect(full(rows, opId(1)).seatSummary).toMatchObject({ total: 1, claimed: 1 });
    });
});

// The links are read accepted first, so open invites never take a joint operation's place under the cap.
describe('the joint links under their cap', () => {
    it('201 open invites newer than the one accepted link leave the joint operation on the list', async () => {
        seed(2);
        const t = (h.fake as NonNullable<typeof h.fake>).tables;
        for (let i = 0; i < 201; i++) t.operation_allied_orgs.push({ id: 500 + i, operation_id: opId(3001 + i), organization_id: ORG, accepted: false, invited_at: '2026-11-30T00:00:00.000Z' });
        const rows = await getOperations(STAFF);
        expect(rows.some((o) => o.id === JOINT)).toBe(true);
    });
});
