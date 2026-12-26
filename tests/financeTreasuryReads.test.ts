// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

// =============================================================================
// The reads behind the treasury screens and the writes the slice changed, run against the row-store
// fake of the service client (tests/fixtures/treasuryLedgerDb.ts; PostgREST's 1,000-row cut, exact head
// counts, the or() logic tree, the 010 unique indexes).
//
//   - finance_ledger: a filter the reader may not use is refused BEFORE any read, with the same answer
//     whatever it would have matched (the who- and op-filter oracles); totals are exact past 1,000; a
//     settlement batch is never split by the page; the balance walk agrees with the booked set; every
//     row passes the per-viewer redaction.
//   - finance_member: missing, foreign, departed and Client subjects are one null (the handler's 404).
//   - A figure that could not be read is `unavailable`, never 0.
//   - the account rules: archive only when empty (ACCOUNT_NOT_EMPTY), the alt is an RSI handle, the
//     name is 1–60; text past its bound is refused, never cut.
//   - The minted deposit reference is deterministic and its duplicate is refused in words.
//   - the first run is refused once any account exists (TREASURY_OPEN).
// =============================================================================

import type { TreasuryDb, Row } from './fixtures/treasuryLedgerDb';

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/treasuryLedgerDb').TreasuryDb,
    rpc: {} as Record<string, (args: Record<string, unknown>) => { data: unknown; error: unknown }>,
    holders: { count: 3, saturated: false },
    roles: { member: { id: 2 }, client: { id: 9 } } as { member: { id: number } | null; client: { id: number } | null },
}));

function markersBuilder() {
    let head = false;
    // No markers here: a head count of 0, and (16.0.6, the keyset read) a counted page of none.
    let counted = false;
    const b: Record<string, unknown> = {
        select: (_c: string, o?: { head?: boolean; count?: string }) => { head = o?.head === true; counted = o?.count === 'exact'; return b; },
        in: () => b, eq: () => b, or: () => b, order: () => b, range: () => b, limit: () => b,
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
            Promise.resolve(head ? { data: null, count: 0, error: null } : { data: [], count: counted ? 0 : null, error: null }).then(res, rej),
    };
    return b;
}

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => {
            if (k === 'channel') return () => ({ httpSend: async () => ({ success: true }) });
            if (k === 'from') return (table: string) => (table === 'operation_limiting_markers' ? markersBuilder() : h.db.client.from(table));
            if (k === 'rpc') {
                return (fn: string, args: Record<string, unknown>, opts?: { count?: string }) => (h.rpc[fn] ? h.rpc[fn](args) : h.db.client.rpc(fn, args, opts));
            }
            return (h.db.client as unknown as Record<string | symbol, unknown>)[k];
        },
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/db/common.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    getSystemRoles: async () => h.roles,
}));
vi.mock('../lib/db/permissionHolders.js', () => ({
    usersHoldingPermission: async () => ({ ...h.holders, userIds: [] }),
    rolesHoldingPermission: async () => ({ roleIds: [2], saturated: false }),
}));

import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
import { RenderableDenial, SecurityDenial } from '../lib/errors';
import { depositReference, DEPOSIT_REFERENCE_RE, ownReferenceProblem, RESERVED_REFERENCE_WORDS } from '../lib/depositReference';
const P = await import('../lib/db/financePosition');
const F = await import('../lib/db/finances');

const ORG = '00000000-0000-4000-8000-000000000001';
const OTHER_ORG = '00000000-0000-4000-8000-000000000002';
const OP_SECRET = '11111111-1111-4111-8111-111111111111';   // clearance 5
const OP_OPEN = '22222222-2222-4222-8222-222222222222';     // clearance 0
const OP_NONE = '33333333-3333-4333-8333-333333333333';     // no such operation
const GROUP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SETTLER = 3, APPROVER = 4, BEA = 11, COLE = 12, MOSS = 20, GONE = 21, CLIENT = 22, FOREIGN = 30;

type Viewer = { id: number; permissions: string[]; clearanceLevel: { level: number }; limitingMarkers: Array<{ id: number }> };
const MEMBER: Viewer = { id: MOSS, permissions: ['finance:view', 'operations:view'], clearanceLevel: { level: 0 }, limitingMarkers: [] };
const DESK: Viewer = { id: APPROVER, permissions: ['finance:view', 'finance:approve', 'operations:view'], clearanceLevel: { level: 0 }, limitingMarkers: [] };
const BEA_V: Viewer = { id: BEA, permissions: ['finance:deposit'], clearanceLevel: { level: 0 }, limitingMarkers: [] };

const T0 = Date.UTC(2026, 8, 1, 0, 0, 0);
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();

