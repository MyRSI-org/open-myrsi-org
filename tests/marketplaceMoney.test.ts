import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// =============================================================================
// The Marketplace's money
// =============================================================================
// Exactly the four rows of the table, through ONE call site (lib/db/marketplace/money.ts → postLedgerEntry, the REAL
// spine): member to member writes nothing; the org sells: a receivable per stage at its delivery (cargo sale for goods,
// contract for a service); the org buys from its own member: a pending withdrawal at the delivery; the org buys across
// orgs: a pending withdrawal per stage at its OWN Received. Source `marketplace`, source id contract:<uuid>:stage:<id>,
// notes the contract's reference only, never confirmed. Finances off writes nothing and says so; a line that fails
// after the stock moved leaves the stage delivered, says "Payment line not written", and the org side's Retry posts it
// once. The real writers run on the row-store fake; 036's stage functions and the ledger's source indexes stand in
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
const { contractRef, FINANCES_OFF_WORDS, LINE_NOT_WRITTEN_WORDS, MARKETPLACE_WORDS } = await import('../lib/marketplace');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_HOLDER_2, A_MEMBER, A_NAMED_ADMIN, A_CLIENT, B_MEMBER, B_HOLDER, ACCOUNT_A, ACCOUNT_B } = W;
const { L_ORG_SVC, L_ORG_WANT, L_MEMBER_A } = K;

const ONE_404 = { clientCode: 'RECORD_GONE', httpStatus: 404 };
const stages = (cid: string) => K.stagesOf(h.db, cid);
const ledger = (org?: string) => K.ledgerOf(h.db, org);
const contract = (cid: string) => h.db.tables.marketplace_contracts.find((c) => c.id === cid)!;
const orgOf = (id: string) => h.db.tables.organizations.find((o) => o.id === id)!;
const financesOff = (id: string) => {
    orgOf(id).features = { ...(orgOf(id).features as object), finances: { enabled: false } };
    invalidateFeatureCache(id);
};

beforeEach(() => {
    h.db.reset();
    K.seedK2World(h.db);
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

/** Propose and accept: the contract's id. */
async function agreed(listingId: string, by: [number, string], acceptBy: [number, string], extra: Record<string, unknown> = {}): Promise<string> {
    const c = await mkt.proposeMarketplaceContract({ listingId, ...extra }, by[0], by[1]);
    await mkt.acceptMarketplaceContract(c.id, acceptBy[0], acceptBy[1]);
    return c.id;
}

describe('the org sells: a receivable on its own account at each stage\'s delivery', () => {
    it('three stages, three receivables as each is delivered, by any holder; the pair, the reference, never confirmed', async () => {
        const cid = await agreed(L_ORG, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], {
            quantity: 6, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }, { quantity: 3, amountUec: 300 }],
        });
        const [s1, s2, s3] = stages(cid);
        const first = await mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A);
        expect(first.money.state).toBe('written');
        expect(ledger()).toHaveLength(1);
        await mkt.deliverContractStage(cid, s2.id, A_HOLDER_2, ORG_A);
        expect(ledger()).toHaveLength(2);
        const last = await mkt.deliverContractStage(cid, s3.id, A_HOLDER_1, ORG_A);
        expect(last.status).toBe('delivered');
        expect(ledger(ORG_A).map((e) => [e.amount, e.source_id])).toEqual([
            [100, `contract:${cid}:stage:${s1.id}`], [200, `contract:${cid}:stage:${s2.id}`], [300, `contract:${cid}:stage:${s3.id}`],
        ]);
        for (const e of ledger()) {
            expect(e).toMatchObject({
                organization_id: ORG_A, account_id: ACCOUNT_A, entry_type: 'deposit', status: 'receivable', category: 'cargo_sale',
                source: 'marketplace', notes: contractRef(cid), counterparty_user_id: null, counterparty_text: 'Bravo Haulage',
            });
        }
        expect(ledger(ORG_B)).toEqual([]);
    });

    it('a service the org sells is a contract line', async () => {
        const cid = await agreed(L_ORG_SVC, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A]);
        const [s] = stages(cid);
        await mkt.deliverContractStage(cid, s.id, A_HOLDER_2, ORG_A);
        expect(ledger()).toEqual([expect.objectContaining({ organization_id: ORG_A, amount: 900, status: 'receivable', category: 'contract' })]);
    });

    it('sold to a member of the org, the buyer member is named, never as text', async () => {
        const cid = await agreed(L_ORG, [A_MEMBER, ORG_A], [A_HOLDER_1, ORG_A], { quantity: 2 });
        await deliverNext(cid, A_HOLDER_2, ORG_A);
        expect(ledger()).toEqual([expect.objectContaining({ amount: 200, counterparty_user_id: A_MEMBER, counterparty_text: null })]);
    });
});

