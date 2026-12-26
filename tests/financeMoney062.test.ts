// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// The money lane (062), lib/db/finances.ts against the treasury fake (tests/fixtures/treasuryLedgerDb.ts, which models 062's
// two indexes and finance_approve_entry's refusal; the database itself is proven in a separate proof: 062-proof):
//   - The request id an adjustment was finished under is on the entry, so a press whose answer was lost, sent again, is
//     answered as already recorded and never written twice; a 23505 on the index is that answer.
//   - Approving a withdrawal or a payout that would take the account below zero is refused in words at the desk, with
//     nothing written; a correction below zero is still recorded.
//   - A refused second first run says where the opening balance stands, and two first runs at once make one General
//     account.
// =============================================================================

import type { TreasuryDb } from './fixtures/treasuryLedgerDb';

const h = vi.hoisted(() => ({
    db: null as unknown as TreasuryDb,
    broadcasts: [] as Array<{ channel: string; event: string; payload: Record<string, unknown> }>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));

import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
import {
    recordAdjustment, openTreasury, approveLedgerEntry, ADJUSTMENT_ALREADY_RECORDED, BELOW_ZERO_WORDS, TREASURY_OPEN_WORDS,
} from '../lib/db/finances';
import { financesActions } from '../api/actions/finances';

const ORG = '00000000-0000-4000-8000-000000000001';
const ACTOR = 7;
const R1 = '10000000-0000-4000-8000-0000000000a1';
const R2 = '10000000-0000-4000-8000-0000000000a2';
const R3 = '10000000-0000-4000-8000-0000000000a3';

function world(): TreasuryDb {
    return makeTreasuryDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: { finances: { enabled: true } } }],
        users: [
            { id: ACTOR, organization_id: ORG, name: 'Treasurer', deleted_at: null },
            { id: 8, organization_id: ORG, name: 'Pilot', deleted_at: null },
        ],
        treasury_accounts: [
            { id: 1, organization_id: ORG, name: 'General', type: 'general', balance_cached: 1_000, is_active: true },
        ],
    });
}

routeRealtimeSignals((s) => { h.broadcasts.push(asSent(s)); });

beforeEach(() => {
    h.db = world();
    h.broadcasts = [];
});

const send = (requestId: string | undefined, over: Record<string, unknown> = {}) =>
    recordAdjustment(ORG, ACTOR, { accountId: 1, amount: -40, reason: 'Recount', ...(requestId ? { requestId } : {}), ...over } as never);
const adjustments = () => h.db.ledger().filter((r) => r.entry_type === 'adjustment').map((r) => [r.id, r.status, r.finished_request_id]);
/** An adjustment whose apply never came back: the entry waits (under its own request id, when it has one). */
const waitingOne = async (requestId?: string) => {
    h.db.fail = (c) => (c.table === 'finance_approve_entry' ? { code: '57014', message: 'timeout' } : null);
    await expect(send(requestId)).rejects.toThrow('Failed to apply adjustment');
    h.db.fail = () => null;
    return h.db.ledger().find((r) => r.entry_type === 'adjustment')!;
};

