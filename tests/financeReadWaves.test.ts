// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The 16.0.6 performance pass: what the treasury reads cost, measured. The REAL readers (lib/db/financesBundle.ts,
// financePosition.ts, financeStatements.ts, ledgerRedaction.ts) over the treasury row store (tests/fixtures/treasuryLedgerDb.ts),
// every statement held at a gate (tests/helpers/statementWaves.ts): what is in flight is answered together, so a wave is one
// round trip. Each case counts the statements, the waves and the answer's bytes, and pins the answer itself.
//
//   - the bundle reads the accounts, the ledger and the overview's figures once, in one wave, and redacts once;
//   - the overview built from the bundle's reads equals the overview read alone;
//   - finances_overview reads in one wave, then the redaction;
//   - visibleOperationIds: its chunks together through one door, at most VISIBILITY_READS_MOST statements in flight;
//     the markers and the draft roster of a chunk together; the markers in one statement (its count on the first page);
//   - finance_my for a finance:view holder starts with the preset read, never after it;
//   - finance_checks: the accounts and what waits on the desk in the first wave, each in one statement.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/treasuryLedgerDb').TreasuryDb,
    rpc: {} as Record<string, (args: Record<string, unknown>) => { data: unknown; error: unknown }>,
    markers: [] as Array<{ operation_id: string; marker_id: number }>,
    inFlight: 0,
    most: 0,
    /** What PostgREST sent back (each answer's rows, as JSON): the egress the owner pays for. */
    dbBytes: 0,
    /** The Member set's read of the ledger: holds finance:view, does not, or the read fails. */
    sets: 'not' as 'reads' | 'not' | 'fail',
    /** A table whose rows come back with no count (a Content-Range PostgREST did not send): never read as the rows' length. */
    dropCount: null as string | null,
}));

/** The markers as PostgREST answers them: an exact count when asked, the rows in (operation_id, marker_id) order. */
function markersBuilder() {
    let head = false;
    let counted = false;
    let ids: string[] | null = null;
    let take = Infinity;
    let after: [string, number] | null = null;
    const b: Record<string, unknown> = {
        select: (_c: string, o?: { head?: boolean; count?: string }) => { head = o?.head === true; counted = o?.count === 'exact'; return b; },
        in: (_col: string, v: string[]) => { ids = v; return b; },
        eq: () => b, order: () => b,
        or: (f: string) => {
            const m = /^operation_id\.gt\.([0-9a-f-]+),and\(operation_id\.eq\.[0-9a-f-]+,marker_id\.gt\.(\d+)\)$/.exec(f);
            if (!m) throw new Error(`markers: an or() this stub does not know: ${f}`);
            after = [m[1], Number(m[2])];
            return b;
        },
        range: (from: number, to: number) => { take = to - from + 1; (b as { _from?: number })._from = from; return b; },
        limit: (n: number) => { take = n; return b; },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
            const all = h.markers
                .filter((m) => ids === null || ids.includes(m.operation_id))
                .sort((x, y) => (x.operation_id < y.operation_id ? -1 : x.operation_id > y.operation_id ? 1 : x.marker_id - y.marker_id));
            const past = after === null ? all : all.filter((m) => m.operation_id > (after as [string, number])[0]
                || (m.operation_id === (after as [string, number])[0] && m.marker_id > (after as [string, number])[1]));
            const from = (b as { _from?: number })._from ?? 0;
            const rows = past.slice(from, from + take);
            return Promise.resolve(head ? { data: null, count: all.length, error: null } : { data: rows, count: counted ? all.length : null, error: null }).then(res, rej);
        },
    };
    return b;
}

