// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { TreasuryDb, Row } from './fixtures/treasuryLedgerDb';

// =============================================================================
// These pin what the review found when the rules met real request sequences.
//   1. ONE visibility decision per request: the plan's decision is the redaction's. Before, the redaction read
//      visibility a second time, and when the two disagreed (a clearance raised between them, a marker read that failed
//      the second time, the manage bypass whose plan reads nothing) a row that matched on its memo came back with the
//      memo removed: its presence said what the memo held. Now it comes back whole, or not at all with partial.
//   2. The plan's catch path fails closed: an unreadable list of operations leaves every op row unsearchable.
//   3. A withheld row never changes any answer (the differential sweep, the page and the file).
//   4. The file says a partial search itself; it reads the legs merged, a page at a time, never every leg in full.
//   5. A member whose display name is only spaces is found by the name the app shows.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/treasuryLedgerDb').TreasuryDb,
    markersFailOn: null as null | ((n: number) => boolean),
    markerCalls: 0,
}));

function markersBuilder() {
    let head = false;
    // No markers here: a head count of 0, and (16.0.6, the keyset read) a counted page of none.
    let counted = false;
    const b: Record<string, unknown> = {
        select: (_c: string, o?: { head?: boolean; count?: string }) => { head = o?.head === true; counted = o?.count === 'exact'; return b; },
        in: () => b, eq: () => b, or: () => b, order: () => b, range: () => b, limit: () => b,
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
            h.markerCalls++;
            if (h.markersFailOn && h.markersFailOn(h.markerCalls)) return Promise.resolve({ data: null, count: null, error: { code: '57014', message: 'timeout' } }).then(res, rej);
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

const ORG = '00000000-0000-4000-8000-000000000001';
const OP_SECRET = '11111111-1111-4111-8111-111111111111';
const OP_SECRET2 = '55555555-5555-4555-8555-555555555555';
const OP_OPEN = '22222222-2222-4222-8222-222222222222';
const OP_PURGED = '33333333-3333-4333-8333-333333333333';
const GROUP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const GROUP2 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const SETTLER = 3, APPROVER = 4, BEA = 11, COLE = 12, MOSS = 20, ZED = 21;

type Viewer = { id: number; permissions: string[]; clearanceLevel: { level: number }; limitingMarkers: Array<{ id: number }> };
const viewer = (id: number, permissions: string[]): Viewer => ({ id, permissions, clearanceLevel: { level: 0 }, limitingMarkers: [] });
const MEMBER = viewer(MOSS, ['finance:view', 'operations:view']);
const BEA_V = viewer(BEA, ['finance:view', 'operations:view']);
const NO_OPS = viewer(MOSS, ['finance:view']);
const MGR = viewer(MOSS, ['finance:view', 'operations:manage']);
const DESK = viewer(APPROVER, ['finance:view', 'finance:approve']);

const T0 = Date.UTC(2026, 8, 1, 0, 0, 0);
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();
const uid = (n: number): string => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;

const plain = (id: number, minute: number, memo: string, who: number | null = null, over: Row = {}): Row => ledgerRow({
    id: uid(id), organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 1_000, status: 'confirmed', memo, category: 'dues_gifts',
    counterparty_user_id: who, created_by_user_id: who ?? SETTLER, created_at: at(minute), updated_at: at(minute), approved_at: at(minute), ...over,
});

interface Variant { memo: string; notes: string | null; cp: number | null; cpText: string | null; group: string | null; op: string | null; src: string | null }

function world(v: Variant): TreasuryDb {
    const person = (id: number, name: string, over: Row = {}) => ({ id, organization_id: ORG, name, display_name: null, avatar_url: null, rsi_handle: `h${id}`, deleted_at: null, role_id: 2, ...over });
    return makeTreasuryDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'lyrar-ops', features: { finances: { enabled: true } } }],
        users: [
            person(SETTLER, 'Sato Renn'), person(APPROVER, 'Ivers Mol'), person(BEA, 'Bea Quill'), person(COLE, 'Cole Dray'), person(MOSS, 'Moss Pell'),
            // A display name of only spaces: the app shows the Discord name, so the search must find that one.
            person(ZED, 'Zed Okonkwo', { display_name: '   ' }),
        ],
        member_profiles: [{ user_id: COLE, organization_id: ORG, callsign: 'Drake' }],
        operations: [
            { id: OP_SECRET, organization_id: ORG, owner_id: SETTLER, clearance_level: 5, name: 'Night Lantern', created_at: at(4_000) },
            { id: OP_SECRET2, organization_id: ORG, owner_id: SETTLER, clearance_level: 5, name: 'Other', created_at: at(4_001) },
            { id: OP_OPEN, organization_id: ORG, owner_id: SETTLER, clearance_level: 0, name: 'Open Road', created_at: at(1) },
        ],
        treasury_accounts: [{ id: 1, organization_id: ORG, name: 'General', type: 'general', balance_cached: 0, is_active: true, updated_at: at(0) }],
        treasury_ledger_entries: [
            ledgerRow({
                id: uid(901), organization_id: ORG, account_id: 1, entry_type: 'payout', amount: -300, status: 'pending', category: 'payout',
                source: 'operation', source_id: OP_SECRET, operation_uuid: OP_SECRET, transfer_group_id: GROUP, counterparty_user_id: BEA,
                memo: 'BEA cut', notes: 'left before the split', created_by_user_id: SETTLER, created_at: at(33), updated_at: at(33),
            }),
            ledgerRow({
                id: uid(904), organization_id: ORG, account_id: 1, entry_type: 'payout', amount: -5_000, status: 'pending', category: 'payout',
                source: v.src, source_id: v.op ?? (v.src === 'operation' ? OP_PURGED : null), operation_uuid: v.op, transfer_group_id: v.group,
                counterparty_user_id: v.cp, counterparty_text: v.cpText, memo: v.memo, notes: v.notes, created_by_user_id: SETTLER,
                created_at: at(33), updated_at: at(33),
            }),
            ledgerRow({
                id: uid(902), organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 50_000, status: 'confirmed', category: 'op_earnings',
                source: 'operation', source_id: OP_OPEN, operation_uuid: OP_OPEN, created_by_user_id: SETTLER, memo: 'ROAD haul XYZ', notes: 'open road',
                created_at: at(10), updated_at: at(10), approved_at: at(10),
            }),
            plain(1, 20, 'DUES-11 XYZ', BEA), plain(2, 21, 'DUES-12 XYZ', COLE), plain(3, 22, 'DUES-21', ZED),
            plain(31, 30, 'XYZ-1'), plain(32, 32, 'XYZ-2'), plain(33, 34, 'XYZ-3 split'), plain(34, 35, 'Bea XYZ'),
        ],
    });
}

