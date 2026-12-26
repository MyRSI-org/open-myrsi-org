import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNavigation } from '../../../../contexts/NavigationContext';
import { isClientTier } from '../../../../lib/clientTier';
import { diagramTargetOf, formatAddress, type FleetListQuery, type FleetPage } from '../../../../lib/addressable';
import { FLEET_NAV, type FleetAct } from '../../../../lib/moduleNav';
import type { FleetCalendarView } from '../../../../types';
import { ActionButton, ModuleHeader, PageBar, type ModuleSection, type PageCrumb } from '../../../shared/ui';
import { useScrollResetOn } from '../../../shared/ui/surface/useScrollResetOn';
import { FLEET_BODY, FLEET_PAGE_META, canOpenFleetPage, resolveFleetPage } from './fleetPages';
import type { FleetRead } from '../useFleetRead';
import { useWeekAhead } from '../fleetReads';
import { waitingRequests } from '../bookings/bookingsModel';
import HangarPage from '../hangar/HangarPage';
import RegisterPage from '../register/RegisterPage';
import HullRecordPage from '../hull/HullRecordPage';
import SetupPage from '../setup/SetupPage';
import BookingsPage from '../bookings/BookingsPage';
import OverviewPage from '../overview/OverviewPage';
import HullsPage from '../hulls/HullsPage';
import MaintenancePage from '../maintenance/MaintenancePage';
import DiagramsPage from '../diagrams/DiagramsPage';
import DiagramRecordPage from '../diagrams/DiagramRecordPage';
import { BerthMapPage, CommandDiagramPage } from '../diagrams/LiveDiagramPages';

/**
 * Fleet, one view with destinations. The module header is the kit ModuleHeader: the rocket, "Fleet" as the page's h1, the
 * sections this viewer may open (lib/moduleNav.ts FLEET_NAV: Overview, My hangar, Hulls, Bookings, Maintenance, each on its
 * own permission, hidden never greyed), Setup (fleet staff) and Register a hull (owners) as the header's actions, and a
 * destination's own fact as its meta (Hulls: on record, shared). Diagrams (fleet:view) is a section, and a diagram's record
 * (`?view=fleet&diagram=<uuid>`) wears the PageBar as a hull's does; a viewer who may not open Diagrams has the address
 * corrected to their landing. Bookings counts the requests still waiting on an owner this week, as Bookings does (amber when
 * one is the viewer's to answer). A hull's record (`?view=fleet&hull=<id>`), Register a hull and Setup wear the crumbs-only
 * PageBar instead.
 *
 * A destination the viewer cannot open is not drawn and an address naming it lands on their landing (the address is
 * corrected, never pushed). A Client never reaches Fleet: the nav, the address gate and this view all refuse them, and
 * the server denies `fleet:` to the Client role. Moving between destinations is the app's one page transition
 * (NavigationContext.openFleet → lib/motion.ts).
 */
export interface FleetShellApi {
    has: (perm: string) => boolean;
    open: (page: FleetPage | null, hull?: number | null, query?: FleetListQuery) => void;
    meId: number | null;
    /** The Hulls list's or Bookings' filters (or Setup's tab), as the address carries them. */
    query?: FleetListQuery;
    /** Change the list's filters in place: the entry is replaced, never pushed. */
    setQuery?: (query: FleetListQuery) => void;
    /** The destination a hull's record was opened from (its crumbs name it); null on a cold link. */
    from?: FleetPage | null;
    /** A fact about the page for the module header ("300 hulls · 266 shared"); null clears it. */
    setMeta?: (meta: string | null) => void;
    /** Open a diagram's record (or the live chain, `command`, or a berth map, `berth:<site>`). */
    openDiagram?: (id: string) => void;
    /** The open diagram read another way (its key), the entry replaced. */
    readAs?: (key: string) => void;
    /** The flow ⌘K named for this page (New diagram), and its clearing once run. */
    act?: FleetAct | null;
    clearAct?: () => void;
}

const NO_QUERY: FleetListQuery = Object.freeze({});

