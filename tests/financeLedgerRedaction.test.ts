// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The ledger as ONE viewer may see it.
//
// A settled classified operation writes its link, its batch id and every payee onto the ledger, and the
// ledger is open to every finance:view holder (a Member default). Every response built from ledger rows
// goes through lib/db/ledgerRedaction.ts, against the REAL readers, handlers and read router, over a fake
// that refuses unknown columns and cuts reads at max-rows:
//
//   - a clearance-0 finance:view reader of the finances bundle, the overview (bundle, subset, action),
//     the by-id detail, finance:list_ledger, finance:get_entry and the CSV gets, for every row of an
//     operation they may not see: no payee id / name / text, no op uuid, no source id, no batch id, no
//     free text, and `operationWithheld: true` — while the amount, category, status, account and dates
//     stay;
//   - a cleared reader, an operations:manage holder, the op's owner and a finance:approve holder keep
//     what they may; the payee keeps their OWN row's counterparty (not its op link or batch id);
//   - a purged op, another org's op, a failed operations read, a failed / over-cap marker read and a
//     viewer without operations:view all withhold (fail closed);
//   - a counterparty filter may name only the viewer outside the desk (refused before any read), and
//     under it a withheld row the viewer is not party to is still left out (the belt);
//   - the bundle's desk page and its receivables go only to finance:approve holders, redacted like every row.
// =============================================================================

import type { TreasuryDb, Row } from './fixtures/treasuryLedgerDb';
import type { LedgerEntry } from '../types';

interface MarkerCall { columns: string; head: boolean; counted?: boolean; after?: [string, number] | null; preds: Array<[string, unknown[]]>; orders: Array<[string, boolean]>; range: [number, number] | null; limit: number | null }
type DbErr = { code: string; message: string };

