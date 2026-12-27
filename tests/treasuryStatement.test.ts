// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The typed treasury statement on the server (lib/db/financeStatements.ts fileStatement), against the treasury fake
// (041's finance_file_statement in its order). ONE per alt: the ledger's figure is every account naming the alt. Agreeing
// writes no ledger row; a disagreement needs a reason and writes ONE confirmed CORRECTION of exactly typed − ledger on an
// active account of that alt, in the same call. The ledger moved since the figure was read is 409 in words, nothing
// written; a replay answers the first filing; an account of another alt or org is a SecurityDenial; below zero, drift and
// waiting are refused in words; free text past STATEMENT_NOTE_MAX is refused, never cut; Finances off is refused. The
// owed review is statementOwedPairs'; here it is a spy.
// =============================================================================

import type { TreasuryDb, Row } from './fixtures/treasuryLedgerDb';

const h = vi.hoisted(() => ({ db: null as unknown as TreasuryDb, owed: [] as unknown[][] }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => k === 'channel'
            ? () => ({ httpSend: async () => ({ success: true }) })
            : (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/db/financeNotices.js', () => ({
    notifyStatementReview: vi.fn(async (...args: unknown[]) => { h.owed.push(args); return [8]; }),
    resolveStatementReview: vi.fn(async () => 1),
}));

import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
import { fileStatement, STATEMENT_WORDS } from '../lib/db/financeStatements';
import { STATEMENT_NOTE_MAX, STATEMENT_LINE_MAX, composeStatementNote } from '../lib/treasuryStatements';
import { RenderableDenial, SecurityDenial } from '../lib/errors';

const ORG = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const ACTOR = 7;
const REQ = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const REQ2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

// LYRAR_BANK holds General (1) 1,000,000 and a reserve (2) 200,000: the ledger says 1,200,000.
const booked = (accountId: number, amount: number, org = ORG): Row =>
    ledgerRow({ organization_id: org, account_id: accountId, entry_type: amount > 0 ? 'deposit' : 'withdrawal', amount, status: 'confirmed', category: amount > 0 ? 'dues_gifts' : 'repairs' });

beforeEach(() => {
    h.owed = [];
    h.db = makeTreasuryDb({
        organizations: [
            { id: ORG, name: 'Org', slug: 'org', features: { finances: { enabled: true } } },
            { id: OTHER, name: 'Other', slug: 'other', features: { finances: { enabled: true } } },
        ],
        users: [{ id: ACTOR, organization_id: ORG, name: 'Treasurer', deleted_at: null }],
        treasury_accounts: [
            { id: 2, organization_id: ORG, name: 'Reserve', type: 'reserve', game_handle: 'LYRAR_BANK', balance_cached: 200_000, is_active: true, created_at: '2026-01-01T00:00:00Z' },
            { id: 1, organization_id: ORG, name: 'General', type: 'general', game_handle: 'lyrar_bank', balance_cached: 1_000_000, is_active: true, created_at: '2026-02-01T00:00:00Z' },
            { id: 3, organization_id: ORG, name: 'Ops float', type: 'ops', game_handle: 'OTHER_ALT', balance_cached: 50_000, is_active: true, created_at: '2026-01-01T00:00:00Z' },
            { id: 9, organization_id: OTHER, name: 'Theirs', type: 'general', game_handle: 'LYRAR_BANK', balance_cached: 70_000, is_active: true, created_at: '2026-01-01T00:00:00Z' },
        ],
    });
    h.db.ledger().push(booked(1, 1_000_000), booked(2, 200_000), booked(3, 50_000), booked(9, 70_000, OTHER));
});

const file = (over: Record<string, unknown> = {}) => fileStatement(ORG, ACTOR, { handle: 'LYRAR_BANK', ledgerTotal: 1_200_000, typed: 1_200_000, requestId: REQ, ...over });
const refusal = async (p: Promise<unknown>) => {
    try { await p; return 'written'; } catch (e) {
        if (e instanceof RenderableDenial) return { code: e.clientCode, status: e.httpStatus, message: e.message };
        if (e instanceof SecurityDenial) return { denial: e.message };
        return { error: (e as Error).message };
    }
};
const corrections = () => h.db.ledger().filter((r) => r.entry_type === 'adjustment');
const statements = () => h.db.tables.treasury_statements;
const acct = (id: number) => h.db.account(id) as Row;

