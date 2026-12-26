// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The ledger search: reference, memo and member, matched IN SQL and only within what each viewer may see
// (lib/db/ledgerSearch.ts), against the row-store fake of the service client (tests/fixtures/treasuryLedgerDb.ts:
// PostgREST's logic tree with quoted values, ILIKE with its escape, exact head counts, the to-many semi-join).
//
//   - a withheld row's memo, notes and payee never match for a reader outside the desk; they do for the desk and, on
//     their own row, for the payee; the answer is the same whoever a withheld row names;
//   - two ledgers that differ only in a withheld row's memo page identically (rows, total, cursor, every page);
//   - a visibility read that fails, or a cap reached, makes the answer partial, never a confident empty;
//   - a comma, a parenthesis, %, _, a backslash or a quote cannot change the filter;
//   - past 80 characters, or with a control character, the search is refused in words, never cut;
//   - "Export this view" takes the search, and the file is exactly the rows the screen found;
//   - a member is named only while a live member of this org (never departed, never another org's).
// =============================================================================

import type { TreasuryDb, Row } from './fixtures/treasuryLedgerDb';

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/treasuryLedgerDb').TreasuryDb,
    markersFail: false,
}));

function markersBuilder() {
    let head = false;
    // No markers here: a head count of 0, and (16.0.6, the keyset read) a counted page of none.
    let counted = false;
    const b: Record<string, unknown> = {
        select: (_c: string, o?: { head?: boolean; count?: string }) => { head = o?.head === true; counted = o?.count === 'exact'; return b; },
        in: () => b, eq: () => b, or: () => b, order: () => b, range: () => b, limit: () => b,
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
            if (h.markersFail) return Promise.resolve({ data: null, count: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }).then(res, rej);
            return Promise.resolve(head ? { data: null, count: 0, error: null } : { data: [], count: counted ? 0 : null, error: null }).then(res, rej);
        },
    };
    return b;
}

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => {
            if (k === 'channel') return () => ({ httpSend: async () => ({ success: true }) });
            if (k === 'from') return (table: string) => (table === 'operation_limiting_markers' ? markersBuilder() : h.db.client.from(table));
            if (k === 'rpc') return (fn: string, args: Record<string, unknown>, opts?: { count?: string }) => h.db.client.rpc(fn, args, opts);
            return (h.db.client as unknown as Record<string | symbol, unknown>)[k];
        },
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/db/common.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    getSystemRoles: async () => ({ member: { id: 2 }, client: { id: 9 } }),
}));

import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
const P = await import('../lib/db/financePosition');
const F = await import('../lib/db/finances');
const S = await import('../lib/db/ledgerSearch');
const { parseLedgerSearch, LEDGER_SEARCH_MAX, LEDGER_SEARCH_OPERATIONS_CAP } = await import('../lib/ledger');
const { ledgerSearchGapWords } = await import('../components/views/finances/ledger/exportLedger');
const { escapeRegexLiteral } = await import('../lib/pgrest');

const ORG = '00000000-0000-4000-8000-000000000001';
const OTHER_ORG = '00000000-0000-4000-8000-000000000002';
const OP_SECRET = '11111111-1111-4111-8111-111111111111';   // clearance 5
const OP_OPEN = '22222222-2222-4222-8222-222222222222';     // clearance 0
const OP_PURGED = '33333333-3333-4333-8333-333333333333';   // gone: only a source id names it
const GROUP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SETTLER = 3, APPROVER = 4, BEA = 11, COLE = 12, MOSS = 20, GONE = 21, FOREIGN = 30;

type Viewer = { id: number; permissions: string[]; clearanceLevel: { level: number }; limitingMarkers: Array<{ id: number }> };
const viewer = (id: number, permissions: string[]): Viewer => ({ id, permissions, clearanceLevel: { level: 0 }, limitingMarkers: [] });
const MEMBER = viewer(MOSS, ['finance:view', 'operations:view']);
const DESK = viewer(APPROVER, ['finance:view', 'finance:approve', 'operations:view']);
const BEA_V = viewer(BEA, ['finance:view']);
const COLE_V = viewer(COLE, ['finance:view', 'operations:view']);
const NO_OPS = viewer(MOSS, ['finance:view']);
const OPS_MANAGER = viewer(MOSS, ['finance:view', 'operations:manage']);

const T0 = Date.UTC(2026, 8, 1, 0, 0, 0);
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();
const uid = (n: number): string => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;