beforeEach(() => { h.markersFailOn = null; h.markerCalls = 0; });

const BASE: Variant = { memo: 'nothing', notes: null, cp: null, cpText: null, group: GROUP, op: OP_SECRET, src: 'operation' };

const page = async (v: Viewer, q: string) => {
    const r = await P.getLedgerPage(ORG, v, { limit: 200, q });
    if (r.kind !== 'page') throw new Error(`not a page: ${r.kind}`);
    return r.page;
};
const shown = (p: Awaited<ReturnType<typeof page>>) => p.entries.map((e) => ({ id: e.id, memo: e.memo, withheld: e.operationWithheld ?? false }));
/** Every answer that reaches a viewer carries no matched row withheld from them (unless it is their own). */
const noWithheldMatch = (p: Awaited<ReturnType<typeof page>>, v: Viewer) =>
    expect(p.entries.filter((e) => e.operationWithheld === true && e.counterpartyUserId !== v.id)).toEqual([]);
const opsVisibilityReads = () => h.db.calls.filter((c) => c.table === 'operations' && /owner_id/.test(c.columns ?? ''));

describe('one visibility decision per request: a matched row never comes back withheld', () => {
    it('a clearance raised between the plan and the redaction: the row the plan decided visible comes back whole (no second read)', async () => {
        h.db = world(BASE);
        let ownerReads = 0;
        h.db.fail = (call) => {
            if (call.table === 'operations' && /owner_id/.test(call.columns ?? '')) {
                ownerReads++;
                // Any read after the plan's raises the op's clearance: the redaction must not be the one to read it.
                if (ownerReads >= 2) {
                    const op = h.db.tables.operations.find((o) => o.id === OP_OPEN);
                    if (op) op.clearance_level = 5;
                }
            }
            return null;
        };
        const p = await page(MEMBER, 'haul');
        expect(shown(p)).toEqual([{ id: uid(902), memo: 'ROAD haul XYZ', withheld: false }]);
        expect({ total: p.total, partial: p.search?.partial }).toEqual({ total: 1, partial: false });
        expect(ownerReads).toBe(1);
    });

    it('the redaction\'s marker read would fail after the plan\'s succeeded: the plan\'s decision stands, the row whole', async () => {
        h.db = world(BASE);
        h.markersFailOn = (n) => n >= 2;
        const p = await page(MEMBER, 'haul');
        expect(shown(p)).toEqual([{ id: uid(902), memo: 'ROAD haul XYZ', withheld: false }]);
        expect(p.search?.partial).toBe(false);
    });

    it('the manage bypass (the plan reads nothing): a redaction read that fails drops the matched row and says partial, never a stripped row', async () => {
        h.db = world(BASE);
        h.db.fail = (call) => (call.table === 'operations' && /owner_id/.test(call.columns ?? '') ? { code: '57014', message: 'timeout' } : null);
        const p = await page(MGR, 'haul');
        noWithheldMatch(p, MGR);
        expect(p.entries).toEqual([]);
        expect(p.total).toBe(0);
        expect(p.search).toMatchObject({ partial: true, gaps: ['reads'] });
        // Healthy, the manager finds it whole.
        h.db.fail = () => null;
        expect(shown(await page(MGR, 'haul'))).toEqual([{ id: uid(902), memo: 'ROAD haul XYZ', withheld: false }]);
    });

    it('the manage bypass file (verify round): a redaction read that fails drops the matched row from the file and the file says partial', async () => {
        h.db = world(BASE);
        h.db.fail = (call) => (call.table === 'operations' && /owner_id/.test(call.columns ?? '') ? { code: '57014', message: 'timeout' } : null);
        const outcome: { truncated?: boolean; partial?: boolean } = {};
        const csv = await F.exportLedgerCsv(ORG, MGR, { search: 'haul' }, outcome);
        // Never the matched row with its memo stripped: not its id, not its memo.
        expect(csv).not.toContain(uid(902));
        expect(csv).not.toContain('ROAD haul XYZ');
        // The drop is said, to the toast and in the file itself.
        expect(outcome.partial).toBe(true);
        expect(csv).toContain('could not be searched');
        // Healthy, the manager's file carries the row whole and is not partial.
        h.db.fail = () => null;
        const healthy: { truncated?: boolean; partial?: boolean } = {};
        const whole = await F.exportLedgerCsv(ORG, MGR, { search: 'haul' }, healthy);
        expect(whole).toContain(uid(902));
        expect(whole).toContain('ROAD haul XYZ');
        expect(whole).not.toContain('could not be searched');
        expect(healthy.partial).toBe(false);
    });

    it('the file takes the same one decision: the matched row whole, the redaction reading nothing the plan decided', async () => {
        h.db = world(BASE);
        let ownerReads = 0;
        h.db.fail = (call) => {
            if (call.table === 'operations' && /owner_id/.test(call.columns ?? '')) {
                ownerReads++;
                if (ownerReads >= 2) {
                    const op = h.db.tables.operations.find((o) => o.id === OP_OPEN);
                    if (op) op.clearance_level = 5;
                }
            }
            return null;
        };
        const outcome: { truncated?: boolean; partial?: boolean } = {};
        const csv = await F.exportLedgerCsv(ORG, MEMBER, { search: 'haul' }, outcome);
        expect(csv).toContain('ROAD haul XYZ');
        expect(outcome).toEqual({ truncated: false, partial: false });
        expect(ownerReads).toBe(1);
    });

    it('the redaction still reads what the plan did not decide (a payee\'s own row of an operation past the plan)', async () => {
        h.db = world(BASE);
        const p = await page(BEA_V, 'BEA cut');
        // Bea's own payout of the secret op: hers, so its memo stays; the op link and batch id still go.
        expect(p.entries.map((e) => [e.id, e.memo, e.operationUuid, e.transferGroupId, e.operationWithheld])).toEqual([[uid(901), 'BEA cut', null, null, true]]);
        expect(opsVisibilityReads().length).toBeGreaterThan(0);
    });
});

