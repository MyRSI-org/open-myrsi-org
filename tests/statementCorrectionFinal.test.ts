// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A statement's correction can never be reversed; the next statement corrects it. 041's trigger refuses the flip (P0001
// `statement_correction_final`, nothing written) and lib/db/finances.ts says so in words (409). A hand adjustment still
// reverses as before. Against the treasury fake (041's trigger in finance_reverse_entry).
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
vi.mock('../lib/db/financeNotices.js', () => ({ notifyStatementReview: vi.fn(async () => []), resolveStatementReview: vi.fn(async () => 0) }));

import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
import { fileStatement } from '../lib/db/financeStatements';
import { reverseLedgerEntry, recordAdjustment, STATEMENT_CORRECTION_FINAL_WORDS } from '../lib/db/finances';
import { RenderableDenial } from '../lib/errors';

const ORG = '00000000-0000-4000-8000-000000000001';
const ACTOR = 7;

beforeEach(() => {
    h.db = makeTreasuryDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: { finances: { enabled: true } } }],
        users: [{ id: ACTOR, organization_id: ORG, name: 'Treasurer', deleted_at: null }],
        treasury_accounts: [{ id: 1, organization_id: ORG, name: 'General', type: 'general', game_handle: 'LYRAR_BANK', balance_cached: 1_000_000, is_active: true }],
    });
    h.db.ledger().push(ledgerRow({ organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 1_000_000, status: 'confirmed', category: 'dues_gifts' }));
});

describe("a statement's correction is final", () => {
    it('reversing it is refused in words (409); nothing is written and the balance stays', async () => {
        const { entryId } = await fileStatement(ORG, ACTOR, { handle: 'LYRAR_BANK', ledgerTotal: 1_000_000, typed: 945_000, reason: 'unknown', requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
        const before = h.db.ledger().length;
        const err = await reverseLedgerEntry(ORG, ACTOR, String(entryId), 'typed wrong').catch((e) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err).toMatchObject({ message: STATEMENT_CORRECTION_FINAL_WORDS, clientCode: 'STATEMENT_CORRECTION_FINAL', httpStatus: 409 });
        expect(h.db.ledger()).toHaveLength(before);
        expect(h.db.ledger().find((r) => r.id === entryId)?.status).toBe('confirmed');
        expect((h.db.account(1) as Row).balance_cached).toBe(945_000);
    });

    it('a hand adjustment still reverses', async () => {
        const adj = await recordAdjustment(ORG, ACTOR, { accountId: 1, amount: -5_000, reason: 'Typo' });
        await reverseLedgerEntry(ORG, ACTOR, adj.id, 'Undo the typo');
        expect(h.db.ledger().find((r) => r.id === adj.id)?.status).toBe('reversed');
        expect((h.db.account(1) as Row).balance_cached).toBe(1_000_000);
    });
});
