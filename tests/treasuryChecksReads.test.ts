// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// `finance_checks` (lib/db/financeStatements.ts getFinanceChecks) against the treasury fake. Per alt: its accounts
// (case-folded; an archived one only while it holds money), the ledger's figure, what waits on its desk with the sums in
// and out, and its last statement from ONE finance_statement_heads call. The drift line says `agree` only when no account
// is in drift and every account was checked within 26 hours, else the checked count. The open reviews carry an exact
// count. Each block is exact or `unavailable`, never an empty or a zero. The read's gates (finance:view, the Finances
// switch, the Client by role id) run through the real router in tests/financeDispatch.test.ts.
// =============================================================================

import type { TreasuryDb, Row } from './fixtures/treasuryLedgerDb';

const h = vi.hoisted(() => ({ db: null as unknown as TreasuryDb }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => k === 'channel'
            ? () => ({ httpSend: async () => ({ success: true }) })
            : (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));

import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
import { getAltEntryCount, getFinanceChecks } from '../lib/db/financeStatements';

const ORG = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const NOW = Date.parse('2026-11-03T12:00:00Z');
const HOURS = (n: number) => new Date(NOW - n * 3_600_000).toISOString();
const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const S3 = '33333333-3333-4333-8333-333333333333';

const account = (id: number, over: Row = {}): Row => ({
    id, organization_id: ORG, name: `A${id}`, type: 'general', game_handle: null, balance_cached: 0, is_active: true,
    drift_checked_at: HOURS(3), drift_seen_at: null, drift_cached: null, drift_computed: null, ...over,
});
const statement = (id: string, handle: string, filedAt: string, difference: number, over: Row = {}): Row => ({
    id, organization_id: ORG, request_id: id, game_handle: handle, accounts: [], entry_count: 0, ledger_total: 0, typed_total: Math.max(difference, 0),
    difference, reason: difference === 0 ? null : 'unknown', correction_account_id: null, correction_entry_id: null,
    filed_by: 7, filed_at: filedAt, closed_at: null, closed_by: null, close_note: null, ...over,
});

beforeEach(() => {
    h.db = makeTreasuryDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: { finances: { enabled: true } } }],
        treasury_accounts: [
            account(1, { game_handle: 'LYRAR_BANK', balance_cached: 1_000_000, type: 'general' }),
            account(2, { game_handle: 'lyrar_bank', balance_cached: 200_000, type: 'reserve' }),
            account(3, { game_handle: 'LYRAR_BANK', balance_cached: 40_000, is_active: false }),
            account(4, { game_handle: 'LYRAR_BANK', balance_cached: 0, is_active: false }),
            account(5, { game_handle: 'OPS_ALT', balance_cached: 50_000 }),
            account(6, { game_handle: null, balance_cached: 9_000 }),
            account(7, { organization_id: OTHER, game_handle: 'LYRAR_BANK', balance_cached: 70_000 }),
        ],
        treasury_statements: [
            statement(S1, 'LYRAR_BANK', '2026-09-12T10:00:00Z', 0),
            statement(S2, 'lyrar_bank', '2026-09-15T10:00:00Z', -55_000),
            statement(S3, 'OPS_ALT', '2026-09-01T10:00:00Z', 1_000, { closed_at: '2026-09-02T10:00:00Z', closed_by: 8, close_note: 'ok' }),
        ],
    });
    h.db.ledger().push(
        ledgerRow({ organization_id: ORG, account_id: 2, entry_type: 'deposit', amount: 12_000, status: 'pending' }),
        ledgerRow({ organization_id: ORG, account_id: 1, entry_type: 'payout', amount: -55_000, status: 'pending', category: 'payout', counterparty_user_id: 7 }),
        ledgerRow({ organization_id: ORG, account_id: 4, entry_type: 'deposit', amount: 3_000, status: 'receivable', category: 'contract', source: 'marketplace', source_id: 'contract:x:stage:1' }),
        ledgerRow({ organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 99, status: 'confirmed' }),
        ledgerRow({ organization_id: OTHER, account_id: 7, entry_type: 'deposit', amount: 5, status: 'pending' }),
    );
});

const okData = <T>(b: { state: string; data?: T }): T => {
    expect(b.state).toBe('ok');
    return (b as { data: T }).data;
};

describe('per alt', () => {
    it('its accounts case-folded (an archived one only while it holds money), its figure, its desk and its last statement', async () => {
        const alts = okData((await getFinanceChecks(ORG, NOW)).alts);
        expect(alts.map((a) => a.handleKey)).toEqual(['lyrar_bank', 'ops_alt']);
        const [bank, ops] = alts;
        expect(bank.accounts.map((a) => a.id)).toEqual([1, 2, 3]);
        expect(bank.ledgerTotal).toBe(1_240_000);
        expect(bank.waiting).toEqual({ entries: 3, moneyIn: 15_000, moneyOut: 55_000 });
        expect(bank.last).toEqual({ handleKey: 'lyrar_bank', id: S2, filedAt: '2026-09-15T10:00:00Z', difference: -55_000, closedAt: null });
        expect(ops).toMatchObject({ ledgerTotal: 50_000, waiting: { entries: 0, moneyIn: 0, moneyOut: 0 } });
        expect(ops.last?.id).toBe(S3);
    });

    it('the last statements come from ONE heads call over the alts read', async () => {
        await getFinanceChecks(ORG, NOW);
        expect(h.db.rpcs('finance_statement_heads').map((c) => c.args)).toEqual([{ p_org: ORG, p_handles: ['lyrar_bank', 'ops_alt'] }]);
    });

    it('an alt with no statement says none', async () => {
        h.db.tables.treasury_statements.length = 0;
        const alts = okData((await getFinanceChecks(ORG, NOW)).alts);
        expect(alts.every((a) => a.last === null)).toBe(true);
    });
});

