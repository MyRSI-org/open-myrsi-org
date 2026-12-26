// The finances bundle (`finances`, api/query.ts): what FinancesView holds in FinancesContext and realtime patches.
//
// The overview, the accounts, the newest 200 ledger rows, and for the desk (finance:approve) every pending entry and the
// receivables, for a treasurer (finance:manage) the operations ready to settle. Every ledger row leaves through the
// per-viewer redaction (lib/db/ledgerRedaction.ts).

import { isModuleOn } from './common.js';
import { listLedgerEntries, listPendingLedgerEntries, listReceivables, listTreasuryAccounts, overviewOf, readOverviewFigures } from './finances.js';
import { listReadyToSettle } from './financePosition.js';
import { redactLedgerForViewer, type LedgerViewer } from './ledgerRedaction.js';
import { permissionSatisfied } from '../permissionImplications.js';
import type { FinancesOverview, LedgerEntry, LedgerEntryPage, ReadyToSettlePage, TreasuryAccount } from '../../types.js';

/** The ledger rows the bundle carries (the desk keeps its pending rows live against them, lib/ledgerSourceLine.ts). */
export const BUNDLE_LEDGER_ROWS = 200;

export interface FinancesBundle {
    financesOverview: FinancesOverview | null;
    treasuryAccounts: TreasuryAccount[];
    treasuryLedger: LedgerEntry[];
    treasuryPending: LedgerEntryPage | null;
    treasuryReceivables: LedgerEntryPage | null;
    treasuryReadyOps: ReadyToSettlePage | null;
}

/**
 * The bundle, its reads together (16.0.6): the accounts, the overview's figures, the newest 200 rows and the desk's and the
 * treasurer's own pages in ONE wave, then ONE redaction pass per list (together). The overview is built from those reads
 * (`overviewOf`): its accounts are the bundle's accounts and its recent entries the first ten of the bundle's redacted page,
 * the same rows in the same order the overview's own read would answer, so nothing is read twice.
 */
export async function readFinancesBundle(organizationId: string, viewer: LedgerViewer): Promise<FinancesBundle> {
    if (!organizationId) throw new Error('readFinancesBundle: organizationId is required');
    const worksTheDesk = permissionSatisfied(viewer.permissions, 'finance:approve');
    const settles = permissionSatisfied(viewer.permissions, 'finance:manage');
    const [treasuryAccounts, figures, ledger, pending, receivables, readyOps] = await Promise.all([
        listTreasuryAccounts(organizationId),
        readOverviewFigures(organizationId),
        listLedgerEntries(organizationId, { limit: BUNDLE_LEDGER_ROWS }),
        worksTheDesk ? listPendingLedgerEntries(organizationId) : Promise.resolve(null),
        worksTheDesk ? listReceivables(organizationId) : Promise.resolve(null),
        settles ? readReadyToSettleFor(organizationId, viewer) : Promise.resolve(null),
    ]);
    const [treasuryLedger, pendingRows, receivableRows] = await Promise.all([
        redactLedgerForViewer(organizationId, ledger, viewer),
        pending ? redactLedgerForViewer(organizationId, pending.entries, viewer) : Promise.resolve(null),
        receivables ? redactLedgerForViewer(organizationId, receivables.entries, viewer) : Promise.resolve(null),
    ]);
    return {
        financesOverview: overviewOf(treasuryAccounts, figures, treasuryLedger),
        treasuryAccounts,
        treasuryLedger,
        treasuryPending: pending && pendingRows ? { entries: pendingRows, total: pending.total } : null,
        treasuryReceivables: receivables && receivableRows ? { entries: receivableRows, total: receivables.total } : null,
        treasuryReadyOps: readyOps,
    };
}

/**
 * The operations ready to settle, for a treasurer (finance:manage, which the caller checks): only those they may open, the
 * op gate in SQL (listReadyToSettle), and none while Operations is off (a settlement needs it). The bundle's slice, and the
 * whole of `finances_ready`, which a `finances:ready_update` re-reads instead of the bundle.
 */
export async function readReadyToSettleFor(organizationId: string, viewer: LedgerViewer): Promise<ReadyToSettlePage> {
    if (!organizationId) throw new Error('readReadyToSettleFor: organizationId is required');
    return (await isModuleOn(organizationId, 'operations')) ? listReadyToSettle(organizationId, viewer) : { ops: [], total: 0 };
}