const settled = (over: Row): Row => ledgerRow({
    organization_id: ORG, account_id: 1, source: 'operation', source_id: OP_SECRET, operation_uuid: OP_SECRET,
    transfer_group_id: GROUP, created_by_user_id: SETTLER, created_at: at(5_000), updated_at: at(5_000), ...over,
});
const dues = (who: number, minute: number, amount = 1_000, status = 'confirmed'): Row => ledgerRow({
    organization_id: ORG, account_id: 1, entry_type: 'deposit', amount, status, memo: `DUES-${who}-${minute}`, category: 'dues_gifts',
    counterparty_user_id: who, created_by_user_id: who, created_at: at(minute), updated_at: at(minute),
    approved_at: status === 'confirmed' ? at(minute) : null,
});

function world(extra: Row[] = [], account: Row = {}): TreasuryDb {
    return makeTreasuryDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'lyrar-ops', features: { finances: { enabled: true } } }],
        users: [
            ...[[SETTLER, 'Sato Renn'], [APPROVER, 'Ivers Mol'], [BEA, 'Bea Quill'], [COLE, 'Cole Dray'], [MOSS, 'Moss Pell']]
                .map(([id, name]) => ({ id, organization_id: ORG, name, avatar_url: null, rsi_handle: `h${id}`, deleted_at: null, role_id: 2 })),
            { id: GONE, organization_id: ORG, name: 'Gone', avatar_url: null, rsi_handle: null, deleted_at: at(1), role_id: 2 },
            { id: CLIENT, organization_id: ORG, name: 'Client', avatar_url: null, rsi_handle: null, deleted_at: null, role_id: 9 },
            { id: FOREIGN, organization_id: OTHER_ORG, name: 'Elsewhere', avatar_url: null, rsi_handle: null, deleted_at: null, role_id: 2 },
        ],
        operations: [
            { id: OP_SECRET, organization_id: ORG, owner_id: SETTLER, clearance_level: 5, name: 'Night Lantern' },
            { id: OP_OPEN, organization_id: ORG, owner_id: SETTLER, clearance_level: 0, name: 'Open Road' },
        ],
        treasury_accounts: [{ id: 1, organization_id: ORG, name: 'General', type: 'general', balance_cached: 0, is_active: true, updated_at: at(0), ...account }],
        treasury_ledger_entries: [
            settled({ entry_type: 'deposit', amount: 3_000_000, status: 'confirmed', category: 'op_earnings', approved_at: at(5_000) }),
            settled({ entry_type: 'payout', amount: -300_000, status: 'pending', category: 'payout', counterparty_user_id: BEA }),
            ledgerRow({
                organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 50_000, status: 'confirmed', category: 'op_earnings',
                source: 'operation', source_id: OP_OPEN, operation_uuid: OP_OPEN, created_by_user_id: SETTLER,
                created_at: at(10), updated_at: at(10), approved_at: at(10),
            }),
            dues(BEA, 20),
            dues(COLE, 21),
            ...extra,
        ],
    });
}

beforeEach(() => {
    h.db = world();
    h.rpc = {};
    h.holders = { count: 3, saturated: false };
    h.roles = { member: { id: 2 }, client: { id: 9 } };
});

const page = async (v: Viewer, f: Partial<import('../lib/db/financePosition').LedgerFilter>) => P.getLedgerPage(ORG, v, { limit: 200, ...f });
const shape = (r: Awaited<ReturnType<typeof page>>) => (r.kind === 'page' ? { kind: 'page', n: r.page.entries.length, total: r.page.total } : r);

describe('finance_ledger — a filter the reader may not use is refused before any read', () => {
    it('another member: the same refusal whether or not they were paid by an operation the reader cannot see', async () => {
        const bea = shape(await page(MEMBER, { who: BEA }));
        const cole = shape(await page(MEMBER, { who: COLE }));
        expect(bea).toEqual({ kind: 'refused', code: 'LEDGER_FILTER_OWN_ONLY', message: 'You can only filter the ledger to entries that name you.' });
        expect(cole).toEqual(bea);
        // The desk may ask about anyone, and gets the rows.
        expect(shape(await page(DESK, { who: BEA }))).toEqual({ kind: 'page', n: 2, total: 2 });
    });

    it('an operation the reader cannot see reads exactly as one that does not exist; a visible one pages', async () => {
        expect(shape(await page(MEMBER, { operationId: OP_SECRET }))).toEqual({ kind: 'not_found' });
        expect(shape(await page(MEMBER, { operationId: OP_NONE }))).toEqual({ kind: 'not_found' });
        expect(shape(await page(MEMBER, { operationId: OP_OPEN }))).toEqual({ kind: 'page', n: 1, total: 1 });
        expect(shape(await page(DESK, { operationId: OP_SECRET }))).toEqual({ kind: 'page', n: 2, total: 2 });
    });

    it('an account that is not the org\'s is one 404', async () => {
        expect(shape(await page(DESK, { accountId: 77 }))).toEqual({ kind: 'not_found' });
    });

    it('every row passes the redaction: a hidden operation\'s rows keep their amount and lose the link and the payee', async () => {
        const r = await page(MEMBER, {});
        if (r.kind !== 'page') throw new Error('expected a page');
        const secret = r.page.entries.filter((e) => e.operationWithheld);
        expect(secret.map((e) => e.amount).sort()).toEqual([-300_000, 3_000_000]);
        for (const e of secret) {
            expect(e.operationUuid).toBeNull();
            expect(e.transferGroupId).toBeNull();
            expect(e.counterpartyUserId).toBeNull();
        }
        const desk = await page(DESK, {});
        if (desk.kind !== 'page') throw new Error('expected a page');
        expect(desk.page.entries.filter((e) => e.operationUuid === OP_SECRET)).toHaveLength(2);
    });
});

