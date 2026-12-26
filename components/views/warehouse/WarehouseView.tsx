import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useData } from '../../../contexts/DataContext';
import { useAuth } from '../../../contexts/AuthContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { activePlaces, useQuartermaster } from '../../../contexts/QuartermasterContext';
import { useWatchSubset } from '../../../contexts/useWatchSubset';
import { canOpenView } from '../../../lib/viewGates';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import type { WarehouseStock } from '../../../types';
import { LogisticsFrame, PageNotAvailable } from '../logistics/LogisticsFrame';
import { usePublishStoreCount, viewerKey } from '../../../hooks/useStoreCounts';
import LedgerPage from '../logistics/ledger/LedgerPage';
import { useWarehouseData } from './useWarehouseData';
import { WAREHOUSE_PAGE_VIEW, waitingSummary, type WarehousePage } from './warehouseModel';
import StockPage from './stock/StockPage';
import WithdrawalsPage from './withdrawals/WithdrawalsPage';
import CataloguePage from './catalogue/CataloguePage';
import WhAdjustStockDialog from './modals/WhAdjustStockDialog';
import WhTransferStockDialog from './modals/WhTransferStockDialog';
import WhWithdrawalRequestDialog from './modals/WhWithdrawalRequestDialog';
import WhCatalogEditDialog from './modals/WhCatalogEditDialog';
import WhStockCreateDialog from './modals/WhStockCreateDialog';
import WhCatalogImportExportModal from './modals/WhCatalogImportExportModal';

/** What a page may open: the dialogs live here, once, whichever page asked. */
export interface WarehouseActions {
    adjust: (s: WarehouseStock) => void;
    transfer: (s: WarehouseStock) => void;
    withdraw: (s: WarehouseStock) => void;
    createStock: () => void;
    /** Add a commodity (a create, so a dialog); one that exists is edited in its row. */
    addCommodity: () => void;
    importExport: () => void;
    deleteStock: (s: WarehouseStock) => void;
}

export interface WarehouseCan {
    view: boolean;
    request: boolean;
    manage: boolean;
    admin: boolean;
}

/**
 * Warehouse under the Logistics roof: Stock, Withdrawals, Catalogue and Movements, a view key each (`?view=warehouse`,
 * `warehouse-withdrawals`, …), under the Logistics module header (Movements is labelled Ledger, its view key
 * unchanged). The page's own gate is asked again here (lib/navManifest.ts LOGISTICS_PAGES): a page the viewer cannot
 * open draws one line and no chrome. Every control below is hidden, never greyed, without its permission; the server
 * gates every action again.
 */
export default function WarehouseView({ page = 'stock' }: { page?: WarehousePage }) {
    const gate = useViewGateContext();
    if (!canOpenView(WAREHOUSE_PAGE_VIEW[page], gate)) {
        return <PageNotAvailable />;
    }
    return (
        <LogisticsFrame testId="warehouse-view">
            <WarehousePages page={page} />
        </LogisticsFrame>
    );
}

