import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// =============================================================================
// stages
// =============================================================================
// propose_contract splits every trade into stages, goods and services alike: none given is one stage, at most 12, the
// sums equal to the quantity and the total or STAGES_DONT_ADD_UP, and they freeze there: nothing writes a stage after.
// A stage is delivered (the seller side, one at a time) and received (the buyer side), never ticked or removed
// (STAGES_ARE_DELIVERED). 036's reserved figure counts the undelivered stage quantity, so it nets each delivered stage.
// propose also offers for the proposer's org (asOrg: the side rule, org selling on, one of its accounts) and writes the
// message as the thread's first line. The real writers run on the row-store fake (tests/fixtures/marketplaceK2World.ts).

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
const { ONE_STAGE_TITLE, MARKETPLACE_WORDS } = await import('../lib/marketplace');
const { SecurityDenial } = await import('../lib/errors');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_HOLDER_2, A_MEMBER, A_NAMED_ADMIN, A_CLIENT, B_MEMBER, B_HOLDER, ACCOUNT_A, ACCOUNT_A_ARCHIVED, ACCOUNT_B } = W;
const { L_ORG_SVC, L_MEMBER_A, STOCK_A } = K;

const stages = (cid: string) => K.stagesOf(h.db, cid);
const contracts = () => h.db.tables.marketplace_contracts;
const contract = (cid: string) => contracts().find((c) => c.id === cid)!;
const milestoneWrites = () => h.db.written('marketplace_contract_milestones');
const orgOf = (id: string) => h.db.tables.organizations.find((o) => o.id === id)!;
const sellingOff = (id: string) => {
    const f = orgOf(id).features as { marketplace: Record<string, unknown> };
    orgOf(id).features = { ...f, marketplace: { ...f.marketplace, org_selling: false } };
    invalidateFeatureCache(id);
};
const refusal = (code: keyof typeof MARKETPLACE_WORDS) =>
    ({ clientCode: code, httpStatus: MARKETPLACE_WORDS[code].status, message: MARKETPLACE_WORDS[code].words });

beforeEach(() => {
    h.db.reset();
    K.seedK2World(h.db);
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

const propose = (listingId: string, extra: Record<string, unknown>, by = B_MEMBER, org = ORG_B) =>
    mkt.proposeMarketplaceContract({ listingId, ...extra }, by, org);

function reservedByStages(stockId: number): number {
    return contracts()
        .filter((c) => c.warehouse_stock_id === stockId && ['accepted', 'in_progress'].includes(String(c.status))
            && h.db.tables.marketplace_listings.find((l) => l.id === c.listing_id)?.listing_type === 'sell')
        .flatMap((c) => stages(String(c.id)))
        .filter((s) => s.quantity != null && !s.delivered_at)
        .reduce((n, s) => n + Number(s.quantity), 0);
}

describe('the plan, written at propose', () => {
    it('none given: one stage for the whole trade, its quantity and total (goods)', async () => {
        const c = await propose(L_ORG, { quantity: 3 });
        expect(stages(c.id)).toEqual([expect.objectContaining({ title: ONE_STAGE_TITLE, quantity: 3, amount_uec: 300, sort_order: 0 })]);
    });

    it('none given on a service: one stage, no quantity, its price', async () => {
        const c = await propose(L_ORG_SVC, {});
        expect(stages(c.id)).toEqual([expect.objectContaining({ title: ONE_STAGE_TITLE, quantity: null, amount_uec: 900 })]);
    });

    it('given: in order, after the plain milestones, a blank title named by its place', async () => {
        const c = await propose(L_ORG_SVC, {
            milestones: [{ title: 'Brief' }],
            stages: [{ title: 'Outbound', amountUec: 300 }, { amountUec: 600 }],
        });
        expect(stages(c.id).map((s) => [s.title, s.sort_order, s.quantity, s.amount_uec])).toEqual([['Outbound', 1, null, 300], ['Stage 2', 2, null, 600]]);
        expect(h.db.tables.marketplace_contract_milestones.filter((m) => m.contract_id === c.id && m.quantity == null && m.amount_uec == null).map((m) => m.title)).toEqual(['Brief']);
    });

    it.each([
        ['quantities short of the trade', { quantity: 3, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 1, amountUec: 200 }] }],
        ['amounts short of the total', { quantity: 3, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 100 }] }],
        ['a stage with neither a load nor money', { quantity: 3, stages: [{ quantity: 3, amountUec: 300 }, {}] }],
        ['not a list', { quantity: 3, stages: { quantity: 3 } }],
        ['an entry that is not a stage', { quantity: 3, stages: ['all of it'] }],
    ])('%s: STAGES_DONT_ADD_UP, nothing written', async (_name, extra) => {
        await expect(propose(L_ORG, extra)).rejects.toMatchObject(refusal('STAGES_DONT_ADD_UP'));
        expect(contracts()).toEqual([]);
        expect(milestoneWrites()).toEqual([]);
    });

    it('more than 12: TOO_MANY_STAGES, nothing written', async () => {
        const thirteen = Array.from({ length: 13 }, () => ({ quantity: 1, amountUec: 100 }));
        h.db.tables.marketplace_listings.find((l) => l.id === L_ORG)!.quantity = 20;
        await expect(propose(L_ORG, { quantity: 13, stages: thirteen })).rejects.toMatchObject(refusal('TOO_MANY_STAGES'));
        expect(contracts()).toEqual([]);
    });
});

