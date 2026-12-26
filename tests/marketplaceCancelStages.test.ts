import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// Cancelling a staged trade
// =============================================================================
// In progress, every delivered stage stands (its stock movement and its line) and only the rest is released. Once every
// stage is delivered (before the buyer confirms), each stage is taken back on the canceller's org's own books: its
// movement answered by its opposite, chained, and its line by the spine's own mechanism in fixed words: a receivable
// withdrawn ("Contract cancelled · <ref>"), a payment claim waiting = "Waiting on the treasury desk" and retried, a
// collected one refunded by a pending payout (":refund", "Marketplace refund · <ref>"), a pending withdrawal left for the
// desk, a confirmed one answered by money owed back (":refund_due", Contract, "Refund due · <ref>"). unwound_at stamps a
// stage once every org's books are answered; another org's wait for that org. Nothing is deleted, nothing confirmed, and
// the member's reason is never a note. A cancel racing a delivery has one winner and the money stays consistent. The real
// writers and the real spine run on the row-store fake; 036's stage functions and the ledger's 010 indexes stand in
// (tests/fixtures/marketplaceStageSql.ts).

const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/push.js', () => ({ sendPushToPermission: async () => undefined, sendPushToUsers: async () => undefined }));

const W = await import('./fixtures/marketplaceFakeDb');
const K = await import('./fixtures/marketplaceK2World');
const mkt = await import('../lib/db/marketplace');

// v15's mark_delivered is retired (400 in words); the seller delivers the next stage through deliver_stage.
const nextStageOf = (cid: string): number => Number((h.db.tables.marketplace_contract_milestones ?? [])
    .filter((m) => m.contract_id === cid && (m.quantity != null || m.amount_uec != null) && !m.delivered_at)
    .sort((a, b) => Number(a.sort_order) - Number(b.sort_order))[0]?.id);
const deliverNext = (cid: string, userId: number, orgId: string) => mkt.deliverContractStage(cid, nextStageOf(cid), userId, orgId);
const { unwindCancelledStage } = await import('../lib/db/marketplace/unwind');
const { markReceivablePaid } = await import('../lib/db/ledgerSpine');
const { contractRef, stageMoneySourceId, CANCEL_OUTCOME_WORDS, UNWIND_WORDS, cancelOutcomeOf } = await import('../lib/marketplace');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');
const { capturedRealtimeSignals, resetRealtimeCapture } = await import('./helpers/realtimeCapture');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_HOLDER_2, A_MEMBER, B_MEMBER, B_HOLDER, ACCOUNT_A, ACCOUNT_B } = W;
const { L_ORG_WANT, STOCK_A } = K;

const REASON = 'The second load never arrived, says the buyer';
const ONE_404 = { clientCode: 'RECORD_GONE', httpStatus: 404 };
const stages = (cid: string) => K.stagesOf(h.db, cid);
const ledger = (org?: string) => K.ledgerOf(h.db, org);
const contract = (cid: string) => h.db.tables.marketplace_contracts.find((c) => c.id === cid)!;
const listing = (id: string) => h.db.tables.marketplace_listings.find((l) => l.id === id)!;
const movesOf = (cid: string) => (h.db.tables.warehouse_movements ?? []).filter((m) => m.related_contract_id === cid);
const reversalsOf = (cid: string) => movesOf(cid).filter((m) => m.related_movement_id != null);
const onHand = (stockId: number) => (h.db.tables.warehouse_movements ?? []).filter((m) => m.stock_id === stockId).reduce((n, m) => n + Number(m.delta), 0);
const lineOf = (cid: string, stageId: unknown, leg?: 'refund' | 'refund_due') =>
    ledger().filter((e) => e.source_id === stageMoneySourceId(cid, Number(stageId), leg) && e.related_entry_id == null);
const actorFor = (byOrg: Record<string, number>) => (org: string) => byOrg[org] ?? null;
const rowOf = (id: unknown) => ledger().find((e) => e.id === id)!;

/** Nothing deleted, never confirmed by the module, the member's reason on the contract only. */
function heldTheRules(cid: string): void {
    expect(h.db.writes.filter((w) => w.verb === 'delete' && ['treasury_ledger_entries', 'warehouse_movements', 'marketplace_contract_milestones', 'marketplace_contracts'].includes(w.table))).toEqual([]);
    const notes = [...ledger().map((e) => e.notes), ...(h.db.tables.warehouse_movements ?? []).map((m) => m.notes)].map((n) => String(n ?? ''));
    expect(notes.filter((n) => n.includes(REASON))).toEqual([]);
    expect(contract(cid).cancel_reason).toBe(REASON);
}

