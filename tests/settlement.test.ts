import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeSettlementDb, type SettlementDb, type Row } from './fixtures/settlementDb';
import type { NotifyInput, ResolveInput } from '../lib/db/notifications';
import { SecurityDenial, RenderableDenial } from '../lib/errors';
import { BALANCE_CEILING_WORDS } from '../lib/db/finances';

// =============================================================================
// Settling an operation (lib/db/settlement.ts), on a fake that mirrors the SQL
// =============================================================================
// The preview is computed from inputs read exactly and hashed into a planVersion; Settle recomputes
// it, refuses a changed plan, and hands the SAME plan to finance_settle_operation, which re-checks it
// under its locks and writes one batch or nothing.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/settlementDb').SettlementDb,
    notices: [] as Array<import('../lib/db/notifications').NotifyInput>,
    resolves: [] as Array<import('../lib/db/notifications').ResolveInput>,
    broadcasts: [] as Array<{ org: unknown; event: string; payload: Record<string, unknown> }>,
    notifyThrows: false,
    /** Runs while the owed-work row is being written (land the desk's approvals in that gap). */
    onAction: null as null | (() => void),
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => h.db.client.from(t),
            rpc: (fn: string, args: Record<string, unknown>) => h.db.client.rpc(fn, args),
        },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: vi.fn(async (org: unknown, event: string, payload: Record<string, unknown> = {}) => {
            h.broadcasts.push({ org, event, payload });
        }),
    };
});

vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: NotifyInput) => {
        if (h.notifyThrows) throw new Error('notify blew up');
        if (input.kind === 'action' && h.onAction) h.onAction();
        h.notices.push(input);
        return { recipientIds: [], notificationIds: [] };
    }),
    resolveNotifications: vi.fn(async (input: ResolveInput) => { h.resolves.push(input); return 1; }),
}));

const { getSettlementPreview, settleOperation, resolvePayoutsOwedIfDone, readSettlementInputs, PAYOUTS_OWED_TYPE, HAND_MARKS_CLEARED_WORDS } = await import('../lib/db/settlement');
const { guestKeyOf } = await import('../lib/db/opGuests');

const ORG = 'org-1';
const ALLY = 'org-2';
const OP = '0f3a2c1b-7e44-4d1a-9b2e-5c6d7e8f9a01';
const OTHER_OP = '9c1d2e3f-0a1b-4c2d-8e3f-4a5b6c7d8e9f';
const START = '2026-09-20T19:00:00.000000+00:00';
const END = '2026-09-20T22:00:00.000000+00:00';
const READY = '2026-09-20T22:00:05.123456+00:00';
const ACCOUNT = 5;
const SETTLER = 7;
const MEMBERS = [101, 102, 103, 104, 105, 106, 107, 108, 109, 110];
const GUEST = 201;

const treasurer = (over: Record<string, unknown> = {}) => ({
    id: SETTLER, permissions: ['finance:manage', 'finance:approve', 'operations:view'],
    clearanceLevel: { level: 2 }, limitingMarkers: [{ id: 30 }], ...over,
});

const opRow = (over: Row = {}): Row => ({
    id: OP, organization_id: ORG, status: 'Concluded', tracks_uec: true, total_uec: 3_420_000, total_costs: 430_000,
    payout_mode: 'equal', active_start_time: START, active_end_time: END, settle_ready_at: READY, settled_at: null,
    settled_by: null, owner_id: 50, clearance_level: 1, is_joint: false, name: 'Op Ironclad', ...over,
});
const crewRow = (userId: number, over: Row = {}): Row => ({
    operation_id: OP, user_id: userId, joined_at: START, payout_share_percent: null, rsvp_status: 'Going',
    payout_paid_at: null, payout_paid_by: null, ...over,
});
const userRow = (id: number, over: Row = {}): Row => ({ id, organization_id: ORG, name: `Pilot ${id}`, deleted_at: null, ...over });
const ledgerRow = (over: Row): Row => ({
    id: `e-${Math.random()}`, organization_id: ORG, account_id: ACCOUNT, entry_type: 'payout', amount: -100, status: 'pending',
    source: 'operation', source_id: OP, operation_uuid: OP, category: 'payout', ...over,
});