const secret = (over: Row): Row => ledgerRow({
    organization_id: ORG, account_id: 1, source: 'operation', source_id: OP_SECRET, operation_uuid: OP_SECRET,
    transfer_group_id: GROUP, created_by_user_id: SETTLER, created_at: at(5_000), updated_at: at(5_000), ...over,
});
const plain = (id: number, minute: number, memo: string, who: number | null = null, over: Row = {}): Row => ledgerRow({
    id: uid(id), organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 1_000, status: 'confirmed', memo, category: 'dues_gifts',
    counterparty_user_id: who, created_by_user_id: who ?? SETTLER, created_at: at(minute), updated_at: at(minute), approved_at: at(minute), ...over,
});

function world(extra: Row[] = [], opts: { maxRows?: number } = {}): TreasuryDb {
    const person = (id: number, name: string, over: Row = {}) => ({ id, organization_id: ORG, name, display_name: null, avatar_url: null, rsi_handle: `h${id}`, deleted_at: null, role_id: 2, ...over });
    return makeTreasuryDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'lyrar-ops', features: { finances: { enabled: true } } }],
        users: [
            person(SETTLER, 'Sato Renn', { display_name: 'Captain Renn' }), person(APPROVER, 'Ivers Mol'), person(BEA, 'Bea Quill'),
            person(COLE, 'Cole Dray'), person(MOSS, 'Moss Pell'),
            person(GONE, 'Gone Hollis', { deleted_at: at(1) }),
            { ...person(FOREIGN, 'Elsewhere Vance'), organization_id: OTHER_ORG },
        ],
        member_profiles: [
            { user_id: COLE, organization_id: ORG, callsign: 'Drake' },
            { user_id: GONE, organization_id: ORG, callsign: 'Ghost' },
            { user_id: FOREIGN, organization_id: OTHER_ORG, callsign: 'Faraway' },
        ],
        operations: [
            { id: OP_SECRET, organization_id: ORG, owner_id: SETTLER, clearance_level: 5, name: 'Night Lantern', created_at: at(4_000) },
            { id: OP_OPEN, organization_id: ORG, owner_id: SETTLER, clearance_level: 0, name: 'Open Road', created_at: at(1) },
        ],
        treasury_accounts: [{ id: 1, organization_id: ORG, name: 'General', type: 'general', balance_cached: 0, is_active: true, updated_at: at(0) }],
        treasury_ledger_entries: [
            secret({ id: uid(900), entry_type: 'deposit', amount: 3_000_000, status: 'confirmed', category: 'op_earnings', memo: 'LANTERN take', notes: 'the drop at Lorville', approved_at: at(5_000) }),
            secret({ id: uid(901), entry_type: 'payout', amount: -300_000, status: 'pending', category: 'payout', counterparty_user_id: BEA, memo: 'BEA cut', notes: 'left before the split' }),
            ledgerRow({
                id: uid(902), organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 50_000, status: 'confirmed', category: 'op_earnings',
                source: 'operation', source_id: OP_OPEN, operation_uuid: OP_OPEN, created_by_user_id: SETTLER, memo: 'ROAD haul', notes: 'open road',
                created_at: at(10), updated_at: at(10), approved_at: at(10),
            }),
            // A purged operation: the link cleared, the source id still names it.
            ledgerRow({
                id: uid(903), organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 7_000, status: 'confirmed', category: 'op_earnings',
                source: 'operation', source_id: OP_PURGED, operation_uuid: null, created_by_user_id: SETTLER, memo: 'PURGED take',
                created_at: at(11), updated_at: at(11), approved_at: at(11),
            }),
            plain(1, 20, 'DUES-11', BEA),
            plain(2, 21, 'DUES-12', COLE),
            ...extra,
        ],
    }, opts);
}

beforeEach(() => {
    h.db = world();
    h.markersFail = false;
});

type Filter = Partial<import('../lib/db/financePosition').LedgerFilter>;
const search = async (v: Viewer, q: string, f: Filter = {}) => {
    const out = await P.getLedgerPage(ORG, v, { limit: 200, ...f, q });
    if (out.kind !== 'page') throw new Error(`not a page: ${out.kind}`);
    return out.page;
};
const ids = (p: { entries: Array<{ id: string }> }) => p.entries.map((e) => e.id);