vi.mock('../lib/supabaseServer.js', async () => {
    const { heldFrom } = await import('./helpers/statementWaves');
    /** Count what is in flight at once (one answer's statements), the most seen. */
    const counted = <T>(p: PromiseLike<T>): Promise<T> => {
        h.inFlight++;
        h.most = Math.max(h.most, h.inFlight);
        return Promise.resolve(p).then((v) => {
            const data = v && typeof v === 'object' ? (v as { data?: unknown }).data : undefined;
            if (data !== undefined && data !== null) h.dbBytes += JSON.stringify(data).length;
            return v;
        }).finally(() => { h.inFlight--; });
    };
    const from = heldFrom((table: string) => (table === 'operation_limiting_markers' ? markersBuilder() : h.db.client.from(table)));
    /** The answer as it came, or (h.dropCount names its table) with its rows and no count. */
    const countDropped = (table: string | null) => (v: unknown): unknown => (
        table !== null && h.dropCount === table && v && typeof v === 'object' && (v as { data?: unknown }).data != null
            ? { ...(v as object), count: null }
            : v);
    const track = (b: unknown, table: string | null = null): unknown => new Proxy(b as object, {
        get(target, prop) {
            const v = (target as Record<string | symbol, unknown>)[prop];
            if (prop === 'then') return (f: (x: unknown) => unknown, r?: (e: unknown) => unknown) => counted({ then: (v as (a: unknown, b?: unknown) => Promise<unknown>).bind(target) } as PromiseLike<unknown>).then(countDropped(table)).then(f, r);
            return typeof v === 'function' ? (...a: unknown[]) => { const out = (v as (...x: unknown[]) => unknown).apply(target, a); return out && typeof out === 'object' ? track(out, table) : out; } : v;
        },
    });
    return {
        supabase: new Proxy({}, {
            get: (_t, k) => {
                if (k === 'from') return (table: string) => track(from(table), table);
                if (k === 'rpc') {
                    return (fn: string, args: Record<string, unknown>, opts?: { count?: string }) => track(heldFrom(() => (h.rpc[fn]
                        ? Promise.resolve(h.rpc[fn](args))
                        : h.db.client.rpc(fn, args, opts)))(`rpc:${fn}`));
                }
                return (h.db.client as unknown as Record<string | symbol, unknown>)[k];
            },
        }),
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
    };
});
vi.mock('../lib/db/common.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    // The Member set and the module switch are read through the gate too (one statement each), so the waves show them.
    getSystemRoles: async () => { await heldRead('roles'); return { member: { id: 2 }, client: { id: 9 } }; },
    isModuleOn: async () => { await heldRead('organizations'); return true; },
}));
vi.mock('../lib/db/permissionHolders.js', () => ({
    usersHoldingPermission: async () => { await heldRead('role_permissions'); return { count: 3, saturated: false, userIds: [] }; },
    rolesHoldingPermission: async () => {
        await heldRead('role_permissions');
        if (h.sets === 'fail') throw new Error('the sets could not be read');
        return { roleIds: h.sets === 'reads' ? [2, 3] : [3], saturated: false };
    },
}));

import { heldFrom, inWaves } from './helpers/statementWaves';
import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
import type { TreasuryDb, Row } from './fixtures/treasuryLedgerDb';

/** One statement through the gate that answers nothing (a cached or mocked read the waves should still show). */
const heldRead = (table: string): Promise<unknown> => heldFrom(() => Promise.resolve({ data: null, error: null }))(table) as Promise<unknown>;

const B = await import('../lib/db/financesBundle');
const F = await import('../lib/db/finances');
const P = await import('../lib/db/financePosition');
const S = await import('../lib/db/financeStatements');
const R = await import('../lib/db/ledgerRedaction');
const { SEQUENCED } = await import('../lib/db/readPace');

const ORG = '00000000-0000-4000-8000-000000000001';
const opId = (n: number): string => `0000${String(n).padStart(4, '0')}-0000-4000-8000-000000000000`;
const SECRET = 5; // ops whose number is a multiple of SECRET sit above the member's clearance
const DRAFT = 7;  // and of DRAFT are drafts

type Viewer = { id: number; roleId: number; permissions: string[]; clearanceLevel: { level: number }; limitingMarkers: Array<{ id: number }> };
const MEMBER: Viewer = { id: 20, roleId: 2, permissions: ['finance:view', 'operations:view'], clearanceLevel: { level: 0 }, limitingMarkers: [] };
const DESK: Viewer = { id: 4, roleId: 3, permissions: ['finance:view', 'finance:approve', 'operations:view'], clearanceLevel: { level: 0 }, limitingMarkers: [] };

const T0 = Date.UTC(2026, 8, 1, 0, 0, 0);
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();