describe('finance_ledger — exact past 1,000, batches whole, the walk', () => {
    it('the total is exact past PostgREST\'s 1,000 rows, and the cursor walks every row once', async () => {
        const many = Array.from({ length: 1_234 }, (_, i) => dues(COLE, 100 + i, 10));
        h.db = world(many);
        const seen = new Set<string>();
        let cursor: import('../types').LedgerCursor | undefined;
        let first = true;
        for (let i = 0; i < 20; i++) {
            const r = await page(DESK, { cursor });
            if (r.kind !== 'page') throw new Error('expected a page');
            if (first) {
                expect(r.page.total).toBe(1_239);
                expect(r.page.entries).toHaveLength(200);
                first = false;
            }
            for (const e of r.page.entries) {
                expect(seen.has(e.id)).toBe(false);
                seen.add(e.id);
            }
            if (!r.page.next) break;
            cursor = r.page.next;
        }
        expect(seen.size).toBe(1_239);
    });

    it('a settlement batch at the end of a page is completed, and the next page starts after it', async () => {
        const newer = Array.from({ length: 199 }, (_, i) => dues(COLE, 10_000 + i, 10));
        const batch = Array.from({ length: 5 }, (_, i) => settled({
            entry_type: 'payout', amount: -(i + 1), status: 'pending', category: 'payout', counterparty_user_id: BEA,
            transfer_group_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', created_at: at(9_000), updated_at: at(9_000),
        }));
        h.db = world([...newer, ...batch]);
        const r = await page(DESK, {});
        if (r.kind !== 'page') throw new Error('expected a page');
        const ids = new Set(r.page.entries.map((e) => e.id));
        expect(batch.every((b) => ids.has(b.id as string))).toBe(true);
        expect(r.page.entries).toHaveLength(204);
        expect(r.page.next).not.toBeNull();
        const rest = await page(DESK, { cursor: r.page.next as import('../types').LedgerCursor });
        if (rest.kind !== 'page') throw new Error('expected a page');
        expect(rest.page.entries.some((e) => ids.has(e.id))).toBe(false);
        expect(r.page.entries.length + rest.page.entries.length).toBe(r.page.total);
    });

    it('one account, booked: the balance after each entry walks back from the cached balance to zero across pages', async () => {
        const booked = Array.from({ length: 250 }, (_, i) => dues(COLE, 100 + i, (i % 7) * 100 + 5));
        const pending = dues(BEA, 400, 999, 'pending');
        const all = [...booked, pending];
        h.db = world(all);
        // The booked set on account 1: the world's three confirmed rows and the 250.
        const sum = [3_000_000, 50_000, 1_000, 1_000, ...booked.map((b) => Number(b.amount))].reduce((t, n) => t + n, 0);
        (h.db.account(1) as Row).balance_cached = sum;
        const walked: Array<{ id: string; amount: number; after: number }> = [];
        let cursor: import('../types').LedgerCursor | undefined;
        for (let i = 0; i < 5; i++) {
            const r = await page(DESK, { accountId: 1, status: 'booked', limit: 100, cursor });
            if (r.kind !== 'page') throw new Error('expected a page');
            expect(r.page.order).toBe('booking');
            for (const e of r.page.entries) walked.push({ id: e.id, amount: e.amount, after: (r.page.balanceAfter as Record<string, number>)[e.id] });
            if (!r.page.next) break;
            expect(typeof r.page.next.balance).toBe('number');
            cursor = r.page.next;
        }
        expect(walked).toHaveLength(254);
        expect(walked[0].after).toBe(sum);
        for (let i = 1; i < walked.length; i++) expect(walked[i].after).toBe(walked[i - 1].after - walked[i - 1].amount);
        const last = walked[walked.length - 1];
        expect(last.after - last.amount).toBe(0);
        expect(walked.some((w) => w.id === pending.id)).toBe(false);
    });

    it('a cursor carrying a balance on a page that is not in booking order is stale', async () => {
        expect(await page(DESK, { cursor: { before: at(1), beforeId: randomUUID(), balance: 5 } })).toEqual({ kind: 'stale' });
    });
});

