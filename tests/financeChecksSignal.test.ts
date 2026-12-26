// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// `finances:checks_update` is id-only ({ statementId } here; the drift half sends { accountId }) and rides the STAFF
// channel (the `finances:` prefix). A filing sends it (and, on a correction, the ledger and account signals, each
// id-only); a close sends it; a refusal sends nothing. The drift half: the nightly check sends it for a newly seen and a
// cleared fault (never a standing one), and an operator's recompute sends it after the account signal. Asserted through
// the suite's signal sink (realtimeCapture), where the real broadcastToOrg lands every org signal.
// =============================================================================

import type { TreasuryDb } from './fixtures/treasuryLedgerDb';

const h = vi.hoisted(() => ({ db: null as unknown as TreasuryDb }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => k === 'channel'
            ? () => ({ httpSend: async () => ({ success: true }) })
            : (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/db/financeNotices.js', () => ({
    notifyStatementReview: vi.fn(async () => []), resolveStatementReview: vi.fn(async () => 0),
    notifyDriftSeen: vi.fn(async () => [8]), notifyDriftRepaired: vi.fn(async () => [8]),
}));

import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
import { capturedRealtimeSignals } from './helpers/realtimeCapture';
import { fileStatement, closeStatement } from '../lib/db/financeStatements';
import { runFinanceDrift } from '../lib/db/sweeps/financeDrift';

const ORG = '00000000-0000-4000-8000-000000000001';
const ACTOR = 7;
const STAFF = `db-staff-${ORG}`;

beforeEach(() => {
    h.db = makeTreasuryDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: { finances: { enabled: true } } }],
        users: [{ id: ACTOR, organization_id: ORG, name: 'Treasurer', deleted_at: null }],
        treasury_accounts: [{ id: 1, organization_id: ORG, name: 'General', type: 'general', game_handle: 'LYRAR_BANK', balance_cached: 1_000_000, is_active: true }],
    });
    h.db.ledger().push(ledgerRow({ organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 1_000_000, status: 'confirmed', category: 'dues_gifts' }));
});

const sent = () => capturedRealtimeSignals().map((s) => ({ channel: s.channel, event: s.event, payload: s.payload }));
const file = (typed: number, requestId: string) => fileStatement(ORG, ACTOR, {
    handle: 'LYRAR_BANK', ledgerTotal: 1_000_000, typed, requestId, ...(typed === 1_000_000 ? {} : { reason: 'unknown' }),
});

describe('finances:checks_update: id-only, on the staff channel', () => {
    it('an agreeing filing sends it with the statement id alone', async () => {
        const { statement } = await file(1_000_000, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
        expect(sent()).toEqual([{ channel: STAFF, event: 'finances:checks_update', payload: { statementId: statement.id } }]);
    });

    it('a correcting filing sends it, then the ledger and account signals, each id-only', async () => {
        const { statement, entryId } = await file(945_000, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
        expect(sent()).toEqual([
            { channel: STAFF, event: 'finances:checks_update', payload: { statementId: statement.id } },
            { channel: STAFF, event: 'finances:ledger_update', payload: { entryId } },
            { channel: STAFF, event: 'finances:account_update', payload: { accountId: 1 } },
        ]);
    });

    it('a close sends it with the statement id alone', async () => {
        const { statement } = await file(945_000, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc');
        const before = sent().length;
        await closeStatement(ORG, ACTOR, { statementId: statement.id, note: 'Checked.' });
        expect(sent().slice(before)).toEqual([{ channel: STAFF, event: 'finances:checks_update', payload: { statementId: statement.id } }]);
    });

    it('a refused filing sends nothing', async () => {
        await fileStatement(ORG, ACTOR, { handle: 'LYRAR_BANK', ledgerTotal: 999_000, typed: 945_000, reason: 'unknown', requestId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' }).catch(() => null);
        expect(sent()).toEqual([]);
    });
});

describe('finances:checks_update: the drift half, id-only, on the staff channel', () => {
    beforeEach(() => {
        Object.assign(h.db.tables.organizations[0], { suspended_at: null, subscription_status: 'active', member_count: 3, over_cap_grace_until: null, pricing_tier: 'free' });
        h.db.tables.pricing_tiers.push({ tier_name: 'free', max_members: null, is_active: true });
        // A second account stores 1,000 with nothing booked: in drift.
        h.db.tables.treasury_accounts.push({ id: 2, organization_id: ORG, name: 'Reserve', type: 'general', game_handle: 'LYRAR_BANK', balance_cached: 1_000, is_active: true });
    });

    it('a newly seen fault sends it with the account id alone; a standing one sends nothing', async () => {
        await runFinanceDrift();
        expect(sent()).toEqual([{ channel: STAFF, event: 'finances:checks_update', payload: { accountId: 2 } }]);
        await runFinanceDrift();
        expect(sent()).toHaveLength(1);
    });

    it('a cleared fault sends it with the account id alone', async () => {
        await runFinanceDrift();
        h.db.account(2)!.balance_cached = 0;
        await runFinanceDrift();
        expect(sent()).toEqual([
            { channel: STAFF, event: 'finances:checks_update', payload: { accountId: 2 } },
            { channel: STAFF, event: 'finances:checks_update', payload: { accountId: 2 } },
        ]);
    });

});