beforeEach(() => {
    h.db.reset();
    K.seedK2World(h.db);
    // A's own listing sells from A's stock line, ten on hand.
    listing(L_ORG).warehouse_stock_id = STOCK_A;
    h.db.tables.warehouse_movements.push({ id: 'move-initial', organization_id: ORG_A, stock_id: STOCK_A, delta: 10, reason: 'initial' });
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

async function agreed(listingId: string, by: [number, string], acceptBy: [number, string], extra: Record<string, unknown> = {}): Promise<string> {
    const c = await mkt.proposeMarketplaceContract({ listingId, ...extra }, by[0], by[1]);
    await mkt.acceptMarketplaceContract(c.id, acceptBy[0], acceptBy[1]);
    return c.id;
}

/** The org sells three from its stock in two stages (1 for 100, 2 for 200), both delivered. */
async function deliveredSale(buyer: [number, string] = [B_MEMBER, ORG_B], extra: Record<string, unknown> = {}): Promise<{ cid: string; s1: Row; s2: Row }> {
    const cid = await agreed(L_ORG, buyer, [A_HOLDER_1, ORG_A], { quantity: 3, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }], ...extra });
    const [s1, s2] = stages(cid);
    await mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A);
    await mkt.deliverContractStage(cid, s2.id, A_HOLDER_1, ORG_A);
    expect(contract(cid).status).toBe('delivered');
    return { cid, s1, s2 };
}

describe('a cancel tells only the listing org of its stock line', () => {
    it("the stock id goes to the listing org's staff streams; the buying org hears no warehouse signal and no stock id", async () => {
        const cid = await agreed(L_ORG, [B_HOLDER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 3, asOrg: true });
        expect(contract(cid)).toMatchObject({ warehouse_stock_id: STOCK_A, buyer_org_id: ORG_B });
        resetRealtimeCapture();
        await mkt.cancelMarketplaceContract(cid, B_HOLDER, ORG_B, REASON);
        expect(contract(cid).status).toBe('cancelled');
        const stock = capturedRealtimeSignals().filter((sig) => sig.event.startsWith('warehouse:'));
        expect(stock).toEqual([{ channel: `db-staff-${ORG_A}`, event: 'warehouse:stock_update', payload: { stockId: STOCK_A } }]);
        const toBuyer = capturedRealtimeSignals().filter((sig) => sig.channel.endsWith(ORG_B));
        expect(toBuyer.filter((sig) => sig.event.startsWith('warehouse:') || JSON.stringify(sig.payload).includes(`"stockId"`))).toEqual([]);
    });
});

describe('the contract says what a cancel would do, before the click', () => {
    it('release, then delivered stages stand, then unwind; nothing once complete', async () => {
        const cid = await agreed(L_ORG, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 3, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }] });
        // v15's get_contract is retired; the rule the contract page answers (contract_page's cancelOutcome) over the stored status.
        const read = async () => cancelOutcomeOf(String(h.db.tables.marketplace_contracts.find((c) => c.id === cid)!.status));
        expect(await read()).toEqual({ outcome: 'release', words: CANCEL_OUTCOME_WORDS.release });
        const [s1, s2] = stages(cid);
        await mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A);
        expect(await read()).toEqual({ outcome: 'delivered_stand', words: CANCEL_OUTCOME_WORDS.delivered_stand });
        await mkt.deliverContractStage(cid, s2.id, A_HOLDER_1, ORG_A);
        expect(await read()).toEqual({ outcome: 'unwind', words: CANCEL_OUTCOME_WORDS.unwind });
        await mkt.confirmContractReceived(cid, B_MEMBER, ORG_B);
        expect(await read()).toBeNull();
    });
});

