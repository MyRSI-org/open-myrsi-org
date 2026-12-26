//   - C_X: A (the org) sells to B_MEMBER across orgs, in progress: stage 1 delivered (A's receivable on A's books, a claim
//     on it), stage 2 not yet; a plain milestone; the conversation's two halves (A_HOLDER_1 in A, B_MEMBER in B); three acts;
//     the buyer's rating.
//   - C_IN: A sells to its own member A_MEMBER, delivered (A's receivable).
//   - C_OO: A sells to B (both org sides), stage delivered and received: A's receivable on A's books, B's pending withdrawal
//     on B's (written later, so a read that forgot its org would pick B's).
//   - C_OFFER: B_MEMBER's offer to A, waiting on A (the oldest); C_OUR_OFFER: A's offer to B_MEMBER, waiting on him.
//   - C_PAIR: A_MEMBER sells to A_NAMED_ADMIN, member to member, completed. C_CLIENT: A sells to A's Client, accepted.
import { ORG_A, ORG_B, A_HOLDER_1, A_MEMBER, A_NAMED_ADMIN, A_CLIENT, B_MEMBER, ACCOUNT_A, ACCOUNT_B, L_ORG, type MarketplaceFakeDb, type Row } from './marketplaceFakeDb';
import { seedK7World } from './marketplaceK7World';

export const C_X = 'c0000000-0000-4000-8000-0000000000c1';
export const C_IN = 'c0000000-0000-4000-8000-0000000000c2';
export const C_OO = 'c0000000-0000-4000-8000-0000000000c3';
export const C_OFFER = 'c0000000-0000-4000-8000-0000000000c4';
export const C_OUR_OFFER = 'c0000000-0000-4000-8000-0000000000c5';
export const C_PAIR = 'c0000000-0000-4000-8000-0000000000c6';
export const C_CLIENT = 'c0000000-0000-4000-8000-0000000000c7';
export const C_MISSING = 'c0000000-0000-4000-8000-0000000000ff';

export const S_X1 = 9001;
export const S_X2 = 9002;
export const M_X_PLAIN = 9003;
export const S_IN = 9101;
export const S_OO = 9201;

export const sourceOf = (contractId: string, stageId: number): string => `contract:${contractId}:stage:${stageId}`;

/** A contract row with every column 036 holds. A sells to B_MEMBER unless told otherwise. */
export function contractRow(over: Row): Row {
    return {
        listing_id: L_ORG, listing_org_id: ORG_A,
        seller_id: null, seller_org_id: ORG_A, seller_is_org: true, seller_org_name: 'Alpha Freight', seller_account_id: ACCOUNT_A,
        buyer_id: B_MEMBER, buyer_org_id: ORG_B, buyer_is_org: false, buyer_org_name: 'Bravo Haulage', buyer_account_id: null,
        proposed_by_id: B_MEMBER, kind: 'item', title: 'Refined quantanium', quantity: 4, agreed_price_uec: 400,
        terms_note: 'Meet at the pad', status: 'in_progress', proposed_at: '2026-10-02T00:00:01Z', accepted_at: '2026-10-02T01:00:00Z',
        delivered_at: null, completed_at: null, cancelled_at: null, cancel_reason: null, blueprint_id: null, warehouse_stock_id: null,
        qm_inventory_id: null, desk_told_at: null, created_at: '2026-10-02T00:00:01Z', updated_at: '2026-10-02T02:00:00Z',
        ...over,
    };
}

const stage = (id: number, contractId: string, sort: number, over: Row = {}): Row => ({
    id, contract_id: contractId, sort_order: sort, title: `Stage ${sort + 1}`, description: null, quantity: 2, amount_uec: 200,
    delivered_at: null, received_at: null, unwound_at: null, completed_at: null, completed_by_id: null, created_at: '2026-10-02T00:00:01Z',
    ...over,
});

const line = (id: string, org: string, source: string, over: Row = {}): Row => ({
    id, organization_id: org, source: 'marketplace', source_id: source, status: 'receivable', related_entry_id: null,
    amount: 200, account_id: ACCOUNT_A, created_at: '2026-10-02T03:00:00Z', ...over,
});

