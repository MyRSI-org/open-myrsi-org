// Both orgs selling as themselves with Finances on and a default account, A's org service offer, A's org wanted
// listing over A's own stock line, a member listing in A, the stock and ledger tables, uuid contract ids and bigint
// stage ids, and the stand-ins for 036's stage functions and the ledger's source indexes (./marketplaceStageSql.ts).
import { seedWorld, orgListingRow, ORG_A, ORG_B, ACCOUNT_A, ACCOUNT_B, A_MEMBER, type MarketplaceFakeDb, type Row } from './marketplaceFakeDb';
import { installStageFunctions, installLedgerSourceIndexes } from './marketplaceStageSql';

export const L_ORG_SVC = 'ab000000-0000-4000-8000-000000000002';
export const L_ORG_WANT = 'ab000000-0000-4000-8000-000000000003';
export const L_MEMBER_A = 'ab000000-0000-4000-8000-000000000004';
export const STOCK_A = 801;
export const STOCK_B = 802;

export function seedK2World(db: MarketplaceFakeDb): void {
    seedWorld(db, {
        // A keeps stock lines behind its listings, so its Warehouse is on (a line-linked accept asks the switch).
        aFeatures: { marketplace: { enabled: true, org_selling: true, cross_org_visible: true, default_account_id: ACCOUNT_A }, finances: { enabled: true }, warehouse: { enabled: true } },
        bFeatures: { marketplace: { enabled: true, cross_org_visible: true, org_selling: true, default_account_id: ACCOUNT_B }, finances: { enabled: true } },
    });
    db.tables.marketplace_listings.push(
        orgListingRow({ id: L_ORG_SVC, kind: 'service', listing_type: 'offer', quantity: null, price_uec: 900, price_type: 'fixed', title: 'Escort run' }),
        orgListingRow({ id: L_ORG_WANT, listing_type: 'buy', quantity: 6, price_uec: 50, title: 'Wanted: hull plating', warehouse_stock_id: STOCK_A }),
        orgListingRow({ id: L_MEMBER_A, by_org: false, seller_id: A_MEMBER, listed_by_id: null, account_id: null, quantity: 5, price_uec: 20, visibility: 'internal', title: 'Spare scrap' }),
    );
    db.tables.warehouse_stock = [{ id: STOCK_A, organization_id: ORG_A }, { id: STOCK_B, organization_id: ORG_B }];
    installK2Machinery(db);
}

export function installK2Machinery(db: MarketplaceFakeDb): void {
    db.tables.warehouse_movements ||= [];
    db.tables.treasury_ledger_entries ||= [];
    db.tables.marketplace_contract_messages ||= [];
    let contracts = 0;
    db.idFor.marketplace_contracts = () => `cc000000-0000-4000-8000-${String(++contracts).padStart(12, '0')}`;
    let stages = 900;
    db.idFor.marketplace_contract_milestones = () => ++stages;
    // Ledger ids are uuids, as the spine's receivable acts check.
    let entries = 0;
    db.idFor.treasury_ledger_entries = () => `ee000000-0000-4000-8000-${String(++entries).padStart(12, '0')}`;
    installStageFunctions(db);
    installLedgerSourceIndexes(db);
    installStockView(db);
}

/**
 * v_warehouse_stock_with_qty as the listing read and propose read it (reads/listing.ts lineOf): a test's own seeded rows
 * when it sets them, else each stock line's movements with nothing reserved, the figure 045's accept stand-in
 * (./marketplaceFakeDb.ts acceptLine) falls back to, so the two never disagree.
 */
function installStockView(db: MarketplaceFakeDb): void {
    let seeded: Row[] | null = null;
    Object.defineProperty(db.tables, 'v_warehouse_stock_with_qty', {
        configurable: true,
        enumerable: true,
        get: () => seeded ?? (db.tables.warehouse_stock ?? []).map((w) => ({
            id: w.id, organization_id: w.organization_id, location_id: w.location_id ?? null, min_level: w.min_level ?? null,
            quantity_on_hand: (db.tables.warehouse_movements ?? []).filter((m) => m.stock_id === w.id).reduce((n, m) => n + Number(m.delta), 0),
            quantity_reserved: 0,
        })),
        set: (rows: Row[]) => { seeded = rows; },
    });
}

/** A contract's stages in order (plain milestones left out). */
export const stagesOf = (db: MarketplaceFakeDb, contractId: string): Row[] =>
    (db.tables.marketplace_contract_milestones ?? [])
        .filter((m) => m.contract_id === contractId && (m.quantity != null || m.amount_uec != null))
        .sort((a, b) => Number(a.sort_order) - Number(b.sort_order));

/** One org's ledger rows (every org's when none named). */
export const ledgerOf = (db: MarketplaceFakeDb, org?: string): Row[] =>
    (db.tables.treasury_ledger_entries ?? []).filter((e) => !org || e.organization_id === org);
