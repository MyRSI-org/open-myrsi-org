import React from 'react';
import { ActionButton, MonoLabel, PageBar, type PageCrumb } from '../../../shared/ui';
import { landGroups } from '../fleetReads';
import { fleetQuery, useFleetRead } from '../useFleetRead';
import { FLEET_BODY, FLEET_PAGE_META } from '../shell/fleetPages';
import { BlockSkeleton, Unavailable } from '../shell/states';
import type { FleetShellApi } from '../shell/FleetShell';
import { ReadingTree } from './DiagramReading';
import { chainOrder, landBerthMap, liveTile, outsideWords, readingArea, type ReadingPlace } from './readingModel';
import GlanceTree, { GlanceSummary } from './GlanceTree';
import { glanceOfPlaces } from './glanceModel';
import { useConfig } from '../../../../contexts/ConfigContext';

/**
 * The two live diagrams; CommandDiagramPage `?view=fleet&diagram=command`; the chain of command
 * (`fleet_command_diagram`, fleet_groups as the
 *                       Groups tab reads it): each group with its commander and its hulls, "No hulls" on an empty one, a hull
 *                       kept private counted in its group, never named; "Not in this structure" counts the shared hulls in no
 *                       group, and fleet staff get Place them (Setup › Command groups, where it is edited). BerthMapPage
 *                       `?view=fleet&diagram=berth&site=<id>`: one site's berths (`fleet_berth_diagram`), each with the hulls
 *                       on it (never a private one: it would place it); a site with no berth of this org is not found. Both
 *                       are read-only drawings (fleet:view, Diagrams' own gate), read again on any Fleet signal; no print.
 *                       Fleet at a glance (w6-fleet): the chain is drawn as the structure tree (GlanceTree) under the fleet's
 *                       band, the same tree a stored diagram reads as, keeping its layout for the tab as that one does (a
 *                       hull's record and Back); the hulls in no group are counted below it with Place them for fleet staff.
 */
function crumbsFor(shell: FleetShellApi, label: string): PageCrumb[] {
    return [
        { label: 'Fleet', onClick: () => shell.open(null), hideNarrow: true },
        ...(shell.has(FLEET_PAGE_META.diagrams.permission) ? [{ label: FLEET_PAGE_META.diagrams.label, onClick: () => shell.open('diagrams') }] : []),
        { label },
    ];
}

function LiveFrame({ shell, title, kind, children }: { shell: FleetShellApi; title: string; kind: string; children: React.ReactNode }) {
    return (
        <div className="h-full flex flex-col overflow-hidden" data-testid="diagram-live">
            <PageBar icon="fa-rocket" crumbs={crumbsFor(shell, title)} meta="Live" />
            <div className="flex-1 min-h-0 overflow-y-auto">
                <div className={FLEET_BODY} data-fleet-body="">
                    <div className="px-4 py-5 md:px-6 md:py-6 flex flex-col gap-4">
                        <div className="flex flex-wrap items-center gap-3">
                            <MonoLabel as="span" size="xs" tone="accent" weight="semibold" className="tracking-[0.14em]">{kind}</MonoLabel>
                        </div>
                        {children}
                    </div>
                </div>
            </div>
        </div>
    );
}

export function CommandDiagramPage({ shell }: { shell: FleetShellApi }) {
    const { brandingConfig } = useConfig();
    const read = useFleetRead(fleetQuery('fleet_command_diagram'), landGroups);
    const view = read.state.status === 'ok' ? read.state.data : null;
    let body: React.ReactNode;
    if (read.state.status === 'loading') body = <BlockSkeleton rows={5} label="Loading the chain of command" />;
    else if (!view || view.groups.status !== 'ok') body = <Unavailable what="the chain of command" onRetry={read.reload} />;
    else {
        const places: ReadingPlace[] = chainOrder(view.groups.rows).map((g) => ({
            key: `g:${g.id}`, parentKey: g.parentId === null ? null : `g:${g.parentId}`, kind: 'group', name: g.name, type: g.type, commanderId: g.commanderId,
            site: null, hollow: null, withheld: g.withheld,
            tiles: g.hulls.map(({ hull }) => { const tile = liveTile(hull); return { id: `h:${hull.id}`, tile, area: readingArea({ tile }) }; }),
        }));
        const tree = glanceOfPlaces(places, []);
        const unplaced = view.unplaced.status === 'ok' ? view.unplaced.count : 0;
        body = (
            <>
                <GlanceSummary counts={tree.counts} label="In the chain of command" />
                <GlanceTree tree={tree} label="Chain of command" rootName={brandingConfig?.name?.trim() || 'Chain of command'} rootLine="Chain of command · Live"
                    onOpenHull={(id) => shell.open(null, id)} memoryKey={`${shell.meId ?? 0}|command`} data-testid="diagram-command" />
                {unplaced > 0 && (
                    <section className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-dashed border-line-strong px-3 py-2.5" aria-label={outsideWords(unplaced, 'hull')} data-reading-outside="">
                        <MonoLabel as="h3" size="xs" tone="accent" weight="semibold" className="m-0 tracking-[0.14em]">{outsideWords(unplaced, 'hull')}</MonoLabel>
                        {shell.has('fleet:manage') && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => shell.open('setup', null, { tab: 'groups' })} data-testid="reading-place-them">Place them</ActionButton>}
                    </section>
                )}
                {view.unplaced.status !== 'ok' && <Unavailable what="the hulls in no group" onRetry={read.reload} />}
            </>
        );
    }
    return <LiveFrame shell={shell} title="Chain of command" kind="Live · Command">{body}</LiveFrame>;
}

export function BerthMapPage({ siteId, shell }: { siteId: number; shell: FleetShellApi }) {
    const read = useFleetRead(fleetQuery('fleet_berth_diagram', { site: siteId }), landBerthMap);
    const view = read.state.status === 'ok' ? read.state.data : null;
    let body: React.ReactNode;
    if (read.state.status === 'loading') body = <BlockSkeleton rows={4} label="Loading the berth map" />;
    else if (read.state.status === 'missing') body = <p className="py-10 text-[15px] font-semibold text-ink" data-testid="diagram-missing">Berth map not found.</p>;
    else if (!view || view.berths.status !== 'ok') body = <Unavailable what="the berths" onRetry={read.reload} />;
    else {
        const places: ReadingPlace[] = view.berths.rows.map((b) => ({
            key: `b:${b.id}`, parentKey: null, kind: 'berth', name: b.name, type: null, commanderId: null, site: null, hollow: null,
            tiles: b.hulls.map((hull) => { const tile = liveTile(hull); return { id: `h:${hull.id}`, tile, area: readingArea({ tile }) }; }),
        }));
        body = <ReadingTree label={`${view.site.name} · Berth map`} places={places} outside={[]} withheld={0} data-testid="diagram-berth-map" />;
    }
    return <LiveFrame shell={shell} title={view?.site.name ?? 'Berth map'} kind="Live · Berth map">{body}</LiveFrame>;
}
