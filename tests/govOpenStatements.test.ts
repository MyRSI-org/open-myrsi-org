// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createHash } from 'node:crypto';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// What a Government open costs, through the REAL query handler over the evaluating fake
// (tests/fixtures/personnelRecordWavesWorld.ts with a government seeded; two branches, three offices, three seats, a bench seat).
//
//   - The `government` bundle starts its elections beside the five structure reads.
//   - No second bench read after benchCaseIds.
//   - The exact reads keyset on id, one statement a page, stored order in memory.
//   - The government, its branches and its offices together, then the seats beside the hand-seat rule, then the people (a
//     failed government, branches or offices read wastes the others).
//   - One offices read and one seats read for Vacancies and Structure (one failed read marks both unavailable).
//   - The bench beside the named read (wasted when the named read fails).
//   - A case that names the viewer answers it, so the cases they sit on are not read; at 200 or more named cases the answer
//     is true, where it was null.
//
// Every answer is byte-identical to the one e28651d gave over this world (its sha1, recorded there), except a row whose
// `changed` holds e28651d's. Pinned as N, was M, where M is e28651d's.
// =============================================================================

type Fake = import('./helpers/fakePostgrest').FakePostgrest;
const h = vi.hoisted(() => ({ fake: null as unknown as Fake }));

vi.mock('../lib/installation.js', async (real) => ({ ...(await real<typeof import('../lib/installation.js')>()), THE_ORG_ID: '11111111-1111-4111-8111-111111111111' }));
vi.mock('../lib/supabaseServer.js', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    const { worldFrom } = await import('./fixtures/personnelRecordWavesWorld');
    h.fake = makeFakePostgrest();
    const from = worldFrom(h.fake);
    return {
        ...(await importOriginal<object>()),
        supabase: {
            from,
            rpc: async () => ({ data: null, error: null }),
            channel: () => ({ httpSend: async () => ({ success: true }) }),
            removeChannel: () => undefined,
            auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } },
        },
    };
});

const { cache } = await import('../lib/cache');
const { _resetOrgContextCache } = await import('../lib/context');
const { signToken } = await import('../lib/auth');
const { MEMBER_DEFAULT_PERMS, DISPATCHER_DEFAULT_PERMS } = await import('../lib/db/seeder');
const { default: queryHandler } = await import('../api/query');
const { byStoredOrder, readGovOverview, readLiveOffices } = await import('../lib/db/government/reads/overview');
const W = await import('./fixtures/personnelRecordWavesWorld');
const { inWaves } = await import('./helpers/statementWaves');

function mockRes() {
    const res = { statusCode: 0, body: undefined as unknown, headers: {} as Record<string, unknown> } as {
        statusCode: number; body: unknown; headers: Record<string, unknown>;
        status(c: number): unknown; json(b: unknown): unknown; setHeader(k: string, v: unknown): unknown; set(k: string, v: unknown): unknown;
    };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; return res; };
    res.set = res.setHeader;
    return res;
}

type Rows = Record<string, Array<Record<string, unknown>>>;
const iso = (d: string) => `${d}T00:00:00+00:00`;

interface Shape { nullOrder?: boolean; history?: boolean; bench?: boolean; voting?: boolean; mineCap?: boolean; fail?: string }

