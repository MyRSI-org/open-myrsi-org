// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// 063's ceiling (treasury_accounts_balance_safe, 23514) at every other writer of a balance: the desk's approve, a transfer, a
// balance moved out of an archived account and a statement's correction say the same plain words as the adjustment and the
// reversal (409, no amount), and nothing is written. The settlement's case is in tests/settlement.test.ts. The real lib/db
// functions over the treasury fake (tests/fixtures/treasuryLedgerDb.ts).
// =============================================================================

import type { TreasuryDb } from './fixtures/treasuryLedgerDb';

const h = vi.hoisted(() => ({ db: null as unknown as TreasuryDb }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));

import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
import { approveLedgerEntry, transferFunds, BALANCE_CEILING_WORDS } from '../lib/db/finances';
import { fileStatement } from '../lib/db/financeStatements';
import { RenderableDenial } from '../lib/errors';

const ORG = '00000000-0000-4000-8000-000000000001';
const ACTOR = 7;
const REQ = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OLD = 3;
const CEILING = { code: '23514', message: 'new row for relation "treasury_accounts" violates check constraint "treasury_accounts_balance_safe"' };

routeRealtimeSignals(() => undefined);

beforeEach(() => {
    h.db = makeTreasuryDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: { finances: { enabled: true } } }],
        users: [{ id: ACTOR, organization_id: ORG, name: 'Treasurer', deleted_at: null }],
        treasury_accounts: [
            { id: 1, organization_id: ORG, name: 'General', type: 'general', game_handle: 'LYRAR_BANK', balance_cached: 1_000_000, is_active: true, created_at: '2026-01-01T00:00:00Z' },
            { id: 2, organization_id: ORG, name: 'Reserve', type: 'reserve', balance_cached: 0, is_active: true, created_at: '2026-01-01T00:00:00Z' },
            { id: OLD, organization_id: ORG, name: 'Old ops float', type: 'ops', balance_cached: 840_000, is_active: false, created_at: '2026-01-01T00:00:00Z' },
        ],
    });
    h.db.ledger().push(ledgerRow({ organization_id: ORG, account_id: 1, entry_type: 'deposit', category: 'dues_gifts', amount: 1_000_000, status: 'confirmed', created_by_user_id: ACTOR }));
});

const ceilingAt = (fn: string) => { h.db.fail = (c) => (c.table === fn ? CEILING : null); };
const caught = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);
const isCeiling = (e: unknown) => {
    expect(e).toBeInstanceOf(RenderableDenial);
    expect((e as RenderableDenial).message).toBe(BALANCE_CEILING_WORDS);
    expect((e as RenderableDenial).httpStatus).toBe(409);
};
const balances = () => [1, 2, OLD].map((id) => h.db.account(id)?.balance_cached);

describe('the ceiling, in words, wherever a balance is written', () => {
    it("the desk's approve: said, the entry still waits", async () => {
        const r = ledgerRow({ organization_id: ORG, account_id: 1, entry_type: 'deposit', category: 'dues_gifts', amount: 40, status: 'pending', created_by_user_id: ACTOR });
        h.db.tables.treasury_ledger_entries.push(r);
        ceilingAt('finance_approve_entry');
        isCeiling(await caught(approveLedgerEntry(ORG, ACTOR, String(r.id))));
        expect(h.db.ledger().find((x) => x.id === r.id)?.status).toBe('pending');
        expect(balances()).toEqual([1_000_000, 0, 840_000]);
    });

    it('a transfer between two active accounts: said, nothing moved', async () => {
        ceilingAt('finance_transfer');
        isCeiling(await caught(transferFunds(ORG, ACTOR, { fromAccountId: 1, toAccountId: 2, amount: 5, reason: 'Float', requestId: REQ })));
        expect(balances()).toEqual([1_000_000, 0, 840_000]);
    });

    it('a balance moved out of an archived account: said, nothing moved', async () => {
        ceilingAt('finance_clear_archived_balance');
        isCeiling(await caught(transferFunds(ORG, ACTOR, { fromAccountId: OLD, toAccountId: 1, amount: 840_000, reason: 'Closing the old float', requestId: REQ })));
        expect(balances()).toEqual([1_000_000, 0, 840_000]);
    });

    it("a statement's correction: said, nothing filed", async () => {
        ceilingAt('finance_file_statement');
        isCeiling(await caught(fileStatement(ORG, ACTOR, { handle: 'LYRAR_BANK', ledgerTotal: 1_000_000, typed: 900_000, reason: 'unrecorded_spend', requestId: REQ })));
        expect(h.db.tables.treasury_statements ?? []).toHaveLength(0);
        expect(balances()).toEqual([1_000_000, 0, 840_000]);
    });

    it('another check constraint is not dressed as the ceiling', async () => {
        h.db.fail = (c) => (c.table === 'finance_transfer' ? { code: '23514', message: 'new row violates check constraint "treasury_ledger_entries_amount_check"' } : null);
        const e = await caught(transferFunds(ORG, ACTOR, { fromAccountId: 1, toAccountId: 2, amount: 5, reason: 'Float', requestId: REQ })) as Error;
        expect(e.message).not.toBe(BALANCE_CEILING_WORDS);
    });
});