describe('An adjustment finished under its request id is answered, never written twice', () => {
    it("the owner's case: a press that finished another opening's waiting entry, sent again after its answer was lost, is answered as already recorded", async () => {
        const w = await waitingOne();
        const first = await send(R2);
        expect(first).toMatchObject({ id: w.id, status: 'confirmed' });
        expect(first.alreadyRecorded).toBeUndefined();
        // The answer never reached the dialog; the treasurer presses again in it.
        const again = await send(R2);
        expect(again).toMatchObject({ id: w.id, status: 'confirmed', alreadyRecorded: true, words: ADJUSTMENT_ALREADY_RECORDED });
        expect(adjustments()).toEqual([[w.id, 'confirmed', R2]]);
        expect(h.db.account(1)?.balance_cached).toBe(960);
        expect(h.db.rpcs('finance_approve_entry')).toHaveLength(2);
    });

    it('the first opening, retried under its own id after another press finished its entry, is answered too', async () => {
        const w = await waitingOne(R1);
        expect(w.id).toBe(R1);
        expect(await send(R2)).toMatchObject({ id: R1, status: 'confirmed' });
        expect(await send(R1)).toMatchObject({ id: R1, alreadyRecorded: true });
        expect(adjustments()).toEqual([[R1, 'confirmed', R2]]);
        expect(h.db.account(1)?.balance_cached).toBe(960);
    });

    it('a new adjustment carries its request id from its insert, and sent again is answered as already recorded', async () => {
        expect(await send(R1)).toMatchObject({ id: R1, status: 'confirmed' });
        expect(await send(R1)).toMatchObject({ id: R1, alreadyRecorded: true, words: ADJUSTMENT_ALREADY_RECORDED });
        expect(adjustments()).toEqual([[R1, 'confirmed', R1]]);
    });

    it('a press whose claim landed and whose apply did not is finished by the same press sent again, once', async () => {
        const w = await waitingOne();
        h.db.fail = (c) => (c.table === 'finance_approve_entry' ? { code: '57014', message: 'timeout' } : null);
        await expect(send(R2)).rejects.toThrow('Failed to apply adjustment');
        h.db.fail = () => null;
        expect(adjustments()).toEqual([[w.id, 'pending', R2]]);
        const done = await send(R2);
        expect(done).toMatchObject({ id: w.id, status: 'confirmed' });
        expect(done.alreadyRecorded).toBeUndefined();
        expect(adjustments()).toEqual([[w.id, 'confirmed', R2]]);
        expect(h.db.account(1)?.balance_cached).toBe(960);
    });

    it('an insert meeting the index (the request finished another entry meanwhile) is that entry\'s answer, never a failure or a second entry', async () => {
        h.db.tables.treasury_ledger_entries.push(ledgerRow({ id: R3, organization_id: ORG, account_id: 1, entry_type: 'adjustment', category: 'correction', amount: -40, status: 'confirmed', notes: 'Recount', created_by_user_id: ACTOR }));
        // Between this press's look and its insert, another call of the same press finished that entry under it.
        h.db.beforeWrite = (c) => {
            if (c.table === 'treasury_ledger_entries' && c.verb === 'insert') h.db.ledger().find((r) => r.id === R3)!.finished_request_id = R2;
        };
        const out = await send(R2);
        expect(out).toMatchObject({ id: R3, status: 'confirmed', alreadyRecorded: true });
        expect(adjustments()).toEqual([[R3, 'confirmed', R2]]);
        expect(h.db.account(1)?.balance_cached).toBe(1_000);
    });

    it('a claim meeting the index is the answer of the entry the request already finished; the one that waits stays on the desk', async () => {
        const w = await waitingOne();
        h.db.beforeWrite = (c) => {
            if (c.table === 'treasury_ledger_entries' && c.verb === 'update' && c.patch && 'finished_request_id' in c.patch) {
                h.db.tables.treasury_ledger_entries.push(ledgerRow({ id: R3, organization_id: ORG, account_id: 1, entry_type: 'adjustment', category: 'correction', amount: -40, status: 'confirmed', notes: 'Recount', created_by_user_id: ACTOR, finished_request_id: R2 }));
                h.db.beforeWrite = () => {};
            }
        };
        const out = await send(R2);
        expect(out).toMatchObject({ id: R3, alreadyRecorded: true });
        expect(adjustments()).toEqual([[w.id, 'pending', null], [R3, 'confirmed', R2]]);
    });

    it("a waiting entry another opening's press took is never finished here, and nothing is written beside it", async () => {
        const w = await waitingOne();
        w.finished_request_id = R3;
        const approvesBefore = h.db.rpcs('finance_approve_entry').length;
        await expect(send(R2)).rejects.toMatchObject({ clientCode: 'ADJUSTMENT_DONE', httpStatus: 409 });
        expect(adjustments()).toEqual([[w.id, 'pending', R3]]);
        expect(h.db.rpcs('finance_approve_entry')).toHaveLength(approvesBefore);
        // The press that took it finishes it.
        expect(await send(R3)).toMatchObject({ id: w.id, status: 'confirmed' });
    });

    it('through the action, the retry answers the entry and says it was already recorded', async () => {
        const act = financesActions['finance:record_adjustment'] as unknown as (p: Record<string, unknown>) => Promise<Record<string, unknown>>;
        const payload = { organizationId: ORG, userId: ACTOR, accountId: 1, amount: -40, reason: 'Recount', requestId: R2 };
        const w = await waitingOne();
        await act(payload);
        expect(await act(payload)).toMatchObject({ id: w.id, status: 'confirmed', alreadyRecorded: true, words: ADJUSTMENT_ALREADY_RECORDED });
        expect(adjustments()).toHaveLength(1);
    });
});