describe('finance_member and finance_my', () => {
    it('missing, foreign, departed and Client subjects are one null; a member reads their figures', async () => {
        for (const id of [999, FOREIGN, GONE, CLIENT]) expect(await P.getMemberMoney(ORG, DESK, id)).toBeNull();
        const bea = await P.getMemberMoney(ORG, DESK, BEA);
        expect(bea?.owedToMe).toEqual({ state: 'ok', data: { amount: 300_000, entries: 1, latestAt: at(5_000) } });
        expect(bea?.paidIn).toEqual({ state: 'ok', data: { amount: 1_000, entries: 1 } });
    });

    it('my own payout from a hidden operation keeps its payee for me; another member\'s figures never reach me', async () => {
        const mine = await P.getMyMoney(ORG, BEA_V);
        expect(mine.entries.state).toBe('ok');
        if (mine.entries.state !== 'ok') return;
        const payout = mine.entries.data.rows.find((e) => e.entryType === 'payout');
        expect(payout?.counterpartyUserId).toBe(BEA);
        expect(payout?.operationWithheld).toBe(true);
        expect(mine.entries.data.rows.every((e) => e.counterpartyUserId === BEA || e.createdByUserId === BEA)).toBe(true);
        expect(mine.depositTargets).toEqual({ state: 'ok', data: [{ id: 1, name: 'General', type: 'general', gameHandle: null, referenceSeq: 1 }] });
        // The slug the deposit dialog mints the same reference from, for a member who may record.
        expect(mine.referenceSlug).toBe('lyrar-ops');
        expect((await P.getMyMoney(ORG, { ...BEA_V, permissions: [] })).referenceSlug).toBeNull();
    });

    it('A saturated holder count is unavailable, never a number', async () => {
        h.holders = { count: 2_000, saturated: true };
        const mine = await P.getMyMoney(ORG, BEA_V);
        expect(mine.confirmers).toEqual({ state: 'unavailable' });
    });
});

describe('finance_position —', () => {
    const rollup = () => ({ data: [], error: null });
    it('a commitments read that failed leaves committed AND available unavailable; held still reads', async () => {
        h.rpc = {
            finance_commitments: () => ({ data: null, error: { code: '57014', message: 'timeout' } }),
            finance_rollup: rollup,
            finance_overview_stats: () => ({ data: [{ pending_deposits_count: 0, pending_deposits_amount: 0 }], error: null }),
        };
        const pos = await P.getFinancePosition(ORG, MEMBER);
        expect(pos.held.state).toBe('ok');
        expect(pos.committed).toEqual({ state: 'unavailable' });
        expect(pos.available).toEqual({ state: 'unavailable' });
    });

    it('a roll-up over its row cap is unavailable, never a part; a payout line of a hidden operation keeps its amount', async () => {
        h.rpc = {
            finance_commitments: () => ({ data: [{ entry_type: 'payout', source: 'operation', source_id: OP_SECRET, operation_uuid: OP_SECRET, entries: 1, total: 300_000, oldest: at(5_000) }], error: null }),
            finance_rollup: () => ({ data: Array.from({ length: P.FUNCTION_ROW_CAP + 1 }, () => ({ bucket: '2026-09-01', category: null, money_in: 1, money_out: 0, entries: 1 })), error: null }),
            finance_overview_stats: () => ({ data: [{ pending_deposits_count: 0, pending_deposits_amount: 0 }], error: null }),
        };
        const pos = await P.getFinancePosition(ORG, MEMBER);
        expect(pos.whereItWent).toEqual({ state: 'unavailable' });
        expect(pos.thirtyDayNet).toEqual({ state: 'unavailable' });
        expect(pos.committed).toEqual({ state: 'ok', data: { total: 300_000, lines: [expect.objectContaining({ operationId: null, operationWithheld: true, total: 300_000 })] } });
    });
});