describe('frozen at propose: delivered and received, never ticked, removed or rewritten', () => {
    it('no writer touches a stage row after propose; the stage functions stamp it', async () => {
        const c = await propose(L_ORG, { quantity: 3, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }] });
        const atPropose = milestoneWrites().length;
        await mkt.acceptMarketplaceContract(c.id, A_HOLDER_1, ORG_A);
        await deliverNext(c.id, A_HOLDER_1, ORG_A);
        await deliverNext(c.id, A_HOLDER_2, ORG_A);
        await mkt.confirmContractReceived(c.id, B_MEMBER, ORG_B);
        expect(milestoneWrites()).toHaveLength(atPropose);
        expect(stages(c.id).map((s) => [s.quantity, s.amount_uec, !!s.delivered_at, !!s.received_at])).toEqual([[1, 100, true, true], [2, 200, true, true]]);
    });

    it('toggle_milestone and delete_milestone refuse a stage in words; the stage stands', async () => {
        const c = await propose(L_ORG, { quantity: 2 });
        await mkt.acceptMarketplaceContract(c.id, A_HOLDER_1, ORG_A);
        const [s] = stages(c.id);
        await expect(mkt.toggleContractMilestone(Number(s.id), c.id, A_HOLDER_1, ORG_A)).rejects.toMatchObject(refusal('STAGES_ARE_DELIVERED'));
        await expect(mkt.deleteContractMilestone(Number(s.id), c.id, B_MEMBER, ORG_B)).rejects.toMatchObject(refusal('STAGES_ARE_DELIVERED'));
        expect(stages(c.id)).toHaveLength(1);
        expect(s.completed_at ?? null).toBeNull();
    });
});

