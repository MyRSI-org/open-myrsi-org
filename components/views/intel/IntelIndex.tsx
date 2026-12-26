import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActionButton, FilterBar, Modal, Pager, useCursorPages, usePageSize, type BarFacet } from '../../shared/ui';
import type { CountedFilterTone } from '../../shared/ui/surface/CountedFilter';
import apiService from '../../../services/apiService';
import { useNow } from '../../../hooks/useNow';
import { useMembers } from '../../../contexts/MembersContext';
import { INTEL_SEARCH_MAX, parseIndexFilters, type IntelIndexFigures, type IntelIndexRow } from '../../../lib/intelReads';
import { INTEL_UPDATE_EVENT } from '../../../lib/intelRealtime';
import BulletinStrip from './BulletinStrip';
import SubjectRow from './SubjectRow';
import IndexRail from './IndexRail';
import IndexBand, { type BandFigureSpec } from './IndexBand';
import CatalogueSearch from '../logistics/places/CatalogueSearch';
import type { OverrideAccess } from './OverrideDialog';
import { useIntelTime } from './useIntelTime';
import {
    INDEX_GRID, NO_INDEX_FILTER, STRIPE, UNDER_WATCH_WORDS, WORD_LABEL, filteredTotal, indexGroups, indexQuery, isIndexFiltered, landIndexPage, placeName, quickValueOf,
    statusOf, watchBar, wordKeysFor, type IndexFilter, type IndexWordKey,
} from './intelScreensModel';
import { IntelSkeleton, IntelUnavailable } from './intelStates';
import PageBody from '../../shared/ui/surface/PageBody';
import MonoLabel from '../../shared/ui/surface/MonoLabel';
import { cx } from '../../shared/ui/surface/cx';
import { standingHue } from '../../shared/ui/surface/intelMeasure';

/**
 * The Index direction (1 Dec): the Index. Who we know, worst first. One band on top carries the figures and the live
 * bulletins (IndexBand: Under watch as a bar whose segments are the threat filter); under it one dense table grouped by
 * threat word, a row opening in place to show why. The figures, the quick row's counts and the subjects above the reader's
 * clearance are the server's, each page on its cursor (the kit Pager on useCursorPages); a failed count reads Not counted,
 * never 0. A filter, the view and the page are the shell's to keep, so a file opened from here comes back to the same list.
 */
export interface IntelIndexProps {
    filter: IndexFilter;
    setFilter: React.Dispatch<React.SetStateAction<IndexFilter>>;
    onOpenSubject: (id: string) => void;
    /** The review queue, when this reader may open it (hidden otherwise). */
    onQueue: (() => void) | null;
    /** The Bulletins page, when this reader may open it. */
    onBulletins: (() => void) | null;
    /** File a report, for the empty Index (absent for a reader who may not file). */
    onFile: (() => void) | null;
    /** An officer who accepts reports (intel:verify, the queue's gate): the Awaiting acceptance figure is theirs. */
    verifier: boolean;
    /** A request-board reader: CLEAR and TRUSTED are theirs to filter by. */
    board: boolean;
    /** The shell's one Show pill (the subjects or the advisories), first on the bar; null for a reader of no advisories. */
    lead?: BarFacet | null;
    /** An officer's Override with a reason in a row's working (intel:verify); null for anyone else. */
    override?: OverrideAccess | null;
    /** intel:manage: the rail's Sources feeding us (its read is intel:manage's alone). */
    sources?: boolean;
}

const SEARCH_DELAY_MS = 300;
const UNDER_WATCH = UNDER_WATCH_WORDS;
const WORD_TONE: Partial<Record<string, CountedFilterTone>> = { hostile: 'risk', caution: 'warn', watch: 'warn', clear: 'info', trusted: 'ok', not_checked: 'neutral' };
const sameWords = (a: readonly IndexWordKey[] | null, b: readonly IndexWordKey[]) => !!a && a.length === b.length && a.every((w, i) => w === b[i]);
/** The Place facet's choice that opens the catalogue picker (a place's key is a number, so this never names one). */
const PICK_PLACE = 'pick';

