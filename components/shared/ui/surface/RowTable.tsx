import React, { ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { cx } from './cx';
import MonoLabel from './MonoLabel';
import ActionButton from './ActionButton';
import WithheldRow, { WithheldInfo } from './Withheld';
import type { FormatPrefs } from '../../../../lib/time';

export type RowDensity = 'house' | 'compact' | 'board';

/**
 * The Tailwind band a column may hide below. There is no `sm` entry on purpose: below `sm`
 * every table is the two-line phone layout (the phone pair, one over the other — the first
 * and last columns unless two columns claim it with `phone`), so a column is either part of
 * that pair or hidden there already.
 */
export type ColumnBand = 'md' | 'lg' | 'xl';

export interface Column<T> {
    key: string;
    header: ReactNode;
    /** A CSS grid track: '2fr', '120px', 'minmax(0,1fr)'. The floor maths reads it too (see `trackFloorRem`). */
    width: string;
    align?: 'start' | 'end';
    /** Mono tabular, right-aligned, and never truncated — a number cut short is a wrong number. */
    numeric?: boolean;
    /** Renders the header as a sort button; the parent owns the sort and applies it (see `onSort`). */
    sortable?: boolean;
    /** Hide below this band; the value reappears in the expanded region so nothing is lost, only deferred. */
    hideBelow?: ColumnBand;
    /**
     * Claims a place in the phone pair (below `sm`, the two-line row: one over the other in
     * column order). Exactly two columns may claim it; with none, the first and last columns
     * are the pair. For a table whose desktop order puts the identifying columns in the
     * middle — the queue's STATUS first and AGE last, which said nothing on a phone.
     */
    phone?: boolean;
    /**
     * False when the row already says this column's value wherever the column is hidden (a phone line under the
     * title, Broadcasts' past notices): the expanded region does not repeat it. Default true.
     */
    inRegion?: boolean;
    render: (row: T) => ReactNode;
}

export interface RowTableSort {
    key: string;
    dir: 'asc' | 'desc';
    /** The sort stated in words above the table: "Sorted by last seen, newest first". */
    label: string;
}

export interface RowTableProps<T> extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
    columns: readonly Column<T>[];
    rows: readonly T[];
    rowKey: (row: T) => string;
    /** 56px rows at house density, 44px compact, 52px `board` (the Alliances estate, 1b). Never lower — the Baseline floor. */
    density?: RowDensity;
    /** Visually hidden; the table's accessible name. */
    caption: string;
    sort?: RowTableSort;
    /** Receives the column key; the parent flips direction / applies the comparator and re-renders. */
    onSort?: (key: string) => void;
    /** The row that is "current" (open in a detail pane, addressed by the URL). */
    selectedKey?: string;
    /** Makes every row a focusable control: click, Enter and Space all call it. */
    onRowClick?: (row: T) => void;
    /** Renders in place under the row, never navigates. */
    renderExpanded?: (row: T) => ReactNode;
    /** Controlled expansion when given (`null` = nothing open); omitted, the table keeps its own. */
    expandedKey?: string | null;
    onExpand?: (key: string | null) => void;
    /**
     * The honest tail: "Rows 1–16 of 94" + Load more. The tail is a polite live region, so a
     * page that lands is heard as the new count; it takes focus (`tabIndex={-1}`) when a load
     * settles, so a keyboard reader is never dropped to `<body>` as the button goes inert or
     * unmounts (see `loadingMore`).
     */
    total?: number;
    /**
     * Load more renders iff this is given — the CALLER owns "is there more". The kit does not
     * compare the numbers it prints: `total` is often a server snapshot and the loaded count a
     * live client-side length, and a comparison between the two goes wrong the moment realtime
     * grows the list under a frozen count. A caller that knows the read is complete passes
     * `undefined`; one that knows the server holds more passes the handler, whatever the tail's
     * two numbers say.
     */
    onLoadMore?: () => void;
    /**
     * The honest tail under a client-side narrowing. `rows` is what is on screen; when a
     * search or a filter has cut that below what was actually fetched, `rows.length` is the
     * wrong number for both halves of the tail — "Rows 1–4 of 312" claims four were loaded.
     * So a caller that narrows client-side hands in the LOADED count: the tail then reads
     * "4 shown · 250 of 312 loaded". Omitted, or equal to `rows.length`, the rows are the
     * loaded set and the tail reads "Rows 1–N of total" as before. Purely a display count:
     * whether Load more shows is `onLoadMore`'s.
     */
    loaded?: number;
    /**
     * A page is in flight: Load more spins and goes inert (the kit button's `loading`) until it
     * lands or fails; the label stays. When this flips true → false the tail takes focus IF the
     * reader's focus would otherwise be lost — it was on the (now inert or unmounted) button, or
     * the engine already dropped it to `<body>` — so the landed count is what they hear next and
     * their place on the page is kept. Focus a reader moved elsewhere while waiting is theirs.
     */
    loadingMore?: boolean;
    emptyState?: ReactNode;
    /** Per-row classes from outside. */
    rowClassName?: (row: T) => string | undefined;
    /** A test hook on each data row (its `data-testid`), so a suite can read one row's cells together. */
    rowTestId?: (row: T) => string;
    /**
     * `card` (default) is the bordered panel. `flush` drops the frame — no border, radius or fill — for a table that
     * sits edge to edge on a page that is already its frame.
     */
    frame?: 'card' | 'flush';
    /**
     * How the current row (`selectedKey`) is drawn: `quiet` (default) a raised well; `accent` the org's accent wash,
     * for the row whose rail or editor is open beside or under it (2c, 2d). Either way it carries `aria-current`.
     */
    selectedTone?: 'quiet' | 'accent';
    /**
     * `chevron` (default) gives an expandable table its expand button and track. `none` leaves the expansion to the
     * caller (`expandedKey` + `onRowClick`): the row's own click opens it, as 2d opens a position's editor in place.
     */
    expandControl?: 'chevron' | 'none';
    /**
     * A row the viewer may not read keeps its place and its count. When this returns a
     * `WithheldInfo` for a row, the table renders the kit's hatched, count-only row in that
     * position instead of the columns: no cells, no click, no expand, nothing of the record —
     * the row type may carry whatever the caller's list holds, but only the reason and the
     * per-module allowlist are ever read. The row still counts in the tail ("Rows 1–16 of 94").
     *
     * A `selectedKey` or `expandedKey` that addresses a withheld row is ignored on purpose:
     * there is nothing to open, so it is never `aria-current` and no region follows it. If a
     * URL lands on one, the shell session may add a current marker; the table will not.
     */
    withheld?: (row: T) => WithheldInfo | null;
    /**
     * A withheld row the caller can open. It stays the withheld row (no cells, nothing of the
     * record); given this, the whole row opens on a click, Enter or Space, as a data row does, and
     * looks the same at rest. The caller opens it by what the row already carries for this viewer
     * (People Ops: its handle), and passes this only where the page it opens offers the viewer
     * something (hide, never grey). Additive: absent, no click.
     */
    onWithheldClick?: (row: T) => void;
    /**
     * How a withheld row is drawn (Withheld's `variant`): the chip row (default), Fleet's quiet line, or People Ops' slim case
     * row. Additive: absent, the chip row as before. `columns`: the withheld row is laid out as its neighbours are, on the
     * same tracks, height and type, each cell what `withheldCell` draws for that column (empty without it); still no expand
     * and never `aria-current`, a control only through `onWithheldClick`, and a link or button a cell holds is its own.
     */
    withheldVariant?: 'chip' | 'quiet' | 'case' | 'columns';
    /**
     * Under `withheldVariant: 'columns'`, a withheld row's cell for the column `key`. It reads only what the list was sent for
     * a row it may not read (People Ops: the lander's allowlist), never a column's `render`; null leaves the cell empty.
     */
    withheldCell?: (row: T, key: string) => ReactNode;
    /**
     * A row that HEADS a group: when this returns a node for a row, the table draws it whole across
     * every track, on the header tint, in place of the columns. It is not a data row — no cells, no
     * row click, no expand, never `aria-current`; the controls the caller puts in it are its own.
     * Returns null for an ordinary row. Additive: a table that does not pass it draws exactly as
     * before.
     */
    groupRow?: (row: T) => ReactNode | null;
    /**
     * The head row is drawn from this band up. For a table whose narrow row says every value it shows in words (the
     * order's "Everyone · Quartermaster-General · since 4 Aug"), so a lone stacked head row adds nothing there. Additive:
     * absent, the head row is drawn at every width.
     */
    headFrom?: ColumnBand;
    /** `raised`: the head row on the lighter band and the height of the operator's own tables. */
    headTone?: 'band' | 'raised';
    /**
     * The viewer's date/time prefs, handed to the withheld row's date column so it prints in
     * the same zone and format as the caller's own cells. Without it the one field Intel's
     * allowlist sends would fall back to the browser zone — a different calendar day from the
     * sibling rows around it.
     */
    prefs?: FormatPrefs;
    className?: string;
}

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
// A row is edge-to-edge inside a frame that clips overflow, so its ring is drawn inward.
const ROW_FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent-line';