function seedGovernment(shape: Shape): void {
    W.seedWorld(h.fake, { member: [...MEMBER_DEFAULT_PERMS], dispatcher: [...DISPATCHER_DEFAULT_PERMS] });
    const t = h.fake.tables as Rows;
    t.pricing_tiers = [{ tier_name: 'pro', is_active: true, min_members: 1, max_members: 3000 }];
    t.organizations[0].features = Object.fromEntries(['operations', 'hr', 'government', 'events'].map((k) => [k, { enabled: true }]));
    const ORG = W.ORG;
    t.government_configs = [{ id: 1, organization_id: ORG, government_type: 'Republic', name: 'Gov', description: 'd', constitution_content: null, created_at: iso('2026-01-01'), updated_at: iso('2026-01-01'), tabs: null, justice_mode: 'judge', justice_hears_removal: false }];
    // Stored orders that are NOT the id order (and, with nullOrder, a null), so the in-memory order is what is proved.
    const order = (id: number) => (shape.nullOrder && (id === 2 || id === 6) ? null : 10 - id);
    t.government_branches = [1, 2, 3].map((id) => ({ id, organization_id: ORG, name: `B${id}`, branch_type: 'Custom', description: null, sort_order: order(id), icon: null, created_at: iso('2026-01-01'), archived_at: null }));
    t.government_positions = [5, 6, 7, 8].map((id) => ({ id, organization_id: ORG, branch_id: id === 7 ? null : (id % 2) + 1, name: `P${id}`, description: null, fill_method: 'appointed', term_length_days: null, max_holders: 3, icon: null, sort_order: order(id), permissions_granted: [], can_propose_legislation: false, can_vote_legislation: false, can_veto_legislation: false, can_call_elections: false, created_at: iso('2026-01-01'), can_issue_orders: false, can_judge: id === 7, archived_at: null }));
    t.government_position_holders = t.government_position_holders.map((x) => ({ ...x, started_at: iso('2026-02-01'), ended_at: null, term_ends_at: null, appointed_by_id: null, election_id: null, end_reason: null, created_at: iso('2026-02-01') }));
    if (shape.history) {
        // A short office's past seat: the empty chair dates from its end.
        t.government_position_holders.push({ id: 40, organization_id: ORG, user_id: W.PEER, position_id: 6, started_at: iso('2026-03-01'), ended_at: iso('2026-04-01'), term_ends_at: null, appointed_by_id: null, election_id: null, end_reason: 'resigned', created_at: iso('2026-03-01'), position: { organization_id: ORG, archived_at: null, permissions_granted: [] } });
    }
    // The staff member is named in case-1 (they referred it); the peer is named in none, so their bench seat is what answers.
    t.government_case_bench = shape.bench ? [W.STAFF, W.PEER].map((member_id) => ({ organization_id: ORG, case_id: 'case-1', member_id, left_at: null })) : [];
    if (shape.mineCap) {
        // 200 more decided cases the staff member referred: past casesIn's cap of 200.
        const base = t.government_cases[0];
        t.government_cases.push(...Array.from({ length: 200 }, (_v, i) => ({ ...base, id: `case-x${1000 + i}`, ref_seq: 1000 + i })));
    }
    // An election in Voting: the bundle's elections read the viewer's ballot registry after the list (its longest path).
    t.government_elections = shape.voting ? [{
        id: 70, organization_id: ORG, position_id: 5, title: 'Seat 5', description: null, election_type: 'general', status: 'Voting',
        candidacy_start: iso('2026-10-01'), candidacy_end: iso('2026-10-10'), voting_start: iso('2026-11-20'), voting_end: iso('2026-12-30'),
        min_candidates: 1, max_winners: 1, min_voter_turnout_pct: null, min_vote_threshold_pct: null, allow_runoff: false, runoff_top_n: null,
        parent_election_id: null, is_by_election: false, remaining_term_days: null, created_by_id: W.STAFF, concluded_at: null, conclusion_reason: null,
        certified_by_id: null, certified_at: null, eligible_voter_count: null, total_votes_cast: 0, candidacy_opened_at: null, candidacy_opened_by: null,
        nominations_closed_at: null, nominations_closed_by: null, voting_opened_at: iso('2026-11-20'), voting_opened_by: W.STAFF, polls_closed_at: null,
        polls_closed_by: null, counted_at: null, count_outcome: null, ended_by: null, flag_reason: null, flagged_at: null, created_at: iso('2026-10-01'), updated_at: iso('2026-11-20'),
    }] : [];
    t.government_election_voter_registry = shape.voting ? [{ organization_id: ORG, election_id: 70, user_id: W.PEER }] : [];
}

const standInFree = (v: unknown): unknown => JSON.parse(JSON.stringify(v), function (this: Record<string, unknown>, k, x) {
    if (k === 'requestId') return 'r';
    return k === 'createdAt' && this.name === 'Unknown Agent' && this.id === 0 ? 'stand-in' : x;
});
const sha = (v: unknown) => createHash('sha1').update(JSON.stringify(standInFree(v))).digest('hex').slice(0, 10);

async function open(viewer: number, subset: string, shape: Shape): Promise<{ status: number; sha: string; waves: number; statements: number; tables: string[] }> {
    seedGovernment(shape);
    W.failWhere(shape.fail ? (st) => st.table === shape.fail : null);
    const token = signToken({ userId: viewer, memberCreatedAt: W.SESSION_CREATED });
    cache.clear();
    _resetOrgContextCache();
    const send = async () => {
        const headers = { host: `${W.SLUG}.localhost:3000`, cookie: `myrsi_session=${token}` };
        const req = { method: 'GET', query: { target: 'state', subset }, headers, ip: '127.0.0.1', socket: {} };
        const res = mockRes();
        const from = h.fake.calls.length;
        const { waves } = await inWaves(async () => { await queryHandler(req as never, res as never); });
        const tables = h.fake.calls.slice(from).map((c) => c.table);
        return { status: res.statusCode, sha: sha(res.body ?? null), waves: waves.length, statements: waves.flat().length, tables };
    };
    try {
        await send(); // warm
        return await send();
    } finally {
        W.failWhere(null);
    }
}

beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(W.NOW));
});
afterAll(() => { vi.useRealTimers(); });

const SHAPES: Record<string, Shape> = {
    plain: {},
    nullOrder: { nullOrder: true },
    history: { history: true },
    bench: { bench: true },
    voting: { voting: true },
    mineCap: { mineCap: true },
};
/** A failed read of one table, for the staff viewer: where a side read is wasted, and which blocks are unavailable. */
const FAILS: Record<string, Shape> = {
    positionsFail: { fail: 'government_positions' },
    holdersFail: { fail: 'government_position_holders' },
    configFail: { fail: 'government_configs' },
    casesFail: { fail: 'government_cases' },
    benchFail: { fail: 'government_case_bench', bench: true },
};
const VIEWERS: Record<string, number> = { staff: W.STAFF, peer: W.PEER };
const SUBSETS = ['government', 'gov_overview'];
const shapeOf = (name: string): Shape => SHAPES[name] ?? FAILS[name];

const CASES = [
    ...Object.keys(SHAPES).flatMap((shape) => Object.keys(VIEWERS).flatMap((viewer) => SUBSETS.map((subset) => `${viewer}:${subset}:${shape}`))),
    ...Object.keys(FAILS).flatMap((shape) => SUBSETS.map((subset) => `staff:${subset}:${shape}`)),
];

/**
 * Each warm answer: [status, sha1], the same at e28651d unless `changed` gives e28651d's sha1; and [waves, statements] now and
 * at e28651d (N, was M).
 */
const PINS: Record<string, { answer: [number, string]; changed?: string; now: [number, number]; was: [number, number] }> = {
    'staff:government:plain': { answer: [200, 'b1b1000fc6'], now: [3, 15], was: [4, 15] },
    'staff:gov_overview:plain': { answer: [200, '835ed0f4a2'], now: [6, 26], was: [8, 29] },
    'peer:government:plain': { answer: [200, '87c472fa6b'], now: [3, 15], was: [4, 15] },
    'peer:gov_overview:plain': { answer: [200, 'b3040a0cc1'], now: [6, 25], was: [8, 28] },
    'staff:government:nullOrder': { answer: [200, 'e6f7426128'], now: [3, 15], was: [4, 15] },
    'staff:gov_overview:nullOrder': { answer: [200, '9fc3e3df7d'], now: [6, 26], was: [8, 29] },
    'peer:government:nullOrder': { answer: [200, '7d690ddc32'], now: [3, 15], was: [4, 15] },
    'peer:gov_overview:nullOrder': { answer: [200, '431b5694e2'], now: [6, 25], was: [8, 28] },
    'staff:government:history': { answer: [200, 'b1b1000fc6'], now: [3, 15], was: [4, 15] },
    'staff:gov_overview:history': { answer: [200, '7e27ab0a58'], now: [6, 26], was: [8, 29] },
    'peer:government:history': { answer: [200, '87c472fa6b'], now: [3, 15], was: [4, 15] },
    'peer:gov_overview:history': { answer: [200, '446872e706'], now: [6, 25], was: [8, 28] },
    'staff:government:bench': { answer: [200, 'b1b1000fc6'], now: [3, 15], was: [5, 16] },
    'staff:gov_overview:bench': { answer: [200, '835ed0f4a2'], now: [6, 27], was: [8, 30] },
    'peer:government:bench': { answer: [200, 'b1b1000fc6'], now: [4, 16], was: [5, 16] },
    'peer:gov_overview:bench': { answer: [200, 'b3040a0cc1'], now: [6, 26], was: [8, 29] },
    'staff:government:voting': { answer: [200, '93051e1377'], now: [4, 16], was: [4, 16] },
    'staff:gov_overview:voting': { answer: [200, '835ed0f4a2'], now: [6, 26], was: [8, 29] },
    'peer:government:voting': { answer: [200, '82f786e878'], now: [4, 16], was: [4, 16] },
    'peer:gov_overview:voting': { answer: [200, 'b3040a0cc1'], now: [6, 25], was: [8, 28] },
    'staff:government:mineCap': { answer: [200, 'b1b1000fc6'], changed: 'ec76ddd243', now: [3, 15], was: [3, 14] },
    'staff:gov_overview:mineCap': { answer: [200, '835ed0f4a2'], now: [6, 26], was: [8, 29] },
    'peer:government:mineCap': { answer: [200, '87c472fa6b'], now: [3, 15], was: [4, 15] },
    'peer:gov_overview:mineCap': { answer: [200, 'b3040a0cc1'], now: [6, 25], was: [8, 28] },
    'staff:government:positionsFail': { answer: [200, 'a884221204'], now: [3, 15], was: [4, 15] },
    'staff:gov_overview:positionsFail': { answer: [200, '51eb9a81dc'], now: [3, 22], was: [5, 23] },
    'staff:government:holdersFail': { answer: [200, '7ac256e7ee'], now: [3, 15], was: [4, 15] },
    'staff:gov_overview:holdersFail': { answer: [200, '2e623894e0'], now: [5, 24], was: [7, 27] },
    'staff:government:configFail': { answer: [200, '7e29ceb2de'], now: [3, 15], was: [4, 15] },
    'staff:gov_overview:configFail': { answer: [200, '78cb895b10'], now: [6, 25], was: [6, 24] },
    'staff:government:casesFail': { answer: [200, 'ec76ddd243'], now: [3, 15], was: [3, 14] },
    'staff:gov_overview:casesFail': { answer: [200, '062a253d99'], now: [6, 26], was: [8, 28] },
    'staff:government:benchFail': { answer: [200, 'b1b1000fc6'], changed: 'ec76ddd243', now: [3, 15], was: [4, 15] },
    'staff:gov_overview:benchFail': { answer: [200, '062a253d99'], now: [6, 26], was: [8, 29] },
};