describe('a withheld row matches only for the desk and its own payee', () => {
    it('its memo, notes and payee never match for a member who may not see the operation; the desk finds each', async () => {
        for (const q of ['lantern', 'Lorville', 'split', 'BEA cut']) {
            const member = await search(MEMBER, q);
            expect(member.entries, q).toEqual([]);
            expect(member.total, q).toBe(0);
            expect(member.search).toEqual({ q, partial: false, everything: false });
            const desk = await search(DESK, q);
            expect(desk.total, q).toBe(1);
            expect(desk.search?.everything).toBe(true);
        }
    });

    it('the payee finds their own row by its memo and notes (the redaction leaves them both); not the take beside it', async () => {
        const own = await search(BEA_V, 'split');
        expect(ids(own)).toEqual([uid(901)]);
        expect(own.entries[0].notes).toBe('left before the split');
        expect(ids(await search(BEA_V, 'BEA cut'))).toEqual([uid(901)]);
        expect((await search(BEA_V, 'lantern')).total).toBe(0);
    });

    it('a member is found by name only on rows the reader may see: the same answer whether or not a withheld op paid them', async () => {
        const bea = await search(MEMBER, 'Bea');
        const cole = await search(MEMBER, 'Cole');
        expect(ids(bea)).toEqual([uid(1)]);
        expect(ids(cole)).toEqual([uid(2)]);
        expect({ total: bea.total, next: bea.next, partial: bea.search?.partial }).toEqual({ total: cole.total, next: cole.next, partial: cole.search?.partial });
        // The desk sees Bea's payout too.
        expect(ids(await search(DESK, 'Bea')).sort()).toEqual([uid(1), uid(901)].sort());
    });

    it('a visible operation\'s rows match by memo; without operations:view they are withheld and do not', async () => {
        expect(ids(await search(MEMBER, 'road'))).toEqual([uid(902)]);
        expect((await search(NO_OPS, 'road')).total).toBe(0);
        // No operation at all: every finance reader matches it.
        expect(ids(await search(NO_OPS, 'DUES-12'))).toEqual([uid(2)]);
    });

    it('an operations manager sees every operation, so its rows match; a purged operation\'s row matches only for the desk', async () => {
        expect(ids(await search(OPS_MANAGER, 'lantern'))).toEqual([uid(900)]);
        expect((await search(OPS_MANAGER, 'PURGED')).total).toBe(0);
        expect((await search(MEMBER, 'PURGED')).total).toBe(0);
        expect(ids(await search(DESK, 'PURGED'))).toEqual([uid(903)]);
    });

    it('`who` stays self-only outside the desk: a search never reaches around it', async () => {
        const out = await P.getLedgerPage(ORG, MEMBER, { limit: 200, who: BEA, q: 'Bea' });
        expect(out.kind).toBe('refused');
        expect(ids(await search(COLE_V, 'DUES', { who: 'me' }))).toEqual([uid(2)]);
    });
});

describe('the page never depends on text the reader may not see', () => {
    // Three visible matches and one withheld row between them in time, whose memo differs between the two ledgers.
    const ledger = (hiddenMemo: string) => world([
        plain(31, 30, 'XYZ-1'), plain(32, 32, 'XYZ-2'), plain(33, 34, 'XYZ-3'),
        secret({ id: uid(904), entry_type: 'withdrawal', amount: -5_000, status: 'confirmed', category: 'repairs', memo: hiddenMemo, created_at: at(33), updated_at: at(33), approved_at: at(33) }),
    ]);
    const walk = async (memo: string, v: Viewer) => {
        h.db = ledger(memo);
        const pages: Array<{ ids: string[]; total: number; next: unknown }> = [];
        let cursor: import('../types').LedgerCursor | undefined;
        for (let i = 0; i < 6; i++) {
            const p = await search(v, 'XYZ', { limit: 1, ...(cursor ? { cursor } : {}) });
            pages.push({ ids: ids(p), total: p.total, next: p.next });
            if (!p.next) break;
            cursor = p.next;
        }
        return pages;
    };

    it('page size, hasMore, the cursor and the total are identical for two ledgers that differ only in a withheld row\'s memo', async () => {
        const matching = await walk('XYZ hidden cargo', MEMBER);
        const plainMemo = await walk('nothing to see', MEMBER);
        expect(matching).toEqual(plainMemo);
        expect(matching.map((p) => p.ids)).toEqual([[uid(33)], [uid(32)], [uid(31)]]);
        expect(matching[0].total).toBe(3);
        // The desk's answer does differ: for them the row is whole.
        expect((await walk('XYZ hidden cargo', DESK))[0].total).toBe(4);
        expect((await walk('nothing to see', DESK))[0].total).toBe(3);
    });
});

