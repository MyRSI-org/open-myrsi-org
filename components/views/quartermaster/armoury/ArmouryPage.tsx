import React, { useEffect, useMemo, useState } from 'react';
import { ActionButton, Chip, Comb, FilterBar, MonoLabel, PlaceLabel, Popover, Refreshing, StatusChip, Tally, type BarFacet } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { conditionWords } from '../../../shared/ui/surface/logisticsMeasure';
import { useData } from '../../../../contexts/DataContext';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useNavigation } from '../../../../contexts/NavigationContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { activePlaces, useQuartermaster } from '../../../../contexts/QuartermasterContext';
import { REALTIME_RECONNECTED_EVENT } from '../../../../contexts/DataCoreContext';
import { withViewTransition } from '../../../../lib/motion';
import type { QmCatalogCategory } from '../../../../types';
import { LogisticsBody, TOOL_BUTTON } from '../../logistics/LogisticsFrame';
import { PageUnavailable, PanelLoading } from '../../logistics/HubPanel';
import { grouped } from '../../logistics/logisticsModel';
import RowNumberEditor from '../../logistics/RowNumberEditor';
import { isRemembered } from '../../../../hooks/useReadMemory';
import { useRead, useWindowSignals } from '../../logistics/useRead';
import { isQmFirstRun } from '../../places/placeHelpers';
import type { CombCondition } from '../../../shared/ui/surface/logisticsMeasure';
import type { QmPageProps } from '../QuartermasterView';
import { ARMOURY_CAP, fetchInventory, fetchShelf } from '../qmReads';
import {
    CATEGORY_ICON, CATEGORY_LABEL, CATEGORY_ORDER, QM_PAGE_VIEW, busiestPlace, combWords, drawLine, filterItems, groupShelf, issueLine, landingPlace,
    itemKey, kitLevelInput, lastMovementWords, levelsOf, openUnitAsks, shelfItems, type ShelfGroup, type ShelfItem,
} from '../qmModel';
import { readStoredPlace, storePlace, type PlaceChoice } from './placeChoice';

const QM_SIGNAL = 'app:realtime:qm-armory-refresh';
/** One table from 48rem (name · on the shelf · condition · level · acts), a card per item below it. */
const ROW_GRID = '@min-[48rem]:grid-cols-[minmax(0,1.2fr)_minmax(12.75rem,1.1fr)_minmax(0,0.85fr)_minmax(0,0.8fr)_10.5rem]';
const CONDITIONS: CombCondition[] = ['good', 'worn', 'damaged', 'broken'];
/** One tooth per unit up to here on the shelf; past it the comb is a strip, so a long line keeps its column. */
const SHELF_TEETH = 12;

type Choice = PlaceChoice;

/**
 * 1f — the armoury: a shelf, read by place. The place leads (its name large, what is below its level, what is out), then
 * the kit by category, each item a comb of its units by condition against the level kept of it there. Issue is the
 * quartermaster's gesture on every row (Restock where the item is below its level); a member asks instead. Every place
 * reads the org's whole armoury, each row naming its place and no level (a level is per place). A cut read says so, and
 * a failed level read says so rather than "No level".
 */