const GOV_RECORD = process.env.GOV_RECORD;
if (GOV_RECORD) {
    it('records', async () => {
        const out: Record<string, unknown> = {};
        for (const key of CASES) {
            const [viewer, subset, shape] = key.split(':');
            const got = await open(VIEWERS[viewer], subset, shapeOf(shape));
            out[key] = { answer: [got.status, got.sha], now: [got.waves, got.statements], tables: got.tables };
        }
        (await import('node:fs')).writeFileSync(GOV_RECORD, JSON.stringify(out, null, 1));
    }, timeBudget(120_000));
} else {
    describe('a Government open: the answer as it was, the statements and waves N, was M', () => {
        it.each(CASES.map((k) => [k]))('%s', async (key) => {
            const [viewer, subset, shape] = key.split(':');
            const got = await open(VIEWERS[viewer], subset, shapeOf(shape));
            expect([got.status, got.sha]).toEqual(PINS[key].answer);
            expect([got.waves, got.statements]).toEqual(PINS[key].now);
        });
    });

    describe('one offices read for Vacancies and Structure', () => {
        it('the live offices are read once, and one failure of that read marks both blocks unavailable', async () => {
            seedGovernment({});
            const offices = (st: { table: string; select: string }) => st.table === 'government_positions' && st.select.includes('fill_method');
            let sent = 0;
            // Only the FIRST offices statement fails: where each block read its own, the other's would have answered.
            W.failWhere((st) => offices(st) && ++sent === 1);
            try {
                const o = await readGovOverview(W.ORG, { id: W.STAFF, permissions: [...DISPATCHER_DEFAULT_PERMS] });
                expect(sent).toBe(1);
                expect([o.vacancies.state, o.structure.state]).toEqual(['unavailable', 'unavailable']);
                expect(o.termsEnding.state).toBe('ok');
            } finally {
                W.failWhere(null);
            }
        });
    });

    describe('the stored order, in memory, and the cap', () => {
        it('sort_order ascending, nulls last, then id (Postgres ascending order)', () => {
            const rows = [{ id: 4, sort_order: null }, { id: 2, sort_order: 3 }, { id: 9, sort_order: 1 }, { id: 1, sort_order: null }, { id: 3, sort_order: 3 }, { id: 7 }];
            expect([...rows].sort(byStoredOrder).map((r) => r.id)).toEqual([9, 2, 3, 1, 4, 7]);
        });

        it('the live offices come back in their stored order, a null sort_order last, in one statement', async () => {
            seedGovernment({ nullOrder: true });
            const from = h.fake.calls.length;
            const { offices } = await readLiveOffices(W.ORG);
            // Stored orders 10 - id, with office 6's null: 8 (2), 7 (3), 5 (5), then 6 (null).
            expect(offices.map((o) => o.id)).toEqual([8, 7, 5, 6]);
            expect(h.fake.calls.slice(from).filter((c) => c.table === 'government_positions')).toHaveLength(1);
        });

        it('over the cap it is refused in the same words as before (the first page read, then refused)', async () => {
            seedGovernment({});
            const t = h.fake.tables as Rows;
            const base = t.government_positions[0];
            t.government_positions = Array.from({ length: 1001 }, (_v, i) => ({ ...base, id: 1000 + i, branch_id: null }));
            await expect(readLiveOffices(W.ORG)).rejects.toThrow("the government's offices: 1001 rows, more than the 1000 this read allows");
        });
    });
}