describe('member to member: nothing, ever', () => {
    it('delivery and receipt write no line', async () => {
        const cid = await agreed(L_MEMBER_A, [A_NAMED_ADMIN, ORG_A], [A_MEMBER, ORG_A], { quantity: 2 });
        const done = await deliverNext(cid, A_MEMBER, ORG_A);
        expect(done.money).toEqual({ state: 'none', why: 'member_to_member' });
        await mkt.confirmContractReceived(cid, A_NAMED_ADMIN, ORG_A);
        expect(contract(cid).status).toBe('completed');
        expect(ledger()).toEqual([]);
    });
});

describe('the org buys from its own member: a pending withdrawal at the delivery', () => {
    it('Kit & supply on the org\'s account, the member seller named; the desk is told', async () => {
        const cid = await agreed(L_ORG_WANT, [A_MEMBER, ORG_A], [A_HOLDER_1, ORG_A], { quantity: 2 });
        const done = await deliverNext(cid, A_MEMBER, ORG_A);
        expect(done.money.state).toBe('written');
        expect(ledger()).toEqual([expect.objectContaining({
            organization_id: ORG_A, account_id: ACCOUNT_A, entry_type: 'withdrawal', amount: -100, status: 'pending',
            category: 'kit_supply', counterparty_user_id: A_MEMBER, notes: contractRef(cid),
        })]);
        // Its receipt writes nothing more: the delivery wrote the line.
        await mkt.confirmContractReceived(cid, A_HOLDER_2, ORG_A);
        expect(ledger()).toHaveLength(1);
    });
});

describe('the org buys across orgs: our ledger only, one line per received stage', () => {
    it('the foreign seller\'s delivery writes no line anywhere; each of our Received writes ours', async () => {
        const cid = await agreed(L_ORG_WANT, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 4, stages: [{ quantity: 1, amountUec: 50 }, { quantity: 3, amountUec: 150 }] });
        const [s1, s2] = stages(cid);
        const d1 = await mkt.deliverContractStage(cid, s1.id, B_MEMBER, ORG_B);
        await mkt.deliverContractStage(cid, s2.id, B_MEMBER, ORG_B);
        expect(d1.money).toEqual({ state: 'none', why: 'not_at_this_moment' });
        expect(ledger()).toEqual([]);
        const r1 = await mkt.receiveContractStage(cid, s1.id, A_HOLDER_2, ORG_A);
        expect(r1.money.state).toBe('written');
        expect(ledger()).toEqual([expect.objectContaining({
            organization_id: ORG_A, account_id: ACCOUNT_A, amount: -50, status: 'pending', category: 'kit_supply',
            source_id: `contract:${cid}:stage:${s1.id}`, counterparty_user_id: null, counterparty_text: 'Bravo Haulage',
        })]);
        // confirm receives the stage not yet received, with its own line, answers that stage's money, then completes.
        const confirmed = await mkt.confirmContractReceived(cid, A_HOLDER_1, ORG_A);
        expect(confirmed).toEqual({ stages: [{ stageId: s2.id, money: { state: 'written', entryId: expect.any(String) } }] });
        expect(ledger(ORG_A).map((e) => e.amount)).toEqual([-50, -150]);
        expect(ledger(ORG_B)).toEqual([]);
        expect(contract(cid).status).toBe('completed');
    });

    it('an org buying from another org: the seller org\'s receivable at delivery, the buyer org\'s withdrawal at its Received', async () => {
        const cid = await agreed(L_ORG, [B_HOLDER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 1, asOrg: true });
        const [s] = stages(cid);
        await mkt.deliverContractStage(cid, s.id, A_HOLDER_2, ORG_A);
        expect(ledger(ORG_B)).toEqual([]);
        await mkt.receiveContractStage(cid, s.id, B_HOLDER, ORG_B);
        expect(ledger(ORG_A)).toEqual([expect.objectContaining({ amount: 100, status: 'receivable', counterparty_text: 'Bravo Haulage' })]);
        expect(ledger(ORG_B)).toEqual([expect.objectContaining({ account_id: ACCOUNT_B, amount: -100, status: 'pending', category: 'kit_supply', counterparty_text: 'Alpha Freight' })]);
    });

    it('only the buying org marks a stage Received: a member buyer and the seller side are refused, nothing written', async () => {
        const sale = await agreed(L_ORG, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 1 });
        const [s] = stages(sale);
        await mkt.deliverContractStage(sale, s.id, A_HOLDER_1, ORG_A);
        const before = ledger().length;
        await expect(mkt.receiveContractStage(sale, s.id, B_MEMBER, ORG_B)).rejects.toMatchObject({ auditEvent: 'authz.ownership.denied' });
        await expect(mkt.receiveContractStage(sale, s.id, A_HOLDER_1, ORG_A)).rejects.toMatchObject({ auditEvent: 'authz.ownership.denied' });
        expect(ledger()).toHaveLength(before);
        expect(s.received_at ?? null).toBeNull();
        // An org buying from its own member: the delivery brought it in and wrote the line; it confirms the trade instead.
        const inOrg = await agreed(L_ORG_WANT, [A_MEMBER, ORG_A], [A_HOLDER_1, ORG_A], { quantity: 1 });
        const [t] = stages(inOrg);
        await mkt.deliverContractStage(inOrg, t.id, A_MEMBER, ORG_A);
        await expect(mkt.receiveContractStage(inOrg, t.id, A_HOLDER_2, ORG_A)).rejects.toMatchObject({ auditEvent: 'authz.ownership.denied' });
        expect(t.received_at ?? null).toBeNull();
    });
});