export default function ArmouryPage({ can, actions, rev, mine, header, tabs }: QmPageProps) {
    const { rpcAction } = useData();
    const { qmPlace, openQuartermaster, replaceStoreItem, storeItem: namedItem } = useNavigation();
    const storeItem = namedItem ?? null;
    const { places, placesStatus, placesArchivedCount } = useQuartermaster();
    const [choice, setChoice] = useState<Choice | null>(() => readStoredPlace());
    const [q, setQ] = useState('');
    const [condition, setCondition] = useState<CombCondition | null>(null);
    const [category, setCategory] = useState<QmCatalogCategory | null>(null);
    const [belowOnly, setBelowOnly] = useState(false);
    const [freeOnly, setFreeOnly] = useState(false);
    const exporter = useArmouryExport();
    // A member's own asks waiting (qm_mine, their own, read once for Quartermaster's pages): the head says how many,
    // beside what is free to ask for.
    const asker = !can.manage && can.request;
    const asks = asker && mine.state.status === 'ok' && mine.state.data.issuances.state === 'ok'
        ? mine.state.data.issuances.data.filter((i) => i.status === 'requested').length + (openUnitAsks(mine.state.data) ?? 0) : null;

    // Every place, once: the pills' counts, the first-run rule, and the rows themselves while the org's lines fit one read.
    const all = useRead(() => fetchInventory(rpcAction, null), can.view, `all:${rev}`, { query: 'qm_inventory' });
    // The armoury as it was when last read (going back to it): drawn as Refreshing, with no act on a row, and neither the
    // address nor the stored place is corrected by it.
    const refreshing = isRemembered(all.state);
    useWindowSignals(all.reload, [QM_SIGNAL, REALTIME_RECONNECTED_EVENT]);
    const allRows = all.state.status === 'ok' ? all.state.data.rows : null;
    const allCut = all.state.status === 'ok' && all.state.data.cut;

    const live = useMemo(() => activePlaces(places), [places]);
    // The item the address names (a search's stock row): a catalogue row's id, or `line-<id>` for a typed name, found in the
    // every-place read. Named, the page reads every place (unless the address names one too) and an Item facet holds it; an
    // item the read does not hold opens the page as it is and corrects the address.
    const namedKey = useMemo(() => {
        if (storeItem === null || !allRows) return null;
        const line = /^line-(\d+)$/.exec(storeItem);
        if (line) {
            const row = allRows.find((r) => r.id === Number(line[1]) && r.catalogId === null && !r.isArchived);
            return row?.customName ? itemKey(null, row.customName) : null;
        }
        const id = Number(storeItem);
        return allRows.some((r) => r.catalogId === id && !r.isArchived) ? itemKey(id, null) : null;
    }, [storeItem, allRows]);
    useEffect(() => {
        if (storeItem !== null && allRows && !refreshing && namedKey === null) replaceStoreItem('quartermaster', null);
    }, [storeItem, allRows, refreshing, namedKey, replaceStoreItem]);
    // Items per place (an item's condition lines count once), the same figure the place's head calls lines.
    const allItems = useMemo(() => (allRows ? shelfItems(allRows, null) : []), [allRows]);
    const counts = useMemo(() => {
        const m = new Map<number, number>();
        for (const it of allItems) if (it.placeId !== null) m.set(it.placeId, (m.get(it.placeId) ?? 0) + 1);
        return m;
    }, [allItems]);
    // The place: the address, else the viewer's last pick, else the place holding the most kit; only a place the org
    // has (a live place, or one holding kit). An unknown, foreign or archived id falls through and is dropped.
    const known = useMemo(() => (allRows ? [...live.map((p) => p.id), ...counts.keys()].map((id) => ({ id })) : null), [allRows, live, counts]);
    const busiest = useMemo(() => busiestPlace(allItems), [allItems]);
    // Before the every-place read lands, a named place the places list already has is taken at once (its levels read in
    // parallel); anything else waits for the read (the busiest place, or a place known only by its kit).
    const named = qmPlace ?? (typeof choice === 'number' ? choice : null);
    const early = !allRows && placesStatus === 'ready' && named !== null && live.some((p) => p.id === named);
    const landing = early ? landingPlace(qmPlace, choice, live, null) : landingPlace(qmPlace, choice, known, busiest);
    const picked: Choice | null = namedKey !== null && qmPlace === null ? 'all' : landing.pick;
    useEffect(() => {
        // The stored pick is a per-viewer convenience: a bad one is forgotten (landingPlace already passed over it).
        if (refreshing) return;
        if (landing.storedBad) storePlace(null);
        if (landing.addressBad) openQuartermaster(QM_PAGE_VIEW.armoury, { place: null });
    }, [refreshing, landing.storedBad, landing.addressBad, openQuartermaster]);
    // The place the page opens on by itself (the one holding the most kit): the Place facet rests there, so a first
    // visit never reads as a filter someone set; a place the viewer picks is set, and its clear comes back here.
    const opening = allRows ? landingPlace(null, null, known, busiest).pick : null;
    const placeDefault = typeof opening === 'number' ? opening : null;
    const placeId = typeof picked === 'number' ? picked : null;
    const place = placeId !== null ? places.find((p) => p.id === placeId) ?? null : null;

    // One place: its rows come from the every-place read unless that read was cut; its levels from the shelf read. An
    // answer for another place (the last one, still on screen while the new read runs) is never drawn under this name.
    const own = useRead(async () => ({ placeId, ...(await fetchInventory(rpcAction, placeId)) }), placeId !== null && allCut, `p:${placeId}:${rev}`);
    // The levels are read for the place on screen, and for it still while a remembered list that was forgotten (a kit event) is
    // read again: the list landing on the same place reads them no second time; the event's own relay reads them again.
    // The place held stands only while the pick is still that place: Every place lets it go.
    const [shelfAt, setShelfAt] = useState<number | null>(placeId);
    if (placeId !== null && placeId !== shelfAt) setShelfAt(placeId);
    if (picked === 'all' && shelfAt !== null) setShelfAt(null);
    const shelfPlace = placeId ?? (all.state.status === 'loading' && picked !== 'all' ? shelfAt : null);
    const shelf = useRead(() => fetchShelf(shelfPlace as number), shelfPlace !== null, `s:${shelfPlace}:${rev}`);
    useWindowSignals(() => { own.reload(); shelf.reload(); }, [QM_SIGNAL, REALTIME_RECONNECTED_EVENT]);

    const ownState = own.state.status === 'ok' && own.state.data.placeId !== placeId ? { status: 'loading' as const } : own.state;
    const rowsState = placeId !== null && allCut ? ownState : all.state;
    const seen = rowsState.status === 'ok'
        ? (placeId !== null ? rowsState.data.rows.filter((r) => r.locationId === placeId) : rowsState.data.rows)
        : null;
    // A place with nothing in a remembered answer is not known to be empty: the read is on its way.
    const rows = refreshing && seen !== null && seen.length === 0 ? null : seen;
    const rowsCut = rowsState.status === 'ok' && rowsState.data.cut;
    const shelfHere = placeId !== null && shelf.state.status === 'ok' && shelf.state.data.placeId === placeId ? shelf.state.data : null;
    const levels = shelfHere ? levelsOf(shelfHere) : null;
    const levelsFailed = placeId !== null && shelf.state.status === 'unavailable';
    const items = useMemo(() => (rows ? shelfItems(rows, levels) : []), [rows, levels]);
    const below = items.filter((i) => i.levelState === 'below').length;
    const free = items.filter((i) => i.here > 0).length;
    // A strip with no level reads against the place's largest line.
    const largest = items.reduce((n, i) => Math.max(n, i.here), 0);
    const shown = useMemo(() => {
        const f = filterItems(items, { q, condition: condition ?? 'all', category: category ?? 'all' });
        return f.filter((i) => (!belowOnly || i.levelState === 'below') && (!freeOnly || i.here > 0) && (namedKey === null || i.key === namedKey));
    }, [items, q, condition, category, belowOnly, freeOnly, namedKey]);
    const groups = useMemo(() => groupShelf(shown), [shown]);

    const pick = (c: Choice) => {
        storePlace(c);
        withViewTransition(() => {
            setChoice(c);
            setBelowOnly(false);
            setFreeOnly(false);
            openQuartermaster(QM_PAGE_VIEW.armoury, { place: c === 'all' ? null : c, ...(namedKey !== null ? { item: storeItem } : {}) });
        });
    };

    const firstRun = allRows !== null && isQmFirstRun({ placesStatus, activeCount: live.length, archivedCount: placesArchivedCount, totalItems: allRows.length });
    const placeName = picked === 'all' ? 'Every place' : place?.name ?? allItems.find((i) => i.placeId === placeId)?.placeName ?? null;
    const lines = items.length;
    // The head's figures wait for the read: none of a remembered shelf's is said outside the list that is marked.
    const counted = rows !== null && !refreshing;
    const filtering = q.trim() !== '' || condition !== null || category !== null || belowOnly || freeOnly || namedKey !== null;
    // Back to where the page opens by itself: the stored pick and the address's place are forgotten.
    const toOpening = () => {
        storePlace(null);
        withViewTransition(() => {
            setChoice(null);
            setBelowOnly(false);
            setFreeOnly(false);
            openQuartermaster(QM_PAGE_VIEW.armoury, { place: null });
        });
    };
    const placeSet = (typeof picked === 'number' ? picked : null) !== placeDefault;
    const clear = () => {
        if (placeSet || namedKey !== null) toOpening();
        withViewTransition(() => { setQ(''); setCondition(null); setCategory(null); setBelowOnly(false); setFreeOnly(false); });
    };
    const namedName = namedKey !== null ? allItems.find((i) => i.key === namedKey)?.name ?? null : null;

    // The bar: the search, then Place (the shelf you read, its kit counted; Every place is the unset choice), Condition
    // and Category, each a round facet that names its value; Clear all once anything is narrowed.
    const placeOptions = [...live].sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0) || a.name.localeCompare(b.name))
        .map((p) => ({ value: p.id, label: p.name, count: allCut ? null : counts.get(p.id) ?? 0 }));
    const facets: BarFacet[] = [
        ...(namedKey !== null && namedName !== null ? [{
            key: 'item', name: 'Item', icon: 'fa-cube', anyLabel: 'Every item', value: namedKey,
            options: [{ value: namedKey, label: namedName }],
            onChange: (v: string | number | null) => { if (v === null) withViewTransition(() => openQuartermaster(QM_PAGE_VIEW.armoury, { place: qmPlace, item: null })); },
        }] : []),
        ...((live.length > 0 || counts.size > 0) ? [{
            key: 'place', name: 'Place', icon: 'fa-location-dot', anyLabel: 'Every place', anyCount: allCut ? null : allItems.length,
            value: typeof picked === 'number' ? picked : null, defaultValue: placeDefault, options: placeOptions,
            onChange: (v: string | number | null) => (v !== null && v === placeDefault ? toOpening() : pick(v === null ? 'all' : Number(v))),
        }] : []),
        {
            key: 'condition', name: 'Condition', anyLabel: 'Any condition', value: condition,
            options: CONDITIONS.map((c) => ({ value: c, label: c[0].toUpperCase() + c.slice(1) })),
            onChange: (v: string | number | null) => withViewTransition(() => setCondition(v === null ? null : v as CombCondition)),
        },
        {
            key: 'category', name: 'Category', anyLabel: 'Every category', value: category,
            options: CATEGORY_ORDER.map((c) => ({ value: c, label: CATEGORY_LABEL[c] })),
            onChange: (v: string | number | null) => withViewTransition(() => setCategory(v === null ? null : v as QmCatalogCategory)),
        },
    ];

    return (
        <>
            {header(QM_PAGE_VIEW.armoury, {
                more: !firstRun && allRows ? [
                    { key: 'csv', label: 'Export CSV', icon: 'fa-download', onSelect: exporter.run, busy: exporter.busy },
                    ...(can.manage ? [{ key: 'add', label: 'Add stock', icon: 'fa-plus', onSelect: actions.createStock }] : []),
                ] : undefined,
            })}
            <LogisticsBody tabs={tabs(QM_PAGE_VIEW.armoury)}>
                {all.state.status === 'loading' && <div className="rounded-[13px] border border-line bg-panel"><PanelLoading rows={6} label="Loading the armoury" /></div>}
                {all.state.status === 'unavailable' && <PageUnavailable what="the armoury" onRetry={all.reload} />}
                {firstRun && <FirstRun can={can} onPlace={actions.addPlace} onStock={actions.createStock} />}
                {allRows && !firstRun && (
                    <>
                        <FilterBar
                            label="Filter the armoury"
                            search={{ value: q, onChange: setQ, placeholder: 'Search name, type, maker', label: 'Search the armoury' }}
                            facets={facets}
                            count={rows ? { shown: shown.length, total: items.length, noun: 'items', nounOne: 'item', order: 'by category' } : undefined}
                            onClearAll={clear}
                            refreshing={refreshing}
                        />
                        <ShelfHead
                            name={placeName ?? 'This place'}
                            path={place?.platformPath ?? null}
                            every={picked === 'all'}
                            waiting={refreshing}
                            lines={counted ? lines : null}
                            here={counted ? items.reduce((n, i) => n + i.here, 0) : null}
                            out={counted ? items.reduce((n, i) => n + (i.consumable ? 0 : i.out), 0) : null}
                            below={levels && !refreshing ? below : null}
                            belowOnly={belowOnly}
                            onBelow={() => withViewTransition(() => setBelowOnly((v) => !v))}
                            asker={asker ? { free: counted ? free : null, freeOnly, onFree: () => withViewTransition(() => setFreeOnly((v) => !v)), asks, onAsks: () => openQuartermaster(QM_PAGE_VIEW.record) } : null}
                        />
                        {(rowsState.status === 'loading' || (refreshing && (rows === null || groups.length === 0))) && <div className="rounded-[13px] border border-line bg-panel"><PanelLoading rows={5} label="Loading the shelf" /></div>}
                        {rowsState.status === 'unavailable' && <PageUnavailable what="this shelf" onRetry={own.reload} />}
                        {rows && !(refreshing && groups.length === 0) && (
                            <>
                                {levelsFailed && (
                                    <p role="status" className="inline-flex flex-wrap items-center gap-2 text-[12px] text-mute">
                                        <StatusChip word="Unavailable" size="sm" /> Levels didn&apos;t load.
                                        <ActionButton variant="link" size="sm" onClick={shelf.reload}>Try again</ActionButton>
                                    </p>
                                )}
                                {items.length === 0 ? (
                                    <section className="lg-panel rounded-[13px] border border-line bg-panel px-5 py-5 flex flex-wrap items-center gap-3">
                                        <p className="min-w-0 flex-1 text-[13px] text-mute">Nothing on this shelf yet.</p>
                                        {picked !== 'all' && !allCut && allItems.length > 0 && (
                                            <ActionButton variant="link" size="sm" onClick={() => pick('all')}>{`${grouped(allItems.length)} ${allItems.length === 1 ? 'line' : 'lines'} at other places`}</ActionButton>
                                        )}
                                    </section>
                                ) : groups.length === 0 ? (
                                    <section className="lg-panel rounded-[13px] border border-line bg-panel px-5 py-5 flex flex-wrap items-center gap-3">
                                        <p className="min-w-0 flex-1 text-[13px] text-mute">Nothing matches.</p>
                                        <ActionButton variant="link" size="sm" onClick={clear}>Clear</ActionButton>
                                    </section>
                                ) : (
                                    <div aria-busy={refreshing || undefined} className="flex flex-col gap-3" data-testid="armoury-shelf">
                                        {groups.map((g, gi) => (
                                            <Group key={g.category} group={g} index={gi} open={gi === 0 || g.below > 0 || groups.length <= 3 || filtering} every={picked === 'all'} largest={largest} can={refreshing ? { ...can, manage: false, request: false } : can} actions={actions} />
                                        ))}
                                        {/* The cut is the answer's: off a remembered one it sits in the region marked busy, with the mark. */}
                                        {rowsCut && (
                                            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-warn" data-testid="armoury-cut">
                                                Showing the newest {grouped(ARMOURY_CAP)} lines.
                                                {refreshing && <Refreshing />}
                                            </p>
                                        )}
                                    </div>
                                )}
                                {rowsCut && groups.length === 0 && <p className="text-[12px] text-warn">Showing the newest {grouped(ARMOURY_CAP)} lines.</p>}
                            </>
                        )}
                    </>
                )}
            </LogisticsBody>
        </>
    );
}