/**
 * Every row-shaped element (header row, body rows) reads its tracks from ONE custom property
 * the table root publishes, so the header and the rows can never disagree. The root sets a
 * template per band (`--rt-cols-base` … `--rt-cols-xl`, built from `columns[].width`) and
 * these classes pick the live one. That indirection exists because a `hideBelow` cell is
 * `display:none` below its band, and a grid does not drop the TRACK of a missing cell — every
 * later cell would shift one track left and the last track would sit empty — so the template
 * itself has to change where the column set changes.
 */
const GRID_TEMPLATE = 'var(--rt-cols)';
const TEMPLATE_SWITCH = '[--rt-cols:var(--rt-cols-base)] sm:[--rt-cols:var(--rt-cols-sm)] md:[--rt-cols:var(--rt-cols-md)] lg:[--rt-cols:var(--rt-cols-lg)] xl:[--rt-cols:var(--rt-cols-xl)]';

/**
 * The scroll floor. `[data-row-floor]` in styles/surfaces.css resolves `--row-floor` to the
 * band's value; every row-shaped element takes it as `min-width`, so a wide table scrolls
 * AS ONE PIECE (header tint, dividers, hover all span the scrolled width because each is
 * painted by a row that is itself that wide). The floor goes on the rows, never on the
 * plane, so the expanded region and the empty state stay the width of the visible strip.
 * On the phone only two columns render, so the floor is released there.
 */