function seed(over: { op?: Row; crew?: Row[]; users?: Row[]; features?: Record<string, unknown>; account?: Row; extraOps?: Row[]; markers?: Row[]; ledger?: Row[]; allies?: Row[] } = {}): SettlementDb {
    return makeSettlementDb({
        organizations: [{ id: ORG, name: 'Home', slug: 'home', features: over.features ?? { finances: { enabled: true } } }],
        operations: [opRow(over.op), ...(over.extraOps ?? [])],
        operation_limiting_markers: over.markers ?? [{ operation_id: OP, marker_id: 30 }],
        operation_participants: over.crew ?? [...MEMBERS.map((id) => crewRow(id)), crewRow(GUEST)],
        operation_log_entries: [
            { id: 1, operation_id: OP, entry_type: 'UEC_DEPOSIT', log_entry: 'x', author_id: 50, uec_amount: 3_420_000, created_at: START, cost_category: null, cost_description: null },
            { id: 2, operation_id: OP, entry_type: 'UEC_COST', log_entry: 'x', author_id: 50, uec_amount: 180_000, created_at: START, cost_category: 'fuel', cost_description: 'secret' },
            { id: 3, operation_id: OP, entry_type: 'UEC_COST', log_entry: 'x', author_id: 50, uec_amount: 250_000, created_at: START, cost_category: 'repairs', cost_description: null },
        ],
        users: over.users ?? [
            userRow(SETTLER), userRow(50),
            ...MEMBERS.map((id) => userRow(id)),
            userRow(GUEST, { organization_id: ALLY, name: 'Vex Talon' }),
        ],
        treasury_accounts: [
            { id: ACCOUNT, organization_id: ORG, name: 'Main', balance_cached: 1_020_000, is_active: true, type: 'general' },
            { id: 6, organization_id: ORG, name: 'Old', balance_cached: 0, is_active: false, type: 'general' },
            { id: 9, organization_id: ALLY, name: 'Theirs', balance_cached: 5, is_active: true, type: 'general' },
            ...(over.account ? [over.account] : []),
        ],
        treasury_ledger_entries: over.ledger ?? [],
        operation_allied_orgs: over.allies ?? [],
    });
}

const ledger = () => h.db.tables.treasury_ledger_entries ?? [];
const account = (id = ACCOUNT) => (h.db.tables.treasury_accounts ?? []).find((a) => a.id === id);
const snapshot = () => JSON.stringify(h.db.tables);

async function refusal(p: Promise<unknown>): Promise<RenderableDenial | SecurityDenial | Error> {
    try { await p; } catch (e) { return e as Error; }
    throw new Error('expected a refusal');
}

beforeEach(() => {
    h.db = seed();
    h.notices = [];
    h.resolves = [];
    h.broadcasts = [];
    h.notifyThrows = false;
    h.onAction = null;
});

describe('the preview', () => {
    it('shows what the batch writes and what it leaves in the account', async () => {
        const p = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        expect(p).toMatchObject({ earned: 3_420_000, costTotal: 430_000, pool: 2_990_000, payoutTotal: 2_989_998, orgKeeps: 2, entryCount: 14, blockers: [] });
        expect(p.account).toEqual({ id: ACCOUNT, name: 'Main', heldBefore: 1_020_000, heldAfter: 1_020_000 + 2_990_000 });
        // The guest's line is under their key on this operation, never their user id.
        expect(p.payouts.find((x) => x.userId === guestKeyOf(OP, GUEST))?.payee).toBe('guest');
        expect(p.planVersion).toMatch(/^s1\.[0-9a-f]{40}$/);
        expect(ledger()).toHaveLength(0);
    });

    it('writes nothing and says why a closed-before-v16 op cannot be settled', async () => {
        h.db = seed({ op: { settle_ready_at: null } });
        const p = await getSettlementPreview(ORG, OP, null, treasurer());
        expect(p.blockers).toEqual(['closed_before_v16']);
        expect(p.account).toBeNull();
    });

    it('never reads a cost description (only the amount and the word)', async () => {
        await getSettlementPreview(ORG, OP, null, treasurer());
        const logReads = h.db.calls.filter((c) => c.table === 'operation_log_entries' && c.verb === 'select' && !c.head);
        expect(logReads.length).toBeGreaterThan(0);
        for (const c of logReads) expect(c.columns).not.toMatch(/cost_description|log_entry/);
    });
});