/** A member's side of the head: what is free to ask for here (a press shows only those) and their own asks waiting. */
interface AskerHead { free: number | null; freeOnly: boolean; onFree: () => void; asks: number | null; onAsks: () => void }

/**
 * The place, first and large: its name, what is held and out, and the figure that needs the viewer. A quartermaster's
 * is what is below its level; a member's is what is free to ask for, with their own asks waiting under the name and
 * Below level as a quiet pill. Each figure presses to show only those rows. `waiting`: the shelf is its last answer's, so
 * its figures (null) are on their way.
 */
function ShelfHead({ name, path, every, waiting, lines, here, out, below, belowOnly, onBelow, asker }: {
    name: string;
    path: string | null;
    every: boolean;
    waiting: boolean;
    lines: number | null;
    here: number | null;
    out: number | null;
    below: number | null;
    belowOnly: boolean;
    onBelow: () => void;
    asker: AskerHead | null;
}) {
    const figure = (tone: 'warn' | 'accent', label: string, value: number, on: boolean, onPress: () => void, testId: string) => (
        <button
            type="button"
            aria-pressed={on}
            onClick={onPress}
            data-testid={testId}
            className={cx(
                'group flex min-w-[11rem] flex-col justify-center gap-1 border-t @min-[44rem]:border-t-0 @min-[44rem]:border-l border-line-2 px-5 py-4 md:px-6 text-left transition-colors duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent active:scale-[0.99]',
                tone === 'warn' ? 'bg-warn/8 hover:bg-warn/12 aria-pressed:bg-warn/15' : 'bg-accent-soft hover:bg-accent/15 aria-pressed:bg-accent/20',
                on && (tone === 'warn' ? 'shadow-[inset_0_-2px_0_var(--sf-warn)]' : 'shadow-[inset_0_-2px_0_var(--color-accent)]'),
            )}
        >
            <MonoLabel size="xs" tone={tone === 'warn' ? 'warn' : 'accent'}>{label}</MonoLabel>
            <span className={cx('text-[26px] font-bold leading-none tabular-nums', tone === 'warn' ? 'text-warn' : 'text-accent')}>{grouped(value)}</span>
            <span className="font-mono text-[11px] text-dim group-hover:text-ink">{on ? 'Show all' : 'Show them'}</span>
        </button>
    );
    return (
        <section aria-label={name} aria-busy={waiting || undefined} data-testid="armoury-head" className="lg-panel overflow-hidden rounded-[13px] border border-line bg-panel grid grid-cols-1 @min-[44rem]:grid-cols-[minmax(0,1fr)_auto]">
            <div className="flex flex-wrap items-center gap-x-8 gap-y-4 px-5 py-4 md:px-6 bg-linear-150 from-accent-soft to-panel to-70%">
                <div className="min-w-0 flex-1 basis-56">
                    {every
                        ? <p className="text-[19px] font-bold tracking-[-0.01em] text-ink">{name}</p>
                        : <PlaceLabel name={name} path={path} truncate={false} className="[&>span:last-child]:text-[19px] [&>span:last-child]:font-bold" />}
                    {asker && ((asker.asks ?? 0) > 0 || (below ?? 0) > 0) && (
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                            {asker.asks !== null && asker.asks > 0 && (
                                <ActionButton variant="link" size="sm" onClick={asker.onAsks} data-testid="armoury-my-asks">
                                    {`Your ${asker.asks === 1 ? 'ask' : `${grouped(asker.asks)} asks`} waiting`}
                                </ActionButton>
                            )}
                            {below !== null && below > 0 && (
                                <button type="button" aria-pressed={belowOnly} onClick={onBelow} data-testid="armoury-below"
                                    className="inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 h-6 font-mono text-[10.5px] tabular-nums text-dim transition-colors hover:border-line-strong hover:text-ink aria-pressed:border-warn/50 aria-pressed:text-warn outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line">
                                    <span aria-hidden="true" className="size-1.5 rounded-full bg-warn" />{grouped(below)} below level
                                </button>
                            )}
                        </div>
                    )}
                </div>
                {waiting && <span aria-hidden="true" className="block h-10 w-56 max-w-full rounded-lg bg-well animate-pulse" />}
                {lines !== null && here !== null && out !== null && (
                    <Tally
                        key={`${name}:${lines}`}
                        items={[
                            { key: 'lines', label: 'Lines', value: lines },
                            { key: 'here', label: 'On the shelf', value: here },
                            { key: 'out', label: 'Out', value: out, tone: out > 0 ? 'ink' : 'mute' },
                        ]}
                    />
                )}
            </div>
            {asker
                ? asker.free !== null && asker.free > 0 && figure('accent', 'Free to ask for', asker.free, asker.freeOnly, asker.onFree, 'armoury-free')
                : below !== null && below > 0 && figure('warn', 'Below level', below, belowOnly, onBelow, 'armoury-below')}
        </section>
    );
}