function WarehousePages({ page }: { page: WarehousePage }) {
    const { rpcAction } = useData();
    const { hasPermission, currentUser } = useAuth();
    const { addToast, confirm } = useNotification();
    const { places, placesStatus, refreshPlaces } = useQuartermaster();
    const can: WarehouseCan = {
        view: hasPermission('warehouse:view'),
        request: hasPermission('warehouse:request'),
        manage: hasPermission('warehouse:manage'),
        admin: hasPermission('warehouse:admin'),
    };
    const canViewPlaces = hasPermission('org:places:view');
    const canManagePlaces = hasPermission('org:places:manage');
    // Every page shows the held requests (the tabs' withdrawals waiting), so every page follows the warehouse's signals;
    // the ledger alone reads no bundle of its own. Held across a page change, never released and taken again.
    useWatchSubset('warehouse', can.view);
    const data = useWarehouseData(page !== 'movements');

    const [adjustTarget, setAdjustTarget] = useState<WarehouseStock | null>(null);
    const [transferTarget, setTransferTarget] = useState<WarehouseStock | null>(null);
    const [withdrawTarget, setWithdrawTarget] = useState<WarehouseStock | null>(null);
    const [catalogTarget, setCatalogTarget] = useState<'new' | null>(null);
    const [createOpen, setCreateOpen] = useState(false);
    const [importOpen, setImportOpen] = useState(false);

    // A transfer lists stock rows, so it takes the active place ids; null while the list is not known, so nothing is
    // hidden (the server refuses an archived place anyway).
    useWatchSubset('places', canViewPlaces);
    const loadPlaces = useCallback(async () => {
        if (!canViewPlaces) return;
        await refreshPlaces({ includeArchived: canManagePlaces, withUsage: false });
    }, [canViewPlaces, canManagePlaces, refreshPlaces]);
    useEffect(() => { void loadPlaces(); }, [loadPlaces]);
    const activePlaceIds = useMemo(() => (placesStatus === 'ready' ? new Set(activePlaces(places).map((p) => p.id)) : null), [placesStatus, places]);

    const { reload } = data;
    const deleteStock = useCallback(async (s: WarehouseStock) => {
        const name = s.catalog?.name || 'this line';
        const at = s.location?.name ? ` at ${s.location.name}` : '';
        const ok = await confirm({ title: `Delete ${name}${at}?`, message: 'Nothing was ever held on this line.', confirmText: 'Delete', variant: 'danger' });
        if (!ok) return;
        try {
            await rpcAction('warehouse:delete_stock', { stockId: s.id });
            addToast('Line deleted', null, '', { variant: 'success', description: `${name}${at}` });
            reload();
        } catch (err) {
            addToast("Couldn't delete the line", null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
        }
    }, [confirm, rpcAction, addToast, reload]);

    const actions: WarehouseActions = {
        adjust: setAdjustTarget,
        transfer: setTransferTarget,
        withdraw: setWithdrawTarget,
        createStock: () => setCreateOpen(true),
        addCommodity: () => setCatalogTarget('new'),
        importExport: () => setImportOpen(true),
        deleteStock: (s) => { void deleteStock(s); },
    };
    // Withdrawals waiting, the one figure every Warehouse page's tabs carry. The ledger reads no bundle of its own: there
    // it is what the store already holds (live by realtime: the watch above), and nothing at all (never a 0) before the bundle was read.
    const waiting = data.status === 'ok' || page === 'movements' ? waitingSummary(data.requests).count : null;
    // Warehouse's section count for a warehouse manager (the withdrawals waiting), from this load's read only; a
    // failed one takes the count out, and the ledger page (no read of its own) leaves it as it was.
    usePublishStoreCount(viewerKey(currentUser?.id), 'warehouse',
        data.status === 'ok' ? { n: waitingSummary(data.requests).count, urgent: true } : data.status === 'unavailable' ? null : undefined,
        can.manage && page !== 'movements');

    return (
        <>
            {page === 'stock' && <StockPage data={data} can={can} actions={actions} places={places} waiting={waiting} />}
            {page === 'withdrawals' && <WithdrawalsPage data={data} can={can} />}
            {page === 'catalogue' && <CataloguePage data={data} can={can} actions={actions} waiting={waiting} />}
            {page === 'movements' && <LedgerPage scope="warehouse" counts={{ 'warehouse-withdrawals': { n: waiting, urgent: can.manage } }} />}

            <WhAdjustStockDialog isOpen={adjustTarget !== null} stock={adjustTarget} onClose={() => setAdjustTarget(null)} onSubmitted={reload} />
            <WhTransferStockDialog isOpen={transferTarget !== null} fromStock={transferTarget} activePlaceIds={activePlaceIds} onClose={() => setTransferTarget(null)} onSubmitted={reload} />
            <WhWithdrawalRequestDialog isOpen={withdrawTarget !== null} stock={withdrawTarget} onClose={() => setWithdrawTarget(null)} onSubmitted={reload} />
            <WhStockCreateDialog
                isOpen={createOpen}
                locations={places}
                canViewPlaces={canViewPlaces}
                locationsLoading={canViewPlaces && placesStatus === 'idle'}
                locationsFailed={canViewPlaces && placesStatus === 'error'}
                onRetryLocations={loadPlaces}
                onClose={() => setCreateOpen(false)}
                onSubmitted={reload}
            />
            <WhCatalogEditDialog isOpen={catalogTarget !== null} target={catalogTarget} onClose={() => setCatalogTarget(null)} onSubmitted={reload} />
            {importOpen && <WhCatalogImportExportModal isOpen onClose={() => setImportOpen(false)} onImported={reload} />}
        </>
    );
}
