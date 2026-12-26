// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The desk's approve / reject handlers on a settled operation's payouts, end to end: the real
// handlers (api/actions/finances.ts), the real ledger writer (lib/db/finances.ts) and the real
// owed-work count (lib/db/settlement.ts resolvePayoutsOwedIfDone) against the treasury fake.
//
//   - approving a payout IS paying it: the payee is told "You've been paid" with their own
//     figure (they are party to it); the settler who wrote the batch is told nothing (one notice
//     per payout otherwise), and nobody is told about their own approval.
//   - the op's "payouts are owed" action resolves for the group ONLY when the op has no pending
//     payout left — after an approve OR a reject — and never for another op's rows or a
//     non-operation payout; a failed count never fails the verdict;
//   - an entry a person submitted still tells them, worded by what it is (a Payout is not a
//     "Withdrawal"); an entry with a source (a module's, a claim from a receivable) tells no creator;
//   - paying, declining or reversing an operation's payout tells the op: one id-only
//     operation_update through lib/db/ops.ts broadcastOpChange (host, and a joint op's allies), so
//     the op screen's mirrored paid state refreshes; nothing for any other row, and never when the
//     ledger refused the verdict; a failed signal never fails the verdict.
//   - a reversal tells the member the entry names and whoever filed it by hand, bell only and generic, once each, never
//     the officer who pressed it, no filer for an entry with a source, never a Client by role id (nobody when that role cannot be
//     placed or a recipient cannot be read); a failed notice never fails the reversal.
// =============================================================================

import type { TreasuryDb, Row } from './fixtures/treasuryLedgerDb';

const h = vi.hoisted(() => ({
    db: null as unknown as TreasuryDb,
    resolves: [] as any[],
    notices: [] as Array<{ organizationId: string; userId: number; input: Record<string, unknown> }>,
    opSignals: [] as Array<[string, string | undefined]>,
    opSignalFails: false,
    notified: [] as Array<Record<string, any>>,
    notifyFails: false,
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
    notify: vi.fn(async (input: Record<string, unknown>) => {
        if (h.notifyFails) throw new Error('bell down');
        h.notified.push(input);
        return { recipientIds: [], notificationIds: [] };
    }),
    createNotification: vi.fn(async () => null),
    resolveNotifications: vi.fn(async (input: unknown) => { h.resolves.push(input); return 1; }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToPermission: vi.fn(async () => undefined), sendPushToUsers: vi.fn(async () => undefined) }));
// Here nobody else holds finance:approve, so a payee may approve their own payout and the notice rules below are what is under
// test.
vi.mock('../lib/db/permissionHolders.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    usersHoldingPermission: vi.fn(async () => ({ ids: [], saturated: false })),
}));
// The barrel the handlers read: the REAL finances module, and a recorder for the notices.
vi.mock('../lib/db.js', async () => {
    const finances = await import('../lib/db/finances');
    return {
        ...finances,
        createNotification: vi.fn(async (organizationId: string, userId: number, input: Record<string, unknown>) => {
            h.notices.push({ organizationId, userId, input });
            return null;
        }),
        // lib/db/ops.ts broadcastOpChange (the host, and a joint op's accepted allies): recorded here.
        broadcastOpChange: vi.fn(async (operationId: string, callerOrgId?: string) => {
            if (h.opSignalFails) throw new Error('realtime down');
            h.opSignals.push([operationId, callerOrgId]);
        }),
    };
});

import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
const { financesActions } = await import('../api/actions/finances');
const { cache } = await import('../lib/cache');

const ORG = '00000000-0000-4000-8000-000000000001';
const OP = '11111111-1111-4111-8111-111111111111';
const OTHER_OP = '44444444-4444-4444-8444-444444444444';
const SETTLER = 3;
const APPROVER = 4;
const PILOT_A = 10;
const PILOT_B = 11;
const CLIENT = 12;
const ROLE = { member: 3, client: 4 };
const GROUP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const act = (name: string) => (financesActions as unknown as Record<string, (p: unknown) => Promise<unknown>>)[name];
const approve = (entryId: string, userId = APPROVER) => act('finance:approve_entry')({ organizationId: ORG, userId, entryId });
const reject = (entryId: string, userId = APPROVER) => act('finance:reject_entry')({ organizationId: ORG, userId, entryId, reason: 'wrong figure' });

const payout = (counterparty: number, amount: number, over: Row = {}): Row => ledgerRow({
    organization_id: ORG, account_id: 1, entry_type: 'payout', amount: -amount, status: 'pending', category: 'payout',
    source: 'operation', source_id: OP, operation_uuid: OP, transfer_group_id: GROUP,
    counterparty_user_id: counterparty, created_by_user_id: SETTLER, ...over,
});

let A: Row;
let B: Row;