function Group({ group: g, index, open, every, largest, can, actions }: {
    group: ShelfGroup;
    index: number;
    open: boolean;
    every: boolean;
    largest: number;
    can: QmPageProps['can'];
    actions: QmPageProps['actions'];
}) {
    return (
        <details open={open} className="qm-group lg-panel rounded-[13px] border border-line bg-panel overflow-hidden" style={{ '--i': index } as React.CSSProperties} data-testid={`armoury-group-${g.category}`}>
            <summary className="flex cursor-pointer items-center gap-3 px-5 min-h-12 py-2.5 border-b border-line-2 hover:bg-well/40 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
                <i aria-hidden="true" className="qm-chev fa-solid fa-chevron-right text-[9px] text-faint" />
                <i aria-hidden="true" className={cx('fa-solid text-[12px] text-accent', CATEGORY_ICON[g.category])} />
                <h2 className="m-0 text-[14px] font-semibold text-ink">{g.label}</h2>
                <span className="font-mono text-[11px] text-dim tabular-nums whitespace-nowrap">
                    {grouped(g.items.length)} {g.items.length === 1 ? 'line' : 'lines'}
                    {/* On a phone the rows say what is out; the head stays one line. */}
                    {g.out > 0 && <span className="hidden @min-[30rem]:inline">{` · ${grouped(g.out)} out`}</span>}
                </span>
                <span className="ml-auto">
                    {g.below > 0
                        ? <Chip tone="warn" size="sm" boxed className="tabular-nums">{grouped(g.below)} below level</Chip>
                        : <MonoLabel size="xs" tone="faint" className="hidden @min-[30rem]:inline tabular-nums">{grouped(g.here)} on the shelf</MonoLabel>}
                </span>
            </summary>
            <ul className="divide-y divide-line-2 @container">
                {g.items.map((it, i) => <ShelfRow key={it.id} item={it} index={i} every={every} largest={largest} can={can} actions={actions} />)}
            </ul>
        </details>
    );
}

