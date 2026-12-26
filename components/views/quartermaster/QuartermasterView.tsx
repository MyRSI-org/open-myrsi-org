import React, { ReactNode, useCallback, useEffect, useState } from 'react';
import { ActionButton, type HeaderAct } from '../../shared/ui';
import { useData } from '../../../contexts/DataContext';
import { useMembers } from '../../../contexts/MembersContext';
import { useAuth } from '../../../contexts/AuthContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { useQuartermaster } from '../../../contexts/QuartermasterContext';
import { useWatchSubset } from '../../../contexts/useWatchSubset';
import { canOpenView } from '../../../lib/viewGates';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import { REALTIME_RECONNECTED_EVENT } from '../../../contexts/DataCoreContext';
import type { QmInventoryItem, QmIssuance, QmMine, QmUserRef } from '../../../types';
import { LogisticsFrame, PageNotAvailable, TOOL_BUTTON } from '../logistics/LogisticsFrame';
import LogisticsHeader, { StorePageTabs } from '../logistics/LogisticsHeader';
import type { PageCounts } from '../logistics/storeNav';
import { fetchMine, fetchQmFigures } from '../logistics/logisticsReads';
import { useRead, useWindowSignals, type Read } from '../logistics/useRead';
import { usePublishStoreCount, viewerKey } from '../../../hooks/useStoreCounts';
import PlaceFormModal from '../places/PlaceFormModal';
import CreateInventoryModal from './CreateInventoryModal';
import IssueKitModal from './IssueKitModal';
import ReturnIssuanceModal from './ReturnIssuanceModal';
import ReturnManyModal from './ReturnManyModal';
import WriteOffIssuanceModal from './WriteOffIssuanceModal';
import AdjustStockDialog from './AdjustStockDialog';
import DeclineDialog from './dialogs/DeclineDialog';
import AskKitDialog from './dialogs/AskKitDialog';
import EditLineDialog from './dialogs/EditLineDialog';
import MovePartDialog from './dialogs/MovePartDialog';
import ArmouryPage from './armoury/ArmouryPage';
import RequestsPage from './requests/RequestsPage';
import CataloguePage from './CataloguePage';
import QRecordPage from './record/QRecordPage';
import { QM_PAGE_VIEW, type QmPage, type ShelfItem } from './qmModel';

/** What each control stands on: hidden, never greyed, without it (the server checks every one again). */
export interface QmCan {
    view: boolean;
    request: boolean;
    manage: boolean;
    admin: boolean;
    viewPlaces: boolean;
    managePlaces: boolean;
}

/** What a page may open: the dialogs live here, once, whichever page asked. */
export interface QmActions {
    issue: (seed?: { item?: QmInventoryItem; member?: QmUserRef }) => void;
    returnOne: (i: QmIssuance) => void;
    /** Several lines back at once (qm:return_bulk): one member's (the Q-Record), or null for lines across members (On issue). */
    returnMany: (member: QmUserRef | null, active: QmIssuance[]) => void;
    writeOff: (i: QmIssuance) => void;
    decline: (i: QmIssuance, preset?: string) => void;
    adjust: (line: QmInventoryItem) => void;
    remove: (line: QmInventoryItem, name: string) => void;
    /** A line's place, condition, notes and a custom line's name (qm:update_inventory). */
    editLine: (line: QmInventoryItem, name: string) => void;
    /** Part of a line to another place or condition (qm:transfer_inventory). */
    movePart: (line: QmInventoryItem, name: string) => void;
    ask: (line: QmInventoryItem, name: string) => void;
    /** Lane 7: the level kept of an item at its place, written from the opened row (qm:set_level); the pages read again once it lands. */
    setLevel: (item: ShelfItem, minLevel: number | null) => Promise<unknown>;
    createStock: () => void;
    addPlace: () => void;
}

/** A Quartermaster page's header: its fact, its own buttons, its other acts (a phone's More menu), whom Issue kit is for. */
export interface QmHeaderOpts {
    meta?: ReactNode;
    actions?: ReactNode;
    more?: readonly HeaderAct[];
    issueTo?: QmUserRef | null;
}