beforeEach(() => {
    A = payout(PILOT_A, 271_818);
    B = payout(PILOT_B, 271_818);
    h.db = makeTreasuryDb({
        users: [SETTLER, APPROVER, PILOT_A, PILOT_B, CLIENT].map((id) => ({
            id, organization_id: ORG, name: `U${id}`, deleted_at: null, role_id: id === CLIENT ? ROLE.client : ROLE.member,
        })),
        treasury_accounts: [{ id: 1, organization_id: ORG, name: 'General', type: 'general', balance_cached: 5_000_000, is_active: true }],
        treasury_ledger_entries: [A, B],
    });
    h.resolves = [];
    h.notices = [];
    h.opSignals = [];
    h.opSignalFails = false;
    h.notified = [];
    h.notifyFails = false;
    cache.set(`system_roles:${ORG}`, { client: { id: ROLE.client, name: 'Client' } }, 60_000);
});

const owedResolves = () => h.resolves.filter((r) => r.source === 'operation');

// ---------------------------------------------------------------------------
describe('paying a settled operation', () => {
    it("the payee is told they've been paid, with their own figure; the settler is told nothing", async () => {
        expect(await approve(String(A.id))).toEqual({ applied: true });
        expect(h.notices).toEqual([{
            organizationId: ORG, userId: PILOT_A,
            input: {
                type: 'finance_paid', title: "You've been paid", body: '271,818 aUEC from the org treasury.', link: '?view=finances&page=money',
                metadata: { entryId: A.id }, category: 'about_me', source: 'finance', sourceId: A.id,
            },
        }]);
        expect(h.db.account(1)?.balance_cached).toBe(5_000_000 - 271_818);
    });

    it('the owed action waits while a payout is still pending, and resolves at the LAST one', async () => {
        await approve(String(A.id));
        expect(owedResolves()).toEqual([]);
        await approve(String(B.id));
        expect(owedResolves()).toEqual([{
            organizationId: ORG, source: 'operation', sourceId: OP, scope: 'group',
            resolvedBy: { by: 'user', userId: APPROVER }, types: ['finance_payouts_owed'],
        }]);
    });

    it('a declined payout is the work done too: the last verdict may be a reject', async () => {
        await approve(String(A.id));
        expect(await reject(String(B.id))).toEqual({ applied: true });
        expect(owedResolves()).toHaveLength(1);
        expect(owedResolves()[0]).toMatchObject({ sourceId: OP, types: ['finance_payouts_owed'] });
        // …and the settler is not told their "submission" was rejected.
        expect(h.notices.filter((n) => n.userId === SETTLER)).toEqual([]);
    });

    it("another operation's pending payout does not hold this one open", async () => {
        h.db.tables.treasury_ledger_entries.push(payout(PILOT_A, 5, { source_id: OTHER_OP, operation_uuid: OTHER_OP, transfer_group_id: null }));
        await approve(String(A.id));
        await approve(String(B.id));
        expect(owedResolves().map((r) => r.sourceId)).toEqual([OP]);
    });

    it('a payout that is not an operation’s never touches the owed action', async () => {
        const fleet = payout(PILOT_A, 9, { source: 'fleet', source_id: 'repair:1', operation_uuid: null, transfer_group_id: null });
        h.db.tables.treasury_ledger_entries.push(fleet);
        await approve(String(fleet.id));
        expect(owedResolves()).toEqual([]);
        expect(h.db.rpcs()).toHaveLength(1);
    });

    it('a payee who approved their own payout is not told about it', async () => {
        await approve(String(A.id), PILOT_A);
        expect(h.notices).toEqual([]);
    });

    it('a failed count never fails the verdict (the ledger already moved)', async () => {
        await approve(String(A.id));
        h.db.fail = (c) => (c.head ? { code: '57014', message: 'timeout' } : null);
        expect(await approve(String(B.id))).toEqual({ applied: true });
        expect(owedResolves()).toEqual([]);
        expect(h.db.ledger().find((r) => r.id === B.id)?.status).toBe('confirmed');
    });

    it('a verdict the ledger refused (already decided) does nothing', async () => {
        await approve(String(A.id));
        h.resolves = [];
        h.notices = [];
        expect(await approve(String(A.id))).toEqual({ applied: false });
        expect(h.resolves).toEqual([]);
        expect(h.notices).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
describe("the op screen is told when an operation's payout is decided", () => {
    const reverse = (entryId: string) => act('finance:reverse_entry')({ organizationId: ORG, userId: APPROVER, entryId, reason: 'paid twice' });

    it.each([
        ['paid', () => approve(String(A.id))],
        ['declined', () => reject(String(A.id))],
    ])('%s: one operation_update for the op, from this org', async (_l, verdict) => {
        await verdict();
        expect(h.opSignals).toEqual([[OP, ORG]]);
    });

    it('reversed (the paid mark clears): the op is told too', async () => {
        await approve(String(A.id));
        h.opSignals = [];
        await reverse(String(A.id));
        expect(h.opSignals).toEqual([[OP, ORG]]);
    });

    it('a verdict the ledger refused (already decided) tells nobody', async () => {
        await approve(String(A.id));
        h.opSignals = [];
        expect(await approve(String(A.id))).toEqual({ applied: false });
        expect(await reject(String(A.id))).toEqual({ applied: false });
        expect(h.opSignals).toEqual([]);
    });

    it.each([
        ["a module's payout", { source: 'fleet', source_id: 'repair:1', operation_uuid: null, transfer_group_id: null }],
        ['a purged operation’s payout (its link was cleared)', { operation_uuid: null }],
        ["an operation's cost line", { entry_type: 'withdrawal', category: 'repairs', counterparty_user_id: null, transfer_group_id: null }],
    ])('%s: no op signal', async (_l, over) => {
        const row = payout(PILOT_A, 9, over as Row);
        h.db.tables.treasury_ledger_entries.push(row);
        await approve(String(row.id));
        expect(h.opSignals).toEqual([]);
    });

    it('a failed signal never fails the verdict', async () => {
        h.opSignalFails = true;
        expect(await approve(String(A.id))).toEqual({ applied: true });
        expect(await reject(String(B.id))).toEqual({ applied: true });
    });
});

// ---------------------------------------------------------------------------
describe('what a submitter is told', () => {
    const put = (r: Row) => { const row = ledgerRow({ organization_id: ORG, account_id: 1, status: 'pending', ...r }); h.db.tables.treasury_ledger_entries.push(row); return String(row.id); };

    it.each([
        ['deposit', 5000, 'Deposit of 5,000 aUEC confirmed.'],
        ['withdrawal', -900, 'Withdrawal of 900 aUEC confirmed.'],
    ])('a hand-written %s is confirmed in its own word', async (entryType, amount, body) => {
        const id = put({ entry_type: entryType, amount, created_by_user_id: PILOT_A, counterparty_user_id: PILOT_A });
        await approve(id);
        expect(h.notices).toEqual([expect.objectContaining({ userId: PILOT_A, input: expect.objectContaining({ type: 'finance_confirmed', body }) })]);
    });

    it('a payout written by hand (no source) reads as a Payout, never a Withdrawal', async () => {
        const id = put({ entry_type: 'payout', amount: -40, created_by_user_id: PILOT_B, counterparty_user_id: PILOT_A });
        await approve(id);
        const own = h.notices.find((n) => n.userId === PILOT_B);
        expect(own?.input.body).toBe('Payout of 40 aUEC confirmed.');
        expect(h.notices.find((n) => n.userId === PILOT_A)?.input.title).toBe("You've been paid");
    });

    it('a claim with a source (marked paid from a receivable) tells no creator on approve or reject', async () => {
        const r = put({ entry_type: 'deposit', amount: 800, status: 'receivable', source: 'marketplace', source_id: 'c:1', created_by_user_id: SETTLER });
        const c1 = put({ entry_type: 'deposit', amount: 800, source: 'marketplace', source_id: 'c:1', related_entry_id: r, created_by_user_id: PILOT_B });
        await reject(c1);
        const c2 = put({ entry_type: 'deposit', amount: 800, source: 'marketplace', source_id: 'c:1', related_entry_id: r, created_by_user_id: PILOT_B });
        await approve(c2);
        expect(h.notices.filter((n) => n.userId === PILOT_B)).toEqual([]);
        expect(h.db.ledger().find((x) => x.id === r)?.status).toBe('collected');
    });

    it('a hand-written rejection still tells its submitter', async () => {
        const id = put({ entry_type: 'withdrawal', amount: -900, created_by_user_id: PILOT_A });
        await reject(id);
        expect(h.notices).toEqual([expect.objectContaining({ userId: PILOT_A, input: expect.objectContaining({ type: 'finance_rejected' }) })]);
    });
});

// ---------------------------------------------------------------------------
describe('who is told of a reversal', () => {
    const WHY = 'classified op, paid 900 twice to Vance';
    const reverse = (entryId: string, userId = APPROVER) => act('finance:reverse_entry')({ organizationId: ORG, userId, entryId, reason: WHY });
    const put = (r: Row) => { const row = ledgerRow({ organization_id: ORG, account_id: 1, status: 'confirmed', ...r }); h.db.tables.treasury_ledger_entries.push(row); return String(row.id); };
    const NAMED = 'A treasury entry naming you was reversed. Open My money for details.';
    const FILED = 'A treasury entry you filed was reversed. Open My money for details.';
    const told = () => h.notified.map((n) => [n.to.users, n.body]);

    it("a settled operation's payout: the payee alone, bell only, with no amount, reason or name; never the settler", async () => {
        await approve(String(A.id));
        const res = await reverse(String(A.id)) as { reversalEntryId: string };
        expect(h.db.ledger().find((r) => r.id === res.reversalEntryId)?.status).toBe('confirmed');
        expect(h.notified).toEqual([{
            organizationId: ORG, to: { users: [PILOT_A] }, kind: 'fyi', category: 'about_me', source: 'finance', sourceId: A.id,
            type: 'finance_reversed', title: 'Treasury entry reversed', body: NAMED, link: '?view=finances&page=money',
            metadata: { entryId: A.id }, push: false,
        }]);
        // Without the entry's id: a random one can hold the digits of an amount.
        expect(JSON.stringify(h.notified).replaceAll(String(A.id), 'ID')).not.toMatch(/271|900|Vance|classified|U10/);
    });

    it('a hand-written entry: the named member and whoever filed it; one notice when they are the same person', async () => {
        await reverse(put({ entry_type: 'withdrawal', amount: -900, created_by_user_id: PILOT_B, counterparty_user_id: PILOT_A }));
        expect(told()).toEqual([[[PILOT_A], NAMED], [[PILOT_B], FILED]]);
        h.notified = [];
        await reverse(put({ entry_type: 'deposit', amount: 900, created_by_user_id: PILOT_A, counterparty_user_id: PILOT_A }));
        expect(told()).toEqual([[[PILOT_A], NAMED]]);
        h.notified = [];
        await reverse(put({ entry_type: 'deposit', amount: 900, created_by_user_id: PILOT_A, counterparty_user_id: null }));
        expect(told()).toEqual([[[PILOT_A], FILED]]);
    });

    it('the officer who pressed Reverse is told nothing, named or filer; a module entry has no filer to tell', async () => {
        await reverse(put({ entry_type: 'deposit', amount: 900, created_by_user_id: APPROVER, counterparty_user_id: APPROVER }));
        await reverse(put({ entry_type: 'deposit', amount: 900, created_by_user_id: PILOT_B, counterparty_user_id: APPROVER }), PILOT_B);
        expect(told()).toEqual([[[APPROVER], NAMED]]);
        h.notified = [];
        await reverse(put({ entry_type: 'withdrawal', amount: -900, source: 'fleet', source_id: 'repair:1', created_by_user_id: PILOT_B, counterparty_user_id: null }));
        expect(h.notified).toEqual([]);
    });

    it('a refused reversal tells nobody: a transfer leg, a waiting entry, one already reversed, another org’s', async () => {
        const once = put({ entry_type: 'deposit', amount: 900, created_by_user_id: PILOT_A, counterparty_user_id: PILOT_A });
        await reverse(once);
        h.notified = [];
        for (const id of [
            once,
            String(A.id),
            put({ entry_type: 'transfer', amount: -900, transfer_group_id: GROUP, created_by_user_id: PILOT_A }),
            put({ entry_type: 'deposit', amount: 900, organization_id: '00000000-0000-4000-8000-000000000002', created_by_user_id: PILOT_A, counterparty_user_id: PILOT_A }),
        ]) await expect(reverse(id)).rejects.toThrow();
        expect(h.notified).toEqual([]);
    });

    it('never a Client by role id: the client a reversed service fee names, nor a filer moved to the Client role since', async () => {
        await reverse(put({ entry_type: 'deposit', amount: 900, source: 'request', source_id: 'SR-1', created_by_user_id: SETTLER, counterparty_user_id: CLIENT }));
        expect(h.notified).toEqual([]);
        await reverse(put({ entry_type: 'deposit', amount: 900, created_by_user_id: CLIENT, counterparty_user_id: PILOT_A }));
        expect(told()).toEqual([[[PILOT_A], NAMED]]);
    });

    it('a Client role that cannot be placed, or a recipient that cannot be read: nobody is told, and the reversal stands', async () => {
        const entry = () => put({ entry_type: 'deposit', amount: 900, created_by_user_id: PILOT_B, counterparty_user_id: PILOT_A });
        const first = entry();
        h.db.fail = (c) => (c.table === 'users' && c.columns === 'id, role_id' ? { code: '57014', message: 'timeout' } : null);
        await expect(reverse(first)).resolves.toEqual({ reversalEntryId: expect.any(String) });
        h.db.fail = () => null;
        cache.clear();
        await expect(reverse(entry())).resolves.toEqual({ reversalEntryId: expect.any(String) });
        expect(h.notified).toEqual([]);
    });

    it('a failed notice never fails the reversal, and the op is still told', async () => {
        await approve(String(A.id));
        h.opSignals = [];
        h.notifyFails = true;
        await expect(reverse(String(A.id))).resolves.toEqual({ reversalEntryId: expect.any(String) });
        expect(h.opSignals).toEqual([[OP, ORG]]);
    });
});