describe('the plan\'s catch path fails closed', () => {
    const failRefs = (call: { table: string; columns: string | null }) =>
        (call.table === 'operations' && /ledger_ref/.test(call.columns ?? '') ? { code: '57014', message: 'timeout' } : null);

    it('the list of operations the ledger names could not be read: a visible op\'s memo is not searched either, and it says partial', async () => {
        h.db = world(BASE);
        h.db.fail = failRefs;
        const road = await page(MEMBER, 'haul');
        expect(road.total).toBe(0);
        expect(road.search).toMatchObject({ partial: true, gaps: ['reads'] });
    });

    it('nor a withheld op\'s memo; and two ledgers that differ only in that memo answer the same', async () => {
        h.db = world({ ...BASE, memo: 'haul secret' });
        h.db.fail = failRefs;
        const hidden = await page(MEMBER, 'haul');
        expect(hidden.total).toBe(0);
        h.db = world({ ...BASE, memo: 'lantern secret' });
        h.db.fail = failRefs;
        const lantern = await page(MEMBER, 'lantern');
        h.db = world(BASE);
        h.db.fail = failRefs;
        const base = await page(MEMBER, 'lantern');
        expect({ ids: lantern.entries.map((e) => e.id), total: lantern.total, next: lantern.next, search: lantern.search })
            .toEqual({ ids: base.entries.map((e) => e.id), total: base.total, next: base.next, search: base.search });
    });
});