describe('No withdrawal or payout below zero at the desk', () => {
    const pending = (entry_type: string, amount: number, category: string | null) => {
        const r = ledgerRow({ organization_id: ORG, account_id: 1, entry_type, amount, status: 'pending', category, created_by_user_id: 8 });
        h.db.tables.treasury_ledger_entries.push(r);
        return String(r.id);
    };
    const approveAct = financesActions['finance:approve_entry'] as unknown as (p: Record<string, unknown>) => Promise<unknown>;

    it.each([
        ['a withdrawal', 'withdrawal', 'repairs'],
        ['a payout', 'payout', 'payout'],
    ])('%s over the balance is refused in words, with nothing written', async (_what, type, category) => {
        const id = pending(type, -1_001, category);
        const refused = approveAct({ organizationId: ORG, userId: ACTOR, entryId: id });
        await expect(refused).rejects.toMatchObject({ clientCode: 'ACCOUNT_BELOW_ZERO', httpStatus: 409, message: BELOW_ZERO_WORDS });
        expect(h.db.ledger().find((r) => r.id === id)?.status).toBe('pending');
        expect(h.db.account(1)?.balance_cached).toBe(1_000);
        expect(h.broadcasts.filter((b) => b.event === 'finances:account_update')).toEqual([]);
    });

    it('the words carry no amount', () => {
        expect(BELOW_ZERO_WORDS).not.toMatch(/\d/);
    });

    it('one of exactly the balance is approved, and the account stands at zero', async () => {
        const id = pending('withdrawal', -1_000, 'repairs');
        expect(await approveLedgerEntry(ORG, ACTOR, id)).toBe(true);
        expect(h.db.account(1)?.balance_cached).toBe(0);
    });

    it('the second of two that together overdraw is refused', async () => {
        const a = pending('withdrawal', -600, 'repairs');
        const b = pending('payout', -600, 'payout');
        expect(await approveLedgerEntry(ORG, ACTOR, a)).toBe(true);
        await expect(approveLedgerEntry(ORG, ACTOR, b)).rejects.toMatchObject({ clientCode: 'ACCOUNT_BELOW_ZERO' });
        expect(h.db.ledger().find((r) => r.id === b)?.status).toBe('pending');
        expect(h.db.account(1)?.balance_cached).toBe(400);
    });

    it('a correction below zero is still recorded', async () => {
        expect(await send(R1, { amount: -1_500 })).toMatchObject({ status: 'confirmed', amount: -1_500 });
        expect(h.db.account(1)?.balance_cached).toBe(-500);
    });
});

