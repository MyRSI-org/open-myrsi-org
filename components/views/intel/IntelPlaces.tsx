import React, { useMemo, useState } from 'react';
import { FigureCard } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { INTEL_UPDATE_EVENT } from '../../../lib/intelRealtime';
import { INTEL_PLACE_RECENT_DAYS, type IntelPlaceRow } from '../../../lib/intelReads';
import { drawnPlaces, eachDrawn, landPlaces, placeFigures, placeName, placeRingPx, placeTree, type DrawnPlace } from './intelScreensModel';
import { IntelSkeleton, IntelUnavailable } from './intelStates';
import { useIntelRead } from './useIntelRead';
import MonoLabel from '../../shared/ui/surface/MonoLabel';
import PageBody from '../../shared/ui/surface/PageBody';
import Panel from '../../shared/ui/surface/Panel';

const PLACES_EVENTS = { events: [INTEL_UPDATE_EVENT] } as const;
const grouped = (n: number): string => n.toLocaleString('en-GB');
const plural = (n: number, one: string, many: string): string => `${grouped(n)} ${n === 1 ? one : many}`;

/**
 * By place, drawn to the Intelligence direction of 1 Dec. The catalogue places this reader's records were filed at, each with its
 * records, subjects and those seen in the last seven days within it. The counts are the server's (`intel_places`, the Index's
 * clearance, caveat and board gates), every one exact or the page says they could not be counted, never 0. The page draws only the
 * catalogue's bodies and landing zones (PLACE_DRAWN_KINDS: system, planet, moon, station, city); an orbit, an outpost or a point of
 * interest is never a node: its records sit in its nearest drawn ancestor's `within` and it is listed under that place, so what is
 * filed at it still opens the Index. A read-only schematic, sized by records (hidden on a phone), then the same tree as a list, the
 * accessible form. A place with records filed at it opens the Index filtered to exactly that place.
 */
export interface IntelPlacesProps {
    /** Open the Index filtered to this catalogue place (exactly that place, not the places within it). */
    onOpenPlace: (key: number) => void;
}

export default function IntelPlaces({ onOpenPlace }: IntelPlacesProps) {
    const read = useIntelRead<IntelPlaceRow[]>('intel_places', landPlaces, PLACES_EVENTS);
    const tops = useMemo(() => (read.data ? drawnPlaces(placeTree(read.data)) : null), [read.data]);
    const figures = useMemo(() => (read.data && tops ? placeFigures(read.data, tops) : null), [read.data, tops]);
    const waiting = read.status === 'loading' && !tops;
    const split = tops && tops.length > 1 ? tops.map((t) => `${placeName(t.row.name)} ${grouped(t.row.within.records)}`).join(' · ') : undefined;
    return (
        <div className="h-full overflow-y-auto bg-ground" data-testid="intel-places">
            <PageBody className="flex flex-col gap-4 pb-14 pt-5">
                {/* Named by its page tab above (the shell's, in one place for the Index section's pages). */}
                <h2 className="sr-only">By place</h2>
                <div className="grid gap-2.5 sm:grid-cols-3" data-testid="intel-places-figures">
                    <FigureCard label="Records" {...(waiting ? { figure: <PlacesWait /> } : { count: figures?.records ?? null })} sub={split ?? 'Filed at a catalogue place'} />
                    <FigureCard label={`Last ${INTEL_PLACE_RECENT_DAYS} days`} {...(waiting ? { figure: <PlacesWait /> } : { count: figures?.recent ?? null })} />
                    <FigureCard label="Places" {...(waiting ? { figure: <PlacesWait /> } : { count: figures?.places ?? null })} />
                </div>

                {tops && tops.length > 0 && <PlaceMap tops={tops} onOpenPlace={onOpenPlace} />}

                <Panel as="section" padding="none" aria-labelledby="intel-places-head">
                    <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line-2 px-4 py-3">
                        <MonoLabel as="h3" id="intel-places-head" size="sm" tone="accent" weight="semibold">Every place</MonoLabel>
                        <span className="text-[12px] text-mute">Most records first</span>
                    </header>
                    {waiting && <IntelSkeleton rows={5} label="Counting the places" className="p-4" />}
                    {!tops && read.status === 'error' && (
                        <div className="px-4 py-3.5"><IntelUnavailable what="the places" onRetry={read.retry} testId="intel-places-unavailable" /></div>
                    )}
                    {tops && tops.length === 0 && (
                        <p className="px-4 py-5 text-[13.5px] text-mute" data-testid="intel-places-empty">No record you can read names a place from the catalogue.</p>
                    )}
                    {tops && tops.length > 0 && (
                        <ul aria-label="Places" className="sf-stagger animate-rise divide-y divide-line-2" data-testid="intel-places-list">
                            {tops.map((n) => <PlaceItem key={n.row.key} node={n} onOpenPlace={onOpenPlace} />)}
                        </ul>
                    )}
                </Panel>
            </PageBody>
        </div>
    );
}

