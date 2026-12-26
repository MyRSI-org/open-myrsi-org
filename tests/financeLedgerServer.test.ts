// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// lib/db/finances.ts, the treasury desk's server (against a fake that refuses unknown columns, cuts
// reads at max-rows and runs 010's finance_transfer and the ledger CHECKs / unique indexes).
//
//   - transferFunds: both accounts asserted in the org BEFORE the RPC; the RPC gets the org and
//     the actor the caller was given, nothing from the input; a NULL is a refusal in words (409),
//     never a success; a replayed request id moves the money once; one ledger signal per group; a
//     request id already spent on other figures says the transfer was already made.
//   - reverseLedgerEntry refuses a transfer leg (a transfer is corrected with a transfer back),
//     and 010's refusal to reverse the correction of an op payout or a claim is words and a 409.
//   - hand-written entries: a category that points the way the money moves, never CORRECTION; an
//     operation link in either spelling is refused; nothing writes the dead `operation_id`;
//     recordAdjustment is CORRECTION;
//   - the desk and receivable lists: their own reads, oldest first, capped, with an EXACT total past
//     the cap and past max-rows — an old pending claim is never lost behind newer rows;
//   - the overview's JS fallback matches 010: pending payouts count as money going out, the thirty-day
//     net sums the booked set {confirmed, reversed} windowed on approved_at;
//   - the CSV carries the category, the source pair, the op link and the transfer group.
// =============================================================================

import type { TreasuryDb, Row } from './fixtures/treasuryLedgerDb';

const h = vi.hoisted(() => ({
    db: null as unknown as TreasuryDb,
    broadcasts: [] as Array<{ channel: string; event: string; payload: Record<string, unknown> }>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => k === 'channel'
            ? (name: string) => ({ httpSend: async (event: string, payload: Record<string, unknown>) => { h.broadcasts.push({ channel: name, event, payload }); return { success: true }; } })
            : (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));

import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
import {
    transferFunds, reverseLedgerEntry, submitDeposit, submitWithdrawal, recordAdjustment, openTreasury,
    listPendingLedgerEntries, listReceivables, getFinancesOverview, exportLedgerCsv, AdjustmentInsertUnanswered, OPENING_NOT_ON_LEDGER,
    handMarkReads,
} from '../lib/db/finances';
import { financesActions } from '../api/actions/finances';
import { SecurityDenial, RenderableDenial } from '../lib/errors';

const ORG = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const ACTOR = 7;
const REQ = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
/** A finance:approve holder: the overview and the CSV below are about the books, not the redaction. */
const DESK = { id: ACTOR, permissions: ['finance:view', 'finance:approve'] };

function world(): TreasuryDb {
    return makeTreasuryDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: { finances: { enabled: true } } }],
        users: [
            { id: ACTOR, organization_id: ORG, name: 'Treasurer', deleted_at: null },
            { id: 8, organization_id: ORG, name: 'Pilot', deleted_at: null },
        ],
        treasury_accounts: [
            { id: 1, organization_id: ORG, name: 'General', type: 'general', balance_cached: 1_000_000, is_active: true },
            { id: 2, organization_id: ORG, name: 'Reserve', type: 'reserve', balance_cached: 0, is_active: true },
            { id: 3, organization_id: ORG, name: 'Old', type: 'general', balance_cached: 0, is_active: false },
            { id: 9, organization_id: OTHER, name: 'Theirs', type: 'general', balance_cached: 5_000_000, is_active: true },
        ],
    });
}

const move = (over: Partial<Parameters<typeof transferFunds>[2]> = {}) =>
    transferFunds(ORG, ACTOR, { fromAccountId: 1, toAccountId: 2, amount: 250_000, reason: 'Ops float', requestId: REQ, ...over });
const legs = () => h.db.ledger().filter((r) => r.entry_type === 'transfer');

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.broadcasts.push(asSent(s)); });

beforeEach(() => {
    h.db = world();
    h.broadcasts = [];
});