function ShelfRow({ item: it, index, every, largest, can, actions }: {
    item: ShelfItem;
    index: number;
    every: boolean;
    largest: number;
    can: QmPageProps['can'];
    actions: QmPageProps['actions'];
}) {
    const fmt = useFormatDate();
    // Lane 7: the level edits in the opened row (on Enter or leaving it), never a dialog with Save.
    const [levelOpen, setLevelOpen] = useState(false);
    const line = drawLine(it);
    const issuing = issueLine(it);
    const below = it.levelState === 'below';
    const showLevel = !every && it.levelState !== 'unknown';
    const level = (
        <div className="min-w-0 text-[12.5px]">
            {every ? (
                <PlaceLabel name={it.placeName ?? 'No place'} variant="inline" />
            ) : it.levelState === 'below' ? (
                <p className="font-medium text-warn tabular-nums">Below level ({grouped(it.level ?? 0)})</p>
            ) : it.levelState === 'met' ? (
                <p className="text-dim tabular-nums">Level {grouped(it.level ?? 0)}</p>
            ) : it.levelState === 'none' ? (
                <p className="text-faint">No level</p>
            ) : null}
        </div>
    );
    return (
        <li
            className={cx('lg-rise grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 px-5 py-3.5 items-center transition-colors hover:bg-well/40', ROW_GRID, below && 'bg-warn/5')}
            style={{ '--i': Math.min(index, 12) } as React.CSSProperties}
            data-testid={`shelf-row-${it.id}`}
        >
            {/* Under 30rem the name and the comb take a line each, so neither is cut. */}
            <div className="min-w-0 @max-[30rem]:col-span-2">
                <p className="text-[13.5px] font-semibold text-ink truncate">{it.name}</p>
                <p className="text-[11.5px] text-dim truncate">{it.consumable ? ['Consumable', it.sub].filter(Boolean).join(' · ') : it.sub || ' '}</p>
            </div>
            <div className="min-w-0 justify-self-end @max-[30rem]:col-span-2 @max-[30rem]:justify-self-start @min-[48rem]:justify-self-stretch">
                <Comb held={it.held} level={showLevel ? it.level : null} words={combWords(it)} size="sm" max={SHELF_TEETH} shortTone scale={largest} />
            </div>
            <div className="min-w-0 text-[12px]">
                <p className="text-ink-2 @min-[30rem]:truncate">{it.here > 0 ? conditionWords(it.held) : 'None here'}</p>
                <p className="font-mono text-[10.5px] text-faint">{lastMovementWords(it.lastCountedAt, fmt.date)}</p>
                {/* Under 48rem the level rides here, so the card is two lines and its acts. */}
                <div className="mt-0.5 @min-[48rem]:hidden">{level}</div>
            </div>
            <div className="hidden @min-[48rem]:block min-w-0">{level}</div>
            <div className="flex items-center justify-end gap-1.5">
                {can.manage && issuing && (
                    <ActionButton variant="ghost" size="sm" onClick={() => actions.issue({ item: issuing })} aria-label={`Issue ${it.name}`} className={TOOL_BUTTON}>Issue</ActionButton>
                )}
                {/* Below its level, restocking is what the row needs: the one filled act. */}
                {can.manage && below && (
                    <ActionButton variant="primary" size="sm" onClick={() => actions.adjust(it.lines[0])} aria-label={`Restock ${it.name}`} className={TOOL_BUTTON}>Restock</ActionButton>
                )}
                {!can.manage && can.request && line && (
                    <ActionButton variant="ghost" size="sm" onClick={() => actions.ask(line, it.name)} aria-label={`Ask for ${it.name}`} className={TOOL_BUTTON}>Ask</ActionButton>
                )}
                {can.manage && <RowMenu item={it} every={every} actions={actions} onLevel={() => withViewTransition(() => setLevelOpen(true))} />}
            </div>
            {levelOpen && can.manage && !every && it.placeId !== null && (
                <div className="col-span-full">
                    <RowNumberEditor
                        name={`Level of ${it.name}`}
                        label="Keep at least"
                        record={it.id}
                        value={it.level}
                        format={grouped}
                        parse={kitLevelInput}
                        invalidWords="A whole number from 1 to 1,000,000."
                        hint={`${grouped(it.here)} here now.`}
                        placeholder="No level"
                        send={(minLevel) => actions.setLevel(it, minLevel)}
                        onSaved={() => undefined}
                        clearLabel="No level"
                        onClose={() => withViewTransition(() => setLevelOpen(false))}
                        testId="kit-level"
                        inputTestId="kit-level-input"
                    />
                </div>
            )}
        </li>
    );
}

