// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The reading: never delete (the ledger is append-only and its rows name the account); an archived account that still
// holds money (v15 data) is cleared by ONE signed entry.
//   - Move the balance: its WHOLE balance into an active account, two confirmed legs under the request id;
//   - Write it off: ONE CORRECTION of exactly −balance, signed by its author.
// Since 025 each is ONE call, finance_clear_archived_balance, under the account's lock; the account stays archived.
// Nothing else is ever booked onto an archived account, and archiving one that holds money stays refused on the server.
// Against lib/db/finances.ts and the treasury fake (025's finance_clear_archived_balance and archive, 010's functions).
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
import { transferFunds, recordAdjustment, updateTreasuryAccount, ARCHIVED_BALANCE_WORDS } from '../lib/db/finances';
import { RenderableDenial } from '../lib/errors';

const ORG = '00000000-0000-4000-8000-000000000001';
const ACTOR = 7;
const REQ = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OLD = 3;       // archived, still holding 840,000 (v15)
const UNDER = 5;     // archived, 1,200 below zero (v15)
const EMPTY = 4;     // archived at zero

beforeEach(() => {
    h.db = makeTreasuryDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: { finances: { enabled: true } } }],
        users: [{ id: ACTOR, organization_id: ORG, name: 'Treasurer', deleted_at: null }],
        treasury_accounts: [
            { id: 1, organization_id: ORG, name: 'General', type: 'general', balance_cached: 1_000_000, is_active: true },
            { id: 2, organization_id: ORG, name: 'Reserve', type: 'reserve', balance_cached: 0, is_active: true },
            { id: OLD, organization_id: ORG, name: 'Old ops float', type: 'ops', balance_cached: 840_000, is_active: false },
            { id: EMPTY, organization_id: ORG, name: 'Contract pot', type: 'project', balance_cached: 0, is_active: false },
            { id: UNDER, organization_id: ORG, name: 'Overdrawn', type: 'general', balance_cached: -1_200, is_active: false },
        ],
    });
});

const refusal = async (p: Promise<unknown>) => {
    try { await p; return 'written'; } catch (e) {
        if (e instanceof RenderableDenial) return { code: e.clientCode, status: e.httpStatus, message: e.message };
        return { error: (e as Error).message };
    }
};
const booked = () => h.db.ledger().filter((r) => r.status === 'confirmed');
const acct = (id: number) => h.db.account(id) as Row;

describe('archiving stays refused on the server while an account holds money (a client check is never the rule)', () => {
    it.each([[1, 'above zero'], [2, 'below zero']])('account %s: %s', async (_n, label) => {
        (acct(2) as Row).balance_cached = label === 'above zero' ? 5 : -5;
        expect(await refusal(updateTreasuryAccount(ORG, { id: 2, isActive: false }))).toEqual({ code: 'ACCOUNT_NOT_EMPTY', status: 409, message: 'Move its balance out first.' });
        expect(acct(2).is_active).toBe(true);
    });
});