const h = vi.hoisted(() => {
    const state = {
        db: null as unknown as import('./fixtures/treasuryLedgerDb').TreasuryDb,
        markers: [] as Array<{ operation_id: string; marker_id: number }>,
        markerCalls: [] as MarkerCall[],
        markerFail: null as null | ((c: MarkerCall) => DbErr | null),
        markerMaxRows: 1000,
        ctx: null as unknown,
        user: null as unknown,
        spine: { claim: null as unknown, withdrawn: null as unknown },
        markersBuilder: null as unknown as () => unknown,
    };
    const COLS = new Set(['operation_id', 'marker_id']);
    // operation_limiting_markers as PostgREST serves it: known columns only (42703 otherwise), head
    // counts exact, every row-returning read cut at max-rows below whatever it asked for.
    state.markersBuilder = () => {
        const call: MarkerCall = { columns: '', head: false, preds: [], orders: [], range: null, limit: null };
        const settle = () => {
            state.markerCalls.push(call);
            const injected = state.markerFail?.(call);
            if (injected) return { data: null, count: null, error: injected };
            const cols = call.columns.split(',').map((c) => c.trim()).filter(Boolean);
            for (const c of [...cols, ...call.preds.map(([p]) => p), ...call.orders.map(([o]) => o)]) {
                if (!COLS.has(c)) return { data: null, count: null, error: { code: '42703', message: `column ${c} does not exist` } };
            }
            let rows = state.markers.filter((r) => call.preds.every(([c, vals]) => vals.map(String).includes(String((r as Record<string, unknown>)[c]))));
            if (call.head) return { data: null, count: rows.length, error: null };
            const count = call.counted ? rows.length : null;
            // The keyset (16.0.6): strictly after the last (operation, marker) read.
            const after = call.after;
            if (after) rows = rows.filter((r) => r.operation_id > after[0] || (r.operation_id === after[0] && r.marker_id > after[1]));
            rows = [...rows].sort((a, b) => {
                for (const [c, asc] of call.orders) {
                    const x = String((a as Record<string, unknown>)[c]).padStart(12, '0');
                    const y = String((b as Record<string, unknown>)[c]).padStart(12, '0');
                    if (x !== y) return (x < y ? -1 : 1) * (asc ? 1 : -1);
                }
                return 0;
            });
            if (call.range) rows = rows.slice(call.range[0], call.range[1] + 1);
            if (call.limit !== null) rows = rows.slice(0, call.limit);
            rows = rows.slice(0, state.markerMaxRows);
            return { data: rows.map((r) => Object.fromEntries(cols.map((c) => [c, (r as Record<string, unknown>)[c]]))), count, error: null };
        };
        const b: Record<string, unknown> = {
            select: (cols: string, o?: { head?: boolean; count?: string }) => { call.columns = cols; call.head = o?.head === true; call.counted = o?.count === 'exact'; return b; },
            in: (col: string, vals: unknown[]) => { call.preds.push([col, vals]); return b; },
            or: (f: string) => {
                const m = /^operation_id\.gt\.([0-9a-f-]+),and\(operation_id\.eq\.\1,marker_id\.gt\.(\d+)\)$/.exec(f);
                if (!m) throw new Error(`markers: an or() this stub does not know: ${f}`);
                call.after = [m[1], Number(m[2])];
                return b;
            },
            eq: (col: string, val: unknown) => { call.preds.push([col, [val]]); return b; },
            order: (col: string, o?: { ascending?: boolean }) => { call.orders.push([col, o?.ascending ?? true]); return b; },
            range: (from: number, to: number) => { call.range = [from, to]; return b; },
            limit: (n: number) => { call.limit = n; return b; },
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(settle()).then(resolve, reject),
        };
        return b;
    };
    return state;
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => {
            if (k === 'channel') return () => ({ httpSend: async () => ({ success: true }) });
            if (k === 'from') return (table: string) => (table === 'operation_limiting_markers' ? h.markersBuilder() : h.db.client.from(table));
            return (h.db.client as unknown as Record<string | symbol, unknown>)[k];
        },
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
// The read router's boot path, as in tests/financeDispatch.test.ts; the ledger itself is REAL.
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: (h.user as { id: number } | null)?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db/ledgerSpine.js', () => ({
    markReceivablePaid: async () => ({ claim: h.spine.claim, existed: false }),
    withdrawReceivable: async () => h.spine.withdrawn,
}));
vi.mock('../lib/db/settlement.js', () => ({
    getSettlementPreview: async () => null,
    settleOperation: async () => null,
    resolvePayoutsOwedIfDone: async () => undefined,
    PAYOUTS_OWED_TYPE: 'finance_payouts_owed',
}));
vi.mock('../lib/db.js', async () => {
    const finances = await import('../lib/db/finances');
    return {
        ...finances,
        isClientCaller: async () => false,
        supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getUserById: async () => h.user,
        resolveActingUser: async (u: any) => u,
        getUserByAuthId: async () => h.user,
        findActiveBan: async () => null,
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        isGovernmentEnabled: async () => false,
        isModuleOn: async () => true,
        getOrgFeatures: async () => ({}),
        createNotification: async () => null,
        broadcastOpChange: async () => undefined,
    };
});

import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
import { RenderableDenial } from '../lib/errors';
const { redactLedgerForViewer, redactLedgerEntryForViewer } = await import('../lib/db/ledgerRedaction');
const { getFinancesOverview, exportLedgerCsv } = await import('../lib/db/finances');
const { financesActions } = await import('../api/actions/finances');
const query = (await import('../api/query')).default;

const ORG = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const OP_SECRET = '11111111-1111-4111-8111-111111111111';   // clearance 5, owned by the settler
const OP_MARKED = '22222222-2222-4222-8222-222222222222';   // clearance 0, limiting marker 77
const OP_OPEN = '33333333-3333-4333-8333-333333333333';     // clearance 0, no marker
const OP_PURGED = '44444444-4444-4444-8444-444444444444';   // deleted: no row, the link was cleared
const OP_FOREIGN = '55555555-5555-4555-8555-555555555555';  // another org's op (never a real link)
const GROUP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const GROUP_PURGED = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const GROUP_MARKED = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const GROUP_OPEN = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const GROUP_FOREIGN = 'abababab-abab-4bab-8bab-abababababab';

const SETTLER = 3;
const APPROVER = 4;
const ANDER = 10;
const BEA = 11;
const COLE = 12;
const MOSS = 20;

type Viewer = { id: number; permissions: string[]; clearanceLevel?: { level: number }; limitingMarkers?: Array<{ id: number }> };
const viewer = (id: number, permissions: string[], level = 0, markers: number[] = []): Viewer =>
    ({ id, permissions, clearanceLevel: { level }, limitingMarkers: markers.map((m) => ({ id: m })) });