function PlacesWait() {
    return <span aria-label="Loading" className="block h-7 w-12 rounded-[6px] bg-well motion-safe:animate-pulse" />;
}

/** "Hurston: 181 records within, 4 in the last 7 days, 47 subjects." */
const placeWords = (row: IntelPlaceRow): string =>
    `${placeName(row.name)}: ${plural(row.within.records, 'record', 'records')} within, ${grouped(row.within.recent)} in the last ${INTEL_PLACE_RECENT_DAYS} days, ${plural(row.within.subjects, 'subject', 'subjects')}.`;

/**
 * The schematic: one block per top of the tree, its places in the server's order, each a ring whose AREA is its records
 * within. Not to scale and read-only; a place with records filed at it is a button that opens the Index on it. Hidden on
 * a phone, where the list below is the page.
 */
function PlaceMap({ tops, onOpenPlace }: { tops: readonly DrawnPlace[]; onOpenPlace: (key: number) => void }) {
    const max = Math.max(0, ...eachDrawn(tops).map((p) => p.row.within.records));
    return (
        <Panel as="section" padding="none" aria-labelledby="intel-places-map-head" className="hidden md:block" data-testid="intel-places-map">
            <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line-2 px-4 py-3">
                <MonoLabel as="h3" id="intel-places-map-head" size="sm" tone="accent" weight="semibold">Where records were filed</MonoLabel>
                <span className="text-[12px] text-mute">{`Ring area is records within · records · last ${INTEL_PLACE_RECENT_DAYS} days`}</span>
            </header>
            <div className="divide-y divide-line-2">
                {tops.map((top) => (
                    <div key={top.row.key} role="group" aria-label={`${placeName(top.row.name)}: places with records`} className="flex items-start gap-6 overflow-x-auto px-5 py-5" data-place-map={top.row.key}>
                        <MapNode place={top} max={max} onOpenPlace={onOpenPlace} lead />
                        {top.children.length > 0 && (
                            <div className="flex min-w-0 flex-1 flex-wrap items-start gap-x-8 gap-y-6 border-l border-line-2 pl-6">
                                {top.children.map((body) => (
                                    <div key={body.row.key} className="flex flex-col items-center gap-3">
                                        <MapNode place={body} max={max} onOpenPlace={onOpenPlace} />
                                        {body.children.length > 0 && (
                                            <div className="flex flex-col items-center gap-3 border-t border-line-2 pt-3">
                                                {/* Everything drawn at the body, a station at one of its moons included, in the tree's order. */}
                                                {eachDrawn(body.children).map((at) => <MapNode key={at.row.key} place={at} max={max} onOpenPlace={onOpenPlace} />)}
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                ))}
            </div>
        </Panel>
    );
}

function MapNode({ place, max, onOpenPlace, lead = false }: { place: DrawnPlace; max: number; onOpenPlace: (key: number) => void; lead?: boolean }) {
    const { row } = place;
    const size = placeRingPx(row.within.records, max);
    const body = (
        <>
            <span aria-hidden="true" className="grid place-items-center rounded-full border border-line-strong bg-panel-2" style={{ width: size, height: size }}>
                <span className={cx('rounded-full', lead ? 'size-2.5 bg-ink' : 'size-1.5 bg-ink-2')} />
            </span>
            <span className={cx('max-w-[9rem] truncate font-semibold text-ink', lead ? 'text-[13.5px]' : 'text-[12.5px]')}>{placeName(row.name)}</span>
            <span className="font-mono text-[11px] tabular-nums text-mute">{`${grouped(row.within.records)} · ${grouped(row.within.recent)}`}</span>
        </>
    );
    const box = 'flex w-[9.5rem] shrink-0 flex-col items-center gap-1.5 rounded-[10px] px-1.5 py-1.5 text-center';
    return row.here.records > 0
        ? (
            <button
                type="button"
                onClick={() => onOpenPlace(row.key)}
                aria-label={`${placeWords(row)} Open the ${plural(row.here.records, 'record', 'records')} filed here in the Index.`}
                className={cx(box, 'transition-colors hover:bg-ghost focus-visible:outline-2 focus-visible:outline-accent-line')}
                data-place-node={row.key}
            >
                {body}
            </button>
        )
        : <div className={box} data-place-node={row.key}>{body}</div>;
}

function OpenHere({ row, label }: { row: IntelPlaceRow; label: string }) {
    return (
        <>
            {label}
            <i aria-hidden="true" className="fa-solid fa-arrow-right text-[10px]" />
            <span className="sr-only">{` (${placeName(row.name)})`}</span>
        </>
    );
}

const OPEN_BUTTON = 'inline-flex min-h-8 max-md:min-h-11 shrink-0 items-center gap-1.5 rounded-md border border-line px-2.5 text-[12px] text-ink-2 hover:border-line-strong hover:text-ink focus-visible:outline-2 focus-visible:outline-accent';

function PlaceItem({ node, onOpenPlace }: { node: DrawnPlace; onOpenPlace: (key: number) => void }) {
    const { row, children, rolled, depth } = node;
    // The tops of the tree open on their next level; deeper levels open on request.
    const [open, setOpen] = useState(depth === 0);
    const name = placeName(row.name);
    const listId = `intel-place-${row.key}-within`;
    const withinOnly = row.here.records !== row.within.records;
    const opens = children.length > 0 || rolled.length > 0;
    return (
        <li data-place={row.key}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5" style={{ paddingLeft: `${1 + depth * 1.25}rem` }}>
                {opens ? (
                    <button
                        type="button"
                        aria-expanded={open}
                        aria-controls={listId}
                        aria-label={`${open ? 'Hide' : 'Show'} the places within ${name}`}
                        onClick={() => setOpen((o) => !o)}
                        className="grid h-7 w-7 max-md:h-11 max-md:w-11 shrink-0 place-items-center rounded-md text-dim hover:bg-ghost hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
                    >
                        <i aria-hidden="true" className={cx('fa-solid fa-chevron-right text-[10px] transition-transform duration-150', open && 'rotate-90')} />
                    </button>
                ) : <span aria-hidden="true" className="w-7 max-md:w-11 shrink-0" />}
                <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-semibold text-ink">{name}</span>
                    {row.path && row.path !== row.name && <span className="block truncate font-mono text-[10.5px] tracking-[0.02em] text-dim">{row.path}</span>}
                </span>
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums text-ink-2" data-testid="intel-place-counts">
                    <span>{plural(row.within.records, 'record', 'records')}</span>
                    <span>{plural(row.within.subjects, 'subject', 'subjects')}</span>
                    <span className="text-dim">{`${grouped(row.within.recent)} recent`}</span>
                </span>
                {row.here.records > 0 && (
                    <button
                        type="button"
                        onClick={() => onOpenPlace(row.key)}
                        aria-label={`Open the subjects filed at ${name} in the Index`}
                        className={OPEN_BUTTON}
                        data-testid="intel-place-open"
                    >
                        {withinOnly ? `${plural(row.here.records, 'record', 'records')} here` : 'Index'}
                        <i aria-hidden="true" className="fa-solid fa-arrow-right text-[10px]" />
                    </button>
                )}
            </div>
            {opens && open && (
                <ul id={listId} aria-label={`Places within ${name}`} className="divide-y divide-line-2 border-t border-line-2">
                    {children.map((c) => <PlaceItem key={c.row.key} node={c} onOpenPlace={onOpenPlace} />)}
                    {rolled.map((r) => (
                        <li key={r.key} data-place-rolled={r.key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2" style={{ paddingLeft: `${1 + (depth + 1) * 1.25 + 2.5}rem` }}>
                            <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-2">{placeName(r.name)}</span>
                            <span className="font-mono text-[11px] tabular-nums text-mute">{plural(r.here.records, 'record', 'records')}</span>
                            <button type="button" onClick={() => onOpenPlace(r.key)} className={OPEN_BUTTON} data-testid="intel-place-open-rolled">
                                <OpenHere row={r} label="Index" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </li>
    );
}