// ---------------------------------------------------------------------------
describe('transferFunds', () => {
    it('moves the money in two confirmed legs under the request id, and says so once', async () => {
        expect(await move()).toEqual({ groupId: REQ });
        expect(h.db.rpcs('finance_transfer').map((c) => c.args)).toEqual([{
            p_org: ORG, p_actor: ACTOR, p_from: 1, p_to: 2, p_amount: 250_000, p_reason: 'Ops float', p_request: REQ,
        }]);
        expect(legs().map((r) => [r.account_id, r.amount, r.status, r.category, r.transfer_group_id])).toEqual([
            [1, -250_000, 'confirmed', null, REQ], [2, 250_000, 'confirmed', null, REQ],
        ]);
        expect(h.db.account(1)?.balance_cached).toBe(750_000);
        expect(h.db.account(2)?.balance_cached).toBe(250_000);
        expect(h.broadcasts.map((b) => [b.event, b.payload])).toEqual([
            ['finances:ledger_update', { groupId: REQ }],
            ['finances:account_update', { accountId: 1 }],
            ['finances:account_update', { accountId: 2 }],
        ]);
    });

    it('a replayed request (a double click, a retry) moves the money ONCE and answers the same group', async () => {
        await move();
        expect(await move()).toEqual({ groupId: REQ });
        expect(legs()).toHaveLength(2);
        expect(h.db.account(1)?.balance_cached).toBe(750_000);
        expect(h.db.account(2)?.balance_cached).toBe(250_000);
    });

    it.each([
        ['an overdraw', { amount: 1_000_001 }],
        ['an archived destination', { toAccountId: 3 }],
    ])('a refusal (%s) is words and a 409, never a success, and nothing moves', async (_label, over) => {
        const before = h.db.ledger().length;
        const err = await move(over).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err).toMatchObject({
            clientCode: 'TRANSFER_REFUSED', httpStatus: 409,
            message: 'That transfer could not be made. Check both accounts are active and the balance covers it.',
        });
        expect(h.db.ledger()).toHaveLength(before);
    });

    it.each([
        ['the source', { fromAccountId: 9 }],
        ['the destination', { toAccountId: 9 }],
    ])("another org's account as %s is a cross-org denial, and the RPC never runs", async (_l, over) => {
        const err = await move(over).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as SecurityDenial).auditEvent).toBe('authz.cross_org.denied');
        expect(h.db.rpcs()).toEqual([]);
        expect(h.db.account(9)?.balance_cached).toBe(5_000_000);
    });

    it.each([
        ['a malformed request id', { requestId: 'twice' }, 'That transfer could not be sent. Open it again and retry.'],
        ['no source account', { fromAccountId: 0 }, 'Pick both accounts.'],
        ['the same account twice', { toAccountId: 1 }, 'Pick two different accounts.'],
        ['a zero amount', { amount: 0 }, 'Enter a whole number of aUEC above zero.'],
        ['a fractional amount', { amount: 10.5 }, 'Enter a whole number of aUEC above zero.'],
        ['an empty reason', { reason: '   ' }, 'Give a reason for the transfer.'],
        ['a reason past 500 characters', { reason: 'x'.repeat(501) }, 'Keep the reason under 500 characters.'],
    ])('%s is refused in words before anything is read', async (_l, over, words) => {
        await expect(move(over)).rejects.toThrow(words);
        expect(h.db.calls).toEqual([]);
    });

    it('a request id already spent on other figures (an edited retry): "already made", a 409, nothing moves', async () => {
        await move();
        const before = h.db.ledger().length;
        const err = await move({ amount: 1 }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err).toMatchObject({ clientCode: 'TRANSFER_DONE', httpStatus: 409, message: 'This transfer was already made.' });
        expect(h.db.ledger()).toHaveLength(before);
        expect(h.db.account(1)?.balance_cached).toBe(750_000);
    });

    it('the destination archived after the first call went through: the retry still answers the same group, money moved once', async () => {
        await move();
        const dest = h.db.account(2);
        if (dest) dest.is_active = false;
        expect(await move()).toEqual({ groupId: REQ });
        expect(legs()).toHaveLength(2);
        expect(h.db.account(1)?.balance_cached).toBe(750_000);
    });

    it("another org's legs under the same request id are not this transfer: the refusal keeps its words", async () => {
        h.db.tables.treasury_ledger_entries.push(ledgerRow({
            organization_id: OTHER, account_id: 9, entry_type: 'transfer', amount: -5, status: 'confirmed', transfer_group_id: REQ, created_by_user_id: 8,
        }));
        const err = await move({ amount: 1_000_001 }).catch((e: unknown) => e);
        expect(err).toMatchObject({ clientCode: 'TRANSFER_REFUSED' });
    });

    it('the look for earlier legs fails: an error, never the "could not be made" words', async () => {
        h.db.fail = (c) => (c.verb === 'select' && c.preds.some((p) => p.col === 'transfer_group_id') ? { code: '57014', message: 'timeout' } : null);
        const err = await move({ amount: 1_000_001 }).catch((e: unknown) => e);
        expect(err).not.toBeInstanceOf(RenderableDenial);
        expect((err as Error).message).toBe('Failed to check the transfer');
    });

    it('refuses a missing org', async () => {
        await expect(transferFunds('', ACTOR, { fromAccountId: 1, toAccountId: 2, amount: 1, reason: 'r', requestId: REQ })).rejects.toThrow('organizationId is required');
        expect(h.db.calls).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
describe('reverseLedgerEntry refuses a transfer leg', () => {
    it('a transfer is corrected with a transfer back — the RPC never runs', async () => {
        await move();
        const leg = String(legs()[0].id);
        const err = await reverseLedgerEntry(ORG, ACTOR, leg, 'oops').catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err).toMatchObject({ clientCode: 'TRANSFER_LEG', httpStatus: 409, message: 'A transfer is corrected with a transfer back.' });
        expect(h.db.rpcs('finance_reverse_entry')).toEqual([]);
    });

    it('any other confirmed entry still goes to the reversal', async () => {
        h.db.tables.treasury_ledger_entries.push(ledgerRow({ organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 10, status: 'confirmed', created_by_user_id: 8 }));
        await reverseLedgerEntry(ORG, ACTOR, String(h.db.ledger()[0].id), 'typo').catch(() => undefined);
        expect(h.db.rpcs('finance_reverse_entry')).toHaveLength(1);
    });
});

// ---------------------------------------------------------------------------
describe('reversing a correction: the first reversal of an op payout or a claim is final', () => {
    const OP = '11111111-1111-4111-8111-111111111111';
    const put = (r: Row) => { const row = ledgerRow({ organization_id: ORG, account_id: 1, created_by_user_id: ACTOR, ...r }); h.db.tables.treasury_ledger_entries.push(row); return String(row.id); };
    const correctionOf = (id: string) => String(h.db.ledger().find((r) => r.related_entry_id === id && r.entry_type === 'adjustment')?.id);
    const snapshot = () => JSON.stringify({ ledger: h.db.ledger(), accounts: h.db.tables.treasury_accounts });

    async function refusedFinal(originalId: string): Promise<void> {
        await reverseLedgerEntry(ORG, ACTOR, originalId, 'paid twice');
        const correction = correctionOf(originalId);
        const before = snapshot();
        const err = await reverseLedgerEntry(ORG, ACTOR, correction, 'undo').catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err).toMatchObject({ clientCode: 'REVERSAL_FINAL', httpStatus: 409, message: "This correction can't be reversed." });
        expect(snapshot()).toBe(before);
    }

    it("an operation payout's correction", async () => {
        const payout = put({
            entry_type: 'payout', amount: -500, status: 'confirmed', category: 'payout', source: 'operation', source_id: OP,
            operation_uuid: OP, transfer_group_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', counterparty_user_id: 8,
        });
        await refusedFinal(payout);
    });

    it("a receivable's payment claim's correction", async () => {
        const r = put({ entry_type: 'deposit', amount: 800, status: 'collected', source: 'request', source_id: 'fee:1' });
        const claim = put({ entry_type: 'deposit', amount: 800, status: 'confirmed', source: 'request', source_id: 'fee:1', related_entry_id: r });
        await refusedFinal(claim);
    });

    it("a hand-written entry's correction can still be reversed (the v15 chain is unchanged)", async () => {
        const dep = put({ entry_type: 'deposit', amount: 40, status: 'confirmed' });
        await reverseLedgerEntry(ORG, ACTOR, dep, 'typo');
        await expect(reverseLedgerEntry(ORG, ACTOR, correctionOf(dep), 'it was right')).resolves.toEqual(expect.any(String));
    });

    it("any other refusal from the function is not dressed as 'final'", async () => {
        const dep = put({ entry_type: 'deposit', amount: 40, status: 'confirmed' });
        h.db.fail = (c) => (c.verb === 'rpc' && c.table === 'finance_reverse_entry' ? { code: 'P0001', message: 'Entry ' + dep + ' not found' } : null);
        const err = await reverseLedgerEntry(ORG, ACTOR, dep, 'x').catch((e: unknown) => e);
        expect(err).not.toBeInstanceOf(RenderableDenial);
        expect((err as Error).message).toBe('Failed to reverse entry');
    });
});