describe('settle — the batch', () => {
    it('writes ONE batch: a confirmed deposit, confirmed costs, a pending payout per payee — and moves the balance by what it booked', async () => {
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        const { groupId } = await settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer());

        const rows = ledger();
        expect(rows).toHaveLength(14);
        expect(new Set(rows.map((r) => r.transfer_group_id))).toEqual(new Set([groupId]));
        expect(rows.every((r) => r.source === 'operation' && r.source_id === OP && r.operation_uuid === OP && r.created_by_user_id === SETTLER)).toBe(true);
        expect(rows.filter((r) => r.entry_type === 'deposit')).toEqual([expect.objectContaining({ amount: 3_420_000, status: 'confirmed', category: 'op_earnings', memo: null })]);
        expect(rows.filter((r) => r.entry_type === 'withdrawal').map((r) => [r.category, r.amount, r.status]))
            .toEqual([['kit_supply', -180_000, 'confirmed'], ['repairs', -250_000, 'confirmed']]);
        const payouts = rows.filter((r) => r.entry_type === 'payout');
        expect(payouts).toHaveLength(11);
        expect(payouts.every((r) => r.status === 'pending' && r.amount === -271_818 && r.memo === null)).toBe(true);
        // The org ids here are no uuids, so the guest's org reads as unread: their label, never their name (tests/settlementGuestLabel.test.ts).
        expect(payouts.find((r) => r.counterparty_user_id === null)?.counterparty_text).toBe('Allied guest');
        expect(rows.some((r) => r.entry_type === 'deposit' && r.amount === 2)).toBe(false);   // no org-cut row

        expect(account()?.balance_cached).toBe(1_020_000 + 2_990_000);
        expect(h.db.bookedSum(ACCOUNT)).toBe(2_990_000);
        expect(h.db.tables.operations.find((o) => o.id === OP)).toMatchObject({ settled_by: SETTLER });
    });

    it("063's ceiling: a batch that would take the account past the largest balance it can hold is said in words, nothing written", async () => {
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        h.db.fail = (c) => (c.table === 'finance_settle_operation' ? { code: '23514', message: 'new row for relation "treasury_accounts" violates check constraint "treasury_accounts_balance_safe"' } : null);
        const e = await settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer()).then(() => null, (err: unknown) => err);
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ message: BALANCE_CEILING_WORDS, httpStatus: 409 });
        expect(ledger()).toHaveLength(0);
        expect(account()?.balance_cached).toBe(1_020_000);
        expect(h.notices).toEqual([]);
    });

    it('tells the desk once (an action to finance:approve, generic) and each live member payee their own figure', async () => {
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        await settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer());

        const actions = h.notices.filter((n) => n.kind === 'action');
        expect(actions).toHaveLength(1);
        expect(actions[0]).toMatchObject({ to: { permission: 'finance:approve' }, category: 'work', source: 'operation', sourceId: OP, type: PAYOUTS_OWED_TYPE });
        expect(actions[0].excludeUserIds).toBeUndefined();   // the settler may be one who marks them paid
        expect(`${actions[0].title} ${actions[0].body}`).not.toMatch(/\d|Ironclad/);

        const fyis = h.notices.filter((n) => n.kind === 'fyi');
        expect(fyis).toHaveLength(1);
        expect(fyis[0]).toMatchObject({ category: 'about_me', source: 'operation', sourceId: OP, type: 'finance_settled', to: { users: MEMBERS } });
        const mine = fyis[0].perRecipient?.({ userId: 103, timezone: null, dateFormat: null });
        expect(mine?.body).toBe('Your share: 271,818 aUEC (9.09%).');
        expect(fyis[0].title).not.toMatch(/Ironclad/);
        expect(h.resolves).toEqual([]);   // eleven payouts still pending: owed
    });

    it('payouts the desk cleared before the owed row existed still resolve it (never a badge owed for ever)', async () => {
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        h.onAction = () => { for (const r of ledger()) if (r.entry_type === 'payout') r.status = 'confirmed'; };
        await settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer());
        expect(h.resolves).toEqual([{ organizationId: ORG, source: 'operation', sourceId: OP, resolvedBy: { by: 'system', reason: 'completed' }, scope: 'group', types: [PAYOUTS_OWED_TYPE] }]);
    });

    it('a departed member is still paid but not told; an allied guest is not told', async () => {
        h.db = seed({ users: [userRow(SETTLER), userRow(50), ...MEMBERS.map((id) => userRow(id, id === 104 ? { deleted_at: '2026-09-22T00:00:00+00:00', name: 'Deleted User' } : {})), userRow(GUEST, { organization_id: ALLY })] });
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        await settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer());
        expect(ledger().find((r) => r.entry_type === 'payout' && r.counterparty_user_id === 104)).toBeTruthy();
        const fyi = h.notices.find((n) => n.kind === 'fyi');
        expect(fyi?.to).toEqual({ users: MEMBERS.filter((id) => id !== 104) });
    });

    it('emits id-only signals: one ledger update for the batch, the account, the op', async () => {
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        const { groupId } = await settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer());
        expect(h.broadcasts).toEqual([
            { org: ORG, event: 'finances:ledger_update', payload: { groupId } },
            { org: ORG, event: 'finances:account_update', payload: { accountId: ACCOUNT } },
            { org: ORG, event: 'operation_update', payload: { operationId: OP } },
        ]);
    });

    it('a joint op tells its allied orgs the op changed (id only)', async () => {
        h.db = seed({ op: { is_joint: true }, allies: [{ id: 1, operation_id: OP, organization_id: ALLY, accepted: true, accepted_at: START, invited_at: START }] });
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        await settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer());
        expect(h.broadcasts.filter((b) => b.event === 'operation_update').map((b) => b.org)).toEqual([ORG, ALLY]);
    });

    it('a loss records its costs and owes nobody: no payouts, so no owed-work row that nothing could resolve', async () => {
        h.db = seed({ op: { total_uec: 100_000 } });
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        await settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer());
        expect(ledger().filter((r) => r.entry_type === 'payout')).toHaveLength(0);
        expect(account()?.balance_cached).toBe(1_020_000 + 100_000 - 430_000);
        expect(h.notices).toEqual([]);
    });

    it('a pool too small to give anyone a whole aUEC settles: the take and the spent costs are booked, nobody is owed', async () => {
        h.db = seed({ op: { total_uec: 430_005 } });
        const preview = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        expect(preview).toMatchObject({ pool: 5, payouts: [], blockers: [], orgKeeps: 5, entryCount: 3 });
        await settleOperation(ORG, OP, ACCOUNT, preview.planVersion, treasurer());
        expect(ledger().map((r) => r.entry_type).sort()).toEqual(['deposit', 'withdrawal', 'withdrawal']);
        expect(account()?.balance_cached).toBe(1_020_000 + 5);
        expect(h.notices).toEqual([]);
    });

    it('nobody left on the roster: the take settles to the org', async () => {
        h.db = seed({ crew: [] });
        const preview = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        expect(preview).toMatchObject({ payouts: [], blockers: [], orgKeeps: 2_990_000 });
        await settleOperation(ORG, OP, ACCOUNT, preview.planVersion, treasurer());
        expect(ledger().filter((r) => r.entry_type === 'payout')).toEqual([]);
        expect(account()?.balance_cached).toBe(1_020_000 + 2_990_000);
        expect(h.notices).toEqual([]);
    });

    it('a notice that fails never undoes the money', async () => {
        h.notifyThrows = true;
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        const { groupId } = await settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer());
        expect(groupId).toMatch(/^[0-9a-f-]{36}$/);
        expect(ledger()).toHaveLength(14);
    });

    it('passes the database the timestamps it returned, to the microsecond (never through Date)', async () => {
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        await settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer());
        const call = h.db.rpcCalls('finance_settle_operation')[0];
        expect((call.args?.p_expect as Row).ready_at).toBe(READY);
        expect(ledger()).toHaveLength(14);
    });

    it('reads a crew larger than PostgREST\'s max-rows whole (1,200 payees)', async () => {
        const many = Array.from({ length: 1200 }, (_, i) => 1000 + i);
        h.db = seed({ crew: many.map((id) => crewRow(id)), users: [userRow(SETTLER), userRow(50), ...many.map((id) => userRow(id))] });
        const { planVersion, payouts } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        expect(payouts).toHaveLength(1200);
        await settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer());
        expect(ledger().filter((r) => r.entry_type === 'payout')).toHaveLength(1200);
    });
});