const FLOOR = 'min-w-[max(100%,var(--row-floor))] max-sm:min-w-full';

/** Row geometry the floor maths depends on: `px-[18px]` gutters, `gap-3` between cells, a 28px expand cell. Retune together. */
const ROW_GUTTER_REM = 2.25;
const CELL_GAP_REM = 0.75;
const EXPAND_TRACK = '28px';
const EXPAND_TRACK_REM = 1.75;
/** Floor per `fr` of an elastic track (a `2fr` column floors at 10rem) and for anything the parser does not know. */
const DEFAULT_ELASTIC_FLOOR_REM = 5;
/** Below `sm` the visible pair stacks in one track: first column on line one, last on line two. */
const PHONE_TEMPLATE = 'minmax(0,1fr)';

const DENSITY: Record<RowDensity, string> = {
    house: 'h-14 max-sm:min-h-14',
    compact: 'h-11 max-sm:min-h-11',
    board: 'h-[52px] max-sm:min-h-14',
};

// Literal class strings, never interpolated — Tailwind's scanner has to see each one whole.
const HIDE_CELL: Record<ColumnBand, string> = {
    md: 'max-md:hidden',
    lg: 'max-lg:hidden',
    xl: 'max-xl:hidden',
};
const PHONE_HIDE_CELL = 'max-sm:hidden';
/** The inverse of HIDE_CELL: the region's `<dl>` entry shows exactly where the cell is hidden. */
const SHOW_IN_REGION: Record<ColumnBand, string> = {
    md: 'md:hidden',
    lg: 'lg:hidden',
    xl: 'xl:hidden',
};
const PHONE_SHOW_IN_REGION = 'sm:hidden';
/** On the phone the expand cell holds the first track across both lines; the pair takes the second. */
const PHONE_LANE = 'max-sm:col-start-2';
const PHONE_EXPAND_LANE = 'max-sm:row-span-2';

type Band = 'base' | 'sm' | 'md' | 'lg' | 'xl';
/** Ascending; the index is the comparison order for `hideBelow`. */
const BANDS: readonly Band[] = ['base', 'sm', 'md', 'lg', 'xl'];

/**
 * The narrowest a track may be laid out before the table scrolls instead: a length is itself,
 * `minmax(<length>, …)` is its minimum, an `fr` track floors at DEFAULT_ELASTIC_FLOOR_REM per
 * fr, anything else (auto, %, a typo) takes the default. Runs inside render, so a slightly
 * wrong floor is preferred to a throw.
 */