describe('never confirmed, and the stage carries the money\'s state', () => {
    it('no Marketplace line is ever confirmed, whatever moved', async () => {
        const a = await agreed(L_ORG, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 2 });
        await deliverNext(a, A_HOLDER_1, ORG_A);
        const b = await agreed(L_ORG_WANT, [A_MEMBER, ORG_A], [A_HOLDER_1, ORG_A], { quantity: 1 });
        await deliverNext(b, A_MEMBER, ORG_A);
        expect(ledger().length).toBe(2);
        for (const e of ledger()) expect(['receivable', 'pending']).toContain(e.status);
    });

    it('confirming with Finances off receives every stage and says so per stage', async () => {
        const cid = await agreed(L_ORG_WANT, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 3, stages: [{ quantity: 1, amountUec: 50 }, { quantity: 2, amountUec: 100 }] });
        const [s1, s2] = stages(cid);
        await mkt.deliverContractStage(cid, s1.id, B_MEMBER, ORG_B);
        await mkt.deliverContractStage(cid, s2.id, B_MEMBER, ORG_B);
        financesOff(ORG_A);
        expect(await mkt.confirmContractReceived(cid, A_HOLDER_1, ORG_A)).toEqual({ stages: [
            { stageId: s1.id, money: { state: 'finances_off', words: FINANCES_OFF_WORDS } },
            { stageId: s2.id, money: { state: 'finances_off', words: FINANCES_OFF_WORDS } },
        ] });
        expect(stages(cid).every((s) => !!s.received_at)).toBe(true);
        expect(contract(cid).status).toBe('completed');
        expect(ledger()).toEqual([]);
    });

    it('confirming when a stage\'s line fails receives it and answers "Payment line not written" for that stage', async () => {
        const other = await agreed(L_ORG_WANT, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 1 });
        const [o] = stages(other);
        await mkt.deliverContractStage(other, o.id, B_MEMBER, ORG_B);
        h.db.tables.treasury_accounts.find((a) => a.id === ACCOUNT_A)!.is_active = false;
        expect(await mkt.confirmContractReceived(other, A_HOLDER_2, ORG_A)).toEqual({ stages: [
            { stageId: o.id, money: { state: 'not_written', words: LINE_NOT_WRITTEN_WORDS } },
        ] });
        expect(contract(other).status).toBe('completed');
        expect(ledger()).toEqual([]);
    });

    it('Finances off: the stage is delivered, nothing is written, and it says so', async () => {
        const cid = await agreed(L_ORG, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 1 });
        financesOff(ORG_A);
        const done = await deliverNext(cid, A_HOLDER_1, ORG_A);
        expect(done.money).toEqual({ state: 'finances_off', words: FINANCES_OFF_WORDS });
        expect(stages(cid)[0].delivered_at).toBeTruthy();
        expect(ledger()).toEqual([]);
    });
});