describe('settle — the hand marks', () => {
    const HAND = '2026-09-21T10:00:00.000+00:00';
    const crew = () => h.db.tables.operation_participants;
    const handMarked = () => [...MEMBERS.map((id) => crewRow(id, id === 101 || id === 102 ? { payout_paid_at: HAND, payout_paid_by: 50 } : {})), crewRow(GUEST)];

    it('a settlement takes the time of every paid mark set by hand and keeps who set it; the log keeps their count; the batch is written once', async () => {
        h.db = seed({ crew: handMarked() });
        const { planVersion, payouts } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        expect(payouts.filter((p) => p.tickedBefore).map((p) => p.userId)).toEqual([101, 102]);
        await settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer());
        expect(crew().filter((c) => c.payout_paid_at !== null)).toEqual([]);
        // The desk and the debrief read "paid by hand before settling" off who set it (no time: never Paid).
        expect(crew().filter((c) => c.payout_paid_by !== null).map((c) => [c.user_id, c.payout_paid_by])).toEqual([[101, 50], [102, 50]]);
        expect(ledger()).toHaveLength(14);
        expect(ledger().filter((r) => r.entry_type === 'payout').every((r) => r.status === 'pending')).toBe(true);
        expect(h.db.tables.operation_log_entries.filter((l) => l.log_entry === HAND_MARKS_CLEARED_WORDS(2))).toEqual([
            expect.objectContaining({ operation_id: OP, entry_type: 'SETTLEMENT', author_id: SETTLER }),
        ]);
    });

    it("a stamp that moved after the settlement read it is kept (the desk's mirror is never cleared)", async () => {
        h.db = seed({ crew: handMarked() });
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        const MIRROR = '2026-09-22T08:00:00.000+00:00';
        h.db.beforeRpc = () => { Object.assign(crew().find((c) => c.user_id === 101) as Row, { payout_paid_at: MIRROR, payout_paid_by: SETTLER }); };
        await settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer());
        expect(crew().find((c) => c.user_id === 101)).toMatchObject({ payout_paid_at: MIRROR, payout_paid_by: SETTLER });
        expect(crew().find((c) => c.user_id === 102)).toMatchObject({ payout_paid_at: null, payout_paid_by: 50 });
        expect(h.db.tables.operation_log_entries.some((l) => l.log_entry === HAND_MARKS_CLEARED_WORDS(1))).toBe(true);
    });

    it("nothing marked by hand: no line is added beside the settlement's own", async () => {
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        await settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer());
        expect(h.db.tables.operation_log_entries.filter((l) => l.entry_type === 'SETTLEMENT').map((l) => l.log_entry)).toEqual(['Settled to the treasury']);
    });

    it('a refused settlement keeps every hand mark', async () => {
        h.db = seed({ crew: handMarked() });
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        h.db.fail = (c) => (c.table === 'finance_settle_operation' ? { code: '23514', message: 'new row for relation "treasury_accounts" violates check constraint "treasury_accounts_balance_safe"' } : null);
        await settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer()).catch(() => null);
        expect(crew().filter((c) => c.payout_paid_at === HAND).map((c) => c.user_id)).toEqual([101, 102]);
    });
});