/** The Member default: finance:view + operations:view, clearance 0, no markers. */
const MEMBER = viewer(MOSS, ['finance:view', 'operations:view']);
const CLEARED = viewer(21, ['finance:view', 'operations:view'], 5, [77]);
const OPS_MANAGER = viewer(22, ['finance:view', 'operations:manage']);
const OWNER = viewer(SETTLER, ['finance:view', 'finance:manage', 'operations:view']);
const DESK = viewer(APPROVER, ['finance:view', 'finance:approve']);
const PAYEE = viewer(ANDER, ['finance:view', 'operations:view']);
const NO_OPS_VIEW = viewer(23, ['finance:view'], 5, [77]);

const settled = (over: Row): Row => ledgerRow({
    organization_id: ORG, account_id: 1, source: 'operation', source_id: OP_SECRET, operation_uuid: OP_SECRET,
    transfer_group_id: GROUP, created_by_user_id: SETTLER, ...over,
});

let rows: Record<string, Row>;

function world(): TreasuryDb {
    rows = {
        earn: settled({ entry_type: 'deposit', amount: 3_420_000, status: 'confirmed', category: 'op_earnings', approved_by_user_id: SETTLER, approved_at: '2026-09-20T10:00:00.000Z' }),
        cost: settled({ entry_type: 'withdrawal', amount: -250_000, status: 'confirmed', category: 'repairs', approved_by_user_id: SETTLER, approved_at: '2026-09-20T10:00:00.000Z' }),
        payA: settled({ entry_type: 'payout', amount: -271_818, status: 'pending', category: 'payout', counterparty_user_id: ANDER }),
        payB: settled({ entry_type: 'payout', amount: -271_818, status: 'reversed', category: 'payout', counterparty_user_id: BEA, approved_by_user_id: APPROVER, approved_at: '2026-09-21T10:00:00.000Z' }),
        guest: settled({ entry_type: 'payout', amount: -271_818, status: 'pending', category: 'payout', counterparty_text: 'Vex Tamber (allied guest)' }),
        purged: settled({ entry_type: 'payout', amount: -5_000, status: 'pending', category: 'payout', source_id: OP_PURGED, operation_uuid: null, transfer_group_id: GROUP_PURGED, counterparty_user_id: ANDER }),
        marked: settled({ entry_type: 'payout', amount: -700, status: 'pending', category: 'payout', source_id: OP_MARKED, operation_uuid: OP_MARKED, transfer_group_id: GROUP_MARKED, counterparty_user_id: BEA }),
        open: settled({ entry_type: 'payout', amount: -900, status: 'pending', category: 'payout', source_id: OP_OPEN, operation_uuid: OP_OPEN, transfer_group_id: GROUP_OPEN, counterparty_user_id: COLE }),
        foreign: settled({ entry_type: 'payout', amount: -10, status: 'pending', category: 'payout', source_id: OP_FOREIGN, operation_uuid: OP_FOREIGN, transfer_group_id: GROUP_FOREIGN, counterparty_user_id: BEA }),
        hand: ledgerRow({ organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 5_000, status: 'pending', memo: 'DEP-MOSS', counterparty_user_id: MOSS, created_by_user_id: MOSS }),
    };
    rows.corrB = ledgerRow({
        organization_id: ORG, account_id: 1, entry_type: 'adjustment', amount: 271_818, status: 'confirmed', category: 'correction',
        source: 'operation', source_id: OP_SECRET, operation_uuid: OP_SECRET, related_entry_id: rows.payB.id,
        counterparty_user_id: BEA, notes: '[reversal] Bea Quill was paid by hand', created_by_user_id: APPROVER, approved_by_user_id: APPROVER,
    });
    return makeTreasuryDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: { finances: { enabled: true } } }],
        users: [
            [SETTLER, 'Sato Renn'], [APPROVER, 'Ivers Mol'], [ANDER, 'Ander Voss'], [BEA, 'Bea Quill'], [COLE, 'Cole Dray'], [MOSS, 'Moss Pell'],
        ].map(([id, name]) => ({ id, organization_id: ORG, name, avatar_url: null, rsi_handle: `h${id}`, deleted_at: null })),
        operations: [
            { id: OP_SECRET, organization_id: ORG, owner_id: SETTLER, clearance_level: 5, name: 'Night Lantern' },
            { id: OP_MARKED, organization_id: ORG, owner_id: SETTLER, clearance_level: 0, name: 'Quiet Reef' },
            { id: OP_OPEN, organization_id: ORG, owner_id: SETTLER, clearance_level: 0, name: 'Open Haul' },
            { id: OP_FOREIGN, organization_id: OTHER, owner_id: 99, clearance_level: 0, name: 'Their Op' },
        ],
        treasury_accounts: [{ id: 1, organization_id: ORG, name: 'General', type: 'general', balance_cached: 9_000_000, is_active: true }],
        treasury_ledger_entries: Object.values(rows),
    });
}