describe('a line that fails after the stock moved, and the org side\'s Retry', () => {
    async function failedLine(): Promise<{ cid: string; stageId: number }> {
        const cid = await agreed(L_ORG_WANT, [A_MEMBER, ORG_A], [A_HOLDER_1, ORG_A], { quantity: 2 });
        h.db.tables.treasury_accounts.find((a) => a.id === ACCOUNT_A)!.is_active = false;
        const done = await deliverNext(cid, A_MEMBER, ORG_A);
        expect(done.money).toEqual({ state: 'not_written', words: LINE_NOT_WRITTEN_WORDS });
        expect(stages(cid)[0].delivered_at).toBeTruthy();
        expect(contract(cid).status).toBe('delivered');
        expect(ledger()).toEqual([]);
        h.db.tables.treasury_accounts.find((a) => a.id === ACCOUNT_A)!.is_active = true;
        return { cid, stageId: Number(stages(cid)[0].id) };
    }

    it('Retry posts the line once; a second Retry writes nothing', async () => {
        const { cid, stageId } = await failedLine();
        expect((await mkt.retryStageMoney(cid, stageId, A_HOLDER_2, ORG_A)).state).toBe('written');
        expect((await mkt.retryStageMoney(cid, stageId, A_HOLDER_1, ORG_A)).state).toBe('exists');
        expect(ledger()).toEqual([expect.objectContaining({ amount: -100, status: 'pending', source_id: `contract:${cid}:stage:${stageId}` })]);
    });

    it('once the desk rejected the line, a Retry still writes nothing: it posts once', async () => {
        const { cid, stageId } = await failedLine();
        await mkt.retryStageMoney(cid, stageId, A_HOLDER_2, ORG_A);
        ledger()[0].status = 'rejected';
        expect((await mkt.retryStageMoney(cid, stageId, A_HOLDER_2, ORG_A)).state).toBe('exists');
        expect(ledger()).toHaveLength(1);
    });

    it('two Retries at once write one line (the source index answers the loser)', async () => {
        const { cid, stageId } = await failedLine();
        const both = await Promise.all([mkt.retryStageMoney(cid, stageId, A_HOLDER_1, ORG_A), mkt.retryStageMoney(cid, stageId, A_HOLDER_2, ORG_A)]);
        expect(both.map((r) => r.state).sort()).toEqual(['exists', 'written']);
        expect(ledger()).toHaveLength(1);
    });

    it('after a cancel unwound the stage, a Retry is MONEY_UNWOUND and writes nothing (the withdrawn line freed its pair)', async () => {
        const cid = await agreed(L_ORG, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 1 });
        const [s] = stages(cid);
        await mkt.deliverContractStage(cid, s.id, A_HOLDER_1, ORG_A);
        const out = await mkt.cancelMarketplaceContract(cid, A_HOLDER_2, ORG_A, 'The cargo was the wrong grade');
        expect(out.stages).toEqual([{ stageId: s.id, state: 'unwound' }]);
        const before = JSON.stringify(ledger());
        await expect(mkt.retryStageMoney(cid, Number(s.id), A_HOLDER_1, ORG_A)).rejects.toMatchObject({ clientCode: 'MONEY_UNWOUND', httpStatus: 409 });
        expect(JSON.stringify(ledger())).toBe(before);
        expect(ledger()).toEqual([expect.objectContaining({ status: 'rejected', source_id: `contract:${cid}:stage:${s.id}` })]);
    });

    it('the member side is refused in words; a contract cancelled from delivered and an unwound stage are MONEY_UNWOUND; nothing written', async () => {
        const { cid, stageId } = await failedLine();
        await expect(mkt.retryStageMoney(cid, stageId, A_MEMBER, ORG_A)).rejects.toMatchObject({ clientCode: 'NOT_FOR_ORG', httpStatus: 403 });
        stages(cid)[0].unwound_at = new Date().toISOString();
        await expect(mkt.retryStageMoney(cid, stageId, A_HOLDER_1, ORG_A)).rejects.toMatchObject({ clientCode: 'MONEY_UNWOUND', message: MARKETPLACE_WORDS.MONEY_UNWOUND.words });
        stages(cid)[0].unwound_at = null;
        contract(cid).status = 'cancelled';
        await expect(mkt.retryStageMoney(cid, stageId, A_HOLDER_1, ORG_A)).rejects.toMatchObject({ clientCode: 'MONEY_UNWOUND' });
        expect(ledger()).toEqual([]);
    });

    it('a stage not yet delivered has no line to write; Finances off at the Retry writes nothing and says so', async () => {
        const cid = await agreed(L_ORG, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 2, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 1, amountUec: 100 }] });
        const [s1, s2] = stages(cid);
        await expect(mkt.retryStageMoney(cid, Number(s2.id), A_HOLDER_1, ORG_A)).rejects.toMatchObject({ clientCode: 'NO_LINE_TO_WRITE' });
        financesOff(ORG_A);
        await mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A);
        expect(await mkt.retryStageMoney(cid, Number(s1.id), A_HOLDER_1, ORG_A)).toEqual({ state: 'finances_off', words: FINANCES_OFF_WORDS });
        expect(ledger()).toEqual([]);
    });

    it('the system Client role, a custom grant of sell_as_org notwithstanding, and another org\'s holder get the ONE 404', async () => {
        const { cid, stageId } = await failedLine();
        await expect(mkt.retryStageMoney(cid, stageId, A_CLIENT, ORG_A)).rejects.toMatchObject(ONE_404);
        await expect(mkt.retryStageMoney(cid, stageId, B_HOLDER, ORG_B)).rejects.toMatchObject(ONE_404);
        expect(ledger()).toEqual([]);
    });
});