describe("the treasury's first run, refused as already set up", () => {
    const empty = () => { h.db.tables.treasury_accounts.length = 0; h.db.tables.treasury_ledger_entries.length = 0; };
    const firstRunAccount = (over: Record<string, unknown> = {}) => {
        h.db.tables.treasury_accounts.push({ id: 50, organization_id: ORG, name: 'General', type: 'general', balance_cached: 0, is_active: true, first_run: true, ...over });
    };
    const opening = (status: string) => h.db.tables.treasury_ledger_entries.push(ledgerRow({
        organization_id: ORG, account_id: 50, entry_type: 'adjustment', category: 'correction', amount: 500, status, notes: 'Opening balance', created_by_user_id: ACTOR,
    }));
    const refusal = async (openingBalance = 500) => {
        const err = await openTreasury(ORG, ACTOR, { openingBalance }).then(() => null, (e: unknown) => e as { clientCode?: string; message: string; clientData?: Record<string, unknown> });
        expect(err?.clientCode).toBe('TREASURY_OPEN');
        return err!;
    };

    it('after an account create whose answer was lost, the retry says the opening balance is not on the ledger', async () => {
        empty();
        firstRunAccount();
        const err = await refusal();
        expect(err.message).toBe(TREASURY_OPEN_WORDS.not_found);
        expect(err.clientData).toEqual({ opening: 'not_found' });
        expect(h.db.ledger()).toEqual([]);
    });

    it.each([
        ['confirmed', 'recorded'],
        ['reversed', 'recorded'],
        ['pending', 'waiting'],
        ['rejected', 'not_found'],
    ] as const)('an opening %s reads as %s', async (status, state) => {
        empty();
        firstRunAccount();
        opening(status);
        const err = await refusal();
        expect(err.message).toBe(TREASURY_OPEN_WORDS[state]);
        expect(err.clientData).toEqual({ opening: state });
        expect(h.db.ledger()).toHaveLength(1);
    });

    it('another writer\'s entry on the account, or an opening on another account, is not the opening', async () => {
        empty();
        firstRunAccount();
        h.db.tables.treasury_accounts.push({ id: 51, organization_id: ORG, name: 'Reserve', type: 'reserve', balance_cached: 0, is_active: true });
        h.db.tables.treasury_ledger_entries.push(ledgerRow({ organization_id: ORG, account_id: 50, entry_type: 'deposit', category: 'dues_gifts', amount: 500, status: 'confirmed', notes: 'Opening balance', created_by_user_id: 8 }));
        h.db.tables.treasury_ledger_entries.push(ledgerRow({ organization_id: ORG, account_id: 51, entry_type: 'adjustment', category: 'correction', amount: 500, status: 'confirmed', notes: 'Opening balance', created_by_user_id: ACTOR }));
        expect((await refusal()).message).toBe(TREASURY_OPEN_WORDS.not_found);
    });

    it('a failed read is said, never taken for not found', async () => {
        empty();
        firstRunAccount();
        h.db.fail = (c) => (c.table === 'treasury_ledger_entries' && c.verb === 'select' ? { code: '57014', message: 'timeout' } : null);
        const err = await refusal();
        expect(err.message).toBe(TREASURY_OPEN_WORDS.unread);
        expect(err.clientData).toEqual({ opening: 'unread' });
    });

    it('with no opening balance asked for, or a treasury opened (no mark), the plain words', async () => {
        empty();
        firstRunAccount();
        expect((await refusal(0)).message).toBe(TREASURY_OPEN_WORDS.plain);
        // The existing world: an account with no first-run mark.
        h.db = world();
        const err = await refusal();
        expect(err.message).toBe(TREASURY_OPEN_WORDS.plain);
        expect(err.clientData).toEqual({});
    });

    it('a first run marks its General account, and the mark is never set by Add account', async () => {
        empty();
        const { account } = await openTreasury(ORG, ACTOR, { openingBalance: 0 });
        expect(h.db.account(account.id)?.first_run).toBe(true);
        const create = financesActions['finance:create_account'] as unknown as (p: Record<string, unknown>) => Promise<{ id: number }>;
        const made = await create({ organizationId: ORG, name: 'Reserve', type: 'reserve', firstRun: true, first_run: true });
        expect(h.db.account(made.id)?.first_run ?? null).toBeNull();
    });

    it('two first runs at once make one General account: the second, whose insert meets the mark, is refused and writes nothing', async () => {
        empty();
        // The other run's account lands between this run's count and its insert, with a higher id, so the lower-id take-back
        // cannot see it: only the mark's index stops a second General account.
        h.db.beforeWrite = (c) => {
            if (c.table === 'treasury_accounts' && c.verb === 'insert') {
                h.db.beforeWrite = () => {};
                h.db.tables.treasury_accounts.push({ id: 999, organization_id: ORG, name: 'General', type: 'general', balance_cached: 0, is_active: true, first_run: true });
            }
        };
        const err = await refusal();
        expect(err.message).toBe(TREASURY_OPEN_WORDS.not_found);
        expect(h.db.tables.treasury_accounts.map((a) => a.id)).toEqual([999]);
        expect(h.db.ledger()).toEqual([]);
    });
});