describe('cancelled in progress: what was delivered stands, the rest is released', () => {
    it('the delivered stage keeps its movement and its line; only the undelivered units go back to the listing', async () => {
        const cid = await agreed(L_ORG, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 6, stages: [{ quantity: 2, amountUec: 200 }, { quantity: 4, amountUec: 400 }] });
        expect(listing(L_ORG).quantity_claimed).toBe(6);
        const [s1] = stages(cid);
        await mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A);
        const out = await mkt.cancelMarketplaceContract(cid, B_MEMBER, ORG_B, `  ${REASON}  `);
        expect(out).toEqual({ outcome: 'delivered_stand', stages: [] });
        expect(contract(cid).status).toBe('cancelled');
        expect(listing(L_ORG).quantity_claimed).toBe(2);
        expect(movesOf(cid)).toEqual([expect.objectContaining({ delta: -2, reason: 'withdraw_sale' })]);
        expect(onHand(STOCK_A)).toBe(8);
        expect(ledger()).toEqual([expect.objectContaining({ organization_id: ORG_A, amount: 200, status: 'receivable' })]);
        expect(stages(cid).map((s) => s.unwound_at ?? null)).toEqual([null, null]);
        expect(h.db.rpcs).not.toContain('marketplace_reverse_stage');
        heldTheRules(cid);
    });

    it('across orgs, the buying org still marks a delivered stage Received after a cancel in progress: the load stands, so does its line', async () => {
        const cid = await agreed(L_ORG, [B_HOLDER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 3, asOrg: true, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }] });
        const [s1] = stages(cid);
        await mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A);
        await mkt.cancelMarketplaceContract(cid, B_HOLDER, ORG_B, REASON);
        const done = await mkt.receiveContractStage(cid, s1.id, B_HOLDER, ORG_B);
        expect(done.money.state).toBe('written');
        expect(ledger(ORG_B)).toEqual([expect.objectContaining({ amount: -100, status: 'pending', category: 'kit_supply' })]);
        expect(ledger(ORG_A)).toEqual([expect.objectContaining({ amount: 100, status: 'receivable' })]);
        expect(reversalsOf(cid)).toEqual([]);
        heldTheRules(cid);
    });

    it('a standing stage whose line was not written: the org side\'s Retry still posts it once (only an unwinding contract refuses it)', async () => {
        // The org sells to its own member in two stages; the first is delivered while the account is archived.
        const cid = await agreed(L_ORG, [A_MEMBER, ORG_A], [A_HOLDER_1, ORG_A], { quantity: 3, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }] });
        const [s1, s2] = stages(cid);
        const account = h.db.tables.treasury_accounts.find((a) => a.id === ACCOUNT_A)!;
        account.is_active = false;
        expect((await mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A)).money.state).toBe('not_written');
        account.is_active = true;
        expect((await mkt.cancelMarketplaceContract(cid, A_MEMBER, ORG_A, REASON)).outcome).toBe('delivered_stand');
        expect((await mkt.retryStageMoney(cid, Number(s1.id), A_HOLDER_2, ORG_A)).state).toBe('written');
        expect((await mkt.retryStageMoney(cid, Number(s1.id), A_HOLDER_1, ORG_A)).state).toBe('exists');
        expect(ledger()).toEqual([expect.objectContaining({
            organization_id: ORG_A, amount: 100, status: 'receivable', counterparty_user_id: A_MEMBER, source_id: stageMoneySourceId(cid, Number(s1.id)),
        })]);
        // The stage never delivered has no line to write; nothing was unwound.
        await expect(mkt.retryStageMoney(cid, Number(s2.id), A_HOLDER_1, ORG_A)).rejects.toMatchObject({ clientCode: 'NO_LINE_TO_WRITE' });
        expect(stages(cid).map((s) => s.unwound_at ?? null)).toEqual([null, null]);
        expect(reversalsOf(cid)).toEqual([]);
        heldTheRules(cid);
    });

    it('across orgs, a Received on a standing stage whose line failed: the buying org\'s Retry posts it on its own books', async () => {
        const cid = await agreed(L_ORG_WANT, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 3, stages: [{ quantity: 1, amountUec: 50 }, { quantity: 2, amountUec: 100 }] });
        const [s1] = stages(cid);
        await mkt.deliverContractStage(cid, s1.id, B_MEMBER, ORG_B);
        await mkt.cancelMarketplaceContract(cid, B_MEMBER, ORG_B, REASON);
        const account = h.db.tables.treasury_accounts.find((a) => a.id === ACCOUNT_A)!;
        account.is_active = false;
        expect((await mkt.receiveContractStage(cid, s1.id, A_HOLDER_1, ORG_A)).money.state).toBe('not_written');
        account.is_active = true;
        expect((await mkt.retryStageMoney(cid, Number(s1.id), A_HOLDER_2, ORG_A)).state).toBe('written');
        expect(ledger(ORG_A)).toEqual([expect.objectContaining({ amount: -50, status: 'pending', category: 'kit_supply', source_id: stageMoneySourceId(cid, Number(s1.id)) })]);
        expect(ledger(ORG_B)).toEqual([]);
        heldTheRules(cid);
    });

    it('a cancel needs a reason, asked before anything is read or written', async () => {
        const cid = await agreed(L_ORG, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 1 });
        const writes = h.db.writes.length;
        await expect(mkt.cancelMarketplaceContract(cid, B_MEMBER, ORG_B, '   ')).rejects.toMatchObject({ clientCode: 'CANCEL_NEEDS_REASON', httpStatus: 400 });
        expect(h.db.writes.length).toBe(writes);
        expect(contract(cid).status).toBe('accepted');
    });
});

