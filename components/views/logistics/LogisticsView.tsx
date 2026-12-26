import React, { useMemo, useState } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { canOpenView } from '../../../lib/viewGates';
import { moduleOn } from '../../../lib/modules';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import { LogisticsBody, LogisticsFrame, PageNotAvailable } from './LogisticsFrame';
import LogisticsHeader, { StorePageTabs } from './LogisticsHeader';
import { logisticsReach, PAGE_VIEW, type LogisticsPage } from './logisticsModel';
import OrgHub from './hub/OrgHub';
import MemberHub from './hub/MemberHub';
import { useHubReads } from './hub/hubReads';
import ShortListPage from './short/ShortListPage';
import LedgerPage from './ledger/LedgerPage';
import EraPage from './era/EraPage';
import PlacesPage from './places/PlacesPage';
import PatchDayCard from '../events/PatchDayCard';

/**
 * The Logistics roof: the hub, Below level, Places, the movements ledger and the era, one view key each
 * (`?view=logistics`, `?view=logistics-places`, …). The page's own gate is asked again here (lib/navManifest.ts
 * LOGISTICS_PAGES): a page the viewer cannot open draws one line and no chrome. The server gates every read again. A
 * full-screen view, the page scrolling under its header.
 */
export default function LogisticsView({ page }: { page: LogisticsPage }) {
    const gate = useViewGateContext();
    if (!canOpenView(PAGE_VIEW[page], gate)) {
        return <PageNotAvailable />;
    }
    return (
        <LogisticsFrame testId="logistics-view">
            {page === 'hub' && <Hub />}
            {page === 'short' && <ShortListPage />}
            {page === 'places' && <PlacesPage />}
            {page === 'movements' && <LedgerPage />}
            {page === 'era' && <EraPage />}
        </LogisticsFrame>
    );
}

function Hub() {
    const { hasPermission } = useAuth();
    const { orgMeta } = useData();
    const gate = useViewGateContext();
    // One clock per visit: every "waiting 2 days" on the hub is measured against the same instant.
    const [now] = useState(() => Date.now());
    const features = orgMeta?.features as Record<string, { enabled?: boolean } | undefined> | undefined;
    const reach = useMemo(() => logisticsReach({
        has: hasPermission,
        on: (key) => moduleOn(features, key),
        isClient: gate.isClient,
    }), [hasPermission, features, gate.isClient]);
    // The Overview's reads, made once for the doors and the panels under them.
    const reads = useHubReads(reach);
    // When every read failed the page says so once (OrgHub): the patch card waits for the page, never a second notice.
    const allFailed = reads.made.length > 0 && reads.made.every((s) => s.status === 'unavailable');
    return (
        <>
            <LogisticsHeader view="logistics" />
            <LogisticsBody tabs={<StorePageTabs view="logistics" />}>
                {/* v16 Events EB (1d): an open patch offer, for admin:data:era alone (hidden otherwise). */}
                {!allFailed && <PatchDayCard />}
                {reach.version === 'org' && <OrgHub reach={reach} reads={reads} now={now} />}
                {reach.version === 'member' && <MemberHub reach={reach} reads={reads} now={now} />}
            </LogisticsBody>
        </>
    );
}