describe('a search that could not reach every row says so', () => {
    it('a failed visibility read: the operation\'s rows are not searched, and the answer is partial, never a confident empty', async () => {
        const healthy = await search(MEMBER, 'road');
        expect(healthy.total).toBe(1);
        expect(healthy.search?.partial).toBe(false);
        h.db.fail = (call) => (call.table === 'operations' && /owner_id/.test(call.columns ?? '') ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        const failed = await search(MEMBER, 'road');
        expect(failed.entries).toEqual([]);
        expect(failed.search?.partial).toBe(true);
    });

    it('markers that could not be read (a chunk over its cap or changed mid-read) fail closed the same way', async () => {
        h.markersFail = true;
        const out = await search(MEMBER, 'road');
        expect(out.total).toBe(0);
        expect(out.search?.partial).toBe(true);
    });

    it('the operations the ledger names could not be read: only rows with no operation are searched, and it is partial', async () => {
        h.db.fail = (call) => (call.table === 'operations' && /ledger_ref/.test(call.columns ?? '') ? { code: '57014', message: 'timeout' } : null);
        const out = await search(MEMBER, 'DUES');
        expect(ids(out).sort()).toEqual([uid(1), uid(2)].sort());
        expect(out.search?.partial).toBe(true);
    });

    it('the names it could not read: searched without them, and partial', async () => {
        h.db.fail = (call) => (call.table === 'member_profiles' ? { code: '57014', message: 'timeout' } : null);
        const out = await search(MEMBER, 'Drake');
        expect(out.total).toBe(0);
        expect(out.search?.partial).toBe(true);
    });

    it('Past 500, only the latest 500 operations the ledger names are judged, in one read, and the answer says so', async () => {
        const CAP = LEDGER_SEARCH_OPERATIONS_CAP;
        const many = Array.from({ length: 2 * CAP + 3 }, (_, i) => `44444444-0000-4000-8000-${String(i).padStart(12, '0')}`);
        h.db = world(many.map((op, i) => ledgerRow({
            id: uid(5_000 + i), organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 10, status: 'confirmed', category: 'op_earnings',
            source: 'operation', source_id: op, operation_uuid: op, memo: `OP-${i}`, created_at: at(100 + i), updated_at: at(100 + i),
        })));
        h.db.tables.operations.push(...many.map((id, i) => ({ id, organization_id: ORG, owner_id: SETTLER, clearance_level: 0, name: `Op ${i}`, created_at: at(10_000 + i) })));
        const anything = await search(MEMBER, 'zzz-no-such-text');
        expect(anything.search?.partial).toBe(true);
        expect(anything.search?.gaps).toEqual(['operations']);
        expect(ledgerSearchGapWords(anything.search?.gaps)).toBe('Searched the latest 500 operations.');
        // The newest operation is searched; the oldest is past the cap, so its row is not searched by its memo.
        const last = 2 * CAP + 2;
        expect(ids(await search(MEMBER, `OP-${last}`))).toEqual([uid(5_000 + last)]);
        expect(ids(await search(MEMBER, `OP-${last - CAP + 1}`))).toEqual([uid(5_000 + last - CAP + 1)]);
        expect(ids(await search(MEMBER, `OP-${last - CAP}`))).toEqual([]);
        expect(ids(await search(MEMBER, 'OP-0'))).toEqual([]);
        // The desk still searches every row whole, past any cap.
        expect(ids(await search(DESK, 'OP-0'))).toEqual([uid(5_000)]);
        // The 500 passed to the one SQL call as an array, read in one statement.
        const call = h.db.rpcs('finance_ledger_search').filter((c) => c.args?.p_scope === 'some').at(-1);
        expect((call?.args?.p_ops as string[]).length).toBe(CAP);
        h.db.calls.length = 0;
        await search(MEMBER, 'again');
        expect(h.db.reads('operations').filter((c) => c.columns?.includes('!inner'))).toHaveLength(1);
    });

    it('At 500 or fewer every operation the ledger names is judged and the answer is whole', async () => {
        const CAP = LEDGER_SEARCH_OPERATIONS_CAP;
        const some = Array.from({ length: CAP - 2 }, (_, i) => `55555555-0000-4000-8000-${String(i).padStart(12, '0')}`);
        h.db = world(some.map((op, i) => ledgerRow({
            id: uid(7_000 + i), organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 10, status: 'confirmed', category: 'op_earnings',
            source: 'operation', source_id: op, operation_uuid: op, memo: `OPS-${i}`, created_at: at(100 + i), updated_at: at(100 + i),
        })));
        h.db.tables.operations.push(...some.map((id, i) => ({ id, organization_id: ORG, owner_id: SETTLER, clearance_level: 0, name: `Op ${i}`, created_at: at(10_000 + i) })));
        const out = await search(MEMBER, 'OPS-0');
        expect(out.search?.partial).toBe(false);
        expect(ids(out)).toEqual([uid(7_000)]);
    });
});

describe('the text cannot change the filter', () => {
    const odd: Array<[number, string]> = [[41, 'a,b'], [42, 'x(y)z'], [43, '50% off'], [44, 'under_score'], [45, 'back\\slash'], [46, 'say "hi"'], [47, 'dot.ted'], [48, 'star*gazer'], [49, 'plain words']];
    beforeEach(() => { h.db = world(odd.map(([id, memo], i) => plain(id, 40 + i, memo))); });

    it('each odd character matches itself only, for the desk and for a member', async () => {
        const cases: Array<[string, number]> = [
            ['a,b', 41], ['(y)', 42], ['50%', 43], ['r_s', 44], ['k\\s', 45], ['"hi"', 46], ['t.t', 47], ['r*g', 48],
        ];
        for (const v of [DESK, MEMBER]) {
            for (const [q, id] of cases) expect(ids(await search(v, q)), `${q}`).toEqual([uid(id)]);
        }
    });

    it('a wildcard typed alone is a character, not "everything"', async () => {
        expect(ids(await search(DESK, '%'))).toEqual([uid(43)]);
        expect(ids(await search(DESK, '_'))).toEqual([uid(44)]);
        expect(ids(await search(DESK, '*'))).toEqual([uid(48)]);
        expect(ids(await search(DESK, '\\'))).toEqual([uid(45)]);
    });

    it('text shaped like filter syntax matches nothing instead of opening a term of its own', async () => {
        for (const q of ['a,memo.ilike.*', 'x),or(memo.not.is.null', 'zz",memo.not.is.null,notes.eq."', 'q.or.(id.not.is.null)']) {
            expect((await search(DESK, q)).total, q).toBe(0);
            expect((await search(MEMBER, q)).total, q).toBe(0);
        }
    });

    it('the text rides as an argument, an escaped literal, never inside a filter string', async () => {
        for (const q of ['a,b', 'x),or(', '"', '\\', '50%_*', 'plain']) {
            await search(MEMBER, q);
            const args = h.db.rpcs('finance_ledger_search').at(-1)?.args as Record<string, unknown>;
            expect(args.p_pattern).toBe(escapeRegexLiteral(q));
            for (const call of h.db.reads('treasury_ledger_entries')) {
                for (const p of call.preds) if (p.op === 'or') expect(String(p.val), q).not.toContain(q);
            }
        }
    });
});

describe('the bound and the alphabet: refused in words, never cut', () => {
    it('81 characters are refused; 80 are taken; blank is no search', () => {
        expect(parseLedgerSearch('x'.repeat(LEDGER_SEARCH_MAX + 1))).toEqual({ problem: 'q', message: 'Keep the search to 80 characters.' });
        expect(parseLedgerSearch('x'.repeat(LEDGER_SEARCH_MAX))).toEqual({ q: 'x'.repeat(80) });
        expect(parseLedgerSearch('   ')).toEqual({ q: null });
        expect(P.parseLedgerQuery({ q: 'y'.repeat(81) })).toEqual({ problem: 'q', message: 'Keep the search to 80 characters.' });
        const ok = P.parseLedgerQuery({ q: '  DUES  ' });
        expect('filter' in ok && ok.filter.q).toBe('DUES');
    });

    it('a control character or a non-string is refused', () => {
        for (const raw of ['bell\u0007', 'tab\there', 'nul\u0000', 'line\u2028sep', ['a'], 7]) {
            expect(parseLedgerSearch(raw)).toEqual({ problem: 'q', message: 'Search with plain text.' });
        }
        expect(P.parseLedgerQuery({ q: ['DUES'] })).toEqual({ problem: 'q', message: 'Search with plain text.' });
    });

    it('the export refuses it in the same words', async () => {
        await expect(F.exportLedgerCsv(ORG, MEMBER, { search: 'z'.repeat(81) })).rejects.toThrow('Keep the search to 80 characters.');
    });
});

describe('"Export this view" takes the search', () => {
    beforeEach(() => {
        h.db = world([
            plain(31, 30, 'XYZ-1'), plain(32, 32, 'XYZ-2'),
            secret({ id: uid(904), entry_type: 'withdrawal', amount: -5_000, status: 'confirmed', category: 'repairs', memo: 'XYZ hidden', created_at: at(33), updated_at: at(33), approved_at: at(33) }),
        ]);
    });
    const dataLines = (csv: string) => csv.trim().split(/\r?\n/).slice(1);

    it('the file holds the rows the screen found: a member\'s without the withheld row, the desk\'s with it', async () => {
        const outcome: { truncated?: boolean; partial?: boolean } = {};
        const member = dataLines(await F.exportLedgerCsv(ORG, MEMBER, { search: 'xyz' }, outcome));
        expect(member).toHaveLength(2);
        expect(member.join('\n')).not.toContain('hidden');
        expect(outcome).toEqual({ truncated: false, partial: false });
        const desk = dataLines(await F.exportLedgerCsv(ORG, DESK, { search: 'xyz' }));
        expect(desk).toHaveLength(3);
        expect(desk.join('\n')).toContain('XYZ hidden');
        // Newest first, as the screen.
        expect(desk[0]).toContain('XYZ hidden');
    });

    it('no search is the whole view, as before', async () => {
        expect(dataLines(await F.exportLedgerCsv(ORG, DESK, {})).length).toBe(h.db.ledger().length);
    });
});

describe('a member is named only while they are a live member of this org', () => {
    beforeEach(() => {
        h.db = world([
            plain(61, 60, 'g', GONE), plain(62, 61, 'f', FOREIGN), plain(63, 62, 'c', SETTLER),
        ]);
    });

    it('never a departed member, never another org\'s user, by name or by callsign', async () => {
        for (const q of ['Gone', 'Hollis', 'Ghost', 'Elsewhere', 'Faraway']) expect((await search(DESK, q)).total, q).toBe(0);
    });

    it('by the name the app shows (a display name over the Discord one) or a callsign', async () => {
        expect(ids(await search(DESK, 'Captain'))).toEqual([uid(63)]);
        expect((await search(DESK, 'Sato')).total).toBe(0);
        expect(ids(await search(MEMBER, 'drake'))).toEqual([uid(2)]);
    });
});

describe('what the one SQL call is handed, and that every read is the org\'s', () => {
    it('the scope by viewer: the desk every row, the manage bypass every operation, anyone else the operations decided visible', async () => {
        const argsFor = async (v: Viewer) => { await search(v, 'road'); return h.db.rpcs('finance_ledger_search').at(-1)?.args as Record<string, unknown>; };
        expect(await argsFor(DESK)).toMatchObject({ p_org: ORG, p_viewer: APPROVER, p_scope: 'desk', p_ops: [] });
        expect(await argsFor(OPS_MANAGER)).toMatchObject({ p_org: ORG, p_viewer: MOSS, p_scope: 'every', p_ops: [] });
        expect(await argsFor(NO_OPS)).toMatchObject({ p_org: ORG, p_viewer: MOSS, p_scope: 'some', p_ops: [] });
        // MEMBER clears level 0: the open operation is visible, the secret one (level 5) is not; the purged one is no op at all.
        expect(await argsFor(MEMBER)).toMatchObject({ p_org: ORG, p_viewer: MOSS, p_scope: 'some', p_ops: [OP_OPEN] });
    });

    it('every read the search makes is scoped to the org', async () => {
        await search(MEMBER, 'road');
        for (const call of h.db.rpcs('finance_ledger_search')) expect(call.args?.p_org).toBe(ORG);
        for (const call of h.db.reads()) {
            if (['users', 'member_profiles', 'operations', 'treasury_ledger_entries'].includes(call.table)) {
                expect(call.preds.some((p) => p.op === 'eq' && p.col === 'organization_id' && p.val === ORG), `${call.table} ${call.columns}`).toBe(true);
            }
        }
    });
});