describe('cancelled once delivered: each stage taken back on the canceller\'s books, in fixed words', () => {
    it('a receivable still expected is withdrawn; each movement answered by its opposite, chained; every stage unwound', async () => {
        const { cid, s1, s2 } = await deliveredSale();
        expect(onHand(STOCK_A)).toBe(7);
        const out = await mkt.cancelMarketplaceContract(cid, A_HOLDER_2, ORG_A, REASON);
        expect(out).toEqual({ outcome: 'unwind', stages: [{ stageId: s1.id, state: 'unwound' }, { stageId: s2.id, state: 'unwound' }] });
        const ref = contractRef(cid);
        expect(ledger(ORG_A).map((e) => [e.status, e.notes])).toEqual([
            ['rejected', `${ref}\n[withdrawn] Contract cancelled · ${ref}`], ['rejected', `${ref}\n[withdrawn] Contract cancelled · ${ref}`],
        ]);
        const originals = movesOf(cid).filter((m) => m.related_movement_id == null);
        expect(reversalsOf(cid).map((m) => [m.related_movement_id, m.delta, m.reason, m.notes])).toEqual(originals.map((o) => [
            o.id, -Number(o.delta), 'restock', `[marketplace] Reversal: Contract cancelled · ${ref}`,
        ]));
        expect(onHand(STOCK_A)).toBe(10);
        expect(stages(cid).every((s) => !!s.unwound_at)).toBe(true);
        expect(listing(L_ORG).quantity_claimed).toBe(0);
        expect(ledger().some((e) => e.status === 'confirmed')).toBe(false);
        heldTheRules(cid);
    });

    it('a payment claim waiting: the stage waits on the desk; once the desk rejects it, the retry withdraws it', async () => {
        const { cid, s1, s2 } = await deliveredSale();
        const [r1] = lineOf(cid, s1.id);
        const { claim } = await markReceivablePaid(ORG_A, A_HOLDER_1, String(r1.id));
        const out = await mkt.cancelMarketplaceContract(cid, A_HOLDER_2, ORG_A, REASON);
        expect(out.stages).toEqual([
            { stageId: s1.id, state: 'waiting_desk', words: 'Waiting on the treasury desk' }, { stageId: s2.id, state: 'unwound' },
        ]);
        expect(rowOf(r1.id).status).toBe('receivable');
        expect(stages(cid)[0].unwound_at ?? null).toBeNull();
        rowOf(claim.id).status = 'rejected';
        expect(await unwindCancelledStage(ORG_A, cid, s1.id, actorFor({ [ORG_A]: A_HOLDER_1 }))).toEqual({ stageId: s1.id, state: 'unwound' });
        expect(rowOf(r1.id)).toMatchObject({ status: 'rejected', notes: expect.stringContaining(`Contract cancelled · ${contractRef(cid)}`) });
        expect(stages(cid)[0].unwound_at).toBeTruthy();
        // The retry reversed nothing twice: one opposite per movement.
        expect(reversalsOf(cid).filter((m) => m.related_stage_id === s1.id)).toHaveLength(1);
        heldTheRules(cid);
    });

    it('approved meanwhile (collected): the retry answers it with a pending refund payout naming the member, once', async () => {
        const { cid, s1 } = await deliveredSale([A_MEMBER, ORG_A]);
        const [r1] = lineOf(cid, s1.id);
        const { claim } = await markReceivablePaid(ORG_A, A_HOLDER_1, String(r1.id));
        await mkt.cancelMarketplaceContract(cid, A_MEMBER, ORG_A, REASON);
        // The desk approves the claim: 010 collects the receivable with it.
        rowOf(claim.id).status = 'confirmed';
        rowOf(r1.id).status = 'collected';
        const retry = () => unwindCancelledStage(ORG_A, cid, s1.id, actorFor({ [ORG_A]: A_HOLDER_2 }));
        expect(await retry()).toEqual({ stageId: s1.id, state: 'unwound' });
        const refund = lineOf(cid, s1.id, 'refund');
        expect(refund).toEqual([expect.objectContaining({
            organization_id: ORG_A, account_id: ACCOUNT_A, entry_type: 'payout', amount: -100, status: 'pending', category: 'payout',
            counterparty_user_id: A_MEMBER, source: 'marketplace', notes: `Marketplace refund · ${contractRef(cid)}`,
        })]);
        // Written once: a second retry, even after the desk rejected the refund, writes nothing more.
        rowOf(refund[0].id).status = 'rejected';
        expect(await retry()).toEqual({ stageId: s1.id, state: 'unwound' });
        expect(lineOf(cid, s1.id, 'refund')).toHaveLength(1);
        expect(rowOf(r1.id).status).toBe('collected');
        heldTheRules(cid);
    });

    it('the org bought from its own member: the pending withdrawal is left for the desk; confirmed, the money owed back is raised once', async () => {
        const cid = await agreed(L_ORG_WANT, [A_MEMBER, ORG_A], [A_HOLDER_1, ORG_A], { quantity: 2 });
        await deliverNext(cid, A_MEMBER, ORG_A);
        const [s] = stages(cid);
        const out = await mkt.cancelMarketplaceContract(cid, A_MEMBER, ORG_A, REASON);
        expect(out.stages).toEqual([{ stageId: s.id, state: 'waiting_desk', words: UNWIND_WORDS.waiting_desk }]);
        const [w] = lineOf(cid, s.id);
        expect(w.status).toBe('pending');
        // The bay's restock is answered by a loss, chained to it.
        expect(reversalsOf(cid)).toEqual([expect.objectContaining({ delta: -2, reason: 'loss', related_movement_id: movesOf(cid)[0].id })]);
        rowOf(w.id).status = 'confirmed';
        const retry = () => unwindCancelledStage(ORG_A, cid, s.id, actorFor({ [ORG_A]: A_HOLDER_1 }));
        expect(await retry()).toEqual({ stageId: s.id, state: 'unwound' });
        expect(lineOf(cid, s.id, 'refund_due')).toEqual([expect.objectContaining({
            organization_id: ORG_A, account_id: ACCOUNT_A, entry_type: 'deposit', amount: 100, status: 'receivable', category: 'contract',
            counterparty_user_id: A_MEMBER, notes: `Refund due · ${contractRef(cid)}`,
        })]);
        expect(await retry()).toEqual({ stageId: s.id, state: 'unwound' });
        expect(lineOf(cid, s.id, 'refund_due')).toHaveLength(1);
        expect(rowOf(w.id).status).toBe('confirmed');
        heldTheRules(cid);
    });

    it('not enough on hand to take a restock back: the stage waits for stock; the desk had rejected the line; the retry finishes it', async () => {
        const cid = await agreed(L_ORG_WANT, [A_MEMBER, ORG_A], [A_HOLDER_1, ORG_A], { quantity: 2 });
        await deliverNext(cid, A_MEMBER, ORG_A);
        const [s] = stages(cid);
        rowOf(lineOf(cid, s.id)[0].id).status = 'rejected';
        h.db.tables.warehouse_movements.push({ id: 'move-used', organization_id: ORG_A, stock_id: STOCK_A, delta: -12, reason: 'withdraw' });
        const out = await mkt.cancelMarketplaceContract(cid, A_HOLDER_2, ORG_A, REASON);
        expect(out.stages).toEqual([{ stageId: s.id, state: 'stock_short', words: UNWIND_WORDS.stock_short }]);
        expect(reversalsOf(cid)).toEqual([]);
        expect(stages(cid)[0].unwound_at ?? null).toBeNull();
        h.db.tables.warehouse_movements.push({ id: 'move-back', organization_id: ORG_A, stock_id: STOCK_A, delta: 5, reason: 'restock' });
        expect(await unwindCancelledStage(ORG_A, cid, s.id, actorFor({ [ORG_A]: A_HOLDER_1 }))).toEqual({ stageId: s.id, state: 'unwound' });
        expect(reversalsOf(cid)).toHaveLength(1);
        expect(ledger()).toHaveLength(1);
        heldTheRules(cid);
    });

    it('a member of another org cancels: the seller org\'s books wait for the org, nothing of theirs is written; the retry in that org finishes', async () => {
        const { cid, s1, s2 } = await deliveredSale();
        const out = await mkt.cancelMarketplaceContract(cid, B_MEMBER, ORG_B, REASON);
        expect(out.stages).toEqual([
            { stageId: s1.id, state: 'waiting_other_org', words: UNWIND_WORDS.waiting_other_org },
            { stageId: s2.id, state: 'waiting_other_org', words: UNWIND_WORDS.waiting_other_org },
        ]);
        expect(ledger(ORG_A).map((e) => e.status)).toEqual(['receivable', 'receivable']);
        expect(reversalsOf(cid)).toEqual([]);
        expect(h.db.rpcCalls.filter((c) => c.name === 'marketplace_reverse_stage')).toEqual([]);
        for (const s of [s1, s2]) {
            expect(await unwindCancelledStage(ORG_A, cid, s.id, actorFor({ [ORG_A]: A_HOLDER_1 }))).toEqual({ stageId: s.id, state: 'unwound' });
        }
        expect(ledger(ORG_A).map((e) => e.status)).toEqual(['rejected', 'rejected']);
        expect(onHand(STOCK_A)).toBe(10);
        expect(ledger(ORG_B)).toEqual([]);
        heldTheRules(cid);
    });

    it('both sides orgs across orgs: each org takes back its own books; the buying org receives nothing more; stamped once both are answered', async () => {
        const { cid, s1, s2 } = await deliveredSale([B_HOLDER, ORG_B], { asOrg: true });
        await mkt.receiveContractStage(cid, s1.id, B_HOLDER, ORG_B);
        const [w] = lineOf(cid, s1.id).filter((e) => e.organization_id === ORG_B);
        expect(w.status).toBe('pending');
        const out = await mkt.cancelMarketplaceContract(cid, A_HOLDER_1, ORG_A, REASON);
        expect(out.stages.map((s) => s.state)).toEqual(['waiting_other_org', 'waiting_other_org']);
        expect(ledger(ORG_A).map((e) => e.status)).toEqual(['rejected', 'rejected']);
        expect(rowOf(w.id).status).toBe('pending');
        await expect(mkt.receiveContractStage(cid, s2.id, B_HOLDER, ORG_B)).rejects.toMatchObject({ clientCode: 'CONTRACT_NOT_LIVE' });
        expect(lineOf(cid, s2.id).filter((e) => e.organization_id === ORG_B)).toEqual([]);
        const both = actorFor({ [ORG_A]: A_HOLDER_2, [ORG_B]: B_HOLDER });
        expect(await unwindCancelledStage(ORG_B, cid, s1.id, both)).toEqual({ stageId: s1.id, state: 'waiting_desk', words: UNWIND_WORDS.waiting_desk });
        expect(await unwindCancelledStage(ORG_B, cid, s2.id, both)).toEqual({ stageId: s2.id, state: 'unwound' });
        rowOf(w.id).status = 'rejected';
        expect(await unwindCancelledStage(ORG_B, cid, s1.id, both)).toEqual({ stageId: s1.id, state: 'unwound' });
        expect(stages(cid).every((s) => !!s.unwound_at)).toBe(true);
        // Each org wrote only on its own books, and its stock only by its own movements.
        expect([...new Set(ledger(ORG_A).map((e) => e.account_id))]).toEqual([ACCOUNT_A]);
        expect([...new Set(ledger(ORG_B).map((e) => e.account_id))]).toEqual([ACCOUNT_B]);
        expect(movesOf(cid).every((m) => m.organization_id === ORG_A)).toBe(true);
        heldTheRules(cid);
    });
});