describe('settle — refusals write nothing', () => {
    it('a crew over the read cap refuses rather than settle part of it', async () => {
        const many = Array.from({ length: 2001 }, (_, i) => 1000 + i);
        h.db = seed({ crew: many.map((id) => crewRow(id)), users: [userRow(SETTLER), userRow(50), ...many.map((id) => userRow(id))] });
        const e = await refusal(getSettlementPreview(ORG, OP, ACCOUNT, treasurer()));
        expect(e.message).toBe("the operation's crew: 2001 rows, more than the 2000 this read allows");
        expect(h.db.rpcCalls()).toHaveLength(0);
    });

    it('STALE_PREVIEW when the numbers moved after the preview', async () => {
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        h.db.tables.operation_participants[0].payout_share_percent = 40;
        const before = snapshot();
        const e = await refusal(settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer()));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'STALE_PREVIEW', httpStatus: 409, message: 'The numbers changed since you opened this. Review them again.' });
        expect(snapshot()).toBe(before);
        expect(h.db.rpcCalls()).toHaveLength(0);
        expect(h.notices).toEqual([]);
    });

    it('a second settle writes nothing and notifies nobody (ALREADY_SETTLED)', async () => {
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        await settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer());
        const before = snapshot();
        const told = h.notices.length;
        const e = await refusal(settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer()));
        expect(e).toMatchObject({ clientCode: 'ALREADY_SETTLED', httpStatus: 409, message: 'This operation is already settled.' });
        expect(snapshot()).toBe(before);
        expect(h.notices).toHaveLength(told);
    });

    it('two settles racing: one batch, one refusal, one set of notices', async () => {
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        const results = await Promise.allSettled([
            settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer()),
            settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer()),
        ]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
        expect(lost.reason).toMatchObject({ clientCode: 'ALREADY_SETTLED' });
        expect(ledger()).toHaveLength(14);
        expect(h.notices.filter((n) => n.kind === 'action')).toHaveLength(1);
    });

    it('a share change that lands between the read and the database is refused by the database and worded as stale', async () => {
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        h.db.beforeRpc = () => { h.db.tables.operation_participants[2].payout_share_percent = 55; };
        const e = await refusal(settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer()));
        expect(e).toMatchObject({ clientCode: 'STALE_PREVIEW' });
        expect(ledger()).toHaveLength(0);
        expect(account()?.balance_cached).toBe(1_020_000);
        expect(h.notices).toEqual([]);
    });

    it('a member who joins between the read and the database is refused the same way', async () => {
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        h.db.beforeRpc = () => { h.db.tables.operation_participants.push(crewRow(111)); h.db.tables.users.push(userRow(111)); };
        const e = await refusal(settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer()));
        expect(e).toMatchObject({ clientCode: 'STALE_PREVIEW' });
        expect(ledger()).toHaveLength(0);
    });

    it('a NULL from the database with nothing to name is refused in words, never taken as success', async () => {
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        h.db.beforeRpc = () => { h.db.tables.users = h.db.tables.users.filter((u) => u.id !== SETTLER); };   // the SQL's actor check fails
        const e = await refusal(settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer()));
        expect(e).toMatchObject({ clientCode: 'SETTLE_REFUSED', message: "The settlement couldn't be written. Nothing was recorded." });
        expect(ledger()).toHaveLength(0);
        expect(h.notices).toEqual([]);
        expect(h.broadcasts).toEqual([]);
    });

    it('a blocked op never reaches the database', async () => {
        h.db = seed({ op: { status: 'Active', settle_ready_at: null } });
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        const e = await refusal(settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer()));
        expect(e).toMatchObject({ clientCode: 'SETTLE_BLOCKED', httpStatus: 409, message: "This operation isn't closed yet." });
        expect((e as RenderableDenial).clientData).toEqual({ blockers: ['not_concluded'] });
        expect(h.db.rpcCalls()).toHaveLength(0);
    });

    it('an archived account is refused before the database', async () => {
        const { planVersion } = await getSettlementPreview(ORG, OP, null, treasurer());
        const e = await refusal(settleOperation(ORG, OP, 6, planVersion, treasurer()));
        expect(e).toMatchObject({ clientCode: 'ACCOUNT_INACTIVE', message: 'That account is archived. Choose an active account.' });
        expect(h.db.rpcCalls()).toHaveLength(0);
    });

    it("another org's account is a cross-org denial", async () => {
        const { planVersion } = await getSettlementPreview(ORG, OP, null, treasurer());
        const e = await refusal(settleOperation(ORG, OP, 9, planVersion, treasurer()));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        expect(ledger()).toHaveLength(0);
    });
});