describe('one alt\'s booked entries', () => {
    it('the booked rows on the accounts its statement would read, case-folded; a pending row, an archived account at zero and another org count nothing', async () => {
        h.db.ledger().push(
            ledgerRow({ organization_id: ORG, account_id: 3, entry_type: 'deposit', amount: 7, status: 'reversed' }),
            ledgerRow({ organization_id: ORG, account_id: 4, entry_type: 'deposit', amount: 7, status: 'confirmed' }),
            ledgerRow({ organization_id: ORG, account_id: 5, entry_type: 'deposit', amount: 7, status: 'confirmed' }),
        );
        expect(await getAltEntryCount(ORG, 'LyraR_Bank')).toEqual({ handleKey: 'lyrar_bank', entries: 2 });
    });
    it('an alt no account names here is null, even when another org holds it', async () => {
        expect(await getAltEntryCount(ORG, 'NOBODY')).toBeNull();
        expect(await getAltEntryCount(OTHER, 'OPS_ALT')).toBeNull();
    });
    it('a missing org throws (fail closed)', async () => {
        await expect(getAltEntryCount('', 'LYRAR_BANK')).rejects.toThrow(/organizationId is required/);
    });
});

describe('the drift line', () => {
    it("'agree' only when every account was checked within 26 hours and none is in drift", async () => {
        expect(okData((await getFinanceChecks(ORG, NOW)).drift)).toMatchObject({ verdict: 'agree', total: 6, checked: 6, lastCheckedAt: HOURS(3) });
    });

    it('one account checked 27 hours ago: the checked count, never agree', async () => {
        (h.db.account(5) as Row).drift_checked_at = HOURS(27);
        expect(okData((await getFinanceChecks(ORG, NOW)).drift)).toMatchObject({ verdict: 'unchecked', total: 6, checked: 5 });
    });

    it('one account never checked: the checked count', async () => {
        (h.db.account(6) as Row).drift_checked_at = null;
        expect(okData((await getFinanceChecks(ORG, NOW)).drift)).toMatchObject({ verdict: 'unchecked', checked: 5 });
    });

    it('an account in drift: drift, with its two figures', async () => {
        Object.assign(h.db.account(2) as Row, { drift_seen_at: HOURS(8), drift_cached: 200_000, drift_computed: 210_000 });
        const drift = okData((await getFinanceChecks(ORG, NOW)).drift);
        expect(drift.verdict).toBe('drift');
        expect(drift.accounts.find((a) => a.accountId === 2)).toEqual({ accountId: 2, name: 'A2', checkedAt: HOURS(3), seenAt: HOURS(8), cached: 200_000, computed: 210_000 });
    });
});

describe('the open reviews', () => {
    it('an exact count and the oldest first; a closed or agreeing statement is not one', async () => {
        const reviews = okData((await getFinanceChecks(ORG, NOW)).reviews);
        expect(reviews.count).toBe(1);
        expect(reviews.items.map((s) => s.id)).toEqual([S2]);
    });
});

describe('unavailable on failure, never a zero', () => {
    it('the accounts read fails: the alts and the drift line are unavailable; the reviews still read', async () => {
        h.db.fail = (c) => (c.table === 'treasury_accounts' ? { code: '57014', message: 'timeout' } : null);
        const out = await getFinanceChecks(ORG, NOW);
        expect(out.alts).toEqual({ state: 'unavailable' });
        expect(out.drift).toEqual({ state: 'unavailable' });
        expect(out.reviews.state).toBe('ok');
    });

    it('the heads call fails: the alts are unavailable, the drift line still reads', async () => {
        h.db.fail = (c) => (c.verb === 'rpc' && c.table === 'finance_statement_heads' ? { code: '57014', message: 'timeout' } : null);
        const out = await getFinanceChecks(ORG, NOW);
        expect(out.alts).toEqual({ state: 'unavailable' });
        expect(out.drift.state).toBe('ok');
    });

    it('the desk read fails: the alts are unavailable', async () => {
        h.db.fail = (c) => (c.table === 'treasury_ledger_entries' ? { code: '57014', message: 'timeout' } : null);
        expect((await getFinanceChecks(ORG, NOW)).alts).toEqual({ state: 'unavailable' });
    });

    it('the reviews count fails: the reviews are unavailable', async () => {
        // 16.0.6: the count rides the reviews' own statement, so the statement that fails is the counted read.
        h.db.fail = (c) => (c.table === 'treasury_statements' ? { code: '57014', message: 'timeout' } : null);
        expect((await getFinanceChecks(ORG, NOW)).reviews).toEqual({ state: 'unavailable' });
    });

    it('a missing org throws (fail closed)', async () => {
        await expect(getFinanceChecks('', NOW)).rejects.toThrow('organizationId is required');
    });
});