beforeEach(() => {
    h.db = world();
    h.markers = [{ operation_id: OP_MARKED, marker_id: 77 }];
    h.markerCalls = [];
    h.markerFail = null;
    h.markerMaxRows = 1000;
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    h.user = null;
    h.spine = { claim: null, withdrawn: null };
});

// ── what "withheld" means, checked on every path ────────────────────────────

/** Everything that names the hidden ops' crews, links and batches. None may appear for a withholding viewer. */
const SECRETS = [OP_SECRET, OP_MARKED, OP_PURGED, OP_FOREIGN, GROUP, GROUP_PURGED, GROUP_MARKED, GROUP_FOREIGN,
    'Ander Voss', 'Bea Quill', 'Vex Tamber', 'allied guest', 'paid by hand', 'h10', 'h11'];

function expectNothingHidden(payload: unknown): void {
    const text = JSON.stringify(payload);
    for (const s of SECRETS) expect(text, `the response carries "${s}"`).not.toContain(s);
}

function expectWithheld(e: LedgerEntry | undefined, source = 'operation'): void {
    expect(e, 'row missing').toBeDefined();
    const row = e as LedgerEntry;
    expect(row.operationWithheld).toBe(true);
    expect(row.operationUuid).toBeNull();
    expect(row.sourceId).toBeNull();
    expect(row.transferGroupId).toBeNull();
    expect(row.counterpartyUserId).toBeNull();
    expect(row.counterpartyText).toBeNull();
    expect(row).not.toHaveProperty('counterparty');
    expect(row.memo).toBeNull();
    expect(row.notes).toBeNull();
    // What stays: the books still add up.
    expect(row.source).toBe(source);
    expect(typeof row.amount).toBe('number');
    expect(row.accountId).toBe(1);
    expect(row.createdAt).toEqual(expect.any(String));
}

const byId = (list: LedgerEntry[], key: string) => list.find((e) => e.id === rows[key].id);
const HIDDEN_FOR_MEMBER = ['earn', 'cost', 'payA', 'payB', 'guest', 'purged', 'marked', 'foreign', 'corrB'];

function expectMemberView(list: LedgerEntry[]): void {
    for (const k of HIDDEN_FOR_MEMBER) expectWithheld(byId(list, k));
    // An op the member may see, and a hand-written entry, are untouched.
    expect(byId(list, 'open')).toMatchObject({ operationUuid: OP_OPEN, sourceId: OP_OPEN, transferGroupId: GROUP_OPEN, counterpartyUserId: COLE });
    expect(byId(list, 'open')?.operationWithheld).toBeUndefined();
    expect(byId(list, 'hand')).toMatchObject({ memo: 'DEP-MOSS', counterpartyUserId: MOSS });
    // Amounts and categories are kept, so the books still add up.
    expect(byId(list, 'earn')).toMatchObject({ amount: 3_420_000, category: 'op_earnings', status: 'confirmed', entryType: 'deposit' });
    expect(byId(list, 'payA')).toMatchObject({ amount: -271_818, category: 'payout', status: 'pending', entryType: 'payout' });
    expectNothingHidden(list);
}

// ── the read router ─────────────────────────────────────────────────────────