/** 3 accounts; 400 ledger rows, half naming one of 150 operations (so two chunks of 100); markers on every third op. */
function world(): TreasuryDb {
    const ops: Row[] = Array.from({ length: 150 }, (_, i) => ({
        id: opId(i + 1), organization_id: ORG, owner_id: 3, clearance_level: (i + 1) % SECRET === 0 ? 5 : 0,
        status: (i + 1) % DRAFT === 0 ? 'Planning' : 'Completed', name: `Op ${i + 1}`,
    }));
    const rows: Row[] = Array.from({ length: 400 }, (_, i) => ledgerRow({
        organization_id: ORG, account_id: 1 + (i % 3), entry_type: i % 2 ? 'payout' : 'deposit',
        amount: i % 2 ? -(1_000 + i) : 1_000 + i, status: i % 5 === 0 ? 'pending' : 'confirmed', category: i % 2 ? 'payout' : 'dues_gifts',
        memo: `Line ${i}`, counterparty_user_id: 10 + (i % 15), created_by_user_id: 3,
        ...(i % 2 ? { source: 'operation', source_id: opId(1 + (i % 150)), operation_uuid: opId(1 + (i % 150)) } : {}),
        created_at: at(i), updated_at: at(i), approved_at: i % 5 === 0 ? null : at(i),
    }));
    return makeTreasuryDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'lyrar-ops', features: { finances: { enabled: true }, operations: { enabled: true } } }],
        users: [3, 4, 20, ...Array.from({ length: 15 }, (_, i) => 10 + i)].map((id) => ({
            id, organization_id: ORG, name: `Member ${id}`, avatar_url: null, rsi_handle: `h${id}`, deleted_at: null, role_id: 2,
        })),
        operations: ops,
        operation_participants: [],
        treasury_accounts: [1, 2, 3].map((id) => ({
            id, organization_id: ORG, name: `Account ${id}`, type: 'general', game_handle: id === 1 ? 'Lyrar_Ops' : null,
            balance_cached: 100_000, is_active: true, created_at: at(-10 + id), updated_at: at(0),
        })),
        treasury_ledger_entries: rows,
        treasury_statements: [],
    });
}

const STATS = () => ({ data: [{ pending_deposits_count: 40, pending_deposits_amount: 50_000, pending_withdrawals_count: 40, pending_withdrawals_amount: 60_000, thirty_day_net: 99 }], error: null });

beforeEach(() => {
    h.db = world();
    h.rpc = { finance_overview_stats: STATS };
    h.markers = Array.from({ length: 50 }, (_, i) => ({ operation_id: opId(3 * (i + 1)), marker_id: 7 }));
    h.inFlight = 0;
    h.most = 0;
    h.sets = 'not';
    h.dropCount = null;
});

interface Measured<T> { answer: T; waves: string[][]; statements: number; bytes: number; dbBytes: number; most: number }
async function measure<T>(label: string, run: () => Promise<T>): Promise<Measured<T>> {
    h.most = 0;
    h.dbBytes = 0;
    const { answer, waves } = await inWaves(run);
    const dbBytes = h.dbBytes;
    const out = { answer, waves, statements: waves.reduce((n, w) => n + w.length, 0), bytes: JSON.stringify(answer).length, dbBytes, most: h.most };
    // The reading the commit quotes (statements, waves, bytes); the assertions below hold it.
    process.stdout.write(`[perf] ${label}: ${out.statements} statements in ${out.waves.length} waves, ${out.dbBytes} bytes from the database, ${out.bytes} bytes answered, ${out.most} at once\n${waves.map((w, i) => `   w${i + 1}: ${w.join(', ')}`).join("\n")}\n`);
    return out;
}

describe('the finances bundle', () => {
    it('a member: the reads in one wave, then the operations decided once; the answer unchanged', async () => {
        const m = await measure('finances bundle, member', () => B.readFinancesBundle(ORG, MEMBER));
        // Before (e879f09): 13 statements in 11 waves, 177,387 bytes from the database.
        expect([m.statements, m.waves.length]).toEqual([6, 3]);
        expect(m.waves[0]).toEqual(['rpc:finance_overview_stats', 'treasury_accounts', 'treasury_ledger_entries']);
        expect(m.dbBytes).toBeLessThan(177_387 - 9_000);
        expect(m.answer.treasuryLedger).toHaveLength(200);
        expect(m.answer.financesOverview?.recentEntries).toEqual(m.answer.treasuryLedger.slice(0, 10));
        expect(m.answer.financesOverview?.accounts).toEqual(m.answer.treasuryAccounts);
        expect(m.answer.treasuryPending).toBeNull();
        // A hidden operation's row keeps its amount and loses its link and payee.
        const hidden = m.answer.treasuryLedger.find((e) => e.operationWithheld);
        expect(hidden?.operationUuid).toBeNull();
        expect(hidden?.counterpartyUserId).toBeNull();
    });

    it('the desk: exempt from the redaction, its own pages beside the rest', async () => {
        const m = await measure('finances bundle, desk', () => B.readFinancesBundle(ORG, DESK));
        // Before: 9 statements in 3 waves (each desk page counted, then read).
        expect([m.statements, m.waves.length]).toEqual([6, 2]);
        expect(m.answer.treasuryPending?.total).toBe(80);
        expect(m.answer.treasuryLedger.some((e) => e.operationWithheld)).toBe(false);
    });

    it('finances_overview alone', async () => {
        const m = await measure('finances_overview, member', () => F.getFinancesOverview(ORG, MEMBER));
        // Before: 7 statements in 7 waves.
        expect([m.statements, m.waves.length]).toEqual([6, 3]);
        const bundle = await B.readFinancesBundle(ORG, MEMBER);
        expect(m.answer).toEqual(bundle.financesOverview);
    });
});