const VARIANTS: Array<[string, Partial<Variant>]> = [
    ['memo matches', { memo: 'XYZ split Bea Drake road' }],
    ['notes match', { notes: 'XYZ split Bea Drake' }],
    ['payee Bea', { cp: BEA }],
    ['payee Cole', { cp: COLE }],
    ['payee text', { cpText: 'XYZ Bea split' }],
    ['other group', { group: GROUP2, memo: 'XYZ split' }],
    ['other hidden op', { op: OP_SECRET2, memo: 'XYZ split' }],
    ['purged op', { op: null, memo: 'XYZ split Bea', cp: COLE }],
];
const QS = ['XYZ', 'split', 'Bea', 'Cole', 'Drake', 'road', 'nothing', 'lantern', 'DUES'];
const FILTERS: Array<Partial<import('../lib/db/financePosition').LedgerFilter>> = [
    {}, { limit: 1 }, { limit: 2 }, { category: 'payout' as never }, { accountId: 1 }, { who: 'me' },
];

async function fingerprint(v: Viewer, variant: Variant) {
    h.db = world(variant);
    const out: unknown[] = [];
    for (const q of QS) {
        for (const f of FILTERS) {
            const pages: unknown[] = [];
            let cursor: import('../types').LedgerCursor | undefined;
            for (let i = 0; i < 12; i++) {
                const r = await P.getLedgerPage(ORG, v, { limit: 200, ...f, q, ...(cursor ? { cursor } : {}) });
                if (r.kind !== 'page') { pages.push(r); break; }
                pages.push({ ids: r.page.entries.map((e) => [e.id, e.memo, e.notes, e.counterpartyUserId, e.counterpartyText, e.operationWithheld ?? false]), total: r.page.total, next: r.page.next, partners: r.page.partners.map((p) => p.id), search: r.page.search });
                if (!r.page.next) break;
                cursor = r.page.next;
            }
            out.push([q, f, pages]);
        }
        for (const limit of [1, 2, 5000]) {
            const o: { truncated?: boolean; partial?: boolean } = {};
            const csv = await F.exportLedgerCsv(ORG, v, { search: q, limit }, o);
            out.push(['csv', q, limit, csv, o]);
        }
    }
    return out;
}