describe('the account rules', () => {
    const refusal = async (p: Promise<unknown>) => {
        try { await p; return 'written'; } catch (e) {
            if (e instanceof RenderableDenial) return { code: e.clientCode, status: e.httpStatus, message: e.message };
            if (e instanceof SecurityDenial) return { security: e.message };
            return { error: (e as Error).message };
        }
    };

    it('an account with money, or with anything waiting on it, is never archived; an empty one is', async () => {
        (h.db.account(1) as Row).balance_cached = 5;
        expect(await refusal(F.updateTreasuryAccount(ORG, { id: 1, isActive: false }))).toEqual({ code: 'ACCOUNT_NOT_EMPTY', status: 409, message: 'Move its balance out first.' });
        (h.db.account(1) as Row).balance_cached = 0;
        expect(await refusal(F.updateTreasuryAccount(ORG, { id: 1, isActive: false }))).toEqual({ code: 'ACCOUNT_NOT_EMPTY', status: 409, message: "Clear what's waiting on it first." });
        // No pending row on account 2: archived.
        await F.createTreasuryAccount(ORG, { name: 'Ops fund', type: 'ops' });
        const made = (await F.listTreasuryAccounts(ORG)).find((a) => a.name === 'Ops fund');
        (h.db.account(made!.id) as Row).balance_cached = 0; // the column's default (the fake writes no defaults)
        expect((await F.updateTreasuryAccount(ORG, { id: made!.id, isActive: false })).isActive).toBe(false);
        expect(await refusal(F.updateTreasuryAccount(ORG, { id: 4242, isActive: false }))).toEqual({ security: 'Treasury account does not belong to this organization.' });
    });

    it('the alt is an RSI handle or nothing; the name is 1–60; refused, never cut', async () => {
        expect(await refusal(F.createTreasuryAccount(ORG, { name: 'A', gameHandle: 'not a handle' }))).toEqual({ error: "Type the alt's in-game handle: letters, digits, _ and -, up to 60." });
        expect(await refusal(F.createTreasuryAccount(ORG, { name: 'x'.repeat(61) }))).toEqual({ error: "Keep the account's name to 60 characters." });
        expect(await refusal(F.createTreasuryAccount(ORG, { name: '   ' }))).toEqual({ error: 'Name the account.' });
        const ok = await F.createTreasuryAccount(ORG, { name: 'Bank', gameHandle: ' LYRAR_BANK ' });
        expect(ok.gameHandle).toBe('LYRAR_BANK');
    });

    it('the first run is refused once any account exists', async () => {
        expect(await refusal(F.openTreasury(ORG, SETTLER, { gameHandle: 'LYRAR_BANK', openingBalance: 0 }))).toEqual({
            code: 'TREASURY_OPEN', status: 409, message: 'The treasury is already set up. Add an account in Accounts & rules instead.',
        });
    });

    it('a fresh treasury opens with its General account and its alt', async () => {
        h.db = makeTreasuryDb({ organizations: [{ id: ORG, name: 'Org', slug: 'lyrar', features: {} }] });
        const out = await F.openTreasury(ORG, SETTLER, { gameHandle: 'LYRAR_BANK', openingBalance: 0 });
        expect(out.account).toEqual(expect.objectContaining({ name: 'General', type: 'general', gameHandle: 'LYRAR_BANK' }));
        expect(out.opening).toBeNull();
        expect(await refusal(F.openTreasury(ORG, SETTLER, { openingBalance: -1 }))).toEqual({ error: 'Enter what the alt holds now as a whole number of aUEC, 0 or more.' });
    });
});

describe('deposits and the text bounds', () => {
    const refusal = async (p: Promise<unknown>) => {
        try { await p; return 'written'; } catch (e) {
            if (e instanceof RenderableDenial) return { code: e.clientCode, status: e.httpStatus, message: e.message };
            return { error: (e as Error).message };
        }
    };

    it('the reference is deterministic, shaped XXXX-NNNNN, and differs when any input does', () => {
        const a = depositReference('lyrar-ops', BEA, 1, 25_000, 0);
        expect(a).toMatch(DEPOSIT_REFERENCE_RE);
        expect(a.slice(0, 4)).toBe('LYRA');
        expect(depositReference('lyrar-ops', BEA, 1, 25_000, 0)).toBe(a);
        const others = [depositReference('lyrar-ops', COLE, 1, 25_000, 0), depositReference('lyrar-ops', BEA, 2, 25_000, 0),
            depositReference('lyrar-ops', BEA, 1, 25_001, 0), depositReference('other', BEA, 1, 25_000, 0), depositReference('lyrar-ops', BEA, 1, 25_000, 1)];
        for (const o of others) expect(o).not.toBe(a);
        expect(depositReference('ab', BEA, 1, 1, 0).slice(0, 4)).toBe('ABXX');
        expect(ownReferenceProblem('ab')).not.toBeNull();
        expect(ownReferenceProblem('x'.repeat(41))).not.toBeNull();
        expect(ownReferenceProblem('PAY-ME')).toBeNull();
    });

    it('a generated reference is minted by the server; the same deposit twice is refused in words', async () => {
        const entry = await F.submitDeposit(ORG, BEA, { accountId: 1, amount: 25_000, reference: 'generated' });
        expect(entry.memo).toBe(depositReference('lyrar-ops', BEA, 1, 25_000, 1));
        expect(await refusal(F.submitDeposit(ORG, BEA, { accountId: 1, amount: 25_000, reference: 'generated', memo: 'ignored' }))).toEqual({
            code: 'DEPOSIT_PENDING', status: 409,
            message: `There's already a pending deposit of 25,000 aUEC with reference ${entry.memo}. Wait for it to be reviewed, or use your own reference.`,
        });
        expect(await refusal(F.submitDeposit(ORG, BEA, { accountId: 1, amount: 25_000, reference: 'minted' }))).toEqual({ error: 'Choose a generated reference or your own.' });
    });

    it('free text past its bound is refused, never cut', async () => {
        expect(await refusal(F.submitDeposit(ORG, BEA, { accountId: 1, amount: 5, memo: 'MINE-1', notes: 'n'.repeat(501) }))).toEqual({ error: 'Keep the note under 500 characters.' });
        expect(await refusal(F.submitDeposit(ORG, BEA, { accountId: 1, amount: 5, memo: 'MINE-1', counterpartyText: 'c'.repeat(101) }))).toEqual({ error: 'Keep the name under 100 characters.' });
        expect(await refusal(F.submitWithdrawal(ORG, BEA, { accountId: 1, amount: 5, reason: 'r'.repeat(501) }))).toEqual({ error: 'Keep the reason under 500 characters.' });
        expect(await refusal(F.submitDeposit(ORG, BEA, { accountId: 1, amount: 5, memo: 'n'.repeat(500) }))).not.toBe('written');
        expect(await refusal(F.submitDeposit(ORG, BEA, { accountId: 1, amount: 5, memo: 'MINE-1', notes: 'n'.repeat(500) }))).toBe('written');
    });

    it('nothing new lands on an archived account, and a foreign one is a security denial', async () => {
        (h.db.account(1) as Row).is_active = false;
        expect(await refusal(F.submitDeposit(ORG, BEA, { accountId: 1, amount: 5, memo: 'MINE-2' }))).toEqual({ error: 'That account is archived. Pick another.' });
        await expect(F.submitDeposit(ORG, BEA, { accountId: 4242, amount: 5, memo: 'MINE-3' })).rejects.toBeInstanceOf(SecurityDenial);
    });
});