describe('the other treasury reads', () => {
    it('finance_ledger, the first page', async () => {
        const m = await measure('finance_ledger first page, member', () => P.getLedgerPage(ORG, MEMBER, { limit: 50 }));
        // Before: 6 statements in 6 waves (the page, then its count, then the redaction).
        expect([m.statements, m.waves.length]).toEqual([4, 3]);
        expect(m.answer.kind).toBe('page');
        if (m.answer.kind === 'page') expect(m.answer.page.total).toBe(400);
    });

    it('finance_my, a finance:view holder', async () => {
        const m = await measure('finance_my, member (finance:view)', () => P.getMyMoney(ORG, { ...MEMBER, id: 11 }));
        // Before: 11 statements in 5 waves (the Member set read first, then everything).
        expect([m.statements, m.waves.length]).toEqual([11, 3]);
        expect(m.waves[0]).toContain('treasury_ledger_entries');
        expect(m.answer.entries.state).toBe('ok');
        expect(m.answer.ledgerOpenToMembers).toEqual({ state: 'ok', data: false });
    });

    it('finance_checks', async () => {
        const m = await measure('finance_checks', () => S.getFinanceChecks(ORG));
        // Before: 6 statements in 5 waves.
        expect([m.statements, m.waves.length]).toEqual([4, 2]);
        expect(m.answer.alts.state).toBe('ok');
        if (m.answer.alts.state === 'ok') expect(m.answer.alts.data[0].waiting.entries).toBe(27);
    });

    it('finance_books, a treasurer', async () => {
        const m = await measure('finance_books, treasurer', () => P.getFinanceBooks(ORG, { ...DESK, permissions: [...DESK.permissions, 'finance:manage'] }));
        // Before: 9 statements in 4 waves (the Member set, then the switch, then the counts).
        expect([m.statements, m.waves.length]).toEqual([9, 3]);
        expect(m.answer.memberSet.state).toBe('ok');
        expect(m.answer.holders.view).toEqual({ state: 'ok', data: 3 });
    });

    it('visibleOperationIds over 150 operations', async () => {
        const ids = Array.from({ length: 150 }, (_, i) => opId(i + 1));
        const m = await measure('visibleOperationIds, 150 ops', () => R.visibleOperationIds(ORG, ids, MEMBER));
        // Before: 8 statements in 8 waves (chunk after chunk, the markers counted then read, the roster after them).
        expect([m.statements, m.waves.length]).toEqual([6, 2]);
        expect(m.most).toBeLessThanOrEqual(R.VISIBILITY_READS_MOST);
        // Not above the member's clearance, not a draft they are not on, and every op with a marker withheld.
        const expected = ids.filter((_, i) => (i + 1) % SECRET !== 0 && (i + 1) % DRAFT !== 0 && (i + 1) % 3 !== 0);
        expect([...m.answer].sort()).toEqual(expected.sort());
    });
});