describe('who and what may be settled', () => {
    it("another org's op is not found (host-only; an ally never settles it)", async () => {
        h.db = seed({ extraOps: [opRow({ id: OTHER_OP, organization_id: ALLY })] });
        const e = await refusal(getSettlementPreview(ORG, OTHER_OP, null, treasurer()));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ message: 'Operation not found.', auditEvent: 'authz.cross_org.denied' });
    });

    it('a malformed op id is refused before any read', async () => {
        const e = await refusal(getSettlementPreview(ORG, 'not-a-uuid', null, treasurer()));
        expect(e).toMatchObject({ message: 'Operation not found.' });
        expect(h.db.calls).toHaveLength(0);
    });

    it('treasury authority is required (finance:manage), whatever else is held', async () => {
        const e = await refusal(settleOperation(ORG, OP, ACCOUNT, 'x', treasurer({ permissions: ['finance:approve', 'operations:manage'] })));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.permission_denied' });
        expect(h.db.calls).toHaveLength(0);
    });

    it('a treasurer who cannot see the op (clearance) cannot preview or settle it', async () => {
        const e = await refusal(getSettlementPreview(ORG, OP, null, treasurer({ clearanceLevel: { level: 0 } })));
        expect(e).toMatchObject({ message: 'Operation not found.', auditEvent: 'authz.clearance.denied' });
    });

    it('a treasurer missing one of the op\'s markers cannot see it', async () => {
        const e = await refusal(getSettlementPreview(ORG, OP, null, treasurer({ limitingMarkers: [] })));
        expect(e).toMatchObject({ auditEvent: 'authz.clearance.denied' });
    });

    it('a treasurer with no operations permission cannot see it', async () => {
        const e = await refusal(getSettlementPreview(ORG, OP, null, treasurer({ permissions: ['finance:manage'] })));
        expect(e).toMatchObject({ auditEvent: 'authz.clearance.denied' });
    });

    it('a marker list over the cap is incomplete, and an incomplete list fails closed', async () => {
        h.db = seed({ markers: Array.from({ length: 201 }, (_, i) => ({ operation_id: OP, marker_id: 1000 + i })) });
        const viewer = treasurer({ limitingMarkers: Array.from({ length: 201 }, (_, i) => ({ id: 1000 + i })) });
        const e = await refusal(getSettlementPreview(ORG, OP, null, viewer));
        expect(e).toMatchObject({ auditEvent: 'authz.clearance.denied' });
    });

    it('Finances switched off is refused, read fresh (not from the dispatcher\'s memo)', async () => {
        h.db = seed({ features: { finances: { enabled: false } } });
        const e = await refusal(getSettlementPreview(ORG, OP, null, treasurer()));
        expect(e.message).toBe('Finances is not enabled for this organization.');
    });

    it('Operations switched off is refused', async () => {
        h.db = seed({ features: { finances: { enabled: true }, operations: { enabled: false } } });
        const e = await refusal(getSettlementPreview(ORG, OP, null, treasurer()));
        expect(e.message).toBe('Operations is not enabled for this organization.');
    });

    it('an unreadable module switch throws rather than reading as on', async () => {
        h.db.fail = (c) => (c.table === 'organizations' ? { code: '57014', message: 'timeout' } : null);
        await expect(getSettlementPreview(ORG, OP, null, treasurer())).rejects.toThrow();
    });

    it('every org-scoped entry point refuses a missing org', async () => {
        await expect(readSettlementInputs(undefined as unknown as string, OP, treasurer())).rejects.toThrow(/organizationId is required/);
        await expect(getSettlementPreview(undefined as unknown as string, OP, null, treasurer())).rejects.toThrow(/organizationId is required/);
        await expect(settleOperation(undefined as unknown as string, OP, ACCOUNT, 'x', treasurer())).rejects.toThrow(/organizationId is required/);
        await expect(resolvePayoutsOwedIfDone(undefined as unknown as string, OP, { by: 'user', userId: 1 })).rejects.toThrow(/organizationId is required/);
        expect(h.db.calls).toHaveLength(0);
    });
});

