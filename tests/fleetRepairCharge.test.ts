// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';
import type { SpineInput } from './fixtures/fleetSpine';

// =============================================================================
// The charge and the repairs reads (fleet_repairs, fleet_hull)
// =============================================================================
// The REAL lib/db/fleetMoney.ts → the REAL lib/db/ledgerSpine.ts postLedgerEntry on the constraint-true fleet fake, with the
// treasury's two tables, 010's uq_treasury_ledger_posted_out (live lines only: pending and confirmed) and 025's archived
// account refusal written out as witnesses. Out means a PENDING withdrawal and the desk's owed row, never confirmed; one
// line a repair, whatever the desk did with it (the every-status read, since the spine's index sees only live lines); fleet
// staff alone name the account, asserted in this org and active where it is named and again at the close; Finances off posts
// nothing and leaves "Charge not sent"; the note carries the model, never the hull's name or owner.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    sent: [] as SpineInput[],
    pushes: [] as Array<{ permission: string; payload: Record<string, unknown>; organizationId: string }>,
    hangar: new Set<number>(),
    /** 053's index as the witness below writes it. */
    index053: true,
    /** A one-shot hook on every call, before the fake answers it (the race below lands its line there). */
    onCall: null as null | ((c: { table: string; verb: string }) => void),
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb, fakeUuid } = await import('./fixtures/fleetDb');
    const { loanFnsFor } = await import('./fixtures/fleetLoanFns');
    const live = (r: Row) => (r.entry_type === 'withdrawal' || r.entry_type === 'payout') && (r.status === 'pending' || r.status === 'confirmed')
        && r.source !== null && r.transfer_group_id === null;
    h.db = makeFleetDb({
        rpc: loanFnsFor(() => h.db),
        columns: {
            treasury_accounts: ['id', 'organization_id', 'name', 'is_active'],
            treasury_ledger_entries: ['id', 'organization_id', 'account_id', 'entry_type', 'amount', 'status', 'memo', 'counterparty_user_id', 'counterparty_text',
                'category', 'source', 'source_id', 'operation_uuid', 'related_inventory_id', 'related_entry_id', 'transfer_group_id', 'created_by_user_id',
                'approved_by_user_id', 'approved_at', 'notes', 'created_at', 'updated_at'],
            warehouse_requests: ['id', 'organization_id', 'status'],
        },
        rels: {
            'treasury_ledger_entries.users!treasury_ledger_entries_counterparty_user_id_fkey': 'counterparty_user_id',
            'treasury_ledger_entries.users!treasury_ledger_entries_created_by_user_id_fkey': 'created_by_user_id',
            'treasury_ledger_entries.users!treasury_ledger_entries_approved_by_user_id_fkey': 'approved_by_user_id',
        },
        newId: (table) => (table === 'treasury_ledger_entries' ? fakeUuid('1ed6') : undefined),
        intercept: (c) => { h.onCall?.(c); return null; },
        violation: (table, row, others) => {
            if (table !== 'treasury_ledger_entries') return null;
            // 025: the ledger's BEFORE INSERT refusal of a new entry on an archived account.
            const account = (h.db.tables.treasury_accounts ?? []).find((a) => a.id === row.account_id);
            if (account?.is_active === false && ['pending', 'receivable', 'confirmed'].includes(String(row.status))) {
                return { code: 'P0001', message: 'account_archived' };
            }
            // 010: uq_treasury_ledger_posted_out, the spine's own idempotency (live lines only).
            if (live(row) && others.some((o) => live(o) && o.organization_id === row.organization_id && o.source === row.source && o.source_id === row.source_id)) {
                return { code: '23505', message: 'duplicate key value violates unique constraint "uq_treasury_ledger_posted_out"' };
            }
            // 053: uq_treasury_ledger_fleet_repair_charge, ONE repairs line a repair in EVERY status (rejected and reversed too).
            if (h.index053 && row.source === 'fleet' && row.category === 'repairs'
                && others.some((o) => o.organization_id === row.organization_id && o.source === 'fleet' && o.category === 'repairs' && o.source_id === row.source_id)) {
                return { code: '23505', message: 'duplicate key value violates unique constraint "uq_treasury_ledger_fleet_repair_charge"' };
            }
            return null;
        },
    });
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/notifications.js', async () => (await import('./fixtures/fleetSpine')).spineOn(() => h.db, () => h.sent));
vi.mock('../lib/push.js', () => ({
    sendPushToPermission: async (permission: string, payload: Record<string, unknown>, organizationId: string) => { h.pushes.push({ permission, payload, organizationId }); },
    sendPushToUsers: async () => undefined,
}));
vi.mock('../lib/db/opPhase.js', () => ({ memberSeesOperation: async () => true }));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, userId: number, permission: string) => (permission === 'fleet:manage_own' || permission === 'fleet:view') && h.hangar.has(userId),
}));

