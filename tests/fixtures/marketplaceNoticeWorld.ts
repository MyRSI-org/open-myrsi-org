// A permissions catalogue with one id per name, the treasury desk's finance:approve on A's Traders, A's custom "Admin"
// and, as a custom grant, A's Client role, a banned holder in A, a second holder in B, and the notifications table.
//
// Who holds what in A (org A sells as itself):
//   sell_as_org: 11, 12 (Traders), 17 (a custom role merely NAMED Member), 18 (Traders, banned); 15 (the Client role, a
//                custom grant: refused by role id); 16 (Traders, gone)
//   finance:approve: 11, 12, 18 (Traders), 14 (custom "Admin"), 15 (the Client role, custom grant)
// In B: 22 and 23 (Traders) sell for the org and approve; 21 is a member.
import { seedK2World } from './marketplaceK2World';
import { ORG_A, ORG_B, SELL, type MarketplaceFakeDb, type Row } from './marketplaceFakeDb';

export const A_BANNED = 18;
export const A_DESK = 14;
export const B_HOLDER_2 = 23;
export const APPROVE = 'finance:approve';

const PERMISSION_IDS: Record<string, number> = {
    [SELL]: 901, 'marketplace:contract': 902, 'marketplace:admin': 903, [APPROVE]: 904,
};

export function seedNoticeWorld(db: MarketplaceFakeDb): void {
    seedK2World(db);
    const user = (id: number, organizationId: string, roleId: number): Row => ({ id, organization_id: organizationId, role_id: roleId, deleted_at: null, name: `User ${id}` });
    db.tables.users.push(user(A_BANNED, ORG_A, 105), user(B_HOLDER_2, ORG_B, 205));
    db.tables.organization_bans = [{ id: 1, organization_id: ORG_A, user_id: A_BANNED, lifted_at: null, expires_at: null }];
    db.tables.permissions = Object.entries(PERMISSION_IDS).map(([name, id]) => ({ id, name }));
    const grant = (roleId: number, name: string): Row => ({ role_id: roleId, permission_id: PERMISSION_IDS[name], permission: { name } });
    db.tables.role_permissions = [
        grant(105, SELL), grant(105, 'marketplace:contract'), grant(105, APPROVE),
        grant(102, 'marketplace:contract'),
        grant(106, 'marketplace:contract'), grant(106, 'marketplace:admin'), grant(106, APPROVE),
        grant(101, SELL), grant(101, APPROVE),
        grant(107, SELL),
        grant(202, 'marketplace:contract'),
        grant(205, SELL), grant(205, 'marketplace:contract'), grant(205, APPROVE),
    ];
    db.tables.notifications = [];
    db.tables.marketplace_reports = [];
}

/** The notification rows, filtered. */
export function noticeRows(db: MarketplaceFakeDb, f: { type?: string; org?: string; contractId?: string; open?: boolean } = {}): Row[] {
    return (db.tables.notifications ?? []).filter((n) =>
        (f.type === undefined || n.type === f.type)
        && (f.org === undefined || n.organization_id === f.org)
        && (f.contractId === undefined || n.source_id === f.contractId)
        && (f.open === undefined || (f.open ? n.resolved_at == null : n.resolved_at != null)));
}

/** Who holds a row of this type on this subject in this org, ascending. */
export const toldIn = (db: MarketplaceFakeDb, type: string, org: string, contractId?: string): number[] =>
    noticeRows(db, { type, org, contractId }).map((n) => Number(n.user_id)).sort((a, b) => a - b);