describe('the owed-work pair: resolvePayoutsOwedIfDone', () => {
    const who = { by: 'user' as const, userId: SETTLER };

    it('resolves at an exact zero — and not while one payout is still pending', async () => {
        h.db = seed({ ledger: [ledgerRow({ status: 'confirmed' }), ledgerRow({ status: 'pending' })] });
        await resolvePayoutsOwedIfDone(ORG, OP, who);
        expect(h.resolves).toEqual([]);

        h.db.tables.treasury_ledger_entries[1].status = 'rejected';
        await resolvePayoutsOwedIfDone(ORG, OP, who);
        expect(h.resolves).toEqual([{ organizationId: ORG, source: 'operation', sourceId: OP, resolvedBy: who, scope: 'group', types: [PAYOUTS_OWED_TYPE] }]);
    });

    it("counts only this op's pending payouts in this org (not deposits, other ops or other orgs)", async () => {
        h.db = seed({ ledger: [
            ledgerRow({ status: 'confirmed' }),
            ledgerRow({ entry_type: 'deposit', amount: 5, status: 'pending', category: 'op_earnings' }),
            ledgerRow({ source_id: OTHER_OP, operation_uuid: OTHER_OP }),
            ledgerRow({ organization_id: ALLY }),
            ledgerRow({ source: null, source_id: null, operation_uuid: null }),
        ] });
        await resolvePayoutsOwedIfDone(ORG, OP, who);
        expect(h.resolves).toHaveLength(1);
    });

    it('still resolves after the op is purged: the count keys on the source id, which survives', async () => {
        h.db = seed({ ledger: [ledgerRow({ status: 'pending', operation_uuid: null })] });
        h.db.tables.operations = [];
        await resolvePayoutsOwedIfDone(ORG, OP, who);
        expect(h.resolves).toEqual([]);
        h.db.tables.treasury_ledger_entries[0].status = 'confirmed';
        await resolvePayoutsOwedIfDone(ORG, OP, who);
        expect(h.resolves).toHaveLength(1);
    });

    it('is exact past max-rows (a head count, never a trimmed list)', async () => {
        h.db = seed({ ledger: Array.from({ length: 1500 }, (_, i) => ledgerRow({ id: `c-${i}`, status: 'confirmed' })) });
        h.db.maxRows = 1000;
        await resolvePayoutsOwedIfDone(ORG, OP, who);
        expect(h.resolves).toHaveLength(1);
        const count = h.db.calls.find((c) => c.table === 'treasury_ledger_entries');
        expect(count?.head).toBe(true);
    });

    it('refuses a malformed op id rather than resolve a subject it cannot name', async () => {
        await expect(resolvePayoutsOwedIfDone(ORG, 'op id; drop', who)).rejects.toThrow();
        expect(h.resolves).toEqual([]);
    });

    it('end to end: settle, then the last payout to leave pending resolves it', async () => {
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        await settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer());
        const payouts = ledger().filter((r) => r.entry_type === 'payout');
        for (const [i, p] of payouts.entries()) {
            p.status = i % 2 === 0 ? 'confirmed' : 'rejected';
            await resolvePayoutsOwedIfDone(ORG, OP, who);
            expect(h.resolves).toHaveLength(i === payouts.length - 1 ? 1 : 0);
        }
    });
});

