import { useData } from '../../../../contexts/DataContext';
import { REALTIME_RECONNECTED_EVENT } from '../../../../contexts/DataCoreContext';
import type {
    Blueprint, BlueprintRequest, LogisticsMovementsPage, LogisticsShortList, LogisticsSupplyList, LogisticsWork, QmMine, QmOverdueList, QmOverview, QmQueue,
} from '../../../../types';
import type { LogisticsReach } from '../logisticsModel';
import {
    fetchCraftBoard, fetchCrafts, fetchMine, fetchMovements, fetchOverdue, fetchQmFigures, fetchQueue, fetchRegistry, fetchShort, fetchSupply, fetchWork,
} from '../logisticsReads';
import { useRead, useWindowSignals, type Read, type ReadState } from '../useRead';
import { useWarehouseData, type WarehouseData } from '../../warehouse/useWarehouseData';
import { BLUEPRINT_SIGNAL } from '../../blueprints/blueprintsModel';

/** The QM relay the realtime layer raises on every kit and issuance change (contexts/DataCoreContext.tsx). */
export const QM_SIGNAL = 'app:realtime:qm-armory-refresh';
/** The member's own notice relay: a decline, a chase or an issue tells them (self-addressed, cooled in DataCore). */
export const MY_NOTICES = 'app:realtime:notification-update';

export type Board = { rows: BlueprintRequest[]; capped: boolean };

/** Every read the Overview makes, once, for the doors and the panels under them. */
export interface HubReads {
    kitShort: Read<LogisticsShortList>;
    stockShort: Read<LogisticsShortList>;
    queue: Read<QmQueue>;
    overdue: Read<QmOverdueList>;
    board: Read<Board>;
    crafts: Read<BlueprintRequest[]>;
    moving: Read<LogisticsMovementsPage>;
    work: Read<LogisticsWork>;
    mine: Read<QmMine>;
    qmFigures: Read<QmOverview>;
    registry: Read<{ rows: Blueprint[]; capped: boolean }>;
    /** What the org is asking members to bring, read only by a member who can offer to that store. */
    kitSupply: Read<LogisticsSupplyList>;
    stockSupply: Read<LogisticsSupplyList>;
    /** The Warehouse store's own read (its bundle, checked against its aggregate): held, places, the asks, the stock lines. */
    warehouse: WarehouseData;
    /** The states of the reads this viewer makes (a read never made is not here). */
    made: ReadonlyArray<ReadState<unknown> | { status: WarehouseData['status'] }>;
    reloadAll: () => void;
}

/**
 * The Overview's reads, lifted out of the two hubs so the doors and the panels share them (one read each, never two
 * for one figure). Each is made only when the viewer's reach draws something from it (logisticsReach): a door or a
 * panel the viewer cannot see never asks. The realtime relays re-read what they feed.
 */
export function useHubReads(reach: LogisticsReach): HubReads {
    const { rpcAction } = useData();
    const on = {
        kitShort: reach.kitShort,
        stockShort: reach.commodityShort,
        queue: reach.kitQueue,
        overdue: reach.overdue,
        board: reach.craftBoard,
        // The craft requests feed the Blueprints door (claimed, ready, your asks, your bench) and the panels below.
        crafts: reach.myCrafts || reach.builds,
        moving: reach.moving,
        work: reach.work,
        // Your own kit: the member page's panels, and the Quartermaster door of anyone who does not run it.
        mine: reach.doors.quartermaster === 'member',
        qmFigures: reach.qmFigures,
        registry: reach.registry,
        // The member's panel alone asks; a store's request permission is what an offer needs (reach.askKit, reach.withdraw).
        kitSupply: reach.version === 'member' && reach.askKit,
        stockSupply: reach.version === 'member' && reach.withdraw,
    };
    const kitShort = useRead(() => fetchShort('kit'), on.kitShort, '', { query: 'logistics_short', params: 'kit' });
    const stockShort = useRead(() => fetchShort('commodity'), on.stockShort, '', { query: 'logistics_short', params: 'commodity' });
    const queue = useRead(fetchQueue, on.queue);
    const overdue = useRead(fetchOverdue, on.overdue);
    const board = useRead(() => fetchCraftBoard(rpcAction), on.board);
    const crafts = useRead(() => fetchCrafts(rpcAction), on.crafts);
    const moving = useRead(() => fetchMovements(null, null), on.moving);
    const work = useRead(fetchWork, on.work);
    const mine = useRead(fetchMine, on.mine);
    const qmFigures = useRead(() => fetchQmFigures(rpcAction), on.qmFigures);
    const registry = useRead(() => fetchRegistry(rpcAction), on.registry);
    const kitSupply = useRead(() => fetchSupply('kit'), on.kitSupply);
    const stockSupply = useRead(() => fetchSupply('commodity'), on.stockSupply);
    const warehouse = useWarehouseData(reach.stock);

    const pairs: ReadonlyArray<readonly [boolean, Read<unknown>]> = [
        [on.kitShort, kitShort], [on.stockShort, stockShort], [on.queue, queue], [on.overdue, overdue], [on.board, board],
        [on.crafts, crafts], [on.moving, moving], [on.work, work], [on.mine, mine], [on.qmFigures, qmFigures], [on.registry, registry],
        [on.kitSupply, kitSupply], [on.stockSupply, stockSupply],
    ];
    const reloadAll = () => {
        for (const [yes, r] of pairs) if (yes) r.reload();
        if (reach.stock) warehouse.reload();
    };
    useWindowSignals(() => {
        if (on.kitShort) kitShort.reload();
        if (on.queue) queue.reload();
        if (on.overdue) overdue.reload();
        if (on.moving) moving.reload();
        if (on.qmFigures) qmFigures.reload();
        if (on.mine) mine.reload();
        if (on.kitSupply) kitSupply.reload();
    }, [QM_SIGNAL]);
    // A plain member joins no staff channel: an ask opening and an offer decided reach them as a notice.
    useWindowSignals(() => {
        if (on.mine) mine.reload();
        if (on.kitSupply) kitSupply.reload();
        if (on.stockSupply) stockSupply.reload();
    }, [MY_NOTICES]);
    useWindowSignals(() => {
        if (on.board) board.reload();
        if (on.crafts) crafts.reload();
        if (on.registry) registry.reload();
    }, [BLUEPRINT_SIGNAL]);
    useWindowSignals(reloadAll, [REALTIME_RECONNECTED_EVENT]);

    const made = [
        ...pairs.filter(([yes]) => yes).map(([, r]) => r.state),
        ...(reach.stock ? [{ status: warehouse.status }] : []),
    ];

    return { kitShort, stockShort, queue, overdue, board, crafts, moving, work, mine, qmFigures, registry, kitSupply, stockSupply, warehouse, made, reloadAll };
}