export default function FleetShell() {
    const { currentUser, hasPermission } = useAuth();
    const { orgMeta } = useData();
    const { fleetPage, fleetHull, fleetQuery, openFleet, replaceFleet, fleetDiagram: openDiagramId, openFleetDiagram, replaceFleetDiagram, fleetAct, clearFleetAct } = useNavigation();
    // A key that names no target (lib/addressable.ts diagramTargetOf) is no record: the landing, the address corrected.
    const diagramTarget = diagramTargetOf(openDiagramId);
    const fleetDiagram = diagramTarget ? openDiagramId ?? null : null;
    const badDiagramKey = openDiagramId != null && diagramTarget === null;
    const isClient = isClientTier(currentUser, orgMeta);
    // Every Fleet permission is read through here: a Client holds none of them, whatever a role grants.
    const has = useMemo(() => (perm: string) => !isClient && hasPermission(perm), [isClient, hasPermission]);
    const page = resolveFleetPage(fleetPage, has);
    // Where a hull's record was opened from, only while that same hull is open: leaving it forgets it, so arriving on it
    // again by Back, a notification or ⌘K reads as a cold link, never the old origin.
    const [opened, setOpened] = useState<{ hull: number; from: FleetPage | null } | null>(null);
    const [prevHull, setPrevHull] = useState<number | null>(fleetHull);
    if (prevHull !== fleetHull) {
        setPrevHull(fleetHull);
        if (prevHull !== null && opened?.hull === prevHull) setOpened(null);
    }
    const from = opened !== null && opened.hull === fleetHull ? opened.from : null;
    // A fact a destination states about itself for the header (Hulls: how many on record, how many shared).
    const [metaFor, setMetaFor] = useState<{ page: FleetPage; text: string } | null>(null);
    // The week ahead, for fleet staff on a destination: Bookings' count and the Overview's "needs you" read it once.
    const weekAhead = useWeekAhead(has('fleet:manage') && page !== null && fleetHull === null && fleetDiagram === null && page !== 'register' && page !== 'setup');
    const diagramShown = fleetHull === null && fleetDiagram !== null && canOpenFleetPage('diagrams', has);

    useEffect(() => {
        if (fleetHull === null && fleetDiagram === null && fleetPage !== null && page !== fleetPage) replaceFleet(page, null);
        // A diagram's record the viewer may not open: their landing, the address corrected.
        else if (fleetHull === null && fleetDiagram !== null && !canOpenFleetPage('diagrams', has)) replaceFleet(page, null);
        else if (fleetHull === null && badDiagramKey) replaceFleet(page, null);
    }, [fleetHull, fleetDiagram, fleetPage, page, replaceFleet, has, badDiagramKey]);

    const shown = fleetHull === null && fleetDiagram === null ? page : null;
    const query = fleetQuery ?? NO_QUERY;
    const open = useCallback((p: FleetPage | null, h: number | null = null, q?: FleetListQuery) => {
        if (h !== null) setOpened({ hull: h, from: shown });
        if (q === undefined) openFleet(p, h);
        else openFleet(p, h, q);
    }, [openFleet, shown]);
    const setMeta = useCallback((text: string | null) => {
        setMetaFor((m) => {
            if (shown === null) return m;
            if (text === null) return m?.page === shown ? null : m;
            return m?.page === shown && m.text === text ? m : { page: shown, text };
        });
    }, [shown]);
    const api: FleetShellApi = useMemo(() => ({
        has, open, meId: currentUser?.id ?? null, query, from, setMeta, openDiagram: openFleetDiagram, readAs: replaceFleetDiagram,
        act: fleetAct ?? null, clearAct: clearFleetAct,
        setQuery: (q: FleetListQuery) => replaceFleet(shown === 'setup' || shown === 'bookings' || shown === 'maintenance' ? shown : 'hulls', null, q),
    }), [has, open, currentUser?.id, query, from, setMeta, replaceFleet, shown, openFleetDiagram, replaceFleetDiagram, fleetAct, clearFleetAct]);

    // The shell's scroller opens each destination at its top, and a Back (from a hull's record too) lands where the reader was.
    const scrollerRef = useRef<HTMLDivElement>(null);
    useScrollResetOn(scrollerRef, page === null ? null : `fleet/${page}`);

    if (page === null) {
        return (
            <div className="h-full flex flex-col bg-ground" data-testid="fleet-view">
                <PageBar icon="fa-rocket" crumbs={[{ label: 'Fleet' }]} />
                <div className={FLEET_BODY}><p className="px-4 py-14 sm:px-6 text-[15px] font-semibold text-ink" data-testid="fleet-refused">{"You can't open Fleet."}</p></div>
            </div>
        );
    }

    if (fleetHull !== null) {
        return (
            <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="fleet-view" data-fleet-current="hull">
                <HullRecordPage key={fleetHull} hullId={fleetHull} shell={api} />
            </div>
        );
    }

    if (diagramShown && fleetDiagram !== null) {
        return (
            <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="fleet-view" data-fleet-current="diagram">
                {diagramTarget?.kind === 'command' ? <CommandDiagramPage shell={api} />
                    : diagramTarget?.kind === 'berth' ? <BerthMapPage key={diagramTarget.site} siteId={diagramTarget.site} shell={api} />
                        : diagramTarget?.kind === 'stored' ? <DiagramRecordPage key={diagramTarget.id} diagramId={diagramTarget.id} as={diagramTarget.as} shell={api} /> : null}
            </div>
        );
    }

    if (page === 'register' || page === 'setup') {
        return (
            <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="fleet-view" data-fleet-current={page}>
                <PageBar icon="fa-rocket" crumbs={underCrumbs(page, api)} />
                {page === 'register' ? <RegisterPage shell={api} /> : (
                    <div className="flex-1 min-h-0 overflow-y-auto">
                        <div className={FLEET_BODY} data-fleet-body=""><SetupPage shell={api} /></div>
                    </div>
                )}
            </div>
        );
    }

    return (
        <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="fleet-view" data-fleet-current={page}>
            <FleetHeader page={page} has={has} weekAhead={weekAhead} meta={metaFor?.page === page ? metaFor.text : null} onOpen={(p) => openFleet(p, null)} />
            <div ref={scrollerRef} className="flex-1 min-h-0 overflow-y-auto" data-shell-scroller="">
                {/* Centred like every other module (FLEET_BODY), on every destination. */}
                <div className={FLEET_BODY} data-fleet-body="">
                    <DestinationPage page={page} shell={api} weekAhead={weekAhead} />
                </div>
            </div>
        </div>
    );
}