const W = await import('./fixtures/fleetLoanWorld');
const { ORG, OTHER, M, HULL, A, HANGAR, OP, OP_SECRET, refusalOf, isoIn, DAY } = W;
const { cache } = await import('../lib/cache');
const repairs = await import('../lib/db/fleetRepairs');
const money = await import('../lib/db/fleetMoney');
const { readRepairs } = await import('../lib/db/fleetRepairReads');
const { readHullRecord } = await import('../lib/db/fleetReads');

const ACCOUNT = 801;
const ARCHIVED = 802;
const THEIRS = 803;
const SPARE = 804;
const COST = 240_000;
const NOT_FOUND_ACCOUNT = { kind: 'security', code: null, status: null, words: 'Treasury account does not belong to this organization.' };

const repairRow = (id: string) => (h.db.tables.fleet_repairs as Row[]).find((r) => r.id === id) as Row;
const ledger = () => (h.db.tables.treasury_ledger_entries ?? []) as Row[];
const finances = (on: boolean) => {
    for (const o of h.db.tables.organizations) o.features = on ? { finances: { enabled: true } } : {};
    cache.clear();
};
const deskTold = () => h.pushes.filter((p) => p.permission === 'finance:approve');

/** ALBATROSS (a Carrack, Mira's) in the owner's hands with a cost, the account named by fleet staff: its id and version. */
async function costed(cost: number | null = COST, accountId: number | null = ACCOUNT): Promise<{ repairId: string; version: number }> {
    const { repairId } = await repairs.raiseRepair({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, report: 'Quantum drive dead.' });
    await repairs.takeRepair({ organizationId: ORG, actor: A.owner, repairId });
    let { version } = await repairs.updateRepair({ organizationId: ORG, actor: A.owner, repairId, cost, expectedVersion: repairRow(repairId).version });
    if (accountId !== null) ({ version } = await money.setRepairAccount({ organizationId: ORG, actor: A.officer, repairId, accountId }));
    return { repairId, version };
}
const close = (repairId: string, actor = A.owner) =>
    money.closeRepairAndCharge({ organizationId: ORG, actor, repairId, expectedVersion: repairRow(repairId).version });
const send = (repairId: string, actor = A.officer) => money.sendRepairCharge({ organizationId: ORG, actor, repairId });

beforeEach(() => {
    W.seedLoanWorld(h.db);
    h.db.tables.treasury_accounts = [
        { id: ACCOUNT, organization_id: ORG, name: 'Hangar fund', is_active: true },
        { id: ARCHIVED, organization_id: ORG, name: 'Old fund', is_active: false },
        { id: THEIRS, organization_id: OTHER, name: 'Their fund', is_active: true },
        { id: SPARE, organization_id: ORG, name: 'Ammo fund', is_active: true },
    ];
    h.db.tables.treasury_ledger_entries = [];
    h.db.tables.warehouse_requests = [];
    h.sent = [];
    h.pushes = [];
    h.hangar = new Set(HANGAR);
    h.index053 = true;
    h.onCall = null;
    finances(true);
});