describe('the fake bites (so a green run above means something)', () => {
    it('refuses a column the table does not have, as PostgREST does', async () => {
        const res = await (h.db.client.from('operation_participants') as { select: (c: string) => PromiseLike<{ error: { code: string } | null }> })
            .select('user_id, time_left');
        expect(res.error?.code).toBe('42703');
    });

    it('cuts a read at max-rows below the limit asked for', async () => {
        h.db = seed({ crew: Array.from({ length: 1200 }, (_, i) => crewRow(1000 + i)) });
        const res = await (h.db.client.from('operation_participants') as { select: (c: string) => { limit: (n: number) => PromiseLike<{ data: unknown[] }> } })
            .select('user_id').limit(2000);
        expect(res.data).toHaveLength(1000);
    });

    it('refuses a settlement whose timestamps lost their microseconds, and takes the same call verbatim', async () => {
        const call = (readyAt: string) => h.db.client.rpc('finance_settle_operation', {
            p_org: ORG, p_operation: OP, p_actor: SETTLER, p_account: ACCOUNT,
            p_expect: { uec: 3_420_000, costs: 430_000, mode: 'equal', start: START, end: END, ready_at: readyAt, members: [...MEMBERS, GUEST].map((id) => ({ user_id: id, share: null, joined_at: START })) },
            p_costs: [{ category: 'kit_supply', amount: 180_000 }, { category: 'repairs', amount: 250_000 }],
            p_payouts: [],
        });
        expect((await call(new Date(READY).toISOString())).data).toBeNull();
        expect(ledger()).toHaveLength(0);
        expect((await call(READY)).data).toMatch(/^[0-9a-f-]{36}$/);
        expect(ledger()).toHaveLength(3);
    });

    it('binds arguments by name: an unknown argument is no such function', async () => {
        const res = await h.db.client.rpc('finance_settle_operation', { p_org: ORG, p_operation: OP, p_actor: SETTLER, p_account: ACCOUNT, p_expect: {}, p_costs: [], p_payouts: [], p_memo: 'x' });
        expect(res.error?.code).toBe('PGRST202');
    });
});

// The preview's display-only "No seat" is read from the seat log only where that log vouches for the seats (the
// debrief's rule).
describe('the preview\'s "No seat" (display only)', () => {
    const LOCK = '2026-10-04T22:00:00.000000+00:00';
    const claim = (id: number, userId: number, at = START, kind = 'claim'): Row =>
        ({ id, organization_id: ORG, operation_id: OP, slot_id: 1, user_id: userId, kind, actor_id: userId, created_at: at });
    const noSeat = (p: { payouts: Array<{ userId: number; noSeat?: boolean }> }) =>
        Object.fromEntries(p.payouts.map((x) => [x.userId, x.noSeat === true]));
    it('a log that vouches names the member who never sat, and only them', async () => {
        h.db = seed({ op: { debrief_locks_at: LOCK } });
        h.db.tables.operation_seat_events = MEMBERS.map((id, i) => claim(i + 1, id));
        h.db.tables.operation_slot_assignments = [];
        const p = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        expect(noSeat(p)[guestKeyOf(OP, GUEST)]).toBe(true);
        expect(MEMBERS.filter((id) => noSeat(p)[id])).toEqual([]);
    });
    it('an op closed (no stamped lock, no log) names nobody', async () => {
        h.db = seed();
        h.db.tables.operation_seat_events = [];
        h.db.tables.operation_slot_assignments = [];
        const p = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        expect(p.payouts.some((x) => x.noSeat === true)).toBe(false);
    });
    it('an op live across 015 (a release the log never saw claimed) names nobody', async () => {
        h.db = seed({ op: { debrief_locks_at: LOCK } });
        h.db.tables.operation_seat_events = [claim(1, 101), claim(2, 102, END, 'release')];
        h.db.tables.operation_slot_assignments = [];
        const p = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        expect(p.payouts.some((x) => x.noSeat === true)).toBe(false);
    });
});