// ---------------------------------------------------------------------------
describe('hand-written entries: category, and no operation link', () => {
    const dep = (over: Record<string, unknown> = {}) => submitDeposit(ORG, 8, { accountId: 1, amount: 5000, memo: 'DEP-1', ...over });
    const wd = (over: Record<string, unknown> = {}) => submitWithdrawal(ORG, 8, { accountId: 1, amount: 900, reason: 'fuel', ...over });

    it('a deposit takes an in-category and a withdrawal an out-category', async () => {
        await dep({ category: 'dues_gifts' });
        await wd({ category: 'kit_supply' });
        expect(h.db.ledger().map((r) => [r.entry_type, r.category, r.status])).toEqual([
            ['deposit', 'dues_gifts', 'pending'], ['withdrawal', 'kit_supply', 'pending'],
        ]);
    });

    it('no category is Unsorted (null)', async () => {
        await dep({ category: '' });
        await wd();
        expect(h.db.ledger().map((r) => r.category)).toEqual([null, null]);
    });

    it.each([
        ['a deposit with an out-category', () => dep({ category: 'payout' }), 'Pick a category for money coming in.'],
        ['a deposit marked CORRECTION', () => dep({ category: 'correction' }), 'Pick a category for money coming in.'],
        ['a withdrawal with an in-category', () => wd({ category: 'op_earnings' }), 'Pick a category for money going out.'],
        ['a withdrawal marked CORRECTION', () => wd({ category: 'correction' }), 'Pick a category for money going out.'],
        ['an unknown category', () => dep({ category: 'loot' }), 'Pick a category for money coming in.'],
    ])('%s is refused in words, nothing written', async (_l, run, words) => {
        await expect(run()).rejects.toThrow(words);
        expect(h.db.writes()).toEqual([]);
    });

    it.each([
        ['operationId on a deposit', () => dep({ operationId: 12 })],
        ['operationUuid on a deposit', () => dep({ operationUuid: '11111111-1111-4111-8111-111111111111' })],
        ['operationId on a withdrawal', () => wd({ operationId: 12 })],
        ['operationUuid on a withdrawal', () => wd({ operationUuid: '11111111-1111-4111-8111-111111111111' })],
    ])('%s is refused — operation money is recorded when the operation is settled', async (_l, run) => {
        await expect(run()).rejects.toThrow('Operation money is recorded when the operation is settled.');
        expect(h.db.writes()).toEqual([]);
    });

    it('neither writes the dead operation_id column, nor an operation link', async () => {
        await dep();
        await wd();
        for (const c of h.db.writes('treasury_ledger_entries')) {
            for (const r of c.rows ?? []) {
                expect(r).not.toHaveProperty('operation_id');
                expect(r).not.toHaveProperty('operation_uuid');
            }
        }
    });

    it('an adjustment is a CORRECTION', async () => {
        const entry = await recordAdjustment(ORG, ACTOR, { accountId: 1, amount: -40, reason: 'Opening balance, stated by the treasurer' });
        expect(entry).toMatchObject({ entryType: 'adjustment', category: 'correction', status: 'confirmed', amount: -40 });
        expect(h.db.account(1)?.balance_cached).toBe(999_960);
    });

    describe('an adjustment whose apply never came back is finished by the next call, never written twice', () => {
        const adjust = (over: Partial<{ accountId: number; amount: number; reason: string; counterpartyText: string }> = {}, by = ACTOR) =>
            recordAdjustment(ORG, by, { accountId: 1, amount: -40, reason: 'Opening balance', ...over });
        const rows = () => h.db.ledger().filter((r) => r.entry_type === 'adjustment').map((r) => [r.account_id, r.amount, r.status]);
        /** The apply is lost once: the row waits. */
        const lose = async (over = {}) => {
            h.db.fail = (c) => (c.table === 'finance_approve_entry' ? { code: '57014', message: 'timeout' } : null);
            await expect(adjust(over)).rejects.toThrow('Failed to apply adjustment');
            h.db.fail = () => null;
        };

        it('the same officer, account, amount and words: the one that waits is applied, once', async () => {
            await lose();
            expect(rows()).toEqual([[1, -40, 'pending']]);
            expect(await adjust()).toMatchObject({ status: 'confirmed', amount: -40 });
            expect(rows()).toEqual([[1, -40, 'confirmed']]);
            expect(h.db.account(1)?.balance_cached).toBe(999_960);
        });

        it('an applied one is never taken for one that waits: the same again is a second adjustment', async () => {
            await adjust();
            await adjust();
            expect(rows()).toEqual([[1, -40, 'confirmed'], [1, -40, 'confirmed']]);
            expect(h.db.account(1)?.balance_cached).toBe(999_920);
        });

        it.each([
            ['another amount', { amount: -41 }, ACTOR],
            ['another account', { accountId: 2 }, ACTOR],
            ['other words', { reason: 'Recount' }, ACTOR],
            ['a name on it', { counterpartyText: 'Dockside' }, ACTOR],
            ['another officer', {}, 8],
        ])('%s is its own adjustment; the one that waits stays on the desk', async (_what, over, by) => {
            await lose();
            await adjust(over, by);
            expect(rows()).toHaveLength(2);
            expect(rows()[0]).toEqual([1, -40, 'pending']);
            expect(rows()[1][2]).toBe('confirmed');
        });

        it('two waiting in the same words are finished one a call, oldest first', async () => {
            await lose();
            const row = h.db.ledger().find((r) => r.entry_type === 'adjustment')!;
            h.db.tables.treasury_ledger_entries.push({ ...row, id: '00000000-0000-4000-8000-0000000000ff', created_at: new Date(Date.parse(String(row.created_at)) + 1000).toISOString() });
            await adjust();
            expect(h.db.ledger().filter((r) => r.entry_type === 'adjustment').map((r) => [r.id, r.status])).toEqual([[row.id, 'confirmed'], ['00000000-0000-4000-8000-0000000000ff', 'pending']]);
            expect(h.db.account(1)?.balance_cached).toBe(999_960);
        });

        it('a read of what waits that failed writes nothing', async () => {
            h.db.fail = (c) => (c.table === 'treasury_ledger_entries' && c.verb === 'select' ? { code: '57014', message: 'timeout' } : null);
            await expect(adjust()).rejects.toThrow('Failed to read the adjustments that wait');
            expect(rows()).toEqual([]);
        });

        it('one refused at the desk while this ran is not said to be applied', async () => {
            h.db.beforeWrite = (c) => { if (c.table === 'finance_approve_entry') for (const r of h.db.ledger()) if (r.entry_type === 'adjustment') r.status = 'rejected'; };
            await expect(adjust()).rejects.toThrow('was not applied');
            expect(h.db.account(1)?.balance_cached).toBe(1_000_000);
        });

        describe('what an apply came to is read from the entry, never from an answer that was lost', () => {
            /** The apply is written and its answer is lost. */
            const landsThenFails = () => {
                const rpc = h.db.client.rpc;
                let once = false;
                h.db.client.rpc = async (fn, args, opts) => {
                    const answer = await rpc(fn, args, opts);
                    if (fn !== 'finance_approve_entry' || once) return answer;
                    once = true;
                    return { data: null, error: { code: '', message: 'TypeError: fetch failed' } };
                };
            };
            const readsFail = (times: number, when: () => boolean = () => true) => {
                let left = times;
                h.db.fail = (c) => (c.table === 'treasury_ledger_entries' && c.verb === 'select' && (c.columns ?? '').includes('approved_by') && when() && left-- > 0 ? { code: '57014', message: 'timeout' } : null);
            };

            it('an apply that landed and answered an error is applied, once', async () => {
                landsThenFails();
                expect(await adjust()).toMatchObject({ status: 'confirmed', amount: -40 });
                expect(rows()).toEqual([[1, -40, 'confirmed']]);
                expect(h.db.account(1)?.balance_cached).toBe(999_960);
            });

            it('a read after it that fails once is made again', async () => {
                readsFail(1);
                expect(await adjust()).toMatchObject({ status: 'confirmed' });
            });

            it.each([['applied', () => {}], ['its answer lost too', landsThenFails]])('one that cannot be read (%s) is never called a failure: it may have been applied, look at the ledger', async (_what, arrange) => {
                arrange();
                readsFail(2);
                await expect(adjust()).rejects.toThrow('The adjustment may have been applied. Look at the ledger before recording it again.');
                expect(rows()).toEqual([[1, -40, 'confirmed']]);
            });

            /** The apply is still waiting when its caller is answered; what is returned lands it. */
            const answersEarly = (code: string | undefined) => {
                const rpc = h.db.client.rpc;
                let late: (() => Promise<unknown>) | null = null;
                h.db.client.rpc = async (fn, args, opts) => {
                    if (fn !== 'finance_approve_entry' || late) return rpc(fn, args, opts);
                    late = () => rpc(fn, args, opts);
                    return { data: null, error: { code, message: 'upstream request timeout' } as never };
                };
                return () => late!();
            };

            it.each([['a closed socket', ''], ['a gateway', undefined], ['a full pool', 'PGRST003']])('one that still waits, its answer failed short of the database (%s), is never called a failure: it may land yet', async (_what, code) => {
                const land = answersEarly(code);
                const send = () => recordAdjustment(ORG, ACTOR, { accountId: 1, amount: -40, reason: 'Opening balance', requestId: '10000000-0000-4000-8000-0000000000ab' } as never);
                await expect(send()).rejects.toThrow('The adjustment may have been applied. Look at the ledger before recording it again.');
                expect(rows()).toEqual([[1, -40, 'pending']]);
                await land();
                expect(await send()).toMatchObject({ status: 'confirmed', amount: -40 });
                expect(rows()).toEqual([[1, -40, 'confirmed']]);
                expect(h.db.account(1)?.balance_cached).toBe(999_960);
            });

            it('one that never landed is applied by the next call, once', async () => {
                answersEarly('');
                await expect(adjust()).rejects.toThrow('may have been applied');
                expect(await adjust()).toMatchObject({ status: 'confirmed' });
                expect(rows()).toEqual([[1, -40, 'confirmed']]);
            });

            it('the treasury\'s first run says the same of its opening balance', async () => {
                h.db.tables.treasury_ledger_entries.length = 0;
                h.db.tables.treasury_accounts.length = 0;
                readsFail(2);
                await expect(openTreasury(ORG, ACTOR, { openingBalance: 500 })).rejects.toThrow('its opening balance may have been recorded. Look at the ledger');
                expect(h.db.ledger().map((r) => [r.amount, r.status])).toEqual([[500, 'confirmed']]);
            });
        });

        // The first run's opening entry written and its apply refused waits on the desk: the treasurer is sent there, never
        // told to record it again (which would count it twice). Only where no entry was written is it to be recorded.
        describe("the treasury's first run whose opening balance was not applied", () => {
            const emptyTreasury = () => { h.db.tables.treasury_ledger_entries.length = 0; h.db.tables.treasury_accounts.length = 0; };

            // The account made and its answer lost, or the check after it failed. The run stopped before its opening balance, so
            // the tab that pressed is told the opening balance is not on the ledger yet and to look there, as a second run is told
            // it; never "Failed to create account" alone. Nothing is written to the ledger either way.
            describe('stopped before its opening balance', () => {
                const accountLandsAnswerLost = () => {
                    h.db.fail = (c) => {
                        if (c.table !== 'treasury_accounts' || c.verb !== 'insert') return null;
                        h.db.tables.treasury_accounts.push({ id: 70, organization_id: ORG, name: 'General', type: 'general', balance_cached: 0, is_active: true, first_run: true });
                        return { code: '', message: 'TypeError: fetch failed' };
                    };
                };

                it('the account made and its answer lost: told the opening balance is not on the ledger yet, and look there', async () => {
                    emptyTreasury();
                    accountLandsAnswerLost();
                    await expect(openTreasury(ORG, ACTOR, { openingBalance: 500 })).rejects.toThrow(OPENING_NOT_ON_LEDGER);
                    expect(h.db.tables.treasury_accounts.map((a) => a.id)).toEqual([70]);
                    expect(h.db.ledger()).toEqual([]);
                });

                it('the check after the account failed: told the same', async () => {
                    emptyTreasury();
                    let inserted = false;
                    h.db.fail = (c) => {
                        if (c.table !== 'treasury_accounts') return null;
                        if (c.verb === 'insert') { inserted = true; return null; }
                        return inserted && c.verb === 'select' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null;
                    };
                    await expect(openTreasury(ORG, ACTOR, { openingBalance: 500 })).rejects.toThrow(OPENING_NOT_ON_LEDGER);
                    expect(h.db.tables.treasury_accounts).toHaveLength(1);
                    expect(h.db.ledger()).toEqual([]);
                });

                it('with no opening balance asked for there is none to miss: the failure keeps its words', async () => {
                    emptyTreasury();
                    accountLandsAnswerLost();
                    await expect(openTreasury(ORG, ACTOR, { openingBalance: 0 })).rejects.toThrow('Failed to create account');
                });
            });

            it('the apply refused by the database: sent to the desk, and exactly one entry waits there', async () => {
                emptyTreasury();
                h.db.fail = (c) => (c.table === 'finance_approve_entry' ? { code: 'P0001', message: 'refused' } : null);
                await expect(openTreasury(ORG, ACTOR, { openingBalance: 500 })).rejects.toThrow('The treasury was set up and its opening balance is waiting on the desk to be applied. Apply it there; do not record it again.');
                expect(h.db.ledger().map((r) => [r.amount, r.status])).toEqual([[500, 'pending']]);
            });

            it('the entry refused: told to record it, and no entry exists', async () => {
                emptyTreasury();
                h.db.fail = (c) => (c.table === 'treasury_ledger_entries' && c.verb === 'insert' ? { code: '23514', message: 'refused' } : null);
                await expect(openTreasury(ORG, ACTOR, { openingBalance: 500 })).rejects.toThrow('The treasury was set up, but its opening balance was not recorded. Record it as an adjustment.');
                expect(h.db.ledger()).toEqual([]);
            });

            // The gateway or the socket answers while the insert still runs at the server, and the entry commits after the
            // read: no SQLSTATE, so the treasurer is told to look first, never "not recorded".
            it.each([['a gateway', undefined], ['a closed socket', '']])('%s answers before the entry commits: told to look at the ledger first, and the entry that lands is the only one', async (_w, code) => {
                emptyTreasury();
                let late: (() => void) | null = null;
                h.db.fail = (c) => {
                    if (!late && c.table === 'treasury_ledger_entries' && c.verb === 'insert') {
                        const rows = c.rows ?? [];
                        late = () => { for (const r of rows) h.db.tables.treasury_ledger_entries.push(ledgerRow({ ...r, status: 'pending' })); };
                        return { code, message: 'upstream request timeout' } as never;
                    }
                    return null;
                };
                await expect(openTreasury(ORG, ACTOR, { openingBalance: 500 })).rejects.toThrow('The treasury was set up, and its opening balance may have been recorded. Look at the ledger before recording it.');
                late!();
                expect(h.db.ledger().map((r) => [r.entry_type, r.amount, r.status, r.created_by_user_id])).toEqual([['adjustment', 500, 'pending', ACTOR]]);
            });

            it('an insert unanswered keeps its words for every other caller, as its own class', async () => {
                h.db.fail = (c) => (c.table === 'treasury_ledger_entries' && c.verb === 'insert' ? { code: '', message: 'TypeError: fetch failed' } : null);
                const err = await adjust().then(() => { throw new Error('it was recorded'); }, (e: unknown) => e as Error);
                expect(err).toBeInstanceOf(AdjustmentInsertUnanswered);
                expect(err.message).toBe('Failed to create adjustment');
            });

            it('an insert refused by the database is not that class', async () => {
                h.db.fail = (c) => (c.table === 'treasury_ledger_entries' && c.verb === 'insert' ? { code: '23514', message: 'refused' } : null);
                const err = await adjust().then(() => { throw new Error('it was recorded'); }, (e: unknown) => e as Error);
                expect(err).not.toBeInstanceOf(AdjustmentInsertUnanswered);
                expect(err.message).toBe('Failed to create adjustment');
            });

            // Only the opening's own entry decides: another writer's entry, another organisation's, or one on another account
            // is never taken for it.
            const openingRefusedBeside = (beside: (accountId: number) => Row) => {
                h.db.fail = (c) => {
                    if (c.table === 'treasury_ledger_entries' && c.verb === 'insert' && (c.rows ?? [])[0]?.entry_type === 'adjustment') {
                        h.db.tables.treasury_ledger_entries.push(ledgerRow(beside(Number((c.rows ?? [])[0]?.account_id))));
                        return { code: '57014', message: 'canceling statement due to statement timeout' };
                    }
                    return null;
                };
            };
            const NOT_RECORDED = 'The treasury was set up, but its opening balance was not recorded. Record it as an adjustment.';

            it("another writer's pending claim on the new account is never taken for the opening", async () => {
                emptyTreasury();
                openingRefusedBeside((accountId) => ({ organization_id: ORG, account_id: accountId, entry_type: 'deposit', amount: 120, status: 'pending', category: null, created_by_user_id: 8, counterparty_user_id: 8 }));
                await expect(openTreasury(ORG, ACTOR, { openingBalance: 500 })).rejects.toThrow(NOT_RECORDED);
                expect(h.db.ledger().map((r) => [r.entry_type, r.amount, r.status, r.created_by_user_id])).toEqual([['deposit', 120, 'pending', 8]]);
            });

            const openingShape = { entry_type: 'adjustment', category: 'correction', amount: 500, status: 'pending', notes: 'Opening balance', created_by_user_id: ACTOR };

            it("another organisation's entry in the opening's shape on that account id is never read", async () => {
                emptyTreasury();
                openingRefusedBeside((accountId) => ({ ...openingShape, organization_id: OTHER, account_id: accountId }));
                await expect(openTreasury(ORG, ACTOR, { openingBalance: 500 })).rejects.toThrow(NOT_RECORDED);
            });

            it("an entry in the opening's shape on another account of the org is never read", async () => {
                emptyTreasury();
                openingRefusedBeside((accountId) => ({ ...openingShape, organization_id: ORG, account_id: accountId + 1 }));
                await expect(openTreasury(ORG, ACTOR, { openingBalance: 500 })).rejects.toThrow(NOT_RECORDED);
            });

            // The entry written and the insert's answer lost on the way back (no SQLSTATE): the new account's ledger decides
            // the words. Only a read that answers with no entry says "not recorded".
            const insertLandsAnswerLost = (status = 'pending', thenReadFails = false) => {
                let landed = false;
                h.db.fail = (c) => {
                    if (!landed && c.table === 'treasury_ledger_entries' && c.verb === 'insert') {
                        landed = true;
                        for (const r of c.rows ?? []) h.db.tables.treasury_ledger_entries.push(ledgerRow({ ...r, status }));
                        return { code: '', message: 'TypeError: fetch failed' };
                    }
                    if (landed && thenReadFails && c.table === 'treasury_ledger_entries' && c.verb === 'select') return { code: '57014', message: 'timeout' };
                    return null;
                };
            };

            it('the entry written and its answer lost: sent to the desk, never told to record it again, and exactly one entry waits there', async () => {
                emptyTreasury();
                insertLandsAnswerLost();
                await expect(openTreasury(ORG, ACTOR, { openingBalance: 500 })).rejects.toThrow('The treasury was set up and its opening balance is waiting on the desk to be applied. Apply it there; do not record it again.');
                expect(h.db.ledger().map((r) => [r.amount, r.status])).toEqual([[500, 'pending']]);
            });

            it("the entry written, its answer lost and the new account's ledger unread: told to look at the ledger first", async () => {
                emptyTreasury();
                insertLandsAnswerLost('pending', true);
                await expect(openTreasury(ORG, ACTOR, { openingBalance: 500 })).rejects.toThrow('The treasury was set up, and its opening balance may have been recorded. Look at the ledger before recording it.');
                expect(h.db.ledger().map((r) => [r.amount, r.status])).toEqual([[500, 'pending']]);
            });

            it('an entry on the new account that is no longer waiting: told to look at the ledger first', async () => {
                emptyTreasury();
                insertLandsAnswerLost('confirmed');
                await expect(openTreasury(ORG, ACTOR, { openingBalance: 500 })).rejects.toThrow('The treasury was set up, and its opening balance may have been recorded. Look at the ledger before recording it.');
                expect(h.db.ledger().map((r) => [r.amount, r.status])).toEqual([[500, 'confirmed']]);
            });

            it('a refused apply keeps its words for every other caller', async () => {
                h.db.fail = (c) => (c.table === 'finance_approve_entry' ? { code: 'P0001', message: 'refused' } : null);
                await expect(adjust()).rejects.toThrow(/^Failed to apply adjustment$/);
            });

            // The read of the account between the write and the apply: the entry is written, so a failure there waits on the desk too.
            const bookableReadFails = () => {
                let seen = 0;
                h.db.fail = (c) => (c.table === 'treasury_accounts' && c.verb === 'select' && c.columns === 'id, is_active' && ++seen === 2 ? { code: '57014', message: 'timeout' } : null);
            };

            it("the account's read before the apply failed: sent to the desk, and exactly one entry waits there", async () => {
                emptyTreasury();
                bookableReadFails();
                await expect(openTreasury(ORG, ACTOR, { openingBalance: 500 })).rejects.toThrow('The treasury was set up and its opening balance is waiting on the desk to be applied. Apply it there; do not record it again.');
                expect(h.db.ledger().map((r) => [r.amount, r.status])).toEqual([[500, 'pending']]);
            });

            it("a failed read of the account before the apply keeps its words for every other caller", async () => {
                bookableReadFails();
                await expect(adjust()).rejects.toThrow(/^Failed to read the account$/);
                expect(rows()).toEqual([[1, -40, 'pending']]);
            });

            // Once the opening balance is applied it is on the books: a failure after that never says it was not recorded.
            it("the opening applied, then the account's re-read failed: the run succeeds with its opening, one confirmed entry, and the account's signal", async () => {
                emptyTreasury();
                h.db.fail = (c) => (c.table === 'treasury_accounts' && c.verb === 'select'
                    && c.columns === 'id, organization_id, name, type, description, game_handle, balance_cached, is_active, created_at, updated_at'
                    && h.db.ledger().some((r) => r.status === 'confirmed') ? { code: '57014', message: 'timeout' } : null);
                const done = await openTreasury(ORG, ACTOR, { openingBalance: 500 });
                expect(done.opening).toMatchObject({ status: 'confirmed', amount: 500 });
                expect(done.account.id).toBe(h.db.tables.treasury_accounts[0]?.id);
                expect(h.db.ledger().map((r) => [r.amount, r.status])).toEqual([[500, 'confirmed']]);
                expect(h.broadcasts.some((b) => b.event === 'finances:account_update' && b.payload.accountId === done.account.id)).toBe(true);
            });
        });

        describe('one request id is one entry', () => {
            const REQUEST = '10000000-0000-4000-8000-0000000000aa';
            const send = (over: Record<string, unknown> = {}, by = ACTOR) => recordAdjustment(ORG, by, { accountId: 1, amount: -40, reason: 'Opening balance', requestId: REQUEST, ...over } as never);

            it('it is the entry\'s id, and sent again it is answered, not written', async () => {
                expect(await send()).toMatchObject({ id: REQUEST, status: 'confirmed' });
                expect(await send()).toMatchObject({ id: REQUEST, status: 'confirmed' });
                expect(rows()).toEqual([[1, -40, 'confirmed']]);
                expect(h.db.account(1)?.balance_cached).toBe(999_960);
                expect(h.db.rpcs('finance_approve_entry')).toHaveLength(1);
            });

            it('one that finished an entry waiting in the same words answers the id of that entry (through the action), and sent again with it writes nothing', async () => {
                await lose();
                const waited = h.db.ledger().find((r) => r.entry_type === 'adjustment')!;
                const act = financesActions['finance:record_adjustment'] as unknown as (p: Record<string, unknown>) => Promise<{ id: string; status: string }>;
                const payload = { organizationId: ORG, userId: ACTOR, accountId: 1, amount: -40, reason: 'Opening balance' };
                expect(await act({ ...payload, requestId: REQUEST })).toMatchObject({ id: waited.id, status: 'confirmed' });
                expect(await act({ ...payload, requestId: waited.id })).toMatchObject({ id: waited.id, status: 'confirmed' });
                expect(rows()).toEqual([[1, -40, 'confirmed']]);
                expect(h.db.account(1)?.balance_cached).toBe(999_960);
            });

            it('sent twice at once it is written and applied once', async () => {
                const out = await Promise.all([send(), send()]);
                expect(out.map((e) => e.id)).toEqual([REQUEST, REQUEST]);
                expect(rows()).toEqual([[1, -40, 'confirmed']]);
                expect(h.db.account(1)?.balance_cached).toBe(999_960);
            });

            it('one that was written and never applied is applied', async () => {
                await lose({ requestId: REQUEST } as never);
                expect(rows()).toEqual([[1, -40, 'pending']]);
                expect(await send()).toMatchObject({ id: REQUEST, status: 'confirmed' });
                expect(rows()).toEqual([[1, -40, 'confirmed']]);
            });

            it('one never applied is not applied on an account archived since', async () => {
                await lose({ requestId: REQUEST } as never);
                h.db.account(1)!.is_active = false;
                await expect(send()).rejects.toMatchObject({ clientCode: 'ACCOUNT_ARCHIVED' });
                expect(rows()).toEqual([[1, -40, 'pending']]);
            });

            it('the answer stands when the account was archived since', async () => {
                await send();
                h.db.account(1)!.is_active = false;
                expect(await send()).toMatchObject({ id: REQUEST, status: 'confirmed' });
                expect(rows()).toHaveLength(1);
            });

            it.each([
                ['another amount', { amount: -41 }, ACTOR],
                ['another account', { accountId: 2 }, ACTOR],
                ['other words', { reason: 'Recount' }, ACTOR],
                ['a name on it', { counterpartyText: 'Dockside' }, ACTOR],
                ['another officer', {}, 8],
            ])('%s under it is refused as already sent, and nothing is written', async (_what, over, by) => {
                await send();
                await expect(send(over, by)).rejects.toMatchObject({ clientCode: 'ADJUSTMENT_DONE', httpStatus: 409 });
                expect(rows()).toEqual([[1, -40, 'confirmed']]);
            });

            it.each(['rejected', 'reversed'])('one %s since is refused as already sent', async (status) => {
                await send();
                h.db.ledger().find((r) => r.id === REQUEST)!.status = status;
                await expect(send()).rejects.toMatchObject({ clientCode: 'ADJUSTMENT_DONE' });
                expect(rows()).toHaveLength(1);
            });

            it('another entry under that id is never finished by it, in this org or another', async () => {
                for (const organization_id of [ORG, OTHER]) {
                    h.db.tables.treasury_ledger_entries = [ledgerRow({ id: REQUEST, organization_id, account_id: 1, entry_type: 'withdrawal', category: null, amount: -40, status: 'pending', notes: 'Opening balance', created_by_user_id: ACTOR })];
                    // The same words either way: never whether the id exists elsewhere.
                    await expect(send()).rejects.toThrow('already sent');
                    expect(h.db.ledger().map((r) => [r.id, r.status])).toEqual([[REQUEST, 'pending']]);
                }
            });

            it('the action takes none without one', async () => {
                const act = financesActions['finance:record_adjustment'] as unknown as (p: Record<string, unknown>) => Promise<{ id: string }>;
                const payload = { organizationId: ORG, userId: ACTOR, accountId: 1, amount: -40, reason: 'Opening balance' };
                for (const requestId of [undefined, null, '', 'x']) await expect(act({ ...payload, requestId })).rejects.toThrow('That adjustment could not be sent. Open it again and retry.');
                expect(rows()).toEqual([]);
                expect(await act({ ...payload, requestId: REQUEST })).toMatchObject({ id: REQUEST });
            });

            it('a check of it that failed writes nothing, and one that is no id is refused', async () => {
                h.db.fail = (c) => (c.table === 'treasury_ledger_entries' && c.verb === 'select' ? { code: '57014', message: 'timeout' } : null);
                await expect(send()).rejects.toThrow('Failed to check the adjustment');
                h.db.fail = () => null;
                await expect(send({ requestId: 'x' })).rejects.toThrow('could not be sent');
                await expect(send({ requestId: 7 })).rejects.toThrow('could not be sent');
                expect(rows()).toEqual([]);
            });
        });

        it('an account archived since is not adjusted by finishing it', async () => {
            await lose();
            h.db.account(1)!.is_active = false;
            h.db.account(1)!.balance_cached = 0;
            await expect(adjust()).rejects.toThrow('That account is archived');
            expect(rows()).toEqual([[1, -40, 'pending']]);
        });
    });
});