describe('the close proposes the charge: a pending withdrawal, once', () => {
    it('out means pending, never confirmed: one line on the pair, the desk told, charge_posted_at stamped', async () => {
        const { repairId } = await costed();
        const result = await close(repairId);
        expect(result.charge).toEqual({ state: 'waiting', reason: null });
        expect(result.repair.state).toBe('closed');
        expect(ledger()).toEqual([expect.objectContaining({
            organization_id: ORG, account_id: ACCOUNT, entry_type: 'withdrawal', status: 'pending', amount: -COST, category: 'repairs',
            source: 'fleet', source_id: `repair:${repairId}`, created_by_user_id: M.owner, approved_by_user_id: null, approved_at: null,
        })]);
        expect(deskTold()).toEqual([expect.objectContaining({ organizationId: ORG, payload: expect.objectContaining({ notice: expect.objectContaining({ kind: 'action', source: 'finance', sourceId: String(ledger()[0].id) }) }) })]);
        expect(repairRow(repairId).charge_posted_at).not.toBeNull();
    });

    it('the note carries the model, never the hull’s own name or its owner', async () => {
        const { repairId } = await costed();
        await close(repairId);
        expect(ledger()[0].notes).toBe('Repair · Carrack');
        expect(JSON.stringify(ledger())).not.toMatch(/ALBATROSS|Mira|Sovik|mira/);
    });

    it('a second close, or a send, posts nothing', async () => {
        const { repairId } = await costed();
        await close(repairId);
        expect(await refusalOf(close(repairId))).toMatchObject({ code: 'REPAIR_ENDED' });
        expect(await refusalOf(send(repairId))).toMatchObject({ code: 'CHARGE_SENT', words: 'This charge was already sent.' });
        expect(ledger()).toHaveLength(1);
        expect(deskTold()).toHaveLength(1);
    });

    it('two closes on one read, at once: the compare-and-set lets one land, one line posted', async () => {
        const { repairId, version } = await costed();
        const results = await Promise.allSettled([
            money.closeRepairAndCharge({ organizationId: ORG, actor: A.owner, repairId, expectedVersion: version }),
            money.closeRepairAndCharge({ organizationId: ORG, actor: A.officer, repairId, expectedVersion: version }),
        ]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(repairRow(repairId)).toMatchObject({ state: 'closed', version: version + 1 });
        expect(ledger()).toHaveLength(1);
        expect(deskTold()).toHaveLength(1);
    });

    it('a close and a withdraw on one read, at once: one lands; a withdrawn repair carries no charge', async () => {
        const { repairId, version } = await costed();
        const results = await Promise.allSettled([
            money.closeRepairAndCharge({ organizationId: ORG, actor: A.owner, repairId, expectedVersion: version }),
            repairs.withdrawRepair({ organizationId: ORG, actor: A.officer, repairId }),
        ]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        const { state } = repairRow(repairId);
        expect(['closed', 'withdrawn']).toContain(state);
        expect(ledger()).toHaveLength(state === 'closed' ? 1 : 0);
    });

    it('rejected by the desk, then send: refused, no second entry (stamped, or with the stamp lost: the every-status read)', async () => {
        const { repairId } = await costed();
        await close(repairId);
        ledger()[0].status = 'rejected';
        expect(await refusalOf(send(repairId))).toMatchObject({ code: 'CHARGE_SENT' });
        // The stamp lost after the post: the spine's own index sees only live lines, so only the every-status read holds it.
        repairRow(repairId).charge_posted_at = null;
        expect(await refusalOf(send(repairId))).toMatchObject({ code: 'CHARGE_SENT' });
        expect(ledger()).toHaveLength(1);
        expect(ledger()[0].status).toBe('rejected');
    });

    it.each([0, null])('a cost of %s: no charge at all', async (cost) => {
        const { repairId } = await costed(cost);
        expect((await close(repairId)).charge).toEqual({ state: null });
        expect(await refusalOf(send(repairId))).toMatchObject({ code: 'NO_CHARGE' });
        expect(ledger()).toEqual([]);
    });
});

describe('the account: fleet staff name it, in this org and active, here and at the close', () => {
    it('a closer without fleet:manage cannot name the account; fleet staff can', async () => {
        const { repairId } = await costed(COST, null);
        expect(await refusalOf(money.setRepairAccount({ organizationId: ORG, actor: A.owner, repairId, accountId: ACCOUNT })))
            .toEqual({ kind: 'security', code: null, status: null, words: 'Only fleet staff can name the account a repair is paid from.' });
        expect(repairRow(repairId).account_id).toBeNull();
        await money.setRepairAccount({ organizationId: ORG, actor: A.officer, repairId, accountId: ACCOUNT });
        expect(repairRow(repairId).account_id).toBe(ACCOUNT);
    });

    it('another org’s account (or a malformed id) is a SecurityDenial, nothing stored', async () => {
        const { repairId } = await costed(COST, null);
        for (const accountId of [THEIRS, '801 OR 1=1', 999]) {
            expect(await refusalOf(money.setRepairAccount({ organizationId: ORG, actor: A.officer, repairId, accountId }))).toEqual(NOT_FOUND_ACCOUNT);
        }
        expect(repairRow(repairId).account_id).toBeNull();
    });

    it('an archived account is refused in words, nothing stored', async () => {
        const { repairId } = await costed(COST, null);
        expect(await refusalOf(money.setRepairAccount({ organizationId: ORG, actor: A.officer, repairId, accountId: ARCHIVED })))
            .toMatchObject({ code: 'ACCOUNT_ARCHIVED', status: 409, words: 'That account is archived. Name another one.' });
        expect(repairRow(repairId).account_id).toBeNull();
    });

    it('archived (or another org’s) by the close: the close is refused, the repair still in hand, nothing posted', async () => {
        const { repairId } = await costed();
        (h.db.tables.treasury_accounts as Row[]).find((a) => a.id === ACCOUNT)!.is_active = false;
        // The owner closing cannot name another account: they are told who can; fleet staff are told to name one.
        expect(await refusalOf(close(repairId))).toMatchObject({ code: 'ACCOUNT_ARCHIVED', status: 409, words: 'That account is archived. Fleet staff can name another one.' });
        expect(await refusalOf(close(repairId, A.officer))).toMatchObject({ code: 'ACCOUNT_ARCHIVED', status: 409, words: 'That account is archived. Name another one.' });
        repairRow(repairId).account_id = THEIRS;
        expect(await refusalOf(close(repairId))).toEqual(NOT_FOUND_ACCOUNT);
        expect(repairRow(repairId).state).toBe('in_hand');
        expect(ledger()).toEqual([]);
    });

    it('clearing the account needs no Finances (it names none and moves no money); naming one does', async () => {
        const { repairId } = await costed();
        finances(false);
        expect(await money.setRepairAccount({ organizationId: ORG, actor: A.officer, repairId, accountId: null })).toMatchObject({ accountId: null });
        expect(repairRow(repairId).account_id).toBeNull();
        expect(await refusalOf(money.setRepairAccount({ organizationId: ORG, actor: A.officer, repairId, accountId: ACCOUNT }))).toMatchObject({ code: 'FINANCES_OFF' });
        expect(repairRow(repairId).account_id).toBeNull();
        // Still fleet staff alone, on or off.
        expect(await refusalOf(money.setRepairAccount({ organizationId: ORG, actor: A.owner, repairId, accountId: null }))).toMatchObject({ kind: 'security' });
    });

    it('naming with Finances off is refused in words; once the charge is on the ledger the account no longer moves', async () => {
        const { repairId } = await costed(COST, null);
        finances(false);
        expect(await refusalOf(money.setRepairAccount({ organizationId: ORG, actor: A.officer, repairId, accountId: ACCOUNT }))).toMatchObject({ code: 'FINANCES_OFF' });
        finances(true);
        await money.setRepairAccount({ organizationId: ORG, actor: A.officer, repairId, accountId: ACCOUNT });
        await close(repairId);
        expect(await refusalOf(money.setRepairAccount({ organizationId: ORG, actor: A.officer, repairId, accountId: SPARE }))).toMatchObject({ code: 'CHARGE_SENT' });
        expect(repairRow(repairId).account_id).toBe(ACCOUNT);
    });
});

describe('Charge not sent, the one state Send it again is offered and accepted in', () => {
    it('Finances off at the close posts nothing and leaves it not sent; sent once it is on, then never again', async () => {
        const { repairId } = await costed();
        finances(false);
        const result = await close(repairId);
        expect(result.repair.state).toBe('closed');
        expect(result.charge).toEqual({ state: 'not_sent', reason: 'finances_off' });
        expect(ledger()).toEqual([]);
        expect(repairRow(repairId).charge_posted_at).toBeNull();
        expect(await refusalOf(send(repairId))).toMatchObject({ code: 'FINANCES_OFF' });
        finances(true);
        expect(await send(repairId)).toMatchObject({ state: 'waiting' });
        expect(ledger()).toEqual([expect.objectContaining({ status: 'pending', source_id: `repair:${repairId}`, created_by_user_id: M.officer })]);
        // The send's note is the close's: the model, never the hull's own name or its owner.
        expect(ledger()[0].notes).toBe('Repair · Carrack');
        expect(JSON.stringify(ledger())).not.toMatch(/ALBATROSS|Mira|Sovik|mira/);
        expect(await refusalOf(send(repairId))).toMatchObject({ code: 'CHARGE_SENT' });
        expect(ledger()).toHaveLength(1);
    });

    it('closed with no account: not sent; Send it again says to name one; only fleet staff may send', async () => {
        const { repairId } = await costed(COST, null);
        expect((await close(repairId)).charge).toEqual({ state: 'not_sent', reason: 'no_account' });
        expect(await refusalOf(send(repairId))).toMatchObject({ code: 'NO_ACCOUNT', words: 'Name the account it is paid from.' });
        await money.setRepairAccount({ organizationId: ORG, actor: A.officer, repairId, accountId: ACCOUNT });
        expect(await refusalOf(send(repairId, A.owner))).toMatchObject({ kind: 'security' });
        expect(ledger()).toEqual([]);
        await send(repairId);
        expect(ledger()).toHaveLength(1);
    });

    it('a post that fails at the close leaves the repair closed and not sent, never the close undone', async () => {
        const { repairId } = await costed();
        h.db.failNext.push({ table: 'treasury_ledger_entries', verb: 'insert' });
        const result = await close(repairId);
        expect(result.repair.state).toBe('closed');
        expect(result.charge).toEqual({ state: 'not_sent', reason: 'failed' });
        expect(repairRow(repairId).charge_posted_at).toBeNull();
        await send(repairId);
        expect(ledger()).toHaveLength(1);
    });

    it('Finances off with the named account archived: the close still lands, not sent (no one is stuck); once on, the send refuses the archived account and staff name another', async () => {
        const { repairId } = await costed();
        (h.db.tables.treasury_accounts as Row[]).find((a) => a.id === ACCOUNT)!.is_active = false;
        finances(false);
        const result = await close(repairId);
        expect(result.repair.state).toBe('closed');
        expect(result.charge).toEqual({ state: 'not_sent', reason: 'finances_off' });
        expect(ledger()).toEqual([]);
        finances(true);
        expect(await refusalOf(send(repairId))).toMatchObject({ code: 'ACCOUNT_ARCHIVED' });
        expect(ledger()).toEqual([]);
        await money.setRepairAccount({ organizationId: ORG, actor: A.officer, repairId, accountId: SPARE });
        expect(await send(repairId)).toMatchObject({ state: 'waiting' });
        expect(ledger()).toEqual([expect.objectContaining({ status: 'pending', account_id: SPARE, source_id: `repair:${repairId}` })]);
    });
});

describe('the reads: fleet_repairs and the hull record’s repair band', () => {
    const seed = (over: Row): Row => ({
        organization_id: ORG, loan_id: null, operation_id: null, raised_by: M.owner, raised_at: isoIn(-DAY), report: 'Broken.',
        names_user_id: null, state: 'open', assignee_user_id: null, assigned_by: null, assigned_at: null, fault: null, estimate: null, cost: null, ready_by: null,
        account_id: null, parts_request_id: null, closed_at: null, closed_by: null, charge_posted_at: null, version: 1, ...over,
    });
    const ids = { older: 'aaaa0000-0000-4000-8000-000000000001', newer: 'aaaa0000-0000-4000-8000-000000000002', hidden: 'aaaa0000-0000-4000-8000-000000000003',
        inHand: 'aaaa0000-0000-4000-8000-000000000004', closed: 'aaaa0000-0000-4000-8000-000000000005', stale: 'aaaa0000-0000-4000-8000-000000000006',
        unsent: 'aaaa0000-0000-4000-8000-000000000007' };

    beforeEach(() => {
        h.db.tables.fleet_repairs = [
            seed({ id: ids.newer, user_ship_id: HULL.mercy, raised_at: isoIn(-2 * DAY), operation_id: OP }),
            seed({ id: ids.older, user_ship_id: HULL.albatross, raised_at: isoIn(-5 * DAY), operation_id: OP_SECRET }),
            seed({ id: ids.hidden, user_ship_id: HULL.hidden, raised_by: M.peer, raised_at: isoIn(-9 * DAY) }),
            seed({ id: ids.inHand, user_ship_id: HULL.workhorse, state: 'in_hand', assignee_user_id: M.peer, assigned_by: M.peer, assigned_at: isoIn(-DAY), cost: 500, account_id: ACCOUNT }),
            seed({ id: ids.closed, user_ship_id: HULL.apollo, state: 'closed', cost: COST, account_id: ACCOUNT, closed_at: isoIn(-3 * DAY), closed_by: M.officer, charge_posted_at: isoIn(-3 * DAY) }),
            seed({ id: ids.unsent, user_ship_id: HULL.mercy, state: 'closed', cost: 900, account_id: SPARE, closed_at: isoIn(-2 * DAY), closed_by: M.officer }),
            seed({ id: ids.stale, user_ship_id: HULL.albatross, state: 'closed', cost: 10, closed_at: isoIn(-31 * DAY), closed_by: M.owner }),
        ];
        h.db.tables.treasury_ledger_entries = [{
            id: 'beef0000-0000-4000-8000-000000000001', organization_id: ORG, account_id: ACCOUNT, entry_type: 'withdrawal', amount: -COST, status: 'rejected', memo: null,
            counterparty_user_id: null, counterparty_text: null, category: 'repairs', source: 'fleet', source_id: `repair:${ids.closed}`, operation_uuid: null,
            related_inventory_id: null, related_entry_id: null, transfer_group_id: null, created_by_user_id: M.officer, approved_by_user_id: null, approved_at: null,
            notes: 'Repair · Idris-P', created_at: isoIn(-3 * DAY), updated_at: isoIn(-3 * DAY),
        }];
    });

    it('open oldest first with the days waited, in hand, closed in 30 days; a hull the viewer may not see counted, never named', async () => {
        const view = await readRepairs(ORG, A.officer);
        if (view.open.status !== 'ok' || view.inHand.status !== 'ok' || view.closed.status !== 'ok') throw new Error('unavailable');
        expect(view.open.rows.map((r) => [r.id, r.daysWaited])).toEqual([[ids.older, 5], [ids.newer, 2]]);
        expect(view.open.withheld).toBe(1);
        expect(JSON.stringify(view)).not.toMatch(/HIDDEN|hidden notes/);
        expect(view.inHand.rows.map((r) => r.id)).toEqual([ids.inHand]);
        expect(view.closed.rows.map((r) => r.id)).toEqual([ids.unsent, ids.closed]);
    });

    it('the operation named only where the viewer’s own operation gate admits them', async () => {
        const view = await readRepairs(ORG, W.STAFF_ONLY);
        if (view.open.status !== 'ok') throw new Error('unavailable');
        const byId = new Map(view.open.rows.map((r) => [r.id, r]));
        expect(byId.get(ids.newer)!.operation).toEqual({ visible: true, id: OP, name: 'RUSTED CROWN' });
        expect(byId.get(ids.older)!.operation).toEqual({ visible: false });
        expect(JSON.stringify(view)).not.toMatch(/BLACK LANTERN/);
    });

    it('the account and the charge by the source pair; Send it again only for a charge never sent; the accounts while Finances is on', async () => {
        const view = await readRepairs(ORG, A.officer);
        if (view.closed.status !== 'ok') throw new Error('unavailable');
        const [unsent, rejected] = view.closed.rows;
        expect(rejected).toMatchObject({ cost: COST, account: { id: ACCOUNT, name: 'Hangar fund' }, charge: 'rejected', can: { sendCharge: false } });
        expect(unsent).toMatchObject({ account: { id: SPARE, name: 'Ammo fund' }, charge: 'not_sent', can: { sendCharge: true } });
        expect(view.accounts).toEqual({ status: 'ok', rows: [{ id: SPARE, name: 'Ammo fund' }, { id: ACCOUNT, name: 'Hangar fund' }] });
        // The switch rides to every reader, a finance:view closer who is not fleet staff included (no accounts for them).
        expect(view.financesOn).toBe(true);
        const treasurer = await readRepairs(ORG, { ...A.owner, permissions: [...A.owner.permissions, 'finance:view'] });
        expect(treasurer.accounts).toBeUndefined();
        expect(treasurer.financesOn).toBe(true);
        // A named account archived since is read archived, so a closer with no picker is told so (never a proposal it refuses).
        if (treasurer.closed.status !== 'ok') throw new Error('unavailable');
        expect(treasurer.closed.rows[1].account).toEqual({ id: ACCOUNT, name: 'Hangar fund' });
        (h.db.tables.treasury_accounts as Row[]).find((a) => a.id === ACCOUNT)!.is_active = false;
        const later = await readRepairs(ORG, { ...A.owner, permissions: [...A.owner.permissions, 'finance:view'] });
        if (later.closed.status !== 'ok') throw new Error('unavailable');
        expect(later.closed.rows[1].account).toEqual({ id: ACCOUNT, name: 'Hangar fund', archived: true });
        (h.db.tables.treasury_accounts as Row[]).find((a) => a.id === ACCOUNT)!.is_active = true;
        // The switch unread: null, never off.
        cache.clear();
        h.db.failNext.push({ table: 'organizations', verb: 'select' });
        const unread = await readRepairs(ORG, A.officer);
        expect(unread.financesOn).toBeNull();
        expect(unread.open.status).toBe('ok');
        cache.clear();
        // The stamp lost: the line on the pair still says it was sent.
        (h.db.tables.fleet_repairs as Row[]).find((r) => r.id === ids.closed)!.charge_posted_at = null;
        const lost = await readRepairs(ORG, A.officer);
        if (lost.closed.status !== 'ok') throw new Error('unavailable');
        expect(lost.closed.rows.map((r) => [r.id, r.can.sendCharge])).toEqual([[ids.unsent, true], [ids.closed, false]]);
        finances(false);
        const off = await readRepairs(ORG, A.officer);
        expect(off.accounts).toBeUndefined();
        expect(off.financesOn).toBe(false);
        if (off.closed.status !== 'ok') throw new Error('unavailable');
        expect(off.closed.rows[0].can.sendCharge).toBe(false);
    });

    it('Send it again is not offered over an archived account, nor over one that could not be read; staff name another from the active list', async () => {
        (h.db.tables.treasury_accounts as Row[]).find((a) => a.id === SPARE)!.is_active = false;
        const view = await readRepairs(ORG, A.officer);
        if (view.closed.status !== 'ok') throw new Error('unavailable');
        expect(view.closed.rows.find((r) => r.id === ids.unsent)).toMatchObject({ account: { id: SPARE, name: 'Ammo fund' }, charge: 'not_sent', can: { sendCharge: false } });
        expect(view.accounts).toEqual({ status: 'ok', rows: [{ id: ACCOUNT, name: 'Hangar fund' }] });
        expect(await refusalOf(send(ids.unsent))).toMatchObject({ code: 'ACCOUNT_ARCHIVED' });
        await money.setRepairAccount({ organizationId: ORG, actor: A.officer, repairId: ids.unsent, accountId: ACCOUNT });
        h.db.failNext.push({ table: 'treasury_accounts', verb: 'select' });
        const unread = await readRepairs(ORG, A.officer);
        if (unread.closed.status !== 'ok') throw new Error('unavailable');
        expect(unread.closed.rows.find((r) => r.id === ids.unsent)).toMatchObject({ account: { id: ACCOUNT, name: null }, can: { sendCharge: false } });
        const named = await readRepairs(ORG, A.officer);
        if (named.closed.status !== 'ok') throw new Error('unavailable');
        expect(named.closed.rows.find((r) => r.id === ids.unsent)).toMatchObject({ account: { id: ACCOUNT, name: 'Hangar fund' }, can: { sendCharge: true } });
    });

    it('Each act’s flag as its writer decides it; fleet:manage without manage_own is offered only assign and the account; Finances off names none', async () => {
        const flags = async (viewer: typeof A.officer) => {
            const v = await readRepairs(ORG, viewer);
            if (v.open.status !== 'ok' || v.inHand.status !== 'ok' || v.closed.status !== 'ok') throw new Error('unavailable');
            const pick = (r: { can: Record<string, boolean> }) => ({ take: r.can.take, assign: r.can.assign, work: r.can.work, withdraw: r.can.withdraw, setAccount: r.can.setAccount });
            return { open: pick(v.open.rows[0]), inHand: pick(v.inHand.rows[0]), unsent: pick(v.closed.rows.find((r) => r.id === ids.unsent)!), sent: pick(v.closed.rows.find((r) => r.id === ids.closed)!) };
        };
        const staff = await flags(A.officer);
        expect(staff.open).toEqual({ take: true, assign: true, work: false, withdraw: true, setAccount: true });
        expect(staff.inHand).toEqual({ take: false, assign: true, work: true, withdraw: true, setAccount: true });
        expect(staff.unsent).toEqual({ take: false, assign: false, work: false, withdraw: false, setAccount: true });
        expect(staff.sent).toEqual({ take: false, assign: false, work: false, withdraw: false, setAccount: false });
        const only = await flags(W.STAFF_ONLY);
        expect(only.open).toEqual({ take: false, assign: true, work: false, withdraw: false, setAccount: true });
        expect(only.inHand).toEqual({ take: false, assign: true, work: false, withdraw: false, setAccount: true });
        finances(false);
        expect((await flags(A.officer)).inHand.setAccount).toBe(false);
    });

    it('A ledger that could not be read is unknown, never not sent; a list that could not be read is unavailable, never empty', async () => {
        h.db.failNext.push({ table: 'treasury_ledger_entries', verb: 'select' });
        const view = await readRepairs(ORG, A.officer);
        if (view.closed.status !== 'ok') throw new Error('unavailable');
        expect(view.closed.rows.map((r) => [r.charge, r.can.sendCharge])).toEqual([['unknown', false], ['unknown', false]]);
        h.db.failNext.push({ table: 'fleet_repairs', verb: 'select' });
        const broken = await readRepairs(ORG, A.officer);
        expect([broken.open, broken.inHand, broken.closed].filter((b) => b.status === 'unavailable')).toHaveLength(1);
    });

    it('the hull record’s band: the cost to anyone who may open the hull, the account to fleet staff and finance:view only', async () => {
        // Mira reads Tom's Loan out hull as a fleet viewer: the cost, no account.
        const viewer = await readHullRecord(ORG, A.owner, HULL.workhorse, null);
        expect(viewer?.repair).toMatchObject({ status: 'ok', repair: { id: ids.inHand, cost: 500 } });
        expect(viewer?.repair?.status === 'ok' && viewer.repair.repair && 'account' in viewer.repair.repair).toBe(false);
        const staff = await readHullRecord(ORG, A.officer, HULL.workhorse, null);
        expect(staff?.repair).toMatchObject({ status: 'ok', repair: { cost: 500, account: { id: ACCOUNT, name: 'Hangar fund' } } });
        const treasurer = await readHullRecord(ORG, { ...A.owner, permissions: [...A.owner.permissions, 'finance:view'] }, HULL.workhorse, null);
        expect(treasurer?.repair).toMatchObject({ status: 'ok', repair: { account: { id: ACCOUNT, name: 'Hangar fund' } } });
    });
});

// The account never moves under a line on the repair's pair, whatever its status, even with the stamp lost
// (charge_posted_at null): the source pair read is the guard.
describe('the account no longer moves under a charge line in any status, the stamp lost', () => {
    it.each(['pending', 'confirmed', 'rejected', 'reversed'])('a %s line on the pair: CHARGE_SENT, the account kept', async (status) => {
        const { repairId } = await costed();
        await close(repairId);
        expect(ledger()).toHaveLength(1);
        repairRow(repairId).charge_posted_at = null;
        ledger()[0].status = status;
        expect(await refusalOf(money.setRepairAccount({ organizationId: ORG, actor: A.officer, repairId, accountId: SPARE }))).toMatchObject({ code: 'CHARGE_SENT' });
        expect(repairRow(repairId).account_id).toBe(ACCOUNT);
    });
});

// The every-status read is a read, and a desk reject can land between one act's read and its post. The database holds one
// repairs line a repair in every status (053), so the second act is refused and reads the first's line.
describe('053: a close and a send racing a desk reject post ONE line, the database refusing the second', () => {
    /** The other act's line landing on the pair, and the desk rejecting it, after this act's every-status read and before its post. */
    const rejectedLineLandsFirst = (repairId: string, createdBy: number): void => {
        h.onCall = (c) => {
            if (c.table !== 'treasury_ledger_entries' || c.verb !== 'insert') return;
            h.onCall = null;
            ledger().push({
                id: 'beef0000-0000-4000-8000-0000000000aa', organization_id: ORG, account_id: ACCOUNT, entry_type: 'withdrawal', amount: -COST, status: 'rejected', memo: null,
                counterparty_user_id: null, counterparty_text: null, category: 'repairs', source: 'fleet', source_id: `repair:${repairId}`, operation_uuid: null,
                related_inventory_id: null, related_entry_id: null, transfer_group_id: null, created_by_user_id: createdBy, approved_by_user_id: M.officer,
                approved_at: isoIn(0), notes: 'Repair · Carrack', created_at: isoIn(0), updated_at: isoIn(0),
            });
        };
    };

    it('a send whose read missed the close’s line, rejected in between: CHARGE_SENT, one line, the desk not told again', async () => {
        const { repairId } = await costed();
        finances(false);
        expect((await close(repairId)).charge).toEqual({ state: 'not_sent', reason: 'finances_off' });
        finances(true);
        rejectedLineLandsFirst(repairId, M.owner);
        expect(await refusalOf(send(repairId))).toMatchObject({ code: 'CHARGE_SENT', words: 'This charge was already sent.' });
        expect(ledger()).toHaveLength(1);
        expect(ledger()[0]).toMatchObject({ status: 'rejected', created_by_user_id: M.owner });
        expect(deskTold()).toEqual([]);
        expect(repairRow(repairId).charge_posted_at).not.toBeNull();
    });

    it('a close whose read missed a send’s line, rejected in between: closed, answered with that line’s state, one line', async () => {
        const { repairId } = await costed();
        rejectedLineLandsFirst(repairId, M.officer);
        const result = await close(repairId);
        expect(result.repair.state).toBe('closed');
        expect(result.charge).toEqual({ state: 'rejected', reason: null });
        expect(ledger()).toHaveLength(1);
        expect(deskTold()).toEqual([]);
        expect(repairRow(repairId).charge_posted_at).not.toBeNull();
    });

    it('a post refused for any other reason, with no line on the pair, still reads not sent at the close', async () => {
        const { repairId } = await costed();
        h.db.failNext.push({ table: 'treasury_ledger_entries', verb: 'insert', error: { code: '23505', message: 'duplicate key value violates unique constraint "uq_treasury_ledger_fleet_repair_charge"' } });
        expect((await close(repairId)).charge).toEqual({ state: 'not_sent', reason: 'failed' });
        expect(ledger()).toEqual([]);
        expect(repairRow(repairId).charge_posted_at).toBeNull();
    });
});

// The holder closes from the ship's page without naming an account (fleet staff name it).
describe('the holder’s close', () => {
    async function heldByPeer(): Promise<string> {
        const { repairId } = await repairs.raiseRepair({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, report: 'Quantum drive dead.' });
        await repairs.assignRepair({ organizationId: ORG, actor: A.officer, repairId, assigneeId: M.peer });
        await repairs.updateRepair({ organizationId: ORG, actor: A.peer, repairId, cost: COST, expectedVersion: repairRow(repairId).version });
        return repairId;
    }

    it('closes with no account named: nothing posts and the answer says the charge was not sent; they may not name one', async () => {
        const repairId = await heldByPeer();
        const held = (await readHullRecord(ORG, A.peer, HULL.albatross, null))?.repairJob;
        expect(held).toMatchObject({ financesOn: true, row: { cost: COST, can: { work: true, setAccount: false } } });
        expect(held?.accounts).toBeUndefined();
        expect(held?.row).not.toHaveProperty('account');
        expect(await refusalOf(money.setRepairAccount({ organizationId: ORG, actor: A.peer, repairId, accountId: ACCOUNT }))).toMatchObject({ kind: 'security' });
        expect((await close(repairId, A.peer)).charge).toEqual({ state: 'not_sent', reason: 'no_account' });
        expect(ledger()).toEqual([]);
        expect(repairRow(repairId)).toMatchObject({ state: 'closed', closed_by: M.peer });
    });

    it('fleet staff who hold it read the account and the active list; Finances off, neither the list nor the picker', async () => {
        const repairId = await heldByPeer();
        await repairs.assignRepair({ organizationId: ORG, actor: A.officer, repairId, assigneeId: M.officer });
        await money.setRepairAccount({ organizationId: ORG, actor: A.officer, repairId, accountId: ACCOUNT });
        const job = async () => (await readHullRecord(ORG, A.officer, HULL.albatross, null))?.repairJob;
        expect(await job()).toMatchObject({ row: { account: { id: ACCOUNT, name: 'Hangar fund' }, can: { setAccount: true } }, accounts: { status: 'ok' } });
        finances(false);
        const off = await job();
        expect(off).toMatchObject({ financesOn: false, row: { can: { setAccount: false } } });
        expect(off?.accounts).toBeUndefined();
    });
});