const trackFloorRem = (width: string): number => {
    const minmax = /^minmax\(\s*([^,]+),/.exec(width.trim());
    const probe = (minmax ? minmax[1] : width).trim();
    const length = /^(-?[\d.]+)(rem|px)$/.exec(probe);
    if (length) return length[2] === 'px' ? Number(length[1]) / 16 : Number(length[1]);
    const fr = /^([\d.]+)fr$/.exec(probe);
    if (fr) return Math.max(1, Number(fr[1])) * DEFAULT_ELASTIC_FLOOR_REM;
    return DEFAULT_ELASTIC_FLOOR_REM;
};

/** The two column indices that make the phone pair: the ones claiming `phone`, else the first and last. */
function phonePair<T>(columns: readonly Column<T>[]): [number, number] {
    const claimed = columns.flatMap((col, i) => (col.phone ? [i] : []));
    if (claimed.length >= 2) return [claimed[0], claimed[1]];
    return [0, columns.length - 1];
}

/** Whether column `i` renders at `band`: `hideBelow` wins; below `sm` only the phone pair shows. */
function visibleAt<T>(col: Column<T>, i: number, pair: readonly [number, number], band: Band): boolean {
    if (col.hideBelow && BANDS.indexOf(band) < BANDS.indexOf(col.hideBelow)) return false;
    if (band === 'base') return i === pair[0] || i === pair[1];
    return true;
}

interface Lane {
    /** Visibility + phone placement for the header cell and the body cell alike. */
    cell: string;
    /** Where the `<dl>` entry shows (the inverse of `cell`); null when the column is never hidden. */
    region: string | null;
}

interface Layout {
    lanes: Lane[];
    /** Band above which every column is visible, so the region's `<dl>` hides there; null when nothing ever hides. */
    regionHiddenAbove: string | null;
    /** The `--rt-cols-*` templates and the `--row-floor-*` floors, inline on the table root. */
    vars: React.CSSProperties;
}

function layoutFor<T>(columns: readonly Column<T>[], expandable: boolean): Layout {
    const pairIdx = phonePair(columns);
    const lanes: Lane[] = columns.map((col, i) => {
        const pair = i === pairIdx[0] || i === pairIdx[1];
        const cell = cx(
            col.hideBelow ? HIDE_CELL[col.hideBelow] : !pair && PHONE_HIDE_CELL,
            expandable && pair && !col.hideBelow && PHONE_LANE,
        );
        const region = col.inRegion === false ? null : col.hideBelow ? SHOW_IN_REGION[col.hideBelow] : pair ? null : PHONE_SHOW_IN_REGION;
        return { cell, region };
    });

    // The region's <dl> holds only the columns it repeats; with none, it is not drawn at all.
    const repeated = columns.filter((_, i) => lanes[i].region !== null);
    const widest = repeated.reduce<ColumnBand | null>((acc, col) => {
        if (!col.hideBelow) return acc;
        return !acc || BANDS.indexOf(col.hideBelow) > BANDS.indexOf(acc) ? col.hideBelow : acc;
    }, null);
    const regionHiddenAbove = widest ? SHOW_IN_REGION[widest] : repeated.length > 0 ? PHONE_SHOW_IN_REGION : null;

    const template = (band: Band): string => {
        const tracks = band === 'base'
            ? [PHONE_TEMPLATE]
            : columns.filter((col, i) => visibleAt(col, i, pairIdx, band)).map((col) => col.width);
        return (expandable ? [EXPAND_TRACK, ...tracks] : tracks).join(' ');
    };
    const floor = (band: Band): number => {
        const visible = columns.filter((col, i) => visibleAt(col, i, pairIdx, band));
        const cells = visible.length + (expandable ? 1 : 0);
        return ROW_GUTTER_REM
            + (expandable ? EXPAND_TRACK_REM : 0)
            + visible.reduce((sum, col) => sum + trackFloorRem(col.width), 0)
            + Math.max(cells - 1, 0) * CELL_GAP_REM;
    };
    // `--row-floor-base` is live from 0 to `md`; it carries the `sm` floor because the phone
    // releases the floor with a class (FLOOR) rather than a value. `2xl` has no hideBelow
    // entry, so it repeats `xl`.
    const vars = Object.fromEntries([
        ...BANDS.map((band) => [`--rt-cols-${band}`, template(band)]),
        ['--row-floor-base', `${floor('sm')}rem`],
        ['--row-floor-md', `${floor('md')}rem`],
        ['--row-floor-lg', `${floor('lg')}rem`],
        ['--row-floor-xl', `${floor('xl')}rem`],
        ['--row-floor-2xl', `${floor('xl')}rem`],
    ]) as React.CSSProperties;

    return { lanes, regionHiddenAbove, vars };
}

const cellAlign = <T,>(col: Column<T>): string | false => (col.numeric || col.align === 'end') && 'text-right';

// A link, a button or a field a caller rendered inside a cell is its own affordance: a
// click on it must not also select (or open) the row (the chevron already stops its own click).
const INTERACTIVE_INSIDE = 'a, button, input, select, textarea, [role="button"], [role="link"], [contenteditable=""], [contenteditable="true"]';

interface DataRowProps<T> {
    row: T;
    columns: readonly Column<T>[];
    layout: Layout;
    density: RowDensity;
    selected: boolean;
    selectedTone: 'quiet' | 'accent';
    onRowClick?: (row: T) => void;
    /** The expand button and its track are drawn (false under `expandControl="none"`). */
    chevron: boolean;
    expanded: boolean;
    onToggleExpand: () => void;
    renderExpanded?: (row: T) => ReactNode;
    extraClassName?: string;
    testId?: string;
}

/**
 * One body row: the grid row itself and, when expanded, the region row that follows it. The
 * region is a sibling `role="row"` rather than a child, so the row keeps its fixed height,
 * its hover stays its own, and the region can pin to the visible strip (`sticky left-0`)
 * while a wide table scrolls beneath it.
 */
function DataRow<T>({
    row,
    columns,
    layout,
    density,
    selected,
    selectedTone,
    onRowClick,
    chevron,
    expanded,
    onToggleExpand,
    renderExpanded,
    extraClassName,
    testId,
}: DataRowProps<T>) {
    const regionId = useId();
    const interactive = onRowClick !== undefined;
    const trackCount = columns.length + (chevron ? 1 : 0);

    const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
        if (!onRowClick) return;
        const target = e.target instanceof Element ? e.target : null;
        const control = target?.closest(INTERACTIVE_INSIDE);
        if (control && control !== e.currentTarget && e.currentTarget.contains(control)) return;
        onRowClick(row);
    };

    const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        // A key pressed on the expand button (or anything else inside a cell) is that control's,
        // not the row's — the row only answers for itself.
        if (!onRowClick || e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onRowClick(row);
        }
    };

    const hiddenEntries = layout.regionHiddenAbove !== null;

    return (
        <>
            <div
                role="row"
                data-testid={testId}
                tabIndex={interactive ? 0 : undefined}
                aria-current={selected ? 'true' : undefined}
                className={cx(
                    'grid items-center gap-3 px-[18px] border-b border-line-2 transition-[background-color,color] duration-150',
                    'max-sm:h-auto max-sm:py-2 max-sm:gap-y-[3px]',
                    DENSITY[density],
                    FLOOR,
                    selected ? (selectedTone === 'accent' ? 'bg-accent-soft text-ink' : 'bg-panel-2 text-ink') : 'text-ink-2 hover:bg-panel-2',
                    interactive && cx('cursor-pointer', ROW_FOCUS),
                    extraClassName,
                )}
                style={{ gridTemplateColumns: GRID_TEMPLATE }}
                onClick={interactive ? onClick : undefined}
                onKeyDown={interactive ? onKeyDown : undefined}
            >
                {chevron && (
                    <div role="cell" className={cx('flex items-center', PHONE_EXPAND_LANE)}>
                        <button
                            type="button"
                            aria-expanded={expanded}
                            aria-controls={expanded ? regionId : undefined}
                            aria-label={expanded ? 'Collapse row' : 'Expand row'}
                            onClick={(e) => { e.stopPropagation(); onToggleExpand(); }}
                            className={cx(
                                'size-7 rounded-md inline-flex items-center justify-center text-dim hover:text-ink hover:bg-ghost transition-[color,background-color] duration-150',
                                FOCUS,
                            )}
                        >
                            <i className={cx('fa-solid fa-chevron-right text-[10px] transition-[transform] duration-150', expanded && 'rotate-90')} aria-hidden="true" />
                        </button>
                    </div>
                )}
                {columns.map((col, i) => (
                    <div
                        key={col.key}
                        role="cell"
                        className={cx(
                            'min-w-0 text-[13px]',
                            col.numeric ? 'font-mono tabular-nums whitespace-nowrap' : 'truncate',
                            cellAlign(col),
                            layout.lanes[i].cell,
                        )}
                    >
                        {col.render(row)}
                    </div>
                ))}
            </div>
            {expanded && renderExpanded && (
                <div role="row" id={regionId} className="sticky left-0 border-b border-line-2 bg-ground-2/60 animate-rise">
                    <div role="cell" aria-colspan={trackCount} className={cx('px-[18px] py-3', chevron && 'sm:pl-[58px]')}>
                        {hiddenEntries && (
                            <dl className={cx('grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-x-6 gap-y-2 mb-3', layout.regionHiddenAbove)}>
                                {columns.map((col, i) => {
                                    const where = layout.lanes[i].region;
                                    if (!where) return null;
                                    return (
                                        <div key={col.key} className={cx('min-w-0', where)}>
                                            <MonoLabel as="dt" size="xs">{col.header}</MonoLabel>
                                            <dd className={cx('text-[12.5px] text-ink-2 mt-0.5', col.numeric && 'font-mono tabular-nums')}>{col.render(row)}</dd>
                                        </div>
                                    );
                                })}
                            </dl>
                        )}
                        {renderExpanded(row)}
                    </div>
                </div>
            )}
        </>
    );
}