describe('the pace and the parity the early starts rest on', () => {
    it('a search slot (SEQUENCED) reads one statement at a time, to the same answer; a screen at most VISIBILITY_READS_MOST', async () => {
        const ids = Array.from({ length: 150 }, (_, i) => opId(i + 1));
        const screen = await measure('visibleOperationIds, screen', () => R.visibleOperationIds(ORG, ids, MEMBER));
        const search = await measure('visibleOperationIds, SEQUENCED', () => R.visibleOperationIds(ORG, ids, MEMBER, undefined, SEQUENCED));
        expect(search.most).toBe(1);
        expect([...search.answer].sort()).toEqual([...screen.answer].sort());
        // Five chunks through one door: never more than its places in flight.
        const many = Array.from({ length: 500 }, (_, i) => opId(i + 1));
        h.db.tables.operations.push(...Array.from({ length: 350 }, (_, i) => ({ id: opId(151 + i), organization_id: ORG, owner_id: 3, clearance_level: 0, status: 'Completed', name: 'x' })));
        const wide = await measure('visibleOperationIds, 500 ops', () => R.visibleOperationIds(ORG, many, MEMBER));
        expect(wide.most).toBeLessThanOrEqual(R.VISIBILITY_READS_MOST);
        expect(wide.waves.length).toBeLessThan(5);
    });

    it("search:global's ledger kind holds one statement at a time", async () => {
        const m = await measure('searchLedgerRows', () => P.searchLedgerRows(ORG, MEMBER, { text: 'Line', take: 20 }));
        expect(m.most).toBe(1);
        const again = await measure('readLedgerRowsById', () => P.readLedgerRowsById(ORG, MEMBER, m.answer.entries.map((e) => e.id)));
        expect(again.most).toBe(1);
    });

    it('a finance:view holder: the plan getMyMoney starts on is the one readBooksFor answers, whatever the preset reads do', async () => {
        const holder = { ...MEMBER, id: 11 };
        const early = P.booksPlanBeforeRead(holder);
        expect(early).toEqual({ narrow: false, summary: 'no' });
        for (const sets of ['reads', 'not', 'fail'] as const) {
            for (const summary of ['on', 'off', 'fail'] as const) {
                h.sets = sets;
                h.db.tables.settings = summary === 'on' ? [{ organization_id: ORG, key: 'financesConfig', value: { summaryBooks: true } }] : [];
                h.db.fail = (c) => (summary === 'fail' && c.table === 'settings' ? { code: '57014', message: 'timeout' } : null);
                const read = await P.readBooksFor(ORG, holder);
                expect({ narrow: read.narrow, summary: read.summary }, `${sets}/${summary}`).toEqual(early);
                // And the same reader through any set: on the Member set or not.
                const onMember = await P.readBooksFor(ORG, { ...holder, roleId: 2 });
                expect({ narrow: onMember.narrow, summary: onMember.summary }, `${sets}/${summary} on the Member set`).toEqual(early);
            }
        }
        h.db.fail = () => null;
    });

    it('anyone else waits for the read: no plan before it, and the read decides', async () => {
        const reader = { ...MEMBER, id: 11, permissions: ['finance:deposit'] };
        expect(P.booksPlanBeforeRead(reader)).toBeNull();
        h.sets = 'not';
        h.db.tables.settings = [{ organization_id: ORG, key: 'financesConfig', value: { summaryBooks: true } }];
        expect(await P.readBooksFor(ORG, reader)).toMatchObject({ narrow: true, summary: 'yes' });
        h.sets = 'fail';
        expect(await P.readBooksFor(ORG, reader)).toMatchObject({ narrow: true, summary: 'unknown', ledgerOpen: { state: 'unavailable' } });
        // Its money waits for the plan: the preset's reads come first.
        h.sets = 'not';
        const m = await measure('finance_my, member (no finance:view)', () => P.getMyMoney(ORG, reader));
        expect(m.waves[0]).not.toContain('treasury_ledger_entries');
    });
});

describe('a count that rides on its rows and does not come back is "could not tell", never the rows read', () => {
    it('the ledger\'s first page: refused, never a total of the rows it holds', async () => {
        h.dropCount = 'treasury_ledger_entries';
        await expect(P.getLedgerPage(ORG, MEMBER, { limit: 50 })).rejects.toThrow(/count/);
    });

    it('a desk page (the pending entries): refused, never a total of the rows it holds', async () => {
        h.dropCount = 'treasury_ledger_entries';
        await expect(F.listPendingLedgerEntries(ORG)).rejects.toThrow(/count/i);
    });

    it('the open reviews: unavailable, never "none open"', async () => {
        h.db.tables.treasury_statements.push({
            id: '11111111-1111-4111-8111-111111111111', organization_id: ORG, account_id: 1, game_handle: 'Lyrar_Ops', handle_key: 'lyrar_ops',
            counted_balance: 1, book_balance: 2, difference: -1, filed_by_user_id: 4, filed_at: at(1), closed_at: null,
        });
        h.dropCount = 'treasury_statements';
        expect((await S.getFinanceChecks(ORG)).reviews).toEqual({ state: 'unavailable' });
    });

    it("an operation chunk's markers: the chunk is undecided and withheld, never read as no markers", async () => {
        h.dropCount = 'operation_limiting_markers';
        const ids = Array.from({ length: 10 }, (_, i) => opId(i + 1));
        const undecided = new Set<string>();
        const seen = await R.visibleOperationIds(ORG, ids, MEMBER, undecided);
        expect(seen.size).toBe(0);
        expect([...undecided].sort()).toEqual([...ids].sort());
    });
});