describe('agreeing: the statement alone', () => {
    it('writes the statement row and no ledger row; nothing is owed', async () => {
        const before = h.db.ledger().length;
        const out = await file();
        expect(out).toMatchObject({ outcome: 'agreed', entryId: null, replay: false });
        expect(out.statement).toMatchObject({ gameHandle: 'LYRAR_BANK', ledgerTotal: 1_200_000, typedTotal: 1_200_000, difference: 0, reason: null, correctionEntryId: null, filedBy: ACTOR });
        expect(out.statement.accounts).toEqual([{ id: 1, balance: 1_000_000 }, { id: 2, balance: 200_000 }]);
        expect(h.db.ledger()).toHaveLength(before);
        expect(statements()).toHaveLength(1);
        expect(h.owed).toEqual([]);
    });

    it('files while entries wait on the desk (only a disagreement waits)', async () => {
        h.db.ledger().push(ledgerRow({ organization_id: ORG, account_id: 1, entry_type: 'payout', amount: -55_000, status: 'pending', category: 'payout', counterparty_user_id: ACTOR }));
        expect((await file()).outcome).toBe('agreed');
    });

    it('takes no reason or note', async () => {
        expect(await refusal(file({ reason: 'unknown' }))).toEqual({ code: 'STATEMENT_AGREES', status: 400, message: STATEMENT_WORDS.agreeing });
        expect(statements()).toHaveLength(0);
    });
});