describe('the retry the clock calls', () => {
    it('refuses a contract not unwinding and another contract\'s stage (the ONE 404); an actor of another org writes nothing', async () => {
        const live = await agreed(L_ORG, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 1 });
        const [l] = stages(live);
        await mkt.deliverContractStage(live, l.id, A_HOLDER_1, ORG_A);
        await expect(unwindCancelledStage(ORG_A, live, l.id, actorFor({ [ORG_A]: A_HOLDER_1 }))).rejects.toMatchObject(ONE_404);
        const { cid } = await deliveredSale();
        await mkt.cancelMarketplaceContract(cid, B_MEMBER, ORG_B, REASON);
        await expect(unwindCancelledStage(ORG_A, cid, l.id, actorFor({ [ORG_A]: A_HOLDER_1 }))).rejects.toMatchObject(ONE_404);
        const before = { ledger: JSON.stringify(ledger()), moves: movesOf(cid).length };
        await expect(unwindCancelledStage(ORG_A, cid, stages(cid)[0].id, actorFor({ [ORG_A]: B_HOLDER }))).rejects.toMatchObject(ONE_404);
        expect(JSON.stringify(ledger())).toBe(before.ledger);
        expect(movesOf(cid)).toHaveLength(before.moves);
        expect(stages(cid)[0].unwound_at ?? null).toBeNull();
    });
});

