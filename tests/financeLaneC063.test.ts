// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// The database itself is proven in a separate proof
//   - the money look's LOW 2: the same reversal sent many times at once reverses once, and every other answer is "already
//     reversed" (409), never a 500;
//   - the money look's LOW 1: an adjustment whose request id clashes with an entry of another organisation gets the same
//     "already sent" words as an id used here, so the answer never tells that the id exists elsewhere;
//   - LOW 8: 063's ceiling (treasury_accounts_balance_safe, 23514) at the adjustment and the reversal is said in words, and
//     the adjustment still waits on the desk.
// =============================================================================

import type { TreasuryDb } from './fixtures/treasuryLedgerDb';

const h = vi.hoisted(() => ({
    db: null as unknown as TreasuryDb,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));

import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
import { recordAdjustment, reverseLedgerEntry, ALREADY_REVERSED_WORDS, BALANCE_CEILING_WORDS } from '../lib/db/finances';
import { RenderableDenial } from '../lib/errors';

const ORG = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const ACTOR = 7;
const R1 = '10000000-0000-4000-8000-0000000000c1';
const ALREADY_SENT = 'This adjustment was already sent. Look at the ledger before recording another.';
const CEILING = { code: '23514', message: 'new row for relation "treasury_accounts" violates check constraint "treasury_accounts_balance_safe"' };

function world(): TreasuryDb {
    return makeTreasuryDb({
        organizations: [
            { id: ORG, name: 'Org', slug: 'org', features: { finances: { enabled: true } } },
            { id: OTHER, name: 'Other', slug: 'other', features: { finances: { enabled: true } } },
        ],
        users: [
            { id: ACTOR, organization_id: ORG, name: 'Treasurer', deleted_at: null },
            { id: 9, organization_id: OTHER, name: 'Theirs', deleted_at: null },
        ],
        treasury_accounts: [
            { id: 1, organization_id: ORG, name: 'General', type: 'general', balance_cached: 1_000, is_active: true },
            { id: 2, organization_id: OTHER, name: 'Theirs', type: 'general', balance_cached: 500, is_active: true },
        ],
    });
}

routeRealtimeSignals(() => undefined);

beforeEach(() => {
    h.db = world();
});

const deposit = (amount = 40) => {
    const r = ledgerRow({ organization_id: ORG, account_id: 1, entry_type: 'deposit', category: 'dues_gifts', amount, status: 'confirmed', created_by_user_id: ACTOR });
    h.db.tables.treasury_ledger_entries.push(r);
    return String(r.id);
};
const caught = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);

describe('LOW 2: a reversal sent many times at once', () => {
    it('reverses once; every other answer is "already reversed" (409), never a 500', async () => {
        const id = deposit();
        const answers = await Promise.all(Array.from({ length: 5 }, () => caught(reverseLedgerEntry(ORG, ACTOR, id, 'twice'))));
        const refused = answers.filter((a) => a !== null) as RenderableDenial[];
        expect(answers.filter((a) => a === null)).toHaveLength(1);
        expect(refused).toHaveLength(4);
        for (const e of refused) {
            expect(e).toBeInstanceOf(RenderableDenial);
            expect(e.message).toBe(ALREADY_REVERSED_WORDS);
            expect(e.httpStatus).toBe(409);
        }
        expect(h.db.ledger().filter((r) => r.related_entry_id === id)).toHaveLength(1);
        expect(h.db.account(1)?.balance_cached).toBe(960);
    });

    it('the loser whose function finds the entry no longer confirmed (the race inside the call) gets the same words', async () => {
        const id = deposit();
        h.db.beforeWrite = (c) => { if (c.table === 'finance_reverse_entry') for (const r of h.db.ledger()) if (r.id === id) r.status = 'reversed'; };
        const e = await caught(reverseLedgerEntry(ORG, ACTOR, id, 'late')) as RenderableDenial;
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e.message).toBe(ALREADY_REVERSED_WORDS);
    });

    it('an entry already reversed before the press says so too', async () => {
        const id = deposit();
        await reverseLedgerEntry(ORG, ACTOR, id, 'first');
        const e = await caught(reverseLedgerEntry(ORG, ACTOR, id, 'again')) as RenderableDenial;
        expect(e.message).toBe(ALREADY_REVERSED_WORDS);
        expect(e.httpStatus).toBe(409);
    });
});

describe('LOW 1: a request id another organisation\'s entry holds', () => {
    it('gets the "already sent" words an id used here gets, and nothing is written', async () => {
        h.db.tables.treasury_ledger_entries.push(ledgerRow({ id: R1, organization_id: OTHER, account_id: 2, entry_type: 'deposit', category: 'dues_gifts', amount: 5, status: 'confirmed', created_by_user_id: 9 }));
        const e = await caught(recordAdjustment(ORG, ACTOR, { accountId: 1, amount: -40, reason: 'Recount', requestId: R1 })) as RenderableDenial;
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e.message).toBe(ALREADY_SENT);
        expect(e.httpStatus).toBe(409);
        expect(h.db.ledger().filter((r) => r.organization_id === ORG)).toHaveLength(0);
        expect(h.db.account(1)?.balance_cached).toBe(1_000);
    });

    it('the twin: an id used here by another adjustment answers the same words', async () => {
        h.db.tables.treasury_ledger_entries.push(ledgerRow({ id: R1, organization_id: ORG, account_id: 1, entry_type: 'deposit', category: 'dues_gifts', amount: 5, status: 'confirmed', created_by_user_id: ACTOR }));
        const e = await caught(recordAdjustment(ORG, ACTOR, { accountId: 1, amount: -40, reason: 'Recount', requestId: R1 })) as RenderableDenial;
        expect(e.message).toBe(ALREADY_SENT);
    });
});

describe('LOW 8: the ceiling, in words', () => {
    it('an adjustment the ceiling refuses is said in words and waits on the desk', async () => {
        h.db.fail = (c) => (c.table === 'finance_approve_entry' ? CEILING : null);
        const e = await caught(recordAdjustment(ORG, ACTOR, { accountId: 1, amount: 9_007_199_254_740_991, reason: 'Top up', requestId: R1 })) as RenderableDenial;
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e.message).toBe(BALANCE_CEILING_WORDS);
        expect(e.httpStatus).toBe(409);
        expect(e.message).not.toMatch(/\d/);
        expect(h.db.ledger().map((r) => r.status)).toEqual(['pending']);
        expect(h.db.account(1)?.balance_cached).toBe(1_000);
    });

    it('a reversal the ceiling refuses is said in words', async () => {
        const id = deposit();
        h.db.fail = (c) => (c.table === 'finance_reverse_entry' ? CEILING : null);
        const e = await caught(reverseLedgerEntry(ORG, ACTOR, id, 'x')) as RenderableDenial;
        expect(e.message).toBe(BALANCE_CEILING_WORDS);
    });

    it('another check constraint is not dressed as the ceiling', async () => {
        h.db.fail = (c) => (c.table === 'finance_approve_entry' ? { code: '23514', message: 'new row violates check constraint "treasury_ledger_entries_amount_check"' } : null);
        const e = await caught(recordAdjustment(ORG, ACTOR, { accountId: 1, amount: 5, reason: 'Top up', requestId: R1 })) as Error;
        expect(e.message).not.toBe(BALANCE_CEILING_WORDS);
    });
});