// ---------------------------------------------------------------------------
/** One member's desk: the pending read narrowed to them. */
const getDeskForMemberEntries = async (memberId: number) => (await listPendingLedgerEntries(ORG, memberId)).entries;

describe('the desk and receivable lists', () => {
    const seed = (status: string, n: number, extra: Row = {}) => {
        for (let i = 0; i < n; i++) {
            h.db.tables.treasury_ledger_entries.push(ledgerRow({
                organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 1 + i, status,
                created_by_user_id: 8, source: status === 'receivable' ? 'request' : null,
                source_id: status === 'receivable' ? `fee:${i}` : null, ...extra,
            }));
        }
    };

    it('the oldest pending claim is on the desk even with 250 newer confirmed rows after it', async () => {
        seed('pending', 1, { memo: 'OLDEST' });
        seed('confirmed', 250);
        const page = await listPendingLedgerEntries(ORG);
        expect(page.total).toBe(1);
        expect(page.entries.map((e) => e.memo)).toEqual(['OLDEST']);
    });

    it('oldest first, capped at 500, with the EXACT total past the cap', async () => {
        seed('pending', 1200);
        const page = await listPendingLedgerEntries(ORG);
        expect(page.entries).toHaveLength(500);
        expect(page.total).toBe(1200);
        expect(page.entries[0].amount).toBe(1);
        expect(page.entries[499].amount).toBe(500);
    });

    it('a server row cap below the list cap still leaves the total honest', async () => {
        h.db.maxRows = 300;
        seed('pending', 450);
        const page = await listPendingLedgerEntries(ORG);
        expect(page.entries).toHaveLength(300);
        expect(page.total).toBe(450);
    });

    it('lists only this org and only the one status', async () => {
        seed('pending', 2);
        seed('receivable', 3);
        h.db.tables.treasury_ledger_entries.push(ledgerRow({ organization_id: OTHER, account_id: 9, entry_type: 'deposit', amount: 9, status: 'pending', created_by_user_id: 8 }));
        expect((await listPendingLedgerEntries(ORG)).total).toBe(2);
        const r = await listReceivables(ORG);
        expect(r.total).toBe(3);
        expect(r.entries.every((e) => e.status === 'receivable')).toBe(true);
    });

    it('receivables: oldest first, capped at 200, exact total', async () => {
        seed('receivable', 230);
        const r = await listReceivables(ORG);
        expect(r.entries).toHaveLength(200);
        expect(r.total).toBe(230);
        expect(r.entries[0].sourceId).toBe('fee:0');
    });

    it('an empty desk is an empty page, not an error', async () => {
        expect(await listPendingLedgerEntries(ORG)).toEqual({ entries: [], total: 0 });
    });

    it('a failed count refuses the page rather than guessing', async () => {
        seed('pending', 3);
        // 16.0.6: the count rides on the rows' own statement (one snapshot); that statement failing refuses the page whole.
        h.db.fail = (c) => (c.count && c.table === 'treasury_ledger_entries' ? { code: '57014', message: 'timeout' } : null);
        await expect(listPendingLedgerEntries(ORG)).rejects.toThrow("Failed to load the treasury's pending entries");
        expect(h.db.reads('treasury_ledger_entries').every((c) => !c.head)).toBe(true);
    });

    describe('a payout paid by hand before settling', () => {
        const OP_A = '0a000000-0000-4000-8000-00000000000a';
        const OP_B = '0b000000-0000-4000-8000-00000000000b';
        const HAND = '2026-09-21T10:00:00.000Z';
        const payout = (op: string, payee: number, amount: number) => h.db.tables.treasury_ledger_entries.push(ledgerRow({
            organization_id: ORG, account_id: 1, entry_type: 'payout', amount: -amount, status: 'pending', category: 'payout',
            source: 'operation', source_id: op, operation_uuid: op, counterparty_user_id: payee, created_by_user_id: ACTOR,
        }));
        const crew = (op: string, userId: number, at: string | null, by: number | null) =>
            h.db.tables.operation_participants.push({ operation_id: op, user_id: userId, joined_at: HAND, payout_paid_at: at, payout_paid_by: by });
        const handOf = (entries: { counterpartyUserId: number | null; operationUuid: string | null; paidByHand?: boolean }[]) =>
            entries.map((e) => [e.operationUuid, e.counterpartyUserId, e.paidByHand === true]);

        beforeEach(() => {
            h.db.tables.users.push({ id: 9, organization_id: ORG, name: 'Gunner', deleted_at: null });
            payout(OP_A, 8, 100);
            payout(OP_A, 9, 200);
            payout(OP_B, 8, 300);
        });

        it('flags the payout whose line kept who marked it and lost its time at settling; every other row is not flagged', async () => {
            crew(OP_A, 8, null, 50);
            crew(OP_A, 9, null, null);
            crew(OP_B, 8, HAND, ACTOR);
            const page = await listPendingLedgerEntries(ORG);
            expect(handOf(page.entries)).toEqual([[OP_A, 8, true], [OP_A, 9, false], [OP_B, 8, false]]);
            const marks = h.db.reads('operation_participants').filter((c) => !c.head);
            expect(marks).toHaveLength(1);
            expect(marks[0].preds).toEqual(expect.arrayContaining([
                { op: 'in', col: 'operation_id', val: [OP_A, OP_B] },
                { op: 'in', col: 'user_id', val: [8, 9] },
                { op: 'is', col: 'payout_paid_at', val: null },
                { op: 'notnull', col: 'payout_paid_by', val: null },
            ]));
        });

        it("the member's own desk reads it the same", async () => {
            crew(OP_A, 8, null, 50);
            const page = await getDeskForMemberEntries(8);
            expect(handOf(page)).toEqual([[OP_A, 8, true], [OP_B, 8, false]]);
        });

        it('a hand mark read that fails fails the desk: no row is drawn as not paid by hand on a read that did not land', async () => {
            crew(OP_A, 8, null, 50);
            h.db.fail = (c) => (c.table === 'operation_participants' ? { code: '57014', message: 'timeout' } : null);
            await expect(listPendingLedgerEntries(ORG)).rejects.toThrow('the payouts marked paid by hand');
        });

        describe('the read follows the desk, never the size of a roster (verify MEDIUM 1)', () => {
            const opN = (i: number) => `0c000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
            /** ops settled operations, each with one payout on the desk (to member 8) and a roster of crew, every line marked by hand. */
            const handMarkedOps = (ops: number, crewPerOp: number) => {
                h.db.tables.treasury_ledger_entries.length = 0;
                for (let o = 0; o < ops; o++) {
                    payout(opN(o), 8, 100);
                    for (let u = 0; u < crewPerOp; u++) crew(opN(o), u === 0 ? 8 : 1000 + u, null, 50);
                }
            };

            it('20 operations of 51 hand-marked crew (past 1,000 marked lines) flag every payout on the desk', async () => {
                handMarkedOps(20, 51);
                const page = await listPendingLedgerEntries(ORG);
                expect(page.entries).toHaveLength(20);
                expect(page.entries.every((e) => e.paidByHand === true)).toBe(true);
            });

            it("60 operations of 300 hand-marked crew each: the desk and one member's desk both read", async () => {
                handMarkedOps(60, 300);
                const page = await listPendingLedgerEntries(ORG);
                expect(page.entries.filter((e) => e.paidByHand)).toHaveLength(60);
                const mine = await getDeskForMemberEntries(8);
                expect(mine.filter((e) => e.paidByHand)).toHaveLength(60);
                for (const c of h.db.reads('operation_participants')) {
                    expect(c.preds).toEqual(expect.arrayContaining([{ op: 'in', col: 'user_id', val: [8] }]));
                }
            });

            it('a hand mark on a line the desk does not hold is never read (a rejected payout, a nothing-owed line)', async () => {
                crew(OP_A, 8, null, null);
                crew(OP_A, 40, null, 50);
                const page = await listPendingLedgerEntries(ORG);
                expect(handOf(page.entries)).toEqual([[OP_A, 8, false], [OP_A, 9, false], [OP_B, 8, false]]);
            });

            it('every read covers at most 1,000 (operation, payee) cells, and every pair the desk holds is in one read', () => {
                const payees = new Map<string, Set<number>>();
                for (let o = 0; o < 500; o++) payees.set(opN(o), new Set([o % 7 === 0 ? 8 : 2000 + o]));
                payees.set(opN(900), new Set(Array.from({ length: 500 }, (_, i) => 3000 + i)));
                const reads = handMarkReads(payees);
                for (const r of reads) expect(r.ops.length * r.users.length).toBeLessThanOrEqual(1000);
                for (const [op, members] of payees) {
                    const read = reads.find((r) => r.ops.includes(op));
                    expect(read, op).toBeDefined();
                    for (const m of members) expect(read?.users).toContain(m);
                }
            });
        });

        it('a desk with no settlement payout reads no roster', async () => {
            h.db.tables.treasury_ledger_entries.length = 0;
            seed('pending', 2);
            await listPendingLedgerEntries(ORG);
            expect(h.db.reads('operation_participants')).toEqual([]);
        });
    });

    it('both refuse a missing org before reading', async () => {
        await expect(listPendingLedgerEntries('')).rejects.toThrow('organizationId is required');
        await expect(listReceivables('')).rejects.toThrow('organizationId is required');
        expect(h.db.calls).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
describe("the overview's fallback follows 010's rules", () => {
    const put = (r: Row) => h.db.tables.treasury_ledger_entries.push(ledgerRow({ organization_id: ORG, account_id: 1, created_by_user_id: 8, ...r }));

    it('a pending payout is money going out, beside the pending withdrawals', async () => {
        put({ entry_type: 'payout', amount: -300, status: 'pending', category: 'payout', source: 'operation', source_id: 'op-1' });
        put({ entry_type: 'withdrawal', amount: -200, status: 'pending' });
        put({ entry_type: 'deposit', amount: 50, status: 'pending' });
        const o = await getFinancesOverview(ORG, DESK);
        expect(o.pendingWithdrawalsCount).toBe(2);
        expect(o.pendingWithdrawalsAmount).toBe(500);
        expect(o.pendingDepositsCount).toBe(1);
        expect(h.db.rpcs('finance_overview_stats')).toHaveLength(1);
    });

    it('a reversal nets to zero: the reversed original stays booked beside its −x row', async () => {
        const orig = ledgerRow({ organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 100, status: 'reversed', created_by_user_id: 8, created_at: ago(10), approved_at: ago(10) });
        h.db.tables.treasury_ledger_entries.push(orig);
        put({ entry_type: 'adjustment', amount: -100, status: 'confirmed', category: 'correction', related_entry_id: orig.id, created_at: ago(5), approved_at: ago(5) });
        expect((await getFinancesOverview(ORG, DESK)).thirtyDayNet).toBe(0);
    });

    it('windowed on when the money was booked, not when the claim was filed', async () => {
        put({ entry_type: 'deposit', amount: 500, status: 'confirmed', created_at: ago(40), approved_at: ago(3) });
        put({ entry_type: 'deposit', amount: 7, status: 'confirmed', created_at: ago(45), approved_at: ago(44) });
        put({ entry_type: 'deposit', amount: 9, status: 'pending', created_at: ago(1) });
        put({ entry_type: 'deposit', amount: 11, status: 'receivable', source: 'request', source_id: 'f:1', created_at: ago(1) });
        expect((await getFinancesOverview(ORG, DESK)).thirtyDayNet).toBe(500);
    });
});

// ---------------------------------------------------------------------------
describe('the CSV export', () => {
    it('carries the category, the source pair, the op link and the transfer group, after the old columns', async () => {
        await move();
        h.db.tables.treasury_ledger_entries.push(ledgerRow({
            organization_id: ORG, account_id: 1, entry_type: 'payout', amount: -90, status: 'pending', category: 'payout',
            source: 'operation', source_id: '11111111-1111-4111-8111-111111111111', operation_uuid: '11111111-1111-4111-8111-111111111111',
            transfer_group_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', created_by_user_id: ACTOR, counterparty_user_id: 8,
        }));
        const csv = await exportLedgerCsv(ORG, DESK);
        // Every cell is quoted (csvDocument); none of these values holds a quote or a comma.
        const rows = csv.split(/\r?\n/).filter(Boolean).map((l) => l.split(',').map((c) => c.replace(/^"|"$/g, '')));
        expect(rows[0]).toEqual([
            'created_at', 'account_id', 'entry_type', 'amount', 'status', 'memo', 'counterparty_name', 'counterparty_text',
            'created_by', 'approved_by', 'approved_at', 'notes', 'entry_id',
            'category', 'source', 'source_id', 'operation_uuid', 'transfer_group_id',
        ]);
        const payout = rows.find((r) => r[2] === 'payout');
        expect(payout?.slice(13)).toEqual([
            'payout', 'operation', '11111111-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        ]);
        const transfer = rows.filter((r) => r[2] === 'transfer').map((r) => r.slice(13));
        expect(transfer).toEqual([['', '', '', '', REQ], ['', '', '', '', REQ]]);
        expect(rows.every((r) => r.length === 18)).toBe(true);
    });
});
