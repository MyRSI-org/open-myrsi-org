// The performance pass, the data lane. Held to the statement as it was (the tree alone) on rows that tie at the page
// boundary: the same rows, in the same order, to the end. A search's statement is not touched.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/treasuryLedgerDb').TreasuryDb }));

function markersBuilder() {
    let head = false;
    const b: Record<string, unknown> = {
        select: (_c: string, o?: { head?: boolean }) => { head = o?.head === true; return b; },
        in: () => b, eq: () => b, order: () => b, range: () => b, limit: () => b,
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
            Promise.resolve(head ? { data: null, count: 0, error: null } : { data: [], count: null, error: null }).then(res, rej),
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
vi.mock('../lib/db/permissionHolders.js', () => ({
    usersHoldingPermission: async () => ({ count: 3, saturated: false, userIds: [] }),
    rolesHoldingPermission: async () => ({ roleIds: [2], saturated: false }),
}));

import { makeTreasuryDb, ledgerRow, type Call, type Row } from './fixtures/treasuryLedgerDb';
import type { LedgerCursor } from '../types';
const P = await import('../lib/db/financePosition');
const { supabase } = await import('../lib/supabaseServer.js');

const ORG = '00000000-0000-4000-8000-000000000001';
const DESK = { id: 4, permissions: ['finance:view', 'finance:approve', 'operations:view'], clearanceLevel: { level: 0 }, limitingMarkers: [] };
const MINE = { id: 11, permissions: ['finance:view', 'finance:deposit'], clearanceLevel: { level: 0 }, limitingMarkers: [] };

/** Entries in sixes and sevens at one instant, some instants apart by microseconds; every third one the member's own. */
const time = (i: number): string => {
    const k = Math.floor(i / 6.5);
    return `2026-09-${String(1 + (k % 28)).padStart(2, '0')}T${String(k % 24).padStart(2, '0')}:00:00.${String(100000 + (k % 5)).padStart(6, '0')}Z`;
};
const entries = (n: number): Row[] => Array.from({ length: n }, (_, i) => ledgerRow({
    organization_id: ORG, account_id: 1, entry_type: i % 2 ? 'deposit' : 'withdrawal', amount: i % 2 ? 10 + i : -(10 + i), status: 'confirmed',
    memo: `ENTRY-${i}`, notes: i % 10 === 0 ? 'fuel for the run' : 'stores', category: 'dues_gifts',
    counterparty_user_id: i % 3 === 0 ? MINE.id : 12, created_by_user_id: i % 4 === 0 ? MINE.id : 3,
    created_at: time(i), updated_at: time(i), approved_at: time(i + 3),
}));

beforeEach(() => {
    const rows = entries(830);
    h.db = makeTreasuryDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: { finances: { enabled: true } } }],
        users: [[3, 'Sato'], [4, 'Ivers'], [11, 'Bea'], [12, 'Cole']].map(([id, name]) => ({ id, organization_id: ORG, name, avatar_url: null, rsi_handle: `h${id}`, deleted_at: null, role_id: 2 })),
        operations: [],
        treasury_accounts: [{ id: 1, organization_id: ORG, name: 'General', type: 'general', balance_cached: 0, is_active: true, updated_at: '2026-09-01T00:00:00.000Z' }],
        treasury_ledger_entries: rows,
    });
});

const pages = (): Call[] => h.db.calls.filter((c) => c.table === 'treasury_ledger_entries' && c.verb === 'select' && !c.head && c.limit !== null && c.orders.length === 2);
const bound = (c: Call) => c.preds.find((p) => p.op === 'lte');
const tree = (c: Call) => c.preds.find((p) => p.op === 'or' || p.op === 'fn');

/** A page as it was asked before: the keyset's logic tree alone. */
async function oldPage(col: 'created_at' | 'approved_at', after: { before: string; beforeId: string }, limit: number, mine: boolean): Promise<string[]> {
    let q = supabase.from('treasury_ledger_entries').select('id').eq('organization_id', ORG);
    if (mine) q = q.or(`counterparty_user_id.eq.${MINE.id},created_by_user_id.eq.${MINE.id}`);
    if (col === 'approved_at') q = q.eq('account_id', 1).in('status', ['confirmed', 'reconciled']).not('approved_at', 'is', null);
    const { data } = await q.or(`${col}.lt.${after.before},and(${col}.eq.${after.before},id.lt.${after.beforeId})`)
        .order(col, { ascending: false }).order('id', { ascending: false }).limit(limit);
    return (data as unknown as Row[]).map((r) => String(r.id));
}