/**
 * A withheld row on its neighbours' tracks, height and type. Each cell is the caller's `withheldCell` for that column (empty without it), never
 * a column's `render`: the row's own record is not read here. It has no expand and is never current; it opens only through `open` (the caller's
 * `onWithheldClick`), on a click, Enter or Space on the row itself, and a control a cell holds keeps its own click. The age rides as
 * `data-age-days`, as every withheld row carries it.
 */
function WithheldColumnsRow<T>({ row, info, columns, layout, density, chevron, open, cell, extraClassName }: {
    row: T;
    info: WithheldInfo;
    cell?: (row: T, key: string) => ReactNode;
    columns: readonly Column<T>[];
    layout: Layout;
    density: RowDensity;
    chevron: boolean;
    open?: () => void;
    extraClassName?: string;
}) {
    const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
        if (!open) return;
        const target = e.target instanceof Element ? e.target : null;
        const control = target?.closest(INTERACTIVE_INSIDE);
        if (control && control !== e.currentTarget && e.currentTarget.contains(control)) return;
        open();
    };
    const age = typeof info.ageDays === 'number' && Number.isFinite(info.ageDays) && info.ageDays >= 0 ? Math.floor(info.ageDays) : undefined;
    return (
        <div
            role="row"
            tabIndex={open ? 0 : undefined}
            className={cx(
                'grid items-center gap-3 px-[18px] border-b border-line-2 text-ink-2 transition-[background-color,color] duration-150',
                'max-sm:h-auto max-sm:py-2 max-sm:gap-y-[3px]',
                DENSITY[density],
                FLOOR,
                open && cx('cursor-pointer hover:bg-panel-2', ROW_FOCUS),
                extraClassName,
            )}
            style={{ gridTemplateColumns: GRID_TEMPLATE }}
            onClick={open ? onClick : undefined}
            onKeyDown={open ? (e) => {
                if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(); }
            } : undefined}
            data-withheld-variant="columns"
            data-withheld-opens={open ? '' : undefined}
            data-age-days={age}
        >
            {chevron && <div role="cell" className={PHONE_EXPAND_LANE} />}
            {columns.map((col, i) => (
                <div
                    key={col.key}
                    role="cell"
                    className={cx(
                        'min-w-0 text-[13px]',
                        col.numeric ? 'font-mono tabular-nums whitespace-nowrap' : 'truncate',
                        cellAlign(col),
                        layout.lanes[i].cell,
                    )}
                >
                    {cell?.(row, col.key) ?? null}
                </div>
            ))}
        </div>
    );
}