describe('Write it off: one signed correction to zero', () => {
    it('books ONE confirmed CORRECTION of exactly −balance, signed by its author; the account stays archived at zero', async () => {
        const entry = await recordAdjustment(ORG, ACTOR, { accountId: OLD, amount: -840_000, reason: 'The alt was sold before v16' });
        expect(entry).toMatchObject({ accountId: OLD, entryType: 'adjustment', amount: -840_000, status: 'confirmed', category: 'correction', createdByUserId: ACTOR, approvedByUserId: ACTOR, notes: 'The alt was sold before v16' });
        expect(acct(OLD)).toMatchObject({ balance_cached: 0, is_active: false });
        expect(booked()).toHaveLength(1);
    });

    it('below zero: the correction adds back exactly what is missing', async () => {
        await recordAdjustment(ORG, ACTOR, { accountId: UNDER, amount: 1_200, reason: 'Never existed in game' });
        expect(acct(UNDER)).toMatchObject({ balance_cached: 0, is_active: false });
    });

    it('any other amount is refused, nothing is booked and nothing is left waiting', async () => {
        expect(await refusal(recordAdjustment(ORG, ACTOR, { accountId: OLD, amount: -800_000, reason: 'Part of it' })))
            .toEqual({ code: 'ARCHIVED_BALANCE_CHANGED', status: 409, message: ARCHIVED_BALANCE_WORDS.changed });
        expect(h.db.ledger()).toHaveLength(0);
        expect(acct(OLD).balance_cached).toBe(840_000);
    });

    it('a reason is required, as for every adjustment', async () => {
        expect(await refusal(recordAdjustment(ORG, ACTOR, { accountId: OLD, amount: -840_000, reason: '  ' }))).toEqual({ error: 'Say why the balance is being adjusted.' });
        expect(h.db.ledger()).toHaveLength(0);
    });

    it('refused while anything waits on the account', async () => {
        h.db.ledger().push(ledgerRow({ organization_id: ORG, account_id: OLD, entry_type: 'deposit', amount: 10, status: 'pending' }));
        expect(await refusal(recordAdjustment(ORG, ACTOR, { accountId: OLD, amount: -840_000, reason: 'x' })))
            .toEqual({ code: 'ACCOUNT_NOT_EMPTY', status: 409, message: ARCHIVED_BALANCE_WORDS.waiting });
        expect(acct(OLD).balance_cached).toBe(840_000);
    });

    it('an archived account at zero takes no adjustment at all (the archive rule, unchanged)', async () => {
        expect(await refusal(recordAdjustment(ORG, ACTOR, { accountId: EMPTY, amount: 500, reason: 'x' }))).toEqual({ error: 'That account is archived. Pick another.' });
        expect(h.db.ledger()).toHaveLength(0);
    });

    it('an active account adjusts exactly as before', async () => {
        await recordAdjustment(ORG, ACTOR, { accountId: 1, amount: -1_000, reason: 'Correction' });
        expect(acct(1).balance_cached).toBe(999_000);
    });
});

describe('Move the balance: all of it, in one call', () => {
    const move = (over: Partial<Parameters<typeof transferFunds>[2]> = {}) =>
        transferFunds(ORG, ACTOR, { fromAccountId: OLD, toAccountId: 1, amount: 840_000, reason: 'Closing the old float', requestId: REQ, ...over });

    it('two confirmed transfer legs under the request id; the account is left archived at zero', async () => {
        expect(await move()).toEqual({ groupId: REQ });
        const legs = h.db.ledger().filter((r) => r.entry_type === 'transfer');
        expect(legs.map((l) => [l.account_id, l.amount, l.status, l.created_by_user_id])).toEqual([[OLD, -840_000, 'confirmed', ACTOR], [1, 840_000, 'confirmed', ACTOR]]);
        expect(acct(OLD)).toMatchObject({ balance_cached: 0, is_active: false });
        expect(acct(1).balance_cached).toBe(1_840_000);
    });

    it('a retry of the same move answers the same group and moves nothing twice', async () => {
        await move();
        expect(await move()).toEqual({ groupId: REQ });
        expect(h.db.ledger().filter((r) => r.entry_type === 'transfer')).toHaveLength(2);
        expect(acct(1).balance_cached).toBe(1_840_000);
        expect(acct(OLD).is_active).toBe(false);
    });

    it('less than the whole balance is refused; nothing moves and it stays archived', async () => {
        // The dialog sends the balance it showed, so another amount is a stale read: "open it again".
        expect(await refusal(move({ amount: 800_000 }))).toEqual({ code: 'ARCHIVED_BALANCE_CHANGED', status: 409, message: ARCHIVED_BALANCE_WORDS.changed });
        expect(h.db.ledger()).toHaveLength(0);
        expect(acct(OLD)).toMatchObject({ balance_cached: 840_000, is_active: false });
    });

    it('into another archived account: refused, and the source stays archived as it was', async () => {
        const r = await refusal(move({ toAccountId: EMPTY }));
        expect(r).toMatchObject({ code: 'TRANSFER_REFUSED', status: 409 });
        expect(h.db.ledger()).toHaveLength(0);
        expect(acct(OLD)).toMatchObject({ balance_cached: 840_000, is_active: false });
    });

    it('below zero there is nothing to move out (Write it off instead)', async () => {
        expect(await refusal(move({ fromAccountId: UNDER, amount: 1_200 }))).toMatchObject({ code: 'ARCHIVED_BALANCE_CHANGED', status: 409 });
        expect(acct(UNDER)).toMatchObject({ balance_cached: -1_200, is_active: false });
    });

    it('refused while anything waits on it; it stays archived', async () => {
        h.db.ledger().push(ledgerRow({ organization_id: ORG, account_id: OLD, entry_type: 'deposit', amount: 10, status: 'receivable' }));
        expect(await refusal(move())).toEqual({ code: 'ACCOUNT_NOT_EMPTY', status: 409, message: ARCHIVED_BALANCE_WORDS.waiting });
        expect(acct(OLD)).toMatchObject({ balance_cached: 840_000, is_active: false });
    });

    it('between two active accounts nothing changed', async () => {
        expect(await move({ fromAccountId: 1, toAccountId: 2, amount: 250_000 })).toEqual({ groupId: REQ });
        expect([acct(1).balance_cached, acct(2).balance_cached]).toEqual([750_000, 250_000]);
    });
});