describe('differential: a withheld row never changes any answer', () => {
    for (const v of [MEMBER, BEA_V, NO_OPS]) {
        for (const [name, over] of VARIANTS) {
            // Bea's own row is the exemption: the payee sees their own memo and payee.
            if (v.id === BEA && over.cp === BEA) continue;
            it(`viewer ${v.id} (${v.permissions.join(' + ')}): ${name}`, async () => {
                const base = await fingerprint(v, BASE);
                const varied = await fingerprint(v, { ...BASE, ...over });
                expect(varied).toEqual(base);
            });
        }
    }

    it('the manage bypass: a purged operation\'s row never changes the answer', async () => {
        const purged: Variant = { ...BASE, op: null, memo: 'nothing' };
        const base = await fingerprint(MGR, purged);
        const varied = await fingerprint(MGR, { ...purged, memo: 'XYZ split Bea road', notes: 'XYZ', cp: COLE, cpText: 'Bea XYZ' });
        expect(varied).toEqual(base);
    });
});

describe('the file', () => {
    it('a partial search says so in the file itself, last and full width, naming the search', async () => {
        h.db = world(BASE);
        h.db.fail = (call) => (call.table === 'operations' && /ledger_ref/.test(call.columns ?? '') ? { code: '57014', message: 'timeout' } : null);
        const outcome: { truncated?: boolean; partial?: boolean } = {};
        const csv = await F.exportLedgerCsv(ORG, MEMBER, { search: 'XYZ' }, outcome);
        expect(outcome.partial).toBe(true);
        const lines = csv.trim().split(/\r?\n/);
        expect(lines.at(-1)).toContain('Some entries could not be searched for “XYZ”, so entries that match may be missing from this file.');
        // Full width: the notice cell and an empty cell for every other column.
        expect(lines.at(-1)?.endsWith(`file."${',""'.repeat(lines[0].split(',').length - 1)}`)).toBe(true);
        // A whole search adds no such row.
        h.db.fail = () => null;
        expect(await F.exportLedgerCsv(ORG, MEMBER, { search: 'XYZ' })).not.toContain('could not be searched');
    });

    it('the legs are merged as they are read: the newest rows of their union, in order, never every leg read in full', async () => {
        type R = { id: string; created_at: string; approved_at: string | null };
        const legs = Array.from({ length: 6 }, (_, l) => Array.from({ length: 300 }, (_, i): R => ({
            id: uid(l * 1000 + i), created_at: at(10_000 - (i * 6 + l) * 2), approved_at: null,
        })));
        const reads: Array<{ leg: number; want: number; offset: number }> = [];
        const PAGE = 50;
        const want = 101;
        const out = await F.mergeLedgerLegs(legs.map((_, l) => l), want, false, async (l, w, offset) => {
            reads.push({ leg: l, want: w, offset });
            return legs[l].slice(offset, offset + Math.min(PAGE, w));
        });
        const naive = legs.flat().sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : (a.id < b.id ? 1 : -1))).slice(0, want);
        expect(out.map((r) => r.id)).toEqual(naive.map((r) => r.id));
        // At most what the merge needed plus one page a leg: never 6 x 300.
        const fetched = reads.reduce((t, r) => t + Math.min(PAGE, r.want), 0);
        expect(fetched).toBeLessThanOrEqual(want + legs.length * PAGE);
        expect(Math.max(...reads.map((r) => r.offset))).toBeLessThan(300);
    });

    it('a short page is not the end of a leg: only an empty one is', async () => {
        type R = { id: string; created_at: string; approved_at: string | null };
        const rows = Array.from({ length: 30 }, (_, i): R => ({ id: uid(i), created_at: at(1_000 - i), approved_at: null }));
        // A server max-rows of 7: every page comes back short.
        const out = await F.mergeLedgerLegs([0], 31, false, async (_l, w, offset) => rows.slice(offset, offset + Math.min(7, w)));
        expect(out).toHaveLength(30);
    });
});

describe('the name the app shows', () => {
    it('a member whose display name is only spaces is found by their Discord name (the one on screen)', async () => {
        h.db = world(BASE);
        const p = await page(MEMBER, 'Okonkwo');
        expect(p.entries.map((e) => e.id)).toEqual([uid(3)]);
    });
});
