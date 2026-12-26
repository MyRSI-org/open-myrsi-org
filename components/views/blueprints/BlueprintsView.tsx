import React, { ReactNode, useMemo, useState } from 'react';
import { ActionButton, ModuleHeader } from '../../shared/ui';
import { useData } from '../../../contexts/DataContext';
import { useAuth } from '../../../contexts/AuthContext';
import { REALTIME_RECONNECTED_EVENT, STAFF_JOIN_PERMS } from '../../../contexts/DataCoreContext';
import type { BlueprintRequest } from '../../../types';
import { canOpenView } from '../../../lib/viewGates';
import { STORE_ICON } from '../../../lib/moduleNav';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import { LogisticsFrame, PageNotAvailable, TOOL_BUTTON } from '../logistics/LogisticsFrame';
import LogisticsHeader, { PageTabs, StorePageTabs } from '../logistics/LogisticsHeader';
import { markTabChoice } from '../logistics/storeNav';
import { useRead, useWindowSignals, type Read } from '../logistics/useRead';
import { usePublishStoreCount, viewerKey } from '../../../hooks/useStoreCounts';
import { BLUEPRINT_PAGE_VIEW, BLUEPRINT_SIGNAL, REQUEST_LIST_CAP, blueprintCan, blueprintsLive, onBench, type BlueprintPage } from './blueprintsModel';
import { RegisterBlueprintDialog } from './BlueprintDialogs';
import RequestsPage from './RequestsPage';
import CraftablePage from './CraftablePage';
import RegistryPage from './RegistryPage';

/** What a Blueprints page wears: its header (with the page's own fact and acts) and the store's page tabs. */
export interface BlueprintsChrome {
    header: (meta?: ReactNode, actions?: ReactNode) => ReactNode;
    tabs: ReactNode;
    /** Bumps after a blueprint is registered from the header, so the page reads again. */
    rev: number;
    /**
     * The craft requests (blueprint:list_requests, the server's own scoping), read once for the store: the Requests page
     * lists them and every member page's Requests tab counts your bench from them.
     */
    requests: Read<BlueprintRequest[]>;
}

/**
 * Blueprints, one of Logistics' three stores; a member's Blueprints wears the Logistics module header (Blueprints lit,
 * its scroll glyph), its pages as page tabs, and Register a blueprint in the header (blueprint:register) on every page.
 * A Client has no Logistics: their Blueprints is a module header of its own (the scroll, "Blueprints"), Craftable and My
 * requests as its page tabs on the one address (`blueprints`), no other store and no Logistics anywhere (no Registry: it
 * names owners). Every control is hidden, never greyed, without its permission, and the server refuses each act again.
 * Reads are strict: a failed one says Unavailable, never an empty list.
 */
export default function BlueprintsView({ page = 'requests' }: { page?: BlueprintPage }) {
    const gate = useViewGateContext();
    if (!canOpenView(BLUEPRINT_PAGE_VIEW[page], gate)) return <PageNotAvailable />;
    return (
        <LogisticsFrame testId="blueprints-view">
            <Pages page={page} isClient={gate.isClient} />
        </LogisticsFrame>
    );
}

function Pages({ page, isClient }: { page: BlueprintPage; isClient: boolean }) {
    const { currentUser, hasPermission } = useAuth();
    const can = useMemo(() => blueprintCan({ id: currentUser?.id ?? null, isClient, has: hasPermission }), [currentUser?.id, isClient, hasPermission]);
    // A Client has one address (`blueprints`): Craftable first, their own requests one step away, never addressable.
    const [clientPage, setClientPage] = useState<'craftable' | 'requests'>('craftable');
    const [registering, setRegistering] = useState(false);
    const [rev, setRev] = useState(0);
    const shown: BlueprintPage = isClient ? clientPage : page;
    const meId = currentUser?.id ?? null;
    const live = blueprintsLive(isClient, hasPermission, STAFF_JOIN_PERMS);
    const { rpcAction } = useData();
    // A member's store reads its requests on every page (the Requests tab counts the bench); a Client only on theirs.
    const requests = useRead<BlueprintRequest[]>(async () => {
        const rows = await rpcAction('blueprint:list_requests', { strict: true, limit: REQUEST_LIST_CAP });
        if (!Array.isArray(rows)) throw new Error('requests');
        return rows as BlueprintRequest[];
    }, !isClient || shown === 'requests', String(rev));
    useWindowSignals(requests.reload, [BLUEPRINT_SIGNAL, REALTIME_RECONNECTED_EVENT]);
    const bench = requests.state.status === 'ok' ? requests.state.data.filter((r) => onBench(r, meId)).length : null;
    // The requests read stops at its size: past it the bench may hold more than were read, so the count is a floor.
    const benchFloor = requests.state.status === 'ok' && requests.state.data.length >= REQUEST_LIST_CAP;
    // Blueprints' section count is your bench, for whoever crafts or runs the store (never a Client.
    usePublishStoreCount(viewerKey(meId), 'blueprints',
        bench !== null ? { n: bench, urgent: true, ...(benchFloor ? { floor: true } : {}) } : requests.state.status === 'unavailable' ? null : undefined,
        !isClient && (can.craft || can.manage));
    const register = can.register
        ? <ActionButton variant="primary" size="sm" icon={<i className="fa-solid fa-plus" />} onClick={() => setRegistering(true)} className={TOOL_BUTTON} data-testid="bp-register">Register a blueprint</ActionButton>
        : null;
    const chrome: BlueprintsChrome = isClient
        ? {
            header: (meta, actions) => (
                <ModuleHeader icon={STORE_ICON.blueprints} title="Blueprints" meta={meta} actions={actions} sections={[]} sectionsLabel="Blueprints" />
            ),
            tabs: (
                <PageTabs
                    label="Blueprints pages"
                    value={clientPage}
                    onChange={(k) => { if (k === clientPage) return; markTabChoice(); setClientPage(k as 'craftable' | 'requests'); }}
                    items={[
                        { key: 'craftable', label: 'Craftable' },
                        ...(can.request ? [{ key: 'requests', label: 'My requests' }] : []),
                    ]}
                />
            ),
            rev,
            requests,
        }
        : {
            header: (meta, actions) => (
                <LogisticsHeader view={BLUEPRINT_PAGE_VIEW[shown]} meta={meta} actions={actions || register ? <>{actions}{register}</> : undefined} />
            ),
            tabs: <StorePageTabs view={BLUEPRINT_PAGE_VIEW[shown]} counts={{ [BLUEPRINT_PAGE_VIEW.requests]: { n: bench, urgent: true, floor: benchFloor } }} />,
            rev,
            requests,
        };
    return (
        <>
            {shown === 'requests' && <RequestsPage can={can} meId={meId} isClient={isClient} live={live} chrome={chrome} onCraftable={isClient ? () => setClientPage('craftable') : undefined} />}
            {shown === 'craftable' && <CraftablePage can={can} chrome={chrome} onRequested={isClient ? () => setClientPage('requests') : undefined} />}
            {shown === 'registry' && <RegistryPage can={can} meId={meId} chrome={chrome} />}
            {registering && <RegisterBlueprintDialog onClose={() => setRegistering(false)} onSaved={() => setRev((n) => n + 1)} />}
        </>
    );
}