function mockRes() {
    const res: Record<string, unknown> & { statusCode: number; body: unknown } = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { (res.headers as Record<string, unknown>)[k] = v; return res; };
    res.getHeader = (k: string) => (res.headers as Record<string, unknown>)[k];
    return res;
}
async function read(as: Viewer, q: Record<string, string>) {
    h.user = { ...as, organizationId: ORG, auth_user_id: `auth-${as.id}`, role: 'Member', tokensValidFrom: null };
    const res = mockRes();
    await query({ method: 'GET', query: { target: 'state', ...q }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    return res.body as Record<string, unknown>;
}

const act = (name: string) => (financesActions as unknown as Record<string, (p: unknown) => Promise<unknown>>)[name];
const run = (name: string, as: Viewer, payload: Record<string, unknown> = {}) =>
    act(name)({ organizationId: ORG, userId: as.id, user: as, ...payload });

// ---------------------------------------------------------------------------
describe('a clearance-0 finance:view member, on every path', () => {
    it('the finances bundle: the ledger and the overview’s recent entries are withheld; no desk page, no receivables, no ready list', async () => {
        const body = await read(MEMBER, { subset: 'finances' });
        expectMemberView(body.treasuryLedger as LedgerEntry[]);
        const recent = (body.financesOverview as { recentEntries: LedgerEntry[] }).recentEntries;
        expect(recent).toHaveLength(10);
        for (const e of recent) if (e.id !== rows.open.id && e.id !== rows.hand.id) expectWithheld(e);
        expect(body.treasuryPending).toBeNull();
        // The receivables are the desk's and the ready list the treasurer's: null for a reader who is neither.
        expect(body.treasuryReceivables).toBeNull();
        expect(body.treasuryReadyOps).toBeNull();
        expect(h.db.reads('treasury_ledger_entries').some((c) => c.preds.some((p) => p.col === 'status' && p.val === 'receivable'))).toBe(false);
        expectNothingHidden(body);
    });

    it('the finances_overview subset', async () => {
        const body = await read(MEMBER, { subset: 'finances_overview' });
        const recent = (body.financesOverview as { recentEntries: LedgerEntry[] }).recentEntries;
        expect(recent.length).toBeGreaterThan(0);
        for (const e of recent) if (e.id !== rows.open.id && e.id !== rows.hand.id) expectWithheld(e);
        expectNothingHidden(body);
    });

    it.each(['payA', 'guest', 'corrB', 'purged', 'earn'])('the by-id detail patch of %s comes back withheld, never null', async (key) => {
        const body = await read(MEMBER, { subset: 'finance_ledger_detail', id: String(rows[key].id) });
        expectWithheld(body as unknown as LedgerEntry);
        expectNothingHidden(body);
    });

    it('finance:list_ledger', async () => {
        const list = await run('finance:list_ledger', MEMBER) as LedgerEntry[];
        expect(list).toHaveLength(Object.keys(rows).length);
        expectMemberView(list);
    });

    it('finance:get_entry', async () => {
        const entry = await run('finance:get_entry', MEMBER, { entryId: rows.payA.id }) as LedgerEntry;
        expectWithheld(entry);
        expectNothingHidden(entry);
        expect(await run('finance:get_entry', MEMBER, { entryId: '99999999-9999-4999-8999-999999999999' })).toBeNull();
    });

    it('finance:get_overview', async () => {
        const o = await run('finance:get_overview', MEMBER) as { recentEntries: LedgerEntry[] };
        for (const e of o.recentEntries) if (e.id !== rows.open.id && e.id !== rows.hand.id) expectWithheld(e);
        expectNothingHidden(o);
    });

    it('finance:export_csv: the file carries none of the withheld fields; amounts and categories stay', async () => {
        const { csv } = await run('finance:export_csv', MEMBER) as { csv: string };
        const lines = csv.split(/\r?\n/).filter(Boolean).map((l) => l.split(',').map((c) => c.replace(/^"|"$/g, '')));
        const withheld = lines.filter((r) => r[14] === 'operation' && r[15] === '');
        expect(withheld).toHaveLength(HIDDEN_FOR_MEMBER.length);
        for (const r of withheld) {
            expect(r[6], 'counterparty_name').toBe('');
            expect(r[7], 'counterparty_text').toBe('');
            expect(r[11], 'notes').toBe('');
            expect(r[16], 'operation_uuid').toBe('');
            expect(r[17], 'transfer_group_id').toBe('');
        }
        expect(lines.find((r) => r[12] === rows.earn.id)?.slice(2, 5)).toEqual(['deposit', '3420000', 'confirmed']);
        expect(lines.find((r) => r[12] === rows.earn.id)?.[13]).toBe('op_earnings');
        for (const s of SECRETS) expect(csv, s).not.toContain(s);
        expect(csv).toContain(OP_OPEN);
    });

    it('mark paid and withdraw answer through the same pass', async () => {
        const mapped = (await import('../lib/db/mappers')).toLedgerEntry;
        const receivable = mapped({ ...ledgerRow({ organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 800, status: 'rejected', source: 'fleet', source_id: 'repair:1', operation_uuid: OP_SECRET, counterparty_user_id: BEA }) } as never);
        h.spine.withdrawn = receivable;
        h.spine.claim = receivable;
        const manager = viewer(24, ['finance:view', 'finance:manage', 'operations:view']);
        expectWithheld(await run('finance:withdraw_receivable', manager, { receivableId: receivable.id, reason: 'gone' }) as LedgerEntry, 'fleet');
        const paid = await run('finance:mark_receivable_paid', manager, { receivableId: receivable.id }) as { claim: LedgerEntry; existed: boolean };
        expectWithheld(paid.claim, 'fleet');
        expect(paid.existed).toBe(false);
    });
});

// ---------------------------------------------------------------------------
describe('who keeps what', () => {
    const all = async (as: Viewer) => redactLedgerForViewer(ORG, (await run('finance:list_ledger', DESK)) as LedgerEntry[], as);

    it('a finance:approve holder (the desk pays people in-game) gets every row unchanged, with no visibility read', async () => {
        const list = await run('finance:list_ledger', DESK) as LedgerEntry[];
        expect(list.every((e) => e.operationWithheld === undefined)).toBe(true);
        expect(byId(list, 'payA')).toMatchObject({ counterpartyUserId: ANDER, operationUuid: OP_SECRET, transferGroupId: GROUP });
        expect(byId(list, 'payA')?.counterparty?.name).toBe('Ander Voss');
        expect(byId(list, 'guest')?.counterpartyText).toBe('Vex Tamber (allied guest)');
        expect(h.db.reads('operations')).toEqual([]);
        expect(h.markerCalls).toEqual([]);
    });

    it('the desk page rides the bundle for a finance:approve holder, unredacted', async () => {
        const body = await read(DESK, { subset: 'finances' });
        const page = body.treasuryPending as { entries: LedgerEntry[]; total: number };
        expect(page.total).toBe(Object.values(rows).filter((r) => r.status === 'pending').length);
        expect(page.entries.find((e) => e.id === rows.payA.id)?.counterpartyUserId).toBe(ANDER);
        // The receivables ride with the desk page, with their exact total (the desk is exempt from the redaction).
        const recv = body.treasuryReceivables as { entries: LedgerEntry[]; total: number };
        expect(recv.total).toBe(Object.values(rows).filter((r) => r.status === 'receivable').length);
        expect(recv.entries.every((e) => e.status === 'receivable' && e.operationWithheld === undefined)).toBe(true);
    });

    it('a cleared member holding the marker sees every op of the org, but not another org’s nor a purged one', async () => {
        const list = await all(CLEARED);
        for (const k of ['earn', 'cost', 'payA', 'payB', 'guest', 'marked', 'open', 'corrB']) expect(byId(list, k)?.operationWithheld, k).toBeUndefined();
        expect(byId(list, 'payA')?.counterparty?.name).toBe('Ander Voss');
        expectWithheld(byId(list, 'purged'));
        expectWithheld(byId(list, 'foreign'));
    });

    it('clearance without the marker: the marked op is withheld, the classified one is not', async () => {
        const list = await all(viewer(25, ['finance:view', 'operations:view'], 5));
        expectWithheld(byId(list, 'marked'));
        expect(byId(list, 'payA')?.operationWithheld).toBeUndefined();
    });

    it('an operations:manage holder sees every live op of the org, whatever their clearance', async () => {
        const list = await all(OPS_MANAGER);
        for (const k of ['earn', 'payA', 'guest', 'marked', 'open']) expect(byId(list, k)?.operationWithheld, k).toBeUndefined();
        expectWithheld(byId(list, 'purged'));
        expectWithheld(byId(list, 'foreign'));
    });

    it("the op's owner sees their own op", async () => {
        const list = await all(OWNER);
        expect(byId(list, 'payA')?.operationWithheld).toBeUndefined();
        expect(byId(list, 'payA')?.counterpartyUserId).toBe(ANDER);
    });

    it('without operations:view nothing of any operation is shown, whatever the clearance', async () => {
        const list = await all(NO_OPS_VIEW);
        for (const k of [...HIDDEN_FOR_MEMBER, 'open']) expectWithheld(byId(list, k));
        expect(byId(list, 'hand')?.operationWithheld).toBeUndefined();
    });

    it('the payee keeps their OWN row: its counterparty stays, its op link and batch id go', async () => {
        const list = await all(PAYEE);
        for (const k of ['payA', 'purged']) {
            const own = byId(list, k);
            expect(own).toMatchObject({ operationWithheld: true, operationUuid: null, sourceId: null, transferGroupId: null, counterpartyUserId: ANDER });
            expect(own?.counterparty?.name).toBe('Ander Voss');
        }
        // Everyone else's rows on the same op are withheld as for any member.
        for (const k of ['payB', 'guest', 'corrB', 'marked']) expectWithheld(byId(list, k));
    });

    it("A withheld row loses the desk's paid-by-hand flag (the payee's own included); a row the viewer may see keeps it", async () => {
        const flagged = ((await run('finance:list_ledger', DESK)) as LedgerEntry[]).map((e) => (e.entryType === 'payout' ? { ...e, paidByHand: true } : e));
        for (const as of [NO_OPS_VIEW, PAYEE]) {
            const list = await redactLedgerForViewer(ORG, flagged, as);
            const withheld = list.filter((e) => e.entryType === 'payout' && e.operationWithheld);
            expect(withheld.length).toBeGreaterThan(0);
            expect(withheld.filter((e) => 'paidByHand' in e)).toEqual([]);
        }
        expect(byId(await redactLedgerForViewer(ORG, flagged, CLEARED), 'payA')?.paidByHand).toBe(true);
    });
});

// ---------------------------------------------------------------------------
describe('fail closed', () => {
    const list = async (as: Viewer) => redactLedgerForViewer(ORG, (await run('finance:list_ledger', DESK)) as LedgerEntry[], as);

    it('the operations read fails: every op row is withheld, even for a cleared member', async () => {
        h.db.fail = (c) => (c.table === 'operations' ? { code: '57014', message: 'timeout' } : null);
        const out = await list(CLEARED);
        for (const k of [...HIDDEN_FOR_MEMBER, 'open']) expectWithheld(byId(out, k));
        expect(byId(out, 'hand')?.operationWithheld).toBeUndefined();
    });

    it('the marker read fails: never read as "no markers"', async () => {
        h.markerFail = () => ({ code: '57014', message: 'timeout' });
        const out = await list(viewer(26, ['finance:view', 'operations:view'], 5));
        for (const k of ['marked', 'payA', 'open']) expectWithheld(byId(out, k));
    });

    it('the marker read fails for a member who could not see the op anyway: still withheld', async () => {
        h.markerFail = () => ({ code: '57014', message: 'timeout' });
        const out = await list(MEMBER);
        for (const k of HIDDEN_FOR_MEMBER) expectWithheld(byId(out, k));
    });

    it('more markers than the read may hold: the whole chunk is withheld', async () => {
        h.markers = Array.from({ length: 2001 }, (_, i) => ({ operation_id: OP_MARKED, marker_id: 1000 + i }));
        const out = await list(CLEARED);
        for (const k of ['payA', 'open', 'marked']) expectWithheld(byId(out, k));
    });

    it('a server row cap below the marker count still reads every marker (never a partial list)', async () => {
        h.markers = [{ operation_id: OP_MARKED, marker_id: 77 }, { operation_id: OP_MARKED, marker_id: 78 }];
        h.markerMaxRows = 1;
        const out = await list(CLEARED);
        expectWithheld(byId(out, 'marked'));
        expect(byId(out, 'payA')?.operationWithheld).toBeUndefined();
    });

    it('no viewer, no rows: the pass refuses rather than answer unfiltered', async () => {
        const rowsNow = await run('finance:list_ledger', DESK) as LedgerEntry[];
        await expect(redactLedgerForViewer(ORG, rowsNow, undefined as never)).rejects.toThrow('the viewer is required');
        await expect(redactLedgerForViewer(ORG, [], { id: undefined } as never)).rejects.toThrow('the viewer is required');
        await expect(redactLedgerEntryForViewer(ORG, null, undefined as never)).rejects.toThrow('the viewer is required');
        await expect(redactLedgerForViewer('', rowsNow, MEMBER)).rejects.toThrow('organizationId is required');
        await expect(getFinancesOverview(ORG, undefined as never)).rejects.toThrow('the viewer is required');
        await expect(exportLedgerCsv(ORG, undefined as never)).rejects.toThrow('the viewer is required');
        await expect(run('finance:list_ledger', { id: undefined } as never)).rejects.toThrow('the viewer is required');
    });

    it('the op reads are org-scoped and capped, in chunks of at most 100 ids', async () => {
        const many = Array.from({ length: 150 }, (_, i) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`);
        const toMap = (await import('../lib/db/mappers')).toLedgerEntry;
        const entries = many.map((op) => toMap(settled({ entry_type: 'payout', amount: -1, status: 'pending', category: 'payout', source_id: op, operation_uuid: op, transfer_group_id: null }) as never));
        const out = await redactLedgerForViewer(ORG, entries, MEMBER);
        expect(out.every((e) => e.operationWithheld === true)).toBe(true);
        const opReads = h.db.reads('operations');
        expect(opReads).toHaveLength(2);
        for (const c of opReads) {
            expect(c.preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
            const ids = c.preds.find((p) => p.op === 'in')?.val as unknown[];
            expect(ids.length).toBeLessThanOrEqual(100);
            expect(c.limit).toBe(ids.length);
        }
    });
});

// ---------------------------------------------------------------------------
describe('a counterparty filter', () => {
    // The page would be cut from rows the member may not see before any could be dropped, so the
    // filter may name only the viewer outside the desk (tests/financeLedgerFilterOracle.test.ts has
    // the oracle pairs). Refused whoever is named, before any read.
    it.each([['Bea (paid by hidden ops)', BEA], ['Cole (paid by a visible op)', COLE]])('a member filtering on %s is refused before any read', async (_label, who) => {
        for (const action of ['finance:list_ledger', 'finance:export_csv']) {
            const err = await run(action, MEMBER, { counterpartyUserId: who }).catch((e: unknown) => e);
            expect(err, action).toBeInstanceOf(RenderableDenial);
            expect(err).toMatchObject({ clientCode: 'LEDGER_FILTER_OWN_ONLY', httpStatus: 403, message: 'You can only filter the ledger to entries that name you.' });
        }
        expect(h.db.reads('treasury_ledger_entries')).toEqual([]);
    });

    it('the belt: under the filter the pass still drops a withheld row the viewer is not party to, and keeps a visible one', async () => {
        const bea = await run('finance:list_ledger', DESK, { counterpartyUserId: BEA }) as LedgerEntry[];
        expect(await redactLedgerForViewer(ORG, bea, MEMBER, { counterpartyFiltered: true })).toEqual([]);
        const cole = await run('finance:list_ledger', DESK, { counterpartyUserId: COLE }) as LedgerEntry[];
        expect((await redactLedgerForViewer(ORG, cole, MEMBER, { counterpartyFiltered: true })).map((e) => e.id)).toEqual([rows.open.id]);
        // Unfiltered, the same withheld rows come back (stripped), not dropped.
        expect((await redactLedgerForViewer(ORG, bea, MEMBER)).every((e) => e.operationWithheld === true)).toBe(true);
    });

    it("the payee filtering on themselves keeps their own withheld rows", async () => {
        const list = await run('finance:list_ledger', PAYEE, { counterpartyUserId: ANDER }) as LedgerEntry[];
        expect(list.map((e) => e.id).sort()).toEqual([rows.payA.id, rows.purged.id].sort());
        expect(list.every((e) => e.operationWithheld === true && e.counterpartyUserId === ANDER)).toBe(true);
    });

    it('the desk filtering on Bea sees every row that names her', async () => {
        const list = await run('finance:list_ledger', DESK, { counterpartyUserId: BEA }) as LedgerEntry[];
        expect(list.map((e) => e.id).sort()).toEqual([rows.payB.id, rows.marked.id, rows.foreign.id, rows.corrB.id].sort());
    });
});