const ITEM = 'w-full flex items-center gap-2.5 rounded-md px-2.5 min-h-9 max-md:min-h-11 text-left text-[12.5px] text-ink-2 hover:bg-ghost hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line';
const COND_LABEL: Record<string, string> = { pristine: 'good', used: 'worn', damaged: 'damaged', broken: 'broken' };

/** A quartermaster's row menu: count or adjust each condition line, the level here, edit a line and move part of one, remove a line. */
function RowMenu({ item: it, every, actions, onLevel }: { item: ShelfItem; every: boolean; actions: QmPageProps['actions']; onLevel: () => void }) {
    const [open, setOpen] = useState(false);
    const go = (fn: () => void) => () => { setOpen(false); fn(); };
    const many = it.lines.length > 1;
    return (
        <Popover
            role="menu"
            label={`${it.name} actions`}
            placement="bottom-end"
            open={open}
            onOpenChange={setOpen}
            trigger={(p) => (
                <button type="button" {...p} aria-label={`More for ${it.name}`} className="inline-flex size-[34px] max-md:size-11 items-center justify-center rounded-lg border border-line bg-ghost text-mute transition-colors duration-150 hover:border-line-strong hover:text-ink active:scale-95 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line">
                    <i className="fa-solid fa-ellipsis text-[12px]" aria-hidden="true" />
                </button>
            )}
        >
            {it.lines.map((l) => (
                <button key={`a-${l.id}`} type="button" role="menuitem" className={ITEM} onClick={go(() => actions.adjust(l))}>
                    <i aria-hidden="true" className="fa-solid fa-sliders w-3.5 text-[11px] text-dim" />Count or adjust{many ? ` · ${COND_LABEL[l.condition] ?? l.condition}` : ''}
                </button>
            ))}
            {!every && it.placeId !== null && (
                <button type="button" role="menuitem" className={ITEM} onClick={go(onLevel)}>
                    <i aria-hidden="true" className="fa-solid fa-gauge w-3.5 text-[11px] text-dim" />{it.level !== null ? 'Change the level' : 'Set a level'}
                </button>
            )}
            {it.lines.map((l) => (
                <button key={`e-${l.id}`} type="button" role="menuitem" className={ITEM} onClick={go(() => actions.editLine(l, it.name))}>
                    <i aria-hidden="true" className="fa-solid fa-pen w-3.5 text-[11px] text-dim" />Edit line{many ? ` · ${COND_LABEL[l.condition] ?? l.condition}` : ''}
                </button>
            ))}
            {/* Part of a line: one at least stays, so only a line holding two or more offers it (all of it is Edit line's move). */}
            {it.lines.filter((l) => l.quantityOnHand > 1).map((l) => (
                <button key={`m-${l.id}`} type="button" role="menuitem" className={ITEM} onClick={go(() => actions.movePart(l, it.name))}>
                    <i aria-hidden="true" className="fa-solid fa-right-left w-3.5 text-[11px] text-dim" />Move part{many ? ` · ${COND_LABEL[l.condition] ?? l.condition}` : ''}
                </button>
            ))}
            {it.lines.map((l) => (
                <button key={`r-${l.id}`} type="button" role="menuitem" className={cx(ITEM, 'text-risk hover:text-risk')} onClick={go(() => actions.remove(l, it.name))}>
                    <i aria-hidden="true" className="fa-solid fa-trash w-3.5 text-[11px]" />Remove line{many ? ` · ${COND_LABEL[l.condition] ?? l.condition}` : ''}
                </button>
            ))}
        </Popover>
    );
}