describe('holds', () => {
    const outcome = async (p: Promise<unknown>) => {
        try { await p; return 'written'; } catch (e) {
            if (e instanceof RenderableDenial) return { code: e.clientCode, status: e.httpStatus, message: e.message };
            if (e instanceof SecurityDenial) return { security: e.message };
            return { error: (e as Error).message };
        }
    };
    const withMemo = (memo: string) => h.db.ledger().filter((r) => r.memo === memo);
    const OPEN_WORDS = 'The treasury is already set up. Add an account in Accounts & rules instead.';

    it("Another member's minted reference cannot be typed as one's own, pending or not, in any spelling", async () => {
        const beas = depositReference('lyrar-ops', BEA, 1, 250_000, 1);
        const spellings = [beas, beas.toLowerCase(), beas.replace('-', ''), ` ${beas.replace('-', ' - ')} `];
        for (const s of spellings) {
            expect(await outcome(F.submitDeposit(ORG, COLE, { accountId: 1, amount: 250_000, reference: 'own', memo: s }))).toEqual({ error: RESERVED_REFERENCE_WORDS });
        }
        expect(withMemo(beas)).toHaveLength(0);
        const mine = await F.submitDeposit(ORG, BEA, { accountId: 1, amount: 250_000, reference: 'generated' });
        expect(mine.memo).toBe(beas);
        // The same answer now that Bea's is pending: the refusal tells Cole nothing about her.
        expect(await outcome(F.submitDeposit(ORG, COLE, { accountId: 1, amount: 250_000, reference: 'own', memo: beas }))).toEqual({ error: RESERVED_REFERENCE_WORDS });
        expect(withMemo(beas)).toEqual([expect.objectContaining({ created_by_user_id: BEA, counterparty_user_id: BEA, status: 'pending' })]);
        expect(await outcome(F.submitDeposit(ORG, COLE, { accountId: 1, amount: 5, reference: 'own', memo: 'COLE-DUES-OCT' }))).toBe('written');
    });

    it('A booked deposit moves the sequence, so the same dues later carry a new reference; a used one is refused', async () => {
        const first = await F.submitDeposit(ORG, BEA, { accountId: 1, amount: 100_000, reference: 'generated' });
        await F.rejectLedgerEntry(ORG, APPROVER, first.id, 'not found yet');
        // Rejected: the sequence holds, so re-recording the same transfer keeps the reference in its note.
        const again = await F.submitDeposit(ORG, BEA, { accountId: 1, amount: 100_000, reference: 'generated' });
        expect(again.memo).toBe(first.memo);
        expect(await F.approveLedgerEntry(ORG, APPROVER, again.id)).toBe(true);
        const next = await F.submitDeposit(ORG, BEA, { accountId: 1, amount: 100_000, reference: 'generated' });
        expect(next.memo).not.toBe(again.memo);
        expect(next.memo).toBe(depositReference('lyrar-ops', BEA, 1, 100_000, 2));
        // A dialog still on the old sequence: its reference is already on a booked row, so it is refused.
        expect(await outcome(F.submitDeposit(ORG, BEA, { accountId: 1, amount: 100_000, reference: 'generated', referenceSeq: 1 }))).toEqual({
            code: 'REFERENCE_USED', status: 409, message: 'That reference was used for an earlier deposit. Open the deposit again for a new one.',
        });
        expect(await outcome(F.submitDeposit(ORG, BEA, { accountId: 1, amount: 7, reference: 'generated', referenceSeq: 3 }))).toEqual({ error: 'That reference is out of date. Open the deposit again.' });
        const sent = await F.submitDeposit(ORG, BEA, { accountId: 1, amount: 9, reference: 'generated', referenceSeq: 1 });
        expect(sent.memo).toBe(depositReference('lyrar-ops', BEA, 1, 9, 1));
        const mine = await P.getMyMoney(ORG, BEA_V);
        expect(mine.depositTargets).toEqual({ state: 'ok', data: [expect.objectContaining({ id: 1, referenceSeq: 2 })] });
    });

    it('An archive and a claim cannot cross; nothing new lands on, and nothing is booked onto, an archived account', async () => {
        await F.createTreasuryAccount(ORG, { name: 'Ops fund', type: 'ops' });
        const ops = (await F.listTreasuryAccounts(ORG)).find((a) => a.name === 'Ops fund') as { id: number };
        (h.db.account(ops.id) as Row).balance_cached = 0;
        h.db.tables.treasury_ledger_entries.push(ledgerRow({
            organization_id: ORG, account_id: ops.id, entry_type: 'deposit', amount: 500, status: 'pending', memo: 'RACE-1',
            created_by_user_id: MOSS, counterparty_user_id: MOSS, created_at: at(9_000), updated_at: at(9_000),
        }));
        // The archive is ONE call under the account's row lock: the claim already waiting refuses it, and the server writes
        // no account row of its own (no archive-then-put-back).
        const accountWrites = h.db.writes('treasury_accounts').length;
        expect(await outcome(F.updateTreasuryAccount(ORG, { id: ops.id, isActive: false }))).toEqual({ code: 'ACCOUNT_NOT_EMPTY', status: 409, message: "Clear what's waiting on it first." });
        expect(h.db.rpcs('finance_archive_account').map((c) => c.args)).toEqual([{ p_org: ORG, p_account: ops.id }]);
        expect(h.db.writes('treasury_accounts')).toHaveLength(accountWrites);
        expect(h.db.account(ops.id)?.is_active).not.toBe(false);
        // A claim whose account is archived between the writer's check and its insert: the database refuses it, in
        // ACCOUNT_ARCHIVED's words, and nothing is written.
        h.db.beforeWrite = (call) => { if (call.table === 'treasury_ledger_entries' && call.verb === 'insert') (h.db.account(ops.id) as Row).is_active = false; };
        const rows = h.db.ledger().length;
        expect(await outcome(F.submitDeposit(ORG, MOSS, { accountId: ops.id, amount: 70, memo: 'RACE-2' })))
            .toEqual({ code: 'ACCOUNT_ARCHIVED', status: 409, message: 'That account is archived, so nothing more is booked on it. Mark this entry Not there or Decline it on the desk, or record the correction on an active account.' });
        expect(h.db.ledger()).toHaveLength(rows);
        h.db.beforeWrite = () => {};
        // A claim v15 left on an account it archived: it stays a claim and is never booked there.
        const claim = withMemo('RACE-1')[0];
        const archived = { code: 'ACCOUNT_ARCHIVED', status: 409, message: 'That account is archived, so nothing more is booked on it. Mark this entry Not there or Decline it on the desk, or record the correction on an active account.' };
        expect(await outcome(F.approveLedgerEntry(ORG, APPROVER, String(claim.id)))).toEqual(archived);
        expect(h.db.account(ops.id)?.balance_cached).toBe(0);
        expect(claim.status).toBe('pending');
        const booked = h.db.ledger().find((r) => r.memo === `DUES-${BEA}-20`) as Row;
        (h.db.account(1) as Row).is_active = false;
        expect(await outcome(F.reverseLedgerEntry(ORG, APPROVER, String(booked.id), 'wrong'))).toEqual(archived);
        expect(booked.status).toBe('confirmed');
        // An adjustment whose account is archived between its check and its insert is not applied.
        (h.db.account(1) as Row).is_active = true;
        const before = h.db.account(1)?.balance_cached;
        h.db.beforeWrite = (call) => { if (call.table === 'treasury_ledger_entries' && call.verb === 'insert') (h.db.account(1) as Row).is_active = false; };
        expect(await outcome(F.recordAdjustment(ORG, APPROVER, { accountId: 1, amount: 40, reason: 'count' }))).toEqual(archived);
        expect(h.db.account(1)?.balance_cached).toBe(before);
    });

    it('Two first runs at once make one treasury and record its opening balance once', async () => {
        const fresh = () => makeTreasuryDb({ organizations: [{ id: ORG, name: 'Org', slug: 'lyrar', features: {} }] });
        const raceWith = (otherId: number) => {
            let raced = false;
            h.db.beforeWrite = (call) => {
                if (!raced && call.table === 'treasury_accounts' && call.verb === 'insert') {
                    raced = true;
                    h.db.tables.treasury_accounts.push({ id: otherId, organization_id: ORG, name: 'General', type: 'general', balance_cached: 0, is_active: true, updated_at: at(0) });
                }
            };
        };
        h.db = fresh();
        raceWith(7); // the other run's account is the org's first
        expect(await outcome(F.openTreasury(ORG, SETTLER, { openingBalance: 2_000_000 }))).toEqual({ code: 'TREASURY_OPEN', status: 409, message: OPEN_WORDS });
        expect(h.db.tables.treasury_accounts.map((a) => a.id)).toEqual([7]);
        expect(h.db.ledger()).toHaveLength(0);
        h.db = fresh();
        raceWith(5_000); // this run's account is the first: it goes on
        const out = await F.openTreasury(ORG, SETTLER, { openingBalance: 2_000_000 });
        expect(out.opening?.amount).toBe(2_000_000);
        expect(h.db.ledger()).toHaveLength(1);
    });

    it('A closed window keeps booking order, filters the booking time at both ends, and walks from the balance at its end', async () => {
        const late = ledgerRow({
            organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 700, status: 'confirmed', memo: 'LATE-1', category: 'dues_gifts',
            created_by_user_id: COLE, counterparty_user_id: COLE, created_at: at(-60), updated_at: at(2_000), approved_at: at(2_000),
        });
        h.db = world([late]);
        (h.db.account(1) as Row).balance_cached = 3_000_000 + 50_000 + 1_000 + 1_000 + 700;
        const open = await page(DESK, { accountId: 1, status: 'booked', from: at(0) });
        const closed = await page(DESK, { accountId: 1, status: 'booked', from: at(0), to: at(3_000) });
        if (open.kind !== 'page' || closed.kind !== 'page') throw new Error('expected pages');
        expect(open.page.order).toBe('booking');
        expect(closed.page.order).toBe('booking');
        expect(open.page.entries.some((e) => e.id === late.id)).toBe(true);
        expect(closed.page.entries.map((e) => e.amount)).toEqual([700, 1_000, 1_000, 50_000]);
        const after = closed.page.balanceAfter as Record<string, number>;
        expect(after[late.id as string]).toBe(52_700);
        const lastEntry = closed.page.entries[closed.page.entries.length - 1];
        expect(after[lastEntry.id] - lastEntry.amount).toBe(0);
    });

    it('A committed line names its operation only to a reader who may see it', async () => {
        h.rpc = {
            finance_commitments: () => ({ data: [
                { entry_type: 'payout', source: 'operation', source_id: OP_OPEN, operation_uuid: OP_OPEN, entries: 11, total: 110_000, oldest: at(10) },
                { entry_type: 'payout', source: 'operation', source_id: OP_SECRET, operation_uuid: OP_SECRET, entries: 1, total: 300_000, oldest: at(5_000) },
            ], error: null }),
            finance_rollup: () => ({ data: [], error: null }),
            finance_overview_stats: () => ({ data: [{ pending_deposits_count: 0, pending_deposits_amount: 0 }], error: null }),
        };
        const lines = async (v: Viewer) => {
            const pos = await P.getFinancePosition(ORG, v);
            if (pos.committed.state !== 'ok') throw new Error('expected committed');
            return pos.committed.data.lines.map((l) => ({ id: l.operationId, name: l.operationName, withheld: l.operationWithheld }));
        };
        expect(await lines(MEMBER)).toEqual([{ id: OP_OPEN, name: 'Open Road', withheld: false }, { id: null, name: null, withheld: true }]);
        // The desk keeps the id it is exempt for; the name of an operation it cannot see is not sent.
        expect(await lines(DESK)).toEqual([{ id: OP_OPEN, name: 'Open Road', withheld: false }, { id: OP_SECRET, name: null, withheld: false }]);
    });

    it('The overview falls back only for a missing function, and never totals a read that may have been cut', async () => {
        h.rpc = { finance_overview_stats: () => ({ data: null, error: { code: '57014', message: 'timeout' } }) };
        await expect(F.getFinancesOverview(ORG, DESK)).rejects.toThrow('Failed to load the treasury figures');
        h.rpc = { finance_overview_stats: () => ({ data: null, error: { code: 'PGRST202', message: 'missing' } }) };
        await expect(F.getFinancesOverview(ORG, DESK)).resolves.toEqual(expect.objectContaining({ pendingWithdrawalsCount: 1 }));
        h.db = world(Array.from({ length: 1_000 }, (_, i) => dues(COLE, 30 + i, 1, 'pending')));
        await expect(F.getFinancesOverview(ORG, DESK)).rejects.toThrow('Too many pending entries to total here.');
    });

    it('A release notice keeps its link only for a reader who can open it', async () => {
        const { releaseLinkOpensFor } = await import('../lib/db/releaseNotices');
        expect(releaseLinkOpensFor('?view=finances&page=accounts', ['finance:manage', 'admin:config:roles'])).toBe(false);
        expect(releaseLinkOpensFor('?view=finances&page=accounts', ['finance:view', 'finance:manage'])).toBe(true);
        // A page needs its own permission too (the desk's approve, Accounts' manage); one member's money is approve's.
        expect(releaseLinkOpensFor('?view=finances&page=accounts', ['finance:view'])).toBe(false);
        expect(releaseLinkOpensFor('?view=finances&page=desk', ['finance:view'])).toBe(false);
        expect(releaseLinkOpensFor('?view=finances&page=desk', ['finance:view', 'finance:approve'])).toBe(true);
        expect(releaseLinkOpensFor('?view=finances&page=member&who=4', ['finance:approve'])).toBe(true);
        expect(releaseLinkOpensFor('me', [])).toBe(true);
        // Finances opens for every member (My money); a treasury page still needs finance:view and its own permission.
        expect(releaseLinkOpensFor('?view=finances&page=money', [])).toBe(true);
        expect(releaseLinkOpensFor('?view=finances&page=ledger', [])).toBe(false);
        expect(releaseLinkOpensFor('?view=finances', [])).toBe(false);
    });
});