export function seedContractWorld(db: MarketplaceFakeDb): void {
    seedK7World(db);
    const t = db.tables;
    t.marketplace_contracts = [
        // Newest first, as the keyset reads them (the row store does not order).
        contractRow({ id: C_OUR_OFFER, status: 'proposed', seller_id: B_MEMBER, seller_org_id: ORG_B, seller_is_org: false,
            buyer_id: null, buyer_org_id: ORG_A, buyer_is_org: true, buyer_account_id: ACCOUNT_A, proposed_by_id: A_HOLDER_1,
            listing_org_id: ORG_B, listing_id: null, quantity: 3, proposed_at: '2026-10-02T00:00:09Z', accepted_at: null }),
        contractRow({ id: C_CLIENT, status: 'accepted', buyer_id: A_CLIENT, buyer_org_id: ORG_A, proposed_at: '2026-10-02T00:00:08Z' }),
        contractRow({ id: C_PAIR, status: 'completed', seller_id: A_MEMBER, seller_is_org: false, buyer_id: A_NAMED_ADMIN, buyer_org_id: ORG_A,
            proposed_at: '2026-10-02T00:00:07Z', completed_at: '2026-10-03T00:00:00Z' }),
        contractRow({ id: C_OO, status: 'delivered', buyer_id: null, buyer_is_org: true, buyer_account_id: ACCOUNT_B, proposed_at: '2026-10-02T00:00:06Z' }),
        contractRow({ id: C_IN, status: 'delivered', buyer_id: A_MEMBER, buyer_org_id: ORG_A, buyer_org_name: 'Alpha Freight', proposed_at: '2026-10-02T00:00:05Z' }),
        contractRow({ id: C_X, cancel_reason: null }),
        contractRow({ id: C_OFFER, status: 'proposed', proposed_at: '2026-10-02T00:00:00Z', accepted_at: null }),
    ];
    t.marketplace_contract_milestones = [
        stage(S_X1, C_X, 0, { delivered_at: '2026-10-02T03:00:00Z' }),
        stage(S_X2, C_X, 1),
        stage(M_X_PLAIN, C_X, 2, { title: 'Check the cargo', description: 'Bring the manifest', quantity: null, amount_uec: null }),
        stage(S_IN, C_IN, 0, { amount_uec: 100, delivered_at: '2026-10-02T03:00:00Z' }),
        stage(S_OO, C_OO, 0, { amount_uec: 300, delivered_at: '2026-10-02T03:00:00Z', received_at: '2026-10-02T04:00:00Z' }),
    ];
    t.treasury_ledger_entries = [
        line('e-x1', ORG_A, sourceOf(C_X, S_X1)),
        line('e-x1-claim', ORG_A, sourceOf(C_X, S_X1), { status: 'pending', related_entry_id: 'e-x1', created_at: '2026-10-02T05:00:00Z' }),
        line('e-in', ORG_A, sourceOf(C_IN, S_IN), { amount: 100 }),
        line('e-oo-a', ORG_A, sourceOf(C_OO, S_OO), { amount: 300 }),
        line('e-oo-b', ORG_B, sourceOf(C_OO, S_OO), { amount: -300, status: 'pending', account_id: ACCOUNT_B, created_at: '2026-10-02T06:00:00Z' }),
    ];
    t.marketplace_contract_messages = [
        { id: 31, contract_id: C_X, organization_id: ORG_B, author_id: B_MEMBER, body: 'Is the pad clear?', created_at: '2026-10-02T00:00:01Z' },
        { id: 32, contract_id: C_X, organization_id: ORG_A, author_id: A_HOLDER_1, body: 'Ready when you are', created_at: '2026-10-02T01:00:00Z' },
        { id: 33, contract_id: C_IN, organization_id: ORG_A, author_id: A_MEMBER, body: 'Another trade entirely', created_at: '2026-10-02T01:00:00Z' },
    ];
    t.marketplace_contract_acts = [
        { id: 41, contract_id: C_X, organization_id: ORG_B, actor_id: B_MEMBER, side: 'buyer', as_org: false, act: 'proposed', stage_id: null, created_at: '2026-10-02T00:00:01Z' },
        { id: 42, contract_id: C_X, organization_id: ORG_A, actor_id: A_HOLDER_1, side: 'seller', as_org: true, act: 'accepted', stage_id: null, created_at: '2026-10-02T01:00:00Z' },
        { id: 43, contract_id: C_X, organization_id: ORG_A, actor_id: A_HOLDER_1, side: 'seller', as_org: true, act: 'stage_delivered', stage_id: S_X1, created_at: '2026-10-02T03:00:00Z' },
        { id: 44, contract_id: C_OFFER, organization_id: ORG_B, actor_id: B_MEMBER, side: 'buyer', as_org: false, act: 'proposed', stage_id: null, created_at: '2026-10-02T00:00:00Z' },
        { id: 45, contract_id: C_OUR_OFFER, organization_id: ORG_A, actor_id: A_HOLDER_1, side: 'buyer', as_org: true, act: 'proposed', stage_id: null, created_at: '2026-10-02T00:00:09Z' },
    ];
    t.marketplace_ratings = [
        { id: 51, contract_id: C_X, rater_id: B_MEMBER, ratee_id: null, ratee_org_id: ORG_A, rater_role: 'buyer', stars: 5, feedback: 'Quick and fair', created_at: '2026-10-03T00:00:00Z' },
    ];
    t.marketplace_contract_considerations = [
        { id: 'k-1', contract_id: C_X, component_type: 'item', label: 'Medpens', quantity: 2, notes: 'Sealed only', sort_order: 0, qm_catalog_id: null, commodity_id: null },
    ];
}