describe('cancel against deliver (036\'s locks): one winner, the money consistent', () => {
    it('the cancel takes the contract first: the delivery is refused in words and writes nothing', async () => {
        const cid = await agreed(L_ORG, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 3, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }] });
        const [s1, s2] = stages(cid);
        await mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A);
        await mkt.cancelMarketplaceContract(cid, B_MEMBER, ORG_B, REASON);
        const before = { ledger: ledger().length, moves: movesOf(cid).length };
        await expect(mkt.deliverContractStage(cid, s2.id, A_HOLDER_1, ORG_A)).rejects.toMatchObject({ clientCode: 'CONTRACT_NOT_LIVE', httpStatus: 409 });
        expect({ ledger: ledger().length, moves: movesOf(cid).length }).toEqual(before);
        expect(listing(L_ORG).quantity_claimed).toBe(1);
        expect(stages(cid)[1].delivered_at ?? null).toBeNull();
    });

    it('the last delivery takes it inside the cancel\'s window: the cancel is refused, the delivery stands, nothing released or reversed', async () => {
        const cid = await agreed(L_ORG, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 3, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }] });
        const [s1, s2] = stages(cid);
        await mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A);
        const deliverSql = h.db.rpcHandlers.marketplace_deliver_stage;
        h.db.beforeUpdate = {
            table: 'marketplace_contracts',
            run: () => { deliverSql({ p_org: ORG_A, p_contract: cid, p_stage: s2.id, p_actor: A_HOLDER_2, p_now: new Date().toISOString() }); },
        };
        await expect(mkt.cancelMarketplaceContract(cid, B_MEMBER, ORG_B, REASON)).rejects.toThrow(/changed while you were working/);
        expect(contract(cid).status).toBe('delivered');
        expect(contract(cid).cancel_reason ?? null).toBeNull();
        expect(listing(L_ORG).quantity_claimed).toBe(3);
        expect(reversalsOf(cid)).toEqual([]);
        // The delivery's own line follows it (its Retry posts it here, as its act would have).
        expect((await mkt.retryStageMoney(cid, s2.id, A_HOLDER_2, ORG_A)).state).toBe('written');
        expect(ledger(ORG_A).map((e) => [e.amount, e.status])).toEqual([[100, 'receivable'], [200, 'receivable']]);
    });

    it('a cancel landing between the delivery\'s stock and its line: the late line is taken back by the delivery itself', async () => {
        const cid = await agreed(L_ORG, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 3, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }] });
        const [s1, s2] = stages(cid);
        await mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A);
        const deliverSql = h.db.rpcHandlers.marketplace_deliver_stage;
        let cancelled: Awaited<ReturnType<typeof mkt.cancelMarketplaceContract>> | null = null;
        h.db.rpcHandlers.marketplace_deliver_stage = ((a: Row) => (async () => {
            const moved = deliverSql(a);
            cancelled = await mkt.cancelMarketplaceContract(cid, A_HOLDER_2, ORG_A, REASON);
            return moved;
        })()) as unknown as typeof deliverSql;
        const done = await mkt.deliverContractStage(cid, s2.id, A_HOLDER_1, ORG_A);
        expect(done.money.state).toBe('written');
        expect(cancelled).toEqual({ outcome: 'unwind', stages: [{ stageId: s1.id, state: 'unwound' }, { stageId: s2.id, state: 'unwound' }] });
        // The stage's receivable was written after the cancel read it, and answered all the same: nothing live is left.
        expect(ledger(ORG_A).map((e) => [e.amount, e.status])).toEqual([[100, 'rejected'], [200, 'rejected']]);
        expect(onHand(STOCK_A)).toBe(10);
        expect(reversalsOf(cid)).toHaveLength(2);
        heldTheRules(cid);
    });

    it('a Received whose line lands after the cancel stamped its stage: the stage is unstamped, waits on the desk, and the retry answers it', async () => {
        const cid = await agreed(L_ORG_WANT, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 2 });
        const [s] = stages(cid);
        await mkt.deliverContractStage(cid, s.id, B_MEMBER, ORG_B);
        const receiveSql = h.db.rpcHandlers.marketplace_receive_stage;
        h.db.rpcHandlers.marketplace_receive_stage = ((a: Row) => (async () => {
            const moved = receiveSql(a);
            const out = await mkt.cancelMarketplaceContract(cid, A_HOLDER_2, ORG_A, REASON);
            expect(out.stages).toEqual([{ stageId: s.id, state: 'unwound' }]);
            return moved;
        })()) as unknown as typeof receiveSql;
        const done = await mkt.receiveContractStage(cid, s.id, A_HOLDER_1, ORG_A);
        expect(done.money.state).toBe('written');
        const [w] = lineOf(cid, s.id);
        expect(w).toMatchObject({ organization_id: ORG_A, status: 'pending', amount: -100 });
        expect(stages(cid)[0].unwound_at ?? null).toBeNull();
        // The bay's restock is answered once; the desk confirms the late payment: the money owed back is raised.
        expect(reversalsOf(cid)).toEqual([expect.objectContaining({ delta: -2, reason: 'loss' })]);
        rowOf(w.id).status = 'confirmed';
        expect(await unwindCancelledStage(ORG_A, cid, s.id, actorFor({ [ORG_A]: A_HOLDER_1 }))).toEqual({ stageId: s.id, state: 'unwound' });
        expect(lineOf(cid, s.id, 'refund_due')).toEqual([expect.objectContaining({ amount: 100, status: 'receivable', category: 'contract' })]);
        heldTheRules(cid);
    });

    it('a Received whose restock lands between the canceller\'s reversal and its stamp, with no line: the Received takes it back itself', async () => {
        const cid = await agreed(L_ORG_WANT, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 2 });
        const [s] = stages(cid);
        await mkt.deliverContractStage(cid, s.id, B_MEMBER, ORG_B);
        // Finances off on the buying org: the Received writes no line, so only its stock movement can say it landed late.
        const a = h.db.tables.organizations.find((o) => o.id === ORG_A)!;
        a.features = { ...(a.features as object), finances: { enabled: false } };
        invalidateFeatureCache(ORG_A);
        const receiveSql = h.db.rpcHandlers.marketplace_receive_stage;
        const reverseSql = h.db.rpcHandlers.marketplace_reverse_stage;
        let openGate!: () => void;
        const gate = new Promise<void>((r) => { openGate = r; });
        let receiveLanded!: () => void;
        const landed = new Promise<void>((r) => { receiveLanded = r; });
        let started = false;
        // Holder 1's Received passes the "not unwinding" read, then its SQL waits; holder 2 cancels from delivered, its
        // reversal finds nothing, and holder 1's restock commits before holder 2 stamps the stage.
        h.db.rpcHandlers.marketplace_receive_stage = ((args: Row) => (async () => {
            started = true;
            await gate;
            const moved = receiveSql(args);
            receiveLanded();
            return moved;
        })()) as unknown as typeof receiveSql;
        h.db.rpcHandlers.marketplace_reverse_stage = ((args: Row) => (async () => {
            const out = reverseSql(args);
            openGate();
            await landed;
            return out;
        })()) as unknown as typeof reverseSql;
        const receiving = mkt.receiveContractStage(cid, s.id, A_HOLDER_1, ORG_A);
        while (!started) await new Promise((r) => setTimeout(r, 0));
        const cancelled = await mkt.cancelMarketplaceContract(cid, A_HOLDER_2, ORG_A, REASON);
        expect(cancelled.stages).toEqual([{ stageId: s.id, state: 'unwound' }]);
        expect((await receiving).money).toEqual({ state: 'finances_off', words: expect.any(String) });
        h.db.rpcHandlers.marketplace_reverse_stage = reverseSql;
        // The late restock is answered once, by the Received itself; the bay is back to ten and the stage stays stamped.
        expect(movesOf(cid).map((m) => [m.delta, m.reason])).toEqual([[2, 'restock'], [-2, 'loss']]);
        expect(onHand(STOCK_A)).toBe(10);
        expect(stages(cid)[0].unwound_at).toBeTruthy();
        expect(ledger()).toEqual([]);
        heldTheRules(cid);
    });

    it('a Retry whose line lands after a cancel from delivered: the late line is taken back by the Retry itself', async () => {
        const cid = await agreed(L_ORG, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 1 });
        const [s] = stages(cid);
        const account = h.db.tables.treasury_accounts.find((a) => a.id === ACCOUNT_A)!;
        account.is_active = false;
        expect((await mkt.deliverContractStage(cid, s.id, A_HOLDER_1, ORG_A)).money.state).toBe('not_written');
        account.is_active = true;
        // The cancel (CAS, the stage's stock taken back, no line to answer yet, stamped) lands just before the line's insert.
        const guard = h.db.insertGuards.treasury_ledger_entries;
        h.db.insertGuards.treasury_ledger_entries = (row, store) => {
            h.db.insertGuards.treasury_ledger_entries = guard;
            Object.assign(contract(cid), { status: 'cancelled', cancel_reason: REASON });
            h.db.rpcHandlers.marketplace_reverse_stage({ p_org: ORG_A, p_contract: cid, p_stage: s.id, p_actor: A_HOLDER_2, p_reason: `Contract cancelled · ${contractRef(cid)}` });
            stages(cid)[0].unwound_at = new Date().toISOString();
            return guard(row, store);
        };
        expect((await mkt.retryStageMoney(cid, Number(s.id), A_HOLDER_1, ORG_A)).state).toBe('written');
        expect(lineOf(cid, s.id)).toEqual([expect.objectContaining({ status: 'rejected', notes: expect.stringContaining(`Contract cancelled · ${contractRef(cid)}`) })]);
        expect(reversalsOf(cid)).toHaveLength(1);
        heldTheRules(cid);
    });
});