export default function IntelIndex({ filter, setFilter, onOpenSubject, onQueue, onBulletins, onFile, verifier, board, lead = null, override = null, sources = false }: IntelIndexProps) {
    const { securityClearances } = useMembers();
    const levels = useMemo(() => securityClearances.map((c) => ({ level: c.level, name: c.name })), [securityClearances]);
    const { rel, when, clock } = useIntelTime();
    const now = useNow(60_000).getTime();
    const headRef = useRef<HTMLHeadingElement | null>(null);

    // The search reaches the query a moment after typing stops, and only when the server would take it. A search set from
    // outside the box (the shell's handle lookup, a tag on a file) is written into the box, so the box says what the list
    // is narrowed to; `sent` is the last search the box and the list agreed on, so typing on is never overwritten.
    const [typed, setTyped] = useState(filter.q);
    const [sent, setSent] = useState(filter.q);
    if (filter.q !== sent) {
        setSent(filter.q);
        setTyped(filter.q);
    }
    const typedProblem = useMemo(() => {
        const p = parseIndexFilters((n) => (n === 'q' ? typed : undefined), board);
        return 'problem' in p ? p.problem : null;
    }, [typed, board]);
    useEffect(() => {
        if (typedProblem) return undefined;
        const t = setTimeout(() => {
            setSent(typed);
            setFilter((f) => (f.q === typed ? f : { ...f, q: typed }));
        }, SEARCH_DELAY_MS);
        return () => clearTimeout(t);
    }, [typed, typedProblem, setFilter]);

    const [size, setSize] = usePageSize('intel-index');
    // The figures, the quick row's counts and the withheld count belong to the read that brought them: under a new filter
    // they are not drawn until that filter's own page 1 lands, and a read that fails leaves them unread (never the last
    // filter's count beside "Couldn't read the Index").
    const queryKey = `${JSON.stringify(filter)}|${size}|${board}`;
    const [side, setSide] = useState<{ key: string; figures: IntelIndexFigures; counts: Partial<Record<IndexWordKey, number>>; above: number } | null>(null);
    // The place filter's name: the one picked here, or the catalogue's as the Index's answer gives it (a reload, By place).
    const [placeNamed, setPlaceNamed] = useState<{ key: number; name: string | null } | null>(null);
    const [pickingPlace, setPickingPlace] = useState(false);
    const load = useCallback(async (cursor: string | null) => {
        const page = landIndexPage(await apiService.getStateSubset(indexQuery(filter, size, cursor, board)));
        if (!page) throw new Error('bad index page');
        setSide((s) => ({
            key: queryKey,
            // `records` rides page 1 only: a later page keeps the one page 1 brought.
            figures: { ...page.figures, records: page.figures.records ?? (s?.key === queryKey ? s.figures.records : null) ?? null },
            counts: page.counts,
            above: page.above,
        }));
        if (page.place) setPlaceNamed(page.place);
        return { rows: page.rows, next: page.next };
    }, [filter, size, board, queryKey]);
    const pages = useCursorPages<IntelIndexRow, string>(load, queryKey);
    const read = side !== null && side.key === queryKey ? side : null;
    const { refresh, reload } = pages;
    // A change re-reads page 1 in place; a later page holds still and says the Index moved (v15's "new reports" pill).
    const pageRef = useRef(pages.page);
    useLayoutEffect(() => { pageRef.current = pages.page; });
    const [moved, setMoved] = useState(false);
    useEffect(() => {
        const on = () => { if (pageRef.current > 1) setMoved(true); else refresh(); };
        window.addEventListener(INTEL_UPDATE_EVENT, on);
        return () => window.removeEventListener(INTEL_UPDATE_EVENT, on);
    }, [refresh]);
    const backToFirst = () => { setMoved(false); reload(); };

    const [open, setOpen] = useState<string | null>(null);
    const filtered = isIndexFiltered(filter);
    const clearAll = () => { setTyped(''); setSent(''); setFilter(NO_INDEX_FILTER); };
    const failedFirst = pages.status === 'error' && pages.rows.length === 0;
    const loadingFirst = pages.status === 'loading' && read === null;
    const refusal = pages.status === 'error' && statusOf(pages.error) === 400 ? "These filters couldn't be used. Clear them to see the whole Index." : null;

    const figures = read?.figures ?? null;
    const counts = read?.counts ?? {};
    const total = read && !failedFirst ? filteredTotal(counts, filter.words, board) : null;
    const allTotal = read && !failedFirst ? filteredTotal(counts, null, board) : null;
    const notRead = (n: number | undefined) => (failedFirst || figures === null ? null : n ?? null);
    const toggleWords = (w: readonly IndexWordKey[]) => setFilter((f) => ({ ...f, words: sameWords(f.words, w) ? null : w }));

    const placeLabel = filter.place === null ? null : placeNamed?.key === filter.place ? placeName(placeNamed.name) : 'The chosen place';
    const quickKeys = wordKeysFor(board).filter((k) => k !== 'not_checked' || (counts.not_checked ?? 0) > 0);
    const facets: BarFacet[] = [
        ...(lead ? [lead] : []),
        {
            key: 'kind', name: 'Kind', icon: 'fa-shapes', value: filter.kind,
            options: [{ value: 'person', label: 'People' }, { value: 'org', label: 'Organisations' }],
            onChange: (v) => setFilter((f) => ({ ...f, kind: v === 'person' || v === 'org' ? v : null })),
        },
        {
            key: 'advisory', name: 'Advisory', icon: 'fa-triangle-exclamation', value: filter.advisory === null ? null : filter.advisory ? 'yes' : 'no',
            options: [{ value: 'yes', label: 'An advisory stands' }, { value: 'no', label: 'No open advisory' }],
            onChange: (v) => setFilter((f) => ({ ...f, advisory: v === 'yes' ? true : v === 'no' ? false : null })),
        },
        {
            key: 'decaying', name: 'Decaying', icon: 'fa-hourglass-half', value: filter.decaying ? 'yes' : null,
            options: [{ value: 'yes', label: 'Steps down within 7 days' }],
            onChange: (v) => setFilter((f) => ({ ...f, decaying: v === 'yes' ? true : null })),
        },
        {
            key: 'source', name: 'Source', icon: 'fa-satellite-dish', value: filter.source,
            options: [{ value: 'own', label: 'Our own members' }, { value: 'foreign', label: 'Partner sources' }],
            onChange: (v) => setFilter((f) => ({ ...f, source: v === 'own' || v === 'foreign' ? v : null })),
        },
        {
            // The catalogue place a record was filed at, exactly (the places within it are not matched).
            key: 'place', name: 'Place', icon: 'fa-location-dot', value: filter.place,
            options: [
                ...(filter.place !== null && placeLabel !== null ? [{ value: filter.place, label: placeLabel }] : []),
                { value: PICK_PLACE, label: filter.place !== null ? 'Another place' : 'Choose from the catalogue' },
            ],
            onChange: (v) => {
                if (v === PICK_PLACE) setPickingPlace(true);
                else setFilter((f) => ({ ...f, place: typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null }));
            },
        },
    ];

    const landedBar = read && !failedFirst ? watchBar(counts) : null;
    // While a new filter's first page is on its way the last bar is held (dimmed, its counts unsaid), so a pressed segment
    // stays on the page with the focus; a failed read draws none.
    const heldBar = read === null && loadingFirst && side !== null ? watchBar(side.counts) : null;
    const oldest = figures?.oldestAwaitingAt ? rel(figures.oldestAwaitingAt) : null;
    const bandFigures: BandFigureSpec[] = [
        { key: 'hostile', label: 'Hostile', count: notRead(figures?.hostile), tone: 'risk', onSelect: () => toggleWords(['hostile']), pressed: sameWords(filter.words, ['hostile']) },
        {
            key: 'stale', label: 'Going stale', count: notRead(figures?.goingStale), sub: 'Step down within 7 days',
            onSelect: () => setFilter((f) => ({ ...f, decaying: f.decaying ? null : true })), pressed: filter.decaying === true,
        },
        ...(verifier ? [{
            key: 'awaiting', label: 'Awaiting acceptance', count: notRead(figures?.awaiting), tone: 'warn' as const,
            ...(oldest ? { sub: `Oldest filed ${oldest}` } : {}), ...(onQueue ? { onSelect: onQueue } : {}),
        }] : []),
        { key: 'records', label: 'Records', count: failedFirst || figures === null ? null : figures.records, sub: 'You can read' },
        { key: 'above', label: 'Above your clearance', count: read && !failedFirst ? read.above : null, sub: 'Subjects not listed' },
    ];
    return (
        <div className="h-full overflow-y-auto bg-ground" data-testid="intel-index">
            <PageBody className="grid gap-6 pb-14 pt-5 xl:grid-cols-[minmax(0,1fr)_17.5rem]">
              <div className="flex min-w-0 flex-col gap-5">
                <h2 className="sr-only">Index</h2>
                <IndexBand
                    loading={loadingFirst}
                    underWatch={notRead(figures?.underWatch)}
                    total={notRead(figures?.total)}
                    bar={landedBar ?? heldBar}
                    barHeld={landedBar === null && heldBar !== null}
                    words={filter.words}
                    onWord={(k) => toggleWords([k])}
                    onUnderWatch={() => toggleWords(UNDER_WATCH)}
                    underWatchPressed={sameWords(filter.words, UNDER_WATCH)}
                    figures={bandFigures}
                >
                    <BulletinStrip layout="strip" levels={levels} {...(onBulletins ? { onAll: onBulletins } : {})} />
                </IndexBand>

                <div className="flex flex-col gap-2">
                    <FilterBar
                        label="Filter the Index"
                        search={{
                            value: typed, onChange: setTyped, placeholder: 'Handle, or #tag', label: 'Search the Index by handle or tag',
                            maxLength: INTEL_SEARCH_MAX, invalid: typedProblem !== null,
                        }}
                        facets={facets}
                        quick={{
                            label: 'Filter by threat assessment',
                            options: [
                                { key: 'all', label: 'All', count: failedFirst ? null : allTotal },
                                ...quickKeys.map((k) => ({ key: k, label: k === 'not_checked' ? 'Not checked' : WORD_LABEL[k], count: failedFirst || !read ? null : counts[k] ?? null })),
                            ],
                            value: quickValueOf(filter.words),
                            defaultValue: 'all',
                            onChange: (k) => setFilter((f) => ({ ...f, words: k === 'all' ? null : [k as IndexWordKey] })),
                            tone: (k) => WORD_TONE[k] ?? 'accent',
                            phoneMenu: 'Assessment',
                        }}
                        count={{ shown: total, total: allTotal, noun: 'subjects', nounOne: 'subject', order: 'worst first', narrowedOnly: true }}
                        onClearAll={clearAll}
                    />
                    {typedProblem && <p role="alert" className="text-[12px] text-risk" data-testid="intel-search-problem">{typedProblem}</p>}
                    {placeLabel !== null && (
                        <p className="text-[12px] text-mute" data-testid="intel-index-place-exact">{`Records filed at ${placeLabel} exactly. Places within it are not included.`}</p>
                    )}
                </div>

                {failedFirst && (
                    <div className="rounded-[12px] border border-line bg-panel px-5 py-4" data-testid="intel-index-unavailable">
                        <IntelUnavailable what="the Index" words={refusal} onRetry={refusal ? undefined : pages.retry} />
                    </div>
                )}
                {pages.status === 'loading' && pages.rows.length === 0 && (
                    <IntelSkeleton rows={6} label="Loading the Index" className="rounded-[12px] border border-line bg-panel p-4" />
                )}
                {pages.status === 'ready' && pages.rows.length === 0 && pages.page === 1 && (
                    <div className="animate-rise flex flex-wrap items-center gap-3 rounded-[12px] border border-line bg-panel px-5 py-6" data-testid="intel-index-empty">
                        <i className="fa-solid fa-fingerprint text-[16px] text-faint" aria-hidden="true" />
                        <p className="text-[14px] text-mute">{filtered ? 'No subjects match.' : 'Nothing is on file yet. A subject joins the Index once something is filed on it.'}</p>
                        {!filtered && onFile && <ActionButton size="sm" variant="primary" onClick={onFile} className="ml-auto">File a report</ActionButton>}
                    </div>
                )}

                {moved && pages.page > 1 && (
                    <p role="status" className="flex flex-wrap items-center gap-3 text-[12.5px] text-ink-2" data-testid="intel-index-moved">
                        New entries arrived on the Index.
                        <ActionButton size="sm" variant="link" onClick={backToFirst}>Back to page 1</ActionButton>
                    </p>
                )}

                {pages.rows.length > 0 && (
                    <section aria-labelledby="intel-index-head" className="overflow-hidden rounded-[12px] border border-line bg-panel" data-testid="intel-index-list">
                        <h3 id="intel-index-head" ref={headRef} tabIndex={-1} className="sr-only">{`Subjects, page ${pages.page}`}</h3>
                        <div aria-hidden="true" className={`hidden border-b border-line-2 bg-panel-2 px-3.5 py-2 font-mono text-[9.5px] font-semibold uppercase tracking-[0.14em] text-faint ${INDEX_GRID}`}>
                            <span>Assessment</span>
                            <span>Subject</span>
                            <span>Confidence</span>
                            <span>Next step</span>
                            <span>Last seen</span>
                            <span className="text-right">Records</span>
                            <span>Flag</span>
                            <span />
                        </div>
                        <div key={pages.page} className="sf-stagger animate-rise" data-page={pages.page}>
                            {indexGroups(pages.rows).map((g, i) => {
                                const headId = `intel-index-group-${pages.page}-${i}`;
                                const word = g.key === 'not_checked' ? 'Not checked' : WORD_LABEL[g.key];
                                const all = counts[g.key];
                                return (
                                    <div key={headId} data-index-group={g.key}>
                                        <h4 id={headId} className="flex items-center gap-2 border-b border-line-2 bg-panel-2 px-3.5 py-1.5">
                                            <span aria-hidden="true" className={cx('size-2 rounded-[2px]', STRIPE[standingHue(g.key)])} />
                                            <MonoLabel size="xs" tone="dim" weight="semibold">{word}</MonoLabel>
                                            <span className="font-mono text-[11px] tabular-nums text-faint" data-testid="intel-index-group-count">
                                                {all !== undefined && all !== g.rows.length
                                                    ? `${all.toLocaleString('en-GB')} · ${g.rows.length.toLocaleString('en-GB')} on this page`
                                                    : all !== undefined ? all.toLocaleString('en-GB') : `${g.rows.length.toLocaleString('en-GB')} on this page`}
                                            </span>
                                        </h4>
                                        <ul aria-labelledby={headId}>
                                            {g.rows.map((row) => (
                                                <SubjectRow
                                                    key={row.id}
                                                    row={row}
                                                    expanded={open === row.id}
                                                    onToggle={() => setOpen((o) => (o === row.id ? null : row.id))}
                                                    onOpen={onOpenSubject}
                                                    now={now}
                                                    rel={rel}
                                                    when={when}
                                                    clock={clock}
                                                    override={override}
                                                />
                                            ))}
                                        </ul>
                                    </div>
                                );
                            })}
                        </div>
                        {pages.status === 'error' && (
                            <div className="border-t border-line-2 px-4 py-2.5">
                                <IntelUnavailable what="the next page" words={refusal} onRetry={refusal ? undefined : pages.retry} />
                            </div>
                        )}
                    </section>
                )}
                {read && !failedFirst && read.above > 0 && (
                    <p className="text-[12px] text-mute" data-testid="intel-index-footnote">
                        <span data-testid="intel-index-above">{`${read.above.toLocaleString('en-GB')} ${read.above === 1 ? 'subject is' : 'subjects are'} above your clearance and not listed.`}</span>
                    </p>
                )}
                {(pages.rows.length > 0 || pages.page > 1) && (
                    <Pager
                        page={pages.page}
                        pages={null}
                        total={total}
                        hasNext={pages.hasOlder}
                        busy={pages.status === 'loading'}
                        noun="subjects"
                        nounOne="subject"
                        order="worst first"
                        onPage={(p) => { if (p === 1) setMoved(false); if (p > pages.page) pages.older(); else pages.newer(); }}
                        size={size}
                        onSize={setSize}
                        focusRef={headRef}
                        label="Index pages"
                    />
                )}
              </div>
              <IndexRail rel={rel} onOpenSubject={onOpenSubject} sources={sources} />
            </PageBody>
            {pickingPlace && (
                <Modal open onClose={() => setPickingPlace(false)} title="Filter by place" eyebrow="Index">
                    <div className="flex flex-col gap-3" data-testid="intel-index-place-picker">
                        <p className="text-[13px] text-mute">Subjects with a record filed at exactly this place.</p>
                        <CatalogueSearch
                            label="Search the catalogue for a place"
                            autoFocus
                            onPick={(loc) => {
                                setPlaceNamed({ key: loc.id, name: loc.name });
                                setFilter((f) => ({ ...f, place: loc.id }));
                                setPickingPlace(false);
                            }}
                        />
                    </div>
                </Modal>
            )}
        </div>
    );
}