/** The page's view of the shared state: what the viewer may do, the dialogs, and a counter that bumps after a write. */
export interface QmPageProps {
    can: QmCan;
    actions: QmActions;
    /** Bumps after every write here, so the page reads again. */
    rev: number;
    /** Kit requests waiting (the bundle's overview, qm:manage); null when unknown. */
    waiting: number | null;
    /** The viewer's own kit (qm_mine, always the caller's): My record's count, the armoury's asks, your record's asks. */
    mine: Read<QmMine>;
    /**
     * The page's header: the Logistics module header with Quartermaster lit, this page's `meta` and `actions`, then
     * Issue kit (qm:manage, the primary, on every Quartermaster page).
     */
    header: (view: string, opts?: QmHeaderOpts) => ReactNode;
    /**
     * Quartermaster's page tabs (Armoury · Requests · Catalogue · My record), each with what waits there. A page holding a
     * livelier figure passes it (`live`: the Requests page's own queue total), so its tab and its pill never disagree.
     */
    tabs: (view: string, live?: PageCounts) => ReactNode;
}

/**
 * Quartermaster under the Logistics roof: Armoury, Requests, Catalogue and a member's Q-Record, a view key each
 * (`?view=quartermaster`, `quartermaster-requests`, …), under the Logistics module header. The page's own gate is asked
 * again here (lib/navManifest.ts LOGISTICS_PAGES): a page the viewer cannot open draws one line and no chrome. Every
 * control below is hidden, never greyed, without its permission; the server gates every read and action again (and refuses
 * a Client by the Client ROLE ID).
 */
export default function QuartermasterView({ page = 'armoury' }: { page?: QmPage }) {
    const gate = useViewGateContext();
    if (!canOpenView(QM_PAGE_VIEW[page], gate)) return <PageNotAvailable />;
    return (
        <LogisticsFrame testId="quartermaster-view">
            <QuartermasterPages page={page} />
        </LogisticsFrame>
    );
}

interface IssueTarget { item?: QmInventoryItem; member?: QmUserRef }

const QM_SIGNAL = 'app:realtime:qm-armory-refresh';
const MY_NOTICES = 'app:realtime:notification-update';