describe('disagreeing: ONE confirmed CORRECTION of exactly typed − ledger', () => {
    it('lands on the alt\'s General, signed by the officer, the balance moved and the statement linking it', async () => {
        const out = await file({ typed: 1_145_000, reason: 'unrecorded_spend', note: 'Fuel run never logged' });
        expect(out.outcome).toBe('corrected');
        expect(corrections()).toHaveLength(1);
        const [c] = corrections();
        expect(c).toMatchObject({
            account_id: 1, amount: -55_000, status: 'confirmed', category: 'correction', created_by_user_id: ACTOR, approved_by_user_id: ACTOR,
            notes: composeStatementNote('unrecorded_spend', 'Fuel run never logged'),
        });
        expect(acct(1).balance_cached).toBe(945_000);
        expect(acct(2).balance_cached).toBe(200_000);
        expect(out.statement).toMatchObject({ difference: -55_000, reason: 'unrecorded_spend', correctionAccountId: 1, correctionEntryId: c.id });
        expect(out.entryId).toBe(c.id);
        expect(h.owed).toEqual([[ORG, out.statement.id, ACTOR]]);
    });

    it('lands on another account of the alt when the officer picks it', async () => {
        await file({ typed: 1_250_000, reason: 'deposit_never_arrived', accountId: 2 });
        expect(corrections().map((r) => [r.account_id, r.amount])).toEqual([[2, 50_000]]);
    });

    it('without a reason is refused before anything is called or written', async () => {
        expect(await refusal(file({ typed: 1_100_000 }))).toEqual({ code: 'STATEMENT_REASON', status: 400, message: STATEMENT_WORDS.reason });
        expect(h.db.rpcs('finance_file_statement')).toEqual([]);
        expect(statements()).toHaveLength(0);
    });

    it('the ledger moved since the figure was read: 409 in words, nothing written', async () => {
        expect(await refusal(file({ ledgerTotal: 1_190_000, typed: 1_100_000, reason: 'unknown' })))
            .toEqual({ code: 'STATEMENT_LEDGER_MOVED', status: 409, message: STATEMENT_WORDS.changed });
        expect(corrections()).toEqual([]);
        expect(statements()).toHaveLength(0);
        expect(acct(1).balance_cached).toBe(1_000_000);
    });

    it('a replay of the request id answers the first filing; nothing is written or owed twice', async () => {
        const first = await file({ typed: 1_145_000, reason: 'unknown' });
        const again = await file({ typed: 1_145_000, reason: 'unknown' });
        expect(again).toMatchObject({ outcome: 'corrected', entryId: first.entryId, replay: true });
        expect(again.statement.id).toBe(first.statement.id);
        expect(corrections()).toHaveLength(1);
        expect(acct(1).balance_cached).toBe(1_145_000 - 200_000);
        expect(h.owed).toHaveLength(1);
    });

    it.each([
        ['another alt of this org', 3],
        ['another org', 9],
    ])('an account of %s is a SecurityDenial, nothing called', async (_l, accountId) => {
        expect(await refusal(file({ typed: 1_100_000, reason: 'unknown', accountId }))).toHaveProperty('denial');
        expect(h.db.rpcs('finance_file_statement')).toEqual([]);
        expect(corrections()).toEqual([]);
    });

    it('below zero is refused in words', async () => {
        expect(await refusal(file({ typed: 100_000, reason: 'game_reset', accountId: 2 })))
            .toEqual({ code: 'STATEMENT_SHORT', status: 409, message: STATEMENT_WORDS.short });
        expect(corrections()).toEqual([]);
        expect(acct(2).balance_cached).toBe(200_000);
    });

    it('that word names the way through and assumes no picker: an alt with one active account has none', () => {
        expect(STATEMENT_WORDS.short).toContain('Move the balance into one');
        expect(STATEMENT_WORDS.short).not.toMatch(/pick/i);
    });

    it('an account archived behind an open sheet is a refusal with a status, so the sheet can say Not filed; nothing called', async () => {
        acct(2).is_active = false;
        expect(await refusal(file({ typed: 1_100_000, reason: 'unknown', accountId: 2 })))
            .toEqual({ code: 'STATEMENT_ACCOUNT_ARCHIVED', status: 409, message: STATEMENT_WORDS.account_archived });
        expect(h.db.rpcs('finance_file_statement')).toEqual([]);
    });

    it('an alt in drift is refused in words', async () => {
        acct(2).balance_cached = 210_000;
        expect(await refusal(file({ ledgerTotal: 1_210_000, typed: 1_100_000, reason: 'unknown' })))
            .toEqual({ code: 'STATEMENT_DRIFT', status: 409, message: STATEMENT_WORDS.drift });
        expect(statements()).toHaveLength(0);
    });

    it('waiting on the desk: refused in words, nothing written', async () => {
        h.db.ledger().push(ledgerRow({ organization_id: ORG, account_id: 2, entry_type: 'deposit', amount: 12_000, status: 'receivable', category: 'contract', source: 'marketplace', source_id: 'contract:x:stage:1' }));
        expect(await refusal(file({ typed: 1_145_000, reason: 'unknown' })))
            .toEqual({ code: 'STATEMENT_WAITING', status: 409, message: STATEMENT_WORDS.waiting });
        expect(corrections()).toEqual([]);
        expect(statements()).toHaveLength(0);
    });

    it('every account of the alt archived: refused in words (clear the archived balance first)', async () => {
        acct(1).is_active = false;
        acct(2).is_active = false;
        expect(await refusal(file({ typed: 1_100_000, reason: 'unknown' })))
            .toEqual({ code: 'STATEMENT_NO_ACCOUNT', status: 409, message: STATEMENT_WORDS.no_account });
    });
});

describe('free text is refused past its bound, never cut', () => {
    it('one character past STATEMENT_NOTE_MAX is refused before anything is called', async () => {
        expect(await refusal(file({ typed: 1_145_000, reason: 'deposit_never_arrived', note: 'x'.repeat(STATEMENT_NOTE_MAX + 1) })))
            .toEqual({ error: `Keep the note under ${STATEMENT_NOTE_MAX} characters.` });
        expect(h.db.rpcs('finance_file_statement')).toEqual([]);
    });

    it('exactly STATEMENT_NOTE_MAX beside the longest reason is written whole, within the ledger\'s 500', async () => {
        const note = 'y'.repeat(STATEMENT_NOTE_MAX);
        await file({ typed: 1_145_000, reason: 'deposit_never_arrived', note });
        const notes = String(corrections()[0].notes);
        expect(notes.endsWith(note)).toBe(true);
        expect(notes.length).toBeLessThanOrEqual(STATEMENT_LINE_MAX);
    });
});

describe('Finances off', () => {
    it('is refused in words, read now (never a cached gate); nothing called', async () => {
        (h.db.tables.organizations[0] as Row).features = { finances: { enabled: false } };
        expect(await refusal(file())).toEqual({ code: 'FINANCES_OFF', status: 409, message: STATEMENT_WORDS.finances_off });
        expect(h.db.rpcs('finance_file_statement')).toEqual([]);
    });
});
