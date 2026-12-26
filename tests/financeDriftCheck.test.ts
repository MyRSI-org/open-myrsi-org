// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// notify() is an in-memory recorder.
//   - Finances off and a suspended org are skipped (nothing of theirs is checked);
//   - pages of 500 until a page comes back short (1,001 accounts: three calls, never above the 1,000-row cut);
//   - a NEW fault: the treasurers told once, one `flagged` line naming the account (never a figure), a signal; two checks
//     at once tell once; a standing fault tells nobody again;
//   - a cleared fault clears its stamps and signals; a failed check stamps nothing, logs `failed`, and the next org is
//     still checked; past the deadline nothing is started (`deferred`).
// =============================================================================

import type { TreasuryDb, Row } from './fixtures/treasuryLedgerDb';

const h = vi.hoisted(() => ({
    db: null as unknown as TreasuryDb,
    notifies: [] as Record<string, unknown>[],
    recipients: [8, 9] as number[],
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => k === 'channel'
            ? () => ({ httpSend: async () => ({ success: true }) })
            : (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/db/notifications.js', () => ({
    notify: vi.fn(async (input: Record<string, unknown>) => { h.notifies.push(input); return { recipientIds: [...h.recipients], notificationIds: [] }; }),
    resolveNotifications: vi.fn(async () => 0),
}));

import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
import { capturedRealtimeSignals } from './helpers/realtimeCapture';
import { runFinanceDrift, FINANCE_DRIFT_PAGE } from '../lib/db/sweeps/financeDrift';
import { DRIFT_SEEN_BODY, DRIFT_SEEN_TITLE, DRIFT_SEEN_TYPE } from '../lib/db/financeNotices';

const ORG = '00000000-0000-4000-8000-000000000001';
const ORG_B = '00000000-0000-4000-8000-000000000002';
const OFF = '00000000-0000-4000-8000-000000000003';
const SUSPENDED = '00000000-0000-4000-8000-000000000004';

const org = (id: string, extra: Row = {}): Row => ({
    id, name: id, slug: id.slice(-4), features: { finances: { enabled: true } }, suspended_at: null, subscription_status: 'active',
    member_count: 5, over_cap_grace_until: null, pricing_tier: 'free', ...extra,
});
const account = (id: number, organizationId: string, balance: number, extra: Row = {}): Row => ({
    id, organization_id: organizationId, name: `Account ${id}`, type: 'general', balance_cached: balance, is_active: true, ...extra,
});
const deposit = (organizationId: string, accountId: number, amount: number) =>
    ledgerRow({ organization_id: organizationId, account_id: accountId, entry_type: 'deposit', amount, status: 'confirmed', category: 'dues_gifts' });

function seed(accounts: Row[], orgs: Row[] = [org(ORG), org(ORG_B), org(OFF, { features: { finances: { enabled: false } } }), org(SUSPENDED, { suspended_at: '2026-10-01T00:00:00.000Z' })]) {
    h.db = makeTreasuryDb({
        organizations: orgs,
        pricing_tiers: [{ tier_name: 'free', max_members: null, is_active: true }],
        treasury_accounts: accounts,
    });
}

const checkCalls = () => h.db.rpcs('finance_drift_check').map((c) => c.args as Row);
const lines = () => h.db.tables.sweep_actions.map((r) => ({ org: r.organization_id, subject: r.subject, record: r.record_id, outcome: r.outcome, count: r.count }));
const sent = () => capturedRealtimeSignals().map((s) => ({ channel: s.channel, event: s.event, payload: s.payload }));
const stamps = (id: number) => { const a = h.db.account(id)!; return { checked: a.drift_checked_at ?? null, seen: a.drift_seen_at ?? null, cached: a.drift_cached ?? null, computed: a.drift_computed ?? null }; };

beforeEach(() => {
    h.notifies = [];
    h.recipients = [8, 9];
});

describe('the drift check: which orgs', () => {
    it('checks the orgs with Finances on, never one with it off or one suspended', async () => {
        seed([account(1, ORG, 0), account(2, OFF, 0), account(3, SUSPENDED, 0), account(4, ORG_B, 0)]);
        const r = await runFinanceDrift();
        expect(checkCalls().map((a) => a.p_org)).toEqual([ORG, ORG_B]);
        expect(r.orgs).toBe(2);
        expect(stamps(2).checked).toBeNull();
        expect(stamps(3).checked).toBeNull();
        expect(stamps(1).checked).not.toBeNull();
    });

    it('an org gate it cannot read checks nothing', async () => {
        seed([account(1, ORG, 500)]);
        h.db.fail = (c) => (c.table === 'organizations' && c.verb === 'select' ? { code: 'PGRST000', message: 'down' } : null);
        const r = await runFinanceDrift();
        expect(r.failed).toBe(true);
        expect(checkCalls()).toEqual([]);
        expect(h.notifies).toEqual([]);
    });
});

describe('the drift check: pages', () => {
    it('pages 500 at a time until a page comes back short', async () => {
        expect(FINANCE_DRIFT_PAGE).toBeLessThanOrEqual(500);
        seed(Array.from({ length: 1001 }, (_, i) => account(i + 1, ORG, 0)), [org(ORG)]);
        const r = await runFinanceDrift();
        expect(checkCalls().map((a) => [a.p_after, a.p_limit])).toEqual([[null, 500], [500, 500], [1000, 500]]);
        expect(r.checked).toBe(1001);
        expect(h.db.tables.treasury_accounts.every((a) => a.drift_checked_at)).toBe(true);
    });
});

describe('the drift check: faults', () => {
    beforeEach(() => {
        // Account 1 agrees; account 2 stores 1,000 against a ledger of 900; account 3 is in ORG_B and agrees.
        seed([account(1, ORG, 500), account(2, ORG, 1000), account(3, ORG_B, 0)]);
        h.db.ledger().push(deposit(ORG, 1, 500), deposit(ORG, 2, 900));
    });

    it('a new fault tells the treasurers once, logs one flagged line naming the account, and signals it', async () => {
        const r = await runFinanceDrift();
        expect(r.newFaults).toBe(1);
        expect(h.notifies).toHaveLength(1);
        expect(h.notifies[0]).toMatchObject({
            organizationId: ORG, to: { permission: 'finance:manage' }, kind: 'fyi', category: 'work', source: 'finance', sourceId: 'drift:2',
            type: DRIFT_SEEN_TYPE, title: DRIFT_SEEN_TITLE, body: DRIFT_SEEN_BODY, metadata: { accountId: 2 },
        });
        expect(JSON.stringify(h.notifies[0])).not.toMatch(/1000|900/);
        expect(lines()).toEqual([
            { org: ORG, subject: 'treasury_account', record: '2', outcome: 'flagged', count: 1 },
            { org: ORG, subject: null, record: null, outcome: 'told', count: 2 },
        ]);
        expect(sent()).toEqual([{ channel: `db-staff-${ORG}`, event: 'finances:checks_update', payload: { accountId: 2 } }]);
        expect(stamps(2)).toMatchObject({ cached: 1000, computed: 900 });
        expect(stamps(2).seen).not.toBeNull();
        expect(stamps(1).seen).toBeNull();
    });

    it('two checks at once tell once; a standing fault is not told again', async () => {
        await Promise.all([runFinanceDrift(), runFinanceDrift()]);
        expect(h.notifies).toHaveLength(1);
        expect(lines().filter((l) => l.outcome === 'flagged')).toHaveLength(1);
        const seenAt = stamps(2).seen;
        await runFinanceDrift();
        expect(h.notifies).toHaveLength(1);
        expect(stamps(2).seen).toBe(seenAt);
    });

    it('a fault nobody can be told of is logged told_nobody, never told', async () => {
        h.recipients = [];
        await runFinanceDrift();
        expect(lines()).toEqual([
            { org: ORG, subject: 'treasury_account', record: '2', outcome: 'flagged', count: 1 },
            { org: ORG, subject: null, record: null, outcome: 'told_nobody', count: 1 },
        ]);
    });

    it('a cleared fault clears its stamps and signals, telling nobody', async () => {
        await runFinanceDrift();
        // The ledger catches up (the missing 100 booked): the stored balance is its booked sum again.
        h.db.ledger().push(deposit(ORG, 2, 100));
        h.notifies = [];
        const before = sent().length;
        const r = await runFinanceDrift();
        expect(r.cleared).toBe(1);
        expect(stamps(2)).toMatchObject({ seen: null, cached: null, computed: null });
        expect(h.notifies).toEqual([]);
        expect(sent().slice(before)).toEqual([{ channel: `db-staff-${ORG}`, event: 'finances:checks_update', payload: { accountId: 2 } }]);
    });

    it('a failed check stamps nothing, tells nobody, logs failed, and the next org is still checked', async () => {
        h.db.fail = (c) => (c.table === 'finance_drift_check' && (c.args as Row).p_org === ORG ? { code: '40P01', message: 'deadlock detected' } : null);
        const r = await runFinanceDrift();
        expect(r.failed).toBe(true);
        expect(stamps(1).checked).toBeNull();
        expect(stamps(2)).toEqual({ checked: null, seen: null, cached: null, computed: null });
        expect(h.notifies).toEqual([]);
        expect(sent()).toEqual([]);
        expect(lines()).toEqual([{ org: ORG, subject: null, record: null, outcome: 'failed', count: 1 }]);
        expect(stamps(3).checked).not.toBeNull();
    });

    it('past its deadline it starts nothing and logs each org deferred', async () => {
        const r = await runFinanceDrift({ stopAtMs: Date.now() - 1 });
        expect(r.deferred).toBe(true);
        expect(checkCalls()).toEqual([]);
        expect(lines().map((l) => [l.org, l.outcome])).toEqual([[ORG, 'deferred'], [ORG_B, 'deferred']]);
    });
});
