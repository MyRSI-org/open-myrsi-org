// The notice world (./marketplaceNoticeWorld.ts) with what the report desk needs: bigint report ids, the platform's
// category tree (one live, one retired), and helpers to file a report and read the rows the desk owes.
//
// Who is on A's desk (marketplace:admin): 14 (A's custom "Admin" role). A test adds the Client role (a custom grant,
// refused by role id) or the banned trader (18) when it needs them.
import { seedNoticeWorld, noticeRows } from './marketplaceNoticeWorld';
import type { MarketplaceFakeDb, Row } from './marketplaceFakeDb';

export const CATEGORY_LIVE = 31;
export const CATEGORY_RETIRED = 32;

export function seedReportWorld(db: MarketplaceFakeDb): void {
    seedNoticeWorld(db);
    installReportTable(db);
}

/** On any seeded world: bigint report ids, the reports table's defaults and the category tree. */
export function installReportTable(db: MarketplaceFakeDb): void {
    let reports = 0;
    db.idFor.marketplace_reports = () => ++reports;
    // The table's defaults: a new report is open, stamped now.
    db.insertGuards.marketplace_reports = (row) => {
        row.status ??= 'open';
        row.created_at ??= new Date().toISOString();
        return null;
    };
    db.tables.marketplace_categories = [
        { id: CATEGORY_LIVE, name: 'Ores', active: true },
        { id: CATEGORY_RETIRED, name: 'Old', active: false },
    ];
}

/** Grant a permission to a role of the world (permission ids as the notice world names them). */
export function grant(db: MarketplaceFakeDb, roleId: number, name: string): void {
    const permission = (db.tables.permissions ?? []).find((p) => p.name === name) as Row | undefined;
    db.tables.role_permissions.push({ role_id: roleId, permission_id: permission?.id ?? 999, permission: { name } });
}

export const report = (db: MarketplaceFakeDb, id: number): Row => db.tables.marketplace_reports.find((r) => r.id === id)!;

/** The report's rows on the spine, filtered. */
export const reportRows = (db: MarketplaceFakeDb, f: { type?: string; org?: string; reportId: number; open?: boolean }): Row[] =>
    noticeRows(db, { type: f.type, org: f.org, contractId: `report:${f.reportId}`, open: f.open });

/** Who holds an open row of the report in that org, ascending. */
export const owing = (db: MarketplaceFakeDb, org: string, reportId: number): number[] =>
    reportRows(db, { type: 'marketplace_report', org, reportId, open: true }).map((n) => Number(n.user_id)).sort((a, b) => a - b);