function DestinationPage({ page, shell, weekAhead }: { page: FleetPage; shell: FleetShellApi; weekAhead: FleetRead<FleetCalendarView> }) {
    switch (page) {
        case 'overview': return <OverviewPage shell={shell} weekAhead={weekAhead} />;
        case 'hangar': return <HangarPage shell={shell} />;
        case 'hulls': return <HullsPage shell={shell} />;
        case 'bookings': return <BookingsPage shell={shell} />;
        case 'maintenance': return <MaintenancePage shell={shell} />;
        case 'diagrams': return <DiagramsPage shell={shell} />;
        default: return null;
    }
}

/** Register a hull sits under My hangar; Setup under Fleet. Each crumb goes back. */
function underCrumbs(page: 'register' | 'setup', api: FleetShellApi): PageCrumb[] {
    return [
        { label: 'Fleet', onClick: () => api.open(null) },
        ...(page === 'register' && api.has('fleet:manage_own') ? [{ label: FLEET_PAGE_META.hangar.label, onClick: () => api.open('hangar') }] : []),
        { label: FLEET_PAGE_META[page].label },
    ];
}

/**
 * The module header: FLEET_NAV's sections this viewer may open, in its one order, the one you are on current; Setup
 * (fleet:manage) and Register a hull (fleet:manage_own, the primary, last) as the header's actions, never sections.
 * My hangar carries its own Register a hull, so the header leaves it out there. One section draws no section row.
 */
function FleetHeader({ page, has, weekAhead, meta, onOpen }: { page: FleetPage; has: (perm: string) => boolean; weekAhead: FleetRead<FleetCalendarView>; meta: string | null; onOpen: (p: FleetPage) => void }) {
    const [nowMs] = useState(() => Date.now());
    const cal = weekAhead.state.status === 'ok' && weekAhead.state.data.bookings.status === 'ok' ? weekAhead.state.data.bookings.rows : null;
    const waiting = cal ? waitingRequests(cal, nowMs) : null;
    const sections: ModuleSection[] = FLEET_NAV.sections
        .filter((s) => canOpenFleetPage(s.key as FleetPage, has))
        .map((s) => {
            const key = s.key as FleetPage;
            return {
                key, label: s.label, icon: s.icon, purpose: s.purpose, current: key === page,
                onSelect: () => onOpen(key),
                href: formatAddress('/', { view: 'fleet', fleetPage: key }),
                ...(key === 'bookings' && waiting ? { count: waiting.length, urgent: waiting.some((b) => b.mineToAnswer) && has('fleet:manage_own') } : {}),
            };
        });
    const actions = (FLEET_NAV.actions ?? []).filter((a) => canOpenFleetPage(a.key as FleetPage, has) && !(a.key === 'register' && page === 'hangar'));
    return (
        <ModuleHeader
            icon={FLEET_NAV.icon}
            title={FLEET_NAV.label}
            meta={meta ?? undefined}
            sectionsLabel={FLEET_NAV.label}
            sections={sections}
            actions={actions.length > 0 ? (
                <>
                    {actions.map((a) => (
                        <ActionButton key={a.key} variant={a.key === 'register' ? 'primary' : 'ghost'} size="sm" className="max-md:min-h-11"
                            icon={<i className={`fa-solid ${a.icon} text-[11px]`} aria-hidden="true" />} onClick={() => onOpen(a.key as FleetPage)} data-testid={`fleet-${a.key}-open`}>
                            {a.label}
                        </ActionButton>
                    ))}
                </>
            ) : undefined}
        />
    );
}