/**
 * The kit's table: a CSS grid carrying ARIA table semantics (`table` / `rowgroup` / `row` /
 * `columnheader` / `cell`), because an expanded region rendered in place under its row cannot
 * live inside a real `<table>`. Header and rows share one grid template; a wide table scrolls
 * sideways as one piece (see FLOOR); on the phone each row is two lines, first column over
 * last, with the rest deferred to the expanded region.
 *
 * Sorting, selection and expansion are the parent's state — this renders the affordances and
 * reports. A withheld row is the kit's `WithheldRow` rendered in place through `withheld`.
 */
export default function RowTable<T>({
    columns,
    rows,
    rowKey,
    density = 'house',
    caption,
    sort,
    onSort,
    selectedKey,
    onRowClick,
    renderExpanded,
    expandedKey,
    onExpand,
    total,
    onLoadMore,
    loaded,
    loadingMore = false,
    emptyState,
    rowClassName,
    rowTestId,
    withheld,
    withheldVariant,
    withheldCell,
    onWithheldClick,
    groupRow,
    headFrom,
    headTone = 'band',
    prefs,
    frame = 'card',
    selectedTone = 'quiet',
    expandControl = 'chevron',
    className = '',
    ...rest
}: RowTableProps<T>) {
    const captionId = useId();
    const sortId = useId();
    const expandable = renderExpanded !== undefined;
    // The expand track exists only where its button is drawn; under expandControl="none" the caller opens the region.
    const chevron = expandable && expandControl !== 'none';
    const layout = useMemo(() => layoutFor(columns, chevron), [columns, chevron]);

    // Expansion is controlled when `expandedKey` is given (null included); otherwise the table
    // keeps its own so a caller with no interest in the key still gets a working chevron.
    const [ownExpanded, setOwnExpanded] = useState<string | null>(null);
    const controlled = expandedKey !== undefined;
    const currentExpanded = controlled ? expandedKey : ownExpanded;
    const setExpanded = (next: string | null) => {
        if (!controlled) setOwnExpanded(next);
        onExpand?.(next);
    };

    const ariaSort = (col: Column<T>): 'ascending' | 'descending' | 'none' | undefined => {
        if (!col.sortable || !onSort) return undefined;
        if (sort?.key !== col.key) return 'none';
        return sort.dir === 'asc' ? 'ascending' : 'descending';
    };

    // The tail counts what was LOADED, not what a narrowing left on screen (see `loaded`).
    const loadedCount = loaded ?? rows.length;
    const narrowed = loaded !== undefined && loaded !== rows.length;

    // A load that settled (true → false) moves focus to the tail — but only when the reader's
    // focus was on the tail's own button (inert now, or gone with the last page) or has already
    // fallen to <body>; a reader who moved on while the page was in flight keeps their place.
    const tailRef = useRef<HTMLParagraphElement>(null);
    const wasLoadingRef = useRef(loadingMore);
    useEffect(() => {
        const settled = wasLoadingRef.current && !loadingMore;
        wasLoadingRef.current = loadingMore;
        const tailEl = tailRef.current;
        if (!settled || !tailEl) return;
        const active = document.activeElement;
        const lost = !active || active === document.body;
        const onTail = !!active && !!tailEl.parentElement?.contains(active);
        if (lost || onTail) tailEl.focus();
    }, [loadingMore]);

    const tail = total !== undefined && (
        <div className="flex items-center justify-between gap-3 px-[18px] py-[9px] border-t border-line-2">
            {/* The <p> is the live region and the focus target; the kit's mono ladder stays MonoLabel's. */}
            <p ref={tailRef} role="status" aria-live="polite" tabIndex={-1} className={cx('rounded-sm', FOCUS)}>
                <MonoLabel size="xs">
                    {narrowed
                        ? `${rows.length} shown · ${loadedCount} of ${total} loaded`
                        : rows.length === 0 ? `Rows 0 of ${total}` : `Rows 1–${rows.length} of ${total}`}
                </MonoLabel>
            </p>
            {onLoadMore && (
                <ActionButton variant="link" size="sm" onClick={onLoadMore} loading={loadingMore}>Load more</ActionButton>
            )}
        </div>
    );

    return (
        <div className={cx(frame === 'card' ? 'bg-panel border border-line rounded-[12px] overflow-hidden' : 'overflow-hidden', className)} {...rest}>
            <div id={captionId} className="sr-only">{caption}</div>
            {sort && (
                <MonoLabel as="p" size="md" id={sortId} className="px-[18px] py-[7px] border-b border-line-2">
                    {sort.label}
                </MonoLabel>
            )}
            {/* The scroll plane is keyboard-reachable everywhere, not only where the engine makes scrollers focusable. */}
            <div className={cx('overflow-x-auto', FOCUS)} tabIndex={0} role="region" aria-labelledby={captionId}>
                <div
                    role="table"
                    aria-labelledby={captionId}
                    aria-describedby={sort ? sortId : undefined}
                    data-row-floor=""
                    className={TEMPLATE_SWITCH}
                    style={layout.vars}
                >
                    <div role="rowgroup" className={headFrom ? HIDE_CELL[headFrom] : undefined} data-head-from={headFrom}>
                        <div
                            role="row"
                            className={cx('grid items-center gap-3 px-[18px] border-b border-line max-sm:gap-y-0', headTone === 'raised' ? 'bg-panel-2 py-[13px]' : 'bg-ground-2 py-[9px]', FLOOR)}
                            style={{ gridTemplateColumns: GRID_TEMPLATE }}
                        >
                            {chevron && <div role="columnheader" aria-label="Expand" className={PHONE_EXPAND_LANE} />}
                            {columns.map((col, i) => {
                                const sortable = !!col.sortable && !!onSort;
                                const active = sortable && sort?.key === col.key;
                                return (
                                    <div
                                        key={col.key}
                                        role="columnheader"
                                        aria-sort={ariaSort(col)}
                                        className={cx('min-w-0', cellAlign(col), layout.lanes[i].cell)}
                                    >
                                        {sortable ? (
                                            <button
                                                type="button"
                                                onClick={() => onSort(col.key)}
                                                className={cx(
                                                    'group/sort inline-flex items-center gap-1.5 max-w-full rounded-sm transition-[color] duration-150',
                                                    active ? 'text-accent' : 'text-faint hover:text-ink',
                                                    cellAlign(col) && 'flex-row-reverse',
                                                    FOCUS,
                                                )}
                                            >
                                                <MonoLabel
                                                    size="xs"
                                                    tone={active ? 'accent' : 'faint'}
                                                    className={cx('truncate', !active && 'group-hover/sort:text-ink transition-[color] duration-150')}
                                                >
                                                    {col.header}
                                                </MonoLabel>
                                                <i
                                                    className={cx(
                                                        'fa-solid text-[9px]',
                                                        active ? (sort?.dir === 'asc' ? 'fa-arrow-up' : 'fa-arrow-down') : 'fa-sort text-trace',
                                                    )}
                                                    aria-hidden="true"
                                                />
                                            </button>
                                        ) : (
                                            <MonoLabel size="xs" className="block truncate">{col.header}</MonoLabel>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    {rows.length === 0 ? (
                        <div role="rowgroup">
                            <div role="row" className="sticky left-0">
                                <div role="cell" className="px-6 py-10 text-center text-[13px] text-dim">
                                    {emptyState ?? 'No results'}
                                </div>
                            </div>
                        </div>
                    ) : (
                        <div role="rowgroup">
                            {rows.map((row) => {
                                const key = rowKey(row);
                                const head = groupRow?.(row) ?? null;
                                if (head !== null) {
                                    // One cell across every track, like the withheld row below: a group's head has no
                                    // columns to fill. It spans the scrolled width (FLOOR) so its tint runs under them.
                                    return (
                                        <div key={key} role="row" data-group-row="" className={cx('border-b border-line-2 bg-ground-2', FLOOR)}>
                                            <div role="cell" aria-colspan={columns.length + (expandable ? 1 : 0)} className="min-w-0">{head}</div>
                                        </div>
                                    );
                                }
                                const info = withheld?.(row) ?? null;
                                if (info && withheldVariant === 'columns') {
                                    return (
                                        <WithheldColumnsRow
                                            key={key}
                                            row={row}
                                            info={info}
                                            columns={columns}
                                            layout={layout}
                                            density={density}
                                            chevron={chevron}
                                            open={onWithheldClick ? () => onWithheldClick(row) : undefined}
                                            cell={withheldCell}
                                            extraClassName={rowClassName?.(row)}
                                        />
                                    );
                                }
                                if (info) {
                                    // One cell across every track: the withheld row has no columns to
                                    // fill, and a grid row with fewer cells than tracks would leave the
                                    // rest empty — a row-shaped hole rather than a stated absence.
                                    const open = onWithheldClick ? () => onWithheldClick(row) : undefined;
                                    return (
                                        <div
                                            key={key}
                                            role="row"
                                            tabIndex={open ? 0 : undefined}
                                            className={cx('sticky left-0 border-b border-line-2', open && cx('cursor-pointer', ROW_FOCUS))}
                                            onClick={open}
                                            onKeyDown={open ? (e) => {
                                                if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(); }
                                            } : undefined}
                                            data-withheld-opens={open ? '' : undefined}
                                        >
                                            <div role="cell" aria-colspan={columns.length + (chevron ? 1 : 0)}>
                                                <WithheldRow info={info} density={density} prefs={prefs} variant={withheldVariant === 'columns' ? undefined : withheldVariant} className={rowClassName?.(row)} />
                                            </div>
                                        </div>
                                    );
                                }
                                const expanded = expandable && currentExpanded === key;
                                return (
                                    <DataRow
                                        key={key}
                                        row={row}
                                        columns={columns}
                                        layout={layout}
                                        density={density}
                                        selected={selectedKey !== undefined && selectedKey === key}
                                        selectedTone={selectedTone}
                                        onRowClick={onRowClick}
                                        chevron={chevron}
                                        expanded={expanded}
                                        onToggleExpand={() => setExpanded(expanded ? null : key)}
                                        renderExpanded={renderExpanded}
                                        extraClassName={rowClassName?.(row)}
                                        testId={rowTestId?.(row)}
                                    />
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>
            {tail}
        </div>
    );
}
