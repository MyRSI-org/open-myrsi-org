// A (Alpha Freight) lists; B (Bravo Haulage) looks.
//   - A and B are an Active ALLIANCE, and A's allied-trade grant to B is in force (035's inherited term);
//   - A's listings: the org's platform sale (L_ORG), a member's allied sale (L_ALLIED, A_MEMBER, callsign Raven), a member's
//     internal one, an org sale over a stock line (on hand 40, 15 held, Bay 31) and one over an armoury line (7, 3 held);
//   - A's directory profile names its RSI org (ALPHAF), so A's short code is ALPHAF;
//   - the stand-ins for 036's shelf and trading-record functions (./marketplaceShelfSql.ts).
import { seedWorld, orgListingRow, ORG_A, ORG_B, A_MEMBER, A_HOLDER_1, type MarketplaceFakeDb, type Row } from './marketplaceFakeDb';
import { installShelfFunctions } from './marketplaceShelfSql';

export const L_ALLIED = 'ab000000-0000-4000-8000-000000000071';
export const L_INTERNAL = 'ab000000-0000-4000-8000-000000000072';
export const L_STOCK = 'ab000000-0000-4000-8000-000000000073';
export const L_ARMOURY = 'ab000000-0000-4000-8000-000000000074';
export const L_B_OWN = 'ab000000-0000-4000-8000-000000000075';
export const PAIR_AB = 'a1000000-0000-4000-8000-0000000000ab';
export const TERM_A_TO_B = 'a7000000-0000-4000-8000-0000000000a1';
export const STOCK_LINE = 801;
export const ARMOURY_LINE = 811;
export const CALLSIGN = 'Raven';
export const A_CODE = 'ALPHAF';

export function seedK7World(db: MarketplaceFakeDb): void {
    seedWorld(db);
    const users = db.tables.users;
    for (const u of users) u.rsi_handle = `rsi_${u.id}`;
    for (const u of users) u.avatar_url = `https://cdn.example/avatar/${u.id}.png`;
    db.tables.member_profiles = [{ organization_id: ORG_A, user_id: A_MEMBER, callsign: CALLSIGN }];
    db.tables.org_directory_profiles = [
        { organization_id: ORG_A, display_name: 'Alpha Freight Co', rsi_org_url: `https://robertsspaceindustries.com/orgs/${A_CODE}` },
    ];
    db.tables.org_alliances = [{ id: PAIR_AB, org_a_id: ORG_A, org_b_id: ORG_B, type: 'Alliance', status: 'Active' }];
    db.tables.alliance_terms = [termRow()];
    db.tables.marketplace_listings = [
        orgListingRow({ created_at: '2026-10-01T00:00:01Z' }),
        orgListingRow({ id: L_ALLIED, by_org: false, seller_id: A_MEMBER, listed_by_id: null, account_id: null, visibility: 'allied', quantity: 8, price_uec: 30, title: 'Hand-mined gems', created_at: '2026-10-01T00:00:02Z' }),
        orgListingRow({ id: L_INTERNAL, by_org: false, seller_id: A_MEMBER, listed_by_id: null, account_id: null, visibility: 'internal', title: 'Spare scrap', created_at: '2026-10-01T00:00:03Z' }),
        orgListingRow({ id: L_STOCK, warehouse_stock_id: STOCK_LINE, quantity: 30, quantity_claimed: 2, title: 'Hull plating', created_at: '2026-10-01T00:00:04Z' }),
        orgListingRow({ id: L_ARMOURY, qm_inventory_id: ARMOURY_LINE, quantity: 6, title: 'Rifles', created_at: '2026-10-01T00:00:05Z' }),
    ];
    db.tables.v_warehouse_stock_with_qty = [{ id: STOCK_LINE, organization_id: ORG_A, quantity_on_hand: 40, quantity_reserved: 15, location_id: 31 }];
    db.tables.v_qm_inventory_with_qty = [{ id: ARMOURY_LINE, organization_id: ORG_A, quantity_on_hand: 7, quantity_held: 3, location_id: 32 }];
    db.tables.quartermaster_locations = [
        { id: 31, organization_id: ORG_A, name: 'Bay 31' },
        { id: 32, organization_id: ORG_A, name: 'Armoury rack 2' },
    ];
    db.tables.marketplace_listing_considerations = [{ id: 1, listing_id: L_ALLIED, component_type: 'item', label: 'Medpens', quantity: 4, notes: null, sort_order: 0 }];
    db.tables.marketplace_contract_milestones = [];
    db.tables.marketplace_contract_messages = [];
    installShelfFunctions(db);
}

/** A's allied-trade grant to B, in force (the 035 shape). */
export function termRow(over: Row = {}): Row {
    return {
        id: TERM_A_TO_B, organization_id: ORG_A, partner_org_id: ORG_B, alliance_id: PAIR_AB, kind: 'allied_trade',
        state: 'in_force', inherited: true, ...over,
    };
}

/** A second org-sale listing of A's lister, to keep a seller name in the store that a read must never carry. */
export const LISTER = A_HOLDER_1;
