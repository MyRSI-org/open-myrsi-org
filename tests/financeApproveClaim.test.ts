// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// Approving a payment claim whose receivable was written off.
//
// A module expects money (a receivable R); someone marks it paid (a pending deposit claim C, linked by
// related_entry_id); someone else withdraws R (it is written off, `rejected`). 010's after-status
// trigger then refuses C's approval (P0001 `receivable_not_waiting`) and finance_approve_entry rolls
// back whole: C stays pending, nothing is booked, R stays written off. approveLedgerEntry turns that
// into words and a 409 (RECEIVABLE_NOT_WAITING) that say what is true and name the one button that
// clears the claim off the desk. Run against the treasury fake, which mirrors the trigger, with the
// real ledger spine (post, mark paid).
// =============================================================================

import type { TreasuryDb, Row } from './fixtures/treasuryLedgerDb';

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/treasuryLedgerDb').TreasuryDb,
    broadcasts: [] as Array<{ event: string; payload: Record<string, unknown> }>,
    resolves: [] as unknown[],
    notices: [] as unknown[],
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => k === 'channel'
            ? () => ({ httpSend: async (event: string, payload: Record<string, unknown>) => { h.broadcasts.push({ event, payload }); return { success: true }; } })
            : (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/db/notifications.js', () => ({
    resolveNotifications: async (r: unknown) => { h.resolves.push(r); return 0; },
    notify: async () => ({ recipientIds: [], notificationIds: [] }),
    createNotification: async () => null,
}));
vi.mock('../lib/push.js', () => ({ sendPushToPermission: async () => undefined }));
vi.mock('../lib/db/settlement.js', () => ({
    getSettlementPreview: async () => null, settleOperation: async () => null, resolvePayoutsOwedIfDone: async () => undefined, PAYOUTS_OWED_TYPE: 'finance_payouts_owed',
}));
vi.mock('../lib/db.js', async () => {
    const finances = await import('../lib/db/finances');
    return {
        ...finances,
        createNotification: async (...args: unknown[]) => { h.notices.push(args); return null; },
        broadcastOpChange: async () => undefined,
    };
});

import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
import { approveLedgerEntry, rejectLedgerEntry } from '../lib/db/finances';
import { postLedgerEntry, markReceivablePaid } from '../lib/db/ledgerSpine';
import { toLedgerEntry } from '../lib/db/mappers';
import { deskVerbs } from '../lib/ledgerSourceLine';
import { RenderableDenial } from '../lib/errors';
const { financesActions } = await import('../api/actions/finances');

const ORG = '00000000-0000-4000-8000-000000000001';
const DESK_OFFICER = 7;
const MARKER = 8;   // marked the receivable paid
const WORDS = 'The money this payment was for was written off, so it can\'t be matched. Choose "Not there" to clear it.';

let R: Row;
let C: Row;

function world(receivableStatus: 'receivable' | 'rejected'): TreasuryDb {
    R = ledgerRow({
        organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 800, status: receivableStatus, category: 'cargo_sale',
        source: 'marketplace', source_id: 'sale:41', counterparty_user_id: MARKER, created_by_user_id: MARKER,
        notes: receivableStatus === 'rejected' ? '[withdrawn] The buyer backed out' : null,
    });
    C = ledgerRow({
        organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 800, status: 'pending', category: 'cargo_sale',
        source: 'marketplace', source_id: 'sale:41', related_entry_id: R.id, counterparty_user_id: MARKER, created_by_user_id: MARKER,
    });
    return makeTreasuryDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: { finances: { enabled: true } } }],
        users: [
            { id: DESK_OFFICER, organization_id: ORG, name: 'Treasurer', deleted_at: null },
            { id: MARKER, organization_id: ORG, name: 'Trader', deleted_at: null },
        ],
        treasury_accounts: [{ id: 1, organization_id: ORG, name: 'General', type: 'general', balance_cached: 10_000, is_active: true }],
        treasury_ledger_entries: [R, C],
    });
}

const snapshot = () => JSON.stringify({ ledger: h.db.ledger(), accounts: h.db.tables.treasury_accounts });
const statusOf = (row: Row) => h.db.ledger().find((r) => r.id === row.id)?.status;

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.broadcasts.push({ event: s.event, payload: s.payload }); });

beforeEach(() => {
    h.db = world('rejected');
    h.broadcasts = [];
    h.resolves = [];
    h.notices = [];
});