function QuartermasterPages({ page }: { page: QmPage }) {
    const gate = useViewGateContext();
    const { rpcAction } = useData();
    const { allUsers } = useMembers();
    const { hasPermission, currentUser } = useAuth();
    const { addToast, confirm } = useNotification();
    const { qmOverview, qmCatalog, qmCatalogStatus, refreshQuartermaster, places, placesStatus, refreshPlaces } = useQuartermaster();
    const can: QmCan = {
        view: hasPermission('qm:view'),
        request: hasPermission('qm:request'),
        manage: hasPermission('qm:manage'),
        admin: hasPermission('qm:admin'),
        viewPlaces: hasPermission('org:places:view'),
        managePlaces: hasPermission('org:places:manage'),
    };
    const [rev, setRev] = useState(0);
    const [issueTarget, setIssueTarget] = useState<IssueTarget | null>(null);
    const [returnTarget, setReturnTarget] = useState<QmIssuance | null>(null);
    const [returnMany, setReturnMany] = useState<{ member: QmUserRef | null; issuances: QmIssuance[] } | null>(null);
    const [writeOffTarget, setWriteOffTarget] = useState<QmIssuance | null>(null);
    const [declineTarget, setDeclineTarget] = useState<{ issuance: QmIssuance; preset: string } | null>(null);
    const [adjustTarget, setAdjustTarget] = useState<QmInventoryItem | null>(null);
    const [askTarget, setAskTarget] = useState<{ line: QmInventoryItem; name: string } | null>(null);
    const [editLineTarget, setEditLineTarget] = useState<{ line: QmInventoryItem; name: string } | null>(null);
    const [movePartTarget, setMovePartTarget] = useState<{ line: QmInventoryItem; name: string } | null>(null);
    const [createOpen, setCreateOpen] = useState(false);
    const [placeOpen, setPlaceOpen] = useState(false);

    const { view: canView, viewPlaces, managePlaces } = can;
    useWatchSubset('quartermaster', canView);
    useWatchSubset('places', viewPlaces);
    // The bundle (overview, catalogue) on qm:view; the org's places beside it (a places manager's read carries the
    // archived ones, for the first-run rule). No usage: only Logistics › Places asks for that scan.
    const loadPlaces = useCallback(() => refreshPlaces({ includeArchived: managePlaces, withUsage: false }), [refreshPlaces, managePlaces]);
    useEffect(() => {
        if (canView) void refreshQuartermaster();
        if (viewPlaces) void loadPlaces();
    }, [canView, viewPlaces, refreshQuartermaster, loadPlaces]);

    const wrote = useCallback(() => {
        setRev((n) => n + 1);
        if (canView) void refreshQuartermaster();
    }, [canView, refreshQuartermaster]);

    const remove = useCallback(async (line: QmInventoryItem, name: string) => {
        const ok = await confirm({
            title: `Remove ${name}?`,
            message: `${line.quantityOnHand} on hand. An identical line at the same place and condition takes them; otherwise the line is archived. Its history stays.`,
            confirmText: 'Remove',
            variant: 'danger',
        });
        if (!ok) return;
        try {
            const res = await rpcAction('qm:remove_inventory', { inventoryId: line.id }) as { merged?: boolean; movedQuantity?: number } | null;
            addToast(res?.merged ? 'Merged and removed' : 'Line removed', null, '', {
                variant: 'success',
                description: res?.merged ? `${res.movedQuantity ?? 0} moved into the other line.` : name,
            });
            wrote();
        } catch (err) {
            addToast("Couldn't remove the line", null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
        }
    }, [confirm, rpcAction, addToast, wrote]);

    const actions: QmActions = {
        issue: (seed) => setIssueTarget(seed ?? {}),
        returnOne: setReturnTarget,
        returnMany: (member, issuances) => setReturnMany({ member, issuances }),
        writeOff: setWriteOffTarget,
        decline: (issuance, preset = '') => setDeclineTarget({ issuance, preset }),
        adjust: setAdjustTarget,
        remove: (line, name) => { void remove(line, name); },
        editLine: (line, name) => setEditLineTarget({ line, name }),
        movePart: (line, name) => setMovePartTarget({ line, name }),
        ask: (line, name) => setAskTarget({ line, name }),
        setLevel: async (item, minLevel) => {
            if (item.placeId === null) return null;
            const res = await rpcAction('qm:set_level', {
                placeId: item.placeId,
                ...(item.catalogId !== null ? { catalogId: item.catalogId } : { customName: item.customName }),
                minLevel,
            });
            wrote();
            return res;
        },
        createStock: () => setCreateOpen(true),
        addPlace: () => setPlaceOpen(true),
    };
    const waiting = can.manage && qmOverview ? qmOverview.pendingRequests : null;
    // Your own kit, read once for every Quartermaster page: My record's count (what you hold that is overdue,
    // amber), and the asks the armoury and your record list. Read only where My record opens (never a Client).
    const recordOpen = canOpenView(QM_PAGE_VIEW.record, gate);
    const mine = useRead(fetchMine, recordOpen, `mine:${rev}`);
    useWindowSignals(mine.reload, [QM_SIGNAL, REALTIME_RECONNECTED_EVENT, MY_NOTICES]);
    const myCounts = mine.state.status === 'ok' && mine.state.data.counts.state === 'ok' ? mine.state.data.counts.data.lifetime : null;
    // The request queue for a quartermaster, anyone else's overdue kit (My record's figure, red). The queue comes from
    // the kit figures' own read (qm:get_overview, one SQL aggregate, a failure is a failure), never the shared bundle,
    // whose fetch swallows a failure and would leave an old figure to be published again; a read that failed takes the
    // count out (never a 0).
    const queueFigures = useRead(() => fetchQmFigures(rpcAction), can.manage && canView, `fig:${rev}`);
    useWindowSignals(() => { if (can.manage && canView) queueFigures.reload(); }, [QM_SIGNAL, REALTIME_RECONNECTED_EVENT]);
    const mineFailed = mine.state.status === 'unavailable' || (mine.state.status === 'ok' && mine.state.data.counts.state === 'unavailable');
    const queueCount = queueFigures.state.status === 'ok' ? { n: queueFigures.state.data.pendingRequests, urgent: true }
        : queueFigures.state.status === 'unavailable' ? null : undefined;
    usePublishStoreCount(viewerKey(currentUser?.id), 'quartermaster', can.manage
        ? queueCount
        : myCounts ? { n: myCounts.overdue, urgent: true, word: 'overdue', tone: 'risk' } : mineFailed ? null : undefined,
    (can.manage && canView) || (!can.manage && recordOpen));
    const header = (view: string, { meta, actions: pageActions, more, issueTo }: QmHeaderOpts = {}) => (
        <LogisticsHeader
            view={view}
            meta={meta}
            more={more}
            actions={pageActions || can.manage ? (
                <>
                    {pageActions}
                    {can.manage && (
                        <ActionButton variant="primary" size="sm" icon={<i className="fa-solid fa-people-carry-box" />} onClick={() => actions.issue(issueTo ? { member: issueTo } : undefined)} className={TOOL_BUTTON} data-testid="qm-issue-kit">
                            Issue kit
                        </ActionButton>
                    )}
                </>
            ) : undefined}
        />
    );
    // My record wears a count only while something you hold is overdue (the work waiting on you), never what you hold.
    const tabs = (view: string, live?: PageCounts) => (
        <StorePageTabs
            view={view}
            counts={{
                [QM_PAGE_VIEW.requests]: { n: waiting, urgent: true },
                [QM_PAGE_VIEW.record]: { n: myCounts ? myCounts.overdue : null, urgent: true, word: 'overdue', tone: 'risk' },
                ...live,
            }}
        />
    );
    const props: QmPageProps = { can, actions, rev, waiting, mine, header, tabs };

    return (
        <>
            {page === 'armoury' && <ArmouryPage {...props} />}
            {page === 'requests' && <RequestsPage {...props} />}
            {page === 'catalogue' && <CataloguePage {...props} catalog={qmCatalog} status={qmCatalogStatus} onRefresh={wrote} onRetry={() => { void refreshQuartermaster(); }} />}
            {page === 'record' && <QRecordPage {...props} />}

            {createOpen && (
                <CreateInventoryModal
                    // Not read is not "none of its own": the form opens on the search.
                    hasOrgCatalogItems={qmCatalogStatus !== 'ready' || qmCatalog.length > 0}
                    locations={places}
                    // A viewer who cannot read places never loads them: nothing to wait for.
                    placesStatus={viewPlaces ? placesStatus : 'ready'}
                    onRetryPlaces={() => { void loadPlaces(); }}
                    onClose={() => setCreateOpen(false)}
                    onSubmitted={() => { setCreateOpen(false); wrote(); }}
                />
            )}
            {placeOpen && <PlaceFormModal places={places} onClose={() => setPlaceOpen(false)} onSaved={() => { void loadPlaces(); }} />}
            {issueTarget && (
                <IssueKitModal
                    members={allUsers}
                    seedItem={issueTarget.item}
                    seedMember={issueTarget.member}
                    lockMember={!!issueTarget.member}
                    onClose={() => setIssueTarget(null)}
                    onSubmitted={() => { setIssueTarget(null); wrote(); }}
                    onIssuedSome={wrote}
                />
            )}
            {returnTarget && <ReturnIssuanceModal issuance={returnTarget} onClose={() => setReturnTarget(null)} onSubmitted={() => { setReturnTarget(null); wrote(); }} />}
            {returnMany && (
                <ReturnManyModal
                    member={returnMany.member}
                    issuances={returnMany.issuances}
                    onClose={() => setReturnMany(null)}
                    onSubmitted={() => { setReturnMany(null); wrote(); }}
                />
            )}
            {writeOffTarget && <WriteOffIssuanceModal issuance={writeOffTarget} onClose={() => setWriteOffTarget(null)} onSubmitted={() => { setWriteOffTarget(null); wrote(); }} />}
            {declineTarget && <DeclineDialog issuance={declineTarget.issuance} preset={declineTarget.preset} onClose={() => setDeclineTarget(null)} onDone={wrote} />}
            {askTarget && <AskKitDialog line={askTarget.line} name={askTarget.name} onClose={() => setAskTarget(null)} onDone={wrote} />}
            {editLineTarget && (
                <EditLineDialog
                    line={editLineTarget.line}
                    name={editLineTarget.name}
                    places={places}
                    // A viewer who cannot read places is offered no Place (never a list that is not the org's).
                    placesStatus={viewPlaces ? placesStatus : 'idle'}
                    onClose={() => setEditLineTarget(null)}
                    onDone={wrote}
                />
            )}
            {movePartTarget && (
                <MovePartDialog
                    line={movePartTarget.line}
                    name={movePartTarget.name}
                    places={places}
                    // As Edit line: a viewer who cannot read places is offered no place (a regrade where the line is).
                    placesStatus={viewPlaces ? placesStatus : 'idle'}
                    onClose={() => setMovePartTarget(null)}
                    onDone={wrote}
                />
            )}
            <AdjustStockDialog isOpen={adjustTarget !== null} inventory={adjustTarget} onClose={() => setAdjustTarget(null)} onSubmitted={() => { setAdjustTarget(null); wrote(); }} />
        </>
    );
}