function FirstRun({ can, onPlace, onStock }: { can: QmPageProps['can']; onPlace: () => void; onStock: () => void }) {
    return (
        <section aria-label="Nothing in the armoury yet" className="lg-panel rounded-[13px] border border-line bg-panel px-6 py-8 flex flex-wrap items-center gap-x-6 gap-y-4 bg-linear-150 from-accent-soft to-transparent to-60%">
            <i aria-hidden="true" className="fa-solid fa-boxes-stacked text-[28px] text-accent" />
            <div className="min-w-0 flex-1">
                <p className="text-[17px] font-semibold text-ink">Nothing in the armoury yet.</p>
            </div>
            {can.managePlaces && <ActionButton variant="primary" size="md" icon={<i className="fa-solid fa-map-location-dot" />} onClick={onPlace}>Add your first place</ActionButton>}
            {!can.managePlaces && can.manage && <ActionButton variant="primary" size="md" icon={<i className="fa-solid fa-plus" />} onClick={onStock}>Add stock</ActionButton>}
        </section>
    );
}

/** The armoury as CSV (`qm:export_csv`, as v15 had it): a header act (a phone's More menu). */
function useArmouryExport(): { run: () => void; busy: boolean } {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [busy, setBusy] = useState(false);
    const run = async () => {
        setBusy(true);
        try {
            const res = await rpcAction('qm:export_csv', {}) as { csv?: string; filename?: string } | null;
            if (!res || typeof res.csv !== 'string') throw new Error('The export came back empty.');
            const blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = res.filename || 'inventory.csv';
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
        } catch (err) {
            addToast("The export didn't run", null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
        } finally {
            setBusy(false);
        }
    };
    return { run: () => { if (!busy) void run(); }, busy };
}