describe('025: each clearing is ONE call under the account\'s lock (finance_clear_archived_balance), never reopen-transfer-rearchive', () => {
    it('a move is one call with the balance the dialog showed and the request id; the server writes no account or ledger row itself', async () => {
        await transferFunds(ORG, ACTOR, { fromAccountId: OLD, toAccountId: 1, amount: 840_000, reason: 'Closing the old float', requestId: REQ });
        expect(h.db.rpcs('finance_clear_archived_balance').map((c) => c.args)).toEqual([{
            p_org: ORG, p_actor: ACTOR, p_account: OLD, p_balance: 840_000, p_to: 1, p_reason: 'Closing the old float', p_counterparty: null, p_request: REQ,
        }]);
        expect(h.db.rpcs('finance_transfer')).toEqual([]);
        expect(h.db.writes('treasury_accounts')).toEqual([]);
        expect(h.db.writes('treasury_ledger_entries')).toEqual([]);
    });

    it('a write-off is one call with −amount as the balance, its reason and payee text; nothing is written by the server itself', async () => {
        await recordAdjustment(ORG, ACTOR, { accountId: OLD, amount: -840_000, reason: 'Sold', counterpartyText: 'The alt' });
        expect(h.db.rpcs('finance_clear_archived_balance').map((c) => c.args)).toEqual([{
            p_org: ORG, p_actor: ACTOR, p_account: OLD, p_balance: 840_000, p_to: null, p_reason: 'Sold', p_counterparty: 'The alt', p_request: null,
        }]);
        expect(h.db.rpcs('finance_approve_entry')).toEqual([]);
        expect(h.db.writes('treasury_accounts')).toEqual([]);
        expect(h.db.writes('treasury_ledger_entries')).toEqual([]);
    });

    it('two clearings one after the other: the second finds the account at zero and is refused as changed, nothing booked twice', async () => {
        await recordAdjustment(ORG, ACTOR, { accountId: OLD, amount: -840_000, reason: 'Sold' });
        expect(await refusal(transferFunds(ORG, ACTOR, { fromAccountId: OLD, toAccountId: 1, amount: 840_000, reason: 'x', requestId: REQ })))
            .toEqual({ code: 'ARCHIVED_BALANCE_CHANGED', status: 409, message: ARCHIVED_BALANCE_WORDS.changed });
        expect(booked()).toHaveLength(1);
        expect(acct(1).balance_cached).toBe(1_000_000);
    });

    it('the account the server read as archived was unarchived before the call: refused as changed, nothing moved', async () => {
        h.db.fail = (call) => { if (call.verb === 'rpc' && call.table === 'finance_clear_archived_balance') acct(OLD).is_active = true; return null; };
        expect(await refusal(transferFunds(ORG, ACTOR, { fromAccountId: OLD, toAccountId: 1, amount: 840_000, reason: 'x', requestId: REQ })))
            .toEqual({ code: 'ARCHIVED_BALANCE_CHANGED', status: 409, message: ARCHIVED_BALANCE_WORDS.changed });
        expect(h.db.ledger()).toHaveLength(0);
    });

    it('a call that fails is an error, never a success: nothing booked', async () => {
        h.db.fail = (call) => (call.verb === 'rpc' && call.table === 'finance_clear_archived_balance' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        expect(await refusal(transferFunds(ORG, ACTOR, { fromAccountId: OLD, toAccountId: 1, amount: 840_000, reason: 'x', requestId: REQ }))).toEqual({ error: 'Failed to clear the account' });
        expect(h.db.ledger()).toHaveLength(0);
        expect(acct(OLD)).toMatchObject({ balance_cached: 840_000, is_active: false });
    });
});