describe('delivered one stage at a time', () => {
    // v15's mark_delivered (the next stage) is retired; deliver_stage names the stage.
    it('deliver_stage delivers one stage at a time; the contract goes in progress, then delivered; a stage once only', async () => {
        const c = await propose(L_ORG, { quantity: 3, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }] });
        await mkt.acceptMarketplaceContract(c.id, A_HOLDER_1, ORG_A);
        const [s1, s2] = stages(c.id);
        expect((await mkt.deliverContractStage(c.id, s1.id, A_HOLDER_1, ORG_A)).stageId).toBe(s1.id);
        expect(contract(c.id).status).toBe('in_progress');
        expect(s2.delivered_at ?? null).toBeNull();
        expect((await mkt.deliverContractStage(c.id, s2.id, A_HOLDER_1, ORG_A)).stageId).toBe(s2.id);
        expect(contract(c.id).status).toBe('delivered');
        await expect(mkt.deliverContractStage(c.id, s2.id, A_HOLDER_1, ORG_A)).rejects.toThrow();
    });

    it('a stage delivered twice is refused in words; another contract\'s stage is the ONE 404; the buyer cannot deliver', async () => {
        const c = await propose(L_ORG, { quantity: 2, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 1, amountUec: 100 }] });
        const other = await propose(L_ORG_SVC, {});
        await mkt.acceptMarketplaceContract(c.id, A_HOLDER_1, ORG_A);
        const [s] = stages(c.id);
        await mkt.deliverContractStage(c.id, s.id, A_HOLDER_1, ORG_A);
        await expect(mkt.deliverContractStage(c.id, s.id, A_HOLDER_2, ORG_A)).rejects.toMatchObject(refusal('STAGE_ALREADY_DELIVERED'));
        await expect(mkt.deliverContractStage(c.id, stages(other.id)[0].id, A_HOLDER_1, ORG_A)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        await expect(mkt.deliverContractStage(c.id, s.id, B_MEMBER, ORG_B)).rejects.toMatchObject({ auditEvent: 'authz.ownership.denied' });
    });

    it('the system Client role, a custom grant of sell_as_org notwithstanding, neither delivers nor receives for the org: the ONE 404', async () => {
        const sale = await propose(L_ORG, { quantity: 1 });
        await mkt.acceptMarketplaceContract(sale.id, A_HOLDER_1, ORG_A);
        const buy = await propose(L_ORG, { quantity: 1, asOrg: true }, B_HOLDER, ORG_B);
        await mkt.acceptMarketplaceContract(buy.id, A_HOLDER_1, ORG_A);
        await expect(mkt.deliverContractStage(sale.id, stages(sale.id)[0].id, A_CLIENT, ORG_A)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        await mkt.deliverContractStage(buy.id, stages(buy.id)[0].id, A_HOLDER_1, ORG_A);
        h.db.tables.users.push({ id: 23, organization_id: ORG_B, role_id: 201, deleted_at: null, name: 'User 23' });
        h.db.tables.role_permissions.push({ role_id: 201, permission_id: 900, permission: { name: 'marketplace:sell_as_org' } });
        await expect(mkt.receiveContractStage(buy.id, stages(buy.id)[0].id, 23, ORG_B)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        expect(h.db.rpcCalls.map((c) => c.args.p_actor)).toEqual([A_HOLDER_1]);
    });

    it('confirm_received receives every delivered stage not yet received, then completes', async () => {
        const c = await propose(L_ORG, { quantity: 2, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 1, amountUec: 100 }] });
        await mkt.acceptMarketplaceContract(c.id, A_HOLDER_1, ORG_A);
        await deliverNext(c.id, A_HOLDER_1, ORG_A);
        await expect(mkt.confirmContractReceived(c.id, B_MEMBER, ORG_B)).rejects.toMatchObject({ clientCode: 'NOT_AWAITING_RECEIPT', httpStatus: 409 });
        await deliverNext(c.id, A_HOLDER_1, ORG_A);
        await mkt.confirmContractReceived(c.id, B_MEMBER, ORG_B);
        expect(stages(c.id).every((s) => !!s.received_at)).toBe(true);
        expect(contract(c.id).status).toBe('completed');
        expect(h.db.tables.marketplace_contract_acts.filter((a) => a.contract_id === c.id).map((a) => a.act))
            .toEqual(['proposed', 'accepted', 'stage_delivered', 'stage_delivered', 'stage_received', 'stage_received', 'received']);
    });
});