describe('a ledger page past a cursor', () => {
    it('is the old statement\'s rows in its order, to the end, and carries the bound the index starts at', async () => {
        let cursor: LedgerCursor | undefined;
        const seen: string[] = [];
        for (let i = 0; i < 20; i++) {
            h.db.calls.length = 0;
            const r = await P.getLedgerPage(ORG, DESK, { limit: 100, cursor });
            if (r.kind !== 'page') throw new Error('expected a page');
            const [asked] = pages();
            expect(bound(asked)?.val).toBe(cursor?.before);
            expect(bound(asked)?.col).toBe(cursor ? 'created_at' : undefined);
            if (cursor) {
                expect(tree(asked)).toBeDefined();
                expect(r.page.entries.map((e) => e.id)).toEqual(await oldPage('created_at', cursor, 100, false));
            }
            seen.push(...r.page.entries.map((e) => e.id));
            if (!r.page.next) break;
            cursor = r.page.next;
        }
        expect(seen.length).toBe(830);
        expect(new Set(seen).size).toBe(830);
    });

    it("a member's own pages the same", async () => {
        const mine = async (cursor: { before: string; beforeId: string } | null) => {
            const m = await P.getMyMoney(ORG, MINE, cursor);
            if (m.entries.state !== 'ok') throw new Error('unavailable');
            return m.entries.data;
        };
        const first = await mine(null);
        let next = first.next;
        let walked = first.rows.length;
        for (let i = 0; next && i < 60; i++) {
            h.db.calls.length = 0;
            const cursor = { before: next.before, beforeId: next.beforeId };
            const more = await mine(cursor);
            const asked = pages().find((c) => bound(c) !== undefined);
            expect(asked && bound(asked)).toMatchObject({ col: 'created_at', val: cursor.before });
            expect(more.rows.map((e) => e.id)).toEqual(await oldPage('created_at', cursor, 25, true));
            walked += more.rows.length;
            next = more.next;
        }
        expect(walked).toBe(first.total);
        expect(walked).toBeGreaterThan(300);
    });

    it("one account's booked pages, in booking order, on the booking time", async () => {
        const first = await P.getLedgerPage(ORG, DESK, { limit: 100, accountId: 1, status: 'booked' });
        if (first.kind !== 'page' || !first.page.next) throw new Error('expected a page with more');
        expect(first.page.order).toBe('booking');
        h.db.calls.length = 0;
        const second = await P.getLedgerPage(ORG, DESK, { limit: 100, accountId: 1, status: 'booked', cursor: first.page.next });
        if (second.kind !== 'page') throw new Error('expected a page');
        expect(bound(pages()[0])).toMatchObject({ col: 'approved_at', val: first.page.next.before });
        expect(second.page.entries.map((e) => e.id)).toEqual(await oldPage('approved_at', first.page.next, 100, false));
    });

    it('a search past a cursor is asked exactly as it was: no bound is added to it', async () => {
        const first = await P.getLedgerPage(ORG, DESK, { limit: 20, q: 'fuel' });
        if (first.kind !== 'page' || !first.page.next) throw new Error('expected a page with more');
        h.db.calls.length = 0;
        const second = await P.getLedgerPage(ORG, DESK, { limit: 20, q: 'fuel', cursor: first.page.next });
        if (second.kind !== 'page') throw new Error('expected a page');
        expect(second.page.entries.length).toBe(20);
        expect(new Set([...first.page.entries, ...second.page.entries].map((e) => e.id)).size).toBe(40);
        expect(h.db.calls.filter((c) => c.table.includes('finance_ledger_search') || c.verb === 'rpc').length).toBeGreaterThan(0);
        expect(h.db.calls.every((c) => bound(c) === undefined)).toBe(true);
    });

    it('a cursor that is not one is refused before any read of the ledger', async () => {
        await expect(P.getLedgerPage(ORG, DESK, { limit: 20, cursor: { before: '2026-09-01T00:00:00Z,id.gt.0', beforeId: 'x' } })).rejects.toThrow('invalid cursor');
        expect(pages()).toEqual([]);
    });
});