// ---------------------------------------------------------------------------
describe('a claim whose receivable was written off', () => {
    it('is refused in words with a 409; nothing is booked, nothing moves, nothing is signalled', async () => {
        const before = snapshot();
        const err = await approveLedgerEntry(ORG, DESK_OFFICER, String(C.id)).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err).toMatchObject({ clientCode: 'RECEIVABLE_NOT_WAITING', httpStatus: 409, message: WORDS });
        expect(err).toMatchObject({ auditEvent: 'finance.receivable.refused', outcome: 'refused', auditFields: { organizationId: ORG, entryId: C.id } });
        expect(snapshot()).toBe(before);
        expect(statusOf(C)).toBe('pending');
        expect(statusOf(R)).toBe('rejected');
        expect(h.db.account(1)?.balance_cached).toBe(10_000);
        expect(h.db.rpcs('finance_approve_entry')).toHaveLength(1);
        expect(h.broadcasts).toEqual([]);
    });

    it('through the handler: the stays open and nobody is told it was confirmed', async () => {
        const approve = (financesActions as unknown as Record<string, (p: unknown) => Promise<unknown>>)['finance:approve_entry'];
        const err = await approve({ organizationId: ORG, userId: DESK_OFFICER, entryId: String(C.id) }).catch((e: unknown) => e);
        expect(err).toMatchObject({ clientCode: 'RECEIVABLE_NOT_WAITING', httpStatus: 409, message: WORDS });
        expect(h.resolves).toEqual([]);
        expect(h.notices).toEqual([]);
        expect(statusOf(C)).toBe('pending');
    });

    it('the words name the button the desk shows on a claim', () => {
        const claim = toLedgerEntry(C as never);
        expect(WORDS).toContain(`"${deskVerbs(claim).reject}"`);
    });

    it('that button (reject) then clears the claim, and the receivable stays written off', async () => {
        await approveLedgerEntry(ORG, DESK_OFFICER, String(C.id)).catch(() => undefined);
        expect(await rejectLedgerEntry(ORG, DESK_OFFICER, String(C.id), 'The sale was written off')).toBe(true);
        expect(statusOf(C)).toBe('rejected');
        expect(statusOf(R)).toBe('rejected');
        expect(h.db.account(1)?.balance_cached).toBe(10_000);
    });

    it("any other refusal from the function is not dressed as this one (the message is matched, not the code)", async () => {
        h.db.fail = (c) => (c.verb === 'rpc' && c.table === 'finance_approve_entry' ? { code: 'P0001', message: 'Entry was no longer pending' } : null);
        const err = await approveLedgerEntry(ORG, DESK_OFFICER, String(C.id)).catch((e: unknown) => e);
        expect(err).not.toBeInstanceOf(RenderableDenial);
        expect((err as Error).message).toBe('Failed to approve entry');
    });
});

// ---------------------------------------------------------------------------
// Ported from the fold's money verifier: a claim left pending on a written-off sale (a failed re-read
// in mark paid left it there; seeded here directly) used to be bookable, and the sale's source key is
// free once it is written off, so the module could raise it again and it was booked twice.
describe('a claim left on a written-off sale, and the sale raised again', () => {
    it('the stale claim cannot be booked; the sale raised again is booked once', async () => {
        const raised = await postLedgerEntry({
            organizationId: ORG, actorUserId: MARKER, source: 'marketplace', sourceId: 'sale:41', direction: 'in',
            amount: 800, category: 'cargo_sale', accountId: 1,
        });
        if (raised.status === 'finances_off') throw new Error('Finances is on in this world');
        const { claim: fresh } = await markReceivablePaid(ORG, MARKER, raised.entry.id);

        const stale = await approveLedgerEntry(ORG, DESK_OFFICER, String(C.id)).catch((e: unknown) => e);
        expect(stale).toMatchObject({ clientCode: 'RECEIVABLE_NOT_WAITING', httpStatus: 409, message: WORDS });
        expect(await approveLedgerEntry(ORG, DESK_OFFICER, fresh.id)).toBe(true);
        expect(await rejectLedgerEntry(ORG, DESK_OFFICER, String(C.id), 'The sale was written off')).toBe(true);

        expect(h.db.account(1)?.balance_cached).toBe(10_800);
        expect(statusOf(R)).toBe('rejected');
        expect(statusOf(C)).toBe('rejected');
        expect(h.db.ledger().find((r) => r.id === raised.entry.id)?.status).toBe('collected');
    });
});

// ---------------------------------------------------------------------------
describe('a claim whose receivable still waits', () => {
    it('is approved, collects the receivable, and books the money once', async () => {
        h.db = world('receivable');
        expect(await approveLedgerEntry(ORG, DESK_OFFICER, String(C.id))).toBe(true);
        expect(statusOf(C)).toBe('confirmed');
        expect(statusOf(R)).toBe('collected');
        expect(h.db.account(1)?.balance_cached).toBe(10_800);
        expect(h.broadcasts.map((b) => b.event)).toEqual(['finances:ledger_update', 'finances:account_update']);
    });
});