describe('whoever delivers or receives is a member at the act', () => {
    const stagesSql = async () => import('../lib/db/marketplace/stages');
    const actor = (id: number) => h.db.tables.users.find((u) => u.id === id)!;

    it.each([
        ['deliver', 'delivered_at', (sql: Awaited<ReturnType<typeof stagesSql>>, cid: string, sid: number) => sql.deliverStageInSql(ORG_A, cid, sid, A_HOLDER_1), A_HOLDER_1],
        ['receive', 'received_at', (sql: Awaited<ReturnType<typeof stagesSql>>, cid: string, sid: number) => sql.receiveStageInSql(ORG_B, cid, sid, B_MEMBER), B_MEMBER],
    ] as const)('%s: somebody removed since is the ONE 404, and nothing moves; a read that failed moves nothing', async (act, stamp, run, who) => {
        const c = await propose(L_ORG, { quantity: 1 });
        await mkt.acceptMarketplaceContract(c.id, A_HOLDER_2, ORG_A);
        if (act === 'receive') await deliverNext(c.id, A_HOLDER_2, ORG_A);
        const sid = Number(stages(c.id)[0].id);
        const sql = await stagesSql();
        actor(who).deleted_at = '2026-11-25T00:00:00.000Z';
        await expect(run(sql, c.id, sid)).rejects.toMatchObject({ httpStatus: 404 });
        expect(stages(c.id)[0][stamp] ?? null).toBeNull();
        actor(who).deleted_at = null;
        await run(sql, c.id, sid);
        expect(stages(c.id)[0][stamp]).toBeTruthy();
    });
});

describe("a stock line that would hold more than one line may (075's stock_line_full)", () => {
    it.each(['marketplace_deliver_stage', 'marketplace_receive_stage'] as const)('%s refused by the database: the member reads the words', async (fn) => {
        const c = await propose(L_ORG, { quantity: 1 });
        await mkt.acceptMarketplaceContract(c.id, A_HOLDER_2, ORG_A);
        const sid = Number(stages(c.id)[0].id);
        h.db.rpcHandlers[fn] = () => ({ data: null, error: { code: 'P0001', message: 'stock_line_full', details: null, hint: null } });
        const sql = await import('../lib/db/marketplace/stages');
        const run = fn === 'marketplace_deliver_stage' ? sql.deliverStageInSql(ORG_A, c.id, sid, A_HOLDER_1) : sql.receiveStageInSql(ORG_B, c.id, sid, B_MEMBER);
        await expect(run).rejects.toMatchObject(refusal('STOCK_LINE_FULL'));
    });
});

describe("a stock line's place archived under an open trade (066's place_archived)", () => {
    it.each(['marketplace_deliver_stage', 'marketplace_receive_stage'] as const)('%s refused by the database: the member reads the words', async (fn) => {
        const c = await propose(L_ORG, { quantity: 1 });
        await mkt.acceptMarketplaceContract(c.id, A_HOLDER_2, ORG_A);
        const sid = Number(stages(c.id)[0].id);
        h.db.rpcHandlers[fn] = () => ({ data: null, error: { code: 'P0001', message: 'place_archived', details: null, hint: null } });
        const sql = await import('../lib/db/marketplace/stages');
        const run = fn === 'marketplace_deliver_stage' ? sql.deliverStageInSql(ORG_A, c.id, sid, A_HOLDER_1) : sql.receiveStageInSql(ORG_B, c.id, sid, B_MEMBER);
        await expect(run).rejects.toMatchObject(refusal('PLACE_ARCHIVED'));
    });
});

describe('reserved nets delivered stages (036 v_warehouse_stock_with_qty)', () => {
    it('the held figure falls by each stage as it is delivered, to nothing', async () => {
        h.db.tables.marketplace_listings.find((l) => l.id === L_ORG)!.warehouse_stock_id = STOCK_A;
        h.db.tables.warehouse_movements.push({ id: 'seed', organization_id: ORG_A, stock_id: STOCK_A, delta: 10, reason: 'restock' });
        const c = await propose(L_ORG, { quantity: 6, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }, { quantity: 3, amountUec: 300 }] });
        await mkt.acceptMarketplaceContract(c.id, A_HOLDER_1, ORG_A);
        const held = [reservedByStages(STOCK_A)];
        for (let i = 0; i < 3; i++) {
            await deliverNext(c.id, A_HOLDER_1, ORG_A);
            held.push(reservedByStages(STOCK_A));
        }
        expect(held).toEqual([6, 5, 3, 0]);
    });
});

describe('an offer made for the proposer\'s org (asOrg), and its first line', () => {
    it('a holder offers for their org: the org is the side, no member, the account given or the default; the act says as the org', async () => {
        const c = await propose(L_ORG, { quantity: 1, asOrg: true }, B_HOLDER, ORG_B);
        expect(contract(c.id)).toMatchObject({ buyer_id: null, buyer_org_id: ORG_B, buyer_is_org: true, buyer_account_id: ACCOUNT_B, proposed_by_id: B_HOLDER });
        expect(h.db.tables.marketplace_contract_acts.find((a) => a.contract_id === c.id)).toMatchObject({ act: 'proposed', side: 'buyer', as_org: true, actor_id: B_HOLDER, organization_id: ORG_B });
        const mine = await propose(L_MEMBER_A, { quantity: 1, asOrg: true, accountId: ACCOUNT_A }, A_HOLDER_1, ORG_A);
        expect(contract(mine.id)).toMatchObject({ seller_id: A_MEMBER, seller_is_org: false, buyer_id: null, buyer_is_org: true, buyer_account_id: ACCOUNT_A });
    });

    it.each([
        ['a member without the permission', A_NAMED_ADMIN, ORG_A, {}, 'NOT_FOR_ORG'],
        ['the system Client role with a custom grant', A_CLIENT, ORG_A, {}, 'NOT_FOR_ORG'],
        ['an archived account', A_HOLDER_1, ORG_A, { accountId: ACCOUNT_A_ARCHIVED }, 'NEEDS_ACCOUNT'],
    ] as const)('%s: refused in words, nothing written', async (_n, who, org, extra, code) => {
        await expect(propose(L_MEMBER_A, { quantity: 1, asOrg: true, ...extra }, who, org)).rejects.toMatchObject(refusal(code));
        expect(contracts()).toEqual([]);
    });

    it('another org\'s account is a cross-org denial; the org with itself and org selling off are refused in words; nothing written', async () => {
        const e = await propose(L_MEMBER_A, { quantity: 1, asOrg: true, accountId: ACCOUNT_B }, A_HOLDER_1, ORG_A).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        await expect(propose(L_ORG, { quantity: 1, asOrg: true }, A_HOLDER_1, ORG_A)).rejects.toMatchObject(refusal('ORG_WITH_ITSELF'));
        sellingOff(ORG_B);
        await expect(propose(L_ORG, { quantity: 1, asOrg: true }, B_HOLDER, ORG_B)).rejects.toMatchObject(refusal('ORG_SELLING_OFF'));
        expect(contracts()).toEqual([]);
    });

    it('accept re-asks: the proposing org stopped selling as itself, so its offer cannot be accepted', async () => {
        const across = await propose(L_ORG, { quantity: 1, asOrg: true }, B_HOLDER, ORG_B);
        const inOrg = await propose(L_MEMBER_A, { quantity: 1, asOrg: true }, A_HOLDER_1, ORG_A);
        sellingOff(ORG_B);
        await expect(mkt.acceptMarketplaceContract(across.id, A_HOLDER_1, ORG_A)).rejects.toMatchObject(refusal('NO_LONGER_REACHES'));
        sellingOff(ORG_A);
        await expect(mkt.acceptMarketplaceContract(inOrg.id, A_MEMBER, ORG_A)).rejects.toMatchObject(refusal('ORG_SELLING_OFF'));
        expect(contract(across.id).status).toBe('proposed');
        expect(contract(inOrg.id).status).toBe('proposed');
    });

    it('the message is the thread\'s first line, in the proposer\'s org; blank writes none; past 2,000 is refused, nothing written', async () => {
        const c = await propose(L_ORG, { quantity: 1, message: '  Can collect at Port Olisar.  ' });
        expect(h.db.tables.marketplace_contract_messages).toEqual([expect.objectContaining({ contract_id: c.id, organization_id: ORG_B, author_id: B_MEMBER, body: 'Can collect at Port Olisar.' })]);
        await propose(L_ORG_SVC, { message: '   ' });
        expect(h.db.tables.marketplace_contract_messages).toHaveLength(1);
        const before = contracts().length;
        await expect(propose(L_ORG, { quantity: 1, message: 'x'.repeat(2001) }, A_MEMBER, ORG_A)).rejects.toMatchObject(refusal('MESSAGE_TOO_LONG'));
        expect(contracts()).toHaveLength(before);
    });
});
